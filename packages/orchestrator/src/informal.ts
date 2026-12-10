import { type BlobStore, type ImpasseAction, type Journal, type Json, newId, type Projection } from "@seshat/core";
import { createTwin, disproofTwin, type EdgeCheckOptions, informalDisproof, recheckTwin, recordTwinWork, redirectedTwin, twinWorkOf } from "@seshat/graph";
import { JsonAnswerError, type Llm } from "@seshat/lines";
import type { ComputeTool } from "@seshat/classical";
import { impasseAction } from "@seshat/scheduler";
import type { ImpasseReport } from "./budget-gate.ts";
import { factNames } from "./triage.ts";
import { type InformalDirection, INFORMAL_PROOF_KIND, informalProofOfNodes, informalSection, type InformalProofData, quotedSketch, screenSketch } from "@seshat/memory";

/**
 * The informal proof first (plan changes PA13, NL2, AL1, AL2, documentation/informal.md). Once per problem, before the first outer prover session and
 * before M12's first blueprint: a generator writes a proof in natural language, a verifier reads it, and the proof is revised or regenerated until
 * `passes` independent verifier passes in a row say `correct`, or `rounds` generate-or-revise calls are made. The generator may conclude that the statement
 * is false and write a disproof instead (a counterexample, or an argument for the negation), which the verifier judges as a proof of the negation. The
 * result is a hint, journaled as an `informal_proof` node of the problem's claim: it never changes a claim's status, and nothing here says "proved" or
 * "refuted". Only Lean judges.
 */
export interface InformalFirst {
  /** The `correct` verdicts in a row that accept a proof. Default `DEFAULT_PASSES`. */
  passes?: number;
  /** The most generate-or-revise calls. Default `DEFAULT_ROUNDS`. */
  rounds?: number;
  /**
   * After this many `wrong` verdicts in the problem's loop, an acceptance needs one more independent verifier pass of the same text (plan change IS2,
   * the `self_check` impasse). 0: never. Default `DEFAULT_SELF_CHECK_AFTER`.
   */
  selfCheckAfter?: number;
}

export const DEFAULT_PASSES = 3;
export const DEFAULT_ROUNDS = 4;
export const DEFAULT_SELF_CHECK_AFTER = 2;
/** The seconds a disproof's counterexample program may run on the compute capability (IS2). */
export const COUNTEREXAMPLE_TIMEOUT_SEC = 30;
/** The most characters of a counterexample program: the compute capabilities' own input limit. */
export const COUNTEREXAMPLE_PROGRAM_CHARS = 20000;
/** The node kind of a disproof's counterexample check (IS2): evidence, `computed` at most, never a status. */
export const COUNTEREXAMPLE_CHECK_KIND = "counterexample_check";
/** The most Mathlib facts a proof lists, and the most `lean.search` queries made for them. */
export const MAX_FACTS = 5;
/** What the gate is told each call of the loop costs, as a share of the problem's allowance. */
export const INFORMAL_CALL_SHARE = 0.02;
/** The names kept for each fact. */
export const HITS_PER_FACT = 3;

/** The sites of the loop's calls (`model_call.finished`), charged to the problem. */
export const SITE_INFORMAL_GENERATE = "informal.generate";
export const SITE_INFORMAL_VERIFY = "informal.verify";
export const SITE_INFORMAL_REVISE = "informal.revise";
/** The site of a disproof's counterexample program (IS2), the verifier role's. */
export const SITE_INFORMAL_COUNTEREXAMPLE = "informal.counterexample";
/** The line the loop's calls are recorded under. */
export const INFORMAL_LINE = "informal";

/** The problems of an `informalFirst` setting; empty when it is fine. */
export function checkInformalFirst(config: InformalFirst): string[] {
  const problems: string[] = [];
  if (typeof config !== "object" || config === null || Array.isArray(config)) return ["informalFirst must be an object"];
  for (const key of Object.keys(config)) if (key !== "passes" && key !== "rounds" && key !== "selfCheckAfter") problems.push(`informalFirst.${key}: unknown setting; they are passes, rounds and selfCheckAfter`);
  if (config.passes !== undefined && !(Number.isInteger(config.passes) && config.passes >= 1)) problems.push("informalFirst.passes must be a whole number of at least 1");
  if (config.rounds !== undefined && !(Number.isInteger(config.rounds) && config.rounds >= 1)) problems.push("informalFirst.rounds must be a whole number of at least 1");
  if (config.selfCheckAfter !== undefined && !(Number.isInteger(config.selfCheckAfter) && config.selfCheckAfter >= 0)) problems.push("informalFirst.selfCheckAfter must be a whole number of at least 0");
  return problems;
}

/** The setting with its defaults. */
export function informalSettings(config: InformalFirst): { passes: number; rounds: number; selfCheckAfter: number } {
  return { passes: config.passes ?? DEFAULT_PASSES, rounds: config.rounds ?? DEFAULT_ROUNDS, selfCheckAfter: config.selfCheckAfter ?? DEFAULT_SELF_CHECK_AFTER };
}

export type Verdict = "correct" | "fixable" | "wrong";

/**
 * The version of the generator's prompt (journaled in the node as `generatorPrompt`). v2: the answer says its direction, a proof or a disproof. v3
 * (IS2): a revision is written to stand alone, with no word of the earlier text or of the reader's findings, so that the verifier reads no history.
 * v4: the `Mathlib facts` lines are fully qualified declaration names, not sentences, so that `lean.search` can judge them.
 */
