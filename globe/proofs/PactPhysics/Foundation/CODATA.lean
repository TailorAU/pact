import PactSolarPhysics.Foundation.Interval
import PactSolarPhysics.Foundation.Units
import PactSolarPhysics.Foundation.Constants

/-!
# Universal CODATA 2022 Foundation, Sound Rational Intervals & 7-SI Dimensions (`PactPhysics.Foundation.CODATA`)

Extends `PactSolarPhysics.Foundation` into a universal first-principles matter, chemistry,
thermodynamics, mechanics, and electromagnetism kernel:
- Sound exact rational interval arithmetic (`QInterval` wrapping `PactSolarPhysics.Foundation.Interval`)
  with machine-checked containment soundness for `+`, `-`, `*`, `/`, `sq`, `powNat`, `pow4`, and monotonicity.
- Generalized 7-SI-base-unit dependent dimensional type (`Dim7 := { m, kg, s, A, K, mol, cd : Int }`
  and `Quantity7 d` / `IntervalQty7 d`) where dimensional mismatches are compile-time type errors.
- Full CODATA 2022 / SI-2019 exact constants and certified rational intervals:
  `k_B`, `N_A`, `R = N_A * k_B`, `sigma_SB`, `eps_0`, `mu_0`, `F = N_A * e`, `c`, `g`, `e`, `h`, `pi`.

Pure Lean 4.36 stdlib — zero Mathlib, zero `sorry`, zero `native_decide`, zero custom axioms.
-/

namespace PactPhysics.Foundation

open PactSolarPhysics.Foundation

/-! ## 1. Certified Rational Interval Arithmetic (`QInterval`) -/

/-- Exact certified closed rational interval `[lo, hi]` with kernel proof `lo ≤ hi`. -/
abbrev QInterval := PactSolarPhysics.Foundation.Interval

namespace QInterval

/-- Containment predicate `x ∈ I`. -/
abbrev mem (I : QInterval) (x : Rat) : Prop := Interval.contains I x

/-- Interval subset `A ⊆ B`. -/
abbrev subset (A B : QInterval) : Prop := Interval.subset A B

/-- Degenerate exact point interval `[x, x]`. -/
abbrev point (x : Rat) : QInterval := Interval.point x

/-- Interval addition. -/
abbrev add (A B : QInterval) : QInterval := Interval.add A B

/-- Interval negation. -/
abbrev neg (A : QInterval) : QInterval := Interval.neg A

/-- Interval subtraction. -/
abbrev sub (A B : QInterval) : QInterval := Interval.sub A B

/-- Interval multiplication. -/
abbrev mul (A B : QInterval) : QInterval := Interval.mul A B

/-- Interval division by a strictly positive interval. -/
abbrev div (A B : QInterval) (hpos : 0 < B.lo) : QInterval := Interval.div A B hpos

/-- Tight interval squaring. -/
abbrev sq (A : QInterval) : QInterval := Interval.sq A

/-- Scalar multiplication of an interval by an exact rational. -/
def scale (k : Rat) (A : QInterval) : QInterval :=
  mul (point k) A

/-- Exact natural-number power of an interval by repeated sound multiplication. -/
def powNat (A : QInterval) : Nat → QInterval
  | 0 => point 1
  | n + 1 => mul A (powNat A n)

/-- Exact rational natural power helper. -/
def ratPow (x : Rat) : Nat → Rat
  | 0 => 1
  | n + 1 => x * ratPow x n

/-- Tight fourth power via iterated squaring: `((A²)²)`. -/
def pow4 (A : QInterval) : QInterval :=
  sq (sq A)

/-- Certified strict separation `A < B` (`A.hi < B.lo`). -/
def strictLt (A B : QInterval) : Prop :=
  A.hi < B.lo

/-- Certified non-strict ordering `A ≤ B` (`A.hi ≤ B.lo`). -/
def leInterval (A B : QInterval) : Prop :=
  A.hi ≤ B.lo

theorem mem_point (x : Rat) : mem (point x) x :=
  Interval.mem_point x

