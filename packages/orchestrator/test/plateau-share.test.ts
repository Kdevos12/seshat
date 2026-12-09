import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ofType } from "./m0-helpers.ts";
import { campaignConfig, failing, simulatedCampaign } from "./campaign-helpers.ts";
import { campaignConfigProblems, DEFAULT_PLATEAU_SHARE, effectivePlateauShare, MIN_PLATEAU_SHARE, proportionalPlateau, SMALL_PLATEAU_CAP_USD, SMALL_PLATEAU_SHARE, type TurnScore } from "../src/index.ts";

const scoresOf = (n: number, score: (i: number) => number = () => 1): TurnScore[] => Array.from({ length: n }, (_, i) => ({ turn: i + 1, score: score(i), usd: 0.15 }));

describe("the proportional stop (IS6)", () => {
  it("ends a $1.50 campaign without progress near $0.40 on a plateau impasse, journaled once", async () => {
    const run = await simulatedCampaign({
      config: campaignConfig({ turnUsd: 0.15, allowance: 1.5, over: { campaign: { plateauShare: DEFAULT_PLATEAU_SHARE } } }),
      responses: () => failing(80),
    });
    assert.equal(run.end.reason, "spiral");
    // The helper's campaign is a digest run, which is no team since ceb15a7 (`waitsForTeam`): nobody answers within the loop, so the table stops.
    assert.match(run.end.detail, /a plateau impasse \(stop_problem\), out of reach at this budget/);
    assert.ok(run.end.usd >= 0.375 - 1e-9 && run.end.usd <= 0.6, `stopped at $${run.end.usd}`);
    assert.equal(ofType(run.events, "campaign.stopped").at(-1)?.data.reason, "spiral");
    const impasses = ofType(run.events, "impasse.detected").filter((e) => e.data.kind === "plateau");
    assert.equal(impasses.length, 1);
    assert.equal(impasses[0]?.data.action, "stop_problem", "a digest campaign is not a team: the table says stop_problem");
    assert.match(impasses[0]?.data.evidence[0] ?? "", /did not grow/);
    assert.equal(ofType(run.events, "claim.status_changed").length, 0);
  });

  it("keeps today's cycle rule under a large cap: a $150 campaign stops by the older turn rule, with no plateau impasse", async () => {
    const run = await simulatedCampaign({
      config: campaignConfig({ turnUsd: 0.15, allowance: 150, over: { campaign: { plateauShare: DEFAULT_PLATEAU_SHARE } } }),
      responses: () => failing(120),
    });
    assert.equal(run.end.reason, "spiral");
    assert.match(run.end.detail, /turns in a row spent money and the frontier did not grow/, "the older rule: 8 turns, $1.20 of $150");
    assert.equal(ofType(run.events, "impasse.detected").filter((e) => e.data.kind === "plateau").length, 0);
  });

  it("is off unless set: no share, no proportional stop (the owner's choice, 2026-12-09); \"auto\" is the share tuned for the cap", () => {
    assert.equal(effectivePlateauShare(1.5, undefined), undefined);
    assert.equal(effectivePlateauShare(undefined, undefined), undefined);
    assert.equal(DEFAULT_PLATEAU_SHARE, 0.25);
    // "auto": the gate's short try is SHORT_PROBES (3) x probeFraction (0.1) = 0.3 of the cap, so a 0.25 stop would end it first.
    assert.equal(effectivePlateauShare(150, "auto"), MIN_PLATEAU_SHARE);
    assert.equal(effectivePlateauShare(2.01, "auto"), MIN_PLATEAU_SHARE);
    // A small cap gets 0.8: its first sessions must build the formalization before a plateau means anything.
    assert.equal(effectivePlateauShare(SMALL_PLATEAU_CAP_USD, "auto"), SMALL_PLATEAU_SHARE);
    assert.equal(effectivePlateauShare(0.4968, "auto"), SMALL_PLATEAU_SHARE);
    assert.equal(effectivePlateauShare(undefined, "auto"), MIN_PLATEAU_SHARE);
    // A number wins, whatever the cap.
    assert.equal(effectivePlateauShare(0.4968, 0.25), 0.25);
    // The conj58 cap: the old quarter was $0.124, under the short cap of $0.149; the "auto" share is $0.397.
    assert.equal(((effectivePlateauShare(0.4968, "auto") ?? 0) * 0.4968).toFixed(3), "0.397");
    assert.deepEqual(campaignConfigProblems({ plateauShare: "auto" }), []);
    assert.equal(campaignConfigProblems({ plateauShare: "always" }).length, 1);
  });

  it("without a share, a $1.50 campaign with no progress is not stopped near $0.40: the cycle rule ends it, with no impasse", async () => {
    const run = await simulatedCampaign({
      config: campaignConfig({ turnUsd: 0.15, allowance: 1.5, over: { campaign: { spiralTurns: 1000 } } }),
      responses: () => failing(80),
    });
    assert.match(run.end.detail, /two full cycles/);
    assert.equal(ofType(run.events, "impasse.detected").length, 0);
  });

  it("counts the dollars since the frontier last grew: growth resets them, no cap means no rule, the share is a setting", () => {
    assert.equal(proportionalPlateau(scoresOf(4), 1.5, 0.25)?.usd.toFixed(2), "0.45");
    assert.equal(proportionalPlateau(scoresOf(3), 1.5, 0.25), undefined, "$0.30 is under $0.375");
    assert.equal(proportionalPlateau(scoresOf(4), undefined, 0.25), undefined);
    assert.ok(proportionalPlateau(scoresOf(2), 1.5, 0.1) !== undefined, "a share of 0.1 is $0.15");
    assert.equal(proportionalPlateau(scoresOf(8, (i) => Math.floor(i / 2) + 1), 1.5, 0.25), undefined, "progress every other turn: the dry spend stays under the share");
    assert.equal(proportionalPlateau(scoresOf(6, (i) => (i < 5 ? 1 : 2)), 1.5, 0.25), undefined, "growth in the last turn resets the count");
    assert.deepEqual(campaignConfigProblems({ plateauShare: 0.25 }), []);
    assert.equal(campaignConfigProblems({ plateauShare: 0 }).length, 1);
    assert.equal(campaignConfigProblems({ plateauShare: 1.5 }).length, 1);
  });

  it("with the share at 1 the proportional rule is out of the way: the cycle rule ends it, with no impasse", async () => {
    const run = await simulatedCampaign({
      config: campaignConfig({ turnUsd: 0.15, allowance: 1.5, over: { campaign: { plateauShare: 1, spiralTurns: 1000 } } }),
      responses: () => failing(80),
    });
    assert.match(run.end.detail, /two full cycles/);
    assert.equal(ofType(run.events, "impasse.detected").length, 0);
  });
});
