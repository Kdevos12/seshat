import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { HarnessEvent, ImpasseKind, Submission, ValidationReport } from "@seshat/core";
import { createM12Line } from "@seshat/scheduler";
import type { FakeLeanAnswer } from "../../core/test/fake-lean.ts";
import { Ledger } from "../src/budget.ts";
import { holeCard } from "../src/cards.ts";
import type { Workbench } from "../src/problem.ts";
import { type CheckedState, OSCILLATION_STOP, oscillationOf, runSession } from "../src/session.ts";
import { blueprintAnswer, HARD_AUX } from "./blueprint-helpers.ts";
import { check, DemoLean, demoResume, demoRun, fauxModels, killedAt, ofType, proofOf, say } from "./m0-helpers.ts";
import { consumed, sessionPromptOf } from "./resume-helpers.ts";

/**
 * Oscillation (plan change IS4, documentation/m0-loop.md, "Oscillation"): a hole session whose last three checks that Lean answered show no fall in errors, or
 * whose `sorry` count rises at two such checks in a row, ends as `oscillation`, an impasse whose action is `stop_session`; the next session on the hole
 * starts from the best checked state, with a heuristic card no earlier session on it had.
 */
const states = (pairs: ReadonlyArray<readonly [number, number]>): CheckedState[] => pairs.map(([errors, sorries]) => ({ errors, sorries }));

describe("the rule of oscillation (IS4)", () => {
  it("reads no fall over the last three checks, and a sorry count that rose at two checks in a row", () => {
    assert.match(oscillationOf(states([[0, 1], [5, 1], [0, 1]])) ?? "", /no fall in errors over the last 3 checks Lean answered \(errors 0, 5, 0\)/, "run 7's 0, 5, 0");
    assert.match(oscillationOf(states([[3, 0], [3, 0], [3, 0]])) ?? "", /no fall/, "a plateau");
    assert.match(oscillationOf(states([[2, 0], [4, 0], [3, 0]])) ?? "", /no fall/, "worse, and not back below the first");
    assert.match(oscillationOf(states([[3, 0], [2, 1], [1, 2]])) ?? "", /the sorry count rose at two checks Lean answered in a row \(0, 1, 2\)/, "sorry 0, 1, 2 fires at the third, errors falling");
    assert.equal(oscillationOf(states([[3, 0], [2, 1]])), undefined, "one rise is no oscillation");
    assert.equal(oscillationOf(states([[3, 1], [1, 4], [0, 3]])), undefined, "sorry 1, 4, 3: one decomposition step, then a closed subgoal");
    assert.equal(oscillationOf(states([[5, 0], [4, 0], [3, 0]])), undefined, "falling errors");
    assert.equal(oscillationOf(states([[0, 3], [0, 2], [0, 1]])), undefined, "no error, and the sorry count falls: subgoals are closed");
    assert.equal(oscillationOf(states([[3, 0], [5, 0], [2, 0]])), undefined, "back below the first of the three");
    assert.equal(oscillationOf(states([[3, 0], [3, 0]])), undefined, "two checks are no window");
    // A decomposition step (as many errors, more sorry) restarts the window.
    for (const n of [3, 4]) assert.equal(oscillationOf(states([[0, 1], [0, 4], [0, 3], [0, 2]].slice(0, n) as Array<[number, number]>)), undefined, `0 errors, sorry 1, 4, 3, 2: no stop at check ${n}`);
    assert.match(oscillationOf(states([[0, 0], [0, 1], [0, 2]])) ?? "", /the sorry count rose at two checks Lean answered in a row \(0, 1, 2\)/, "0 errors, sorry 0, 1, 2 still stops at the third");
    assert.match(oscillationOf(states([[0, 1], [5, 1], [0, 2]])) ?? "", /no fall in errors over the last 3 checks Lean answered \(errors 0, 5, 0\)/, "errors 0, 5, 0 with sorry 1, 1, 2: the errors changed, no restart");
    assert.match(oscillationOf(states([[0, 1], [0, 4], [0, 4], [0, 4]])) ?? "", /no fall/, "a plateau after the decomposition step still stops, three checks from it");
    assert.equal(oscillationOf([]), undefined);
  });
});

