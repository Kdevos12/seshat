import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { externalAgentChoices, readSettingsFile, RUN_PARAMETERS, setConfig, settingsFileKeys, solveDefaultsOf, solveSettings, studentLines } from "@seshat/orchestrator";
import { started, type Started } from "./helpers.ts";
import { Journal } from "@seshat/core";
import { fauxModels, tempDir } from "../../orchestrator/test/m0-helpers.ts";
import { plan } from "../src/commands.ts";

const open: Started[] = [];
async function server(): Promise<Started> {
  const s = await started();
  open.push(s);
  return s;
}
after(async () => {
  for (const s of open) await s.server.close();
});

describe("the catalogue the settings menu reads (GET /api/parameters)", () => {
  it("lists the entries a person sees, with their group, type, default, summary and status, and leaves out a hidden or internal one", async () => {
    const s = await server();
    const r = await s.call("GET", "/api/parameters");
    assert.equal(r.status, 200);
    const { groups, parameters } = r.json() as { groups: Array<{ id: string; summary: string }>; parameters: Array<Record<string, any>> };
    const keys = parameters.map((p) => p.key);
    const triage = parameters.find((p) => p.key === "triage");
    assert.deepEqual([triage?.group, triage?.kind, triage?.status, triage?.ui], [RUN_PARAMETERS.triage.group, "boolean", "experimental", "advanced"]);
    assert.equal(triage?.default, RUN_PARAMETERS.triage.default);
    assert.equal(triage?.summary, RUN_PARAMETERS.triage.summary);
    assert.deepEqual(parameters.find((p) => p.key === "cacheRetention")?.choices, ["none", "short", "long"]);
    for (const hidden of ["packetMode", "selection", "prompts", "optionalTools", "defaults"]) assert.equal(keys.includes(hidden), false, `${hidden} is not offered`);
    assert.deepEqual([...keys].sort(), [...settingsFileKeys()].sort(), "exactly the keys a settings file accepts");
    assert.equal(parameters.find((p) => p.key === "budget")?.solveFlag, "--max-usd");
    assert.deepEqual(groups.map((g) => g.id), [...new Set(parameters.map((p) => p.group))].sort((a, b) => groups.findIndex((g) => g.id === a) - groups.findIndex((g) => g.id === b)));
    assert.ok(groups.every((g) => g.summary !== ""));
  });

  it("for a solve, gives each entry the value solve really applies, derived from setConfig and studentLines (plan change UX2)", async () => {
    const s = await server();
    type Entry = { key: string; default: string; solveDefault?: string; solveSet?: string };
    const get = async (query: string) => ((await s.call("GET", `/api/parameters${query}`)).json() as { parameters: Entry[] }).parameters;
    const v2 = await get("?command=solve&defaults=v2");
    const of = (list: Entry[], key: string) => list.find((p) => p.key === key);
    for (const [key, shown] of [["budgetRounds", "true"], ["editTool", "true"], ["firstCases", "true"], ["budgetShare", "2"], ["lines", "M1, M10, M6"]] as const) {
      assert.equal(of(v2, key)?.solveDefault, shown, `${key} under v2`);
      assert.equal(of(v2, key)?.solveSet, "v2");
    }
    for (const p of v2) assert.equal(p.solveDefault, solveDefaultsOf("v2")[p.key], `${p.key} is what setConfig gives, nothing else`);
    assert.equal(of(v2, "lines")?.solveDefault, studentLines("v2").join(", "));
    assert.deepEqual(solveDefaultsOf("v2").budgetShare, String(setConfig("v2").budgetShare));
    const v1 = await get("?command=solve&defaults=v1");
    assert.equal(of(v1, "budgetRounds")?.solveDefault, undefined, "v1 has no rounds");
    assert.equal(of(v1, "lines")?.solveDefault, "M1, M10");
    assert.equal(of(await get("?command=solve"), "budgetRounds")?.solveDefault, "true", "solve without a set is the default set, v2");
    for (const plain of [await get(""), await get("?command=run")]) assert.equal(plain.some((p) => p.solveDefault !== undefined), false, "run and no command keep the RunConfig default");
    assert.equal((await s.call("GET", "/api/parameters?command=solve&defaults=v9")).status, 400);
  });

  it("lists every line that has options, each option typed by its default, from the registry (the fleet's bucketPrior and switchOnStall included)", async () => {
    const s = await server();
    const { lines } = (await (await s.call("GET", "/api/parameters")).json()) as { lines: Array<{ id: string; title: string; options: Array<{ name: string; kind: string; default: string }> }> };
    const fleet = lines.find((l) => l.id === "fleet");
    assert.ok(fleet !== undefined && fleet.title !== "");
    for (const name of ["bucketPrior", "switchOnStall"]) assert.deepEqual(fleet.options.find((o) => o.name === name), { name, kind: "boolean", default: "false" });
    const m12 = lines.find((l) => l.id === "M12");
    assert.ok(m12 !== undefined && m12.options.length > 0, "M12 has options");
    assert.ok(lines.every((l) => l.options.length > 0), "a line without options is left out");
    assert.ok(lines.every((l) => l.options.every((o) => ["boolean", "number", "text", "json"].includes(o.kind))));
  });

  it("needs the session's token", async () => {
    const s = await server();
    const response = await fetch(`${s.server.origin}/api/parameters`);
    assert.equal(response.status, 401);
  });
});

