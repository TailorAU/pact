import PactPhysics.Foundation.CODATA
import PactPhysics.Matter.Materials

/-!
# Law 1 — Conservation of Mass & Stoichiometric Ledgers (`PactPhysics.Laws.Mass.Challenge`)

Strict Challenge/Proof separation: declares first-principles mass conservation specifications:
1. Multi-component mass balance (`∑ m_in = ∑ m_out` at steady state).
2. Stoichiometric mass-fraction closure (`∑ w_i = 1 ⇒ ∑ (w_i · M) = M` with non-negative species).
3. Zero-water closed-loop cooling mass balance (zero external withdrawal/discharge & invariant inventory).
4. Carbon / material ledger conservation across arbitrary multi-asset regional rollups.

Zero proofs and zero `sorry` in this file; all theorems are proved in `PactPhysics.Laws.Mass.Proof`.
-/

namespace PactPhysics.Laws.Mass

open PactPhysics.Foundation
open PactPhysics.Matter

/-- A single species mass stream with inflow and outflow rates (kg/s or kg). -/
structure SpeciesStream where
  speciesId : String
  massIn : Rat
  massOut : Rat
  deriving DecidableEq, Repr

/-- Total inflow across a multi-component stream list. -/
def totalMassIn (streams : List SpeciesStream) : Rat :=
  sumRat (streams.map SpeciesStream.massIn)

/-- Total outflow across a multi-component stream list. -/
def totalMassOut (streams : List SpeciesStream) : Rat :=
  sumRat (streams.map SpeciesStream.massOut)

/-- Net accumulation `Δm = ∑ m_in - ∑ m_out`. -/
def netAccumulation (streams : List SpeciesStream) : Rat :=
  totalMassIn streams - totalMassOut streams

/-- Closed-loop cooling circuit water streams over one operating step. -/
structure CoolingLoopStep where
  circIn : Rat
  circOut : Rat
  makeup : Rat
  blowdown : Rat
  evap : Rat
  deriving DecidableEq, Repr

/-- Net external water consumption per step (`makeup - blowdown` withdrawal vs loss). -/
def CoolingLoopStep.netExternalLoss (s : CoolingLoopStep) : Rat :=
  s.blowdown + s.evap

/-- Loop inventory update after one operating step. -/
def CoolingLoopStep.nextInventory (inv : Rat) (s : CoolingLoopStep) : Rat :=
  inv + (s.circIn + s.makeup) - (s.circOut + s.blowdown + s.evap)

/-- Multi-step inventory evolution under repeated identical closed-loop steps. -/
def loopInventoryAfter (inv0 : Rat) (s : CoolingLoopStep) : Nat → Rat
  | 0 => inv0
  | n + 1 => s.nextInventory (loopInventoryAfter inv0 s n)

/-- Asset material / carbon ledger record (kg or tonnes). -/
structure LedgerEntry where
  assetId : String
  massInput : Rat
  massRetained : Rat
  massRecycled : Rat
  massEmitted : Rat
  deriving DecidableEq, Repr

/-- Conservation residual of a single ledger entry: `in - (retained + recycled + emitted)`. -/
def LedgerEntry.residual (e : LedgerEntry) : Rat :=
  e.massInput - (e.massRetained + e.massRecycled + e.massEmitted)

/-- Regional rollup sums across a list of ledger entries. -/
def ledgerTotalInput (entries : List LedgerEntry) : Rat :=
  sumRat (entries.map LedgerEntry.massInput)

def ledgerTotalRetained (entries : List LedgerEntry) : Rat :=
  sumRat (entries.map LedgerEntry.massRetained)

def ledgerTotalRecycled (entries : List LedgerEntry) : Rat :=
  sumRat (entries.map LedgerEntry.massRecycled)

def ledgerTotalEmitted (entries : List LedgerEntry) : Rat :=
  sumRat (entries.map LedgerEntry.massEmitted)

def ledgerTotalResidual (entries : List LedgerEntry) : Rat :=
  ledgerTotalInput entries -
    (ledgerTotalRetained entries + ledgerTotalRecycled entries + ledgerTotalEmitted entries)

/-! ### Challenge Theorem Specifications -/

/-- Multi-component mass conservation:
    1. If every component stream is steady-state (`massIn = massOut`), then total inflow
       equals total outflow (`∑ m_in = ∑ m_out`) and net accumulation is `0`.
    2. For any stream list, net accumulation is `0` if and only if `totalMassIn = totalMassOut`. -/
def multi_component_mass_conservation_spec : Prop :=
  (∀ streams : List SpeciesStream,
    (∀ s ∈ streams, s.massIn = s.massOut) →
      totalMassIn streams = totalMassOut streams ∧ netAccumulation streams = 0) ∧
  (∀ streams : List SpeciesStream,
    netAccumulation streams = 0 ↔ totalMassIn streams = totalMassOut streams)

/-- Stoichiometric closure conservation:
    for any total mass `M ≥ 0` and non-negative mass fractions `w_i` summing to `1`,
    every component mass `w_i · M` is non-negative and their sum equals `M` identically. -/
def stoichiometric_closure_conservation_spec : Prop :=
  ∀ (M : Rat) (ws : List Rat),
    0 ≤ M →
    (∀ w ∈ ws, 0 ≤ w) →
    sumRat ws = 1 →
    (∀ m ∈ ws.map (fun w => w * M), 0 ≤ m) ∧
    sumRat (ws.map (fun w => w * M)) = M

/-- Zero-water closed-loop cooling mass balance:
    when `makeup = 0`, `blowdown = 0`, `evap = 0`, and `circIn = circOut`,
    net external water loss is `0` and loop mass inventory is strictly conserved for
    every operating step `n : Nat`. -/
def zero_water_cooling_closed_loop_spec : Prop :=
  ∀ (inv0 : Rat) (s : CoolingLoopStep),
    s.makeup = 0 → s.blowdown = 0 → s.evap = 0 → s.circIn = s.circOut →
    s.netExternalLoss = 0 ∧
    (∀ n : Nat, loopInventoryAfter inv0 s n = inv0)

/-- Carbon & material ledger conservation theorem:
    1. The regional total residual equals the sum of individual asset residuals.
    2. If every asset conserves mass (`residual = 0`), the regional rollup conserves mass
       (`∑ in = ∑ retained + ∑ recycled + ∑ emitted`, residual `0`).
    3. Adding a single non-conserving entry with `residual ≠ 0` to a conserving ledger
       produces a strictly non-zero regional residual (fail-closed conservation violation). -/
def carbon_material_ledger_conservation_spec : Prop :=
  (∀ entries : List LedgerEntry,
    ledgerTotalResidual entries = sumRat (entries.map LedgerEntry.residual)) ∧
  (∀ entries : List LedgerEntry,
    (∀ e ∈ entries, e.residual = 0) →
      ledgerTotalInput entries =
        ledgerTotalRetained entries + ledgerTotalRecycled entries + ledgerTotalEmitted entries ∧
      ledgerTotalResidual entries = 0) ∧
  (∀ (entries : List LedgerEntry) (bad : LedgerEntry),
    (∀ e ∈ entries, e.residual = 0) →
    bad.residual ≠ 0 →
    ledgerTotalResidual (bad :: entries) ≠ 0)

end PactPhysics.Laws.Mass
