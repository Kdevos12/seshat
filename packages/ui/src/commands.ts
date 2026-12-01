import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Models } from "@earendil-works/pi-ai";
import { classifyStatement, DEFAULTS_NAMES, parseSettings, resolveModel, resolveRoles, type RolesConfig, RunSetupError } from "@seshat/orchestrator";
import { newId, readEvents } from "@seshat/core";
import type { KeyScope } from "./jobs.ts";
import { readResumeInfo, readRun, runDirectory } from "./reader.ts";

/**
 * What the interface may ask the process manager to start: `harness solve|campaign|run|resume|hint|steer|sign`, each with a fixed list of
 * fields. A field is checked here and handed to the command as one argument of an argument list, in the `--flag=value` form, so that
 * no value is read by a shell and none can be taken for a flag. Nothing here decides anything about research.
 */

/** A request the interface refuses, with the reason. */
export class RequestError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export type JobKind = "solve" | "run" | "resume" | "campaign" | "hint" | "steer" | "sign";
export const JOB_KINDS: readonly JobKind[] = ["solve", "run", "resume", "campaign", "hint", "steer", "sign"];

/** A command ready to start. */
export interface Planned {
  kind: JobKind;
  /** The arguments after `harness`. */
  argv: string[];
  /** The run directory the command works on (the run's id is its name). */
  dir: string | undefined;
  runId: string | undefined;
  /** Whether the person may start it detached, so that it outlives the server. */
  mayDetach: boolean;
  /** Which stored keys the command may have: the chosen model's provider only; none for a command that calls no model. */
  keys: KeyScope;
  /** Writes the files the command reads, once nothing can refuse the command any more. */
  prepare?: () => void;
  /** Removes them if the command could not start. */
  cleanup?: () => void;
}

export interface PlanContext {
  runsDir: string;
}

type Body = Record<string, unknown>;

function str(body: Body, key: string, o: { max?: number; required?: boolean; pattern?: RegExp; what?: string } = {}): string | undefined {
  const v = body[key];
  if (v === undefined || v === null || v === "") {
    if (o.required === true) throw new RequestError(`${o.what ?? key} is required`);
    return undefined;
  }
  if (typeof v !== "string") throw new RequestError(`${o.what ?? key} must be text`);
  if (v.length > (o.max ?? 500)) throw new RequestError(`${o.what ?? key} is too long`);
  if (v.includes("\0")) throw new RequestError(`${o.what ?? key} has a null character`);
  if (o.pattern !== undefined && !o.pattern.test(v)) throw new RequestError(`${o.what ?? key} is not in a form the interface accepts`);
  return v;
}

function num(body: Body, key: string, o: { min?: number; max?: number; integer?: boolean; required?: boolean; what?: string } = {}): number | undefined {
  const v = body[key];
  if (v === undefined || v === null || v === "") {
    if (o.required === true) throw new RequestError(`${o.what ?? key} is required`);
    return undefined;
  }
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : Number.NaN;
  if (!Number.isFinite(n)) throw new RequestError(`${o.what ?? key} must be a number`);
  if (o.integer === true && !Number.isInteger(n)) throw new RequestError(`${o.what ?? key} must be a whole number`);
  if (o.min !== undefined ? n < o.min : n <= 0) throw new RequestError(`${o.what ?? key} must be above ${o.min ?? 0}`);
  if (n > (o.max ?? 1e9)) throw new RequestError(`${o.what ?? key} is too large`);
  return n;
}

/** What a `solve` may send outside besides the model call: `model` (nothing else), `lit` (`--lit`), `private` (`--private`). */
export const OUTSIDE = ["model", "lit", "private"] as const;

