# Plan change: impasse signals (IS0 to IS9)

Status: **APPROVED by the owner 2026-12-02 at 13:48 UTC** (decision card "Approuver le plan des signaux d'impasse IS0 à IS9 ?", option "Tout, dans l'ordre proposé"; the first real test, the conj58 refutation at most $1.00, still needs the owner's go). Written by the build thread after the first open-problem campaign
(`harness campaign --long` on formal-conjectures' WrittenOnTheWallII Conjecture 58, `conj58-long-1`, $0.52) found, in its
first turn, a counterexample to the statement and then spent three turns trying to prove it. The owner asked (2026-12-02 11:20 UTC)
which other limits could lead to such permanent loops, called it "a serious limit", and approved this proposal's direction
(13:46 UTC: "okay, va pour ta proposition"). Read against `main` at `346ea40`.

## The defect in one paragraph

Seshat retries well and redirects badly. Its stops are budgets (dollars, turns, sessions) and one slow detector (the
campaign's spiral, two cycles of the plateau modes). When the work produces evidence that the current path is dead (a verified
informal disproof, three `statement_wrong` verdicts, a hole that restates the theorem, a session whose error count oscillates,
a library lemma that does not exist, a formal statement that does not say what was meant), nothing reads it as a reason to
change course: the next session starts the same way. Every item below names one such signal, the evidence that shows it in a
real run, and the one response it triggers. All responses go through one place: an `impasse` record and a policy table.

## The shared piece (IS0)

| Id | Kind | Change | Acceptance |
|---|---|---|---|
| IS0 | ADD (`@seshat/core` event, scheduler policy) | **One impasse record and one policy.** A journal event `impasse.detected` `{ problemId, claimId?, kind, evidence: string[], action }`, with `kind` one of `false_target`, `self_check`, `ill_posed_hole`, `oscillation`, `refused_checks`, `plateau`, `missing_library`, `gate_override`, `fidelity`. A single table maps each kind to its action (`redirect`, `redraft`, `stop_session`, `stop_problem`, `ask` under consortium). Detectors only report; the table decides; the campaign digest and `harness report` list the impasses. No impasse ever changes a claim's status. | Simulated: each detector below journals its kind once per occurrence; the table's action is taken; a resumed run reads the impasses back and does not repeat an action already taken. |

## The items

| Id | Kind | Signal (evidence) | Response | Acceptance |
|---|---|---|---|---|
| IS1 | MOD (informal step, M2 twin, M12 target) | **The target is false** (conj58: accepted informal disproof; `statement_wrong` x3 on holes). | The informal step reports a direction (`proof` or `disproof`). An accepted disproof, or N `statement_wrong` verdicts on holes that restate the target, creates the target's prove/refute twin (M2's `createTwin`, reused) and turns M12 and the provers to the negation. Refutation still comes only from a certified proof of the negation. **In progress** (fix of approved work). | Simulated: a disproof creates one twin; M12 drafts the negation; the claim is `refuted` only after the certifier replays the negation's proof; a `proof` run is byte-identical. |
| IS2 | MOD (informal verifier) | **The model checks itself** (conj58: accepted on the third try after `wrong, wrong`). | The verifier runs with no history of earlier rounds and, when a `verifier` role model is set, on that model. After k `wrong` verdicts the acceptance needs one more independent pass. A disproof's counterexample, when it is computable, is evaluated by `compute.python` (or Sage) against the formal definitions before acceptance; the result is a `computed`-level evidence node at most. | Simulated: acceptance after two `wrong` needs an extra pass; a counterexample whose computed values disagree with the text is refused. |
| IS3 | MOD (lifter screen) | **The hole is ill-posed** (VL1 class D: a hole restating the theorem, 12 to 32 hypotheses, 300 to 800 characters). | Screened at the lift, before any session: such a hole is an `ill_posed_hole` impasse and goes straight to DP7's redraft, never to a session. Thresholds by setting. | Simulated: a hole that restates the target or exceeds the thresholds gets no session and is redrafted once. |
| IS4 | MOD (hole session) | **The session oscillates** (run 7: error counts 0, 5, 0; `sorry` added to lower errors; 22 of 22 `too_hard` by turns). | A session whose last three checks show no fall in errors, or whose `sorry` count rises, ends early as `oscillation`; the next session on that hole starts from the best checked state with a different card, not from the last one. | Simulated: an oscillating session stops before its turns run out; the next session's prompt holds the best state. |
| IS5 | MOD (hole and prover sessions) | **Checks are refused** (scratch commands, `import` in the aux region, LSP exploration without `lean_check`, run 4: 15 of 24 sessions). | Two refused checks in a row are an impasse: the session is told the exact rule once; a third ends the session as `refused_checks`. Refused checks count as no progress everywhere. | Simulated: the third refused check ends the session; the rule is quoted once. |
| IS6 | MOD (campaign spiral, LH6) | **The plateau detector is too slow for a small budget** (8 turns at $0.15 = $1.20 of $1.50). | The spiral threshold becomes proportional: no Lean progress for a share of the campaign's cap (default 25 %) is a `plateau` impasse, whichever comes first with the existing cycle rule. | Simulated: a $1.50 campaign without progress stops near $0.40, a $150 one keeps today's cycle rule. |
| IS7 | ADD (Lean error reading) | **A library piece is missing** (run 3, 1967 A5: the same unknown constant across sessions, `lean.search` empty). | The same unknown identifier or missing instance in three sessions, with no `lean.search` hit, is a `missing_library` impasse: the problem stops spending on provers and, when the library builder is on, becomes a builder job; else it stops with that reason. | Simulated: the third session with the same missing name stops the problem with the reason journaled. |
| IS8 | MOD (budget gate) | **The gate defers to the model** (`budget.line answered launch (llm)` nearly always, even where the rule said skip). | The rule's `skip` wins unless the model's `launch` names a frontier change since the last skip; each override is journaled as `gate_override`; after two overrides without Lean progress, overrides stop for that problem. | Simulated: a third override is refused; a rule `launch` is unchanged. |
| IS9 | ADD (intake) | **The formal statement may not say what was meant** (no check today; conj58 shows definitions decide the answer). | At intake, for a formal statement with a source text: a back-translation of the Lean statement compared with the source by the judge, and a small-instance probe (`plausible`, `decide` on small sizes, the sorry battery) that flags a statement true or false trivially. A mismatch is a `fidelity` impasse: `ask` under consortium, a warning in the digest otherwise; it never stops a signed statement on its own. | Simulated: a statement the probe refutes at size 3 is flagged; a back-translation the judge rejects is flagged. |

## Order and cost

IS1 first (in progress), then IS0 with IS1 moved onto it, then IS6 and IS8 (settings and rules, smallest), IS3 and IS5, IS4,
IS2, IS7, IS9. All free to build and test with the simulated Lean and the faux provider. First real test: the conj58
refutation (target `¬ conjecture58` reached through IS1), at most $1.00 of the $1.44 left, with the owner's go.

## Trust rules, unchanged

Only `validate` changes a claim's status; only the certifier's kernel replay makes `proved` or `refuted`. An impasse, an
informal disproof, a computed counterexample or a judge's verdict is evidence or a scheduling decision, never a status.
