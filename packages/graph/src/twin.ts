import type { EventDataMap } from "@seshat/core";
import { INFORMAL_PROOF_KIND, informalProofOfNodes, type MemoryStore } from "@seshat/memory";
import { proveWithModel, type ModelAttemptOptions } from "./attempt.ts";
import { checkEdge, type EdgeCheckOptions } from "./edge-check.ts";
import type { GraphState, Level } from "./state.ts";
import { createVariant } from "./variants.ts";

/**
 * The prove/refute twin of a claim (plan §3.2, §9): the claim, and its negation as a claim of its own,
 * joined by a `negation_of` edge. Proving the negation refutes the claim and proving the claim refutes
 * the negation (two of the propagation rules), so when one side settles the graph says the other is
 * decided, and its attempts stop.
 */
export interface Twin {
  claimId: string;
  /** The claim `¬ claim`, a variant of it. */
  negationId: string;
  /** The `negation_of` edge; it propagates once Lean has checked its link lemma. */
  edgeId: string;
  /** Whether that edge is `lean_checked`. */
  checked: boolean;
}

/** Creates the negation of a claim and checks the edge that links them (`Iff.rfl` for the standard negation). */
export async function createTwin(o: EdgeCheckOptions, claimId: string): Promise<Twin> {
  const variant = await createVariant(o.memory, { from: claimId, relation: "negation", ...(o.header !== undefined ? { header: o.header } : {}) });
  const check = await checkEdge(o, variant.edge.edgeId);
  return { claimId, negationId: variant.claimId, edgeId: variant.edge.edgeId, checked: check.checked };
}

/** How a twin's refutation side ended: which side settled, or `exhausted`, `stopped`, `error`, or `idle` when it never ran. */
export type TwinEnd = "proof" | "refutation" | "exhausted" | "stopped" | "error" | "idle";

/** The node kind in which a problem's twin is kept while the problem is worked on (documentation/graph.md, "Resuming"). */
export const TWIN_WORK_KIND = "twin_work";

/**
 * The shape of the data of a `twin_work` node, recorded when the twin is created and kept up to
 * date: a resumed run finds the twin as it was, and the refutation side as far as it got.
 */
export interface TwinWork {
  problemId: string;
  negationId: string;
  edgeId: string;
  checked: boolean;
  /** How the refutation side ended, or `pending` while it has not. */
  end: TwinEnd | "pending";
  /** Model calls the side has made. */
  tries: number;
  /** The checks of the `negation_of` edge made so far (`recheckTwin`); absent: one, the check at the twin's creation. */
  edgeChecks?: number;
}

export function isTwinWork(data: unknown): data is TwinWork {
  const d = data as Partial<TwinWork> | null;
  return typeof d === "object" && d !== null && typeof d.problemId === "string" && typeof d.negationId === "string" && typeof d.edgeId === "string" && typeof d.checked === "boolean" && typeof d.end === "string";
}

/** The nodes of one kind on the problem's claim, as the memory or a projection gives them. */
export type ClaimNodes = (kind: string) => ReadonlyArray<{ nodeId?: string; node_id?: string; data: unknown }>;

/** The newest `twin_work` node of a problem: the twin made for it, by line M2 or after an informal disproof. */
export function twinWorkOf(nodes: ClaimNodes, problemId: string): { nodeId: string; data: TwinWork } | undefined {
  const node = nodes(TWIN_WORK_KIND).findLast((n) => isTwinWork(n.data) && n.data.problemId === problemId);
  const nodeId = node?.nodeId ?? node?.node_id;
  return node === undefined || nodeId === undefined ? undefined : { nodeId, data: node.data as TwinWork };
}

/** Records a problem's twin as a `twin_work` node, its refutation side `pending`, at once: a resumed run finds it and does not make it again. */
export function recordTwinWork(memory: MemoryStore, problemId: string, twin: Twin): string {
  const record: TwinWork = { problemId, negationId: twin.negationId, edgeId: twin.edgeId, checked: twin.checked, end: "pending", tries: 0 };
  return memory.recordNode({ kind: TWIN_WORK_KIND, claimId: twin.claimId, data: { ...record } }).nodeId;
}

/** How many times a twin's edge is checked again after its first check, in a run (counted in its `twin_work` node: a resumed run counts the earlier ones). */
export const TWIN_EDGE_RETRIES = 3;

/**
 * Checks again the `negation_of` edge of a twin that is not `lean_checked` (documentation/graph.md, "The twin"): a check that Lean could not answer (a
 * server error) would otherwise leave the twin unchecked for good, and an unchecked twin propagates nothing and redirects nothing. Called where the
 * twin is read again (the run's false-target detector at each problem start, M2's `begin`), at most `TWIN_EDGE_RETRIES` times in a run, the count
 * journaled in the node (`edgeChecks`). It reuses `checkEdge`, and only the edge's status changes. Returns the twin as it now stands.
 */
