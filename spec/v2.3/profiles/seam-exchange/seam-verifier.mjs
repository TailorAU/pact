/**
 * Verifier, residency gate, replay cache, and Seam state machine for
 * PACT v2.3 Seam Exchange (pact.seam-exchange/v0.1).
 *
 * Implements all 10 runtime refusal codes + startup pact_residency_invalid fault
 * using the standard PACT Appendix A.1 error envelope.
 */

import {
  ALLOWED_HASH_ALGS,
  ALLOWED_SIGNATURE_ALGS,
  computeExtractDigest,
  decodeStrictBase64Url,
  verifyEnvelopeSignature,
} from './seam-crypto.mjs';

export const ACCEPTED_AU_REGIONS = Object.freeze([
  'australiaeast',
  'australiasoutheast',
  'ap-southeast-2',
  'ap-southeast-4',
  'au-sydney',
  'au-melbourne',
  'au-canberra',
  'au-brisbane',
]);

export const MAX_EXPIRY_HORIZON_DAYS = 366;
export const DEFAULT_TERM_DAYS = 90;
export const MAX_MESSAGE_TTL_SECONDS = 300;
export const MIN_NONCE_BYTES = 16;
export const MIN_NONCE_B64U_LEN = 22;

const RFC3339_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const HEX_DIGEST_RE = /^[0-9a-f]{64,128}$/;
const EXPECTED_HEX_LEN = Object.freeze({ sha256: 64, sha384: 96, sha512: 128 });
const SIG_FIELDS = Object.freeze([
  'alg',
  'key_id',
  'hash_alg',
  'sig',
  'correlation_id',
  'nonce',
  'issued_at',
  'expires_at',
]);

const MS_PER_DAY = 86_400_000;
const TERM_ALIGNMENT_TOLERANCE_MS = 60_000;

export class PactRefusalError extends Error {
  /**
   * @param {string} code
   * @param {number} httpStatus
   * @param {string} description
   * @param {Record<string, unknown>} [metadata]
   */
  constructor(code, httpStatus, description, metadata = undefined) {
    super(description);
    this.name = 'PactRefusalError';
    this.code = code;
    this.httpStatus = httpStatus;
    this.description = description;
    this.metadata = metadata;
  }

  toErrorResponse() {
    const errObj = {
      code: this.code,
      description: this.description,
    };
    if (this.metadata && Object.keys(this.metadata).length > 0) {
      errObj.metadata = this.metadata;
    }
    return { errors: [errObj] };
  }
}

/**
 * Fail-closed Australian residency validation executed before binding any listener.
 *
 * @param {{ endpoint: string, countryCode: string, region: string }} config
 * @returns {{ countryCode: 'AU', configuredRegion: string, acceptedRegions: readonly string[], endpoint: string }}
 */
