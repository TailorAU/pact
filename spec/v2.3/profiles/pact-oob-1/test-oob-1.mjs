#!/usr/bin/env node
/**
 * PACT-OOB-1 Conformance Test Suite
 * Zero external dependencies — Node.js built-ins only (`node:assert/strict`, `node:fs`, `node:child_process`).
 *
 * Verifies:
 *   - All 14 deterministic positive & negative conformance vectors under ./vectors/
 *   - Binary packet <= 340B and SMS/ASCII <= 459 char (1-3 SMS segments) size budgets
 *   - Deterministic CBOR round-trip & strict canonicality rejections
 *   - CRC-16/CCITT-FALSE standard check value ("123456789" -> 0x29B1)
 *   - NIST P-256 on-curve / off-curve validation & compressed SEC1 round-trip
 *   - Zero drift via `generate-vectors.mjs --check`
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  decodeDeterministicCbor,
  encodeDeterministicCbor,
} from './cbor-deterministic.mjs';
import {
  bytesToHex,
  compressP256Point,
  crc16CcittFalse,
  decompressP256Point,
  decryptOobE2eMap,
  hexToBytes,
  isOnP256Curve,
  P256_GX,
  P256_GY,
  signEs256P1363,
} from './oob-crypto.mjs';
import {
  OobFramingError,
  reassembleAsciiFrames,
  reassembleBinaryFrames,
} from './oob-framing.mjs';
import {
  createReplayState,
  verifyOobEnvelope,
} from './oob-verifier.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VECTORS_DIR = path.join(__dirname, 'vectors');

const BINARY_BUDGET_MAX_BYTES = 340;
const SMS_3SEG_MAX_CHARS = 459;

function loadJson(relPath) {
  return JSON.parse(fs.readFileSync(path.join(__dirname, relPath), 'utf8'));
}

function loadVector(filename) {
  return JSON.parse(fs.readFileSync(path.join(VECTORS_DIR, filename), 'utf8'));
}

const jwks = loadJson('test-jwks.json');
const privateKeysDoc = loadJson('test-private-keys.json');
const recipientPrivateKeys = new Map();
for (const entry of privateKeysDoc.keys) {
  if (entry.use === 'enc') {
    recipientPrivateKeys.set(entry.kid, hexToBytes(entry.d_hex));
  }
}

/** @type {Array<{ id: string, status: 'PASS' | 'FAIL', detail: string }>} */
const results = [];
/** @type {Array<{ name: string, bytes: number, chars: number, smsSegments: number }>} */
const sizeMetrics = [];

function smsSegmentsFor(chars) {
  if (chars <= 160) return 1;
  return Math.ceil(chars / 153);
}

function recordSize(name, bytes, chars) {
  assert.ok(
    bytes <= BINARY_BUDGET_MAX_BYTES,
    `${name}: binary size ${bytes}B exceeds ${BINARY_BUDGET_MAX_BYTES}B budget`,
  );
  assert.ok(
    chars <= SMS_3SEG_MAX_CHARS,
    `${name}: ASCII P1 length ${chars} chars exceeds ${SMS_3SEG_MAX_CHARS} char (3 SMS segment) budget`,
  );
  sizeMetrics.push({ name, bytes, chars, smsSegments: smsSegmentsFor(chars) });
}

function runCheck(id, fn) {
  try {
    const detail = fn();
    results.push({ id, status: 'PASS', detail: detail ?? 'ok' });
  } catch (err) {
    results.push({ id, status: 'FAIL', detail: err instanceof Error ? err.message : String(err) });
  }
}

