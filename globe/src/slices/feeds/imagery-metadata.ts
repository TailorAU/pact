export const IMAGERY_PROVIDER = "Esri World Imagery";
export const IMAGERY_SERVICE_NAME = "World_Imagery";
export const IMAGERY_ATTRIBUTION =
  "Esri, Maxar, Earthstar Geographics, and the GIS User Community";
export const IMAGERY_LICENSE = "Esri World Imagery Public Metadata Service";

const STRICT_NUMBER_RE = /^-?(?:\d+(?:\.\d+)?|\.\d+)$/;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]+/g;
const YYYYMMDD_RE = /^(\d{4})(\d{2})(\d{2})$/;
const ISO_DATE_PREFIX_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s].*)?$/;
const US_SLASH_DATE_RE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;

export interface ImageryMetadataCoords {
  readonly lat: number;
  readonly lon: number;
}

export interface ImageryMetadataResponse {
  readonly mode: "live" | "fallback";
  readonly fetchedAt: string;
  readonly lat: number;
  readonly lon: number;
  readonly provider: string;
  readonly serviceName: string;
  readonly captureDate: string | null;
  readonly resolutionM: number;
  readonly maxZoom: number;
  readonly source: string;
  readonly verified: boolean;
  readonly attribution: string;
}

export interface ParsedEsriImageryAttributes {
  readonly captureDate: string | null;
  readonly resolutionM: number | null;
  readonly maxZoom: number | null;
  readonly source: string | null;
  readonly serviceName: string | null;
}

function normalizeZero(n: number): number {
  return Object.is(n, -0) ? 0 : n;
}

function cleanString(raw: unknown, maxLen: number): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const cleaned = raw.replace(CONTROL_CHARS_RE, " ").replace(/\s+/g, " ").trim();
  if (cleaned.length === 0 || cleaned.toLowerCase() === "null" || cleaned.toLowerCase() === "n/a") {
    return null;
  }
  return cleaned.slice(0, maxLen);
}

function formatValidatedCalendarDate(year: number, month: number, day: number): string | null {
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    year < 1970 ||
    year > 2100 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return null;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  const mm = String(month).padStart(2, "0");
  const dd = String(day).padStart(2, "0");
  return `${year}-${mm}-${dd}`;
}

/**
 * Normalizes Esri SRC_DATE2 values (YYYYMMDD int/string, Unix epoch ms, ISO date,
 * or MM/DD/YYYY) into canonical ISO YYYY-MM-DD. Returns null if missing or invalid;
 * never fabricates a capture date.
 */
export function normalizeEsriCaptureDate(raw: unknown): string | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw <= 0) {
      return null;
    }
    // Check YYYYMMDD integer form (e.g. 20240515)
    if (Number.isInteger(raw) && raw >= 19700101 && raw <= 21001231) {
      const y = Math.floor(raw / 10_000);
      const m = Math.floor((raw % 10_000) / 100);
      const d = raw % 100;
      return formatValidatedCalendarDate(y, m, d);
    }
    // Check Unix epoch milliseconds (1970-01-01 to 2100-12-31)
    if (raw >= 86_400_000 && raw <= 4_133_980_800_000) {
      const dt = new Date(raw);
      return formatValidatedCalendarDate(
        dt.getUTCFullYear(),
        dt.getUTCMonth() + 1,
        dt.getUTCDate(),
      );
    }
    return null;
  }

  if (typeof raw === "string") {
    const trimmed = raw.replace(CONTROL_CHARS_RE, "").trim();
    if (trimmed.length === 0 || trimmed.length > 64) {
      return null;
    }
    const ymd = YYYYMMDD_RE.exec(trimmed);
    if (ymd) {
      return formatValidatedCalendarDate(
        Number.parseInt(ymd[1]!, 10),
        Number.parseInt(ymd[2]!, 10),
        Number.parseInt(ymd[3]!, 10),
      );
    }
    const iso = ISO_DATE_PREFIX_RE.exec(trimmed);
    if (iso) {
      return formatValidatedCalendarDate(
        Number.parseInt(iso[1]!, 10),
        Number.parseInt(iso[2]!, 10),
        Number.parseInt(iso[3]!, 10),
      );
    }
    const slash = US_SLASH_DATE_RE.exec(trimmed);
    if (slash) {
      return formatValidatedCalendarDate(
        Number.parseInt(slash[3]!, 10),
        Number.parseInt(slash[1]!, 10),
        Number.parseInt(slash[2]!, 10),
      );
    }
    if (/^\d{10,13}$/.test(trimmed)) {
      const num = Number(trimmed);
      const ms = trimmed.length === 10 ? num * 1000 : num;
      return normalizeEsriCaptureDate(ms);
    }
    return null;
  }

  return null;
}

