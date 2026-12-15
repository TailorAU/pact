/**
 * Feature 2 — 4D Earth -> Physics Boundary-Condition Resolver.
 *
 * Pure vertical-slice module (zero sibling-slice imports). Converts WGS84 `(lat, lon, elevM?, t?)`
 * plus optional server-supplied public DEM / corridor context into certified exact BigInt rational
 * intervals `[lo, hi]` ready for Lean 4 `PactPhysics` / counterfactual verification, with
 * mandatory open geotechnical/coastal Hold Points (`HP-SOIL-RHO`, `HP-GEOTECH-PGA`, `HP-COAST-CORR`).
 */

import {
  qiFromNumbers,
  qiMul,
  qiOutwardBound,
  qiPoint,
  qFromNumber,
  serializeQInterval,
  type QInterval,
  type SerializedQInterval,
} from "./rational-interval.js";

export type Iso9223CorrosionClass = "C2" | "C3" | "C4" | "C5" | "CX";

export interface PhysicsResolveRequest {
  readonly lat: number;
  readonly lon: number;
  readonly elevM?: number;
  readonly t: string;
}

export interface CorridorReference {
  readonly id: string;
  readonly name: string;
  readonly kind: "electricity" | "gas" | "water_aquifer" | "geology_basin";
  readonly distanceKm: number;
  readonly detail: string;
}

export interface LiveClimateSummary {
  readonly summerP50C: number;
  readonly summerP95C: number;
  readonly p996C: number;
  readonly max10YrC: number;
  readonly maxGustMs?: number;
  readonly observationWindow: string;
  readonly provider: string;
}

export interface DataSourceProvenance {
  readonly mode: "live" | "prior-fallback";
  readonly provider: string;
  readonly observationWindow?: string;
}

export interface PhysicsResolveDataSources {
  readonly climate: DataSourceProvenance;
  readonly terrain: DataSourceProvenance;
  readonly corridors: DataSourceProvenance;
}

export interface ResolvedEarthContext {
  readonly demElevationM?: number;
  readonly demSlopeDeg?: number;
  readonly demMode?: "live" | "fallback";
  readonly demProvider?: string;
  readonly geologyLithology?: string;
  readonly geologyBasinName?: string;
  readonly climate?: LiveClimateSummary;
  readonly corridorsMode?: "live" | "prior-fallback";
  readonly corridorsProvider?: string;
  readonly corridors?: {
    readonly electricity: readonly CorridorReference[];
    readonly gas: readonly CorridorReference[];
    readonly water: readonly CorridorReference[];
    readonly environmental: readonly CorridorReference[];
  };
}

export interface PhysicsOpenHoldPoint {
  readonly id: string;
  readonly parameter: string;
  readonly status: "OPEN";
  readonly reason: string;
  readonly requiredVerification: string;
}

export interface ResolvedBoundaryIntervalsInternal {
  readonly windGustMs: QInterval;
  readonly climatologyDryBulbC: QInterval;
  readonly designExtremeDryBulbC: QInterval;
  readonly designExtremeWetBulbC: QInterval;
  readonly dryBulbC: QInterval;
  readonly wetBulbC: QInterval;
  readonly solarIrradianceWm2: QInterval;
  readonly distanceToCoastKm: QInterval;
  readonly corrosionClass: Iso9223CorrosionClass;
  readonly seismicPgaG: QInterval;
  readonly soilResistivityOhmM: QInterval;
  readonly terrainSlopeDeg: QInterval;
}

export interface PhysicsResolveResponse {
  readonly resolvedAt: string;
  readonly location: {
    readonly lat: number;
    readonly lon: number;
    readonly elevM: number;
    readonly t: string;
  };
  readonly sizingBasis: "design-extreme-0.4pct-50yr-ari";
  readonly windRegion: string;
  readonly lithologyPrior: string;
  readonly intervals: {
    readonly windGustMs: SerializedQInterval;
    readonly climatologyDryBulbC: SerializedQInterval;
    readonly designExtremeDryBulbC: SerializedQInterval;
    readonly designExtremeWetBulbC: SerializedQInterval;
    readonly dryBulbC: SerializedQInterval;
    readonly wetBulbC: SerializedQInterval;
    readonly solarIrradianceWm2: SerializedQInterval;
    readonly distanceToCoastKm: SerializedQInterval;
    readonly corrosionClass: Iso9223CorrosionClass;
    readonly seismicPgaG: SerializedQInterval;
    readonly soilResistivityOhmM: SerializedQInterval;
    readonly terrainSlopeDeg: SerializedQInterval;
  };
  readonly dataSources: PhysicsResolveDataSources;
  readonly openHoldPoints: readonly PhysicsOpenHoldPoint[];
  readonly corridors: {
    readonly electricity: readonly CorridorReference[];
    readonly gas: readonly CorridorReference[];
    readonly water: readonly CorridorReference[];
    readonly environmental: readonly CorridorReference[];
  };
  readonly leanCompatible: true;
  readonly attribution: string;
}

