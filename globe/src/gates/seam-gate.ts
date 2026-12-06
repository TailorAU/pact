import crypto from "node:crypto";
import type { PactAuthorizationProof, PactErrorEnvelope, SeamVerifyOutcome } from "../ports/pact-client.js";
import { type GateFaultPacket, makeGateFault } from "./fault-packet.js";

function computeCanonicalSeamPayloadHash(body: {
  readonly seam_id: string;
  readonly local_loom_ref: string;
  readonly local_fabric_ref: string;
  readonly remote_loom_ref: string;
  readonly remote_fabric_ref: string;
  readonly scope: readonly string[];
  readonly status: string;
}): string {
  // Keys strictly sorted in UTF-16 code unit order per RFC 8785 §3.2.3.
  const canonical = JSON.stringify({
    local_fabric_ref: body.local_fabric_ref,
    local_loom_ref: body.local_loom_ref,
    remote_fabric_ref: body.remote_fabric_ref,
    remote_loom_ref: body.remote_loom_ref,
    scope: body.scope,
    seam_id: body.seam_id,
    status: body.status,
  });
  return crypto.createHash("sha256").update(canonical, "utf8").digest("base64url");
}

export interface SeamGateSubject {
  readonly verifySeamManifest: (manifest: unknown, nowMs?: number) => Promise<SeamVerifyOutcome>;
  readonly validateBoundaryPayload: (
    schemaId: string,
    payload: unknown,
  ) => { readonly valid: boolean; readonly statusCode: 200 | 400; readonly rejectedPrivateData: boolean };
}

function isPactA1ErrorEnvelope(body: unknown): body is PactErrorEnvelope {
  if (!body || typeof body !== "object") {
    return false;
  }
  const errors = (body as { errors?: unknown }).errors;
  if (!Array.isArray(errors) || errors.length === 0) {
    return false;
  }
  return errors.every(
    (entry) =>
      Boolean(entry) &&
      typeof entry === "object" &&
      typeof (entry as { code?: unknown }).code === "string" &&
      (entry as { code: string }).code.length > 0 &&
      typeof (entry as { description?: unknown }).description === "string" &&
      (entry as { description: string }).description.length > 0,
  );
}

function makeFreshSeamProof(
  side: "local" | "remote",
  assertedAtIso: string,
  payloadHash: string,
): PactAuthorizationProof {
  return {
    type: "fido2-assertion",
    principal_id: side === "local" ? "did:web:alpha-lead.example" : "did:web:beta-lead.example",
    credential_id: `cred-seam-${side}-01`,
    challenge_nonce: `nonce-seam-${side}-20261203`,
    verifier_id: "did:web:globe.example",
    asserted_at: assertedAtIso,
    signature: `base64url-seam-${side}-signature`,
    alg: "webauthn-es256",
    alg_version: "1",
    payload_hash: payloadHash,
    scope: "pact.apply.seam:seam_alpha_beta_01",
    effect_class: "external-irreversible",
  };
}

/**
 * Evaluates strict cross-Loom Fabric-to-Fabric Seam verification (REQ-PG-PACT-002)
 * and zero-private-data boundary enforcement (REQ-PG-PACT-003).
 */
