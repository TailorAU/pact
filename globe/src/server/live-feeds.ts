import type { TelemetryEnvelope } from "../ports/telemetry-adapter.js";
import {
  collectMaritimeSocketWindow,
  createStaleGraceCache,
  decodeMaritimeFramesSynchronously,
  extractBoundedPkzipCsv,
  invokeTelemetryAdapter,
  MAX_SPATIAL_QUERY_TIMEOUT_MS,
  parseEnergyDispatchNer393,
  propagateOrbitTrack,
  quantizeSpatialCacheKey,
  queryPublicSpatialTruth,
  raceAviationUpstreams,
  readBoundedBytes,
  type MaritimeRawFrame,
  type MaritimeSocketLike,
} from "../slices/feeds/index.js";
import { validateExternalEntityUrl } from "../slices/security/index.js";
import type { GlobeTelemetryFeedName } from "./app.js";

export type FetchLike = (
  input: string,
  init?: { readonly signal?: AbortSignal; readonly headers?: Record<string, string> },
) => Promise<{
  readonly ok: boolean;
  readonly status: number;
  readonly body?: ReadableStream<Uint8Array> | null;
  arrayBuffer(): Promise<ArrayBuffer>;
  text(): Promise<string>;
}>;

export interface LiveTelemetryOptions {
  readonly fetchImpl?: FetchLike;
  readonly timeoutMs?: number;
  readonly now?: () => number;
  readonly maritimeFramesProvider?: (signal: AbortSignal) => Promise<readonly MaritimeRawFrame[]>;
  readonly maritimeSocketFactory?: () => MaritimeSocketLike;
  readonly spatialQueries?: readonly (() => Promise<readonly Record<string, unknown>[]>)[] ;
}

const DEFAULT_FETCH_TIMEOUT_MS = 8_000;
const AVIATION_RACE_TIMEOUT_MS = 2_000;
const MAX_JSON_STREAM_BYTES = 2 * 1024 * 1024;
const MAX_ZIP_STREAM_BYTES = 4 * 1024 * 1024;
const MAX_AIRCRAFT_ITEMS = 250;
const MAX_EARTH_EVENTS = 80;
const MAX_EONET_ITEMS = 40;
const MAX_USGS_ITEMS = 40;
const MAX_WEATHER_FRAMES = 16;
const MAX_SPATIAL_QUERY_LEN = 64;
const ORBIT_STEP_MINUTES = 3;
const DIST_BUCKETS_NM = [25, 50, 100, 150, 200, 250] as const;
const FLIGHT_CELL_STEP_DEG = 0.5;
const NEMWEB_DIR_URL = "https://nemweb.com.au/Reports/Current/DispatchIS_Reports/";
const EONET_OPEN_URL = "https://eonet.gsfc.nasa.gov/api/v3/events?status=open&limit=40";
const USGS_QUAKES_URL = "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_day.geojson";
const RAINVIEWER_MAPS_URL = "https://api.rainviewer.com/public/weather-maps.json";
// Real AEMO NEMWEB DispatchIS filenames carry 12-digit timestamps and 16-digit sequence numbers (allow 14..18).
const NEMWEB_ZIP_RE = /PUBLIC_DISPATCHIS_(\d{12})_(\d{14,18})\.zip/g;
const FLIGHT_ICAO_RE = /^[0-9a-f]{6}$/i;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]+/g;

// Sun-synchronous ground-track latitude envelope is 180 - inclination (e.g. 98.2 deg -> 81.8 deg max lat).
const CURATED_ORBITAL_SATELLITES = [
  { id: "norad-25544", name: "ISS (ZARYA)", noradId: 25544, inclinationDeg: 51.64, periodMinutes: 92.9, altKm: 420, phaseOffsetSteps: 0 },
  { id: "norad-49260", name: "LANDSAT 9", noradId: 49260, inclinationDeg: 81.8, periodMinutes: 98.9, altKm: 705, phaseOffsetSteps: 6 },
  { id: "norad-40697", name: "SENTINEL-2A", noradId: 40697, inclinationDeg: 81.4, periodMinutes: 100.6, altKm: 786, phaseOffsetSteps: 14 },
  { id: "norad-43013", name: "NOAA-20", noradId: 43013, inclinationDeg: 81.3, periodMinutes: 101.4, altKm: 824, phaseOffsetSteps: 21 },
] as const;

