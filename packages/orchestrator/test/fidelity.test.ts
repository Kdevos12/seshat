import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { Journal, readEvents, statementIdV0 } from "@seshat/core";
import { MemoryStore } from "@seshat/memory";
import { fidelitySignals, intakeStep } from "../src/intake.ts";
import { check, demoAnswer, demoRun, DemoLean, ofType, say } from "./m0-helpers.ts";
import { consortium, ended } from "./turns-helpers.ts";

/**
 * The formal statement may not say what was meant (plan change IS9, Ruling 49, documentation/scheduler.md, "Impasses"): at intake, a back-translation
 * of the Lean statement is judged against its source text, and the small-instance probe (`plausible`, the test lemmas, vacuity) is read as a fidelity
 * signal. A mismatch is a `fidelity` impasse, `ask` under consortium and a warning otherwise; it never stops a signed statement and never changes a
 * claim's status.
 */

const FILE = `import FormalConjectures.Util.ProblemImports

namespace Demo

/-- For every positive natural number, adding zero changes nothing. -/
@[category research solved, AMS 11]
theorem add_zero_demo (n : ℕ) (h : 0 < n) : n + 0 = n := by
  sorry

end Demo
`;
const NO_DOC = FILE.replace("/-- For every positive natural number, adding zero changes nothing. -/\n", "");
const reading = (text: string) => say(JSON.stringify({ reading: text }));
const verdict = (v: string, reason?: string) => say(JSON.stringify({ verdict: v, ...(reason !== undefined ? { reason } : {}) }));

/** The simulated Lean without the triviality probe: `first | rfl | ...` does not close the statement. */
const noTrivial = new DemoLean((code) => {
  if (code.includes("induction_triviality_probe")) return { messages: [{ severity: "error", pos: { line: 1, column: 0 }, text: "unsolved goals" }] };
  return demoAnswer(code);
});

describe("what the small-instance probe flags (IS9)", () => {
  it("reads a vacuous statement, a plausible counterexample and a refuted first case; a pass settles nothing", () => {
    assert.deepEqual(
      fidelitySignals([
        { check: "vacuity", result: "vacuous", detail: "Lean proved that no values satisfy the hypotheses" },
        { check: "plausible", result: "counterexample", detail: "n = 0" },
        { check: "test_lemmas", result: "failed", detail: "Lean's decide refutes the statement on case 3" },
      ]),
      [
        "the statement is vacuous: Lean proved that no values satisfy the hypotheses",
        "plausible found a counterexample: n = 0",
        "the first cases refute the statement: Lean's decide refutes the statement on case 3",
      ],
    );
    assert.deepEqual(fidelitySignals([{ check: "plausible", result: "no_counterexample" }, { check: "test_lemmas", result: "passed" }]), []);
  });
});

