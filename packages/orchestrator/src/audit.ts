import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { BATTERY_RUN, MOVE_NAMES, MOVES, routeStatement } from "@seshat/classical";
import { AUX_BEGIN, BlobStore, extractSubmission, type HarnessEvent, HOLE_VERDICT_KIND, readEvents, SUSPECT_FALSE_KIND } from "@seshat/core";
import { shown } from "@seshat/lit";
import { ACCEPTED_LEMMAS_KIND, informalProofOfNodes } from "@seshat/memory";
import { isRefinement, type RefineStopRecord, SESSION_KIND, SKETCH_KIND, type SessionRecord, type SketchRecord } from "@seshat/scheduler";
import { gateReport } from "./gate-report.ts";
import { triageOfNodes, triageProblem, TRIAGE_KIND, type TriageResult } from "./triage.ts";
import { RunSetupError } from "./setup-error.ts";
import { type OutputKindRow, outputKinds } from "./output-kinds.ts";
import { auxLemmas, fitLine, type HoleWaste, leanLines, leanTheorems, lengthBuckets, type LengthRecord, type LengthSlopes, type LineFit, median, referenceLength } from "./length.ts";

/**
 * `harness audit RUN_DIR` (plan change PA15, documentation/audit.md): what a person reads to see why a problem was not certified, built from the
 * journal and the run's blobs and transcripts alone. No model call, no Lean, and nothing written into the journal. A reference solution a person
 * supplies is shown beside a dossier and never read by a solving run.
 */
const SESSION_SITE = "prover.session";
const LEAN_ERROR_CHARS = 300;
const SKETCH_CHARS = 1500;

export interface AuditSession {
  attemptId: string;
  site: string;
  turns?: number;
  /** `lean_check` calls: the session's own count, or those found in its transcript; absent when the run did not record them. */
  leanChecks?: number;
  /** Tool calls by name, from the transcript; or the tool runs of the attempt (`toolRunsOnly`) when there is no transcript. */
  tools: Record<string, number>;
  toolsFrom: "transcript" | "tool_runs";
  stoppedBy?: string;
  outcome?: string;
  usd: number;
}

export interface AuditGateAnswer {
  site: string;
  action: string;
  by: string;
  reason: string;
}

export interface AuditDossier {
  problemId: string;
  outcome: string;
  spendUsd: number;
  spendBySite: Record<string, number>;
  sessions: AuditSession[];
  gate: AuditGateAnswer[];
  leanErrors: string[];
  sketch?: {
    text: string;
    textMissing: boolean;
    healthy: boolean;
    problem?: string;
    failureClass?: string;
    dropped: string[];
    plannerRounds: number;
    repairs: number;
    holeVerdicts: Record<string, number>;
    refineStop?: string;
  };
  informal?: { accepted: boolean; verdicts: string[]; models: { planner: string; verifier: string }; stop: string };
  /** The formal-cost triage (PA14): the journaled one when the run made it, else computed from the journal now (no model call). `computed` says which. */
  triage: TriageResult & { computed: boolean };
  hygiene: Array<{ check: string; result: string; detail?: string }>;
  literature: Array<{ title: string; url: string; verdict: string }>;
  /** A person's reference solution, when `--reference` supplied one. */
  reference?: string;
}

export interface Audit {
  runId?: string;
  problems: number;
  certified: number;
  spendUsd: number;
  sessions: number;
  sessionsWithoutCheck: number;
  /** Problems the gate stopped at their probe: no Lean progress. */
  gateStopsAfterProbe: number;
  dossiers: AuditDossier[];
  /** One record for every problem, certified or not (plan change LP1, "Length"). */
  lengths: LengthRecord[];
  /** The run's two slopes and its share of spend on lost holes (plan change VL2, "Length"). */
  slopes: LengthSlopes;
  /** Output tokens by role and kind (plan change CL0): one row for each role seen in the run. */
  outputKinds: OutputKindRow[];
  /** The exploration moves of the run's problems (plan change CX1). */
  moves: AuditMoves;
}

/** The router's exploration moves (plan change CX1) of each problem's own statement, and how many problems have each. */
export interface AuditMoves {
  problems: Array<{ problemId: string; moves: string[]; from: "journal" | "statement" | "none"; certified: boolean }>;
  /** For each move E1 to E12: the problems tagged with it, and the certified ones among them. */
  counts: Array<{ move: string; problems: number; certified: number }>;
}

export interface AuditSources {
  events: readonly HarnessEvent[];
  /** The text of a blob, or undefined. */
  blob?: (hash: string) => string | undefined;
  /** The messages of an attempt's transcript, or undefined. */
  transcript?: (attemptId: string) => unknown;
  reference?: (problemId: string) => string | undefined;
  /** The measured Lean length of a person's reference for a problem (`referenceLength`). */
  referenceLength?: (problemId: string) => LengthRecord["reference"];
}

const obj = (v: unknown): Record<string, unknown> | undefined => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);

/** The tool calls of a transcript by name, and the `lean_check` calls among them. */
function transcriptCalls(messages: unknown): Record<string, number> | undefined {
  if (!Array.isArray(messages)) return undefined;
  const calls: Record<string, number> = {};
  for (const message of messages) {
    const content = obj(message)?.content;
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      const p = obj(part);
      if (p?.type === "toolCall" && typeof p.name === "string") calls[p.name] = (calls[p.name] ?? 0) + 1;
    }
  }
  return calls;
}

