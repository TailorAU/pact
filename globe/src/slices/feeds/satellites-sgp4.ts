/**
 * Zero-dependency J2-perturbed Keplerian / SGP4 orbital propagator for PACT Globe (4D).
 *
 * Parses keyless public CelesTrak OMM GP JSON and TLE JSON/text records into normalized
 * orbital elements and propagates live WGS-84 geodetic coordinates, orbital velocity,
 * and 3D ground/orbital trajectory arcs per request with zero third-party dependencies.
 */

const MU_EARTH_KM3_S2 = 398_600.4418;
const R_EARTH_EQ_KM = 6_378.137;
const WGS84_F = 1 / 298.257223563;
const WGS84_E2 = WGS84_F * (2 - WGS84_F);
const J2_EARTH = 1.08262668e-3;
const TWO_PI = Math.PI * 2;
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const SECONDS_PER_DAY = 86_400;
const MS_PER_DAY = 86_400_000;
const UNIX_EPOCH_JD = 2440587.5;
const J2000_JD = 2451545.0;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]+/g;

export const MAX_LIVE_SATELLITES = 40;
export const DEFAULT_TRACK_POINTS = 36;

export type SatelliteCategory =
  | "station"
  | "weather"
  | "science"
  | "earth-observation"
  | "geo"
  | "satellite";

export type OrbitRegime = "LEO" | "MEO" | "GEO" | "HEO";

export interface GpOrbitalElements {
  readonly noradId: number;
  readonly name: string;
  readonly epochMs: number;
  readonly epochIso: string;
  readonly meanMotionRevPerDay: number;
  readonly eccentricity: number;
  readonly inclinationDeg: number;
  readonly raanDeg: number;
  readonly argPerigeeDeg: number;
  readonly meanAnomalyDeg: number;
  readonly meanMotionDot: number;
  readonly bstar: number;
  readonly category?: SatelliteCategory;
}

export interface SatelliteTrackPoint {
  readonly lat: number;
  readonly lon: number;
  readonly altKm: number;
}

export interface PropagatedSatellite {
  readonly id: string;
  readonly name: string;
  readonly noradId: number;
  readonly category: SatelliteCategory;
  readonly orbitRegime: OrbitRegime;
  readonly lat: number;
  readonly lon: number;
  readonly altitudeKm: number;
  readonly altKm: number;
  readonly velocityKms: number;
  readonly inclinationDeg: number;
  readonly periodMin: number;
  readonly epoch: string;
  readonly orbitTrack: readonly SatelliteTrackPoint[];
  readonly track: readonly SatelliteTrackPoint[];
}

interface PrioritySatelliteMeta {
  readonly priority: number;
  readonly displayName?: string;
  readonly category: SatelliteCategory;
}

