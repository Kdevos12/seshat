import { Agent, type AgentMessage, type AgentTool, type AgentToolResult, type ThinkingLevel } from "@earendil-works/pi-agent-core";
import { type CacheRetention, createAssistantMessageEventStream, StringEnum, Type, type Api, type AssistantMessage, type Model, type Models } from "@earendil-works/pi-ai";
import type { ImpasseAction, ImpasseKind, LeanCheckStatus, Submission, TokenCost, ValidationReport } from "@seshat/core";
import { estimateTokens } from "@seshat/context";
import { messageOf } from "@seshat/registry";
import { impasseAction } from "@seshat/scheduler";
import { contextTokens, type Ledger, messageCost } from "./budget.ts";
import { formatCheck, summarizeCheck } from "./feedback.ts";
import type { SessionHooks } from "./line-runtime.ts";
import type { PriceBook } from "./prices.ts";
import { keepReasoning } from "./history.ts";
import { maskOldChecks } from "./mask.ts";
import { composePacket, type FrozenState } from "./packet.ts";
import { REQUEST_RETRY, type RequestRetry, retryingStream, type RetryPolicy } from "./retry.ts";
import type { Workbench } from "./problem.ts";
import { WRAP_UP } from "./prompt.ts";
import { isTurnEnded, type Turn } from "./turns.ts";

/**
 * Why a session ended: `model` (the model stopped calling tools), `turns` or `context` (a limit of
 * the session), `budget` (the problem's budget), `solved` (this session found the candidate),
 * `aborted` (another prover found it, or the run was stopped), `error`, `turn` (the consortium turn
 * ended: the session stops after the response in flight, with no request for notes), `stuck` (cold restarts, `SessionOptions.stuck`: the same
 * failure on the same goal in several checks in a row), `refused_checks` (plan change IS5: `REFUSED_CHECKS_END` checks in a row that the harness refused
 * before Lean ran them, a `refused_checks` impasse whose action is `stop_session`), `oscillation` (plan change IS4, `SessionOptions.oscillation`: the checks
 * Lean answered show no fall in errors over `OSCILLATION_WINDOW` checks, or a `sorry` count that rose at two checks in a row; an `oscillation` impasse whose action is `stop_session`),
 * or `line:<id>` (an enabled line's `afterCheck` stopped it).
 */
export type SessionStop = "model" | "turns" | "context" | "budget" | "solved" | "aborted" | "error" | "turn" | "stuck" | "refused_checks" | "oscillation" | `line:${string}`;

export interface SessionLimits {
  /** Model responses in one session. */
  turns: number;
  /** Prompt size, in tokens, past which the session ends, before the context degrades. */
  contextTokens: number;
}

/** Reasons a problem's signal is aborted with. */
export const ABORT_SOLVED = "solved";
export const ABORT_BUDGET = "budget";
export const ABORT_STOPPED = "stopped";

/**
 * How a session's requests are built from a line's context packet (plan change PD2, documentation/lines.md):
 * `prefix_tail` (the default) sends the prefix frozen at the first request and a tail compiled again for each request;
 * `append_only` sends the compiled packet on the first request and, after it, the session's own messages as they come,
 * without compiling the packet again; `recompiled` is the measurement arm of PE5, a prefix and tail compiled again
 * for each request, the prefix included, so that nothing of it is frozen.
 */
export type PacketMode = "prefix_tail" | "append_only" | "recompiled";

export const PACKET_MODES: readonly PacketMode[] = ["prefix_tail", "append_only", "recompiled"];

