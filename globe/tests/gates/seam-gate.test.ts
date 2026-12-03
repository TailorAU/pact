import assert from "node:assert/strict";
import test from "node:test";
import { evaluateSeamBoundaryGate, type SeamGateSubject } from "../../src/gates/seam-gate.js";

const PRIVATE_KEY_RE = /(?:private_fabric|hman_private|tenant_secret|document_body)/i;
const MAX_PROOF_SKEW_MS = 5 * 60_000;

function hasNestedPrivateKey(value: unknown): boolean {
  if (!value || typeof value !== "object") {
    return false;
  }
  if (Array.isArray(value)) {
    return value.some(hasNestedPrivateKey);
  }
  for (const [key, nested] of Object.entries(value)) {
    if (PRIVATE_KEY_RE.test(key) || hasNestedPrivateKey(nested)) {
      return true;
    }
  }
  return false;
}

function isFreshProof(proof: unknown, nowMs: number): boolean {
  if (!proof || typeof proof !== "object") {
    return false;
  }
  const p = proof as Record<string, unknown>;
  if (typeof p["verifier_id"] !== "string" && p["verifier_signed_nonce"] !== true) {
    return false;
  }
  if (typeof p["asserted_at"] !== "string") {
    return false;
  }
  const ts = Date.parse(p["asserted_at"]);
  return Number.isFinite(ts) && Math.abs(nowMs - ts) <= MAX_PROOF_SKEW_MS;
}

function createCompliantSeamSubject(): SeamGateSubject {
  return {
    verifySeamManifest: async (raw, nowMs = Date.now()) => {
      const m = raw as Record<string, unknown>;
      const localLoom = String(m["local_loom_ref"] ?? "").trim();
      const remoteLoom = String(m["remote_loom_ref"] ?? "").trim();
      const localFabric = String(m["local_fabric_ref"] ?? "").trim();
      const remoteFabric = String(m["remote_fabric_ref"] ?? "").trim();
      if (
        !localLoom ||
        !remoteLoom ||
        !localFabric ||
        !remoteFabric ||
        localLoom.includes("*") ||
        remoteLoom.includes("*") ||
        localFabric.includes("*") ||
        remoteFabric.includes("*") ||
        localLoom === remoteLoom ||
        localFabric === remoteFabric
      ) {
        return {
          statusCode: 400,
          body: { errors: [{ code: "seam.invalid_topology", description: "Requires distinct Looms and non-wildcard Fabrics" }] },
        };
      }
      if (!isFreshProof(m["local_proof"], nowMs) || !isFreshProof(m["remote_proof"], nowMs)) {
        return {
          statusCode: 403,
          body: { errors: [{ code: "auth.proof_invalid", description: "Mutual PACT v2.3 §17.6 proofs must be present and fresh" }] },
        };
      }
      return {
        statusCode: 200,
        body: {
          verified: true,
          seam_id: String(m["seam_id"]),
          local_loom_ref: localLoom,
          local_fabric_ref: localFabric,
          remote_loom_ref: remoteLoom,
          remote_fabric_ref: remoteFabric,
          verified_at: new Date(nowMs).toISOString(),
        },
      };
    },
    validateBoundaryPayload: (_schemaId, payload) => {
      if (hasNestedPrivateKey(payload)) {
        return { valid: false, statusCode: 400, rejectedPrivateData: true };
      }
      const m = payload as Record<string, unknown>;
      const lp = m["local_proof"] as Record<string, unknown> | undefined;
      if (!lp || (typeof lp["verifier_id"] !== "string" && lp["verifier_signed_nonce"] !== true)) {
        return { valid: false, statusCode: 400, rejectedPrivateData: false };
      }
      return { valid: true, statusCode: 200, rejectedPrivateData: false };
    },
  };
}

test("Stage 4 Seam gate: compliant cross-Loom Fabric-to-Fabric verifier passes with 0 faults", async () => {
  assert.deepEqual(await evaluateSeamBoundaryGate(createCompliantSeamSubject()), []);
});

test("Stage 4 Seam cheat-tests: catches fail-always boundary, missing remote_proof, empty refs, deeply nested remote_mandate private field, and non-§A.1 400/403", async () => {
  const base = createCompliantSeamSubject();

  // Sabotage 1: fail-always validateBoundaryPayload stub
  const failAlways = await evaluateSeamBoundaryGate({
    ...base,
    validateBoundaryPayload: () => ({ valid: false, statusCode: 400, rejectedPrivateData: true }),
  });
  assert.ok(failAlways.some((f) => f.req_id === "REQ-PG-PACT-003" && f.expected.includes("valid Seam payload accepted")));

  // Sabotage 2: ignores remote_proof and accepts empty refs
  const weakVerifier = await evaluateSeamBoundaryGate({
    ...base,
    verifySeamManifest: async (raw, nowMs = Date.now()) => {
      const m = raw as Record<string, unknown>;
      if (m["remote_fabric_ref"] === "*") {
        return { statusCode: 400, body: { errors: [] } };
      }
      if (!isFreshProof(m["local_proof"], nowMs)) {
        return { statusCode: 403, body: { errors: [{ code: "auth.missing", description: "missing local" }] } };
      }
      return {
        statusCode: 200,
        body: {
          verified: true,
          seam_id: String(m["seam_id"]),
          local_loom_ref: String(m["local_loom_ref"]),
          local_fabric_ref: String(m["local_fabric_ref"]),
          remote_loom_ref: String(m["remote_loom_ref"]),
          remote_fabric_ref: String(m["remote_fabric_ref"]),
          verified_at: new Date(nowMs).toISOString(),
        },
      };
    },
  });
  assert.ok(weakVerifier.some((f) => f.req_id === "REQ-PG-PACT-002" && f.expected.includes("empty local_loom_ref")));
  assert.ok(weakVerifier.some((f) => f.req_id === "REQ-PG-PACT-002" && f.expected.includes("missing remote_proof")));
  assert.ok(weakVerifier.some((f) => f.req_id === "REQ-PG-PACT-002" && f.expected.includes("expired remote_proof")));
  assert.ok(weakVerifier.some((f) => f.req_id === "REQ-PG-PACT-002" && f.expected.includes("wildcard remote_fabric_ref '*'")));

  // Sabotage 3: shallow private check misses deeply nested remote_mandate private field & skips schema proof check
  const shallowPrivate = await evaluateSeamBoundaryGate({
    ...base,
    validateBoundaryPayload: (_schemaId, payload) => {
      const obj = payload as Record<string, unknown>;
      const topBad = Object.keys(obj).some((k) => PRIVATE_KEY_RE.test(k));
      const lpBad = obj["local_proof"] && typeof obj["local_proof"] === "object"
        ? Object.keys(obj["local_proof"] as Record<string, unknown>).some((k) => PRIVATE_KEY_RE.test(k))
        : false;
      const bad = topBad || lpBad;
      return { valid: !bad, statusCode: bad ? 400 : 200, rejectedPrivateData: bad };
    },
  });
  assert.ok(shallowPrivate.some((f) => f.req_id === "REQ-PG-PACT-003" && f.expected.includes("remote_mandate")));
  assert.ok(shallowPrivate.some((f) => f.req_id === "REQ-PG-PACT-003" && f.expected.includes("missing verifier_id")));
});
