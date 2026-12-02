import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AssistantMessage,
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  type FauxProviderHandle,
  type FauxResponseStep,
  type MutableModels,
} from "@earendil-works/pi-ai";
import { type BenchFilter, buildIndex, DISCRETE, type BenchIndex } from "@seshat/bench";
import { type HarnessEvent, type LeanCertifier, type LeanCheckOptions, type LeanCheckResult, type LeanChecker, type LeanSnippet, PROOF_BEGIN, PROOF_END, readEvents } from "@seshat/core";
import type { LineRegistry } from "@seshat/lines";
import { leanCertifyImplementation, leanCheckImplementation, loadCatalog, Registry, type HostProfile } from "@seshat/registry";
import { FakeChecker, type FakeLeanAnswer } from "../../core/test/fake-lean.ts";
import type { FakeSage } from "./fixtures/fake-sage.ts";
import { DEFAULT_CONFIG, REPO_ROOT, resumeBench, runBench, type RunConfig, type RunOptions, type RunResult, type TurnProcess } from "../src/index.ts";
import type { RetryPolicy } from "../src/retry.ts";

/**
 * The retry policy of the runs of these tests: a request that a transient error cut is sent again at once, so that no
 * test waits the seconds of `REQUEST_RETRY` unless it asks for them (documentation/m0-loop.md, "Transient errors").
 */
export const TEST_RETRY: RetryPolicy = { retries: 3, baseDelayMs: 1, maxDelayMs: 1 };

export const DEMO_FILE = `import FormalConjectures.Util.ProblemImports

namespace Demo

/-- Adding zero changes nothing. -/
@[category research solved, AMS 11]
theorem add_zero' (n : ℕ) : n + 0 = n := by
  sorry

/-- Doubling is adding. -/
@[category research solved, AMS 5]
theorem two_mul' (n : ℕ) : 2 * n = n + n := by
  sorry

end Demo
`;

