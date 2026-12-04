import type { EventDataMap, HarnessEvent, Journal, LeanChecker } from "@seshat/core";
import { cheapTactics, testLemmas, type TestLemmas } from "@seshat/induction";
import {
  DEFAULT_INTAKE_USD,
  HYGIENE_KIND,
  type HygieneData,
  LITERATURE_KIND,
  type IntakeOptions,
  plausibleTest,
  recordHygiene,
  recordIntake,
  runIntake,
  type IntakeResult,
  shown,
  vacuityTest,
} from "@seshat/lit";
import { reportImpasse } from "./budget-gate.ts";
import { type FidelityReview, reviewFidelity } from "./fidelity.ts";

/**
 * The intake step of a run (Task 36, documentation/literature.md): before any paid session of a problem, the literature (`lit.search`, a
 * judge call under a cap), and the hygiene of the statement (vacuity, `plausible`, the first cases). Everything is an option, off by
 * default: `harness run` and `harness solve` do what they did unless a run's `intake` or `harness solve --lit` asks.
 */
export interface IntakeConfig {
  /** Search the literature and judge the hits. Needs the third parties' consent (below) and a host that offers `lit.search`. */
  literature?: boolean;
  /** Test the statement itself: the vacuity test, `plausible`, and the test lemmas, each an evidence node. */
  hygiene?: boolean;
  /**
   * Whether the formal statement says what its source text says (plan change IS9): a back-translation judged against the source, and the small-instance
   * probe (`plausible`, the test lemmas) read as a fidelity signal. Absent or false: off, and the step is what it was. A mismatch is a `fidelity`
   * impasse, `ask` under consortium and a warning otherwise; it never stops a signed statement on its own.
   */
  fidelity?: boolean;
  /** The most the judge call may cost per problem, in dollars. Default $0.05. */
  capUsd?: number;
  /**
   * The share of the problem's budget the judge call may cost, when `capUsd` is not given: the cap is the smaller of the default and this
   * share of `budget.problemUsd` (`harness solve` gives 0.05, so that the intake is proportionate to a small allowance, documentation/literature.md).
   * Absent: the default alone. `capUsd`, given on purpose, wins.
   */
  capShare?: number;
  /**
   * Whether the statement may go to third parties, and how that was decided: `bench` (a bench problem is public: on), `asked` (a person
   * answered the question `harness solve` asks once), `flag` (`--lit`, in a call that cannot ask). Absent: no (the step is skipped with `not agreed`). Journaled as `intake.consented`.
   * `asked` and `flag` need the run's `user`, who is the person who answered. Absent from an `intake`
   * config, the answer is no (journaled with `via: "default"`: nobody was asked, as with `--yes` or a program that drives `harness solve`), and it
   * also governs `lean.search` and `lit.search`: the registry keeps them to their local forms without a yes. A run with no `intake` at all says nothing and keeps them on.
   */
  consent?: { allowed: boolean; via: "asked" | "flag" | "bench" };
}

/**
 * The chance the judge call pays (a hit that settles the problem), which the budget gate weighs the call's price by. The gate needs a number
 * of the line's own, or it asks a model to decide, which would cost more than the call: 0.2 is a guess from the studies that most "solved"
 * open problems are already in the literature, untested on this harness.
 */
export const INTAKE_P_SUCCESS = 0.2;

/** The faults of an intake configuration. */
export function checkIntake(intake: IntakeConfig | undefined, o: { user?: string | undefined } = {}): string[] {
  if (intake === undefined) return [];
  const faults: string[] = [];
  if (intake.capUsd !== undefined && !(Number.isFinite(intake.capUsd) && intake.capUsd > 0 && intake.capUsd <= 1)) faults.push(`intake.capUsd must be above 0 and at most 1 dollar, got ${String(intake.capUsd)}`);
  if (intake.consent !== undefined && (intake.consent.via === "asked" || intake.consent.via === "flag") && o.user === undefined) faults.push(`intake.consent ${intake.consent.via} is a person's answer: the run needs its user`);
  return faults;
}