export function audit(src: AuditSources): Audit {
  const events = src.events;
  const blob = (hash: string): string | undefined => {
    try {
      return src.blob?.(hash);
    } catch {
      return undefined;
    }
  };
  const problemClaim = new Map<string, string>();
  const claimProblem = new Map<string, string>();
  const claimStatement = new Map<string, string>();
  const parentOf = new Map<string, string>();
  const taskProblem = new Map<string, string>();
  for (const e of events) {
    if (e.type === "problem.registered") {
      problemClaim.set(e.data.problemId, e.data.claimId);
      claimProblem.set(e.data.claimId, e.data.problemId);
    } else if (e.type === "claim.created") {
      claimStatement.set(e.data.claimId, e.data.statement);
      if (e.data.parentId !== undefined) parentOf.set(e.data.claimId, e.data.parentId);
    } else if (e.type === "edge.added" && e.data.kind === "decomposes_into") {
      for (const to of e.data.to) if (!parentOf.has(to)) parentOf.set(to, e.data.from);
    } else if (e.type === "task.created" && e.data.problemId !== undefined) {
      taskProblem.set(e.data.taskId, e.data.problemId);
    }
  }
  const problemOfClaim = (claimId: string | undefined): string | undefined => {
    for (let id = claimId, hops = 0; id !== undefined && hops < 50; id = parentOf.get(id), hops++) {
      const found = claimProblem.get(id);
      if (found !== undefined) return found;
    }
    return undefined;
  };

  const outcomes = new Map<string, string>();
  const claimStatus = new Map<string, string>();
  for (const e of events) {
    if (e.type === "problem.finished") outcomes.set(e.data.problemId, e.data.outcome);
    else if (e.type === "claim.status_changed") claimStatus.set(e.data.claimId, e.data.to);
  }
  const certifiedOf = (problemId: string): boolean => {
    const status = claimStatus.get(problemClaim.get(problemId) as string);
    return status === "proved" || status === "refuted" || (status === undefined && ["proved", "refuted"].includes(outcomes.get(problemId) ?? ""));
  };

  // Attempts, with the problem each works for and what they charged.
  const attemptProblem = new Map<string, string>();
  const sessions = new Map<string, AuditSession>();
  const toolRuns = new Map<string, Record<string, number>>();
  const toolRunAttempt = new Map<string, string>();
  for (const e of events) {
    if (e.type === "attempt.started") {
      const problemId = (e.data.taskId !== undefined ? taskProblem.get(e.data.taskId) : undefined) ?? problemOfClaim(e.data.claimId);
      if (problemId !== undefined) attemptProblem.set(e.data.attemptId, problemId);
      sessions.set(e.data.attemptId, { attemptId: e.data.attemptId, site: e.data.site ?? SESSION_SITE, tools: {}, toolsFrom: "transcript", usd: 0 });
    } else if (e.type === "tool_run.started" && e.data.attemptId !== undefined) {
      const by = toolRuns.get(e.data.attemptId) ?? {};
      by[e.data.capability] = (by[e.data.capability] ?? 0) + 1;
      toolRuns.set(e.data.attemptId, by);
      toolRunAttempt.set(e.data.toolRunId, e.data.attemptId);
    }
  }
  const spend = new Map<string, Record<string, number>>();
  const addSpend = (problemId: string, site: string, usd: number) => {
    const by = spend.get(problemId) ?? {};
    by[site] = (by[site] ?? 0) + usd;
    spend.set(problemId, by);
  };
  const charged = new Set<string>();
  for (const e of events) {
    if (e.type === "attempt.finished") {
      const s = sessions.get(e.data.attemptId);
      if (s === undefined) continue;
      s.usd = e.data.usd;
      s.turns = e.data.turns;
      s.outcome = e.data.outcome;
      if (e.data.stoppedBy !== undefined) s.stoppedBy = e.data.stoppedBy;
      if (e.data.checks !== undefined) s.leanChecks = e.data.checks;
      charged.add(e.data.attemptId);
    }
  }
  // A session that never finished kept its charges.
  for (const e of events) if (e.type === "attempt.charged" && !charged.has(e.data.attemptId)) (sessions.get(e.data.attemptId) ?? { usd: 0 }).usd += e.data.usd;
  for (const s of sessions.values()) {
    const problemId = attemptProblem.get(s.attemptId);
    if (problemId !== undefined) addSpend(problemId, s.site, s.usd);
    const calls = transcriptCalls(src.transcript?.(s.attemptId));
    if (calls !== undefined) {
      s.tools = calls;
      if (s.leanChecks === undefined) s.leanChecks = calls.lean_check ?? 0;
    } else {
      s.toolsFrom = "tool_runs";
      s.tools = toolRuns.get(s.attemptId) ?? {};
    }
  }
  for (const e of events) {
    // Calls made inside a session are already in its totals.
    if (e.type === "model_call.finished" && e.data.attemptId === undefined && e.data.problemId !== undefined) addSpend(e.data.problemId, e.data.site ?? e.data.line, e.data.usd);
  }

  const leanErrors = new Map<string, string[]>();
  const gate = new Map<string, AuditGateAnswer[]>();
  const sketches = new Map<string, SketchRecord[]>();
  const sessionRecords = new Map<string, SessionRecord[]>();
  const refineStops = new Map<string, RefineStopRecord>();
  // Verdicts of the holes of each problem, by hole claim: the last one wins (a hole may have several sessions).
  const holeVerdicts = new Map<string, Map<string, string>>();
  const noteVerdict = (pid: string, key: string, verdict: unknown, reason?: unknown) => {
    if (typeof verdict !== "string") return;
    const by = holeVerdicts.get(pid) ?? new Map<string, string>();
    by.set(key, verdict === "too_hard" && typeof reason === "string" ? `${verdict} (${reason})` : verdict);
    holeVerdicts.set(pid, by);
  };
  // The validations of each problem's own claim, in journal order, with their file's blob.
  const ownValidations = new Map<string, Array<{ method: string; verdict: string; hash: string }>>();
  // `lean.check` runs made inside the problem's attempts: the input blob, and the duration once finished.
  const checkRuns = new Map<string, { problemId: string; inputHash: string; ms?: number }>();
  const hygiene = new Map<string, AuditDossier["hygiene"]>();
  const literature = new Map<string, AuditDossier["literature"]>();
  const informalNodes = new Map<string, Array<{ nodeId: string; data: unknown }>>();
  const triageNodes = new Map<string, Array<{ data: unknown }>>();
  const allowance = new Map<string, number>();
  // The moves M10's router journaled for a problem's own claim (`battery_run`, plan change CX1): the last run wins.
  const journaledMoves = new Map<string, string[]>();
  let searched = false;
  for (const e of events) {
    if (e.type === "problem.registered" && e.data.allowanceUsd !== undefined) allowance.set(e.data.problemId, e.data.allowanceUsd);
    else if (e.type === "tool_run.started" && e.data.capability === "lean.search") searched = true;
  }
  for (const e of events) {
    if (e.type === "validation.finished") {
      const own = claimProblem.get(e.data.claimId);
      if (own !== undefined) ownValidations.set(own, [...(ownValidations.get(own) ?? []), { method: e.data.method, verdict: e.data.verdict, hash: e.data.submissionHash }]);
    } else if (e.type === "tool_run.started" && e.data.capability === "lean.check" && e.data.attemptId !== undefined) {
      const pid = attemptProblem.get(e.data.attemptId);
      if (pid !== undefined) checkRuns.set(e.data.toolRunId, { problemId: pid, inputHash: e.data.inputHash });
    } else if (e.type === "tool_run.finished") {
      const run = checkRuns.get(e.data.toolRunId);
      if (run !== undefined) run.ms = e.data.durationMs;
    }
    if (e.type === "validation.finished" && e.data.verdict === "invalid" && e.data.reasons.length > 0) {
      const problemId = problemOfClaim(e.data.claimId);
      if (problemId !== undefined) leanErrors.set(problemId, [...(leanErrors.get(problemId) ?? []), e.data.reasons.join("\n")]);
    } else if (e.type === "budget.gated") {
      gate.set(e.data.problemId, [...(gate.get(e.data.problemId) ?? []), { site: e.data.site, action: e.data.action, by: e.data.by, reason: e.data.reason }]);
    } else if (e.type === "node.recorded") {
      const d = obj(e.data.data);
      const own = e.data.claimId !== undefined ? claimProblem.get(e.data.claimId) : undefined;
      if (e.data.kind === BATTERY_RUN && own !== undefined && Array.isArray(d?.moves)) journaledMoves.set(own, d.moves.filter((m): m is string => typeof m === "string"));
      const pid = typeof d?.problemId === "string" ? d.problemId : problemOfClaim(e.data.claimId);
      if (pid === undefined) continue;
      // The problem's own sketches: a hole's local redraft (DP7, `redraftOf`) is a blueprint of the hole, neither the problem's last sketch nor its file.
      if (e.data.kind === SKETCH_KIND) {
        if (d?.redraftOf === undefined) sketches.set(pid, [...(sketches.get(pid) ?? []), e.data.data as unknown as SketchRecord]);
      }
      else if (e.data.kind === SESSION_KIND) {
        sessionRecords.set(pid, [...(sessionRecords.get(pid) ?? []), e.data.data as unknown as SessionRecord]);
        const r = e.data.data as unknown as SessionRecord;
        noteVerdict(pid, r.claimId ?? r.taskId, r.verdict, r.reason);
      }
      else if (e.data.kind === HOLE_VERDICT_KIND) noteVerdict(pid, e.data.claimId ?? e.data.nodeId, d?.verdict, d?.reason);
      else if (e.data.kind === "m12_refine_stop") refineStops.set(pid, e.data.data as unknown as RefineStopRecord);
      else if (e.data.kind === "hygiene" && d !== undefined) hygiene.set(pid, [...(hygiene.get(pid) ?? []), { check: String(d.check ?? ""), result: String(d.result ?? ""), ...(typeof d.detail === "string" ? { detail: d.detail } : {}) }]);
      else if (e.data.kind === "literature" && d !== undefined && d.verdict !== "unrelated") literature.set(pid, [...(literature.get(pid) ?? []), { title: String(d.title ?? ""), url: String(d.url ?? ""), verdict: String(d.verdict ?? "") }]);
      else if (e.data.kind === TRIAGE_KIND) triageNodes.set(pid, [...(triageNodes.get(pid) ?? []), { data: e.data.data }]);
      else if (e.data.kind === "informal_proof") informalNodes.set(pid, [...(informalNodes.get(pid) ?? []), { nodeId: e.data.nodeId, data: e.data.data }]);
    }
  }

  const dossiers: AuditDossier[] = [];
  for (const problemId of problemClaim.keys()) {
    if (certifiedOf(problemId)) continue;
    const by = spend.get(problemId) ?? {};
    const mine = [...sessions.values()].filter((s) => attemptProblem.get(s.attemptId) === problemId);
    const records = sketches.get(problemId) ?? [];
    const last = records[records.length - 1];
    let sketch: AuditDossier["sketch"];
    if (last !== undefined) {
      let text = "";
      const raw = typeof last.submission === "string" ? blob(last.submission) : undefined;
      if (raw !== undefined) {
        try {
          const parsed = obj(JSON.parse(raw));
          text = typeof parsed?.aux === "string" || typeof parsed?.proof === "string" ? `${String(parsed?.aux ?? "")}${parsed?.aux ? "\n" : ""}${String(parsed?.proof ?? "")}` : raw;
        } catch {
          text = raw;
        }
      }
      const verdicts: Record<string, number> = {};
      for (const r of sessionRecords.get(problemId) ?? []) if (r.verdict !== undefined) verdicts[r.verdict] = (verdicts[r.verdict] ?? 0) + 1;
      sketch = {
        text: text.slice(0, SKETCH_CHARS),
        textMissing: raw === undefined,
        healthy: last.healthy,
        ...(last.problem !== undefined ? { problem: last.problem } : {}),
        ...(last.failureClass !== undefined ? { failureClass: last.failureClass } : {}),
        dropped: last.dropped ?? [],
        plannerRounds: records.filter(isRefinement).length,
        repairs: records.filter((r) => r.repairOf !== undefined).length,
        holeVerdicts: verdicts,
        ...(refineStops.has(problemId) ? { refineStop: (refineStops.get(problemId) as RefineStopRecord).reason } : {}),
      };
    }
    const informal = informalProofOfNodes(informalNodes.get(problemId) ?? [], () => undefined);
    const reference = src.reference?.(problemId);
    const journaled = triageOfNodes(triageNodes.get(problemId) ?? []);
    const plausible = (hygiene.get(problemId) ?? []).filter((h) => h.check === "plausible").at(-1)?.result;
    const triage: AuditDossier["triage"] = journaled !== undefined
      ? { ...journaled, computed: false }
      : {
          ...triageProblem({
            informal: informalProofOfNodes(informalNodes.get(problemId) ?? [], (hash) => blob(hash)),
            searched,
            plausible,
            budgetUsd: allowance.get(problemId),
          }),
          computed: true,
        };
    dossiers.push({
      problemId,
      outcome: outcomes.get(problemId) ?? "not finished",
      spendUsd: Object.values(by).reduce((a, b) => a + b, 0),
      spendBySite: by,
      sessions: mine,
      gate: gate.get(problemId) ?? [],
      leanErrors: (leanErrors.get(problemId) ?? []).slice(-3).map((t) => t.slice(0, LEAN_ERROR_CHARS)),
      ...(sketch !== undefined ? { sketch } : {}),
      ...(informal !== undefined ? { informal: { accepted: informal.accepted, verdicts: informal.verdicts, models: informal.models, stop: informal.stop } } : {}),
      triage,
      hygiene: hygiene.get(problemId) ?? [],
      literature: literature.get(problemId) ?? [],
      ...(reference !== undefined ? { reference } : {}),
    });
  }
  const lengths: LengthRecord[] = [];
  for (const problemId of problemClaim.keys()) {
    const certified = certifiedOf(problemId);
    const mine = [...sessions.values()].filter((s) => attemptProblem.get(s.attemptId) === problemId);
    const validations = ownValidations.get(problemId) ?? [];
    const records = sketches.get(problemId) ?? [];
    // The file measured: the certified proof, else the last failed check of the problem's own claim, else its last check, else the last sketch.
    let picked: { text: string; source: NonNullable<LengthRecord["file"]>["source"]; counted: "regions" | "file" } | undefined;
    const fromBlob = (hash: string | undefined): { text: string; counted: "regions" | "file" } | undefined => {
      const raw = hash === undefined ? undefined : blob(hash);
      if (raw === undefined) return undefined;
      try {
        const sub = extractSubmission(raw);
        return { text: `${sub.aux}\n${sub.proof}`, counted: "regions" };
      } catch {
        return { text: raw, counted: "file" };
      }
    };
    const lastOf = (pred: (v: { method: string; verdict: string }) => boolean) => [...validations].reverse().find((v) => pred(v) && blob(v.hash) !== undefined)?.hash;
    const order: Array<[NonNullable<LengthRecord["file"]>["source"], string | undefined]> = certified
      ? [["certified_validation", lastOf((v) => v.method === "kernel_replay" && v.verdict === "valid") ?? lastOf((v) => v.verdict === "valid")]]
      : [["last_failed_validation", lastOf((v) => v.verdict === "invalid")], ["last_validation", lastOf(() => true)]];
    for (const [source, hash] of order) {
      const got = fromBlob(hash);
      if (got !== undefined) {
        picked = { ...got, source };
        break;
      }
    }
    const lastSketch = records[records.length - 1];
    if (picked === undefined && lastSketch !== undefined && typeof lastSketch.submission === "string") {
      const raw = blob(lastSketch.submission);
      if (raw !== undefined) {
        let text = raw;
        try {
          const parsed = obj(JSON.parse(raw));
          if (typeof parsed?.aux === "string" || typeof parsed?.proof === "string") text = `${String(parsed?.aux ?? "")}\n${String(parsed?.proof ?? "")}`;
        } catch {
          // Not JSON: the text is the file.
        }
        picked = { text, source: "last_sketch", counted: "regions" };
      }
    }
    const verdicts: Record<string, number> = {};
    for (const v of holeVerdicts.get(problemId)?.values() ?? []) verdicts[v] = (verdicts[v] ?? 0) + 1;
    const sessionChecks = mine.filter((s) => s.leanChecks !== undefined);
    const runs = [...checkRuns.values()].filter((r) => r.problemId === problemId);
    const checkTimes: LengthRecord["checkTimes"] = [];
    for (const r of runs) {
      const input = r.ms === undefined ? undefined : blob(r.inputHash);
      if (input === undefined || r.ms === undefined) continue;
      try {
        const snippets = obj(JSON.parse(input))?.snippets;
        if (Array.isArray(snippets)) checkTimes.push({ chars: snippets.reduce((n: number, x) => n + (typeof obj(x)?.code === "string" ? (obj(x)?.code as string).length : 0), 0), ms: r.ms });
      } catch {
        // An input that is not JSON gives no size.
      }
    }
    const stopReasons: Record<string, number> = {};
    for (const s of mine) if (s.stoppedBy !== undefined) stopReasons[s.stoppedBy] = (stopReasons[s.stoppedBy] ?? 0) + 1;
    const reference = src.referenceLength?.(problemId);
    lengths.push({
      problemId,
      status: certified ? "certified" : "not certified",
      outcome: outcomes.get(problemId) ?? "not finished",
      ...(picked !== undefined
        ? {
            file: { source: picked.source, counted: picked.counted, lines: leanLines(picked.text), chars: picked.text.length, theorems: leanTheorems(picked.text).length },
            auxLemmas: auxLemmas(picked.text),
          }
        : {}),
      ...(lastSketch !== undefined ? { holes: { count: lastSketch.names.length, dropped: (lastSketch.dropped ?? []).length, healthy: lastSketch.healthy, verdicts } } : {}),
      ...(sessionChecks.length > 0 ? { leanChecks: sessionChecks.reduce((n, s) => n + (s.leanChecks ?? 0), 0) } : {}),
      leanCheckRuns: runs.length,
      checkTimes,
      stopReasons,
      ...(reference !== undefined ? { reference } : {}),
    });
  }
  const moveProblems: AuditMoves["problems"] = [...problemClaim.entries()].map(([problemId, claimId]) => {
    const journaled = journaledMoves.get(problemId);
    const statement = claimStatement.get(claimId);
    const certified = certifiedOf(problemId);
    if (journaled !== undefined) return { problemId, moves: journaled, from: "journal", certified };
    if (statement !== undefined) return { problemId, moves: routeStatement(statement).moves, from: "statement", certified };
    return { problemId, moves: [], from: "none", certified };
  });
  const moveCounts = MOVES.map((move) => {
    const tagged = moveProblems.filter((p) => p.moves.includes(move));
    return { move, problems: tagged.length, certified: tagged.filter((p) => p.certified).length };
  });
  const problemSpend = (pid: string) => Object.values(spend.get(pid) ?? {}).reduce((a, b) => a + b, 0);
  const slopes = lengthSlopes(events, blob, attemptProblem, claimStatus, problemSpend);
  for (const r of lengths) {
    const waste = slopes.byProblem.get(r.problemId);
    if (waste !== undefined) r.holeWaste = waste;
  }
  const finished = events.find((e) => e.type === "run.finished");
  const all = [...sessions.values()];
  return {
    ...(events[0]?.type === "run.started" ? { runId: events[0].data.runId } : {}),
    problems: problemClaim.size,
    certified: [...problemClaim.keys()].filter(certifiedOf).length,
    spendUsd: finished?.type === "run.finished" ? finished.data.usd : [...spend.values()].reduce((a, by) => a + Object.values(by).reduce((x, y) => x + y, 0), 0),
    sessions: all.length,
    sessionsWithoutCheck: all.filter((s) => (s.leanChecks ?? 0) === 0).length,
    gateStopsAfterProbe: gateReport(events)?.stoppedAtProbe ?? 0,
    dossiers,
    lengths,
    slopes: slopes.run,
    outputKinds: outputKinds({ events, blob, ...(src.transcript !== undefined ? { transcript: src.transcript } : {}) }),
    moves: { problems: moveProblems, counts: moveCounts },
  };
}

