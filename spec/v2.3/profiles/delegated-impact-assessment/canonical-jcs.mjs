/**
 * Zero-dependency RFC 8785 (JSON Canonicalization Scheme — JCS) serializer
 * and canonical digest helpers for the PACT v2.3 Delegated Impact Assessment
 * profile (draft, RFC #133).
 */

import { createHash } from 'node:crypto';

/**
 * Compare two JavaScript strings by UTF-16 code units (RFC 8785 §3.2.3).
 * Never uses locale-dependent collation.
 */
function compareUtf16CodeUnits(a, b) {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const ca = a.charCodeAt(i);
    const cb = b.charCodeAt(i);
    if (ca !== cb) return ca < cb ? -1 : 1;
  }
  return a.length - b.length;
}

/**
 * Serialize any JSON-compatible value into RFC 8785 (JCS) canonical JSON.
 */
export function canonicalizeJcs(value) {
  if (value === null) return 'null';

  const t = typeof value;
  if (t === 'boolean') return value ? 'true' : 'false';
  if (t === 'number') {
    if (!Number.isFinite(value)) {
      throw new TypeError('RFC 8785 JCS does not permit NaN or Infinity');
    }
    // ES6 Number-to-String matches RFC 8785 §3.2.2.3; normalize -0 to 0.
    return Object.is(value, -0) ? '0' : JSON.stringify(value);
  }
  if (t === 'string') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const parts = value.map((item) => {
      if (item === undefined || typeof item === 'function' || typeof item === 'symbol') {
        return 'null';
      }
      return canonicalizeJcs(item);
    });
    return `[${parts.join(',')}]`;
  }
  if (t === 'object') {
    const keys = Object.keys(value)
      .filter((k) => value[k] !== undefined && typeof value[k] !== 'function' && typeof value[k] !== 'symbol')
      .sort(compareUtf16CodeUnits);
    const entries = keys.map((k) => `${JSON.stringify(k)}:${canonicalizeJcs(value[k])}`);
    return `{${entries.join(',')}}`;
  }

  throw new TypeError(`Unsupported value type for JCS canonicalization: ${t}`);
}

/**
 * Produce the RFC 8785 canonical JSON string signed for a receipt
 * (all receipt fields EXCEPT `signature`).
 */
export function canonicalReceiptPayload(receipt) {
  const clone = { ...receipt };
  delete clone.signature;
  return canonicalizeJcs(clone);
}

/**
 * Compute a single-encoding canonical lowercase-hex digest (`sha256:`, `sha384:`, `sha3-256:`).
 */
export function computeCanonicalDigest(alg, input) {
  const supported = new Set(['sha256', 'sha384', 'sha3-256']);
  if (!supported.has(alg)) {
    throw new RangeError(`Unsupported canonical digest algorithm: ${alg}`);
  }
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return `${alg}:${createHash(alg).update(buf).digest('hex')}`;
}