/** The most the judge call may cost: `capUsd` as given, else the smaller of the default and `capShare` of the problem's budget. */
export function intakeCapUsd(config: IntakeConfig, allowanceUsd?: number): number {
  if (config.capUsd !== undefined) return config.capUsd;
  if (config.capShare !== undefined && allowanceUsd !== undefined) return Math.min(DEFAULT_INTAKE_USD, Math.round(config.capShare * allowanceUsd * 1e6) / 1e6);
  return DEFAULT_INTAKE_USD;
}

export interface IntakeStep {
  /** What ended the turn, in a run with a person; absent when nothing stops. */
  breakpoint?: { reason: "literature" | "vacuous" | "impasse"; detail: string; kind?: string };
  /** The step's literature result, for the log. */
  literature?: IntakeResult;
  hygiene: HygieneData[];
  /**
   * What the fidelity review found (IS9): the back-translation and the judge's verdict when they answered, and the evidence lines of every signal
   * that flagged the statement. Present only when the review ran or the probe flagged something.
   */
  fidelity?: { evidence: string[]; review?: FidelityReview };
}

export interface IntakeStepOptions {
  config: IntakeConfig | undefined;
  /** True: nothing goes outside, whatever else is asked (`RunConfig.private`). */
  private: boolean;
  /** The run already journaled the answer for this problem (`recordConsent`): the step does not. */
  consentRecorded?: boolean;
  /** `RunConfig.leanSearch`: the answer on third parties also governs `lean.search`, so it is journaled even when the literature is not asked. */
  leanSearch?: boolean;
  journal: Journal;
  memory: IntakeOptions["memory"];
  registry: IntakeOptions["registry"];
  llm: IntakeOptions["llm"];
  price?: IntakeOptions["price"];
  ask?: IntakeOptions["ask"];
  checker?: LeanChecker;
  /** The problem's budget in dollars, for `config.capShare`. */
  allowanceUsd?: number;
  /** The test lemmas the caller already ran for this statement (`harness solve` runs them to show them before the signature): not run again. */
  testLemmas?: TestLemmas;
  problemId: string;
  claimId: string;
  statement: string;
  prose?: string;
  /** The declaration's name and the docstring above it. */
  name?: string;
  doc?: string;
  header: string;
  user?: string;
  /** The events of the run before this process: a step or a consent already written is not written again. */
  events?: readonly HarnessEvent[];
  signal?: AbortSignal;
  log?: (line: string) => void;
}

/**
 * Journals who allowed the problem to go outside, and how (`intake.consented`), once per problem: when the literature or `lean.search` is asked,
 * or `--private` is on. A run calls it for every problem it takes up, whether or not the intake step runs, so the answer the policy applies is
 * always in the journal; a resumed run finds it in `events` and writes nothing.
 */
export function recordConsent(o: { journal: Journal; config: IntakeConfig | undefined; private: boolean; leanSearch: boolean; events: readonly HarnessEvent[]; problemId: string; user?: string }): void {
  const config = o.config ?? {};
  if (!(config.literature === true || o.private || o.leanSearch)) return;
  if (o.events.some((e) => e.type === "intake.consented" && e.data.problemId === o.problemId)) return;
  const consent = config.consent;
  const decision: EventDataMap["intake.consented"] = o.private
    ? { problemId: o.problemId, allowed: false, via: "private" }
    : consent !== undefined
      ? { problemId: o.problemId, allowed: consent.allowed, via: consent.via }
      : { problemId: o.problemId, allowed: false, via: "default" };
  // The answer is a person's and stays attributed to them, also when a resumed run writes it (`run.ts` reads the person from `run.started`).
  const person = decision.via === "asked" || decision.via === "flag";
  if (person && o.user === undefined) throw new Error(`the answer ${decision.via} on third parties is a person's, and the run records none`);
  o.journal.emit("intake.consented", decision, person ? `human:${o.user as string}` : "orchestrator", person ? { user: o.user as string } : {});
}