const CURATED_SPATIAL_STATIONS = [
  { id: "AU-NEM-NSW1", name: "Sydney Regional Reference Node (NSW1)", kind: "energy-node", jurisdiction: "AU-NSW", lat: -33.8688, lon: 151.2093 },
  { id: "AU-NEM-QLD1", name: "Brisbane Regional Reference Node (QLD1)", kind: "energy-node", jurisdiction: "AU-QLD", lat: -27.4698, lon: 153.0251 },
  { id: "AU-NEM-VIC1", name: "Melbourne Regional Reference Node (VIC1)", kind: "energy-node", jurisdiction: "AU-VIC", lat: -37.8136, lon: 144.9631 },
  { id: "AU-NEM-SA1", name: "Adelaide Regional Reference Node (SA1)", kind: "energy-node", jurisdiction: "AU-SA", lat: -34.9285, lon: 138.6007 },
  { id: "AU-NEM-TAS1", name: "Hobart Regional Reference Node (TAS1)", kind: "energy-node", jurisdiction: "AU-TAS", lat: -42.8821, lon: 147.3272 },
  { id: "AU-CBR-PARL", name: "Canberra Commonwealth Authority Reference", kind: "authority-hq", jurisdiction: "AU", lat: -35.3082, lon: 149.1244 },
  { id: "INTL-BIPM-SEVRES", name: "BIPM Sevres Metrology Headquarters", kind: "authority-hq", jurisdiction: "INTL", lat: 48.8294, lon: 2.2206 },
  { id: "INTL-ISO-GENEVA", name: "ISO/IEC Geneva Standards Headquarters", kind: "authority-hq", jurisdiction: "INTL", lat: 46.2044, lon: 6.1432 },
  { id: "INTL-ICAO-MONTREAL", name: "ICAO Montreal Civil Aviation Headquarters", kind: "authority-hq", jurisdiction: "INTL", lat: 45.5008, lon: -73.5639 },
  { id: "INTL-IMO-LONDON", name: "IMO London Maritime Headquarters", kind: "authority-hq", jurisdiction: "INTL", lat: 51.4937, lon: -0.1217 },
] as const;

const CURATED_INFRA_REFERENCE = [
  { id: "INFRA-AU-SYD-LANDING", name: "Sydney Trans-Pacific Submarine Cable Reference", kind: "submarine-cable", jurisdiction: "AU-NSW", lat: -33.8915, lon: 151.2767 },
  { id: "INFRA-AU-PER-LANDING", name: "Perth Indian Ocean Submarine Cable Reference", kind: "submarine-cable", jurisdiction: "AU-WA", lat: -31.9505, lon: 115.8605 },
  { id: "INFRA-AU-NEM-MURRAYLINK", name: "Victoria-South Australia HVDC Interconnector (V-S-MNSP1)", kind: "grid-interconnector", jurisdiction: "AU", lat: -34.262, lon: 141.615 },
  { id: "INFRA-AU-NEM-BASSLINK", name: "Victoria-Tasmania HVDC Interconnector Reference", kind: "grid-interconnector", jurisdiction: "AU", lat: -39.85, lon: 146.75 },
  { id: "INFRA-INTL-SGP-HUB", name: "Singapore Strait Maritime & Fiber Reference Hub", kind: "submarine-cable", jurisdiction: "SG", lat: 1.2644, lon: 103.822 },
  { id: "INFRA-INTL-TYO-HUB", name: "Tokyo Trans-Pacific Fiber Landing Reference", kind: "submarine-cable", jurisdiction: "JP", lat: 35.6162, lon: 139.7755 },
] as const;

function defaultFetch(): FetchLike {
  return (input, init) =>
    fetch(input, {
      ...(init?.signal ? { signal: init.signal } : {}),
      ...(init?.headers ? { headers: init.headers } : {}),
      redirect: "error",
    });
}

function safeIsoOrNull(ms: number): string | null {
  if (!Number.isFinite(ms)) {
    return null;
  }
  const dt = new Date(ms);
  if (!Number.isFinite(dt.getTime())) {
    return null;
  }
  const year = dt.getUTCFullYear();
  if (year < 0 || year > 9999) {
    return null;
  }
  return dt.toISOString();
}

function safeIsoTimestamp(ms: number): string {
  return safeIsoOrNull(ms) ?? new Date().toISOString();
}

function normalizeZero(n: number): number {
  return Object.is(n, -0) ? 0 : n;
}

function quantizeCoord(value: number, step: number, min: number, max: number): number {
  const clamped = Math.max(min, Math.min(max, value));
  const rounded = Math.round(clamped / step) * step;
  return normalizeZero(Math.max(min, Math.min(max, rounded)));
}

function quantizeDistBucket(rawDist: number): number {
  for (const bucket of DIST_BUCKETS_NM) {
    if (rawDist <= bucket) {
      return bucket;
    }
  }
  return DIST_BUCKETS_NM[DIST_BUCKETS_NM.length - 1]!;
}

/**
 * Selects the newest AEMO DispatchIS ZIP filename chronologically by 12-digit timestamp,
 * breaking ties numerically by BigInt sequence ID so variable sequence widths sort accurately.
 */
export function selectLatestNemwebDispatchZip(listingHtml: string): string | null {
  let bestFilename: string | null = null;
  let bestTs = "";
  let bestSeq = -1n;

  for (const match of listingHtml.matchAll(NEMWEB_ZIP_RE)) {
    const filename = match[0];
    const ts = match[1];
    const seqStr = match[2];
    if (!filename || !ts || !seqStr) {
      continue;
    }
    const seq = BigInt(seqStr);
    if (bestFilename === null || ts > bestTs || (ts === bestTs && seq > bestSeq)) {
      bestFilename = filename;
      bestTs = ts;
      bestSeq = seq;
    }
  }
  return bestFilename;
}

