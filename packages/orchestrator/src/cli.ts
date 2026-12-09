#!/usr/bin/env node
import "./env-file.ts";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { CacheRetention } from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import { type BenchIndex, describeCheckout, gradedIndex, isGraded, readGraded, type ProblemEntry, readIndex, sample, sequenceProblems, sequencesOf, TAG_KINDS, taggedWith, type TagKind } from "@seshat/bench";
import { BlobStore, type DecisionBackend, type Json, newId, readEvents } from "@seshat/core";
import { checkDecideSettings, type DecideSettings } from "@seshat/decide";
import { type GateSettings, gateSettings } from "@seshat/scheduler";
import { MemoryStore } from "@seshat/memory";
import { ablationLines, isAblationName, type JsonObject, LINE_ORDER } from "@seshat/lines";
import { CapabilityError, CatalogError, hostProfilePath, loadHostProfile, messageOf, runContract, type Registry } from "@seshat/registry";
import { CLI_OPTIONS } from "./cli-options.ts";
import { renderParametersList, renderParametersPage } from "./parameters.ts";
import { renderHealth } from "./health.ts";
import { checkConsult, type ConsultConfig } from "./consult.ts";
import { checkRoles, ROLES, type RolesConfig } from "./roles.ts";
import { openForAnswers } from "./team.ts";
import { hostLeanEnv, hostName, leanEnvDirectory, openRegistry, REPO_ROOT } from "./implementations.ts";
import { leanEnvCommand } from "./lean-env-command.ts";
import { auditCommand } from "./audit.ts";
import { heuristicsCommand } from "./heuristics-command.ts";
import { lessonsCommand } from "./lessons-command.ts";
import { consolidateCommand } from "./consolidate-command.ts";
import { frontierCommand } from "./frontier-command.ts";
import { addCommand, packsCommand, removeCommand } from "./packs-command.ts";
import { libraryExportCommand } from "./library-command.ts";
import { measureRun } from "./measures.ts";
import { DEFAULT_LIBRARY_REGISTRY, libraryDefinitionsCommand, libraryDeprecateCommand, libraryReviewCommand, registryExists } from "./library-registry.ts";
import { expandEnv, libraryBuildCommand, libraryGapsCommand, LibraryBuilderConfigError } from "./library-build-command.ts";
import type { ExternalAgentConfig } from "./external-agent.ts";
import { buildReport, renderRunReport } from "./report.ts";
import { commandHelp, shortHelp } from "./help.ts";
import { certificatesCommand } from "./certificate-pass.ts";
import { watchProgress } from "./progress.ts";
import { resumeCommand, writeResult } from "./result.ts";
import { writeView } from "./view.ts";
import { doctorCommand, type SolveFlags, solveCommand } from "./solve-command.ts";
import { litProbeCommand } from "./lit-command.ts";
import { refusalLine } from "./provider-errors.ts";
import { ablateCommand, ablateHost, chunksCommand, readIdList, SPLIT_BY, type SplitBy } from "./ablate-command.ts";
import { DEFAULT_PROBE_SIZE, frozenProbeSet, linesOfRun, probeDirOf, probeDue, type ProbeResult, renderProbe, runIndexOf, runProbe } from "./probe.ts";
import { gitDates, optimizePromptsCommand, readDates } from "./optimize-command.ts";
import { hintCommand, signCommand, steerCommand } from "./team-command.ts";
import { runCampaign } from "./campaign.ts";
import { watchCampaign } from "./campaign-watch.ts";
import { HORIZONS, HUMAN_MODES, type Horizon, type HumanMode } from "./run-shape.ts";
import { ablationRefusal, type ConsortiumConfig, DEFAULT_IMPASSE, type TurnLimit } from "./turns.ts";
import { PACKET_MODES, type PacketMode } from "./session.ts";
import { describeSettings, mergeSettings, readSettingsFile } from "./settings-file.ts";
import { CACHE_RETENTIONS, DEFAULT_CONFIG, resolveSteps, resumeBench, runBench, type RunConfig, type RunOptions, type RunResult, RunSetupError } from "./run.ts";