theorem mem_of_subset {A B : QInterval} {x : Rat} (hsub : subset A B) (hx : mem A x) :
    mem B x :=
  Interval.mem_of_subset hsub hx

theorem mem_add {A B : QInterval} {x y : Rat} (hx : mem A x) (hy : mem B y) :
    mem (add A B) (x + y) :=
  Interval.mem_add hx hy

theorem mem_sub {A B : QInterval} {x y : Rat} (hx : mem A x) (hy : mem B y) :
    mem (sub A B) (x - y) :=
  Interval.mem_sub hx hy

theorem mem_mul {A B : QInterval} {x y : Rat} (hx : mem A x) (hy : mem B y) :
    mem (mul A B) (x * y) :=
  Interval.mem_mul hx hy

theorem mem_div {A B : QInterval} (hpos : 0 < B.lo) {x y : Rat} (hx : mem A x) (hy : mem B y) :
    mem (div A B hpos) (x / y) :=
  Interval.mem_div hpos hx hy

theorem mem_sq {A : QInterval} {x : Rat} (hx : mem A x) :
    mem (sq A) (x * x) :=
  Interval.mem_sq hx

theorem mem_scale {A : QInterval} {k x : Rat} (hx : mem A x) :
    mem (scale k A) (k * x) :=
  mem_mul (mem_point k) hx

theorem mem_powNat {A : QInterval} {x : Rat} (hx : mem A x) :
    ∀ n : Nat, mem (powNat A n) (ratPow x n)
  | 0 => mem_point 1
  | n + 1 => mem_mul hx (mem_powNat hx n)

theorem mem_pow4 {A : QInterval} {x : Rat} (hx : mem A x) :
    mem (pow4 A) ((x * x) * (x * x)) :=
  mem_sq (mem_sq hx)

theorem add_mono_subset {A1 A2 B1 B2 : QInterval}
    (hA : subset A1 A2) (hB : subset B1 B2) :
    subset (add A1 B1) (add A2 B2) := by
  unfold subset Interval.subset add Interval.add at *
  grind

theorem sub_mono_subset {A1 A2 B1 B2 : QInterval}
    (hA : subset A1 A2) (hB : subset B1 B2) :
    subset (sub A1 B1) (sub A2 B2) := by
  unfold subset Interval.subset sub Interval.sub at *
  grind

theorem strictLt_implies_lt {A B : QInterval} {x y : Rat}
    (hlt : strictLt A B) (hx : mem A x) (hy : mem B y) :
    x < y := by
  unfold strictLt at hlt
  unfold mem Interval.contains at hx hy
  grind

theorem leInterval_implies_le {A B : QInterval} {x y : Rat}
    (hle : leInterval A B) (hx : mem A x) (hy : mem B y) :
    x ≤ y := by
  unfold leInterval at hle
  unfold mem Interval.contains at hx hy
  grind

end QInterval

/-! ## 2. Generalized 7-SI-Base-Unit Dependent Dimensional Type (`Dim7` & `Quantity7`) -/

/-- Exact exponent vector over the 7 SI base units `(m, kg, s, A, K, mol, cd)`. -/
structure Dim7 where
  m : Int := 0
  kg : Int := 0
  s : Int := 0
  A : Int := 0
  K : Int := 0
  mol : Int := 0
  cd : Int := 0
  deriving DecidableEq, Repr

namespace Dim7

/-- Dimensionless identity element `1`. -/
def one : Dim7 := {}

/-- Abelian group product of SI dimensions (adds exponents). -/
def mul (a b : Dim7) : Dim7 :=
  { m := a.m + b.m
    kg := a.kg + b.kg
    s := a.s + b.s
    A := a.A + b.A
    K := a.K + b.K
    mol := a.mol + b.mol
    cd := a.cd + b.cd }

/-- Abelian group inverse of an SI dimension (negates exponents). -/
def inv (a : Dim7) : Dim7 :=
  { m := -a.m
    kg := -a.kg
    s := -a.s
    A := -a.A
    K := -a.K
    mol := -a.mol
    cd := -a.cd }

