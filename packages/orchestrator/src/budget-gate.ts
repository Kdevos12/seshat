import { type EventDataMap, hash32, type ImpasseAction, type ImpasseKind, type Journal, seeded, TASK_WRITER } from "@seshat/core";
import { attemptWeights, DEFAULT_GAMMA, posteriorOf, sample, UNIFORM } from "@seshat/fleet";
import { type BudgetAnswer, type BudgetAsk, type Decide, isInterrupted } from "@seshat/lines";
import { type Attempt, failureDepth, type FrontierEntry, type FrontierKind, type GrowthPoint } from "@seshat/memory";
import {
  type GateAnswer,
  type GateQuery,
  type GateSite,
  type GateVerdict,
  gateRule,
  type GateState,
  impasseAction,
  type Progress,
  probeCapUsd,
  probeVerdict,
  progressed,
  PRIOR_SESSION_USD,
  type ResolvedGate,
  widenRule,
} from "@seshat/scheduler";
import type { Ledger } from "./budget.ts";
import { DRAFT_MODE } from "./lean-draft.ts";
import { SHORT_PROBES, type TriageResult } from "./triage.ts";

/** A failed check at this depth or deeper typed every step and left only goals: Lean got somewhere (documentation/scheduler.md, "The budget gate"). */
export const PROGRESS_DEPTH = 5;

/** The kinds of frontier entry that count as Lean progress at the probe: a proved subclaim or `aux_` lemma, a case, a reduction. */
/** The overrides of the rule's `skip` by the model's `launch` that the gate accepts between two Lean progresses (IS8). */
export const MAX_OVERRIDES = 2;

const FRONTIER_PROGRESS_KINDS: readonly FrontierKind[] = ["subclaim", "case", "reduction"];

/** The length, in model responses, of the session the mean cost (or the first guess) stands for: a task bounded in turns is priced in proportion (12 is M12's `holeTurns`). */
const USUAL_SESSION_TURNS = 12;

/** The reason the gate gives when an accepted informal proof is what lets the problem widen. */
export const INFORMAL_PROGRESS = "an informal proof was accepted (not checked by Lean)";

type Gated = EventDataMap["budget.gated"];

export interface BudgetGateOptions {
  settings: ResolvedGate;
  journal: Journal;
  problemId: string;
  claimId: string;
  /** The problem's ledger: what is left is its limit and its ancestors' less what they spent. */
  ledger: Ledger;
  /** Seeds the Thompson draws and the floor's: the same seed and the same journal make the same answers. */
  seed: string | number;
  /** The ladder rung the problem is on. */
  rung: () => number;
  /** The consortium turn in progress, when the run has turns: a problem the gate stopped is looked at again in a later turn. */
  turn?: () => number | undefined;
  /** The attempts the problem's provers made, for the depth of the probe's check. */
  attemptIds: () => readonly string[];
  /** The ladder's measure of Lean progress now (new subclaims proved, fewer holes), when the run has a memory. */
  leanProgress?: () => Progress;
  /**
   * The verified frontier's entries now (`RunConfig.frontier.show`, plan change LH3): the probe counts a new one of the kinds subclaim (an accepted `aux_`
   * lemma included), case or reduction as Lean progress, outside a blueprint too. `evidence` entries never count. Absent: the measure is what it was.
   */
  frontierEntries?: () => readonly FrontierEntry[];
  /**
   * `RunConfig.longProof` (documentation/scheduler.md, "The budget gate"): a probe with Lean progress widens the problem whatever its class, within its allowance;
   * for a problem the triage called `long`, a session is launched while the frontier grows and the problem is stopped after `dryChecks` finished sessions in a row
   * that made it grow no more. `growth` is `frontierGrowth` (LH3). Absent: the rule alone.
   */
  longProof?: { dryChecks: number; growth: () => readonly GrowthPoint[] };
  /** Whether the problem has an accepted `informal_proof` node: an informal plan counts once as progress at the widening (PA5, task 51). */
  informalAccepted?: () => boolean;
  /** The problem's formal-cost triage, when the run has one and it is journaled (PA14): read from the journal, so a resumed run reads the same. */
  triage?: () => TriageResult | undefined;
  /** The weight of an attempt of an older epoch (`MemoryStore.weightOf`); absent: 1. */
  epochWeight?: (epoch: number) => number;
  /** Where the rule has no numbers; absent, or a site `off`: the rule alone. */
  decide?: Decide;
  log: (text: string) => void;
}

