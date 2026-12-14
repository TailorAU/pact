/**
 * Feature 4 — Standards-to-Physics Overlay on the Z Truth Layer.
 *
 * Binds public engineering standards and statutory clauses to:
 *  (a) exact underlying physical law & `PactPhysics` theorem ID,
 *  (b) empirical safety factor / capacity reduction factor envelope,
 *  (c) explicit unmodelled failure modes where simplified code models stop,
 *  (d) mandatory statutory human engineering sign-off (RPEQ / CPEng — PACT v2.3 §25.6).
 */

import { qiFromNumbers, serializeQInterval, type SerializedQInterval } from "./rational-interval.js";

export const STATUTORY_SIGN_OFF_ROLE =
  "RPEQ / CPEng (statutory human sign-off mandatory — PACT v2.3 §25.6)" as const;

export interface StandardPhysicsBinding {
  readonly id: string;
  readonly standardCode: string;
  readonly title: string;
  readonly jurisdiction: string;
  readonly graphNodeId: string | null;
  readonly physicalLaw: {
    readonly name: string;
    readonly equation: string;
    readonly theoremId: string;
    readonly leanModule: string;
  };
  readonly empiricalSafetyFactor: {
    readonly symbol: string;
    readonly description: string;
    readonly envelope: SerializedQInterval;
  };
  readonly unmodelledFailureModes: readonly string[];
  readonly statutorySignOffRequired: true;
  readonly statutoryRole: typeof STATUTORY_SIGN_OFF_ROLE;
}

export interface StandardsPhysicsResponse {
  readonly generatedAt: string;
  readonly count: number;
  readonly filters: {
    readonly jurisdiction: string | null;
    readonly code: string | null;
  };
  readonly statutorySignOffRequired: true;
  readonly statutoryRole: typeof STATUTORY_SIGN_OFF_ROLE;
  readonly bindings: readonly StandardPhysicsBinding[];
  readonly attribution: string;
}

export const STANDARDS_PHYSICS_ATTRIBUTION =
  "PACT Globe Z-Truth Standards-to-Physics Overlay (Public Engineering Standards & Statutory Clauses mapped to PactPhysics)";

