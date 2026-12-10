import { type Journal, type Json, newId, type Projection } from "@seshat/core";
import { isDeclarationName } from "@seshat/lean-search";
import { INFORMAL_PROOF_KIND, informalProofOfNodes } from "@seshat/memory";

/**
 * The formal-cost triage (plan change PA14, documentation/scheduler.md, "The budget gate"): before money goes into a problem, a guess at how large its
 * formalization will be, from what the journal already holds, so that the gate can put its spending where a proof is likely to fit. A pure function of
 * its input: no model call, no Lean. It is a prior and nothing more: it changes no claim's status, and a probe that made Lean progress is stronger
 * evidence than it is (the gate reads it only where the probe made none).
 */

/** The `formal_triage` node of a problem's claim. */
export const TRIAGE_KIND = "formal_triage";

/**
 * The classes: `invest` (work it as usual), `short` (a try capped at a few probes), `skip` (the probe alone), and, under `RunConfig.longProof`,
 * `long` (a proof over the short limits that is worth a long try: the gate follows the frontier's growth, not a cap).
 */
export type TriageClass = "invest" | "short" | "skip" | "long";

/** The allowance, in dollars, from which a proof over the short limits is `long` and not `skip` (`RunConfig.longProof.triageUsd`). */
export const DEFAULT_LONG_TRIAGE_USD = 1;
/** The finished sessions in a row that may close no hole before the gate stops a `long` problem (`RunConfig.longProof.dryChecks`). */
export const DEFAULT_DRY_CHECKS = 3;

/** The most nested local redrafts of a `too_hard` hole (`RunConfig.longProof.depth`, DP7): 1 redrafts a hole of the problem's blueprint, never a hole of a redraft. */
export const DEFAULT_REDRAFT_DEPTH = 1;

/** Past this many frozen links the view of the locked prefix is bounded (`RunConfig.longProof.freeze.showAll`, VL5b). */
export const DEFAULT_SHOW_ALL = 40;
/** How many frozen links a bounded view shows, the most relevant to the goal (`RunConfig.longProof.freeze.show`, VL5b). */
export const DEFAULT_SHOW = 20;

/** The bound of the view of the frozen links under `longProof` (VL5b), or undefined when `freeze` is off. */
export function lockedViewOf(lp: Pick<LongProofConfig, "freeze">): { showAll: number; show: number } | undefined {
  if (lp.freeze === false) return undefined;
  const set = typeof lp.freeze === "object" ? lp.freeze : {};
  return { showAll: set.showAll ?? DEFAULT_SHOW_ALL, show: set.show ?? DEFAULT_SHOW };
}

/** The frontier weights of a `long` problem's gate: a plausible test or a dead end is not a closed hole, so neither moves the frontier for the gate (a setting of `frontier.weights` overrides). */
export const LONG_PROOF_WEIGHTS = { evidence: 0, dead_end: 0 } as const;

/** `RunConfig.longProof`: the options of the `long` class and of the gate that follows it. */
export interface LongProofConfig {
  triageUsd?: number;
  dryChecks?: number;
  /** With line M12's `blueprints`: the first blueprint is drafted from the accepted informal proof (M12's `fromInformal`). Default true. */
  draft?: boolean;
  /** The drafts asked for, of which the one with the fewest holes is kept (M12's `drafts`). Default 1. */
  drafts?: number;
  /**
   * With line M12's `blueprints`: proved holes and accepted `aux_` lemmas move into a locked prefix of the problem's file, shown by statement only (M12's `freeze`, LP3).
   * Default true. An object is `true` with the bound of the view (VL5b): past `showAll` locked lemmas (default `DEFAULT_SHOW_ALL`, 40) the model reads the `show` most
   * relevant to the goal (default `DEFAULT_SHOW`, 20) and how many are hidden, and M3's `library_search` searches them.
   */
  freeze?: boolean | { showAll?: number; show?: number };
  /**
   * With line M12's `blueprints`: how deep a hole that ended `too_hard` (for a reason other than the budget) is drafted again as a blueprint of its own, the hole
   * as its target, before a refinement round (M12's `redraftDepth`, DP7); 0 turns it off. Default `DEFAULT_REDRAFT_DEPTH` (1).
   */
  depth?: number;
  /**
   * With line M12's `blueprints`: a hole cut by its turns gets more sessions instead of one, while each such session brought Lean closer to done (M12's
   * `holeProgress`, VL3; the plan's `holeContinuation: "progress"`). Default false.
   */
  holeProgress?: boolean;
}

