/**
 * Cryptographic ES256 (NIST P-256 IEEE P1363) ProofReceipt signer & fail-closed verifier
 * binding PACT Globe physics verifications to the Lean 4.36.0 `.olean` & source manifest.
 *
 * Pure vertical-slice module (zero sibling-slice imports, zero external npm dependencies).
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalizePhysicsJsonRfc8785, sha256PhysicsJcsDigest } from "./jcs-digest.js";

export const PHYSICS_RECEIPT_VERSION = "pact-physics-receipt/v1" as const;
export const PHYSICS_RECEIPT_EVALUATOR = "deterministic-bigint-interval-mirror-of-lean4-theorem" as const;

export type PhysicsKeyTrustMode = "ephemeral-process-key" | "configured-key";

export type PhysicsReceiptVerdict =
  | "PROVED"
  | "REJECTED"
  | "no_impact_confirmed"
  | "impact_identified"
  | "unconfirmed";

export interface LeanManifestBinding {
  readonly leanVersion: string;
  readonly toolchain: string;
  readonly sourceBundleDigest: string;
  readonly oleanBundleDigest: string;
  readonly oleanManifestDigest: string;
  readonly manifestSource: "disk" | "pinned-fallback";
}

export interface PhysicsPublicJwk {
  readonly kty: "EC";
  readonly crv: "P-256";
  readonly x: string;
  readonly y: string;
  readonly kid: string;
  readonly alg: "ES256";
  readonly use: "sig";
}

export interface PhysicsJwksDocument {
  readonly keys: readonly PhysicsPublicJwk[];
  readonly keyTrustMode: PhysicsKeyTrustMode;
  readonly receiptVersion: typeof PHYSICS_RECEIPT_VERSION;
  readonly leanVersion: string;
  readonly oleanManifestDigest: string;
  readonly sourceBundleDigest: string;
}

export interface PhysicsProofReceiptUnsigned {
  readonly receiptVersion: typeof PHYSICS_RECEIPT_VERSION;
  readonly evaluator: typeof PHYSICS_RECEIPT_EVALUATOR;
  readonly leanVersion: string;
  readonly oleanManifestDigest: string;
  readonly sourceBundleDigest: string;
  readonly theoremIds: readonly string[];
  readonly inputDigest: string;
  readonly outputDigest: string;
  readonly verdict: PhysicsReceiptVerdict;
  readonly executionAuthorised: false;
  readonly statutorySignOffRequired: true;
  readonly issuedAt: string;
  readonly alg: "ES256";
  readonly signingKeyId: string;
  readonly keyTrustMode: PhysicsKeyTrustMode;
}

export interface PhysicsProofReceipt extends PhysicsProofReceiptUnsigned {
  readonly signature: string;
}

export interface PhysicsReceiptSigner {
  readonly signingKeyId: string;
  readonly keyTrustMode: PhysicsKeyTrustMode;
  readonly manifestBinding: LeanManifestBinding;
  getJwks(): PhysicsJwksDocument;
  signReceipt(params: {
    readonly theoremIds: readonly string[];
    readonly inputPayload: unknown;
    readonly outputPayload: unknown;
    readonly verdict: PhysicsReceiptVerdict;
    readonly issuedAt?: string;
  }): PhysicsProofReceipt;
}

export interface PhysicsReceiptSignerOptions {
  readonly privateKeyPem?: string;
  readonly manifestPath?: string;
}

export interface ReceiptVerificationResult {
  readonly valid: boolean;
  readonly errors: readonly string[];
  readonly signingKeyId?: string;
  readonly verdict?: string;
}

/**
 * Committed Lean 4.36.0 manifest binding fallback for hardened container runtimes where
 * `globe/proofs/olean-manifest.json` is omitted from the production image layer.
 * Unit tests strictly assert 1:1 equality against `globe/proofs/olean-manifest.json` on disk.
 */
export const PINNED_LEAN_MANIFEST_BINDING: LeanManifestBinding = {
  leanVersion: "4.36.0",
  toolchain: "leanprover/lean4:v4.36.0",
  sourceBundleDigest: "sha256:059b8e5de12270cda64e5dfa5a7dcd2d52f9b17911589202346aef8916e27ffa",
  oleanBundleDigest: "sha256:05ce52950de708802cc0f9c3ba437a9c0b9ddcf0af4bef08a3b073728960e18f",
  oleanManifestDigest: "sha256:41ef1a97a74802aee6346111a1a56f981afdc406aeedd93f2b6256130e495289",
  manifestSource: "pinned-fallback",
};