/** The statuses a hole is not lost in: Lean settled it, or a check accepted it. */
const KEPT_STATUSES = new Set(["proved", "computed"]);

/**
 * Plan change VL2: the run's two slopes, and what hole sessions spent on holes that were lost, read from the journal and the `lean.check` tool runs alone.
 * - Lean seconds per check against the locked prefix: every `lean.check` run that finished `ok` with its input blob in the directory; x is the Lean lines of the
 *   frozen lemmas (the texts of every `accepted_lemmas` node of the journal) found in the code before its AUX marker, so a check is measured by what Lean got.
 * - Input tokens per request against the frozen links: every session response (`attempt.charged`, a resent one left out) and one-shot call
 *   (`model_call.finished` outside an attempt) of a problem; x is the lemmas the problem's `accepted_lemmas` nodes held before it in the journal.
 * - The hole sessions' (`m12_session`) dollars on holes that end refuted (or with a Lean-checked negation), suspected false (a `suspect_false` node, the hole
 *   neither proved nor computed), or abandoned (a hole of a blueprint a later refinement round replaced, outside the current blueprints, neither proved nor computed).
 */
function lengthSlopes(
  events: readonly HarnessEvent[],
  blob: (hash: string) => string | undefined,
  attemptProblem: ReadonlyMap<string, string>,
  claimStatus: ReadonlyMap<string, string>,
  problemSpend: (problemId: string) => number,
): { run: LengthSlopes; byProblem: Map<string, HoleWaste> } {
  // The frozen lemmas' texts, and how many links each problem had locked so far in journal order.
  const frozenTexts = new Map<string, number>();
  const links = new Map<string, number>();
  const requests: Array<{ x: number; y: number }> = [];
  const checks = new Map<string, { inputHash: string }>();
  const timed: Array<{ inputHash: string; ms: number }> = [];
  const sessions: SessionRecord[] = [];
  const suspected = new Set<string>();
  const sketchesOf = new Map<string, SketchRecord[]>();
  for (const e of events) {
    if (e.type === "node.recorded") {
      const d = obj(e.data.data);
      if (e.data.kind === ACCEPTED_LEMMAS_KIND && Array.isArray(d?.lemmas)) {
        for (const l of d.lemmas) {
          const hash = obj(l)?.proofHash;
          const text = typeof hash === "string" ? blob(hash)?.trim() : undefined;
          if (text !== undefined && text !== "" && !frozenTexts.has(text)) frozenTexts.set(text, leanLines(text));
        }
        if (typeof d.problemId === "string") links.set(d.problemId, (links.get(d.problemId) ?? 0) + d.lemmas.length);
      } else if (e.data.kind === SESSION_KIND && typeof d?.problemId === "string" && typeof d.claimId === "string") sessions.push(e.data.data as unknown as SessionRecord);
      else if (e.data.kind === SUSPECT_FALSE_KIND && e.data.claimId !== undefined) suspected.add(e.data.claimId);
      else if (e.data.kind === SKETCH_KIND && typeof d?.problemId === "string") sketchesOf.set(d.problemId, [...(sketchesOf.get(d.problemId) ?? []), e.data.data as unknown as SketchRecord]);
    } else if (e.type === "attempt.charged" && e.data.retry === undefined) {
      const pid = attemptProblem.get(e.data.attemptId);
      if (pid !== undefined) requests.push({ x: links.get(pid) ?? 0, y: e.data.inputTokens });
    } else if (e.type === "model_call.finished" && e.data.attemptId === undefined && e.data.outcome === "ok" && e.data.problemId !== undefined) {
      requests.push({ x: links.get(e.data.problemId) ?? 0, y: e.data.inputTokens });
    } else if (e.type === "tool_run.started" && e.data.capability === "lean.check") {
      checks.set(e.data.toolRunId, { inputHash: e.data.inputHash });
    } else if (e.type === "tool_run.finished" && e.data.outcome === "ok") {
      const run = checks.get(e.data.toolRunId);
      if (run !== undefined) timed.push({ inputHash: run.inputHash, ms: e.data.durationMs });
    }
  }
  const checkPoints: Array<{ x: number; y: number }> = [];
  for (const t of timed) {
    const input = blob(t.inputHash);
    if (input === undefined) continue;
    let codes: string[];
    try {
      const snippets = obj(JSON.parse(input))?.snippets;
      if (!Array.isArray(snippets)) continue;
      codes = snippets.flatMap((s) => (typeof obj(s)?.code === "string" ? [obj(s)?.code as string] : []));
    } catch {
      continue;
    }
    let lines = 0;
    for (const code of codes) {
      const at = code.indexOf(AUX_BEGIN);
      const prefix = at < 0 ? code : code.slice(0, at);
      for (const [text, n] of frozenTexts) if (prefix.includes(text)) lines += n;
    }
    checkPoints.push({ x: lines, y: t.ms / 1000 });
  }

  // The holes each problem works now: its last healthy, registered blueprint's, and the holes of their redrafts, nested.
  const currentOf = (records: readonly SketchRecord[]): Set<string> => {
    const live = (r: SketchRecord) => r.healthy && r.registered;
    const now = new Set(records.filter((r) => r.redraftOf === undefined && live(r)).at(-1)?.holes ?? []);
    const queue = [...now];
    for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
      for (const h of records.filter((r) => r.redraftOf === id && live(r)).at(-1)?.holes ?? []) {
        if (now.has(h)) continue;
        now.add(h);
        queue.push(h);
      }
    }
    return now;
  };
  const byProblem = new Map<string, HoleWaste>();
  const problems = [...new Set(sessions.map((r) => r.problemId))];
  for (const pid of problems) {
    const records = sketchesOf.get(pid) ?? [];
    const current = currentOf(records);
    // A hole is abandoned when a refinement round's record comes after the record that made it, and it is not among the holes worked now.
    const replaced = (claimId: string): boolean => {
      const first = records.findIndex((r) => r.holes.includes(claimId));
      return first >= 0 && !current.has(claimId) && records.slice(first + 1).some((r) => isRefinement(r) && r.redraftOf === undefined && r.registered);
    };
    const mine = sessions.filter((r) => r.problemId === pid);
    const refutedBySession = new Set(mine.filter((r) => r.verdict === "statement_wrong" && r.negationValidated === true).map((r) => r.claimId));
    const classOf = (claimId: string): "false" | "suspect" | "abandoned" | undefined => {
      const status = claimStatus.get(claimId);
      if (status === "refuted" || refutedBySession.has(claimId)) return "false";
      if (status !== undefined && KEPT_STATUSES.has(status)) return undefined;
      if (suspected.has(claimId)) return "suspect";
      return replaced(claimId) ? "abandoned" : undefined;
    };
    const waste: HoleWaste = { usd: { false: 0, suspect: 0, abandoned: 0 }, holes: { false: 0, suspect: 0, abandoned: 0 }, sessionsUsd: 0, spendUsd: problemSpend(pid) };
    const counted = new Set<string>();
    for (const r of mine) {
      const usd = Number.isFinite(r.usd) ? r.usd : 0;
      waste.sessionsUsd += usd;
      const c = classOf(r.claimId);
      if (c === undefined) continue;
      waste.usd[c] += usd;
      if (!counted.has(r.claimId)) waste.holes[c] += 1;
      counted.add(r.claimId);
    }
    if (waste.spendUsd > 0) waste.share = (waste.usd.false + waste.usd.suspect + waste.usd.abandoned) / waste.spendUsd;
    byProblem.set(pid, waste);
  }
  const total: HoleWaste = { usd: { false: 0, suspect: 0, abandoned: 0 }, holes: { false: 0, suspect: 0, abandoned: 0 }, sessionsUsd: 0, spendUsd: 0 };
  for (const w of byProblem.values()) {
    for (const k of ["false", "suspect", "abandoned"] as const) {
      total.usd[k] += w.usd[k];
      total.holes[k] += w.holes[k];
    }
    total.sessionsUsd += w.sessionsUsd;
    total.spendUsd += w.spendUsd;
  }
  if (total.spendUsd > 0) total.share = (total.usd.false + total.usd.suspect + total.usd.abandoned) / total.spendUsd;
  return { run: { checkSeconds: fitLine(checkPoints), inputTokens: fitLine(requests), holeWaste: total }, byProblem };
}

