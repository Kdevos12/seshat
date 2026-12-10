import type { CampaignConfig, CampaignPreset } from "./campaign-config.ts";
import type { RunConfig } from "./run.ts";

/**
 * The presets of `harness campaign`: one table of overrides, laid over what a campaign sets and under what the person gave (`campaignSettings`).
 * `long` (`--long`, plan change VL10) is for long proofs, where the cost is linear in the length: `longProof` with 3 drafts, DP7's redraft depth 3
 * (the default is 1), M12's hole continuation while Lean shows progress (`holeProgress`, VL3), the frontier shown and the classical battery on each
 * `sorry`. What those need to run is in it too: `triage` (the `long` class comes from it), line M12 with its option `blueprints`, and the informal
 * proof first (the draft is made from an accepted one). `lines` is what is added to the defaults set's lines (`setConfig`).
 */
export const CAMPAIGN_PRESETS: Readonly<Record<CampaignPreset, Readonly<Partial<RunConfig>>>> = {
  long: {
    lines: ["M12"],
    lineOptions: { M12: { blueprints: true } },
    informalFirst: { passes: 1 },
    triage: true,
    longProof: { drafts: 3, depth: 3, holeProgress: true },
    frontier: { show: true },
    sorryBattery: {},
  },
};

/** What `harness campaign` gives a run on top of the defaults set: the axes, cold restarts on the geometric schedule, the frontier shown, and the pacing. */
export function campaignBase(c: CampaignConfig): Partial<RunConfig> {
  const { usdPerDay, until, spiralTurns, plateauShare, preset } = c;
  return {
    horizon: "campaign",
    human: "digest",
    restarts: { schedule: "geometric" },
    frontier: { show: true },
    ...(preset !== undefined ? CAMPAIGN_PRESETS[preset] : {}),
    campaign: { ...(usdPerDay !== undefined ? { usdPerDay } : {}), ...(until !== undefined ? { until } : {}), ...(spiralTurns !== undefined ? { spiralTurns } : {}), ...(plateauShare !== undefined ? { plateauShare } : {}), ...(preset !== undefined ? { preset } : {}) },
  };
}

/**
 * A campaign's configuration over the person's: what the person gave (flags, settings file) wins. Without a preset it is the whole value of each key, as it
 * always was; with one, a key the preset sets as an object (`longProof`, `lineOptions`, `frontier`) is merged one level down, so that `longProof: { drafts: 5 }` keeps the
 * preset's depth.
 */
export function campaignSettings(c: CampaignConfig, person: Partial<RunConfig>): Partial<RunConfig> {
  const base = campaignBase(c);
  if (c.preset === undefined) return { ...base, ...person };
  const merged: Record<string, unknown> = { ...base, ...person };
  for (const key of Object.keys(CAMPAIGN_PRESETS[c.preset]) as Array<keyof RunConfig>) {
    const [a, b] = [(base as Record<string, unknown>)[key], (person as Record<string, unknown>)[key]];
    if (isObject(a) && isObject(b)) merged[key] = { ...a, ...b };
  }
  return merged as Partial<RunConfig>;
}

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);

/** The dollars of a campaign's turn when none is given: a tenth of the allowance, and never above the day's cap. */
export function campaignTurnUsd(o: { turnUsd?: number; maxUsd: number; usdPerDay?: number }): number {
  return Math.round(Math.min(o.turnUsd ?? o.maxUsd / 10, o.usdPerDay ?? Infinity) * 1e6) / 1e6;
}
