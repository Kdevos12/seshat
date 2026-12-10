import type { Json } from "@seshat/core";
import { betterOf, improves, type LeanState } from "@seshat/memory";
import type { DriftKind } from "./drift.ts";

/** The drift detectors (plan §9): what they find, and when they stop a session. */
export type DetectorKind = Extract<DriftKind, "statement_drift" | "restated_target" | "strategy_loop" | "length_growth" | "session_loop" | "repeated_failure">;

export interface Finding {
  kind: DetectorKind;
  /** One typed line: the `drift` node's detail, and the reason the session is stopped for. */
  detail: string;
  /** What the prover's next session is told. Made of this page's words, labels and counts. */
  notice: string;
  /** What was measured, for audit. */
  evidence: { [key: string]: Json };
}

/**
 * Counts consecutive observations that carry the same label and no Lean progress. An observation
 * with progress resets the count to 0 and sets the label; one without progress and with another
 * label starts the count again at 1.
 */
export class StreakCounter {
  label: string | undefined;
  count = 0;

  observe(label: string, progressed: boolean): number {
    if (progressed) {
      this.label = label;
      this.count = 0;
    } else if (label === this.label) {
      this.count += 1;
    } else {
      this.label = label;
      this.count = 1;
    }
    return this.count;
  }
}

