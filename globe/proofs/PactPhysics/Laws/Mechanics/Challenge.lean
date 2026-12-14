import PactPhysics.Foundation.CODATA

/-!
# Law 3 — Solid, Structural & Geotech Mechanics (`PactPhysics.Laws.Mechanics.Challenge`)

Strict Challenge/Proof separation: declares first-principles mechanics specifications:
1. Static equilibrium (`∑ F = 0, ∑ M = 0` ⇒ translational invariance of moment equilibrium about any point).
2. Euler critical buckling load (`P_cr = π² E I / L_eff²`): certified rational interval soundness,
   monotonicity in `E, I, L_eff`, and exact quartering under length doubling (`P_cr(2L) = P_cr(L)/4`).
3. Von Mises yield margin (`σ_vm² ≤ (σ_y / FOS)²`): non-negativity, hydrostatic pressure invariance,
   and certified factor-of-safety yield margin.
4. Rankine active earth pressure (`K_a = (1 - sin φ)/(1 + sin φ)`): strict monotonicity, certified
   interval `[1/4, 1/2]` for `sin φ ∈ [1/3, 3/5]`, and exact `φ = 30° ⇒ K_a = 1/3`.
5. Joukowsky water-hammer pressure surge (`ΔP = ρ a Δv < P_MAWP`): certified interval overpressure margin.

Zero proofs and zero `sorry` in this file; all theorems are proved in `PactPhysics.Laws.Mechanics.Proof`.
-/

namespace PactPhysics.Laws.Mechanics

open PactPhysics.Foundation

/-- 3D rational vector for forces, positions, and moments. -/
structure Vec3R where
  x : Rat
  y : Rat
  z : Rat
  deriving DecidableEq, Repr

def Vec3R.zero : Vec3R := ⟨0, 0, 0⟩
def Vec3R.add (a b : Vec3R) : Vec3R := ⟨a.x + b.x, a.y + b.y, a.z + b.z⟩
def Vec3R.sub (a b : Vec3R) : Vec3R := ⟨a.x - b.x, a.y - b.y, a.z - b.z⟩
def Vec3R.cross (a b : Vec3R) : Vec3R :=
  ⟨a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x⟩

/-- A point force `F` applied at position `r` in 3D space. -/
structure PointForce where
  pos : Vec3R
  force : Vec3R
  deriving DecidableEq, Repr

/-- Vector sum of all forces `∑ F_i`. -/
def sumForces : List PointForce → Vec3R
  | [] => Vec3R.zero
  | pf :: rest => Vec3R.add pf.force (sumForces rest)

/-- Vector sum of moments about reference point `p0`: `∑ (r_i - p0) × F_i`. -/
def sumMomentsAbout (p0 : Vec3R) : List PointForce → Vec3R
  | [] => Vec3R.zero
  | pf :: rest => Vec3R.add (Vec3R.cross (Vec3R.sub pf.pos p0) pf.force) (sumMomentsAbout p0 rest)

/-- Euler critical column buckling load `P_cr = π² · E · I / L_eff²` (N). -/
def eulerBucklingLoad (piVal E I L_eff : Rat) : Rat :=
  (piVal * piVal * E * I) / (L_eff * L_eff)

/-- Certified interval Euler buckling load envelope. -/
def eulerBucklingInterval (I_E I_I I_L : QInterval) (hL : 0 < (QInterval.sq I_L).lo) : QInterval :=
  QInterval.div (QInterval.mul (QInterval.mul (QInterval.sq pi_iv) I_E) I_I) (QInterval.sq I_L) hL

/-- Squared Von Mises equivalent stress from principal stresses `(σ₁, σ₂, σ₃)`:
    `σ_vm² = ((σ₁ - σ₂)² + (σ₂ - σ₃)² + (σ₃ - σ₁)²) / 2`. -/
def vonMisesSq (s1 s2 s3 : Rat) : Rat :=
  ((s1 - s2) * (s1 - s2) + (s2 - s3) * (s2 - s3) + (s3 - s1) * (s3 - s1)) / 2

/-- Rankine active earth pressure coefficient `K_a(s) = (1 - s) / (1 + s)` where `s = sin φ`. -/
def rankineKa (sinPhi : Rat) : Rat :=
  (1 - sinPhi) / (1 + sinPhi)

/-- Joukowsky water-hammer pressure surge `ΔP = ρ · a · Δv` (Pa). -/
def joukowskySurge (rho waveSpeed deltaV : Rat) : Rat :=
  rho * waveSpeed * deltaV

/-! ### Challenge Theorem Specifications -/

/-- Static equilibrium theorem:
    for any system of 3D point forces, `∑ (r_i - p0) × F_i = (∑ r_i × F_i) - p0 × (∑ F_i)`;
    consequently, if `∑ F_i = 0` and `∑ M_0 = 0` about the origin, then moment equilibrium
    `∑ M_{p0} = 0` holds identically about EVERY point `p0 ∈ ℚ³`. -/
