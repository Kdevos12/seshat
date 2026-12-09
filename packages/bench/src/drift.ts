import type { FormalProofRef, ProblemEntry } from "./formal-conjectures.ts";

/**
 * How one problem of a pinned snapshot reads in a newer checkout of the same source. The bench is pinned
 * (`bench-v1-lean4.27.0`), the source is not: a problem `research open` at the pin may be solved upstream since,
 * as WOWII Conjecture 58 was (formal-conjectures #4132, June 2026), and a campaign on it is then no test of an
 * open problem.
 */
export interface Drift {
  /** The problem's id in the pinned snapshot. */
  id: string;
  fullName: string;
  /** `category_changed`: found under the same full name with another category; `gone`: no theorem of that name. */
  kind: "category_changed" | "gone";
  pinned: string;
  upstream?: string;
  /** True when the statement text changed too (a different `statementId`). */
  statementChanged?: boolean;
  /** Path in the newer checkout, when it moved. */
  upstreamPath?: string;
  formalProof?: FormalProofRef;
}

/**
 * Compares the problems of a pinned snapshot with those of a newer checkout, by full name (paths move, as they did
 * when formal-conjectures was split into modules). Only problems whose category changed, or that are gone, are
 * returned, in the pinned order. With `only`, only those ids of the pinned snapshot are compared (a bench index).
 */
export function driftOf(pinned: readonly ProblemEntry[], upstream: readonly ProblemEntry[], only?: ReadonlySet<string>): Drift[] {
  const byName = new Map<string, ProblemEntry[]>();
  for (const p of upstream) byName.set(p.fullName, [...(byName.get(p.fullName) ?? []), p]);
  const out: Drift[] = [];
  for (const p of pinned) {
    if (only !== undefined && !only.has(p.id)) continue;
    const candidates = byName.get(p.fullName) ?? [];
    const now = candidates.find((c) => c.path === p.path) ?? candidates[0];
    if (now === undefined) {
      out.push({ id: p.id, fullName: p.fullName, kind: "gone", pinned: p.category });
      continue;
    }
    if (now.category === p.category) continue;
    out.push({
      id: p.id,
      fullName: p.fullName,
      kind: "category_changed",
      pinned: p.category,
      upstream: now.category,
      statementChanged: now.statementId !== p.statementId,
      ...(now.path !== p.path ? { upstreamPath: now.path } : {}),
      ...(now.formalProof ? { formalProof: now.formalProof } : {}),
    });
  }
  return out;
}