/**
 * What the small-instance probe saw that bears on fidelity (IS9): a vacuous statement (true for lack of any object), `plausible`'s
 * counterexample (false), or a first case the test lemmas refuted. A `passed` or `no_counterexample` settles nothing and is no evidence here.
 */
export function fidelitySignals(hygiene: readonly HygieneData[]): string[] {
  const evidence: string[] = [];
  const vacuous = hygiene.find((h) => h.check === "vacuity" && h.result === "vacuous");
  if (vacuous !== undefined) evidence.push(`the statement is vacuous: ${vacuous.detail ?? "Lean proved that no values satisfy its hypotheses"}`);
  const counterexample = hygiene.find((h) => h.check === "plausible" && h.result === "counterexample");
  if (counterexample !== undefined) evidence.push(`plausible found a counterexample: ${counterexample.detail ?? "Lean's samples refute it"}`);
  const refuted = hygiene.find((h) => h.check === "test_lemmas" && h.result === "failed");
  if (refuted !== undefined) evidence.push(`the first cases refute the statement: ${refuted.detail ?? "a small case is false"}`);
  return evidence;
}

/**
 * The step for one problem. Records `intake.consented` when the literature is asked or `--private` is on, the `hygiene` and `literature`
 * nodes, and `intake.finished`; returns the breakpoint a run with a person should stop at. A failure of a check is a note, never a
 * failure of the problem: only an interruption goes up.
 */