/**
 * Strictly validates required lat (-90..90) and lon (-180..180) query parameters.
 */
export function parseImageryMetadataQuery(url: URL): ImageryMetadataCoords {
  const rawLat = url.searchParams.get("lat");
  const rawLon = url.searchParams.get("lon");
  if (rawLat === null || rawLon === null) {
    throw new RangeError("lat and lon query parameters are required");
  }
  const latStr = rawLat.trim();
  const lonStr = rawLon.trim();
  if (!STRICT_NUMBER_RE.test(latStr) || !STRICT_NUMBER_RE.test(lonStr)) {
    throw new RangeError("lat and lon must be finite decimal coordinates");
  }
  const lat = Number(latStr);
  const lon = Number(lonStr);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    throw new RangeError("lat and lon must be finite numbers");
  }
  if (lat < -90 || lat > 90) {
    throw new RangeError("lat must be between -90 and 90");
  }
  if (lon < -180 || lon > 180) {
    throw new RangeError("lon must be between -180 and 180");
  }
  return {
    lat: normalizeZero(Number(lat.toFixed(6))),
    lon: normalizeZero(Number(lon.toFixed(6))),
  };
}

/**
 * Builds the Esri World Imagery MapServer/0 query URL around (lon, lat).
 */
export function buildEsriImageryQueryUrl(lat: number, lon: number): string {
  const params = new URLSearchParams({
    f: "json",
    geometry: `${lon},${lat}`,
    geometryType: "esriGeometryPoint",
    inSR: "4326",
    spatialRel: "esriSpatialRelIntersects",
    outFields: "SRC_DATE,SRC_DATE2,SRC_RES,NICE_NAME,NICE_DESC,SRC_DESC,MinMapLevel,MaxMapLevel",
    returnGeometry: "false",
  });
  return `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/0/query?${params.toString()}`;
}

/**
 * Builds the Esri World Imagery MapServer/identify URL around (lon, lat) across all layers.
 */
export function buildEsriImageryIdentifyUrl(lat: number, lon: number): string {
  const delta = 0.01;
  const west = Math.max(-180, lon - delta);
  const east = Math.min(180, lon + delta);
  const south = Math.max(-90, lat - delta);
  const north = Math.min(90, lat + delta);
  const params = new URLSearchParams({
    f: "json",
    geometry: `${lon},${lat}`,
    geometryType: "esriGeometryPoint",
    sr: "4326",
    layers: "all",
    tolerance: "1",
    mapExtent: `${west},${south},${east},${north}`,
    imageDisplay: "256,256,96",
    returnGeometry: "false",
  });
  return `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/identify?${params.toString()}`;
}

function parsePositiveNumber(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return raw;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed.length > 0 && STRICT_NUMBER_RE.test(trimmed)) {
      const n = Number(trimmed);
      if (Number.isFinite(n) && n > 0) {
        return n;
      }
    }
  }
  return null;
}

function parseZoomLevel(raw: unknown): number | null {
  const n = parsePositiveNumber(raw);
  if (n === null) {
    return null;
  }
  const rounded = Math.round(n);
  if (rounded < 1 || rounded > 22) {
    return null;
  }
  return rounded;
}

function extractAttributeRecords(payload: unknown): Record<string, unknown>[] {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return [];
  }
  const root = payload as Record<string, unknown>;
  if ("error" in root && root["error"]) {
    throw new Error("Esri World Imagery ArcGIS service returned an error payload");
  }
  const out: Record<string, unknown>[] = [];
  const list = Array.isArray(root["features"])
    ? root["features"]
    : Array.isArray(root["results"])
      ? root["results"]
      : [];
  for (const item of list) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      continue;
    }
    const attrs = (item as Record<string, unknown>)["attributes"];
    if (attrs && typeof attrs === "object" && !Array.isArray(attrs)) {
      out.push(attrs as Record<string, unknown>);
    }
  }
  return out;
}