export const GENERATOR_PROMPT_VERSION = "v4";
const GENERATOR_SYSTEM =
  "You are a careful mathematician. You write complete, rigorous proofs in natural language, or, when a statement is false, complete disproofs. You have no tools, and a reader will check every step.";
/**
 * The version of the verifier's prompt (journaled in the node as `verifierPrompt`). v2 (task 51): look for the first gap, name each key step to say
 * `correct`, check against the first cases. v3: a disproof is judged as a proof of the negation, its counterexample's computations checked.
 */
export const VERIFIER_PROMPT_VERSION = "v3";
const VERIFIER_SYSTEM =
  "You are a strict referee. You read one proof of a statement and judge it as it stands, step by step. You do not repair it, and you do not trust a claim that is not shown. " +
  "Look for the first gap or error. Any unjustified step, any appeal to \"it is well known\" or \"clearly\" without a reference, and any case left out is `fixable` at least. " +
  "Answer `correct` only if you can name, in your findings, each key step of the proof and why it holds.";

const FORMAT =
  "Begin with a line `Direction: proof` if you prove the theorem, or `Direction: disproof` if you conclude that it is false. A disproof proves the negation of the statement: " +
  "give an explicit counterexample with every computation that checks it and why it meets each hypothesis, or a complete argument that the statement fails. " +
  "Write the whole proof or disproof in natural language, every step justified. Then, on its own line, write `Mathlib facts:` followed by at most 5 lines, each `- ` and a Mathlib declaration name the argument relies on, fully qualified (for example `Nat.add_comm` or `SimpleGraph.Connected`), never a sentence or a description; if you do not know a name, leave that fact out.";

/** The text of the generation call: the statement, what the harness knows of it, a person's sketch as data, and a note on a failed approach. */
export function generatePrompt(o: { statement: string; doc?: string; firstCases?: { title: string; text: string }; sketch?: { by: string; text: string }; failed?: string }): string {
  return [
    "Prove the following theorem, or disprove it if it is false.",
    `The statement, in Lean 4:\ntheorem target ${o.statement.trim()}`,
    o.doc !== undefined && o.doc.trim() !== "" ? `Its description in words:\n${o.doc.trim()}` : "",
    o.firstCases !== undefined ? `${o.firstCases.title}:\n${o.firstCases.text}` : "",
    o.sketch !== undefined ? `A sketch from ${o.sketch.by}, who gave it for this theorem. It is informal and unchecked: it may be wrong or incomplete. Use it for ideas.\n${quotedSketch(o.sketch.text)}` : "",
    o.failed !== undefined ? `An earlier approach failed: ${oneLine(o.failed)}. Try another.` : "",
    FORMAT,
  ].filter((t) => t !== "").join("\n\n");
}

/** The text of the revision call: the statement, the proof (or disproof) and what the verifier found in it. */
export function revisePrompt(o: { statement: string; doc?: string; proof: string; findings: readonly string[]; direction?: InformalDirection }): string {
  const disproof = o.direction === "disproof";
  return [
    disproof
      ? "Revise a disproof of the following theorem: an argument that it is false. A reader found problems in it that can be repaired."
      : "Revise a proof of the following theorem. A reader found problems in it that can be repaired.",
    `The statement, in Lean 4:\ntheorem target ${o.statement.trim()}`,
    o.doc !== undefined && o.doc.trim() !== "" ? `Its description in words:\n${o.doc.trim()}` : "",
    `The ${disproof ? "disproof" : "proof"}:\n${o.proof.trim()}`,
    `What the reader found:\n${o.findings.map((f) => `- ${oneLine(f)}`).join("\n")}`,
    `Fix every point, keeping what was right. Write the result as a text that stands alone: a new reader sees only it, so do not mention the earlier version, the reader or what was fixed. ${FORMAT}`,
  ].filter((t) => t !== "").join("\n\n");
}

/**
 * The text of the verification call. It holds the statement and the final proof text, and nothing else: no reasoning content, no earlier round and no
 * finding of an earlier pass (AL1). A disproof is judged as a proof of the negation: the verifier is told to check its counterexample's computations.
 */
export function verifyPrompt(o: { statement: string; doc?: string; proof: string; firstCases?: { title: string; text: string }; direction?: InformalDirection }): string {
  const disproof = o.direction === "disproof";
  return [
    disproof
      ? "Judge the disproof below of the following theorem. It argues that the theorem is false: judge it as a proof of the negation of the statement. " +
        "Redo every computation of its counterexample yourself, and check that the counterexample meets each hypothesis; a computation you cannot confirm is `wrong`."
      : "Judge the proof below of the following theorem.",
    `The statement, in Lean 4:\ntheorem target ${o.statement.trim()}`,
    o.doc !== undefined && o.doc.trim() !== "" ? `Its description in words:\n${o.doc.trim()}` : "",
    o.firstCases !== undefined ? `${o.firstCases.title}, computed by the harness (check the proof's claims against them: a claim they contradict is wrong):\n${o.firstCases.text}` : "",
    `The ${disproof ? "disproof" : "proof"}:\n${o.proof.trim()}`,
    'Look for the first gap or error. Treat any unjustified step, any appeal to "it is well known" or "clearly" without a reference, and any case left out as `fixable` at least. ' +
      'Answer `correct` only if every step holds and the proof is complete, and you can name each key step and why it holds. `fixable` if it has gaps or errors that a repair of the same argument would fix, `wrong` if the approach cannot work or proves something else. ' +
      'List what you found in "findings", one short sentence each: for a `correct` proof, each key step and why it holds; otherwise each gap or error. A `correct` with no findings is read as `fixable`.',
  ].filter((t) => t !== "").join("\n\n");
}

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

