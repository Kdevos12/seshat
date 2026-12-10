import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import type { AgentMessage, ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { Api, CacheRetention, Model, Models } from "@earendil-works/pi-ai";
import type { BenchIndex, ProblemEntry } from "@seshat/bench";
import {
  BlobStore,
  budgetClassOf,
  CheckFailedError,
  environmentId,
  hashJson,
  isFinalTaskStatus,
  Journal,
  type Json,
  type LeanCertifier,
  loadMemoryChain,
  type MemoryChain,
  newId,
  type ProblemOutcome,
  ProofValidator,
  type ProvenanceContext,
  type Reference,
  readEvents,
  SKETCH_POLICY,
  sha256Hex,
  stampProvenance,
} from "@seshat/core";
import { modelOrderOf } from "@seshat/fleet";
import { environmentImports, environmentProbe, leanEnvRecord, readLock } from "@seshat/lean-env";
import { type JsonObject, type LineId, type LineRegistry, lineLeanEnv, resolveLines, resumeRefusals } from "@seshat/lines";
import { registryDefinitions, seedDefinitions } from "./library-registry.ts";
import { CARD_NOTES_CHARS, frontier as frontierOf, frontierGrowth, type FrontierKind, INFORMAL_PROOF_KIND, informalProofOfNodes, MemoryStore, type ModelRanking, sketchOfNodes, type StatementIdentity } from "@seshat/memory";
import { maskedCount } from "./mask.ts";
import { LEAN_SEARCH, LeanSearchPush, PRIVATE_REASON, RegistryLeanSearch } from "@seshat/lean-search";
import { LEAN_CERTIFY, messageOf, pricesHash, RegistryLeanCertifier, RegistryLeanChecker, type Registry } from "@seshat/registry";
import { type GateSettings, gateSettings, leanSketchFor, NO_PROGRESS, progressOf, TaskLedger } from "@seshat/scheduler";
import { type Grant, markOf, NO_MARK, recordedRounds, Rotation } from "./rounds.ts";
import { Breakpoints } from "./breakpoints.ts";
import { BudgetGate, reportImpasse } from "./budget-gate.ts";
import { MissingLibraryWatch } from "./missing-library.ts";
import { recordGap } from "@seshat/library-builder";
import { problemDecide } from "./decide.ts";
import { lineLlm } from "./llm.ts";
import { Ledger } from "./budget.ts";
import { beginTurn, closeTurn, waitingProblems } from "./consortium.ts";
import { checkDecideSettings, type DecideSettings, resolveDecideSettings, sitesSentOutside } from "@seshat/decide";
import { type ProblemLines, RunLines } from "./line-runtime.ts";
import { LINES } from "./lines.ts";
import { type Certification, conflictNote, type LoadedProblem, loadProblem, Workbench } from "./problem.ts";
import { PROMPT_VERSION, promptHash } from "./prompt.ts";
import { promptTarget, screenPrompt } from "./prompt-screen.ts";
import { createProverTasks, endProverTask, type ProverTask } from "./prover-tasks.ts";
import { type ProverResult, type ProverResume, runProver } from "./prover.ts";
import type { RetryPolicy } from "./retry.ts";
import { type RunReport, writeReport } from "./report.ts";
import {
  beginResumption,
  configMismatches,
  finishedResults,
  type InterruptedProblem,
  interruptedProblems,
  proofPath,
  problemsOf,
  proverResumeOf,
  resumedProblemOf,
  readRecordedRun,
  recoverCandidate,
  type RecordedRun,
} from "./resume.ts";
import { Router } from "./routing.ts";
import { applyDrops, claimAndParts, HINT_KIND, steering } from "./team.ts";
import { type ConsortiumConfig, checkConsortium, isTurnEnded, type Turn, type TurnLimit } from "./turns.ts";
import { OffPeakGate } from "./offpeak.ts";
import { PriceBook } from "./prices.ts";
import { chainProblems, modelFreePart, renderModelFreeSection } from "./consolidate.ts";
import { createVariant } from "@seshat/graph";
import { CONSTRUCT_OPTIONS, currentMode, frontierTerms, GATED_LINES, MODE_LINES, REFORMULATE_ORIGIN, reformulations } from "./plateau.ts";
import { REFLECT_USD, reflectOnce, SITE_CAMPAIGN_REFLECT } from "./dossier-build.ts";
import { narrativeCall, NARRATIVE_USD, turnNarrative, writeAccount } from "./account.ts";
import { keepResultCurrent, writeResult } from "./result.ts";
import { refusalLine } from "./provider-errors.ts";
import { describeShape, type Horizon, type HumanMode, runShape, shapeProblems } from "./run-shape.ts";
import { type CampaignConfig, campaignConfigProblems, UNBOUNDED_SESSIONS } from "./campaign-config.ts";
import { ABORT_BUDGET, ABORT_SOLVED, ABORT_STOPPED, type PacketMode, PACKET_MODES, type SessionLimits } from "./session.ts";
import { RunSetupError } from "./setup-error.ts";
import { docstringOf, LIT_SEARCH } from "@seshat/lit";
import { checkIntake, type IntakeConfig, INTAKE_P_SUCCESS, intakeStep, recordConsent } from "./intake.ts";
import { checkConsult, type ConsultConfig } from "./consult.ts";
import { describeRoles, RoleBook, roleWarnings, type RolesConfig, resolveRoles } from "./roles.ts";
import { recordLeanSketch, recordSketch, sketchProblem } from "./sketch.ts";
import { checkTools, COMPUTE_TOOLS, computeFallbacks, pinTools, toolName } from "./tools.ts";
import { fileStatement } from "./solve-tools.ts";
import { computeFirstCases } from "./first-cases.ts";
import { frontierConfigProblems } from "./frontier-view.ts";
import { type RestartsConfig, resolveRestarts, restartsConfigProblems } from "./restarts.ts";
import { checkLeanDraft, leanDraft, type LeanDraftConfig, type LeanDraftDeps } from "./lean-draft.ts";
import { checkSorryBattery, type SorryBatteryConfig } from "./sorry-battery.ts";
import { type CardsConfig, checkCards, solveCards } from "./cards.ts";
import { type ExternalAgentConfig, externalAgentProblems, externalAgentRecord } from "./external-agent.ts";
import { DEFAULT_DRY_CHECKS, DEFAULT_REDRAFT_DEPTH, DEFAULT_SHOW_ALL, lockedViewOf, type LongProofConfig, DEFAULT_LONG_TRIAGE_USD, LONG_PROOF_WEIGHTS, longProofConfigProblems, recordTriage, TRIAGE_KIND, triageInputOfProjection, triageOfNodes, triageProblem } from "./triage.ts";
import { runChild } from "./child.ts";
import { checkInformalFirst, detectFalseTarget, hasInformalProof, HITS_PER_FACT, INFORMAL_CALL_SHARE, INFORMAL_LINE, type InformalFirst, informalSettings, lookupFacts, recordInformalProof, runInformalLoop, SITE_INFORMAL_COUNTEREXAMPLE, SITE_INFORMAL_VERIFY } from "./informal.ts";
import { registryCompute } from "@seshat/classical";
import type { TestLemmas } from "@seshat/induction";
import { ClaimBenches, type PendingResult } from "./validate.ts";

/** Everything that decides what a run does, recorded in `run.started`. */
export interface RunConfig {
  /** How the problems were chosen, for the record: `{all: true}`, `{sample, seed}` or `{ids}`. */
  selection: Json;
  /** `provider/id`, as pi-ai names models. */
  model: string;
  thinkingLevel: ThinkingLevel;
  /** Independent provers per problem. */
  provers: number;
  /** Sessions per prover. */
  sessions: number;
  /**
   * What ends a session. `steps` is the new name of `turns` (model responses; plan change LH9): give either, or both when equal (`checkConfig`
   * refuses two different values), and `normalizeLimits` reads one. The journal keeps recording `turns`, so old journals still resume.
   */
  limits: SessionLimits & { steps?: number };
  /** Length limit of a prover's notes. */
  notesChars: number;
  /** Dollars per problem, and for the whole run. */
  budget: { problemUsd: number; runUsd?: number };
  /** Problems worked on at the same time. */
  concurrency: number;
  /** `direct` capabilities given to the provers besides lean_check, such as `compute.sage`. */
  tools: string[];
  /**
   * The capabilities of `tools` that the defaults set added and the person did not name (`lean.lsp` in `v2`): one that cannot be reached at the
   * start is dropped with a warning in the log and the report instead of failing the run. A tool the person named still fails it. Absent: none.
   */
  optionalTools?: string[];
  /**
   * A `direct` capability (the host's compute tool, `compute.sage`) that a problem's sessions get besides `tools` when the router files
   * the problem's statement as finite, about a graph or about numbers (`fileStatement`, documentation/literature.md, "Solve options"). It is
   * checked and pinned at the start of the run like a tool, and recorded as `autoTool` in `run.started`; the problems that are not filed do
   * not get it. A compute tool that cannot be reached at the start is replaced by the next of `COMPUTE_TOOLS` the host offers and that
   * answers (compute.python when Sage is absent, plan change CX3), which is then the one recorded. Absent: none, and a run that records and
   * prompts as it always did.
   */
  autoTool?: string;
  /**
   * With a compute tool in the run (`autoTool`, or `tools` naming it), the harness computes the first cases of a statement that has one natural-number or integer
   * parameter (no model call, through the compute capability), looks the sequence up in the OEIS when the host offers it and the run may send
   * numbers to a third party, and puts the table in the provers' first briefing as computed data (plan change PA10, documentation/induction.md,
   * "The first cases the harness pushes"). Absent: off, and a run that records and prompts as it always did.
   */
  firstCases?: boolean;
  /**
   * The informal proof first (plan changes PA13, NL2, AL1, AL2, documentation/informal.md): once per problem, before the first outer prover session and
   * before M12's first blueprint, a generator (role `planner`) writes a proof in natural language, a verifier (role `verifier`) reads the final text in a
   * fresh context, and the proof is revised or regenerated until `passes` verifier passes in a row say `correct` (default 3) or `rounds` generate-or-revise
   * calls are made (default 4). An accepted proof is a hint journaled as an `informal_proof` node, shown to the outer prover and to the planner as not
   * checked by Lean; it never changes a claim's status. Absent: off, and a run that records and prompts as it always did.
   */
  informalFirst?: InformalFirst;
  /**
   * Heuristic cards in `solve` (plan change PA7, documentation/heuristics.md, "Cards in solve"): once per problem, before the first outer session, the
   * harness picks at most `max` cards (default 1) of the bank whose conditions hold on the statement's model-free features, and the first briefing of
   * the first prover carries them as the fleet's sessions do. The session's `attempt.started` records the card as the fleet records a card shown. No
   * model call. Absent: off, and a run that records and prompts as it always did.
   */
  cards?: CardsConfig;
  /**
   * The classical battery on every `sorry` a prover session leaves (Ruling 40, documentation/classical.md, "The battery on a session's sorry"): after
   * a `lean_check` whose file has no error and still has `sorry`, the harness, with no model call, tries line M10's tactics on each `sorry` (at most
   * `maxSorries`, default 8), puts what closes into the session's working file and says so in the check's answer. `timeoutSec`: the seconds each Lean
   * check of the battery may take (default: the longest limit of a tactic). A closed `sorry` changes no claim's status. Absent: off.
   */
  sorryBattery?: SorryBatteryConfig;
  /**
   * A Lean-only first draft before the probe (plan change CL1, CL2, documentation/scheduler.md, "The Lean draft before the probe"; experimental): at a fresh
   * probe of a problem that is not `long`, one completion with no tools at thinking `off`, capped at `maxOutputTokens` (default 1024), writes the proof as a
   * `have`-sketch in Lean alone; Lean checks it, a draft that passes is a candidate like any other, and one with an error is cut at the first error and
   * continued `resumes` times (default 1). Charged to the probe's ledger. Needs the budget gate. Absent: off, and a run that records and prompts as it always did.
   */
  leanDraft?: LeanDraftConfig;
  /**
   * The formal-cost triage (plan change PA14, documentation/scheduler.md, "The budget gate"): after the informal loop and before the first outer session, the
   * harness classes the problem `invest`, `short` or `skip` from what the journal holds (the informal proof, its facts, `plausible`, the first cases, the
   * statement's size) with no model call, journals it as a `formal_triage` node, and the budget gate reads it: `skip` gives the problem its probe alone,
   * `short` caps the work after the probe at a few probes, `invest` changes nothing. Without the gate it is only journaled. Absent or false: off.
   */
  triage?: boolean;
  /**
   * Long proofs (plan change LP, documentation/scheduler.md, "The budget gate"; needs `triage`): the triage has a fourth class, `long`, for an accepted informal
   * proof over the short limits with at least half its facts found, when the allowance is at least `triageUsd` (default `DEFAULT_LONG_TRIAGE_USD`, $1); and
   * the budget gate follows the frontier's growth for such a problem: a closed hole or a registered healthy blueprint is progress, its sessions go on while
   * holes close, and it stops, journaling why, after `dryChecks` (default 3) finished sessions in a row that closed none. With line M12's `blueprints` and an
   * accepted informal proof (`informalFirst`), `draft` (default true) makes the first blueprint a `have` sketch the planner writes from that proof and the harness lifts
   * into holes before the first outer session (LP2, DP1), and `drafts` (default 1) asks for that many and keeps the one with the fewest holes (DP3); a hole that ends
   * `too_hard` for a reason other than the budget gets that draft with itself as the target, registered on its claim, nested at most `depth` deep (default 1; 0: off; DP7).
   * Absent: off.
   */
  longProof?: LongProofConfig;
  /**
   * The external coding agent on a hole (plan change EA3, documentation/scheduler.md, "An external coding agent at the maximum depth"): under `longProof`, a hole
   * of M12 whose sessions ended `too_hard` past DP7's limit (not for the budget, not suspected false) is handed to this agent, through the `coding-agent`
   * builder's job `hole`, at most `maxHoles` per problem (default 1); its proof goes through `validate`, its last message is quoted data. The agent's settings
   * as in `config/library-builder.json`, with `rounds` (ACP, default 2), `timeoutSec` (default 900), `budgetUsd` and `allowUnmetered`. Absent: off.
   */
  externalAgent?: ExternalAgentConfig;
  /** The prompt cache retention asked of the provider with every request of a session; absent: the provider's own default. */
  cacheRetention?: CacheRetention;
  /**
   * How a session's requests are built from a line's context packet (plan change PD2, documentation/lines.md, "Packet modes"):
   * `prefix_tail` (absent: the default), `append_only`, or `recompiled`, the measurement arm of PE5.
   */
  packetMode?: PacketMode;
  /**
   * The seconds a prover's Lean check may take (plan change CA4, documentation/lean.md, "Bounded checks"); the validator's policy and
   * the certifier keep their limits. Absent: the provers' checks run under the validator's policy (300 s), as they always did.
   * `harness solve`'s defaults set `v2` gives it the host's `checkTimeoutSec` (120).
   */
  checkTimeoutSec?: number;
  /** The name of the defaults set the configuration was made from (`harness solve --defaults`, `student.ts`), for the record; it changes nothing. */
  defaults?: string;
  /**
   * The sessions get the tool `lean_edit(region, old, new)` (plan change CA5, documentation/m0-loop.md, "The edit tool") and a prover prompt
   * that says to use `lean_check` for the first draft and `lean_edit` after it. Absent: off, and a run that records and prompts as it always did.
   */
  editTool?: boolean;
  /**
   * The sessions send the model the one-line summary in place of a check result older than the last four, in batches of four (plan change CA6,
   * documentation/m0-loop.md, "Masked old checks"). The journal is not touched. Absent: off, and a run that records and sends what it always did.
   */
  maskOldChecks?: boolean;
  /**
   * After a check that did not accept the file, the harness searches Lean declarations for each unknown identifier and each hole's goal
   * (capability `lean.search`), checks every hit against the run's Lean, and appends the names and the signatures Lean printed to the
   * check's answer (plan change CA22, documentation/lean.md, "Search pushed by the harness"). The host must offer `lean.search`.
   * Absent: off, and a run that records and answers what it always did.
   */
  leanSearch?: boolean;
  /**
   * The next session's opening message carries the state card, built by code from the journal, and the model's own notes are limited to
   * `CARD_NOTES_CHARS` characters (plan change CA7, documentation/m0-loop.md, "The state card"). Absent: off, and a run that records and
   * prompts as it always did.
   */
  stateCard?: boolean;
  /**
   * The sessions are shown the newest page "what was tried and why it stopped" that a consolidation pass left in the run's memory chain for
   * the problem's claim (`harness consolidate`, documentation/consolidation.md): drawn like a lesson, in the first user message only, judged
   * by its measured effect and switched off when that is negative. Absent: off, and a run that records and prompts as it always did.
   */
  consolidation?: boolean;
  /**
   * With a run budget and more than one problem, the problems are worked round-robin with a cap that doubles from round to round, and a
   * problem without Lean progress at the end of its round is parked (plan change CA8, documentation/scheduler.md, "The budget in rounds").
   * Absent: off, and a problem is worked until its allowance is spent, as it always was.
   */
  budgetRounds?: boolean;
  /**
   * With a run budget, a problem's ledger is capped when it is opened (or resumed) at `min(problemUsd, budgetShare x what remains of the run
   * budget / the problems not yet finished, this one included)`, so that one problem cannot starve the ones after it (plan change PA4,
   * documentation/scheduler.md). With `budgetRounds` the slices of a problem are cut from this ledger, so the bound holds for its total.
   * Absent, or a run without a run budget: today's behaviour exactly. A number above 0.
   */
  budgetShare?: number;
  /**
   * The verified frontier (plan change LH1, LH8, documentation/frontier.md): with `show`, the state card (when on) ends with its top entries, the turn's
   * account, `RESULT.md`, `report.md` and the interface's run view carry a section "Established so far", and each outer prover session's opening user
   * message ends with one line of data about the budget left and the frontier. `weights` overrides the score's weights by kind. The frontier is a
   * projection of the journal and changes no status. Absent: off, and a run that records and prompts as it always did.
   */
  frontier?: { show?: boolean; weights?: Partial<Record<FrontierKind, number>> };
  /**
   * Cold restarts (plan change LH3, documentation/runs.md, "Restarts"): a prover's sessions after its first start from the original file with only the
   * frontier, the dead ends and the state card, with a step limit from the schedule (`geometric`: base, 2 x base, ...; `luby`: base x 1, 1, 2, 1, 1, 2, 4, ...;
   * `base` 6; never above `limits.steps`), and a session ends early when `stuckChecks` (3) consecutive checks fail the same way on the same goal, or by
   * M6's repeat rule. The restart and its reason are on `attempt.finished`. Absent: off, and a run that records and prompts as it always did.
   */
  restarts?: RestartsConfig;
  /**
   * The tool `consult` for the outer provers (plan change NL3, documentation/models-setup.md, "Consult", beta): one question, as text, to another configured
   * model, `maxCalls` times a session (default 2), charged to the problem's ledger and journaled at the site `consult`. Its answer is advice in the
   * prover's context and never changes a claim or a status. Absent: off, no defaults set and no arm turns it on, and a run that records and prompts as it always did.
   */
  consult?: ConsultConfig;
  /**
   * A model, and sampling settings, for each place the harness calls a model from (plan changes CA15 and CA23, documentation/models-setup.md, "Roles"): `prover`
   * (the outer sessions), `planner` (the refinement rounds' call, `scheduler.planner`), `hole` (M12's hole sessions), `verifier` and `consult` (whose `model` is
   * another way to name `consult.model`, which wins when both are given), and `escalation` (`{ model, maxShare }`: the planner's next calls after two rounds
   * without Lean progress, within `maxShare` of the allowance). A model is resolved like the run's own and an unknown one stops the run at its start; each call
   * is charged at its own model's price to the same ledgers. A setting the model's family ignores (the host profile) is not sent and is recorded as ignored.
   * Absent, or a role not named: the run's model and its default settings, and a run that records and sends what it always did.
   */
  roles?: RolesConfig;
  /** The lines the run enables, such as `M1` (documentation/lines.md). None, or absent: M0. */
  lines?: string[];
  /** Options of the enabled lines, by line id: they replace the lines' defaults key by key. */
  lineOptions?: Record<string, JsonObject>;
  /**
   * Consortium mode (documentation/human.md): turns that end by themselves at a limit or a breakpoint,
   * and an account for the research team. Absent: an ordinary run, which records what it always did.
   */
  consortium?: ConsortiumConfig;
  /**
   * The run's horizon (plan change LH9, documentation/runs.md): `episode`, a bounded number of sessions; or `campaign` (documentation/campaign.md):
   * a prover's sessions are not capped (`sessions` is ignored) and money, time and the claim bound the run; it works in turns, so it needs `human`
   * `digest` or `consortium`. Absent: `episode`, recorded as such in `run.started`.
   */
  horizon?: Horizon;
  /**
   * Whether the run stops for a person (LH9): `none`, `consortium` (turns that wait; it needs `consortium`) or `digest` (turns that do not wait: a
   * campaign's supervisor starts the next by itself; it needs `consortium` turns and `horizon` `campaign`). Absent: `consortium` when the run has
   * consortium turns, `none` otherwise (`runShape`).
   */
  human?: HumanMode;
  /** The pacing and the guard of a campaign (`harness campaign`, documentation/campaign.md); it goes with `horizon` `campaign`. */
  campaign?: CampaignConfig;
  /**
   * The off-peak option (`harness run --offpeak`, documentation/human.md, "Off-peak"): a turn or a session starts only
   * when the host's pricing calendar for the run's model says off-peak, and otherwise waits for the next window
   * (`turn.deferred`). `maxWaitMinutes` bounds each wait, after which the work runs anyway. A host that gives the
   * model no pricing calendar refuses the run. Absent: no waiting, and a run that records what it always did.
   */
  offpeak?: { maxWaitMinutes?: number };
  /**
   * Seeds the draws of unverified memory items (documentation/memory.md, "Randomized inclusion"). A
   * number or a text repeats the draws; absent: the run's id, so that each run draws differently.
   */
  seed?: string | number;
  /**
   * Who makes the typed decisions that order work (documentation/decide.md): `backend` (default
   * `llm`, the run's model), `sites` to override per site or switch one `off`, `votes` for the run's
   * model. Absent: the run's model everywhere. With `jev`, proof states go to a third party.
   */
  decide?: DecideSettings;
  /**
   * The budget gate (documentation/scheduler.md, "The budget gate"; Task 29): a deterministic rule before every paid launch, a probe-first
   * start (one prover, one session, at most a tenth of the problem's budget) that widens only after Lean progress, and a run on
   * `--memory-from` that relaunches nothing already certified under the same environment. `{}` turns it on with the defaults. Where the rule has
   * no numbers `decide` is asked at `budget.wave` and `budget.line` (the run's model by default, Jev if the configuration says so, `off` for the
   * rule alone). Absent: no gate, the provers start together as they always did.
   */
  gate?: GateSettings;
  /**
   * A candidate prompt to measure instead of the merged one (`harness optimize-prompts`, documentation/prompts.md): the text of the
   * prover's system prompt with its placeholders. It passes the strict screen at the start of the run, is recorded in `run.started`, and
   * stamps what the run learns with a prompt version of its own. Absent: the merged prompt, and a run that records what it always did.
   */
  prompts?: { proverSystem?: string };
  /**
   * The intake step (Task 36, documentation/literature.md): before any paid session of a problem, a search of the literature (a judge call
   * under a cap, `literature` nodes, a breakpoint in a run with a person) and tests of the statement itself (vacuity, `plausible`, the first
   * cases). Absent: no intake, and a run that records what it always did.
   */
  intake?: IntakeConfig;
  /**
   * `--private`: nothing of the problem is sent outside the machine and the model provider (documentation/literature.md, "Third
   * parties"). It wins over every option that sends something: the literature step is skipped with the reason, and a run that also asks
   * Jev for decisions is refused, and the backends of `lean.search` that send a query to a service stay off (documentation/lean.md). The
   * one place later tasks read it from. Absent or false: no restriction.
   */
  private?: boolean;
}

export const DEFAULT_CONFIG: Omit<RunConfig, "selection" | "model"> = {
  thinkingLevel: "medium",
  provers: 4,
  sessions: 8,
  limits: { turns: 40, contextTokens: 120_000 },
  notesChars: 4000,
  budget: { problemUsd: 5 },
  concurrency: 1,
  tools: [],
};

/** The limit of a prover's notes: the run's, or `CARD_NOTES_CHARS` when the state card carries the rest. */
function effectiveNotesChars(config: Pick<RunConfig, "notesChars" | "stateCard">): number {
  return config.stateCard === true ? Math.min(config.notesChars, CARD_NOTES_CHARS) : config.notesChars;
}

export interface RunOptions {
  config: RunConfig;
  index: BenchIndex;
  /** The problems to work on, in order. */
  problems: readonly ProblemEntry[];
  /** A checkout of the bench's repository at its revision. */
  checkout: string;
  /** The run directory, created by the run: journal, blobs, transcripts, proofs, report. */
  dir: string;
  models: Models;
  /**
   * Builds the registry of the run's host, writing tool runs to this journal and blobs. `leanEnv` is the
   * Lean environment an enabled line puts the run in (line M17), in place of the host's: the registry
   * has to be built for it (`registry.leanEnv`), or the run does not start.
   */
  registry: (journal: Journal, blobs: BlobStore, options?: { leanEnv?: string }) => Registry;
  /**
   * The Lean environment the registry will be pinned to (its name and hash, as the lock gives them),
   * resolved without building the registry, which needs the journal. A run that starts on earlier
   * journals (`memoryFrom`) compares environments by it, before anything is written; the run is
   * refused when the registry it then builds is pinned to another. Absent: the run's environment is
   * the bench's revision and toolchain, and a registry that is pinned to an environment is refused
   * together with `memoryFrom`.
   */
  leanEnvironment?: (options?: { leanEnv?: string }) => { name: string; hash: string | null } | undefined;
  /** Certifies the candidates. Default: the host's `lean.certify`, if its profile lists one; without a certifier no claim becomes `proved` or `refuted`. */
  certifier?: LeanCertifier;
  /** Stops the run: the problems in progress end as `aborted`. */
  signal?: AbortSignal;
  /** Progress, one line at a time. */
  log?: (line: string) => void;
  /** Revision of this repository. */
  codeRev?: string;
  runId?: string;
  /** The lines that can be enabled, by id. Default: `LINES`, the lines implemented so far. */
  lines?: LineRegistry;
  /**
   * The directory of an earlier run to start on (documentation/memory.md, "Memory across runs"): its journal
   * is replayed before this run's own, pinned by its last hash in `run.started`, and nothing writes it.
   * Ignored by a resume, which reads what the run was started on from its own journal.
   */
  memoryFrom?: string;
  /**
   * The registry of the library's definitions (documentation/library-builder.md, "Review status of definitions"): the run copies them into
   * its own journal at its start, with their review status, so that `ensureClaim` refuses a statement over a definition nobody reviewed. Ignored by a resume.
   */
  libraryRegistry?: string;
  /** What a consortium run takes from the process that works it, not from its recorded configuration. */
  turns?: TurnProcess;
  /**
   * Wall-clock time in milliseconds since the epoch, which the host's pricing calendar is read against (the off-peak
   * rate of a charge, `--offpeak`). Default: `Date.now`; a test sets its own.
   */
  wallClock?: () => number;
  /** Waits for the off-peak option; default: a timer that the run's signal cuts short. A test advances its clock here. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** How the sessions send again a request that a transient error cut; absent: `REQUEST_RETRY` (documentation/m0-loop.md, "Transient errors"). A test sets short waits here. */
  retry?: RetryPolicy;
  /**
   * The bench index file the run was given (`--bench`), written to `resume.json` with the checkout and the host so that RESULT.md can
   * name the exact command that resumes the run. Absent: the command names the checkout and the host alone.
   */
  benchFile?: string;
  /** The person every event of the run is on behalf of (the envelope's `user`, documentation/journal.md). Ignored by a resume, which names its own. */
  user?: string;
  /**
   * Called once, right after `run.started` of a new run and before anything else is written or spent (not by a resume): `harness solve`
   * records the person's signature of the statement here (documentation/quickstart.md). It may write events; it may not spend.
   */
  afterStart?: (journal: Journal) => void;
  /** The person's words, when the statement was formalized from them (`harness solve`): the literature queries use them. */
  prose?: string;
  /**
   * A person's sketch of the proof, or a hint (`harness solve --sketch FILE`, documentation/human.md, "A person's sketch"): at most 20 000 characters, for a run of
   * one problem. It is journaled once, when the problem is registered, as a `hint` node of its claim written by `human:NAME` (`user`; `human:person` when the
   * run has no name), and reaches the first briefing of the outer provers and the planner's prompt. It changes no status. Ignored by a resume, which finds it in the journal.
   */
  sketch?: string;
  /**
   * A person's Lean sketch (`harness solve --sketch FILE.lean`, plan change VL6, documentation/human.md, "A person's Lean sketch"): the file's text, for a run of one
   * problem with line M12 and its option `blueprints`. Its last declaration must state the problem's statement (the signed one), or the run is refused before
   * anything is written. It is journaled once, when the problem is registered, as a `lean_sketch` node written by `human:NAME` with the file as a blob, and M12
   * makes it the problem's first blueprint. It changes no status. Ignored by a resume, which finds it in the journal.
   */
  leanSketch?: string;
  /**
   * Test lemmas the caller already ran for a problem's statement, by problem id (`harness solve` runs them to show them before the signature):
   * the intake step records them and does not run them again.
   */
  testLemmas?: ReadonlyMap<string, TestLemmas>;
}

/** The parts of a consortium run that belong to the process that works a turn (documentation/human.md). */
export interface TurnProcess {
  /** The limit of this turn, when the process is told one: it wins over the team's steer and the turn before's. */
  limit?: TurnLimit;
  /** A model writes a narrative of this turn, whatever the run's configuration says. */
  narrative?: boolean;
  /** Milliseconds, as `performance.now()` gives them: a test sets its own clock. */
  clock?: () => number;
}

export interface ProblemResult {
  problemId: string;
  outcome: ProblemOutcome;
  reason?: string;
  attempts: number;
  usd: number;
  durationMs: number;
  /** Where the candidate proof was written. */
  proof?: string;
}

export interface RunResult {
  runId: string;
  dir: string;
  problems: ProblemResult[];
  usd: number;
  /** Why the run stopped before its last problem. */
  stopped?: string;
  /** The error text of the model provider's refusal (a balance, a key) that stopped the run, when `stopped` is `provider_refused`. */
  providerRefusal?: string;
  /** The report written in the run directory. */
  report: RunReport;
  /** The turn this process worked, for a consortium run: how it ended, and where its account is. */
  turn?: TurnSummary;
}

/** How the turn a process worked ended (documentation/human.md). */
export interface TurnSummary {
  number: number;
  reason: string;
  detail: string;
  /** True when problems wait for the team: the run is not finished, and `harness resume` goes on. */
  paused: boolean;
  /** The account of the turn, relative to the run directory. */
  account: string;
}

/** The pseudo-line the budget gate's own model calls (`decide` at `budget.wave` and `budget.line`) are booked to. */
const GATE_LINE = "gate" as LineId;

/** Problems ending with a harness error in a row: the run stops. */
const MAX_FAILED_PROBLEMS = 3;

export { RunSetupError };

/** The values of `RunConfig.cacheRetention`, as pi-ai names them. */
export const CACHE_RETENTIONS: readonly CacheRetention[] = ["none", "short", "long"];

/** The problems of a configuration, or an empty list when it is sound. */
/** The limits as one value: `steps` and its old name `turns` are the same number, and only `turns` is recorded and read below this point. */
export function normalizeLimits(limits: RunConfig["limits"]): SessionLimits {
  return { turns: limits.steps ?? limits.turns, contextTokens: limits.contextTokens };
}

/** `limits.steps` and `limits.turns` both given and different: the one problem of the alias. */
export function limitsProblem(limits: Partial<RunConfig["limits"]>): string | undefined {
  return limits.steps !== undefined && limits.turns !== undefined && limits.steps !== limits.turns
    ? `limits.steps (${limits.steps}) and limits.turns (${limits.turns}) are the same limit under two names: give one, or the same value`
    : undefined;
}

/** The one value of `--steps` and its old name `--turns` (or of the two keys), or undefined when neither is given; two different values are a `RunSetupError`. */
export function resolveSteps(steps: number | undefined, turns: number | undefined): number | undefined {
  const problem = limitsProblem({ ...(steps !== undefined ? { steps } : {}), ...(turns !== undefined ? { turns } : {}) });
  if (problem !== undefined) throw new RunSetupError(problem.replace(/limits\.steps/, "steps").replace(/limits\.turns/, "turns"));
  return steps ?? turns;
}

export function checkConfig(config: RunConfig): string[] {
  const problems: string[] = [];
  const aliasProblem = limitsProblem(config.limits);
  if (aliasProblem !== undefined) problems.push(aliasProblem);
  problems.push(...shapeProblems(config));
  const whole = (name: string, value: number, min: number) => {
    if (!Number.isInteger(value) || value < min) problems.push(`${name} must be an integer of at least ${min}, got ${value}`);
  };
  whole("provers", config.provers, 1);
  whole("sessions", config.sessions, 1);
  whole("limits.steps", config.limits.steps ?? config.limits.turns, 1);
  whole("limits.contextTokens", config.limits.contextTokens, 1000);
  whole("notesChars", config.notesChars, 100);
  whole("concurrency", config.concurrency, 1);
  if (config.cacheRetention !== undefined && !CACHE_RETENTIONS.includes(config.cacheRetention)) {
    problems.push(`cacheRetention must be one of ${CACHE_RETENTIONS.join(", ")}, got ${String(config.cacheRetention)}`);
  }
  if (config.packetMode !== undefined && !PACKET_MODES.includes(config.packetMode)) {
    problems.push(`packetMode must be one of ${PACKET_MODES.join(", ")}, got ${String(config.packetMode)}`);
  }
  if (config.checkTimeoutSec !== undefined && !(config.checkTimeoutSec >= 1)) problems.push(`checkTimeoutSec must be at least 1 second, got ${config.checkTimeoutSec}`);
  if (new Set(config.tools).size !== config.tools.length) problems.push(`tools lists a capability twice: ${config.tools.join(", ")}`);
  if (config.autoTool !== undefined && config.tools.includes(config.autoTool)) problems.push(`autoTool ${config.autoTool} is also in tools: name it once`);
  if (config.budgetShare !== undefined && !(config.budgetShare > 0)) problems.push(`budgetShare must be above 0, got ${config.budgetShare}`);
  problems.push(...frontierConfigProblems(config.frontier));
  problems.push(...longProofConfigProblems(config.longProof, config.triage === true, (config.lines ?? []).includes("M12") && config.lineOptions?.M12?.blueprints === true));
  problems.push(...externalAgentProblems(config.externalAgent, { longProof: config.longProof !== undefined, blueprints: (config.lines ?? []).includes("M12") && config.lineOptions?.M12?.blueprints === true }));
  problems.push(...restartsConfigProblems(config.restarts));
  problems.push(...campaignConfigProblems(config.campaign));
  if (config.campaign !== undefined && config.horizon !== "campaign") problems.push("campaign settings go with horizon campaign");
  if (!(config.budget.problemUsd > 0)) problems.push(`budget.problemUsd must be positive, got ${config.budget.problemUsd}`);
  if (config.budget.runUsd !== undefined && !(config.budget.runUsd > 0)) {
    problems.push(`budget.runUsd must be positive, got ${config.budget.runUsd}`);
  }
  if (config.informalFirst !== undefined) problems.push(...checkInformalFirst(config.informalFirst));
  if (config.cards !== undefined) problems.push(...checkCards(config.cards));
  if (config.sorryBattery !== undefined) problems.push(...checkSorryBattery(config.sorryBattery));
  if (config.leanDraft !== undefined) {
    problems.push(...checkLeanDraft(config.leanDraft));
    if (config.gate === undefined) problems.push("leanDraft starts at the budget gate's probe: set gate");
  }
  if (config.consortium !== undefined) problems.push(...checkConsortium(config.consortium));
  if (config.offpeak?.maxWaitMinutes !== undefined && !(config.offpeak.maxWaitMinutes > 0)) {
    problems.push(`offpeak.maxWaitMinutes must be a positive number of minutes, got ${config.offpeak.maxWaitMinutes}`);
  }
  problems.push(...checkDecideSettings(config.decide));
  if (config.gate !== undefined) {
    try {
      gateSettings(config.gate);
    } catch (error) {
      problems.push(`gate: ${messageOf(error)}`);
    }
  }
  if (config.prompts?.proverSystem !== undefined) {
    problems.push(...screenPrompt(config.prompts.proverSystem, promptTarget("prover.system")).map((reason) => `prompts.proverSystem: ${reason}`));
  }
  return problems;
}

/** Looks a `provider/id` model up, and checks that its provider has credentials. */
export async function resolveModel(models: Models, name: string): Promise<Model<Api>> {
  const slash = name.indexOf("/");
  if (slash <= 0) throw new RunSetupError(`model ${JSON.stringify(name)}: expected provider/id, as harness models lists them`);
  const provider = name.slice(0, slash);
  const id = name.slice(slash + 1);
  const model = models.getModel(provider, id);
  if (model === undefined) {
    const known = models.getModels(provider).map((m) => m.id);
    throw new RunSetupError(
      known.length === 0
        ? `unknown provider ${provider}`
        : `unknown model ${id} of ${provider}; known: ${known.slice(0, 30).join(", ")}${known.length > 30 ? ", ..." : ""}`,
    );
  }
  const auth = await models.getAuth(model).catch((error: unknown) => {
    throw new RunSetupError(`the credentials of ${provider}: ${messageOf(error)}`, { cause: error });
  });
  if (auth === undefined) {
    throw new RunSetupError(`no credentials for ${provider}: set its API key in the environment (pi-ai's README lists the variables)`);
  }
  return model;
}

/**
 * Runs M0 on a list of bench problems: for each, the provers work in parallel, each in its own Ralph
 * loop, until one finds a proof that passes the fast check, the problem's budget runs out, or every
 * prover has used its sessions. Every fact goes into the run's journal.
 */
export async function runBench(o: RunOptions): Promise<RunResult> {
  return await execute(o);
}

/** What `resumeBench` needs besides the run directory: the run's configuration comes from its journal. */
export interface ResumeOptions {
  /** The directory of the run to continue. */
  dir: string;
  /** The bench the run used: its hash has to be the one the run recorded. */
  index: BenchIndex;
  /** A checkout of the bench's repository at its revision. */
  checkout: string;
  models: Models;
  /** Builds the registry of the run's host; the run's capability registry, tools and certifier have to be the ones it began with. */
  registry: RunOptions["registry"];
  certifier?: LeanCertifier;
  /** Stops the resumed run: the problems in progress end as `aborted`. */
  signal?: AbortSignal;
  log?: (line: string) => void;
  /** Revision of this repository, recorded in `run.resumed`. */
  codeRev?: string;
  /** The lines that can be enabled, by id. Default: `LINES`. */
  lines?: LineRegistry;
  /** The next turn of a consortium run: its limit, whether a model narrates it, its clock. */
  turns?: TurnProcess;
  /** Wall-clock time in milliseconds, as `RunOptions.wallClock`. */
  wallClock?: () => number;
  /** As `RunOptions.sleep`. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** As `RunOptions.retry`. */
  retry?: RetryPolicy;
  /** The person the events of this process are on behalf of. */
  user?: string;
}

/**
 * Continues a run whose process ended without finishing it (a kill, a crash, a usage limit), from its
 * journal alone (documentation/ledger.md, "Resume"). The run is the same: its configuration, bench,
 * prompts, registry, tools, certifier and lines are the ones `run.started` recorded, and a difference
 * is refused before anything is written. The problems that have an outcome keep it. A problem that
 * was begun and has none is taken up where the journal left it: the budgets start from what the
 * journal says was spent, a candidate it found is not found again, a certification it recorded is not
 * made again and one it did not is, and each prover goes on with the file, the last check and the notes
 * of its last session that finished. The problems not begun are run as in a fresh run.
 */
export async function resumeBench(o: ResumeOptions): Promise<RunResult> {
  const recorded = readRecordedRun(o.dir);
  const problems = problemsOf(recorded, o.index);
  return await execute(
    {
      config: recorded.config,
      index: o.index,
      problems,
      checkout: o.checkout,
      dir: o.dir,
      models: o.models,
      registry: o.registry,
      runId: recorded.runId,
      ...(o.certifier !== undefined ? { certifier: o.certifier } : {}),
      ...(o.signal !== undefined ? { signal: o.signal } : {}),
      ...(o.log !== undefined ? { log: o.log } : {}),
      ...(o.codeRev !== undefined ? { codeRev: o.codeRev } : {}),
      ...(o.lines !== undefined ? { lines: o.lines } : {}),
      ...(o.turns !== undefined ? { turns: o.turns } : {}),
      ...(o.wallClock !== undefined ? { wallClock: o.wallClock } : {}),
      ...(o.sleep !== undefined ? { sleep: o.sleep } : {}),
      ...(o.retry !== undefined ? { retry: o.retry } : {}),
      ...(o.user !== undefined ? { user: o.user } : {}),
    },
    recorded,
  );
}

/** A problem to work on, and whether it was begun by the process before. */
interface QueuedProblem {
  entry: ProblemEntry;
  /** Its place in the run's list. */
  k: number;
  again?: InterruptedProblem;
}

async function execute(o: RunOptions, resume?: RecordedRun): Promise<RunResult> {
  const problems = checkConfig(o.config);
  // `limits.steps` and `limits.turns` are one value from here on; the journal records `turns`.
  const config: RunConfig = { ...o.config, limits: normalizeLimits(o.config.limits) };
  // A campaign's sessions are not capped (documentation/campaign.md): money, time and the claim bound it.
  const sessionCap = config.horizon === "campaign" ? UNBOUNDED_SESSIONS : config.sessions;
  // A campaign's plateau mode (LH5), as the supervisor's last `campaign.mode_changed` left it: the turn works in it.
  const plateauMode = config.horizon === "campaign" ? currentMode(resume?.events ?? []) : undefined;
  // The person of a run is the one it began with: a resumed run names none of its own, and a recorded answer of a person's stays theirs.
  const person = o.user ?? resume?.events.find((e) => e.type === "run.started")?.user;
  problems.push(...checkIntake(config.intake, { user: person }));
  if (config.private === true && sitesSentOutside(resolveDecideSettings(config.decide)).length > 0) {
    problems.push("private: the run asks Jev for decisions, which sends proof states to a third party; --private sends nothing outside, so choose one");
  }
  if (problems.length > 0) throw new RunSetupError(`invalid run configuration: ${problems.join("; ")}`);
  // `longProof` turns on M12's draft from the informal proof (plan changes LP2, DP1, DP3), its frozen links (LP3), its local redraft of a hole that ended too hard
  // (DP7, to `depth`), its order of a hole suspected false (VL4, `suspectFirst`), the draft's definitions (VL5a, `localDefs`), `decide +kernel` in the hole pre-flight (VL9, `kernelDecide`) and, with `holeProgress`, the continuation of a hole while Lean shows progress (VL3)
  // where M12 has blueprints, and M3's candidates from them (DP5);
  // a value the person gave for those options stays.
  const lp = config.longProof;
  const lineOptions =
    lp !== undefined && (config.lines ?? []).includes("M12") && config.lineOptions?.M12?.blueprints === true
      ? {
          ...config.lineOptions,
          M12: {
            ...(lp.draft !== false ? { fromInformal: true, ...(lp.drafts !== undefined ? { drafts: lp.drafts } : {}) } : {}),
            ...(lp.freeze !== false ? { freeze: true } : {}),
            ...((lp.depth ?? DEFAULT_REDRAFT_DEPTH) > 0 ? { redraftDepth: lp.depth ?? DEFAULT_REDRAFT_DEPTH } : {}),
            ...(lp.holeProgress === true ? { holeProgress: true } : {}),
            // A hole suspected false is priced low, pre-flighted before the choice and redrafted first (VL4).
            suspectFirst: true,
            // The draft may declare definitions, screened before Lean sees them, which the holes carry and the frozen links lock (VL5a).
            localDefs: true,
            // The pre-flight may close a hole with `decide +kernel`, first on a chunk of a range (VL9).
            kernelDecide: true,
            ...config.lineOptions.M12,
          },
          // M3 reads its candidates from the lemmas M12 locks, failed attempts included (DP5).
          // Past the view's bound, M3's library_search searches the frozen links as a second corpus (VL5b).
          ...((config.lines ?? []).includes("M3") && lp.freeze !== false ? { M3: { fromFrozen: true, frozenShowAll: lockedViewOf(lp)?.showAll ?? DEFAULT_SHOW_ALL, ...config.lineOptions.M3 } } : {}),
        }
      : (config.lineOptions ?? {});
  const enabled = resolveLines(config.lines ?? [], o.lines ?? LINES, lineOptions);
  if (enabled.problems.length > 0) throw new RunSetupError(`the lines of the run${resume !== undefined ? " as the journal recorded them" : ""}: ${enabled.problems.join("; ")}`);
  // A consortium run is resumed after every turn: it starts only with lines that can be (documentation/human.md, "Turns").
  if (config.consortium !== undefined && resume === undefined) {
    const refusals = resumeRefusals(enabled.lines);
    if (refusals.length > 0) throw new RunSetupError(`a consortium run (--human or a turn limit) is resumed after each turn, and it cannot be: ${refusals.join("; ")}`);
  }
  // What of the run is known before the registry is built: the prompt's version, the policy and the lines. The prompt's hash
  // names the provers' tools, so it is taken once they are pinned (a compute tool that cannot be reached is replaced then).
  const proverTemplate = config.prompts?.proverSystem;
  const promptVersion = proverTemplate === undefined ? PROMPT_VERSION : `${PROMPT_VERSION}+${sha256Hex(proverTemplate).slice(0, 8)}`;
  // Where the learned records of this run come from (documentation/memory.md, "Provenance and epochs").
  const provenance: ProvenanceContext = {
    modelId: config.model,
    promptVersion,
    mathlibRev: o.index.source.rev,
    harnessVersion: o.codeRev ?? "unknown",
    budgetClass: budgetClassOf(config.budget.problemUsd),
  };
  // The run's models, weakest first, for the soft failure memory: M1's "already tried" says when a line comes from a weaker model, and a
  // stalled claim whose failures all do is routed to `retry_stronger` (documentation/fleet.md).
  const ranking: ModelRanking = {
    order: modelOrderOf(config.model, enabled.lines.find((entry) => entry.line.id === "fleet")?.options ?? {}),
    budgetClass: provenance.budgetClass,
  };
  const policyRecord = { holes: SKETCH_POLICY.holes, timeoutSec: SKETCH_POLICY.timeoutSec, allowedAxioms: [...SKETCH_POLICY.allowedAxioms] };
  const linesRecord = enabled.lines.map(({ line, options }) => ({
    id: line.id,
    ...(line.version !== undefined ? { version: line.version } : {}),
    options,
  }));
  if (resume !== undefined) {
    // Before anything is opened or written: a run is resumed only if nothing it was begun with changed.
    const refusals = resumeRefusals(enabled.lines);
    if (refusals.length > 0) throw new RunSetupError(`the run cannot be resumed: ${refusals.join("; ")}`);
    const changed = configMismatches(resume.started.config, {
      policy: policyRecord,
      ...(linesRecord.length > 0 ? { lines: linesRecord } : {}),
    });
    if (changed.length > 0) throw new RunSetupError(`the run cannot be resumed with this code: ${changed.join("; ")}`);
    // A run is complete when every problem has an outcome and its last end came after its last resumption.
    // One whose process ended after the last outcome and before `run.finished` is resumed to write it.
    const ended = new Set(resume.events.flatMap((event) => (event.type === "problem.finished" ? [event.data.problemId] : [])));
    const lastEnd = resume.events.findLastIndex((event) => event.type === "run.finished");
    const lastResumption = resume.events.findLastIndex((event) => event.type === "run.resumed");
    if (lastEnd > lastResumption && o.problems.every((entry) => ended.has(entry.id))) {
      throw new RunSetupError(`the run is complete: every problem has an outcome and the run finished, so there is nothing to resume in ${o.dir}`);
    }
    if (config.consortium === undefined && (o.turns?.limit !== undefined || o.turns?.narrative === true)) {
      throw new RunSetupError("a turn limit or --turn-narrative goes with a run that began with --human or a turn limit: this run is an ordinary one");
    }
  }
  const model = await resolveModel(o.models, config.model);
  if (config.consult !== undefined) {
    const problems = checkConsult(config.consult);
    if (problems.length > 0) throw new RunSetupError(problems.join("; "));
    // Looked up now, so that a model or a key that is missing stops the run before any spend.
    await resolveModel(o.models, config.consult.model);
  }
  // The roles' models, looked up now for the same reason; an error names the role.
  if (config.roles !== undefined) await resolveRoles(config.roles, (name) => resolveModel(o.models, name));
  // A person's sketch: refused before anything is written when it is empty or too long, or when the run has more than one problem to give it to.
  if (o.sketch !== undefined && resume === undefined) {
    const flaw = sketchProblem(o.sketch);
    if (flaw !== undefined) throw new RunSetupError(flaw);
    if (o.problems.length !== 1) throw new RunSetupError(`a sketch is for one problem, and this run has ${o.problems.length}: --sketch goes with a single statement`);
  }
  // A person's Lean sketch (VL6): refused before anything is written when it does not read, does not end in the problem's statement, or has no line to read it.
  if (o.leanSketch !== undefined && resume === undefined) {
    if (o.sketch !== undefined) throw new RunSetupError("a run takes one sketch: a text sketch or a Lean sketch, not both");
    if (o.problems.length !== 1) throw new RunSetupError(`a sketch is for one problem, and this run has ${o.problems.length}: --sketch goes with a single statement`);
    if (!enabled.lines.some((entry) => entry.line.id === "M12" && entry.options.blueprints === true)) throw new RunSetupError("a Lean sketch is read by line M12 with its option blueprints: enable them");
    // Read under the problem's header, as M12 reads it; a file that does not load is the problem's own error, reported when it runs.
    const entry = o.problems[0] as ProblemEntry;
    let header: string | undefined;
    try {
      header = loadProblem(o.checkout, entry).sketch.prefix;
    } catch {
      header = undefined;
    }
    const read = leanSketchFor(o.leanSketch, entry.statement, header);
    if ("problem" in read) throw new RunSetupError(`the Lean sketch: ${read.problem}`);
  }
  const proverRoleModel = config.roles?.prover?.model;
  const proverModel = proverRoleModel === undefined || proverRoleModel === config.model ? model : await resolveModel(o.models, proverRoleModel);
  // The tool consult: `RunConfig.consult`, or the `consult` role's model alone (`consult.model` wins when both name one).
  const consultConfig: ConsultConfig | undefined =
    config.consult ?? (config.roles?.consult?.model !== undefined ? { model: config.roles.consult.model } : undefined);
  if (resume === undefined && existsSync(join(o.dir, "journal.jsonl")) && statSync(join(o.dir, "journal.jsonl")).size > 0) {
    throw new RunSetupError(`${o.dir} already holds a run; choose another directory`);
  }
  const runId = resume?.runId ?? o.runId ?? newId("run");
  const log = o.log ?? (() => {});
  const created = resume === undefined && !existsSync(o.dir);
  // The earlier journals a new run starts on, read and checked before anything is written. What is
  // the same Lean environment is decided by the bench's revision and the Lean toolchain (the environment's hash, once a run records one).
  // A line may put the run in a Lean environment of its own (M17); otherwise the host's decides.
  const wanted = lineLeanEnv(enabled.lines);
  let chain: MemoryChain | undefined;
  if (resume === undefined && o.memoryFrom !== undefined) {
    try {
      const reading = o.leanEnvironment?.(wanted !== undefined ? { leanEnv: wanted.name } : {});
      chain = loadMemoryChain(o.memoryFrom, environmentId(o.index.source, reading));
    } catch (error) {
      throw new RunSetupError(`the memory of ${o.memoryFrom} cannot be used: ${messageOf(error)}`, { cause: error });
    }
  }
  let journal: Journal;
  try {
    // A resume may still refuse (the host, registry, tools or certifier are not the run's): it leaves the
    // journal's cut last line for `beginResumption` to deal with, so that a refusal writes nothing to it.
    // A resumed run reads its chain of earlier journals from its own `run.started`.
    journal = Journal.open(o.dir, runId, { ...(resume !== undefined ? { deferRepair: true } : {}), ...(chain !== undefined ? { memory: chain } : {}), ...(o.user !== undefined ? { user: o.user } : {}) });
  } catch (error) {
    if (resume === undefined) throw error;
    throw new RunSetupError(`the journal of ${o.dir} cannot be opened: ${messageOf(error)}`, { cause: error });
  }
  const blobs = new BlobStore(join(o.dir, "blobs"), journal.chain?.blobDirs ?? []);
  const abandon = async (message: string, cause: unknown, opened?: Registry): Promise<never> => {
    await opened?.close();
    journal.close();
    if (created) rmSync(o.dir, { recursive: true, force: true });
    throw new RunSetupError(message, { cause });
  };
  let registry: Registry;
  try {
    registry = o.registry(journal, blobs, wanted !== undefined ? { leanEnv: wanted.name } : {});
  } catch (error) {
    return await abandon(`the registry of the run: ${messageOf(error)}`, error);
  }
  // The third-party policy, set once for the whole run and read nowhere else (documentation/trust.md, "Third parties"): `--private` is for every
  // capability; a person who did not agree to the statement going outside (`harness solve`) leaves `lean.search` and `lit.search` to their local
  // forms. A run without an `intake` config (`harness run` as it was) says nothing and keeps the third parties on.
  registry.restrictThirdParties({
    ...(config.private === true ? { private: true } : {}),
    ...(config.intake !== undefined && config.intake.consent?.allowed !== true ? { local: [LEAN_SEARCH, LIT_SEARCH] } : {}),
  });
  if (config.leanSearch === true && !registry.offers(LEAN_SEARCH)) {
    return await abandon(`leanSearch needs the capability ${LEAN_SEARCH}: host ${registry.host.host} does not offer it`, undefined, registry);
  }
  // The push of verified hits into the provers' check answers (plan change CA22): one for the run, so that a name is checked once per environment.
  const leanSearch =
    config.leanSearch === true
      ? new LeanSearchPush({
          checker: new RegistryLeanChecker(registry, { actor: LEAN_SEARCH }),
          // A name is hidden again only once the answer that showed it has been masked in the history (`mask.ts`); without masking, never.
          ...(config.maskOldChecks === true ? { masked: (shownAt: number, now: number) => shownAt <= maskedCount(now) } : {}),
          search: async (request, signal) => {
            const found = await new RegistryLeanSearch(registry).search(
              { ...request, ...(config.private === true ? { private: true } : {}) },
              { actor: LEAN_SEARCH, ...(signal !== undefined ? { signal } : {}) },
            );
            // A backend that failed makes the answer partial, and a partial answer is not kept; one a private run left out by design is not a failure.
            return found === undefined ? undefined : { names: found.hits.map((hit) => hit.name), complete: found.skipped.every((s) => s.reason === PRIVATE_REASON) };
          },
        })
      : undefined;
  if (leanSearch !== undefined) {
    // Said once, at the start: a search with no backend, or none usable, changes nothing and would otherwise do so silently.
    const entry = (await registry.health(LEAN_SEARCH))[0];
    if (entry === undefined || !entry.ok) log(`warning: leanSearch is on, but ${LEAN_SEARCH} has no usable backend on host ${registry.host.host}: ${entry?.detail ?? "none is set up"}; no hit will be added to the checks' answers`);
  }
  // The host's prices, with the clock its calendar is read against (documentation/m0-loop.md, "Prices"). What the
  // host cannot give is refused here, before `run.started` or `run.resumed` is written.
  const prices = new PriceBook(registry.host.models, o.wallClock);
  const roleBook = config.roles !== undefined ? new RoleBook(config.roles, { model: config.model, thinkingLevel: config.thinkingLevel }, prices) : undefined;
  if (config.offpeak !== undefined && prices.calendarOf(config.model) === undefined) {
    return await abandon(
      `--offpeak needs the host's pricing calendar for ${config.model}: host ${registry.host.host} gives it ${prices.entry(config.model)?.pricing === undefined ? "no pricing table" : "a pricing table without a calendar"} ` +
        "(models in config/hosts, documentation/m0-loop.md, \"Prices\")",
      undefined,
      registry,
    );
  }
  // The run is pinned to the Lean environment its registry was built for, for its whole life (documentation/lean-env.md).
  const leanEnv = registry.leanEnv;
  if (leanEnv !== undefined && (leanEnv.status === "stale" || leanEnv.status === "unknown")) {
    return await abandon(`the Lean environment ${leanEnv.name} cannot be used: ${leanEnv.detail ?? leanEnv.status}`, undefined, registry);
  }
  if (wanted !== undefined) {
    if (leanEnv === undefined || leanEnv.name !== wanted.name) {
      return await abandon(
        `line ${wanted.line} puts the run in the Lean environment ${wanted.name}, and the registry of host ${registry.host.host} was built for ${leanEnv === undefined ? "none" : leanEnv.name}`,
        undefined,
        registry,
      );
    }
    if (leanEnv.hash === null) {
      return await abandon(
        `line ${wanted.line} needs the Lean environment ${wanted.name} resolved on this machine, and it is not (${leanEnv.detail ?? leanEnv.status}): ` +
          "without a hash the run would not say which environment it ran in",
        undefined,
        registry,
      );
    }
  }
  // What line M17 adds to every file of the run: the imports of its environment's extra packages. A run
  // that is in such an environment through the host's LEAN_ENV alone has the pin and the record, not these.
  let envImports: string[] = [];
  let envProbe: string | undefined;
  if (wanted !== undefined && leanEnv?.hash != null && leanEnv.dir !== undefined) {
    try {
      const lock = readLock(leanEnv.dir);
      if (lock === undefined || lock.hash !== leanEnv.hash) throw new Error(`the lock in ${leanEnv.dir} is not the one the registry pinned`);
      envImports = environmentImports(lock);
      envProbe = environmentProbe(lock);
    } catch (error) {
      return await abandon(`the Lean environment ${leanEnv.name}: ${messageOf(error)}`, error, registry);
    }
  }
  const certifier = o.certifier ?? RegistryLeanCertifier.forHost(registry);
  // A certifier of the host that its factory refuses to make (no project, no sandbox) would fail every
  // certification of the run: the run says so now, and the journal records why.
  const unusable = o.certifier === undefined && certifier !== undefined ? await registry.usable(LEAN_CERTIFY) : undefined;
  const certifierDown = unusable !== undefined && !unusable.ok ? unusable.detail : undefined;
  const autoIds = config.autoTool !== undefined ? [config.autoTool] : [];
  const toolProblems = checkTools(registry, [...config.tools, ...autoIds]);
  if (toolProblems.length > 0) return await abandon(`the tools of the run: ${toolProblems.join("; ")}`, undefined, registry);
  // "The host's compute tool" (CA17): when the run's `autoTool` cannot be reached, the next compute tool the host offers takes its place
  // (compute.python on Pyodide when Sage is absent, plan change CX3). A fallback the run could not give its provers is not tried.
  const autoFallbacks = config.autoTool !== undefined ? computeFallbacks(registry, config.autoTool).filter((id) => !config.tools.includes(id) && checkTools(registry, [id]).length === 0) : [];
  // A tool that cannot be reached now would answer every prover's call with an error.
  const pinnedAll = await pinTools(registry, [...config.tools, ...autoIds], config.optionalTools ?? [], config.autoTool !== undefined ? { [config.autoTool]: autoFallbacks } : {});
  if (pinnedAll.problems.length > 0) return await abandon(pinnedAll.problems.join("; "), undefined, registry);
  // The run-wide tools, and the one a problem gets only when it is filed (`autoTool`, or the fallback that replaced it): pinned together, recorded apart.
  const autoPinned = (t: { capability: string }): boolean => t.capability === config.autoTool || autoFallbacks.includes(t.capability);
  const pinned = { ...pinnedAll, tools: pinnedAll.tools.filter((t) => !autoPinned(t)) };
  const pinnedAuto = pinnedAll.tools.find(autoPinned);
  // The prompt the provers get names the tools they get: the pinned ones, a fallback in place of the tool it replaced.
  const promptRecord = { version: promptVersion, hash: promptHash(effectiveNotesChars(config), [...pinned.tools, ...(pinnedAuto !== undefined ? [pinnedAuto] : [])].map((t) => toolName(t.capability)), proverTemplate, config.editTool === true) };
  if (resume !== undefined) {
    const changed = configMismatches(resume.started.config, { prompt: promptRecord });
    if (changed.length > 0) return await abandon(`the run cannot be resumed with this code: ${changed.join("; ")}`, undefined, registry);
  }
  // The statement identity of the run is the one an enabled line gives; without one, the text's.
  const giver = enabled.lines.find((entry) => entry.line.identity !== undefined)?.line;
  let identity: StatementIdentity | undefined;
  try {
    identity = giver?.identity?.({ registry });
  } catch (error) {
    return await abandon(`the statement identity of line ${giver?.id}: ${messageOf(error)}`, error, registry);
  }
  for (const sub of ["transcripts", "proofs"]) mkdirSync(join(o.dir, sub), { recursive: true });
  // The one writer of `transcripts/ID.json`: the provers' sessions (an attempt's id) and the hole sessions (`hole_...`) both write through it.
  const transcript = (sessionId: string, messages: AgentMessage[]) => writeFileSync(join(o.dir, "transcripts", `${sessionId}.json`), `${JSON.stringify(messages)}\n`);
  // RESULT.md is rewritten after every certified result and at every stop (documentation/quickstart.md, "RESULT.md").
  const stopResultKeeping = keepResultCurrent(journal, o.dir, (line) => (o.log ?? (() => {}))(line));

  // The task ledger: the orchestrator is its only writer (documentation/ledger.md).
  const tasks = new TaskLedger(journal);
  const router = new Router(journal, tasks, ranking);

  const toolsRecord = pinned.tools.map((t) => ({ ...t }));
  const certifierRecord = certifier === undefined ? null : `${certifier.implementation} ${certifier.version}`;
  const leanEnvRecorded = leanEnv === undefined ? undefined : leanEnvRecord(leanEnv);
  if (resume === undefined && chain !== undefined && environmentId(o.index.source, leanEnvRecorded) !== chain.environment) {
    return await abandon(
      "the registry of the run is pinned to another Lean environment than the one the memory of earlier runs was read for " +
        `(${leanEnvRecorded === undefined ? "none" : `${leanEnvRecorded.name}, hash ${leanEnvRecorded.hash ?? "unresolved"}`}): pass \`leanEnvironment\` to the run`,
      undefined,
      registry,
    );
  }
  const leanEnvNote =
    leanEnv === undefined
      ? undefined
      : leanEnv.hash !== null
        ? `Lean environment ${leanEnv.name}, hash ${leanEnv.hash.slice(0, 12)}${leanEnv.built === true ? "" : " (resolved, not built here)"}`
        : `Lean environment ${leanEnv.name} is not resolved (${leanEnv.detail ?? leanEnv.status}): the run records the name without a hash, and its results cannot be matched to an environment`;
  const certifierNote =
    certifier === undefined
      ? `no certifier on host ${registry.host.host}: a proof that passes the fast check stays a candidate`
      : certifierDown !== undefined
        ? `certifier ${certifier.implementation} ${certifier.version} is unavailable on host ${registry.host.host} (${certifierDown}): a proof that passes the fast check stays a candidate`
        : `certifier: ${certifier.implementation} ${certifier.version}`;
  if (resume === undefined) {
    const recorded: Json = {
      selection: config.selection,
      problemsHash: hashJson(o.problems.map((p) => p.id)),
      model: config.model,
      thinkingLevel: config.thinkingLevel,
      provers: config.provers,
      sessions: config.sessions,
      limits: { turns: config.limits.turns, contextTokens: config.limits.contextTokens },
      notesChars: config.notesChars,
      budget: { problemUsd: config.budget.problemUsd, runUsd: config.budget.runUsd ?? null },
      concurrency: config.concurrency,
      // Only when given, so that a run without it records what it always did.
      ...(config.cacheRetention !== undefined ? { cacheRetention: config.cacheRetention } : {}),
      ...(config.packetMode !== undefined ? { packetMode: config.packetMode } : {}),
      ...(config.checkTimeoutSec !== undefined ? { checkTimeoutSec: config.checkTimeoutSec } : {}),
      ...(config.defaults !== undefined ? { defaults: config.defaults } : {}),
      ...(config.editTool === true ? { editTool: true } : {}),
      ...(config.maskOldChecks === true ? { maskOldChecks: true } : {}),
      ...(config.consult !== undefined ? { consult: { ...config.consult } } : {}),
      ...(config.roles !== undefined ? { roles: JSON.parse(JSON.stringify(config.roles)) as Json } : {}),
      ...(config.leanSearch === true ? { leanSearch: true } : {}),
      ...(pinnedAuto !== undefined ? { autoTool: { ...pinnedAuto } } : {}),
      ...(config.firstCases === true ? { firstCases: true } : {}),
      ...(config.informalFirst !== undefined ? { informalFirst: { ...informalSettings(config.informalFirst) } } : {}),
      ...(config.cards !== undefined ? { cards: { ...config.cards } } : {}),
      ...(config.sorryBattery !== undefined ? { sorryBattery: { ...config.sorryBattery } } : {}),
      ...(config.leanDraft !== undefined ? { leanDraft: { ...config.leanDraft } } : {}),
      ...(config.triage === true ? { triage: true } : {}),
      ...(config.longProof !== undefined ? { longProof: { ...config.longProof } } : {}),
      // The agent, its transport and its caps; never its command, sandbox or variables, which may hold a key.
      ...(config.externalAgent !== undefined ? { externalAgent: externalAgentRecord(config.externalAgent) } : {}),
      ...(config.stateCard === true ? { stateCard: true } : {}),
      ...(config.consolidation === true ? { consolidation: true } : {}),
      ...(config.budgetRounds === true ? { budgetRounds: true } : {}),
      ...(config.budgetShare !== undefined ? { budgetShare: config.budgetShare } : {}),
      ...(config.frontier?.show === true ? { frontier: { show: true, ...(config.frontier.weights !== undefined ? { weights: { ...config.frontier.weights } } : {}) } } : {}),
      ...(config.restarts !== undefined ? { restarts: { ...config.restarts } } : {}),
      ...(config.campaign !== undefined ? { campaign: { ...config.campaign } } : {}),
      ...(proverTemplate !== undefined ? { prompts: { proverSystem: proverTemplate } } : {}),
      tools: toolsRecord,
      ...(pinnedAll.dropped.length > 0 ? { toolsDropped: pinnedAll.dropped.map((d) => ({ ...d })) } : {}),
      bench: { hash: o.index.hash, source: { ...o.index.source } },
      registry: registry.hash,
      // The host's prices have a hash of their own, which a resumption compares as a warning (documentation/m0-loop.md, "Prices").
      ...(pricesHash(registry.host) !== undefined ? { prices: pricesHash(registry.host) as string } : {}),
      prompt: promptRecord,
      policy: policyRecord,
      certifier: certifierRecord,
      ...(leanEnvRecorded !== undefined ? { leanEnv: leanEnvRecorded } : {}),
      // The installed packs, by content hash (documentation/packs.md), so that the run can be reproduced; only when there are some.
      ...(registry.packs.length > 0 ? { packs: registry.packRecords() as unknown as Json } : {}),
      ...(certifierDown !== undefined ? { certifierUnavailable: certifierDown } : {}),
      // Only with lines, so that an M0 run records what it always did.
      ...(linesRecord.length > 0 ? { lines: linesRecord } : {}),
      // Only in a consortium run, for the same reason.
      ...(config.consortium !== undefined ? { consortium: config.consortium as unknown as Json } : {}),
      ...(config.horizon !== undefined ? { horizon: config.horizon } : {}),
      ...(config.human !== undefined ? { human: config.human } : {}),
      ...(config.seed !== undefined ? { seed: config.seed } : {}),
      ...(config.offpeak !== undefined ? { offpeak: config.offpeak as Json } : {}),
      // Only when given, so that a run without it records what it always did.
      ...(config.decide !== undefined ? { decide: config.decide as unknown as Json } : {}),
      ...(config.gate !== undefined ? { gate: config.gate as unknown as Json } : {}),
      // Only when given, for the same reason; `private` is the single place the run's privacy is read from.
      ...(config.intake !== undefined ? { intake: config.intake as unknown as Json } : {}),
      ...(config.private === true ? { private: true } : {}),
    };
    writeFileSync(
      join(o.dir, "config.json"),
      `${JSON.stringify({ runId, ...(recorded as object), problems: o.problems.map((p) => p.id), codeRev: o.codeRev ?? null }, null, 2)}\n`,
    );
    journal.emit(
      "run.started",
      {
        runId,
        benchId: o.index.benchId,
        problems: o.problems.length,
        host: registry.host.host,
        config: recorded,
        // The axes of the run (documentation/runs.md), derived from what the run has: always recorded, so a report reads them without guessing.
        ...runShape(config),
        ...(o.codeRev !== undefined ? { codeRev: o.codeRev } : {}),
        ...(chain !== undefined ? { memoryFrom: { ...chain.from, relative: relative(resolve(o.dir), chain.from.path) } } : {}),
      },
      "orchestrator",
    );
    // What RESULT.md needs to name the command that resumes the run: not a fact of the run, so not in the journal.
    writeFileSync(
      join(o.dir, "resume.json"),
      `${JSON.stringify({ checkout: resolve(o.checkout), ...(o.benchFile !== undefined ? { bench: resolve(o.benchFile) } : {}), host: registry.host.host }, null, 2)}\n`,
    );
    o.afterStart?.(journal);
    log(`run ${runId}: ${o.problems.length} problem(s) of ${o.index.benchId} with ${config.model} on host ${registry.host.host}, in ${o.dir}`);
    log(`shape: ${describeShape(runShape(config))}`);
    if (config.roles !== undefined && describeRoles(config.roles) !== "") log(`roles: ${describeRoles(config.roles)}`);
    for (const warning of config.roles !== undefined ? roleWarnings(config.roles) : []) log(`warning: ${warning}`);
    for (const note of pinned.notes) log(note);
    log(certifierNote);
    if (leanEnvNote !== undefined) log(leanEnvNote);
  } else {
    // What needs the registry is checked now that it is built: a host, registry, tool or certifier
    // that is not the run's would make it another run.
    const changed = [
      ...(resume.started.host !== registry.host.host ? [`the host: the run recorded ${resume.started.host}, now ${registry.host.host}`] : []),
      ...configMismatches(resume.started.config, {
        registry: registry.hash,
        tools: toolsRecord,
        certifier: certifierRecord,
        // A run of before the environments recorded none, and has none to keep.
        ...(typeof resume.started.config === "object" && resume.started.config !== null && "leanEnv" in resume.started.config
          ? { leanEnv: leanEnvRecorded ?? null }
          : {}),
      }),
    ];
    if (changed.length > 0) return await abandon(`the run cannot be resumed here: ${changed.join("; ")}`, undefined, registry);
    const recordedPrices = (resume.started.config as { prices?: unknown } | null)?.prices;
    if ((recordedPrices ?? undefined) !== pricesHash(registry.host)) {
      log(
        `warning: the host's prices are not the ones this run began with (${typeof recordedPrices === "string" ? "they were changed" : "the run recorded none"}): ` +
          "the dollars already journaled stand, the next responses are charged at the new prices",
      );
    }
    const resumption = beginResumption(journal, tasks, { runId, ...(o.codeRev !== undefined ? { codeRev: o.codeRev } : {}) });
    log(`resuming run ${runId}: ${o.problems.length} problem(s) of ${o.index.benchId} with ${config.model} on host ${registry.host.host}, in ${o.dir}`);
    log(
      `resumption ${resumption.resumption}: ${resumption.interrupted.attempts} session(s), ${resumption.interrupted.toolRuns} tool run(s) and ${resumption.interrupted.tasks} task(s) were cut by the interruption` +
        `${resumption.tornTail !== undefined ? `; the journal's last line was cut (${resumption.tornTail.bytes} bytes ${resumption.tornTail.action === "dropped" ? "dropped" : "kept: it was a whole event"})` : ""}`,
    );
    for (const note of pinned.notes) log(note);
    log(certifierNote);
    if (leanEnvNote !== undefined) log(leanEnvNote);
  }

  // A model with no price anywhere is charged $0, and no dollar cap can then stop it: refused when a dollar cap is
  // given on purpose (--run-budget-usd, a turn's usd), and said in the log otherwise (the default per-problem budget
  // is always there, and a free local model is legitimate).
  const roleModels = new Set<string>(
    config.roles === undefined
      ? []
      : [
          ...Object.entries(config.roles).flatMap(([, role]) => (typeof (role as { model?: unknown }).model === "string" ? [(role as { model: string }).model] : [])),
          // A role's `deeper` model (MM1) is charged at its own price like any role model, so an unpriced one is refused under a cap as well.
          ...Object.values(config.roles).flatMap((role) => (typeof (role as { deeper?: { model?: unknown } }).deeper?.model === "string" ? [(role as { deeper: { model: string } }).deeper.model] : [])),
        ],
  );
  for (const name of [...new Set([...ranking.order, ...roleModels])]) {
    const slash = name.indexOf("/");
    const known = slash > 0 ? o.models.getModel(name.slice(0, slash), name.slice(slash + 1)) : undefined;
    if (known === undefined || !prices.isFree(known)) continue;
    const capped = config.budget.runUsd !== undefined || config.consortium?.limit.usd !== undefined;
    const advice = `give it a pricing entry in the host profile's models (documentation/m0-loop.md, "Prices")`;
    if (capped && (name === config.model || roleModels.has(name))) {
      return await abandon(`${name} has no price in host ${registry.host.host} or in pi-ai, so it would be charged $0 and --run-budget-usd or the turn's usd limit could never stop it: ${advice}`, undefined, registry);
    }
    log(`warning: ${name} has no price in host ${registry.host.host} or in pi-ai: its responses are charged $0 and no dollar budget sees them; ${advice}`);
  }
  const offpeak =
    config.offpeak === undefined
      ? undefined
      : new OffPeakGate({
          runId,
          journal,
          prices,
          model: config.model,
          ...(config.offpeak.maxWaitMinutes !== undefined ? { maxWaitMinutes: config.offpeak.maxWaitMinutes } : {}),
          ...(o.sleep !== undefined ? { sleep: o.sleep } : {}),
          log,
        });
  // A consortium turn starts at an off-peak hour, or after the wait; the turn's own clock begins when it does.
  if (offpeak !== undefined && config.consortium !== undefined) await offpeak.wait({ scope: "turn", turn: journal.projection.turns().started + 1 }, o.signal);
  // What the team asked for, carried out before any work: a problem whose claim it dropped ends (documentation/human.md).
  const dropped = resume !== undefined ? applyDrops(journal, tasks) : undefined;
  // Consortium mode: the turn this process works. It ends by itself at its limit or at a breakpoint.
  const turn: Turn | undefined =
    config.consortium === undefined
      ? undefined
      : beginTurn(journal, {
          consortium: config.consortium,
          ...(o.turns?.limit !== undefined ? { flag: o.turns.limit } : {}),
          ...(o.turns?.clock !== undefined ? { now: o.turns.clock } : {}),
          // A campaign counts a turn's spend on the day it began (documentation/campaign.md, "Pacing").
          at: new Date((o.wallClock ?? Date.now)()).toISOString(),
        });
  if (turn !== undefined) {
    const limit = Object.entries(turn.limit).map(([name, value]) => `${value} ${name}`).join(", ");
    log(`turn ${turn.number} begins: ${limit === "" ? "no limit, only the breakpoints end it" : `it ends at ${limit}`} (${turn.source})`);
  }
  if (dropped !== undefined && (dropped.problems.length > 0 || dropped.tasks > 0)) {
    log(`the team dropped ${dropped.problems.length} problem(s) and ${dropped.tasks} other task(s)`);
  }

  // The memory and the lines' runtime exist only when a line is enabled or the run starts on earlier
  // journals: M0 on nothing runs as it always did.
  let runLines: RunLines | undefined;
  let benches: ClaimBenches | undefined;
  let memory: MemoryStore | undefined;
  const libraryDefinitions = resume === undefined && o.libraryRegistry !== undefined ? registryDefinitions(o.libraryRegistry) : [];
  if (enabled.lines.length > 0 || journal.chain !== undefined || libraryDefinitions.length > 0 || config.intake !== undefined) {
    memory = new MemoryStore({ journal, blobs, provenance, ...(identity !== undefined ? { identity } : {}) });
    if (chain !== undefined) openEpochOf(journal, memory, chain, provenance, log);
    if (libraryDefinitions.length > 0) log(`the run starts with ${seedDefinitions(memory, libraryDefinitions).length} definition(s) of the library registry`);
  }
  // The classical battery on the `sorry` a session's check leaves: the run's setting, which the `test` mode of a campaign turns on for its turn whatever the setting is (LH5). The provers' sessions and the hole sessions use it.
  const sorryBattery = config.sorryBattery !== undefined || plateauMode === "test" ? { config: config.sorryBattery ?? {}, host: { have: new Set(m10Packages(config)) } } : undefined;
  const linesBattery = sorryBattery ?? (config.longProof !== undefined ? { config: {}, host: { have: new Set(m10Packages(config)) } } : undefined);
  if (memory !== undefined && enabled.lines.length > 0) {
    benches = new ClaimBenches({ journal, registry, memory, blobs, log, ...(certifier !== undefined ? { certifier } : {}) });
    runLines = new RunLines({
      lines: enabled.lines,
      runId,
      journal,
      blobs,
      registry,
      memory,
      benches,
      tasks,
      models: o.models,
      model: config.model,
      resolveModel: (name) => resolveModel(o.models, name),
      thinkingLevel: config.thinkingLevel,
      log,
      seed: config.seed ?? runId,
      ...(config.longProof !== undefined ? { longProof: true } : {}),
      ...(config.externalAgent !== undefined ? { externalAgent: config.externalAgent } : {}),
      transcript,
      ...(leanSearch !== undefined ? { leanSearch } : {}),
      // The lines get the run's battery, or the default one under `longProof` (the draft's steps, DP1, and the hole sessions, DP4).
      ...(linesBattery !== undefined ? { sorryBattery: linesBattery } : {}),
      ...(config.consortium !== undefined ? { human: true } : {}),
      // Without a plateau window (no `plateauUsd` and no run allowance) no mode is ever entered, so the lines are not gated: they run as before the modes.
      ...(config.horizon === "campaign" && (config.campaign?.plateauUsd !== undefined || config.budget.runUsd !== undefined)
        ? { modeGate: { gated: GATED_LINES, on: plateauMode !== undefined && MODE_LINES[plateauMode] !== undefined ? [MODE_LINES[plateauMode] as string] : [], options: plateauMode === "construct" ? { M16: { ...CONSTRUCT_OPTIONS } } : {} } }
        : {}),
      ranking,
      decide: resolveDecideSettings(config.decide),
      prices,
      ...(config.checkTimeoutSec !== undefined ? { checkTimeoutSec: config.checkTimeoutSec } : {}),
      ...(o.signal !== undefined ? { signal: o.signal } : {}),
      ...(turn !== undefined ? { turn } : {}),
      ...(roleBook !== undefined ? { roles: roleBook } : {}),
    });
    log(`lines: ${runLines.ids.join(", ")}`);
    const outside = sitesSentOutside(resolveDecideSettings(config.decide));
    if (outside.length > 0) {
      log(`decide: at ${outside.join(", ")} the states and questions are sent to Jev, a third party (documentation/decide.md); without its key or host the run's model decides`);
    }
  }

  const runLedger = new Ledger(config.budget.runUsd);
  // The turn counts every model response of the run, a prover's or a line's, as the run's ledger is charged.
  if (turn !== undefined) runLedger.observe((cost) => turn.charge(cost));
  const breakpoints =
    turn !== undefined && config.consortium !== undefined
      ? new Breakpoints({ journal, turn, settings: config.consortium.impasse, events: resume?.events ?? [] })
      : undefined;
  // The outcomes the earlier processes wrote stay; the budget starts from what the journal says was spent.
  const results: ProblemResult[] = resume === undefined ? [] : finishedResults(resume.events, o.problems, o.dir);
  if (resume !== undefined) runLedger.seed(journal.projection.totalSpend());
  for (const problem of dropped?.problems ?? []) {
    results.push({ problemId: problem.problemId, outcome: "aborted", reason: "dropped by the team", attempts: problem.attempts, usd: problem.usd, durationMs: problem.durationMs });
  }
  let stopped: string | undefined;
  let providerRefusal: string | undefined;
  let failedInARow = 0;
  const stopReason = (): string | undefined => {
    if (stopped !== undefined) return stopped;
    if (o.signal?.aborted) return "aborted";
    if (runLedger.exhausted) return "budget_exhausted";
    return undefined;
  };

  /**
   * The run's budget in rounds (CA8): with a run budget and several problems, the problems take turns, a slice at a time. A run of one problem,
   * or without a run budget, is worked as it always was.
   */
  let rounds: Rotation | undefined;
  if (config.budgetRounds === true && config.budget.runUsd !== undefined) {
    const { runUsd, problemUsd } = config.budget;
    const k = o.problems.length;
    if (resume === undefined && problemUsd > runUsd / k + 1e-9) {
      log(`warning: the problem allowance ($${problemUsd}) is above its fair share of the run's budget ($${(runUsd / k).toFixed(4)} = $${runUsd} / ${k} problem${k === 1 ? "" : "s"}): one problem can still take more than its share, up to the round's cap`);
    }
    // PA5: with the gate on (so with a probe), round 0 gives a problem at least what the probe may spend, a fraction of the problem allowance.
    const floorUsd = config.gate === undefined ? 0 : Math.min(gateSettings(config.gate).probeFraction * problemUsd, problemUsd);
    if (resume === undefined && k > 1 && floorUsd * k > runUsd + 1e-9) {
      log(`warning: the run's budget ($${runUsd}) cannot give each of the ${k} problems the probe's cap ($${floorUsd.toFixed(4)}): the problems are served in the run's order until the budget is spent, and the last may never begin`);
    }
    const earlier = resume === undefined ? undefined : recordedRounds(resume.events);
    if (k > 1) {
      rounds = new Rotation({
        runUsd,
        k,
        ...(floorUsd > 0 ? { floorUsd } : {}),
        concurrency: config.concurrency,
        order: o.problems.map((p) => p.id),
        journal,
        measure: (id) => {
          const claimId = journal.projection.problem(id)?.claim_id;
          return claimId === undefined ? { ...NO_MARK } : markOf(memory !== undefined ? progressOf(memory, id, claimId) : NO_PROGRESS, journal.projection.attempts(claimId));
        },
        spent: (id) => journal.projection.problemSpend(id).usd,
        found: (id) => {
          const claimId = journal.projection.problem(id)?.claim_id;
          const status = claimId === undefined ? undefined : journal.projection.claim(claimId)?.status;
          return status === "computed" || status === "proved" || status === "refuted";
        },
        over: () => turn?.ended !== undefined || stopReason() !== undefined,
        log,
        ...(earlier !== undefined ? { recorded: earlier } : {}),
        finished: new Set(results.map((r) => r.problemId)),
      });
    }
  }

  const runProblem = async ({ entry, k, again }: QueuedProblem): Promise<void> => {
    let grant: Grant | undefined;
    let rotation = rounds;
    if (rounds !== undefined) {
      grant = await rounds.acquire(entry.id);
      // The run is over for a problem that never began; one that was begun is taken up to its end, as it is without the rotation.
      if (grant === undefined && again === undefined) {
        rounds.done(entry.id);
        return;
      }
      if (grant === undefined) rotation = undefined;
    }
    let result: ProblemResult | undefined;
    try {
      result = await solveProblem(entry, again, rotation, grant);
    } finally {
      rounds?.done(entry.id);
    }
    if (result === undefined) {
      log(`[${k + 1}/${o.problems.length}] ${entry.fullName}: waits for the next turn`);
      return;
    }
    results.push(result);
    breakpoints?.afterProblem(entry.id);
    failedInARow = result.outcome === "error" ? failedInARow + 1 : 0;
    if (failedInARow >= MAX_FAILED_PROBLEMS && stopped === undefined) stopped = "errors";
    log(
      `[${k + 1}/${o.problems.length}] ${entry.fullName}: ${result.outcome}` +
        `${result.reason !== undefined ? ` (${result.reason.slice(0, 160)})` : ""}, ${result.attempts} attempt(s), ` +
        `$${result.usd.toFixed(2)}, ${Math.round(result.durationMs / 1000)} s`,
    );
  };

  /** An M0 problem's claim: one per problem. */
  const createClaim = (entry: ProblemEntry): string => {
    const claimId = newId("clm");
    journal.emit(
      "claim.created",
      { claimId, statementId: entry.statementId, statement: entry.statement, origin: `bench:${o.index.benchId}`, status: "open" },
      "orchestrator",
    );
    return claimId;
  };

  /**
   * Works on a problem. `again` is a problem the process before had registered and not ended: its claim
   * and its registration, its tasks, its spend, the candidate it found and what its provers carried are
   * taken from the journal (documentation/ledger.md, "Resume").
   */
  const problemCap = (ownSpentUsd: number): number => {
    const { problemUsd, runUsd } = config.budget;
    if (config.budgetShare === undefined || runUsd === undefined) return problemUsd;
    const unfinished = Math.max(1, o.problems.length - results.length);
    return Math.min(problemUsd, (config.budgetShare * Math.max(0, runUsd - runLedger.usd + ownSpentUsd)) / unfinished);
  };

  const solveProblem = async (entry: ProblemEntry, again?: InterruptedProblem, rotation?: Rotation, grant?: Grant): Promise<ProblemResult | undefined> => {
    const started = performance.now();
    // The problem's cap (PA4): the allowance, bounded by its share of what the run has left. A resumed problem's own spend is part of what the
    // journal says the run has spent, so it counts as left, and the bound is the one the problem was opened with.
    const priorSpend = again !== undefined ? journal.projection.problemSpend(entry.id) : undefined;
    const capUsd = problemCap(priorSpend?.usd ?? 0);
    const ledger = runLedger.child(capUsd);
    if (priorSpend !== undefined) ledger.seed(priorSpend);
    const domain = entry.ams.map((code) => `msc:${String(code).padStart(2, "0")}`);
    let attempts = 0;
    /** Why the problem stopped spending on its provers at a `missing_library` impasse (IS7), when the policy said so. */
    let missingLibraryStop: string | undefined;
    // The problem's file is read before its claim is made: its prefix is the header the statement is read under.
    let loaded: LoadedProblem | undefined;
    let loadFailure = "";
    try {
      loaded = loadProblem(o.checkout, entry, envImports);
    } catch (error) {
      loadFailure = messageOf(error);
    }
    // With lines, the claim is the memory's: a problem whose statement and prefix already are a
    // claim shares it. A statement the memory cannot name (not in signature form, or the identity
    // fails on it) ends this problem as an error, with a claim made as in M0 to register it by.
    let claimId: string;
    let namingFailure: string | undefined;
    // A run on earlier journals takes up the claim an earlier M0 run made for the same statement.
    const earlierClaim = again === undefined && journal.chain !== undefined ? journal.projection.claimsByStatement(entry.statementId)[0] : undefined;
    if (again !== undefined) {
      claimId = again.claimId;
    } else if (earlierClaim !== undefined) {
      claimId = earlierClaim.claim_id;
    } else if (memory === undefined) {
      claimId = createClaim(entry);
    } else {
      try {
        claimId = (
          await memory.withActor("orchestrator").ensureClaim({
            statement: entry.statement,
            ...(loaded !== undefined ? { header: loaded.sketch.prefix } : {}),
            origin: `bench:${o.index.benchId}`,
            domain,
          })
        ).claimId;
      } catch (error) {
        // With lines a statement the memory cannot name ends the problem; an M0 run that only starts on earlier journals goes on as it always did.
        if (enabled.lines.length > 0) namingFailure = messageOf(error);
        claimId = createClaim(entry);
      }
    }
    if (again === undefined) {
      journal.emit(
        "problem.registered",
        {
          problemId: entry.id,
          claimId,
          target: entry.fullName,
          source: { repo: o.index.source.repo, rev: o.index.source.rev, path: entry.path, line: entry.line },
          domain,
          ...(config.budgetShare !== undefined && config.budget.runUsd !== undefined ? { allowanceUsd: capUsd } : {}),
        },
        "orchestrator",
      );
      // The person's sketch, once, as a hint of the claim (never a status); the first briefing and the planner read it from the journal.
      if (o.sketch !== undefined) recordSketch(journal, { ...(o.user !== undefined ? { by: o.user } : {}), claimId, text: o.sketch });
      // A person's Lean sketch, once, as a file of the claim (VL6); M12 makes it the first blueprint before the first outer session.
      if (o.leanSketch !== undefined) recordLeanSketch(journal, blobs, { ...(o.user !== undefined ? { by: o.user } : {}), claimId, problemId: entry.id, text: o.leanSketch });
    }
    const finish = (outcome: ProblemOutcome, reason?: string, proof?: string): ProblemResult => {
      const durationMs = Math.round(performance.now() - started);
      // What the problem did not finish is over with it: a task that was never started, or one a line proposed.
      tasks.closeProblem(entry.id, `the problem ended: ${outcome}`);
      journal.emit(
        "problem.finished",
        { problemId: entry.id, claimId, outcome, ...(reason !== undefined ? { reason } : {}), attempts, usd: ledger.usd, durationMs },
        "orchestrator",
      );
      return {
        problemId: entry.id, outcome, ...(reason !== undefined ? { reason } : {}), attempts, usd: ledger.usd, durationMs,
        ...(proof !== undefined ? { proof } : {}),
      };
    };
    /**
     * The end of a problem whose lines reached `beforeProvers`: their `afterProblem`, the
     * certification of what they submitted, then `finish`. `afterProblem` is told the outcome as it
     * stands: the problem's own candidate has been certified, what the lines submitted has not. The
     * lines have nothing more to submit once `afterProblem` is over, so their candidates for other
     * claims, for negations, and a late one for this claim are certified after it, and only this
     * problem's (`ClaimBenches.certifyPending`). A line that fails in `afterProblem` makes the problem
     * a harness error, except that a proof or a refutation found stays found, as when certification
     * fails.
     */
    const settle = async (lines: ProblemLines, workbench: Workbench, outcome: ProblemOutcome, reason?: string, proof?: string): Promise<ProblemResult | undefined> => {
      let failure: string | undefined;
      try {
        await lines.afterProblem({ outcome, ...(reason !== undefined ? { reason } : {}), attempts, usd: ledger.usd });
      } catch (error) {
        // The turn ended while the lines closed the problem: it waits for the next turn, as one cut there by a kill does.
        if (turn?.ended !== undefined && isTurnEnded(error)) return undefined;
        failure = messageOf(error);
      }
      const pending = await benches?.certifyPending({ problemId: entry.id, claimId, workbench }, o.signal);
      const ended = endOf({ outcome, ...(reason !== undefined ? { reason } : {}) }, claimId, pending, failure);
      return finish(ended.outcome, ended.reason, proof);
    };

    if (namingFailure !== undefined) return finish("error", `the memory could not name the statement: ${namingFailure}`);
    if (loaded === undefined) return finish("skipped", loadFailure);
    const problem = loaded;

    const controller = new AbortController();
    const stop = () => controller.abort(ABORT_STOPPED);
    if (o.signal?.aborted) stop();
    o.signal?.addEventListener("abort", stop, { once: true });
    try {
      // The budget gate of this problem (Task 29). Its handles on the workbench and the lines are filled in as they are made.
      const live: { workbench?: Workbench; lines?: ProblemLines } = {};
      const gate =
        config.gate === undefined
          ? undefined
          : (() => {
              const llm = lineLlm({
                line: GATE_LINE,
                journal,
                blobs,
                models: o.models,
                model: config.model,
                resolveModel: (name) => (name === config.model ? Promise.resolve(model) : resolveModel(o.models, name)),
                thinkingLevel: config.thinkingLevel,
                ledger,
                problemId: entry.id,
                signal: controller.signal,
                ...(turn !== undefined ? { turn } : {}),
                prices,
              });
              return new BudgetGate({
                settings: gateSettings(config.gate),
                journal,
                problemId: entry.id,
                claimId,
                ledger,
                seed: config.seed ?? runId,
                rung: () => live.lines?.rung ?? 0,
                ...(turn !== undefined ? { turn: () => turn.number } : {}),
                attemptIds: () => live.workbench?.attemptIds ?? [],
                ...(config.triage === true ? { triage: () => triageOfNodes(journal.projection.nodes(TRIAGE_KIND, claimId)) } : {}),
                ...(memory !== undefined ? { informalAccepted: () => informalProofOfNodes(memory.nodes(INFORMAL_PROOF_KIND, { claimId }), () => undefined)?.accepted === true } : {}),
                ...(memory !== undefined ? { leanProgress: () => progressOf(memory, entry.id, claimId), epochWeight: (epoch: number) => memory.weightOf(epoch) } : {}),
                ...(config.frontier?.show === true || config.longProof !== undefined
                  ? (() => {
                      const store = memory ?? new MemoryStore({ journal, blobs });
                      const weights = { ...(config.longProof !== undefined ? LONG_PROOF_WEIGHTS : {}), ...config.frontier?.weights };
                      return {
                        frontierEntries: () => frontierOf(store, claimId, { weights }).entries,
                        ...(config.longProof !== undefined ? { longProof: { dryChecks: config.longProof.dryChecks ?? DEFAULT_DRY_CHECKS, growth: () => frontierGrowth(store, claimId, { weights }) } } : {}),
                      };
                    })()
                  : {}),
                decide: problemDecide({
                  line: GATE_LINE,
                  config: resolveDecideSettings(config.decide),
                  journal,
                  blobs,
                  registry,
                  llm,
                  ledger,
                  problemId: entry.id,
                  claimId,
                  signal: controller.signal,
                  ...(turn !== undefined ? { turn } : {}),
                }),
                log: (text) => log(`${entry.id}: ${text}`),
              });
            })();
      // A claim certified earlier under the same environment is not worked on again (PB5): the chain carries a `proved` or `refuted`
      // status only when the environment is the same, so a status that is there is one this run may rely on.
      if (gate !== undefined && again === undefined && journal.chain !== undefined) {
        const earlier = journal.projection.claim(claimId)?.status;
        if (earlier === "proved" || earlier === "refuted") {
          const reason = `the claim is already ${earlier} in the memory this run started on, under the same Lean environment: nothing is launched again`;
          gate.memorySkip(reason);
          log(`${entry.fullName}: ${reason}`);
          return finish("skipped", reason);
        }
      }
      let reference: Reference;
      try {
        const checker = new RegistryLeanChecker(registry, { actor: "orchestrator" });
        reference = await new ProofValidator(checker, { policy: SKETCH_POLICY }).reference(problem.sketch, problem.source, {
          signal: controller.signal,
        });
      } catch (error) {
        if (controller.signal.aborted) return finish("aborted", "the run was stopped");
        if (error instanceof CheckFailedError && error.status === "server_error") {
          stopped ??= "lean_unavailable";
          return finish("error", `Lean could not be reached: ${error.message}`);
        }
        return finish("skipped", messageOf(error));
      }

      ledger.onExhausted(() => controller.abort(ABORT_BUDGET));
      // Under `longProof` with frozen links the view of the locked prefix is bounded (VL5b); at or below its bound it is what it was.
      const lockedView = config.longProof === undefined ? undefined : lockedViewOf(config.longProof);
      const workbench = new Workbench({
        journal, registry, problem, claimId, problemId: entry.id, reference, blobs, ...(certifier !== undefined ? { certifier } : {}), ...(lockedView !== undefined ? { lockedView } : {}),
      });
      live.workbench = workbench;
      workbench.onCandidate(() => controller.abort(ABORT_SOLVED));

      // A problem that was begun: its attempts count as this problem's, and the candidate its checks
      // found is its candidate, with the certifier's answer for it if the journal holds one.
      let adopted = false;
      if (again !== undefined) {
        for (const attemptId of again.attemptIds) workbench.noteAttempt(attemptId);
        try {
          const recovered = recoverCandidate(journal, blobs, workbench);
          if (recovered !== undefined) {
            workbench.adopt(recovered.candidate, recovered.answer);
            adopted = true;
          }
        } catch (error) {
          return finish("error", `the problem could not be taken up again: ${messageOf(error)}`);
        }
        log(
          `${entry.fullName}: taking it up again after the interruption, ${again.attemptIds.length} attempt(s) so far` +
            `${adopted ? ", with a candidate that passed the fast check" : ""}`,
        );
      }

      // One task per prover: the ledger's record of the work (documentation/ledger.md). They exist before
      // the lines' `beforeProvers`, so that the lines can read them. A problem that was begun has them:
      // the ones the interruption cut are `ready` again.
      const proverTasks = createProverTasks(tasks, {
        problemId: entry.id,
        claimId,
        theorem: entry.fullName,
        provers: config.provers,
        sessions: sessionCap,
        problemUsd: capUsd,
      });
      // The provers had started if any of their tasks ever ran: the lines' `beforeProvers` came before that.
      const begun = again !== undefined && proverTasks.some((task) => (tasks.get(task.taskId)?.running_seq ?? null) !== null);
      // What ended before the interruption stays ended; the rest has work left.
      const endedBefore = proverTasks.flatMap((task) => {
        const row = tasks.get(task.taskId);
        return again !== undefined && row !== undefined && isFinalTaskStatus(row.status) ? [row] : [];
      });
      if (adopted) {
        // The candidate was found before the interruption: the prover that found it is done, and the
        // others have nothing left to do. Nothing runs; the candidate is certified as in a run that was not cut.
        const finder = workbench.candidate?.attemptId === undefined ? undefined : journal.projection.attempt(workbench.candidate.attemptId)?.task_id;
        for (const task of proverTasks) {
          if (tasks.get(task.taskId)?.status !== "ready") continue;
          const budget = "the problem's budget";
          if (task.taskId === finder) {
            tasks.start(task.taskId, `prover ${task.name} resumes after the interruption: its proof had passed the fast check`);
            endProverTask(tasks, task, { stop: "solved", sessions: sessionCap, budget });
          } else {
            endProverTask(tasks, task, { stop: "aborted", sessions: sessionCap, budget });
          }
        }
      }

      // The answer on third parties is journaled for every problem the policy applies to, whether or not the intake step runs below (Task 36b).
      if (config.private === true || config.intake !== undefined) {
        recordConsent({ journal, config: config.intake, private: config.private === true, leanSearch: config.leanSearch === true, events: resume?.events ?? [], problemId: entry.id, ...(person !== undefined ? { user: person } : {}) });
      }

      // The intake step (Task 36): the literature and the statement's hygiene, before any paid session. A problem whose step was written by
      // the process before is not tested again.
      // The `read` mode (LH5): the literature step again, once for each change into it, with the terms the frontier added; hygiene is not repeated. Only with the
      // person's consent as at the start, and the step records its skip with the reason `private` as it always does.
      const readSeq = (resume?.events ?? []).findLast((e) => e.type === "campaign.mode_changed" && e.data.mode === "read")?.seq;
      const readAgain =
        plateauMode === "read" &&
        config.intake?.literature === true &&
        readSeq !== undefined &&
        !(resume?.events ?? []).some((e) => e.type === "intake.finished" && e.data.problemId === entry.id && e.seq > readSeq);
      const readTerms = readAgain ? frontierTerms(frontierOf(new MemoryStore({ journal, blobs, actor: "orchestrator" }), claimId).entries) : [];
      if (config.intake !== undefined && memory !== undefined && !adopted && (readAgain || !(resume?.events ?? []).some((e) => e.type === "intake.finished" && e.data.problemId === entry.id))) {
        try {
          const intakeModel = await resolveModel(o.models, config.model);
          const perMillion = (() => {
            const host = prices.pricingOf(intakeModel);
            return host !== undefined ? { inputPerM: host.cacheMiss, outputPerM: host.output } : { inputPerM: intakeModel.cost.input, outputPerM: intakeModel.cost.output };
          })();
          const step = await intakeStep({
            config: readAgain ? { ...config.intake, hygiene: false } : config.intake,
            private: config.private === true,
            leanSearch: config.leanSearch === true,
            consentRecorded: true,
            journal,
            memory: memory.withActor("orchestrator"),
            registry,
            llm: lineLlm({
              line: "intake" as LineId,
              journal,
              blobs,
              models: o.models,
              model: config.model,
              resolveModel: (name) => (name === config.model ? Promise.resolve(intakeModel) : resolveModel(o.models, name)),
              thinkingLevel: "off",
              ledger,
              problemId: entry.id,
              signal: controller.signal,
              ...(turn !== undefined ? { turn } : {}),
              prices,
            }),
            price: perMillion,
            ...(gate !== undefined ? { ask: async (estimateUsd: number) => { const a = await gate.ask({ site: "judge", estimateUsd, pSuccess: INTAKE_P_SUCCESS }); return { action: a.action, reason: a.reason }; } } : {}),
            checker: new RegistryLeanChecker(registry, { actor: "orchestrator" }),
            allowanceUsd: capUsd,
            ...(o.testLemmas?.get(entry.id) !== undefined ? { testLemmas: o.testLemmas.get(entry.id) as TestLemmas } : {}),
            problemId: entry.id,
            claimId,
            statement: entry.statement,
            ...(o.prose !== undefined || readTerms.length > 0 ? { prose: `${o.prose ?? ""}${readTerms.length > 0 ? `\nTerms the work has added: ${readTerms.join("; ")}` : ""}`.trim() } : {}),
            name: entry.fullName,
            ...(docstringOf(problem.sketch) !== undefined ? { doc: docstringOf(problem.sketch) as string } : {}),
            header: problem.sketch.prefix,
            ...(o.user !== undefined ? { user: o.user } : {}),
            events: resume?.events ?? [],
            signal: controller.signal,
            log: (text) => log(`${entry.fullName}: ${text}`),
          });
          if (step.breakpoint !== undefined && turn !== undefined) {
            // A run with a person stops here, before anything is spent on proving: the problem waits for the next turn.
            turn.strike({ reason: step.breakpoint.reason, detail: `${entry.fullName}: ${step.breakpoint.detail}`, breakpoint: { kind: step.breakpoint.kind ?? step.breakpoint.reason, problemId: entry.id } });
            return undefined;
          }
          if (step.breakpoint !== undefined) log(`${entry.fullName}: ${step.breakpoint.detail} (recorded in the report; the run goes on)`);
        } catch (error) {
          if (turn?.ended !== undefined && isTurnEnded(error)) return undefined;
          if (!controller.signal.aborted) log(`${entry.fullName}: the intake step failed and was left out: ${messageOf(error)}`);
        }
      }

      // The `reformulate` mode (LH5): one generalization of the statement by rule, as a variant claim: a statement only, `open`, never a status.
      if (plateauMode === "reformulate" && !controller.signal.aborted) {
        try {
          const store = new MemoryStore({ journal, blobs, actor: "orchestrator" });
          const asked = (resume?.events ?? []).filter((e) => e.type === "campaign.mode_changed" && e.data.mode === "reformulate").length;
          const made = store.claims({ kind: "formal" }).filter((c) => c.origin === REFORMULATE_ORIGIN && c.parentId === claimId).length;
          if (made < asked) {
            for (const statement of reformulations(store.claim(claimId)?.statement ?? entry.statement)) {
              const variant = await createVariant(store, { from: claimId, relation: "generalization", statement, origin: REFORMULATE_ORIGIN, note: "a generalization proposed by the campaign's reformulate mode" });
              if (variant.created) {
                log(`${entry.fullName}: the reformulate mode adds the variant claim ${variant.claimId}: ${statement}`);
                break;
              }
            }
          }
        } catch (error) {
          log(`${entry.fullName}: the reformulate mode added no variant: ${messageOf(error)}`);
        }
      }

      // The first cases of the statement (`RunConfig.firstCases`). The compute tool is the run's `autoTool` (or a compute tool it was given by name), whether or not the
      // router files this statement: the router does not read big operators, and a sum is the shape the table is for. Computed once, on first use.
      const computeTool = pinnedAuto ?? pinned.tools.find((t) => COMPUTE_TOOLS.includes(t.capability));
      let casesDone: { value: Awaited<ReturnType<typeof computeFirstCases>> } | undefined;
      const casesOnce = async (): Promise<Awaited<ReturnType<typeof computeFirstCases>>> => {
        casesDone ??= {
          value:
            config.firstCases === true && computeTool !== undefined
              ? await computeFirstCases(entry.statement, {
                  registry,
                  capability: computeTool.capability,
                  implementation: computeTool.implementation,
                  // Numbers go to the OEIS only when the run is not private and the person did not refuse third parties (the intake's answer, when there is one).
                  oeis: registry.offers("oeis.search") && config.private !== true && (config.intake === undefined || config.intake.consent?.allowed === true),
                  signal: controller.signal,
                })
              : undefined,
        };
        return casesDone.value;
      };

      // The informal proof first (PA13, NL2, AL1, AL2): once per problem, before the lines and the provers. A problem whose node exists does not run it again; a loop
      // that was cut mid-way (no node), or that the budget gate ended (a few times at most, `hasInformalProof`), is run again from its start. The result is a hint
      // of the claim: no status changes.
      if (config.informalFirst !== undefined && !adopted && !hasInformalProof(journal.projection, claimId, entry.id)) {
        const settings = informalSettings(config.informalFirst);
        try {
          const gatedBefore = journal.projection.nodes(INFORMAL_PROOF_KIND, claimId).some((node) => (node.data as { problemId?: unknown }).problemId === entry.id);
          if (gatedBefore) log(`${entry.fullName}: the budget gate ended the informal proof's last loop before an acceptance: it is run again`);
          else if (resume !== undefined) log(`${entry.fullName}: the informal proof has no record in the journal: its loop is run again from its start`);
          const planner = roleBook?.has("planner") === true ? roleBook.use("planner") : undefined;
          const verifier = roleBook?.has("verifier") === true ? roleBook.use("verifier") : undefined;
          const informalCases = await casesOnce();
          const prose = o.prose !== undefined && String(o.prose).trim() !== "" ? String(o.prose) : docstringOf(problem.sketch);
          const person = sketchOfNodes(journal.projection.nodes(HINT_KIND, claimId));
          // The loop is a child of the problem (`runChild`): it is carved a ledger from the problem's, journaled start and end, and a resume
          // that finds it done does not start it. The node below is its output; a loop cut by the end of the problem has none and is `stopped`.
          await runChild(
            {
              kind: "informal",
              goal: { claimId },
              parent: { problemId: entry.id },
              ledger: {},
              tools: registry.offers(LEAN_SEARCH) ? [LEAN_SEARCH] : [],
              output: INFORMAL_PROOF_KIND,
              resumeKey: `informal:${entry.id}:${claimId}`,
            },
            { journal, ledger },
            async (child) => {
              const llm = lineLlm({
                line: INFORMAL_LINE as LineId,
                journal,
                blobs,
                models: o.models,
                model: config.model,
                resolveModel: (name) => (name === config.model ? Promise.resolve(model) : resolveModel(o.models, name)),
                thinkingLevel: config.thinkingLevel,
                ledger: child.ledger,
                problemId: entry.id,
                signal: controller.signal,
                ...(turn !== undefined ? { turn } : {}),
                prices,
                // The generator and the reviser are the planner's role; the verifier, and the counterexample program that checks a disproof (IS2), the verifier's.
                roleFor: (site) => {
                  const use = site === SITE_INFORMAL_VERIFY || site === SITE_INFORMAL_COUNTEREXAMPLE ? verifier : planner;
                  return use === undefined ? undefined : { use };
                },
              });
              // The host's compute tool, for a disproof's counterexample (IS2); undefined when the host offers none.
              const counterexampleTool = registryCompute(registry, { actor: "harness:informal", scope: `informal-counterexample:${entry.id}`, prefer: "compute.python" });
              const outcome = await runInformalLoop({
                settings,
                llm,
                statement: entry.statement,
                ...(prose !== undefined ? { doc: prose } : {}),
                ...(informalCases !== undefined ? { firstCases: informalCases.section } : {}),
                ...(person !== undefined ? { sketch: person } : {}),
                ...(gate !== undefined ? { ask: async (estimateUsd: number) => { const a = await gate.ask({ site: "task", estimateUsd }); return { action: a.action, reason: a.reason }; } } : {}),
                estimateUsd: capUsd * INFORMAL_CALL_SHARE,
                signal: controller.signal,
                interrupted: (error) => turn?.ended !== undefined && isTurnEnded(error),
                log: (text) => log(`${entry.fullName}: ${text}`),
                // IS2: the model checks itself (`self_check`, journaled once), and a disproof's counterexample is computed on the host's compute tool, as the lines use it.
                impasse: (report) => reportImpasse(journal, { problemId: entry.id, claimId, ...report }, { human: config.consortium !== undefined, log: (text) => log(`${entry.fullName}: ${text}`) }).action,
                ...(counterexampleTool !== undefined ? { compute: counterexampleTool } : {}),
              });
              if (outcome.stop === "stopped") {
                log(`${entry.fullName}: the informal proof was cut by the end of the problem and is not recorded`);
              } else {
                // The facts of an accepted proof are looked up with lean.search when the host offers it: at most five queries, no model call, tool runs in the journal.
                const hits =
                  outcome.accepted && outcome.facts.length > 0 && registry.offers(LEAN_SEARCH)
                    ? await lookupFacts(outcome.facts, async (query) => {
                        const found = await new RegistryLeanSearch(registry).search(
                          { query, kind: "name", limit: HITS_PER_FACT, ...(config.private === true ? { private: true } : {}) },
                          { actor: "harness:informal", signal: controller.signal },
                        );
                        return found?.hits.map((hit) => hit.name);
                      })
                    : [];
                recordInformalProof(journal, blobs, {
                  claimId,
                  problemId: entry.id,
                  outcome,
                  models: { planner: planner?.model ?? config.model, verifier: verifier?.model ?? planner?.model ?? config.model },
                  hits,
                });
                log(
                  `${entry.fullName}: the informal proof is ${outcome.accepted ? `accepted after ${outcome.passes} verifier pass(es)` : `not accepted (${outcome.stop}${outcome.detail !== undefined ? `: ${outcome.detail}` : ""})`}` +
                    `, ${outcome.rounds} generate-or-revise call(s); a hint, not checked by Lean`,
                );
              }
              return outcome;
            },
            { statusOf: (outcome) => (outcome.stop === "stopped" ? { status: "stopped", reason: "the problem ended" } : { status: "done" }) },
          );
        } catch (error) {
          if (turn?.ended !== undefined && isTurnEnded(error)) return undefined;
          if (!controller.signal.aborted) log(`${entry.fullName}: the informal proof failed and was left out: ${messageOf(error)}`);
        }
      }

      // A false target (IS1 on IS0, documentation/informal.md, "A disproof"): an accepted informal disproof whose twin (M2's, made once, recorded as M2
      // records it) Lean linked is a `false_target` impasse, and the policy's `redirect` turns the problem's work to the negation: M12's root reads the
      // impasse, and the outer provers work on the negation of the claim's file (below). A problem without one is left as it was; a resumed run reads the
      // impasse back and does not report it again. A failure is logged and leaves the work on the claim.
      let redirect = false;
      if (config.informalFirst !== undefined && !adopted && memory !== undefined && benches !== undefined) {
        const lineBenches = benches;
        try {
          const found = await detectFalseTarget({
            memory,
            validate: (request) => lineBenches.validate(request, { actor: "orchestrator", signal: controller.signal, problem: { problemId: entry.id, claimId, workbench } }),
            header: problem.sketch.prefix,
            claimId,
            problemId: entry.id,
            log: (text) => log(`${entry.fullName}: ${text}`),
          });
          if (found !== undefined) redirect = reportImpasse(journal, found, { human: config.consortium !== undefined, log: (text) => log(`${entry.fullName}: ${text}`) }).action === "redirect";
        } catch (error) {
          if (turn?.ended !== undefined && isTurnEnded(error)) return undefined;
          if (!controller.signal.aborted) log(`${entry.fullName}: the negation of the claim could not be made after the informal disproof: ${messageOf(error)}`);
        }
      }

      // The formal-cost triage (`RunConfig.triage`, PA14): once per problem, from the journal; a problem that has the node (a resumed one) keeps it.
      if (config.triage === true && !adopted && journal.projection.nodes(TRIAGE_KIND, claimId).length === 0) {
        const cases = config.firstCases === true ? casesDone?.value : undefined;
        const result = triageProblem({
          ...triageInputOfProjection(journal.projection, claimId, (hash) => blobs.get(hash)),
          searched: registry.offers(LEAN_SEARCH),
          ...(cases !== undefined ? { firstCases: { rows: cases.table.rows.length, differs: cases.table.rows.some((r) => new Set(r.values.filter((v) => v !== null)).size > 1) } } : {}),
          statementChars: entry.statement.length,
          budgetUsd: capUsd,
          ...(config.longProof !== undefined ? { longUsd: config.longProof.triageUsd ?? DEFAULT_LONG_TRIAGE_USD } : {}),
        });
        recordTriage(journal, { claimId, problemId: entry.id, result });
        log(`${entry.fullName}: the formal-cost triage says ${result.class} (${result.reasons.join("; ")})`);
      }

      // With lines: the problem's lines, their `beforeProvers`, and `afterProblem` before the end.
      let lines: ProblemLines | undefined;
      let lineFailure: string | undefined;
      let end: (outcome: ProblemOutcome, reason?: string, proof?: string) => ProblemResult | undefined | Promise<ProblemResult | undefined> = finish;
      // The bench the outer provers work on after a redirect: the negation of the problem's file. A refutation found there is the problem's candidate.
      let redirected: Workbench | undefined;
      if (runLines !== undefined && memory !== undefined) {
        memory.setReference(claimId, { source: problem.source, theorem: entry.fullName });
        if (redirect && benches !== undefined) {
          try {
            redirected = await benches.redirectBench({ problemId: entry.id, claimId }, controller.signal);
            redirected.onCandidate(() => controller.abort(ABORT_SOLVED));
            log(`${entry.fullName}: the provers work on the negation of the claim, which the informal disproof turned the work to`);
          } catch (error) {
            // The provers do not go back to a statement the run found false: they stop, and M12 works the negation on its own file.
            if (!controller.signal.aborted) log(`${entry.fullName}: the negation of the claim's file does not check (${messageOf(error)}): no prover works on the claim, M12 works its negation`);
          }
        }
        const problemLines = runLines.problem({
          problemId: entry.id,
          claimId,
          target: { theorem: entry.fullName, statement: entry.statement, source: problem.source, sketch: problem.sketch },
          domain,
          ledger,
          signal: controller.signal,
          workbench,
          ...(gate !== undefined ? { gate } : {}),
        });
        lines = problemLines;
        live.lines = problemLines;
        end = (outcome, reason, proof) => settle(problemLines, workbench, outcome, reason, proof);
        try {
          if (resume === undefined) {
            await problemLines.beforeProvers();
          } else {
            // What the lines submitted for other claims, and the interruption left uncertified, is taken up
            // again before the lines look at the graph, so that they see the claims as the journal has them. (Under the run's own
            // signal: a candidate the problem adopted has aborted the problem's, and the claims it needs are still to be taken up.)
            if (again !== undefined && benches !== undefined) await benches.recover({ problemId: entry.id, claimId, workbench }, o.signal ?? new AbortController().signal);
            const endedProvers = proverTasks.filter((task) => isFinalTaskStatus(tasks.get(task.taskId)?.status ?? "ready")).map((task) => task.name);
            // A line that rebuilds its state does it now; the others get `beforeProvers` unless the provers had started.
            await problemLines.resumeProblem(resumedProblemOf(journal, { problemId: entry.id, begun, endedProvers }));
          }
        } catch (error) {
          // A line that wanted a model call after the turn ended has not failed: the problem waits for the next turn.
          if (!(turn?.ended !== undefined && isTurnEnded(error))) lineFailure = messageOf(error);
        }
      }
      // The provers that have work: all of them in a fresh problem, the ones that are `ready` in a problem
      // that was begun, each with what it carried. The journal has to give that back before any prover starts.
      let working = again === undefined ? proverTasks : proverTasks.filter((task) => tasks.get(task.taskId)?.status === "ready");
      const carried = new Map<string, ProverResume>();
      // The slice of the run's budget in rounds this problem is working (CA8): a child of the problem's ledger, which pauses the provers when spent.
      let sliceLedger: Ledger | undefined;
      let resumeFailure: string | undefined;
      if (again !== undefined && !adopted) {
        try {
          for (const task of working) {
            const resumed = proverResumeOf(journal, blobs, task.taskId);
            if (resumed !== undefined) carried.set(task.taskId, resumed);
          }
        } catch (error) {
          resumeFailure = `the problem could not be taken up again: ${messageOf(error)}`;
        }
      }
      // A problem the lines settled, or that ended while they worked, gets no prover; nor does one whose
      // candidate was found before the interruption, or whose provers cannot be taken up again.
      // A problem redirected to the negation of its claim whose negated file could not be made gets no prover either: none goes back to the claim.
      const idle =
        adopted ||
        resumeFailure !== undefined ||
        (redirect && redirected === undefined) ||
        (lines !== undefined && (lineFailure !== undefined || workbench.candidate !== undefined || redirected?.candidate !== undefined || controller.signal.aborted));
      // The compute tool a problem gets only when the router files its statement (`RunConfig.autoTool`).
      const autoToolFiled = pinnedAuto !== undefined ? fileStatement(entry.statement) : undefined;
      if (autoToolFiled !== undefined && pinnedAuto !== undefined) log(`${entry.fullName}: the statement is filed as ${autoToolFiled}: the provers get ${pinnedAuto.capability}`);
      // The first cases of the statement, once per problem before the provers start (`RunConfig.firstCases`). They are computed when asked for (above, for the informal
      // proof, which comes before the lines; here otherwise), and once.
      const firstCases = idle ? undefined : await casesOnce();
      // The heuristic cards (`RunConfig.cards`), once per problem, for the first prover's first session; no model call.
      const shownCards = idle || config.cards === undefined ? undefined : solveCards(registry, entry.statement, domain, config.cards);
      if (shownCards !== undefined) log(`${entry.fullName}: the first briefing carries the card ${shownCards.cards.map((c) => c.id).join(", ")}`);
      if (firstCases !== undefined) log(`${entry.fullName}: the first cases are computed (${firstCases.table.rows.length} rows${firstCases.hits.length > 0 ? `, ${firstCases.hits.length} OEIS match(es)` : ""})`);
      // IS7: the same unknown identifier in three sessions, with no verified `lean.search` hit, is a `missing_library` impasse. The watch is this
      // problem's; a hit from the run's search keeps a name out, and a search that could not answer counts as no hit.
      const missingLibrary = new MissingLibraryWatch({ hit: (name) => leanSearch?.hit(name) });
      /**
       * Starts one prover. `begin` starts its task (a prover the probe paused has its task running already); `resumed` is what a
       * prover that was started before carries; `probe` makes it a probe: `sessions` sessions under a ledger of its own, then it pauses.
       */
      const startProver = (task: ProverTask, how: { begin: boolean; resumed: ProverResume | undefined; probe?: { sessions: number; ledger: Ledger }; cap?: Ledger }): Promise<ProverResult> => {
        let ended = false;
        const end = (done: Parameters<typeof endProverTask>[2]) => {
          if (ended) return;
          ended = true;
          endProverTask(tasks, task, done);
        };
        const resumed = how.resumed;
        if (how.begin) tasks.start(task.taskId, resumed === undefined ? `prover ${task.name} starts` : `prover ${task.name} resumes after the interruption, at session ${resumed.session + 1}`);
        // The decisions a process that ended left out for the prover's last finished attempt, before its next session reads them.
        if (how.begin && resumed !== undefined) router.resumeTask(task.taskId, claimId);
        return runProver({
          name: task.name,
          taskId: task.taskId,
          blobs,
          workbench,
          ...(redirected !== undefined ? { redirect: redirected } : {}),
          journal,
          models: o.models,
          model: proverModel,
          modelName: proverRoleModel ?? config.model,
          thinkingLevel: config.roles?.prover?.settings?.thinking ?? config.thinkingLevel,
          ...(roleBook !== undefined ? { roles: roleBook } : {}),
          sessions: sessionCap,
          limits: config.limits,
          notesChars: effectiveNotesChars(config),
          ...(config.stateCard === true ? { stateCard: true } : {}),
          ...(config.frontier?.show === true ? { frontier: { problemLedger: ledger, ...(config.frontier.weights !== undefined ? { weights: config.frontier.weights } : {}) } } : {}),
          ...(config.restarts !== undefined ? { restarts: resolveRestarts(config.restarts) } : {}),
          ...(config.horizon === "campaign" ? { usageLimit: true } : {}),
          ...(config.horizon === "campaign" && config.frontier?.show === true ? { dossier: config.campaign?.dossierTokens !== undefined ? { tokens: config.campaign.dossierTokens } : {} } : {}),
          ...(config.consolidation === true ? { consolidation: { seed: config.seed ?? runId, problemId: entry.id } } : {}),
          ...(config.cacheRetention !== undefined ? { cacheRetention: config.cacheRetention } : {}),
          ...(config.packetMode !== undefined ? { packetMode: config.packetMode } : {}),
          ...(config.checkTimeoutSec !== undefined ? { checkTimeoutSec: config.checkTimeoutSec } : {}),
          ...(config.editTool === true ? { editTool: true } : {}),
          ...(config.maskOldChecks === true ? { maskOldChecks: true } : {}),
          ...(consultConfig !== undefined ? { consult: { config: consultConfig, resolveModel: (name: string) => resolveModel(o.models, name), problemId: entry.id } } : {}),
          ...(leanSearch !== undefined ? { leanSearch } : {}),
          ...(sorryBattery !== undefined ? { sorryBattery } : {}),
          ...(firstCases !== undefined ? { firstCases: firstCases.section } : {}),
          ...(shownCards !== undefined && task === proverTasks[0] ? { cards: shownCards } : {}),
          ...(o.retry !== undefined ? { retry: o.retry } : {}),
          ...(proverTemplate !== undefined ? { systemTemplate: proverTemplate } : {}),
          prices,
          ...(offpeak !== undefined ? { waitOffPeak: () => offpeak.wait({ scope: "session", problemId: entry.id, prover: task.name }, controller.signal) } : {}),
          ledger: how.probe?.ledger ?? how.cap ?? sliceLedger ?? ledger,
          ...(sliceLedger !== undefined ? { slice: () => sliceLedger !== undefined && sliceLedger.exhausted && !ledger.exhausted } : {}),
          ...(how.probe !== undefined ? { probe: { sessions: how.probe.sessions } } : {}),
          ...(gate !== undefined ? { gate } : {}),
          signal: controller.signal,
          transcript,
          tools: autoToolFiled !== undefined && pinnedAuto !== undefined ? [...pinned.tools, pinnedAuto] : pinned.tools,
          stamp: (modelId) => stampProvenance(provenance, { modelId }),
          onAttemptEnd: ({ report, ...attempt }) => {
            void router.attemptEnded({ ...attempt, taskId: task.taskId, claimId });
            // IS7: the session's last check that Lean answered names an unknown identifier the search did not find, three sessions in a row.
            // The gap is evidence; the policy table's `stop_problem` ends the problem's spending here, and the gap is what a library builder reads.
            if (report !== undefined && missingLibraryStop === undefined) {
              const messages = report.messages.filter((message) => message.severity === "error").map((message) => message.text);
              for (const gap of missingLibrary.observe({ attemptId: attempt.attemptId, messages })) {
                const action = reportImpasse(
                  journal,
                  {
                    problemId: entry.id,
                    claimId,
                    kind: "missing_library",
                    evidence: [`unknown identifier ${gap.concept} in ${gap.count} sessions`, `no lean.search hit for ${gap.concept}`],
                  },
                  { human: config.consortium !== undefined, log: (text) => log(`${entry.fullName}: ${text}`) },
                ).action;
                // Under consortium the table's `ask` is the team's: the turn ends at an impasse breakpoint, the problem waits for the next turn, and
                // nothing is aborted. Without a person, `stop_problem` ends the problem's spending as the plan says.
                if (action === "ask") {
                  turn?.strike({
                    reason: "impasse",
                    detail: `${entry.fullName}: the same missing name ${gap.concept} in ${gap.count} sessions, with no lean.search hit; the team is asked`,
                    breakpoint: { kind: "missing_library", problemId: entry.id },
                  });
                  continue;
                }
                if (action !== "stop_problem") continue;
                let recorded = false;
                try {
                  recordGap(memory ?? new MemoryStore({ journal, blobs }), gap);
                  recorded = true;
                } catch (error) {
                  log(`${entry.fullName}: the missing name ${gap.concept} could not be recorded for the library builder: ${messageOf(error)}`);
                }
                missingLibraryStop =
                  `the same missing name ${gap.concept} in ${gap.count} sessions, with no lean.search hit: the problem stops spending on provers` +
                  (recorded ? ", and the gap is recorded for the library builder" : "");
                controller.abort(ABORT_STOPPED);
                break;
              }
            }
            breakpoints?.afterAttempt(entry.id);
          },
          // A prover that the turn interrupted has not ended: its task stays running, as a process that ended leaves it.
          onEnd: (result) => {
            if (result.stop === "turn" || result.stop === "probe" || result.stop === "slice") return;
            if (result.refusal !== undefined) {
              // Every later request would be refused the same way: no other prover, no other problem starts.
              if (providerRefusal === undefined) log(refusalLine(result.refusal));
              providerRefusal ??= result.refusal;
              stopped = "provider_refused";
              controller.abort(ABORT_STOPPED);
            }
            end({ stop: result.stop, sessions: sessionCap, budget: runLedger.exhausted ? "the run's budget" : "the problem's budget" });
          },
          ...(turn !== undefined ? { turn } : {}),
          ...(resumed !== undefined ? { resume: resumed } : {}),
          ...(lines !== undefined ? { lines } : {}),
        }).catch((error: unknown) => {
          // A harness failure stops the problem's other provers too.
          controller.abort(ABORT_STOPPED);
          end({ crash: messageOf(error) });
          throw error;
        });
      };
      const settleRun = async (run: Promise<ProverResult>): Promise<PromiseSettledResult<ProverResult>> => {
        try {
          return { status: "fulfilled", value: await run };
        } catch (reason) {
          return { status: "rejected", reason };
        }
      };
      /**
       * With the budget gate (documentation/scheduler.md, "The budget gate"): the first prover runs a probe, one session of at most a tenth of
       * the problem's budget, and the problem widens (the other provers start, the first goes on) only if the probe made Lean progress, or
       * the exploration floor lets it through. Without the gate every prover starts at once.
       */
      /** How a prover starts: from `ready` as ever, or, when a slice of the rotation paused it, from where the journal says it stopped. */
      const launch = (task: ProverTask): { begin: boolean; resumed: ProverResume | undefined } => {
        const paused = tasks.get(task.taskId)?.status === "running";
        return { begin: !paused, resumed: carried.get(task.taskId) ?? (paused ? proverResumeOf(journal, blobs, task.taskId) : undefined) };
      };
      /** Set when a slice of the rotation paused the probe's prover: the next slice takes the probe up where it stopped. */
      let probeCut = false;
      /** What a task's attempts have cost so far, in dollars. */
      const spentBy = (taskId: string): number => journal.projection.attemptsOfTask(taskId).reduce((sum, a) => sum + (a.usd ?? 0), 0);
      /** What the Lean draft is given (`lean-draft.ts`): the problem's workbench, the prover role's model and the probe's ledger. */
      const draftDeps = (probeLedger: Ledger): LeanDraftDeps => ({
        config: config.leanDraft as LeanDraftConfig, workbench, journal, blobs, models: o.models, model: proverModel, modelName: proverRoleModel ?? config.model,
        ledger: probeLedger, signal: controller.signal, prices, stamp: (modelId) => stampProvenance(provenance, { modelId }), transcript, log,
        ...(turn !== undefined ? { turn } : {}), ...(linesBattery !== undefined ? { battery: linesBattery } : {}), ...(config.checkTimeoutSec !== undefined ? { checkTimeoutSec: config.checkTimeoutSec } : {}),
      });
      const gated = async (): Promise<PromiseSettledResult<ProverResult>[]> => {
        const [first, ...rest] = working;
        if (gate === undefined || first === undefined) return Promise.all(working.map((task) => settleRun(startProver(task, launch(task)))));
        let stage = gate.stage;
        if (stage === "start" || stage === "probing") {
          const { capUsd } = gate.probe();
          const resumedFirst = carried.get(first.taskId);
          if (probeCut) {
            // A slice paused the probe's session (its task is still running): the probe goes on from where the journal says it stopped, still a probe,
            // under what is left of its cap, for one more session. Nothing left of the cap, or no session left: the gate judges.
            probeCut = false;
            const resumed = proverResumeOf(journal, blobs, first.taskId);
            const left = gate.probeTotalUsd(capUsd) - gate.probeSpentUsd(first.taskId);
            if (resumed !== undefined && resumed.session < sessionCap && left > 1e-9) {
              const result = await settleRun(startProver(first, { begin: tasks.get(first.taskId)?.status === "ready", resumed, probe: { sessions: resumed.session + 1, ledger: (sliceLedger ?? ledger).child(left) } }));
              if (result.status === "fulfilled" && result.value.stop === "slice") probeCut = true;
              if (result.status === "rejected" || result.value.stop !== "probe") return [result];
            }
          } else if (resumedFirst === undefined || resumedFirst.session < 1) {
            // A probe whose session was started before the interruption is over: the gate decides what follows from what it made.
            const probeLedger = (sliceLedger ?? ledger).child(capUsd);
            // The Lean draft (`RunConfig.leanDraft`, CL2) comes first, under the probe's ledger, for a fresh problem the triage did not call `long`; a candidate ends the problem.
            // It drafts the claim, so not after a redirect to its negation.
            if (config.leanDraft !== undefined && again === undefined && !gate.long && redirected === undefined && (await leanDraft(draftDeps(probeLedger))).solved) return [];
            const result = await settleRun(startProver(first, { begin: true, resumed: resumedFirst, probe: { sessions: 1, ledger: probeLedger } }));
            if (result.status === "fulfilled" && result.value.stop === "slice") probeCut = true;
            if (result.status === "rejected" || result.value.stop !== "probe") return [result];
          }
          // A probe its cap cut while it was still working, with no Lean progress, has told the gate nothing: one extension (`probeExtend`).
          const extension = gate.extension({ taskId: first.taskId, capUsd });
          if (extension !== undefined) {
            const resumed = proverResumeOf(journal, blobs, first.taskId);
            if (resumed !== undefined && resumed.session < sessionCap) {
              const result = await settleRun(startProver(first, { begin: tasks.get(first.taskId)?.status === "ready", resumed, probe: { sessions: resumed.session + 1, ledger: (sliceLedger ?? ledger).child(extension.capUsd) } }));
              if (result.status === "fulfilled" && result.value.stop === "slice") probeCut = true;
              if (result.status === "rejected" || result.value.stop !== "probe") return [result];
            }
          }
          const widened = await gate.widen(working.length);
          if (widened.action === "skip" && turn !== undefined) {
            // A run with a team (turns): the problem is not over. The turn ends at an impasse, as for any problem the team should look at, the
            // probe's prover stays paused and the others ready, and the next turn (after a hint, a steer or a new budget) asks the gate again.
            turn.strike({
              reason: "impasse",
              detail: `${entry.fullName}: the budget gate stopped it after its probe, which made no Lean progress`,
              breakpoint: { kind: "impasse", problemId: entry.id },
            });
            return [{ status: "fulfilled", value: { name: first.name, attempts: workbench.attemptIds.length, stop: "turn" } }];
          }
          if (widened.action === "skip") {
            // After a resumption the probe's task is `ready` again: it takes up its place before it ends.
            if (tasks.get(first.taskId)?.status === "ready") tasks.start(first.taskId, `prover ${first.name} resumes after the interruption, to end at the gate`);
            endProverTask(tasks, first, { stop: "gate", sessions: sessionCap, budget: "the problem's budget" });
            for (const task of rest) tasks.cancel(task.taskId, "the budget gate did not widen the problem past its probe");
            tasks.promote(entry.id);
            return [{ status: "fulfilled", value: { name: first.name, attempts: workbench.attemptIds.length, stop: "gate" } }];
          }
          stage = "wide";
        }
        if (stage === "stopped") {
          // The gate had stopped the problem at its probe before the interruption: nothing is left to run.
          for (const task of working) tasks.cancel(task.taskId, "the budget gate did not widen the problem past its probe");
          tasks.promote(entry.id);
          return [];
        }
        // Widened: the first prover goes on from where its probe left it, the others start. A problem the triage called `short` works under a cap of a few probes in all.
        const probed = proverResumeOf(journal, blobs, first.taskId);
        let cap: Ledger | undefined;
        if (gate.shortCap() !== undefined) {
          const total = gate.shortCap() as number;
          cap = (sliceLedger ?? ledger).child(Math.max(0, total - gate.probeSpentUsd(first.taskId) - rest.reduce((sum, t) => sum + spentBy(t.taskId), 0)));
        }
        return Promise.all([
          settleRun(startProver(first, { begin: tasks.get(first.taskId)?.status === "ready", resumed: probed, ...(cap !== undefined ? { cap } : {}) })),
          ...rest.map((task) => settleRun(startProver(task, { ...launch(task), ...(cap !== undefined ? { cap } : {}) }))),
        ]);
      };
      // Without the rotation a problem is worked until its allowance is spent. With it (CA8) the provers work one slice at a time: when the
      // slice's allowance is spent they pause, the problem waits for its next round, and this loop goes on with the same provers from where
      // the journal says they stopped. Nothing inside a slice differs from a problem worked alone.
      let settled: PromiseSettledResult<ProverResult>[];
      for (let current = grant; ; ) {
        if (current !== undefined && !idle) sliceLedger = ledger.child(Math.max(0, Math.min(current.capUsd, capUsd) - ledger.usd));
        settled = idle ? [] : await gated();
        const paused =
          rotation !== undefined && current !== undefined && !idle && workbench.candidate === undefined && !controller.signal.aborted && !ledger.exhausted && turn?.ended === undefined &&
          settled.every((s) => s.status === "fulfilled") && settled.some((s) => s.status === "fulfilled" && s.value.stop === "slice");
        if (!paused || rotation === undefined) break;
        carried.clear();
        working = proverTasks.filter((task) => !isFinalTaskStatus(tasks.get(task.taskId)?.status ?? "ready"));
        current = await rotation.next(entry.id);
        if (current === undefined) break;
      }
      const provers = settled.flatMap((s) => (s.status === "fulfilled" ? [s.value] : []));
      attempts = workbench.attemptIds.length;
      const crash = settled.find((s): s is PromiseRejectedResult => s.status === "rejected");

      // The turn ended while the problem worked: it waits for the next one, as the problem of a process that
      // ended does, and the resumption takes up whatever the journal holds (a candidate, a certification, the
      // provers' files and notes). A problem that has an end of its own, whatever the turn, ends now.
      if (turn?.ended !== undefined && crash === undefined && resumeFailure === undefined && !ledger.exhausted && !(o.signal?.aborted ?? false)) {
        // Certify before exiting (documentation/human.md, "Turns"): a candidate the problem holds is certified now, and what
        // the lines submitted for this problem with it. That is Lean and no model call: no session, no `afterProblem`, no
        // request. The claim becomes `proved` or `refuted` through the normal validation, so the account says so, and the
        // problem keeps no outcome: the next turn ends it, with its lines, from the certification the journal holds.
        try {
          if (workbench.candidate !== undefined) await workbench.certify(o.signal);
          await benches?.certifyPending({ problemId: entry.id, claimId, workbench }, o.signal);
        } catch (error) {
          // A certifier that is down or too slow leaves the candidate as it was; the next turn certifies it, as after a kill.
          log(`${entry.fullName}: the certification at the end of the turn did not finish (${messageOf(error)}); the next turn takes it up`);
        }
        return undefined;
      }

      const candidate = workbench.candidate;
      if (candidate !== undefined) {
        const proof = proofPath(entry);
        writeFileSync(join(o.dir, proof), candidate.report.checked);
        // Certified: proved. Rejected: unsolved, since the kernel refused the proof; the claim stays
        // `computed` and the validation says why. No answer (or no certifier): still a candidate.
        let outcome: ProblemOutcome = "candidate";
        let note: string | undefined;
        try {
          const certified = await workbench.certify(o.signal);
          if (certified !== undefined) {
            const answer = certifiedOutcome(certified);
            outcome = answer.outcome;
            note = answer.reason;
          }
        } catch (error) {
          note = `certification failed: ${messageOf(error)}`;
        }
        return await end(outcome, note, proof);
      }
      if (lineFailure !== undefined) return await end("error", lineFailure);
      if (resumeFailure !== undefined) return await end("error", resumeFailure);
      if (crash !== undefined) return await end("error", `the harness failed: ${messageOf(crash.reason)}`);
      if (providerRefusal !== undefined) return await end("error", `the model provider refused the request (${providerRefusal})`);
      if (o.signal?.aborted) return await end("aborted", "the run was stopped");
      if (ledger.exhausted) return await end("unsolved", runLedger.exhausted ? "the run's budget ran out" : "the problem's budget ran out");
      if (provers.length > 0 && provers.every((p) => p.stop === "errors")) return await end("error", proverErrors(journal, workbench.attemptIds));
      // A `missing_library` impasse stopped the problem's spending (IS7): the reason is the impasse's, not the abort's.
      if (missingLibraryStop !== undefined) return await end("unsolved", missingLibraryStop);
      // The provers that ended before the interruption ended for the reasons their tasks give.
      const before = endedBefore.length === 0 ? "" : `before the interruption, ${endedBefore.map((row) => row.reason ?? row.status).join("; ")}`;
      if (provers.length === 0 && again !== undefined) return await end("unsolved", before === "" ? "no prover was left to run" : before);
      if (lines !== undefined && provers.length === 0) return await end("unsolved", "the lines ended the problem before the provers");
      return await end("unsolved", before === "" ? stopSummary(provers) : `${stopSummary(provers)}; ${before}`);
    } finally {
      o.signal?.removeEventListener("abort", stop);
    }
  };

  // The problems to work on, in order. After an interruption: first the ones the process before had begun
  // and not ended, which have to be taken up whatever is left of the run's budget (they end quickly if
  // none is), then the ones it had not begun. A problem with an outcome is not worked on again.
  const queue: QueuedProblem[] = [];
  if (resume === undefined) {
    for (const [k, entry] of o.problems.entries()) queue.push({ entry, k });
  } else {
    const begun = new Map(interruptedProblems(journal).map((problem) => [problem.problemId, problem]));
    const registered = new Set(journal.projection.problems().map((problem) => problem.problem_id));
    const untouched: QueuedProblem[] = [];
    for (const [k, entry] of o.problems.entries()) {
      const again = begun.get(entry.id);
      if (again !== undefined) queue.push({ entry, k, again });
      else if (!registered.has(entry.id)) untouched.push({ entry, k });
    }
    queue.push(...untouched);
    // What the team asked to work on first goes first, the newest ask before the older ones; the rest keeps its order.
    const focus = steering(journal.projection).focus;
    if (focus.length > 0) {
      const rank = (q: QueuedProblem): number => {
        const claimId = journal.projection.problem(q.entry.id)?.claim_id;
        if (claimId === undefined) return focus.length;
        const at = focus.findIndex((id) => claimAndParts(journal.projection, id).includes(claimId));
        return at < 0 ? focus.length : at;
      };
      queue.sort((a, b) => rank(a) - rank(b));
      log(`the team asked to work first on ${focus.join(", ")}`);
    }
  }
  // An environment with extra packages: the server has to be able to import them before any problem is worked on.
  if (envProbe !== undefined && leanEnv !== undefined && stopReason() === undefined) {
    const missing = await probeEnvironment(registry, envProbe, o.signal);
    if (missing !== undefined) {
      stopped = "lean_environment";
      log(`the Lean server cannot import the libraries of environment ${leanEnv.name} (${envImports.join(", ")}): ${missing}. Start it on ${leanEnv.dir ?? "the environment's project"} (LEAN_SERVER_PROJECT_DIR) and run again.`);
    }
  }
  let crashed: { error: unknown } | undefined;
  let turnSummary: TurnSummary | undefined;
  let consolidationSection: string | undefined;
  try {
    if (rounds !== undefined) {
      rounds.begin();
      await Promise.all(queue.map((q) => runProblem(q)));
    } else {
      await pool(
        queue,
        config.concurrency,
        runProblem,
        (next) => turn?.ended !== undefined || (next.again !== undefined ? stopped !== undefined || o.signal?.aborted === true : stopReason() !== undefined),
      );
    }
  } catch (error) {
    crashed = { error };
    stopped ??= "errors";
  } finally {
    // The turn is over and problems wait: the run is paused, not finished. `harness resume` goes on.
    const waiting = turn === undefined ? [] : waitingProblems(journal, o.problems);
    const paused = turn !== undefined && turn.ended !== undefined && stopReason() === undefined && crashed === undefined && waiting.length > 0;
    stopped = paused ? undefined : (stopReason() ?? (results.length < o.problems.length ? "aborted" : undefined));
    if (turn !== undefined) {
      const end = turn.ended;
      const reason = paused && end !== undefined ? end.reason : (stopped ?? "finished");
      const detail = paused && end !== undefined ? end.detail : stopped !== undefined ? `the run stopped: ${stopped}` : "every problem has an outcome";
      let narrative: { hash?: string; rejected?: string } | undefined;
      if (config.consortium !== undefined && (config.consortium.narrative || o.turns?.narrative === true)) {
        narrative = await turnNarrative({
          journal,
          turn: turn.number,
          ending: { reason, detail, waiting, ...(paused && end?.breakpoint !== undefined ? { breakpoint: end.breakpoint } : {}) },
          keep: (text) => blobs.put(text),
          log,
          call: narrativeCall({ journal, blobs, models: o.models, model, name: config.model, thinkingLevel: config.thinkingLevel, ledger: runLedger.child(NARRATIVE_USD), signal: o.signal, prices }),
        }).catch((error: unknown) => ({ rejected: messageOf(error) }));
      }
      if (config.horizon === "campaign" && config.campaign?.reflect === true && config.frontier?.show === true && turn.ended !== undefined) {
        const row = journal.projection.problems()[0];
        if (row !== undefined) {
          // One cap for the run (LH4): what the journal already shows the reflection spent counts against it, so a later turn, or a resume, cannot spend it again.
          const reflectLedger = (): Ledger => {
            const ledger = runLedger.child(REFLECT_USD);
            const spent = journal.projection.spendBySite().find((s) => s.site === SITE_CAMPAIGN_REFLECT);
            if (spent !== undefined) ledger.seed(spent);
            return ledger;
          };
          await reflectOnce({
            journal,
            store: new MemoryStore({ journal, blobs, actor: "orchestrator" }),
            runId,
            turn: turn.number,
            claimId: row.claim_id,
            statement: row.target,
            frontier: config.frontier.weights !== undefined ? { weights: config.frontier.weights } : {},
            call: narrativeCall({ journal, blobs, models: o.models, model, name: config.model, thinkingLevel: config.thinkingLevel, ledger: reflectLedger(), signal: o.signal, prices, site: SITE_CAMPAIGN_REFLECT, problemId: row.problem_id }),
            log,
          });
        }
      }
      closeTurn(journal, turn, {
        reason,
        detail,
        ...(paused && end?.breakpoint !== undefined ? { breakpoint: end.breakpoint } : {}),
        waiting,
        ...(narrative !== undefined ? { narrative } : {}),
      });
      if (config.consortium?.consolidation === true) {
        try {
          const store = new MemoryStore({ journal, blobs, actor: "orchestrator" });
          const part = modelFreePart(store, chainProblems([...(journal.chain?.segments ?? []).flatMap((s) => s.events), ...readEvents(journal.log.path)]));
          consolidationSection = renderModelFreeSection(part);
        } catch (error) {
          log(`the consolidation section of the turn's report could not be computed: ${messageOf(error)}`);
        }
      }
      turnSummary = { number: turn.number, reason, detail, paused, account: `turns/${turn.number}/report.md` };
    }
    if (!paused) {
      const summary = journal.projection.runSummary();
      journal.emit(
        "run.finished",
        {
          runId,
          attempted: results.filter((r) => r.attempts > 0).length,
          solved: summary.solved,
          refuted: summary.refuted,
          candidates: summary.candidates,
          usd: runLedger.usd,
          ...(stopped !== undefined ? { stopped } : {}),
        },
        "orchestrator",
      );
    }
    await registry.close();
    stopResultKeeping();
    journal.close();
    // Whatever ended the run, a crash too, leaves the account of where it stands (PB8). A process that is killed leaves it to `harness report`.
    try {
      writeResult(o.dir);
    } catch (error) {
      log(`RESULT.md could not be written: ${messageOf(error)}`);
    }
  }
  if (crashed !== undefined) throw crashed.error;
  // The account is built from the journal alone, once it is closed (documentation/human.md).
  if (turnSummary !== undefined) {
    try {
      writeAccount(o.dir, turnSummary.number, consolidationSection !== undefined ? { consolidation: consolidationSection } : {});
    } catch (error) {
      log(`the account of turn ${turnSummary.number} could not be written: ${messageOf(error)}`);
    }
  }
  const report = writeReport(o.dir);
  return { runId, dir: o.dir, problems: results, usd: runLedger.usd, ...(stopped !== undefined ? { stopped } : {}), ...(providerRefusal !== undefined ? { providerRefusal } : {}), report, ...(turnSummary !== undefined ? { turn: turnSummary } : {}) };
}

/**
 * A run that starts on earlier journals opens an epoch when its model family, its prompts' major version
 * or its Mathlib revision differs from the run before (documentation/memory.md, "Provenance and
 * epochs"), and says what it took from them.
 */
function openEpochOf(journal: Journal, memory: MemoryStore, chain: MemoryChain, now: ProvenanceContext, log: (line: string) => void): void {
  const last = chain.segments.at(-1)?.run;
  const epoch = memory.withActor("orchestrator").openEpochIfChanged({
    modelId: last?.model ?? now.modelId,
    promptVersion: last?.promptVersion ?? now.promptVersion,
    mathlibRev: last?.mathlibRev ?? now.mathlibRev,
    harnessVersion: now.harnessVersion,
    budgetClass: now.budgetClass,
  });
  const m = journal.projection.memorySummary();
  const carried = Object.entries(m.carried).map(([status, n]) => `${n} ${status}`).join(", ");
  const same = chain.segments.every((segment) => segment.carried);
  log(
    `memory from run ${chain.from.runId} (${chain.segments.length} journal(s)): ${m.claims} claim(s), ${m.attempts} attempt(s), ${m.lessons} lesson(s), ${m.nodes} node(s), ` +
      `${m.edges} edge(s); ${same ? `the same Lean environment: verified statuses carry${carried !== "" ? ` (${carried})` : ""}` : `another Lean environment: ${m.reset} earlier status(es) and ${m.edgesReset} edge status(es) count for nothing until a stored proof passes validate again`}` +
      `${epoch !== undefined ? `; epoch ${epoch.epoch} opened: ${epoch.reason}` : ""}`,
  );
}

/**
 * Checks that Lean can import the libraries of the run's environment, with one `lean.check` of a file
 * that is only the imports (a tool run of the journal). Returns what Lean said when it cannot; undefined
 * when it can, and when the check could not be made (no answer or too slow: the problems report that).
 */
async function probeEnvironment(registry: Registry, code: string, signal: AbortSignal | undefined): Promise<string | undefined> {
  const checker = new RegistryLeanChecker(registry, { actor: "orchestrator" });
  const [result] = await checker.check([{ id: "lean-env-probe", code }], { timeoutSec: 900, ...(signal !== undefined ? { signal } : {}) });
  if (result === undefined || result.status === "valid" || result.status === "server_error" || result.status === "timeout") return undefined;
  const said = result.messages.find((m) => m.severity === "error")?.text ?? result.error ?? result.status;
  return said.split("\n")[0] ?? said;
}

/** Runs `run` on the items, `concurrency` at a time, in order, until `stop` says so of the next one. */
async function pool<T>(items: readonly T[], concurrency: number, run: (item: T) => Promise<void>, stop: (next: T) => boolean): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length && !stop(items[next] as T)) {
      const index = next++;
      await run(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
}

/** How a problem ends whose candidate the certifier answered for. */
function certifiedOutcome(certified: Certification): { outcome: ProblemOutcome; reason?: string } {
  if (certified.result.verdict !== "certified") {
    return { outcome: "unsolved", reason: `certification rejected the candidate: ${certified.result.reasons.join("; ")}` };
  }
  // A claim that is not `proved` after its proof was certified was settled the other way, or withdrawn.
  return certified.status === "proved"
    ? { outcome: "proved" }
    : { outcome: "error", reason: conflictNote("the candidate", certified.status) };
}

/**
 * How a problem ends after its lines' `afterProblem` and the certification of what they submitted.
 * Only the problem's own results count for its outcome (documentation/m0-loop.md, "Certification"):
 * a certified proof or refutation of its claim that its lines submitted makes an `unsolved` or
 * `candidate` problem `proved` or `refuted`; a claim that another problem settled does not, whether
 * the other problem shares the claim or not. A certified proof or refutation that contradicts the
 * problem's own claim makes it an `error`, whichever way the contradiction goes; one about another
 * claim is noted in the reason and changes nothing else. A failure of a line in `afterProblem` ends
 * the problem as an error, unless a proof or a refutation was found (or a candidate).
 */
function endOf(
  planned: { outcome: ProblemOutcome; reason?: string },
  claimId: string,
  pending: PendingResult | undefined,
  failure: string | undefined,
): { outcome: ProblemOutcome; reason?: string } {
  const conflicts = pending?.conflicts ?? [];
  let outcome = planned.outcome;
  // The reason of an outcome that was not an error says why the problem was not solved, not why it failed.
  let reason = planned.reason;
  if (conflicts.some((c) => c.claimId === claimId)) {
    if (outcome !== "error") reason = undefined;
    outcome = "error";
  } else if (pending?.settled !== undefined && (outcome === "unsolved" || outcome === "candidate")) {
    outcome = pending.settled;
  }
  const notes = conflicts.map((c) => c.message);
  if (failure !== undefined && outcome !== "proved" && outcome !== "refuted" && outcome !== "candidate") {
    return { outcome: "error", reason: [...notes, failure].join("; ") };
  }
  if (reason !== undefined) notes.unshift(reason);
  if (failure !== undefined) notes.push(failure);
  return notes.length > 0 ? { outcome, reason: notes.join("; ") } : { outcome };
}

function stopSummary(provers: readonly ProverResult[]): string {
  const counts = new Map<string, number>();
  for (const p of provers) counts.set(p.stop, (counts.get(p.stop) ?? 0) + 1);
  return `provers stopped: ${[...counts].map(([stop, n]) => `${n} ${stop}`).join(", ")}`;
}

function proverErrors(journal: Journal, attemptIds: readonly string[]): string {
  const errors = attemptIds.flatMap((id) => {
    const error = journal.projection.attempt(id)?.error;
    return error === undefined || error === null ? [] : [error];
  });
  return `every prover failed: ${[...new Set(errors)].slice(0, 3).join("; ")}`;
}

/** The optional tactics the host's profile promises line M10 (its option `packages`), for the battery on a session's `sorry`: the hammer is there when it names it. */
function m10Packages(config: RunConfig): string[] {
  const packages = (config.lineOptions?.M10 as { packages?: unknown } | undefined)?.packages;
  return typeof packages === "string" ? packages.split(",").map((p) => p.trim()).filter((p) => p !== "") : [];
}
