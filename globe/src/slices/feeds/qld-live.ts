import type { TelemetryEnvelope } from "../../ports/telemetry-adapter.js";
import type {
  EnergyInterconnectorDispatch,
  EnergyRegionDispatch,
} from "./energy-dispatch.js";
import { decodeXmlEntitiesSinglePass } from "./xml-and-orbit-guards.js";

export type QldBbox = readonly [number, number, number, number];

export type QldFeedCategory =
  | "transit"
  | "air-quality"
  | "emergency"
  | "warning"
  | "planning"
  | "energy";

export type QldTransitMode = "rail" | "ferry" | "tram" | "bus";

export interface QldTransitModeCounts {
  readonly rail: number;
  readonly ferry: number;
  readonly tram: number;
  readonly bus: number;
}

export interface QldTransitVehicle {
  readonly id: string;
  readonly qldCategory: "transit";
  readonly vehicleId: string;
  readonly label: string | null;
  readonly routeId: string | null;
  readonly routeShort: string | null;
  readonly mode: QldTransitMode;
  readonly lat: number;
  readonly lon: number;
  readonly bearing: number | null;
  readonly speedMps: number | null;
  readonly timestamp: string | null;
}

export interface QldAirMeasurement {
  readonly name: string;
  readonly value: number | null;
  readonly index: number | null;
  readonly rating: number | null;
  readonly ratingName: string | null;
}

export interface QldAirQualityStation {
  readonly id: string;
  readonly qldCategory: "air-quality";
  readonly name: string;
  readonly region: string;
  readonly lat: number;
  readonly lon: number;
  readonly aqiIndex: number | null;
  readonly aqiRating: number | null;
  readonly aqiCategory: string;
  readonly pm25: number | null;
  readonly pm10: number | null;
  readonly ozone: number | null;
  readonly no2: number | null;
  readonly so2: number | null;
  readonly measuredAt: string | null;
  readonly infoUrl: string | null;
  readonly measurements: readonly QldAirMeasurement[];
}

export interface QldEmergencyItem {
  readonly id: string;
  readonly qldCategory: "emergency" | "warning";
  readonly kind: "incident" | "weather-warning";
  readonly sourceAgency: "QFD" | "BOM";
  readonly title: string;
  readonly level: string;
  readonly summary: string | null;
  readonly lat: number | null;
  readonly lon: number | null;
  readonly updatedAt: string | null;
  readonly infoUrl: string | null;
}

export type QldLngLat = readonly [number, number];
export type QldLinearRing = readonly QldLngLat[];
export type QldPolygonCoords = readonly QldLinearRing[];
export type QldMultiPolygonCoords = readonly QldPolygonCoords[];

export type QldPlanningGeometry =
  | { readonly type: "Polygon"; readonly coordinates: QldPolygonCoords }
  | { readonly type: "MultiPolygon"; readonly coordinates: QldMultiPolygonCoords };

export interface QldPlanningZone {
  readonly id: string;
  readonly qldCategory: "planning";
  readonly zoneType: "SDA" | "PDA";
  readonly name: string;
  readonly status: string;
  readonly lgaName: string | null;
  readonly areaHa: number | null;
  readonly gazettedDate: string | null;
  readonly lat: number;
  readonly lon: number;
  readonly bbox: QldBbox;
  readonly geometry: QldPlanningGeometry;
}

export interface QldPlanningZoneSummary {
  readonly id: string;
  readonly qldCategory: "planning";
  readonly zoneType: "SDA" | "PDA";
  readonly name: string;
  readonly status: string;
  readonly lgaName: string | null;
  readonly areaHa: number | null;
  readonly gazettedDate: string | null;
  readonly lat: number;
  readonly lon: number;
  readonly bbox: QldBbox;
}

export interface QldEnergyMarker {
  readonly id: string;
  readonly qldCategory: "energy";
  readonly kind: "region" | "interconnector" | "generator";
  readonly name: string;
  readonly fuelType: string | null;
  readonly capacityMw: number | null;
  readonly demandMw: number | null;
  readonly priceAudMwh: number | null;
  readonly mwFlow: number | null;
  readonly lat: number;
  readonly lon: number;
}

export interface QldOperationalSummary {
  readonly qld1DemandMw: number | null;
  readonly qld1PriceAudMwh: number | null;
  readonly qniFlowMw: number | null;
  readonly terranoraFlowMw: number | null;
  readonly transitVehiclesLive: number;
  readonly transitByMode: QldTransitModeCounts;
  readonly airStationsLive: number;
  readonly activeIncidents: number;
  readonly activeWarnings: number;
  readonly planningZonesCount: number;
}

export type QldSummaryItem =
  | QldEnergyMarker
  | QldTransitVehicle
  | QldAirQualityStation
  | QldEmergencyItem
  | QldPlanningZoneSummary;

export interface QldFeedEnvelope<T> extends TelemetryEnvelope<T> {
  readonly attribution: string;
  readonly license: string;
  readonly bbox?: QldBbox | null;
  readonly totalLiveVehicles?: number;
  readonly byMode?: QldTransitModeCounts;
  readonly incidentCount?: number;
  readonly warningCount?: number;
  readonly sdaCount?: number;
  readonly pdaCount?: number;
  readonly summary?: QldOperationalSummary;
}

export interface QldTransitSelectionResult {
  readonly totalLiveVehicles: number;
  readonly byMode: QldTransitModeCounts;
  readonly items: readonly QldTransitVehicle[];
}

export const QLD_ATTRIBUTION = {
  summary:
    "Queensland Government (TransLink, DESI, QFD, Spatial Information Queensland), AEMO NEMWEB & Bureau of Meteorology",
  transit: "Queensland Government (TransLink SEQ GTFS-RT)",
  airQuality: "Queensland Government (DESI Air Quality)",
  emergencies: "Queensland Fire Department (QFD) & Australian Bureau of Meteorology (BOM)",
  planning: "Queensland Government (Spatial Information Queensland)",
  energy: "Australian Energy Market Operator (AEMO NEMWEB)",
} as const;

export const QLD_LICENSE = {
  ccByQld: "CC BY 4.0 Queensland Government",
  emergencies: "CC BY 4.0 Queensland Government; BOM Copyright",
  summary: "CC BY 4.0 Queensland Government; AEMO NEMWEB Public Data; BOM Copyright",
  aemo: "AEMO NEMWEB Public Data",
} as const;

export const QLD_FEED_LIMITS = {
  maxProtobufBytes: 2 * 1024 * 1024,
  maxProtobufEntities: 8_000,
  maxXmlBytes: 1 * 1024 * 1024,
  maxTransitItems: 400,
  maxAirStations: 200,
  maxEmergencyItems: 150,
  maxPlanningZones: 200,
  maxPlanningRingPoints: 1_500,
  maxPlanningRingsPerPolygon: 64,
  maxPlanningPolygonsPerMulti: 64,
} as const;

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]+/g;
const HAS_CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;
const UNSAFE_XML_DECL_RE = /<!(?:DOCTYPE|ENTITY)\b/i;
const STRICT_BBOX_NUM_RE = /^-?(?:\d+(?:\.\d+)?|\.\d+)$/;
const DNS_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const IPV4_RE = /^\d+\.\d+\.\d+\.\d+$/;
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: false });

