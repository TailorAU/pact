import PactSolarPhysics.Causality.Challenge

/-!
# Domain 3 — Special Relativity Causality & PACT §25 Teleop Impossibility Proofs (`PactSolarPhysics.Causality.Proof`)

Machine-checked Lean 4 proofs discharging every theorem specification declared in
`PactSolarPhysics.Causality.Challenge`. Zero `sorry`, zero `native_decide`, standard axioms only.
-/

namespace PactSolarPhysics.Causality

open PactSolarPhysics.Foundation

theorem rtt_light_strict_mono : rtt_light_strict_mono_spec := by
  intro d1 d2 hlt
  unfold rttLight c_mps
  grind

theorem rtt_causal_lower_bound : rtt_causal_lower_bound_spec := by
  intro d v hd hv hvc
  unfold rttLight rttSignal
  have hc_pos : 0 < c_mps.val := c_mps_pos
  have hc_ne : c_mps.val ≠ 0 := by grind
  have hv_ne : v ≠ 0 := by grind
  have hcinv_pos : 0 < c_mps.val⁻¹ := (Rat.inv_pos).mpr hc_pos
  have hvinv_pos : 0 < v⁻¹ := (Rat.inv_pos).mpr hv
  -- v ≤ c with 0 < v ⇒ c⁻¹ ≤ v⁻¹
  have hinv_le : c_mps.val⁻¹ ≤ v⁻¹ := by
    have h1 : v * c_mps.val⁻¹ ≤ c_mps.val * c_mps.val⁻¹ :=
      Rat.mul_le_mul_of_nonneg_right hvc (by grind)
    rw [Rat.mul_inv_cancel c_mps.val hc_ne] at h1
    have h2 : v⁻¹ * (v * c_mps.val⁻¹) ≤ v⁻¹ * 1 :=
      Rat.mul_le_mul_of_nonneg_left h1 (by grind)
    have h3 : v⁻¹ * (v * c_mps.val⁻¹) = (v * v⁻¹) * c_mps.val⁻¹ := by grind
    rw [h3, Rat.mul_inv_cancel v hv_ne] at h2
    grind
  rw [Rat.div_def, Rat.div_def]
  exact Rat.mul_le_mul_of_nonneg_left hinv_le (by grind)

theorem earth_local_teleop_feasible : earth_local_teleop_feasible_spec := by
  intro d _ hd_hi
  unfold rttSignal c_fiber_mps c_mps fiber_refractive_index_sio2 earthAntipodal_m deadman_s at *
  grind

theorem lunar_deadman_impossible : lunar_deadman_impossible_spec := by
  intro d v hd hv hvc
  have h_causal : rttLight d ≤ rttSignal d v :=
    rtt_causal_lower_bound d v (by unfold moonPerigee_m at hd; grind) hv hvc
  have h_mono : rttLight moonPerigee_m ≤ rttLight d := by
    unfold rttLight c_mps
    grind
  have h_num : (2377 / 1000 : Rat) < rttLight moonPerigee_m := by
    unfold rttLight moonPerigee_m c_mps
    grind
  have h_dead : deadman_s.val < (2377 / 1000 : Rat) := by
    unfold deadman_s; grind
  have h_79 : (79 / 10 : Rat) * deadman_s.val < (2377 / 1000 : Rat) := by
    unfold deadman_s; grind
  refine ⟨?_, ?_, ?_⟩ <;> grind

theorem mars_autonomy_mandatory : mars_autonomy_mandatory_spec := by
  intro d v hd hv hvc
  have h_causal : rttLight d ≤ rttSignal d v :=
    rtt_causal_lower_bound d v (by unfold marsClosest_m at hd; grind) hv hvc
  have h_mono : rttLight marsClosest_m ≤ rttLight d := by
    unfold rttLight c_mps; grind
  have h_num : (364 : Rat) < rttLight marsClosest_m := by
    unfold rttLight marsClosest_m c_mps; grind
  grind

