export interface AviationAircraftRecord {
  readonly icao: string;
  readonly raw: Record<string, unknown>;
}

export interface AviationRaceOptions {
  readonly timeoutMs?: number;
  readonly trailStore?: Map<string, Record<string, unknown>[]>;
}

export interface AviationRaceResult {
  readonly aircraftCount: number;
  readonly trailMutationsPerAircraft: number;
  readonly winnerIndex: number;
  readonly abortedCount: number;
  readonly records: readonly AviationAircraftRecord[];
}

const DEFAULT_AVIATION_TIMEOUT_MS = 2000;
const AIRCRAFT_ID_KEYS = ["icao", "hex", "icao24"] as const;

function extractAircraftId(item: unknown): string | null {
  if (!item || typeof item !== "object" || Array.isArray(item)) {
    return null;
  }
  const rec = item as Record<string, unknown>;
  for (const key of AIRCRAFT_ID_KEYS) {
    const candidate = rec[key];
    if (typeof candidate === "string") {
      const normalized = candidate.trim().toLowerCase();
      if (normalized.length > 0 && normalized.length <= 32) {
        return normalized;
      }
    }
  }
  return null;
}

function parsePureAviationPayload(payload: unknown): AviationAircraftRecord[] {
  if (!Array.isArray(payload)) {
    throw new Error("Aviation upstream returned non-array payload");
  }
  const seen = new Set<string>();
  const valid: AviationAircraftRecord[] = [];
  for (const item of payload) {
    const id = extractAircraftId(item);
    if (!id) {
      throw new Error("Aviation upstream payload contains malformed aircraft entry");
    }
    if (!seen.has(id)) {
      seen.add(id);
      valid.push({ icao: id, raw: item as Record<string, unknown> });
    }
  }
  return valid;
}

/**
 * Races allow-listed ADS-B upstream fetchers with pure payload validation:
 * - Rejects non-array or malformed HTTP 200 JSON payloads so losers never win.
 * - Immediately aborts every losing AbortController the instant a valid winner resolves.
 * - Mutates the aircraft trailStore strictly once per unique aircraft from the winning payload only.
 * (REQ-PG-FEEDS-004, DEF-PG-10)
 */
export async function raceAviationUpstreams(
  fetchers: readonly ((signal: AbortSignal) => Promise<unknown>)[],
  options: AviationRaceOptions = {},
): Promise<AviationRaceResult> {
  if (fetchers.length === 0) {
    return { aircraftCount: 0, trailMutationsPerAircraft: 0, winnerIndex: -1, abortedCount: 0, records: [] };
  }

  const timeoutMs =
    Number.isFinite(options.timeoutMs) && (options.timeoutMs ?? 0) > 0
      ? Math.max(1, Math.min(DEFAULT_AVIATION_TIMEOUT_MS, Math.floor(options.timeoutMs!)))
      : DEFAULT_AVIATION_TIMEOUT_MS;
  const controllers = fetchers.map(() => new AbortController());
  const trailStore = options.trailStore ?? new Map<string, Record<string, unknown>[]>();

  let timedOut = false;

  const racePromises = fetchers.map((fetcher, idx) => {
    const controller = controllers[idx]!;
    return new Promise<{ readonly index: number; readonly records: AviationAircraftRecord[] }>((resolve, reject) => {
      const onAbort = () => reject(new Error(`Aviation upstream #${idx} aborted`));
      controller.signal.addEventListener("abort", onAbort, { once: true });

      Promise.resolve()
        .then(() => fetcher(controller.signal))
        .then((payload) => {
          if (controller.signal.aborted) {
            throw new Error(`Aviation upstream #${idx} aborted before validation`);
          }
          const records = parsePureAviationPayload(payload);
          controller.signal.removeEventListener("abort", onAbort);
          resolve({ index: idx, records });
        })
        .catch((err) => {
          controller.signal.removeEventListener("abort", onAbort);
          reject(err);
        });
    });
  });

  const timeoutHandle = setTimeout(() => {
    timedOut = true;
    for (const c of controllers) {
      if (!c.signal.aborted) {
        c.abort(new Error("Aviation upstream race timed out"));
      }
    }
  }, timeoutMs);

  try {
    const winner = await Promise.any(racePromises);
    let abortedCount = 0;
    for (let i = 0; i < controllers.length; i += 1) {
      if (i !== winner.index && !controllers[i]!.signal.aborted) {
        controllers[i]!.abort(new Error("Lost aviation upstream race"));
        abortedCount += 1;
      }
    }

    const mutationsPerAircraft = new Map<string, number>();
    for (const rec of winner.records) {
      const trail = trailStore.get(rec.icao) ?? [];
      trail.push(rec.raw);
      trailStore.set(rec.icao, trail);
      mutationsPerAircraft.set(rec.icao, (mutationsPerAircraft.get(rec.icao) ?? 0) + 1);
    }

    let maxMutations = 0;
    for (const count of mutationsPerAircraft.values()) {
      if (count > maxMutations) {
        maxMutations = count;
      }
    }

    return {
      aircraftCount: winner.records.length,
      trailMutationsPerAircraft: maxMutations,
      winnerIndex: winner.index,
      abortedCount,
      records: winner.records,
    };
  } catch (err) {
    for (const c of controllers) {
      if (!c.signal.aborted) {
        c.abort(new Error("All aviation upstreams failed"));
      }
    }
    if (timedOut) {
      throw new Error(`Aviation upstream race exceeded ${timeoutMs} ms budget`);
    }
    throw err;
  } finally {
    clearTimeout(timeoutHandle);
  }
}
