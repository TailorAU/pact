/**
 * Feature 6 — Conservation-Checked Mass, Energy & Resource Ledger.
 *
 * Verifies exact BigInt rational conservation laws across one or more assets/sites:
 *  1. Stoichiometric mass fraction closure (sum(w_i) === 1),
 *  2. Water mass balance (intake + makeup === evaporation + discharge) & zero-water cooling proof,
 *  3. Energy 1st Law (P_in === P_out + P_loss) & 2nd Law Carnot bound (eta <= 1 - T_c / T_h),
 *  4. Circularity mass balance (virgin + recycled === recovered + landfill),
 *  5. Embodied CO2e & regional material rollups (Cu, Steel, Al, Concrete).
 * Fails closed (`conservationStatus: "VIOLATED"`) with exact rational residuals on any violation.
 */

import {
  getCertifiedMaterial,
  getElementBySymbol,
  verifyStoichiometricClosure,
} from "./matter-kernel.js";
import {
  Q_ZERO,
  qAdd,
  qEq,
  qFromNumber,
  qGt,
  qLe,
  qMul,
  qSub,
  qToNumber,
  qiAdd,
  qiMul,
  qiOutwardBound,
  qiPoint,
  serializeQInterval,
  type QInterval,
  type Rational,
  type SerializedQInterval,
} from "./rational-interval.js";

export interface LedgerMaterialInput {
  readonly materialId: string;
  readonly massTonnes: number;
  readonly compositionOverride?: readonly {
    readonly symbol: string;
    readonly massFraction: number;
  }[];
}

export interface LedgerWaterStreamsInput {
  readonly intakeKlYr: number;
  readonly makeupKlYr: number;
  readonly evaporationKlYr: number;
  readonly dischargeKlYr: number;
  readonly closedLoopRecirculationKlYr?: number;
}

export interface LedgerEnergyStreamsInput {
  readonly powerInMw: number;
  readonly powerOutMw: number;
  readonly powerLossMw: number;
  readonly hotTempK?: number;
  readonly coldTempK?: number;
}

export interface LedgerCircularityInput {
  readonly virginInputTonnes: number;
  readonly recycledInputTonnes: number;
  readonly recoveredOutputTonnes: number;
  readonly landfillOutputTonnes: number;
}

export interface LedgerAssetInput {
  readonly assetId: string;
  readonly name: string;
  readonly region: string;
  readonly materials: readonly LedgerMaterialInput[];
  readonly waterStreams: LedgerWaterStreamsInput;
  readonly energyStreams: LedgerEnergyStreamsInput;
  readonly circularity?: LedgerCircularityInput;
}

export interface ConservationLedgerRequest {
  readonly assets: readonly LedgerAssetInput[];
}

export interface ConservationViolation {
  readonly assetId: string;
  readonly law:
    | "STOICHIOMETRY_CLOSURE"
    | "WATER_MASS_BALANCE"
    | "FIRST_LAW_ENERGY"
    | "SECOND_LAW_CARNOT"
    | "CIRCULARITY_MASS_BALANCE";
  readonly theoremId: string;
  readonly residualRational: readonly [string, string];
  readonly residualApprox: number;
  readonly detail: string;
}

export interface LedgerAssetVerification {
  readonly assetId: string;
  readonly name: string;
  readonly region: string;
  readonly conservationStatus: "PROVED" | "VIOLATED";
  readonly stoichiometryProved: boolean;
  readonly waterBalanceProved: boolean;
  readonly zeroWaterCoolingProved: boolean;
  readonly firstLawEnergyProved: boolean;
  readonly carnotSecondLawProved: boolean;
  readonly circularityProved: boolean;
  readonly massTonnes: number;
  readonly embodiedCo2eTonnesInterval: SerializedQInterval;
  readonly violations: readonly ConservationViolation[];
}

export interface ConservationLedgerResponse {
  readonly evaluatedAt: string;
  readonly mode: "reference" | "evaluated";
  readonly conservationStatus: "PROVED" | "VIOLATED";
  readonly assetCount: number;
  readonly violations: readonly ConservationViolation[];
  readonly totals: {
    readonly tonnesCu: number;
    readonly tonnesSteel: number;
    readonly tonnesAl: number;
    readonly tonnesConcrete: number;
    readonly totalMassTonnes: number;
    readonly totalPowerInMw: number;
    readonly totalPowerOutMw: number;
    readonly totalLossMw: number;
    readonly waterIntakeKl: number;
    readonly waterMakeupKl: number;
    readonly waterDischargeKl: number;
    readonly zeroWaterCoolingAssets: number;
    readonly embodiedCo2eTonnes: number;
    readonly embodiedCo2eTonnesInterval: SerializedQInterval;
  };
  readonly perAsset: readonly LedgerAssetVerification[];
  readonly theoremIds: readonly string[];
  readonly attribution: string;
}