const PRIORITY_SATELLITES: ReadonlyMap<number, PrioritySatelliteMeta> = new Map([
  [25544, { priority: 1, displayName: "ISS (ZARYA)", category: "station" }],
  [48274, { priority: 2, displayName: "CSS (TIANHE)", category: "station" }],
  [20580, { priority: 3, displayName: "HST (Hubble)", category: "science" }],
  [43013, { priority: 4, displayName: "NOAA-20 (JPSS-1)", category: "weather" }],
  [54234, { priority: 5, displayName: "NOAA-21 (JPSS-2)", category: "weather" }],
  [37849, { priority: 6, displayName: "SUOMI NPP", category: "weather" }],
  [41836, { priority: 7, displayName: "HIMAWARI-9", category: "weather" }],
  [49260, { priority: 8, displayName: "LANDSAT 9", category: "earth-observation" }],
  [39084, { priority: 9, displayName: "LANDSAT 8", category: "earth-observation" }],
  [40697, { priority: 10, displayName: "SENTINEL-2A", category: "earth-observation" }],
  [42063, { priority: 11, displayName: "SENTINEL-2B", category: "earth-observation" }],
  [39634, { priority: 12, displayName: "SENTINEL-1A", category: "earth-observation" }],
  [62261, { priority: 13, displayName: "SENTINEL-1C", category: "earth-observation" }],
  [41335, { priority: 14, displayName: "SENTINEL-3A", category: "earth-observation" }],
  [25994, { priority: 15, displayName: "TERRA", category: "science" }],
  [27424, { priority: 16, displayName: "AQUA", category: "science" }],
  [38771, { priority: 17, displayName: "METOP-B", category: "weather" }],
  [43689, { priority: 18, displayName: "METOP-C", category: "weather" }],
  [41866, { priority: 19, displayName: "GOES-16", category: "weather" }],
  [51850, { priority: 20, displayName: "GOES-18", category: "weather" }],
  [60133, { priority: 21, displayName: "GOES-19", category: "weather" }],
  [33591, { priority: 22, displayName: "NOAA-19", category: "weather" }],
  [28654, { priority: 23, displayName: "NOAA-18", category: "weather" }],
  [25338, { priority: 24, displayName: "NOAA-15", category: "weather" }],
  [59051, { priority: 25, displayName: "METEOR-M2 4", category: "weather" }],
  [57166, { priority: 26, displayName: "METEOR-M2 3", category: "weather" }],
  [25867, { priority: 27, displayName: "CHANDRA (CXO)", category: "science" }],
  [40069, { priority: 28, displayName: "METEOR-M2", category: "weather" }],
  [43435, { priority: 29, displayName: "SENTINEL-3B", category: "earth-observation" }],
  [46984, { priority: 30, displayName: "SENTINEL-6A", category: "earth-observation" }],
  [54216, { priority: 31, displayName: "CSS (MENGTIAN)", category: "station" }],
  [49044, { priority: 32, displayName: "ISS (NAUKA)", category: "station" }],
  [40267, { priority: 33, displayName: "HIMAWARI-8", category: "weather" }],
  [38552, { priority: 34, displayName: "MSG-3 (METEOSAT-10)", category: "weather" }],
  [40732, { priority: 35, displayName: "MSG-4 (METEOSAT-11)", category: "weather" }],
  [54743, { priority: 36, displayName: "MTG-I1 (METEOSAT-12)", category: "weather" }],
  [44387, { priority: 37, displayName: "SPEKTR-RG", category: "science" }],
  [33053, { priority: 38, displayName: "FERMI (GLAST)", category: "science" }],
  [25989, { priority: 39, displayName: "XMM-NEWTON", category: "science" }],
  [43017, { priority: 40, displayName: "GCOM-C (SHIKISAI)", category: "earth-observation" }],
]);

// Filter out space debris, rocket bodies, and commercial-named cubesat fragments from public fill slots.
const EXCLUDED_NAME_RE = /\b(?:DEB|R\/B|DEBRIS|SHROUD|COOLANT|OBJECT\s+[A-Z0-9]+|LEMUR-2-)\b/i;

function normalizeZero(n: number): number {
  return Object.is(n, -0) ? 0 : n;
}

function wrapDegSigned(deg: number): number {
  if (!Number.isFinite(deg)) {
    return 0;
  }
  return normalizeZero(((((deg + 180) % 360) + 360) % 360) - 180);
}

function wrapRadPositive(rad: number): number {
  if (!Number.isFinite(rad)) {
    return 0;
  }
  const w = ((rad % TWO_PI) + TWO_PI) % TWO_PI;
  return normalizeZero(w);
}

