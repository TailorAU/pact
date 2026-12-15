/**
 * PACT-OOB-1 Fail-Closed Offline Envelope Signer & Verifier
 * Zero external dependencies — Node.js built-ins only.
 *
 * Enforces all mandatory PACT-OOB-1 security invariants:
 *   1. Strict RFC 8949 §4.2 deterministic CBOR decoding (fail-closed)
 *   2. Untrusted-transport isolation (SMS MSISDN / LoRa DevEUI / satcom IMEI / RF callsign NEVER trusted)
 *   3. Locally pinned federated JWKS lookup (enrolled + unrevoked + explicit NIST P-256 on-curve check)
 *   4. Strict alg === "ES256" whitelist (and enc === "ECDH-ES+A256GCM" for mode=2)
 *   5. Fixed 64-byte IEEE P1363 (r || s) ES256 verification over deterministic CBOR Sig_structure
 *   6. Per-kid monotonic seq > last_seen_seq + seen-nonce replay cache (updated ONLY after full pass)
 *   7. Bounded UTC iat / exp timestamps with configurable offline clock-skew tolerance (default 300s)
 *   8. PACT §25 execution boundary (decide.res execution_authorised MUST be false) & §20.6 escalation binding
 */

import {
  CborCanonicalError,
  decodeDeterministicCbor,
  encodeDeterministicCbor,
} from './cbor-deterministic.mjs';
import {
  buildSigStructureBytes,
  bytesToHex,
  decryptOobE2eMap,
  signEs256P1363,
  validateP256Jwk,
  verifyEs256P1363,
} from './oob-crypto.mjs';
import { decodeSingleAscii, encodeSingleAscii, OobFramingError } from './oob-framing.mjs';

export const OOB_VERSION = 1;
export const MODE_SIGNED = 1;
export const MODE_E2E = 2;
export const ALLOWED_SIG_ALG = 'ES256';
export const ALLOWED_E2E_ENC = 'ECDH-ES+A256GCM';
export const DEFAULT_CLOCK_SKEW_SECONDS = 300;
export const MAX_CLOCK_SKEW_SECONDS = 900;

export const MESSAGE_TYPES = Object.freeze({
  1: 'decide.req',
  2: 'decide.res',
  3: 'mandate.revoke',
  4: 'escalate.req',
  5: 'escalate.ack',
  6: 'audit.anchor',
});

const ALLOWED_VERDICTS = new Set(['allow', 'deny', 'abstain', 'escalate']);
const ALLOWED_TARGET_KINDS = new Set(['mandate', 'agent', 'node_estop']);
const ALLOWED_ESCALATE_DECISIONS = new Set(['approve', 'dissent', 'defer']);

const textEncoder = new TextEncoder();

function utf8Len(str) {
  return textEncoder.encode(str).length;
}

function isNonNegSafeInt(val) {
  return typeof val === 'number' && Number.isSafeInteger(val) && val >= 0;
}

function isNonEmptyString(val, maxBytes) {
  return typeof val === 'string' && val.length > 0 && utf8Len(val) <= maxBytes;
}

function hasExactIntKeys(map, requiredKeys, optionalKeys = []) {
  const allowed = new Set([...requiredKeys, ...optionalKeys]);
  for (const k of requiredKeys) {
    if (!map.has(k)) return false;
  }
  for (const k of map.keys()) {
    if (typeof k !== 'number' || !allowed.has(k)) return false;
  }
  return true;
}

/**
 * Create a fresh in-memory replay protection state store.
 */
export function createReplayState() {
  return {
    /** @type {Map<string, number>} */
    lastSeqByKid: new Map(),
    /** @type {Map<string, Set<string>>} */
    seenNoncesByKid: new Map(),
  };
}

/**
 * Sign a PACT-OOB-1 mode=1 envelope using deterministic CBOR and RFC 6979 ES256 (P1363).
 *
 * @param {{
 *   kid: string,
 *   type: number,
 *   seq: number,
 *   nonce: Uint8Array,
 *   iat: number,
 *   exp: number,
 *   body: Map<number, unknown>,
 *   privateKeyBytes32: Uint8Array,
 *   alg?: string,
 *   v?: number
 * }} params
 */