async function fetchBoundedBuffer(
  fetchImpl: FetchLike,
  url: string,
  maxBytes: number,
  timeoutMs: number,
  parentSignal: AbortSignal,
): Promise<Uint8Array> {
  if (parentSignal.aborted) {
    throw new Error("Upstream fetch aborted before start");
  }
  const controller = new AbortController();
  const onParentAbort = () => controller.abort(parentSignal.reason ?? new Error("parent aborted"));
  parentSignal.addEventListener("abort", onParentAbort, { once: true });

  const boundedTimeoutMs = Math.max(1, Math.floor(timeoutMs));
  const timer = setTimeout(() => {
    controller.abort(new Error(`Upstream timeout after ${boundedTimeoutMs} ms`));
  }, boundedTimeoutMs);

  try {
    const res = await fetchImpl(url, {
      signal: controller.signal,
      headers: { Accept: "application/json, application/zip, text/html;q=0.5" },
    });
    if (!res.ok) {
      await res.body?.cancel?.().catch(() => {});
      throw new Error(`HTTP ${res.status}`);
    }
    if (res.body && typeof res.body.getReader === "function") {
      const reader = res.body.getReader();
      let cancelled = false;
      const cancelReader = (): void => {
        if (!cancelled) {
          cancelled = true;
          void reader.cancel(controller.signal.reason).catch(() => {});
        }
      };
      if (controller.signal.aborted) {
        cancelReader();
        try {
          reader.releaseLock();
        } catch {
          // Lock already released.
        }
        throw new Error("Bounded stream read aborted before start");
      }
      controller.signal.addEventListener("abort", cancelReader, { once: true });
      try {
        async function* bodyChunks(): AsyncGenerator<Uint8Array> {
          while (true) {
            const next = await reader.read();
            if (next.done) {
              break;
            }
            if (next.value) {
              yield next.value;
            }
          }
        }
        return await readBoundedBytes(bodyChunks(), { maxBytes, signal: controller.signal });
      } finally {
        controller.signal.removeEventListener("abort", cancelReader);
        cancelReader();
        try {
          reader.releaseLock();
        } catch {
          // Lock already released.
        }
      }
    }

    let onAbortFallback: (() => void) | null = null;
    const abortFallback = new Promise<never>((_resolve, reject) => {
      if (controller.signal.aborted) {
        reject(new Error("Bounded arrayBuffer read aborted"));
        return;
      }
      onAbortFallback = () => reject(new Error("Bounded arrayBuffer read aborted"));
      controller.signal.addEventListener("abort", onAbortFallback, { once: true });
    });
    abortFallback.catch(() => {});
    try {
      const ab = await Promise.race([res.arrayBuffer(), abortFallback]);
      const buf = new Uint8Array(ab);
      if (buf.byteLength > maxBytes) {
        throw new Error(`Stream exceeded maxBytes limit (${maxBytes})`);
      }
      return buf;
    } finally {
      if (onAbortFallback) {
        controller.signal.removeEventListener("abort", onAbortFallback);
      }
    }
  } finally {
    clearTimeout(timer);
    parentSignal.removeEventListener("abort", onParentAbort);
  }
}

function parseBoundedNumberParam(
  raw: string | null,
  fallback: number,
  min: number,
  max: number,
): number {
  if (raw === null || raw.trim() === "") {
    return fallback;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, parsed));
}

function normalizeAircraftRecords(payload: unknown): readonly Record<string, unknown>[] {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("ADS-B payload is not an object");
  }
  const recObj = payload as Record<string, unknown>;
  const ac = Array.isArray(recObj["ac"]) ? recObj["ac"] : Array.isArray(recObj["aircraft"]) ? recObj["aircraft"] : null;
  if (!Array.isArray(ac)) {
    throw new Error("ADS-B payload missing aircraft array");
  }
  const seen = new Set<string>();
  const out: Record<string, unknown>[] = [];
  for (const item of ac) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      continue;
    }
    const rec = item as Record<string, unknown>;
    const rawHex = typeof rec["hex"] === "string" ? rec["hex"].trim().toLowerCase() : "";
    const lat = typeof rec["lat"] === "number" ? rec["lat"] : Number.NaN;
    const lon = typeof rec["lon"] === "number" ? rec["lon"] : Number.NaN;
    if (!FLIGHT_ICAO_RE.test(rawHex) || !Number.isFinite(lat) || !Number.isFinite(lon)) {
      continue;
    }
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180 || seen.has(rawHex)) {
      continue;
    }
    seen.add(rawHex);
    const trimmedCallsign = typeof rec["flight"] === "string" ? rec["flight"].trim().slice(0, 16) : "";
    const callsign = trimmedCallsign.length > 0 ? trimmedCallsign : null;
    const altFt =
      typeof rec["alt_baro"] === "number" && Number.isFinite(rec["alt_baro"])
        ? Math.round(rec["alt_baro"])
        : null;
    const gsKt =
      typeof rec["gs"] === "number" && Number.isFinite(rec["gs"])
        ? Number(rec["gs"].toFixed(1))
        : null;
    const trackDeg =
      typeof rec["track"] === "number" && Number.isFinite(rec["track"])
        ? Number(rec["track"].toFixed(1))
        : null;
    out.push({
      icao: rawHex,
      callsign,
      lat: Number(lat.toFixed(5)),
      lon: Number(lon.toFixed(5)),
      altFt,
      gsKt,
      trackDeg,
    });
    if (out.length >= MAX_AIRCRAFT_ITEMS) {
      break;
    }
  }
  return out;
}

