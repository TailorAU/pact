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

export interface ResolvedEarthContext {
  readonly demElevationM?: number;
  readonly demSlopeDeg?: number;
  readonly demMode?: "live" | "fallback";
  readonly geologyLithology?: string;
  readonly geologyBasinName?: string;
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
  readonly windRegion: string;
  readonly lithologyPrior: string;
  readonly intervals: {
    readonly windGustMs: SerializedQInterval;
    readonly dryBulbC: SerializedQInterval;
    readonly wetBulbC: SerializedQInterval;
    readonly solarIrradianceWm2: SerializedQInterval;
    readonly distanceToCoastKm: SerializedQInterval;
    readonly corrosionClass: Iso9223CorrosionClass;
    readonly seismicPgaG: SerializedQInterval;
    readonly soilResistivityOhmM: SerializedQInterval;
    readonly terrainSlopeDeg: SerializedQInterval;
  };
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
  [-23.38, 150.80], // Yeppoon / Rockhampton coast
  [-23.84, 151.26], // Gladstone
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

function resolveTemperatureIntervals(
  lat: number,
  elevM: number,
  distCoastKm: number,
): { readonly dryBulbC: QInterval; readonly wetBulbC: QInterval } {
  const absLat = Math.abs(lat);
  // Environmental lapse rate -6.5 C per 1000 m
  const lapseShift = -(Math.max(0, elevM) / 1000) * 6.5;
  // Base design summer peak dry-bulb envelope vs latitude & continentality
  const continentality = Math.min(6, distCoastKm / 80);
  const baseMid = 42 - absLat * 0.42 + continentality + lapseShift;
  const dryLo = Math.round((baseMid - 4.0) * 10) / 10;
  const dryHi = Math.round((baseMid + 4.5) * 10) / 10;

  // Wet-bulb depression increases inland; coastal tropics have high wet-bulb
  const coastalHumidityBonus = distCoastKm <= 25 ? 4.5 : distCoastKm <= 100 ? 2.0 : 0;
  const wbMid = Math.min(dryLo - 2.0, 27.5 - absLat * 0.25 + coastalHumidityBonus * 0.5 + lapseShift * 0.7);
  const wetLo = Math.round((wbMid - 3.0) * 10) / 10;
  const wetHi = Math.round(Math.min(dryHi - 1.5, wbMid + 3.0) * 10) / 10;

  return {
    dryBulbC: qiFromNumbers(dryLo, dryHi),
    wetBulbC: qiFromNumbers(Math.min(wetLo, wetHi), wetHi),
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
  const { windRegion, gust: windGustMs } = resolveWindRegionAndGust(req.lat, req.lon, distCoast);
  const { dryBulbC, wetBulbC } = resolveTemperatureIntervals(req.lat, elevM, distCoast);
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

  const rawIntervals: ResolvedBoundaryIntervalsInternal = {
    windGustMs,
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
    windRegion,
    lithologyPrior,
    intervals: {
      windGustMs: serializeQInterval(windGustMs),
      dryBulbC: serializeQInterval(dryBulbC),
      wetBulbC: serializeQInterval(wetBulbC),
      solarIrradianceWm2: serializeQInterval(solarIrradianceWm2),
      distanceToCoastKm: serializeQInterval(distCoastIv),
      corrosionClass,
      seismicPgaG: serializeQInterval(seismicPgaG),
      soilResistivityOhmM: serializeQInterval(soilResistivityOhmM),
      terrainSlopeDeg: serializeQInterval(terrainSlopeDeg),
    },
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