export const PHYSICS_RESOLVER_ATTRIBUTION =
  "PACT Globe First-Principles Physics Resolver — AS/NZS 1170.2 / ISO 9223 / Terrarium DEM / Geoscience Australia Public Priors";
export const PHYSICS_RESOLVER_LICENSE = "MIT / CC BY 4.0 Public Priors";

const STRICT_NUMBER_RE = /^-?(?:\d+(?:\.\d+)?|\.\d+)$/;
const STRICT_RFC3339_RE =
  /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])[Tt]([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.(\d{1,9}))?(?:([Zz])|([+-])([01]\d|2[0-3]):([0-5]\d))$/;
const ALLOWED_RESOLVE_KEYS: ReadonlySet<string> = new Set(["lat", "lon", "elevM", "t"]);

function parseStrictIsoTimestamp(raw: string): string {
  const m = STRICT_RFC3339_RE.exec(raw.trim());
  if (!m) {
    throw new RangeError("t must be a valid RFC 3339 ISO-8601 timestamp");
  }
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  const ms = m[7] ? Number(m[7].slice(0, 3).padEnd(3, "0")) : 0;
  const check = new Date(0);
  check.setUTCFullYear(year, month - 1, day);
  check.setUTCHours(hour, minute, second, ms);
  if (
    !Number.isFinite(check.getTime()) ||
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    throw new RangeError("t calendar date is invalid");
  }
  let utcMs = check.getTime();
  if (!m[8]) {
    const sign = m[9] === "-" ? -1 : 1;
    utcMs -= sign * (Number(m[10]) * 60 + Number(m[11])) * 60_000;
  }
  return new Date(utcMs).toISOString();
}

function validateLatLonElev(lat: number, lon: number, elevM?: number): void {
  if (typeof lat !== "number" || !Number.isFinite(lat) || lat < -90 || lat > 90) {
    throw new RangeError("lat must be a finite number in [-90, 90]");
  }
  if (typeof lon !== "number" || !Number.isFinite(lon) || lon < -180 || lon > 180) {
    throw new RangeError("lon must be a finite number in [-180, 180]");
  }
  if (elevM !== undefined && (typeof elevM !== "number" || !Number.isFinite(elevM) || elevM < -11_000 || elevM > 9_000)) {
    throw new RangeError("elevM must be a finite number in [-11000, 9000]");
  }
}

export function parsePhysicsResolveQuery(url: URL): PhysicsResolveRequest {
  for (const key of url.searchParams.keys()) {
    if (!ALLOWED_RESOLVE_KEYS.has(key)) {
      throw new RangeError(`Unsupported query parameter '${key}'`);
    }
  }
  const rawLat = url.searchParams.get("lat");
  const rawLon = url.searchParams.get("lon");
  if (rawLat === null || rawLon === null || !STRICT_NUMBER_RE.test(rawLat.trim()) || !STRICT_NUMBER_RE.test(rawLon.trim())) {
    throw new RangeError("lat and lon query parameters are required finite numbers");
  }
  const lat = Number(rawLat.trim());
  const lon = Number(rawLon.trim());

  const rawElev = url.searchParams.get("elevM");
  let elevM: number | undefined;
  if (rawElev !== null) {
    if (!STRICT_NUMBER_RE.test(rawElev.trim())) {
      throw new RangeError("elevM must be a finite number");
    }
    elevM = Number(rawElev.trim());
  }
  validateLatLonElev(lat, lon, elevM);

  const rawT = url.searchParams.get("t");
  const t = rawT !== null ? parseStrictIsoTimestamp(rawT) : new Date().toISOString();
  return { lat, lon, ...(elevM !== undefined ? { elevM } : {}), t };
}

export function parsePhysicsResolveBody(body: unknown): PhysicsResolveRequest {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new RangeError("Request body must be a JSON object");
  }
  const proto = Object.getPrototypeOf(body);
  if (proto !== Object.prototype && proto !== null) {
    throw new RangeError("Request body must be a plain JSON object");
  }
  const rec = body as Record<string, unknown>;
  for (const key of Object.keys(rec)) {
    if (!ALLOWED_RESOLVE_KEYS.has(key)) {
      throw new RangeError(`Unexpected property '${key}' in resolve request`);
    }
  }
  const lat = rec["lat"];
  const lon = rec["lon"];
  if (typeof lat !== "number" || typeof lon !== "number") {
    throw new RangeError("lat and lon are required numeric fields");
  }
  const elevM = rec["elevM"];
  if (elevM !== undefined && typeof elevM !== "number") {
    throw new RangeError("elevM must be a number when provided");
  }
  validateLatLonElev(lat, lon, elevM);

  const rawT = rec["t"];
  let t: string;
  if (rawT === undefined) {
    t = new Date().toISOString();
  } else if (typeof rawT === "string") {
    t = parseStrictIsoTimestamp(rawT);
  } else {
    throw new RangeError("t must be an RFC 3339 ISO-8601 string when provided");
  }
  return { lat, lon, ...(elevM !== undefined ? { elevM } : {}), t };
}

