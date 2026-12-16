/**
 * Cryptographic primitives for PACT v2.3 Seam Exchange (pact.seam-exchange/v0.1).
 *
 * Uses native Node.js 24+ (OpenSSL 3.5+) crypto with ZERO external dependencies:
 * - ML-DSA-87 (NIST FIPS 204): exact 4,627-byte raw signature (6,170 base64url chars)
 * - ES256 (ECDSA P-256 / SHA-256, IEEE P1363): exact 64-byte raw signature (86 base64url chars)
 *   with explicit NIST P-256 on-curve point validation.
 */

import crypto from 'node:crypto';
import { canonicalSigningBytes } from './canonical-jcs.mjs';

export const ALLOWED_SIGNATURE_ALGS = Object.freeze(['ML-DSA-87', 'ES256']);
export const ALLOWED_HASH_ALGS = Object.freeze(['sha256', 'sha384', 'sha512']);
export const ML_DSA_87_SIG_BYTES = 4627;
export const ML_DSA_87_SIG_B64U_LEN = 6170;
export const ES256_SIG_BYTES = 64;
export const ES256_SIG_B64U_LEN = 86;

// NIST P-256 (secp256r1 / prime256v1) curve parameters (FIPS 186-5)
const P256_P = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn;
const P256_A = P256_P - 3n;
const P256_B = 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn;

const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

/**
 * Decode a strict unpadded base64url string. Rejects padding, whitespace, or non-canonical encodings.
 * @param {string} value
 * @returns {Buffer | null}
 */
export function decodeStrictBase64Url(value) {
  if (typeof value !== 'string' || value.length === 0 || !BASE64URL_RE.test(value)) {
    return null;
  }
  if (value.length % 4 === 1) {
    return null;
  }
  const buf = Buffer.from(value, 'base64url');
  if (buf.toString('base64url') !== value) {
    return null;
  }
  return buf;
}

/**
 * Convert a big-endian unsigned byte Buffer into a BigInt.
 * @param {Buffer} buf
 * @returns {bigint}
 */
function bufferToBigInt(buf) {
  return BigInt(`0x${buf.toString('hex')}`);
}

/**
 * Verify that EC JWK coordinates (x, y) represent a valid point on the NIST P-256 curve
 * (excluding the point at infinity): 0 < x < p, 0 < y < p, and y^2 === x^3 + a*x + b (mod p).
 *
 * @param {{ kty?: string, crv?: string, x?: string, y?: string }} jwk
 * @returns {boolean}
 */
export function verifyP256PointOnCurve(jwk) {
  if (!jwk || jwk.kty !== 'EC' || jwk.crv !== 'P-256') {
    return false;
  }
  const xBuf = decodeStrictBase64Url(jwk.x);
  const yBuf = decodeStrictBase64Url(jwk.y);
  if (!xBuf || !yBuf || xBuf.length !== 32 || yBuf.length !== 32) {
    return false;
  }
  const x = bufferToBigInt(xBuf);
  const y = bufferToBigInt(yBuf);
  if (x <= 0n || x >= P256_P || y <= 0n || y >= P256_P) {
    return false;
  }
  const lhs = (y * y) % P256_P;
  const x3 = (((x * x) % P256_P) * x) % P256_P;
  const rhs = (x3 + ((P256_A * x) % P256_P) + P256_B) % P256_P;
  return lhs === rhs;
}

/**
 * Compute the lowercase hex digest of UTF-8 extract text for a permitted hash algorithm.
 * @param {string} extractText
 * @param {'sha256' | 'sha384' | 'sha512'} hashAlg
 * @returns {string}
 */
export function computeExtractDigest(extractText, hashAlg = 'sha256') {
  if (!ALLOWED_HASH_ALGS.includes(hashAlg)) {
    throw new Error(`Unsupported hash_alg: ${hashAlg}`);
  }
  return crypto.createHash(hashAlg).update(extractText, 'utf8').digest('hex');
}

/**
 * Load a Node.js KeyObject from a public key entry in pact-seam-jwks.json.
 * @param {Record<string, unknown>} keyEntry
 * @returns {crypto.KeyObject}
 */
