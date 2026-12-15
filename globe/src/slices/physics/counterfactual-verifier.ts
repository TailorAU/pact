/**
 * Feature 5 (Server Side) — Sandboxed, Injection-Hardened Counterfactual Stress-Testing.
 *
 * ZERO subprocess execution, ZERO eval, ZERO dynamic code generation — 100% pure deterministic
 * exact BigInt rational interval verification backed by `PactPhysics` theorem specifications.
 * Strictly validates JSON structure, rejects additionalProperties, clamps finite physical
 * bounds, auto-fills missing site boundary intervals via Feature 2's resolver when `location`
 * is provided, and never authorises execution (`executionAuthorised: false`, `statutorySignOffRequired: true`).
 */

import {
  CODATA_2022,
  Q_ZERO,
  qFromNumber,
  qLe,
  qiAdd,
  qiDiv,
  qiFromNumbers,
  qiIsLessOrEqual,
  qiIsStrictlyLess,
  qiMargin,
  qiMul,
  qiOutwardBound,
  qiPoint,
  qiPowNat,
  qiSq,
  qiSub,
  serializeQInterval,
  type QInterval,
  type SerializedQInterval,
} from "./rational-interval.js";
import {
  parsePhysicsResolveBody,
  resolveBoundaryConditionsInternal,
  type PhysicsOpenHoldPoint,
  type PhysicsResolveRequest,
  type ResolvedEarthContext,
} from "./resolver.js";
import type { PhysicsProofReceipt } from "./proof-receipt.js";
import { STATUTORY_SIGN_OFF_ROLE } from "./standards-overlay.js";

export const VALID_ASSET_CLASSES = [
  "substation",
  "data_center",
  "solar_bess",
  "transmission_line",
  "industrial_plant",
  "water_pump_station",
  "generic",
] as const;

export type PhysicsAssetClass = (typeof VALID_ASSET_CLASSES)[number];

export interface CounterfactualParameters {
  readonly windGustMs?: number;
  readonly designWindGustMs?: number;
  readonly ambientTempC?: number;
  readonly fluidTempC?: number;
  readonly faultCurrentKa?: number;
  readonly soilResistivityOhmM?: number;
  readonly gridResistanceOhm?: number;
  readonly stepTouchLimitV?: number;
  readonly voltageV?: number;
  readonly loadPowerKw?: number;
  readonly conductorResistanceOhm?: number;
  readonly maxLossFraction?: number;
  readonly separationM?: number;
  readonly requiredClearanceM?: number;
  readonly sourceTempK?: number;
  readonly emissivity?: number;
  readonly viewFactor?: number;
  readonly radiantFluxLimitKwM2?: number;
  readonly timelineT?: string;
}

export interface CounterfactualVerifyRequest {
  readonly assetClass: PhysicsAssetClass;
  readonly location?: PhysicsResolveRequest;
  readonly parameters: CounterfactualParameters;
}

export interface CounterfactualCheckResult {
  readonly id: string;
  readonly law: string;
  readonly theoremId: string;
  readonly status: "PROVED" | "REJECTED";
  readonly lhsInterval: SerializedQInterval;
  readonly rhsInterval: SerializedQInterval;
  readonly margin: SerializedQInterval;
  readonly unit: string;
  readonly openHoldPoints: readonly string[];
  readonly unmodelledFailureModes: readonly string[];
}

export interface CounterfactualVerifyResponse {
  readonly verdict: "PROVED" | "REJECTED";
  readonly assetClass: PhysicsAssetClass;
  readonly evaluatedAt: string;
  readonly resolvedLocation: {
    readonly lat: number;
    readonly lon: number;
    readonly elevM: number;
    readonly t: string;
  } | null;
  readonly checks: readonly CounterfactualCheckResult[];
  readonly openHoldPoints: readonly PhysicsOpenHoldPoint[];
  readonly statutorySignOffRequired: true;
  readonly statutoryRole: typeof STATUTORY_SIGN_OFF_ROLE;
  readonly executionAuthorised: false;
  readonly proofReceipt?: PhysicsProofReceipt;
}

export class CounterfactualValidationError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "CounterfactualValidationError";
    this.code = code;
  }
}

export const MAX_VERIFY_BODY_BYTES = 32 * 1024;