describe("starting a solve with settings", () => {
  const inputs = (s: Started) => (existsSync(join(s.runsDir, "_inputs")) ? readdirSync(join(s.runsDir, "_inputs")) : []);

  it("writes the chosen values to a settings file beside the statement and passes --settings", async () => {
    const s = await server();
    const r = await s.call("POST", "/api/jobs", { kind: "solve", statement: "x", mode: "prose", maxUsd: 1, settings: { triage: true, budgetShare: 3 } });
    assert.equal(r.status, 201);
    const command = r.json().job.command as string[];
    const flag = command.find((a) => a.startsWith("--settings="));
    assert.ok(flag, "the command got --settings");
    const file = flag.slice("--settings=".length);
    assert.ok(file.startsWith(join(s.runsDir, "_inputs")) && file.endsWith(".settings.json"));
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { triage: true, budgetShare: 3 });
    assert.equal(command.some((a) => /triage|budgetShare/.test(a)), false, "the values are not on the command line");
    // The command reads it with the reader `--settings` uses.
    assert.deepEqual(readSettingsFile(file, "solve").values, { triage: true, budgetShare: 3 });
  });

  it("passes no flag and writes no file when nothing was chosen", async () => {
    const s = await server();
    for (const settings of [undefined, {}]) {
      const r = await s.call("POST", "/api/jobs", { kind: "solve", statement: "x", mode: "prose", maxUsd: 1, ...(settings !== undefined ? { settings } : {}) });
      assert.equal(r.status, 201);
      assert.equal((r.json().job.command as string[]).some((a) => a.startsWith("--settings")), false);
    }
    assert.equal(inputs(s).some((n) => n.endsWith(".settings.json")), false);
  });

  it("refuses an invalid value, an unknown key and a key solve takes from a flag, starts nothing and writes nothing", async () => {
    const s = await server();
    const before = inputs(s).length;
    for (const [settings, message] of [
      [{ budgetShare: 0 }, /budgetShare must be above 0/],
      [{ triage: "yes" }, /"triage" must be a boolean/],
      [{ triag: true }, /unknown setting "triag"/],
      [{ defaults: "v1" }, /"defaults"/],
      [{ budget: { problemUsd: 1 } }, /--max-usd/],
      ["triage", /object/],
    ] as const) {
      const r = await s.call("POST", "/api/jobs", { kind: "solve", statement: "x", mode: "prose", maxUsd: 1, settings });
      assert.equal(r.status, 400, JSON.stringify(settings));
      assert.match(r.json().error, message);
    }
    assert.equal(inputs(s).length, before, "no file for a refused request");
    assert.equal((await s.call("GET", "/api/jobs")).json().jobs.length, 0, "nothing started");
  });
});

