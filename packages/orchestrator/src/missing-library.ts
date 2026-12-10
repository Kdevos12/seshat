import { type Gap, GapTracker, unknownIdentifiers } from "@seshat/library-builder";

/**
 * The sessions in a row that may name an unknown identifier before it is a `missing_library` impasse (IS7). The library builder's own gap
 * trigger uses the same threshold (`DEFAULT_THRESHOLDS.unknownIdentifier`): three distinct attempts with the same unknown name.
 */
export const MISSING_LIBRARY_SESSIONS = 3;

export interface MissingLibraryOptions {
  /** How many distinct sessions may name the same unknown identifier before the impasse. Default `MISSING_LIBRARY_SESSIONS`. */
  sessions?: number;
  /**
   * Whether the run's `lean.search` found a declaration for the name (`true`), proved the environment has none (`false`), or could not say
   * (`undefined`: no search, no answer, a backend left out). Only a proved absence counts: a name the search found is out, and a run with no
   * search (or one that could not answer) does not stop on a guess. Absent: no search, so no name counts.
   */
  hit?: (name: string) => boolean | undefined;
}

/**
 * Reads the unknown identifiers of a run's failed checks and raises the same gap the library builder's trigger does, once per concept and
 * only for names `lean.search` did not find (IS7, documentation/scheduler.md, "Impasses"). A gap is evidence, not a status: the caller decides
 * (through `IMPASSE_POLICY`) whether it stops the problem, and records it for the builder with `recordGap`.
 *
 * The count is per distinct session (an attempt id): the same session naming the same name several times counts once, and a name a session did
 * not name is untouched. It is in-process; a resumed run starts the count again, which can cost two sessions before it fires, never a wrong one.
 */
export class MissingLibraryWatch {
  readonly #tracker: GapTracker;
  readonly #hit: ((name: string) => boolean | undefined) | undefined;

  constructor(options: MissingLibraryOptions = {}) {
    this.#tracker = new GapTracker({ unknownIdentifier: options.sessions ?? MISSING_LIBRARY_SESSIONS });
    this.#hit = options.hit;
  }

  /**
   * The gaps this session raised, usually none or one. `messages` are the errors of the session's last check that Lean answered; a message whose
   * unknown names the search found is left out, and the rest go to the builder's tracker, which counts distinct sessions and raises once.
   */
  observe(input: { attemptId: string; messages: readonly string[] }): Gap[] {
    if (this.#hit === undefined) return [];
    const messages = input.messages.filter((text) => unknownIdentifiers([text]).every((name) => this.#hit?.(name) === false));
    return this.#tracker.observeFailure({ attemptId: input.attemptId, messages });
  }
}