function extractEonetLatLon(coords: unknown): { readonly lat: number; readonly lon: number } | null {
  if (!Array.isArray(coords) || coords.length === 0) {
    return null;
  }
  // Point: [lon, lat]
  if (typeof coords[0] === "number" && typeof coords[1] === "number") {
    const lon = coords[0];
    const lat = coords[1];
    if (Number.isFinite(lat) && Number.isFinite(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) {
      return { lat, lon };
    }
    return null;
  }
  // Polygon: [[[lon, lat], ...]] -> outer ring centroid
  if (Array.isArray(coords[0]) && Array.isArray(coords[0][0])) {
    const ring = coords[0] as unknown[];
    let sumLat = 0;
    let sumLon = 0;
    let count = 0;
    for (const pt of ring) {
      if (Array.isArray(pt) && typeof pt[0] === "number" && typeof pt[1] === "number") {
        const lon = pt[0];
        const lat = pt[1];
        if (Number.isFinite(lat) && Number.isFinite(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) {
          sumLat += lat;
          sumLon += lon;
          count += 1;
        }
      }
    }
    if (count > 0) {
      return { lat: sumLat / count, lon: sumLon / count };
    }
  }
  return null;
}

function parseEonetEvents(payload: unknown): Record<string, unknown>[] {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return [];
  }
  const events = (payload as Record<string, unknown>)["events"];
  if (!Array.isArray(events)) {
    return [];
  }
  const out: Record<string, unknown>[] = [];
  for (const ev of events) {
    if (!ev || typeof ev !== "object" || Array.isArray(ev)) {
      continue;
    }
    const rec = ev as Record<string, unknown>;
    const id = typeof rec["id"] === "string" ? rec["id"].trim().slice(0, 64) : "";
    const title = typeof rec["title"] === "string" ? rec["title"].replace(CONTROL_CHARS_RE, " ").trim().slice(0, 180) : "";
    const geometry = Array.isArray(rec["geometry"]) ? rec["geometry"] : [];
    const rawLatest = geometry.length > 0 ? geometry[geometry.length - 1] : null;
    if (!id || !title || !rawLatest || typeof rawLatest !== "object" || Array.isArray(rawLatest)) {
      continue;
    }
    const latest = rawLatest as Record<string, unknown>;
    const point = extractEonetLatLon(latest["coordinates"]);
    if (!point) {
      continue;
    }
    const categories = Array.isArray(rec["categories"]) ? rec["categories"] : [];
    const rawCat =
      categories[0] && typeof categories[0] === "object"
        ? (categories[0] as Record<string, unknown>)["title"]
        : null;
    const trimmedCat = typeof rawCat === "string" ? rawCat.replace(CONTROL_CHARS_RE, " ").trim().slice(0, 64) : "";
    const sources = Array.isArray(rec["sources"]) ? rec["sources"] : [];
    const rawSourceUrl =
      sources[0] && typeof sources[0] === "object"
        ? (sources[0] as Record<string, unknown>)["url"]
        : null;
    const sourceUrl = typeof rawSourceUrl === "string" && validateExternalEntityUrl(rawSourceUrl) ? rawSourceUrl : null;
    const rawDate = typeof latest["date"] === "string" ? latest["date"].replace(CONTROL_CHARS_RE, "").trim() : "";
    const parsedDateMs = rawDate.length > 0 && rawDate.length <= 64 ? Date.parse(rawDate) : Number.NaN;
    const timestamp = safeIsoOrNull(parsedDateMs);

    out.push({
      id: `eonet:${id}`,
      title,
      category: trimmedCat.length > 0 ? trimmedCat : "Natural Event",
      lat: Number(point.lat.toFixed(4)),
      lon: Number(point.lon.toFixed(4)),
      magnitude: null,
      timestamp,
      sourceUrl,
    });
    if (out.length >= MAX_EONET_ITEMS) {
      break;
    }
  }
  return out;
}

function parseUsgsQuakes(payload: unknown): Record<string, unknown>[] {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return [];
  }
  const features = (payload as Record<string, unknown>)["features"];
  if (!Array.isArray(features)) {
    return [];
  }
  const out: Record<string, unknown>[] = [];
  for (const feat of features) {
    if (!feat || typeof feat !== "object" || Array.isArray(feat)) {
      continue;
    }
    const rec = feat as Record<string, unknown>;
    const rawProps = rec["properties"];
    const rawGeom = rec["geometry"];
    if (
      !rawProps ||
      typeof rawProps !== "object" ||
      Array.isArray(rawProps) ||
      !rawGeom ||
      typeof rawGeom !== "object" ||
      Array.isArray(rawGeom)
    ) {
      continue;
    }
    const props = rawProps as Record<string, unknown>;
    const geom = rawGeom as Record<string, unknown>;
    const coords = Array.isArray(geom["coordinates"]) ? geom["coordinates"] : null;
    const lon = coords && typeof coords[0] === "number" ? coords[0] : Number.NaN;
    const lat = coords && typeof coords[1] === "number" ? coords[1] : Number.NaN;
    const id = typeof rec["id"] === "string" ? rec["id"].trim().slice(0, 64) : "";
    const title = typeof props["title"] === "string" ? props["title"].replace(CONTROL_CHARS_RE, " ").trim().slice(0, 180) : "";
    if (!id || !title || !Number.isFinite(lat) || !Number.isFinite(lon)) {
      continue;
    }
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) {
      continue;
    }
    const mag = typeof props["mag"] === "number" && Number.isFinite(props["mag"]) ? Number(props["mag"].toFixed(1)) : null;
    const timeMs = typeof props["time"] === "number" ? props["time"] : Number.NaN;
    const rawUrl = typeof props["url"] === "string" ? props["url"] : null;
    const sourceUrl = rawUrl && validateExternalEntityUrl(rawUrl) ? rawUrl : null;
    out.push({
      id: `usgs:${id}`,
      title,
      category: "Earthquake",
      lat: Number(lat.toFixed(4)),
      lon: Number(lon.toFixed(4)),
      magnitude: mag,
      timestamp: safeIsoOrNull(timeMs),
      sourceUrl,
    });
    if (out.length >= MAX_USGS_ITEMS) {
      break;
    }
  }
  return out;
}

