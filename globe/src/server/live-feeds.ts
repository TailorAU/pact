import type { TelemetryEnvelope } from "../ports/telemetry-adapter.js";
import {
  buildAuAquifersResponse,
  buildAuEnergyResponse,
  buildAuGeologyResponse,
  buildDemProfile,
  buildEsriImageryIdentifyUrl,
  buildEsriImageryQueryUrl,
  buildFallbackImageryMetadata,
  buildFallbackSolarImageryResponse,
  buildLiveImageryMetadata,
  buildSolarImageryResponse,
  buildSolarImageryUpstreamFrameUrl,
  collectMaritimeSocketWindow,
  createStaleGraceCache,
  CURATED_AU_AQUIFERS,
  CURATED_AU_GEOLOGY_BASINS,
  decodeMaritimeFramesSynchronously,
  extractBoundedPkzipCsv,
  getSolarImageryChannelMeta,
  haversineDistanceM,
  invokeTelemetryAdapter,
  isPngSignature,
  MAX_LIVE_SATELLITES,
  MAX_SOLAR_IMAGERY_FRAME_BYTES,
  MAX_SPATIAL_QUERY_TIMEOUT_MS,
  mergeLiveGaAquifersGeoJson,
  mergeLiveGaGeologyGeoJson,
  parseCelesTrakOmmJson,
  parseEnergyDispatchNer393,
  parseEsriImageryMetadataResponse,
  parseNoaaSuviManifest,
  parseTleApiJson,
  propagateSatelliteWithTrack,
  quantizeSpatialCacheKey,
  queryPublicSpatialTruth,
  raceAviationUpstreams,
  readBoundedBytes,
  REFERENCE_GP_SATELLITES,
  SEA_LEVEL_TERRARIUM_256_PNG,
  selectCuratedSatellites,
  type AuAquifersQuery,
  type AuAquifersResponse,
  type AuEnergyQuery,
  type AuEnergyResponse,
  type AuGeologyQuery,
  type AuGeologyResponse,
  type DemProfileRequest,
  type DemProfileResponse,
  type DemTileResult,
  type GpOrbitalElements,
  type ImageryMetadataCoords,
  type ImageryMetadataResponse,
  type LiveNemDispatchInput,
  type MaritimeRawFrame,
  type MaritimeSocketLike,
  type ParsedSuviFrame,
  type SolarImageryFrameQuery,
  type SolarImageryFrameResult,
  type SolarImageryManifestQuery,
  type SolarImageryManifestResponse,
} from "../slices/feeds/index.js";
import {
  buildQldEnergySnapshot,
  decodeGtfsRtVehiclePositions,
  filterPlanningZones,
  parseBomQldWarningsRssXml,
  parseQfdBushfireAtomXml,
  parseQldDesiAirQualityXml,
  parseQldPlanningGeoJson,
  parseStrictBbox,
  QLD_ATTRIBUTION,
  QLD_FEED_LIMITS,
  QLD_LICENSE,
  selectPrioritizedTransitVehicles,
  summarizePlanningZone,
  type QldBbox,
  type QldEmergencyItem,
  type QldFeedEnvelope,
  type QldPlanningZone,
  type QldSummaryItem,
} from "../slices/feeds/qld-live.js";
import type { CorridorReference, LiveClimateSummary } from "../slices/physics/index.js";
import { validateExternalEntityUrl } from "../slices/security/index.js";
import {
  computeSolarSystemSnapshot,
  ROMAN_FIRST_LIGHT_TARGETS,
  type SolarSpaceWeatherSummary,
} from "../slices/solar/index.js";
import type { GlobeTelemetryFeedName, QldTelemetryFeedName } from "./app.js";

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
const SATELLITES_TIMEOUT_MS = 2_500;
const RADAR_TILE_TIMEOUT_MS = 2_500;
const SOLAR_WEATHER_TIMEOUT_MS = 2_500;
const SOLAR_IMAGERY_MANIFEST_TIMEOUT_MS = 5_000;
const SOLAR_IMAGERY_FRAME_TIMEOUT_MS = 8_000;
const QLD_TRANSIT_TIMEOUT_MS = 2_500;
const QLD_FEED_TIMEOUT_MS = 6_000;
const DEM_TILE_TIMEOUT_MS = 4_000;
const IMAGERY_METADATA_TIMEOUT_MS = 4_000;
const GA_SUBSURFACE_TIMEOUT_MS = 5_000;
const PHYSICS_CLIMATE_TIMEOUT_MS = 8_000;
const PHYSICS_CORRIDORS_TIMEOUT_MS = 6_000;
const MAX_JSON_STREAM_BYTES = 2 * 1024 * 1024;
const MAX_ZIP_STREAM_BYTES = 4 * 1024 * 1024;
const MAX_RADAR_TILE_BYTES = 256 * 1024;
const MAX_DEM_TILE_BYTES = 1024 * 1024;
const TERRARIUM_TILE_BASE_URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium";
export const OPEN_METEO_ERA5_BASE_URL = "https://archive-api.open-meteo.com/v1/archive";
export const OPEN_METEO_ERA5_START_DATE = "2016-01-01";
export const OPEN_METEO_ERA5_END_DATE = "2025-12-31";
export const GA_OIL_PIPELINES_QUERY_URL =
  "https://services.ga.gov.au/gis/rest/services/Oil_Gas_Pipelines/MapServer/0/query";
export const GA_GAS_PIPELINES_QUERY_URL =
  "https://services.ga.gov.au/gis/rest/services/Oil_Gas_Pipelines/MapServer/1/query";
export const GA_ELECTRICITY_LINES_QUERY_URL =
  "https://services.ga.gov.au/gis/rest/services/Electricity_Infrastructure/MapServer/2/query";
const GA_GEOLOGY_PROVINCES_URL =
  "https://services.ga.gov.au/gis/rest/services/GA_Geological_Provinces/MapServer/0/query?where=PROVINCE_TYPE%20LIKE%20%27%25Basin%25%27&outFields=PROVINCE_NAME,PROVINCE_TYPE,AGE,STATE&outSR=4326&maxAllowableOffset=0.05&resultRecordCount=60&f=geojson";
const GA_GAB_AQUIFERS_URL =
  "https://services.ga.gov.au/gis/rest/services/GAB_Hydrogeology/MapServer/0/query?where=1%3D1&outFields=*&outSR=4326&maxAllowableOffset=0.05&resultRecordCount=40&f=geojson";
const MAX_AIRCRAFT_ITEMS = 250;
const MAX_EARTH_EVENTS = 80;
const MAX_EONET_ITEMS = 40;
const MAX_USGS_ITEMS = 40;
const MAX_WEATHER_FRAMES = 16;
const MAX_SPATIAL_QUERY_LEN = 64;
const DIST_BUCKETS_NM = [25, 50, 100, 150, 200, 250] as const;
const FLIGHT_CELL_STEP_DEG = 0.5;
const NEMWEB_DIR_URL = "https://nemweb.com.au/Reports/Current/DispatchIS_Reports/";
const EONET_OPEN_URL = "https://eonet.gsfc.nasa.gov/api/v3/events?status=open&limit=40";
const USGS_QUAKES_URL = "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_day.geojson";
const RAINVIEWER_MAPS_URL = "https://api.rainviewer.com/public/weather-maps.json";
const CELESTRAK_STATIONS_URL = "https://celestrak.org/NORAD/elements/gp.php?GROUP=stations&FORMAT=json";
const CELESTRAK_WEATHER_URL = "https://celestrak.org/NORAD/elements/gp.php?GROUP=weather&FORMAT=json";
const TLE_API_POPULAR_URL = "https://tle.ivanstanojevic.me/api/tle/?page-size=50&sort=popularity";
const TLE_API_HIMAWARI9_URL = "https://tle.ivanstanojevic.me/api/tle/41836";
const NOAA_SWPC_KP_URL = "https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json";
const NOAA_SWPC_PLASMA_URL = "https://services.swpc.noaa.gov/products/geospace/propagated-solar-wind-1-hour.json";
const NOAA_SWPC_XRAYS_URL = "https://services.swpc.noaa.gov/json/goes/primary/xrays-6-hour.json";
const TRANSLINK_SEQ_VP_URL = "https://gtfsrt.api.translink.com.au/api/realtime/SEQ/VehiclePositions";
const QLD_DESI_AIR_URL = "https://apps.des.qld.gov.au/air-quality/xml/feed.php";
const QFD_BUSHFIRE_ATOM_URL =
  "https://publiccontent-gis-psba-qld-gov-au.s3.amazonaws.com/content/Feeds/BushfireCurrentIncidents/bushfireAlert.xml";
const BOM_QLD_WARNINGS_URL = "https://reg.bom.gov.au/fwo/IDZ00056.warnings_qld.xml";
const SPATIAL_QLD_SDA_URL =
  "https://spatial-gis.information.qld.gov.au/arcgis/rest/services/PlanningCadastre/StateDevelopmentAreas/MapServer/10/query?where=1%3D1&outFields=objectid,sda_name,gazdate,sdaareaha&outSR=4326&maxAllowableOffset=0.002&f=geojson";
const SPATIAL_QLD_PDA_URL =
  "https://spatial-gis.information.qld.gov.au/arcgis/rest/services/PlanningCadastre/PriorityDevelopmentAreas/MapServer/10/query?where=1%3D1&outFields=objectid,pda_name,gazetted_date,pda_status,lga_name&outSR=4326&maxAllowableOffset=0.002&f=geojson";
const QLD_HTTP_USER_AGENT = "PACT-Globe/0.1 (+https://pact.tailor.au)";
const MAX_QLD_SUMMARY_TRANSIT_HIGHLIGHTS = 40;
// Real AEMO NEMWEB DispatchIS filenames carry 12-digit timestamps and 16-digit sequence numbers (allow 14..18).
const NEMWEB_ZIP_RE = /PUBLIC_DISPATCHIS_(\d{12})_(\d{14,18})\.zip/g;
const FLIGHT_ICAO_RE = /^[0-9a-f]{6}$/i;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]+/g;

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
function sortedPercentile(sortedAsc: readonly number[], p: number): number {
  if (sortedAsc.length === 0) return Number.NaN;
  const clamped = Math.max(0, Math.min(1, p));
  const idx = Math.min(sortedAsc.length - 1, Math.floor(clamped * (sortedAsc.length - 1)));
  return sortedAsc[idx]!;
}