// NIST P-256 (secp256r1) domain parameters for strict fail-closed on-curve & scalar checks
const P256_P = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn;
const P256_A = P256_P - 3n;
const P256_B = 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn;
const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

const STRICT_BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const SHA256_DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
const VALID_VERDICTS: ReadonlySet<string> = new Set([
  "PROVED",
  "REJECTED",
  "no_impact_confirmed",
  "impact_identified",
  "unconfirmed",
]);

function decodeStrictBase64Url(encoded: string): Buffer | null {
  if (typeof encoded !== "string" || encoded.length === 0 || !STRICT_BASE64URL_RE.test(encoded)) {
    return null;
  }
  if (encoded.length % 4 === 1) {
    return null;
  }
  const buf = Buffer.from(encoded, "base64url");
  // Reject non-canonical trailing bits
  if (buf.toString("base64url") !== encoded) {
    return null;
  }
  return buf;
}

function bytesToBigInt(buf: Uint8Array): bigint {
  let acc = 0n;
  for (const byte of buf) {
    acc = (acc << 8n) | BigInt(byte);
  }
  return acc;
}

function modP256(val: bigint): bigint {
  const r = val % P256_P;
  return r >= 0n ? r : r + P256_P;
}

/**
 * Verifies that affine coordinates `(x, y)` lie on the NIST P-256 curve:
 * `0 <= x < p`, `0 <= y < p`, and `y^2 ≡ x^3 - 3x + b (mod p)`.
 */
export function isOnNistP256Curve(xBytes: Uint8Array, yBytes: Uint8Array): boolean {
  if (xBytes.byteLength !== 32 || yBytes.byteLength !== 32) {
    return false;
  }
  const x = bytesToBigInt(xBytes);
  const y = bytesToBigInt(yBytes);
  if (x >= P256_P || y >= P256_P) {
    return false;
  }
  const lhs = modP256(y * y);
  const x2 = modP256(x * x);
  const x3 = modP256(x2 * x);
  const rhs = modP256(x3 + modP256(P256_A * x) + P256_B);
  return lhs === rhs;
}

function resolveDefaultManifestPath(): string {
  const thisDir = path.dirname(fileURLToPath(import.meta.url));
  // Handles both globe/src/slices/physics and globe/dist/src/slices/physics
  const candidateA = path.resolve(thisDir, "..", "..", "..", "proofs", "olean-manifest.json");
  if (fs.existsSync(candidateA)) {
    return candidateA;
  }
  return path.resolve(thisDir, "..", "..", "..", "..", "proofs", "olean-manifest.json");
}

export function loadLeanManifestBinding(explicitPath?: string): LeanManifestBinding {
  const targetPath = explicitPath ?? resolveDefaultManifestPath();
  try {
    if (fs.existsSync(targetPath)) {
      const parsed = JSON.parse(fs.readFileSync(targetPath, "utf8")) as Record<string, unknown>;
      const leanVersion = typeof parsed["leanVersion"] === "string" ? parsed["leanVersion"] : "";
      const toolchain = typeof parsed["toolchain"] === "string" ? parsed["toolchain"] : "";
      const sourceBundleDigest =
        typeof parsed["sourceBundleDigest"] === "string" ? parsed["sourceBundleDigest"] : "";
      const oleanBundleDigest =
        typeof parsed["oleanBundleDigest"] === "string" ? parsed["oleanBundleDigest"] : "";
      if (
        leanVersion.length > 0 &&
        toolchain.length > 0 &&
        SHA256_DIGEST_RE.test(sourceBundleDigest) &&
        SHA256_DIGEST_RE.test(oleanBundleDigest)
      ) {
        return {
          leanVersion,
          toolchain,
          sourceBundleDigest,
          oleanBundleDigest,
          oleanManifestDigest: sha256PhysicsJcsDigest(parsed),
          manifestSource: "disk",
        };
      }
    }
  } catch {
    // Fall through to committed pinned binding when running in minimal container without globe/proofs/.
  }
  return PINNED_LEAN_MANIFEST_BINDING;
}

