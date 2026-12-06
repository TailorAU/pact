import crypto from "node:crypto";
import type { PactErrorEnvelope, SeamVerifyOutcome } from "../../ports/pact-client.js";
import { sha256JcsBase64Url } from "./jcs.js";
import { containsPrivateTenantData, getCompiledPactSchema } from "./v23-conformance.js";

const SEAM_ID_RE = /^seam_[A-Za-z0-9._-]{4,128}$/;
const LOOM_REF_RE = /^loom:[a-z0-9][a-z0-9._:-]{1,126}$/;
const FABRIC_REF_RE = /^fabric:[a-z0-9][a-z0-9._:-]{1,126}$/;
const SCOPE_ITEM_RE = /^[a-z][a-z0-9._:/-]{1,127}$/;
const VALID_SEAM_STATUSES = new Set(["proposed", "active", "suspended", "revoked"]);
const FIDO2_ALLOWED_ALGS = new Set(["webauthn-es256", "webauthn-es384", "webauthn-eddsa"]);
const MAX_SAFE_DATE_MS = 8_640_000_000_000_000;
const ALLOWED_TOP_KEYS = new Set([
  "seam_id",
  "local_loom_ref",
  "local_fabric_ref",
  "remote_loom_ref",
  "remote_fabric_ref",
  "scope",
  "status",
  "local_proof",
  "remote_proof",
  "local_mandate",
  "remote_mandate",
]);
export const PACT_AUTH_CLOCK_SKEW_MS = 5 * 60 * 1000;