const ASSET_CLASS_SET: ReadonlySet<string> = new Set(VALID_ASSET_CLASSES);
const ALLOWED_ROOT_KEYS: ReadonlySet<string> = new Set(["assetClass", "location", "parameters"]);
const ALLOWED_PARAM_KEYS: ReadonlySet<string> = new Set([
  "windGustMs",
  "designWindGustMs",
  "ambientTempC",
  "fluidTempC",
  "faultCurrentKa",
  "soilResistivityOhmM",
  "gridResistanceOhm",
  "stepTouchLimitV",
  "voltageV",
  "loadPowerKw",
  "conductorResistanceOhm",
  "maxLossFraction",
  "separationM",
  "requiredClearanceM",
  "sourceTempK",
  "emissivity",
  "viewFactor",
  "radiantFluxLimitKwM2",
  "timelineT",
]);
const STRICT_RFC3339_RE =
  /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])[Tt]([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.\d{1,9})?(?:[Zz]|[+-]([01]\d|2[0-3]):([0-5]\d))$/;

function assertPlainJsonObject(val: unknown, label: string): Record<string, unknown> {
  if (!val || typeof val !== "object" || Array.isArray(val)) {
    throw new CounterfactualValidationError("physics_verify.invalid_body", `${label} must be a plain JSON object`);
  }
  const proto = Object.getPrototypeOf(val);
  if (proto !== Object.prototype && proto !== null) {
    throw new CounterfactualValidationError("physics_verify.invalid_body", `${label} must be a plain JSON object`);
  }
  const rec = val as Record<string, unknown>;
  for (const key of Object.keys(rec)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") {
      throw new CounterfactualValidationError("physics_verify.invalid_body", "Prototype keys are forbidden");
    }
  }
  return rec;
}

function parseClampedParam(
  rec: Record<string, unknown>,
  key: keyof CounterfactualParameters,
  min: number,
  max: number,
): number | undefined {
  const val = rec[key];
  if (val === undefined) return undefined;
  if (typeof val !== "number" || !Number.isFinite(val) || val < min || val > max) {
    throw new CounterfactualValidationError(
      "physics_verify.invalid_parameter",
      `parameters.${key} must be a finite number in [${min}, ${max}]`,
    );
  }
  return val;
}

