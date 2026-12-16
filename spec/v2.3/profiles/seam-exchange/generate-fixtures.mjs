#!/usr/bin/env node
/**
 * Deterministic conformance fixture generator and --check drift verifier for
 * PACT v2.3 Seam Exchange (pact.seam-exchange/v0.1).
 *
 * Usage:
 *   node generate-fixtures.mjs             # Write fixtures using committed test keys
 *   node generate-fixtures.mjs --check     # Verify 0 drift + real 4,627-byte ML-DSA-87 & 64-byte ES256 sigs
 *   node generate-fixtures.mjs --regen-keys # Regenerate test-keys.json & test-private-keys.json + fixtures
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ES256_SIG_B64U_LEN,
  ES256_SIG_BYTES,
  ML_DSA_87_SIG_B64U_LEN,
  ML_DSA_87_SIG_BYTES,
  computeExtractDigest,
  decodeStrictBase64Url,
  generateKeyPairEntry,
  signEnvelope,
  verifyEnvelopeSignature,
} from './seam-crypto.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEST_KEYS_PATH = path.join(__dirname, 'test-keys.json');
const TEST_PRIVATE_KEYS_PATH = path.join(__dirname, 'test-private-keys.json');
const FIXTURES_DIR = path.join(__dirname, 'fixtures');

const BASE_NOW_ISO = '2026-12-16T00:00:00Z';
const BASE_NOW_MS = Date.parse(BASE_NOW_ISO);
const MS_PER_DAY = 86_400_000;

function isoOffsetMs(offsetMs) {
  return new Date(BASE_NOW_MS + offsetMs).toISOString().replace('.000Z', 'Z');
}

function deterministicNonce(tag) {
  // Exact 16-byte (128-bit) collision-free deterministic test nonce -> 22 unpadded base64url chars
  return crypto
    .createHash('sha256')
    .update(`pact-seam-exchange-v0.1-nonce:${tag}`, 'utf8')
    .digest()
    .subarray(0, 16)
    .toString('base64url');
}

function makeSigBase({
  keyEntry,
  hashAlg = 'sha256',
  correlationId,
  nonceTag,
  issuedOffsetMs = 0,
  ttlSeconds = 300,
}) {
  return {
    alg: keyEntry.alg,
    key_id: keyEntry.kid,
    hash_alg: hashAlg,
    correlation_id: correlationId,
    nonce: deterministicNonce(nonceTag),
    issued_at: isoOffsetMs(issuedOffsetMs),
    expires_at: isoOffsetMs(issuedOffsetMs + ttlSeconds * 1000),
  };
}

function ensureKeys(regenKeys) {
  if (!regenKeys && fs.existsSync(TEST_KEYS_PATH) && fs.existsSync(TEST_PRIVATE_KEYS_PATH)) {
    const pubDoc = JSON.parse(fs.readFileSync(TEST_KEYS_PATH, 'utf8'));
    const privDoc = JSON.parse(fs.readFileSync(TEST_PRIVATE_KEYS_PATH, 'utf8'));
    return { pubDoc, privDoc };
  }

  const alphaMldsa = generateKeyPairEntry({
    kid: 'fabric-alpha#mldsa87-1',
    fabric_id: 'fabric-alpha',
    alg: 'ML-DSA-87',
  });
  const alphaEs256 = generateKeyPairEntry({
    kid: 'fabric-alpha#es256-1',
    fabric_id: 'fabric-alpha',
    alg: 'ES256',
  });
  const betaMldsa = generateKeyPairEntry({
    kid: 'fabric-beta#mldsa87-1',
    fabric_id: 'fabric-beta',
    alg: 'ML-DSA-87',
  });
  const betaEs256 = generateKeyPairEntry({
    kid: 'fabric-beta#es256-1',
    fabric_id: 'fabric-beta',
    alg: 'ES256',
  });
  const unpinnedMldsa = generateKeyPairEntry({
    kid: 'fabric-unpinned#mldsa87-1',
    fabric_id: 'fabric-unpinned',
    alg: 'ML-DSA-87',
  });
  const unpinnedEs256 = generateKeyPairEntry({
    kid: 'fabric-unpinned#es256-1',
    fabric_id: 'fabric-unpinned',
    alg: 'ES256',
  });

  const pubDoc = {
    warning: 'TEST-ONLY — NEVER USE IN PRODUCTION. PACT v2.3 Seam Exchange conformance public keys.',
    profile: 'pact.seam-exchange/v0.1',
    keys: [
      alphaMldsa.publicEntry,
      alphaEs256.publicEntry,
      betaMldsa.publicEntry,
      betaEs256.publicEntry,
    ],
    unpinned_keys: [
      unpinnedMldsa.publicEntry,
      unpinnedEs256.publicEntry,
    ],
  };

  const privDoc = {
    warning: 'TEST-ONLY — NEVER USE IN PRODUCTION. Private test keys solely for PACT v2.3 conformance fixtures.',
    profile: 'pact.seam-exchange/v0.1',
    private_keys: {
      'fabric-alpha#mldsa87-1': alphaMldsa.privateEntry,
      'fabric-alpha#es256-1': alphaEs256.privateEntry,
      'fabric-beta#mldsa87-1': betaMldsa.privateEntry,
      'fabric-beta#es256-1': betaEs256.privateEntry,
      'fabric-unpinned#mldsa87-1': unpinnedMldsa.privateEntry,
      'fabric-unpinned#es256-1': unpinnedEs256.privateEntry,
    },
  };

  fs.writeFileSync(TEST_KEYS_PATH, `${JSON.stringify(pubDoc, null, 2)}\n`, 'utf8');
  fs.writeFileSync(TEST_PRIVATE_KEYS_PATH, `${JSON.stringify(privDoc, null, 2)}\n`, 'utf8');
  return { pubDoc, privDoc };
}

function buildAllFixtures(privDoc) {
  const k = privDoc.private_keys;
  const alphaPq = k['fabric-alpha#mldsa87-1'];
  const alphaEc = k['fabric-alpha#es256-1'];
  const betaPq = k['fabric-beta#mldsa87-1'];
  const betaEc = k['fabric-beta#es256-1'];
  const unpinnedPq = k['fabric-unpinned#mldsa87-1'];

  // 01: Positive lifecycle fixtures
  const f01 = {
    profile: 'pact.seam-exchange/v0.1',
    suite: '01-seam-lifecycle',
    description: 'Positive Seam lifecycle envelopes: propose (default 90d, min 1d, max 366d), approve (ML-DSA-87 & ES256), and revoke.',
    eval_now: BASE_NOW_ISO,
    cases: [
      {
        id: 'propose_default_90d_mldsa87',
        endpoint: '/api/pact/v2.3/seams/propose',
        schema: 'seam-lifecycle.json',
        expected_http_status: 201,
        sig_mode: 'valid',
        payload: signEnvelope(
          {
            message_type: 'seam.propose',
            seam_id: 'seam-001',
            local_fabric_id: 'fabric-alpha',
            remote_loom_ref: 'https://loom-beta.example.test',
            remote_fabric_ref: 'fabric-beta',
            scope: {
              topics: ['compliance-summary', 'schedule-milestones'],
              max_extract_bytes: 65536,
            },
            term_days: 90,
            seam_expires_at: isoOffsetMs(90 * MS_PER_DAY),
            signature: makeSigBase({
              keyEntry: alphaPq,
              correlationId: 'corr-seam-001-propose',
              nonceTag: '01-prop-90d',
            }),
          },
          alphaPq,
        ),
      },
      {
        id: 'propose_min_1d_mldsa87',
        endpoint: '/api/pact/v2.3/seams/propose',
        schema: 'seam-lifecycle.json',
        expected_http_status: 201,
        sig_mode: 'valid',
        payload: signEnvelope(
          {
            message_type: 'seam.propose',
            seam_id: 'seam-002',
            local_fabric_id: 'fabric-alpha',
            remote_loom_ref: 'https://loom-beta.example.test',
            remote_fabric_ref: 'fabric-beta',
            scope: { topics: ['single-day-audit'] },
            term_days: 1,
            seam_expires_at: isoOffsetMs(1 * MS_PER_DAY),
            signature: makeSigBase({
              keyEntry: alphaPq,
              correlationId: 'corr-seam-002-propose',
              nonceTag: '01-prop-1d',
            }),
          },
          alphaPq,
        ),
      },
      {
        id: 'propose_max_366d_es256',
        endpoint: '/api/pact/v2.3/seams/propose',
        schema: 'seam-lifecycle.json',
        expected_http_status: 201,
        sig_mode: 'valid',
        payload: signEnvelope(
          {
            message_type: 'seam.propose',
            seam_id: 'seam-003',
            local_fabric_id: 'fabric-alpha',
            remote_loom_ref: 'https://loom-beta.example.test',
            remote_fabric_ref: 'fabric-beta',
            scope: { topics: ['leap-year-mandate'] },
            term_days: 366,
            seam_expires_at: isoOffsetMs(366 * MS_PER_DAY),
            signature: makeSigBase({
              keyEntry: alphaEc,
              correlationId: 'corr-seam-003-propose',
              nonceTag: '01-prop-366d',
            }),
          },
          alphaEc,
        ),
      },
      {
        id: 'approve_mldsa87',
        endpoint: '/api/pact/v2.3/seams/seam-001/approve',
        schema: 'seam-lifecycle.json',
        expected_http_status: 200,
        sig_mode: 'valid',
        payload: signEnvelope(
          {
            message_type: 'seam.approve',
            seam_id: 'seam-001',
            approved_at: isoOffsetMs(1000),
            signature: makeSigBase({
              keyEntry: betaPq,
              correlationId: 'corr-seam-001-approve',
              nonceTag: '01-appr-pq',
            }),
          },
          betaPq,
        ),
      },
      {
        id: 'approve_es256',
        endpoint: '/api/pact/v2.3/seams/seam-003/approve',
        schema: 'seam-lifecycle.json',
        expected_http_status: 200,
        sig_mode: 'valid',
        payload: signEnvelope(
          {
            message_type: 'seam.approve',
            seam_id: 'seam-003',
            approved_at: isoOffsetMs(2000),
            signature: makeSigBase({
              keyEntry: betaEc,
              correlationId: 'corr-seam-003-approve',
              nonceTag: '01-appr-ec',
            }),
          },
          betaEc,
        ),
      },
      {
        id: 'revoke_mldsa87',
        endpoint: '/api/pact/v2.3/seams/seam-003/revoke',
        schema: 'seam-lifecycle.json',
        expected_http_status: 200,
        sig_mode: 'valid',
        payload: signEnvelope(
          {
            message_type: 'seam.revoke',
            seam_id: 'seam-003',
            revoked_at: isoOffsetMs(3000),
            signature: makeSigBase({
              keyEntry: alphaPq,
              correlationId: 'corr-seam-003-revoke',
              nonceTag: '01-revk-pq',
            }),
          },
          alphaPq,
        ),
      },
    ],
  };

  // 02: Positive query fixtures
  const f02 = {
    profile: 'pact.seam-exchange/v0.1',
    suite: '02-seam-query',
    description: 'Positive seam.query envelopes signed with ML-DSA-87 (4,627 bytes) and ES256 (64 bytes).',
    eval_now: BASE_NOW_ISO,
    cases: [
      {
        id: 'query_mldsa87',
        endpoint: '/api/pact/v2.3/seams/seam-001/queries',
        schema: 'seam-query.json',
        expected_http_status: 201,
        sig_mode: 'valid',
        payload: signEnvelope(
          {
            message_type: 'seam.query',
            seam_id: 'seam-001',
            query_id: 'query-001',
            query_body: 'Provide the current approved milestone completion summary for Q4.',
            signature: makeSigBase({
              keyEntry: alphaPq,
              correlationId: 'corr-query-001',
              nonceTag: '02-qry-pq',
            }),
          },
          alphaPq,
        ),
      },
      {
        id: 'query_es256',
        endpoint: '/api/pact/v2.3/seams/seam-001/queries',
        schema: 'seam-query.json',
        expected_http_status: 201,
        sig_mode: 'valid',
        payload: signEnvelope(
          {
            message_type: 'seam.query',
            seam_id: 'seam-001',
            query_id: 'query-002',
            query_body: 'Confirm whether site environmental clearance conditions are satisfied.',
            signature: makeSigBase({
              keyEntry: alphaEc,
              correlationId: 'corr-query-002',
              nonceTag: '02-qry-ec',
            }),
          },
          alphaEc,
        ),
      },
    ],
  };

  // 03: Positive extract release (ML-DSA-87, exact 8 top-level keys, 4,627-byte signature)
  const extractTextPq = 'Approved Q4 milestone summary: Stage 2 structural inspection completed on 2026-12-10 with zero open non-conformances.';
  const f03 = {
    profile: 'pact.seam-exchange/v0.1',
    suite: '03-seam-extract-release-mldsa87',
    description: 'Strictly closed 8-field HELD extract release signed with real 4,627-byte ML-DSA-87 (FIPS 204) signature.',
    eval_now: BASE_NOW_ISO,
    cases: [
      {
        id: 'extract_release_mldsa87_held',
        endpoint: '/api/pact/v2.3/seams/seam-001/queries/query-001/extract-release',
        schema: 'seam-extract-release.json',
        expected_http_status: 200,
        expected_sig_bytes: ML_DSA_87_SIG_BYTES,
        expected_sig_b64u_len: ML_DSA_87_SIG_B64U_LEN,
        sig_mode: 'valid',
        payload: signEnvelope(
          {
            seam_id: 'seam-001',
            query_id: 'query-001',
            extract_text: extractTextPq,
            digest: computeExtractDigest(extractTextPq, 'sha256'),
            hash_alg: 'sha256',
            released_at: isoOffsetMs(5000),
            verdict: 'HELD',
            signature: makeSigBase({
              keyEntry: betaPq,
              hashAlg: 'sha256',
              correlationId: 'corr-extract-001',
              nonceTag: '03-ext-pq',
            }),
          },
          betaPq,
        ),
      },
    ],
  };

  // 04: Positive extract release (ES256, exact 8 top-level keys, 64-byte P1363 signature)
  const extractTextEc = 'Environmental clearance conditions 4.1 through 4.4 verified satisfied as of 2026-12-12.';
  const f04 = {
    profile: 'pact.seam-exchange/v0.1',
    suite: '04-seam-extract-release-es256',
    description: 'Strictly closed 8-field HELD extract release signed with transitional ES256 (64-byte IEEE P1363).',
    eval_now: BASE_NOW_ISO,
    cases: [
      {
        id: 'extract_release_es256_held',
        endpoint: '/api/pact/v2.3/seams/seam-001/queries/query-002/extract-release',
        schema: 'seam-extract-release.json',
        expected_http_status: 200,
        expected_sig_bytes: ES256_SIG_BYTES,
        expected_sig_b64u_len: ES256_SIG_B64U_LEN,
        sig_mode: 'valid',
        payload: signEnvelope(
          {
            seam_id: 'seam-001',
            query_id: 'query-002',
            extract_text: extractTextEc,
            digest: computeExtractDigest(extractTextEc, 'sha384'),
            hash_alg: 'sha384',
            released_at: isoOffsetMs(6000),
            verdict: 'HELD',
            signature: makeSigBase({
              keyEntry: betaEc,
              hashAlg: 'sha384',
              correlationId: 'corr-extract-002',
              nonceTag: '04-ext-ec',
            }),
          },
          betaEc,
        ),
      },
    ],
  };

  // 05: Positive gap receipt (zero extract payload)
  const f05 = {
    profile: 'pact.seam-exchange/v0.1',
    suite: '05-seam-gap-receipt',
    description: 'Signed gap receipts carrying zero extract payload (ML-DSA-87 and ES256).',
    eval_now: BASE_NOW_ISO,
    cases: [
      {
        id: 'gap_receipt_mldsa87',
        endpoint: '/api/pact/v2.3/seams/seam-001/queries/query-003/gap-receipt',
        schema: 'seam-gap-receipt.json',
        expected_http_status: 200,
        sig_mode: 'valid',
        payload: signEnvelope(
          {
            seam_id: 'seam-001',
            query_id: 'query-003',
            reason: 'Requested geotechnical test certificate has not yet been approved for release.',
            recorded_at: isoOffsetMs(7000),
            signature: makeSigBase({
              keyEntry: betaPq,
              correlationId: 'corr-gap-003',
              nonceTag: '05-gap-pq',
            }),
          },
          betaPq,
        ),
      },
      {
        id: 'gap_receipt_es256',
        endpoint: '/api/pact/v2.3/seams/seam-001/queries/query-004/gap-receipt',
        schema: 'seam-gap-receipt.json',
        expected_http_status: 200,
        sig_mode: 'valid',
        payload: signEnvelope(
          {
            seam_id: 'seam-001',
            query_id: 'query-004',
            reason: 'Out of approved Seam scope.',
            recorded_at: isoOffsetMs(8000),
            signature: makeSigBase({
              keyEntry: betaEc,
              correlationId: 'corr-gap-004',
              nonceTag: '05-gap-ec',
            }),
          },
          betaEc,
        ),
      },
    ],
  };

  // 06: Positive variation-opened (status: "variation_opened" only)
  const f06 = {
    profile: 'pact.seam-exchange/v0.1',
    suite: '06-seam-variation-opened',
    description: 'Signed variation-opened notices exposing strictly status === "variation_opened" with zero internal details.',
    eval_now: BASE_NOW_ISO,
    cases: [
      {
        id: 'variation_opened_mldsa87',
        endpoint: '/api/pact/v2.3/seams/seam-001/queries/query-005/variation-opened',
        schema: 'seam-variation-opened.json',
        expected_http_status: 200,
        sig_mode: 'valid',
        payload: signEnvelope(
          {
            seam_id: 'seam-001',
            query_id: 'query-005',
            status: 'variation_opened',
            signature: makeSigBase({
              keyEntry: betaPq,
              correlationId: 'corr-var-005',
              nonceTag: '06-var-pq',
            }),
          },
          betaPq,
        ),
      },
      {
        id: 'variation_opened_es256',
        endpoint: '/api/pact/v2.3/seams/seam-001/queries/query-006/variation-opened',
        schema: 'seam-variation-opened.json',
        expected_http_status: 200,
        sig_mode: 'valid',
        payload: signEnvelope(
          {
            seam_id: 'seam-001',
            query_id: 'query-006',
            status: 'variation_opened',
            signature: makeSigBase({
              keyEntry: betaEc,
              correlationId: 'corr-var-006',
              nonceTag: '06-var-ec',
            }),
          },
          betaEc,
        ),
      },
    ],
  };

  // 07: Negative crypto and envelope cases
  const tamperedQuery = signEnvelope(
    {
      message_type: 'seam.query',
      seam_id: 'seam-001',
      query_id: 'query-tamper-1',
      query_body: 'Confirm baseline budget ceiling of 100 units.',
      signature: makeSigBase({
        keyEntry: alphaPq,
        correlationId: 'corr-neg-tamper-1',
        nonceTag: '07-tamp-pq',
      }),
    },
    alphaPq,
  );
  // Flip exactly 1 character in signed payload after signing
  tamperedQuery.query_body = 'Confirm baseline budget ceiling of 900 units.';

  const tamperedExtract = signEnvelope(
    {
      seam_id: 'seam-001',
      query_id: 'query-tamper-2',
      extract_text: extractTextPq,
      digest: computeExtractDigest(extractTextPq, 'sha256'),
      hash_alg: 'sha256',
      released_at: isoOffsetMs(5000),
      verdict: 'HELD',
      signature: makeSigBase({
        keyEntry: betaPq,
        correlationId: 'corr-neg-tamper-2',
        nonceTag: '07-tamp-ext',
      }),
    },
    betaPq,
  );
  // Flip 1 character in released_at so schema & digest remain valid while JCS signature fails
  tamperedExtract.released_at = isoOffsetMs(6000);

  const algNoneBase = signEnvelope(
    {
      message_type: 'seam.query',
      seam_id: 'seam-001',
      query_id: 'query-alg-none',
      query_body: 'Test disallowed alg none.',
      signature: makeSigBase({
        keyEntry: alphaEc,
        correlationId: 'corr-neg-alg-none',
        nonceTag: '07-alg-none',
      }),
    },
    alphaEc,
  );
  algNoneBase.signature.alg = 'none';

  const algHs256Base = structuredClone(algNoneBase);
  algHs256Base.query_id = 'query-alg-hs256';
  algHs256Base.signature.alg = 'HS256';
  algHs256Base.signature.nonce = deterministicNonce('07-alg-hs256');

  const algEdDsaBase = structuredClone(algNoneBase);
  algEdDsaBase.query_id = 'query-alg-eddsa';
  algEdDsaBase.signature.alg = 'EdDSA';
  algEdDsaBase.signature.nonce = deterministicNonce('07-alg-eddsa');

  const unpinnedQuery = signEnvelope(
    {
      message_type: 'seam.query',
      seam_id: 'seam-001',
      query_id: 'query-unpinned',
      query_body: 'Signed by a real ML-DSA-87 key that is NOT pinned in peer JWKS.',
      signature: makeSigBase({
        keyEntry: unpinnedPq,
        correlationId: 'corr-neg-unpinned',
        nonceTag: '07-unpinned',
      }),
    },
    unpinnedPq,
  );

  const extraFieldExtract = signEnvelope(
    {
      seam_id: 'seam-001',
      query_id: 'query-extra-field',
      extract_text: extractTextPq,
      digest: computeExtractDigest(extractTextPq, 'sha256'),
      hash_alg: 'sha256',
      released_at: isoOffsetMs(5000),
      verdict: 'HELD',
      source_blob_id: 'blob-internal-001',
      signature: makeSigBase({
        keyEntry: betaPq,
        correlationId: 'corr-neg-extra',
        nonceTag: '07-extra-fld',
      }),
    },
    betaPq,
  );

  const reason501Gap = signEnvelope(
    {
      seam_id: 'seam-001',
      query_id: 'query-reason-501',
      reason: 'A'.repeat(501),
      recorded_at: isoOffsetMs(7000),
      signature: makeSigBase({
        keyEntry: betaPq,
        correlationId: 'corr-neg-501',
        nonceTag: '07-rsn-501',
      }),
    },
    betaPq,
  );

  const digestMismatchExtract = signEnvelope(
    {
      seam_id: 'seam-001',
      query_id: 'query-bad-digest',
      extract_text: extractTextPq,
      digest: '0'.repeat(64),
      hash_alg: 'sha256',
      released_at: isoOffsetMs(5000),
      verdict: 'HELD',
      signature: makeSigBase({
        keyEntry: betaPq,
        correlationId: 'corr-neg-digest',
        nonceTag: '07-bad-dig',
      }),
    },
    betaPq,
  );

  const f07 = {
    profile: 'pact.seam-exchange/v0.1',
    suite: '07-negative-crypto-and-envelope',
    description: 'Negative cryptographic, algorithm allow-list, key pinning, closed-schema, length-cap, and digest-mismatch fixtures.',
    eval_now: BASE_NOW_ISO,
    cases: [
      {
        id: 'tampered_1char_query_mldsa87',
        endpoint: '/api/pact/v2.3/seams/seam-001/queries',
        schema: 'seam-query.json',
        schema_valid: true,
        expected_code: 'envelope_signature_invalid',
        expected_http_status: 401,
        sig_mode: 'tampered',
        payload: tamperedQuery,
      },
      {
        id: 'tampered_1char_extract_mldsa87',
        endpoint: '/api/pact/v2.3/seams/seam-001/queries/query-tamper-2/extract-release',
        schema: 'seam-extract-release.json',
        schema_valid: true,
        expected_code: 'envelope_signature_invalid',
        expected_http_status: 401,
        sig_mode: 'tampered',
        payload: tamperedExtract,
      },
      {
        id: 'alg_none_rejected',
        endpoint: '/api/pact/v2.3/seams/seam-001/queries',
        schema: 'seam-query.json',
        schema_valid: false,
        expected_code: 'envelope_malformed',
        expected_http_status: 400,
        sig_mode: 'disallowed_alg',
        payload: algNoneBase,
      },
      {
        id: 'alg_hs256_rejected',
        endpoint: '/api/pact/v2.3/seams/seam-001/queries',
        schema: 'seam-query.json',
        schema_valid: false,
        expected_code: 'envelope_malformed',
        expected_http_status: 400,
        sig_mode: 'disallowed_alg',
        payload: algHs256Base,
      },
      {
        id: 'alg_eddsa_rejected',
        endpoint: '/api/pact/v2.3/seams/seam-001/queries',
        schema: 'seam-query.json',
        schema_valid: false,
        expected_code: 'envelope_malformed',
        expected_http_status: 400,
        sig_mode: 'disallowed_alg',
        payload: algEdDsaBase,
      },
      {
        id: 'unpinned_key_mldsa87',
        endpoint: '/api/pact/v2.3/seams/seam-001/queries',
        schema: 'seam-query.json',
        schema_valid: true,
        expected_code: 'envelope_key_mismatch',
        expected_http_status: 403,
        sig_mode: 'valid_unpinned',
        payload: unpinnedQuery,
      },
      {
        id: 'extract_extra_undeclared_field',
        endpoint: '/api/pact/v2.3/seams/seam-001/queries/query-extra-field/extract-release',
        schema: 'seam-extract-release.json',
        schema_valid: false,
        expected_code: 'envelope_malformed',
        expected_http_status: 400,
        sig_mode: 'valid',
        payload: extraFieldExtract,
      },
      {
        id: 'gap_reason_501_chars',
        endpoint: '/api/pact/v2.3/seams/seam-001/queries/query-reason-501/gap-receipt',
        schema: 'seam-gap-receipt.json',
        schema_valid: false,
        expected_code: 'envelope_malformed',
        expected_http_status: 400,
        sig_mode: 'valid',
        payload: reason501Gap,
      },
      {
        id: 'extract_digest_mismatch',
        endpoint: '/api/pact/v2.3/seams/seam-001/queries/query-bad-digest/extract-release',
        schema: 'seam-extract-release.json',
        schema_valid: true,
        expected_code: 'envelope_malformed',
        expected_http_status: 400,
        sig_mode: 'valid',
        payload: digestMismatchExtract,
      },
    ],
  };

  // 08: Negative replay and per-message expiry cases
  const replayQuery = signEnvelope(
    {
      message_type: 'seam.query',
      seam_id: 'seam-001',
      query_id: 'query-replay-1',
      query_body: 'Valid query whose nonce is replayed on a second submission.',
      signature: makeSigBase({
        keyEntry: alphaPq,
        correlationId: 'corr-neg-replay',
        nonceTag: '08-replay-1',
      }),
    },
    alphaPq,
  );

  const expired1sQuery = signEnvelope(
    {
      message_type: 'seam.query',
      seam_id: 'seam-001',
      query_id: 'query-expired-1s',
      query_body: 'Validly signed query evaluated 1 second after signature.expires_at.',
      signature: makeSigBase({
        keyEntry: alphaPq,
        correlationId: 'corr-neg-exp1s',
        nonceTag: '08-exp-1s',
        issuedOffsetMs: 0,
        ttlSeconds: 300,
      }),
    },
    alphaPq,
  );

  const ttlOver300sQuery = signEnvelope(
    {
      message_type: 'seam.query',
      seam_id: 'seam-001',
      query_id: 'query-ttl-301s',
      query_body: 'Query whose per-message replay TTL exceeds 300 seconds.',
      signature: makeSigBase({
        keyEntry: alphaPq,
        correlationId: 'corr-neg-ttl301',
        nonceTag: '08-ttl-301',
        issuedOffsetMs: 0,
        ttlSeconds: 301,
      }),
    },
    alphaPq,
  );

  const shortNonceQuery = signEnvelope(
    {
      message_type: 'seam.query',
      seam_id: 'seam-001',
      query_id: 'query-short-nonce',
      query_body: 'Query with a 12-byte (96-bit) nonce below the 128-bit minimum.',
      signature: {
        ...makeSigBase({
          keyEntry: alphaPq,
          correlationId: 'corr-neg-shortnonce',
          nonceTag: '08-short',
        }),
        nonce: Buffer.from('123456789012', 'utf8').toString('base64url'), // 12 bytes = 16 base64url chars
      },
    },
    alphaPq,
  );

  const f08 = {
    profile: 'pact.seam-exchange/v0.1',
    suite: '08-negative-replay-and-expiry',
    description: 'Negative per-message replay protection and TTL expiry fixtures (Horizon 2).',
    eval_now: BASE_NOW_ISO,
    cases: [
      {
        id: 'duplicate_nonce_replayed',
        endpoint: '/api/pact/v2.3/seams/seam-001/queries',
        schema: 'seam-query.json',
        schema_valid: true,
        replay_twice: true,
        expected_first_http_status: 201,
        expected_code: 'pact_replayed',
        expected_http_status: 409,
        eval_now: BASE_NOW_ISO,
        sig_mode: 'valid',
        payload: replayQuery,
      },
      {
        id: 'message_expired_1s',
        endpoint: '/api/pact/v2.3/seams/seam-001/queries',
        schema: 'seam-query.json',
        schema_valid: true,
        expected_code: 'pact_expired',
        expected_http_status: 401,
        eval_now: isoOffsetMs(301_000),
        sig_mode: 'valid',
        payload: expired1sQuery,
      },
      {
        id: 'message_ttl_over_300s',
        endpoint: '/api/pact/v2.3/seams/seam-001/queries',
        schema: 'seam-query.json',
        schema_valid: true,
        expected_code: 'envelope_malformed',
        expected_http_status: 400,
        eval_now: BASE_NOW_ISO,
        sig_mode: 'valid',
        payload: ttlOver300sQuery,
      },
      {
        id: 'nonce_under_128_bits',
        endpoint: '/api/pact/v2.3/seams/seam-001/queries',
        schema: 'seam-query.json',
        schema_valid: false,
        expected_code: 'envelope_malformed',
        expected_http_status: 400,
        eval_now: BASE_NOW_ISO,
        sig_mode: 'valid',
        payload: shortNonceQuery,
      },
    ],
  };

  // 09: Negative lifecycle, gate, residency, and configuration cases
  const verdictLooseExtract = signEnvelope(
    {
      seam_id: 'seam-001',
      query_id: 'query-loose-1',
      extract_text: extractTextPq,
      digest: computeExtractDigest(extractTextPq, 'sha256'),
      hash_alg: 'sha256',
      released_at: isoOffsetMs(5000),
      verdict: 'LOOSE',
      signature: makeSigBase({
        keyEntry: betaPq,
        correlationId: 'corr-neg-loose',
        nonceTag: '09-loose',
      }),
    },
    betaPq,
  );

  const term0Propose = signEnvelope(
    {
      message_type: 'seam.propose',
      seam_id: 'seam-term-0',
      local_fabric_id: 'fabric-alpha',
      remote_loom_ref: 'https://loom-beta.example.test',
      remote_fabric_ref: 'fabric-beta',
      scope: { topics: ['invalid-zero-term'] },
      term_days: 0,
      seam_expires_at: isoOffsetMs(0),
      signature: makeSigBase({
        keyEntry: alphaPq,
        correlationId: 'corr-neg-term0',
        nonceTag: '09-term-0',
      }),
    },
    alphaPq,
  );

  const term367Propose = signEnvelope(
    {
      message_type: 'seam.propose',
      seam_id: 'seam-term-367',
      local_fabric_id: 'fabric-alpha',
      remote_loom_ref: 'https://loom-beta.example.test',
      remote_fabric_ref: 'fabric-beta',
      scope: { topics: ['invalid-367-term'] },
      term_days: 367,
      seam_expires_at: isoOffsetMs(367 * MS_PER_DAY),
      signature: makeSigBase({
        keyEntry: alphaPq,
        correlationId: 'corr-neg-term367',
        nonceTag: '09-term-367',
      }),
    },
    alphaPq,
  );

  const termFractionalPropose = signEnvelope(
    {
      message_type: 'seam.propose',
      seam_id: 'seam-term-frac',
      local_fabric_id: 'fabric-alpha',
      remote_loom_ref: 'https://loom-beta.example.test',
      remote_fabric_ref: 'fabric-beta',
      scope: { topics: ['invalid-fractional-term'] },
      term_days: 2.5,
      seam_expires_at: isoOffsetMs(2.5 * MS_PER_DAY),
      signature: makeSigBase({
        keyEntry: alphaPq,
        correlationId: 'corr-neg-termfrac',
        nonceTag: '09-term-frac',
      }),
    },
    alphaPq,
  );

  const sameFabricPropose = signEnvelope(
    {
      message_type: 'seam.propose',
      seam_id: 'seam-same-fab',
      local_fabric_id: 'fabric-alpha',
      remote_loom_ref: 'https://loom-alpha.example.test',
      remote_fabric_ref: 'fabric-alpha',
      scope: { topics: ['self-loop-forbidden'] },
      term_days: 90,
      seam_expires_at: isoOffsetMs(90 * MS_PER_DAY),
      signature: makeSigBase({
        keyEntry: alphaPq,
        correlationId: 'corr-neg-samefab',
        nonceTag: '09-same-fab',
      }),
    },
    alphaPq,
  );

  const queryOnProposed = signEnvelope(
    {
      message_type: 'seam.query',
      seam_id: 'seam-002',
      query_id: 'query-on-proposed',
      query_body: 'Attempted query before counterparty approves the proposed Seam.',
      signature: makeSigBase({
        keyEntry: alphaPq,
        correlationId: 'corr-neg-proposed',
        nonceTag: '09-on-prop',
      }),
    },
    alphaPq,
  );

  const queryOnRevoked = signEnvelope(
    {
      message_type: 'seam.query',
      seam_id: 'seam-003',
      query_id: 'query-on-revoked',
      query_body: 'Attempted query after Seam has been revoked.',
      signature: makeSigBase({
        keyEntry: alphaPq,
        correlationId: 'corr-neg-revoked',
        nonceTag: '09-on-revk',
      }),
    },
    alphaPq,
  );

  // Validly signed query with a FRESH message TTL at seam_expires_at + 1s (90d + 1s)
  const expiredSeamEvalMs = 90 * MS_PER_DAY + 1000;
  const queryOnExpiredSeam = signEnvelope(
    {
      message_type: 'seam.query',
      seam_id: 'seam-001',
      query_id: 'query-on-expired-seam',
      query_body: 'Freshly signed query submitted 1 second after Seam mandate expiry.',
      signature: makeSigBase({
        keyEntry: alphaPq,
        correlationId: 'corr-neg-seamexp',
        nonceTag: '09-seam-exp',
        issuedOffsetMs: expiredSeamEvalMs,
        ttlSeconds: 300,
      }),
    },
    alphaPq,
  );

  const unconfiguredQuery = signEnvelope(
    {
      message_type: 'seam.query',
      seam_id: 'seam-001',
      query_id: 'query-unconfigured',
      query_body: 'Query sent to an unconfigured PACT endpoint.',
      signature: makeSigBase({
        keyEntry: alphaPq,
        correlationId: 'corr-neg-unconf',
        nonceTag: '09-unconf',
      }),
    },
    alphaPq,
  );

  const f09 = {
    profile: 'pact.seam-exchange/v0.1',
    suite: '09-negative-lifecycle-and-gate',
    description: 'Negative release-gate, Seam mandate lifetime (Horizon 1), same-Fabric, lifecycle state, Australian residency startup fault, and unconfigured endpoint fixtures.',
    eval_now: BASE_NOW_ISO,
    cases: [
      {
        id: 'extract_verdict_loose',
        endpoint: '/api/pact/v2.3/seams/seam-001/queries/query-loose-1/extract-release',
        schema: 'seam-extract-release.json',
        schema_valid: false,
        expected_code: 'release_gate_not_held',
        expected_http_status: 409,
        eval_now: BASE_NOW_ISO,
        sig_mode: 'valid',
        payload: verdictLooseExtract,
      },
      {
        id: 'propose_term_days_0',
        endpoint: '/api/pact/v2.3/seams/propose',
        schema: 'seam-lifecycle.json',
        schema_valid: false,
        expected_code: 'seam_term_invalid',
        expected_http_status: 400,
        eval_now: BASE_NOW_ISO,
        sig_mode: 'valid',
        payload: term0Propose,
      },
      {
        id: 'propose_term_days_367',
        endpoint: '/api/pact/v2.3/seams/propose',
        schema: 'seam-lifecycle.json',
        schema_valid: false,
        expected_code: 'seam_term_invalid',
        expected_http_status: 400,
        eval_now: BASE_NOW_ISO,
        sig_mode: 'valid',
        payload: term367Propose,
      },
      {
        id: 'propose_term_days_fractional',
        endpoint: '/api/pact/v2.3/seams/propose',
        schema: 'seam-lifecycle.json',
        schema_valid: false,
        expected_code: 'seam_term_invalid',
        expected_http_status: 400,
        eval_now: BASE_NOW_ISO,
        sig_mode: 'valid',
        payload: termFractionalPropose,
      },
      {
        id: 'propose_same_fabric',
        endpoint: '/api/pact/v2.3/seams/propose',
        schema: 'seam-lifecycle.json',
        schema_valid: true,
        expected_code: 'seam_same_fabric',
        expected_http_status: 400,
        eval_now: BASE_NOW_ISO,
        sig_mode: 'valid',
        payload: sameFabricPropose,
      },
      {
        id: 'query_on_proposed_seam',
        endpoint: '/api/pact/v2.3/seams/seam-002/queries',
        schema: 'seam-query.json',
        schema_valid: true,
        expected_code: 'seam_not_open',
        expected_http_status: 409,
        eval_now: BASE_NOW_ISO,
        sig_mode: 'valid',
        payload: queryOnProposed,
      },
      {
        id: 'query_on_revoked_seam',
        endpoint: '/api/pact/v2.3/seams/seam-003/queries',
        schema: 'seam-query.json',
        schema_valid: true,
        expected_code: 'seam_not_open',
        expected_http_status: 409,
        eval_now: BASE_NOW_ISO,
        sig_mode: 'valid',
        payload: queryOnRevoked,
      },
      {
        id: 'query_on_1s_expired_seam',
        endpoint: '/api/pact/v2.3/seams/seam-001/queries',
        schema: 'seam-query.json',
        schema_valid: true,
        expected_code: 'seam_not_open',
        expected_http_status: 409,
        eval_now: isoOffsetMs(expiredSeamEvalMs),
        sig_mode: 'valid',
        payload: queryOnExpiredSeam,
      },
      {
        id: 'startup_non_au_region',
        kind: 'startup_residency',
        startup_config: {
          endpoint: 'https://loom-foreign.example.test',
          countryCode: 'US',
          region: 'eastus',
        },
        expected_code: 'pact_residency_invalid',
        expected_diagnostic_contains: ['https://loom-foreign.example.test', 'eastus'],
      },
      {
        id: 'endpoint_not_configured',
        kind: 'unconfigured_endpoint',
        endpoint: '/api/pact/v2.3/seams/seam-001/queries',
        schema: 'seam-query.json',
        schema_valid: true,
        expected_code: 'pact_not_configured',
        expected_http_status: 503,
        eval_now: BASE_NOW_ISO,
        sig_mode: 'valid',
        payload: unconfiguredQuery,
      },
    ],
  };

  return {
    '01-seam-lifecycle.json': f01,
    '02-seam-query.json': f02,
    '03-seam-extract-release-mldsa87.json': f03,
    '04-seam-extract-release-es256.json': f04,
    '05-seam-gap-receipt.json': f05,
    '06-seam-variation-opened.json': f06,
    '07-negative-crypto-and-envelope.json': f07,
    '08-negative-replay-and-expiry.json': f08,
    '09-negative-lifecycle-and-gate.json': f09,
  };
}

/**
 * Strip randomized signature.sig values for structural drift comparison AFTER
 * separately verifying every committed signature cryptographically.
 */
