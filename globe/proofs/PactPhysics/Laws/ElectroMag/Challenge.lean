import PactPhysics.Foundation.CODATA
import PactSolarPhysics.Causality.Challenge

/-!
# Law 4 — Electromagnetism, Power Scaling, Earthing & Optical Latency (`PactPhysics.Laws.ElectroMag.Challenge`)

Strict Challenge/Proof separation: declares first-principles electromagnetic specifications:
1. Ohm's law (`V = I·R`, `P = V·I = I²·R = V²/R`) and Kirchhoff's Current & Voltage Laws
   (`∑ I_in = ∑ I_out`, and telescoping closed-loop potential sum `∑ Δφ = 0`).
2. `1/V²` Joule-loss & copper mass scaling theorem: raising voltage by factor `k` cuts `I²R`
   loss by `1/k²` at equal power and conductor, including certified `800 V DC vs 415 V AC`
   loss reduction (`> 3.7×` reduction, `< 27%` residual loss) and `1/V²` conductor area scaling.
3. Adiabatic short-circuit thermal `I²t` bound (`I²·t ≤ (k_mat · A)²`).
4. IEEE 80 Earth Potential Rise (`EPR = I_f · R_g`) & step-touch voltage certified envelope bound.
5. Optical fibre round-trip latency (`RTT = 2 · L · n_SiO2 / c`), strict monotonicity,
   sub-luminal delay (`RTT_fiber > RTT_vacuum`), and exact bridge to `PactSolarPhysics.Causality.rttSignal`.

Zero proofs and zero `sorry` in this file; all theorems are proved in `PactPhysics.Laws.ElectroMag.Proof`.
-/

namespace PactPhysics.Laws.ElectroMag

open PactSolarPhysics.Foundation
open PactSolarPhysics.Causality
open PactPhysics.Foundation

/-- Ohm's law voltage `V = I · R` (V). -/
def ohmVoltage (I R : Rat) : Rat := I * R

/-- Electrical power `P = V · I` (W). -/
def elecPower (V I : Rat) : Rat := V * I

/-- Joule conduction power loss at delivered power `P`, voltage `V`, and resistance `R`:
    `P_loss = (P / V)² · R` (W). -/
def jouleLoss (P V R : Rat) : Rat :=
  (P / V) * (P / V) * R

/-- Required conductor cross-sectional area `A = (ρ · L · P) / (δ · V²)` (m²) for
    fixed allowable loss fraction `δ = P_loss / P`. -/
def requiredConductorArea (rho L P delta V : Rat) : Rat :=
  (rho * L * P) / (delta * (V * V))

/-- Closed-loop sum of node potential differences `∑_{k} (φ_{k+1} - φ_k)` returning to `start`. -/
def loopVoltageSum (start : Rat) : List Rat → Rat
  | [] => 0
  | [last] => start - last
  | a :: b :: rest => (b - a) + loopVoltageSum start (b :: rest)

/-- Adiabatic fault thermal energy integral `I² · t` (A²·s). -/
def faultI2t (I_f t_clear : Rat) : Rat :=
  I_f * I_f * t_clear

/-- IEEE 80 Earth Potential Rise `EPR = I_f · R_g` (V). -/
def earthPotentialRise (I_f R_g : Rat) : Rat :=
  I_f * R_g

/-- IEEE 80 mesh/touch voltage `V_touch = K_m · K_i · EPR` (V). -/
def touchVoltage (K_m K_i I_f R_g : Rat) : Rat :=
  K_m * K_i * earthPotentialRise I_f R_g

/-- IEEE 80 step voltage `V_step = K_s · K_i · EPR` (V). -/
def stepVoltage (K_s K_i I_f R_g : Rat) : Rat :=
  K_s * K_i * earthPotentialRise I_f R_g

/-- Optical fiber round-trip latency `RTT = (2 · L · n_SiO2) / c` (s). -/
def opticalFiberRTT (L_m : Rat) : Rat :=
  2 * L_m * fiber_refractive_index_sio2 / c_const.val

/-! ### Challenge Theorem Specifications -/

/-- Ohm's law and Kirchhoff's Voltage & Current Laws:
    1. `P = (I·R)·I = I²·R` and for `R ≠ 0`, `(V/R)²·R = V²/R`.
    2. KVL: for ANY non-empty closed cycle of node potentials `(φ_0 :: rest)`, the sum of
       potential differences around the loop vanishes identically (`= 0`).
    3. KCL: if branch inflows equal branch outflows, net node current is `0`. -/
def ohm_kirchhoff_node_loop_spec : Prop :=
  (∀ I R : Rat, elecPower (ohmVoltage I R) I = I * I * R) ∧
  (∀ V R : Rat, R ≠ 0 → (V / R) * (V / R) * R = (V * V) / R) ∧
  (∀ (phi0 : Rat) (rest : List Rat), loopVoltageSum phi0 (phi0 :: rest) = 0) ∧
  (∀ (iIn iOut : Rat), iIn = iOut → iIn - iOut = 0)