describe("the external coding agent of the settings panel (plan change EA6)", () => {
  const inputs = (s: Started) => (existsSync(join(s.runsDir, "_inputs")) ? readdirSync(join(s.runsDir, "_inputs")) : []);
  // What the hand-over needs besides the agent: longProof, triage and line M12 with its blueprints.
  const around = { triage: true, longProof: {}, lines: ["M12"], lineOptions: { M12: { blueprints: true } } };
  const agent = { agent: "claude-code", transport: "cli", unsandboxed: true, env: { ANTHROPIC_API_KEY: "${env:SESHAT_TEST_AGENT_KEY}" }, maxHoles: 2, rounds: 3, timeoutSec: 600, budgetUsd: 0.5 };
  const fileOf = (r: { json(): any }) => ((r.json().job.command as string[]).find((a) => a.startsWith("--settings=")) ?? "").slice("--settings=".length);

  it("offers the agents, the transports, the caps' defaults and which default commands report a cost", async () => {
    const s = await server();
    const { externalAgent } = (await s.call("GET", "/api/parameters?command=solve")).json() as { externalAgent: ReturnType<typeof externalAgentChoices> };
    assert.deepEqual(externalAgent, externalAgentChoices());
    assert.ok(externalAgent.agents.includes("claude-code") && externalAgent.transports.includes("acp"));
    assert.deepEqual(externalAgent.metered, [{ agent: "claude-code", transport: "cli" }]);
    assert.deepEqual(externalAgent.defaults, { maxHoles: 1, rounds: 2, timeoutSec: 900 });
  });

  it("writes externalAgent into the settings file with its ${env:NAME} as typed, and solve reads it, the variable expanded and hidden", async () => {
    const s = await server();
    const r = await s.call("POST", "/api/jobs", { kind: "solve", statement: "x", mode: "prose", maxUsd: 1, settings: { ...around, externalAgent: agent } });
    assert.equal(r.status, 201, JSON.stringify(r.json()));
    const file = fileOf(r);
    const text = readFileSync(file, "utf8");
    assert.deepEqual(JSON.parse(text).externalAgent, agent, "the file holds what the panel sent");
    assert.match(text, /"\$\{env:SESHAT_TEST_AGENT_KEY\}"/, "the reference, not a value");
    const before = process.env.SESHAT_TEST_AGENT_KEY;
    process.env.SESHAT_TEST_AGENT_KEY = "value-of-the-test-key";
    try {
      const read = readSettingsFile(file, "solve");
      assert.deepEqual(read.values.externalAgent, { ...agent, env: { ANTHROPIC_API_KEY: "value-of-the-test-key" }, secrets: ["value-of-the-test-key"] });
      assert.deepEqual(solveSettings({}, read).base.externalAgent, read.values.externalAgent, "solve takes it into its RunConfig");
      delete process.env.SESHAT_TEST_AGENT_KEY;
      assert.throws(() => readSettingsFile(file, "solve"), /SESHAT_TEST_AGENT_KEY.*is not set/);
    } finally {
      if (before === undefined) delete process.env.SESHAT_TEST_AGENT_KEY;
      else process.env.SESHAT_TEST_AGENT_KEY = before;
    }
  });

  it("with the agent off, writes the file it wrote before: no externalAgent, the same bytes", async () => {
    const s = await server();
    const r = await s.call("POST", "/api/jobs", { kind: "solve", statement: "x", mode: "prose", maxUsd: 1, settings: { triage: true, budgetShare: 3 } });
    assert.equal(readFileSync(fileOf(r), "utf8"), `${JSON.stringify({ triage: true, budgetShare: 3 }, null, 2)}\n`);
  });

  it("refuses a value of the agent's env in clear, an unmetered agent without allowUnmetered, and the agent without longProof, and writes nothing", async () => {
    const s = await server();
    const before = inputs(s).length;
    for (const [settings, message] of [
      [{ ...around, externalAgent: { ...agent, env: { ANTHROPIC_API_KEY: "sk-written-in-clear" } } }, /externalAgent\.env\.ANTHROPIC_API_KEY: write it as \$\{env:NAME\}/],
      [{ ...around, externalAgent: { ...agent, env: { "BAD NAME": "${env:X}" } } }, /is not a variable name/],
      [{ ...around, externalAgent: { ...agent, transport: "acp" } }, /reports no cost Seshat can count on.*allowUnmetered: true/],
      [{ externalAgent: agent }, /set longProof/],
    ] as const) {
      const r = await s.call("POST", "/api/jobs", { kind: "solve", statement: "x", mode: "prose", maxUsd: 1, settings });
      assert.equal(r.status, 400, JSON.stringify(settings));
      assert.match(r.json().error, message);
    }
    const ok = await s.call("POST", "/api/jobs", { kind: "solve", statement: "x", mode: "prose", maxUsd: 1, settings: { ...around, externalAgent: { ...agent, transport: "acp", allowUnmetered: true } } });
    assert.equal(ok.status, 201, "allowed unmetered");
    assert.equal(inputs(s).length - before, 2, "the statement and the settings of the one accepted request only");
  });
});

