import type {
  AttemptOutcome,
  ClaimStatus,
  ImpasseAction,
  ImpasseKind,
  Json,
  ProblemOutcome,
  RouteAction,
  RouteSignalType,
  Sketch,
  Submission,
  TaskAcceptance,
  TaskBudget,
  TaskKind,
  TaskStatus,
  TokenCost,
  ValidationReport,
} from "@seshat/core";
import type { Draw, DrawItem, DrawOptions, MemoryStore, ModelRanking, StatementIdentity } from "@seshat/memory";
import type { JsonSchema, Registry } from "@seshat/registry";
import type { Decide } from "./decide.ts";
import type { LineId } from "./ids.ts";

/** A JSON object: a line's options, a tool's argument schema. */
export type JsonObject = { [key: string]: Json };

/**
 * A mechanism of the plan, as an ablation line (plan §6): what it adds to M0, the lines it needs,
 * and hooks the orchestrator calls at fixed points of a run, in `LINE_ORDER`. A run enables lines
 * with `--lines`; with none, it is M0.
 */
export interface Line {
  id: LineId;
  title: string;
  /** Lines that must be enabled with this one. */
  requires: readonly LineId[];
  /**
   * The line's options and their defaults. A run's values replace them key by key, and must have
   * the type of the default; a key that is not here is refused. A default of `null` means "not
   * set" and has no type: the run may give any JSON value for it (a number for an optional limit).
   */
  options?: JsonObject;
  /** Recorded in `run.started`: change it when the line's behavior changes. */
  version?: string;
  /**
   * How the run's memory names statements (plan §3.1): called once per run, with the run's
   * registry, so that an identity that needs Lean can use it. At most one enabled line gives it;
   * without one the memory names statements by their text (`TextIdentity`).
   */
  identity?: (env: IdentityEnv) => StatementIdentity;
  /**
   * The Lean environment the line puts the run in (`lean/env/<name>.toml`, documentation/lean-env.md),
   * from the line's options: the host's `LEAN_ENV` does not apply to a run with such a line. At most
   * one enabled line gives it. The run builds its registry for that environment, refuses to start
   * unless it is resolved, and records its name and hash.
   */
  leanEnv?: (options: Readonly<JsonObject>) => string;
  /**
   * The strategy labels the line classifies attempts with. When an enabled line gives some,
   * `lean_check` takes an optional `strategy` argument, one of the labels: the model declares what
   * it is trying, and the declaration is recorded beside the label the line classifies.
   */
  strategies?: readonly string[];
  /**
   * How a run with this line enabled may be resumed after its process ended (documentation/ledger.md,
   * "Resume"). Absent: the run is not resumed, because the line has not said it can be.
   */
  resume?: LineResume;
  /**
   * The rung of the escalation ladder the line works on (documentation/scheduler.md, "The ladder"). Absent or 0: the
   * line works from the start of every problem. With the ladder on (the line M12 with its `ladder` option), a line of
   * rung 1 or more gets its hooks for a problem only once the ladder has moved that problem up to its rung; with the
   * ladder off, every line works from the start and the rung says nothing. Rungs are counted over the enabled lines: a
   * rung no enabled line has does not exist. The rungs are compressed to indexes: the sorted distinct values of the enabled lines
   * are rungs 1, 2, ..., so a line alone on `rung: 3` is rung 1, and `ladder.escalated` names the index.
   */
  rung?: number;
  hooks: LineHooks;
}

/**
 * What a line says of resuming a run it is enabled in. A resumed run is a new process: what a line
 * kept in memory is gone.
 *
 * - `"stateless"`: whatever the line knows when a hook runs, it reads from the journal, the memory
 *   or the ledger (`problem.memory`, `problem.tasks`), or it is its options, so that a hook called
 *   in the resumed process does what it would have done in the first. A problem that was cut gets
 *   its `beforeProvers` again if the cut came before the provers started, and its `afterProblem`
 *   again if the problem had not ended: those two hooks must be safe to call twice for a problem.
 * - `"rebuild"`: the line keeps state in the process (a counter, a graph, a gate) that it can make
 *   again from the journal and the memory. The line gives `hooks.resumeProblem`, which the resumed
 *   process calls for each problem it works on, in place of `beforeProvers`, with what the journal
 *   holds of the problem (`ResumedProblem`); the line sets its state up there, as `beforeProvers`
 *   would have set it up at the start, and does again what the cut left undone.
 * - `{refuse}`: the line keeps state that the journal cannot give back; the reason is shown to the
 *   person who tried to resume, and the run is not resumed.
 */
export type LineResume = "stateless" | "rebuild" | { refuse: string };

/**
 * What the journal holds of a problem, for `resumeProblem`: all of it read from the journal, none
 * of it the line's own memory. For a problem the interrupted process had not begun, the lists are
 * empty and `begun` is false.
 */
export interface ResumedProblem {
  /** Whether the problem's provers had started a session before the process ended. */
  begun: boolean;
  /** The sessions the problem's provers started, in the order they started, finished or cut. */
  attempts: ResumedAttempt[];
  /**
   * The provers that have ended and will not run again (their task is done, failed or cancelled);
   * the others go on in this process.
   */
  endedProvers: string[];
  /** The model calls the lines made for this problem, by site: how many the journal holds. */
  modelCalls: Readonly<Record<string, number>>;
  /** The claims that any session of the run worked for, in the order the first one started: the run's, not the problem's. */
  workedClaims: string[];
}

/** A session the journal holds. */
export interface ResumedAttempt {
  attemptId: string;
  prover: string;
  /** The session's number for the prover, from 1. */
  session: number;
  claimId: string;
  /**
   * True for a session that the interruption cut: the resumption ended it, `stoppedBy:
   * "interrupted"`, and nothing of it was carried on. Every session the journal holds has an end by
   * the time a line sees it.
   */
  interrupted: boolean;
}

