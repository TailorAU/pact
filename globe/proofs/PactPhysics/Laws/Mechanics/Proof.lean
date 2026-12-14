import PactPhysics.Laws.Mechanics.Challenge

/-!
# Law 3 — Solid, Structural & Geotech Mechanics Proofs (`PactPhysics.Laws.Mechanics.Proof`)

Machine-checked Lean 4 proofs discharging every theorem specification declared in
`PactPhysics.Laws.Mechanics.Challenge`. Zero `sorry`, zero `native_decide`, standard axioms only.
-/

namespace PactPhysics.Laws.Mechanics

open PactSolarPhysics.Foundation
open PactPhysics.Foundation

private theorem sq_nonneg_rat (x : Rat) : 0 ≤ x * x := by
  rcases @Rat.le_total 0 x with hx | hx
  · exact Rat.mul_nonneg hx hx
  · have h : 0 ≤ -x := by grind
    have h2 : 0 ≤ (-x) * (-x) := Rat.mul_nonneg h h
    grind

private theorem inv_lt_inv_pos {a b : Rat} (ha : 0 < a) (hab : a < b) : b⁻¹ < a⁻¹ := by
  have hb : 0 < b := by grind
  have ha_ne : a ≠ 0 := by grind
  have hb_ne : b ≠ 0 := by grind
  have hainv : 0 < a⁻¹ := (Rat.inv_pos).mpr ha
  have hbinv : 0 < b⁻¹ := (Rat.inv_pos).mpr hb
  have h1 : a * b⁻¹ < b * b⁻¹ := by
    have hd : 0 < (b - a) * b⁻¹ := Rat.mul_pos (by grind) hbinv
    grind
  rw [Rat.mul_inv_cancel b hb_ne] at h1
  have h2 : a⁻¹ * (a * b⁻¹) < a⁻¹ * 1 := by
    have hd : 0 < a⁻¹ * (1 - a * b⁻¹) := Rat.mul_pos hainv (by grind)
    grind
  have h3 : a⁻¹ * (a * b⁻¹) = (a * a⁻¹) * b⁻¹ := by grind
  rw [h3, Rat.mul_inv_cancel a ha_ne] at h2
  grind

private theorem sumMoments_shift (forces : List PointForce) (p0 : Vec3R) :
    sumMomentsAbout p0 forces =
      Vec3R.sub (sumMomentsAbout Vec3R.zero forces) (Vec3R.cross p0 (sumForces forces)) := by
  induction forces with
  | nil =>
    cases p0
    unfold sumMomentsAbout sumForces Vec3R.zero Vec3R.sub Vec3R.cross
    congr 1 <;> grind
  | cons pf rest ih =>
    unfold sumMomentsAbout sumForces
    rw [ih]
    cases pf with | mk r F =>
    cases r; cases F; cases p0
    unfold Vec3R.zero Vec3R.add Vec3R.sub Vec3R.cross
    dsimp only
    congr 1 <;> grind

theorem static_equilibrium_force_moment : static_equilibrium_force_moment_spec := by
  constructor
  · exact sumMoments_shift
  · intro forces hF hM p0
    rw [sumMoments_shift forces p0, hF, hM]
    cases p0
    unfold Vec3R.zero Vec3R.sub Vec3R.cross
    congr 1 <;> grind

