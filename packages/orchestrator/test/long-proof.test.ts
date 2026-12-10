import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { HarnessEvent } from "@seshat/core";
import type { Line, ProblemContext } from "@seshat/lines";
import { createM12Line } from "@seshat/scheduler";
import { BP_AUX, BP_PROOF, HARD_AUX } from "./blueprint-helpers.ts";
import { liftAnswer } from "./lift-helpers.ts";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { call, check, DemoLean, demoRun, ofType, say } from "./m0-helpers.ts";
import { readRecordedRun } from "../src/resume.ts";
import { sessionPromptOf } from "./resume-helpers.ts";

/** Long proofs (LP2, DP1, DP3): the faux provider and a simulated Lean that prints what `extract_goal` prints. */
type Context = Parameters<typeof sessionPromptOf>[0];
const PROOF = "Proof. Step 1: zero is a right identity. Step 2: one is a right identity. Step 3: zero is a left identity. Step 4: commute.\n\nMathlib facts:\n- Nat.add_zero";
const verdict = say(JSON.stringify({ verdict: "correct", findings: ["ok"] }));
const informal = [say(PROOF), verdict, verdict, verdict];
const draftOf = (proof: string) => say(JSON.stringify({ proof }));
const answer = (aux: string, proof: string) => say(JSON.stringify({ aux, proof }));

/** Four steps; the simulated Lean closes the second by a tactic. */
const FOUR = `-- step 1: zero is a right identity
have h_1 : 1 * n = n := by sorry
-- step 2: one is a right identity
have h_2 : n * 1 = n := by sorry
-- step 3: zero is a left identity
have h_3 : 0 + n = n := by sorry
-- step 4: commute
have h_4 : n + 0 = 0 + n := by sorry
exact main_ok`;

/** The nodes of a kind as they stand at the end of the run: what was recorded, with the merge patches applied after. */
const nodes = (events: readonly HarnessEvent[], kind: string) =>
  ofType(events, "node.recorded").filter((e) => e.data.kind === kind).map((e) => {
    const patches = ofType(events, "node.updated").filter((u) => u.data.nodeId === e.data.nodeId).map((u) => u.data.patch as Record<string, unknown>);
    return { nodeId: e.data.nodeId, ...(e.data.data as Record<string, unknown>), ...Object.assign({}, ...patches) } as Record<string, unknown> & { nodeId: string };
  });
const planned = (events: readonly HarnessEvent[]) => ofType(events, "model_call.finished").filter((m) => m.data.site === "scheduler.planner");

async function run(responses: unknown[], config: Record<string, unknown> = {}, options: Record<string, unknown> = {}) {
  return await demoRun({
    lines: { M12: createM12Line() },
    config: {
      lines: ["M12"], provers: 1, sessions: 1, informalFirst: {}, triage: true, longProof: {}, ...config,
      lineOptions: { M12: { blueprints: true, refine: true, holeSessions: 1, rounds: 1, ageRatio: 1, weightRatio: 0, maxInnerTasks: 0, ...options } },
    },
    lean: new DemoLean(liftAnswer),
    responses: responses as never,
  });
}