const usage = `usage:
  harness capabilities [--host HOST]
  harness describe CAPABILITY
  harness health [CAPABILITY] [--host HOST]
  harness lit probe [--host NAME] [--query "words"] [--limit N] [--out DIR] [--no-cache]   (what each literature site answers, and what the parser makes of it)
  harness contract CAPABILITY [--host HOST] [--implementation ID] [--case NAME]... [--out FILE]
  harness certificates FILE [--host HOST] [--problem ID]... [--out FILE]   (line M10's certificate stage alone on a small bench such as bench/cx4-certificates.json: no model, no claim, $0; documentation/classical.md)
  harness models [PROVIDER]
  harness lean-env (resolve NAME [--find] | build NAME | show [NAME]) [--env-dir DIR]
  harness run --checkout DIR --model PROVIDER/ID (--sample N [--seed S] | --problem ID... | --all | --sequence ID | --tag analogy|induction)
              [--bench FILE [--grade A|B|C] [--allow-unchecked]] [--host HOST] [--provers N] [--sessions N] [--steps N] [--context-tokens N]
              [--notes-chars N] [--thinking LEVEL] [--cache-retention none|short|long] [--packet-mode prefix_tail|append_only|recompiled] [--budget-usd X] [--run-budget-usd X] [--concurrency N]
              [--tool CAPABILITY]... [--lean-search] [--consult PROVIDER/ID [--consult-calls N] [--consult-tokens N]] [--role ROLE=PROVIDER/ID]... [--role-setting ROLE.KEY=VALUE]... [--consolidation] [--lines ID,...]... [--ablation NAME] [--line-option ID.KEY=VALUE]...
              [--horizon episode|campaign] [--human none|consortium|digest] [--turn-tokens N] [--turn-usd X] [--turn-minutes N] [--turn-narrative] [--turn-consolidation]
              [--impasse-posterior X] [--impasse-attempts N] [--offpeak [--offpeak-max-wait MINUTES]]
              [--decide-backend llm|jev] [--decide-site SITE=llm|jev|off]... [--decide-votes N]
              [--gate [--gate-floor X] [--gate-probe X] [--gate-margin X] [--gate-min-sessions N] [--gate-share SITE=X]...]
              [--draw-seed S] [--memory-from RUN_DIR] [--settings FILE] [--out DIR] [--quiet]
  harness ablate --checkout DIR --model PROVIDER/ID (--sample N [--seed S] | --problem ID... | --all | --sequence ID | --tag analogy|induction)
              [--configs M0,M1,... | --experiment NAME [--arms NAME,...] [--lines ID,...] [--models A,B]] [--split N [--split-by none|file|stem]] [--pilot RUN_DIR]
              [--baseline ARM] [--target RATIO] [--private (with --experiment solve-defaults: no third parties)]
              [the budget, prover, session and tool flags of run] [--draw-seed S] [--out DIR]
  harness optimize-prompts --checkout DIR --model PROVIDER/ID --cutoff DATE (--sample N [--seed S] | --problem ID... | --all) [--split dev]
              [--dates FILE] [--target prover.system] [--reflector-model PROVIDER/ID] [--iterations N] [--minibatch N] [--finalists N]
              --max-usd X [--reflect-budget-usd X] [--allow-unpriced] [--alpha X] [--min-gate-problems N] [--ledger FILE] [--reuse-gates] [the budget, prover, session and tool flags of run] [--draw-seed S] [--out DIR]
  harness probe RUN_DIR --checkout DIR --model PROVIDER/ID [--probe-size N | --probe-set FILE] [the run flags] [--out DIR]
  harness audit RUN_DIR [--reference DIR]   (audit.md next to the journal: a length table of every problem, and one dossier per problem not certified; length.json beside it; an ablation directory gets a section per arm)
  harness chunks RUN_DIR... [--chunk-k 1,3,6,10] [--budget-usd X]
  harness run --resume RUN_DIR [--checkout DIR] [--bench FILE] [--host HOST]
  harness resume RUN_DIR [--checkout DIR] [--bench FILE] [--host HOST] [--quiet] (the same as run --resume; without --checkout, the run's resume.json gives the checkout, bench and host)
                [--turn-tokens N] [--turn-usd X] [--turn-minutes N] [--turn-narrative]
  harness hint RUN_DIR --claim ID "text" [--as NAME]
  harness sign RUN_DIR EDGE_ID [--note TEXT] [--as NAME]
  harness steer RUN_DIR [--focus CLAIM] [--drop CLAIM] [--forbid STRATEGY [--claim CLAIM]]
                [--turn-tokens N] [--turn-usd X] [--turn-minutes N] [--as NAME]
  harness library export RUN_DIR [--out DIR] [--include-computed]
  harness library build SPEC_FILE [--config FILE] [--out DIR] [--adopt DIR [--approve NAME]]
  harness library gaps RUN_DIR
  harness library definitions|review|deprecate [NAME] [--registry DIR] [--as NAME] [--note TEXT | --reason TEXT]
  harness lessons pending|approve|reject RUN_DIR [ID] [--as NAME] [--note TEXT]
  harness frontier RUN_DIR [--claim ID] [--json]   (what the run has established, from its journal: no model, no Lean; documentation/frontier.md)
  harness consolidate RUN_DIR [--out DIR] [--model PROVIDER/ID --max-usd X] [--host HOST]
  harness heuristics list | stats RUN_DIR | mine RUN_DIR... [--out FILE] [--packs-dir DIR]
  harness add PATH|GIT_URL [--allow-programs] [--replace] [--level1] [--packs-dir DIR]
  harness packs [--packs-dir DIR]
  harness remove NAME [--packs-dir DIR]
  harness report RUN_DIR [--json]
  harness view RUN_DIR [--out FILE]
  harness campaign STATEMENT|FILE [--max-usd X] [--usd-per-day X] [--until ISO_TIME] [--no-off-peak] [--spiral-turns N] [--plateau-share X|auto] [--long] [--turn-usd X] [the other flags of solve]
  harness campaign --resume RUN_DIR | --watch RUN_DIR   (take up a campaign whose supervisor ended; the watchdog restarts it with a backoff)
              (a run that continues alone: turns that do not wait, the digest campaign/digest.md after each; documentation/campaign.md)
  harness solve STATEMENT|FILE [--horizon episode] [--human consortium] [--max-usd X] [--model PROVIDER/ID] [--out DIR] [--as NAME] [--yes] [--lean | --prose] [--host HOST]
              [--turn-usd X] [--lines ID,...] [--lean-search] [--consult PROVIDER/ID [--consult-calls N] [--consult-tokens N]] [--role ROLE=PROVIDER/ID]... [--role-setting ROLE.KEY=VALUE]... [--sketch FILE] [--external-agent NAME [--external-agent-config FILE]] [--consolidation] [--offpeak [--offpeak-max-wait MINUTES]] [--no-check] [--ask-stdin] [--defaults v1|v2] [--settings FILE] [--quiet]
              [--tool ID ...] [--auto-tool] [--intake] [--lit] [--private] [--intake-usd X]
              [--no-intake] [--no-auto-tool] [--no-lean-search] [--no-tool lean.lsp]
  harness doctor [--host HOST] [--model PROVIDER/ID] [--no-write | --rewrite] [--agents]
  harness ui [--port N] [--open | --no-open] [--runs DIR]
  harness help [COMMAND | all]   (the everyday commands; one command's usage and flags; this whole text)
  harness parameters [--markdown [--out FILE]]   (every parameter: the keys of the run configuration, the flags, the host profile keys; documentation/parameters.md)

ui: starts the local interface on 127.0.0.1 only (documentation/ui.md), with a token in the address it prints; --runs DIR is where runs are listed
and written (default runs). At a terminal on a machine with a display it opens the page in your browser (--no-open keeps it closed).

HOST defaults to HARNESS_HOST, then local (config/hosts/HOST.json); solve and doctor use the isolated profile doctor wrote (sandboxed) when it exists.
--model defaults to SESHAT_MODEL when it is set (not for a resume, which keeps its run's model); without either, solve and doctor take the host profile's recommended model if you set one, else the cheapest capable priced one (ambient-credential providers skipped).
--ask-stdin (for a program such as harness ui): the signature is one line, SESHAT_SIGNATURE NONCE JSON, with NONCE from SESHAT_ASK_NONCE, and the
answer one line on standard input, "yes STATEMENT_ID" or anything else for no.
Intake (documentation/literature.md; off unless asked, except in solve with --defaults v2, which turns on the intake, --auto-tool and --lean-search; --no-intake, --no-auto-tool and --no-lean-search turn one off and only matter with v2): --intake tests the statement before any paid session (vacuity, plausible, the first cases) and, for run, searches
the literature (lit.search) for each bench problem, with one judge call under --intake-usd (default 0.05); a settled hit or a vacuous statement is a breakpoint in a run
with a person. For solve the literature needs your agreement: asked once and journaled, or --lit (which also turns --intake on) in a call that cannot ask; no answer
is no. --private sends nothing to a third party (documentation/trust.md; a pack whose manifest does not declare thirdParty is not checked): the literature is off, lean.search keeps to its local backends, the OEIS, LMFDB and FindStat capabilities are refused, a run that asks a third-party decision model is refused, and solve --tool naming one of them stops before any spend (it wins over --lit and --intake). With --lean-search, solve asks the same one question as for the literature (--lit is the yes; --yes alone is no, and lean.search then stays local). solve --tool ID gives the provers that capability (as run
does), and --auto-tool adds the host's compute tool (compute.sage) when the statement is finite, about a graph or about numbers.
solve: a problem of your own with the defaults of a student (documentation/quickstart.md): STATEMENT is Lean (a theorem, a lemma, or binders then ':' and
the proposition) or prose, or a file holding one. Prose is formalized by the cheapest model with a price, shown to you with test lemmas on its first
cases, and signed (--yes signs without asking; the signature is journaled before any spend). The allowance --max-usd (default 2) is the run's
whole budget, the formalization included; the budget gate, probe first and the classical lines M1 and M10 are on; a turn stops, with its
account, at half the allowance (--turn-usd). --defaults picks the set of defaults: v2 (the default) adds the edit tool, the masking of old
check results, bounded checks, the intake gate, the compute tool and lean.search (when the host offers them) to v1, which is what solve did before the sets. RESULT.md and view.html are written beside the journal. doctor: checks Lean, the Kimina server,
model credentials, prices, the network and the isolation of the certifier, says what is missing and what to do, and writes the host profile
config/hosts/sandboxed.json when bubblewrap or Docker works (never over an existing file; --rewrite does, --no-write only checks). When
config/library-builder.json selects coding-agent, or with --agents (every agent of the default tables too), it checks the coding agents:
installed, their version, the flags of their non-interactive mode or the answer to ACP initialize; no prompt and no model call.
report: prints the report of a run from its journal, and rewrites RESULT.md beside it (documentation/quickstart.md, "RESULT.md"), which a run
rewrites itself after every certified result and at every stop: this is how a run whose process was killed gets its account. view: writes
RUN_DIR/view.html (or --out FILE), one static page built from the journal alone: no script, no network, nothing written to the run.
ablate: runs the cumulative configurations of plan section 6 (M0, then each line in order; --configs picks some) or one experiment
(documentation/ablate.md) on the same problems at the same budget, and writes ablation.md and ablation.json into --out. solve-defaults runs on the host solve takes unless --host or HARNESS_HOST is given. --arms NAME,... (with --experiment) runs only those arms, in the experiment's order. --split N builds
each configuration's memory on N problems and measures it on the others. A turn limit, --human and --offpeak are refused: the arms
would no longer differ by their lines alone. audit: reads a run's journal (no model, no Lean) and writes audit.md, one dossier per problem that was not certified: spend by site, sessions, gate answers, last Lean errors, last sketch, informal proof, hygiene, literature, plus a length table of every problem and the run's slopes (check time against the locked prefix, input tokens against the frozen links, spend on lost holes; also as length.json); --reference DIR shows DIR/<problemId>.md beside each and measures its Lean length (documentation/audit.md). chunks: the cost-to-first-success curves of the runs for K provers in parallel.
optimize-prompts: GEPA-style rewriting of the prover's system prompt (documentation/prompts.md). It splits the problems into dev, a held-out
split and a temporal holdout (problems newer than --cutoff), rewrites the prompt on dev with the model, keeps a Pareto set per problem, and
measures the best candidates against the merged prompt on the two splits the search never saw, at the same budget. It changes no prompt: it
writes the candidates, their evidence and, for a candidate that beats the merged prompt on both splits, a patch into --out (default
proposals/ID), and a person merges it. Dates come from --dates FILE (problem id to ISO date) or the first commit of each problem's file in
--checkout. Every measurement is a run per problem: the cost is several ablation arms, so start with a small --sample.
probe: reruns a fixed probe set (20 problems by default, none of which built the memory) twice, with the memory of RUN_DIR and with its verified
facts alone, and rings an alarm when the memory does worse beyond noise (documentation/ablate.md). run --probe-every K does it after every K-th
run of a memory chain; harness report shows the result.
add: installs a pack (documentation/packs.md): a directory or git repository with a pack.json, tools and skills. The manifest and
the contract cases it carries are validated, nothing of it is executed, and a pack that could write a claim's status is refused.
A pack whose tools start programs or reach servers needs --allow-programs; its own level-1 request is honoured (from the next session) only with --level1. Its tools are level 2, never in the declared set
of a running session. packs lists the installed packs; remove removes one. The directory is --packs-dir, SESHAT_PACKS_DIR or packs/.
library export: writes the lemma library of a run as lean/SeshatLib/<Domain>.lean (documentation/library.md), generated from
the journal and not compiled here; --out DIR changes the directory the SeshatLib folder goes under.
library build: builds one spec (documentation/library-builder.md) with the builder that config/library-builder.json selects (none by
default: nothing is built), judges it by Seshat's gate, and journals it under --out; --adopt DIR lands an accepted build's files in that
checkout (it refuses while a run under --runs DIR, default runs, is being written) and adds the definitions of an accepted build, unreviewed, to
the registry (--registry DIR, default library/registry). library gaps: the gaps a run recorded that no build closed.
library definitions lists the registry; library review NAME --as PERSON signs a definition as faithful, so claim statements may use it;
library deprecate NAME --reason TEXT drops one found wrong. run --library-registry DIR (default library/registry when it exists) starts the
run with those definitions in its memory.
models: the providers pi-ai knows and whether their credentials are set; with PROVIDER, its models.
lean-env: the Lean environments of lean/env (documentation/lean-env.md): resolve checks that the packages of an
environment agree and writes its lakefile and lock with the environment hash, build builds the project (needs
Lean), show says where each one stands. harness lean-env --help has the details. The directory is --env-dir,
SESHAT_LEAN_ENV_DIR or lean/env; every other command looks the host's environment up in SESHAT_LEAN_ENV_DIR or lean/env.
--lean-search (run and solve; off by default, also in solve's defaults sets): after a check that did not accept the file, the harness searches Lean
declarations for each unknown identifier and each hole's goal (capability lean.search: a remote service, a local index, a pattern search, as
the host profile sets them up), checks every hit against the run's Lean, and adds the names and the signatures Lean printed to the check's answer
(documentation/lean.md, "Search pushed by the harness"). The host must offer lean.search.
--consult MODEL (run and solve; beta, off by default, in no defaults set and no arm; documentation/models-setup.md, "Consult"): gives the outer prover the tool consult(question), one question as text to another model, answered
in the prover's context only (advice: only Lean decides), at most --consult-calls (default 2) times a session and --consult-tokens (default 1000) tokens an answer, charged to the problem's budget and journaled at the site consult.
--role ROLE=MODEL and --role-setting ROLE.KEY=VALUE (run and solve, repeatable; documentation/models-setup.md, "Roles"): a model, and sampling settings, for a place the harness calls a model from. ROLE is prover (the
outer sessions), planner (the refinement rounds), hole (the hole sessions), verifier or consult (a model for the consult tool), or escalation (the planner's next model after two rounds without Lean
progress); KEY is temperature, topP or thinking (escalation: maxShare). A role not named has the run's model and settings. Example: --role planner=PROVIDER/ID --role-setting planner.temperature=0.2.
--sketch FILE (solve; documentation/human.md, "A person's sketch"): your own informal proof or hint, in a text file of at most 20000 characters. It is journaled once as a hint under your name (--as), shown to the first
briefing of the outer prover in a section "A sketch from NAME" and to the planner's prompt when the scheduler refines, as unchecked data; it never sets a status. It goes with one statement. A file whose name ends in .lean is a Lean sketch instead (solve and campaign; documentation/human.md, "A person's Lean sketch"): aux_ lemmas proved by sorry, in signature form, ending in the target with a proof from them; its last declaration must state the signed statement, or nothing is run. Line M12 makes it the first blueprint: Lean checks it and its link lemma, and each hole is worked like any blueprint's.
--external-agent NAME with --external-agent-config FILE (solve; documentation/scheduler.md, "An external coding agent at the maximum depth"): under longProof and M12's blueprints, a hole whose
sessions ended too hard at the local redraft's limit (not for the budget, not suspected false) is handed once to this coding agent (claude-code, codex, opencode, agy, pi, gemini, hermes, goose) in a file of
its own; only its proof may change, and it goes through validate. FILE is a JSON object of the agent's settings as in config/library-builder.json (a sandbox command or unsandboxed: true is required) with
maxHoles (1), rounds (2), timeoutSec (900), budgetUsd and allowUnmetered (an agent that reports no cost is refused without it). Off when absent.
--packet-mode chooses how a line's context packet becomes requests (documentation/lines.md, "Packet modes"): prefix_tail
(the default: a frozen prefix and a tail compiled for each request), append_only (the packet once, then the session's own history,
never rewritten) or recompiled (the measurement arm of the frozen prefix).
--settings FILE (run and solve): a JSON object whose keys are RunConfig keys, for the settings that have no flag (triage, budgetShare, editTool, cards, ...); documentation/parameters.md, "Settings file", lists the keys it accepts. The order is the defaults set (solve), then the file, then the flags: a flag wins over the file. An unknown or internal key, or a value that fails the check, stops the command before anything is spent; what the file set is in the run's configuration, so a resume keeps it. solve refuses the keys its own flags take (model, budget, consortium, gate, intake, tools, autoTool, private).
run: the bench defaults to bench/fc-bench-v1-discrete.json, the run directory to runs/RUN_ID; --tool gives the
provers a direct capability besides lean_check, such as compute.sage. --lines enables mechanisms of the plan
(documentation/lines.md), --ablation NAME the cumulative config that ends with line NAME (M0: none);
--line-option sets an option of an enabled line, its VALUE read as JSON when it parses. --draw-seed seeds the draws of
unverified memory items (documentation/memory.md, "Randomized inclusion"): the same seed draws the same.
--gate turns on the budget gate (documentation/scheduler.md, "The budget gate"): a deterministic rule before every paid
launch, a probe of one prover and one session first, widening only on Lean progress, and a floor that lets a fixed
fraction of the skips through (--gate-floor, default 0.1); --gate-probe is the probe's share of the problem's budget
(default 0.1), --gate-margin the tie margin where decide is asked (default 0.1), --gate-share SITE=X the share of what
is left a launch at wave, session, task or judge may cost (X above 0 and at most 1), --gate-min-sessions N the sessions a
prover runs before the gate can end it (default 2). Without --gate, nothing changes.
--memory-from starts the run on the memory of an earlier run (documentation/memory.md, "Memory across runs"): its
journal is read first, pinned by its last hash, and never written; its verified facts carry only under the same
Lean environment.
run --resume: continues a run whose process ended without finishing it (documentation/ledger.md, "Resume"),
from the journal in RUN_DIR. The run's configuration is the one it began with, so no flag that describes a run
is given; the bench, the host's registry, the tools and the lines must be the ones it began with, and a run
with a line that cannot be resumed (a line that keeps state in the process and cannot rebuild it) is refused when it
starts as a consortium run and when it is resumed.
Two axes of a run (documentation/runs.md): --horizon episode|campaign (a campaign has no session cap; harness campaign runs one under a
supervisor, documentation/campaign.md) and --human none|consortium|digest (digest, which goes with campaign, never waits for a person). A bare --human is --human consortium, which is consortium mode below; without it a run has no person (none).
solve is always episode and consortium (it accepts --horizon episode and --human consortium, and refuses the rest); campaign is always campaign and digest. --steps N is the
limit of model responses in one session (--turns is its old name; give one, or the same number): it is not a consortium turn.
Consortium mode (documentation/human.md): --human, or any turn limit (--turn-tokens, --turn-usd, --turn-minutes, counted
over every prover and line), makes the run stop by itself at the limit or at a breakpoint (an impasse, a problem settled,
two informal validators that disagree), write the account turns/N/report.md and wait for the team. hint, sign and steer
record a person's answer in the journal (it changes no claim's status); resume (or run --resume) starts the next turn.
--turn-narrative adds a short model-written narrative to the account (one more model call, made after the limit,
with a budget of its own of $0.25 that --turn-usd does not bound; its markdown is reduced to plain text, every id
it cites must exist, and a status it states must be the journal's). A turn limit cannot go with --ablation.
Off-peak (documentation/human.md): --offpeak starts a turn or a session only when the host's pricing calendar for the
run's model says its prices are at the off-peak rate, and otherwise waits (a turn.deferred event says until when);
--offpeak-max-wait MINUTES bounds each wait, after which the work runs anyway. It needs the pricing calendar of the
model in the host profile and is refused without one. A resumed run keeps the option it began with.`;