export async function intakeStep(o: IntakeStepOptions): Promise<IntakeStep> {
  const log = o.log ?? (() => {});
  const config = o.config ?? {};
  const out: IntakeStep = { hygiene: [] };
  const wantsLiterature = config.literature === true;
  if (o.consentRecorded !== true) recordConsent({ journal: o.journal, config: o.config, private: o.private, leanSearch: o.leanSearch === true, events: o.events ?? [], problemId: o.problemId, ...(o.user !== undefined ? { user: o.user } : {}) });
  const allowed = o.private ? false : wantsLiterature && config.consent?.allowed === true;

  // The small-instance probe (IS9) is the hygiene checks read as a fidelity signal: `plausible`, the test lemmas' `decide`, and vacuity. Asking
  // for fidelity runs them even when hygiene is not asked for, and their nodes are the evidence either way.
  if ((config.hygiene === true || config.fidelity === true) && o.checker !== undefined) {
    const options = { ...(o.signal !== undefined ? { signal: o.signal } : {}) };
    const record = (data: HygieneData): void => {
      out.hygiene.push(data);
      recordHygiene(o.memory, o.claimId, data);
    };
    for (const run of [
      () => vacuityTest(o.checker as LeanChecker, o.header, o.statement, options),
      () => plausibleTest(o.checker as LeanChecker, o.header, o.statement, options),
      async (): Promise<HygieneData> => {
        const t: TestLemmas = o.testLemmas ?? (await testLemmas(o.checker as LeanChecker, o.header, o.statement, 10, options));
        return { check: "test_lemmas", result: t.result, detail: t.result === "failed" ? `Lean's decide refutes the statement on case ${t.failedAt}` : (t.note ?? `${t.tried} case(s) tried`) };
      },
    ]) {
      try {
        record(await run());
      } catch (error) {
        if (o.signal?.aborted) throw error;
        log(`intake: a check of the statement could not be run: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  // The fidelity review (IS9): the probe's verdicts, then the back-translation and the judge. A mismatch is a `fidelity` impasse, never a status:
  // the policy's `ask` is the team's question under consortium and a warning, in the report and the digest, in an automatic run.
  if (config.fidelity === true) {
    const evidence = fidelitySignals(out.hygiene);
    if (o.checker !== undefined) {
      try {
        const trivial = await cheapTactics(o.checker)(o.statement, o.header, o.signal);
        if (trivial.trivial) evidence.push(`the statement is closed by ${trivial.by ?? "cheap automation"}: it is true trivially`);
      } catch (error) {
        if (o.signal?.aborted) throw error;
        log(`intake: the triviality probe could not be run: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    const source = [o.prose, o.doc].find((text) => text !== undefined && text.trim() !== "")?.trim();
    let review: FidelityReview | undefined;
    if (source === undefined) {
      log("intake: fidelity has no source text to compare the statement with; the back-translation is skipped");
    } else {
      try {
        review = await reviewFidelity({
          llm: o.llm,
          source,
          statement: o.statement,
          ...(o.name !== undefined ? { name: o.name } : {}),
          ...(o.signal !== undefined ? { signal: o.signal } : {}),
        });
        if (review.verdict !== "faithful") {
          evidence.push(`the back-translation ${review.verdict} the source${review.reason !== undefined ? `: ${review.reason}` : ""}`);
          evidence.push(`the statement was read as: ${review.reading}`);
        }
      } catch (error) {
        if (o.signal?.aborted) throw error;
        log(`intake: the fidelity review could not be run: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (review !== undefined || evidence.length > 0) out.fidelity = { evidence, ...(review !== undefined ? { review } : {}) };
    if (evidence.length > 0) {
      reportImpasse(o.journal, { problemId: o.problemId, claimId: o.claimId, kind: "fidelity", evidence }, { log });
      out.breakpoint ??= { reason: "impasse", kind: "fidelity", detail: `the formal statement may not say what the source says: ${evidence[0] as string}` };
    }
  }

  const capUsd = intakeCapUsd(config, o.allowanceUsd);
  if (wantsLiterature) {
    const literature: IntakeResult = allowed
      ? await runIntake({
          problemId: o.problemId,
          claimId: o.claimId,
          statement: o.statement,
          ...(o.prose !== undefined ? { prose: o.prose } : {}),
          ...(o.name !== undefined ? { name: o.name } : {}),
          ...(o.doc !== undefined ? { doc: o.doc } : {}),
          registry: o.registry,
          memory: o.memory,
          llm: o.llm,
          capUsd,
          ...(o.price !== undefined ? { price: o.price } : {}),
          ...(o.ask !== undefined ? { ask: o.ask } : {}),
          ...(o.signal !== undefined ? { signal: o.signal } : {}),
          log,
        })
      : { state: "skipped", reason: o.private ? "private: nothing is sent outside" : "not agreed: the statement was not allowed to go to third parties", queries: [], hits: 0, kept: [], dropped: [], settled: 0, usd: 0 };
    recordIntake(o.journal, { problemId: o.problemId, claimId: o.claimId, capUsd }, literature);
    out.literature = literature;
    if (literature.reason !== undefined) log(`intake: the literature step was skipped (${literature.reason})`);
    if (literature.settled > 0) {
      const best = literature.kept.find((k) => k.settled);
      out.breakpoint = { reason: "literature", detail: `the literature may have settled this: ${literature.settled} source(s) judged to ${best?.verdict ?? "settle"} it, such as "${shown(best?.title ?? "", 100)}" (${shown(best?.url ?? "", 160)})` };
    }
  } else if (config.hygiene === true || config.fidelity === true) {
    // Hygiene, or the fidelity probe alone, is a step too: its record says it ran, and what it cost (the review's calls are charged as they are made).
    recordIntake(o.journal, { problemId: o.problemId, claimId: o.claimId, capUsd }, { state: "done", queries: [], hits: 0, kept: [], dropped: [], settled: 0, usd: 0 });
  }
  const vacuous = out.hygiene.find((h) => h.check === "vacuity" && h.result === "vacuous");
  if (vacuous !== undefined && out.breakpoint === undefined) out.breakpoint = { reason: "vacuous", detail: "Lean proved that no values satisfy the statement's hypotheses: the statement is vacuous as written" };
  return out;
}

// --- The report ----------------------------------------------------------------------------------

/** What the report and RESULT.md say of a problem's intake, read from the journal alone. */
export interface IntakeLine {
  problemId: string;
  state: "done" | "skipped";
  reason?: string;
  consent?: string;
  queries: number;
  hits: number;
  kept: number;
  dropped: Array<{ title: string; url: string; why: string }>;
  usd: number;
  /** The kept hits that are not `unrelated`. */
  sources: Array<{ backend: string; title: string; url: string; verdict: string; quote: string; settled: boolean }>;
  hygiene: Array<{ check: string; result: string; detail?: string }>;
}

const rec = (v: unknown): Record<string, unknown> | undefined => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);

export function intakeLines(events: readonly HarnessEvent[]): IntakeLine[] {
  const nodes = events.flatMap((e) => (e.type === "node.recorded" && (e.data.kind === LITERATURE_KIND || e.data.kind === HYGIENE_KIND) ? [e.data] : []));
  const consents = new Map<string, string>();
  for (const e of events) if (e.type === "intake.consented") consents.set(e.data.problemId, `${e.data.allowed ? "allowed" : "not allowed"} (${e.data.via})`);
  return events.flatMap((e): IntakeLine[] => {
    if (e.type !== "intake.finished") return [];
    const d = e.data;
    const mine = nodes.filter((n) => n.claimId === d.claimId);
    return [
      {
        problemId: d.problemId,
        state: d.state,
        ...(d.reason !== undefined ? { reason: d.reason } : {}),
        ...(consents.get(d.problemId) !== undefined ? { consent: consents.get(d.problemId) as string } : {}),
        queries: d.queries.length,
        hits: d.hits,
        kept: d.kept,
        dropped: d.dropped.map((x) => ({ title: x.title, url: x.url, why: x.why })),
        usd: d.usd,
        sources: mine.flatMap((n) => {
          const data = rec(n.data);
          if (n.kind !== LITERATURE_KIND || data === undefined || data.verdict === "unrelated") return [];
          return [{ backend: String(data.backend ?? ""), title: String(data.title ?? ""), url: String(data.url ?? ""), verdict: String(data.verdict ?? ""), quote: String(data.quote ?? ""), settled: data.settled === true }];
        }),
        hygiene: mine.flatMap((n) => {
          const data = rec(n.data);
          return n.kind === HYGIENE_KIND && data !== undefined ? [{ check: String(data.check ?? ""), result: String(data.result ?? ""), ...(typeof data.detail === "string" ? { detail: data.detail } : {}) }] : [];
        }),
      },
    ];
  });
}

/** The section of the report and RESULT.md: everything from a third party is shown escaped, as data, and none of it is a status. */
export function renderIntake(lines: readonly IntakeLine[]): string[] {
  const out = [
    "## Intake: the literature and the statement",
    "",
    "Before any paid session. What the sources say is text from third parties and a model's reading of it: it proves nothing here, and no claim changed status because of it.",
    "",
  ];
  for (const l of lines) {
    out.push(
      `- \`${shown(l.problemId, 120)}\`: ${l.state === "skipped" ? `literature skipped (${shown(l.reason ?? "", 200)})` : `${l.hits} hit(s), ${l.kept} kept, ${l.dropped.length} dropped, $${l.usd.toFixed(4)}`}${l.consent !== undefined ? `; third parties ${l.consent}` : ""}`,
    );
    for (const s of l.sources) out.push(`  - ${s.settled ? "**settled**: " : ""}${shown(s.verdict, 20)} — "${shown(s.title, 160)}" (${shown(s.url, 200)}): "${shown(s.quote, 300)}"`);
    for (const d of l.dropped) out.push(`  - dropped "${shown(d.title, 100)}": ${shown(d.why, 200)}`);
    for (const h of l.hygiene) out.push(`  - ${shown(h.check, 30)}: ${shown(h.result, 40)}${h.detail !== undefined ? ` (${shown(h.detail, 200)})` : ""}`);
  }
  return out;
}