// --- Primitive Self-Tests ---
runCheck('PRIM-01-crc16-and-p256-math', () => {
  const check = crc16CcittFalse(new TextEncoder().encode('123456789'));
  assert.equal(check, 0x29b1, 'CRC-16/CCITT-FALSE check value must be 0x29B1');
  assert.equal(isOnP256Curve(P256_GX, P256_GY), true, 'Generator G must lie on P-256');
  assert.equal(isOnP256Curve(P256_GX, P256_GY + 1n), false, 'Perturbed G must fail on-curve check');
  assert.equal(isOnP256Curve(0n, 0n), false, 'Point (0,0) must fail on-curve check');

  // Round-trip compressed SEC1 point for node-beta-enc-1
  const beta = privateKeysDoc.keys.find((k) => k.kid === 'node-beta-enc-1');
  const comp = compressP256Point(hexToBytes(beta.x_hex), hexToBytes(beta.y_hex));
  assert.equal(bytesToHex(comp), beta.pub_compressed_hex);
  const decomp = decompressP256Point(comp);
  assert.equal(bytesToHex(decomp.x), beta.x_hex);
  assert.equal(bytesToHex(decomp.y), beta.y_hex);

  // Official RFC 6979 Appendix A.2.5 (P-256 / SHA-256, msg="sample") cross-check
  const rfcSig = signEs256P1363(
    hexToBytes('c9afa9d845ba75166b5c215767b1d6934e50c3db36e89b127b8a622b120f6721'),
    new TextEncoder().encode('sample'),
  );
  assert.equal(bytesToHex(rfcSig.subarray(0, 32)), 'efd48b2aacb6a8fd1140dd9cd45e81d69d2c877b56aaf991c34d0ea84eaf3716');
  assert.equal(bytesToHex(rfcSig.subarray(32, 64)), 'f7cb1c942d657c41d436c7a1b6e29f65f3e900dbb9aff4064dc4ab2f843acda8');

  return 'CRC-16=0x29B1, P-256 curve/SEC1 & RFC 6979 A.2.5 verified';
});

// --- Vector 01: decide.req ---
runCheck('01-decide-req-signed', () => {
  const v = loadVector('01-decide-req-signed.json');
  const bytes = hexToBytes(v.cbor_hex);
  assert.equal(bytes.length, v.cbor_bytes);
  assert.equal(v.ascii_p1.length, v.ascii_p1_chars);
  // Canonical CBOR round-trip
  assert.equal(bytesToHex(encodeDeterministicCbor(decodeDeterministicCbor(bytes))), v.cbor_hex);
  recordSize('decide.req (mode=1)', v.cbor_bytes, v.ascii_p1_chars);

  const resBin = verifyOobEnvelope(bytes, { jwks, now: v.now, clockSkewSeconds: v.clock_skew_seconds });
  assert.equal(resBin.ok, true, `Expected accept, got ${JSON.stringify(resBin)}`);
  assert.equal(resBin.envelope.typeName, 'decide.req');
  assert.equal(resBin.verification.verification_level, 'cryptographic');

  const resAscii = verifyOobEnvelope(v.ascii_p1, { jwks, now: v.now, clockSkewSeconds: v.clock_skew_seconds });
  assert.equal(resAscii.ok, true);
  return `${v.cbor_bytes}B binary / ${v.ascii_p1_chars} chars (${smsSegmentsFor(v.ascii_p1_chars)} SMS)`;
});

// --- Vector 02: decide.res ---
runCheck('02-decide-res-signed', () => {
  const v = loadVector('02-decide-res-signed.json');
  const bytes = hexToBytes(v.cbor_hex);
  assert.equal(bytesToHex(encodeDeterministicCbor(decodeDeterministicCbor(bytes))), v.cbor_hex);
  recordSize('decide.res (mode=1)', v.cbor_bytes, v.ascii_p1_chars);

  const res = verifyOobEnvelope(v.ascii_p1, { jwks, now: v.now, clockSkewSeconds: v.clock_skew_seconds });
  assert.equal(res.ok, true);
  assert.equal(res.envelope.body.get(5), false);

  // Negative §25 execution boundary sub-case
  const neg = v.negative_execution_boundary_subcase;
  const negRes = verifyOobEnvelope(hexToBytes(neg.cbor_hex), { jwks, now: v.now, clockSkewSeconds: v.clock_skew_seconds });
  assert.equal(negRes.ok, false);
  assert.equal(negRes.code, neg.expected_error_code);
  return `${v.cbor_bytes}B / ${v.ascii_p1_chars} chars + §25 execution_authorised=true rejected`;
});

// --- Vector 03: mandate.revoke / kill ---
runCheck('03-mandate-revoke-kill', () => {
  const v = loadVector('03-mandate-revoke-kill.json');
  const bytes = hexToBytes(v.cbor_hex);
  assert.equal(bytesToHex(encodeDeterministicCbor(decodeDeterministicCbor(bytes))), v.cbor_hex);
  recordSize('mandate.revoke (mode=1)', v.cbor_bytes, v.ascii_p1_chars);

  const res = verifyOobEnvelope(v.ascii_p1, { jwks, now: v.now, clockSkewSeconds: v.clock_skew_seconds });
  assert.equal(res.ok, true);
  assert.equal(res.envelope.typeName, 'mandate.revoke');
  assert.equal(res.envelope.body.get(1), 'node_estop');
  return `${v.cbor_bytes}B / ${v.ascii_p1_chars} chars (${smsSegmentsFor(v.ascii_p1_chars)} SMS)`;
});

