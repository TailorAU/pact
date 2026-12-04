import type { PublicTelemetryAdapter, TelemetryEnvelope, TelemetryMode } from "../../ports/telemetry-adapter.js";

const VALID_MODES = new Set<TelemetryMode>(["live", "degraded", "reference"]);
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]+/g;

function stripControls(text: string): string {
  return text.replace(CONTROL_CHARS_RE, " ").trim();
}

function sanitizeReason(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const cleaned = stripControls(raw);
  if (!cleaned) {
    return "upstream telemetry unavailable";
  }
  return cleaned.length > 256 ? cleaned.slice(0, 256) : cleaned;
}

function normalizeSource(source: unknown, fallback: string): string {
  const candidate = typeof source === "string" ? stripControls(source) : "";
  const chosen = candidate || stripControls(fallback) || "public-telemetry";
  return chosen.length > 128 ? chosen.slice(0, 128) : chosen;
}

function normalizeFetchedAt(fetchedAt: unknown): string {
  if (typeof fetchedAt === "string") {
    const parsedMs = Date.parse(fetchedAt);
    if (Number.isFinite(parsedMs)) {
      const dt = new Date(parsedMs);
      const year = dt.getUTCFullYear();
      if (year >= 0 && year <= 9999) {
        return dt.toISOString();
      }
    }
  }
  return new Date().toISOString();
}

function normalizeEnvelope<T>(
  raw: unknown,
  adapterId: string,
): TelemetryEnvelope<T> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const candidate = raw as Record<string, unknown>;
  const mode = candidate["mode"];
  if (typeof mode !== "string" || !VALID_MODES.has(mode as TelemetryMode)) {
    return null;
  }
  if (!Array.isArray(candidate["items"])) {
    return null;
  }

  const typedMode = mode as TelemetryMode;
  const source = normalizeSource(candidate["source"], adapterId);
  const fetchedAt = normalizeFetchedAt(candidate["fetchedAt"]);
  const cleanedReason =
    typeof candidate["staleReason"] === "string" ? stripControls(candidate["staleReason"]).slice(0, 256) : "";

  if (typedMode === "live") {
    return {
      mode: "live",
      source,
      fetchedAt,
      staleReason: null,
      items: candidate["items"] as readonly T[],
    };
  }
  if (typedMode === "degraded") {
    return {
      mode: "degraded",
      source,
      fetchedAt,
      staleReason: cleanedReason || "upstream telemetry degraded",
      items: candidate["items"] as readonly T[],
    };
  }
  return {
    mode: "reference",
    source,
    fetchedAt,
    staleReason: cleanedReason || null,
    items: candidate["items"] as readonly T[],
  };
}

/**
 * Invokes any PublicTelemetryAdapter behind a uniform contract honoring AbortSignal,
 * guaranteeing schema-conformant RFC 3339 live/degraded/reference envelopes and zero fabricated
 * live telemetry when an upstream source is unreachable, aborted, or invalid (REQ-PG-FEEDS-003).
 */
export async function invokeTelemetryAdapter<T, TQuery>(
  adapter: PublicTelemetryAdapter<T, TQuery>,
  query: TQuery,
  signal: AbortSignal,
): Promise<TelemetryEnvelope<T>> {
  const sourceId = normalizeSource(adapter.adapterId, "public-telemetry");
  const abortedEnvelope = (): TelemetryEnvelope<T> => ({
    mode: "reference",
    source: sourceId,
    fetchedAt: new Date().toISOString(),
    staleReason: "request aborted",
    items: [],
  });

  if (signal.aborted) {
    return abortedEnvelope();
  }

  let onAbort: (() => void) | null = null;
  const abortPromise = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(new Error("request aborted"));
    signal.addEventListener("abort", onAbort, { once: true });
  });
  abortPromise.catch(() => {});

  try {
    const fetchPromise = Promise.resolve().then(() => adapter.fetch(query, signal));
    const raw = await Promise.race([abortPromise, fetchPromise]);
    if (signal.aborted) {
      return abortedEnvelope();
    }
    const normalized = normalizeEnvelope<T>(raw, sourceId);
    if (normalized) {
      return normalized;
    }
    return {
      mode: "reference",
      source: sourceId,
      fetchedAt: new Date().toISOString(),
      staleReason: "invalid telemetry envelope from adapter",
      items: [],
    };
  } catch (err) {
    if (signal.aborted) {
      return abortedEnvelope();
    }
    return {
      mode: "reference",
      source: sourceId,
      fetchedAt: new Date().toISOString(),
      staleReason: sanitizeReason(err),
      items: [],
    };
  } finally {
    if (onAbort) {
      signal.removeEventListener("abort", onAbort);
    }
  }
}
