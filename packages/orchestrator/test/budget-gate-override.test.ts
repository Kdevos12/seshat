import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { Journal, statementIdV0 } from "@seshat/core";
import type { Decide, Decision } from "@seshat/lines";
import type { FrontierEntry } from "@seshat/memory";
import { gateSettings } from "@seshat/scheduler";
import { BudgetGate, Ledger, MAX_OVERRIDES } from "../src/index.ts";

function open(): Journal {
  const journal = Journal.open(mkdtempSync(join(tmpdir(), "mh-gate-override-")), "run_1");
  journal.emit("claim.created", { claimId: "clm_1", statementId: statementIdV0(": True"), statement: ": True", origin: "test", status: "open" }, "test");
  journal.emit("problem.registered", { problemId: "P1", claimId: "clm_1", target: "T", source: { repo: "r", rev: "x", path: "p", line: 1 }, domain: [] }, "orchestrator");
  return journal;
}

/** A decide that answers `launch` every time, writing the decision as `decide` does. */
function launching(journal: Journal): Decide {
  let n = 0;
  return {
    backendFor: () => "llm",
    async decide(request): Promise<Decision> {
      n += 1;
      const decisionId = `dec_${n}`;
      journal.emit(
        "decision.made",
        { decisionId, key: `k${n}`, line: "gate", problemId: "P1", claimId: "clm_1", site: request.site, backend: "llm", requested: "llm", model: "m", type: "choice", labels: ["launch", "skip"], requestHash: "r", stateHash: `s${n}`, answer: "launch", probabilities: { launch: 1, skip: 0 }, costUsd: 0, modelCallIds: [] },
        "orchestrator",
      );
      return { answer: "launch", probabilities: { launch: 1, skip: 0 }, backend: "llm", requested: "llm", model: "m", costUsd: 0, decisionId, replayed: false };
    },
  };
}

const entry = (id: string, seq: number): FrontierEntry => ({ kind: "subclaim", id, statement: id, seq, provenance: { kind: "claim" } as unknown as FrontierEntry["provenance"], evidence: false });

function gateWith(journal: Journal, frontier: FrontierEntry[]): BudgetGate {
  return new BudgetGate({
    settings: gateSettings({ floor: 0 }),
    journal,
    problemId: "P1",
    claimId: "clm_1",
    ledger: new Ledger(5).child(5),
    seed: "unit",
    rung: () => 0,
    attemptIds: () => [],
    frontierEntries: () => frontier,
    decide: launching(journal),
    log: () => {},
  });
}

/** A tie the rule skips: the threshold is 0.25 x 5 x 0.1 = 0.125 and the estimate 0.13 is over it, within the margin. */
const tie = { site: "task" as const, estimateUsd: 0.13, pSuccess: 0.1 };
const overrides = (journal: Journal) => journal.projection.impasses("P1").filter((r) => r.data.kind === "gate_override");

describe("the model's launch against the rule's skip (IS8)", () => {
  it("is refused when nothing changed in the frontier: the rule's skip stands, with no impasse", async () => {
    const journal = open();
    try {
      const answer = await gateWith(journal, []).ask(tie);
      assert.deepEqual([answer.action, answer.by], ["skip", "rule"]);
      assert.match(answer.reason, /the rule's skip stands: no Lean progress and no new frontier entry since the last skip/);
      assert.equal(overrides(journal).length, 0);
    } finally {
      journal.close();
    }
  });

  it("is accepted after real progress, journaled as a gate_override impasse with the table's action; the third without progress is refused", async () => {
    const journal = open();
    try {
      const frontier = [entry("aux_one", 1)];
      const gate = gateWith(journal, frontier);
      const first = await gate.ask({ ...tie, taskId: "t1" });
      assert.deepEqual([first.action, first.by], ["launch", "decide"]);
      const second = await gate.ask({ ...tie, taskId: "t2" });
      assert.deepEqual([second.action, second.by], ["launch", "decide"]);
      assert.equal(MAX_OVERRIDES, 2);
      const rows = overrides(journal);
      assert.equal(rows.length, 2, "each accepted override is its own record");
      assert.deepEqual(rows.map((r) => [r.data.action, r.data.claimId]), [["stop_session", "clm_1"], ["stop_session", "clm_1"]]);
      assert.match(rows[0]?.data.evidence[0] ?? "", /override by decision dec_1/);
      const third = await gate.ask({ ...tie, taskId: "t3" });
      assert.deepEqual([third.action, third.by], ["skip", "rule"]);
      assert.match(third.reason, /2 overrides since the last Lean progress: the next is refused/);
      assert.equal(overrides(journal).length, 2);
      // Real progress after that: an entry newer than the refusal's skip, and the override is accepted again.
      frontier.push(entry("aux_two", 1_000_000));
      const after = await gate.ask({ ...tie, taskId: "t4" });
      assert.deepEqual([after.action, after.by], ["launch", "decide"]);
      assert.equal(overrides(journal).length, 3);
    } finally {
      journal.close();
    }
  });

  it("leaves a rule launch as it was: no decide, no impasse, the same row", async () => {
    const journal = open();
    try {
      const gate = gateWith(journal, []);
      const answer = await gate.ask({ site: "task", estimateUsd: 0.05, pSuccess: 0.1 });
      assert.deepEqual([answer.action, answer.by], ["launch", "rule"]);
      assert.equal(journal.projection.decisions().length, 0, "a launch the rule makes outside the margin asks nothing, and its row says so");
      assert.equal(journal.projection.impasses("P1").length, 0);
      assert.match(journal.projection.gates()[0]?.data.reason ?? "", /is within/);
    } finally {
      journal.close();
    }
  });
});