/-- `1/V²` Joule-loss & copper cross-section scaling theorem:
    1. Exact scaling law: raising voltage from `V` to `k · V` (`V ≠ 0, k ≠ 0`) cuts `I²R`
       Joule loss to exactly `P_loss(V) / k²`.
    2. Exact conductor cross-section scaling: raising voltage from `V` to `k · V` cuts required
       copper area `A` for fixed loss fraction `δ` to exactly `A(V) / k²`.
    3. Certified `800 V DC vs 415 V AC` advantage: at equal power `P > 0` and resistance `R > 0`,
       800 V loss is strictly less than `27 / 100` of 415 V loss (`> 3.7×` reduction). -/
def joule_loss_voltage_squared_scaling_spec : Prop :=
  (∀ P V R k : Rat, V ≠ 0 → k ≠ 0 →
    jouleLoss P (k * V) R = jouleLoss P V R / (k * k)) ∧
  (∀ rho L P delta V k : Rat, delta ≠ 0 → V ≠ 0 → k ≠ 0 →
    requiredConductorArea rho L P delta (k * V) =
      requiredConductorArea rho L P delta V / (k * k)) ∧
  (∀ P R : Rat, 0 < P → 0 < R →
    jouleLoss P 800 R < (27 / 100 : Rat) * jouleLoss P 415 R ∧
    (37 / 10 : Rat) * jouleLoss P 800 R < jouleLoss P 415 R)

/-- Adiabatic fault current thermal `I²t` withstand theorem:
    for non-negative certified fault current `I_f ∈ I_fault` and clearing time `t ∈ I_time`,
    if the upper envelope satisfies `I_fault.hi² · I_time.hi ≤ (k_mat · A)²`, then every
    fault realization satisfies `I_f² · t ≤ (k_mat · A)²`. -/
def fault_current_thermal_i2t_bound_spec : Prop :=
  ∀ (I_fault I_time : QInterval) (I_f t_clear k_mat area : Rat),
    0 ≤ I_fault.lo → 0 ≤ I_time.lo →
    QInterval.mem I_fault I_f → QInterval.mem I_time t_clear →
    faultI2t I_fault.hi I_time.hi ≤ (k_mat * area) * (k_mat * area) →
    faultI2t I_f t_clear ≤ (k_mat * area) * (k_mat * area)

/-- IEEE 80 Earth Potential Rise (`EPR = I_f · R_g`) & step-touch voltage bound:
    for non-negative certified fault current `I_f ∈ I_fault`, grid resistance `R_g ∈ I_Rg`
    (wrapping soil resistivity Hold-Point intervals), and non-negative geometry factors
    `K_m, K_s, K_i ≥ 0`:
    1. `EPR(I_f, R_g) ≤ EPR(I_fault.hi, I_Rg.hi)`.
    2. If worst-case touch and step voltages lie below tolerable IEEE 80 limits
       `V_touch,tol` and `V_step,tol`, then EVERY realization in the certified envelope
       remains within tolerable touch and step limits. -/
def ieee80_epr_step_touch_bound_spec : Prop :=
  ∀ (I_fault I_Rg : QInterval) (I_f R_g K_m K_s K_i V_touch_tol V_step_tol : Rat),
    0 ≤ I_fault.lo → 0 ≤ I_Rg.lo →
    0 ≤ K_m → 0 ≤ K_s → 0 ≤ K_i →
    QInterval.mem I_fault I_f → QInterval.mem I_Rg R_g →
    touchVoltage K_m K_i I_fault.hi I_Rg.hi ≤ V_touch_tol →
    stepVoltage K_s K_i I_fault.hi I_Rg.hi ≤ V_step_tol →
    earthPotentialRise I_f R_g ≤ earthPotentialRise I_fault.hi I_Rg.hi ∧
    touchVoltage K_m K_i I_f R_g ≤ V_touch_tol ∧
    stepVoltage K_s K_i I_f R_g ≤ V_step_tol

/-- Optical fibre round-trip latency theorem (`SiO₂`, `n = 1.468`):
    1. Strictly monotone increasing in fiber length `L`.
    2. For every `L > 0`, fiber RTT strictly exceeds vacuum light RTT (`2 L / c`).
    3. Exact equivalence with `PactSolarPhysics.Causality.rttSignal L c_fiber_mps.val`. -/
def optical_fiber_rtt_latency_spec : Prop :=
  (∀ L1 L2 : Rat, L1 < L2 → opticalFiberRTT L1 < opticalFiberRTT L2) ∧
  (∀ L : Rat, 0 < L → rttLight L < opticalFiberRTT L) ∧
  (∀ L : Rat, opticalFiberRTT L = rttSignal L c_fiber_mps.val)

end PactPhysics.Laws.ElectroMag
