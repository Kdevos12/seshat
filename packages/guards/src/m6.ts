import { LINE_TITLES } from "@seshat/lines";
import type { AttemptAnnotation, Briefing, CheckDecision, CheckVeto, JsonObject, Line, ProblemContext, Proposal, SessionContext } from "@seshat/lines";
import type { Json } from "@seshat/core";
import { classifyFailure, classifyStrategy, type LeanState, leanState, normalizeDetail } from "@seshat/memory";
import { type CitationEnv, knownSorries, unresolvedReferences } from "./citations.ts";
import { afterBattery, DEFAULT_WATCH, type DetectorKind, type Finding, noticeFor, type Observation, ProverWatch, REPEAT_DIRECTIVE_AT, REPEAT_STOP_AT, repeatDirective, repeatCounts, repeatKey, RepeatCounter, SessionWatch } from "./detectors.ts";
import { type DriftData, driftNodes, recordDrift } from "./drift.ts";
import { categoryOf, framingProblems, isOpenConjecture, neutralQuestion } from "./framing.ts";
import { scrubLeanOutput } from "./rawerrors.ts";
import { type LastCheck, lastCheckOf, revisionProblem } from "./revisions.ts";
import { auxDeclarations, clip, codeSize, isBareSorry, leanPassages } from "./text.ts";

/** Replaces the lines of the notes that cite something that resolves to nothing known. */
export const UNSOURCED_MARK = "[unsourced reference removed]";

/** What a run gives M6 that the base does not have yet: each is a function a later task provides. */
export interface M6Env {
  /**
   * Whether an auxiliary lemma's statement is nearly equivalent to the target's, both in signature
   * form. The Lean meta tool will answer this; without it, only M1's `restates_target` (a lemma that
   * states the target again after normalization) is found.
   */
  nearEquivalent?: (lemma: string, target: string) => boolean | Promise<boolean>;
  /** Whether a name is a declaration the project knows, such as a Mathlib lemma: a reference that resolves. */
  declarationExists?: (name: string) => boolean | Promise<boolean>;
  /** The short ids the session's context packet shows the prover (`C17`, `L4`), which M4 builds. */
  packetIds?: (session: SessionContext) => Iterable<string> | Promise<Iterable<string>>;
}

/**
 * The options of M6, with their defaults (`--line-option M6.repeats=...`). The five switches are
 * for ablation inside the line: each guard can be turned off alone.
 */
export const M6_OPTIONS = {
  /** Add the neutral question ("determine whether") to a problem that is an open conjecture. */
  framing: true,
  /** Add it to every problem, a solved one included (for experiments). */
  framingAll: false,
  /** Reject a check that cites what does not resolve, or presents a `sorry` as known. */
  citations: true,
  /** Take Lean's raw output out of the briefing sections and out of the notes. */
  rawErrors: true,
  /** Reject a check that is not a revision of anything Lean said. */
  revisions: true,
  /** Stop a session that loops, restates the target, drifts from it or grows without progress. */
  detectors: true,
  /** `strategy_loop`: checks in a row with one strategy and no Lean progress. */
  repeats: DEFAULT_WATCH.repeats,
  /**
   * The mechanical repeat rule (plan change CA7): a (normalised first error, strategy) pair seen three times on a problem adds a directive to
   * change approach to the answer of that check, and a fourth occurrence ends the session. Off by default, as `harness run`'s defaults do not change.
   */
  repeatRule: false,
  /** `session_loop`: sessions of one prover in a row with one strategy and no Lean progress. */
  sessionRepeats: 3,
  /** `length_growth`: the file's code this many times its size at the last progress... */
  lengthFactor: DEFAULT_WATCH.lengthFactor,
  /** ...and at least this many characters longer. */
  lengthMinChars: DEFAULT_WATCH.lengthMinChars,
} satisfies JsonObject;

/** The node kind in which M6 checkpoints what a prover's finished session adds to its watch (documentation/guards.md). */
export const WATCH_KIND = "watch";

