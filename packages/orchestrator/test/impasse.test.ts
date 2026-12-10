import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { IMPASSE_KINDS, Journal, readEvents, statementIdV0 } from "@seshat/core";
import { MemoryStore } from "@seshat/memory";
import { IMPASSE_POLICY, impasseAction } from "@seshat/scheduler";
import { buildReport, renderDigest, renderRunReport, reportImpasse } from "../src/index.ts";

/**
 * The impasse record and its policy (plan change IS0, documentation/scheduler.md, "Impasses"): one journal event, one table, one helper that journals
 * an occurrence once and gives a resumed run the action already taken. No impasse changes a claim's status.
 */
function open(dir = mkdtempSync(join(tmpdir(), "mh-impasse-"))): { dir: string; journal: Journal } {
  const journal = Journal.open(dir, "run_1");
  if (journal.projection.problem("P1") === undefined) {
    journal.emit("run.started", { runId: "run_1", benchId: "b", host: "test", config: {} } as never, "orchestrator");
    journal.emit("claim.created", { claimId: "clm_1", statementId: statementIdV0(": True"), statement: ": True", origin: "test", status: "open" }, "test");
    journal.emit("problem.registered", { problemId: "P1", claimId: "clm_1", target: "T", source: { repo: "r", rev: "x", path: "p", line: 1 }, domain: [] }, "orchestrator");
  }
  return { dir, journal };
}

const report = { problemId: "P1", claimId: "clm_1", kind: "false_target" as const, evidence: ["an accepted informal disproof", "the twin's negation_of edge is lean_checked"] };

describe("the impasse policy table", () => {
  it("has one row for every kind, and asks the team only under consortium where it says so", () => {
    assert.deepEqual(Object.keys(IMPASSE_POLICY).sort(), [...IMPASSE_KINDS].sort());
    assert.equal(impasseAction("false_target"), "redirect");
    assert.equal(impasseAction("false_target", { human: true }), "redirect", "a false target is redirected with or without a team");
    assert.equal(impasseAction("plateau"), "stop_problem");
    assert.equal(impasseAction("plateau", { human: true }), "ask");
    assert.equal(impasseAction("oscillation", { human: true }), "stop_session");
    assert.equal(impasseAction("fidelity"), "ask");
  });
});

describe("impasse.detected", () => {
  it("is the orchestrator's, about a known problem and claim, of a known kind and action, with evidence", () => {
    const { dir, journal } = open();
    try {
      const data = { problemId: "P1", claimId: "clm_1", kind: "false_target" as const, evidence: ["x"], action: "redirect" as const };
      assert.throws(() => journal.emit("impasse.detected", data, "line:M12"), /written by the orchestrator only/);
      assert.throws(() => journal.emit("impasse.detected", { ...data, problemId: "P9" }, "orchestrator"), /unknown problem P9/);
      assert.throws(() => journal.emit("impasse.detected", { ...data, claimId: "clm_9" }, "orchestrator"), /unknown claim clm_9/);
      assert.throws(() => journal.emit("impasse.detected", { ...data, kind: "boredom" as never }, "orchestrator"), /unknown kind/);
      assert.throws(() => journal.emit("impasse.detected", { ...data, action: "retry" as never }, "orchestrator"), /unknown action/);
      assert.throws(() => journal.emit("impasse.detected", { ...data, evidence: [] }, "orchestrator"), /evidence/);
      journal.emit("impasse.detected", data, "orchestrator");
      assert.deepEqual(journal.projection.impasses("P1").map((r) => r.data), [data]);
      assert.deepEqual(new MemoryStore({ journal, blobs: undefined as never }).impasses("P1"), [data], "a line reads it through the memory");
      assert.equal(journal.projection.claim("clm_1")?.status, "open", "an impasse changes no claim");
    } finally {
      journal.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("reportImpasse", () => {
  it("journals an occurrence once, and a resumed run reads back the action already taken", () => {
    const first = open();
    const logs: string[] = [];
    try {
      assert.deepEqual(reportImpasse(first.journal, report, { log: (l) => logs.push(l) }), { action: "redirect", fresh: true });
      assert.deepEqual(reportImpasse(first.journal, report), { action: "redirect", fresh: false }, "the same occurrence again: nothing new");
      assert.match(logs[0] ?? "", /impasse false_target on claim clm_1: redirect/);
    } finally {
      first.journal.close();
    }
    // The process ends; the next one opens the same journal, as a resumed run does.
    const again = open(first.dir);
    try {
      assert.deepEqual(reportImpasse(again.journal, report), { action: "redirect", fresh: false });
      // Another kind on the same problem is another occurrence; under consortium its action is the team's.
      assert.deepEqual(reportImpasse(again.journal, { problemId: "P1", kind: "plateau", evidence: ["no Lean progress"] }, { human: true }), { action: "ask", fresh: true });
      const events = readEvents(join(first.dir, "journal.jsonl")).filter((e) => e.type === "impasse.detected");
      assert.equal(events.length, 2);
      assert.equal(again.journal.projection.claim("clm_1")?.status, "open");
    } finally {
      again.journal.close();
      rmSync(first.dir, { recursive: true, force: true });
    }
  });

  it("is listed by harness report and the campaign digest", () => {
    const { dir, journal } = open();
    try {
      reportImpasse(journal, report);
      const events = readEvents(join(dir, "journal.jsonl"));
      const built = buildReport(events);
      assert.equal(built.impasses?.length, 1);
      const text = renderRunReport(built);
      assert.match(text, /Impasses \(1\), each a scheduling decision and never a status:\n- P1: false_target on claim clm_1, action redirect \(an accepted informal disproof; and 1 more\)/);
      const digest = renderDigest(events, journal.projection, { state: "working" });
      assert.match(digest, /## Impasses\n\n- P1: false_target on claim clm_1, action redirect/);
      // A run without one has neither section.
      const none = open();
      try {
        const plain = readEvents(join(none.dir, "journal.jsonl"));
        assert.doesNotMatch(renderRunReport(buildReport(plain)), /Impasses/);
        assert.doesNotMatch(renderDigest(plain, none.journal.projection, { state: "working" }), /Impasses/);
      } finally {
        none.journal.close();
        rmSync(none.dir, { recursive: true, force: true });
      }
    } finally {
      journal.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
