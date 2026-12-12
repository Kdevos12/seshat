# Scheduler: the saturation kernel, subgoals and the escalation ladder

![The escalation ladder: spend without Lean progress moves a problem up; rung 1 is the curriculum M18, rung 2 the archive M15 and program search M16](images/ladder.svg)

Line `M12` ([lines.md](lines.md)) is the plan's saturation kernel (§6, Task 10) and the part of the
harness that decides which piece of work comes next. It is `@seshat/scheduler` (`packages/scheduler`),
whose other half is the `TaskLedger` ([ledger.md](ledger.md)). A run enables it with
`harness run --lines M1,M12` (it requires no other line; it uses the graph's propagation and checked edges as a library, so M2 need not be on, and the fleet is optional). Nothing in it
is a model's decision: the rules are numbers and a seeded random source, and a claim changes status
only through `validate` and the certifier ([trust.md](trust.md)).

What it does, in the order it happens in a problem:

1. An outer prover's session ends with a **sketch**: a main proof and some lemmas `aux_<name>`
   whose proof is `sorry`. The line records the sketch (`afterAttempt`).
2. Between sessions the line **registers** the sketch: each named hole becomes a claim, the problem's
   claim gets a `decomposes_into` edge to the holes whose link lemma Lean checks, and each hole
   that is open gets a `prove` task with an inner budget.
3. The line **schedules**: the orchestrator asks it which `ready` task to work on, and it chooses
   with a given-clause loop and weighted proof numbers, and runs it with an inner prover.
4. A hole Lean accepts is a `computed` claim. When every hole of a checked decomposition is accepted,
   the graph's propagation derives the parent, the composed proof goes through `validate`, and the
   problem is settled by the certifier as for any other candidate.
5. The lemmas that were proved reach the outer prover's next briefing, with their names.
6. If the problem spends its budget without Lean progress it moves up the **escalation ladder**.

## The given-clause loop

`GivenClause` (`kernel.ts`) holds two sets, as a saturation prover does: the passive queue (work
waiting) and the active set (work given at least once). `select` moves one item from the first to
the second by an age/weight ratio (default 1 to 4, options `ageRatio`, `weightRatio`): on a cycle of
`age + weight` picks, the first `age` take the oldest item and the others the lightest. Picking only
the lightest starves the heavy ones; the age picks are the fairness guarantee (every item is given
within one cycle of its turn at the head of the age order). Ties go to the seeded random source.
The cycle position is a number the caller keeps, so a process that begins again continues the cycle
(the line counts the tasks it has started).

An item is a task on a claim. Its **weight** is `price / (1 + lemmaValue)`:

- the **price** (`pricing.ts`) is what the task is expected to cost in dollars: the mean cost of an
  inner session, times the sessions it is expected to need, which is one over the success rate
  drawn from the Beta posterior `Beta(1 + s, 1 + f)` of the problem's inner sessions (Thompson
  sampling, so a rate nobody has seen is tried), at most the task's `sessions` budget. A problem
  with no inner session yet uses a prior of $0.05 a session;
- the **lemma value** is Task 5's label of the claim in the assumption-based truth maintenance
  (`lemmaValue` of `@seshat/graph`): the more of the graph's open claims depend on it, the more it
  is worth, and the lighter its task.

All draws come from `seeded(hash32(seed:m12:problem:picks))`: the run's seed (`ProblemContext.seed`),
or the line's option `seed`. The same seed gives the same order of tasks; a resumed process draws
the same values because the pick count is read from the ledger.

## Weighted proof numbers

`ProofNumbers` (`proofnumbers.ts`) are Allis's proof numbers on the AND/OR graph of claims, weighted
by price instead of counting leaves. A claim can be reached by its own proof (a leaf) or by any of
its decompositions (OR); a decomposition needs all its parts (AND). `pn` is the least total price of
leaves that settles a claim, `dpn` the least that shows every known way to it fails. For options
`o1..ok`, `pn = min pn(o)` and `dpn = sum dpn(o)`; for a decomposition `pn = sum pn(part)` and
`dpn = min dpn(part)`. A settled claim has `pn = 0`; a refuted or dead one has `pn = Infinity`. A
claim shared by several parents counts in each parent's sum (an overestimate that is accepted) and a
cycle is cut where it closes. The scheduler asks `mostProving` for the leaf under the problem's claim that advances it most for its
price: at each claim it follows the cheapest option, and in a decomposition the unsettled part with
the least disproof number (the one that fails soonest). The task on that leaf is given **weight 0**,
so it wins every weight pick outright; the age picks still reach the other tasks, so none starves.
(The code does not compute how much `pn` falls if each task succeeds; `mostProving` stands for it.)
A node whose subtree cut a cycle is not memoized, so `of(x)` does not depend on the order of the queries.

## Simplify early, generate late

Each scheduling step follows the saturation provers' rule: it **simplifies before it generates**. It first
registers the sketches the sessions ended with, closes the new holes that a known fact covers (forward
subsumption), sweeps the open holes against the facts proved since (backward subsumption) and
propagates what that derives. Only then does it make tasks for the holes still open and choose among
them. A claim a known fact closes costs no inner session.

## Named holes become claims

`readSketch` (`holes.ts`) reads a submission. A **named hole** is a `lemma` or `theorem` named
`aux_...` whose whole proof is `sorry`. A sketch is split when it has at least one hole, its main
proof has no `sorry` of its own (an anonymous hole belongs to no subgoal), no hole's statement and
no other aux command names a hole (a lemma resting on a hole cannot be lifted out), and every hole
is in signature form. Otherwise the sketch's record says why it is not split and nothing is made.

A split sketch gives:

- one claim per hole (`ensureClaim`, so a hole equal to a claim the memory has is that claim,
  with its status), made by `line:M12`;
- a `decomposes_into` edge from the problem's claim to the holes. Its **link lemma** is
  `(T1) -> ... -> (Tn) -> (F)`, and Lean proves it from the sketch's own main proof
  (`intro h_aux_1 ...; refine fun <binders> => ?_; have aux_x := h_aux_1; <main proof>`). The edge
  is `lean_checked` only if that check passes (`checkEdge`), and only a `lean_checked` edge
  propagates. If the check fails the edge stays a candidate and the holes are still worked, but
  the parent is not derived from them.

## Blueprints (plan change CA9)

![Line M12 blueprints as a worked example: the dependency graph of holes, pre-flight, hole sessions and verdicts, refinement rounds and the repair pass](images/blueprints.svg)

Task 37. The option `blueprints` (off by default; `--line-option M12.blueprints=true`) reads a sketch as a **blueprint**: a sketch whose holes may
depend on each other. Without it nothing in this section applies, a `-- uses:` line is a comment, and M12 reads a sketch as described above.

A blueprint comes from an outer session's sketch, a planner (refinement rounds, the draft from the informal proof), the repair pass, or a person: a
Lean file given with `--sketch FILE.lean` is read before the first outer session and registered as the problem's first blueprint, with no model call
(`human: true`; plan change VL6, [human.md](human.md#a-persons-lean-sketch-plan-change-vl6)).

A hole declares what it may use with a comment line **directly above it** (no blank line between them):

```lean
lemma aux_left (n : ℕ) : 0 + n = n := by
  sorry

-- uses: aux_left
lemma aux_right (n : ℕ) : n + 0 = 0 + n := by
  sorry
```

No `uses` line means no dependency. The **target is the sink**: it uses the holes its main proof names. A blueprint is accepted when

1. Lean checks the file with no error (`sorry` warnings allowed), as for any sketch (the record's `healthy`);
2. every name in a `uses` line is a hole of the same blueprint;
3. no hole restates the target (the statement id of the hole is the target's: the refusal's class is `restates_target`, `SketchRecord.failureClass`);
4. the dependency graph has no cycle;
5. at least one hole reaches the target: a hole reaches it when the main proof names it, or a hole that reaches it uses it, directly or through other holes. A hole that does not reach it is **dropped** (below); when none does, the blueprint is refused (`aux_a does not reach the target: no main proof and no hole uses it`).

A hole's **statement** still may not name a hole, as before (a statement that depends on an unproved lemma's name cannot be lifted out of the file), and
no other aux command may rest on a hole. What the option changes is that the holes may use each other in their proofs, as declared. A blueprint that fails a rule is
refused as a sketch that cannot be split is: the `m12_sketch` node holds `healthy: false` and the reason in `problem` (`the dependency graph has a cycle:
aux_a -> aux_b -> aux_a`), and no claim, edge or task is made. A blueprint's record also holds `blueprint: true` and `uses`, the declared names of each hole.

**What the prover is told (plan change PA16).** In the third real run all five blueprints were refused and nothing ever told the prover the format (`-- uses:` was in no prompt), nor why a sketch was refused. With `blueprints` on, and only then (the prover's system prompt and `v1`'s check answers are what they were):

- **The briefing** of the outer prover gets a section "How to write a blueprint" (`BLUEPRINT_FORMAT` in `holes.ts`, from M12's `briefingSections` hook): holes are `aux_` lemmas proved by `sorry`; `-- uses: aux_a, aux_b` on the line directly above a hole whose proof will use others; a complete main proof naming the holes (a main proof that is `sorry` is not a blueprint); every hole used by the main proof or, through `uses`, by one that is; no `import` or `open` in AUX; `∑ i ∈ s, f i`.
- **The check answer.** After each check of a file with holes, M12's `afterCheck` hook adds a notice to the answer (the `notice` the hook already had, no new hook): `Read as a blueprint: aux_a, aux_b will be worked as separate sessions.`, or `Not a blueprint yet: <the problem>.` and the fix (a hole nothing reaches: add `-- uses: X` above the hole whose proof will use X; a main proof with a `sorry`: write the main proof from the holes; a cycle: remove one `uses` line of it; a file with Lean errors, one refused before Lean, or one edited outside its regions: fix that first; no named hole: the format again). The notice is made by `blueprintNotice` from the same `readSketch` call, with M12's options, that `afterAttempt` makes the record from, so the answer and the record cannot disagree. A file without holes, and a run without M12 or without `blueprints`, get the answer byte for byte as before.
- **A hole nothing reaches is dropped, not fatal.** When at least one hole reaches the target, the others are left out of the reading: no claim, no `decomposes_into` edge, no task, no session. The record keeps their names in `dropped`, and the check answer says `aux_x is used by nothing and is left out; add \`-- uses: aux_x\` above the hole that needs it to keep it`. The dropped lemma's `sorry` does not make the blueprint unhealthy: `healthy` is what Lean checked (no error, no edit outside the regions), and the dropped lemma is a lemma of the file that nothing uses. The link lemma does not need the lemma: `linkProof` introduces only the kept holes as hypotheses and its aux is the sketch's other commands, which cannot name a hole (checked for every hole, the dropped ones included), and the main proof does not name a dropped hole, nor does a kept hole's `uses` (it would reach the target). So the dropped lemma is in no file Lean checks after the sketch: not in a link lemma, not in a hole's small file, not in the assembly.
- **`import` in AUX.** The screen refuses an `import` in a region (`aux: 'import' is not allowed`, and `aux: only theorem, lemma, def and abbrev are allowed here, found 'import'`, before Lean runs; it was the reason of the 2025 B5 file, whose AUX began with `import Mathlib` and `open Finset BigOperators`). With `blueprints`, the aux lines `import M ...` whose modules the file's header already imports are dropped before the screen (M12's `rewriteCheck` hook, the orchestrator's one new line hook: the checked and recorded file is the one without them) and the answer says so in one line. An import the header does not have, and `open` (the screen refuses a bare `open`; `open X in` before a lemma passes), stay refused, and the notice says the file was refused before Lean ran.
- **The record** also holds the check's flags, `editsOutsideRegions` and `leanHoles`, so that an audit reads them from the journal.

**The link lemma and the dependency edges.** The target keeps its edge and its link lemma as before: `decomposes_into` from the problem's claim to all the holes, whose
link lemma `(T1) -> ... -> (Tn) -> (F)` Lean proves from the sketch's main proof. A hole that declares dependencies gets a `decomposes_into` edge of its own, from its claim
to the claims of the holes it uses, and its link lemma takes the dependencies as hypotheses: `(D1) -> ... -> (Dk) -> (H)`, proved by the hole's own proof with the dependencies
introduced as `h_aux_j` under their names (the same `intro ...; refine fun <binders> => ?_; have aux_a := h_aux_1; <proof>` as the target's). That lemma is checked when the
hole's work is done ([Hole sessions](#hole-sessions-plan-change-ca10)). The rule is the one of every edge: **only a `lean_checked` edge propagates**. So a hole is derived
from its dependencies only once its link lemma passed Lean and every dependency is `computed` (or better): the graph composes the hole's proof from the link lemma and the
dependencies' own proofs, in dependency order, and the composed proof goes through `validate` like any derivation (`realize`). A dependency that is refuted or
never accepted derives nothing, and the hole is not validated.

**Trust is unchanged.** Nothing here sets a status. The problem is settled only when the assembled file, the holes replaced by their accepted proofs in dependency order,
goes through `validate` (the composition of the target's link lemma and the holes' proofs) and the certifier.

## Hole sessions (plan change CA10)

With `blueprints` on, a hole's inner work is a real session with tools instead of one model call. It runs through the orchestrator's service
`ProblemContext.holeSession` (`hole-session.ts`: `runSession` on the hole's own workbench; the scheduler package does not import the orchestrator). The session
has `lean_check`, `lean_edit` and `hole_verdict`, a prompt that is its only context, and a **small file**: the claim's header, the hole's declared dependencies as
**stubs** (`lemma aux_a <statement> := by sorry`, in the aux region), and the hole. Nothing else is in the file or the prompt: no outer notes, no other holes, no sketch.
The session's checks let scratch commands through (`#check <term>`, `example ... := ...`: `SCRATCH_POLICY`, [validator.md](validator.md), "Scratch commands"), and the prompt says so; a file that holds one is never valid and its work is not done, so they must be removed for the work to count.
The prompt shows the header whole when it has at most `HOLE_HEADER_CHARS` (2500) characters; a longer one is cut after its first lines (the imports and opens come first) with a line saying that the rest is cut (`cutHeader`). It also repeats the failure reasons of the hole's earlier sessions, at most `HOLE_HISTORY_CHARS` (900) characters in all, the newest kept (`boundHistory`).
**The blueprint's context (task 51).** The AUX commands of a blueprint that are not holes (definitions, abbreviations, lemmas with complete proofs: `SketchReading.others`) are its **context**. A hole whose statement, or the statement of a hole it uses (all the way down), names a context command gets the context it needs: its claim's **header is the problem's header plus those commands**, so its statement id (M1), its small file, its pre-flight and its link lemma are all read with them, and its prompt shows them whole after the header (`contextFor` and `headerWithContext` in `holes.ts`). What is needed is **computed, not "all of them"**: the commands that declare a name the texts mention, and, in turn, those that the chosen ones mention, in file order, with the commands that declare no name (`open Nat`, `variable`, `set_option`) that come with them; a hole that names no context command has the problem's header and nothing more, so a blueprint without context commands is what it was. Before this, a hole's claim carried only the problem's header, and a hole such as `(aux_L m).factorization p = ...` over a `def aux_L` of the AUX did not type-check (the 2003 B3 replay: four paid sessions on a file that did not compile). Tested with the simulated Lean (`hole-context.test.ts`).
**What a hole session is given when the run has it (plan change DP4).** A hole session is an ordinary session on a small file, so `hole-session.ts` passes `runSession` what `prover.ts` passes an outer session. (1) The classical battery (`RunConfig.sorryBattery`, `sessionSorryBattery` in `sorry-battery.ts`, shared with the prover): after a check with no error and a `sorry` left, on the `sorry` of the hole's own proof only (the given lemmas' stubs keep theirs); its checks and its `sorry_battery` node carry no attempt id, like the session's other checks. (2) The push of verified `lean.search` hits (`RunConfig.leanSearch`) in the check answers. (3) M3's "Library" section and `library_search` tool, searched by the hole's name and statement (`ProblemLines.openHole`, which reads the hole as the session's target for M3 only): the section is drawn like a prover's (unverified advice, `session.draw`, the run's seeded source, one stream for each hole and session number); the draw is not journaled, since a hole session is no attempt. (4) `holePrompt` shows, after the lemma to prove, the **informal step** the blueprint says the lemma formalizes: the comment directly above the lemma in the blueprint's aux region (a `-- step k:` line, or any note the sketch's author left there; the `-- uses:` and `-- refines:` directives are not part of it; a blank line between the note and the lemma makes it a note on something else), at most 600 characters, quoted as data and said to be unchecked ("it may be wrong or incomplete; use it as a hint, and Lean decides"). Nothing is shown when no step is known. Without the options (no `sorryBattery`, no `leanSearch`, no M3, no note above the hole) a hole session's requests are what they were. Tested with the simulated Lean: `hole-session.test.ts` (the step, the library) and `lean-search.test.ts` (the battery and the hits in a hole session's check answer). Not run against a real model.

