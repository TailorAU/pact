/-!
# Sound Rational Interval Arithmetic (`PactSolarPhysics.Foundation.Interval`)

Certified closed rational intervals `[lo, hi]` with `lo ≤ hi` and machine-checked
containment soundness theorems for addition, negation, subtraction, multiplication,
positive inversion, division, and tight squaring.

Pure Lean 4.36 stdlib — zero Mathlib dependencies, zero custom axioms.
-/

namespace PactSolarPhysics.Foundation

/-- A closed rational interval `[lo, hi]` with a kernel-checked proof that `lo ≤ hi`. -/
structure Interval where
  lo : Rat
  hi : Rat
  valid : lo ≤ hi
  deriving DecidableEq, Repr

namespace Interval

/-- Containment predicate: `x` lies inside `[I.lo, I.hi]`. -/
def contains (I : Interval) (x : Rat) : Prop :=
  I.lo ≤ x ∧ x ≤ I.hi

instance : Membership Rat Interval where
  mem I x := I.contains x

/-- Subset relation: every point of `A` lies inside `B`. -/
def subset (A B : Interval) : Prop :=
  B.lo ≤ A.lo ∧ A.hi ≤ B.hi

theorem mem_of_subset {A B : Interval} {x : Rat} (hsub : A.subset B) (hx : A.contains x) :
    B.contains x := by
  unfold subset at hsub
  unfold contains at hx ⊢
  grind

/-- Exact degenerate point interval `[x, x]`. -/
def point (x : Rat) : Interval :=
  ⟨x, x, Rat.le_refl⟩

theorem mem_point (x : Rat) : (point x).contains x := by
  exact ⟨Rat.le_refl, Rat.le_refl⟩

/-- Width of an interval `hi - lo`. -/
def width (I : Interval) : Rat :=
  I.hi - I.lo

theorem width_nonneg (I : Interval) : 0 ≤ I.width := by
  unfold width
  have h := I.valid
  grind

/-- Interval addition `[a_lo + b_lo, a_hi + b_hi]`. -/
def add (A B : Interval) : Interval :=
  ⟨A.lo + B.lo, A.hi + B.hi, by
    have ha := A.valid
    have hb := B.valid
    grind⟩

theorem mem_add {A B : Interval} {x y : Rat} (hx : A.contains x) (hy : B.contains y) :
    (add A B).contains (x + y) := by
  unfold contains at hx hy ⊢
  unfold add
  grind

/-- Interval negation `[-hi, -lo]`. -/
def neg (A : Interval) : Interval :=
  ⟨-A.hi, -A.lo, by
    have ha := A.valid
    grind⟩

theorem mem_neg {A : Interval} {x : Rat} (hx : A.contains x) :
    (neg A).contains (-x) := by
  unfold contains at hx ⊢
  unfold neg
  grind

/-- Interval subtraction `[a_lo - b_hi, a_hi - b_lo]`. -/
def sub (A B : Interval) : Interval :=
  ⟨A.lo - B.hi, A.hi - B.lo, by
    have ha := A.valid
    have hb := B.valid
    grind⟩

theorem mem_sub {A B : Interval} {x y : Rat} (hx : A.contains x) (hy : B.contains y) :
    (sub A B).contains (x - y) := by
  unfold contains at hx hy ⊢
  unfold sub
  grind

private def min4 (a b c d : Rat) : Rat :=
  min (min a b) (min c d)

private def max4 (a b c d : Rat) : Rat :=
  max (max a b) (max c d)

private theorem min4_le_1 (a b c d : Rat) : min4 a b c d ≤ a := by
  unfold min4; simp only [Rat.min_def]; split <;> split <;> grind

private theorem min4_le_2 (a b c d : Rat) : min4 a b c d ≤ b := by
  unfold min4; simp only [Rat.min_def]; split <;> split <;> grind

private theorem min4_le_3 (a b c d : Rat) : min4 a b c d ≤ c := by
  unfold min4; simp only [Rat.min_def]; split <;> split <;> grind

private theorem min4_le_4 (a b c d : Rat) : min4 a b c d ≤ d := by
  unfold min4; simp only [Rat.min_def]; split <;> split <;> grind

private theorem le_max4_1 (a b c d : Rat) : a ≤ max4 a b c d := by
  unfold max4; simp only [Rat.max_def]; split <;> split <;> grind

private theorem le_max4_2 (a b c d : Rat) : b ≤ max4 a b c d := by
  unfold max4; simp only [Rat.max_def]; split <;> split <;> grind

private theorem le_max4_3 (a b c d : Rat) : c ≤ max4 a b c d := by
  unfold max4; simp only [Rat.max_def]; split <;> split <;> grind

private theorem le_max4_4 (a b c d : Rat) : d ≤ max4 a b c d := by
  unfold max4; simp only [Rat.max_def]; split <;> split <;> grind

private theorem min4_le_max4 (a b c d : Rat) : min4 a b c d ≤ max4 a b c d :=
  Rat.le_trans (min4_le_1 a b c d) (le_max4_1 a b c d)

