import PactPhysics.Laws.ElectroMag.Challenge

/-!
# Law 4 — Electromagnetism, Power Scaling, Earthing & Optical Latency Proofs (`PactPhysics.Laws.ElectroMag.Proof`)

Machine-checked Lean 4 proofs discharging every theorem specification declared in
`PactPhysics.Laws.ElectroMag.Challenge`. Zero `sorry`, zero `native_decide`, standard axioms only.
-/

namespace PactPhysics.Laws.ElectroMag

open PactSolarPhysics.Foundation
open PactSolarPhysics.Causality
open PactPhysics.Foundation

private theorem inv_mul_eq {a b : Rat} (ha : a ≠ 0) (hb : b ≠ 0) :
    (a * b)⁻¹ = a⁻¹ * b⁻¹ := by
  have hab : a * b ≠ 0 := by
    intro h0
    have h1 : a⁻¹ * (a * b) = 0 := by rw [h0]; grind
    have h2 : a⁻¹ * (a * b) = (a⁻¹ * a) * b := by grind
    rw [h2, Rat.inv_mul_cancel a ha] at h1
    grind
  have hprod : (a * b) * (a⁻¹ * b⁻¹) = 1 := by
    have hre : (a * b) * (a⁻¹ * b⁻¹) = (a * a⁻¹) * (b * b⁻¹) := by grind
    rw [hre, Rat.mul_inv_cancel a ha, Rat.mul_inv_cancel b hb]
    grind
  have hleft : (a * b)⁻¹ * ((a * b) * (a⁻¹ * b⁻¹)) = (a * b)⁻¹ * 1 := by rw [hprod]
  have hre2 : (a * b)⁻¹ * ((a * b) * (a⁻¹ * b⁻¹)) =
      ((a * b)⁻¹ * (a * b)) * (a⁻¹ * b⁻¹) := by grind
  rw [hre2, Rat.inv_mul_cancel _ hab] at hleft
  grind

private theorem loopVoltageSum_telescope (start cur : Rat) (rest : List Rat) :
    loopVoltageSum start (cur :: rest) = start - cur := by
  induction rest generalizing cur with
  | nil =>
    unfold loopVoltageSum
    rfl
  | cons next tl ih =>
    unfold loopVoltageSum
    rw [ih next]
    grind

theorem ohm_kirchhoff_node_loop : ohm_kirchhoff_node_loop_spec := by
  refine ⟨?_, ?_, ?_, ?_⟩
  · intro I R
    unfold elecPower ohmVoltage
    grind
  · intro V R hR
    rw [Rat.div_def, Rat.div_def]
    have hre : V * R⁻¹ * (V * R⁻¹) * R = (V * V) * R⁻¹ * (R⁻¹ * R) := by grind
    rw [hre, Rat.inv_mul_cancel R hR]
    grind
  · intro phi0 rest
    rw [loopVoltageSum_telescope]
    grind
  · intro iIn iOut h
    grind

theorem joule_loss_voltage_squared_scaling : joule_loss_voltage_squared_scaling_spec := by
  have hscale : ∀ P V R k : Rat, V ≠ 0 → k ≠ 0 →
      jouleLoss P (k * V) R = jouleLoss P V R / (k * k) := by
    intro P V R k hV hk
    unfold jouleLoss
    rw [Rat.div_def, Rat.div_def, Rat.div_def, inv_mul_eq hk hV, inv_mul_eq hk hk]
    grind
  refine ⟨hscale, ?_, ?_⟩
  · intro rho L P delta V k hdelta hV hk
    unfold requiredConductorArea
    have hV2 : V * V ≠ 0 := by
      intro h0
      have h1 : V⁻¹ * (V * V) = 0 := by rw [h0]; grind
      have h2 : V⁻¹ * (V * V) = (V⁻¹ * V) * V := by grind
      rw [h2, Rat.inv_mul_cancel V hV] at h1
      grind
    have hk2 : k * k ≠ 0 := by
      intro h0
      have h1 : k⁻¹ * (k * k) = 0 := by rw [h0]; grind
      have h2 : k⁻¹ * (k * k) = (k⁻¹ * k) * k := by grind
      rw [h2, Rat.inv_mul_cancel k hk] at h1
      grind
    have hdV2 : delta * (V * V) ≠ 0 := by
      intro h0
      have h1 : delta⁻¹ * (delta * (V * V)) = 0 := by rw [h0]; grind
      have h2 : delta⁻¹ * (delta * (V * V)) = (delta⁻¹ * delta) * (V * V) := by grind
      rw [h2, Rat.inv_mul_cancel delta hdelta] at h1
      grind
    have hden_eq : delta * (k * V * (k * V)) = (delta * (V * V)) * (k * k) := by grind
    rw [hden_eq, Rat.div_def, Rat.div_def, Rat.div_def, inv_mul_eq hdV2 hk2]
    grind
  · intro P R hP hR
    have h415 : (415 : Rat) ≠ 0 := by grind
    have hk_ne : (800 / 415 : Rat) ≠ 0 := by grind
    have h800_eq : (800 : Rat) = (800 / 415 : Rat) * 415 := by grind
    have hloss_eq : jouleLoss P 800 R = jouleLoss P 415 R / ((800 / 415 : Rat) * (800 / 415 : Rat)) := by
      conv => lhs; rw [h800_eq]
      exact hscale P 415 R (800 / 415) h415 hk_ne
    have hpos415 : 0 < jouleLoss P 415 R := by
      unfold jouleLoss
      have h1 : 0 < P / 415 := by grind
      exact Rat.mul_pos (Rat.mul_pos h1 h1) hR
    rw [hloss_eq]
    have hfactor : ((800 / 415 : Rat) * (800 / 415 : Rat))⁻¹ = 172225 / 640000 := by grind
    rw [Rat.div_def, hfactor]
    constructor
    · have hd : 0 < jouleLoss P 415 R * (27 / 100 - 172225 / 640000) :=
        Rat.mul_pos hpos415 (by grind)
      grind
    · have hd : 0 < jouleLoss P 415 R * (1 - (37 / 10 : Rat) * (172225 / 640000)) :=
        Rat.mul_pos hpos415 (by grind)
      grind

