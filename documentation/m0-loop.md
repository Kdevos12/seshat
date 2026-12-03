# The M0 loop

![A prover in fresh sessions: what carries over through the journal, and what a session sends the model (lean_edit, masked old checks, bounded checks)](images/sessions.svg)

M0 is the baseline that every later mechanism has to beat at equal budget: agent (A) of
AlphaProof Nexus, rebuilt on pi. For each problem, independent provers work on a Lean sketch of
the theorem, each in a Ralph loop: a session is a fresh model context, and only the file as the
prover left it and its notes go from one session to the next. Provers share nothing else. The
first proof that passes the fast check makes the claim a candidate and stops the problem's other
provers; the certifier then decides whether the claim is `proved` ([certifier.md](certifier.md)).

The code is in `packages/orchestrator/src`:

| Module | Role |
|---|---|
| `run.ts` | `runBench`: a run over a list of bench problems, its configuration and the problems' outcomes; `resumeBench`: the continuation of a run whose process ended. |
| `resume.ts` | What a resumed run reads from its journal and takes up: the recorded run and its compatibility checks, the problems that were cut, the candidate and the provers' carry ([ledger.md](ledger.md#resume)). |
| `problem.ts` | `loadProblem`, and the `Workbench`: the sketch, the checks, the candidate and its certification, for one claim or its negation. |
| `prover.ts` | `runProver`: one prover's loop of sessions. |
| `prover-tasks.ts` | The ledger's tasks of M0: one `prove` task per prover, and how each ends ([ledger.md](ledger.md#what-m0-records)). |
| `session.ts` | `runSession`: one pi agent with the `lean_check` tool and the run's other tools, and its limits. |
| `tools.ts` | The other tools: `direct` capabilities as tools of a session, and their bindings (`lean.lsp`). |
| `prompt.ts` | The prompts, versioned. |
| `feedback.ts` | What a check says to the prover, and the failure class of a check. |
| `budget.ts` | Ledgers of dollars and tokens. |
| `report.ts` | The report of a run, built from its journal alone. |
| `cli.ts` | `harness models`, `harness run` (and `harness run --resume`), `harness report`, `harness hint`, `sign`, `steer` and `resume`, with the other commands. |
| `lines.ts` | The lines a run can enable, by id; none is implemented yet ([lines.md](lines.md)). |
| `line-runtime.ts` | The enabled lines of a run: their contexts, and their hooks at each point of a problem, a prover and a session. |
| `llm.ts` | The lines' one-shot model calls, charged and recorded. |
| `turns.ts`, `consortium.ts`, `breakpoints.ts`, `account.ts`, `team.ts`, `team-command.ts` | Consortium mode: turns that end at a limit or a breakpoint, the account of each, and the team's answers ([human.md](human.md)). |
| `validate.ts` | The lines' `validate`: proofs of any claim, or of its negation, through the validator; and the certification of what they submitted. |

## A run

`runBench(options)`:

