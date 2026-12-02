import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Type } from "@earendil-works/pi-ai";
import type { ImpasseKind, Submission, ValidationReport } from "@seshat/core";
import { Ledger } from "../src/budget.ts";
import type { Workbench } from "../src/problem.ts";
import { REFUSED_CHECKS_STOP, refusedRuleNotice, runSession, SUBMIT_NOW, TURNS_BEFORE_CHECK } from "../src/session.ts";
import { call, check, demoRun, fauxModels, ofType, say } from "./m0-helpers.ts";

/**
 * Refused checks (plan change IS5, documentation/m0-loop.md, "Refused checks"): a check the harness refuses before Lean runs it is no check. Two in a row and
 * the session is told the rule, once; a third in a row ends the session as `refused_checks`, a `refused_checks` impasse whose action is `stop_session`.
 */
const RULE = "aux: only theorem, lemma, def and abbrev are allowed here, found 'import'";
const report = (refused: boolean): ValidationReport => ({
  verdict: "invalid",
  method: "repl",
  reasons: refused ? [RULE] : [],
  axioms: [],
  messages: refused ? [] : [{ severity: "error", pos: { line: 1, column: 0 }, text: "boom" }],
  sorries: [],
  checked: "theorem t : True := by\n  bad\n",
  submissionHash: "h",
  editsOutsideRegions: false,
  holes: false,
  ...(refused ? {} : { leanStatus: "lean_error" as const }),
});
/** A workbench that refuses a file whose AUX region says `import`, as the screen does, and has Lean answer any other with one error. */
const workbench = { check: async (submission: Submission) => ({ report: report(submission.aux.includes("import")), accepted: false }) } as unknown as Workbench;
const refusedCheck = () => check("exact bad", "import Mathlib");
const leanCheck = () => check("exact bad");

async function session(script: ReturnType<typeof say>[], o: { impasse?: boolean; tools?: AgentTool<never, unknown>[] } = {}) {
  const { models, faux } = fauxModels();
  faux.setResponses([...script, say("Done.")]);
  const reported: Array<{ kind: ImpasseKind; evidence: readonly string[] }> = [];
  const result = await runSession({
    models,
    model: faux.getModel(),
    thinkingLevel: "off",
    systemPrompt: "You prove theorems.",
    prompt: "Prove it.",
    workbench,
    attemptId: "att_x",
    actor: "prover:p1",
    limits: { turns: 40, contextTokens: 100_000 },
    ledger: new Ledger(),
    signal: new AbortController().signal,
    wrapUp: false,
    ...(o.tools !== undefined ? { tools: o.tools } : {}),
    ...(o.impasse === false ? {} : { impasse: (r: { kind: ImpasseKind; evidence: readonly string[] }) => (reported.push(r), "stop_session" as const) }),
  });
  const answers = result.messages.flatMap((m) => ("role" in m && m.role === "toolResult" ? m.content.map((c) => (c.type === "text" ? c.text : "")) : []));
  return { result, answers, reported, pending: faux.getPendingResponseCount() };
}

describe("refused checks (IS5)", () => {
  it("ends the session at the third refused check in a row, and quotes the rule once, at the second", async () => {
    const { result, answers, reported, pending } = await session([refusedCheck(), refusedCheck(), refusedCheck(), leanCheck()]);
    assert.equal(result.stop, "refused_checks");
    assert.equal(pending, 2, "the session ended after the third check: the fourth response and the last were never asked for");
    assert.equal(answers.length, 3);
    assert.ok(!answers[0]?.includes(refusedRuleNotice(RULE)));
    assert.ok(answers[1]?.endsWith(refusedRuleNotice(RULE)), answers[1]);
    assert.equal(answers.filter((a) => a.includes("The rule that refused this one")).length, 1, "the rule is quoted once");
    assert.ok(answers[2]?.endsWith(REFUSED_CHECKS_STOP));
    assert.deepEqual(reported, [{ kind: "refused_checks", evidence: ["3 checks in a row refused before Lean ran them", `the rule: ${RULE}`] }]);
    // A refused check leaves no hole count: only a check Lean answered says how many holes are left.
    assert.equal(result.holes, undefined);
  });

  it("starts the row again at a check Lean ran, and quotes the rule once in the session", async () => {
    const { result, answers, reported } = await session([refusedCheck(), refusedCheck(), leanCheck(), refusedCheck(), refusedCheck(), leanCheck()]);
    assert.equal(result.stop, "model");
    assert.equal(answers.length, 6);
    assert.equal(answers.filter((a) => a.includes("The rule that refused this one")).length, 1);
    assert.ok(answers[1]?.endsWith(refusedRuleNotice(RULE)));
    assert.ok(!answers[4]?.includes("The rule that refused this one"), "not quoted again in the second row");
    assert.equal(reported.length, 0);
    assert.deepEqual(result.holes, [0, 0], "the two checks Lean answered, and no others");
  });

  it("takes the policy table's action when no reporter is given: the session ends", async () => {
    const { result } = await session([refusedCheck(), refusedCheck(), refusedCheck(), leanCheck()], { impasse: false });
    assert.equal(result.stop, "refused_checks");
  });

  it("counts a turn whose exploring tools the harness refused, once a turn, and quotes nothing more than the refusal itself", async () => {
    const search = {
      name: "lean_search",
      label: "lean.search",
      description: "Searches",
      parameters: Type.Object({ q: Type.String() }),
      executionMode: "sequential",
      execute: async () => ({ content: [{ type: "text" as const, text: "found" }], details: {} }),
    } as unknown as AgentTool<never, unknown>;
    const searches = Array.from({ length: TURNS_BEFORE_CHECK + 3 }, () => call("lean_search", { q: "x" }));
    const { result, answers, reported } = await session([...searches, leanCheck()], { tools: [search] });
    assert.equal(result.stop, "refused_checks");
    assert.deepEqual(answers.slice(TURNS_BEFORE_CHECK, -1), [SUBMIT_NOW, SUBMIT_NOW]);
    assert.equal(answers.at(-1), `${SUBMIT_NOW}\n\n${REFUSED_CHECKS_STOP}`);
    assert.equal(reported.length, 1);
  });
});

describe("refused checks in a run (IS5)", () => {
  it("ends a prover's session as refused_checks, journals the impasse once with the attempt, and changes no status", { timeout: 60000 }, async () => {
    const { events, faux } = await demoRun({ config: { sessions: 1 }, responses: [refusedCheck(), refusedCheck(), refusedCheck(), leanCheck()] });
    assert.equal(faux.getPendingResponseCount(), 1, "the fourth response was never asked for");
    const [attempt] = ofType(events, "attempt.finished");
    assert.deepEqual([attempt?.data.stoppedBy, attempt?.data.outcome, attempt?.data.failureClass, attempt?.data.holes], ["refused_checks", "invalid", "refused", undefined]);
    const impasses = ofType(events, "impasse.detected");
    assert.equal(impasses.length, 1);
    assert.deepEqual([impasses[0]?.data.kind, impasses[0]?.data.action], ["refused_checks", "stop_session"]);
    assert.ok(impasses[0]?.data.evidence.includes(`attempt ${attempt?.data.attemptId}`));
    assert.equal(ofType(events, "claim.status_changed").length, 0);
  });
});