function cleanSatName(raw: string, noradId: number): string {
  const priority = PRIORITY_SATELLITES.get(noradId);
  if (priority?.displayName) {
    return priority.displayName;
  }
  return raw.replace(CONTROL_CHARS_RE, " ").replace(/\s+/g, " ").trim().slice(0, 48);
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

function parseOmmEpochMs(raw: unknown): number | null {
  if (typeof raw !== "string") {
    return null;
  }
  const cleaned = raw.replace(CONTROL_CHARS_RE, "").trim();
  if (cleaned.length === 0 || cleaned.length > 64) {
    return null;
  }
  const hasTz = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(cleaned);
  const normalized = hasTz ? cleaned : `${cleaned}Z`;
  const ms = Date.parse(normalized);
  if (!Number.isFinite(ms)) {
    return null;
  }
  const yr = new Date(ms).getUTCFullYear();
  if (yr < 1957 || yr > 2100) {
    return null;
  }
  return ms;
}

/**
 * Parses a TLE compact implied-decimal field such as " 13536-3" -> 0.13536e-3 or "-00000+0" -> 0.
 */
function parseTleImpliedDecimal(raw: string): number {
  const trimmed = raw.trim();
  if (!trimmed) {
    return 0;
  }
  const match = /^([+-]?)(\d+)([+-]\d+)$/.exec(trimmed);
  if (!match) {
    const fallback = Number(trimmed);
    return Number.isFinite(fallback) ? fallback : 0;
  }
  const sign = match[1] === "-" ? -1 : 1;
  const mantissa = Number(`0.${match[2]}`);
  const exp = Number(match[3]);
  if (!Number.isFinite(mantissa) || !Number.isFinite(exp)) {
    return 0;
  }
  return sign * mantissa * Math.pow(10, exp);
}

function parseTleEpochMs(epochField: string): number | null {
  const trimmed = epochField.trim();
  if (trimmed.length < 5) {
    return null;
  }
  const yy = Number.parseInt(trimmed.slice(0, 2), 10);
  const dayOfYear = Number(trimmed.slice(2));
  if (!Number.isInteger(yy) || !Number.isFinite(dayOfYear) || dayOfYear < 1 || dayOfYear > 367) {
    return null;
  }
  const fullYear = yy >= 57 ? 1900 + yy : 2000 + yy;
  return Date.UTC(fullYear, 0, 1) + (dayOfYear - 1) * MS_PER_DAY;
}

export function classifyOrbitRegime(meanMotionRevPerDay: number, eccentricity: number, altitudeKm: number): OrbitRegime {
  if (eccentricity >= 0.25) {
    return "HEO";
  }
  if (meanMotionRevPerDay >= 0.9 && meanMotionRevPerDay <= 1.15 && altitudeKm >= 30_000) {
    return "GEO";
  }
  if (altitudeKm <= 2_200) {
    return "LEO";
  }
  return "MEO";
}

export function classifySatelliteCategory(
  noradId: number,
  name: string,
  regime: OrbitRegime,
  hint?: SatelliteCategory,
): SatelliteCategory {
  const priority = PRIORITY_SATELLITES.get(noradId);
  if (priority) {
    return priority.category;
  }
  if (hint) {
    return hint;
  }
  const upper = name.toUpperCase();
  if (upper.includes("ISS") || upper.includes("CSS") || upper.includes("TIANHE") || upper.includes("STATION")) {
    return "station";
  }
  if (
    upper.includes("NOAA") ||
    upper.includes("GOES") ||
    upper.includes("HIMAWARI") ||
    upper.includes("METEOSAT") ||
    upper.includes("METOP") ||
    upper.includes("METEOR") ||
    upper.includes("SUOMI") ||
    upper.includes("FENGYUN")
  ) {
    return "weather";
  }
  if (upper.includes("LANDSAT") || upper.includes("SENTINEL") || upper.includes("SWOT") || upper.includes("GCOM")) {
    return "earth-observation";
  }
  if (upper.includes("HST") || upper.includes("HUBBLE") || upper.includes("TERRA") || upper.includes("AQUA") || upper.includes("CHANDRA")) {
    return "science";
  }
  if (regime === "GEO") {
    return "geo";
  }
  return "satellite";
}

/**
 * Parses a CelesTrak OMM GP JSON array into validated GpOrbitalElements records.
 */
export function parseCelesTrakOmmJson(
  payload: unknown,
  categoryHint?: SatelliteCategory,
): readonly GpOrbitalElements[] {
  if (!Array.isArray(payload)) {
    return [];
  }
  const out: GpOrbitalElements[] = [];
  for (const raw of payload) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      continue;
    }
    const rec = raw as Record<string, unknown>;
    const noradRaw = parseFiniteNum(rec["NORAD_CAT_ID"]);
    const rawName = typeof rec["OBJECT_NAME"] === "string" ? rec["OBJECT_NAME"] : "";
    const epochMs = parseOmmEpochMs(rec["EPOCH"]);
    const meanMotion = parseFiniteNum(rec["MEAN_MOTION"]);
    const ecc = parseFiniteNum(rec["ECCENTRICITY"]);
    const inc = parseFiniteNum(rec["INCLINATION"]);
    const raan = parseFiniteNum(rec["RA_OF_ASC_NODE"]);
    const argp = parseFiniteNum(rec["ARG_OF_PERICENTER"]);
    const ma = parseFiniteNum(rec["MEAN_ANOMALY"]);
    const mmDot = parseFiniteNum(rec["MEAN_MOTION_DOT"]) ?? 0;
    const bstar = parseFiniteNum(rec["BSTAR"]) ?? 0;

    if (
      noradRaw === null ||
      !Number.isInteger(noradRaw) ||
      noradRaw <= 0 ||
      epochMs === null ||
      meanMotion === null ||
      meanMotion <= 0.05 ||
      meanMotion > 20 ||
      ecc === null ||
      ecc < 0 ||
      ecc >= 0.99 ||
      inc === null ||
      inc < 0 ||
      inc > 180 ||
      raan === null ||
      argp === null ||
      ma === null
    ) {
      continue;
    }

    const name = cleanSatName(rawName, noradRaw);
    if (!name) {
      continue;
    }
    out.push({
      noradId: noradRaw,
      name,
      epochMs,
      epochIso: new Date(epochMs).toISOString(),
      meanMotionRevPerDay: meanMotion,
      eccentricity: ecc,
      inclinationDeg: inc,
      raanDeg: raan,
      argPerigeeDeg: argp,
      meanAnomalyDeg: ma,
      meanMotionDot: mmDot,
      bstar,
      ...(categoryHint ? { category: categoryHint } : {}),
    });
  }
  return out;
}

