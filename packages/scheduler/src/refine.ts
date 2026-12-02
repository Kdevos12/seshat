import { quotedSketch } from "@seshat/memory";
import { BLUEPRINT_FORMAT, MAX_HOLE_DEPTH } from "./holes.ts";

/**
 * The planner of a refinement round (plan change CA12, PA11): one model call in a fresh context that rewrites a blueprint from what happened to
 * it. The prompt is a constant of the scheduler with a version, like the other prompts; the version is in the prompt's first line, so a
 * recorded call says which text it was made with.
 */
export const PLANNER_VERSION = "planner-1";

/** The site of the planner's model call (`model_call.finished` of `line:M12`, charged to the problem's ledger). */
export const SITE_PLANNER = "scheduler.planner";

/**
 * What a round costs the gate, as a part of a session's price: a task of one call is priced like a task of one session bounded to one model
 * response, which the gate scales by the response over the usual twelve of a session (`BudgetGate.taskUsd`).
 */
export const PLANNER_CALL_SHARE = 1 / 12;

/** One line of the prompt: a hole of the blueprint and what happened to it. */
export interface PlannerHole {
  name: string;
  /** The first characters of the id of its statement (M1); absent for a hole of a blueprint that was never registered. */
  statementId?: string;
  /** `computed` (Lean accepted a proof), `open`, or another status of the claim; `not registered` for a hole of a blueprint that was refused. */
  status: string;
  /** The verdict of the hole's last session (`proved`, `statement_wrong`, `too_hard`), when it had one. */
  verdict?: string;
  /** Its depth in the refinements. */
  depth: number;
  /** The first line of the last error or argument of its sessions. */
  detail?: string;
}

/** Everything the planner is told, and nothing else. */
export interface PlannerInput {
  /** This round's number, from 1, and the most rounds a problem may have. */
  round: number;
  max: number;
  /** The target theorem's statement in signature form. */
  target: string;
  /** The blueprint being revised, as the regions it was submitted in. */
  aux: string;
  proof: string;
  holes: readonly PlannerHole[];
  /** A blueprint Lean checked that is not healthy (case a): what the reading said, and Lean's first errors. */
  refused?: { problem?: string; errors: readonly string[] };
  /** A person's sketch of the proof (`harness solve --sketch`): shown as unverified data, after the blueprint's holes. Absent: the prompt is what it always was. */
  sketch?: { by: string; text: string };
  /** An informal proof that the verifier accepted (`RunConfig.informalFirst`): shown as a hint, with its title saying that Lean has not checked it. Absent: the prompt is what it always was. */
  informal?: { title: string; text: string };
}

/** The most Lean errors the prompt shows, and the most characters of each. */
export const PLANNER_ERRORS = 5;
export const PLANNER_ERROR_CHARS = 300;

const firstLine = (text: string, n: number): string => {
  const line = (text.split("\n").find((l) => l.trim() !== "") ?? "").replace(/\s+/g, " ").trim();
  return line.length > n ? `${line.slice(0, n - 1)}…` : line;
};