/-- Quotient of SI dimensions `a / b := a * b⁻¹`. -/
def div (a b : Dim7) : Dim7 :=
  mul a (inv b)

/-- Integer power of an SI dimension `a^n`. -/
def pow (a : Dim7) (n : Int) : Dim7 :=
  { m := a.m * n
    kg := a.kg * n
    s := a.s * n
    A := a.A * n
    K := a.K * n
    mol := a.mol * n
    cd := a.cd * n }

/-- Isomorphism to `PactSolarPhysics.Foundation.Dim`. -/
def toBaseDim (d : Dim7) : Dim :=
  { length := d.m
    mass := d.kg
    time := d.s
    current := d.A
    temperature := d.K
    amount := d.mol
    luminous := d.cd }

/-- Inverse isomorphism from `PactSolarPhysics.Foundation.Dim`. -/
def ofBaseDim (d : Dim) : Dim7 :=
  { m := d.length
    kg := d.mass
    s := d.time
    A := d.current
    K := d.temperature
    mol := d.amount
    cd := d.luminous }

theorem ofBaseDim_toBaseDim (d : Dim7) : ofBaseDim (toBaseDim d) = d := by
  cases d; rfl

theorem toBaseDim_ofBaseDim (d : Dim) : toBaseDim (ofBaseDim d) = d := by
  cases d; rfl

theorem mul_comm (a b : Dim7) : mul a b = mul b a := by
  cases a; cases b; unfold mul; congr 1 <;> grind

theorem mul_assoc (a b c : Dim7) : mul (mul a b) c = mul a (mul b c) := by
  cases a; cases b; cases c; unfold mul; congr 1 <;> grind

theorem mul_one (a : Dim7) : mul a one = a := by
  cases a; unfold mul one; congr 1 <;> grind

theorem mul_inv_cancel (a : Dim7) : mul a (inv a) = one := by
  cases a; unfold mul inv one; congr 1 <;> grind

end Dim7

/-- Standard 7-SI base and derived engineering dimensions. -/
abbrev dim7_one : Dim7 := Dim7.one
abbrev dim7_m : Dim7 := { m := 1 }
abbrev dim7_kg : Dim7 := { kg := 1 }
abbrev dim7_s : Dim7 := { s := 1 }
abbrev dim7_A : Dim7 := { A := 1 }
abbrev dim7_K : Dim7 := { K := 1 }
abbrev dim7_mol : Dim7 := { mol := 1 }
abbrev dim7_cd : Dim7 := { cd := 1 }

abbrev dim7_invMol : Dim7 := { mol := -1 }
abbrev dim7_area : Dim7 := { m := 2 }
abbrev dim7_volume : Dim7 := { m := 3 }
abbrev dim7_speed : Dim7 := { m := 1, s := -1 }
abbrev dim7_accel : Dim7 := { m := 1, s := -2 }
abbrev dim7_density : Dim7 := { kg := 1, m := -3 }
abbrev dim7_massFlow : Dim7 := { kg := 1, s := -1 }
abbrev dim7_force : Dim7 := { kg := 1, m := 1, s := -2 }
abbrev dim7_pressure : Dim7 := { kg := 1, m := -1, s := -2 }
abbrev dim7_energy : Dim7 := { kg := 1, m := 2, s := -2 }
abbrev dim7_power : Dim7 := { kg := 1, m := 2, s := -3 }
abbrev dim7_action : Dim7 := { kg := 1, m := 2, s := -1 }
abbrev dim7_charge : Dim7 := { A := 1, s := 1 }
abbrev dim7_voltage : Dim7 := { kg := 1, m := 2, s := -3, A := -1 }
abbrev dim7_resistance : Dim7 := { kg := 1, m := 2, s := -3, A := -2 }
abbrev dim7_resistivity : Dim7 := { kg := 1, m := 3, s := -3, A := -2 }
abbrev dim7_permittivity : Dim7 := { A := 2, s := 4, kg := -1, m := -3 }
abbrev dim7_permeability : Dim7 := { kg := 1, m := 1, s := -2, A := -2 }
abbrev dim7_entropy : Dim7 := { kg := 1, m := 2, s := -2, K := -1 }
abbrev dim7_molarGas : Dim7 := { kg := 1, m := 2, s := -2, mol := -1, K := -1 }
abbrev dim7_faraday : Dim7 := { A := 1, s := 1, mol := -1 }
abbrev dim7_heatFlux : Dim7 := { kg := 1, s := -3 }
abbrev dim7_stefanBoltzmann : Dim7 := { kg := 1, s := -3, K := -4 }
abbrev dim7_specificHeat : Dim7 := { m := 2, s := -2, K := -1 }
abbrev dim7_thermalCond : Dim7 := { kg := 1, m := 1, s := -3, K := -1 }
abbrev dim7_molarMass : Dim7 := { kg := 1, mol := -1 }