/** The line that says an answer's direction (`Direction: proof` or `Direction: disproof`), Markdown emphasis allowed. */
const DIRECTION_LINE = /^[ \t>*#_]*Direction[ \t*_]*:[ \t*_]*(proof|disproof)\b[ \t*_.]*$/im;

/**
 * Splits an answer into the proof and the Mathlib facts it lists at its end (at most `MAX_FACTS`), and reads its direction: `direction: "disproof"` when
 * its first `Direction:` line says so (the line is not part of the text); absent for a proof, or for an answer that says no direction.
 */
export function splitProof(answer: string): { proof: string; facts: string[]; direction?: "disproof" } {
  const raw = answer.replace(/\r\n?/g, "\n");
  const said = DIRECTION_LINE.exec(raw);
  // The matched line itself is cut out, by its place: the same words earlier in a line of the text stay as they were.
  const text = said === null ? raw : `${raw.slice(0, said.index)}${raw.slice(said.index + said[0].length)}`.replace(/^\n+/, "");
  const direction = said?.[1]?.toLowerCase() === "disproof" ? { direction: "disproof" as const } : {};
  const marker = /^[ \t>*#_]*Mathlib facts[ \t*_]*:?[ \t*_]*$/im;
  let at = -1;
  let after = "";
  const all = [...text.matchAll(new RegExp(marker.source, "gim"))];
  const last = all.at(-1);
  if (last?.index !== undefined) {
    at = last.index;
    after = text.slice(last.index + last[0].length);
  }
  if (at < 0) return { proof: screenSketch(text), facts: [], ...direction };
  const facts = after
    .split("\n")
    .map((line) => line.replace(/^[ \t]*(?:[-*•]|\d+[.)])[ \t]*/, "").trim())
    .filter((line) => line !== "")
    .map((line) => oneLine(line).slice(0, 200))
    .slice(0, MAX_FACTS);
  return { proof: screenSketch(text.slice(0, at)), facts, ...direction };
}

/** What the loop ends with. */
export interface InformalOutcome {
  /** The accepted proof, or the last one written; undefined when none was. */
  proof?: string;
  /** `disproof` when that text argues the statement is false; absent for a proof. */
  direction?: "disproof";
  facts: string[];
  accepted: boolean;
  /** The `correct` verdicts in a row at the end. */
  passes: number;
  /** The `correct` verdicts in a row an acceptance needed at the end: the setting's `passes`, one more once the `self_check` impasse applied (IS2). */
  required: number;
  /** The generate-or-revise calls made. */
  rounds: number;
  verdicts: Verdict[];
  stop: "accepted" | "rounds" | "gate" | "failed" | "stopped";
  /** Why a loop ended other than by acceptance or the cap, in words. */
  detail?: string;
  /** The counterexample checks of disproofs the verifier passed, in order (IS2); absent when none was made. */
  checks?: CounterexampleCheck[];
}

/**
 * A disproof's counterexample, checked by computation before its acceptance (plan change IS2): a program the model wrote computes, from the statement's
 * definitions, the quantities the disproof states, on the compute capability. `agree`: the computed values are the text's (evidence, `computed` at
 * most); `disagree`: they are not, and the disproof is refused as `wrong`; `not_computable`, `failed` (no answer, a program that failed, timed out
 * or did not print the values) and `no_tool` (the host offers no compute tool): the verifier alone decides, as before.
 */
export interface CounterexampleCheck {
  result: "agree" | "disagree" | "not_computable" | "failed" | "no_tool";
  /** In words: what was computed, or why nothing was. */
  reason: string;
  /** The compute capability the program ran on. */
  tool?: string;
  /** The program, as the model wrote it. */
  program?: string;
  /** The quantities and the values the text states for them. */
  expected?: Array<{ quantity: string; value: string }>;
  /** The values the program printed, by quantity. */
  computed?: Record<string, string>;
  /** The text that was checked. */
  proof: string;
}


export interface InformalLoopOptions {
  /** `selfCheckAfter` absent: `DEFAULT_SELF_CHECK_AFTER`, as in a run (`informalSettings`). */
  settings: { passes: number; rounds: number; selfCheckAfter?: number };
  /** The problem's one-shot calls. A call goes to the model of its role: the planner's for the sites `informal.generate` and `informal.revise`, the verifier's for `informal.verify`. */
  llm: Llm;
  statement: string;
  /** The statement's docstring or natural-language form. */
  doc?: string;
  firstCases?: { title: string; text: string };
  sketch?: { by: string; text: string };
  /** The problem's budget gate, asked before every call but a text's first verification (its round's ask covers it); a skip ends the loop. */
  ask?: (estimateUsd: number) => Promise<{ action: "launch" | "skip"; reason: string }>;
  /** What the gate is told a call costs, in dollars. */
  estimateUsd: number;
  signal: AbortSignal;
  /** An error that is not a failure of the loop (the turn is over): thrown again. */
  interrupted?: (error: unknown) => boolean;
  log?: (text: string) => void;
  /**
   * Reports an impasse of the loop (IS2's `self_check`) and returns its action: the run gives `reportImpasse` on the problem's journal. Absent, the
   * policy table's action is taken and nothing is journaled.
   */
  impasse?: (report: { kind: "self_check"; evidence: string[] }) => ImpasseAction;
  /**
   * The host's compute tool a disproof's counterexample is checked on (IS2): `registryCompute` of `@seshat/classical`, as the lines use it. Absent (the
   * host offers none): no check, and the verifier alone decides (`no_tool`).
   */
  compute?: ComputeTool;
}

const VERDICT_SCHEMA = {
  type: "object",
  properties: { verdict: { type: "string", enum: ["correct", "fixable", "wrong"] }, findings: { type: "array", items: { type: "string" } } },
  required: ["verdict", "findings"],
} as const;

/**
 * The loop (AL1): generate; verify the final text in a fresh call; `correct` counts one pass and the proof is accepted after `passes` of them in a row;
 * `fixable` goes, with its findings, to a revision whose answer is verified again; `wrong` starts a fresh generation that is told only that an earlier
 * approach failed and why, in a line. At most `rounds` generate-or-revise calls. Every call is asked of the gate first, and a skip ends the loop, except
 * a text's first verification, which its round's ask covers.
 * A call that fails ends it too, with the last proof kept and not accepted.
 *
 * The model checks itself (IS2): once the loop has had `selfCheckAfter` `wrong` verdicts, a text that reaches `passes` is a `self_check` impasse, and
 * its action (`redraft` in the table: the acceptance is drafted again) asks for one more independent pass, for this text and any later one. A disproof
 * the verifier passed is then checked by computation (`checkCounterexample`) when the host has a compute tool: values that disagree with the text
 * refuse it as `wrong`; anything else accepts it, as the verifier said.
 */
export async function runInformalLoop(o: InformalLoopOptions): Promise<InformalOutcome> {
  const { passes, rounds: maxRounds } = o.settings;
  const selfCheckAfter = o.settings.selfCheckAfter ?? DEFAULT_SELF_CHECK_AFTER;
  /** The passes an acceptance needs: `passes`, one more once the `self_check` impasse applied. */
  let required = passes;
  const checks: CounterexampleCheck[] = [];
  const verdicts: Verdict[] = [];
  let proof: string | undefined;
  let direction: InformalDirection = "proof";
  let facts: string[] = [];
  let streak = 0;
  let rounds = 0;
  let failed: string | undefined;
  let findings: string[] = [];
  /** After a `wrong` verdict: the first finding, which the next generation is told in one line. */
  let note: string | undefined;
  let mode: "generate" | "revise" = "generate";
  const end = (stop: InformalOutcome["stop"], detail?: string): InformalOutcome => ({
    ...(proof !== undefined ? { proof } : {}),
    ...(proof !== undefined && direction === "disproof" ? { direction } : {}),
    facts,
    accepted: stop === "accepted",
    passes: streak,
    required,
    rounds,
    verdicts,
    stop,
    ...(detail !== undefined ? { detail } : {}),
    ...(checks.length > 0 ? { checks } : {}),
  });
  /** Asks the gate for one call; undefined to go on, or the reason of a skip. */
  const gated = async (): Promise<string | undefined> => {
    if (o.ask === undefined) return undefined;
    const answer = await o.ask(o.estimateUsd);
    return answer.action === "skip" ? answer.reason : undefined;
  };
  const failure = (error: unknown): InformalOutcome | undefined => {
    if (o.interrupted?.(error) === true) throw error;
    if (o.signal.aborted) return end("stopped", "the problem ended");
    const message = error instanceof Error ? error.message : String(error);
    return end("failed", message.slice(0, 200));
  };

  while (rounds < maxRounds) {
    const skipped = await gated();
    if (skipped !== undefined) return end("gate", skipped);
    rounds += 1;
    try {
      const request =
        mode === "revise" && proof !== undefined
          ? { site: SITE_INFORMAL_REVISE, system: GENERATOR_SYSTEM, prompt: revisePrompt({ statement: o.statement, ...(o.doc !== undefined ? { doc: o.doc } : {}), proof, findings, ...(direction === "disproof" ? { direction: "disproof" as const } : {}) }) }
          : {
              site: SITE_INFORMAL_GENERATE,
              system: GENERATOR_SYSTEM,
              prompt: generatePrompt({
                statement: o.statement,
                ...(o.doc !== undefined ? { doc: o.doc } : {}),
                ...(o.firstCases !== undefined ? { firstCases: o.firstCases } : {}),
                ...(o.sketch !== undefined ? { sketch: o.sketch } : {}),
                // The rejected proof is not shown, only the first finding, in a line.
                ...(note !== undefined ? { failed: note } : {}),
              }),
            };
      const reply: string = (await o.llm.complete(request)).text;
      const written = splitProof(reply);
      if (written.proof === "") return end("failed", "the model wrote no proof");
      proof = written.proof;
      facts = written.facts;
      // A revision that says no direction keeps the one it revised; a generation that says none is a proof.
      direction = written.direction ?? (mode === "revise" && !DIRECTION_LINE.test(reply.replace(/\r\n?/g, "\n")) ? direction : "proof");
    } catch (error) {
      return failure(error) as InformalOutcome;
    }
    streak = 0;
    // The round's ask covers its text's first verification: a text written and never judged is the waste the gate is there to avoid (conj58-refute-4:
    // a disproof built on the person's sketch was written, then its verification skipped on the prior's draw, and nothing judged it again). Later
    // passes of the same text are asked of the gate.
    let judged = false;
    for (;;) {
      const skippedVerify = judged ? await gated() : undefined;
      if (skippedVerify !== undefined) return end("gate", skippedVerify);
      judged = true;
      let verdict: Verdict;
      let found: string[];
      try {
        const answer: { value: { verdict: Verdict; findings: string[] } } = await (o.llm.completeJson ?? (() => Promise.reject(new Error("the model client cannot answer in JSON"))))<{ verdict: Verdict; findings: string[] }>({
          site: SITE_INFORMAL_VERIFY,
          system: VERIFIER_SYSTEM,
          prompt: verifyPrompt({ statement: o.statement, ...(o.doc !== undefined ? { doc: o.doc } : {}), ...(o.firstCases !== undefined ? { firstCases: o.firstCases } : {}), proof, ...(direction === "disproof" ? { direction: "disproof" as const } : {}) }),
          schema: VERDICT_SCHEMA as never,
        });
        verdict = answer.value.verdict;
        found = answer.value.findings.map(String).filter((f) => f.trim() !== "");
        // A `correct` that names no step is no reason to accept: it is read as `fixable`.
        if (verdict === "correct" && found.length === 0) {
          verdict = "fixable";
          found = ["the verifier gave no reasons"];
        }
      } catch (error) {
        if (error instanceof JsonAnswerError && !o.signal.aborted) return end("failed", `the verifier's answer was not a verdict: ${error.message.slice(0, 160)}`);
        return failure(error) as InformalOutcome;
      }
      verdicts.push(verdict);
      if (verdict === "correct") {
        streak += 1;
        if (streak < required) continue;
        // The model checks itself (IS2): after `selfCheckAfter` wrong verdicts, the acceptance needs one more independent pass of the same text.
        const wrongs = verdicts.filter((v) => v === "wrong").length;
        if (required === passes && selfCheckAfter > 0 && wrongs >= selfCheckAfter) {
          const evidence = [
            `the informal step's verifier answered wrong ${wrongs} time(s) before passing a text ${streak} time(s) (verdicts: ${verdicts.join(", ")})`,
            "the acceptance needs one more independent verifier pass of the same text",
          ];
          const action = o.impasse?.({ kind: "self_check", evidence }) ?? impasseAction("self_check");
          if (action === "redraft") {
            required = passes + 1;
            o.log?.(`the informal step had ${wrongs} wrong verdict(s): an acceptance needs ${required} passes in a row`);
            continue;
          }
        }
        if (direction === "disproof") {
          let check: CounterexampleCheck;
          if (o.compute === undefined) check = { result: "no_tool", reason: "the host offers no compute tool: the verifier alone decided", proof };
          else {
            const skippedCheck = await gated();
            // The counterexample check is evidence the verifier alone can do without (as when the host has no compute tool): a gate that skips its call
            // does not annul a disproof the verifier has already passed. The check is recorded as `no_tool`, with the gate's reason.
            if (skippedCheck !== undefined) check = { result: "no_tool", reason: `the budget gate skipped the counterexample check: ${skippedCheck}`, proof };
            else {
              try {
                check = await checkCounterexample({ llm: o.llm, statement: o.statement, ...(o.doc !== undefined ? { doc: o.doc } : {}), proof, compute: o.compute, signal: o.signal });
              } catch (error) {
                return failure(error) as InformalOutcome;
              }
            }
          }
          checks.push(check);
          o.log?.(`the disproof's counterexample check: ${check.result} (${check.reason})`);
          if (check.result === "disagree") {
            // Refused as `wrong`: a fresh generation, told the disagreement in a line.
            verdicts.push("wrong");
            streak = 0;
            findings = [check.reason];
            mode = "generate";
            note = check.reason;
            break;
          }
        }
        return end("accepted");
      }
      streak = 0;
      findings = found;
      mode = verdict === "fixable" ? "revise" : "generate";
      // A `wrong` proof is not shown to the next generation: only the first finding, as a line.
      note = verdict === "wrong" ? (found[0] ?? "the verifier found the approach wrong") : undefined;
      break;
    }
  }
  return end("rounds", `${maxRounds} generate-or-revise call(s) were made and no proof had ${required} passes`);
}

const COUNTEREXAMPLE_SYSTEM =
  "You check a claimed counterexample by computation. You write a short program that builds the object and computes its quantities from the definitions of the statement, never from the claims you are checking.";

const COUNTEREXAMPLE_SCHEMA = {
  type: "object",
  properties: {
    computable: { type: "boolean" },
    reason: { type: "string" },
    program: { type: "string" },
    expected: {
      type: "array",
      items: { type: "object", properties: { quantity: { type: "string" }, value: { type: ["string", "number", "boolean"] } }, required: ["quantity", "value"] },
    },
  },
  required: ["computable", "reason", "program", "expected"],
} as const;

/** The text of the counterexample call (IS2): the statement and the disproof, and what the program must print. */
export function counterexamplePrompt(o: { statement: string; doc?: string; proof: string; tool: string }): string {
  const sage = o.tool === "compute.sage";
  return [
    "A disproof of the following theorem argues that it is false. Check its counterexample by computation.",
    `The statement, in Lean 4:\ntheorem target ${o.statement.trim()}`,
    o.doc !== undefined && o.doc.trim() !== "" ? `Its description in words:\n${o.doc.trim()}` : "",
    `The disproof:\n${o.proof.trim()}`,
    "If the counterexample is a concrete finite object whose quantities a short program computes in seconds (numbers, a graph, a matrix, a finite set), " +
      `answer computable true and write a program for ${o.tool}: ${sage ? "SageMath, in Python syntax, with no `import` (Sage refuses them; its own functions, such as `graphs` and `Graph`, are there). Sage's preparser turns an integer literal into a Rational, so a bit mask written `1 << v` fails on `&`: write `int(1) << v` or use sets of neighbours" : "Python 3, which may import the standard library, sympy and networkx"}. ` +
      `It runs in a sandbox: no network, no files, no input, at most ${COUNTEREXAMPLE_TIMEOUT_SEC} seconds. ` +
      "It builds the counterexample as the disproof gives it and computes, from the definitions in the Lean statement and not from the disproof's own claims, " +
      "each quantity the disproof states for it, with each hypothesis as true or false and the statement's conclusion as true or false. " +
      "Its last printed line is the dictionary from each quantity's name to its computed value, each value as a string: `print({'name': str(value), ...})`. " +
      'In "expected" list the same quantities, under the same names, each with the value the disproof\'s text states for it (a hypothesis it says holds is true, the conclusion it says fails is false). ' +
      'Otherwise (an argument with no concrete object, an infinite object, or one too large to compute in that time) answer computable false, an empty program and an empty "expected", and say why in "reason".',
  ].filter((t) => t !== "").join("\n\n");
}

/** A value as the comparison reads it: trimmed, unquoted, booleans in lower case, no spaces. */
const valueText = (value: unknown): string => {
  const text = typeof value === "string" ? value : value === null ? "null" : typeof value === "object" ? JSON.stringify(value) : String(value);
  const plain = text.trim().replace(/^(["'])([\s\S]*)\1$/, "$2").replace(/\s+/g, "");
  return /^(true|false)$/i.test(plain) ? plain.toLowerCase() : plain;
};

/** Whether two values are the same: integers and fractions exactly, decimals to a relative 1e-9, anything else as text. */
export function sameValue(a: string, b: string): boolean {
  const x = valueText(a);
  const y = valueText(b);
  if (x === y) return true;
  const fraction = (t: string): [bigint, bigint] | undefined => {
    const m = /^(-?\d+)(?:\/(\d+))?$/.exec(t);
    return m === null || m[2] === "0" ? undefined : [BigInt(m[1] as string), BigInt(m[2] ?? "1")];
  };
  const p = fraction(x);
  const q = fraction(y);
  if (p !== undefined && q !== undefined) return p[0] * q[1] === q[0] * p[1];
  const number = /^-?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;
  if (number.test(x) && number.test(y)) {
    const u = Number(x);
    const v = Number(y);
    return Number.isFinite(u) && Number.isFinite(v) && Math.abs(u - v) <= 1e-9 * Math.max(1, Math.abs(u), Math.abs(v));
  }
  return false;
}

/** The JSON object of a program's last printed line (or of its last expression), by quantity; undefined when there is none. */
function printedValues(output: { stdout?: string; result?: string | null }): Record<string, string> | undefined {
  for (const raw of [output.stdout, output.result]) {
    if (typeof raw !== "string") continue;
    const lines = raw.trim().replace(/^'([\s\S]*)'$/, "$1").split("\n").map((l) => l.trim()).filter((l) => l.startsWith("{"));
    for (const line of lines.reverse()) {
      // JSON, or the dictionary as Python prints it (single quotes, True, False, None).
      const python = line.replace(/'/g, '"').replace(/\bTrue\b/g, "true").replace(/\bFalse\b/g, "false").replace(/\bNone\b/g, "null");
      for (const text of [line, python]) {
        try {
          const parsed = JSON.parse(text) as unknown;
          if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) continue;
          return Object.fromEntries(Object.entries(parsed).map(([k, v]) => [k, valueText(v)]));
        } catch {
          continue;
        }
      }
    }
  }
  return undefined;
}

/**
 * Checks a disproof's counterexample by computation (plan change IS2, documentation/informal.md): one structured call at the site
 * `informal.counterexample` asks for a program that computes, from the statement's definitions, the quantities the disproof states, and for the values
 * the text states; the program runs once on the compute capability, in its sandbox, for `COUNTEREXAMPLE_TIMEOUT_SEC` at most. The result is evidence:
 * it never changes a claim's status. A model call that fails rejects (the loop ends as for any call); an answer that is not one, a program that fails
 * or times out, and values the program did not print give `failed`, and the verifier alone decides.
 */
export async function checkCounterexample(o: { llm: Llm; statement: string; doc?: string; proof: string; compute: ComputeTool; signal: AbortSignal }): Promise<CounterexampleCheck> {
  // The capability that answers now: the program is written for it, and sent to no other.
  const tool = o.compute.capability;
  const base = { tool, proof: o.proof };
  let answer: { computable: boolean; reason: string; program: string; expected: Array<{ quantity: string; value: unknown }> };
  try {
    answer = (
      await (o.llm.completeJson ?? (() => Promise.reject(new Error("the model client cannot answer in JSON"))))<typeof answer>({
        site: SITE_INFORMAL_COUNTEREXAMPLE,
        system: COUNTEREXAMPLE_SYSTEM,
        prompt: counterexamplePrompt({ statement: o.statement, ...(o.doc !== undefined ? { doc: o.doc } : {}), proof: o.proof, tool }),
        schema: COUNTEREXAMPLE_SCHEMA as never,
      })
    ).value;
  } catch (error) {
    if (error instanceof JsonAnswerError && !o.signal.aborted) return { ...base, result: "failed", reason: `the answer was not a program: ${error.message.slice(0, 160)}` };
    throw error;
  }
  const expected = answer.expected.map((e) => ({ quantity: oneLine(String(e.quantity)), value: valueText(e.value) })).filter((e) => e.quantity !== "");
  const program = answer.program.trim();
  const reason = oneLine(String(answer.reason)).slice(0, 300);
  if (answer.computable !== true || program === "" || expected.length === 0) return { ...base, result: "not_computable", reason: reason === "" ? "the model found the counterexample not computable" : reason };
  const asked = { ...base, program, expected };
  if (program.length > COUNTEREXAMPLE_PROGRAM_CHARS) return { ...asked, result: "failed", reason: `the program has ${program.length} characters, over ${COUNTEREXAMPLE_PROGRAM_CHARS}` };
  let output: { stdout?: string; result?: string | null };
  try {
    output = await o.compute.run({ [tool]: program }, { timeoutSec: COUNTEREXAMPLE_TIMEOUT_SEC, signal: o.signal });
  } catch (error) {
    if (o.signal.aborted) throw error;
    return { ...asked, result: "failed", reason: `the program failed: ${oneLine(error instanceof Error ? error.message : String(error)).slice(0, 200)}` };
  } finally {
    await o.compute.release?.().catch(() => undefined);
  }
  const computed = printedValues(output);
  if (computed === undefined) return { ...asked, result: "failed", reason: "the program printed no JSON object of values" };
  const missing = expected.filter((e) => computed[e.quantity] === undefined).map((e) => e.quantity);
  if (missing.length > 0) return { ...asked, computed, result: "failed", reason: `the program did not compute ${missing.join(", ")}` };
  const differ = expected.filter((e) => !sameValue(e.value, computed[e.quantity] as string));
  if (differ.length > 0) {
    return {
      ...asked,
      computed,
      result: "disagree",
      reason: `the counterexample's computed values disagree with the text: ${differ.map((e) => `${e.quantity}: the text says ${e.value}, the program computed ${computed[e.quantity]}`).join("; ")}`.slice(0, 600),
    };
  }
  return { ...asked, computed, result: "agree", reason: `the program computed the values the text states: ${expected.map((e) => `${e.quantity} = ${e.value}`).join(", ")}`.slice(0, 600) };
}


/**
 * Looks the named facts up with `lean.search` (at most `MAX_FACTS` queries, no model call): the names found, in order, each once. A fact that is a
 * short description, not a declaration name, is not queried: a name search for a sentence finds nothing, and that miss would be read as a missing
 * Mathlib lemma (`factNames`).
 */
export async function lookupFacts(facts: readonly string[], search: (query: string) => Promise<string[] | undefined>): Promise<string[]> {
  const names: string[] = [];
  for (const fact of factNames(facts).slice(0, MAX_FACTS)) {
    const found = (await search(fact)) ?? [];
    for (const name of found.slice(0, HITS_PER_FACT)) if (!names.includes(name)) names.push(name);
  }
  return names;
}

/**
 * Journals the loop's result as an `informal_proof` node of the claim, a hint: no status changes. The proof text is a blob. `hits` are the names the
 * search found for the facts of an accepted proof. `required` is the outcome's: the passes the acceptance needed, one more than the setting's once the
 * `self_check` impasse applied. Each counterexample check of the loop follows as a `counterexample_check` node of the claim (IS2): evidence, whose
 * `trust` is `computed` when the computed values agree with the text, and never a status.
 */
export function recordInformalProof(
  journal: Journal,
  blobs: BlobStore,
  o: { claimId: string; problemId: string; outcome: InformalOutcome; models: { planner: string; verifier: string }; hits: string[] },
): string {
  const nodeId = newId("nod");
  const data: InformalProofData = {
    problemId: o.problemId,
    accepted: o.outcome.accepted,
    passes: o.outcome.passes,
    required: o.outcome.required,
    rounds: o.outcome.rounds,
    verdicts: [...o.outcome.verdicts],
    models: o.models,
    stop: o.outcome.stop,
    ...(o.outcome.proof !== undefined ? { proofHash: blobs.put(o.outcome.proof) } : {}),
    facts: o.outcome.facts,
    hits: o.hits,
    verifierPrompt: VERIFIER_PROMPT_VERSION,
    generatorPrompt: GENERATOR_PROMPT_VERSION,
    ...(o.outcome.direction === "disproof" ? { direction: "disproof" } : {}),
  };
  journal.emit("node.recorded", { nodeId, kind: INFORMAL_PROOF_KIND, claimId: o.claimId, data: data as unknown as Json }, "orchestrator");
  for (const check of o.outcome.checks ?? []) {
    const record = {
      problemId: o.problemId,
      informalNodeId: nodeId,
      result: check.result,
      reason: check.reason,
      proofHash: blobs.put(check.proof),
      ...(check.result === "agree" ? { trust: "computed" } : {}),
      ...(check.tool !== undefined ? { tool: check.tool } : {}),
      ...(check.program !== undefined ? { programHash: blobs.put(check.program) } : {}),
      ...(check.expected !== undefined ? { expected: check.expected } : {}),
      ...(check.computed !== undefined ? { computed: check.computed } : {}),
    };
    journal.emit("node.recorded", { nodeId: newId("nod"), kind: COUNTEREXAMPLE_CHECK_KIND, claimId: o.claimId, data: record as unknown as Json }, "orchestrator");
  }
  return nodeId;
}

/** The informal loops of a problem the budget gate may end (`stop: "gate"`, not accepted) and still leave the loop to run again at a later start. */
export const INFORMAL_GATE_RETRIES = 3;

/**
 * Whether the problem's claim already has its informal result: a problem that has it does not run the loop again; one cut mid-way (no node) runs it
 * again. A loop the budget gate ended without an acceptance is no result: the gate said "not now", not "wrong", so the next start of the problem (a
 * campaign's next turn, a resume) runs it again, up to `INFORMAL_GATE_RETRIES` such ends, after which the last one stands.
 */
export function hasInformalProof(p: Projection, claimId: string, problemId: string): boolean {
  const own = p.nodes(INFORMAL_PROOF_KIND, claimId).filter((node) => (node.data as { problemId?: unknown }).problemId === problemId);
  const gated = (node: (typeof own)[number]): boolean => {
    const d = node.data as { stop?: unknown; accepted?: unknown };
    return d.stop === "gate" && d.accepted !== true;
  };
  const last = own.at(-1);
  if (last === undefined) return false;
  return !gated(last) || own.filter(gated).length >= INFORMAL_GATE_RETRIES;
}

/**
 * The detector of a false target (plan changes IS1 and IS0, documentation/informal.md, "A disproof"): after an accepted informal disproof it makes the
 * claim's twin once, M2's (`createTwin`: the negation as a claim of its own, linked by a `negation_of` edge whose link lemma Lean checks), recorded as
 * M2 records it (`twin_work`), so that M2, when the run has it, takes it up, a resumed run finds it and nothing makes it twice; a twin it finds with
 * its edge unchecked has the edge checked again (`recheckTwin`, a few times in a run at most). It returns the impasse
 * to report when the target is false, an accepted disproof whose twin Lean linked (`disproofTwin`), and undefined otherwise: a problem without an
 * accepted disproof is left alone. It only reports: the policy table gives the action, and the run takes it. No status changes here: a proof of the
 * negation refutes the claim only through `validate`, the certifier and the propagation rule `negation_of/proved`.
 */
export async function detectFalseTarget(o: EdgeCheckOptions & { claimId: string; problemId: string }): Promise<ImpasseReport | undefined> {
  const nodes = (kind: string) => o.memory.nodes(kind, { claimId: o.claimId });
  if (!informalDisproof(nodes, o.problemId)) return undefined;
  const known = twinWorkOf(nodes, o.problemId);
  if (known === undefined) {
    const twin = await createTwin(o, o.claimId);
    recordTwinWork(o.memory, o.problemId, twin);
    o.log?.(`the informal step found the statement likely false: its negation is claim ${twin.negationId}, whose negation_of edge is ${twin.checked ? "lean_checked" : "not checked"}`);
  } else if (!known.data.checked) {
    // Read again with its edge unchecked (a Lean server error, say): checked again, a few times in the run at most.
    await recheckTwin(o, known);
  }
  const twin = disproofTwin(nodes, o.problemId);
  if (twin === undefined) return undefined;
  return {
    problemId: o.problemId,
    claimId: o.claimId,
    kind: "false_target",
    evidence: [`the informal step accepted a disproof of claim ${o.claimId} (not checked by Lean)`, `its negation is claim ${twin.negationId}, whose negation_of edge ${twin.edgeId} Lean checked`],
  };
}

/**
 * The section of the outer prover's first briefing: the accepted informal proof, marked as not checked by Lean. Empty when none was accepted. Once the
 * run redirected the problem's work to the negation (`redirectedTwin`: a `false_target` impasse with the action `redirect`), the prover's file states
 * the negation, and the section says so.
 */
export function informalBriefing(p: Projection, blobs: BlobStore, claimId: string, problemId?: string): Array<{ title: string; text: string }> {
  const section = informalSection(informalProofOfNodes(p.nodes(INFORMAL_PROOF_KIND, claimId), (hash) => blobs.get(hash)));
  if (section === undefined) return [];
  const twin = problemId === undefined ? undefined : redirectedTwin((kind) => p.nodes(kind, claimId), p.impasses(problemId).map((row) => row.data), problemId);
  const negation = twin === undefined ? undefined : p.claim(twin.negationId)?.statement;
  if (twin === undefined || negation === undefined) return [section];
  return [
    {
      title: section.title,
      text:
        `${section.text}\n` +
        "The informal step found the original statement likely false, and the harness turned the work to its negation: the theorem of your file is " +
        `the negation of the original statement, the claim ${twin.negationId}:\n${negation.trim()}\n` +
        "Lean checked that it is the negation. Prove it: a Lean proof of it, once the certifier replays it, refutes the original statement. If you find " +
        "the disproof wrong (check its computations), say so in your notes.",
    },
  ];
}
