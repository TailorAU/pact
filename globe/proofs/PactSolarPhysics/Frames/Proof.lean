import PactSolarPhysics.Frames.Challenge

/-!
# Domain 2 — Planetary Reference Frames & Subsolar Geometry Proofs (`PactSolarPhysics.Frames.Proof`)

Machine-checked Lean 4 proofs discharging every theorem specification declared in
`PactSolarPhysics.Frames.Challenge`. Zero `sorry`, zero `native_decide`, standard axioms only.
-/

namespace PactSolarPhysics.Frames

open PactSolarPhysics.Foundation
open PactSolarPhysics.Orbital

theorem rotX_in_SO3 : rotX_in_SO3_spec := by
  intro c s hcs
  unfold Mat3.isSO3 Mat3.rotX Mat3.det Mat3.mul Mat3.transpose Mat3.id
  constructor
  · grind
  · congr 1 <;> grind

theorem rotY_in_SO3 : rotY_in_SO3_spec := by
  intro c s hcs
  unfold Mat3.isSO3 Mat3.rotY Mat3.det Mat3.mul Mat3.transpose Mat3.id
  constructor
  · grind
  · congr 1 <;> grind

theorem rotZ_in_SO3 : rotZ_in_SO3_spec := by
  intro c s hcs
  unfold Mat3.isSO3 Mat3.rotZ Mat3.det Mat3.mul Mat3.transpose Mat3.id
  constructor
  · grind
  · congr 1 <;> grind

theorem SO3_preserves_normSq : SO3_preserves_normSq_spec := by
  intro R v hR
  rcases hR with ⟨_, h_orth⟩
  rcases R with ⟨m00, m01, m02, m10, m11, m12, m20, m21, m22⟩
  rcases v with ⟨vx, vy, vz⟩
  unfold Mat3.mul Mat3.transpose Mat3.id at h_orth
  injection h_orth with e00 e01 e02 e10 e11 e12 e20 e21 e22
  unfold Vec3.normSq Vec3.dot Mat3.mulVec
  grind

theorem SO3_closed_under_mul : SO3_closed_under_mul_spec := by
  intro R1 R2 h1 h2
  rcases h1 with ⟨hd1, ho1⟩
  rcases h2 with ⟨hd2, ho2⟩
  rcases R1 with ⟨a00, a01, a02, a10, a11, a12, a20, a21, a22⟩
  rcases R2 with ⟨b00, b01, b02, b10, b11, b12, b20, b21, b22⟩
  unfold Mat3.det at hd1 hd2
  unfold Mat3.mul Mat3.transpose Mat3.id at ho1 ho2
  injection ho1 with o1_00 o1_01 o1_02 o1_10 o1_11 o1_12 o1_20 o1_21 o1_22
  injection ho2 with o2_00 o2_01 o2_02 o2_10 o2_11 o2_12 o2_20 o2_21 o2_22
  unfold Mat3.isSO3 Mat3.det Mat3.mul Mat3.transpose Mat3.id
  constructor
  · -- det(R1 * R2) = det(R1) * det(R2) = 1 * 1 = 1
    have hdet_mul :
        (a00 * b00 + a01 * b10 + a02 * b20) *
            ((a10 * b01 + a11 * b11 + a12 * b21) * (a20 * b02 + a21 * b12 + a22 * b22) -
             (a10 * b02 + a11 * b12 + a12 * b22) * (a20 * b01 + a21 * b11 + a22 * b21)) -
        (a00 * b01 + a01 * b11 + a02 * b21) *
            ((a10 * b00 + a11 * b10 + a12 * b20) * (a20 * b02 + a21 * b12 + a22 * b22) -
             (a10 * b02 + a11 * b12 + a12 * b22) * (a20 * b00 + a21 * b10 + a22 * b20)) +
        (a00 * b02 + a01 * b12 + a02 * b22) *
            ((a10 * b00 + a11 * b10 + a12 * b20) * (a20 * b01 + a21 * b11 + a22 * b21) -
             (a10 * b01 + a11 * b11 + a12 * b21) * (a20 * b00 + a21 * b10 + a22 * b20))
        = (a00 * (a11 * a22 - a12 * a21) - a01 * (a10 * a22 - a12 * a20) + a02 * (a10 * a21 - a11 * a20)) *
          (b00 * (b11 * b22 - b12 * b21) - b01 * (b10 * b22 - b12 * b20) + b02 * (b10 * b21 - b11 * b20)) := by
      grind
    rw [hdet_mul, hd1, hd2]
    grind
  · congr 1 <;> grind

theorem earth_obliquity_sidereal_in_SO3 : earth_obliquity_sidereal_in_SO3_spec := by
  intro cEps sEps cG sG v hEps hG
  have hSO3 : Mat3.isSO3 (Mat3.mul (Mat3.rotX cEps sEps) (Mat3.rotZ cG sG)) :=
    SO3_closed_under_mul _ _ (rotX_in_SO3 cEps sEps hEps) (rotZ_in_SO3 cG sG hG)
  exact ⟨hSO3, SO3_preserves_normSq _ v hSO3⟩