/**
 * The data of a `watch` node: what a finished session of a prover added to the state M6 keeps for
 * the prover across sessions, which the journal holds nowhere else. A resumed run reads it back.
 */
export interface WatchCheckpoint {
  attemptId: string;
  prover: string;
  /** The session's number for the prover, from 1. */
  session: number;
  /** The failures the session's checks added to the problem's repeat counts: [key, times] pairs. Absent: none (or the rule was off). */
  repeats?: Array<[string, number]>;
  /** What the prover's watch observed: the strategy label of the session's last check, and the best Lean state of its checks. */
  watched?: { label: string; depth: number; errors: number; holes: number };
  /** The prover's last check, as `revisions` remembers it: the digest of the file, not the file (the submission's blob holds it). */
  last?: { digest: string; signal: boolean; retry: boolean };
}

function isCheckpoint(data: Json): data is WatchCheckpoint & Json {
  if (data === null || typeof data !== "object" || Array.isArray(data)) return false;
  return typeof data.attemptId === "string" && typeof data.prover === "string" && typeof data.session === "number";
}

const DETECTOR_KINDS: readonly string[] = ["statement_drift", "restated_target", "strategy_loop", "length_growth", "session_loop", "repeated_failure"];

const OWN_TITLES = ["The question", "Course change"];

/**
 * Sections whose text is the model's own: the fleet's "Step plan" quotes an informal argument the model wrote
 * ("we show that ..."), which says nothing about how the harness frames the statement. The wording the harness
 * wrote around it is checked by a test that runs `framingProblems` on it (orchestrator/test/soft-memory.test.ts); the scan would only note the model's proof as a drift.
 */
const MODEL_TEXT_TITLES = ["Step plan"];

function flag(options: Readonly<JsonObject>, key: keyof typeof M6_OPTIONS): boolean {
  const value = options[key];
  return typeof value === "boolean" ? value : (M6_OPTIONS[key] as boolean);
}

function count(options: Readonly<JsonObject>, key: keyof typeof M6_OPTIONS): number {
  const value = options[key];
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : (M6_OPTIONS[key] as number);
}

interface SessionState {
  watch: SessionWatch;
  /** `lean_check` calls run in the session. */
  checks: number;
  last?: LastCheck;
  /** The strategy label of the last check. */
  label?: string;
  /** What this session added to the problem's repeat counts. */
  repeats: Map<string, number>;
}

interface ProverState {
  watch: ProverWatch;
  last?: LastCheck;
  /** What the prover's next session is told, once. */
  notices: string[];
}

/** What M6 keeps for one run. The line is one object for every run, so its state is the run's. */
interface RunState {
  sessions: Map<string, SessionState>;
  provers: Map<string, ProverState>;
  /** The repeat rule's counts, by problem. */
  repeats: Map<string, RepeatCounter>;
  /** Framing findings already recorded, by problem and section. */
  noted: Set<string>;
  /** The answers of `nearEquivalent`, by lemma and target. */
  near: Map<string, boolean>;
}

const RUNS = new WeakMap<object, RunState>();

function runState(registry: object): RunState {
  let state = RUNS.get(registry);
  if (state === undefined) {
    state = { sessions: new Map(), provers: new Map(), repeats: new Map(), noted: new Set(), near: new Map() };
    RUNS.set(registry, state);
  }
  return state;
}

function proverState(run: RunState, problemId: string, prover: string): ProverState {
  const key = `${problemId}/${prover}`;
  let state = run.provers.get(key);
  if (state === undefined) {
    state = { watch: new ProverWatch(), notices: [] };
    run.provers.set(key, state);
  }
  return state;
}

function sessionState(run: RunState, session: SessionContext): SessionState {
  let state = run.sessions.get(session.attemptId);
  if (state === undefined) {
    const options = session.options;
    state = {
      watch: new SessionWatch({ repeats: count(options, "repeats"), lengthFactor: count(options, "lengthFactor"), lengthMinChars: count(options, "lengthMinChars") }),
      checks: 0,
      repeats: new Map(),
    };
    run.sessions.set(session.attemptId, state);
  }
  return state;
}

