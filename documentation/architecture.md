# Architecture

![The packages as layers: commands, orchestration, research lines, capabilities, the journal; Lean at the side as the judge](images/architecture.svg)

## Shape

- **Worker agents** are [pi](https://github.com/earendil-works/pi) sessions (TypeScript, MIT). Each
  attempt gets a fresh session with the tools the orchestrator chooses.
- **A thin orchestrator** decides what to attempt and with what budget, and records every fact in
  the journal.
- **The journal** (JSONL with a hash chain) is the only source of truth. The SQLite projection, the
  indexes and the variant graph are derived from it and can be rebuilt from it. A run whose
  process ended is continued from it alone ([ledger.md](ledger.md#resume)).
- **The task ledger** is the record of the work: what has to be done, who does it, what it may
  spend and when it is done, as tasks that point at claims and edges but never hold a claim's
  status. Only the orchestrator writes it ([ledger.md](ledger.md)).
- **Lean decides** what is proved. A model's output is a candidate until Lean checks it, and a
  claim is `proved` only after certification ([trust.md](trust.md)).
- **Capabilities** (Lean checking, automated provers, SAT/SMT, computer algebra, search) sit behind
  a registry with manifests and an MCP boundary, so that any tool can be updated or replaced
  without touching the core. Tools and skills that people write are installed as **packs**
  (`harness add`): level-2 tools and human-written skills that can never write a claim's status
  ([packs.md](packs.md)).

## Packages

| Package | Role | Depends on |
|---|---|---|
| `@seshat/core` | Ids, canonical JSON, statuses, events, journal, projection, Lean source scanning, sketches, validator, checker and certifier interfaces | Node built-ins only |
| `@seshat/memory` | The memory store: claims (one per statement id), edges, nodes, queries, the reference file of any claim, provenance stamps and epochs, randomized inclusion and effect posteriors, memory carried across runs ([memory.md](memory.md)); M1's strategy and failure classifiers, "already tried" and redundancy ([m1-identity-memory.md](m1-identity-memory.md)); how far a check got, the measure of Lean progress that M6 and the fleet share (`progress.ts`) | core |
| `@seshat/lines` | The line API: line ids and their order, cumulative configs, hooks and their contexts, the checks of a run's lines ([lines.md](lines.md)) | core, memory, registry |
| `@seshat/graph` | Variants, edges checked by their link lemma, propagation with provenance and revocation, composed proofs, the prove/refute twin, ATMS labels, PageRank, graph queries; the line M2 ([graph.md](graph.md)) | core, lines, memory, registry |
| `@seshat/guards` | Line M6: neutral framing, resolved citations, no raw error text, anchored revisions, the drift detectors and the `drift` nodes ([guards.md](guards.md)) | core, lines, memory, registry |
| `@seshat/fleet` | The fleet line: posteriors per strategy and model, Thompson sampling, adaptive width, escalation, the draw of heuristic cards and the `allocation` nodes ([fleet.md](fleet.md)) | core, decide, heuristics, lines, memory, registry |
| `@seshat/heuristics` | The bank of heuristic cards: the card format and its check, the closed families, the context features computed without a model, the built-in cards (the six directives, the starter cards and the CPU exploration cards), the overlap check ([heuristics.md](heuristics.md)) | core, memory |
| `@seshat/registry` | Capability manifests, schemas, host profiles, in-process and MCP (stdio, HTTP) implementations, tool runs, contract tests, `lean.check` adapters, installable packs (manifest, store, skills, heuristic cards, tool index; [packs.md](packs.md)) | core, heuristics, [`@earendil-works/pi-mcp`](https://github.com/earendil-works/pi) |
| `@seshat/lean-kimina` | `LeanChecker` over Kimina Lean Server, and its registry factory | core, registry |
| `@seshat/lean-meta` | The Lean meta tool's client (`lean.meta`), the Lean-backed statement identity, its implementation over a `LeanChecker`, a simulated one; `lean.goals` over Pantograph's REPL | core, lines, memory, registry |
| `@seshat/lean-env` | Lean environments as data: the environment files (`lean/env/`), a TOML reader for them, the resolver, the lock and the environment hash, the generated lakefile, the build, and line M17 ([lean-env.md](lean-env.md)) | core, lines |
| `@seshat/lean-lsp` | `lean.lsp` over lean-lsp-mcp for the provers: the allowlisted tools, one scratch file per attempt, regions and lines as `lean_check` has them, the screening, the answers written for a model, the binding of a run ([lean-lsp.md](lean-lsp.md)) | core, registry |
| `@seshat/lean-local` | Lean on the host: the certifier, a kernel replay in a fresh process of the bench's Lean project, and its registry factory (`lean.certify`, [certifier.md](certifier.md)) | core, lines, memory, registry |
| `@seshat/decide` | `decide`: typed choices, scores and yes/no answers that order work, the Jev and faux backends of `decide.ask`, the forbidden list, the orderer for `prove.search`, the cold-start priors ([decide.md](decide.md)) | core, lines, registry |
| `@seshat/lean-search` | The implementation of `lean.search` (a remote service, a local index, a pattern search) and the harness's push of verified hits into a check's answer | core, registry |
| `@seshat/models` | The line M11: small models of the discrete domain, fingerprints, certified refutations, identification (M11); the implementations of `oeis.search`, `lmfdb.query` and `findstat.identify` | core, lines, memory, registry |
| `@seshat/lit` | Intake (Task 36): the implementation of `lit.search`, the screened quote, the judge call, statement hygiene | core, lines, memory, registry |
| `@seshat/scheduler` | `TaskLedger`, the orchestrator's writer of the task events ([ledger.md](ledger.md)); the saturation kernel and the subgoal scheduler of M12, the curriculum of M18, and the archive, schemas and line M15, join it | core, fleet, graph, lean-meta, library, lines, memory, registry |
| `@seshat/bench` | formal-conjectures scanner, filters, bench index, CLI | core |
| `@seshat/orchestrator` | Composition root (every implementation), the M0 loop on pi, the lines' runtime and registry (`lines.ts`: every line but the suspended M7 and M9), the M1 line, the `harness` command and its subcommands (`solve`, `campaign`, `ablate`, `consolidate`, `add`, `lean-env` and the rest of `harness help all`) | every other package, [`@earendil-works/pi-agent-core`](https://github.com/earendil-works/pi), [`@earendil-works/pi-ai`](https://github.com/earendil-works/pi) |
| `@seshat/ui` | The local interface, `harness ui`: the journal reader, the loopback server and its guards, the process manager, provider settings, the static front end ([ui.md](ui.md)); depends on the orchestrator for the readers and the commands, which loads it only for `harness ui` | orchestrator, core, hono, pi-ai |
| `@seshat/figures` | The figures of the documentation as code: an SVG toolkit with no dependency, one function per figure, `pnpm figures` ([figures.md](figures.md)); used by no other package | Node built-ins only |
| `@seshat/classical` | Line M10: the domain router, the Lean tactic battery ordered by Beta posteriors, the hammer at several cutoffs, the non-triviality test ([classical.md](classical.md)) | core, decide, fleet, lean-meta, lines, memory, registry |
| `@seshat/context` | Line M4: the context compiler, `expand` and `graph_query` ([context.md](context.md)) | classical, core, graph, lessons, library, lines, memory, registry |
| `@seshat/library` | Line M3: the growing lemma library, its BM25 search ([library.md](library.md)) | core, lines, memory, registry |
| `@seshat/library-builder` | The optional LibraryBuilder: a coding agent behind Seshat's gate, gap triggers, the build record ([library-builder.md](library-builder.md)) | core, lean-env, memory |
| `@seshat/lessons` | Line M5: lessons with counters ([lessons.md](lessons.md)) | core, lines, memory, registry |
| `@seshat/induction` | The inductive engine and theory exploration, the sandbox for programs (lines M8, M13, M16; [induction.md](induction.md)) | classical, core, fleet, library, lines, memory, models, registry |
| `@seshat/repair` | Typed repairs and Lakatos-style repair (line M14; [repair.md](repair.md)) | core, induction, lines, memory, models, registry |

`@seshat/abduction` is the one package that is only a skeleton (a `package.json` and an empty
`src/index.ts`, with its dependencies in the lockfile). It is for the abductive engine (lines M7 and M9),
which is suspended and not built ([lines.md](lines.md#suspended-lines)).

Data that is versioned with the code:

| Directory | Content |
|---|---|
| `capabilities/` | One manifest and one contract per capability ([capabilities.md](capabilities.md)). |
| `config/hosts/` | Host profiles: what each machine uses, and where. |
| `bench/` | Bench indexes ([bench.md](bench.md)). |
| `lean/` | Lean libraries that run in the bench's project: SeshatMeta ([lean-meta.md](lean-meta.md)) and SeshatCertify ([certifier.md](certifier.md)). |

## A problem, end to end (M0)

1. The bench index names a problem: a file of the pinned formal-conjectures snapshot and a theorem
   ([bench.md](bench.md)).
2. The file is put in plain-header form, checked against the index, and cut into a sketch: fixed
   parts and two editable regions ([validator.md](validator.md)).
3. The orchestrator records `claim.created` (status `open`) and `problem.registered`, checks the
   original file once for the statement's reference type, makes one `prove` task per prover in the
   task ledger ([ledger.md](ledger.md)), then starts the provers in parallel.
4. Each prover works in sessions, each a fresh pi agent and an attempt in the journal. The agent
   edits the two regions and calls its `lean_check` tool, which runs the fast check and answers
   with Lean's messages and the goals of the `sorry`s at the prover's own line numbers. Lean is
   reached through the capability `lean.check`, so each check is a tool run of the attempt. A run
   can give the agent other tools, such as SageMath (`compute_sage`), Python on Pyodide (`compute_python`) or Lean's language server
   (`lean_lsp`), whose calls are tool runs of the attempt too ([compute.md](compute.md),
   [lean-lsp.md](lean-lsp.md)).
5. A session ends when the model stops, at a limit of turns or context, or when the budget runs
   out. The model's last message becomes the prover's notes (`lesson.recorded`); the next session
   starts afresh from the file as the prover left it, its notes, and what Lean said last.
6. The first proof that passes the fast check makes the claim `computed` (a candidate) and stops
   the other provers. Certification makes it `proved`.
7. The problem ends with `problem.finished` (outcome, attempts, cost), and the run with a report
   built from the journal.

If the process ends before the problem does, `harness run --resume` takes the problem up where the
journal left it: the candidate, the certification and each prover's file and notes are read back,
the budgets start from what was spent, and one certification is recorded per candidate ([ledger.md](ledger.md#resume)).

[m0-loop.md](m0-loop.md) describes the loop in full. The plan's mechanisms come as lines that a run
switches on: their hooks run at fixed points of this loop (before the provers, around each
session and check, after each attempt and problem), and with no line the loop is M0
([lines.md](lines.md)).

## Design rules

- **Modular.** Every tool sits behind an interface (`LeanChecker`, `LeanCertifier`, capabilities).
  Implementations live outside the core and are chosen by configuration, and so is the execution
  host (a workstation for development, a dedicated server for the full bench).
- **APIs only.** Models are called through their APIs and nothing in the harness trains one. Small
  non-LLM components used as they are (an online k-NN over our own proofs, LeanHammer's premise
  selector) are allowed, and each must beat MePo alone in an ablation.
- **Measured.** Each mechanism is an ablation line (M0 to M18 in the plan; M7 and M9 are suspended), run at equal budget on
  the dedicated server. A line that does not beat the previous one is removed.
- **Reproducible.** A run is determined by its journal, the bench index (pinned by its hash) and
  the code revision recorded in `run.started`.