theorem enu_right_handed_in_SO3 : enu_right_handed_in_SO3_spec := by
  intro east up v he hu hdot
  have hSO3 : Mat3.isSO3 (Mat3.fromCols east up (Vec3.cross east up)) := by
    rcases east with ⟨ex, ey, ez⟩
    rcases up with ⟨ux, uy, uz⟩
    unfold Vec3.normSq at he hu
    unfold Vec3.dot at he hu hdot
    unfold Mat3.isSO3 Mat3.fromCols Vec3.cross Mat3.det Mat3.mul Mat3.transpose Mat3.id
    dsimp only
    constructor
    · -- Scalar triple product det [e | u | e × u] = ‖e × u‖² = ‖e‖²‖u‖² - (e·u)² = 1
      grind
    · congr 1 <;> grind
  exact ⟨hSO3, SO3_preserves_normSq _ v hSO3⟩

private theorem rat_sq_nonneg (x : Rat) : 0 ≤ x * x := by
  rcases @Rat.le_total 0 x with hx | hx
  · exact Rat.mul_nonneg hx hx
  · have h : 0 ≤ -x := by grind
    have h2 : 0 ≤ (-x) * (-x) := Rat.mul_nonneg h h
    grind

private theorem rat_sq_eq_zero_iff (x : Rat) : x * x = 0 ↔ x = 0 := by
  constructor
  · intro h
    by_cases hx : x = 0
    · exact hx
    · have hinv := Rat.mul_inv_cancel x hx
      have h1 : (x * x) * x⁻¹ = 0 * x⁻¹ := congrArg (· * x⁻¹) h
      grind
  · intro h; rw [h]; grind

private theorem vec3_normSq_nonneg (w : Vec3) : 0 ≤ Vec3.normSq w := by
  unfold Vec3.normSq Vec3.dot
  have hx := rat_sq_nonneg w.x
  have hy := rat_sq_nonneg w.y
  have hz := rat_sq_nonneg w.z
  grind

private theorem vec3_normSq_eq_zero_iff (w : Vec3) : Vec3.normSq w = 0 ↔ w = Vec3.zero := by
  rcases w with ⟨wx, wy, wz⟩
  unfold Vec3.normSq Vec3.dot Vec3.zero
  constructor
  · intro h
    have hx := rat_sq_nonneg wx
    have hy := rat_sq_nonneg wy
    have hz := rat_sq_nonneg wz
    have hwx : wx * wx = 0 := by grind
    have hwy : wy * wy = 0 := by grind
    have hwz : wz * wz = 0 := by grind
    have ex : wx = 0 := (rat_sq_eq_zero_iff wx).mp hwx
    have ey : wy = 0 := (rat_sq_eq_zero_iff wy).mp hwy
    have ez : wz = 0 := (rat_sq_eq_zero_iff wz).mp hwz
    subst ex; subst ey; subst ez; rfl
  · intro h
    injection h with ex ey ez
    subst ex; subst ey; subst ez; grind

theorem subsolar_unique_closest_point : subsolar_unique_closest_point_spec := by
  intro p d R hR hRd hp
  have hd_pos : 0 < d := by grind
  have hd_ne : d ≠ 0 := by grind
  have hd_inv : d * d⁻¹ = 1 := Rat.mul_inv_cancel d hd_ne
  have hRd_pos : 0 < R * d := Rat.mul_pos hR hd_pos
  have hRd_ne : R * d ≠ 0 := by grind
  have h_identity : ∀ u : Vec3, Vec3.normSq u = 1 →
      Vec3.normSq (Vec3.add p (Vec3.scale R u)) - (d - R) * (d - R) =
      R * d * Vec3.normSq (Vec3.sub u (sunUnitDir p d)) := by
    intro u hu
    rcases p with ⟨px, py, pz⟩
    rcases u with ⟨ux, uy, uz⟩
    unfold Vec3.normSq Vec3.dot at hp hu
    unfold sunUnitDir Vec3.normSq Vec3.dot Vec3.add Vec3.sub Vec3.scale
    dsimp only
    rw [Rat.div_def]
    grind
  refine ⟨?_, ?_, ?_⟩
  · -- ‖ŝ‖² = 1
    rcases p with ⟨px, py, pz⟩
    unfold Vec3.normSq Vec3.dot at hp
    unfold sunUnitDir Vec3.normSq Vec3.dot Vec3.scale
    dsimp only
    rw [Rat.div_def]
    grind
  · -- Global lower bound: ‖p + R u‖² ≥ (d - R)²
    intro u hu
    have hid := h_identity u hu
    have hnn := vec3_normSq_nonneg (Vec3.sub u (sunUnitDir p d))
    have hprod : 0 ≤ R * d * Vec3.normSq (Vec3.sub u (sunUnitDir p d)) :=
      Rat.mul_nonneg (by grind) hnn
    grind
  · -- Exact uniqueness: equality ↔ u = ŝ
    intro u hu
    have hid := h_identity u hu
    constructor
    · intro heq
      have hmul0 : R * d * Vec3.normSq (Vec3.sub u (sunUnitDir p d)) = 0 := by grind
      have hinv := Rat.mul_inv_cancel (R * d) hRd_ne
      have hnorm0 : Vec3.normSq (Vec3.sub u (sunUnitDir p d)) = 0 := by
        have hstep := congrArg ((R * d)⁻¹ * ·) hmul0
        grind
      have hsub0 : Vec3.sub u (sunUnitDir p d) = Vec3.zero :=
        (vec3_normSq_eq_zero_iff _).mp hnorm0
      rcases u with ⟨ux, uy, uz⟩
      unfold Vec3.sub Vec3.zero at hsub0
      injection hsub0 with ex ey ez
      cases hshat : sunUnitDir p d with
      | mk sx sy sz =>
        rw [hshat] at ex ey ez
        congr 1 <;> grind
    · intro heq
      subst heq
      have hsub : Vec3.sub (sunUnitDir p d) (sunUnitDir p d) = Vec3.zero := by
        cases sunUnitDir p d
        unfold Vec3.sub Vec3.zero
        congr 1 <;> grind
      have hnorm0 : Vec3.normSq (Vec3.sub (sunUnitDir p d) (sunUnitDir p d)) = 0 := by
        rw [hsub]
        unfold Vec3.normSq Vec3.dot Vec3.zero
        grind
      grind