// --- Vector 04: escalate.req + escalate.ack ---
runCheck('04-escalate-req-and-ack', () => {
  const v = loadVector('04-escalate-req-and-ack.json');
  const reqBytes = hexToBytes(v.escalate_req.cbor_hex);
  const ackBytes = hexToBytes(v.escalate_ack.cbor_hex);
  assert.equal(bytesToHex(encodeDeterministicCbor(decodeDeterministicCbor(reqBytes))), v.escalate_req.cbor_hex);
  assert.equal(bytesToHex(encodeDeterministicCbor(decodeDeterministicCbor(ackBytes))), v.escalate_ack.cbor_hex);

  recordSize('escalate.req (mode=1)', v.escalate_req.cbor_bytes, v.escalate_req.ascii_p1_chars);
  recordSize('escalate.ack (mode=1)', v.escalate_ack.cbor_bytes, v.escalate_ack.ascii_p1_chars);

  const reqRes = verifyOobEnvelope(v.escalate_req.ascii_p1, { jwks, now: v.now, clockSkewSeconds: v.clock_skew_seconds });
  assert.equal(reqRes.ok, true);

  const pendingEscalation = {
    escalation_id: reqRes.envelope.body.get(1),
    challenge_nonce: reqRes.envelope.body.get(2),
    action_digest: reqRes.envelope.body.get(3),
  };
  const ackRes = verifyOobEnvelope(v.escalate_ack.ascii_p1, {
    jwks,
    now: v.now,
    clockSkewSeconds: v.clock_skew_seconds,
    pendingEscalation,
  });
  assert.equal(ackRes.ok, true);
  assert.equal(ackRes.envelope.body.get(4), 'approve');
  assert.equal(ackRes.verification.signer_role, 'human_principal');

  // Negative sub-case: decision_node cannot issue escalate.ack
  const badAckRes = verifyOobEnvelope(hexToBytes(v.negative_non_human_ack_subcase.cbor_hex), {
    jwks,
    now: v.now,
    clockSkewSeconds: v.clock_skew_seconds,
    pendingEscalation,
  });
  assert.equal(badAckRes.ok, false);
  assert.equal(badAckRes.code, v.negative_non_human_ack_subcase.expected_error_code);
  return `req ${v.escalate_req.cbor_bytes}B/${v.escalate_req.ascii_p1_chars}ch, ack ${v.escalate_ack.cbor_bytes}B/${v.escalate_ack.ascii_p1_chars}ch + non-human rejected`;
});

// --- Vector 05: audit.anchor ---
runCheck('05-audit-anchor-signed', () => {
  const v = loadVector('05-audit-anchor-signed.json');
  const bytes = hexToBytes(v.cbor_hex);
  assert.equal(bytesToHex(encodeDeterministicCbor(decodeDeterministicCbor(bytes))), v.cbor_hex);
  recordSize('audit.anchor (mode=1)', v.cbor_bytes, v.ascii_p1_chars);

  const res = verifyOobEnvelope(v.ascii_p1, { jwks, now: v.now, clockSkewSeconds: v.clock_skew_seconds });
  assert.equal(res.ok, true);
  assert.equal(res.envelope.typeName, 'audit.anchor');
  assert.equal(res.envelope.body.get(2), 128);
  return `${v.cbor_bytes}B / ${v.ascii_p1_chars} chars (${smsSegmentsFor(v.ascii_p1_chars)} SMS)`;
});

