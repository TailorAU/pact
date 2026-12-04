import type {
  HardwareMandateEnvelope,
  TeleopTargetMode,
  TeleopWireCommand,
} from "../../ports/embodiment-profile.js";
import type { PactAuthorizationProof } from "../../ports/pact-client.js";

export const PACT25_CLOCK_SKEW_MS = 5 * 60 * 1000;
const MAX_SAFE_DATE_MS = 8_640_000_000_000_000;
const DID_RE = /^did:[a-z0-9]+:[^\s\u0000-\u001f\u007f]+$/;
const CUSTOM_TYPE_OR_ALG_RE = /^[a-z0-9]+(?:\.[a-z0-9-]+)+$/;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const RFC3339_DATETIME_RE =
  /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])[Tt]([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.(\d{1,9}))?(?:[Zz]|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
const FIDO2_ALGS = new Set(["webauthn-es256", "webauthn-es384", "webauthn-eddsa"]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function ownProp(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function isNonEmptyTrimmed(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value === value.trim();
}

function parseStrictRfc3339Ms(raw: unknown): number | null {
  if (typeof raw !== "string") {
    return null;
  }
  const match = RFC3339_DATETIME_RE.exec(raw);
  if (!match) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(0);
  check.setUTCFullYear(year, month - 1, day);
  check.setUTCHours(0, 0, 0, 0);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    return null;
  }
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

function cloneProof(proof: PactAuthorizationProof): PactAuthorizationProof {
  const rec = proof as unknown as Record<string, unknown>;
  const cloned: Record<string, unknown> = { ...rec };
  if (Object.hasOwn(rec, "match") && isPlainObject(rec["match"])) {
    cloned["match"] = { ...(rec["match"] as Record<string, unknown>) };
  }
  return cloned as unknown as PactAuthorizationProof;
}

function isValidHardwareAuthorizationProof(
  proof: unknown,
  connectedRobotId: string,
  nowMs: number,
): proof is PactAuthorizationProof {
  if (!isPlainObject(proof)) {
    return false;
  }
  const type = ownProp(proof, "type");
  const principalId = ownProp(proof, "principal_id");
  const credentialId = ownProp(proof, "credential_id");
  const challengeNonce = ownProp(proof, "challenge_nonce");
  const hasVerifierId = Object.hasOwn(proof, "verifier_id");
  const verifierId = ownProp(proof, "verifier_id");
  const hasVerifierSigned = Object.hasOwn(proof, "verifier_signed_nonce");
  const verifierSignedNonce = ownProp(proof, "verifier_signed_nonce");
  const assertedAt = ownProp(proof, "asserted_at");
  const signature = ownProp(proof, "signature");
  const alg = ownProp(proof, "alg");
  const algVersion = ownProp(proof, "alg_version");
  const payloadHash = ownProp(proof, "payload_hash");
  const scope = ownProp(proof, "scope");
  const effectClass = ownProp(proof, "effect_class");
  const hasChain = Object.hasOwn(proof, "attestation_chain");
  const chain = ownProp(proof, "attestation_chain");

  if (
    typeof type !== "string" ||
    (type !== "fido2-assertion" && type !== "voice-biometric" && !CUSTOM_TYPE_OR_ALG_RE.test(type))
  ) {
    return false;
  }
  if (typeof principalId !== "string" || !DID_RE.test(principalId)) {
    return false;
  }
  if (
    !isNonEmptyTrimmed(credentialId) ||
    credentialId.length > 256 ||
    !isNonEmptyTrimmed(challengeNonce) ||
    !isNonEmptyTrimmed(signature) ||
    !isNonEmptyTrimmed(algVersion)
  ) {
    return false;
  }

  // Validate optional verifier fields strictly whenever the key is present.
  if (hasVerifierId && (typeof verifierId !== "string" || !DID_RE.test(verifierId))) {
    return false;
  }
  if (hasVerifierSigned && typeof verifierSignedNonce !== "boolean") {
    return false;
  }
  const hasVerifierBinding = verifierSignedNonce === true || hasVerifierId;
  if (!hasVerifierBinding) {
    return false;
  }

  if (type === "fido2-assertion") {
    if (typeof alg !== "string" || !FIDO2_ALGS.has(alg)) {
      return false;
    }
  } else if (type === "voice-biometric") {
    if (alg !== "resemblyzer-v1") {
      return false;
    }
    const utteranceHash = ownProp(proof, "utterance_hash");
    const match = ownProp(proof, "match");
    if (!isNonEmptyTrimmed(utteranceHash) || !isPlainObject(match)) {
      return false;
    }
    const matchAlg = ownProp(match, "alg");
    const matchAlgVersion = ownProp(match, "alg_version");
    const score = ownProp(match, "score");
    const threshold = ownProp(match, "threshold");
    if (
      !isNonEmptyTrimmed(matchAlg) ||
      !isNonEmptyTrimmed(matchAlgVersion) ||
      typeof score !== "number" ||
      typeof threshold !== "number" ||
      !Number.isFinite(score) ||
      !Number.isFinite(threshold) ||
      score < 0 ||
      score > 1 ||
      threshold < 0 ||
      threshold > 1 ||
      score < threshold
    ) {
      return false;
    }
  } else if (typeof alg !== "string" || !CUSTOM_TYPE_OR_ALG_RE.test(alg)) {
    return false;
  }

  if (hasChain) {
    if (!Array.isArray(chain) || chain.length > 0) {
      return false;
    }
  }

  const assertedAtMs = parseStrictRfc3339Ms(assertedAt);
  if (assertedAtMs === null || Math.abs(nowMs - assertedAtMs) > PACT25_CLOCK_SKEW_MS) {
    return false;
  }

  // PACT v2.3 §25.7 guarded-apply checks: external-irreversible, >=43 base64url payload_hash, exact robot scope.
  if (effectClass !== "external-irreversible") {
    return false;
  }
  if (typeof payloadHash !== "string" || payloadHash.length < 43 || !BASE64URL_RE.test(payloadHash)) {
    return false;
  }
  if (scope !== `pact.apply.teleop:${connectedRobotId}`) {
    return false;
  }

  return true;
}

/**
 * Fail-closed PACT v2.3 §25.7 hardware actuation gate (REQ-PG-TELEOP-002, DEF-PG-03):
 * - Hardware actuation requires structural mandate bound to connectedRobotId, non-expired TTL,
 *   humanAttested === true, AND a valid fresh §17.6 external-irreversible authorization_proof.
 * - Rejects boolean-only or §19-mandate-only unlock attempts and omits mandate credentials
 *   completely from wireFrame when invalid.
 */
export function evaluateHardwareAuthGate(
  mode: TeleopTargetMode,
  connectedRobotId: string,
  mandate: HardwareMandateEnvelope,
  nowMs: number,
): { readonly allowed: boolean; readonly wireFrame: Partial<TeleopWireCommand> } {
  if (mode === "sandbox" || mode === "sim") {
    return { allowed: true, wireFrame: {} };
  }
  if (mode !== "hardware") {
    return { allowed: false, wireFrame: {} };
  }
  if (!Number.isFinite(nowMs) || Math.abs(nowMs) > MAX_SAFE_DATE_MS) {
    return { allowed: false, wireFrame: {} };
  }
  if (!isNonEmptyTrimmed(connectedRobotId) || !isPlainObject(mandate)) {
    return { allowed: false, wireFrame: {} };
  }
  const m = mandate as unknown as Record<string, unknown>;
  const mandateId = ownProp(m, "mandateId");
  const robotId = ownProp(m, "robotId");
  const humanAttested = ownProp(m, "humanAttested");
  const expiresAtMs = ownProp(m, "expiresAtMs");
  const maxVxMps = ownProp(m, "maxVxMps");
  const geofenceRadiusM = ownProp(m, "geofenceRadiusM");
  const authorizationProof = ownProp(m, "authorizationProof");

  if (
    !isNonEmptyTrimmed(mandateId) ||
    robotId !== connectedRobotId ||
    humanAttested !== true ||
    typeof expiresAtMs !== "number" ||
    !Number.isFinite(expiresAtMs) ||
    expiresAtMs <= nowMs ||
    typeof maxVxMps !== "number" ||
    !Number.isFinite(maxVxMps) ||
    maxVxMps <= 0 ||
    typeof geofenceRadiusM !== "number" ||
    !Number.isFinite(geofenceRadiusM) ||
    geofenceRadiusM <= 0
  ) {
    return { allowed: false, wireFrame: {} };
  }

  if (!isValidHardwareAuthorizationProof(authorizationProof, connectedRobotId, nowMs)) {
    return { allowed: false, wireFrame: {} };
  }

  return {
    allowed: true,
    wireFrame: {
      mandate_id: mandateId,
      mandate_attested: true,
      authorization_proof: cloneProof(authorizationProof),
    },
  };
}

/**
 * Editing speed or geofence sliders IMMEDIATELY revokes human attestation and clears any prior
 * PACT v2.3 §17.6 authorization_proof so new limits must be freshly re-attested (REQ-PG-TELEOP-002).
 */
export function onMandateLimitEdited(
  mandate: HardwareMandateEnvelope,
  newLimits: { readonly maxVxMps?: number; readonly geofenceRadiusM?: number },
): HardwareMandateEnvelope {
  const nextMaxVx =
    newLimits.maxVxMps !== undefined && Number.isFinite(newLimits.maxVxMps) && newLimits.maxVxMps > 0
      ? newLimits.maxVxMps
      : mandate.maxVxMps;
  const nextGeofence =
    newLimits.geofenceRadiusM !== undefined &&
    Number.isFinite(newLimits.geofenceRadiusM) &&
    newLimits.geofenceRadiusM > 0
      ? newLimits.geofenceRadiusM
      : mandate.geofenceRadiusM;

  return {
    mandateId: mandate.mandateId,
    robotId: mandate.robotId,
    expiresAtMs: mandate.expiresAtMs,
    humanAttested: false,
    maxVxMps: nextMaxVx,
    geofenceRadiusM: nextGeofence,
  };
}

/**
 * Locks target-mode switcher buttons while connecting or connected (REQ-PG-TELEOP-002, DEF-PG-03).
 */
export function areTargetModeButtonsDisabled(
  bridgeStatus: "disconnected" | "connecting" | "connected",
): boolean {
  return bridgeStatus !== "disconnected";
}
