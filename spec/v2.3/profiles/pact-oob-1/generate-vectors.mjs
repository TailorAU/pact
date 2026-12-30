#!/usr/bin/env node
/**
 * PACT-OOB-1 Deterministic Conformance Vector Generator
 * Zero external dependencies — Node.js built-ins only.
 *
 * Usage:
 *   node spec/v2.3/profiles/pact-oob-1/generate-vectors.mjs          # Write test keys + 14 vectors
 *   node spec/v2.3/profiles/pact-oob-1/generate-vectors.mjs --check  # Verify 0 drift vs committed files
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  concatBytes,
  encodeDeterministicCbor,
} from './cbor-deterministic.mjs';
import {
  bigIntToBytes32,
  bytesToBigInt,
  bytesToHex,
  crc16CcittFalse,
  encodeBase64Url,
  encryptOobE2e,
  isOnP256Curve,
  P256_N,
  P256_P,
  p256PublicFromPrivate,
} from './oob-crypto.mjs';
import {
  encodeAsciiFrames,
  encodeBinaryFrames,
  encodeSingleAscii,
} from './oob-framing.mjs';
import { signOobEnvelope } from './oob-verifier.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VECTORS_DIR = path.join(__dirname, 'vectors');
const CHECK_MODE = process.argv.includes('--check');

// Fixed deterministic reference timestamp: 2026-12-15T00:00:00Z
const REF_NOW = 1797292800;

function sha256(str) {
  return new Uint8Array(crypto.createHash('sha256').update(str, 'utf8').digest());
}

/**
 * Derive a deterministic, synthetic TEST-ONLY P-256 private scalar in [1, n-1].
 * @param {string} label
 * @returns {{ d: bigint, dBytes: Uint8Array, pub: ReturnType<typeof p256PublicFromPrivate> }}
 */
function deriveTestP256Key(label) {
  const digest = sha256(`PACT-OOB-1-SYNTHETIC-TEST-KEY-DO-NOT-USE-IN-PRODUCTION:${label}`);
  const d = (bytesToBigInt(digest) % (P256_N - 1n)) + 1n;
  const dBytes = bigIntToBytes32(d);
  const pub = p256PublicFromPrivate(d);
  return { d, dBytes, pub };
}

function makePublicJwk(kid, key, extra) {
  return {
    kty: 'EC',
    crv: 'P-256',
    kid,
    x: encodeBase64Url(key.pub.x),
    y: encodeBase64Url(key.pub.y),
    ...extra,
  };
}

function makePrivateKeyRecord(kid, key, extra) {
  return {
    kid,
    kty: 'EC',
    crv: 'P-256',
    d_hex: bytesToHex(key.dBytes),
    d_b64url: encodeBase64Url(key.dBytes),
    x_hex: bytesToHex(key.pub.x),
    y_hex: bytesToHex(key.pub.y),
    pub_compressed_hex: bytesToHex(key.pub.compressed),
    ...extra,
  };
}

