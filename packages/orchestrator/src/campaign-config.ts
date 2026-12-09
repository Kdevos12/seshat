/**
 * The settings of a campaign (`RunConfig.campaign`, documentation/campaign.md): the pacing the supervisor keeps and the guard it ends on. They are
 * recorded in `run.started` with the rest of the configuration, so `harness campaign --resume` reads them from the journal.
 */
export interface CampaignConfig {
  /** The most dollars a UTC day may spend (`--usd-per-day`). A turn ends when the day's spend reaches it, and the next one waits for the next day. Absent: no daily cap. */
  usdPerDay?: number;
  /** The wall-clock end, an ISO instant (`--until`): the campaign stops at it. Absent: it ends on the allowance, the claim or the guard. */
  until?: string;
  /** The spiral guard: this many turns in a row that spent money and did not grow the frontier end the campaign as `spiral`. Default 8. */
  spiralTurns?: number;
  /** The dossier's size bound in tokens (plan change LH4). Default: the state card's bound (3000 characters, about 750 tokens). */
  dossierTokens?: number;
  /** The most dead-end items the dossier keeps in view before the least active half of the rest is retired. Default 12. */
  deadEnds?: number;
  /** A capped reflection call after each turn proposes dead-end items (site `campaign.reflect`); code validates and merges them. Default off. */
  reflect?: boolean;
  /** Dollars of spend without frontier growth that make a plateau and change the mode (plan change LH5). Default 10% of the allowance. */
  plateauUsd?: number;
  /**
   * The proportional stop (IS6), off unless set: the share of the campaign's dollar cap (the run's allowance) that may be spent without the frontier growing
   * before a `plateau` impasse ends the campaign as `spiral`. A number in (0, 1] is that share; `"auto"` is the share tuned for the cap
   * (`effectivePlateauShare`: 0.3, or 0.8 for a cap at or under $2). Absent: no proportional stop; the other guards stay.
   */
  plateauShare?: number | "auto";
  /** The preset the campaign began with (`--long`, `CAMPAIGN_PRESETS` in `campaign-start.ts`). Recorded so that a resume knows it; what it set is in the configuration. Absent: none. */
  preset?: CampaignPreset;
}

/** The presets of `harness campaign`: `long` (`--long`) is for long proofs, where the cost is linear in the length. */
export const CAMPAIGN_PRESET_NAMES = ["long"] as const;
export type CampaignPreset = (typeof CAMPAIGN_PRESET_NAMES)[number];

export const CAMPAIGN_KEYS = ["usdPerDay", "until", "spiralTurns", "dossierTokens", "deadEnds", "reflect", "plateauUsd", "plateauShare", "preset"] as const;

export const DEFAULT_SPIRAL_TURNS = 8;

/** The base share of `plateauShare: "auto"`: a quarter of the campaign's dollar cap spent without the frontier growing is a plateau impasse (IS6). */
export const DEFAULT_PLATEAU_SHARE = 0.25;

/**
 * The least share the default proportional stop may use: the gate's `short` try spends at most `SHORT_PROBES` (3) x `probeFraction` (0.1) = 0.3 of the
 * cap, so a stop at 0.25 would end a short try before the gate's own bound. Kept in step with those two constants (`triage.ts`, `gate.ts`).
 */
export const MIN_PLATEAU_SHARE = 0.3;

/** A cap at or under this many dollars is small: its first sessions must build the formalization, so the default share is raised to `SMALL_PLATEAU_SHARE`. */
export const SMALL_PLATEAU_CAP_USD = 2;

/** The default share of a small cap the dry spend must reach before a plateau impasse: 0.8, more than three times the base quarter. */
export const SMALL_PLATEAU_SHARE = 0.8;

/**
 * The share of the cap the proportional stop actually uses, or undefined when it is off (no `plateauShare`, the default since 2026-12-09: the owner made
 * IS6 an option). A number wins, whatever the cap. With `"auto"`, the base quarter is raised to `MIN_PLATEAU_SHARE` (so the stop cannot preempt the gate's
 * own short try) and, under `SMALL_PLATEAU_CAP_USD`, to `SMALL_PLATEAU_SHARE`. The first conj58 campaign set no share, and a quarter of its $0.56 cap was
 * $0.14, under its short cap of $0.17: the stop would have ended the try first.
 */
export function effectivePlateauShare(capUsd: number | undefined, share: number | "auto" | undefined): number | undefined {
  if (share === undefined) return undefined;
  if (share !== "auto") return share;
  const base = Math.max(DEFAULT_PLATEAU_SHARE, MIN_PLATEAU_SHARE);
  const small = capUsd !== undefined && capUsd > 0 && capUsd <= SMALL_PLATEAU_CAP_USD;
  return small ? Math.max(base, SMALL_PLATEAU_SHARE) : base;
}

