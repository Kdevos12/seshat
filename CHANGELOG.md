# Changelog

Each version of Seshat, newest first. A version is archived on Zenodo when it is released
([10.5281/zenodo.24354662](https://doi.org/10.5281/zenodo.24354662) points to the latest).

## 1.0.0-beta.3 (2026-12-12)

Impasse signals, computation on the CPU, a person's Lean sketch, an external coding agent for the hardest holes, and
the fixes from the first real campaigns. Unlike 1.0.0-beta.2, some changes act by default: the impasse rules and the
fixes below. The new capabilities (the CPU computation stages, the external agent, a model per depth, the local
definitions, the kernel-only certificates) are options, off by default.

- **Impasse signals** (plan change IS0 to IS9, Ruling 49): one `impasse.detected` record and one policy table beside
  the budget gate's rule. An informal disproof turns the problem's work to the negation (a twin with a Lean-checked
  `negation_of` edge; the claim is `refuted` only after the certifier replays the refutation). The informal verifier
  checks itself and computes a disproof's counterexample. An ill-posed hole is screened when it is lifted. A hole
  session that oscillates ends early and the next starts from its best state. Three checks refused in a row end a
  session. The same missing name in three sessions, when a complete `lean.search` proves it absent, stops the
  problem or feeds the library builder. The gate's rule wins over a model's launch unless the frontier changed. Off
  by default: the proportional plateau stop (`campaign.plateauShare`) and the intake's fidelity check (`intake.fidelity`).
- **Computation on the CPU** (plan change CX, Ruling 47): `compute.python` (Pyodide); certificates in M10's battery
  (modular obstructions, sums of squares on numpy alone, a Sage program for `polyrith`); invariants and small optima
  through z3's Spacer and Optimize; guessing and growth in M8; one heuristic card per exploration move.
- **A person's Lean sketch** (`--sketch FILE.lean`, VL6): `aux_` holes with `sorry` and the target proved from them,
  registered as the first blueprint with no model call, its link lemma checked by Lean. With it, kernel-only
  certificates (`decide +kernel` on chunks of a range, VL9).
- **Long proofs, continued** (VL2 to VL5, VL10): the audit's length slopes; a hole suspected false priced low and
  redrafted first; definitions in a draft, screened before Lean; a bounded view of many frozen links with a search over
  them; the `harness campaign --long` preset.
- **An external coding agent** (EA1 to EA6, Ruling 48): a hole too hard at the local redraft's limit can go to a
  coding agent through ACP; its proof is checked through `validate` like any other. A switch in the settings panel.
- **A model per depth and per role** (MM1, MM2): `roles.planner.deeper` and `roles.hole.deeper`, and a model picker per
  role in the settings panel.
- **Campaigns** stop a dry impasse loop, cap the watchdog's failed restarts, bound a thrown usage limit and honour
  SIGTERM. `harness-bench drift` lists pinned open problems that upstream has solved since the bench's tag.
- `scripts/kimina.sh --watch` restarts the Lean server when it dies or its memory grows past a bound.

Fixes from real runs: the negation of a statement with section variables, and the narrowed `negation_of` link
(conj58); the triage judges declaration names; the counterexample check prefers Python (Sage's preparser makes `1 << v`
a rational); the sorry battery runs before the lines judge a check, and a bare `sorry` is not a session's best state
(M6); an informal text is judged once, and a loop the gate ended is run again; a probe its cap cut before its first
Lean check gets its extension; `solve` reads the first cases under the file's own definitions; the budget gate prices an
M12 hole at what the problem's hole sessions cost, not at the mean of the sessions on the whole theorem (`ScheduledTask.sessionUsd`).

First real uses (deepseek-flash, Lean 4.27.0): the WrittenOnTheWallII Conjecture 58 campaigns found a 31-vertex
counterexample by an informal disproof (the conjecture had been disproved upstream in June 2026, after the bench's
tag: a rediscovery, not an open problem), and its Lean refutation was then completed by hand from the run's sketch; on
the Fibonacci-triangle conjecture, a lemma of Hurlburt and Kettlestrings was proved and certified for $0.056, and a
person's Lean sketch for k = 6 was registered, its link lemma certified and one hole proved. Details in the ledger.

## 1.0.0-beta.2 (2026-11-25)

Long proofs as chains of short ones that Lean checks one at a time, and a cheap Lean-only first draft. Every new
behaviour is an option, off by default: `v1` and `v2` run as in 1.0.0-beta.1.

- Proof lengths in `harness audit` (a "Length" section and `length.json`), and the output tokens of each role split
  into thinking, text and tool-call arguments.
- `RunConfig.longProof`: a `have` sketch written from the accepted informal proof, its holes lifted by Lean's
  `extract_goal` into `aux_` lemmas, several drafts ranked by the holes left, proved links frozen into a locked prefix
  that Lean still checks whole, a `long` triage class with a gate that follows the frontier's growth, verdict reasons
  for holes, one continuation for a hole cut by its turns, and hole sessions with the battery, search, library and
  their informal step.
- `RunConfig.leanDraft` (experimental): before a problem's probe, one completion in Lean only, checked by Lean, cut at
  its first error, resumed once, then the battery.
- The fleet's `bucketPrior` (session modes and thinking levels learned across similar problems, as the heuristic cards
  are) and `switchOnStall` (the next session leaves out the mode and level of a session Lean showed stuck).
- Hole sessions save their transcripts.
- The settings menu has a typed field for every option of every line (a switch, a number, a text or a JSON field),
  read from the line registry, so a new option appears with no interface code.
- New arms of `solve-defaults`: `solve-v2-long`, `solve-v2-long-draft`, `solve-v2-fleet-modes`.
- Plan changes: `plans/plan-change-long-proofs.md`, `plans/plan-change-decomposition-provers.md`,
  `plans/plan-change-chain-of-lean.md` (Rulings 43 to 45).

First real measurement (Lean 4.27.0, `solve-v2-long`, three long Putnam problems the earlier runs had failed or
solved in one arm only): two of three certified for $0.73, every session ran Lean. On that run the `have` sketch lifted no
hole: the lifter did not read the form Lean 4.27 prints (`:= sorry`), and a draft's extractions together timed out. Both
are fixed (one probe per step after a timeout), with printing options under which `extract_goal`'s statements read back
and a leading `by` in a draft stripped: rerun with no model on that run's nine drafts, eight are lifted into 7 to 12 lemmas
each with no Lean error (the ninth draft has a Lean error of its own). Also fixed from that run: under `longProof`, Lean
progress at the probe widens the problem (one low draw of the gate's posterior had stopped a problem with frozen links).
Details in the ledger.

## 1.0.0-beta.1 (2026-11-18)

The first public release: the core loop (`harness solve` with a real model and Lean 4.27.0, the fast check, the
certifier's kernel replay, the budget gate, the tactic battery, Lean's language server and search) and the research
lines built and tested against a simulated Lean and model. [10.5281/zenodo.24354663](https://doi.org/10.5281/zenodo.24354663).
