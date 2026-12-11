import PactSolarPhysics.Foundation.Interval
import PactSolarPhysics.Foundation.Units
import PactSolarPhysics.Foundation.Constants
import PactSolarPhysics.Orbital.Proof
import PactSolarPhysics.Frames.Proof
import PactSolarPhysics.Causality.Proof

/-!
# Kernel Axiom Audit (`PactSolarPhysics.Audit`)

Runs `#print axioms` on every Foundation soundness theorem and every Challenge/Proof
theorem across Domains 1, 2, and 3. Every theorem MUST depend exclusively on Lean's
standard kernel axioms (`propext`, `Classical.choice`, `Quot.sound`) with ZERO
`sorryAx`, ZERO `Lean.ofReduceBool`, and ZERO custom axioms.
-/

-- Layer 0: Foundation (Interval & Units)
#print axioms PactSolarPhysics.Foundation.Interval.mem_add
#print axioms PactSolarPhysics.Foundation.Interval.mem_sub
#print axioms PactSolarPhysics.Foundation.Interval.mem_mul
#print axioms PactSolarPhysics.Foundation.Interval.mem_div
#print axioms PactSolarPhysics.Foundation.Interval.mem_sq
#print axioms PactSolarPhysics.Foundation.Dim.mul_comm
#print axioms PactSolarPhysics.Foundation.Dim.mul_assoc
#print axioms PactSolarPhysics.Foundation.Dim.mul_inv_cancel

-- Domain 1: Orbital Mechanics
#print axioms PactSolarPhysics.Orbital.planar_orbit_position_orthogonal
#print axioms PactSolarPhysics.Orbital.planar_orbit_velocity_orthogonal
#print axioms PactSolarPhysics.Orbital.central_force_conserves_angMom
#print axioms PactSolarPhysics.Orbital.apsides_sum_twice_semimajor
#print axioms PactSolarPhysics.Orbital.ellipse_radius_bounds
#print axioms PactSolarPhysics.Orbital.vis_viva_bound_energy
#print axioms PactSolarPhysics.Orbital.perihelion_faster_than_aphelion
#print axioms PactSolarPhysics.Orbital.kepler_deriv_strictly_positive
#print axioms PactSolarPhysics.Orbital.kepler_strict_monotonicity_and_uniqueness
#print axioms PactSolarPhysics.Orbital.interval_orbit_envelope_sound
#print axioms PactSolarPhysics.Orbital.certified_j2000_planetary_envelopes
#print axioms PactSolarPhysics.Orbital.meeus_lunar_perigee_lower_bound

-- Domain 2: Planetary Reference Frames & Subsolar Geometry
#print axioms PactSolarPhysics.Frames.rotX_in_SO3
#print axioms PactSolarPhysics.Frames.rotY_in_SO3
#print axioms PactSolarPhysics.Frames.rotZ_in_SO3
#print axioms PactSolarPhysics.Frames.SO3_preserves_normSq
#print axioms PactSolarPhysics.Frames.SO3_closed_under_mul
#print axioms PactSolarPhysics.Frames.earth_obliquity_sidereal_in_SO3
#print axioms PactSolarPhysics.Frames.enu_right_handed_in_SO3
#print axioms PactSolarPhysics.Frames.subsolar_unique_closest_point
#print axioms PactSolarPhysics.Frames.subsolar_tropic_declination_bound
#print axioms PactSolarPhysics.Frames.subsolar_ground_speed_equator_vs_tropics
#print axioms PactSolarPhysics.Frames.solstice_dwell_denominator_monotone

-- Domain 3: Special Relativity Causality & PACT §25 Teleop Impossibility
#print axioms PactSolarPhysics.Causality.rtt_light_strict_mono
#print axioms PactSolarPhysics.Causality.rtt_causal_lower_bound
#print axioms PactSolarPhysics.Causality.earth_local_teleop_feasible
#print axioms PactSolarPhysics.Causality.lunar_deadman_impossible
#print axioms PactSolarPhysics.Causality.mars_autonomy_mandatory
#print axioms PactSolarPhysics.Causality.outer_planets_deep_space_mandatory
#print axioms PactSolarPhysics.Causality.voyager1_interstellar_delay
#print axioms PactSolarPhysics.Causality.pact_autonomy_tier_classification