describe("the draft from the informal proof, lifted by Lean (LP2, DP1)", () => {
  it("a 4-step draft whose battery closes one step is a healthy blueprint of 3 holes, registered before the first outer session", { timeout: 60000 }, async () => {
    const prompts: string[] = [];
    const { events, faux } = await run([...informal, ((c: Context) => { prompts.push(sessionPromptOf(c)); return draftOf(FOUR); }) as never, check("exact bad"), say("Notes.")]);
    assert.equal(faux.getPendingResponseCount(), 0);
    const [draft, ...more] = nodes(events, "m12_sketch");
    assert.equal(more.length, 0);
    assert.equal(draft?.healthy, true);
    assert.equal(draft?.planner, true);
    assert.equal(draft?.fromInformal, true);
    assert.equal(draft?.lifted, true);
    assert.equal(draft?.round, undefined, "the draft is not a refinement round");
    assert.deepEqual(draft?.names, ["aux_h_1", "aux_h_3", "aux_h_4"]);
    assert.equal(draft?.registered, true);
    assert.equal((draft?.holes as string[]).length, 3);
    // The battery closed one of the four steps with no model call, and the other three became holes.
    const [battery] = nodes(events, "sorry_battery");
    assert.deepEqual([battery?.tried, battery?.closed], [4, 1]);
    // The link lemma of the decomposition is checked by Lean, as for any blueprint; the steps carry their context in their statements, so no hole uses another.
    assert.deepEqual(draft?.uses, [[], [], []]);
    assert.equal(ofType(events, "edge.added").filter((e) => e.data.kind === "decomposes_into").length, 1);
    assert.equal(planned(events).length, 1);
    // `longProof` sets M12's `localDefs`: the draft may declare definitions (VL5a).
    assert.match(prompts[0] ?? "", /Draft prompt draft-2\. /);
    assert.match(prompts[0] ?? "", /-- step 1: <the informal step, in one line>/);
    assert.match(prompts[0] ?? "", /> Proof\. Step 1/);
    // The informal proof sets no status: only Lean's checks do, and none made the target proved.
    assert.equal(ofType(events, "claim.status_changed").some((e) => e.data.to === "proved"), false);
    // The statements the holes carry are what extract_goal printed: the theorem's binders, then the earlier steps (the closed one included).
    const statements = ofType(events, "claim.created").filter((e) => e.actor === "line:M12" && (e.data.gloss ?? "").startsWith("aux_h_")).map((e) => String(e.data.statement ?? ""));
    assert.equal(statements.length, 3);
    assert.ok(statements.some((t) => t.includes("(h_1 : 1 * n = n) (h_2 : n * 1 = n)") && t.endsWith(": 0 + n = n")), statements.join(" | "));
  });

  it("lifts a have inside a cases branch and one whose type mentions an intro'd variable", { timeout: 60000 }, async () => {
    const proof = `intro k
-- step 1: zero on the right
have h_1 : k + 0 = k := by sorry
induction n with
| zero =>
  -- step 2: zero plus zero
  have h_2 : 0 + 0 = 0 := by sorry
  exact main_ok
| succ m ih => exact main_ok`;
    const { events, faux } = await run([...informal, draftOf(proof), check("exact bad"), say("Notes.")]);
    assert.equal(faux.getPendingResponseCount(), 0);
    const [draft] = nodes(events, "m12_sketch");
    assert.equal(draft?.healthy, true, String(draft?.problem ?? draft?.errors));
    assert.deepEqual(draft?.names, ["aux_h_1", "aux_h_2"]);
  });

  it("reads a draft written with a leading `by` as its tactics (run6, 2003 B3)", { timeout: 60000 }, async () => {
    const { events, faux } = await run([...informal, draftOf(`by\n${FOUR.split("\n").map((l) => `  ${l}`).join("\n")}`), check("exact bad"), say("Notes.")]);
    assert.equal(faux.getPendingResponseCount(), 0);
    const [draft] = nodes(events, "m12_sketch");
    assert.equal(draft?.healthy, true, String(draft?.problem ?? draft?.errors));
    assert.deepEqual(draft?.names, ["aux_h_1", "aux_h_3", "aux_h_4"]);
  });

  it("sends a draft whose extracted statement does not compile to the first refinement round", { timeout: 60000 }, async () => {
    // `intro _` names nothing: the statement extract_goal prints has `x✝`, which Lean cannot read back.
    const proof = "intro _\n-- step 1: zero on the right\nhave h_1 : n + 0 = 0 + n := by sorry\nexact main_ok";
    const { events, faux } = await run([...informal, draftOf(proof), answer(BP_AUX, BP_PROOF), check("exact bad"), say("Notes.")]);
    assert.equal(faux.getPendingResponseCount(), 0);
    const [draft, round1] = nodes(events, "m12_sketch");
    assert.equal(draft?.fromInformal, true);
    assert.equal(draft?.healthy, false);
    assert.match(String((draft?.errors as string[] | undefined)?.[0]), /unexpected token/);
    assert.equal(round1?.round, 1);
    assert.equal(round1?.fromInformal, undefined);
    assert.equal(round1?.refinedFrom, draft?.nodeId);
    assert.equal(round1?.healthy, true);
  });

  it("drafts once more a draft whose first step is the theorem itself, and sends a second such draft to the first refinement round (run 7, VL1; IS3)", { timeout: 60000 }, async () => {
    const proof = "-- step 1: the theorem\nhave h_1 :  n + 0  = n := by sorry\nexact h_1";
    const prompts: string[] = [];
    const asked = (text: string) => ((c: Context) => { prompts.push(sessionPromptOf(c)); return draftOf(text); }) as never;
    const { events, faux } = await run([...informal, asked(proof), asked(proof), answer(BP_AUX, BP_PROOF), check("exact bad"), say("Notes.")]);
    assert.equal(faux.getPendingResponseCount(), 0);
    const [draft, again, round1, ...more] = nodes(events, "m12_sketch");
    assert.equal(more.length, 0);
    assert.deepEqual([draft?.healthy, draft?.failureClass, draft?.again], [false, "restates_target", undefined]);
    assert.match(String(draft?.problem), /leaves the theorem itself as its step h_1/);
    assert.deepEqual(draft?.illPosed, [{ name: "h_1", reason: "it states the target again" }]);
    // The ill-posed result is drafted once more, told why; the second one is final, and the refinement round revises it as before.
    assert.deepEqual([again?.healthy, again?.again, again?.attemptId], [false, true, "planner_draft_again"]);
    assert.doesNotMatch(prompts[0] ?? "", /An earlier draft of this theorem was refused/);
    assert.match(prompts[1] ?? "", /An earlier draft of this theorem was refused: the draft leaves the theorem itself as its step h_1/);
    assert.equal(round1?.round, 1);
    assert.equal(round1?.refinedFrom, again?.nodeId);
    // One impasse on the target, journaled once; it sets no status.
    const target = ofType(events, "problem.registered")[0]?.data.claimId;
    const impasses = ofType(events, "impasse.detected").filter((e) => e.data.kind === "ill_posed_hole");
    assert.deepEqual(impasses.map((e) => [e.data.claimId, e.data.action]), [[target, "redraft"]]);
    assert.match(impasses[0]?.data.evidence.join("; ") ?? "", /h_1: it states the target again; a hole of planner_draft; the draft is refused: it is drafted once more/);
    assert.equal(ofType(events, "claim.status_changed").some((e) => e.data.claimId === target), false);
  });

  it("registers the draft made once more when it is a blueprint: the ill-posed first draft never had a session (IS3)", { timeout: 60000 }, async () => {
    const proof = "-- step 1: the theorem\nhave h_1 :  n + 0  = n := by sorry\nexact h_1";
    const { events, faux } = await run([...informal, draftOf(proof), draftOf(FOUR), check("exact bad"), say("Notes.")]);
    assert.equal(faux.getPendingResponseCount(), 0);
    const [draft, again, ...more] = nodes(events, "m12_sketch");
    assert.equal(more.length, 0, "no refinement round: the second draft is a blueprint");
    assert.deepEqual([draft?.healthy, draft?.registered, (draft?.holes as string[]).length], [false, true, 0]);
    assert.deepEqual([again?.healthy, again?.registered, again?.again, again?.names], [true, true, true, ["aux_h_1", "aux_h_3", "aux_h_4"]]);
    assert.equal(planned(events).length, 2);
  });

  it("keeps a draft whose last step restates the theorem after other steps: it combines them, which it has as hypotheses", { timeout: 60000 }, async () => {
    // `main_ok` is the simulated Lean's word for a main proof that closes the target from its steps.
    const proof = "-- step 1: zero on the right\nhave h_1 : 1 * n = n := by sorry\n-- step 2: the theorem, from step 1\nhave h_2 :  n + 0  = n := by sorry\nexact main_ok";
    const { events, faux } = await run([...informal, draftOf(proof), check("exact bad"), say("Notes.")]);
    assert.equal(faux.getPendingResponseCount(), 0);
    const [draft, ...more] = nodes(events, "m12_sketch");
    assert.equal(more.length, 0);
    assert.equal(draft?.healthy, true, String(draft?.problem ?? draft?.errors));
    assert.deepEqual(draft?.names, ["aux_h_1", "aux_h_2"]);
  });

  it("sends a draft Lean refuses to the first refinement round, and a draft with no proof makes no record", { timeout: 60000 }, async () => {
    const refused = await run([...informal, draftOf("have h_1 : 1 * n = n := by bad_tactic\nexact main_ok"), answer(BP_AUX, BP_PROOF), check("exact bad"), say("Notes.")]);
    const [draft, round1] = nodes(refused.events, "m12_sketch");
    assert.equal(draft?.healthy, false);
    assert.match(String(draft?.problem), /the draft proof has errors Lean reports/);
    assert.equal(round1?.round, 1);
    const flawed = await run([...informal, say("not json"), say("still not json"), check("exact bad"), say("Notes.")]);
    assert.equal(nodes(flawed.events, "m12_sketch").length, 0, "the prover writes the first blueprint as it always did");
  });

  it("a draft whose battery closes every step is submitted through validate, and is no blueprint (DP1)", { timeout: 60000 }, async () => {
    const proof = "-- step 1: one is a right identity\nhave h_2 : n * 1 = n := by sorry\nexact main_ok";
    const { events } = await run([...informal, draftOf(proof), check("exact bad"), say("Notes.")]);
    const [draft] = nodes(events, "m12_sketch");
    assert.equal(draft?.fromInformal, true);
    assert.equal(draft?.healthy, false);
    assert.match(String(draft?.problem), /the draft has no hole left: it was submitted to Lean through validate, which said \w+/);
    const [battery] = nodes(events, "sorry_battery");
    assert.deepEqual([battery?.tried, battery?.closed], [1, 1]);
    // Lean decided: a validation of the target's own claim was recorded, with the draft's proof.
    const claimId = ofType(events, "problem.registered")[0]?.data.claimId;
    assert.ok(ofType(events, "validation.finished").some((v) => v.data.claimId === claimId), "the draft reached validate");
  });

  it("records longProof in run.started, which a resumption reads back; a run without it records none", { timeout: 60000 }, async () => {
    const { events, dir } = await run([...informal, check("exact bad"), say("Notes.")], { longProof: { drafts: 2, freeze: false } });
    const started = ofType(events, "run.started")[0];
    assert.deepEqual((started?.data.config as Record<string, unknown>).longProof, { drafts: 2, freeze: false });
    assert.deepEqual(readRecordedRun(dir).config.longProof, { drafts: 2, freeze: false });
    const off = await run([...informal, check("exact bad"), say("Notes.")], { longProof: undefined, triage: false });
    assert.equal("longProof" in (ofType(off.events, "run.started")[0]?.data.config as Record<string, unknown>), false);
  });

  it("is off without longProof, and needs M12's blueprints when asked for", { timeout: 60000 }, async () => {
    const { events } = await run([...informal, check("exact bad"), say("Notes.")], { longProof: undefined, triage: false });
    assert.equal(nodes(events, "m12_sketch").some((n) => n.fromInformal === true), false);
    assert.equal(planned(events).length, 0);
    await assert.rejects(() => run([], { longProof: { draft: true } }, { blueprints: false }), /longProof.draft, longProof.drafts and longProof.freeze need line M12 with the option blueprints/);
    await assert.rejects(() => run([], { longProof: { drafts: 0 } }), /longProof.drafts must be a whole number of at least 1/);
  });
});