/** What a line's `identity` factory gets. */
export interface IdentityEnv {
  registry: Registry;
}

/**
 * Every hook is optional and async. A hook that throws is a failure of the harness: outside a
 * session, it ends the problem (or the prover) with an error; inside one (`contextPacket`,
 * `beforeCheck`, `afterCheck`), it ends the session with an error.
 */
export interface LineHooks {
  /**
   * Once per problem, after its reference type is known and before any prover starts. It may
   * submit proofs or refutations through `validate`, add claims, edges and nodes, or settle the
   * problem: once a proof of the problem's claim passes, the remaining lines' `beforeProvers` and
   * the provers do not run.
   */
  beforeProvers?: (problem: ProblemContext) => Promise<void>;
  /**
   * In a resumed process, in place of `beforeProvers`, for each problem the process works on (the
   * one the interruption cut, and the ones it had not begun), by a line that says `resume:
   * "rebuild"`. It sets up the state the line keeps for the problem from what the journal holds, and
   * does again what `beforeProvers` would have done and the cut left undone, once and not twice. It
   * is called whether or not the problem is settled, since the line's later hooks need the state;
   * check `problem.signal` before starting any work.
   */
  resumeProblem?: (problem: ProblemContext, held: ResumedProblem) => Promise<void>;
  /**
   * Before each session, after `beforeSession`: a titled section for the session's opening
   * message, after the notes, the file and the last check.
   */
  briefing?: (session: SessionContext) => Promise<Briefing | undefined>;
  /**
   * Like `briefing`, for a line that has more than one section for a session, each with its own title
   * (the fleet's directive and step plan). Called after the line's `briefing`, whose section comes first.
   */
  briefingSections?: (session: SessionContext) => Promise<readonly Briefing[] | undefined>;
  /**
   * The whole context of each model request of a session (M4), the first one included: what
   * replaces every message after the system prompt. A string is the request's one message,
   * recompiled for every request. A `FrozenPacket` is a prefix that the session freezes at its first
   * request and sends unchanged on every later one, then that request's tail. Undefined leaves the
   * request as it is. At most one enabled line may give it.
   */
  contextPacket?: (session: SessionContext, request: PacketRequest) => Promise<string | FrozenPacket | undefined>;
  /** Before each session: extra tools for the prover, besides lean_check and the run's capabilities. */
  tools?: (session: SessionContext) => Promise<LineTool[]>;
  /**
   * Before each session, before its attempt is recorded: change its model, declare its strategy
   * or subgoal, skip it, or stop the prover. Decisions merge in `LINE_ORDER`: a later line's model,
   * strategy or subgoal wins, and the first `stop` or `skip` is taken.
   */
  beforeSession?: (session: SessionContext) => Promise<SessionDecision | undefined>;
  /**
   * Before each `lean_check` runs: a guard. A `reject` goes back to the model as a tool error and
   * the file is not checked: it is no check, no validation, and does not count. The first line in
   * `LINE_ORDER` that rejects is taken.
   */
  beforeCheck?: (session: SessionContext, proposal: Proposal) => Promise<CheckVeto | undefined>;
  /**
   * Before each `lean_check`, before `beforeCheck`: a line may rewrite the aux region it is about to check (M12 with blueprints drops the
   * `import` lines the header already has, which the screen refuses). The `note` goes to the model after the check's answer; the checked and
   * recorded file is the rewritten one. Lines are called in `LINE_ORDER`, each with the proposal as the lines before it left it.
   */
  rewriteCheck?: (session: SessionContext, proposal: Proposal) => Promise<{ aux: string; note: string } | undefined>;
  /** After each `lean_check` of a session: a `stop` ends the session (a drift detector). */
  afterCheck?: (session: SessionContext, check: SessionCheck) => Promise<CheckDecision | undefined>;
  /**
   * After the lines' briefing sections are made, before the session starts: the sections the
   * session gets. Return the list to replace them: a line may drop a section or reword one (keep
   * its title), not add, replace or reorder one: each title returned must be one it was given, in
   * the same order, or the line has failed. Each line gets the list as the lines before it left it;
   * undefined keeps it.
   */
  reviewBriefing?: (session: SessionContext, sections: readonly Briefing[]) => Promise<Briefing[] | undefined>;
  /**
   * The line's choice among the problem's `ready` tasks that it proposed (a line that gives this hook
   * is the problem's scheduler; at most one enabled line may). The orchestrator calls it between
   * sessions and after the last one, with the ready tasks in the order they were made, and works
   * the task chosen: it assigns the owner (the fleet's choice, if the fleet is on), starts the task,
   * awaits `run`, and ends the task by what `run` answers, checking its acceptance criterion
   * (documentation/lines.md, "Scheduling"). `undefined` means nothing is worth working on now. A
   * `run` that throws an interruption leaves its task `running`, as a process that ended does, and the
   * resumed run makes it `ready` again.
   */
  schedule?: (problem: ProblemContext, ready: readonly TaskInfo[]) => Promise<ScheduledTask | undefined>;
  /**
   * The work on a `ready` task that this line proposed, for a line that is not the scheduling line and works its tasks
   * itself (line M18's variants). The orchestrator calls it in the schedule step, before the scheduling line chooses, for
   * the first `ready` task such a line proposed: it assigns the owner (the fleet's choice, if the fleet is on), starts the
   * task, awaits this hook, and ends the task by what it answers, checking its acceptance criterion, as for a
   * `ScheduledTask`. A hook that throws an interruption leaves its task `running`, as a process that ended does. The
   * scheduling line itself works its tasks through `schedule`; a task that no line works through either stays `ready`.
   */
  runTask?: (problem: ProblemContext, task: TaskInfo, owner: string) => Promise<TaskEnd>;
  /**
   * Before the scheduling line chooses, for the `ready` tasks that a line proposed (not the provers' own): a
   * line that owns the choice of who works on what (the fleet, Ruling 29) assigns their owners through
   * `problem.tasks.assign`. Every line that gives it is called, in `LINE_ORDER`; the last assignment stands.
   */
  assignOwners?: (problem: ProblemContext, ready: readonly TaskInfo[]) => Promise<void>;
  /**
   * After each session, before its attempt is recorded: what it returns goes into
   * `attempt.finished` (a later line's fields win). Not called for a session the harness failed.
   */
  afterAttempt?: (problem: ProblemContext, attempt: FinishedAttempt) => Promise<AttemptAnnotation | undefined>;
  /**
   * After a prover has ended, whatever the reason: it starts no more session. Not called when the
   * harness failed in the prover, which ends the problem.
   */
  afterProver?: (problem: ProblemContext, end: ProverEnd) => Promise<void>;
  /**
   * After the provers, before `problem.finished`, for every problem whose `beforeProvers` point
   * was reached. Its signal is the run's, not the problem's, which is aborted when it is solved.
   */
  afterProblem?: (problem: ProblemContext, end: ProblemEnd) => Promise<void>;
}