/**
 * Parses a standard Two-Line Element (TLE) pair into validated GpOrbitalElements.
 */
export function parseTleRecord(
  name: string,
  line1: string,
  line2: string,
  categoryHint?: SatelliteCategory,
): GpOrbitalElements | null {
  if (typeof line1 !== "string" || typeof line2 !== "string") {
    return null;
  }
  const l1 = line1.trimEnd();
  const l2 = line2.trimEnd();
  if (l1.length < 62 || l2.length < 63 || !l1.startsWith("1 ") || !l2.startsWith("2 ")) {
    return null;
  }

  const norad1 = Number.parseInt(l1.slice(2, 7).trim(), 10);
  const norad2 = Number.parseInt(l2.slice(2, 7).trim(), 10);
  if (!Number.isInteger(norad1) || norad1 <= 0 || norad1 !== norad2) {
    return null;
  }

  const epochMs = parseTleEpochMs(l1.slice(18, 32));
  const meanMotionDot = parseFiniteNum(l1.slice(33, 43)) ?? 0;
  const bstar = parseTleImpliedDecimal(l1.slice(53, 61));

  const inclinationDeg = parseFiniteNum(l2.slice(8, 16));
  const raanDeg = parseFiniteNum(l2.slice(17, 25));
  const eccDigits = l2.slice(26, 33).trim();
  const eccentricity = /^\d{7}$/.test(eccDigits) ? Number(`0.${eccDigits}`) : null;
  const argPerigeeDeg = parseFiniteNum(l2.slice(34, 42));
  const meanAnomalyDeg = parseFiniteNum(l2.slice(43, 51));
  const meanMotionRevPerDay = parseFiniteNum(l2.slice(52, 63));

  if (
    epochMs === null ||
    inclinationDeg === null ||
    inclinationDeg < 0 ||
    inclinationDeg > 180 ||
    raanDeg === null ||
    eccentricity === null ||
    eccentricity < 0 ||
    eccentricity >= 0.99 ||
    argPerigeeDeg === null ||
    meanAnomalyDeg === null ||
    meanMotionRevPerDay === null ||
    meanMotionRevPerDay <= 0.05 ||
    meanMotionRevPerDay > 20
  ) {
    return null;
  }

  const cleanedName = cleanSatName(name, norad1);
  if (!cleanedName) {
    return null;
  }

  return {
    noradId: norad1,
    name: cleanedName,
    epochMs,
    epochIso: new Date(epochMs).toISOString(),
    meanMotionRevPerDay,
    eccentricity,
    inclinationDeg,
    raanDeg,
    argPerigeeDeg,
    meanAnomalyDeg,
    meanMotionDot,
    bstar,
    ...(categoryHint ? { category: categoryHint } : {}),
  };
}

/**
 * Parses a Hydra/JSON TLE API response (`{ member: [...] }` or single `{ name, line1, line2 }`).
 */
export function parseTleApiJson(payload: unknown): readonly GpOrbitalElements[] {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return [];
  }
  const obj = payload as Record<string, unknown>;
  const list = Array.isArray(obj["member"]) ? obj["member"] : [obj];
  const out: GpOrbitalElements[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      continue;
    }
    const rec = item as Record<string, unknown>;
    const name = typeof rec["name"] === "string" ? rec["name"] : "";
    const line1 = typeof rec["line1"] === "string" ? rec["line1"] : "";
    const line2 = typeof rec["line2"] === "string" ? rec["line2"] : "";
    const parsed = parseTleRecord(name, line1, line2);
    if (parsed) {
      out.push(parsed);
    }
  }
  return out;
}

