import PactSolarPhysics.Orbital.Challenge

/-!
# Domain 1 — Orbital Mechanics Formal Proofs (`PactSolarPhysics.Orbital.Proof`)

Machine-checked Lean 4 proofs discharging every theorem specification declared in
`PactSolarPhysics.Orbital.Challenge`. Zero `sorry`, zero `native_decide`, standard axioms only.
-/

namespace PactSolarPhysics.Orbital

open PactSolarPhysics.Foundation

theorem planar_orbit_position_orthogonal : planar_orbit_position_orthogonal_spec := by
  intro r v
  unfold Vec3.dot angMom Vec3.cross
  grind

theorem planar_orbit_velocity_orthogonal : planar_orbit_velocity_orthogonal_spec := by
  intro r v
  unfold Vec3.dot angMom Vec3.cross
  grind

theorem central_force_conserves_angMom : central_force_conserves_angMom_spec := by
  intro r v k
  unfold angMomDeriv Vec3.add Vec3.cross Vec3.scale Vec3.zero
  congr 1 <;> grind

theorem apsides_sum_twice_semimajor : apsides_sum_twice_semimajor_spec := by
  intro a e
  unfold perihelion aphelion
  grind

private theorem div_le_of_le_mul_pos {x y d : Rat} (hd : 0 < d) (h : x ≤ y * d) : x / d ≤ y := by
  have hd_ne : d ≠ 0 := by grind
  have hinv : 0 < d⁻¹ := (Rat.inv_pos).mpr hd
  rw [Rat.div_def]
  have h1 : x * d⁻¹ ≤ (y * d) * d⁻¹ := Rat.mul_le_mul_of_nonneg_right h (by grind)
  have h2 : (y * d) * d⁻¹ = y * (d * d⁻¹) := by grind
  rw [h2, Rat.mul_inv_cancel d hd_ne] at h1
  grind

private theorem le_div_of_mul_le_pos {x y d : Rat} (hd : 0 < d) (h : x * d ≤ y) : x ≤ y / d := by
  have hd_ne : d ≠ 0 := by grind
  have hinv : 0 < d⁻¹ := (Rat.inv_pos).mpr hd
  rw [Rat.div_def]
  have h1 : (x * d) * d⁻¹ ≤ y * d⁻¹ := Rat.mul_le_mul_of_nonneg_right h (by grind)
  have h2 : (x * d) * d⁻¹ = x * (d * d⁻¹) := by grind
  rw [h2, Rat.mul_inv_cancel d hd_ne] at h1
  grind

theorem ellipse_radius_bounds : ellipse_radius_bounds_spec := by
  intro a e cosNu ha he0 he1 hcos_lo hcos_hi
  unfold perihelion aphelion ellipseRadius
  have h1me_pos : 0 < 1 - e := by grind
  have h1pe_pos : 0 < 1 + e := by grind
  have he_cos_lo : -e ≤ e * cosNu := by
    have h := Rat.mul_le_mul_of_nonneg_left hcos_lo he0
    grind
  have he_cos_hi : e * cosNu ≤ e := by
    have h := Rat.mul_le_mul_of_nonneg_left hcos_hi he0
    grind
  have hdenom_pos : 0 < 1 + e * cosNu := by grind
  refine ⟨Rat.mul_pos ha h1me_pos, ?_, ?_⟩
  · apply le_div_of_mul_le_pos hdenom_pos
    have h_factor : 0 ≤ a * (1 - e) := by
      have := Rat.mul_pos ha h1me_pos
      grind
    have h_step : a * (1 - e) * (1 + e * cosNu) ≤ a * (1 - e) * (1 + e) :=
      Rat.mul_le_mul_of_nonneg_left (by grind) h_factor
    have h_id : a * (1 - e) * (1 + e) = a * (1 - e * e) := by grind
    grind
  · apply div_le_of_le_mul_pos hdenom_pos
    have h_factor : 0 ≤ a * (1 + e) := by
      have := Rat.mul_pos ha h1pe_pos
      grind
    have h_step : a * (1 + e) * (1 - e) ≤ a * (1 + e) * (1 + e * cosNu) :=
      Rat.mul_le_mul_of_nonneg_left (by grind) h_factor
    have h_id : a * (1 + e) * (1 - e) = a * (1 - e * e) := by grind
    grind

theorem vis_viva_bound_energy : vis_viva_bound_energy_spec := by
  intro mu a r hmu ha hr
  unfold specificEnergy visVivaSpeedSq
  have h2a_pos : 0 < 2 * a := by grind
  have h2a_inv : 0 < (2 * a)⁻¹ := (Rat.inv_pos).mpr h2a_pos
  have h_pos_div : 0 < mu / (2 * a) := by
    rw [Rat.div_def]
    exact Rat.mul_pos hmu h2a_inv
  have ha_ne : a ≠ 0 := by grind
  have hr_ne : r ≠ 0 := by grind
  constructor
  · grind
  · rw [Rat.div_def, Rat.div_def, Rat.div_def, Rat.div_def, Rat.div_def]
    have h_r : r * r⁻¹ = 1 := Rat.mul_inv_cancel r hr_ne
    have h_a : a * a⁻¹ = 1 := Rat.mul_inv_cancel a ha_ne
    have h_2a : (2 * a) * (2 * a)⁻¹ = 1 := Rat.mul_inv_cancel (2 * a) (by grind)
    have h_2 : (2 : Rat) * (2 : Rat)⁻¹ = 1 := Rat.mul_inv_cancel 2 (by grind)
    grind