function computeP256JwkKid(x: string, y: string): string {
  const thumbprint = sha256PhysicsJcsDigest({ crv: "P-256", kty: "EC", x, y });
  return `pact-physics-es256-${thumbprint.slice("sha256:".length, "sha256:".length + 16)}`;
}

export function createPhysicsReceiptSigner(options: PhysicsReceiptSignerOptions = {}): PhysicsReceiptSigner {
  const manifestBinding = loadLeanManifestBinding(options.manifestPath);
  const configuredPem = options.privateKeyPem?.trim();

  let privateKey: crypto.KeyObject;
  let keyTrustMode: PhysicsKeyTrustMode;

  if (configuredPem && configuredPem.length > 0) {
    privateKey = crypto.createPrivateKey(configuredPem);
    if (
      privateKey.asymmetricKeyType !== "ec" ||
      privateKey.asymmetricKeyDetails?.namedCurve !== "prime256v1"
    ) {
      throw new Error("PACT_PHYSICS_SIGNING_KEY_PEM must be an EC NIST P-256 (prime256v1) private key");
    }
    keyTrustMode = "configured-key";
  } else {
    const generated = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    privateKey = generated.privateKey;
    keyTrustMode = "ephemeral-process-key";
  }

  const publicKey = crypto.createPublicKey(privateKey);
  const rawJwk = publicKey.export({ format: "jwk" }) as {
    readonly kty?: string;
    readonly crv?: string;
    readonly x?: string;
    readonly y?: string;
  };
  if (rawJwk.kty !== "EC" || rawJwk.crv !== "P-256" || !rawJwk.x || !rawJwk.y) {
    throw new Error("Failed to export NIST P-256 public JWK");
  }

  const signingKeyId = computeP256JwkKid(rawJwk.x, rawJwk.y);
  const publicJwk: PhysicsPublicJwk = {
    kty: "EC",
    crv: "P-256",
    x: rawJwk.x,
    y: rawJwk.y,
    kid: signingKeyId,
    alg: "ES256",
    use: "sig",
  };

  return {
    signingKeyId,
    keyTrustMode,
    manifestBinding,
    getJwks(): PhysicsJwksDocument {
      return {
        keys: [publicJwk],
        keyTrustMode,
        receiptVersion: PHYSICS_RECEIPT_VERSION,
        leanVersion: manifestBinding.leanVersion,
        oleanManifestDigest: manifestBinding.oleanManifestDigest,
        sourceBundleDigest: manifestBinding.sourceBundleDigest,
      };
    },
    signReceipt(params): PhysicsProofReceipt {
      const uniqueTheorems = Array.from(new Set(params.theoremIds)).sort((a, b) =>
        a < b ? -1 : a > b ? 1 : 0,
      );
      const unsigned: PhysicsProofReceiptUnsigned = {
        receiptVersion: PHYSICS_RECEIPT_VERSION,
        evaluator: PHYSICS_RECEIPT_EVALUATOR,
        leanVersion: manifestBinding.leanVersion,
        oleanManifestDigest: manifestBinding.oleanManifestDigest,
        sourceBundleDigest: manifestBinding.sourceBundleDigest,
        theoremIds: uniqueTheorems,
        inputDigest: sha256PhysicsJcsDigest(params.inputPayload),
        outputDigest: sha256PhysicsJcsDigest(params.outputPayload),
        verdict: params.verdict,
        executionAuthorised: false,
        statutorySignOffRequired: true,
        issuedAt: params.issuedAt ?? new Date().toISOString(),
        alg: "ES256",
        signingKeyId,
        keyTrustMode,
      };
      const canonical = canonicalizePhysicsJsonRfc8785(unsigned);
      const sigBuf = crypto.sign("sha256", Buffer.from(canonical, "utf8"), {
        key: privateKey,
        dsaEncoding: "ieee-p1363",
      });
      if (sigBuf.byteLength !== 64) {
        throw new Error(`Expected 64-byte IEEE P1363 ES256 signature, got ${sigBuf.byteLength}`);
      }
      return {
        ...unsigned,
        signature: sigBuf.toString("base64url"),
      };
    },
  };
}