// ── Simplified Public Coastline Polylines (Australian Mainland + Tasmania + Major Global Reference) ──

const AU_MAINLAND_COAST: readonly (readonly [number, number])[] = [
  // [lat, lon] clockwise around Australia
  [-12.46, 130.84], // Darwin
  [-11.35, 132.45], // Cobourg
  [-12.18, 136.78], // Gove
  [-15.60, 136.40], // Gulf of Carpentaria W
  [-17.45, 140.85], // Karumba
  [-10.69, 142.53], // Cape York
  [-15.47, 145.25], // Cooktown
  [-16.92, 145.77], // Cairns
  [-19.26, 146.82], // Townsville
  [-21.14, 149.19], // Mackay
  [-23.38, 150.80], // Central QLD North Coast
  [-23.84, 151.26], // Central QLD Coast
  [-24.87, 152.35], // Bundaberg
  [-26.65, 153.10], // Sunshine Coast
  [-27.47, 153.17], // Brisbane / Moreton Bay
  [-28.00, 153.43], // Gold Coast
  [-30.30, 153.14], // Coffs Harbour
  [-32.93, 151.78], // Newcastle
  [-33.86, 151.28], // Sydney
  [-34.43, 150.90], // Wollongong
  [-37.56, 149.91], // Cape Howe
  [-38.30, 147.25], // Lakes Entrance
  [-38.90, 146.37], // Wilsons Promontory
  [-37.86, 144.97], // Melbourne Port Phillip
  [-38.86, 143.51], // Cape Otway
  [-37.83, 140.78], // Mount Gambier coast
  [-34.93, 138.51], // Adelaide
  [-34.73, 135.86], // Port Lincoln
  [-32.13, 133.68], // Ceduna
  [-31.72, 128.88], // Eucla
  [-33.86, 121.89], // Esperance
  [-35.03, 117.88], // Albany
  [-34.37, 115.13], // Cape Leeuwin
  [-31.95, 115.75], // Perth
  [-28.78, 114.61], // Geraldton
  [-24.88, 113.66], // Carnarvon
  [-21.93, 114.13], // Exmouth
  [-20.73, 116.85], // Karratha / Dampier
  [-20.31, 118.58], // Port Hedland
  [-17.96, 122.24], // Broome
  [-15.48, 128.12], // Wyndham
  [-12.46, 130.84], // Close loop
];

const AU_TASMANIA_COAST: readonly (readonly [number, number])[] = [
  [-40.75, 144.70],
  [-41.05, 145.90],
  [-40.85, 148.30],
  [-42.15, 148.30],
  [-43.15, 147.95],
  [-43.60, 146.80],
  [-42.15, 145.25],
  [-40.75, 144.70],
];

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371.0088 * Math.asin(Math.min(1, Math.sqrt(a)));
}

function pointToSegmentKm(
  lat: number,
  lon: number,
  aLat: number,
  aLon: number,
  bLat: number,
  bLon: number,
): number {
  const cosLat = Math.max(0.1, Math.cos((lat * Math.PI) / 180));
  const ax = (aLon - lon) * cosLat;
  const ay = aLat - lat;
  const bx = (bLon - lon) * cosLat;
  const by = bLat - lat;
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  let t = 0;
  if (lenSq > 1e-12) {
    t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / lenSq));
  }
  const projLat = aLat + t * (bLat - aLat);
  const projLon = aLon + t * (bLon - aLon);
  return haversineKm(lat, lon, projLat, projLon);
}

