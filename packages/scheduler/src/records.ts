import type { HoleTooHardReason, Json } from "@seshat/core";

/**
 * The memory nodes line M12 writes (documentation/scheduler.md, "What M12 records"). Each is a fact of what
 * happened, written once after it happened; nothing here is learned from outcomes, so none is stamped (Global
 * Constraint 16): the posteriors the scheduler uses are computed from these records when they are read.
 */

/** A sketch an outer session ended with: its named holes as claims, and whether the sketch is healthy. */
export const SKETCH_KIND = "m12_sketch";

export interface SketchRecord {
  problemId: string;
  attemptId: string;
  /** The blob of the sketch as the session submitted it, `{aux, proof}`. */
  submission: string;
  /** The lemma names (`aux_bound`). */
  names: string[];
  /** The sketch checked with only its named holes open: no Lean error, and no sorry outside the holes. */
  healthy: boolean;
  /** Why the sketch cannot be split, when it cannot. */
  problem?: string;
  /** `restates_target` when a blueprint is refused because a hole states the target again (CA9). */
  failureClass?: string;
  /** The holes of a blueprint left out because they reach the target neither directly nor through `uses` (PA16): no claim, no task, no session. */
  dropped?: string[];
  /** The check's flags, kept for the audit (PA16): the file was edited outside the two regions, and Lean found holes in it. */
  editsOutsideRegions?: boolean;
  leanHoles?: boolean;
  /** The sketch was read as a blueprint (option `blueprints`): its holes may declare dependencies. */
  blueprint?: boolean;
  /** Lean's first errors of the sketch's check, clipped (the planner of a refinement round reads them; recorded with the option `refine`). */
  errors?: string[];
  /** For a blueprint read with the option `refine`, each hole's depth in the refinements, parallel to `names` (0 in a first blueprint, CA12). */
  depth?: number[];
  /** A refinement round's blueprint (CA12): the planner wrote it, from the record `refinedFrom` (its node id), in round `round` (1, 2, ...). */
  planner?: boolean;
  /**
   * The first blueprint, drafted from the accepted informal proof (`RunConfig.longProof`, LP2): a planner call wrote the target's proof as `have` steps, and
   * `lifted` says the harness made the steps holes (`liftHaves`: the battery closed what it could, Lean's `extract_goal` stated the rest). Not a refinement
   * round: it has no `round`, and the rounds' count leaves it out.
   */
  fromInformal?: boolean;
  lifted?: boolean;
  /**
   * A hole's local redraft (DP7, M12's `redraftDepth`): the claim of the hole whose draft this is, the hole as its target. Its holes are claims under that hole, the
   * `decomposes_into` edge (`edgeId`) is from it, and its link lemma is the hole's; a record without it decomposes the problem's own claim.
   */
  redraftOf?: string;
  /** A draft that was not kept (DP3, `longProof.drafts`): recorded as Lean said, never registered, and read by no consumer of the sketches but the audit. */
  discarded?: boolean;
  /**
   * The holes of a lifted draft that the screen found ill-posed (plan change IS3, `illPosedHole`), by name, with why: a hole that states the target again (the
   * draft is then refused), or one with too many hypotheses or too long a statement (the draft is registered, and such a hole gets no session: it goes to its local
   * redraft). Absent: none.
   */
  illPosed?: Array<{ name: string; reason: string }>;
  /**
   * A second result (plan change IS3): the local redraft of an ill-posed hole, or the draft made once more after a draft whose hole stated the target again. Its own
   * ill-posed holes are not redrafted again: they get no session, and count as failed.
   */
  again?: boolean;
  refinedFrom?: string;
  round?: number;
  /** The repair pass's blueprint (CA13): the harness cut the failing blocks of the outer attempt `repairOf` to `sorry`, with no model call. */
  repairOf?: string;
  /**
   * A person's Lean sketch (plan change VL6, `harness solve --sketch FILE.lean`): the problem's first blueprint, from the file a person gave, not from a model. `by`
   * names the person (the run's name, `person` without one) and `file` is the blob of the file as given. Its holes are `open` until Lean proves them.
   */
  human?: boolean;
  by?: string;
  file?: string;
  /** For a blueprint, the holes each hole declares it may use (`-- uses:`), as names, parallel to `names`. */
  uses?: string[][];
  /**
   * False when the session just ended and the scheduler has not yet made the claims and the edge (that work
   * is Lean's, and starts between sessions, so that a record written by a session that ended is all a cut can lose).
   */
  registered: boolean;
  /** The claims made of the holes' statements, parallel to `names`, once registered. */
  holes: string[];
  /** The `decomposes_into` edge from the problem's claim (or the `redraftOf` hole's) to the holes, once made. */
  edgeId?: string;
}