export function signOobEnvelope({
  kid,
  type,
  seq,
  nonce,
  iat,
  exp,
  body,
  privateKeyBytes32,
  alg = ALLOWED_SIG_ALG,
  v = OOB_VERSION,
}) {
  const sigStructureBytes = buildSigStructureBytes({
    v,
    alg,
    kid,
    type,
    seq,
    nonce,
    iat,
    exp,
    body,
  });
  const sig = signEs256P1363(privateKeyBytes32, sigStructureBytes);
  const envelopeMap = new Map([
    [1, v],
    [2, MODE_SIGNED],
    [3, alg],
    [4, kid],
    [5, type],
    [6, seq],
    [7, nonce],
    [8, iat],
    [9, exp],
    [10, body],
    [11, sig],
  ]);
  const cborBytes = encodeDeterministicCbor(envelopeMap);
  const asciiP1 = encodeSingleAscii(cborBytes);
  return { envelopeMap, sigStructureBytes, sig, cborBytes, asciiP1 };
}

/**
 * Validate type-specific control-plane body map & PACT §25 / §20.6 invariants.
 *
 * @param {number} type
 * @param {Map<unknown, unknown>} body
 * @param {{ signerKid: string, signerJwk: Record<string, unknown>, pendingEscalation?: { escalation_id: string, challenge_nonce: Uint8Array, action_digest: Uint8Array } }} ctx
 * @returns {{ ok: true } | { ok: false, code: string, reason: string }}
 */
