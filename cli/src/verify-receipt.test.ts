import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  canonicalizeJsonRfc8785,
  EXPECTED_EVALUATOR,
  EXPECTED_RECEIPT_VERSION,
  isOnNistP256Curve,
  sha256JcsDigest,
  verifyPhysicsReceiptPayload,
} from './commands/verify-receipt.js';

const execFileAsync = promisify(execFile);
const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const CLI_ENTRY = path.resolve(THIS_DIR, 'index.js');

async function runCli(args: readonly string[]): Promise<{ status: number; stdout: string; stderr: string }> {
  try {
    const res = await execFileAsync(process.execPath, [CLI_ENTRY, ...args], { encoding: 'utf8' });
    return { status: 0, stdout: res.stdout, stderr: res.stderr };
  } catch (err) {
    const e = err as { code?: number; stdout?: string; stderr?: string };
    return { status: typeof e.code === 'number' ? e.code : 1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' };
  }
}

function buildSignedFixture() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = publicKey.export({ format: 'jwk' }) as { kty: 'EC'; crv: 'P-256'; x: string; y: string };
  const kid = 'pact-physics-es256-testkey0001';
  const manifest = {
    manifestVersion: 'pact-lean-olean-manifest/v1',
    leanVersion: '4.36.0',
    toolchain: 'leanprover/lean4:v4.36.0',
    buildPlatform: 'linux-x64',
    sourceBundleDigest: 'sha256:059b8e5de12270cda64e5dfa5a7dcd2d52f9b17911589202346aef8916e27ffa',
    oleanBundleDigest: 'sha256:05ce52950de708802cc0f9c3ba437a9c0b9ddcf0af4bef08a3b073728960e18f',
  };
  const oleanManifestDigest = sha256JcsDigest(manifest);

  const responseBody = {
    verdict: 'PROVED',
    assetClass: 'data_center',
    evaluatedAt: '2026-12-15T00:00:00.000Z',
    checks: [{ id: 'dry_cooling_second_law', status: 'PROVED', theoremId: 'lean4:physics:thermo:second_law_clausius_dry_cooling' }],
    statutorySignOffRequired: true,
    executionAuthorised: false,
  };

  const signBody = (overrides: Record<string, unknown> = {}) => {
    const unsigned: Record<string, unknown> = {
      receiptVersion: EXPECTED_RECEIPT_VERSION,
      evaluator: EXPECTED_EVALUATOR,
      leanVersion: '4.36.0',
      oleanManifestDigest,
      sourceBundleDigest: manifest.sourceBundleDigest,
      theoremIds: ['lean4:physics:thermo:second_law_clausius_dry_cooling'],
      inputDigest: sha256JcsDigest({ assetClass: 'data_center' }),
      outputDigest: sha256JcsDigest(responseBody),
      verdict: 'PROVED',
      executionAuthorised: false,
      statutorySignOffRequired: true,
      issuedAt: '2026-12-15T00:00:00.000Z',
      alg: 'ES256',
      signingKeyId: kid,
      keyTrustMode: 'ephemeral-process-key',
      ...overrides,
    };
    const sig = crypto.sign('sha256', Buffer.from(canonicalizeJsonRfc8785(unsigned), 'utf8'), {
      key: privateKey,
      dsaEncoding: 'ieee-p1363',
    });
    return { ...unsigned, signature: sig.toString('base64url') };
  };

  const jwks = {
    keys: [{ kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y, kid, alg: 'ES256', use: 'sig' }],
  };

  return { jwks, manifest, responseBody, signBody };
}