export async function recheckTwin(o: EdgeCheckOptions, node: { nodeId: string; data: TwinWork }): Promise<TwinWork> {
  const twin = node.data;
  const checks = twin.edgeChecks ?? 1;
  if (twin.checked || checks > TWIN_EDGE_RETRIES) return twin;
  const check = await checkEdge(o, twin.edgeId);
  const patch = { checked: check.checked, edgeChecks: checks + 1 };
  o.memory.updateNode(node.nodeId, patch, check.checked ? `the twin's negation_of edge passed on check ${checks + 1}` : `check ${checks + 1} of the twin's negation_of edge failed: ${check.reason}`);
  o.log?.(`twin: check ${checks + 1} of the negation_of edge of claim ${twin.negationId}: ${check.checked ? "lean_checked" : `not checked (${check.reason})`}`);
  return { ...twin, ...patch };
}

/** Whether the problem's newest informal result (`informal_proof` node) is an accepted disproof: an argument, not checked by Lean, that its claim is false. */
export function informalDisproof(nodes: ClaimNodes, problemId: string): boolean {
  const own = nodes(INFORMAL_PROOF_KIND).filter((n) => (n.data as { problemId?: unknown } | null)?.problemId === problemId);
  const found = informalProofOfNodes(own, () => undefined);
  return found?.accepted === true && found.direction === "disproof";
}

/**
 * The detector's rule of a false target (plan change IS1, documentation/informal.md): the twin of the problem's claim when the informal step accepted
 * a disproof and Lean checked the twin's `negation_of` edge, so that a proof of the negation refutes the claim by propagation. Undefined otherwise. It
 * reads the journal and changes nothing: the orchestrator reports what it finds as a `false_target` impasse, and the policy's action decides.
 */
export function disproofTwin(nodes: ClaimNodes, problemId: string): TwinWork | undefined {
  if (!informalDisproof(nodes, problemId)) return undefined;
  const twin = twinWorkOf(nodes, problemId)?.data;
  return twin?.checked === true ? twin : undefined;
}

/**
 * The negation a problem's work was turned to (the one place that reads it, documentation/informal.md): the twin of its claim once a `false_target`
 * impasse with the action `redirect` is journaled for the problem (plan change IS0) and the twin's edge is `lean_checked`. Undefined otherwise: the
 * work stays on the claim. M12 takes it as the root of its blueprints and the outer prover's briefing names it; a status changes only through `validate`.
 */
export function redirectedTwin(nodes: ClaimNodes, impasses: ReadonlyArray<EventDataMap["impasse.detected"]>, problemId: string): TwinWork | undefined {
  if (!impasses.some((i) => i.problemId === problemId && i.kind === "false_target" && i.action === "redirect")) return undefined;
  const twin = twinWorkOf(nodes, problemId)?.data;
  return twin?.checked === true ? twin : undefined;
}

export type TwinSide = "proof" | "refutation";

/**
 * Which side has settled, read from the graph: the claim is proved (by a proof of its own or a
 * derivation), or refuted (its negation is proved, or a refutation was found). Syncs the state.
 */
export function twinSettled(state: GraphState, twin: Twin, level: Level = "candidate"): TwinSide | undefined {
  state.sync();
  const holds = (goal: "proved" | "refuted"): boolean => {
    const known = state.levelOf({ goal, claim: twin.claimId });
    return known === "certified" || (known === "candidate" && level === "candidate");
  };
  return holds("proved") ? "proof" : holds("refuted") ? "refutation" : undefined;
}

export interface TwinRunOptions extends ModelAttemptOptions {
  state: GraphState;
  twin: Twin;
  /** The most model attempts on the refutation side. */
  attempts: number;
  /** The weakest level at which a side counts as settled. Default `candidate`. */
  level?: Level;
}

export interface TwinResult {
  /** Which side settled, or why the refutation side stopped without a result. */
  end: TwinSide | "exhausted" | "stopped";
  attempts: number;
}

/**
 * The refutation side of the twin: the model tries to prove the negation, with the neutral framing
 * of plan §9, until it does, the attempts are spent, or the other side settles (read from the graph
 * between tries). The proof side is the provers' own work; this runs alongside it.
 */
export async function runTwin(o: TwinRunOptions): Promise<TwinResult> {
  const settled = () => twinSettled(o.state, o.twin, o.level);
  const first = settled();
  if (first !== undefined) return { end: first, attempts: 0 };
  let attempts = 0;
  try {
    attempts = (await proveWithModel({ ...o, stop: () => settled() !== undefined }, o.twin.negationId, "refute", o.attempts)).tries;
  } catch (error) {
    if (o.signal?.aborted !== true) throw error;
  }
  const side = settled();
  if (side !== undefined) return { end: side, attempts };
  return { end: o.signal?.aborted === true ? "stopped" : "exhausted", attempts };
}