theorem euler_buckling_certified_interval : euler_buckling_certified_interval_spec := by
  refine ⟨?_, ?_, ?_⟩
  · intro I_E I_I I_L hL piVal E I L hpi hE hI hLmem
    unfold eulerBucklingInterval eulerBucklingLoad
    have hnum : QInterval.mem (QInterval.mul (QInterval.mul (QInterval.sq pi_iv) I_E) I_I)
        (piVal * piVal * E * I) :=
      QInterval.mem_mul (QInterval.mem_mul (QInterval.mem_sq hpi) hE) hI
    have hden : QInterval.mem (QInterval.sq I_L) (L * L) :=
      QInterval.mem_sq hLmem
    exact QInterval.mem_div hL hnum hden
  · intro piVal E I L1 L2 hpi hE hI hL1 hlt
    unfold eulerBucklingLoad
    have hnum : 0 < piVal * piVal * E * I :=
      Rat.mul_pos (Rat.mul_pos (Rat.mul_pos hpi hpi) hE) hI
    have hL1sq : 0 < L1 * L1 := Rat.mul_pos hL1 hL1
    have hsq_lt : L1 * L1 < L2 * L2 := by
      have hd : 0 < (L2 - L1) * (L1 + L2) := Rat.mul_pos (by grind) (by grind)
      grind
    have hinv := inv_lt_inv_pos hL1sq hsq_lt
    rw [Rat.div_def, Rat.div_def]
    have hd : 0 < (piVal * piVal * E * I) * ((L1 * L1)⁻¹ - (L2 * L2)⁻¹) :=
      Rat.mul_pos hnum (by grind)
    grind
  · intro piVal E I L hL
    unfold eulerBucklingLoad
    have hL2_ne : L * L ≠ 0 := by
      intro h0
      have hpos : L ≠ 0 → 0 < L * L := by
        intro hne
        rcases @Rat.le_total 0 L with h | h
        · exact Rat.mul_pos (by grind) (by grind)
        · have hneg : 0 < -L := by grind
          have hp := Rat.mul_pos hneg hneg
          grind
      have := hpos hL
      grind
    have h4_ne : (4 : Rat) ≠ 0 := by grind
    have h4L2_ne : (2 * L) * (2 * L) ≠ 0 := by
      have heq : (2 * L) * (2 * L) = 4 * (L * L) := by grind
      rw [heq]
      intro h0
      have hinv4 : (4 : Rat)⁻¹ * (4 * (L * L)) = 0 := by rw [h0]; grind
      have hre : (4 : Rat)⁻¹ * (4 * (L * L)) = ((4 : Rat)⁻¹ * 4) * (L * L) := by grind
      rw [hre, Rat.inv_mul_cancel 4 h4_ne] at hinv4
      grind
    -- Prove ((2*L)*(2*L))⁻¹ = (L*L)⁻¹ * 4⁻¹
    have hinv_eq : ((2 * L) * (2 * L))⁻¹ = (L * L)⁻¹ * (4 : Rat)⁻¹ := by
      have hprod : ((2 * L) * (2 * L)) * ((L * L)⁻¹ * (4 : Rat)⁻¹) = 1 := by
        have hre : ((2 * L) * (2 * L)) * ((L * L)⁻¹ * (4 : Rat)⁻¹) =
            ((L * L) * (L * L)⁻¹) * (4 * (4 : Rat)⁻¹) := by grind
        rw [hre, Rat.mul_inv_cancel _ hL2_ne, Rat.mul_inv_cancel 4 h4_ne]
        grind
      have hleft : ((2 * L) * (2 * L))⁻¹ * (((2 * L) * (2 * L)) * ((L * L)⁻¹ * (4 : Rat)⁻¹)) =
          ((2 * L) * (2 * L))⁻¹ * 1 := by rw [hprod]
      have hre2 : ((2 * L) * (2 * L))⁻¹ * (((2 * L) * (2 * L)) * ((L * L)⁻¹ * (4 : Rat)⁻¹)) =
          (((2 * L) * (2 * L))⁻¹ * ((2 * L) * (2 * L))) * ((L * L)⁻¹ * (4 : Rat)⁻¹) := by grind
      rw [hre2, Rat.inv_mul_cancel _ h4L2_ne] at hleft
      grind
    rw [Rat.div_def, Rat.div_def, Rat.div_def, hinv_eq]
    grind

theorem von_mises_yield_margin : von_mises_yield_margin_spec := by
  refine ⟨?_, ?_, ?_⟩
  · intro s1 s2 s3
    unfold vonMisesSq
    have h1 := sq_nonneg_rat (s1 - s2)
    have h2 := sq_nonneg_rat (s2 - s3)
    have h3 := sq_nonneg_rat (s3 - s1)
    grind
  · intro s1 s2 s3 p
    unfold vonMisesSq
    grind
  · intro s1 s2 s3 sy fos hsy hfos hvm
    have hfos_pos : 0 < fos := by grind
    have hfos_inv_pos : 0 < fos⁻¹ := (Rat.inv_pos).mpr hfos_pos
    have hfos_inv_le_1 : fos⁻¹ ≤ 1 := by
      have h1 : 1 * fos⁻¹ ≤ fos * fos⁻¹ := Rat.mul_le_mul_of_nonneg_right hfos (by grind)
      rw [Rat.mul_inv_cancel fos (by grind)] at h1
      grind
    have hdiv_le : sy / fos ≤ sy := by
      rw [Rat.div_def]
      have h1 : sy * fos⁻¹ ≤ sy * 1 := Rat.mul_le_mul_of_nonneg_left hfos_inv_le_1 (by grind)
      grind
    have hdiv_nonneg : 0 ≤ sy / fos := by
      rw [Rat.div_def]
      exact Rat.mul_nonneg (by grind) (by grind)
    have hsq_le : (sy / fos) * (sy / fos) ≤ sy * sy := by
      have h1 : (sy / fos) * (sy / fos) ≤ (sy / fos) * sy :=
        Rat.mul_le_mul_of_nonneg_left hdiv_le hdiv_nonneg
      have h2 : (sy / fos) * sy ≤ sy * sy :=
        Rat.mul_le_mul_of_nonneg_right hdiv_le (by grind)
      exact Rat.le_trans h1 h2
    exact Rat.le_trans hvm hsq_le

