import assert from "node:assert/strict";
import { test } from "node:test";
import { leanSketchFor, linkProof, readLeanSketch, readSketch } from "../src/index.ts";

const aux = `lemma aux_a (n : Nat) : n + 0 = n := by
  sorry

lemma aux_b (n : Nat) : 0 + n = n := by
  sorry

lemma helper (n : Nat) : n = n := rfl`;

test("named sorry lemmas are holes; the other aux commands are kept", () => {
  const r = readSketch({ aux, proof: "exact fun n => by simp" });
  assert.equal(r.problem, undefined);
  assert.deepEqual(r.holes.map((h) => h.name), ["aux_a", "aux_b"]);
  assert.equal(r.others.length, 1);
  assert.match(r.others[0] as string, /helper/);
});

test("a sketch the scheduler cannot split says why", () => {
  assert.match(readSketch({ aux: "lemma helper (n : Nat) : n = n := rfl", proof: "simp" }).problem ?? "", /no named hole/);
  assert.match(readSketch({ aux, proof: "sorry" }).problem ?? "", /sorry of its own/);
  const dep = `lemma aux_a (n : Nat) : n = n := by\n  sorry\n\nlemma later (n : Nat) : n = n := aux_a n`;
  assert.match(readSketch({ aux: dep, proof: "simp" }).problem ?? "", /rests on the hole aux_a/);
  const chain = `lemma aux_a (n : Nat) : n = n := by\n  sorry\n\nlemma aux_b (n : Nat) (h : aux_a = aux_a) : n = n := by\n  sorry`;
  assert.match(readSketch({ aux: chain, proof: "simp" }).problem ?? "", /names aux_a/);
});

test("the link proof introduces the holes under their own names", () => {
  const sub = { aux, proof: "exact aux_a 1" };
  const r = readSketch(sub);
  const link = linkProof(sub, r, "{m : Nat} (n : Nat)");
  assert.equal(link.proof, "intro h_aux_1 h_aux_2\nrefine fun {m : Nat} (n : Nat) => ?_\nhave aux_a := h_aux_1\nhave aux_b := h_aux_2\nexact aux_a 1");
  assert.match(link.aux, /helper/);
  assert.doesNotMatch(link.aux, /aux_a/);
});

// A person's Lean sketch (plan change VL6).
const PERSON = `import Mathlib

def aux_f (n : ℕ) : ℕ := n + 1

-- the first step
lemma aux_one (n : ℕ) : aux_f n = n + 1 := by
  sorry

-- uses: aux_one
lemma aux_two (n : ℕ) : n = n + 0 := by sorry

theorem target (n : ℕ) : n + 0 = n := (aux_two n).symm
`;

test("a person's Lean sketch: the declarations before the target are AUX, the target's proof is PROOF, the header's imports are left out", () => {
  const read = readLeanSketch(PERSON, "import Mathlib\nopen Real");
  assert.ok(!("problem" in read));
  assert.deepEqual(read.target, { name: "target", statement: "(n : ℕ) : n + 0 = n" });
  assert.equal(read.submission.proof, "exact (aux_two n).symm", "a term proof becomes `exact`");
  assert.doesNotMatch(read.submission.aux, /import/);
  assert.match(read.submission.aux, /^def aux_f/);
  const sketch = leanSketchFor(PERSON, "(n : ℕ) :\n  n + 0 = n -- the same text", "import Mathlib");
  assert.ok(!("problem" in sketch));
  assert.deepEqual(sketch.holes, ["aux_one", "aux_two"]);
  const unused = leanSketchFor(PERSON.replace("-- uses: aux_one\n", ""), "(n : ℕ) : n + 0 = n", "import Mathlib");
  assert.deepEqual("holes" in unused ? unused.holes : unused, ["aux_two"], "a hole nothing uses is left out, as in any blueprint");
});

test("a person's Lean sketch is refused when the validator refuses it, when it does not end in the signed target, or when it is no blueprint", () => {
  const why = (text: string, signed = "(n : ℕ) : n + 0 = n", header: string | null = "import Mathlib"): string => {
    const read = leanSketchFor(text, signed, header ?? undefined);
    return "problem" in read ? read.problem : "";
  };
  assert.match(why(PERSON.replace("import Mathlib", "import Other")), /the validator refuses it: aux: 'import' is not allowed/);
  assert.equal(why(PERSON.replace("import Mathlib", "import Other"), undefined, null), "", "without a header every import line is left out");
  assert.match(why(PERSON.replace("def aux_f", "def f").replace(/aux_f n/g, "f n")), /name 'f' must start with 'aux_'/);
  assert.match(why(`open Nat\n\n${PERSON}`), /only theorem, lemma, def and abbrev are allowed here, found 'open'/);
  assert.match(why(PERSON.replace("n = n + 0 := by sorry", "n = n + 0 := by native_decide")), /'native_decide' is not allowed/);
  assert.match(why(PERSON, "(n : ℕ) : 0 + n = n"), /its last declaration, target, states `\(n : ℕ\) : n \+ 0 = n`, which is not the signed statement/);
  assert.match(why(PERSON.replace(":= (aux_two n).symm", ":= by sorry")), /it is not a blueprint: the main proof has a sorry of its own/);
  assert.match(why(PERSON.replace(/:= by\n  sorry|:= by sorry/g, ":= by simp")), /it is not a blueprint: no named hole/);
  assert.match(why(`${PERSON}\nabbrev aux_g : ℕ := 2\n`), /its last declaration is not a theorem/);
  assert.match(why("   \n"), /empty/);
});
