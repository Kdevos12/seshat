/-
A Lean sketch of the 31-vertex counterexample to WOWII Conjecture 58.

Vertices: y = 0, u_1..u_26 = 1..26, x_1..x_4 = 27..30.
Edges: the clique on {0..26}, the 4-cycle 27-28-29-30-27, and the bridge 0-27.

Then b = 6, f = 5, l(y) = 2, l(u_i) = 1, l(x_1) = 3, l(x_2) = l(x_3) = l(x_4) = 2,
so sum l = 37, l_avg = 37/31, ceil(b / l_avg) = ceil(186/37) = 6 > 5 = f.

All of it is checked, at `Fin 31` (universe 0). The pinned bench's statement is
universe-polymorphic (`Type*`); upstream formal-conjectures restated the conjecture in June 2026
(#4132) as `¬ ∀ (α : Type) ... [DecidableRel G.Adj] (_hG : G.Connected), ...`, which
`not_conjecture58_upstream_form` below proves directly (checked 2026-12-09 against the pinned
definitions; upstream's own counterexample has 79 vertices, this one 31).
-/
import FormalConjectures.WrittenOnTheWallII.GraphConjecture58

open SimpleGraph

set_option maxHeartbeats 1000000

namespace Conj58Sketch

/-- The raw adjacency: clique on 0..26, bridge 0-27, cycle 27-28-29-30-27. -/
def r (a b : Fin 31) : Prop :=
  (a.val ≤ 26 ∧ b.val ≤ 26) ∨
  (a.val = 0 ∧ b.val = 27) ∨
  (a.val = 27 ∧ b.val = 28) ∨
  (a.val = 28 ∧ b.val = 29) ∨
  (a.val = 29 ∧ b.val = 30) ∨
  (a.val = 30 ∧ b.val = 27)

/-- The adjacency is decidable, so the finite checks can run by `decide`. -/
instance : DecidableRel r := fun a b => by
  unfold r
  infer_instance

/-- The 31-vertex graph. `fromRel` symmetrizes `r` and drops loops. -/
def G : SimpleGraph (Fin 31) := SimpleGraph.fromRel r

instance : DecidableRel G.Adj := by
  unfold G
  infer_instance

lemma adj_clique {a b : Fin 31} (ha : a.val ≤ 26) (hb : b.val ≤ 26) (hne : a ≠ b) : G.Adj a b := by
  show a ≠ b ∧ (r a b ∨ r b a)
  exact ⟨hne, Or.inl (Or.inl ⟨ha, hb⟩)⟩

lemma adj_bridge : G.Adj 0 27 := by simp [G, SimpleGraph.fromRel_adj, r]

lemma adj_cycle_1 : G.Adj 27 28 := by simp [G, SimpleGraph.fromRel_adj, r]

lemma adj_cycle_2 : G.Adj 28 29 := by simp [G, SimpleGraph.fromRel_adj, r]

lemma adj_cycle_3 : G.Adj 29 30 := by simp [G, SimpleGraph.fromRel_adj, r]

lemma adj_cycle_4 : G.Adj 30 27 := by simp [G, SimpleGraph.fromRel_adj, r]

/-- Every vertex is reachable from `y = 0`. -/
lemma reachable_zero (v : Fin 31) : G.Reachable 0 v := by
  fin_cases v
  · exact Reachable.refl 0
  all_goals
    first
    | exact (adj_clique (by decide) (by decide) (by decide)).reachable
    | exact adj_bridge.reachable
    | exact adj_bridge.reachable.trans adj_cycle_1.reachable
    | exact adj_bridge.reachable.trans (adj_cycle_1.reachable.trans adj_cycle_2.reachable)
    | exact adj_bridge.reachable.trans (adj_cycle_1.reachable.trans (adj_cycle_2.reachable.trans adj_cycle_3.reachable))

lemma connected_G : G.Connected where
  preconnected := by
    intro u v
    exact (reachable_zero u).symm.trans (reachable_zero v)
  nonempty := ⟨0⟩

/- ### Generic helpers used to fill the holes -/

private lemma not_bipartite_of_three {β : Type} {H : SimpleGraph β} {a b c : β}
    (hab : H.Adj a b) (hac : H.Adj a c) (hbc : H.Adj b c) : ¬ H.IsBipartite := by
  intro hb
  unfold SimpleGraph.IsBipartite at hb
  obtain ⟨C⟩ := hb
  have h1 : C a ≠ C b := C.valid hab
  have h2 : C a ≠ C c := C.valid hac
  have h3 : C b ≠ C c := C.valid hbc
  exact (by decide : ∀ x y z : Fin 2, x ≠ y → x ≠ z → y ≠ z → False) (C a) (C b) (C c) h1 h2 h3

private lemma not_acyclic_of_three {β : Type} [DecidableEq β] {H : SimpleGraph β} {a b c : β}
    (hab : H.Adj a b) (hac : H.Adj a c) (hbc : H.Adj b c) : ¬ H.IsAcyclic := by
  intro h
  have hclique : H.IsNClique 3 ({a, b, c} : Finset β) := by
    rw [SimpleGraph.is3Clique_triple_iff]
    exact ⟨hab, hac, hbc⟩
  obtain ⟨u, w, hw, _⟩ := SimpleGraph.is3Clique_iff_exists_cycle_length_three.mp ⟨_, hclique⟩
  exact h w hw


private lemma not_acyclic_of_cycle4 (s : Finset (Fin 31))
    (h27 : (27 : Fin 31) ∈ s) (h28 : (28 : Fin 31) ∈ s)
    (h29 : (29 : Fin 31) ∈ s) (h30 : (30 : Fin 31) ∈ s) :
    ¬ (G.induce (s : Set (Fin 31))).IsAcyclic := by
  intro hac
  let v27 : (s : Set (Fin 31)) := ⟨27, h27⟩
  let v28 : (s : Set (Fin 31)) := ⟨28, h28⟩
  let v29 : (s : Set (Fin 31)) := ⟨29, h29⟩
  let v30 : (s : Set (Fin 31)) := ⟨30, h30⟩
  have e12 : (G.induce (s : Set (Fin 31))).Adj v27 v28 := by
    rw [SimpleGraph.induce_adj]; exact adj_cycle_1
  have e13 : (G.induce (s : Set (Fin 31))).Adj v27 v30 := by
    rw [SimpleGraph.induce_adj]; exact adj_cycle_4.symm
  have e32 : (G.induce (s : Set (Fin 31))).Adj v30 v29 := by
    rw [SimpleGraph.induce_adj]; exact adj_cycle_3.symm
  have e21 : (G.induce (s : Set (Fin 31))).Adj v29 v28 := by
    rw [SimpleGraph.induce_adj]; exact adj_cycle_2.symm
  have hbridge := (SimpleGraph.isAcyclic_iff_forall_adj_isBridge.mp hac) e12
  rw [SimpleGraph.isBridge_iff_adj_and_forall_walk_mem_edges] at hbridge
  let p : (G.induce (s : Set (Fin 31))).Walk v27 v28 :=
    Walk.cons e13 (Walk.cons e32 (Walk.cons e21 Walk.nil))
  have hmem : s(v27, v28) ∈ p.edges := hbridge.2 p
  simp only [p, Walk.edges_cons, Walk.edges_nil, List.mem_cons, List.not_mem_nil, or_false,
    Sym2.eq_iff] at hmem
  simp [v27, v28, v29, v30, Subtype.ext_iff, Fin.ext_iff] at hmem

private lemma mem_s_values {x : Fin 31} (hx : x ∈ ({1, 0, 27, 28, 29} : Finset (Fin 31))) :
    x = 1 ∨ x = 0 ∨ x = 27 ∨ x = 28 ∨ x = 29 := by
  simpa using hx

/- ### The combinatorial bounds (the holes of the sketch) -/

/-- A largest induced forest has at most 5 vertices: at most 2 from the clique (3 make a triangle) and,
when all 4 cycle vertices are taken, the 4-cycle remains. -/
lemma forest_card_le_five (s : Finset (Fin 31)) (h : (G.induce (s : Set (Fin 31))).IsAcyclic) :
    s.card ≤ 5 := by
  by_contra hle
  have hge : 6 ≤ s.card := by omega
  let C : Finset (Fin 31) := s.filter (fun v => v.val ≤ 26)
  let X : Finset (Fin 31) := s.filter (fun v => ¬ v.val ≤ 26)
  have hcard : C.card + X.card = s.card := by
    simpa [C, X] using Finset.card_filter_add_card_filter_not (s := s) (p := fun v : Fin 31 => v.val ≤ 26)
  have hXsub : X ⊆ ({27, 28, 29, 30} : Finset (Fin 31)) := by
    intro v hv
    simp only [X, Finset.mem_filter] at hv
    fin_cases v <;> simp_all
  have hXcard : X.card ≤ 4 := by
    calc X.card ≤ ({27, 28, 29, 30} : Finset (Fin 31)).card := Finset.card_le_card hXsub
    _ = 4 := by decide
  by_cases hX4 : X.card = 4
  · have hXeq : X = ({27, 28, 29, 30} : Finset (Fin 31)) :=
      Finset.eq_of_subset_of_card_le hXsub (by rw [hX4]; decide)
    have mem (v : Fin 31) (hv : v ∈ ({27, 28, 29, 30} : Finset (Fin 31))) : v ∈ s := by
      have : v ∈ X := by rw [hXeq]; exact hv
      exact (Finset.mem_filter.mp this).1
    exact not_acyclic_of_cycle4 s
      (mem 27 (by simp)) (mem 28 (by simp)) (mem 29 (by simp)) (mem 30 (by simp)) h
  · have hXle3 : X.card ≤ 3 := by omega
    have hCge3 : 3 ≤ C.card := by omega
    obtain ⟨t, htsub, htcard⟩ := Finset.exists_subset_card_eq hCge3
    obtain ⟨a, b, c, hab, hac, hbc, rfl⟩ := Finset.card_eq_three.mp htcard
    have haC : a ∈ C := htsub (by simp)
    have hbC : b ∈ C := htsub (by simp)
    have hcC : c ∈ C := htsub (by simp)
    have ha : a ∈ s := (Finset.mem_filter.mp haC).1
    have hb : b ∈ s := (Finset.mem_filter.mp hbC).1
    have hc : c ∈ s := (Finset.mem_filter.mp hcC).1
    have ha26 : a.val ≤ 26 := (Finset.mem_filter.mp haC).2
    have hb26 : b.val ≤ 26 := (Finset.mem_filter.mp hbC).2
    have hc26 : c.val ≤ 26 := (Finset.mem_filter.mp hcC).2
    apply not_acyclic_of_three (H := G.induce (s : Set (Fin 31)))
      (a := ⟨a, ha⟩) (b := ⟨b, hb⟩) (c := ⟨c, hc⟩)
    · rw [SimpleGraph.induce_adj]; exact adj_clique ha26 hb26 (by simpa using hab)
    · rw [SimpleGraph.induce_adj]; exact adj_clique ha26 hc26 (by simpa using hac)
    · rw [SimpleGraph.induce_adj]; exact adj_clique hb26 hc26 (by simpa using hbc)
    · exact h

/-- The path `u_1 - y - x_1 - x_2 - x_3` is an induced tree on 5 vertices. -/
private def bipColor (v : Fin 31) : Fin 2 :=
  if v.val = 1 ∨ v.val = 27 ∨ v.val = 29 then 0 else 1

lemma exists_bipartite_six :
    ∃ s : Finset (Fin 31), (G.induce (s : Set (Fin 31))).IsBipartite ∧ s.card = 6 := by
  let s : Finset (Fin 31) := {1, 0, 27, 28, 29, 30}
  have hs : s.card = 6 := by decide
  refine ⟨s, ?_, hs⟩
  change (G.induce (s : Set (Fin 31))).Colorable 2
  refine ⟨SimpleGraph.Coloring.mk (fun w : (s : Set (Fin 31)) => bipColor w.val) ?_⟩
  decide

lemma largest_forest_le_five : G.largestInducedForestSize ≤ 5 := by
  unfold largestInducedForestSize
  apply csSup_le
  · refine ⟨0, ∅, ?_, rfl⟩
    haveI : Subsingleton ↥(↑(∅ : Finset (Fin 31)) : Set (Fin 31)) :=
      ⟨fun a _ => False.elim (by simpa using a.2)⟩
    exact SimpleGraph.IsAcyclic.of_subsingleton
  · rintro n ⟨s, hs, rfl⟩
    exact forest_card_le_five s hs

lemma b_ge_six : 6 ≤ G.b := by
  obtain ⟨s, hs, hcard⟩ := exists_bipartite_six
  have hbdd : BddAbove {n | ∃ t : Finset (Fin 31), (G.induce (t : Set (Fin 31))).IsBipartite ∧ t.card = n} :=
    ⟨31, by rintro n ⟨t, _, rfl⟩; simpa using t.card_le_univ⟩
  have hle : (6 : ℕ) ≤ G.largestInducedBipartiteSubgraphSize := by
    unfold largestInducedBipartiteSubgraphSize
    exact le_csSup hbdd ⟨s, hs, hcard⟩
  have hle' : (6 : ℝ) ≤ (G.largestInducedBipartiteSubgraphSize : ℝ) := by exact_mod_cast hle
  simpa [b] using hle'

private lemma indepNum_eq_card_of_no_edges {V : Type} [Fintype V] [DecidableEq V]
    (H : SimpleGraph V) (hfree : ∀ u v : V, u ≠ v → ¬ H.Adj u v) :
    H.indepNum = Fintype.card V := by
  let t : Finset V := Finset.univ
  have hmax : H.IsMaximumIndepSet t := by
    constructor
    · intro u _ v _ hne
      exact hfree u v hne
    · intro t' _
      simpa using t'.card_le_univ
  have h := H.maximumIndepSet_card_eq_indepNum t hmax
  simpa [t] using h.symm

private lemma neighbor_of_clique_le {i w : Fin 31} (hi : 1 ≤ i.val) (hi' : i.val ≤ 26)
    (h : G.Adj i w) : w.val ≤ 26 := by
  simp only [G, SimpleGraph.fromRel_adj, r] at h
  rcases h with ⟨_, hr | hr⟩ <;>
    rcases hr with ⟨h1, h2⟩ | ⟨h1, h2⟩ | ⟨h1, h2⟩ | ⟨h1, h2⟩ | ⟨h1, h2⟩ | ⟨h1, h2⟩ <;>
    omega

lemma indep_y : G.indepNeighborsCard 0 = 2 := by
  let H := G.induce (G.neighborSet 0)
  let a : ↥(G.neighborSet 0) := ⟨1, by
    rw [SimpleGraph.mem_neighborSet]
    exact adj_clique (by decide) (by decide) (by decide)⟩
  let b : ↥(G.neighborSet 0) := ⟨27, by
    rw [SimpleGraph.mem_neighborSet]; exact adj_bridge⟩
  let t : Finset ↥(G.neighborSet 0) := {a, b}
  have htcard : t.card = 2 := by decide
  have hmax : H.IsMaximumIndepSet t := by
    constructor
    · decide
    · intro t' ht'
      let C : Finset ↥(G.neighborSet 0) := t'.filter (fun w => w.val.val ≤ 26)
      let X : Finset ↥(G.neighborSet 0) := t'.filter (fun w => ¬ w.val.val ≤ 26)
      have hsplit : C.card + X.card = t'.card := by
        simpa [C, X] using Finset.card_filter_add_card_filter_not (s := t')
          (p := fun w : ↥(G.neighborSet 0) => w.val.val ≤ 26)
      have hC : C.card ≤ 1 := by
        rw [Finset.card_le_one]
        intro u hu v hv
        by_contra hne
        have hu26 : u.val.val ≤ 26 := (Finset.mem_filter.mp hu).2
        have hv26 : v.val.val ≤ 26 := (Finset.mem_filter.mp hv).2
        have hadj : H.Adj u v := by
          rw [SimpleGraph.induce_adj]
          exact adj_clique hu26 hv26 (by
            intro hval
            exact hne (Subtype.ext hval))
        exact ht' (show u ∈ (↑t' : Set ↥(G.neighborSet 0)) from (Finset.mem_filter.mp hu).1)
          (show v ∈ (↑t' : Set ↥(G.neighborSet 0)) from (Finset.mem_filter.mp hv).1) hne hadj
      have hX : X.card ≤ 1 := by
        have hsub : X ⊆ ({b} : Finset ↥(G.neighborSet 0)) := by
          intro w hw
          simp only [X, Finset.mem_filter, Finset.mem_singleton] at hw ⊢
          have hadj : G.Adj 0 w.val := w.2
          apply Subtype.ext
          apply Fin.ext
          change w.val.val = 27
          simp only [G, SimpleGraph.fromRel_adj, r] at hadj
          rcases hadj with ⟨_, hr | hr⟩ <;>
            rcases hr with ⟨h1, h2⟩ | ⟨h1, h2⟩ | ⟨h1, h2⟩ | ⟨h1, h2⟩ | ⟨h1, h2⟩ | ⟨h1, h2⟩ <;>
            omega
        calc X.card ≤ ({b} : Finset ↥(G.neighborSet 0)).card := Finset.card_le_card hsub
        _ = 1 := by simp
      omega
  have h := H.maximumIndepSet_card_eq_indepNum t hmax
  rw [htcard] at h
  change H.indepNum = 2
  exact h.symm

/-- `l(u_i) = 1`: the neighbourhood of `u_i` is a clique. -/
lemma indep_u (i : Fin 31) (hi : 1 ≤ i.val) (hi' : i.val ≤ 26) : G.indepNeighborsCard i = 1 := by
  let H := G.induce (G.neighborSet i)
  let a : ↥(G.neighborSet i) := ⟨0, by
    rw [SimpleGraph.mem_neighborSet]
    exact adj_clique hi' (by decide) (by omega)⟩
  let t : Finset ↥(G.neighborSet i) := {a}
  have htcard : t.card = 1 := by simp [t]
  have hmax : H.IsMaximumIndepSet t := by
    constructor
    · simp [t]
    · intro t' ht'
      have hle : t'.card ≤ 1 := by
        rw [Finset.card_le_one]
        intro u hu v hv
        by_contra hne
        have hu26 : u.val.val ≤ 26 := neighbor_of_clique_le hi hi' u.2
        have hv26 : v.val.val ≤ 26 := neighbor_of_clique_le hi hi' v.2
        have hadj : H.Adj u v := by
          rw [SimpleGraph.induce_adj]
          exact adj_clique hu26 hv26 (by
            intro hval
            exact hne (Subtype.ext hval))
        exact ht' hu hv hne hadj
      simpa [t] using hle
  have h := H.maximumIndepSet_card_eq_indepNum t hmax
  rw [htcard] at h
  change H.indepNum = 1
  exact h.symm

/-- `l(x_1) = 3`: its neighbours `{y, x_2, x_4}` are pairwise non-adjacent. -/
lemma indep_x1 : G.indepNeighborsCard 27 = 3 := by
  let H := G.induce (G.neighborSet 27)
  have hfree : ∀ u v : ↥(G.neighborSet 27), u ≠ v → ¬ H.Adj u v := by decide
  have h := indepNum_eq_card_of_no_edges H hfree
  change H.indepNum = 3
  rw [h]
  decide

lemma indep_x2 : G.indepNeighborsCard 28 = 2 := by
  let H := G.induce (G.neighborSet 28)
  have hfree : ∀ u w : ↥(G.neighborSet 28), u ≠ w → ¬ H.Adj u w := by decide
  have h := indepNum_eq_card_of_no_edges H hfree
  change H.indepNum = 2
  rw [h]
  decide

/-- `l(x_3) = 2`: its neighbours `{x_2, x_4}` are non-adjacent. -/
lemma indep_x3 : G.indepNeighborsCard 29 = 2 := by
  let H := G.induce (G.neighborSet 29)
  have hfree : ∀ u w : ↥(G.neighborSet 29), u ≠ w → ¬ H.Adj u w := by decide
  have h := indepNum_eq_card_of_no_edges H hfree
  change H.indepNum = 2
  rw [h]
  decide

/-- `l(x_4) = 2`: its neighbours `{x_3, x_1}` are non-adjacent. -/
lemma indep_x4 : G.indepNeighborsCard 30 = 2 := by
  let H := G.induce (G.neighborSet 30)
  have hfree : ∀ u w : ↥(G.neighborSet 30), u ≠ w → ¬ H.Adj u w := by decide
  have h := indepNum_eq_card_of_no_edges H hfree
  change H.indepNum = 2
  rw [h]
  decide

/-- The intended value of `l` at each vertex. -/
def lval (v : Fin 31) : ℕ :=
  if v.val = 0 then 2 else if v.val = 27 then 3 else if 28 ≤ v.val then 2 else 1

lemma indep_eq_lval (v : Fin 31) : G.indepNeighborsCard v = lval v := by
  fin_cases v <;> dsimp only
  · simpa [lval] using indep_y
  · simpa [lval] using indep_u _ (by norm_num) (by norm_num)
  · simpa [lval] using indep_u _ (by norm_num) (by norm_num)
  · simpa [lval] using indep_u _ (by norm_num) (by norm_num)
  · simpa [lval] using indep_u _ (by norm_num) (by norm_num)
  · simpa [lval] using indep_u _ (by norm_num) (by norm_num)
  · simpa [lval] using indep_u _ (by norm_num) (by norm_num)
  · simpa [lval] using indep_u _ (by norm_num) (by norm_num)
  · simpa [lval] using indep_u _ (by norm_num) (by norm_num)
  · simpa [lval] using indep_u _ (by norm_num) (by norm_num)
  · simpa [lval] using indep_u _ (by norm_num) (by norm_num)
  · simpa [lval] using indep_u _ (by norm_num) (by norm_num)
  · simpa [lval] using indep_u _ (by norm_num) (by norm_num)
  · simpa [lval] using indep_u _ (by norm_num) (by norm_num)
  · simpa [lval] using indep_u _ (by norm_num) (by norm_num)
  · simpa [lval] using indep_u _ (by norm_num) (by norm_num)
  · simpa [lval] using indep_u _ (by norm_num) (by norm_num)
  · simpa [lval] using indep_u _ (by norm_num) (by norm_num)
  · simpa [lval] using indep_u _ (by norm_num) (by norm_num)
  · simpa [lval] using indep_u _ (by norm_num) (by norm_num)
  · simpa [lval] using indep_u _ (by norm_num) (by norm_num)
  · simpa [lval] using indep_u _ (by norm_num) (by norm_num)
  · simpa [lval] using indep_u _ (by norm_num) (by norm_num)
  · simpa [lval] using indep_u _ (by norm_num) (by norm_num)
  · simpa [lval] using indep_u _ (by norm_num) (by norm_num)
  · simpa [lval] using indep_u _ (by norm_num) (by norm_num)
  · simpa [lval] using indep_u _ (by norm_num) (by norm_num)
  · simpa [lval] using indep_x1
  · simpa [lval] using indep_x2
  · simpa [lval] using indep_x3
  · simpa [lval] using indep_x4

lemma sum_l_eq_37 : (∑ v : Fin 31, G.indepNeighbors v) = 37 := by
  have h : (∑ v : Fin 31, lval v) = 37 := by decide
  calc
    (∑ v : Fin 31, G.indepNeighbors v) = ∑ v : Fin 31, (lval v : ℝ) := by
      simp [indepNeighbors, indep_eq_lval]
    _ = ((∑ v : Fin 31, lval v : ℕ) : ℝ) := by push_cast; rfl
    _ = 37 := by rw [h]; norm_num

lemma l_avg_eq : G.l_avg = 37 / 31 := by
  unfold l_avg averageIndepNeighbors
  rw [sum_l_eq_37]
  norm_num

/- ### The refutation -/

/-- The inequality fails on this graph: `ceil(6 / (37/31)) = 6 > 5`. -/
theorem inequality_fails :
    ¬ (Nat.ceil (G.b / G.l_avg) ≤ G.largestInducedForestSize) := by
  rw [l_avg_eq]
  have hratio : (5 : ℝ) < G.b / (37 / 31) := by
    have hb := b_ge_six
    have hb' : (6 : ℝ) ≤ G.b := by exact_mod_cast hb
    nlinarith
  have hceil : (5 : ℕ) < Nat.ceil (G.b / (37 / 31)) := by
    rw [Nat.lt_ceil]
    exact hratio
  have hf := largest_forest_le_five
  omega

/-- Conjecture 58 fails on this 31-vertex graph, hence its universal form is false. -/
theorem not_conjecture58 :
    ¬ (∀ {α : Type} [Fintype α] [DecidableEq α] [Nontrivial α] (G : SimpleGraph α),
        G.Connected → Nat.ceil (G.b / G.l_avg) ≤ G.largestInducedForestSize) := by
  intro h
  exact inequality_fails (h G connected_G)









/-- The conjecture in the form upstream formal-conjectures states it since June 2026 (#4132). -/
theorem not_conjecture58_upstream_form :
    ¬ ∀ (α : Type) [Fintype α] [DecidableEq α] [Nontrivial α]
      (G : SimpleGraph α) [DecidableRel G.Adj] (_hG : G.Connected),
      Nat.ceil (G.b / G.l_avg) ≤ G.largestInducedForestSize := by
  intro h
  exact inequality_fails (h (Fin 31) G connected_G)

end Conj58Sketch
