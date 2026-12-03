import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import { GLOBE_PACKAGE_ROOT, REPO_ROOT } from "../acceptance/gherkin-runner.js";

const addFormats = addFormatsModule as unknown as (ajv: Ajv2020) => void;

const V23_SCHEMAS_DIR = path.join(REPO_ROOT, "spec", "v2.3", "schemas");
const GLOBE_SCHEMAS_DIR = path.join(GLOBE_PACKAGE_ROOT, "schemas");

function createGlobeAjv(): Ajv2020 {
  // strictRequired: false matches ajv-cli's compilation of spec/v2.3/schemas/authorization-proof.json,
  // where conditional allOf/then subschemas reference properties declared at the parent schema root.
  const ajv = new Ajv2020({ strict: true, strictRequired: false, allErrors: true });
  addFormats(ajv);

  for (const fname of fs.readdirSync(V23_SCHEMAS_DIR).filter((f) => f.endsWith(".json")).sort()) {
    const schema = JSON.parse(fs.readFileSync(path.join(V23_SCHEMAS_DIR, fname), "utf8")) as Record<string, unknown>;
    ajv.addSchema(schema);
  }
  for (const fname of fs.readdirSync(GLOBE_SCHEMAS_DIR).filter((f) => f.endsWith(".json")).sort()) {
    const schema = JSON.parse(fs.readFileSync(path.join(GLOBE_SCHEMAS_DIR, fname), "utf8")) as Record<string, unknown>;
    ajv.addSchema(schema);
  }
  return ajv;
}

const VALID_SHA256 = "sha256:" + "a".repeat(64);

const VALID_TRUTH_ITEM = {
  id: "bipm-si-brochure-9",
  kind: "standard",
  title: "BIPM SI Brochure 9th Edition",
  jurisdiction: "INTL",
  epistemic_tier: "institutional",
  consensus_state: "verified",
  effective_at: "2019-05-20",
  z_depth: 0,
  authority_hq: { body: "BIPM", city: "Sevres", lon: 2.2206, lat: 48.8294 },
  prev_hash: null,
  content_digest: VALID_SHA256,
  source_url: "https://www.bipm.org/en/publications/si-brochure",
};

const VALID_AUTH_PROOF = {
  type: "fido2-assertion",
  principal_id: "did:web:human.example",
  credential_id: "cred-01",
  challenge_nonce: "nonce-123456",
  verifier_id: "did:web:globe.example",
  asserted_at: "2026-12-03T06:00:00Z",
  signature: "base64url-signature-placeholder",
  alg: "webauthn-es256",
  alg_version: "1",
};

test("All 7 globe/schemas/*.json compile strictly under JSON Schema 2020-12 with spec/v2.3 refs", () => {
  const ajv = createGlobeAjv();
  const globeSchemas = fs.readdirSync(GLOBE_SCHEMAS_DIR).filter((f) => f.endsWith(".json")).sort();
  assert.equal(globeSchemas.length, 7);

  for (const fname of globeSchemas) {
    const schema = JSON.parse(fs.readFileSync(path.join(GLOBE_SCHEMAS_DIR, fname), "utf8")) as { $id: string };
    const validate = ajv.getSchema(schema.$id);
    assert.ok(validate, `Failed to compile schema ${fname} (${schema.$id})`);
  }
});

test("public-truth-item, public-truth-response, and citation-response schemas validate canonical items and reject invalid dates/URLs/private fields", () => {
  const ajv = createGlobeAjv();
  const validateItem = ajv.getSchema("https://pact-spec.dev/schemas/globe/v1/public-truth-item.schema.json");
  const validateTruthRes = ajv.getSchema("https://pact-spec.dev/schemas/globe/v1/public-truth-response.schema.json");
  const validateCitation = ajv.getSchema("https://pact-spec.dev/schemas/globe/v1/citation-response.schema.json");
  assert.ok(validateItem && validateTruthRes && validateCitation);

  assert.equal(validateItem(VALID_TRUTH_ITEM), true, JSON.stringify(validateItem.errors));
  assert.equal(validateItem({ ...VALID_TRUTH_ITEM, source_url: "https://" }), false);
  assert.equal(validateItem({ ...VALID_TRUTH_ITEM, source_url: "javascript:alert(1)" }), false);
  assert.equal(validateItem({ ...VALID_TRUTH_ITEM, effective_at: "2026-99-99T99:99:99Z" }), false);
  assert.equal(validateItem({ ...VALID_TRUTH_ITEM, private_fabric_body: "secret" }), false);

  assert.equal(validateTruthRes({ items: [VALID_TRUTH_ITEM], nextCursor: "cur_2", total: 1 }), true);
  assert.equal(validateTruthRes({ items: [VALID_TRUTH_ITEM], nextCursor: "", total: 1 }), false);

  assert.equal(validateCitation({ citation: VALID_TRUTH_ITEM, retrieved_at: "2026-12-03T06:00:00Z" }), true);
  assert.equal(validateCitation({ citation: VALID_TRUTH_ITEM, retrieved_at: "not-a-date" }), false);
});

