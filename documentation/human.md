# The research team: turns, breakpoints and the account

![Consortium mode: turns that end at a limit or breakpoint, the account built from the journal, the team answers as human:NAME, harness resume](images/consortium.svg)

A run can stop by itself, say where it stands, and wait for the people who follow the research. This is
consortium mode. It is for a team that reads an account, answers, and lets the run go on: the run does not
ask anyone anything while it works, and it spends nothing while it waits.

The mode is off unless it is asked for (`--human`, or any turn limit). A run that does not ask for it
records and does exactly what it always did: no `turn.*` event, no `turns/` directory, no change to a
prompt.

```sh
pnpm harness run --checkout DIR --model PROVIDER/ID --sample 5 --turn-usd 2     # a turn ends at $2
pnpm harness run --checkout DIR --model PROVIDER/ID --sample 5 --human          # only breakpoints end a turn
# the run ends its turn, writes runs/RUN_ID/turns/1/report.md, and exits with 0
pnpm harness hint   runs/RUN_ID --claim clm_... "Try strong induction on n."
pnpm harness sign   runs/RUN_ID edg_...
pnpm harness steer  runs/RUN_ID --forbid automation --turn-usd 5
pnpm harness resume runs/RUN_ID --checkout DIR                                   # turn 2 begins
```

Consortium mode is the value `consortium` of the run's `human` axis (`--human`, `none|consortium`), next to `horizon`; see [runs.md](runs.md#the-two-axes). A bare `--human` still means `--human consortium`.

## Turns

A turn is the work between two stops. Turn 1 begins when the run starts, and each later turn when the run
is resumed. A turn ends once, with `turn.ended`: either because the run is over (`reason` is `finished`,
or the reason the run stopped), or because the turn has to wait for the team.

### Limits

`--turn-tokens N` (input and output tokens), `--turn-usd X` and `--turn-minutes N` (wall-clock minutes of
the process that works the turn). Any of them may be given, and the first to be reached ends the turn.
They are counted over every model response of the run: a prover's session, and a line's one-shot call
(`completeJson` included), whichever problem and prover made it. The run's ledger tells the turn of every
charge, so there is one count and no place that escapes it.

At the limit:

- no session starts, no model call is sent, and no problem starts. The check is made before each of them
  (the run's queue, the prover's loop, before and after the lines open a session), and once more at the
  point where a request is sent: the session's stream function reads the turn immediately before it calls
  the provider, and `lineLlm` reads it again after the model is resolved, with nothing that waits between
  the check and the call. So when two provers and the lines work at once, a response that ends the turn
  stops the request another prover was about to send, however long that prover waited in a line's
  `briefing` or in `openSession`. A request that is stopped there ends its session with `stoppedBy: "turn"`
  and counts as a cut, not as an error. A request that was refused was never sent: it leaves no response, no
  charge, no zero-cost `attempt.charged` and no count in the session's `turns` or the ledger's requests. The turn is only ever read;
- a response already in flight finishes, and is paid for and counted. At most one per prover and per line
  call is in flight, so the turn can pass its limit by that much (`--turn-usd 2` can spend a little more
  than $2);
