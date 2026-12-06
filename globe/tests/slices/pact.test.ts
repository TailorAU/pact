import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { STAGE4_CSP_TEST_CONFIG } from "../../src/gates/csp-gate.js";
import { evaluateSeamBoundaryGate } from "../../src/gates/seam-gate.js";
import { createGlobeServer } from "../../src/server/app.js";
import * as pact from "../../src/slices/pact/index.js";

function makeFreshProof(
  side: "local" | "remote",
  seamId = "seam_alpha_beta_01",
  nowMs = Date.now(),
  payloadHash?: string,
) {
  return {
    type: "fido2-assertion",
    principal_id: side === "local" ? "did:web:alpha-lead.example" : "did:web:beta-lead.example",
    credential_id: `cred-${side}-01`,
    challenge_nonce: `nonce-${side}-001`,
    verifier_id: "did:web:globe.example",
    asserted_at: new Date(nowMs).toISOString(),
    signature: `base64url-sig-${side}`,
    alg: "webauthn-es256",
    alg_version: "1",
    payload_hash:
      payloadHash ??
      pact.computeSeamManifestPayloadHash({
        seam_id: seamId,
        local_loom_ref: "loom:org-alpha",
        local_fabric_ref: "fabric:project-a",
        remote_loom_ref: "loom:org-beta",
        remote_fabric_ref: "fabric:project-b",
        scope: ["citations.read"],
        status: "active",
      }),
    scope: `pact.apply.seam:${seamId}`,
    effect_class: "external-irreversible" as const,
  };
}

test("M4 PACT-002 & PACT-003: real slices/pact passes Stage 4 evaluateSeamBoundaryGate with 0 faults", async () => {
  const faults = await evaluateSeamBoundaryGate(
    {
      verifySeamManifest: pact.verifySeamManifestEndpoint,
      validateBoundaryPayload: pact.validateGlobePactBoundaryPayload,
    },
    "globe/src/slices/pact",
  );
  assert.deepEqual(faults, [], `Stage 4 Seam gate faults: ${JSON.stringify(faults)}`);
});

test("M4 PACT-001: RFC 8785 JCS canonicalization, hash-chained public truth ledger, pagination, and schema conformance", async () => {
  // RFC 8785 UTF-16 key ordering and -0 normalization
  assert.equal(pact.canonicalizeJsonRfc8785({ b: 1, a: -0, "\u20ac": "eur", "\u00e9": "e" }), '{"a":0,"b":1,"\u00e9":"e","\u20ac":"eur"}');
  assert.throws(() => pact.canonicalizeJsonRfc8785({ x: Number.NaN }), /non-finite/);

  const page1 = await pact.queryPublicTruthEndpoint({ jurisdiction: "INTL", limit: 2 });
  assert.equal(page1.items.length, 2);
  assert.ok(page1.total >= 5);
  assert.ok(page1.nextCursor && page1.nextCursor.length > 0);

  const page2 = await pact.queryPublicTruthEndpoint({ jurisdiction: "INTL", limit: 2, cursor: page1.nextCursor! });
  assert.equal(page2.items.length, 2);
  assert.notEqual(page2.items[0]!.id, page1.items[0]!.id);

  // Verify schema conformance on response and every item's recomputed RFC 8785 content_digest
  const validateTruthRes = pact.getCompiledPactSchema("public-truth-response");
  const validateCitationRes = pact.getCompiledPactSchema("citation-response");
  assert.ok(validateTruthRes && validateCitationRes);
  assert.equal(validateTruthRes(page1), true, JSON.stringify(validateTruthRes.errors));

  const citation = await pact.getPublicCitationEndpoint("bipm-si-brochure-9");
  assert.ok(citation);
  assert.equal(validateCitationRes(citation), true, JSON.stringify(validateCitationRes.errors));
  const { content_digest: expectedDigest, ...hashableBody } = citation.citation;
  assert.equal(pact.sha256JcsDigest(hashableBody), expectedDigest);
  assert.ok(citation.citation.prev_hash?.startsWith("sha256:"));

  // asOf historical cutoff excludes later items
  const pre2000 = await pact.queryPublicTruthEndpoint({ asOf: "1999-12-31", limit: 50 });
  assert.ok(pre2000.items.length >= 3);
  assert.ok(pre2000.items.every((item) => item.effective_at <= "1999-12-31"));

  assert.equal(await pact.getPublicCitationEndpoint("does-not-exist"), null);
});