/**
 * What `RunConfig.longProof` allows: an object, `triageUsd` above 0, `dryChecks` and `drafts` whole numbers of at least 1, `depth` a whole number of at least 0, `draft`, `freeze` and
 * `holeProgress` booleans, and `triage` on (the class comes from it). The draft, the frozen links, the local redraft and the progress rule are for line M12's blueprints and do nothing without
 * them (`draft: true`, `drafts`, `freeze: true`, `depth` or `holeProgress: true` asked for in a run that has none is a problem). Problems
 * in words; empty: fine.
 */
export function longProofConfigProblems(config: unknown, triage: boolean, blueprints = true): string[] {
  if (config === undefined) return [];
  if (typeof config !== "object" || config === null || Array.isArray(config)) return ["longProof must be an object: { triageUsd?: number, dryChecks?: integer, draft?: boolean, drafts?: integer, freeze?: boolean | { showAll?: integer, show?: integer }, depth?: integer, holeProgress?: boolean }"];
  const c = config as Record<string, unknown>;
  const problems: string[] = [];
  for (const key of Object.keys(c)) if (!["triageUsd", "dryChecks", "draft", "drafts", "freeze", "depth", "holeProgress"].includes(key)) problems.push(`longProof.${key} is not a setting (triageUsd, dryChecks, draft, drafts, freeze, depth, holeProgress)`);
  if (c.triageUsd !== undefined && !(typeof c.triageUsd === "number" && c.triageUsd > 0)) problems.push(`longProof.triageUsd must be above 0, got ${String(c.triageUsd)}`);
  if (c.dryChecks !== undefined && !(Number.isInteger(c.dryChecks) && (c.dryChecks as number) >= 1)) problems.push(`longProof.dryChecks must be a whole number of at least 1, got ${String(c.dryChecks)}`);
  if (c.draft !== undefined && typeof c.draft !== "boolean") problems.push(`longProof.draft must be true or false, got ${String(c.draft)}`);
  if (c.drafts !== undefined && !(Number.isInteger(c.drafts) && (c.drafts as number) >= 1)) problems.push(`longProof.drafts must be a whole number of at least 1, got ${String(c.drafts)}`);
  if (c.freeze !== undefined && typeof c.freeze !== "boolean") {
    if (typeof c.freeze !== "object" || c.freeze === null || Array.isArray(c.freeze)) problems.push(`longProof.freeze must be true, false or { showAll?, show? }, got ${String(c.freeze)}`);
    else {
      const f = c.freeze as Record<string, unknown>;
      for (const key of Object.keys(f)) if (!["showAll", "show"].includes(key)) problems.push(`longProof.freeze.${key} is not a setting (showAll, show)`);
      for (const key of ["showAll", "show"]) {
        if (f[key] !== undefined && !(Number.isInteger(f[key]) && (f[key] as number) >= 1)) problems.push(`longProof.freeze.${key} must be a whole number of at least 1, got ${String(f[key])}`);
      }
    }
  }
  if (c.depth !== undefined && !(Number.isInteger(c.depth) && (c.depth as number) >= 0)) problems.push(`longProof.depth must be a whole number of at least 0, got ${String(c.depth)}`);
  if (!blueprints && (c.draft === true || c.drafts !== undefined || c.freeze === true || (typeof c.freeze === "object" && c.freeze !== null))) problems.push("longProof.draft, longProof.drafts and longProof.freeze need line M12 with the option blueprints");
  if (c.holeProgress !== undefined && typeof c.holeProgress !== "boolean") problems.push(`longProof.holeProgress must be true or false, got ${String(c.holeProgress)}`);
  if (!blueprints && c.depth !== undefined) problems.push("longProof.depth needs line M12 with the option blueprints");
  if (!blueprints && c.holeProgress === true) problems.push("longProof.holeProgress needs line M12 with the option blueprints");
  if (!triage) problems.push("longProof goes with triage: the `long` class is one of its classes");
  return problems;
}

/** An informal proof longer than this many characters is a large formalization. */
export const MAX_PROOF_CHARS = 6000;
/** More numbered steps or claims than this in the informal proof is a large formalization. */
export const MAX_STEPS = 12;
/** A proof this short, with every fact found and nothing against it, is worth the whole allowance. Between this and `MAX_PROOF_CHARS` the problem is a short try. */
export const SHORT_PROOF_CHARS = 4000;
/** When more than this share of the facts the proof relies on is not found in Mathlib by `lean.search`, the formalization starts with missing lemmas. */
export const MIN_FACT_SHARE = 0.5;
/** A statement longer than this many characters is not `invest`: its formalization starts large. */
export const LONG_STATEMENT_CHARS = 1500;
/**
 * An allowance under this many dollars is small: a problem that would be a `short` try is a `skip`. The bound is about one short try's probes (a
 * probe costs roughly $0.03 to $0.07), not the campaign's whole allowance: a $0.56 campaign can pay for a short try, and the gate's own estimate
 * refuses one it cannot pay.
 */
