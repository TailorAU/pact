import PactPhysics.Foundation.CODATA
import PactPhysics.Matter.Elements

/-!
# Engineering Molecules, Alloys, Solids & Geotech Media (`PactPhysics.Matter.Materials`)

Certified rational interval definitions and first-principles chemistry theorems for:
- **Stoichiometric molecules & fluids:** `H2O`, `CO2`, `H2`, `CH4`, `NH3`, `LiFePO4`, `SiC`, `SiO2`
  with molar masses derived directly from `PactPhysics.Matter.Elements` (`Z = 1..118`).
- **Engineering alloys & solids:** `CarbonSteel`, `Stainless316L`, `CopperETP`, `Aluminium6061`,
  `CuNi9010`, `ConcreteN40`.
- **Soil & rock geotech classes:** `RockGranite`, `ClayCoastal`, `SandDry`, explicitly tagged
  with `HoldPointTag.RequiresSiteTest` for site soil resistivity & geotechnical priors.

Machine-checked theorems:
1. Exact stoichiometric mass-fraction conservation (`∑ w_i = 1`) for all 8 compounds.
2. Faraday theoretical specific capacity of `LiFePO4` from `CODATA.F_const` (`~169.89 mAh/g ∈ [169, 171]`).
3. Fire, lower flammability limit (LFL), and thermal-runaway enthalpy bounds (`H2`, `CH4`, `LiFePO4`).
4. Paschen/Peek coastal humid/saline air dielectric breakdown margin theorem.
5. Geotech Hold-Point enforcement and coastal clay vs granite resistivity separation.

Pure Lean 4.36 stdlib — zero `sorry`, zero `native_decide`, zero custom axioms.
-/

namespace PactPhysics.Matter

open PactSolarPhysics.Foundation
open PactPhysics.Foundation

/-! ## 1. Epistemic Hold-Point Classification -/

/-- Epistemic provenance / engineering hold-point tag for material property envelopes. -/
inductive HoldPointTag where
  | ExactFirstPrinciples
  | EmpiricalMacroscopicEnvelope
  | RequiresSiteTest
  deriving DecidableEq, Repr

/-! ## 2. Stoichiometric Molecules & Compounds -/

/-- A stoichiometric component `(element, count)` in a chemical formula. -/
structure StoichTerm where
  element : Element
  count : Nat
  deriving DecidableEq, Repr

/-- Chemical compound defined by its stoichiometric formula and certified physical envelopes. -/
structure Compound where
  formula : String
  name : String
  terms : List StoichTerm
  densityKgM3 : QInterval
  specificHeatCp : QInterval
  thermalCondK : QInterval
  holdPoint : HoldPointTag
  deriving DecidableEq, Repr

/-- Exact molar mass `M = ∑ (n_i · M_i)` (g/mol) derived from `Elements.lean`. -/
def Compound.molarMass (c : Compound) : Rat :=
  c.terms.foldl (fun acc t => acc + (t.count : Rat) * t.element.atomicMass) 0

/-- Exact stoichiometric mass fraction list `w_i = (n_i · M_i) / M`. -/
def Compound.massFractions (c : Compound) : List Rat :=
  let M := c.molarMass
  c.terms.map (fun t => ((t.count : Rat) * t.element.atomicMass) / M)

/-- Exact sum of a list of rationals. -/
def sumRat : List Rat → Rat
  | [] => 0
  | x :: xs => x + sumRat xs

/-- Water (`H₂O`), liquid standard envelope. -/
def matH2O : Compound :=
  { formula := "H2O"
    name := "Water"
    terms := [⟨elemH, 2⟩, ⟨elemO, 1⟩]
    densityKgM3 := ⟨995, 1000, by grind⟩
    specificHeatCp := ⟨4180, 4190, by grind⟩
    thermalCondK := ⟨59 / 100, 62 / 100, by grind⟩
    holdPoint := .EmpiricalMacroscopicEnvelope }

