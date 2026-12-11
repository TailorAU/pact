import PactSolarPhysics.Foundation.Interval
import PactSolarPhysics.Foundation.Constants
import PactSolarPhysics.Orbital.Challenge

/-!
# Domain 2 — Planetary Reference Frames & Subsolar Geometry Challenge (`PactSolarPhysics.Frames.Challenge`)

Strict Challenge/Proof separation: defines 3×3 matrix algebra (`Mat3`), `SO(3)` rotation
invariants (GMST sidereal spin, Earth 23.43928° obliquity tilt, right-handed ENU placement
`East × Up = South`), exact subsolar nearest-point geometry, Tropic declination bounds,
equatorial vs. Tropic ground-speed bounds, and solstice dwell monotonicity.

Zero proofs and zero `sorry` in this file; all theorems are proved in `PactSolarPhysics.Frames.Proof`.
-/

namespace PactSolarPhysics.Frames

open PactSolarPhysics.Foundation
open PactSolarPhysics.Orbital

/-- 3×3 matrix over exact rationals in row-major order. -/
structure Mat3 where
  m00 : Rat
  m01 : Rat
  m02 : Rat
  m10 : Rat
  m11 : Rat
  m12 : Rat
  m20 : Rat
  m21 : Rat
  m22 : Rat
  deriving DecidableEq, Repr

namespace Mat3

def id : Mat3 :=
  ⟨1, 0, 0,
   0, 1, 0,
   0, 0, 1⟩

def transpose (A : Mat3) : Mat3 :=
  ⟨A.m00, A.m10, A.m20,
   A.m01, A.m11, A.m21,
   A.m02, A.m12, A.m22⟩

def mul (A B : Mat3) : Mat3 :=
  ⟨A.m00 * B.m00 + A.m01 * B.m10 + A.m02 * B.m20,
   A.m00 * B.m01 + A.m01 * B.m11 + A.m02 * B.m21,
   A.m00 * B.m02 + A.m01 * B.m12 + A.m02 * B.m22,
   A.m10 * B.m00 + A.m11 * B.m10 + A.m12 * B.m20,
   A.m10 * B.m01 + A.m11 * B.m11 + A.m12 * B.m21,
   A.m10 * B.m02 + A.m11 * B.m12 + A.m12 * B.m22,
   A.m20 * B.m00 + A.m21 * B.m10 + A.m22 * B.m20,
   A.m20 * B.m01 + A.m21 * B.m11 + A.m22 * B.m21,
   A.m20 * B.m02 + A.m21 * B.m12 + A.m22 * B.m22⟩

def mulVec (A : Mat3) (v : Vec3) : Vec3 :=
  ⟨A.m00 * v.x + A.m01 * v.y + A.m02 * v.z,
   A.m10 * v.x + A.m11 * v.y + A.m12 * v.z,
   A.m20 * v.x + A.m21 * v.y + A.m22 * v.z⟩

def det (A : Mat3) : Rat :=
  A.m00 * (A.m11 * A.m22 - A.m12 * A.m21)
  - A.m01 * (A.m10 * A.m22 - A.m12 * A.m20)
  + A.m02 * (A.m10 * A.m21 - A.m11 * A.m20)

/-- Right-handed special orthogonal group membership `SO(3)`: `det R = +1` and `Rᵀ R = I`. -/
def isSO3 (R : Mat3) : Prop :=
  det R = 1 ∧ mul (transpose R) R = id

/-- Elementary rotation around the X axis (e.g., Earth 23.43928° obliquity tilt). -/
def rotX (c s : Rat) : Mat3 :=
  ⟨1, 0,  0,
   0, c, -s,
   0, s,  c⟩

/-- Elementary rotation around the Y axis. -/
def rotY (c s : Rat) : Mat3 :=
  ⟨ c, 0, s,
    0, 1, 0,
   -s, 0, c⟩

/-- Elementary rotation around the Z axis (e.g., GMST sidereal spin). -/
def rotZ (c s : Rat) : Mat3 :=
  ⟨c, -s, 0,
   s,  c, 0,
   0,  0, 1⟩

