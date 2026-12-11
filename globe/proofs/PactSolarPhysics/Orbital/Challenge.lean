import PactSolarPhysics.Foundation.Interval
import PactSolarPhysics.Foundation.Units
import PactSolarPhysics.Foundation.Constants

/-!
# Domain 1 — Orbital Mechanics Challenge Specification (`PactSolarPhysics.Orbital.Challenge`)

Strict Challenge/Proof separation: this file contains ONLY clean mathematical types,
physical definitions, and exact theorem specifications (`Prop`). Zero proofs and zero `sorry`.
Every specification here is discharged in `PactSolarPhysics.Orbital.Proof`.
-/

namespace PactSolarPhysics.Orbital

open PactSolarPhysics.Foundation

/-- Three-dimensional Euclidean vector over exact rationals (heliocentric or body-centric). -/
structure Vec3 where
  x : Rat
  y : Rat
  z : Rat
  deriving DecidableEq, Repr

namespace Vec3

def zero : Vec3 := ⟨0, 0, 0⟩

def add (u v : Vec3) : Vec3 := ⟨u.x + v.x, u.y + v.y, u.z + v.z⟩

def sub (u v : Vec3) : Vec3 := ⟨u.x - v.x, u.y - v.y, u.z - v.z⟩

def scale (k : Rat) (u : Vec3) : Vec3 := ⟨k * u.x, k * u.y, k * u.z⟩

def dot (u v : Vec3) : Rat := u.x * v.x + u.y * v.y + u.z * v.z

def cross (u v : Vec3) : Vec3 :=
  ⟨u.y * v.z - u.z * v.y,
   u.z * v.x - u.x * v.z,
   u.x * v.y - u.y * v.x⟩

def normSq (u : Vec3) : Rat := dot u u

end Vec3

/-- Specific orbital angular momentum `h = r × v`. -/
def angMom (r v : Vec3) : Vec3 := Vec3.cross r v

/-- Instantaneous time derivative of specific angular momentum `dh/dt = r × a + v × v`. -/
def angMomDeriv (r v a : Vec3) : Vec3 := Vec3.add (Vec3.cross r a) (Vec3.cross v v)

/-- Perihelion distance `r_p = a (1 - e)`. -/
def perihelion (a e : Rat) : Rat := a * (1 - e)

/-- Aphelion distance `r_a = a (1 + e)`. -/
def aphelion (a e : Rat) : Rat := a * (1 + e)

/-- Polar conic-section orbital radius `r(ν) = a (1 - e²) / (1 + e cos ν)`. -/
def ellipseRadius (a e cosNu : Rat) : Rat :=
  a * (1 - e * e) / (1 + e * cosNu)

/-- Specific orbital mechanical energy `ε = -μ / (2a)` for a bound Keplerian ellipse. -/
def specificEnergy (mu a : Rat) : Rat := -(mu / (2 * a))

/-- Vis-Viva squared orbital speed `v² = μ (2/r - 1/a)`. -/
def visVivaSpeedSq (mu a r : Rat) : Rat := mu * (2 / r - 1 / a)

/-- Derivative of Kepler's equation `dM/dE = 1 - e cos E`. -/
def keplerDeriv (e cosE : Rat) : Rat := 1 - e * cosE

/-- Kepler's equation `M(E) = E - e sin(E)` parameterized by a 1-Lipschitz sine model. -/
def keplerMeanAnomaly (e : Rat) (sinFn : Rat → Rat) (E : Rat) : Rat :=
  E - e * sinFn E

/-- Direct 1-Lipschitz formulation for ordered pairs `x ≤ y`,
    the exact contraction property satisfied by real `sin` via the Mean Value Theorem (`|cos| ≤ 1`). -/
def IsOneLipschitzOrdered (f : Rat → Rat) : Prop :=
  ∀ x y : Rat, x ≤ y → -(y - x) ≤ f y - f x ∧ f y - f x ≤ y - x

/-- Interval perihelion `Ia * (1 - Ie)` computed via sound `Interval` arithmetic. -/
def intervalPerihelion (Ia Ie : Interval) : Interval :=
  Interval.mul Ia (Interval.sub (Interval.point 1) Ie)

/-- Interval aphelion `Ia * (1 + Ie)` computed via sound `Interval` arithmetic. -/
def intervalAphelion (Ia Ie : Interval) : Interval :=
  Interval.mul Ia (Interval.add (Interval.point 1) Ie)

/-- Exact J2000 NASA JPL Standish Keplerian `(a, e)` parameters matching `globe/src/slices/solar/ephemeris.ts`. -/
structure J2000OrbitParams where
  a : Rat
  e : Rat
  a_pos : 0 < a
  e_nonneg : 0 ≤ e
  e_lt_one : e < 1