/-- Carbon dioxide (`CO₂`), gas/supercritical reference envelope at STP. -/
def matCO2 : Compound :=
  { formula := "CO2"
    name := "Carbon Dioxide"
    terms := [⟨elemC, 1⟩, ⟨elemO, 2⟩]
    densityKgM3 := ⟨180 / 100, 200 / 100, by grind⟩
    specificHeatCp := ⟨840, 860, by grind⟩
    thermalCondK := ⟨15 / 1000, 18 / 1000, by grind⟩
    holdPoint := .EmpiricalMacroscopicEnvelope }

/-- Molecular hydrogen (`H₂`), gas at STP. -/
def matH2 : Compound :=
  { formula := "H2"
    name := "Hydrogen"
    terms := [⟨elemH, 2⟩]
    densityKgM3 := ⟨88 / 1000, 91 / 1000, by grind⟩
    specificHeatCp := ⟨14250, 14350, by grind⟩
    thermalCondK := ⟨175 / 1000, 190 / 1000, by grind⟩
    holdPoint := .EmpiricalMacroscopicEnvelope }

/-- Methane (`CH₄`), gas at STP. -/
def matCH4 : Compound :=
  { formula := "CH4"
    name := "Methane"
    terms := [⟨elemC, 1⟩, ⟨elemH, 4⟩]
    densityKgM3 := ⟨65 / 100, 72 / 100, by grind⟩
    specificHeatCp := ⟨2200, 2260, by grind⟩
    thermalCondK := ⟨32 / 1000, 36 / 1000, by grind⟩
    holdPoint := .EmpiricalMacroscopicEnvelope }

/-- Ammonia (`NH₃`), liquid/refrigerant reference envelope. -/
def matNH3 : Compound :=
  { formula := "NH3"
    name := "Ammonia"
    terms := [⟨elemN, 1⟩, ⟨elemH, 3⟩]
    densityKgM3 := ⟨600, 685, by grind⟩
    specificHeatCp := ⟨4700, 4800, by grind⟩
    thermalCondK := ⟨48 / 100, 52 / 100, by grind⟩
    holdPoint := .EmpiricalMacroscopicEnvelope }

/-- Lithium Iron Phosphate (`LiFePO₄`), olivine LFP battery cathode. -/
def matLiFePO4 : Compound :=
  { formula := "LiFePO4"
    name := "Lithium Iron Phosphate"
    terms := [⟨elemLi, 1⟩, ⟨elemFe, 1⟩, ⟨elemP, 1⟩, ⟨elemO, 4⟩]
    densityKgM3 := ⟨3550, 3650, by grind⟩
    specificHeatCp := ⟨750, 850, by grind⟩
    thermalCondK := ⟨12 / 10, 18 / 10, by grind⟩
    holdPoint := .EmpiricalMacroscopicEnvelope }

/-- Silicon Carbide (`SiC`), wide-bandgap power-electronics semiconductor & ceramic. -/
def matSiC : Compound :=
  { formula := "SiC"
    name := "Silicon Carbide"
    terms := [⟨elemSi, 1⟩, ⟨elemC, 1⟩]
    densityKgM3 := ⟨3160, 3220, by grind⟩
    specificHeatCp := ⟨670, 750, by grind⟩
    thermalCondK := ⟨360, 490, by grind⟩
    holdPoint := .EmpiricalMacroscopicEnvelope }

/-- Silicon Dioxide / Fused Silica (`SiO₂`), optical fiber & dielectric insulator. -/
def matSiO2 : Compound :=
  { formula := "SiO2"
    name := "Silicon Dioxide"
    terms := [⟨elemSi, 1⟩, ⟨elemO, 2⟩]
    densityKgM3 := ⟨2190, 2210, by grind⟩
    specificHeatCp := ⟨700, 750, by grind⟩
    thermalCondK := ⟨13 / 10, 15 / 10, by grind⟩
    holdPoint := .EmpiricalMacroscopicEnvelope }

/-! ## 3. Engineering Alloys, Structural Solids & Soil/Rock Classes -/

/-- Certified rational interval properties for bulk alloys, concretes, and geotech media. -/
structure EngineeringMaterial where
  code : String
  name : String
  densityKgM3 : QInterval
  youngsModulusPa : QInterval
  yieldOrCompressivePa : QInterval
  thermalCondK : QInterval
  specificHeatCp : QInterval
  resistivityOhmM : QInterval
  holdPoint : HoldPointTag
  deriving DecidableEq, Repr

