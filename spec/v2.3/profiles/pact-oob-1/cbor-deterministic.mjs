/**
 * PACT-OOB-1 Deterministic CBOR (RFC 8949 Section 4.2)
 * Zero external dependencies — Node.js built-ins only.
 *
 * Enforces strict RFC 8949 §4.2 canonical encoding and fail-closed decoding:
 *   - Shortest-length integer encoding (unsigned major 0, negative major 1)
 *   - Definite-length byte strings (2), UTF-8 text strings (3), arrays (4), maps (5)
 *   - Strict UTF-8 validation on text strings
 *   - Byte-wise lexicographic map key ordering (RFC 8949 §4.2.1), no duplicate keys
 *   - Zero indefinite-length items (additional info 31 rejected)
 *   - Zero floating-point numbers (float16/32/64 rejected in signed control-plane cores)
 *   - Zero CBOR semantic tags (major 6 rejected in PACT-OOB-1 core)
 *   - Zero trailing bytes after root item
 */

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

export class CborCanonicalError extends Error {
  /**
   * @param {string} message
   * @param {string} [code]
   */
  constructor(message, code = 'oob.non_canonical_cbor') {
    super(message);
    this.name = 'CborCanonicalError';
    this.code = code;
  }
}

/**
 * Compare two byte arrays lexicographically (RFC 8949 §4.2.1).
 * @param {Uint8Array} a
 * @param {Uint8Array} b
 * @returns {number} <0 if a<b, 0 if equal, >0 if a>b
 */
export function compareBytes(a, b) {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}

/**
 * Encode CBOR initial byte + shortest-length argument for major type 0..5.
 * @param {number} major
 * @param {number | bigint} value
 * @returns {Uint8Array}
 */
function encodeHead(major, value) {
  const big = typeof value === 'bigint' ? value : BigInt(value);
  if (big < 0n || big > 0xffffffffffffffffn) {
    throw new CborCanonicalError(`CBOR integer argument out of uint64 range: ${big}`);
  }
  const majorBits = major << 5;
  if (big <= 23n) {
    return Uint8Array.of(majorBits | Number(big));
  }
  if (big <= 0xffn) {
    return Uint8Array.of(majorBits | 24, Number(big));
  }
  if (big <= 0xffffn) {
    const n = Number(big);
    return Uint8Array.of(majorBits | 25, (n >>> 8) & 0xff, n & 0xff);
  }
  if (big <= 0xffffffffn) {
    const n = Number(big);
    return Uint8Array.of(
      majorBits | 26,
      (n >>> 24) & 0xff,
      (n >>> 16) & 0xff,
      (n >>> 8) & 0xff,
      n & 0xff,
    );
  }
  const out = new Uint8Array(9);
  out[0] = majorBits | 27;
  let rem = big;
  for (let i = 8; i >= 1; i--) {
    out[i] = Number(rem & 0xffn);
    rem >>= 8n;
  }
  return out;
}

/**
 * Concatenate an array of Uint8Arrays.
 * @param {Uint8Array[]} chunks
 * @returns {Uint8Array}
 */
