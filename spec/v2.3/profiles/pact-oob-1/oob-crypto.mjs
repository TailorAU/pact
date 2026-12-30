/**
 * PACT-OOB-1 Cryptographic Primitives
 * Zero external dependencies — Node.js built-ins (`node:crypto`) + pure BigInt P-256 math.
 *
 * Implements:
 *   - Explicit NIST P-256 (secp256r1) on-curve verification (y^2 == x^3 - 3x + b mod p)
 *   - SEC1 compressed (33-byte) and uncompressed (65-byte) P-256 point encode/decode
 *   - Deterministic RFC 6979 ECDSA P-256 SHA-256 signing -> 64-byte IEEE P1363 r || s
 *   - Strict ES256 verification via node:crypto (`dsaEncoding: 'ieee-p1363'`) + P1363 bounds
 *   - E2E Sign-then-Encrypt: ECDH P-256 + HKDF-SHA-256 + AES-256-GCM with deterministic CBOR AAD
 *   - CRC-16/CCITT-FALSE (poly 0x1021, init 0xFFFF, xorout 0x0000)
 */

import crypto from 'node:crypto';
import { encodeDeterministicCbor } from './cbor-deterministic.mjs';

// NIST P-256 (secp256r1 / prime256v1) domain parameters (FIPS 186-4 / SEC 2)
export const P256_P = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn;
export const P256_A = P256_P - 3n;
export const P256_B = 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn;
export const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
export const P256_GX = 0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296n;
export const P256_GY = 0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5n;

/** 32 zero bytes — explicit HKDF-SHA-256 salt (RFC 5869 §2.2 equivalent to empty salt). */
export const E2E_HKDF_SALT = new Uint8Array(32);

export function bytesToHex(bytes) {
  return Buffer.from(bytes).toString('hex');
}

export function hexToBytes(hex) {
  if (typeof hex !== 'string' || hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) {
    throw new Error('Invalid hex string');
  }
  return new Uint8Array(Buffer.from(hex, 'hex'));
}

export function encodeBase64Url(bytes) {
  return Buffer.from(bytes).toString('base64url');
}

/**
 * Strict canonical base64url decoder (no padding, rejects non-canonical trailing bits).
 * @param {string} str
 * @returns {Uint8Array}
 */
export function decodeBase64UrlStrict(str) {
  if (typeof str !== 'string' || str.length === 0) {
    throw new Error('Empty base64url string');
  }
  if (!/^[A-Za-z0-9_-]+$/.test(str)) {
    throw new Error('Invalid characters in base64url string');
  }
  if (str.length % 4 === 1) {
    throw new Error('Invalid base64url length');
  }
  const buf = new Uint8Array(Buffer.from(str, 'base64url'));
  if (encodeBase64Url(buf) !== str) {
    throw new Error('Non-canonical base64url encoding');
  }
  return buf;
}

export function bytesToBigInt(bytes) {
  let result = 0n;
  for (const b of bytes) {
    result = (result << 8n) | BigInt(b);
  }
  return result;
}

export function bigIntToBytes32(val) {
  if (val < 0n || val >= 1n << 256n) {
    throw new Error('BigInt out of 32-byte unsigned range');
  }
  const out = new Uint8Array(32);
  let rem = val;
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(rem & 0xffn);
    rem >>= 8n;
  }
  return out;
}

function mod(a, m) {
  const r = a % m;
  return r >= 0n ? r : r + m;
}

function modPow(base, exp, modulus) {
  let result = 1n;
  let b = mod(base, modulus);
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % modulus;
    b = (b * b) % modulus;
    e >>= 1n;
  }
  return result;
}

function modInv(a, m) {
  // Extended Euclidean algorithm
  let t = 0n;
  let newT = 1n;
  let r = m;
  let newR = mod(a, m);
  while (newR !== 0n) {
    const q = r / newR;
    [t, newT] = [newT, t - q * newT];
    [r, newR] = [newR, r - q * newR];
  }
  if (r !== 1n) throw new Error('Modular inverse does not exist');
  return t < 0n ? t + m : t;
}

/**
 * Explicit NIST P-256 on-curve check:
 *   0 <= x < p, 0 <= y < p, (x, y) != (0, 0), and y^2 == x^3 - 3x + b (mod p).
 *
 * @param {bigint} x
 * @param {bigint} y
 * @returns {boolean}
 */
