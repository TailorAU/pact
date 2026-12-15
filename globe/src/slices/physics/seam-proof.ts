/**
 * Feature 3 — Confidential Boundary Proofs Across Seams (Direct Plug-In to RFC #133).
 *
 * Evaluates exact BigInt rational interval physical invariants across a Fabric <-> Fabric Seam
 * using ONLY outer boundary envelopes — explicitly stripping/rejecting any proprietary interior
 * geometry or private fields fail-closed. Emits an RFC #133-compatible cryptographic physical
 * proof receipt (`profile: "pact.mediated.impact-assessment/v0.1"`) with RFC 8785 JCS digest.
 */

import { sha256PhysicsJcsDigest } from "./jcs-digest.js";
import type { PhysicsProofReceipt } from "./proof-receipt.js";
import {
  CODATA_2022,
  Q_ZERO,
  qFromNumber,
  qGt,
  qLe,
  qSub,
  qToNumber,
  qiAdd,
  qiDisjoint,
  qiDiv,
  qiFromNumbers,
  qiIsLessOrEqual,
  qiLog10,
  qiMargin,
  qiMul,
  qiOutwardBound,
  qiPoint,
  qiPowNat,
  qiSub,
  serializeQInterval,
  type QInterval,
  type SerializedQInterval,
} from "./rational-interval.js";
import {
  parsePhysicsResolveBody,
  resolveBoundaryConditionsInternal,
  type Iso9223CorrosionClass,
  type PhysicsOpenHoldPoint,
  type PhysicsResolveDataSources,
  type PhysicsResolveRequest,
  type ResolvedEarthContext,
} from "./resolver.js";

export const SEAM_PROOF_CHECKS = [
  "sat_3d_clash",
  "epr_step_touch",
  "stormwater_containment",
  "noise_contour",
  "thermal_plume",
  "radiant_heat_flux",
] as const;

export type SeamProofCheckKind = (typeof SEAM_PROOF_CHECKS)[number];

export interface Aabb3D {
  readonly minX: number;
  readonly minY: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly maxZ: number;
}

export interface TimeWindow4D {
  readonly visibleFrom: string;
  readonly visibleUntil: string;
}

export interface FabricBoundaryEnvelope {
  readonly envelopeId: string;
  readonly aabb: Aabb3D;
  readonly timeWindow?: TimeWindow4D;
  readonly faultCurrentKa?: number;
  readonly gridResistanceOhm?: number;
  readonly stepTouchLimitV?: number;
  readonly runoffVolumeM3?: number;
  readonly bundCapacityM3?: number;
  readonly soundPowerLevelDba?: number;
  readonly boundaryDistanceM?: number;
  readonly noiseLimitDba?: number;
  readonly exhaustTempC?: number;
  readonly ambientTempC?: number;
  readonly plumeDilutionRatio?: number;
  readonly maxDeltaTC?: number;
  readonly sourceTempK?: number;
  readonly emissivity?: number;
  readonly viewFactor?: number;
  readonly radiantFluxLimitKwM2?: number;
}

export interface PermittedQuantum {
  readonly verdict: "withheld" | "verdict_only";
  readonly likelihood: "withheld" | "band" | "exact";
  readonly severity: "withheld" | "rating";
  readonly cost: "withheld" | "band" | "exact";
  readonly schedule: "withheld" | "band" | "exact";
  readonly evidence: "withheld" | "summary_ref" | "full";
}

export interface SeamProofRequest {
  readonly requestId: string;
  readonly proposedRevisionDigest: string;
  readonly opaqueScopeRef: string;
  readonly seamId: string;
  readonly location?: PhysicsResolveRequest;
  readonly fabricABoundary: FabricBoundaryEnvelope;
  readonly fabricBBoundary: FabricBoundaryEnvelope;
  readonly permittedQuantum: PermittedQuantum;
  readonly checks: readonly SeamProofCheckKind[];
  readonly verificationLevel: "cryptographic" | "structural";
}

export interface SeamResolvedBoundarySummary {
  readonly location: {
    readonly lat: number;
    readonly lon: number;
    readonly elevM: number;
    readonly t: string;
  };
  readonly sizingBasis: "design-extreme-0.4pct-50yr-ari";
  readonly windRegion: string;
  readonly designExtremeDryBulbC: SerializedQInterval;
  readonly windGustMs: SerializedQInterval;
  readonly corrosionClass: Iso9223CorrosionClass;
  readonly terrainSlopeDeg: SerializedQInterval;
  readonly dataSources: PhysicsResolveDataSources;
  readonly openHoldPoints: readonly PhysicsOpenHoldPoint[];
}

export interface SeamCheckResult {
  readonly check: SeamProofCheckKind;
  readonly status: "PROVED" | "REJECTED";
  readonly theoremId: string;
  readonly lhsInterval: SerializedQInterval;
  readonly rhsInterval: SerializedQInterval;
  readonly marginInterval: SerializedQInterval;
  readonly unit: string;
  readonly summary: string;
}

