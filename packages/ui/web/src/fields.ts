/**
 * The pure helpers of the settings panel (UX9): a key in words, and the typed fields of a JSON setting whose type is a flat object.
 * No Preact here, so the tests import it as it is.
 */

/** A key in words (UX9): `thinkingLevel` is "Thinking level", `capUsd` "Cap USD". The key itself stays beside it, small. */
export function labelOf(key: string): string {
  const parts = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(" ").map((w) => w.toLowerCase());
  const words = parts.map((w) => (w === "usd" ? "USD" : w === "llm" ? "LLM" : w === "lsp" ? "LSP" : w === "sec" ? "(seconds)" : w));
  const first = words[0] ?? key;
  return [first.charAt(0).toUpperCase() + first.slice(1), ...words.slice(1)].join(" ");
}

/** One field of a JSON setting whose type is a flat object, such as `{ maxWaitMinutes?: number > 0 }`. */
export interface SubField {
  name: string;
  optional: boolean;
  kind: "integer" | "number" | "boolean" | "choice" | "text";
  choices?: string[];
  type: string;
}

/**
 * The fields of a flat object type, or undefined when the type nests (`{ limit: { ... } }`, `Record<...>`) or names a field without its type
 * (`{ share?, floor? }`): such a setting keeps its JSON box.
 */
export function flatFields(type: string): SubField[] | undefined {
  const m = /^\{\s*(.*?)\s*\}$/.exec(type.trim());
  // A brace nests; a generic such as `Record<kind, number>` names no flat field. A bound (`>= 1`, `> 0`) is fine.
  if (m === null || /[{}]|\w\s*</.test(m[1] ?? "")) return undefined;
  const out: SubField[] = [];
  for (const part of (m[1] ?? "").split(",").map((x) => x.trim()).filter((x) => x !== "")) {
    const f = /^(\w+)(\?)?:\s*(.+)$/.exec(part);
    if (f === null) return undefined;
    const [, name, optional, t] = f as unknown as [string, string, string | undefined, string];
    const kind = /^integer\b/.test(t) ? "integer" : /^number\b/.test(t) ? "number" : /^boolean$/.test(t) ? "boolean" : /^\w+(\s*\|\s*\w+)+$/.test(t) ? "choice" : "text";
    out.push({ name, optional: optional === "?", kind, ...(kind === "choice" ? { choices: t.split("|").map((x) => x.trim()) } : {}), type: t });
  }
  return out.length > 0 ? out : undefined;
}

/** The JSON text a set of sub-fields makes: the filled ones only, typed; empty when none is filled. */
export function subJson(fields: readonly SubField[], values: Readonly<Record<string, string>>): string {
  const object: Record<string, unknown> = {};
  for (const f of fields) {
    const v = (values[f.name] ?? "").trim();
    if (v === "") continue;
    object[f.name] = f.kind === "integer" || f.kind === "number" ? (Number.isFinite(Number(v)) ? Number(v) : v) : f.kind === "boolean" ? v === "true" : v;
  }
  return Object.keys(object).length === 0 ? "" : JSON.stringify(object);
}

/** The sub-field values a JSON text holds, or undefined when it is not a flat object (the JSON box then stays the only editor). */
export function subValues(text: string): Record<string, string> | undefined {
  if (text.trim() === "") return {};
  try {
    const parsed = JSON.parse(text) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
    return Object.fromEntries(Object.entries(parsed as Record<string, unknown>).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]));
  } catch {
    return undefined;
  }
}

/** The kind of a line option's field: its default's type (`json` for a `null`, a list or an object default). */
export type LineOptionKind = "boolean" | "number" | "text" | "json";

/** The options a `lineOptions` JSON text sets, line by line, each value as the text its field shows; undefined when the text is not an object of objects. */
export function lineOptionValues(text: string): Record<string, Record<string, string>> | undefined {
  if (text.trim() === "") return {};
  try {
    const parsed = JSON.parse(text) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
    const out: Record<string, Record<string, string>> = {};
    for (const [line, options] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof options !== "object" || options === null || Array.isArray(options)) return undefined;
      out[line] = Object.fromEntries(Object.entries(options as Record<string, unknown>).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]));
    }
    return out;
  } catch {
    return undefined;
  }
}

/**
 * The `lineOptions` JSON text with one option of one line set to what its field holds, or removed when the field is empty: a line left with no
 * option is dropped, and no option at all is the empty text. A number or JSON field that does not parse is kept as its text, which the server refuses.
 */
export function setLineOption(text: string, line: string, name: string, kind: LineOptionKind, value: string): string {
  let typed: Record<string, Record<string, unknown>> = {};
  if (lineOptionValues(text) !== undefined && text.trim() !== "") typed = JSON.parse(text) as Record<string, Record<string, unknown>>;
  const v = value.trim();
  const read = (): unknown => {
    if (kind === "boolean") return v === "true";
    if (kind === "number") return Number.isFinite(Number(v)) ? Number(v) : v;
    if (kind === "text") return v;
    try {
      return JSON.parse(v) as unknown;
    } catch {
      return v;
    }
  };
  const here = { ...(typed[line] ?? {}) };
  if (v === "") delete here[name];
  else here[name] = read();
  if (Object.keys(here).length === 0) delete typed[line];
  else typed[line] = here;
  return Object.keys(typed).length === 0 ? "" : JSON.stringify(typed);
}