function validateMessageBody(type, body, ctx) {
  if (!(body instanceof Map)) {
    return { ok: false, code: 'oob.malformed_envelope', reason: 'Envelope body must be a CBOR map' };
  }

  switch (type) {
    case 1: {
      // decide.req: { 1: req_id (tstr/bstr), 2: subject_ref (tstr), 3: policy_digest (bstr 32B), 4?: params (map) }
      if (!hasExactIntKeys(body, [1, 2, 3], [4])) {
        return { ok: false, code: 'oob.malformed_envelope', reason: 'decide.req requires keys {1,2,3} and optional {4}' };
      }
      const reqId = body.get(1);
      const validReqId =
        isNonEmptyString(reqId, 64) ||
        (reqId instanceof Uint8Array && reqId.length >= 8 && reqId.length <= 32);
      if (!validReqId) {
        return { ok: false, code: 'oob.malformed_envelope', reason: 'decide.req req_id must be tstr(1..64B) or bstr(8..32B)' };
      }
      if (!isNonEmptyString(body.get(2), 128)) {
        return { ok: false, code: 'oob.malformed_envelope', reason: 'decide.req subject_ref must be tstr(1..128B)' };
      }
      const policyDigest = body.get(3);
      if (!(policyDigest instanceof Uint8Array) || policyDigest.length !== 32) {
        return { ok: false, code: 'oob.malformed_envelope', reason: 'decide.req policy_digest must be exact 32-byte bstr' };
      }
      if (body.has(4)) {
        const params = body.get(4);
        if (!(params instanceof Map)) {
          return { ok: false, code: 'oob.malformed_envelope', reason: 'decide.req params must be a CBOR map' };
        }
        for (const [pk, pv] of params.entries()) {
          if (!isNonEmptyString(pk, 64)) {
            return { ok: false, code: 'oob.malformed_envelope', reason: 'decide.req params keys must be tstr(1..64B)' };
          }
          const okVal =
            typeof pv === 'string' ||
            typeof pv === 'boolean' ||
            pv === null ||
            (typeof pv === 'number' && Number.isSafeInteger(pv)) ||
            typeof pv === 'bigint' ||
            pv instanceof Uint8Array;
          if (!okVal) {
            return { ok: false, code: 'oob.malformed_envelope', reason: 'decide.req params values must be primitive CBOR values' };
          }
        }
      }
      return { ok: true };
    }

    case 2: {
      // decide.res: { 1: req_id, 2: verdict, 3: latency_ms, 4: receipt_hash (32B), 5: execution_authorised (false) }
      if (!hasExactIntKeys(body, [1, 2, 3, 4, 5])) {
        return { ok: false, code: 'oob.malformed_envelope', reason: 'decide.res requires exact keys {1,2,3,4,5}' };
      }
      const reqId = body.get(1);
      const validReqId =
        isNonEmptyString(reqId, 64) ||
        (reqId instanceof Uint8Array && reqId.length >= 8 && reqId.length <= 32);
      if (!validReqId) {
        return { ok: false, code: 'oob.malformed_envelope', reason: 'decide.res req_id invalid' };
      }
      const verdict = body.get(2);
      if (typeof verdict !== 'string' || !ALLOWED_VERDICTS.has(verdict)) {
        return { ok: false, code: 'oob.malformed_envelope', reason: `Invalid decide.res verdict: ${String(verdict)}` };
      }
      if (!isNonNegSafeInt(body.get(3))) {
        return { ok: false, code: 'oob.malformed_envelope', reason: 'decide.res latency_ms must be uint' };
      }
      const receiptHash = body.get(4);
      if (!(receiptHash instanceof Uint8Array) || receiptHash.length !== 32) {
        return { ok: false, code: 'oob.malformed_envelope', reason: 'decide.res receipt_hash must be exact 32-byte bstr' };
      }
      const execAuth = body.get(5);
      if (execAuth !== false) {
        return {
          ok: false,
          code: 'oob.execution_boundary_violation',
          reason: 'PACT §25 violation: decide.res execution_authorised MUST be false',
        };
      }
      return { ok: true };
    }

    case 3: {
      // mandate.revoke / kill: { 1: target_kind, 2: target_id, 3: reason_code, 4: effective_at }
      if (!hasExactIntKeys(body, [1, 2, 3, 4])) {
        return { ok: false, code: 'oob.malformed_envelope', reason: 'mandate.revoke requires exact keys {1,2,3,4}' };
      }
      const targetKind = body.get(1);
      if (typeof targetKind !== 'string' || !ALLOWED_TARGET_KINDS.has(targetKind)) {
        return { ok: false, code: 'oob.malformed_envelope', reason: `Invalid target_kind: ${String(targetKind)}` };
      }
      if (!isNonEmptyString(body.get(2), 128)) {
        return { ok: false, code: 'oob.malformed_envelope', reason: 'mandate.revoke target_id must be tstr(1..128B)' };
      }
      if (!isNonEmptyString(body.get(3), 64)) {
        return { ok: false, code: 'oob.malformed_envelope', reason: 'mandate.revoke reason_code must be tstr(1..64B)' };
      }
      if (!isNonNegSafeInt(body.get(4))) {
        return { ok: false, code: 'oob.malformed_envelope', reason: 'mandate.revoke effective_at must be uint epoch_s' };
      }
      return { ok: true };
    }

    case 4: {
      // escalate.req: { 1: escalation_id, 2: challenge_nonce (16B), 3: action_digest (32B), 4: summary (<= 64 chars) }
      if (!hasExactIntKeys(body, [1, 2, 3, 4])) {
        return { ok: false, code: 'oob.malformed_envelope', reason: 'escalate.req requires exact keys {1,2,3,4}' };
      }
      if (!isNonEmptyString(body.get(1), 64)) {
        return { ok: false, code: 'oob.malformed_envelope', reason: 'escalate.req escalation_id must be tstr(1..64B)' };
      }
      const challengeNonce = body.get(2);
      if (!(challengeNonce instanceof Uint8Array) || challengeNonce.length !== 16) {
        return { ok: false, code: 'oob.malformed_envelope', reason: 'escalate.req challenge_nonce must be exact 16-byte bstr' };
      }
      const actionDigest = body.get(3);
      if (!(actionDigest instanceof Uint8Array) || actionDigest.length !== 32) {
        return { ok: false, code: 'oob.malformed_envelope', reason: 'escalate.req action_digest must be exact 32-byte bstr' };
      }
      const summary = body.get(4);
      if (typeof summary !== 'string' || summary.length === 0 || [...summary].length > 64) {
        return { ok: false, code: 'oob.malformed_envelope', reason: 'escalate.req summary must be 1..64 Unicode chars' };
      }
      return { ok: true };
    }

    case 5: {
      // escalate.ack: { 1: escalation_id, 2: challenge_nonce (16B), 3: action_digest (32B), 4: decision, 5: principal_kid }
      if (!hasExactIntKeys(body, [1, 2, 3, 4, 5])) {
        return { ok: false, code: 'oob.malformed_envelope', reason: 'escalate.ack requires exact keys {1,2,3,4,5}' };
      }
      const escalationId = body.get(1);
      if (!isNonEmptyString(escalationId, 64)) {
        return { ok: false, code: 'oob.malformed_envelope', reason: 'escalate.ack escalation_id invalid' };
      }
      const challengeNonce = body.get(2);
      if (!(challengeNonce instanceof Uint8Array) || challengeNonce.length !== 16) {
        return { ok: false, code: 'oob.malformed_envelope', reason: 'escalate.ack challenge_nonce must be exact 16-byte bstr' };
      }
      const actionDigest = body.get(3);
      if (!(actionDigest instanceof Uint8Array) || actionDigest.length !== 32) {
        return { ok: false, code: 'oob.malformed_envelope', reason: 'escalate.ack action_digest must be exact 32-byte bstr' };
      }
      const decision = body.get(4);
      if (typeof decision !== 'string' || !ALLOWED_ESCALATE_DECISIONS.has(decision)) {
        return { ok: false, code: 'oob.malformed_envelope', reason: `Invalid escalate.ack decision: ${String(decision)}` };
      }
      const principalKid = body.get(5);
      if (!isNonEmptyString(principalKid, 64)) {
        return { ok: false, code: 'oob.malformed_envelope', reason: 'escalate.ack principal_kid invalid' };
      }
      if (principalKid !== ctx.signerKid) {
        return {
          ok: false,
          code: 'oob.escalation_binding_mismatch',
          reason: `escalate.ack principal_kid (${principalKid}) must equal envelope signer kid (${ctx.signerKid})`,
        };
      }
      if (ctx.signerJwk.pact_role !== 'human_principal') {
        return {
          ok: false,
          code: 'oob.escalation_binding_mismatch',
          reason: `escalate.ack signer ${ctx.signerKid} is not an enrolled human_principal`,
        };
      }
      if (ctx.pendingEscalation) {
        if (
          ctx.pendingEscalation.escalation_id !== escalationId ||
          bytesToHex(ctx.pendingEscalation.challenge_nonce) !== bytesToHex(challengeNonce) ||
          bytesToHex(ctx.pendingEscalation.action_digest) !== bytesToHex(actionDigest)
        ) {
          return {
            ok: false,
            code: 'oob.escalation_binding_mismatch',
            reason: 'escalate.ack does not match pending (escalation_id, challenge_nonce, action_digest)',
          };
        }
      }
      return { ok: true };
    }

    case 6: {
      // audit.anchor: { 1: chain_id, 2: height, 3: merkle_root (32B), 4: prev_anchor_hash (32B), 5: event_count, 6: anchored_at }
      if (!hasExactIntKeys(body, [1, 2, 3, 4, 5, 6])) {
        return { ok: false, code: 'oob.malformed_envelope', reason: 'audit.anchor requires exact keys {1,2,3,4,5,6}' };
      }
      if (!isNonEmptyString(body.get(1), 64)) {
        return { ok: false, code: 'oob.malformed_envelope', reason: 'audit.anchor chain_id invalid' };
      }
      if (!isNonNegSafeInt(body.get(2))) {
        return { ok: false, code: 'oob.malformed_envelope', reason: 'audit.anchor height must be uint' };
      }
      const merkleRoot = body.get(3);
      if (!(merkleRoot instanceof Uint8Array) || merkleRoot.length !== 32) {
        return { ok: false, code: 'oob.malformed_envelope', reason: 'audit.anchor merkle_root must be exact 32-byte bstr' };
      }
      const prevAnchorHash = body.get(4);
      if (!(prevAnchorHash instanceof Uint8Array) || prevAnchorHash.length !== 32) {
        return { ok: false, code: 'oob.malformed_envelope', reason: 'audit.anchor prev_anchor_hash must be exact 32-byte bstr' };
      }
      if (!isNonNegSafeInt(body.get(5))) {
        return { ok: false, code: 'oob.malformed_envelope', reason: 'audit.anchor event_count must be uint' };
      }
      if (!isNonNegSafeInt(body.get(6))) {
        return { ok: false, code: 'oob.malformed_envelope', reason: 'audit.anchor anchored_at must be uint epoch_s' };
      }
      return { ok: true };
    }

    default:
      return { ok: false, code: 'oob.malformed_envelope', reason: `Unsupported message type: ${String(type)}` };
  }
}

