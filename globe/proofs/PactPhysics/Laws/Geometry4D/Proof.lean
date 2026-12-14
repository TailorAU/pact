import PactPhysics.Laws.Geometry4D.Challenge

/-!
# Law 5 — 3D/4D Spacetime Geometry, SAT Clash-Freedom & Confidential Seam Clearance Proofs (`PactPhysics.Laws.Geometry4D.Proof`)

Machine-checked Lean 4 proofs discharging every theorem specification declared in
`PactPhysics.Laws.Geometry4D.Challenge`. Zero `sorry`, zero `native_decide`, standard axioms only.
-/

namespace PactPhysics.Laws.Geometry4D

theorem sat_3d_separated_implies_disjoint : sat_3d_separated_implies_disjoint_spec := by
  intro a b hsep p ⟨ha, hb⟩
  unfold separated3D at hsep
  unfold Box3D.contains at ha hb
  rcases hsep with h | h | h | h | h | h <;> grind

theorem sat_3d_separated_iff_disjoint : sat_3d_separated_iff_disjoint_spec := by
  intro a b
  constructor
  · intro hsep ⟨p, ha, hb⟩
    exact sat_3d_separated_implies_disjoint a b hsep p ⟨ha, hb⟩
  · intro hno
    -- Contrapositive: if not separated along X, Y, or Z, construct explicit overlap point
    -- p = (max a.xMin b.xMin, max a.yMin b.yMin, max a.zMin b.zMin) ∈ a ∩ b.
    by_cases hsep : separated3D a b
    · exact hsep
    · exfalso
      apply hno
      unfold separated3D at hsep
      have hx1 : b.xMin ≤ a.xMax := by grind
      have hx2 : a.xMin ≤ b.xMax := by grind
      have hy1 : b.yMin ≤ a.yMax := by grind
      have hy2 : a.yMin ≤ b.yMax := by grind
      have hz1 : b.zMin ≤ a.zMax := by grind
      have hz2 : a.zMin ≤ b.zMax := by grind
      have hax := a.validX; have hbx := b.validX
      have hay := a.validY; have hby := b.validY
      have haz := a.validZ; have hbz := b.validZ
      let px : Rat := if a.xMin ≤ b.xMin then b.xMin else a.xMin
      let py : Rat := if a.yMin ≤ b.yMin then b.yMin else a.yMin
      let pz : Rat := if a.zMin ≤ b.zMin then b.zMin else a.zMin
      refine ⟨⟨px, py, pz⟩, ?_, ?_⟩
      · unfold Box3D.contains
        dsimp only [px, py, pz]
        refine ⟨?_, ?_, ?_, ?_, ?_, ?_⟩ <;> split <;> grind
      · unfold Box3D.contains
        dsimp only [px, py, pz]
        refine ⟨?_, ?_, ?_, ?_, ?_, ?_⟩ <;> split <;> grind

theorem corridor_4d_time_disjoint_no_collision : corridor_4d_time_disjoint_no_collision_spec := by
  intro a b htd p t ⟨⟨_, hat⟩, ⟨_, hbt⟩⟩
  unfold timeDisjoint at htd
  unfold TimeWindow.contains at hat hbt
  rcases htd with h | h <;> grind

theorem corridor_4d_spacetime_separated_iff_disjoint :
    corridor_4d_spacetime_separated_iff_disjoint_spec := by
  intro a b
  constructor
  · intro hsep ⟨p, t, ha, hb⟩
    unfold separated4D at hsep
    rcases hsep with h3d | htd
    · exact sat_3d_separated_implies_disjoint a.box b.box h3d p ⟨ha.1, hb.1⟩
    · exact corridor_4d_time_disjoint_no_collision a b htd p t ⟨ha, hb⟩
  · intro hno
    by_cases h3d : separated3D a.box b.box
    · exact Or.inl h3d
    · by_cases htd : timeDisjoint a.window b.window
      · exact Or.inr htd
      · exfalso
        -- Both 3D boxes and time windows overlap ⇒ construct explicit spacetime witness (p, t)
        have hp_exists : ∃ p : Point3D, a.box.contains p ∧ b.box.contains p := by
          by_cases he : ∃ p : Point3D, a.box.contains p ∧ b.box.contains p
          · exact he
          · exfalso
            exact h3d ((sat_3d_separated_iff_disjoint a.box b.box).mpr he)
        rcases hp_exists with ⟨p, hpa, hpb⟩
        unfold timeDisjoint at htd
        have ht1 : b.window.tStart ≤ a.window.tEnd := by grind
        have ht2 : a.window.tStart ≤ b.window.tEnd := by grind
        have hva := a.window.valid
        have hvb := b.window.valid
        let t : Rat := if a.window.tStart ≤ b.window.tStart then b.window.tStart else a.window.tStart
        have hta : a.window.contains t := by
          unfold TimeWindow.contains; dsimp only [t]; split <;> grind
        have htb : b.window.contains t := by
          unfold TimeWindow.contains; dsimp only [t]; split <;> grind
        exact hno ⟨p, t, ⟨hpa, hta⟩, ⟨hpb, htb⟩⟩

theorem cross_seam_confidential_boundary_clearance :
    cross_seam_confidential_boundary_clearance_spec := by
  intro envA envB subA subB gap hgap hclear hsubA hsubB
  unfold Box3D.subset at hsubA hsubB
  unfold separatedWithClearance at hclear
  have hsub_clear : separatedWithClearance subA subB gap := by
    unfold separatedWithClearance
    rcases hclear with h | h | h | h | h | h
    · exact Or.inl (by grind)
    · exact Or.inr (Or.inl (by grind))
    · exact Or.inr (Or.inr (Or.inl (by grind)))
    · exact Or.inr (Or.inr (Or.inr (Or.inl (by grind))))
    · exact Or.inr (Or.inr (Or.inr (Or.inr (Or.inl (by grind)))))
    · exact Or.inr (Or.inr (Or.inr (Or.inr (Or.inr (by grind)))))
  have hsub_sep : separated3D subA subB := by
    unfold separatedWithClearance at hsub_clear
    unfold separated3D
    rcases hsub_clear with h | h | h | h | h | h
    · exact Or.inl (by grind)
    · exact Or.inr (Or.inl (by grind))
    · exact Or.inr (Or.inr (Or.inl (by grind)))
    · exact Or.inr (Or.inr (Or.inr (Or.inl (by grind))))
    · exact Or.inr (Or.inr (Or.inr (Or.inr (Or.inl (by grind)))))
    · exact Or.inr (Or.inr (Or.inr (Or.inr (Or.inr (by grind)))))
  exact ⟨hsub_clear, hsub_sep, sat_3d_separated_implies_disjoint subA subB hsub_sep⟩

end PactPhysics.Laws.Geometry4D