export function isOnP256Curve(x, y) {
  if (typeof x !== 'bigint' || typeof y !== 'bigint') return false;
  if (x < 0n || x >= P256_P || y < 0n || y >= P256_P) return false;
  if (x === 0n && y === 0n) return false;
  const lhs = mod(y * y, P256_P);
  const rhs = mod(mod(x * x * x, P256_P) + P256_A * x + P256_B, P256_P);
  return lhs === rhs;
}

// Affine elliptic curve point addition and scalar multiplication on NIST P-256
// (used for deterministic test-vector key generation and RFC 6979 signing).
function pointAdd(p1, p2) {
  if (p1 === null) return p2;
  if (p2 === null) return p1;
  const [x1, y1] = p1;
  const [x2, y2] = p2;
  if (x1 === x2) {
    if (mod(y1 + y2, P256_P) === 0n) return null;
    // Point doubling
    const lam = mod((3n * x1 * x1 + P256_A) * modInv(2n * y1, P256_P), P256_P);
    const x3 = mod(lam * lam - 2n * x1, P256_P);
    const y3 = mod(lam * (x1 - x3) - y1, P256_P);
    return [x3, y3];
  }
  const lam = mod((y2 - y1) * modInv(x2 - x1, P256_P), P256_P);
  const x3 = mod(lam * lam - x1 - x2, P256_P);
  const y3 = mod(lam * (x1 - x3) - y1, P256_P);
  return [x3, y3];
}

function scalarMult(k, point = [P256_GX, P256_GY]) {
  if (k <= 0n || k >= P256_N) {
    throw new Error('P-256 scalar out of range [1, n-1]');
  }
  let result = null;
  let addend = point;
  let rem = k;
  while (rem > 0n) {
    if (rem & 1n) result = pointAdd(result, addend);
    addend = pointAdd(addend, addend);
    rem >>= 1n;
  }
  return result;
}

/**
 * Derive public point (x, y) from P-256 private scalar d.
 * @param {bigint} d
 * @returns {{ x: Uint8Array, y: Uint8Array, compressed: Uint8Array, uncompressed: Uint8Array }}
 */
export function p256PublicFromPrivate(d) {
  const pt = scalarMult(d);
  if (!pt || !isOnP256Curve(pt[0], pt[1])) {
    throw new Error('Failed to derive valid P-256 public point');
  }
  const x = bigIntToBytes32(pt[0]);
  const y = bigIntToBytes32(pt[1]);
  const compressed = compressP256Point(x, y);
  const uncompressed = new Uint8Array(65);
  uncompressed[0] = 0x04;
  uncompressed.set(x, 1);
  uncompressed.set(y, 33);
  return { x, y, compressed, uncompressed };
}

/**
 * Encode P-256 (x, y) as 33-byte SEC1 compressed point.
 * @param {Uint8Array} xBytes
 * @param {Uint8Array} yBytes
 * @returns {Uint8Array}
 */
export function compressP256Point(xBytes, yBytes) {
  if (xBytes.length !== 32 || yBytes.length !== 32) {
    throw new Error('P-256 coordinates must be 32 bytes each');
  }
  const x = bytesToBigInt(xBytes);
  const y = bytesToBigInt(yBytes);
  if (!isOnP256Curve(x, y)) {
    throw new Error('Point is not on NIST P-256 curve');
  }
  const out = new Uint8Array(33);
  out[0] = (y & 1n) === 0n ? 0x02 : 0x03;
  out.set(xBytes, 1);
  return out;
}

/**
 * Decode and strictly validate a 33-byte SEC1 compressed NIST P-256 point.
 * P256_P === 3 (mod 4), so sqrt(z) = z^((p+1)/4) mod p.
 *
 * @param {Uint8Array} compressed
 * @returns {{ x: Uint8Array, y: Uint8Array, uncompressed: Uint8Array }}
 */