/**
 * Look up a key by kid in a locally pinned JWKS document.
 * @param {{ keys?: Array<Record<string, unknown>> }} jwks
 * @param {string} kid
 * @returns {Record<string, unknown> | null}
 */
function findPinnedJwk(jwks, kid) {
  if (!jwks || !Array.isArray(jwks.keys)) return null;
  for (const entry of jwks.keys) {
    if (entry && entry.kid === kid) return entry;
  }
  return null;
}

/**
 * Verify a PACT-OOB-1 envelope (mode=1 signed or mode=2 Sign-then-Encrypt).
 * Fail-closed on every cryptographic, canonicality, freshness, replay, and schema invariant.
 *
 * NOTE: `options.transportMetadata` (SMS MSISDN/sender ID, LoRa DevEUI, satellite IMEI, RF callsign)
 * is NEVER consulted for authentication or authorization.
 *
 * @param {Uint8Array | string} input Raw CBOR bytes or `P1.<base64url>` string
 * @param {{
 *   jwks: { keys: Array<Record<string, unknown>> },
 *   now?: number,
 *   clockSkewSeconds?: number,
 *   replayState?: { lastSeqByKid: Map<string, number>, seenNoncesByKid: Map<string, Set<string>> },
 *   recipientPrivateKeys?: Map<string, Uint8Array> | Record<string, Uint8Array>,
 *   pendingEscalation?: { escalation_id: string, challenge_nonce: Uint8Array, action_digest: Uint8Array },
 *   transportMetadata?: Record<string, unknown>,
 *   _allowE2e?: boolean
 * }} options
 */