const AQI_RATING_LABELS: Readonly<Record<number, string>> = {
  1: "Very Good",
  2: "Good",
  3: "Fair",
  4: "Poor",
  5: "Very Poor",
};

const CURATED_QLD_GENERATORS = [
  {
    id: "QLD-GEN-GLADSTONE",
    name: "Gladstone Power Station",
    fuelType: "Black Coal",
    capacityMw: 1680,
    lat: -23.8548,
    lon: 151.2194,
  },
  {
    id: "QLD-GEN-STANWELL",
    name: "Stanwell Power Station",
    fuelType: "Black Coal",
    capacityMw: 1460,
    lat: -23.5086,
    lon: 150.3204,
  },
  {
    id: "QLD-GEN-CALLIDE",
    name: "Callide Power Station",
    fuelType: "Black Coal",
    capacityMw: 1510,
    lat: -24.3435,
    lon: 150.6184,
  },
  {
    id: "QLD-GEN-TARONG",
    name: "Tarong Power Station",
    fuelType: "Black Coal",
    capacityMw: 1843,
    lat: -26.7812,
    lon: 151.9144,
  },
  {
    id: "QLD-GEN-MILLMERRAN",
    name: "Millmerran Power Station",
    fuelType: "Black Coal",
    capacityMw: 851,
    lat: -27.9628,
    lon: 151.2782,
  },
  {
    id: "QLD-GEN-KOGAN-CREEK",
    name: "Kogan Creek Power Station",
    fuelType: "Black Coal",
    capacityMw: 750,
    lat: -26.9154,
    lon: 150.7495,
  },
  {
    id: "QLD-GEN-WIVENHOE",
    name: "Wivenhoe Pumped Hydro Power Station",
    fuelType: "Pumped Hydro",
    capacityMw: 570,
    lat: -27.3924,
    lon: 152.6078,
  },
] as const;

const BOM_QLD_REGION_HINTS: readonly {
  readonly re: RegExp;
  readonly lat: number;
  readonly lon: number;
}[] = [
  { re: /\b(?:brisbane|moreton|logan|ipswich|redland|caboolture)\b/i, lat: -27.4698, lon: 153.0251 },
  { re: /\b(?:gold coast|tweed|albert|nerang)\b/i, lat: -28.0167, lon: 153.4 },
  { re: /\b(?:sunshine coast|noosa|maroochy|mary river|gympie)\b/i, lat: -26.65, lon: 153.0667 },
  { re: /\b(?:gladstone|capricornia|rockhampton|fitzroy|boyn[e]?)\b/i, lat: -23.8427, lon: 151.2555 },
  { re: /\b(?:townsville|herbert|burdekin|haughton|ross river|charters towers)\b/i, lat: -19.259, lon: 146.8169 },
  { re: /\b(?:cairns|far north|peninsula|cape york|daintree|tully|mulgrave|barron|cooktown)\b/i, lat: -16.9186, lon: 145.7781 },
  { re: /\b(?:mackay|whitsunday|pioneer|proserpine|bowen)\b/i, lat: -21.1411, lon: 149.186 },
  { re: /\b(?:bundaberg|wide bay|burnett|fraser|hervey bay|k'gari)\b/i, lat: -24.8661, lon: 152.3489 },
  { re: /\b(?:toowoomba|darling downs|condamine|warwick|dalby|goondiwindi|macintyre)\b/i, lat: -27.5598, lon: 151.9507 },
  { re: /\b(?:balonne|maranoa|roma|st george|surat|warrego|charleville)\b/i, lat: -27.2, lon: 148.58 },
  { re: /\b(?:moonie|weir river)\b/i, lat: -27.72, lon: 150.37 },
  { re: /\b(?:mount isa|mt isa|north west|cloncurry|gulf|carpentaria|flinders|normanton|nicholson|leichhardt)\b/i, lat: -20.7256, lon: 139.4927 },
  { re: /\b(?:longreach|central west|thomson|barcoo|cooper|diamantina|georgina|bulloo|paroo|winton)\b/i, lat: -23.4422, lon: 144.2489 },
  { re: /\b(?:torres strait)\b/i, lat: -10.58, lon: 142.22 },
  { re: /\b(?:coral sea|queensland coastal|south east queensland)\b/i, lat: -23.5, lon: 152.0 },
];

function cleanText(raw: string, maxLen: number): string {
  return raw.replace(CONTROL_CHARS_RE, " ").replace(/\s+/g, " ").trim().slice(0, maxLen);
}

function stripTags(raw: string): string {
  return raw.replace(/<[^>]{0,512}>/g, " ");
}

function normalizeZero(n: number): number {
  return Object.is(n, -0) ? 0 : n;
}

function roundCoord(n: number, digits = 5): number {
  return normalizeZero(Number(n.toFixed(digits)));
}

function safeIsoFromMs(ms: number): string | null {
  if (!Number.isFinite(ms)) {
    return null;
  }
  const dt = new Date(ms);
  if (!Number.isFinite(dt.getTime())) {
    return null;
  }
  const year = dt.getUTCFullYear();
  if (year < 1900 || year > 2100) {
    return null;
  }
  return dt.toISOString();
}

function isValidPublicHost(host: string): boolean {
  if (!host || host.length > 253 || host.startsWith(".") || host.endsWith(".") || host.includes("..")) {
    return false;
  }
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.startsWith("[") ||
    IPV4_RE.test(host)
  ) {
    return false;
  }
  const labels = host.split(".");
  return labels.length >= 2 && labels.every((label) => DNS_LABEL_RE.test(label));
}

export function sanitizePublicHttpUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 512 || HAS_CONTROL_CHARS_RE.test(trimmed)) {
    return null;
  }
  const upgraded = trimmed.startsWith("http://reg.bom.gov.au/")
    ? `https://reg.bom.gov.au/${trimmed.slice("http://reg.bom.gov.au/".length)}`
    : trimmed;
  try {
    const parsed = new URL(upgraded);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
      return null;
    }
    if (!isValidPublicHost(parsed.hostname.toLowerCase())) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function assertSafeXmlPayload(xml: string): void {
  if (typeof xml !== "string" || xml.length === 0) {
    throw new Error("Empty XML payload");
  }
  if (Buffer.byteLength(xml, "utf8") > QLD_FEED_LIMITS.maxXmlBytes) {
    throw new Error(`XML payload exceeded ${QLD_FEED_LIMITS.maxXmlBytes} byte limit`);
  }
  if (UNSAFE_XML_DECL_RE.test(xml)) {
    throw new Error("Unsafe XML DOCTYPE/ENTITY declaration rejected");
  }
}

/**
 * Strictly parses `?bbox=west,south,east,north` query parameter (WGS84 degrees).
 * Returns null when omitted; throws RangeError when malformed or inverted.
 */