/** What a detector reports (plan change IS0): the problem, the claim the impasse is about when it is one, its kind and what was seen. */
export interface ImpasseReport {
  problemId: string;
  claimId?: string;
  kind: ImpasseKind;
  evidence: readonly string[];
}

/** The most characters of one line of an impasse's evidence. */
const EVIDENCE_CHARS = 300;

/**
 * Journals an impasse once per occurrence and returns the action to take (documentation/scheduler.md, "Impasses"): the policy table's
 * (`impasseAction`, `ask` under consortium human mode where it says so), journaled as `impasse.detected` by the orchestrator. An occurrence is a
 * problem, a kind and a claim: when the journal holds one already (this process reported it, or the one a resumed run continues), nothing is
 * written and the recorded action comes back with `fresh: false`, so that the caller keeps to what was decided without acting twice on a one-off
 * action. Detectors call it and take the action it returns; it changes no claim.
 */
export function reportImpasse(journal: Journal, report: ImpasseReport, o: { human?: boolean; log?: (text: string) => void; occurrence?: string } = {}): { action: ImpasseAction; fresh: boolean } {
  // `occurrence` tells apart the impasses of a kind that repeat on one claim (the gate's overrides): it is a line of the evidence, and a record matches only with it.
  const known = journal.projection.impasses(report.problemId).find((row) => row.data.kind === report.kind && row.data.claimId === report.claimId && (o.occurrence === undefined || row.data.evidence.includes(o.occurrence)));
  if (known !== undefined) return { action: known.data.action, fresh: false };
  const action = impasseAction(report.kind, o);
  const evidence = report.evidence.map((line) => (line.length <= EVIDENCE_CHARS ? line : `${line.slice(0, EVIDENCE_CHARS - 1)}…`));
  journal.emit(
    "impasse.detected",
    { problemId: report.problemId, ...(report.claimId !== undefined ? { claimId: report.claimId } : {}), kind: report.kind, evidence, action },
    TASK_WRITER,
  );
  o.log?.(`impasse ${report.kind}${report.claimId !== undefined ? ` on claim ${report.claimId}` : ""}: ${action} (${evidence.join("; ")})`);
  return { action, fresh: true };
}

/** What the gate answered, as a launch decides on it. */
export interface GateOutcome {
  action: Gated["action"];
  by: Gated["by"];
  reason: string;
  verdict: GateVerdict;
  decisionId?: string;
}

/**
 * The budget gate of one problem (documentation/scheduler.md, "The budget gate"): the deterministic rule of `@seshat/scheduler`
 * with the numbers of this problem, a Thompson draw from the claim's Beta posterior, and the journal. Every answer is written as
 * `budget.gated` with its numbers. Where the rule has none (a cold start, a tie) `decide` is asked at `budget.wave` or `budget.line`
 * with a state of counts and dollars; if it fails, the rule's own answer stands.
 */
export class BudgetGate {
  private readonly o: BudgetGateOptions;
  /** The Lean progress at the start, which a later measure is compared with. */
  private baseline: Progress | undefined;
  /** The ids of the frontier's entries when the probe began. */
  private frontierBaseline: Set<string> | undefined;

  constructor(options: BudgetGateOptions) {
    this.o = options;
  }

  /** The rows of this problem's gate answers, in order. */
  private rows(): Gated[] {
    return this.o.journal.projection.gates({ problemId: this.o.problemId }).map((g) => g.data);
  }

  /** The sessions a prover runs before the gate can end it. */
  get minSessions(): number {
    return this.o.settings.minSessions;
  }

  /**
   * Where the problem stands: no probe yet, probing, widened, or stopped after its probe. A stop is final within the turn it was given
   * in, and with the budget and the rung it was given at; a later turn, a new budget (what the team gave) or a ladder escalation puts
   * the problem back to `probing`, so the gate looks again with the draws of the new round (documentation/scheduler.md).
   */
  get stage(): "start" | "probing" | "wide" | "stopped" {
    const waves = this.rows().filter((g) => g.site === "wave");
    if (waves.some((g) => g.action === "widen")) return "wide";
    const stop = waves.filter((g) => g.action === "skip" && g.by !== "memory").at(-1);
    if (stop !== undefined) {
      const same = stop.turn === this.o.turn?.() && stop.rung === this.o.rung() && stop.budgetUsd === this.budgetUsd();
      return same ? "stopped" : "probing";
    }
    return waves.some((g) => g.action === "probe") ? "probing" : "start";
  }