const NAME = /^[\p{L}\p{N}_. -]{1,60}$/u;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9_.:/@+-]{0,200}$/;
const HOST = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,60}$/;
const ID = /^[A-Za-z0-9_][A-Za-z0-9_.:#/-]{0,200}$/;
const STRATEGY = /^[A-Za-z0-9_][A-Za-z0-9_. -]{0,80}$/;
const LINE = /^[A-Za-z0-9_]{1,16}$/;

/**
 * The key scope of a model named `PROVIDER/ID`: that provider's key alone, and the keys of the providers of the other models the settings name (`others`:
 * a role's, a deeper or escalation model, the consult model). With no model named the command picks the cheapest, so it may need any.
 */
function scopeOf(model: string | undefined, others: readonly string[] = []): KeyScope {
  if (model === undefined) return { mode: "all" };
  const slash = model.indexOf("/");
  if (slash <= 0) return { mode: "all" };
  const provider = model.slice(0, slash);
  const also = [...new Set(others.map((m) => m.slice(0, Math.max(0, m.indexOf("/")))).filter((p) => p !== "" && p !== provider))];
  return { mode: "provider", provider, ...(also.length > 0 ? { also } : {}) };
}

/** The models a settings object names besides the run's: each role's, its deeper one, the escalation's (MM2) and the consult model. */
export function settingsModels(settings: unknown): string[] {
  if (typeof settings !== "object" || settings === null) return [];
  const { roles, consult } = settings as { roles?: Record<string, { model?: unknown; deeper?: { model?: unknown } } | undefined>; consult?: { model?: unknown } };
  const names = [
    ...Object.values(roles ?? {}).flatMap((r) => (typeof r === "object" && r !== null ? [r.model, r.deeper?.model] : [])),
    consult?.model,
  ];
  return names.filter((n): n is string => typeof n === "string");
}

/**
 * Looks up the models of the settings' `roles` (plan change MM2) as `harness run|solve` does at its start, with the same function (`resolveRoles` over
 * `resolveModel`): an unknown name, or a provider without credentials, is refused with the command line's words, before anything starts or is written.
 */
export async function checkSettingsModels(body: Body, models: Models): Promise<void> {
  const roles = (body.settings as { roles?: unknown } | undefined | null)?.roles;
  if (roles === undefined || roles === null || typeof roles !== "object") return;
  try {
    await resolveRoles(roles as RolesConfig, (name) => resolveModel(models, name));
  } catch (error) {
    if (error instanceof RunSetupError) throw new RequestError(error.message);
    throw error;
  }
}

function runModel(dir: string): string | undefined {
  try {
    return readRun(dir).model ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * The key scope of a run taken up again (`resume`, `campaign --resume`): its own model's provider, and the providers of the roles and consult model
 * that `run.started` recorded (a resumed run keeps the roles it began with, MM2), as `plan` gives a new run. A run whose model cannot be read gets every key.
 */
function runScope(dir: string): KeyScope {
  let config: unknown;
  try {
    config = readEvents(join(dir, "journal.jsonl")).find((e) => e.type === "run.started")?.data.config;
  } catch {
    config = undefined;
  }
  return scopeOf(runModel(dir), settingsModels(config));
}

function flag(name: string, value: string | number | undefined): string[] {
  return value === undefined ? [] : [`--${name}=${value}`];
}

function existingRun(ctx: PlanContext, body: Body): { dir: string; runId: string } {
  const id = str(body, "runId", { required: true, max: 128, what: "the run" }) as string;
  const dir = runDirectory(ctx.runsDir, id);
  if (dir === undefined) throw new RequestError("no such run", 404);
  return { dir, runId: id };
}

function turnLimit(body: Body): string[] {
  return [
    ...flag("turn-usd", num(body, "turnUsd", { max: 10_000, what: "the dollar limit of the turn" })),
    ...flag("turn-tokens", num(body, "turnTokens", { max: 1e9, integer: true, what: "the token limit of the turn" })),
    ...flag("turn-minutes", num(body, "turnMinutes", { max: 100_000, what: "the time limit of the turn" })),
  ];
}

/**
 * The settings a person chose in the menu (`settings`, an object of `RunConfig` keys with only the keys they filled in), checked by the reader that
 * `--settings` uses, and the file that holds them: written beside the statement (or the run's other inputs) once nothing can refuse the command,
 * and passed as `--settings=FILE`. No settings, no file, no flag: the command is what it was.
 */
function settingsFile(body: Body, kind: "run" | "solve", inputs: string, runId: string): { flags: string[]; write?: () => void; remove?: () => void } {
  const given = body.settings;
  if (given === undefined || given === null) return { flags: [] };
  if (typeof given !== "object" || Array.isArray(given)) throw new RequestError("the settings are an object of keys and values");
  if (Object.keys(given).length === 0) return { flags: [] };
  let settings;
  try {
    settings = parseSettings(given, kind, "settings");
  } catch (error) {
    if (error instanceof RunSetupError) throw new RequestError(error.message);
    throw error;
  }
  const keys = agentKeyProblem(settings.values.externalAgent);
  if (keys !== undefined) throw new RequestError(keys);
  const file = join(inputs, `${runId}.settings.json`);
  return {
    flags: [`--settings=${file}`],
    write: () => {
      mkdirSync(inputs, { recursive: true, mode: 0o700 });
      writeFileSync(file, `${JSON.stringify(settings.values, null, 2)}\n`, { mode: 0o600, flag: "wx" });
    },
    remove: () => rmSync(file, { force: true }),
  };
}

/**
 * Why the interface will not write these agent settings to a file (plan change EA6), or undefined: a value of the agent's `env` is where a key goes, so the
 * interface writes it only as a reference, `${env:NAME}`, that `solve` reads from its environment when it starts; a value in clear is refused, not written.
 */
export function agentKeyProblem(agent: unknown): string | undefined {
  if (agent === undefined || agent === null || typeof agent !== "object") return undefined;
  const env = (agent as { env?: unknown }).env;
  if (env === undefined) return undefined;
  if (typeof env !== "object" || env === null || Array.isArray(env)) return "externalAgent.env is an object of variable names";
  for (const [name, value] of Object.entries(env as Record<string, unknown>)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return `externalAgent.env: ${JSON.stringify(name.slice(0, 40))} is not a variable name`;
    if (typeof value !== "string" || !/^\$\{env:[A-Za-z_][A-Za-z0-9_]*\}$/.test(value)) return `externalAgent.env.${name}: write it as \${env:NAME}, the variable solve reads when it starts; the interface writes no value of the agent's environment into a file`;
  }
  return undefined;
}

/** The flags of a campaign started from the form (UX15): `campaign: { usdPerDay?, until? }`, or undefined for a plain solve. */
function campaignFlags(body: Body, maxUsd: number): string[] | undefined {
  const given = body.campaign;
  if (given === undefined || given === null || given === false) return undefined;
  if (typeof given !== "object" || Array.isArray(given)) throw new RequestError("the campaign is an object: { usdPerDay?, until? }");
  const c = given as Body;
  for (const key of Object.keys(c)) if (key !== "usdPerDay" && key !== "until") throw new RequestError(`the campaign takes usdPerDay and until, not ${JSON.stringify(key).slice(0, 40)}`);
  const usdPerDay = num(c, "usdPerDay", { max: 1000, what: "the dollars a day" });
  if (usdPerDay !== undefined && usdPerDay > maxUsd) throw new RequestError("the dollars a day are at most the allowance");
  const until = str(c, "until", { max: 40, pattern: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/, what: "the end (an ISO time such as 2026-12-01T00:00:00Z)" });
  if (until !== undefined && !(Date.parse(until) > Date.now())) throw new RequestError("the end is a time to come");
  return [...flag("usd-per-day", usdPerDay), ...flag("until", until)];
}

/** A fresh run id: sortable by time, unique. */
export function freshRunId(now: Date = new Date()): string {
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\..*/, "").replace("T", "-");
  return `ui-${stamp}-${newId("r").slice(-6).replace(/[^A-Za-z0-9]/g, "x")}`;
}

/** Checks a request and turns it into the arguments of a command. Throws `RequestError`. */
export function plan(kind: string, body: Body, ctx: PlanContext): Planned {
  switch (kind) {
    case "solve": {
      const statement = str(body, "statement", { required: true, max: 20_000, what: "the statement" }) as string;
      if (statement.trim() === "") throw new RequestError("the statement is empty");
      const given = str(body, "mode", { max: 8 });
      if (given !== undefined && given !== "auto" && given !== "lean" && given !== "prose") throw new RequestError("the reading of the statement is lean, prose or auto");
      const mode = given === undefined || given === "auto" ? classifyStatement(statement) : given;
      const maxUsd = num(body, "maxUsd", { required: true, max: 1000, what: "the spend ceiling" }) as number;
      const runId = freshRunId();
      const dir = join(ctx.runsDir, runId);
      // The statement goes to a file the command reads, so that text which happens to be a path is never read as one. Every field is
      // checked before the file exists; it is written when the command is about to start, and kept, under runs/_inputs, as the record of what was asked.
      const inputs = join(ctx.runsDir, "_inputs");
      const file = join(inputs, `${runId}.${mode === "lean" ? "lean" : "txt"}`);
      const model = str(body, "model", { pattern: MODEL, what: "the model" });
      // Outside services (UX6): the model's provider only (the default: nothing is asked over --ask-stdin, so no answer is no), also the
      // literature and Lean search services (--lit, the person's yes, journaled as consent given by flag), or strictly private (--private).
      const outside = str(body, "outside", { max: 8 });
      if (outside !== undefined && !OUTSIDE.includes(outside as (typeof OUTSIDE)[number])) throw new RequestError(`outside services are one of ${OUTSIDE.join(", ")}`);
      const defaults = str(body, "defaults", { max: 4 });
      if (defaults !== undefined && !(DEFAULTS_NAMES as readonly string[]).includes(defaults)) throw new RequestError(`the defaults set is one of ${DEFAULTS_NAMES.join(", ")}`);
      const chosen = settingsFile(body, "solve", inputs, runId);
      // "Let it run for days" (UX15): the same start, as `harness campaign`, with its pace and its end. Its signature is asked as a solve's.
      const days = campaignFlags(body, maxUsd);
      const argv = [
        days === undefined ? "solve" : "campaign",
        file,
        `--out=${dir}`,
        `--max-usd=${maxUsd}`,
        ...flag("model", model),
        ...flag("turn-usd", num(body, "turnUsd", { max: 1000, what: "the dollar limit of the first turn" })),
        ...flag("host", str(body, "host", { pattern: HOST, what: "the host" })),
        ...flag("as", str(body, "as", { pattern: NAME, what: "your name" })),
        ...flag("defaults", defaults),
        ...(outside === "lit" ? ["--lit"] : outside === "private" ? ["--private"] : []),
        ...(days ?? []),
        ...chosen.flags,
        "--ask-stdin",
      ];
      return {
        kind: "solve",
        argv,
        dir,
        runId,
        mayDetach: false,
        keys: scopeOf(model, settingsModels(body.settings)),
        prepare: () => {
          mkdirSync(inputs, { recursive: true, mode: 0o700 });
          writeFileSync(file, statement, { mode: 0o600, flag: "wx" });
          chosen.write?.();
        },
        cleanup: () => {
          rmSync(file, { force: true });
          chosen.remove?.();
        },
      };
    }
    case "run": {
      const checkout = str(body, "checkout", { required: true, max: 1000, what: "the checkout" }) as string;
      const model = str(body, "model", { required: true, pattern: MODEL, what: "the model" }) as string;
      const sample = num(body, "sample", { integer: true, max: 1000, what: "the sample size" });
      const problems = Array.isArray(body.problems) ? body.problems : undefined;
      if ((sample === undefined) === (problems === undefined)) throw new RequestError("give either a sample size or a list of problems");
      const problemFlags = (problems ?? []).map((p) => {
        if (typeof p !== "string" || !ID.test(p)) throw new RequestError("a problem id is not in a form the interface accepts");
        return `--problem=${p}`;
      });
      if (problemFlags.length > 200) throw new RequestError("too many problems");
      const lines = Array.isArray(body.lines) ? body.lines : [];
      const lineFlags = lines.map((l) => {
        if (typeof l !== "string" || !LINE.test(l)) throw new RequestError("a line id is not in a form the interface accepts");
        return `--lines=${l}`;
      });
      // A run has a spend ceiling the person set: the interface does not start one that would spend by the harness's default.
      const runBudget = num(body, "runBudgetUsd", { required: true, max: 100_000, what: "the spend ceiling of the run" }) as number;
      const runId = freshRunId();
      const dir = join(ctx.runsDir, runId);
      const chosen = settingsFile(body, "run", join(ctx.runsDir, "_inputs"), runId);
      return {
        kind: "run",
        argv: [
          "run",
          `--checkout=${checkout}`,
          `--model=${model}`,
          ...flag("sample", sample),
          ...problemFlags,
          ...flag("bench", str(body, "bench", { max: 1000, what: "the bench file" })),
          ...flag("host", str(body, "host", { pattern: HOST, what: "the host" })),
          ...flag("budget-usd", num(body, "budgetUsd", { max: 100_000, what: "the budget of a problem" })),
          `--run-budget-usd=${runBudget}`,
          ...lineFlags,
          ...turnLimit(body),
          ...(body.human === true ? ["--human"] : []),
          ...chosen.flags,
          `--out=${dir}`,
        ],
        dir,
        runId,
        mayDetach: true,
        keys: scopeOf(model, settingsModels(body.settings)),
        ...(chosen.write !== undefined ? { prepare: chosen.write } : {}),
        ...(chosen.remove !== undefined ? { cleanup: chosen.remove } : {}),
      };
    }
    case "resume": {
      const { dir, runId } = existingRun(ctx, body);
      const info = readResumeInfo(dir);
      if (info === null) throw new RequestError("this run has no resume.json (it records the checkout, the bench and the host the run began with), so the interface cannot resume it; use the command RESULT.md gives", 409);
      return {
        kind: "resume",
        argv: ["resume", dir, `--checkout=${info.checkout}`, ...flag("bench", info.bench), ...flag("host", info.host), ...turnLimit(body)],
        dir,
        runId,
        mayDetach: true,
        // The run's own model and its roles' models, as its journal says; a run whose model cannot be read gets every stored key.
        keys: runScope(dir),
      };
    }
    case "campaign": {
      // Takes up a campaign whose supervisor ended (UX15): everything is read from its journal, so nothing else is asked. It may be
      // started detached, so that it outlives this page; a command already working on the run refuses it.
      const { dir, runId } = existingRun(ctx, body);
      return { kind: "campaign", argv: ["campaign", "--resume", dir], dir, runId, mayDetach: true, keys: runScope(dir) };
    }
    case "hint": {
      const { dir, runId } = existingRun(ctx, body);
      const text = str(body, "text", { required: true, max: 4000, what: "the hint" }) as string;
      return {
        kind: "hint",
        argv: ["hint", dir, `--claim=${str(body, "claimId", { required: true, pattern: ID, what: "the claim" })}`, ...flag("as", str(body, "as", { pattern: NAME, what: "your name" })), "--", text],
        dir,
        runId,
        mayDetach: false,
        keys: { mode: "none" },
      };
    }
    case "sign": {
      const { dir, runId } = existingRun(ctx, body);
      const edgeId = str(body, "edgeId", { required: true, pattern: ID, what: "the edge" }) as string;
      return {
        kind: "sign",
        argv: ["sign", dir, ...flag("note", str(body, "note", { max: 1000, what: "the note" })), ...flag("as", str(body, "as", { pattern: NAME, what: "your name" })), "--", edgeId],
        dir,
        runId,
        mayDetach: false,
        keys: { mode: "none" },
      };
    }
    case "steer": {
      const { dir, runId } = existingRun(ctx, body);
      const claimId = str(body, "claimId", { pattern: ID, what: "the claim" });
      const argv = [
        "steer",
        dir,
        ...flag("focus", str(body, "focus", { pattern: ID, what: "the claim to focus on" })),
        ...flag("drop", str(body, "drop", { pattern: ID, what: "the claim to drop" })),
        ...flag("forbid", str(body, "forbid", { pattern: STRATEGY, what: "the strategy to forbid" })),
        ...flag("claim", claimId),
        ...turnLimit(body),
        ...flag("as", str(body, "as", { pattern: NAME, what: "your name" })),
      ];
      if (argv.length === 2) throw new RequestError("steer needs something to say: a claim to focus on or drop, a strategy to forbid, or a limit for the next turn");
      return { kind: "steer", argv, dir, runId, mayDetach: false, keys: { mode: "none" } };
    }
    default:
      throw new RequestError(`unknown command ${JSON.stringify(kind).slice(0, 40)}`);
  }
}
