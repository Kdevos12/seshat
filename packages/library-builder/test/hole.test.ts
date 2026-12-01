import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { type AgentSettings, cliReport, HOLE_FILE, type HoleJobFile, type HoleJudgement, holeGate, renderHolePrompt, reportsCost, runHoleJob } from "../src/index.ts";

const FAKE_HOLE = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "fake-hole-agent.mjs");

/** A hole's file as the orchestrator writes it: a header, a given lemma with `sorry`, the lemma with its proof between the markers. */
const TEXT = `import Mathlib

-- An informal step, as a quoted note:
-- > two commutes with n
-- HARNESS:AUX:BEGIN (auxiliary lemmas go between this line and HARNESS:AUX:END)
lemma aux_left (n : ℕ) : 0 + n = n := by
  sorry
-- HARNESS:AUX:END
theorem aux_hard (n : ℕ) : n + 2 = 2 + n := by
  -- HARNESS:PROOF:BEGIN
  sorry
  -- HARNESS:PROOF:END
`;
const start = TEXT.indexOf("-- HARNESS:PROOF:BEGIN\n") + "-- HARNESS:PROOF:BEGIN\n".length;
const FILE: HoleJobFile = { text: TEXT, body: { start, end: TEXT.indexOf("\n  -- HARNESS:PROOF:END") } };

function settings(scenario: string, extra: Record<string, string> = {}, acp = false): AgentSettings {
  return {
    agent: "opencode",
    ...(acp ? { transport: "acp" as const } : {}),
    command: [process.execPath, FAKE_HOLE, ...(acp ? ["--acp"] : [])],
    unsandboxed: true,
    env: { FAKE_SCENARIO: scenario, ...extra },
  };
}

/** A judge that stands in for `validate`: `hole_ok` is accepted, anything else refused with Lean's first error. */
function judge(): { calls: string[]; judge: (body: string) => Promise<HoleJudgement> } {
  const calls: string[] = [];
  return {
    calls,
    judge: async (body) => {
      calls.push(body);
      return body.includes("hole_ok") ? { accepted: true } : { accepted: false, error: "unknown identifier 'bad'" };
    },
  };
}

const scratch = () => mkdtempSync(join(tmpdir(), "mh-hole-"));