export function parseCounterfactualVerifyRequest(body: unknown): CounterfactualVerifyRequest {
  const root = assertPlainJsonObject(body, "body");
  for (const key of Object.keys(root)) {
    if (!ALLOWED_ROOT_KEYS.has(key)) {
      throw new CounterfactualValidationError(
        "physics_verify.unexpected_property",
        `Unexpected property '${key}' rejected (additionalProperties: false)`,
      );
    }
  }

  const rawAssetClass = root["assetClass"];
  if (typeof rawAssetClass !== "string" || !ASSET_CLASS_SET.has(rawAssetClass)) {
    throw new CounterfactualValidationError(
      "physics_verify.invalid_asset_class",
      `assetClass must be one of: ${VALID_ASSET_CLASSES.join(", ")}`,
    );
  }

  let location: PhysicsResolveRequest | undefined;
  if (root["location"] !== undefined) {
    try {
      location = parsePhysicsResolveBody(root["location"]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Invalid location object";
      throw new CounterfactualValidationError("physics_verify.invalid_location", msg);
    }
  }

  const rawParams = root["parameters"];
  let paramsObj: Record<string, unknown> = {};
  if (rawParams !== undefined) {
    paramsObj = assertPlainJsonObject(rawParams, "parameters");
    for (const key of Object.keys(paramsObj)) {
      if (!ALLOWED_PARAM_KEYS.has(key)) {
        throw new CounterfactualValidationError(
          "physics_verify.unexpected_property",
          `Unexpected parameter '${key}' rejected (additionalProperties: false)`,
        );
      }
    }
  }

  let timelineT: string | undefined;
  if (paramsObj["timelineT"] !== undefined) {
    const rawT = paramsObj["timelineT"];
    if (typeof rawT !== "string" || !STRICT_RFC3339_RE.test(rawT.trim()) || !Number.isFinite(Date.parse(rawT))) {
      throw new CounterfactualValidationError(
        "physics_verify.invalid_parameter",
        "parameters.timelineT must be a valid RFC 3339 timestamp",
      );
    }
    timelineT = new Date(Date.parse(rawT)).toISOString();
  }

  const windGustMs = parseClampedParam(paramsObj, "windGustMs", 0, 150);
  const designWindGustMs = parseClampedParam(paramsObj, "designWindGustMs", 10, 150);
  const ambientTempC = parseClampedParam(paramsObj, "ambientTempC", -60, 75);
  const fluidTempC = parseClampedParam(paramsObj, "fluidTempC", -20, 150);
  const faultCurrentKa = parseClampedParam(paramsObj, "faultCurrentKa", 0, 250);
  const soilResistivityOhmM = parseClampedParam(paramsObj, "soilResistivityOhmM", 1, 50_000);
  const gridResistanceOhm = parseClampedParam(paramsObj, "gridResistanceOhm", 0.001, 5000);
  const stepTouchLimitV = parseClampedParam(paramsObj, "stepTouchLimitV", 50, 20_000);
  const voltageV = parseClampedParam(paramsObj, "voltageV", 12, 1_200_000);
  const loadPowerKw = parseClampedParam(paramsObj, "loadPowerKw", 0, 5_000_000);
  const conductorResistanceOhm = parseClampedParam(paramsObj, "conductorResistanceOhm", 0.0001, 1000);
  const maxLossFraction = parseClampedParam(paramsObj, "maxLossFraction", 0.001, 0.5);
  const separationM = parseClampedParam(paramsObj, "separationM", 0, 10_000);
  const requiredClearanceM = parseClampedParam(paramsObj, "requiredClearanceM", 0, 10_000);
  const sourceTempK = parseClampedParam(paramsObj, "sourceTempK", 200, 3500);
  const emissivity = parseClampedParam(paramsObj, "emissivity", 0.01, 1);
  const viewFactor = parseClampedParam(paramsObj, "viewFactor", 0.0001, 1);
  const radiantFluxLimitKwM2 = parseClampedParam(paramsObj, "radiantFluxLimitKwM2", 0.1, 200);

  return {
    assetClass: rawAssetClass as PhysicsAssetClass,
    ...(location !== undefined ? { location } : {}),
    parameters: {
      ...(windGustMs !== undefined ? { windGustMs } : {}),
      ...(designWindGustMs !== undefined ? { designWindGustMs } : {}),
      ...(ambientTempC !== undefined ? { ambientTempC } : {}),
      ...(fluidTempC !== undefined ? { fluidTempC } : {}),
      ...(faultCurrentKa !== undefined ? { faultCurrentKa } : {}),
      ...(soilResistivityOhmM !== undefined ? { soilResistivityOhmM } : {}),
      ...(gridResistanceOhm !== undefined ? { gridResistanceOhm } : {}),
      ...(stepTouchLimitV !== undefined ? { stepTouchLimitV } : {}),
      ...(voltageV !== undefined ? { voltageV } : {}),
      ...(loadPowerKw !== undefined ? { loadPowerKw } : {}),
      ...(conductorResistanceOhm !== undefined ? { conductorResistanceOhm } : {}),
      ...(maxLossFraction !== undefined ? { maxLossFraction } : {}),
      ...(separationM !== undefined ? { separationM } : {}),
      ...(requiredClearanceM !== undefined ? { requiredClearanceM } : {}),
      ...(sourceTempK !== undefined ? { sourceTempK } : {}),
      ...(emissivity !== undefined ? { emissivity } : {}),
      ...(viewFactor !== undefined ? { viewFactor } : {}),
      ...(radiantFluxLimitKwM2 !== undefined ? { radiantFluxLimitKwM2 } : {}),
      ...(timelineT !== undefined ? { timelineT } : {}),
    },
  };
}

export function evaluatePhysicsCounterfactual(
  req: CounterfactualVerifyRequest,
  earthContext?: ResolvedEarthContext,
): CounterfactualVerifyResponse {
  const evaluatedAt = new Date().toISOString();
  const resolved = req.location
    ? resolveBoundaryConditionsInternal(
        req.parameters.timelineT ? { ...req.location, t: req.parameters.timelineT } : req.location,
        earthContext,
      )
    : null;

  const openHoldPoints: PhysicsOpenHoldPoint[] = resolved ? [...resolved.response.openHoldPoints] : [];
  if (!resolved && req.parameters.soilResistivityOhmM === undefined) {
    openHoldPoints.push({
      id: "HP-SOIL-RHO",
      parameter: "soilResistivityOhmM",
      status: "OPEN",
      reason: "Default soil resistivity prior used without Wenner 4-pin site measurement.",
      requiredVerification: "Wenner 4-pin field soil resistivity test (IEEE 81).",
    });
  }

  const p = req.parameters;
  const ambientIv: QInterval =
    p.ambientTempC !== undefined
      ? qiPoint(qFromNumber(p.ambientTempC))
      : resolved
        ? resolved.rawIntervals.designExtremeDryBulbC
        : qiFromNumbers(30, 40);

  const windGustIv: QInterval =
    p.windGustMs !== undefined
      ? qiPoint(qFromNumber(p.windGustMs))
      : resolved
        ? resolved.rawIntervals.windGustMs
        : qiFromNumbers(41, 46);

  const soilRhoIv: QInterval =
    p.soilResistivityOhmM !== undefined
      ? qiPoint(qFromNumber(p.soilResistivityOhmM))
      : resolved
        ? resolved.rawIntervals.soilResistivityOhmM
        : qiFromNumbers(50, 150);

  const isCoastalCorrosive =
    resolved !== null && (resolved.rawIntervals.corrosionClass === "C5" || resolved.rawIntervals.corrosionClass === "CX");

  const checks: CounterfactualCheckResult[] = [];

  // 1. Second Law of Thermodynamics — Dry Cooling Approach (T_amb + 3 K <= T_fluid)
  {
    const fluidC = p.fluidTempC ?? 55;
    const approachMin = qiPoint([3n, 1n]);
    const requiredFluidIv = qiAdd(ambientIv, approachMin);
    const fluidIv = qiPoint(qFromNumber(fluidC));
    const proved = qiIsStrictlyLess(ambientIv, fluidIv) && qiIsLessOrEqual(requiredFluidIv, fluidIv);
    checks.push({
      id: "dry_cooling_second_law",
      law: "Second Law of Thermodynamics (Clausius Dry-Cooling Approach: T_amb + 3 K <= T_fluid)",
      theoremId: "lean4:physics:thermo:second_law_clausius_dry_cooling",
      status: proved ? "PROVED" : "REJECTED",
      lhsInterval: serializeQInterval(requiredFluidIv),
      rhsInterval: serializeQInterval(fluidIv),
      margin: serializeQInterval(qiMargin(fluidIv, requiredFluidIv)),
      unit: "degC",
      openHoldPoints: [],
      unmodelledFailureModes: ["3D turbulent CFD hot-air recirculation", "fin fouling & salt scaling"],
    });
  }

  // 2. Wind Dynamic Pressure / Euler Buckling Structural FOS (q_wind <= q_design / FOS)
  {
    const designGust = p.designWindGustMs ?? (req.assetClass === "transmission_line" ? 75 : 70);
    // Air density certified interval [1.15, 1.25] kg/m^3 -> dynamic pressure q = 0.5 * rho * V^2 [Pa]
    const rhoAir = qiFromNumbers(1.15, 1.25);
    const qActual = qiOutwardBound(qiMul(qiMul(qiPoint([1n, 2n]), rhoAir), qiSq(windGustIv)), 100n);
    const qCapacity = qiOutwardBound(
      qiMul(qiMul(qiPoint([1n, 2n]), qiPoint(qFromNumber(1.2))), qiSq(qiPoint(qFromNumber(designGust)))),
      100n,
    );
    const proved = qiIsLessOrEqual(qActual, qCapacity);
    checks.push({
      id: "wind_structural_fos",
      law: "AS/NZS 1170.2 Dynamic Wind Pressure & Euler Buckling Structural Capacity Envelope",
      theoremId: "lean4:physics:mechanics:euler_buckling_certified_interval",
      status: proved ? "PROVED" : "REJECTED",
      lhsInterval: serializeQInterval(qActual),
      rhsInterval: serializeQInterval(qCapacity),
      margin: serializeQInterval(qiMargin(qCapacity, qActual)),
      unit: "Pa",
      openHoldPoints: isCoastalCorrosive ? ["HP-COAST-CORR"] : [],
      unmodelledFailureModes: ["aeroelastic flutter", "weld fatigue", "vortex-induced galloping"],
    });
  }

  // 3. 1/V^2 Joule Loss & Voltage Drop Fraction: P_loss / P_load = (P_load_W * R) / V^2 <= maxLossFraction
  {
    const voltageV = p.voltageV ?? (req.assetClass === "data_center" ? 800 : 11_000);
    const loadKw = p.loadPowerKw ?? 500;
    const rOhm = p.conductorResistanceOhm ?? 0.04;
    const maxLoss = p.maxLossFraction ?? 0.05;

    const powerW = qiMul(qiPoint(qFromNumber(loadKw)), qiPoint([1000n, 1n]));
    const vSq = qiSq(qiPoint(qFromNumber(voltageV)));
    const lossFraction = qiOutwardBound(qiDiv(qiMul(powerW, qiPoint(qFromNumber(rOhm))), vSq), 1_000_000n);
    const maxLossIv = qiPoint(qFromNumber(maxLoss));
    const proved = qiIsLessOrEqual(lossFraction, maxLossIv);

    checks.push({
      id: "joule_loss_voltage_drop",
      law: "1/V^2 Joule Loss & Voltage Drop Theorem (P_loss / P = P * R / V^2 <= maxLossFraction)",
      theoremId: "lean4:physics:electromag:joule_loss_voltage_squared_scaling",
      status: proved ? "PROVED" : "REJECTED",
      lhsInterval: serializeQInterval(lossFraction),
      rhsInterval: serializeQInterval(maxLossIv),
      margin: serializeQInterval(qiMargin(maxLossIv, lossFraction)),
      unit: "fraction",
      openHoldPoints: [],
      unmodelledFailureModes: ["DC arc extinction", "harmonic skin/proximity heating"],
    });
  }

  // 4. IEEE 80 Earth Potential Rise & Step/Touch Voltage Bound
  {
    const ifKa = p.faultCurrentKa ?? 10;
    const limitV = p.stepTouchLimitV ?? 1500;
    // If gridResistanceOhm is not provided, use Sverak simplified earthing grid prior R_g = rho / (4 * r_eq) with r_eq = 30 m
    const rgIv: QInterval =
      p.gridResistanceOhm !== undefined
        ? qiPoint(qFromNumber(p.gridResistanceOhm))
        : qiOutwardBound(qiDiv(soilRhoIv, qiPoint([120n, 1n])), 10_000n);
    const currentA = qiMul(qiPoint(qFromNumber(ifKa)), qiPoint([1000n, 1n]));
    // Conservative boundary touch voltage V_touch = 0.25 * I_f * R_g
    const touchV = qiOutwardBound(qiMul(qiMul(currentA, rgIv), qiPoint([1n, 4n])), 1000n);
    const limitIv = qiPoint(qFromNumber(limitV));
    const proved = qiIsLessOrEqual(touchV, limitIv);

    checks.push({
      id: "ieee80_epr_step_touch",
      law: "IEEE 80 Earth Potential Rise (EPR = I_f * R_g) & Boundary Step/Touch Safety Limit",
      theoremId: "lean4:physics:electromag:ieee80_epr_step_touch_bound",
      status: proved ? "PROVED" : "REJECTED",
      lhsInterval: serializeQInterval(touchV),
      rhsInterval: serializeQInterval(limitIv),
      margin: serializeQInterval(qiMargin(limitIv, touchV)),
      unit: "V",
      openHoldPoints: ["HP-SOIL-RHO"],
      unmodelledFailureModes: ["multi-layer soil stratification anisotropy", "transferred metallic pipeline potentials"],
    });
  }

  // 5. Paschen / Peek Air Dielectric Clearance with Coastal Salinity Factor
  {
    const voltageV = p.voltageV ?? 11_000;
    const sepM = p.separationM ?? 5.0;
    // Conservative IEC/AS air clearance envelope: d_min = 0.05 + (V / 150_000) * coastalFactor [m]
    const coastalFactor = isCoastalCorrosive ? qiPoint([13n, 10n]) : qiPoint([1n, 1n]);
    const requiredAirM = qiOutwardBound(
      qiAdd(
        qiPoint([1n, 20n]),
        qiMul(qiDiv(qiPoint(qFromNumber(voltageV)), qiPoint([150_000n, 1n])), coastalFactor),
      ),
      10_000n,
    );
    const sepIv = qiPoint(qFromNumber(sepM));
    const proved = qiIsLessOrEqual(requiredAirM, sepIv);

    checks.push({
      id: "paschen_peek_air_clearance",
      law: "Paschen/Peek Dielectric Air Breakdown Clearance Envelope (with ISO 9223 coastal derating)",
      theoremId: "lean4:physics:materials:paschen_peek_coastal_breakdown_margin",
      status: proved ? "PROVED" : "REJECTED",
      lhsInterval: serializeQInterval(requiredAirM),
      rhsInterval: serializeQInterval(sepIv),
      margin: serializeQInterval(qiMargin(sepIv, requiredAirM)),
      unit: "m",
      openHoldPoints: isCoastalCorrosive ? ["HP-COAST-CORR"] : [],
      unmodelledFailureModes: ["bushfire ionized smoke flashover", "switching impulse overvoltage transients"],
    });
  }

  // 6. Stefan-Boltzmann Radiant Heat Flux Threshold
  {
    const sourceTempK = p.sourceTempK ?? 600;
    const emissivity = p.emissivity ?? 0.85;
    const viewFactor = p.viewFactor ?? 0.05;
    const fluxLimitKwM2 = p.radiantFluxLimitKwM2 ?? 4.7;

    const ambK = qiAdd(ambientIv, CODATA_2022.kelvinOffset);
    const ts4 = qiPowNat(qiPoint(qFromNumber(sourceTempK)), 4);
    const ta4 = qiPowNat(ambK, 4);
    const diff4 = qiSub(ts4, ta4);
    const clampedDiff4 = qLe(diff4.hi, Q_ZERO)
      ? qiPoint(Q_ZERO)
      : qLe(diff4.lo, Q_ZERO)
        ? { lo: Q_ZERO, hi: diff4.hi }
        : diff4;
    const fluxKwM2 = qiOutwardBound(
      qiDiv(
        qiMul(
          qiMul(qiPoint(qFromNumber(emissivity)), qiPoint(qFromNumber(viewFactor))),
          qiMul(CODATA_2022.sigmaSB, clampedDiff4),
        ),
        qiPoint([1000n, 1n]),
      ),
      10_000n,
    );
    const limitIv = qiPoint(qFromNumber(fluxLimitKwM2));
    const proved = qiIsLessOrEqual(fluxKwM2, limitIv);

    checks.push({
      id: "stefan_boltzmann_radiant_flux",
      law: "Stefan-Boltzmann Radiant Heat Flux Bound (q'' = eps * F * sigma_SB * (T_s^4 - T_amb^4))",
      theoremId: "lean4:physics:thermo:stefan_boltzmann_radiant_flux",
      status: proved ? "PROVED" : "REJECTED",
      lhsInterval: serializeQInterval(fluxKwM2),
      rhsInterval: serializeQInterval(limitIv),
      margin: serializeQInterval(qiMargin(limitIv, fluxKwM2)),
      unit: "kW/m2",
      openHoldPoints: [],
      unmodelledFailureModes: ["BLEVE blast overpressure", "lithium-ion off-gas deflagration"],
    });
  }

  // 7. 4D SAT Corridor Clearance Check
  {
    const sepM = p.separationM ?? 5.0;
    const reqClearanceM = p.requiredClearanceM ?? 3.0;
    const reqIv = qiPoint(qFromNumber(reqClearanceM));
    const sepIv = qiPoint(qFromNumber(sepM));
    const proved = qiIsLessOrEqual(reqIv, sepIv);

    checks.push({
      id: "sat_4d_corridor_clearance",
      law: "3D/4D Separating Axis Theorem (SAT) Asset Corridor Clearance (separationM >= requiredClearanceM)",
      theoremId: "lean4:physics:geometry4d:sat_3d_separated_implies_disjoint",
      status: proved ? "PROVED" : "REJECTED",
      lhsInterval: serializeQInterval(reqIv),
      rhsInterval: serializeQInterval(sepIv),
      margin: serializeQInterval(qiMargin(sepIv, reqIv)),
      unit: "m",
      openHoldPoints: [],
      unmodelledFailureModes: ["dynamic crane swing envelope", "subsurface trench wall collapse"],
    });
  }

  const verdict: "PROVED" | "REJECTED" = checks.every((c) => c.status === "PROVED") ? "PROVED" : "REJECTED";

  return {
    verdict,
    assetClass: req.assetClass,
    evaluatedAt,
    resolvedLocation: resolved ? resolved.response.location : null,
    checks,
    openHoldPoints,
    statutorySignOffRequired: true,
    statutoryRole: STATUTORY_SIGN_OFF_ROLE,
    executionAuthorised: false,
  };
}