/-- Exact rational physical quantity indexed by its exact 7-SI dimension `d : Dim7`.
    Adding or comparing incompatible dimensions is rejected at compile time. -/
structure Quantity7 (d : Dim7) where
  val : Rat
  deriving DecidableEq, Repr

namespace Quantity7

def add {d : Dim7} (a b : Quantity7 d) : Quantity7 d := ⟨a.val + b.val⟩
def sub {d : Dim7} (a b : Quantity7 d) : Quantity7 d := ⟨a.val - b.val⟩
def neg {d : Dim7} (a : Quantity7 d) : Quantity7 d := ⟨-a.val⟩
def scale {d : Dim7} (k : Rat) (a : Quantity7 d) : Quantity7 d := ⟨k * a.val⟩
def mul {d1 d2 : Dim7} (a : Quantity7 d1) (b : Quantity7 d2) : Quantity7 (Dim7.mul d1 d2) :=
  ⟨a.val * b.val⟩
def div {d1 d2 : Dim7} (a : Quantity7 d1) (b : Quantity7 d2) : Quantity7 (Dim7.div d1 d2) :=
  ⟨a.val / b.val⟩
def sq {d : Dim7} (a : Quantity7 d) : Quantity7 (Dim7.mul d d) :=
  ⟨a.val * a.val⟩
def le {d : Dim7} (a b : Quantity7 d) : Prop := a.val ≤ b.val
def lt {d : Dim7} (a b : Quantity7 d) : Prop := a.val < b.val

instance {d : Dim7} : Add (Quantity7 d) := ⟨Quantity7.add⟩
instance {d : Dim7} : Sub (Quantity7 d) := ⟨Quantity7.sub⟩
instance {d : Dim7} : Neg (Quantity7 d) := ⟨Quantity7.neg⟩
instance {d : Dim7} : LE (Quantity7 d) := ⟨Quantity7.le⟩
instance {d : Dim7} : LT (Quantity7 d) := ⟨Quantity7.lt⟩

end Quantity7

/-- Certified rational interval quantity indexed by its exact 7-SI dimension `d : Dim7`. -/
structure IntervalQty7 (d : Dim7) where
  iv : QInterval
  deriving DecidableEq, Repr

namespace IntervalQty7

def point {d : Dim7} (q : Quantity7 d) : IntervalQty7 d :=
  ⟨QInterval.point q.val⟩

def add {d : Dim7} (a b : IntervalQty7 d) : IntervalQty7 d :=
  ⟨QInterval.add a.iv b.iv⟩

def sub {d : Dim7} (a b : IntervalQty7 d) : IntervalQty7 d :=
  ⟨QInterval.sub a.iv b.iv⟩

def mul {d1 d2 : Dim7} (a : IntervalQty7 d1) (b : IntervalQty7 d2) :
    IntervalQty7 (Dim7.mul d1 d2) :=
  ⟨QInterval.mul a.iv b.iv⟩