export interface SessionOptions {
  models: Models;
  model: Model<Api>;
  thinkingLevel: ThinkingLevel;
  /** Sent with each of the session's requests (a line sampled it: documentation/fleet.md); absent: the provider's own. */
  temperature?: number;
  /** Sent with each request as the provider's `top_p` sampling parameter (a role's setting, documentation/models-setup.md, "Roles"); OpenAI-compatible adapters act on it. Absent: the provider's own. */
  topP?: number;
  systemPrompt: string;
  prompt: string;
  workbench: Workbench;
  attemptId: string;
  actor: string;
  limits: SessionLimits;
  /** Charged with every model response. */
  ledger: Ledger;
  /**
   * Told of every model response's cost as it is charged, so that the journal keeps what a session that never finishes spent.
   * A response that a transient error cut, and whose request was sent again, comes with `retry` (documentation/m0-loop.md, "Transient errors").
   */
  onCharge?: (cost: TokenCost, retry?: RequestRetry) => void;
  /** The problem's signal, aborted with `ABORT_SOLVED`, `ABORT_BUDGET` or `ABORT_STOPPED`. */
  signal: AbortSignal;
  /** When a limit ends the session, ask the model for its notes (one more response). */
  wrapUp: boolean;
  /** The consortium turn, when the run has them: once it is over the session sends no more requests (documentation/human.md). */
  turn?: Turn;
  /**
   * The team's veto of a check: the reason a proof is not run, or undefined. It comes before the lines'
   * guards, and the call is no check.
   */
  veto?: (proposal: { aux: string; proof: string; strategy?: string }) => string | undefined;
  /**
   * What the team said (its hints and what it asks), as sections. They are in the opening prompt; when a line's
   * `contextPacket` replaces the messages after the system prompt they would be lost, so they are added to the
   * packet's tail (never to its frozen prefix) in every request (documentation/human.md, "The team's answers").
   */
  teamSections?: ReadonlyArray<{ title: string; text: string }>;
  /** Tools besides lean_check, for this session's attempt. */
  tools?: AgentTool<never, unknown>[];
  /**
   * Names of the ones of `tools` that end the session's work (a hole session's verdict) and do not explore: the turn guard (task 51d)
   * neither counts them as exploring tools nor refuses them. Absent, every tool of `tools` explores.
   */
  endingTools?: readonly string[];
  /** The enabled lines' hooks inside the session: the context packet, and the look at each check. */
  lines?: SessionHooks;
  /**
   * Labels that `lean_check` takes as its optional `strategy` argument: what the model says it is
   * trying. Set only when an enabled line classifies strategies; absent, the tool is M0's.
   */
  strategies?: readonly string[];
  /**
   * The prompt cache retention asked of the provider with every request (pi-ai's `cacheRetention`:
   * `none`, `short` or `long`). Absent: the provider's own default. The option is on pi-ai's
   * request options for every provider, and one that does not use it ignores it.
   */
  cacheRetention?: CacheRetention;
  /** The host's prices: the session's charges are computed from them when they cover the model (documentation/m0-loop.md, "Prices"). */
  prices?: PriceBook;
  /**
   * Rewrites the messages of each request after the context packet is compiled (a mode that keeps or trims the
   * history). Whatever it returns, the harness puts back the reasoning of the assistant messages that belong to a
   * tool-call loop and that the rewrite dropped (`keepReasoning`).
   */
  rewriteHistory?: (messages: AgentMessage[]) => AgentMessage[] | Promise<AgentMessage[]>;
  /**
   * Masks the check results older than the last four, in batches of four (plan change CA6, `mask.ts`): in what is sent, never in the
   * journal. It runs before `rewriteHistory`, through the same hook. Absent: off.
   */
  maskOldChecks?: boolean;
  /** How the requests are built from a line's context packet; absent: `prefix_tail`. */
  packetMode?: PacketMode;
  /**
   * Gives the session the tool `lean_edit(region, old, new)` besides `lean_check` (plan change CA5, documentation/m0-loop.md, "The edit
   * tool"): it replaces the one occurrence of `old` in the region as the session last checked it, and runs the same check. Absent: no such tool.
   */
  editTool?: boolean;
  /**
   * Text to append to the answer of a check that ran Lean (plan change CA22: the verified `lean.search` hits, `RunConfig.leanSearch`). It is
   * called after the line hooks, with the check's report, and its answer goes after `formatCheck`'s own, in a section of its own; it is not part of
   * `details.summary`, so the masked form of an old check (`mask.ts`) does not keep it. Undefined or a failure: the answer as it is.
   * Absent: no such hook, and the answer is what it always was.
   */
  appendToCheck?: (report: ValidationReport, signal?: AbortSignal) => Promise<string | undefined>;
  /**
   * The classical battery on the `sorry` a check leaves (Ruling 40, `RunConfig.sorryBattery`, documentation/classical.md, "The battery on a session's
   * sorry"): called after a check whose file has no error and still has `sorry`, with no model call. What closes goes into the session's working file
   * (the next `lean_edit` and the next session start from it) and its text after Lean's own answer. Never a claim's status. Absent: off.
   */
  sorryBattery?: (submission: Submission, report: ValidationReport, signal?: AbortSignal) => Promise<{ text: string; submission?: Submission; closed?: number } | undefined>;
  /** The seconds a Lean check of this session may take (`RunConfig.checkTimeoutSec`); absent: the workbench's policy (300). */
  checkTimeoutSec?: number;
  /** How a request whose response a transient error cut is sent again; absent: `REQUEST_RETRY` (documentation/m0-loop.md, "Transient errors"). */
  retry?: RetryPolicy;
  /**
   * Cold restarts (plan change LH3, `RunConfig.restarts`): after a check, `signature` says how it failed (a class and a key for the goal); `checks`
   * consecutive checks with the same key end the session as `stuck`, after the notes. Absent: off.
   */
  stuck?: { checks: number; signature: (submission: Submission, report: ValidationReport) => { class: string; key: string } | undefined };
  /**
   * Reports an impasse the session detected (plan change IS5: `refused_checks`) and returns the action of the policy table: the caller journals it once
   * (`reportImpasse`, with the session as its occurrence). Absent: the table's action, with nothing journaled.
   */
  impasse?: (report: { kind: ImpasseKind; evidence: readonly string[] }) => ImpasseAction;
  /**
   * Oscillation (plan change IS4, documentation/m0-loop.md, "Oscillation"): the session watches the checks that Lean answered and ends as `oscillation`, an
   * `oscillation` impasse reported through `impasse`, when the last `OSCILLATION_WINDOW` of them show no fall (`oscillationOf`) or the `sorry` count rose
   * at two checks in a row (one rise, a decomposition step, is let through); its result then carries its best checked state (`best`). Set by hole sessions only. Absent: off.
   */
  oscillation?: boolean;
}

/** What a check that Lean answered left in the file (plan change IS4): Lean's errors and the `sorry` it reports. */
export interface CheckedState {
  errors: number;
  sorries: number;
}

export interface SessionResult {
  stop: SessionStop;
  /** Why the line that ended the session did (`stop` is `line:<id>`): `repeated_failure` for M6's repeat rule. */
  lineCause?: string;
  turns: number;
  cost: TokenCost;
  /** The model's final message, when it ended the session itself or was asked for its notes. */
  notes: string | undefined;
  /** The regions of the session's last check, and what the check said. */
  submission: Submission | undefined;
  report: ValidationReport | undefined;
  submissions: number;
  /** The strategy the model declared in its last `lean_check` that gave one. */
  declaredStrategy?: string;
  messages: AgentMessage[];
  /** Requests sent again after a transient error cut their response; absent: none. */
  retries?: number;
  /** The size of the tool declarations each request carried, in tokens (an upper bound: `estimateTokens` of their names, descriptions and parameters). */
  toolTokens?: number;
  /** The open holes each Lean check left, in order (`attempt.finished.holes`). */
  holes?: number[];
  /** The failure class of the checks that ended the session as `stuck`. */
  stuckClass?: string;
  /**
   * With `SessionOptions.oscillation`: the session's best checked state (fewest errors, then fewest `sorry`, the earliest on a tie, `fewerThan`) among the
   * checks Lean answered, with the regions of that check and its number among them (from 1). Absent: the option is off, or Lean answered no check.
   */
  best?: CheckedState & { submission: Submission; check: number };
  error?: string;
}