function parseRainViewerFrames(payload: unknown): Record<string, unknown>[] {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Weather radar payload is not an object");
  }
  const root = payload as Record<string, unknown>;
  const host = typeof root["host"] === "string" && validateExternalEntityUrl(root["host"]) ? root["host"] : null;
  const radar = root["radar"];
  if (!host || !radar || typeof radar !== "object" || Array.isArray(radar)) {
    throw new Error("Weather radar payload missing host or radar frames");
  }
  const radarObj = radar as Record<string, unknown>;
  const past = Array.isArray(radarObj["past"]) ? radarObj["past"] : [];
  const nowcast = Array.isArray(radarObj["nowcast"]) ? radarObj["nowcast"] : [];
  const combined = [
    ...past.map((frame) => ({ kind: "observed", frame })),
    ...nowcast.map((frame) => ({ kind: "nowcast", frame })),
  ];
  const out: Record<string, unknown>[] = [];
  for (const entry of combined) {
    if (!entry.frame || typeof entry.frame !== "object" || Array.isArray(entry.frame)) {
      continue;
    }
    const rec = entry.frame as Record<string, unknown>;
    const tsSec = typeof rec["time"] === "number" && Number.isFinite(rec["time"]) ? rec["time"] : Number.NaN;
    const tilePath = typeof rec["path"] === "string" ? rec["path"].trim() : "";
    if (!Number.isFinite(tsSec) || !tilePath.startsWith("/")) {
      continue;
    }
    const timestamp = safeIsoOrNull(tsSec * 1000);
    if (!timestamp) {
      continue;
    }
    out.push({
      id: `rainviewer:${entry.kind}:${Math.floor(tsSec)}`,
      kind: entry.kind,
      timestamp,
      tilePath: tilePath.slice(0, 128),
      host,
    });
    if (out.length >= MAX_WEATHER_FRAMES) {
      break;
    }
  }
  return out;
}

/**
 * Builds bounded, stale-grace-cached live public telemetry route handlers for /api/globe/*
 * reusing Stage 5 feeds slice adapters, PKZIP/stream guards, NER Clause 3.9.3 parser, and orbit guards.
 * Shared single-flight cache loaders use detached timeout-bounded AbortControllers so individual
 * client disconnects unblock immediately without aborting other clients' shared cache refresh.
 */
