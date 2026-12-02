import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { Api, AssistantMessage, Model, Models, SimpleStreamOptions } from "@earendil-works/pi-ai";
import { type BlobStore, type Journal, newId, SITE } from "@seshat/core";
import { type LineId, type Llm, type LlmRequest, type LlmResult, withJson } from "@seshat/lines";
import { type Ledger, messageCost } from "./budget.ts";
import type { PriceBook } from "./prices.ts";
import type { PlannerChoice } from "./roles.ts";
import { sampling } from "./roles.ts";
import { type Turn, TurnEndedError } from "./turns.ts";

export interface LineLlmOptions {
  line: LineId;
  journal: Journal;
  blobs: BlobStore;
  models: Models;
  /** `provider/id` of the run's model, the default. */
  model: string;
  /** Looks a `provider/id` up, with its credentials checked. */
  resolveModel: (name: string) => Promise<Model<Api>>;
  thinkingLevel: ThinkingLevel;
  /** The problem's ledger, charged with every call. */
  ledger: Ledger;
  problemId: string;
  signal: AbortSignal;
  /** The consortium turn, when the run has them: once it is over, no call is sent (documentation/human.md). */
  turn?: Turn;
  /** The host's prices; absent: pi-ai's numbers. */
  prices?: PriceBook;
  /**
   * The role of a site, when the run names one for it (`RunConfig.roles`): its model, thinking level and sampling settings for this call, at the request's
   * DP7 depth (`LlmRequest.depth`, 0 when absent: a role's `deeper` serves depth 1 or more). A request that names its own model keeps it. Absent, or undefined
   * for a site: the run's model and defaults, as before.
   */
  roleFor?: (site: string, depth: number) => PlannerChoice | undefined;
}

/**
 * A line's one-shot model calls: each is charged to the problem's ledger and recorded as a
 * `model_call.finished` event from `line:<id>`, with its site, its request and response kept as
 * blobs. `completeJson` is made from `complete` (`withJson`), so a retry is a call like the first.
 */
export function lineLlm(o: LineLlmOptions): Llm {
  return withJson(async (request: LlmRequest): Promise<LlmResult> => {
    const over = o.turn?.ended;
    if (over !== undefined) throw new TurnEndedError(over);
    if (o.signal.aborted) throw new Error(`the problem has ended (${String(o.signal.reason)}): no more model calls`);
    if (o.ledger.exhausted) throw new Error("the problem's budget is spent: no more model calls");
    // Checked before the call is paid for: the journal refuses a site that is not a dotted lowercase name.
    const site = request.site ?? `${o.line.toLowerCase()}.unlabeled`;
    if (!SITE.test(site)) throw new Error(`line ${o.line}: ${JSON.stringify(site)} is not a site: use dotted lowercase words such as graph.attempt`);
    const depth = request.depth ?? 0;
    const bound = request.model === undefined ? o.roleFor?.(site, depth) : undefined;
    const name = request.model ?? bound?.use.model ?? o.model;
    const thinkingLevel = bound?.use.thinkingLevel ?? o.thinkingLevel;
    const model = await o.resolveModel(name);
    const requestHash = o.blobs.putJson({
      model: name,
      system: request.system ?? null,
      prompt: request.prompt,
      maxTokens: request.maxTokens ?? null,
    });
    if (request.reuse === true) {
      // A call the journal holds with this very request: a process that ended after it was made, and before its answer was used.
      const held = o.journal.projection
        .modelCallsOfProblem(o.problemId)
        .findLast((call) => call.line === o.line && call.site === site && call.request_hash === requestHash && call.outcome === "ok" && call.response_hash !== null);
      const text = held?.response_hash === null || held === undefined ? undefined : o.blobs.get(held.response_hash);
      if (held !== undefined && text !== undefined) {
        return {
          text,
          cost: { usd: held.usd, inputTokens: held.input_tokens, outputTokens: held.output_tokens },
          model: held.model,
          modelCallId: held.model_call_id,
        };
      }
    }
    const modelCallId = newId("mc");
    const started = performance.now();
    // Read again, immediately before the send: another response may have ended the turn while the model was being resolved.
    // Nothing between this check and the call awaits, so no response can end the turn in between.
    const overNow = o.turn?.ended;
    if (overNow !== undefined) throw new TurnEndedError(overNow);
    const options: SimpleStreamOptions = {
      signal: o.signal,
      ...(request.maxTokens !== undefined ? { maxTokens: request.maxTokens } : {}),
      ...(thinkingLevel !== "off" ? { reasoning: thinkingLevel as NonNullable<SimpleStreamOptions["reasoning"]> } : {}),
      ...(bound !== undefined ? sampling(bound.use) : {}),
    };
    const message = await o.models.completeSimple(
      model,
      {
        ...(request.system !== undefined ? { systemPrompt: request.system } : {}),
        messages: [{ role: "user", content: request.prompt, timestamp: Date.now() }],
      },
      options,
    );
    const cost = messageCost(model, message, o.prices);
    o.ledger.charge(cost);
    const outcome = message.stopReason === "error" ? "error" : message.stopReason === "aborted" ? "aborted" : "ok";
    const text = textOf(message);
    const error = outcome === "ok" ? undefined : (message.errorMessage ?? `the model's answer was ${outcome}`);
    o.journal.emit(
      "model_call.finished",
      {
        modelCallId,
        line: o.line,
        problemId: o.problemId,
        model: name,
        outcome,
        site,
        requestHash,
        ...(bound !== undefined ? { role: bound.use.role } : {}),
        ...(bound?.use.record !== undefined ? { settings: bound.use.record } : {}),
        ...(bound?.escalated !== undefined ? { escalation: bound.escalated } : {}),
        ...(depth >= 1 ? { depth } : {}),
        ...(outcome === "ok" ? { responseHash: o.blobs.put(text) } : {}),
        ...(error !== undefined ? { error: error.slice(0, 1000) } : {}),
        durationMs: Math.round(performance.now() - started),
        usd: cost.usd,
        inputTokens: cost.inputTokens,
        outputTokens: cost.outputTokens,
        ...(cost.cachedInputTokens !== undefined ? { cachedInputTokens: cost.cachedInputTokens } : {}),
        ...(cost.savedUsd !== undefined ? { savedUsd: cost.savedUsd } : {}),
        ...(cost.offPeakUsd !== undefined ? { offPeakUsd: cost.offPeakUsd } : {}),
        ...(cost.unchargedUsd !== undefined ? { unchargedUsd: cost.unchargedUsd } : {}),
      },
      `line:${o.line}`,
    );
    if (error !== undefined) throw new Error(`the model call failed: ${error}`);
    return { text, cost, model: name, modelCallId };
  });
}

/** The text of an answer, without its thinking. */
export function textOf(message: AssistantMessage): string {
  return message.content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("\n")
    .trim();
}