export class ConservationLedgerValidationError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "ConservationLedgerValidationError";
    this.code = code;
  }
}

export const CONSERVATION_LEDGER_ATTRIBUTION =
  "PACT Globe Conservation-Checked Mass, Energy & Resource Ledger (PactPhysics Stoichiometric & Thermodynamic Closure)";

const ALLOWED_ROOT_KEYS: ReadonlySet<string> = new Set(["assets"]);
const ALLOWED_ASSET_KEYS: ReadonlySet<string> = new Set([
  "assetId",
  "name",
  "region",
  "materials",
  "waterStreams",
  "energyStreams",
  "circularity",
]);
const ALLOWED_MAT_KEYS: ReadonlySet<string> = new Set(["materialId", "massTonnes", "compositionOverride"]);
const ALLOWED_OVERRIDE_KEYS: ReadonlySet<string> = new Set(["symbol", "massFraction"]);
const ALLOWED_WATER_KEYS: ReadonlySet<string> = new Set([
  "intakeKlYr",
  "makeupKlYr",
  "evaporationKlYr",
  "dischargeKlYr",
  "closedLoopRecirculationKlYr",
]);
const ALLOWED_ENERGY_KEYS: ReadonlySet<string> = new Set([
  "powerInMw",
  "powerOutMw",
  "powerLossMw",
  "hotTempK",
  "coldTempK",
]);
const ALLOWED_CIRC_KEYS: ReadonlySet<string> = new Set([
  "virginInputTonnes",
  "recycledInputTonnes",
  "recoveredOutputTonnes",
  "landfillOutputTonnes",
]);
const SAFE_LABEL_RE = /^[A-Za-z0-9][A-Za-z0-9 _.:/()-]{0,127}$/;

function assertPlainObject(val: unknown, label: string, allowed: ReadonlySet<string>): Record<string, unknown> {
  if (!val || typeof val !== "object" || Array.isArray(val)) {
    throw new ConservationLedgerValidationError("ledger.invalid_request", `${label} must be a JSON object`);
  }
  const proto = Object.getPrototypeOf(val);
  if (proto !== Object.prototype && proto !== null) {
    throw new ConservationLedgerValidationError("ledger.invalid_request", `${label} must be a plain JSON object`);
  }
  const rec = val as Record<string, unknown>;
  for (const key of Object.keys(rec)) {
    if (!allowed.has(key)) {
      throw new ConservationLedgerValidationError(
        "ledger.invalid_request",
        `Unexpected property '${key}' on ${label}`,
      );
    }
  }
  return rec;
}

function parseNonNegativeFinite(val: unknown, max: number, label: string): number {
  if (typeof val !== "number" || !Number.isFinite(val) || val < 0 || val > max) {
    throw new ConservationLedgerValidationError(
      "ledger.invalid_request",
      `${label} must be a finite number in [0, ${max}]`,
    );
  }
  return val;
}

function parseSafeString(val: unknown, label: string): string {
  if (typeof val !== "string" || !SAFE_LABEL_RE.test(val.trim())) {
    throw new ConservationLedgerValidationError("ledger.invalid_request", `${label} is invalid`);
  }
  return val.trim();
}