export function createLiveTelemetryHandlers(
  options: LiveTelemetryOptions = {},
): Record<GlobeTelemetryFeedName, (url: URL, signal?: AbortSignal) => Promise<TelemetryEnvelope<unknown>>> {
  const fetchImpl = options.fetchImpl ?? defaultFetch();
  const timeoutMs =
    typeof options.timeoutMs === "number" && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? Math.max(1, Math.min(15_000, Math.floor(options.timeoutMs)))
      : DEFAULT_FETCH_TIMEOUT_MS;
  const aviationTimeoutMs = Math.min(timeoutMs, AVIATION_RACE_TIMEOUT_MS);
  const rawNow = options.now ?? (() => Date.now());
  const safeNowMs = (): number => {
    const value = rawNow();
    return Number.isFinite(value) ? value : Date.now();
  };

  const flightsCache = createStaleGraceCache(
    { namespace: "flights", maxEntries: 24, maxBytes: 2 * 1024 * 1024, ttlMs: 15_000, staleGraceMs: 180_000 },
    safeNowMs,
  );
  const energyCache = createStaleGraceCache(
    { namespace: "energy", maxEntries: 4, maxBytes: 1 * 1024 * 1024, ttlMs: 60_000, staleGraceMs: 600_000 },
    safeNowMs,
  );
  const earthCache = createStaleGraceCache(
    { namespace: "earth-events", maxEntries: 4, maxBytes: 2 * 1024 * 1024, ttlMs: 120_000, staleGraceMs: 900_000 },
    safeNowMs,
  );
  const weatherCache = createStaleGraceCache(
    { namespace: "weather", maxEntries: 4, maxBytes: 512 * 1024, ttlMs: 120_000, staleGraceMs: 900_000 },
    safeNowMs,
  );

  return {
    flights: async (url, reqSignal) => {
      const rawLat = parseBoundedNumberParam(url.searchParams.get("lat"), -27.5, -90, 90);
      const rawLon = parseBoundedNumberParam(url.searchParams.get("lon"), 153.0, -180, 180);
      const rawDist = parseBoundedNumberParam(url.searchParams.get("dist"), 250, 10, 250);
      const distBucket = quantizeDistBucket(rawDist);
      const cellLat = quantizeCoord(rawLat, FLIGHT_CELL_STEP_DEG, -90, 90);
      const cellLon = quantizeCoord(rawLon, FLIGHT_CELL_STEP_DEG, -180, 180);
      const cacheKey = `${quantizeSpatialCacheKey("flights", cellLat, cellLon, FLIGHT_CELL_STEP_DEG)}:${distBucket}`;
      const qLat = cellLat.toFixed(2);
      const qLon = cellLon.toFixed(2);

      const endpoints = [
        { name: "adsb.lol", url: `https://api.adsb.lol/v2/point/${qLat}/${qLon}/${distBucket}` },
        { name: "adsb.fi", url: `https://opendata.adsb.fi/api/v3/lat/${qLat}/lon/${qLon}/dist/${distBucket}` },
      ] as const;

      const fallbackController = new AbortController();
      const effectiveSignal = reqSignal ?? fallbackController.signal;
      return invokeTelemetryAdapter(
        {
          adapterId: "pact-globe:flights",
          fetch: async () => {
            const cached = await flightsCache.getOrLoad(cacheKey, async () => {
              // Detached per-miss race enforces <= 2,000 ms miss SLA (REQ-PG-FEEDS-004, PGB-002).
              const raceResult = await raceAviationUpstreams(
                endpoints.map(
                  (ep) => async (signal: AbortSignal) => {
                    const bytes = await fetchBoundedBuffer(
                      fetchImpl,
                      ep.url,
                      MAX_JSON_STREAM_BYTES,
                      aviationTimeoutMs,
                      signal,
                    );
                    const parsed = JSON.parse(Buffer.from(bytes).toString("utf8")) as unknown;
                    return normalizeAircraftRecords(parsed);
                  },
                ),
                { timeoutMs: aviationTimeoutMs },
              );
              const winnerEp = endpoints[raceResult.winnerIndex] ?? endpoints[0];
              return {
                source: winnerEp.name,
                items: raceResult.records.map((r) => r.raw),
                fetchedAtMs: safeNowMs(),
              };
            });

            return {
              mode: cached.mode,
              source: cached.value.source,
              fetchedAt: safeIsoTimestamp(cached.value.fetchedAtMs),
              staleReason: cached.mode === "degraded" ? (cached.staleReason ?? "stale_cache") : null,
              items: cached.value.items,
            };
          },
        },
        {},
        effectiveSignal,
      );
    },

    energy: async (_url, reqSignal) => {
      const fallbackController = new AbortController();
      const effectiveSignal = reqSignal ?? fallbackController.signal;
      return invokeTelemetryAdapter(
        {
          adapterId: "pact-globe:energy",
          fetch: async () => {
            const cached = await energyCache.getOrLoad("nem-latest", async () => {
              // Shared wall-clock budget across both sequential AEMO NEMWEB requests; detached from per-client disconnect.
              const sharedController = new AbortController();
              const deadlineMs = safeNowMs() + timeoutMs;
              const listingBytes = await fetchBoundedBuffer(
                fetchImpl,
                NEMWEB_DIR_URL,
                MAX_JSON_STREAM_BYTES,
                timeoutMs,
                sharedController.signal,
              );
              const listingHtml = Buffer.from(listingBytes).toString("utf8");
              const latestFilename = selectLatestNemwebDispatchZip(listingHtml);
              if (!latestFilename) {
                throw new Error("No DispatchIS ZIP found in AEMO NEMWEB listing");
              }
              const remainingMs = deadlineMs - safeNowMs();
              if (remainingMs <= 0) {
                throw new Error(`AEMO NEMWEB timeout budget exhausted (${timeoutMs} ms)`);
              }
              const zipUrl = `${NEMWEB_DIR_URL}${latestFilename}`;
              const zipBytes = await fetchBoundedBuffer(
                fetchImpl,
                zipUrl,
                MAX_ZIP_STREAM_BYTES,
                remainingMs,
                sharedController.signal,
              );
              const csvText = extractBoundedPkzipCsv(zipBytes, {
                maxOutputBytes: MAX_ZIP_STREAM_BYTES,
                allowedSuffix: ".csv",
              });
              const dispatch = parseEnergyDispatchNer393(csvText);
              if (dispatch.regions.length === 0) {
                throw new Error("Empty DispatchIS region table");
              }
              return {
                filename: latestFilename,
                regions: dispatch.regions,
                interconnectors: dispatch.interconnectors,
                fetchedAtMs: safeNowMs(),
              };
            });

            return {
              mode: cached.mode,
              source: "aemo-nemweb-ner393",
              fetchedAt: safeIsoTimestamp(cached.value.fetchedAtMs),
              staleReason: cached.mode === "degraded" ? (cached.staleReason ?? "stale_cache") : null,
              items: [
                ...cached.value.regions.map((r) => ({ kind: "region", ...r })),
                ...cached.value.interconnectors.map((ic) => ({ kind: "interconnector", ...ic })),
              ],
            };
          },
        },
        {},
        effectiveSignal,
      );
    },

    "earth-events": async (_url, reqSignal) => {
      const fallbackController = new AbortController();
      const effectiveSignal = reqSignal ?? fallbackController.signal;
      return invokeTelemetryAdapter(
        {
          adapterId: "pact-globe:earth-events",
          fetch: async () => {
            const cached = await earthCache.getOrLoad("global-open", async () => {
              const sharedController = new AbortController();
              const [eonetRes, usgsRes] = await Promise.allSettled([
                fetchBoundedBuffer(fetchImpl, EONET_OPEN_URL, MAX_JSON_STREAM_BYTES, timeoutMs, sharedController.signal).then(
                  (b) => parseEonetEvents(JSON.parse(Buffer.from(b).toString("utf8"))),
                ),
                fetchBoundedBuffer(fetchImpl, USGS_QUAKES_URL, MAX_JSON_STREAM_BYTES, timeoutMs, sharedController.signal).then(
                  (b) => parseUsgsQuakes(JSON.parse(Buffer.from(b).toString("utf8"))),
                ),
              ]);
              const eonetOk = eonetRes.status === "fulfilled";
              const usgsOk = usgsRes.status === "fulfilled";
              if (!eonetOk && !usgsOk) {
                throw new Error("NASA EONET and USGS feeds both unreachable");
              }
              const eonetItems = eonetOk ? eonetRes.value : [];
              const usgsItems = usgsOk ? usgsRes.value : [];
              let partialStaleReason: string | null = null;
              let source = "nasa-eonet-usgs";
              if (!eonetOk) {
                partialStaleReason = "nasa_eonet_unavailable";
                source = "usgs-earthquakes";
              } else if (!usgsOk) {
                partialStaleReason = "usgs_earthquakes_unavailable";
                source = "nasa-eonet";
              }
              return {
                source,
                partialStaleReason,
                items: [...usgsItems, ...eonetItems].slice(0, MAX_EARTH_EVENTS),
                fetchedAtMs: safeNowMs(),
              };
            });

            const isDegraded = cached.mode === "degraded" || cached.value.partialStaleReason !== null;
            const staleReason =
              cached.mode === "degraded"
                ? (cached.staleReason ?? cached.value.partialStaleReason ?? "stale_cache")
                : cached.value.partialStaleReason;
            return {
              mode: isDegraded ? "degraded" : "live",
              source: cached.value.source,
              fetchedAt: safeIsoTimestamp(cached.value.fetchedAtMs),
              staleReason,
              items: cached.value.items,
            };
          },
        },
        {},
        effectiveSignal,
      );
    },

    satellites: async () => {
      const nowMs = safeNowMs();
      const stepIndexBase = Math.floor(nowMs / (ORBIT_STEP_MINUTES * 60_000));
      const items = CURATED_ORBITAL_SATELLITES.map((sat) => {
        const track = propagateOrbitTrack(ORBIT_STEP_MINUTES, sat.periodMinutes, sat.inclinationDeg);
        const len = track.length;
        const idx = len > 0 ? (((stepIndexBase + sat.phaseOffsetSteps) % len) + len) % len : 0;
        const pos = track[idx] ?? { lat: 0, lon: 0 };
        return {
          id: sat.id,
          name: sat.name,
          noradId: sat.noradId,
          lat: pos.lat,
          lon: pos.lon,
          altKm: sat.altKm,
          track,
        };
      });
      return {
        mode: "reference",
        source: "pact-globe-orbital-reference",
        fetchedAt: safeIsoTimestamp(nowMs),
        staleReason: null,
        items,
      };
    },

    maritime: async (_url, reqSignal) => {
      const nowMs = safeNowMs();
      const fallbackController = new AbortController();
      const effectiveSignal = reqSignal ?? fallbackController.signal;
      if (options.maritimeSocketFactory) {
        const socketFactory = options.maritimeSocketFactory;
        return invokeTelemetryAdapter(
          {
            adapterId: "pact-globe:maritime",
            fetch: async () => {
              const decoded = await collectMaritimeSocketWindow(socketFactory());
              if (decoded.serverError !== null) {
                return {
                  mode: "degraded",
                  source: "ais-stream",
                  fetchedAt: safeIsoTimestamp(safeNowMs()),
                  staleReason: decoded.serverError,
                  items: decoded.vessels,
                };
              }
              return {
                mode: decoded.vessels.length > 0 ? "live" : "reference",
                source: decoded.vessels.length > 0 ? "ais-stream" : "pact-globe-reference:maritime",
                fetchedAt: safeIsoTimestamp(safeNowMs()),
                staleReason: null,
                items: decoded.vessels,
              };
            },
          },
          {},
          effectiveSignal,
        );
      }
      if (options.maritimeFramesProvider) {
        const provider = options.maritimeFramesProvider;
        return invokeTelemetryAdapter(
          {
            adapterId: "pact-globe:maritime",
            fetch: async (_params, signal) => {
              const rawFrames = await provider(signal);
              const decoded = decodeMaritimeFramesSynchronously(rawFrames);
              if (decoded.serverError !== null) {
                return {
                  mode: "degraded",
                  source: "ais-stream",
                  fetchedAt: safeIsoTimestamp(safeNowMs()),
                  staleReason: decoded.serverError,
                  items: decoded.vessels,
                };
              }
              return {
                mode: decoded.vessels.length > 0 ? "live" : "reference",
                source: decoded.vessels.length > 0 ? "ais-stream" : "pact-globe-reference:maritime",
                fetchedAt: safeIsoTimestamp(safeNowMs()),
                staleReason: null,
                items: decoded.vessels,
              };
            },
          },
          {},
          effectiveSignal,
        );
      }
      const emptyDecoded = decodeMaritimeFramesSynchronously([]);
      return {
        mode: "reference",
        source: "pact-globe-reference:maritime",
        fetchedAt: safeIsoTimestamp(nowMs),
        staleReason: emptyDecoded.serverError,
        items: emptyDecoded.vessels,
      };
    },

    spatial: async (url) => {
      const nowMs = safeNowMs();
      const q = (url.searchParams.get("q") ?? "").trim().slice(0, MAX_SPATIAL_QUERY_LEN);
      const stationIds = CURATED_SPATIAL_STATIONS.map((s) => s.id);
      const liveRows: Record<string, unknown>[] = [];
      const spatialQueries = (options.spatialQueries ?? []).map((queryFn) => async () => {
        const rows = await queryFn();
        if (Array.isArray(rows)) {
          liveRows.push(...rows);
        }
        return rows;
      });
      const truth = await queryPublicSpatialTruth(
        spatialQueries,
        stationIds,
        q,
        Math.min(timeoutMs, MAX_SPATIAL_QUERY_TIMEOUT_MS),
      );
      if (truth.dbConnected) {
        return {
          mode: truth.mode,
          source: "pact-globe-spatial-db",
          fetchedAt: safeIsoTimestamp(nowMs),
          staleReason: truth.mode === "degraded" ? "partial_spatial_query_failure" : null,
          items: liveRows,
        };
      }
      if (!q) {
        return {
          mode: "reference",
          source: "pact-globe-spatial-reference",
          fetchedAt: safeIsoTimestamp(nowMs),
          staleReason: null,
          items: CURATED_SPATIAL_STATIONS,
        };
      }
      const items = truth.matchedStation
        ? CURATED_SPATIAL_STATIONS.filter((s) => s.id === truth.matchedStation)
        : CURATED_SPATIAL_STATIONS.filter((s) => s.name.toLowerCase().includes(q.toLowerCase()));
      return {
        mode: "reference",
        source: "pact-globe-spatial-reference",
        fetchedAt: safeIsoTimestamp(nowMs),
        staleReason: null,
        items,
      };
    },

    weather: async (_url, reqSignal) => {
      const fallbackController = new AbortController();
      const effectiveSignal = reqSignal ?? fallbackController.signal;
      return invokeTelemetryAdapter(
        {
          adapterId: "pact-globe:weather",
          fetch: async () => {
            const cached = await weatherCache.getOrLoad("rainviewer-global", async () => {
              const sharedController = new AbortController();
              const bytes = await fetchBoundedBuffer(
                fetchImpl,
                RAINVIEWER_MAPS_URL,
                MAX_JSON_STREAM_BYTES,
                timeoutMs,
                sharedController.signal,
              );
              const parsed = JSON.parse(Buffer.from(bytes).toString("utf8")) as unknown;
              const items = parseRainViewerFrames(parsed);
              return { items, fetchedAtMs: safeNowMs() };
            });
            return {
              mode: cached.mode,
              source: "rainviewer-public-radar",
              fetchedAt: safeIsoTimestamp(cached.value.fetchedAtMs),
              staleReason: cached.mode === "degraded" ? (cached.staleReason ?? "stale_cache") : null,
              items: cached.value.items,
            };
          },
        },
        {},
        effectiveSignal,
      );
    },

    infra: async () => ({
      mode: "reference",
      source: "pact-globe-infra-reference",
      fetchedAt: safeIsoTimestamp(safeNowMs()),
      staleReason: null,
      items: CURATED_INFRA_REFERENCE,
    }),
  };
}