export function parseStrictBbox(raw: string | null): QldBbox | null {
  if (raw === null) {
    return null;
  }
  if (raw.length === 0 || raw.length > 96 || HAS_CONTROL_CHARS_RE.test(raw)) {
    throw new RangeError("Invalid bbox parameter format");
  }
  const parts = raw.split(",");
  if (parts.length !== 4) {
    throw new RangeError("bbox must specify exactly 4 comma-separated numbers: west,south,east,north");
  }
  const nums: number[] = [];
  for (const part of parts) {
    if (!STRICT_BBOX_NUM_RE.test(part)) {
      throw new RangeError("bbox coordinates must be finite decimal numbers");
    }
    const n = Number(part);
    if (!Number.isFinite(n)) {
      throw new RangeError("bbox coordinates must be finite");
    }
    nums.push(n);
  }
  const [west, south, east, north] = nums as [number, number, number, number];
  if (west < -180 || east > 180 || south < -90 || north > 90 || west >= east || south >= north) {
    throw new RangeError("bbox bounds must satisfy -180 <= west < east <= 180 and -90 <= south < north <= 90");
  }
  return [roundCoord(west, 5), roundCoord(south, 5), roundCoord(east, 5), roundCoord(north, 5)];
}

export function pointInBbox(lat: number, lon: number, bbox: QldBbox): boolean {
  return lon >= bbox[0] && lon <= bbox[2] && lat >= bbox[1] && lat <= bbox[3];
}

export function bboxIntersects(a: QldBbox, b: QldBbox): boolean {
  return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
}

// ---------------------------------------------------------------------------
// 1. TransLink SEQ GTFS-RT Protobuf v2.0 VehiclePositions zero-dep wire decoder
// ---------------------------------------------------------------------------

interface ProtoCursor {
  pos: number;
}

function readVarintBigInt(buf: Uint8Array, cursor: ProtoCursor, end: number): bigint {
  let result = 0n;
  let shift = 0n;
  for (let i = 0; i < 10; i += 1) {
    if (cursor.pos >= end) {
      throw new Error("Truncated protobuf varint");
    }
    const byte = buf[cursor.pos]!;
    cursor.pos += 1;
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return result;
    }
    shift += 7n;
  }
  throw new Error("Overlong protobuf varint");
}

function readVarintNumber(buf: Uint8Array, cursor: ProtoCursor, end: number): number {
  const big = readVarintBigInt(buf, cursor, end);
  if (big > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("Protobuf varint exceeds safe integer range");
  }
  return Number(big);
}

function readLengthDelimitedSlice(
  buf: Uint8Array,
  cursor: ProtoCursor,
  end: number,
): { readonly start: number; readonly end: number } {
  const len = readVarintNumber(buf, cursor, end);
  if (len < 0 || cursor.pos + len > end) {
    throw new Error("Truncated protobuf length-delimited field");
  }
  const start = cursor.pos;
  cursor.pos += len;
  return { start, end: cursor.pos };
}

function skipWireField(buf: Uint8Array, cursor: ProtoCursor, end: number, wireType: number): void {
  if (wireType === 0) {
    readVarintBigInt(buf, cursor, end);
    return;
  }
  if (wireType === 1) {
    if (cursor.pos + 8 > end) {
      throw new Error("Truncated protobuf fixed64");
    }
    cursor.pos += 8;
    return;
  }
  if (wireType === 2) {
    readLengthDelimitedSlice(buf, cursor, end);
    return;
  }
  if (wireType === 5) {
    if (cursor.pos + 4 > end) {
      throw new Error("Truncated protobuf fixed32");
    }
    cursor.pos += 4;
    return;
  }
  throw new Error(`Unsupported protobuf wire type ${wireType}`);
}

function readFloat32LE(view: DataView, cursor: ProtoCursor, end: number): number {
  if (cursor.pos + 4 > end) {
    throw new Error("Truncated protobuf float32");
  }
  const value = view.getFloat32(cursor.pos, true);
  cursor.pos += 4;
  return value;
}

function decodeUtf8Slice(buf: Uint8Array, start: number, end: number, maxLen: number): string {
  const slice = buf.subarray(start, Math.min(end, start + maxLen * 4));
  return cleanText(UTF8_DECODER.decode(slice), maxLen);
}

export function inferQldTransitMode(
  routeId: string | null,
  label: string | null,
  vehicleId: string | null,
): QldTransitMode {
  const rawRoute = (routeId ?? "").trim().toUpperCase();
  const base = rawRoute.split("-")[0] ?? "";
  const upperLabel = (label ?? "").trim().toUpperCase();
  const upperVid = (vehicleId ?? "").trim().toUpperCase();

  if (/^L\d{1,2}$/.test(base) || base.startsWith("GLINK") || upperLabel.includes("TRAM")) {
    return "tram";
  }
  if (
    /^F\d{1,2}$/.test(base) ||
    base === "SMBI" ||
    base.includes("CAT") ||
    base.includes("FERRY") ||
    upperLabel.includes("CITYCAT") ||
    upperLabel.includes("FERRY")
  ) {
    return "ferry";
  }
  if (
    /^[A-Z]{4}$/.test(base) ||
    base === "AIRTRAIN" ||
    base === "RAIL" ||
    upperVid.startsWith("7DBC12428F13E6FACD8FDFD0866122D3_")
  ) {
    return "rail";
  }
  return "bus";
}

function decodeTripRouteId(buf: Uint8Array, start: number, end: number): string | null {
  const cursor: ProtoCursor = { pos: start };
  let routeId: string | null = null;
  while (cursor.pos < end) {
    const tag = readVarintNumber(buf, cursor, end);
    const field = tag >>> 3;
    const wire = tag & 7;
    if (field === 5 && wire === 2) {
      const s = readLengthDelimitedSlice(buf, cursor, end);
      const text = decodeUtf8Slice(buf, s.start, s.end, 64);
      if (text.length > 0) {
        routeId = text;
      }
    } else {
      skipWireField(buf, cursor, end, wire);
    }
  }
  return routeId;
}

function decodeVehicleDescriptor(
  buf: Uint8Array,
  start: number,
  end: number,
): { readonly id: string | null; readonly label: string | null } {
  const cursor: ProtoCursor = { pos: start };
  let id: string | null = null;
  let label: string | null = null;
  while (cursor.pos < end) {
    const tag = readVarintNumber(buf, cursor, end);
    const field = tag >>> 3;
    const wire = tag & 7;
    if (field === 1 && wire === 2) {
      const s = readLengthDelimitedSlice(buf, cursor, end);
      const text = decodeUtf8Slice(buf, s.start, s.end, 96);
      if (text.length > 0) {
        id = text;
      }
    } else if (field === 2 && wire === 2) {
      const s = readLengthDelimitedSlice(buf, cursor, end);
      const text = decodeUtf8Slice(buf, s.start, s.end, 64);
      if (text.length > 0) {
        label = text;
      }
    } else {
      skipWireField(buf, cursor, end, wire);
    }
  }
  return { id, label };
}

