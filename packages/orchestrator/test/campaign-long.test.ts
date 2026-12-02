import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { describe, it } from "node:test";
import { promisify } from "node:util";
import { campaignConfigProblems, checkConfig, readCampaignConfig, setConfig, studentConfig, STUDENT_LINES } from "../src/index.ts";
import { campaignBase, CAMPAIGN_PRESETS, campaignSettings } from "../src/campaign-start.ts";

const config = (campaign: Parameters<typeof campaignSettings>[0], person: Parameters<typeof campaignSettings>[1] = {}) =>
  studentConfig({ selection: { kind: "all" }, model: "faux/model", maxUsd: 1, base: campaignSettings(campaign, person) });

describe("harness campaign --long (VL10)", () => {
  it("sets longProof with 3 drafts, depth 3 and the progress continuation, the frontier, the battery, and what they need", () => {
    const c = config({ preset: "long" });
    assert.deepEqual(c.longProof, { drafts: 3, depth: 3, holeProgress: true });
    assert.equal(c.frontier?.show, true);
    assert.deepEqual(c.sorryBattery, {});
    assert.equal(c.triage, true);
    assert.deepEqual(c.lineOptions?.M12, { blueprints: true });
    assert.ok(c.lines?.includes("M12") && c.lines.includes("M6"), "M12 is added to the set's lines, M6 stays");
    assert.deepEqual(c.campaign, { preset: "long" });
    assert.deepEqual(checkConfig(c), []);
  });

  it("lets what the person gave win, an object merged one level down", () => {
    const c = config({ preset: "long" }, { longProof: { drafts: 5 }, sorryBattery: { timeoutSec: 3 } as never });
    assert.deepEqual(c.longProof, { drafts: 5, depth: 3, holeProgress: true });
    assert.deepEqual(c.sorryBattery, { timeoutSec: 3 });
  });

  it("leaves a campaign without --long byte-identical", () => {
    const campaign = { usdPerDay: 2, spiralTurns: 4 };
    const before = { horizon: "campaign", human: "digest", restarts: { schedule: "geometric" }, frontier: { show: true }, campaign: { usdPerDay: 2, spiralTurns: 4 } };
    assert.equal(JSON.stringify(campaignBase(campaign)), JSON.stringify(before));
    const person = { frontier: { weights: { evidence: 0 } } };
    assert.equal(JSON.stringify(campaignSettings(campaign, person)), JSON.stringify({ ...before, ...person }));
    const c = config(campaign);
    for (const key of ["longProof", "triage", "sorryBattery", "informalFirst"]) assert.equal((c as unknown as Record<string, unknown>)[key], undefined, key);
    assert.equal(c.lineOptions?.M12, undefined);
    assert.deepEqual(c.lines, [...STUDENT_LINES, "M6"]);
    assert.equal(JSON.stringify(setConfig("v2", { base: campaignBase(campaign) }).lines), JSON.stringify([...STUDENT_LINES, "M6"]));
  });

  it("records the preset and reads it back, and refuses a name it does not have", () => {
    assert.deepEqual(readCampaignConfig({ preset: "long" }), { preset: "long" });
    assert.match(campaignConfigProblems({ preset: "huge" }).join(";"), /campaign.preset must be one of long/);
    assert.deepEqual(Object.keys(CAMPAIGN_PRESETS), ["long"]);
  });

  const CLI = new URL("../src/cli.ts", import.meta.url).pathname;
  const harness = async (args: string[]): Promise<{ err: string }> => {
    try {
      await promisify(execFile)(process.execPath, ["--disable-warning=ExperimentalWarning", CLI, ...args], { env: { ...process.env, HARNESS_HOST: "" } });
      return { err: "" };
    } catch (error) {
      return { err: (error as { stderr: string }).stderr };
    }
  };

  it("is refused with --resume and with solve", async () => {
    assert.match((await harness(["campaign", "--resume", "/nonexistent-run", "--long"])).err, /--long cannot be given with it/);
    assert.match((await harness(["solve", "(n : ℕ) : n + 0 = n", "--long"])).err, /--long is a preset of harness campaign/);
  });
});