/** A fence longer than any run of backticks in the text, so that third-party text cannot close it. */
function fenced(text: string): string[] {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return [fence, text, fence];
}

const usd = (n: number) => `$${n.toFixed(4)}`;
const counts = (r: Record<string, number>) => Object.entries(r).map(([k, v]) => `${k} x${v}`).join(", ") || "none";

const NOT_RECORDED = "not recorded";
const cell = (v: string | number | undefined): string => (v === undefined ? NOT_RECORDED : String(v));

/** The "Length" section (plan change LP1): every problem, then the success against reference length. */
function renderLength(lengths: readonly LengthRecord[], heading: string, slopes?: LengthSlopes): string[] {
  const out = [
    heading,
    "",
    "Lean lines are the lines that are neither blank nor only a comment (`--` and `/- -/`), of the file's `aux` and `proof` regions when the text has the markers, else of the whole text; characters count the same text. The file is the certified proof, else the problem's last failed check, else its last sketch. A number the journal does not hold is \"not recorded\".",
    "",
    "| Problem | Status | File (source) | Lines | Chars | `aux_` | Holes (verdicts) | `lean_check` | Check time vs size | Stopped by | Reference lines (theorems) |",
    "|---|---|---|---|---|---|---|---|---|---|---|",
  ];
  for (const r of lengths) {
    const times = r.checkTimes;
    const biggest = times.length === 0 ? undefined : times.reduce((x, y) => (y.chars > x.chars ? y : x));
    const timing = biggest === undefined ? NOT_RECORDED : `${times.length} timed; median ${median(times.map((t) => t.ms))} ms; largest ${biggest.chars} chars in ${biggest.ms} ms`;
    const holes = r.holes === undefined ? "none" : `${r.holes.count} (${r.holes.healthy ? "healthy" : "not healthy"}${r.holes.dropped > 0 ? `, ${r.holes.dropped} dropped` : ""}; ${counts(r.holes.verdicts)})`;
    const checks = r.leanChecks !== undefined ? String(r.leanChecks) : r.leanCheckRuns > 0 ? `${r.leanCheckRuns} tool runs` : NOT_RECORDED;
    out.push(
      `| \`${shown(r.problemId, 80)}\` | ${r.status} | ${r.file === undefined ? NOT_RECORDED : r.file.source.replace(/_/g, " ")} | ${cell(r.file?.lines)} | ${cell(r.file?.chars)} | ${cell(r.auxLemmas)} | ${holes} | ${checks} | ${timing} | ${Object.keys(r.stopReasons).length === 0 ? NOT_RECORDED : counts(r.stopReasons)} | ${r.reference === undefined ? "no reference" : `${r.reference.lines} (${r.reference.theorems})`} |`,
    );
  }
  out.push(
    "",
    "Success against reference length (reference lines counted the same way; the median is of the certified problems' Seshat lines):",
    "",
    "| Reference lines | Certified / total | Median Seshat lines (certified) |",
    "|---|---|---|",
  );
  for (const b of lengthBuckets(lengths)) out.push(`| ${b.bucket} | ${b.certified} / ${b.total} | ${cell(b.medianCertifiedLines)} |`);
  out.push("");
  if (slopes !== undefined) out.push(...renderSlopes(slopes));
  return out;
}