function decodePosition(
  buf: Uint8Array,
  view: DataView,
  start: number,
  end: number,
): {
  readonly lat: number | null;
  readonly lon: number | null;
  readonly bearing: number | null;
  readonly speedMps: number | null;
} {
  const cursor: ProtoCursor = { pos: start };
  let lat: number | null = null;
  let lon: number | null = null;
  let bearing: number | null = null;
  let speedMps: number | null = null;

  while (cursor.pos < end) {
    const tag = readVarintNumber(buf, cursor, end);
    const field = tag >>> 3;
    const wire = tag & 7;
    if (field === 1 && wire === 5) {
      lat = readFloat32LE(view, cursor, end);
    } else if (field === 2 && wire === 5) {
      lon = readFloat32LE(view, cursor, end);
    } else if (field === 3 && wire === 5) {
      bearing = readFloat32LE(view, cursor, end);
    } else if (field === 5 && wire === 5) {
      speedMps = readFloat32LE(view, cursor, end);
    } else {
      skipWireField(buf, cursor, end, wire);
    }
  }
  return { lat, lon, bearing, speedMps };
}

function decodeVehiclePositionMessage(
  buf: Uint8Array,
  view: DataView,
  start: number,
  end: number,
  entityId: string,
): QldTransitVehicle | null {
  const cursor: ProtoCursor = { pos: start };
  let routeId: string | null = null;
  let vehicleId: string | null = null;
  let label: string | null = null;
  let lat: number | null = null;
  let lon: number | null = null;
  let bearing: number | null = null;
  let speedMps: number | null = null;
  let timestampSec: number | null = null;

  while (cursor.pos < end) {
    const tag = readVarintNumber(buf, cursor, end);
    const field = tag >>> 3;
    const wire = tag & 7;
    if (field === 1 && wire === 2) {
      const s = readLengthDelimitedSlice(buf, cursor, end);
      routeId = decodeTripRouteId(buf, s.start, s.end);
    } else if (field === 2 && wire === 2) {
      const s = readLengthDelimitedSlice(buf, cursor, end);
      const pos = decodePosition(buf, view, s.start, s.end);
      lat = pos.lat;
      lon = pos.lon;
      bearing = pos.bearing;
      speedMps = pos.speedMps;
    } else if (field === 5 && wire === 0) {
      const rawTs = readVarintBigInt(buf, cursor, end);
      if (rawTs > 0n && rawTs < 4_102_444_800n) {
        timestampSec = Number(rawTs);
      }
    } else if (field === 8 && wire === 2) {
      const s = readLengthDelimitedSlice(buf, cursor, end);
      const desc = decodeVehicleDescriptor(buf, s.start, s.end);
      vehicleId = desc.id;
      label = desc.label;
    } else {
      skipWireField(buf, cursor, end, wire);
    }
  }

  if (
    lat === null ||
    lon === null ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    lat < -90 ||
    lat > 90 ||
    lon < -180 ||
    lon > 180 ||
    (lat === 0 && lon === 0)
  ) {
    return null;
  }

  const resolvedVehicleId = vehicleId ?? (entityId || `veh-${roundCoord(lat, 4)}-${roundCoord(lon, 4)}`);
  const routeShort = routeId ? (routeId.split("-")[0]?.trim() || routeId).slice(0, 24) : null;
  const mode = inferQldTransitMode(routeId, label, resolvedVehicleId);
  const safeBearing =
    bearing !== null && Number.isFinite(bearing) && bearing >= 0 && bearing <= 360
      ? roundCoord(bearing, 1)
      : null;
  const safeSpeed =
    speedMps !== null && Number.isFinite(speedMps) && speedMps >= 0 && speedMps <= 120
      ? roundCoord(speedMps, 2)
      : null;

  return {
    id: `qld-transit:${entityId || resolvedVehicleId}`,
    qldCategory: "transit",
    vehicleId: resolvedVehicleId,
    label,
    routeId,
    routeShort,
    mode,
    lat: roundCoord(lat, 5),
    lon: roundCoord(lon, 5),
    bearing: safeBearing,
    speedMps: safeSpeed,
    timestamp: timestampSec !== null ? safeIsoFromMs(timestampSec * 1000) : null,
  };
}

/**
 * Zero-dependency, strictly bounds-checked GTFS-RT v2.0 VehiclePositions Protobuf decoder.
 */
export function decodeGtfsRtVehiclePositions(bytes: Uint8Array): readonly QldTransitVehicle[] {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    throw new Error("Empty GTFS-RT protobuf payload");
  }
  if (bytes.byteLength > QLD_FEED_LIMITS.maxProtobufBytes) {
    throw new Error(`GTFS-RT payload exceeded ${QLD_FEED_LIMITS.maxProtobufBytes} byte limit`);
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const cursor: ProtoCursor = { pos: 0 };
  const end = bytes.byteLength;
  const seen = new Set<string>();
  const vehicles: QldTransitVehicle[] = [];
  let entityCount = 0;

  while (cursor.pos < end) {
    const tag = readVarintNumber(bytes, cursor, end);
    const field = tag >>> 3;
    const wire = tag & 7;
    if (field === 2 && wire === 2) {
      entityCount += 1;
      if (entityCount > QLD_FEED_LIMITS.maxProtobufEntities) {
        break;
      }
      const entSlice = readLengthDelimitedSlice(bytes, cursor, end);
      const entCursor: ProtoCursor = { pos: entSlice.start };
      let entityId = "";
      let vpSlice: { readonly start: number; readonly end: number } | null = null;
      while (entCursor.pos < entSlice.end) {
        const entTag = readVarintNumber(bytes, entCursor, entSlice.end);
        const entField = entTag >>> 3;
        const entWire = entTag & 7;
        if (entField === 1 && entWire === 2) {
          const idSlice = readLengthDelimitedSlice(bytes, entCursor, entSlice.end);
          entityId = decodeUtf8Slice(bytes, idSlice.start, idSlice.end, 96);
        } else if (entField === 4 && entWire === 2) {
          vpSlice = readLengthDelimitedSlice(bytes, entCursor, entSlice.end);
        } else {
          skipWireField(bytes, entCursor, entSlice.end, entWire);
        }
      }
      if (vpSlice) {
        const parsed = decodeVehiclePositionMessage(bytes, view, vpSlice.start, vpSlice.end, entityId);
        if (parsed && !seen.has(parsed.id)) {
          seen.add(parsed.id);
          vehicles.push(parsed);
        }
      }
    } else {
      skipWireField(bytes, cursor, end, wire);
    }
  }

  return vehicles;
}

/**
 * Filters decoded SEQ transit vehicles by optional bbox and selects up to `limit` vehicles
 * prioritized across rail -> ferry -> tram -> evenly strided bus so every SEQ corridor is covered.
 */
