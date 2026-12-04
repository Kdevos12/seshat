# The library builder and the coding-agent connector

![Lean environments as data: the resolver, the lock and hash, the build; the LibraryBuilder behind its gate](images/lean-env.svg)

The library builder is an option that is off by default and outside the ablations (plan change LC4 and LC5 of
[plan-change-lean-libraries.md](../plans/plan-change-lean-libraries.md); `@seshat/library-builder`). When a run keeps meeting a
concept that neither Mathlib nor the harness library has, or a package has no tag for the pinned toolchain, a coding agent
can be asked to write the Lean for it. The agent is an external program, chosen in a config file. **Seshat decides whether
what it wrote is kept, never the agent**, and what it wrote enters the environment only between runs and without any claim status.

The same builder is **the connector to a coding agent** (plan change EA1 to EA6, Ruling 48): one `coding-agent` builder, two
transports, and jobs that differ by what the agent is given and by the gate that judges what it left. Every job is off unless a
person turns it on, and whatever an agent writes reaches a claim's status only through `validate` and the certifier
([trust.md](trust.md)).

Nothing here has run against a real Lean, a real coding agent or a real Lake ([Not run](#not-run)): the gate and the builder
are tested with a fake agent script, a fake `lake` and a fake certifier.

## The connector

| Job | What the agent gets | Who judges | How to turn it on |
|---|---|---|---|
| `fill` | a clone of the environment's project and a spec: items to formalize under `lean/SeshatLib/<Domain>/`, with test lemmas | the gate ([The gate](#the-gate)), then the certifier; nothing gets a claim status | `harness library build SPEC.json` with `builder: "coding-agent"` in `config/library-builder.json` |
| `port` | the same, for a package with no tag for the pinned toolchain, under `lean/ports/<Package>/` | the same gate, stricter on code that runs while Lean elaborates | the same command |
| `hole` | one file: a lemma of a run that line M12's sessions could not prove, its proof `sorry` | the job's own gate, then `validate` on the claim's workbench ([The job hole](#the-job-hole)) | `RunConfig.externalAgent`: `harness solve --external-agent NAME --external-agent-config FILE`, the key `externalAgent` of a settings file (`--settings FILE`), or the fold "External coding agent (off)" of the interface's settings panel ([ui.md](ui.md#settings)) |
| `compute` | (plan change EA4) | | **Not built.** There is no job `compute` and no `harness agent compute` command yet. |

**Transports.** `transport: "cli"` (the default) runs the agent's non-interactive command with the prompt on standard input;
`transport: "acp"` opens an Agent Client Protocol session ([Transports](#transports)). Both run behind the same `sandbox`
command, with the same environment allowlist, time limit and gate.

**The agent's settings**, the same for every job (`agent` in `config/library-builder.json`, the object itself under `externalAgent`):

| Setting | What it is |
|---|---|
| `agent` | `claude-code`, `codex`, `opencode`, `agy`, `pi`, `gemini`, `hermes` or `goose` (with `--external-agent NAME`, the flag's NAME) |
| `transport` | `cli` (default) or `acp` |
| `command` | the agent's command instead of the default for its name and transport (an argv, or a string split on whitespace; placeholders `{model}`, `{budget_usd}`, `{budget_seconds}`) |
| `model` | passed to the agent as `{model}`, exactly as written; never chosen by Seshat |
| `env` | the variables the agent gets besides `PATH`, its own `HOME` and `TMPDIR`; write a key as `${env:NAME}` |
| `sandbox` | the command put in front of the agent (`bwrap ...`); required unless `unsandboxed: true` |
| `unsandboxed` | `true` runs the agent without a sandbox command, on the person's word |
| `acp.mcpServers`, `acp.deny`, `acp.cancelGraceSec` | ACP only: the MCP servers of the session, the tool kinds refused (default `["fetch"]`), the seconds a cancelled turn is given (default 5) |

**Caps.**

| Cap | Job | Default | What it bounds |
|---|---|---|---|
| `budget.usd`, `budget.seconds` | `fill`, `port` | none (`{budget_seconds}` is then the `timeoutSec`) | the dollars and seconds passed to the agent as `{budget_usd}` and `{budget_seconds}`; over ACP a reported cost at `budget.usd` cancels the turn |
| `timeoutSec` | `fill`, `port` | 3600 | the agent's run, killed at it |
| `build.timeoutSec` | `fill`, `port` | 3600 | the gate's build |
| `maxHoles` | `hole` | 1 | holes handed over per problem |
| `rounds` | `hole` | 2 | prompts of one ACP session (a refused proof sent back with Lean's first error); the CLI has one |
| `timeoutSec` | `hole` | 900 | seconds for one hole, every round included |
| `budgetUsd` | `hole` | absent: what is left of the problem's allowance | dollars per hole passed to the agent; a hole is handed over only if the problem's remaining allowance covers it |
| `allowUnmetered` | `hole` | `false` | runs an agent that reports no cost (below) |
| `repo`, `ref` | `hole` | absent: a directory with the hole's file alone | the Lake project the agent's clone is made from |

**The unmetered rule.** Seshat counts an agent's spend only from a cost the agent reports: the last cumulative `usage_update`
cost over ACP, and Claude Code's `total_cost_usd` on the CLI. `reportsCost` names the agents counted on to report one before they
run: Claude Code's default CLI command only. Any other agent, transport or `command` is **unmetered**: for the job `hole` the
run's setup refuses it unless `allowUnmetered: true`, and with it the agent's jobs are charged $0 and counted and reported as
unmetered. An unmetered agent is bounded by its time limit alone. A library build has no ledger: it records the reported cost
and charges it nowhere.

**Keys.** A key is written `${env:NAME}`, never as its value: in `config/library-builder.json`, in the file of
`--external-agent-config`, and in the `externalAgent` of a settings file (the settings panel writes the agent's variables only
this way, and refuses a value in clear). The variable is read when the command starts (a variable that is not set stops it), every value it
expanded to is hidden in what is journaled, and `run.started` records the agent, the transport, the caps and the names of `env`'s
variables only.

## The interface

```ts
interface LibraryBuilder {
  readonly id: string;
  build(spec: LibrarySpec, options: { budget; timeoutSec; signal? }): Promise<LibraryBuildResult>;
}
```

| Builder | Does |
|---|---|
| `none` (default) | Builds nothing. The result is `skipped`, and the gap is only recorded. |
| `coding-agent` | Runs an external agent (its command line, or an ACP session: [Transports](#transports)) in a clone of the environment's project, then applies the gate below. Its job `hole` ([The job hole](#the-job-hole)) proves one lemma of a run. |

A **spec** (`LibrarySpec`, written by a person or by a later spec writer, never by the agent) has a job, a domain, a reason,
the imports the new files may use, the items to formalize (an informal statement, the expected name and `def` or `theorem`),
and the **test lemmas**: statements in Lean that the agent must prove under exactly those names. `fill` formalizes the items
under `lean/SeshatLib/<Domain>/`; `port` brings a package that has no tag for the pinned toolchain under `lean/ports/<Package>/`
(it names the git address, the rev and the libraries to build). For a spec that is not a human's, the git address (a plain https address), the rev, the package name and the libraries are checked against fixed shapes, since they reach the coding agent's prompt. A definition with no test lemma that states something about
it makes the spec invalid. `harness library build SPEC.json` reads it.

**Who wrote the spec.** A spec has an `author`. `human:NAME` is trusted as written (`harness library build` marks the file's spec `human:cli`:
whoever runs the command answers for it). Any other author's spec is unverified text on its way into a prompt and into Lean (Global Constraint 16), so
`specProblems` runs it through the strict screen first: the reason and each informal statement must pass `screenProse` (one line, no code, link or
instruction, at most 300 and 400 characters), and each test lemma's statement must pass the validator's scanner and token list. A spec that does not
is invalid, and the agent is not started.

## What runs

1. The project (`repo`, a git repository whose tree is a Lake project, with the Lean files under `libRoot`, default `lean`)
   is cloned (`git clone --local --no-hardlinks`, then checked out at the base commit). It is a clone, not a `git worktree`:
   a worktree shares the repository's git directory, and an agent that can write there can plant hooks that run in the harness's
   next `git`. The agent gets a home directory of its own with nothing in it.
2. The agent runs non-interactively with the prompt on standard input, in a process group that is killed at the time limit or
   on abort. Its command is the settings' `command` (an argv, or a string split on whitespace) or the default for its name:

   | `agent` | Default command | Checked |
   |---|---|---|
   | `claude-code` | `claude -p --output-format stream-json --verbose --permission-mode acceptEdits [--model M] [--max-budget-usd N]` | Against the published CLI reference, 2026-11-25: every flag exists (`--max-budget-usd` is print mode only). Print mode denies a permission prompt that no one answers, so without `--permission-mode acceptEdits` the agent could not write its files; that flag was added. Bash commands (`lake build`) still ask and are denied: set `command` with `--permission-mode bypassPermissions` behind a sandbox for an agent that builds its own work. That a prompt on standard input alone, with no query argument, is read is not stated there. |
   | `codex` | `codex exec --sandbox workspace-write [--model M]` | Against the published non-interactive guide, 2026-11-25: with no prompt argument `codex exec` reads the prompt from standard input; it runs in a read-only sandbox by default, so `--sandbox workspace-write` was added. `--model` is not named on that page. |
   | `opencode` | `opencode run [--model M]` | Not checked: the published CLI page shows `opencode run "message"` and names neither `--model` nor standard input. |
   | `agy` | `agy --output-format stream-json [--model M]` | Not checked. |
   | `pi` | `pi -p [--model M]` | Not checked. |

   A flag whose value is not set (`{model}`, `{budget_usd}`) is left out with its value. No row was checked against an installed
   release, only against published documentation where the column says so: **check each against the installed release** before
   the first real build (`harness doctor --agents` does it, [Checking the agents](#checking-the-agents)).
   `sandbox` is a command put in front of the agent (`bwrap ...`); without one the builder is not made unless
   the settings say `unsandboxed: true`, the rule of the certifier ([certifier.md](certifier.md#where-untrusted-code-runs)).
3. **The environment of the agent is `PATH`, a `HOME` and `TMPDIR` of its own, and the variables the settings' `env` names, and nothing
   else.** The harness's own keys (the model providers', `JEV_API_KEY`, `LEAN_SERVER_API_KEY`) never reach it unless a person copies one
   into `env`. The config writes `${env:NAME}`, which fails when `NAME` is not set. The journal keeps the names of the keys, not
   their values.
   The clone keeps no remote (`git remote remove origin`), so the project's path is not something the agent can fetch from.
4. The agent's exit code is not a verdict. What it left is judged by the files.
5. **The gate's own commands** (`git`, `lake build`, the plan's `prepare` commands) run through one runner (`gateRunner`). Each gets an allowlisted
   environment: `PATH`, `LANG`, `LC_ALL`, `ELAN_HOME` (or `$HOME/.elan`), a `HOME` and `TMPDIR` of its own, and the variables the plan's `build.env` names. `git` also gets
   `GIT_CONFIG_NOSYSTEM`, no global config and a time limit (300 seconds). `lake` and the `prepare` commands compile and run the agent's code, so they run behind the
   same `sandbox` command as the agent, or, with `unsandboxed: true`, without one; with neither, the build does not start. Every command runs in a process group that
   is killed at its time limit or on abort. **Seshat cuts no network itself**: that no code reaches the network while the build runs is the sandbox's job (`bwrap --unshare-net`,
   say), and `lake exe cache get` needs a network of its own, so a sandbox for the build step has to allow it or the cache has to be filled before.

## Transports

How Seshat talks to the agent is `agent.transport` (plan change EA2): `cli` (the default, as above) or `acp`. Both are one builder:
the clone, the agent's environment (`PATH`, its own `HOME` and `TMPDIR`, the variables of `env` and nothing else), the `sandbox`
command in front, the time limit, the gate and the record are the same, and the gate decides what is kept whatever the transport.
**Seshat decides, never the agent**: neither an exit code nor a stop reason is a verdict.

With `acp`, Seshat is a client of the **Agent Client Protocol** (JSON-RPC 2.0, one message per line on the agent's standard input and
output). It starts the agent's ACP command, then:

1. `initialize` with protocol version 1 and **no `fs` and no `terminal` capability**: the agent reads and writes with its own tools,
   inside the sandbox, and the gate reads what it left. An agent that answers another protocol version is refused.
2. `session/new` with the clone as `cwd` and the MCP servers of `acp.mcpServers` (stdio; `{clone}` in a value is the clone's
   directory). Absent, `harness library build` gives the `lean-lsp-mcp` command that `lean.lsp` wraps (`uvx` with the pinned
   release, `LEAN_PROJECT_PATH` the clone); `[]` gives none.
3. `session/prompt` with the spec's prompt (the same text as on standard input over the CLI). The agent's `agent_message_chunk`
   text is kept as its output; `usage_update` is recorded (tokens used, context size, cumulative cost).
4. **Permission requests** (`session/request_permission`) are answered by the settings: a tool kind listed in `acp.deny` (default
   `["fetch"]`: the network is the sandbox's to give, and the CLI transport's print mode denies a fetch too) is refused; a request
   that names a path outside the clone is refused whatever its kind; anything else is allowed, once (`allow_once`
   rather than `allow_always`, so that every request is asked; a request that offers no `allow_once` is answered `cancelled`). Every answer is journaled with its reason. A path is placed by
   resolving each component physically, as the kernel would: a link is followed where it stands and `..` goes to the parent of
   what came before it, so `clone/d/link/../passwd` with `link` to `/etc` is `/passwd`. A path that starts with `~`, is a URI
   (`file://...`), holds a NUL byte, has a `..` after a part that does not exist, or cannot be resolved (a name too long) is
   refused. **The answer is advisory, and racy**: the agent's tool acts after it, on a path that may have changed in between (a link
   made after the check), and an agent may not ask at all. Only the sandbox confines the agent.
5. **Every other request of the agent** (`fs/read_text_file`, `fs/write_text_file`, `terminal/*`, anything else) is answered
   "method not found" and recorded. A line that is not a JSON-RPC message is counted and ignored; a line longer than 4 MiB ends the run.
   A request whose handling fails in Seshat is answered with an internal error (-32603) and the run goes on; if the harness itself
   exits during a build (an uncaught error, `process.exit`), the agent's process group is killed first, on either transport.
6. At the time limit or on abort, Seshat sends `session/cancel`, waits `acp.cancelGraceSec` (default 5, from 0 to 300 seconds; another value is refused with the settings) for the turn to end, then kills
   the process group as the CLI transport does: the build is `failed`. When the reported cost reaches the dollar budget (`budget.usd`,
   in USD), Seshat cancels the turn, waits `acp.cancelGraceSec` in the same way and kills the process group if the turn has not
   ended, and the gate judges what was written. The cost is recorded, not charged anywhere: `harness library
   build` has no ledger, and the job's caller (plan change EA3) charges it. **An agent that reports no cost** (no `usage_update`
   with a cost in USD) **has no dollar budget over ACP**: no default ACP command passes a budget flag, and only the time limit
   stops it.

When the turn ends, the process group is killed and the files are judged. A protocol that never reaches the prompt (the agent exits,
speaks something else, refuses `initialize` or `session/new`) is a build that `failed`: the agent did not start. A prompt answered
with an error, or an agent that exits during its turn, is judged by its files, like a CLI agent's non-zero exit code.

| `agent` | Default ACP command |
|---|---|
| `claude-code` | `claude-agent-acp` (adapter) |
| `codex` | `codex-acp` (adapter) |
| `opencode` | `opencode acp` |
| `pi` | `pi-acp` (adapter) |
| `gemini` | `gemini --experimental-acp` |
| `hermes` | `hermes acp` |
| `goose` | `goose acp` |

`agy` has no default ACP command; `gemini`, `hermes` and `goose` have no default CLI command: with those, `command` is required. The
ACP defaults are the plan's names; none has been run (`harness doctor --agents` sends each installed one `initialize`). `model`
reaches an ACP agent only through a `{model}` placeholder in a `command` of the person's: the defaults pass none. The protocol's method and field names are in one module,
`packages/library-builder/src/acp-protocol.ts`, written against the specification's version 1 as published on 2026-11-25. Seshat
implements the messages itself, without the protocol's TypeScript SDK that the plan named: no new dependency, and the few messages a
client needs fit in one module.

## Checking the agents

`harness doctor` has a section "Coding agents" when `config/library-builder.json` selects `coding-agent`, or with `--agents`
(plan change EA1). It costs nothing: no prompt is sent, no session is opened, no model is called. For the configured agent (and with
`--agents`, for every agent of the two default tables that is installed; the others are listed in one line) it says:

- whether the agent's program is installed (on `PATH`, or the path the command names), and what `--version` prints (the program for a
  default command; the tokens before the first flag for a command of the person's). A command of the person's whose program is not
  one of the default commands' (`claude`, `codex`, `claude-agent-acp`, ...) is asked neither `--version` nor `--help`, since its
  tokens may be an interpreter and a script that would run: the section says "not probed";
- for the CLI transport, whether the help of the non-interactive mode (`claude --help`, `codex exec --help`, the tokens before the first
  flag and `--help`) names every flag the command passes, placeholders given a value; a flag it does not name is a warning, since a
  release may have renamed it (some programs do not list every flag in their help);
- for ACP, whether the agent answers `initialize` within 10 seconds, and with what: the protocol version, `loadSession`, its MCP
  capabilities (`http`, `sse`), its name and version. Nothing is sent after `initialize`, and the process group is killed.

The checks run as a build would run the agent: behind its `sandbox` (with `--agents`, the other agents behind the configured agent's
`sandbox`, or none when the config names none), with its environment only (`PATH`, a `HOME` and `TMPDIR` of their
own, the variables of `agent.env`), in an empty directory. No value of the config is printed: every value a `${env:NAME}` of the
agent's section expanded to, wherever it stands (`command`, `sandbox`, `env`), and every value of `agent.env` is shown as `[hidden]`,
in the commands the section prints as in the agent's own output, which is cut to a line. A `${env:NAME}` that is not set is named (never guessed) and the checks run without
it. Everything the section finds is a warning at worst: a run does not need a coding agent, so `doctor`'s exit code does not change.

## The gate

All of it is Seshat's, in order; the first rule that fails ends the build, and each check is journaled.

| Rule | Checks |
|---|---|
| `diff` | The changes are read from the files in the agent's directory against the tree it started from, not from the clone's git directory (which the agent can rewrite). Only regular files are **added**, all under `<libRoot>/SeshatLib/<Domain>/` (or the ported package's directory), of a type the job allows (`.lean`; a port may add `lakefile.toml`, `lean-toolchain`, `lake-manifest.json`, `LICENSE`, `README.md`), no hidden segment, not executable, at most 40 files and 512 KiB each (a larger file is never read into memory), names of ASCII letters, digits, `_`, `.` and `-` only. A modified or deleted file, a link, a path outside the directory, or nothing at all is a rejection. |
| `content` | Valid UTF-8; the validator's own token screen ([validator.md](validator.md)): no `sorry`, `admit`, `axiom`, `native_decide`, `unsafe`; in a `fill` no `elab`, `macro`, `syntax`, `notation`, `#eval`, no `Lean` or `Meta` names, no strings or `«»` names; imports only from the spec's list and the agent's own module. A `port` that contains code which runs while Lean elaborates or Lake runs (`elab`, `macro`, `run_cmd`, `initialize`, `#eval`, `unsafe`, `implemented_by`, `extern`, a command the scanner cannot read, a `lakefile.lean`, a `lakefile.toml` with a dependency, executable, script or compiler argument, a `lake-manifest.json` with packages) is **rejected before any build runs** unless a person is named (`approvedBy`, `harness library build --approve NAME`); with one, the build runs, the name is in the provenance, the result is marked `needsApproval` and `adoptBuild` lands it only for a named person. `lean-toolchain` must be one toolchain name and `lake-manifest.json` must be JSON. The scanner reads declarations behind `open X in`, `set_option o v in` and `attribute [a] in`, and `+native` (`decide +native`), `bv_decide` and `ofReduceBool` are refused like `native_decide`. A command it cannot place (any command that is not a declaration and not `namespace`, `section`, `end`, `variable`, `universe`, `open`, `set_option`, `export`, `example`) is refused in a fill and needs approval in a port: the gate fails closed. |
| `spec` | Every expected item exists; every test lemma exists once, by name; at most 100 new theorems. A new declaration whose name ends in a name a test lemma's statement uses (`Dom.Nat` for `Nat`) is refused, because the statement is elaborated in the agent's file and the new name would change its meaning (the item and test lemma names are exempt). In a fill an `instance` must mention a type or definition declared in the same build; an instance on existing types only (`Inhabited Nat`) is refused. Constructors and fields of a new inductive type, structure or class are recorded as unreviewed names too. |
| `build` | A **fresh** checkout of the base commit plus these files (the gate makes its own, from the bytes it read once) builds with `lake build <modules>` after the plan's `prepare` commands (`lake exe cache get`). The agent's own build products are not in it. A command that exits non-zero is a rejection; one that did not run to its end says nothing about the files and makes the build `failed`. |
| `build_output` | The build printed no `declaration uses 'sorry'`. |
| `certify` | **Every new theorem** goes through the certifier ([certifier.md](certifier.md)), with the axioms `propext`, `Classical.choice`, `Quot.sound`. The reference of an ordinary theorem is the file with its proof replaced by `sorry`. The reference of a **test lemma** is the file with that theorem replaced by the spec's statement and `sorry`, so the certifier compares the agent's theorem with a statement the agent did not write, as terms: a test lemma that was weakened is rejected. A theorem whose statement cannot be separated from its proof (no top-level `:=`) is rejected. A certifier that gives no verdict makes the build `failed`, not rejected. |

The result is `accepted`, `rejected`, `failed` (the agent did not run to its end, timed out or was aborted, or a rule could not be decided)
or `skipped` (`none`). `harness library build` exits 0 for the first and last and 1 for the others. An abort is reported as
`failed` with the reason `the build was aborted` whatever step it interrupts (the `git` calls before the agent, the agent, a gate
that could not decide because its `git` or `lake` was killed), never as the failure of that step: a clone killed half-way says nothing.
A failed checkout of the base commit or removal of the clone's remote also stops the build before the agent starts.

The certifier is made for the gate's fresh checkout (`certifierFor(projectDir)`), because a new file imports its sibling modules, which
exist only there. In `harness library build` that is a `LakeCertifier` with the config's `certifier` settings, with the same sandbox rule.

## The job hole

The builder's third job (plan change EA3, `runHoleJob` in `packages/library-builder/src/hole.ts`) is one lemma that line M12's
sessions could not prove; M12 hands it over under `RunConfig.externalAgent`
([scheduler.md](scheduler.md#an-external-coding-agent-at-the-maximum-depth-plan-change-ea3)). It uses the builder's own pieces: the agent's settings and their sandbox rule, its environment
allowlist, both transports, and, when `repo` is given, the same clone of the project (`cloneProject`, no remote); without
`repo` the agent's directory holds the file alone. What differs is the work and the gate, which is the job's own and cheap.

The agent gets one file, `SeshatHole.lean`, written by its caller: the header, the frozen context, the lemmas the hole may use
(with the proof `sorry`), the informal step as a quoted comment, the first lines of the last errors, and the lemma with its proof
`sorry` between the lines `HARNESS:PROOF:BEGIN` and `HARNESS:PROOF:END`. The prompt says: prove this lemma, change nothing else.

| Gate step | Checks |
|---|---|
| diff | The changes are read from the files against the tree the agent started from (as above): exactly one, `SeshatHole.lean` modified. Another file, a link, nothing changed: refused. |
| body | Every byte of the file before the proof and after it is as it was: a changed header, note, given lemma or declaration is refused. The proof holds no marker. |
| token screen | The validator's `structuralCheck` on the proof, under the default policy: no `sorry`, `admit`, `native_decide`, `#eval` and the rest of its list. |
| judge | The caller submits the proof through `validate`, as a hole session's proof would be ([scheduler.md](scheduler.md#an-external-coding-agent-at-the-maximum-depth-plan-change-ea3)). |

The first three run without Lean; a proof they refuse never reaches the judge. Over the CLI the job is one run of the agent.
Over ACP a refused proof (by the gate, or by `validate` with Lean's first error) is sent back as the next `session/prompt` of the
same session, up to `rounds` prompts in all (default 2); the job ends at the first proof `validate` accepts. The time limit
(`timeoutSec`, default 900) covers every round; at it the agent is cancelled and killed as for a build, and the file it left is
still judged. The exit code and the stop reason are never verdicts.

**Cost.** `budgetUsd` is passed to the agent as `{budget_usd}`, and over ACP a reported cost at it cancels the turn. The cost the
agent reports is the job's: the last cumulative `usage_update` cost in USD over ACP, and on the CLI the `total_cost_usd` of Claude
Code's `result` event (`--output-format stream-json`). `reportsCost` says which agents are counted on to report one before they run:
Claude Code's default CLI command only, since ACP's cost is optional and a command of the person's prints what it prints. An agent
that reports no cost is **unmetered**: its caller must allow that explicitly, and counts and reports such jobs.

The agent's last message (its text in the last ACP turn; on the CLI the result's text or the end of its output) is kept, secrets
hidden, as untrusted data for the caller to screen.

## What is journaled

`recordBuild` writes one `library_build` node ([memory.md](memory.md#nodes)) with: the agent, the model, the budget and time limit, the argv, the
keys of the agent's environment (never a value: in the argv and the agent's output, every value of `agent.env` and every value a
`${env:NAME}` of the config expanded to is `[hidden]`), the base commit, the prompt and the diff (as blobs, by hash), the end of the agent's output, the spec, every
gate check with its detail, the files with their hashes, the theorems, the definitions and the verdict. Over ACP it also holds `transport: "acp"`
and `acp`: what `initialize` answered, the session id, the stop reason, the MCP servers' names, every permission answer with its reason, the
requests refused, the usage reported and why the turn was cancelled. A build over the CLI has neither field. An accepted build also records each
new definition as a `lean_definition` node, `unreviewed` ([below](#review-status-of-definitions)). Gaps are `library_gap` nodes. A build
never creates a claim and never changes a claim's status: the only things that change a status are `validate` and the certifier
([trust.md](trust.md)). `harness library build` writes the record to a journal directory of its own (`--out`, default `runs/library-ID`). That journal has no run in it, so it is
not something `--memory-from` can start on. The definitions of an accepted build also go to the **registry** (`--registry DIR`, default `library/registry`), a journal of
its own that `harness library review|deprecate` change and `harness run` reads at its start (see "Review status of definitions").

## Gaps and the triggers

`GapTracker` is deterministic and uses no model. It raises a gap (once) when:

- the same `unknown identifier` or `unknown constant` appears in the failures of three distinct attempts (the threshold is an option);
- a prover asks for a lemma explicitly (`observeRequest`);
- a subgoal that looks standard, which the battery did not close, is open in two distinct problems (`observeSubgoal`; the caller decides what is standard);
- the resolver finds no tag for a package at the pinned toolchain (`observePackage`, a `port`).

`recordGap` journals it. With `none` that is all. A gap becomes a build only when a person or a spec writer supplies a spec for it
(`processGaps` asks `specFor(gap)`), and only **between runs**: `processGaps` and `adoptBuild` refuse while a run is going, since a run is pinned
to one environment hash from start to end ([lean-env.md](lean-env.md)).

A run feeds the **unknown-identifier** trigger itself (plan change IS7, [scheduler.md](scheduler.md#impasses)): `MissingLibraryWatch` counts the same
name in three distinct prover sessions when a complete `lean.search` proved the environment has none (a run without the search, or one whose search
could not answer, does not stop), reports a `missing_library` impasse whose `stop_problem` stops the problem's spending, and records the gap, which is
the builder's job between runs. The other three triggers (`observeRequest`, `observeSubgoal`,
`observePackage`) are still fed by the caller ([Not done](#not-done)).

## From a passing build to a new environment version

`adoptBuild` writes the accepted files into a checkout, adding files only (a file that exists with other content is an error). It re-runs `pathProblem` on each path and refuses a target or a directory above it that is a symbolic link. The hash of a local
package such as `lean/SeshatLib` is the hash of its files ([lean-env.md](lean-env.md#the-environment-hash)), so the next `harness lean-env resolve` of an environment that lists
it gives another hash, and a run started afterwards runs in that environment. A run that is going keeps its own. Results of earlier runs are
tied to the earlier hash and stay replayable (`--memory-from` carries verified facts only under the same hash). `--adopt` refuses while a run is going: a run's
journal keeps a `journal.jsonl.lock` with the process id while it is open, and a live pid in one under `--runs DIR` (default `runs`) stops the adoption (a run elsewhere is not seen). What is
adopted is what the environment hash covers: the diff refuses paths through `build`, `node_modules`, `.lake`, `.git` and a `lake-manifest.json` (the directories and the file `hashDirectory` skips), and the files
land all or none (each is written under a temporary name and renamed; an error takes back what was put in place).

## Review status of definitions

The path from a build to a run: `harness library build` adds the definitions of an accepted build to the registry (`library/registry`), unreviewed, and refuses the build
(nothing is adopted) when a name is already in it. `harness run` copies the registry into the run's journal at its start (`--library-registry DIR`; by default `library/registry` when it exists; a
resume keeps what the run began with), with each definition's status, so that run's `ensureClaim` refuses a statement over an unreviewed or deprecated one.
`harness library definitions` lists it, `harness library review NAME --as PERSON [--note TEXT]` signs one as faithful, `harness library deprecate NAME --reason TEXT [--as PERSON]` drops one.
Limits: a name that is not in the registry is not guarded (a module adopted without a build here, or a registry that is not passed to the run), and an instance of an unreviewed class is not a name.

New definitions are `unreviewed` (plan change LC5). A proof may use one, because the kernel checks the proof. A **claim statement** may not:
`ensureClaim` refuses a formal statement or header that mentions an unreviewed or deprecated definition, so no line can state a conjecture about a
definition nobody checked ([memory.md](memory.md#definitions-and-their-review-status)). M3 settles a candidate lemma whose statement does as `unproved`.

- **Reviewed** needs the test lemmas proved (the gate did that) and a signature: a person (`reviewDefinition(name, {by: {kind: "human", name}})`, journaled as
  `human:NAME`) or a faithfulness check by two or more distinct checkers (`{kind: "faithfulness", checkers, verdict}`, journaled as `orchestrator`; PC9 of
  [plan-change-thinking-modes.md](../plans/plan-change-thinking-modes.md) is its other half and is not built, so nothing calls this yet). The root store does it; a view given to a line cannot.
- **Deprecated** is for a definition found wrong: `deprecateDefinition(name, {reason, envHash})`, recorded with the environment version that drops
  it. Nothing is edited in place: its text stays in the old version, results that used it replay there, and its replacement is a new definition.
- A name matches by its last component (three characters or more), outside comments and strings, so a Mathlib declaration with the same last component also blocks a statement. This fails closed, and the cost
  is a refused statement, not a wrong one. Constructors and fields are registered as names, so a statement that uses `Pt.xCoord` is refused as well. Limits: an instance of an
  unreviewed class is not a name a statement writes, so a statement that relies on one (`a + b` on an unreviewed structure) is not caught by the name check, and names shorter than three characters are not matched.

## Config

`config/library-builder.json` selects the builder (`none` as shipped). For `coding-agent` it holds `agent` (`agent`, `transport`, `command`, `model`, `env`,
`sandbox`, `unsandboxed`, and for `acp` the optional `acp`: `mcpServers`, `deny`, `cancelGraceSec`), `repo`, `build` (`cwd`, `libRoot`, `prepare`, `timeoutSec`, `env`), `certifier` (the `LakeCertifier` settings except `projectDir`),
`budget` and `timeoutSec`. Only the selected section is read and its `${env:NAME}` variables expanded. The model is the config's string, never
chosen by the harness.

```sh
pnpm harness library build SPEC.json [--config FILE] [--out DIR] [--adopt CHECKOUT [--approve NAME]]
pnpm harness library gaps RUN_DIR
```

Cost: published runs of this kind cost about 29 USD per PutnamBench problem and 0.46 USD per accepted folklore lemma (plan change LC4, at API rates).
Whole-domain libraries are out of budget; targeted fills and ports are not.

## Not run

- No real coding agent: the default commands are not checked against installed programs (two were checked against published documentation on 2026-11-25, and corrected), and the stream-json output is not read at all (only the files count).
- The job `hole` ran against a fake agent script only (`test/fixtures/fake-hole-agent.mjs`), on both transports; whether a real agent keeps to the one file and the proof's lines, and whether Claude Code's `result` event carries `total_cost_usd` as read here, is not known.
- No real ACP agent or adapter: the transport ran against a fake agent script only (`test/fixtures/fake-acp-agent.mjs`). The message and field
  names of `acp-protocol.ts` follow the published specification and must be checked against a real agent; so must the default ACP commands,
  whether an agent asks permission before its edits at all, and whether the default MCP server starts behind the person's sandbox (`uvx`
  fetches the pinned release unless it is cached, and a sandbox without network refuses that).
- `harness doctor`'s coding agents' section ran against a fake ACP agent and simulated programs only: no installed agent's `--version`,
  help or `initialize` has been seen, so whether `--version` and `--help` behave as assumed (an adapter may take neither) is not known.
- No real `lake`, Lean or certifier: the gate's `build` is a fake `lake`, and the fake certifier compares statements by text where the real one compares terms.
  The real gate needs the project to be a git repository with a lakefile that requires the environment's packages and the library at `lean/SeshatLib`: that
  project is not made by `lean-env` yet (the environment's directory is generated and ignored by git), and `lean/SeshatLib` is not yet a package of any environment file.
- The fresh build starts from `lake exe cache get`; whether it serves the new modules is not known.
- The gate's `lake build` and certifier run behind the sandbox command of the agent's settings, or unsandboxed when the person says so (`unsandboxed: true`); no sandbox is shipped, so nothing here has been run behind one.
- The sandbox commands are the person's; none is shipped. Network isolation of the agent and of `lake build` exists only as far as that command provides it.

## Not done

- The job `compute` (plan change EA4) is not built: no job, no command.
- A run feeds the unknown-identifier trigger (IS7, above); `observeRequest`, `observeSubgoal` and `observePackage` are not called from a run's hooks. Nothing turns a gap into a spec: a person writes the spec file.
- Nothing calls the faithfulness review. A person reviews, through the root store; there is no `harness` command for it yet.
- A `port` is certified theorem by theorem up to 100 theorems and refused above; a large package needs another gate (a sampled one, or Lean's own checker over the whole module).
- Bench problems whose statements mention a definition's last component would be refused as claims when that definition is unreviewed.