/-- Matrix whose columns are `(e, u, s)` (right-handed WebGL2/glTF local tangent frame `East, Up, South`). -/
def fromCols (e u s : Vec3) : Mat3 :=
  ⟨e.x, u.x, s.x,
   e.y, u.y, s.y,
   e.z, u.z, s.z⟩

end Mat3

/-- Unit direction from a body at heliocentric position `p` (at distance `d > 0`) toward the Sun at the origin. -/
def sunUnitDir (p : Vec3) (d : Rat) : Vec3 :=
  Vec3.scale (-(1 / d)) p

/-- Subsolar ground speed along a parallel of latitude with cosine `cosPhi`: `v(φ) = v_eq * cos φ`. -/
def subsolarGroundSpeed (vEq cosPhi : Rat) : Rat :=
  vEq * cosPhi

/-- Arcsine solstice dwell denominator `sin²ε - sin²φ` governing annual zenith dwell density `1 / √(sin²ε - sin²φ)`. -/
def solsticeDwellDenom (sinEps sinPhi : Rat) : Rat :=
  sinEps * sinEps - sinPhi * sinPhi

/-- Certified rational enclosure of `π ∈ [3.1415926, 3.1415927]`. -/
def piInterval : Interval :=
  ⟨31415926 / 10000000, 31415927 / 10000000, by grind⟩

/-- Certified rational enclosure of `cos(23.43928°) ∈ [0.9174, 0.9176]` for Earth's Tropics. -/
def cosTropicInterval : Interval :=
  ⟨9174 / 10000, 9176 / 10000, by grind⟩

/-! ### Challenge Theorem Specifications -/

/-- Any X-axis rotation with `c² + s² = 1` lies strictly in `SO(3)`. -/
def rotX_in_SO3_spec : Prop :=
  ∀ c s : Rat, c * c + s * s = 1 → Mat3.isSO3 (Mat3.rotX c s)

/-- Any Y-axis rotation with `c² + s² = 1` lies strictly in `SO(3)`. -/
def rotY_in_SO3_spec : Prop :=
  ∀ c s : Rat, c * c + s * s = 1 → Mat3.isSO3 (Mat3.rotY c s)

/-- Any Z-axis rotation with `c² + s² = 1` lies strictly in `SO(3)`. -/
def rotZ_in_SO3_spec : Prop :=
  ∀ c s : Rat, c * c + s * s = 1 → Mat3.isSO3 (Mat3.rotZ c s)

/-- Every `SO(3)` rotation preserves Euclidean squared norms identically (zero distortion). -/
def SO3_preserves_normSq_spec : Prop :=
  ∀ (R : Mat3) (v : Vec3), Mat3.isSO3 R → Vec3.normSq (Mat3.mulVec R v) = Vec3.normSq v

/-- `SO(3)` is closed under composition (`det(R₁ R₂) = +1`, `(R₁ R₂)ᵀ (R₁ R₂) = I`). -/
def SO3_closed_under_mul_spec : Prop :=
  ∀ R1 R2 : Mat3, Mat3.isSO3 R1 → Mat3.isSO3 R2 → Mat3.isSO3 (Mat3.mul R1 R2)

/-- Earth's combined obliquity tilt and GMST sidereal spin `R_X(ε) · R_Z(GMST)` lies in `SO(3)`
    and preserves all vector norms (zero distortion and zero WebGL2 backface-culling inversion). -/
def earth_obliquity_sidereal_in_SO3_spec : Prop :=
  ∀ (cEps sEps cG sG : Rat) (v : Vec3),
    cEps * cEps + sEps * sEps = 1 →
    cG * cG + sG * sG = 1 →
    let R := Mat3.mul (Mat3.rotX cEps sEps) (Mat3.rotZ cG sG)
    Mat3.isSO3 R ∧ Vec3.normSq (Mat3.mulVec R v) = Vec3.normSq v

/-- Right-handed local surface placement frame `(East, Up, South)` where `South = East × Up`
    for orthonormal `East, Up` lies strictly in `SO(3)` (`det = +1`, `Mᵀ M = I`, norm-preserving). -/
def enu_right_handed_in_SO3_spec : Prop :=
  ∀ (east up v : Vec3),
    Vec3.normSq east = 1 →
    Vec3.normSq up = 1 →
    Vec3.dot east up = 0 →
    let M := Mat3.fromCols east up (Vec3.cross east up)
    Mat3.isSO3 M ∧ Vec3.normSq (Mat3.mulVec M v) = Vec3.normSq v

