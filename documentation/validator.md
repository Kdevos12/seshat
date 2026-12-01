# Problem sketches and the proof validator

![The two levels of checking: the fast check makes a candidate, the kernel replay in a fresh, sandboxed process makes a proof](images/certification.svg)

## Sketches

A problem is a theorem in a Lean file. `prepareSketch(source, target)` cuts the file around the
target (given by its full name, or by its written name when that is unambiguous) into:

| Part | Content |
|---|---|
| `prefix` | Everything before the target's docstring. Fixed. |
| auxiliary region | Lemmas and definitions the prover adds before the target. Editable. |
| `header` | Docstring, attributes and `theorem name binders : type := by`. Fixed. |
| proof region | The tactic proof. Editable. |
| `suffix` | Everything after the proof. Fixed. |

The sketch also records the target's full name (namespaces included), its statement as written,
and the original proof. A term-mode proof becomes a tactic block: `:= sorry` becomes
`:= by sorry`, and `:= t` becomes `:= by exact t`.

The prover sees the file with its two regions between marker lines:

```lean
-- HARNESS:AUX:BEGIN (auxiliary lemmas go between this line and HARNESS:AUX:END)
theorem aux_two : 2 = 2 := rfl
-- HARNESS:AUX:END
@[category research solved, AMS 11]
theorem erdos_125.variants.positive_lower_density :
    answer(False) ↔ 0 < (A + B).lowerDensity := by
  -- HARNESS:PROOF:BEGIN
  sorry
  -- HARNESS:PROOF:END
```

`extractSubmission` reads the two regions back. Edits outside them are discarded and reported
(`editsOutsideRegions`), so the statement and its context cannot change. Missing, duplicated or
reordered markers are refused with a message asking to restore them.

The file that is checked has exactly the prover's lines, so Lean's line numbers are the prover's.

## Finding the proof

The proof starts at the first `:=` at bracket depth 0 that does not belong to a `let`, `letI`,
`have` or `haveI` of the statement. With `:= by`, the tactic block must run to the end of the
declaration: Lean ends a block at the first line indented less than its first tactic, so a block
that stops earlier belongs to the statement. This handles statements such as:

```lean
theorem c (p : ℝ) (h : p < 1) :
    letI hp : p ≤ 1 := by
      exact le_of_lt h
    p + 0 ≤ 1 := by
  sorry
```

The scanner (`packages/core/src/lean-source.ts`) does not parse Lean. It cuts a file into commands
at lines that start at column 0 outside comments, strings and brackets. An attribute or an
`open ... in` on its own lines belongs to the declaration below it. A line at column 0 still
belongs to the previous command when that command cannot stop where it did (after `:`, `,`, an
arrow, a connective or a relation), or when it starts with `|`.

It is tested on every research-solved theorem of formal-conjectures, at the `bench-v1-lean4.27.0`
snapshot (840 theorems) and at the current main branch (2409): every one is cut and reassembles
into its original file.

## Plain-header form

