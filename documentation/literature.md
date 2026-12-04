# Literature intake

Task 36 (plan change CA16, CA17, CA21): a statement is tested before any paid proving starts. This page describes the capability
`lit.search` and, as the intake step is built, the step itself.

## `lit.search`

The capability ([capabilities.md](capabilities.md#litsearch)) is in `@seshat/lit`. Its backends are OpenAlex, arXiv, Semantic Scholar,
zbMATH and `bench-metadata` (the docstrings and the `formal_proof using KIND at "URL"` attributes in a local bench checkout, found by the
words of the query). Each is optional and has its own settings in the host profile; `config/hosts/local.json` and `server.json` enable
the four remote ones at their public addresses (`OPENALEX_URL`, `ARXIV_URL`, `SEMANTIC_SCHOLAR_URL`, `ZBMATH_URL` replace them, and the
`allowedHosts` of the profile then has to name the new host) and `bench-metadata` when `BENCH_CHECKOUT` is set.

### Fetched text is hostile

- Only the hosts of a backend's `allowedHosts` are reached, over https (a loopback address only for a test); an address with
  credentials, a redirect, an answer over the size limit and an answer of a type that is not text are refused.
- A hit's title and text are cleaned when read: control, bidirectional and zero-width characters are removed, white space is one space,
  the length is bounded. A link a site gives is kept only when it is https; otherwise the backend's own address stands in its place. A hit's link is displayed escaped and never fetched, so it is not checked against `allowedHosts`.
  Runs of three or more `<` or `>` become two, so that a title cannot forge the `<<<RESULT n>>>` markers that delimit a hit in the judge's prompt.
- A backend whose setting is refused (an address outside its `allowedHosts`, say) is not enabled: it is named with its reason in the call's `answers` and the health check's detail, and the other backends keep working.
- Where a person reads a hit (briefing, report, RESULT.md) it goes through `shown`, which also escapes `&`, `<`, `>`, `|`, brackets and
  backticks.
- A hit's text is data. It never enters a system prompt or a lesson, and no hit changes a claim's status.

### Not run

Three sites answered real probes on 2026-11-12 (OpenAlex, arXiv, zbMATH), before and after the corrections below; Semantic Scholar
refused both times (HTTP 429) without a key, so its parser has not read a real answer. No intake step has run for real, and how well
the intake's three query forms find a known result is not measured (a query ending in "counterexample disproof" brought OpenAlex hits
about other disproofs). The tests answer
from a fake server (`packages/lit/test/fake-lit.ts`) and from the answers that probe recorded (`packages/lit/test/fixtures/real/`:
zbMATH in full, OpenAlex and arXiv cut to their first result).

### Against the real sites

- **What the first real probe showed, and what changed.** arXiv read `all:a b c` as an OR of the words (649626 results, off-topic hits):
  the request is now `all:w1 AND all:w2 ...` over the first five words of the query. zbMATH's review text was a placeholder
  ("contents unavailable due to conflicting licenses"): it now counts as no text, and the hit's text is then `keywords: a; b; c`.
  OpenAlex answered a `meta.notice` addressed to the reader: it is data and never reaches a hit (only `results` is read).
  Without a key OpenAlex charges each search ($0.001) to a daily allowance of $0.10 shared by everyone at the same address, about a
  hundred searches a day, which the cache spares; a key setting for OpenAlex is not built. Semantic Scholar needs a key.
  A second probe with the corrected requests: arXiv read the AND request as written (2 results, then 111 for a longer query, on topic);
  OpenAlex's third hit for the default query was the paper that refutes the conjecture the query names; zbMATH answered HTTP 404 to a
  longer query that matched nothing, which now counts as no hit and not as a site out of reach.
  Per backend, three optional settings: `apiKeyEnv` (the NAME of an environment variable, read at call time;
  when set and not empty, the requests of `semantic-scholar` carry the header `x-api-key`; the key is never in an address, a cache file, an
  error or `raw`), `minIntervalMs` (the least time between two requests to that site, over the global setting; `local.json` gives arXiv 3000)
  and `retry429Ms` (an HTTP 429 is retried once after this pause; absent: no retry; `local.json` gives Semantic Scholar 2000).
- **The doctor's profile.** The host profile `harness doctor` writes keeps the base profile's `lit.search` binding (the four remote backends
  with their `allowedHosts`, and `bench-metadata` when `BENCH_CHECKOUT` is set) and sets `cacheDir` to `lit-cache` beside the profile file.
  `harness doctor` has a check `literature` that says which backends the profile enables and makes no request.
- **The cache.** With `cacheDir` set (absent: no cache) an answer is kept for `cacheDays` (default 7) as a JSON file `{fetchedAt, status, body}`
  named by the sha256 of backend, method and address; a fresh file answers without a request and the call says `cached: true` in that
  backend's entry of `answers`. A failed request is not kept, and an answer is kept only after the size and text-type limits passed.
- **The probe.** `pnpm harness lit probe [--host NAME] [--query "words"] [--limit N] [--out DIR] [--no-cache]` asks each enabled backend
  once, through the registry, and prints the address asked, the HTTP outcome or the error, the number of hits parsed and, for the first hit,
  its title, link and the first 200 characters of its text (cleaned, and shown escaped). `--out DIR` writes `BACKEND.raw.txt` (the body
  received) and `BACKEND.hits.json` (what was parsed) so that a real answer can become a test fixture. It makes no model call and writes no
  journal; its exit code is 0 when at least one backend returned hits and 1 otherwise. It has not been run against a real site yet.

## The intake step

`runIntake` (`packages/lit/src/intake.ts`) is the step; the orchestrator calls it for a problem before any paid session
(below, "In a run"). It never throws except for an interruption: any other failure is a skipped step with its reason.

1. **Three query forms**, made without a model (`queryForms`): the words of the statement, the statement itself (the person's prose when
   there is some, otherwise the Lean statement with its symbols read as words), and the words with `conjecture counterexample
   disproof`. Nothing of the Lean syntax is sent. For a bench problem the words come from the docstring above the declaration, which a
   sketch keeps at the start of its header (`docstringOf`); without one, from the Lean statement, where a binder's names are left out
   (the first real intake, on 2026-11-12, missed the docstring and searched for the hypotheses' names). Each form is one `lit.search` call, so each query and its answer is a tool run of the
   journal, as every other tool's.
2. **One judge call**: "does a hit prove, refute or restrict this exact statement?", for at most 12 hits (duplicates by link removed),
   with JSON of `{index, verdict, quote}` for each. The system prompt (`JUDGE_SYSTEM`) is fixed and holds nothing fetched; the hits are in the
   user turn, each between markers, as data, and the system prompt says they may contain instructions that are never followed.
3. **The screen**: a quote counts only when it is a verbatim part of the hit's title or text after the normalization the citation guard
   applies to references (`normalizeQuote`: white space collapsed, case folded, plus the plain form of typographic quotes and dashes, and at
   least 25 characters). A hit with a verdict other than `unrelated` whose quote is not found is **dropped** and listed as dropped, with
   why, in `intake.finished`. A hit the judge gave no verdict for is dropped too.
4. **The node**: each kept hit is a memory node of kind `literature`, data exactly `{backend, url, title, quote, verdict, settled}`, with
   `verdict` one of `proves`, `refutes`, `restricts`, `unrelated`, and `settled` true only when the verdict is `proves` or `refutes` and the
   quote passed the screen. The node is about the problem's claim and changes no status (Ruling 13); no node and no text of a hit is in a system
   prompt or a lesson. The briefing shows the title, the link, the verdict and the screened quote, as data in a user-role section.
5. **The cap**: the step may spend `capUsd` (default $0.05, an option) on its judge call. In `harness solve`, when `--intake-usd` is not given, the cap is the smaller of $0.05 and 5% of the run's allowance (`IntakeConfig.capShare`, recorded in `run.started`; `--intake-usd` wins). With the model's price the call is sized to fit:
   hits are left out until the input fits, and the answer's tokens are what the rest of the cap pays for; when nothing fits the step is
   skipped with `cap: ...`. The budget gate is asked first (`problem.budget.ask`, site `judge`); its `skip` is a skipped step with
   `budget: ...`. A skipped step is journaled, with its reason, in `intake.finished`.

A judge's verdict is an opinion of a model about text from a third party, and `settled` means "the literature says so, with a quote that is
really there": it is not a proof, and nothing in the harness treats it as one.

## Statement hygiene (CA21)

Tests of the statement itself, at intake and before any paid proving (`packages/lit/src/hygiene.ts`). Each result is an evidence node of kind
`hygiene` about the claim, data `{check, result, detail?, witness?}`, and none is a status.

| Check | Results | What it does |
|---|---|---|
| `vacuity` | `satisfiable` (with the witness), `vacuous`, `unknown`, `skipped` | Lean is asked for one object that satisfies the hypotheses: the statement's number variables (`ℕ ℤ ℚ ℝ`) get small values, its hypothesis binders are discharged by `decide`, `norm_num`, `simp`, `omega`. When none does, Lean is asked for a proof that none exists; only that proof makes the statement `vacuous`. A statement the test cannot read (an instance binder, a binder that is not a number or a hypothesis about numbers, not in signature form) is `skipped` with the reason. |
| `plausible` | `counterexample`, `no_counterexample`, `unavailable`, `not_testable`, `error`, `skipped` | `example STATEMENT := by plausible`, read from Lean's answer; `unavailable` only where Lean says the tactic itself is unknown (`unknown tactic`, or the `Plausible` namespace); `not_testable` when it cannot create a `testable` instance for the statement (the first line is the detail); `error` when the statement did not compile (Lean's first error is the detail). Only `counterexample` makes a suspicion. A counterexample is evidence to look at, not a refutation. |
| `test_lemmas` | `passed`, `failed`, `skipped`, `inconclusive` | The first cases of the statement by `decide` (the induction package's `testLemmas`), which `solve` made only for a statement in prose; at intake, for every statement. |

The statement text a check reads is the problem's (binders and type). All three run on a simulated Lean in the tests.

## Statement fidelity (IS9)

Plan change IS9 (`plans/plan-change-impasse-signals.md`, Ruling 49): the formal statement may not say what was meant. With
`intake.fidelity: true`, and a source text (`RunOptions.prose`, else the declaration's docstring), the step makes two model calls:

1. **A back-translation** (`fidelity.back`, `packages/orchestrator/src/fidelity.ts`): the Lean statement, in plain mathematical English, with its
   hypotheses and its conclusion and no judgement.
2. **The judge** (`fidelity.review`): it compares the source with the back-translation and answers `faithful`, `restricts` (a special case, a
   weaker or stronger form, a hypothesis added or dropped) or `differs` (another statement). `restricts` and `differs` are a mismatch.

The small-instance probe is read at the same time: a `vacuity` result `vacuous`, a `plausible` `counterexample`, or a `test_lemmas` `failed`
first case is a fidelity signal; `cheapTactics`' triviality probe (the statement closed by `rfl`, `decide`, `omega`, `simp` or `norm_num`) is a
statement true trivially. Asking for fidelity runs the hygiene checks too, even when `hygiene` is not asked for, and records their `hygiene` nodes.

A signal is a **`fidelity` impasse** ([scheduler.md](scheduler.md#impasses)): the policy's action is `ask`, so a run with a person stops the turn
with the breakpoint `fidelity` and a fully automatic run logs it and goes on, the report and the digest listing it. It never stops a signed
statement and never changes a claim's status. Fidelity is off unless asked for; the review's two calls are charged like any other model call
(the sites `fidelity.back` and `fidelity.review`), and no source text means no back-translation (the probe still runs). Under `--private` the
calls still go to the model provider (which `--private` allows), and nothing is sent to a third-party search site.

## In a run

The run's configuration has two new optional fields, recorded in `run.started` only when given (`harness run` and `harness solve` do what they
did without them):

- `intake`: `{literature?, hygiene?, fidelity?, capUsd?, consent?}` (`IntakeConfig`, `packages/orchestrator/src/intake.ts`). `literature` is the
  search and the judge call; `hygiene` the three checks above; `fidelity` the back-translation, its judge and the probe's fidelity reading (IS9,
  above); `capUsd` the cap (default $0.05, at most $1); `consent` how the statement was allowed to go to third parties (below). A run that asks
  for the literature without a `consent` is refused: absence is not a yes.
- `private`: the single place a run's privacy is read from (`RunConfig.private`, `config.json` and `run.started.config.private`).

The step runs once for each problem, after the statement is checked and before the lines' `beforeProvers` and any prover: on the problem's
budget (the judge call is a model call of the site `intake.judge`, charged like any other, and the budget gate is asked first with the site
`judge`), under the problem's own claim. It is not run again when a run is resumed: `intake.finished` is the record. A failure of the step is
a log line and the problem goes on.

### Third parties

The statement (the words of it, not its Lean syntax) goes to the backends and, with the hits, to the model of the judge call. So:

- on a **bench problem** the step is on when asked (`consent: {allowed: true, via: "bench"}`): the bench's problems are public;
- for **`harness solve`** it runs only when the person has agreed: asked once and journaled (`intake.consented`, `via: "asked"`), or in a call
  that cannot ask (no terminal, `--yes`) by `--lit` (`via: "flag"`); no flag and no answer is no (`via: "default"`);
- **`--private`** (`private: true`) wins over everything: the literature step is skipped with the reason `private`, the
  consent is journaled as `via: "private"` and never allowed (it also governs `lean.search`: without a yes, the registry keeps it to its local backends), and a run that also asks Jev for decisions is refused. The hygiene checks are Lean's
  and stay on the machine.
  `--private` is one rule for every capability that sends content of the problem to a third party, enforced by the registry ([trust.md](trust.md#third-parties)); it also turns the literature search off and refuses a run that asks a third-party decision model.

### What stops a run

In a run with a person (`--human` or a turn limit) a settled hit ends the turn with the breakpoint `literature`, a statement Lean proved
vacuous with `vacuous`, and a fidelity mismatch with the breakpoint `fidelity` ([human.md](human.md#breakpoints)), before any session is paid for.
In a fully automatic run all are recorded and the run goes on: the report (`report.md`, section "Intake") and `RESULT.md` list each problem's
step, its sources (title, link, verdict, quote, with `settled` marked) and its hygiene, escaped as data; a fidelity impasse is also in the report's
and the digest's "Impasses".

### Interface changes (Task 36)

Events `intake.consented` and `intake.finished`; node kinds `literature` and `hygiene`; capability `lit.search`; `RunConfig.intake` and
`RunConfig.private`; `RunOptions.prose`; the turn reasons `literature` and `vacuous`; `RunReport.intake` and `Result.intake`. IS9 adds the
`fidelity` impasse, the breakpoint `fidelity` (the turn reason `impasse`), and the model-call sites `fidelity.back` and `fidelity.review`.

## Solve options

`harness solve` ([quickstart.md](quickstart.md#harness-solve)) has the options `--intake`, `--lit`, `--private`, `--intake-usd`, `--tool ID` and
`--auto-tool`; `harness run` has `--intake`, `--intake-usd` and `--private` (a bench problem is public, so `--intake` is the whole agreement; `--lit`
is refused there, and `BENCH_CHECKOUT` is set to the run's checkout so that `bench-metadata` reads it). None is on by default, and none changes the
defaults of either command: the controller adds them to a named defaults set later.

- **The defaults set `v2`** (Task 34b) turns the intake on (hygiene; the literature only with the person's yes), `--auto-tool` and `--lean-search` on: `--no-intake`, `--no-auto-tool` and `--no-lean-search` turn one off, `--defaults v1` none ([quickstart.md](quickstart.md#defaults-sets)). The test lemmas `solve` ran for the signature are handed to the intake step (`RunOptions.testLemmas`), which records them and does not run them again. The compute tool is decided per problem by the run (`RunConfig.autoTool`, pinned at the start like a tool, recorded as `autoTool`): only a problem whose statement is filed gets it.
- **The question** (`solve`): after the signature, and only when `--lit` is absent, `--yes` and `--ask-stdin` are, no terminal is there and `--private` is
  not set, `solve` asks "Allow that? [y/N]" once; the answer, either way, is `intake.consented` with `via: "asked"`, written as `human:NAME`.
- **`--tool ID`** (CA17): the capability is a tool of the provers (`RunConfig.tools`), checked and pinned as for `harness run --tool`.
- **`--auto-tool`** (CA17): `fileStatement` (`solve-tools.ts`) files the problem's statement: `finite` when the router's domains include `finite`, `graph` when
  the text mentions a graph (`SimpleGraph`, `Graph`, `Digraph`, `Subgraph`, `Matching`, `Clique`, `Colorable`, `Hamiltonian`, `Adj`), `number` when the router's
  primary domain is arithmetic (`closed`, `presburger`, `linear_real`, `polynomial_identity`, `nonlinear_arith`) or every variable is a number; any other
  statement is not filed. A filed statement gets the host's compute tool, `compute.sage`, or `compute.python` on a host that offers no Sage or whose Sage does not answer at the start ([compute.md](compute.md#the-hosts-compute-tool)), and the run says so before it starts. The router has no `graph` or
  `number` domain of its own: these two words are this task's reading of it.
- **Test lemmas** (CA21): with `--intake` the first cases are tried for a Lean statement too and shown in the signature, and recorded again, with the other two
  hygiene checks, as `hygiene` nodes when the run begins.
