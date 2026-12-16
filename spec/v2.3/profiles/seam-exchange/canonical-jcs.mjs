/**
 * RFC 8785 (JSON Canonicalization Scheme — JCS) serializer for PACT v2.3 Seam Exchange.
 * Zero external dependencies.
 */

function compareUtf16(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/**
 * Serialize a JSON-compatible value into an RFC 8785 (JCS) canonical JSON string.
 * @param {unknown} value
 * @returns {string}
 */
export function canonicalizeJcs(value) {
  if (value === null) return 'null';
  const t = typeof value;
  if (t === 'boolean') return value ? 'true' : 'false';
  if (t === 'number') {
    if (!Number.isFinite(value)) {
      throw new TypeError('RFC 8785 JCS forbids non-finite numbers (NaN/Infinity).');
    }
    return Object.is(value, -0) ? '0' : JSON.stringify(value);
  }
  if (t === 'string') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const items = [];
    for (let i = 0; i < value.length; i += 1) {
      const el = value[i];
      items.push(el === undefined ? 'null' : canonicalizeJcs(el));
    }
    return `[${items.join(',')}]`;
  }
  if (t === 'object') {
    const keys = Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort(compareUtf16);
    const entries = keys.map((k) => `${JSON.stringify(k)}:${canonicalizeJcs(value[k])}`);
    return `{${entries.join(',')}}`;
  }
  throw new TypeError(`Unsupported type for RFC 8785 JCS serialization: ${t}`);
}

/**
 * Produce the UTF-8 canonical signing input bytes for any Seam Exchange message:
 * RFC 8785 (JCS) canonical JSON of the entire message with signature.sig removed.
 *
 * @param {Record<string, unknown>} message
 * @returns {Buffer}
 */
export function canonicalSigningBytes(message) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) {
    throw new TypeError('Seam Exchange message must be a JSON object.');
  }
  if (!message.signature || typeof message.signature !== 'object' || Array.isArray(message.signature)) {
    throw new TypeError('Seam Exchange message must include a signature object.');
  }
  const cloned = structuredClone(message);
  delete cloned.signature.sig;
  return Buffer.from(canonicalizeJcs(cloned), 'utf8');
}
