# Status: beta

Seshat is in beta (version 1.0.0-beta.3): its core loop runs for real and is used, and many of its research lines
are built and tested but have not yet run against a real Lean and a real model. This page says which is which. A
part that runs for real for the first time moves from the second list to the first, and its figure and its node in
the README's diagram change with it ([figures.md](figures.md)).

## What runs for real

With Lean 4.27.0, a model through its API and the certifier in a sandbox:

- `harness solve`, from a statement in prose or in Lean to `RESULT.md`, on competition problems;
- the fast check in a Kimina Lean server, and the certifier's kernel replay, the only way to `proved`;
- the classical tactic battery before any model (line M10), the failure memory and the escalation of sessions
  (lines M1 and M6), and blueprints with refinement rounds, the repair pass and the informal proof first (line M12);
- the variant graph and the context compiler (lines M2 and M4), in a first short run;
- long proofs (`RunConfig.longProof`, the arm `solve-v2-long`), in a first short run; the lifting of a `have` sketch
  into lemmas by Lean's `extract_goal` was then checked on that run's real drafts, not yet inside a run;
- the budget gate and the probe, Lean's language server (`lean.lsp`) and Mathlib search (`lean.search`);
- the intake's literature search, and the graded bench, admitted by Lean;
- `harness ablate`, which compares configurations on the same problems at the same budget;
- `harness campaign --long`, in first short campaigns (four on WrittenOnTheWallII Conjecture 58): the informal
  disproof and its turn to the negation, the impasse records, and the gate's rule against a model's launch (IS0, IS1,
  IS2, IS8);
- a person's Lean sketch (`--sketch FILE.lean`), its link lemma checked and certified, and its hole sessions, one of
  which ended on the oscillation rule (IS4), on the Fibonacci-triangle conjecture;
- `compute.python` in the real Pyodide (its contract), and M10's certificates, in a pass with no model (19 of 40
  closed on `bench/cx4-certificates.json`);
- `scripts/kimina.sh --watch`.

## What is built and tested with simulations only

Written against its interface and tested with a simulated model, a simulated Lean, fake servers and pi-ai's faux
provider: lines M3, M5, M8, M11 and M13 to M18, the consortium turns and the consolidation pass, the heuristic card
bank and its measurement, the fleet's mode banks (`bucketPrior`, `switchOnStall`), the Lean-only first draft
(`leanDraft`, experimental), `consult`, ATP and SMT with reconstruction, the LibraryBuilder, campaigns over many
problems or days, the external coding agent (EA1 to EA6), a model per depth (MM1, MM2) and the panel's role pickers,
the CPU stages other than the certificates (CX5 to CX8, CX10), the remaining impasse rules (IS3, IS5, IS6, IS7, IS9),
and VL2, VL4, VL5 and VL9's range chunks. The
README's diagram marks each node: run for real (green), built (blue), waiting for something real (orange), or
planned (grey).

## Known limits

- The measurements so far are small, and Putnam problems have public Lean proofs that a model may have seen: they
  show that the loop works and what it costs, not how it compares with other systems.
- A `partial def` in a candidate proof is refused by the certifier.
- The Kimina server's memory grows with use; `harness doctor` advises settings for the machine, and
  `scripts/kimina.sh` applies them ([install.md](install.md#3-the-kimina-lean-server)).
- With a person's Lean sketch, the budget gate's probe still runs a prover session on the whole theorem; raising M12's
  `stepTasks` works the ready holes first.
- M12's subsumption check through `lean.meta` was seen once to send Lean a badly encoded file (`&lt;` in place of
  `<`); it fails without effect on the run, and it has not been investigated yet.
- On a slow or loaded machine the simulated marathon test (`marathon.test.ts`) exceeds its 120 s bound; it passes
  alone in 82 to 95 s on earlier days, but took 129 s alone on the same machine on 2026-12-12.