export function decompressP256Point(compressed) {
  if (!(compressed instanceof Uint8Array) || compressed.length !== 33) {
    throw new Error('Compressed SEC1 P-256 point must be exact 33 bytes');
  }
  const prefix = compressed[0];
  if (prefix !== 0x02 && prefix !== 0x03) {
    throw new Error(`Invalid compressed SEC1 prefix: 0x${prefix.toString(16)}`);
  }
  const xBytes = compressed.slice(1, 33);
  const x = bytesToBigInt(xBytes);
  if (x >= P256_P) {
    throw new Error('Compressed P-256 x coordinate >= p');
  }
  const rhs = mod(mod(x * x * x, P256_P) + P256_A * x + P256_B, P256_P);
  const exp = (P256_P + 1n) >> 2n;
  let y = modPow(rhs, exp, P256_P);
  if (mod(y * y, P256_P) !== rhs) {
    throw new Error('Compressed point does not lie on NIST P-256 curve (no square root)');
  }
  const expectedOdd = prefix === 0x03;
  const isOdd = (y & 1n) === 1n;
  if (isOdd !== expectedOdd) {
    y = P256_P - y;
  }
  if (!isOnP256Curve(x, y)) {
    throw new Error('Decompressed point failed P-256 on-curve check');
  }
  const yBytes = bigIntToBytes32(y);
  const uncompressed = new Uint8Array(65);
  uncompressed[0] = 0x04;
  uncompressed.set(xBytes, 1);
  uncompressed.set(yBytes, 33);
  return { x: xBytes, y: yBytes, uncompressed };
}

/**
 * Validate a JWK EC P-256 public key (checks kty, crv, exact 32-byte x & y, and P-256 curve equation).
 * @param {Record<string, unknown>} jwk
 * @returns {{ ok: true, x: Uint8Array, y: Uint8Array, keyObject: crypto.KeyObject } | { ok: false, code: string, reason: string }}
 */
export function validateP256Jwk(jwk) {
  if (!jwk || typeof jwk !== 'object') {
    return { ok: false, code: 'oob.kid_unknown', reason: 'JWK entry is missing or not an object' };
  }
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256') {
    return {
      ok: false,
      code: 'oob.alg_disallowed',
      reason: `Unsupported JWK key type/curve: kty=${String(jwk.kty)}, crv=${String(jwk.crv)}`,
    };
  }
  let xBytes;
  let yBytes;
  try {
    xBytes = decodeBase64UrlStrict(String(jwk.x ?? ''));
    yBytes = decodeBase64UrlStrict(String(jwk.y ?? ''));
  } catch (err) {
    return { ok: false, code: 'oob.key_off_curve', reason: `Invalid JWK coordinate encoding: ${err.message}` };
  }
  if (xBytes.length !== 32 || yBytes.length !== 32) {
    return { ok: false, code: 'oob.key_off_curve', reason: 'P-256 JWK coordinates must be exact 32 bytes each' };
  }
  const x = bytesToBigInt(xBytes);
  const y = bytesToBigInt(yBytes);
  if (!isOnP256Curve(x, y)) {
    return { ok: false, code: 'oob.key_off_curve', reason: 'JWK public key (x, y) does not lie on NIST P-256 curve' };
  }
  try {
    const keyObject = crypto.createPublicKey({
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: encodeBase64Url(xBytes),
        y: encodeBase64Url(yBytes),
      },
      format: 'jwk',
    });
    return { ok: true, x: xBytes, y: yBytes, keyObject };
  } catch (err) {
    return { ok: false, code: 'oob.key_off_curve', reason: `Failed to import P-256 public key: ${err.message}` };
  }
}

/**
 * Deterministic RFC 6979 nonce generation (HMAC-SHA-256) for NIST P-256.
 * Produces deterministic, reproducible standard ECDSA signatures for conformance vectors.
 *
 * @param {Uint8Array} privKeyBytes32
 * @param {Uint8Array} hashBytes32
 * @returns {bigint}
 */
function rfc6979GenerateK(privKeyBytes32, hashBytes32) {
  const hmac = (key, ...parts) => {
    const h = crypto.createHmac('sha256', key);
    for (const p of parts) h.update(p);
    return new Uint8Array(h.digest());
  };

  // bits2octets(h1) for P-256 (qlen = 256, hlen = 256)
  const h1Int = bytesToBigInt(hashBytes32) % P256_N;
  const h1Octets = bigIntToBytes32(h1Int);

  let V = new Uint8Array(32).fill(0x01);
  let K = new Uint8Array(32).fill(0x00);

  K = hmac(K, V, Uint8Array.of(0x00), privKeyBytes32, h1Octets);
  V = hmac(K, V);
  K = hmac(K, V, Uint8Array.of(0x01), privKeyBytes32, h1Octets);
  V = hmac(K, V);

  for (let attempt = 0; attempt < 1000; attempt++) {
    V = hmac(K, V);
    const k = bytesToBigInt(V);
    if (k >= 1n && k < P256_N) {
      return k;
    }
    K = hmac(K, V, Uint8Array.of(0x00));
    V = hmac(K, V);
  }
  throw new Error('RFC 6979 failed to derive valid k');
}