export function validateResidency(config) {
  const endpoint = typeof config?.endpoint === 'string' && config.endpoint.trim().length > 0
    ? config.endpoint.trim()
    : '<unconfigured-endpoint>';
  const countryCode = typeof config?.countryCode === 'string' ? config.countryCode.trim() : '';
  const regionRaw = typeof config?.region === 'string' ? config.region.trim() : '';
  const regionNormalized = regionRaw.toLowerCase();

  if (countryCode !== 'AU' || !ACCEPTED_AU_REGIONS.includes(regionNormalized)) {
    throw new PactRefusalError(
      'pact_residency_invalid',
      500,
      `Startup residency check failed for endpoint ${endpoint}: region "${regionRaw}" (country "${countryCode}") is outside accepted Australian regions [${ACCEPTED_AU_REGIONS.join(', ')}].`,
      {
        endpoint,
        configuredRegion: regionRaw,
        countryCode,
        acceptedRegions: [...ACCEPTED_AU_REGIONS],
      },
    );
  }

  return {
    countryCode: 'AU',
    configuredRegion: regionNormalized,
    acceptedRegions: [...ACCEPTED_AU_REGIONS],
    endpoint,
  };
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function isNonEmptyString(v, maxLen) {
  return typeof v === 'string' && v.length >= 1 && v.length <= maxLen;
}

function parseRfc3339(v) {
  if (typeof v !== 'string' || !RFC3339_RE.test(v)) return null;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? ms : null;
}

function hasExactKeys(obj, allowedKeys) {
  const keys = Object.keys(obj);
  if (keys.length !== allowedKeys.length) return false;
  for (const k of allowedKeys) {
    if (!Object.prototype.hasOwnProperty.call(obj, k)) return false;
  }
  return true;
}

function validateSignatureEnvelopeShape(sig) {
  if (!isPlainObject(sig) || !hasExactKeys(sig, SIG_FIELDS)) {
    throw new PactRefusalError(
      'envelope_malformed',
      400,
      'signature object must contain the exact 8 closed envelope fields.',
    );
  }
  if (typeof sig.alg !== 'string' || !ALLOWED_SIGNATURE_ALGS.includes(sig.alg)) {
    throw new PactRefusalError(
      'envelope_malformed',
      400,
      `signature.alg "${String(sig.alg)}" is disallowed; permitted algorithms are ${ALLOWED_SIGNATURE_ALGS.join(', ')}.`,
      { alg: String(sig.alg) },
    );
  }
  if (!isNonEmptyString(sig.key_id, 256)) {
    throw new PactRefusalError('envelope_malformed', 400, 'signature.key_id must be a non-empty string (1..256).');
  }
  if (typeof sig.hash_alg !== 'string' || !ALLOWED_HASH_ALGS.includes(sig.hash_alg)) {
    throw new PactRefusalError(
      'envelope_malformed',
      400,
      `signature.hash_alg "${String(sig.hash_alg)}" is disallowed.`,
    );
  }
  if (typeof sig.sig !== 'string' || sig.sig.length < 64 || sig.sig.length > 8192) {
    throw new PactRefusalError(
      'envelope_malformed',
      400,
      'signature.sig must be an unpadded base64url string of length 64..8192.',
    );
  }
  if (!decodeStrictBase64Url(sig.sig)) {
    throw new PactRefusalError('envelope_malformed', 400, 'signature.sig is not valid unpadded base64url.');
  }
  if (!isNonEmptyString(sig.correlation_id, 128)) {
    throw new PactRefusalError('envelope_malformed', 400, 'signature.correlation_id must be a non-empty string.');
  }
  if (typeof sig.nonce !== 'string' || sig.nonce.length < MIN_NONCE_B64U_LEN || sig.nonce.length > 128) {
    throw new PactRefusalError(
      'envelope_malformed',
      400,
      `signature.nonce must provide at least 128 random bits (>= ${MIN_NONCE_B64U_LEN} base64url chars).`,
    );
  }
  const nonceBytes = decodeStrictBase64Url(sig.nonce);
  if (!nonceBytes || nonceBytes.length < MIN_NONCE_BYTES) {
    throw new PactRefusalError(
      'envelope_malformed',
      400,
      `signature.nonce decoded length must be at least ${MIN_NONCE_BYTES} bytes (128 bits).`,
    );
  }

  const issuedMs = parseRfc3339(sig.issued_at);
  const expiresMs = parseRfc3339(sig.expires_at);
  if (issuedMs === null || expiresMs === null) {
    throw new PactRefusalError('envelope_malformed', 400, 'signature.issued_at and signature.expires_at must be RFC 3339 timestamps.');
  }
  const ttlMs = expiresMs - issuedMs;
  if (ttlMs <= 0 || ttlMs > MAX_MESSAGE_TTL_SECONDS * 1000) {
    throw new PactRefusalError(
      'envelope_malformed',
      400,
      `Per-message replay TTL must satisfy 0 < (expires_at - issued_at) <= ${MAX_MESSAGE_TTL_SECONDS}s.`,
      { ttl_seconds: ttlMs / 1000, max_ttl_seconds: MAX_MESSAGE_TTL_SECONDS },
    );
  }

  return { issuedMs, expiresMs };
}

export class SeamExchangeEngine {
  /**
   * @param {{
   *   configured?: boolean,
   *   endpoint: string,
   *   countryCode: string,
   *   region: string,
   *   keys?: Array<Record<string, unknown>>,
   *   nowFn?: () => number,
   * }} options
   */
  constructor(options) {
    this.configured = options?.configured !== false;
    this.residency = validateResidency({
      endpoint: options?.endpoint ?? 'https://loom-alpha.example.test',
      countryCode: options?.countryCode ?? 'AU',
      region: options?.region ?? 'australiaeast',
    });
    this.nowFn = typeof options?.nowFn === 'function' ? options.nowFn : () => Date.now();
    this.keysById = new Map();
    for (const key of options?.keys ?? []) {
      if (key && typeof key.kid === 'string') {
        this.keysById.set(key.kid, key);
      }
    }
    this.seams = new Map();
    this.queries = new Map();
    this.replayCache = new Map();
    this.auditLog = [];
  }

  getWellKnownProfile() {
    return {
      name: 'PACT v2.3 Seam Exchange Reference Stand-In',
      version: '0.1.0',
      specVersion: '2.3',
      conformanceLevel: 'extended',
      profiles: ['pact.seam-exchange/v0.1'],
      capabilities: {
        seamExchange: true,
      },
      regionAttestation: { ...this.residency },
      cryptography: {
        supportedSignatureAlgs: [...ALLOWED_SIGNATURE_ALGS],
        preferredSignatureAlg: 'ML-DSA-87',
        supportedDigestAlgs: [...ALLOWED_HASH_ALGS],
        minimumCryptographicTier: 'pq-ready',
      },
      endpoints: {
        rest: `${this.residency.endpoint}/api/pact/v2.3`,
        seamJwks: `${this.residency.endpoint}/.well-known/pact-seam-jwks.json`,
      },
    };
  }

  getJwks() {
    return {
      keys: [...this.keysById.values()],
    };
  }

  _requireConfigured() {
    if (!this.configured || this.keysById.size === 0) {
      throw new PactRefusalError(
        'pact_not_configured',
        503,
        'PACT Seam Exchange endpoint is not configured with a pinned peer keyset.',
      );
    }
  }

  _pruneReplayCache(nowMs) {
    for (const [nonceKey, expMs] of this.replayCache.entries()) {
      if (nowMs >= expMs) {
        this.replayCache.delete(nonceKey);
      }
    }
  }

  /**
   * Verify key pinning, Fabric authorization, cryptographic signature, per-message replay expiry, and single-use nonce.
   * @param {Record<string, any>} body
   * @param {(pinnedKey: Record<string, any>) => void} [authorizeKeyFn]
   */
  _verifyCryptoAndReplay(body, authorizeKeyFn = null) {
    const { expiresMs } = validateSignatureEnvelopeShape(body.signature);

    const pinnedKey = this.keysById.get(body.signature.key_id);
    if (!pinnedKey) {
      throw new PactRefusalError(
        'envelope_key_mismatch',
        403,
        `Signing key "${body.signature.key_id}" is not pinned in peer JWKS.`,
        { key_id: body.signature.key_id },
      );
    }
    if (pinnedKey.alg !== body.signature.alg) {
      throw new PactRefusalError(
        'envelope_key_mismatch',
        403,
        `Pinned key "${body.signature.key_id}" requires alg "${pinnedKey.alg}", got "${body.signature.alg}".`,
        { key_id: body.signature.key_id, expected_alg: pinnedKey.alg, actual_alg: body.signature.alg },
      );
    }
    if (typeof pinnedKey.fabric_id !== 'string' || pinnedKey.fabric_id.length === 0) {
      throw new PactRefusalError(
        'envelope_key_mismatch',
        403,
        `Pinned key "${body.signature.key_id}" is missing a fabric_id binding.`,
        { key_id: body.signature.key_id },
      );
    }
    if (typeof authorizeKeyFn === 'function') {
      authorizeKeyFn(pinnedKey);
    }

    const sigCheck = verifyEnvelopeSignature(body, pinnedKey);
    if (!sigCheck.ok) {
      throw new PactRefusalError(
        'envelope_signature_invalid',
        401,
        sigCheck.reason ?? 'Cryptographic signature verification failed.',
        { key_id: body.signature.key_id, alg: body.signature.alg },
      );
    }

    const nowMs = this.nowFn();
    if (nowMs >= expiresMs) {
      throw new PactRefusalError(
        'pact_expired',
        401,
        `Message replay window expired at ${body.signature.expires_at}.`,
        { expires_at: body.signature.expires_at },
      );
    }

    this._pruneReplayCache(nowMs);
    const replayKey = `${body.signature.key_id}:${body.signature.nonce}`;
    if (this.replayCache.has(replayKey)) {
      throw new PactRefusalError(
        'pact_replayed',
        409,
        'Duplicate message nonce rejected by replay protection cache.',
        { key_id: body.signature.key_id },
      );
    }
    this.replayCache.set(replayKey, expiresMs);

    return { pinnedKey, nowMs, sigBytes: sigCheck.sigBytes };
  }

  _authorizeSeamProposer(localFabricId, pinnedKey) {
    if (pinnedKey.fabric_id !== localFabricId) {
      throw new PactRefusalError(
        'envelope_key_mismatch',
        403,
        `Signing key "${pinnedKey.kid}" (fabric "${pinnedKey.fabric_id}") is not authorized to propose for local_fabric_id "${localFabricId}".`,
        { key_id: pinnedKey.kid, key_fabric_id: pinnedKey.fabric_id, local_fabric_id: localFabricId },
      );
    }
  }

  _authorizeSeamApprover(seamId, pinnedKey) {
    const seam = this.seams.get(seamId);
    if (seam && pinnedKey.fabric_id !== seam.remote_fabric_ref) {
      throw new PactRefusalError(
        'envelope_key_mismatch',
        403,
        `Signing key "${pinnedKey.kid}" (fabric "${pinnedKey.fabric_id}") is not authorized to approve Seam "${seamId}"; counterparty "${seam.remote_fabric_ref}" must approve.`,
        { key_id: pinnedKey.kid, key_fabric_id: pinnedKey.fabric_id, seam_id: seamId },
      );
    }
  }

  _authorizeSeamParticipant(seamId, pinnedKey) {
    const seam = this.seams.get(seamId);
    if (seam && pinnedKey.fabric_id !== seam.local_fabric_id && pinnedKey.fabric_id !== seam.remote_fabric_ref) {
      throw new PactRefusalError(
        'envelope_key_mismatch',
        403,
        `Signing key "${pinnedKey.kid}" (fabric "${pinnedKey.fabric_id}") is not a participant of Seam "${seamId}".`,
        { key_id: pinnedKey.kid, key_fabric_id: pinnedKey.fabric_id, seam_id: seamId },
      );
    }
  }

  _requireOpenSeam(seamId, nowMs) {
    const seam = this.seams.get(seamId);
    if (!seam) {
      throw new PactRefusalError('seam_not_open', 409, `Seam "${seamId}" does not exist or is not open.`, { seam_id: seamId });
    }
    if (seam.status !== 'open') {
      throw new PactRefusalError(
        'seam_not_open',
        409,
        `Seam "${seamId}" is in status "${seam.status}" and not open.`,
        { seam_id: seamId, status: seam.status },
      );
    }
    if (!Number.isFinite(seam.seam_expires_at_ms) || nowMs >= seam.seam_expires_at_ms) {
      throw new PactRefusalError(
        'seam_not_open',
        409,
        `Seam "${seamId}" mandate expired at ${seam.seam_expires_at ?? '<missing>'}.`,
        { seam_id: seamId, seam_expires_at: seam.seam_expires_at ?? null },
      );
    }
    return seam;
  }

  _recordAudit(event) {
    this.auditLog.push(event);
  }

  /**
   * POST /api/pact/v2.3/seams/propose
   */
  handlePropose(body) {
    this._requireConfigured();
    if (!isPlainObject(body)) {
      throw new PactRefusalError('envelope_malformed', 400, 'Request body must be a JSON object.');
    }

    // Check domain proposal constraints BEFORE generic shape rejection so semantic refusal codes win.
    if (
      typeof body.term_days !== 'number'
      || !Number.isInteger(body.term_days)
      || body.term_days < 1
      || body.term_days > MAX_EXPIRY_HORIZON_DAYS
    ) {
      throw new PactRefusalError(
        'seam_term_invalid',
        400,
        `term_days must be an integer between 1 and ${MAX_EXPIRY_HORIZON_DAYS} (got ${String(body.term_days)}).`,
        { term_days: body.term_days, max_expiry_horizon_days: MAX_EXPIRY_HORIZON_DAYS },
      );
    }

    const seamExpiresMs = parseRfc3339(body.seam_expires_at);
    const issuedMs = parseRfc3339(body?.signature?.issued_at);
    if (seamExpiresMs === null) {
      throw new PactRefusalError(
        'seam_term_invalid',
        400,
        'seam_expires_at must be a valid RFC 3339 UTC timestamp.',
      );
    }
    const referenceMs = issuedMs ?? this.nowFn();
    const expectedMs = referenceMs + body.term_days * MS_PER_DAY;
    if (
      seamExpiresMs <= referenceMs
      || seamExpiresMs > referenceMs + MAX_EXPIRY_HORIZON_DAYS * MS_PER_DAY + TERM_ALIGNMENT_TOLERANCE_MS
      || Math.abs(seamExpiresMs - expectedMs) > TERM_ALIGNMENT_TOLERANCE_MS
    ) {
      throw new PactRefusalError(
        'seam_term_invalid',
        400,
        `seam_expires_at must align to term_days (${body.term_days} whole days, 1..${MAX_EXPIRY_HORIZON_DAYS}) from proposal time.`,
        { term_days: body.term_days, seam_expires_at: body.seam_expires_at },
      );
    }

    if (
      typeof body.local_fabric_id === 'string'
      && typeof body.remote_fabric_ref === 'string'
      && body.local_fabric_id === body.remote_fabric_ref
    ) {
      throw new PactRefusalError(
        'seam_same_fabric',
        400,
        'A Seam MUST link two distinct Fabrics (local_fabric_id cannot equal remote_fabric_ref).',
        { local_fabric_id: body.local_fabric_id, remote_fabric_ref: body.remote_fabric_ref },
      );
    }

    const expectedKeys = [
      'message_type',
      'seam_id',
      'local_fabric_id',
      'remote_loom_ref',
      'remote_fabric_ref',
      'scope',
      'term_days',
      'seam_expires_at',
      'signature',
    ];
    if (
      !hasExactKeys(body, expectedKeys)
      || body.message_type !== 'seam.propose'
      || !isNonEmptyString(body.seam_id, 128)
      || !isNonEmptyString(body.local_fabric_id, 256)
      || !isNonEmptyString(body.remote_loom_ref, 256)
      || !isNonEmptyString(body.remote_fabric_ref, 256)
      || !isPlainObject(body.scope)
    ) {
      throw new PactRefusalError('envelope_malformed', 400, 'seam.propose envelope failed closed schema validation.');
    }

    const { pinnedKey, nowMs, sigBytes } = this._verifyCryptoAndReplay(
      body,
      (key) => this._authorizeSeamProposer(body.local_fabric_id, key),
    );

    if (this.seams.has(body.seam_id)) {
      throw new PactRefusalError(
        'seam_not_open',
        409,
        `Seam "${body.seam_id}" already exists and cannot be overwritten.`,
        { seam_id: body.seam_id, status: this.seams.get(body.seam_id).status },
      );
    }

    const record = {
      seam_id: body.seam_id,
      status: 'proposed',
      local_fabric_id: body.local_fabric_id,
      remote_loom_ref: body.remote_loom_ref,
      remote_fabric_ref: body.remote_fabric_ref,
      scope: structuredClone(body.scope),
      term_days: body.term_days,
      seam_expires_at: body.seam_expires_at,
      seam_expires_at_ms: seamExpiresMs,
      proposed_by_key_id: pinnedKey.kid,
      proposed_at: new Date(nowMs).toISOString(),
    };
    this.seams.set(body.seam_id, record);
    this._recordAudit({
      event_type: 'seam.proposed',
      seam_id: body.seam_id,
      correlation_id: body.signature.correlation_id,
      alg: body.signature.alg,
      sig_bytes: sigBytes,
      recorded_at: new Date(nowMs).toISOString(),
    });

    return {
      seam_id: record.seam_id,
      status: record.status,
      term_days: record.term_days,
      seam_expires_at: record.seam_expires_at,
      correlation_id: body.signature.correlation_id,
    };
  }

  /**
   * POST /api/pact/v2.3/seams/{seam_id}/approve
   */
  handleApprove(pathSeamId, body) {
    this._requireConfigured();
    if (!isPlainObject(body)) {
      throw new PactRefusalError('envelope_malformed', 400, 'Request body must be a JSON object.');
    }
    const expectedKeys = ['message_type', 'seam_id', 'approved_at', 'signature'];
    if (
      !hasExactKeys(body, expectedKeys)
      || body.message_type !== 'seam.approve'
      || !isNonEmptyString(body.seam_id, 128)
      || body.seam_id !== pathSeamId
      || parseRfc3339(body.approved_at) === null
    ) {
      throw new PactRefusalError('envelope_malformed', 400, 'seam.approve envelope failed closed schema validation.');
    }

    const { nowMs, sigBytes } = this._verifyCryptoAndReplay(
      body,
      (key) => this._authorizeSeamApprover(pathSeamId, key),
    );

    const seam = this.seams.get(pathSeamId);
    if (!seam || seam.status !== 'proposed' || !Number.isFinite(seam.seam_expires_at_ms) || nowMs >= seam.seam_expires_at_ms) {
      throw new PactRefusalError(
        'seam_not_open',
        409,
        `Seam "${pathSeamId}" cannot be approved from its current state.`,
        { seam_id: pathSeamId, status: seam?.status ?? 'missing' },
      );
    }

    seam.status = 'open';
    seam.approved_at = body.approved_at;
    this._recordAudit({
      event_type: 'seam.approved',
      seam_id: seam.seam_id,
      correlation_id: body.signature.correlation_id,
      alg: body.signature.alg,
      sig_bytes: sigBytes,
      recorded_at: new Date(nowMs).toISOString(),
    });

    return {
      seam_id: seam.seam_id,
      status: seam.status,
      approved_at: seam.approved_at,
      seam_expires_at: seam.seam_expires_at,
      correlation_id: body.signature.correlation_id,
    };
  }

  /**
   * POST /api/pact/v2.3/seams/{seam_id}/revoke
   */
  handleRevoke(pathSeamId, body) {
    this._requireConfigured();
    if (!isPlainObject(body)) {
      throw new PactRefusalError('envelope_malformed', 400, 'Request body must be a JSON object.');
    }
    const expectedKeys = ['message_type', 'seam_id', 'revoked_at', 'signature'];
    if (
      !hasExactKeys(body, expectedKeys)
      || body.message_type !== 'seam.revoke'
      || !isNonEmptyString(body.seam_id, 128)
      || body.seam_id !== pathSeamId
      || parseRfc3339(body.revoked_at) === null
    ) {
      throw new PactRefusalError('envelope_malformed', 400, 'seam.revoke envelope failed closed schema validation.');
    }

    const { nowMs, sigBytes } = this._verifyCryptoAndReplay(
      body,
      (key) => this._authorizeSeamParticipant(pathSeamId, key),
    );

    const seam = this.seams.get(pathSeamId);
    if (!seam || seam.status === 'revoked') {
      throw new PactRefusalError(
        'seam_not_open',
        409,
        `Seam "${pathSeamId}" is missing or already revoked.`,
        { seam_id: pathSeamId, status: seam?.status ?? 'missing' },
      );
    }

    seam.status = 'revoked';
    seam.revoked_at = body.revoked_at;
    this._recordAudit({
      event_type: 'seam.revoked',
      seam_id: seam.seam_id,
      correlation_id: body.signature.correlation_id,
      alg: body.signature.alg,
      sig_bytes: sigBytes,
      recorded_at: new Date(nowMs).toISOString(),
    });

    return {
      seam_id: seam.seam_id,
      status: seam.status,
      revoked_at: seam.revoked_at,
      correlation_id: body.signature.correlation_id,
    };
  }

  /**
   * POST /api/pact/v2.3/seams/{seam_id}/queries
   */
  handleQuery(pathSeamId, body) {
    this._requireConfigured();
    if (!isPlainObject(body)) {
      throw new PactRefusalError('envelope_malformed', 400, 'Request body must be a JSON object.');
    }
    const expectedKeys = ['message_type', 'seam_id', 'query_id', 'query_body', 'signature'];
    if (
      !hasExactKeys(body, expectedKeys)
      || body.message_type !== 'seam.query'
      || !isNonEmptyString(body.seam_id, 128)
      || body.seam_id !== pathSeamId
      || !isNonEmptyString(body.query_id, 128)
      || !isNonEmptyString(body.query_body, 4000)
    ) {
      throw new PactRefusalError('envelope_malformed', 400, 'seam.query envelope failed closed schema validation.');
    }

    const { nowMs, sigBytes } = this._verifyCryptoAndReplay(
      body,
      (key) => this._authorizeSeamParticipant(pathSeamId, key),
    );
    this._requireOpenSeam(pathSeamId, nowMs);

    const qKey = `${body.seam_id}:${body.query_id}`;
    this.queries.set(qKey, {
      seam_id: body.seam_id,
      query_id: body.query_id,
      status: 'received',
      correlation_id: body.signature.correlation_id,
      received_at: new Date(nowMs).toISOString(),
    });

    this._recordAudit({
      event_type: 'seam.query.received',
      seam_id: body.seam_id,
      query_id: body.query_id,
      correlation_id: body.signature.correlation_id,
      alg: body.signature.alg,
      sig_bytes: sigBytes,
      recorded_at: new Date(nowMs).toISOString(),
    });

    return {
      seam_id: body.seam_id,
      query_id: body.query_id,
      status: 'accepted',
      correlation_id: body.signature.correlation_id,
    };
  }

  /**
   * POST /api/pact/v2.3/seams/{seam_id}/queries/{query_id}/extract-release
   */
  handleExtractRelease(pathSeamId, pathQueryId, body) {
    this._requireConfigured();
    if (!isPlainObject(body)) {
      throw new PactRefusalError('envelope_malformed', 400, 'Request body must be a JSON object.');
    }

    // Check release-gate verdict BEFORE closed schema validation so verdict != HELD returns release_gate_not_held (409).
    if (body.verdict !== 'HELD') {
      throw new PactRefusalError(
        'release_gate_not_held',
        409,
        `Extract release refused: verdict must be "HELD" (got "${String(body.verdict)}").`,
        { seam_id: pathSeamId, query_id: pathQueryId, verdict: body.verdict ?? null },
      );
    }

    const expectedKeys = [
      'seam_id',
      'query_id',
      'extract_text',
      'digest',
      'hash_alg',
      'released_at',
      'verdict',
      'signature',
    ];
    if (
      !hasExactKeys(body, expectedKeys)
      || !isNonEmptyString(body.seam_id, 128)
      || body.seam_id !== pathSeamId
      || !isNonEmptyString(body.query_id, 128)
      || body.query_id !== pathQueryId
      || !isNonEmptyString(body.extract_text, 65536)
      || typeof body.hash_alg !== 'string'
      || !ALLOWED_HASH_ALGS.includes(body.hash_alg)
      || typeof body.digest !== 'string'
      || !HEX_DIGEST_RE.test(body.digest)
      || body.digest.length !== EXPECTED_HEX_LEN[body.hash_alg]
      || parseRfc3339(body.released_at) === null
    ) {
      throw new PactRefusalError(
        'envelope_malformed',
        400,
        'seam.extract_release envelope failed strict 8-field closed schema validation.',
      );
    }

    const expectedDigest = computeExtractDigest(body.extract_text, body.hash_alg);
    if (body.digest !== expectedDigest) {
      throw new PactRefusalError(
        'envelope_malformed',
        400,
        'Extract digest does not match hash_alg(extract_text).',
        { hash_alg: body.hash_alg },
      );
    }

    const { nowMs, sigBytes } = this._verifyCryptoAndReplay(
      body,
      (key) => this._authorizeSeamParticipant(pathSeamId, key),
    );
    this._requireOpenSeam(pathSeamId, nowMs);

    this._recordAudit({
      event_type: 'seam.extract.received',
      seam_id: body.seam_id,
      query_id: body.query_id,
      correlation_id: body.signature.correlation_id,
      digest: body.digest,
      hash_alg: body.hash_alg,
      alg: body.signature.alg,
      sig_bytes: sigBytes,
      recorded_at: new Date(nowMs).toISOString(),
    });

    return {
      seam_id: body.seam_id,
      query_id: body.query_id,
      verdict: 'HELD',
      digest: body.digest,
      hash_alg: body.hash_alg,
      alg: body.signature.alg,
      sig_bytes: sigBytes,
      correlation_id: body.signature.correlation_id,
    };
  }

  /**
   * POST /api/pact/v2.3/seams/{seam_id}/queries/{query_id}/gap-receipt
   */
  handleGapReceipt(pathSeamId, pathQueryId, body) {
    this._requireConfigured();
    if (!isPlainObject(body)) {
      throw new PactRefusalError('envelope_malformed', 400, 'Request body must be a JSON object.');
    }
    const expectedKeys = ['seam_id', 'query_id', 'reason', 'recorded_at', 'signature'];
    if (
      !hasExactKeys(body, expectedKeys)
      || !isNonEmptyString(body.seam_id, 128)
      || body.seam_id !== pathSeamId
      || !isNonEmptyString(body.query_id, 128)
      || body.query_id !== pathQueryId
      || !isNonEmptyString(body.reason, 500)
      || parseRfc3339(body.recorded_at) === null
    ) {
      throw new PactRefusalError('envelope_malformed', 400, 'seam.gap_receipt envelope failed closed schema validation.');
    }

    const { nowMs, sigBytes } = this._verifyCryptoAndReplay(
      body,
      (key) => this._authorizeSeamParticipant(pathSeamId, key),
    );
    this._requireOpenSeam(pathSeamId, nowMs);

    this._recordAudit({
      event_type: 'seam.gap.received',
      seam_id: body.seam_id,
      query_id: body.query_id,
      correlation_id: body.signature.correlation_id,
      alg: body.signature.alg,
      sig_bytes: sigBytes,
      recorded_at: new Date(nowMs).toISOString(),
    });

    return {
      seam_id: body.seam_id,
      query_id: body.query_id,
      status: 'gap_recorded',
      recorded_at: body.recorded_at,
      correlation_id: body.signature.correlation_id,
    };
  }

  /**
   * POST /api/pact/v2.3/seams/{seam_id}/queries/{query_id}/variation-opened
   */
  handleVariationOpened(pathSeamId, pathQueryId, body) {
    this._requireConfigured();
    if (!isPlainObject(body)) {
      throw new PactRefusalError('envelope_malformed', 400, 'Request body must be a JSON object.');
    }
    const expectedKeys = ['seam_id', 'query_id', 'status', 'signature'];
    if (
      !hasExactKeys(body, expectedKeys)
      || !isNonEmptyString(body.seam_id, 128)
      || body.seam_id !== pathSeamId
      || !isNonEmptyString(body.query_id, 128)
      || body.query_id !== pathQueryId
      || body.status !== 'variation_opened'
    ) {
      throw new PactRefusalError(
        'envelope_malformed',
        400,
        'seam.variation_opened envelope failed closed schema validation.',
      );
    }

    const { nowMs, sigBytes } = this._verifyCryptoAndReplay(
      body,
      (key) => this._authorizeSeamParticipant(pathSeamId, key),
    );
    this._requireOpenSeam(pathSeamId, nowMs);

    this._recordAudit({
      event_type: 'seam.variation.received',
      seam_id: body.seam_id,
      query_id: body.query_id,
      correlation_id: body.signature.correlation_id,
      alg: body.signature.alg,
      sig_bytes: sigBytes,
      recorded_at: new Date(nowMs).toISOString(),
    });

    return {
      seam_id: body.seam_id,
      query_id: body.query_id,
      status: 'variation_opened',
      correlation_id: body.signature.correlation_id,
    };
  }
}
