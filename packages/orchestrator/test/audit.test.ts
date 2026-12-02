import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { AUX_BEGIN, AUX_END, BlobStore, type HarnessEvent, PROOF_BEGIN, PROOF_END, sha256Hex } from "@seshat/core";
import { audit, auditCommand, renderAudit } from "../src/audit.ts";
import { lengthBuckets, referenceLength } from "../src/length.ts";
import { scriptedRun, type ScriptedSpec } from "./ablate-helpers.ts";
import { tempDir } from "./m0-helpers.ts";

const SKETCH = JSON.stringify({ aux: "lemma aux_one : True := by\n  sorry", proof: "exact aux_one" });
const LEAN_ERROR = `unsolved goals ${"x".repeat(400)}`;

function spec(): ScriptedSpec {
  return {
    problems: [
      { id: "easy", outcome: "proved", attempts: [{ outcome: "valid", usd: 0.2 }] },
      { id: "hard", outcome: "unsolved", attempts: [{ usd: 0.5, turns: 7 }, { usd: 0.25, turns: 3 }] },
    ],
    nodes: [
      { kind: "m12_sketch", claimId: "hard", data: { problemId: "hard", attemptId: "a", submission: sha256Hex(SKETCH), names: ["aux_one"], healthy: false, problem: "a hole states the target", dropped: ["aux_two"], planner: true, registered: false, holes: [] } },
      { kind: "m12_sketch", claimId: "hard", data: { problemId: "hard", attemptId: "b", submission: sha256Hex(SKETCH), names: [], healthy: true, repairOf: "a", registered: false, holes: [] } },
      // A hole's local redraft (DP7): not the problem's last sketch.
      { kind: "m12_sketch", claimId: "hard", data: { problemId: "hard", attemptId: "aux_one@00000c:draft", submission: sha256Hex("{}"), names: [], healthy: false, problem: "the draft proof has errors Lean reports", planner: true, fromInformal: true, redraftOf: "c", registered: true, holes: [] } },
      { kind: "m12_session", claimId: "hard", data: { problemId: "hard", taskId: "t", claimId: "c", session: 1, ok: false, usd: 0.1, reasons: [], verdict: "too_hard" } },
      { kind: "informal_proof", claimId: "hard", data: { problemId: "hard", accepted: false, passes: 0, required: 2, rounds: 3, verdicts: ["incorrect", "gap"], models: { planner: "faux/p", verifier: "faux/v" }, stop: "rounds", facts: [], hits: [] } },
      { kind: "hygiene", claimId: "hard", data: { check: "plausible", result: "no_counterexample" } },
    ],
  };
}

/** A scripted run with its blobs and transcripts, and the events the helper cannot write (a gate answer, Lean's errors). */
function build(dir = tempDir("audit-")) {
  const run = scriptedRun(spec(), dir);
  new BlobStore(join(dir, "blobs")).put(SKETCH);
  const attempts = run.events.filter((e) => e.type === "attempt.started").map((e) => (e as { data: { attemptId: string } }).data.attemptId);
  mkdirSync(join(dir, "transcripts"), { recursive: true });
  const call = (name: string) => ({ role: "assistant", content: [{ type: "toolCall", name, arguments: {} }] });
  // The proved problem's attempt is the first; the hard one's two follow.
  writeFileSync(join(dir, "transcripts", `${attempts[1]}.json`), JSON.stringify([call("lean_search"), call("lean_search"), call("lean_check")]));
  writeFileSync(join(dir, "transcripts", `${attempts[2]}.json`), JSON.stringify([call("compute")]));
  return { run, dir, attempts };
}