/**
 * Parses an Open-Meteo ERA5 Historical Archive daily response into empirical summer
 * climatology (p50-p95), 99.6th-percentile (0.4% ASHRAE equivalent) + 10-yr peak dry-bulb,
 * and observed peak 10m wind gust (m/s).
 */
export function parseOpenMeteoEra5Climate(payload: unknown, lat: number): LiveClimateSummary | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return null;
  }
  const root = payload as Record<string, unknown>;
  const daily = root["daily"];
  if (!daily || typeof daily !== "object" || Array.isArray(daily)) {
    return null;
  }
  const dailyObj = daily as Record<string, unknown>;
  const rawTimes = Array.isArray(dailyObj["time"]) ? dailyObj["time"] : [];
  const rawTemps = Array.isArray(dailyObj["temperature_2m_max"]) ? dailyObj["temperature_2m_max"] : [];
  const rawGusts = Array.isArray(dailyObj["wind_gusts_10m_max"]) ? dailyObj["wind_gusts_10m_max"] : [];
  const rawUnits = root["daily_units"];
  const gustUnit =
    rawUnits && typeof rawUnits === "object" && !Array.isArray(rawUnits)
      ? String((rawUnits as Record<string, unknown>)["wind_gusts_10m_max"] ?? "").toLowerCase()
      : "km/h";
  const gustToMsFactor = gustUnit.includes("m/s") || gustUnit === "ms" ? 1 : 1 / 3.6;

  const isSouthernHemisphere = lat < 0;
  const allTemps: number[] = [];
  const summerTemps: number[] = [];

  for (let i = 0; i < rawTemps.length; i += 1) {
    const temp = rawTemps[i];
    if (typeof temp !== "number" || !Number.isFinite(temp) || temp < -90 || temp > 65) {
      continue;
    }
    allTemps.push(temp);
    const dateStr = typeof rawTimes[i] === "string" ? (rawTimes[i] as string) : "";
    const month = dateStr.length >= 7 ? Number.parseInt(dateStr.slice(5, 7), 10) : Number.NaN;
    const isSummer = isSouthernHemisphere
      ? month === 12 || month === 1 || month === 2
      : month === 6 || month === 7 || month === 8;
    if (isSummer) {
      summerTemps.push(temp);
    }
  }

  if (allTemps.length < 30) {
    return null;
  }
  allTemps.sort((a, b) => a - b);
  const climPool = summerTemps.length >= 15 ? summerTemps.sort((a, b) => a - b) : allTemps;

  let maxGustMs: number | undefined;
  for (const rawGust of rawGusts) {
    if (typeof rawGust === "number" && Number.isFinite(rawGust) && rawGust >= 0 && rawGust <= 500) {
      const gustMs = rawGust * gustToMsFactor;
      if (maxGustMs === undefined || gustMs > maxGustMs) {
        maxGustMs = gustMs;
      }
    }
  }

  const round1 = (v: number): number => Math.round(v * 10) / 10;
  return {
    summerP50C: round1(sortedPercentile(climPool, 0.5)),
    summerP95C: round1(sortedPercentile(climPool, 0.95)),
    p996C: round1(sortedPercentile(allTemps, 0.996)),
    max10YrC: round1(allTemps[allTemps.length - 1]!),
    ...(maxGustMs !== undefined ? { maxGustMs: round1(maxGustMs) } : {}),
    observationWindow: `${OPEN_METEO_ERA5_START_DATE}/${OPEN_METEO_ERA5_END_DATE}`,
    provider: "Open-Meteo ERA5 Historical Archive (10-yr daily max + regional 0.4%/50-yr ARI design floor & IPCC uplift)",
  };
}

function minDistanceToGeoJsonGeometryKm(lat: number, lon: number, geometry: unknown): number {
  if (!geometry || typeof geometry !== "object" || Array.isArray(geometry)) {
    return Number.POSITIVE_INFINITY;
  }
  const geom = geometry as Record<string, unknown>;
  const geomType = geom["type"];
  const coords = geom["coordinates"];
  let bestM = Number.POSITIVE_INFINITY;

  const visitLine = (line: unknown): void => {
    if (!Array.isArray(line)) return;
    for (const pt of line) {
      if (
        Array.isArray(pt) &&
        typeof pt[0] === "number" &&
        typeof pt[1] === "number" &&
        Number.isFinite(pt[0]) &&
        Number.isFinite(pt[1])
      ) {
        const dM = haversineDistanceM(lat, lon, pt[1], pt[0]);
        if (dM < bestM) bestM = dM;
      }
    }
  };

  if (geomType === "Point" && Array.isArray(coords) && typeof coords[0] === "number" && typeof coords[1] === "number") {
    bestM = haversineDistanceM(lat, lon, coords[1], coords[0]);
  } else if (geomType === "LineString") {
    visitLine(coords);
  } else if (geomType === "MultiLineString" && Array.isArray(coords)) {
    for (const part of coords) {
      visitLine(part);
    }
  }
  return Number.isFinite(bestM) ? Math.round((bestM / 1000) * 10) / 10 : Number.POSITIVE_INFINITY;
}

/**
 * Parses Geoscience Australia public ArcGIS REST GeoJSON corridor features
 * (`Electricity_Infrastructure/MapServer/2` and `Oil_Gas_Pipelines/MapServer/{0,1}`)
 * into nearest bounded `CorridorReference` records.
 */
export function parseGaCorridorsGeoJson(
  payload: unknown,
  kind: "electricity" | "gas",
  lat: number,
  lon: number,
  maxCorridorKm = 600,
): readonly CorridorReference[] {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return [];
  }
  const features = (payload as Record<string, unknown>)["features"];
  if (!Array.isArray(features)) {
    return [];
  }

  const parsed: CorridorReference[] = [];
  for (const feat of features) {
    if (!feat || typeof feat !== "object" || Array.isArray(feat)) continue;
    const rec = feat as Record<string, unknown>;
    const rawProps = rec["properties"];
    const props =
      rawProps && typeof rawProps === "object" && !Array.isArray(rawProps)
        ? (rawProps as Record<string, unknown>)
        : {};
    const distanceKm = minDistanceToGeoJsonGeometryKm(lat, lon, rec["geometry"]);
    if (!Number.isFinite(distanceKm) || distanceKm > maxCorridorKm) continue;

    const rawName = props["feature_name"] ?? props["name"] ?? props["pipeline_name"] ?? props["description"];
    const cleanedName =
      typeof rawName === "string" ? rawName.replace(CONTROL_CHARS_RE, " ").trim().slice(0, 120) : "";
    const oid = props["objectid"] ?? rec["id"] ?? parsed.length + 1;
    const name =
      cleanedName.length > 0
        ? cleanedName
        : kind === "electricity"
          ? `GA Transmission Corridor #${String(oid)}`
          : `GA Pipeline Corridor #${String(oid)}`;

    const detailParts: string[] = [];
    if (typeof props["capacity_kv"] === "number" && Number.isFinite(props["capacity_kv"])) {
      detailParts.push(`${props["capacity_kv"]} kV`);
    }
    if (typeof props["feature_type"] === "string" && props["feature_type"].trim().length > 0) {
      detailParts.push(props["feature_type"].replace(CONTROL_CHARS_RE, " ").trim().slice(0, 48));
    }
    if (typeof props["status"] === "string" && props["status"].trim().length > 0) {
      detailParts.push(props["status"].replace(CONTROL_CHARS_RE, " ").trim().slice(0, 48));
    }
    if (typeof props["state"] === "string" && props["state"].trim().length > 0) {
      detailParts.push(props["state"].replace(CONTROL_CHARS_RE, " ").trim().slice(0, 16));
    }
    if (typeof props["length_km"] === "number" && Number.isFinite(props["length_km"])) {
      detailParts.push(`${Math.round(props["length_km"] * 10) / 10} km`);
    }

    parsed.push({
      id: `ga:${kind}:${String(oid).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32)}`,
      name,
      kind,
      distanceKm,
      detail: detailParts.length > 0 ? detailParts.join(" · ") : "Geoscience Australia Public CC BY 4.0",
    });
  }

  parsed.sort((a, b) => a.distanceKm - b.distanceKm);
  const seenNames = new Set<string>();
  const deduped: CorridorReference[] = [];
  for (const item of parsed) {
    const key = item.name.toLowerCase();
    if (seenNames.has(key)) continue;
    seenNames.add(key);
    deduped.push(item);
    if (deduped.length >= 3) break;
  }
  return deduped;
}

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
  extraHeaders?: Record<string, string>,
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
      headers: {
        Accept: "application/json, application/zip, text/html;q=0.5",
        ...extraHeaders,
      },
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
    const safeTilePath = tilePath.slice(0, 128);
    out.push({
      id: `rainviewer:${entry.kind}:${Math.floor(tsSec)}`,
      kind: entry.kind,
      timestamp,
      tilePath: safeTilePath,
      host,
      tileUrlTemplate: `/api/globe/weather/tile/{z}/{x}/{y}.png?path=${encodeURIComponent(safeTilePath)}`,
    });
    if (out.length >= MAX_WEATHER_FRAMES) {
      break;
    }
  }
  return out;
}