/** Where a finding came from, for the `drift` node. */
function whereOf(session: { attemptId: string; prover: string; session: number }, check?: number): Pick<DriftData, "attemptId" | "prover" | "session" | "check"> {
  return { attemptId: session.attemptId, prover: session.prover, session: session.session, ...(check !== undefined ? { check } : {}) };
}

function listOf(items: readonly string[], max = 4): string {
  const shown = items.slice(0, max).join(", ");
  return items.length > max ? `${shown} and ${items.length - max} more` : shown;
}

/**
 * M6: guards against hallucination, and drift detectors (plan §9, documentation/guards.md). All of
 * them deterministic; each finding is a `drift` node of the claim, and none changes a claim's status.
 *
 * - Neutral framing: an open conjecture gets "determine whether", never "prove that".
 * - Resolved citations: a reference in a `lean_check` must name an id of the packet or the graph, or
 *   resolve to a `source` node, or the call is rejected; a `sorry` presented as a known result is
 *   rejected even when the citation resolves.
 * - No raw error text: Lean's output is taken out of the briefing sections and out of the notes.
 * - Anchored revisions: a file sent again unchanged, or revised after a check that never reached
 *   Lean, is rejected.
 * - Drift detectors: a session is stopped, and the prover restarts it with a typed notice, when the
 *   same strategy is tried N times with no Lean progress, when the file proves a statement that is
 *   not the target, when an auxiliary lemma restates the target, or when the file grows with no
 *   subgoal closed. Across sessions, N sessions with one strategy and no progress clear the notes.
 */