/** A name that is safe to show a model: an identifier, clipped. Undefined for anything else. */
export function safeName(name: string | undefined): string | undefined {
  return name !== undefined && /^[\p{L}_][\p{L}\p{N}_'.]*$/u.test(name) ? name.slice(0, 60) : undefined;
}

export interface WatchOptions {
  /** `strategy_loop`: checks in a row with one strategy label and no Lean progress. */
  repeats: number;
  /** `length_growth`: the file's code at least this many times its size at the last progress... */
  lengthFactor: number;
  /** ...and at least this many characters longer. */
  lengthMinChars: number;
}

export const DEFAULT_WATCH: Readonly<WatchOptions> = { repeats: 3, lengthFactor: 2, lengthMinChars: 800 };

/**
 * What the prover's next session is told about a finding: made of this page's words and of the
 * labels and counts in the finding's evidence, so that a notice can be made again from a `drift`
 * node (a resumed run does that for the ones that were not delivered). Undefined for a node that
 * lacks what the notice says.
 */
export function noticeFor(kind: DetectorKind, evidence: { readonly [key: string]: Json } | undefined): string | undefined {
  const e = evidence ?? {};
  const text = (key: string): string | undefined => (typeof e[key] === "string" ? (e[key] as string) : undefined);
  const num = (key: string): number | undefined => (typeof e[key] === "number" ? (e[key] as number) : undefined);
  switch (kind) {
    case "statement_drift":
      return (
        "The harness stopped your last session: the statement your file proves is not the theorem. " +
        "The statement is fixed. Do not change the definitions, notations or instances that it reads."
      );
    case "restated_target": {
      const name = text("lemma");
      const named = name === undefined ? "" : ` ${name}`;
      return (
        `The harness stopped your last session: an auxiliary lemma${named} states the theorem again. ` +
        "A lemma as hard as the theorem is not a step. State smaller steps, each easier than the theorem."
      );
    }
    case "strategy_loop": {
      const label = text("strategy");
      const checks = num("checks");
      if (label === undefined || checks === undefined) return undefined;
      return (
        `The harness stopped your last session: ${checks} checks in a row used the strategy ${label} and Lean got no further. ` +
        "Do not go on with that line of attack; try another strategy."
      );
    }
    case "length_growth": {
      const from = num("from");
      const to = num("to");
      if (from === undefined || to === undefined) return undefined;
      return (
        `The harness stopped your last session: the file grew from ${from} to ${to} characters and no subgoal was closed. ` +
        "Cut it back to the part that works and close one hole before you add more."
      );
    }
    case "repeated_failure": {
      const label = text("strategy");
      const times = num("times");
      const error = text("error");
      if (label === undefined || times === undefined || error === undefined) return undefined;
      return (
        `The harness stopped your last session: the same failure (${error}) with the strategy ${label} came back ${times} times on this problem. ` +
        "Do not go on with that approach; try a different one."
      );
    }
    case "session_loop": {
      const label = text("strategy");
      const sessions = num("sessions");
      if (label === undefined || sessions === undefined) return undefined;
      return (
        `Your last ${sessions} sessions all used the strategy ${label} and Lean got no further, so your notes were cleared. ` +
        "Start from the file as it is and choose another strategy."
      );
    }
  }
}

/**
 * The state of a check once the classical battery on the session's `sorry` has closed `closed` of them with no model call: Lean checked that
 * file with no error and that many `sorry` fewer, so they count as closed subgoals. Without a battery, the check's own state.
 */
export function afterBattery(state: LeanState, battery: { closed: number } | undefined): LeanState {
  return battery === undefined || battery.closed <= 0 ? state : { ...state, holes: Math.max(0, state.holes - battery.closed) };
}

/** A finding, with the notice its evidence gives. */
function found(kind: DetectorKind, detail: string, evidence: { [key: string]: Json }): Finding {
  return { kind, detail, notice: noticeFor(kind, evidence) as string, evidence };
}

/** One `lean_check` of a session, as the detectors read it. */
export interface Observation {
  /** The check's number in the session, from 1. */
  index: number;
  /** The check's strategy label: the one the model declared, else the one computed from the file. */
  label: string;
  state: LeanState;
  /** The size of the file's code, comments and spacing out. */
  size: number;
  /** The check's failure class, if it failed. */
  failureClass?: string;
  /** True when the check made the claim a candidate: nothing is stopped then. */
  accepted: boolean;
  /** True when the file proves nothing (`isBareSorry`): its state is never progress and never the session's best, as for a refused check. */
  bare?: boolean;
  /** An auxiliary lemma that restates the target (M1's `restates_target`) or that the injected predicate finds nearly equivalent. */
  restating?: { name?: string; via: "restates_target" | "predicate" };
}

/** Whether `safeName` gives a name to say the lemma by. */
function lemma(name: string | undefined): string {
  const safe = safeName(name);
  return safe === undefined ? "" : ` ${safe}`;
}

/**
 * The detectors of one session. Each check is observed in order; the first finding ends the
 * session. They are checked in this order: a proved statement that is not the target, an auxiliary
 * lemma that restates it, the same strategy over and over without Lean progress, a file that grows
 * without a closed subgoal. Lean progress is `improves` of `@seshat/memory`: deeper, or fewer
 * errors, or fewer holes than the best check of the session so far; a check refused before Lean ran it is none.
 */
export class SessionWatch {
  readonly #options: WatchOptions;
  readonly #streak = new StreakCounter();
  #best: LeanState | undefined;
  #baseline: number | undefined;

  constructor(options: Partial<WatchOptions> = {}) {
    this.#options = { ...DEFAULT_WATCH, ...options };
  }

  /** The best state of the session's checks so far. */
  get best(): LeanState | undefined {
    return this.#best;
  }

  observe(o: Observation): Finding | undefined {
    // A check refused before Lean ran it says nothing about the proof: it is never progress, and never the best state (plan change IS5).
    const refused = o.failureClass === "refused";
    // A bare `sorry` is no error and one hole, a state only a whole proof would beat: as the best, it would make every decomposition that leaves
    // more holes look like a step back. It is not progress and not the best (documentation/guards.md, "Drift detectors").
    const placeholder = refused || o.bare === true;
    const progressed = !placeholder && improves(o.state, this.#best);
    if (!placeholder) this.#best = betterOf(o.state, this.#best);
    const count = this.#streak.observe(o.label, progressed);
    // Nor is a bare `sorry` the size a file grows from: any real proof is longer than five characters.
    if (o.bare !== true && (progressed || this.#baseline === undefined)) this.#baseline = o.size;
    if (o.accepted) return undefined;

    if (o.failureClass === "statement_changed") {
      return found("statement_drift", "the file proves a statement that is not the target", { check: o.index, failureClass: o.failureClass });
    }
    if (o.restating !== undefined) {
      return found("restated_target", `auxiliary lemma${lemma(o.restating.name)} restates the target`, {
        check: o.index,
        via: o.restating.via,
        ...(safeName(o.restating.name) !== undefined ? { lemma: safeName(o.restating.name) as string } : {}),
      });
    }
    if (count >= this.#options.repeats) {
      // A session whose checks were all refused has no best state: the refused one stands for it.
      const best = this.#best ?? o.state;
      return found("strategy_loop", `${count} checks in a row with the strategy ${o.label}, and Lean got no further`, {
        check: o.index,
        strategy: o.label,
        checks: count,
        bestDepth: best.depth,
        bestErrors: best.errors,
        bestHoles: best.holes,
      });
    }
    const base = this.#baseline;
    if (base !== undefined && o.size >= base * this.#options.lengthFactor && o.size - base >= this.#options.lengthMinChars) {
      return found("length_growth", `the file grew from ${base} to ${o.size} characters and no subgoal was closed`, {
        check: o.index,
        from: base,
        to: o.size,
        factor: this.#options.lengthFactor,
      });
    }
    return undefined;
  }
}

/**
 * The same detector across the sessions of one prover: the strategy label of each session's last
 * check, and whether the session's best check went further than any session of the prover before.
 */
export class ProverWatch {
  readonly #streak = new StreakCounter();
  #best: LeanState | undefined;

  /** The best state of the prover's sessions so far. */
  get best(): LeanState | undefined {
    return this.#best;
  }

  observe(label: string, best: LeanState, repeats: number): Finding | undefined {
    const progressed = improves(best, this.#best);
    this.#best = betterOf(best, this.#best);
    const count = this.#streak.observe(label, progressed);
    if (count < repeats) return undefined;
    // The finding restarts the count: the next session is a fresh start.
    this.#streak.label = undefined;
    this.#streak.count = 0;
    return found("session_loop", `${count} sessions in a row with the strategy ${label}, and Lean got no further`, {
      strategy: label,
      sessions: count,
      bestDepth: this.#best?.depth ?? 0,
      bestErrors: this.#best?.errors ?? 0,
      bestHoles: this.#best?.holes ?? 0,
    });
  }
}

/** The failure that came back, as the repeat rule counts it: the normalised first error and the strategy label. */
export function repeatKey(failureClass: string, error: string, label: string): string {
  return JSON.stringify([failureClass, error, label]);
}

/**
 * Whether a failure class is an error the repeat rule counts. `holes` is a state of progress (a sorry left is the sketch working), `other` has
 * no specific detail to compare, and `refused` and `lean_unavailable` say nothing about the proof. Real error classes and timeouts count.
 */
export function repeatCounts(failureClass: string): boolean {
  return failureClass !== "holes" && failureClass !== "other" && failureClass !== "refused" && failureClass !== "lean_unavailable";
}

/** The times a failure is seen on a problem before the repeat rule tells the prover to change approach, and the one on which the session ends. */
export const REPEAT_DIRECTIVE_AT = 3;
export const REPEAT_STOP_AT = REPEAT_DIRECTIVE_AT + 1;

/** The directive the answer of the third occurrence carries. Made of this page's words, a typed error and a label. */
export function repeatDirective(error: string, label: string, times: number): string {
  return `The harness notes: the failure "${error}" with the strategy ${label} has now happened ${times} times on this problem. Change approach now: use a different strategy, not a variation of this one. If it happens once more, this session ends.`;
}

/**
 * The mechanical repeat rule (plan change CA7): how many times each (normalised first error, strategy label) pair was seen on a problem. The
 * third occurrence gives a directive to change approach; the fourth ends the session. The error is the typed detail of `classifyFailure`,
 * the normalisation the failure memory uses; the rule writes no second one.
 */
export class RepeatCounter {
  readonly counts = new Map<string, number>();

  /** Counts one occurrence and returns the new count. */
  add(key: string, by = 1): number {
    const n = (this.counts.get(key) ?? 0) + by;
    this.counts.set(key, n);
    return n;
  }
}