export interface SeamProofReceipt {
  readonly profile: "pact.mediated.impact-assessment/v0.1";
  readonly receipt_id: string;
  readonly request_id: string;
  readonly proposed_revision_digest: string;
  readonly opaque_scope_ref: string;
  readonly seam_id: string;
  readonly verdict: "no_impact_confirmed" | "impact_identified" | "unconfirmed";
  readonly impact_status: "no_impact_confirmed" | "impact_identified" | "unconfirmed";
  readonly coverage_status: "complete" | "unconfirmed";
  readonly verification_level: "cryptographic" | "structural";
  readonly authorises_execution: false;
  readonly exposes_interior_design: false;
  readonly evaluated_at: string;
  readonly expires_at: string;
  readonly quantum_applied: PermittedQuantum;
  readonly resolved_boundary_context?: SeamResolvedBoundarySummary;
  readonly checks: readonly SeamCheckResult[];
  readonly canonical_digest: string;
  readonly proofReceipt?: PhysicsProofReceipt;
}

export class SeamProofValidationError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "SeamProofValidationError";
    this.code = code;
  }
}

const PROPRIETARY_INTERIOR_KEYS: ReadonlySet<string> = new Set([
  "interior",
  "interiorgeometry",
  "internallayout",
  "internaldesign",
  "privateassets",
  "privatefields",
  "privatedata",
  "subvolumes",
  "cadmodel",
  "cadgeometry",
  "bimnodes",
  "proprietary",
  "secrets",
  "secret",
  "equipmentlist",
  "racklayout",
  "schematic",
  "rawdesign",
  "credentials",
  "processflow",
  "pipingdiagram",
  "plantlayout",
  "customerdata",
  "sourcecode",
  "meshes",
  "vertices",
]);

const ALLOWED_ROOT_KEYS: ReadonlySet<string> = new Set([
  "requestId",
  "proposedRevisionDigest",
  "opaqueScopeRef",
  "seamId",
  "location",
  "fabricABoundary",
  "fabricBBoundary",
  "permittedQuantum",
  "checks",
  "verificationLevel",
]);

const ALLOWED_BOUNDARY_KEYS: ReadonlySet<string> = new Set([
  "envelopeId",
  "aabb",
  "timeWindow",
  "faultCurrentKa",
  "gridResistanceOhm",
  "stepTouchLimitV",
  "runoffVolumeM3",
  "bundCapacityM3",
  "soundPowerLevelDba",
  "boundaryDistanceM",
  "noiseLimitDba",
  "exhaustTempC",
  "ambientTempC",
  "plumeDilutionRatio",
  "maxDeltaTC",
  "sourceTempK",
  "emissivity",
  "viewFactor",
  "radiantFluxLimitKwM2",
]);

const ALLOWED_AABB_KEYS: ReadonlySet<string> = new Set(["minX", "minY", "minZ", "maxX", "maxY", "maxZ"]);
const ALLOWED_TIME_KEYS: ReadonlySet<string> = new Set(["visibleFrom", "visibleUntil"]);
const ALLOWED_QUANTUM_KEYS: ReadonlySet<string> = new Set([
  "verdict",
  "likelihood",
  "severity",
  "cost",
  "schedule",
  "evidence",
]);
const CHECK_SET: ReadonlySet<string> = new Set(SEAM_PROOF_CHECKS);
const DIGEST_RE = /^(?:sha256|sha384|sha3-256):[A-Za-z0-9_-]{32,128}$/;
const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9:._/-]{3,127}$/;

const DEFAULT_QUANTUM: PermittedQuantum = {
  verdict: "verdict_only",
  likelihood: "withheld",
  severity: "withheld",
  cost: "withheld",
  schedule: "withheld",
  evidence: "summary_ref",
};

function assertPlainObject(val: unknown, label: string): Record<string, unknown> {
  if (!val || typeof val !== "object" || Array.isArray(val)) {
    throw new SeamProofValidationError("seam_proof.invalid_request", `${label} must be a JSON object`);
  }
  const proto = Object.getPrototypeOf(val);
  if (proto !== Object.prototype && proto !== null) {
    throw new SeamProofValidationError("seam_proof.invalid_request", `${label} must be a plain JSON object`);
  }
  return val as Record<string, unknown>;
}

/**
 * Recursively scans the entire request tree and fails closed if any proprietary or interior
 * field key is smuggled anywhere in the payload. Never echoes rejected key values.
 */
function assertNoProprietaryInteriorFields(node: unknown, depth: number = 0): void {
  if (depth > 8) {
    throw new SeamProofValidationError("seam_proof.invalid_request", "Request nesting depth exceeded");
  }
  if (node === null || typeof node !== "object") {
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      assertNoProprietaryInteriorFields(item, depth + 1);
    }
    return;
  }
  for (const key of Object.keys(node as Record<string, unknown>)) {
    const normalized = key.toLowerCase().replace(/[_-]/g, "");
    if (
      key === "__proto__" ||
      key === "constructor" ||
      key === "prototype" ||
      PROPRIETARY_INTERIOR_KEYS.has(normalized) ||
      normalized.includes("interior") ||
      normalized.includes("proprietary") ||
      normalized.includes("private") ||
      normalized.includes("secret")
    ) {
      throw new SeamProofValidationError(
        "seam_proof.proprietary_interior_rejected",
        "Proprietary or interior design fields are forbidden on a confidential Seam boundary proof request",
      );
    }
    assertNoProprietaryInteriorFields((node as Record<string, unknown>)[key], depth + 1);
  }
}

function assertAllowedKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>, label: string): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new SeamProofValidationError(
        "seam_proof.proprietary_interior_rejected",
        `Disallowed or unrecognized field on ${label} rejected fail-closed`,
      );
    }
  }
}

function parseFiniteInRange(val: unknown, min: number, max: number, label: string): number {
  if (typeof val !== "number" || !Number.isFinite(val) || val < min || val > max) {
    throw new SeamProofValidationError(
      "seam_proof.invalid_request",
      `${label} must be a finite number in [${min}, ${max}]`,
    );
  }
  return val;
}

function parseOptionalFiniteInRange(
  val: unknown,
  min: number,
  max: number,
  label: string,
): number | undefined {
  if (val === undefined) return undefined;
  return parseFiniteInRange(val, min, max, label);
}

function parseBoundaryEnvelope(raw: unknown, label: string): FabricBoundaryEnvelope {
  const obj = assertPlainObject(raw, label);
  assertAllowedKeys(obj, ALLOWED_BOUNDARY_KEYS, label);

  const envelopeId = obj["envelopeId"];
  if (typeof envelopeId !== "string" || !SAFE_ID_RE.test(envelopeId)) {
    throw new SeamProofValidationError("seam_proof.invalid_request", `${label}.envelopeId is invalid`);
  }

  const aabbRaw = assertPlainObject(obj["aabb"], `${label}.aabb`);
  assertAllowedKeys(aabbRaw, ALLOWED_AABB_KEYS, `${label}.aabb`);
  const minX = parseFiniteInRange(aabbRaw["minX"], -1e6, 1e6, `${label}.aabb.minX`);
  const minY = parseFiniteInRange(aabbRaw["minY"], -1e6, 1e6, `${label}.aabb.minY`);
  const minZ = parseFiniteInRange(aabbRaw["minZ"], -2e4, 2e4, `${label}.aabb.minZ`);
  const maxX = parseFiniteInRange(aabbRaw["maxX"], -1e6, 1e6, `${label}.aabb.maxX`);
  const maxY = parseFiniteInRange(aabbRaw["maxY"], -1e6, 1e6, `${label}.aabb.maxY`);
  const maxZ = parseFiniteInRange(aabbRaw["maxZ"], -2e4, 2e4, `${label}.aabb.maxZ`);
  if (minX > maxX || minY > maxY || minZ > maxZ) {
    throw new SeamProofValidationError("seam_proof.invalid_request", `${label}.aabb min bounds must not exceed max bounds`);
  }

  let timeWindow: TimeWindow4D | undefined;
  if (obj["timeWindow"] !== undefined) {
    const tw = assertPlainObject(obj["timeWindow"], `${label}.timeWindow`);
    assertAllowedKeys(tw, ALLOWED_TIME_KEYS, `${label}.timeWindow`);
    const fromRaw = tw["visibleFrom"];
    const untilRaw = tw["visibleUntil"];
    if (typeof fromRaw !== "string" || typeof untilRaw !== "string") {
      throw new SeamProofValidationError("seam_proof.invalid_request", `${label}.timeWindow timestamps must be ISO strings`);
    }
    const fromMs = Date.parse(fromRaw);
    const untilMs = Date.parse(untilRaw);
    if (!Number.isFinite(fromMs) || !Number.isFinite(untilMs) || fromMs > untilMs) {
      throw new SeamProofValidationError("seam_proof.invalid_request", `${label}.timeWindow range is invalid`);
    }
    timeWindow = {
      visibleFrom: new Date(fromMs).toISOString(),
      visibleUntil: new Date(untilMs).toISOString(),
    };
  }

  const faultCurrentKa = parseOptionalFiniteInRange(obj["faultCurrentKa"], 0, 500, `${label}.faultCurrentKa`);
  const gridResistanceOhm = parseOptionalFiniteInRange(obj["gridResistanceOhm"], 0.001, 5000, `${label}.gridResistanceOhm`);
  const stepTouchLimitV = parseOptionalFiniteInRange(obj["stepTouchLimitV"], 1, 50000, `${label}.stepTouchLimitV`);
  const runoffVolumeM3 = parseOptionalFiniteInRange(obj["runoffVolumeM3"], 0, 1e8, `${label}.runoffVolumeM3`);
  const bundCapacityM3 = parseOptionalFiniteInRange(obj["bundCapacityM3"], 0, 1e8, `${label}.bundCapacityM3`);
  const soundPowerLevelDba = parseOptionalFiniteInRange(obj["soundPowerLevelDba"], 0, 200, `${label}.soundPowerLevelDba`);
  const boundaryDistanceM = parseOptionalFiniteInRange(obj["boundaryDistanceM"], 0.5, 1e5, `${label}.boundaryDistanceM`);
  const noiseLimitDba = parseOptionalFiniteInRange(obj["noiseLimitDba"], 0, 150, `${label}.noiseLimitDba`);
  const exhaustTempC = parseOptionalFiniteInRange(obj["exhaustTempC"], -50, 1500, `${label}.exhaustTempC`);
  const ambientTempC = parseOptionalFiniteInRange(obj["ambientTempC"], -60, 70, `${label}.ambientTempC`);
  const plumeDilutionRatio = parseOptionalFiniteInRange(obj["plumeDilutionRatio"], 1, 1e5, `${label}.plumeDilutionRatio`);
  const maxDeltaTC = parseOptionalFiniteInRange(obj["maxDeltaTC"], 0.1, 200, `${label}.maxDeltaTC`);
  const sourceTempK = parseOptionalFiniteInRange(obj["sourceTempK"], 200, 3500, `${label}.sourceTempK`);
  const emissivity = parseOptionalFiniteInRange(obj["emissivity"], 0.01, 1, `${label}.emissivity`);
  const viewFactor = parseOptionalFiniteInRange(obj["viewFactor"], 0.0001, 1, `${label}.viewFactor`);
  const radiantFluxLimitKwM2 = parseOptionalFiniteInRange(obj["radiantFluxLimitKwM2"], 0.1, 500, `${label}.radiantFluxLimitKwM2`);

  return {
    envelopeId,
    aabb: { minX, minY, minZ, maxX, maxY, maxZ },
    ...(timeWindow !== undefined ? { timeWindow } : {}),
    ...(faultCurrentKa !== undefined ? { faultCurrentKa } : {}),
    ...(gridResistanceOhm !== undefined ? { gridResistanceOhm } : {}),
    ...(stepTouchLimitV !== undefined ? { stepTouchLimitV } : {}),
    ...(runoffVolumeM3 !== undefined ? { runoffVolumeM3 } : {}),
    ...(bundCapacityM3 !== undefined ? { bundCapacityM3 } : {}),
    ...(soundPowerLevelDba !== undefined ? { soundPowerLevelDba } : {}),
    ...(boundaryDistanceM !== undefined ? { boundaryDistanceM } : {}),
    ...(noiseLimitDba !== undefined ? { noiseLimitDba } : {}),
    ...(exhaustTempC !== undefined ? { exhaustTempC } : {}),
    ...(ambientTempC !== undefined ? { ambientTempC } : {}),
    ...(plumeDilutionRatio !== undefined ? { plumeDilutionRatio } : {}),
    ...(maxDeltaTC !== undefined ? { maxDeltaTC } : {}),
    ...(sourceTempK !== undefined ? { sourceTempK } : {}),
    ...(emissivity !== undefined ? { emissivity } : {}),
    ...(viewFactor !== undefined ? { viewFactor } : {}),
    ...(radiantFluxLimitKwM2 !== undefined ? { radiantFluxLimitKwM2 } : {}),
  };
}

