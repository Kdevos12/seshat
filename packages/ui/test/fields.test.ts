import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { RUN_PARAMETERS } from "@seshat/orchestrator";
import { argvOf, envOf, envText, flatFields, getPath, isMetered, jsonObject, labelOf, lineOptionValues, modelLabel, rolesReadable, setJsonPath, setLineOption, subJson, subValues } from "../web/src/fields.ts";

describe("the settings panel's fields (UX9)", () => {
  it("names a key in words, the key itself kept beside it", () => {
    assert.equal(labelOf("budgetShare"), "Budget share");
    assert.equal(labelOf("capUsd"), "Cap USD");
    assert.equal(labelOf("llmJudge"), "LLM judge");
    assert.equal(labelOf("timeoutSec"), "Timeout (seconds)");
    assert.equal(labelOf("triage"), "Triage");
  });

  it("gives a flat object type typed fields, and leaves a nested or untyped one to its JSON box", () => {
    assert.deepEqual(flatFields("{ maxSorries?: integer >= 1, timeoutSec?: number >= 1 }"), [
      { name: "maxSorries", optional: true, kind: "integer", type: "integer >= 1" },
      { name: "timeoutSec", optional: true, kind: "number", type: "number >= 1" },
    ]);
    assert.deepEqual(flatFields("{ schedule?: geometric | luby, base?: integer }")?.[0], { name: "schedule", optional: true, kind: "choice", choices: ["geometric", "luby"], type: "geometric | luby" });
    assert.equal(flatFields("{ problemUsd: number > 0 }")?.[0]?.optional, false);
    assert.equal(flatFields("{ show?: boolean, weights?: Record<kind, number> }"), undefined, "a Record stays JSON");
    assert.equal(flatFields("{ limit: { tokens?, usd? }, narrative: boolean }"), undefined, "a nested object stays JSON");
    assert.equal(flatFields("{ share?, floor? }"), undefined, "a field without its type stays JSON");
    assert.equal(flatFields("string[]"), undefined);
  });

  it("parses every JSON setting of the catalogue without throwing, and gives the flat ones fields", () => {
    const json = Object.entries(RUN_PARAMETERS as Record<string, { type: string }>).filter(([, p]) => p.type.trim().startsWith("{"));
    assert.ok(json.length > 0);
    for (const [key, p] of json) {
      const fields = flatFields(p.type);
      if (fields !== undefined) for (const f of fields) assert.match(f.name, /^\w+$/, `${key}: ${f.name}`);
    }
    assert.ok(flatFields(RUN_PARAMETERS.sorryBattery.type) !== undefined, "sorryBattery gets fields");
  });

  it("writes only the filled sub-fields, typed, and reads them back", () => {
    const fields = flatFields("{ maxSorries?: integer >= 1, reflect?: boolean, schedule?: geometric | luby, model?: provider/id }") ?? [];
    assert.equal(subJson(fields, {}), "", "nothing filled: nothing sent");
    const text = subJson(fields, { maxSorries: "4", reflect: "false", schedule: "luby", model: " " });
    assert.deepEqual(JSON.parse(text), { maxSorries: 4, reflect: false, schedule: "luby" });
    assert.deepEqual(subValues(text), { maxSorries: "4", reflect: "false", schedule: "luby" });
    assert.deepEqual(subValues(""), {});
    assert.equal(subValues("[1]"), undefined, "not an object: the JSON box stays the editor");
    assert.equal(subValues("{bad"), undefined);
  });

  it("sets and clears one line option in lineOptions, typed by its default, and drops a line left with none", () => {
    let text = setLineOption("", "fleet", "bucketPrior", "boolean", "true");
    assert.equal(text, '{"fleet":{"bucketPrior":true}}');
    text = setLineOption(text, "fleet", "switchOnStall", "boolean", "false");
    text = setLineOption(text, "M12", "drafts", "number", "3");
    text = setLineOption(text, "M6", "framing", "text", "123");
    assert.deepEqual(JSON.parse(text), { fleet: { bucketPrior: true, switchOnStall: false }, M12: { drafts: 3 }, M6: { framing: "123" } });
    assert.deepEqual(lineOptionValues(text), { fleet: { bucketPrior: "true", switchOnStall: "false" }, M12: { drafts: "3" }, M6: { framing: "123" } });
    text = setLineOption(text, "M12", "drafts", "number", "");
    assert.equal(JSON.parse(text).M12, undefined, "a line with no option left is dropped");
    assert.equal(setLineOption('{"M1":{"a":1}}', "M1", "a", "number", ""), "", "no option at all is the empty text");
    assert.deepEqual(JSON.parse(setLineOption("", "M3", "limit", "json", '{"n": 2}')), { M3: { limit: { n: 2 } } });
    assert.equal(lineOptionValues("[1]"), undefined, "not an object of objects: the JSON box alone");
    assert.equal(lineOptionValues('{"M1": 3}'), undefined);
  });

  it("sets and clears one value of a JSON object by its path, keeps the other keys, and drops what is left empty (EA6, MM2)", () => {
    let text = setJsonPath("", ["agent"], "codex");
    assert.equal(text, '{"agent":"codex"}');
    text = setJsonPath(text, ["repo"], "/some/project");
    text = setJsonPath(text, ["maxHoles"], 2);
    text = setJsonPath(text, ["acp", "deny"], ["fetch"]);
    assert.deepEqual(JSON.parse(text), { agent: "codex", repo: "/some/project", maxHoles: 2, acp: { deny: ["fetch"] } });
    text = setJsonPath(text, ["acp", "deny"], undefined);
    assert.equal(JSON.parse(text).acp, undefined, "an object left empty is dropped");
    assert.equal(setJsonPath('{"agent":"codex"}', ["agent"], undefined), "", "nothing left: the setting is not sent");
    assert.deepEqual(jsonObject(""), {});
    assert.equal(jsonObject("[1]"), undefined);
    assert.equal(jsonObject("{bad"), undefined);
  });

  it("writes the agent's variables as references only, and reads them back (EA6)", () => {
    assert.deepEqual(envOf("ANTHROPIC_API_KEY, OPENAI_API_KEY=MY_KEY"), { ANTHROPIC_API_KEY: "${env:ANTHROPIC_API_KEY}", OPENAI_API_KEY: "${env:MY_KEY}" });
    assert.equal(envOf("  , "), undefined, "nothing named: no env");
    assert.equal(envText({ ANTHROPIC_API_KEY: "${env:ANTHROPIC_API_KEY}", OPENAI_API_KEY: "${env:MY_KEY}" }), "ANTHROPIC_API_KEY, OPENAI_API_KEY=MY_KEY");
    assert.equal(envText(undefined), "");
    assert.equal(envText({ KEY: "a value in clear" }), undefined, "a value that is not a reference: the JSON box alone, which the server refuses");
    assert.deepEqual(argvOf(" bwrap  --ro-bind / / "), ["bwrap", "--ro-bind", "/", "/"]);
    assert.equal(argvOf("  "), undefined);
  });

  it("reads whether an agent reports a cost from the server's list, a command of the person's never (EA6)", () => {
    const choices = { metered: [{ agent: "claude-code", transport: "cli" }] };
    assert.equal(isMetered({ agent: "claude-code" }, choices), true, "the transport's default is cli");
    assert.equal(isMetered({ agent: "claude-code", transport: "acp" }, choices), false);
    assert.equal(isMetered({ agent: "claude-code", command: "my-agent {model}" }, choices), false);
    assert.equal(isMetered({ agent: "codex" }, choices), false);
  });

  it("round-trips roles with three roles and an escalation through the pickers, the sampling settings kept (MM2)", () => {
    const file = { planner: { model: "faux/planner", settings: { temperature: 0.2 }, deeper: { model: "faux/strong" } }, hole: { model: "faux/hole" }, verifier: { model: "faux/verifier" }, escalation: { model: "faux/strong", maxShare: 0.3 } };
    const text = JSON.stringify(file);
    assert.equal(rolesReadable(text), true);
    // What each picker shows, read from the file.
    const shown: Array<[string[], unknown]> = [["planner", "model"], ["planner", "deeper", "model"], ["hole", "model"], ["verifier", "model"], ["escalation", "model"], ["escalation", "maxShare"]].map((path) => [path, getPath(file, path)]);
    assert.deepEqual(shown.map(([, v]) => v), ["faux/planner", "faux/strong", "faux/hole", "faux/verifier", "faux/strong", 0.3]);
    // The same values put back by the pickers, from an empty setting, and the sampling setting through the JSON box: the file again.
    let built = "";
    for (const [path, v] of shown) built = setJsonPath(built, path, v);
    built = setJsonPath(built, ["planner", "settings"], { temperature: 0.2 });
    assert.deepEqual(JSON.parse(built), file);
    // One picker changed: the rest as it was; a picker emptied: its role gone when nothing else is left in it.
    assert.deepEqual(JSON.parse(setJsonPath(text, ["hole", "model"], "faux/other")), { ...file, hole: { model: "faux/other" } });
    assert.deepEqual(JSON.parse(setJsonPath(text, ["verifier", "model"], undefined)).verifier, undefined);
    assert.deepEqual(JSON.parse(setJsonPath(text, ["planner", "model"], undefined)).planner, { settings: { temperature: 0.2 }, deeper: { model: "faux/strong" } });
    assert.equal(rolesReadable('{"hole": "faux/hole"}'), false, "a role that is not an object: the JSON box alone");
    assert.equal(rolesReadable('{"hole": {"model": 3}}'), false);
    assert.equal(rolesReadable(""), true);
    assert.equal(modelLabel({ name: "faux/hole", inputPrice: 3, outputPrice: 15 }), "faux/hole ($3/$15 per million input/output tokens)");
  });
});