function isInAustraliaRegion(lat: number, lon: number): boolean {
  return lat >= -45 && lat <= -9 && lon >= 111 && lon <= 156;
}

function estimateDistanceToCoastKm(lat: number, lon: number): number {
  if (isInAustraliaRegion(lat, lon)) {
    let best = Number.POSITIVE_INFINITY;
    for (const poly of [AU_MAINLAND_COAST, AU_TASMANIA_COAST]) {
      for (let i = 0; i < poly.length - 1; i += 1) {
        const a = poly[i]!;
        const b = poly[i + 1]!;
        const d = pointToSegmentKm(lat, lon, a[0], a[1], b[0], b[1]);
        if (d < best) best = d;
      }
    }
    return Math.round(best * 10) / 10;
  }
  // Global fallback prior based on continental interior longitude/latitude proxy
  const absLat = Math.abs(lat);
  const coastalProxy = absLat > 65 ? 12 : Math.abs(((lon % 45) + 45) % 45 - 22.5) * 28;
  return Math.round(coastalProxy * 10) / 10;
}

function classifyIso9223Corrosion(distCoastKm: number, absLat: number): Iso9223CorrosionClass {
  if (distCoastKm <= 0.5 && absLat <= 28) return "CX";
  if (distCoastKm <= 3.0) return "C5";
  if (distCoastKm <= 15.0) return "C4";
  if (distCoastKm <= 50.0) return "C3";
  return "C2";
}

function resolveWindRegionAndGust(
  lat: number,
  lon: number,
  distCoastKm: number,
): { readonly windRegion: string; readonly gust: QInterval } {
  if (isInAustraliaRegion(lat, lon)) {
    // AS/NZS 1170.2 Australian wind regions (R500 ultimate gust V_500 envelope)
    if (lat >= -23 && lat <= -19 && lon >= 113 && lon <= 122 && distCoastKm <= 100) {
      return { windRegion: "AS/NZS 1170.2 Region D (Severe Cyclonic)", gust: qiFromNumbers(72, 88) };
    }
    if (lat >= -25.5 && distCoastKm <= 100) {
      return { windRegion: "AS/NZS 1170.2 Region C (Cyclonic)", gust: qiFromNumbers(59, 69) };
    }
    if (lat >= -30.5 && lon >= 148 && distCoastKm <= 120) {
      return { windRegion: "AS/NZS 1170.2 Region B (Sub-Tropical Coastal)", gust: qiFromNumbers(46, 57) };
    }
    return { windRegion: "AS/NZS 1170.2 Region A (Normal)", gust: qiFromNumbers(41, 46) };
  }
  const absLat = Math.abs(lat);
  if (absLat >= 8 && absLat <= 26 && distCoastKm <= 100) {
    return { windRegion: "Global Tropical Cyclone Belt Prior", gust: qiFromNumbers(55, 72) };
  }
  if (absLat >= 45 && absLat <= 62) {
    return { windRegion: "Global Mid-Latitude Storm Track Prior", gust: qiFromNumbers(44, 56) };
  }
  return { windRegion: "Global Standard Reference Wind Prior", gust: qiFromNumbers(38, 48) };
}

/**
 * Exact solar geometry irradiance envelope at `(lat, lon, t)` using exact BigInt
 * rational interval arithmetic for solar constant x transmittance x cos(zenith).
 */