export function createM6(env: M6Env = {}): Line {
  async function citationEnv(session: SessionContext): Promise<CitationEnv> {
    const packetIds = env.packetIds === undefined ? undefined : await env.packetIds(session);
    return {
      memory: session.memory,
      ...(packetIds !== undefined ? { packetIds } : {}),
      ...(env.declarationExists !== undefined ? { declarationExists: env.declarationExists } : {}),
    };
  }

  /** The auxiliary lemma that restates the target: M1's class, else the injected predicate. */
  async function restatingLemma(session: SessionContext, aux: string, failureClass: string | undefined, detail: string | undefined, run: RunState): Promise<Observation["restating"]> {
    if (failureClass === "restates_target") {
      const name = /^auxiliary lemma (\S+) restates the target/.exec(detail ?? "")?.[1];
      return { via: "restates_target", ...(name !== undefined ? { name } : {}) };
    }
    if (env.nearEquivalent === undefined) return undefined;
    const target = session.target.statement;
    for (const declaration of auxDeclarations(aux)) {
      if (declaration.statement === undefined) continue;
      const key = `${declaration.statement}\u0000${target}`;
      let near = run.near.get(key);
      if (near === undefined) {
        near = await env.nearEquivalent(declaration.statement, target);
        run.near.set(key, near);
      }
      if (near) return { via: "predicate", name: declaration.name };
    }
    return undefined;
  }

  /** Counts one failure of the problem; the rule's answer is `repeatDecision`. */
  function repeatCount(run: RunState, problemId: string, state: SessionState, failureClass: string, error: string, label: string): { error: string; label: string; times: number } {
    let counter = run.repeats.get(problemId);
    if (counter === undefined) {
      counter = new RepeatCounter();
      run.repeats.set(problemId, counter);
    }
    const key = repeatKey(failureClass, error, label);
    state.repeats.set(key, (state.repeats.get(key) ?? 0) + 1);
    return { error, label, times: counter.add(key) };
  }

  /** The third occurrence: a directive in the answer of that check. The fourth: the session ends, and the next one is told. */
  function repeatDecision(session: SessionContext, run: RunState, index: number, r: { error: string; label: string; times: number }): CheckDecision | undefined {
    if (r.times === REPEAT_DIRECTIVE_AT) {
      recordDrift(session.memory, session.claimId, {
        kind: "repeated_failure",
        action: "noted",
        detail: `the failure ${r.error} with the strategy ${r.label} was seen ${r.times} times: told to change approach`,
        ...whereOf(session, index),
        evidence: { error: r.error, strategy: r.label, times: r.times },
      });
      return { notice: repeatDirective(r.error, r.label, r.times) };
    }
    if (r.times >= REPEAT_STOP_AT) {
      const detail = `the failure ${r.error} with the strategy ${r.label} was seen ${r.times} times on the problem`;
      recordDrift(session.memory, session.claimId, {
        kind: "repeated_failure",
        action: "stopped_session",
        detail,
        ...whereOf(session, index),
        evidence: { error: r.error, strategy: r.label, times: r.times },
      });
      const notice = noticeFor("repeated_failure", { error: r.error, strategy: r.label, times: r.times });
      if (notice !== undefined) proverState(run, session.problemId, session.prover).notices.push(notice);
      return { stop: detail, cause: "repeated_failure" };
    }
    return undefined;
  }

  return {
    id: "M6",
    title: LINE_TITLES.M6,
    requires: [],
    options: M6_OPTIONS,
    // Recorded in run.started: change it with a guard's rule, a detector's threshold or a notice's wording (m6-3: the question about an open conjecture carries the anti-sycophancy instruction).
    version: "m6-3",
    // What the line keeps across a prover's sessions (the detectors' counts, the last check, the notices waiting for the next session)
    // and the framing findings it has made are made again from the journal when a problem is taken up: see `resumeProblem`.
    resume: "rebuild",
    hooks: {
      /**
       * Makes the state of the problem again from the journal: the framing findings already made
       * (the `non_neutral_framing` drift nodes), and for each prover that goes on its watch (the
       * checkpoints of its finished sessions, observed again in order), its last check, and the
       * notices its next session has not been told (those of the findings of its last session that
       * finished and of any session cut after it: a notice that went to a session that was cut is
       * told again, since that session's work is not carried on). The per-session watches start
       * empty, as they do in any new session.
       */
      resumeProblem: async (problem, held) => {
        const run = runState(problem.registry);
        for (const node of driftNodes(problem.memory, problem.claimId, { kind: "non_neutral_framing" })) {
          const section = node.data.evidence?.section;
          if (typeof section === "string") run.noted.add(`${problem.problemId}/${section}`);
        }
        const checkpoints = new Map<string, WatchCheckpoint>();
        for (const node of problem.memory.nodes(WATCH_KIND, { claimId: problem.claimId })) {
          if (isCheckpoint(node.data)) checkpoints.set(node.data.attemptId, node.data);
        }
        // The repeat rule counts over the whole problem: every finished session's checkpoint, whatever its prover.
        const repeats = new RepeatCounter();
        run.repeats.set(problem.problemId, repeats);
        for (const checkpoint of checkpoints.values()) for (const [key, times] of checkpoint.repeats ?? []) repeats.add(key, times);
        const findings = driftNodes(problem.memory, problem.claimId).filter(
          (node) => (node.data.action === "stopped_session" || node.data.action === "restarted") && DETECTOR_KINDS.includes(node.data.kind),
        );
        const ended = new Set(held.endedProvers);
        for (const prover of new Set(held.attempts.map((attempt) => attempt.prover))) {
          if (ended.has(prover)) continue;
          const mine = held.attempts.filter((attempt) => attempt.prover === prover);
          const state = proverState(run, problem.problemId, prover);
          for (const attempt of mine) {
            const checkpoint = attempt.interrupted ? undefined : checkpoints.get(attempt.attemptId);
            if (checkpoint?.watched !== undefined) {
              const { label, depth, errors, holes } = checkpoint.watched;
              state.watch.observe(label, { depth, errors, holes }, count(problem.options, "sessionRepeats"));
            }
            if (checkpoint?.last !== undefined) state.last = checkpoint.last;
          }
          const lastFinished = mine.findLastIndex((attempt) => !attempt.interrupted);
          const undelivered = new Set(mine.slice(Math.max(lastFinished, 0)).map((attempt) => attempt.attemptId));
          for (const node of findings) {
            if (node.data.prover !== prover || node.data.attemptId === undefined || !undelivered.has(node.data.attemptId)) continue;
            const notice = noticeFor(node.data.kind as DetectorKind, node.data.evidence);
            if (notice !== undefined) state.notices.push(notice);
          }
        }
      },

      briefing: async (session): Promise<Briefing | undefined> => {
        const options = session.options;
        const paragraphs: string[] = [];
        let title = "";
        const category = categoryOf(session.target.sketch.header);
        const open = isOpenConjecture(category);
        if (flag(options, "framing") && (open || flag(options, "framingAll"))) {
          paragraphs.push(neutralQuestion({ known: !open }));
          title = "The question";
        }
        const prover = runState(session.registry).provers.get(`${session.problemId}/${session.prover}`);
        if (prover !== undefined && prover.notices.length > 0) {
          paragraphs.push(...prover.notices.splice(0));
          if (title === "") title = "Course change";
        }
        return paragraphs.length === 0 ? undefined : { title, text: paragraphs.join("\n\n") };
      },

      reviewBriefing: async (session, sections): Promise<Briefing[] | undefined> => {
        const options = session.options;
        const run = runState(session.registry);
        const category = categoryOf(session.target.sketch.header);
        const framed = flag(options, "framing") && (isOpenConjecture(category) || flag(options, "framingAll"));
        let changed = false;
        const kept: Briefing[] = [];
        for (const section of sections) {
          let text = section.text;
          if (flag(options, "rawErrors")) {
            const scrubbed = scrubLeanOutput(text);
            if (scrubbed.blocks > 0) {
              changed = true;
              const dropped = scrubbed.empty;
              recordDrift(session.memory, session.claimId, {
                kind: "raw_error_text",
                action: dropped ? "dropped_section" : "removed_text",
                detail: dropped ? "a briefing section was only Lean output and was dropped" : `${scrubbed.blocks} block(s) of Lean output removed from a briefing section`,
                ...whereOf(session),
                evidence: { section: clip(section.title, 60), blocks: scrubbed.blocks },
              });
              if (dropped) continue;
              text = scrubbed.text;
            }
          }
          if (framed && !OWN_TITLES.includes(section.title) && !MODEL_TEXT_TITLES.includes(section.title)) {
            const problems = framingProblems(section.text);
            const key = `${session.problemId}/${clip(section.title, 60)}`;
            if (problems.length > 0 && !run.noted.has(key)) {
              run.noted.add(key);
              recordDrift(session.memory, session.claimId, {
                kind: "non_neutral_framing",
                action: "noted",
                detail: "a briefing section asks to prove a statement that is an open conjecture",
                ...whereOf(session),
                evidence: { section: clip(section.title, 60), phrases: problems },
              });
            }
          }
          kept.push(text === section.text ? section : { ...section, text });
        }
        return changed ? kept : undefined;
      },

      beforeCheck: async (session, proposal: Proposal): Promise<CheckVeto | undefined> => {
        const options = session.options;
        const run = runState(session.registry);
        const state = sessionState(run, session);
        const prover = proverState(run, session.problemId, session.prover);
        const where = whereOf(session, state.checks + 1);

        if (flag(options, "revisions")) {
          const problem = revisionProblem(state.last ?? prover.last, proposal);
          if (problem !== undefined) {
            recordDrift(session.memory, session.claimId, {
              kind: "unanchored_revision",
              action: "rejected_call",
              detail: problem.kind === "identical" ? "the file sent is the one last checked" : "a revision after a check that never reached Lean",
              ...where,
              evidence: { reason: problem.kind },
            });
            return { reject: problem.message };
          }
        }

        if (flag(options, "citations")) {
          const passages = [...leanPassages(proposal.aux), ...leanPassages(proposal.proof)];
          const unresolved = await unresolvedReferences(passages, await citationEnv(session));
          const sorries = [...new Set([...knownSorries(proposal.aux), ...knownSorries(proposal.proof)])];
          const reasons: string[] = [];
          if (unresolved.length > 0) {
            recordDrift(session.memory, session.claimId, {
              kind: "unresolved_citation",
              action: "rejected_call",
              detail: `${unresolved.length} reference(s) resolve to nothing known`,
              ...where,
              evidence: { references: unresolved.slice(0, 10) },
            });
            reasons.push(
              `The file refers to ${listOf(unresolved)}, and that resolves to no id of your packet or of the graph and to no source the harness knows. ` +
                "Cite only ids you were given or sources the harness knows, as [cite: ID]; otherwise remove the reference and prove the step yourself.",
            );
          }
          if (sorries.length > 0) {
            recordDrift(session.memory, session.claimId, {
              kind: "sorry_as_known",
              action: "rejected_call",
              detail: `${sorries.length} sorry presented as a known result`,
              ...where,
              evidence: { declarations: sorries.slice(0, 10) },
            });
            reasons.push(
              `A sorry in ${listOf(sorries)} is presented as a known result in a comment. A sorry is an open goal, not a result: ` +
                "prove it, or remove the claim that it is known.",
            );
          }
          if (reasons.length > 0) return { reject: reasons.join(" ") };
        }
        return undefined;
      },

      afterCheck: async (session, check): Promise<CheckDecision | undefined> => {
        const options = session.options;
        const run = runState(session.registry);
        const state = sessionState(run, session);
        const { aux } = check.submission;
        const statement = session.target.statement;
        const failure = classifyFailure(check.report, { aux, statement });
        const label = check.strategy ?? classifyStrategy(check.submission);
        state.checks = check.index;
        state.last = lastCheckOf(check.submission, check.report);
        state.label = label;
        // The repeat rule counts every failed check, whichever detector acts on it, so that a resumed run counts the same. It is a rule of its
        // own: it works with the drift detectors switched off (`harness solve`'s set v2 enables M6 for it alone).
        const repeat = flag(options, "repeatRule") && !check.accepted && failure !== undefined && repeatCounts(failure.class)
          ? repeatCount(run, session.problemId, state, failure.class, normalizeDetail(failure.detail), label)
          : undefined;
        if (!flag(options, "detectors")) return repeat === undefined ? undefined : repeatDecision(session, run, check.index, repeat);
        const restating = check.accepted ? undefined : await restatingLemma(session, aux, failure?.class, failure?.detail, run);
        const finding = state.watch.observe({
          index: check.index,
          label,
          // The `sorry` the battery closed with no model call count as closed (documentation/guards.md, "Drift detectors").
          state: afterBattery(leanState(check.report, { aux, statement }), check.battery),
          size: codeSize(check.submission),
          ...(isBareSorry(check.submission) ? { bare: true } : {}),
          ...(failure !== undefined ? { failureClass: failure.class } : {}),
          accepted: check.accepted || check.battery?.completed === true,
          ...(restating !== undefined ? { restating } : {}),
        });
        if (finding === undefined) return repeat === undefined ? undefined : repeatDecision(session, run, check.index, repeat);
        recordDrift(session.memory, session.claimId, { kind: finding.kind, action: "stopped_session", detail: finding.detail, ...whereOf(session, check.index), evidence: finding.evidence });
        proverState(run, session.problemId, session.prover).notices.push(finding.notice);
        return { stop: finding.detail };
      },

      afterAttempt: async (problem: ProblemContext, attempt): Promise<AttemptAnnotation | undefined> => {
        const options = problem.options;
        const run = runState(problem.registry);
        const prover = proverState(run, problem.problemId, attempt.prover);
        const state = run.sessions.get(attempt.attemptId);
        run.sessions.delete(attempt.attemptId);
        const where = whereOf(attempt);
        const annotation: AttemptAnnotation = {};

        if (attempt.submission !== undefined && attempt.report !== undefined) prover.last = lastCheckOf(attempt.submission, attempt.report);

        // The same strategy, session after session, with Lean no further: the prover starts afresh.
        const best: LeanState | undefined = state?.watch.best;
        const watched = flag(options, "detectors") && best !== undefined && state?.label !== undefined;
        // What this session adds to the prover's state is checkpointed before the session is recorded as finished,
        // so that a resumed run can make the state again (a checkpoint of a session that was then cut is not read).
        if (watched || state?.repeats.size || (attempt.submission !== undefined && attempt.report !== undefined)) {
          const checkpoint: WatchCheckpoint = {
            attemptId: attempt.attemptId,
            prover: attempt.prover,
            session: attempt.session,
            ...(state !== undefined && state.repeats.size > 0 ? { repeats: [...state.repeats] } : {}),
            ...(watched ? { watched: { label: state?.label as string, depth: (best as LeanState).depth, errors: (best as LeanState).errors, holes: (best as LeanState).holes } } : {}),
            ...(attempt.submission !== undefined && attempt.report !== undefined ? { last: lastCheckOf(attempt.submission, attempt.report) } : {}),
          };
          problem.memory.recordNode({ kind: WATCH_KIND, claimId: problem.claimId, data: checkpoint as unknown as Json });
        }
        if (watched) {
          const finding: Finding | undefined = prover.watch.observe(state?.label as string, best as LeanState, count(options, "sessionRepeats"));
          if (finding !== undefined) {
            recordDrift(problem.memory, problem.claimId, { kind: finding.kind, action: "restarted", detail: finding.detail, ...where, evidence: finding.evidence });
            prover.notices.push(finding.notice);
            annotation.notes = "";
          }
        }

        if (attempt.notes !== undefined && annotation.notes === undefined) {
          let notes = attempt.notes;
          if (flag(options, "rawErrors")) {
            const scrubbed = scrubLeanOutput(notes, { fences: true });
            if (scrubbed.blocks > 0) {
              recordDrift(problem.memory, problem.claimId, {
                kind: "raw_error_text",
                action: "removed_text",
                detail: `${scrubbed.blocks} block(s) of Lean output removed from the notes`,
                ...where,
                evidence: { blocks: scrubbed.blocks },
              });
              notes = scrubbed.empty ? "" : scrubbed.text;
            }
          }
          if (flag(options, "citations") && notes !== "") {
            const lines = notes.split("\n");
            const env2: CitationEnv = {
              memory: problem.memory,
              ...(env.declarationExists !== undefined ? { declarationExists: env.declarationExists } : {}),
            };
            const bad = new Set<number>();
            const references: string[] = [];
            for (const [k, line] of lines.entries()) {
              const unresolved = await unresolvedReferences([line], env2);
              if (unresolved.length > 0) {
                bad.add(k);
                references.push(...unresolved);
              }
            }
            if (bad.size > 0) {
              recordDrift(problem.memory, problem.claimId, {
                kind: "unresolved_citation",
                action: "removed_text",
                detail: `${bad.size} line(s) of the notes cite what resolves to nothing known`,
                ...where,
                evidence: { references: [...new Set(references)].slice(0, 10) },
              });
              const kept: string[] = [];
              for (const [k, line] of lines.entries()) {
                if (!bad.has(k)) kept.push(line);
                else if (kept[kept.length - 1] !== UNSOURCED_MARK) kept.push(UNSOURCED_MARK);
              }
              notes = kept.join("\n");
            }
          }
          if (notes !== attempt.notes) annotation.notes = notes.replace(/\s+/g, "") === "" ? "" : notes;
        }
        return annotation.notes !== undefined ? annotation : undefined;
      },

      afterProver: async (problem, end) => {
        runState(problem.registry).provers.delete(`${problem.problemId}/${end.prover}`);
      },
    },
  };
}

/** M6 with no injected predicate: a lemma that restates the target is found, and a reference resolves through the graph and `source` nodes. */
export const M6: Line = createM6();
