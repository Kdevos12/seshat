import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { HarnessEvent, ImpasseAction } from "@seshat/core";
import { INFORMAL_PROOF_KIND } from "@seshat/memory";
import { type Llm, withJson } from "@seshat/lines";
import { codeFor, type ComputeCode, type ComputeTool } from "@seshat/classical";
import { COUNTEREXAMPLE_CHECK_KIND, COUNTEREXAMPLE_TIMEOUT_SEC, counterexamplePrompt, revisePrompt, runInformalLoop, sameValue } from "../src/informal.ts";
import { fakeSage } from "./fixtures/fake-sage.ts";
import { check, demoRun, ofType, sageRegistry, say } from "./m0-helpers.ts";

/**
 * The model checks itself (plan change IS2, documentation/informal.md, "The model checks itself"): after `selfCheckAfter` wrong verdicts an acceptance
 * needs one more independent verifier pass, a `self_check` impasse; a disproof's counterexample is computed on the compute capability before it is
 * accepted, and values that disagree with the text refuse it. Scripted model, simulated compute, simulated Lean.
 */
const PROOF_A = "Proof A. Induct on n.";
const PROOF_B = "Proof B. Unfold addition.";
const PROOF_C = "Proof C. Zero is a right identity.";
const DISPROOF = "Direction: disproof\n\nCounterexample: n = 3. The left side is 3 and the right side is 4, so the statement fails.";
const json = (v: string, findings: string[] = v === "correct" ? ["The step holds."] : ["The approach fails."]) => JSON.stringify({ verdict: v, findings });
const program = (expected: Array<{ quantity: string; value: string | number | boolean }>, computable = true) =>
  JSON.stringify({ computable, reason: computable ? "a single number" : "the argument has no concrete object", program: computable ? "import json\nprint(json.dumps({'lhs': 3, 'rhs': 4, 'conclusion': False}))" : "", expected: computable ? expected : [] });
const STATED = [{ quantity: "lhs", value: 3 }, { quantity: "rhs", value: "4" }, { quantity: "conclusion", value: false }];

/** An `Llm` that answers from a script, recording each request. */
function scripted(answers: string[]) {
  const requests: Array<{ site?: string; prompt: string }> = [];
  const queue = [...answers];
  const llm: Llm = withJson(async (request) => {
    requests.push({ ...(request.site !== undefined ? { site: request.site } : {}), prompt: request.prompt });
    const text = queue.shift() ?? "";
    return { text, cost: { usd: 0, inputTokens: 0, outputTokens: 0 }, model: "m", modelCallId: `mc${requests.length}` };
  });
  return { llm, requests, left: () => queue.length };
}

/** A compute tool (`registryCompute`'s shape) that prints `stdout` (or fails with `fail`), recording the programs, their limits and its releases. */
function compute(stdout: string, fail?: string): ComputeTool & { programs: string[]; limits: number[]; released: number } {
  const tool = {
    capability: "compute.python",
    programs: [] as string[],
    limits: [] as number[],
    released: 0,
    run: async (code: ComputeCode, options: { timeoutSec: number }) => {
      tool.programs.push(codeFor(code, "compute.python") ?? "");
      tool.limits.push(options.timeoutSec);
      if (fail !== undefined) throw new Error(fail);
      return { stdout };
    },
    release: async () => {
      tool.released += 1;
    },
  };
  return tool;
}

const base = { statement: "(n : ℕ) : n + 0 = n", signal: new AbortController().signal, estimateUsd: 0.01 };