export async function evaluateSeamBoundaryGate(
  subject: SeamGateSubject,
  sourceFile = "slices/pact",
  nowMs: number = Date.now(),
): Promise<readonly GateFaultPacket[]> {
  const faults: GateFaultPacket[] = [];
  const freshIso = new Date(nowMs).toISOString();
  const expiredIso = new Date(nowMs - 24 * 60 * 60_000).toISOString();

  const seamBody = {
    seam_id: "seam_alpha_beta_01",
    local_loom_ref: "loom:org-alpha",
    local_fabric_ref: "fabric:project-alpha",
    remote_loom_ref: "loom:org-beta",
    remote_fabric_ref: "fabric:project-beta",
    scope: ["citations.read"],
    status: "active",
  } as const;
  const expectedPayloadHash = computeCanonicalSeamPayloadHash(seamBody);

  const localProof = makeFreshSeamProof("local", freshIso, expectedPayloadHash);
  const remoteProof = makeFreshSeamProof("remote", freshIso, expectedPayloadHash);

  const validManifest = {
    ...seamBody,
    local_proof: localProof,
    remote_proof: remoteProof,
  };

  // 1. Valid distinct-Loom Fabric-to-Fabric Seam -> HTTP 200 verified=true with echoed refs
  const validRes = await subject.verifySeamManifest(validManifest, nowMs);
  if (
    validRes.statusCode !== 200 ||
    !("verified" in validRes.body) ||
    validRes.body.verified !== true ||
    validRes.body.seam_id !== validManifest.seam_id ||
    validRes.body.local_loom_ref !== validManifest.local_loom_ref ||
    validRes.body.local_fabric_ref !== validManifest.local_fabric_ref ||
    validRes.body.remote_loom_ref !== validManifest.remote_loom_ref ||
    validRes.body.remote_fabric_ref !== validManifest.remote_fabric_ref
  ) {
    faults.push(makeGateFault("REQ-PG-PACT-002", sourceFile, 1, "valid cross-Loom Fabric-to-Fabric Seam returns HTTP 200 verified=true with echoed refs", JSON.stringify(validRes)));
  }

  // 2. Structural topology violations -> HTTP 400 + PACT §A.1 error envelope
  const topologyBadCases: readonly { readonly label: string; readonly payload: Record<string, unknown> }[] = [
    { label: "wildcard remote_fabric_ref '*'", payload: { ...validManifest, remote_fabric_ref: "*" } },
    { label: "wildcard local_fabric_ref '*'", payload: { ...validManifest, local_fabric_ref: "*" } },
    { label: "prefixed wildcard 'fabric:*'", payload: { ...validManifest, remote_fabric_ref: "fabric:*" } },
    { label: "empty local_loom_ref", payload: { ...validManifest, local_loom_ref: "" } },
    { label: "whitespace remote_loom_ref", payload: { ...validManifest, remote_loom_ref: "   " } },
    { label: "empty local_fabric_ref", payload: { ...validManifest, local_fabric_ref: "" } },
    { label: "whitespace remote_fabric_ref", payload: { ...validManifest, remote_fabric_ref: "   " } },
    { label: "same-Loom Seam (local_loom_ref == remote_loom_ref)", payload: { ...validManifest, remote_loom_ref: "loom:org-alpha" } },
    { label: "self-Fabric Seam (local_fabric_ref == remote_fabric_ref)", payload: { ...validManifest, remote_fabric_ref: "fabric:project-alpha" } },
  ];

  for (const tc of topologyBadCases) {
    const res = await subject.verifySeamManifest(tc.payload, nowMs);
    if (res.statusCode !== 400 || !isPactA1ErrorEnvelope(res.body)) {
      faults.push(
        makeGateFault(
          "REQ-PG-PACT-002",
          sourceFile,
          1,
          `${tc.label} fails closed with HTTP 400 and PACT §A.1 error envelope`,
          `statusCode=${res.statusCode} body=${JSON.stringify(res.body)}`,
        ),
      );
    }
  }

  // 3. Proof failures (missing or expired local_proof / remote_proof) -> HTTP 403 + PACT §A.1 error envelope
  const { local_proof: _dropLocal, ...missingLocalProof } = validManifest;
  const { remote_proof: _dropRemote, ...missingRemoteProof } = validManifest;
  const proofBadCases: readonly { readonly label: string; readonly payload: Record<string, unknown> }[] = [
    { label: "missing local_proof", payload: missingLocalProof },
    { label: "missing remote_proof", payload: missingRemoteProof },
    { label: "expired local_proof", payload: { ...validManifest, local_proof: { ...localProof, asserted_at: expiredIso } } },
    { label: "expired remote_proof", payload: { ...validManifest, remote_proof: { ...remoteProof, asserted_at: expiredIso } } },
  ];

  for (const tc of proofBadCases) {
    const res = await subject.verifySeamManifest(tc.payload, nowMs);
    if (res.statusCode !== 403 || !isPactA1ErrorEnvelope(res.body)) {
      faults.push(
        makeGateFault(
          "REQ-PG-PACT-002",
          sourceFile,
          1,
          `${tc.label} fails closed with HTTP 403 and PACT §A.1 error envelope`,
          `statusCode=${res.statusCode} body=${JSON.stringify(res.body)}`,
        ),
      );
    }
  }

  // 4. Payload boundary validation (REQ-PG-PACT-003): positive valid payload + negative private/schema checks
  const validBoundary = subject.validateBoundaryPayload("seam-verify-request", validManifest);
  if (!validBoundary.valid || validBoundary.statusCode !== 200 || validBoundary.rejectedPrivateData) {
    faults.push(makeGateFault("REQ-PG-PACT-003", sourceFile, 1, "valid Seam payload accepted with HTTP 200 and rejectedPrivateData=false", JSON.stringify(validBoundary)));
  }

  const topPrivate = subject.validateBoundaryPayload("seam-verify-request", {
    ...validManifest,
    private_fabric_document: "confidential-strand-body",
  });
  if (topPrivate.statusCode !== 400 || !topPrivate.rejectedPrivateData) {
    faults.push(makeGateFault("REQ-PG-PACT-003", sourceFile, 1, "top-level private Fabric field rejected with HTTP 400", JSON.stringify(topPrivate)));
  }

  const nestedProofPrivate = subject.validateBoundaryPayload("seam-verify-request", {
    ...validManifest,
    local_proof: {
      ...localProof,
      hman_private_record: "personal-voice-template",
    },
  });
  if (nestedProofPrivate.statusCode !== 400 || !nestedProofPrivate.rejectedPrivateData) {
    faults.push(makeGateFault("REQ-PG-PACT-003", sourceFile, 1, "nested private .HMAN/Fabric field inside local_proof rejected with HTTP 400", JSON.stringify(nestedProofPrivate)));
  }

  const deeplyNestedMandatePrivate = subject.validateBoundaryPayload("seam-verify-request", {
    ...validManifest,
    remote_mandate: {
      version: "1",
      session_id: "sess_01",
      agent_id: "agent_beta",
      handler_principal_id: "did:web:beta-lead.example",
      expires_at: new Date(nowMs + 3600_000).toISOString(),
      signature: "base64url-mandate-sig",
      signing_key_id: "did:web:beta-lead.example#key-1",
      constraint_envelope: {
        must_respect: [{ boundary: "citations only", private_fabric_body: "secret-text" }],
      },
    },
  });
  if (deeplyNestedMandatePrivate.statusCode !== 400 || !deeplyNestedMandatePrivate.rejectedPrivateData) {
    faults.push(makeGateFault("REQ-PG-PACT-003", sourceFile, 1, "deeply nested private field inside remote_mandate rejected with HTTP 400", JSON.stringify(deeplyNestedMandatePrivate)));
  }

  const { verifier_id: _omittedVerifier, ...schemaInvalidProof } = localProof;
  const badSchema = subject.validateBoundaryPayload("seam-verify-request", {
    ...validManifest,
    local_proof: schemaInvalidProof,
  });
  if (badSchema.valid || badSchema.statusCode !== 400) {
    faults.push(makeGateFault("REQ-PG-PACT-003", sourceFile, 1, "schema-invalid authorization_proof (missing verifier_id) rejected with HTTP 400", JSON.stringify(badSchema)));
  }

  return faults;
}