const num = (n: number): string => (Number.isInteger(n) ? String(n) : Number(n.toPrecision(4)).toString());

/** One fit as a sentence: its n, then the slope and intercept, or why there is none. */
function fitText(f: LineFit, unit: string, interceptUnit: string): string {
  if (f.slope === undefined || f.intercept === undefined) return `n = ${f.n}: ${f.reason ?? "no fit"}.`;
  return `n = ${f.n}: ${num(f.slope)} ${unit}, intercept ${num(f.intercept)} ${interceptUnit}.`;
}

/** The run's slopes (plan change VL2): two least-squares lines and the share of spend on lost holes. */
function renderSlopes(s: LengthSlopes): string[] {
  const w = s.holeWaste;
  const lost = w.usd.false + w.usd.suspect + w.usd.abandoned;
  const share = w.share === undefined ? "no spend recorded" : `${(100 * w.share).toFixed(1)}%`;
  return [
    "Slopes of the run (plan change VL2; ordinary least squares, fitted only on 3 points or more with some spread in x):",
    "",
    `- Lean seconds per check against the Lean lines of the locked prefix in the checked code: ${fitText(s.checkSeconds, "s per line", "s")}`,
    `- Input tokens per request against the frozen links of the request's problem: ${fitText(s.inputTokens, "tokens per link", "tokens")}`,
    w.sessionsUsd === 0 && w.spendUsd === 0
      ? "- Spend on holes that end false, suspect or abandoned by a refinement round: no hole session recorded."
      : `- Spend on holes that end false, suspect or abandoned by a refinement round: ${usd(lost)} of ${usd(w.spendUsd)} spent on the problems with hole sessions (${share}); false ${usd(w.usd.false)} (${w.holes.false} hole(s)), suspect ${usd(w.usd.suspect)} (${w.holes.suspect}), abandoned ${usd(w.usd.abandoned)} (${w.holes.abandoned}); all hole sessions ${usd(w.sessionsUsd)}.`,
    "",
  ];
}