export function selectPrioritizedTransitVehicles(
  allVehicles: readonly QldTransitVehicle[],
  options: { readonly bbox?: QldBbox | null; readonly limit?: number } = {},
): QldTransitSelectionResult {
  const bbox = options.bbox ?? null;
  const limit = Math.max(
    1,
    Math.min(QLD_FEED_LIMITS.maxTransitItems, Math.floor(options.limit ?? QLD_FEED_LIMITS.maxTransitItems)),
  );
  const filtered = bbox ? allVehicles.filter((v) => pointInBbox(v.lat, v.lon, bbox)) : allVehicles;

  const rail: QldTransitVehicle[] = [];
  const ferry: QldTransitVehicle[] = [];
  const tram: QldTransitVehicle[] = [];
  const bus: QldTransitVehicle[] = [];

  for (const v of filtered) {
    if (v.mode === "rail") {
      rail.push(v);
    } else if (v.mode === "ferry") {
      ferry.push(v);
    } else if (v.mode === "tram") {
      tram.push(v);
    } else {
      bus.push(v);
    }
  }

  const out: QldTransitVehicle[] = [];
  for (const bucket of [rail, ferry, tram]) {
    for (const v of bucket) {
      if (out.length >= limit) {
        break;
      }
      out.push(v);
    }
  }

  const busSlots = Math.max(0, limit - out.length);
  if (busSlots > 0 && bus.length > 0) {
    if (bus.length <= busSlots) {
      out.push(...bus);
    } else {
      const stride = bus.length / busSlots;
      for (let i = 0; i < busSlots; i += 1) {
        const picked = bus[Math.floor(i * stride)];
        if (picked) {
          out.push(picked);
        }
      }
    }
  }

  return {
    totalLiveVehicles: filtered.length,
    byMode: {
      rail: rail.length,
      ferry: ferry.length,
      tram: tram.length,
      bus: bus.length,
    },
    items: out,
  };
}

// ---------------------------------------------------------------------------
// 2. QLD DESI Air Quality XML parser (XXE/entity-safe, bounded)
// ---------------------------------------------------------------------------