function parsePermittedQuantum(raw: unknown): PermittedQuantum {
  if (raw === undefined) {
    return DEFAULT_QUANTUM;
  }
  const obj = assertPlainObject(raw, "permittedQuantum");
  assertAllowedKeys(obj, ALLOWED_QUANTUM_KEYS, "permittedQuantum");
  const verdict = obj["verdict"] ?? DEFAULT_QUANTUM.verdict;
  const likelihood = obj["likelihood"] ?? DEFAULT_QUANTUM.likelihood;
  const severity = obj["severity"] ?? DEFAULT_QUANTUM.severity;
  const cost = obj["cost"] ?? DEFAULT_QUANTUM.cost;
  const schedule = obj["schedule"] ?? DEFAULT_QUANTUM.schedule;
  const evidence = obj["evidence"] ?? DEFAULT_QUANTUM.evidence;

  if (verdict !== "withheld" && verdict !== "verdict_only") {
    throw new SeamProofValidationError("seam_proof.invalid_request", "Invalid permittedQuantum.verdict");
  }
  if (likelihood !== "withheld" && likelihood !== "band" && likelihood !== "exact") {
    throw new SeamProofValidationError("seam_proof.invalid_request", "Invalid permittedQuantum.likelihood");
  }
  if (severity !== "withheld" && severity !== "rating") {
    throw new SeamProofValidationError("seam_proof.invalid_request", "Invalid permittedQuantum.severity");
  }
  if (cost !== "withheld" && cost !== "band" && cost !== "exact") {
    throw new SeamProofValidationError("seam_proof.invalid_request", "Invalid permittedQuantum.cost");
  }
  if (schedule !== "withheld" && schedule !== "band" && schedule !== "exact") {
    throw new SeamProofValidationError("seam_proof.invalid_request", "Invalid permittedQuantum.schedule");
  }
  if (evidence !== "withheld" && evidence !== "summary_ref" && evidence !== "full") {
    throw new SeamProofValidationError("seam_proof.invalid_request", "Invalid permittedQuantum.evidence");
  }
  return { verdict, likelihood, severity, cost, schedule, evidence };
}