/** The task a scheduling line chose (`LineHooks.schedule`) and the work on it. */
export interface ScheduledTask {
  taskId: string;
  /** Why this one: for the log and the task's reason. */
  reason: string;
  /** Does the work; `owner` is who the orchestrator assigned the task to. */
  run: (owner: string) => Promise<TaskEnd>;
  /**
   * What one session of this task is expected to cost, in dollars, from what the line's own sessions of the problem cost (optional). The budget gate
   * prices the task with it instead of the mean of the problem's prover sessions, which work the whole theorem and cost more than a hole's. Absent: the gate's.
   */
  sessionUsd?: number;
}

/** How the work on a scheduled task ended. `done` is checked against the task's criterion by the orchestrator. */
export type TaskEnd = { ended: "done"; reason: string } | { ended: "failed"; reason: string };

/** What every hook of a problem gets. */
export interface ProblemContext {
  /** The line the context is for. */
  line: LineId;
  runId: string;
  problemId: string;
  /** The problem's claim. */
  claimId: string;
  target: Target;
  /** The problem's domains, such as `msc:11`. */
  domain: readonly string[];
  /** The run's memory, writing as `line:<id>`. */
  memory: MemoryStore;
  /**
   * The run's capability registry. Calls go through it, so they are tool runs in the journal; pass
   * `actor: "line:<id>"` (and the attempt, inside a session).
   */
  registry: Registry;
  /** One-shot model calls, charged to the problem's budget. */
  llm: Llm;
  /**
   * Typed decisions that order work (documentation/decide.md). Absent in a context an older caller
   * builds. A line that uses it lets an interruption through and asks the same question for the
   * same state when resumed: the journal answers.
   */
  decide?: Decide;
  /**
   * Submits a Lean proof of a claim, or of its negation, through the validator. The only way a
   * line raises a claim's status. The one other change of status a line makes is to lower one:
   * `memory.retractClaim(claimId, {reason})` takes back a claim whose status rested on something
   * withdrawn (`computed` back to `open`, a settled claim to `retracted`) and cannot raise any. The
   * line M2's revocation of a claim it composed is its only caller.
   */
  validate: (request: ValidateRequest) => Promise<ValidateResult>;
  budget: Budget;
  /**
   * The problem's task ledger (documentation/ledger.md): its tasks, read-only, and a way to
   * propose more. The orchestrator alone writes the ledger.
   */
  tasks: TaskApi;
  /** A line of the run's progress log. */
  log: (text: string) => void;
  /** Aborted when the problem ends: solved, out of budget, or the run stopped. */
  signal: AbortSignal;
  /** The line's options: its defaults with the run's values over them. */
  options: Readonly<JsonObject>;
  /**
   * True in a consortium run (`--human`, or any turn limit): a research team answers the account of each turn
   * (documentation/human.md). A line that would change what every later run sees (M5's promotion of a lesson to
   * the global scope) stages the change for the team's approval. Absent: an ordinary run.
   */
  human?: boolean;
  /** The run's seed: what a line's draws are seeded with (a number or a text; the run's id when the run was given none). */
  seed?: string | number;
  /**
   * The models the run has, weakest first, and its budget class: what a line needs to say whether a
   * configuration was weaker than another (documentation/fleet.md, "Soft failure memory"). Absent in
   * a context an older caller builds.
   */
  ranking?: ModelRanking;
  /**
   * Whether the host says the family of `model` (`provider/id`) ignores a sampled setting such as `temperature`
   * when a request thinks at `thinking` (a level, or `off`; default: the run's level). A line that samples settings
   * spends no draw and no arm on an ignored one (documentation/fleet.md, "Sampled settings"). Absent in a context an
   * older caller builds: nothing is ignored.
   */
  ignoresSetting?: (model: string, setting: string, thinking?: string) => boolean;
  /**
   * A session of a model with tools on one claim's own small file (`lean_check`, `lean_edit` and the `hole_verdict` tool): what M12's
   * blueprints use to work a hole (documentation/scheduler.md, "Hole sessions"). Its checks let scratch commands (`#check`, `example`) through
   * (`SCRATCH_POLICY`), and a file that holds one is never valid. The orchestrator gives it; absent in a context an older caller builds, and a line
   * that needs it works without.
   */
  holeSession?: (request: HoleSessionRequest) => Promise<HoleSessionResult>;
  /**
   * The tests of a claim before any paid session, at no model cost: the battery on the claim, `plausible` and the battery on its negation.
   * Absent: the line makes no such test.
   */
  holePreflight?: (request: HolePreflightRequest) => Promise<HolePreflightResult>;
  /**
   * Checks a sketch (the regions of a file with holes) on the problem's own file, as a prover's `lean_check` does, outside a session: no attempt, no
   * model. What M12's refinement rounds use to read the blueprint the planner wrote. Absent in a context an older caller builds, and for the
   * lines other than M12. With `claimId` (M12's local redraft of a hole, DP7): on that claim's own small file, the one its hole sessions work on, instead of the
   * problem's; absent: the problem's file, as before.
   */
  checkSketch?: (submission: Submission, options?: { claimId?: string }) => Promise<ValidationReport>;
  /**
   * The classical battery on the `sorry` of a file `checkSketch` checked (`RunConfig.sorryBattery`, or `longProof`): with no model call, it tries the tactics of line M10
   * on each `sorry` and returns the regions with the ones it closed, or undefined when it closed none. M12's draft from the informal proof (`liftHaves`) closes the
   * steps a tactic closes before it lifts the others. Absent in a context an older caller builds, and for the lines other than M12. With `claimId`: on the file
   * `checkSketch` checked for that claim (DP7).
   */
  closeSorries?: (submission: Submission, report: ValidationReport, options?: { claimId?: string }) => Promise<Submission | undefined>;
  /**
   * Locks lemmas into the problem's file after its prefix (plan change LP3, frozen links): Lean checks them in every file and the certifier replays them whole,
   * and the prover's edits cannot reach them. The text is screened and Lean checks the file with it first: false when either refuses it (nothing is locked).
   * `recorded: true` for lemmas an `accepted_lemmas` node holds already (a resumed run), which that node is not given again. Only M12 gets it, with its option `freeze`; it makes no claim's status. Absent in a context an older caller builds.
   */
  lock?: (lemmas: string, options?: { recorded?: boolean }) => Promise<boolean>;
  /**
   * The external coding agent on a hole (plan change EA3, `RunConfig.externalAgent`, documentation/scheduler.md, "An external coding agent at the maximum depth"):
   * M12 hands it a hole whose sessions ended `too_hard` past DP7's limit, at most `maxHoles` per problem. Its proof is checked on the claim's own workbench as a
   * hole session's is; its text is quoted data. Only M12 gets it, and only under `longProof`. Absent: off, and M12 does what it did.
   */
  externalHole?: ExternalHole;
  /**
   * Reports an impasse (plan change IS0, documentation/scheduler.md, "Impasses"): evidence that a path of the problem's work is dead. The orchestrator journals
   * it once per occurrence (`impasse.detected`; `occurrence`, a line of the evidence, tells apart the impasses of one kind that repeat on one claim) and returns
   * the action the policy table gives it, the one already recorded when the journal holds the occurrence. It changes no claim. Absent in a context an older
   * caller builds: the line takes the table's action and nothing is journaled.
   */
  impasse?: (report: LineImpasse) => ImpasseAction;
}