/** A report of the simulated Lean for a proof: `errs_N` gives N errors, each `sorry` one sorry; `import` in the AUX region is refused before Lean. */
function reportOf(submission: Submission): ValidationReport {
  const refused = submission.aux.includes("import");
  const errors = Number(/errs_(\d+)/.exec(submission.proof)?.[1] ?? "0");
  const sorries = (submission.proof.match(/\bsorry\b/g) ?? []).length;
  return {
    verdict: "invalid",
    method: "repl",
    reasons: refused ? ["aux: found 'import'"] : [],
    axioms: [],
    messages: refused ? [] : Array.from({ length: errors }, (_, k) => ({ severity: "error" as const, pos: { line: 1, column: k }, text: `error ${k}` })),
    sorries: refused ? [] : Array.from({ length: sorries }, (_, k) => ({ pos: { line: 2, column: k }, goal: "⊢ goal" })),
    checked: "theorem t : True := by\n  bad\n",
    submissionHash: "h",
    editsOutsideRegions: false,
    holes: sorries > 0,
    ...(refused ? {} : { leanStatus: errors > 0 ? ("lean_error" as const) : ("sorry" as const) }),
  };
}
const workbench = { check: async (submission: Submission) => ({ report: reportOf(submission), accepted: false }) } as unknown as Workbench;

async function session(script: ReturnType<typeof say>[], oscillation = true) {
  const { models, faux } = fauxModels();
  faux.setResponses([...script, say("Done.")]);
  const reported: Array<{ kind: ImpasseKind; evidence: readonly string[] }> = [];
  const result = await runSession({
    models,
    model: faux.getModel(),
    thinkingLevel: "off",
    systemPrompt: "You prove one lemma.",
    prompt: "Prove it.",
    workbench,
    attemptId: "hole_x",
    actor: "line:M12",
    limits: { turns: 40, contextTokens: 100_000 },
    ledger: new Ledger(),
    signal: new AbortController().signal,
    wrapUp: false,
    ...(oscillation ? { oscillation: true } : {}),
    impasse: (r) => (reported.push(r), "stop_session"),
  });
  const answers = result.messages.flatMap((m) => ("role" in m && m.role === "toolResult" ? m.content.map((c) => (c.type === "text" ? c.text : "")) : []));
  return { result, answers, reported, pending: faux.getPendingResponseCount() };
}

describe("oscillation in a session (IS4)", () => {
  it("ends a session whose errors go 0, 5, 0 at its third check, reports the impasse, and keeps its best checked state", async () => {
    const { result, answers, reported, pending } = await session([check("errs_0 sorry -- first"), check("errs_5 sorry"), check("errs_0 sorry -- third"), check("errs_0 sorry -- fourth")]);
    assert.equal(result.stop, "oscillation");
    assert.equal(pending, 2, "the fourth check and the last response were never asked for");
    assert.ok(answers[2]?.endsWith(OSCILLATION_STOP), answers[2]);
    assert.deepEqual(reported.map((r) => r.kind), ["oscillation"]);
    assert.match(reported[0]?.evidence.join("; ") ?? "", /errors by check: 0, 5, 0; sorry by check: 1, 1, 1/);
    assert.deepEqual([result.best?.check, result.best?.errors, result.best?.sorries, result.best?.submission.proof], [1, 0, 1, "errs_0 sorry -- first"], "the earliest of the best on a tie");
  });

  it("ends a session at the second sorry rise in a row; its best state is that check (fewest errors first)", async () => {
    const { result, reported } = await session([check("errs_2"), check("errs_1 sorry"), check("errs_0 sorry sorry"), check("errs_0 sorry")]);
    assert.equal(result.stop, "oscillation");
    assert.match(reported[0]?.evidence[0] ?? "", /the sorry count rose at two checks Lean answered in a row \(0, 1, 2\)/);
    assert.deepEqual([result.best?.check, result.best?.errors, result.best?.sorries], [3, 0, 2]);
  });

  it("lets one decomposition step through: sorry 1, 4, 3 with falling errors runs as before", async () => {
    const { result, reported } = await session([check("errs_3 sorry"), check("errs_1 sorry sorry sorry sorry"), check("errs_0 sorry sorry sorry"), check("errs_0 sorry sorry")]);
    assert.equal(result.stop, "model");
    assert.equal(reported.length, 0);
  });

  it("lets a session whose errors fall steadily run as before, and counts no refused check", async () => {
    const falling = await session([check("errs_4"), check("errs_3"), check("errs_2"), check("errs_1")]);
    assert.equal(falling.result.stop, "model");
    assert.equal(falling.reported.length, 0);
    // A refused check between two that Lean answered is no check of the window: 3, 2, 1 fall.
    const refused = check("errs_9", "import Mathlib");
    const between = await session([check("errs_3"), refused, check("errs_2"), refused, check("errs_1")]);
    assert.equal(between.result.stop, "model");
    assert.equal(between.reported.length, 0);
  });

  it("is off without the option: a prover's session is unchanged", async () => {
    const { result, reported } = await session([check("errs_0 sorry"), check("errs_5 sorry"), check("errs_0 sorry sorry")], false);
    assert.equal(result.stop, "model");
    assert.equal(reported.length, 0);
    assert.equal(result.best, undefined);
  });
});