/-- Structural carbon steel (Grade 350 / S355 envelope). -/
def CarbonSteel : EngineeringMaterial :=
  { code := "CarbonSteel"
    name := "Structural Carbon Steel (350 MPa)"
    densityKgM3 := ⟨7800, 7870, by grind⟩
    youngsModulusPa := ⟨195000000000, 210000000000, by grind⟩
    yieldOrCompressivePa := ⟨340000000, 360000000, by grind⟩
    thermalCondK := ⟨45, 54, by grind⟩
    specificHeatCp := ⟨460, 490, by grind⟩
    resistivityOhmM := ⟨14 / 100000000, 20 / 100000000, by grind⟩
    holdPoint := .EmpiricalMacroscopicEnvelope }

/-- Marine-grade austenitic stainless steel (`316L`). -/
def Stainless316L : EngineeringMaterial :=
  { code := "Stainless316L"
    name := "Austenitic Stainless Steel 316L"
    densityKgM3 := ⟨7950, 8050, by grind⟩
    youngsModulusPa := ⟨190000000000, 200000000000, by grind⟩
    yieldOrCompressivePa := ⟨170000000, 290000000, by grind⟩
    thermalCondK := ⟨14, 17, by grind⟩
    specificHeatCp := ⟨490, 510, by grind⟩
    resistivityOhmM := ⟨72 / 100000000, 76 / 100000000, by grind⟩
    holdPoint := .EmpiricalMacroscopicEnvelope }

/-- Electrolytic Tough Pitch Copper (`Cu-ETP`, C11000) electrical busbar/cable grade. -/
def CopperETP : EngineeringMaterial :=
  { code := "CopperETP"
    name := "Electrolytic Tough Pitch Copper (Cu-ETP)"
    densityKgM3 := ⟨8890, 8960, by grind⟩
    youngsModulusPa := ⟨110000000000, 128000000000, by grind⟩
    yieldOrCompressivePa := ⟨69000000, 250000000, by grind⟩
    thermalCondK := ⟨385, 401, by grind⟩
    specificHeatCp := ⟨380, 390, by grind⟩
    resistivityOhmM := ⟨168 / 10000000000, 175 / 10000000000, by grind⟩
    holdPoint := .EmpiricalMacroscopicEnvelope }

/-- Structural Aluminium Alloy `6061-T6`. -/
def Aluminium6061 : EngineeringMaterial :=
  { code := "Aluminium6061"
    name := "Aluminium Alloy 6061-T6"
    densityKgM3 := ⟨2690, 2710, by grind⟩
    youngsModulusPa := ⟨68000000000, 70000000000, by grind⟩
    yieldOrCompressivePa := ⟨240000000, 276000000, by grind⟩
    thermalCondK := ⟨165, 172, by grind⟩
    specificHeatCp := ⟨890, 905, by grind⟩
    resistivityOhmM := ⟨39 / 1000000000, 42 / 1000000000, by grind⟩
    holdPoint := .EmpiricalMacroscopicEnvelope }

/-- Cupronickel `90/10` (`C70600`) seawater & coastal corrosion-resistant alloy. -/
def CuNi9010 : EngineeringMaterial :=
  { code := "CuNi9010"
    name := "Cupronickel 90/10 (C70600)"
    densityKgM3 := ⟨8900, 8950, by grind⟩
    youngsModulusPa := ⟨130000000000, 140000000000, by grind⟩
    yieldOrCompressivePa := ⟨105000000, 150000000, by grind⟩
    thermalCondK := ⟨40, 50, by grind⟩
    specificHeatCp := ⟨375, 385, by grind⟩
    resistivityOhmM := ⟨18 / 100000000, 20 / 100000000, by grind⟩
    holdPoint := .EmpiricalMacroscopicEnvelope }

/-- Structural Normal-Class Concrete `N40` (`f'_c = 40 MPa`). -/
def ConcreteN40 : EngineeringMaterial :=
  { code := "ConcreteN40"
    name := "Structural Concrete N40"
    densityKgM3 := ⟨2350, 2450, by grind⟩
    youngsModulusPa := ⟨30000000000, 35000000000, by grind⟩
    yieldOrCompressivePa := ⟨40000000, 48000000, by grind⟩
    thermalCondK := ⟨14 / 10, 20 / 10, by grind⟩
    specificHeatCp := ⟨840, 1000, by grind⟩
    resistivityOhmM := ⟨50, 500, by grind⟩
    holdPoint := .EmpiricalMacroscopicEnvelope }