def div {d1 d2 : Dim7} (a : IntervalQty7 d1) (b : IntervalQty7 d2) (hpos : 0 < b.iv.lo) :
    IntervalQty7 (Dim7.div d1 d2) :=
  ⟨QInterval.div a.iv b.iv hpos⟩

def contains {d : Dim7} (I : IntervalQty7 d) (q : Quantity7 d) : Prop :=
  QInterval.mem I.iv q.val

end IntervalQty7

/-- Kernel-checked dimensional identities across SI mechanics, thermodynamics, and electromagnetism. -/
theorem dim7_codata_identities :
    Dim7.mul dim7_invMol dim7_entropy = dim7_molarGas ∧
    Dim7.mul dim7_invMol dim7_charge = dim7_faraday ∧
    Dim7.mul (Dim7.mul dim7_speed dim7_speed) (Dim7.mul dim7_permeability dim7_permittivity) = dim7_one ∧
    Dim7.mul dim7_stefanBoltzmann (Dim7.pow dim7_K 4) = dim7_heatFlux ∧
    Dim7.div dim7_power dim7_A = dim7_voltage ∧
    Dim7.div dim7_voltage dim7_A = dim7_resistance ∧
    Dim7.mul dim7_massFlow (Dim7.mul dim7_specificHeat dim7_K) = dim7_power := by
  refine ⟨rfl, rfl, rfl, rfl, rfl, rfl, rfl⟩

/-! ## 3. CODATA 2022 Exact Constants & Certified Rational Intervals -/

/-- Exact SI-2019 speed of light in vacuum: `c = 299,792,458 m/s`. -/
def c_const : Quantity7 dim7_speed := ⟨c_mps.val⟩

/-- Exact CGPM standard gravitational acceleration: `g = 9.80665 m/s²`. -/
def g_const : Quantity7 dim7_accel := ⟨980665 / 100000⟩

/-- Exact SI-2019 Planck constant: `h = 6.62607015 × 10⁻³⁴ J·s`. -/
def h_const : Quantity7 dim7_action :=
  ⟨662607015 / 1000000000000000000000000000000000000000000⟩

/-- Exact SI-2019 elementary charge: `e = 1.602176634 × 10⁻¹⁹ C`. -/
def e_const : Quantity7 dim7_charge :=
  ⟨1602176634 / 10000000000000000000000000000⟩

/-- Exact SI-2019 Boltzmann constant: `k_B = 1.380649 × 10⁻²³ J/K`. -/
def k_B_const : Quantity7 dim7_entropy :=
  ⟨1380649 / 100000000000000000000000000000⟩

/-- Exact SI-2019 Avogadro constant: `N_A = 6.02214076 × 10²³ mol⁻¹`. -/
def N_A_const : Quantity7 dim7_invMol :=
  ⟨602214076000000000000000⟩

/-- Exact SI-2019 derived molar gas constant `R = N_A · k_B = 8.31446261815324 J/(mol·K)`. -/
def R_const : Quantity7 dim7_molarGas :=
  Quantity7.mul N_A_const k_B_const

/-- Exact SI-2019 derived Faraday constant `F = N_A · e = 96,485.3321233100184 C/mol`. -/
def F_const : Quantity7 dim7_faraday :=
  Quantity7.mul N_A_const e_const

/-- Certified rational enclosure of `π ∈ [3.141592653, 3.141592654]`. -/
def pi_iv : QInterval :=
  ⟨3141592653 / 1000000000, 3141592654 / 1000000000, by grind⟩

/-- Exact point intervals for SI-2019 defining constants. -/
def c_iv : IntervalQty7 dim7_speed := IntervalQty7.point c_const
def g_iv : IntervalQty7 dim7_accel := IntervalQty7.point g_const
def h_iv : IntervalQty7 dim7_action := IntervalQty7.point h_const
def e_iv : IntervalQty7 dim7_charge := IntervalQty7.point e_const
def k_B_iv : IntervalQty7 dim7_entropy := IntervalQty7.point k_B_const
def N_A_iv : IntervalQty7 dim7_invMol := IntervalQty7.point N_A_const