/**
 * Sign arbitrary message bytes with deterministic RFC 6979 ECDSA P-256 + SHA-256.
 * Returns exact 64-byte IEEE P1363 signature (r || s).
 *
 * @param {Uint8Array} privateKeyBytes32
 * @param {Uint8Array} messageBytes
 * @returns {Uint8Array}
 */
export function signEs256P1363(privateKeyBytes32, messageBytes) {
  if (!(privateKeyBytes32 instanceof Uint8Array) || privateKeyBytes32.length !== 32) {
    throw new Error('P-256 private scalar must be 32 bytes');
  }
  const d = bytesToBigInt(privateKeyBytes32);
  if (d < 1n || d >= P256_N) {
    throw new Error('P-256 private scalar out of range [1, n-1]');
  }
  const hash = new Uint8Array(crypto.createHash('sha256').update(messageBytes).digest());
  const z = bytesToBigInt(hash);
  const k = rfc6979GenerateK(privateKeyBytes32, hash);
  const pt = scalarMult(k);
  if (!pt) throw new Error('Unexpected point at infinity during ECDSA signing');
  const r = pt[0] % P256_N;
  if (r === 0n) throw new Error('Unexpected r === 0 during ECDSA signing');
  const s = mod(modInv(k, P256_N) * mod(z + r * d, P256_N), P256_N);
  if (s === 0n) throw new Error('Unexpected s === 0 during ECDSA signing');

  const sig = new Uint8Array(64);
  sig.set(bigIntToBytes32(r), 0);
  sig.set(bigIntToBytes32(s), 32);
  return sig;
}

/**
 * Verify a fixed 64-byte IEEE P1363 ES256 signature against a validated P-256 KeyObject.
 * Checks 1 <= r < n and 1 <= s < n before invoking node:crypto.verify.
 *
 * @param {crypto.KeyObject} publicKeyObject
 * @param {Uint8Array} messageBytes
 * @param {Uint8Array} signatureP1363
 * @returns {boolean}
 */
export function verifyEs256P1363(publicKeyObject, messageBytes, signatureP1363) {
  if (!(signatureP1363 instanceof Uint8Array) || signatureP1363.length !== 64) {
    return false;
  }
  const r = bytesToBigInt(signatureP1363.subarray(0, 32));
  const s = bytesToBigInt(signatureP1363.subarray(32, 64));
  if (r < 1n || r >= P256_N || s < 1n || s >= P256_N) {
    return false;
  }
  return crypto.verify(
    'sha256',
    messageBytes,
    { key: publicKeyObject, dsaEncoding: 'ieee-p1363' },
    signatureP1363,
  );
}

/**
 * Compute PACT-OOB-1 Sig_structure deterministic CBOR bytes:
 *   ["PACT-OOB-1-SIG", 1, alg, kid, type, seq, nonce, iat, exp, body]
 *
 * @param {{ v: number, alg: string, kid: string, type: number, seq: number, nonce: Uint8Array, iat: number, exp: number, body: Map<unknown, unknown> | Record<string, unknown> }} fields
 * @returns {Uint8Array}
 */
export function buildSigStructureBytes(fields) {
  return encodeDeterministicCbor([
    'PACT-OOB-1-SIG',
    fields.v,
    fields.alg,
    fields.kid,
    fields.type,
    fields.seq,
    fields.nonce,
    fields.iat,
    fields.exp,
    fields.body,
  ]);
}

/**
 * Compute PACT-OOB-1 E2E HKDF info deterministic CBOR bytes:
 *   ["PACT-OOB-1-E2E", 1, "ECDH-ES+A256GCM", rkid, epk]
 *
 * @param {string} rkid
 * @param {Uint8Array} epkCompressed33
 * @returns {Uint8Array}
 */