describe("harness audit", () => {
  it("makes a dossier for the problem that was not certified, and none for the certified one", () => {
    const { run, dir, attempts } = build();
    const claim = run.claims.hard as string;
    const extra = [
      { type: "validation.finished", data: { validationId: "v1", claimId: claim, method: "repl", verdict: "invalid", reasons: ["old error"], axioms: [], submissionHash: "h" } },
      { type: "validation.finished", data: { validationId: "v2", claimId: claim, method: "repl", verdict: "invalid", reasons: [LEAN_ERROR], axioms: [], submissionHash: "h" } },
      { type: "budget.gated", data: { problemId: "hard", site: "wave", action: "probe", by: "probe", estimateUsd: 1, remainingUsd: 5, budgetUsd: 5, share: 0.1, rung: 0, exploration: false, reason: "the probe" } },
      { type: "budget.gated", data: { problemId: "hard", site: "wave", action: "skip", by: "progress", estimateUsd: 1, remainingUsd: 4, budgetUsd: 5, share: 0.1, rung: 0, exploration: false, reason: "no Lean progress in the probe" } },
    ] as unknown as HarnessEvent[];
    const blobs = new BlobStore(join(dir, "blobs"));
    const result = audit({
      events: [...run.events, ...extra],
      blob: (h) => blobs.get(h),
      transcript: (id) => {
        try {
          return JSON.parse(readFileSync(join(dir, "transcripts", `${id}.json`), "utf8"));
        } catch {
          return undefined;
        }
      },
    });
    assert.equal(result.problems, 2);
    assert.equal(result.certified, 1);
    assert.deepEqual(result.dossiers.map((d) => d.problemId), ["hard"]);
    assert.equal(result.gateStopsAfterProbe, 1);
    // The two sessions of `hard` are in the dossier; the transcript of the second has no lean_check, the first has one.
    const d = result.dossiers[0]!;
    assert.deepEqual(d.sessions.map((s) => [s.attemptId, s.turns, s.leanChecks, s.tools]), [
      [attempts[1], 7, 1, { lean_search: 2, lean_check: 1 }],
      [attempts[2], 3, 0, { compute: 1 }],
    ]);
    assert.equal(result.sessions, 3);
    assert.equal(result.sessionsWithoutCheck, 2, "the certified problem's session recorded no check either");
    assert.ok(Math.abs(d.spendUsd - 0.75) < 1e-9);
    assert.deepEqual(d.spendBySite, { "prover.session": d.spendBySite["prover.session"] });
    assert.deepEqual(d.gate.map((g) => [g.action, g.by, g.reason]), [["probe", "probe", "the probe"], ["skip", "progress", "no Lean progress in the probe"]]);
    assert.equal(d.leanErrors.length, 2);
    assert.equal(d.leanErrors[1]?.length, 300);
    assert.equal(d.sketch?.text, "lemma aux_one : True := by\n  sorry\nexact aux_one");
    assert.equal(d.sketch?.healthy, true);
    assert.equal(d.sketch?.plannerRounds, 1);
    assert.equal(d.sketch?.repairs, 1);
    assert.deepEqual(d.sketch?.holeVerdicts, { too_hard: 1 });
    assert.deepEqual(d.informal?.verdicts, ["incorrect", "gap"]);
    assert.equal(d.informal?.accepted, false);
  });

  it("writes audit.md next to the journal and nothing into the journal", () => {
    const { dir } = build();
    const before = readFileSync(join(dir, "journal.jsonl"), "utf8");
    const lines: string[] = [];
    const file = auditCommand(dir, { out: (l) => lines.push(l) });
    assert.equal(file, join(dir, "audit.md"));
    const text = readFileSync(file, "utf8");
    assert.match(text, /^# Audit/);
    assert.match(text, /Problems: 2, certified: 1, not certified: 1/);
    assert.match(text, /^## Output tokens by role and kind$/m);
    assert.match(text, /^## Exploration moves$/m);
    assert.match(text, /\| Role \| Calls \| Output tokens \| Thinking \| Text \| Tool-call arguments \| Prose share \| Split covers \|/);
    assert.match(text, /^## `hard` \(unsolved\)/m);
    assert.match(text, /lean_search x2, lean_check x1/);
    assert.match(text, /lemma aux_one/);
    assert.match(text, /planner rounds: 1; repairs: 1/);
    assert.match(text, /plausible no_counterexample/);
    assert.match(text, /\*\*Formal-cost triage\*\*: short \(computed from the journal now\): no informal proof was accepted/);
    assert.doesNotMatch(text, /^## `easy`/m, "a certified problem has no dossier, only a row in the length table");
    assert.equal(readFileSync(join(dir, "journal.jsonl"), "utf8"), before);
    assert.ok(lines.some((l) => l.includes("audit.md")));
  });

  it("counts the exploration moves of the run's problems, journaled by the router or computed from the statement (plan change CX1)", () => {
    const { run } = build();
    const extra = [
      { type: "node.recorded", data: { nodeId: "n_moves", kind: "battery_run", claimId: run.claims.hard, data: { statement: "s", domains: ["general"], moves: ["E2", "E9"], tries: [], cpuMs: 0, budgetSec: 1 } } },
      { type: "claim.created", data: { claimId: "c_poly", statementId: "sid_poly", statement: "(x y : ℝ) : 2 * x * y ≤ x ^ 2 + y ^ 2", origin: "bench:scripted", status: "open", kind: "formal" } },
      { type: "problem.registered", data: { problemId: "poly", claimId: "c_poly", target: "poly", source: { repo: "r", rev: "x", path: "Bench.lean" }, domain: [] } },
    ] as unknown as HarnessEvent[];
    const a = audit({ events: [...run.events, ...extra] });
    assert.deepEqual(a.moves.problems.map((p) => [p.problemId, p.moves, p.from, p.certified]), [
      ["easy", [], "statement", true],
      ["hard", ["E2", "E9"], "journal", false],
      ["poly", ["E3", "E6"], "statement", false],
    ]);
    assert.deepEqual(a.moves.counts.filter((c) => c.problems > 0).map((c) => [c.move, c.problems, c.certified]), [["E2", 1, 0], ["E3", 1, 0], ["E6", 1, 0], ["E9", 1, 0]]);
    assert.equal(a.moves.counts.length, 12);
    const text = renderAudit(a, "Audit").join("\n");
    assert.match(text, /1 journaled by M10's router, 2 computed now from the statement, 0 with no statement/);
    assert.match(text, /^\| E6 \| a certificate of a bound or an impossibility \| 1 \| 0 \|$/m);
    assert.match(text, /^\| E12 \| growth or asymptotics \| 0 \| 0 \|$/m);
  });

  it("writes one section per arm of an ablation directory", () => {
    const root = mkdtempSync(join(tempDir("audit-ab-"), "x-"));
    for (const arm of ["solve-v2", "solve-v2-cards"]) {
      const { dir } = build(join(root, "arms", arm, "measure"));
      void dir;
    }
    auditCommand(root, { out: () => undefined });
    const text = readFileSync(join(root, "audit.md"), "utf8");
    assert.match(text, /^# Audit of an ablation/);
    assert.match(text, /^## Arm solve-v2$/m);
    assert.match(text, /^## Arm solve-v2-cards$/m);
    assert.equal((text.match(/^### `hard`/gm) ?? []).length, 2);
  });

  it("shows a reference solution beside the dossier, marked as a person's", () => {
    const { dir } = build();
    const ref = tempDir("audit-ref-");
    writeFileSync(join(ref, "hard.md"), "By induction on `n`.\n```lean\nexact foo\n```\n");
    writeFileSync(join(ref, "easy.md"), "never shown: the problem was certified");
    auditCommand(dir, { reference: ref, out: () => undefined });
    const text = readFileSync(join(dir, "audit.md"), "utf8");
    assert.match(text, /Reference solution\*\* \(supplied by a person; never read by a solving run\)/);
    assert.match(text, /By induction on `n`/);
    assert.doesNotMatch(text, /never shown/);
    auditCommand(dir, { out: () => undefined });
    assert.doesNotMatch(readFileSync(join(dir, "audit.md"), "utf8"), /Reference solution/);
  });

  it("measures the length of every problem, and the success against reference length", () => {
    const { run, dir, attempts } = build();
    const blobs = new BlobStore(join(dir, "blobs"));
    // The certified proof: no markers, so the whole text is counted; 3 of its 6 lines are Lean.
    const proved = "import Mathlib\n-- a comment\n\n/- a block\n   comment -/\ntheorem easy : True := by\n  trivial\n";
    // The last failed file of `hard`: two regions, two aux_ lemmas, 4 Lean lines in all.
    const failed = `${AUX_BEGIN}\nlemma aux_a : True := by\n  trivial\ntheorem aux_b : True := aux_a\n${AUX_END}\ntheorem hard : True := by\n${PROOF_BEGIN}\n  sorry\n${PROOF_END}\n`;
    const input = JSON.stringify({ snippets: [{ id: "x", code: "x".repeat(1000) }] });
    const ids = { proved: blobs.put(proved), failed: blobs.put(failed), input: blobs.put(input) };
    const hardClaim = run.claims.hard as string;
    const extra = [
      { type: "validation.finished", data: { validationId: "v1", claimId: run.claims.easy, method: "kernel_replay", verdict: "valid", reasons: [], axioms: [], submissionHash: ids.proved } },
      { type: "validation.finished", data: { validationId: "v2", claimId: hardClaim, method: "repl", verdict: "invalid", reasons: ["e"], axioms: [], submissionHash: ids.failed } },
      { type: "tool_run.started", data: { toolRunId: "tr_c1", capability: "lean.check", implementation: "x", version: "1", inputHash: ids.input, attemptId: attempts[1] } },
      { type: "tool_run.finished", data: { toolRunId: "tr_c1", outcome: "ok", durationMs: 2500 } },
    ] as unknown as HarnessEvent[];
    const result = audit({
      events: [...run.events, ...extra],
      blob: (h) => blobs.get(h),
      referenceLength: (id) => (id === "easy" ? { lines: 10, theorems: 1, from: "lean" } : id === "hard" ? { lines: 150, theorems: 9, from: "md" } : undefined),
    });
    const [easy, hard] = [result.lengths.find((r) => r.problemId === "easy")!, result.lengths.find((r) => r.problemId === "hard")!];
    assert.equal(easy.status, "certified");
    assert.deepEqual(easy.file, { source: "certified_validation", counted: "file", lines: 3, chars: proved.length, theorems: 1 });
    assert.equal(easy.auxLemmas, 0);
    assert.equal(hard.status, "not certified");
    assert.equal(hard.file?.source, "last_failed_validation");
    assert.equal(hard.file?.counted, "regions");
    assert.equal(hard.file?.lines, 4);
    assert.equal(hard.auxLemmas, 2);
    assert.deepEqual(hard.holes, { count: 0, dropped: 0, healthy: true, verdicts: { too_hard: 1 } });
    assert.equal(hard.leanCheckRuns, 1);
    assert.deepEqual(hard.checkTimes, [{ chars: 1000, ms: 2500 }]);
    assert.deepEqual(hard.stopReasons, { model: 2 });
    assert.equal(easy.leanChecks, undefined, "the helper's attempts record no check count: not recorded, not guessed");
    const rows = Object.fromEntries(lengthBuckets(result.lengths).map((b) => [b.bucket, b]));
    assert.deepEqual(rows["<30"], { bucket: "<30", total: 1, certified: 1, medianCertifiedLines: 3 });
    assert.deepEqual(rows["100-299"], { bucket: "100-299", total: 1, certified: 0 });
    assert.deepEqual(rows["no reference"], { bucket: "no reference", total: 0, certified: 0 });
  });

  it("counts reference lengths from a .lean file and from the Lean blocks of a .md, and writes the table and length.json", () => {
    const { dir } = build();
    const ref = tempDir("audit-reflen-");
    writeFileSync(join(ref, "easy.lean"), "-- header\nimport Mathlib\n\n/-- doc -/\ntheorem a : True := trivial\nlemma b : True := trivial\n");
    writeFileSync(join(ref, "hard.md"), "Prose.\n```lean\ntheorem h1 : True := by\n  trivial\n```\nMore.\n```python\nnot lean\n```\n");
    assert.deepEqual(referenceLength(ref, "easy"), { lines: 3, theorems: 2, from: "lean" });
    assert.deepEqual(referenceLength(ref, "hard"), { lines: 2, theorems: 1, from: "md" });
    assert.equal(referenceLength(ref, "none"), undefined);
    auditCommand(dir, { reference: ref, out: () => undefined });
    const text = readFileSync(join(dir, "audit.md"), "utf8");
    assert.match(text, /^## Length$/m);
    assert.match(text, /\| `easy` \| certified \| not recorded \|/);
    assert.match(text, /\| `hard` \| not certified \|.* \| 2 \(1\) \|$/m);
    assert.match(text, /\| <30 \| 1 \/ 2 \| not recorded \|/);
    assert.match(text, /\| no reference \| 0 \/ 0 \|/);
    const json = JSON.parse(readFileSync(join(dir, "length.json"), "utf8")) as { records: Array<{ arm: string; problemId: string; reference?: { lines: number } }> };
    assert.deepEqual(json.records.map((r) => [r.arm, r.problemId, r.reference?.lines]), [["run", "easy", 3], ["run", "hard", 2]]);
  });

  it("keeps one set of length records per arm of an ablation directory", () => {
    const root = mkdtempSync(join(tempDir("audit-len-ab-"), "x-"));
    for (const arm of ["a", "b"]) build(join(root, "arms", arm, "measure"));
    auditCommand(root, { out: () => undefined });
    const json = JSON.parse(readFileSync(join(root, "length.json"), "utf8")) as { records: Array<{ arm: string }> };
    assert.deepEqual(json.records.map((r) => r.arm), ["a", "a", "b", "b"]);
    assert.equal((readFileSync(join(root, "audit.md"), "utf8").match(/^### Length$/gm) ?? []).length, 2);
  });

  it("fits the planted slopes of a simulated run, and says when there are too few points (plan change VL2)", () => {
    const blobs = new Map<string, string>();
    const put = (text: string) => {
      const h = sha256Hex(text);
      blobs.set(h, text);
      return h;
    };
    // Three frozen lemmas of 2, 2 and 3 Lean lines (a comment line is not counted).
    const lemmas = ["lemma aux_l1 : True := by\n  trivial", "lemma aux_l2 : 1 = 1 := by\n  -- a comment\n  rfl", "lemma aux_l3 : 2 = 2 := by\n  skip\n  rfl"];
    const hashes = lemmas.map(put);
    const events: unknown[] = [
      { type: "run.started", data: { runId: "run_vl2" } },
      { type: "claim.created", data: { claimId: "P", statement: "True" } },
      { type: "problem.registered", data: { problemId: "p", claimId: "P" } },
      { type: "attempt.started", data: { attemptId: "a1", claimId: "P" } },
    ];
    // Planted: 5000 input tokens plus 300 per frozen link; a check takes 1 s plus 0.25 s per locked-prefix line.
    let n = 0;
    const request = (links: number) => {
      events.push({ type: "attempt.charged", data: { attemptId: "a1", usd: 0.25, inputTokens: 5000 + 300 * links, outputTokens: 10 } });
      events.push({ type: "model_call.finished", data: { modelCallId: `mc${n}`, line: "M12", problemId: "p", model: "faux/m", outcome: "ok", requestHash: "r", durationMs: 0, usd: 0.625, inputTokens: 5000 + 300 * links, outputTokens: 10 } });
    };
    const check = (locked: string[], aux: string, lines: number) => {
      const code = `import Mathlib\n\n${locked.join("\n\n")}\n\n${AUX_BEGIN}\n${aux}\n${AUX_END}\ntheorem p : True := by\n  ${PROOF_BEGIN}\n  sorry\n  ${PROOF_END}\n`;
      const id = `tr${n++}`;
      events.push({ type: "tool_run.started", data: { toolRunId: id, capability: "lean.check", implementation: "x", version: "1", inputHash: put(JSON.stringify({ snippets: [{ id: "s", code }] })) } });
      events.push({ type: "tool_run.finished", data: { toolRunId: id, outcome: "ok", durationMs: 1000 + 250 * lines } });
    };
    const freeze = (k: number) => events.push({ type: "node.recorded", data: { nodeId: `al${k}`, kind: "accepted_lemmas", claimId: "P", data: { attemptId: "a1", problemId: "p", names: [], lemmas: [{ name: `aux_l${k + 1}`, statementId: "s", proofHash: hashes[k] }] } } });
    request(0);
    check([], "", 0);
    // A lemma in the AUX region is not in the locked prefix.
    check([], lemmas[2] as string, 0);
    // A resent response is no request of its own.
    events.push({ type: "attempt.charged", data: { attemptId: "a1", usd: 0, inputTokens: 999999, outputTokens: 0, retry: { retry: 1, error: "reset", delayMs: 1 } } });
    freeze(0);
    request(1);
    check([lemmas[0] as string], lemmas[2] as string, 2);
    freeze(1);
    request(2);
    check([lemmas[0] as string, lemmas[1] as string], "", 4);
    freeze(2);
    request(3);
    check(lemmas, "", 7);
    // A timed-out check is left out: its time is the limit, not Lean's.
    events.push({ type: "tool_run.started", data: { toolRunId: "late", capability: "lean.check", implementation: "x", version: "1", inputHash: put(JSON.stringify({ snippets: [{ id: "s", code: lemmas.join("\n") }] })) } });
    events.push({ type: "tool_run.finished", data: { toolRunId: "late", outcome: "timeout", durationMs: 600000 } });
    // Holes: h1 refuted, h2 suspected false, h3 abandoned by the refinement round, h4 proved, h5 a hole of h4's redraft, open.
    const sketch = (id: string, holes: string[], extra: Record<string, unknown> = {}) =>
      events.push({ type: "node.recorded", data: { nodeId: id, kind: "m12_sketch", claimId: "P", data: { problemId: "p", attemptId: id, submission: "x", names: holes, healthy: true, registered: true, holes, ...extra } } });
    sketch("s1", ["h1", "h2", "h3"]);
    sketch("s2", ["h1", "h2", "h4"], { planner: true, round: 1 });
    sketch("s3", ["h5"], { planner: true, fromInformal: true, redraftOf: "h4" });
    const session = (claimId: string, usd: number) => events.push({ type: "node.recorded", data: { nodeId: `n${n++}`, kind: "m12_session", claimId: "P", data: { problemId: "p", taskId: "t", claimId, session: 1, ok: false, usd, reasons: [] } } });
    session("h1", 0.3);
    session("h2", 0.2);
    session("h2", 0.1);
    session("h3", 0.1);
    session("h4", 0.4);
    session("h5", 0.5);
    events.push({ type: "node.recorded", data: { nodeId: "sf", kind: "suspect_false", claimId: "h2", data: { problemId: "p", source: "plausible", checked: false } } });
    events.push({ type: "claim.status_changed", data: { claimId: "h1", from: "open", to: "refuted" } });
    events.push({ type: "claim.status_changed", data: { claimId: "h4", from: "open", to: "proved" } });
    const a = audit({ events: events as HarnessEvent[], blob: (h) => blobs.get(h) });
    const near = (x: number | undefined, y: number) => assert.ok(x !== undefined && Math.abs(x - y) < 1e-9, `${x} is not ${y}`);
    assert.equal(a.slopes.checkSeconds.n, 5);
    near(a.slopes.checkSeconds.slope, 0.25);
    near(a.slopes.checkSeconds.intercept, 1);
    assert.equal(a.slopes.inputTokens.n, 8);
    near(a.slopes.inputTokens.slope, 300);
    near(a.slopes.inputTokens.intercept, 5000);
    const w = a.slopes.holeWaste;
    near(w.usd.false, 0.3);
    near(w.usd.suspect, 0.3);
    near(w.usd.abandoned, 0.1);
    assert.deepEqual(w.holes, { false: 1, suspect: 1, abandoned: 1 });
    near(w.spendUsd, 3.5);
    near(w.share, 0.2);
    near(w.sessionsUsd, 1.6);
    near(a.lengths[0]?.holeWaste?.share, 0.2);
    const text = renderAudit(a, "Audit").join("\n");
    assert.match(text, /locked prefix in the checked code: n = 5: 0\.25 s per line, intercept 1 s\./);
    assert.match(text, /frozen links of the request's problem: n = 8: 300 tokens per link, intercept 5000 tokens\./);
    assert.match(text, /\$0\.7000 of \$3\.5000 .*\(20\.0%\)/);

    // Two checks and no frozen link: too few points for the first fit, no spread for the second.
    const few = audit({ events: events.slice(0, 4).concat(events.filter((e) => ["tool_run.started", "tool_run.finished"].includes((e as { type: string }).type)).slice(0, 4), [events[4], events[5], events[4]]) as HarnessEvent[], blob: (h) => blobs.get(h) });
    assert.equal(few.slopes.checkSeconds.n, 2);
    assert.equal(few.slopes.checkSeconds.slope, undefined);
    assert.match(few.slopes.checkSeconds.reason ?? "", /too few points/);
    assert.equal(few.slopes.inputTokens.n, 3);
    assert.match(few.slopes.inputTokens.reason ?? "", /no spread/);
    const fewText = renderAudit(few, "Audit").join("\n");
    assert.match(fewText, /n = 2: too few points to fit \(at least 3\)\./);
    assert.match(fewText, /no hole session recorded/);
  });

  it("writes the run's slopes into length.json beside the records (plan change VL2)", () => {
    const { dir } = build();
    auditCommand(dir, { out: () => undefined });
    const json = JSON.parse(readFileSync(join(dir, "length.json"), "utf8")) as { slopes: Array<{ arm: string; checkSeconds: { n: number }; holeWaste: { sessionsUsd: number } }> };
    assert.deepEqual(json.slopes.map((s) => [s.arm, s.checkSeconds.n]), [["run", 0]]);
    assert.ok(Math.abs((json.slopes[0]?.holeWaste.sessionsUsd ?? 0) - 0.1) < 1e-9);
  });
});