/-- Certified CODATA 2022 molar gas constant interval `R ∈ [8.314462618, 8.314462619] J/(mol·K)`. -/
def R_iv : IntervalQty7 dim7_molarGas :=
  ⟨⟨8314462618 / 1000000000, 8314462619 / 1000000000, by grind⟩⟩

/-- Certified CODATA 2022 Faraday constant interval `F ∈ [96485.3321, 96485.3322] C/mol`. -/
def F_iv : IntervalQty7 dim7_faraday :=
  ⟨⟨964853321 / 10000, 964853322 / 10000, by grind⟩⟩

/-- Certified CODATA 2022 Stefan–Boltzmann constant interval
    `σ_SB ∈ [5.6703744 × 10⁻⁸, 5.6703745 × 10⁻⁸] W/(m²·K⁴)`. -/
def sigma_SB_iv : IntervalQty7 dim7_stefanBoltzmann :=
  ⟨⟨56703744 / 1000000000000000, 56703745 / 1000000000000000, by grind⟩⟩

/-- Certified CODATA 2022 vacuum magnetic permeability interval
    `μ_0 ∈ [1.256637060 × 10⁻⁶, 1.256637063 × 10⁻⁶] N/A²`
    (enclosing CODATA 2022 `1.25663706127(20) × 10⁻⁶`). -/
def mu_0_iv : IntervalQty7 dim7_permeability :=
  ⟨⟨1256637060 / 1000000000000000, 1256637063 / 1000000000000000, by grind⟩⟩

/-- Certified CODATA 2022 vacuum electric permittivity interval
    `ε_0 ∈ [8.85418781 × 10⁻¹², 8.85418783 × 10⁻¹²] F/m`
    (enclosing CODATA 2022 `8.8541878188(14) × 10⁻¹²`). -/
def eps_0_iv : IntervalQty7 dim7_permittivity :=
  ⟨⟨885418781 / 100000000000000000000, 885418783 / 100000000000000000000, by grind⟩⟩

/-! ## 4. Machine-Checked CODATA 2022 Fundamental Identities -/

/-- Exact SI-2019 molar gas constant identity: `R = N_A · k_B` lies in the certified `R_iv`
    and equals `8.31446261815324 J/(mol·K)`. -/
theorem codata_molar_gas_identity :
    R_iv.contains R_const ∧
    R_const.val = 831446261815324 / 100000000000000 ∧
    QInterval.mem (QInterval.mul N_A_iv.iv k_B_iv.iv) R_const.val := by
  refine ⟨?_, ?_, ?_⟩
  · unfold IntervalQty7.contains R_iv R_const Quantity7.mul N_A_const k_B_const
      QInterval.mem Interval.contains
    grind
  · unfold R_const Quantity7.mul N_A_const k_B_const
    grind
  · exact QInterval.mem_mul (QInterval.mem_point N_A_const.val) (QInterval.mem_point k_B_const.val)

/-- Exact SI-2019 Faraday constant identity: `F = N_A · e` lies in the certified `F_iv`
    and equals `96,485.3321233100184 C/mol`. -/
theorem codata_faraday_identity :
    F_iv.contains F_const ∧
    F_const.val = 964853321233100184 / 10000000000000 ∧
    QInterval.mem (QInterval.mul N_A_iv.iv e_iv.iv) F_const.val := by
  refine ⟨?_, ?_, ?_⟩
  · unfold IntervalQty7.contains F_iv F_const Quantity7.mul N_A_const e_const
      QInterval.mem Interval.contains
    grind
  · unfold F_const Quantity7.mul N_A_const e_const
    grind
  · exact QInterval.mem_mul (QInterval.mem_point N_A_const.val) (QInterval.mem_point e_const.val)

/-- Exact Maxwell electromagnetic wave-speed identity in CODATA 2022 intervals:
    `1 ∈ c² · μ_0 · ε_0`. -/
