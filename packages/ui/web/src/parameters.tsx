import type { JSX } from "preact";
import { useEffect, useState } from "preact/hooks";
import { get, message, type ModelInfo, type Provider } from "./api.ts";
import { type AgentChoices, argvOf, envOf, envText, flatFields, getPath, isMetered, jsonObject, labelOf, lineOptionValues, modelLabel, rolesReadable, setJsonPath, setLineOption, subJson, subValues, type LineOptionKind } from "./fields.ts";
import { Notice } from "./ui.tsx";

/**
 * The settings panel of the start form. Nothing in it names a setting: it is drawn from `GET /api/parameters` (the catalogue of
 * `packages/orchestrator/src/parameters.ts`), one section per group, the `basic` entries shown and the `advanced` ones behind "Advanced". A field left
 * empty is not sent; the server checks what is sent with the reader that `--settings` uses, and writes it to the settings file of the run.
 */

export interface ParameterView {
  key: string;
  group: string;
  kind: "boolean" | "integer" | "number" | "list" | "text" | "text-or-number" | "choice" | "json";
  choices?: string[];
  type: string;
  default: string;
  summary: string;
  status: "stable" | "beta" | "experimental" | "internal";
  ui: "basic" | "advanced";
  solveFlag?: string;
  /** What `solve` runs with when it is not the default of `harness run` (`default`), and the set that gives it. */
  solveDefault?: string;
  solveSet?: string;
}

/** A line of the registry with its options, each typed by its default (`GET /api/parameters`, `lines`). */
export interface LineView {
  id: string;
  title: string;
  options: Array<{ name: string; kind: LineOptionKind; default: string }>;
}

interface ParameterList {
  groups: Array<{ id: string; summary: string }>;
  parameters: ParameterView[];
  lines?: LineView[];
  externalAgent?: AgentChoices;
  roles?: RoleChoices;
}

/**
 * A text field whose words the JSON holds in another form (a command split on spaces, the agent's variables): what is typed stays as typed while it means
 * what the JSON holds, so a space or a comma can be typed, and the field follows the JSON when the JSON box changes it.
 */
function LooseText(props: { id: string; shown: string; canonical: (text: string) => string; commit: (text: string) => void; placeholder?: string }) {
  const { id, shown, canonical, commit, placeholder } = props;
  const [text, setText] = useState(shown);
  useEffect(() => {
    if (canonical(text) !== shown) setText(shown);
  }, [shown]);
  return (
    <input
      id={id}
      type="text"
      value={text}
      placeholder={placeholder}
      spellcheck={false}
      onInput={(e) => {
        const v = (e.target as HTMLInputElement).value;
        setText(v);
        commit(v);
      }}
    />
  );
}

/**
 * `externalAgent` as typed fields (plan change EA6): "External coding agent (off)". The agent's choice is the switch: "Off" empties the setting, so the
 * settings file does not name it at all. Keys are never typed here: the agent's variables are written as `${env:NAME}`, read by `solve` when it starts.
 * `repo`, `ref` and the ACP settings stay under "Edit as JSON", which keeps whatever the fields do not set.
 */