  /** Whether a probe a cap cut may run one extension (`probeExtend`). */
  get probeExtend(): boolean {
    return this.o.settings.probeExtend;
  }

  /** The most the probe may spend in all: its cap, and three times it once its one extension is granted. */
  probeTotalUsd(capUsd: number): number {
    return capUsd * (this.extensions() > 0 ? 3 : 1);
  }

  /** What the probe has spent so far: its prover's attempts and the Lean draft that ran before them under the probe's ledger (the draft belongs to no task). */
  probeSpentUsd(taskId: string): number {
    const projection = this.o.journal.projection;
    return [...projection.attemptsOfTask(taskId), ...projection.attemptsOfNoTask(this.o.claimId)].reduce((sum, a) => sum + (a.usd ?? 0), 0);
  }

  /** The extensions granted to this problem: the probe rows after the first (a resumed run reads this, so that it grants none twice). */
  private extensions(): number {
    return Math.max(0, this.rows().filter((g) => g.site === "wave" && g.action === "probe").length - 1);
  }

  /** What the problem has left: the least of its own and its ancestors' limits less their spending. */
  remainingUsd(): number {
    let left = Number.POSITIVE_INFINITY;
    for (let ledger: Ledger | undefined = this.o.ledger; ledger !== undefined; ledger = ledger.parent) {
      if (ledger.limitUsd !== undefined) left = Math.min(left, ledger.limitUsd - ledger.usd);
    }
    return Math.max(0, left);
  }

  private budgetUsd(): number {
    return this.o.ledger.limitUsd ?? Math.max(this.remainingUsd(), Number.MIN_VALUE);
  }

  private state(): GateState {
    const remaining = this.remainingUsd();
    return { remainingUsd: Number.isFinite(remaining) ? remaining : this.budgetUsd(), budgetUsd: this.budgetUsd() };
  }

  /**
   * The sessions of the claim as the gate reads them, for its posterior and its prices: this run's and the earlier runs' of the chain, discounted per
   * run. A Lean draft is an attempt for the memory and the audit but no session, so the gate's numbers leave it out (one predicate, here).
   */
  private attempts(): Array<{ attempt: Attempt; usd: number | null }> {
    return this.o.journal.projection.attempts(this.o.claimId).filter((row) => row.settings?.mode !== DRAFT_MODE).map((row) => ({
      attempt: {
        attemptId: row.attempt_id,
        claimId: row.claim_id,
        prover: row.prover,
        iteration: row.iteration,
        model: row.model,
        ...(row.outcome !== null ? { outcome: row.outcome as Attempt["outcome"] } : {}),
        ...(row.failure_class !== null ? { failureClass: row.failure_class } : {}),
        epoch: row.epoch,
        runsAgo: row.runs_ago,
      } as Attempt,
      usd: row.finished_seq === null ? null : (row.usd ?? 0),
    }));
  }

  /** The success posterior of the claim, and how many attempts counted in it. */
  private posterior(): { beta: { alpha: number; beta: number }; counted: number } {
    const attempts = this.attempts().map((a) => a.attempt);
    const weigh = attemptWeights(attempts, { gamma: DEFAULT_GAMMA, epochWeight: this.o.epochWeight ?? (() => 1) });
    const p = posteriorOf(attempts, 0, weigh);
    return { beta: p.success, counted: p.attempts };
  }

  /** Whether the formal-cost triage called the problem `long`: a problem the Lean draft (`RunConfig.leanDraft`) does not start with. */
  get long(): boolean {
    return this.o.triage?.()?.class === "long";
  }

  /** What a session of this problem costs: the mean of the sessions paid on the claim, else M12's first guess. A Lean draft is no session: its cost is not in the mean. */
  sessionUsd(): number {
    const paid = this.attempts().flatMap(({ usd }) => (usd === null ? [] : [usd]));
    return paid.length === 0 ? PRIOR_SESSION_USD : paid.reduce((sum, usd) => sum + usd, 0) / paid.length;
  }