export const STANDARDS_PHYSICS_BINDINGS: readonly StandardPhysicsBinding[] = [
  {
    id: "std-phys:as-nzs-1170-2",
    standardCode: "AS/NZS 1170.2",
    title: "Structural Design Actions — Part 2: Wind Actions",
    jurisdiction: "AU",
    graphNodeId: "urn:pact:axiom:thermodynamics-second-law",
    physicalLaw: {
      name: "Bernoulli Dynamic Wind Pressure & Momentum Drag",
      equation: "q = (1/2) * rho_air * V_gust^2; F_d = q * C_d * A",
      theoremId: "lean4:physics:mechanics:euler_buckling_certified_interval",
      leanModule: "PactPhysics.Laws.Mechanics",
    },
    empiricalSafetyFactor: {
      symbol: "gamma_W / M_d / M_t",
      description: "Ultimate wind load factor and directional/topographic multipliers (R500–R2000)",
      envelope: serializeQInterval(qiFromNumbers(1.0, 1.5)),
    },
    unmodelledFailureModes: [
      "aeroelastic flutter",
      "vortex-induced galloping",
      "3D turbulent CFD wake interference",
      "windborne cyclonic debris impact",
    ],
    statutorySignOffRequired: true,
    statutoryRole: STATUTORY_SIGN_OFF_ROLE,
  },
  {
    id: "std-phys:as-4100",
    standardCode: "AS 4100",
    title: "Steel Structures (Yield, Buckling & Member Capacity)",
    jurisdiction: "AU",
    graphNodeId: "urn:pact:standard:bipm-si-brochure-9",
    physicalLaw: {
      name: "Euler Elastic Buckling & Von Mises Yield Criterion",
      equation: "P_cr = pi^2 * E * I / L_eff^2; sigma_vm <= sigma_y / FOS",
      theoremId: "lean4:physics:mechanics:von_mises_yield_margin",
      leanModule: "PactPhysics.Laws.Mechanics",
    },
    empiricalSafetyFactor: {
      symbol: "phi",
      description: "AS 4100 capacity reduction factor for steel members and bolted/welded connections",
      envelope: serializeQInterval(qiFromNumbers(0.8, 0.9)),
    },
    unmodelledFailureModes: [
      "weld fatigue and heat-affected-zone brittle fracture",
      "residual rolling stress imperfections",
      "local web crippling and torsional-flexural interaction",
      "galvanic crevice corrosion at dissimilar-metal joints",
    ],
    statutorySignOffRequired: true,
    statutoryRole: STATUTORY_SIGN_OFF_ROLE,
  },
  {
    id: "std-phys:as-3600",
    standardCode: "AS 3600",
    title: "Concrete Structures (Compressive & Foundation Bearing)",
    jurisdiction: "AU",
    graphNodeId: "urn:pact:standard:bipm-si-brochure-9",
    physicalLaw: {
      name: "Static Equilibrium & Rankine Earth/Bearing Stress Envelope",
      equation: "sum(F) = 0; sum(M) = 0; K_a = (1 - sin(phi)) / (1 + sin(phi))",
      theoremId: "lean4:physics:mechanics:rankine_active_earth_pressure",
      leanModule: "PactPhysics.Laws.Mechanics",
    },
    empiricalSafetyFactor: {
      symbol: "phi",
      description: "AS 3600 strength reduction factor for reinforced concrete flexure, shear, and compression",
      envelope: serializeQInterval(qiFromNumbers(0.65, 0.85)),
    },
    unmodelledFailureModes: [
      "cyclic liquefaction under seismic shear",
      "alkali-silica reaction and chloride-induced rebar spalling",
      "long-term differential creep and shrinkage cracking",
      "punching shear under eccentric biaxial uplift",
    ],
    statutorySignOffRequired: true,
    statutoryRole: STATUTORY_SIGN_OFF_ROLE,
  },
  {
    id: "std-phys:as-nzs-3000-ieee-80",
    standardCode: "AS/NZS 3000 & IEEE 80",
    title: "Electrical Installations & Substation AC Earthing Safety",
    jurisdiction: "AU",
    graphNodeId: "urn:pact:legislation:au:ner-3-9-3",
    physicalLaw: {
      name: "Ohm's Law, 1/V^2 Joule Dissipation & IEEE 80 Earth Potential Rise",
      equation: "EPR = I_f * R_g; P_loss = (P / V)^2 * R",
      theoremId: "lean4:physics:electromag:ieee80_epr_step_touch_bound",
      leanModule: "PactPhysics.Laws.ElectroMag",
    },
    empiricalSafetyFactor: {
      symbol: "C_s / K_s / K_m",
      description: "IEEE 80 surface-layer derating and geometric mesh/step safety factors",
      envelope: serializeQInterval(qiFromNumbers(1.1, 1.5)),
    },
    unmodelledFailureModes: [
      "DC arc extinction and plasma restrike dynamics",
      "multi-layer soil stratification anisotropy",
      "transferred potential onto metallic third-party pipelines and telecoms",
      "transient lightning surge impedance above 100 kHz",
    ],
    statutorySignOffRequired: true,
    statutoryRole: STATUTORY_SIGN_OFF_ROLE,
  },
  {
    id: "std-phys:as-nzs-7000",
    standardCode: "AS/NZS 7000",
    title: "Overhead Line Design — Clearances & Conductor Thermal Rating",
    jurisdiction: "AU",
    graphNodeId: "urn:pact:legislation:au:ner-3-9-3",
    physicalLaw: {
      name: "Paschen/Peek Air Dielectric Breakdown & Joule Heating Balance",
      equation: "d_clearance >= d_min(V, rho_air, salinity); P_loss = I^2 * R(T)",
      theoremId: "lean4:physics:materials:paschen_peek_coastal_breakdown_margin",
      leanModule: "PactPhysics.Matter.Materials",
    },
    empiricalSafetyFactor: {
      symbol: "K_alt / K_poll",
      description: "Altitude air-density and coastal salt-pollution insulation coordination factors",
      envelope: serializeQInterval(qiFromNumbers(1.15, 1.6)),
    },
    unmodelledFailureModes: [
      "aeolian conductor vibration fatigue",
      "wet-snow / ice galloping and insulator flashover under bushfire smoke",
      "nonlinear conductor creep sag after extreme fault-current events",
    ],
    statutorySignOffRequired: true,
    statutoryRole: STATUTORY_SIGN_OFF_ROLE,
  },
  {
    id: "std-phys:iso-9613-2",
    standardCode: "ISO 9613-2",
    title: "Acoustics — Attenuation of Sound During Propagation Outdoors",
    jurisdiction: "INTL",
    graphNodeId: "urn:pact:legislation:au-qld:ep-act-1994",
    physicalLaw: {
      name: "Inverse-Square Spherical Acoustic Wave Energy Conservation",
      equation: "L_p = L_w - 20 * log10(r) - 11 - A_atm - A_gr",
      theoremId: "lean4:physics:codata:qinterval_le_implies_le",
      leanModule: "PactPhysics.Foundation.QInterval",
    },
    empiricalSafetyFactor: {
      symbol: "sigma_met",
      description: "Downwind meteorological propagation uncertainty margin (+3 dB(A) conservative envelope)",
      envelope: serializeQInterval(qiFromNumbers(1.0, 3.0)),
    },
    unmodelledFailureModes: [
      "nocturnal temperature inversion ducting",
      "low-frequency tonal transformer hum resonance",
      "3D turbulent CFD wind-shear refraction over complex ridges",
    ],
    statutorySignOffRequired: true,
    statutoryRole: STATUTORY_SIGN_OFF_ROLE,
  },
  {
    id: "std-phys:as-1940-nfpa",
    standardCode: "AS 1940 / NFPA 59A",
    title: "Thermal Radiation Separation & Hazardous Spill Bund Containment",
    jurisdiction: "AU",
    graphNodeId: "urn:pact:legislation:au-qld:ep-act-1994",
    physicalLaw: {
      name: "Stefan-Boltzmann Radiant Heat Flux & Mass Conservation Bunding",
      equation: "q'' = epsilon * F * sigma_SB * (T^4 - T_amb^4); V_bund >= 1.10 * V_spill",
      theoremId: "lean4:physics:thermo:stefan_boltzmann_radiant_flux",
      leanModule: "PactPhysics.Laws.Thermo",
    },
    empiricalSafetyFactor: {
      symbol: "FOS_bund / tau_atm",
      description: "110% primary containment freeboard and conservative unattenuated atmospheric transmissivity",
      envelope: serializeQInterval(qiFromNumbers(1.1, 1.35)),
    },
    unmodelledFailureModes: [
      "BLEVE overpressure blast wave and projectile fragmentation",
      "vapour cloud deflagration-to-detonation transition (DDT)",
      "lithium-ion thermal-runaway off-gas toxic plume dispersion",
    ],
    statutorySignOffRequired: true,
    statutoryRole: STATUTORY_SIGN_OFF_ROLE,
  },
  {
    id: "std-phys:ner-3-9-3",
    standardCode: "NER 3.9.3",
    title: "National Electricity Rules — Clause 3.9.3 Dispatch & Network Conservation",
    jurisdiction: "AU",
    graphNodeId: "urn:pact:legislation:au:ner-3-9-3",
    physicalLaw: {
      name: "Kirchhoff Node Power Conservation & 1/V^2 Transmission Loss",
      equation: "P_in = P_out + P_loss; P_loss = I^2 * R",
      theoremId: "lean4:physics:electromag:ohm_kirchhoff_node_loop",
      leanModule: "PactPhysics.Laws.ElectroMag",
    },
    empiricalSafetyFactor: {
      symbol: "N-1",
      description: "Credible contingency thermal and voltage-stability security envelope",
      envelope: serializeQInterval(qiFromNumbers(1.05, 1.25)),
    },
    unmodelledFailureModes: [
      "sub-synchronous torsional control interaction (SSTI)",
      "inverter-based resource grid-forming phase-lock-loop instability",
      "cascading protection relay maloperation under weak-grid short-circuit ratios",
    ],
    statutorySignOffRequired: true,
    statutoryRole: STATUTORY_SIGN_OFF_ROLE,
  },
  {
    id: "std-phys:qld-ep-act-1994",
    standardCode: "QLD EP Act 1994",
    title: "Queensland Environmental Protection Act 1994 — Zero-Discharge & Thermal Limits",
    jurisdiction: "AU-QLD",
    graphNodeId: "urn:pact:legislation:au-qld:ep-act-1994",
    physicalLaw: {
      name: "Closed-Loop Mass Conservation & Second Law Heat Rejection",
      equation: "sum(m_in) = sum(m_out); T_amb < T_fluid",
      theoremId: "lean4:physics:mass:zero_water_cooling_closed_loop",
      leanModule: "PactPhysics.Laws.Mass",
    },
    empiricalSafetyFactor: {
      symbol: "FOS_env",
      description: "Conservative receiving-environment thermal/acoustic/runoff compliance margin",
      envelope: serializeQInterval(qiFromNumbers(1.1, 1.25)),
    },
    unmodelledFailureModes: [
      "cumulative regional airshed and groundwater drawdown interaction",
      "extreme probable-maximum-precipitation (PMP) overland sheet-flow",
      "ecological receptor sensitivity seasonality",
    ],
    statutorySignOffRequired: true,
    statutoryRole: STATUTORY_SIGN_OFF_ROLE,
  },
] as const;