/**
 * `--human` began as a switch (consortium mode) and is now the axis `--human none|consortium|digest` (documentation/runs.md): a bare `--human`,
 * one not followed by a word, still means `--human consortium`.
 */
function normalizeHumanFlag(args: readonly string[]): string[] {
  return args.map((arg, i) => (arg === "--human" && (args[i + 1] === undefined || args[i + 1]?.startsWith("-") === true) ? "--human=consortium" : arg));
}

const { positionals, values } = parseArgs({
  args: normalizeHumanFlag(process.argv.slice(2)),
  allowPositionals: true,
  options: CLI_OPTIONS,
});
const [command, target, third] = positionals;

/** The commands that start work with a model of their choosing; a resume keeps the model its run began with. */
const MODEL_COMMANDS = new Set(["run", "probe", "ablate", "optimize-prompts", "solve", "campaign", "doctor"]);
// The model of these commands, when --model is not given: SESHAT_MODEL (documentation/models-setup.md). Not for a resume,
// which refuses --model.
const envModel = process.env.SESHAT_MODEL?.trim();
if (values.model === undefined && envModel !== undefined && envModel !== "" && MODEL_COMMANDS.has(command ?? "") && values.resume === undefined && values.watch === undefined) values.model = envModel;

/** A mistake the user can fix, such as a missing file: the message is printed, and the exit code is 2. */
class InputError extends Error {}

/** A command-line mistake: the message is printed with the usage, and the exit code is 2. */
class UsageError extends InputError {}

async function main(): Promise<number> {
  // Help (UX8): a short page of the everyday commands; one command's usage and flags; everything with `harness help all`.
  if (command === "help") {
    console.log(target === "all" ? usage : target !== undefined ? (commandHelp(target, usage) ?? shortHelp()) : shortHelp());
    return 0;
  }
  if (values.help || command === undefined) {
    console.log(command !== undefined ? (commandHelp(command, usage) ?? shortHelp()) : shortHelp());
    return command === undefined && !values.help ? 2 : 0;
  }
  try {
    if (command === "models") return await listModels(target);
    if (command === "lean-env") return await leanEnv();
    if (command === "run") return await run();
    if (command === "report") return report();
    if (command === "view") return view();
    if (command === "solve") return await solve();
    if (command === "campaign") return await campaignCommand();
    if (command === "doctor") return await doctor();
    if (command === "lit") return await lit();
    if (command === "ui") return await ui();
    if (command === "parameters") return parametersCommand();
    if (command === "ablate") return await ablate();
    if (command === "optimize-prompts") return await optimizePrompts();
    if (command === "chunks") return chunks();
    if (command === "audit") {
      auditCommand(requireTarget("audit", "a run or ablation directory"), { reference: values.reference, out: (l) => console.log(l) });
      return 0;
    }
    if (command === "probe") return await probe();
    if (command === "resume") return await resume(requireTarget("resume", "a run directory"));
    if (command === "hint") return hint();
    if (command === "sign") return sign();
    if (command === "steer") return steer();
    if (command === "library") return await libraryCommand();
    if (command === "lessons") return lessons();
    if (command === "frontier") return frontierCommand(requireTarget("frontier", "a run directory"), { claimId: values.claim, json: values.json, out: (l) => console.log(l) });
    if (command === "consolidate") {
      return await consolidateCommand(requireTarget("consolidate", "a run directory"), {
        out: values.out, model: values.model, maxUsd: number("max-usd", values["max-usd"], undefined), host: values.host, models: builtinModels(),
        codeRev: codeRevision(), signal: stoppable().signal, print: (l) => console.log(l), log: (l) => console.error(l),
      });
    }
    if (command === "heuristics") {
      if (target !== "list" && target !== "stats" && target !== "mine") throw new UsageError("heuristics takes a subcommand: list, stats RUN_DIR or mine RUN_DIR...");
      return heuristicsCommand(target, positionals.slice(2), { packsDir: values["packs-dir"], outFile: values.out, out: (l) => console.log(l) });
    }
    if (command === "add") {
      if (target === undefined) throw new UsageError("add needs a directory or a git url");
      return addCommand(target, { dir: values["packs-dir"], allowPrograms: values["allow-programs"], replace: values.replace, level1: values.level1, out: (l) => console.log(l) });
    }
    if (command === "packs") return packsCommand({ dir: values["packs-dir"], out: (l) => console.log(l) });
    if (command === "remove") {
      if (target === undefined) throw new UsageError("remove needs the name of a pack");
      return removeCommand(target, { dir: values["packs-dir"], out: (l) => console.log(l) });
    }
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`${error.message}\n\n${(command !== undefined ? commandHelp(command, usage) : undefined) ?? usage}`);
      return 2;
    }
    // Anything else is a bug: Node prints it with its stack, and the exit code is 1.
    if (!(error instanceof InputError || error instanceof RunSetupError)) throw error;
    console.error(error.message);
    return 2;
  }
  let registry: Registry;
  try {
    registry = openRegistry({ host: command === "ablate" ? ablateHost(values.experiment, values.host) : hostName(values.host) });
  } catch (error) {
    if (error instanceof CatalogError) {
      console.error(error.message);
      return 2;
    }
    throw error;
  }
  try {
    switch (command) {
      case "capabilities":
        return capabilities(registry);
      case "describe":
        if (target === undefined) break;
        console.log(registry.describe(target));
        return 0;
      case "health":
        return await health(registry, target);
      case "contract":
        if (target === undefined) break;
        return await contract(registry, target);
      case "certificates":
        if (target === undefined) break;
        return await certificatesCommand(registry, target, { ...(values.problem !== undefined ? { problems: values.problem } : {}), ...(values.out !== undefined ? { out: values.out } : {}), log: (l) => console.log(l) });
    }
    console.error(usage);
    return 2;
  } catch (error) {
    if (!(error instanceof CapabilityError)) throw error;
    console.error(error.message);
    return 2;
  } finally {
    await registry.close();
  }
}

function capabilities(registry: Registry): number {
  for (const { manifest } of registry.capabilities()) {
    const use = registry.host.capabilities[manifest.id]?.use;
    const where = use ? `${registry.host.host}: ${use.join(", ")}` : `not offered on ${registry.host.host}`;
    console.log(`${manifest.id} v${manifest.version} (${manifest.exposure}): ${manifest.title} [${where}]`);
  }
  return 0;
}

async function health(registry: Registry, id: string | undefined): Promise<number> {
  const { lines, code } = renderHealth(await registry.health(id), registry.host.host);
  for (const line of lines) console.log(line);
  return code;
}

async function contract(registry: Registry, id: string): Promise<number> {
  const report = await runContract(registry, id, {
    ...(values.implementation !== undefined ? { implementation: values.implementation } : {}),
    ...(values.case !== undefined ? { only: values.case } : {}),
    onCase: (c) => {
      console.log(`${c.passed ? "pass" : "FAIL"}  ${c.name} (${c.durationMs} ms)`);
      for (const failure of c.failures) console.log(`      ${failure}`);
    },
  });
  console.log(`${report.capability} on ${report.host} with ${report.implementation}: ${report.passed} passed, ${report.failed} failed`);
  if (values.out !== undefined) writeFileSync(values.out, `${JSON.stringify(report, null, 2)}\n`);
  return report.failed === 0 ? 0 : 1;
}

function number(name: string, value: string | undefined, fallback: number): number;
function number(name: string, value: string | undefined, fallback: undefined): number | undefined;
function number(name: string, value: string | undefined, fallback: number | undefined): number | undefined {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (value.trim() === "" || !Number.isFinite(parsed)) throw new UsageError(`--${name} must be a number, got ${JSON.stringify(value)}`);
  return parsed;
}

/**
 * `--external-agent NAME` with `--external-agent-config FILE` (plan change EA3): the agent's settings and caps as the file writes them (`${env:NAME}`
 * expanded, as in config/library-builder.json), with `agent` set to NAME; undefined when the flag is absent. The run's setup checks them.
 */