1. Checks the configuration and the lines it enables ([lines.md](lines.md)), finds the model and
   its provider's credentials, and refuses a run directory that already holds a journal. It builds the host's registry, then checks the tools
   given with `--tool` and pins each to an implementation that answers
   ([other tools](#other-tools)). A failure here is a `RunSetupError`: no event is written, and a
   directory created for the run is removed.
2. Opens the journal and the blob store, writes `config.json` and records `run.started`. The
   configuration recorded there fixes what the run does: how the problems were chosen and the hash
   of their list, the model and its thinking level, the provers, sessions, limits, notes length,
   budgets and concurrency, the other tools with their implementations and versions, the bench's
   hash and source, the registry's hash (manifests and host profile), the prompts' version and
   hash, the validation policy, the Lean environment (`leanEnv`: its name and hash, null when it is not
   resolved; [lean-env.md](lean-env.md#in-a-run)), the certifier (`RunOptions.certifier`, or else the host's
   `lean.certify`, if its profile lists one; the run logs which, or that there is none, and when the
   host's cannot be made at all, such as without a sandbox command, logs that it is unavailable and
   records the reason as `certifierUnavailable`), the code
   revision, and the enabled lines with their
   options (only when there are some, so that an M0 run records what it always did).
3. Works on the problems in order, `concurrency` at a time.
4. Records `run.finished`, then writes `report.md` and `report.json`. `RESULT.md` is rewritten at each certified result and at each stop, and a last time when the process ends, a crash included ([quickstart.md](quickstart.md#resultmd)).

With `--human` or a turn limit (consortium mode, [human.md](human.md)) the run also records `turn.started`
before the work, and the work can end early, at the turn's limit or at a breakpoint: no session, problem
or model call starts after that, the sessions in flight stop after their response with `stoppedBy: "turn"`,
and the run records `turn.ended`, writes the account `turns/1/report.md` and exits **without** `run.finished`:
the run is paused, and `harness resume` goes on. The configuration is recorded (`consortium`) only in such a run.

The run stops before its last problem when it is aborted (`aborted`), when its budget runs out
(`budget_exhausted`), when Lean cannot be reached (`lean_unavailable`), when the Lean server cannot import the libraries of the environment that line M17 puts the run in
(`lean_environment`; a run in an environment through the host's `LEAN_ENV` alone is not probed: [lean-env.md](lean-env.md#line-m17-a-run-in-an-extended-environment)), or after three problems in
a row ended with a harness error (`errors`), or at once when the model provider refuses a request for good (`provider_refused`: a status 401, 402 or 403, an empty balance, a key it does not accept; a 429, a 5xx or a timeout is not one). The reason is in `run.finished`; `RunResult.providerRefusal` carries the provider's text.

A run whose process ended without a `run.finished` (a kill, a crash, a usage limit) is continued by
`resumeBench`, from its journal and the run directory alone: it checks that what resumes is what
began the run, writes `run.resumed`, closes the sessions, tool runs and tasks that the process left
open, starts its budgets from what the journal says was spent, takes up the problems that were cut
where they stood (the candidate they had found, a certification that was recorded, each prover's
file, last check and notes), and then runs the problems that had not begun. What it refuses, what
it does with a certification that was cut, and what it does not restore are in
[ledger.md](ledger.md#resume).

## A problem

1. Records `claim.created` (status `open`) and `problem.registered`.
2. Reads the file from the checkout in plain-header form, checks it against the bench index, and
   cuts it into a sketch ([validator.md](validator.md#sketches)).
3. Checks the original file once, for the reference type of the statement.
4. Makes one `prove` task per prover in the task ledger ([ledger.md](ledger.md#what-m0-records)), then starts the provers in parallel, each starting its task. They share the problem's `Workbench` and its budget. A prover's task ends with the prover.
5. When a prover finds a candidate, writes its file to `proofs/` and, if there is a certifier,
   certifies it ([below](#certification)).
6. With lines, runs their `afterProblem`, then certifies what they submitted for other claims or
   for negations ([below](#certification)).
7. Cancels the tasks of the problem that have not ended, and records `problem.finished`: outcome, reason, attempts, cost and time.

| Outcome | When |
|---|---|
| `proved` | A certified proof settled the claim, which is `proved`: the problem's own candidate (a prover's, or a line's proof of the problem's claim). A claim that another problem proved does not make a problem `proved`, even when the two share the claim: the problem needs a certification of its own. |
| `refuted` | A certified proof of the negation, submitted by the problem's own lines, settled the claim, which is `refuted`. A prover never does this, since it works on the statement; a line that proves negations can (M2's twin, [graph.md](graph.md#the-twin)). A claim that another problem refuted does not make a problem `refuted`. |
| `candidate` | A proof passed the fast check, and the claim is not settled: there is no certifier, or it gave no answer (the time limit, a stop, no Lean project to run in, a Lean environment in which not even the reference compiles, a host profile with no sandbox for the certifier). The claim is `computed`, and the reason says why the certifier gave none. |
| `unsolved` | The budget ran out, every prover used its sessions, or the certifier rejected the candidate: the kernel refused a proof that the fast check accepted, so the problem has none. The claim stays `computed` and the reasons are in the `kernel_replay` validation. |
| `skipped` | The problem could not be set up: its file differs from the index, it cannot be cut into a sketch, or the original does not compile. |
| `aborted` | The run was stopped. |
| `error` | Lean could not be reached for the reference check, every prover kept failing, the harness failed, or a certified proof or refutation of the problem's claim contradicted the claim's status (a proof of a refuted claim, a refutation of a proved one). |

### Certification

A certifier answers a call with `certified` or `rejected`, or with no answer at all
([certifier.md](certifier.md#what-it-answers)). The run records the answer as a `kernel_replay`
validation of the claim, with `negation: true` for a refutation, and acts on it:

- `certified`: the claim becomes `proved` (a proof) or `refuted` (a proof of the negation), if it
  is still `open`, `computed` or `proved_informal`. A claim that another problem with the same
  statement has settled the same way keeps its status: the validation is recorded and nothing
  changes. A claim that was settled the other way is a contradiction (a proof of a refuted claim, or
  a refutation of a proved one): the validation stays as evidence and the status does not move. The
  problem that submitted it ends as `error` when the claim is its own, whether it was its provers'
  candidate or a refutation of its claim that its lines submitted, and the reason says so. When the
  claim is another one that its lines submitted a proof or a refutation for, the problem's outcome
  stands, the run's log says so and the reason notes it.
- `rejected`: nothing changes. The claim stays `computed` and the validation, which is `invalid`,
  holds the reasons. Nothing in the harness lowers a claim's status but `retractClaim`
  ([memory.md](memory.md#claims)), so a rejection does not send it back to `open`.
- no answer: no validation is recorded (it would say nothing about the proof) and the claim stays
  `computed`. The failure is the problem's reason when it was the problem's own candidate, and a
  line of the run's log otherwise. The registry's tool run of `lean.certify` records the call and
  how it ended.

A candidate is certified once in a run, whatever came of it, and a workbench keeps its first
candidate: the problem's own, and one for each other claim and each negation that lines submit
proofs for. If the certifier rejects a line's proof of a claim, its later proofs of that claim are
not certified in the run, so a line cannot make the run pay for one certification after another.
In a run that was resumed, the journal records one certification per candidate: the answer of one
that was recorded is used, and a call the interruption cut is made again ([ledger.md](ledger.md#certification)).
The problem whose submission made a candidate is the one that certifies it, when its own lines are
done: a problem's end does not certify what the lines of another problem, still working, have
submitted, and the time it takes is charged to the problem that submitted it.

What is certified, and when, for a problem:

1. The problem's own candidate, as soon as the provers are done, so that the lines'
   `afterProblem` see the claim `proved`.
2. After `afterProblem`, the candidates this problem's lines submitted through `validate` ([lines.md](lines.md#validate)):
   proofs of other claims, which become `proved`; proofs of negations, which make their claim
   `refuted`; and a proof of the problem's own claim found late. M2's composed proofs and its
   twin's proof and refutations are among them: they reach the certifier by the same path as a
   prover's candidate. One after the other, in the order their claims were first submitted for,
   and not once the run is stopped. Each is compared with the claim's reference file
   (`MemoryStore.referenceFor`): the problem's file for a problem's claim, and the file rebuilt
   from the claim's journaled statement and header for any other; a line cannot give a claim a
   file of its own ([memory.md](memory.md#reference-files)).

A problem's outcome comes from its own results only. It is `proved` when its own candidate was
certified. It is `refuted` when a refutation of its claim that its own lines submitted was
certified, after `afterProblem`, and the same holds for a proof of its claim that a line found late:
a problem that ended `unsolved` or `candidate` ends as `proved` or `refuted` then. The certification
of another problem's proof or refutation, even of a problem that shares its claim, does not move a
problem's outcome: it stays `unsolved` (or `candidate`) until its own provers or lines find
something, and the claim's status is the other problem's doing. `run.finished` counts the claims
instead ([journal.md](journal.md#projection)): a problem counts as solved, refuted or a
candidate when its claim has that status, so two problems that share a claim count twice, and a
claim whose proof the kernel refused stays `computed` and counts as a candidate while its problem
is `unsolved`. The report counts the outcomes.

A line that fails in `afterProblem` makes the problem an `error`, except that a proof, a refutation
or a candidate found stays found: the outcome is decided after the lines' submissions are certified,
and the failure goes into the reason.

Each problem has its own abort signal, aborted with a reason: `solved` (a prover found the
candidate), `budget` (the problem's or the run's budget ran out) or `stopped` (the run was stopped,
or a prover crashed). Aborting it ends every session of the problem at once, with the model
requests and the Lean checks in flight.

## A prover

A prover runs at most `sessions` sessions. Each session is an attempt in the journal
(`attempt.started` with its iteration, then `attempt.finished`), and its first message gives:

- the theorem's full name, and the session's number out of the maximum;
- the prover's notes from the previous session;
- the file with the regions of the prover's last check (at first, an empty AUX region and the
  original proof, usually `sorry`);
- what Lean said in that check.

Every model response of a session is also written as it is charged (`attempt.charged`), so that the
journal keeps what a session that never ended cost; and `attempt.finished` carries, as blob hashes,
what the next session starts from: the prover's regions, the text of its last check, its notes
(`carry`). A resumed run starts its budgets and its provers from these ([ledger.md](ledger.md#charges-and-carry)).

After each attempt the orchestrator takes the routing decisions about the prover's task: one for the
class of the attempt's failed check, one for each drift finding that stopped the session
([ledger.md](ledger.md#routing-decisions)). They are `task.routed` events, they change no status,
and the prover's next session starts as it always did.

The model's final message in a session becomes the prover's notes, cut at `notesChars`
characters, and is recorded as `lesson.recorded`. New notes replace the old ones; the system
prompt asks the prover to rewrite them in full and keep what still helps.

With `RunConfig.restarts` a prover does not carry its file and notes: each session after its first starts cold, from the original file and what the harness builds from the journal (the state card, the dead ends, the frontier), with a step limit from a schedule, and ends early when the same failure repeats; the notes of a session are still recorded and carried in the journal, and the session may read them on request ([runs.md](runs.md#restarts)).

A prover stops when it finds the candidate, when it has used its sessions, when the budget runs
out, when the problem is aborted, after two sessions in a row ended with an error (the model or
Lean could not be reached), or when a line's `beforeSession` stops it (`line`). With the budget in rounds ([scheduler.md](scheduler.md#the-budget-in-rounds)) a prover whose slice of the budget is spent pauses with `slice`: its task stays running and the problem asks for its next slice.

## A session

A session is a fresh pi `Agent` with the tool `lean_check(aux, proof)`, and the run's
[other tools](#other-tools) if it has any. When an enabled line classifies strategies (M1), the
tool also takes an optional `strategy`, one of the line's labels ([lines.md](lines.md#a-line)); M0
has no such argument. A check puts the two
regions into the file, keeps the file in the blob store, and runs the fast check under
`SKETCH_POLICY`, which lets `sorry` and `admit` reach Lean so that the goals of the holes come back
([validator.md](validator.md#holes)). Regions that contain marker lines are refused before Lean.

A run may bound its provers' checks (`RunConfig.checkTimeoutSec`, a number of seconds; the host profile's
`checkTimeoutSec` gives the value `harness solve` uses, [lean.md](lean.md#bounded-checks)). A check that passes
the bound answers "Lean did not finish within the time limit", which costs the session one turn instead of the validator's
300 seconds; the validator's own policy, the reference check and the certifier keep their limits. Absent, as in
`harness run`, the provers' checks run under the validator's policy as they always did.

A check of a file without holes that Lean answered is a validation, recorded as
`validation.finished` (method `repl`). The first valid one makes the claim `computed`, ends the
session and aborts the problem's other provers. A check with holes, a check that could not reach
Lean, and a check that was stopped say nothing about the proof and are not validations; their tool
runs are in the journal all the same.

A session ends for one of these reasons, recorded as `stoppedBy` in `attempt.finished`:

| `stoppedBy` | When | Attempt outcome |
|---|---|---|
| `model` | The model answered without calling a tool. | `invalid`, or `no_submission` if the session made no check |
| `turns` | The session reached `turns` model responses. | the same |
| `context` | The prompt of the last request reached `contextTokens` tokens. | the same |
| `budget` | The problem's or the run's budget ran out. | `budget_exhausted` |
| `solved` | One of its checks made the candidate. | `valid` |
| `aborted` | Another prover found the candidate, or the run was stopped. | `aborted` |
| `error` | A model request failed (after its retries, for a [transient error](#transient-errors)), Lean could not be reached three times in a row, or the harness failed during a check (or a line's hook in the session). | `error` |
| `line:<id>` | An enabled line's `afterCheck` stopped it ([lines.md](lines.md#the-hooks)); no notes are asked for. | `invalid` |
| `turn` | The consortium turn ended: the session stops after the response in flight, and no notes are asked for. The notes it had go on with a line that says where the turn cut the session ([human.md](human.md#turns)). | `aborted` |
| `interrupted` | The process ended in the middle of the session. Written by the orchestrator when the run is resumed, at the cost of the session's charges, with no carry ([ledger.md](ledger.md#resume)). | `aborted` |

When `turns` or `context` ends a session that is not the prover's last, one more request asks the
model for its notes (`WRAP_UP`). The tools stay declared, because providers need the definitions
of the tools that the history calls, but a `beforeToolCall` hook blocks any call.

For an `invalid` attempt, `failureClass` classifies its last check from Lean's messages: `refused`
(before Lean), `lean_unavailable`, `timeout`, `syntax`, `unknown_identifier`, `type_mismatch`,
`tactic_failed`, `unsolved_goals`, `restates_target` (an auxiliary lemma states the target again),
`holes`, `axioms` (an axiom outside the allowed ones), `statement_changed` or `other`
([the table](m1-identity-memory.md#failure-classes)). The classes are the same with or without
lines; the class `lean_error`, which stood for every error Lean reported, is gone. Only a run with M1 records
the typed `failureDetail` besides the class.

### Transient errors

A model response can be cut by the transport or the server rather than refused for its request:
the response body's stream closed in the middle (undici's `terminated`, which ended three of the
first four attempts of the first real run, two of them after ten minutes of work), a reset or
refused connection, `fetch failed`, a 5xx or a 429. pi-ai turns these into a response with
`stopReason: "error"`, and pi's agent ends the session on it; pi-ai's own retry (`maxRetries`)
only covers the request before its response starts streaming, and the harness leaves it at 0. So
the session's stream function (`retryingStream`, `src/retry.ts`) sends such a request again, with
the same context and options, so that the provider's prompt cache still answers its prefix: at
most 3 more times, after 2, 4 and 8 seconds (`REQUEST_RETRY`; the option `retry` of `runBench`,
`resumeBench` and the session sets another policy, and the tests' `demoRun` and `demoResume` use
`TEST_RETRY`, which sends again at once, unless a test gives its own). The events of the sends reach the agent as one response, and the cut response
is neither a turn nor in the history.

`isTransient` decides, on what the transport or the server says and nothing else: undici's
`terminated` and `fetch failed`, `socket hang up`, Node's socket error codes (`ECONNRESET`,
`ECONNREFUSED`, `EPIPE`, `ETIMEDOUT`...), the OpenAI SDK's `Connection error.` and `Request timed
out.`, a stream that ended before its last event, a provider's `Overloaded`, and an HTTP error
whose status is a 5xx, a 429 or a 408. The words are matched at the start of the message (the
socket codes as whole words), and a status only where pi-ai writes it, at the start. Every other
error ends the session as before: a 4xx (a bad request, a refused key, DeepSeek's `402
Insufficient Balance`), a context too long (`isContextOverflow`), a quota or billing limit even
with a 429 (pi-ai's `isRetryableAssistantError` refuses those), an abort, and an error of the
harness or of a test's model that merely says "timed out" or quotes a number. pi-ai's classifier
alone is too wide: it matches "timeout" or "500" anywhere in the text, and its first use here sent
again a test model's `timed out waiting for ...`, which made a test of M2 wait 2 + 4 + 8 seconds.

A request is not sent again once the problem is stopped or aborted, once the consortium turn is
over, or when the cut response's charge would leave the budget spent. This is asked before the
wait, every 100 ms during it and immediately before the send, so that a stop, the turn's end or a
spent budget ends the wait at once; the cut response is then the session's answer, charged as any
answer, and the session ends as it would have on it (`aborted`, `turn`, `budget`). When the
retries run out the session ends `error`, and its error says how many times the request was sent
(`terminated (the request was sent 4 times)`).

Each cut response whose request is sent again is charged when it is sent again, at what the provider reported of it
(a cut stream usually reports no usage, so often nothing: the tokens it streamed are not known), and
written as an `attempt.charged` with `retry` (`retry`, the send's number from 1; `error`, what cut
the response; `delayMs`, the wait before the send). `attempt.finished` counts the session's
`retries`, and its totals include the cut responses' charges. A session whose process ended
before it finished is closed at its charges, and counts each of them as a turn, a cut response's
too ([ledger.md](ledger.md#charges-and-carry)).
The report says how many requests were sent again, in how many attempts, and what the cut
responses cost (`retries` in `report.json`).

The one-shot model calls of the lines (`model_call.finished`) are not sent again: a call that a
transient error cut fails, and the line decides what to do, as before.

### The edit tool

The model rewrites its whole Lean file at every check, and output tokens were about 90% of the dollars of the first real runs. With
`RunConfig.editTool` the session also has `lean_edit(region, old, new)` (plan change CA5):

- `region` is `aux` or `proof`; it applies to the region **as last checked in this session** (the regions of the session's last
  `lean_check` or `lean_edit` call, whatever Lean said of them);
- exactly one occurrence of `old` must exist in it. With none the answer is `not found`, with several `found N times`, each with the region's
  current text; an empty `old` is refused the same way. Nothing is checked, nothing is counted and nothing is recorded: the answer is an
  error result, like a check the team vetoed;
- on success it runs **the same check** as `lean_check` with the regions that the edit made (the team's veto, the lines' guards and
  `afterCheck`, the workbench's check and its time limit), so the journal stores the full resulting submission exactly as a `lean_check`
  with those two regions would: the tool run, the blob, the validation and everything that reads them are unchanged;
- before any `lean_check` in the session it answers that there is nothing to edit (the file the session starts from is not a check).

`lean_check(aux, proof)` stays, for the first draft. The prover's system prompt gains a section, "Editing", that says so, only when the
option is on; without it the prompt is the merged prompt byte for byte, and the prompt hash in `run.started` is unchanged. The
option is off in `harness run` and on in `harness solve`'s defaults set `v2` ([quickstart.md](quickstart.md#defaults-sets)).

### Exploring is not checking

A session with a tool besides `lean_check` and `lean_edit` (`lean.lsp`, `lean.search`, any `--tool`) can spend its turns looking: in two real runs on 2026-11-13, 15 of 24 and 6 of 12 prover sessions never called `lean_check`, and progress, the budget gate and the ladder are measured on checks. The session therefore counts its model turns since its last `lean_check` or `lean_edit` (or since its start). When `TURNS_BEFORE_CHECK` (6) turns have passed without one, or when the session has `TURNS_LEFT_TO_CHECK` (2) turns left, this one included, and has made no check, every such tool answers, without being called: "Submit your file now with lean_check (AUX and PROOF, with `sorry` for what is not proved yet): until you do, only lean_check and lean_edit answer." The answer is an error result of the tool, journaled like any other tool answer; a check resets the count and the tools answer again. A session with only `lean_check` and `lean_edit` is unchanged, and so is the prover's system prompt. The tool `previous_attempt` of a cold restart ([runs.md](runs.md#restarts)) explores in the same way. A hole session names its `hole_verdict` as an ending tool (`SessionOptions.endingTools`): it is neither counted nor refused. The guard of `lean.lsp` (8 calls without a check, [lean-lsp.md](lean-lsp.md)) stays; in practice the guard of the turns is the first to answer unless a turn makes several calls (`orchestrator/test/turn-guard.test.ts`).

### Refused checks

Plan change IS5, Ruling 49. A check the harness refuses before Lean runs it is no check: in run 7, 25 of the 283 checks of hole sessions were refused because the
AUX region held `#check`, `example`, `open`, `import` or a name without the `aux_` prefix, and run 4's sessions spent turns the same way. The session counts
**refused checks in a row** (`runSession`): a `lean_check` or `lean_edit` whose file the screen refused (the validator's structural checks, a marker line: a
report with no `leanStatus`, "Refused before Lean ran"), one a line's `beforeCheck` refused ("Not checked (line …)"), and a turn whose exploring tools the
session refused because a check was due (the answers of [Exploring is not checking](#exploring-is-not-checking) and of the `lean.lsp` guard), counted once for
the turn however many calls it made. A check the team vetoed is neither counted nor a reset. A check that Lean ran (whatever it said, a timeout included) ends
the row.

- At the second refused check in a row (`REFUSED_CHECKS_QUOTE`), the answer of that check ends with the **rule that refused it, quoted** (its reasons, or the
  line's words), that a refused check counts as no progress, and that one more ends the session (`refusedRuleNotice`). This is said **once in a session**; an
  exploring tool's answer is its rule, whole, every time, so nothing is added to it.
- At the third (`REFUSED_CHECKS_END`), the session reports a `refused_checks` impasse (`SessionOptions.impasse`, [scheduler.md](scheduler.md#impasses)); the
  policy table's action is `stop_session`, so the answer ends with "The harness ends this session: 3 checks in a row were refused before Lean ran them."
  and the session ends after that turn with the stop `refused_checks`, with no request for notes. A prover's session journals the impasse with its attempt
  (`attempt <id>`, the occurrence), a hole session with its key (`hole session <task>:<n>`), so each session that ends so has its own record; the attempt
  ends `invalid` (its class is that of its last check, `refused`), and the prover's next session starts as after any other. A hole session that ends so has
  the verdict `too_hard` (reason `model_said`). Without a reporter (a session built by an older caller) the table's action is taken with nothing journaled.
- **No progress anywhere.** A refused check adds no count of open holes (`attempt.finished.holes` lists the checks Lean answered: `LEAN_ANSWERS`, `valid`,
  `sorry` or `lean_error`), no distance to a hole session's `progress` (VL3), no depth to the gate's measure (its class `refused` has depth 0), and to M6 it is
  never progress nor the session's best state ([guards.md](guards.md)). The frontier and the ladder read claims and blueprints, which a refused check never
  makes.

A session whose checks Lean runs is unchanged. `orchestrator/test/refused-checks.test.ts` runs it with a simulated workbench and in a run, and
`hole-session.test.ts` in a hole session; not run against a real Lean or model.

### Oscillation

Plan change IS4, Ruling 49. In run 7 a hole session's error counts went 0, 5, 0, a `sorry` was added to lower them, and all 22 hole sessions ended `too_hard`
by their turns: a session that goes back and forth spends its turns and the next session starts the same way. With `SessionOptions.oscillation` (set by hole
sessions only, `hole-session.ts`) `runSession` reads each check that **Lean answered** (`LEAN_ANSWERS`: `valid`, `sorry` or `lean_error`; a check refused before
Lean (IS5), a timeout or a server error is no check here) as a state, Lean's errors and the `sorry` it reports (`CheckedState`), and orders states by
`fewerThan`: fewer errors, or as many errors and fewer `sorry` (a closed subgoal). After each such check, `oscillationOf` reads two rules:

- **`sorry` added twice in a row.** The `sorry` count rose at this check and at the one Lean answered before it: `sorry` 0, 1, 2 oscillates at the third
  check. A single rise is let through: it is how a proof is split into `have … := by sorry` steps (a decomposition step), so `sorry` 1, 4, 3 does not fire
  this rule. A hole session is told never to write `sorry` outside the given lemmas ([scheduler.md](scheduler.md#hole-sessions-plan-change-ca10)), and the
  `lean_check` tool asks for `sorry` on what is not proved yet; adding `sorry` again and again to lower the errors is the move of run 7.
- **No fall in errors.** Over the last `OSCILLATION_WINDOW` (3) checks Lean answered, neither of the two later ones is below the first (`fewerThan`). Error
  counts 0, 5, 0 and 3, 3, 3 and 2, 4, 3 oscillate; 5, 4, 3 and 3, 5, 2 fall; with no error, a `sorry` count of 3, 2, 1 falls. Comparing with the first of the
  three, not step by step, is what catches 0, 5, 0, whose last step is a fall. A **decomposition step**, a check with as many errors as the one Lean answered
  before it and more `sorry`, restarts the window: the three checks count from that one, which is the window's first. So 0 errors with `sorry` 1, 4, 3, 2 does
  not oscillate (4 is a decomposition step, then 3 and 2 fall below it), 0 errors with `sorry` 0, 1, 2 still stops at the third check by the rule above, and
  errors 0, 5, 0 with `sorry` 1, 1, 2 still stops (its last step changed the errors, so it is no decomposition step, and 0 errors with 2 `sorry` is not below
  0 with 1).

A check that accepts the file, that does the line's work (`afterCheck` stops the session), that ends it otherwise (an error, a line, the turn, `stuck`) or that
comes after the session's limit was set is not read. When a rule holds, the session reports an `oscillation` impasse (`SessionOptions.impasse`, with the
reason, the error and `sorry` counts of the window and the best state as evidence, [scheduler.md](scheduler.md#impasses)); the policy table's action is
`stop_session`, so the answer ends with `OSCILLATION_STOP` and the session ends after that turn with the stop `oscillation`, with no request for notes. Its
result carries `best`: the **best checked state**, the first check with the fewest errors and then the fewest `sorry`, with the regions the model checked
(before the classical battery touched them). The hole session hands it to M12, which records it and starts the next session on the hole from it, with a
heuristic card no earlier session on the hole had ([scheduler.md](scheduler.md#a-session-that-oscillates-plan-change-is4)).

**Prover sessions do not use it.** A prover is told to check its skeleton with `sorry` for what is not proved yet (`SUBMIT_NOW`, the `proof` parameter of
`lean_check`), so a rising `sorry` count is its method, not a sign; M6's `SessionWatch` ([guards.md](guards.md)) already watches its sessions for a strategy that
makes no Lean progress. The option is generic, so a prover could set it in one line, but none does. A session without the option, and a hole session whose
errors fall, is unchanged. `orchestrator/test/oscillation.test.ts` runs the rule, a session with a simulated workbench, and a run with three hole sessions and a
resume; not run against a real Lean or model.

### The state card

A session that starts on long notes starts on what the model chose to remember. With `RunConfig.stateCard` (plan change CA7; `card.ts` of
`@seshat/memory`) the opening message of each session also carries a card that code builds from the journal: no model call, no clock, no
randomness, so the same journal gives the same card, byte for byte. `stateCard(store, claimId, {maxChars})` is exported from `@seshat/memory`,
beside the projection, and returns the structured card (`goal`, `holes`, `lemmas`, `approaches`, `timeouts`, as `StateCardData`, which `stateCardData` gives alone) with its bounded `text` (`renderStateCard` makes the text from the data), so that a later pass (a consolidation pass, an idea generator) calls it without the run loop. The card holds, in this
order: the goal's statement id and status; the holes (the claims joined to the goal by `decomposes_into`) with their goal text and status; the
lemmas Lean accepted, by name (the `aux_` lemmas of the last session's check with no error and no `sorry`, recorded as an `accepted_lemmas`
node when the option is on; under `longProof` the node also lists the lemmas locked into the file, [scheduler.md](scheduler.md#long-proofs-the-have-sketch-and-its-lifter-plan-changes-lp2-dp1-to-dp3)); the failed approaches as (strategy label, failure class, first error normalised) with a count, the most frequent
first; the timeouts with their count. A session counts once, by the class and typed detail of its last check (`failureDetail`, which the prover
records itself when the option is on and M1 does not); the normalisation is `normalizeDetail`, the one the failure memory uses. A session with no
strategy label (no M1) shows `unlabelled`. A timeout is counted on its own line, and a check Lean never answered says nothing about an approach.

The card has a hard bound in characters (`stateCardChars`, default 3000): when it is over, the least frequent approaches are cut first and the
card says how many were cut. Its text comes from the model's proofs and Lean's messages, so it is data, in the user-role opening message under
"Where the problem stands", never in the system prompt. With the card on, the notes the model writes are limited to 1500 characters
(`CARD_NOTES_CHARS`; the system prompt says so and the prompt hash records it). Off, nothing changes: no section, no node, the merged prompts
byte for byte. The option is off in `harness run` and on in `harness solve`'s defaults set `v2`. Tested in `memory/test/card.test.ts` (the
order, counts, the bound, the accepted lemmas) and `orchestrator/test/state-card.test.ts` (the opening message, the limit, off).

With `RunConfig.sorryBattery` the answer of a check that left `sorry` and no error also says what the harness closed with the classical battery, and the file as it now reads (see [classical.md](classical.md#the-battery-on-a-sessions-sorry)); the system prompt does not change.

### Masked old checks

In a long session the answers to old checks fill the context. With `RunConfig.maskOldChecks` (plan change CA6; `mask.ts`) the session keeps the
last four check results whole and sends the older ones as their one-line summary (`summarizeCheck`: `Earlier check, masked: 3 error(s), 0 hole(s).`).
A "check result" is the answer of a `lean_check` or `lean_edit` that ran Lean; a refusal, a veto and a miss of an edit are not counted.

The masking goes in batches of four, so that the cached prefix of the request survives: nothing changes until four more results are
maskable, that is, with `n` results in the history `4 * floor((n - 4) / 4)` of the oldest are masked (none below 8, four from 8 to 11, eight
from 12 to 15). A masked result depends on itself alone, so between two batches the history only grows at its end, and from one batch to the next
the part that was masked stays byte for byte the same (the tests hold both). It goes through the session's `rewriteHistory` hook, before the
hook's own function if a caller gave one. Only what is sent to the model changes: the session's messages, the transcript and the journal
keep the full answers. A line's context packet that replaces the history has nothing to mask. The option is off in `harness run` and on
in `harness solve`'s defaults set `v2`.

The section that `RunConfig.leanSearch` appends to an answer ([lean.md](lean.md#search-pushed-by-the-harness)) is not in the summary
that masking keeps, so a masked result drops it with the rest of its text; the whole results keep it, within its own bound of 1,200
characters on top of the answer's.

## What the prover sees

The answer to a check lists Lean's errors, the holes with their goals, and the other messages (such
as the suggestions of `exact?`), each located by region and line of the prover's file, with the
text of that line. The `declaration uses 'sorry'` warnings are left out. At most 8 items of each
kind are shown, and a message is cut at 1500 characters.

```
Checked the sketch: 1 error(s), 1 hole(s).
Errors (1):
1. PROOF line 1, `intro m`:
   no additional binders
Holes, with their goals (1):
1. PROOF line 3, `sorry`:
   n : ℕ
   ⊢ n + 0 = n
Other messages (1):
1. info, PROOF line 2, `exact?`:
   Try this: exact Nat.add_zero n
```

The other answers say that the file was refused before Lean ran and why, that Lean ran out of
time, or that Lean could not be reached. A file whose only reason to be a sketch is scratch commands
(`#check`, `example`: a hole session's checks let them through, [validator.md](validator.md)) is
answered "Checked the file: no error and no hole, but it holds scratch commands (#check, example),
which make it a sketch: remove them for the work to count."; with holes as well, the answer asks for both.

## Other tools

`--tool CAPABILITY` gives the provers a capability besides `lean_check`, such as `compute.sage`
(SageMath, [compute.md](compute.md)). It must be a `direct` capability that the host offers, and
not `lean.check` itself.

Before `run.started`, the run pins each tool to the first implementation of the host profile that
answers a health check, so that all the tool's calls in the run go to that implementation, and none
goes first to one that is down. It writes on the standard error which ones it passed over and why,
such as `compute.sage uses local, because docker: ...`. A tool none of whose implementations answers
stops the run before it starts. `run.started` records each tool with the implementation and the
version it was pinned to.

In a session, the capability is a pi tool named after its id, with `_` for `.` (`compute_sage`).
Its description is the manifest's: the title, the description, when to use it and when not, and the
examples with their outputs as the model will read them. Its parameters are the manifest's input
schema. Each call is a tool run of the attempt. A stateful capability's calls take the attempt's id
as their scope, so a prover's SageMath session lasts one attempt: the prover releases the scope
when the attempt ends, and its next session starts with an empty one, with only the notes to carry
what was found.

The model reads an output as one line per field, without the empty ones, with text of several
lines indented below its field, and numbers to four significant digits:

```
result_type: expression
result: 120
stdout: 3
elapsed_ms: 306.4
```

An answer longer than 8000 characters is cut, with a note that asks to print less. Errors come back
as tool errors: the tool's own message when the call failed on its input (`Error: (no message)` when
the tool gave none), and a sentence of the harness for a timeout, an input the schema refuses, or an
output the harness does not accept. When the tool cannot be reached, the model is told to go on
without it, and the tool is not called again in that session.

A capability can have a binding (`ToolBinding` in `tools.ts`), for the inputs that belong to the
run and not to the model: they are left out of the tool's parameters, whatever the model puts there
is dropped, and the run sets them for each call; the binding can also write the answer for the
model in place of the field-per-line form. `lean.lsp` ([lean-lsp.md](lean-lsp.md)) is the one that
has it: the problem's sketch is set by the run, `aux` and `proof` default to the regions of the
attempt's last `lean_check` (`Workbench.lastSubmission`, or the regions the session started with),
and the answers read as goals, messages and lists of lemmas. `toolBinding(id, ...)` gives it to
`lean.lsp` alone, so every other tool is as before.

## Prompts

`prompt.ts` holds the system prompt, the first message of a session and the wrap-up message. The
system prompt explains the two regions, the check, the sessions and the notes, and a method: work
out the mathematics first; write the proof as a sketch, with `aux_` lemmas or `have`s proved by
`sorry`; check the sketch, then fill the holes one at a time; a hole as hard as the theorem is not
progress; use the automation and the tactics that search Mathlib; say in the notes when the
statement seems false.

When the run has other tools, the system prompt names them and says that what they return is
evidence, not proof, since only `lean_check` decides; it asks the prover to use them to test small
cases, compute examples and search for counterexamples before writing Lean, and to find the values
and witnesses a proof needs.

`PROMPT_VERSION` (now `m0-2.2`) changes with any change of the prompts, and `run.started` records it
with a hash of the prompts, tools' names included. Version `m0-2` added the section on other tools;
without tools, its system prompt is that of `m0-1`. Version `m0-2.1` is a minor one: the lines now add
sections to the prompt (the fleet's "Directive for this session" and "Step plan", the sentence that ends M6's
question about an open conjecture), which are optional and recorded on the attempt, and the base prompt is
unchanged. A minor change opens no epoch ([memory.md](memory.md#epochs)), and the provenance stamp tells the
versions apart. The tools' descriptions are in their manifests,
covered by the registry's hash. Version `m0-2.2` (another minor one, plan change PA1) rewrites the base prompt's method: the "Never allowed" list adds `partial` and `unsafe` definitions and `implemented_by`, small cases are computed first for a statement with an integer parameter, the proof chosen is the one whose lemmas Mathlib has, and a recursive auxiliary definition uses structural recursion or `termination_by`.

## Budgets

Spending is tracked by ledgers: one for the run, and one per problem below it. Every model response
is charged to its problem and to the run, at the cost the provider reports, or at the cost computed
from the model's prices when it reports none. Input tokens include cache reads and writes, and the
cache reads are also given apart (`cachedInputTokens` in `attempt.charged` and `attempt.finished`,
and in `model_call.finished`; absent when there were none), priced at the model's cache-read rate. The report reads an attempt's cached tokens as the larger of its
`attempt.finished` value and the sum of its `attempt.charged` values: a session the harness failed in
and a session a resumption cut have an `attempt.finished` written from the charges, which carries no
cached sum (the projection keeps none), and a finished total, when there is one, is the sum of the same
charges, so the larger of the two is never too small or counted twice.
An aborted response is charged for the usage that pi kept.

### The budget gate

With `--gate` ([scheduler.md](scheduler.md#the-budget-gate)) a problem's budget is spent in proportion to its chance: a deterministic rule before each paid launch, a probe of one prover and one session (at most a tenth of the problem's budget) before the others start, and widening only on Lean progress. A launch the gate refuses is journaled as `budget.gated` with its numbers; the prover ends with the stop `gate`. A resume of a probe whose session was started and not finished takes the probe as over: the gate decides without that session's result (no Lean progress to see), which is sound and wastes the probe. In a run with turns a stop makes the problem wait for the next turn instead of ending it ([scheduler.md](scheduler.md#the-budget-gate)). Without `--gate` this section does not apply.

### Prices

Dollars decide every budget option and every ablation, and the cost fields that ship with a provider's
integration can be out of date against its pricing page, so a host profile can state the prices itself
(`models` in `config/hosts/*.json`, [capabilities.md](capabilities.md#host-profiles)). Prices and the provider's
model identifiers are data in that file, never code and never this repository's prose.

```json
"models": {
  "PROVIDER/ID": {
    "pricing": {
      "cacheHit": 0.0, "cacheMiss": 0.0, "output": 0.0,
      "calendar": {
        "peak": [{ "days": [1, 2, 3, 4, 5], "from": "01:00", "to": "04:00" }],
        "offPeakMultiplier": 0.5,
        "offPeakDates": ["2026-01-01"]
      }
    },
    "ignores": { "thinking": ["temperature"] }
  }
}
```

`cacheHit`, `cacheMiss` and `output` are dollars per million tokens (`cacheWrite` too, when the provider
charges for cache writes; it defaults to the cache-miss price). With a `pricing` entry for the session's model,
`attempt.charged` and `model_call.finished` dollars are `cacheRead` tokens at the hit price, the other input at the miss
price and `output` at its price; without one, the cost pi-ai reports or computes, as before. The `calendar`
is optional: `peak` lists windows in UTC (`from` included, `to` excluded, weekdays 0 = Sunday to 6; a window does not
cross midnight; write `24:00` to end one there), every other instant is off-peak and costs `offPeakMultiplier` times as much, and a date in
`offPeakDates` is off-peak all day. The instant is the wall clock when the response is charged
(`RunOptions.wallClock`, a test's own). It is the instant the response is charged, not the one the request was sent: a long call that crosses a window's edge is priced at the later instant, an approximation of at most the multiplier on one call. A charge also records `savedUsd`, the dollars the cache saved against reading
those tokens at the miss price, net of the premium a provider that charges for cache writes asks over the miss price (so the saving can be negative), and `offPeakUsd`, the part of `usd` charged at the off-peak rate. The `ignores` entry is
read by the fleet ([fleet.md](fleet.md#sampled-settings)), and the calendar by the off-peak option ([human.md](human.md#off-peak)). Correcting a price does not block a run that was interrupted. The prices are left out of the registry's hash (the rest
of a model's entry, the settings it ignores, stays in it) and have a hash of their own, `prices` in `run.started`.
`harness resume` against changed prices logs a warning and goes on: the dollars already journaled stand, and the
responses from then on are charged at the new prices.

A model with no price anywhere (no `pricing` entry, and pi-ai's own prices for it are zero, as for a custom endpoint it
knows nothing of) is charged $0, so no dollar budget can stop it. The run says so in its log at the start; it is
refused when a dollar cap was asked for on purpose (`--run-budget-usd`, or a turn's usd limit) and the run's model is
such a model; and the report warns with the number of responses charged $0 (`priceGaps`). The table is authoritative
over the cost pi-ai reports, so that a corrected price is the price; the dollars pi-ai reported above the table are kept
on the charge as `unchargedUsd` and shown in the report, so a table that is too low shows.

The prices are first estimates taken from the provider's
pages, checked on the first real run; nothing here has run against a real provider.

`--cache-retention none|short|long` (`cacheRetention` in the run's configuration, recorded in
`run.started` only when given) is passed to pi-ai with every request of a session. pi-ai puts the
option on the request options of every provider and a provider that does not use it ignores it, so
the harness does not filter by provider; the providers that read it (Anthropic, the OpenAI
completions and responses APIs, Bedrock, Mistral among them) turn it into their own cache control.
Absent, the provider's own default holds, which for pi-ai is `short`. A session's id is passed as
the cache session as well. With a line packet that answers a prefix and a tail ([lines.md](lines.md#the-context-packet)),
every request of a session starts with the same bytes after the system prompt, which is what
automatic prefix caches need. Anthropic's API caches up to a marked block, and pi-ai marks the last
block of the last message, the system prompt and the tools: the tail. The prefix is then cached
only as far as an earlier request marked its end, so the saving there rests on pi-ai marking the
end of the prefix too, which it does not do at present and which has not been measured.

When a problem's budget runs out, its sessions end at once (`budget`) and the problem is
`unsolved`. When the run's budget runs out, the problems in progress end in the same way and no new
problem starts. Budgets are checked as responses arrive, so the responses in flight, at most one
per prover, can take a ledger past its limit.

## The run directory

| Path | Content |
|---|---|
| `journal.jsonl` | The events: the record of the run ([journal.md](journal.md)). |
| `projection.sqlite` | The queryable view of the journal. |
| `config.json` | The configuration recorded in `run.started`, the problem ids and the code revision. |
| `blobs/` | Every file a prover submitted, by its `submissionHash`, and every tool run's input and output, by its `inputHash` and `outputHash` ([journal.md](journal.md#blobs)). |
| `transcripts/ATTEMPT_ID.json` | The messages of each session, as pi keeps them. A hole session of M12 saves its messages the same way, as `transcripts/hole_ID.json` (the id is in the `requestHash` blob of its `model_call.finished` events); runs before plan change CL0 have none. |
| `proofs/NAME-HASH.lean` | The file of each candidate proof. |
| `report.md`, `report.json` | The report. |
| `RESULT.md` | What the run found, built from the journal alone and rewritten after every certified result and at every stop ([quickstart.md](quickstart.md#resultmd)). |
| `resume.json` | The checkout, bench file and host the run began with, so that `RESULT.md` can name the exact command that resumes it. Not a fact of the run: the journal does not hold it. |
| `view.html` | The static page `harness view` writes ([quickstart.md](quickstart.md#the-view)). |
| `turns/N/report.md`, `turns/N/report.json` | The account of turn N, for the research team: only in a consortium run ([human.md](human.md#the-account)). |

## Commands

```sh
git clone --depth 1 --branch bench-v1-lean4.27.0 https://github.com/google-deepmind/formal-conjectures.git ../google-deepmind/formal-conjectures-bench-v1
pnpm harness health                    # the Lean server and the other tools answer
pnpm harness models                    # the providers, and whether their credentials are set
pnpm harness models PROVIDER           # the models of a provider, with their prices
pnpm harness run --checkout ../google-deepmind/formal-conjectures-bench-v1 --model PROVIDER/ID --sample 5
pnpm harness run --checkout ../google-deepmind/formal-conjectures-bench-v1 --model PROVIDER/ID --sample 5 --tool compute.sage
pnpm harness run --checkout ../google-deepmind/formal-conjectures-bench-v1 --model PROVIDER/ID --sample 5 --ablation M2
pnpm harness run --checkout ../google-deepmind/formal-conjectures-bench-v1 --model PROVIDER/ID --sample 5 --offpeak --offpeak-max-wait 120   # start work in the host's off-peak hours (human.md#off-peak)
pnpm harness run --resume runs/RUN_ID --checkout ../google-deepmind/formal-conjectures-bench-v1   # continue a run whose process ended
pnpm harness report runs/RUN_ID        # add --json for the JSON report
```

A model's credentials come from the environment, in the variable its provider uses; `harness
models` says which variable it found. Credentials are never written in a file of the repository.

Options of `harness run`:

| Option | Default | Meaning |
|---|---|---|
| `--checkout DIR` | required | A checkout of formal-conjectures at the bench's revision ([bench.md](bench.md)). |
| `--model PROVIDER/ID` | required | A model, as pi-ai names it. |
| `--sample N [--seed S]`, `--problem ID...`, `--all` | one of them | The problems. A sample is deterministic: the `N` problems whose hash with the seed (default `m0`) is smallest. |
| `--bench FILE` | `bench/fc-bench-v1-discrete.json` | The bench index. |
| `--host HOST` | `HARNESS_HOST`, then `local` | The host profile ([capabilities.md](capabilities.md#host-profiles)). |
| `--provers N` | 4 | Provers per problem. |
| `--sessions N` | 8 | Sessions per prover. |
| `--steps N` | 40 | Model responses per session (a step is one model response; not a consortium turn). `--turns N` is its old name: it does the same, and both given with different numbers are refused. |
| `--context-tokens N` | 120000 | Prompt size that ends a session. |
| `--notes-chars N` | 4000 | Length limit of the notes. |
| `--cache-retention R` | the provider's | `none`, `short` or `long`: the prompt cache retention asked of the provider with every request ([budgets](#budgets)). |
| `--thinking LEVEL` | `medium` | `off`, `minimal`, `low`, `medium`, `high`, `xhigh` or `max`. |
| `--budget-usd X` | 5 | Dollars per problem. |
| `--run-budget-usd X` | none | Dollars for the whole run. |
| `--concurrency N` | 1 | Problems worked on at the same time. |
| `--tool CAPABILITY` | none | A `direct` capability given to the provers besides `lean_check`, such as `compute.sage`; repeat it for several ([other tools](#other-tools)). |
| `--lines ID,...` | none | The lines to enable, such as `M1,M6,fleet`; repeatable. None: M0 ([lines.md](lines.md)). Every line is built but the suspended M7 and M9 ([lines.md](lines.md), [m1-identity-memory.md](m1-identity-memory.md), [graph.md](graph.md), [guards.md](guards.md), [fleet.md](fleet.md)); a run that enables a line that is not implemented refuses to start. |
| `--ablation NAME` | `M0` | The cumulative config that ends with line `NAME`: that line and every line before it in the plan's order ([lines.md](lines.md#cumulative-configs)). Not with `--lines`. |
| `--line-option ID.KEY=VALUE` | none | An option of an enabled line; `VALUE` is read as JSON when it parses, as a string otherwise. Repeatable. |
| `--human` | off | Consortium mode: the run ends a turn at a breakpoint and waits for the team ([human.md](human.md)). Implied by a turn limit or `--turn-narrative`; not with `--ablation`. |
| `--turn-tokens N`, `--turn-usd X`, `--turn-minutes N` | none | A turn ends when its input and output tokens, its dollars or its minutes reach the limit, counted over every prover and line. |
| `--turn-narrative` | off | A model adds a short narrative to each turn's account, marked as model-written, with every id it cites checked. |
| `--impasse-posterior X`, `--impasse-attempts N` | 0.1, 8 | When a problem is at an impasse: after `N` finished attempts, a success posterior at or below `X` (the boundary is included: the defaults fire at the 8th failed attempt; they are untuned). |
| `--draw-seed S` | the run's id | Seeds the draws of unverified memory items a line makes ([memory.md](memory.md#randomized-inclusion)); the same seed draws the same. Recorded in the run's configuration. |
| `--gate` | off | Turns on the budget gate ([scheduler.md](scheduler.md#the-budget-gate)): a rule before each paid launch, a probe first, widening on Lean progress, the floor. `--gate-floor X` (default 0.1), `--gate-probe X` (the probe's share of the problem's budget, default 0.1), `--gate-margin X` (the tie margin, default 0.1), `--gate-min-sessions N` (the sessions a prover runs before the gate can end it, default 2) and `--gate-share SITE=X` (wave, session, task or judge; repeatable) set it and need `--gate`. Written into `run.started`; a resume keeps it. |
| `--memory-from RUN_DIR` | none | Starts the run on the memory of an earlier run ([memory.md](memory.md#memory-across-runs)): its journal is read first, pinned by its last hash in `run.started`, and never written. Its verified facts carry only under the same Lean environment (the same environment hash; [memory.md](memory.md#memory-across-runs)). A resume reads the chain from its own journal. Not with `--resume`. |
| `--out DIR` | `runs/RUN_ID` | The run directory. |

`harness run --resume RUN_DIR [--checkout DIR] [--bench FILE] [--host HOST]` continues a run whose
process ended without finishing it ([ledger.md](ledger.md#resume)). A run begun by `harness solve`, `run` or `campaign` wrote
the checkout, the bench file and the host it began with to `RUN_DIR/resume.json`; a flag left out is taken from there, a flag given
wins over its entry, and `--checkout` is required only for a run that has no such file. The run keeps the configuration
it began with, which is read from its journal, so no option that describes a run is given with it
(`--model`, `--sessions`, `--lines`...); the bench, the host's capability registry, the tools, the
certifier and the lines have to be the ones it began with. A run with a line that does not say how it
is resumed, or refuses, cannot be resumed, and a run that is complete has nothing to resume: both
are refused before anything is written, with the reason. M1, M2, M6 and the fleet can be resumed.

`harness resume RUN_DIR` is the same command. For a consortium run it begins the next turn,
and takes `--turn-tokens`, `--turn-usd`, `--turn-minutes` and `--turn-narrative` (a limit given here wins over
the team's steer and over the turn before's); `--human` is given when a run begins and cannot be given
here. `harness hint`, `harness sign` and `harness steer` record the team's answers between two turns
([human.md](human.md#the-teams-answers)).

Progress goes to the standard error, one line per problem, and the report goes to the standard
output at the end. A first Ctrl-C stops the run: the problems in progress end as `aborted`, and the
journal and the report are still written. A second Ctrl-C quits at once.

Exit codes: 0 when the run is complete or its budget ran out, or when a consortium run ended its turn and waits for the team; 1 when it stopped on errors, or on a
bug (printed with its stack); 2 for a mistake in the command or its inputs, found before anything
is written; 130 when it was interrupted.

`harness report` builds the report from the journal alone, so it also works on a run that was
interrupted or killed.

## The report

The report counts the problems by outcome, with those that have none (not started, or cut off
when the run was killed). It gives the Q5 metrics that a run can measure: validity (problems
proved or refuted, and candidates that passed the fast check only), the cost in total and per
problem with a proof or a refutation (the dollars per solve), tokens with the share that was read
from the provider's prompt cache (`cachedInputTokens`, shown when there is any), attempts
by outcome, how the sessions ended, the failure classes of the invalid attempts, and the Lean
checks with their median and 90th percentile times (the count includes one reference check per
problem). For each other tool, it gives the provers' calls by outcome, the attempts that made them,
and how many of those attempts found a proof. It gives the spend by site (`prover.session` for the
provers' sessions, the sites of the lines' one-shot calls), each with its share of the total
([ledger.md](ledger.md#sites)), and the model requests sent again after a transient error ([Transient errors](#transient-errors)). It also says what it does not measure: the fidelity of the formal statements, taken as
given by the bench, and novelty, since the bench's problems are solved ones.

The prompt cache has its own paragraph and table (`cache` in `report.json`): the share of input tokens read from the
cache, `cacheRead / (cacheRead + miss)` (a cache write counts as a miss), and the dollars it saved against reading the
same tokens at the cache-miss price, in all, by line (the lines' one-shot calls under the line's id, the provers'
sessions under `prover`), by ladder rung when the run had a ladder ([scheduler.md](scheduler.md#the-escalation-ladder-pe4-of-the-memory-evolution-plan-change)), and per
session. The figures use the host's prices when it states them ([Prices](#prices)), and pi-ai's otherwise. An
`Off-peak` paragraph (`offPeak`) gives the dollars charged at the off-peak rate and, for a run with `--offpeak`, the
waits ([human.md](human.md#off-peak)). The cache numbers are first estimates: checked on the first real run, before any
conclusion of the packet-mode comparison is used.

A run that was resumed says so: how many times, how many sessions, tool runs and tasks the
interruptions cut, and how many times the journal's last line was cut (`resumed` in `report.json`). The next
turn of a consortium run, after the run paused by itself, is not an interruption and is not in that count.

A run with the line M12 (or one with a `ladder.escalated` event) adds a table of the escalation ladder: for each problem the rung it ended at, the rung at which it was solved, and the dollars each rung cost (`ladder` on the problem's line in `report.json`; [scheduler.md](scheduler.md#the-escalation-ladder-pe4-of-the-memory-evolution-plan-change)).

A run with the gate (`gate` in `report.json`) adds a paragraph and a table of its answers by site, and the avoided spend, an estimate of what the skipped launches would have cost, never a measured amount ([scheduler.md](scheduler.md#the-budget-gate)). It is read from the journal alone.

A run that made an attempt ends its report with a **Loop** section (`loop` in `report.json`; `loop-telemetry.ts`, plan change CA3), read from the journal alone, to say where the dollars and minutes go:

- per attempt (a session of a prover): the Lean checks it made (`attempt.finished.checks`, else its `lean.check` tool runs), the seconds a check took (median and 95th centile, from the tool runs' durations), the output tokens per check, the dollars by cache hit, cache miss and output, the context it ended with (the input tokens of its last request), and why it stopped (`stoppedBy`);
- per problem: the rate of repeated failures (invalid attempts whose `failureDetail`, or `failureClass`, an earlier attempt of the problem already had, over the invalid attempts that name one), the open holes over time (the holes each check left, `attempt.finished.holes`, in the order the attempts ended) and, for the run, the share of proposed sub-lemmas that turned out false.

The dollar split reads `outputUsd` and `cacheReadUsd` of the charges (the output tokens and the cache reads at the prices that charged the response); the rest is the cache-miss input and the cache writes. A journal written before these fields says "not recorded" and so does a run with no sub-lemma verdict: the share of sub-lemmas found false counts `node.recorded` events of kind `hole_verdict` whose `data.verdict` is `statement_wrong` (the verdict of CA11, which another task writes), over those that have a verdict. A check Lean could not answer adds no hole count. The percentiles are over the checks that finished (the index `floor(q n)` of the sorted seconds), and a check with no attempt (the reference check of a problem) is not counted.

A consortium run says how many turns it had and why each ended (`turns` in `report.json`), and a run that
waits for the team says it is paused after turn N and where the account is, instead of "has not finished".

## Tested, and not yet

The tests in `packages/orchestrator/test/m0.test.ts` run the loop with pi-ai's faux provider as the
model and a simulated Lean (`DemoLean`, in `m0-helpers.ts`). They cover a candidate found and
recorded; the file and the notes carried from one session to the next; forbidden code refused
before Lean; the turn limit, with the wrap-up; the problem's budget; the other provers stopped when
one succeeds; a problem whose original file does not compile; a run stopped when Lean cannot be
reached; certification, accepted and rejected; and a run aborted between problems.
`packet.test.ts` covers the cache in the cost: the cached input tokens in the journal and the report, the retention asked of
the provider (and kept when a run is resumed), and the dollars per solve of a frozen packet prefix against a packet compiled again,
as pi-ai's faux provider simulates the cache, and the cache reads of a session the harness failed in or a resumption cut ([lines.md](lines.md#the-context-packet)). What a real provider's cache does with it has not run.
`retry.test.ts` covers [transient errors](#transient-errors): a fake OpenAI-compatible server that closes the socket in the
middle of a streamed answer (undici's `terminated`), whose request is sent again with the same body and answered, or sent until
the retries run out; a 400 not sent again and a 503 sent again; no send again once the budget is spent; a stop and a turn's end
during the wait; the classifier, with errors that only mention a timeout or a status; a run with pi-ai's faux provider whose journal
and report record the retry; and a run whose model fails with `timed out waiting for ...`, which is not sent again. A cut from DeepSeek's own API has
been seen in the first real run, but no run has yet gone through a retry against a real provider.
`hot-loop.test.ts` covers the cheaper hot loop (Task 34) with the faux provider and a simulated Lean: a check that passes its time limit and the
limit each check is given (the reference keeps the validator's), the edit tool on none, one and several occurrences, before any check and on the
aux region, the full submission it leaves in the journal, the prompt with and without the tool, and the masking (the counts of the batches,
the history only growing inside a batch, the prefix byte-identical between two batches, the journal whole); `solve.test.ts` covers the defaults
sets. A real Kimina's time limit and memory, and a real model's use of `lean_edit` and of masked results, have not run: whether they cut cost
and context as the first runs suggest is to be measured.
`certify.test.ts` runs certification through the loop with a fake certifier and with the registry's
`lean.certify`: a claim `proved` only after the certificate, a certifier that gives no answer, the
refutations of a line (certified, rejected, and against a claim already refuted), the proofs a line
submits for other claims (certified after `afterProblem`, rejected, not started once the run is
stopped), the reference file the certifier is given, a host whose certifier cannot be made (said at
the start, recorded in `run.started`), and runs with M1, M6 and the fleet on (the
hooks of the sessions and provers all run before the certifier is asked and `afterProblem` after
it, a veto of M6 leaves nothing to certify, and the call belongs to no attempt).
`tools.test.ts` gives the provers a simulated SageMath server (`test/fixtures/fake-sage.ts`, over
an in-memory transport): one Sage session per attempt, ended with the attempt; the outputs and
errors as the model reads them; the tool's description and the prompt's section; the run's
refusals of tools it cannot give; and the pinning to the first implementation that answers.
`lean-lsp.test.ts` gives them a simulated lean-lsp-mcp (the stand-in of `packages/lean-lsp`): the
file each call reads, the sketch the model cannot set, the journal, no change of status, a search
site down, the server dying, and the budget.
`resume-run.test.ts` and `resume-kill.test.ts` resume runs: a copy of a run's journal cut at an
event stands for the process that ended there (`killedAt`, in `m0-helpers.ts`), at every event of a
short run, with and without a cut last line, with a fake certifier and with the registry's; the
budgets of the problem and of the run are compared with a run that was not cut; and a child process
that is killed with SIGKILL in the middle of a check, with one and two provers, is resumed. The rest
of `cli.test.ts` covers the argument and setup errors of `harness run` (its lines' options and
`--resume` too), and `harness report` and `harness models`. `lines.test.ts` runs fake lines through the loop
([lines.md](lines.md#tested-and-not-yet)); with no line enabled, the loop is the one the tests above
cover, unchanged.

A run with the real SageMath (the `local` implementation), the faux model and the simulated Lean was
done by hand on 2026-10-13: the outputs, the per-attempt sessions, a timeout and the report came out
as the tests expect. It is not part of `pnpm test`, which needs no SageMath.

Not done yet:

- The loop runs against a real model and a real Lean, through the certifier's kernel replay
  ([status.md](status.md)). The tests still use a faux model and a simulated Lean.
- No run has been resumed against a real model or a real Lean: the tests stand a faux model and a
  simulated Lean in for them, and the process that ends is a copy of a journal cut at an event or a
  child process killed with SIGKILL. `harness run --resume` has not been run from the command line
  on a run that a real process left behind.
- The prompts have not been tuned on real attempts.
