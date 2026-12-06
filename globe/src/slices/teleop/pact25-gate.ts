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

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
const BASE64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

function rotr32(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

function sha256Bytes(data: Uint8Array): Uint8Array {
  const bitLenHi = Math.floor((data.length * 8) / 0x100000000);
  const bitLenLo = (data.length * 8) >>> 0;
  const paddedLen = Math.ceil((data.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(data);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, bitLenHi, false);
  view.setUint32(paddedLen - 4, bitLenLo, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr32(w[i - 15]!, 7) ^ rotr32(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr32(w[i - 2]!, 17) ^ rotr32(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const s1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const s0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  outView.setUint32(20, h5, false);
  outView.setUint32(24, h6, false);
  outView.setUint32(28, h7, false);
  return out;
}

function encodeBase64UrlNoPad(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]!;
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;
    const b1 = has1 ? bytes[i + 1]! : 0;
    const b2 = has2 ? bytes[i + 2]! : 0;
    out += BASE64URL_ALPHABET[(b0 >>> 2) & 0x3f]!;
    out += BASE64URL_ALPHABET[((b0 & 0x03) << 4) | ((b1 >>> 4) & 0x0f)]!;
    if (has1) {
      out += BASE64URL_ALPHABET[((b1 & 0x0f) << 2) | ((b2 >>> 6) & 0x03)]!;
    }
    if (has2) {
      out += BASE64URL_ALPHABET[b2 & 0x3f]!;
    }
  }
  return out;
}

function constantTimeEqualAscii(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function jcsNumber(n: number): string {
  if (!Number.isFinite(n)) {
    throw new TypeError("RFC 8785 JCS forbids non-finite numbers");
  }
  return Object.is(n, -0) ? "0" : JSON.stringify(n);
}

/**
 * Computes the browser- and Node-compatible PACT v2.3 §25.7 RFC 8785 JCS SHA-256 base64url
 * `payload_hash` (43 chars, unpadded) binding hardware actuation authorization to exact
 * `mandate_id`, `robot_id`, `max_vx_mps`, and `geofence_radius_m` limits.
 */
export function computeHardwareMandatePayloadHash(input: {
  readonly mandateId: string;
  readonly robotId: string;
  readonly maxVxMps: number;
  readonly geofenceRadiusM: number;
}): string {
  // Keys strictly sorted in UTF-16 code unit order per RFC 8785 §3.2.3.
  const canonical =
    `{"geofence_radius_m":${jcsNumber(input.geofenceRadiusM)},` +
    `"mandate_id":${JSON.stringify(input.mandateId)},` +
    `"max_vx_mps":${jcsNumber(input.maxVxMps)},` +
    `"robot_id":${JSON.stringify(input.robotId)}}`;
  const utf8 = new TextEncoder().encode(canonical);
  return encodeBase64UrlNoPad(sha256Bytes(utf8));
}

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
  expectedPayloadHash: string,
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

  // PACT v2.3 §25.7 guarded-apply checks: external-irreversible, exact RFC 8785 JCS SHA-256 base64url payload_hash, exact robot scope.
  if (effectClass !== "external-irreversible") {
    return false;
  }
  if (
    typeof payloadHash !== "string" ||
    payloadHash.length < 43 ||
    !BASE64URL_RE.test(payloadHash) ||
    !constantTimeEqualAscii(payloadHash, expectedPayloadHash)
  ) {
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

  const expectedPayloadHash = computeHardwareMandatePayloadHash({
    mandateId,
    robotId: connectedRobotId,
    maxVxMps,
    geofenceRadiusM,
  });

  if (!isValidHardwareAuthorizationProof(authorizationProof, connectedRobotId, expectedPayloadHash, nowMs)) {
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
