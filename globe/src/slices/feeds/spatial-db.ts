import type { TelemetryMode } from "../../ports/telemetry-adapter.js";

export const MAX_SPATIAL_QUERY_TIMEOUT_MS = 4500;

export interface SpatialTruthResult {
  readonly dbConnected: boolean;
  readonly mode: TelemetryMode;
  readonly matchedStation: string | null;
  readonly succeededCount: number;
}

export function resolveStationByPrefixFirst(
  stations: readonly string[],
  lookupPrefix: string,
): string | null {
  const needle = lookupPrefix.trim().toLowerCase();
  if (!needle) {
    return null;
  }

  let startsWithMatch: string | null = null;
  let substringMatch: string | null = null;

  for (const rawStation of stations) {
    if (typeof rawStation !== "string") {
      continue;
    }
    const candidate = rawStation.trim();
    if (!candidate) {
      continue;
    }
    const lower = candidate.toLowerCase();
    if (lower === needle) {
      return candidate;
    }
    if (startsWithMatch === null && lower.startsWith(needle)) {
      startsWithMatch = candidate;
    } else if (substringMatch === null && lower.includes(needle)) {
      substringMatch = candidate;
    }
  }

  return startsWithMatch ?? substringMatch;
}

function runWithTimeout<T>(fn: () => Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error(`Spatial query exceeded ${timeoutMs} ms timeout`));
      }
    }, timeoutMs);
    timer.unref?.();

    Promise.resolve()
      .then(() => fn())
      .then(
        (val) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve(val);
          }
        },
        (err) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            reject(err);
          }
        },
      );
  });
}

/**
 * Executes public spatial queries concurrently via Promise.allSettled with a strict
 * <= 4500 ms per-query timeout, resolves transit stations by startsWith before substring,
 * and reports dbConnected=false and mode=reference when zero queries succeed (REQ-PG-FEEDS-007).
 */
export async function queryPublicSpatialTruth(
  queries: readonly (() => Promise<unknown>)[],
  stations: readonly string[],
  lookupPrefix: string,
  perQueryTimeoutMs = MAX_SPATIAL_QUERY_TIMEOUT_MS,
): Promise<SpatialTruthResult> {
  const boundedTimeout =
    Number.isFinite(perQueryTimeoutMs) && perQueryTimeoutMs > 0
      ? Math.max(1, Math.min(MAX_SPATIAL_QUERY_TIMEOUT_MS, Math.floor(perQueryTimeoutMs)))
      : MAX_SPATIAL_QUERY_TIMEOUT_MS;

  const matchedStation = resolveStationByPrefixFirst(stations, lookupPrefix);
  if (queries.length === 0) {
    return {
      dbConnected: false,
      mode: "reference",
      matchedStation,
      succeededCount: 0,
    };
  }

  const settled = await Promise.allSettled(queries.map((q) => runWithTimeout(q, boundedTimeout)));
  const succeededCount = settled.filter((r) => r.status === "fulfilled").length;

  if (succeededCount === 0) {
    return {
      dbConnected: false,
      mode: "reference",
      matchedStation,
      succeededCount: 0,
    };
  }

  return {
    dbConnected: true,
    mode: succeededCount === queries.length ? "live" : "degraded",
    matchedStation,
    succeededCount,
  };
}