/** The object a JSON setting holds, or undefined when its text is not one (the JSON box then stays the only editor); the empty text is `{}`. */
export function jsonObject(text: string): Record<string, unknown> | undefined {
  if (text.trim() === "") return {};
  try {
    const parsed = JSON.parse(text) as unknown;
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The JSON text with the value at `path` set, or removed when `value` is undefined: an object left empty on the way is removed too, and nothing left at all
 * is the empty text (the key is then not sent). The other keys of the object stay as they were, so a field never drops what the JSON box set.
 */
export function setJsonPath(text: string, path: readonly string[], value: unknown): string {
  const root = jsonObject(text) ?? {};
  const put = (object: Record<string, unknown>, at: number): Record<string, unknown> => {
    const key = path[at] as string;
    const out = { ...object };
    if (at === path.length - 1) {
      if (value === undefined) delete out[key];
      else out[key] = value;
      return out;
    }
    const child = out[key];
    const inner = put(typeof child === "object" && child !== null && !Array.isArray(child) ? (child as Record<string, unknown>) : {}, at + 1);
    if (Object.keys(inner).length === 0) delete out[key];
    else out[key] = inner;
    return out;
  };
  const next = put(root, 0);
  return Object.keys(next).length === 0 ? "" : JSON.stringify(next);
}

/** A variable reference, `${env:NAME}`: the only form in which the panel writes a value of the agent's `env`. */
const REFERENCE = /^\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}$/;

/**
 * The agent's `env` as the panel's field reads it: `NAME` passes the variable of that name, `NAME=OTHER` passes the variable OTHER under the name NAME,
 * separated by commas or spaces. Each becomes a reference, `${env:OTHER}`, never a value: `solve` reads the variable when it starts, and the file holds
 * the reference. Undefined: nothing named.
 */
export function envOf(text: string): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const part of text.split(/[\s,]+/).filter((x) => x !== "")) {
    const [name = "", from] = part.split("=", 2);
    if (name === "") continue;
    out[name] = `\${env:${from === undefined || from === "" ? name : from}}`;
  }
  return Object.keys(out).length === 0 ? undefined : out;
}

/** The field's text of an `env` object, or undefined when a value is not a reference (the JSON box stays its editor, and the server refuses it). */
export function envText(env: unknown): string | undefined {
  if (env === undefined) return "";
  if (typeof env !== "object" || env === null || Array.isArray(env)) return undefined;
  const parts: string[] = [];
  for (const [name, value] of Object.entries(env as Record<string, unknown>)) {
    const m = typeof value === "string" ? REFERENCE.exec(value) : null;
    if (m === null) return undefined;
    parts.push(m[1] === name ? name : `${name}=${m[1]}`);
  }
  return parts.join(", ");
}

/** A command typed in one field: its words, split on whitespace; undefined when there are none. */
export function argvOf(text: string): string[] | undefined {
  const words = text.split(/\s+/).filter((w) => w !== "");
  return words.length === 0 ? undefined : words;
}

/** What the server says of the agents (`GET /api/parameters`, `externalAgent`): the names, the transports, the caps' defaults, which default commands report a cost. */
export interface AgentChoices {
  agents: string[];
  transports: string[];
  defaults: { maxHoles: number; rounds: number; timeoutSec: number };
  metered: Array<{ agent: string; transport: string }>;
}

/**
 * Whether the agent the settings name reports a cost Seshat reads: its default command for its transport is in `metered`, and the settings give no
 * `command` of their own (the rule of `reportsCost`, read from the server's list, not restated here). An unmetered agent is refused at the run's setup
 * unless `allowUnmetered`.
 */
export function isMetered(settings: Readonly<Record<string, unknown>>, choices: Pick<AgentChoices, "metered">): boolean {
  if (settings.command !== undefined) return false;
  const transport = typeof settings.transport === "string" ? settings.transport : "cli";
  return choices.metered.some((m) => m.agent === settings.agent && m.transport === transport);
}

/** The value at `path` of a JSON object, or undefined when a step on the way is not an object. */
export function getPath(object: unknown, path: readonly string[]): unknown {
  let here = object;
  for (const key of path) {
    if (typeof here !== "object" || here === null || Array.isArray(here)) return undefined;
    here = (here as Record<string, unknown>)[key];
  }
  return here;
}

/** A model as the pickers of `roles` list it (MM2): `provider/id`, and its price as `harness models PROVIDER` prints it. */
export function modelLabel(m: { name: string; inputPrice: number; outputPrice: number }): string {
  return `${m.name} ($${m.inputPrice}/$${m.outputPrice} per million input/output tokens)`;
}

/**
 * Whether the panel can show `roles` as pickers (MM2): an object whose roles (and their `deeper`) are objects, each `model` text where given. Anything
 * else keeps the JSON box alone, and the server says what is wrong with it.
 */
export function rolesReadable(text: string): boolean {
  const roles = jsonObject(text);
  if (roles === undefined) return false;
  const use = (v: unknown): boolean => typeof v === "object" && v !== null && !Array.isArray(v) && ((v as { model?: unknown }).model === undefined || typeof (v as { model?: unknown }).model === "string");
  return Object.values(roles).every((r) => use(r) && ((r as { deeper?: unknown }).deeper === undefined || use((r as { deeper?: unknown }).deeper)));
}