function extractXmlAttributes(attrSource: string): Record<string, string> {
  const attrs: Record<string, string> = Object.create(null) as Record<string, string>;
  const attrRe = /([A-Za-z_][A-Za-z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  for (const match of attrSource.matchAll(attrRe)) {
    const key = match[1]?.toLowerCase();
    const rawVal = match[2] ?? match[3] ?? "";
    if (key) {
      attrs[key] = cleanText(decodeXmlEntitiesSinglePass(rawVal), 256);
    }
  }
  return attrs;
}

function parseOptionalFinite(raw: string | undefined): number | null {
  if (raw === undefined) {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const n = Number(trimmed);
  return Number.isFinite(n) ? normalizeZero(n) : null;
}

function buildQldMeasuredAtIso(dateStr: string | undefined, hourStr: string | undefined): string | null {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    return null;
  }
  const rawHour = parseOptionalFinite(hourStr);
  if (rawHour === null || !Number.isInteger(rawHour) || rawHour < 0 || rawHour > 24) {
    return `${dateStr}T00:00:00+10:00`;
  }
  const clampedHour = rawHour === 24 ? 0 : rawHour;
  return `${dateStr}T${String(clampedHour).padStart(2, "0")}:00:00+10:00`;
}

function slugifyId(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

/**
 * Parses QLD DESI live Air Quality XML feed with XXE/DOCTYPE blocking and single-pass entity decoding.
 */
export function parseQldDesiAirQualityXml(xml: string): readonly QldAirQualityStation[] {
  assertSafeXmlPayload(xml);

  const stations: QldAirQualityStation[] = [];
  const seen = new Set<string>();
  const regionRe = /<region\b([^>]*)>([\s\S]*?)<\/region>/gi;
  const stationRe = /<station\b([^>]*)>([\s\S]*?)<\/station>/gi;
  const measRe = /<measurement\b([^>]*)(?:\/>|>([\s\S]*?)<\/measurement>)/gi;

  const parseStationMatches = (regionName: string, chunk: string): void => {
    for (const stMatch of chunk.matchAll(stationRe)) {
      if (stations.length >= QLD_FEED_LIMITS.maxAirStations) {
        return;
      }
      const stAttrs = extractXmlAttributes(stMatch[1] ?? "");
      const stBody = stMatch[2] ?? "";
      const name = stAttrs["name"] ?? "";
      const lat = parseOptionalFinite(stAttrs["latitude"]);
      const lon = parseOptionalFinite(stAttrs["longitude"]);
      if (!name || lat === null || lon === null || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
        continue;
      }

      const infoUrl = sanitizePublicHttpUrl(stAttrs["information"]);
      let stationCode = "";
      if (infoUrl) {
        try {
          stationCode = new URL(infoUrl).searchParams.get("station") ?? "";
        } catch {
          stationCode = "";
        }
      }
      const idSlug = slugifyId(stationCode || name);
      const id = `qld-air:${idSlug || String(stations.length + 1)}`;
      if (seen.has(id)) {
        continue;
      }
      seen.add(id);

      const measurements: QldAirMeasurement[] = [];
      let worstRating: number | null = null;
      let worstCategory: string | null = null;
      let maxIndex: number | null = null;
      let pm25: number | null = null;
      let pm10: number | null = null;
      let ozone: number | null = null;
      let no2: number | null = null;
      let so2: number | null = null;

      for (const mMatch of stBody.matchAll(measRe)) {
        const mAttrs = extractXmlAttributes(mMatch[1] ?? "");
        const mName = mAttrs["name"] ?? "";
        if (!mName) {
          continue;
        }
        const mVal = parseOptionalFinite(cleanText(decodeXmlEntitiesSinglePass(mMatch[2] ?? ""), 32));
        const mIndex = parseOptionalFinite(mAttrs["index"]);
        const mRatingRaw = parseOptionalFinite(mAttrs["rating"]);
        const mRating =
          mRatingRaw !== null && Number.isInteger(mRatingRaw) && mRatingRaw >= 1 && mRatingRaw <= 5
            ? mRatingRaw
            : null;
        const mRatingName = mAttrs["rating_name"] || (mRating !== null ? AQI_RATING_LABELS[mRating] ?? null : null);

        measurements.push({
          name: mName,
          value: mVal !== null ? roundCoord(mVal, 3) : null,
          index: mIndex !== null ? roundCoord(mIndex, 1) : null,
          rating: mRating,
          ratingName: mRatingName,
        });

        if (mIndex !== null && (maxIndex === null || mIndex > maxIndex)) {
          maxIndex = roundCoord(mIndex, 1);
        }
        if (mRating !== null && (worstRating === null || mRating > worstRating)) {
          worstRating = mRating;
          worstCategory = mRatingName ?? AQI_RATING_LABELS[mRating] ?? "Unknown";
        }

        const lowerName = mName.toLowerCase();
        if (lowerName.includes("pm2.5")) {
          pm25 = mVal !== null ? roundCoord(mVal, 2) : null;
        } else if (lowerName.includes("pm10")) {
          pm10 = mVal !== null ? roundCoord(mVal, 2) : null;
        } else if (lowerName.includes("ozone")) {
          ozone = mVal !== null ? roundCoord(mVal, 4) : null;
        } else if (lowerName.includes("nitrogen dioxide") || lowerName === "no2") {
          no2 = mVal !== null ? roundCoord(mVal, 4) : null;
        } else if (lowerName.includes("sulfur dioxide") || lowerName.includes("sulphur dioxide") || lowerName === "so2") {
          so2 = mVal !== null ? roundCoord(mVal, 4) : null;
        }
      }

      stations.push({
        id,
        qldCategory: "air-quality",
        name,
        region: regionName || "Queensland",
        lat: roundCoord(lat, 4),
        lon: roundCoord(lon, 4),
        aqiIndex: maxIndex,
        aqiRating: worstRating,
        aqiCategory: worstCategory ?? "Unknown",
        pm25,
        pm10,
        ozone,
        no2,
        so2,
        measuredAt: buildQldMeasuredAtIso(stAttrs["measurementdate"], stAttrs["measurementhour"]),
        infoUrl,
        measurements,
      });
    }
  };

  let matchedRegions = 0;
  for (const regMatch of xml.matchAll(regionRe)) {
    matchedRegions += 1;
    const regAttrs = extractXmlAttributes(regMatch[1] ?? "");
    parseStationMatches(regAttrs["name"] ?? "Queensland", regMatch[2] ?? "");
    if (stations.length >= QLD_FEED_LIMITS.maxAirStations) {
      break;
    }
  }
  if (matchedRegions === 0) {
    parseStationMatches("Queensland", xml);
  }

  return stations;
}

// ---------------------------------------------------------------------------
// 3. QFD Bushfire Alerts Atom/GeoRSS XML & BOM QLD Warnings RSS XML parsers
// ---------------------------------------------------------------------------

function extractTagText(block: string, tagName: string, maxLen: number): string | null {
  const re = new RegExp(`<${tagName}\\b[^>]*>([\\s\\S]*?)<\\/${tagName}>`, "i");
  const match = re.exec(block);
  if (!match || match[1] === undefined) {
    return null;
  }
  let inner = match[1].trim();
  if (inner.startsWith("<![CDATA[") && inner.endsWith("]]>")) {
    inner = inner.slice(9, -3);
  }
  const decoded = decodeXmlEntitiesSinglePass(inner);
  const cleaned = cleanText(stripTags(decoded), maxLen);
  return cleaned.length > 0 ? cleaned : null;
}

function parseGeoRssPointOrPolygon(block: string): { readonly lat: number; readonly lon: number } | null {
  const ptText = extractTagText(block, "georss:point", 64);
  if (ptText) {
    const parts = ptText.split(/\s+/);
    const lat = parseOptionalFinite(parts[0]);
    const lon = parseOptionalFinite(parts[1]);
    if (lat !== null && lon !== null && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) {
      return { lat: roundCoord(lat, 5), lon: roundCoord(lon, 5) };
    }
  }
  const polyText = extractTagText(block, "georss:polygon", 8192);
  if (polyText) {
    const tokens = polyText.split(/\s+/);
    let sumLat = 0;
    let sumLon = 0;
    let count = 0;
    for (let i = 0; i + 1 < tokens.length; i += 2) {
      const lat = parseOptionalFinite(tokens[i]);
      const lon = parseOptionalFinite(tokens[i + 1]);
      if (lat !== null && lon !== null && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) {
        sumLat += lat;
        sumLon += lon;
        count += 1;
      }
    }
    if (count > 0) {
      return { lat: roundCoord(sumLat / count, 5), lon: roundCoord(sumLon / count, 5) };
    }
  }
  return null;
}

function qfdSeverityRank(level: string): number {
  const lower = level.toLowerCase();
  if (lower.includes("emergency")) return 0;
  if (lower.includes("watch")) return 1;
  if (lower.includes("advice")) return 2;
  if (lower.includes("notification")) return 3;
  return 4;
}

/**
 * Parses Queensland Fire Department (QFD) Atom + GeoRSS bushfire alerts XML safely.
 */
export function parseQfdBushfireAtomXml(xml: string): readonly QldEmergencyItem[] {
  assertSafeXmlPayload(xml);

  const items: QldEmergencyItem[] = [];
  const seen = new Set<string>();
  const entryRe = /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi;

  for (const match of xml.matchAll(entryRe)) {
    if (items.length >= QLD_FEED_LIMITS.maxEmergencyItems) {
      break;
    }
    const block = match[1] ?? "";
    const title = extractTagText(block, "title", 220);
    if (!title) {
      continue;
    }
    const rawId = extractTagText(block, "id", 128);
    const catMatch = /<category\b([^>]*)\/?\s*>/i.exec(block);
    const catAttrs = catMatch ? extractXmlAttributes(catMatch[1] ?? "") : {};
    const level = catAttrs["term"] || catAttrs["label"] || "Information";

    const linkMatch = /<link\b([^>]*)\/?\s*>/i.exec(block);
    const linkAttrs = linkMatch ? extractXmlAttributes(linkMatch[1] ?? "") : {};
    const infoUrl = sanitizePublicHttpUrl(linkAttrs["href"]);

    const summary = extractTagText(block, "content", 360) ?? extractTagText(block, "summary", 360);
    const rawUpdated = extractTagText(block, "updated", 64) ?? extractTagText(block, "published", 64);
    const updatedAt = rawUpdated ? safeIsoFromMs(Date.parse(rawUpdated)) : null;
    const point = parseGeoRssPointOrPolygon(block);

    const idKey = rawId ? slugifyId(rawId) : `${slugifyId(title)}-${point ? `${point.lat}-${point.lon}` : items.length}`;
    const id = `qfd:${idKey || String(items.length + 1)}`;
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);

    items.push({
      id,
      qldCategory: "emergency",
      kind: "incident",
      sourceAgency: "QFD",
      title,
      level,
      summary,
      lat: point ? point.lat : null,
      lon: point ? point.lon : null,
      updatedAt,
      infoUrl,
    });
  }

  items.sort((a, b) => {
    const rankDiff = qfdSeverityRank(a.level) - qfdSeverityRank(b.level);
    if (rankDiff !== 0) {
      return rankDiff;
    }
    return (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "");
  });

  return items;
}

function inferBomWarningLevel(title: string): string {
  const lower = title.toLowerCase();
  if (lower.includes("cyclone") || lower.includes("emergency")) return "Severe Warning";
  if (lower.includes("major flood") || lower.includes("severe thunderstorm") || lower.includes("severe weather")) {
    return "Severe Warning";
  }
  if (lower.includes("flood")) return "Flood Warning";
  if (lower.includes("wind") || lower.includes("gale") || lower.includes("marine")) return "Wind / Marine Warning";
  if (lower.includes("fire")) return "Fire Weather Warning";
  return "Weather Warning";
}

function inferBomQldHintCoords(title: string): { readonly lat: number; readonly lon: number } | null {
  for (const hint of BOM_QLD_REGION_HINTS) {
    if (hint.re.test(title)) {
      return { lat: hint.lat, lon: hint.lon };
    }
  }
  return null;
}

/**
 * Parses Bureau of Meteorology Queensland weather warnings RSS XML (`IDZ00056.warnings_qld.xml`).
 */
export function parseBomQldWarningsRssXml(xml: string): readonly QldEmergencyItem[] {
  assertSafeXmlPayload(xml);

  const items: QldEmergencyItem[] = [];
  const seen = new Set<string>();
  const itemRe = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;

  for (const match of xml.matchAll(itemRe)) {
    if (items.length >= QLD_FEED_LIMITS.maxEmergencyItems) {
      break;
    }
    const block = match[1] ?? "";
    const title = extractTagText(block, "title", 220);
    if (!title) {
      continue;
    }
    const rawLink = extractTagText(block, "link", 300);
    const rawGuid = extractTagText(block, "guid", 300);
    const infoUrl = sanitizePublicHttpUrl(rawLink ?? rawGuid);
    const summary = extractTagText(block, "description", 360);
    const rawPubDate = extractTagText(block, "pubDate", 64);
    const updatedAt = rawPubDate ? safeIsoFromMs(Date.parse(rawPubDate)) : null;
    const hint = inferBomQldHintCoords(title);

    const idBase = slugifyId(rawGuid || rawLink || title);
    const id = `bom-qld:${idBase || String(items.length + 1)}`;
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);

    items.push({
      id,
      qldCategory: "warning",
      kind: "weather-warning",
      sourceAgency: "BOM",
      title,
      level: inferBomWarningLevel(title),
      summary,
      lat: hint ? hint.lat : null,
      lon: hint ? hint.lon : null,
      updatedAt,
      infoUrl,
    });
  }

  return items;
}

// ---------------------------------------------------------------------------
// 4. Spatial Information Queensland SDAs & PDAs GeoJSON parser
// ---------------------------------------------------------------------------

interface BboxAccumulator {
  minLon: number;
  minLat: number;
  maxLon: number;
  maxLat: number;
  sumLon: number;
  sumLat: number;
  count: number;
}

function sanitizeRing(rawRing: unknown, acc: BboxAccumulator): QldLinearRing | null {
  if (!Array.isArray(rawRing) || rawRing.length < 4) {
    return null;
  }
  const maxPts = Math.min(rawRing.length, QLD_FEED_LIMITS.maxPlanningRingPoints);
  const ring: QldLngLat[] = [];
  for (let i = 0; i < maxPts; i += 1) {
    const pt = rawRing[i];
    if (!Array.isArray(pt) || typeof pt[0] !== "number" || typeof pt[1] !== "number") {
      continue;
    }
    const lon = pt[0];
    const lat = pt[1];
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || lon < -180 || lon > 180 || lat < -90 || lat > 90) {
      continue;
    }
    const rLon = roundCoord(lon, 5);
    const rLat = roundCoord(lat, 5);
    ring.push([rLon, rLat]);
    if (rLon < acc.minLon) acc.minLon = rLon;
    if (rLon > acc.maxLon) acc.maxLon = rLon;
    if (rLat < acc.minLat) acc.minLat = rLat;
    if (rLat > acc.maxLat) acc.maxLat = rLat;
    acc.sumLon += rLon;
    acc.sumLat += rLat;
    acc.count += 1;
  }
  if (ring.length < 4) {
    return null;
  }
  const first = ring[0]!;
  const last = ring[ring.length - 1]!;
  if (first[0] !== last[0] || first[1] !== last[1]) {
    ring.push([first[0], first[1]]);
  }
  return ring;
}