/-- Interval multiplication taking the exact envelope of the four endpoint products. -/
def mul (A B : Interval) : Interval :=
  let p1 := A.lo * B.lo
  let p2 := A.lo * B.hi
  let p3 := A.hi * B.lo
  let p4 := A.hi * B.hi
  ⟨min4 p1 p2 p3 p4, max4 p1 p2 p3 p4, min4_le_max4 p1 p2 p3 p4⟩

private theorem mul_le_of_nonpos_left {x y c : Rat} (hxy : x ≤ y) (hc : c ≤ 0) :
    c * y ≤ c * x := by
  have h1 : 0 ≤ -c := by grind
  have h2 : (-c) * x ≤ (-c) * y := Rat.mul_le_mul_of_nonneg_left hxy h1
  grind

private theorem mul_le_of_nonpos_right {x y c : Rat} (hxy : x ≤ y) (hc : c ≤ 0) :
    y * c ≤ x * c := by
  have h1 : 0 ≤ -c := by grind
  have h2 : x * (-c) ≤ y * (-c) := Rat.mul_le_mul_of_nonneg_right hxy h1
  grind

/-- Soundness of interval multiplication: if `x ∈ A` and `y ∈ B`, then `x * y ∈ A.mul B`. -/
theorem mem_mul {A B : Interval} {x y : Rat} (hx : A.contains x) (hy : B.contains y) :
    (mul A B).contains (x * y) := by
  unfold contains at hx hy
  rcases hx with ⟨hlo_x, hx_hi⟩
  rcases hy with ⟨hlo_y, hy_hi⟩
  -- For fixed x, y ↦ x * y is monotone so x * y lies between x * B.lo and x * B.hi.
  -- Then for fixed endpoint b ∈ {B.lo, B.hi}, x ↦ x * b lies between A.lo * b and A.hi * b.
  have h_min_lo : min4 (A.lo * B.lo) (A.lo * B.hi) (A.hi * B.lo) (A.hi * B.hi) ≤ x * B.lo := by
    rcases @Rat.le_total 0 B.lo with hb | hb
    · exact Rat.le_trans (min4_le_1 _ _ _ _) (Rat.mul_le_mul_of_nonneg_right hlo_x hb)
    · exact Rat.le_trans (min4_le_3 _ _ _ _) (mul_le_of_nonpos_right hx_hi hb)
  have h_min_hi : min4 (A.lo * B.lo) (A.lo * B.hi) (A.hi * B.lo) (A.hi * B.hi) ≤ x * B.hi := by
    rcases @Rat.le_total 0 B.hi with hb | hb
    · exact Rat.le_trans (min4_le_2 _ _ _ _) (Rat.mul_le_mul_of_nonneg_right hlo_x hb)
    · exact Rat.le_trans (min4_le_4 _ _ _ _) (mul_le_of_nonpos_right hx_hi hb)
  have h_max_lo : x * B.lo ≤ max4 (A.lo * B.lo) (A.lo * B.hi) (A.hi * B.lo) (A.hi * B.hi) := by
    rcases @Rat.le_total 0 B.lo with hb | hb
    · exact Rat.le_trans (Rat.mul_le_mul_of_nonneg_right hx_hi hb) (le_max4_3 _ _ _ _)
    · exact Rat.le_trans (mul_le_of_nonpos_right hlo_x hb) (le_max4_1 _ _ _ _)
  have h_max_hi : x * B.hi ≤ max4 (A.lo * B.lo) (A.lo * B.hi) (A.hi * B.lo) (A.hi * B.hi) := by
    rcases @Rat.le_total 0 B.hi with hb | hb
    · exact Rat.le_trans (Rat.mul_le_mul_of_nonneg_right hx_hi hb) (le_max4_4 _ _ _ _)
    · exact Rat.le_trans (mul_le_of_nonpos_right hlo_x hb) (le_max4_2 _ _ _ _)
  unfold mul contains
  dsimp only
  constructor
  · rcases @Rat.le_total 0 x with hx0 | hx0
    · exact Rat.le_trans h_min_lo (Rat.mul_le_mul_of_nonneg_left hlo_y hx0)
    · exact Rat.le_trans h_min_hi (mul_le_of_nonpos_left hy_hi hx0)
  · rcases @Rat.le_total 0 x with hx0 | hx0
    · exact Rat.le_trans (Rat.mul_le_mul_of_nonneg_left hy_hi hx0) h_max_hi
    · exact Rat.le_trans (mul_le_of_nonpos_left hlo_y hx0) h_max_lo

private theorem inv_le_inv_of_pos {a b : Rat} (ha : 0 < a) (hab : a ≤ b) : b⁻¹ ≤ a⁻¹ := by
  have hb : 0 < b := by grind
  have ha_ne : a ≠ 0 := by grind
  have hb_ne : b ≠ 0 := by grind
  have hainv : 0 < a⁻¹ := (Rat.inv_pos).mpr ha
  have hbinv : 0 < b⁻¹ := (Rat.inv_pos).mpr hb
  have h1 : a * b⁻¹ ≤ b * b⁻¹ := Rat.mul_le_mul_of_nonneg_right hab (by grind)
  rw [Rat.mul_inv_cancel b hb_ne] at h1
  have h2 : a⁻¹ * (a * b⁻¹) ≤ a⁻¹ * 1 := Rat.mul_le_mul_of_nonneg_left h1 (by grind)
  have h3 : a⁻¹ * (a * b⁻¹) = (a * a⁻¹) * b⁻¹ := by grind
  rw [h3, Rat.mul_inv_cancel a ha_ne] at h2
  grind