/**
 * Parses an Esri World Imagery ArcGIS REST query or identify JSON response,
 * selecting the highest-resolution feature with valid metadata.
 */
export function parseEsriImageryMetadataResponse(
  payload: unknown,
): ParsedEsriImageryAttributes | null {
  const records = extractAttributeRecords(payload);
  if (records.length === 0) {
    return null;
  }

  let best: ParsedEsriImageryAttributes | null = null;
  let bestScore = Number.NEGATIVE_INFINITY;

  for (const attrs of records) {
    const captureDate = normalizeEsriCaptureDate(
      attrs["SRC_DATE2"] ??
        attrs["SRC_DATE"] ??
        attrs["DATE (YYYYMMDD)"] ??
        attrs["CaptureDate"],
    );
    const resolutionM = parsePositiveNumber(
      attrs["SRC_RES"] ?? attrs["RESOLUTION (M)"] ?? attrs["Resolution"],
    );
    const maxZoom = parseZoomLevel(
      attrs["MAX_ZOOM"] ??
        attrs["MaxZoom"] ??
        attrs["MaxMapLevel"] ??
        attrs["MAX_MAP_LEVEL"] ??
        attrs["MAX_LEVEL"],
    );
    const niceName = cleanString(
      attrs["NICE_NAME"] ?? attrs["NiceName"] ?? attrs["SOURCE"] ?? attrs["Source"],
      120,
    );
    const srcDesc = cleanString(
      attrs["NICE_DESC"] ??
        attrs["SRC_DESC"] ??
        attrs["SourceDesc"] ??
        attrs["SOURCE_INFO"] ??
        attrs["SOURCE"],
      160,
    );
    const source = niceName ?? srcDesc;

    // Prefer records that have a real captureDate, finer resolution (smaller m), and higher maxZoom
    let score = 0;
    if (captureDate !== null) score += 1000;
    if (resolutionM !== null) score += Math.max(0, 500 - Math.min(500, resolutionM * 10));
    if (maxZoom !== null) score += maxZoom * 5;
    if (source !== null) score += 10;

    if (score > bestScore) {
      bestScore = score;
      best = {
        captureDate,
        resolutionM: resolutionM !== null ? Number(resolutionM.toFixed(3)) : null,
        maxZoom,
        source,
        serviceName: niceName ? `${IMAGERY_SERVICE_NAME} (${niceName})` : IMAGERY_SERVICE_NAME,
      };
    }
  }

  return best;
}

/**
 * Builds an honest fallback imagery metadata response (captureDate: null, verified: false).
 */
export function buildFallbackImageryMetadata(
  lat: number,
  lon: number,
  fetchedAt = new Date().toISOString(),
): ImageryMetadataResponse {
  return {
    mode: "fallback",
    fetchedAt,
    lat,
    lon,
    provider: IMAGERY_PROVIDER,
    serviceName: IMAGERY_SERVICE_NAME,
    captureDate: null,
    resolutionM: 0.3,
    maxZoom: 18,
    source: "Esri World Imagery",
    verified: false,
    attribution: IMAGERY_ATTRIBUTION,
  };
}

/**
 * Builds a live imagery metadata response from parsed Esri attributes,
 * never fabricating captureDate if omitted by upstream.
 */
export function buildLiveImageryMetadata(
  lat: number,
  lon: number,
  parsed: ParsedEsriImageryAttributes,
  fetchedAt = new Date().toISOString(),
): ImageryMetadataResponse {
  const hasVerifiedDate = parsed.captureDate !== null;
  return {
    mode: "live",
    fetchedAt,
    lat,
    lon,
    provider: IMAGERY_PROVIDER,
    serviceName: parsed.serviceName ?? IMAGERY_SERVICE_NAME,
    captureDate: parsed.captureDate,
    resolutionM: parsed.resolutionM ?? 0.3,
    maxZoom: parsed.maxZoom ?? 18,
    source: parsed.source ?? IMAGERY_PROVIDER,
    verified: hasVerifiedDate,
    attribution: IMAGERY_ATTRIBUTION,
  };
}