def mercuryJ2000 : J2000OrbitParams := ⟨38709927 / 100000000, 20563593 / 100000000, by grind, by grind, by grind⟩
def venusJ2000   : J2000OrbitParams := ⟨72333566 / 100000000, 677672 / 100000000, by grind, by grind, by grind⟩
def earthJ2000   : J2000OrbitParams := ⟨100000261 / 100000000, 1671123 / 100000000, by grind, by grind, by grind⟩
def marsJ2000    : J2000OrbitParams := ⟨152371034 / 100000000, 9339410 / 100000000, by grind, by grind, by grind⟩
def ceresJ2000   : J2000OrbitParams := ⟨276750591 / 100000000, 7582277 / 100000000, by grind, by grind, by grind⟩
def jupiterJ2000 : J2000OrbitParams := ⟨5202887 / 1000000, 4838624 / 100000000, by grind, by grind, by grind⟩
def saturnJ2000  : J2000OrbitParams := ⟨953667594 / 100000000, 5386179 / 100000000, by grind, by grind, by grind⟩
def uranusJ2000  : J2000OrbitParams := ⟨1918916464 / 100000000, 4725744 / 100000000, by grind, by grind, by grind⟩
def neptuneJ2000 : J2000OrbitParams := ⟨3006992276 / 100000000, 859048 / 100000000, by grind, by grind, by grind⟩
def plutoJ2000   : J2000OrbitParams := ⟨3948211675 / 100000000, 24882730 / 100000000, by grind, by grind, by grind⟩
def moonMeanKm   : J2000OrbitParams := ⟨384400, 549 / 10000, by grind, by grind, by grind⟩

/-! ### Challenge Theorem Specifications -/

/-- Position lies strictly in the orbital plane orthogonal to `h = r × v`. -/
def planar_orbit_position_orthogonal_spec : Prop :=
  ∀ r v : Vec3, Vec3.dot r (angMom r v) = 0

/-- Velocity lies strictly in the orbital plane orthogonal to `h = r × v`. -/
def planar_orbit_velocity_orthogonal_spec : Prop :=
  ∀ r v : Vec3, Vec3.dot v (angMom r v) = 0

/-- Any central-force acceleration `a = k · r` exerts zero specific torque, conserving `h`: `dh/dt = 0`. -/
def central_force_conserves_angMom_spec : Prop :=
  ∀ (r v : Vec3) (k : Rat), angMomDeriv r v (Vec3.scale k r) = Vec3.zero

/-- Perihelion plus aphelion equals the major axis `2a`. -/
def apsides_sum_twice_semimajor_spec : Prop :=
  ∀ a e : Rat, perihelion a e + aphelion a e = 2 * a

/-- For any bound ellipse (`a > 0`, `0 ≤ e < 1`) and true anomaly cosine `cos ν ∈ [-1, 1]`,
    the orbital radius is strictly positive and bounded between perihelion and aphelion. -/
def ellipse_radius_bounds_spec : Prop :=
  ∀ (a e cosNu : Rat),
    0 < a → 0 ≤ e → e < 1 → -1 ≤ cosNu → cosNu ≤ 1 →
    0 < perihelion a e ∧
    perihelion a e ≤ ellipseRadius a e cosNu ∧
    ellipseRadius a e cosNu ≤ aphelion a e

/-- Bound Keplerian ellipses have strictly negative specific orbital energy `ε = -μ/(2a) < 0`
    and obey exact Vis-Viva mechanical energy conservation `v²/2 - μ/r = ε` at every `r > 0`. -/
def vis_viva_bound_energy_spec : Prop :=
  ∀ (mu a r : Rat),
    0 < mu → 0 < a → 0 < r →
    specificEnergy mu a < 0 ∧
    visVivaSpeedSq mu a r / 2 - mu / r = specificEnergy mu a

/-- For any eccentric bound orbit (`0 < e < 1`), orbital speed squared is strictly positive at
    aphelion and strictly higher at perihelion than at aphelion (`v_p² > v_a² > 0`). -/
def perihelion_faster_than_aphelion_spec : Prop :=
  ∀ (mu a e : Rat),
    0 < mu → 0 < a → 0 < e → e < 1 →
    0 < visVivaSpeedSq mu a (aphelion a e) ∧
    visVivaSpeedSq mu a (aphelion a e) < visVivaSpeedSq mu a (perihelion a e)

/-- The derivative of Kepler's equation `1 - e cos E` is uniformly bounded below by `1 - e > 0`. -/
def kepler_deriv_strictly_positive_spec : Prop :=
  ∀ (e cosE : Rat),
    0 ≤ e → e < 1 → -1 ≤ cosE → cosE ≤ 1 →
    0 < 1 - e ∧ 1 - e ≤ keplerDeriv e cosE