  /**
   * What a task costs if it uses its sessions: the sessions times what a session costs. The chance of success is not in the price: the
   * rule weighs the price by it (`share x remaining x pSuccess`), and counting it here too would count it twice.
   */
  taskUsd(sessions: number, turns?: number, sessionUsd?: number): number {
    // A session the line measured (`ScheduledTask.sessionUsd`) is priced as it is: its sessions are bounded in turns already.
    if (sessionUsd !== undefined && Number.isFinite(sessionUsd) && sessionUsd >= 0) return sessionUsd * Math.max(1, sessions);
    // A session that is bounded in turns costs in proportion to its bound: the mean (or the first guess) is for a session of the usual length.
    const scale = turns === undefined ? 1 : Math.max(1, turns) / USUAL_SESSION_TURNS;
    return this.sessionUsd() * Math.max(1, sessions) * scale;
  }

  /**
   * The numbers of the next answer. The draws come from a seeded source keyed by the request (the problem, the site and the prover and
   * session, or the task, or the round of the wave), not by the number of rows in the journal: provers that ask together read the same
   * row count, and the order they ask in is not the same from one execution to the next, but what each one asks is.
   */
  private draws(key: string): { pSuccess?: number; coldDraw: number; floorDraw: number } {
    const rng = seeded(hash32(`${String(this.o.seed)}\ngate\n${this.o.problemId}\n${key}`));
    const { beta, counted } = this.posterior();
    const thompson = sample(rng, beta);
    const coldDraw = sample(rng, UNIFORM);
    const floorDraw = rng();
    return { ...(counted > 0 ? { pSuccess: thompson } : {}), coldDraw, floorDraw };
  }

  private query(site: GateSite, estimateUsd: number, key: string, given?: number): GateQuery {
    const draws = this.draws(key);
    return {
      site,
      estimateUsd,
      ...(given !== undefined ? { pSuccess: given } : draws.pSuccess !== undefined ? { pSuccess: draws.pSuccess } : {}),
      coldDraw: draws.coldDraw,
      floorDraw: draws.floorDraw,
      rung: this.o.rung(),
    };
  }

  /** How many answers this problem holds for a site and a task already: the round of a request that is made more than once. */
  private round(site: GateSite, taskId?: string): number {
    return this.rows().filter((g) => g.site === site && g.taskId === taskId).length;
  }

  /** The state that a decision is asked about: counts and dollars, nothing of the mathematics. */
  private stateText(query: GateQuery, undecided: "cold_start" | "tie", threshold: number | undefined): string {
    const { counted } = this.posterior();
    const state = this.state();
    return [
      `site ${query.site}`,
      `why ${undecided === "cold_start" ? "no posterior yet" : "estimate within the margin of the threshold"}`,
      `attempts counted ${counted}`,
      `sessions paid ${this.attempts().filter((a) => a.usd !== null).length}`,
      `estimate ${query.estimateUsd.toFixed(4)} dollars`,
      `remaining ${state.remainingUsd.toFixed(4)} of ${state.budgetUsd.toFixed(4)} dollars`,
      ...(undecided === "tie" && threshold !== undefined ? [`threshold ${threshold.toFixed(4)} dollars`] : []),
      `rung ${query.rung}`,
    ].join("\n");
  }

  /** Breaks a cold start or a tie with `decide`, or keeps the rule's answer. */
  private async broken(answer: GateAnswer, query: GateQuery): Promise<{ verdict: GateVerdict; decisionId?: string }> {
    const { verdict, undecided } = answer;
    const decide = this.o.decide;
    const site = query.site === "wave" || query.site === "session" ? "budget.wave" : "budget.line";
    const asks = verdict.action;
    if (undecided === undefined || decide === undefined || decide.backendFor(site) === "off") return { verdict };
    try {
      const go = query.site === "wave" ? "widen" : "launch";
      const decision = await decide.decide({
        site,
        state: this.stateText(query, undecided, verdict.thresholdUsd),
        question: {
          type: "choice",
          instructions: "Is this launch worth its estimated price, given what is left of the budget? Answer launch or skip.",
          options: { launch: "pay the estimate and launch", skip: "do not launch" },
        },
        use: "order",
      });
      const action = decision.answer === "launch" ? go : decision.answer === "skip" ? "skip" : undefined;
      if (action === undefined) return { verdict };
      // IS8: the rule's `skip` wins over the model's `launch` unless the frontier changed since the last skip (and the overrides are not used up).
      if (asks === "skip" && action !== "skip") {
        const refusal = this.refuseOverride();
        if (refusal !== undefined) {
          return { verdict: { ...verdict, reason: `${verdict.reason}; ${site} answered ${String(decision.answer)} (${decision.backend}) and the rule's skip stands: ${refusal}` }, decisionId: decision.decisionId };
        }
        reportImpasse(
          this.o.journal,
          { problemId: this.o.problemId, claimId: this.o.claimId, kind: "gate_override", evidence: [`override by decision ${decision.decisionId}`, `${site} answered ${String(decision.answer)} against the rule's skip (${verdict.reason}); ${this.o.journal.projection.impasses(this.o.problemId).filter((r) => r.data.kind === "gate_override").length} earlier override(s)`] },
          { occurrence: `override by decision ${decision.decisionId}`, log: this.o.log },
        );
      }
      return {
        verdict: {
          ...verdict,
          action,
          by: "decide",
          exploration: false,
          reason: `${undecided === "cold_start" ? "no posterior" : "a tie within the margin"}: ${site} answered ${String(decision.answer)} (${decision.backend}); the rule alone said ${verdict.action}`,
        },
        decisionId: decision.decisionId,
      };
    } catch (error) {
      if (isInterrupted(error)) throw error;
      this.o.log(`gate: ${site} could not answer (${error instanceof Error ? error.message : String(error)}); the rule's answer stands`);
      return { verdict };
    }
  }