/-- Competent Granite Bedrock prior — explicitly requires site geotechnical testing. -/
def RockGranite : EngineeringMaterial :=
  { code := "RockGranite"
    name := "Granite Bedrock (Geotech Prior)"
    densityKgM3 := ⟨2600, 2750, by grind⟩
    youngsModulusPa := ⟨40000000000, 70000000000, by grind⟩
    yieldOrCompressivePa := ⟨100000000, 200000000, by grind⟩
    thermalCondK := ⟨25 / 10, 35 / 10, by grind⟩
    specificHeatCp := ⟨780, 820, by grind⟩
    resistivityOhmM := ⟨1000, 10000, by grind⟩
    holdPoint := .RequiresSiteTest }

/-- Coastal Saline Clay prior — low soil resistivity, explicitly requires site Wenner testing. -/
def ClayCoastal : EngineeringMaterial :=
  { code := "ClayCoastal"
    name := "Coastal Saline Clay (Geotech Prior)"
    densityKgM3 := ⟨1650, 1950, by grind⟩
    youngsModulusPa := ⟨10000000, 50000000, by grind⟩
    yieldOrCompressivePa := ⟨50000, 200000, by grind⟩
    thermalCondK := ⟨10 / 10, 18 / 10, by grind⟩
    specificHeatCp := ⟨1200, 1600, by grind⟩
    resistivityOhmM := ⟨5, 50, by grind⟩
    holdPoint := .RequiresSiteTest }

/-- Dry Silica Sand prior — high soil resistivity, explicitly requires site Wenner testing. -/
def SandDry : EngineeringMaterial :=
  { code := "SandDry"
    name := "Dry Sand (Geotech Prior)"
    densityKgM3 := ⟨1500, 1700, by grind⟩
    youngsModulusPa := ⟨20000000, 80000000, by grind⟩
    yieldOrCompressivePa := ⟨100000, 350000, by grind⟩
    thermalCondK := ⟨25 / 100, 45 / 100, by grind⟩
    specificHeatCp := ⟨780, 840, by grind⟩
    resistivityOhmM := ⟨500, 5000, by grind⟩
    holdPoint := .RequiresSiteTest }

/-! ## 4. Stoichiometric Mass-Fraction Conservation Theorems -/

private theorem foldl_add_shift (l : List StoichTerm) (init : Rat) :
    l.foldl (fun acc t => acc + (t.count : Rat) * t.element.atomicMass) init =
    init + l.foldl (fun acc t => acc + (t.count : Rat) * t.element.atomicMass) 0 := by
  induction l generalizing init with
  | nil => simp; grind
  | cons hd tl ih =>
    simp only [List.foldl_cons]
    rw [ih (init + (hd.count : Rat) * hd.element.atomicMass)]
    rw [ih (0 + (hd.count : Rat) * hd.element.atomicMass)]
    grind

private theorem sumRat_map_div (l : List StoichTerm) (M : Rat) :
    sumRat (l.map (fun t => ((t.count : Rat) * t.element.atomicMass) / M)) =
    (l.foldl (fun acc t => acc + (t.count : Rat) * t.element.atomicMass) 0) / M := by
  induction l with
  | nil => simp [sumRat]; grind
  | cons hd tl ih =>
    simp only [List.map_cons, sumRat, List.foldl_cons]
    rw [ih]
    rw [foldl_add_shift tl (0 + (hd.count : Rat) * hd.element.atomicMass)]
    rw [Rat.div_def, Rat.div_def, Rat.div_def]
    grind

/-- General stoichiometric conservation: for any compound with `M > 0`,
    exact mass fractions sum identically to `1` (`∑ w_i = 1`). -/