export function parseConservationLedgerRequest(body: unknown): ConservationLedgerRequest {
  const root = assertPlainObject(body, "body", ALLOWED_ROOT_KEYS);
  const rawAssets = root["assets"];
  if (!Array.isArray(rawAssets) || rawAssets.length === 0 || rawAssets.length > 100) {
    throw new ConservationLedgerValidationError(
      "ledger.invalid_request",
      "assets must be a non-empty array of 1..100 asset declarations",
    );
  }

  const assets: LedgerAssetInput[] = rawAssets.map((raw, idx) => {
    const label = `assets[${idx}]`;
    const obj = assertPlainObject(raw, label, ALLOWED_ASSET_KEYS);
    const assetId = parseSafeString(obj["assetId"], `${label}.assetId`);
    const name = parseSafeString(obj["name"], `${label}.name`);
    const region = parseSafeString(obj["region"], `${label}.region`);

    const rawMats = obj["materials"];
    if (!Array.isArray(rawMats) || rawMats.length === 0 || rawMats.length > 64) {
      throw new ConservationLedgerValidationError(
        "ledger.invalid_request",
        `${label}.materials must be a non-empty array (max 64)`,
      );
    }
    const materials: LedgerMaterialInput[] = rawMats.map((mRaw, mIdx) => {
      const mLabel = `${label}.materials[${mIdx}]`;
      const mObj = assertPlainObject(mRaw, mLabel, ALLOWED_MAT_KEYS);
      const materialId = parseSafeString(mObj["materialId"], `${mLabel}.materialId`);
      if (!getCertifiedMaterial(materialId) && !getElementBySymbol(materialId)) {
        throw new ConservationLedgerValidationError(
          "ledger.unknown_material",
          `Unknown materialId '${materialId}' (must reference PactPhysics matter-kernel material or IUPAC symbol)`,
        );
      }
      const massTonnes = parseNonNegativeFinite(mObj["massTonnes"], 1e9, `${mLabel}.massTonnes`);

      let compositionOverride: { readonly symbol: string; readonly massFraction: number }[] | undefined;
      if (mObj["compositionOverride"] !== undefined) {
        const rawOvr = mObj["compositionOverride"];
        if (!Array.isArray(rawOvr) || rawOvr.length === 0 || rawOvr.length > 32) {
          throw new ConservationLedgerValidationError(
            "ledger.invalid_request",
            `${mLabel}.compositionOverride must be a non-empty array (max 32)`,
          );
        }
        compositionOverride = rawOvr.map((oRaw, oIdx) => {
          const oObj = assertPlainObject(oRaw, `${mLabel}.compositionOverride[${oIdx}]`, ALLOWED_OVERRIDE_KEYS);
          const symbol = parseSafeString(oObj["symbol"], `${mLabel}.compositionOverride[${oIdx}].symbol`);
          if (!getElementBySymbol(symbol)) {
            throw new ConservationLedgerValidationError(
              "ledger.unknown_element",
              `Unknown IUPAC element symbol '${symbol}'`,
            );
          }
          const massFraction = parseNonNegativeFinite(
            oObj["massFraction"],
            2,
            `${mLabel}.compositionOverride[${oIdx}].massFraction`,
          );
          return { symbol, massFraction };
        });
      }
      return {
        materialId,
        massTonnes,
        ...(compositionOverride !== undefined ? { compositionOverride } : {}),
      };
    });

    const wObj = assertPlainObject(obj["waterStreams"], `${label}.waterStreams`, ALLOWED_WATER_KEYS);
    const closedLoopRecirculationKlYr =
      wObj["closedLoopRecirculationKlYr"] !== undefined
        ? parseNonNegativeFinite(wObj["closedLoopRecirculationKlYr"], 1e10, `${label}.waterStreams.closedLoopRecirculationKlYr`)
        : undefined;
    const waterStreams: LedgerWaterStreamsInput = {
      intakeKlYr: parseNonNegativeFinite(wObj["intakeKlYr"], 1e10, `${label}.waterStreams.intakeKlYr`),
      makeupKlYr: parseNonNegativeFinite(wObj["makeupKlYr"], 1e10, `${label}.waterStreams.makeupKlYr`),
      evaporationKlYr: parseNonNegativeFinite(wObj["evaporationKlYr"], 1e10, `${label}.waterStreams.evaporationKlYr`),
      dischargeKlYr: parseNonNegativeFinite(wObj["dischargeKlYr"], 1e10, `${label}.waterStreams.dischargeKlYr`),
      ...(closedLoopRecirculationKlYr !== undefined ? { closedLoopRecirculationKlYr } : {}),
    };

    const eObj = assertPlainObject(obj["energyStreams"], `${label}.energyStreams`, ALLOWED_ENERGY_KEYS);
    const hotTempK =
      eObj["hotTempK"] !== undefined
        ? parseNonNegativeFinite(eObj["hotTempK"], 6000, `${label}.energyStreams.hotTempK`)
        : undefined;
    const coldTempK =
      eObj["coldTempK"] !== undefined
        ? parseNonNegativeFinite(eObj["coldTempK"], 6000, `${label}.energyStreams.coldTempK`)
        : undefined;
    const energyStreams: LedgerEnergyStreamsInput = {
      powerInMw: parseNonNegativeFinite(eObj["powerInMw"], 1e6, `${label}.energyStreams.powerInMw`),
      powerOutMw: parseNonNegativeFinite(eObj["powerOutMw"], 1e6, `${label}.energyStreams.powerOutMw`),
      powerLossMw: parseNonNegativeFinite(eObj["powerLossMw"], 1e6, `${label}.energyStreams.powerLossMw`),
      ...(hotTempK !== undefined ? { hotTempK } : {}),
      ...(coldTempK !== undefined ? { coldTempK } : {}),
    };

    let circularity: LedgerCircularityInput | undefined;
    if (obj["circularity"] !== undefined) {
      const cObj = assertPlainObject(obj["circularity"], `${label}.circularity`, ALLOWED_CIRC_KEYS);
      circularity = {
        virginInputTonnes: parseNonNegativeFinite(cObj["virginInputTonnes"], 1e9, `${label}.circularity.virginInputTonnes`),
        recycledInputTonnes: parseNonNegativeFinite(cObj["recycledInputTonnes"], 1e9, `${label}.circularity.recycledInputTonnes`),
        recoveredOutputTonnes: parseNonNegativeFinite(cObj["recoveredOutputTonnes"], 1e9, `${label}.circularity.recoveredOutputTonnes`),
        landfillOutputTonnes: parseNonNegativeFinite(cObj["landfillOutputTonnes"], 1e9, `${label}.circularity.landfillOutputTonnes`),
      };
    }

    return {
      assetId,
      name,
      region,
      materials,
      waterStreams,
      energyStreams,
      ...(circularity !== undefined ? { circularity } : {}),
    };
  });

  return { assets };
}