test('verifyPhysicsReceiptPayload verifies valid standalone receipt and full response, and fails closed on every tamper vector', () => {
  const { jwks, manifest, responseBody, signBody } = buildSignedFixture();
  const validReceipt = signBody();
  const fullResponse = { ...responseBody, proofReceipt: validReceipt };

  // 1. Valid standalone receipt
  const okStandalone = verifyPhysicsReceiptPayload(validReceipt, { jwks, manifest });
  assert.equal(okStandalone.verified, true, JSON.stringify(okStandalone.errors));
  assert.equal(okStandalone.inputKind, 'standalone-receipt');
  assert.equal(okStandalone.checks.es256Signature, true);
  assert.equal(okStandalone.checks.p256OnCurve, true);
  assert.equal(okStandalone.checks.manifestParity, 'verified');
  assert.equal(okStandalone.checks.outputDigest, 'skipped-standalone');

  // 2. Valid full HTTP response
  const okFull = verifyPhysicsReceiptPayload(fullResponse, { jwks, manifest });
  assert.equal(okFull.verified, true, JSON.stringify(okFull.errors));
  assert.equal(okFull.inputKind, 'full-response');
  assert.equal(okFull.checks.outputDigest, 'verified');

  // 3. Tampered response body (outputDigest mismatch) -> FAIL CLOSED
  const tamperedBody = { ...responseBody, verdict: 'REJECTED', proofReceipt: validReceipt };
  const badOutput = verifyPhysicsReceiptPayload(tamperedBody, { jwks, manifest });
  assert.equal(badOutput.verified, false);
  assert.equal(badOutput.checks.outputDigest, 'failed');

  // 4. Tampered receipt signature -> FAIL CLOSED
  const sigBytes = Buffer.from(validReceipt.signature, 'base64url');
  sigBytes[0] = (sigBytes[0]! ^ 0xff) & 0xff;
  const tamperedSig = { ...validReceipt, signature: sigBytes.toString('base64url') };
  const badSig = verifyPhysicsReceiptPayload(tamperedSig, { jwks, manifest });
  assert.equal(badSig.verified, false);
  assert.equal(badSig.checks.es256Signature, false);

  // 5. Wrong evaluator (even freshly signed with valid private key) -> FAIL CLOSED
  const wrongEval = signBody({ evaluator: 'untrusted-float-approx' });
  const badEval = verifyPhysicsReceiptPayload(wrongEval, { jwks, manifest });
  assert.equal(badEval.verified, false);
  assert.equal(badEval.checks.evaluatorExact, false);

  // 6. executionAuthorised: true (even freshly signed with valid private key) -> FAIL CLOSED
  const unsafeAuth = signBody({ executionAuthorised: true });
  const badAuth = verifyPhysicsReceiptPayload(unsafeAuth, { jwks, manifest });
  assert.equal(badAuth.verified, false);
  assert.equal(badAuth.checks.executionNotAuthorised, false);

  // 7. Manifest digest mismatch -> FAIL CLOSED
  const driftedManifest = { ...manifest, sourceBundleDigest: `sha256:${'f'.repeat(64)}` };
  const badManifest = verifyPhysicsReceiptPayload(validReceipt, { jwks, manifest: driftedManifest });
  assert.equal(badManifest.verified, false);
  assert.equal(badManifest.checks.manifestParity, 'failed');

  // 8. Off-curve NIST P-256 JWK point -> FAIL CLOSED
  const offCurveX = Buffer.alloc(32, 0);
  const offCurveY = Buffer.alloc(32, 0);
  offCurveX[31] = 1;
  offCurveY[31] = 1;
  assert.equal(isOnNistP256Curve(offCurveX, offCurveY), false);
  const badCurveJwks = {
    keys: [
      {
        ...jwks.keys[0]!,
        x: offCurveX.toString('base64url'),
        y: offCurveY.toString('base64url'),
      },
    ],
  };
  const badCurve = verifyPhysicsReceiptPayload(validReceipt, { jwks: badCurveJwks, manifest });
  assert.equal(badCurve.verified, false);
  assert.equal(badCurve.checks.p256OnCurve, false);
});

test('pact verify-receipt CLI exits 0 on valid receipt (local JWKS + HTTP JWKS) and exits 1 on tamper/missing JWKS', async () => {
  const { jwks, manifest, responseBody, signBody } = buildSignedFixture();
  const validReceipt = signBody();
  const fullResponse = { ...responseBody, proofReceipt: validReceipt };
  const tamperedResponse = { ...responseBody, assetClass: 'substation', proofReceipt: validReceipt };

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pact-verify-receipt-'));
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(jwks));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const { port } = server.address() as AddressInfo;
    const responsePath = path.join(tmpDir, 'response.json');
    const tamperedPath = path.join(tmpDir, 'tampered.json');
    const jwksPath = path.join(tmpDir, 'jwks.json');
    const manifestPath = path.join(tmpDir, 'manifest.json');

    fs.writeFileSync(responsePath, JSON.stringify(fullResponse, null, 2), 'utf8');
    fs.writeFileSync(tamperedPath, JSON.stringify(tamperedResponse, null, 2), 'utf8');
    fs.writeFileSync(jwksPath, JSON.stringify(jwks, null, 2), 'utf8');
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

    // Valid with local --jwks and --manifest
    const passLocal = await runCli([
      'verify-receipt',
      responsePath,
      '--jwks',
      jwksPath,
      '--manifest',
      manifestPath,
      '--json',
    ]);
    assert.equal(passLocal.status, 0, passLocal.stderr || passLocal.stdout);
    const passJson = JSON.parse(passLocal.stdout) as { verified: boolean; checks: { outputDigest: string; manifestParity: string } };
    assert.equal(passJson.verified, true);
    assert.equal(passJson.checks.outputDigest, 'verified');
    assert.equal(passJson.checks.manifestParity, 'verified');

    // Valid with HTTP --jwks URL
    const passHttp = await runCli([
      'verify-receipt',
      responsePath,
      '--jwks',
      `http://127.0.0.1:${port}/api/globe/physics/jwks`,
      '--manifest',
      manifestPath,
      '--json',
    ]);
    assert.equal(passHttp.status, 0, passHttp.stderr || passHttp.stdout);

    // Tampered response -> exit 1
    const failTamper = await runCli([
      'verify-receipt',
      tamperedPath,
      '--jwks',
      jwksPath,
      '--manifest',
      manifestPath,
      '--json',
    ]);
    assert.equal(failTamper.status, 1);
    const failJson = JSON.parse(failTamper.stdout) as { verified: boolean; errors: string[] };
    assert.equal(failJson.verified, false);
    assert.ok(failJson.errors.some((e) => e.includes('outputDigest mismatch')));

    // Missing --jwks -> fail closed exit 1
    const failNoJwks = await runCli(['verify-receipt', responsePath, '--json']);
    assert.equal(failNoJwks.status, 1);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