/** What a line reports of an impasse (`ProblemContext.impasse`): the claim it is about when it is one, its kind and what was seen. */
export interface LineImpasse {
  claimId?: string;
  kind: ImpasseKind;
  evidence: readonly string[];
  occurrence?: string;
}

/** The external coding agent as M12 sees it (plan change EA3). */
export interface ExternalHole {
  /** The most holes of one problem handed over. */
  maxHoles: number;
  /** Runs the agent on the hole; undefined when the hole was not handed over (the problem's allowance does not cover the agent's budget). */
  session: (request: ExternalHoleRequest) => Promise<ExternalHoleResult | undefined>;
}

/** What the agent is given: the hole's claim and name, the lemmas it may use (the AUX region, as stubs), its informal step and its last errors. */
export interface ExternalHoleRequest {
  claimId: string;
  name: string;
  /** Names the session in the journal (`<task>:<session>`). */
  key: string;
  /** The AUX region of the hole's file: the lemmas it may use, with the proof `sorry`. */
  aux: string;
  /** The informal step the hole formalizes, unchecked. */
  step?: string;
  /** The first lines of the last errors of its sessions. */
  errors: readonly string[];
  /** The line's rule on a check: true when the work is done (as `HoleSessionRequest.done`). */
  done: (submission: Submission, report: ValidationReport) => boolean;
}

/** What the agent's session was, for the `m12_session` record: a fact about the job, never a verdict. */
export interface ExternalSession {
  agent: string;
  transport: string;
  /** Prompts sent. */
  rounds: number;
  /** The cost the agent reported, in dollars, and the tokens it said it used. */
  usage?: { usd: number; tokens?: number };
  /** The agent reported no cost. */
  unmetered?: boolean;
  /** How the job ended, in a line. */
  reason?: string;
}

/** A hole session's result, from the agent: `verdict` is `too_hard` with its screened last message as `argument` when no proof was accepted. */
export interface ExternalHoleResult extends HoleSessionResult {
  external: ExternalSession;
}