/**
 * Deduplicates and selects up to `maxCount` crisp public satellites, prioritizing
 * stations (ISS, Tiangong), science (Hubble), weather (NOAA-20/21, Suomi NPP, Himawari-9, GOES),
 * and Earth-observation (Landsat, Sentinel) while filtering debris/fragments.
 */
export function selectCuratedSatellites(
  elementsList: readonly GpOrbitalElements[],
  maxCount = MAX_LIVE_SATELLITES,
): readonly GpOrbitalElements[] {
  const cap = Math.max(1, Math.min(100, Math.floor(maxCount)));
  const byNorad = new Map<number, GpOrbitalElements>();
  for (const el of elementsList) {
    if (!byNorad.has(el.noradId)) {
      byNorad.set(el.noradId, el);
    }
  }

  const prioritized: GpOrbitalElements[] = [];
  const others: GpOrbitalElements[] = [];
  for (const el of byNorad.values()) {
    if (PRIORITY_SATELLITES.has(el.noradId)) {
      prioritized.push(el);
    } else if (!EXCLUDED_NAME_RE.test(el.name)) {
      others.push(el);
    }
  }

  prioritized.sort((a, b) => {
    const pa = PRIORITY_SATELLITES.get(a.noradId)?.priority ?? 9999;
    const pb = PRIORITY_SATELLITES.get(b.noradId)?.priority ?? 9999;
    return pa - pb;
  });

  return [...prioritized, ...others].slice(0, cap);
}

/**
 * Computes Greenwich Mean Sidereal Time (GMST) in radians [0, 2*pi) for a UTC timestamp
 * using the IAU-1982 / Vallado polynomial formula.
 */
export function computeGmstRad(utcMs: number): number {
  const jd = utcMs / MS_PER_DAY + UNIX_EPOCH_JD;
  const tUt1 = (jd - J2000_JD) / 36_525.0;
  const gmstSec =
    67_310.54841 +
    (876_600 * 3600 + 8_640_184.812866) * tUt1 +
    0.093104 * tUt1 * tUt1 -
    6.2e-6 * tUt1 * tUt1 * tUt1;
  const modSec = ((gmstSec % SECONDS_PER_DAY) + SECONDS_PER_DAY) % SECONDS_PER_DAY;
  return wrapRadPositive((modSec / 240.0) * DEG2RAD);
}

function solveKepler(meanAnomalyRad: number, eccentricity: number): number {
  const e = Math.max(0, Math.min(0.989, eccentricity));
  let E = e > 0.8 ? Math.PI : meanAnomalyRad + e * Math.sin(meanAnomalyRad);
  for (let i = 0; i < 16; i += 1) {
    const f = E - e * Math.sin(E) - meanAnomalyRad;
    const fPrime = 1 - e * Math.cos(E);
    const delta = f / fPrime;
    E -= delta;
    if (Math.abs(delta) < 1e-12) {
      break;
    }
  }
  return E;
}

function ecefToGeodeticWgs84(xKm: number, yKm: number, zKm: number): SatelliteTrackPoint {
  const lonRad = Math.atan2(yKm, xKm);
  const pXy = Math.hypot(xKm, yKm);
  let latRad = Math.atan2(zKm, pXy * (1 - WGS84_E2));
  let nRadius = R_EARTH_EQ_KM;

  for (let i = 0; i < 6; i += 1) {
    const sinLat = Math.sin(latRad);
    nRadius = R_EARTH_EQ_KM / Math.sqrt(1 - WGS84_E2 * sinLat * sinLat);
    const nextLat = Math.atan2(zKm + WGS84_E2 * nRadius * sinLat, pXy);
    if (Math.abs(nextLat - latRad) < 1e-11) {
      latRad = nextLat;
      break;
    }
    latRad = nextLat;
  }

  const cosLat = Math.cos(latRad);
  const sinLat = Math.sin(latRad);
  const altKm =
    Math.abs(cosLat) > 1e-6
      ? pXy / cosLat - nRadius
      : Math.abs(zKm) / Math.max(1e-6, Math.abs(sinLat)) - nRadius * (1 - WGS84_E2);

  return {
    lat: normalizeZero(Number(Math.max(-90, Math.min(90, latRad * RAD2DEG)).toFixed(4))),
    lon: normalizeZero(Number(wrapDegSigned(lonRad * RAD2DEG).toFixed(4))),
    altKm: normalizeZero(Number(Math.max(0, altKm).toFixed(2))),
  };
}