/-- Reciprocal of a strictly positive interval `[1 / hi, 1 / lo]`. -/
def invPos (B : Interval) (hpos : 0 < B.lo) : Interval :=
  ⟨B.hi⁻¹, B.lo⁻¹, inv_le_inv_of_pos hpos B.valid⟩

theorem mem_invPos {B : Interval} (hpos : 0 < B.lo) {y : Rat} (hy : B.contains y) :
    (invPos B hpos).contains y⁻¹ := by
  unfold contains at hy ⊢
  unfold invPos
  rcases hy with ⟨hlo, hhi⟩
  have hy_pos : 0 < y := by grind
  exact ⟨inv_le_inv_of_pos hy_pos hhi, inv_le_inv_of_pos hpos hlo⟩

/-- Interval division by a strictly positive interval `A / B := A * B⁻¹`. -/
def div (A B : Interval) (hpos : 0 < B.lo) : Interval :=
  mul A (invPos B hpos)

theorem mem_div {A B : Interval} (hpos : 0 < B.lo) {x y : Rat}
    (hx : A.contains x) (hy : B.contains y) :
    (div A B hpos).contains (x / y) := by
  rw [Rat.div_def]
  exact mem_mul hx (mem_invPos hpos hy)

private theorem sq_nonneg (x : Rat) : 0 ≤ x * x := by
  rcases @Rat.le_total 0 x with hx | hx
  · exact Rat.mul_nonneg hx hx
  · have h : 0 ≤ -x := by grind
    have h2 : 0 ≤ (-x) * (-x) := Rat.mul_nonneg h h
    grind

private theorem sq_le_sq_of_nonneg {x y : Rat} (hx : 0 ≤ x) (hxy : x ≤ y) : x * x ≤ y * y := by
  have hy : 0 ≤ y := by grind
  have h1 : x * x ≤ x * y := Rat.mul_le_mul_of_nonneg_left hxy hx
  have h2 : x * y ≤ y * y := Rat.mul_le_mul_of_nonneg_right hxy hy
  exact Rat.le_trans h1 h2

/-- Tight interval squaring exploiting `x² ≥ 0` when `0 ∈ A`. -/
def sq (A : Interval) : Interval :=
  if h1 : 0 ≤ A.lo then
    ⟨A.lo * A.lo, A.hi * A.hi, sq_le_sq_of_nonneg h1 A.valid⟩
  else if h2 : A.hi ≤ 0 then
    ⟨A.hi * A.hi, A.lo * A.lo, by
      have hneg_hi : 0 ≤ -A.hi := by grind
      have hneg_le : -A.hi ≤ -A.lo := by
        have hv := A.valid
        grind
      have hsq := sq_le_sq_of_nonneg hneg_hi hneg_le
      grind⟩
  else
    ⟨0, max (A.lo * A.lo) (A.hi * A.hi), by
      have h0 := sq_nonneg A.lo
      simp only [Rat.max_def]
      split <;> grind⟩

/-- Soundness of tight interval squaring: if `x ∈ A`, then `x * x ∈ A.sq`. -/
theorem mem_sq {A : Interval} {x : Rat} (hx : A.contains x) :
    (sq A).contains (x * x) := by
  unfold contains at hx
  rcases hx with ⟨hlo, hhi⟩
  unfold sq
  split
  · rename_i h1
    unfold contains
    have hx0 : 0 ≤ x := by grind
    exact ⟨sq_le_sq_of_nonneg h1 hlo, sq_le_sq_of_nonneg hx0 hhi⟩
  · split
    · rename_i _ h2
      unfold contains
      have hnhi : 0 ≤ -A.hi := by grind
      have hnx : 0 ≤ -x := by grind
      have h_le1 : -A.hi ≤ -x := by grind
      have h_le2 : -x ≤ -A.lo := by grind
      have s1 := sq_le_sq_of_nonneg hnhi h_le1
      have s2 := sq_le_sq_of_nonneg hnx h_le2
      constructor <;> grind
    · unfold contains
      constructor
      · exact sq_nonneg x
      · simp only [Rat.max_def]
        rcases @Rat.le_total 0 x with hx0 | hx0
        · have hxx : x * x ≤ A.hi * A.hi := sq_le_sq_of_nonneg hx0 hhi
          split <;> grind
        · have hnx : 0 ≤ -x := by grind
          have hnx_le : -x ≤ -A.lo := by grind
          have hxx : (-x) * (-x) ≤ (-A.lo) * (-A.lo) := sq_le_sq_of_nonneg hnx hnx_le
          split <;> grind

end Interval

end PactSolarPhysics.Foundation