theorem perihelion_faster_than_aphelion : perihelion_faster_than_aphelion_spec := by
  intro mu a e hmu ha he0 he1
  unfold visVivaSpeedSq perihelion aphelion
  have hrp_pos : 0 < a * (1 - e) := Rat.mul_pos ha (by grind)
  have hra_pos : 0 < a * (1 + e) := Rat.mul_pos ha (by grind)
  have ha_ne : a ≠ 0 := by grind
  have hrp_ne : a * (1 - e) ≠ 0 := by grind
  have hra_ne : a * (1 + e) ≠ 0 := by grind
  have h1me_ne : 1 - e ≠ 0 := by grind
  have h1pe_ne : 1 + e ≠ 0 := by grind
  have ha_inv_pos : 0 < a⁻¹ := (Rat.inv_pos).mpr ha
  have hrp_inv_pos : 0 < (a * (1 - e))⁻¹ := (Rat.inv_pos).mpr hrp_pos
  have hra_inv_pos : 0 < (a * (1 + e))⁻¹ := (Rat.inv_pos).mpr hra_pos
  have h_a : a * a⁻¹ = 1 := Rat.mul_inv_cancel a ha_ne
  have h_rp : (a * (1 - e)) * (a * (1 - e))⁻¹ = 1 := Rat.mul_inv_cancel _ hrp_ne
  have h_ra : (a * (1 + e)) * (a * (1 + e))⁻¹ = 1 := Rat.mul_inv_cancel _ hra_ne
  constructor
  · -- 2 / (a (1 + e)) - 1 / a = (1 - e) / (a (1 + e)) > 0
    have h_eq : 2 / (a * (1 + e)) - 1 / a = (1 - e) * (a * (1 + e))⁻¹ := by
      rw [Rat.div_def, Rat.div_def]
      have h_mul : (2 * (a * (1 + e))⁻¹ - 1 * a⁻¹) * (a * (1 + e)) = (1 - e) := by grind
      have h_rhs : ((1 - e) * (a * (1 + e))⁻¹) * (a * (1 + e)) = (1 - e) := by grind
      have h_diff : ((2 * (a * (1 + e))⁻¹ - 1 * a⁻¹) - (1 - e) * (a * (1 + e))⁻¹) * (a * (1 + e)) = 0 := by grind
      have h_cancel := congrArg (· * (a * (1 + e))⁻¹) h_diff
      grind
    rw [h_eq]
    exact Rat.mul_pos hmu (Rat.mul_pos (by grind) hra_inv_pos)
  · -- v_p² - v_a² = mu * (4 * e) / (a * (1 - e) * (1 + e)) > 0
    have h_lt_inv : (a * (1 + e))⁻¹ < (a * (1 - e))⁻¹ := by
      have h_prod : a * (1 - e) < a * (1 + e) := by
        have h_diff : 0 < a * (2 * e) := Rat.mul_pos ha (by grind)
        grind
      have h1 : (a * (1 - e)) * (a * (1 + e))⁻¹ < (a * (1 + e)) * (a * (1 + e))⁻¹ := by
        have h_sub : 0 < (a * (1 + e) - a * (1 - e)) * (a * (1 + e))⁻¹ :=
          Rat.mul_pos (by grind) hra_inv_pos
        grind
      rw [h_ra] at h1
      have h2 : (a * (1 - e))⁻¹ * ((a * (1 - e)) * (a * (1 + e))⁻¹) < (a * (1 - e))⁻¹ * 1 := by
        have h_sub : 0 < (a * (1 - e))⁻¹ * (1 - (a * (1 - e)) * (a * (1 + e))⁻¹) :=
          Rat.mul_pos hrp_inv_pos (by grind)
        grind
      grind
    have h_diff : 0 < mu * (2 * (a * (1 - e))⁻¹ - 2 * (a * (1 + e))⁻¹) :=
      Rat.mul_pos hmu (by grind)
    rw [Rat.div_def, Rat.div_def, Rat.div_def]
    grind

theorem kepler_deriv_strictly_positive : kepler_deriv_strictly_positive_spec := by
  intro e cosE he0 he1 _ hcos_hi
  unfold keplerDeriv
  have h1 : e * cosE ≤ e * 1 := Rat.mul_le_mul_of_nonneg_left hcos_hi he0
  grind