function stripSigForStructuralDiff(doc) {
  const clone = structuredClone(doc);
  if (Array.isArray(clone.cases)) {
    for (const c of clone.cases) {
      if (c.payload?.signature && typeof c.payload.signature.sig === 'string') {
        c.payload.signature.sig = '<CRYPTO_VERIFIED_SIG>';
      }
    }
  }
  return clone;
}

function checkFixtures(expectedMap, pubDoc) {
  const allPubById = new Map();
  for (const k of [...(pubDoc.keys ?? []), ...(pubDoc.unpinned_keys ?? [])]) {
    allPubById.set(k.kid, k);
  }

  const errors = [];
  const expectedFiles = Object.keys(expectedMap).sort();
  if (!fs.existsSync(FIXTURES_DIR)) {
    errors.push(`Missing fixtures directory: ${FIXTURES_DIR}`);
    return errors;
  }
  const actualFiles = fs.readdirSync(FIXTURES_DIR).filter((f) => f.endsWith('.json')).sort();
  if (JSON.stringify(actualFiles) !== JSON.stringify(expectedFiles)) {
    errors.push(`Fixture file list drift. Expected: ${expectedFiles.join(', ')}; Actual: ${actualFiles.join(', ')}`);
    return errors;
  }

  let verifiedPqCount = 0;
  let verifiedEcCount = 0;

  for (const filename of expectedFiles) {
    const filePath = path.join(FIXTURES_DIR, filename);
    const actualDoc = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const expectedDoc = expectedMap[filename];

    // 1. Exact structural & canonical payload comparison (0 drift)
    const actualNorm = JSON.stringify(stripSigForStructuralDiff(actualDoc), null, 2);
    const expectedNorm = JSON.stringify(stripSigForStructuralDiff(expectedDoc), null, 2);
    if (actualNorm !== expectedNorm) {
      errors.push(`Structural drift detected in fixtures/${filename}`);
      continue;
    }

    // 2. Cryptographic verification of committed signatures
    for (const c of actualDoc.cases ?? []) {
      if (!c.payload?.signature) continue;
      const sigObj = c.payload.signature;
      const mode = c.sig_mode;

      if (mode === 'valid' || mode === 'valid_unpinned') {
        const pubKey = allPubById.get(sigObj.key_id);
        if (!pubKey) {
          errors.push(`${filename}:${c.id}: missing public key ${sigObj.key_id}`);
          continue;
        }
        const res = verifyEnvelopeSignature(c.payload, pubKey);
        if (!res.ok) {
          errors.push(`${filename}:${c.id}: committed signature failed verification: ${res.reason}`);
          continue;
        }
        if (sigObj.alg === 'ML-DSA-87') {
          if (res.sigBytes !== ML_DSA_87_SIG_BYTES || sigObj.sig.length !== ML_DSA_87_SIG_B64U_LEN) {
            errors.push(`${filename}:${c.id}: ML-DSA-87 signature length drift (${res.sigBytes}B / ${sigObj.sig.length} chars)`);
          } else {
            verifiedPqCount += 1;
          }
        } else if (sigObj.alg === 'ES256') {
          if (res.sigBytes !== ES256_SIG_BYTES || sigObj.sig.length !== ES256_SIG_B64U_LEN) {
            errors.push(`${filename}:${c.id}: ES256 signature length drift (${res.sigBytes}B / ${sigObj.sig.length} chars)`);
          } else {
            verifiedEcCount += 1;
          }
        }
      } else if (mode === 'tampered') {
        const pubKey = allPubById.get(sigObj.key_id);
        const raw = decodeStrictBase64Url(sigObj.sig);
        if (!raw || raw.length !== ML_DSA_87_SIG_BYTES) {
          errors.push(`${filename}:${c.id}: tampered ML-DSA-87 fixture must carry full ${ML_DSA_87_SIG_BYTES}-byte signature`);
        }
        const res = verifyEnvelopeSignature(c.payload, pubKey);
        if (res.ok) {
          errors.push(`${filename}:${c.id}: tampered fixture unexpectedly verified!`);
        }
      }
    }
  }

  if (errors.length === 0) {
    console.log(
      `[OK] Seam Exchange fixtures --check: 0 drift across ${expectedFiles.length} files (${verifiedPqCount} real 4,627-byte ML-DSA-87 + ${verifiedEcCount} real 64-byte ES256 signatures verified).`,
    );
  }
  return errors;
}

function main() {
  const args = new Set(process.argv.slice(2));
  const checkOnly = args.has('--check');
  const regenKeys = args.has('--regen-keys');

  if (checkOnly && regenKeys) {
    console.error('Cannot combine --check and --regen-keys.');
    process.exit(1);
  }

  const { pubDoc, privDoc } = ensureKeys(regenKeys);
  const fixturesMap = buildAllFixtures(privDoc);

  if (checkOnly) {
    const errors = checkFixtures(fixturesMap, pubDoc);
    if (errors.length > 0) {
      for (const e of errors) console.error(`[FAIL] ${e}`);
      process.exit(1);
    }
    process.exit(0);
  }

  fs.mkdirSync(FIXTURES_DIR, { recursive: true });
  for (const [filename, doc] of Object.entries(fixturesMap)) {
    fs.writeFileSync(path.join(FIXTURES_DIR, filename), `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
  }
  console.log(`Generated ${Object.keys(fixturesMap).length} Seam Exchange fixture files in ${FIXTURES_DIR}`);
}

main();