test("M4 PACT-002 & PACT-003: Seam verifier rejects future skew, delegation chain, wrong scope/effect_class, revoked status, and nested private fields", async () => {
  const now = Date.UTC(2026, 11, 4, 2, 0, 0);
  const baseManifest = {
    seam_id: "seam_alpha_beta_01",
    local_loom_ref: "loom:org-alpha",
    local_fabric_ref: "fabric:project-a",
    remote_loom_ref: "loom:org-beta",
    remote_fabric_ref: "fabric:project-b",
    scope: ["citations.read"],
    status: "active",
    local_proof: makeFreshProof("local", "seam_alpha_beta_01", now),
    remote_proof: makeFreshProof("remote", "seam_alpha_beta_01", now),
  };

  // Future clock skew (> 5 minutes) -> 403
  const futureSkew = await pact.verifySeamManifestEndpoint(
    { ...baseManifest, local_proof: makeFreshProof("local", "seam_alpha_beta_01", now + 10 * 60_000) },
    now,
  );
  assert.equal(futureSkew.statusCode, 403);

  // Non-empty attestation_chain (v2.3 §17.11) -> 403
  const delegated = await pact.verifySeamManifestEndpoint(
    { ...baseManifest, local_proof: { ...baseManifest.local_proof, attestation_chain: [{ step: 1 }] } },
    now,
  );
  assert.equal(delegated.statusCode, 403);

  // Scope mismatch -> 403
  const wrongScope = await pact.verifySeamManifestEndpoint(
    { ...baseManifest, remote_proof: { ...baseManifest.remote_proof, scope: "pact.apply.seam:seam_other_99" } },
    now,
  );
  assert.equal(wrongScope.statusCode, 403);

  // Insufficient effect_class -> 403
  const weakEffect = await pact.verifySeamManifestEndpoint(
    { ...baseManifest, local_proof: { ...baseManifest.local_proof, effect_class: "internal-reversible" } },
    now,
  );
  assert.equal(weakEffect.statusCode, 403);

  // Placeholder "AAA..." payload_hash and tampered body -> 403 auth.payload_hash_mismatch (PGB-005)
  const placeholderHash = await pact.verifySeamManifestEndpoint(
    {
      ...baseManifest,
      local_proof: { ...baseManifest.local_proof, payload_hash: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" },
    },
    now,
  );
  assert.equal(placeholderHash.statusCode, 403);
  assert.equal("errors" in placeholderHash.body && placeholderHash.body.errors[0]?.code, "auth.payload_hash_mismatch");

  const tamperedBody = await pact.verifySeamManifestEndpoint(
    { ...baseManifest, scope: ["citations.read", "citations.write"] },
    now,
  );
  assert.equal(tamperedBody.statusCode, 403);
  assert.equal("errors" in tamperedBody.body && tamperedBody.body.errors[0]?.code, "auth.payload_hash_mismatch");

  // Revoked seam -> 403
  const revoked = await pact.verifySeamManifestEndpoint({ ...baseManifest, status: "revoked" }, now);
  assert.equal(revoked.statusCode, 403);

  // Synthetic PEM private-key marker inside proof metadata -> 400 rejectedPrivateData
  const syntheticPem = `${"-----"}BEGIN ${"PRIVATE KEY"}${"-----"}\nabc`;
  const pemCheck = pact.validateGlobePactBoundaryPayload("seam-verify-request", {
    ...baseManifest,
    local_proof: { ...baseManifest.local_proof, note: syntheticPem },
  });
  assert.equal(pemCheck.statusCode, 400);
  assert.equal(pemCheck.rejectedPrivateData, true);
});

test("M4 live HTTP routes: /api/v1/pact/truth, /api/v1/pact/citations/:id, and /api/v1/pact/seams/verify enforce schemas, status codes, and body limits", async () => {
  const server = createGlobeServer({ securityConfig: STAGE4_CSP_TEST_CONFIG });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;
    const validateTruthRes = pact.getCompiledPactSchema("public-truth-response")!;
    const validateCitationRes = pact.getCompiledPactSchema("citation-response")!;
    const validateSeamRes = pact.getCompiledPactSchema("seam-verify-response")!;

    // 1. GET /api/v1/pact/truth
    const truthRes = await fetch(`${base}/api/v1/pact/truth?jurisdiction=INTL&limit=20`);
    assert.equal(truthRes.status, 200);
    const truthBody = await truthRes.json();
    assert.equal(validateTruthRes(truthBody), true, JSON.stringify(validateTruthRes.errors));

    // Invalid limit (> 100) -> 400
    const badLimit = await fetch(`${base}/api/v1/pact/truth?limit=101`);
    assert.equal(badLimit.status, 400);

    // 2. GET /api/v1/pact/citations/:id (200 & 404)
    const citOk = await fetch(`${base}/api/v1/pact/citations/bipm-si-brochure-9`);
    assert.equal(citOk.status, 200);
    assert.equal(validateCitationRes(await citOk.json()), true);

    const cit404 = await fetch(`${base}/api/v1/pact/citations/unknown-id`);
    assert.equal(cit404.status, 404);

    // 3. POST /api/v1/pact/seams/verify (200, 400, 403, 413)
    const validSeam = {
      seam_id: "seam_alpha_beta_01",
      local_loom_ref: "loom:org-alpha",
      local_fabric_ref: "fabric:project-a",
      remote_loom_ref: "loom:org-beta",
      remote_fabric_ref: "fabric:project-b",
      scope: ["citations.read"],
      status: "active",
      local_proof: makeFreshProof("local"),
      remote_proof: makeFreshProof("remote"),
    };

    const verifyOk = await fetch(`${base}/api/v1/pact/seams/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(validSeam),
    });
    assert.equal(verifyOk.status, 200);
    assert.equal(validateSeamRes(await verifyOk.json()), true);

    const verifyPlaceholder = await fetch(`${base}/api/v1/pact/seams/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...validSeam,
        local_proof: { ...validSeam.local_proof, payload_hash: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" },
      }),
    });
    assert.equal(verifyPlaceholder.status, 403);
    assert.equal(validateSeamRes(await verifyPlaceholder.json()), true);

    const verifyWildcard = await fetch(`${base}/api/v1/pact/seams/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...validSeam, remote_fabric_ref: "*" }),
    });
    assert.equal(verifyWildcard.status, 400);
    assert.equal(validateSeamRes(await verifyWildcard.json()), true);

    const verifyExpired = await fetch(`${base}/api/v1/pact/seams/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...validSeam,
        local_proof: { ...validSeam.local_proof, asserted_at: "2020-01-01T00:00:00Z" },
      }),
    });
    assert.equal(verifyExpired.status, 403);
    assert.equal(validateSeamRes(await verifyExpired.json()), true);

    // Oversized body (> 64 KiB) -> 413 with Connection: close and clean keep-alive + server.close()
    const tooLarge = await fetch(`${base}/api/v1/pact/seams/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pad: "x".repeat(70_000) }),
    });
    assert.equal(tooLarge.status, 413);

    // Non-JSON Content-Type -> 415
    const badCt = await fetch(`${base}/api/v1/pact/seams/verify`, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify(validSeam),
    });
    assert.equal(badCt.status, 415);

    // Encoded CRLF/slash in citation id -> 400; leading-zero limit / duplicate params -> 400
    assert.equal((await fetch(`${base}/api/v1/pact/citations/%0abipm-si-brochure-9%0d`)).status, 400);
    assert.equal((await fetch(`${base}/api/v1/pact/citations/foo%2fbar`)).status, 400);
    assert.equal((await fetch(`${base}/api/v1/pact/truth?limit=001`)).status, 400);
    assert.equal((await fetch(`${base}/api/v1/pact/truth?limit=1&limit=2`)).status, 400);
    assert.equal((await fetch(`${base}/api/v1/pact/truth?asOf=0050-01-01`)).status, 200);

    // Keep-alive oversized POST does not poison next request on same agent or hang server.close()
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
    try {
      const status413 = await new Promise<number>((resolve) => {
        const req = http.request(
          {
            host: "127.0.0.1",
            port,
            path: "/api/v1/pact/seams/verify",
            method: "POST",
            agent,
            headers: { "Content-Type": "application/json", "Transfer-Encoding": "chunked" },
          },
          (res) => {
            res.resume();
            res.on("end", () => resolve(res.statusCode ?? 0));
          },
        );
        req.on("error", () => {
          // Socket teardown after 413 flush is expected for chunked oversized uploads.
        });
        req.write(JSON.stringify({ pad: "x".repeat(90_000) }));
        req.end();
      });
      assert.equal(status413, 413);

      const healthAfter = await new Promise<number>((resolve, reject) => {
        const req = http.get({ host: "127.0.0.1", port, path: "/healthz", agent }, (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode ?? 0));
        });
        req.on("error", reject);
      });
      assert.equal(healthAfter, 200);
    } finally {
      agent.destroy();
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
});

test("M4 regression: privacy scan blocks camelCase/kebab/.hman/prototype/DAG, schema lookup safe on toString, JCS honors toJSON, proofs enforce §25.7", async () => {
  const now = Date.UTC(2026, 11, 4, 2, 0, 0);
  const freshLocal = makeFreshProof("local", "seam_alpha_beta_01", now);
  const freshRemote = makeFreshProof("remote", "seam_alpha_beta_01", now);
  const baseManifest = {
    seam_id: "seam_alpha_beta_01",
    local_loom_ref: "loom:org-alpha",
    local_fabric_ref: "fabric:project-a",
    remote_loom_ref: "loom:org-beta",
    remote_fabric_ref: "fabric:project-b",
    scope: ["citations.read"],
    status: "active",
    local_proof: freshLocal,
    remote_proof: freshRemote,
  };

  // CamelCase, kebab-case, plural, .hman value, inherited prototype, Map/Set, exponential DAG
  for (const extra of [
    { privateFabricBody: "secret" },
    { hmanRecord: "ok" },
    { tenantSecret: "sk" },
    { apiKey: "k" },
    { "fabric-document": "doc" },
    { "access-token": "tok" },
    { secrets: "shh" },
    { note: "/users/alice/personal.hman" },
    { container: new Map([["a", "b"]]) },
  ]) {
    const check = pact.validateGlobePactBoundaryPayload("seam-verify-request", {
      ...baseManifest,
      local_proof: { ...freshLocal, ...extra },
    });
    assert.equal(check.statusCode, 400);
    assert.equal(check.rejectedPrivateData, true, JSON.stringify(extra));
  }

  const inheritedProof = Object.assign(Object.create({ private_fabric_body: "secret" }), freshLocal);
  assert.equal(pact.containsPrivateTenantData({ ...baseManifest, local_proof: inheritedProof }), true);

  let dag: Record<string, unknown> = { leaf: 1 };
  for (let i = 0; i < 20; i += 1) {
    dag = { a: dag, b: dag };
  }
  const t0 = Date.now();
  assert.equal(pact.containsPrivateTenantData(dag), true);
  assert.ok(Date.now() - t0 < 200, "DAG privacy scan exceeded bounded node budget");

  // Object.prototype lookup collision safe
  assert.equal(pact.getCompiledPactSchema("toString"), null);
  assert.equal(pact.getCompiledPactSchema("constructor"), null);
  assert.equal(pact.validateGlobePactBoundaryPayload("toString", {}).statusCode, 400);

  // Unconditional §25.7 guarded-apply binding + §17.6 alg/signature/voice threshold checks
  const { effect_class: _e, scope: _s, payload_hash: _p, ...unguardedProof } = freshLocal;
  assert.equal((await pact.verifySeamManifestEndpoint({ ...baseManifest, local_proof: unguardedProof }, now)).statusCode, 403);
  assert.equal((await pact.verifySeamManifestEndpoint({ ...baseManifest, local_proof: { ...freshLocal, signature: "" } }, now)).statusCode, 403);
  assert.equal((await pact.verifySeamManifestEndpoint({ ...baseManifest, local_proof: { ...freshLocal, alg: "com.evil.hmac" } }, now)).statusCode, 403);
  assert.equal(
    (
      await pact.verifySeamManifestEndpoint(
        {
          ...baseManifest,
          local_proof: {
            ...freshLocal,
            type: "voice-biometric",
            alg: "resemblyzer-v1",
            utterance_hash: "hash123",
            match: { alg: "resemblyzer-v1", alg_version: "1", score: 0.2, threshold: 0.9 },
          },
        },
        now,
      )
    ).statusCode,
    403,
  );

  // JCS toJSON (single invocation + indirect cycle guard) & non-plain object rejection
  assert.notEqual(pact.sha256JcsDigest({ t: new Date(1) }), pact.sha256JcsDigest({ t: new Date(2) }));
  assert.throws(() => pact.canonicalizeJsonRfc8785(new Map([["a", 1]])), /plain JSON objects/);
  const indirectCycle: { toJSON(): unknown } = {
    toJSON() {
      return { self: indirectCycle };
    },
  };
  assert.throws(() => pact.canonicalizeJsonRfc8785(indirectCycle), /circular references/);

  // Cursor canonicalization, huge nowMs, frozen ledger immutability
  assert.equal(pact.decodeTruthCursor("cur_eyJvIjoxfQ!!!"), null);
  assert.equal(pact.decodeTruthCursor(`cur_${Buffer.from('{"o":1e308}').toString("base64url")}`), null);
  assert.equal(pact.decodeTruthCursor(`cur_${Buffer.from('{"o":-0}').toString("base64url")}`), null);
  const frozenCit = await pact.getPublicCitationEndpoint("rfc-8785-jcs", 1e16);
  assert.ok(frozenCit && Object.isFrozen(frozenCit.citation));
});