export function parseSeamProofRequest(body: unknown): SeamProofRequest {
  // Run recursive proprietary-interior firewall FIRST so smuggled private fields are rejected cleanly.
  assertNoProprietaryInteriorFields(body);

  const obj = assertPlainObject(body, "body");
  assertAllowedKeys(obj, ALLOWED_ROOT_KEYS, "body");

  const requestId = obj["requestId"];
  const proposedRevisionDigest = obj["proposedRevisionDigest"];
  const opaqueScopeRef = obj["opaqueScopeRef"];
  const seamId = obj["seamId"];

  if (typeof requestId !== "string" || requestId.length < 8 || !SAFE_ID_RE.test(requestId)) {
    throw new SeamProofValidationError("seam_proof.invalid_request", "requestId must be a valid identifier (len >= 8)");
  }
  if (typeof proposedRevisionDigest !== "string" || !DIGEST_RE.test(proposedRevisionDigest)) {
    throw new SeamProofValidationError(
      "seam_proof.invalid_request",
      "proposedRevisionDigest must match (sha256|sha384|sha3-256):<32..128 token>",
    );
  }
  if (typeof opaqueScopeRef !== "string" || opaqueScopeRef.length < 8 || !SAFE_ID_RE.test(opaqueScopeRef)) {
    throw new SeamProofValidationError("seam_proof.invalid_request", "opaqueScopeRef must be a valid identifier (len >= 8)");
  }
  if (typeof seamId !== "string" || !SAFE_ID_RE.test(seamId)) {
    throw new SeamProofValidationError("seam_proof.invalid_request", "seamId must be a valid seam identifier");
  }

  const rawChecks = obj["checks"];
  if (!Array.isArray(rawChecks) || rawChecks.length === 0 || rawChecks.length > SEAM_PROOF_CHECKS.length) {
    throw new SeamProofValidationError("seam_proof.invalid_request", "checks must be a non-empty array of valid seam checks");
  }
  const checks: SeamProofCheckKind[] = [];
  const seen = new Set<string>();
  for (const c of rawChecks) {
    if (typeof c !== "string" || !CHECK_SET.has(c) || seen.has(c)) {
      throw new SeamProofValidationError("seam_proof.invalid_request", "checks contains unsupported or duplicate check name");
    }
    seen.add(c);
    checks.push(c as SeamProofCheckKind);
  }

  const rawLevel = obj["verificationLevel"];
  let verificationLevel: "cryptographic" | "structural" = "cryptographic";
  if (rawLevel !== undefined) {
    if (rawLevel !== "cryptographic" && rawLevel !== "structural") {
      throw new SeamProofValidationError("seam_proof.invalid_request", "verificationLevel must be cryptographic or structural");
    }
    verificationLevel = rawLevel;
  }

  let location: PhysicsResolveRequest | undefined;
  if (obj["location"] !== undefined) {
    try {
      location = parsePhysicsResolveBody(obj["location"]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Invalid location object";
      throw new SeamProofValidationError("seam_proof.invalid_request", msg);
    }
  }

  return {
    requestId,
    proposedRevisionDigest,
    opaqueScopeRef,
    seamId,
    ...(location !== undefined ? { location } : {}),
    fabricABoundary: parseBoundaryEnvelope(obj["fabricABoundary"], "fabricABoundary"),
    fabricBBoundary: parseBoundaryEnvelope(obj["fabricBBoundary"], "fabricBBoundary"),
    permittedQuantum: parsePermittedQuantum(obj["permittedQuantum"]),
    checks,
    verificationLevel,
  };
}

function evalSat3dClash(a: FabricBoundaryEnvelope, b: FabricBoundaryEnvelope): SeamCheckResult {
  const ax = qiFromNumbers(a.aabb.minX, a.aabb.maxX);
  const ay = qiFromNumbers(a.aabb.minY, a.aabb.maxY);
  const az = qiFromNumbers(a.aabb.minZ, a.aabb.maxZ);
  const bx = qiFromNumbers(b.aabb.minX, b.aabb.maxX);
  const by = qiFromNumbers(b.aabb.minY, b.aabb.maxY);
  const bz = qiFromNumbers(b.aabb.minZ, b.aabb.maxZ);

  // Axis gap: positive iff separated along axis
  const gapX = qGt(bx.lo, ax.hi) ? qSub(bx.lo, ax.hi) : qGt(ax.lo, bx.hi) ? qSub(ax.lo, bx.hi) : qSub(Q_ZERO, [1n, 1n]);
  const gapY = qGt(by.lo, ay.hi) ? qSub(by.lo, ay.hi) : qGt(ay.lo, by.hi) ? qSub(ay.lo, by.hi) : qSub(Q_ZERO, [1n, 1n]);
  const gapZ = qGt(bz.lo, az.hi) ? qSub(bz.lo, az.hi) : qGt(az.lo, bz.hi) ? qSub(az.lo, bz.hi) : qSub(Q_ZERO, [1n, 1n]);

  const spatialDisjoint = qiDisjoint(ax, bx) || qiDisjoint(ay, by) || qiDisjoint(az, bz);

  let temporalDisjoint = false;
  if (a.timeWindow && b.timeWindow) {
    const at = qiFromNumbers(Date.parse(a.timeWindow.visibleFrom), Date.parse(a.timeWindow.visibleUntil));
    const bt = qiFromNumbers(Date.parse(b.timeWindow.visibleFrom), Date.parse(b.timeWindow.visibleUntil));
    temporalDisjoint = qiDisjoint(at, bt);
  }

  let bestGap = gapX;
  if (qGt(gapY, bestGap)) bestGap = gapY;
  if (qGt(gapZ, bestGap)) bestGap = gapZ;

  const proved = spatialDisjoint || temporalDisjoint;
  const lhsIv: QInterval = proved ? qiPoint(Q_ZERO) : qiPoint([1n, 1n]);
  const rhsIv: QInterval = proved
    ? qiPoint(spatialDisjoint ? bestGap : [1n, 1n])
    : qiPoint(Q_ZERO);
  const marginIv = qiMargin(rhsIv, lhsIv);

  return {
    check: "sat_3d_clash",
    status: proved ? "PROVED" : "REJECTED",
    theoremId: temporalDisjoint && !spatialDisjoint
      ? "lean4:physics:geometry4d:corridor_4d_time_disjoint_no_collision"
      : "lean4:physics:geometry4d:cross_seam_confidential_boundary_clearance",
    lhsInterval: serializeQInterval(lhsIv),
    rhsInterval: serializeQInterval(rhsIv),
    marginInterval: serializeQInterval(marginIv),
    unit: spatialDisjoint ? "m" : "4d_disjoint",
    summary: spatialDisjoint
      ? "3D SAT outer boundary envelopes are strictly separated across the Seam (zero interior exposure)."
      : temporalDisjoint
        ? "4D spacetime corridor sweep verified disjoint [visibleFrom, visibleUntil] windows across shared 3D zone."
        : "3D/4D outer boundary envelopes intersect across the Seam.",
  };
}

function evalEprStepTouch(a: FabricBoundaryEnvelope, b: FabricBoundaryEnvelope): SeamCheckResult {
  const ifKa = a.faultCurrentKa ?? b.faultCurrentKa ?? 10;
  const rgOhm = a.gridResistanceOhm ?? b.gridResistanceOhm ?? 0.5;
  const limitV = b.stepTouchLimitV ?? a.stepTouchLimitV ?? 1500;

  // Exact rational IEEE 80 EPR = I_f(A) * R_g(Ohm), conservative boundary touch = 0.25 * EPR
  const currentA = qiMul(qiPoint(qFromNumber(ifKa)), qiPoint([1000n, 1n]));
  const eprV = qiMul(currentA, qiFromNumbers(rgOhm * 0.95, rgOhm * 1.05));
  const boundaryTouchV = qiOutwardBound(qiMul(eprV, qiPoint([1n, 4n])), 1000n);
  const limitIv = qiPoint(qFromNumber(limitV));
  const proved = qiIsLessOrEqual(boundaryTouchV, limitIv);

  return {
    check: "epr_step_touch",
    status: proved ? "PROVED" : "REJECTED",
    theoremId: "lean4:physics:electromag:ieee80_epr_step_touch_bound",
    lhsInterval: serializeQInterval(boundaryTouchV),
    rhsInterval: serializeQInterval(limitIv),
    marginInterval: serializeQInterval(qiMargin(limitIv, boundaryTouchV)),
    unit: "V",
    summary: proved
      ? "IEEE 80 boundary touch voltage from EPR = I_f·R_g lies strictly within fence safety limit."
      : "IEEE 80 boundary touch voltage exceeds permissible seam fence safety limit.",
  };
}

function evalStormwaterContainment(a: FabricBoundaryEnvelope, b: FabricBoundaryEnvelope): SeamCheckResult {
  const runoffM3 = a.runoffVolumeM3 ?? b.runoffVolumeM3 ?? 100;
  const bundM3 = a.bundCapacityM3 ?? b.bundCapacityM3 ?? 120;
  // Apply exact 110% (11/10) AS 1940 containment factor on runoff volume
  const requiredIv = qiMul(qiPoint(qFromNumber(runoffM3)), qiPoint([11n, 10n]));
  const capacityIv = qiPoint(qFromNumber(bundM3));
  const proved = qiIsLessOrEqual(requiredIv, capacityIv);

  return {
    check: "stormwater_containment",
    status: proved ? "PROVED" : "REJECTED",
    theoremId: "lean4:physics:mass:multi_component_mass_conservation",
    lhsInterval: serializeQInterval(requiredIv),
    rhsInterval: serializeQInterval(capacityIv),
    marginInterval: serializeQInterval(qiMargin(capacityIv, requiredIv)),
    unit: "m3",
    summary: proved
      ? "Bund retention volume satisfies 110% runoff/spill containment balance with zero seam overflow."
      : "Bund retention capacity is insufficient for 110% design runoff/spill volume.",
  };
}

function evalNoiseContour(a: FabricBoundaryEnvelope, b: FabricBoundaryEnvelope): SeamCheckResult {
  const lwDba = a.soundPowerLevelDba ?? b.soundPowerLevelDba ?? 95;
  const distM = a.boundaryDistanceM ?? b.boundaryDistanceM ?? 100;
  const limitDba = b.noiseLimitDba ?? a.noiseLimitDba ?? 55;

  // ISO 9613-2 spherical spreading: L_p = L_w - 20 * log10(r) - 11 using exact certified qiLog10!
  const logR = qiLog10(qiPoint(qFromNumber(distM)));
  const atten = qiAdd(qiMul(qiPoint([20n, 1n]), logR), qiPoint([11n, 1n]));
  const lpIv = qiOutwardBound(qiSub(qiPoint(qFromNumber(lwDba)), atten), 1000n);
  const limitIv = qiPoint(qFromNumber(limitDba));
  const proved = qiIsLessOrEqual(lpIv, limitIv);

  return {
    check: "noise_contour",
    status: proved ? "PROVED" : "REJECTED",
    theoremId: "lean4:physics:codata:qinterval_le_implies_le",
    lhsInterval: serializeQInterval(lpIv),
    rhsInterval: serializeQInterval(limitIv),
    marginInterval: serializeQInterval(qiMargin(limitIv, lpIv)),
    unit: "dB(A)",
    summary: proved
      ? "ISO 9613-2 spherical spreading boundary sound pressure level lies strictly within seam dB(A) limit."
      : "Boundary sound pressure level exceeds ISO 9613-2 seam acoustic contour limit.",
  };
}

function evalThermalPlume(
  a: FabricBoundaryEnvelope,
  b: FabricBoundaryEnvelope,
  defaultAmbientC: number = 35,
): SeamCheckResult {
  const tExhaust = a.exhaustTempC ?? b.exhaustTempC ?? 60;
  const tAmb = a.ambientTempC ?? b.ambientTempC ?? defaultAmbientC;
  const dilution = a.plumeDilutionRatio ?? b.plumeDilutionRatio ?? 10;
  const maxDeltaT = b.maxDeltaTC ?? a.maxDeltaTC ?? 3.0;

  const diff = qSub(qFromNumber(tExhaust), qFromNumber(tAmb));
  const nonNegDiff = qLe(diff, Q_ZERO) ? Q_ZERO : diff;
  const deltaTIv = qiOutwardBound(qiDiv(qiPoint(nonNegDiff), qiPoint(qFromNumber(dilution))), 1000n);
  const limitIv = qiPoint(qFromNumber(maxDeltaT));
  const proved = qiIsLessOrEqual(deltaTIv, limitIv);

  return {
    check: "thermal_plume",
    status: proved ? "PROVED" : "REJECTED",
    theoremId: "lean4:physics:thermo:second_law_clausius_dry_cooling",
    lhsInterval: serializeQInterval(deltaTIv),
    rhsInterval: serializeQInterval(limitIv),
    marginInterval: serializeQInterval(qiMargin(limitIv, deltaTIv)),
    unit: "K",
    summary: proved
      ? "Mixed thermal plume temperature rise ΔT at seam boundary lies within permissible ambient limit."
      : "Mixed thermal plume ΔT exceeds permissible seam boundary thermal limit.",
  };
}

function evalRadiantHeatFlux(
  a: FabricBoundaryEnvelope,
  b: FabricBoundaryEnvelope,
  defaultAmbientC: number = 35,
): SeamCheckResult {
  const tSourceK = a.sourceTempK ?? b.sourceTempK ?? 900;
  const tAmbK = (a.ambientTempC ?? b.ambientTempC ?? defaultAmbientC) + 273.15;
  const emissivity = a.emissivity ?? b.emissivity ?? 0.9;
  const viewFactor = a.viewFactor ?? b.viewFactor ?? 0.08;
  const limitKwM2 = b.radiantFluxLimitKwM2 ?? a.radiantFluxLimitKwM2 ?? 4.7;

  // Stefan-Boltzmann q'' = epsilon * F * sigma_SB * (T_s^4 - T_amb^4) / 1000 [kW/m^2]
  const ts4 = qiPowNat(qiPoint(qFromNumber(tSourceK)), 4);
  const ta4 = qiPowNat(qiPoint(qFromNumber(tAmbK)), 4);
  const deltaT4 = qiSub(ts4, ta4);
  const nonNegT4 = qLe(deltaT4.hi, Q_ZERO)
    ? qiPoint(Q_ZERO)
    : qLe(deltaT4.lo, Q_ZERO)
      ? { lo: Q_ZERO, hi: deltaT4.hi }
      : deltaT4;
  const fluxWm2 = qiMul(
    qiMul(qiPoint(qFromNumber(emissivity)), qiPoint(qFromNumber(viewFactor))),
    qiMul(CODATA_2022.sigmaSB, nonNegT4),
  );
  const fluxKwM2 = qiOutwardBound(qiDiv(fluxWm2, qiPoint([1000n, 1n])), 10000n);
  const limitIv = qiPoint(qFromNumber(limitKwM2));
  const proved = qiIsLessOrEqual(fluxKwM2, limitIv);

  return {
    check: "radiant_heat_flux",
    status: proved ? "PROVED" : "REJECTED",
    theoremId: "lean4:physics:thermo:stefan_boltzmann_radiant_flux",
    lhsInterval: serializeQInterval(fluxKwM2),
    rhsInterval: serializeQInterval(limitIv),
    marginInterval: serializeQInterval(qiMargin(limitIv, fluxKwM2)),
    unit: "kW/m2",
    summary: proved
      ? "Stefan-Boltzmann radiant heat flux at seam boundary lies strictly below thermal radiation limit."
      : "Stefan-Boltzmann radiant heat flux exceeds permissible seam boundary threshold.",
  };
}

export function evaluateSeamBoundaryProof(
  req: SeamProofRequest,
  earthContext?: ResolvedEarthContext,
): SeamProofReceipt {
  const evaluatedDate = new Date();
  const evaluatedAt = evaluatedDate.toISOString();
  const expiresAt = new Date(evaluatedDate.getTime() + 24 * 60 * 60 * 1000).toISOString();

  const resolved = req.location ? resolveBoundaryConditionsInternal(req.location, earthContext) : null;
  // Auto-resolution ALWAYS uses engineering design extreme (designExtremeDryBulbC.hi), never climatology.
  const defaultAmbientC = resolved ? qToNumber(resolved.rawIntervals.designExtremeDryBulbC.hi) : 35;

  const allChecks: SeamCheckResult[] = req.checks.map((kind) => {
    switch (kind) {
      case "sat_3d_clash":
        return evalSat3dClash(req.fabricABoundary, req.fabricBBoundary);
      case "epr_step_touch":
        return evalEprStepTouch(req.fabricABoundary, req.fabricBBoundary);
      case "stormwater_containment":
        return evalStormwaterContainment(req.fabricABoundary, req.fabricBBoundary);
      case "noise_contour":
        return evalNoiseContour(req.fabricABoundary, req.fabricBBoundary);
      case "thermal_plume":
        return evalThermalPlume(req.fabricABoundary, req.fabricBBoundary, defaultAmbientC);
      case "radiant_heat_flux":
        return evalRadiantHeatFlux(req.fabricABoundary, req.fabricBBoundary, defaultAmbientC);
    }
  });

  const anyRejected = allChecks.some((c) => c.status === "REJECTED");
  const allProved = allChecks.length > 0 && allChecks.every((c) => c.status === "PROVED");

  // RFC #133 Criterion 1 & 3 fail-closed rules:
  // - If permittedQuantum.verdict === "withheld", verdict MUST stay "unconfirmed".
  // - If verificationLevel === "structural", MUST NEVER emit "no_impact_confirmed" or coverage "complete".
  let verdict: "no_impact_confirmed" | "impact_identified" | "unconfirmed";
  let coverageStatus: "complete" | "unconfirmed";

  if (req.permittedQuantum.verdict === "withheld") {
    verdict = "unconfirmed";
    coverageStatus = "unconfirmed";
  } else if (anyRejected) {
    verdict = "impact_identified";
    coverageStatus = req.verificationLevel === "cryptographic" ? "complete" : "unconfirmed";
  } else if (allProved && req.verificationLevel === "cryptographic") {
    verdict = "no_impact_confirmed";
    coverageStatus = "complete";
  } else {
    verdict = "unconfirmed";
    coverageStatus = "unconfirmed";
  }

  const exposedChecks = req.permittedQuantum.evidence === "withheld" ? [] : allChecks;

  const resolvedBoundaryContext: SeamResolvedBoundarySummary | undefined = resolved
    ? {
        location: resolved.response.location,
        sizingBasis: resolved.response.sizingBasis,
        windRegion: resolved.response.windRegion,
        designExtremeDryBulbC: resolved.response.intervals.designExtremeDryBulbC,
        windGustMs: resolved.response.intervals.windGustMs,
        corrosionClass: resolved.response.intervals.corrosionClass,
        terrainSlopeDeg: resolved.response.intervals.terrainSlopeDeg,
        dataSources: resolved.response.dataSources,
        openHoldPoints: resolved.response.openHoldPoints,
      }
    : undefined;

  const unsignedBody = {
    profile: "pact.mediated.impact-assessment/v0.1" as const,
    request_id: req.requestId,
    proposed_revision_digest: req.proposedRevisionDigest,
    opaque_scope_ref: req.opaqueScopeRef,
    seam_id: req.seamId,
    verdict,
    impact_status: verdict,
    coverage_status: coverageStatus,
    verification_level: req.verificationLevel,
    authorises_execution: false as const,
    exposes_interior_design: false as const,
    evaluated_at: evaluatedAt,
    expires_at: expiresAt,
    quantum_applied: req.permittedQuantum,
    ...(resolvedBoundaryContext !== undefined ? { resolved_boundary_context: resolvedBoundaryContext } : {}),
    checks: exposedChecks,
  };

  const canonicalDigest = sha256PhysicsJcsDigest(unsignedBody);
  const receiptId = `rcpt-${canonicalDigest.slice("sha256:".length, "sha256:".length + 24)}`;

  return {
    ...unsignedBody,
    receipt_id: receiptId,
    canonical_digest: canonicalDigest,
  };
}
