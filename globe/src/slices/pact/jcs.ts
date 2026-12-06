import crypto from "node:crypto";

/**
 * RFC 8785 (JCS) deterministic JSON canonicalization:
 * - Honors object `toJSON(key)` strictly once per value per ECMAScript JSON serialization (with full cycle protection).
 * - Rejects non-plain non-Array objects (Map, Set, boxed primitives, custom classes without toJSON).
 * - Object keys sorted strictly by UTF-16 code unit order (RFC 8785 §3.2.3).
 * - Numbers serialized per ES6 Number serialization (RFC 8785 §3.2.2.3); -0 -> 0; non-finite throws.
 */
export function canonicalizeJsonRfc8785(value: unknown): string {
  const ancestors = new Set<object>();

  function serialize(rawNode: unknown, key: string): string | undefined {
    let sourceObj: object | null = null;
    let node = rawNode;

    if (node !== null && typeof node === "object") {
      const candidate = (node as { toJSON?: unknown }).toJSON;
      if (typeof candidate === "function") {
        sourceObj = node as object;
        if (ancestors.has(sourceObj)) {
          throw new TypeError("RFC 8785 JCS forbids circular references");
        }
        ancestors.add(sourceObj);
        try {
          node = (candidate as (k: string) => unknown).call(sourceObj, key);
        } catch (err) {
          ancestors.delete(sourceObj);
          throw err;
        }
      }
    }

    try {
      if (node === undefined) {
        return undefined;
      }
      if (node === null) {
        return "null";
      }
      const t = typeof node;
      if (t === "boolean") {
        return node ? "true" : "false";
      }
      if (t === "number") {
        if (!Number.isFinite(node)) {
          throw new TypeError("RFC 8785 JCS forbids non-finite numbers");
        }
        return Object.is(node, -0) ? "0" : JSON.stringify(node);
      }
      if (t === "string") {
        return JSON.stringify(node);
      }
      if (t === "bigint" || t === "symbol" || t === "function") {
        throw new TypeError(`RFC 8785 JCS cannot serialize type '${t}'`);
      }

      const obj = node as object;
      const addedConverted = obj !== sourceObj;
      if (addedConverted && ancestors.has(obj)) {
        throw new TypeError("RFC 8785 JCS forbids circular references");
      }
      if (!addedConverted) {
        throw new TypeError("RFC 8785 JCS forbids self-returning toJSON()");
      }
      ancestors.add(obj);
      try {
        if (Array.isArray(obj)) {
          const items: string[] = [];
          for (let i = 0; i < obj.length; i += 1) {
            const serializedEl = serialize(obj[i], String(i));
            items.push(serializedEl === undefined ? "null" : serializedEl);
          }
          return `[${items.join(",")}]`;
        }

        const proto = Object.getPrototypeOf(obj);
        if (proto !== Object.prototype && proto !== null) {
          throw new TypeError("RFC 8785 JCS only accepts plain JSON objects (or objects implementing toJSON)");
        }

        const rec = obj as Record<string, unknown>;
        const keys = Object.keys(rec).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
        const parts: string[] = [];
        for (const k of keys) {
          const serializedVal = serialize(rec[k], k);
          if (serializedVal === undefined) {
            continue;
          }
          parts.push(`${JSON.stringify(k)}:${serializedVal}`);
        }
        return `{${parts.join(",")}}`;
      } finally {
        ancestors.delete(obj);
      }
    } finally {
      if (sourceObj !== null) {
        ancestors.delete(sourceObj);
      }
    }
  }

  const root = serialize(value, "");
  if (root === undefined) {
    throw new TypeError("RFC 8785 JCS cannot serialize root undefined");
  }
  return root;
}

/**
 * Computes `sha256:<hex>` digest over the RFC 8785 canonical JSON UTF-8 bytes.
 */
export function sha256JcsDigest(value: unknown): string {
  const canonical = canonicalizeJsonRfc8785(value);
  const digestHex = crypto.createHash("sha256").update(canonical, "utf8").digest("hex");
  return `sha256:${digestHex}`;
}

/**
 * Computes unpadded 43-char base64url SHA-256 digest over RFC 8785 canonical JSON UTF-8 bytes
 * (PACT v2.3 §17.6 / §25.7 `payload_hash`).
 */
export function sha256JcsBase64Url(value: unknown): string {
  const canonical = canonicalizeJsonRfc8785(value);
  return crypto.createHash("sha256").update(canonical, "utf8").digest("base64url");
}