theorem fault_current_thermal_i2t_bound : fault_current_thermal_i2t_bound_spec := by
  intro I_fault I_time I_f t_clear k_mat area hI0 ht0 hImem htmem hbound
  unfold QInterval.mem Interval.contains at hImem htmem
  unfold faultI2t at hbound ⊢
  have hsq : I_f * I_f ≤ I_fault.hi * I_fault.hi := by
    have h1 : I_f * I_f ≤ I_fault.hi * I_f := Rat.mul_le_mul_of_nonneg_right hImem.2 (by grind)
    have h2 : I_fault.hi * I_f ≤ I_fault.hi * I_fault.hi :=
      Rat.mul_le_mul_of_nonneg_left hImem.2 (by grind)
    exact Rat.le_trans h1 h2
  have hprod : (I_f * I_f) * t_clear ≤ (I_fault.hi * I_fault.hi) * I_time.hi := by
    have h1 : (I_f * I_f) * t_clear ≤ (I_fault.hi * I_fault.hi) * t_clear :=
      Rat.mul_le_mul_of_nonneg_right hsq (by grind)
    have h2 : (I_fault.hi * I_fault.hi) * t_clear ≤ (I_fault.hi * I_fault.hi) * I_time.hi :=
      Rat.mul_le_mul_of_nonneg_left htmem.2 (Rat.mul_nonneg (by grind) (by grind))
    exact Rat.le_trans h1 h2
  exact Rat.le_trans hprod hbound

theorem ieee80_epr_step_touch_bound : ieee80_epr_step_touch_bound_spec := by
  intro I_fault I_Rg I_f R_g K_m K_s K_i V_touch_tol V_step_tol
    hI0 hR0 hKm hKs hKi hImem hRmem htouch hstep
  unfold QInterval.mem Interval.contains at hImem hRmem
  have hepr : earthPotentialRise I_f R_g ≤ earthPotentialRise I_fault.hi I_Rg.hi := by
    unfold earthPotentialRise
    have h1 : I_f * R_g ≤ I_fault.hi * R_g := Rat.mul_le_mul_of_nonneg_right hImem.2 (by grind)
    have h2 : I_fault.hi * R_g ≤ I_fault.hi * I_Rg.hi :=
      Rat.mul_le_mul_of_nonneg_left hRmem.2 (by grind)
    exact Rat.le_trans h1 h2
  refine ⟨hepr, ?_, ?_⟩
  · unfold touchVoltage at htouch ⊢
    have hfac : 0 ≤ K_m * K_i := Rat.mul_nonneg hKm hKi
    exact Rat.le_trans (Rat.mul_le_mul_of_nonneg_left hepr hfac) htouch
  · unfold stepVoltage at hstep ⊢
    have hfac : 0 ≤ K_s * K_i := Rat.mul_nonneg hKs hKi
    exact Rat.le_trans (Rat.mul_le_mul_of_nonneg_left hepr hfac) hstep

theorem optical_fiber_rtt_latency : optical_fiber_rtt_latency_spec := by
  refine ⟨?_, ?_, ?_⟩
  · intro L1 L2 hlt
    unfold opticalFiberRTT fiber_refractive_index_sio2 c_const c_mps
    grind
  · intro L hL
    unfold opticalFiberRTT rttLight fiber_refractive_index_sio2 c_const c_mps
    grind
  · intro L
    unfold opticalFiberRTT rttSignal c_fiber_mps fiber_refractive_index_sio2 c_const c_mps
    grind

end PactPhysics.Laws.ElectroMag