export const SMALL_BUDGET_USD = 0.1;
/** A `short` problem may spend this many times the probe's cap in all (a probe with its one extension spends at most three). */
export const SHORT_PROBES = 3;

export interface TriageInput {
  /** The problem's newest `informal_proof` node; absent when the loop did not run. `text` is empty when the blob is not there. */
  informal?: { accepted: boolean; text: string; facts: readonly string[]; hits: readonly string[] } | undefined;
  /** Whether `lean.search` was available to look the facts up: when not, the facts are not judged. Default true. */
  searched?: boolean | undefined;
  /** `plausible`'s result (`counterexample`, `no_counterexample`, ...), from the problem's hygiene nodes. */
  plausible?: string | undefined;
  /** The first-cases table, when one was computed: its rows, and whether both sides differ on one of them. */
  firstCases?: { rows: number; differs: boolean } | undefined;
  /** The statement's length in characters. */
  statementChars?: number | undefined;
  /** The problem's allowance in dollars; absent: not small. */
  budgetUsd?: number | undefined;
  /** Under `RunConfig.longProof`: the least allowance, in dollars, at which a proof over the short limits is `long`. Absent: there is no `long` class. */
  longUsd?: number | undefined;
}

export interface TriageResult {
  class: TriageClass;
  reasons: string[];
}

/** The steps a proof's text shows: lines that open with a number ("1.", "2)") or a "Step", "Claim" or "Lemma" and a number. */
export function proofSteps(text: string): number {
  return (text.match(/^[ \t]*(?:\(?\d{1,2}[.):]|(?:step|claim|lemma)\s+\d{1,2}\b)/gim) ?? []).length;
}

/** The share of the facts that `lean.search` found, taking the names that came back over the facts (at most 1); no fact: 1. */
export function factShare(facts: readonly string[], hits: readonly string[]): number {
  return facts.length === 0 ? 1 : Math.min(1, hits.length / facts.length);
}

/**
 * The facts that name a Mathlib declaration, which `lean.search` can look up. An older answer, or a model that ignores the prompt, may list a short
 * description instead; a description is not a name, so a search that finds nothing for it says nothing about Mathlib. Reading the two as one made
 * every prose disproof look like a proof whose lemmas are all missing (the conj58 run: 0 names found for 5 descriptions, and the triage said `skip`).
 */