export function loadPublicKey(keyEntry) {
  if (!keyEntry || typeof keyEntry !== 'object') {
    throw new Error('Public key entry is required.');
  }
  if (keyEntry.alg === 'ML-DSA-87') {
    if (keyEntry.kty === 'AKP' && typeof keyEntry.pub === 'string') {
      return crypto.createPublicKey({
        key: { kty: 'AKP', alg: 'ML-DSA-87', pub: keyEntry.pub },
        format: 'jwk',
      });
    }
    if (typeof keyEntry.spki_pem === 'string') {
      return crypto.createPublicKey({ key: keyEntry.spki_pem, format: 'pem', type: 'spki' });
    }
    throw new Error('ML-DSA-87 public key entry must provide AKP JWK pub or spki_pem.');
  }
  if (keyEntry.alg === 'ES256') {
    if (!verifyP256PointOnCurve(keyEntry)) {
      throw new Error('ES256 public key failed NIST P-256 on-curve validation.');
    }
    return crypto.createPublicKey({
      key: { kty: 'EC', crv: 'P-256', x: keyEntry.x, y: keyEntry.y },
      format: 'jwk',
    });
  }
  throw new Error(`Disallowed public key algorithm: ${String(keyEntry.alg)}`);
}

/**
 * Load a Node.js KeyObject from a private key entry in test-private-keys.json.
 * @param {Record<string, unknown>} privEntry
 * @returns {crypto.KeyObject}
 */
export function loadPrivateKey(privEntry) {
  if (!privEntry || typeof privEntry !== 'object') {
    throw new Error('Private key entry is required.');
  }
  if (typeof privEntry.pkcs8_pem === 'string') {
    return crypto.createPrivateKey({ key: privEntry.pkcs8_pem, format: 'pem', type: 'pkcs8' });
  }
  if (privEntry.jwk && typeof privEntry.jwk === 'object') {
    return crypto.createPrivateKey({ key: privEntry.jwk, format: 'jwk' });
  }
  throw new Error('Private key entry must include pkcs8_pem or jwk.');
}

/**
 * Generate a test keypair for ML-DSA-87 or ES256 and export both public JWKS entry and private key material.
 * @param {{ kid: string, fabric_id: string, alg: 'ML-DSA-87' | 'ES256' }} opts
 */
export function generateKeyPairEntry({ kid, fabric_id, alg }) {
  if (alg === 'ML-DSA-87') {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ml-dsa-87');
    const pubJwk = publicKey.export({ format: 'jwk' });
    const privJwk = privateKey.export({ format: 'jwk' });
    const spkiPem = publicKey.export({ format: 'pem', type: 'spki' });
    const pkcs8Pem = privateKey.export({ format: 'pem', type: 'pkcs8' });
    return {
      publicEntry: {
        kid,
        use: 'sig',
        kty: pubJwk.kty,
        alg: 'ML-DSA-87',
        fabric_id,
        pub: pubJwk.pub,
        spki_pem: spkiPem,
      },
      privateEntry: {
        kid,
        alg: 'ML-DSA-87',
        fabric_id,
        jwk: privJwk,
        pkcs8_pem: pkcs8Pem,
      },
    };
  }
  if (alg === 'ES256') {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const pubJwk = publicKey.export({ format: 'jwk' });
    const privJwk = privateKey.export({ format: 'jwk' });
    const spkiPem = publicKey.export({ format: 'pem', type: 'spki' });
    const pkcs8Pem = privateKey.export({ format: 'pem', type: 'pkcs8' });
    if (!verifyP256PointOnCurve(pubJwk)) {
      throw new Error('Generated P-256 key failed on-curve check.');
    }
    return {
      publicEntry: {
        kid,
        use: 'sig',
        kty: 'EC',
        crv: 'P-256',
        alg: 'ES256',
        fabric_id,
        x: pubJwk.x,
        y: pubJwk.y,
        spki_pem: spkiPem,
      },
      privateEntry: {
        kid,
        alg: 'ES256',
        fabric_id,
        jwk: privJwk,
        pkcs8_pem: pkcs8Pem,
      },
    };
  }
  throw new Error(`Unsupported key algorithm: ${alg}`);
}