/** Three drafts: 3 holes after the lift (4 steps, the battery closes one), 2 holes in 3 steps, 2 holes in 2 steps. */
const D1 = FOUR;
const D2 = `have h_1 : 1 * n = n := by sorry
have h_2 : n * 1 = n := by sorry
have h_3 : 0 + n = n := by sorry
exact main_ok`;
const D3 = `have h_1 : 1 * n = n := by sorry
have h_2 : 0 + n = n := by sorry
exact main_ok`;

describe("several drafts, ranked for free (DP3)", () => {
  it("registers the draft with the fewest holes after the lift (ties to the fewer steps) and records the others, never registered", { timeout: 60000 }, async () => {
    const prompts: string[] = [];
    const asked = (text: string) => ((c: Context) => { prompts.push(sessionPromptOf(c)); return draftOf(text); }) as never;
    const { events, faux } = await run([...informal, asked(D1), asked(D2), asked(D3), check("exact bad"), say("Notes.")], { longProof: { drafts: 3 } });
    assert.equal(faux.getPendingResponseCount(), 0);
    assert.equal(planned(events).length, 3);
    assert.match(prompts[0] ?? "", /\(draft 1 of 3, written independently of the others\)/);
    assert.match(prompts[2] ?? "", /\(draft 3 of 3, /);
    const drafts = nodes(events, "m12_sketch");
    assert.equal(drafts.length, 3);
    assert.deepEqual(drafts.map((d) => d.healthy), [true, true, true], "healthy as Lean said, kept or not");
    assert.deepEqual(drafts.map((d) => (d.names as string[]).length), [3, 2, 2], "the worst first, the kept draft last");
    assert.deepEqual(drafts.map((d) => d.discarded), [true, true, undefined]);
    assert.deepEqual(drafts.map((d) => d.registered), [false, false, true], "a draft that is not kept is never registered");
    assert.ok(drafts.every((d) => d.fromInformal === true && d.planner === true && d.round === undefined));
    // Only the kept draft's holes are claims, and the battery ran on every draft.
    assert.equal(ofType(events, "claim.created").filter((e) => e.actor === "line:M12" && !(e.data.gloss ?? "").startsWith("link lemma")).length, 2);
    assert.equal(nodes(events, "sorry_battery").length, 3);
  });

  it("drafts: 1 is the draft of LP2, and a healthy draft is kept over one Lean refused", { timeout: 60000 }, async () => {
    const { events } = await run([...informal, draftOf(D3), check("exact bad"), say("Notes.")], { longProof: { drafts: 1 } });
    assert.equal(nodes(events, "m12_sketch").length, 1);
    assert.equal(planned(events).length, 1);
    // A healthy draft is preferred to a refused one, whatever its holes: the refused one is recorded first and not kept.
    const refused = "have h_1 : 1 * n = n := by bad_tactic\nexact main_ok";
    const mixed = await run([...informal, draftOf(refused), draftOf(D1), check("exact bad"), say("Notes.")], { longProof: { drafts: 2 } });
    const [worse, better] = nodes(mixed.events, "m12_sketch");
    assert.deepEqual([worse?.healthy, worse?.discarded, better?.healthy, better?.discarded], [false, true, true, undefined]);
  });

  it("stops at the drafts made when the gate skips or a call fails, and the drafts made are ranked", { timeout: 60000 }, async () => {
    const down = fauxAssistantMessage([], { stopReason: "error", errorMessage: "the model is down" });
    const failed = await run([...informal, draftOf(D1), down, down, down, down, down, down], { longProof: { drafts: 3 } });
    const [only, ...more] = nodes(failed.events, "m12_sketch");
    assert.equal(more.length, 0);
    assert.equal(only?.healthy, true);
    assert.equal(only?.discarded, undefined);
    assert.equal(planned(failed.events).filter((m) => m.data.outcome === "ok").length, 1);
    // A gate that refuses the first call: the gate is asked once, not once for each draft.
    const skipped = await run([...informal, check("exact bad"), say("Notes.")], { longProof: { drafts: 3 }, seed: "draft-gate", budget: { problemUsd: 1 }, gate: { floor: 0, share: { task: 0.0001 } } });
    assert.deepEqual(ofType(skipped.events, "budget.gated").map((e) => e.data).filter((g) => g.site === "task").map((g) => g.action), ["skip"]);
    assert.equal(planned(skipped.events).length, 0);
    assert.equal(nodes(skipped.events, "m12_sketch").length, 0);
  });
});

/** A blueprint with one hole that nothing proves (`aux_hard`, with its informal step) and one the battery closes (`aux_third`). */
const HARD_BLUEPRINT = `-- step 1: two commutes with n\n${HARD_AUX}\n\nlemma aux_third (n : ℕ) : n * 1 = n := by\n  sorry`;
const HARD_PROOF = "exact main_ok aux_hard aux_third";
/** The local redraft of `aux_hard` (DP7): two steps, which the lifter makes two holes on aux_hard's own file. */
const SUB = `-- step 1: two is one plus one
have h_1 : n + 2 = n + 1 + 1 := by sorry
-- step 2: regroup
have h_2 : n + 1 + 1 = 2 + n := by sorry
exact main_ok`;
/** What a refinement round writes for the hard blueprint: aux_hard split in two (case b). */
const SPLIT_AUX = `-- refines: aux_hard
lemma aux_s1 (n : ℕ) : n + 2 = n + 1 + 1 := by
  sorry

-- refines: aux_hard
lemma aux_s2 (n : ℕ) : n + 1 + 1 = 2 + n := by
  sorry

lemma aux_third (n : ℕ) : n * 1 = n := by
  sorry`;

/** M12 with some of its problem's context replaced in the hooks that take it: what a test of the line's side of the gate, or of a session's stop, needs. */
function withContext(patch: (problem: ProblemContext) => Partial<ProblemContext>): Line {
  const line = createM12Line();
  const wrap = (problem: ProblemContext): ProblemContext => Object.assign(Object.create(problem) as ProblemContext, patch(problem));
  const hooks = { ...line.hooks } as Record<string, unknown>;
  for (const key of ["beforeProvers", "resumeProblem", "afterAttempt", "schedule", "afterProblem"] as const) {
    const hook = line.hooks[key] as ((problem: ProblemContext, ...rest: unknown[]) => unknown) | undefined;
    if (hook !== undefined) hooks[key] = (problem: ProblemContext, ...rest: unknown[]) => hook(wrap(problem), ...rest);
  }
  return { ...line, hooks: hooks as Line["hooks"] };
}

/** A run whose outer session writes the hard blueprint, with M12's hole sessions on (no informal proof, so no first draft). */
async function hard(responses: unknown[], config: Record<string, unknown> = {}, options: Record<string, unknown> = {}, line: Line = createM12Line()) {
  return await demoRun({
    lines: { M12: line },
    config: {
      lines: ["M12"], provers: 1, sessions: 1, triage: true, longProof: {}, ...config,
      lineOptions: { M12: { blueprints: true, refine: false, holeSessions: 1, rounds: 1, ageRatio: 1, weightRatio: 0, ...options } },
    },
    lean: new DemoLean(liftAnswer),
    responses: [check(HARD_PROOF, HARD_BLUEPRINT), say("Two lemmas are left."), ...responses] as never,
  });
}

const claimOf = (events: readonly HarnessEvent[], gloss: string) => ofType(events, "claim.created").find((e) => e.actor === "line:M12" && (e.data.gloss ?? "").startsWith(gloss))?.data;
const statusOf = (events: readonly HarnessEvent[], claimId: unknown) => ofType(events, "claim.status_changed").filter((e) => e.data.claimId === claimId).map((e) => e.data.to);

describe("local recursion on a hole that is too hard (DP7)", () => {
  it("drafts a hole that ended too hard as a blueprint on its claim; its holes get sessions, and Lean proves the hole and then the target through validate", { timeout: 60000 }, async () => {
    const prompts: string[] = [];
    const { events, faux } = await hard([
      say("I cannot do this."), // the session on aux_hard: too_hard, the model said so (aux_third is closed by the battery)
      ((c: Context) => { prompts.push(sessionPromptOf(c)); return draftOf(SUB); }) as never,
      check("exact hole_ok"),
      check("exact hole_ok"),
    ]);
    assert.equal(faux.getPendingResponseCount(), 0);
    const hardClaim = claimOf(events, "aux_hard")?.claimId;
    const target = ofType(events, "problem.registered")[0]?.data.claimId;
    const [top, sub, ...more] = nodes(events, "m12_sketch");
    assert.equal(more.length, 0);
    assert.equal(top?.redraftOf, undefined);
    assert.equal(sub?.redraftOf, hardClaim, "the redraft is registered on the hole's claim");
    assert.deepEqual([sub?.healthy, sub?.registered, sub?.lifted, sub?.fromInformal, sub?.planner, sub?.round, sub?.attemptId], [true, true, true, true, true, undefined, `aux_hard@${String(hardClaim).slice(-6)}:draft`]);
    assert.deepEqual(sub?.names, ["aux_h_1", "aux_h_2"]);
    // Its holes are claims under the hole, with a `decomposes_into` edge from the hole that Lean checked (the link lemma, as for any blueprint).
    const subHoles = sub?.holes as string[];
    assert.ok(subHoles.every((id) => ofType(events, "claim.created").find((e) => e.data.claimId === id)?.data.parentId === hardClaim));
    const edge = ofType(events, "edge.added").find((e) => e.data.kind === "decomposes_into" && e.data.from === hardClaim && subHoles.every((h) => (e.data.to as string[]).includes(h)));
    assert.ok(edge !== undefined, "an edge from the hole to its redraft's holes");
    assert.equal(sub?.edgeId, edge?.data.edgeId);
    assert.ok(ofType(events, "edge.status_changed").some((e) => e.data.edgeId === edge?.data.edgeId && e.data.to === "lean_checked"), "its link lemma is checked by Lean");
    // The hole had its one session; each of the redraft's holes had one.
    const sessions = nodes(events, "m12_session");
    assert.deepEqual(sessions.map((n) => [n.claimId, n.verdict]), [[hardClaim, "too_hard"], [subHoles[0], "proved"], [subHoles[1], "proved"]]);
    // The hole, then the target, are accepted only through validate: a composed proof of each, which Lean checked.
    for (const id of [hardClaim, target]) {
      assert.deepEqual(statusOf(events, id).slice(0, 1), ["computed"], String(id));
      assert.ok(nodes(events, "derivation").some((d) => d.claimId === id && d.verdict === "valid"), `a derivation of ${String(id)} that validate accepted`);
      const change = ofType(events, "claim.status_changed").find((e) => e.data.claimId === id);
      assert.ok(ofType(events, "validation.finished").some((v) => v.data.validationId === change?.data.validationId && v.data.verdict === "valid"));
    }
    // One planner call, the draft's prompt with the hole as the target and its informal step quoted as unchecked data; in the problem's ledger.
    const [call, ...rest] = planned(events);
    assert.equal(rest.length, 0);
    assert.equal(call?.data.line, "M12");
    assert.match(prompts[0] ?? "", /Draft prompt draft-2\. /);
    assert.match(prompts[0] ?? "", /theorem target \(n : ℕ\) : n \+ 2 = 2 \+ n/);
    assert.match(prompts[0] ?? "", /checked by no one and not by Lean/);
    assert.match(prompts[0] ?? "", /> step 1: two commutes with n/);
  });

  it("is off with depth 0 and without longProof: the hole that ended too hard goes to the refinement round, as before", { timeout: 60000 }, async () => {
    const responses = [say("I cannot do this."), answer(SPLIT_AUX, "exact main_ok aux_s1 aux_s2 aux_third"), check("exact hole_ok"), check("exact hole_ok")];
    for (const config of [{ longProof: { depth: 0 } }, { longProof: undefined, triage: false }]) {
      const { events, faux } = await hard(responses, config, { refine: true });
      assert.equal(faux.getPendingResponseCount(), 0);
      const sketches = nodes(events, "m12_sketch");
      assert.equal(sketches.length, 2, JSON.stringify(config));
      assert.ok(sketches.every((r) => r.redraftOf === undefined));
      assert.equal(sketches[1]?.round, 1, "case b: a refinement round splits it");
      assert.deepEqual(sketches[1]?.names, ["aux_s1", "aux_s2", "aux_third"]);
      assert.equal(planned(events).length, 1);
    }
  });

  it("never nests past the depth: with depth 1 a hole of the redraft that ends too hard gets no redraft of its own; with depth 2 it does", { timeout: 60000 }, async () => {
    const shallow = await hard([say("I cannot do this."), draftOf(SUB), say("I cannot do this either."), check("exact hole_ok")]);
    assert.equal(shallow.faux.getPendingResponseCount(), 0);
    assert.equal(planned(shallow.events).length, 1, "one redraft, of aux_hard");
    const records = nodes(shallow.events, "m12_sketch");
    assert.equal(records.length, 2);
    const [first] = records[1]?.holes as string[];
    assert.deepEqual(nodes(shallow.events, "hole_verdict").filter((v) => v.claimId === first).map((v) => v.verdict), ["too_hard"]);
    // Depth 2: the hole of the redraft is redrafted too, as soon as its session ends (here a draft Lean refuses, recorded on its claim and not healthy).
    const deep = await hard([say("I cannot do this."), draftOf(SUB), say("I cannot do this either."), draftOf("have h_1 : 1 * n = n := by bad_tactic\nexact main_ok"), check("exact hole_ok")], { longProof: { depth: 2 } });
    assert.equal(deep.faux.getPendingResponseCount(), 0);
    assert.equal(planned(deep.events).length, 2);
    const [, sub, subSub, ...more] = nodes(deep.events, "m12_sketch");
    assert.equal(more.length, 0);
    assert.equal(subSub?.redraftOf, (sub?.holes as string[])[0]);
    assert.equal(subSub?.attemptId, `aux_h_1@${(sub?.holes as string[])[0]?.slice(-6)}:draft`, "named by the hole's name and its claim id");
    assert.equal(subSub?.healthy, false);
    assert.match(String(subSub?.problem), /the draft proof has errors Lean reports/);
  });

  it("gives no redraft to a hole whose session the budget stopped, and a redraft Lean refuses leaves the hole to the refinement round", { timeout: 60000 }, async () => {
    // The session's end as a stop for the money, the problem's budget not spent: too_hard with the reason budget.
    const budget = withContext((problem) => ({ holeSession: async (request) => ({ ...(await problem.holeSession!(request)), stop: "budget" as const }) }));
    const stopped = await hard([say("I cannot do this.")], {}, {}, budget);
    assert.equal(stopped.faux.getPendingResponseCount(), 0);
    assert.deepEqual(nodes(stopped.events, "hole_verdict").filter((v) => v.verdict === "too_hard").map((v) => v.reason), ["budget"]);
    assert.equal(planned(stopped.events).length, 0);
    assert.equal(nodes(stopped.events, "m12_sketch").length, 1);
    // A redraft that Lean refuses is recorded on the hole and not healthy; the refinement round then revises the problem's blueprint (case b), as before.
    const refused = await hard(
      [say("I cannot do this."), draftOf("have h_1 : 1 * n = n := by bad_tactic\nexact main_ok"), answer(SPLIT_AUX, "exact main_ok aux_s1 aux_s2 aux_third"), check("exact hole_ok"), check("exact hole_ok")],
      {}, { refine: true },
    );
    assert.equal(refused.faux.getPendingResponseCount(), 0);
    const [top, sub, round] = nodes(refused.events, "m12_sketch");
    assert.deepEqual([sub?.redraftOf !== undefined, sub?.healthy, sub?.registered], [true, false, true]);
    assert.deepEqual([round?.round, round?.refinedFrom], [1, top?.nodeId], "the round revises the problem's blueprint, not the redraft");
  });

  it("leaves a hole whose redraft's link lemma Lean did not accept to the refinement round: that redraft can never derive it", { timeout: 60000 }, async () => {
    // The second link lemma checked is the redraft's (the first is the problem's blueprint's): it is refused, as Lean would refuse a link that does not close.
    const links: string[] = [];
    const line = withContext((problem) => ({
      validate: async (request) => {
        const claim = problem.memory.claim(request.claimId);
        if ((claim?.gloss ?? "").startsWith("link lemma") && !links.includes(request.claimId)) links.push(request.claimId);
        if (links[1] === request.claimId) return { verdict: "invalid", status: claim?.status ?? "open", reasons: ["lean: 1 error(s)"] };
        return await problem.validate(request);
      },
    }));
    const { events, faux } = await hard(
      [say("I cannot do this."), draftOf(SUB), answer(SPLIT_AUX, "exact main_ok aux_s1 aux_s2 aux_third"), check("exact hole_ok"), check("exact hole_ok")],
      {}, { refine: true }, line,
    );
    assert.equal(faux.getPendingResponseCount(), 0);
    const [top, sub, round, ...more] = nodes(events, "m12_sketch");
    assert.equal(more.length, 0);
    assert.deepEqual([sub?.redraftOf !== undefined, sub?.healthy, sub?.registered], [true, true, true]);
    assert.ok(!ofType(events, "edge.status_changed").some((e) => e.data.edgeId === sub?.edgeId && e.data.to === "lean_checked"), "the redraft's edge is not checked");
    // The redraft's holes get no session (the round's split may name the same statements: none before it); the round splits the hole (case b).
    const recorded = ofType(events, "node.recorded");
    const roundAt = recorded.findIndex((e) => e.data.nodeId === round?.nodeId);
    assert.ok(!recorded.slice(0, roundAt).some((e) => e.data.kind === "m12_session" && (sub?.holes as string[]).includes((e.data.data as { claimId?: string }).claimId ?? "")));
    assert.deepEqual([round?.round, round?.refinedFrom], [1, top?.nodeId]);
  });

  it("asks the problem's budget gate before its planner call: a skip stops the recursion, with no call and no spend, and the gate is asked once", { timeout: 60000 }, async () => {
    const asked: Array<{ site: string; estimateUsd: number }> = [];
    const gate = withContext((problem) => ({
      budget: Object.assign(Object.create(problem.budget) as ProblemContext["budget"], {
        ask: async (request: { site: string; estimateUsd: number }) => {
          asked.push(request);
          return { action: "skip" as const, by: "rule", reason: "no room for it", exploration: false };
        },
      }),
    }));
    const { events, faux } = await hard([say("I cannot do this.")], {}, {}, gate);
    assert.equal(faux.getPendingResponseCount(), 0);
    assert.deepEqual(asked.map((a) => a.site), ["task"], "asked once, as a task of one call");
    assert.equal(planned(events).length, 0);
    assert.equal(nodes(events, "m12_sketch").length, 1, "no redraft");
  });
});

/** Two sibling holes: `aux_side`, made first, and `aux_hard`, which the tests suspect false (VL4). */
const TWO_BLUEPRINT = `lemma aux_side (n : ℕ) : n + 5 = 5 + n := by\n  sorry\n\n-- step 1: two commutes with n\n${HARD_AUX}`;
const TWO_PROOF = "exact main_ok aux_side aux_hard";

/** A responder for every call after the outer session: the draft of a redraft, or a hole session by the lemma it proves; `order` gets what was called, in order. */
function responder(order: string[], hard: () => unknown) {
  return ((c: Context) => {
    const prompt = sessionPromptOf(c);
    if (/Draft prompt/.test(prompt)) {
      order.push("draft");
      return draftOf(SUB);
    }
    const name = /prove the lemma (\w+)/.exec(prompt)?.[1] ?? "other";
    order.push(name);
    return name === "aux_hard" ? hard() : check("exact hole_ok");
  }) as never;
}

/** The `suspect_false` nodes on a claim. */
const suspectsOf = (events: readonly HarnessEvent[], claimId: unknown) => ofType(events, "node.recorded").filter((e) => e.data.kind === "suspect_false" && e.data.claimId === claimId).length;

/** `plausible` finds a counterexample to `aux_hard` at its pre-flight, and to nothing else. */
const suspectHard = withContext((problem) => ({
  holePreflight: async (request) =>
    problem.memory.claim(request.claimId)?.statement.includes("n + 2 = 2 + n") === true
      ? { proved: false, refuted: false, plausible: "counterexample", notes: ["plausible found a counterexample"] }
      : await problem.holePreflight!(request),
}));

describe("suspicion has a price (VL4)", () => {
  async function two(order: string[], config: Record<string, unknown> = {}, options: Record<string, unknown> = {}) {
    return await demoRun({
      lines: { M12: suspectHard },
      config: {
        lines: ["M12"], provers: 1, sessions: 1, triage: true, longProof: {}, ...config,
        lineOptions: { M12: { blueprints: true, refine: false, holeSessions: 1, rounds: 1, ageRatio: 1, weightRatio: 0, ...options } },
      },
      lean: new DemoLean(liftAnswer),
      responses: [check(TWO_PROOF, TWO_BLUEPRINT), say("Two lemmas are left."), ...Array.from({ length: 8 }, () => responder(order, () => say("I cannot do this.")))] as never,
    });
  }

  it("of two sibling holes, the one plausible suspects is redrafted first, and its sibling's session waits for the redraft", { timeout: 60000 }, async () => {
    const order: string[] = [];
    const { events } = await two(order);
    assert.deepEqual(order.slice(0, 2), ["draft", "aux_side"], "the redraft's planner call comes before any hole session");
    const hardClaim = claimOf(events, "aux_hard")?.claimId;
    assert.equal(suspectsOf(events, hardClaim), 1);
    const redraft = nodes(events, "m12_sketch").find((r) => r.redraftOf !== undefined);
    assert.equal(redraft?.redraftOf, hardClaim);
    // Both pre-flights ran before the first session; the suspicion set no status (the hole is derived through validate from its redraft's holes, or stays open).
    const firstSession = events.findIndex((e) => e.type === "node.recorded" && e.data.kind === "m12_session");
    const preflights = events.flatMap((e, k) => (e.type === "node.recorded" && e.data.kind === "m12_preflight" ? [k] : []));
    assert.equal(preflights.length >= 2 && preflights.slice(0, 2).every((k) => k < firstSession), true);
    assert.ok(!statusOf(events, hardClaim).includes("refuted"));
    assert.ok(statusOf(events, hardClaim).every((s) => s === "computed" || s === "proved"));
  });

  it("without suspectFirst, and without longProof, the order is today's: the older sibling's session first", { timeout: 60000 }, async () => {
    const off: string[] = [];
    await two(off, {}, { suspectFirst: false });
    assert.deepEqual(off.slice(0, 3), ["aux_side", "aux_hard", "draft"], "the suspect hole has its session, and is redrafted only once it ended too hard");
    const plain: string[] = [];
    const { events } = await two(plain, { longProof: undefined, triage: false });
    assert.deepEqual(plain.slice(0, 2), ["aux_side", "aux_hard"]);
    assert.ok(!plain.includes("draft"), "no redraft without longProof");
    // The pre-flight of aux_hard runs when its task starts, after its sibling's session, as it did before.
    const hardClaim = claimOf(events, "aux_hard")?.claimId;
    const firstSession = events.findIndex((e) => e.type === "node.recorded" && e.data.kind === "m12_session");
    const hardPreflight = events.findIndex((e) => e.type === "node.recorded" && e.data.kind === "m12_preflight" && e.data.claimId === hardClaim);
    assert.ok(hardPreflight > firstSession);
    const options = ofType(events, "run.started")[0]?.data.config as { lineOptions?: { M12?: Record<string, unknown> } };
    assert.equal(options.lineOptions?.M12?.suspectFirst, undefined);
  });

  it("a session's unproved statement_wrong stops the hole's task: its redraft comes before a second paid session", { timeout: 60000 }, async () => {
    const wrong = () => call("hole_verdict", { verdict: "statement_wrong", argument: "n + 2 is not 2 + n" });
    const run = async (options: Record<string, unknown>) => {
      const order: string[] = [];
      const { events } = await demoRun({
        lines: { M12: createM12Line() },
        config: { lines: ["M12"], provers: 1, sessions: 1, triage: true, longProof: {}, lineOptions: { M12: { blueprints: true, refine: false, holeSessions: 2, rounds: 1, ageRatio: 1, weightRatio: 0, ...options } } },
        lean: new DemoLean(liftAnswer),
        responses: [check(HARD_PROOF, HARD_BLUEPRINT), say("Two lemmas are left."), ...Array.from({ length: 6 }, () => responder(order, wrong))] as never,
      });
      return { order, events };
    };
    const on = await run({});
    assert.deepEqual(on.order.slice(0, 2), ["aux_hard", "draft"]);
    const hardClaim = claimOf(on.events, "aux_hard")?.claimId;
    assert.equal(nodes(on.events, "m12_session").filter((n) => n.claimId === hardClaim).length, 1, "one paid session on the suspect hole");
    assert.equal(suspectsOf(on.events, hardClaim), 1);
    assert.ok(!statusOf(on.events, hardClaim).includes("refuted"), "a suspicion is no status");
    // Off: the hole's second session follows, and a statement_wrong is no too_hard, so DP7 does not redraft it.
    const off = await run({ suspectFirst: false });
    assert.deepEqual(off.order.slice(0, 2), ["aux_hard", "aux_hard"]);
    assert.ok(!off.order.includes("draft"));
  });
});


describe("a local theory: the draft's DEFS region (VL5a)", () => {
  const DEFS = "def aux_double (n : ℕ) : ℕ := n + n";
  const STEPS = `-- step 1: zero is a left identity
have h_1 : 0 + n = n := by sorry
-- step 2: doubling
have h_2 : aux_double n = n + n := by sorry
exact main_ok`;
  const draftWith = (defs: string, proof: string) => say(JSON.stringify({ defs, proof }));
  /** The simulated Lean, with one rule more: a file that names `aux_double` and does not define it does not compile. */
  const withDefs = (code: string) => (code.includes("aux_double") && !code.includes("def aux_double") ? { messages: [{ severity: "error" as const, pos: { line: 1, column: 0 }, text: "unknown identifier 'aux_double'" }] } : liftAnswer(code));
  async function runDefs(responses: unknown[], options: Record<string, unknown> = {}) {
    const lean = new DemoLean(withDefs);
    const result = await demoRun({
      lines: { M12: createM12Line() },
      config: {
        lines: ["M12"], provers: 1, sessions: 1, informalFirst: {}, triage: true, longProof: {},
        lineOptions: { M12: { blueprints: true, refine: true, holeSessions: 1, rounds: 1, ageRatio: 1, weightRatio: 0, maxInnerTasks: 0, ...options } },
      },
      lean,
      responses: responses as never,
    });
    return { ...result, lean };
  }

  it("a draft with a def gives holes that type-check with it: each hole naming it carries it in its header, and it is locked once the draft is checked", { timeout: 60000 }, async () => {
    const prompts: string[] = [];
    const { events, faux, lean } = await runDefs([...informal, ((c: Context) => { prompts.push(sessionPromptOf(c)); return draftWith(DEFS, STEPS); }) as never, check("exact bad"), say("Notes.")]);
    assert.equal(faux.getPendingResponseCount(), 0);
    assert.match(prompts[0] ?? "", /Draft prompt draft-2\. /);
    assert.match(prompts[0] ?? "", /The DEFS region:\n- If the steps need a notion/);
    assert.match(prompts[0] ?? "", /\{"defs": the DEFS region/);
    const [draft] = nodes(events, "m12_sketch");
    assert.equal(draft?.healthy, true, String(draft?.problem ?? draft?.errors));
    assert.deepEqual(draft?.names, ["aux_h_1", "aux_h_2"]);
    const holes = ofType(events, "claim.created").filter((e) => e.actor === "line:M12" && (e.data.gloss ?? "").startsWith("aux_h_"));
    const doubling = holes.find((e) => String(e.data.statement).includes("aux_double"));
    const plain = holes.find((e) => !String(e.data.statement).includes("aux_double"));
    assert.match(String(doubling?.data.header), /def aux_double \(n : ℕ\) : ℕ := n \+ n/, "the hole that names the definition carries it");
    assert.doesNotMatch(String(plain?.data.header ?? ""), /aux_double/, "a hole that names none carries nothing");
    // Every file Lean saw that names the definition has it: none was refused for an unknown identifier.
    const naming = lean.calls.filter((c) => c.code.includes("aux_double"));
    assert.ok(naming.length > 0);
    for (const c of naming) assert.ok(c.code.includes("def aux_double"), c.code);
    // The draft was checked, so its definition is locked into the file before the first outer session, and the session's node records it (LP3).
    const locked = ofType(events, "node.recorded").filter((e) => e.data.kind === "accepted_lemmas").flatMap((e) => ((e.data.data as { lemmas?: Array<{ name: string }> }).lemmas ?? []).map((l) => l.name));
    assert.deepEqual(locked, ["aux_double"]);
    assert.equal(ofType(events, "claim.status_changed").some((e) => e.data.to === "proved"), false);
  });

  it("the holes proved with the definition compose into the target through validate, the definition at the head of the composed AUX", { timeout: 60000 }, async () => {
    const { events, faux, lean } = await runDefs([...informal, draftWith(DEFS, STEPS), check("exact hole_ok"), check("exact hole_ok")], { maxInnerTasks: 8 });
    assert.equal(faux.getPendingResponseCount(), 0);
    const target = ofType(events, "problem.registered")[0]?.data.claimId;
    const [draft] = nodes(events, "m12_sketch");
    // The decomposition's link lemma is stated under the header with the definition, and Lean checked it.
    assert.ok(ofType(events, "edge.status_changed").some((e) => e.data.edgeId === draft?.edgeId && e.data.to === "lean_checked"), "the link lemma is checked by Lean");
    assert.deepEqual(nodes(events, "m12_session").map((n) => n.verdict), ["proved", "proved"]);
    assert.ok(nodes(events, "derivation").some((d) => d.claimId === target && d.verdict === "valid"), "a derivation of the target that validate accepted");
    assert.equal(statusOf(events, target)[0], "computed");
    for (const c of lean.calls.filter((c) => c.code.includes("aux_double"))) assert.ok(c.code.includes("def aux_double"), c.code);
  });

  it("a DEFS region the screen refuses makes the draft not healthy before Lean sees it", { timeout: 60000 }, async () => {
    for (const defs of ["axiom aux_cheat : False", "instance : Add ℕ := ⟨Nat.mul⟩", "def aux_double : ℕ → ℕ := sorry", "notation \"double\" => (2 : ℕ)"]) {
      const { events, lean } = await runDefs([...informal, draftWith(defs, STEPS), answer(BP_AUX, BP_PROOF), check("exact bad"), say("Notes.")]);
      const [draft] = nodes(events, "m12_sketch");
      assert.equal(draft?.fromInformal, true);
      assert.equal(draft?.healthy, false);
      assert.match(String(draft?.problem), /the draft's DEFS region is refused/, defs);
      assert.equal(lean.calls.some((c) => c.code.includes(defs.split("\n")[0] as string)), false, `Lean never saw ${defs}`);
      // No claim carries it: the refused region reached no header, no hole and no file.
      assert.equal(ofType(events, "claim.created").some((e) => String(e.data.header ?? "").includes(defs.split("\n")[0] as string)), false);
    }
  });

  it("without localDefs the draft prompt and its answer are what they were", { timeout: 60000 }, async () => {
    const prompts: string[] = [];
    const { events } = await runDefs([...informal, ((c: Context) => { prompts.push(sessionPromptOf(c)); return draftOf(FOUR); }) as never, check("exact bad"), say("Notes.")], { localDefs: false });
    assert.match(prompts[0] ?? "", /Draft prompt draft-1\. /);
    assert.doesNotMatch(prompts[0] ?? "", /DEFS/);
    assert.equal(nodes(events, "m12_sketch")[0]?.healthy, true);
  });
});

/** The local redraft of `aux_h_4` when it is ill-posed (IS3): one step, which the lifter makes a hole that carries aux_h_4's four hypotheses again. */
const REDRAFT_H4 = "-- step 1: zero on the right\nhave s_1 : n + 0 = n := by sorry\nexact main_ok";

describe("an ill-posed hole is screened at the lift (IS3)", () => {
  it("gives a hole with too many hypotheses no session: an impasse sends it to its local redraft at once, and an ill-posed hole of that redraft is not redrafted again", { timeout: 60000 }, async () => {
    const { events, faux } = await run([...informal, draftOf(FOUR), draftOf(REDRAFT_H4), check("exact hole_ok"), check("exact bad")], {}, { maxInnerTasks: 8, illPosedHypotheses: 4 });
    assert.equal(faux.getPendingResponseCount(), 0);
    const [draft, sub, ...more] = nodes(events, "m12_sketch");
    assert.equal(more.length, 0);
    // The screen at the lift: aux_h_4 carries the theorem's variable and the three earlier steps, four hypotheses. The draft is a blueprint all the same.
    assert.deepEqual([draft?.healthy, draft?.registered, draft?.names, draft?.illPosed], [true, true, ["aux_h_1", "aux_h_3", "aux_h_4"], [{ name: "aux_h_4", reason: "it has 4 hypotheses (at least 4)" }]]);
    const h4 = claimOf(events, "aux_h_4")?.claimId;
    // Its local redraft comes at once, before any session (DP7), and is a second result: its own ill-posed hole gets no redraft and no session.
    assert.deepEqual([sub?.redraftOf, sub?.again, sub?.healthy, sub?.registered], [h4, true, true, true]);
    assert.deepEqual(sub?.illPosed, [{ name: "aux_s_1", reason: "it has 4 hypotheses (at least 4)" }]);
    const s1 = (sub?.holes as string[])[0];
    assert.deepEqual(planned(events).map((m) => m.data.outcome), ["ok", "ok"], "the draft and one redraft, no more");
    const impasses = ofType(events, "impasse.detected").filter((e) => e.data.kind === "ill_posed_hole");
    assert.deepEqual(impasses.map((e) => [e.data.claimId, e.data.action]), [[h4, "redraft"], [s1, "redraft"]]);
    assert.match(impasses[0]?.data.evidence.join("; ") ?? "", /^aux_h_4: it has 4 hypotheses \(at least 4\); a hole of planner_draft; no session: it goes to its local redraft$/);
    assert.match(impasses[1]?.data.evidence.join("; ") ?? "", /no session and no redraft \(it is a hole of a second result, which is not redrafted again\): it counts as failed/);
    // Only the holes the screen passed get tasks and sessions.
    const tasked = ofType(events, "task.created").map((e) => e.data.claimId);
    assert.ok(!tasked.includes(h4) && !tasked.includes(s1));
    assert.ok(tasked.includes(claimOf(events, "aux_h_1")?.claimId) && tasked.includes(claimOf(events, "aux_h_3")?.claimId));
    assert.ok(nodes(events, "m12_session").every((n) => n.claimId !== h4 && n.claimId !== s1));
    // An impasse sets no status.
    assert.equal(ofType(events, "claim.status_changed").some((e) => e.data.claimId === h4 || e.data.claimId === s1), false);
  });

  it("is a screen of the lift only: with the thresholds off, or under them, the draft and its sessions are what they were", { timeout: 60000 }, async () => {
    for (const options of [{ illPosedHypotheses: 0, illPosedChars: 0 }, {}]) {
      const { events, faux } = await run([...informal, draftOf(FOUR), check("exact bad"), say("Notes.")], {}, options);
      assert.equal(faux.getPendingResponseCount(), 0);
      const [draft, ...more] = nodes(events, "m12_sketch");
      assert.equal(more.length, 0);
      assert.deepEqual([draft?.healthy, draft?.illPosed], [true, undefined]);
      assert.equal(ofType(events, "impasse.detected").length, 0);
      assert.equal(planned(events).length, 1);
    }
  });

  it("measures a statement's characters too, and a hole that may not be redrafted counts as failed for the refinement round", { timeout: 60000 }, async () => {
    // depth 0: no local redraft, so the long hole is held with no session, and the refinement round revises the blueprint (case b).
    const { events, faux } = await run([...informal, draftOf(FOUR), say("I cannot do this."), say("I cannot do this."), answer(BP_AUX, BP_PROOF), check("exact bad"), say("Notes.")], { longProof: { depth: 0 } }, { maxInnerTasks: 8, illPosedChars: 60 });
    assert.equal(faux.getPendingResponseCount(), 0);
    const [draft, round1] = nodes(events, "m12_sketch");
    assert.deepEqual(draft?.illPosed, [{ name: "aux_h_4", reason: "its statement has 77 characters (at least 60)" }]);
    assert.match(ofType(events, "impasse.detected")[0]?.data.evidence.at(-1) ?? "", /no session and no redraft \(the local redraft \(DP7\) is off\): it counts as failed/);
    assert.deepEqual([round1?.round, round1?.refinedFrom], [1, draft?.nodeId]);
  });
});