function externalAgentFlag(): ExternalAgentConfig | undefined {
  const file = values["external-agent-config"];
  if (values["external-agent"] === undefined) {
    if (file !== undefined) throw new UsageError("--external-agent-config goes with --external-agent NAME");
    return undefined;
  }
  let settings: Record<string, unknown> = {};
  // The values expanded from `${env:NAME}`: hidden in what the job records (`ExternalAgentConfig.secrets`).
  const expanded: string[] = [];
  if (file !== undefined) {
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
      throw new UsageError(`--external-agent-config: cannot read ${file}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new UsageError(`--external-agent-config: ${file} must hold a JSON object`);
    try {
      settings = expandEnv(raw, process.env, expanded) as Record<string, unknown>;
    } catch (error) {
      throw new UsageError(`--external-agent-config: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { ...settings, agent: values["external-agent"], ...(expanded.length > 0 ? { secrets: [...new Set(expanded)] } : {}) } as ExternalAgentConfig;
}

/** `--consult MODEL` with `--consult-calls` and `--consult-tokens` (plan change NL3): the setting, or undefined when the flag is absent. */
function consultFlag(): ConsultConfig | undefined {
  const calls = number("consult-calls", values["consult-calls"], undefined);
  const tokens = number("consult-tokens", values["consult-tokens"], undefined);
  if (values.consult === undefined) {
    if (calls !== undefined || tokens !== undefined) throw new UsageError("--consult-calls and --consult-tokens go with --consult MODEL");
    return undefined;
  }
  const config: ConsultConfig = { model: values.consult, ...(calls !== undefined ? { maxCalls: calls } : {}), ...(tokens !== undefined ? { maxOutputTokens: tokens } : {}) };
  const problems = checkConsult(config);
  if (problems.length > 0) throw new UsageError(problems.join("; "));
  return config;
}

/**
 * `--role ROLE=MODEL` and `--role-setting ROLE.KEY=VALUE` (plan changes CA15 and CA23): `RunConfig.roles`, or undefined when neither is given. A VALUE is
 * read as JSON when it parses (a number), a string otherwise (a thinking level).
 */
function rolesFlags(): RolesConfig | undefined {
  const named = values.role ?? [];
  const settings = values["role-setting"] ?? [];
  if (named.length === 0 && settings.length === 0) return undefined;
  const roles: Record<string, { model?: string; settings?: Record<string, Json>; maxShare?: number }> = {};
  const entry = (role: string): { model?: string; settings?: Record<string, Json>; maxShare?: number } => (roles[role] ??= {});
  const known = new Set<string>([...ROLES, "escalation"]);
  for (const text of named) {
    const match = /^([a-z]+)=(\S+)$/.exec(text);
    if (match === null || !known.has(match[1] as string)) throw new UsageError(`--role takes ROLE=PROVIDER/ID with ROLE one of ${[...known].join(", ")}, got ${JSON.stringify(text)}`);
    entry(match[1] as string).model = match[2] as string;
  }
  for (const text of settings) {
    const match = /^([a-z]+)\.([A-Za-z]+)=(.*)$/s.exec(text);
    if (match === null || !known.has(match[1] as string)) throw new UsageError(`--role-setting takes ROLE.KEY=VALUE with ROLE one of ${[...known].join(", ")}, got ${JSON.stringify(text)}`);
    const [, role = "", key = "", raw = ""] = match;
    let value: Json;
    try {
      value = JSON.parse(raw) as Json;
    } catch {
      value = raw;
    }
    if (role === "escalation") {
      if (key !== "maxShare" || typeof value !== "number") throw new UsageError(`--role-setting escalation.maxShare=X is the only setting of escalation, got ${JSON.stringify(text)}`);
      entry(role).maxShare = value;
    } else {
      const own = entry(role);
      own.settings = { ...own.settings, [key]: value };
    }
  }
  const config = roles as unknown as RolesConfig;
  const problems = checkRoles(config);
  if (problems.length > 0) throw new UsageError(problems.join("; "));
  return config;
}

function isCacheRetention(value: string): value is CacheRetention {
  return (CACHE_RETENTIONS as readonly string[]).includes(value);
}

const THINKING_LEVELS: readonly ThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/**
 * The bench a command reads: an index, or one grade of the graded bench (`--bench bench/graded-v1.json --grade B`, documentation/bench.md).
 * A graded bench needs a grade, an index refuses one; entries no Lean admitted are refused without `--allow-unchecked`.
 */
function loadIndex(): BenchIndex {
  const path = values.bench ?? join(REPO_ROOT, "bench", "fc-bench-v1-discrete.json");
  const graded = isGraded(JSON.parse(readFileSync(path, "utf8")));
  if (!graded) {
    if (values.grade !== undefined || values["allow-unchecked"] === true) throw new UsageError("--grade and --allow-unchecked go with a graded bench (--bench FILE)");
    return readIndex(path);
  }
  if (values.grade === undefined) throw new UsageError(`${path} is a graded bench: choose a grade with --grade A, B or C`);
  try {
    return gradedIndex(readGraded(path), values.grade, { allowUnchecked: values["allow-unchecked"] === true });
  } catch (error) {
    throw new UsageError(messageOf(error));
  }
}

/** The problems a run works on, and how they were chosen. */
function selectProblems(index: BenchIndex): { problems: ProblemEntry[]; selection: Json } {
  const ways = [values.sample !== undefined, values.problem !== undefined, values.all === true, values.sequence !== undefined, values.tag !== undefined].filter(Boolean).length;
  if (ways !== 1) throw new UsageError("choose the problems with exactly one of --sample, --problem, --all, --sequence and --tag");
  if (values.sequence !== undefined) {
    // A sequence is worked in order, one problem after the other, so that what an earlier one leaves in the library reaches the later ones.
    if (values.concurrency !== undefined && values.concurrency !== "1") throw new UsageError("--sequence works the problems in order: it runs with --concurrency 1");
    try {
      return { problems: sequenceProblems(index.problems, sequencesOf(index), values.sequence), selection: { sequence: values.sequence } };
    } catch (error) {
      throw new UsageError(messageOf(error));
    }
  }
  if (values.tag !== undefined) {
    if (!(TAG_KINDS as readonly string[]).includes(values.tag)) throw new UsageError(`--tag must be one of ${TAG_KINDS.join(", ")}`);
    const tagged = taggedWith(index.problems, index.tags ?? {}, values.tag as TagKind);
    if (tagged.length === 0) throw new UsageError(`${index.benchId} has no problem tagged ${values.tag} (harness-bench build --annotations FILE)`);
    return { problems: tagged, selection: { tag: values.tag } };
  }
  if (values.seed !== undefined && values.sample === undefined) throw new UsageError("--seed goes with --sample");
  if (values.all) return { problems: index.problems, selection: { all: true } };
  if (values.problem !== undefined) {
    const ids = [...new Set(values.problem)];
    const byId = new Map(index.problems.map((p) => [p.id, p]));
    const unknown = ids.filter((id) => !byId.has(id));
    if (unknown.length > 0) throw new UsageError(`not in ${index.benchId}: ${unknown.join(", ")}`);
    return { problems: ids.map((id) => byId.get(id) as ProblemEntry), selection: { ids } };
  }
  const n = number("sample", values.sample, 0);
  if (!Number.isInteger(n) || n < 1) throw new UsageError(`--sample must be a positive integer, got ${values.sample}`);
  const seed = values.seed ?? "m0";
  return { problems: sample(index.problems, n, seed), selection: { sample: n, seed } };
}

/** The lines a run enables: `--lines` (comma-separated, repeatable), or the cumulative config `--ablation NAME`. */
function selectLines(): string[] {
  if (values.lines !== undefined && values.ablation !== undefined) throw new UsageError("choose the lines with --lines or --ablation, not both");
  if (values.ablation !== undefined) {
    if (!isAblationName(values.ablation)) {
      throw new UsageError(`--ablation must be M0 or a line (${LINE_ORDER.join(", ")}), got ${values.ablation}`);
    }
    return ablationLines(values.ablation);
  }
  return (values.lines ?? []).flatMap((list) => list.split(",")).map((id) => id.trim()).filter((id) => id !== "");
}

/** The `--line-option ID.KEY=VALUE` options, by line: VALUE is JSON when it parses, a string otherwise. */
function lineOptions(given: readonly string[]): Record<string, JsonObject> {
  const options = new Map<string, Map<string, Json>>();
  for (const option of given) {
    const match = /^([A-Za-z][A-Za-z0-9]*)\.([A-Za-z][A-Za-z0-9_]*)=(.*)$/s.exec(option);
    if (match === null) throw new UsageError(`--line-option takes ID.KEY=VALUE, got ${JSON.stringify(option)}`);
    const [, id = "", key = "", text = ""] = match;
    let value: Json;
    try {
      value = JSON.parse(text) as Json;
    } catch {
      value = text;
    }
    const line = options.get(id) ?? new Map<string, Json>();
    options.set(id, line.set(key, value));
  }
  return Object.fromEntries([...options].map(([id, line]) => [id, Object.fromEntries(line)]));
}

function requireTarget(command: string, what: string): string {
  if (target === undefined) throw new UsageError(`${command} needs ${what}`);
  return target;
}

/** The limit the turn flags give, or undefined when none is given. */
function turnLimit(): TurnLimit | undefined {
  const tokens = number("turn-tokens", values["turn-tokens"], undefined);
  const usd = number("turn-usd", values["turn-usd"], undefined);
  const minutes = number("turn-minutes", values["turn-minutes"], undefined);
  for (const [name, value] of [["turn-tokens", tokens], ["turn-usd", usd], ["turn-minutes", minutes]] as const) {
    if (value !== undefined && !(value > 0)) throw new UsageError(`--${name} must be positive, got ${value}`);
  }
  const limit: TurnLimit = { ...(tokens !== undefined ? { tokens } : {}), ...(usd !== undefined ? { usd } : {}), ...(minutes !== undefined ? { minutes } : {}) };
  return Object.keys(limit).length > 0 ? limit : undefined;
}

/** `--human`: one of the words of the axis, or nothing. */
function humanFlag(): HumanMode | undefined {
  const given = values.human;
  if (given === undefined) return undefined;
  if (!(HUMAN_MODES as readonly string[]).includes(given)) throw new UsageError(`--human must be one of ${HUMAN_MODES.join(", ")}, got ${JSON.stringify(given)}`);
  return given as HumanMode;
}

/** `--horizon`: one of the words of the axis, or nothing. A word that does not work yet is refused at the start of the run, naming its task. */
function horizonFlag(): Horizon | undefined {
  const given = values.horizon;
  if (given === undefined) return undefined;
  if (!(HORIZONS as readonly string[]).includes(given)) throw new UsageError(`--horizon must be one of ${HORIZONS.join(", ")}, got ${JSON.stringify(given)}`);
  return given as Horizon;
}

/** Consortium mode: on with --human, and implied by a turn limit or --turn-narrative (documentation/human.md). */
function consortiumFlags(): ConsortiumConfig | undefined {
  const limit = turnLimit();
  const narrative = values["turn-narrative"] === true;
  const consolidation = values["turn-consolidation"] === true;
  const posterior = number("impasse-posterior", values["impasse-posterior"], undefined);
  const attempts = number("impasse-attempts", values["impasse-attempts"], undefined);
  if (humanFlag() !== "consortium" && humanFlag() !== "digest" && limit === undefined && !narrative && !consolidation) {
    if (posterior !== undefined || attempts !== undefined) throw new UsageError("--impasse-posterior and --impasse-attempts go with --human or a turn limit");
    return undefined;
  }
  if (values.ablation !== undefined) throw new UsageError(ablationRefusal({ consortium: { limit: {}, impasse: DEFAULT_IMPASSE, narrative: false } }) as string);
  return { limit: limit ?? {}, impasse: { posteriorBelow: posterior ?? DEFAULT_IMPASSE.posteriorBelow, minAttempts: attempts ?? DEFAULT_IMPASSE.minAttempts }, narrative, ...(consolidation ? { consolidation: true } : {}) };
}

/** `--offpeak` and `--offpeak-max-wait MINUTES` (documentation/human.md, "Off-peak"). */
function offpeakFlags(): RunConfig["offpeak"] {
  const wait = number("offpeak-max-wait", values["offpeak-max-wait"], undefined);
  if (values.offpeak !== true) {
    if (wait !== undefined) throw new UsageError("--offpeak-max-wait goes with --offpeak");
    return undefined;
  }
  if (wait !== undefined && !(wait > 0)) throw new UsageError("--offpeak-max-wait must be a positive number of minutes");
  return wait === undefined ? {} : { maxWaitMinutes: wait };
}

/** `--decide-backend`, `--decide-site SITE=BACKEND` and `--decide-votes`: who makes the typed decisions (documentation/decide.md). */
function decideFlags(): DecideSettings | undefined {
  const backend = values["decide-backend"];
  const votes = number("decide-votes", values["decide-votes"], undefined);
  const sites: Record<string, DecisionBackend | "off"> = {};
  for (const given of values["decide-site"] ?? []) {
    const match = /^([a-z][a-z0-9_.]*)=(\w+)$/.exec(given);
    if (match === null) throw new UsageError(`--decide-site takes SITE=llm|jev|off, got ${JSON.stringify(given)}`);
    sites[match[1] as string] = match[2] as DecisionBackend | "off";
  }
  if (backend === undefined && votes === undefined && Object.keys(sites).length === 0) return undefined;
  if (backend !== undefined && backend !== "llm" && backend !== "jev") throw new UsageError(`--decide-backend must be llm or jev, got ${backend}`);
  const settings: DecideSettings = { ...(backend !== undefined ? { backend } : {}), ...(Object.keys(sites).length > 0 ? { sites } : {}), ...(votes !== undefined ? { votes } : {}) };
  const problems = checkDecideSettings(settings);
  if (problems.length > 0) throw new UsageError(problems.join("; "));
  return settings;
}

/** `--gate` and its settings: the budget gate (documentation/scheduler.md, "The budget gate"). A gate setting without `--gate` is refused. */
function gateFlags(): GateSettings | undefined {
  const floor = number("gate-floor", values["gate-floor"], undefined);
  const probeFraction = number("gate-probe", values["gate-probe"], undefined);
  const margin = number("gate-margin", values["gate-margin"], undefined);
  const minSessions = number("gate-min-sessions", values["gate-min-sessions"], undefined);
  const share: Record<string, number> = {};
  for (const given of values["gate-share"] ?? []) {
    const match = /^([a-z]+)=(.+)$/.exec(given);
    const x = match === null ? Number.NaN : Number(match[2]);
    if (match === null || Number.isNaN(x)) throw new UsageError(`--gate-share takes SITE=X, got ${JSON.stringify(given)}`);
    share[match[1] as string] = x;
  }
  const given = floor !== undefined || probeFraction !== undefined || margin !== undefined || minSessions !== undefined || Object.keys(share).length > 0;
  if (values.gate !== true) {
    if (given) throw new UsageError("--gate-floor, --gate-probe, --gate-margin, --gate-min-sessions and --gate-share set the budget gate: give --gate too");
    return undefined;
  }
  const settings: GateSettings = {
    ...(floor !== undefined ? { floor } : {}),
    ...(probeFraction !== undefined ? { probeFraction } : {}),
    ...(margin !== undefined ? { margin } : {}),
    ...(minSessions !== undefined ? { minSessions } : {}),
    ...(Object.keys(share).length > 0 ? { share: share as NonNullable<GateSettings["share"]> } : {}),
  };
  try {
    gateSettings(settings);
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
  return settings;
}

/** `harness library export RUN_DIR [--out DIR] [--include-computed]`, `library build SPEC_FILE ...` and `library gaps RUN_DIR`. */
async function libraryCommand(): Promise<number> {
  if (target === "build") {
    if (third === undefined) throw new UsageError("library build needs a spec file");
    const controller = stoppable();
    try {
      return await libraryBuildCommand(third, { config: values.config, out: values.out, adoptInto: values.adopt, approvedBy: values.approve, registry: values.registry, runsDir: values.runs, print: (line) => console.log(line), signal: controller.signal });
    } catch (error) {
      if (error instanceof LibraryBuilderConfigError) throw new InputError(error.message);
      throw error;
    }
  }
  if (target === "gaps") {
    if (third === undefined) throw new UsageError("library gaps needs a run directory");
    const journal = openForAnswers(resolve(third));
    try {
      return libraryGapsCommand(new MemoryStore({ journal, blobs: new BlobStore(join(resolve(third), "blobs")) }), (line) => console.log(line));
    } finally {
      journal.close();
    }
  }
  if (target === "definitions") return libraryDefinitionsCommand({ registry: values.registry, print: (line) => console.log(line) });
  if (target === "review" || target === "deprecate") {
    if (third === undefined) throw new UsageError(`library ${target} needs the definition's name`);
    try {
      return target === "review"
        ? libraryReviewCommand(third, { registry: values.registry, as: values.as, note: values.note, print: (line) => console.log(line) })
        : libraryDeprecateCommand(third, { registry: values.registry, reason: values.reason, as: values.as, print: (line) => console.log(line) });
    } catch (error) {
      throw new InputError(error instanceof Error ? error.message : String(error));
    }
  }
  if (target !== "export") throw new UsageError("library takes a subcommand: export RUN_DIR, build SPEC_FILE, gaps RUN_DIR, definitions, review NAME or deprecate NAME");
  if (third === undefined) throw new UsageError("library export needs a run directory");
  libraryExportCommand(third, { out: values.out, includeComputed: values["include-computed"], print: (line) => console.log(line) });
  return 0;
}

/** `harness lessons pending|approve|reject RUN_DIR [ID] [--as NAME] [--note TEXT]`. */
function lessons(): number {
  if (target !== "pending" && target !== "approve" && target !== "reject") throw new UsageError("lessons takes a subcommand: pending RUN_DIR, approve RUN_DIR ID or reject RUN_DIR ID");
  if (third === undefined) throw new UsageError(`lessons ${target} needs a run directory`);
  return lessonsCommand(target, third, { id: positionals[3], as: values.as, note: values.note, out: (l) => console.log(l) });
}

/** `harness hint RUN_DIR --claim ID "text"`. */
function hint(): number {
  const dir = requireTarget("hint", "a run directory");
  if (values.claim === undefined) throw new UsageError("hint needs --claim ID: the claim the hint is about");
  if (third === undefined) throw new UsageError("hint needs the text of the hint");
  return hintCommand(dir, { claimId: values.claim, text: third, as: values.as, out: (line) => console.log(line) });
}

/** `harness sign RUN_DIR EDGE_ID`. */
function sign(): number {
  const dir = requireTarget("sign", "a run directory");
  if (third === undefined) throw new UsageError("sign needs the id of the edge to sign");
  return signCommand(dir, { edgeId: third, note: values.note, as: values.as, out: (line) => console.log(line) });
}

/** `harness steer RUN_DIR ...`. */
function steer(): number {
  const dir = requireTarget("steer", "a run directory");
  return steerCommand(dir, {
    focus: values.focus,
    drop: values.drop,
    forbid: values.forbid,
    claimId: values.claim,
    limit: turnLimit(),
    as: values.as,
    out: (line) => console.log(line),
  });
}

/** The commit of this repository, with `+dirty` when tracked files have changes. */
function codeRevision(): string | undefined {
  const git = (args: string[]) =>
    execFileSync("git", ["-C", REPO_ROOT, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  try {
    const rev = git(["rev-parse", "HEAD"]);
    return git(["status", "--porcelain", "--untracked-files=no"]) === "" ? rev : `${rev}+dirty`;
  } catch {
    return undefined;
  }
}

/** Reads an input of the command; a failure, such as a missing file, is the user's to fix. */
function readInput<T>(read: () => T): T {
  try {
    return read();
  } catch (error) {
    throw new InputError(messageOf(error), { cause: error });
  }
}

/** The configuration the flags describe, besides the lines, the consortium, the off-peak wait and the typed decisions. */
/** `--steps N` (model responses per session), and `--turns N`, its old name: either, or both when equal; two different values are a `RunSetupError`. */
function stepsFlag(): number {
  return resolveSteps(number("steps", values.steps, undefined), number("turns", values.turns, undefined)) ?? DEFAULT_CONFIG.limits.turns;
}

function sharedConfig(selection: RunConfig["selection"], model: string, thinking: ThinkingLevel): RunConfig {
  const runUsd = number("run-budget-usd", values["run-budget-usd"], undefined);
  const cacheRetention = values["cache-retention"];
  if (cacheRetention !== undefined && !isCacheRetention(cacheRetention)) {
    throw new UsageError(`--cache-retention must be one of ${CACHE_RETENTIONS.join(", ")}`);
  }
  const packetMode = values["packet-mode"];
  if (packetMode !== undefined && !(PACKET_MODES as readonly string[]).includes(packetMode)) {
    throw new UsageError(`--packet-mode must be one of ${PACKET_MODES.join(", ")}`);
  }
  return {
    selection,
    model,
    thinkingLevel: thinking,
    provers: number("provers", values.provers, DEFAULT_CONFIG.provers),
    sessions: number("sessions", values.sessions, DEFAULT_CONFIG.sessions),
    limits: {
      turns: stepsFlag(),
      contextTokens: number("context-tokens", values["context-tokens"], DEFAULT_CONFIG.limits.contextTokens),
    },
    notesChars: number("notes-chars", values["notes-chars"], DEFAULT_CONFIG.notesChars),
    ...(cacheRetention !== undefined ? { cacheRetention } : {}),
    ...(packetMode !== undefined ? { packetMode: packetMode as PacketMode } : {}),
    budget: { problemUsd: number("budget-usd", values["budget-usd"], DEFAULT_CONFIG.budget.problemUsd), ...(runUsd !== undefined ? { runUsd } : {}) },
    concurrency: values.sequence !== undefined ? 1 : number("concurrency", values.concurrency, DEFAULT_CONFIG.concurrency),
    tools: [...new Set(values.tool ?? [])],
    ...(values["lean-search"] === true ? { leanSearch: true } : {}),
    ...(consultFlag() !== undefined ? { consult: consultFlag() as ConsultConfig } : {}),
    ...(rolesFlags() !== undefined ? { roles: rolesFlags() as RolesConfig } : {}),
    ...(values.consolidation === true ? { consolidation: true } : {}),
    ...(values["draw-seed"] !== undefined ? { seed: values["draw-seed"] } : {}),
  };
}

/** `--intake`, `--intake-usd` and `--private` of `harness run`: a bench problem is public, so the literature is on with `--intake` (documentation/literature.md). */
function runIntakeFlags(): Pick<RunConfig, "intake" | "private"> {
  const capUsd = number("intake-usd", values["intake-usd"], undefined);
  if (values.lit === true) throw new UsageError("--lit is for harness solve: a bench problem is public, so --intake is all a run needs");
  if (values.intake !== true) {
    if (capUsd !== undefined) throw new UsageError("--intake-usd goes with --intake");
    return values.private === true ? { private: true } : {};
  }
  return { intake: { literature: true, hygiene: true, consent: { allowed: true, via: "bench" }, ...(capUsd !== undefined ? { capUsd } : {}) }, ...(values.private === true ? { private: true } : {}) };
}

async function run(): Promise<number> {
  if (target !== undefined) throw new UsageError(`run takes no positional argument, got ${target}`);
  if (values.resume !== undefined) return await resume(values.resume);
  if (values.checkout === undefined) throw new UsageError("run needs --checkout: a checkout of the bench's repository");
  if (values.model === undefined) throw new UsageError("run needs --model PROVIDER/ID or SESHAT_MODEL (harness models lists them)");
  if (values.sketch !== undefined) throw new UsageError("--sketch is for harness solve: a sketch goes with one statement of your own");
  if (values["external-agent"] !== undefined || values["external-agent-config"] !== undefined) throw new UsageError("--external-agent is for harness solve; harness run takes externalAgent in a settings file (--settings)");
  const thinking = (values.thinking ?? DEFAULT_CONFIG.thinkingLevel) as ThinkingLevel;
  if (!THINKING_LEVELS.includes(thinking)) throw new UsageError(`--thinking must be one of ${THINKING_LEVELS.join(", ")}`);
  const consortium = consortiumFlags();
  horizonFlag();
  stepsFlag();
  const offpeak = offpeakFlags();
  if (values["probe-every"] !== undefined && !(Number.isInteger(Number(values["probe-every"])) && Number(values["probe-every"]) >= 1)) throw new UsageError(`--probe-every must be a whole number of at least 1, got ${values["probe-every"]}`);
  const checkout = values.checkout;
  if (!existsSync(checkout)) throw new InputError(`no directory ${checkout}`);
  const index = readInput(loadIndex);
  const { problems, selection } = selectProblems(index);
  const source = describeCheckout(checkout);
  if (source.rev !== index.source.rev) {
    console.error(`warning: the checkout is at ${source.rev}, the bench at ${index.source.rev}; each problem file is still checked against the index`);
  }
  const lines = selectLines();
  const options = lineOptions(values["line-option"] ?? []);
  const decide = decideFlags();
  const gate = gateFlags();
  const flagged: RunConfig = {
    ...sharedConfig(selection, values.model, thinking),
    ...(lines.length > 0 ? { lines } : {}),
    ...(Object.keys(options).length > 0 ? { lineOptions: options } : {}),
    ...(consortium !== undefined ? { consortium } : {}),
    ...(horizonFlag() !== undefined ? { horizon: horizonFlag() as Horizon } : {}),
    ...(humanFlag() !== undefined ? { human: humanFlag() as HumanMode } : {}),
    ...(offpeak !== undefined ? { offpeak } : {}),
    ...(decide !== undefined ? { decide } : {}),
    ...(gate !== undefined ? { gate } : {}),
    ...runIntakeFlags(),
  };
  // The settings file (documentation/quickstart.md): its keys go under the flags, which win.
  let config = flagged;
  if (values.settings !== undefined) {
    const file = readSettingsFile(values.settings, "run");
    const merged = mergeSettings(flagged, file, (flag) => (values as Record<string, unknown>)[flag] !== undefined);
    config = merged.config;
    console.error(describeSettings(file, merged.fromFile, merged.overruled));
  }
  // `"human": "consortium"` in the file, with no turn limit anywhere: consortium mode with its defaults, as a bare --human gives.
  if ((config.human === "consortium" || config.human === "digest") && config.consortium === undefined) config = { ...config, consortium: { limit: {}, impasse: { ...DEFAULT_IMPASSE }, narrative: false } };
  if (config.intake?.literature === true && process.env.BENCH_CHECKOUT === undefined) process.env.BENCH_CHECKOUT = resolve(checkout);
  const host = hostName(values.host);
  const runId = newId("run");
  const dir = resolve(values.out ?? join("runs", runId));
  const controller = stoppable();
  const codeRev = codeRevision();
  const progress = values.quiet === true ? undefined : watchProgress(dir, (line) => console.error(line));
  const result = await runBench({
    config,
    index,
    problems,
    checkout,
    dir,
    models: builtinModels(),
    registry: (journal, blobs, options) => openRegistry({ host, journal, blobs, ...(options?.leanEnv !== undefined ? { leanEnv: options.leanEnv } : {}) }),
    leanEnvironment: (options) => hostLeanEnv({ host, ...(options?.leanEnv !== undefined ? { leanEnv: options.leanEnv } : {}) }),
    signal: controller.signal,
    log: (line) => console.error(line),
    runId,
    ...(codeRev !== undefined ? { codeRev } : {}),
    ...(values["memory-from"] !== undefined ? { memoryFrom: resolve(values["memory-from"]) } : {}),
    ...(values["library-registry"] !== undefined ? { libraryRegistry: resolve(values["library-registry"]) } : registryExists() ? { libraryRegistry: resolve(DEFAULT_LIBRARY_REGISTRY) } : {}),
  }).finally(() => progress?.stop());
  const code = finished(result, dir);
  const every = values["probe-every"] === undefined ? 0 : Number(values["probe-every"]);
  if (code === 0 && result.stopped === undefined && probeDue(runIndexOf(values["memory-from"] !== undefined ? resolve(values["memory-from"]) : undefined), every)) {
    return (await probeRun(dir, index, checkout, config, probeDirOf(dir))) || code;
  }
  return code;
}

/** What every run of a command needs besides its configuration, its problems and its directory. */
function runTemplate(index: BenchIndex, checkout: string, controller: AbortController, host: string = hostName(values.host)): Omit<RunOptions, "config" | "dir" | "problems" | "runId" | "memoryFrom" | "turns"> {
  const codeRev = codeRevision();
  return {
    index,
    checkout,
    models: builtinModels(),
    registry: (journal, blobs, options) => openRegistry({ host, journal, blobs, ...(options?.leanEnv !== undefined ? { leanEnv: options.leanEnv } : {}) }),
    leanEnvironment: (options) => hostLeanEnv({ host, ...(options?.leanEnv !== undefined ? { leanEnv: options.leanEnv } : {}) }),
    signal: controller.signal,
    log: (line) => console.error(line),
    ...(codeRev !== undefined ? { codeRev } : {}),
  };
}

/** The probe of a run's memory (PE9): its frozen set, its two runs, the verdict. Written beside the run (`RUN_DIR.probe`), printed. */
async function probeRun(memoryDir: string, index: BenchIndex, checkout: string, config: RunConfig, out: string): Promise<number> {
  const size = number("probe-size", values["probe-size"], DEFAULT_PROBE_SIZE);
  const set = frozenProbeSet(memoryDir, out, index.problems, {
    size,
    seed: String(config.seed ?? "probe"),
    ...(values["probe-set"] !== undefined ? { fixed: readInput(() => readIdList(values["probe-set"] as string)) } : {}),
  });
  const result = await runProbe({ memoryDir, template: runTemplate(index, checkout, stoppable()), config, problems: set, dir: out });
  process.stdout.write(renderProbe(result));
  return 0;
}

/** `harness probe RUN_DIR ...`: under the lines the run was started with. */
async function probe(): Promise<number> {
  const memoryDir = requireTarget("probe", "a run directory");
  if (values.checkout === undefined) throw new UsageError("probe needs --checkout: a checkout of the bench's repository");
  if (values.model === undefined) throw new UsageError("probe needs --model PROVIDER/ID or SESHAT_MODEL");
  if (!existsSync(values.checkout)) throw new InputError(`no directory ${values.checkout}`);
  const thinking = (values.thinking ?? DEFAULT_CONFIG.thinkingLevel) as ThinkingLevel;
  if (!THINKING_LEVELS.includes(thinking)) throw new UsageError(`--thinking must be one of ${THINKING_LEVELS.join(", ")}`);
  const index = readInput(loadIndex);
  const source = readInput(() => linesOfRun(resolve(memoryDir)));
  const lines = values.lines !== undefined ? selectLines() : source.lines;
  const options = values["line-option"] !== undefined ? lineOptions(values["line-option"]) : source.lineOptions;
  const config: RunConfig = { ...sharedConfig({ ids: [] }, values.model, thinking), ...(lines.length > 0 ? { lines } : {}), ...(Object.keys(options).length > 0 ? { lineOptions: options } : {}) };
  return await probeRun(resolve(memoryDir), index, values.checkout, config, resolve(values.out ?? probeDirOf(memoryDir)));
}

/** `harness ablate ...` (documentation/ablate.md). */
async function ablate(): Promise<number> {
  if (target !== undefined) throw new UsageError(`ablate takes no positional argument, got ${target}`);
  if (values.checkout === undefined) throw new UsageError("ablate needs --checkout: a checkout of the bench's repository");
  if (values.model === undefined) throw new UsageError("ablate needs --model PROVIDER/ID or SESHAT_MODEL (harness models lists them)");
  if (values.ablation !== undefined || values["line-option"] !== undefined || values["memory-from"] !== undefined) {
    throw new UsageError("ablate chooses the lines itself (--configs, or --experiment with --lines); --ablation, --line-option and --memory-from belong to run");
  }
  const thinking = (values.thinking ?? DEFAULT_CONFIG.thinkingLevel) as ThinkingLevel;
  if (!THINKING_LEVELS.includes(thinking)) throw new UsageError(`--thinking must be one of ${THINKING_LEVELS.join(", ")}`);
  const checkout = values.checkout;
  if (!existsSync(checkout)) throw new InputError(`no directory ${checkout}`);
  const index = readInput(loadIndex);
  const { problems, selection } = selectProblems(index);
  const list = (text: string | undefined): string[] | undefined => (text === undefined ? undefined : text.split(",").map((x) => x.trim()).filter((x) => x !== ""));
  const split = number("split", values.split, undefined);
  const consortium = consortiumFlags();
  const offpeak = offpeakFlags();
  const decide = decideFlags();
  const gate = gateFlags();
  const config: RunConfig = {
    ...sharedConfig(selection, values.model, thinking),
    ...(consortium !== undefined ? { consortium } : {}),
    ...(offpeak !== undefined ? { offpeak } : {}),
    ...(decide !== undefined ? { decide } : {}),
    ...(gate !== undefined ? { gate } : {}),
    // A bench problem is public, so the third parties of the arms that take them follow the bench rule: on, off with --private.
    ...(values.private === true ? { private: true } : {}),
  };
  const dir = resolve(values.out ?? join("runs", newId("ablation")));
  const host = ablateHost(values.experiment, values.host);
  if (values.experiment === "solve-defaults") console.error(`ablate: the arms run on the host ${host}${values.host || process.env.HARNESS_HOST ? "" : " (the one solve takes)"}`);
  const hostProfile = values.experiment === "solve-defaults" ? loadHostProfile(hostProfilePath(`${REPO_ROOT}config`, host)) : undefined;
  const ablated = await ablateCommand({
    ...(hostProfile !== undefined ? { host: { capabilities: hostProfile.capabilities, ...(hostProfile.checkTimeoutSec !== undefined ? { checkTimeoutSec: hostProfile.checkTimeoutSec } : {}) } } : {}),
    template: runTemplate(index, checkout, stoppable(), host),
    config,
    problems,
    dir,
    ...(list(values.configs) !== undefined ? { configs: list(values.configs) as string[] } : {}),
    ...(values.experiment !== undefined ? { experiment: values.experiment } : {}),
    ...(list(values.arms) !== undefined ? { arms: list(values.arms) as string[] } : {}),
    ...(values.lines !== undefined ? { lines: selectLines() } : {}),
    ...(list(values.models) !== undefined ? { models: list(values.models) as string[] } : {}),
    ...(split !== undefined ? { split } : {}),
    ...(values["split-by"] !== undefined ? { splitBy: splitByFlag(values["split-by"]) } : {}),
    ...(values.pilot !== undefined ? { pilot: pilotMeasures(values.pilot) } : {}),
    ...(values.baseline !== undefined ? { baseline: values.baseline } : {}),
    ...(values.target !== undefined ? { target: number("target", values.target, undefined) as number } : {}),
    log: (line) => console.error(line),
    print: (line) => process.stdout.write(`${line}\n`),
  });
  console.log(`Ablation directory: ${dir}`);
  if (ablated.refusal !== undefined) {
    console.error(`${refusalLine(ablated.refusal.reason)}: the comparison is not valid`);
    return 1;
  }
  return 0;
}

function failUsage(message: string): never {
  throw new UsageError(message);
}

/** `harness optimize-prompts ...` (documentation/prompts.md). */
async function optimizePrompts(): Promise<number> {
  if (target !== undefined) throw new UsageError(`optimize-prompts takes no positional argument, got ${target}`);
  if (values.checkout === undefined) throw new UsageError("optimize-prompts needs --checkout: a checkout of the bench's repository");
  if (values.model === undefined) throw new UsageError("optimize-prompts needs --model PROVIDER/ID or SESHAT_MODEL (harness models lists them)");
  if (values.cutoff === undefined) throw new UsageError("optimize-prompts needs --cutoff DATE: problems newer than it are the temporal holdout");
  if (values.ablation !== undefined || values["line-option"] !== undefined || values["memory-from"] !== undefined || values.lines !== undefined) {
    throw new UsageError("optimize-prompts measures the prover alone, with lean_check and the --tool capabilities: --lines, --ablation, --line-option and --memory-from belong to run");
  }
  if (values.sequence !== undefined || values.tag !== undefined) throw new UsageError("optimize-prompts splits the problems itself: choose them with --sample, --problem or --all");
  const thinking = (values.thinking ?? DEFAULT_CONFIG.thinkingLevel) as ThinkingLevel;
  if (!THINKING_LEVELS.includes(thinking)) throw new UsageError(`--thinking must be one of ${THINKING_LEVELS.join(", ")}`);
  const checkout = values.checkout;
  if (!existsSync(checkout)) throw new InputError(`no directory ${checkout}`);
  const index = readInput(loadIndex);
  const { problems, selection } = selectProblems(index);
  const consortium = consortiumFlags();
  const offpeak = offpeakFlags();
  const decide = decideFlags();
  const gate = gateFlags();
  const config: RunConfig = {
    ...sharedConfig(selection, values.model, thinking),
    ...(consortium !== undefined ? { consortium } : {}),
    ...(offpeak !== undefined ? { offpeak } : {}),
    ...(decide !== undefined ? { decide } : {}),
    ...(gate !== undefined ? { gate } : {}),
  };
  const dates = values.dates !== undefined ? readInput(() => readDates(values.dates as string)) : gitDates(checkout, problems);
  const whole = (name: string, value: string | undefined): number | undefined => {
    const n = number(name, value, undefined);
    if (n !== undefined && (!Number.isInteger(n) || n < 1)) throw new UsageError(`--${name} must be a whole number of at least 1, got ${value}`);
    return n;
  };
  const dir = resolve(values.out ?? join(REPO_ROOT, "proposals", newId("opt")));
  await optimizePromptsCommand({
    template: runTemplate(index, checkout, stoppable()),
    config,
    problems,
    dir,
    repoRoot: REPO_ROOT,
    cutoff: values.cutoff,
    dates,
    ...(values.split !== undefined ? { split: values.split } : {}),
    ...(values.target !== undefined ? { target: values.target } : {}),
    ...(values["reflector-model"] !== undefined ? { reflectorModel: values["reflector-model"] } : {}),
    ...(whole("iterations", values.iterations) !== undefined ? { iterations: whole("iterations", values.iterations) as number } : {}),
    ...(whole("minibatch", values.minibatch) !== undefined ? { minibatch: whole("minibatch", values.minibatch) as number } : {}),
    ...(whole("finalists", values.finalists) !== undefined ? { finalists: whole("finalists", values.finalists) as number } : {}),
    ...(number("reflect-budget-usd", values["reflect-budget-usd"], undefined) !== undefined ? { reflectBudgetUsd: number("reflect-budget-usd", values["reflect-budget-usd"], undefined) as number } : {}),
    maxUsd: number("max-usd", values["max-usd"], undefined) ?? failUsage("optimize-prompts needs --max-usd X: a cap in dollars on everything the optimization spends (its worst case is printed at the start)"),
    ...(values["allow-unpriced"] === true ? { allowUnpriced: true } : {}),
    ...(number("alpha", values.alpha, undefined) !== undefined ? { alpha: number("alpha", values.alpha, undefined) as number } : {}),
    ...(whole("min-gate-problems", values["min-gate-problems"]) !== undefined ? { minGateProblems: whole("min-gate-problems", values["min-gate-problems"]) as number } : {}),
    ...(values.ledger !== undefined ? { ledger: resolve(values.ledger) } : {}),
    ...(values["reuse-gates"] === true ? { reuseGates: true } : {}),
    log: (line) => console.error(line),
    print: (line) => process.stdout.write(`${line}\n`),
  });
  console.log(`Proposals directory: ${dir}`);
  return 0;
}

/** The outcomes of a finished run, which the difficulty tiers of an ablation come from (`--pilot`). */
function pilotMeasures(dir: string) {
  const journal = join(resolve(dir), "journal.jsonl");
  if (!existsSync(journal)) throw new InputError(`${dir} is not a run directory: it has no journal.jsonl`);
  return measureRun(readInput(() => readEvents(journal)));
}

function splitByFlag(value: string): SplitBy {
  if (!(SPLIT_BY as readonly string[]).includes(value)) throw new UsageError(`--split-by must be one of ${SPLIT_BY.join(", ")}, got ${value}`);
  return value as SplitBy;
}

/** `harness chunks RUN_DIR...`. */
function chunks(): number {
  const ks = (values["chunk-k"] ?? "").split(",").filter((x) => x !== "").map((x) => Number(x));
  if (ks.some((k) => !Number.isInteger(k) || k < 1)) throw new UsageError(`--chunk-k takes whole numbers of at least 1, got ${values["chunk-k"]}`);
  const budget = number("budget-usd", values["budget-usd"], undefined);
  chunksCommand(positionals.slice(1), (line) => process.stdout.write(`${line}\n`), { ...(ks.length > 0 ? { ks } : {}), ...(budget !== undefined ? { budgetUsd: budget } : {}) });
  return 0;
}

/** Ctrl-C stops the run: the problems in progress end as aborted; a second one quits at once. */
function stoppable(): AbortController {
  const controller = new AbortController();
  let interruptedAt: number | undefined;
  process.on("SIGINT", () => {
    if (interruptedAt !== undefined) {
      // pnpm passes the terminal's Ctrl-C on to its child, so one keypress can arrive twice.
      if (Date.now() - interruptedAt > 1000) process.exit(130);
      return;
    }
    interruptedAt = Date.now();
    console.error("stopping: the problems in progress end as aborted and RESULT.md is written; harness resume continues the run later (Ctrl-C again quits at once)");
    controller.abort();
  });
  return controller;
}

/** Prints a run's report and says how it ended in the exit code. A run that waits for the team ends well. */
function finished(result: RunResult, dir: string): number {
  process.stdout.write(renderRunReport(result.report));
  console.log(`Run directory: ${dir}`);
  if (result.turn !== undefined) {
    console.log(`Turn ${result.turn.number} ended: ${result.turn.reason} (${result.turn.detail}). The account: ${join(dir, result.turn.account)}`);
    if (result.turn.paused) {
      console.log(`The run waits for the team. Answer with harness hint, sign and steer, then: ${resumeCommand(dir, "paused")}`);
    }
  }
  if (result.stopped === undefined || result.stopped === "budget_exhausted") return 0;
  return result.stopped === "aborted" ? 130 : 1;
}

/** The flags that describe a new run; a resumed run keeps the configuration it began with. */
const RUN_FLAGS = [
  "model", "thinking", "provers", "sessions", "turns", "steps", "context-tokens", "notes-chars", "cache-retention", "packet-mode", "budget-usd", "run-budget-usd", "concurrency",
  "tool", "lean-search", "consult", "consult-calls", "consult-tokens", "role", "role-setting", "consolidation", "lines", "ablation", "line-option", "draw-seed", "decide-backend", "decide-site", "decide-votes", "gate", "gate-floor", "gate-probe", "gate-margin", "gate-min-sessions", "gate-share", "memory-from", "sample", "seed", "problem", "all", "sequence", "tag", "out",
  "offpeak", "offpeak-max-wait", "settings",
] as const;

/** `resume.json` for `harness resume`: when --checkout is given, a damaged file is the same as none; otherwise its error stops the command. */
function readSaved(dir: string): ReturnType<typeof savedResume> | undefined {
  try {
    return savedResume(dir);
  } catch (error) {
    if (values.checkout !== undefined) return undefined;
    throw error;
  }
}

/** `harness run --resume DIR`: continues a run whose process ended without finishing it. */
async function resume(directory: string): Promise<number> {
  const given = RUN_FLAGS.filter((flag) => values[flag] !== undefined);
  if (given.length > 0) {
    throw new UsageError(`--resume continues the run as it began, from its journal: ${given.map((flag) => `--${flag}`).join(", ")} cannot be given with it`);
  }
  const dir = resolve(directory);
  // A run begun by solve, run or campaign names its checkout, bench and host in resume.json: each flag given wins over its entry (UX7).
  const saved = existsSync(join(dir, "resume.json")) && (values.checkout === undefined || values.bench === undefined || values.host === undefined) ? readSaved(dir) : undefined;
  if (values.checkout === undefined && saved === undefined) {
    throw new UsageError("--resume needs --checkout: a checkout of the bench's repository (a run begun by harness solve, run or campaign has it in its resume.json; this one has none)");
  }
  const checkout = values.checkout ?? (saved as { checkout: string }).checkout;
  if (!existsSync(checkout)) throw new InputError(`no directory ${checkout}`);
  if (!existsSync(dir)) throw new InputError(`no directory ${dir}`);
  if (values.bench === undefined && saved?.bench !== undefined) values.bench = saved.bench;
  if (values.host === undefined && saved?.host !== undefined) values.host = saved.host;
  const index = readInput(loadIndex);
  const source = describeCheckout(checkout);
  if (source.rev !== index.source.rev) {
    console.error(`warning: the checkout is at ${source.rev}, the bench at ${index.source.rev}; each problem file is still checked against the index`);
  }
  const host = hostName(values.host);
  const controller = stoppable();
  const codeRev = codeRevision();
  const limit = turnLimit();
  if (values.human !== undefined || values.horizon !== undefined) throw new UsageError("--human and --horizon are given when a run begins; a run resumed keeps the mode it began with");
  const progress = values.quiet === true ? undefined : watchProgress(dir, (line) => console.error(line));
  const result = await resumeBench({
    dir,
    index,
    checkout,
    models: builtinModels(),
    registry: (journal, blobs, options) => openRegistry({ host, journal, blobs, ...(options?.leanEnv !== undefined ? { leanEnv: options.leanEnv } : {}) }),
    signal: controller.signal,
    log: (line) => console.error(line),
    ...(codeRev !== undefined ? { codeRev } : {}),
    ...(limit !== undefined || values["turn-narrative"] === true
      ? { turns: { ...(limit !== undefined ? { limit } : {}), ...(values["turn-narrative"] === true ? { narrative: true } : {}) } }
      : {}),
  }).finally(() => progress?.stop());
  return finished(result, dir);
}

/** `harness lean-env resolve|build|show`: the Lean environments (documentation/lean-env.md). */
async function leanEnv(): Promise<number> {
  const controller = stoppable();
  return await leanEnvCommand(target, third, { find: values.find === true }, {
    root: leanEnvDirectory(values["env-dir"] !== undefined ? resolve(values["env-dir"]) : undefined),
    signal: controller.signal,
    out: (line) => console.log(line),
    err: (line) => console.error(line),
  });
}

/** The providers pi-ai knows and whether they have credentials, or the models of one provider. */
async function listModels(provider: string | undefined): Promise<number> {
  const models = builtinModels();
  if (provider === undefined) {
    for (const p of models.getProviders()) {
      const auth = await models.checkAuth(p.id).catch(() => undefined);
      const credentials = auth === undefined ? "no credentials" : `credentials from ${auth.source ?? auth.type}`;
      console.log(`${p.id}: ${models.getModels(p.id).length} model(s), ${credentials}`);
    }
    return 0;
  }
  if (models.getProvider(provider) === undefined) throw new InputError(`unknown provider ${provider}`);
  for (const m of models.getModels(provider)) {
    const price = `$${m.cost.input}/$${m.cost.output} per million input/output tokens`;
    console.log(`${provider}/${m.id}: context ${m.contextWindow} tokens, ${price}${m.reasoning ? ", thinking" : ""}`);
  }
  return 0;
}

/** `harness solve STATEMENT`: documentation/quickstart.md. */
async function solve(campaign?: NonNullable<SolveFlags["campaign"]>): Promise<number> {
  if (target === undefined) throw new UsageError(`${campaign !== undefined ? "campaign" : "solve"} needs a statement: Lean, prose, or a file that holds one`);
  if (third !== undefined) throw new UsageError(`${campaign !== undefined ? "campaign" : "solve"} takes one statement: put it in quotes (got a second argument, ${JSON.stringify(third)})`);
  if (values.lean === true && values.prose === true) throw new UsageError("--lean and --prose cannot both be given");
  if (campaign === undefined && values.long === true) throw new UsageError("--long is a preset of harness campaign (long proofs, where the cost is linear in the length): a solve is one session-bounded episode; use harness campaign --long, or the settings file for the same options");
  const maxUsd = number("max-usd", values["max-usd"], undefined);
  const turnUsd = number("turn-usd", values["turn-usd"], undefined);
  const lines = values.lines === undefined ? undefined : selectLines();
  // The nonce of a program that drives this command is read once and removed, so that no program this command starts can read it.
  const askNonce = process.env.SESHAT_ASK_NONCE;
  delete process.env.SESHAT_ASK_NONCE;
  if (values["ask-stdin"] === true && (askNonce === undefined || askNonce === "")) throw new UsageError("--ask-stdin is for a program that drives the command; it gives the nonce in SESHAT_ASK_NONCE");
  const controller = stoppable();
  const codeRev = codeRevision();
  return await solveCommand(
    target,
    {
      ...(values.host !== undefined ? { host: values.host } : {}),
      ...(values.model !== undefined ? { model: values.model } : {}),
      ...(maxUsd !== undefined ? { max: maxUsd } : {}),
      ...(turnUsd !== undefined ? { turnUsd } : {}),
      ...(values.out !== undefined ? { out: values.out } : {}),
      ...(values.as !== undefined ? { as: values.as } : {}),
      yes: values.yes === true,
      askStdin: values["ask-stdin"] === true,
      ...(askNonce !== undefined ? { askNonce } : {}),
      lean: values.lean === true,
      prose: values.prose === true,
      noCheck: values["no-check"] === true,
      quiet: values.quiet === true,
      ...(values.sketch !== undefined ? { sketch: values.sketch } : {}),
      ...(values.tool !== undefined ? { tools: [...new Set(values.tool)] } : {}),
      autoTool: values["auto-tool"] === true,
      noIntake: values["no-intake"] === true,
      noAutoTool: values["no-auto-tool"] === true,
      noLeanSearch: values["no-lean-search"] === true,
      ...(values["no-tool"] !== undefined ? { noTools: [...new Set(values["no-tool"])] } : {}),
      intake: values.intake === true || values.lit === true,
      lit: values.lit === true,
      private: values.private === true,
      ...(number("intake-usd", values["intake-usd"], undefined) !== undefined ? { intakeUsd: number("intake-usd", values["intake-usd"], undefined) as number } : {}),
      leanSearch: values["lean-search"] === true,
      ...(consultFlag() !== undefined ? { consult: consultFlag() as ConsultConfig } : {}),
      ...(rolesFlags() !== undefined ? { roles: rolesFlags() as RolesConfig } : {}),
      ...(externalAgentFlag() !== undefined ? { externalAgent: externalAgentFlag() as ExternalAgentConfig } : {}),
      consolidation: values.consolidation === true,
      ...(offpeakFlags() !== undefined ? { offpeak: offpeakFlags() as NonNullable<RunConfig["offpeak"]> } : {}),
      ...(lines !== undefined ? { lines } : {}),
      ...(values.defaults !== undefined ? { defaults: values.defaults } : {}),
      ...(values.settings !== undefined ? { settings: values.settings } : {}),
      ...(horizonFlag() !== undefined ? { horizon: horizonFlag() as Horizon } : {}),
      ...(humanFlag() !== undefined ? { human: humanFlag() as HumanMode } : {}),
      ...(campaign !== undefined ? { campaign } : {}),
    },
    { out: (line) => console.log(line), err: (line) => console.error(line), models: builtinModels(), signal: controller.signal, ...(codeRev !== undefined ? { codeRev } : {}) },
  );
}

/** `harness campaign STATEMENT [--usd-per-day X] [--until ISO] [--no-off-peak]`: a run that continues alone (documentation/campaign.md). */
async function campaignCommand(): Promise<number> {
  if (values.watch !== undefined) return await campaignWatch(values.watch);
  if (values.resume !== undefined) return await campaignResume(values.resume);
  const usdPerDay = number("usd-per-day", values["usd-per-day"], undefined);
  if (usdPerDay !== undefined && !(usdPerDay > 0)) throw new UsageError(`--usd-per-day must be positive, got ${usdPerDay}`);
  const until = values.until;
  if (until !== undefined && Number.isNaN(Date.parse(until))) throw new UsageError(`--until must be an ISO time such as 2026-12-01T00:00:00Z, got ${JSON.stringify(until)}`);
  const spiralTurns = number("spiral-turns", values["spiral-turns"], undefined);
  const plateauShareFlag = values["plateau-share"];
  const plateauShare = plateauShareFlag === undefined || plateauShareFlag === "auto" ? plateauShareFlag : number("plateau-share", plateauShareFlag, undefined);
  if (typeof plateauShare === "number" && !(plateauShare > 0 && plateauShare <= 1)) throw new UsageError(`--plateau-share must be above 0 and at most 1, or auto, got ${plateauShare}`);
  if (values["off-peak"] === true && values["no-off-peak"] === true) throw new UsageError("--off-peak and --no-off-peak cannot both be given");
  return await solve({
    ...(usdPerDay !== undefined ? { usdPerDay } : {}),
    ...(until !== undefined ? { until } : {}),
    ...(spiralTurns !== undefined ? { spiralTurns } : {}),
    ...(plateauShare !== undefined ? { plateauShare } : {}),
    ...(values.long === true ? { preset: "long" as const } : {}),
    offPeak: values["no-off-peak"] !== true,
  });
}

/** What a run begun by `solve` or `run` left in `resume.json`: where its problem and host are. */
function savedResume(dir: string): { checkout: string; bench?: string; host?: string } {
  const file = join(dir, "resume.json");
  if (!existsSync(file)) throw new InputError(`${dir} has no resume.json: it was not begun by harness solve, run or campaign`);
  const saved = JSON.parse(readFileSync(file, "utf8")) as { checkout?: unknown; bench?: unknown; host?: unknown };
  if (typeof saved.checkout !== "string") throw new InputError(`${file} names no checkout`);
  return { checkout: saved.checkout, ...(typeof saved.bench === "string" ? { bench: saved.bench } : {}), ...(typeof saved.host === "string" ? { host: saved.host } : {}) };
}

/** `harness campaign --resume RUN_DIR`: a supervisor that takes up a campaign whose supervisor ended, everything read from the journal. */
async function campaignResume(directory: string): Promise<number> {
  const given = [...RUN_FLAGS, "usd-per-day", "until", "spiral-turns", "plateau-share", "long"].filter((flag) => (values as Record<string, unknown>)[flag] !== undefined);
  if (given.length > 0) throw new UsageError(`--resume continues the campaign as it began, from its journal: ${given.map((flag) => `--${flag}`).join(", ")} cannot be given with it`);
  const dir = resolve(directory);
  if (!existsSync(dir)) throw new InputError(`no directory ${dir}`);
  const saved = savedResume(dir);
  if (saved.bench !== undefined) values.bench = saved.bench;
  const index = readInput(loadIndex);
  const host = hostName(values.host ?? saved.host);
  const controller = stoppable();
  const codeRev = codeRevision();
  const progress = values.quiet === true ? undefined : watchProgress(dir, (line) => console.error(line));
  const end = await runCampaign({
    dir,
    next: async ({ limit }) =>
      await resumeBench({
        dir,
        index,
        checkout: saved.checkout,
        models: builtinModels(),
        registry: (journal, blobs, options) => openRegistry({ host, journal, blobs, ...(options?.leanEnv !== undefined ? { leanEnv: options.leanEnv } : {}) }),
        signal: controller.signal,
        log: (line) => console.error(line),
        ...(codeRev !== undefined ? { codeRev } : {}),
        ...(limit !== undefined ? { turns: { limit } } : {}),
      }),
    signal: controller.signal,
    log: (line) => console.error(line),
  }).finally(() => progress?.stop());
  console.log(`The campaign ${end.reason === "settled" ? "settled the target" : `stopped (${end.reason})`}: ${end.detail}. Turns: ${end.turns}; spent $${end.usd.toFixed(4)}. The digest: ${join(dir, "campaign", "digest.md")}`);
  return end.reason === "aborted" ? 130 : end.reason === "ended" ? 1 : 0;
}

/** `harness campaign --watch RUN_DIR`: restarts `campaign --resume` with a backoff when its heartbeat is old (documentation/campaign.md, "The watchdog"). */
async function campaignWatch(directory: string): Promise<number> {
  const dir = resolve(directory);
  if (!existsSync(join(dir, "journal.jsonl"))) throw new InputError(`${dir} holds no run to watch: it has no journal.jsonl`);
  const controller = stoppable();
  const passed = ["host", "bench", "grade"].flatMap((flag) => ((values as Record<string, unknown>)[flag] !== undefined ? [`--${flag}`, String((values as Record<string, unknown>)[flag])] : []));
  const { spawn } = await import("node:child_process");
  const result = await watchCampaign({
    dir,
    signal: controller.signal,
    log: (line) => console.error(line),
    run: () =>
      new Promise<number>((done) => {
        const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", process.argv[1] as string, "campaign", "--resume", dir, ...passed], { stdio: "inherit" });
        controller.signal.addEventListener("abort", () => child.kill(), { once: true });
        child.on("exit", (code) => done(code ?? 1));
        child.on("error", () => done(1));
      }),
  });
  console.log(`The watchdog ended after ${result.restarts} start(s) of the supervisor.`);
  return 0;
}

/** `harness parameters [--markdown [--out FILE]]`: the catalogue of every parameter (documentation/parameters.md). */
function parametersCommand(): number {
  if (target !== undefined) throw new UsageError(`parameters takes no argument, got ${target}`);
  if (values.markdown !== true) {
    for (const line of renderParametersList()) console.log(line);
    return 0;
  }
  const page = renderParametersPage();
  if (values.out !== undefined) writeFileSync(values.out, page);
  else process.stdout.write(page);
  return 0;
}

/** `harness ui`: the local interface (documentation/ui.md); loaded only when asked for. */
async function ui(): Promise<number> {
  if (target !== undefined) throw new UsageError(`ui takes no argument, got ${target}`);
  const port = number("port", values.port, undefined);
  const { opensByDefault, uiCommand } = await import("@seshat/ui");
  if (values.open === true && values["no-open"] === true) throw new UsageError("--open and --no-open cannot be given together");
  const open = values.open === true || (values["no-open"] !== true && opensByDefault({ env: process.env, platform: process.platform, tty: process.stdout.isTTY === true }));
  return await uiCommand({ port, open, runsDir: values.runs, out: (line) => console.log(line) });
}

/** `harness doctor`: documentation/quickstart.md. */
async function lit(): Promise<number> {
  if (target !== "probe") throw new UsageError("lit takes a subcommand: probe");
  if (third !== undefined) throw new UsageError(`lit probe takes no argument, got ${third}`);
  const limit = number("limit", values.limit, undefined);
  return await litProbeCommand(
    {
      ...(values.host !== undefined ? { host: values.host } : {}),
      ...(values.query !== undefined ? { query: values.query } : {}),
      ...(limit !== undefined ? { limit } : {}),
      ...(values.out !== undefined ? { out: values.out } : {}),
      noCache: values["no-cache"] === true,
    },
    { out: (line) => console.log(line), err: (line) => console.error(line), signal: stoppable().signal },
  );
}

async function doctor(): Promise<number> {
  if (target !== undefined) throw new UsageError(`doctor takes no argument, got ${target}`);
  if (values["no-write"] === true && values.rewrite === true) throw new UsageError("--no-write and --rewrite cannot both be given");
  return await doctorCommand(
    {
      ...(values.host !== undefined ? { host: values.host } : {}),
      ...(values.model !== undefined ? { model: values.model } : {}),
      noWrite: values["no-write"] === true,
      rewrite: values.rewrite === true,
      agents: values.agents === true,
    },
    { out: (line) => console.log(line), err: (line) => console.error(line), models: builtinModels() },
  );
}

function report(): number {
  if (target === undefined) throw new UsageError("report needs a run directory");
  const journal = join(target, "journal.jsonl");
  if (!existsSync(journal)) throw new InputError(`${target} is not a run directory: it has no journal.jsonl`);
  const events = readInput(() => readEvents(journal));
  if (!events.some((e) => e.type === "run.started")) throw new InputError(`${target}: the run did not start, its journal is empty`);
  const built = buildReport(events);
  const probeFile = join(probeDirOf(target), "probe.json");
  const probed = existsSync(probeFile) ? readInput(() => JSON.parse(readFileSync(probeFile, "utf8")) as ProbeResult) : undefined;
  if (values.json) process.stdout.write(`${JSON.stringify(probed === undefined ? built : { ...built, probe: probed.verdict }, null, 2)}\n`);
  else process.stdout.write(renderRunReport(built) + (probed === undefined ? "" : `\n${renderProbe(probed)}`));
  // The account of a run whose process died is rebuilt here, from the journal alone.
  try {
    writeResult(target);
  } catch (error) {
    console.error(`RESULT.md could not be written: ${messageOf(error)}`);
  }
  return 0;
}

/** `harness view RUN_DIR [--out FILE]`: one static page from the journal alone (documentation/quickstart.md, "The view"). */
function view(): number {
  const dir = requireTarget("view", "a run directory");
  if (!existsSync(join(dir, "journal.jsonl"))) throw new InputError(`${dir} is not a run directory: it has no journal.jsonl`);
  const file = readInput(() => writeView(resolve(dir), values.out !== undefined ? resolve(values.out) : undefined));
  console.log(`View: ${file}`);
  return 0;
}

// `harness models | head` closes the output early, which is not an error.
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code !== "EPIPE") throw error;
  process.exit(0);
});

process.exitCode = await main();