/**
 * Sign a Seam Exchange message envelope using ML-DSA-87 or ES256 over RFC 8785 (JCS) canonical JSON.
 * Returns a new cloned message with signature.sig populated.
 *
 * @param {Record<string, any>} message
 * @param {Record<string, any>} privateKeyEntry
 * @returns {Record<string, any>}
 */
export function signEnvelope(message, privateKeyEntry) {
  const alg = privateKeyEntry.alg;
  if (!ALLOWED_SIGNATURE_ALGS.includes(alg)) {
    throw new Error(`Disallowed signing algorithm: ${alg}`);
  }
  const cloned = structuredClone(message);
  cloned.signature = {
    ...cloned.signature,
    alg,
    key_id: privateKeyEntry.kid,
  };
  delete cloned.signature.sig;

  const canonicalBytes = canonicalSigningBytes(cloned);
  const privKey = loadPrivateKey(privateKeyEntry);
  let rawSig;
  if (alg === 'ML-DSA-87') {
    rawSig = crypto.sign(null, canonicalBytes, privKey);
    if (rawSig.length !== ML_DSA_87_SIG_BYTES) {
      throw new Error(`Expected ${ML_DSA_87_SIG_BYTES}-byte ML-DSA-87 signature, got ${rawSig.length}`);
    }
  } else {
    rawSig = crypto.sign('sha256', canonicalBytes, { key: privKey, dsaEncoding: 'ieee-p1363' });
    if (rawSig.length !== ES256_SIG_BYTES) {
      throw new Error(`Expected ${ES256_SIG_BYTES}-byte ES256 IEEE P1363 signature, got ${rawSig.length}`);
    }
  }
  cloned.signature.sig = rawSig.toString('base64url');
  return cloned;
}

/**
 * Verify a signed Seam Exchange message against a pinned public key entry.
 * Returns { ok: true, alg, sigBytes } on success, or { ok: false, reason } on failure.
 *
 * @param {Record<string, any>} message
 * @param {Record<string, any>} publicKeyEntry
 * @returns {{ ok: boolean, alg?: string, sigBytes?: number, reason?: string }}
 */
export function verifyEnvelopeSignature(message, publicKeyEntry) {
  const sigObj = message?.signature;
  if (!sigObj || typeof sigObj !== 'object') {
    return { ok: false, reason: 'Missing signature object.' };
  }
  if (!ALLOWED_SIGNATURE_ALGS.includes(sigObj.alg)) {
    return { ok: false, reason: `Algorithm ${String(sigObj.alg)} is not on the allow-list.` };
  }
  if (!publicKeyEntry || publicKeyEntry.alg !== sigObj.alg) {
    return { ok: false, reason: 'Public key algorithm does not match signature.alg.' };
  }

  const sigBuf = decodeStrictBase64Url(sigObj.sig);
  if (!sigBuf) {
    return { ok: false, reason: 'signature.sig is not valid unpadded base64url.' };
  }

  const expectedLen = sigObj.alg === 'ML-DSA-87' ? ML_DSA_87_SIG_BYTES : ES256_SIG_BYTES;
  if (sigBuf.length !== expectedLen) {
    return {
      ok: false,
      reason: `Expected ${expectedLen}-byte signature for ${sigObj.alg}, got ${sigBuf.length} bytes.`,
    };
  }

  let pubKey;
  try {
    pubKey = loadPublicKey(publicKeyEntry);
  } catch (err) {
    return { ok: false, reason: err.message };
  }

  let canonicalBytes;
  try {
    canonicalBytes = canonicalSigningBytes(message);
  } catch (err) {
    return { ok: false, reason: err.message };
  }

  let verified = false;
  if (sigObj.alg === 'ML-DSA-87') {
    verified = crypto.verify(null, canonicalBytes, pubKey, sigBuf);
  } else {
    verified = crypto.verify('sha256', canonicalBytes, { key: pubKey, dsaEncoding: 'ieee-p1363' }, sigBuf);
  }

  if (!verified) {
    return { ok: false, reason: `Cryptographic verification failed for ${sigObj.alg}.` };
  }
  return { ok: true, alg: sigObj.alg, sigBytes: sigBuf.length };
}