- the sessions that were running stop after that response, with no request for notes. Each ends as an
  attempt `aborted` with `stoppedBy: "turn"` and a `carry` (the file as it stood, the last check, the
  notes with a line that says where the turn cut the session). The next turn's session starts from it, as
  after any cut session ([ledger.md](ledger.md#resume));
- a problem that holds a candidate (a proof the fast check accepted) is certified before the run exits:
  the certification is Lean, with no model call, so it is not held back by the limit. The run certifies the
  problem's own candidate and what the lines submitted for it (the same certification a run makes at the end
  of a problem), and runs nothing else for the problem: no session, no `afterProblem`, no request. The claim
  becomes `proved` or `refuted` through the normal validation, the account says so, and the problem keeps no
  outcome: the next turn closes it from the certification the journal holds, without certifying again. The
  `settled` breakpoint is not struck a second time by that close, so it does not cost a turn. A certifier that
  is down or too slow leaves the candidate as it was (the run says so in its log), and the next turn
  certifies it, as after a kill;
- the run writes `turn.ended` (the turn's number, the reason, what the turn spent and what the run has
  spent, the minutes, the problems that wait), then the account, and exits with 0. It does not write
  `run.finished`, because the run is not finished: `report.md` says it is paused.

A line that asks for a model call after the turn is over is not failing: the call raises
`TurnEndedError`, an `InterruptedError` ([lines.md](lines.md#interrupted-work)) which the run reads as
"this problem waits", and the line does the work again in the next turn from where it was
(`beforeProvers` runs again, `afterProblem` too). A line that catches errors from a model call must let
this one through, or record nothing as an end: M2's refutation side, which runs alongside the provers,
leaves its node `pending` when a call is refused, and the next turn asks only for the calls the journal
does not hold.

The limits bound model work, not the life of the process. `--turn-minutes` is read where a request would be
sent and after each response; a process overshoots it by the response in flight and by the time of the
certifications above (a kernel replay in a sandbox, up to the certifier's timeout for each candidate). The
narrative ([below](#the-narrative)) is one more model call, made after the limit, with a budget of its own.

`turn.started` records the limit and where it came from: the flag of the resumption, a steer, the turn
before's limit (it carries over), or the run's option, in that order.

### A turn is a clean kill

The pause leaves the journal exactly as a process that was killed leaves it, except that the sessions are
closed, with their carries: the prover tasks stay `running`, the problems have no outcome, and the next
turn is `harness resume`, which the ledger already has ([ledger.md](ledger.md#resume)). Nothing in the
resumption knows about turns, and so a run in three turns reaches the same outcome as one that is not
interrupted (the test says what was sampled). A process that ended in the middle of a turn without writing
`turn.ended` (a kill, a usage limit) is closed by the next one: `turn.ended` with the reason `interrupted`,
then the next turn. The team may answer between the crash and that resume (the journal is free once the process
is gone): a steer given then is read for the next turn's limit, though the `interrupted` end is written after it.

Because every turn after the first is a resumption, a consortium run starts only with lines that can be
resumed ([lines.md](lines.md#resuming-a-run-with-lines)): `harness run --human` or `--turn-usd 2` with a
line that is `{refuse: ...}` or does not say how it resumes is refused before anything is spent, with the same
message `harness resume` would give, instead of spending a turn and then being unable to continue.

A turn costs a session per cut: a session cut by the turn is a session used (`--sessions`). A run meant to
take many turns should give its provers more sessions.

## Off-peak

A run that is not urgent can wait for cheap hours (plan change PD3). `harness run --offpeak` (`RunConfig.offpeak`,
recorded in `run.started`, so a resumed run keeps it) starts a consortium turn, and each prover's session, only when
the host's pricing calendar for the run's model says the prices are at their off-peak rate ([m0-loop.md](m0-loop.md#prices)).
At a peak instant it writes a `turn.deferred` event (`scope` `turn` or `session`, `from`, the `nextStart` of the next
off-peak window, `until`, `bounded`) and waits. The turn's own clock (`--turn-minutes`) begins after the turn's wait, so that wait is not part of the turn. A session's
wait inside a running turn is: it counts against `--turn-minutes` and can end the turn with nothing done, so a run
that means to wait for cheap hours is better given a turn limit in tokens or dollars. `--offpeak-max-wait MINUTES` bounds each wait: when it comes first, `until` is `from` plus the
limit, `bounded` is true, and the work runs at the peak price; the sessions that follow in the same peak do not wait
again. The calendar is read against the wall clock (`RunOptions.wallClock`; the tests inject a clock and the sleep).
The option is refused, before anything is written, when the host's profile gives the run's model no pricing table, or a
table with no calendar. The calendar of the run's model is the one read, whatever other models a line chooses. The
report says how many dollars were charged at the off-peak rate (the multiplier applies to a charge whether or not
the option is on), how many waits there were, how many ran anyway and the minutes waited (the planned wait: a wait cut short by a stop counts in full).

## Breakpoints

With `--human` (and with any turn limit) a turn also ends at a breakpoint, an event that the journal
decides and a model does not:

| Breakpoint | When |
|---|---|
| `impasse` | Every open task of a problem is blocked; or, after `--impasse-attempts` finished attempts (default 8), the mean of the problem's success posterior is at or below `--impasse-posterior` (default 0.1). The posterior is Beta(1 + accepted, 1 + failed) over the problem's attempts whose outcome is `valid` or `invalid`; the attempts that were cut, aborted or errored say nothing about the proof. An attempt that is accepted ends the problem, so a problem that is still searched has no accepted attempt and its mean after n failed attempts is 1/(2 + n): exactly 0.1 at 8. The boundary is included, so the defaults fire at the 8th failed attempt, as "8 attempts" says (a test pins it). Also when a problem ends `unsolved` |
| `settled` | A problem ends `proved` or `refuted`: a certified result is worth a person's eyes before the run goes on |
| `disagreement` | A `judgment` node with `data.disagreement: true` is recorded: two informal validators did not agree (plan change PC9). The node is the lines' to write; the harness only reads it |
| `literature` | The intake step ([literature.md](literature.md)) kept a hit that a judge says proves or refutes the exact statement, with a quote that is in the fetched text (`settled`). Struck before any session is paid for; the problem waits, the account lists the source, its link, the verdict and the quote as data, and the next turn goes on without searching again. Only with `--lit` or an `intake` in the run's configuration |
| `vacuous` | The intake step's vacuity test: Lean proved that no values satisfy the statement's hypotheses. The same stop, before any session |

With the budget gate on ([scheduler.md](scheduler.md#the-budget-gate)), a problem the gate stopped after its probe is an impasse too: the turn ends with the `impasse` breakpoint (the gate's own, written whatever the attempt count is), the problem is not finished, and the next turn asks the gate again, with a new round of draws, after the team's answer.

The defaults (8 attempts, 0.1) are not tuned. They are a first guess that says "eight failures in a row and no sign of progress"; nothing in the repository measured them against runs, and a team that finds the run stops too early or too late changes `--impasse-attempts` and `--impasse-posterior`. The `disagreement` breakpoint has no producer yet: the node it reads is described in [lines.md](lines.md#the-judgment-node), and the breakpoint is tested with a line written for the test.

A breakpoint fires once for what it saw. `turn.ended.breakpoint` records it and the next turn reads that
back: a problem reported at an impasse is not an impasse again until it has made as many new finished
attempts as an impasse needs (the posterior is counted from the report on), a settled problem is not
reported twice, and a disagreement is reported once. So a hint that does not help is not answered by an
endless chain of one-attempt turns.

The ablation (`harness run --ablation`) measures lines against each other, and a turn boundary changes what
the models see, so `--human` and the turn limits are refused with it (`ablationRefusal`, exit code 2). Any
tool that runs configurations to compare them, `harness ablate` included, must call it for every config.

## The account

When a turn ends the run writes `turns/N/report.md` and `turns/N/report.json`. They are built from the
journal alone, by `buildAccount`, with no model call: the same journal gives the same account, and the
account of turn N reads the journal only up to the end of turn N, so it does not change when the team
answers later. It has:

1. a summary: why the turn ended, its limit, the problems (proved, refuted, with a candidate, waiting),
   what the turn and the run spent and what is left of the run's budget, the next turn's limit, and what
   the team is asked to do;
2. one section for each problem:
   - its state (its outcome, or `waiting`), its claim's status, and how it got there: every status change of
     its claim and of the parts of its decomposition, with the validation behind it;
   - the claims proved, computed and refuted, with their ids and who checked them: the validation, its
     method (fast check or kernel replay), the actor that recorded it, the prover and the attempt; and the
     edges the team signed, with their names;
   - the decomposition tree and its open leaves;
   - for each open leaf, the strategies tried (by `strategy`, and by subgoal where an attempt named one),
     the outcomes, and how the last failed one failed (failure class and detail, or how the session ended);
   - the counterexamples (`counter_model` nodes) and the obstructions (`obstruction` nodes);
   - the conjectures (`conjecture` nodes) with their evidence;
   - what runs next: the problem's `ready` tasks (what the next turn would start), then the problem's other
     tasks that are not over by status (`running` ones are those a turn cut; they go on when the run
     resumes), and the fleet's leading strategies for the claim and its parts, read from the fleet's
     `allocation` nodes: how many sessions each strategy was given, how many on the stronger model, and the
     success rate the fleet last read. A problem whose claim was certified when the turn ended says `proved`
     or `refuted` and that it closes when the run resumes; the team is asked to read it as settled. The account
     says so only when a valid `kernel_replay` validation of the claim made by this problem's own workbench
     (its `problem_id`) is in this journal. A claim that is `proved` or `refuted` for another reason (another
     problem that shares the statement, since a statement has one claim, or a status carried over by
     `--memory-from`) is shown as the claim's status with a note that this problem did not earn it, and the
     problem stays waiting or in progress, is not counted among the proved and is not asked about as settled;
3. the team's answers so far, and those since the turn before (for a turn that a crash left open, since its
   start: an answer given after the crash is news to the turn that follows);
4. the kinds of record the account has no section for, with how many there are (`unknownKinds` in the
   JSON): fingerprints, identifications, drift findings and the lines' other records are counted here and
   are in the journal, and a kind that is added later appears here until the account learns it;
5. for a run that started on the memory of earlier runs (`--memory-from`), a section with counts of what it
   carried (claims and the statuses that carried, attempts, lessons, nodes, edges, validations that count). The
   account covers this run's own journal: the inherited claims are not listed as the run's, but a claim of
   this run that an earlier run proved is shown with the status it carries. If the earlier directory has
   moved, the section says it could not be read and the account is written without it.

Only what the journal holds is in it. A status is the claim's status as the journal has it; the account
never calls a claim proved because a model, a node or a person said so.

### The narrative

`--turn-narrative` (or `consortium.narrative`) asks a model for a short text about the turn, written from
the account and nothing else (at most about 250 words, with a budget of its own: $0.25, charged to the run).
It is marked "written by a model, not part of the record". Every id it names has to resolve: a
`[cite: ID]` marker, or a bare id of a claim, edge, node, problem, attempt, validation or task must exist
in the journal (the check of M6's citations, [guards.md](guards.md), against the journal's ids), and a
reference to the literature, or an appeal to a known result, is refused. The model gets one chance to
correct itself. A narrative that does not pass is not kept: `turn.ended.narrative.rejected` says why and the
account says so. The call is a `model_call.finished` of the orchestrator at the site `turn.narrative`,
written before `turn.ended`, so the turn counts what it cost. It needs a model, so it is written and
tested with the faux provider; it has not run with a real one.

Three things about it are on purpose. It is a model call made after the limit (the turn's other calls are
refused there), with its own allowance of $0.25 that `--turn-usd` does not bound: the turn counts what it cost,
but it can end a turn over the dollar limit. Its markdown is not trusted: it was written from an account that
holds problem statements and hints, so HTML, images, links and URLs are removed from what is stored and shown
(`[cite: ID]` stays). And "say a claim is proved only when the account says so" is checked as well as asked: a
clause of the narrative that says a claim or problem it cites is proved or refuted while the journal has another
status (`open`, `computed`, `proved_informal`...) makes the narrative be asked again, once, and then be left out,
with the reason in `turn.ended.narrative.rejected`. The check reads plain statements and skips hedged ones
("not yet proved", "if it were proved"); it is not a check of what the prose means.

## The team's answers

Each answer is written to the journal under the person's name as actor (`human:NAME`; `--as NAME`, else
`SESHAT_USER`, else the login name). Several people may answer before one resumes. The commands refuse
while a process holds the run (the journal's lock), for a directory with no run, and for a journal whose
last line a crash cut (resume first).

| Command | Writes | Effect |
|---|---|---|
| `harness hint RUN_DIR --claim ID "text"` | A `hint` node on the claim, `provenance: "human"` | The next sessions on that claim, and on its decomposition's parts, are shown it in their briefing under "Hints from the team", said to be a suggestion and not a fact or a proof. When a line's `contextPacket` replaces the prompt (M4), the hints and what the team asks are added to the packet's tail in every request, never to its frozen prefix, so a packet does not drop them and the cache is not broken |
| `harness sign RUN_DIR EDGE_ID [--note TEXT]` | `edge.status_changed` to `human_signed` | The edge's status. It is below `lean_checked`, so no rule follows it: nothing is derived from it and no claim moves. It never lowers a status, so an edge that is already `human_signed` or `lean_checked` is refused |
| `harness steer RUN_DIR --focus CLAIM` | A `steer` node | The problems whose claim is (or decomposes from) it go first when the run resumes, and its sessions are told it was asked |
| `harness steer RUN_DIR --drop CLAIM` | A `steer` node | When the run resumes, the problem of that claim ends `aborted` (reason `dropped by NAME after turn N`) and its tasks are cancelled. The claim's status is not touched: dropping is not a verdict |
| `harness steer RUN_DIR --forbid STRATEGY [--claim ID]` | A `steer` node | A check whose proof follows the strategy (the label the model declared, or the one `classifyStrategy` reads from the text) is not run and the session is told why. For one claim and its parts, or for all |
| `harness steer RUN_DIR --turn-tokens N` / `--turn-usd X` / `--turn-minutes N` | A `steer` node | The next turn's limit, unless the resumption gives a flag |
| `harness lessons pending\|approve\|reject RUN_DIR [ID]` | A `lesson_decision` node, the journal accepts it from `human:NAME` only | With line M5, a lesson for the global scope waits for the team; an approved one is offered to every problem from the next session, a rejected one is never shown ([lessons.md](lessons.md#staged-promotion)). No claim moves |
| `harness resume RUN_DIR [--checkout DIR] [--turn-... ] [--turn-narrative]` | `run.resumed`, `turn.started` | The next turn. The same as `harness run --resume`. A flag of the limit wins over a steer and over the turn before's |

A focus or a drop names a claim that exists: the claim of a problem the run has begun. A problem that has
not begun has no claim yet.

### A person's sketch (CA14)

`harness solve --sketch FILE` gives the run your own informal proof, or a hint, before it starts: a text file of at most 20 000 characters (longer, empty or unreadable is a `RunSetupError`, before anything is spent). It goes with one statement: `RunOptions.sketch` of a run with several problems is a `RunSetupError`, and `harness run` has no `--sketch`. The run journals it once, right after `problem.registered`, as a `hint` node of the problem's claim with `provenance: "human"` and `sketch: true`, written by `human:NAME`, where NAME is the person the run is on behalf of (`--as NAME`, else `SESHAT_USER`, else the login name; `human:person` when a run has no name at all). It is evidence of what a person said and nothing more: no status of any claim is set or touched by it, and a proof that follows it is checked like any other.

It reaches two places, as unverified data and never as a system instruction. The outer prover's first briefing (the first session of each prover, not the later ones) gets a section "A sketch from NAME": the text quoted line by line, with a sentence saying it is informal, unchecked, possibly wrong, and that only Lean's check says a proof is right. It is not among the "Hints from the team", which are the team's answers to an account. And the planner's prompt of a refinement round ([scheduler.md](scheduler.md#refinement-rounds-plan-change-ca12-pa11)) has the same text under "A sketch from NAME", before the format of a blueprint; a prompt without a sketch is what it was. Both readers read the node from the journal, so a resumed run keeps it.

The screen is the hygiene the literature gives fetched text ([literature.md](literature.md)), with the lines kept (`screenSketch` in `@seshat/memory`): control, bidirectional and zero-width characters go, a run of three `<` or `>` becomes two so that the text cannot forge a delimiter, line ends are made `\n` and runs of empty lines one. It is not the strict screen of `screenProse` (a lemma's gloss, a lesson): that refuses code, `$`, `:=` and underscores, which a person's mathematics has, and the sketch is the person's own words, not a model's. Not run with a real model: `sketch.test.ts` checks the node and its actor, that no status moves, the first briefing and only it, the planner's prompt, the limits, and `harness solve`.

### A person's Lean sketch (plan change VL6)

`harness solve --sketch FILE.lean` and `harness campaign --sketch FILE.lean` give the run a blueprint in Lean, for instance one written from a leanblueprint dependency graph or a paper's plan. The file's extension decides: a name that ends in `.lean` is a Lean sketch, any other file is the text sketch above, read as it always was whatever it holds. A Lean sketch is a file of declarations in signature form that ends in the target:

```lean
import Mathlib

/-- The first step. -/
lemma aux_a (n : ℕ) : 0 + n = n := by
  sorry

-- uses: aux_a
lemma aux_b (n : ℕ) : n * 1 = n := by
  sorry

theorem my_target (n : ℕ) : n + 0 = n := by
  exact ... aux_a ... aux_b ...
```

- The holes are `aux_` lemmas whose whole proof is `sorry`; definitions (`def`, `abbrev`) and proved `aux_` lemmas may stand among them. Every name before the target starts with `aux_`, and nothing but `theorem`, `lemma`, `def` and `abbrev` (behind `open X in` if needed) stands there: the validator's own screen of the AUX region reads it, `sorry` allowed, `native_decide`, `#eval`, `axiom` and the rest refused. `import` lines the run's header has are left out; another `import` is refused.
- A hole may declare what it uses with `-- uses: aux_a` on the line above it, as in any blueprint ([scheduler.md](scheduler.md)). A hole nothing uses, directly or through `-- uses:`, is left out.
- The last declaration is the target: its statement must be the signed one (the same text, comments and white space aside), and its proof uses the holes and has no `sorry` of its own. The target stays the signed statement: a sketch that ends in anything else is refused before the signature is asked, with nothing spent (for a prose statement, after the one formalization call that signing needs), and so is a file the screen refuses or that is no blueprint. Lean is not asked before the run: whether the file type-checks is the run's first check.
- At most 200 000 characters (`MAX_LEAN_SKETCH_CHARS`); an empty or unreadable file is a `RunSetupError`.

The run gets line M12 with its option `blueprints` (added to whatever the defaults or the settings chose). When the problem is registered it journals the file once, as a blob, and a `lean_sketch` node of the problem's claim written by `human:NAME` (`human:person` without a name). Before the first outer session M12 reads it again (`readLeanSketch`), compares its last declaration with the claim's statement, checks it once with only its holes open, and records it as the problem's first blueprint: an `m12_sketch` node with `human: true`, the person's name and the file's blob, and no model call. It registers it at once: the holes become claims, the `decomposes_into` edge from the problem's claim to them gets its link lemma, which Lean checks, and each hole gets its pre-flight and its tasks like the holes of any blueprint. A problem that has a blueprint already is not read again, so a resumed run keeps it. When a person's sketch is there, the draft from the informal proof (`longProof`) is not made.

The run also sets M12's `kernelDecide` (unless the settings say otherwise), and the holes' pre-flights run at once, after the registration and before the first outer session: a sketch whose holes the battery closes is proved with no model call. That is the path of a computational certificate (plan change VL9): `splitRange` in `@seshat/induction` writes the Lean sketch of a finite claim over a range (`∀ n : ℕ, n < b → P n`) as `k` chunk lemmas `∀ n : ℕ, a ≤ n → n < b → P n` and the target proved from them, and the pre-flight tries `decide +kernel` first on each chunk ([scheduler.md](scheduler.md#pre-flight-plan-change-ca11)). A chunk it does not close is an ordinary hole. Each chunk is a task, so `maxInnerTasks` (default 8) bounds how many are worked: raise it with the number of chunks.

Nothing in the file is a fact: every hole is `open` until Lean accepts its proof through `validate`, the decomposition propagates only once Lean has checked its link lemma, and the certifier compares the final proof with the signed statement as for any problem. Not run with a real Lean or model: `sketch.test.ts` checks a five-hole sketch registered healthy with its link lemma checked, the refusals before any spend, and the extension rule; `holes.test.ts` checks the reading and the screen.

### What an answer can and cannot change

An answer changes what the models are told (a hint, a strategy ruled out), the order and the end of
the work (focus, drop), and the next turn's limit. It does not change a claim's status. Lean stays the
judge:

- a hint is a node of provenance `human`, in the briefing as a hint. A proof that follows it is checked
  like any other, and only the certifier's kernel replay makes a claim `proved` or `refuted`;
- a signature is a status of an edge, and `human_signed` does not propagate ([trust.md](trust.md#edges));
- a steer is a record. The one thing it does to a problem is to end it `aborted` (drop), which is an
  outcome of the problem and not a status of the claim;
- `forbid` binds the provers' checks only (`teamVeto` runs in `lean_check`). A proof a line submits through
  `validate` (M2's composed proofs, the refutation side's tries) is not vetoed: it is checked by Lean and the
  certifier like any other, and a strategy the team ruled out for the provers may still be tried there;
- a signature is not a status of a claim and carries none, but it can be erased: a line may lower an edge's
  status through the revocation path that already exists (M2 lowers an edge whose premise is revoked), and
  the journal accepts that for `human_signed` like for any status below `lean_checked`. The signature stays
  in the journal as an event, and the account reads the edge's status as it stands. A team that wants to
  know whether its signature still holds reads the edge, not its own earlier command.

The journal's invariants hold for these events like any others: `turn.*` is the orchestrator's alone, a
`hint`, `steer` or `lesson_decision` node is accepted only from an actor `human:NAME` (so no line or model can write one in
the team's name), nobody can edit one afterwards (`node.updated` of a hint or a steer is refused for every
actor, `human:NAME` included: a person who changes their mind writes a new hint), an edge reaches
`human_signed` only through an event of `human:NAME`, and a status change still needs its validation. What a person writes is a hint or a steer: both are text and
numbers the harness reads back with a check, and an answer that does not parse is ignored.

### Whose answers they are

The names are self-asserted: `--as NAME`, `SESHAT_USER` or the login name, with nothing to prove who typed
them. The journal's hash chain makes an answer tamper-evident, not signed. The harness keeps the team's
answers to the run they were given to: a run that starts on an earlier run's memory (`--memory-from`)
inherits its claims, attempts, lessons and edges, and none of its hints and steers (they are left out when
the earlier journals are replayed), so an old drop or an old forbidden strategy never applies to a new run
that happens to reuse a claim's id, and old hints are not shown to the new run's sessions. The earlier
run's turns are not counted either: the new run's first turn is turn 1.

`harness steer` writes one node for each flag it is given, one after the other. It is not atomic: if the
second write is refused, the first stays; the command prints each steer as it writes it, so the lines it printed say which were written. A second person who answers
at the same moment finds the journal locked and runs the command again.

## The files

| File | Role |
|---|---|
| `packages/orchestrator/src/turns.ts` | `Turn` (the count and the gate), `ConsortiumConfig`, `nextLimit`, `ablationRefusal`, `TurnEndedError` |
| `packages/orchestrator/src/consortium.ts` | `beginTurn`, `closeTurn`, `closeOpenTurn`: the turn's events |
| `packages/orchestrator/src/breakpoints.ts` | `Breakpoints`: impasse, settled, disagreement |
| `packages/orchestrator/src/account.ts` | `buildAccount`, `renderAccount`, `writeAccount`, the narrative |
| `packages/orchestrator/src/team.ts`, `team-command.ts` | The answers: recording them, reading them back (briefings, vetoes, drops, focus), the commands |

## Tested, and not yet

Tested with the faux model and a simulated Lean: each kind of limit, with the model's call count after the
turn; the sessions in flight and their carries; a line's one-shot calls counted in the turn; each
breakpoint and its re-arming; the account from a scripted journal; a hint in the next session's prompt; a
signature that propagates nothing (against a Lean-checked edge that does); each steer; the narrative
accepted and refused; the command line; and a run in three turns against one that is not interrupted. For
that last test the cut matrix was sampled, not covered, in three groups, each 3 x 3 or 3 x 2 token limits
for the first two turns with the last turn unlimited. M0 on two problems with five responses in all, no
certifier (1, 4,000 and 8,000 tokens, which fall after one, two and about four responses). The same with a
certifier, so that a cut falls on a candidate (the problems are certified once each, in whatever turn, and a
settled problem ends no turn a second time). M0 with line M2 (the only line in the matrix) and its refutation side, whose calls run beside the
provers (1, 3,000 and 6,000 tokens for turn 1, 1 and 6,000 for turn 2): the same twin, the same two calls of the
side, once each. Cuts by dollars, by time and by breakpoint are tested singly; M6, M11 and the fleet are not
in the matrix (they call no model in the background; M6's and M11's own resume tests cover their state), and
no matrix cell has more than three turns. Also tested one by one: the request refused at the point of sending
while another prover waits in a line's `briefing`; a line's one-shot call refused after the model is resolved;
a candidate certified at the limit, with a certifier that is down, and with none; a request the turn gate refused
(it leaves no response, no charge and no zero-cost attempt record); the refutation side cut while the problem
closes (recorded `stopped`, with the calls it made); the actor a line's memory view may write as (never
`orchestrator` or `human:NAME`); the account of a problem that shares a proved claim, and of one that took a proved
claim from an earlier run; a run on another
consortium run's memory (`--memory-from`); a team's answer that a line tries to rewrite or forge.

Not run: a real model (the narrative, and the effect of a hint on a model), a real Lean, a real wait
between turns. Not built: sending the account to a chat and taking answers from there (the account is a file
a person reads and the commands are run by hand), and `harness ablate`, which does not exist yet (the
refusal is `ablationRefusal`, called by `harness run --ablation`).
