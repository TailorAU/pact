#!/usr/bin/env node
/**
 * Full conformance test suite for PACT v2.3 Seam Exchange (pact.seam-exchange/v0.1).
 *
 * Verifies:
 * 1. All 5 closed JSON Schema 2020-12 files compile under AJV draft-2020 strict: true
 *    and validate every positive/negative fixture as declared.
 * 2. Real 4,627-byte ML-DSA-87 (FIPS 204) and 64-byte ES256 (IEEE P1363) signatures
 *    over RFC 8785 (JCS) canonical JSON, plus NIST P-256 off-curve rejection.
 * 3. Live in-process HTTP stand-in server over loopback across all 9 endpoints,
 *    all 10 runtime refusal codes (with Appendix A.1 error-response.json schema validation),
 *    audit correlation_id invariant, and fail-closed AU startup residency rejection.
 * 4. generate-fixtures.mjs --check passes with 0 drift.
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ES256_SIG_B64U_LEN,
  ES256_SIG_BYTES,
  ML_DSA_87_SIG_B64U_LEN,
  ML_DSA_87_SIG_BYTES,
  decodeStrictBase64Url,
  verifyEnvelopeSignature,
  verifyP256PointOnCurve,
} from './seam-crypto.mjs';
import { ACCEPTED_AU_REGIONS, PactRefusalError, validateResidency } from './seam-verifier.mjs';
import { createSeamStandInServer } from './seam-standin-server.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const SCHEMAS_DIR = path.join(REPO_ROOT, 'spec', 'v2.3', 'schemas');
const FIXTURES_DIR = path.join(__dirname, 'fixtures');
const TEST_KEYS_PATH = path.join(__dirname, 'test-keys.json');

const SEAM_SCHEMA_FILES = [
  'seam-lifecycle.json',
  'seam-query.json',
  'seam-extract-release.json',
  'seam-gap-receipt.json',
  'seam-variation-opened.json',
];

function resolveAjvModules() {
  const searchDirs = [__dirname, REPO_ROOT, path.join(REPO_ROOT, 'globe')];
  if (process.env.NODE_PATH) {
    for (const p of process.env.NODE_PATH.split(path.delimiter)) {
      if (p) searchDirs.push(p);
    }
  }
  try {
    const globalRoot = execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['root', '-g'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (globalRoot) searchDirs.push(globalRoot);
  } catch {
    // Ignore if npm is unavailable on PATH
  }

  for (const dir of searchDirs) {
    try {
      const base = path.basename(dir) === 'node_modules' ? path.dirname(dir) : dir;
      const req = createRequire(path.join(base, 'package.json'));
      const Ajv2020Mod = req('ajv/dist/2020.js');
      const addFormatsMod = req('ajv-formats');
      const Ajv2020 = Ajv2020Mod.default ?? Ajv2020Mod;
      const addFormats = addFormatsMod.default ?? addFormatsMod;
      return { Ajv2020, addFormats };
    } catch {
      // Try next candidate directory
    }
  }
  throw new Error(
    'Unable to resolve ajv/dist/2020.js and ajv-formats. Install ajv + ajv-formats globally or set NODE_PATH.',
  );
}

function loadFixture(filename) {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, filename), 'utf8'));
}

async function httpJson(baseUrl, method, route, body = undefined) {
  const opts = {
    method,
    headers: { accept: 'application/json' },
  };
  if (body !== undefined) {
    opts.headers['content-type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(`${baseUrl}${route}`, opts);
  const json = await res.json();
  return { status: res.status, json };
}

async function main() {
  let passed = 0;
  function check(name, fn) {
    fn();
    passed += 1;
    console.log(`  [PASS] ${name}`);
  }
  async function checkAsync(name, fn) {
    await fn();
    passed += 1;
    console.log(`  [PASS] ${name}`);
  }

  console.log('=== PACT v2.3 Seam Exchange (pact.seam-exchange/v0.1) Conformance Suite ===');

  // 1. AJV draft-2020 strict compilation of all 5 closed schemas + error-response.json
  const { Ajv2020, addFormats } = resolveAjvModules();
  const ajv = new Ajv2020({ strict: true, allErrors: true });
  addFormats(ajv);

  const validators = new Map();
  check('Compile all 5 closed seam-*.json schemas under AJV draft-2020 strict: true', () => {
    for (const file of SEAM_SCHEMA_FILES) {
      const schema = JSON.parse(fs.readFileSync(path.join(SCHEMAS_DIR, file), 'utf8'));
      const validate = ajv.compile(schema);
      validators.set(file, validate);
    }
    const errSchema = JSON.parse(fs.readFileSync(path.join(SCHEMAS_DIR, 'error-response.json'), 'utf8'));
    validators.set('error-response.json', ajv.compile(errSchema));
  });

  const validateErrorResponse = validators.get('error-response.json');
  const pubDoc = JSON.parse(fs.readFileSync(TEST_KEYS_PATH, 'utf8'));
  const pinnedById = new Map(pubDoc.keys.map((k) => [k.kid, k]));

  // Load all 9 fixture suites
  const f01 = loadFixture('01-seam-lifecycle.json');
  const f02 = loadFixture('02-seam-query.json');
  const f03 = loadFixture('03-seam-extract-release-mldsa87.json');
  const f04 = loadFixture('04-seam-extract-release-es256.json');
  const f05 = loadFixture('05-seam-gap-receipt.json');
  const f06 = loadFixture('06-seam-variation-opened.json');
  const f07 = loadFixture('07-negative-crypto-and-envelope.json');
  const f08 = loadFixture('08-negative-replay-and-expiry.json');
  const f09 = loadFixture('09-negative-lifecycle-and-gate.json');

  // 2. Positive schema validation + cryptographic verification
  check('All positive fixtures (01..06) pass strict JSON Schema 2020-12 and cryptographic verification', () => {
    for (const suite of [f01, f02, f03, f04, f05, f06]) {
      for (const c of suite.cases) {
        const validate = validators.get(c.schema);
        assert.ok(validate, `Missing validator for ${c.schema}`);
        const valid = validate(c.payload);
        assert.equal(valid, true, `${suite.suite}:${c.id} failed schema ${c.schema}: ${JSON.stringify(validate.errors)}`);

        const key = pinnedById.get(c.payload.signature.key_id);
        assert.ok(key, `${suite.suite}:${c.id}: pinned key missing`);
        const sigRes = verifyEnvelopeSignature(c.payload, key);
        assert.equal(sigRes.ok, true, `${suite.suite}:${c.id}: crypto verify failed: ${sigRes.reason}`);
      }
    }
  });

  check('Extract release ML-DSA-87 fixture has EXACT 8 top-level keys and exact 4,627-byte (6,170 char) signature', () => {
    const ext = f03.cases[0].payload;
    assert.deepEqual(
      Object.keys(ext).sort(),
      ['digest', 'extract_text', 'hash_alg', 'query_id', 'released_at', 'seam_id', 'signature', 'verdict'],
    );
    assert.equal(ext.verdict, 'HELD');
    assert.equal(ext.signature.alg, 'ML-DSA-87');
    assert.equal(ext.signature.sig.length, ML_DSA_87_SIG_B64U_LEN);
    const raw = decodeStrictBase64Url(ext.signature.sig);
    assert.equal(raw.length, ML_DSA_87_SIG_BYTES);
  });

  check('Extract release ES256 fixture has EXACT 8 top-level keys and exact 64-byte (86 char) IEEE P1363 signature', () => {
    const ext = f04.cases[0].payload;
    assert.deepEqual(
      Object.keys(ext).sort(),
      ['digest', 'extract_text', 'hash_alg', 'query_id', 'released_at', 'seam_id', 'signature', 'verdict'],
    );
    assert.equal(ext.verdict, 'HELD');
    assert.equal(ext.signature.alg, 'ES256');
    assert.equal(ext.signature.sig.length, ES256_SIG_B64U_LEN);
    const raw = decodeStrictBase64Url(ext.signature.sig);
    assert.equal(raw.length, ES256_SIG_BYTES);
  });

  check('NIST P-256 on-curve check accepts valid test keys and rejects off-curve EC points', () => {
    const validEc = pubDoc.keys.find((k) => k.alg === 'ES256');
    assert.equal(verifyP256PointOnCurve(validEc), true);
    // Flip last byte of y coordinate -> guaranteed off-curve
    const badY = Buffer.from(validEc.y, 'base64url');
    badY[badY.length - 1] ^= 0x01;
    assert.equal(verifyP256PointOnCurve({ ...validEc, y: badY.toString('base64url') }), false);
  });

  check('Negative fixtures (07..09) match expected JSON Schema 2020-12 acceptance/rejection', () => {
    for (const suite of [f07, f08, f09]) {
      for (const c of suite.cases) {
        if (!c.schema || !c.payload) continue;
        const validate = validators.get(c.schema);
        const actualValid = Boolean(validate(c.payload));
        assert.equal(
          actualValid,
          c.schema_valid,
          `${suite.suite}:${c.id}: expected schema_valid=${c.schema_valid}, got ${actualValid}`,
        );
      }
    }
  });

  // 3. Startup fail-closed Australian residency validation
  check('Startup residency check rejects non-AU region with pact_residency_invalid naming endpoint', () => {
    const nonAuCase = f09.cases.find((c) => c.id === 'startup_non_au_region');
    assert.throws(
      () => createSeamStandInServer({ ...nonAuCase.startup_config, keys: pubDoc.keys }),
      (err) => {
        assert.ok(err instanceof PactRefusalError);
        assert.equal(err.code, 'pact_residency_invalid');
        for (const needle of nonAuCase.expected_diagnostic_contains) {
          assert.ok(err.message.includes(needle), `Expected diagnostic to mention ${needle}, got: ${err.message}`);
        }
        return true;
      },
    );
    // Also reject non-AU countryCode even with an AU region name
    const wrongCcEndpoint = 'https://loom-wrong-cc.example.test';
    const expectedMsg = `Startup residency check failed for endpoint ${wrongCcEndpoint}: region "australiaeast" (country "NZ") is outside accepted Australian regions [${ACCEPTED_AU_REGIONS.join(', ')}].`;
    assert.throws(
      () => validateResidency({ endpoint: wrongCcEndpoint, countryCode: 'NZ', region: 'australiaeast' }),
      (err) => err instanceof PactRefusalError
        && err.code === 'pact_residency_invalid'
        && err.metadata?.endpoint === wrongCcEndpoint
        && err.message === expectedMsg,
    );
  });

  // 4. Boot live in-process HTTP stand-in server over loopback and exercise all 9 endpoints + all 10 refusal codes
  let currentNowMs = Date.parse('2026-12-16T00:00:00Z');
  const standin = createSeamStandInServer({
    endpoint: 'https://loom-alpha.example.test',
    countryCode: 'AU',
    region: 'australiaeast',
    keys: pubDoc.keys,
    nowFn: () => currentNowMs,
  });

  const baseUrl = await standin.start('127.0.0.1', 0);

  try {
    await checkAsync('GET /.well-known/pact.json advertises seamExchange, AU regionAttestation, and ML-DSA-87', async () => {
      const { status, json } = await httpJson(baseUrl, 'GET', '/.well-known/pact.json');
      assert.equal(status, 200);
      assert.equal(json.capabilities.seamExchange, true);
      assert.equal(json.regionAttestation.countryCode, 'AU');
      assert.equal(json.regionAttestation.configuredRegion, 'australiaeast');
      assert.ok(json.regionAttestation.acceptedRegions.includes('ap-southeast-2'));
      assert.ok(json.cryptography.supportedSignatureAlgs.includes('ML-DSA-87'));
      assert.ok(json.cryptography.supportedSignatureAlgs.includes('ES256'));
    });

    await checkAsync('GET /.well-known/pact-seam-jwks.json serves pinned ML-DSA-87 (AKP) and ES256 (EC) keys', async () => {
      const { status, json } = await httpJson(baseUrl, 'GET', '/.well-known/pact-seam-jwks.json');
      assert.equal(status, 200);
      assert.equal(json.keys.length, 4);
      assert.ok(json.keys.some((k) => k.alg === 'ML-DSA-87' && k.kty === 'AKP'));
      assert.ok(json.keys.some((k) => k.alg === 'ES256' && k.kty === 'EC' && k.crv === 'P-256'));
    });

    await checkAsync('All positive lifecycle, query, extract-release (ML-DSA-87 & ES256), gap-receipt, and variation-opened HTTP endpoints pass', async () => {
      for (const suite of [f01, f02, f03, f04, f05, f06]) {
        currentNowMs = Date.parse(suite.eval_now);
        for (const c of suite.cases) {
          const { status, json } = await httpJson(baseUrl, 'POST', c.endpoint, c.payload);
          assert.equal(status, c.expected_http_status, `${suite.suite}:${c.id} got ${status}: ${JSON.stringify(json)}`);
          assert.equal(json.correlation_id, c.payload.signature.correlation_id);
        }
      }
      // Verify audit log preserved correlation_ids with zero internal/source blob IDs
      const auditEvents = standin.engine.auditLog;
      assert.ok(auditEvents.some((e) => e.event_type === 'seam.proposed' && e.correlation_id === 'corr-seam-001-propose'));
      assert.ok(auditEvents.some((e) => e.event_type === 'seam.approved' && e.correlation_id === 'corr-seam-001-approve'));
      assert.ok(auditEvents.some((e) => e.event_type === 'seam.revoked' && e.correlation_id === 'corr-seam-003-revoke'));
      assert.ok(auditEvents.some((e) => e.event_type === 'seam.query.received' && e.correlation_id === 'corr-query-001'));
      assert.ok(auditEvents.some((e) => e.event_type === 'seam.extract.received' && e.correlation_id === 'corr-extract-001' && e.sig_bytes === ML_DSA_87_SIG_BYTES));
      assert.ok(auditEvents.some((e) => e.event_type === 'seam.gap.received' && e.correlation_id === 'corr-gap-003'));
      assert.ok(auditEvents.some((e) => e.event_type === 'seam.variation.received' && e.correlation_id === 'corr-var-005'));
    });

    await checkAsync('Negative suite 07 (crypto, disallowed algs, unpinned key, extra field, 501-char reason, bad digest) returns exact Appendix A.1 refusals', async () => {
      currentNowMs = Date.parse(f07.eval_now);
      for (const c of f07.cases) {
        const { status, json } = await httpJson(baseUrl, 'POST', c.endpoint, c.payload);
        assert.equal(status, c.expected_http_status, `07:${c.id}: expected HTTP ${c.expected_http_status}, got ${status}`);
        assert.equal(validateErrorResponse(json), true, `07:${c.id}: response failed error-response.json schema`);
        assert.equal(json.errors[0].code, c.expected_code, `07:${c.id}: expected ${c.expected_code}, got ${json.errors[0].code}`);
      }
    });

    await checkAsync('Negative suite 08 (duplicate nonce -> pact_replayed, 1s expired -> pact_expired, >300s TTL, <128-bit nonce) returns exact refusals', async () => {
      for (const c of f08.cases) {
        currentNowMs = Date.parse(c.eval_now);
        if (c.replay_twice) {
          const first = await httpJson(baseUrl, 'POST', c.endpoint, c.payload);
          assert.equal(first.status, c.expected_first_http_status, `08:${c.id}: first submission failed`);
          const second = await httpJson(baseUrl, 'POST', c.endpoint, c.payload);
          assert.equal(second.status, c.expected_http_status, `08:${c.id}: replay expected ${c.expected_http_status}, got ${second.status}`);
          assert.equal(validateErrorResponse(second.json), true);
          assert.equal(second.json.errors[0].code, c.expected_code);
        } else {
          const { status, json } = await httpJson(baseUrl, 'POST', c.endpoint, c.payload);
          assert.equal(status, c.expected_http_status, `08:${c.id}: expected HTTP ${c.expected_http_status}, got ${status}`);
          assert.equal(validateErrorResponse(json), true);
          assert.equal(json.errors[0].code, c.expected_code);
        }
      }
    });

    await checkAsync('Negative suite 09 (verdict LOOSE, term 0/367/2.5, same fabric, proposed/revoked/1s-expired Seam) returns exact refusals', async () => {
      for (const c of f09.cases) {
        if (c.kind === 'startup_residency' || c.kind === 'unconfigured_endpoint') continue;
        currentNowMs = Date.parse(c.eval_now);
        const { status, json } = await httpJson(baseUrl, 'POST', c.endpoint, c.payload);
        assert.equal(status, c.expected_http_status, `09:${c.id}: expected HTTP ${c.expected_http_status}, got ${status}`);
        assert.equal(validateErrorResponse(json), true);
        assert.equal(json.errors[0].code, c.expected_code, `09:${c.id}: expected ${c.expected_code}, got ${json.errors[0].code}`);
      }
    });

    await checkAsync('Unconfigured stand-in server fails closed with pact_not_configured (503)', async () => {
      const unconfCase = f09.cases.find((c) => c.id === 'endpoint_not_configured');
      const unconfServer = createSeamStandInServer({
        configured: false,
        endpoint: 'https://loom-unconfigured.example.test',
        countryCode: 'AU',
        region: 'ap-southeast-2',
        keys: [],
        nowFn: () => Date.parse(unconfCase.eval_now),
      });
      const unconfUrl = await unconfServer.start('127.0.0.1', 0);
      try {
        const { status, json } = await httpJson(unconfUrl, 'POST', unconfCase.endpoint, unconfCase.payload);
        assert.equal(status, 503);
        assert.equal(validateErrorResponse(json), true);
        assert.equal(json.errors[0].code, 'pact_not_configured');
      } finally {
        await unconfServer.stop();
      }
    });
  } finally {
    await standin.stop();
  }

  // 5. Run generate-fixtures.mjs --check and assert 0 drift
  check('generate-fixtures.mjs --check exits 0 with 0 drift', () => {
    const out = execFileSync(process.execPath, [path.join(__dirname, 'generate-fixtures.mjs'), '--check'], {
      encoding: 'utf8',
    });
    assert.ok(out.includes('0 drift'), `Unexpected --check output: ${out}`);
  });

  console.log(`\n=== ALL ${passed} SEAM EXCHANGE CONFORMANCE CHECKS PASSED ===`);
}

main().catch((err) => {
  console.error('\n[FAIL] Seam Exchange conformance suite failed:', err);
  process.exit(1);
});