/**
 * A person's Lean sketch as the run received it (plan change VL6): journaled once, when the problem is registered, by `human:NAME`, with the file as a blob. M12
 * reads it before the first outer session and records the first blueprint from it (an `m12_sketch` with `human: true`). It is a file, not a fact: nothing in it
 * changes a status.
 */
export const LEAN_SKETCH_KIND = "lean_sketch";

export interface LeanSketchRecord {
  problemId: string;
  /** The person: the run's name, `person` without one. */
  by: string;
  /** The blob of the file, as given. */
  file: string;
  chars: number;
}

/** The `attemptId` of the record M12 makes of a person's Lean sketch. */
export const HUMAN_SKETCH_ATTEMPT = "human_sketch";

/** A record a refinement round wrote: the planner's, and not a draft from the informal proof. */
export const isRefinement = (record: Pick<SketchRecord, "planner" | "fromInformal">): boolean => record.planner === true && record.fromInformal !== true;

/** Why a problem's refinement rounds stopped for the rest of the run (CA12): the planner's model call failed. */
export const REFINE_STOP_KIND = "m12_refine_stop";

export interface RefineStopRecord {
  problemId: string;
  /** The round that was being made (counting the rounds recorded, plus this one). */
  round: number;
  reason: string;
}

/** One inner session of the scheduler's prover on a subgoal. */
export const SESSION_KIND = "m12_session";

export interface SessionRecord {
  problemId: string;
  taskId: string;
  claimId: string;
  /** The session's number for its task, from 1. */
  session: number;
  /** `validate` accepted the proof in this session (the claim is a candidate or better). A blueprint hole whose work is done on stubs is `workDone`, not `ok`. */
  ok: boolean;
  usd: number;
  /** Why it failed, a few lines. */
  reasons: string[];
  validationId?: string;
  /** A hole session (blueprints, CA10): why it ended (`SessionStop`) and its model responses. */
  stop?: string;
  turns?: number;
  /**
   * The hole's work was done on the small file (no Lean error, every `sorry` in a dependency stub): the proof and the helper lemmas it used, as the blob of
   * `{aux, proof}`, and the hash of that text. It is a fact about a file, not a status: the claim becomes `computed` only through `validate`.
   */
  workDone?: boolean;
  work?: string;
  workHash?: string;
  /** The session's verdict (`hole_verdict` nodes carry the same). */
  verdict?: "proved" | "statement_wrong" | "too_hard";
  /** `too_hard`: why the session ended without a proof (`HoleTooHardReason`). */
  reason?: HoleTooHardReason;
  /** `statement_wrong`: Lean accepted the proof of the negation through `validate`; and the prover's argument. The `hole_verdict` node is made again from these if a cut lost it. */
  negationValidated?: boolean;
  argument?: string;
  /** A hole session: Lean's errors plus `sorry` at its first and last check that Lean ran (`HoleSessionResult.progress`). */
  progress?: { first: number; last: number };
  /**
   * A hole session that ended as `oscillation` (plan change IS4): its best checked state, the blob of `{aux, proof}` of that check (`state`) with its errors and
   * `sorry`. The next session on the hole starts from the best such state of the hole's sessions. Read from the journal, so a resumed run starts the same way.
   */
  best?: { state: string; errors: number; sorries: number };
  /** A hole session's heuristic card (IS4: the session after an oscillation), by id: the next such session avoids it. */
  card?: string;
  /** The session was the external coding agent's (plan change EA3): which agent, over which transport, its rounds and what it reported of its cost. */
  external?: { agent: string; transport: string; rounds: number; usage?: { usd: number; tokens?: number }; unmetered?: boolean; reason?: string };
}

/** The pre-flight of a hole, before any paid session (CA11): what the battery, `plausible` and the battery on the negation found. An evidence node. */
export const PREFLIGHT_KIND = "m12_preflight";

export interface PreflightRecord {
  problemId: string;
  claimId: string;
  proved: boolean;
  refuted: boolean;
  plausible?: string;
  /** Lean's first error when the hole's file did not type-check: the hole got no session (task 51). */
  compileError?: string;
  notes: string[];
}

/** A subsumption the scheduler tried: an `instance_of` edge between two claims, and whether Lean checked it. */
export const SUBSUMPTION_KIND = "m12_subsumption";

export interface SubsumptionRecord {
  problemId: string;
  /** `forward`: a new claim was an instance of a known fact. `backward`: a new fact covers an open claim. */
  direction: "forward" | "backward";
  /** The special case, and the general fact. */
  instance: string;
  general: string;
  edgeId: string;
  checked: boolean;
}

export const asRecord = <T>(data: Json): T => data as unknown as T;
