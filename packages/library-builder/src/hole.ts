import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_POLICY, structuralCheck } from "@seshat/core";
import { type CommandRunner, spawnRunner } from "@seshat/lean-env";
import { type AcpRecord, acpAgentRunner } from "./acp.ts";
import { type AgentName, type AgentRunner, type AgentSettings, agentEnvironment, maskSecrets, renderCommand, settingsProblem, spawnAgent, type Transport } from "./agent.ts";
import { cloneProject, GIT } from "./coding-agent.ts";
import { blobId, type Change, changesFrom, DEFAULT_LIMITS } from "./diff.ts";
import { gateRunner } from "./runner.ts";

/**
 * The job `hole` of the `coding-agent` builder (plan change EA3, documentation/library-builder.md, "The job hole"): one lemma that M12's sessions
 * could not prove, handed to the agent in a file of its own. The clone, the environment allowlist, the sandbox rule and the two transports are the
 * builder's; the gate is the job's own and cheap: the diff touches only the file, and in it only the lemma's proof; the validator's token screen;
 * then the caller's `judge`, which submits the proof through `validate` as a hole session's proof would be. Nothing here changes a status.
 */

/** The file the agent is given, at the root of its clone. */
export const HOLE_FILE = "SeshatHole.lean";

/** The defaults of `RunConfig.externalAgent`: holes handed over per problem, prompts of an ACP session, and seconds for the whole job. */
export const HOLE_DEFAULTS = { maxHoles: 1, rounds: 2, timeoutSec: 900 } as const;

/** The most characters of the agent's last message the job keeps. */
const MESSAGE_CHARS = 2000;

/** The file of the job: its text, and where the lemma's proof is in it (`text.slice(body.start, body.end)`, the `sorry` the agent replaces). */
export interface HoleJobFile {
  text: string;
  body: { start: number; end: number };
}

/** What the caller's check said of a proof: accepted, or refused with Lean's first error (or the validator's reason). */
export interface HoleJudgement {
  accepted: boolean;
  error?: string;
}

export interface HoleJobOptions {
  settings: AgentSettings;
  file: HoleJobFile;
  /** The lemma's name, for the prompts. */
  name: string;
  /** Prompts of one ACP session: the first, and a refused proof sent back with its error, up to this many in all. The CLI transport has one. Default 2. */
  rounds?: number;
  /** Seconds for the whole job, every round included. Default 900. */
  timeoutSec?: number;
  /** The dollar cap passed to the agent (`{budget_usd}`, and over ACP a reported cost at it cancels the turn). Absent: none. */
  budgetUsd?: number;
  /** Submits the proof (the text that replaced the `sorry`) as a hole session's proof would be. Called once per distinct proof that passed the gate. */
  judge: (body: string) => Promise<HoleJudgement>;
  /** The Lake project the agent's clone is made from (a git repository), as the builder's `repo`; absent: a directory that holds the file alone. */
  repo?: string;
  ref?: string;
  /** Runs `git` for the clone (behind `gateRunner`). Default: starts the program. */
  run?: CommandRunner;
  agentRunner?: AgentRunner;
  workRoot?: string;
  parentEnv?: Readonly<Record<string, string | undefined>>;
  /** Values hidden in the recorded command, output and message, with the values of `settings.env`. */
  secrets?: readonly string[];
  signal?: AbortSignal;
}

export interface HoleJobResult {
  /** `accepted`: the judge accepted a proof that passed the gate. `refused`: the gate or the judge refused the last proof, or there was none. `failed`: the job could not run. */
  status: "accepted" | "refused" | "failed";
  reason: string;
  agent: AgentName;
  transport: Transport;
  /** Prompts sent. */
  rounds: number;
  /** The proof the judge accepted, or the last one the gate let through. */
  body?: string;
  /** The agent's last message (its text in the last ACP turn; on the CLI the result's text, or the end of its output), secrets hidden. Untrusted data. */
  lastMessage?: string;
  /** The cost the agent reported, in dollars. */
  usd?: number;
  /** The agent reported no cost. */
  unmetered: boolean;
  /** The agent was stopped at the time limit (its file was judged all the same). */
  timedOut?: boolean;
  command: string[];
  output: string;
  ms: number;
  acp?: AcpRecord;
}