function buildAllArtifacts() {
  const nodeAlpha = deriveTestP256Key('node-alpha-sig-1');
  const operatorHuman = deriveTestP256Key('operator-human-1');
  const nodeBetaEnc = deriveTestP256Key('node-beta-enc-1');
  const nodeRevoked = deriveTestP256Key('node-revoked-1');
  const nodeWrongAlg = deriveTestP256Key('node-wrongalg-1');
  const epkVec06 = deriveTestP256Key('epk-test-vector-06');

  // Deliberately off-curve point for negative vector 12 (y + 1 mod p is NOT on NIST P-256)
  const offCurveBase = deriveTestP256Key('node-offcurve-base');
  const offCurveX = bytesToBigInt(offCurveBase.pub.x);
  const offCurveY = (bytesToBigInt(offCurveBase.pub.y) + 1n) % P256_P;
  if (isOnP256Curve(offCurveX, offCurveY)) {
    throw new Error('Expected off-curve test point to fail on-curve check');
  }

  // Deliberately off-curve 33-byte compressed epk (find smallest x where x^3 - 3x + b has no sqrt mod p)
  let offCurveEpkHex = null;
  for (let probe = 1n; probe < 100n; probe++) {
    const candidate = new Uint8Array(33);
    candidate[0] = 0x02;
    candidate.set(bigIntToBytes32(probe), 1);
    const rhs = (probe * probe * probe + (P256_P - 3n) * probe + 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn) % P256_P;
    // Euler criterion: rhs^((p-1)/2) mod p === p-1 means quadratic non-residue (not on curve)
    let base = rhs;
    let exp = (P256_P - 1n) >> 1n;
    let res = 1n;
    while (exp > 0n) {
      if (exp & 1n) res = (res * base) % P256_P;
      base = (base * base) % P256_P;
      exp >>= 1n;
    }
    if (res === P256_P - 1n) {
      offCurveEpkHex = bytesToHex(candidate);
      break;
    }
  }
  if (!offCurveEpkHex) throw new Error('Could not find off-curve compressed epk probe');

  const testJwks = {
    _notice: 'TEST-ONLY — NEVER USE IN PRODUCTION. Deterministic synthetic P-256 keys for PACT-OOB-1 conformance vectors.',
    profile: 'PACT-OOB-1',
    spec_version: '2.3-draft',
    keys: [
      makePublicJwk('node-alpha-sig-1', nodeAlpha, {
        use: 'sig',
        alg: 'ES256',
        pact_role: 'decision_node',
        status: 'active',
      }),
      makePublicJwk('operator-human-1', operatorHuman, {
        use: 'sig',
        alg: 'ES256',
        pact_role: 'human_principal',
        status: 'active',
      }),
      makePublicJwk('node-beta-enc-1', nodeBetaEnc, {
        use: 'enc',
        alg: 'ECDH-ES+A256GCM',
        pact_role: 'decision_node',
        status: 'active',
      }),
      makePublicJwk('node-revoked-1', nodeRevoked, {
        use: 'sig',
        alg: 'ES256',
        pact_role: 'decision_node',
        status: 'revoked',
        revoked_at: REF_NOW - 86400,
      }),
      {
        kty: 'EC',
        crv: 'P-256',
        kid: 'node-offcurve-1',
        x: encodeBase64Url(bigIntToBytes32(offCurveX)),
        y: encodeBase64Url(bigIntToBytes32(offCurveY)),
        use: 'sig',
        alg: 'ES256',
        pact_role: 'decision_node',
        status: 'active',
        _test_note: 'Deliberately off-curve P-256 point (y^2 != x^3 - 3x + b mod p) for negative vector 12.',
      },
      makePublicJwk('node-wrongalg-1', nodeWrongAlg, {
        use: 'sig',
        alg: 'RS256',
        pact_role: 'decision_node',
        status: 'active',
        _test_note: 'Deliberately mismatched alg=RS256 on EC P-256 key for negative vector 12.',
      }),
    ],
  };

  const testPrivateKeys = {
    _notice: 'TEST-ONLY — NEVER USE IN PRODUCTION. Publicly committed deterministic test scalars for cross-language reproduction.',
    profile: 'PACT-OOB-1',
    keys: [
      makePrivateKeyRecord('node-alpha-sig-1', nodeAlpha, { use: 'sig', alg: 'ES256' }),
      makePrivateKeyRecord('operator-human-1', operatorHuman, { use: 'sig', alg: 'ES256' }),
      makePrivateKeyRecord('node-beta-enc-1', nodeBetaEnc, { use: 'enc', alg: 'ECDH-ES+A256GCM' }),
      makePrivateKeyRecord('node-revoked-1', nodeRevoked, { use: 'sig', alg: 'ES256', status: 'revoked' }),
      makePrivateKeyRecord('epk-test-vector-06', epkVec06, {
        use: 'ephemeral_ecdh_test_vector_06',
        alg: 'ECDH-ES+A256GCM',
      }),
    ],
  };

  // --- Vector 01: Valid signed decide.req ---
  const v01Nonce = sha256('pact-oob-1:vec01:nonce').slice(0, 12);
  const v01PolicyDigest = sha256('pact-oob-1:policy:safety-gate-v1');
  const v01Body = new Map([
    [1, 'req-10001'],
    [2, 'site-grid-west-01/feeder-a'],
    [3, v01PolicyDigest],
    [4, new Map([['kv', 11], ['mode', 'island']])],
  ]);
  const v01Signed = signOobEnvelope({
    kid: 'node-alpha-sig-1',
    type: 1,
    seq: 1,
    nonce: v01Nonce,
    iat: REF_NOW,
    exp: REF_NOW + 300,
    body: v01Body,
    privateKeyBytes32: nodeAlpha.dBytes,
  });

  const vec01 = {
    id: '01-decide-req-signed',
    description: 'Valid signed mode=1 decide.req (type 1) from enrolled decision node',
    expect: 'accept',
    now: REF_NOW,
    clock_skew_seconds: 300,
    envelope_fields: {
      v: 1,
      mode: 1,
      alg: 'ES256',
      kid: 'node-alpha-sig-1',
      type: 1,
      type_name: 'decide.req',
      seq: 1,
      nonce_hex: bytesToHex(v01Nonce),
      iat: REF_NOW,
      exp: REF_NOW + 300,
      body: {
        req_id: 'req-10001',
        subject_ref: 'site-grid-west-01/feeder-a',
        policy_digest_hex: bytesToHex(v01PolicyDigest),
        params: { kv: 11, mode: 'island' },
      },
    },
    sig_structure_hex: bytesToHex(v01Signed.sigStructureBytes),
    sig_p1363_hex: bytesToHex(v01Signed.sig),
    cbor_hex: bytesToHex(v01Signed.cborBytes),
    cbor_bytes: v01Signed.cborBytes.length,
    ascii_p1: v01Signed.asciiP1,
    ascii_p1_chars: v01Signed.asciiP1.length,
  };

  // --- Vector 02: Valid signed decide.res (+ negative execution_authorised=true sub-case) ---
  const v02Nonce = sha256('pact-oob-1:vec02:nonce-r1').slice(0, 12);
  const v02ReceiptHash = sha256('pact-oob-1:receipt:req-0001:allow:r1');
  const v02Body = new Map([
    [1, 'req-10001'],
    [2, 'allow'],
    [3, 37],
    [4, v02ReceiptHash],
    [5, false],
  ]);
  const v02Signed = signOobEnvelope({
    kid: 'node-alpha-sig-1',
    type: 2,
    seq: 2,
    nonce: v02Nonce,
    iat: REF_NOW + 1,
    exp: REF_NOW + 361,
    body: v02Body,
    privateKeyBytes32: nodeAlpha.dBytes,
  });

  // Negative §25 boundary case: cryptographically valid signature, but execution_authorised=true
  const v02BadBody = new Map([
    [1, 'req-10001'],
    [2, 'allow'],
    [3, 37],
    [4, v02ReceiptHash],
    [5, true],
  ]);
  const v02BadSigned = signOobEnvelope({
    kid: 'node-alpha-sig-1',
    type: 2,
    seq: 3,
    nonce: sha256('pact-oob-1:vec02:bad-nonce').slice(0, 12),
    iat: REF_NOW + 2,
    exp: REF_NOW + 302,
    body: v02BadBody,
    privateKeyBytes32: nodeAlpha.dBytes,
  });

  const vec02 = {
    id: '02-decide-res-signed',
    description: 'Valid signed mode=1 decide.res (type 2) with execution_authorised=false + PACT §25 negative boundary check',
    expect: 'accept',
    now: REF_NOW + 2,
    clock_skew_seconds: 300,
    envelope_fields: {
      v: 1,
      mode: 1,
      alg: 'ES256',
      kid: 'node-alpha-sig-1',
      type: 2,
      type_name: 'decide.res',
      seq: 2,
      nonce_hex: bytesToHex(v02Nonce),
      iat: REF_NOW + 1,
      exp: REF_NOW + 361,
      body: {
        req_id: 'req-10001',
        verdict: 'allow',
        latency_ms: 37,
        receipt_hash_hex: bytesToHex(v02ReceiptHash),
        execution_authorised: false,
      },
    },
    sig_structure_hex: bytesToHex(v02Signed.sigStructureBytes),
    sig_p1363_hex: bytesToHex(v02Signed.sig),
    cbor_hex: bytesToHex(v02Signed.cborBytes),
    cbor_bytes: v02Signed.cborBytes.length,
    ascii_p1: v02Signed.asciiP1,
    ascii_p1_chars: v02Signed.asciiP1.length,
    negative_execution_boundary_subcase: {
      description: 'Cryptographically valid decide.res with execution_authorised=true MUST fail closed (PACT §25)',
      expect: 'reject',
      expected_error_code: 'oob.execution_boundary_violation',
      cbor_hex: bytesToHex(v02BadSigned.cborBytes),
      ascii_p1: v02BadSigned.asciiP1,
    },
  };

  // --- Vector 03: Valid signed mandate.revoke / kill (PACT §25) ---
  const v03Nonce = sha256('pact-oob-1:vec03:nonce').slice(0, 12);
  const v03Body = new Map([
    [1, 'node_estop'],
    [2, 'node-alpha-01'],
    [3, 'operator_emergency_halt'],
    [4, REF_NOW + 5],
  ]);
  const v03Signed = signOobEnvelope({
    kid: 'operator-human-1',
    type: 3,
    seq: 1,
    nonce: v03Nonce,
    iat: REF_NOW + 5,
    exp: REF_NOW + 305,
    body: v03Body,
    privateKeyBytes32: operatorHuman.dBytes,
  });

  const vec03 = {
    id: '03-mandate-revoke-kill',
    description: 'Valid signed mode=1 mandate.revoke / kill (type 3, PACT §25 emergency stop)',
    expect: 'accept',
    now: REF_NOW + 5,
    clock_skew_seconds: 300,
    envelope_fields: {
      v: 1,
      mode: 1,
      alg: 'ES256',
      kid: 'operator-human-1',
      type: 3,
      type_name: 'mandate.revoke',
      seq: 1,
      nonce_hex: bytesToHex(v03Nonce),
      iat: REF_NOW + 5,
      exp: REF_NOW + 305,
      body: {
        target_kind: 'node_estop',
        target_id: 'node-alpha-01',
        reason_code: 'operator_emergency_halt',
        effective_at: REF_NOW + 5,
      },
    },
    sig_structure_hex: bytesToHex(v03Signed.sigStructureBytes),
    sig_p1363_hex: bytesToHex(v03Signed.sig),
    cbor_hex: bytesToHex(v03Signed.cborBytes),
    cbor_bytes: v03Signed.cborBytes.length,
    ascii_p1: v03Signed.asciiP1,
    ascii_p1_chars: v03Signed.asciiP1.length,
  };

  // --- Vector 04: Valid signed escalate.req (type 4) + escalate.ack (type 5) ---
  const v04ChallengeNonce = sha256('pact-oob-1:vec04:challenge').slice(0, 16);
  const v04ActionDigest = sha256('pact-oob-1:vec04:action:isolate-breaker-04');

  const v04ReqNonce = sha256('pact-oob-1:vec04:req-nonce').slice(0, 12);
  const v04ReqBody = new Map([
    [1, 'esc-0042'],
    [2, v04ChallengeNonce],
    [3, v04ActionDigest],
    [4, 'Isolate feeder breaker 04 during comms outage'],
  ]);
  const v04ReqSigned = signOobEnvelope({
    kid: 'node-alpha-sig-1',
    type: 4,
    seq: 4,
    nonce: v04ReqNonce,
    iat: REF_NOW + 10,
    exp: REF_NOW + 610,
    body: v04ReqBody,
    privateKeyBytes32: nodeAlpha.dBytes,
  });

  const v04AckNonce = sha256('pact-oob-1:vec04:ack-nonce').slice(0, 12);
  const v04AckBody = new Map([
    [1, 'esc-0042'],
    [2, v04ChallengeNonce],
    [3, v04ActionDigest],
    [4, 'approve'],
    [5, 'operator-human-1'],
  ]);
  const v04AckSigned = signOobEnvelope({
    kid: 'operator-human-1',
    type: 5,
    seq: 2,
    nonce: v04AckNonce,
    iat: REF_NOW + 25,
    exp: REF_NOW + 625,
    body: v04AckBody,
    privateKeyBytes32: operatorHuman.dBytes,
  });

  // Negative sub-case: escalate.ack signed by non-human decision_node key MUST fail closed
  const v04BadAckBody = new Map([
    [1, 'esc-0042'],
    [2, v04ChallengeNonce],
    [3, v04ActionDigest],
    [4, 'approve'],
    [5, 'node-alpha-sig-1'],
  ]);
  const v04BadAckSigned = signOobEnvelope({
    kid: 'node-alpha-sig-1',
    type: 5,
    seq: 5,
    nonce: sha256('pact-oob-1:vec04:bad-ack-nonce').slice(0, 12),
    iat: REF_NOW + 26,
    exp: REF_NOW + 626,
    body: v04BadAckBody,
    privateKeyBytes32: nodeAlpha.dBytes,
  });

  const vec04 = {
    id: '04-escalate-req-and-ack',
    description: 'Valid signed escalate.req (type 4) and paired human-principal escalate.ack (type 5) with §20.6 challenge binding',
    expect: 'accept',
    now: REF_NOW + 30,
    clock_skew_seconds: 300,
    escalate_req: {
      envelope_fields: {
        v: 1,
        mode: 1,
        alg: 'ES256',
        kid: 'node-alpha-sig-1',
        type: 4,
        type_name: 'escalate.req',
        seq: 4,
        nonce_hex: bytesToHex(v04ReqNonce),
        iat: REF_NOW + 10,
        exp: REF_NOW + 610,
        body: {
          escalation_id: 'esc-0042',
          challenge_nonce_hex: bytesToHex(v04ChallengeNonce),
          action_digest_hex: bytesToHex(v04ActionDigest),
          summary: 'Isolate feeder breaker 04 during comms outage',
        },
      },
      sig_structure_hex: bytesToHex(v04ReqSigned.sigStructureBytes),
      sig_p1363_hex: bytesToHex(v04ReqSigned.sig),
      cbor_hex: bytesToHex(v04ReqSigned.cborBytes),
      cbor_bytes: v04ReqSigned.cborBytes.length,
      ascii_p1: v04ReqSigned.asciiP1,
      ascii_p1_chars: v04ReqSigned.asciiP1.length,
    },
    escalate_ack: {
      envelope_fields: {
        v: 1,
        mode: 1,
        alg: 'ES256',
        kid: 'operator-human-1',
        type: 5,
        type_name: 'escalate.ack',
        seq: 2,
        nonce_hex: bytesToHex(v04AckNonce),
        iat: REF_NOW + 25,
        exp: REF_NOW + 625,
        body: {
          escalation_id: 'esc-0042',
          challenge_nonce_hex: bytesToHex(v04ChallengeNonce),
          action_digest_hex: bytesToHex(v04ActionDigest),
          decision: 'approve',
          principal_kid: 'operator-human-1',
        },
      },
      sig_structure_hex: bytesToHex(v04AckSigned.sigStructureBytes),
      sig_p1363_hex: bytesToHex(v04AckSigned.sig),
      cbor_hex: bytesToHex(v04AckSigned.cborBytes),
      cbor_bytes: v04AckSigned.cborBytes.length,
      ascii_p1: v04AckSigned.asciiP1,
      ascii_p1_chars: v04AckSigned.asciiP1.length,
    },
    negative_non_human_ack_subcase: {
      description: 'escalate.ack signed by a decision_node key instead of a human_principal key MUST fail closed',
      expect: 'reject',
      expected_error_code: 'oob.escalation_binding_mismatch',
      cbor_hex: bytesToHex(v04BadAckSigned.cborBytes),
    },
  };

  // --- Vector 05: Valid signed audit.anchor (type 6) ---
  const v05Nonce = sha256('pact-oob-1:vec05:nonce').slice(0, 12);
  const v05MerkleRoot = sha256('pact-oob-1:vec05:merkle-root-h128');
  const v05PrevAnchor = sha256('pact-oob-1:vec05:prev-anchor-h127');
  const v05Body = new Map([
    [1, 'chain-local-01'],
    [2, 128],
    [3, v05MerkleRoot],
    [4, v05PrevAnchor],
    [5, 256],
    [6, REF_NOW + 60],
  ]);
  const v05Signed = signOobEnvelope({
    kid: 'node-alpha-sig-1',
    type: 6,
    seq: 6,
    nonce: v05Nonce,
    iat: REF_NOW + 60,
    exp: REF_NOW + 3660,
    body: v05Body,
    privateKeyBytes32: nodeAlpha.dBytes,
  });

  const vec05 = {
    id: '05-audit-anchor-signed',
    description: 'Valid signed mode=1 audit.anchor (type 6) tamper-evidence checkpoint',
    expect: 'accept',
    now: REF_NOW + 65,
    clock_skew_seconds: 300,
    envelope_fields: {
      v: 1,
      mode: 1,
      alg: 'ES256',
      kid: 'node-alpha-sig-1',
      type: 6,
      type_name: 'audit.anchor',
      seq: 6,
      nonce_hex: bytesToHex(v05Nonce),
      iat: REF_NOW + 60,
      exp: REF_NOW + 3660,
      body: {
        chain_id: 'chain-local-01',
        height: 128,
        merkle_root_hex: bytesToHex(v05MerkleRoot),
        prev_anchor_hash_hex: bytesToHex(v05PrevAnchor),
        event_count: 256,
        anchored_at: REF_NOW + 60,
      },
    },
    sig_structure_hex: bytesToHex(v05Signed.sigStructureBytes),
    sig_p1363_hex: bytesToHex(v05Signed.sig),
    cbor_hex: bytesToHex(v05Signed.cborBytes),
    cbor_bytes: v05Signed.cborBytes.length,
    ascii_p1: v05Signed.asciiP1,
    ascii_p1_chars: v05Signed.asciiP1.length,
  };

  // --- Vector 06: Full E2E Encrypted Round-Trip (mode=2 wrapping mode=1 decide.res) ---
  const v06Iv = sha256('pact-oob-1:vec06:gcm-iv').slice(0, 12);
  const recipientJwk = testJwks.keys.find((k) => k.kid === 'node-beta-enc-1');
  const v06Encrypted = encryptOobE2e({
    plaintextSignedEnvelopeBytes: v02Signed.cborBytes,
    rkid: 'node-beta-enc-1',
    recipientJwk,
    ephemeralPrivateKeyBytes32: epkVec06.dBytes,
    ivBytes12: v06Iv,
  });
  const v06Ascii = encodeSingleAscii(v06Encrypted.cborBytes);

  // Tampered GCM tag negative sub-case
  const v06TamperedTagBytes = v06Encrypted.cborBytes.slice();
  v06TamperedTagBytes[v06TamperedTagBytes.length - 1] ^= 0x01;

  const vec06 = {
    id: '06-e2e-encrypted-roundtrip',
    description: 'Valid mode=2 E2E Sign-then-Encrypt (ECDH-ES+A256GCM) wrapping mode=1 signed decide.res with full HKDF/AAD intermediates',
    expect: 'accept',
    now: REF_NOW + 2,
    clock_skew_seconds: 300,
    rkid: 'node-beta-enc-1',
    epk_test_key_id: 'epk-test-vector-06',
    inner_signed_cbor_hex: bytesToHex(v02Signed.cborBytes),
    inner_signed_bytes: v02Signed.cborBytes.length,
    epk_compressed_hex: bytesToHex(v06Encrypted.intermediates.epk_compressed),
    shared_secret_hex: bytesToHex(v06Encrypted.intermediates.shared_secret),
    salt_hex: bytesToHex(v06Encrypted.intermediates.salt),
    info_hex: bytesToHex(v06Encrypted.intermediates.info),
    aad_hex: bytesToHex(v06Encrypted.intermediates.aad),
    cek_hex: bytesToHex(v06Encrypted.intermediates.cek),
    iv_hex: bytesToHex(v06Encrypted.intermediates.iv),
    ct_hex: bytesToHex(v06Encrypted.intermediates.ct),
    tag_hex: bytesToHex(v06Encrypted.intermediates.tag),
    outer_e2e_cbor_hex: bytesToHex(v06Encrypted.cborBytes),
    outer_e2e_bytes: v06Encrypted.cborBytes.length,
    ascii_p1: v06Ascii,
    ascii_p1_chars: v06Ascii.length,
    negative_tampered_tag_subcase: {
      description: 'Flipping 1 bit in AES-256-GCM authentication tag MUST fail closed',
      expect: 'reject',
      expected_error_code: 'oob.e2e_decrypt_failed',
      outer_e2e_cbor_hex: bytesToHex(v06TamperedTagBytes),
    },
  };

  // --- Vector 07: Multi-Segment Reassembly Valid (ASCII P1F.* & Binary, delivered out-of-order) ---
  const v07FrameId = sha256('pact-oob-1:vec07:frame-id').slice(0, 4);
  const v07Payload = v06Encrypted.cborBytes; // E2E envelope (260-300B) splits cleanly into 3-4 segments
  const v07AsciiCanonical = encodeAsciiFrames(v07Payload, v07FrameId, 110);
  // Deterministic out-of-order permutation
  const perm = (arr) => {
    if (arr.length === 4) return [arr[2], arr[0], arr[3], arr[1]];
    if (arr.length === 3) return [arr[2], arr[0], arr[1]];
    return [...arr].reverse();
  };
  const v07AsciiDelivered = perm(v07AsciiCanonical);
  const v07BinCanonical = encodeBinaryFrames(v07Payload, v07FrameId, 95);
  const v07BinDelivered = perm(v07BinCanonical);

  const vec07 = {
    id: '07-multisegment-reassembly-valid',
    description: 'Valid out-of-order multi-segment reassembly for both ASCII (P1F.*) and compact 10-byte binary frames, followed by full E2E decrypt + ES256 verify',
    expect: 'accept',
    now: REF_NOW + 2,
    clock_skew_seconds: 300,
    rkid: 'node-beta-enc-1',
    frame_id_hex: bytesToHex(v07FrameId),
    frame_id_b64url: encodeBase64Url(v07FrameId),
    expected_payload_cbor_hex: bytesToHex(v07Payload),
    expected_payload_bytes: v07Payload.length,
    ascii_max_chunk_chars: 110,
    ascii_segment_count: v07AsciiCanonical.length,
    ascii_segments_canonical: v07AsciiCanonical,
    ascii_segments_out_of_order: v07AsciiDelivered,
    binary_max_chunk_bytes: 95,
    binary_segment_count: v07BinCanonical.length,
    binary_segments_canonical_hex: v07BinCanonical.map((b) => bytesToHex(b)),
    binary_segments_out_of_order_hex: v07BinDelivered.map((b) => bytesToHex(b)),
  };

  // --- Vector 08: Bad Signature / Tampered Payload ---
  // Case A: 1-bit flip in sig
  const v08FlippedSig = v02Signed.sig.slice();
  v08FlippedSig[63] ^= 0x01;
  const v08MapBadSig = new Map(v02Signed.envelopeMap);
  v08MapBadSig.set(11, v08FlippedSig);
  const v08BadSigBytes = encodeDeterministicCbor(v08MapBadSig);

  // Case B: tampered body (verdict changed from "allow" to "deny" without re-signing)
  const v08TamperedBody = new Map(v02Body);
  v08TamperedBody.set(2, 'deny');
  const v08MapTamperedBody = new Map(v02Signed.envelopeMap);
  v08MapTamperedBody.set(10, v08TamperedBody);
  const v08TamperedBodyBytes = encodeDeterministicCbor(v08MapTamperedBody);

  // Case C: all-zero 64-byte P1363 signature (r = 0, s = 0 out of [1, n-1])
  const v08MapZeroSig = new Map(v02Signed.envelopeMap);
  v08MapZeroSig.set(11, new Uint8Array(64));
  const v08ZeroSigBytes = encodeDeterministicCbor(v08MapZeroSig);

  const vec08 = {
    id: '08-bad-signature-tampered',
    description: 'Tampered signature bit, tampered body verdict, and r=0/s=0 P1363 signature MUST all fail closed',
    expect: 'reject',
    now: REF_NOW + 2,
    clock_skew_seconds: 300,
    cases: [
      {
        name: 'sig_bit_flip',
        expected_error_code: 'oob.invalid_signature',
        cbor_hex: bytesToHex(v08BadSigBytes),
        ascii_p1: encodeSingleAscii(v08BadSigBytes),
      },
      {
        name: 'tampered_body_verdict',
        expected_error_code: 'oob.invalid_signature',
        cbor_hex: bytesToHex(v08TamperedBodyBytes),
        ascii_p1: encodeSingleAscii(v08TamperedBodyBytes),
      },
      {
        name: 'zero_p1363_r_and_s',
        expected_error_code: 'oob.invalid_signature',
        cbor_hex: bytesToHex(v08ZeroSigBytes),
        ascii_p1: encodeSingleAscii(v08ZeroSigBytes),
      },
    ],
  };

  // --- Vector 09: Replayed Nonce & Non-Monotonic Seq ---
  const v09NonceA = sha256('pact-oob-1:vec09:nonce-a').slice(0, 12);
  const v09NonceB = sha256('pact-oob-1:vec09:nonce-b').slice(0, 12);
  const v09NonceC = sha256('pact-oob-1:vec09:nonce-c').slice(0, 12);

  const v09Msg1 = signOobEnvelope({
    kid: 'node-alpha-sig-1',
    type: 2,
    seq: 10,
    nonce: v09NonceA,
    iat: REF_NOW + 10,
    exp: REF_NOW + 310,
    body: v02Body,
    privateKeyBytes32: nodeAlpha.dBytes,
  });
  const v09SameSeq = signOobEnvelope({
    kid: 'node-alpha-sig-1',
    type: 2,
    seq: 10,
    nonce: v09NonceB,
    iat: REF_NOW + 11,
    exp: REF_NOW + 311,
    body: v02Body,
    privateKeyBytes32: nodeAlpha.dBytes,
  });
  const v09LowerSeq = signOobEnvelope({
    kid: 'node-alpha-sig-1',
    type: 2,
    seq: 9,
    nonce: v09NonceC,
    iat: REF_NOW + 12,
    exp: REF_NOW + 312,
    body: v02Body,
    privateKeyBytes32: nodeAlpha.dBytes,
  });
  const v09ReplayedNonce = signOobEnvelope({
    kid: 'node-alpha-sig-1',
    type: 2,
    seq: 11,
    nonce: v09NonceA,
    iat: REF_NOW + 13,
    exp: REF_NOW + 313,
    body: v02Body,
    privateKeyBytes32: nodeAlpha.dBytes,
  });

  const vec09 = {
    id: '09-replayed-nonce-and-seq',
    description: 'Stateful per-kid replay protection rejects equal seq, lower seq, and reused nonce even with incremented seq',
    now: REF_NOW + 15,
    clock_skew_seconds: 300,
    sequence: [
      {
        step: 'initial_valid',
        seq: 10,
        nonce_hex: bytesToHex(v09NonceA),
        expect: 'accept',
        cbor_hex: bytesToHex(v09Msg1.cborBytes),
      },
      {
        step: 'duplicate_seq_fresh_nonce',
        seq: 10,
        nonce_hex: bytesToHex(v09NonceB),
        expect: 'reject',
        expected_error_code: 'oob.replay_seq',
        cbor_hex: bytesToHex(v09SameSeq.cborBytes),
      },
      {
        step: 'lower_seq_fresh_nonce',
        seq: 9,
        nonce_hex: bytesToHex(v09NonceC),
        expect: 'reject',
        expected_error_code: 'oob.replay_seq',
        cbor_hex: bytesToHex(v09LowerSeq.cborBytes),
      },
      {
        step: 'higher_seq_replayed_nonce',
        seq: 11,
        nonce_hex: bytesToHex(v09NonceA),
        expect: 'reject',
        expected_error_code: 'oob.replay_nonce',
        cbor_hex: bytesToHex(v09ReplayedNonce.cborBytes),
      },
    ],
  };

  // --- Vector 10: Expired & Future Clock-Skew Window ---
  const v10Now = REF_NOW + 1000;
  const v10WithinSkew = signOobEnvelope({
    kid: 'node-alpha-sig-1',
    type: 2,
    seq: 20,
    nonce: sha256('pact-oob-1:vec10:within').slice(0, 12),
    iat: v10Now - 500,
    exp: v10Now - 250, // expired 250s ago, within 300s skew -> ACCEPT
    body: v02Body,
    privateKeyBytes32: nodeAlpha.dBytes,
  });
  const v10Expired = signOobEnvelope({
    kid: 'node-alpha-sig-1',
    type: 2,
    seq: 21,
    nonce: sha256('pact-oob-1:vec10:expired').slice(0, 12),
    iat: v10Now - 600,
    exp: v10Now - 301, // 1s past 300s skew -> REJECT
    body: v02Body,
    privateKeyBytes32: nodeAlpha.dBytes,
  });
  const v10FutureIat = signOobEnvelope({
    kid: 'node-alpha-sig-1',
    type: 2,
    seq: 22,
    nonce: sha256('pact-oob-1:vec10:future').slice(0, 12),
    iat: v10Now + 301, // 1s beyond +300s future skew -> REJECT
    exp: v10Now + 601,
    body: v02Body,
    privateKeyBytes32: nodeAlpha.dBytes,
  });
  const v10Inverted = signOobEnvelope({
    kid: 'node-alpha-sig-1',
    type: 2,
    seq: 23,
    nonce: sha256('pact-oob-1:vec10:inverted').slice(0, 12),
    iat: v10Now,
    exp: v10Now - 10, // exp < iat -> REJECT
    body: v02Body,
    privateKeyBytes32: nodeAlpha.dBytes,
  });

  const vec10 = {
    id: '10-expired-and-future-skew',
    description: 'Bounded UTC iat/exp enforcement with 300s offline clock-skew tolerance',
    now: v10Now,
    clock_skew_seconds: 300,
    cases: [
      {
        name: 'within_300s_skew_accepted',
        expect: 'accept',
        iat: v10Now - 500,
        exp: v10Now - 250,
        cbor_hex: bytesToHex(v10WithinSkew.cborBytes),
      },
      {
        name: 'expired_beyond_300s_skew',
        expect: 'reject',
        expected_error_code: 'oob.expired',
        iat: v10Now - 600,
        exp: v10Now - 301,
        cbor_hex: bytesToHex(v10Expired.cborBytes),
      },
      {
        name: 'future_iat_beyond_300s_skew',
        expect: 'reject',
        expected_error_code: 'oob.not_yet_valid',
        iat: v10Now + 301,
        exp: v10Now + 601,
        cbor_hex: bytesToHex(v10FutureIat.cborBytes),
      },
      {
        name: 'inverted_exp_before_iat',
        expect: 'reject',
        expected_error_code: 'oob.clock_window_invalid',
        iat: v10Now,
        exp: v10Now - 10,
        cbor_hex: bytesToHex(v10Inverted.cborBytes),
      },
    ],
  };

  // --- Vector 11: Spoofed Transport Metadata (Untrusted Transport Isolation) ---
  const v11UnenrolledKey = deriveTestP256Key('node-rogue-99-not-in-jwks');
  const v11UnenrolledSigned = signOobEnvelope({
    kid: 'node-rogue-99',
    type: 3,
    seq: 1,
    nonce: sha256('pact-oob-1:vec11:rogue').slice(0, 12),
    iat: REF_NOW,
    exp: REF_NOW + 300,
    body: v03Body,
    privateKeyBytes32: v11UnenrolledKey.dBytes,
  });
  const v11RevokedSigned = signOobEnvelope({
    kid: 'node-revoked-1',
    type: 3,
    seq: 1,
    nonce: sha256('pact-oob-1:vec11:revoked').slice(0, 12),
    iat: REF_NOW,
    exp: REF_NOW + 300,
    body: v03Body,
    privateKeyBytes32: nodeRevoked.dBytes,
  });

  const vec11 = {
    id: '11-spoofed-transport-metadata',
    description: 'Carrier/transport metadata (SMS MSISDN, LoRa DevEUI, satellite IMEI) MUST NEVER authenticate or authorize an envelope',
    expect: 'reject',
    now: REF_NOW + 5,
    clock_skew_seconds: 300,
    cases: [
      {
        name: 'trusted_sms_msisdn_with_forged_sig',
        untrusted_transport_metadata: {
          channel: 'sms',
          sender_msisdn: '+15550199999',
          carrier_verified_flag: true,
        },
        expected_error_code: 'oob.invalid_signature',
        cbor_hex: bytesToHex(v08BadSigBytes),
      },
      {
        name: 'trusted_lora_deveui_with_unenrolled_kid',
        untrusted_transport_metadata: {
          channel: 'lora_au915',
          dev_eui: '0000000000000001',
          rssi_dbm: -72,
        },
        expected_error_code: 'oob.kid_unknown',
        cbor_hex: bytesToHex(v11UnenrolledSigned.cborBytes),
      },
      {
        name: 'trusted_satcom_imei_with_revoked_kid',
        untrusted_transport_metadata: {
          channel: 'satcom_sbd',
          imei: '000000000000000',
        },
        expected_error_code: 'oob.kid_revoked',
        cbor_hex: bytesToHex(v11RevokedSigned.cborBytes),
      },
    ],
  };

  // --- Vector 12: Invalid JWKS (Off-Curve, Revoked, Wrong Alg) & Algorithm Downgrade ---
  const v12OffCurveEnv = signOobEnvelope({
    kid: 'node-offcurve-1',
    type: 2,
    seq: 30,
    nonce: sha256('pact-oob-1:vec12:offcurve').slice(0, 12),
    iat: REF_NOW,
    exp: REF_NOW + 300,
    body: v02Body,
    privateKeyBytes32: offCurveBase.dBytes,
  });

  // alg: "none" downgrade
  const v12AlgNoneMap = new Map(v02Signed.envelopeMap);
  v12AlgNoneMap.set(3, 'none');
  const v12AlgNoneBytes = encodeDeterministicCbor(v12AlgNoneMap);

  // alg: "HS256" downgrade
  const v12AlgHs256Map = new Map(v02Signed.envelopeMap);
  v12AlgHs256Map.set(3, 'HS256');
  const v12AlgHs256Bytes = encodeDeterministicCbor(v12AlgHs256Map);

  // JWKS key with disallowed alg: "RS256"
  const v12WrongAlgJwksEnv = signOobEnvelope({
    kid: 'node-wrongalg-1',
    type: 2,
    seq: 31,
    nonce: sha256('pact-oob-1:vec12:wrongalg').slice(0, 12),
    iat: REF_NOW,
    exp: REF_NOW + 300,
    body: v02Body,
    privateKeyBytes32: nodeWrongAlg.dBytes,
  });

  // Off-curve epk in mode=2 E2E envelope
  const v12OffCurveE2eMap = new Map(v06Encrypted.envelopeMap);
  v12OffCurveE2eMap.set(5, Buffer.from(offCurveEpkHex, 'hex'));
  const v12OffCurveE2eBytes = encodeDeterministicCbor(v12OffCurveE2eMap);

  const vec12 = {
    id: '12-invalid-jwks-off-curve-and-alg-downgrade',
    description: 'Explicit NIST P-256 on-curve checks (JWKS + E2E epk), alg whitelist enforcement, and revoked-key rejection',
    expect: 'reject',
    now: REF_NOW + 5,
    clock_skew_seconds: 300,
    rkid: 'node-beta-enc-1',
    cases: [
      {
        name: 'jwks_key_off_p256_curve',
        kid: 'node-offcurve-1',
        expected_error_code: 'oob.key_off_curve',
        cbor_hex: bytesToHex(v12OffCurveEnv.cborBytes),
      },
      {
        name: 'envelope_alg_none_downgrade',
        expected_error_code: 'oob.alg_disallowed',
        cbor_hex: bytesToHex(v12AlgNoneBytes),
      },
      {
        name: 'envelope_alg_hs256_downgrade',
        expected_error_code: 'oob.alg_disallowed',
        cbor_hex: bytesToHex(v12AlgHs256Bytes),
      },
      {
        name: 'jwks_key_disallowed_alg_rs256',
        kid: 'node-wrongalg-1',
        expected_error_code: 'oob.alg_disallowed',
        cbor_hex: bytesToHex(v12WrongAlgJwksEnv.cborBytes),
      },
      {
        name: 'jwks_key_revoked',
        kid: 'node-revoked-1',
        expected_error_code: 'oob.kid_revoked',
        cbor_hex: bytesToHex(v11RevokedSigned.cborBytes),
      },
      {
        name: 'e2e_epk_off_p256_curve',
        epk_compressed_hex: offCurveEpkHex,
        expected_error_code: 'oob.key_off_curve',
        cbor_hex: bytesToHex(v12OffCurveE2eBytes),
      },
    ],
  };

  // --- Vector 13: Multi-Segment Corrupt, Truncated, Conflicting Duplicate, Mismatched Total ---
  // Corrupt CRC on ASCII segment 1 (flip last hex char of crc)
  const v13CorruptAsciiSeg0 = v07AsciiCanonical[0].replace(
    /^(P1F\.[A-Za-z0-9_-]{6}\.\d+\/\d+\.)([0-9a-f]{4})(\..+)$/,
    (_, p1, crc, p3) => {
      const flipped = ((parseInt(crc, 16) ^ 0x0001) & 0xffff).toString(16).padStart(4, '0');
      return `${p1}${flipped}${p3}`;
    },
  );

  // Conflicting duplicate seq=2 with a valid CRC over altered chunk
  const seg2Parts = v07AsciiCanonical[1].split('.');
  const altChunk = (seg2Parts[4][0] === 'A' ? 'B' : 'A') + seg2Parts[4].slice(1);
  const altCrcInput = `${seg2Parts[1]}.${seg2Parts[2]}.${altChunk}`;
  const altCrcHex = crc16CcittFalse(new TextEncoder().encode(altCrcInput)).toString(16).padStart(4, '0');
  const v13ConflictingDupSeg2 = `P1F.${seg2Parts[1]}.${seg2Parts[2]}.${altCrcHex}.${altChunk}`;

  // Mismatched total on segment 2 (claims total = total + 1 with valid CRC)
  const wrongTotal = v07AsciiCanonical.length + 1;
  const wrongTotalCrcInput = `${seg2Parts[1]}.2/${wrongTotal}.${seg2Parts[4]}`;
  const wrongTotalCrcHex = crc16CcittFalse(new TextEncoder().encode(wrongTotalCrcInput))
    .toString(16)
    .padStart(4, '0');
  const v13MismatchedTotalSeg2 = `P1F.${seg2Parts[1]}.2/${wrongTotal}.${wrongTotalCrcHex}.${seg2Parts[4]}`;

  // Corrupt binary frame CRC (flip 1 bit in last payload byte)
  const v13CorruptBinSeg0 = v07BinCanonical[0].slice();
  v13CorruptBinSeg0[v13CorruptBinSeg0.length - 1] ^= 0x01;

  const vec13 = {
    id: '13-multisegment-corrupt-truncated-duplicate',
    description: 'Multi-segment reassembler fails closed on corrupt CRC-16, truncated sets, conflicting duplicate seq, and mismatched total',
    expect: 'reject',
    cases: [
      {
        name: 'ascii_corrupt_crc16',
        framing: 'ascii',
        expected_error_code: 'oob.frame_crc_mismatch',
        segments: [v13CorruptAsciiSeg0, ...v07AsciiCanonical.slice(1)],
      },
      {
        name: 'ascii_truncated_missing_segment',
        framing: 'ascii',
        expected_error_code: 'oob.frame_incomplete',
        segments: [v07AsciiCanonical[0], v07AsciiCanonical[v07AsciiCanonical.length - 1]],
      },
      {
        name: 'ascii_conflicting_duplicate_seq',
        framing: 'ascii',
        expected_error_code: 'oob.frame_duplicate_conflict',
        segments: [...v07AsciiCanonical, v13ConflictingDupSeg2],
      },
      {
        name: 'ascii_mismatched_total',
        framing: 'ascii',
        expected_error_code: 'oob.frame_total_mismatch',
        segments: [v07AsciiCanonical[0], v13MismatchedTotalSeg2, ...v07AsciiCanonical.slice(2)],
      },
      {
        name: 'binary_corrupt_crc16',
        framing: 'binary',
        expected_error_code: 'oob.frame_crc_mismatch',
        segments_hex: [bytesToHex(v13CorruptBinSeg0), ...v07BinCanonical.slice(1).map((b) => bytesToHex(b))],
      },
      {
        name: 'binary_truncated_missing_segment',
        framing: 'binary',
        expected_error_code: 'oob.frame_incomplete',
        segments_hex: [bytesToHex(v07BinCanonical[0]), bytesToHex(v07BinCanonical[v07BinCanonical.length - 1])],
      },
    ],
  };

  // --- Vector 14: Non-Canonical CBOR Rejections (RFC 8949 §4.2) ---
  // A: Non-shortest integer encoding: { 1: 1 } with value 1 encoded as 0x18 0x01 instead of 0x01
  const v14NonShortestInt = Uint8Array.of(0xa1, 0x01, 0x18, 0x01);
  // B: Unsorted map keys: { 2: 1, 1: 1 } (key 2 before key 1)
  const v14UnsortedKeys = Uint8Array.of(0xa2, 0x02, 0x01, 0x01, 0x01);
  // C: Indefinite-length map: 0xbf 0x01 0x01 0xff
  const v14IndefiniteMap = Uint8Array.of(0xbf, 0x01, 0x01, 0xff);
  // D: Float64 (1.5) inside map: { 1: 1.5 } -> 0xa1 0x01 0xfb 3f f8 00 00 00 00 00 00
  const v14FloatInCore = Uint8Array.of(0xa1, 0x01, 0xfb, 0x3f, 0xf8, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00);
  // E: Valid canonical signed envelope with 1 trailing byte (0x00)
  const v14TrailingByte = concatBytes([v02Signed.cborBytes, Uint8Array.of(0x00)]);
  // F: Duplicate map key: { 1: 1, 1: 2 }
  const v14DuplicateKey = Uint8Array.of(0xa2, 0x01, 0x01, 0x01, 0x02);

  const vec14 = {
    id: '14-non-canonical-cbor',
    description: 'Strict RFC 8949 §4.2 decoder fails closed on non-shortest ints, unsorted keys, indefinite containers, floats, trailing bytes, and duplicate keys',
    expect: 'reject',
    now: REF_NOW + 2,
    clock_skew_seconds: 300,
    cases: [
      {
        name: 'non_shortest_integer',
        expected_error_code: 'oob.non_canonical_cbor',
        cbor_hex: bytesToHex(v14NonShortestInt),
      },
      {
        name: 'unsorted_map_keys',
        expected_error_code: 'oob.non_canonical_cbor',
        cbor_hex: bytesToHex(v14UnsortedKeys),
      },
      {
        name: 'indefinite_length_map',
        expected_error_code: 'oob.non_canonical_cbor',
        cbor_hex: bytesToHex(v14IndefiniteMap),
      },
      {
        name: 'float64_in_signed_core',
        expected_error_code: 'oob.non_canonical_cbor',
        cbor_hex: bytesToHex(v14FloatInCore),
      },
      {
        name: 'trailing_byte_after_valid_envelope',
        expected_error_code: 'oob.non_canonical_cbor',
        cbor_hex: bytesToHex(v14TrailingByte),
      },
      {
        name: 'duplicate_map_key',
        expected_error_code: 'oob.non_canonical_cbor',
        cbor_hex: bytesToHex(v14DuplicateKey),
      },
    ],
  };

  return [
    { relPath: 'test-jwks.json', data: testJwks },
    { relPath: 'test-private-keys.json', data: testPrivateKeys },
    { relPath: 'vectors/01-decide-req-signed.json', data: vec01 },
    { relPath: 'vectors/02-decide-res-signed.json', data: vec02 },
    { relPath: 'vectors/03-mandate-revoke-kill.json', data: vec03 },
    { relPath: 'vectors/04-escalate-req-and-ack.json', data: vec04 },
    { relPath: 'vectors/05-audit-anchor-signed.json', data: vec05 },
    { relPath: 'vectors/06-e2e-encrypted-roundtrip.json', data: vec06 },
    { relPath: 'vectors/07-multisegment-reassembly-valid.json', data: vec07 },
    { relPath: 'vectors/08-bad-signature-tampered.json', data: vec08 },
    { relPath: 'vectors/09-replayed-nonce-and-seq.json', data: vec09 },
    { relPath: 'vectors/10-expired-and-future-skew.json', data: vec10 },
    { relPath: 'vectors/11-spoofed-transport-metadata.json', data: vec11 },
    { relPath: 'vectors/12-invalid-jwks-off-curve-and-alg-downgrade.json', data: vec12 },
    { relPath: 'vectors/13-multisegment-corrupt-truncated-duplicate.json', data: vec13 },
    { relPath: 'vectors/14-non-canonical-cbor.json', data: vec14 },
  ];
}

