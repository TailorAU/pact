import PactPhysics.Laws.Thermo.Challenge

/-!
# Law 2 — Thermodynamics & Heat Transfer Proofs (`PactPhysics.Laws.Thermo.Proof`)

Machine-checked Lean 4 proofs discharging every theorem specification declared in
`PactPhysics.Laws.Thermo.Challenge`. Zero `sorry`, zero `native_decide`, standard axioms only.
-/

namespace PactPhysics.Laws.Thermo

open PactPhysics.Foundation

private theorem inv_lt_inv_of_pos {a b : Rat} (ha : 0 < a) (hab : a < b) : b⁻¹ < a⁻¹ := by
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

private theorem sq_lt_sq_of_nonneg {a b : Rat} (ha : 0 ≤ a) (hab : a < b) : a * a < b * b := by
  have hsum : 0 < a + b := by grind
  have hdiff : 0 < b - a := by grind
  have hprod : 0 < (b - a) * (a + b) := Rat.mul_pos hdiff hsum
  grind

private theorem pow4_lt_pow4_of_nonneg {a b : Rat} (ha : 0 ≤ a) (hab : a < b) :
    pow4Rat a < pow4Rat b := by
  unfold pow4Rat
  have ha2 : 0 ≤ a * a := Rat.mul_nonneg ha ha
  exact sq_lt_sq_of_nonneg ha2 (sq_lt_sq_of_nonneg ha hab)

theorem first_law_sensible_heat_balance : first_law_sensible_heat_balance_spec := by
  constructor
  · intro mDot cp T_in T_out hm hcp
    unfold sensibleHeatRate
    have hmc : 0 < mDot * cp := Rat.mul_pos hm hcp
    constructor
    · intro hq
      by_cases h : T_in < T_out
      · exact h
      · have hle : T_out - T_in ≤ 0 := by grind
        have hneg : 0 ≤ -(T_out - T_in) := by grind
        have hmul : 0 ≤ (mDot * cp) * (-(T_out - T_in)) := Rat.mul_nonneg (by grind) hneg
        grind
    · intro hlt
      exact Rat.mul_pos hmc (by grind)
  · intro I_m I_c I_dT mDot cp dT hm hc hdT
    exact QInterval.mem_mul (QInterval.mem_mul hm hc) hdT

theorem second_law_clausius_dry_cooling : second_law_clausius_dry_cooling_spec := by
  intro UA T_fluid T_amb hUA
  unfold dryCoolingRate
  constructor
  · intro hq
    by_cases h : T_amb < T_fluid
    · exact h
    · have hneg : 0 ≤ -(T_fluid - T_amb) := by grind
      have hmul : 0 ≤ UA * (-(T_fluid - T_amb)) := Rat.mul_nonneg (by grind) hneg
      grind
  · have hne : UA ≠ 0 := by grind
    rw [Rat.div_def]
    have hre : UA * (T_fluid - T_amb) * UA⁻¹ = (UA * UA⁻¹) * (T_fluid - T_amb) := by grind
    rw [hre, Rat.mul_inv_cancel UA hne]
    grind

theorem carnot_efficiency_upper_bound : carnot_efficiency_upper_bound_spec := by
  refine ⟨?_, ?_, ?_, ?_⟩
  · intro T_c T_h hTc hlt
    unfold carnotEfficiency
    have hTh : 0 < T_h := by grind
    have hTh_ne : T_h ≠ 0 := by grind
    have hinv : 0 < T_h⁻¹ := (Rat.inv_pos).mpr hTh
    have hpos : 0 < T_c / T_h := by
      rw [Rat.div_def]
      exact Rat.mul_pos hTc hinv
    have hlt1 : T_c / T_h < 1 := by
      rw [Rat.div_def]
      have hd : 0 < (T_h - T_c) * T_h⁻¹ := Rat.mul_pos (by grind) hinv
      have hre : (T_h - T_c) * T_h⁻¹ = T_h * T_h⁻¹ - T_c * T_h⁻¹ := by grind
      rw [hre, Rat.mul_inv_cancel T_h hTh_ne] at hd
      grind
    grind
  · intro T_c T_h1 T_h2 hTc hTh1 hlt
    unfold carnotEfficiency
    rw [Rat.div_def, Rat.div_def]
    have hinv := inv_lt_inv_of_pos hTh1 hlt
    have hd : 0 < T_c * (T_h1⁻¹ - T_h2⁻¹) := Rat.mul_pos hTc (by grind)
    grind
  · intro T_c1 T_c2 T_h hTh hlt
    unfold carnotEfficiency
    rw [Rat.div_def, Rat.div_def]
    have hinv : 0 < T_h⁻¹ := (Rat.inv_pos).mpr hTh
    have hd : 0 < (T_c2 - T_c1) * T_h⁻¹ := Rat.mul_pos (by grind) hinv
    grind
  · intro T_c T_h eta Q_h hTc hlt hQh heta
    unfold carnotEfficiency at heta
    have hTh : 0 < T_h := by grind
    have hinv : 0 < T_h⁻¹ := (Rat.inv_pos).mpr hTh
    have hratio : 0 < T_c / T_h := by rw [Rat.div_def]; exact Rat.mul_pos hTc hinv
    constructor
    · exact Rat.mul_pos hQh hratio
    · have hle : T_c / T_h ≤ 1 - eta := by grind
      exact Rat.mul_le_mul_of_nonneg_left hle (by grind)

theorem stefan_boltzmann_radiant_flux : stefan_boltzmann_radiant_flux_spec := by
  refine ⟨?_, ?_, ?_⟩
  · intro eps sigma T T_amb heps hsig hTamb hlt
    unfold radiantHeatFlux
    have hp := pow4_lt_pow4_of_nonneg hTamb hlt
    exact Rat.mul_pos (Rat.mul_pos heps hsig) (by grind)
  · intro eps sigma T1 T2 T_amb heps hsig hT1 hlt
    unfold radiantHeatFlux
    have hp := pow4_lt_pow4_of_nonneg hT1 hlt
    have hdiff : 0 < (eps * sigma) * (pow4Rat T2 - pow4Rat T1) :=
      Rat.mul_pos (Rat.mul_pos heps hsig) (by grind)
    grind
  · intro I_eps I_T I_Tamb eps sigma T T_amb heps hsig hT hTamb
    unfold radiantHeatFlux radiantHeatFluxInterval pow4Rat
    exact QInterval.mem_mul (QInterval.mem_mul heps hsig)
      (QInterval.mem_sub (QInterval.mem_pow4 hT) (QInterval.mem_pow4 hTamb))

theorem transient_thermal_inertia : transient_thermal_inertia_spec := by
  constructor
  · intro Q m cp hm hcp
    unfold thermalTempRise
    have hmc : 0 < m * cp := Rat.mul_pos hm hcp
    have hne : m * cp ≠ 0 := by grind
    rw [Rat.div_def]
    have hre : m * cp * (Q * (m * cp)⁻¹) = (m * cp * (m * cp)⁻¹) * Q := by grind
    rw [hre, Rat.mul_inv_cancel (m * cp) hne]
    grind
  · intro Q m1 cp1 m2 cp2 hQ hm1 hcp1 hlt
    unfold thermalTempRise
    have h1 : 0 < m1 * cp1 := Rat.mul_pos hm1 hcp1
    have hinv := inv_lt_inv_of_pos h1 hlt
    rw [Rat.div_def, Rat.div_def]
    have hd : 0 < Q * ((m1 * cp1)⁻¹ - (m2 * cp2)⁻¹) := Rat.mul_pos hQ (by grind)
    grind

end PactPhysics.Laws.Thermo
