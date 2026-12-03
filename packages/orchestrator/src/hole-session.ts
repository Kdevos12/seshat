import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { Type, StringEnum } from "@earendil-works/pi-ai";
import type { Api, Model, Models } from "@earendil-works/pi-ai";
import type { AgentMessage, AgentTool } from "@earendil-works/pi-agent-core";
import { type BlobStore, HOLE_VERDICTS, type Journal, newId } from "@seshat/core";
import type { HoleSessionRequest, HoleSessionResult, HoleVerdictCall } from "@seshat/lines";
import type { HostTactics } from "@seshat/classical";
import type { LeanSearchPush } from "@seshat/lean-search";
import type { Ledger } from "./budget.ts";
import type { PriceBook } from "./prices.ts";
import type { OpenedSession } from "./line-runtime.ts";
import type { RoleUse } from "./roles.ts";
import type { Workbench } from "./problem.ts";
import { reportImpasse } from "./budget-gate.ts";
import { LEAN_ANSWERS, runSession } from "./session.ts";
import { type SorryBatteryConfig, sessionSorryBattery } from "./sorry-battery.ts";
import type { Turn } from "./turns.ts";

/** The site of a hole session's model responses in the journal's `model_call.finished` events. */
export const SITE_HOLE = "scheduler.hole";

/** The system prompt of a hole session: its tools and its rules, and nothing about the problem. */
export const HOLE_SYSTEM = [
  "You prove one lemma in Lean 4 with Mathlib. You work on a small file: a header, some lemmas that are given (their proofs are `sorry`: use them by name, do not prove or change them), and the lemma you prove.",
  "Tools: lean_check(aux, proof) checks the file with your two regions; lean_edit(region, old, new) changes one region as you last checked it and checks again. The aux region holds the given lemmas, kept exactly as they are, and any helper lemmas you add; the proof region is the tactic proof of your lemma without the leading `by`.",
  "You are done when Lean reports no error and the only `sorry` left are in the given lemmas. Never write `sorry` or `admit` anywhere else.",
  "If you find that the lemma is false, call hole_verdict with verdict statement_wrong. Give a Lean proof of its negation in negation_proof (the tactic proof of `not (the statement)`, without `by`) when you have one, and the reason in argument; a reason alone is only a suspicion and changes nothing. If you cannot prove it, call hole_verdict with verdict too_hard. Say nothing of a proof you have not checked.",
].join("\n\n");

export interface HoleSessionDeps {
  journal: Journal;
  blobs: BlobStore;
  models: Models;
  /** `provider/id` of the run's model. */
  model: string;
  resolveModel: (name: string) => Promise<Model<Api>>;
  thinkingLevel: ThinkingLevel;
  ledger: Ledger;
  problemId: string;
  signal: AbortSignal;
  turn?: Turn;
  prices?: PriceBook;
  /** The claim's own workbench (`ClaimBenches.workbenchFor`). */
  workbench: (claimId: string) => Promise<Workbench>;
  actor: string;
  contextTokens: number;
  /** The seconds a Lean check may take (`RunConfig.checkTimeoutSec`); absent: the workbench's policy. */
  checkTimeoutSec?: number;
  /**
   * The `hole` role of the run (`RunConfig.roles`): its model and thinking level are `model` and `thinkingLevel` above; this carries what it adds, the sampling
   * settings sent with each request and recorded on each response's event. Absent: none, and the events are what they always were.
   */
  role?: Pick<RoleUse, "temperature" | "topP" | "record">;
  /** The run's push of verified `lean.search` hits into the check answers (`RunConfig.leanSearch`), as a prover's session has it. Absent: none. */
  leanSearch?: LeanSearchPush;
  /** The run's classical battery on the `sorry` of the hole's proof (`RunConfig.sorryBattery`). Absent: off. */
  sorryBattery?: { config: SorryBatteryConfig; host: HostTactics };
  /** Saves the session's messages under its id, as a prover's session does (`ProverOptions.transcript`): the run's `transcripts/ID.json`, which `harness audit` reads. Absent: not saved. */
  transcript?: (sessionId: string, messages: AgentMessage[]) => void;
  /** The library line's section and tool for the hole, searched by its statement (`ProblemLines.openHole`). Absent: none. */
  library?: (focus: { theorem: string; statement: string }) => Promise<OpenedSession>;
  /**
   * The heuristic card of a session that follows an oscillation (plan change IS4, `HoleSessionRequest.card`): a card of the run's bank for the hole's
   * statement, none of `avoid` (`holeCard` of `cards.ts`), as its id and its briefing section. Undefined: no card is left. Absent: no card.
   */
  card?: (focus: { statement: string; avoid: readonly string[] }) => { id: string; title: string; text: string } | undefined;
}