export function concatBytes(chunks) {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

/**
 * Encode a JavaScript value into RFC 8949 Section 4.2 deterministic CBOR.
 *
 * Supported JS types:
 *   - Integer number (safe integer, no floats, no -0) or bigint in [-2^64, 2^64-1]
 *   - Uint8Array / Buffer -> major 2 (bstr)
 *   - string -> major 3 (tstr, UTF-8)
 *   - Array -> major 4 (array)
 *   - Map or plain Object -> major 5 (map, keys sorted byte-wise lexicographically)
 *   - boolean (false/true), null -> major 7 simple values
 *
 * @param {unknown} value
 * @param {number} [depth]
 * @returns {Uint8Array}
 */
export function encodeDeterministicCbor(value, depth = 0) {
  if (depth > 32) {
    throw new CborCanonicalError('Maximum CBOR nesting depth exceeded');
  }
  if (value === null) {
    return Uint8Array.of(0xf6);
  }
  if (value === false) {
    return Uint8Array.of(0xf4);
  }
  if (value === true) {
    return Uint8Array.of(0xf5);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || !Number.isInteger(value)) {
      throw new CborCanonicalError(
        `Floating-point and non-finite numbers are forbidden in PACT-OOB-1 CBOR: ${value}`,
      );
    }
    if (Object.is(value, -0)) {
      throw new CborCanonicalError('Negative zero (-0) is forbidden in PACT-OOB-1 CBOR');
    }
    if (!Number.isSafeInteger(value)) {
      throw new CborCanonicalError(`Unsafe integer must be passed as BigInt: ${value}`);
    }
    if (value >= 0) {
      return encodeHead(0, value);
    }
    return encodeHead(1, -1 - value);
  }
  if (typeof value === 'bigint') {
    if (value >= 0n) {
      return encodeHead(0, value);
    }
    return encodeHead(1, -1n - value);
  }
  if (value instanceof Uint8Array) {
    const head = encodeHead(2, value.length);
    return concatBytes([head, value]);
  }
  if (typeof value === 'string') {
    const utf8 = textEncoder.encode(value);
    const head = encodeHead(3, utf8.length);
    return concatBytes([head, utf8]);
  }
  if (Array.isArray(value)) {
    const parts = [encodeHead(4, value.length)];
    for (const item of value) {
      parts.push(encodeDeterministicCbor(item, depth + 1));
    }
    return concatBytes(parts);
  }
  if (value instanceof Map || (typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype)) {
    /** @type {Array<{ kBytes: Uint8Array, vBytes: Uint8Array }>} */
    const entries = [];
    if (value instanceof Map) {
      for (const [k, v] of value.entries()) {
        entries.push({
          kBytes: encodeDeterministicCbor(k, depth + 1),
          vBytes: encodeDeterministicCbor(v, depth + 1),
        });
      }
    } else {
      for (const [k, v] of Object.entries(value)) {
        entries.push({
          kBytes: encodeDeterministicCbor(k, depth + 1),
          vBytes: encodeDeterministicCbor(v, depth + 1),
        });
      }
    }
    entries.sort((a, b) => compareBytes(a.kBytes, b.kBytes));
    for (let i = 1; i < entries.length; i++) {
      if (compareBytes(entries[i - 1].kBytes, entries[i].kBytes) === 0) {
        throw new CborCanonicalError('Duplicate map key detected during CBOR encoding');
      }
    }
    const parts = [encodeHead(5, entries.length)];
    for (const entry of entries) {
      parts.push(entry.kBytes, entry.vBytes);
    }
    return concatBytes(parts);
  }
  throw new CborCanonicalError(`Unsupported value type for PACT-OOB-1 CBOR: ${typeof value}`);
}

/**
 * Strictly decode RFC 8949 Section 4.2 deterministic CBOR.
 * Rejects any non-canonical encoding fail-closed with CborCanonicalError.
 *
 * Maps are decoded as JavaScript `Map` instances so integer keys retain their exact numeric type.
 *
 * @param {Uint8Array} bytes
 * @param {{ maxDepth?: number }} [options]
 * @returns {unknown}
 */