describe("the fidelity review in a run (IS9)", () => {
  it("flags a back-translation the judge rejects, as ask, and the run goes on; no status changes", { timeout: 60000 }, async () => {
    const responses = [reading("For every n, n + 0 = 0."), verdict("differs", "the source says n + 0 = n"), check("exact trivial_proof")];
    const run = await demoRun({ file: FILE, lean: noTrivial, config: { intake: { fidelity: true } }, responses });
    const impasses = ofType(run.events, "impasse.detected");
    assert.equal(impasses.length, 1);
    assert.deepEqual([impasses[0]?.data.kind, impasses[0]?.data.action], ["fidelity", "ask"]);
    const evidence = impasses[0]?.data.evidence.join("; ") ?? "";
    assert.match(evidence, /the back-translation differs the source: the source says n \+ 0 = n/);
    assert.match(evidence, /the statement was read as: For every n, n \+ 0 = 0\./);
    // Both calls are the run's, at the fidelity sites; nothing is a verdict.
    const sites = ofType(run.events, "model_call.finished").map((e) => e.data.site).filter((s) => s !== undefined && s.startsWith("fidelity."));
    assert.deepEqual(sites, ["fidelity.back", "fidelity.review"]);
    assert.ok(ofType(run.events, "claim.status_changed").every((e) => e.data.to === "computed"), "the impasse changes no status; the prover's candidate makes the claim computed");
    assert.equal(ofType(run.events, "problem.finished")[0]?.data.outcome, "candidate", "the problem is worked on; the impasse only asks");
  });

  it("asks the team under consortium: the turn stops at the fidelity breakpoint before any session", { timeout: 60000 }, async () => {
    const responses = [reading("For every n, n + 0 = 0."), verdict("differs")];
    const run = await demoRun({ file: FILE, lean: noTrivial, config: { intake: { fidelity: true }, consortium: consortium() }, responses });
    const turn = ended(run.events);
    assert.equal(turn.data.reason, "impasse");
    assert.equal(turn.data.breakpoint?.kind, "fidelity");
    assert.equal(ofType(run.events, "attempt.started").length, 0, "no paid session began");
    assert.equal(ofType(run.events, "problem.finished").length, 0, "the problem waits for the team; the statement is not stopped");
    assert.equal(run.faux.state.callCount, 2, "the back-translation and the judge, and nothing more");
  });

  it("writes no impasse when the judge says faithful", { timeout: 60000 }, async () => {
    const responses = [reading("For every positive n, n + 0 = n."), verdict("faithful"), check("exact trivial_proof")];
    const run = await demoRun({ file: FILE, lean: noTrivial, config: { intake: { fidelity: true } }, responses });
    assert.equal(ofType(run.events, "impasse.detected").length, 0);
    assert.equal(ofType(run.events, "problem.finished")[0]?.data.outcome, "candidate");
  });

  it("flags a plausible counterexample without any model call, and goes on", { timeout: 60000 }, async () => {
    const counterexample = new DemoLean((code) => {
      if (code.includes("plausible")) return { messages: [{ severity: "error", pos: { line: 1, column: 0 }, text: "Found a counterexample! n = 0" }] };
      if (code.includes("induction_triviality_probe")) return { messages: [{ severity: "error", pos: { line: 1, column: 0 }, text: "unsolved goals" }] };
      return demoAnswer(code);
    });
    const run = await demoRun({ file: NO_DOC, lean: counterexample, config: { intake: { fidelity: true } }, responses: [check("bad"), say("NOTES")] });
    const impasses = ofType(run.events, "impasse.detected");
    assert.equal(impasses.length, 1);
    assert.deepEqual([impasses[0]?.data.kind, impasses[0]?.data.action], ["fidelity", "ask"]);
    assert.match(impasses[0]?.data.evidence.join("; ") ?? "", /plausible found a counterexample: n = 0/);
    assert.equal(ofType(run.events, "model_call.finished").filter((e) => e.data.site === "fidelity.back").length, 0, "no source text, no back-translation");
    assert.equal(ofType(run.events, "claim.status_changed").length, 0);
  });
});

describe("the first cases at the intake (IS9)", () => {
  it("flags a statement the test lemmas refute at case 3", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mh-fidelity-"));
    const journal = Journal.open(dir, "run_1");
    try {
      journal.emit("run.started", { runId: "run_1", benchId: "b", host: "test", config: {} } as never, "orchestrator");
      journal.emit("claim.created", { claimId: "clm_1", statementId: statementIdV0("(n : ℕ) : n + 0 = n"), statement: "(n : ℕ) : n + 0 = n", origin: "test", status: "open" }, "test");
      journal.emit("problem.registered", { problemId: "P1", claimId: "clm_1", target: "T", source: { repo: "r", rev: "x", path: "p", line: 1 }, domain: [] }, "orchestrator");
      const memory = new MemoryStore({ journal, blobs: undefined as never });
      const error = new DemoLean(() => ({ messages: [{ severity: "error" as const, pos: { line: 1, column: 0 }, text: "unsolved goals" }] }));
      const step = await intakeStep({
        config: { fidelity: true },
        private: false,
        journal,
        memory,
        registry: {} as never,
        llm: {} as never,
        checker: error,
        problemId: "P1",
        claimId: "clm_1",
        statement: "(n : ℕ) : n + 0 = n",
        header: "",
        testLemmas: { result: "failed", tried: 4, failedAt: 3 },
      });
      assert.ok(step.fidelity !== undefined);
      assert.match(step.fidelity.evidence.join("; "), /the first cases refute the statement: Lean's decide refutes the statement on case 3/);
      assert.deepEqual([step.breakpoint?.reason, step.breakpoint?.kind], ["impasse", "fidelity"]);
      const impasses = readEvents(join(dir, "journal.jsonl")).filter((e) => e.type === "impasse.detected");
      assert.equal(impasses.length, 1);
      assert.deepEqual([impasses[0]?.data.kind, impasses[0]?.data.action], ["fidelity", "ask"]);
      assert.equal(journal.projection.claim("clm_1")?.status, "open");
    } finally {
      journal.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