/** The "Output tokens by role and kind" section (plan change CL0): what each role's output is made of, split by characters. */
function renderOutputKinds(rows: readonly OutputKindRow[], heading: string): string[] {
  const out = [
    heading,
    "",
    "Output tokens as the journal charged them, by role (else by site). A session's tokens are split across thinking, text outside tool calls and tool-call arguments from its transcript, in proportion to characters; a one-shot call's text is its stored response (at most one token per 4 characters) and the rest of its output is thinking that was not stored. A row with no transcript (a hole session of an older run) has no split: \"not recorded\". Prose share is text over the split tokens.",
    "",
    "| Role | Calls | Output tokens | Thinking | Text | Tool-call arguments | Prose share | Split covers |",
    "|---|---|---|---|---|---|---|---|",
  ];
  const share = (n: number, of: number) => `${Math.round((100 * n) / of)}%`;
  const kind = (n: number, of: number) => `${Math.round(n)} (${share(n, of)})`;
  for (const r of rows) {
    if (r.split <= 0) {
      out.push(`| ${r.role} | ${r.calls} | ${r.outputTokens} | ${NOT_RECORDED} | ${NOT_RECORDED} | ${NOT_RECORDED} | ${NOT_RECORDED} | 0% |`);
      continue;
    }
    const covers = `${share(Math.min(r.split, r.outputTokens), Math.max(r.outputTokens, 1))}${r.estimatedMessages > 0 ? `; ${r.estimatedMessages} message(s) estimated from characters` : ""}`;
    const thinking = `${kind(r.thinking, r.split)}${r.thinkingNotStored > 0 ? `, ${Math.round(r.thinkingNotStored)} not stored` : ""}`;
    out.push(`| ${r.role} | ${r.calls} | ${r.outputTokens} | ${thinking} | ${kind(r.text, r.split)} | ${kind(r.toolCalls, r.split)} | ${share(r.text, r.split)} | ${covers} |`);
  }
  if (rows.length === 0) out.push(`| none | 0 | 0 | ${NOT_RECORDED} | ${NOT_RECORDED} | ${NOT_RECORDED} | ${NOT_RECORDED} | 0% |`);
  out.push("");
  return out;
}

