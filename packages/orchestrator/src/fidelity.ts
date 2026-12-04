import type { JsonSchema } from "@seshat/registry";
import { completeJson, judge, type Llm, withAntiSycophancy } from "@seshat/lines";

/**
 * The fidelity review at intake (plan change IS9, Ruling 49, documentation/scheduler.md, "Impasses"): the formal statement may not say what the
 * source text says. Two model calls, never a verdict and never a status:
 *
 * 1. a back-translation of the Lean statement into plain mathematical language (`fidelity.back`);
 * 2. a judge that compares that back-translation with the source text (`fidelity.review`), answering `faithful`, `restricts` or `differs`.
 *
 * The caller records a `fidelity` impasse when the judge does not answer `faithful`; the policy table's action is `ask` (a warning in an
 * automatic run, the team's question under consortium). `restricts` and `differs` are both a mismatch: a special case or a weaker form of what
 * was meant is not the statement a proof of the source should settle.
 */

export const FIDELITY_BACK_SITE = "fidelity.back";
export const FIDELITY_REVIEW_SITE = "fidelity.review";
export const FIDELITY_VERDICTS = ["faithful", "restricts", "differs"] as const;
export type FidelityVerdict = (typeof FIDELITY_VERDICTS)[number];

/** The most characters of the source sent to either call: a long prose statement is cut, never allowed to price the step out. */
export const MAX_SOURCE_CHARS = 4_000;

const BACK_SYSTEM = withAntiSycophancy(
  "You translate Lean 4 statements into plain mathematical English. Translate only what the statement says, with its hypotheses and its conclusion; " +
    "do not judge whether it is true, do not add a proof, and do not mention Lean syntax. Your answer is read by a program.",
);
const BACK_SCHEMA: JsonSchema = {
  type: "object",
  required: ["reading"],
  properties: { reading: { type: "string", minLength: 1, maxLength: 2_000 }, reason: { type: "string", maxLength: 400 } },
  additionalProperties: false,
};
const REVIEW_SYSTEM = withAntiSycophancy(
  "You compare what a formal statement says with the source text it is meant to formalize. `faithful`: the statement says the same proposition " +
    "as the source. `restricts`: it settles a special case, a weaker or stronger form, or adds or drops a hypothesis. `differs`: it is a different " +
    "statement. Judge the proposition, not the notation or the wording. Your answer is read by a program.",
);

export interface FidelityInput {
  llm: Llm;
  /** What was meant: the person's prose, or the declaration's docstring. */
  source: string;
  /** The formal statement, in signature form. */
  statement: string;
  name?: string;
  signal?: AbortSignal;
}

export interface FidelityReview {
  verdict: FidelityVerdict;
  /** The back-translation the judge read. */
  reading: string;
  /** The judge's one-sentence reason, when it gave one. */
  reason?: string;
  /** What the two calls cost, as the run's own calls are charged. */
  usd: number;
  modelCallId?: string;
}

const sourceOf = (text: string): string => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= MAX_SOURCE_CHARS ? flat : `${flat.slice(0, MAX_SOURCE_CHARS - 1)}…`;
};

/**
 * The back-translation and the judge's comparison. Throws only an interruption (a turn that ended, a stopped run) as the model calls do; the
 * caller treats every other failure as a skipped check, so that a statement is never held up by a reviewer that cannot answer.
 */
export async function reviewFidelity(o: FidelityInput): Promise<FidelityReview> {
  const source = sourceOf(o.source);
  if (source === "") throw new Error("fidelity: the source text is empty");
  const back = await completeJson<{ reading: string; reason?: string }>(o.llm, {
    system: BACK_SYSTEM,
    prompt:
      `Lean 4 statement${o.name !== undefined ? ` (${o.name})` : ""}:\n${o.statement}\n\n` +
      "Write, in plain mathematical English, the proposition this statement states: its hypotheses, then its conclusion. " +
      "Keep every bound and every condition. Do not say whether it is true.",
    schema: BACK_SCHEMA,
    maxTokens: 500,
    site: FIDELITY_BACK_SITE,
    reuse: true,
    ...(o.signal !== undefined ? { signal: o.signal } : {}),
  });
  const reading = back.value.reading.trim();
  const judged = await judge<FidelityVerdict>(o.llm, {
    system: REVIEW_SYSTEM,
    prompt:
      `The source text (what was meant):\n${source}\n\n` +
      `The formal statement, in Lean:\n${o.statement}\n\n` +
      `Its back-translation, in plain mathematical English:\n${reading}\n\n` +
      "Does the back-translation say the same proposition as the source? Answer `faithful`, `restricts` or `differs`.",
    site: FIDELITY_REVIEW_SITE,
    k: 1,
    options: FIDELITY_VERDICTS,
    maxTokens: 200,
    ...(o.signal !== undefined ? { signal: o.signal } : {}),
  });
  const verdict = judged.result;
  if (verdict === undefined) throw new Error("fidelity: the judge gave no verdict");
  const vote = judged.votes[0];
  return {
    verdict,
    reading,
    ...(vote?.reason !== undefined ? { reason: vote.reason } : {}),
    usd: back.cost.usd + judged.cost.usd,
    ...(vote?.modelCallId !== undefined ? { modelCallId: vote.modelCallId } : {}),
  };
}