describe("the model pickers of roles (plan change MM2)", () => {
  // Three roles, a deeper model and an escalation, with a sampling setting the pickers do not show.
  const roles = {
    planner: { model: "faux/planner", settings: { temperature: 0.2 }, deeper: { model: "faux/strong" } },
    hole: { model: "faux/hole" },
    verifier: { model: "faux/verifier" },
    escalation: { model: "faux/strong", maxShare: 0.3 },
  };
  const withModels = async (): Promise<Started> => {
    const s = await started({ models: fauxModels(3, ["planner", "hole", "verifier", "strong"]).models });
    open.push(s);
    return s;
  };

  it("offers the roles, the ones that take deeper, and the escalation's default share", async () => {
    const s = await withModels();
    const { roles: choices } = (await s.call("GET", "/api/parameters?command=solve")).json() as { roles: { roles: string[]; deeper: string[]; escalationShare: number } };
    assert.deepEqual(choices, { roles: ["prover", "planner", "hole", "verifier", "consult"], deeper: ["planner", "hole"], escalationShare: 0.25 });
  });

  it("round-trips a settings file with three roles and an escalation: written as sent, read back by solve's reader", async () => {
    const s = await withModels();
    const r = await s.call("POST", "/api/jobs", { kind: "solve", statement: "x", mode: "prose", maxUsd: 1, model: "faux/prover", settings: { roles } });
    assert.equal(r.status, 201, r.text);
    const file = ((r.json().job.command as string[]).find((a) => a.startsWith("--settings=")) ?? "").slice("--settings=".length);
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { roles });
    assert.deepEqual(readSettingsFile(file, "solve").values.roles, roles);
  });

  it("refuses an unknown model with the command line's own check, naming the role, and starts and writes nothing", async () => {
    const s = await withModels();
    for (const [given, message] of [
      [{ ...roles, hole: { model: "faux/nonesuch" } }, /roles\.hole\.model "faux\/nonesuch": unknown model nonesuch of faux/],
      [{ ...roles, planner: { model: "faux/planner", deeper: { model: "faux/nonesuch" } } }, /roles\.planner\.deeper\.model "faux\/nonesuch"/],
      [{ ...roles, escalation: { model: "elsewhere/x" } }, /roles\.escalation\.model "elsewhere\/x": unknown provider elsewhere/],
      [{ escalation: { model: "faux/strong" } }, /goes with roles\.planner/],
    ] as const) {
      const r = await s.call("POST", "/api/jobs", { kind: "solve", statement: "x", mode: "prose", maxUsd: 1, settings: { roles: given } });
      assert.equal(r.status, 400, JSON.stringify(given));
      assert.match(r.json().error, message);
    }
    assert.equal(existsSync(join(s.runsDir, "_inputs")) ? readdirSync(join(s.runsDir, "_inputs")).length : 0, 0, "nothing written");
    assert.equal((await s.call("GET", "/api/jobs")).json().jobs.length, 0, "nothing started");
  });

  it("gives the command the keys of the roles' providers too, and only those", () => {
    const planned = plan("solve", { statement: "x", mode: "prose", maxUsd: 1, model: "acme/m", settings: { roles: { planner: { model: "faux/planner", deeper: { model: "other/deep" } }, hole: { model: "acme/m2" } } } }, { runsDir: "/nonexistent" });
    assert.deepEqual(planned.keys, { mode: "provider", provider: "acme", also: ["faux", "other"] });
    assert.deepEqual(plan("solve", { statement: "x", mode: "prose", maxUsd: 1, model: "acme/m" }, { runsDir: "/nonexistent" }).keys, { mode: "provider", provider: "acme" }, "no roles: as before");
  });

  it("gives a resumed run, and a campaign taken up again, the keys of the roles its journal recorded", () => {
    const runsDir = tempDir();
    const dir = join(runsDir, "run_roles");
    mkdirSync(dir, { recursive: true });
    const journal = Journal.open(dir, "run_roles");
    journal.emit("run.started", { runId: "run_roles", benchId: "b", problems: 1, host: "local", config: { model: "acme/m", roles: { planner: { model: "faux/planner", deeper: { model: "other/deep" } } }, consult: { model: "third/c" } } }, "orchestrator");
    journal.close();
    writeFileSync(join(dir, "resume.json"), JSON.stringify({ checkout: "/some/checkout" }));
    const scope = { mode: "provider", provider: "acme", also: ["faux", "other", "third"] };
    assert.deepEqual(plan("resume", { runId: "run_roles" }, { runsDir }).keys, scope);
    assert.deepEqual(plan("campaign", { runId: "run_roles" }, { runsDir }).keys, scope);
  });
});