function ExternalAgent(props: { id: string; choices: AgentChoices; value: string; set: (value: string) => void; json: JSX.Element }) {
  const { id, choices, value, set, json } = props;
  const object = jsonObject(value);
  const env = object === undefined ? undefined : envText(object.env);
  if (object === undefined || env === undefined) return json;
  const agent = typeof object.agent === "string" && object.agent !== "" ? object.agent : undefined;
  const put = (path: string[], v: unknown) => set(setJsonPath(value, path, v));
  const text = (key: string): string => {
    const v = object[key];
    return v === undefined ? "" : Array.isArray(v) ? v.join(" ") : String(v);
  };
  const number = (v: string): unknown => (v.trim() === "" ? undefined : Number.isFinite(Number(v)) ? Number(v) : v.trim());
  const choice = (v: string): unknown => (v === "" ? undefined : v === "true" ? true : v === "false" ? false : v);
  const metered = agent !== undefined && isMetered(object, choices);
  const allowed = object.allowUnmetered === true;
  const caps: Array<[string, string, string]> = [
    ["maxHoles", "1", String(choices.defaults.maxHoles)],
    ["rounds", "1", String(choices.defaults.rounds)],
    ["timeoutSec", "1", String(choices.defaults.timeoutSec)],
    ["budgetUsd", "any", "what is left of the problem's allowance"],
  ];
  return (
    <>
      <details class="subfields agent" data-agent={agent ?? "off"} open={agent !== undefined ? true : undefined}>
        <summary class="small">External coding agent ({agent !== undefined ? `on: ${agent}` : "off"})</summary>
        <div>
          <label for={`${id}-agent`} class="small">
            Agent <code class="muted">agent</code>
          </label>
          <select id={`${id}-agent`} value={agent ?? ""} onChange={(e) => {
            const v = (e.target as HTMLSelectElement).value;
            set(v === "" ? "" : setJsonPath(value, ["agent"], v));
          }}>
            <option value="">Off</option>
            {choices.agents.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
        </div>
        {agent !== undefined ? (
          <>
            <div>
              <label for={`${id}-transport`} class="small">
                Transport <code class="muted">transport</code>
              </label>
              <select id={`${id}-transport`} value={text("transport")} onChange={(e) => put(["transport"], choice((e.target as HTMLSelectElement).value))}>
                <option value="">Default (cli)</option>
                {choices.transports.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label for={`${id}-model`} class="small">
                Agent's model, passed as written <code class="muted">model</code>
              </label>
              <input id={`${id}-model`} type="text" value={text("model")} placeholder="the agent's own default" spellcheck={false} onInput={(e) => put(["model"], (e.target as HTMLInputElement).value.trim() === "" ? undefined : (e.target as HTMLInputElement).value.trim())} />
            </div>
            <div>
              <label for={`${id}-command`} class="small">
                Command, instead of the default <code class="muted">command</code>
              </label>
              <input id={`${id}-command`} type="text" value={text("command")} placeholder="the default command of the agent and transport" spellcheck={false} onInput={(e) => put(["command"], (e.target as HTMLInputElement).value.trim() === "" ? undefined : (e.target as HTMLInputElement).value)} />
            </div>
            <div>
              <label for={`${id}-sandbox`} class="small">
                Sandbox command <code class="muted">sandbox</code>
              </label>
              <LooseText id={`${id}-sandbox`} shown={text("sandbox")} canonical={(t) => (argvOf(t) ?? []).join(" ")} commit={(t) => put(["sandbox"], argvOf(t))} placeholder="bwrap ... (required unless unsandboxed)" />
            </div>
            <div>
              <label for={`${id}-unsandboxed`} class="small">
                Run without a sandbox <code class="muted">unsandboxed</code>
              </label>
              <select id={`${id}-unsandboxed`} value={text("unsandboxed")} onChange={(e) => put(["unsandboxed"], choice((e.target as HTMLSelectElement).value))}>
                <option value="">Default (off)</option>
                <option value="true">On</option>
                <option value="false">Off</option>
              </select>
            </div>
            <div>
              <label for={`${id}-env`} class="small">
                Variables the agent gets, by name <code class="muted">env</code>
              </label>
              <LooseText id={`${id}-env`} shown={env} canonical={(t) => envText(envOf(t)) ?? ""} commit={(t) => put(["env"], envOf(t))} placeholder="ANTHROPIC_API_KEY, or NAME=OTHER_VARIABLE" />
              <p class="muted small">Names only: each is written as {"${env:NAME}"} and read when the run starts, never stored here.</p>
            </div>
            {caps.map(([key, step, shown]) => (
              <div key={key}>
                <label for={`${id}-${key}`} class="small">
                  {labelOf(key)} <code class="muted">{key}</code>
                </label>
                <input id={`${id}-${key}`} type="number" step={step} value={text(key)} placeholder={shown} spellcheck={false} onInput={(e) => put([key], number((e.target as HTMLInputElement).value))} />
              </div>
            ))}
            <div>
              <label for={`${id}-allowUnmetered`} class="small">
                Allow an agent that reports no cost <code class="muted">allowUnmetered</code>
              </label>
              <select id={`${id}-allowUnmetered`} value={text("allowUnmetered")} onChange={(e) => put(["allowUnmetered"], choice((e.target as HTMLSelectElement).value))}>
                <option value="">Default (off)</option>
                <option value="true">On</option>
                <option value="false">Off</option>
              </select>
            </div>
            {!metered ? (
              <Notice kind="warn">
                {agent} over {text("transport") === "" ? "cli" : text("transport")}
                {object.command !== undefined ? " with a command of yours" : ""} reports no cost Seshat can read: its spend is not counted, and only its time limit stops it.{" "}
                {allowed ? "Allowed: its jobs are charged $0 and reported as unmetered." : "The run refuses it unless you allow it above."}
              </Notice>
            ) : allowed ? (
              <Notice kind="warn">This agent reports its cost; allowing an unmetered one changes nothing for it.</Notice>
            ) : null}
            <p class="muted small">It needs longProof and line M12 with its option blueprints; the run refuses it otherwise.</p>
          </>
        ) : null}
      </details>
      <details class="expert">
        <summary class="small">Edit as JSON</summary>
        {json}
      </details>
    </>
  );
}

/** `lineOptions` as typed fields: one fold per line that has options, each option entered as its default's type; the JSON box stays under "Edit as JSON". */
function LineOptions(props: { id: string; lines: readonly LineView[]; value: string; set: (value: string) => void; json: JSX.Element }) {
  const { id, lines, value, set, json } = props;
  const values = lineOptionValues(value);
  if (values === undefined) return json;
  return (
    <>
      <div class="subfields lines">
        {lines.map((line) => {
          const here = values[line.id] ?? {};
          const count = Object.keys(here).length;
          return (
            <details key={line.id} data-line={line.id} open={count > 0 ? true : undefined}>
              <summary class="small">
                {line.id}: {line.title}
                {count > 0 ? ` (${count} set)` : ""}
              </summary>
              {line.options.map((o) => {
                const sid = `${id}-${line.id}-${o.name}`;
                const put = (v: string) => set(setLineOption(value, line.id, o.name, o.kind, v));
                return (
                  <div key={o.name}>
                    <label for={sid} class="small">
                      {labelOf(o.name)} <code class="muted">{o.name}</code>
                    </label>
                    {o.kind === "boolean" ? (
                      <select id={sid} value={here[o.name] ?? ""} onChange={(e) => put((e.target as HTMLSelectElement).value)}>
                        <option value="">Default ({o.default === "true" ? "on" : "off"})</option>
                        <option value="true">On</option>
                        <option value="false">Off</option>
                      </select>
                    ) : (
                      <input id={sid} type={o.kind === "number" ? "number" : "text"} step="any" value={here[o.name] ?? ""} placeholder={o.default} spellcheck={false} onInput={(e) => put((e.target as HTMLInputElement).value)} />
                    )}
                  </div>
                );
              })}
            </details>
          );
        })}
      </div>
      <details class="expert">
        <summary class="small">Edit as JSON</summary>
        {json}
      </details>
    </>
  );
}

/** What `GET /api/parameters` says of `roles` (MM2): the roles, the ones that may carry `deeper`, and the escalation's default share. */
interface RoleChoices {
  roles: string[];
  deeper: string[];
  escalationShare: number;
}

/** One model picker: `provider/id`, chosen from the list (`list`, a datalist of the models with their price) or typed; the price of a listed one beneath. */
function ModelField(props: { id: string; label: JSX.Element; value: string; models: readonly ModelInfo[]; list: string; placeholder: string; put: (value: string | undefined) => void }) {
  const { id, label, value, models, list, placeholder, put } = props;
  const listed = models.find((m) => m.name === value.trim());
  return (
    <div>
      <label for={id} class="small">
        {label}
      </label>
      <input id={id} type="text" list={list} value={value} placeholder={placeholder} spellcheck={false} onInput={(e) => {
        const v = (e.target as HTMLInputElement).value.trim();
        put(v === "" ? undefined : v);
      }} />
      {value.trim() !== "" ? (
        <p class="muted small">{listed !== undefined ? modelLabel(listed) : "Not among the models of the providers with credentials here: it is looked up when you start, as harness solve looks it up, and refused if unknown."}</p>
      ) : null}
    </div>
  );
}

/**
 * `roles` as model pickers (plan change MM2): one per role, `deeper` for the roles that make calls at DP7 depth 1 or more, and the planner's
 * `escalation` with its share. The models are those of the providers with credentials, as `harness models PROVIDER` lists them, with their price; a
 * name typed by hand is looked up by the server when the run starts, with the command line's check. The sampling settings stay under "Edit as JSON",
 * which keeps what the pickers do not set.
 */
function Roles(props: { id: string; choices: RoleChoices; models: readonly ModelInfo[]; value: string; set: (value: string) => void; json: JSX.Element }) {
  const { id, choices, models, value, set, json } = props;
  if (!rolesReadable(value)) return json;
  const object = jsonObject(value) ?? {};
  const put = (path: string[], v: unknown) => set(setJsonPath(value, path, v));
  const text = (path: string[]): string => {
    const v = getPath(object, path);
    return v === undefined ? "" : String(v);
  };
  const list = `${id}-models`;
  return (
    <>
      <datalist id={list}>
        {models.map((m) => (
          <option key={m.name} value={m.name}>
            {modelLabel(m)}
          </option>
        ))}
      </datalist>
      <div class="subfields roles">
        {choices.roles.map((role) => (
          <details key={role} data-role={role} open={object[role] !== undefined ? true : undefined}>
            <summary class="small">
              {labelOf(role)}
              {text([role, "model"]) !== "" ? `: ${text([role, "model"])}` : ""}
            </summary>
            <ModelField id={`${id}-${role}`} label={<>Model <code class="muted">{role}.model</code></>} value={text([role, "model"])} models={models} list={list} placeholder="the run's model" put={(v) => put([role, "model"], v)} />
            {choices.deeper.includes(role) ? (
              <ModelField id={`${id}-${role}-deeper`} label={<>At the local redraft's depth (DP7 depth 1 or more) <code class="muted">{role}.deeper.model</code></>} value={text([role, "deeper", "model"])} models={models} list={list} placeholder={`the ${role}'s model`} put={(v) => put([role, "deeper", "model"], v)} />
            ) : null}
          </details>
        ))}
        <details data-role="escalation" open={object.escalation !== undefined ? true : undefined}>
          <summary class="small">Escalation, the planner's{text(["escalation", "model"]) !== "" ? `: ${text(["escalation", "model"])}` : ""}</summary>
          <ModelField id={`${id}-escalation`} label={<>Model after two rounds without Lean progress <code class="muted">escalation.model</code></>} value={text(["escalation", "model"])} models={models} list={list} placeholder="none" put={(v) => put(["escalation", "model"], v)} />
          <div>
            <label for={`${id}-escalation-maxShare`} class="small">
              Its most, as a share of the problem's allowance <code class="muted">escalation.maxShare</code>
            </label>
            <input id={`${id}-escalation-maxShare`} type="number" step="any" min="0" max="1" value={text(["escalation", "maxShare"])} placeholder={String(choices.escalationShare)} onInput={(e) => {
              const v = (e.target as HTMLInputElement).value.trim();
              put(["escalation", "maxShare"], v === "" ? undefined : Number.isFinite(Number(v)) ? Number(v) : v);
            }} />
          </div>
        </details>
      </div>
      <details class="expert">
        <summary class="small">Edit as JSON (and the sampling settings: temperature, topP, thinking)</summary>
        {json}
      </details>
    </>
  );
}

/** What the person typed, as the values a settings file holds: the filled-in fields only, or what is wrong with one of them. */
export function collectSettings(parameters: readonly ParameterView[], raw: Readonly<Record<string, string>>): { settings: Record<string, unknown>; error?: string } {
  const settings: Record<string, unknown> = {};
  for (const p of parameters) {
    const text = (raw[p.key] ?? "").trim();
    if (text === "") continue;
    switch (p.kind) {
      case "boolean":
        settings[p.key] = text === "true";
        break;
      case "integer":
      case "number": {
        const n = Number(text);
        if (!Number.isFinite(n)) return { settings, error: `${p.key} must be a number` };
        settings[p.key] = n;
        break;
      }
      case "list":
        settings[p.key] = text.split(",").map((x) => x.trim()).filter((x) => x !== "");
        break;
      case "json":
        try {
          settings[p.key] = JSON.parse(text) as unknown;
        } catch {
          return { settings, error: `${p.key} must be JSON, as in ${p.type}` };
        }
        break;
      default:
        settings[p.key] = text;
    }
  }
  return { settings };
}

function Field(props: { p: ParameterView; value: string; set: (value: string) => void; lines?: readonly LineView[]; agents?: AgentChoices; roles?: RoleChoices; models?: readonly ModelInfo[] }) {
  const { p, value, set, lines, agents, roles, models } = props;
  const id = `setting-${p.key}`;
  const shownDefault = p.solveDefault ?? p.default;
  const mark = p.solveDefault === undefined ? "" : p.solveDefault === "true" ? `on in ${p.solveSet}` : `${p.solveSet} default`;
  const on = (e: Event) => set((e.target as HTMLInputElement).value);
  const flat = p.kind === "json" ? flatFields(p.type) : undefined;
  const sub = flat !== undefined ? subValues(value) : undefined;
  const json = <textarea id={id} class="short" value={value} onInput={on} placeholder={shownDefault} spellcheck={false} aria-describedby={`${id}-help`} />;
  return (
    <div class={`setting${value.trim() !== "" ? " changed" : ""}`}>
      <label for={id}>
        <span class="setting-name">{labelOf(p.key)}</span> <code class="muted small">{p.key}</code>
        {p.status === "beta" || p.status === "experimental" ? <span class={`chip badge ${p.status}`}> {p.status}</span> : null}
        {mark !== "" ? <span class="chip badge solve-default"> {mark}</span> : null}
      </label>
      {p.key === "lineOptions" && lines !== undefined && lines.length > 0 ? (
        <LineOptions id={id} lines={lines} value={value} set={set} json={json} />
      ) : p.key === "externalAgent" && agents !== undefined ? (
        <ExternalAgent id={id} choices={agents} value={value} set={set} json={json} />
      ) : p.key === "roles" && roles !== undefined ? (
        <Roles id={id} choices={roles} models={models ?? []} value={value} set={set} json={json} />
      ) : p.kind === "boolean" || p.kind === "choice" ? (
        <select id={id} value={value} onChange={on} aria-describedby={`${id}-help`}>
          <option value="">Default ({shownDefault})</option>
          {p.kind === "boolean" ? (
            <>
              <option value="true">On</option>
              <option value="false">Off</option>
            </>
          ) : (
            (p.choices ?? []).map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))
          )}
        </select>
      ) : flat !== undefined && sub !== undefined ? (
        <>
          <div class="subfields">
            {flat.map((f) => {
              const sid = `${id}-${f.name}`;
              const put = (v: string) => set(subJson(flat, { ...sub, [f.name]: v }));
              return (
                <div key={f.name}>
                  <label for={sid} class="small">
                    {labelOf(f.name)}
                    {f.optional ? "" : " (needed when the setting is used)"}
                  </label>
                  {f.kind === "boolean" || f.kind === "choice" ? (
                    <select id={sid} value={sub[f.name] ?? ""} onChange={(e) => put((e.target as HTMLSelectElement).value)}>
                      <option value="">Default</option>
                      {(f.kind === "boolean" ? ["true", "false"] : (f.choices ?? [])).map((c) => (
                        <option key={c} value={c}>
                          {c === "true" ? "On" : c === "false" ? "Off" : c}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input id={sid} type={f.kind === "text" ? "text" : "number"} step={f.kind === "integer" ? "1" : "any"} value={sub[f.name] ?? ""} placeholder={f.type} spellcheck={false} onInput={(e) => put((e.target as HTMLInputElement).value)} />
                  )}
                </div>
              );
            })}
          </div>
          <details class="expert">
            <summary class="small">Edit as JSON</summary>
            {json}
          </details>
        </>
      ) : p.kind === "json" ? (
        json
      ) : (
        <input id={id} type={p.kind === "integer" || p.kind === "number" ? "number" : "text"} step={p.kind === "integer" ? "1" : "any"} value={value} onInput={on} placeholder={shownDefault} spellcheck={false} aria-describedby={`${id}-help`} />
      )}
      <p class="muted small" id={`${id}-help`}>
        {p.summary} {p.key === "lineOptions" && lines !== undefined && lines.length > 0 ? "Each line's options, with their defaults; a line takes them only when it is enabled." : p.key === "externalAgent" && agents !== undefined ? "Off unless an agent is chosen; documentation/library-builder.md, \"The connector\"." : p.key === "roles" && roles !== undefined ? "A role not named has the run's model; each call is charged at its own model's price." : p.kind === "json" && flat === undefined ? `JSON: ${p.type}.` : p.kind === "list" ? "Separate the items with commas." : ""}
      </p>
    </div>
  );
}

/** `command` is the command the form starts: `solve` leaves out the settings its own fields and flags take. */
export function SettingsPanel(props: { command: "solve" | "run"; defaults?: "v1" | "v2"; onChange: (settings: Record<string, unknown> | undefined, error: string | undefined) => void }) {
  const [list, setList] = useState<ParameterList | undefined>();
  const [failed, setFailed] = useState<string | undefined>();
  const [raw, setRaw] = useState<Record<string, string>>({});
  // The models the pickers of `roles` offer (MM2): those of the providers with credentials, as `harness models PROVIDER` lists them, with their price.
  const [models, setModels] = useState<ModelInfo[]>([]);

  useEffect(() => {
    get<{ providers: Provider[] }>("/api/providers").then(
      async (r) => {
        const lists = await Promise.all(r.providers.filter((p) => p.configured).map((p) => get<{ models: ModelInfo[] }>(`/api/providers/${encodeURIComponent(p.id)}/models`).then((m) => m.models, () => [] as ModelInfo[])));
        setModels(lists.flat());
      },
      () => setModels([]),
    );
  }, []);

  useEffect(() => {
    get<ParameterList>(props.command === "solve" ? `/api/parameters?command=solve&defaults=${props.defaults ?? "v2"}` : "/api/parameters").then(setList, (e) => setFailed(message(e)));
  }, [props.command, props.defaults]);

  const shown = (list?.parameters ?? []).filter((p) => props.command === "run" || p.solveFlag === undefined);
  const { onChange } = props;
  useEffect(() => {
    const { settings, error } = collectSettings(shown, raw);
    onChange(Object.keys(settings).length > 0 ? settings : undefined, error);
    // `shown` follows `list`, which is the only thing besides the fields that changes it.
  }, [raw, list]);

  if (failed !== undefined) return <Notice kind="warn">The settings could not be loaded: {failed}</Notice>;
  if (list === undefined) return <p class="muted">Loading the settings...</p>;
  const changed = Object.values(raw).filter((v) => v.trim() !== "").length;
  return (
    <section class="settings" aria-label="Settings">
      <details class="settings-all">
        <summary>
          Advanced settings{changed > 0 ? ` (${changed} changed)` : ""}
        </summary>
        <p class="muted">Every setting of a run, from the harness's own list. You can start without touching any. A field left empty is not sent: the run uses its default, shown in the field.</p>
        {changed > 0 ? (
          <div class="actions">
            <button type="button" class="ghost" onClick={() => setRaw({})}>
              Reset to the defaults
            </button>
          </div>
        ) : null}
        {list.groups.map((g) => {
          const here = shown.filter((p) => p.group === g.id);
          const basic = here.filter((p) => p.ui === "basic");
          const advanced = here.filter((p) => p.ui === "advanced");
          if (here.length === 0) return null;
          const field = (p: ParameterView) => <Field key={p.key} p={p} value={raw[p.key] ?? ""} set={(value) => setRaw((r) => ({ ...r, [p.key]: value }))} {...(list.lines !== undefined ? { lines: list.lines } : {})} {...(list.externalAgent !== undefined ? { agents: list.externalAgent } : {})} {...(list.roles !== undefined ? { roles: list.roles } : {})} models={models} />;
          return (
            <fieldset key={g.id} class="group" data-group={g.id}>
              <legend>{labelOf(g.id)}</legend>
              <p class="muted small">{g.summary}</p>
              {basic.map(field)}
              {advanced.length > 0 ? (
                <details>
                  <summary>More ({advanced.length})</summary>
                  {advanced.map(field)}
                </details>
              ) : null}
            </fieldset>
          );
        })}
      </details>
    </section>
  );
}