export function tempDir(prefix = "mh-m0-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

/**
 * A directory of Lean environments for `SESHAT_LEAN_ENV_DIR`: the repository's `lean/env/*.toml` and no
 * project, as a fresh checkout has them. A `harness` that a test runs with it sees every environment
 * unresolved, whatever `harness lean-env resolve` or `build` left in `lean/env/` on this machine.
 */
export function freshLeanEnvDir(): string {
  const dir = tempDir("mh-lean-env-");
  const source = join(REPO_ROOT, "lean", "env");
  for (const name of readdirSync(source)) if (name.endsWith(".toml")) cpSync(join(source, name), join(dir, name));
  return dir;
}

/** A checkout with one problem file (or several, by file name), and its bench index (`DISCRETE` unless a filter is given). */
export function demoBench(file: string | Record<string, string> = DEMO_FILE, filter: BenchFilter = DISCRETE): { checkout: string; index: BenchIndex } {
  const checkout = tempDir("mh-checkout-");
  mkdirSync(join(checkout, "FormalConjectures"), { recursive: true });
  const files = typeof file === "string" ? { "Demo.lean": file } : file;
  for (const [name, text] of Object.entries(files)) writeFileSync(join(checkout, "FormalConjectures", name), text);
  const { errors: _errors, ...index } = buildIndex(checkout, "demo-bench", filter);
  return { checkout, index };
}

/** The PROOF region of a checked file, or undefined for a file without markers (the reference). */
export function proofOf(code: string): string | undefined {
  const lines = code.split("\n");
  const begin = lines.findIndex((l) => l.trim() === PROOF_BEGIN);
  const end = lines.findIndex((l) => l.trim() === PROOF_END);
  return begin < 0 || end < 0 ? undefined : lines.slice(begin + 1, end).join("\n");
}

/**
 * The simulated Lean of these tests. The original file checks. In a prover's file, a proof with
 * `exact trivial_proof` is accepted, `sorry` is a hole with a goal, `bad` is an unknown
 * identifier, `slow` never answers (until the call is aborted), and anything else leaves a goal.
 */
export function demoAnswer(code: string): FakeLeanAnswer {
  const proof = proofOf(code);
  if (proof === undefined) return {};
  const lines = code.split("\n");
  const lineOf = (needle: string) => lines.findIndex((l, k) => l.includes(needle) && k > lines.findIndex((x) => x.trim() === PROOF_BEGIN)) + 1;
  if (proof.includes("exact trivial_proof")) return {};
  if (proof.includes("sorry")) {
    return { axioms: ["propext", "sorryAx"], sorries: [{ pos: { line: lineOf("sorry"), column: 2 }, goal: "n : ℕ\n⊢ n + 0 = n" }] };
  }
  if (proof.includes("bad")) {
    return { messages: [{ severity: "error", pos: { line: lineOf("bad"), column: 2 }, text: "unknown identifier 'bad'" }] };
  }
  return { messages: [{ severity: "error", pos: { line: lineOf(proof.trim().split("\n")[0] ?? ""), column: 0 }, text: "unsolved goals\nn : ℕ\n⊢ n + 0 = n" }] };
}

/** `FakeChecker`, except that a file with `slow` in its proof waits until the call is aborted. */
export class DemoLean implements LeanChecker {
  readonly implementation = "demo-lean";
  readonly version = "0";
  readonly fake: FakeChecker;
  private readonly delayMs: number;

  /** `delayMs`: how long every check takes. */
  constructor(answer: (code: string) => FakeLeanAnswer = demoAnswer, delayMs = 0) {
    this.fake = new FakeChecker(answer);
    this.delayMs = delayMs;
  }

  get calls(): LeanSnippet[] {
    return this.fake.calls;
  }

  async check(snippets: readonly LeanSnippet[], options: LeanCheckOptions = {}): Promise<LeanCheckResult[]> {
    if (snippets.some((s) => proofOf(s.code)?.includes("slow"))) {
      await new Promise<void>((resolve) => options.signal?.addEventListener("abort", () => resolve(), { once: true }));
    }
    if (this.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    return this.fake.check(snippets);
  }
}

const catalog = loadCatalog(join(REPO_ROOT, "capabilities"));
const host: HostProfile = { host: "test", capabilities: { "lean.check": { use: ["kimina"] } } };

export function demoRegistry(lean: LeanChecker): RunOptions["registry"] {
  return (journal, blobs) => new Registry({ catalog, host, factories: { kimina: () => leanCheckImplementation(lean) }, journal, blobs });
}

/** The registry of a host whose profile also has these `models` (prices, ignored settings): made-up names and numbers in tests. */
export function pricedRegistry(models: NonNullable<HostProfile["models"]>): (lean: LeanChecker) => RunOptions["registry"] {
  const priced: HostProfile = { ...host, models };
  return (lean) => (journal, blobs) => new Registry({ catalog, host: priced, factories: { kimina: () => leanCheckImplementation(lean) }, journal, blobs });
}

/**
 * The repository's catalog on a host that also lists `lean.certify`, served by `certifier` through
 * the registry as a deployment's would be: each certification is a tool run in the journal.
 */
export function certifyingRegistry(certifier: LeanCertifier): (lean: LeanChecker) => RunOptions["registry"] {
  const withCertify: HostProfile = { host: "test", capabilities: { ...host.capabilities, "lean.certify": { use: ["lake"] } } };
  return (lean) => (journal, blobs) =>
    new Registry({
      catalog,
      host: withCertify,
      factories: { kimina: () => leanCheckImplementation(lean), "lake-certify": () => leanCertifyImplementation(certifier) },
      journal,
      blobs,
    });
}

/**
 * The repository's catalog on a host that also offers compute.sage through the implementations
 * `use`, each served by `sage` unless `servers` gives it another.
 */
export function sageRegistry(
  sage: FakeSage,
  use: string[] = ["local"],
  servers: Record<string, FakeSage> = {},
): (lean: LeanChecker) => RunOptions["registry"] {
  const withSage: HostProfile = { host: "test", capabilities: { ...host.capabilities, "compute.sage": { use } } };
  return (lean) => (journal, blobs) =>
    new Registry({
      catalog,
      host: withSage,
      factories: { kimina: () => leanCheckImplementation(lean) },
      journal,
      blobs,
      mcpTransport: (_server, spec) => (servers[spec.id] ?? sage).transport(),
    });
}

/**
 * A faux model priced so that a response costs a few cents, unless `pricePerMillion` says otherwise.
 * `extraModels` are the ids of other models of the same provider, named `faux/ID`.
 */
export function fauxModels(pricePerMillion = 3, extraModels: readonly string[] = [], extraPrices: Readonly<Record<string, number>> = {}): { models: MutableModels; faux: FauxProviderHandle; name: string } {
  const priced = (price: number) => ({ input: price, output: price * 5, cacheRead: price / 10, cacheWrite: price });
  const cost = priced(pricePerMillion);
  // A model of `extraModels` has its own price when `extraPrices` gives one (dollars per million input tokens; output is five times it).
  const faux = fauxProvider({ models: [{ id: "prover", cost }, ...extraModels.map((id) => ({ id, cost: extraPrices[id] !== undefined ? priced(extraPrices[id] as number) : cost }))] });
  const models = createModels();
  models.setProvider(faux.provider);
  const model = faux.getModel();
  return { models, faux, name: `${model.provider}/${model.id}` };
}

/** A response that checks these regions, declaring a strategy when one is given. */
export function check(proof: string, aux = "", strategy?: string): AssistantMessage {
  return fauxAssistantMessage(
    [fauxText("Let me check this."), fauxToolCall("lean_check", { aux, proof, ...(strategy !== undefined ? { strategy } : {}) })],
    { stopReason: "toolUse" },
  );
}

/** A response that calls a tool other than lean_check. */
export function call(tool: string, args: Parameters<typeof fauxToolCall>[1]): AssistantMessage {
  return fauxAssistantMessage([fauxToolCall(tool, args)], { stopReason: "toolUse" });
}

/** A final message: the notes of the session. */
export function say(text: string): AssistantMessage {
  return fauxAssistantMessage(text);
}

export function config(name: string, overrides: Partial<RunConfig> = {}): RunConfig {
  return { ...DEFAULT_CONFIG, provers: 1, sessions: 2, selection: { all: true }, model: name, thinkingLevel: "off", ...overrides };
}

export interface DemoRun {
  result: RunResult;
  events: HarnessEvent[];
  dir: string;
}

export async function demoRun(options: {
  responses: FauxResponseStep[];
  config?: Partial<RunConfig>;
  lean?: LeanChecker;
  /** Default: `demoRegistry(lean)`. */
  registry?: (lean: LeanChecker) => RunOptions["registry"];
  problems?: number;
  pricePerMillion?: number;
  certifier?: LeanCertifier;
  signal?: AbortSignal;
  /** The run directory. Default: a new temporary one. */
  dir?: string;
  log?: (line: string) => void;
  /** The lines the run can enable (`config.lines` enables them). Default: the repository's. */
  lines?: LineRegistry;
  /** The bench's Lean file, or its files by name. Default: `DEMO_FILE`. */
  file?: string | Record<string, string>;
  /** Which problems of the file the bench keeps. Default: `DISCRETE`, solved research problems only. */
  filter?: BenchFilter;
  /** Ids of other models of the faux provider, which a line may name as `faux/ID`. */
  extraModels?: readonly string[];
  /** The price of some of those models, in dollars per million input tokens (output is five times it); the others have `pricePerMillion`. */
  extraPrices?: Readonly<Record<string, number>>;
  /** A bench the run shares with another run (a resumption of it). Default: a new one from `file` and `filter`. */
  bench?: { checkout: string; index: BenchIndex };
  codeRev?: string;
  /** What a consortium run takes from its process: the turn's limit, a narrative, a clock. */
  turns?: TurnProcess;
  /** Wall-clock milliseconds, for the host's pricing calendar. */
  wallClock?: () => number;
  /** Waits for the off-peak option. */
  sleep?: RunOptions["sleep"];
  /** The directory of an earlier run to start on (`harness run --memory-from`). */
  memoryFrom?: string;
  /** The Lean environment the registry is pinned to, as the CLI resolves it before the registry is built. */
  leanEnvironment?: RunOptions["leanEnvironment"];
  /** How a request that a transient error cut is sent again. Default: `TEST_RETRY`. */
  retry?: RetryPolicy;
  /** The person the run is on behalf of (`RunOptions.user`) and their sketch (`RunOptions.sketch`). */
  user?: string;
  sketch?: string;
  /** A person's Lean sketch (`RunOptions.leanSketch`, plan change VL6). */
  leanSketch?: string;
}): Promise<DemoRun & { faux: FauxProviderHandle; lean: LeanChecker; bench: { checkout: string; index: BenchIndex } }> {
  const bench = options.bench ?? demoBench(options.file, options.filter);
  const { checkout, index } = bench;
  const { models, faux, name } = fauxModels(options.pricePerMillion, options.extraModels, options.extraPrices);
  faux.setResponses(options.responses);
  const lean = options.lean ?? new DemoLean();
  const dir = options.dir ?? join(tempDir(), "run");
  const result = await runBench({
    config: config(name, options.config),
    index,
    problems: index.problems.slice(0, options.problems ?? 1),
    checkout,
    dir,
    models,
    registry: (options.registry ?? demoRegistry)(lean),
    ...(options.certifier !== undefined ? { certifier: options.certifier } : {}),
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
    ...(options.log !== undefined ? { log: options.log } : {}),
    ...(options.lines !== undefined ? { lines: options.lines } : {}),
    ...(options.codeRev !== undefined ? { codeRev: options.codeRev } : {}),
    ...(options.turns !== undefined ? { turns: options.turns } : {}),
    ...(options.wallClock !== undefined ? { wallClock: options.wallClock } : {}),
    ...(options.sleep !== undefined ? { sleep: options.sleep } : {}),
    ...(options.memoryFrom !== undefined ? { memoryFrom: options.memoryFrom } : {}),
    ...(options.leanEnvironment !== undefined ? { leanEnvironment: options.leanEnvironment } : {}),
    retry: options.retry ?? TEST_RETRY,
    ...(options.user !== undefined ? { user: options.user } : {}),
    ...(options.sketch !== undefined ? { sketch: options.sketch } : {}),
    ...(options.leanSketch !== undefined ? { leanSketch: options.leanSketch } : {}),
  });
  return { result, events: readEvents(join(dir, "journal.jsonl")), dir, faux, lean, bench };
}

/**
 * Resumes the run in `dir` with a new process's worth of simulation: a new faux model that answers
 * with `responses`, and a new Lean. The bench is the one the run used, and the faux model has the same
 * name, so that the configuration the journal recorded is met.
 */
export async function demoResume(options: {
  dir: string;
  bench: { checkout: string; index: BenchIndex };
  responses: FauxResponseStep[];
  lean?: LeanChecker;
  registry?: (lean: LeanChecker) => RunOptions["registry"];
  certifier?: LeanCertifier;
  signal?: AbortSignal;
  log?: (line: string) => void;
  lines?: LineRegistry;
  pricePerMillion?: number;
  extraModels?: readonly string[];
  /** The price of some of those models, in dollars per million input tokens (output is five times it); the others have `pricePerMillion`. */
  extraPrices?: Readonly<Record<string, number>>;
  codeRev?: string;
  turns?: TurnProcess;
  /** Wall-clock milliseconds, for the host's pricing calendar. */
  wallClock?: () => number;
  /** Waits for the off-peak option. */
  sleep?: RunOptions["sleep"];
  /** How a request that a transient error cut is sent again. Default: `TEST_RETRY`. */
  retry?: RetryPolicy;
}): Promise<{ result: RunResult; events: HarnessEvent[]; faux: FauxProviderHandle; lean: LeanChecker }> {
  const { models, faux } = fauxModels(options.pricePerMillion, options.extraModels, options.extraPrices);
  faux.setResponses(options.responses);
  const lean = options.lean ?? new DemoLean();
  const result = await resumeBench({
    dir: options.dir,
    index: options.bench.index,
    checkout: options.bench.checkout,
    models,
    registry: (options.registry ?? demoRegistry)(lean),
    ...(options.certifier !== undefined ? { certifier: options.certifier } : {}),
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
    ...(options.log !== undefined ? { log: options.log } : {}),
    ...(options.lines !== undefined ? { lines: options.lines } : {}),
    ...(options.codeRev !== undefined ? { codeRev: options.codeRev } : {}),
    ...(options.turns !== undefined ? { turns: options.turns } : {}),
    ...(options.wallClock !== undefined ? { wallClock: options.wallClock } : {}),
    ...(options.sleep !== undefined ? { sleep: options.sleep } : {}),
    retry: options.retry ?? TEST_RETRY,
  });
  return { result, events: readEvents(join(options.dir, "journal.jsonl")), faux, lean };
}

/**
 * A copy of a run directory as it was when its process died at event `at`: the journal holds the
 * events before it (`at` is an index, or the first event the predicate accepts), and the files the
 * run wrote are all there, as the blobs of a process that died are. `torn` leaves what a crash
 * during the next append would leave: a fragment of that event's line, or the whole line without its
 * newline.
 */
export function killedAt(dir: string, at: number | ((event: HarnessEvent, index: number) => boolean), torn?: "fragment" | "whole"): string {
  const lines = readFileSync(join(dir, "journal.jsonl"), "utf8").split("\n").filter((line) => line !== "");
  const n = typeof at === "number" ? at : lines.findIndex((line, index) => at(JSON.parse(line) as HarnessEvent, index));
  if (n < 0 || n > lines.length) throw new Error(`no event to cut the journal at: ${String(at)}`);
  const copy = join(tempDir(), "run");
  cpSync(dir, copy, { recursive: true, filter: (source) => !/(journal\.jsonl|projection\.sqlite(-wal|-shm)?|report\.(md|json))(\.lock)?$/.test(source) });
  const next = lines[n] ?? "";
  const tail = torn === undefined ? "" : torn === "fragment" ? next.slice(0, Math.max(1, Math.floor(next.length / 2))) : next;
  writeFileSync(join(copy, "journal.jsonl"), `${lines.slice(0, n).map((line) => `${line}\n`).join("")}${tail}`);
  return copy;
}

export function ofType<K extends HarnessEvent["type"]>(events: readonly HarnessEvent[], type: K): Array<Extract<HarnessEvent, { type: K }>> {
  return events.filter((e): e is Extract<HarnessEvent, { type: K }> => e.type === type);
}