test("seam-verify-request and seam-verify-response schemas enforce non-wildcard refs, v2.3 proofs, and §A.1 error envelopes", () => {
  const ajv = createGlobeAjv();
  const validateReq = ajv.getSchema("https://pact-spec.dev/schemas/globe/v1/seam-verify-request.schema.json");
  const validateRes = ajv.getSchema("https://pact-spec.dev/schemas/globe/v1/seam-verify-response.schema.json");
  assert.ok(validateReq && validateRes);

  const validRequest = {
    seam_id: "seam_alpha_beta_01",
    local_loom_ref: "loom:org-alpha",
    local_fabric_ref: "fabric:project-a",
    remote_loom_ref: "loom:org-beta",
    remote_fabric_ref: "fabric:project-b",
    scope: ["citations.read"],
    status: "active",
    local_proof: VALID_AUTH_PROOF,
    remote_proof: VALID_AUTH_PROOF,
  };
  assert.equal(validateReq(validRequest), true, JSON.stringify(validateReq.errors));
  assert.equal(validateReq({ ...validRequest, remote_fabric_ref: "*" }), false);
  assert.equal(validateReq({ ...validRequest, private_fabric_document: "confidential" }), false);
  const { verifier_id: _omitted, ...invalidProof } = VALID_AUTH_PROOF;
  assert.equal(validateReq({ ...validRequest, local_proof: invalidProof }), false);

  assert.equal(
    validateRes({
      verified: true,
      seam_id: "seam_alpha_beta_01",
      local_loom_ref: "loom:org-alpha",
      local_fabric_ref: "fabric:project-a",
      remote_loom_ref: "loom:org-beta",
      remote_fabric_ref: "fabric:project-b",
      verified_at: "2026-12-03T06:00:00Z",
    }),
    true,
  );
  assert.equal(
    validateRes({
      verified: true,
      seam_id: "seam_alpha_beta_01",
      local_loom_ref: "loom:org-alpha",
      local_fabric_ref: "fabric:project-a",
      remote_loom_ref: "loom:org-beta",
      remote_fabric_ref: "*",
      verified_at: "2026-12-03T06:00:00Z",
    }),
    false,
  );
  assert.equal(
    validateRes({ errors: [{ code: "auth.unauthorized", description: "Missing proof" }] }),
    true,
  );
});

test("embed-postmessage ($defs/inbound vs $defs/outbound) and telemetry-envelope schemas enforce strict invariants", () => {
  const ajv = createGlobeAjv();
  const validateInbound = ajv.getSchema("https://pact-spec.dev/schemas/globe/v1/embed-postmessage.schema.json#/$defs/inbound");
  const validateOutbound = ajv.getSchema("https://pact-spec.dev/schemas/globe/v1/embed-postmessage.schema.json#/$defs/outbound");
  const validateTelemetry = ajv.getSchema("https://pact-spec.dev/schemas/globe/v1/telemetry-envelope.schema.json");
  assert.ok(validateInbound && validateOutbound && validateTelemetry);

  assert.equal(validateInbound({ type: "flyTo", lon: 151.2, lat: -33.86, zoom: 10 }), true);
  assert.equal(validateInbound({ type: "setLayers", layers: ["epistemic", "aviation"] }), true);
  assert.equal(validateInbound({ type: "ready", version: "1.0" }), false);
  assert.equal(validateOutbound({ type: "ready", version: "1.0" }), true);
  assert.equal(validateOutbound({ type: "flyTo", lon: 151.2, lat: -33.86, zoom: 10 }), false);

  assert.equal(
    validateTelemetry({
      mode: "degraded",
      source: "public-aviation-cache",
      fetchedAt: "2026-12-03T06:00:00Z",
      staleReason: "upstream 503",
      items: [],
    }),
    true,
  );
  assert.equal(
    validateTelemetry({
      mode: "degraded",
      source: "public-aviation-cache",
      fetchedAt: "2026-12-03T06:00:00Z",
      items: [],
    }),
    false,
  );
  assert.equal(
    validateTelemetry({
      mode: "live",
      source: "public-aviation-live",
      fetchedAt: "2026-12-03T06:00:00Z",
      staleReason: "should not be set on live",
      items: [],
    }),
    false,
  );
});