describe("the card after an oscillation (IS4)", () => {
  it("picks a card of the bank for the statement, none of those to avoid, the same each time", () => {
    const statement = "(n : ℕ) : n + 2 = 2 + n";
    const first = holeCard(undefined, statement, []);
    assert.ok(first !== undefined);
    assert.equal(holeCard(undefined, statement, [])?.id, first.id, "no draw: a resumed run picks the same card");
    const second = holeCard(undefined, statement, [first.id]);
    assert.ok(second !== undefined && second.id !== first.id);
    const all: string[] = [];
    for (let card = holeCard(undefined, statement, all); card !== undefined; card = holeCard(undefined, statement, all)) all.push(card.id);
    assert.equal(holeCard(undefined, statement, all), undefined, "every card avoided: none");
  });
});

/** The simulated Lean of the blueprint tests, where a proof that says `errs_N` has N errors and each `sorry` of it is one sorry. */
function oscillatingAnswer(code: string): FakeLeanAnswer {
  const proof = proofOf(code) ?? "";
  const found = /errs_(\d+)/.exec(proof);
  if (found === null) return blueprintAnswer(code);
  const sorries = (proof.match(/\bsorry\b/g) ?? []).length;
  return {
    messages: Array.from({ length: Number(found[1]) }, (_, k) => ({ severity: "error" as const, pos: { line: 1, column: k }, text: `error ${k}` })),
    ...(sorries > 0 ? { axioms: ["propext", "sorryAx"], sorries: Array.from({ length: sorries }, (_, k) => ({ pos: { line: 2, column: k }, goal: "n : ℕ\n⊢ goal" })) } : {}),
  };
}

const nodes = (events: readonly HarnessEvent[], kind: string) => ofType(events, "node.recorded").filter((e) => e.data.kind === kind).map((e) => e.data.data as Record<string, unknown>);
const holeCalls = (events: readonly HarnessEvent[]) => ofType(events, "model_call.finished").filter((m) => m.data.site === "scheduler.hole").length;
const AUX = HARD_AUX.replace(/aux_\w+/, "aux_x");