export const SYNTHETIC_REFERENCE_LEDGER_ASSETS: readonly LedgerAssetInput[] = [
  {
    assetId: "ref-asset-au-qld-compute-01",
    name: "Synthetic Dry-Cooled Compute Node Alpha",
    region: "AU-QLD",
    materials: [
      { materialId: "CopperETP", massTonnes: 120 },
      { materialId: "CarbonSteel", massTonnes: 850 },
      { materialId: "Aluminium6061", massTonnes: 95 },
      { materialId: "ConcreteN40", massTonnes: 4200 },
    ],
    waterStreams: {
      intakeKlYr: 0,
      makeupKlYr: 0,
      evaporationKlYr: 0,
      dischargeKlYr: 0,
      closedLoopRecirculationKlYr: 18500,
    },
    energyStreams: {
      powerInMw: 50,
      powerOutMw: 46.5,
      powerLossMw: 3.5,
    },
    circularity: {
      virginInputTonnes: 4500,
      recycledInputTonnes: 765,
      recoveredOutputTonnes: 4950,
      landfillOutputTonnes: 315,
    },
  },
  {
    assetId: "ref-asset-au-nsw-bess-02",
    name: "Synthetic Grid-Scale LFP Storage Beta",
    region: "AU-NSW",
    materials: [
      { materialId: "LiFePO4", massTonnes: 340 },
      { materialId: "CopperETP", massTonnes: 65 },
      { materialId: "Aluminium6061", massTonnes: 110 },
      { materialId: "CarbonSteel", massTonnes: 420 },
      { materialId: "ConcreteN40", massTonnes: 1800 },
    ],
    waterStreams: {
      intakeKlYr: 0,
      makeupKlYr: 0,
      evaporationKlYr: 0,
      dischargeKlYr: 0,
      closedLoopRecirculationKlYr: 4200,
    },
    energyStreams: {
      powerInMw: 100,
      powerOutMw: 89,
      powerLossMw: 11,
    },
    circularity: {
      virginInputTonnes: 2200,
      recycledInputTonnes: 535,
      recoveredOutputTonnes: 2580,
      landfillOutputTonnes: 155,
    },
  },
  {
    assetId: "ref-asset-au-sa-substation-03",
    name: "Synthetic 275kV Transmission Substation Gamma",
    region: "AU-SA",
    materials: [
      { materialId: "CopperETP", massTonnes: 85 },
      { materialId: "CarbonSteel", massTonnes: 610 },
      { materialId: "Aluminium6061", massTonnes: 75 },
      { materialId: "ConcreteN50", massTonnes: 2600 },
      { materialId: "Stainless316L", massTonnes: 30 },
    ],
    waterStreams: {
      intakeKlYr: 120,
      makeupKlYr: 0,
      evaporationKlYr: 100,
      dischargeKlYr: 20,
    },
    energyStreams: {
      powerInMw: 250,
      powerOutMw: 247.5,
      powerLossMw: 2.5,
    },
  },
] as const;

