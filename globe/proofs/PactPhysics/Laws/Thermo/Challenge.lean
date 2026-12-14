import PactPhysics.Foundation.CODATA

/-!
# Law 2 — Thermodynamics & Heat Transfer (`PactPhysics.Laws.Thermo.Challenge`)

Strict Challenge/Proof separation: declares first-principles thermodynamic conservation laws:
1. 1st Law sensible heat balance (`Q̇ = ṁ · c_p · ΔT`) with directionality and certified interval soundness.
2. 2nd Law Clausius dry-cooling approach (`Q̇ = U·A·(T_fluid - T_amb) > 0 ⇒ T_amb < T_fluid`).
3. Carnot efficiency upper bound (`0 < η_Carnot = 1 - T_c / T_h < 1`, monotonicity, and mandatory
   2nd-Law waste heat rejection `Q̇_c ≥ Q̇_h · (T_c / T_h) > 0`).
4. Stefan–Boltzmann radiant heat flux (`q'' = ε · σ_SB · (T⁴ - T_amb⁴)`) positivity, monotonicity,
   and certified interval enclosure using `CODATA.sigma_SB_iv`.
5. Transient thermal inertia (`m · c_p · ΔT = Q`, proving larger thermal mass reduces excursion `ΔT`).

Zero proofs and zero `sorry` in this file; all theorems are proved in `PactPhysics.Laws.Thermo.Proof`.
-/

namespace PactPhysics.Laws.Thermo

open PactPhysics.Foundation

/-- 1st Law steady sensible heat transfer rate `Q̇ = ṁ · c_p · (T_out - T_in)` (W). -/
def sensibleHeatRate (mDot cp T_in T_out : Rat) : Rat :=
  mDot * cp * (T_out - T_in)

/-- Dry-cooling heat exchanger rate `Q̇ = UA · (T_fluid - T_amb)` (W). -/
def dryCoolingRate (UA T_fluid T_amb : Rat) : Rat :=
  UA * (T_fluid - T_amb)

/-- Carnot maximum thermal efficiency `η_Carnot = 1 - T_c / T_h`. -/
def carnotEfficiency (T_c T_h : Rat) : Rat :=
  1 - T_c / T_h

/-- Exact fourth power `x⁴ = (x²)²`. -/
def pow4Rat (x : Rat) : Rat :=
  (x * x) * (x * x)

/-- Stefan–Boltzmann net radiant heat flux `q'' = ε · σ_SB · (T⁴ - T_amb⁴)` (W/m²). -/
def radiantHeatFlux (eps sigma T T_amb : Rat) : Rat :=
  eps * sigma * (pow4Rat T - pow4Rat T_amb)

/-- Certified interval Stefan–Boltzmann net radiant heat flux envelope. -/
def radiantHeatFluxInterval (I_eps I_T I_Tamb : QInterval) : QInterval :=
  QInterval.mul (QInterval.mul I_eps sigma_SB_iv.iv)
    (QInterval.sub (QInterval.pow4 I_T) (QInterval.pow4 I_Tamb))

/-- Transient thermal-inertia temperature rise `ΔT = Q / (m · c_p)` (K). -/
def thermalTempRise (Q m cp : Rat) : Rat :=
  Q / (m * cp)

/-! ### Challenge Theorem Specifications -/

/-- 1st Law sensible heat transfer:
    1. For `ṁ > 0` and `c_p > 0`, positive heat addition `Q̇ > 0` iff `T_out > T_in`.
    2. Certified interval soundness: `ṁ ∈ I_m, c_p ∈ I_c, ΔT ∈ I_dT ⇒ ṁ·c_p·ΔT ∈ (I_m·I_c)·I_dT`. -/
def first_law_sensible_heat_balance_spec : Prop :=
  (∀ mDot cp T_in T_out : Rat, 0 < mDot → 0 < cp →
    (0 < sensibleHeatRate mDot cp T_in T_out ↔ T_in < T_out)) ∧
  (∀ (I_m I_c I_dT : QInterval) (mDot cp dT : Rat),
    QInterval.mem I_m mDot → QInterval.mem I_c cp → QInterval.mem I_dT dT →
    QInterval.mem (QInterval.mul (QInterval.mul I_m I_c) I_dT) (mDot * cp * dT))

/-- 2nd Law Clausius dry-cooling approach theorem:
    with positive heat-exchanger conductance `UA > 0`, spontaneous heat rejection `Q̇ > 0`
    implies `T_amb < T_fluid`, and achieving duty `Q̇` requires exact approach temperature
    `T_fluid - T_amb = Q̇ / UA`. -/