export interface InstantaneousOrbitalState {
  readonly lat: number;
  readonly lon: number;
  readonly altitudeKm: number;
  readonly velocityKms: number;
  readonly periodMin: number;
}

/**
 * Propagates GP/TLE orbital elements to `utcMs` using Brouwer-Kozai J2 secular perturbations
 * (nodal precession dOmega/dt, apsidal rotation domega/dt, and drag acceleration nDot/2),
 * Kepler's equation, ECI->ECEF GMST rotation, and WGS-84 geodetic ellipsoid projection.
 */
export function propagateGpStateAt(el: GpOrbitalElements, utcMs: number): InstantaneousOrbitalState {
  const safeMs = Number.isFinite(utcMs) ? utcMs : el.epochMs;
  const dtSec = (safeMs - el.epochMs) / 1000;
  const clampedDragDays = Math.max(-30, Math.min(30, dtSec / SECONDS_PER_DAY));

  const n0RadS = (el.meanMotionRevPerDay * TWO_PI) / SECONDS_PER_DAY;
  const e0 = Math.max(0, Math.min(0.989, el.eccentricity));
  const i0Rad = el.inclinationDeg * DEG2RAD;
  const cosI = Math.cos(i0Rad);
  const sinI = Math.sin(i0Rad);
  const oneMinusE2 = Math.max(1e-6, 1 - e0 * e0);

  // Kozai -> Brouwer mean motion & semi-major axis recovery (SGP4 initialization)
  const a1 = Math.cbrt(MU_EARTH_KM3_S2 / (n0RadS * n0RadS));
  const k2Factor = 0.75 * J2_EARTH * ((3 * cosI * cosI - 1) / Math.pow(oneMinusE2, 1.5));
  const d1 = k2Factor * Math.pow(R_EARTH_EQ_KM / a1, 2);
  const a0 = a1 * (1 - d1 / 3 - d1 * d1 - (134 / 81) * d1 * d1 * d1);
  const d0 = k2Factor * Math.pow(R_EARTH_EQ_KM / a0, 2);
  const nNodal = n0RadS / (1 + d0);
  const aNodal = a0 / (1 - d0);

  // Secular J2 rates (nodal regression & perigee precession)
  const pKm = Math.max(R_EARTH_EQ_KM * 0.5, aNodal * oneMinusE2);
  const j2Term = J2_EARTH * Math.pow(R_EARTH_EQ_KM / pKm, 2);
  const raanDot = -1.5 * nNodal * j2Term * cosI;
  const argpDot = 0.75 * nNodal * j2Term * (5 * cosI * cosI - 1);

  // Drag-adjusted mean motion & semi-major axis (clamped so old TLEs remain physically bounded)
  const nDotRadS2 = (2 * el.meanMotionDot * TWO_PI) / (SECONDS_PER_DAY * SECONDS_PER_DAY);
  const nNow = Math.max((0.05 * TWO_PI) / SECONDS_PER_DAY, nNodal + nDotRadS2 * clampedDragDays * SECONDS_PER_DAY);
  const aNow = Math.cbrt(MU_EARTH_KM3_S2 / (nNow * nNow));

  const raanRad = wrapRadPositive(el.raanDeg * DEG2RAD + raanDot * dtSec);
  const argpRad = wrapRadPositive(el.argPerigeeDeg * DEG2RAD + argpDot * dtSec);
  const dragAngleRad = TWO_PI * el.meanMotionDot * clampedDragDays * clampedDragDays;
  const meanAnomalyRad = wrapRadPositive(el.meanAnomalyDeg * DEG2RAD + nNodal * dtSec + dragAngleRad);

  const eccAnomaly = solveKepler(meanAnomalyRad, e0);
  const cosE = Math.cos(eccAnomaly);
  const sinE = Math.sin(eccAnomaly);
  const sqrtOneMinusE2 = Math.sqrt(oneMinusE2);

  // Perifocal position (km) and velocity (km/s)
  const rKm = Math.max(1, aNow * (1 - e0 * cosE));
  const xp = aNow * (cosE - e0);
  const yp = aNow * sqrtOneMinusE2 * sinE;
  const vFactor = Math.sqrt(MU_EARTH_KM3_S2 * aNow) / rKm;
  const vxp = -vFactor * sinE;
  const vyp = vFactor * sqrtOneMinusE2 * cosE;

  // Perifocal -> ECI (TEME) rotation
  const cosO = Math.cos(raanRad);
  const sinO = Math.sin(raanRad);
  const cosW = Math.cos(argpRad);
  const sinW = Math.sin(argpRad);

  const px = cosW * cosO - sinW * sinO * cosI;
  const qx = -sinW * cosO - cosW * sinO * cosI;
  const py = cosW * sinO + sinW * cosO * cosI;
  const qy = -sinW * sinO + cosW * cosO * cosI;
  const pz = sinW * sinI;
  const qz = cosW * sinI;

  const xEci = px * xp + qx * yp;
  const yEci = py * xp + qy * yp;
  const zEci = pz * xp + qz * yp;

  const vxEci = px * vxp + qx * vyp;
  const vyEci = py * vxp + qy * vyp;
  const vzEci = pz * vxp + qz * vyp;
  const velocityKms = Math.hypot(vxEci, vyEci, vzEci);

  // ECI -> ECEF via Greenwich Mean Sidereal Time
  const gmst = computeGmstRad(safeMs);
  const cosG = Math.cos(gmst);
  const sinG = Math.sin(gmst);
  const xEcef = xEci * cosG + yEci * sinG;
  const yEcef = -xEci * sinG + yEci * cosG;
  const zEcef = zEci;

  const geo = ecefToGeodeticWgs84(xEcef, yEcef, zEcef);
  const periodMin = TWO_PI / (nNow * 60);

  return {
    lat: geo.lat,
    lon: geo.lon,
    altitudeKm: geo.altKm,
    velocityKms: normalizeZero(Number(velocityKms.toFixed(3))),
    periodMin: normalizeZero(Number(periodMin.toFixed(2))),
  };
}

