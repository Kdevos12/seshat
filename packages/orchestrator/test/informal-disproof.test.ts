import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { join } from "node:path";
import { type CertificationResult, type HarnessEvent, type LeanCertifier, readEvents } from "@seshat/core";
import { createM2Line } from "@seshat/graph";
import { createM12Line } from "@seshat/scheduler";
import { liftAnswer } from "./lift-helpers.ts";
import { check, DemoLean, demoResume, demoRun, killedAt, ofType, say } from "./m0-helpers.ts";
import { sessionPromptOf } from "./resume-helpers.ts";

/**
 * An accepted informal disproof turns the problem's work to the negation of its claim (documentation/informal.md, "A disproof"): M2's twin is made
 * once, M12 drafts its blueprint against the negation, and the claim becomes `refuted` only when the certifier replays a proof of the negation, through
 * the propagation rule. Faux provider, simulated Lean and a simulated certifier.
 */
type Context = Parameters<typeof sessionPromptOf>[0];
const DISPROOF = "Direction: disproof\n\nCounterexample: n = 3. The left side is 3 and the right side is 4, so the statement fails.";
const PROOF = "Proof. Step 1: zero is a right identity. Step 2: commute.";
const verdict = say(JSON.stringify({ verdict: "correct", findings: ["The computation of both sides at n = 3 is right."] }));
const informal = (text: string) => [say(text), verdict, verdict, verdict];
const draftOf = (proof: string) => say(JSON.stringify({ proof }));
/** A Lean that cannot be reached for a twin's link lemma (a statement with `↔`): each such check is a server error. */
const outage = () => new DemoLean((code) => (code.includes("↔") ? { error: { status: "server_error", message: "the Lean server is down" } } : liftAnswer(code)));
const linkChecks = (lean: DemoLean) => lean.calls.filter((c) => c.code.includes("↔")).length;
const readJournal = (dir: string) => readEvents(join(dir, "journal.jsonl"));
/** A prover session that does not solve: one failing check, then its notes. */
const failing = () => [check("exact bad"), say("Notes.")];

const nodes = (events: readonly HarnessEvent[], kind: string) =>
  ofType(events, "node.recorded").filter((e) => e.data.kind === kind).map((e) => ({ claimId: e.data.claimId, ...(e.data.data as Record<string, unknown>) }) as Record<string, unknown>);
const problemClaim = (events: readonly HarnessEvent[]) => ofType(events, "problem.registered")[0]?.data.claimId as string;
const statusChanges = (events: readonly HarnessEvent[], claimId: string) => ofType(events, "claim.status_changed").filter((e) => e.data.claimId === claimId).map((e) => e.data.to);

function certifier(): { certifier: LeanCertifier; requests: number[] } {
  const requests: number[] = [];
  return {
    requests,
    certifier: {
      implementation: "fake-certifier",
      version: "0",
      certify: async (): Promise<CertificationResult> => {
        requests.push(requests.length);
        return { verdict: "certified", reasons: [], axioms: ["propext"], timeMs: 1 };
      },
    },
  };
}

async function run(responses: unknown[], o: { certifier?: LeanCertifier; log?: (line: string) => void; lean?: DemoLean } = {}) {
  return await demoRun({
    lines: { M12: createM12Line() },
    config: {
      lines: ["M12"], provers: 1, sessions: 1, informalFirst: {}, triage: true, longProof: {},
      lineOptions: { M12: { blueprints: true, refine: false, holeSessions: 1, rounds: 1, ageRatio: 1, weightRatio: 0, maxInnerTasks: 0 } },
    },
    lean: o.lean ?? new DemoLean(liftAnswer),
    responses: responses as never,
    ...(o.certifier !== undefined ? { certifier: o.certifier } : {}),
    ...(o.log !== undefined ? { log: o.log } : {}),
  });
}