export function buildE2eHkdfInfo(rkid, epkCompressed33) {
  return encodeDeterministicCbor(['PACT-OOB-1-E2E', 1, 'ECDH-ES+A256GCM', rkid, epkCompressed33]);
}

/**
 * Compute PACT-OOB-1 E2E AES-256-GCM AAD deterministic CBOR bytes:
 *   ["PACT-OOB-1-AAD", 1, 2, "ECDH-ES+A256GCM", rkid, epk, iv]
 *
 * @param {string} rkid
 * @param {Uint8Array} epkCompressed33
 * @param {Uint8Array} iv12
 * @returns {Uint8Array}
 */
export function buildE2eAad(rkid, epkCompressed33, iv12) {
  return encodeDeterministicCbor(['PACT-OOB-1-AAD', 1, 2, 'ECDH-ES+A256GCM', rkid, epkCompressed33, iv12]);
}

/**
 * Compute 32-byte raw ECDH P-256 X-coordinate shared secret.
 * @param {Uint8Array} privateKeyBytes32
 * @param {Uint8Array} peerUncompressed65
 * @returns {Uint8Array}
 */
export function computeEcdhP256SharedSecret(privateKeyBytes32, peerUncompressed65) {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.setPrivateKey(privateKeyBytes32);
  const secret = new Uint8Array(ecdh.computeSecret(peerUncompressed65));
  if (secret.length !== 32) {
    throw new Error('ECDH P-256 shared secret must be 32 bytes');
  }
  return secret;
}

/**
 * Derive 32-byte AES-256-GCM CEK via HKDF-SHA-256 (RFC 5869).
 * @param {Uint8Array} sharedSecret32
 * @param {Uint8Array} info
 * @returns {Uint8Array}
 */
export function deriveE2eCek(sharedSecret32, info) {
  return new Uint8Array(crypto.hkdfSync('sha256', sharedSecret32, E2E_HKDF_SALT, info, 32));
}

/**
 * Encrypt a complete mode=1 signed envelope CBOR byte buffer into a mode=2 E2E envelope.
 * Accepts optional deterministic ephemeralPrivateKeyBytes32 and ivBytes12 for conformance vector generation.
 *
 * @param {{
 *   plaintextSignedEnvelopeBytes: Uint8Array,
 *   rkid: string,
 *   recipientJwk: Record<string, unknown>,
 *   ephemeralPrivateKeyBytes32?: Uint8Array,
 *   ivBytes12?: Uint8Array
 * }} params
 */
export function encryptOobE2e({
  plaintextSignedEnvelopeBytes,
  rkid,
  recipientJwk,
  ephemeralPrivateKeyBytes32,
  ivBytes12,
}) {
  const validatedRecipient = validateP256Jwk(recipientJwk);
  if (!validatedRecipient.ok) {
    throw new Error(`Invalid recipient JWK: ${validatedRecipient.reason}`);
  }
  const recipientUncompressed = new Uint8Array(65);
  recipientUncompressed[0] = 0x04;
  recipientUncompressed.set(validatedRecipient.x, 1);
  recipientUncompressed.set(validatedRecipient.y, 33);

  const epkPriv = ephemeralPrivateKeyBytes32 ?? new Uint8Array(crypto.randomBytes(32));
  const epkPub = p256PublicFromPrivate(bytesToBigInt(epkPriv));
  const iv = ivBytes12 ?? new Uint8Array(crypto.randomBytes(12));
  if (iv.length !== 12) {
    throw new Error('AES-256-GCM IV must be exact 12 bytes');
  }

  const sharedSecret = computeEcdhP256SharedSecret(epkPriv, recipientUncompressed);
  const info = buildE2eHkdfInfo(rkid, epkPub.compressed);
  const cek = deriveE2eCek(sharedSecret, info);
  const aad = buildE2eAad(rkid, epkPub.compressed, iv);

  const cipher = crypto.createCipheriv('aes-256-gcm', cek, iv, { authTagLength: 16 });
  cipher.setAAD(aad);
  const ctPart1 = cipher.update(plaintextSignedEnvelopeBytes);
  const ctPart2 = cipher.final();
  const ct = new Uint8Array(Buffer.concat([ctPart1, ctPart2]));
  const tag = new Uint8Array(cipher.getAuthTag());

  const outerMap = new Map([
    [1, 1],
    [2, 2],
    [3, 'ECDH-ES+A256GCM'],
    [4, rkid],
    [5, epkPub.compressed],
    [6, iv],
    [7, ct],
    [8, tag],
  ]);
  const cborBytes = encodeDeterministicCbor(outerMap);

  return {
    envelopeMap: outerMap,
    cborBytes,
    intermediates: {
      epk_compressed: epkPub.compressed,
      shared_secret: sharedSecret,
      salt: E2E_HKDF_SALT,
      info,
      aad,
      cek,
      iv,
      ct,
      tag,
    },
  };
}

