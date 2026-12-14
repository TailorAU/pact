import crypto from "node:crypto";

/**
 * Self-contained RFC 8785 (JCS) deterministic JSON canonicalizer & SHA-256 digest
 * for the `slices/physics` vertical slice (respecting strict slice isolation).
 */
export function canonicalizePhysicsJsonRfc8785(value: unknown): string {
  const ancestors = new Set<object>();

  function serialize(node: unknown): string | undefined {
    if (node === undefined) return undefined;
    if (node === null) return "null";
    const t = typeof node;
    if (t === "boolean") return node ? "true" : "false";
    if (t === "number") {
      if (!Number.isFinite(node)) {
        throw new TypeError("RFC 8785 JCS forbids non-finite numbers");
      }
      return Object.is(node, -0) ? "0" : JSON.stringify(node);
    }
    if (t === "string") return JSON.stringify(node);
    if (t === "bigint" || t === "symbol" || t === "function") {
      throw new TypeError(`RFC 8785 JCS cannot serialize type '${t}'`);
    }

    const obj = node as object;
    if (ancestors.has(obj)) {
      throw new TypeError("RFC 8785 JCS forbids circular references");
    }
    ancestors.add(obj);
    try {
      if (Array.isArray(obj)) {
        const items: string[] = [];
        for (let i = 0; i < obj.length; i += 1) {
          const el = serialize(obj[i]);
          items.push(el === undefined ? "null" : el);
        }
        return `[${items.join(",")}]`;
      }
      const proto = Object.getPrototypeOf(obj);
      if (proto !== Object.prototype && proto !== null) {
        throw new TypeError("RFC 8785 JCS only accepts plain JSON objects");
      }
      const rec = obj as Record<string, unknown>;
      const keys = Object.keys(rec).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      const parts: string[] = [];
      for (const k of keys) {
        const v = serialize(rec[k]);
        if (v !== undefined) {
          parts.push(`${JSON.stringify(k)}:${v}`);
        }
      }
      return `{${parts.join(",")}}`;
    } finally {
      ancestors.delete(obj);
    }
  }

  const root = serialize(value);
  if (root === undefined) {
    throw new TypeError("RFC 8785 JCS cannot serialize root undefined");
  }
  return root;
}

export function sha256PhysicsJcsDigest(value: unknown): string {
  const canonical = canonicalizePhysicsJsonRfc8785(value);
  const hex = crypto.createHash("sha256").update(canonical, "utf8").digest("hex");
  return `sha256:${hex}`;
}