function main() {
  const artifacts = buildAllArtifacts();
  let driftCount = 0;

  if (!CHECK_MODE) {
    fs.mkdirSync(VECTORS_DIR, { recursive: true });
  }

  for (const { relPath, data } of artifacts) {
    const absPath = path.join(__dirname, relPath);
    const serialized = `${JSON.stringify(data, null, 2)}\n`;

    if (CHECK_MODE) {
      if (!fs.existsSync(absPath)) {
        console.error(`DRIFT (missing): ${relPath}`);
        driftCount++;
        continue;
      }
      const existing = fs.readFileSync(absPath, 'utf8');
      if (existing !== serialized) {
        console.error(`DRIFT (content mismatch): ${relPath}`);
        driftCount++;
      }
    } else {
      fs.writeFileSync(absPath, serialized, 'utf8');
    }
  }

  if (CHECK_MODE) {
    if (driftCount > 0) {
      console.error(`PACT-OOB-1 vector drift check FAILED: ${driftCount} file(s) drifted.`);
      process.exit(1);
    }
    console.log(`PACT-OOB-1 vector drift check PASSED: 0 drift across ${artifacts.length} files.`);
  } else {
    console.log(`Generated ${artifacts.length} deterministic PACT-OOB-1 artifacts (2 key files + 14 conformance vectors).`);
  }
}

main();