function sanitizePolygonRings(rawPoly: unknown, acc: BboxAccumulator): QldPolygonCoords | null {
  if (!Array.isArray(rawPoly) || rawPoly.length === 0) {
    return null;
  }
  const rings: QldLinearRing[] = [];
  const maxRings = Math.min(rawPoly.length, QLD_FEED_LIMITS.maxPlanningRingsPerPolygon);
  for (let i = 0; i < maxRings; i += 1) {
    const ring = sanitizeRing(rawPoly[i], acc);
    if (ring) {
      rings.push(ring);
    }
  }
  return rings.length > 0 ? rings : null;
}

function sanitizePlanningGeometry(
  rawGeom: unknown,
): { readonly geometry: QldPlanningGeometry; readonly bbox: QldBbox; readonly lat: number; readonly lon: number } | null {
  if (!rawGeom || typeof rawGeom !== "object" || Array.isArray(rawGeom)) {
    return null;
  }
  const geomObj = rawGeom as Record<string, unknown>;
  const type = geomObj["type"];
  const rawCoords = geomObj["coordinates"];
  const acc: BboxAccumulator = {
    minLon: Number.POSITIVE_INFINITY,
    minLat: Number.POSITIVE_INFINITY,
    maxLon: Number.NEGATIVE_INFINITY,
    maxLat: Number.NEGATIVE_INFINITY,
    sumLon: 0,
    sumLat: 0,
    count: 0,
  };

  let geometry: QldPlanningGeometry | null = null;
  if (type === "Polygon") {
    const rings = sanitizePolygonRings(rawCoords, acc);
    if (rings) {
      geometry = { type: "Polygon", coordinates: rings };
    }
  } else if (type === "MultiPolygon" && Array.isArray(rawCoords)) {
    const polys: QldPolygonCoords[] = [];
    const maxPolys = Math.min(rawCoords.length, QLD_FEED_LIMITS.maxPlanningPolygonsPerMulti);
    for (let i = 0; i < maxPolys; i += 1) {
      const poly = sanitizePolygonRings(rawCoords[i], acc);
      if (poly) {
        polys.push(poly);
      }
    }
    if (polys.length > 0) {
      geometry = { type: "MultiPolygon", coordinates: polys };
    }
  }

  if (!geometry || acc.count === 0) {
    return null;
  }

  return {
    geometry,
    bbox: [
      roundCoord(acc.minLon, 5),
      roundCoord(acc.minLat, 5),
      roundCoord(acc.maxLon, 5),
      roundCoord(acc.maxLat, 5),
    ],
    lat: roundCoord(acc.sumLat / acc.count, 5),
    lon: roundCoord(acc.sumLon / acc.count, 5),
  };
}

function parseGazettedDate(raw: unknown): string | null {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    const iso = safeIsoFromMs(raw);
    return iso ? iso.slice(0, 10) : null;
  }
  if (typeof raw === "string" && raw.trim().length > 0) {
    const iso = safeIsoFromMs(Date.parse(raw.trim()));
    return iso ? iso.slice(0, 10) : null;
  }
  return null;
}

/**
 * Parses Spatial Information Queensland SDA or PDA ArcGIS GeoJSON FeatureCollection payloads.
 */