function parseFiniteNum(val: unknown): number | null {
  if (typeof val === "number" && Number.isFinite(val)) {
    return val;
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed.length === 0) {
      return null;
    }
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function parseNoaaTimeTag(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const cleaned = raw.replace(CONTROL_CHARS_RE, " ").trim();
  if (cleaned.length === 0 || cleaned.length > 64) {
    return null;
  }
  const normalized =
    /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(cleaned)
      ? `${cleaned.replace(" ", "T")}Z`
      : cleaned;
  return safeIsoOrNull(Date.parse(normalized));
}

export function classifyGeomagneticStormScale(kpIndex: number): string {
  if (!Number.isFinite(kpIndex) || kpIndex < 5) {
    return "G0 (Quiet)";
  }
  if (kpIndex >= 9) {
    return "G5 (Extreme)";
  }
  if (kpIndex >= 8) {
    return "G4 (Severe)";
  }
  if (kpIndex >= 7) {
    return "G3 (Strong)";
  }
  if (kpIndex >= 6) {
    return "G2 (Moderate)";
  }
  return "G1 (Minor)";
}

export function classifyXrayFlare(fluxWm2: number): { readonly xrayClass: string; readonly rScale: string } {
  if (!Number.isFinite(fluxWm2) || fluxWm2 <= 0) {
    return { xrayClass: "A1.0", rScale: "R0" };
  }
  let letter = "A";
  let scale = 1e-8;
  if (fluxWm2 >= 1e-4) {
    letter = "X";
    scale = 1e-4;
  } else if (fluxWm2 >= 1e-5) {
    letter = "M";
    scale = 1e-5;
  } else if (fluxWm2 >= 1e-6) {
    letter = "C";
    scale = 1e-6;
  } else if (fluxWm2 >= 1e-7) {
    letter = "B";
    scale = 1e-7;
  }
  const magnitude = Math.max(0.1, fluxWm2 / scale);
  const xrayClass = `${letter}${magnitude.toFixed(1)}`;

  let rScale = "R0";
  if (fluxWm2 >= 2e-3) {
    rScale = "R5";
  } else if (fluxWm2 >= 1e-3) {
    rScale = "R4";
  } else if (fluxWm2 >= 1e-4) {
    rScale = "R3";
  } else if (fluxWm2 >= 5e-5) {
    rScale = "R2";
  } else if (fluxWm2 >= 1e-5) {
    rScale = "R1";
  }
  return { xrayClass, rScale };
}

export function parseNoaaPlanetaryKp(
  payload: unknown,
): { readonly kpIndex: number; readonly observedAt: string | null } | null {
  if (!Array.isArray(payload) || payload.length === 0) {
    return null;
  }
  if (Array.isArray(payload[0])) {
    const header = (payload[0] as unknown[]).map((col) =>
      typeof col === "string" ? col.trim().toLowerCase() : "",
    );
    const kpCol = header.findIndex((h) => h === "kp" || h === "kp_index");
    const timeCol = header.findIndex((h) => h === "time_tag" || h === "time");
    if (kpCol < 0) {
      return null;
    }
    for (let i = payload.length - 1; i >= 1; i -= 1) {
      const row = payload[i];
      if (!Array.isArray(row)) {
        continue;
      }
      const kp = parseFiniteNum(row[kpCol]);
      if (kp !== null && kp >= 0 && kp <= 9.5) {
        return {
          kpIndex: Number(kp.toFixed(2)),
          observedAt: timeCol >= 0 ? parseNoaaTimeTag(row[timeCol]) : null,
        };
      }
    }
    return null;
  }

  for (let i = payload.length - 1; i >= 0; i -= 1) {
    const entry = payload[i];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      continue;
    }
    const rec = entry as Record<string, unknown>;
    const kp = parseFiniteNum(rec["Kp"] ?? rec["kp"] ?? rec["kp_index"]);
    if (kp !== null && kp >= 0 && kp <= 9.5) {
      return {
        kpIndex: Number(kp.toFixed(2)),
        observedAt: parseNoaaTimeTag(rec["time_tag"] ?? rec["time"]),
      };
    }
  }
  return null;
}

export function parseNoaaSolarWindPlasma(
  payload: unknown,
): { readonly solarWindKms: number; readonly protonDensity: number; readonly observedAt: string | null } | null {
  if (!Array.isArray(payload) || payload.length === 0) {
    return null;
  }
  if (Array.isArray(payload[0])) {
    const header = (payload[0] as unknown[]).map((col) =>
      typeof col === "string" ? col.trim().toLowerCase() : "",
    );
    const speedCol = header.findIndex((h) => h === "speed" || h === "bulk_speed");
    const densityCol = header.findIndex((h) => h === "density" || h === "proton_density");
    const timeCol = header.findIndex((h) => h === "time_tag" || h === "time");
    if (speedCol < 0 || densityCol < 0) {
      return null;
    }
    for (let i = payload.length - 1; i >= 1; i -= 1) {
      const row = payload[i];
      if (!Array.isArray(row)) {
        continue;
      }
      const speed = parseFiniteNum(row[speedCol]);
      const density = parseFiniteNum(row[densityCol]);
      if (speed !== null && speed > 0 && speed <= 3_000 && density !== null && density >= 0 && density <= 1_000) {
        return {
          solarWindKms: Number(speed.toFixed(1)),
          protonDensity: Number(density.toFixed(2)),
          observedAt: timeCol >= 0 ? parseNoaaTimeTag(row[timeCol]) : null,
        };
      }
    }
    return null;
  }

  for (let i = payload.length - 1; i >= 0; i -= 1) {
    const entry = payload[i];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      continue;
    }
    const rec = entry as Record<string, unknown>;
    const speed = parseFiniteNum(rec["speed"] ?? rec["bulk_speed"]);
    const density = parseFiniteNum(rec["density"] ?? rec["proton_density"]);
    if (speed !== null && speed > 0 && speed <= 3_000 && density !== null && density >= 0 && density <= 1_000) {
      return {
        solarWindKms: Number(speed.toFixed(1)),
        protonDensity: Number(density.toFixed(2)),
        observedAt: parseNoaaTimeTag(rec["time_tag"] ?? rec["time"]),
      };
    }
  }
  return null;
}

export function parseNoaaGoesXrays(
  payload: unknown,
): { readonly xrayFluxWm2: number; readonly xrayClass: string; readonly rScale: string; readonly observedAt: string | null } | null {
  if (!Array.isArray(payload) || payload.length === 0) {
    return null;
  }
  let fallbackCandidate: {
    readonly xrayFluxWm2: number;
    readonly xrayClass: string;
    readonly rScale: string;
    readonly observedAt: string | null;
  } | null = null;

  for (let i = payload.length - 1; i >= 0; i -= 1) {
    const entry = payload[i];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      continue;
    }
    const rec = entry as Record<string, unknown>;
    const flux = parseFiniteNum(rec["flux"] ?? rec["observed_flux"]);
    if (flux === null || flux <= 0 || flux > 1) {
      continue;
    }
    const energy = typeof rec["energy"] === "string" ? rec["energy"].trim().toLowerCase() : "";
    const { xrayClass, rScale } = classifyXrayFlare(flux);
    const parsed = {
      xrayFluxWm2: flux,
      xrayClass,
      rScale,
      observedAt: parseNoaaTimeTag(rec["time_tag"] ?? rec["time"]),
    };
    if (energy === "0.1-0.8nm") {
      return parsed;
    }
    if (fallbackCandidate === null) {
      fallbackCandidate = parsed;
    }
  }
  return fallbackCandidate;
}

function buildReferenceSpaceWeather(fetchedAt: string): SolarSpaceWeatherSummary {
  return {
    kind: "space-weather",
    id: "noaa-swpc",
    mode: "reference",
    kpIndex: 1.7,
    solarWindKms: 380.0,
    protonDensity: 4.0,
    xrayFluxWm2: 2.5e-7,
    xrayClass: "B2.5",
    stormScale: "G0 (Quiet)",
    rScale: "R0",
    fetchedAt,
    source: "pact-globe-solar-reference",
  };
}

export type LiveTelemetryHandlers = Record<
  GlobeTelemetryFeedName,
  (url: URL, signal?: AbortSignal) => Promise<TelemetryEnvelope<unknown>>
> &
  Record<
    QldTelemetryFeedName,
    (url: URL, signal?: AbortSignal) => Promise<QldFeedEnvelope<unknown>>
  > & {
    readonly weatherTile: (upstreamUrl: string, signal?: AbortSignal) => Promise<Uint8Array | null>;
    readonly demTile: (z: number, x: number, y: number, signal?: AbortSignal) => Promise<DemTileResult>;
    readonly demProfile: (request: DemProfileRequest, signal?: AbortSignal) => Promise<DemProfileResponse>;
    readonly imageryMetadata: (coords: ImageryMetadataCoords, signal?: AbortSignal) => Promise<ImageryMetadataResponse>;
    readonly auGeology: (query: AuGeologyQuery, signal?: AbortSignal) => Promise<AuGeologyResponse>;
    readonly auAquifers: (query: AuAquifersQuery, signal?: AbortSignal) => Promise<AuAquifersResponse>;
    readonly auEnergy: (query: AuEnergyQuery, signal?: AbortSignal) => Promise<AuEnergyResponse>;
    readonly solarImagery: (
      query: SolarImageryManifestQuery,
      signal?: AbortSignal,
    ) => Promise<SolarImageryManifestResponse>;
    readonly solarImageryFrame: (
      query: SolarImageryFrameQuery,
      signal?: AbortSignal,
    ) => Promise<SolarImageryFrameResult | null>;
    readonly physicsClimate: (
      lat: number,
      lon: number,
      signal?: AbortSignal,
    ) => Promise<LiveClimateSummary | null>;
    readonly physicsCorridors: (
      lat: number,
      lon: number,
      signal?: AbortSignal,
    ) => Promise<{
      readonly electricity: readonly CorridorReference[];
      readonly gas: readonly CorridorReference[];
      readonly provider: string;
    } | null>;
  };

async function runQldWithClientAbort<T>(
  signal: AbortSignal | undefined,
  work: () => Promise<QldFeedEnvelope<T>>,
  onAbort: () => QldFeedEnvelope<T>,
): Promise<QldFeedEnvelope<T>> {
  if (!signal) {
    return work();
  }
  if (signal.aborted) {
    return onAbort();
  }
  let onAbortEvent: (() => void) | null = null;
  const abortRace = new Promise<QldFeedEnvelope<T>>((resolve) => {
    onAbortEvent = () => resolve(onAbort());
    signal.addEventListener("abort", onAbortEvent, { once: true });
  });
  try {
    return await Promise.race([work(), abortRace]);
  } finally {
    if (onAbortEvent) {
      signal.removeEventListener("abort", onAbortEvent);
    }
  }
}

/**
 * Builds bounded, stale-grace-cached live public telemetry route handlers for /api/globe/*
 * reusing Stage 5 feeds slice adapters, PKZIP/stream guards, NER Clause 3.9.3 parser, and orbit guards.
 * Shared single-flight cache loaders use detached timeout-bounded AbortControllers so individual
 * client disconnects unblock immediately without aborting other clients' shared cache refresh.
 */