/** The `lean.lsp` calls a prover may make without a `lean_check` in between: the next one is answered with a reminder (documentation/lean-lsp.md). */
export const LSP_CALLS_BEFORE_CHECK = 8;
/** The answer the harness gives to the call past the limit; the capability is not called. */
export const LSP_CHECK_REMINDER = "Check your file with lean_check now: only lean_check counts, and its answer is what the harness measures. lean.lsp answers again after that check.";

/** Model turns an exploring session may make without a `lean_check`: the next turn's exploring tools answer `SUBMIT_NOW` (documentation/m0-loop.md, "Exploring is not checking"). */
export const TURNS_BEFORE_CHECK = 6;
/** Turns left (this one included) at which a session that has made no check gets the same answer. */
export const TURNS_LEFT_TO_CHECK = 2;
/** The answer the exploring tools give while a check is due; the tools are not called. */
export const SUBMIT_NOW = "Submit your file now with lean_check (AUX and PROOF, with `sorry` for what is not proved yet): until you do, only lean_check and lean_edit answer.";

/** Lean answers `server_error` this many times in a row: the session ends with an error. */
const MAX_UNREACHABLE = 3;

/** The statuses of a check that Lean answered (`LeanCheckStatus`): what a check that measures the file has (a timeout or a server or REPL error measures nothing). */
export const LEAN_ANSWERS: readonly LeanCheckStatus[] = ["valid", "sorry", "lean_error"];

/**
 * Refused checks (plan change IS5, documentation/m0-loop.md, "Refused checks"): at this many checks in a row that the harness refused before Lean ran them,
 * the session is told the rule, once in the session.
 */
export const REFUSED_CHECKS_QUOTE = 2;
/** At this many in a row the session ends as `refused_checks`, a `refused_checks` impasse (its action, from the policy table, is `stop_session`). */
export const REFUSED_CHECKS_END = 3;

/** What the session is told, once, at its `REFUSED_CHECKS_QUOTE`th refused check in a row: the rule that refused it, quoted. */
export function refusedRuleNotice(rule: string): string {
  return `The harness refused your last ${REFUSED_CHECKS_QUOTE} checks before Lean ran them. The rule that refused this one: ${rule}. A refused check is no check: it counts as no progress. A check refused once more in a row ends this session.`;
}

/** What the session is told when it ends on its `REFUSED_CHECKS_END`th refused check in a row. */
export const REFUSED_CHECKS_STOP = `The harness ends this session: ${REFUSED_CHECKS_END} checks in a row were refused before Lean ran them.`;

/** Oscillation (plan change IS4): the checks Lean answered that the rule of no fall reads, the last ones. */
export const OSCILLATION_WINDOW = 3;

/** Whether state `a` is strictly better than `b` (plan change IS4): fewer errors, or as many errors and fewer `sorry` (a closed subgoal). */
export function fewerThan(a: CheckedState, b: CheckedState): boolean {
  return a.errors !== b.errors ? a.errors < b.errors : a.sorries < b.sorries;
}

/**
 * Whether the checks Lean answered, in order, oscillate (plan change IS4, documentation/m0-loop.md, "Oscillation"): the reason, or undefined. Two rules, read
 * at each check: the `sorry` count rose at this check and at the one before (sorry 0, 1, 2 oscillates at the third; a single rise, a decomposition into
 * `have … := by sorry` steps, is let through, so 1, 4, 3 does not); or, over the last `OSCILLATION_WINDOW` checks, neither of the later ones is below the first
 * (`fewerThan`: fewer errors, or as many and fewer `sorry`), so that the window shows no fall in errors. Error counts 0, 5, 0 oscillate; 5, 4, 3 fall; with
 * no error, a `sorry` count that falls (3, 2, 1) falls. A decomposition step (as many errors as the check before, more `sorry`) restarts the window: it counts
 * from that check, so 0 errors with `sorry` 1, 4, 3, 2 does not oscillate, while errors 0, 5, 0 with `sorry` 1, 1, 2 does (the errors changed: no restart).
 */
export function oscillationOf(states: readonly CheckedState[]): string | undefined {
  const now = states.at(-1);
  const before = states.at(-2);
  if (now === undefined || before === undefined) return undefined;
  const earlier = states.at(-3);
  if (earlier !== undefined && now.sorries > before.sorries && before.sorries > earlier.sorries) {
    return `the sorry count rose at two checks Lean answered in a row (${earlier.sorries}, ${before.sorries}, ${now.sorries})`;
  }
  // The window starts at the last decomposition step, if one is among the last checks: a check with as many errors as the one before and more `sorry`.
  const step = states.findLastIndex((state, k) => k > 0 && state.errors === (states[k - 1] as CheckedState).errors && state.sorries > (states[k - 1] as CheckedState).sorries);
  if (states.length - Math.max(step, 0) < OSCILLATION_WINDOW) return undefined;
  const window = states.slice(-OSCILLATION_WINDOW);
  const first = window[0] as CheckedState;
  if (window.slice(1).some((state) => fewerThan(state, first))) return undefined;
  return `no fall in errors over the last ${OSCILLATION_WINDOW} checks Lean answered (errors ${window.map((state) => state.errors).join(", ")})`;
}

/** What the session is told when it ends as `oscillation`. */
export const OSCILLATION_STOP = "The harness ends this session: its checks oscillate (no fall in errors, or sorry added twice in a row). The next session starts from its best checked state.";