export function parseQldPlanningGeoJson(
  payload: unknown,
  zoneType: "SDA" | "PDA",
): readonly QldPlanningZone[] {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return [];
  }
  const features = (payload as Record<string, unknown>)["features"];
  if (!Array.isArray(features)) {
    return [];
  }

  const zones: QldPlanningZone[] = [];
  const seen = new Set<string>();

  for (const feat of features) {
    if (zones.length >= QLD_FEED_LIMITS.maxPlanningZones) {
      break;
    }
    if (!feat || typeof feat !== "object" || Array.isArray(feat)) {
      continue;
    }
    const rec = feat as Record<string, unknown>;
    const rawProps = rec["properties"];
    if (!rawProps || typeof rawProps !== "object" || Array.isArray(rawProps)) {
      continue;
    }
    const props = rawProps as Record<string, unknown>;
    const geomInfo = sanitizePlanningGeometry(rec["geometry"]);
    if (!geomInfo) {
      continue;
    }

    const rawName =
      zoneType === "SDA"
        ? (props["sda_name"] ?? props["SDA_NAME"] ?? props["name"])
        : (props["pda_name"] ?? props["PDA_NAME"] ?? props["name"]);
    const name = typeof rawName === "string" ? cleanText(rawName, 160) : "";
    if (!name) {
      continue;
    }

    const rawObjId = props["objectid"] ?? props["OBJECTID"] ?? rec["id"];
    const objIdStr =
      typeof rawObjId === "number" && Number.isFinite(rawObjId)
        ? String(Math.floor(rawObjId))
        : typeof rawObjId === "string" && rawObjId.trim().length > 0
          ? slugifyId(rawObjId)
          : slugifyId(name);
    const id = `qld-${zoneType.toLowerCase()}:${objIdStr}`;
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);

    const rawStatus =
      zoneType === "SDA"
        ? (props["status"] ?? "Gazetted")
        : (props["pda_status"] ?? props["PDA_STATUS"] ?? "Declared");
    const status = typeof rawStatus === "string" && cleanText(rawStatus, 64).length > 0
      ? cleanText(rawStatus, 64)
      : zoneType === "SDA"
        ? "Gazetted"
        : "Declared";

    const rawLga = props["lga_name"] ?? props["LGA_NAME"];
    const lgaName = typeof rawLga === "string" && cleanText(rawLga, 96).length > 0 ? cleanText(rawLga, 96) : null;

    const rawAreaHa = props["sdaareaha"] ?? props["SDAAREAHA"] ?? props["area_ha"];
    const areaHa =
      typeof rawAreaHa === "number" && Number.isFinite(rawAreaHa) && rawAreaHa > 0
        ? roundCoord(rawAreaHa, 1)
        : null;

    const gazettedDate = parseGazettedDate(
      zoneType === "SDA"
        ? (props["gazdate"] ?? props["GAZDATE"])
        : (props["gazetted_date"] ?? props["GAZETTED_DATE"]),
    );

    zones.push({
      id,
      qldCategory: "planning",
      zoneType,
      name,
      status,
      lgaName,
      areaHa,
      gazettedDate,
      lat: geomInfo.lat,
      lon: geomInfo.lon,
      bbox: geomInfo.bbox,
      geometry: geomInfo.geometry,
    });
  }

  return zones;
}

export function filterPlanningZones(
  zones: readonly QldPlanningZone[],
  options: { readonly bbox?: QldBbox | null; readonly zoneType?: "SDA" | "PDA" | null } = {},
): readonly QldPlanningZone[] {
  const bbox = options.bbox ?? null;
  const zoneType = options.zoneType ?? null;
  return zones.filter((z) => {
    if (zoneType !== null && z.zoneType !== zoneType) {
      return false;
    }
    if (bbox !== null && !bboxIntersects(z.bbox, bbox)) {
      return false;
    }
    return true;
  });
}

export function summarizePlanningZone(zone: QldPlanningZone): QldPlanningZoneSummary {
  return {
    id: zone.id,
    qldCategory: "planning",
    zoneType: zone.zoneType,
    name: zone.name,
    status: zone.status,
    lgaName: zone.lgaName,
    areaHa: zone.areaHa,
    gazettedDate: zone.gazettedDate,
    lat: zone.lat,
    lon: zone.lon,
    bbox: zone.bbox,
  };
}

// ---------------------------------------------------------------------------
// 5. QLD1 Energy Summary Builder (reusing AEMO NEMWEB DispatchIS live data)
// ---------------------------------------------------------------------------

export function buildQldEnergySnapshot(
  regions: readonly EnergyRegionDispatch[],
  interconnectors: readonly EnergyInterconnectorDispatch[],
): {
  readonly qld1DemandMw: number | null;
  readonly qld1PriceAudMwh: number | null;
  readonly qniFlowMw: number | null;
  readonly terranoraFlowMw: number | null;
  readonly markers: readonly QldEnergyMarker[];
} {
  const qld1 = regions.find((r) => r.id === "QLD1");
  const qni = interconnectors.find((ic) => ic.id === "NSW1-QLD1");
  const terranora = interconnectors.find((ic) => ic.id === "N-Q-MNSP1");

  const qld1DemandMw = qld1 && Number.isFinite(qld1.demandMw) ? roundCoord(qld1.demandMw, 1) : null;
  const qld1PriceAudMwh = qld1 && Number.isFinite(qld1.rrp) ? roundCoord(qld1.rrp, 2) : null;
  const qniFlowMw = qni && Number.isFinite(qni.mwFlow) ? roundCoord(qni.mwFlow, 1) : null;
  const terranoraFlowMw = terranora && Number.isFinite(terranora.mwFlow) ? roundCoord(terranora.mwFlow, 1) : null;

  const markers: QldEnergyMarker[] = [
    {
      id: "AU-NEM-QLD1",
      qldCategory: "energy",
      kind: "region",
      name: "Queensland Regional Reference Node (QLD1)",
      fuelType: null,
      capacityMw: null,
      demandMw: qld1DemandMw,
      priceAudMwh: qld1PriceAudMwh,
      mwFlow: null,
      lat: -27.4698,
      lon: 153.0251,
    },
    {
      id: "AU-NEM-QNI",
      qldCategory: "energy",
      kind: "interconnector",
      name: "Queensland–NSW Interconnector (QNI / NSW1-QLD1)",
      fuelType: null,
      capacityMw: 1078,
      demandMw: null,
      priceAudMwh: null,
      mwFlow: qniFlowMw,
      lat: -28.75,
      lon: 151.95,
    },
    {
      id: "AU-NEM-TERRANORA",
      qldCategory: "energy",
      kind: "interconnector",
      name: "Terranora Interconnector (N-Q-MNSP1)",
      fuelType: null,
      capacityMw: 107,
      demandMw: null,
      priceAudMwh: null,
      mwFlow: terranoraFlowMw,
      lat: -28.22,
      lon: 153.5,
    },
    ...CURATED_QLD_GENERATORS.map((gen) => ({
      id: gen.id,
      qldCategory: "energy" as const,
      kind: "generator" as const,
      name: gen.name,
      fuelType: gen.fuelType,
      capacityMw: gen.capacityMw,
      demandMw: null,
      priceAudMwh: null,
      mwFlow: null,
      lat: gen.lat,
      lon: gen.lon,
    })),
  ];

  return {
    qld1DemandMw,
    qld1PriceAudMwh,
    qniFlowMw,
    terranoraFlowMw,
    markers,
  };
}