/**
 * Decrypt a decoded mode=2 E2E envelope map using the recipient's P-256 private scalar.
 * Strictly validates epk on NIST P-256 before ECDH and enforces AES-256-GCM auth tag + outer AAD.
 *
 * @param {Map<unknown, unknown>} outerMap
 * @param {Uint8Array} recipientPrivateKeyBytes32
 * @returns {{ ok: true, plaintextBytes: Uint8Array, intermediates: Record<string, Uint8Array> } | { ok: false, code: string, reason: string }}
 */
export function decryptOobE2eMap(outerMap, recipientPrivateKeyBytes32) {
  const rkid = outerMap.get(4);
  const epk = outerMap.get(5);
  const iv = outerMap.get(6);
  const ct = outerMap.get(7);
  const tag = outerMap.get(8);

  if (typeof rkid !== 'string' || rkid.length === 0 || rkid.length > 64) {
    return { ok: false, code: 'oob.malformed_envelope', reason: 'Invalid rkid in E2E envelope' };
  }
  if (!(epk instanceof Uint8Array) || epk.length !== 33) {
    return { ok: false, code: 'oob.key_off_curve', reason: 'epk must be a 33-byte compressed SEC1 P-256 point' };
  }
  let epkDecompressed;
  try {
    epkDecompressed = decompressP256Point(epk);
  } catch (err) {
    return { ok: false, code: 'oob.key_off_curve', reason: `Invalid ephemeral public key (epk): ${err.message}` };
  }
  if (!(iv instanceof Uint8Array) || iv.length !== 12) {
    return { ok: false, code: 'oob.malformed_envelope', reason: 'iv must be exact 12 bytes' };
  }
  if (!(ct instanceof Uint8Array) || ct.length === 0) {
    return { ok: false, code: 'oob.malformed_envelope', reason: 'ct must be a non-empty byte string' };
  }
  if (!(tag instanceof Uint8Array) || tag.length !== 16) {
    return { ok: false, code: 'oob.malformed_envelope', reason: 'tag must be exact 16 bytes' };
  }

  try {
    const sharedSecret = computeEcdhP256SharedSecret(recipientPrivateKeyBytes32, epkDecompressed.uncompressed);
    const info = buildE2eHkdfInfo(rkid, epk);
    const cek = deriveE2eCek(sharedSecret, info);
    const aad = buildE2eAad(rkid, epk, iv);

    const decipher = crypto.createDecipheriv('aes-256-gcm', cek, iv, { authTagLength: 16 });
    decipher.setAAD(aad);
    decipher.setAuthTag(tag);
    const pt1 = decipher.update(ct);
    const pt2 = decipher.final();
    const plaintextBytes = new Uint8Array(Buffer.concat([pt1, pt2]));
    return {
      ok: true,
      plaintextBytes,
      intermediates: {
        shared_secret: sharedSecret,
        salt: E2E_HKDF_SALT,
        info,
        aad,
        cek,
        iv,
        ct,
        tag,
      },
    };
  } catch (err) {
    return { ok: false, code: 'oob.e2e_decrypt_failed', reason: `AES-256-GCM decryption failed: ${err.message}` };
  }
}

/**
 * CRC-16/CCITT-FALSE: poly 0x1021, init 0xFFFF, refin=false, refout=false, xorout=0x0000.
 * Standard check value: crc16CcittFalse(Buffer.from('123456789')) === 0x29B1.
 *
 * @param {Uint8Array} bytes
 * @returns {number} uint16 (0..65535)
 */
export function crc16CcittFalse(bytes) {
  let crc = 0xffff;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i] << 8;
    for (let bit = 0; bit < 8; bit++) {
      if ((crc & 0x8000) !== 0) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }
  return crc;
}