/** One session of a prover: a fresh pi agent with `lean_check` and the run's other tools. */
export async function runSession(o: SessionOptions): Promise<SessionResult> {
  const cost: TokenCost = { usd: 0, inputTokens: 0, outputTokens: 0 };
  let turns = 0;
  let submissions = 0;
  const holes: number[] = [];
  let submission: Submission | undefined;
  let report: ValidationReport | undefined;
  let accepted = false;
  let failure: string | undefined;
  let unreachable = 0;
  let limit: "turns" | "context" | "budget" | "turn" | "stuck" | "refused_checks" | "oscillation" | undefined;
  let stuckClass: string | undefined;
  let streak: { key: string; n: number } | undefined;
  let wrappingUp = false;
  let last: AssistantMessage | undefined;
  let lineStop: `line:${string}` | undefined;
  let lineCause: string | undefined;
  let lineNotice: string | undefined;
  /**
   * A line's hook failed. A line that wanted a model call after the consortium turn ended has not failed:
   * the session stops with `turn` instead of with an error.
   */
  const lineFailed = (error: unknown): "turn" | "failed" => {
    if (o.turn?.ended !== undefined && isTurnEnded(error)) {
      limit = "turn";
      return "turn";
    }
    failure = messageOf(error);
    return "failed";
  };
  let requests = 0;
  let retries = 0;
  let declared: string | undefined;
  // The prefix of the context packet, frozen at the session's first request that answers one.
  let frozen: FrozenState | undefined;
  // In `append_only`: the message the first compiled packet made, and how many of the history's messages it stands for.
  let opening: { message: AgentMessage; replaces: number } | undefined;
  const mode = o.packetMode ?? "prefix_tail";

  /**
   * One check of the file with these regions: the team's veto, the lines' guards, the workbench's check, the lines' look at it.
   * `lean_check` runs it with the regions the model wrote, `lean_edit` with the regions that its edit made, so that the two are the
   * same check and the journal stores the same full submission for both.
   */
  // The `lean.lsp` calls since the last check (or the start).
  let lspCalls = 0;
  // The value of `turns` at the last check (or 0 at the start), and whether the session has made one.
  let turnsAtCheck = 0;
  let checked = false;
  // Refused checks in a row (plan change IS5): a check that the harness's screen or a line refused before Lean ran it, or a turn whose exploring tools the
  // harness refused because a check was due (counted once a turn). A check that Lean ran ends the row. The rule is quoted once in the session.
  let refusedRow = 0;
  let refusedTurn: number | undefined;
  let ruleQuoted = false;
  /**
   * One more refused check in the row, refused by `rule`: what to add to its answer, if anything (the rule, quoted once in the session, when `quote`). At the end of
   * the row the session ends after this turn.
   */
  const refusedCheck = (rule: string, quote = true): string | undefined => {
    refusedRow += 1;
    if (refusedRow >= REFUSED_CHECKS_END) {
      const evidence = [`${refusedRow} checks in a row refused before Lean ran them`, `the rule: ${rule.length <= 200 ? rule : `${rule.slice(0, 199)}…`}`];
      const action = o.impasse === undefined ? impasseAction("refused_checks") : o.impasse({ kind: "refused_checks", evidence });
      if (action !== "stop_session") return undefined;
      limit ??= "refused_checks";
      return REFUSED_CHECKS_STOP;
    }
    if (!quote || refusedRow < REFUSED_CHECKS_QUOTE || ruleQuoted) return undefined;
    ruleQuoted = true;
    return refusedRuleNotice(rule);
  };
  /**
   * A refused call of an exploring tool (a check was due): one refused check for the turn it is in, whatever the calls of that turn. Its answer is the rule
   * itself, whole, every time, so nothing is quoted again; only the end of the row is said.
   */
  const refusedExploring = (rule: string): string | undefined => {
    if (refusedTurn === turns) return undefined;
    refusedTurn = turns;
    return refusedCheck(rule, false);
  };
  const withNotice = (text: string, notice: string | undefined): string => (notice === undefined ? text : `${text}\n\n${notice}`);
  // Oscillation (plan change IS4, `o.oscillation`): the states of the checks Lean answered, in order, and the best of them with its regions. A refused check,
  // a timeout or a server error is no check here.
  const measured: CheckedState[] = [];
  let best: (CheckedState & { submission: Submission; check: number }) | undefined;
  /** One more check that Lean answered: the notice that ends the session when the checks oscillate (an `oscillation` impasse whose action is `stop_session`). */
  const oscillationCheck = (state: CheckedState): string | undefined => {
    const reason = oscillationOf(measured);
    if (reason === undefined || limit !== undefined) return undefined;
    const states = measured.slice(-OSCILLATION_WINDOW);
    const evidence = [
      reason,
      `errors by check: ${states.map((s) => s.errors).join(", ")}; sorry by check: ${states.map((s) => s.sorries).join(", ")} (the last ${states.length} of ${measured.length} checks Lean answered)`,
      ...(best === undefined ? [] : [`best checked state: check ${best.check}, ${best.errors} error(s), ${best.sorries} sorry; the last: ${state.errors} error(s), ${state.sorries} sorry`]),
    ];
    const action = o.impasse === undefined ? impasseAction("oscillation") : o.impasse({ kind: "oscillation", evidence });
    if (action !== "stop_session") return undefined;
    limit = "oscillation";
    return OSCILLATION_STOP;
  };
  const doCheck = async (given: { aux: string; proof: string; strategy?: unknown }, signal?: AbortSignal): Promise<AgentToolResult<{ summary: string }>> => {
    lspCalls = 0;
    turnsAtCheck = turns;
    checked = true;
    let params = given;
    let rewriteNote: string | undefined;
    if (o.lines?.rewriteCheck !== undefined) {
      // A line that fails here ends the session with an error, as in `beforeCheck`.
      try {
        const rewritten = await o.lines.rewriteCheck({ aux: params.aux, proof: params.proof });
        if (rewritten !== undefined) {
          params = { ...params, aux: rewritten.aux };
          rewriteNote = rewritten.note;
        }
      } catch (error) {
        if (lineFailed(error) === "turn") {
          return { content: [{ type: "text", text: "Not checked: the turn is over. The session ends here." }], details: { summary: "turn over" }, isError: true, terminate: true };
        }
        return { content: [{ type: "text", text: "The harness failed while guarding this check. The session ends here." }], details: { summary: "harness failure" }, isError: true, terminate: true };
      }
    }
    const strategy = "strategy" in params && typeof params.strategy === "string" ? params.strategy : undefined;
    const refused = o.veto?.({ aux: params.aux, proof: params.proof, ...(strategy !== undefined ? { strategy } : {}) });
    if (refused !== undefined) {
      return { content: [{ type: "text", text: `Not checked (the team): ${refused}` }], details: { summary: "rejected by the team" }, isError: true };
    }
    if (o.lines?.beforeCheck !== undefined) {
      try {
        const veto = await o.lines.beforeCheck({ aux: params.aux, proof: params.proof, ...(strategy !== undefined ? { strategy } : {}) });
        // A rejected call is no check: Lean is not run, nothing is counted or recorded.
        if (veto !== undefined) {
          return {
            content: [{ type: "text", text: withNotice(`Not checked (line ${veto.line}): ${veto.reason}`, refusedCheck(veto.reason)) }],
            details: { summary: `rejected by line ${veto.line}` },
            isError: true,
          };
        }
      } catch (error) {
        // A line that fails here ends the session with an error, not the check.
        if (lineFailed(error) === "turn") {
          return { content: [{ type: "text", text: "Not checked: the turn is over. The session ends here." }], details: { summary: "turn over" }, isError: true, terminate: true };
        }
        return {
          content: [{ type: "text", text: "The harness failed while guarding this check. The session ends here." }],
          details: { summary: "harness failure" },
          isError: true,
          terminate: true,
        };
      }
    }
    submissions += 1;
    submission = { aux: params.aux, proof: params.proof };
    if (strategy !== undefined) declared = strategy;
    try {
      const result = await o.workbench.check(submission, { attemptId: o.attemptId, actor: o.actor, ...(signal ? { signal } : {}), ...(o.checkTimeoutSec !== undefined ? { timeoutSec: o.checkTimeoutSec } : {}) });
      report = result.report;
      // Only a check that Lean answered says how many holes the file has left: a refused check, a timeout or a server error says nothing (IS5).
      if (report.leanStatus !== undefined && LEAN_ANSWERS.includes(report.leanStatus)) holes.push(report.sorries.length);
      // The state of a check that Lean answered, for the rule on oscillation (IS4); the best one keeps the regions the model checked.
      const state: CheckedState | undefined =
        o.oscillation === true && report.leanStatus !== undefined && LEAN_ANSWERS.includes(report.leanStatus)
          ? { errors: report.messages.filter((m) => m.severity === "error").length, sorries: report.sorries.length }
          : undefined;
      if (state !== undefined) {
        measured.push(state);
        if (best === undefined || fewerThan(state, best)) best = { ...state, submission, check: measured.length };
      }
      // A check the screen refused before Lean ran it is one more in the row of refused checks (IS5); a check Lean ran ends the row.
      const refusal = report.leanStatus === undefined ? refusedCheck(report.reasons.join("; ") || "no reason given") : undefined;
      if (report.leanStatus !== undefined) refusedRow = 0;
      accepted ||= result.accepted;
      const lost = report.leanStatus === "server_error" && report.messages.length === 0 && !(signal?.aborted ?? false);
      unreachable = lost ? unreachable + 1 : 0;
      if (unreachable >= MAX_UNREACHABLE) failure = `Lean could not be reached ${unreachable} times in a row`;
      lineNotice = undefined;
      if (o.stuck !== undefined && !result.accepted) {
        const sig = o.stuck.signature(submission, report);
        if (sig !== undefined) {
          streak = streak?.key === sig.key ? { key: sig.key, n: streak.n + 1 } : { key: sig.key, n: 1 };
          if (streak.n >= o.stuck.checks && limit === undefined) {
            limit = "stuck";
            stuckClass = sig.class;
            lineNotice = `The harness ends this session: the same failure (${sig.class}) on the same goal in ${streak.n} checks in a row. The next session starts cold.`;
          }
        }
      }
      // The file and the report the model's check gave, before the battery changes the file: what the lines read.
      const checkedSubmission = submission;
      const checkedReport = report;
      const checkNumber = submissions;
      // The battery runs before the lines judge the check, so that a line that stops the session does not leave behind the `sorry` the battery
      // closes with no model call, and so that the lines see what it closed (`SessionCheck.battery`).
      let battery: string | undefined;
      let batteryClosed = 0;
      let completed = false;
      if (o.sorryBattery !== undefined && !result.accepted && failure === undefined && limit !== "turn" && !(signal?.aborted ?? false)) {
        const closed = await o.sorryBattery(submission, report, signal).catch(() => undefined);
        if (closed !== undefined) {
          battery = closed.text;
          batteryClosed = closed.closed ?? 0;
          if (closed.submission !== undefined) {
            submission = closed.submission;
            // When the battery closed every `sorry`, the completed file is checked here, as a submission of its own, so that a
            // session that ends now does not lose it; only this check can make it a candidate (Ruling 40).
            if (!/\bsorry\b/.test(`${submission.aux}\n${submission.proof}`)) {
              submissions += 1;
              const done = await o.workbench.check(submission, { attemptId: o.attemptId, actor: o.actor, ...(signal ? { signal } : {}), ...(o.checkTimeoutSec !== undefined ? { timeoutSec: o.checkTimeoutSec } : {}) });
              report = done.report;
              if (report.leanStatus !== undefined && LEAN_ANSWERS.includes(report.leanStatus)) holes.push(report.sorries.length);
              accepted ||= done.accepted;
              completed = done.accepted;
              battery += done.accepted
                ? "\n\nThe harness checked the completed file: Lean accepts it, with no `sorry`. The session ends here."
                : `\n\nThe harness checked the completed file: ${summarizeCheck(done.report)}`;
            }
          }
        }
      }
      if (o.lines?.afterCheck !== undefined) {
        // A line that fails here ends the session with an error, not the check.
        try {
          const stop = await o.lines.afterCheck({
            index: checkNumber,
            submission: checkedSubmission,
            ...(strategy !== undefined ? { strategy } : {}),
            report: checkedReport,
            ...(result.validationId !== undefined ? { validationId: result.validationId } : {}),
            accepted: result.accepted,
            ...(batteryClosed > 0 ? { battery: { closed: batteryClosed, completed } } : {}),
          });
          // A file the battery completed ends the session as a success: a line's stop does not replace that.
          if (stop?.reason !== undefined && !completed) {
            lineStop = `line:${stop.line}`;
            lineCause = stop.cause;
          }
          else if (stop?.notice !== undefined) lineNotice = stop.notice;
        } catch (error) {
          lineFailed(error);
        }
      }
      const appended = o.appendToCheck === undefined || result.accepted || completed || failure !== undefined || lineStop !== undefined ? undefined : await o.appendToCheck(report, signal).catch(() => undefined);
      // A session that has its work, or ends for another reason, does not oscillate: the rule reads only a check that leaves the session going (IS4).
      const oscillation = state !== undefined && !accepted && !completed && failure === undefined && lineStop === undefined && !(signal?.aborted ?? false) ? oscillationCheck(state) : undefined;
      return {
        content: [{ type: "text", text: [formatCheck(report), ...(rewriteNote === undefined ? [] : [rewriteNote]), ...(battery === undefined ? [] : [battery]), ...(appended === undefined || appended === "" ? [] : [appended]), ...(lineNotice === undefined ? [] : [lineNotice]), ...(refusal === undefined ? [] : [refusal]), ...(oscillation === undefined ? [] : [oscillation])].join("\n\n") }],
        details: { summary: summarizeCheck(report) },
        ...(result.accepted || completed || failure !== undefined || lineStop !== undefined || limit === "turn" ? { terminate: true } : {}),
      };
    } catch (error) {
      failure = `the harness failed during a check: ${messageOf(error)}`;
      return {
        content: [{ type: "text", text: "The harness failed while checking this file. The session ends here." }],
        details: { summary: "harness failure" },
        isError: true,
        terminate: true,
      };
    }
  };

  const leanCheck: AgentTool<ReturnType<typeof checkParameters>, { summary: string }> = {
    name: "lean_check",
    label: "Lean check",
    description:
      "Puts the two regions in the file and checks the whole file with Lean. Returns Lean's errors, the goal at each " +
      "sorry and other messages, located by region and line. A file without sorry that Lean accepts, with the standard " +
      "axioms and the original statement, is accepted: the theorem is proved.",
    parameters: checkParameters(o.strategies ?? []),
    executionMode: "sequential",
    execute: (_id, params, signal) => doCheck(params, signal),
  };

  const leanEdit: AgentTool<ReturnType<typeof editParameters>, { summary: string }> = {
    name: "lean_edit",
    label: "Lean edit",
    description:
      "Edits the file as you last checked it and checks the result, as lean_check does. region is aux or proof; old is text that occurs exactly " +
      "once in that region as you last checked it; new replaces it. Use lean_check for the first draft and lean_edit for the changes after it: " +
      "you write only what changes. If old does not occur, or occurs more than once, nothing is checked and the region's current text comes back.",
    parameters: editParameters(),
    executionMode: "sequential",
    execute: async (_id, params, signal) => {
      const refuse = (text: string, summary: string): AgentToolResult<{ summary: string }> => ({ content: [{ type: "text", text }], details: { summary }, isError: true });
      if (submission === undefined) return refuse("Nothing to edit: no lean_check has run in this session yet. Send the first draft with lean_check(aux, proof).", "nothing to edit");
      const region: "aux" | "proof" = params.region === "aux" ? "aux" : "proof";
      const text = submission[region];
      if (params.old === "") return refuse(`old is empty: give the text to replace, which must occur exactly once in the ${region} region. Its current text:\n${fenced(text)}`, "edit refused: old is empty");
      const found = text.split(params.old).length - 1;
      if (found !== 1) {
        return refuse(
          `${found === 0 ? "not found" : `found ${found} times`}: old must occur exactly once in the ${region} region as last checked. Nothing was checked. The ${region} region reads:\n${fenced(text)}`,
          found === 0 ? "edit refused: not found" : `edit refused: found ${found} times`,
        );
      }
      const edited = text.replace(params.old, () => params.new);
      return await doCheck(region === "aux" ? { aux: edited, proof: submission.proof } : { aux: submission.aux, proof: edited }, signal);
    },
  };
  // A prover that only looks (`lean.lsp`) makes no check, and progress is measured on checks: past LSP_CALLS_BEFORE_CHECK calls without one,
  // the next call is refused with a reminder, as a tool answer, and the capability is not called.
  const guardLsp = (tool: AgentTool<never, unknown>): AgentTool<never, unknown> =>
    tool.name !== "lean_lsp"
      ? tool
      : {
          ...tool,
          execute: async (id, params, signal, onUpdate) => {
            if (lspCalls >= LSP_CALLS_BEFORE_CHECK) return { content: [{ type: "text", text: withNotice(LSP_CHECK_REMINDER, refusedExploring(LSP_CHECK_REMINDER)) }], details: { summary: "lean.lsp refused: check with lean_check" } as never, isError: true };
            lspCalls += 1;
            return tool.execute(id, params, signal, onUpdate);
          },
        };
  // A session that only explores makes no check either (task 51d): after TURNS_BEFORE_CHECK turns without one, or with TURNS_LEFT_TO_CHECK turns
  // left and none made, every exploring tool answers SUBMIT_NOW, as a tool answer, and the tool is not called. `turns` already counts the
  // response that makes the call, hence the `- 1`.
  const ending = new Set(o.endingTools ?? []);
  const guardTurns = (tool: AgentTool<never, unknown>): AgentTool<never, unknown> =>
    ending.has(tool.name)
      ? tool
      : {
          ...tool,
          execute: async (id, params, signal, onUpdate) => {
            const due = turns - 1 - turnsAtCheck >= TURNS_BEFORE_CHECK || (!checked && o.limits.turns - turns + 1 <= TURNS_LEFT_TO_CHECK);
            if (due) return { content: [{ type: "text", text: withNotice(SUBMIT_NOW, refusedExploring(SUBMIT_NOW)) }], details: { summary: `${tool.name} refused: submit with lean_check` } as never, isError: true };
            return tool.execute(id, params, signal, onUpdate);
          },
        };
  const sessionTools = [leanCheck, ...(o.editTool === true ? [leanEdit] : []), ...(o.tools ?? []).map(guardLsp).map(guardTurns)];

  const rewriteHistory: SessionOptions["rewriteHistory"] =
    o.maskOldChecks === true ? async (messages) => (o.rewriteHistory === undefined ? maskOldChecks(messages) : await o.rewriteHistory(maskOldChecks(messages))) : o.rewriteHistory;
  const packet = o.lines?.packet;
  const cacheRetention = o.cacheRetention;
  const temperature = o.temperature;
  const topP = o.topP;
  const rebuild = async (messages: AgentMessage[]): Promise<AgentMessage[]> => {
    requests += 1;
    // `append_only`: after the first compiled packet the history is the session's own, never rewritten, so that each
    // request starts with every byte of the one before it (documentation/lines.md, "Packet modes").
    if (opening !== undefined) return [...messages.filter((m) => m.role === "system"), opening.message, ...messages.slice(opening.replaces)];
    try {
      const answer = packet === undefined ? undefined : await packet(requests, messages, frozen?.prefix);
      if (answer === undefined) return messages;
      const system = messages.filter((m) => m.role === "system");
      const team = (o.teamSections ?? []).map((section) => `\n\n# ${section.title}\n${section.text}`).join("");
      let built: AgentMessage;
      if (typeof answer === "string") built = { role: "user", content: `${answer}${team}`, timestamp: Date.now() };
      else {
        const composed = composePacket(answer, mode === "recompiled" ? undefined : frozen);
        if (mode !== "recompiled") frozen = composed.state;
        const { prefix } = composed.texts;
        const tail = `${composed.texts.tail}${composed.texts.tail === "" ? team.replace(/^\n\n/, "") : team}`;
        // Providers refuse an empty text block: an empty prefix or tail is left out.
        const content = [prefix, tail].filter((text) => text !== "").map((text) => ({ type: "text" as const, text }));
        built = { role: "user", content: content.length > 0 ? content : "", timestamp: Date.now() };
      }
      if (mode === "append_only") {
        // The packet stands for the opening prompt, the history's first user message; what follows it is kept as it comes.
        const first = messages.findIndex((m) => m.role === "user");
        opening = { message: built, replaces: first < 0 ? messages.length : first + 1 };
        return [...system, built, ...messages.slice(opening.replaces)];
      }
      return [...system, built];
    } catch (error) {
      lineFailed(error);
      agent.abort();
      return messages;
    }
  };
  const agent = new Agent({
    initialState: { systemPrompt: o.systemPrompt, model: o.model, thinkingLevel: o.thinkingLevel, tools: sessionTools },
    // The one place where a request is sent: the consortium turn is read here, immediately before the send, so that no
    // request goes out after the limit however the provers and lines interleave (documentation/human.md, "Turns"). A refused
    // request draws and records nothing; the sampled settings (the temperature) and the cache policy go with a request that is sent.
    // A response that a transient error cut (the stream cut, a reset connection, a 5xx, a 429) is asked again with the
    // same context, so that the provider's cache still answers, after a wait; never once the turn is over, the problem
    // stopped or the budget spent, and the turn gate is read again immediately before each send. The cut response is
    // charged as its request is sent again (documentation/m0-loop.md, "Transient errors").
    streamFn: (model, context, options) => {
      const over = o.turn?.ended;
      if (over !== undefined) return refusedStream(model, `the turn is over (${over.detail}): the request was not sent`);
      const sent = cacheRetention === undefined && temperature === undefined && topP === undefined
        ? options
        : {
            ...options,
            ...(cacheRetention !== undefined ? { cacheRetention } : {}),
            ...(temperature !== undefined ? { temperature } : {}),
            ...(topP !== undefined ? { samplingParams: { ...options?.samplingParams, top_p: topP } } : {}),
          };
      return retryingStream({
        send: () => o.models.streamSimple(model, context, sent),
        policy: o.retry ?? REQUEST_RETRY,
        signal: options?.signal,
        // Asked before the wait, during it and after it: a stop, the turn's end or a spent budget ends the wait at once,
        // and the cut response is then the session's answer, charged as any answer.
        mayResend: (cut) => !o.signal.aborted && o.turn?.ended === undefined && !o.ledger.wouldExhaust(messageCost(o.model, cut, o.prices).usd),
        resend: (cut, retry) => {
          retries += 1;
          addCharge(messageCost(o.model, cut, o.prices), retry);
        },
      });
    },
    toolExecution: "sequential",
    sessionId: o.attemptId,
    // The context packet of a line (M4) replaces every message after the system messages, which
    // hold the system prompt and the tools: one message when the line answers a string, else the
    // prefix frozen at the first request and that request's tail, in one user message of two
    // texts, so that every request of the session starts with the same bytes. pi wants this hook
    // never to throw: a failure ends the session with an error, and the request is aborted.
    ...(packet !== undefined || rewriteHistory !== undefined
      ? {
          // Whatever rebuilds the history, the reasoning of the model's tool-call messages goes back with them
          // (documentation/lines.md, "The reasoning of a tool-call loop").
          transformContext: async (original: AgentMessage[]) => {
            const compiled = await rebuild(original);
            try {
              return keepReasoning(original, rewriteHistory === undefined ? compiled : await rewriteHistory(compiled));
            } catch (error) {
              lineFailed(error);
              agent.abort();
              return original;
            }
          },
        }
      : {}),
    beforeToolCall: async () =>
      wrappingUp ? { block: true, reason: "The session is over: write your notes as text, without calling a tool." } : undefined,
    finishTurn: () => {
      if (wrappingUp || accepted || failure !== undefined || lineStop !== undefined || o.signal.aborted || limit === "refused_checks" || limit === "oscillation") return { action: "end" };
      if (o.ledger.exhausted) limit = "budget";
      else if (o.turn?.ended !== undefined) limit = "turn";
      else if (turns >= o.limits.turns) limit = "turns";
      else if (last !== undefined && contextTokens(last) >= o.limits.contextTokens) limit = "context";
      return limit === undefined ? undefined : { action: "end" };
    },
  });
  agent.subscribe((event) => {
    if (event.type !== "message_end" || event.message.role !== "assistant") return;
    last = event.message;
    // A request the turn gate refused was never sent: no response, no charge, no zero-cost attempt record.
    if (refusedMessages.has(event.message)) return;
    turns += 1;
    addCharge(messageCost(o.model, event.message, o.prices));
  });
  /** Charges a response, an answer or a cut one, to the session, the ledger and the journal. */
  function addCharge(charge: TokenCost, retry?: RequestRetry): void {
    cost.usd += charge.usd;
    cost.inputTokens += charge.inputTokens;
    cost.outputTokens += charge.outputTokens;
    if (charge.cachedInputTokens !== undefined) cost.cachedInputTokens = (cost.cachedInputTokens ?? 0) + charge.cachedInputTokens;
    if (charge.savedUsd !== undefined) cost.savedUsd = (cost.savedUsd ?? 0) + charge.savedUsd;
    if (charge.offPeakUsd !== undefined) cost.offPeakUsd = (cost.offPeakUsd ?? 0) + charge.offPeakUsd;
    if (charge.unchargedUsd !== undefined) cost.unchargedUsd = (cost.unchargedUsd ?? 0) + charge.unchargedUsd;
    o.ledger.charge(charge);
    if (retry === undefined) o.onCharge?.(charge);
    else o.onCharge?.(charge, retry);
  }
  const abort = () => agent.abort();
  o.signal.addEventListener("abort", abort, { once: true });
  try {
    if (!o.signal.aborted) await agent.prompt(o.prompt);
    const stop = stopOf();
    let notes = stop === "model" ? textOf(last) : undefined;
    if (o.wrapUp && (stop === "turns" || stop === "context" || stop === "stuck") && !o.signal.aborted) {
      wrappingUp = true;
      await agent.prompt(WRAP_UP);
      if (last?.stopReason !== "error" && last?.stopReason !== "aborted") notes = textOf(last);
    }
    return {
      stop,
      ...(stop === lineStop && lineCause !== undefined ? { lineCause } : {}),
      turns,
      cost,
      notes,
      submission,
      report,
      submissions,
      ...(holes.length > 0 ? { holes } : {}),
      ...(stop === "stuck" && stuckClass !== undefined ? { stuckClass } : {}),
      ...(best !== undefined ? { best } : {}),
      ...(declared !== undefined ? { declaredStrategy: declared } : {}),
      ...(retries > 0 ? { retries } : {}),
      messages: agent.state.messages,
      toolTokens: estimateTokens(JSON.stringify(sessionTools.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters })))),
      ...(stop === "error" ? { error: failure ?? last?.errorMessage ?? "the model request failed" } : {}),
    };
  } finally {
    o.signal.removeEventListener("abort", abort);
  }

  function stopOf(): SessionStop {
    if (accepted) return "solved";
    if (failure !== undefined) return "error";
    if (lineStop !== undefined) return lineStop;
    if (o.signal.aborted) return o.signal.reason === ABORT_BUDGET ? "budget" : "aborted";
    if (limit !== undefined) return limit;
    if (last === undefined || last.stopReason === "error") return "error";
    if (last.stopReason === "aborted") return "aborted";
    return "model";
  }
}

