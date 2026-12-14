import PactPhysics.Laws.Mass.Challenge

/-!
# Law 1 — Conservation of Mass & Stoichiometric Ledgers Proofs (`PactPhysics.Laws.Mass.Proof`)

Machine-checked Lean 4 proofs discharging every theorem specification declared in
`PactPhysics.Laws.Mass.Challenge`. Zero `sorry`, zero `native_decide`, standard axioms only.
-/

namespace PactPhysics.Laws.Mass

open PactPhysics.Foundation
open PactPhysics.Matter

private theorem sumRat_scale (M : Rat) (ws : List Rat) :
    sumRat (ws.map (fun w => w * M)) = sumRat ws * M := by
  induction ws with
  | nil => simp [sumRat]
  | cons hd tl ih =>
    simp only [List.map_cons, sumRat]
    rw [ih]
    grind

private theorem sumRat_zeros (xs : List Rat) (h : ∀ x ∈ xs, x = 0) : sumRat xs = 0 := by
  induction xs with
  | nil => rfl
  | cons hd tl ih =>
    simp only [sumRat]
    have hhd : hd = 0 := h hd (List.mem_cons_self)
    have htl : sumRat tl = 0 := ih (fun x hx => h x (List.mem_cons_of_mem hd hx))
    rw [hhd, htl]
    grind

theorem multi_component_mass_conservation : multi_component_mass_conservation_spec := by
  constructor
  · intro streams hbal
    have heq : totalMassIn streams = totalMassOut streams := by
      unfold totalMassIn totalMassOut
      induction streams with
      | nil => rfl
      | cons hd tl ih =>
        simp only [List.map_cons, sumRat]
        have hhd : hd.massIn = hd.massOut := hbal hd List.mem_cons_self
        have htl := ih (fun s hs => hbal s (List.mem_cons_of_mem hd hs))
        rw [hhd, htl]
    exact ⟨heq, by unfold netAccumulation; rw [heq]; grind⟩
  · intro streams
    unfold netAccumulation
    constructor <;> intro h <;> grind

theorem stoichiometric_closure_conservation : stoichiometric_closure_conservation_spec := by
  intro M ws hM hnonneg hsum
  constructor
  · intro m hm
    rw [List.mem_map] at hm
    rcases hm with ⟨w, hw, rfl⟩
    exact Rat.mul_nonneg (hnonneg w hw) hM
  · rw [sumRat_scale, hsum]
    grind

theorem zero_water_cooling_closed_loop : zero_water_cooling_closed_loop_spec := by
  intro inv0 s hmk hbd hev hcirc
  constructor
  · unfold CoolingLoopStep.netExternalLoss
    rw [hbd, hev]
    grind
  · intro n
    induction n with
    | zero => rfl
    | succ k ih =>
      unfold loopInventoryAfter CoolingLoopStep.nextInventory
      rw [ih, hmk, hbd, hev, hcirc]
      grind

private theorem ledger_residual_eq_sum (entries : List LedgerEntry) :
    ledgerTotalResidual entries = sumRat (entries.map LedgerEntry.residual) := by
  induction entries with
  | nil =>
    unfold ledgerTotalResidual ledgerTotalInput ledgerTotalRetained
      ledgerTotalRecycled ledgerTotalEmitted sumRat
    simp
    grind
  | cons hd tl ih =>
    unfold ledgerTotalResidual ledgerTotalInput ledgerTotalRetained
      ledgerTotalRecycled ledgerTotalEmitted at ih ⊢
    simp only [List.map_cons, sumRat, LedgerEntry.residual] at ih ⊢
    grind

theorem carbon_material_ledger_conservation : carbon_material_ledger_conservation_spec := by
  refine ⟨ledger_residual_eq_sum, ?_, ?_⟩
  · intro entries hzero
    have hres : ledgerTotalResidual entries = 0 := by
      rw [ledger_residual_eq_sum]
      apply sumRat_zeros
      intro x hx
      rw [List.mem_map] at hx
      rcases hx with ⟨e, he, rfl⟩
      exact hzero e he
    refine ⟨?_, hres⟩
    unfold ledgerTotalResidual at hres
    grind
  · intro entries bad hzero hbad
    rw [ledger_residual_eq_sum]
    simp only [List.map_cons, sumRat]
    have htl : sumRat (entries.map LedgerEntry.residual) = 0 := by
      apply sumRat_zeros
      intro x hx
      rw [List.mem_map] at hx
      rcases hx with ⟨e, he, rfl⟩
      exact hzero e he
    rw [htl]
    grind

end PactPhysics.Laws.Mass