/**
 * Whether the agent reports its cost on its transport in a form Seshat reads at setup: Claude Code's default CLI command prints a `result` event with
 * `total_cost_usd` (`--output-format stream-json`). Over ACP the cost of `usage_update` is optional, so no agent is counted on before it reports one; a
 * custom command is not either. An agent that is not metered here needs `allowUnmetered` (EA3).
 */
export function reportsCost(settings: AgentSettings): boolean {
  return (settings.transport ?? "cli") === "cli" && settings.agent === "claude-code" && settings.command === undefined;
}

/** The first prompt: the job, the file, the rules the gate applies. It names no secret. */
export function renderHolePrompt(name: string, rounds: number): string {
  return [
    `Prove the lemma ${name} in Lean 4 with Mathlib. It is in the file ${HOLE_FILE}, in this directory; its proof is \`sorry\`, between the lines HARNESS:PROOF:BEGIN and HARNESS:PROOF:END.`,
    "",
    "Rules. A program outside your control checks all of them after you stop, and a proof that breaks one is thrown away:",
    `- Replace that \`sorry\` by a tactic proof, and change nothing else: no other line of ${HOLE_FILE}, no other file. Lemmas given with the proof \`sorry\` may be used by name; do not prove or change them.`,
    "- No `sorry`, `admit`, `axiom`, `native_decide`, `unsafe`, `#eval` or other command in the proof.",
    "- The comments at the top of the file are notes: an informal step and earlier errors, unchecked.",
    rounds > 1 ? `- If the proof is refused, you are told why, up to ${rounds - 1} time${rounds > 2 ? "s" : ""}.` : "",
    "When you stop, say in a few plain sentences how far you got and what is missing.",
  ].filter((line) => line !== "").join("\n") + "\n";
}

/** The prompt that sends a refused proof back, in the same session (ACP). */
export function renderHoleRefusal(name: string, reason: string): string {
  return `Your proof of ${name} was refused: ${reason.replace(/\s+/g, " ").slice(0, 600)}\nChange only the proof of ${name} in ${HOLE_FILE}, between the markers, then stop and say how far you got.\n`;
}

/**
 * The job's gate on what the agent left: exactly one change, to `HOLE_FILE`; every byte of it outside the proof as it was; no marker in the proof; and
 * the validator's token screen on the proof (`structuralCheck` under the default policy, so `sorry` is refused too). Returns the proof, or the reason.
 */
export function holeGate(file: HoleJobFile, changes: readonly Change[]): { ok: true; body: string } | { ok: false; reason: string } {
  if (changes.length === 0) return { ok: false, reason: "the agent changed nothing" };
  const others = changes.filter((c) => c.path !== HOLE_FILE);
  if (others.length > 0) return { ok: false, reason: `the agent changed files other than ${HOLE_FILE}: ${others.slice(0, 5).map((c) => `${c.path} (${c.status})`).join(", ")}` };
  const change = changes[0] as Change;
  if (change.status !== "M" || change.content === undefined) return { ok: false, reason: `${HOLE_FILE} is no longer a regular text file of a readable size` };
  if (change.content.includes(0)) return { ok: false, reason: `${HOLE_FILE} is not text` };
  const edited = change.content.toString("utf8");
  const before = file.text.slice(0, file.body.start);
  const after = file.text.slice(file.body.end);
  if (edited.length < before.length + after.length || !edited.startsWith(before) || !edited.endsWith(after)) {
    return { ok: false, reason: `the agent changed ${HOLE_FILE} outside the proof of the lemma (another declaration, the header or the notes)` };
  }
  const body = edited.slice(before.length, edited.length - after.length);
  if (body.includes("HARNESS:")) return { ok: false, reason: "the proof holds a marker line" };
  const screened = structuralCheck({ aux: "", proof: body }, DEFAULT_POLICY);
  if (screened.length > 0) return { ok: false, reason: `the validator's token screen refuses the proof: ${screened.slice(0, 2).join("; ")}` };
  return { ok: true, body };
}

