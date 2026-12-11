/-!
# SI-2019 7-Base-Unit Dimensional Type System (`PactSolarPhysics.Foundation.Units`)

Encodes the 7 SI base dimensions (`L, M, T, I, Θ, N, J`) as an Abelian group `Dim`
and indexes physical quantities `Quantity d` by their exact dimension `d : Dim`.
Dimensional mismatches (such as adding meters to seconds) are rejected statically
by the Lean 4 type checker.
-/

namespace PactSolarPhysics.Foundation

/-- Exponent vector in the 7-SI-base-unit Abelian group (L, M, T, I, Θ, N, J). -/
structure Dim where
  length : Int := 0
  mass : Int := 0
  time : Int := 0
  current : Int := 0
  temperature : Int := 0
  amount : Int := 0
  luminous : Int := 0
  deriving DecidableEq, Repr

namespace Dim

/-- Dimensionless identity element `1`. -/
def one : Dim := {}

/-- Group product of dimensions (exponent addition). -/
def mul (a b : Dim) : Dim :=
  { length := a.length + b.length
    mass := a.mass + b.mass
    time := a.time + b.time
    current := a.current + b.current
    temperature := a.temperature + b.temperature
    amount := a.amount + b.amount
    luminous := a.luminous + b.luminous }

/-- Group inverse of a dimension (exponent negation). -/
def inv (a : Dim) : Dim :=
  { length := -a.length
    mass := -a.mass
    time := -a.time
    current := -a.current
    temperature := -a.temperature
    amount := -a.amount
    luminous := -a.luminous }

/-- Quotient of dimensions `a / b := a * b⁻¹`. -/
def div (a b : Dim) : Dim :=
  mul a (inv b)

/-- Integer power of a dimension `a^n`. -/
def pow (a : Dim) (n : Int) : Dim :=
  { length := a.length * n
    mass := a.mass * n
    time := a.time * n
    current := a.current * n
    temperature := a.temperature * n
    amount := a.amount * n
    luminous := a.luminous * n }

theorem mul_comm (a b : Dim) : mul a b = mul b a := by
  cases a; cases b; unfold mul; congr 1 <;> grind

theorem mul_assoc (a b c : Dim) : mul (mul a b) c = mul a (mul b c) := by
  cases a; cases b; cases c; unfold mul; congr 1 <;> grind

theorem mul_one (a : Dim) : mul a one = a := by
  cases a; unfold mul one; congr 1 <;> grind

theorem one_mul (a : Dim) : mul one a = a := by
  cases a; unfold mul one; congr 1 <;> grind

theorem mul_inv_cancel (a : Dim) : mul a (inv a) = one := by
  cases a; unfold mul inv one; congr 1 <;> grind

theorem div_self (a : Dim) : div a a = one :=
  mul_inv_cancel a

end Dim

/-- Named SI mechanical and astrodynamic dimensions. -/
abbrev dimless : Dim := Dim.one
abbrev dimLength : Dim := { length := 1 }
abbrev dimMass : Dim := { mass := 1 }
abbrev dimTime : Dim := { time := 1 }
abbrev dimSpeed : Dim := { length := 1, time := -1 }
abbrev dimAccel : Dim := { length := 1, time := -2 }
abbrev dimArea : Dim := { length := 2 }
abbrev dimVolume : Dim := { length := 3 }
abbrev dimGravParam : Dim := { length := 3, time := -2 }
abbrev dimSpecificEnergy : Dim := { length := 2, time := -2 }
abbrev dimSpecificAngMom : Dim := { length := 2, time := -1 }

/-- A rational physical quantity statically indexed by its SI base-unit dimension `d`. -/
structure Quantity (d : Dim) where
  val : Rat
  deriving DecidableEq, Repr

namespace Quantity

/-- Addition requires identical dimensions `d`. -/
def add {d : Dim} (a b : Quantity d) : Quantity d :=
  ⟨a.val + b.val⟩

/-- Subtraction requires identical dimensions `d`. -/
def sub {d : Dim} (a b : Quantity d) : Quantity d :=
  ⟨a.val - b.val⟩

/-- Negation preserves dimension `d`. -/
def neg {d : Dim} (a : Quantity d) : Quantity d :=
  ⟨-a.val⟩

/-- Dimensionless rational scalar multiplication preserves dimension `d`. -/
def scale {d : Dim} (k : Rat) (a : Quantity d) : Quantity d :=
  ⟨k * a.val⟩

/-- Multiplication composes dimensions in the Abelian group `Dim`. -/
def mul {d1 d2 : Dim} (a : Quantity d1) (b : Quantity d2) : Quantity (Dim.mul d1 d2) :=
  ⟨a.val * b.val⟩

/-- Division subtracts dimensions in the Abelian group `Dim`. -/
def div {d1 d2 : Dim} (a : Quantity d1) (b : Quantity d2) : Quantity (Dim.div d1 d2) :=
  ⟨a.val / b.val⟩

/-- Squaring doubles dimension exponents. -/
def sq {d : Dim} (a : Quantity d) : Quantity (Dim.mul d d) :=
  ⟨a.val * a.val⟩

/-- Dimensionally consistent ordering `a ≤ b`. -/
def le {d : Dim} (a b : Quantity d) : Prop :=
  a.val ≤ b.val

/-- Dimensionally consistent strict ordering `a < b`. -/
def lt {d : Dim} (a b : Quantity d) : Prop :=
  a.val < b.val

instance {d : Dim} : Add (Quantity d) := ⟨Quantity.add⟩
instance {d : Dim} : Sub (Quantity d) := ⟨Quantity.sub⟩
instance {d : Dim} : Neg (Quantity d) := ⟨Quantity.neg⟩
instance {d : Dim} : LE (Quantity d) := ⟨Quantity.le⟩
instance {d : Dim} : LT (Quantity d) := ⟨Quantity.lt⟩

theorem add_comm {d : Dim} (a b : Quantity d) : a + b = b + a := by
  cases a; cases b
  show Quantity.mk _ = Quantity.mk _
  congr 1
  grind

theorem add_assoc {d : Dim} (a b c : Quantity d) : (a + b) + c = a + (b + c) := by
  cases a; cases b; cases c
  show Quantity.mk ((_ + _) + _) = Quantity.mk (_ + (_ + _))
  congr 1
  grind

/-- Type-checked verification that `length / speed` has exact dimension `dimTime`. -/
theorem dim_length_div_speed_eq_time : Dim.div dimLength dimSpeed = dimTime := by
  rfl

/-- Type-checked verification that `gravParam / length` has exact dimension `dimSpecificEnergy`. -/
theorem dim_gravParam_div_length_eq_specificEnergy :
    Dim.div dimGravParam dimLength = dimSpecificEnergy := by
  rfl

/-- Type-checked verification that `speed * speed` has exact dimension `dimSpecificEnergy`. -/
theorem dim_speed_sq_eq_specificEnergy :
    Dim.mul dimSpeed dimSpeed = dimSpecificEnergy := by
  rfl

/-- Type-checked verification that `length * speed` has exact dimension `dimSpecificAngMom`. -/
theorem dim_length_mul_speed_eq_specificAngMom :
    Dim.mul dimLength dimSpeed = dimSpecificAngMom := by
  rfl

end Quantity

end PactSolarPhysics.Foundation