export function createLiveTelemetryHandlers(
  options: LiveTelemetryOptions = {},
): LiveTelemetryHandlers {
  const fetchImpl = options.fetchImpl ?? defaultFetch();
  const timeoutMs =
    typeof options.timeoutMs === "number" && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? Math.max(1, Math.min(15_000, Math.floor(options.timeoutMs)))
      : DEFAULT_FETCH_TIMEOUT_MS;
  const aviationTimeoutMs = Math.min(timeoutMs, AVIATION_RACE_TIMEOUT_MS);
  const satellitesTimeoutMs = Math.min(timeoutMs, SATELLITES_TIMEOUT_MS);
  const radarTileTimeoutMs = Math.min(timeoutMs, RADAR_TILE_TIMEOUT_MS);
  const solarTimeoutMs = Math.min(timeoutMs, SOLAR_WEATHER_TIMEOUT_MS);
  const solarImageryManifestTimeoutMs = Math.min(timeoutMs, SOLAR_IMAGERY_MANIFEST_TIMEOUT_MS);
  const solarImageryFrameTimeoutMs = Math.min(timeoutMs, SOLAR_IMAGERY_FRAME_TIMEOUT_MS);
  const qldTransitTimeoutMs = Math.min(timeoutMs, QLD_TRANSIT_TIMEOUT_MS);
  const qldFeedTimeoutMs = Math.min(timeoutMs, QLD_FEED_TIMEOUT_MS);
  const demTileTimeoutMs = Math.min(timeoutMs, DEM_TILE_TIMEOUT_MS);
  const imageryMetaTimeoutMs = Math.min(timeoutMs, IMAGERY_METADATA_TIMEOUT_MS);
  const gaSubsurfaceTimeoutMs = Math.min(timeoutMs, GA_SUBSURFACE_TIMEOUT_MS);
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
  const radarTileCache = createStaleGraceCache(
    { namespace: "weather-tile", maxEntries: 256, maxBytes: 8 * 1024 * 1024, ttlMs: 300_000, staleGraceMs: 900_000 },
    safeNowMs,
  );
  const satellitesCache = createStaleGraceCache(
    { namespace: "satellites", maxEntries: 4, maxBytes: 2 * 1024 * 1024, ttlMs: 30 * 60_000, staleGraceMs: 6 * 3_600_000 },
    safeNowMs,
  );
  const solarWeatherCache = createStaleGraceCache(
    { namespace: "solar", maxEntries: 4, maxBytes: 512 * 1024, ttlMs: 120_000, staleGraceMs: 900_000 },
    safeNowMs,
  );
  const solarImageryManifestCache = createStaleGraceCache(
    { namespace: "solar-imagery-manifest", maxEntries: 6, maxBytes: 4 * 1024 * 1024, ttlMs: 120_000, staleGraceMs: 900_000 },
    safeNowMs,
  );
  const solarImageryFrameCache = createStaleGraceCache(
    { namespace: "solar-imagery-frame", maxEntries: 36, maxBytes: 48 * 1024 * 1024, ttlMs: 3_600_000, staleGraceMs: 3_600_000 },
    safeNowMs,
  );
  const qldTransitCache = createStaleGraceCache(
    { namespace: "qld-transit", maxEntries: 4, maxBytes: 4 * 1024 * 1024, ttlMs: 15_000, staleGraceMs: 120_000 },
    safeNowMs,
  );
  const qldAirCache = createStaleGraceCache(
    { namespace: "qld-air", maxEntries: 4, maxBytes: 1 * 1024 * 1024, ttlMs: 300_000, staleGraceMs: 1_800_000 },
    safeNowMs,
  );
  const qldEmergenciesCache = createStaleGraceCache(
    { namespace: "qld-emergencies", maxEntries: 4, maxBytes: 1 * 1024 * 1024, ttlMs: 120_000, staleGraceMs: 900_000 },
    safeNowMs,
  );
  const qldPlanningCache = createStaleGraceCache(
    { namespace: "qld-planning", maxEntries: 4, maxBytes: 4 * 1024 * 1024, ttlMs: 3_600_000, staleGraceMs: 86_400_000 },
    safeNowMs,
  );
  const demTileCache = createStaleGraceCache(
    { namespace: "dem-tile", maxEntries: 512, maxBytes: 32 * 1024 * 1024, ttlMs: 86_400_000, staleGraceMs: 7 * 86_400_000 },
    safeNowMs,
  );
  const imageryMetaCache = createStaleGraceCache(
    { namespace: "imagery-meta", maxEntries: 512, maxBytes: 1 * 1024 * 1024, ttlMs: 3_600_000, staleGraceMs: 86_400_000 },
    safeNowMs,
  );
  const auGeologyCache = createStaleGraceCache(
    { namespace: "au-geology", maxEntries: 2, maxBytes: 4 * 1024 * 1024, ttlMs: 24 * 3_600_000, staleGraceMs: 7 * 24 * 3_600_000 },
    safeNowMs,
  );
  const auAquifersCache = createStaleGraceCache(
    { namespace: "au-aquifers", maxEntries: 2, maxBytes: 4 * 1024 * 1024, ttlMs: 24 * 3_600_000, staleGraceMs: 7 * 24 * 3_600_000 },
    safeNowMs,
  );
  const physicsClimateCache = createStaleGraceCache(
    { namespace: "physics-climate", maxEntries: 256, maxBytes: 2 * 1024 * 1024, ttlMs: 6 * 3_600_000, staleGraceMs: 24 * 3_600_000 },
    safeNowMs,
  );
  const physicsCorridorsCache = createStaleGraceCache(
    { namespace: "physics-corridors", maxEntries: 256, maxBytes: 4 * 1024 * 1024, ttlMs: 6 * 3_600_000, staleGraceMs: 24 * 3_600_000 },
    safeNowMs,
  );

  const loadNemEnergyDispatch = () =>
    energyCache.getOrLoad("nem-latest", async () => {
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

  const loadQldTransitSnapshot = () =>
    qldTransitCache.getOrLoad("seq-vehicle-positions", async () => {
      const sharedController = new AbortController();
      const bytes = await fetchBoundedBuffer(
        fetchImpl,
        TRANSLINK_SEQ_VP_URL,
        QLD_FEED_LIMITS.maxProtobufBytes,
        qldTransitTimeoutMs,
        sharedController.signal,
        { Accept: "application/x-protobuf, application/octet-stream, */*", "User-Agent": QLD_HTTP_USER_AGENT },
      );
      const vehicles = decodeGtfsRtVehiclePositions(bytes);
      return {
        vehicles,
        fetchedAtMs: safeNowMs(),
      };
    });

  const loadQldAirSnapshot = () =>
    qldAirCache.getOrLoad("desi-air-quality", async () => {
      const sharedController = new AbortController();
      const bytes = await fetchBoundedBuffer(
        fetchImpl,
        QLD_DESI_AIR_URL,
        QLD_FEED_LIMITS.maxXmlBytes,
        qldFeedTimeoutMs,
        sharedController.signal,
        { Accept: "application/xml, text/xml, */*", "User-Agent": QLD_HTTP_USER_AGENT },
      );
      const xmlText = Buffer.from(bytes).toString("utf8");
      const stations = parseQldDesiAirQualityXml(xmlText);
      if (stations.length === 0) {
        throw new Error("Empty QLD DESI air quality station feed");
      }
      return {
        stations,
        fetchedAtMs: safeNowMs(),
      };
    });

  const loadQldEmergenciesSnapshot = () =>
    qldEmergenciesCache.getOrLoad("qfd-bom-qld", async () => {
      const sharedController = new AbortController();
      const qldXmlHeaders = { Accept: "application/xml, text/xml, */*", "User-Agent": QLD_HTTP_USER_AGENT };
      const [qfdRes, bomRes] = await Promise.allSettled([
        fetchBoundedBuffer(
          fetchImpl,
          QFD_BUSHFIRE_ATOM_URL,
          QLD_FEED_LIMITS.maxXmlBytes,
          qldFeedTimeoutMs,
          sharedController.signal,
          qldXmlHeaders,
        ).then((b) => parseQfdBushfireAtomXml(Buffer.from(b).toString("utf8"))),
        fetchBoundedBuffer(
          fetchImpl,
          BOM_QLD_WARNINGS_URL,
          QLD_FEED_LIMITS.maxXmlBytes,
          qldFeedTimeoutMs,
          sharedController.signal,
          qldXmlHeaders,
        ).then((b) => parseBomQldWarningsRssXml(Buffer.from(b).toString("utf8"))),
      ]);

      const qfdOk = qfdRes.status === "fulfilled";
      const bomOk = bomRes.status === "fulfilled";
      if (!qfdOk && !bomOk) {
        throw new Error("QFD bushfire alerts and BOM QLD warnings both unavailable");
      }
      const incidents: readonly QldEmergencyItem[] = qfdOk ? qfdRes.value : [];
      const warnings: readonly QldEmergencyItem[] = bomOk ? bomRes.value : [];
      let partialStaleReason: string | null = null;
      let source = "qfd-bom-qld";
      if (!qfdOk) {
        partialStaleReason = "qfd_alerts_unavailable";
        source = "bom-qld-warnings";
      } else if (!bomOk) {
        partialStaleReason = "bom_qld_unavailable";
        source = "qfd-bushfire-alerts";
      }

      return {
        source,
        partialStaleReason,
        incidentCount: incidents.length,
        warningCount: warnings.length,
        items: [...incidents, ...warnings].slice(0, QLD_FEED_LIMITS.maxEmergencyItems),
        fetchedAtMs: safeNowMs(),
      };
    });

  const loadQldPlanningSnapshot = () =>
    qldPlanningCache.getOrLoad("spatial-qld-sda-pda", async () => {
      const sharedController = new AbortController();
      const jsonHeaders = { Accept: "application/geo+json, application/json, */*", "User-Agent": QLD_HTTP_USER_AGENT };
      const parseArcGisPlanningPayload = (bytes: Uint8Array, zoneType: "SDA" | "PDA"): readonly QldPlanningZone[] => {
        const parsed = JSON.parse(Buffer.from(bytes).toString("utf8")) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && "error" in parsed) {
          throw new Error(`Spatial Information Queensland ${zoneType} ArcGIS returned an error payload`);
        }
        const zones = parseQldPlanningGeoJson(parsed, zoneType);
        if (zones.length === 0) {
          throw new Error(`Spatial Information Queensland ${zoneType} returned 0 valid planning zones`);
        }
        return zones;
      };
      const [sdaRes, pdaRes] = await Promise.allSettled([
        fetchBoundedBuffer(
          fetchImpl,
          SPATIAL_QLD_SDA_URL,
          MAX_JSON_STREAM_BYTES,
          qldFeedTimeoutMs,
          sharedController.signal,
          jsonHeaders,
        ).then((b) => parseArcGisPlanningPayload(b, "SDA")),
        fetchBoundedBuffer(
          fetchImpl,
          SPATIAL_QLD_PDA_URL,
          MAX_JSON_STREAM_BYTES,
          qldFeedTimeoutMs,
          sharedController.signal,
          jsonHeaders,
        ).then((b) => parseArcGisPlanningPayload(b, "PDA")),
      ]);

      const sdaOk = sdaRes.status === "fulfilled";
      const pdaOk = pdaRes.status === "fulfilled";
      if (!sdaOk && !pdaOk) {
        throw new Error("Spatial Information Queensland SDA and PDA services both unavailable");
      }
      const sdas: readonly QldPlanningZone[] = sdaOk ? sdaRes.value : [];
      const pdas: readonly QldPlanningZone[] = pdaOk ? pdaRes.value : [];
      let partialStaleReason: string | null = null;
      let source = "spatial-qld-sda-pda";
      if (!sdaOk) {
        partialStaleReason = "spatial_qld_sda_unavailable";
        source = "spatial-qld-pda";
      } else if (!pdaOk) {
        partialStaleReason = "spatial_qld_pda_unavailable";
        source = "spatial-qld-sda";
      }

      return {
        source,
        partialStaleReason,
        zones: [...sdas, ...pdas].slice(0, QLD_FEED_LIMITS.maxPlanningZones),
        fetchedAtMs: safeNowMs(),
      };
    });

  const handleQldTransit = async (
    url: URL,
    reqSignal?: AbortSignal,
  ): Promise<QldFeedEnvelope<unknown>> => {
    const bbox: QldBbox | null = parseStrictBbox(url.searchParams.get("bbox"));
    return runQldWithClientAbort(
      reqSignal,
      async () => {
        try {
          const cached = await loadQldTransitSnapshot();
          const selected = selectPrioritizedTransitVehicles(cached.value.vehicles, {
            bbox,
            limit: QLD_FEED_LIMITS.maxTransitItems,
          });
          return {
            mode: cached.mode,
            source: "translink-seq-gtfsrt",
            fetchedAt: safeIsoTimestamp(cached.value.fetchedAtMs),
            staleReason: cached.mode === "degraded" ? (cached.staleReason ?? "stale_cache") : null,
            attribution: QLD_ATTRIBUTION.transit,
            license: QLD_LICENSE.ccByQld,
            bbox,
            totalLiveVehicles: selected.totalLiveVehicles,
            byMode: selected.byMode,
            items: selected.items,
          };
        } catch {
          return {
            mode: "reference",
            source: "pact-globe-reference:qld/transit",
            fetchedAt: safeIsoTimestamp(safeNowMs()),
            staleReason: "translink_seq_unavailable",
            attribution: QLD_ATTRIBUTION.transit,
            license: QLD_LICENSE.ccByQld,
            bbox,
            totalLiveVehicles: 0,
            byMode: { rail: 0, ferry: 0, tram: 0, bus: 0 },
            items: [],
          };
        }
      },
      () => ({
        mode: "reference",
        source: "pact-globe-reference:qld/transit",
        fetchedAt: safeIsoTimestamp(safeNowMs()),
        staleReason: "request aborted",
        attribution: QLD_ATTRIBUTION.transit,
        license: QLD_LICENSE.ccByQld,
        bbox,
        totalLiveVehicles: 0,
        byMode: { rail: 0, ferry: 0, tram: 0, bus: 0 },
        items: [],
      }),
    );
  };

  const handleQldAirQuality = async (
    _url: URL,
    reqSignal?: AbortSignal,
  ): Promise<QldFeedEnvelope<unknown>> =>
    runQldWithClientAbort(
      reqSignal,
      async () => {
        try {
          const cached = await loadQldAirSnapshot();
          return {
            mode: cached.mode,
            source: "qld-desi-air-quality",
            fetchedAt: safeIsoTimestamp(cached.value.fetchedAtMs),
            staleReason: cached.mode === "degraded" ? (cached.staleReason ?? "stale_cache") : null,
            attribution: QLD_ATTRIBUTION.airQuality,
            license: QLD_LICENSE.ccByQld,
            items: cached.value.stations,
          };
        } catch {
          return {
            mode: "reference",
            source: "pact-globe-reference:qld/air-quality",
            fetchedAt: safeIsoTimestamp(safeNowMs()),
            staleReason: "qld_desi_unavailable",
            attribution: QLD_ATTRIBUTION.airQuality,
            license: QLD_LICENSE.ccByQld,
            items: [],
          };
        }
      },
      () => ({
        mode: "reference",
        source: "pact-globe-reference:qld/air-quality",
        fetchedAt: safeIsoTimestamp(safeNowMs()),
        staleReason: "request aborted",
        attribution: QLD_ATTRIBUTION.airQuality,
        license: QLD_LICENSE.ccByQld,
        items: [],
      }),
    );

  const handleQldEmergencies = async (
    _url: URL,
    reqSignal?: AbortSignal,
  ): Promise<QldFeedEnvelope<unknown>> =>
    runQldWithClientAbort(
      reqSignal,
      async () => {
        try {
          const cached = await loadQldEmergenciesSnapshot();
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
            attribution: QLD_ATTRIBUTION.emergencies,
            license: QLD_LICENSE.emergencies,
            incidentCount: cached.value.incidentCount,
            warningCount: cached.value.warningCount,
            items: cached.value.items,
          };
        } catch {
          return {
            mode: "reference",
            source: "pact-globe-reference:qld/emergencies",
            fetchedAt: safeIsoTimestamp(safeNowMs()),
            staleReason: "qfd_bom_unavailable",
            attribution: QLD_ATTRIBUTION.emergencies,
            license: QLD_LICENSE.emergencies,
            incidentCount: 0,
            warningCount: 0,
            items: [],
          };
        }
      },
      () => ({
        mode: "reference",
        source: "pact-globe-reference:qld/emergencies",
        fetchedAt: safeIsoTimestamp(safeNowMs()),
        staleReason: "request aborted",
        attribution: QLD_ATTRIBUTION.emergencies,
        license: QLD_LICENSE.emergencies,
        incidentCount: 0,
        warningCount: 0,
        items: [],
      }),
    );

  const handleQldPlanning = async (
    url: URL,
    reqSignal?: AbortSignal,
  ): Promise<QldFeedEnvelope<unknown>> => {
    const bbox: QldBbox | null = parseStrictBbox(url.searchParams.get("bbox"));
    const rawType = url.searchParams.get("type")?.trim().toLowerCase() ?? null;
    const zoneType: "SDA" | "PDA" | null = rawType === "sda" ? "SDA" : rawType === "pda" ? "PDA" : null;
    return runQldWithClientAbort(
      reqSignal,
      async () => {
        try {
          const cached = await loadQldPlanningSnapshot();
          const filtered = filterPlanningZones(cached.value.zones, { bbox, zoneType });
          let sdaCount = 0;
          let pdaCount = 0;
          for (const z of filtered) {
            if (z.zoneType === "SDA") sdaCount += 1;
            else pdaCount += 1;
          }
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
            attribution: QLD_ATTRIBUTION.planning,
            license: QLD_LICENSE.ccByQld,
            bbox,
            sdaCount,
            pdaCount,
            items: filtered,
          };
        } catch {
          return {
            mode: "reference",
            source: "pact-globe-reference:qld/planning",
            fetchedAt: safeIsoTimestamp(safeNowMs()),
            staleReason: "spatial_qld_unavailable",
            attribution: QLD_ATTRIBUTION.planning,
            license: QLD_LICENSE.ccByQld,
            bbox,
            sdaCount: 0,
            pdaCount: 0,
            items: [],
          };
        }
      },
      () => ({
        mode: "reference",
        source: "pact-globe-reference:qld/planning",
        fetchedAt: safeIsoTimestamp(safeNowMs()),
        staleReason: "request aborted",
        attribution: QLD_ATTRIBUTION.planning,
        license: QLD_LICENSE.ccByQld,
        bbox,
        sdaCount: 0,
        pdaCount: 0,
        items: [],
      }),
    );
  };

  const handleQldSummary = async (
    _url: URL,
    reqSignal?: AbortSignal,
  ): Promise<QldFeedEnvelope<unknown>> =>
    runQldWithClientAbort(
      reqSignal,
      async () => {
        const [energyRes, transitRes, airRes, emergRes, planRes] = await Promise.allSettled([
          loadNemEnergyDispatch(),
          loadQldTransitSnapshot(),
          loadQldAirSnapshot(),
          loadQldEmergenciesSnapshot(),
          loadQldPlanningSnapshot(),
        ]);

        const energyCached = energyRes.status === "fulfilled" ? energyRes.value : null;
        const transitCached = transitRes.status === "fulfilled" ? transitRes.value : null;
        const airCached = airRes.status === "fulfilled" ? airRes.value : null;
        const emergCached = emergRes.status === "fulfilled" ? emergRes.value : null;
        const planCached = planRes.status === "fulfilled" ? planRes.value : null;

        const energySnap = buildQldEnergySnapshot(
          energyCached?.value.regions ?? [],
          energyCached?.value.interconnectors ?? [],
        );
        const transitSelection = transitCached
          ? selectPrioritizedTransitVehicles(transitCached.value.vehicles, {
              limit: MAX_QLD_SUMMARY_TRANSIT_HIGHLIGHTS,
            })
          : { totalLiveVehicles: 0, byMode: { rail: 0, ferry: 0, tram: 0, bus: 0 }, items: [] };
        const airStations = airCached ? airCached.value.stations : [];
        const emergencyItems = emergCached ? emergCached.value.items : [];
        const planningZones = planCached ? planCached.value.zones : [];

        const missing: string[] = [];
        let liveCount = 0;
        let degradedCount = 0;

        const recordStatus = (
          name: string,
          cached: { readonly mode: "live" | "degraded" } | null,
          partialReason: string | null = null,
        ): void => {
          if (!cached) {
            missing.push(name);
            return;
          }
          if (cached.mode === "degraded" || partialReason !== null) {
            degradedCount += 1;
            missing.push(partialReason ?? `${name}_stale`);
          } else {
            liveCount += 1;
          }
        };

        recordStatus("energy", energyCached);
        recordStatus("transit", transitCached);
        recordStatus("air", airCached);
        recordStatus("emergencies", emergCached, emergCached?.value.partialStaleReason ?? null);
        recordStatus("planning", planCached, planCached?.value.partialStaleReason ?? null);

        let mode: "live" | "degraded" | "reference";
        if (liveCount === 5) {
          mode = "live";
        } else if (liveCount > 0 || degradedCount > 0) {
          mode = "degraded";
        } else {
          mode = "reference";
        }

        const timestamps = [
          energyCached?.value.fetchedAtMs,
          transitCached?.value.fetchedAtMs,
          airCached?.value.fetchedAtMs,
          emergCached?.value.fetchedAtMs,
          planCached?.value.fetchedAtMs,
        ].filter((t): t is number => typeof t === "number" && Number.isFinite(t));
        const newestMs = timestamps.length > 0 ? Math.max(...timestamps) : safeNowMs();

        const items: QldSummaryItem[] = [
          ...energySnap.markers,
          ...transitSelection.items,
          ...airStations,
          ...emergencyItems,
          ...planningZones.map(summarizePlanningZone),
        ];

        return {
          mode,
          source: mode === "reference" ? "pact-globe-reference:qld" : "qld-open-data-live",
          fetchedAt: safeIsoTimestamp(newestMs),
          staleReason: mode === "live" ? null : `qld_partial_${missing.join("_")}`.slice(0, 256),
          attribution: QLD_ATTRIBUTION.summary,
          license: QLD_LICENSE.summary,
          summary: {
            qld1DemandMw: energySnap.qld1DemandMw,
            qld1PriceAudMwh: energySnap.qld1PriceAudMwh,
            qniFlowMw: energySnap.qniFlowMw,
            terranoraFlowMw: energySnap.terranoraFlowMw,
            transitVehiclesLive: transitSelection.totalLiveVehicles,
            transitByMode: transitSelection.byMode,
            airStationsLive: airStations.length,
            activeIncidents: emergCached?.value.incidentCount ?? 0,
            activeWarnings: emergCached?.value.warningCount ?? 0,
            planningZonesCount: planningZones.length,
          },
          items,
        };
      },
      () => ({
        mode: "reference",
        source: "pact-globe-reference:qld",
        fetchedAt: safeIsoTimestamp(safeNowMs()),
        staleReason: "request aborted",
        attribution: QLD_ATTRIBUTION.summary,
        license: QLD_LICENSE.summary,
        summary: {
          qld1DemandMw: null,
          qld1PriceAudMwh: null,
          qniFlowMw: null,
          terranoraFlowMw: null,
          transitVehiclesLive: 0,
          transitByMode: { rail: 0, ferry: 0, tram: 0, bus: 0 },
          airStationsLive: 0,
          activeIncidents: 0,
          activeWarnings: 0,
          planningZonesCount: 0,
        },
        items: [],
      }),
    );

  const runWithClientAbort = async <T>(
    signal: AbortSignal | undefined,
    work: () => Promise<T>,
    onAbort: () => T,
  ): Promise<T> => {
    if (!signal) {
      return work();
    }
    if (signal.aborted) {
      return onAbort();
    }
    let onAbortEvent: (() => void) | null = null;
    const abortRace = new Promise<T>((resolve) => {
      onAbortEvent = () => resolve(onAbort());
      signal.addEventListener("abort", onAbortEvent, { once: true });
    });
    try {
      return await Promise.race([work(), abortRace]);
    } finally {
      if (onAbortEvent) {
        signal.removeEventListener("abort", onAbortEvent);
      }
    }
  };

  const handleDemTile = async (
    z: number,
    x: number,
    y: number,
    reqSignal?: AbortSignal,
  ): Promise<DemTileResult> =>
    runWithClientAbort(
      reqSignal,
      async () => {
        const key = `${z}/${x}/${y}`;
        const upstreamUrl = `${TERRARIUM_TILE_BASE_URL}/${z}/${x}/${y}.png`;
        try {
          const cached = await demTileCache.getOrLoad(key, async () => {
            const sharedController = new AbortController();
            const bytes = await fetchBoundedBuffer(
              fetchImpl,
              upstreamUrl,
              MAX_DEM_TILE_BYTES,
              demTileTimeoutMs,
              sharedController.signal,
              { Accept: "image/png, */*", "User-Agent": QLD_HTTP_USER_AGENT },
            );
            if (!isPngSignature(bytes)) {
              throw new Error("Upstream DEM tile payload is not a valid PNG");
            }
            return bytes;
          });
          return { bytes: cached.value, mode: "live" };
        } catch {
          return { bytes: SEA_LEVEL_TERRARIUM_256_PNG, mode: "fallback" };
        }
      },
      () => ({ bytes: SEA_LEVEL_TERRARIUM_256_PNG, mode: "fallback" }),
    );

  const handleDemProfile = async (
    request: DemProfileRequest,
    reqSignal?: AbortSignal,
  ): Promise<DemProfileResponse> =>
    buildDemProfile(
      request,
      (z, x, y) => handleDemTile(z, x, y, reqSignal),
      safeIsoTimestamp(safeNowMs()),
    );

  const handleImageryMetadata = async (
    coords: ImageryMetadataCoords,
    reqSignal?: AbortSignal,
  ): Promise<ImageryMetadataResponse> =>
    runWithClientAbort(
      reqSignal,
      async () => {
        const cacheKey = quantizeSpatialCacheKey("imagery-meta", coords.lat, coords.lon, 0.01);
        const jsonHeaders = { Accept: "application/json, */*", "User-Agent": QLD_HTTP_USER_AGENT };
        try {
          const cached = await imageryMetaCache.getOrLoad(cacheKey, async () => {
            const sharedController = new AbortController();
            let parsed = null;
            try {
              const queryBytes = await fetchBoundedBuffer(
                fetchImpl,
                buildEsriImageryQueryUrl(coords.lat, coords.lon),
                MAX_JSON_STREAM_BYTES,
                imageryMetaTimeoutMs,
                sharedController.signal,
                jsonHeaders,
              );
              parsed = parseEsriImageryMetadataResponse(
                JSON.parse(Buffer.from(queryBytes).toString("utf8")),
              );
            } catch {
              // Fall through to MapServer/identify if primary layer-0 query fails or errors.
              parsed = null;
            }
            if (!parsed || parsed.captureDate === null) {
              try {
                const identifyBytes = await fetchBoundedBuffer(
                  fetchImpl,
                  buildEsriImageryIdentifyUrl(coords.lat, coords.lon),
                  MAX_JSON_STREAM_BYTES,
                  imageryMetaTimeoutMs,
                  sharedController.signal,
                  jsonHeaders,
                );
                const identifyParsed = parseEsriImageryMetadataResponse(
                  JSON.parse(Buffer.from(identifyBytes).toString("utf8")),
                );
                if (identifyParsed && (identifyParsed.captureDate !== null || !parsed)) {
                  parsed = identifyParsed;
                }
              } catch {
                // Keep primary query attributes if identify endpoint fails.
              }
            }
            if (!parsed) {
              throw new Error("Esri World Imagery metadata returned no matching features");
            }
            return { parsed, fetchedAtMs: safeNowMs() };
          });
          return buildLiveImageryMetadata(
            coords.lat,
            coords.lon,
            cached.value.parsed,
            safeIsoTimestamp(cached.value.fetchedAtMs),
          );
        } catch {
          return buildFallbackImageryMetadata(coords.lat, coords.lon, safeIsoTimestamp(safeNowMs()));
        }
      },
      () => buildFallbackImageryMetadata(coords.lat, coords.lon, safeIsoTimestamp(safeNowMs())),
    );

  const handleAuGeology = async (
    query: AuGeologyQuery,
    reqSignal?: AbortSignal,
  ): Promise<AuGeologyResponse> =>
    runWithClientAbort(
      reqSignal,
      async () => {
        try {
          const cached = await auGeologyCache.getOrLoad("ga-geology-provinces", async () => {
            const sharedController = new AbortController();
            const bytes = await fetchBoundedBuffer(
              fetchImpl,
              GA_GEOLOGY_PROVINCES_URL,
              MAX_JSON_STREAM_BYTES,
              gaSubsurfaceTimeoutMs,
              sharedController.signal,
              { Accept: "application/geo+json, application/json, */*", "User-Agent": QLD_HTTP_USER_AGENT },
            );
            const parsed = JSON.parse(Buffer.from(bytes).toString("utf8")) as unknown;
            const merged = mergeLiveGaGeologyGeoJson(parsed, CURATED_AU_GEOLOGY_BASINS);
            if (!merged.enriched) {
              throw new Error("Geoscience Australia provinces returned 0 valid features");
            }
            return { units: merged.units, fetchedAtMs: safeNowMs() };
          });
          return buildAuGeologyResponse(
            cached.value.units,
            query,
            "live",
            safeIsoTimestamp(cached.value.fetchedAtMs),
          );
        } catch {
          return buildAuGeologyResponse(
            CURATED_AU_GEOLOGY_BASINS,
            query,
            "fallback",
            safeIsoTimestamp(safeNowMs()),
          );
        }
      },
      () =>
        buildAuGeologyResponse(
          CURATED_AU_GEOLOGY_BASINS,
          query,
          "fallback",
          safeIsoTimestamp(safeNowMs()),
        ),
    );

  const handleAuAquifers = async (
    query: AuAquifersQuery,
    reqSignal?: AbortSignal,
  ): Promise<AuAquifersResponse> =>
    runWithClientAbort(
      reqSignal,
      async () => {
        try {
          const cached = await auAquifersCache.getOrLoad("ga-bom-aquifers", async () => {
            const sharedController = new AbortController();
            const bytes = await fetchBoundedBuffer(
              fetchImpl,
              GA_GAB_AQUIFERS_URL,
              MAX_JSON_STREAM_BYTES,
              gaSubsurfaceTimeoutMs,
              sharedController.signal,
              { Accept: "application/geo+json, application/json, */*", "User-Agent": QLD_HTTP_USER_AGENT },
            );
            const parsed = JSON.parse(Buffer.from(bytes).toString("utf8")) as unknown;
            const merged = mergeLiveGaAquifersGeoJson(parsed, CURATED_AU_AQUIFERS);
            if (!merged.enriched) {
              throw new Error("Geoscience Australia hydrogeology returned 0 valid features");
            }
            return { units: merged.units, fetchedAtMs: safeNowMs() };
          });
          return buildAuAquifersResponse(
            cached.value.units,
            query,
            "live",
            safeIsoTimestamp(cached.value.fetchedAtMs),
          );
        } catch {
          return buildAuAquifersResponse(
            CURATED_AU_AQUIFERS,
            query,
            "fallback",
            safeIsoTimestamp(safeNowMs()),
          );
        }
      },
      () =>
        buildAuAquifersResponse(
          CURATED_AU_AQUIFERS,
          query,
          "fallback",
          safeIsoTimestamp(safeNowMs()),
        ),
    );

  const handleAuEnergy = async (
    query: AuEnergyQuery,
    reqSignal?: AbortSignal,
  ): Promise<AuEnergyResponse> =>
    runWithClientAbort(
      reqSignal,
      async () => {
        const nowIso = safeIsoTimestamp(safeNowMs());
        const needNem = query.layer === "all" || query.layer === "nem";
        let nemInput: LiveNemDispatchInput | null = null;
        if (needNem) {
          try {
            const cached = await loadNemEnergyDispatch();
            nemInput = {
              mode: cached.mode,
              source: "aemo-nemweb-ner393",
              fetchedAt: safeIsoTimestamp(cached.value.fetchedAtMs),
              staleReason: cached.mode === "degraded" ? (cached.staleReason ?? "stale_cache") : null,
              regions: cached.value.regions,
              interconnectors: cached.value.interconnectors,
            };
          } catch {
            nemInput = {
              mode: "fallback",
              source: "pact-globe-fallback:au-energy-nem",
              fetchedAt: nowIso,
              staleReason: "aemo_nemweb_unavailable",
              regions: [],
              interconnectors: [],
            };
          }
        }
        return buildAuEnergyResponse(query, nemInput, nowIso);
      },
      () => buildAuEnergyResponse(query, null, safeIsoTimestamp(safeNowMs())),
    );

  const handleSolarImagery = async (
    query: SolarImageryManifestQuery,
    reqSignal?: AbortSignal,
  ): Promise<SolarImageryManifestResponse> =>
    runWithClientAbort(
      reqSignal,
      async () => {
        const meta = getSolarImageryChannelMeta(query.channel);
        try {
          const cached = await solarImageryManifestCache.getOrLoad<{
            readonly frames: readonly ParsedSuviFrame[];
            readonly fetchedAtMs: number;
          }>(`suvi:${query.channel}`, async () => {
            const sharedController = new AbortController();
            const bytes = await fetchBoundedBuffer(
              fetchImpl,
              meta.manifestUrl,
              MAX_JSON_STREAM_BYTES,
              solarImageryManifestTimeoutMs,
              sharedController.signal,
              { Accept: "application/json, */*", "User-Agent": QLD_HTTP_USER_AGENT },
            );
            const parsedJson = JSON.parse(Buffer.from(bytes).toString("utf8")) as unknown;
            const frames = parseNoaaSuviManifest(parsedJson, query.channel);
            if (frames.length === 0) {
              throw new Error(`NOAA SUVI ${query.channel} manifest contained 0 valid frames`);
            }
            return { frames, fetchedAtMs: safeNowMs() };
          });
          return buildSolarImageryResponse(
            query.channel,
            cached.value.frames,
            query.count,
            safeIsoTimestamp(cached.value.fetchedAtMs),
          );
        } catch {
          return buildFallbackSolarImageryResponse(query.channel, safeIsoTimestamp(safeNowMs()));
        }
      },
      () => buildFallbackSolarImageryResponse(query.channel, safeIsoTimestamp(safeNowMs())),
    );

  const handleSolarImageryFrame = async (
    query: SolarImageryFrameQuery,
    reqSignal?: AbortSignal,
  ): Promise<SolarImageryFrameResult | null> =>
    runWithClientAbort(
      reqSignal,
      async () => {
        const upstreamUrl = buildSolarImageryUpstreamFrameUrl(query.channel, query.file);
        const cacheKey = `${query.channel}/${query.file}`;
        try {
          const cached = await solarImageryFrameCache.getOrLoad<Uint8Array>(cacheKey, async () => {
            const sharedController = new AbortController();
            const bytes = await fetchBoundedBuffer(
              fetchImpl,
              upstreamUrl,
              MAX_SOLAR_IMAGERY_FRAME_BYTES,
              solarImageryFrameTimeoutMs,
              sharedController.signal,
              { Accept: "image/png, */*", "User-Agent": QLD_HTTP_USER_AGENT },
            );
            if (!isPngSignature(bytes)) {
              throw new Error("NOAA SUVI frame payload is not a valid PNG image");
            }
            return bytes;
          });
          return { bytes: cached.value, mode: "live" };
        } catch {
          return null;
        }
      },
      () => null,
    );

  const physicsClimateTimeoutMs = Math.min(timeoutMs, PHYSICS_CLIMATE_TIMEOUT_MS);
  const physicsCorridorsTimeoutMs = Math.min(timeoutMs, PHYSICS_CORRIDORS_TIMEOUT_MS);

  const handlePhysicsClimate = async (
    lat: number,
    lon: number,
    reqSignal?: AbortSignal,
  ): Promise<LiveClimateSummary | null> =>
    runWithClientAbort(
      reqSignal,
      async () => {
        const qLat = quantizeCoord(lat, 0.25, -90, 90);
        const qLon = quantizeCoord(lon, 0.25, -180, 180);
        const cacheKey = `era5:${qLat.toFixed(2)},${qLon.toFixed(2)}`;
        try {
          const cached = await physicsClimateCache.getOrLoad<LiveClimateSummary>(cacheKey, async () => {
            const sharedController = new AbortController();
            const queryUrl =
              `${OPEN_METEO_ERA5_BASE_URL}?latitude=${qLat.toFixed(2)}&longitude=${qLon.toFixed(2)}` +
              `&start_date=${OPEN_METEO_ERA5_START_DATE}&end_date=${OPEN_METEO_ERA5_END_DATE}` +
              "&daily=temperature_2m_max,wind_gusts_10m_max&wind_speed_unit=ms&timezone=UTC";
            const bytes = await fetchBoundedBuffer(
              fetchImpl,
              queryUrl,
              MAX_JSON_STREAM_BYTES,
              physicsClimateTimeoutMs,
              sharedController.signal,
              { Accept: "application/json", "User-Agent": QLD_HTTP_USER_AGENT },
            );
            const parsedJson = JSON.parse(Buffer.from(bytes).toString("utf8")) as unknown;
            const summary = parseOpenMeteoEra5Climate(parsedJson, qLat);
            if (!summary) {
              throw new Error("Open-Meteo ERA5 payload lacked sufficient daily records");
            }
            return summary;
          });
          return cached.value;
        } catch {
          return null;
        }
      },
      () => null,
    );

  const handlePhysicsCorridors = async (
    lat: number,
    lon: number,
    reqSignal?: AbortSignal,
  ): Promise<{
    readonly electricity: readonly CorridorReference[];
    readonly gas: readonly CorridorReference[];
    readonly provider: string;
  } | null> =>
    runWithClientAbort(
      reqSignal,
      async () => {
        // Geoscience Australia corridors cover Australian region only
        if (lat < -45 || lat > -9 || lon < 111 || lon > 156) {
          return null;
        }
        const qLat = quantizeCoord(lat, 0.5, -45, -9);
        const qLon = quantizeCoord(lon, 0.5, 111, 156);
        const cacheKey = `ga-corridors:${qLat.toFixed(2)},${qLon.toFixed(2)}`;
        try {
          const cached = await physicsCorridorsCache.getOrLoad<{
            readonly electricity: readonly CorridorReference[];
            readonly gas: readonly CorridorReference[];
            readonly provider: string;
          }>(cacheKey, async () => {
            const sharedController = new AbortController();
            const minLon = Math.max(110, qLon - 1.75).toFixed(3);
            const maxLon = Math.min(157, qLon + 1.75).toFixed(3);
            const minLat = Math.max(-46, qLat - 1.75).toFixed(3);
            const maxLat = Math.min(-8, qLat + 1.75).toFixed(3);
            const envelope = encodeURIComponent(`${minLon},${minLat},${maxLon},${maxLat}`);
            const commonParams =
              `where=1%3D1&geometry=${envelope}&geometryType=esriGeometryEnvelope&inSR=4326` +
              "&spatialRel=esriSpatialRelIntersects&outFields=*&outSR=4326&maxAllowableOffset=0.02&resultRecordCount=40&f=geojson";

            const gaHeaders = { Accept: "application/geo+json, application/json", "User-Agent": QLD_HTTP_USER_AGENT };
            const [gasRes, elecRes] = await Promise.allSettled([
              fetchBoundedBuffer(
                fetchImpl,
                `${GA_GAS_PIPELINES_QUERY_URL}?${commonParams}`,
                MAX_JSON_STREAM_BYTES,
                physicsCorridorsTimeoutMs,
                sharedController.signal,
                gaHeaders,
              ).then((b) => parseGaCorridorsGeoJson(JSON.parse(Buffer.from(b).toString("utf8")), "gas", qLat, qLon)),
              fetchBoundedBuffer(
                fetchImpl,
                `${GA_ELECTRICITY_LINES_QUERY_URL}?${commonParams}`,
                MAX_JSON_STREAM_BYTES,
                physicsCorridorsTimeoutMs,
                sharedController.signal,
                gaHeaders,
              ).then((b) =>
                parseGaCorridorsGeoJson(JSON.parse(Buffer.from(b).toString("utf8")), "electricity", qLat, qLon),
              ),
            ]);

            const gas = gasRes.status === "fulfilled" ? gasRes.value : [];
            const electricity = elecRes.status === "fulfilled" ? elecRes.value : [];
            if (gas.length === 0 && electricity.length === 0) {
              throw new Error("GA corridor query returned zero live features");
            }
            const activeProviders: string[] = [];
            if (electricity.length > 0) activeProviders.push("GA Electricity_Infrastructure/MapServer/2");
            if (gas.length > 0) activeProviders.push("GA Oil_Gas_Pipelines/MapServer/1");
            return {
              electricity,
              gas,
              provider: `Geoscience Australia Public ArcGIS REST (${activeProviders.join(" + ")})`,
            };
          });
          return cached.value;
        } catch {
          return null;
        }
      },
      () => null,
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
            const cached = await loadNemEnergyDispatch();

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

    satellites: async (_url, reqSignal) => {
      const fallbackController = new AbortController();
      const effectiveSignal = reqSignal ?? fallbackController.signal;
      return invokeTelemetryAdapter(
        {
          adapterId: "pact-globe:satellites",
          fetch: async () => {
            const nowMs = safeNowMs();
            const nowDate = new Date(nowMs);
            try {
              const cached = await satellitesCache.getOrLoad("gp-curated", async () => {
                const sharedController = new AbortController();
                const gpHeaders = { Accept: "application/json", "User-Agent": QLD_HTTP_USER_AGENT };
                const [stationsRes, weatherRes, popularRes, himawariRes] = await Promise.allSettled([
                  fetchBoundedBuffer(
                    fetchImpl,
                    CELESTRAK_STATIONS_URL,
                    MAX_JSON_STREAM_BYTES,
                    satellitesTimeoutMs,
                    sharedController.signal,
                    gpHeaders,
                  ).then((b) => parseCelesTrakOmmJson(JSON.parse(Buffer.from(b).toString("utf8")), "station")),
                  fetchBoundedBuffer(
                    fetchImpl,
                    CELESTRAK_WEATHER_URL,
                    MAX_JSON_STREAM_BYTES,
                    satellitesTimeoutMs,
                    sharedController.signal,
                    gpHeaders,
                  ).then((b) => parseCelesTrakOmmJson(JSON.parse(Buffer.from(b).toString("utf8")), "weather")),
                  fetchBoundedBuffer(
                    fetchImpl,
                    TLE_API_POPULAR_URL,
                    MAX_JSON_STREAM_BYTES,
                    satellitesTimeoutMs,
                    sharedController.signal,
                    gpHeaders,
                  ).then((b) => parseTleApiJson(JSON.parse(Buffer.from(b).toString("utf8")))),
                  fetchBoundedBuffer(
                    fetchImpl,
                    TLE_API_HIMAWARI9_URL,
                    MAX_JSON_STREAM_BYTES,
                    satellitesTimeoutMs,
                    sharedController.signal,
                    gpHeaders,
                  ).then((b) => parseTleApiJson(JSON.parse(Buffer.from(b).toString("utf8")))),
                ]);

                const celesTrakElements: GpOrbitalElements[] = [
                  ...(stationsRes.status === "fulfilled" ? stationsRes.value : []),
                  ...(weatherRes.status === "fulfilled" ? weatherRes.value : []),
                ];
                const tleApiElements: GpOrbitalElements[] = [
                  ...(popularRes.status === "fulfilled" ? popularRes.value : []),
                  ...(himawariRes.status === "fulfilled" ? himawariRes.value : []),
                ];

                const curated = selectCuratedSatellites(
                  [...celesTrakElements, ...tleApiElements],
                  MAX_LIVE_SATELLITES,
                );
                if (curated.length === 0) {
                  throw new Error("CelesTrak and TLE-API orbital element feeds unavailable");
                }
                const source = celesTrakElements.length > 0 ? "celestrak-gp" : "tle-api-gp";
                return {
                  source,
                  elements: curated,
                  fetchedAtMs: safeNowMs(),
                };
              });

              const items = cached.value.elements.map((el) => propagateSatelliteWithTrack(el, nowDate));
              return {
                mode: cached.mode,
                source: cached.value.source,
                fetchedAt: safeIsoTimestamp(cached.value.fetchedAtMs),
                staleReason: cached.mode === "degraded" ? (cached.staleReason ?? "stale_cache") : null,
                items,
              };
            } catch {
              const items = REFERENCE_GP_SATELLITES.map((el) => propagateSatelliteWithTrack(el, nowDate));
              return {
                mode: "reference",
                source: "pact-globe-orbital-reference",
                fetchedAt: safeIsoTimestamp(nowMs),
                staleReason: "satellites_upstream_unavailable",
                items,
              };
            }
          },
        },
        {},
        effectiveSignal,
      );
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

    solar: async (_url, reqSignal) => {
      const fallbackController = new AbortController();
      const effectiveSignal = reqSignal ?? fallbackController.signal;
      const envelope = await invokeTelemetryAdapter(
        {
          adapterId: "pact-globe:solar",
          fetch: async () => {
            const nowMs = safeNowMs();
            const nowIso = safeIsoTimestamp(nowMs);
            const bodies = computeSolarSystemSnapshot(new Date(nowMs));

            try {
              const cached = await solarWeatherCache.getOrLoad("noaa-swpc-latest", async () => {
                const sharedController = new AbortController();
                const [kpRes, plasmaRes, xrayRes] = await Promise.allSettled([
                  fetchBoundedBuffer(
                    fetchImpl,
                    NOAA_SWPC_KP_URL,
                    MAX_JSON_STREAM_BYTES,
                    solarTimeoutMs,
                    sharedController.signal,
                  ).then((b) => parseNoaaPlanetaryKp(JSON.parse(Buffer.from(b).toString("utf8")))),
                  fetchBoundedBuffer(
                    fetchImpl,
                    NOAA_SWPC_PLASMA_URL,
                    MAX_JSON_STREAM_BYTES,
                    solarTimeoutMs,
                    sharedController.signal,
                  ).then((b) => parseNoaaSolarWindPlasma(JSON.parse(Buffer.from(b).toString("utf8")))),
                  fetchBoundedBuffer(
                    fetchImpl,
                    NOAA_SWPC_XRAYS_URL,
                    MAX_JSON_STREAM_BYTES,
                    solarTimeoutMs,
                    sharedController.signal,
                  ).then((b) => parseNoaaGoesXrays(JSON.parse(Buffer.from(b).toString("utf8")))),
                ]);

                const kp = kpRes.status === "fulfilled" ? kpRes.value : null;
                const plasma = plasmaRes.status === "fulfilled" ? plasmaRes.value : null;
                const xray = xrayRes.status === "fulfilled" ? xrayRes.value : null;

                if (!kp && !plasma && !xray) {
                  throw new Error("NOAA SWPC space-weather feeds unavailable");
                }

                const missing: string[] = [];
                if (!kp) missing.push("kp");
                if (!plasma) missing.push("plasma");
                if (!xray) missing.push("xrays");

                const fetchedAtMs = safeNowMs();
                const kpIndex = kp ? kp.kpIndex : 1.7;
                const solarWindKms = plasma ? plasma.solarWindKms : 380.0;
                const protonDensity = plasma ? plasma.protonDensity : 4.0;
                const xrayFluxWm2 = xray ? xray.xrayFluxWm2 : 2.5e-7;
                const xrayClass = xray ? xray.xrayClass : "B2.5";
                const rScale = xray ? xray.rScale : "R0";

                return {
                  kpIndex,
                  solarWindKms,
                  protonDensity,
                  xrayFluxWm2,
                  xrayClass,
                  stormScale: classifyGeomagneticStormScale(kpIndex),
                  rScale,
                  source: missing.length === 0 ? "noaa-swpc" : "noaa-swpc-partial",
                  partialStaleReason:
                    missing.length > 0 ? `noaa_swpc_${missing.join("_")}_unavailable` : null,
                  fetchedAtMs,
                };
              });

              const isDegraded =
                cached.mode === "degraded" || cached.value.partialStaleReason !== null;
              const staleReason =
                cached.mode === "degraded"
                  ? (cached.staleReason ?? cached.value.partialStaleReason ?? "stale_cache")
                  : cached.value.partialStaleReason;
              const weatherFetchedAt = safeIsoTimestamp(cached.value.fetchedAtMs);
              const weatherSummary: SolarSpaceWeatherSummary = {
                kind: "space-weather",
                id: "noaa-swpc",
                mode: isDegraded ? "degraded" : "live",
                kpIndex: cached.value.kpIndex,
                solarWindKms: cached.value.solarWindKms,
                protonDensity: cached.value.protonDensity,
                xrayFluxWm2: cached.value.xrayFluxWm2,
                xrayClass: cached.value.xrayClass,
                stormScale: cached.value.stormScale,
                rScale: cached.value.rScale,
                fetchedAt: weatherFetchedAt,
                source: cached.value.source,
              };
              return {
                mode: isDegraded ? "degraded" : "live",
                source: cached.value.source,
                fetchedAt: weatherFetchedAt,
                staleReason,
                items: [weatherSummary, ...bodies],
              };
            } catch {
              const refWeather = buildReferenceSpaceWeather(nowIso);
              return {
                mode: "reference",
                source: "pact-globe-solar-reference",
                fetchedAt: nowIso,
                staleReason: "noaa_swpc_unavailable",
                items: [refWeather, ...bodies],
              };
            }
          },
        },
        {},
        effectiveSignal,
      );
      return {
        ...envelope,
        deepSkyTargets: ROMAN_FIRST_LIGHT_TARGETS,
      };
    },

    weatherTile: async (upstreamUrl, reqSignal) => {
      if (reqSignal?.aborted) {
        return null;
      }
      try {
        const cached = await radarTileCache.getOrLoad(upstreamUrl, async () => {
          const sharedController = new AbortController();
          const bytes = await fetchBoundedBuffer(
            fetchImpl,
            upstreamUrl,
            MAX_RADAR_TILE_BYTES,
            radarTileTimeoutMs,
            sharedController.signal,
            { Accept: "image/png, */*", "User-Agent": QLD_HTTP_USER_AGENT },
          );
          // Validate PNG magic signature (89 50 4E 47 0D 0A 1A 0A)
          if (
            bytes.byteLength < 8 ||
            bytes[0] !== 0x89 ||
            bytes[1] !== 0x50 ||
            bytes[2] !== 0x4e ||
            bytes[3] !== 0x47
          ) {
            throw new Error("Radar tile payload is not a valid PNG image");
          }
          return bytes;
        });
        return cached.value;
      } catch {
        return null;
      }
    },

    qld: handleQldSummary,
    "qld/transit": handleQldTransit,
    "qld/air-quality": handleQldAirQuality,
    "qld/emergencies": handleQldEmergencies,
    "qld/planning": handleQldPlanning,
    demTile: handleDemTile,
    demProfile: handleDemProfile,
    imageryMetadata: handleImageryMetadata,
    auGeology: handleAuGeology,
    auAquifers: handleAuAquifers,
    auEnergy: handleAuEnergy,
    solarImagery: handleSolarImagery,
    solarImageryFrame: handleSolarImageryFrame,
    physicsClimate: handlePhysicsClimate,
    physicsCorridors: handlePhysicsCorridors,
  };
}