/**
 * Propagates a satellite to `atUtc` AND samples its forward 1-orbit ground/orbital track
 * starting at the exact current position (`orbitTrack[0]`).
 */
export function propagateSatelliteWithTrack(
  el: GpOrbitalElements,
  atUtc: Date = new Date(),
  trackPoints = DEFAULT_TRACK_POINTS,
): PropagatedSatellite {
  const baseMs = atUtc instanceof Date && Number.isFinite(atUtc.getTime()) ? atUtc.getTime() : Date.now();
  const clampedPts = Math.max(8, Math.min(96, Math.floor(trackPoints)));
  const current = propagateGpStateAt(el, baseMs);
  const orbitRegime = classifyOrbitRegime(el.meanMotionRevPerDay, el.eccentricity, current.altitudeKm);
  const category = classifySatelliteCategory(el.noradId, el.name, orbitRegime, el.category);

  // Sample 1 full orbital period forward from t = 0 so orbitTrack[0] matches exact live position.
  const spanMs = current.periodMin * 60_000;
  const orbitTrack: SatelliteTrackPoint[] = [
    { lat: current.lat, lon: current.lon, altKm: current.altitudeKm },
  ];
  for (let i = 1; i <= clampedPts; i += 1) {
    const sampleMs = baseMs + (spanMs * i) / clampedPts;
    const sample = propagateGpStateAt(el, sampleMs);
    orbitTrack.push({ lat: sample.lat, lon: sample.lon, altKm: sample.altitudeKm });
  }

  return {
    id: `norad-${el.noradId}`,
    name: el.name,
    noradId: el.noradId,
    category,
    orbitRegime,
    lat: current.lat,
    lon: current.lon,
    altitudeKm: current.altitudeKm,
    altKm: current.altitudeKm,
    velocityKms: current.velocityKms,
    inclinationDeg: normalizeZero(Number(el.inclinationDeg.toFixed(2))),
    periodMin: current.periodMin,
    epoch: el.epochIso,
    orbitTrack,
    track: orbitTrack,
  };
}

/**
 * Curated offline reference GP orbital elements (epoch 2026-12-10T00:00:00Z) used strictly
 * when all live CelesTrak / TLE-API upstreams are unreachable (mode: "reference").
 */