/** The arguments of `lean_check`: the two regions, and with labels from a line, the optional `strategy`. */
function checkParameters(strategies: readonly string[]) {
  const regions = {
    aux: Type.String({
      description: "The whole AUX region: auxiliary lemmas and definitions named aux_..., or an empty string.",
    }),
    proof: Type.String({
      description: "The whole PROOF region: the tactics that prove the theorem, without `by`. Use sorry for the parts not proved yet.",
    }),
  };
  return strategies.length === 0
    ? Type.Object(regions)
    : Type.Object({
        ...regions,
        strategy: Type.Optional(
          StringEnum(strategies, {
            description: "Optional: the technique this proof rests on. It is recorded with the attempt, beside the label computed from the proof text.",
          }),
        ),
      });
}

/** The arguments of `lean_edit`. */
function editParameters() {
  return Type.Object({
    region: StringEnum(["aux", "proof"], { description: "The region to edit: aux or proof." }),
    old: Type.String({ description: "The text to replace: it must occur exactly once in the region as you last checked it." }),
    new: Type.String({ description: "The text that takes its place; an empty string deletes old." }),
  });
}

function fenced(text: string): string {
  return `\`\`\`lean\n${text}\n\`\`\``;
}

/** The text of a response, without its thinking. */
function textOf(message: AssistantMessage | undefined): string | undefined {
  if (message === undefined) return undefined;
  const text = message.content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("\n")
    .trim();
  return text === "" ? undefined : text;
}

/** The answer to a request that was not sent: an aborted response with no content, which the session reads as the turn's end. */
const refusedMessages = new WeakSet<object>();

function refusedStream(model: Model<Api>, reason: string): ReturnType<typeof createAssistantMessageEventStream> {
  const stream = createAssistantMessageEventStream();
  const message: AssistantMessage = {
    role: "assistant",
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "aborted",
    errorMessage: reason,
    timestamp: Date.now(),
  };
  refusedMessages.add(message);
  stream.push({ type: "error", reason: "aborted", error: message });
  stream.end(message);
  return stream;
}