const clipText = (text: string, n: number): string => {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

const holeLine = (hole: PlannerHole): string =>
  `- ${hole.name}${hole.statementId !== undefined ? ` [${hole.statementId}]` : ""}: ${hole.status}${hole.verdict !== undefined ? `, verdict ${hole.verdict}` : ""}, depth ${hole.depth}${hole.detail !== undefined && hole.detail !== "" ? `, last: ${firstLine(hole.detail, 160)}` : ""}`;

const INSTRUCTIONS = [
  "Write a revised blueprint, in the same two regions (AUX and PROOF):",
  "- Keep what is proved: a hole that is `computed` stays, with its statement as it is, so that its proof is kept.",
  "- Split a hole that is too hard into smaller holes, each a step toward it.",
  "- Repair a hole that is wrong (state what is true), or drop it and rewire the holes that used it.",
  "- Rewire `-- uses:` lines so that every hole reaches the main proof.",
  `- A new hole that replaces an old one says so with \`-- refines: aux_old\` on the line above it (next to its \`-- uses:\` line, if it has one). A hole has the depth of the hole it refines plus one, and a hole deeper than ${MAX_HOLE_DEPTH} is refused.`,
  "The result must be a file Lean accepts with only its holes open.",
].join("\n");

/** The prompt of a round: the target, the blueprint, one line per hole, why a refused blueprint is refused, the format and the task. */
export function plannerPrompt(input: PlannerInput): string {
  return [
    `Planner prompt ${PLANNER_VERSION}. You plan the proof of one theorem in Lean 4 (round ${input.round} of at most ${input.max}). A blueprint is a proof of the theorem from named holes; the holes are worked on as separate lemmas. You have no earlier conversation: everything you need is below.`,
    `The theorem to prove:\ntheorem target ${input.target.trim()}`,
    `The current blueprint.\nAUX region:\n${input.aux.trim() === "" ? "(empty)" : input.aux.trim()}\n\nPROOF region:\n${input.proof.trim()}`,
    input.holes.length > 0 ? `The holes, one line each (name, statement id, status, verdict, depth, the first line of the last error or argument):\n${input.holes.map(holeLine).join("\n")}` : "",
    input.refused !== undefined
      ? [
          `This blueprint was not accepted${input.refused.problem !== undefined ? `: ${input.refused.problem}` : ""}.`,
          input.refused.errors.length > 0 ? `Lean's first errors:\n${input.refused.errors.slice(0, PLANNER_ERRORS).map((e) => `- ${clipText(e, PLANNER_ERROR_CHARS)}`).join("\n")}` : "",
        ].filter((t) => t !== "").join("\n")
      : "",
    input.sketch !== undefined
      ? `A sketch from ${input.sketch.by}, who gave it for this theorem. It is informal and unchecked: it may be wrong or incomplete. Use it as a hint for the shape of the blueprint; Lean decides what is true.\n${quotedSketch(input.sketch.text)}`
      : "",
    input.informal !== undefined ? `${input.informal.title}. Use it as a hint for the shape of the blueprint; Lean decides what is true.\n${input.informal.text}` : "",
    `The format of a blueprint:\n${BLUEPRINT_FORMAT}`,
    INSTRUCTIONS,
    'Answer with JSON: {"aux": the AUX region, "proof": the PROOF region (the tactic proof without the leading "by")}.',
  ].filter((t) => t !== "").join("\n\n");
}

/** The version of the draft's prompt (LP2, DP1), in its first line like the planner's. */
export const DRAFT_VERSION = "draft-1";

/** The version of the draft's prompt that allows a DEFS region (VL5a, M12's `localDefs`). */
export const DRAFT_DEFS_VERSION = "draft-2";

/** What the draft from the informal proof is told, and nothing else. */
export interface DraftInput {
  /** The target theorem's statement in signature form. */
  target: string;
  /** The accepted informal proof, as `informalSection` shows it: a title that says Lean has not checked it, and the proof quoted as data. */
  informal: { title: string; text: string };
  /** With several drafts (`longProof.drafts`): this one's number, from 1, and how many are asked. It makes each call a new one. */
  draft?: { k: number; of: number };
  /** The draft may declare definitions in a DEFS region before its steps (VL5a, M12's `localDefs`): the prompt says how, and the answer has `defs`. Absent: the prompt is what it always was. */
  defs?: boolean;
  /**
   * Why the draft before this one was refused, when it is made once more because one of its steps stated the theorem again (plan change IS3). Absent: the
   * prompt is what it always was.
   */
  refused?: string;
}

/** The shape of a `have` sketch, as the draft is told it. */
export const HAVE_SKETCH_FORMAT = [
  "- The proof is the PROOF region: a tactic proof (without the leading `by`) made of `have` steps, one per step of the informal proof, in its order:",
  "    -- step 1: <the informal step, in one line>",
  "    have h_1 : <the statement of the step> := by sorry",
  "- Give every step a complete Lean statement. A step may use the theorem's variables and the earlier steps h_1, ..., h_{k-1}; do not prove a step, its proof is `sorry`.",
  "- Name the steps h_1, h_2, ... Write no `aux_` lemma, no `-- uses:` line and no AUX region: each step becomes a lemma by itself, with the earlier steps as hypotheses.",
  "- End with a complete closing tactic that proves the theorem from the steps, with no `sorry` of its own.",
  "- Write big operators as `∑ i ∈ s, f i` (not `in`).",
].join("\n");

/** The DEFS region, as the draft is told it (VL5a): what the validator's screen of the region (`defsProblems`) lets through, said before it is enforced. */
export const DEFS_FORMAT = [
  "- If the steps need a notion that Mathlib does not have, declare it in the DEFS region, before the steps: `def` and `abbrev` with names starting `aux_` (`def aux_f (n : ℕ) : ℕ := ...`), each complete (never `sorry`), and lemmas about them (`@[simp] lemma aux_f_zero : aux_f 0 = 1 := by simp [aux_f]`), each proved or left to `sorry`; a lemma left to `sorry` is a hole, proved later like a step.",
  "- The DEFS region holds nothing else: no `axiom`, `opaque`, `instance`, `class`, `structure`, `notation`, `macro`, `syntax`, `set_option` of its own, `native_decide`, string, or attribute other than `simp`, `reducible` and `irreducible`. The theorem's statement stays as it is and does not name a definition of the region.",
  "- Leave the DEFS region empty when the proof needs no definition.",
].join("\n");

/**
 * The prompt of the draft (plan changes LP2, DP1): one model call in a fresh context that writes the theorem's proof as `have` steps from an accepted informal
 * proof, each step preceded by the informal step as a comment. The proof is shown as unchecked data; the harness checks the sketch with Lean, lifts the steps into
 * holes (`liftHaves`) and checks again, and a hole stays `open` until Lean proves it.
 */
export function draftPrompt(input: DraftInput): string {
  const defs = input.defs === true;
  // With a DEFS region the steps are still lifted by themselves: the one line on the AUX region says where the definitions go instead.
  const format = defs ? HAVE_SKETCH_FORMAT.replace("Write no `aux_` lemma, no `-- uses:` line and no AUX region:", "Write no `aux_` lemma for a step, no `-- uses:` line and no AUX region (definitions go in the DEFS region):") : HAVE_SKETCH_FORMAT;
  return [
    `Draft prompt ${defs ? DRAFT_DEFS_VERSION : DRAFT_VERSION}${input.draft !== undefined && input.draft.of > 1 ? ` (draft ${input.draft.k} of ${input.draft.of}, written independently of the others)` : ""}. You write the skeleton of a proof of one theorem in Lean 4 from an informal proof: its steps stated, each one still to be proved. You have no earlier conversation: everything you need is below.`,
    `The theorem to prove:\ntheorem target ${input.target.trim()}`,
    `${input.informal.title}. Lean decides what is true; if a step is wrong, state in its \`have\` what you believe is true instead.\n${input.informal.text}`,
    ...(input.refused !== undefined ? [`An earlier draft of this theorem was refused: ${input.refused}. A step that states the theorem again proves nothing toward it: write steps that are each smaller than the theorem.`] : []),
    `The format of the skeleton:\n${format}`,
    ...(defs ? [`The DEFS region:\n${DEFS_FORMAT}`, 'Answer with JSON: {"defs": the DEFS region (empty when there is none), "proof": the PROOF region}.'] : ['Answer with JSON: {"proof": the PROOF region}.']),
  ].join("\n\n");
}

/**
 * What a hole's local redraft (DP7) is shown in place of the informal proof: the step of the larger plan that the hole formalizes (`-- step k:` above its lemma),
 * quoted as data and said to be unchecked, or that the plan has none. The hole's sessions did not prove it whole, so the draft writes it as smaller steps.
 */
export function holeStepSection(step: string | undefined): { title: string; text: string } {
  return {
    title: "The step of a larger proof that this theorem is, as the plan's author wrote it, checked by no one and not by Lean",
    text:
      "Sessions with Lean did not prove the theorem whole: write its proof as smaller steps. The note is a hint, not a proof; it may be wrong or incomplete.\n" +
      (step === undefined ? "> (the plan has no note for this step: draft the steps from the statement)" : quotedSketch(step)),
  };
}