/** What a hole session is asked: the claim whose small file it works on, and the only context it has. */
export interface HoleSessionRequest {
  claimId: string;
  /** The whole opening prompt: the session knows nothing else. */
  prompt: string;
  /** Model responses in the session. */
  turns: number;
  /**
   * Looks at each check: true when the work is done, which ends the session (the line's rule: no error, and every `sorry` in a
   * dependency stub). A check the claim's own workbench accepts (a file without `sorry` that Lean accepts) ends it too.
   */
  done: (submission: Submission, report: ValidationReport) => boolean;
  /** The lemma's name in the file (`aux_bound`), for what the lines look up. */
  name?: string;
  /** Names the session in the journal's model calls (`<task>:<session>`). */
  key: string;
  /**
   * The session's DP7 depth: 0 (or absent) for a hole of the problem's blueprint, 1 for a hole of a hole's local redraft, and so on. The `hole` role's
   * `deeper` model and settings serve depth 1 or more (plan change MM1), and the session's `model_call.finished` events record it when it is 1 or more.
   */
  depth?: number;
  /**
   * The session follows one whose checks oscillated (plan change IS4): it gets a heuristic card of the run's bank for the hole's statement, none of `avoid`
   * (the cards earlier sessions on the hole had), after the prompt; no card when none is left. The id is in `HoleSessionResult.card`. Absent: no card.
   */
  card?: { avoid: readonly string[] };
}

/** What a hole session says through its `hole_verdict` tool. The verdict is the model's claim; nothing here is a status. */
export interface HoleVerdictCall {
  verdict: "proved" | "statement_wrong" | "too_hard";
  /** The argument or counterexample for `statement_wrong`: text, never trusted. */
  argument?: string;
  /** A Lean proof of the negation of the claim, which the line sends through `validate` with the negation flag. */
  negation?: { proof: string; aux?: string };
}

export interface HoleSessionResult {
  /** Why the session ended (`SessionStop`). */
  stop: string;
  turns: number;
  usd: number;
  /** The regions of the session's last check and what Lean said. */
  submission?: Submission;
  report?: ValidationReport;
  /** `done` held for the last check, or the claim's own workbench accepted it. */
  finished: boolean;
  /** The workbench accepted a file without `sorry` (the claim became a candidate). */
  accepted: boolean;
  /** The verdict the model gave with `hole_verdict`, if it did. */
  verdict?: HoleVerdictCall;
  /**
   * How far the file was from done at the session's first and last check that Lean answered (`leanStatus` `valid`, `sorry` or `lean_error`; a check refused
   * before Lean, a timeout and a server or REPL error are not counted): Lean's errors plus the `sorry` it reports. Absent when Lean answered no check. It orders
   * the work (plan change VL3); it is no status.
   */
  progress?: { first: number; last: number };
  /**
   * The session ended as `oscillation` (plan change IS4): its best checked state among the checks Lean answered, fewest errors then fewest `sorry`, with
   * the regions of that check. The next session on the hole starts from it. Absent otherwise.
   */
  best?: { submission: Submission; errors: number; sorries: number };
  /** The heuristic card the session was given (`HoleSessionRequest.card`), by id. Absent: none. */
  card?: string;
}

export interface HolePreflightRequest {
  claimId: string;
  /**
   * The battery may close the hole with `decide +kernel` (plan change VL9, M12's option `kernelDecide`): kernel reduction, no compiled code trusted. A hole that
   * is a chunk of a range (`∀ n : ℕ, a ≤ n → n < b → P n`) tries it first. Absent: the battery as before.
   */
  kernelDecide?: boolean;
}

/**
 * What the tests of a claim found. Each is evidence; a status changes only through `validate` inside the tests (the battery's proof of
 * the claim, or of its negation).
 */
export interface HolePreflightResult {
  /** The battery proved the claim and `validate` accepted the proof. */
  proved: boolean;
  /** The battery proved the claim's negation and `validate` accepted it with the negation flag. */
  refuted: boolean;
  /** `plausible`'s result (`counterexample`, `no_counterexample`, `unavailable`, `not_testable`, `error`, `skipped`), when it ran. */
  plausible?: string;
  /** Lean's first error when the hole's file does not type-check (task 51): the claim then gets no session. Absent: it type-checks, or Lean did not answer. */
  compileError?: string;
  /** A line on each test that ran. */
  notes: string[];
}

/** The problem's theorem. */
export interface Target {
  /** Its full name in the file. */
  theorem: string;
  /** Its statement in signature form: the binders, then `:` and the type. */
  statement: string;
  /** The problem's file, in plain-header form. */
  source: string;
  /** The file cut around the theorem (documentation/validator.md). */
  sketch: Sketch;
}

/** The context of the hooks of one session of one prover. */
export interface SessionContext extends ProblemContext {
  /** The prover: `p1`, `p2`... */
  prover: string;
  /** The session's number for this prover, from 1, and the most it may have. */
  session: number;
  sessions: number;
  /** The session's attempt. `beforeSession` runs before it is recorded; a skipped session has none. */
  attemptId: string;
  /** `provider/id` of the session's model. */
  model: string;
  /** The prover's regions as the session starts. */
  regions: Submission;
  /** The strategy and subgoal `beforeSession` declared, recorded on `attempt.started`. */
  strategy?: string;
  subgoal?: string;
  /** The settings `beforeSession` sampled and whether the exploration floor drew the strategy, as recorded on `attempt.started` (set from `briefing` on). */
  settings?: JsonObject;
  exploration?: boolean;
  /**
   * Randomized inclusion of unverified items (documentation/memory.md, "Randomized inclusion"). In
   * `beforeSession`, a line that selected unverified items for the session (lessons, schema hints,
   * inspiration examples, library hint sections) passes their ids here and shows only the ones
   * `included`. The orchestrator draws from the run's seeded source, and records `included` and
   * `withheld` on `attempt.started`. A claim (the goal, a verified fact) is never drawn: it comes back in
   * `fixed`. An id drawn twice in one session keeps its first outcome. Later hooks of the session
   * (`briefing`...) read `drawn`; they cannot draw, since the attempt has started.
   */
  draw: (items: readonly (string | DrawItem)[], options?: Partial<DrawOptions>) => Draw;
  /** What the session's draws included and withheld so far (all of them, in the hooks after `beforeSession`). */
  readonly drawn: { readonly included: readonly string[]; readonly withheld: readonly string[] };
}