export function factNames(facts: readonly string[]): string[] {
  const names: string[] = [];
  for (const fact of facts) {
    const ticked = /`([^`\n]+)`/.exec(fact)?.[1]?.trim();
    const plain = fact.trim().replace(/^`+|`+$/g, "");
    const name = ticked !== undefined && isDeclarationName(ticked) ? ticked : isDeclarationName(plain) ? plain : undefined;
    if (name !== undefined && !names.includes(name)) names.push(name);
  }
  return names;
}

export function triageProblem(input: TriageInput): TriageResult {
  const bad: string[] = [];
  /** How many of `bad` only say that the proof is long: such a proof is `long` when nothing else is against it. */
  let tooLong = 0;
  const notInvest: string[] = [];
  const proof = input.informal;
  const text = proof?.text ?? "";
  if (proof === undefined || !proof.accepted) bad.push(proof === undefined ? "no informal proof was written" : "no informal proof was accepted");
  else {
    if (text.length > MAX_PROOF_CHARS) {
      bad.push(`the informal proof has ${text.length} characters, over ${MAX_PROOF_CHARS}`);
      tooLong += 1;
    }
    else if (text.length === 0) notInvest.push("the informal proof's text is not in the run: its length is not known");
    else if (text.length > SHORT_PROOF_CHARS) notInvest.push(`the informal proof has ${text.length} characters, over ${SHORT_PROOF_CHARS}`);
    const steps = proofSteps(text);
    if (steps > MAX_STEPS) {
      bad.push(`the informal proof has ${steps} numbered steps, over ${MAX_STEPS}`);
      tooLong += 1;
    }
    if (proof.facts.length > 0) {
      const names = factNames(proof.facts);
      const described = proof.facts.length - names.length;
      if (names.length === 0) {
        // A short description is not a declaration name: `lean.search` cannot say whether Mathlib has it, so it is no evidence against the proof.
        notInvest.push(`${described} fact(s) are descriptions, not Mathlib declaration names: lean.search cannot judge them`);
      } else {
        if (input.searched === false) notInvest.push(`${names.length} Mathlib name(s) were not looked up (no lean.search)`);
        else {
          const share = factShare(names, proof.hits);
          if (share < MIN_FACT_SHARE) bad.push(`${proof.hits.length} name(s) found for ${names.length} Mathlib name(s): under half are in Mathlib`);
          else if (share < 1) notInvest.push(`${proof.hits.length} name(s) found for ${names.length} Mathlib name(s): not all are in Mathlib`);
        }
        if (described > 0) notInvest.push(`${described} of ${proof.facts.length} fact(s) are descriptions, not names: lean.search cannot judge them`);
      }
    }
  }
  if (input.statementChars !== undefined && input.statementChars > LONG_STATEMENT_CHARS) notInvest.push(`the statement has ${input.statementChars} characters, over ${LONG_STATEMENT_CHARS}`);
  if (input.plausible === "counterexample") notInvest.push("plausible found a counterexample: the statement is probably false, and a refutation is a short try");
  if (input.firstCases?.differs === true) notInvest.push(`the first cases differ on one of ${input.firstCases.rows} row(s): the statement is probably false, and a refutation is a short try`);
  // A proof over the short limits, otherwise accepted, with at least half its named facts looked up and found, under `longProof` and with room in the allowance: `long`.
  const names = proof === undefined ? [] : factNames(proof.facts);
  const factsFound = proof !== undefined && (proof.facts.length === 0 || (names.length > 0 && input.searched !== false && factShare(names, proof.hits) >= MIN_FACT_SHARE));
  if (tooLong > 0 && tooLong === bad.length && factsFound && input.longUsd !== undefined && (input.budgetUsd === undefined || input.budgetUsd >= input.longUsd)) {
    return { class: "long", reasons: [...bad, ...notInvest, `the allowance is at least $${input.longUsd}: a long try, which the gate follows by the frontier's growth`] };
  }
  if (bad.length > 0) {
    const small = input.budgetUsd !== undefined && input.budgetUsd < SMALL_BUDGET_USD;
    return { class: small ? "skip" : "short", reasons: [...bad, ...notInvest, small ? `the allowance of $${(input.budgetUsd as number).toFixed(4)} is under $${SMALL_BUDGET_USD}: a short try has no room` : "the allowance has room for a short try"] };
  }
  if (notInvest.length > 0) return { class: "short", reasons: notInvest };
  return { class: "invest", reasons: [`an accepted informal proof of ${text.length} characters, ${proofSteps(text)} numbered step(s), whose facts are found in Mathlib`] };
}

/** The `formal_triage` node's data: the class and the reasons, with the problem. */
export interface TriageData extends TriageResult {
  problemId: string;
}

/** Journals a triage as a `formal_triage` node of the claim (a record of the harness: no status changes). */
export function recordTriage(journal: Journal, o: { claimId: string; problemId: string; result: TriageResult }): string {
  const nodeId = newId("nod");
  const data: TriageData = { problemId: o.problemId, class: o.result.class, reasons: o.result.reasons };
  journal.emit("node.recorded", { nodeId, kind: TRIAGE_KIND, claimId: o.claimId, data: data as unknown as Json }, "orchestrator");
  return nodeId;
}

/** The newest triage among a claim's `formal_triage` nodes, or undefined. */
export function triageOfNodes(nodes: ReadonlyArray<{ data: unknown }>): TriageResult | undefined {
  for (const node of [...nodes].reverse()) {
    const d = node.data as Partial<TriageData> | null;
    if (typeof d !== "object" || d === null) continue;
    if ((d.class === "invest" || d.class === "short" || d.class === "skip" || d.class === "long") && Array.isArray(d.reasons)) return { class: d.class, reasons: d.reasons.map(String) };
  }
  return undefined;
}

/** What a live projection holds of a problem, as the triage's input: its newest informal proof (the text from `read`) and its `plausible` hygiene node's result. */
export function triageInputOfProjection(p: Projection, claimId: string, read: (hash: string) => string | undefined): Pick<TriageInput, "informal" | "plausible"> {
  const informal = informalProofOfNodes(p.nodes(INFORMAL_PROOF_KIND, claimId), read);
  const plausible = p
    .nodes("hygiene", claimId)
    .map((n) => n.data as { check?: unknown; result?: unknown })
    .filter((d) => d?.check === "plausible")
    .at(-1)?.result;
  return {
    informal: informal === undefined ? undefined : { accepted: informal.accepted, text: informal.text, facts: informal.facts, hits: informal.hits },
    plausible: typeof plausible === "string" ? plausible : undefined,
  };
}