theorem codata_maxwell_c2_mu0_eps0_contains_one :
    QInterval.mem
      (QInterval.mul (QInterval.sq c_iv.iv) (QInterval.mul mu_0_iv.iv eps_0_iv.iv))
      1 := by
  have h1 : (1 : Rat) ≤
      (c_const.val * c_const.val) * (mu_0_iv.iv.hi * eps_0_iv.iv.hi) := by
    unfold c_const c_mps mu_0_iv eps_0_iv
    grind
  have h2 : (c_const.val * c_const.val) * (mu_0_iv.iv.lo * eps_0_iv.iv.lo) ≤ 1 := by
    unfold c_const c_mps mu_0_iv eps_0_iv
    grind
  have hsq : QInterval.mem (QInterval.sq c_iv.iv) (c_const.val * c_const.val) :=
    QInterval.mem_sq (QInterval.mem_point c_const.val)
  have hmu_lo : QInterval.mem mu_0_iv.iv mu_0_iv.iv.lo := ⟨Rat.le_refl, mu_0_iv.iv.valid⟩
  have hmu_hi : QInterval.mem mu_0_iv.iv mu_0_iv.iv.hi := ⟨mu_0_iv.iv.valid, Rat.le_refl⟩
  have heps_lo : QInterval.mem eps_0_iv.iv eps_0_iv.iv.lo := ⟨Rat.le_refl, eps_0_iv.iv.valid⟩
  have heps_hi : QInterval.mem eps_0_iv.iv eps_0_iv.iv.hi := ⟨eps_0_iv.iv.valid, Rat.le_refl⟩
  have hprod_lo := QInterval.mem_mul hsq (QInterval.mem_mul hmu_lo heps_lo)
  have hprod_hi := QInterval.mem_mul hsq (QInterval.mem_mul hmu_hi heps_hi)
  unfold QInterval.mem Interval.contains at hprod_lo hprod_hi ⊢
  grind

/-- Certified Stefan–Boltzmann formula consistency:
    for every `π ∈ pi_iv`, the exact defining expression `2 π⁵ k_B⁴ / (15 h³ c²)` lies
    inside `sigma_SB_iv = [5.6703744 × 10⁻⁸, 5.6703745 × 10⁻⁸] W/(m²·K⁴)`. -/