export interface Briefing {
  title: string;
  text: string;
}

/** A model request of a session, for `contextPacket`. */
export interface PacketRequest {
  /** The request's number in the session, from 1. */
  request: number;
  /** The session so far: the opening message, the model's messages and the tools' results. */
  transcript: readonly TranscriptEntry[];
  /**
   * The prefix the session froze, from its second request on, once the line has answered a
   * `FrozenPacket`; absent before that. The harness sends it whatever the line answers, so a line
   * may return it as it is and skip compiling the prefix again.
   */
  prefix?: string;
}

/**
 * The answer of `contextPacket` that keeps the provider's prompt cache valid (plan change PE5). The
 * request is the system prompt and the tools, then the user message `prefix` followed by `tail`.
 * The session freezes the `prefix` of its first request and sends it byte for byte on every later
 * one: the `prefix` a later answer carries is not read. The `tail` is read on every request.
 */
export interface FrozenPacket {
  /**
   * What the session starts from and keeps: the objective, the useful facts, the candidate
   * premises, what was already tried, the active lessons and the draws of Task 23.
   */
  prefix: string;
  /** What changes from request to request: the sketch's state, the last raw Lean feedback, the budget left. */
  tail: string;
  /**
   * Optional: one short text for each fact known now. The facts of the first answer are those the
   * prefix holds. With `newSince`, the facts of a later answer that the first did not have are
   * listed at the end of the tail.
   */
  facts?: readonly string[];
  /**
   * Optional: the most facts to list as new since the session started (a whole number from 1).
   * Absent, or 0: the tail carries no such list, and what is learned during a session reaches the
   * next one.
   */
  newSince?: number;
}

export interface TranscriptEntry {
  role: "user" | "assistant" | "tool";
  /** The text of the message, without the model's thinking. */
  text: string;
  /** The tool calls of an assistant message. */
  toolCalls?: Array<{ name: string; arguments: JsonObject }>;
  /** The tool of a tool result. */
  tool?: string;
  isError?: boolean;
}

/** A tool a line gives provers, as a neutral spec that the orchestrator adapts to its agents. */
export interface LineTool {
  /** What the model calls it: lowercase letters, digits and `_`, not taken by another tool. */
  name: string;
  description: string;
  /** JSON Schema of the arguments: an object schema. */
  parameters: JsonObject;
  /** Runs a call; the text goes back to the model. An error goes back as a tool error. */
  run: (args: JsonObject, signal: AbortSignal) => Promise<string>;
  /**
   * The orchestrator journals each call as a `tool_run` of the capability named like the tool, by the line, so that a run's report counts it
   * (the context compiler's `expand` and `graph_query`). Default: not journaled.
   */
  journaled?: boolean;
}

export interface SessionDecision {
  /** `provider/id`: the model of this session. */
  model?: string;
  /** Declared for the session, recorded on `attempt.started`. */
  strategy?: string;
  subgoal?: string;
  /**
   * The settings this line sampled for the session, recorded as they are on `attempt.started`
   * (documentation/fleet.md, "Sampled settings"). Two keys act on the session: `temperature` (a number
   * from 0 to 2, sent with each of the session's requests) and `thinking` (a thinking level of the
   * run's providers: `off`, `minimal`, `low`, `medium`, `high`, `xhigh` or `max`). Any other key is only
   * recorded: a line that samples a `directive` or a `mode` shows it in its own briefing. Settings
   * merge key by key in `LINE_ORDER`, a later line's key winning.
   */
  settings?: JsonObject;
  /** True when the exploration floor drew the strategy and not the posteriors, false when the floor was in force and did not; absent when there is no floor. Recorded on `attempt.started`. */
  exploration?: boolean;
  /** Skip this session, for this reason: the prover goes on with its next one. */
  skip?: string;
  /** Stop the prover, for this reason: it starts no more session. */
  stop?: string;
}

/** A `lean_check` of a session. */
export interface SessionCheck {
  /** The check's number in the session, from 1. */
  index: number;
  submission: Submission;
  /** The strategy the model declared in this call, when the run offers labels and it gave one. */
  strategy?: string;
  report: ValidationReport;
  /** Set when the check was recorded as a validation (a file without holes). */
  validationId?: string;
  /** True when this check made the claim a candidate. */
  accepted: boolean;
  /**
   * Set when the classical battery on the session's `sorry` (`RunConfig.sorryBattery`) closed some of this check's `sorry` before the lines read
   * it: how many, Lean having checked the changed file with no error and that many `sorry` fewer, and whether that completed the file (checked
   * again with none left and accepted). `submission` and `report` stay the model's own check.
   */
  battery?: { closed: number; completed: boolean };
}

/** What the model sent in a `lean_check` call, before it runs. */
export interface Proposal {
  aux: string;
  proof: string;
  /** The strategy the model declared in this call, when the run offers labels and it gave one. */
  strategy?: string;
}

export interface CheckVeto {
  /** Why the call is not run, in words the model can act on. It is sent back to the model. */
  reject: string;
}

export interface CheckDecision {
  /** End the session, for this reason. Its attempt ends `stoppedBy: "line:<id>"`. */
  stop?: string;
  /** Why the session ends, as data for the prover (optional; with `stop`): `repeated_failure` is the repeat rule's. */
  cause?: string;
  /**
   * Text added to the answer of the check that was just made, which the model reads next (the repeat rule's directive, plan change CA7).
   * Made of the line's own words, labels and counts. Ignored when `stop` is given: the session ends.
   */
  notice?: string;
}