describe("the job hole of the coding-agent builder (EA3)", () => {
  it("hands the file to a CLI agent, lets the proof through the gate and asks the judge once", { timeout: 30000 }, async () => {
    const j = judge();
    const result = await runHoleJob({ settings: settings("prove"), file: FILE, name: "aux_hard", judge: j.judge });
    assert.equal(result.status, "accepted", result.reason);
    assert.deepEqual(j.calls, ["  exact hole_ok"]);
    assert.equal(result.body, "  exact hole_ok");
    assert.deepEqual([result.rounds, result.transport, result.agent, result.unmetered, result.usd], [1, "cli", "opencode", true, undefined]);
    assert.match(result.lastMessage ?? "", /I replaced the proof/);
  });

  it("refuses before the judge a proof that also edits another declaration, or another file", { timeout: 30000 }, async () => {
    for (const scenario of ["edit_other", "extra_file"]) {
      const j = judge();
      const result = await runHoleJob({ settings: settings(scenario), file: FILE, name: "aux_hard", judge: j.judge });
      assert.equal(result.status, "refused", scenario);
      assert.deepEqual(j.calls, [], `${scenario}: the judge is not asked`);
      assert.match(result.reason, scenario === "edit_other" ? /outside the proof of the lemma/ : /files other than SeshatHole\.lean: Notes\.lean/);
    }
  });

  it("over ACP sends a refused proof back once with Lean's first error, and accepts the second", { timeout: 30000 }, async () => {
    const dir = scratch();
    try {
      const logFile = join(dir, "prompts.jsonl");
      const j = judge();
      const result = await runHoleJob({ settings: settings("prove", { FAKE_PROOFS: "exact bad|exact hole_ok", FAKE_LOG: logFile, FAKE_COST: "0.05" }, true), file: FILE, name: "aux_hard", judge: j.judge });
      assert.equal(result.status, "accepted", result.reason);
      assert.deepEqual(j.calls, ["  exact bad", "  exact hole_ok"]);
      assert.equal(result.rounds, 2);
      const prompts = readFileSync(logFile, "utf8").trim().split("\n").map((l) => JSON.parse(l) as string);
      assert.equal(prompts.length, 2);
      assert.equal(prompts[0], renderHolePrompt("aux_hard", 2));
      assert.match(prompts[1] ?? "", /Your proof of aux_hard was refused: unknown identifier 'bad'/);
      // The agent's reported cost is the job's: the last cumulative value.
      assert.deepEqual([result.usd, result.unmetered, result.acp?.prompts], [0.1, false, 2]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("asks the judge once for a proof whose check was still running when the time limit came", { timeout: 30000 }, async () => {
    const calls: string[] = [];
    const slow = async (body: string): Promise<HoleJudgement> => {
      calls.push(body);
      await new Promise((r) => setTimeout(r, 1500));
      return { accepted: false, error: "unknown identifier 'bad'" };
    };
    const result = await runHoleJob({ settings: settings("prove", { FAKE_PROOFS: "exact bad|exact hole_ok" }, true), file: FILE, name: "aux_hard", judge: slow, timeoutSec: 1 });
    assert.deepEqual(calls, ["  exact bad"], "the check in flight is awaited, not asked again");
    assert.equal(result.status, "refused");
    assert.equal(result.rounds, 1);
  });

  it("stops at rounds, and keeps the agent's last message when no proof came", { timeout: 30000 }, async () => {
    const j = judge();
    const result = await runHoleJob({ settings: settings("nothing", {}, true), file: FILE, name: "aux_hard", judge: j.judge, rounds: 2 });
    assert.equal(result.status, "refused");
    assert.equal(result.reason, "the agent changed nothing");
    assert.equal(result.rounds, 2);
    assert.deepEqual(j.calls, []);
    assert.match(result.lastMessage ?? "", /^I could not close the bound/);
    assert.equal(result.unmetered, true);
    // One round: no follow-up.
    const once = await runHoleJob({ settings: settings("prove", { FAKE_PROOFS: "exact bad" }, true), file: FILE, name: "aux_hard", judge: judge().judge, rounds: 1 });
    assert.deepEqual([once.status, once.rounds, once.reason], ["refused", 1, "unknown identifier 'bad'"]);
  });

  it("reads Claude Code's result event for the cost, and refuses an unsandboxed agent that does not say so", { timeout: 30000 }, async () => {
    const result = await runHoleJob({ settings: settings("prove", { FAKE_COST: "0.25" }), file: FILE, name: "aux_hard", judge: judge().judge });
    assert.deepEqual([result.status, result.usd, result.unmetered], ["accepted", 0.25, false]);
    assert.deepEqual(cliReport('noise\n{"type":"result","result":"done","total_cost_usd":1.5}\n'), { usd: 1.5, message: "done" });
    const refused = await runHoleJob({ settings: { agent: "codex" }, file: FILE, name: "aux_hard", judge: judge().judge });
    assert.equal(refused.status, "failed");
    assert.match(refused.reason, /needs a sandbox command/);
    assert.equal(reportsCost({ agent: "claude-code" }), true);
    assert.equal(reportsCost({ agent: "claude-code", transport: "acp" }), false);
    assert.equal(reportsCost({ agent: "codex" }), false);
    assert.equal(reportsCost({ agent: "claude-code", command: "claude -p" }), false);
  });

  it("gates by bytes: only the text between the proof markers may change, and the token screen reads it", () => {
    const edit = (text: string) => [{ status: "M" as const, path: HOLE_FILE, content: Buffer.from(text) }];
    const proved = TEXT.replace("  sorry\n  -- HARNESS:PROOF:END", "  simp\n  omega\n  -- HARNESS:PROOF:END");
    assert.deepEqual(holeGate(FILE, edit(proved)), { ok: true, body: "  simp\n  omega" });
    assert.equal(holeGate(FILE, []).ok, false);
    assert.match((holeGate(FILE, edit(proved.replace("import Mathlib", "import Mathlib\nimport Lean"))) as { reason: string }).reason, /outside the proof/);
    assert.match((holeGate(FILE, edit(proved.replace("> two commutes", "> three commutes"))) as { reason: string }).reason, /outside the proof/);
    assert.match((holeGate(FILE, edit(TEXT.replace("  sorry\n  -- HARNESS:PROOF:END", "  native_decide\n  -- HARNESS:PROOF:END"))) as { reason: string }).reason, /token screen refuses/);
    assert.match((holeGate(FILE, edit(TEXT)) as { reason: string }).reason, /token screen refuses the proof: proof: 'sorry' is not allowed/);
    // The file replaced by a link, renamed, or joined by another file: refused whatever the bytes say.
    assert.match((holeGate(FILE, [{ status: "T", path: HOLE_FILE }]) as { reason: string }).reason, /no longer a regular text file/);
    assert.match((holeGate(FILE, [{ status: "D", path: HOLE_FILE }, { status: "A", path: "Other.lean", content: Buffer.from(proved) }]) as { reason: string }).reason, /files other than/);
    assert.match((holeGate(FILE, [{ status: "A", path: "../escape.lean", content: Buffer.from("x") }, ...edit(proved)]) as { reason: string }).reason, /files other than/);
    assert.match((holeGate(FILE, edit(TEXT.replace("  sorry\n  -- HARNESS:PROOF:END", "  simp\n  -- HARNESS:PROOF:END\n  -- HARNESS:PROOF:END"))) as { reason: string }).reason, /marker/);
  });
});