  private write(verdict: GateVerdict, where: { prover?: string; session?: number; taskId?: string }, decisionId?: string): GateOutcome {
    // The posterior the draw came from, so that the avoided spend can be audited from the journal.
    const { beta, counted } = this.posterior();
    const reason = verdict.pSuccess === undefined ? verdict.reason : `${verdict.reason} [posterior Beta(${beta.alpha.toFixed(2)}, ${beta.beta.toFixed(2)}) from ${counted} attempts]`;
    const data: Gated = {
      problemId: this.o.problemId,
      site: verdict.site,
      action: verdict.action,
      by: verdict.by,
      estimateUsd: verdict.estimateUsd,
      remainingUsd: verdict.remainingUsd,
      budgetUsd: verdict.budgetUsd,
      share: verdict.share,
      ...(verdict.pSuccess !== undefined ? { pSuccess: verdict.pSuccess } : {}),
      ...(verdict.thresholdUsd !== undefined ? { thresholdUsd: verdict.thresholdUsd } : {}),
      rung: verdict.rung,
      exploration: verdict.exploration,
      ...(verdict.progress !== undefined ? { progress: verdict.progress } : {}),
      ...(where.prover !== undefined ? { prover: where.prover } : {}),
      ...(where.session !== undefined ? { session: where.session } : {}),
      ...(where.taskId !== undefined ? { taskId: where.taskId } : {}),
      ...(decisionId !== undefined ? { decisionId } : {}),
      ...(verdict.floorDraw !== undefined ? { floorDraw: verdict.floorDraw } : {}),
      ...(verdict.floorFraction !== undefined ? { floorFraction: verdict.floorFraction } : {}),
      ...(this.o.turn?.() !== undefined ? { turn: this.o.turn() as number } : {}),
      reason,
    };
    this.o.journal.emit("budget.gated", data, TASK_WRITER);
    this.o.log(`gate: ${verdict.site} ${verdict.action} by ${verdict.by}: ${verdict.reason}`);
    return { action: data.action, by: data.by, reason: data.reason, verdict, ...(decisionId !== undefined ? { decisionId } : {}) };
  }

  /** The problem's first launch (PB2): one prover, one session, at most a tenth of its budget. Recorded once. */
  probe(): { capUsd: number } {
    // The frontier's growth is read from here on: the probe's own.
    if (this.o.frontierEntries !== undefined) this.frontierBaseline = new Set(this.o.frontierEntries().map((e) => e.id));
    const state = this.state();
    const capUsd = probeCapUsd(state.budgetUsd, this.o.settings);
    if (this.rows().some((g) => g.site === "wave" && g.action === "probe")) return { capUsd };
    this.write(probeVerdict({ estimateUsd: this.sessionUsd(), rung: this.o.rung() }, state, this.o.settings), { prover: "p1", session: 1 });
    return { capUsd };
  }

