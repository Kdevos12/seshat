# Journal

![The journal: a hash chain of events, invariants checked before a write, projections rebuilt, resume and memory across runs](images/journal.svg)

Every fact the harness learns is an event appended to a run's journal. The journal is the only
source of truth; the SQLite projection is a view of it and can be deleted at any time.

A run directory holds:

| File | Content |
|---|---|
| `journal.jsonl` | One event per line, in canonical JSON. |
| `journal.jsonl.lock` | The pid of the process that writes the journal. |
| `projection.sqlite` | Queryable view, rebuilt from the journal when it does not match. |
| `blobs/` | The content-addressed store of the run ([Blobs](#blobs)). |

A run of the M0 loop adds its configuration, transcripts, proofs and report
([m0-loop.md](m0-loop.md#the-run-directory)).

## Events

Each line is an envelope (`packages/core/src/events.ts`):

| Field | Meaning |
|---|---|
| `v` | Format version, 1. |
| `seq` | Position in the journal, from 0. |
| `id` | Event id, `evt_` plus a ULID. |
| `ts` | ISO 8601 time of the append. |
| `run` | Run id. |
| `actor` | Who produced the fact: `orchestrator`, `prover:<id>`, `validator`, a capability id. |
| `user` | Optional. The person on whose behalf the fact was produced, when several people share a run (`Journal.open(dir, run, {user})`, or `emit(..., {user})` for one event). Absent in a journal of one user: an event without it hashes exactly as it did before the field existed. It is a label, not a credential: trust is carried by `actor` (`human:NAME`), and a name of `user` is 1 to 64 letters, digits, dots, underscores and dashes. |
| `type`, `data` | The fact. |
| `prev` | Hash of the previous event, empty for the first. |
| `hash` | sha256 of the canonical JSON of the envelope without `hash`. |

Canonical JSON sorts object keys and drops undefined values, so equal values always hash the same.
Changing, removing or reordering an event breaks the chain, and the journal refuses to open.

Event types:

| Type | Data |
|---|---|
| `run.started` | `runId`, `benchId`, `problems`, `host`, `config`, `horizon?`, `human?`, `codeRev?` (`horizon` and `human` are the run's two axes, [runs.md](runs.md#the-two-axes); a journal written before them has neither, and `config.limits` still records `turns`, the old name of `steps`) |
| `run.finished` | `runId`, `attempted`, `solved`, `refuted?`, `candidates`, `usd`, `stopped?` |
| `run.resumed` | `runId`, `resumption` (1, 2...), `tornTail?` (`action`, `bytes`, `sha256`), `spent` (`usd`, `inputTokens`, `outputTokens`), `interrupted` (`attempts`, `toolRuns`, `tasks`), `codeRev?` |
| `turn.deferred` | `runId`, `scope` (`turn` or `session`), `turn?`, `problemId?`, `prover?`, `from`, `nextStart`, `until`, `bounded`: the run waits for off-peak hours before starting this ([human.md](human.md#off-peak)) |
| `turn.started` | `runId`, `turn` (1, 2...), `limit` (`tokens?`, `usd?`, `minutes?`), `source`, `startSpend` (`usd`, `inputTokens`, `outputTokens`), `at?` (the instant it began, by the process's wall clock: a campaign's daily cap counts a turn on its day): a turn of a consortium run begins ([human.md](human.md)) |
| `turn.ended` | `runId`, `turn`, `reason` (`tokens`, `usd`, `minutes`, `impasse`, `settled`, `disagreement`, `interrupted`, `finished` or why the run stopped), `detail`, `spent` (`turn` and `run`: `usd`, `inputTokens`, `outputTokens`), `minutes`, `waiting` (problem ids), `breakpoint?` (`kind`, `problemId?`, `nodeId?`), `narrative?` (`hash?`, `rejected?`) |
| `campaign.started` | `runId`, `supervision` (1, 2...), `pid`, `usdPerDay?`, `until?`, `offPeak`, `resumed`: a campaign supervisor took up the run, written between turns ([campaign.md](campaign.md)) |
| `campaign.waiting` | `runId`, `reason` (`daily_cap` or `usage_limit`), `from`, `until`, `detail`: the campaign waits before its next turn, written before the wait begins |
| `campaign.mode_changed` | `runId`, `turn`, `mode` (`cold_restart` for an impasse; `specialise`, `test`, `construct`, `read` or `reformulate` for a plateau mode), `reason`, `problemId?`, `skipped?` (`mode`, `why`), `step?`: a turn of a campaign ended at an impasse or on a plateau and the next one changes mode ([campaign.md](campaign.md#plateau-modes)) |
| `campaign.dossier` | `runId`, `turn`, `added?` (`approach`, `why`, `evidence?`: items a reflection call proposed and code validated), `retired?` (`key`, `score`): the dead-end store changed between turns ([campaign.md](campaign.md#the-dossier)) |
| `campaign.stopped` | `runId`, `reason` (`settled`, `allowance`, `until`, `spiral`, `ended`, `aborted`), `detail`, `turns`, `usd`, `frontier?` (`score`, `entries`): the campaign is over; only `settled` is not a stop |
| `problem.registered` | `problemId`, `claimId`, `target`, `source` (`repo`, `rev`, `path`, `line?`), `domain`, `allowanceUsd?` (the cap the problem's ledger was opened with, recorded only under `budgetShare`) |
| `problem.finished` | `problemId`, `claimId`, `outcome`, `reason?`, `attempts`, `usd`, `durationMs` |
| `claim.created` | `claimId`, `statementId`, `statement`, `origin`, `status`, `gloss?`, `domain?`, `kind?` (`formal`, `informal`), `parentId?`, `header?` |
| `claim.status_changed` | `claimId`, `from`, `to`, `reason`, `attemptId?`, `validationId?` |
| `attempt.started` | `attemptId`, `claimId`, `prover`, `iteration`, `model`, `role?` (`prove`, `refute`, `explore`), `strategy?`, `subgoal?`, `taskId?`, `site?`, `provenance?`, `included?`, `withheld?`, `settings?`, `exploration?` |
| `attempt.charged` | `attemptId`, `usd`, `inputTokens`, `outputTokens`, `cachedInputTokens?` (the part of `inputTokens` read from the provider's prompt cache), `savedUsd?` (what that cache saved against the no-cache price), `offPeakUsd?` (the part of `usd` charged at the off-peak rate), `unchargedUsd?` (what pi-ai reported above the host's table), `outputUsd?` and `cacheReadUsd?` (of `usd`, the output tokens' dollars and the cache reads' at the prices that charged the response: the report's Loop section splits the dollars with them), `retry?` (`retry`, `error`, `delayMs`: the response was cut by a transient error and its request sent again, [m0-loop.md](m0-loop.md#transient-errors)): one model response of a session |
| `attempt.finished` | `attemptId`, `outcome`, `failureClass?`, `stoppedBy?`, `error?`, `durationMs`, `turns`, `retries?` (requests sent again after a transient error), `usd`, `inputTokens`, `outputTokens`, `cachedInputTokens?`, `savedUsd?`, `offPeakUsd?`, `checks?` (the Lean checks the session made), `holes?` (the open holes each check that Lean answered left, in order: a check refused before Lean, a timeout or a server error adds none (IS5); read by the report's Loop section), `toolTokens?` (the size, in tokens, of the tool declarations the session sent with every request: an upper bound by the packet's own rule, read by `harness ablate`), `strategy?`, `declaredStrategy?`, `premises?`, `failureDetail?`, `lastCheckClass?` (only with the budget in rounds: the class of the last check of a session that a round's slice cut, which is no failure, so `failureClass` stays absent; read only by the rotation's measure of Lean progress), `restart?` (`{ reason: schedule | stuck, class? }`: why a session ended as a cold restart, [runs.md](runs.md#restarts)), `previousAttemptCalls?` (the calls of a cold session to `previous_attempt`), `carry?` (`regions`, `lastCheck?`, `notes?`: blob hashes) |
| `tool_run.started` | `toolRunId`, `capability` (also a line's tool that is journaled: `expand` and `graph_query` of line M4, with `implementation` `line:M4`), `implementation`, `version` (for a Lean tool in a resolved environment, followed by `+env:NAME@` and the first 12 digits of the environment hash), `inputHash`, `timeoutMs?`, `attemptId?`, `scope?` |
| `tool_run.finished` | `toolRunId`, `outcome` (`ok`, `error`, `timeout`, `aborted`), `durationMs`, `outputHash?`, `summary?` |
| `lesson.recorded` | `attemptId`, `claimId`, `text`, `provenance?` |
| `validation.finished` | `validationId`, `claimId`, `attemptId?`, `method` (`repl`, `kernel_replay`), `verdict`, `reasons`, `axioms`, `submissionHash`, `negation?`, `problemId?` |
| `edge.added` | `edgeId`, `kind`, `from`, `to` (a list), `status`, `attemptId?`, `toolRunId?`, `validationId?`, `note?`, `link?` (`name`, `statement`) |
| `edge.status_changed` | `edgeId`, `from`, `to`, `reason`, `validationId?` |
| `node.recorded` | `nodeId`, `kind`, `claimId?`, `data` (JSON), `provenance?` |
| `node.updated` | `nodeId`, `patch` (a JSON merge patch), `reason` |
| `model_call.finished` | `modelCallId`, `line`, `problemId?`, `attemptId?`, `model`, `outcome` (`ok`, `error`, `aborted`), `site?`, `requestHash`, `responseHash?`, `error?`, `durationMs`, `usd`, `inputTokens`, `outputTokens`, `cachedInputTokens?`, `savedUsd?`, `offPeakUsd?`, `role?`, `settings?`, `escalation?` (a run with `RunConfig.roles`: [models-setup.md](models-setup.md#roles-a-model-and-settings-for-each-place-a-model-is-called-ca15-ca23)), `depth?` (the DP7 depth of a call made at 1 or more: a hole's local redraft's `planner` call, or a session on a redraft's hole; absent at depth 0; plan change MM1, [models-setup.md](models-setup.md#roles-a-model-and-settings-for-each-place-a-model-is-called-ca15-ca23)) |
| `task.created` | `taskId`, `kind`, `problemId?`, `claimId?`, `edgeId?`, `dependsOn`, `owner?`, `acceptance`, `budget` (`usd?`, `sessions?`, `turns?`: the bound of a session in model responses, for M12's hole sessions), `parentTaskId?`, `proposedBy?`, `title?` |
| `task.assigned` | `taskId`, `owner`, `reason` |
| `task.status_changed` | `taskId`, `from`, `to`, `reason`, `blockedBy?` |
| `task.routed` | `taskId`, `action`, `signal` (`type`, `value`), `reason`, `attemptId?`, `nodeId?` |
| `ladder.escalated` | `problemId`, `from`, `to`, `lines`, `threshold`, `sinceProgressUsd`, `budgetUsd`, `reason` |
| `memory.epoch_opened` | `epoch`, `reason`, `changes` (`field`, `from`, `to`), `provenance` |
| `decision.made` | `decisionId`, `key`, `line`, `problemId`, `claimId?`, `site`, `backend`, `requested`, `fallback?`, `model`, `type`, `labels`, `requestHash`, `stateHash`, `answer`, `probabilities`, `costUsd`, `modelCallIds`, `toolRunId?` |
| `budget.gated` | `problemId`, `site` (`wave`, `session`, `task`, `judge`), `action` (`launch`, `probe`, `skip`, `widen`), `by` (`rule`, `floor`, `probe`, `progress`, `decide`, `memory`), `estimateUsd`, `remainingUsd`, `budgetUsd`, `share`, `pSuccess?`, `thresholdUsd?`, `rung`, `exploration`, `progress?` (a `progress` row of a session is a `long` problem's: launched with true, stopped with false; a `progress` row of a wave is a skip with false, or, under `longProof`, a widening with true), `prover?`, `session?`, `taskId?`, `decisionId?`, `reason` |
| `statement.signed` | `source` (`prose`, `lean`), `prose?`, `statement`, `statementId`, `problemId`, `model?`, `formalization?` (`requestHash`, `responseHash`, `usd`, `inputTokens`, `outputTokens`), `testLemmas?` (`result`, `tried`, `failedAt?`, `note?`), `trivial?` (`by`): a person signed the Lean statement a run works on, as the first event after `run.started` ([quickstart.md](quickstart.md#harness-solve)). Written by `human:NAME` only; it changes no claim |
| `intake.consented` | `problemId`, `allowed`, `via` (`asked`, `flag`, `bench`, `private`, `default`): whether the statement may go to third parties for the intake step ([literature.md](literature.md#third-parties)). `asked` and `flag` are a person's answer (`human:NAME`); the others are the orchestrator's. `private` never allows. It changes no claim |
| `intake.finished` | `problemId`, `claimId`, `state` (`done`, `skipped`), `reason?`, `queries` (`{form, query}`), `hits`, `kept`, `dropped` (`{backend, url, title, why}`), `settled`, `usd`, `capUsd`, `modelCallId?`: the intake step of a problem, before any paid session; the hits are `literature` nodes. Orchestrator only; it changes no claim |
| `budget.round` | `round`, `capUsd`, `runUsd`, `problems` (in the order the slices are given), `marks?` (where each problem stood at the round's start), `resumed?` (the parked problems it takes up again) |
| `problem.parked` | `problemId`, `round`, `usd`, `capUsd`, `reason` |
| `impasse.detected` | `problemId`, `claimId?`, `kind` (`false_target`, `self_check`, `ill_posed_hole`, `oscillation`, `refused_checks`, `plateau`, `missing_library`, `gate_override`, `fidelity`), `evidence` (short lines, at least one), `action` (`redirect`, `redraft`, `stop_session`, `stop_problem`, `ask`): evidence that a problem's path is dead and the action the policy table gave it, once per problem, kind and claim ([scheduler.md](scheduler.md#impasses)). Orchestrator only; a scheduling decision that changes no claim |
| `child.started` | `childId`, `kind` (`CHILD_KINDS`: `probe`, `prover`, `hole`, `informal`, `planner`, `program_search`, `variant`), `goal` (`claimId?`, `need?`), `problemId?`, `parentChildId?`, `capUsd?`, `capTokens?`, `tools`, `output`, `resumeKey`: a delegated piece of work began through `runChild` ([runs.md](runs.md#children)). Orchestrator only; it changes no claim |
| `child.finished` | `childId`, `resumeKey`, `status` (`done`, `failed`, `stopped`), `usd`, `inputTokens`, `outputTokens`, `reason?`: a `done` child is skipped by a resume; a `stopped` or `failed` one is run again. Orchestrator only |
| `pack.installed` | `name`, `version`, `hash`, `trust` (`evidence`, `computed`), `capabilities`, `skills`, `heuristics` (the ids of its heuristic cards, optional), `programs`, `source` |
| `pack.removed` | `name`, `version`, `hash` |

A claim's `statement` is in signature form: the binders, then `:` and the type, as between a
theorem's name and its `:=` (`(n : ℕ) : n + 0 = n`). Its `header` holds the imports, `open`s and
definitions the statement needs, so that any claim, not only a problem's target, can be written as
a file for the validator. An `informal` claim's statement is prose. `parentId` names the claim it
was derived from (a variant, a subgoal, a part).

An attempt's `role` says what it is for: prove the claim (the default), refute it (prove its
negation), or explore it. `strategy` on `attempt.started` is the strategy it was given or declared;
on `attempt.finished`, the strategy classified from what it submitted, with the `premises` (the
names the final proof uses) and a short `failureDetail`. `declaredStrategy` on `attempt.finished` is
the strategy the model declared in its last `lean_check` that gave one; it replaces, in the
projection, the one given at the start. A validation with `negation: true` checked
a proof of the claim's negation: a refutation.

Edges and nodes are the memory's other records. An edge goes from a claim or node to one target, or
to several for `decomposes_into`; its kinds are `implies`, `equiv`, `special_case_of`,
`strengthens`, `negation_of`, `decomposes_into`, `uses`, `refuted_by`, `derived_from`, `cites`,
`instance_of`. Its `link` names the Lean lemma that makes it true, for the kinds a lemma can check
(all but `uses`, `derived_from` and `cites`). A node is a record of any other kind (a lemma, a
lesson, a fingerprint...): its `kind` is a short lowercase word, its `data` belongs to the package
that owns the kind, and each `node.updated` applies a JSON merge patch (RFC 7386) to it. Line M11 with the option `graphs` writes two kinds, both additive ([models.md](models.md#statements-about-graphs)): `graph_hit` (a graph a program called a counterexample, its certificate's blob hash, `confirmation` `confirmed` or `unconfirmed` and, for the latter, the class of Lean's error) and `graph_search` (what a search covered: its filters, the battery's size and digest, the program's hash, the seed and bounds of a local search, the outcome `none_found`, `incomplete`, `hit`, `not_run`, `failed` (the search threw: `reason`) or `cut`, a one-line `summary` and `final`, which says whether a resumed process does more; evidence, never a status). A `graph_hit` that was not sent to Lean because the graph was too large has the error class `too_large`.

A `model_call.finished` records a one-shot model call a mechanism made outside a prover session
(a line's `llm`, [lines.md](lines.md#llm)), with its cost; its request and response are blobs. Its
`site` says where the call was made ([ledger.md](ledger.md#sites)).

`turn.started` and `turn.ended` bracket the turns of a consortium run ([human.md](human.md#turns)): the
orchestrator alone writes them, one turn is open at a time, and a turn that was cut without its end is
closed by the next process (`reason: "interrupted"`). A run that is paused after `turn.ended` has no
`run.finished`: the report reads it as paused, not finished. The research team's answers are
`node.recorded` (kinds `hint` and `steer`) and `edge.status_changed` (`human_signed`) events whose actor
is `human:NAME`.

The task events (`task.*`) are the ledger's ([ledger.md](ledger.md)): the work of a run, as tasks
that point at claims and edges. Only the orchestrator writes them. `ladder.escalated` is a problem's move up the
escalation ladder ([scheduler.md](scheduler.md)); the journal checks that the spend since the last Lean progress reaches the threshold. `budget.gated` is the answer of the budget gate before a paid launch (the journal recomputes a `rule` row, checks a `floor` row's draw against its fraction and its estimate against the threshold, and a `decide` row against the `decision.made` it names) ([scheduler.md](scheduler.md#the-budget-gate)); only the
orchestrator writes it, and the journal checks that the threshold is the share of what is left times the chance of success, that a launch
over the threshold was the exploration floor's, and that a wave widens only after Lean progress. `attempt.charged` is one model
response of a session, so that the cost of a session that was cut is not lost; `run.resumed` marks
the run's continuation after a crash, and is followed by the orchestrator's closing of what the
process left open: the sessions with no end (`attempt.finished`, `aborted`, `stoppedBy: "interrupted"`),
the tool runs with no end (`aborted`) and the tasks that were `running` (back to `ready`)
([ledger.md](ledger.md#resume)). A validation's `problemId` is
the problem whose workbench made the check, which is the problem that certifies what it made a
candidate.

The learned, unverified records carry a `provenance` stamp (`modelId`, `promptVersion`, `mathlibRev`,
`harnessVersion`, `budgetClass`, `createdAt`): an attempt, a lesson and a node a mechanism learned
from outcomes. `included` and `withheld` on an attempt are the unverified memory items a line drew into
the session and the ones the draw left out ([memory.md](memory.md#randomized-inclusion)). `settings` are what a line sampled
for the session (`temperature`, `thinking`, `directive`, `mode`; absent: the run's own) and `exploration` says whether the
exploration floor drew its strategy ([fleet.md](fleet.md#sampled-settings)). The projection also keeps, for each attempt, how
many runs before the current one it was made in (`runs_ago`: 0 for this run, 1 for the last run of the `memoryFrom` chain...),
which the fleet's discount reads.
`memory.epoch_opened` opens the memory's next epoch, with the reason and what changed
([memory.md](memory.md#provenance-and-epochs)); only the orchestrator writes it.
`decision.made` records a typed decision of `decide` ([decide.md](decide.md)): who answered and who was asked,
the full distribution and the answer, with the model calls and the tool run that paid for it; only the
orchestrator writes it, and it changes no claim. The projection keeps it in `decisions` (by problem and
`key`, so that a question asked again is answered from it) and does not carry it into a run that starts on
this journal (`--memory-from`).

`run.started` may carry `memoryFrom` (`path`, `relative?`, `runId`, `lastHash`, `events`): the earlier run
this one starts on. `relative` is its directory relative to the new run's, tried first so that a lineage
whose directories moved together still reads; `path` is the absolute one it falls back to. The projection replays that journal before this one, and the run is refused when the
journal no longer ends at `lastHash` ([memory.md](memory.md#memory-across-runs)).

`run.started`'s `config` may carry `longProof` (`RunConfig.longProof`, as given: `triageUsd`, `dryChecks`, `draft`, `drafts`, `freeze`, `depth`; optional, absent without it), which a resumed run reads back so that the `long` triage class, the gate that follows the frontier, the battery that M12's draft uses and the depth of its local redraft are what they were. It may also carry `leanSearch: true` and `private: true` (`RunConfig.leanSearch`, `RunConfig.private`; optional, present only when
on, so that a run without them records what it always did). The search that `leanSearch` makes after a check adds no event: each search is a tool
run of `lean.search` and each verification of its hits a tool run of `lean.check`, both by the actor `lean.search` and with no `attemptId`
([lean.md](lean.md#search-pushed-by-the-harness)). A hit is not a claim and changes no status.

Mechanisms write claims, edges and nodes through the memory store ([memory.md](memory.md)).

Attempt outcomes: `valid`, `invalid`, `no_submission`, `budget_exhausted`, `aborted`, `error`.
Problem outcomes: `proved`, `refuted`, `candidate`, `unsolved`, `skipped`, `aborted`, `error`. Why a session
ended (`stoppedBy`), why a run stopped early (`stopped`) and what each outcome means are in
[m0-loop.md](m0-loop.md).

Tool runs are written by the capability registry ([capabilities.md](capabilities.md#calls)). A
tool run is `aborted` when its caller gave up (a budget ran out, a run was stopped), which is not
a failure of the tool. Its `summary` holds the output paths the manifest names, or the error. The
tool runs of a stateful capability carry their `scope`: the calls with the same scope share state
(the variables of a SageMath session), in the journal's order.

### Consolidation nodes

Four node kinds are written by the consolidation pass alone, as the actor `consolidation` (the journal refuses them from any other actor, and
refuses a `node.updated` on them from any actor but `consolidation` and `orchestrator`, which switches a page off): `consolidation_card`
(`passId`, `problemId`, `target`, `card`, `text`), `consolidation_page` (`passId`, `problemId`, `text`, `sentences`, `dropped`, `modelCallId`,
`usd`, `active`, `supersedes?`, `deactivated?`), `consolidation_pass` (a problem's step: `status` `page`, `no_page`, `skipped_budget`, `failed` or
`no_model`, with its counts) and `consolidation_lesson` (a lesson `merged` or `flagged`). Pages and cards carry the provenance stamp. The model call
is a `model_call.finished` at the site `consolidation.page`. Optional fields added to the data of a `lesson` node: `mergedInto`, `flagged`. Optional
field of a consortium run's configuration: `consolidation`; of a run's: `consolidation`. See [consolidation.md](consolidation.md).

## Writing

`Journal.emit(type, data, actor)` is the only way to write. It checks the invariants against the
projection, appends the event, then updates the projection. Appends are synchronous, so their
order is the program's order. With `durable: true`, each append is followed by an fsync.

One process writes a journal at a time. The lock file holds the writer's pid; a lock left by a
process that no longer exists is taken over.

A crash during an append can leave a last line that is not a whole event. Reading tolerates it,
and opening for writing deals with it, so the next append starts on a fresh line: a fragment is cut
off, and the events before it, a prefix of the journal, still verify; a line that is a whole event
whose hash and place in the chain verify, and lacks only its newline, is kept. `EventLog.recovered`
says which, with the number of bytes and the sha256 of those bytes as they were on disk, and a resumed run writes it into
`run.resumed`. A caller that may still refuse to go on opens with `deferRepair: true`: the open reads
the journal and reports in `recovered` what the repair will do, writes nothing, and `append` refuses
until `repair()` has made the repair (a resume does that as its first write). A malformed line
anywhere else is corruption, and the journal refuses to open.

## Invariants

`emit` refuses an event, and writes nothing, when:

- a claim, attempt, tool run, validation, edge, node or model call id is created twice, or a
  problem is registered twice; claims and nodes share one space of ids, since edges name both;
- an event names a claim, attempt, tool run, validation, edge, node or problem that does not exist
  (a claim's parent, an edge's ends and provenance, a node's claim, a model call's problem);
- an attempt, tool run or problem finishes twice, or finishes without having started (or been
  registered);
- a problem finishes with a claim other than its own;
- a claim is created in a status other than `open`;
- a status change's `from` is not the claim's current status, or the transition is not allowed
  ([trust.md](trust.md#claim-statuses));
- a claim becomes `computed` without a valid validation of that claim (a proof of the claim, not of
  its negation), `proved` without a certified validation of that claim, or `refuted` without a
  certified validation of its negation ([trust.md](trust.md#the-journal-enforces-it));
- an edge has an unknown kind or status, no target, several targets when it is not a
  `decomposes_into`, a target twice, itself as a target, or a `link` on a kind no lemma checks;
- an edge status change's `from` is not the edge's current status, or `to` is the same;
- an edge is added with the status `human_signed`, or changes to it, and its actor is not `human:NAME` (a signature is a person's);
- an edge becomes `lean_checked` (when it is added or later) without a link lemma and a valid
  validation of a claim whose statement is the link's ([trust.md](trust.md#edges));
- a node kind is not a lowercase word (`[a-z][a-z0-9_]*`, at most 32 characters), or is `hint` or `steer`
  and its actor is not `human:NAME` (the research team's answers are a person's, [human.md](human.md)); a `node.updated`
  names a `hint` or a `steer` (nobody edits one, whoever asks: a person who changes their mind writes a new one);
- a site is not made of dot-separated lowercase words (`graph.attempt`);
- an attempt is charged after it finished, or for an amount that is not a non-negative number;
- a task event comes from another actor than the orchestrator, or breaks a rule of the ledger
  ([ledger.md](ledger.md#what-the-journal-enforces)): transitions, dependencies, owner, blockers, the
  acceptance criterion of a `done` task, the way back from `running`, an attempt for a task that is
  not running;
- a resumption is not the next number;
- a turn event comes from another actor than the orchestrator, a turn begins while the one before is open or with a number that is not the next, a turn ends that is not the open one or with no reason, or a turn limit is not a positive number ([human.md](human.md#turns));
- a provenance is not a stamp of six non-empty fields; an attempt's `included` and `withheld` are not lists
  of item ids, or name an id twice;
- `memory.epoch_opened` comes from another actor than the orchestrator, is not the epoch after the
  current one, or has no reason, no change that opens an epoch, or no provenance;
- `decision.made` comes from another actor than the orchestrator, names a site that may not use `decide` (the
  forbidden list, or a site off the list of [decide.md](decide.md#where-it-may-be-used)) or a question type the
  site does not ask, repeats a question the problem already holds, falls back with no reason, or has a
  distribution that is not over its labels, not from 0 to 1 or not summing to 1, or an answer outside them;
- a pack event comes from another actor than the orchestrator, or has a name that is not lowercase letters, digits and
  hyphens, no version, or a hash that is not a sha256 ([packs.md](packs.md)); a pack event touches no claim;
- a claim status or an edge cites a validation of an earlier run recorded in another Lean environment:
  such a validation counts for nothing here ([memory.md](memory.md#memory-across-runs)).

## Projection

Tables: `epochs` and `attempt_items` (which memory items each attempt was shown or denied), `problems` (with their outcome once finished), `claims` (indexed by statement id and by
parent), `attempts` (with `stopped_by` and `error`, the strategies, premises and failure detail),
`tool_runs`, `lessons`, `validations`, `edges` with `edge_targets` (one row per target, in order,
indexed by target), `nodes` (their data with every patch applied), `model_calls`, `tasks`,
`task_routes`, `resumptions`, and `meta`, which records the seq and hash of the last applied event.
An attempt row also holds its task, its site, the sum of its charges and its carry. JSON columns hold canonical JSON, so rebuilding
from the journal gives the same rows.

Queries: `claim`, `claimsByStatement`, `problem(s)`, `attempt(s)`, `toolRun(s)`, `lessons`,
`validation(s)`, `edge`, `edges({from?, to?, kinds?, statuses?})`, `node`, `nodes(kind, claimId?)`,
`modelCall`, `task`, `tasks({problemId?, claimId?, owner?, statuses?, kinds?})`, `taskRoutes`,
`resumptions`, `attemptsOfTask`, `openAttempts`, `openToolRuns`, `validationsOfProblem`, `modelCallsOfProblem`, `claimsWithAttempts`, and the
spend: `taskSpend`, `problemSpend`, `totalSpend` and `spendBySite`. `edges({to})` looks the edges up in `edge_targets_by_to` and then by key, and never
scans the edges (a test reads the query plan): `equivalents` and the graph queries call it.

Applying an event is idempotent: an event at or below the last applied seq is skipped, and each
event is applied in one transaction. When a journal is opened, a projection that lags is caught
up. A projection that is ahead of the journal, or whose last hash differs from the journal's
event at that seq, belongs to another journal: it is deleted and rebuilt. So is a projection
written by another version of the tables: `PROJECTION_VERSION` (now 9) is kept in SQLite's
`user_version`.

A run that starts on earlier journals (`Journal.open(dir, run, {memory})`, which a journal that has
events reads from its own `run.started`) has its projection built on them: `attachChain` replays them
before the run's own events, with negative seqs (the last is -1), so the run's own seqs are what they
would be without a chain. Of an earlier journal the projection keeps the claims, attempts, tool runs,
lessons, validations, edges, nodes and epochs; its problems, tasks, resumptions and model calls are that
run's own and are left out, so its spend, its open attempts and its problem outcomes are not this run's
(`totalSpend`, `openAttempts`, `claimsWithAttempts` and `runSummary` count rows with a seq of 0 or more).
A journal recorded in another Lean environment keeps no status: its claims stay `open` and its edges
`proposed`, with the status it recorded in `earlier_status`, and its validations have `carried = 0`
(`validation` and `validations` do not return them; `earlierValidation(s)` do). `memorySummary()` counts
what came from the chain. A projection built on another chain (`chainHash`) is rebuilt. `runSummary()`
counts a claim that carried `proved` for a problem only when that problem's own certification is in this
journal.

`runSummary()` gives the number of problems, `solved` (claim `proved`), `refuted` (claim
`refuted`), `candidates` (claim `computed`), attempts, cost in dollars and tokens: the attempts'
and the model calls'. An attempt that never finished counts at the sum of its charges. The three counts are the claims': a problem is counted when its claim has the
status, whoever settled it, so two problems that share a claim count twice, and a claim whose proof
the kernel rejected is a candidate while its problem is `unsolved`. They are not the problems'
outcomes (`problem.finished`, and the report, which counts those).

## Blobs

`BlobStore(dir, readFrom?)` keeps texts by their sha256, in `dir/<first two hex digits>/<hash>`: `put(text)`
returns the hash, `putJson(value)` stores the canonical JSON and returns `hashJson(value)`, and
`get` checks that the content still matches its name. A blob is written to a temporary file and
then renamed, so no one ever reads half a blob. `readFrom` lists the blob directories of the earlier runs a run
starts on: `get` and `has` look in `dir` first and then in those, and nothing is ever written to them.

The events carry hashes, and the blobs hold what they name: the files provers submitted
(`submissionHash`) and, when the registry is given the store, the input and output of every tool
run (`inputHash`, `outputHash`).

## Statement ids

`statementIdV0` hashes a statement's text with comments removed and whitespace collapsed
(`st0_` prefix). Given the header the statement is read under (the imports, `open`s and definitions
before it), it hashes the header, normalized the same way, with the statement: the same text under
another header has another id, and a header with nothing in it counts as none. A statement with no
header has the hash of its text alone, which is the id the bench gives each problem. It catches
textual duplicates only: statements that differ in the name of a bound variable, in notation or by
an unfolding get different ids. P0b replaces it with a hash of the elaborated, normalized Lean
term (`st1_` prefix); ids of different versions never compare equal.

The `accepted_lemmas` node (written by the prover once per session, with the state card or the frontier on, or when M12 locked lemmas into the file) has `attemptId`, `names` (the `aux_` lemmas of the last check Lean accepted) and, under `longProof`, optional `lemmas`: `[{name, statementId, proofHash}]`, the lemmas locked into the file since the session before (`proofHash`: the blob of the lemma's Lean text), with `problemId`, the problem whose file holds them (a node written at `afterProblem` for lemmas locked after the last session ends). A resumed run locks them again from it, and M3 reads its candidates from it ([scheduler.md](scheduler.md#long-proofs-the-have-sketch-and-its-lifter-plan-changes-lp2-dp1-to-dp3)).

Memory node kinds M12 adds with blueprints (additive, [scheduler.md](scheduler.md#verdicts-plan-change-ca11)): `m12_preflight`, `hole_verdict` (`verdict`, `claimId`, `sessionId`, `negationValidated?`, and for `too_hard` `reason?`: `turns`, `budget` or `model_said`; `m12_session` carries the same) and `suspect_false` (`checked: false`); `m12_sketch` and `m12_session` gain optional fields (`m12_sketch`: `dropped`, the holes of a blueprint left out because nothing reaches the target; `editsOutsideRegions` and `leanHoles`, the check's flags; `m12_session`: `best` `{ state, errors, sorries }`, the blob of `{aux, proof}` of the best checked state of a hole session that ended as `oscillation`, and `card`, the id of the heuristic card the session had, plan change IS4, [scheduler.md](scheduler.md#a-session-that-oscillates-plan-change-is4)). Hole sessions' responses are `model_call.finished` events at the site `scheduler.hole`. With `RunConfig.externalAgent` (EA3, [scheduler.md](scheduler.md#an-external-coding-agent-at-the-maximum-depth-plan-change-ea3)), the coding agent's session on a hole is an `m12_session` with `external` (`agent`, `transport`, `rounds`, `usage?` `{usd, tokens?}`, `unmetered?`, `reason?`), its cost a `model_call.finished` at the site `scheduler.external` (model `external/<agent>`), and `run.started`'s `config.externalAgent` records the agent, the transport, the caps and the names of its variables, never its command, sandbox or values.