theorem rankine_active_earth_pressure : rankine_active_earth_pressure_spec := by
  have hmono : ∀ s1 s2 : Rat, 0 ≤ s1 → s1 < s2 → rankineKa s2 < rankineKa s1 := by
    intro s1 s2 hs1 hlt
    unfold rankineKa
    have hd1 : 0 < 1 + s1 := by grind
    have hd2 : 0 < 1 + s2 := by grind
    have hd1_ne : 1 + s1 ≠ 0 := by grind
    have hd2_ne : 1 + s2 ≠ 0 := by grind
    have hinv1 : 0 < (1 + s1)⁻¹ := (Rat.inv_pos).mpr hd1
    have hinv2 : 0 < (1 + s2)⁻¹ := (Rat.inv_pos).mpr hd2
    -- rankineKa s = 2/(1+s) - 1
    have hform : ∀ s : Rat, 1 + s ≠ 0 → (1 - s) / (1 + s) = 2 * (1 + s)⁻¹ - 1 := by
      intro s hne
      rw [Rat.div_def]
      have hre : (1 - s) * (1 + s)⁻¹ = (2 - (1 + s)) * (1 + s)⁻¹ := by grind
      rw [hre]
      have hre2 : (2 - (1 + s)) * (1 + s)⁻¹ = 2 * (1 + s)⁻¹ - (1 + s) * (1 + s)⁻¹ := by grind
      rw [hre2, Rat.mul_inv_cancel (1 + s) hne]
    rw [hform s1 hd1_ne, hform s2 hd2_ne]
    have hinv_lt := inv_lt_inv_pos hd1 (by grind : 1 + s1 < 1 + s2)
    grind
  refine ⟨hmono, ?_, ?_⟩
  · intro s hlo hhi
    have hka_lo : rankineKa (3 / 5) = 1 / 4 := by unfold rankineKa; grind
    have hka_hi : rankineKa (1 / 3) = 1 / 2 := by unfold rankineKa; grind
    constructor
    · rw [← hka_lo]
      by_cases hlt : s < 3 / 5
      · exact Rat.le_of_lt (hmono s (3 / 5) (by grind) hlt)
      · have heq : s = 3 / 5 := by grind
        rw [heq]; exact Rat.le_refl
    · rw [← hka_hi]
      by_cases hlt : 1 / 3 < s
      · exact Rat.le_of_lt (hmono (1 / 3) s (by grind) hlt)
      · have heq : s = 1 / 3 := by grind
        rw [heq]; exact Rat.le_refl
  · unfold rankineKa; grind

theorem joukowsky_water_hammer_surge : joukowsky_water_hammer_surge_spec := by
  intro I_rho I_a I_dv P_static P_mawp rho a dv hrho0 ha0 hdv0 hrho ha hdv hmargin
  unfold QInterval.mem Interval.contains at hrho ha hdv
  unfold joukowskySurge at hmargin ⊢
  have h1 : rho * a ≤ I_rho.hi * I_a.hi := by
    have ha1 : rho * a ≤ I_rho.hi * a := Rat.mul_le_mul_of_nonneg_right hrho.2 (by grind)
    have ha2 : I_rho.hi * a ≤ I_rho.hi * I_a.hi := Rat.mul_le_mul_of_nonneg_left ha.2 (by grind)
    exact Rat.le_trans ha1 ha2
  have h2 : (rho * a) * dv ≤ (I_rho.hi * I_a.hi) * I_dv.hi := by
    have hb1 : (rho * a) * dv ≤ (I_rho.hi * I_a.hi) * dv :=
      Rat.mul_le_mul_of_nonneg_right h1 (by grind)
    have hb2 : (I_rho.hi * I_a.hi) * dv ≤ (I_rho.hi * I_a.hi) * I_dv.hi :=
      Rat.mul_le_mul_of_nonneg_left hdv.2 (Rat.mul_nonneg (by grind) (by grind))
    exact Rat.le_trans hb1 hb2
  grind

end PactPhysics.Laws.Mechanics
