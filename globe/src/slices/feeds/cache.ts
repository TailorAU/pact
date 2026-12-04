import type {
  StaleGraceCache,
  StaleGraceCacheOptions,
  StaleGraceCacheResult,
} from "../../ports/telemetry-adapter.js";

interface CacheEntry {
  value: unknown;
  bytes: number;
  expiresAtMs: number;
  staleUntilMs: number;
}

function estimateByteSize(value: unknown, limit: number): number {
  const visited = new Set<object>();
  let total = 0;

  function visit(node: unknown): boolean {
    if (total > limit) {
      return false;
    }
    if (node === null || node === undefined) {
      total += 8;
      return total <= limit;
    }
    const t = typeof node;
    if (t === "boolean" || t === "number") {
      total += 8;
      return total <= limit;
    }
    if (t === "string") {
      total += Buffer.byteLength(node as string, "utf8");
      return total <= limit;
    }
    if (t === "bigint") {
      total += Buffer.byteLength((node as bigint).toString(10), "utf8") + 8;
      return total <= limit;
    }
    if (t === "symbol" || t === "function") {
      total += 64;
      return total <= limit;
    }

    const obj = node as object;
    if (visited.has(obj)) {
      total += 8;
      return total <= limit;
    }
    visited.add(obj);

    if (obj instanceof ArrayBuffer) {
      total += obj.byteLength;
      return total <= limit;
    }
    if (ArrayBuffer.isView(obj)) {
      total += obj.byteLength;
      return total <= limit;
    }
    if (obj instanceof Date) {
      total += 24;
      return total <= limit;
    }
    if (obj instanceof RegExp) {
      total += Buffer.byteLength(obj.source, "utf8") + 16;
      return total <= limit;
    }
    if (Array.isArray(obj)) {
      total += 16;
      for (let i = 0; i < obj.length; i += 1) {
        if (!visit(obj[i])) {
          return false;
        }
      }
      return total <= limit;
    }
    if (obj instanceof Map) {
      total += 32;
      for (const [k, v] of obj.entries()) {
        if (!visit(k) || !visit(v)) {
          return false;
        }
      }
      return total <= limit;
    }
    if (obj instanceof Set) {
      total += 32;
      for (const v of obj.values()) {
        if (!visit(v)) {
          return false;
        }
      }
      return total <= limit;
    }

    total += 32;
    const keys = Reflect.ownKeys(obj);
    for (const key of keys) {
      total += typeof key === "string" ? Buffer.byteLength(key, "utf8") : 16;
      if (total > limit) {
        return false;
      }
      const propVal = (obj as Record<PropertyKey, unknown>)[key];
      if (!visit(propVal)) {
        return false;
      }
    }
    return total <= limit;
  }

  try {
    return visit(value) ? total : Number.POSITIVE_INFINITY;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

function formatStaleReason(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  if (!cleaned) {
    return "upstream loader failed";
  }
  return cleaned.length > 200 ? `${cleaned.slice(0, 197)}...` : cleaned;
}

function normalizeZero(n: number): number {
  return Object.is(n, -0) ? 0 : n;
}

/**
 * Quantizes geographic coordinates into a bounded spatial cache key so nearby viewport pans
 * coalesce instead of fragmenting bounded cache partitions (REQ-PG-FEEDS-001).
 */
export function quantizeSpatialCacheKey(
  namespace: string,
  lat: number,
  lon: number,
  stepDeg = 0.25,
): string {
  const safeNs = namespace.trim() || "default";
  const safeStep = Number.isFinite(stepDeg) ? Math.max(1e-4, Math.min(90, stepDeg)) : 0.25;
  const clampedLat = Number.isFinite(lat) ? Math.max(-90, Math.min(90, lat)) : 0;
  const wrappedLon = Number.isFinite(lon) ? ((((lon + 180) % 360) + 360) % 360) - 180 : 0;
  const qLat = normalizeZero(Math.max(-90, Math.min(90, Math.round(clampedLat / safeStep) * safeStep)));
  const qLonRaw = Math.round(wrappedLon / safeStep) * safeStep;
  const qLonWrapped = qLonRaw >= 180 ? qLonRaw - 360 : qLonRaw < -180 ? qLonRaw + 360 : qLonRaw;
  const qLon = normalizeZero(qLonWrapped);
  return `${safeNs}:${qLat.toFixed(4)},${qLon.toFixed(4)}`;
}

export interface StaleGraceCacheExtended extends StaleGraceCache {
  getStaleCached<T>(key: string): StaleGraceCacheResult<T> | null;
  stats(): { readonly entries: number; readonly bytes: number };
}

/**
 * Bounded namespaced cache with singleflight request coalescing and stale-grace retention:
 * - Enforces explicit maxEntries and maxBytes caps via LRU eviction (fail-closed sizing).
 * - Coalesces concurrent identical misses into a single upstream loader invocation.
 * - Preserves expired entries through staleGraceMs until replacement succeeds; never deletes
 *   expired entries before loader resolution and never caches upstream errors as live data.
 */
export function createStaleGraceCache(
  options: StaleGraceCacheOptions,
  nowFn: () => number = Date.now,
): StaleGraceCacheExtended {
  const namespace = options.namespace.trim();
  if (!namespace) {
    throw new RangeError("StaleGraceCache namespace must be non-empty");
  }
  if (!Number.isInteger(options.maxEntries) || options.maxEntries < 1) {
    throw new RangeError("StaleGraceCache maxEntries must be an integer >= 1");
  }
  if (!Number.isInteger(options.maxBytes) || options.maxBytes < 1) {
    throw new RangeError("StaleGraceCache maxBytes must be an integer >= 1");
  }
  if (!Number.isFinite(options.ttlMs) || options.ttlMs < 0) {
    throw new RangeError("StaleGraceCache ttlMs must be finite and >= 0");
  }
  if (!Number.isFinite(options.staleGraceMs) || options.staleGraceMs < 0) {
    throw new RangeError("StaleGraceCache staleGraceMs must be finite and >= 0");
  }

  const entries = new Map<string, CacheEntry>();
  const inflight = new Map<string, Promise<StaleGraceCacheResult<unknown>>>();
  let totalBytes = 0;

  function namespacedKey(key: string): string {
    return `${namespace}\u0000${key}`;
  }

  function touchLru(fullKey: string, entry: CacheEntry): void {
    entries.delete(fullKey);
    entries.set(fullKey, entry);
  }

  function removeEntry(fullKey: string): void {
    const existing = entries.get(fullKey);
    if (existing) {
      totalBytes -= existing.bytes;
      entries.delete(fullKey);
    }
  }

  function storeEntry(fullKey: string, value: unknown, nowMs: number): void {
    const bytes = estimateByteSize(value, options.maxBytes);
    removeEntry(fullKey);
    if (!Number.isFinite(bytes) || bytes > options.maxBytes) {
      return;
    }
    while (entries.size >= options.maxEntries || totalBytes + bytes > options.maxBytes) {
      const oldestKey = entries.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      removeEntry(oldestKey);
    }
    const expiresAtMs = nowMs + options.ttlMs;
    entries.set(fullKey, {
      value,
      bytes,
      expiresAtMs,
      staleUntilMs: expiresAtMs + options.staleGraceMs,
    });
    totalBytes += bytes;
  }

  return {
    getStaleCached<T>(key: string): StaleGraceCacheResult<T> | null {
      const fullKey = namespacedKey(key);
      const entry = entries.get(fullKey);
      if (!entry) {
        return null;
      }
      const nowMs = nowFn();
      if (nowMs <= entry.expiresAtMs) {
        touchLru(fullKey, entry);
        return { value: entry.value as T, mode: "live" };
      }
      if (nowMs <= entry.staleUntilMs) {
        touchLru(fullKey, entry);
        return { value: entry.value as T, mode: "degraded", staleReason: "stale-grace cache hit" };
      }
      return null;
    },

    async getOrLoad<T>(key: string, loader: () => Promise<T>): Promise<StaleGraceCacheResult<T>> {
      const fullKey = namespacedKey(key);
      const nowMs = nowFn();
      const existing = entries.get(fullKey);

      if (existing && nowMs <= existing.expiresAtMs) {
        touchLru(fullKey, existing);
        return { value: existing.value as T, mode: "live" };
      }

      const pending = inflight.get(fullKey);
      if (pending) {
        return (await pending) as StaleGraceCacheResult<T>;
      }

      const task: Promise<StaleGraceCacheResult<unknown>> = (async () => {
        try {
          const fresh = await loader();
          storeEntry(fullKey, fresh, nowFn());
          return { value: fresh, mode: "live" as const };
        } catch (err) {
          const current = entries.get(fullKey);
          const failureNow = nowFn();
          if (current && failureNow <= current.staleUntilMs) {
            touchLru(fullKey, current);
            return {
              value: current.value,
              mode: "degraded" as const,
              staleReason: formatStaleReason(err),
            };
          }
          if (current && failureNow > current.staleUntilMs) {
            removeEntry(fullKey);
          }
          throw err;
        }
      })();

      inflight.set(fullKey, task);
      try {
        return (await task) as StaleGraceCacheResult<T>;
      } finally {
        if (inflight.get(fullKey) === task) {
          inflight.delete(fullKey);
        }
      }
    },

    stats() {
      return { entries: entries.size, bytes: totalBytes };
    },
  };
}