theorem codata_stefan_boltzmann_certified :
    ∀ p : Rat, QInterval.mem pi_iv p →
      QInterval.mem sigma_SB_iv.iv
        (2 * QInterval.ratPow p 5 * QInterval.ratPow k_B_const.val 4 /
          (15 * QInterval.ratPow h_const.val 3 * (c_const.val * c_const.val))) := by
  intro p hp
  unfold QInterval.mem Interval.contains pi_iv at hp
  rcases hp with ⟨hlo, hhi⟩
  have hp_pos : 0 ≤ p := by grind
  have hlo_pos : (0 : Rat) ≤ 3141592653 / 1000000000 := by grind
  have hpow_le : ∀ (a b : Rat), 0 ≤ a → a ≤ b → ∀ n : Nat,
      QInterval.ratPow a n ≤ QInterval.ratPow b n := by
    intro a b ha hab n
    induction n with
    | zero => exact Rat.le_refl
    | succ k ih =>
      unfold QInterval.ratPow
      have hb : 0 ≤ b := by grind
      have hpa : 0 ≤ QInterval.ratPow a k := by
        clear ih
        induction k with
        | zero => unfold QInterval.ratPow; grind
        | succ m ihm => unfold QInterval.ratPow; exact Rat.mul_nonneg ha ihm
      have h1 : a * QInterval.ratPow a k ≤ a * QInterval.ratPow b k :=
        Rat.mul_le_mul_of_nonneg_left ih ha
      have h2 : a * QInterval.ratPow b k ≤ b * QInterval.ratPow b k :=
        Rat.mul_le_mul_of_nonneg_right hab (Rat.le_trans hpa ih)
      exact Rat.le_trans h1 h2
  have hp5_lo : QInterval.ratPow (3141592653 / 1000000000) 5 ≤ QInterval.ratPow p 5 :=
    hpow_le _ _ hlo_pos hlo 5
  have hp5_hi : QInterval.ratPow p 5 ≤ QInterval.ratPow (3141592654 / 1000000000) 5 :=
    hpow_le _ _ hp_pos hhi 5
  -- Let factor K := 2 * k_B⁴ / (15 * h³ * c²) > 0
  have h_eval_lo :
      sigma_SB_iv.iv.lo ≤
        2 * QInterval.ratPow (3141592653 / 1000000000) 5 * QInterval.ratPow k_B_const.val 4 /
          (15 * QInterval.ratPow h_const.val 3 * (c_const.val * c_const.val)) := by
    unfold sigma_SB_iv k_B_const h_const c_const c_mps
    simp only [QInterval.ratPow]
    grind
  have h_eval_hi :
      2 * QInterval.ratPow (3141592654 / 1000000000) 5 * QInterval.ratPow k_B_const.val 4 /
          (15 * QInterval.ratPow h_const.val 3 * (c_const.val * c_const.val)) ≤
        sigma_SB_iv.iv.hi := by
    unfold sigma_SB_iv k_B_const h_const c_const c_mps
    simp only [QInterval.ratPow]
    grind
  have h_kB4_pos : 0 ≤ 2 * QInterval.ratPow k_B_const.val 4 := by
    unfold k_B_const; simp only [QInterval.ratPow]; grind
  have h_den_pos : 0 < 15 * QInterval.ratPow h_const.val 3 * (c_const.val * c_const.val) := by
    unfold h_const c_const c_mps; simp only [QInterval.ratPow]; grind
  have h_inv_pos : 0 ≤ (15 * QInterval.ratPow h_const.val 3 * (c_const.val * c_const.val))⁻¹ := by
    have := (Rat.inv_pos).mpr h_den_pos
    grind
  have h_mono : ∀ u v : Rat, u ≤ v →
      2 * u * QInterval.ratPow k_B_const.val 4 /
        (15 * QInterval.ratPow h_const.val 3 * (c_const.val * c_const.val)) ≤
      2 * v * QInterval.ratPow k_B_const.val 4 /
        (15 * QInterval.ratPow h_const.val 3 * (c_const.val * c_const.val)) := by
    intro u v huv
    rw [Rat.div_def, Rat.div_def]
    have hnum : 2 * u * QInterval.ratPow k_B_const.val 4 ≤
        2 * v * QInterval.ratPow k_B_const.val 4 := by
      have heq1 : 2 * u * QInterval.ratPow k_B_const.val 4 =
          u * (2 * QInterval.ratPow k_B_const.val 4) := by grind
      have heq2 : 2 * v * QInterval.ratPow k_B_const.val 4 =
          v * (2 * QInterval.ratPow k_B_const.val 4) := by grind
      rw [heq1, heq2]
      exact Rat.mul_le_mul_of_nonneg_right huv h_kB4_pos
    exact Rat.mul_le_mul_of_nonneg_right hnum h_inv_pos
  unfold QInterval.mem Interval.contains
  exact ⟨Rat.le_trans h_eval_lo (h_mono _ _ hp5_lo), Rat.le_trans (h_mono _ _ hp5_hi) h_eval_hi⟩

/-- Positivity of all fundamental CODATA constants. -/
theorem codata_constants_positive :
    0 < c_const.val ∧ 0 < g_const.val ∧ 0 < h_const.val ∧ 0 < e_const.val ∧
    0 < k_B_const.val ∧ 0 < N_A_const.val ∧ 0 < R_const.val ∧ 0 < F_const.val ∧
    0 < sigma_SB_iv.iv.lo ∧ 0 < mu_0_iv.iv.lo ∧ 0 < eps_0_iv.iv.lo := by
  simp only [R_const, F_const, Quantity7.mul, c_const, c_mps, g_const, h_const, e_const,
    k_B_const, N_A_const, sigma_SB_iv, mu_0_iv, eps_0_iv]
  grind

end PactPhysics.Foundation