  /**
   * After a probe: whether its session was cut by the probe's own cap, while it was still working (the attempt ended for want of budget, and
   * what the task spent reached the cap), with no Lean progress to show for it, whether or not it had made a Lean check yet (fib-calB-1: a
   * model that thought for the whole cap and was cut as it called its first tool had told the gate nothing either). Then the probe has told the
   * gate nothing and gets one extension, journaled as a second `probe` row of the wave with the reason in words (no new field): the
   * cap of the new probe ledger is twice the probe's. At most one per problem. Undefined: no extension.
   */
  extension(who: { taskId: string; capUsd: number }): { capUsd: number } | undefined {
    if (!this.o.settings.probeExtend || this.extensions() > 0 || this.remainingUsd() <= 0) return undefined;
    const projection = this.o.journal.projection;
    const attempts = projection.attemptsOfTask(who.taskId);
    const last = attempts.at(-1);
    if (last === undefined || last.finished_seq === null || last.outcome !== "budget_exhausted") return undefined;
    if (this.probeSpentUsd(who.taskId) < who.capUsd * (1 - 1e-9)) return undefined;
    const ids = new Set(attempts.map((a) => a.attempt_id));
    const checks = projection.validationsOfProblem(this.o.problemId).filter((v) => v.attempt_id !== null && ids.has(v.attempt_id)).length;
    if (this.progress() !== undefined) return undefined;
    const state = this.state();
    const extensionUsd = 2 * who.capUsd;
    const verdict = probeVerdict({ estimateUsd: this.sessionUsd(), rung: this.o.rung() }, state, this.o.settings);
    this.write(
      { ...verdict, share: Math.min(1, 2 * this.o.settings.probeFraction), reason: `the probe was cut by its cap ${checks === 0 ? "before its first Lean check" : `after ${checks} Lean check${checks === 1 ? "" : "s"}`}: one extension of ${extensionUsd.toFixed(4)} dollars` },
      { prover: "p1", session: last.iteration + 1 },
    );
    return { capUsd: extensionUsd };
  }

  /**
   * The place in the journal of the newest Lean progress of the problem (IS8): a finished attempt whose check passed or typed every step, and an entry of
   * the frontier that is a subclaim, a case or a reduction, evidence aside (a hole proved is one of those). Undefined: none. The ladder's measure
   * (`leanProgress`) has no place in the journal and is not read here.
   */
  private lastProgressSeq(): number | undefined {
    const seqs: number[] = [];
    const projection = this.o.journal.projection;
    for (const id of this.o.attemptIds()) {
      const row = projection.attempt(id);
      if (row?.finished_seq == null) continue;
      if (row.outcome === "valid" || (row.outcome === "invalid" && failureDepth(row.failure_class ?? undefined) >= PROGRESS_DEPTH)) seqs.push(row.finished_seq);
    }
    for (const e of this.o.frontierEntries?.() ?? []) if (!e.evidence && FRONTIER_PROGRESS_KINDS.includes(e.kind)) seqs.push(e.seq);
    return seqs.length === 0 ? undefined : Math.max(...seqs);
  }

  /**
   * Why the model's `launch` may not override the rule's `skip` (IS8), or undefined when it may. A `launch` must name a frontier change since the last
   * skip: Lean progress, a frontier entry or a hole proved after the problem's last skipped gate answer. The model's answer carries no structured reason, so the
   * data decides, not its text. And after two overrides with no Lean progress since the last of them, none is accepted.
   */
  private refuseOverride(): string | undefined {
    const progress = this.lastProgressSeq();
    const lastSkip = this.o.journal.projection.gates({ problemId: this.o.problemId }).filter((g) => g.action === "skip").at(-1)?.seq;
    if (progress === undefined || (lastSkip !== undefined && progress <= lastSkip)) return "no Lean progress and no new frontier entry since the last skip";
    const overrides = this.o.journal.projection.impasses(this.o.problemId).filter((r) => r.data.kind === "gate_override" && r.seq > progress).length;
    return overrides >= MAX_OVERRIDES ? `${overrides} overrides since the last Lean progress: the next is refused` : undefined;
  }

  /** The Lean progress since the problem began: the ladder's measure, else the depth of the probe's check. Undefined: none. */
  progress(): string | undefined {
    if (this.o.leanProgress !== undefined) {
      this.baseline ??= this.o.leanProgress();
      const why = progressed(this.baseline, this.o.leanProgress());
      if (why !== undefined) return why;
    }
    if (this.o.frontierEntries !== undefined) {
      this.frontierBaseline ??= new Set();
      const grew = this.o.frontierEntries().find((e) => !e.evidence && FRONTIER_PROGRESS_KINDS.includes(e.kind) && !this.frontierBaseline?.has(e.id));
      if (grew !== undefined) return `the frontier grew: ${grew.kind}: ${grew.statement}`;
    }
    const projection = this.o.journal.projection;
    for (const id of this.o.attemptIds()) {
      const row = projection.attempt(id);
      if (row?.outcome === "valid") return "a proof passed the fast check";
      if (row?.outcome === "invalid" && failureDepth(row.failure_class ?? undefined) >= PROGRESS_DEPTH) {
        return `a check typed every step and left ${row.failure_class === "holes" ? "holes" : "goals"} (${row.failure_class})`;
      }
    }
    return undefined;
  }