Its length is the option `holeTurns` (12 by default); a hole's task has `holeSessions` sessions (2 by default, since a session is a whole tool loop). Its responses are
`model_call.finished` events of `line:M12` at the site `scheduler.hole`, charged to the problem's ledger, so the report counts them.

**When the work is done (CA10).** `readWork` (`hole-work.ts`) is the line's rule on the last check: Lean reports no error, nothing changed outside the regions, a stub that is in the
file is exactly the dependency's statement with the proof `sorry`, and the rest of the file (helper lemmas, the hole's proof) has no `sorry` or `admit`, and no helper lemma names a dependency (the link lemma takes the dependencies as hypotheses, so such a helper could not be lifted: a dependency is used inside the hole's own proof, and the prompt and the check's answer say so); so every `sorry` Lean reports lies
in a dependency stub. It also reads Lean's own report: `report.sorries` must all fall in a dependency stub (located by their line in the checked file), and `report.axioms` may hold only the validator's standard axioms and `sorryAx` (which the stubs bring in). A check that satisfies it ends the session (`afterCheck`). Work done is **recorded, not a status**: the `m12_session` node holds `workDone`, the proof and its helper
lemmas as a blob (`work`) and their sha256 (`workHash`). A hole without dependencies has no stub: its check is the workbench's, and a proof Lean accepts makes the claim `computed` as before.

**When the claim becomes `computed`.** Only when its proof, with its dependencies' accepted proofs in place of the stubs, passes `validate`. The line checks the link lemma `(dependencies) -> (hole)` with the
hole's proof ([Blueprints](#blueprints-plan-change-ca9)); the graph then derives the hole by `realize` from the link lemma and the dependencies' proofs, and the composed proof goes through `validate`. So a hole whose dependencies
are not accepted yet **waits** (its task ends with the reason "the work is done on stubs..." (`HOLE_WAITING_REASON` of `@seshat/core`): the task API has no non-failure ending that fits, so the task is `failed`, and the account ("waiting" among the other tasks) and the breakpoints (an impasse counts it as blocked) read it as waiting, not failed; `ensureTasks` makes no new task for it). The briefing tells the next session of such a hole whose dependency has a Lean-checked negation that the dependency is false, and of one whose composed proof `validate` refused (a `derivation` node with verdict `invalid`) that it was refused, with the reasons; only the others "wait for the lemmas they use" and is validated, in dependency order, at the step after its dependency is accepted
(every step propagates). A hole whose dependency is refuted, or never accepted, is not validated.

**Waves, bounds and the gate.** All open holes whose pre-flight passed are eligible at once (their dependencies are stubs, so they do not wait for each other); the task order is the given-clause loop's, and `maxInnerTasks`,
`rounds` and `stepTasks` bound the work as before. A hole's task is proposed with the budget `{sessions: holeSessions, turns: holeTurns}`; the budget gate prices it as a task (`taskUsd(sessions, turns)`: sessions times the cost of a session, scaled by `turns / 12`,
12 being the length the mean or the first guess of $0.05 stands for) and may skip it, as it does any task ("the budget gate skipped it"). `TaskBudget.turns` is an optional field ([journal.md](journal.md)). **Once the problem has paid a hole session, a hole is priced at what the hole sessions cost.** The mean above is that of the prover's sessions, which work the whole theorem: in run fib-k6-skel-1 it priced a hole of two sessions at $0.10 and $0.07 when its sessions cost about $0.01 each, and the gate skipped the holes while it let the outer sessions through. So M12 gives the task it chooses the mean cost of the problem's inner sessions (`ScheduledTask.sessionUsd`, `priceBook(...).sessionUsd`, the price its own weights use), once it has one, and the gate prices the task as that times its sessions (no `turns` scaling: the measured sessions had their bound). Before the first hole session the price is what it was.

**Resuming.** Everything is read from the memory's nodes and the ledger. A session cut after its record was written resumes exactly (the verdict node is made again from the record: `repairVerdicts`); **a session cut while it was running is lost and is asked again and paid again** (the model's
responses of the cut session were charged and are not replayed). Resumption is tested with cuts at every record of a blueprint run except inside a session.

## Pre-flight (plan change CA11)

Before a hole's first paid session, once (an `m12_preflight` evidence node, so a resumed run does not repeat it), at no model cost, through the service `ProblemContext.holePreflight` (`hole-preflight.ts`):

1. the hole is **type-checked** under its header (the problem's and the blueprint's context it needs, above), as `example <statement> := by sorry`; this is a **gate** (task 51): a hole whose file does not type-check gets **no session**. The `m12_preflight` node says so (`compileError`, Lean's first error, and a note), the task ends ("its statement does not compile: ..."), no further task is made for the hole, and the blueprint's next planner round (case b: `holesFailed` counts it as failed) sees it as a hole with the error "its statement does not compile: <error>" in its line. If Lean does not answer (a timeout, a server error) the check is no gate and the pre-flight goes on;
2. the **battery** of line M10 (its core tactics, 30 Lean seconds, `validate` for a win) on the hole: a hole it proves is `computed` with no session, verdict `proved`. M10 itself runs only at `beforeProvers`, on the holes that exist then; the pre-flight is how a hole registered later is tried. A battery proof of a hole
   needs no dependency as hypothesis: the hole's statement stands alone (a statement may not name a hole), so its proof is a proof of the claim itself, which is stronger than a proof from the dependencies;
3. `plausible` through Task 36's `plausibleTest` (recorded as a `hygiene` node of the claim). A counterexample is a `suspect_false` node (source `plausible`) and stops nothing;
4. a short attempt of the battery on the hole's **negation** (no model call). A proof of the negation goes through `validate` with the negation flag; if it passes, the verdict is `statement_wrong` with a Lean-checked negation and the hole gets no session.

**Computational certificates, kernel only (plan change VL9).** With M12's option `kernelDecide` (default false; `longProof` and a person's Lean sketch
set it; the request's `HolePreflightRequest.kernelDecide`), the battery of step 2 also has `decide +kernel` (M10's tactic `decide_kernel`): the kernel reduces the `Decidable` instance, and no compiled
code is trusted. A hole that is a **chunk of a range**, `∀ n : ℕ, a ≤ n → n < b → P n` with numeral bounds (`isRangeChunk` in `@seshat/induction`),
gets `decide +kernel` first and alone, with the step's budget, before the other tactics. A chunk it closes goes through `validate` like any battery
proof, is `computed` with the verdict `proved`, and never gets a session or a model call; a chunk it does not close goes on through the pre-flight
and is an ordinary hole. A finite claim over a range is split into such chunks by `splitRange` (M16's module, `m16.ts`: `∀ n : ℕ, n < b → P n`,
`∀ n : ℕ, a ≤ n → n < b → P n` or `∀ n < b, P n` into `k` chunk lemmas and the target proved from them by cases and `omega`), whose text is a
person's Lean sketch ([human.md](human.md#a-persons-lean-sketch-plan-change-vl6)); line M16 does not call it by itself yet. `native_decide`,
`decide +native`, `bv_decide` and `Lean.ofReduceBool` stay refused by the validator's screen ([validator.md](validator.md)), and a native proof never
reaches `computed`. **Pending a real Lean:** that `decide +kernel` exists under that name on Lean 4.27.0, adds no axiom beyond the standard three
(`validate` would refuse it if it did) and decides chunks of a useful size within the battery's time; until that check the tactic is offered only
where `kernelDecide` or M10's `packages` asks for it. Tested with the simulated Lean (`sketch.test.ts`: ten chunks closed with no model call, a chunk
it does not close left an ordinary hole, nothing tried with the option off).

M11's small models are **not** asked: the line cannot reach M11's check through a service without a new dependency, and this is a marked extension point (`holePreflight` is where it would go). Not run against a real Lean: the
tactics' behaviour on real holes.

## Verdicts (plan change CA11)

Each hole session ends with one verdict, a memory node of kind `hole_verdict` (`HOLE_VERDICT_KIND` of `@seshat/core`, re-exported by `loop-telemetry.ts`) with `data.verdict`, `claimId`, `sessionId` (`<task>:<n>`, or `<task>:preflight`), `taskId`, `problemId`:

- `proved`: the work is done (above) on a hole with dependencies, or `validate` accepted the proof of a hole with none, or the battery proved the hole. A hole with no dependency whose file is done but which `validate` refused (a forbidden tactic, an axiom) is `too_hard`, with the validator's reasons in the session record;
- `statement_wrong`: the prover says so through `hole_verdict`. If it gives a Lean proof of the negation (`negation_proof`), the line sends it through `validate` with the negation flag; only when it passes is the node marked `negationValidated` and the claim's negation `computed` (a valid negation validation; the certifier alone makes it `refuted`);
  the hole then gets no more sessions. If it gives only an argument, a tool's counterexample, or a proof Lean refuses, the verdict is still recorded, with a **`suspect_false` evidence node** on the claim (`checked: false`), and **no status changes**;
- `too_hard`: the session ended (turns, budget, or the model stopping) with no proof, or the model said so. Its node and its session record carry `reason` (`HOLE_TOO_HARD_REASONS` of `@seshat/core`, plan change LP5): `turns` (the session reached its `holeTurns`, or its context limit), `budget` (the money ran out) or `model_said` (the model said `too_hard`, or ended the session itself with no proof); the report's Loop section counts the `too_hard` verdicts by reason, and `harness audit` writes `too_hard (turns)` in its verdict counts. A node written before the field has no reason. A session that ends without saying anything is `too_hard`, and so is one that the harness ended on its third refused check in a row (its record has `stop: "refused_checks"`, reason `model_said`; IS5, [m0-loop.md](m0-loop.md#refused-checks)) or because its checks oscillated (`stop: "oscillation"`, reason `model_said`; IS4, [below](#a-session-that-oscillates-plan-change-is4)). A `proved` that the model says without a last check that shows it is `too_hard`. A session that ends in an error (an exception, or the model or Lean could not be reached) is no verdict: its record has `stop: "error"` and no `hole_verdict` node is written; the session counts against the hole's limit.

The session record's `ok` means that `validate` accepted the proof in that session; a hole's work done on stubs is its own field, `workDone` (the price book counts either as a success).

A suspicion never stops work on the parent by itself and never propagates: the claim stays `open`, no edge changes, and the next outer session's briefing lists it under "Suspected false, UNVERIFIED". A hole with a Lean-checked negation is listed as a fact. Task 33's telemetry
(`loopTelemetry`) counts the `hole_verdict` nodes and reports the share whose verdict is `statement_wrong` **with a Lean-checked negation** (`negationValidated`) as "turned out false"; the verdicts that only a prover or a tool says are false are shown apart ("suspected false, unverified") and are not counted as false.

## Refinement rounds (plan change CA12, PA11)

Task 38. In the third real run M12 stated blueprints and never revised one: a refused blueprint, or one whose hole nothing proved, was the end of it. With `blueprints` **and** `refine` on (both off by default; `--line-option M12.refine=true`), M12 runs a **refinement round** for a problem: one model call that rewrites the blueprint from what happened to it. Without `refine`, nothing here applies and every record, prompt and task is what it was.

**When a round runs.** In M12's `schedule` step (between the outer sessions, and when the problem's provers are over), for a problem that is not solved, when

- **a.** the problem has no healthy blueprint, and at least one blueprint record that Lean checked (its last check exists: the record has `editsOutsideRegions`), or a planner's answer that was no blueprint. The round revises the last such record;
- **b.** the current healthy blueprint (the latest `m12_sketch` that is a registered, healthy blueprint) has every hole accepted or with a `hole_verdict` and no task that can still run, and at least one hole is not proved: its claim is refuted, or its last verdict is not `proved`. A hole worked out on its stubs that waits for the lemmas it uses is not a failure: it ends when they do.