export function verifyPhysicsProofReceipt(
  receiptInput: unknown,
  jwksInput: unknown,
  options: {
    readonly manifest?: Record<string, unknown>;
    readonly fullResponse?: Record<string, unknown>;
  } = {},
): ReceiptVerificationResult {
  const errors: string[] = [];

  if (!receiptInput || typeof receiptInput !== "object" || Array.isArray(receiptInput)) {
    return { valid: false, errors: ["proofReceipt must be a plain JSON object"] };
  }
  const receipt = receiptInput as Record<string, unknown>;

  if (receipt["receiptVersion"] !== PHYSICS_RECEIPT_VERSION) {
    errors.push(`Unsupported receiptVersion: ${String(receipt["receiptVersion"])}`);
  }
  if (receipt["evaluator"] !== PHYSICS_RECEIPT_EVALUATOR) {
    errors.push(
      `Invalid evaluator '${String(receipt["evaluator"])}'; expected '${PHYSICS_RECEIPT_EVALUATOR}'`,
    );
  }
  if (receipt["executionAuthorised"] !== false) {
    errors.push("Safety invariant violated: executionAuthorised MUST be strictly false");
  }
  if (receipt["statutorySignOffRequired"] !== true) {
    errors.push("Safety invariant violated: statutorySignOffRequired MUST be strictly true");
  }
  if (receipt["alg"] !== "ES256") {
    errors.push(`Unsupported alg '${String(receipt["alg"])}'; expected 'ES256'`);
  }
  const verdict = typeof receipt["verdict"] === "string" ? receipt["verdict"] : "";
  if (!VALID_VERDICTS.has(verdict)) {
    errors.push(`Invalid verdict '${String(receipt["verdict"])}'`);
  }
  if (typeof receipt["leanVersion"] !== "string" || receipt["leanVersion"].length === 0) {
    errors.push("Missing leanVersion");
  }
  if (typeof receipt["oleanManifestDigest"] !== "string" || !SHA256_DIGEST_RE.test(receipt["oleanManifestDigest"])) {
    errors.push("Invalid oleanManifestDigest format");
  }
  if (typeof receipt["sourceBundleDigest"] !== "string" || !SHA256_DIGEST_RE.test(receipt["sourceBundleDigest"])) {
    errors.push("Invalid sourceBundleDigest format");
  }
  if (typeof receipt["inputDigest"] !== "string" || !SHA256_DIGEST_RE.test(receipt["inputDigest"])) {
    errors.push("Invalid inputDigest format");
  }
  if (typeof receipt["outputDigest"] !== "string" || !SHA256_DIGEST_RE.test(receipt["outputDigest"])) {
    errors.push("Invalid outputDigest format");
  }
  if (!Array.isArray(receipt["theoremIds"]) || receipt["theoremIds"].some((t) => typeof t !== "string")) {
    errors.push("theoremIds must be an array of strings");
  }
  const signingKeyId = typeof receipt["signingKeyId"] === "string" ? receipt["signingKeyId"] : "";
  if (signingKeyId.length === 0) {
    errors.push("Missing signingKeyId");
  }

  // Strict 64-byte IEEE P1363 signature validation
  const rawSig = typeof receipt["signature"] === "string" ? receipt["signature"] : "";
  const sigBuf = decodeStrictBase64Url(rawSig);
  if (!sigBuf || sigBuf.byteLength !== 64) {
    errors.push("signature must be strict base64url encoding a 64-byte IEEE P1363 (r||s) ES256 signature");
  } else {
    const r = bytesToBigInt(sigBuf.subarray(0, 32));
    const s = bytesToBigInt(sigBuf.subarray(32, 64));
    if (r <= 0n || r >= P256_N || s <= 0n || s >= P256_N) {
      errors.push("ES256 signature components (r, s) out of NIST P-256 scalar range [1, n-1]");
    }
  }

  // Optional manifest digest parity
  if (options.manifest) {
    const expectedManifestDigest = sha256PhysicsJcsDigest(options.manifest);
    const expectedSourceDigest = options.manifest["sourceBundleDigest"];
    const expectedLeanVersion = options.manifest["leanVersion"];
    if (receipt["oleanManifestDigest"] !== expectedManifestDigest) {
      errors.push(
        `oleanManifestDigest mismatch: receipt=${String(receipt["oleanManifestDigest"])}, manifest=${expectedManifestDigest}`,
      );
    }
    if (receipt["sourceBundleDigest"] !== expectedSourceDigest) {
      errors.push(
        `sourceBundleDigest mismatch: receipt=${String(receipt["sourceBundleDigest"])}, manifest=${String(expectedSourceDigest)}`,
      );
    }
    if (receipt["leanVersion"] !== expectedLeanVersion) {
      errors.push(
        `leanVersion mismatch: receipt=${String(receipt["leanVersion"])}, manifest=${String(expectedLeanVersion)}`,
      );
    }
  }

  // Optional full-response outputDigest parity
  if (options.fullResponse) {
    const bodyWithoutReceipt: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(options.fullResponse)) {
      if (k !== "proofReceipt") {
        bodyWithoutReceipt[k] = v;
      }
    }
    const computedOutputDigest = sha256PhysicsJcsDigest(bodyWithoutReceipt);
    if (receipt["outputDigest"] !== computedOutputDigest) {
      errors.push(
        `outputDigest mismatch against full response body: receipt=${String(receipt["outputDigest"])}, computed=${computedOutputDigest}`,
      );
    }
  }

  // JWKS resolution + NIST P-256 on-curve check + ES256 cryptographic signature check
  let matchingJwk: Record<string, unknown> | null = null;
  if (jwksInput && typeof jwksInput === "object" && !Array.isArray(jwksInput)) {
    const keys = (jwksInput as Record<string, unknown>)["keys"];
    if (Array.isArray(keys)) {
      for (const candidate of keys) {
        if (
          candidate &&
          typeof candidate === "object" &&
          !Array.isArray(candidate) &&
          (candidate as Record<string, unknown>)["kid"] === signingKeyId
        ) {
          matchingJwk = candidate as Record<string, unknown>;
          break;
        }
      }
    }
  }
  if (!matchingJwk) {
    errors.push(`No matching JWK found in JWKS for signingKeyId '${signingKeyId}'`);
  } else {
    if (matchingJwk["kty"] !== "EC" || matchingJwk["crv"] !== "P-256") {
      errors.push("Matched JWK is not an EC P-256 key");
    } else if (matchingJwk["use"] !== undefined && matchingJwk["use"] !== "sig") {
      errors.push(`Matched JWK has disallowed use '${String(matchingJwk["use"])}'`);
    } else if (matchingJwk["alg"] !== undefined && matchingJwk["alg"] !== "ES256") {
      errors.push(`Matched JWK has disallowed alg '${String(matchingJwk["alg"])}'`);
    } else {
      const xBuf = typeof matchingJwk["x"] === "string" ? decodeStrictBase64Url(matchingJwk["x"]) : null;
      const yBuf = typeof matchingJwk["y"] === "string" ? decodeStrictBase64Url(matchingJwk["y"]) : null;
      if (!xBuf || !yBuf || !isOnNistP256Curve(xBuf, yBuf)) {
        errors.push("Matched JWK public key point (x, y) failed NIST P-256 on-curve validation");
      } else if (sigBuf && sigBuf.byteLength === 64) {
        try {
          const pubKey = crypto.createPublicKey({
            key: {
              kty: "EC",
              crv: "P-256",
              x: matchingJwk["x"] as string,
              y: matchingJwk["y"] as string,
            },
            format: "jwk",
          });
          const unsignedBody: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(receipt)) {
            if (k !== "signature") {
              unsignedBody[k] = v;
            }
          }
          const canonicalBytes = Buffer.from(canonicalizePhysicsJsonRfc8785(unsignedBody), "utf8");
          const sigOk = crypto.verify(
            "sha256",
            canonicalBytes,
            { key: pubKey, dsaEncoding: "ieee-p1363" },
            sigBuf,
          );
          if (!sigOk) {
            errors.push("ES256 cryptographic signature verification FAILED (receipt tampered or wrong key)");
          }
        } catch (err) {
          errors.push(`ES256 verification error: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    ...(signingKeyId ? { signingKeyId } : {}),
    ...(verdict ? { verdict } : {}),
  };
}