export function evaluateConservationLedger(
  req: ConservationLedgerRequest,
  mode: "reference" | "evaluated" = "evaluated",
): ConservationLedgerResponse {
  const evaluatedAt = new Date().toISOString();
  const allViolations: ConservationViolation[] = [];
  const perAsset: LedgerAssetVerification[] = [];

  let totalCu: Rational = Q_ZERO;
  let totalSteel: Rational = Q_ZERO;
  let totalAl: Rational = Q_ZERO;
  let totalConcrete: Rational = Q_ZERO;
  let totalMass: Rational = Q_ZERO;
  let totalPowerIn: Rational = Q_ZERO;
  let totalPowerOut: Rational = Q_ZERO;
  let totalPowerLoss: Rational = Q_ZERO;
  let totalWaterIntake: Rational = Q_ZERO;
  let totalWaterMakeup: Rational = Q_ZERO;
  let totalWaterDischarge: Rational = Q_ZERO;
  let zeroWaterCoolingAssets = 0;
  let totalCo2eIv: QInterval = qiPoint(Q_ZERO);

  for (const asset of req.assets) {
    const assetViolations: ConservationViolation[] = [];
    let stoichiometryProved = true;
    let assetMass: Rational = Q_ZERO;
    let assetCo2eIv: QInterval = qiPoint(Q_ZERO);

    // 1. Stoichiometric mass fraction conservation (sum(w_i) === 1) + regional rollups
    for (const matInput of asset.materials) {
      const massQ = qFromNumber(matInput.massTonnes);
      assetMass = qAdd(assetMass, massQ);
      totalMass = qAdd(totalMass, massQ);

      const cert = getCertifiedMaterial(matInput.materialId);
      const fractions: Rational[] = matInput.compositionOverride
        ? matInput.compositionOverride.map((c) => qFromNumber(c.massFraction))
        : cert
          ? cert.stoichiometry.map((s) => s.massFraction)
          : [[1n, 1n]]; // Pure IUPAC element has w = 1

      const closure = verifyStoichiometricClosure(fractions);
      if (!closure.conserved) {
        stoichiometryProved = false;
        assetViolations.push({
          assetId: asset.assetId,
          law: "STOICHIOMETRY_CLOSURE",
          theoremId: "lean4:physics:mass:stoichiometric_closure_conservation",
          residualRational: [closure.residual[0].toString(), closure.residual[1].toString()],
          residualApprox: Number(qToNumber(closure.residual).toPrecision(8)),
          detail: `Material '${matInput.materialId}' stoichiometric mass fractions sum to ${qToNumber(closure.sum).toFixed(6)} != 1.`,
        });
      }

      if (cert) {
        if (cert.ledgerBucket === "copper") totalCu = qAdd(totalCu, massQ);
        else if (cert.ledgerBucket === "steel") totalSteel = qAdd(totalSteel, massQ);
        else if (cert.ledgerBucket === "aluminium") totalAl = qAdd(totalAl, massQ);
        else if (cert.ledgerBucket === "concrete") totalConcrete = qAdd(totalConcrete, massQ);

        // Embodied CO2e in tonnes = massTonnes * (kg CO2e / kg material)
        const matCo2e = qiMul(qiPoint(massQ), cert.embodiedCo2eKgPerKg);
        assetCo2eIv = qiOutwardBound(qiAdd(assetCo2eIv, matCo2e), 10_000n);
      } else {
        const el = getElementBySymbol(matInput.materialId);
        if (el?.symbol === "Cu") totalCu = qAdd(totalCu, massQ);
        else if (el?.symbol === "Fe") totalSteel = qAdd(totalSteel, massQ);
        else if (el?.symbol === "Al") totalAl = qAdd(totalAl, massQ);
      }
    }
    totalCo2eIv = qiOutwardBound(qiAdd(totalCo2eIv, assetCo2eIv), 10_000n);

    // 2. Water mass balance: intake + makeup === evaporation + discharge
    const wIn = qFromNumber(asset.waterStreams.intakeKlYr);
    const wMake = qFromNumber(asset.waterStreams.makeupKlYr);
    const wEvap = qFromNumber(asset.waterStreams.evaporationKlYr);
    const wDis = qFromNumber(asset.waterStreams.dischargeKlYr);

    totalWaterIntake = qAdd(totalWaterIntake, wIn);
    totalWaterMakeup = qAdd(totalWaterMakeup, wMake);
    totalWaterDischarge = qAdd(totalWaterDischarge, wDis);

    const waterResidual = qSub(qAdd(wIn, wMake), qAdd(wEvap, wDis));
    const waterBalanceProved = qEq(waterResidual, Q_ZERO);
    if (!waterBalanceProved) {
      assetViolations.push({
        assetId: asset.assetId,
        law: "WATER_MASS_BALANCE",
        theoremId: "lean4:physics:mass:zero_water_cooling_closed_loop",
        residualRational: [waterResidual[0].toString(), waterResidual[1].toString()],
        residualApprox: Number(qToNumber(waterResidual).toPrecision(8)),
        detail: "Water mass balance violated: intake + makeup != evaporation + discharge.",
      });
    }
    const zeroWaterCoolingProved =
      waterBalanceProved &&
      qEq(wIn, Q_ZERO) &&
      qEq(wMake, Q_ZERO) &&
      qEq(wEvap, Q_ZERO) &&
      qEq(wDis, Q_ZERO);
    if (zeroWaterCoolingProved) {
      zeroWaterCoolingAssets += 1;
    }

    // 3. First Law Energy Conservation: P_in === P_out + P_loss & P_out <= P_in
    const pIn = qFromNumber(asset.energyStreams.powerInMw);
    const pOut = qFromNumber(asset.energyStreams.powerOutMw);
    const pLoss = qFromNumber(asset.energyStreams.powerLossMw);
    totalPowerIn = qAdd(totalPowerIn, pIn);
    totalPowerOut = qAdd(totalPowerOut, pOut);
    totalPowerLoss = qAdd(totalPowerLoss, pLoss);

    const energyResidual = qSub(pIn, qAdd(pOut, pLoss));
    const firstLawEnergyProved = qEq(energyResidual, Q_ZERO) && qLe(pOut, pIn);
    if (!firstLawEnergyProved) {
      assetViolations.push({
        assetId: asset.assetId,
        law: "FIRST_LAW_ENERGY",
        theoremId: "lean4:physics:electromag:ohm_kirchhoff_node_loop",
        residualRational: [energyResidual[0].toString(), energyResidual[1].toString()],
        residualApprox: Number(qToNumber(energyResidual).toPrecision(8)),
        detail: qGt(pOut, pIn)
          ? "First Law perpetual-motion violation: powerOutMw strictly exceeds powerInMw."
          : "First Law energy balance violated: powerInMw != powerOutMw + powerLossMw.",
      });
    }

    // 4. Second Law Carnot Bound (when thermal reservoir temperatures supplied)
    let carnotSecondLawProved = true;
    if (asset.energyStreams.hotTempK !== undefined && asset.energyStreams.coldTempK !== undefined) {
      const th = qFromNumber(asset.energyStreams.hotTempK);
      const tc = qFromNumber(asset.energyStreams.coldTempK);
      if (qLe(tc, Q_ZERO) || qLe(th, tc)) {
        carnotSecondLawProved = false;
        const tempResidual = qSub(tc, th);
        assetViolations.push({
          assetId: asset.assetId,
          law: "SECOND_LAW_CARNOT",
          theoremId: "lean4:physics:thermo:carnot_efficiency_upper_bound",
          residualRational: [tempResidual[0].toString(), tempResidual[1].toString()],
          residualApprox: Number(qToNumber(tempResidual).toPrecision(8)),
          detail: "Invalid Carnot reservoir temperatures: requires 0 < coldTempK < hotTempK.",
        });
      } else if (qGt(pIn, Q_ZERO)) {
        // Check pOut / pIn <= (th - tc) / th  <=>  pOut * th <= pIn * (th - tc)
        const lhs = qMul(pOut, th);
        const rhs = qMul(pIn, qSub(th, tc));
        if (qGt(lhs, rhs)) {
          carnotSecondLawProved = false;
          const excess = qSub(lhs, rhs);
          assetViolations.push({
            assetId: asset.assetId,
            law: "SECOND_LAW_CARNOT",
            theoremId: "lean4:physics:thermo:carnot_efficiency_upper_bound",
            residualRational: [excess[0].toString(), excess[1].toString()],
            residualApprox: Number(qToNumber(excess).toPrecision(8)),
            detail: "Second Law Carnot violation: thermal conversion efficiency exceeds 1 - T_c / T_h.",
          });
        }
      }
    }

    // 5. Circularity mass balance (when supplied)
    let circularityProved = true;
    if (asset.circularity) {
      const cIn = qAdd(
        qFromNumber(asset.circularity.virginInputTonnes),
        qFromNumber(asset.circularity.recycledInputTonnes),
      );
      const cOut = qAdd(
        qFromNumber(asset.circularity.recoveredOutputTonnes),
        qFromNumber(asset.circularity.landfillOutputTonnes),
      );
      const circResidual = qSub(cIn, cOut);
      if (!qEq(circResidual, Q_ZERO)) {
        circularityProved = false;
        assetViolations.push({
          assetId: asset.assetId,
          law: "CIRCULARITY_MASS_BALANCE",
          theoremId: "lean4:physics:mass:carbon_material_ledger_conservation",
          residualRational: [circResidual[0].toString(), circResidual[1].toString()],
          residualApprox: Number(qToNumber(circResidual).toPrecision(8)),
          detail: "Circularity mass balance violated: virgin + recycled != recovered + landfill.",
        });
      }
    }

    allViolations.push(...assetViolations);
    perAsset.push({
      assetId: asset.assetId,
      name: asset.name,
      region: asset.region,
      conservationStatus: assetViolations.length === 0 ? "PROVED" : "VIOLATED",
      stoichiometryProved,
      waterBalanceProved,
      zeroWaterCoolingProved,
      firstLawEnergyProved,
      carnotSecondLawProved,
      circularityProved,
      massTonnes: Number(qToNumber(assetMass).toFixed(4)),
      embodiedCo2eTonnesInterval: serializeQInterval(assetCo2eIv),
      violations: assetViolations,
    });
  }

  const co2eSerialized = serializeQInterval(totalCo2eIv);
  const co2eMid = Number(((co2eSerialized.loApprox + co2eSerialized.hiApprox) / 2).toFixed(2));

  return {
    evaluatedAt,
    mode,
    conservationStatus: allViolations.length === 0 ? "PROVED" : "VIOLATED",
    assetCount: req.assets.length,
    violations: allViolations,
    totals: {
      tonnesCu: Number(qToNumber(totalCu).toFixed(4)),
      tonnesSteel: Number(qToNumber(totalSteel).toFixed(4)),
      tonnesAl: Number(qToNumber(totalAl).toFixed(4)),
      tonnesConcrete: Number(qToNumber(totalConcrete).toFixed(4)),
      totalMassTonnes: Number(qToNumber(totalMass).toFixed(4)),
      totalPowerInMw: Number(qToNumber(totalPowerIn).toFixed(4)),
      totalPowerOutMw: Number(qToNumber(totalPowerOut).toFixed(4)),
      totalLossMw: Number(qToNumber(totalPowerLoss).toFixed(4)),
      waterIntakeKl: Number(qToNumber(totalWaterIntake).toFixed(4)),
      waterMakeupKl: Number(qToNumber(totalWaterMakeup).toFixed(4)),
      waterDischargeKl: Number(qToNumber(totalWaterDischarge).toFixed(4)),
      zeroWaterCoolingAssets,
      embodiedCo2eTonnes: co2eMid,
      embodiedCo2eTonnesInterval: co2eSerialized,
    },
    perAsset,
    theoremIds: [
      "lean4:physics:mass:multi_component_mass_conservation",
      "lean4:physics:mass:stoichiometric_closure_conservation",
      "lean4:physics:mass:zero_water_cooling_closed_loop",
      "lean4:physics:mass:carbon_material_ledger_conservation",
      "lean4:physics:electromag:ohm_kirchhoff_node_loop",
      "lean4:physics:thermo:carnot_efficiency_upper_bound",
    ],
    attribution: CONSERVATION_LEDGER_ATTRIBUTION,
  };
}

export function buildReferenceConservationLedger(): ConservationLedgerResponse {
  return evaluateConservationLedger({ assets: SYNTHETIC_REFERENCE_LEDGER_ASSETS }, "reference");
}