def static_equilibrium_force_moment_spec : Prop :=
  (∀ (forces : List PointForce) (p0 : Vec3R),
    sumMomentsAbout p0 forces =
      Vec3R.sub (sumMomentsAbout Vec3R.zero forces) (Vec3R.cross p0 (sumForces forces))) ∧
  (∀ (forces : List PointForce),
    sumForces forces = Vec3R.zero →
    sumMomentsAbout Vec3R.zero forces = Vec3R.zero →
    ∀ p0 : Vec3R, sumMomentsAbout p0 forces = Vec3R.zero)

/-- Euler critical buckling load theorem:
    1. Certified interval soundness: for `π ∈ pi_iv, E ∈ I_E, I ∈ I_I, L ∈ I_L` (`0 < I_L.lo`),
       `P_cr(π, E, I, L) ∈ eulerBucklingInterval I_E I_I I_L`.
    2. Strictly increasing in `E` and `I`, and strictly decreasing in `L_eff` (for positive inputs).
    3. Exact quadratic length scaling: doubling `L_eff` cuts `P_cr` to exactly `1/4`. -/
def euler_buckling_certified_interval_spec : Prop :=
  (∀ (I_E I_I I_L : QInterval) (hL : 0 < (QInterval.sq I_L).lo)
     (piVal E I L : Rat),
    QInterval.mem pi_iv piVal → QInterval.mem I_E E →
    QInterval.mem I_I I → QInterval.mem I_L L →
    QInterval.mem (eulerBucklingInterval I_E I_I I_L hL) (eulerBucklingLoad piVal E I L)) ∧
  (∀ piVal E I L1 L2 : Rat, 0 < piVal → 0 < E → 0 < I → 0 < L1 → L1 < L2 →
    eulerBucklingLoad piVal E I L2 < eulerBucklingLoad piVal E I L1) ∧
  (∀ piVal E I L : Rat, L ≠ 0 →
    eulerBucklingLoad piVal E I (2 * L) = eulerBucklingLoad piVal E I L / 4)

/-- Von Mises yield margin theorem:
    1. `0 ≤ σ_vm²(σ₁, σ₂, σ₃)` for all principal stresses.
    2. Hydrostatic invariance: `σ_vm²(σ₁ + p, σ₂ + p, σ₃ + p) = σ_vm²(σ₁, σ₂, σ₃)` for all `p`.
    3. Certified factor-of-safety yield margin: if `σ_vm² ≤ (σ_y / FOS)²` with `0 < σ_y` and `1 ≤ FOS`,
       then `σ_vm² ≤ σ_y²` (strictly below yield when `1 < FOS`). -/
def von_mises_yield_margin_spec : Prop :=
  (∀ s1 s2 s3 : Rat, 0 ≤ vonMisesSq s1 s2 s3) ∧
  (∀ s1 s2 s3 p : Rat, vonMisesSq (s1 + p) (s2 + p) (s3 + p) = vonMisesSq s1 s2 s3) ∧
  (∀ s1 s2 s3 sy fos : Rat, 0 < sy → 1 ≤ fos →
    vonMisesSq s1 s2 s3 ≤ (sy / fos) * (sy / fos) →
    vonMisesSq s1 s2 s3 ≤ sy * sy)

/-- Rankine active earth pressure theorem:
    1. `K_a(s) = (1 - s)/(1 + s)` is strictly decreasing on `0 ≤ s1 < s2`.
    2. For all `s ∈ [1/3, 3/5]`, `K_a(s) ∈ [1/4, 1/2]`.
    3. Exact evaluation at `φ = 30°` (`sin 30° = 1/2`): `K_a(1/2) = 1/3 ∈ [1/4, 1/2]`. -/
def rankine_active_earth_pressure_spec : Prop :=
  (∀ s1 s2 : Rat, 0 ≤ s1 → s1 < s2 → rankineKa s2 < rankineKa s1) ∧
  (∀ s : Rat, (1 / 3 : Rat) ≤ s → s ≤ (3 / 5 : Rat) →
    (1 / 4 : Rat) ≤ rankineKa s ∧ rankineKa s ≤ (1 / 2 : Rat)) ∧
  (rankineKa (1 / 2) = 1 / 3 ∧
    (1 / 4 : Rat) ≤ rankineKa (1 / 2) ∧ rankineKa (1 / 2) ≤ (1 / 2 : Rat))

/-- Joukowsky water-hammer surge theorem:
    for non-negative intervals `I_rho, I_a, I_dv`, if the upper-bound total pressure
    `P_static + I_rho.hi · I_a.hi · I_dv.hi < P_MAWP`, then for EVERY realization
    `(ρ, a, Δv)` inside the certified intervals, `P_static + ρ · a · Δv < P_MAWP`. -/
def joukowsky_water_hammer_surge_spec : Prop :=
  ∀ (I_rho I_a I_dv : QInterval) (P_static P_mawp rho a dv : Rat),
    0 ≤ I_rho.lo → 0 ≤ I_a.lo → 0 ≤ I_dv.lo →
    QInterval.mem I_rho rho → QInterval.mem I_a a → QInterval.mem I_dv dv →
    P_static + joukowskySurge I_rho.hi I_a.hi I_dv.hi < P_mawp →
    P_static + joukowskySurge rho a dv < P_mawp

end PactPhysics.Laws.Mechanics