/-- Subsolar Point = Unique Closest Point to the Sun:
    For any sphere of radius `R > 0` at heliocentric position `p` with distance `d > R`
    (`‖p‖² = d²`) and unit Sun vector `ŝ = -p / d`:
    1. `‖ŝ‖² = 1`,
    2. `∀ u` with `‖u‖² = 1`, `‖p + R u‖² ≥ (d - R)²`,
    3. `‖p + R u‖² = (d - R)² ↔ u = ŝ` (uniqueness of the exact Subsolar Point). -/
def subsolar_unique_closest_point_spec : Prop :=
  ∀ (p : Vec3) (d R : Rat),
    0 < R → R < d → Vec3.normSq p = d * d →
    let sHat := sunUnitDir p d
    Vec3.normSq sHat = 1 ∧
    (∀ u : Vec3, Vec3.normSq u = 1 →
      (d - R) * (d - R) ≤ Vec3.normSq (Vec3.add p (Vec3.scale R u))) ∧
    (∀ u : Vec3, Vec3.normSq u = 1 →
      (Vec3.normSq (Vec3.add p (Vec3.scale R u)) = (d - R) * (d - R) ↔ u = sHat))

/-- Tropic Declination Bound: for obliquity sine `sin ε > 0` and ecliptic longitude sine `sin λ ∈ [-1, 1]`,
    solar declination `sin δ = sin ε · sin λ` stays bounded within `[-sin ε, +sin ε]`
    (zenith Sun never exceeds the Tropics of Cancer and Capricorn `±23.43928°`). -/
def subsolar_tropic_declination_bound_spec : Prop :=
  ∀ (sinEps sinLambda : Rat),
    0 < sinEps → -1 ≤ sinLambda → sinLambda ≤ 1 →
    -sinEps ≤ sinEps * sinLambda ∧ sinEps * sinLambda ≤ sinEps

/-- Subsolar Ground Speed peaks at the Equator and slows at the Tropics:
    1. Strictly increasing in `cos φ` (maximum at `cos 0 = 1`).
    2. For Earth (`R_earth = 6,371,000 m`, `86,400 s/day`, `π ∈ [3.1415926, 3.1415927]`,
       `cos(23.43928°) ∈ [0.9174, 0.9176]`):
       equatorial speed `∈ [463.3, 463.4] m/s`, Tropic speed `∈ [425.0, 425.3] m/s`,
       and Tropic speed is strictly less than equatorial speed. -/
def subsolar_ground_speed_equator_vs_tropics_spec : Prop :=
  (∀ vEq cosPhi1 cosPhi2 : Rat,
    0 < vEq → cosPhi1 < cosPhi2 →
    subsolarGroundSpeed vEq cosPhi1 < subsolarGroundSpeed vEq cosPhi2) ∧
  (∀ pi cosTropic : Rat,
    piInterval.contains pi → cosTropicInterval.contains cosTropic →
    let vEq := 2 * pi * R_earth_m.val / seconds_per_day.val
    let vTropic := subsolarGroundSpeed vEq cosTropic
    (⟨4633 / 10, 4634 / 10, by grind⟩ : Interval).contains vEq ∧
    (⟨4250 / 10, 4253 / 10, by grind⟩ : Interval).contains vTropic ∧
    vTropic < vEq)

/-- Solstice Dwell Monotonicity: the arcsine dwell denominator `sin²ε - sin²φ` stays strictly
    positive inside the Tropics and decreases strictly monotonically as `|sin φ|` approaches `sin ε`,
    proving longer annual zenith solar dwell at the desert-belt Tropics than at the Equator. -/
def solstice_dwell_denominator_monotone_spec : Prop :=
  ∀ (sinEps sinPhi1 sinPhi2 : Rat),
    0 ≤ sinPhi1 → sinPhi1 < sinPhi2 → sinPhi2 < sinEps →
    0 < solsticeDwellDenom sinEps sinPhi2 ∧
    solsticeDwellDenom sinEps sinPhi2 < solsticeDwellDenom sinEps sinPhi1

end PactSolarPhysics.Frames