export const REFERENCE_GP_SATELLITES: readonly GpOrbitalElements[] = [
  {
    noradId: 25544,
    name: "ISS (ZARYA)",
    epochMs: Date.UTC(2026, 11, 10, 0, 0, 0),
    epochIso: "2026-12-10T00:00:00.000Z",
    meanMotionRevPerDay: 15.4958,
    eccentricity: 0.00052,
    inclinationDeg: 51.64,
    raanDeg: 112.4,
    argPerigeeDeg: 68.2,
    meanAnomalyDeg: 292.1,
    meanMotionDot: 0.00012,
    bstar: 0.00021,
    category: "station",
  },
  {
    noradId: 48274,
    name: "CSS (TIANHE)",
    epochMs: Date.UTC(2026, 11, 10, 0, 0, 0),
    epochIso: "2026-12-10T00:00:00.000Z",
    meanMotionRevPerDay: 15.5882,
    eccentricity: 0.00064,
    inclinationDeg: 41.47,
    raanDeg: 245.6,
    argPerigeeDeg: 132.0,
    meanAnomalyDeg: 44.8,
    meanMotionDot: 0.00014,
    bstar: 0.00024,
    category: "station",
  },
  {
    noradId: 20580,
    name: "HST (Hubble)",
    epochMs: Date.UTC(2026, 11, 10, 0, 0, 0),
    epochIso: "2026-12-10T00:00:00.000Z",
    meanMotionRevPerDay: 15.1745,
    eccentricity: 0.00028,
    inclinationDeg: 28.47,
    raanDeg: 38.2,
    argPerigeeDeg: 215.4,
    meanAnomalyDeg: 144.6,
    meanMotionDot: 0.00004,
    bstar: 0.00008,
    category: "science",
  },
  {
    noradId: 43013,
    name: "NOAA-20 (JPSS-1)",
    epochMs: Date.UTC(2026, 11, 10, 0, 0, 0),
    epochIso: "2026-12-10T00:00:00.000Z",
    meanMotionRevPerDay: 14.1956,
    eccentricity: 0.00014,
    inclinationDeg: 98.74,
    raanDeg: 282.1,
    argPerigeeDeg: 89.3,
    meanAnomalyDeg: 270.8,
    meanMotionDot: 0.000001,
    bstar: 0.00003,
    category: "weather",
  },
  {
    noradId: 54234,
    name: "NOAA-21 (JPSS-2)",
    epochMs: Date.UTC(2026, 11, 10, 0, 0, 0),
    epochIso: "2026-12-10T00:00:00.000Z",
    meanMotionRevPerDay: 14.1955,
    eccentricity: 0.00016,
    inclinationDeg: 98.73,
    raanDeg: 281.9,
    argPerigeeDeg: 92.1,
    meanAnomalyDeg: 88.2,
    meanMotionDot: 0.000001,
    bstar: 0.00003,
    category: "weather",
  },
  {
    noradId: 37849,
    name: "SUOMI NPP",
    epochMs: Date.UTC(2026, 11, 10, 0, 0, 0),
    epochIso: "2026-12-10T00:00:00.000Z",
    meanMotionRevPerDay: 14.1955,
    eccentricity: 0.00015,
    inclinationDeg: 98.75,
    raanDeg: 282.5,
    argPerigeeDeg: 86.0,
    meanAnomalyDeg: 180.5,
    meanMotionDot: 0.000001,
    bstar: 0.00003,
    category: "weather",
  },
  {
    noradId: 41836,
    name: "HIMAWARI-9",
    epochMs: Date.UTC(2026, 11, 10, 0, 0, 0),
    epochIso: "2026-12-10T00:00:00.000Z",
    meanMotionRevPerDay: 1.0027245,
    eccentricity: 0.00011,
    inclinationDeg: 0.02,
    raanDeg: 71.84,
    argPerigeeDeg: 218.28,
    meanAnomalyDeg: 166.41,
    meanMotionDot: 0,
    bstar: 0,
    category: "weather",
  },
  {
    noradId: 49260,
    name: "LANDSAT 9",
    epochMs: Date.UTC(2026, 11, 10, 0, 0, 0),
    epochIso: "2026-12-10T00:00:00.000Z",
    meanMotionRevPerDay: 14.5712,
    eccentricity: 0.00013,
    inclinationDeg: 98.21,
    raanDeg: 58.4,
    argPerigeeDeg: 88.5,
    meanAnomalyDeg: 271.6,
    meanMotionDot: 0.000002,
    bstar: 0.00004,
    category: "earth-observation",
  },
  {
    noradId: 40697,
    name: "SENTINEL-2A",
    epochMs: Date.UTC(2026, 11, 10, 0, 0, 0),
    epochIso: "2026-12-10T00:00:00.000Z",
    meanMotionRevPerDay: 14.3082,
    eccentricity: 0.00012,
    inclinationDeg: 98.57,
    raanDeg: 62.7,
    argPerigeeDeg: 90.2,
    meanAnomalyDeg: 135.0,
    meanMotionDot: 0.000001,
    bstar: 0.00003,
    category: "earth-observation",
  },
];