export function decodeDeterministicCbor(bytes, options = {}) {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
    throw new CborCanonicalError('CBOR input must be a non-empty Uint8Array');
  }
  const maxDepth = options.maxDepth ?? 32;
  let offset = 0;

  function ensureAvailable(n) {
    if (offset + n > bytes.length) {
      throw new CborCanonicalError('Unexpected end of CBOR input');
    }
  }

  /**
   * Read shortest-length CBOR argument for additional info 0..27.
   * Rejects non-shortest encodings and indefinite-length (31) / reserved (28..30).
   * @param {number} ai
   * @returns {bigint}
   */
  function readCanonicalUint(ai) {
    if (ai < 24) {
      return BigInt(ai);
    }
    if (ai === 24) {
      ensureAvailable(1);
      const val = bytes[offset++];
      if (val < 24) {
        throw new CborCanonicalError(`Non-shortest 1-byte integer encoding: ${val}`);
      }
      return BigInt(val);
    }
    if (ai === 25) {
      ensureAvailable(2);
      const val = (bytes[offset] << 8) | bytes[offset + 1];
      offset += 2;
      if (val <= 0xff) {
        throw new CborCanonicalError(`Non-shortest 2-byte integer encoding: ${val}`);
      }
      return BigInt(val);
    }
    if (ai === 26) {
      ensureAvailable(4);
      const val =
        ((bytes[offset] << 24) >>> 0) +
        (bytes[offset + 1] << 16) +
        (bytes[offset + 2] << 8) +
        bytes[offset + 3];
      offset += 4;
      if (val <= 0xffff) {
        throw new CborCanonicalError(`Non-shortest 4-byte integer encoding: ${val}`);
      }
      return BigInt(val);
    }
    if (ai === 27) {
      ensureAvailable(8);
      let val = 0n;
      for (let i = 0; i < 8; i++) {
        val = (val << 8n) | BigInt(bytes[offset++]);
      }
      if (val <= 0xffffffffn) {
        throw new CborCanonicalError(`Non-shortest 8-byte integer encoding: ${val}`);
      }
      return val;
    }
    if (ai === 31) {
      throw new CborCanonicalError('Indefinite-length CBOR items are forbidden');
    }
    throw new CborCanonicalError(`Reserved CBOR additional info: ${ai}`);
  }

  function toJsInt(big) {
    if (big >= BigInt(Number.MIN_SAFE_INTEGER) && big <= BigInt(Number.MAX_SAFE_INTEGER)) {
      return Number(big);
    }
    return big;
  }

  function readItem(depth) {
    if (depth > maxDepth) {
      throw new CborCanonicalError('Maximum CBOR nesting depth exceeded');
    }
    ensureAvailable(1);
    const initial = bytes[offset++];
    const major = initial >>> 5;
    const ai = initial & 0x1f;

    switch (major) {
      case 0: {
        const val = readCanonicalUint(ai);
        return toJsInt(val);
      }
      case 1: {
        const val = readCanonicalUint(ai);
        return toJsInt(-1n - val);
      }
      case 2: {
        const lenBig = readCanonicalUint(ai);
        if (lenBig > BigInt(bytes.length - offset)) {
          throw new CborCanonicalError('Byte string length exceeds remaining input');
        }
        const len = Number(lenBig);
        const slice = bytes.slice(offset, offset + len);
        offset += len;
        return slice;
      }
      case 3: {
        const lenBig = readCanonicalUint(ai);
        if (lenBig > BigInt(bytes.length - offset)) {
          throw new CborCanonicalError('Text string length exceeds remaining input');
        }
        const len = Number(lenBig);
        const slice = bytes.subarray(offset, offset + len);
        offset += len;
        try {
          return textDecoder.decode(slice);
        } catch {
          throw new CborCanonicalError('Invalid UTF-8 in CBOR text string');
        }
      }
      case 4: {
        const lenBig = readCanonicalUint(ai);
        if (lenBig > BigInt(bytes.length - offset)) {
          throw new CborCanonicalError('Array length exceeds remaining input');
        }
        const len = Number(lenBig);
        const arr = new Array(len);
        for (let i = 0; i < len; i++) {
          arr[i] = readItem(depth + 1);
        }
        return arr;
      }
      case 5: {
        const lenBig = readCanonicalUint(ai);
        if (lenBig > BigInt(bytes.length - offset)) {
          throw new CborCanonicalError('Map length exceeds remaining input');
        }
        const len = Number(lenBig);
        const map = new Map();
        /** @type {Uint8Array | null} */
        let prevKeyBytes = null;
        for (let i = 0; i < len; i++) {
          const keyStart = offset;
          const key = readItem(depth + 1);
          const keyEnd = offset;
          const keyBytes = bytes.subarray(keyStart, keyEnd);
          if (prevKeyBytes !== null) {
            const cmp = compareBytes(prevKeyBytes, keyBytes);
            if (cmp === 0) {
              throw new CborCanonicalError('Duplicate map key in CBOR map');
            }
            if (cmp > 0) {
              throw new CborCanonicalError('CBOR map keys are not in RFC 8949 §4.2.1 byte-wise lexicographic order');
            }
          }
          prevKeyBytes = keyBytes;
          const val = readItem(depth + 1);
          map.set(key, val);
        }
        return map;
      }
      case 6: {
        throw new CborCanonicalError('CBOR semantic tags are forbidden in PACT-OOB-1 core envelopes');
      }
      case 7: {
        if (ai === 20) return false;
        if (ai === 21) return true;
        if (ai === 22) return null;
        if (ai === 25 || ai === 26 || ai === 27) {
          throw new CborCanonicalError('Floating-point values are forbidden in PACT-OOB-1 CBOR');
        }
        if (ai === 24) {
          throw new CborCanonicalError('Non-canonical or unsupported 1-byte simple value in CBOR');
        }
        if (ai === 31) {
          throw new CborCanonicalError('Unexpected indefinite-length break code (0xff)');
        }
        throw new CborCanonicalError(`Unsupported CBOR simple value: ${ai}`);
      }
      default:
        throw new CborCanonicalError(`Invalid CBOR major type: ${major}`);
    }
  }

  const root = readItem(0);
  if (offset !== bytes.length) {
    throw new CborCanonicalError(`Trailing bytes after CBOR root item (${bytes.length - offset} extra byte(s))`);
  }
  return root;
}