export function verifyOobEnvelope(input, options) {
  if (!options || !options.jwks) {
    return { ok: false, code: 'oob.kid_unknown', reason: 'Pinned JWKS is required for offline verification' };
  }
  const now = options.now ?? Math.floor(Date.now() / 1000);
  const clockSkewSeconds = options.clockSkewSeconds ?? DEFAULT_CLOCK_SKEW_SECONDS;
  if (!Number.isSafeInteger(clockSkewSeconds) || clockSkewSeconds < 0 || clockSkewSeconds > MAX_CLOCK_SKEW_SECONDS) {
    return {
      ok: false,
      code: 'oob.clock_window_invalid',
      reason: `clockSkewSeconds must be in [0, ${MAX_CLOCK_SKEW_SECONDS}]`,
    };
  }

  let rawBytes;
  if (typeof input === 'string') {
    try {
      rawBytes = decodeSingleAscii(input);
    } catch (err) {
      const code = err instanceof OobFramingError ? err.code : 'oob.frame_malformed';
      return { ok: false, code, reason: err.message };
    }
  } else if (input instanceof Uint8Array) {
    rawBytes = input;
  } else {
    return { ok: false, code: 'oob.malformed_envelope', reason: 'Input must be Uint8Array or P1.<base64url> string' };
  }

  let decoded;
  try {
    decoded = decodeDeterministicCbor(rawBytes);
  } catch (err) {
    const code = err instanceof CborCanonicalError ? err.code : 'oob.non_canonical_cbor';
    return { ok: false, code, reason: err.message };
  }

  if (!(decoded instanceof Map)) {
    return { ok: false, code: 'oob.malformed_envelope', reason: 'Top-level CBOR item must be a map' };
  }

  const v = decoded.get(1);
  const mode = decoded.get(2);
  if (v !== OOB_VERSION) {
    return { ok: false, code: 'oob.malformed_envelope', reason: `Unsupported envelope version: ${String(v)}` };
  }

  // Handle mode=2 E2E Sign-then-Encrypt envelope
  if (mode === MODE_E2E) {
    if (options._allowE2e === false) {
      return { ok: false, code: 'oob.malformed_envelope', reason: 'Nested mode=2 E2E envelopes are forbidden' };
    }
    if (!hasExactIntKeys(decoded, [1, 2, 3, 4, 5, 6, 7, 8])) {
      return { ok: false, code: 'oob.malformed_envelope', reason: 'mode=2 E2E envelope requires exact keys {1..8}' };
    }
    const enc = decoded.get(3);
    if (enc !== ALLOWED_E2E_ENC) {
      return { ok: false, code: 'oob.alg_disallowed', reason: `Disallowed E2E enc algorithm: ${String(enc)}` };
    }
    const rkid = decoded.get(4);
    if (!isNonEmptyString(rkid, 64)) {
      return { ok: false, code: 'oob.malformed_envelope', reason: 'Invalid rkid in mode=2 envelope' };
    }
    const recipientJwk = findPinnedJwk(options.jwks, rkid);
    if (!recipientJwk) {
      return { ok: false, code: 'oob.kid_unknown', reason: `Recipient rkid not found in pinned JWKS: ${rkid}` };
    }
    if (recipientJwk.status === 'revoked' || recipientJwk.revoked === true) {
      return { ok: false, code: 'oob.kid_revoked', reason: `Recipient rkid is revoked: ${rkid}` };
    }
    if (recipientJwk.use !== 'enc') {
      return { ok: false, code: 'oob.alg_disallowed', reason: `Recipient key ${rkid} must declare use="enc" (got ${String(recipientJwk.use)})` };
    }
    if (recipientJwk.alg !== ALLOWED_E2E_ENC) {
      return { ok: false, code: 'oob.alg_disallowed', reason: `Recipient key ${rkid} must declare alg="${ALLOWED_E2E_ENC}" (got ${String(recipientJwk.alg)})` };
    }
    const validatedRecipient = validateP256Jwk(recipientJwk);
    if (!validatedRecipient.ok) {
      return validatedRecipient;
    }

    const privKey =
      options.recipientPrivateKeys instanceof Map
        ? options.recipientPrivateKeys.get(rkid)
        : options.recipientPrivateKeys?.[rkid];
    if (!(privKey instanceof Uint8Array) || privKey.length !== 32) {
      return { ok: false, code: 'oob.e2e_decrypt_failed', reason: `Missing local recipient private key for rkid=${rkid}` };
    }

    const decrypted = decryptOobE2eMap(decoded, privKey);
    if (!decrypted.ok) {
      return decrypted;
    }

    const innerResult = verifyOobEnvelope(decrypted.plaintextBytes, {
      ...options,
      _allowE2e: false,
    });
    if (!innerResult.ok) {
      return innerResult;
    }
    return {
      ...innerResult,
      e2e: {
        decrypted: true,
        enc: ALLOWED_E2E_ENC,
        rkid,
        plaintextBytes: decrypted.plaintextBytes,
      },
    };
  }

  // Handle mode=1 Signed Envelope
  if (mode !== MODE_SIGNED) {
    return { ok: false, code: 'oob.malformed_envelope', reason: `Unsupported envelope mode: ${String(mode)}` };
  }
  if (!hasExactIntKeys(decoded, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])) {
    return { ok: false, code: 'oob.malformed_envelope', reason: 'mode=1 signed envelope requires exact keys {1..11}' };
  }

  const alg = decoded.get(3);
  if (alg !== ALLOWED_SIG_ALG) {
    return {
      ok: false,
      code: 'oob.alg_disallowed',
      reason: `Disallowed signature algorithm: ${String(alg)} (only "${ALLOWED_SIG_ALG}" permitted)`,
    };
  }

  const kid = decoded.get(4);
  const type = decoded.get(5);
  const seq = decoded.get(6);
  const nonce = decoded.get(7);
  const iat = decoded.get(8);
  const exp = decoded.get(9);
  const body = decoded.get(10);
  const sig = decoded.get(11);

  if (!isNonEmptyString(kid, 64)) {
    return { ok: false, code: 'oob.malformed_envelope', reason: 'kid must be tstr(1..64B)' };
  }
  if (typeof type !== 'number' || !Object.prototype.hasOwnProperty.call(MESSAGE_TYPES, type)) {
    return { ok: false, code: 'oob.malformed_envelope', reason: `Unsupported message type: ${String(type)}` };
  }
  if (!isNonNegSafeInt(seq) || seq < 1) {
    return { ok: false, code: 'oob.replay_seq', reason: 'seq must be uint >= 1' };
  }
  if (!(nonce instanceof Uint8Array) || nonce.length < 8 || nonce.length > 16) {
    return { ok: false, code: 'oob.malformed_envelope', reason: 'nonce must be bstr of length 8..16 bytes' };
  }
  if (!isNonNegSafeInt(iat) || !isNonNegSafeInt(exp)) {
    return { ok: false, code: 'oob.malformed_envelope', reason: 'iat and exp must be uint UTC epoch seconds' };
  }
  if (!(body instanceof Map)) {
    return { ok: false, code: 'oob.malformed_envelope', reason: 'body must be a CBOR map' };
  }
  if (!(sig instanceof Uint8Array) || sig.length !== 64) {
    return { ok: false, code: 'oob.invalid_signature', reason: 'sig must be exact 64-byte IEEE P1363 (r || s)' };
  }

  // Resolve kid in locally pinned JWKS (untrusted transport metadata is NEVER consulted)
  const jwk = findPinnedJwk(options.jwks, kid);
  if (!jwk) {
    return { ok: false, code: 'oob.kid_unknown', reason: `Signer kid not enrolled in pinned JWKS: ${kid}` };
  }
  if (jwk.status === 'revoked' || jwk.revoked === true) {
    return { ok: false, code: 'oob.kid_revoked', reason: `Signer kid is revoked: ${kid}` };
  }
  if (jwk.use !== 'sig') {
    return { ok: false, code: 'oob.alg_disallowed', reason: `Key ${kid} must declare use="sig" (got ${String(jwk.use)})` };
  }
  if (jwk.alg !== ALLOWED_SIG_ALG) {
    return { ok: false, code: 'oob.alg_disallowed', reason: `JWKS key ${kid} must declare alg="${ALLOWED_SIG_ALG}" (got ${String(jwk.alg)})` };
  }

  const validatedKey = validateP256Jwk(jwk);
  if (!validatedKey.ok) {
    return validatedKey;
  }

  // Cryptographic signature verification (ES256 P1363)
  const sigStructureBytes = buildSigStructureBytes({ v, alg, kid, type, seq, nonce, iat, exp, body });
  const sigOk = verifyEs256P1363(validatedKey.keyObject, sigStructureBytes, sig);
  if (!sigOk) {
    return { ok: false, code: 'oob.invalid_signature', reason: 'ES256 signature verification failed' };
  }

  // Timestamp & clock-skew freshness enforcement
  if (exp < iat) {
    return { ok: false, code: 'oob.clock_window_invalid', reason: `Envelope exp (${exp}) < iat (${iat})` };
  }
  if (now > exp + clockSkewSeconds) {
    return {
      ok: false,
      code: 'oob.expired',
      reason: `Envelope expired: now (${now}) > exp (${exp}) + skew (${clockSkewSeconds})`,
    };
  }
  if (iat > now + clockSkewSeconds) {
    return {
      ok: false,
      code: 'oob.not_yet_valid',
      reason: `Envelope iat in future beyond skew: iat (${iat}) > now (${now}) + skew (${clockSkewSeconds})`,
    };
  }

  // Replay protection (per-kid monotonic seq + seen-nonce set)
  const nonceHex = bytesToHex(nonce);
  if (options.replayState) {
    const lastSeq = options.replayState.lastSeqByKid.get(kid) ?? 0;
    if (seq <= lastSeq) {
      return {
        ok: false,
        code: 'oob.replay_seq',
        reason: `Non-monotonic seq for ${kid}: got ${seq}, last seen ${lastSeq}`,
      };
    }
    const seenSet = options.replayState.seenNoncesByKid.get(kid);
    if (seenSet && seenSet.has(nonceHex)) {
      return {
        ok: false,
        code: 'oob.replay_nonce',
        reason: `Replayed nonce for ${kid}: ${nonceHex}`,
      };
    }
  }

  // Type-specific body schema & PACT §25 / §20.6 invariants
  const bodyCheck = validateMessageBody(type, body, {
    signerKid: kid,
    signerJwk: jwk,
    pendingEscalation: options.pendingEscalation,
  });
  if (!bodyCheck.ok) {
    return bodyCheck;
  }

  // Commit replay state ONLY after every cryptographic, freshness, and semantic check passes
  if (options.replayState) {
    options.replayState.lastSeqByKid.set(kid, seq);
    let seenSet = options.replayState.seenNoncesByKid.get(kid);
    if (!seenSet) {
      seenSet = new Set();
      options.replayState.seenNoncesByKid.set(kid, seenSet);
    }
    seenSet.add(nonceHex);
  }

  return {
    ok: true,
    envelope: {
      v,
      mode: MODE_SIGNED,
      alg,
      kid,
      type,
      typeName: MESSAGE_TYPES[type],
      seq,
      nonce,
      iat,
      exp,
      body,
      sig,
    },
    verification: {
      verification_level: 'cryptographic',
      alg_tier: 'classical',
      alg: ALLOWED_SIG_ALG,
      signer_role: jwk.pact_role ?? null,
      transport_metadata_trusted: false,
    },
  };
}