def second_law_clausius_dry_cooling_spec : Prop :=
  ∀ UA T_fluid T_amb : Rat, 0 < UA →
    (0 < dryCoolingRate UA T_fluid T_amb → T_amb < T_fluid) ∧
    (dryCoolingRate UA T_fluid T_amb / UA = T_fluid - T_amb)

/-- Carnot efficiency upper bound & 2nd Law waste heat theorem:
    for `0 < T_c < T_h`:
    1. `0 < η_Carnot(T_c, T_h) < 1`.
    2. Raising `T_h` strictly increases `η_Carnot`; raising `T_c` strictly decreases `η_Carnot`.
    3. Any heat engine obeying `η ≤ η_Carnot(T_c, T_h)` with `Q̇_h > 0` rejects waste heat
       `Q̇_c = Q̇_h · (1 - η) ≥ Q̇_h · (T_c / T_h) > 0`. -/
def carnot_efficiency_upper_bound_spec : Prop :=
  (∀ T_c T_h : Rat, 0 < T_c → T_c < T_h →
    0 < carnotEfficiency T_c T_h ∧ carnotEfficiency T_c T_h < 1) ∧
  (∀ T_c T_h1 T_h2 : Rat, 0 < T_c → 0 < T_h1 → T_h1 < T_h2 →
    carnotEfficiency T_c T_h1 < carnotEfficiency T_c T_h2) ∧
  (∀ T_c1 T_c2 T_h : Rat, 0 < T_h → T_c1 < T_c2 →
    carnotEfficiency T_c2 T_h < carnotEfficiency T_c1 T_h) ∧
  (∀ T_c T_h eta Q_h : Rat, 0 < T_c → T_c < T_h → 0 < Q_h →
    eta ≤ carnotEfficiency T_c T_h →
    0 < Q_h * (T_c / T_h) ∧ Q_h * (T_c / T_h) ≤ Q_h * (1 - eta))

/-- Stefan–Boltzmann radiant heat flux theorem:
    1. For `ε > 0`, `σ > 0`, and `0 ≤ T_amb < T`, net flux `q'' > 0`.
    2. For `ε > 0`, `σ > 0`, `0 ≤ T1 < T2`, `q''(T1) < q''(T2)` (strict monotonicity in `T`).
    3. Certified interval soundness: for any `ε ∈ I_eps`, `σ ∈ sigma_SB_iv`, `T ∈ I_T`, `T_amb ∈ I_Tamb`,
       `radiantHeatFlux ε σ T T_amb ∈ radiantHeatFluxInterval I_eps I_T I_Tamb`. -/
def stefan_boltzmann_radiant_flux_spec : Prop :=
  (∀ eps sigma T T_amb : Rat, 0 < eps → 0 < sigma → 0 ≤ T_amb → T_amb < T →
    0 < radiantHeatFlux eps sigma T T_amb) ∧
  (∀ eps sigma T1 T2 T_amb : Rat, 0 < eps → 0 < sigma → 0 ≤ T1 → T1 < T2 →
    radiantHeatFlux eps sigma T1 T_amb < radiantHeatFlux eps sigma T2 T_amb) ∧
  (∀ (I_eps I_T I_Tamb : QInterval) (eps sigma T T_amb : Rat),
    QInterval.mem I_eps eps → QInterval.mem sigma_SB_iv.iv sigma →
    QInterval.mem I_T T → QInterval.mem I_Tamb T_amb →
    QInterval.mem (radiantHeatFluxInterval I_eps I_T I_Tamb) (radiantHeatFlux eps sigma T T_amb))

/-- Transient thermal inertia theorem:
    1. Exact energy balance `m · c_p · ΔT = Q` for `ΔT = Q / (m · c_p)` whenever `m > 0, c_p > 0`.
    2. Increasing thermal mass (`0 < C1 < C2`) strictly reduces temperature rise `Q / C2 < Q / C1`
       for any positive heat pulse `Q > 0`. -/
def transient_thermal_inertia_spec : Prop :=
  (∀ Q m cp : Rat, 0 < m → 0 < cp →
    m * cp * thermalTempRise Q m cp = Q) ∧
  (∀ Q m1 cp1 m2 cp2 : Rat, 0 < Q → 0 < m1 → 0 < cp1 → m1 * cp1 < m2 * cp2 →
    thermalTempRise Q m2 cp2 < thermalTempRise Q m1 cp1)

end PactPhysics.Laws.Thermo