/** The arguments of `hole_verdict`. */
function verdictParameters() {
  return Type.Object({
    verdict: StringEnum([...HOLE_VERDICTS], { description: "proved (you checked a proof), statement_wrong (the lemma is false), or too_hard (you cannot prove it)." }),
    argument: Type.Optional(Type.String({ description: "For statement_wrong: why the lemma is false, or a counterexample. Not trusted without a checked proof." })),
    negation_proof: Type.Optional(Type.String({ description: "For statement_wrong: the tactic proof, without `by`, of the negation of the lemma. It is checked by Lean." })),
    negation_aux: Type.Optional(Type.String({ description: "For statement_wrong: helper lemmas of the negation's proof, named aux_..." })),
  });
}

/**
 * A session of the run's model with `lean_check`, `lean_edit` and `hole_verdict` on a claim's own small file (plan change CA10). It is
 * `runSession` on the claim's workbench: the checks are the workbench's, the charges go to the problem's ledger and each response is a
 * `model_call.finished` event of the line at the site `scheduler.hole`, so that the report counts the spend. The session has no attempt:
 * it is a task of a line, not a prover's attempt, so its checks carry no attempt id.
 */
export async function runHoleSession(d: HoleSessionDeps, request: HoleSessionRequest): Promise<HoleSessionResult> {
  const real = await d.workbench(request.claimId);
  const checks: { submission?: import("@seshat/core").Submission; report?: import("@seshat/core").ValidationReport; accepted: boolean; finished: boolean; progress?: { first: number; last: number } } = { accepted: false, finished: false };
  // The workbench with checks that carry no attempt id (the journal knows no attempt of this session), and that let the session look around
  // with `#check` and `example` (`SCRATCH_POLICY`, owner 2026-11-24): a file that holds one is never valid, so it is never the hole's proof.
  const bench: Workbench = Object.assign(Object.create(real) as Workbench, {
    check: async (submission: Parameters<Workbench["check"]>[0], context: Parameters<Workbench["check"]>[1]) => {
      const { attemptId: _none, ...rest } = context;
      return await real.check(submission, { ...rest, scratch: true });
    },
  });
  let verdict: HoleVerdictCall | undefined;
  const verdictTool: AgentTool<ReturnType<typeof verdictParameters>, { summary: string }> = {
    name: "hole_verdict",
    label: "Verdict on the lemma",
    description: "Ends the session with a verdict on the lemma: proved, statement_wrong (it is false) or too_hard. A verdict of proved is checked against the last Lean check, not believed.",
    parameters: verdictParameters(),
    executionMode: "sequential",
    execute: async (_id, params) => {
      verdict = {
        verdict: params.verdict,
        ...(params.argument !== undefined && params.argument.trim() !== "" ? { argument: params.argument } : {}),
        ...(params.negation_proof !== undefined && params.negation_proof.trim() !== "" ? { negation: { proof: params.negation_proof, ...(params.negation_aux !== undefined && params.negation_aux.trim() !== "" ? { aux: params.negation_aux } : {}) } } : {}),
      };
      return { content: [{ type: "text", text: `Verdict recorded: ${params.verdict}.` }], details: { summary: `verdict ${params.verdict}` }, terminate: true };
    },
  };
  const model = await d.resolveModel(d.model);
  const sessionId = `hole_${newId("hs")}`;
  // What a prover's session is given when the run has it (plan change DP4): the library's section and tool for this hole, the push of `lean.search` hits, the battery.
  const library = d.library === undefined ? undefined : await d.library({ theorem: request.name ?? "", statement: real.sketch.statement });
  // A session that follows an oscillation gets a card that no earlier session on the hole had (IS4); none is left: no card, and the prompt alone asks for another approach.
  const card = request.card === undefined || d.card === undefined ? undefined : d.card({ statement: real.sketch.statement, avoid: request.card.avoid });
  const sections = [...(card === undefined ? [] : [card]), ...(library?.sections ?? [])];
  const result = await runSession({
    models: d.models,
    model,
    thinkingLevel: d.thinkingLevel,
    ...(d.role?.temperature !== undefined ? { temperature: d.role.temperature } : {}),
    ...(d.role?.topP !== undefined ? { topP: d.role.topP } : {}),
    systemPrompt: HOLE_SYSTEM,
    prompt: `${request.prompt}${sections.map((section) => `\n\n# ${section.title}\n${section.text}`).join("")}`,
    workbench: bench,
    attemptId: sessionId,
    actor: d.actor,
    limits: { turns: request.turns, contextTokens: d.contextTokens },
    ledger: d.ledger,
    onCharge: (cost) => {
      d.journal.emit(
        "model_call.finished",
        {
          modelCallId: newId("mc"),
          line: "M12",
          problemId: d.problemId,
          model: d.model,
          outcome: "ok",
          site: SITE_HOLE,
          ...(d.role !== undefined ? { role: "hole" } : {}),
          ...(d.role?.record !== undefined ? { settings: d.role.record } : {}),
          ...(request.depth !== undefined && request.depth >= 1 ? { depth: request.depth } : {}),
          // The session id is in the request so that the audit can find the session's transcript from its calls.
          requestHash: d.blobs.put(JSON.stringify({ session: request.key, claimId: request.claimId, sessionId })),
          durationMs: 0,
          usd: cost.usd,
          inputTokens: cost.inputTokens,
          outputTokens: cost.outputTokens,
          ...(cost.cachedInputTokens !== undefined ? { cachedInputTokens: cost.cachedInputTokens } : {}),
        },
        d.actor,
      );
    },
    signal: d.signal,
    wrapUp: false,
    ...(d.turn !== undefined ? { turn: d.turn } : {}),
    ...(d.prices !== undefined ? { prices: d.prices } : {}),
    tools: [verdictTool as AgentTool<never, unknown>, ...(library?.tools ?? [])],
    endingTools: ["hole_verdict"],
    editTool: true,
    maskOldChecks: true,
    // The battery tries the hole's own proof: the `sorry` of the given lemmas in the aux region stay.
    ...(d.sorryBattery !== undefined ? { sorryBattery: sessionSorryBattery(d.journal, bench, undefined, d.sorryBattery, ["proof"]) } : {}),
    ...(d.leanSearch !== undefined ? { appendToCheck: d.leanSearch.forSession() } : {}),
    ...(d.checkTimeoutSec !== undefined ? { checkTimeoutSec: d.checkTimeoutSec } : {}),
    // A hole session ends early when its checks oscillate (IS4): no fall in errors over three checks Lean answered, or a `sorry` added.
    oscillation: true,
    // Checks refused in a row (IS5) and an oscillation (IS4) are impasses of this session, journaled once with the session as their occurrence; the table's action is taken.
    impasse: (report) => {
      const occurrence = `hole session ${request.key}`;
      return reportImpasse(d.journal, { problemId: d.problemId, claimId: request.claimId, kind: report.kind, evidence: [...report.evidence, occurrence] }, { occurrence }).action;
    },
    lines: {
      afterCheck: async (check) => {
        checks.submission = check.submission;
        checks.report = check.report;
        // Only a check that Lean answered measures the distance: a timeout, a server or REPL error has no messages, which is no distance 0, and a check refused
        // before Lean ran it is no progress (IS5).
        if (check.report.leanStatus !== undefined && LEAN_ANSWERS.includes(check.report.leanStatus)) {
          const distance = check.report.messages.filter((m) => m.severity === "error").length + check.report.sorries.length;
          checks.progress = { first: checks.progress?.first ?? distance, last: distance };
        }
        checks.accepted ||= check.accepted;
        checks.finished = check.accepted || request.done(check.submission, check.report);
        return checks.finished ? { line: "M12", reason: "the work on the lemma is done" } : undefined;
      },
    },
  });
  d.transcript?.(sessionId, result.messages);
  return {
    stop: result.stop,
    turns: result.turns,
    usd: result.cost.usd,
    ...(result.submission !== undefined ? { submission: result.submission } : {}),
    ...(result.report !== undefined ? { report: result.report } : {}),
    finished: checks.finished,
    accepted: checks.accepted,
    ...(verdict !== undefined ? { verdict } : {}),
    ...(checks.progress !== undefined ? { progress: checks.progress } : {}),
    // The best checked state of a session that oscillated, from which the next session on the hole starts (IS4).
    ...(result.stop === "oscillation" && result.best !== undefined ? { best: { submission: result.best.submission, errors: result.best.errors, sorries: result.best.sorries } } : {}),
    ...(card !== undefined ? { card: card.id } : {}),
  };
}