  /** The most a problem the triage called `short` may spend on its provers in all (a few probes), or undefined: no cap (PA14). */
  shortCap(): number | undefined {
    return this.o.triage?.()?.class === "short" ? SHORT_PROBES * probeCapUsd(this.budgetUsd(), this.o.settings) : undefined;
  }

  /** After the probe: whether the problem widens to `provers` provers (PB2). Only Lean progress widens, except for the floor's fraction. */
  async widen(provers: number): Promise<GateOutcome> {
    let why = this.progress();
    // The formal-cost triage `skip` (PA14): a probe with no Lean progress is the whole of the problem; no informal credit, no floor.
    const triage = this.o.triage?.();
    if (triage?.class === "skip" && why === undefined) {
      const state = this.state();
      return this.write(
        {
          site: "wave",
          action: "skip",
          by: "progress",
          estimateUsd: Math.max(1, provers) * this.sessionUsd(),
          remainingUsd: state.remainingUsd,
          budgetUsd: state.budgetUsd,
          share: this.o.settings.share.wave,
          rung: this.o.rung(),
          exploration: false,
          progress: false,
          reason: `the probe made no Lean progress and the formal-cost triage says skip (${triage.reasons.join("; ")}): the problem does not widen`,
        },
        { prover: "p1" },
      );
    }
    // An accepted informal proof counts as progress once (PA5): a later probe or judgement does not count it again.
    if (why === undefined && this.o.informalAccepted?.() === true && !this.rows().some((g) => g.site === "wave" && g.reason.includes(INFORMAL_PROGRESS))) why = INFORMAL_PROGRESS;
    const estimate = Math.max(1, provers) * this.sessionUsd();
    // Long proofs follow the frontier (LP4): Lean progress at the probe widens the problem, as it keeps a long problem's sessions going. The formula's one
    // Thompson draw from a posterior of one or two attempts would otherwise decide alone (LP6's real run: a problem with frozen links skipped on a draw of 0.002).
    // The informal credit alone is not Lean progress; a wave the problem's allowance cannot pay goes to the formula.
    const state = this.state();
    if (this.o.longProof !== undefined && why !== undefined && why !== INFORMAL_PROGRESS && estimate <= state.remainingUsd) {
      return this.write(
        {
          site: "wave",
          action: "widen",
          by: "progress",
          estimateUsd: estimate,
          remainingUsd: state.remainingUsd,
          budgetUsd: state.budgetUsd,
          share: this.o.settings.share.wave,
          rung: this.o.rung(),
          exploration: false,
          progress: true,
          reason: `the probe made Lean progress (${why}) and long proofs follow the frontier: the problem widens`,
        },
        { prover: "p1" },
      );
    }
    const query = { ...this.query("wave", estimate, `wave:${this.rows().filter((g) => g.site === "wave").length}`), progress: why !== undefined };
    const answer = widenRule(query, this.state(), this.o.settings);
    const { verdict, decisionId } = await this.broken(answer, query);
    return this.write(why === undefined ? verdict : { ...verdict, reason: why === INFORMAL_PROGRESS ? `${verdict.reason} (${why})` : `${verdict.reason} (Lean progress: ${why})` }, { prover: "p1" }, decisionId);
  }

  /**
   * The finished sessions of the problem, newest last, that closed nothing: the run at the end of the attempts, each counted unless the frontier grew while it ran
   * (between the end of the session before it and its own). Resumable: it is read from the journal alone.
   */
  private dryRun(growth: readonly GrowthPoint[]): number {
    const grew = growth.flatMap((p, i) => (i > 0 && p.score > (growth[i - 1] as GrowthPoint).score ? [p.seq] : []));
    const ends = this.o.attemptIds().flatMap((id) => this.o.journal.projection.attempt(id)?.finished_seq ?? []).sort((a, b) => a - b);
    let dry = 0;
    let before = 0;
    for (const end of ends) {
      dry = grew.some((seq) => seq > before && seq <= end) ? 0 : dry + 1;
      before = end;
    }
    return dry;
  }