/-- For any `0 ≤ e < 1` and any 1-Lipschitz sine function, Kepler's equation `M = E - e sin E`
    is strictly increasing in `E` and therefore admits at most one eccentric anomaly root `E`. -/
def kepler_strict_monotonicity_and_uniqueness_spec : Prop :=
  ∀ (e : Rat) (sinFn : Rat → Rat),
    0 ≤ e → e < 1 → IsOneLipschitzOrdered sinFn →
    (∀ E1 E2 : Rat, E1 < E2 → keplerMeanAnomaly e sinFn E1 < keplerMeanAnomaly e sinFn E2) ∧
    (∀ E1 E2 : Rat, keplerMeanAnomaly e sinFn E1 = keplerMeanAnomaly e sinFn E2 → E1 = E2)

/-- Soundness of certified interval orbital envelopes: for any parameter uncertainty intervals
    `Ia` (with `0 < Ia.lo`) and `Ie` (with `0 ≤ Ie.lo`, `Ie.hi < 1`), every orbital radius
    `ellipseRadius a e cosNu` for `a ∈ Ia`, `e ∈ Ie`, `cosNu ∈ [-1, 1]` lies inside any `target`
    enclosing `[(intervalPerihelion Ia Ie).lo, (intervalAphelion Ia Ie).hi]`. -/
def interval_orbit_envelope_sound_spec : Prop :=
  ∀ (Ia Ie target : Interval),
    0 < Ia.lo → 0 ≤ Ie.lo → Ie.hi < 1 →
    target.lo ≤ (intervalPerihelion Ia Ie).lo →
    (intervalAphelion Ia Ie).hi ≤ target.hi →
    ∀ a e cosNu : Rat,
      Ia.contains a → Ie.contains e → -1 ≤ cosNu → cosNu ≤ 1 →
      target.contains (ellipseRadius a e cosNu)

/-- Certified J2000 distance envelopes (AU for heliocentric bodies; km for geocentric Moon)
    across all 8 planets, Ceres, Pluto, and the Moon for every true anomaly `cos ν ∈ [-1, 1]`. -/
def certified_j2000_planetary_envelopes_spec : Prop :=
  ∀ cosNu : Rat, -1 ≤ cosNu → cosNu ≤ 1 →
    (⟨307 / 1000, 467 / 1000, by grind⟩ : Interval).contains (ellipseRadius mercuryJ2000.a mercuryJ2000.e cosNu) ∧
    (⟨718 / 1000, 729 / 1000, by grind⟩ : Interval).contains (ellipseRadius venusJ2000.a venusJ2000.e cosNu) ∧
    (⟨983 / 1000, 1017 / 1000, by grind⟩ : Interval).contains (ellipseRadius earthJ2000.a earthJ2000.e cosNu) ∧
    (⟨1381 / 1000, 1667 / 1000, by grind⟩ : Interval).contains (ellipseRadius marsJ2000.a marsJ2000.e cosNu) ∧
    (⟨2557 / 1000, 2978 / 1000, by grind⟩ : Interval).contains (ellipseRadius ceresJ2000.a ceresJ2000.e cosNu) ∧
    (⟨4950 / 1000, 5459 / 1000, by grind⟩ : Interval).contains (ellipseRadius jupiterJ2000.a jupiterJ2000.e cosNu) ∧
    (⟨9020 / 1000, 10090 / 1000, by grind⟩ : Interval).contains (ellipseRadius saturnJ2000.a saturnJ2000.e cosNu) ∧
    (⟨1828 / 100, 2010 / 100, by grind⟩ : Interval).contains (ellipseRadius uranusJ2000.a uranusJ2000.e cosNu) ∧
    (⟨2981 / 100, 3033 / 100, by grind⟩ : Interval).contains (ellipseRadius neptuneJ2000.a neptuneJ2000.e cosNu) ∧
    (⟨2965 / 100, 4931 / 100, by grind⟩ : Interval).contains (ellipseRadius plutoJ2000.a plutoJ2000.e cosNu) ∧
    (⟨356400, 406700, by grind⟩ : Interval).contains (ellipseRadius moonMeanKm.a moonMeanKm.e cosNu)

/-- Meeus truncated lunar ephemeris lower bound matching `globe/src/slices/solar/ephemeris.ts`:
    `385,001 - 20,905 c₁ - 3,699 c₂ - 2,956 c₃ ≥ 356,400 km` for all `c₁, c₂, c₃ ∈ [-1, 1]`. -/
def meeus_lunar_perigee_lower_bound_spec : Prop :=
  ∀ c1 c2 c3 : Rat,
    -1 ≤ c1 → c1 ≤ 1 → -1 ≤ c2 → c2 ≤ 1 → -1 ≤ c3 → c3 ≤ 1 →
    (356400 : Rat) ≤ 385001 - 20905 * c1 - 3699 * c2 - 2956 * c3

end PactSolarPhysics.Orbital