describe("the model checks itself: an extra pass after wrong verdicts (IS2)", () => {
  it("after two wrong verdicts, a text needs one more independent pass, reported once as a self_check impasse", async () => {
    const { llm, requests, left } = scripted([PROOF_A, json("wrong"), PROOF_B, json("wrong"), PROOF_C, json("correct"), json("correct")]);
    const reports: Array<{ kind: string; evidence: string[] }> = [];
    const outcome = await runInformalLoop({ ...base, llm, settings: { passes: 1, rounds: 4 }, impasse: (r) => { reports.push(r); return "redraft"; } });
    assert.equal(left(), 0);
    assert.equal(outcome.accepted, true);
    assert.equal(outcome.proof, PROOF_C);
    assert.equal(outcome.passes, 2);
    assert.equal(outcome.required, 2, "one more than the setting's one pass");
    assert.deepEqual(requests.map((r) => r.site), ["informal.generate", "informal.verify", "informal.generate", "informal.verify", "informal.generate", "informal.verify", "informal.verify"]);
    // The extra pass is a fresh call on the same text, with nothing of the earlier rounds or verdicts.
    assert.equal(requests[6]?.prompt, requests[5]?.prompt);
    assert.doesNotMatch(requests[6]?.prompt ?? "", /Proof A|Proof B|The approach fails/);
    assert.equal(reports.length, 1);
    assert.equal(reports[0]?.kind, "self_check");
    assert.match(reports[0]?.evidence[0] ?? "", /answered wrong 2 time\(s\)/);
  });

  it("a refusing extra pass blocks the acceptance, and the table's action is taken when no one journals it", async () => {
    const { llm } = scripted([PROOF_A, json("wrong"), PROOF_B, json("wrong"), PROOF_C, json("correct"), json("fixable", ["A gap in the step."])]);
    const outcome = await runInformalLoop({ ...base, llm, settings: { passes: 1, rounds: 3 } });
    assert.equal(outcome.accepted, false);
    assert.equal(outcome.stop, "rounds");
    assert.deepEqual(outcome.verdicts, ["wrong", "wrong", "correct", "fixable"]);
    assert.equal(outcome.required, 2);
  });

  it("asks a revision for a text that stands alone, so that the verifier reads no history", () => {
    const prompt = revisePrompt({ statement: base.statement, proof: PROOF_A, findings: ["A gap."] });
    assert.match(prompt, /a new reader sees only it, so do not mention the earlier version, the reader or what was fixed/);
  });

  it("asks nothing more with one wrong verdict, or with selfCheckAfter 0", async () => {
    const one = scripted([PROOF_A, json("wrong"), PROOF_B, json("correct")]);
    const reports: unknown[] = [];
    const impasse = (r: unknown): ImpasseAction => { reports.push(r); return "redraft"; };
    const once = await runInformalLoop({ ...base, llm: one.llm, settings: { passes: 1, rounds: 4 }, impasse });
    assert.equal(once.accepted, true);
    assert.equal(once.required, 1);
    const off = scripted([PROOF_A, json("wrong"), PROOF_B, json("wrong"), PROOF_C, json("correct")]);
    const never = await runInformalLoop({ ...base, llm: off.llm, settings: { passes: 1, rounds: 4, selfCheckAfter: 0 }, impasse });
    assert.equal(never.accepted, true);
    assert.equal(never.required, 1);
    assert.equal(reports.length, 0);
  });
});

