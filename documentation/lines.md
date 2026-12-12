# Lines

The plan measures each mechanism as an ablation line (plan §6): a run with the line switched on
against a run without it, at equal budget, on the same problems. In the code, a mechanism is a
*line*: an object with an id, the lines it needs, and hooks that the orchestrator calls at fixed
points of a run. A run enables lines with `harness run --lines` or `--ablation`; with none, it is
exactly M0 ([m0-loop.md](m0-loop.md)).

The API is in `@seshat/lines`; the orchestrator runs it (`packages/orchestrator/src/line-runtime.ts`).
`packages/orchestrator/src/lines.ts` is the registry of the lines a run can enable. Every line is built but the suspended M7 and M9 (table below); a run that enables a line that is not implemented stops before it starts and says so.

## The lines

`LINE_ORDER` lists the lines in the order the plan builds and measures them (§7), which is not the
order of their numbers. The hooks of the enabled lines run in this order.

| Id | Adds | Package | State |
|---|---|---|---|
| `M1` | canonical identity and shared negative memory | `@seshat/memory` (the line is `packages/orchestrator/src/m1.ts`); the Lean identity will come from `@seshat/lean-meta` | built, with the text identity; run against a real Lean and model (2026-11-11 to 13) |
| `M10` | classical battery per subgoal before any model, domain router, ATP and SMT | `@seshat/classical` ([classical.md](classical.md#the-line)) | built, run against a real Lean and model (2026-11-11 to 13); ATP and SMT with reconstruction not run, z3-checked translation only |
| `M2` | variant graph and logical propagation, the prove/refute twin ([graph.md](graph.md)) | `@seshat/graph` | built; one smoke run on a real Lean and model (2026-11-13) ran without error and added nothing |
| `M11` | small models and fingerprints: certified refutations, candidate equivalences; with the option `graphs`, counterexamples on graphs ([models.md](models.md#the-line), [graphs](models.md#statements-about-graphs)) | `@seshat/models` | built, not run against Lean |
| `M12` | saturation kernel and subgoal scheduler: given-clause loop, weighted proof numbers, subsumption through Lean-checked instances, named holes as claims worked by inner provers, blueprints (holes that depend on each other, option `blueprints`), the escalation ladder ([scheduler.md](scheduler.md)) | `@seshat/scheduler` | built, run against a real Lean and model with blueprints, refinement rounds and the repair pass (2026-11-12 to 13) |
| `M18` | curriculum of variants, rung 1 of the ladder: special cases and weakenings of a hard problem, solved first with a capped share of its budget, their proofs reaching later briefings ([curriculum.md](curriculum.md)) | `@seshat/scheduler` | built, not run against Lean or a model |
| `M15` | diversity archive of alternative decompositions, rung 2 of the ladder: cells by depth, mechanism and region, a Thompson pick of the one a session extends, schemas of closed decompositions offered to other problems through the randomized inclusion ([archive.md](archive.md), [schemas.md](schemas.md)) | `@seshat/scheduler`, `@seshat/library` | built, not run against Lean or a model |
| `M4` | context compiler: a frozen prefix and a tail per request, premise selection, citable ids, `expand` and `graph_query` ([context.md](context.md)) | `@seshat/context` | built; one smoke run on a real Lean and model (2026-11-13) ran without error |
| `M6` | guards against hallucination, and drift detectors | `@seshat/guards` ([guards.md](guards.md)) | built; the near-equivalence and declaration predicates are injected until the Lean meta tool; run against a real model and Lean (2026-11-11 to 13) |
| `fleet` | fleet policy: Thompson sampling on verdicts | `@seshat/fleet` ([fleet.md](fleet.md)) | built; a subgoal is the claim until a line gives sessions another |
| `M3` | growing lemma library: proved auxiliary lemmas promoted when non-trivial and general, BM25 index, `library_search`, a drawn briefing section ([library.md](library.md)) | `@seshat/library` | built, not run against Lean or a model |
| `M7` | abductive engine, with direct reranking by a model | `@seshat/abduction` | suspended ([below](#suspended-lines)) |
| `M8` | inductive engine: data tables, classical conjecturing, executable hypotheses, the conjecture pool ([induction.md](induction.md#line-m8)) | `@seshat/induction` | built, not run against a real model, Lean or Sage |
| `M16` | program search for subgoals that carry a computable score (FunSearch-style islands, rung 2 of the ladder) ([induction.md](induction.md#program-search-line-m16)) | `@seshat/induction` | built, not run against a real model, Lean or Sage |
| `M13` | theory exploration and classical conjecturing: QuickSpec-style minimal laws, integer relations ([induction.md](induction.md#theory-exploration-line-m13)) | `@seshat/induction` | built, not run against a real model or Lean |
| `M14` | typed repairs and Lakatos-style repair ([repair.md](repair.md)) | `@seshat/repair` | built, not run against a real model or Lean |
| `M5` | lessons with counters: strategy lessons from accepted proofs, constraints from recurring failures, a drawn briefing section, deactivation by effect, global promotion staged under `--human` ([lessons.md](lessons.md)) | `@seshat/lessons` | built, not run against a model |
| `M9` | reranking from our own labels, without training | `@seshat/abduction` | suspended ([below](#suspended-lines)) |
| `M17` | extended environment: the run's Lean has more packages than the bench's ([lean-env.md](lean-env.md#line-m17-a-run-in-an-extended-environment)) | `@seshat/lean-env` | built, not run against Lean |

The plan's line M19, the bank of heuristic cards, is no line of its own: it is the fleet's option
`heuristics` (Ruling 32), because a later line's `beforeSession` does not see the strategy and the mode the
fleet decided, and a card must agree with both ([fleet.md](fleet.md#heuristic-cards),
[heuristics.md](heuristics.md)). `harness ablate --experiment heuristics` compares the fleet with and
without it.

The package of the suspended lines M7 and M9, `@seshat/abduction`, exists as a skeleton, with its dependencies in the lockfile.
`@seshat/lean-local` (the certifier on the host) is no line, and it is written
([certifier.md](certifier.md)).

### Suspended lines

`SUSPENDED_LINES` holds M7 and M9, the abductive engine (homology detection) and the reranking of
its candidates. They were suspended on 2026-10-20: semantic jumps found by deriving an expression
through the variant graph ([graph.md](graph.md)) do the same structural work, and more accurately in
practice. Their design stays in the plan, but they are not built: a run that enables one stops
before it starts and says the line is suspended, and the cumulative configs leave them out. The
direction noted instead, for when the core is ready, is problem reformulation (a sub-problem or
sub-expression, a more general or analogous problem, a problem in a higher dimension), toward one
native tool per major method of Pólya's *How to Solve It*.

### Cumulative configs

The plan's ablations are cumulative: each config adds one line to the one before, in §7's order.
`ablationLines(name)` gives the lines of a config: none for `M0`, and for a line, that line and
every line before it in `LINE_ORDER` but the [suspended](#suspended-lines) ones. `M1` is M0 + M1;
`M2` is M0 + M1 + M10 + M2; `M8` is every line up to M8 but M7. A suspended line stays in its own
config, so `--ablation M7` and `--ablation M9` stop and say why. `harness run --ablation M2` runs
that config, once all its lines are written: `--ablation M2` runs M1, M10 and M2 as they are built.

## A line

```ts
interface Line {
  id: LineId;                 // "M1", "M10", ... "fleet"
  title: string;
  requires: readonly LineId[];
  options?: JsonObject;       // the options and their defaults
  version?: string;           // recorded in run.started: change it when the line's behavior changes
  identity?: (env: { registry: Registry }) => StatementIdentity;  // how the run's memory names statements
  leanEnv?: (options: JsonObject) => string;  // the Lean environment the line puts the run in (M17)
  strategies?: readonly string[];  // the labels the line classifies attempts with
  resume?: LineResume;        // "stateless", "rebuild" or {refuse: reason}: how a run with the line is resumed
  rung?: number;              // the escalation ladder's rung the line works on (0 or absent: from the start)
  hooks: LineHooks;
}
```

`identity` is called once per run, before anything is written, and gives the `StatementIdentity`
the run's memory names statements with ([memory.md](memory.md)); without an enabled line that gives
one, it is the text identity. When an enabled line gives `strategies`, `lean_check` takes an
optional `strategy` argument, one of the labels (the union, when several lines give some): the
model declares what it is trying, and the call's `SessionCheck.strategy` and the attempt's
`FinishedAttempt.declaredStrategy` carry the declaration. A run without such a line offers the
tool exactly as M0 does.

`leanEnv` names the Lean environment the run is in ([lean-env.md](lean-env.md#line-m17-a-run-in-an-extended-environment)),
from the line's options, in place of the host's `LEAN_ENV`. The run builds its registry for it, refuses
to start unless it is resolved, and records its name and hash. Only a run with such a line also adds
the environment's extra packages' imports to the problem files and probes the Lean server for them: a
run in the same environment through the host's `LEAN_ENV` alone has the pin and the record, no imports
and no probe. `lineLeanEnv(enabledLines)` gives the name, with the line that does.

A run checks its lines before anything is written, and refuses to start, with every problem named,
when an id is unknown or listed twice, a line is planned but not implemented, a line it requires is
not enabled, two lines give the context packet, the statement identity, the Lean environment or `schedule`, a `rung` is not a whole number from 0, or an option is given
for a line that is not enabled, that the line does not have, or with another type than its default
(`resolveLines`). An option whose default is `null` means "not set": it has no type, and takes any
JSON value.
`run.started` records the enabled lines in `LINE_ORDER`, each with its options and version; a run
without lines records no `lines` key at all, as M0 always did.

### Resuming a run with lines

A run that its process did not finish can be resumed (`harness run --resume DIR`,
[ledger.md](ledger.md#resume)). The resumed run is a new process: whatever a line kept in memory is
gone, and the journal gives back only what was written to it. So a line says what it does about that,
in `resume`:

- `"stateless"`: whatever the line knows when a hook runs, it reads from the journal, the memory or
  the ledger (`problem.memory`, `problem.tasks`), or it is its options, so that a hook called in the
  resumed process does what it would have done in the first. A problem that the interruption cut
  gets the line's `beforeProvers` again if the cut came before its provers started, and its
  `afterProblem` again if it had not ended; those two hooks must be safe to call twice for one
  problem. The hooks a session calls (`beforeSession`, `briefing`, `afterAttempt`...) run for the
  sessions the resumed prover starts, as they would have.
- `"rebuild"`: the line keeps state in the process, and has the hook `resumeProblem`, which rebuilds
  it for a problem from the journal and the memory. The state is written down as the line goes
  (typically as nodes of its own kind), and `resumeProblem(problem, held)` reads it back. In a
  resumed process the harness calls it where it would have called `beforeProvers`, for every problem
  the process works on: one that was begun, and one that was not, which the line then starts as
  `beforeProvers` would. `held` (`ResumedProblem`) is what the journal holds of the problem: whether
  it was `begun` (a prover had started), its `attempts` (id, prover, session, claim, and whether the
  interruption cut it), the provers that had `endedProvers`, the model calls charged by site
  (`modelCalls`), and the claims the problem `workedClaims`. A line with `rebuild` and no hook is
  refused, as is one that says nothing. `beforeProvers` is not called for it in a resumed process.
- `{refuse: reason}`: the line keeps state that the journal cannot give back. A run with the line is
  not resumed: `harness run --resume` stops before it writes anything, and names the line and the
  reason.
- Absent: the same as a refusal. The harness cannot tell what a line keeps, so a line that does not
  say is not resumed with.

A resume compares each line's `version` with the run's record and refuses another. Writing new kinds of
nodes is a change of version: M2 is `m2-2` and M6 `m6-2` (they began to write the nodes they rebuild from), M11 is
`2` (its `beforeProvers` became safe to run twice), the fleet is `fleet-2` (it began to sample settings, to explore, to discount by run and to write step DAGs), M1 is `m1-2` (its
"already tried" section names a configuration other than the session's) and M6 `m6-3` (its question carries the anti-sycophancy
instruction). A run begun before a bump cannot be
resumed after it.

Today M1 and M11 are `stateless` (everything they know they read from the memory; M11's `beforeProvers` skips what the
memory shows done), and M2, M6 and the fleet
rebuild: M2's work on a problem (the twin, its short names, the proofs tried, the refutation side
that runs alongside the provers), M6's detector counts and pending notices, and the fleet's width
gate and sticky strategies are read back from nodes the lines wrote as they went
([graph.md](graph.md#resuming), [guards.md](guards.md#resuming), [fleet.md](fleet.md#resuming)).
`LineResume`, `ResumedProblem` and the hook are additive to the line API: a line that declares
`"stateless"` or a refusal is unchanged.

## The hooks

Every hook is optional and async. They run in `LINE_ORDER`, at these points:

| Hook | When | What it may do |
|---|---|---|
| `beforeProvers(problem)` | Once per problem, after its reference type is known, before any prover starts. | Submit proofs or refutations through `validate`, add claims, edges and nodes, or settle the problem. Once a proof of the problem's claim passes, the remaining lines' `beforeProvers` and the provers do not run. |
| `beforeSession(session)` | Before each session, before its attempt is recorded. | Change the session's model, declare its strategy or subgoal, sample its `settings` (temperature, thinking level...) and say whether the exploration floor drew its strategy (all recorded on `attempt.started`), skip the session, or stop the prover. A later line's model, strategy or subgoal wins, `settings` merge key by key with a later line's key winning; the first `skip` or `stop` is taken. `temperature` (0 to 2) and `thinking` act on the session; a value outside those is a line failure. |
| `briefing(session)` | Before each session, after `beforeSession`. | Give a titled section for the session's opening message, after the notes, the file and the last check. |
| `briefingSections(session)` | Right after the same line's `briefing`. | Give several titled sections at once (the fleet's directive and step plan). The sections go where `briefing`'s would, and `reviewBriefing` sees them all alike. |
| `tools(session)` | Before each session. | Give the prover extra tools, as neutral specs (name, description, JSON schema of the arguments, `run(args, signal)` returning text) that the orchestrator adapts to pi tools. A failing call goes back to the model as a tool error. Names are lowercase letters, digits and `_`, and may not clash. |
| `contextPacket(session, request)` | Before each model request of a session, the first one and the wrap-up included. | Return the whole context of the request (M4): it replaces every message after the system prompt and the tool declarations. A string is the request's one message, compiled again for every request. `{ prefix, tail }` is a prefix the session freezes and a tail for each request ([below](#the-context-packet)). Undefined leaves the request as it is. At most one enabled line may give this hook. |
| `rewriteCheck(session, proposal)` | Before each `lean_check` runs, before `beforeCheck`. | Rewrite the aux region about to be checked, with a `note` that goes after the check's answer (M12 with `blueprints` drops `import` lines the header already has, which the screen refuses). The checked and recorded file is the rewritten one. Lines are called in this order, each with the proposal as the lines before it left it. A line that fails here ends the session as in `beforeCheck`. |
| `beforeCheck(session, proposal)` | Before each `lean_check` runs. | Reject the call, with a reason the model reads as a tool error. The file is not sent to Lean, and the call is no check: no validation, not counted, its declared strategy not recorded. The first line in this order that rejects is taken. It guards the prover's calls only: certification is no `lean_check`, and no hook sees it ([m0-loop.md](m0-loop.md#certification)). |
| `afterCheck(session, check)` | After each `lean_check` of a session. | Stop the session with a reason (a drift detector). The attempt ends with `stoppedBy: "line:<id>"`, and the model is not asked for notes. A check that makes the candidate still ends the session as `solved`, and so does a file the classical battery completed (`check.battery.completed`). With `RunConfig.sorryBattery` on, the battery has already run on the check's `sorry` when this hook is called: `check.battery` says how many it closed, while `check.submission` and `check.report` stay the model's own check. Or give a `notice`, text added to the answer of this check, which the model reads next (the repeat rule of M6, [guards.md](guards.md#the-repeat-rule)). |
| `reviewBriefing(session, sections)` | After the lines' `briefing`, before the session starts. | Drop or reword the sections the session gets (keep the title), never add, replace or reorder one: every title returned must be one it was given, in the same order, or the line has failed. Each line gets the list as the lines before it left it; undefined keeps it. |
| `afterAttempt(problem, attempt)` | After each session, before `attempt.finished`. | Return the attempt's classified strategy, the premises its proof uses, a typed summary of its failure, and the notes the prover's next session starts from: they go into `attempt.finished` (the notes into the prover), a later line's fields winning. The journal keeps the notes the model wrote; an empty string leaves the next session with none. Not called for a session the harness failed. |
| `afterProver(problem, end)` | After a prover has ended: its sessions are used, it solved the problem, it ran out of budget, was stopped, kept failing, a line stopped it, or the budget gate skipped it (`end.stop` is `gate`). | Learn how it ended (`end.stop`). Not called when the harness failed in the prover, which ends the problem. |
| `afterProblem(problem, end)` | After the provers, before `problem.finished`, for every problem whose `beforeProvers` point was reached. | Record what the problem taught. Its signal is the run's, not the problem's, which is aborted once the problem is solved. The problem's own candidate is certified before it, and what this problem's lines submitted ([`validate`](#validate)) is certified after it; so the `outcome` it is told is the problem's own so far: `proved` when its own candidate was certified, never `refuted` (a line's refutation is certified after the hook), and never `proved` because another problem proved a claim they share. |
| `schedule(problem, ready)` | Between the outer sessions of a prover and after the last one (the scheduling line only; at most one enabled line gives it). | Choose which of the problem's `ready` tasks, those it proposed, to work on and give the work (`ScheduledTask`: the task, why, and `run(owner)`, which answers `{ended: "done" \| "failed", reason}`; optional `sessionUsd`, what a session of the task is expected to cost from the line's own sessions, which the budget gate prices the task with instead of the prover sessions' mean). The orchestrator starts the task, awaits `run`, and ends the task by the answer; `done` is refused if the task's criterion does not hold. See [Scheduling](#scheduling). |
| `assignOwners(problem, ready)` | Before `schedule` chooses. | Give an owner, through `problem.tasks.assign`, to the `ready` tasks a line proposed (the fleet does, Ruling 29). Every line that gives it is called, in `LINE_ORDER`, and the last assignment stands. |
| `runTask(problem, task, owner)` | In the schedule step, before `schedule` chooses, for the first `ready` task that this line proposed (a line that is not the scheduling line; M18's variants). | Do the work on the task and answer `{ended: "done" \| "failed", reason}` (`TaskEnd`). The orchestrator starts the task and ends it by the answer, as for a scheduled one. See [Scheduling](#scheduling). |

A hook that throws is a failure of the harness, named after the line and the hook (`line M6 failed
in afterCheck: ...`). In `beforeProvers` or `afterProblem`, the problem ends as `error`, except that
a proof already found stays found (`candidate` or `proved`, with the failure in the reason, as when
certification fails). For `afterProblem` that includes a refutation of the problem's claim that its
lines submitted and that was certified after the hook failed: the problem ends `refuted`. In
`beforeSession`, `briefing`, `reviewBriefing`, `tools`, `afterAttempt` or `afterProver`, the prover
stops, the problem's other provers with it, and the problem ends as `error` unless a proof was
found. In `contextPacket`, `rewriteCheck`, `beforeCheck` or `afterCheck`, the session ends with an error, and the
prover goes on as after any failed session.

## What a hook gets

The problem's context (`ProblemContext`):

| Field | What it is |
|---|---|
| `line`, `runId`, `problemId`, `claimId` | Who and where. `claimId` is the problem's claim: in a run with lines it is the memory's claim for the problem's statement, which another problem with the same statement shares. |
| `target` | The theorem: its full name, its statement in signature form, the problem's file and its sketch. |
| `domain` | The problem's domains, such as `msc:11`. |
| `memory` | The run's `MemoryStore` ([memory.md](memory.md)), writing as `line:<id>`. A line never touches the journal: its store has no access to it. |
| `registry` | The run's capability registry. Calls through it are tool runs in the journal; pass `actor: "line:<id>"`, and the attempt inside a session. |
| `llm` | One-shot model calls, without tools: `complete({system?, prompt, maxTokens?, model?, site?})` returns the text, its cost, the model and the call's id; `completeJson(problem.llm, {..., schema})` returns an answer checked against a schema ([below](#llm)). |
| `validate` | Submits a Lean proof of a claim, or of its negation, through the validator. |
| `budget` | The problem's budget as it stands: its limit, what was spent, whether it is exhausted. With the budget gate on ([scheduler.md](scheduler.md#the-budget-gate)) it also has `ask(request)`: a line about to make a paid launch (`session`, `task` or `judge`, with its estimate in dollars and, if it has one, its own chance of success, a number from 0 to 1 or the call is refused) asks whether the gate lets it, and gets `{action, by, reason, exploration}` back; every answer is journaled as `budget.gated`. Absent without the gate; a line that does not ask is unaffected, and its tasks are still gated by the runtime. |
| `tasks` | The problem's task ledger ([ledger.md](ledger.md)): its tasks, read-only, and a way to propose more ([below](#tasks)). |
| `log` | A line of the run's progress log, prefixed with the problem and the line. |
| `decide` | Optional: `decide({site, type, ...})` puts a typed question to the run's decision backend ([decide.md](decide.md)). Absent unless the run switched it on. Its answer only orders work, and a line that uses it lets an interruption through (`isInterrupted`) and re-reads its decisions on resume, so that none is paid twice. |
| `signal` | Aborted when the problem ends: solved, out of budget, or the run stopped. |
| `options` | The line's options: its defaults with the run's values over them. |

`ProblemContext.human` is true in a consortium run (`--human` or a turn limit): a line that would change what every later problem sees never does it directly there (M5's global lessons, [lessons.md](lessons.md#staged-promotion)). `ProblemContext.ranking` is the run's models, weakest first, and its budget class (`ModelRanking` of `@seshat/memory`): what a line needs to
say that one configuration was weaker than another. A session's context (`SessionContext`) adds the prover, the session's number and the most it may
have, its attempt id (recorded only after `beforeSession`; a skipped session's id is never
recorded), its model, the prover's regions as the session starts, and the strategy and subgoal
`beforeSession` declared. The model's own declaration, through `lean_check`'s `strategy` argument,
is on each `SessionCheck` and, for its last one, on the `FinishedAttempt`. From `briefing` on, `settings` and `exploration` are what
`beforeSession` sampled for the session.

It also has `draw(items, options?)` and `drawn`, the randomized inclusion of unverified items
([memory.md](memory.md#randomized-inclusion)): in `beforeSession` a line passes the ids of the lessons,
schema hints or other unverified items it selected, shows only the ones `included`, and the orchestrator
records the two lists on `attempt.started`. A claim is never drawn. `drawn` gives what the session's
draws included and withheld to the hooks after `beforeSession`, which cannot draw.

### The context packet

A line's `contextPacket` hook (M4) answers a string or a `FrozenPacket`. A string is the whole
request, recompiled before every request, as it was before Task 24. A provider's prompt cache
covers a request from its first byte up to the first byte that differs from an earlier request, so
a packet that is compiled again can change near its start, and then the system prompt and the tools
are all the cache covers. `{ prefix, tail }` is the answer for a packet that must keep it valid
(plan change PE5):

| Field | What it is |
|---|---|
| `prefix` | What the session starts from and keeps: the objective, the useful facts, the candidate premises, what was already tried, the active lessons and the draws of Task 23. The session freezes the prefix of its first request that answers one and sends it, byte for byte, on every later request of the session, the wrap-up included. The `prefix` of a later answer is not read; the first time a session's line answers a different one, the progress log says so (`line M4 answered a prefix that differs from the frozen one; the session keeps the first`), once per session. A line that returns `request.prefix` is not told off. A new session freezes its own. |
| `tail` | What changes from request to request: the sketch's state, the last raw Lean feedback, the budget left. Read on every request and placed after the prefix. |
| `facts?`, `newSince?` | The option that brings what is learned during a session to the model before the next session: `facts` is one short text for each fact known now, and the facts of the first answer are those the prefix holds. With `newSince: N` (a whole number from 1; absent or 0: off), the facts of a later answer that the first did not have are listed at the end of the tail under "New since this session started:", in the order given, at most N of them and a last line "(k more)" for the rest. Nothing else of the prefix moves. A line that uses `newSince` sends `facts` from its first answer: if the first answer has none and a later one has, every fact counts as new, including the ones the prefix holds. |

The request the model gets is the system prompt and the tools, then one user message of two texts:
the prefix and the tail (the tail is left out when it is empty). `PacketRequest.prefix` is the
frozen prefix from the second request on, so a line may return it as it is and not compile it
again. A line that answers a string on one request and a `{ prefix, tail }` on another is read
request by request: the prefix is frozen at the first `{ prefix, tail }`. An answer that is
neither a string, nor undefined, nor an object with two strings (and well-formed `facts` and
`newSince`) fails the line in `contextPacket`, which ends the session with an error.

A packet replaces the session's opening prompt, which is where the sections of the briefing and the research
team's answers ([human.md](human.md#the-teams-answers)) are written. So that a packet does not drop what the team
said, the harness adds the team's sections (the hints, and what the team asks) to the end of the packet's message in
every request: after a string packet, and after the tail of a `{ prefix, tail }` one, never in the frozen prefix. The
lines' own briefing sections are the line's to put in its packet.

The frozen prefix is the harness's guarantee that the bytes are the same; the provider's cache is
what pays for it. `--cache-retention none|short|long` asks the provider for that retention on every
request of a session (pi-ai's `cacheRetention`; [m0-loop.md](m0-loop.md#budgets)). The report gives
the cached input tokens and the dollars per problem with a proof, so that a frozen prefix and a
packet compiled again are compared on cost and solve rate, which Task 14 does (`harness ablate --experiment packet-mode`, with the `recompiled` mode as the packet compiled again). The
effect on a real provider's bill has not been measured: the tests read it from pi-ai's faux
provider, which caches the longest common prefix of a session's requests.

### Packet modes

`--packet-mode` (`RunConfig.packetMode`, recorded in `run.started` when given) chooses how a session's requests are built from the
packet (plan change PD2). `prefix_tail`, the default, is the behaviour above. `append_only` compiles the packet for the first request
only, as the opening message, and sends the session's own messages after it as they come: the model's outputs and the tool results,
never rewritten, so that each request starts with every byte of the one before it and the provider's cache can read the whole
history, where `prefix_tail` gets hits on the frozen prefix alone. The hook is not called again in the session; what the
line would have said is new since the session started goes into the next session's prefix, which is compiled afresh. `recompiled` is
not for use: it is the measurement arm of PE5, a prefix and tail compiled for each request with nothing frozen, so that the frozen
prefix is compared with a prefix recompiled each time. A line cannot tell which mode it is in; the mode is the session's.

`append_only` trades the cache for the context: a long history is read at each request, and the model sees an old tool result as it was.
It is kept only if it does not lose solves against `prefix_tail` (`harness ablate`, the `packet-mode` experiment compares dollars per
solve, the solve rate and the mean context size on the same seeds and budget; [ablate.md](ablate.md)). Nothing here has run against a
real provider. The tests read the faux provider, which caches the longest common prefix of a session's requests: they check that the
history is byte-identical across requests in `append_only`, and that dollars and the cache ratio differ between the modes on a
scripted session.

### The reasoning of a tool-call loop

A provider that thinks refuses a request (HTTP 400) in which an assistant message that called tools comes back
without the reasoning it was answered with (the field is `reasoning_content` in OpenAI-compatible APIs). A packet
today leaves no assistant message in the request, so the case does not arise from it; but any code that rewrites or
compiles a session's history and keeps such a message (a mode that keeps the history, `SessionOptions.rewriteHistory`)
could drop the thinking. The harness therefore passes every request's messages through `keepReasoning`
(`orchestrator/src/history.ts`): an assistant message with tool calls and no thinking gets back the thinking blocks of
the message it was made from, matched by tool-call id; one that matches nothing is left as it is.
It is tested against a fake OpenAI-compatible server that answers 400 when the reasoning is missing: with the guard
removed, a session whose rewrite drops the thinking fails. Not run against a real provider.

### Claims a line states

`memory.ensureClaim` takes a statement in signature form (the binders, then `:` and the type; a
bare proposition is refused, [memory.md](memory.md#statement-form)). A claim about the problem's
own definitions (a variant, a subgoal, a negation) takes the problem sketch's prefix as its
header, so that the names the problem defines resolve in its reference file
([memory.md](memory.md#claims-about-the-problems-own-definitions)):

```ts
problem.memory.ensureClaim({ statement: "(n : ℕ) : 2 ∣ n → P n", header: problem.target.sketch.prefix, parentId: problem.claimId, origin: "line:M2" })
```

### `llm`

Each call is charged to the problem's ledger, so a line spends the same budget as the provers,
and is recorded as `model_call.finished` from `line:<id>`, with the request and the response kept
as blobs (`requestHash`, `responseHash`) and the call's cost and tokens. A call fails when the
problem has ended, when its budget is spent, or when the model answers with an error (the failed
call is recorded too). The model defaults to the run's, with the run's thinking level.

**Site.** Give every call a `site`, a short dotted name for where in the harness it is made:
`graph.attempt`, `abduction.rerank`, `conjecture.relevance`, `fidelity.review`. It is recorded on
the call's `model_call.finished`, and the report adds the spend up by site, so that one can see
what share of the budget each place takes ([ledger.md](ledger.md#sites)). A call without a site is
recorded as `<line>.unlabeled` (`m2.unlabeled`); a site that is not made of dotted lowercase words
is refused before the call is paid for. The provers' sessions are the site `prover.session`.

**`reuse`.** A request with `reuse: true` is a pure function of its request: when the journal holds an `ok` call of the same line, problem and site with the same model, system text, prompt and token limit, the recorded answer is returned and nothing is charged or written. A line whose work a process may cut sets it (M12's inner sessions do), so that a resumed process does not pay twice; the prompt must hold what makes a call new, such as the session's number.

**`depth`.** `LlmRequest.depth` (optional, a whole number) is the DP7 depth the call is made at: absent or 0 for the problem's own work, 1 or more for a hole's local redraft (M12's `planner` call that drafts a hole of nesting n is at depth n, [scheduler.md](scheduler.md#local-recursion-on-a-hard-hole-dp7)). It is not sent to the model and not part of the request blob; a role's `deeper` model and settings serve it at 1 or more, and `model_call.finished` records it then (plan change MM1, [models-setup.md](models-setup.md#roles-a-model-and-settings-for-each-place-a-model-is-called-ca15-ca23)). `HoleSessionRequest.depth` is the same for a hole session: 1 or more for a session on a hole of a redraft (its nesting less one).

**`completeJson`.** `completeJson<T>(problem.llm, {system?, prompt, schema, site?, ...})` is for every
one-shot call whose answer a program reads. `schema` is a `JsonSchema` of `@seshat/registry`, the subset
manifests use; the call adds it to the prompt, so the prompt describes the content and not the
format. The answer is read as JSON (bare, in a code fence, or the outermost object or array of a
text), and checked. When it is not JSON or does not match, the model is asked once more with its
refused answer and what was wrong. A second failure rejects with a `JsonAnswerError`: the problems
of each answer, the two calls' ids and the last text. The retry is a call like the first: it is
charged to the problem's budget and recorded as its own `model_call.finished`, with the same site.
A call that fails (the budget is spent, the model errs) is not retried. The result has the
checked `value`, the text, the cost of every call made, and the ids of the calls (`modelCallIds`).
`completeJson` is a function exported by `@seshat/lines`, not a method a line has to find on its
`Llm`: the member `Llm.completeJson` is optional, so that an `Llm` written before it existed (a test
double, a wrapper) is still an `Llm`. The function uses the member when the `Llm` has one and
`withJson(llm.complete)` when it has not, so the same single retry applies either way. The `Llm` of a
line's context has the member. `withJson(complete)` builds an `Llm` from a plain `complete`, for the
orchestrator and for tests.

### `judge`

`judge(problem.llm, {prompt, site, k, options, models?, system?, maxTokens?})` is for informal judgments that Lean cannot
decide (a conjecture's relevance, a statement's fidelity, a rerank) and never for what Lean can (plan change PC9). It makes `k`
independent calls (one after the other, so the journal has them in order), each a `completeJson` that must answer with one of
`options` (`{verdict, reason?}`), and returns the `votes` (answer, model, call id, reason), the `result` (the majority label,
undefined without a strict majority), `disagreement` (some vote differs) and the summed `cost`. With `models`, call `i` goes to
`models[i % models.length]`, so the votes are cross-model. With `{min, max}` instead of `options` each call gives a
`score` and the result is the mean; `disagreement` is a spread over `spread` (0.25) of the scale. A call that fails or does
not fit the schema twice gives no vote (its message is in `failures`); all of them failing rejects. `disagreement` is a
reason to escalate (a human breakpoint with `--human`, otherwise the claim stays unsigned), never a verdict: what `judge`
returns changes no claim's status. Every call's system prompt starts with `ANTI_SYCOPHANCY` (below), and its prompt must not
contain another agent's verdict.

**Anti-sycophancy (PC10).** `ANTI_SYCOPHANCY` is one fixed sentence: *Be truthful. The statement may be false, and a
counterexample is as valuable as a proof. Do not defer to how the task is phrased: disagree when the evidence warrants it.*
`withAntiSycophancy(system?)` puts it in front of a system prompt. `judge`, the fleet's step-DAG prompt and M6's question
about an open conjecture ([guards.md](guards.md#neutral-framing)) carry it; a line that writes another prompt that judges or
reranks does the same. No prompt of the harness shows a model another agent's verdict.

### The judgment node

Two informal validators that disagree are recorded by the line that runs them (plan change PC9) as a node
`kind: "judgment"`, on the claim judged, with `data.disagreement: true`. The other fields are the line's own;
the harness reads `data.subject` (a short text, "the step from n to n+1") for the breakpoint's message. A
`judgment` node without `disagreement: true`, or with another value, records a judgment that agreed. The
harness reads the node and nothing else about it: a `disagreement` breakpoint ends the turn once for each such
node ([human.md](human.md#breakpoints)), and the account lists it. No line writes one yet; PC9's `judge` helper,
when it exists, should write exactly this shape.

### Interrupted work

A consortium run ends its turns by itself ([human.md](human.md#turns)): after the limit no model call is
sent, and `problem.llm` (and `session.llm`) throw `InterruptedError` of `@seshat/lines` (the harness throws
its subclass, `TurnEndedError`; `isInterrupted(error)` is true however many layers wrapped it). The
interruption is not a failure, and the contract for a line is:

- it records nothing as an end, a failure or an exhaustion: no `end: "error"`, no "gave up";
- it leaves its durable state (nodes, edges, claims) as it was, so that the run resumed from the
  journal rebuilds the work from what the journal holds and does it again from where it was (the model
  calls the journal holds count as made; a call the interruption refused was never made);
- it does not retry: the next call would be refused too;
- an optional mechanism that only logs a failure (`soft` in M2) logs that it was interrupted.

A line that does not catch errors from `llm` needs to do nothing: the error reaches the harness, which
reads the problem as waiting. A line that does catch them (M2's refutation side, which runs alongside the
provers and is not awaited until `afterProblem`) must follow the contract. M2 is the only line of today that
calls `llm` in the background; the context compiler, M6's judges and M11 will have the same rule. The fleet's step-DAG
call ([fleet.md](fleet.md#informal-first-sessions)) and `judge` (above) follow it: the fleet records no failed try and
gives the prover's place back, and `judge` rethrows the interruption at once, asks no more calls and returns no
partial judgment (a vote from fewer calls than asked is never returned as a complete one).

### `tasks`

The ledger holds the work of a problem as tasks ([ledger.md](ledger.md)): the provers' own, and
the ones lines ask for. A line reads it and proposes; it never writes it. Only the orchestrator
appends task events, and the journal refuses them from anyone else.

| Method | What it gives |
|---|---|
| `list({statuses?, kinds?, claimId?, owner?})` | The problem's tasks, in the order they were made, as `TaskInfo`: id, kind, status, the reason of its last move, owner, claim or edge, dependencies, acceptance criterion, budget, parent, proposer, title, what it waits for. |
| `get(taskId)` | One task of the problem, or `undefined`. A task of another problem is not shown. |
| `ready()` | The tasks that may start now: `ready`, owned or not. |
| `routings(taskId?)` | The routing decisions about a task, or about the problem's tasks ([ledger.md](ledger.md#routing-decisions)). |
| `propose(task)` | Asks for a task. Returns `{accepted: true, taskId}` or `{accepted: false, reason}`. |
| `assign(taskId, owner, reason)` | Changes the owner of a task of the problem that has not started (`task.assigned`). Returns `{assigned: true}` or `{assigned: false, reason}` for an owner that is not an actor name, a task that started or ended, or one of another problem. |

A proposal is `{kind, claimId?, edgeId?, dependsOn?, acceptance, budget?, parentTaskId?, title?}`.
It names neither a status nor an owner; if a line sends them, they are not read. The orchestrator
makes the task the problem's, `pending`, proposed by `line:<id>` and owned by it, and moves it to
`ready` when what it depends on is `done`. It refuses, with a reason and without writing
anything, a dependency or a parent that is not a task of the problem, a claim or an edge that does
not exist, a criterion of the wrong shape, a budget that is not made of non-negative numbers, and
the two hundred and first task a problem is proposed. A proposal that names no claim and no edge is
about the problem's claim. Running a proposed task, and choosing among the `ready` ones, belong to
the line that schedules work (M12, [below](#scheduling)); the fleet chooses owners; a task that nobody runs is `cancelled` when the
problem ends.

### `validate`

`validate({claimId, proof, aux?, negation?, attemptId?})` is the only way a line raises a claim's
status, and it goes through the same validator as the provers' checks. The rule holds by
construction: a line's store has no method that raises a status, and the journal makes a claim
`computed` only with a valid validation of that claim, and `proved` or `refuted` only with a
certified one ([trust.md](trust.md#the-journal-enforces-it)). `validate` itself reaches the fast
check at most: the certification of what it recorded comes when the problem ends
([m0-loop.md](m0-loop.md#certification)), so a result says `computed` and never `proved`.

A line has one other way to change a status, and it only lowers it: `memory.retractClaim(claimId,
{reason})` takes back a claim whose status rested on something that was withdrawn. It is the single
named exception, and its limits are in the store, not in the line's good conduct. It chooses the
lower status itself, among the revocation transitions of the status table
([trust.md](trust.md#claim-statuses)): a `computed` claim goes back to `open`, a `proved`, `refuted`
or `proved_informal` one becomes `retracted`, and an `open` or `retracted` one stays as it is, so it
raises none and does not reopen a retracted claim. It refuses a blank reason, and the journal
records the change as written by `line:<id>`. M2 is its only caller, to withdraw a claim that held
only through a composed proof whose premises are gone ([graph.md](graph.md#composed-proofs)).

- A proof of the problem's claim goes to the problem's workbench, as a prover's would: a valid one
  makes the claim `computed`, becomes the problem's candidate, and ends the problem's search.
- Any other claim, and any negation, gets a workbench of its own, built on first use from the
  claim's reference file (`MemoryStore.referenceFor`) and kept for the run. A valid proof makes
  that claim `computed`, and the certifier makes it `proved` when the problem's lines are done.
  The first valid proof of the claim is its candidate, whichever problem's line sent it, and that
  problem certifies it; a later valid proof from another problem is recorded as a validation and is
  nobody's candidate. A reference file that does not compile makes every submission for it invalid,
  with the reason; one Lean did not answer for is tried again next time. A line cannot change that file: the claim's reference
  is the problem's own file or the one rebuilt from its journaled statement and header
  ([memory.md](memory.md#reference-files)).
- A valid proof of the negation is recorded as a validation with `negation: true` and changes no
  status when it is submitted. When the problem's lines are done it is certified, and a certified
  one makes the claim `refuted` ([trust.md](trust.md)); for the problem's own claim that is also
  what ends the problem as `refuted`. The first valid proof of each claim, and of each negation,
  is the one certified in a run (the problem's own claim has the problem's workbench, and its first
  valid proof is the problem's candidate).
- A file with holes is not a validation, as for the provers. An informal claim cannot be
  validated.

The result gives the verdict, the `validation.finished` id when the check was recorded, the claim's
status after the check, the reasons, and the validator's report.

`ProblemContext.holeSession` and `holePreflight` (M12 only, optional): a session with tools on a claim's small file, and the pre-flight tests of a claim ([scheduler.md](scheduler.md#hole-sessions-plan-change-ca10)). A hole session's checks, and only they, let scratch commands through (`#check`, `example`: `Workbench.check`'s `scratch`, [validator.md](validator.md)); a file that holds one is never valid. `HoleSessionResult.progress` (optional, `{ first, last }`) is how far the file was from done at the session's first and last check that Lean answered (`leanStatus` `valid`, `sorry` or `lean_error`): Lean's errors plus the `sorry` it reports; absent when Lean answered no check. M12 reads it to continue a hole that progresses (plan change VL3, [scheduler.md](scheduler.md)); it is no status. `HoleSessionResult.best` (optional, `{ submission, errors, sorries }`) is the best checked state of a session that ended as `oscillation` (plan change IS4, [m0-loop.md](m0-loop.md#oscillation)): the regions of its first check that Lean answered with the fewest errors and then the fewest `sorry`; M12 records it and starts the hole's next session from it. `HoleSessionRequest.card` (optional, `{ avoid }`) asks for a heuristic card after the prompt, none of the ids in `avoid`; the orchestrator picks it from the run's bank (`holeCard`), and `HoleSessionResult.card` (optional) is the id it gave, absent when none was left ([scheduler.md](scheduler.md#a-session-that-oscillates-plan-change-is4)). `HoleSessionRequest.name` (optional) is the lemma's name, which the orchestrator reads as the target's name when M3 gives the session its section and tool. `TaskBudget.turns` is the bound of a session in responses. `ProblemContext.lock` (M12 only, optional, with its option `freeze`) locks lemmas Lean accepted into the problem's file after its prefix, shown to the models by statement only ([scheduler.md](scheduler.md#long-proofs-the-have-sketch-and-its-lifter-plan-changes-lp2-dp1-to-dp3)). `ProblemContext.checkSketch` (M12 only, optional) checks a sketch's regions on the problem's own file as a prover's `lean_check` does, with no attempt and no model: what M12's refinement rounds use to read the blueprint the planner wrote ([scheduler.md](scheduler.md#refinement-rounds-plan-change-ca12-pa11)); given `{ claimId }` (an optional second argument, as for `closeSorries`'s third) it checks on that claim's own small file, the workbench of its hole sessions, which M12's local redraft of a hole uses ([scheduler.md](scheduler.md#local-recursion-on-a-hard-hole-dp7)). `ProblemContext.externalHole` (M12 only, optional, present when the run has `externalAgent`; plan change EA3) is `{ maxHoles, session(request) }`: the external coding agent on a hole whose sessions are spent at DP7's limit. Its `ExternalHoleRequest` holds the claim, the lemma's name, the session key, the given lemmas' stubs, the informal step, the first lines of the last errors and the `done` reader; its `ExternalHoleResult` is a `HoleSessionResult` with `external` (`agent`, `transport`, `rounds`, `usage?`, `unmetered?`, `reason?`), or undefined when the problem's allowance does not cover the agent's budget. The agent's proof is checked on the claim's workbench through `validate`, as a hole session's would be ([scheduler.md](scheduler.md#an-external-coding-agent-at-the-maximum-depth-plan-change-ea3)). `ProblemContext.closeSorries` (M12 only, optional, present when the run has `sorryBattery` or `longProof`) runs the classical battery of M10 on the `sorry` of a file `checkSketch` checked, with no model call, and returns the regions with the ones it closed, or undefined when it closed none: what M12's draft from the informal proof uses to close the steps a tactic closes before it lifts the others ([scheduler.md](scheduler.md#long-proofs-the-have-sketch-and-its-lifter-plan-changes-lp2-dp1-to-dp3)). `ProblemContext.impasse` (optional, every line; plan change IS0) reports an impasse, `LineImpasse` `{ claimId?, kind, evidence, occurrence? }`: the orchestrator journals it once per occurrence (`impasse.detected`, `reportImpasse`) and returns the action of the policy table, the recorded one when the journal holds it already; it changes no claim. Absent in a context an older caller builds: the line takes the table's action (`impasseAction` of `@seshat/scheduler`) and nothing is journaled. M12 reports its ill-posed holes through it ([scheduler.md](scheduler.md#an-ill-posed-hole-is-screened-at-the-lift-plan-change-is3)).

## Scheduling

One line may give the `schedule` hook (M12). The orchestrator runs a step at two points of a problem:
before each session of a prover (so between two sessions), where it works at most as many tasks as
the scheduling line's option `stepTasks` allows, and after the last session, before `afterProblem`,
where it works all of them. Steps are serialised, so that provers never schedule at once, and end
early when the problem has a candidate or is stopped. For each task:

1. calls every line's `assignOwners` with the `ready` tasks that lines proposed, in `LINE_ORDER`;
2. if one of those tasks was proposed by a line other than the scheduling line that gives `runTask`, takes the first such task, and that line's `runTask(problem, task, owner)` does the work; otherwise calls `schedule(problem, ready)`, and `undefined` ends the step;
3. starts the task chosen (`running`, with the line's reason), calls `run(owner)` (or `runTask`), and ends the
   task `done` or `failed` by the answer (`done` only if the acceptance criterion holds, else
   `failed` with the criterion's reason).

A `run` that throws an interruption (the process is ending) leaves its task `running`; the resumed run
makes it `ready` again ([ledger.md](ledger.md#resume)). A `run` that throws anything else fails its
task with the message and is a failure of the line in `schedule` ([The hooks](#the-hooks)). After
each step, and after each task, the orchestrator looks at the ladder. The scheduler's seed is `ProblemContext.seed`, the
run's seed (the run's id when it was given none), so that its draws are the run's.

### The ladder

`Line.rung` puts a line on a rung of the escalation ladder ([scheduler.md](scheduler.md#the-escalation-ladder-pe4-of-the-memory-evolution-plan-change)).
The orchestrator keeps a problem's rung (from the `ladder.escalated` events), gives a line of a rung
above the problem's none of its hooks, and starts it (`beforeProvers`, or `resumeProblem` in a resumed
run) when the problem moves up. Lines with no `rung` are at rung 0. The ladder is on when M12 is
enabled and its option `ladder` is true; otherwise `rung` says nothing and every enabled line works
from the start.

## Conflicts between lines, and how a run settles them

Task 14 composes every line in one run (`harness run --lines` with all of them, or `--ablation M17`; the end-to-end test is `all-lines.test.ts`). Lines that could collide are settled as follows.

- **One provider of a seam.** At most one enabled line gives the context packet (M4), the schedule (M12), the Lean environment (M17) or the statement identity (M1); a run that enables two is refused before anything is written. The cumulative configs enable one of each.
- **Order within a hook** is `LINE_ORDER`, which is plan section 7's order, and the cumulative configs follow it (Ruling 8): M2 is M0 with M1, M10 and M2. Where a line needs another (`requires`: M5 and the fleet need M1; M18 and M15 need M12), the cumulative order always has it first.
- **Settling before the model.** Section 15's order per subgoal is subsumption (M12), fingerprint and small model (M11), the battery with ATP and SMT (M10), then the model with the context of what was tried. A claim a program settled gets no model attempt, so the lines that feed the model (M4, M3, M5, M15) show their effect on the claims left, not on those. The ablation table's "settled without a model" columns say how many each program took, and its difficulty split separates the easy problems from the hard.
- **The ladder and the cumulative configs.** With the ladder on (the default of M12), the lines of rung 1 and above (M18; M15 and M16) get no hook for a problem until the ladder moves it up. The row of a cumulative table that adds one of them can therefore only differ on the problems the ladder escalated; the `ladder` experiment sets the ladder against all rungs from the start and against rung 0 alone.
- **Model calls of lines are the problem's.** A line's own model call (M4's query extraction, M13's and M16's relevance, M14's repairs) is charged to the problem, so a line with calls spends the budget the provers would have had. Every configuration of a table has the same problem budget; "dollars per solve" is the measure that counts that.
- **M17 and the memory chain.** A claim's status carries over from an earlier run only under the same Lean environment. A run with M17 is in `extended`, so it cannot start on a memory built in `base` without its statuses counting for nothing; `harness ablate --split` builds each arm's memory with the arm's own lines, and the probe's verified-only memory keeps the environment of the run it comes from.
- **Turns and breakpoints.** A turn limit, `--human` and the narrative change what the models see at a boundary, so they are refused in an ablation run (`ablationRefusal`, [human.md](human.md)), as is `--offpeak`.
- **The suspended lines.** M7 and M9 are not built (Ruling 20): a run refuses them, and the cumulative configs leave them out.

## Adding a line

A task that implements a line:

1. Writes it in the line's package (the table above), which already depends on `@seshat/core`,
   `@seshat/memory`, `@seshat/lines` and `@seshat/registry`. `@seshat/memory` cannot depend on
   `@seshat/lines`, which depends on it: M1 keeps its logic in the memory and its `Line` object in
   the orchestrator.
2. Registers it in `packages/orchestrator/src/lines.ts`.
3. Records what it learns as events through the `MemoryStore`: claims, edges, and nodes of its own
   kinds, whose `data` shape its package owns ([memory.md](memory.md#nodes)).
4. Says how a run with it is resumed (`resume`, [above](#resuming-a-run-with-lines)): `"stateless"`
   when everything it knows it reads from the journal, the memory or the ledger, `"rebuild"` with a
   `resumeProblem` hook when it keeps state in the process that it can write down as it goes, a
   refusal with the reason otherwise. A line that says nothing is refused.
5. Tests it with a run of the simulated model and Lean (`demoRun` in
   `packages/orchestrator/test/m0-helpers.ts` takes a line registry), and documents it on its own
   page, linked from [README.md](README.md).

A line needs a change to the API only when no hook fits; the change keeps the existing lines
working and updates this page in the same commit.

## Measured

The report lists the enabled lines, and the lines' model calls by outcome and by line; their cost
is in the run's total. With M1 it also gives the share of redundant attempts
([m1-identity-memory.md](m1-identity-memory.md#redundant-attempts)). `harness run --ablation NAME` runs one cumulative config; comparing two
configs on the same problems and budget is the plan's measure of a line.

## Tested, and not yet

`packages/lines/test/lines.test.ts` covers the order, the cumulative configs and the checks of a
run's lines. `packages/orchestrator/test/lines.test.ts` runs fake lines registered in the test
with the simulated model and Lean: the hooks called at their points in `LINE_ORDER`, with a
briefing, a line's tool called by the model, the strategy and the annotation merged into the
attempt; a run with no line that records nothing of the lines; a problem settled in
`beforeProvers` through `validate` (an invalid proof, a refutation that changes no status, a valid
proof of another claim and of the problem's), with the provers left idle; unknown, planned and
unmet lines refused before anything is written; a failing hook; sessions skipped and stopped; a
line's model call charged to the problem; the context packet of each request, and its failure. `packages/orchestrator/test/packet.test.ts`
covers the frozen prefix: byte-identical across the requests of a session (the wrap-up included)
while the line's own prefix changes, the changing tail, a new session freezing its own, the "new
since" list and its cap, a string answer as before, a malformed answer, and the cached tokens and
dollars of a frozen prefix against a packet compiled again.
`packages/orchestrator/test/line-gates.test.ts` covers `beforeCheck` (a rejected call is no check),
`reviewBriefing`, the notes a line gives and `afterProver`. `cli.test.ts` covers `--lines`, `--ablation` and `--line-option`. `packages/lines/test/lines.test.ts`
also checks that only one line gives the statement identity or the Lean environment, and
`packages/orchestrator/test/m17.test.ts` runs M17 in whole runs ([lean-env.md](lean-env.md#line-m17-a-run-in-an-extended-environment)), and
`packages/orchestrator/test/m1.test.ts` runs the real M1 ([m1-identity-memory.md](m1-identity-memory.md#tested-and-not-yet)).
`m6.test.ts` and `fleet.test.ts` there run M6 and the fleet in whole runs ([guards.md](guards.md#tests-and-what-is-not-done),
[fleet.md](fleet.md#tests-and-what-is-not-done)). `resumeRefusals` is tested in
`packages/lines/test/lines.test.ts`, and `packages/orchestrator/test/resume.test.ts` checks the
position each real line takes on resuming, and `resume-lines.test.ts` resumes whole runs of the fleet,
M6 and M2 at each boundary between sessions and at every event of their journals, and one run of
M1, M2, M6 and the fleet together at every event.

Every line but the suspended M7 and M9 is built (M3: [library.md](library.md#tested-and-not-yet); M5: [lessons.md](lessons.md#tested-and-not-yet)). M2 has its own tests
([graph.md](graph.md#tested-and-not-yet)). `packages/orchestrator/test/m12.test.ts` and `resume-m12.test.ts` run M12 ([scheduler.md](scheduler.md#tests-and-what-has-not-run)); `m18.test.ts` and `resume-m18.test.ts` run M18 ([curriculum.md](curriculum.md#tests-and-what-has-not-run)); `m15.test.ts` and `resume-m15.test.ts` run M15 ([archive.md](archive.md#tests-and-what-has-not-run)). `packages/orchestrator/test/m11.test.ts` runs M11 in
`runBench` with the simulated model and Lean, a refutation through `validate` and a node and edge of
each kind it writes included ([models.md](models.md#the-line)). Nothing here has run against a real
model or Lean.