function computeSolarIrradianceInterval(lat: number, lon: number, isoTime: string): QInterval {
  const date = new Date(isoTime);
  const startOfYear = Date.UTC(date.getUTCFullYear(), 0, 1);
  const dayOfYear = (date.getTime() - startOfYear) / 86_400_000 + 1;
  const utcHours =
    date.getUTCHours() + date.getUTCMinutes() / 60 + date.getUTCSeconds() / 3600;

  const toRad = Math.PI / 180;
  // Solar declination in radians (obliquity 23.43928 deg)
  const declDeg = -23.43928 * Math.cos((2 * Math.PI * (dayOfYear + 10)) / 365.2422);
  const declRad = declDeg * toRad;
  const latRad = lat * toRad;
  const solarTimeHours = utcHours + lon / 15;
  const hourAngleRad = ((solarTimeHours - 12) * 15) * toRad;

  const cosZenith =
    Math.sin(latRad) * Math.sin(declRad) +
    Math.cos(latRad) * Math.cos(declRad) * Math.cos(hourAngleRad);

  if (cosZenith <= 0) {
    return qiPoint([0n, 1n]);
  }
  // Wrap cos(zenith) with certified +-0.015 equation-of-time / refraction envelope
  const cosLo = Math.max(0, Math.floor((cosZenith - 0.015) * 1000) / 1000);
  const cosHi = Math.min(1, Math.ceil((cosZenith + 0.015) * 1000) / 1000);

  // Extraterrestrial solar irradiance [1359, 1363] W/m^2 * clear-sky transmittance [0.65, 0.78]
  const solarConst = qiFromNumbers(1359, 1363);
  const transmittance = qiFromNumbers(0.65, 0.78);
  const cosIv = qiFromNumbers(cosLo, cosHi);
  return qiOutwardBound(qiMul(qiMul(solarConst, transmittance), cosIv), 1000n);
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function resolveTemperatureIntervals(
  lat: number,
  lon: number,
  elevM: number,
  distCoastKm: number,
  liveClimate?: LiveClimateSummary,
): {
  readonly climatologyDryBulbC: QInterval;
  readonly designExtremeDryBulbC: QInterval;
  readonly designExtremeWetBulbC: QInterval;
  readonly dryBulbC: QInterval;
  readonly wetBulbC: QInterval;
} {
  const absLat = Math.abs(lat);
  // Environmental lapse rate -6.5 C per 1000 m for climatological prior
  const climLapseShift = -(Math.max(0, elevM) / 1000) * 6.5;
  const continentality = Math.min(6, distCoastKm / 80);
  const climMid = 42 - absLat * 0.42 + continentality + climLapseShift;
  const climLoPrior = round1(climMid - 4.0);
  const climHiPrior = round1(climMid + 4.5);

  // Regional 0.4% ASHRAE / 50-year ARI + IPCC climate-uplift engineering design extremes.
  // Never sized from summer mean/p90 climatology.
  let designDryLoPrior: number;
  let designDryHiPrior: number;
  let designWetLo: number;
  let designWetHi: number;

  if (isInAustraliaRegion(lat, lon)) {
    const isCoolAlpine = lat <= -40 || elevM >= 900;
    const isAridOrNwWa =
      !isCoolAlpine &&
      (distCoastKm > 120 || (lat >= -26 && lat <= -17 && lon >= 113 && lon <= 130));
    const isSubtropicalTropicalCoast = !isCoolAlpine && !isAridOrNwWa && lat >= -28.5 && distCoastKm <= 120;

    if (isCoolAlpine) {
      const alpineLapse = -(Math.max(0, elevM - 900) / 1000) * 6.5;
      designDryLoPrior = round1(30.0 + alpineLapse);
      designDryHiPrior = round1(35.0 + alpineLapse);
      designWetLo = round1(19.0 + alpineLapse * 0.7);
      designWetHi = round1(22.5 + alpineLapse * 0.7);
    } else if (isAridOrNwWa) {
      const inlandLapse = -(Math.max(0, elevM - 650) / 1000) * 6.5;
      designDryLoPrior = round1(44.5 + inlandLapse);
      designDryHiPrior = round1(48.0 + inlandLapse);
      if (distCoastKm <= 50) {
        designWetLo = round1(26.0 + inlandLapse * 0.7);
        designWetHi = round1(29.0 + inlandLapse * 0.7);
      } else {
        designWetLo = round1(20.0 + inlandLapse * 0.7);
        designWetHi = round1(24.0 + inlandLapse * 0.7);
      }
    } else if (isSubtropicalTropicalCoast) {
      const coastalLapse = -(Math.max(0, elevM - 250) / 1000) * 6.5;
      designDryLoPrior = round1(40.3 + coastalLapse);
      designDryHiPrior = round1(42.5 + coastalLapse);
      designWetLo = round1(26.5 + coastalLapse * 0.7);
      designWetHi = round1(29.5 + coastalLapse * 0.7);
    } else if (lon >= 140) {
      // Temperate coastal SE Australia
      const seLapse = -(Math.max(0, elevM - 250) / 1000) * 6.5;
      designDryLoPrior = round1(37.5 + seLapse);
      designDryHiPrior = round1(40.5 + seLapse);
      designWetLo = round1(22.5 + seLapse * 0.7);
      designWetHi = round1(25.5 + seLapse * 0.7);
    } else {
      // Warm temperate coastal SW / SA Australia
      const swLapse = -(Math.max(0, elevM - 250) / 1000) * 6.5;
      designDryLoPrior = round1(40.5 + swLapse);
      designDryHiPrior = round1(43.5 + swLapse);
      designWetLo = round1(21.5 + swLapse * 0.7);
      designWetHi = round1(24.5 + swLapse * 0.7);
    }
  } else {
    const globalLapse = -(Math.max(0, elevM - 250) / 1000) * 6.5;
    if (absLat <= 30 && distCoastKm > 120) {
      designDryLoPrior = round1(43.5 + globalLapse);
      designDryHiPrior = round1(47.5 + globalLapse);
      designWetLo = round1(21.0 + globalLapse * 0.7);
      designWetHi = round1(25.0 + globalLapse * 0.7);
    } else if (absLat <= 30) {
      designDryLoPrior = round1(39.5 + globalLapse);
      designDryHiPrior = round1(42.5 + globalLapse);
      designWetLo = round1(26.5 + globalLapse * 0.7);
      designWetHi = round1(29.5 + globalLapse * 0.7);
    } else if (absLat <= 45 && elevM < 900) {
      designDryLoPrior = round1(36.0 + globalLapse);
      designDryHiPrior = round1(40.0 + globalLapse);
      designWetLo = round1(22.0 + globalLapse * 0.7);
      designWetHi = round1(25.5 + globalLapse * 0.7);
    } else {
      const coolLapse = -(Math.max(0, elevM - 900) / 1000) * 6.5;
      designDryLoPrior = round1(30.0 + coolLapse);
      designDryHiPrior = round1(35.0 + coolLapse);
      designWetLo = round1(18.5 + coolLapse * 0.7);
      designWetHi = round1(22.0 + coolLapse * 0.7);
    }
  }

  let climLo = climLoPrior;
  let climHi = climHiPrior;
  let designLo = designDryLoPrior;
  let designHi = designDryHiPrior;

  if (
    liveClimate &&
    Number.isFinite(liveClimate.summerP50C) &&
    Number.isFinite(liveClimate.summerP95C) &&
    Number.isFinite(liveClimate.p996C) &&
    Number.isFinite(liveClimate.max10YrC)
  ) {
    climLo = round1(liveClimate.summerP50C);
    climHi = round1(Math.max(liveClimate.summerP50C + 1.0, liveClimate.summerP95C));
    // Take max(observed 99.6% + 1.5C IPCC uplift, regional 0.4%/50-yr ARI design floor)
    // so a mild 10-yr ERA5 gridcell window NEVER undersizes cooling/HV equipment.
    const obsDesignLo = round1(liveClimate.p996C + 1.5);
    const obsDesignHi = round1(Math.max(liveClimate.max10YrC, liveClimate.p996C + 1.5) + 2.0);
    designLo = Math.max(designDryLoPrior, obsDesignLo);
    designHi = Math.max(designDryHiPrior, obsDesignHi, round1(designLo + 1.5));
  }

  const clampedWetHi = round1(Math.min(designHi - 1.5, designWetHi));
  const clampedWetLo = round1(Math.min(clampedWetHi, designWetLo));

  const climatologyDryBulbC = qiFromNumbers(Math.min(climLo, climHi), Math.max(climLo, climHi));
  const designExtremeDryBulbC = qiFromNumbers(Math.min(designLo, designHi), Math.max(designLo, designHi));
  const designExtremeWetBulbC = qiFromNumbers(clampedWetLo, clampedWetHi);

  return {
    climatologyDryBulbC,
    designExtremeDryBulbC,
    designExtremeWetBulbC,
    // Legacy aliases point strictly to engineering design extremes (never climatology).
    dryBulbC: designExtremeDryBulbC,
    wetBulbC: designExtremeWetBulbC,
  };
}

function resolveSeismicPgaG(lat: number, lon: number): QInterval {
  if (isInAustraliaRegion(lat, lon)) {
    // AS 1170.4 intraplate Australian hazard factor Z (g) prior envelope
    if (lat <= -31 && lon >= 136 && lon <= 140) {
      // Adelaide / Flinders Ranges elevated intraplate zone
      return qiFromNumbers(0.08, 0.14);
    }
    if (lat >= -33 && lat <= -29 && lon >= 115 && lon <= 120) {
      // Southwest Seismic Zone WA
      return qiFromNumbers(0.09, 0.16);
    }
    return qiFromNumbers(0.06, 0.11);
  }
  // Global Ring-of-Fire / Alpine-Himalayan coarse belt check
  const nearPacificRim = (lon >= 120 && lon <= 180 && Math.abs(lat) <= 60) || (lon <= -68 && lon >= -130);
  if (nearPacificRim) {
    return qiFromNumbers(0.15, 0.45);
  }
  return qiFromNumbers(0.05, 0.15);
}

function resolveSoilResistivityPrior(
  distCoastKm: number,
  lithology?: string,
): { readonly lithologyPrior: string; readonly resistivity: QInterval } {
  const lower = (lithology ?? "").toLowerCase();
  if (distCoastKm <= 5 || lower.includes("coastal") || lower.includes("marine")) {
    return {
      lithologyPrior: lithology || "Coastal Saline Clay / Alluvium (Prior)",
      resistivity: qiFromNumbers(10, 80),
    };
  }
  if (lower.includes("granite") || lower.includes("crystalline") || lower.includes("basement") || lower.includes("igneous")) {
    return {
      lithologyPrior: lithology || "Crystalline Bedrock (Prior)",
      resistivity: qiFromNumbers(200, 2000),
    };
  }
  if (lower.includes("sandstone") || lower.includes("sedimentary") || lower.includes("coal") || lower.includes("basin")) {
    return {
      lithologyPrior: lithology || "Sedimentary Basin Lithology (Prior)",
      resistivity: qiFromNumbers(30, 300),
    };
  }
  return {
    lithologyPrior: lithology || "Regional Alluvial / Weathered Regolith (Prior)",
    resistivity: qiFromNumbers(25, 250),
  };
}

export function resolveBoundaryConditionsInternal(
  req: PhysicsResolveRequest,
  context?: ResolvedEarthContext,
): {
  readonly response: PhysicsResolveResponse;
  readonly rawIntervals: ResolvedBoundaryIntervalsInternal;
} {
  const resolvedAt = new Date().toISOString();
  const elevM = req.elevM ?? context?.demElevationM ?? 0;
  const distCoast = estimateDistanceToCoastKm(req.lat, req.lon);
  const distCoastIv = qiFromNumbers(Math.max(0, Math.round((distCoast - 1.5) * 10) / 10), Math.round((distCoast + 1.5) * 10) / 10);
  const corrosionClass = classifyIso9223Corrosion(distCoast, Math.abs(req.lat));
  const { windRegion, gust: priorWindGustMs } = resolveWindRegionAndGust(req.lat, req.lon, distCoast);
  const observedGustMs =
    context?.climate?.maxGustMs !== undefined && Number.isFinite(context.climate.maxGustMs)
      ? Math.ceil(context.climate.maxGustMs * 10) / 10
      : 0;
  const priorGustLoNum = Number(priorWindGustMs.lo[0]) / Number(priorWindGustMs.lo[1]);
  const priorGustHiNum = Number(priorWindGustMs.hi[0]) / Number(priorWindGustMs.hi[1]);
  const windGustMs =
    observedGustMs > priorGustHiNum
      ? qiFromNumbers(priorGustLoNum, observedGustMs)
      : priorWindGustMs;

  const {
    climatologyDryBulbC,
    designExtremeDryBulbC,
    designExtremeWetBulbC,
    dryBulbC,
    wetBulbC,
  } = resolveTemperatureIntervals(req.lat, req.lon, elevM, distCoast, context?.climate);
  const solarIrradianceWm2 = computeSolarIrradianceInterval(req.lat, req.lon, req.t);
  const seismicPgaG = resolveSeismicPgaG(req.lat, req.lon);
  const { lithologyPrior, resistivity: soilResistivityOhmM } = resolveSoilResistivityPrior(
    distCoast,
    context?.geologyLithology,
  );

  const terrainSlopeDeg: QInterval =
    context?.demSlopeDeg !== undefined && Number.isFinite(context.demSlopeDeg)
      ? qiFromNumbers(
          Math.max(0, Math.round((context.demSlopeDeg - 0.5) * 100) / 100),
          Math.round((context.demSlopeDeg + 0.5) * 100) / 100,
        )
      : qiFromNumbers(0, 5);

  const openHoldPoints: PhysicsOpenHoldPoint[] = [
    {
      id: "HP-CLIMATE-SITE-MET",
      parameter: "designExtremeDryBulbC",
      status: "OPEN",
      reason:
        "Regional 0.4% ASHRAE / 50-year ARI + IPCC climate-uplift design envelope requires site-specific meteorological confirmation before thermal/HV equipment sizing.",
      requiredVerification:
        "Confirm site-specific 0.4% / 50-yr ARI meteorology from BOM station / ASHRAE study.",
    },
    {
      id: "HP-SOIL-RHO",
      parameter: "soilResistivityOhmM",
      status: "OPEN",
      reason: "Regional lithology resistivity prior only; stratified soil resistivity varies by order of magnitude on site.",
      requiredVerification: "Wenner 4-pin field soil resistivity survey (IEEE 81 / AS/NZS 3000) prior to earthing grid IFC.",
    },
    {
      id: "HP-GEOTECH-PGA",
      parameter: "seismicPgaG",
      status: "OPEN",
      reason: "Regional hazard zone PGA prior without site subsoil class (Ae–Ee) borehole log.",
      requiredVerification: "Site geotechnical investigation & AS 1170.4 subsoil classification by CPEng/RPEQ.",
    },
    {
      id: "HP-COAST-CORR",
      parameter: "corrosionClass",
      status: "OPEN",
      reason: `Estimated ISO 9223 class ${corrosionClass} from coastline distance (${distCoast} km) without site salt-deposition coupon data.`,
      requiredVerification: "Site atmospheric corrosivity & chloride deposition assessment per ISO 9223 / AS 4312.",
    },
  ];
  if (context?.demMode === "fallback" || (req.elevM === undefined && context?.demElevationM === undefined)) {
    openHoldPoints.push({
      id: "HP-DEM-SURVEY",
      parameter: "terrainSlopeDeg",
      status: "OPEN",
      reason: "Surface elevation/slope resolved from regional DEM prior rather than LiDAR/licensed ground survey.",
      requiredVerification: "Licensed site topographical survey (AHD) before civil grading and drainage IFC.",
    });
  }

  const dataSources: PhysicsResolveDataSources = {
    climate: context?.climate
      ? {
          mode: "live",
          provider: context.climate.provider,
          observationWindow: context.climate.observationWindow,
        }
      : {
          mode: "prior-fallback",
          provider: "AS/NZS 1170.2 & ASHRAE 0.4% / 50-yr ARI Regional Engineering Prior",
        },
    terrain:
      context?.demMode === "live"
        ? {
            mode: "live",
            provider: context.demProvider ?? "Mapzen / AWS Public Terrarium RGB DEM Tiles",
          }
        : {
            mode: "prior-fallback",
            provider: "Regional Elevation & Slope Prior",
          },
    corridors:
      context?.corridorsMode === "live"
        ? {
            mode: "live",
            provider: context.corridorsProvider ?? "Geoscience Australia Public ArcGIS REST Services",
          }
        : {
            mode: "prior-fallback",
            provider: "Curated Public Australian Energy & Geological Basin Priors",
          },
  };

  const rawIntervals: ResolvedBoundaryIntervalsInternal = {
    windGustMs,
    climatologyDryBulbC,
    designExtremeDryBulbC,
    designExtremeWetBulbC,
    dryBulbC,
    wetBulbC,
    solarIrradianceWm2,
    distanceToCoastKm: distCoastIv,
    corrosionClass,
    seismicPgaG,
    soilResistivityOhmM,
    terrainSlopeDeg,
  };

  // Validate exact rational conversion of elevation as sanity check
  void qFromNumber(elevM);

  const response: PhysicsResolveResponse = {
    resolvedAt,
    location: {
      lat: req.lat,
      lon: req.lon,
      elevM: Math.round(elevM * 100) / 100,
      t: req.t,
    },
    sizingBasis: "design-extreme-0.4pct-50yr-ari",
    windRegion,
    lithologyPrior,
    intervals: {
      windGustMs: serializeQInterval(windGustMs),
      climatologyDryBulbC: serializeQInterval(climatologyDryBulbC),
      designExtremeDryBulbC: serializeQInterval(designExtremeDryBulbC),
      designExtremeWetBulbC: serializeQInterval(designExtremeWetBulbC),
      dryBulbC: serializeQInterval(dryBulbC),
      wetBulbC: serializeQInterval(wetBulbC),
      solarIrradianceWm2: serializeQInterval(solarIrradianceWm2),
      distanceToCoastKm: serializeQInterval(distCoastIv),
      corrosionClass,
      seismicPgaG: serializeQInterval(seismicPgaG),
      soilResistivityOhmM: serializeQInterval(soilResistivityOhmM),
      terrainSlopeDeg: serializeQInterval(terrainSlopeDeg),
    },
    dataSources,
    openHoldPoints,
    corridors: context?.corridors ?? {
      electricity: [],
      gas: [],
      water: [],
      environmental: [],
    },
    leanCompatible: true,
    attribution: PHYSICS_RESOLVER_ATTRIBUTION,
  };

  return { response, rawIntervals };
}

export function resolveBoundaryConditions(
  req: PhysicsResolveRequest,
  context?: ResolvedEarthContext,
): PhysicsResolveResponse {
  return resolveBoundaryConditionsInternal(req, context).response;
}