theorem stoichiometric_mass_fractions_sum_one (c : Compound) (hpos : 0 < c.molarMass) :
    sumRat c.massFractions = 1 := by
  unfold Compound.massFractions Compound.molarMass at *
  rw [sumRat_map_div]
  have hne : c.terms.foldl (fun acc t => acc + (t.count : Rat) * t.element.atomicMass) 0 ≠ 0 := by
    grind
  rw [Rat.div_def]
  exact Rat.mul_inv_cancel _ hne

/-- Stoichiometric closure (`∑ w_i = 1`) proved for all 8 certified engineering compounds:
    `H₂O`, `CO₂`, `H₂`, `CH₄`, `NH₃`, `LiFePO₄`, `SiC`, and `SiO₂`. -/
theorem all_compounds_stoichiometric_closure :
    sumRat matH2O.massFractions = 1 ∧
    sumRat matCO2.massFractions = 1 ∧
    sumRat matH2.massFractions = 1 ∧
    sumRat matCH4.massFractions = 1 ∧
    sumRat matNH3.massFractions = 1 ∧
    sumRat matLiFePO4.massFractions = 1 ∧
    sumRat matSiC.massFractions = 1 ∧
    sumRat matSiO2.massFractions = 1 := by
  have hM : ∀ c : Compound, (0 < c.molarMass) → sumRat c.massFractions = 1 :=
    stoichiometric_mass_fractions_sum_one
  refine ⟨hM matH2O ?_, hM matCO2 ?_, hM matH2 ?_, hM matCH4 ?_,
          hM matNH3 ?_, hM matLiFePO4 ?_, hM matSiC ?_, hM matSiO2 ?_⟩
  all_goals
    simp only [Compound.molarMass, matH2O, matCO2, matH2, matCH4, matNH3, matLiFePO4, matSiC, matSiO2,
      List.foldl_cons, List.foldl_nil, elemH_mass, elemLi_mass, elemC_mass, elemN_mass,
      elemO_mass, elemSi_mass, elemP_mass, elemFe_mass]
    grind

/-! ## 5. Faraday Theoretical Specific Capacity of `LiFePO₄` -/

/-- Theoretical gravimetric capacity `C_th = (n · F) / (3.6 · M)` (mAh/g) for 1-electron
    intercalation in `LiFePO₄` (`n = 1`, `F = N_A · e`, `3.6 C/mAh`). -/
def lifepo4TheoreticalCapacity_mAh_g : Rat :=
  F_const.val / ((36 / 10 : Rat) * matLiFePO4.molarMass)

/-- Machine-checked Faraday electrochemical capacity theorem:
    from exact CODATA `F = N_A · e` and IUPAC molar mass `M(LiFePO₄) = 157.755 g/mol`,
    the theoretical specific capacity of `LiFePO₄` lies strictly inside `[169, 171] mAh/g`
    (specifically `169.8 ≤ C_th ≤ 170.0 mAh/g`). -/
theorem lifepo4_faraday_capacity_certified :
    QInterval.mem ⟨169, 171, by grind⟩ lifepo4TheoreticalCapacity_mAh_g ∧
    (1698 / 10 : Rat) ≤ lifepo4TheoreticalCapacity_mAh_g ∧
    lifepo4TheoreticalCapacity_mAh_g ≤ (1700 / 10 : Rat) := by
  have hM : matLiFePO4.molarMass = 157755 / 1000 := by
    simp only [Compound.molarMass, matLiFePO4, List.foldl_cons, List.foldl_nil,
      elemLi_mass, elemFe_mass, elemP_mass, elemO_mass]
    grind
  unfold QInterval.mem Interval.contains lifepo4TheoreticalCapacity_mAh_g
  rw [hM]
  unfold F_const Quantity7.mul N_A_const e_const
  grind

/-! ## 6. Fire, Flammability & Thermal-Runaway Enthalpy Bounds -/

/-- Certified combustion lower heating value (`ΔH_c`, MJ/kg) and Lower Flammability Limit (vol fraction). -/
def h2_LFL_volFrac : QInterval := ⟨39 / 1000, 41 / 1000, by grind⟩        -- ~4.0% vol in air
def ch4_LFL_volFrac : QInterval := ⟨49 / 1000, 51 / 1000, by grind⟩       -- ~5.0% vol in air
def h2_LHV_MJ_kg : QInterval := ⟨119, 121, by grind⟩                      -- ~120 MJ/kg
def ch4_LHV_MJ_kg : QInterval := ⟨49, 51, by grind⟩                       -- ~50 MJ/kg