`toPlainHeader` rewrites a file, line for line, so that its first non-blank lines are its imports:
comments and `module` before the last import become blank lines, `public import` and
`meta import` become `import`, and `@[expose] public section` becomes `section`. Lean REPL servers
take the leading imports as the header, and with this form they report the same line numbers as
the file on disk ([lean.md](lean.md#kimina-lean-server)). Problem files are always used in this
form.

## The fast check

`ProofValidator.validate(sketch, submitted, reference)`:

1. Extracts the two regions and rebuilds the file from the fixed parts.
2. Runs the structural checks below. A refused submission never reaches Lean, so nothing in it
   runs.
3. Sends the file to the `LeanChecker` with these commands appended:

   ```lean
   #print axioms Full.Name
   set_option pp.all true in
   set_option pp.maxSteps 100000000 in
   #check @Full.Name
   ```

   `pp.maxSteps` is raised so that a large statement is never printed with `⋯` for a subterm.
4. Accepts the proof when Lean reports no error in the file, the axioms are a subset of
   `propext`, `Classical.choice` and `Quot.sound`, and the printed type equals the reference.

The reference comes from `ProofValidator.reference(sketch, originalSource)`, which runs the
original file with the same commands, once per problem. It throws a `CheckFailedError`, which
carries Lean's status (`server_error`, `timeout`), when Lean gave no answer, and an error when the
file has errors.

`reference`, `validate` and `certify` take an optional `signal`. Aborting it stops the call to
Lean, for instance when a budget runs out.

Messages are split by line: those in the file go back to the prover; the axioms message is the
info on the line of `#print axioms`; the type is the only other info message after it.

A pass makes a candidate. `ProofValidator.certify` hands a candidate to the `LeanCertifier`, when
one is configured ([trust.md](trust.md#two-levels-of-checking)), with the original file, the file
that passed, the target and the policy's allowed axioms. It returns undefined without a certifier,
refuses a candidate that is not valid, and passes on the `timeoutSec` and `signal` it is given.
The orchestrator's `Workbench.certify` calls it for the problem's candidate and for the proofs and
refutations the lines submit, and records the answer ([m0-loop.md](m0-loop.md#certification)).

## Holes

A prover's sketch has holes while it works. The policy's `holes` option lets `sorry` and `admit`
through the structural checks, so that the file reaches Lean and the goal of each hole comes back.
`SKETCH_POLICY` is the default policy with holes allowed; the M0 loop checks every submission under
it ([m0-loop.md](m0-loop.md#a-session)).

A file with holes is never valid: its report has `holes: true` and the reason
`the file still has holes (sorry or admit)`, and Lean's `sorry`s add `lean: N sorry(s) left`. For a
file without holes, both policies run the same checks and give the same verdict. `hasHoles` tells
whether a submission's regions hold `sorry` or `admit`.

**Scratch commands (owner, 2026-11-24).** `SCRATCH_POLICY` is `SKETCH_POLICY` with `scratch` on: the aux region
may also hold `#check <term>` and `example ... := ...`, which add no constant, so that a session can look at a
term or try a tactic on a side goal in its working file. Every other rule holds inside them (the forbidden
tokens, `#eval` among them). A file that holds one, under any policy, is a sketch: `holes: true`, the reason
`the file holds scratch commands (#check, example): remove them for the work to count`, never valid, so it
makes no candidate and is never certified, and M12's `readWork` does not count it as done. `hasScratch` finds
one as the holes are found, as a token of either region outside comments: behind an `open X in` or `set_option
a b in` prefix, or indented where no command of the aux region starts, it is found too, and a name such as
`aux_example` is none (`#check_failure` counts, and the structural checks refuse it under every policy).
Only the checks of a hole session use `SCRATCH_POLICY`: `runHoleSession` passes `scratch: true` to `Workbench.check` for each of the session's
checks (`lean_check`, `lean_edit`), and the policy of the claim's workbench stays `SKETCH_POLICY`.
Every other check keeps its policy: `validate` of any claim (a sub-claim, a negation, a link lemma, on any line),
M12's `checkSketch` and `closeSorries` on a claim's small file, a prover's checks on the problem's file, and the
certifier.
Why: on run 7, 25 of the 283 checks of hole sessions were refused before Lean ran, most for a `#check` or an
`example` in aux (VL1).

## Structural checks

Both regions are scanned with comments blanked, where Lean is sure to read one (the strict reading,
below). Refused anywhere in the regions:

- string literals and `«»` names, because a light scanner cannot follow interpolated strings
  exactly, and a scanner that disagrees with Lean about where a comment starts would let tokens
  hide from the checks; a block comment that the text does not close;
- ways to skip or weaken a proof: `sorry` and `admit` (unless the policy allows holes), `axiom`,
  `native_decide`, `ofReduceBool`, `ofReduceNat`, `trustCompiler`, `implemented_by`, `extern`,
  `unsafe`, `debug`, `skipKernelTC`, the decision procedures whose proof trusts compiled code through
  `Lean.ofReduceBool` (`bv_decide`, `bv_check`, and `native`, which is how `decide +native` and
  `decide (config := { native := true })` spell `native_decide`; `decide +kernel` passes, since the kernel checks
  it, plan change VL9), and `partial` (a `partial def` becomes an opaque constant over an
  `_unsafe_rec` that the certifier refuses; the first real runs paid for four such proofs before
  the certifier turned them down);
- commands and attributes that run code or change the syntax: `#eval`, `#exit`, `#print`,
  `run_cmd`, `run_elab`, `run_meta`, `run_tac`, `by_elab`, `eval%`, `elab`, `elab_rules`, `macro`,
  `macro_rules`, `syntax`, `declare_syntax_cat`, `notation`, `infix`, `infixl`, `infixr`, `prefix`,
  `postfix`, `initialize`, `builtin_initialize`, `import`, `tactic`, `command_elab`, `term_elab`,
  `delab`, `app_unexpander`, `simproc`, `dsimproc`, `simproc_decl`, `register_option`,
  `register_simp_attr`;
- the meta level, which a proof of a mathematical statement never needs: `Lean` (also as
  `_root_.Lean`), `Meta`, `Elab`, `MetaM`, `TacticM`, `CoreM`, `TermElabM`, `CommandElabM`, `IO`,
  `unsafeIO`, `unsafeBaseIO`, `unsafeEIO`, `Environment`, `setEnv`, `modifyEnv`, `addDecl`,
  `addDeclCore`, `addDeclWithoutChecking`, `addAndCompile`.

A comment is blanked only where Lean is sure to read one, and a text is read in one of two ways. The
strict reading is for text that a model wrote: `scanRegion` (so `structuralCheck`, `hasHoles` and the
scans of the auxiliary region's commands, which `lean.goals` and `lean.lsp` also go through) and the statements of M11 (`maskCommentsAndStrings` with
`{ strict: true }`, [models.md](models.md#statements)). The default reading is for files of a repository:
the benchmark reader, the sketch, the graph and memory signatures. It has the first rule below only,
since the others would change what is read from every file (a `/-!` header is not a comment to the
strict reading) and the commands of one file of the corpus. The strict reading follows Lean's lexer
on these points and trusts nothing else:

- Line and block comments. Lean skips white space and comments after each token, and a token can take
  the first character of what looks like an opener: `<-` in `<--`, `\/` in `\/-`, `//` in `//-`, and
  more of them in what is imported. In `exact foo <-- #eval 1` Lean reads `<-`, then `-`, then the
  command `#eval`. So `--` and `/-` open a comment at the start of the text, after a space or a line
  break (a tab is an error in Lean), and after another comment. Glued to any other character they are
  code: what follows is screened as code, and the refusals of strings and `«»` names see it too. Block
  comments nest as Lean's `finishCommentBlock` nests them.
- The character after `/-`. Lean's `whitespace` takes it as part of the opener unless it is `-` or `!`,
  so `/-/` opens a comment and `/-/-/` is a whole one. A scanner that nests would not close it and would
  hide `#eval` in `/-/-/ -/ #eval 1 -- -/`. A `/-` opens a comment only when a space, a line break or
  the end of the text follows it.
- Doc comments. `/--` and `/-!` are tokens and not white space: `docComment` reads the white space after
  the token first, line comments included, and then a raw body that ends at the `-/` that closes it. In
  `/-- -- /-` followed by a line that holds `-/`, the comment ends at that `-/`, and a scanner that
  nests would take the `/-` of the line comment for an opener. They open no comment at all here.
- Character literals. A `'` that starts a token starts a character literal, which takes the next two
  characters whatever they are (`tokenFnAux`, `charLitFnAux`): in `' -- #eval 1` the literal is `' -`,
  and the second `-` is no comment. A `'` that ends a name that the lexer starts at a token start
  (`x'`, `h1'`, `Nat.succ'`, `(h'`) is part of it. After anything else (`[h'`, `⟨x'`, `1'`, `s ⁻¹'`, a
  symbol token that ends like a name: `⟫_'`) it may start a literal. Since the literal takes a space,
  a bracket or a letter from the text after it, the places where that text seems to start a token (below)
  may be inside it: in `' xsorry` Lean reads `' x` and then `sorry`. So after such a quote a keyword is
  a token wherever it stands.
- Strings and `«»` names are refused in the regions. M11's mask blanks a string while the reading is
  trusted.
- A `/-` that is left in the text and that Lean would read as a comment that the text does not close
  (the character after the opener and the white space of a doc comment read as Lean reads them) is
  refused with the unclosed comments: such a comment would reach into the next region and the checks.
  The alignment is the screen's own, so in a narrow class (a character literal or a glued token that
  shifts Lean's reading of the opener, as in `' /-/-/`) Lean's unterminated comment is not seen. It
  fails closed afterwards: the comment swallows the checks that follow, the axioms line is missing and
  the file is not valid.

The first opener or quote that is not sure ends the trust in the reading of the rest. Lean may read an
opener as a comment (`x--note` is one), and then it reads the text after it differently from a scanner
that took it for code: a line comment that the scanner opens later may end after the comment Lean
reads, and hide code. In `x/- a --/run_cmd` Lean reads `x`, a block comment that ends in the `-/` of
`--/`, and the token `run_cmd`; a scanner that left the `/-` glued to `x` as code and went on to blank
the `--` as a line comment would miss `run_cmd`. So from the first opener or quote that is not sure,
nothing is blanked. The price is that a comment glued to a symbol or a name, a doc comment, and every
comment after a quote that may start a literal (`simp [h']`, `⟨x', h⟩`, `s ⁻¹' t`) are code to the
screen: they are refused when they hold a keyword, a `"` or a `/-` that nothing closes (`x--sorry`,
`|-- run_cmd 1`, though Lean reads `|-` as two tokens; `/-- the macro -/`; `-- r = +/- j` after a
`[h']`), and so is every comment after them. A space before the
`--`, a space before a name that ends in a quote (`simp [ h' ]`), or no keyword in the comment avoids
the refusal. Over 169,333 theorem and lemma declarations of Mathlib the strict reading refuses 18
more than the reading of the previous version, and none over the 6,470 of formal-conjectures.

The screen was checked against a recorded run of a real Lean 4.27.0 (core only, no Mathlib): 560,000
random regions, each with the payload `#eval 7777` somewhere in it, of which 59,624 ran the payload. The
strict reading refuses all of them; the reading before it let 148 through. The tests do not run a
Lean. They replay 666 regions that earlier versions accepted and 3,000 others from the run
(`packages/core/test/fixtures/lean-oracle-regions.json`), and `structuralCheck` must refuse every one.
Constructs that the random regions did not reach, and the tokens that Mathlib adds, are read from the
sources of Lean 4.27 and of Mathlib, not from a run.

Tokens match as Lean's lexer reads text, because that decides whether a word is a token of its own or
part of a longer name. After a syntax error Lean tries a command again from the position of the error.
When the failed command made no progress it first skips one token, read with an empty token table
(so only a name, a number, a string or a character literal is one), and on a lexer error one character
(`parseCommand`, `consumeInput`: `pos + ' '`). So a command word that the lexer reads as a token runs,
wherever it stands and whatever precedes it, and one inside a longer name does not.

- A token that starts like a name (`sorry`, `run_cmd`, `IO`) matches unless it continues a name that the
  lexer starts at a token start (below). `xsorry`, `x1sorry`, `x!sorry`, `Nat.sorry_lemma`, `h.elab` and
  `sorry_free` are names after a space, `(` or `,`, and do not match.
  What stands before a name does not make the token part of it: `!sorry`, `?run_cmd`, `'a'macro`,
  `λelab` (λ, Π and Σ are no letters of names), `жsorry`, `(e).sorry` and `a..sorry` hold the token, and
  so do `1sorry`, `1e5sorry`, `1_000sorry` and `0xbeefsorry`: a number is a lexeme of its own, and
  whatever begins with a digit is refused, whichever way Lean reads it.
- A run of letters is taken for a name only where the lexer starts a token for sure: at the start of the
  text, after a space or a line break (a tab is an error in Lean), and after `(`, `,` and `)`. After any
  other character it may be the tail of a symbol token. A token that starts with a character no name has
  is the longest token of Lean's table at that point, whatever letters follow (`tokenFnAux`,
  `identFnAux`), and the next token starts right after it: `#check`, `#synth` and `#reduce` are such
  tokens in core Lean, and `[MOD`, `[ZMOD` and `⟫_` in Mathlib. So `#checkrun_cmd 1`,
  `a ≡ b [MODrun_cmd 1]` and `⟪x, y⟫_run_cmd 1` hold the command `run_cmd`, and `⟪x, y⟫_ℝelab` is
  refused for `elab` although `ℝelab` may be a name. The table depends on what is imported, so the
  screen lists no such token: it trusts no symbol to end one. The price is that a name glued to a symbol
  is refused when it holds a whole keyword (`simp [hprefix]`, `⟨hinfix, h⟩`, `¬xIO`, `h;n_elab`); a space
  after the symbol (`simp [ hprefix ]`) or another name avoids the refusal. Every symbol is treated alike,
  `;` too: `n_elab` and `_elab` are names after a space, `(`, `,` or `)`, and `;_elab)` is not trusted to
  be one. Nor is a run of letters a name after a `'` that may start a character literal (`' xsorry`,
  above): from that quote on, a keyword matches wherever it stands.
- A token that starts with a character no name has (`#eval`, `#exit`, `#print`) matches wherever it
  stands, since Lean reads `x#eval` as `x` and the command `#eval`; and the longest token wins in the
  lexer, so what follows does not matter (`#eval!` is a command too). A token that ends with such a
  character (`eval%`) needs no boundary after it.

A name is read with Lean's own tables (`isIdFirst` and `isIdRest` of `Init/Meta/Defs.lean`): it begins
with an ASCII letter, `_`, or a Greek, Coptic or letter-like character (not λ, Π and Σ), and goes on with
these, ASCII digits, `'`, `!`, `?` and subscripts; parts are divided by a dot that a name follows. The
tables hold what every version of Lean takes for a name. The accented Latin letters that Lean 4.27 also
takes are left out on purpose: where a version and the table disagree, a keyword after such a letter is
refused, and is not trusted as part of a name. The same goes for a name of more than 256 characters or
16 parts. The token check is a regular expression with bounded look-behind, and the reading of
comments and quotes looks back over a name at most 1 024 characters: `scanRegion`, `forbiddenTokensIn` and
`hasHoles` together take under 700 ms for a million characters of the shapes that were tried (a
quote after every name, `/-` over and over, a keyword after every quote), and about 180 ms for a million
characters of proof. These readings follow the sources of Lean 4.27 (`Parser/Basic.lean`,
`Parser/Module.lean`, `Init/Notation.lean`, `Parser/Do.lean`) and the recorded run above; no test runs a
real Lean.

In the auxiliary region, each command must be a `theorem`, `lemma`, `def` or `abbrev` (optionally
after `open ... in` or `set_option ... in`), named `aux_...` so that it cannot shadow a name of the
statement, with no attribute other than `simp`, `reducible`, `irreducible` and `local simp`.

The proof region must not be empty.

These checks keep the usual shortcuts and code execution out of the REPL. They are not what makes
a proof trusted; the Lean checks and certification are.

## Reports

`ValidationReport` carries `verdict` (`valid` or `invalid`), `method` (`repl`), `reasons`, the
target's `axioms`, the Lean `messages` and `sorries` located in the prover's file, the `checked`
file, the `submissionHash` (sha256 of the submitted file), `editsOutsideRegions`, `holes`, and
`leanStatus`, the checker's status, absent when the file was refused before Lean.

## The strict screen for model text (`leanTextProblems`)

`leanTextProblems(text)` in `@seshat/core` is the one strict screen for text a model wrote that reaches a Lean file: comments and
strings masked in the strict form, `forbiddenTokensIn`, no `#`, and no `--` or `/-` in the raw text. `@seshat/classical`,
`@seshat/induction` (`screenLeanText`), `@seshat/models` (statements), the curriculum (`readVariants`), the sketch holes of the
scheduler and the library's candidates all use it; none keeps a copy.