/** The "Exploration moves" section (plan change CX1): how many of the run's problems the router tags with each move. */
function renderMoves(m: AuditMoves, heading: string): string[] {
  const from = (f: AuditMoves["problems"][number]["from"]) => m.problems.filter((p) => p.from === f).length;
  const out = [
    heading,
    "",
    `The moves of each problem's own statement (documentation/classical.md, "Exploration moves"): ${from("journal")} journaled by M10's router, ${from("statement")} computed now from the statement, ${from("none")} with no statement in the journal. A problem has several moves or none; E7, E10 and E11 are never tagged.`,
    "",
    "| Move | What | Problems | Certified |",
    "|---|---|---|---|",
  ];
  for (const c of m.counts) out.push(`| ${c.move} | ${MOVE_NAMES[c.move as keyof typeof MOVE_NAMES]} | ${c.problems} | ${c.certified} |`);
  out.push("");
  return out;
}

/** The Markdown of an audit; `level` is the heading depth of its title (an ablation's arm is one level lower). */
export function renderAudit(a: Audit, title: string, level = 1): string[] {
  const h = (n: number) => "#".repeat(level + n);
  const out = [
    `${h(0)} ${title}`,
    "",
    `- Problems: ${a.problems}, certified: ${a.certified}, not certified: ${a.dossiers.length}.`,
    `- Spend: ${usd(a.spendUsd)}.`,
    `- Sessions: ${a.sessions}; with no \`lean_check\`: ${a.sessionsWithoutCheck}.`,
    `- Problems the budget gate stopped after the probe: ${a.gateStopsAfterProbe}.`,
    "",
  ];
  out.push(...renderLength(a.lengths, `${h(1)} Length`, a.slopes));
  out.push(...renderOutputKinds(a.outputKinds, `${h(1)} Output tokens by role and kind`));
  out.push(...renderMoves(a.moves, `${h(1)} Exploration moves`));
  for (const d of a.dossiers) {
    out.push(`${h(1)} \`${shown(d.problemId, 120)}\` (${d.outcome})`, "");
    out.push(`**Spend**: ${usd(d.spendUsd)}; by site: ${Object.entries(d.spendBySite).map(([s, v]) => `${s} ${usd(v)}`).join(", ") || "none"}.`, "");
    out.push(`**Sessions** (${d.sessions.length}):`, "");
    for (const s of d.sessions) {
      out.push(
        `- \`${s.attemptId}\` (${s.site}): ${s.turns ?? "?"} turn(s), ${s.leanChecks ?? "not recorded"} lean_check, stopped by ${s.stoppedBy ?? "not recorded"}${s.outcome !== undefined ? `, ${s.outcome}` : ""}; calls${s.toolsFrom === "tool_runs" ? " (tool runs: no transcript)" : ""}: ${counts(s.tools)}.`,
      );
    }
    out.push("", `**Budget gate** (${d.gate.length} answer(s)):`, "");
    for (const g of d.gate) out.push(`- ${g.site} ${g.action} by ${g.by}: ${shown(g.reason, 300)}`);
    out.push("", `**Last Lean errors** (first ${LEAN_ERROR_CHARS} characters):`, "");
    if (d.leanErrors.length === 0) out.push("None recorded.");
    for (const e of d.leanErrors) out.push(...fenced(e), "");
    if (d.sketch !== undefined) {
      const s = d.sketch;
      out.push(
        `**Last sketch or blueprint** (first ${SKETCH_CHARS} characters${s.textMissing ? "; the blob is not in the run directory" : ""}):`,
        "",
        ...fenced(s.text),
        "",
        `M12's records: ${s.healthy ? "healthy" : "not healthy"}${s.problem !== undefined ? `, problem: ${shown(s.problem, 300)}` : ""}${s.failureClass !== undefined ? `, class ${s.failureClass}` : ""}; dropped holes: ${s.dropped.length === 0 ? "none" : s.dropped.join(", ")}; planner rounds: ${s.plannerRounds}; repairs: ${s.repairs}; hole verdicts: ${counts(s.holeVerdicts)}${s.refineStop !== undefined ? `; refinement stopped: ${shown(s.refineStop, 200)}` : ""}.`,
        "",
      );
    } else out.push("**Last sketch or blueprint**: none recorded.", "");
    out.push(
      d.informal === undefined
        ? "**Informal proof**: none."
        : `**Informal proof**: ${d.informal.accepted ? "accepted" : "not accepted"}; verdicts: ${d.informal.verdicts.join(", ") || "none"}; models: planner ${d.informal.models.planner}, verifier ${d.informal.models.verifier}; stopped: ${d.informal.stop}.`,
      "",
    );
    out.push(`**Formal-cost triage**: ${d.triage.class} (${d.triage.computed ? "computed from the journal now" : "journaled by the run"}): ${d.triage.reasons.map((r) => shown(r, 200)).join("; ")}.`, "");
    out.push(`**Hygiene**: ${d.hygiene.length === 0 ? "none recorded" : d.hygiene.map((x) => `${x.check} ${x.result}${x.detail !== undefined ? ` (${shown(x.detail, 160)})` : ""}`).join("; ")}.`, "");
    out.push(`**Literature kept**: ${d.literature.length === 0 ? "none" : ""}`);
    for (const l of d.literature) out.push(`- ${shown(l.verdict, 20)}: "${shown(l.title, 160)}" (${shown(l.url, 200)})`);
    out.push("");
    if (d.reference !== undefined) out.push("**Reference solution** (supplied by a person; never read by a solving run):", "", ...fenced(d.reference), "");
  }
  return out;
}