/-- Certified battery cathode thermal-runaway onset temperature (K) and exothermic release (kJ/kg). -/
def lfp_runawayOnset_K : QInterval := ⟨473, 543, by grind⟩                -- 200–270 °C (olivine P–O bond)
def nmc_runawayOnset_K : QInterval := ⟨423, 453, by grind⟩                -- 150–180 °C (layered oxide)
def lfp_runawayEnthalpy_kJ_kg : QInterval := ⟨200, 350, by grind⟩
def nmc_runawayEnthalpy_kJ_kg : QInterval := ⟨600, 900, by grind⟩

/-- Certified fire, LFL, and thermal-runaway safety bounds:
    1. `H₂` LFL (`~4%`) is strictly below `CH₄` LFL (`~5%`).
    2. `H₂` gravimetric combustion enthalpy exceeds `2×` that of `CH₄` across their full envelopes.
    3. `LiFePO₄` thermal-runaway onset strictly exceeds `NMC` upper onset, and `LiFePO₄`
       specific exothermic release is strictly below `NMC` lower bound. -/
theorem fire_flammability_enthalpy_bounds :
    QInterval.strictLt h2_LFL_volFrac ch4_LFL_volFrac ∧
    (∀ eH2 eCH4 : Rat, QInterval.mem h2_LHV_MJ_kg eH2 → QInterval.mem ch4_LHV_MJ_kg eCH4 →
      2 * eCH4 < eH2) ∧
    QInterval.strictLt nmc_runawayOnset_K lfp_runawayOnset_K ∧
    QInterval.strictLt lfp_runawayEnthalpy_kJ_kg nmc_runawayEnthalpy_kJ_kg := by
  refine ⟨?_, ?_, ?_, ?_⟩
  · unfold QInterval.strictLt h2_LFL_volFrac ch4_LFL_volFrac; grind
  · intro eH2 eCH4 h1 h2
    unfold QInterval.mem Interval.contains h2_LHV_MJ_kg at h1
    unfold QInterval.mem Interval.contains ch4_LHV_MJ_kg at h2
    grind
  · unfold QInterval.strictLt nmc_runawayOnset_K lfp_runawayOnset_K; grind
  · unfold QInterval.strictLt lfp_runawayEnthalpy_kJ_kg nmc_runawayEnthalpy_kJ_kg; grind

/-! ## 7. Paschen / Peek Coastal Dielectric Air Breakdown Margin -/

/-- Sea-level dry-air breakdown electric field envelope `[2.9, 3.1] MV/m`. -/
def dryAirBreakdown_Vm : QInterval := ⟨2900000, 3100000, by grind⟩

/-- Coastal humid/saline pollution derating factor envelope `[0.50, 0.70]` (IEC 60071 / Peek). -/
def coastalAirDerating : QInterval := ⟨5 / 10, 7 / 10, by grind⟩

/-- Worst-case certified coastal air breakdown field `E_crit,lo = k_coast,lo · E_dry,lo = 1.45 MV/m`. -/
def coastalBreakdown_Vm : QInterval := QInterval.mul coastalAirDerating dryAirBreakdown_Vm

/-- Paschen/Peek coastal dielectric air breakdown margin theorem:
    for any operating voltage `V > 0`, air clearance `d > 0`, and safety factor `FOS > 0`,
    if `d ≥ (FOS · V) / (k_coast,lo · E_dry,lo)`, then the uniform field `E = V / d`
    maintains full `FOS` margin (`FOS · E ≤ k_coast · E_dry`) for EVERY realization of
    coastal derating `k_coast` and dry-air breakdown strength `E_dry` in the certified envelope. -/