/**
 * The session cap of a campaign: a prover's sessions are numbered over the whole campaign and money, time and the guard bound it, so the number a
 * run is given (`sessions`) is replaced by this one, which no campaign reaches. The prompt omits "of at most N" for it.
 */
export const UNBOUNDED_SESSIONS = 1_000_000;

/** What `RunConfig.campaign` allows. Problems in words; empty: fine. */
export function campaignConfigProblems(config: unknown): string[] {
  if (config === undefined) return [];
  if (typeof config !== "object" || config === null || Array.isArray(config)) return ["campaign must be an object: { usdPerDay?: number, until?: string, spiralTurns?: number, dossierTokens?: number, deadEnds?: number, reflect?: boolean, plateauUsd?: number, plateauShare?: number | \"auto\", preset?: \"long\" }"];
  const c = config as Record<string, unknown>;
  const problems: string[] = [];
  for (const key of Object.keys(c)) if (!(CAMPAIGN_KEYS as readonly string[]).includes(key)) problems.push(`campaign.${key} is not a setting (${CAMPAIGN_KEYS.join(", ")})`);
  if (c.usdPerDay !== undefined && !(typeof c.usdPerDay === "number" && Number.isFinite(c.usdPerDay) && c.usdPerDay > 0)) problems.push(`campaign.usdPerDay must be a positive number, got ${String(c.usdPerDay)}`);
  if (c.until !== undefined && !(typeof c.until === "string" && !Number.isNaN(Date.parse(c.until)))) problems.push(`campaign.until must be an ISO time, got ${String(c.until)}`);
  if (c.spiralTurns !== undefined && !(typeof c.spiralTurns === "number" && Number.isInteger(c.spiralTurns) && c.spiralTurns >= 1)) problems.push(`campaign.spiralTurns must be a whole number of at least 1, got ${String(c.spiralTurns)}`);
  for (const key of ["dossierTokens", "deadEnds"] as const) {
    if (c[key] !== undefined && !(typeof c[key] === "number" && Number.isInteger(c[key]) && (c[key] as number) >= 1)) problems.push(`campaign.${key} must be a whole number of at least 1, got ${String(c[key])}`);
  }
  if (c.reflect !== undefined && typeof c.reflect !== "boolean") problems.push(`campaign.reflect must be true or false, got ${String(c.reflect)}`);
  if (c.plateauUsd !== undefined && !(typeof c.plateauUsd === "number" && Number.isFinite(c.plateauUsd) && c.plateauUsd > 0)) problems.push(`campaign.plateauUsd must be a positive number, got ${String(c.plateauUsd)}`);
  if (c.plateauShare !== undefined && c.plateauShare !== "auto" && !(typeof c.plateauShare === "number" && Number.isFinite(c.plateauShare) && c.plateauShare > 0 && c.plateauShare <= 1)) problems.push(`campaign.plateauShare must be a number above 0 and at most 1, or "auto", got ${String(c.plateauShare)}`);
  if (c.preset !== undefined && !(CAMPAIGN_PRESET_NAMES as readonly unknown[]).includes(c.preset)) problems.push(`campaign.preset must be one of ${CAMPAIGN_PRESET_NAMES.join(", ")}, got ${String(c.preset)}`);
  return problems;
}

/** The recorded settings read back, keeping only what is valid. */
export function readCampaignConfig(recorded: unknown): CampaignConfig | undefined {
  if (typeof recorded !== "object" || recorded === null || Array.isArray(recorded) || campaignConfigProblems(recorded).length > 0) return undefined;
  const r = recorded as CampaignConfig;
  return { ...(r.usdPerDay !== undefined ? { usdPerDay: r.usdPerDay } : {}), ...(r.until !== undefined ? { until: r.until } : {}), ...(r.spiralTurns !== undefined ? { spiralTurns: r.spiralTurns } : {}), ...(r.dossierTokens !== undefined ? { dossierTokens: r.dossierTokens } : {}), ...(r.deadEnds !== undefined ? { deadEnds: r.deadEnds } : {}), ...(r.reflect !== undefined ? { reflect: r.reflect } : {}), ...(r.plateauUsd !== undefined ? { plateauUsd: r.plateauUsd } : {}), ...(r.plateauShare !== undefined ? { plateauShare: r.plateauShare } : {}), ...(r.preset !== undefined ? { preset: r.preset } : {}) };
}