/** The run directories under a path: the directory itself, or an ablation's arms (`arms/NAME/measure`). */
export function auditTargets(dir: string): Array<{ name: string; dir: string }> {
  const root = resolve(dir);
  if (existsSync(join(root, "journal.jsonl"))) return [{ name: "run", dir: root }];
  const arms = join(root, "arms");
  if (!existsSync(arms)) throw new RunSetupError(`${dir} is not a run or an ablation directory: it has no journal.jsonl and no arms/`);
  const found = readdirSync(arms)
    .sort()
    .flatMap((name) => [join(arms, name, "measure"), join(arms, name)].filter((d) => existsSync(join(d, "journal.jsonl"))).slice(0, 1).map((d) => ({ name, dir: d })));
  if (found.length === 0) throw new RunSetupError(`${dir} has no arm with a journal`);
  return found;
}

export interface AuditIo {
  /** A directory of `<problemId>.md` (or `.lean`) files: a person's reference solutions. */
  reference?: string | undefined;
  out: (line: string) => void;
}

function auditOf(dir: string, reference: string | undefined): Audit {
  const blobs = new BlobStore(join(dir, "blobs"));
  const transcripts = join(dir, "transcripts");
  return audit({
    events: readEvents(join(dir, "journal.jsonl")),
    blob: (hash) => {
      try {
        return blobs.get(hash);
      } catch {
        return undefined;
      }
    },
    transcript: (attemptId) => {
      const file = join(transcripts, `${attemptId}.json`);
      try {
        return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as unknown) : undefined;
      } catch {
        return undefined;
      }
    },
    ...(reference !== undefined
      ? {
          referenceLength: (problemId: string) => referenceLength(reference, problemId),
          reference: (problemId: string) => {
            const file = join(reference, `${problemId.replace(/[\\/]/g, "_")}.md`);
            return existsSync(file) ? readFileSync(file, "utf8") : undefined;
          },
        }
      : {}),
  });
}

/** `harness audit DIR [--reference DIR]`: writes `audit.md` and `length.json` into DIR (a run, or an ablation with one section per arm) and returns the path of `audit.md`. Reads only. */
export function auditCommand(dir: string, io: AuditIo): string {
  const root = resolve(dir);
  const reference = io.reference !== undefined ? resolve(io.reference) : undefined;
  if (reference !== undefined && !existsSync(reference)) throw new RunSetupError(`--reference ${io.reference} does not exist`);
  const targets = auditTargets(root);
  const lines: string[] = [];
  const records: Array<LengthRecord & { arm: string; runId?: string }> = [];
  const slopes: Array<LengthSlopes & { arm: string; runId?: string }> = [];
  const section = (name: string, dir: string, title: string, level: number) => {
    const a = auditOf(dir, reference);
    lines.push(...renderAudit(a, title, level));
    records.push(...a.lengths.map((r) => ({ arm: name, ...(a.runId !== undefined ? { runId: a.runId } : {}), ...r })));
    slopes.push({ arm: name, ...(a.runId !== undefined ? { runId: a.runId } : {}), ...a.slopes });
  };
  if (targets.length === 1 && targets[0]?.name === "run") section("run", targets[0].dir, "Audit", 1);
  else {
    lines.push("# Audit of an ablation", "", `${targets.length} arm(s), one section each.`, "");
    for (const t of targets) section(t.name, t.dir, `Arm ${t.name}`, 2);
  }
  writeFileSync(join(root, "length.json"), `${JSON.stringify({ records, slopes }, null, 2)}\n`);
  const file = join(root, "audit.md");
  writeFileSync(file, `${lines.join("\n")}\n`);
  io.out(`Audit: ${file}`);
  return file;
}