describe("an informal disproof turns the work to the negation", () => {
  it("makes the twin once, drafts the blueprint against the negation and refutes the claim only through the certifier", { timeout: 60000 }, async () => {
    const draftPrompts: string[] = [];
    const { certifier: certify, requests } = certifier();
    const logs: string[] = [];
    const { events, faux, result } = await run(
      [...informal(DISPROOF), ((c: Context) => { draftPrompts.push(sessionPromptOf(c)); return draftOf("exact neg_ok"); }) as never],
      { certifier: certify, log: (l) => logs.push(l) },
    );
    assert.equal(faux.getPendingResponseCount(), 0);
    const claim = problemClaim(events);
    // The false target is one impasse, whose action, redirect, turned the work to the negation.
    assert.deepEqual(ofType(events, "impasse.detected").map((e) => [e.data.kind, e.data.claimId, e.data.action]), [["false_target", claim, "redirect"]]);
    // The twin: one twin_work node of the problem, its negation a claim of its own whose negation_of edge Lean checked.
    const twins = nodes(events, "twin_work");
    assert.equal(twins.length, 1);
    const twin = twins[0] as { negationId: string; edgeId: string; checked: boolean; end: string; claimId: string };
    assert.equal(twin.checked, true);
    assert.equal(twin.end, "pending");
    assert.equal(twin.claimId, claim);
    const negation = ofType(events, "claim.created").find((e) => e.data.claimId === twin.negationId);
    assert.match(String(negation?.data.statement), /¬/);
    assert.ok(ofType(events, "edge.status_changed").some((e) => e.data.edgeId === twin.edgeId && e.data.to === "lean_checked"));
    // M12 drafts against the negation: the draft prompt's target is the negation's statement, guided by the disproof.
    assert.equal(draftPrompts.length, 1);
    assert.match(draftPrompts[0] ?? "", /theorem target [^\n]*¬/);
    assert.match(draftPrompts[0] ?? "", /An informal disproof, checked by 3 verifier passes/);
    // The draft had no hole left: it went through validate as a proof of the negation, on the negation's own file.
    const [draft, ...more] = nodes(events, "m12_sketch");
    assert.equal(more.length, 0);
    assert.equal(draft?.redraftOf, undefined, "the problem's own blueprint, not a hole's redraft");
    assert.match(String(draft?.problem), /submitted to Lean through validate, which said valid/);
    assert.ok(ofType(events, "validation.finished").some((v) => v.data.claimId === twin.negationId && v.data.verdict === "valid" && v.data.method !== "kernel_replay"));
    // The refutation the draft composed is a candidate on the negation of the claim's file, the provers' after the redirect: no outer session starts.
    assert.ok(logs.some((l) => /the provers work on the negation of the claim/.test(l)), logs.join("\n"));
    assert.equal(ofType(events, "attempt.started").length, 0);
    // The claim is refuted, by a composed refutation (negation_of/proved) that the certifier replayed; nothing else moved its status.
    const derivations = nodes(events, "derivation").filter((d) => d.goal === "refuted" && d.claimId === claim && d.verdict === "valid");
    assert.equal(derivations.length, 1, JSON.stringify(nodes(events, "derivation")));
    assert.equal(derivations[0]?.rule, "negation_of/proved");
    assert.deepEqual(statusChanges(events, claim), ["refuted"]);
    const change = ofType(events, "claim.status_changed").find((e) => e.data.claimId === claim);
    const replays = ofType(events, "validation.finished").filter((v) => v.data.method === "kernel_replay" && v.data.claimId === claim);
    assert.equal(replays.length, 1);
    assert.equal(replays[0]?.data.negation, true);
    assert.ok((change?.seq ?? 0) > (replays[0]?.seq ?? Infinity), "refuted only after the certifier replayed the refutation");
    assert.ok(requests.length >= 1);
    assert.equal(result.problems[0]?.outcome, "refuted");
  });

  it("tells the outer prover that the statement is likely false and names the negation as what to prove", { timeout: 60000 }, async () => {
    const proverPrompts: string[] = [];
    // A draft Lean refuses: the negation stays open, and the outer session runs.
    const { events, faux } = await run([...informal(DISPROOF), draftOf("exact bad"), ((c: Context) => { proverPrompts.push(sessionPromptOf(c)); return check("exact bad"); }) as never, say("Notes.")]);
    assert.equal(faux.getPendingResponseCount(), 0);
    const [twin] = nodes(events, "twin_work") as Array<{ negationId: string }>;
    assert.match(proverPrompts[0] ?? "", /An informal disproof, checked by 3 verifier passes/);
    assert.match(proverPrompts[0] ?? "", /the harness turned the work to its negation: the theorem of your file is the negation of the original statement, the claim/);
    assert.ok((proverPrompts[0] ?? "").includes(twin?.negationId ?? "none"));
    // The file the prover works on states the negation, and M12 neither reads it as a blueprint nor tells it how to write one.
    assert.match(proverPrompts[0] ?? "", /^Theorem: add_zero'_negation/);
    assert.match(proverPrompts[0] ?? "", /theorem add_zero'_negation : ¬/);
    assert.doesNotMatch(proverPrompts[0] ?? "", /Lemmas of your sketch|How to write a blueprint/);
    assert.deepEqual(ofType(events, "attempt.started").map((e) => [e.data.claimId, e.data.role]), [[problemClaim(events), "refute"]]);
    assert.deepEqual(statusChanges(events, problemClaim(events)), []);
  });

  it("without a certifier the claim stays open: the refutation is a candidate, never a status", { timeout: 60000 }, async () => {
    const { events, faux } = await run([...informal(DISPROOF), draftOf("exact neg_ok")]);
    assert.equal(faux.getPendingResponseCount(), 0);
    const claim = problemClaim(events);
    assert.deepEqual(statusChanges(events, claim), []);
    assert.equal(nodes(events, "derivation").filter((d) => d.goal === "refuted" && d.claimId === claim && d.verdict === "valid").length, 1, "the refutation was submitted through validate");
  });

  it("a resumed run takes the twin up and makes no second one", { timeout: 60000 }, async () => {
    const whole = await run([...informal(DISPROOF), draftOf("exact neg_ok")]);
    // Cut right after the twin was recorded, before the draft.
    const cut = killedAt(whole.dir, (e) => e.type === "node.recorded" && e.data.kind === "twin_work");
    const resumed = await demoResume({
      dir: cut,
      bench: whole.bench,
      lines: { M12: createM12Line() },
      lean: new DemoLean(liftAnswer),
      responses: [draftOf("exact neg_ok")] as never,
    });
    assert.equal(resumed.faux.getPendingResponseCount(), 0);
    assert.equal(nodes(resumed.events, "twin_work").length, 1, "the twin is not made again");
    assert.equal(nodes(resumed.events, "informal_proof").length, 1);
    const created = ofType(resumed.events, "claim.created").filter((e) => /¬/.test(String(e.data.statement)) && e.data.parentId === problemClaim(resumed.events));
    assert.equal(created.length, 1);
  });

  it("line M2, in the same run, takes the twin up instead of making its own", { timeout: 60000 }, async () => {
    const { events, faux } = await demoRun({
      lines: { M2: createM2Line(), M12: createM12Line() },
      config: {
        lines: ["M2", "M12"], provers: 1, sessions: 1, informalFirst: {}, triage: true, longProof: {},
        lineOptions: { M2: { twinTries: 0 }, M12: { blueprints: true, refine: false, holeSessions: 1, rounds: 1, ageRatio: 1, weightRatio: 0, maxInnerTasks: 0 } },
      },
      lean: new DemoLean(liftAnswer),
      responses: [...informal(DISPROOF), draftOf("exact bad"), ...failing()] as never,
    });
    assert.equal(faux.getPendingResponseCount(), 0);
    assert.equal(nodes(events, "twin_work").length, 1);
    assert.equal(ofType(events, "edge.added").filter((e) => e.data.kind === "negation_of").length, 1);
    const [twin] = nodes(events, "twin");
    assert.equal(twin?.negationId, (nodes(events, "twin_work")[0] as { negationId?: string }).negationId, "M2's final record is of the same twin");
  });

  it("a resumed run with line M2 takes the run's twin up and makes no second one", { timeout: 60000 }, async () => {
    const lines = () => ({ M2: createM2Line(), M12: createM12Line() });
    const whole = await demoRun({
      lines: lines(),
      config: {
        lines: ["M2", "M12"], provers: 1, sessions: 1, informalFirst: {}, triage: true, longProof: {},
        lineOptions: { M2: { twinTries: 0 }, M12: { blueprints: true, refine: false, holeSessions: 1, rounds: 1, ageRatio: 1, weightRatio: 0, maxInnerTasks: 0 } },
      },
      lean: new DemoLean(liftAnswer),
      responses: [...informal(DISPROOF), draftOf("exact bad"), ...failing()] as never,
    });
    // Cut right after the run recorded the twin, before M2 began.
    const cut = killedAt(whole.dir, (e) => e.type === "node.recorded" && e.data.kind === "twin_work");
    const resumed = await demoResume({ dir: cut, bench: whole.bench, lines: lines(), lean: new DemoLean(liftAnswer), responses: [draftOf("exact bad"), ...failing()] as never });
    assert.equal(resumed.faux.getPendingResponseCount(), 0);
    assert.equal(nodes(resumed.events, "twin_work").length, 1, "the twin is not made again");
    assert.equal(ofType(resumed.events, "edge.added").filter((e) => e.data.kind === "negation_of").length, 1);
    const [twin] = nodes(resumed.events, "twin");
    assert.equal(twin?.negationId, (nodes(resumed.events, "twin_work")[0] as { negationId?: string }).negationId);
  });

  it("an unchecked twin edge is checked again when the twin is read again, then the work turns to the negation", { timeout: 60000 }, async () => {
    // Lean cannot be reached for the link lemma: the twin is made with its edge unchecked, so no impasse and no redirect.
    const down = outage();
    const whole = await run([...informal(DISPROOF), ...failing()], { lean: down });
    assert.equal(whole.faux.getPendingResponseCount(), 0);
    assert.ok(linkChecks(down) > 0);
    const [made] = nodes(whole.events, "twin_work") as Array<{ checked: boolean; edgeChecks?: number }>;
    assert.equal(made?.checked, false);
    assert.equal(ofType(whole.events, "impasse.detected").length, 0);
    assert.equal(ofType(whole.events, "attempt.started")[0]?.data.role, undefined, "the prover stayed on the claim");
    // The next process reads the twin again (a resume, a consortium or campaign turn): the edge is checked again, and Lean now answers.
    const cut = killedAt(whole.dir, (e) => e.type === "problem.finished");
    const draftPrompts: string[] = [];
    const resumed = await demoResume({
      dir: cut,
      bench: whole.bench,
      lines: { M12: createM12Line() },
      lean: new DemoLean(liftAnswer),
      responses: [((c: Context) => { draftPrompts.push(sessionPromptOf(c)); return draftOf("exact neg_ok"); }) as never] as never,
    });
    assert.equal(resumed.faux.getPendingResponseCount(), 0);
    const updates = ofType(resumed.events, "node.updated").filter((e) => (e.data.patch as { edgeChecks?: number }).edgeChecks !== undefined).map((e) => e.data.patch);
    assert.deepEqual(updates, [{ checked: true, edgeChecks: 2 }]);
    assert.deepEqual(ofType(resumed.events, "impasse.detected").map((e) => [e.data.kind, e.data.action]), [["false_target", "redirect"]]);
    assert.match(draftPrompts[0] ?? "", /theorem target [^\n]*¬/, "M12 drafts the negation once the twin is linked");
  });

  it("an unchecked edge is checked again a few times in a run, no more", { timeout: 120000 }, async () => {
    const down = outage();
    const whole = await run([...informal(DISPROOF), ...failing()], { lean: down });
    let dir = whole.dir;
    const counts: number[] = [];
    for (let k = 0; k < 4; k++) {
      dir = killedAt(dir, (e) => e.type === "problem.finished");
      const lean = outage();
      const again = await demoResume({ dir, bench: whole.bench, lines: { M12: createM12Line() }, lean, responses: [] });
      assert.equal(again.faux.getPendingResponseCount(), 0);
      counts.push(linkChecks(lean) > 0 ? 1 : 0);
    }
    // Three checks again after the first, one per process that read the twin; the fourth process checks nothing.
    assert.deepEqual(counts, [1, 1, 1, 0]);
    const final = ofType(readJournal(dir), "node.updated").map((e) => (e.data.patch as { edgeChecks?: number }).edgeChecks).filter((n) => n !== undefined);
    assert.deepEqual(final, [2, 3, 4]);
  });

  it("line M2 checks its twin's edge again when it reads the twin again", { timeout: 60000 }, async () => {
    const config = {
      lines: ["M2"], provers: 1, sessions: 1,
      lineOptions: { M2: { twinTries: 0 } },
    };
    const whole = await demoRun({ lines: { M2: createM2Line() }, config: config as never, lean: outage(), responses: failing() as never });
    assert.equal(whole.faux.getPendingResponseCount(), 0);
    assert.equal((nodes(whole.events, "twin_work")[0] as { checked?: boolean } | undefined)?.checked, false);
    const cut = killedAt(whole.dir, (e) => e.type === "problem.finished");
    const resumed = await demoResume({ dir: cut, bench: whole.bench, lines: { M2: createM2Line() }, lean: new DemoLean(liftAnswer), responses: [] });
    const [twinWork] = nodes(resumed.events, "twin_work") as Array<{ edgeId: string }>;
    assert.ok(ofType(resumed.events, "edge.status_changed").some((e) => e.data.edgeId === twinWork?.edgeId && e.data.to === "lean_checked"), "the edge passed on the check again");
    const updates = ofType(resumed.events, "node.updated").filter((e) => (e.data.patch as { edgeChecks?: number }).edgeChecks !== undefined).map((e) => [e.actor, e.data.patch]);
    assert.deepEqual(updates, [["line:M2", { checked: true, edgeChecks: 2 }]], "M2 rechecked it, once, and keeps the count in the twin's node");
  });

  it("a proof leaves everything as it was: no twin, no negation, the draft against the claim and the briefing without a word of a negation", { timeout: 60000 }, async () => {
    const draftPrompts: string[] = [];
    const proverPrompts: string[] = [];
    const FOUR = "-- step 1: zero is a right identity\nhave h_1 : 1 * n = n := by sorry\n-- step 2: commute\nhave h_2 : n + 0 = 0 + n := by sorry\nexact main_ok";
    const { events, faux } = await run([
      ...informal(PROOF),
      ((c: Context) => { draftPrompts.push(sessionPromptOf(c)); return draftOf(FOUR); }) as never,
      ((c: Context) => { proverPrompts.push(sessionPromptOf(c)); return check("exact bad"); }) as never,
      say("Notes."),
    ]);
    assert.equal(faux.getPendingResponseCount(), 0);
    assert.equal(nodes(events, "twin_work").length, 0);
    assert.equal(ofType(events, "edge.added").filter((e) => e.data.kind === "negation_of").length, 0);
    assert.equal(ofType(events, "claim.created").filter((e) => /¬/.test(String(e.data.statement))).length, 0);
    assert.match(draftPrompts[0] ?? "", /theorem target \(n : ℕ\) : n \+ 0 = n/);
    assert.match(draftPrompts[0] ?? "", /An informal proof, checked by 3 verifier passes/);
    assert.doesNotMatch(proverPrompts[0] ?? "", /negation|likely false/);
    assert.match(proverPrompts[0] ?? "", /An informal proof, checked by 3 verifier passes/);
    const [draft] = nodes(events, "m12_sketch");
    assert.equal(draft?.healthy, true);
    const decomposition = ofType(events, "edge.added").find((e) => e.data.kind === "decomposes_into");
    assert.equal(decomposition?.data.from, problemClaim(events), "the blueprint decomposes the problem's claim");
    // No impasse, and the journal's events are those of this run before the impasse record existed (a fixture taken then).
    assert.equal(ofType(events, "impasse.detected").length, 0);
    assert.equal(ofType(events, "attempt.started")[0]?.data.role, undefined);
    assert.deepEqual(events.map((e) => `${e.type} ${e.actor}${e.type === "node.recorded" ? ` ${e.data.kind}` : ""}`), PROOF_RUN_EVENTS);
  });

  it("the outer prover's refutation on the negation's file refutes the claim, only after the certifier replays it", { timeout: 60000 }, async () => {
    const { certifier: certify } = certifier();
    // The draft Lean refuses leaves the negation open; the outer session proves the negation of the claim's file.
    const { events, faux, result } = await run([...informal(DISPROOF), draftOf("exact bad"), check("exact neg_ok")], { certifier: certify });
    assert.equal(faux.getPendingResponseCount(), 0);
    const claim = problemClaim(events);
    const [attempt] = ofType(events, "attempt.started");
    assert.equal(attempt?.data.role, "refute");
    const fast = ofType(events, "validation.finished").find((v) => v.data.attemptId === attempt?.data.attemptId && v.data.method === "repl");
    assert.equal(fast?.data.claimId, claim);
    assert.equal(fast?.data.negation, true);
    assert.equal(fast?.data.verdict, "valid");
    assert.equal(fast?.data.problemId, ofType(events, "problem.registered")[0]?.data.problemId, "the refutation is the problem's");
    const replay = ofType(events, "validation.finished").find((v) => v.data.method === "kernel_replay" && v.data.claimId === claim && v.data.negation === true);
    const change = ofType(events, "claim.status_changed").find((e) => e.data.claimId === claim);
    assert.deepEqual(statusChanges(events, claim), ["refuted"]);
    assert.ok((change?.seq ?? 0) > (replay?.seq ?? Infinity), "refuted only after the certifier replayed the refutation");
    assert.equal(result.problems[0]?.outcome, "refuted");
  });

  it("a resumed run reads the impasse back: no second one, and the work stays on the negation", { timeout: 60000 }, async () => {
    const whole = await run([...informal(DISPROOF), draftOf("exact neg_ok")]);
    // Cut right after the impasse was journaled: the resumed run finds it.
    const cut = killedAt(whole.dir, whole.events.findIndex((e) => e.type === "impasse.detected") + 1);
    const draftPrompts: string[] = [];
    const resumed = await demoResume({
      dir: cut,
      bench: whole.bench,
      lines: { M12: createM12Line() },
      lean: new DemoLean(liftAnswer),
      responses: [((c: Context) => { draftPrompts.push(sessionPromptOf(c)); return draftOf("exact neg_ok"); }) as never] as never,
    });
    assert.equal(resumed.faux.getPendingResponseCount(), 0);
    assert.equal(ofType(resumed.events, "impasse.detected").length, 1, "the impasse is not reported again");
    assert.match(draftPrompts[0] ?? "", /theorem target [^\n]*¬/, "M12 drafts the negation, as the impasse says");
  });
});

/** The events of the proof run above, by type, actor and node kind, as the run wrote them before the impasse record existed (IS0): a run without an impasse is unchanged. */
const PROOF_RUN_EVENTS: readonly string[] = [
  "run.started orchestrator",
  "claim.created orchestrator",
  "problem.registered orchestrator",
  "tool_run.started orchestrator",
  "tool_run.finished orchestrator",
  "task.created orchestrator",
  "task.status_changed orchestrator",
  "child.started orchestrator",
  "model_call.finished line:informal",
  "model_call.finished line:informal",
  "model_call.finished line:informal",
  "model_call.finished line:informal",
  "node.recorded orchestrator informal_proof",
  "child.finished orchestrator",
  "node.recorded orchestrator formal_triage",
  "model_call.finished line:M12",
  "tool_run.started line:M12",
  "tool_run.finished line:M12",
  "tool_run.started line:M10",
  "tool_run.finished line:M10",
  "node.recorded line:M10 sorry_battery",
  "tool_run.started line:M12",
  "tool_run.finished line:M12",
  "tool_run.started line:M12",
  "tool_run.finished line:M12",
  "node.recorded line:M12 m12_sketch",
  "task.status_changed orchestrator",
  "claim.created line:M12",
  "claim.created line:M12",
  "edge.added line:M12",
  "claim.created line:M12",
  "tool_run.started orchestrator",
  "tool_run.finished orchestrator",
  "tool_run.started line:M12",
  "tool_run.finished line:M12",
  "validation.finished validator",
  "claim.status_changed orchestrator",
  "edge.status_changed line:M12",
  "node.updated line:M12",
  "attempt.started prover:p1",
  "attempt.charged prover:p1",
  "tool_run.started prover:p1",
  "tool_run.finished prover:p1",
  "validation.finished validator",
  "attempt.charged prover:p1",
  "lesson.recorded prover:p1",
  "attempt.finished prover:p1",
  "task.routed orchestrator",
  "task.status_changed orchestrator",
  "problem.finished orchestrator",
  "run.finished orchestrator",
];