// --- Vector 06: E2E Encrypted Round-Trip ---
runCheck('06-e2e-encrypted-roundtrip', () => {
  const v = loadVector('06-e2e-encrypted-roundtrip.json');
  const outerBytes = hexToBytes(v.outer_e2e_cbor_hex);
  assert.equal(bytesToHex(encodeDeterministicCbor(decodeDeterministicCbor(outerBytes))), v.outer_e2e_cbor_hex);
  recordSize('decide.res E2E (mode=2)', v.outer_e2e_bytes, v.ascii_p1_chars);

  const res = verifyOobEnvelope(v.ascii_p1, {
    jwks,
    recipientPrivateKeys,
    now: v.now,
    clockSkewSeconds: v.clock_skew_seconds,
  });
  assert.equal(res.ok, true, `Expected E2E decrypt+verify pass, got ${JSON.stringify(res)}`);
  assert.equal(res.e2e.decrypted, true);
  assert.equal(res.e2e.rkid, v.rkid);
  assert.equal(bytesToHex(res.e2e.plaintextBytes), v.inner_signed_cbor_hex);

  // Verify every committed intermediate cryptographic value
  const dec = decryptOobE2eMap(decodeDeterministicCbor(outerBytes), recipientPrivateKeys.get(v.rkid));
  assert.equal(dec.ok, true);
  assert.equal(bytesToHex(dec.intermediates.shared_secret), v.shared_secret_hex);
  assert.equal(bytesToHex(dec.intermediates.salt), v.salt_hex);
  assert.equal(bytesToHex(dec.intermediates.info), v.info_hex);
  assert.equal(bytesToHex(dec.intermediates.aad), v.aad_hex);
  assert.equal(bytesToHex(dec.intermediates.cek), v.cek_hex);
  assert.equal(bytesToHex(dec.intermediates.iv), v.iv_hex);
  assert.equal(bytesToHex(dec.intermediates.ct), v.ct_hex);
  assert.equal(bytesToHex(dec.intermediates.tag), v.tag_hex);

  // Tampered GCM tag must fail closed
  const bad = verifyOobEnvelope(hexToBytes(v.negative_tampered_tag_subcase.outer_e2e_cbor_hex), {
    jwks,
    recipientPrivateKeys,
    now: v.now,
    clockSkewSeconds: v.clock_skew_seconds,
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, v.negative_tampered_tag_subcase.expected_error_code);
  return `${v.outer_e2e_bytes}B / ${v.ascii_p1_chars} chars + tampered GCM tag rejected`;
});

// --- Vector 07: Multi-Segment Reassembly Valid (ASCII & Binary, out-of-order) ---
runCheck('07-multisegment-reassembly-valid', () => {
  const v = loadVector('07-multisegment-reassembly-valid.json');

  // ASCII out-of-order reassembly + full decrypt/verify
  const asciiOut = reassembleAsciiFrames(v.ascii_segments_out_of_order);
  assert.equal(bytesToHex(asciiOut.payloadBytes), v.expected_payload_cbor_hex);
  const resAscii = verifyOobEnvelope(asciiOut.payloadBytes, {
    jwks,
    recipientPrivateKeys,
    now: v.now,
    clockSkewSeconds: v.clock_skew_seconds,
  });
  assert.equal(resAscii.ok, true);

  // Binary out-of-order reassembly + full decrypt/verify
  const binFrames = v.binary_segments_out_of_order_hex.map((h) => hexToBytes(h));
  const binOut = reassembleBinaryFrames(binFrames);
  assert.equal(bytesToHex(binOut.payloadBytes), v.expected_payload_cbor_hex);
  const resBin = verifyOobEnvelope(binOut.payloadBytes, {
    jwks,
    recipientPrivateKeys,
    now: v.now,
    clockSkewSeconds: v.clock_skew_seconds,
  });
  assert.equal(resBin.ok, true);
  return `ASCII (${v.ascii_segment_count} segs) & Binary (${v.binary_segment_count} segs) out-of-order reassembled & verified`;
});

// --- Vector 08: Bad Signature / Tampered ---
runCheck('08-bad-signature-tampered', () => {
  const v = loadVector('08-bad-signature-tampered.json');
  for (const c of v.cases) {
    const res = verifyOobEnvelope(hexToBytes(c.cbor_hex), {
      jwks,
      now: v.now,
      clockSkewSeconds: v.clock_skew_seconds,
    });
    assert.equal(res.ok, false, `Case ${c.name} MUST fail`);
    assert.equal(res.code, c.expected_error_code, `Case ${c.name}: expected ${c.expected_error_code}, got ${res.code}`);
  }
  return `${v.cases.length}/${v.cases.length} tampered/invalid signatures rejected`;
});

// --- Vector 09: Replayed Nonce & Non-Monotonic Seq ---
runCheck('09-replayed-nonce-and-seq', () => {
  const v = loadVector('09-replayed-nonce-and-seq.json');
  const replayState = createReplayState();
  for (const step of v.sequence) {
    const res = verifyOobEnvelope(hexToBytes(step.cbor_hex), {
      jwks,
      now: v.now,
      clockSkewSeconds: v.clock_skew_seconds,
      replayState,
    });
    if (step.expect === 'accept') {
      assert.equal(res.ok, true, `Step ${step.step} expected accept, got ${JSON.stringify(res)}`);
    } else {
      assert.equal(res.ok, false, `Step ${step.step} expected reject`);
      assert.equal(res.code, step.expected_error_code, `Step ${step.step}: expected ${step.expected_error_code}, got ${res.code}`);
    }
  }
  return 'Initial accepted; equal seq, lower seq, and reused nonce all rejected';
});

// --- Vector 10: Expired & Future Clock-Skew ---
runCheck('10-expired-and-future-skew', () => {
  const v = loadVector('10-expired-and-future-skew.json');
  for (const c of v.cases) {
    const res = verifyOobEnvelope(hexToBytes(c.cbor_hex), {
      jwks,
      now: v.now,
      clockSkewSeconds: v.clock_skew_seconds,
    });
    if (c.expect === 'accept') {
      assert.equal(res.ok, true, `Case ${c.name} expected accept, got ${JSON.stringify(res)}`);
    } else {
      assert.equal(res.ok, false, `Case ${c.name} expected reject`);
      assert.equal(res.code, c.expected_error_code, `Case ${c.name}: expected ${c.expected_error_code}, got ${res.code}`);
    }
  }
  return 'Within-300s accepted; expired, future-iat, and exp<iat rejected';
});

// --- Vector 11: Spoofed Transport Metadata ---
runCheck('11-spoofed-transport-metadata', () => {
  const v = loadVector('11-spoofed-transport-metadata.json');
  for (const c of v.cases) {
    const res = verifyOobEnvelope(hexToBytes(c.cbor_hex), {
      jwks,
      now: v.now,
      clockSkewSeconds: v.clock_skew_seconds,
      transportMetadata: c.untrusted_transport_metadata,
    });
    assert.equal(res.ok, false, `Case ${c.name} MUST fail despite carrier metadata`);
    assert.equal(res.code, c.expected_error_code, `Case ${c.name}: expected ${c.expected_error_code}, got ${res.code}`);
  }
  return `${v.cases.length}/${v.cases.length} spoofed SMS/LoRa/satcom metadata cases rejected fail-closed`;
});

// --- Vector 12: Invalid JWKS (Off-Curve, Revoked, Wrong Alg) & Alg Downgrade ---
runCheck('12-invalid-jwks-off-curve-and-alg-downgrade', () => {
  const v = loadVector('12-invalid-jwks-off-curve-and-alg-downgrade.json');
  for (const c of v.cases) {
    const res = verifyOobEnvelope(hexToBytes(c.cbor_hex), {
      jwks,
      recipientPrivateKeys,
      now: v.now,
      clockSkewSeconds: v.clock_skew_seconds,
    });
    assert.equal(res.ok, false, `Case ${c.name} MUST fail`);
    assert.equal(res.code, c.expected_error_code, `Case ${c.name}: expected ${c.expected_error_code}, got ${res.code}`);
  }
  return `${v.cases.length}/${v.cases.length} off-curve JWKS/epk, alg downgrade, and revoked key cases rejected`;
});

// --- Vector 13: Multi-Segment Corrupt, Truncated, Conflicting Duplicate ---
runCheck('13-multisegment-corrupt-truncated-duplicate', () => {
  const v = loadVector('13-multisegment-corrupt-truncated-duplicate.json');
  for (const c of v.cases) {
    let caught = null;
    try {
      if (c.framing === 'ascii') {
        reassembleAsciiFrames(c.segments);
      } else {
        reassembleBinaryFrames(c.segments_hex.map((h) => hexToBytes(h)));
      }
    } catch (err) {
      caught = err;
    }
    assert.ok(caught instanceof OobFramingError, `Case ${c.name} MUST throw OobFramingError`);
    assert.equal(caught.code, c.expected_error_code, `Case ${c.name}: expected ${c.expected_error_code}, got ${caught.code}`);
  }
  return `${v.cases.length}/${v.cases.length} corrupt CRC, truncated, duplicate conflict, and total mismatch rejected`;
});

// --- Vector 14: Non-Canonical CBOR ---
runCheck('14-non-canonical-cbor', () => {
  const v = loadVector('14-non-canonical-cbor.json');
  for (const c of v.cases) {
    const res = verifyOobEnvelope(hexToBytes(c.cbor_hex), {
      jwks,
      now: v.now,
      clockSkewSeconds: v.clock_skew_seconds,
    });
    assert.equal(res.ok, false, `Case ${c.name} MUST fail`);
    assert.equal(res.code, c.expected_error_code, `Case ${c.name}: expected ${c.expected_error_code}, got ${res.code}`);
  }
  return `${v.cases.length}/${v.cases.length} RFC 8949 §4.2 violations rejected fail-closed`;
});

// --- Regression: Pinned JWK missing/empty use or alg MUST fail closed (no key cross-use) ---
runCheck('REG-01-jwk-use-alg-fail-closed', () => {
  const v02 = loadVector('02-decide-res-signed.json');
  const v06 = loadVector('06-e2e-encrypted-roundtrip.json');

  const cloneJwksWithMutatedKey = (targetKid, mutator) => ({
    ...jwks,
    keys: jwks.keys.map((k) => {
      if (k.kid !== targetKid) return k;
      const copy = { ...k };
      mutator(copy);
      return copy;
    }),
  });

  // mode=1: missing use, empty use, missing alg, empty alg, wrong use="enc"
  for (const [label, mutator] of [
    ['mode1-missing-use', (k) => { delete k.use; }],
    ['mode1-empty-use', (k) => { k.use = ''; }],
    ['mode1-missing-alg', (k) => { delete k.alg; }],
    ['mode1-empty-alg', (k) => { k.alg = ''; }],
    ['mode1-cross-use-enc', (k) => { k.use = 'enc'; }],
  ]) {
    const res = verifyOobEnvelope(hexToBytes(v02.cbor_hex), {
      jwks: cloneJwksWithMutatedKey('node-alpha-sig-1', mutator),
      now: v02.now,
      clockSkewSeconds: v02.clock_skew_seconds,
    });
    assert.equal(res.ok, false, `${label} MUST fail closed`);
    assert.equal(res.code, 'oob.alg_disallowed', `${label}: expected oob.alg_disallowed, got ${res.code}`);
  }

  // mode=2: missing use, empty use, missing alg, empty alg, wrong use="sig"
  for (const [label, mutator] of [
    ['mode2-missing-use', (k) => { delete k.use; }],
    ['mode2-empty-use', (k) => { k.use = ''; }],
    ['mode2-missing-alg', (k) => { delete k.alg; }],
    ['mode2-empty-alg', (k) => { k.alg = ''; }],
    ['mode2-cross-use-sig', (k) => { k.use = 'sig'; }],
  ]) {
    const res = verifyOobEnvelope(hexToBytes(v06.outer_e2e_cbor_hex), {
      jwks: cloneJwksWithMutatedKey('node-beta-enc-1', mutator),
      recipientPrivateKeys,
      now: v06.now,
      clockSkewSeconds: v06.clock_skew_seconds,
    });
    assert.equal(res.ok, false, `${label} MUST fail closed`);
    assert.equal(res.code, 'oob.alg_disallowed', `${label}: expected oob.alg_disallowed, got ${res.code}`);
  }

  return '10/10 missing/empty/cross-use JWK use & alg cases rejected with oob.alg_disallowed';
});

// --- Zero-Drift Check ---
runCheck('DRIFT-01-generate-vectors-check', () => {
  execFileSync(process.execPath, [path.join(__dirname, 'generate-vectors.mjs'), '--check'], {
    stdio: 'pipe',
  });
  return '0 drift across test-jwks.json, test-private-keys.json, and all 14 vectors';
});

// --- Summary Output ---
console.log('\nPACT-OOB-1 Conformance Summary');
console.log('==============================');
for (const r of results) {
  console.log(`[${r.status}] ${r.id.padEnd(44)} ${r.detail}`);
}

console.log('\nWire Size & SMS Segment Budgets (Limits: <= 340B binary, <= 459 ASCII chars / 3 SMS)');
console.log('-------------------------------------------------------------------------------------');
for (const m of sizeMetrics) {
  console.log(
    `  ${m.name.padEnd(26)} ${String(m.bytes).padStart(3)} B binary  |  ${String(m.chars).padStart(3)} ASCII chars (${m.smsSegments} SMS segs)`,
  );
}

const failed = results.filter((r) => r.status === 'FAIL');
console.log(`\nTotal: ${results.length - failed.length}/${results.length} PASS`);
if (failed.length > 0) {
  process.exit(1);
}