/** A session that has ended, for `afterAttempt`. */
export interface FinishedAttempt {
  attemptId: string;
  prover: string;
  session: number;
  model: string;
  outcome: AttemptOutcome;
  stoppedBy: string;
  /** The kind of failure of the last check, for an `invalid` attempt. */
  failureClass?: string;
  /** The regions of the session's last check, and what it said. */
  submission?: Submission;
  report?: ValidationReport;
  /** `lean_check` calls in the session. */
  checks: number;
  turns: number;
  cost: TokenCost;
  durationMs: number;
  /** The model's final message, when it wrote one. */
  notes?: string;
  /** The strategy and subgoal a line declared for the session in `beforeSession`. */
  strategy?: string;
  subgoal?: string;
  /** The strategy the model declared in its last `lean_check` that gave one. */
  declaredStrategy?: string;
}

/** What `afterAttempt` adds to `attempt.finished`. */
export interface AttemptAnnotation {
  /** The strategy classified from what the attempt submitted. */
  strategy?: string;
  /** The names the final proof uses. */
  premises?: string[];
  /** A short typed summary of the failure, such as `unsolved goals at case succ`. */
  failureDetail?: string;
  /**
   * The notes the prover's next session starts from, in place of the ones the model wrote (which
   * the journal keeps as it got them). An empty string leaves the next session with no notes.
   */
  notes?: string;
}

/** Why a prover ended (the values of the orchestrator's `ProverStop`). */
export type ProverStopReason = "solved" | "sessions" | "budget" | "aborted" | "errors" | "line" | "gate";

/** A prover that has ended, for `afterProver`. */
export interface ProverEnd {
  /** `p1`, `p2`... */
  prover: string;
  stop: ProverStopReason;
  /** The sessions it started. */
  attempts: number;
}

/** How a problem ended, for `afterProblem`. */
export interface ProblemEnd {
  outcome: ProblemOutcome;
  reason?: string;
  attempts: number;
  usd: number;
}

export interface LlmRequest {
  system?: string;
  prompt: string;
  maxTokens?: number;
  /** `provider/id`. Default: the run's model. */
  model?: string;
  /**
   * Where in the harness the call is made, in dotted lowercase words such as `graph.attempt`,
   * `abduction.rerank` or `conjecture.relevance`. It is recorded on the call's `model_call.finished`,
   * and the report adds up the spend by site (documentation/ledger.md, "Sites"). Give every call one:
   * a call without is recorded as `<line>.unlabeled`.
   */
  site?: string;
  /**
   * The call is a pure function of its request: when the journal holds an `ok` call of this line, for this
   * problem and site, made with the same model, system text, prompt and token limit, its recorded answer is
   * returned at no cost and the model is not asked again. A line whose work a process may cut sets it, so
   * that the resumed process does not pay for an answer it already has. Give the prompt what makes the
   * call new (the session number): two calls with one prompt are one call.
   */
  reuse?: boolean;
  /**
   * The DP7 depth the call is made at: 0 (or absent) for the problem's own work, 1 or more for a hole's local redraft (line M12's `planner` call that drafts
   * a hole of nesting 1 is at depth 1). A role's `deeper` model and settings serve depth 1 or more (plan change MM1); the call's `model_call.finished`
   * records it when it is 1 or more. It is not part of the request sent to the model.
   */
  depth?: number;
}

/** A call whose answer must be JSON of a given shape. */
export interface JsonRequest extends LlmRequest {
  /**
   * The shape of the answer, in the subset of JSON Schema that manifests use (`JsonSchema` of
   * `@seshat/registry`). The schema is added to the prompt: describe the content, not the format.
   */
  schema: JsonSchema;
}

export interface JsonResult<T = Json> {
  /** The answer, checked against the schema. The type is the caller's claim: the schema is what was checked. */
  value: T;
  /** The text the model wrote. */
  text: string;
  /** The cost of every call made: both, after a retry. */
  cost: TokenCost;
  /** `provider/id` of the model that answered. */
  model: string;
  /** The `model_call.finished` event of the call whose answer was taken. */
  modelCallId: string;
  /** The events of every call made, in order: one, or two after a retry. */
  modelCallIds: readonly string[];
}

export interface LlmResult {
  text: string;
  cost: TokenCost;
  /** `provider/id` of the model that answered. */
  model: string;
  /** The `model_call.finished` event of the call. */
  modelCallId: string;
}

/**
 * One-shot model calls, without tools. Each call is charged to the problem's budget and recorded
 * as a `model_call.finished` event, with its site and its request and response as blobs. A call
 * fails (rejects) when the budget is exhausted, the problem ends, or the model answers with an error.
 */
export interface Llm {
  complete: (request: LlmRequest) => Promise<LlmResult>;
  /**
   * A call whose answer is JSON that matches `request.schema`. An answer that is not JSON, or does
   * not match, is sent back to the model once with what was wrong; a second failure rejects with a
   * `JsonAnswerError` that says what was wrong with each answer. Both calls are charged and
   * recorded like any call, with the same site. Optional, so that an `Llm` written before it
   * existed still is one: a line calls it through `completeJson(llm, request)`, which uses this
   * member when there is one and `withJson` over `complete` when there is not. `withJson` builds one.
   */
  completeJson?: <T = Json>(request: JsonRequest) => Promise<JsonResult<T>>;
}

export interface ValidateRequest {
  claimId: string;
  /** True to submit a proof of the claim's negation: a refutation. */
  negation?: boolean;
  /** The tactic proof, without `by`. */
  proof: string;
  /** Auxiliary declarations before the theorem, each named `aux_...`. */
  aux?: string;
  /** The attempt the proof comes from, if any. */
  attemptId?: string;
}

