import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { driftOf, type ProblemEntry } from "../src/index.ts";

function entry(path: string, fullName: string, category: string, statementId = "s0", extra: Partial<ProblemEntry> = {}): ProblemEntry {
  return {
    id: `${path}#${fullName}`, path, fullName, declaredName: fullName.split(".").pop() as string, line: 1, category, ams: [5],
    proofInFile: false, sorryInStatement: false, statement: "True", statementId, fileHash: "h", imports: [], unprovedBefore: [], ...extra,
  };
}

describe("driftOf", () => {
  const pinned = [
    entry("FC/W/C58.lean", "W.C58.conjecture58", "research open", "a"),
    entry("FC/W/C59.lean", "W.C59.conjecture59", "research open"),
    entry("FC/E/1.lean", "E.one", "research open"),
    entry("FC/E/2.lean", "E.two", "research solved"),
  ];
  const upstream = [
    entry("FC/W/C58.lean", "W.C58.conjecture58", "research solved", "b", { formalProof: { kind: "formal_conjectures", url: "https://example.org/p" } }),
    entry("FC/W/C59.lean", "W.C59.conjecture59", "research open"),
    entry("FC/E/2/Main.lean", "E.two", "textbook"),
  ];

  it("names a problem solved upstream since the pin, with its proof and whether the statement changed", () => {
    const d = driftOf(pinned, upstream);
    assert.deepEqual(d.map((x) => [x.fullName, x.kind, x.upstream]), [
      ["W.C58.conjecture58", "category_changed", "research solved"],
      ["E.one", "gone", undefined],
      ["E.two", "category_changed", "textbook"],
    ]);
    assert.equal(d[0]?.statementChanged, true);
    assert.equal(d[0]?.formalProof?.url, "https://example.org/p");
    assert.equal(d[2]?.upstreamPath, "FC/E/2/Main.lean", "matched by full name across a moved file");
  });

  it("keeps an unchanged problem out, and compares only the ids it is given", () => {
    assert.deepEqual(driftOf(pinned, upstream, new Set(["FC/W/C59.lean#W.C59.conjecture59"])), []);
    assert.equal(driftOf(pinned, upstream, new Set(["FC/E/1.lean#E.one"])).length, 1);
  });
});