A blueprint record is revised once (a record that a planner record names in `refinedFrom` is not revised again), and a round whose blueprint is not healthy leaves the problem in case a: the next round, in the same step, revises it, up to the cap. A problem has at most `maxRefinements` rounds (default 8), counted from the `m12_sketch` records with `planner: true` that are not the draft from the informal proof ([Long proofs](#long-proofs-the-have-sketch-and-its-lifter-plan-changes-lp2-dp1-to-dp3)).

**The call.** One model call in a **fresh context** (no conversation history), through the same one-call path as the other M12 calls (`problem.llm.completeJson`), at the site **`scheduler.planner`**: a `model_call.finished` of `line:M12`, charged to the problem's ledger. Its prompt is `plannerPrompt` in `refine.ts`, a constant with a version (`PLANNER_VERSION`, in its first line), and holds only: With `RunConfig.roles.planner` the call goes to the planner's own model, at its settings, and is charged at its price ([models-setup.md](models-setup.md#roles-a-model-and-settings-for-each-place-a-model-is-called-ca15-ca23)); without it, to the run's.

- the target theorem's statement;
- the current blueprint, AUX and PROOF as submitted;
- one line per hole: its name, the first characters of its statement id, its status (`computed`, `open`), the verdict of its last session, its depth, and the first line of the last error or argument of its sessions (`name [id]: open, verdict too_hard, depth 0, last: ...`);
- for case a, the reading's problem (why the blueprint is refused) and Lean's first errors, at most 5 of 300 characters each (the record keeps them as `errors`);
- when the person gave one (`harness solve --sketch`), their sketch, quoted and said to be unchecked ([human.md](human.md#a-persons-sketch-ca14));
- the blueprint format (`BLUEPRINT_FORMAT`, the text the outer prover is told), and the round's instructions: keep what is proved, split a hole that is too hard into smaller holes, repair or drop a hole that is wrong, rewire `-- uses:`, and say which hole a new one replaces.

It answers with JSON `{aux, proof}`, the two regions. An answer that is not JSON of that shape (after `completeJson`'s one retry) is a round that counts: its record is not healthy and its `problem` says so.

**`-- refines:` and depth.** A new hole that replaces an old one says so with `-- refines: aux_old` on the line above it, next to its `-- uses:` line if it has one (`NamedHole.refines`; several names are allowed). A hole's **depth** is 0 in a first blueprint; with `-- refines:` it is the depth of the deepest hole it refines plus one; without, it keeps the depth its statement had in the blueprint being revised (a hole kept as it is stays where it was). The reader, given the depths of the revised blueprint (`ReadOptions.depths`), refuses a blueprint with a hole deeper than 3: `aux_x refines too deep (depth 4, at most 3)`, with the same effects as any refusal (a record that is not healthy, and case a for the next round). The prompt says the depth of each hole. The record has `depth`, an optional array parallel to `names`, with `refine` on.

**What happens to the answer.** It is read by `readSketch` with the options of a blueprint (so `restates_target`, the dropping of unreachable holes (PA16) and the depth rule apply; an `import` the header has is dropped first), **checked by Lean** on the problem's own file through `ProblemContext.checkSketch` (the check a prover's `lean_check` makes, with no attempt: [lines.md](lines.md)), and recorded as an `m12_sketch` with `planner: true`, `refinedFrom` (the node id of the record it revises) and `round` (1, 2, ...). If healthy, it is registered like any blueprint, in the same step: its holes become claims by their statement ids (M1's `ensureClaim`), so **a hole whose statement did not change is the same claim** and keeps its status and its proof, whatever name the planner gives it, and a statement already `computed` or `proved` in memory (another blueprint of the problem, or, under the same Lean environment, a `proved` claim a `--memory-from` run carries) is that claim too and gets **no session**. (Records carry across `--memory-from` as well, with the problem's id: a blueprint an earlier run recorded is this problem's too, and counts for the rounds. The cross-run reuse has not been run in a test, only the reuse inside a run.) The new holes go through the pre-flight and the hole sessions as any hole. Nothing here sets a status: a hole becomes `computed` only through `validate`.

**The gate.** Each round is put to the budget gate as a task of one call (`problem.budget.ask`, site `task`): its estimate is a twelfth of what an inner session has cost on the problem (the gate's price of a task of one session bounded to one response; `PLANNER_CALL_SHARE`), the rule is the one of [the budget gate](#the-budget-gate), and the gate journals its answer (`budget.gated`). A round the gate skips is not made and is not counted; the gate is asked once for each blueprint it revises (a resumed process asks again). Without a gate the round is made.

**A planner that fails.** A round whose model call fails (the provider's error after the retries) is no round: it does not count, no record is written, but **refinement stops for that problem for the rest of the run**, and the memory holds why in a node `m12_refine_stop` (`problemId`, `round`, `reason`; the log says so too).

**Resuming.** M12 is `resume: "rebuild"`: the rounds made are counted from the `m12_sketch` records with `planner: true`, a record the planner wrote is registered like any other whose registration a cut left undone, and a round whose record exists is not made again. A round cut while its call was in flight is **lost and asked again**, as a hole session is (the call that was paid for before the cut is returned at no charge, `LlmRequest.reuse`; one that was cut before its `model_call.finished` is asked again).

**The planner's escalation (CA15).** With `RunConfig.roles.planner` and `roles.escalation` (`{ model, maxShare? }`, default share 0.25; `--role escalation=PROVIDER/ID`, `--role-setting escalation.maxShare=X`), a problem whose refinement rounds make no Lean progress asks a stronger model. Each planner call is the start of a round, and what happened since the call before is that round's result, measured as the ladder and the budget in rounds measure Lean progress (`progressOf`: a new proved subclaim, or fewer open holes in the best healthy blueprint). After two rounds in a row without it, the planner's next calls go to the escalation model, charged at its price, as long as what the escalated calls have cost this problem is below `maxShare` of the problem's allowance (the check is made before a call, so the last one may pass it); past it they go back to the planner's own model. A round with progress resets the count, and a model call that asks again within a round (a retry of a bad JSON answer) is not a new round; the rounds are the problem's planner records (`plannerRounds`), and a hole's local redraft (DP7) is not one of them. The call's site stays `scheduler.planner`; the `model_call.finished` carries `escalation: { from, rounds }` (the planner's own model, and the rounds without progress that led here) and the model it went to. The count is kept by the process, so a resumed run counts again from its first call; the share is read from the journal. A run without `roles.escalation` never escalates. Not run against a real model (`roles.test.ts`: two rounds without progress switch the model, the share switches it back, progress resets the count, and the same on a scripted problem).

**Not run.** Sub-blueprints for a single hole are DP7's local redraft under `longProof` ([Local recursion on a hard hole](#local-recursion-on-a-hard-hole-dp7)); without it a split happens inside the global blueprint. The `consult` tool (NL3) is the next part of the plan. Nothing has run against a real Lean or model: the planner's prompt, whether a model writes a `-- refines:` split that Lean accepts, and the price of a round (a twelfth of a session is a guess) are untested; the arm `solve-v2-blueprints-refine` of the experiment `solve-defaults` ([ablate.md](ablate.md)) measures it against `solve-v2-blueprints`. `refine.test.ts` runs it with the simulated Lean and the faux model: a refused blueprint revised into a healthy one (case a), a hole that ended too hard split with `-- refines:` while the hole that did not change keeps its claim and gets no session (case b), a statement already computed reused under another name, depth 4 refused, `maxRefinements`, the gate skipping a round, a planner that fails, an answer that is no blueprint, and a resumption cut after a round's record and one cut while the call was in flight.

## The repair pass (CA13)

Task 38. With `blueprints` **and** `repair` (both off by default; `--line-option M12.repair=true`; on in the arm `solve-v2-blueprints-refine`), an outer prover session that ends on a file whose last check has **Lean errors** (not a refusal before Lean, not a timeout or an unreachable Lean) gets a repair, with **no model call** (APOLLO's sorrifier and auto-solver):

1. `cutFailures` (`repair.ts`) cuts each failing block to `sorry`, placing the cuts by the check report's positions in the AUX and PROOF regions of the checked file (the regions `locate` in `feedback.ts` reads), and lifts a failing `have` into a hole with `liftHaves`;
2. the cut file is checked once through `ProblemContext.checkSketch`, the check a planner's blueprint gets (when a `have` was lifted, the lift's own check of the lifted file is that check);
3. read like any blueprint (`readSketch` with M12's options), it is recorded as an `m12_sketch` with `repairOf` (the attempt it repairs), healthy or not, and registered between sessions like any other: its holes get the pre-flight of [CA11](#pre-flight-plan-change-ca11), whose battery (M10) runs on every hole before any paid session. That is the point. A cut file that `readSketch` refuses (no hole, a hole that names a hole) is a line in the log and no record, and no Lean call.

At most one repair per attempt and `maxRepairs` (default 2) per problem, counted from the records with `repairOf`. A repair record is never the base of a refinement round (case a revises the prover's or the planner's records only). Nothing here sets a status: a hole becomes `computed` only through `validate`, by the battery or a session.

**The shapes handled.** The cut is all or nothing: one error that cannot be cut gives no repair.

- An **`aux_` lemma or theorem** whose proof holds an error: its whole proof becomes `:= by sorry`, its statement unchanged (a term proof too). It is a hole afterwards.
- A **named `have name : T := ...` of the main proof, at any depth** (a bullet, a `cases` or `induction` branch; a statement that mentions an `intro`'d variable is fine), with a block (`:= by ...`) or a term, over one or several lines, whose proof holds an error: the innermost such step that holds the error has its proof cut to `sorry`, and **`liftHaves`** ([Long proofs](#long-proofs-the-have-sketch-and-its-lifter-plan-changes-lp2-dp1-to-dp3), DP2: the one lifter) lifts it into a hole `aux_name`, Lean's `extract_goal` stating it in its context, and the step becomes `have name : T := by apply aux_name <;> assumption`. This is the repair's only Lean call besides the check of the cut file, which the lift already made and `cutFailures` returns as `report`; a repair with no failing `have` makes none, as before.

**Not handled: no repair.** An error in a statement (of a lemma or of a `have`); in the fixed part of the file; in a declaration of AUX that is not an `aux_` lemma or theorem; in the main proof outside a named `have` with a type (the final `exact`; a `have` with no name or no type: `have : T`, `have h := t`, `have h (x : A) : T`); and a lift that `liftHaves` refuses (Lean does not know `extract_goal`, it prints another number of statements than there are cuts).

**Not run.** Whether Lean's positions for a real error fall where `cutFailures` expects (an "unsolved goals" error at the `by`, an error in a term at the term) is untested: only the simulated Lean has run (`repair.test.ts`: two failing AUX lemmas become a blueprint of two holes and the battery proves one, a failing `have` becomes a hole, also when it mentions an `intro`'d name or sits in a `cases` branch, an error in a statement gives no repair, `maxRepairs`, without `repair` nothing changes, and `cutFailures` on its shapes and refusals). The simulated Lean prints what `extract_goal` prints (`extractGoalMessages`); the real tactic's output on real goals has not run.

## Long proofs: the `have` sketch and its lifter (plan changes LP2, DP1 to DP3)

A long proof is a chain of short ones. The part that exists today is the **lifter**, `liftHaves` in `lift.ts` (plan change DP1): given a proof whose steps are `have h_k : T_k := by sorry`, it makes each step a hole, with Lean doing the extraction, the way DeepSeek-Prover-V2 cuts a proof into subgoals (each `sorry` a standalone lemma whose hypotheses are the local context, earlier steps included). No dependency is declared, so there is no `-- uses:` line, and no text is read for a context.

1. **The battery.** With the report of the file Lean checked, the classical battery of line M10 (`closeSorries`, given to the lifter as a function) tries each `sorry` and closes in place the steps a tactic closes. Without the battery or the report this step is skipped.
2. **The extraction.** One Lean check of the proof with every remaining `have h : T := by sorry` as `by (set_option pp.coercions.types true in set_option pp.numericTypes true in set_option pp.fieldNotation false in set_option pp.proofs true in set_option pp.funBinderTypes true in set_option pp.piBinderTypes true in extract_goal); sorry` (`EXTRACT_BODY`): with the default printing options the statements do not read back on real goals (Lean 4.27, run6's drafts, 2026-11-24: a coercion `↑(m.choose k)` lost its target type `ℤ`, `n !.factorization p` was misread, an `∃ f` lost the type of `f`), so every lifted file had errors. Mathlib's `extract_goal` prints, at each, the theorem it extracted: the binders of the target, the earlier steps, whatever the step is under (an `intro`'d variable, a `cases` branch) as hypotheses. Lean 4.27's Mathlib prints each as `theorem _example.extracted_1 ... := sorry` (`:= by sorry` is read too). When that check gives no statement for every step (on LP6's real run the extractions together ran out of the declaration's heartbeats, a deterministic timeout at `isDefEq`), the lifter checks the proof once more for each step with only that step's `extract_goal`, in order, until one fails. The printed statements are read in file order, each renamed `lemma aux_<step> ... := by sorry` (a name already used gets a suffix) and added to the AUX region with the step's `-- step k: <the informal step>` comment on the line directly above it (a hole session quotes that comment as the step the hole formalizes).
3. **The rewrite.** Each step becomes `have h : T := by apply aux_h <;> assumption`, and the file is checked. If it has an error, and every lemma's explicit binders have names, the steps become `have h : T := aux_h <explicit binders>` and it is checked again; the file with fewer errors is the result.

The result is an ordinary sketch in signature form that `readSketch` reads as a blueprint with no dependencies, registered with its link lemma checked by Lean like any other. A statement Lean printed that does not compile is an error in the returned file's report, so the file is not healthy and goes to refinement (case a) with the error. A step whose own probe Lean refuses or times out, that prints no statement, or whose printed text is no statement gives `{ reason }` naming the step, and no lift. Nothing here sets a status: `extract_goal` only writes a statement, and a hole is `open` until `validate` accepts its proof.

**The draft from the informal proof (LP2).** With `RunConfig.longProof` (needs `triage`; `draft`, default true), line M12 with `blueprints`, and an informal proof the verifier accepted (`informalFirst`), M12's option `fromInformal` (set by `longProof`; a value the person gave for it stays) makes the **first blueprint** before the first outer session:

1. one planner call in a fresh context (site `scheduler.planner`, the planner's role, asked of the budget gate like a refinement round) answers one PROOF region: the target's proof as `have h_k : T_k := by sorry` steps, each preceded by `-- step k: <the informal step>`, ending in a complete closing tactic (`draftPrompt`, `DRAFT_VERSION`, in `refine.ts`; the informal proof is shown quoted and said to be unchecked, Ruling 13). The answer is JSON `{proof}`;
2. the sketch is checked **once** through `ProblemContext.checkSketch`; a draft with a Lean error stops there and is recorded as it was written, not healthy; so does a draft whose first `have` step is the theorem itself left to `sorry` (`restatedStep`: the step's type is the target's conclusion, spacing aside, and no `have` comes before it), which makes no step toward it (run 7's 1999 A2 had one, VL1); a later step that restates the conclusion is the step that combines the ones before it, which it has as hypotheses, and is kept. A planner answer that begins with `by` loses it first (`tacticsOf`);
3. otherwise `liftHaves` runs with the battery (`ProblemContext.closeSorries`, which the orchestrator gives M12 when the run has `sorryBattery` or `longProof`) and the lifted sketch is checked;
4. it is read as a blueprint (`readSketch` with M12's options) and journaled as an `m12_sketch` with `planner: true`, `fromInformal: true` and `lifted: true`. It is **not a refinement round**: it has no `round`, and the rounds counted against `maxRefinements` leave it out (`isRefinement`). If healthy it is registered between sessions like any blueprint, its link lemma checked by Lean; if not (a Lean error, a refused lift, an extracted statement that does not compile, a hole that restates the target), it is the last blueprint Lean checked and the first refinement round revises it (case a), told Lean's errors.

**A draft with no hole left.** When the battery closes every step (or the planner wrote a complete proof) and Lean reports no error and no `sorry` on the file, there is nothing to lift and no blueprint to read: the draft is submitted through `validate` as any proof is (Lean decides; the claim becomes `computed` only if it accepts, the certifier does the rest), and its record is not healthy, with the verdict in `problem`.

**Several drafts (DP3).** `longProof.drafts` (M12's option `drafts`, default 1; the arm planned for the long-proof experiment, LP6, sets 3) asks for that many planner calls, each asked of the budget gate as a refinement round is, and its prompt says which draft it is (`draft k of N, written independently of the others`: two calls with one prompt are one call, `LlmRequest.reuse`). Each draft goes through steps 2 to 4 above, which cost no model call, and the one **left with the fewest holes after the lift** is the draft; a healthy draft is preferred to one that is not, ties go to the fewer steps (`haveSteps` of the written proof), then to the earlier draft. The others are recorded as Lean said (`healthy` is what the check found) with `discarded: true`, written first so that the kept draft is the last `m12_sketch`, and **never registered**: no claim, edge, task or session, and nothing that reads the sketches sees them: M12's own reader leaves out a record with `discarded` (so the refinement rounds never revise it), and the briefing, the ladder's measure and the diversity archive read registered records only. The audit's last sketch is the kept draft, which is written last; the planner calls of the others are counted as planner calls. A gate that skips a call, a call that fails and a problem that ends stop at the drafts made, which are ranked; an answer that is no proof is a draft that does not count. `drafts: 1` is the draft above.

**Frozen links (LP3, DP5).** With `longProof` (its key `freeze`, default true; M12's option `freeze`, blueprints only), a hole that is `proved`, or an `aux_` lemma of an outer file that a check accepted with no error and no `sorry` (the longest run of complete named commands from the start of the AUX region, up to its last `aux_` lemma), moves into a **locked prefix** of the problem's file: `ProblemContext.lock` asks the workbench to keep it after the file's own prefix and before the AUX region. Lean checks the whole file, prefix included, at every check (the file is first checked once with the lemmas locked and a `sorry` proof, which is no validation and sets no status; a text with a hole, one the validator's structural screen refuses, or one Lean refuses stays in AUX and is not tried again), and the certifier replays it whole, so no trust rule changes. What the models read shows the prefix by statement only (`lemma name type -- proved by Lean, the proof is not shown`; `lockedStatements`): an outer session's file and briefing, and the context of a hole's header (`holePrompt`), so a session's prompt follows the number of statements, not the length of their proofs, and the 2,500-character cut of `HOLE_HEADER_CHARS` no longer drops proved dependencies. **Past `freeze.showAll` frozen links the view is bounded (VL5b).** Under `longProof` (`freeze` true, or an object `{ showAll?, show? }`, defaults 40 and 20, `lockedViewOf`) the problem's workbench (`WorkbenchOptions.lockedView`) renders an outer session's file with at most `show` locked lemmas once there are more than `showAll`: the ones whose statements are closest to the goal, ranked by M3's BM25 (`Bm25Index` of `@seshat/library`) over the locked lemmas' names and statements with the theorem's statement and the current regions as the query, the ones that share no term with it after, the most recently locked first (`rankLocked`); definitions and other commands are always shown, in file order, and one line says how many lemmas are hidden and that `library_search` finds them, marked "proved in this problem" (`hiddenLockedNote`, `LockedBound` in `sketch.ts`). So the prompt holds `show` statements and a count, whatever the number of links. Lean still checks the whole file and the certifier still replays it; the bound changes only what the model reads. At or below `showAll`, and without `longProof`, the view is what it was. A whole file submitted from a bounded view (a tool sends the regions, so only a file pasted whole) differs outside the regions from the full view and counts as edited outside them, its edits discarded as for any such file. Positions in Lean's messages are those of the full file. A command in AUX that restates a locked lemma (same name, same statement) is left out of the file (`withoutLocked`); one with another statement is Lean's duplicate-name error; an edit to the prefix in a submitted file is `editsOutsideRegions` (the file as the model reads it is accepted as the sketch). The record is the existing `accepted_lemmas` node of the session that ends: its optional `lemmas` (`[{name, statementId, proofHash}]`, `proofHash` the blob of the lemma's Lean text) holds the lemmas locked since the session before, with the `problemId` of the file that holds them (two problems with one statement share a claim). A resumed run locks them again from its own problem's nodes, in order, screened and checked once like any lock: a lemma whose blob is gone ends the run there, and if Lean does not accept the file with them they are all dropped (the log says so). Lemmas locked after the last session ended (the scheduler's closing steps) go in a node at `afterProblem`. One node per session, as before; M3 under `longProof` reads its candidates from these `lemmas`, those of a failed attempt included, and judges them at `afterProblem` ([library.md](library.md)); without `longProof` the node is what it was (`names` and `attemptId`), and a session that checked nothing keeps the names of the node before it.

It is made once: a problem that has a sketch record is left alone, so a resumed run reads the record (a planner call cut before its record is returned at no charge). A gate that skips the call, a call that fails and an answer that is no proof make no record, and the prover writes the first blueprint as it always did. A hole stays `open` until Lean proves it.

**Run once, then fixed.** On a real Lean 4.27.0 (2026-11-20, LP6) `extract_goal` exists and prints `theorem _example.extracted_1 ... := sorry`; that run lifted no draft, because the lifter read only `:= by sorry` and because the extractions of one draft together timed out. Both are fixed (the two forms are read; one probe per step when the probe of all fails). Run again on 2026-11-24 on run6's 9 drafts with no model: 7 were lifted (the 2 others had a Lean error of their own), and none of the 7 lifted files checked, because the printed statements did not elaborate again. With the first four printing options, 5 of the 9 lifted files checked with no error; the binder types of 1999 A2's `∃` were still lost (the two binder options above are the fix), and one draft began its PROOF region with `by` although the prompt asks for none (the harness now strips it, `tacticsOf`, for drafts and rounds alike). With both, at c036086: **8 of the 9 drafts lifted, into 7 to 12 lemmas each, and every lifted file checked with no error** (the ninth has a Lean error of its own, `Application type mismatch`, which Lean reports at the probe as for the earlier passes); the probe of all steps timed out for 4 of them, which the per-step probes then lifted. Not run yet: the lift inside a real run (the battery, the hole sessions on the lifted lemmas); the rewritten steps `apply aux_h <;> assumption` did check in those 8 files. The simulated Lean (`extractGoalMessages` in `packages/core/test/fake-lean.ts`) prints the statement the tactic would for the shapes the tests use: the theorem's binders, earlier steps, `intro`'d names and case binders, all of type `ℕ`. `lift.test.ts` runs it.

**After an informal disproof, the target is the negation.** When the informal step accepted a disproof and the run made its twin with a Lean-checked `negation_of` edge, the run reports a `false_target` impasse whose action is `redirect` ([informal.md](informal.md#a-disproof-the-work-turns-to-the-negation), [Impasses](#impasses)), and M12's one choice of target (`rootOf`, which reads `redirectedTwin`) is the negation's claim: the draft is written for the negation's statement with the disproof as its guide (titled "An informal disproof"), checked, lifted and, with no hole left, submitted through `validate` on the **negation's own small file** (`checkSketch`, `closeSorries` with `{ claimId }`); its record is the problem's own blueprint (no `redraftOf`), registered with the `decomposes_into` edge from the negation; the refinement rounds revise it on that file, and the proof numbers, the local redrafts' depth and the hole prompts count from it. The outer prover works on the negation of the claim's file, which is no blueprint of the root: its sketches and repairs are not recorded, nothing is frozen into it, and the "Lemmas of your sketch" and "How to write a blueprint" sections and the blueprint notice are left out. When the graph refutes the claim (the negation proved, then `negation_of/proved` composed and submitted through `validate`), `beforeSession` stops the outer sessions; the claim is `refuted` only after the certifier replays that refutation. A disproof with no checked twin is not drafted from. Without a disproof every choice is the problem's claim, as before.

## Local recursion on a hard hole (DP7)

Plan Task 73, Rulings 44 and 46. With `longProof` (its key `depth`, default 1, a whole number of at least 0; M12's option `redraftDepth`, which `longProof` sets when M12 has `blueprints`, a value the person gave staying; 0 turns it off), a hole whose sessions ended `too_hard` for a reason other than `budget` (the `reason` of its last `hole_verdict`, `HOLE_TOO_HARD_REASONS`: the model said so, or its turns cut it) is **drafted again as a blueprint of its own, the hole as its target**, in M12's `schedule` step, before any refinement round: the same `draft` as the draft from the informal proof, with the hole's statement as `theorem target` and, in place of the informal proof, the hole's informal step (`stepOf`: the `-- step k:` note above its lemma, quoted and said to be checked by no one, or that the plan has none; `holeStepSection` in `refine.ts`). Each of `drafts` planner calls is asked of the **problem's own budget gate** as a refinement round is (`askPlanner`, site `task`, `PLANNER_CALL_SHARE` of a session): there is no other budget, and the calls, checks and records are in the problem's journal and ledger. The draft is checked and lifted on the **hole's own small file**, the workbench its hole sessions use (`ProblemContext.checkSketch` and `closeSorries` with `{ claimId }`), and recorded as an `m12_sketch` with `redraftOf` (the hole's claim), `planner`, `fromInformal` and `lifted`, attempt `aux_name@XXXXXX:draft`, `XXXXXX` the last six characters of the hole's claim id, so that two holes of one name have two ids and a resumed run the same (`_k` with several drafts). It is not a refinement round. When healthy it is **registered on the hole's claim** by the same `registerAll` as any blueprint: its holes become claims under the hole (with the hole's header), the `decomposes_into` edge is from the hole, and its link lemma is checked by Lean; its holes get their tasks, pre-flight and sessions like any hole, at once. The hole stays `open`: when the redraft's holes are accepted, the propagation that derives a problem from its holes (`realize`, a composed proof submitted through `validate`) derives the hole, and then the problem from its own blueprint, so a status changes only through Lean.

- **Depth** is the nesting of the `decomposes_into` edges that registered the blueprints a hole belongs to, from the problem's claim (`nestingOf`: 1 for a hole of the problem's blueprint, 2 for a hole of its redraft; the edges of `-- uses:` between siblings do not count). A hole is redrafted only when its nesting is at most `redraftDepth`, so depth 1 redrafts the problem's holes and never a hole of a redraft; VL10's campaign preset sets 3.
- **Which holes.** Those of the problem's current blueprint (the latest healthy, registered one) and of their redrafts, nested; a hole is due when it is open, not found false, its file compiles, its work is not done on stubs, no task of it can still run, and it has no redraft record yet (one try per hole, whatever came of it). A redraft the gate skips stops the redrafts of that step, and neither it nor a redraft that came to no record (a failed call, answers that are no proof) is asked again by the process.
- **Models by depth** (plan change MM1). The redraft's `planner` call is made at the hole's nesting as its DP7 depth (`LlmRequest.depth`: 1 for a hole of the problem's blueprint), and the sessions on a redraft's holes at their nesting less one (`HoleSessionRequest.depth`: 1 for a hole of a hole's redraft); the problem's own drafts, rounds and holes are depth 0. `roles.planner.deeper` and `roles.hole.deeper` give those calls a model and settings of their own ([models-setup.md](models-setup.md#roles-a-model-and-settings-for-each-place-a-model-is-called-ca15-ca23)); `model_call.finished` records `depth` when it is 1 or more, with the role unchanged.
- **What it changes elsewhere.** A hole with a healthy redraft whose link lemma Lean checked (its `decomposes_into` edge from the hole is `lean_checked`, `redraftInto`) is worked until its redraft's holes have failed (`holesFailed` reads the redraft for it), so the refinement round (case b) waits for it; a redraft that Lean refuses, cannot lift, whose link lemma Lean did not accept (it could never derive the hole, and its holes get no tasks), or whose gate said no leaves the hole as it was, and the round revises the problem's blueprint as before. A refinement round never revises a redraft, the frozen links and the briefing of the outer prover read the problem's own blueprints only, the proof numbers count a redraft as one more way to the hole, and the diversity archive (M15) leaves redrafts out.

Not run against a real Lean or model. `long-proof.test.ts` runs it with the simulated Lean and the faux model: a hole the model calls too hard is redrafted into two holes on its claim, which are proved, and the hole and then the target become `computed` through composed proofs that `validate` accepted; depth 0 and no `longProof` give the refinement round as before; depth 1 does not redraft a hole of a redraft and depth 2 does; a session stopped for the money gets no redraft; a redraft Lean refuses, and one whose link lemma Lean refuses, leave the hole to the round (case b); a gate that skips is asked once and no call is made. Without `longProof` (and in `v1` and `v2`) `redraftDepth` is 0 and nothing here runs.

## An ill-posed hole is screened at the lift (plan change IS3)

Ruling 49. VL1's class D on run 7 was three holes that could only waste sessions: one was the theorem again, two carried the earlier steps as hypotheses (12
hypotheses in 326 characters, 32 in 784). Every hole of a lifted draft (the draft from the informal proof, and a hole's local redraft: `makeDraft`) passes a
screen before any session, `illPosedHole` in `lift.ts`: a hole is **ill-posed** when it states its target again (`restatesTarget` in `holes.ts`, the same
statement-id test as the blueprint's own `restates_target`), when it has at least `illPosedHypotheses` explicit binders (default 12: the variables, hypotheses
and earlier steps `extract_goal` printed), or when its statement, whitespace collapsed, has at least `illPosedChars` characters (default 300). The draft's record
lists them (`illPosed`, name and reason), and the drafts of DP3 rank a draft with fewer ill-posed holes first, after health. An ill-posed hole is an
`ill_posed_hole` impasse ([Impasses](#impasses)), journaled once on its claim when the blueprint is registered, with the action of the policy table (`redraft`):

- **No session.** `ensureTasks` gives it no task, so it gets no pre-flight, no session and no model call of its own.
- **Its local redraft at once (DP7).** It is due its redraft in the same `schedule` step, whatever its verdicts (it has none), before the sessions of its
  siblings and before any refinement round, when DP7 reaches it (`redraftDepth` at least its nesting). The redraft is a **second result**: its record has
  `again`, and an ill-posed hole of it is not redrafted again.
- **Held otherwise.** An ill-posed hole that may not be redrafted (DP7 off, past its depth, or a hole of a second result) keeps no session and counts as failed:
  the refinement round (case b) hears that it is ill-posed and why, and the outer provers go on. The impasse's evidence says which of the two it was.
- **A hole that states its target again.** Such a hole cannot be a claim of its own (it would decompose its target into itself), so the draft is refused before
  the lift as it was (`restatedStep`, the first step left to `sorry` is the theorem's conclusion) or by the reading (`restates_target`), with the failure class
  `restates_target`. When the kept draft is refused so, the impasse is on its target (the problem's claim, or the hole being redrafted), and the target is
  **drafted once more** at once, one planner call told why (`draftPrompt`'s `refused`), recorded as a second result (`again`, attempt `…_again`); a second such
  refusal goes to the refinement round as before. A resumed run reads this from the records (`draftAgainDue`).

The screen reads statements only, never decides a status, and a proof run whose holes pass it is what it was. Not run against a real Lean or model.
`long-proof.test.ts` runs it with the simulated Lean and the faux model: a hole past the hypotheses threshold gets no task and is redrafted at once, and the
redraft's own ill-posed hole is neither redrafted nor worked; a statement past the character threshold with DP7 off counts as failed for the refinement round; a
first step that is the theorem is drafted once more, and a second such draft goes to the round; with the thresholds off, or under them, nothing changes.

## A session that oscillates (plan change IS4)

Ruling 49. In run 7 a hole session's error counts went 0, 5, 0, a `sorry` was added to lower them, and 22 of 22 holes ended `too_hard` by their turns; the next
session on a hole started as the last had, from nothing. A hole session now **ends early as `oscillation`** when its last three checks that Lean answered show
no fall in errors, or when its `sorry` count rises at two such checks in a row (one rise, a decomposition into `have … := by sorry` steps, is let through, and
at as many errors it restarts the three-check window; the rule is `runSession`'s, [m0-loop.md](m0-loop.md#oscillation); refused
checks do not count). It reports an `oscillation` impasse on the hole, with the hole session's key as its occurrence ([Impasses](#impasses)); the table's action,
`stop_session`, ends that session. Its verdict is `too_hard` with the reason `model_said` (its record has `stop: "oscillation"`), so it is no session cut by its
turns and gets no continuation (LP5, VL3).

- **What is recorded.** The session's `m12_session` record holds its **best checked state**, `best` `{ state, errors, sorries }`: the blob of `{aux, proof}` of
  the first of its checks Lean answered with the fewest errors and then the fewest `sorry`, with those counts. A session's heuristic card, when it had one, is
  its `card` (an id). Both are in the journal, so a resumed run starts the next session the same way; nothing is kept beside it.
- **The next session starts from the best state.** When a hole's last session (one that ended in an error, which is tried again, is skipped) ended as `oscillation`, `holeStart` takes the best of the `best` states of the
  hole's sessions (fewest errors, then fewest `sorry`, the latest on a tie) and the prompt ends with it (`startSection`): the session was stopped because its
  checks oscillated; start from this state, session k's check with its counts, not from where the last one ended; its AUX and PROOF regions (each cut at
  `HOLE_START_CHARS`, 4000 characters); check it first, take another approach, and do not add `sorry` to lower the error count. A missing blob gives no state
  (the card is still changed).
- **With a different card.** Hole sessions had no card. The session after an oscillation asks for one (`HoleSessionRequest.card`, `avoid`: the cards the hole's
  sessions had) and the orchestrator adds it after the prompt as the fleet's sessions have it (`heuristicSection`, the tools a card names left out, since a hole
  session has none of them): `holeCard` of `cards.ts`, the first card of the run's bank (built-in and pack cards) whose condition holds on the hole's statement
  after one session, the cards that key on the statement's features first, none of `avoid`, with no draw, so a resumed run gets the same card. The oscillating
  session that had no card is thus followed by one with a card, and one that had a card by one with another. **Fallback:** when every card that applies is
  avoided, the session gets no card, and the prompt's own request for another approach stands alone.

A hole session whose errors fall, or that ends for another reason, is unchanged, and so is the session after it; a prover's session does not use the rule
([m0-loop.md](m0-loop.md#oscillation)). The impasse and the restart change no claim's status. `orchestrator/test/oscillation.test.ts` runs it with the simulated
Lean and the faux model: two oscillating sessions stop after three of their twelve responses, the second and third start from the first's best state (not from
the last state, nor from the second's worse best) with two different cards, and a resume cut between the sessions starts the third the same way. Not run
against a real Lean or model.

## Suspicion has a price (plan change VL4)

Plan Task 74, Ruling 46. M12's option `suspectFirst` (default false; `longProof` sets it where M12 has `blueprints`, a value the person gave staying).
A hole suspected false is one with a `suspect_false` node of the problem: the pre-flight's `plausible` found a counterexample, or a session said
`statement_wrong` and Lean did not check a proof of the negation. The node stays evidence: nothing here sets a status, and a hole is false only when
Lean accepted its negation through `validate`. With the option:

- **The pre-flights come first.** In M12's `schedule` step, after the tasks are made and before the local redraft and the choice, every ready hole task
  that has no `m12_preflight` record yet gets its pre-flight (`preflightReady`, in the order the tasks were made): the same battery, `plausible` and
  negation battery it would get before its first session, with no model call, so a suspicion is known before a sibling's session is paid for. What it
  settles (a hole proved, or false through `validate`) the task reads when it runs.
- **The proof numbers price it low.** A ready suspect hole's disproof price is `SUSPECT_DISPROOF` (0.01) of its price, so `mostProving` tries it first
  among the parts of its decomposition (the part that fails soonest), and the given-clause loop's weight rule takes it.
- **Its local redraft comes first.** A suspect hole is due its local redraft (DP7) whatever its verdicts, as long as it is open, not false, compiles,
  has no work done on stubs, has no task running (a task that has not started does not hold it back), sits at most `redraftDepth` deep and has no
  redraft record; the suspect holes due one are redrafted before the others. A hole task that finds its hole suspect (at its pre-flight, or after a
  session's `statement_wrong`) while that redraft is still to be tried ends there, failed, with no further paid session, and the next step redrafts
  it. Once the redraft was tried (a record, a gate that skipped it, or a call that came to nothing), the hole's tasks work as any hole's.
- **What it does not change.** A suspect hole past DP7's limit (nesting above `redraftDepth`, or depth 0) gets no redraft and its sessions go on, priced
  low; the external coding agent (EA3) still skips every suspect hole. Without `suspectFirst` (and so without `longProof`, in `v1` and `v2`) the order
  of the work is what it was: the pre-flight runs when a hole's task starts, and only a `too_hard` hole is redrafted.

Not run against a real Lean or model. `long-proof.test.ts` runs it with the simulated Lean and the faux model: of two sibling holes, the one `plausible`
suspects is redrafted before the older sibling's session, both pre-flights coming before any session; without the option, and without `longProof`,
the older sibling's session comes first and the pre-flight of the suspect hole when its task starts; a session's unproved `statement_wrong` ends the
hole's task, and its redraft comes before a second paid session. `external-agent.test.ts` checks that a suspect hole is still not handed over.

## A local theory: the draft's definitions (plan change VL5a)

Plan Task 74, Ruling 46. M12's option `localDefs` (default false; `longProof` sets it where M12 has `blueprints`, a value the person gave staying).
The draft from the informal proof, and a hole's local redraft (DP7), may declare **definitions** before their `have` steps:

- **The prompt.** `draftPrompt` with `defs` (version `draft-2`; `draft-1` without the option, unchanged) tells the planner of a DEFS region
  (`DEFS_FORMAT`): `def` and `abbrev` named `aux_...`, each complete, and lemmas about them, each proved or left to `sorry`; nothing else. The answer is
  JSON `{defs, proof}`; `defs` is asked for, never required (the schema has it only with the option), and an empty one is a draft without definitions.
- **The screen, before Lean.** `defsProblems` in `lift.ts` refuses the whole region, and the draft is recorded not healthy with the reason and no Lean
  check, for anything the validator's structural screen of an AUX region refuses (`structuralCheck` with `SKETCH_POLICY`: only `def`, `abbrev`,
  `theorem`, `lemma`, names starting `aux_`, attributes `simp`, `reducible`, `irreducible`; no `axiom`, `opaque`, `instance`, `class`, `structure`,
  `attribute`, `notation`, `macro`, `syntax`, `implemented_by`, `extern`, `native_decide`, `unsafe`, `partial`, string literal, `#` command), for a
  `def` or `abbrev` whose text holds `sorry` or `admit` (an unknown constant, about which anything can be stated), and for a declared name that the
  signed target statement names. The signed statement is outside the regions and is compared by its elaborated type at every validation and by the
  certifier, so a definition cannot change it; the screen keeps a definition from even shadowing one of its names. `structure` is not an AUX command
  of the validator, and widening the validator is left to a reviewed change.
- **The lift.** The region is the head of the AUX region (`liftHaves` keeps the AUX it is given first). The extracted step lemmas follow it; a step
  whose statement names a definition that a DEFS lemma left to `sorry` also names gets `-- uses: <that lemma>` above its `-- step k:` line. Read as a
  blueprint, a DEFS lemma left to `sorry` is a hole like a step (open until Lean proves it), and the definitions and proved lemmas are the blueprint's
  context (`others`), which `contextFor` (task 51) puts in the header of each hole that names them, transitively.
- **The link lemma and the composition.** With the option, the decomposition's link lemma is stated under the problem's header with the context of
  all its holes (its proof's AUX leaves those commands out), and `propagate` composes with `contextHeaders` ([graph.md](graph.md)): the definitions
  go at the head of the composed AUX, and a command that restates a locked one is left out of the file (`withoutLocked`).
- **Frozen once checked (LP3).** With `freeze`, before each outer session the definitions and proved lemmas of the problem's own kept draft (healthy,
  registered: Lean checked it) are locked into the problem's file (`freezeDefs`, through `ProblemContext.lock`, screened and checked like any frozen
  link), ahead of the proved holes that name them, and recorded in the session's `accepted_lemmas` node. A redraft's definitions stay in its hole's
  header.

Nothing here sets a status: a definition is text in a file Lean checks, a hole stated with one is `open` until `validate` accepts its proof, and the
target is proved only by a validation of the signed statement and the certifier's replay. Without `localDefs` (and so without `longProof`, in `v1` and
`v2`) the prompt, the schema, the lift, the link lemma and the composition are what they were.

Not run against a real Lean or model. `lift.test.ts` checks the region's place, the `-- uses:` lines and the context of each hole, and twenty
regions the screen refuses (an axiom, an opaque constant, a structure, an instance by command or attribute, `implemented_by`, `extern`,
`native_decide`, notations, a macro, an `attribute` command, a name without `aux_`, a definition in `sorry` or with `decreasing_by sorry`, `unsafe`,
`partial`, `#eval`, and a name of the signed statement). `long-proof.test.ts` runs a draft with a `def` through the simulated Lean, which refuses a
file that names the definition without it: the holes that name it carry it, every file Lean saw that names it has it, it is locked into the file,
the holes proved in their sessions compose into the target through `validate`; a refused region gets no Lean check; without the option the prompt
is `draft-1`. `compose.test.ts` checks the composition with context headers.

## An external coding agent at the maximum depth (plan change EA3)

Plan Task 82, Ruling 48. Off by default, in no defaults set and no arm. With `RunConfig.externalAgent` (the agent's settings as in
`config/library-builder.json`, with the caps below; it needs `longProof` and M12's `blueprints`, and is refused at setup otherwise), the
orchestrator gives M12 `ProblemContext.externalHole`, and a hole whose sessions are spent is **handed to that coding agent** once,
before its task fails and it counts as failed for a refinement round, when all of these hold:

- its last verdict is `too_hard` for a reason other than `budget`;
- the claim has no `suspect_false` node of this problem (a hole suspected false goes to a redraft or a round, not to the agent);
- it sits **past DP7's limit**: its nesting (`nestingOf`) is above `redraftDepth`, so it can have no local redraft of its own (with
  `longProof.depth` 1, a hole of a hole's redraft; with depth 0, every hole). A hole that may still be redrafted is not handed over;
- the claim has had no external session yet, and the problem has had fewer than `maxHoles` (default 1), both read from the
  `m12_session` records, so a resumed run counts the same;
- the problem's remaining allowance covers `budgetUsd` (absent: anything left; it is then the agent's dollar cap).

The agent works through the `coding-agent` builder's job `hole` ([library-builder.md](library-builder.md#the-job-hole)): one file,
the claim's own small file as its workbench renders it (the header, the frozen context, the given lemmas with `sorry`, the lemma with
the proof `sorry` between the markers), with notes above the AUX region: the informal step as a quoted comment and the first lines of
the last errors of its sessions, marked as unchecked data. The job's gate refuses any change outside the proof and runs the validator's
token screen; then the proof is checked on the claim's workbench as a hole session's `lean_check` would be (without scratch commands),
and M12 reads the result as any session's: a check the workbench accepts makes the claim `computed` through `validate`, a proof done
on stubs goes to its link lemma. Over ACP a refused proof goes back once per round with Lean's first error (`rounds`, default 2). The
session is an `m12_session` with `external` (`agent`, `transport`, `rounds`, `usage`, `unmetered`, `reason`); with no accepted proof
its verdict is `too_hard` (`model_said`), and the agent's last message, when `screenProse` lets it through (one line, no code), is its
`argument`, which the next refinement round's planner reads as the hole's last argument. The agent's word changes nothing.

Cost: the agent's reported cost is charged to the problem's ledger (a child of kind `hole`) and journaled as a `model_call.finished`
of `line:M12` at the site `scheduler.external` (model `external/<agent>`, no tokens). An agent that reports no cost needs
`allowUnmetered: true` at setup; its jobs are charged $0, marked `unmetered` and counted in the report. `timeoutSec` (default 900)
bounds one hole. `harness solve --external-agent NAME [--external-agent-config FILE]` sets it; a resumed run does not hand holes over
(the agent's settings, which may hold keys, are not journaled: `run.started` records the agent, the transport, the caps and the
variables' names). The values of `env`, and every value the config file's `${env:NAME}` expanded to (`externalAgent.secrets`), are
hidden in the agent's recorded output, reason and last message. The key `externalAgent` of a settings file (`--settings FILE`, which the
interface's settings panel writes, plan change EA6) is read the same way: its `${env:NAME}` are expanded when the file is read, and their
values go to `externalAgent.secrets`.

Not run against a real agent, Lean or model. `external-agent.test.ts` runs it with a fake agent script, the simulated Lean and the faux
model: a hole of a redraft that ended too hard is handed over and its proof makes the same claim `computed` through the workbench; a
proof that also edits another declaration is refused before any check; over ACP a refused proof goes back once with Lean's error and is
accepted at round 2; no hole above the limit, none the budget stopped and none suspected false is handed over; `maxHoles` holds; the
agent's last message is the argument; an unmetered agent without `allowUnmetered`, and the setting without `longProof`, are refused at
setup; and with the setting present but nothing handed over the requests and the journal are those of a run without it.

## Options of M12

| Option | Default | Meaning |
|---|---|---|
| `subgoals` | true | named holes as claims and tasks |
| `innerSessions` | 8 | one-call sessions of a hole's task (without blueprints) |
| `maxInnerTasks`, `rounds`, `stepTasks` | 8, 2, 2 | the bounds above |
| `ageRatio`, `weightRatio` | 1, 4 | the given-clause ratio |
| `subsumption`, `subsumeFacts` | true, 40 | closing claims by known facts |
| `ladder`, `fractions` | true, [0.3, 0.6] | the escalation ladder |
| `blueprints` | false | blueprints, hole sessions, pre-flight, verdicts (CA9 to CA11) |
| `holeTurns` | 12 | model responses in a hole session (blueprints only) |
| `holeSessions` | 2 | sessions of a hole's task (blueprints only) |
| `holeContinuation` | false | a hole whose last session was cut by its turns gets one session more than `holeSessions`, under the same caps, before a refinement round splits it (blueprints only; the orchestrator turns it on under `RunConfig.longProof`) |
| `holeProgress` | false | with `holeContinuation`: more sessions instead of one, as long as each session cut by its turns brought Lean closer to done (plan change VL3; the orchestrator turns it on under `RunConfig.longProof.holeProgress`) |
| `refine` | false | refinement rounds: a planner call rewrites a blueprint Lean refused, or whose holes had their sessions with one not proved (blueprints only; CA12, PA11) |
| `maxRefinements` | 8 | the most refinement rounds for a problem (refine only) |
| `repair` | false | the repair pass: a session that ends on Lean errors has its failing blocks cut to `sorry`, checked once, and recorded as a blueprint (blueprints only; CA13) |
| `maxRepairs` | 2 | the most repairs for a problem (repair only) |
| `drafts` | 1 | the drafts asked for, of which the one with the fewest holes after the lift is registered (`fromInformal` only; DP3; `longProof.drafts` sets it) |
| `freeze` | false | frozen links: proved holes and accepted `aux_` lemmas move into a locked prefix shown by statement only (blueprints only; LP3, DP5; `longProof.freeze` sets it) |
| `fromInformal` | false | the first blueprint is a `have` sketch drafted from the accepted informal proof and lifted by Lean (blueprints only; LP2, DP1; `longProof` sets it) |
| `redraftDepth` | 0 | the local redraft: a hole that ended `too_hard` (not for the budget) is drafted again as a blueprint on its claim, nested at most this deep; 0 is off (blueprints only; DP7; `longProof.depth` sets it, default 1) |
| `illPosedHypotheses`, `illPosedChars` | 12, 300 | the screen of an ill-posed hole at the lift: a hole of a lifted draft with at least this many hypotheses (explicit binders), or a statement of at least this many characters, gets no session and goes to its local redraft, once; 0 turns a threshold off (blueprints only; [IS3](#an-ill-posed-hole-is-screened-at-the-lift-plan-change-is3)) |
| `suspectFirst` | false | a hole with a `suspect_false` node is priced low to disprove, the ready holes' pre-flights run before the choice, and a suspect hole gets its local redraft before any further paid session (blueprints only; VL4; `longProof` sets it) |
| `kernelDecide` | false | the pre-flight's battery may use `decide +kernel`, first and alone on a chunk of a range (VL9; `longProof` and a Lean sketch set it) |
| `localDefs` | false | the draft (and a hole's redraft) may declare definitions in a DEFS region, screened before Lean; each hole naming one carries it; with `freeze` the draft's are locked once checked (`fromInformal` or `redraftDepth`; VL5a; `longProof` sets it) |
| `seed` | null | the scheduler's draws |

What M12 records: `m12_sketch` (a sketch; `editsOutsideRegions` and `leanHoles`, the check's flags; with blueprints also `blueprint`, `uses`, `failureClass`, `dropped`; with `refine` also `depth`, `errors`, and for a planner's blueprint `planner`, `refinedFrom`, `round`; for a repair `repairOf`; for the draft from the informal proof `planner`, `fromInformal` and `lifted`, and for a hole's local redraft also `redraftOf`; for a draft that was not kept `discarded`; for a lifted draft whose screen found ill-posed holes `illPosed`, and for a second result `again`, IS3; for a person's Lean sketch `human`, `by` and `file`, VL6), `m12_session` (a session; with blueprints also `stop`, `turns`, `verdict`, `workDone`, `work`, `workHash`, `negationValidated`, `argument`; for a session that oscillated `best`, and for one that had a heuristic card `card`, IS4; for the external coding agent's session also `external`, EA3),
`m12_subsumption`, `m12_preflight`, `m12_refine_stop` (a planner call that failed), `hole_verdict`, `suspect_false`. All are facts, none a status, none learned.

## Inner provers and tasks (PC4 item 1)

Each unproved hole gets a `prove` task, proposed by `line:M12` through the task API: acceptance
"the hole's claim is at least `computed`", budget `{sessions: innerSessions}` (default 8), and
`parentTaskId` set to the previous task on the same hole when it is a retry. The options
`maxInnerTasks` (default 8: tasks for the holes of one sketch, that is per outer session, as PC4 item 1 asks; a later sketch's holes get their own), `rounds` (a hole's tasks in all, default 2) and
`stepTasks` (tasks worked between two outer sessions, default 2) bound the work. Tasks are
`ready` when proposed; the orchestrator moves them `running` when the line starts one and `done` or
`failed` when it ends, with the reason the line gives.

The **inner prover** is the line's own: each session is one model call (site `scheduler.inner`, so
the report counts its spend) that returns a proof of the hole, which goes through `validate` like any
prover's. Its prompt has the target, the hole, the header and the reasons of the last three failures. The hole's claim changes status only if Lean accepts the proof. Each session
is recorded as an `m12_session` node (ok, cost, reasons), from which the posterior is computed.

Where an outer prover is told, the briefing (`briefing` hook) has a section "Lemmas of your sketch":
the proved holes with their names and proofs, and the ones not proved (`Not proved: aux_right`). That
is how a proved lemma reaches the outer prover's next session, so that it can use it by name.

## Subsumption

A claim can be closed by a more general one that is already known. `forwardSubsume` takes a new
claim and asks `lean.meta` ([lean-meta.md](lean-meta.md)) for the known facts it is an instance of;
`backwardSubsume` takes a new fact and finds the open claims it covers. Both compare only claims under
the same header, at most `subsumeFacts` (default 40) at a time. A candidate pair is never trusted:

- `lean.meta` only proposes. The special case gets an `instance_of` edge to the general fact, and the
  edge is checked by Lean: its link lemma is the general statement applied to the case, closed by one
  of a short list of tactics (`INSTANCE_CLOSERS`: `exact h`, `apply h`, `simpa using h`, `aesop`...).
- The case closes through propagation only if that edge becomes `lean_checked`. A pair `lean.meta`
  proposes and Lean refuses is recorded as unchecked and changes nothing.
- A link lemma is not a fact (`isLinkLemma`): it is not compared with other claims.
- If `lean.meta` is down, the line counts the failures and stops asking after two.

Each pair tried is an `m12_subsumption` node (instance, general, edge, checked).

## The escalation ladder (PE4 of the memory-evolution plan change)

The ladder is a rule of the run, kept in the orchestrator and the journal; the scheduler supplies
the measure of progress. Rung 0 is the provers and the lines that work from the start. A line says
it belongs to a higher rung with `Line.rung` (1, 2, ...). A rung counts **only if its line is on**. Rung numbers are compressed: the rungs of a run are the sorted distinct `Line.rung` values of the enabled lines, as indexes 1, 2, ... (a line alone on `rung: 3` is rung 1), and `from` and `to` of `ladder.escalated` are these indexes, not `Line.rung`. A line on a rung above the problem's is idle: the
orchestrator gives it no `beforeProvers`, briefing, session or tool until the problem reaches the
rung, when it starts the line with `beforeProvers` (or `resumeProblem`). A cut between the event and the line's start leaves the line active and not started, so a resumed run calls the `beforeProvers` of every active rung line again, even though the provers had begun: it must be safe to call twice (a line that keeps state records it once).

A problem moves up when the dollars spent **since its last Lean progress** reach a fraction of the
problem's budget: the option `fractions` (default `[0.3, 0.6]`, one for each move).
**Lean progress** is a new subclaim of the problem's claim that Lean accepted (`computed` or
`proved`), or fewer open holes in the best healthy sketch (the one with the fewest; a hole's local redraft,
DP7, is a blueprint of the hole and is not read). The orchestrator
reads it with `progressOf` after each session, writes a `ladder_progress` node when it changes (the
mark of the spend at that moment), and when the spend since the mark reaches the fraction, appends
`ladder.escalated` (problem, from, to, lines, threshold, spend since progress, budget, reason). The
journal checks the event: the spend since the last progress must reach the threshold, and the rung
moves up. The marks are nodes, so a resumed run reads them back and decides the same.
The option `ladder: false` turns the rule off: every enabled line then starts at once, as without M12.

The report ([m0-loop.md](m0-loop.md)) adds a table **Problem / Solving rung / Dollars per rung**:
for each problem, the rung at which it was solved (only for a certified `proved` or `refuted`; none otherwise, a candidate included) and what each rung cost,
read from the journal alone. A session's cost is counted at the rung in force when it ended, and a
one-shot call at the rung of its own event; the dollars per rung add up to the problem's cost.

Line `M18` ([curriculum.md](curriculum.md)) is the line of rung 1 and `M15` ([archive.md](archive.md)) a line of rung 2; `M16` (rung 2 in the plan, [induction.md](induction.md#program-search-line-m16)) is built (its `Line.rung` is set in the package). The ladder is tested
with a stand-in line of rung 1, with M18 and with M15. Dollars that a rung's line spends count in the problem's spend since its last Lean
progress, so M18's variants hasten the move to the next rung; a proved variant is not Lean progress (it is no subclaim of the target).

## The budget gate

![The budget gate: a price against a chance before each paid launch, the probe first, and a run budget shared in rounds](images/budget.svg)

Task 29 (PB1 to PB5 of `plans/plan-change-proportional-budgets.md`, Ruling 31). Before this, a problem spent its whole budget whatever its chance of success was: every prover started at once and every session ran until the budget stopped it. The gate puts a price against a chance before each paid launch. It is **off by default** (`harness run --gate`, `RunConfig.gate`); without it nothing here applies and the run is as it was. The rule and the probe live in `@seshat/scheduler` (`gate.ts`), the orchestrator applies them (`budget-gate.ts`), and the answer is journaled as `budget.gated` ([journal.md](journal.md)).

**A probe the repeat rule stopped.** A probe whose one session was ended by M6's repeat rule ([guards.md](guards.md#the-repeat-rule); the session result carries `lineCause: "repeated_failure"`) runs one more session, the one that is told to change approach, under the same probe ledger, so the probe's cap in dollars is unchanged; only then does the gate judge it. At most one such session per probe: a second stop by the repeat rule, or a stop by any other cause, leaves the probe as it was.

**A probe its cap cut.** The pilots of the set `v2` showed probes cut by their cap (a tenth of the allowance) after 12 to 26 Lean checks, while the model was still working; the gate then read "no Lean progress" and ended the problem with 90% of its allowance unspent. A session the cap cut says nothing about the problem: it is no failure. With the gate setting `probeExtend` (a boolean, default false: `harness run --gate` and the set `v1` are as they were; the set `v2` turns it on), a probe whose session was ended by the probe's own cap (the attempt ended for want of budget, and what the task spent reached the cap; not because the model stopped, the turns ran out, a guard or the repeat rule ended it, or an error), whether or not it had made a Lean check yet (fib-calB-1: a model that thought for the whole cap and was cut as it called its first tool had told the gate nothing either; the reason then says "before its first Lean check"), and that the gate would otherwise skip for want of progress, runs **one extension** before the gate judges: one more session of the first prover, taken up from where it stopped, under a new probe ledger of twice the probe's cap, so a probe spends at most three times its cap in all (30% of the allowance at the default). At most one extension per problem. It is journaled as a second `probe` row of the wave (`budget.gated`, `by: "probe"`) whose reason says so ("the probe was cut by its cap after N Lean checks: one extension of $X"); no new field, and a resumed run reads that row, so it never grants the extension twice. The report counts it apart from the probes. A second cut ends at the gate as before. The repeat rule's extra session above is independent and unchanged.

**Why a probe overshoots its cap (task 51; the replay saw up to 48%).** A response is charged after it arrives, and the session looks at its ledger only when a turn ends (`finishTurn`: `ledger.exhausted`, which is `usd >= limit`). The call that crosses the cap is therefore paid in full, and the calls of a late turn are the dearest of the session, since the context has grown: a probe of $0.05 whose last call costs $0.024 ends at $0.074. The overshoot is bounded by one call (the retry path already refuses a resend that would pass the cap, `wouldExhaust`). Stopping before a call whose last price would pass the cap is possible but was left out: the probe's extension reads "what the task spent reached the cap" to know a session was cut by its cap, and a session stopped just under it would no longer be read as cut, so the extension would not run. Changing both together is a decision for a later task; the overshoot is documented, and it is the price of a probe that is cut while it is still working.

**The rule (PB1).** A launch has an estimate (dollars, from the mean cost of the sessions already paid on the problem, or a first guess when there are none) and the claim's chance of success, a Thompson draw from its success posterior ([fleet.md](fleet.md#posteriors)). The launch goes ahead when

```
estimate <= share(site) x remaining x pSuccess
```

where `remaining` is what is left of the problem's budget and `share` is the part of it one launch of that site may cost: `wave` and `session` 0.5, `task` 0.25, `judge` 0.1 (`--gate-share SITE=X`). The rule is a function of its numbers, so the same numbers give the same answer. The draws (the Thompson draw, the flat prior's, the floor's) are seeded by the run's seed and a key of the **request**: the problem, the site, and the prover and session, or the task, or the round of the wave. They do not depend on the row the answer lands on, so provers that ask at the same moment, in whatever order, draw what they would have drawn alone, and a resumed run asks the same question and gets the same answer. The posterior a draw is made from does depend on which attempts have finished; it is recorded in the row's reason. `budget.gated` carries the numbers (the estimate, what is left, the budget, the share, the chance, the threshold, the rung) and the reason in words, with the posterior ("Beta(a, b) from n attempts"); the journal recomputes the threshold and refuses an answer that does not follow from it.

**The floor (PB2).** A fixed fraction of the launches the rule would skip go ahead anyway (`--gate-floor`, default 0.1; a draw under the fraction). Without it a posterior that is wrong would never be corrected, since a skipped launch produces no evidence. A launch the floor let through says so (`by: "floor"`, `exploration: true`) and the report counts them and their estimated price. The row carries the draw and the fraction (`floorDraw`, `floorFraction`), and the journal refuses a floor row whose draw is not under its fraction, or whose estimate is not over the threshold (the floor lets through only what the rule skipped; a widening for want of Lean progress has no threshold to check). A floor of 0 turns it off.

**Where `decide` is asked (PB3).** The rule has no numbers at a cold start (no attempt counted on the claim) and is near its threshold at a tie (the estimate within the margin, `--gate-margin`, default 0.1, of it). Only there is the question put to `decide` at `budget.wave` (a wave of provers, or a session of one) or `budget.line` (a line's task, or a judge call), as a choice between `launch` and `skip` ([decide.md](decide.md)). The state of the question holds counts and dollars and no mathematics. A decision that is off, fails, or is not made leaves the rule's own answer, which at a cold start is the rule on the flat prior's draw. The answer is booked in the journal with `by: "decide"` and its decision id, and the journal checks that the decision is in it, is about this problem, was asked at `budget.wave` (a wave or a session) or `budget.line` (a task or a judge call), and answered what the row does. The model calls cost money, are booked to the pseudo-line `gate`, and the report adds them up.

**The model's `launch` against the rule's `skip` (IS8).** Where the rule says `skip` (by the rule itself, at a cold start or a tie) and `decide` answers `launch`, the rule's `skip` stands unless the frontier changed since the problem's last skipped gate answer. A change is read from the journal, not from the model's answer, which carries no structured reason: a finished attempt whose check passed or typed every step, or an entry of the frontier that is a subclaim, a case or a reduction (a hole proved is one), with a place in the journal after that skip (with no earlier skip, any such progress counts). The ladder's own measure of progress has no place in the journal and is not read here. An accepted override is journaled as a `gate_override` impasse (`reportImpasse`, one record for each override, with its decision id; the action is the policy table's) and the row is `by: "decide"` as before. After `MAX_OVERRIDES` (2) overrides with no Lean progress since, a further `launch` is refused for the problem: the row stays the rule's `skip`, and its reason says that the model's answer was refused and why; new progress after that skip makes an override possible again. A refused answer is not an impasse, and it costs what the call cost. A `launch` by the rule, and a `skip` that `decide` agrees with, are written as they were.

**Probe first (PB4).** A problem does not start with its whole fleet. The first prover runs one session under a child ledger of at most a tenth of the problem's budget (`--gate-probe`, default 0.1); its stop is `probe`, a pause, not an end. The gate then answers once for the wave: it **widens** (the other provers start and the first one resumes) when the probe made Lean progress (the measure of the ladder above: a subclaim proved, or fewer open holes, or an attempt that failed deep enough to count as progress), or when the floor lets it through, and otherwise **skips** (`by: "progress"`: the first prover ends with the stop `gate` and the other provers never start). A widening after progress is still under the rule: it can be refused for its price. Sessions after the first `minSessions` (default 2, `--gate-min-sessions`) of a prover that goes on are gated at the site `session`: one low draw cannot end a widened prover after its first session, and the tasks of a line and its judge calls at `task` and `judge`: a task the gate skips is cancelled with the reason "the budget gate skipped it".

**The probe reads the frontier (LH3).** With `RunConfig.frontier.show`, a probe that grew the verified frontier ([frontier.md](frontier.md)) with a new subclaim, case, reduction or accepted `aux_` lemma, outside a blueprint too, made Lean progress, and the row's reason says "the frontier grew: KIND: STATEMENT"; `evidence`, dead-end and `best` entries do not count, and the growth is measured from the moment the probe began. Without the setting the measure is what it was (`orchestrator/test/budget-gate.test.ts`).

**An informal proof counts once as progress (task 51; PA5's second half).** When the problem has an accepted `informal_proof` node (the informal loop's result, [informal.md](informal.md)) and the probe made no Lean progress, the widening reads the proof as progress, **once**: the formula decides as it does after Lean progress, and the row's reason says "an informal proof was accepted (not checked by Lean)". A second probe, a later turn or a later judgement does not count it again: the gate reads its own earlier rows for that sentence. Without an accepted proof nothing changes. The replay (Task 50) had four problems stopped after the probe, each with an accepted informal proof journaled before the probe ended.

**A formal-cost triage (plan change PA14).** With `RunConfig.triage` (off by default), after the informal loop and before the first outer session, a pure function (`triageProblem`, `triage.ts`; no model call, no Lean) classes the problem from what the journal holds: the accepted informal proof (characters, numbered steps, and the declaration names `lean.search` found for its facts, as a share of the named facts), the `plausible` result, the first-cases table when one was computed, the statement's length and the allowance. A fact that is a short description, not a declaration name, is not judged by search: a name query for a sentence finds nothing, and reading that miss as a missing lemma made every prose disproof look hopeless (the conj58 run: 0 names found for 5 descriptions). The class and its reasons are a `formal_triage` node of the claim. The thresholds are named constants (`MAX_PROOF_CHARS` 6000, `MAX_STEPS` 12, `SHORT_PROOF_CHARS` 4000, `MIN_FACT_SHARE` 0.5, `LONG_STATEMENT_CHARS` 1500, `SMALL_BUDGET_USD` 0.1, `SHORT_PROBES` 3; the `long` class is described below): no accepted proof, a proof over the limits or more than half its named facts unfound is `skip` when the allowance is under $0.10 (about one short try's probes) and `short` otherwise; a proof of at most 4000 characters with every named fact found, a short statement and no sign that it is false is `invest`; the rest is `short`. The gate reads the node, only where the probe made no Lean progress, since a probe's Lean progress is stronger evidence than a prior: `skip` ends the problem at its probe (no informal credit, no floor); `short` widens as the rule says but the provers' work after the probe is held under a ledger so that the problem spends at most `SHORT_PROBES` (3) probe caps in all; `invest` changes nothing. Without the gate the node is only journaled. `harness audit` shows the triage in each dossier, computed from the journal alone when the run made none ([audit.md](audit.md)). The arm `solve-v2-informal-triage` ([ablate.md](ablate.md)) measures it. Nothing has run on a real model: the thresholds are guesses to be tuned on the replay of the 1967 A5 and 2025 B5 journals.

**A long proof (plan change LP4).** With `RunConfig.longProof` (`{ triageUsd?, dryChecks? }`, off by default; it needs `triage`), the triage has a fourth class, `long`: an accepted informal proof over the short limits (more than `MAX_PROOF_CHARS` characters or `MAX_STEPS` numbered steps), with at least half its facts found by `lean.search` and nothing else against it, on an allowance of at least `triageUsd` (a `RunConfig` default, `DEFAULT_LONG_TRIAGE_USD`, $1, since no host setting carries it yet), is `long` where it would have been `skip` or `short`; below `triageUsd`, or without the option, the class is what it was. The gate then follows the frontier for such a problem, in the two places it already looks at progress. At the probe, the frontier's growth (a proved subclaim or `aux_` lemma, a case, a reduction: `evidence` and dead ends do not count, whatever `frontier.weights` says, unless it sets them) counts as Lean progress even without `frontier.show`, beside the ladder's measure, which already counts a healthy blueprint and its closed holes. Under `longProof` Lean progress at the probe widens the problem, whatever its class, by `progress` with `progress: true` (the informal credit alone does not; a wave the allowance cannot pay goes to the formula): the formula's one Thompson draw from a posterior of one or two attempts stopped a problem with frozen links on LP6's real run (a draw of 0.002 from Beta(1, 2)). After the widening, a session of a `long` problem is not weighed by the formula (which, with a low success chance, would stop a problem that is closing its holes): it is launched while the frontier has grown within the last `dryChecks` finished sessions, and the gate stops the problem when `dryChecks` (default 3) finished sessions in a row closed nothing, by `progress` with `progress: false` and the count in the reason, like any other stop. A session counts as closing something when `frontierGrowth` (LH3) has a point between the end of the session before it and its own end; the count is read from the journal, so a resumed run gives the same answer. The allowance still bounds the problem. Not run on a real model: `dryChecks` and `triageUsd` are guesses, and a hole that takes more than three sessions to close is stopped.

**A hole cut by its turns (plan change LP5).** Under `RunConfig.longProof` the orchestrator sets the M12 option `holeContinuation`: when the last session of a hole ended `too_hard` with the reason `turns`, the task runs one more session than `holeSessions` (the same `holeTurns`, the same gate and ledger rules; one continuation, not one for each cut), and only then does the hole count as failed for a refinement round. A hole the model called `too_hard`, or that the budget cut, gets no continuation. Without `longProof` nothing changes.

**A hole that progresses (plan change VL3).** With the M12 option `holeProgress` as well (which `RunConfig.longProof.holeProgress: true` sets, a value the person gave M12 staying; the plan's `holeContinuation: "progress"`, as two booleans because a line option is typed by its default), the continuation follows Lean: each hole session records `progress`, Lean's errors plus `sorry` at its first and at its last check that Lean answered (`HoleSessionResult.progress`: a check whose `leanStatus` is `valid`, `sorry` or `lean_error`; a check refused before Lean, and one Lean did not answer, a timeout or a server or REPL error, whose empty messages are no distance 0, is not counted). Past `holeSessions`, the hole gets one session more each time its last session was cut by its turns and ended closer to done than it started and than the last earlier session that Lean checked ended (`holeSessionLimit`; a session in between with no `progress` is skipped); the first session that does not, a session the model ended, or one Lean never checked, ends the continuation, and a refinement round or DP7 takes the hole as today. The money is still the problem's: each session is under the gate and the ledger, and the problem's allowance bounds the sessions. Why: on run 7 (2026-11-24, VL1), 22 of 25 hole sessions ended `too_hard` by `turns`, 12 of them on true holes whose errors fell within the session. Simulated in `refine.test.ts` (errors 3 to 2, 2 to 1, then flat: two continuations; a session that ends on a timed-out check: none) and `hole-work.test.ts` (the rule, oscillation included); not run on a real Lean.

**A problem the gate stopped.** Without a team the stop ends the problem: it is `unsolved`, its first prover has the stop `gate`, the others are cancelled, and a resume of an interrupted run keeps it stopped. In a run with turns (`--human` or a turn limit, [human.md](human.md)) the stop does not end the problem: the turn ends at an impasse (`breakpoint.kind` `impasse`, the problem named), the probe's prover stays paused and the others ready, and the problem waits for the team. The next turn, after a hint, a steer or a new budget, asks the gate again, with the draws of a new round (the floor has another chance), and the probe is not run again. A stop is final only within the turn, the ladder rung and the budget it was given at (`turn` is a field of `budget.gated`); if nobody changes anything the gate may stop the problem again, and the team may drop it (`harness steer --drop`).

**The price of a task.** A line's task is priced at its sessions times what a session costs (`taskUsd`): the chance of success is in the rule's threshold and is not counted in the price too. A line that gives its own `pSuccess` to `budget.ask` must give a number from 0 to 1; anything else is refused before it is journaled.

**A claim certified earlier (PB5).** With the gate on, a problem whose chain already holds the claim proved or refuted (a run on `--memory-from`, under the same Lean environment, where the memory carries the status over) is not launched again: the problem ends `skipped`, the journal holds a `budget.gated` row `by: "memory"` and no model or Lean call is made. The estimate of that row is the price of one session, and the report counts it as avoided spend. Without the gate the loop launches the problem again, as it always did. The soft failure memory ([fleet.md](fleet.md#soft-failure-memory)) has no state in which a claim is exhausted for good: what it records of past failures lowers the chance, and the gate prices that.

**In the report and the table.** The report adds a paragraph and a table of the gate by site (launched, skipped, let through by the floor, decided by `decide`, avoided dollars) read from the journal alone, with no model call (PB8). The avoided dollars are **an estimate** at the moment of the skip, not money that was spent or measured, and they are marked as such wherever they appear. What the gate is worth is measured by `harness ablate --experiment gate` ([ablate.md](ablate.md#experiments)): four arms, no gate, the rule, the rule with `decide` asked of the model, the rule with `decide` asked of Jev, on the same problems and budget, compared by cost to first success.

**Resuming.** The settings are written into `run.started` and a resumed run reads them back; the answers already journaled are not asked again.

**Not run.** The gate is tested with a simulated Lean and the faux provider: the rule and its arithmetic, determinism, the floor's rate over many draws, the probe cap, widening and skipping, `--memory-from`, the report, resume. Whether it pays on real problems, whether its defaults (shares, floor, probe fraction, margin, `minSessions`) are right, and whether Jev answers its two sites better than the model, have not run.

## Impasses

Plan change IS0 (`plans/plan-change-impasse-signals.md`, Ruling 49). Seshat retried well and redirected badly: when the work produced evidence that the current path was dead (a verified informal disproof, a hole that restates the theorem, a session whose errors oscillate), nothing read it as a reason to change course. An **impasse** is that evidence, journaled once, with the action one table gives it.

- **One record.** `impasse.detected` `{ problemId, claimId?, kind, evidence, action }` ([journal.md](journal.md)), written by the orchestrator only. `kind` is one of `false_target`, `self_check`, `ill_posed_hole`, `oscillation`, `refused_checks`, `plateau`, `missing_library`, `gate_override`, `fidelity`; `action` one of `redirect`, `redraft`, `stop_session`, `stop_problem`, `ask`. The projection keeps them in a table (`Projection.impasses`), and a line reads its problem's through the memory (`MemoryStore.impasses`).
- **One table.** `IMPASSE_POLICY` (`@seshat/scheduler`, `gate.ts`, beside the budget gate's rule): `false_target` redirects, `self_check` and `ill_posed_hole` redraft, `oscillation`, `refused_checks` and `gate_override` stop the session, `plateau` and `missing_library` stop the problem's work, `fidelity` asks. Under consortium human mode ([human.md](human.md)) `ask` replaces the action of the two kinds that would end a problem's work, so the team says; an `ask` in a run without a person is a warning in the report and the digest, and the work goes on. Detectors only report; the table decides.
- **One helper.** `reportImpasse` (orchestrator, `budget-gate.ts`) journals an occurrence (a problem, a kind and a claim) once and returns its action; when the journal holds it already (the same process, or the one a resumed run continues) it writes nothing and returns the recorded action with `fresh: false`, so a resumed run keeps to what was decided and does not act twice on it. A kind that repeats on one claim (`gate_override`) passes an `occurrence`, a line of the evidence that tells its records apart. The site that detected the impasse takes the action.
- **From a line.** A line reports through `ProblemContext.impasse` (`@seshat/lines`), which the orchestrator gives as `reportImpasse` on the problem's journal and
  which returns the action; a context an older caller builds has none, and the line then takes the table's action with nothing journaled. M12 reports its
  ill-posed holes this way ([IS3](#an-ill-posed-hole-is-screened-at-the-lift-plan-change-is3)).
- **From a session.** A prover's session and a hole session report `refused_checks` (plan change IS5, [m0-loop.md](m0-loop.md#refused-checks)): the third check
  in a row that the harness refused before Lean ran it, once for each session (the attempt, or the hole session's key, is the occurrence); the action,
  `stop_session`, ends that session, and a hole session that ends so has the verdict `too_hard`. A hole session also reports `oscillation` (plan change IS4,
  [A session that oscillates](#a-session-that-oscillates-plan-change-is4)), once for each session: its `stop_session` ends it, and the next session on the hole
  starts from the best checked state with a different card.
- **From a check's errors (IS7).** A prover's session reads the unknown identifiers of the last check Lean answered (`missing-library.ts`,
  `MissingLibraryWatch`): the same name in three distinct sessions, with no verified `lean.search` hit for it, is a `missing_library` impasse. The
  policy's `stop_problem` stops the problem's spending on its provers and records the library builder's `library_gap` node (the builder's own
  unknown-identifier trigger, three distinct attempts), so a configured builder can fill it between runs; without a memory it stops with the reason.
  Under consortium the table's `ask` ends the turn at a `missing_library` breakpoint: the problem waits for the team and nothing is ended. Only a
  **complete** search that proved the environment has none counts: a name the search found is out, and a run without `lean.search`, or one whose search
  could not answer, does not stop on a guess (cost: a missed builder job, never a wrong stop). The watch reads the outer provers' sessions; a name
  seen only in hole sessions is not counted yet (cost: a missed stop, never a wrong one).
- **From the intake (IS9).** With `intake.fidelity`, the formal statement's fidelity is read before any paid session ([literature.md](literature.md#statement-fidelity-is9)):
  a back-translation of the Lean statement judged against its source text (`fidelity.back`, then `fidelity.review`), and the small-instance probe
  (`vacuity`, `plausible`, the test lemmas, and the cheap-tactics triviality check) read as the same signal. A mismatch is a `fidelity` impasse,
  journaled on the problem's claim with the evidence (the verdict and the reading, or the probe's line). Its action is `ask`: a run with a person
  stops the turn with the breakpoint `fidelity`, and an automatic run logs it, the report and the digest listing it, and goes on. It never stops a
  signed statement on its own and changes no status.
- **Where it shows.** `harness report` has a paragraph "Impasses" and the campaign digest a section of the same name ([campaign.md](campaign.md#the-digest)): the problem, the kind, the action, the first line of evidence.
- **Trust.** An impasse is a scheduling decision, never a status: no action changes a claim; a status changes only through `validate`, and only the certifier's kernel replay makes `proved` or `refuted` ([trust.md](trust.md)).

The detectors come with the items of the plan change. The first is IS1's false target ([informal.md](informal.md#a-disproof-the-work-turns-to-the-negation)): an accepted informal disproof whose twin Lean linked; its `redirect` makes the negation M12's root and the outer provers' file. IS2's `self_check` ([informal.md](informal.md#the-model-checks-itself-plan-change-is2)) is reported by the informal loop when a text reaches its passes after `informalFirst.selfCheckAfter` (2) `wrong` verdicts, once per problem and claim; its `redraft` is read as "the acceptance is drafted again": one more independent verifier pass of the same text. A run without an impasse writes no `impasse.detected` and its journal is what it was. Tested with the simulated Lean (`orchestrator/test/impasse.test.ts`): the table, the journal's checks, once per occurrence across a reopened journal, the report and the digest.

## The budget in rounds

Task 35 (plan change CA8). In the first real runs the first problem took 92% of a run's budget. With `RunConfig.budgetRounds` and a run budget `runUsd` for K problems, the problems are worked round-robin, a slice at a time. It is **off in `harness run`** (and with one problem, or without `runUsd`, it changes nothing) and **on in `harness solve`'s defaults set `v2`**. The rotation is `rounds.ts` of the orchestrator; it only decides which problem gets the next slice and how large it is, and nothing inside a slice differs from a problem worked alone (the gate, the probe, the ladder and the lines act as before).

- **The cap.** In round r (from 0) a problem may have spent at most `max(runUsd / (4K), floor) x 2^r` **in all** (`roundCap`). The `floor` (plan change PA5) is what the probe may spend, the gate's `probeFraction` (a tenth) of the problem allowance `problemUsd`, and is used only when the budget gate is on (a run with no gate has no probe, and the cap is `runUsd / (4K) x 2^r` as it was): in the third real run round 0 gave a problem $0.0169 (run budget $1.35 for 20 problems) while one probe cost $0.03 to $0.07, so 19 problems were parked with nothing learned. The floor never exceeds the allowance (the slice never does either), and under `budgetShare` the problem's ledger still bounds the slice. With `$1.35`, 20 problems and an allowance of `$0.50`, round 0's cap is `$0.05`, then `$0.10`, `$0.20`. Later rounds keep doubling from that round 0. Its slice is that cap less what it has already spent, and never more than the problem allowance `problemUsd`, which still binds. The slice is a child ledger of the problem's: when it is spent the provers pause with the stop `slice` (their tasks stay running, nothing ends), as the probe's provers do, and the problem asks the rotation for its next slice. The provers then go on from where the journal says they stopped (the file, the last check, the notes), a session the cap cut being counted as a session used, as in a resumed run.
- **A probe a slice paused.** Before PA5 round 0's cap (`runUsd / (4K)`) could be below the budget gate's probe cap (a tenth of the problem allowance); with the floor it no longer is at round 0, but a later slice (the cap less what the problem has spent) or a resumed run can still be, and then the slice, not the probe's own ledger, runs out during the probe's session. The probe is not started again: at the problem's next slice its prover goes on from where the journal says it stopped (no new `tasks.start`), still as a probe, for one more session under a probe ledger of what is left of the probe's cap (the cap less what the problem has spent on it). When that cap is spent, or the session ends, the gate judges as it does for any probe; if nothing is left of the cap, it judges at once. Its answer is journaled once.
- **Parking.** At the end of a round, every problem whose slice ended and that is not solved is measured. It has **Lean progress** when the ladder's measure improved since the round began (a subclaim proved, or fewer open holes, `progressOf`), or, as the budget gate's probe reads it, a check typed every step and left only goals (depth `PROGRESS_DEPTH`) where none had. A session that the slice cut is no failure: its `failureClass` stays absent, and the class of its last check is kept apart in `lastCheckClass` of `attempt.finished` (only when the option is on), which only this measure reads, so that its progress is seen. A problem without progress is **parked**: `problem.parked` is journaled, and what it did not spend stays in the run's budget for the others.
- **Taking up again.** The next round is made of the problems that went on. When every problem is solved or parked and budget remains, the parked problems are taken up again, in a round of their own with the next, larger cap (`budget.round` with `resumed`). A solved problem, or one that ended for any reason, leaves the rotation.
- **Order.** Slices are given in the order of the round (the run's problem list), at most `concurrency` at a time; the same journal and outcomes give the same rotation.
- **The warning.** A run with the option warns once, in its log, when `problemUsd` is above `runUsd / K`: one problem can then take more than its fair share, up to the round's cap. It warns once too, when the run budget cannot give every problem the floor (`K x floor > runUsd`): the problems are then served in the run's order, a slice each, until the budget is spent, and the last ones may never begin.
- **Journal and resume.** Every round is a `budget.round` event (its number, cap, problems, and the marks the round's end is compared with) and every parking a `problem.parked` event ([journal.md](journal.md)). A resumed run reads them (`recordedRounds`): it takes up the last round where it stands, a slice being over when the problem spent the cap, and ends the round, parks and begins the next as the run that was not cut would have; a problem that had a candidate when the process ended needs no slice, only its end. `packages/orchestrator/test/rounds.test.ts` cuts a run at every round, parking and problem end and holds that the rounds, their caps and the parked problems are the ones of the run that was not cut.
- **In the report.** A paragraph gives the rounds, the last cap and each parking.

**Not run.** Tested with the simulated Lean and the faux model: the arithmetic (with the probe's floor), the measure, three problems whose first would have taken the whole budget (without the option it does; with it all three are solved), one problem, the warning, and resumption. Whether the quarter of the budget of round 0 and the doubling are right on real problems, and how often a session cut by a small slice loses work that a longer one would have kept, have not run.

A problem's share (`RunConfig.budgetShare`, plan change PA4). In the third real run one problem spent a third of the run budget and the last one ran out. With `budgetShare` set and a run budget, a problem's ledger is capped when it is opened (or resumed) at `min(problemUsd, budgetShare x what remains of the run budget / the problems not yet finished, this one included)`; with `budgetRounds` the slices are cut from that ledger, so the bound holds for the problem's total over its rounds, and the one place the rule lives is `problemCap` in `run.ts`. A resumed problem counts its own earlier spend as left, and the journal gives both the run's spend and the finished problems, so a resumed run computes the same bound. `problem.registered` records the cap used (`allowanceUsd`, only under the setting). Absent, the setting changes nothing; the set `v2` turns it on with `budgetShare: 2` and `v1` does not.

## The Lean draft before the probe (plan change CL1, CL2, experimental)

`RunConfig.leanDraft` (`{ maxOutputTokens?, resumes? }`, **off by default, in no defaults set** (`v1`, `v2`); a settings file or the arm `solve-v2-long-draft` ([ablate.md](ablate.md)) turns it on; status `experimental` in [parameters.md](parameters.md)) puts one cheap rung before the probe: a first draft of the proof written in Lean alone and checked by Lean. It is its own `RunConfig` entry, not a field of `gate`, because the catalogue gives each `RunConfig` entry one status and the gate's is not experimental; the budget gate is still the one place that starts it. It needs `gate`, and `checkConfig` says so. `lean-draft.ts` holds all of it; `run.ts` adds one line at the probe's start.

**When.** At a fresh probe: the fresh-probe branch of `gated` in `run.ts`, after `gate.probe()` has journaled the probe, for a problem that was not resumed (`again` is absent) and that the triage did not call `long` (`BudgetGate.long`; the draft is for problems that may be short, and a long one is the frontier's, [above](#long-proofs-the-have-sketch-and-its-lifter-plan-changes-lp2-dp1-to-dp3)). A resumed problem, a probe a slice cut and the probe's extension never draft. The curriculum's variants (M18) run their own provers outside this branch and take no draft; recorded, not built.

**What.** One completion at the prover role's model, with no tools, at thinking `off`, capped at `maxOutputTokens` (default 1024), with the system prompt `lean-draft.system.txt` ([prompts.md](prompts.md#the-draft-prompt-plan-change-cl1)). It is shown the file up to the theorem's `:= by` (the prefix and the header), and the sections of the first briefing that are at hand: a person's sketch and an accepted informal proof (`sketchBriefing`, `informalBriefing`). It is not shown the lines' sections, the cards, the first cases or the state card, which the prover's first session builds inside its own loop. It writes the tactics after `:= by` in one `lean` block; `lean-draft.ts` reads the block and checks the whole of it with `Workbench.check`, the prover's own check, as a tool run of the attempt.

- No error and no `sorry`: the check is a validation, the claim is `computed`, the workbench has a candidate, and the problem ends as it does for any candidate: the certifier settles it. Nothing else decides `proved`.
- An error, or a `sorry` the model wrote: the draft is cut where Lean's first position says (the steps before the top-level step that holds it are kept, the rest becomes `sorry`; a line at the margin that goes on the step above it, such as a bullet `·`, an alternative `|` or a `calc` step `_`, is part of that step; a reply is read at the left margin, the first draft as a continuation; an `unsolved goals` Lean puts at the theorem's `by`, outside the proof, keeps every step). The cut file is checked, to read the goal of its one `sorry` (`LeanSorry.goal`), and the model is asked for one continuation from the checked steps and that goal (truncate and resume, `resumes` times, default 1; 0 asks none), under the same cap and ledger; the steps and the continuation are checked as one file. The cut file is a working file: a file with a hole is no validation, and it is never submitted.
- When the last file still has a break, and the run has the classical battery (`sorryBattery`, or `longProof`'s default one: the same `linesBattery` the lines get), the battery runs once on the cut file's `sorry` (`sessionSorryBattery`, no second battery); a file it closes is checked like any other and can be the candidate. Without the battery the last cut file is not even checked.
- Whatever is left, the attempt finishes `invalid` (class of the last whole file's check) and the probe runs as it would have.

**What it records.** One attempt like any other, through the journal's own events: `attempt.started` (prover `draft`, site `gate.draft`, iteration 1, settings `{ mode: "lean_draft", thinking: "off", maxOutputTokens, resumes, promptVersion }`), one `attempt.charged` per response, its checks as tool runs of the attempt, `attempt.finished` (with `checks`), and its messages in `transcripts/ID.json`, which the audit's split of output tokens ([audit.md](audit.md)) reads. M1's "already tried", the negative memory, the audit and the report see it through the claim's attempts. It has no task (it is not one of the problem's provers) and no event of a new type. Two places treat it apart, so that the gate's own numbers are what they were: the gate's numbers are about sessions only, so its price of a session (`sessionUsd`), its success posterior and its count of sessions paid leave the draft out (one predicate, `mode: "lean_draft"`, in `BudgetGate.attempts`); and the workbench notes it among the problem's attempts only when it found the candidate, because the gate reads those for the probe's Lean progress and a cut draft (a typed prefix and a hole) would be read as progress. It stays an attempt for M1's "already tried" and the negative memory, and the fleet sees it there: an attempt of the claim, prover `draft`, which the fleet's posteriors over the claim's attempts count as they count any attempt (the fleet allocates to the problem's provers, and `draft` is none of them).

**Budget.** No path of its own: the probe's ledger is made before the draft (`(sliceLedger ?? ledger).child(capUsd)`) and the probe's session gets the same one, so the probe's cap covers draft and session. A draft that spends the cap leaves the probe's session unstarted, the gate then judges as for any probe, and the problem's budget is never past what the probe was given. It waits no off-peak hour and sends no sampling setting of the prover role.

**Order of first tries by cost (CL6 (b)).** The cheapest rung is the battery on the whole statement, which line M10 runs where a run has it, with no model call; then the draft, one completion of at most a thousand tokens and some Lean checks; then the sampled session, which is the probe. With the draft in place the order holds because the draft is started at the probe's start, before the probe's session and after the lines' `beforeProvers` (where M10 runs on the whole statement), and a candidate from either ends the problem before the next rung is paid. Nothing was built for the order: this paragraph is the check that it holds, and a test pins that a draft's candidate leaves the probe's session unstarted.

**Not run.** Against a simulated Lean and the faux provider only. No general model has been measured writing Lean-only drafts at thinking `off`, and the cut's use of Lean's positions for real errors is untested (as for the repair pass, [above](#the-repair-pass-ca13)). The measurement is the arm `solve-v2-long-draft` of plan change CL4 (`solve-v2-long` plus the draft, `versus` `solve-v2-long`, read per dollar); it has not been run.

## Owners chosen by the fleet (Ruling 29)

`TaskApi.assign(taskId, owner, reason)` ([lines.md](lines.md#tasks)) gives a task of the problem that
has not started to a new owner. The orchestrator refuses an owner that is not an actor name
(`prover:p1`, `line:M12`), a task that has started or ended, and a task of another problem; the call
returns `{assigned: false, reason}` and writes nothing. When the fleet is enabled together with M12 it
implements the hook `assignOwners(problem, tasks)`: for each unowned `ready` task it chooses a
prover by least load, then by Thompson sampling on the provers' posteriors (`chooseOwner` in
`@seshat/fleet`), seeded by `seed:owner:problem:place`. The choice is accounting: the inner prover is
the line's, so the owner records who the work is attributed to, and the ledger can say that.

## Resuming

M12 declares `resume: "rebuild"` ([lines.md](lines.md#resuming-a-run-with-lines)). Everything it keeps is
in the memory's nodes (`m12_sketch`, `m12_session`, `m12_subsumption`) and the ledger's tasks, and
`resumeProblem` makes the process state again from them: the graph state, the pending registrations,
the tasks that a cut left undone. Model calls are replayable: `LlmRequest.reuse` asks the call
for the response a journaled call with the same request hash already holds, which is returned at no
charge, so an inner session that was paid for before the cut is not paid for again. A sketch node
is written when the session ends and registered in a second step (`registered: true`), so a cut
between the two loses nothing: the registration is idempotent (claims are `ensureClaim`ed, the edge is
looked up before it is made).

`packages/orchestrator/test/resume-m12.test.ts` also cuts a run across the ladder's move at every event with a stateful rung-1 line (it fails if the line is not started again) and runs M12 in turns of 1, 1500 and 3000 tokens (a sample), and `resume-adopted.test.ts` pins the recovery of a line's other claims when the problem's candidate was adopted. It cuts a whole M12 run (a sketch with two holes, both
proved, the parent settled) after **every event of its journal except the last** (every cut but the last: 69 cuts at the time of writing) and resumes
each: the run ends, the journal is sound, and for every cut at which no session was in flight the
problem has the outcome, the attempts, the cost and the claims, edges, tasks and statuses of the run
that was not cut. A cut inside the outer session loses the session's sketch, so it only has to end
soundly. This is one scenario with one outer prover, not a matrix of runs.

## Tests, and what has not run

`packages/scheduler/test` covers the pieces: the kernel (the ratio, fairness, ties by seed), proof
numbers (AND, OR, shared claims, cycles), the hole reader, the pricing, the ladder's measure,
and subsumption with a simulated `lean.meta`. `packages/orchestrator/test/m12.test.ts` runs the line
in whole runs: two holes proved and the parent settled through propagation, the briefing's feed
within the inner budget, `maxInnerTasks`, a sketch that cannot be split, the ladder (a rung-1 stand-in
starts when the problem moves up, no move on progress, the ladder off) and the report's rung table.
`packages/fleet/test/owners.test.ts` covers the owner choice.

Everything runs with a simulated Lean, a faux model and a faux `lean.meta`. **Not run** against a
real Lean or model: the link lemma's proof (`intro h_aux_k ...; refine fun ...`), the tactics that
close an `instance_of` link lemma, the `lean.meta` instances call, the inner prover's prompt, and the
price model (the prior of $0.05 a session and the 0.3 and 0.6 fractions are untuned). The lines of
rung 2 do not exist yet.

**Blueprints, not run.** `hole-session.test.ts` and `blueprint.test.ts` run a blueprint of three holes (one depending on another: worked on stubs, waiting, validated after its dependency, the assembled proof through `validate` and the certifier), a cycle, an unreachable hole, an unknown name, a hole restating the target, the three verdicts, a wrong hole whose negation the simulated Lean accepts (and one with only an argument),
the gate's price and refusal, the session's file, and a resumption cut at every record of the wave, all with the simulated Lean and the faux model. **Not run** against a real Lean or model: the hole session's prompt and tools with a real model, the link lemma of a hole with dependencies, the battery and `plausible` on real holes, the price scale by turns.

**Long proofs, not run.** `packages/scheduler/test/lift.test.ts` runs the lifter on its shapes with a stand-in check (a 4-step draft whose battery closes one step, a step in a `cases` branch and one under an `intro`, a taken name, the explicit-argument fallback, a probe Lean refuses), and `packages/orchestrator/test/long-proof.test.ts` runs the draft in whole runs with the real battery on the simulated Lean (`lift-helpers.ts`): a healthy blueprint of three holes registered before the first outer session, the lifted shapes, an extraction that does not compile and a draft Lean refuses going to the first refinement round, and three drafts ranked (the fewest holes, then the fewest steps), a healthy draft kept over a refused one, a gate or a failed call stopping at the drafts made, and a run without `longProof` unchanged. **Not run** against a real Lean or model: `extract_goal` on real goals, the planner's draft prompt, and the battery's time on a draft.