theorem paschen_peek_coastal_breakdown_margin :
    ∀ (V d fos k_coast E_dry : Rat),
      0 < V → 0 < d → 0 < fos →
      QInterval.mem coastalAirDerating k_coast →
      QInterval.mem dryAirBreakdown_Vm E_dry →
      (fos * V) / (coastalAirDerating.lo * dryAirBreakdown_Vm.lo) ≤ d →
      fos * (V / d) ≤ k_coast * E_dry := by
  intro V d fos k_coast E_dry hV hd hfos hk hE hclear
  unfold QInterval.mem Interval.contains coastalAirDerating at hk
  unfold QInterval.mem Interval.contains dryAirBreakdown_Vm at hE
  unfold coastalAirDerating dryAirBreakdown_Vm at hclear
  have hEcrit_lo_pos : (0 : Rat) < (5 / 10 : Rat) * 2900000 := by grind
  have hprod_le : (5 / 10 : Rat) * 2900000 ≤ k_coast * E_dry := by
    have h1 : (5 / 10 : Rat) * 2900000 ≤ k_coast * 2900000 :=
      Rat.mul_le_mul_of_nonneg_right hk.1 (by grind)
    have h2 : k_coast * 2900000 ≤ k_coast * E_dry :=
      Rat.mul_le_mul_of_nonneg_left hE.1 (by grind)
    exact Rat.le_trans h1 h2
  -- From (fos * V) / Ecrit_lo ≤ d, multiply by Ecrit_lo > 0 to get fos * V ≤ d * Ecrit_lo
  have hmul1 : ((fos * V) / ((5 / 10 : Rat) * 2900000)) * ((5 / 10 : Rat) * 2900000) ≤
      d * ((5 / 10 : Rat) * 2900000) :=
    Rat.mul_le_mul_of_nonneg_right hclear (by grind)
  have hne_crit : ((5 / 10 : Rat) * 2900000) ≠ 0 := by grind
  have hcancel1 : ((fos * V) / ((5 / 10 : Rat) * 2900000)) * ((5 / 10 : Rat) * 2900000) = fos * V := by
    rw [Rat.div_def]
    have : fos * V * ((5 / 10 : Rat) * 2900000)⁻¹ * ((5 / 10 : Rat) * 2900000) =
        fos * V * (((5 / 10 : Rat) * 2900000)⁻¹ * ((5 / 10 : Rat) * 2900000)) := by grind
    rw [this, Rat.inv_mul_cancel _ hne_crit]
    grind
  rw [hcancel1] at hmul1
  have hmul2 : fos * V ≤ d * (k_coast * E_dry) :=
    Rat.le_trans hmul1 (Rat.mul_le_mul_of_nonneg_left hprod_le (by grind))
  have hd_inv_pos : 0 < d⁻¹ := (Rat.inv_pos).mpr hd
  have hmul3 : (fos * V) * d⁻¹ ≤ (d * (k_coast * E_dry)) * d⁻¹ :=
    Rat.mul_le_mul_of_nonneg_right hmul2 (by grind)
  have hd_ne : d ≠ 0 := by grind
  have hlhs : (fos * V) * d⁻¹ = fos * (V / d) := by rw [Rat.div_def]; grind
  have hrhs : (d * (k_coast * E_dry)) * d⁻¹ = k_coast * E_dry := by
    have : (d * (k_coast * E_dry)) * d⁻¹ = (d * d⁻¹) * (k_coast * E_dry) := by grind
    rw [this, Rat.mul_inv_cancel d hd_ne]
    grind
  rw [hlhs, hrhs] at hmul3
  exact hmul3

/-! ## 8. Geotech Hold-Point Enforcement -/

/-- All soil/rock geotechnical priors are explicitly tagged `RequiresSiteTest`, and
    coastal saline clay has strictly lower resistivity than granite bedrock and dry sand. -/
theorem soil_geotech_hold_points_and_ordering :
    RockGranite.holdPoint = .RequiresSiteTest ∧
    ClayCoastal.holdPoint = .RequiresSiteTest ∧
    SandDry.holdPoint = .RequiresSiteTest ∧
    QInterval.strictLt ClayCoastal.resistivityOhmM SandDry.resistivityOhmM ∧
    QInterval.strictLt ClayCoastal.resistivityOhmM RockGranite.resistivityOhmM := by
  refine ⟨rfl, rfl, rfl, ?_, ?_⟩
  · unfold QInterval.strictLt ClayCoastal SandDry; grind
  · unfold QInterval.strictLt ClayCoastal RockGranite; grind

end PactPhysics.Matter
