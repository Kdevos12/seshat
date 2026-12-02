import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { CertificationResult, HarnessEvent, LeanCertifier } from "@seshat/core";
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

async function run(responses: unknown[], o: { certifier?: LeanCertifier; log?: (line: string) => void } = {}) {
  return await demoRun({
    lines: { M12: createM12Line() },
    config: {
      lines: ["M12"], provers: 1, sessions: 1, informalFirst: {}, triage: true, longProof: {},
      lineOptions: { M12: { blueprints: true, refine: false, holeSessions: 1, rounds: 1, ageRatio: 1, weightRatio: 0, maxInnerTasks: 0 } },
    },
    lean: new DemoLean(liftAnswer),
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
    // The outer session is stopped: the graph refutes the claim.
    assert.ok(logs.some((l) => /the graph refutes the claim \(candidate\)/.test(l)), logs.join("\n"));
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
    assert.match(proverPrompts[0] ?? "", /found this statement likely false\. What to prove is its negation, the claim/);
    assert.ok((proverPrompts[0] ?? "").includes(twin?.negationId ?? "none"));
    assert.doesNotMatch(proverPrompts[0] ?? "", /Lemmas of your sketch/);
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
  });
});