theorem outer_planets_deep_space_mandatory : outer_planets_deep_space_mandatory_spec := by
  constructor
  · intro d v hd hv hvc
    have h_causal : rttLight d ≤ rttSignal d v :=
      rtt_causal_lower_bound d v (by unfold jupiterClosest_m at hd; grind) hv hvc
    have h_mono : rttLight jupiterClosest_m ≤ rttLight d := by
      unfold rttLight c_mps; grind
    have h_num : (3900 : Rat) < rttLight jupiterClosest_m := by
      unfold rttLight jupiterClosest_m c_mps; grind
    grind
  · intro d v hd hv hvc
    have h_causal : rttLight d ≤ rttSignal d v :=
      rtt_causal_lower_bound d v (by unfold saturnClosest_m at hd; grind) hv hvc
    have h_mono : rttLight saturnClosest_m ≤ rttLight d := by
      unfold rttLight c_mps; grind
    have h_num : (8000 : Rat) < rttLight saturnClosest_m := by
      unfold rttLight saturnClosest_m c_mps; grind
    grind

theorem voyager1_interstellar_delay : voyager1_interstellar_delay_spec := by
  intro d v hd hv hvc
  have h_causal : rttLight d ≤ rttSignal d v :=
    rtt_causal_lower_bound d v (by unfold voyager1Min_m AU_m at hd; grind) hv hvc
  have h_mono : rttLight voyager1Min_m ≤ rttLight d := by
    unfold rttLight c_mps; grind
  have h_num : (44 * 3600 : Rat) < rttLight voyager1Min_m := by
    unfold rttLight voyager1Min_m AU_m c_mps; grind
  grind

theorem pact_autonomy_tier_classification : pact_autonomy_tier_classification_spec := by
  refine ⟨?_, ?_, ?_, ?_, ?_, ?_⟩
  · intro d1 d2 hle
    have ht : oneWayLight d1 ≤ oneWayLight d2 := by
      unfold oneWayLight c_mps; grind
    unfold classifyAutonomyTier
    by_cases h1a : oneWayLight d1 < 1 / 10
    · simp only [h1a, ↓reduceIte, PactAutonomyTier.rank]
      exact Nat.zero_le _
    · by_cases h1b : oneWayLight d1 < 30
      · simp only [h1a, h1b, ↓reduceIte, PactAutonomyTier.rank]
        have h2a : ¬(oneWayLight d2 < 1 / 10) := by grind
        simp only [h2a, ↓reduceIte]
        by_cases h2b : oneWayLight d2 < 30
        · simp only [h2b, ↓reduceIte]; omega
        · by_cases h2c : oneWayLight d2 < 1800
          · simp only [h2b, h2c, ↓reduceIte]; omega
          · simp only [h2b, h2c, ↓reduceIte]; omega
      · by_cases h1c : oneWayLight d1 < 1800
        · simp only [h1a, h1b, h1c, ↓reduceIte, PactAutonomyTier.rank]
          have h2a : ¬(oneWayLight d2 < 1 / 10) := by grind
          have h2b : ¬(oneWayLight d2 < 30) := by grind
          simp only [h2a, h2b, ↓reduceIte]
          by_cases h2c : oneWayLight d2 < 1800
          · simp only [h2c, ↓reduceIte]; omega
          · simp only [h2c, ↓reduceIte]; omega
        · simp only [h1a, h1b, h1c, ↓reduceIte, PactAutonomyTier.rank]
          have h2a : ¬(oneWayLight d2 < 1 / 10) := by grind
          have h2b : ¬(oneWayLight d2 < 30) := by grind
          have h2c : ¬(oneWayLight d2 < 1800) := by grind
          simp only [h2a, h2b, h2c, ↓reduceIte]
          exact Nat.le_refl _
  · unfold classifyAutonomyTier oneWayLight earthAntipodal_m c_mps
    split
    · rfl
    · exfalso; grind
  · unfold classifyAutonomyTier oneWayLight moonPerigee_m c_mps
    split
    · exfalso; grind
    · split
      · rfl
      · exfalso; grind
  · unfold classifyAutonomyTier oneWayLight marsClosest_m c_mps
    split
    · exfalso; grind
    · split
      · exfalso; grind
      · split
        · rfl
        · exfalso; grind
  · unfold classifyAutonomyTier oneWayLight jupiterClosest_m c_mps
    split
    · exfalso; grind
    · split
      · exfalso; grind
      · split
        · exfalso; grind
        · rfl
  · unfold classifyAutonomyTier oneWayLight voyager1Min_m AU_m c_mps
    split
    · exfalso; grind
    · split
      · exfalso; grind
      · split
        · exfalso; grind
        · rfl

end PactSolarPhysics.Causality