/** The cost and the last message of a CLI run: Claude Code's `result` event when its output has one, else the end of the output. */
export function cliReport(output: string): { usd?: number; message?: string } {
  const lines = output.split("\n").map((l) => l.trim()).filter((l) => l !== "");
  for (const line of [...lines].reverse()) {
    if (!line.startsWith("{")) continue;
    try {
      const event = JSON.parse(line) as Record<string, unknown>;
      if (event.type !== "result") continue;
      const usd = typeof event.total_cost_usd === "number" && Number.isFinite(event.total_cost_usd) && event.total_cost_usd >= 0 ? event.total_cost_usd : undefined;
      return { ...(usd !== undefined ? { usd } : {}), ...(typeof event.result === "string" && event.result.trim() !== "" ? { message: event.result } : {}) };
    } catch {
      // Not a JSON line: the agent's own text.
    }
  }
  const text = lines.slice(-6).join("\n");
  return text === "" ? {} : { message: text };
}

/**
 * Runs the job: the clone (of `repo`, or an empty directory) with `HOLE_FILE`, the agent behind its sandbox with its own environment, then the gate
 * and the judge. Over ACP a refused proof goes back in the same session with the reason (Lean's first error), up to `rounds` prompts in all.
 */
export async function runHoleJob(o: HoleJobOptions): Promise<HoleJobResult> {
  const started = performance.now();
  const transport: Transport = o.settings.transport ?? "cli";
  const rounds = transport === "acp" ? Math.max(1, Math.floor(o.rounds ?? HOLE_DEFAULTS.rounds)) : 1;
  const timeoutSec = o.timeoutSec ?? HOLE_DEFAULTS.timeoutSec;
  const secrets = [...(o.secrets ?? []), ...Object.values(o.settings.env ?? {})];
  const mask = (text: string) => maskSecrets(text, secrets);
  const argv = renderCommand(o.settings, { ...(o.budgetUsd !== undefined ? { usd: o.budgetUsd } : {}), seconds: timeoutSec }, timeoutSec);
  const base = { agent: o.settings.agent, transport, command: argv.map(mask), unmetered: true };
  const failed = (reason: string, extra: Partial<HoleJobResult> = {}): HoleJobResult => ({ ...base, status: "failed", reason, rounds: 0, output: "", ms: Math.round(performance.now() - started), ...extra });
  const refusal = settingsProblem(o.settings);
  if (refusal !== undefined) return failed(`coding-agent: ${refusal}`);
  const aborted = (): boolean => o.signal?.aborted === true;
  if (aborted()) return failed("the job was aborted");

  const root = mkdtempSync(join(o.workRoot ?? tmpdir(), "seshat-hole-"));
  try {
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    let work = join(root, "agent");
    let known = new Map<string, string>();
    if (o.repo !== undefined) {
      mkdirSync(join(root, "gate-home"), { recursive: true });
      const run = gateRunner(o.run ?? spawnRunner, { settings: o.settings, home: join(root, "gate-home"), ...(o.parentEnv !== undefined ? { parentEnv: o.parentEnv } : {}) });
      const git = async (args: readonly string[], cwd: string) => await run("git", [...GIT, ...args], { cwd, ...(o.signal !== undefined ? { signal: o.signal } : {}) });
      const cloned = await cloneProject(git, o.repo, o.ref ?? "HEAD", root, aborted);
      if (cloned === "aborted") return failed("the job was aborted");
      if ("failure" in cloned) return failed(cloned.failure);
      ({ work, known } = cloned);
      if (known.has(HOLE_FILE)) return failed(`the project already has a file ${HOLE_FILE}`);
    } else {
      mkdirSync(work, { recursive: true });
    }
    writeFileSync(join(work, HOLE_FILE), o.file.text);
    known.set(HOLE_FILE, blobId(Buffer.from(o.file.text, "utf8")));

    // What the files say now: the gate's refusal, or the judge's answer on the proof (asked once per distinct proof).
    // The judge's answer is kept as a promise: a check still running when the session ends (its time limit fell during a follow-up) is awaited, not asked again.
    const answers = new Map<string, Promise<HoleJudgement>>();
    const inspect = async (): Promise<{ status: "accepted" | "refused"; reason: string; body?: string }> => {
      let changes: Change[];
      try {
        changes = changesFrom(work, known, DEFAULT_LIMITS.maxBytesPerFile);
      } catch (error) {
        return { status: "refused", reason: `the agent's directory could not be read: ${error instanceof Error ? error.message : String(error)}` };
      }
      const gate = holeGate(o.file, changes);
      if (!gate.ok) return { status: "refused", reason: gate.reason };
      let asked = answers.get(gate.body);
      if (asked === undefined) {
        asked = o.judge(gate.body);
        answers.set(gate.body, asked);
      }
      const answer = await asked;
      return answer.accepted
        ? { status: "accepted", reason: "validate accepted the proof", body: gate.body }
        : { status: "refused", reason: answer.error ?? "validate refused the proof", body: gate.body };
    };

    const env = agentEnvironment(o.settings, home, o.parentEnv);
    const runner =
      o.agentRunner ??
      (transport === "acp"
        ? acpAgentRunner({
            ...(o.settings.acp !== undefined ? { settings: o.settings.acp } : {}),
            ...(o.budgetUsd !== undefined ? { budgetUsd: o.budgetUsd } : {}),
            followUp: async (turn) => {
              if (turn >= rounds || aborted()) return undefined;
              const now = await inspect();
              return now.status === "accepted" ? undefined : renderHoleRefusal(o.name, now.reason);
            },
          })
        : spawnAgent);
    const ran = await runner(argv, { cwd: work, env, stdin: renderHolePrompt(o.name, rounds), timeoutMs: timeoutSec * 1000, ...(o.signal !== undefined ? { signal: o.signal } : {}) });
    const sent = ran.acp?.prompts ?? 1;
    const reported = transport === "acp" ? { usd: ran.acp?.usage?.cost?.currency === "USD" ? ran.acp.usage.cost.amount : undefined, message: ran.lastMessage ?? cliReport(ran.output).message } : cliReport(ran.output);
    const usd = reported.usd;
    const message = reported.message === undefined ? undefined : mask(reported.message).trim().slice(-MESSAGE_CHARS);
    const extra: Partial<HoleJobResult> = {
      rounds: sent,
      output: mask(ran.output),
      ...(message !== undefined && message !== "" ? { lastMessage: message } : {}),
      ...(usd !== undefined ? { usd } : {}),
      unmetered: usd === undefined,
      ...(ran.timedOut ? { timedOut: true } : {}),
      ...(ran.acp !== undefined ? { acp: ran.acp } : {}),
    };
    if (ran.aborted || aborted()) return failed("the job was aborted", extra);
    if (ran.code === null && !ran.timedOut) return failed(`the agent did not start, or broke off: ${mask(ran.output).trim().split("\n").pop() ?? ""}`, extra);
    // The exit code and the time limit are not verdicts: the files are judged whatever they were.
    const end = await inspect();
    const timedOut = ran.timedOut ? ` (the agent was stopped at ${timeoutSec} s)` : "";
    return { ...base, ...extra, status: end.status, reason: `${end.reason}${timedOut}`, ...(end.body !== undefined ? { body: end.body } : {}), rounds: sent, ms: Math.round(performance.now() - started) } as HoleJobResult;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