describe("a disproof's counterexample, computed before its acceptance (IS2)", () => {
  it("refuses a counterexample whose computed values disagree with the text, as a wrong verdict the next generation is told of", async () => {
    const { llm, requests, left } = scripted([DISPROOF, json("correct"), program(STATED), PROOF_A, json("correct")]);
    const tool = compute('{"lhs": 3, "rhs": 3, "conclusion": true}\n');
    const outcome = await runInformalLoop({ ...base, llm, settings: { passes: 1, rounds: 2 }, compute: tool });
    assert.equal(left(), 0);
    assert.deepEqual(requests.map((r) => r.site), ["informal.generate", "informal.verify", "informal.counterexample", "informal.generate", "informal.verify"]);
    assert.equal(tool.programs.length, 1);
    assert.match(tool.programs[0] ?? "", /json\.dumps/);
    assert.deepEqual(tool.limits, [COUNTEREXAMPLE_TIMEOUT_SEC]);
    assert.equal(tool.released, 1, "its session is ended after the one call");
    // The call sees the statement and the disproof, and is told to compute from the definitions.
    assert.match(requests[2]?.prompt ?? "", /theorem target \(n : ℕ\) : n \+ 0 = n/);
    assert.match(requests[2]?.prompt ?? "", /Counterexample: n = 3/);
    assert.match(requests[2]?.prompt ?? "", /from the definitions in the Lean statement and not from the disproof's own claims/);
    assert.deepEqual(outcome.verdicts, ["correct", "wrong", "correct"]);
    const [refused] = outcome.checks ?? [];
    assert.equal(refused?.result, "disagree");
    assert.match(refused?.reason ?? "", /rhs: the text says 4, the program computed 3; conclusion: the text says false, the program computed true/);
    assert.match(requests[3]?.prompt ?? "", /An earlier approach failed: the counterexample's computed values disagree with the text/);
    // The proof that followed is accepted as a proof.
    assert.equal(outcome.accepted, true);
    assert.equal(outcome.direction, undefined);
  });

  it("accepts a counterexample whose computed values agree, with the check kept", async () => {
    const { llm, left } = scripted([DISPROOF, json("correct"), program(STATED)]);
    const outcome = await runInformalLoop({ ...base, llm, settings: { passes: 1, rounds: 2 }, compute: compute("computing...\n{'lhs': '3', 'rhs': '4', 'conclusion': 'False'}\n") });
    assert.equal(left(), 0);
    assert.equal(outcome.accepted, true);
    assert.equal(outcome.direction, "disproof");
    const [agreed, ...more] = outcome.checks ?? [];
    assert.equal(more.length, 0);
    assert.equal(agreed?.result, "agree");
    assert.equal(agreed?.tool, "compute.python");
    assert.deepEqual(agreed?.computed, { lhs: "3", rhs: "4", conclusion: "false" });
  });

  it("falls back to the verifier alone when the counterexample is not computable, the program fails, or the run has no compute tool", async () => {
    const notComputable = scripted([DISPROOF, json("correct"), program([], false)]);
    const unused = compute("{}");
    const a = await runInformalLoop({ ...base, llm: notComputable.llm, settings: { passes: 1, rounds: 1 }, compute: unused });
    assert.equal(a.accepted, true);
    assert.equal(a.checks?.[0]?.result, "not_computable");
    assert.match(a.checks?.[0]?.reason ?? "", /no concrete object/);
    assert.equal(unused.programs.length, 0, "nothing is run");
    const failing = scripted([DISPROOF, json("correct"), program(STATED)]);
    const b = await runInformalLoop({ ...base, llm: failing.llm, settings: { passes: 1, rounds: 1 }, compute: compute("", "the call timed out after 30 s") });
    assert.equal(b.accepted, true);
    assert.equal(b.checks?.[0]?.result, "failed");
    assert.match(b.checks?.[0]?.reason ?? "", /timed out/);
    const silent = scripted([DISPROOF, json("correct"), program(STATED)]);
    const c = await runInformalLoop({ ...base, llm: silent.llm, settings: { passes: 1, rounds: 1 }, compute: compute('{"lhs": 3}\n') });
    assert.equal(c.accepted, true);
    assert.equal(c.checks?.[0]?.result, "failed");
    assert.match(c.checks?.[0]?.reason ?? "", /did not compute rhs, conclusion/);
    const none = scripted([DISPROOF, json("correct")]);
    const d = await runInformalLoop({ ...base, llm: none.llm, settings: { passes: 1, rounds: 1 } });
    assert.equal(d.accepted, true);
    assert.equal(d.checks?.[0]?.result, "no_tool");
    assert.equal(none.requests.length, 2, "no counterexample call");
  });

  it("falls back to the verifier alone when the budget gate skips the counterexample check", async () => {
    const { llm, requests } = scripted([DISPROOF, json("correct")]);
    const tool = compute("{}");
    let asked = 0;
    const outcome = await runInformalLoop({
      ...base,
      llm,
      settings: { passes: 1, rounds: 1 },
      compute: tool,
      ask: async () => ({ action: ++asked < 2 ? "launch" : "skip", reason: "the estimate is over the rule's share" }),
    });
    // The verifier passed the disproof (its first verification is covered by the generation's ask); the optional computation was skipped by the gate,
    // which is no reason to annul it.
    assert.equal(asked, 2);
    assert.equal(outcome.accepted, true);
    assert.equal(outcome.stop, "accepted");
    assert.equal(outcome.direction, "disproof");
    assert.equal(requests.length, 2, "generate and verify; no counterexample call");
    assert.equal(tool.programs.length, 0);
    const [check] = outcome.checks ?? [];
    assert.equal(check?.result, "no_tool");
    assert.match(check?.reason ?? "", /budget gate skipped the counterexample check: the estimate is over the rule's share/);
  });

  it("asks for a program for the capability that answers: Python may import, Sage may not", () => {
    const python = counterexamplePrompt({ statement: base.statement, proof: DISPROOF, tool: "compute.python" });
    assert.match(python, /a program for compute\.python: Python 3, which may import/);
    const sage = counterexamplePrompt({ statement: base.statement, proof: DISPROOF, tool: "compute.sage" });
    assert.match(sage, /a program for compute\.sage: SageMath, in Python syntax, with no `import`/);
    // The conj58 check failed on `1 << v`: Sage's preparser had made the literal a Rational, and `&` met it.
    assert.match(sage, /preparser turns an integer literal into a Rational, so a bit mask written `1 << v` fails on `&`: write `int\(1\) << v`/);
    assert.match(sage, /print\(\{'name': str\(value\), \.\.\.\}\)/);
  });

  it("does not check a proof", async () => {
    const { llm, requests } = scripted([PROOF_A, json("correct")]);
    const tool = compute("{}");
    const outcome = await runInformalLoop({ ...base, llm, settings: { passes: 1, rounds: 1 }, compute: tool });
    assert.equal(outcome.accepted, true);
    assert.equal(outcome.checks, undefined);
    assert.equal(requests.length, 2);
    assert.equal(tool.programs.length, 0);
  });

  it("compares integers and fractions exactly, decimals closely, and the rest as text", () => {
    assert.ok(sameValue("4", " 4 "));
    assert.ok(sameValue("2/4", "1/2"));
    assert.ok(sameValue("True", "true"));
    assert.ok(sameValue("'K_4'", "K_4"));
    assert.ok(sameValue("0.30000000000000004", "0.3"));
    assert.ok(!sameValue("4", "5"));
    assert.ok(!sameValue("123456789012345678901", "123456789012345678902"));
    assert.ok(!sameValue("false", "true"));
  });
});

describe("in a run: the journal (IS2)", () => {
  const verdict = (v: string, findings: string[] = v === "correct" ? ["Both sides computed at n = 3."] : ["The approach fails."]) => say(JSON.stringify({ verdict: v, findings }));
  const failingProver = () => [check("exact bad"), say("Notes.")];
  const nodes = (events: readonly HarnessEvent[], kind: string) => ofType(events, "node.recorded").filter((e) => e.data.kind === kind).map((e) => ({ claimId: e.data.claimId, ...(e.data.data as Record<string, unknown>) }) as Record<string, unknown>);
  const sites = (events: readonly HarnessEvent[]) => ofType(events, "model_call.finished").filter((m) => String(m.data.site).startsWith("informal.")).map((m) => [m.data.site, m.data.role]);
  const claimOf = (events: readonly HarnessEvent[]) => ofType(events, "problem.registered")[0]?.data.claimId as string;

  it("journals the self_check impasse once, with its redraft, and the node records the passes the acceptance needed", async () => {
    const { events, faux } = await demoRun({
      config: { sessions: 1, informalFirst: { passes: 1 } },
      responses: [say(PROOF_A), verdict("wrong"), say(PROOF_B), verdict("wrong"), say(PROOF_C), verdict("correct"), verdict("correct"), ...failingProver()] as never,
    });
    assert.equal(faux.getPendingResponseCount(), 0);
    const claim = claimOf(events);
    const impasses = ofType(events, "impasse.detected");
    assert.deepEqual(impasses.map((e) => [e.data.kind, e.data.claimId, e.data.action]), [["self_check", claim, "redraft"]]);
    const [node] = nodes(events, INFORMAL_PROOF_KIND);
    assert.equal(node?.accepted, true);
    assert.equal(node?.required, 2);
    assert.equal(node?.passes, 2);
    assert.equal(ofType(events, "claim.status_changed").filter((e) => e.data.claimId === claim).length, 0);
  });

  it("computes the counterexample on the host's compute tool, by the verifier role, and records computed evidence with no status change", async () => {
    const sage = fakeSage("0.9.5", (code) => (code.includes("json.dumps") ? '{"lhs": 3, "rhs": 4, "conclusion": false}\n' : undefined));
    const { events, faux } = await demoRun({
      config: { sessions: 1, informalFirst: { passes: 1 }, roles: { verifier: { model: "faux/verifier" } } },
      extraModels: ["verifier"],
      registry: sageRegistry(sage),
      responses: [say(DISPROOF), verdict("correct"), say(program(STATED)), ...failingProver()] as never,
    });
    assert.equal(faux.getPendingResponseCount(), 0);
    const claim = claimOf(events);
    assert.deepEqual(sites(events), [["informal.generate", undefined], ["informal.verify", "verifier"], ["informal.counterexample", "verifier"]]);
    // The program ran once on compute.sage, a tool run of the journal.
    const runs = ofType(events, "tool_run.started").filter((e) => e.data.capability === "compute.sage");
    assert.equal(runs.length, 1);
    const [evidence, ...more] = nodes(events, COUNTEREXAMPLE_CHECK_KIND);
    assert.equal(more.length, 0);
    assert.equal(evidence?.claimId, claim);
    assert.equal(evidence?.result, "agree");
    assert.equal(evidence?.trust, "computed");
    assert.equal(evidence?.tool, "compute.sage");
    assert.equal(evidence?.informalNodeId, ofType(events, "node.recorded").find((e) => e.data.kind === INFORMAL_PROOF_KIND)?.data.nodeId);
    assert.equal(nodes(events, INFORMAL_PROOF_KIND)[0]?.accepted, true);
    // Evidence, never a status: the claim is not touched, and no edge or validation came from the computation.
    assert.equal(ofType(events, "claim.status_changed").filter((e) => e.data.claimId === claim).length, 0);
  });
});