export interface ValidateResult {
  verdict: "valid" | "invalid";
  /** The `validation.finished` event, when the check was recorded. */
  validationId?: string;
  /**
   * The claim's status after the check. A check raises it to `computed` at most: the orchestrator
   * certifies what lines submit when the problem ends, and only then can the claim be `proved`
   * (or `refuted`).
   */
  status: ClaimStatus;
  reasons: string[];
  /** What the validator said; absent when the claim's reference file could not be checked. */
  report?: ValidationReport;
}

/** The problem's budget, as it stands. */
export interface Budget {
  /** Dollars the problem may spend. */
  readonly limitUsd: number | undefined;
  /** Spent so far, by the sessions and the lines' model calls. */
  readonly usd: number;
  readonly exhausted: boolean;
  /**
   * The budget gate (`problem.budget.ask`, documentation/scheduler.md, "The budget gate"): asked before a paid launch of the
   * line's own (a task, a judge call, a session), it answers `launch` or `skip` by a deterministic rule that compares the
   * estimate with the share of what is left weighted by the chance of success, and journals the answer with its numbers.
   * Absent when the run has no gate (a run without `--gate`, or a context an older caller builds): the line launches as before.
   * A line that gets `skip` does not launch, and says why in its log.
   */
  ask?: (request: BudgetAsk) => Promise<BudgetAnswer>;
}

/** A paid launch the line is about to make. */
export interface BudgetAsk {
  /** `session` (a prover's), `task` (a line's task), `judge` (a one-shot model call to judge). A wave is the orchestrator's. */
  site: "session" | "task" | "judge";
  /** What the launch is expected to cost, in dollars (M12's price of a task, a session's mean cost, a judge call's tokens at the model's price). */
  estimateUsd: number;
  /** The chance the launch pays, when the line has its own number; absent: a Thompson draw from the claim's posterior. */
  pSuccess?: number;
  /** The task the launch is for, recorded with the answer. */
  taskId?: string;
}

export interface BudgetAnswer {
  /** `launch`: go ahead. `skip`: do not (the estimate is over the share of what is left, weighted by the chance of success). */
  action: "launch" | "skip";
  /** Who answered: the rule, the exploration floor, or a `decide` call where the rule had no numbers. */
  by: "rule" | "floor" | "decide" | "probe" | "progress" | "memory";
  reason: string;
  /** True when the exploration floor let the launch through over the threshold. */
  exploration: boolean;
  thresholdUsd?: number;
}

/** A task of the ledger as a line sees it (documentation/ledger.md). */
export interface TaskInfo {
  taskId: string;
  kind: TaskKind;
  status: TaskStatus;
  /** Why it has its status: the reason of its last move. */
  reason?: string;
  /** Who works on it, once someone does. */
  owner?: string;
  claimId?: string;
  edgeId?: string;
  dependsOn: readonly string[];
  /** What must hold for the task to be `done`, in terms of claim and edge statuses. */
  acceptance: TaskAcceptance;
  budget: TaskBudget;
  parentTaskId?: string;
  /** The line that proposed it; absent for a task the orchestrator made. */
  proposedBy?: string;
  title?: string;
  /** While `blocked`: what it waits for. */
  blockedBy?: readonly string[];
}

/** A routing decision about a task (documentation/ledger.md, "Routing"). */
export interface RoutingInfo {
  taskId: string;
  action: RouteAction;
  signal: { type: RouteSignalType; value: string };
  reason: string;
  attemptId?: string;
  nodeId?: string;
}

/**
 * A task a line asks for. The orchestrator commits it, or refuses it with a reason: it makes the
 * task for the problem the line is working on, with the line as its proposer and, unless the
 * ledger says otherwise, its owner. A line does not choose a task's status or its owner.
 */
export interface TaskProposal {
  kind: TaskKind;
  /** Default: the problem's claim, for the kinds that are about a claim. */
  claimId?: string;
  edgeId?: string;
  /** Tasks of the problem that must be done first. */
  dependsOn?: readonly string[];
  acceptance: TaskAcceptance;
  budget?: TaskBudget;
  /** The task this one continues or replaces, for example the one a routing decision was about. */
  parentTaskId?: string;
  title?: string;
}

export type TaskProposalResult = { accepted: true; taskId: string } | { accepted: false; reason: string };

/** Which tasks `TaskApi.list` returns; every given criterion must hold. */
export interface TaskQuery {
  statuses?: readonly TaskStatus[];
  kinds?: readonly TaskKind[];
  claimId?: string;
  owner?: string;
}

/**
 * The ledger as a line sees it: the problem's tasks, read-only, and a way to propose more. The
 * orchestrator alone writes the ledger; a line that wants work done asks, and reads the answer.
 */
export interface TaskApi {
  /** The problem's tasks, in the order they were made. */
  list: (query?: TaskQuery) => TaskInfo[];
  get: (taskId: string) => TaskInfo | undefined;
  /** The problem's tasks that may start now: `ready`, owned or not. */
  ready: () => TaskInfo[];
  /** The routing decisions about one task, or about every task of the problem. */
  routings: (taskId?: string) => RoutingInfo[];
  /** Proposes a task. Nothing is written when the orchestrator refuses it. */
  propose: (proposal: TaskProposal) => TaskProposalResult;
  /**
   * Changes the owner of a task of the problem that has not started. The orchestrator commits it
   * (`task.assigned`) or refuses it with a reason. The fleet's choice of owners goes through the
   * orchestrator, not through a line; a line that wants a task done by someone else says so here.
   */
  assign: (taskId: string, owner: string, reason: string) => { assigned: true } | { assigned: false; reason: string };
}