  /** A session of a `long` problem: the frontier's growth decides, not the formula (the formula would stop a problem that is closing its holes). Undefined: not one. */
  private longSession(who: { prover: string; session: number }): GateOutcome | undefined {
    const long = this.o.longProof;
    if (long === undefined || this.o.triage?.()?.class !== "long") return undefined;
    const dry = this.dryRun(long.growth());
    const stop = dry >= long.dryChecks;
    const state = this.state();
    return this.write(
      {
        site: "session",
        action: stop ? "skip" : "launch",
        by: "progress",
        estimateUsd: this.sessionUsd(),
        remainingUsd: state.remainingUsd,
        budgetUsd: state.budgetUsd,
        share: this.o.settings.share.session,
        rung: this.o.rung(),
        exploration: false,
        progress: !stop,
        reason: stop
          ? `the problem is long and its last ${dry} finished session(s) closed no hole and added nothing to the frontier (the limit is ${long.dryChecks}): it stops`
          : `the problem is long and its frontier grew within the last ${long.dryChecks} finished sessions (${dry} without growth): the session goes on`,
      },
      who,
    );
  }

  /** Before a session of a widened prover. */
  async session(who: { prover: string; session: number }): Promise<GateOutcome> {
    const long = this.longSession(who);
    if (long !== undefined) return long;
    const query = this.query("session", this.sessionUsd(), `session:${who.prover}:${who.session}`);
    const answer = gateRule(query, this.state(), this.o.settings);
    const { verdict, decisionId } = await this.broken(answer, query);
    return this.write(verdict, who, decisionId);
  }

  /**
   * Before a line's task is worked (`budget.line` where there are no numbers). `sessions` is the task's budget in sessions, `turns` the bound of a session in
   * model responses when it has one, `sessionUsd` what the line measured a session of its tasks to cost (`ScheduledTask.sessionUsd`), when it gave it.
   */
  async task(who: { taskId: string; sessions?: number; turns?: number; sessionUsd?: number }): Promise<GateOutcome> {
    const query = this.query("task", this.taskUsd(who.sessions ?? 1, who.turns, who.sessionUsd), `task:${who.taskId}:${this.round("task", who.taskId)}`);
    const answer = gateRule(query, this.state(), this.o.settings);
    const { verdict, decisionId } = await this.broken(answer, query);
    return this.write(verdict, { taskId: who.taskId }, decisionId);
  }

  /** The hook a line calls (`problem.budget.ask`, documentation/lines.md): the line gives the estimate and may give the chance of success. */
  async ask(request: BudgetAsk): Promise<BudgetAnswer> {
    if (!Number.isFinite(request.estimateUsd) || request.estimateUsd < 0) throw new RangeError(`the estimate of a launch is a non-negative number of dollars, got ${String(request.estimateUsd)}`);
    if (request.pSuccess !== undefined && !(Number.isFinite(request.pSuccess) && request.pSuccess >= 0 && request.pSuccess <= 1)) {
      throw new RangeError(`the chance of success of a launch is from 0 to 1, got ${String(request.pSuccess)}`);
    }
    const query = this.query(request.site, request.estimateUsd, `${request.site}:${request.taskId ?? ""}:${this.round(request.site, request.taskId)}`, request.pSuccess);
    const answer = gateRule(query, this.state(), this.o.settings);
    const { verdict, decisionId } = await this.broken(answer, query);
    const out = this.write(verdict, request.taskId !== undefined ? { taskId: request.taskId } : {}, decisionId);
    return {
      action: out.action === "launch" ? "launch" : "skip",
      by: out.by,
      reason: out.reason,
      exploration: out.verdict.exploration,
      ...(out.verdict.thresholdUsd !== undefined ? { thresholdUsd: out.verdict.thresholdUsd } : {}),
    };
  }

  /** A claim certified under the same environment is not relaunched (PB5). */
  memorySkip(reason: string): GateOutcome {
    const state = this.state();
    return this.write(
      {
        site: "wave",
        action: "skip",
        by: "memory" as const,
        // What the probe would have cost: a floor on what skipping the problem avoids.
        estimateUsd: this.sessionUsd(),
        remainingUsd: state.remainingUsd,
        budgetUsd: state.budgetUsd,
        share: this.o.settings.share.wave,
        rung: this.o.rung(),
        exploration: false,
        reason,
      },
      {},
    );
  }
}