theorem subsolar_tropic_declination_bound : subsolar_tropic_declination_bound_spec := by
  intro sinEps sinLambda hEps hLo hHi
  have h1 : sinEps * (-1) ≤ sinEps * sinLambda := Rat.mul_le_mul_of_nonneg_left hLo (by grind)
  have h2 : sinEps * sinLambda ≤ sinEps * 1 := Rat.mul_le_mul_of_nonneg_left hHi (by grind)
  grind

theorem subsolar_ground_speed_equator_vs_tropics : subsolar_ground_speed_equator_vs_tropics_spec := by
  constructor
  · intro vEq c1 c2 hv hlt
    unfold subsolarGroundSpeed
    have hpos : 0 < vEq * (c2 - c1) := Rat.mul_pos hv (by grind)
    grind
  · intro pi cosTropic hpi hcos
    unfold Interval.contains at hpi hcos
    unfold piInterval at hpi
    unfold cosTropicInterval at hcos
    unfold subsolarGroundSpeed R_earth_m seconds_per_day Interval.contains
    dsimp only at hpi hcos ⊢
    have h_vEq_lo : (4633 / 10 : Rat) ≤ 2 * pi * 6371000 / 86400 := by grind
    have h_vEq_hi : 2 * pi * 6371000 / 86400 ≤ (4634 / 10 : Rat) := by grind
    have h_vT_lo : (4250 / 10 : Rat) ≤ (2 * pi * 6371000 / 86400) * cosTropic := by
      have h1 : (4633 / 10 : Rat) * (9174 / 10000 : Rat) ≤ (2 * pi * 6371000 / 86400) * (9174 / 10000 : Rat) :=
        Rat.mul_le_mul_of_nonneg_right h_vEq_lo (by grind)
      have h2 : (2 * pi * 6371000 / 86400) * (9174 / 10000 : Rat) ≤ (2 * pi * 6371000 / 86400) * cosTropic :=
        Rat.mul_le_mul_of_nonneg_left hcos.1 (by grind)
      grind
    have h_vT_hi : (2 * pi * 6371000 / 86400) * cosTropic ≤ (4253 / 10 : Rat) := by
      have h1 : (2 * pi * 6371000 / 86400) * cosTropic ≤ (2 * pi * 6371000 / 86400) * (9176 / 10000 : Rat) :=
        Rat.mul_le_mul_of_nonneg_left hcos.2 (by grind)
      have h2 : (2 * pi * 6371000 / 86400) * (9176 / 10000 : Rat) ≤ (4634 / 10 : Rat) * (9176 / 10000 : Rat) :=
        Rat.mul_le_mul_of_nonneg_right h_vEq_hi (by grind)
      grind
    refine ⟨⟨h_vEq_lo, h_vEq_hi⟩, ⟨h_vT_lo, h_vT_hi⟩, ?_⟩
    grind

theorem solstice_dwell_denominator_monotone : solstice_dwell_denominator_monotone_spec := by
  intro sinEps sinPhi1 sinPhi2 h0 h12 h2e
  unfold solsticeDwellDenom
  have h_pos : 0 < (sinEps - sinPhi2) * (sinEps + sinPhi2) :=
    Rat.mul_pos (by grind) (by grind)
  have h_dec : 0 < (sinPhi2 - sinPhi1) * (sinPhi2 + sinPhi1) :=
    Rat.mul_pos (by grind) (by grind)
  grind

end PactSolarPhysics.Frames