describe("oscillation in a run (IS4)", () => {
  /** One hole with three sessions: the first two oscillate, the third gives up. The prompts of the hole sessions, in order. */
  function script(prompts: string[]) {
    // The first response of a session: its prompt is kept.
    const opening = (then: ReturnType<typeof say>) => (context: Parameters<typeof sessionPromptOf>[0]) => {
      if (!context.messages.some((m) => m.role === "assistant")) prompts.push(sessionPromptOf(context));
      return then;
    };
    return [
      check("exact main_ok aux_x", AUX),
      say("One lemma is left."),
      // Session 1: errors 2, 4, 3: no fall below 2 over three checks.
      opening(check("errs_2 -- the best")),
      check("errs_4"),
      check("errs_3 -- the last of session 1"),
      // Session 2, from session 1's best: errors 3, 5, 4.
      opening(check("errs_3 -- from session two")),
      check("errs_5"),
      check("errs_4 -- the last of session 2"),
      // Session 3, from the best of both.
      opening(say("I cannot do this.")),
      say("Going on."),
    ];
  }
  const config = { lines: ["M12"], provers: 1, sessions: 2, lineOptions: { M12: { blueprints: true, ageRatio: 1, weightRatio: 0, holeSessions: 3, rounds: 1 } } };

  it("stops each oscillating session early, and starts the next from the best checked state with a card no earlier session had", { timeout: 60000 }, async () => {
    const prompts: string[] = [];
    const { events, faux } = await demoRun({ lines: { M12: createM12Line() }, config, lean: new DemoLean(oscillatingAnswer), responses: script(prompts) });
    assert.equal(faux.getPendingResponseCount(), 0);
    assert.equal(holeCalls(events), 7, "three responses in each oscillating session, of the 12 its turns allow, and one in the third");
    const records = nodes(events, "m12_session");
    assert.deepEqual(records.map((r) => [r.stop, r.verdict, r.reason]), [["oscillation", "too_hard", "model_said"], ["oscillation", "too_hard", "model_said"], ["model", "too_hard", "model_said"]]);
    assert.deepEqual(records.map((r) => (r.best as { errors?: number } | undefined)?.errors), [2, 3, undefined], "an oscillating session records its best state");
    // The cards: none in the first session, then two different ones.
    assert.equal(records[0]?.card, undefined);
    assert.ok(typeof records[1]?.card === "string" && typeof records[2]?.card === "string" && records[1].card !== records[2].card, JSON.stringify(records.map((r) => r.card)));
    // The prompts: the first has no start and no card; the next ones start from the best state of all (session 1's), not from the last.
    assert.equal(prompts.length, 3, "three hole sessions");
    const [first, second, third] = prompts;
    assert.doesNotMatch(first ?? "", /oscillated|Heuristic for this session/);
    for (const prompt of [second, third]) {
      assert.match(prompt ?? "", /its checks oscillated/);
      assert.match(prompt ?? "", /errs_2 -- the best/);
      assert.match(prompt ?? "", /# Heuristic for this session/);
    }
    assert.doesNotMatch(second ?? "", /the last of session 1/);
    assert.doesNotMatch(third ?? "", /from session two|the last of session/, "session 2's best (3 errors) is worse than session 1's (2)");
    // Two impasses, one per session, each with its session; no status moved.
    const impasses = ofType(events, "impasse.detected");
    assert.deepEqual(impasses.map((e) => [e.data.kind, e.data.action]), [["oscillation", "stop_session"], ["oscillation", "stop_session"]]);
    assert.ok(impasses.every((e, k) => e.data.evidence.some((line) => line.endsWith(`:${k + 1}`) && line.startsWith("hole session "))));
    const hole = ofType(events, "claim.created").find((e) => e.actor === "line:M12" && !(e.data.gloss ?? "").startsWith("link lemma"))?.data.claimId;
    assert.deepEqual(ofType(events, "claim.status_changed").filter((e) => e.data.claimId === hole).map((e) => e.data.to), [], "an impasse changes no status");
  });

  it("starts the same way after a resume cut between the sessions: the best state and the card are read from the journal", { timeout: 120000 }, async () => {
    const whole = await demoRun({ lines: { M12: createM12Line() }, config, lean: new DemoLean(oscillatingAnswer), responses: script([]) });
    const cut = whole.events.findIndex((e) => e.type === "node.recorded" && e.data.kind === "m12_session" && (e.data.data as { session?: number }).session === 2) + 1;
    assert.ok(cut > 0);
    const prompts: string[] = [];
    const resumed = await demoResume({
      dir: killedAt(whole.dir, cut),
      bench: whole.bench,
      lines: { M12: createM12Line() },
      lean: new DemoLean(oscillatingAnswer),
      responses: [...script(prompts).slice(consumed(whole.events.slice(0, cut))), ...Array.from({ length: 4 }, () => say("Going on."))],
    });
    assert.match(prompts[0] ?? "", /errs_2 -- the best/);
    assert.match(prompts[0] ?? "", /# Heuristic for this session/);
    const card = (events: readonly HarnessEvent[]) => nodes(events, "m12_session").find((r) => r.session === 3)?.card;
    assert.equal(card(resumed.events), card(whole.events), "the third session's card is the one the run that was not cut gave it");
    assert.equal(ofType(resumed.events, "impasse.detected").length, 2, "no impasse is journaled again");
  });
});