const SAFE_FILTER_RE = /^[A-Za-z0-9][A-Za-z0-9 .:/_-]{0,47}$/;

export function queryStandardsPhysicsOverlay(filters?: {
  readonly jurisdiction?: string;
  readonly code?: string;
}): StandardsPhysicsResponse {
  let jurisdiction: string | null = null;
  let code: string | null = null;

  if (filters?.jurisdiction !== undefined) {
    const j = filters.jurisdiction.trim();
    if (!SAFE_FILTER_RE.test(j)) {
      throw new RangeError("Invalid jurisdiction filter");
    }
    jurisdiction = j.toUpperCase();
  }
  if (filters?.code !== undefined) {
    const c = filters.code.trim();
    if (!SAFE_FILTER_RE.test(c)) {
      throw new RangeError("Invalid code filter");
    }
    code = c;
  }

  const filtered = STANDARDS_PHYSICS_BINDINGS.filter((b) => {
    if (jurisdiction && b.jurisdiction.toUpperCase() !== jurisdiction) {
      return false;
    }
    if (code && !b.standardCode.toLowerCase().includes(code.toLowerCase())) {
      return false;
    }
    return true;
  });

  return {
    generatedAt: new Date().toISOString(),
    count: filtered.length,
    filters: { jurisdiction, code },
    statutorySignOffRequired: true,
    statutoryRole: STATUTORY_SIGN_OFF_ROLE,
    bindings: filtered,
    attribution: STANDARDS_PHYSICS_ATTRIBUTION,
  };
}

export function getStandardsPhysicsBindingsForGraphNode(
  graphNodeId: string,
): readonly StandardPhysicsBinding[] {
  return STANDARDS_PHYSICS_BINDINGS.filter((b) => b.graphNodeId === graphNodeId);
}