theorem kepler_strict_monotonicity_and_uniqueness : kepler_strict_monotonicity_and_uniqueness_spec := by
  intro e sinFn he0 he1 hlip
  have hmono : ∀ E1 E2 : Rat, E1 < E2 → keplerMeanAnomaly e sinFn E1 < keplerMeanAnomaly e sinFn E2 := by
    intro E1 E2 hlt
    unfold keplerMeanAnomaly
    have h_diff_pos : 0 < E2 - E1 := by grind
    have h_lip_bound := (hlip E1 E2 (by grind)).2
    have h_mul : e * (sinFn E2 - sinFn E1) ≤ e * (E2 - E1) :=
      Rat.mul_le_mul_of_nonneg_left h_lip_bound he0
    have h_strict : 0 < (1 - e) * (E2 - E1) := Rat.mul_pos (by grind) h_diff_pos
    grind
  refine ⟨hmono, ?_⟩
  intro E1 E2 heq
  rcases @Rat.le_total E1 E2 with hle | hle
  · by_cases hlt : E1 < E2
    · have := hmono E1 E2 hlt
      grind
    · grind
  · by_cases hlt : E2 < E1
    · have := hmono E2 E1 hlt
      grind
    · grind

theorem interval_orbit_envelope_sound : interval_orbit_envelope_sound_spec := by
  intro Ia Ie target ha_pos he_nonneg he_lt hlo hhi a e cosNu ha he hc1 hc2
  have ha0 : 0 < a := by unfold Interval.contains at ha; grind
  have he0 : 0 ≤ e := by unfold Interval.contains at he; grind
  have he1 : e < 1 := by unfold Interval.contains at he; grind
  have hbounds := ellipse_radius_bounds a e cosNu ha0 he0 he1 hc1 hc2
  have hrp_mem : (intervalPerihelion Ia Ie).contains (perihelion a e) := by
    unfold intervalPerihelion perihelion
    exact Interval.mem_mul ha (Interval.mem_sub (Interval.mem_point 1) he)
  have hra_mem : (intervalAphelion Ia Ie).contains (aphelion a e) := by
    unfold intervalAphelion aphelion
    exact Interval.mem_mul ha (Interval.mem_add (Interval.mem_point 1) he)
  unfold Interval.contains at hrp_mem hra_mem ⊢
  grind

private theorem certify_j2000_body (p : J2000OrbitParams) (target : Interval)
    (hlo : target.lo ≤ perihelion p.a p.e) (hhi : aphelion p.a p.e ≤ target.hi)
    {cosNu : Rat} (hc1 : -1 ≤ cosNu) (hc2 : cosNu ≤ 1) :
    target.contains (ellipseRadius p.a p.e cosNu) := by
  have hbounds := ellipse_radius_bounds p.a p.e cosNu p.a_pos p.e_nonneg p.e_lt_one hc1 hc2
  unfold Interval.contains
  grind

theorem certified_j2000_planetary_envelopes : certified_j2000_planetary_envelopes_spec := by
  intro cosNu hc1 hc2
  refine ⟨?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_⟩
  · exact certify_j2000_body mercuryJ2000 _ (by unfold mercuryJ2000 perihelion; grind) (by unfold mercuryJ2000 aphelion; grind) hc1 hc2
  · exact certify_j2000_body venusJ2000 _ (by unfold venusJ2000 perihelion; grind) (by unfold venusJ2000 aphelion; grind) hc1 hc2
  · exact certify_j2000_body earthJ2000 _ (by unfold earthJ2000 perihelion; grind) (by unfold earthJ2000 aphelion; grind) hc1 hc2
  · exact certify_j2000_body marsJ2000 _ (by unfold marsJ2000 perihelion; grind) (by unfold marsJ2000 aphelion; grind) hc1 hc2
  · exact certify_j2000_body ceresJ2000 _ (by unfold ceresJ2000 perihelion; grind) (by unfold ceresJ2000 aphelion; grind) hc1 hc2
  · exact certify_j2000_body jupiterJ2000 _ (by unfold jupiterJ2000 perihelion; grind) (by unfold jupiterJ2000 aphelion; grind) hc1 hc2
  · exact certify_j2000_body saturnJ2000 _ (by unfold saturnJ2000 perihelion; grind) (by unfold saturnJ2000 aphelion; grind) hc1 hc2
  · exact certify_j2000_body uranusJ2000 _ (by unfold uranusJ2000 perihelion; grind) (by unfold uranusJ2000 aphelion; grind) hc1 hc2
  · exact certify_j2000_body neptuneJ2000 _ (by unfold neptuneJ2000 perihelion; grind) (by unfold neptuneJ2000 aphelion; grind) hc1 hc2
  · exact certify_j2000_body plutoJ2000 _ (by unfold plutoJ2000 perihelion; grind) (by unfold plutoJ2000 aphelion; grind) hc1 hc2
  · exact certify_j2000_body moonMeanKm _ (by unfold moonMeanKm perihelion; grind) (by unfold moonMeanKm aphelion; grind) hc1 hc2

theorem meeus_lunar_perigee_lower_bound : meeus_lunar_perigee_lower_bound_spec := by
  intro c1 c2 c3 _ hc1_hi _ hc2_hi _ hc3_hi
  grind

end PactSolarPhysics.Orbital
