import PactSolarPhysics.Foundation.Units

/-!
# SI-2019 & IAU-2012 Exact Physical Constants (`PactSolarPhysics.Foundation.Constants`)

Authoritative exact defining constants from BIPM SI Brochure 9th Edition (2019),
IAU 2012 Resolution B2, NASA JPL Standish J2000 ephemerides, and PACT §25
deadman-switch execution boundary parameters.
-/

namespace PactSolarPhysics.Foundation

/-- Exact SI-2019 speed of light in vacuum: `c = 299,792,458 m/s`. -/
def c_mps : Quantity dimSpeed := ⟨299792458⟩

/-- Exact IAU-2012 Resolution B2 Astronomical Unit: `1 AU = 149,597,870,700 m`. -/
def AU_m : Quantity dimLength := ⟨149597870700⟩

/-- Mean volumetric radius of Earth: `R_earth = 6,371,000 m`. -/
def R_earth_m : Quantity dimLength := ⟨6371000⟩

/-- Mean volumetric radius of the Moon: `R_moon = 1,737,400 m`. -/
def R_moon_m : Quantity dimLength := ⟨1737400⟩

/-- Mean volumetric radius of Mars: `R_mars = 3,389,500 m`. -/
def R_mars_m : Quantity dimLength := ⟨3389500⟩

/-- Heliocentric gravitational parameter: `GM_sun = 1.32712440018 × 10²⁰ m³/s²`. -/
def GM_sun_m3s2 : Quantity dimGravParam := ⟨132712440018000000000⟩

/-- Geocentric gravitational parameter: `GM_earth = 3.986004418 × 10¹⁴ m³/s²`. -/
def GM_earth_m3s2 : Quantity dimGravParam := ⟨398600441800000⟩

/-- Mean obliquity of Earth's ecliptic at J2000.0 in degrees: `23.43928°`. -/
def obliquity_earth_deg : Rat := 2343928 / 100000

/-- PACT §25 human-in-the-loop teleop deadman budget in milliseconds: `300 ms`. -/
def deadman_ms : Rat := 300

/-- PACT §25 human-in-the-loop teleop deadman budget in seconds: `0.300 s`. -/
def deadman_s : Quantity dimTime := ⟨300 / 1000⟩

/-- Standard solar day duration: `86,400 s`. -/
def seconds_per_day : Quantity dimTime := ⟨86400⟩

/-- Standard fused-silica single-mode optical fiber refractive index (`SiO₂`, SMF-28): `n = 1.468`. -/
def fiber_refractive_index_sio2 : Rat := 1468 / 1000

/-- Signal propagation speed in fused-silica optical fiber: `v_fiber = c / 1.468 m/s`. -/
def c_fiber_mps : Quantity dimSpeed := ⟨c_mps.val / fiber_refractive_index_sio2⟩

theorem c_mps_pos : (0 : Rat) < c_mps.val := by
  unfold c_mps; grind

theorem AU_m_pos : (0 : Rat) < AU_m.val := by
  unfold AU_m; grind

theorem R_earth_pos : (0 : Rat) < R_earth_m.val := by
  unfold R_earth_m; grind

theorem R_moon_pos : (0 : Rat) < R_moon_m.val := by
  unfold R_moon_m; grind

theorem R_mars_pos : (0 : Rat) < R_mars_m.val := by
  unfold R_mars_m; grind

theorem GM_sun_pos : (0 : Rat) < GM_sun_m3s2.val := by
  unfold GM_sun_m3s2; grind

theorem GM_earth_pos : (0 : Rat) < GM_earth_m3s2.val := by
  unfold GM_earth_m3s2; grind

theorem deadman_s_pos : (0 : Rat) < deadman_s.val := by
  unfold deadman_s; grind

theorem c_fiber_pos : (0 : Rat) < c_fiber_mps.val := by
  unfold c_fiber_mps c_mps fiber_refractive_index_sio2; grind

theorem c_fiber_lt_c : c_fiber_mps.val < c_mps.val := by
  unfold c_fiber_mps c_mps fiber_refractive_index_sio2; grind

end PactSolarPhysics.Foundation