function makeError(
  statusCode: 400 | 403,
  code: string,
  description: string,
  metadata?: Record<string, unknown>,
): SeamVerifyOutcome {
  const body: PactErrorEnvelope = {
    errors: [{ code, description, ...(metadata ? { metadata } : {}) }],
  };
  return { statusCode, body };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isNonEmptyTrimmedString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function timingSafeEqualAscii(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.byteLength !== bufB.byteLength) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Computes the PACT v2.3 §25.7 RFC 8785 JCS SHA-256 base64url `payload_hash`
 * over the canonical Seam manifest body (excluding `local_proof` and `remote_proof`).
 */
export function computeSeamManifestPayloadHash(manifest: Record<string, unknown>): string {
  const canonicalBody: Record<string, unknown> = {
    seam_id: manifest["seam_id"],
    local_loom_ref: manifest["local_loom_ref"],
    local_fabric_ref: manifest["local_fabric_ref"],
    remote_loom_ref: manifest["remote_loom_ref"],
    remote_fabric_ref: manifest["remote_fabric_ref"],
    scope: manifest["scope"],
    status: manifest["status"],
  };
  if (Object.hasOwn(manifest, "local_mandate") && manifest["local_mandate"] !== undefined) {
    canonicalBody["local_mandate"] = manifest["local_mandate"];
  }
  if (Object.hasOwn(manifest, "remote_mandate") && manifest["remote_mandate"] !== undefined) {
    canonicalBody["remote_mandate"] = manifest["remote_mandate"];
  }
  return sha256JcsBase64Url(canonicalBody);
}

function validateProofFreshnessAndBinding(
  side: "local_proof" | "remote_proof",
  proof: unknown,
  seamId: string,
  expectedPayloadHash: string,
  nowMs: number,
): SeamVerifyOutcome | null {
  if (proof === undefined || proof === null) {
    return makeError(403, "auth.proof_missing", `Missing required mutual authorization proof '${side}'`, { side });
  }
  if (!isPlainRecord(proof)) {
    return makeError(403, "auth.proof_invalid", `Authorization proof '${side}' must be a JSON object`, { side });
  }
  const validateProofSchema = getCompiledPactSchema("authorization-proof");
  if (!validateProofSchema || !validateProofSchema(proof)) {
    return makeError(
      403,
      "auth.proof_invalid",
      `Authorization proof '${side}' failed PACT v2.3 §17.6 schema validation`,
      { side },
    );
  }

  const signature = proof["signature"];
  const algVersion = proof["alg_version"];
  const proofType = proof["type"];
  const alg = proof["alg"];
  if (!isNonEmptyTrimmedString(signature) || !isNonEmptyTrimmedString(algVersion)) {
    return makeError(
      403,
      "auth.proof_invalid",
      `Authorization proof '${side}' requires non-empty signature and alg_version`,
      { side },
    );
  }
  if (proofType === "fido2-assertion" && (typeof alg !== "string" || !FIDO2_ALLOWED_ALGS.has(alg))) {
    return makeError(
      403,
      "auth.alg_unsupported",
      `Authorization proof '${side}' fido2-assertion requires normative PACT v2.3 §17.6 WebAuthn alg`,
      { side },
    );
  }
  if (proofType === "voice-biometric") {
    const utteranceHash = proof["utterance_hash"];
    const match = proof["match"];
    if (
      !isNonEmptyTrimmedString(utteranceHash) ||
      !isPlainRecord(match) ||
      typeof match["score"] !== "number" ||
      typeof match["threshold"] !== "number" ||
      !Number.isFinite(match["score"]) ||
      !Number.isFinite(match["threshold"]) ||
      match["score"] < match["threshold"]
    ) {
      return makeError(
        403,
        "auth.biometric_mismatch",
        `Authorization proof '${side}' voice-biometric match score failed threshold or lacked utterance_hash`,
        { side },
      );
    }
  }

  const assertedAtRaw = proof["asserted_at"];
  const assertedAtMs = typeof assertedAtRaw === "string" ? Date.parse(assertedAtRaw) : Number.NaN;
  if (!Number.isFinite(assertedAtMs)) {
    return makeError(403, "auth.proof_invalid", `Authorization proof '${side}' carries invalid asserted_at`, { side });
  }
  if (Math.abs(nowMs - assertedAtMs) > PACT_AUTH_CLOCK_SKEW_MS) {
    return makeError(
      403,
      "auth.proof_expired",
      `Authorization proof '${side}' is outside the PACT v2.3 §17.7 ±5-minute freshness window`,
      { side },
    );
  }
  const chain = proof["attestation_chain"];
  if (Array.isArray(chain) && chain.length > 0) {
    return makeError(
      403,
      "auth.delegation_unsupported",
      `Authorization proof '${side}' carries a non-empty delegation attestation_chain (rejected per PACT v2.3 §17.11)`,
      { side },
    );
  }

  // Unconditional PACT v2.3 §25.7 guarded-apply binding for external-irreversible cross-Loom Seams.
  if (proof["effect_class"] !== "external-irreversible") {
    return makeError(
      403,
      "auth.effect_class_insufficient",
      `Authorization proof '${side}' requires effect_class='external-irreversible' for cross-Loom Seam verification`,
      { side },
    );
  }
  if (proof["scope"] !== `pact.apply.seam:${seamId}`) {
    return makeError(
      403,
      "auth.scope_mismatch",
      `Authorization proof '${side}' scope must bind explicitly to 'pact.apply.seam:${seamId}'`,
      { side },
    );
  }
  const payloadHash = proof["payload_hash"];
  if (typeof payloadHash !== "string" || payloadHash.length < 43) {
    return makeError(
      403,
      "auth.proof_invalid",
      `Authorization proof '${side}' requires a >= 43-char base64url payload_hash per PACT v2.3 §25.7`,
      { side },
    );
  }
  if (!timingSafeEqualAscii(payloadHash, expectedPayloadHash)) {
    return makeError(
      403,
      "auth.payload_hash_mismatch",
      `Authorization proof '${side}' payload_hash does not match RFC 8785 JCS SHA-256 digest of Seam manifest`,
      { side },
    );
  }
  return null;
}

function validateOptionalMandate(
  side: "local_mandate" | "remote_mandate",
  mandate: unknown,
  nowMs: number,
): SeamVerifyOutcome | null {
  if (mandate === undefined) {
    return null;
  }
  const validateMandateSchema = getCompiledPactSchema("mandate");
  if (!validateMandateSchema || !validateMandateSchema(mandate)) {
    return makeError(400, "mandate.invalid", `Optional '${side}' failed PACT v2.3 mandate schema validation`, { side });
  }
  const expiresAtRaw = (mandate as Record<string, unknown>)["expires_at"];
  const expiresAtMs = typeof expiresAtRaw === "string" ? Date.parse(expiresAtRaw) : Number.NaN;
  if (!Number.isFinite(expiresAtMs) || expiresAtMs + PACT_AUTH_CLOCK_SKEW_MS < nowMs) {
    return makeError(403, "mandate.expired", `Optional '${side}' has expired`, { side });
  }
  return null;
}

/**
 * Verifies a cross-Loom Fabric-to-Fabric Seam manifest (REQ-PG-PACT-002, REQ-PG-PACT-003):
 * - HTTP 400 + §A.1 error on private Loom/Fabric/.HMAN fields, unknown top-level keys,
 *   empty/wildcard refs, same-Loom Seams (local_loom_ref === remote_loom_ref), or self-Fabric Seams.
 * - HTTP 403 + §A.1 error on missing, invalid, expired, non-guarded, mismatched-scope, weak-alg,
 *   or revoked mutual PACT v2.3 §17.6/§25.7 authorization proofs.
 * - HTTP 200 verified=true with canonical echoed refs when all structural and cryptographic checks pass.
 */
export async function verifySeamManifestEndpoint(
  manifest: unknown,
  nowMs: number = Date.now(),
): Promise<SeamVerifyOutcome> {
  const effectiveNow =
    Number.isFinite(nowMs) && Math.abs(nowMs) <= MAX_SAFE_DATE_MS ? nowMs : Date.now();

  if (!isPlainRecord(manifest)) {
    return makeError(400, "seam.malformed_request", "Seam verification payload must be a JSON object");
  }
  if (containsPrivateTenantData(manifest)) {
    return makeError(
      400,
      "boundary.private_data_forbidden",
      "PACT Globe rejects private Loom Fabric documents, personal .HMAN records, and tenant credentials",
    );
  }

  for (const key of Reflect.ownKeys(manifest)) {
    if (typeof key !== "string" || !ALLOWED_TOP_KEYS.has(key)) {
      return makeError(400, "seam.unknown_property", `Unexpected property '${String(key)}' in Seam manifest`);
    }
  }

  const seamId = manifest["seam_id"];
  const localLoomRef = manifest["local_loom_ref"];
  const localFabricRef = manifest["local_fabric_ref"];
  const remoteLoomRef = manifest["remote_loom_ref"];
  const remoteFabricRef = manifest["remote_fabric_ref"];
  const scope = manifest["scope"];
  const status = manifest["status"];

  if (typeof seamId !== "string" || !SEAM_ID_RE.test(seamId)) {
    return makeError(400, "seam.invalid_topology", "Invalid seam_id format");
  }
  if (
    typeof localLoomRef !== "string" ||
    !LOOM_REF_RE.test(localLoomRef) ||
    typeof remoteLoomRef !== "string" ||
    !LOOM_REF_RE.test(remoteLoomRef)
  ) {
    return makeError(
      400,
      "seam.invalid_topology",
      "local_loom_ref and remote_loom_ref must be explicit non-wildcard loom:<id> references",
    );
  }
  if (
    typeof localFabricRef !== "string" ||
    !FABRIC_REF_RE.test(localFabricRef) ||
    typeof remoteFabricRef !== "string" ||
    !FABRIC_REF_RE.test(remoteFabricRef)
  ) {
    return makeError(
      400,
      "seam.invalid_topology",
      "local_fabric_ref and remote_fabric_ref must be explicit non-wildcard fabric:<id> references (never '*' or whole-Loom)",
    );
  }
  if (localLoomRef === remoteLoomRef) {
    return makeError(
      400,
      "seam.same_loom_forbidden",
      "Seam must bridge two distinct Looms (local_loom_ref must differ from remote_loom_ref)",
    );
  }
  if (localFabricRef === remoteFabricRef) {
    return makeError(
      400,
      "seam.self_fabric_forbidden",
      "Seam must bridge two distinct Fabrics (local_fabric_ref must differ from remote_fabric_ref)",
    );
  }
  if (
    !Array.isArray(scope) ||
    scope.length < 1 ||
    scope.length > 32 ||
    scope.some((item) => typeof item !== "string" || !SCOPE_ITEM_RE.test(item)) ||
    new Set(scope).size !== scope.length
  ) {
    return makeError(400, "seam.invalid_scope", "Seam scope must contain 1..32 unique canonical capability strings");
  }
  if (typeof status !== "string" || !VALID_SEAM_STATUSES.has(status)) {
    return makeError(400, "seam.invalid_status", "Seam status must be one of proposed, active, suspended, or revoked");
  }

  // Compute canonical RFC 8785 JCS SHA-256 base64url payload_hash over Seam body (excluding proofs).
  let expectedPayloadHash: string;
  try {
    expectedPayloadHash = computeSeamManifestPayloadHash(manifest);
  } catch {
    return makeError(400, "seam.malformed_request", "Seam manifest body is not canonicalizable under RFC 8785 JCS");
  }

  // Mutual PACT v2.3 §17.6/§25.7 authorization proof checks -> HTTP 403 + §A.1 error envelope.
  const localProofErr = validateProofFreshnessAndBinding(
    "local_proof",
    manifest["local_proof"],
    seamId,
    expectedPayloadHash,
    effectiveNow,
  );
  if (localProofErr) {
    return localProofErr;
  }
  const remoteProofErr = validateProofFreshnessAndBinding(
    "remote_proof",
    manifest["remote_proof"],
    seamId,
    expectedPayloadHash,
    effectiveNow,
  );
  if (remoteProofErr) {
    return remoteProofErr;
  }

  const localMandateErr = validateOptionalMandate("local_mandate", manifest["local_mandate"], effectiveNow);
  if (localMandateErr) {
    return localMandateErr;
  }
  const remoteMandateErr = validateOptionalMandate("remote_mandate", manifest["remote_mandate"], effectiveNow);
  if (remoteMandateErr) {
    return remoteMandateErr;
  }

  if (status === "revoked" || status === "suspended") {
    return makeError(403, "seam.not_active", `Seam '${seamId}' is '${status}' and cannot verify as active`);
  }

  // Final full-request JSON Schema 2020-12 conformance belt-and-braces check.
  const validateReq = getCompiledPactSchema("seam-verify-request");
  if (!validateReq || !validateReq(manifest)) {
    return makeError(400, "seam.schema_invalid", "Seam manifest failed globe/schemas/seam-verify-request.schema.json");
  }

  return {
    statusCode: 200,
    body: {
      verified: true,
      seam_id: seamId,
      local_loom_ref: localLoomRef,
      local_fabric_ref: localFabricRef,
      remote_loom_ref: remoteLoomRef,
      remote_fabric_ref: remoteFabricRef,
      verified_at: new Date(effectiveNow).toISOString(),
    },
  };
}
