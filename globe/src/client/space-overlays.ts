/**
 * Pure ES2022 state, parsers, astronomical coordinate formatters, and visual
 * styling helpers for:
 *  - Live 3D SGP4 Earth Satellites (/api/globe/satellites)
 *  - Live RainViewer Global Precipitation Radar Overlay (/api/globe/weather)
 *  - Nancy Grace Roman Space Telescope Dec 7, 2026 First-Light Deep-Sky Targets (/api/globe/solar)
 *
 * Strictly zero DOM or Node globals so both esbuild browser bundles and Node unit tests import cleanly.
 */
import { validateExternalEntityUrl, validateRadarHostUrl } from "../slices/security/csp-and-urls.js";
import { ROMAN_FIRST_LIGHT_TARGETS } from "../slices/solar/ephemeris.js";

const DEG2RAD = Math.PI / 180;
const J2000_OBLIQUITY_RAD = 23.43928 * DEG2RAD;

export const SATELLITES_LIVE_REFRESH_MS = 10_000;
export const RADAR_RASTER_LAYER_ID = "pact-live-weather-radar";
export const RADAR_REFRESH_MS = 180_000;
export const RADAR_MAX_ZOOM = 7;
export const RADAR_DEFAULT_OPACITY = 0.72;
export const DEFAULT_RADAR_ALLOWED_HOSTS: readonly string[] = ["tilecache.rainviewer.com"];

export interface EclipticUnitVec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface TwinSatelliteTrackPoint {
  readonly lon: number;
  readonly lat: number;
  readonly altKm?: number;
}

export type SatelliteVisualTier = "station" | "telescope" | "weather" | "leo";

export interface TwinSatelliteItem {
  readonly id?: string;
  readonly noradId?: number | null;
  readonly name: string;
  readonly category?: string;
  readonly orbitRegime?: string | null;
  readonly lon: number;
  readonly lat: number;
  readonly altitudeKm: number;
  readonly velocityKms?: number | null;
  readonly inclinationDeg?: number | null;
  readonly periodMinutes?: number | null;
  readonly epochIso?: string | null;
  readonly mode?: "live" | "degraded" | "reference";
  readonly track: readonly TwinSatelliteTrackPoint[];
}

export interface ParsedSatellitesEnvelope {
  readonly mode: "live" | "degraded" | "reference";
  readonly source: string;
  readonly fetchedAt: string;
  readonly staleReason: string | null;
  readonly items: readonly TwinSatelliteItem[];
}

export interface ParsedWeatherRadarFrame {
  readonly id: string;
  readonly kind: "observed" | "nowcast";
  readonly timestamp: string;
  readonly host: string;
  readonly tilePath: string;
  readonly urlTemplate: string;
  readonly mode: "live" | "degraded" | "reference";
  readonly source: string;
  readonly frameCount: number;
}

export interface DeepSkyTargetItem {
  readonly id: string;
  readonly name: string;
  readonly shortLabel: string;
  readonly raDeg: number;
  readonly decDeg: number;
  readonly unitDirEcliptic: EclipticUnitVec3;
  readonly constellation: string;
  readonly distanceLabel: string;
  readonly releaseDate: string;
  readonly summary: string;
  readonly nasaGalleryUrl: string;
}

/**
 * Converts J2000 equatorial right ascension & declination (degrees) to a unit
 * direction vector in J2000 heliocentric ecliptic Cartesian coordinates using
 * exact IAU 2000 obliquity (23.43928 deg).
 */
export function equatorialRaDecToEclipticUnit(raDeg: number, decDeg: number): EclipticUnitVec3 {
  const ra = raDeg * DEG2RAD;
  const dec = decDeg * DEG2RAD;
  const cosDec = Math.cos(dec);
  const eqX = cosDec * Math.cos(ra);
  const eqY = cosDec * Math.sin(ra);
  const eqZ = Math.sin(dec);

  const cosE = Math.cos(J2000_OBLIQUITY_RAD);
  const sinE = Math.sin(J2000_OBLIQUITY_RAD);
  const x = eqX;
  const y = eqY * cosE + eqZ * sinE;
  const z = -eqY * sinE + eqZ * cosE;
  const len = Math.hypot(x, y, z) || 1;
  return { x: x / len, y: y / len, z: z / len };
}

/**
 * Canonical client catalog for the 4 historic Dec 7, 2026 AGU First-Light
 * deep-sky targets from NASA's Nancy Grace Roman Space Telescope, derived
 * directly from `ROMAN_FIRST_LIGHT_TARGETS` in `slices/solar/ephemeris.ts`
 * and refreshed seamlessly when `/api/globe/solar` returns `deepSkyTargets`.
 */
export const FALLBACK_ROMAN_FIRST_LIGHT_TARGETS: readonly DeepSkyTargetItem[] = ROMAN_FIRST_LIGHT_TARGETS.map((t) => {
  const u = t.unitDirEcliptic;
  const len = Math.hypot(u.x, u.y, u.z) || 1;
  return {
    id: t.id,
    name: t.name,
    shortLabel: abbreviateDeepSkyLabel(t.name),
    raDeg: t.raDeg,
    decDeg: t.decDeg,
    unitDirEcliptic: { x: u.x / len, y: u.y / len, z: u.z / len },
    constellation: t.constellation,
    distanceLabel: t.distanceLabel,
    releaseDate: t.releaseDate,
    summary: t.summary,
    nasaGalleryUrl: validateExternalEntityUrl(t.nasaGalleryUrl) ? t.nasaGalleryUrl : "",
  };
});

function asFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asMode(value: unknown): "live" | "degraded" | "reference" {
  return value === "live" || value === "degraded" || value === "reference" ? value : "reference";
}

function abbreviateDeepSkyLabel(name: string): string {
  const lower = name.toLowerCase();
  if (lower.includes("carina")) return "Carina Nebula";
  if (lower.includes("sagittarius") || lower.includes("sgr a") || lower.includes("galactic center")) {
    return "Sgr A* · Galactic Center";
  }
  if (lower.includes("large magellanic") || lower.includes("lmc")) return "LMC Core";
  if (lower.includes("abell 3128")) return "Abell 3128";
  return name.length > 26 ? `${name.slice(0, 24)}…` : name;
}

/**
 * Classifies a satellite into a visual styling tier for 3D WebGL2 rendering & label prioritization.
 */
export function classifySatelliteVisualTier(
  name: string,
  category?: string,
): SatelliteVisualTier {
  const upper = name.toUpperCase();
  const cat = (category ?? "").toLowerCase();
  if (
    cat === "station" ||
    cat === "stations" ||
    upper.includes("ISS") ||
    upper.includes("ZARYA") ||
    upper.includes("TIANHE") ||
    upper.includes("TIANGONG") ||
    upper.includes("CSS")
  ) {
    return "station";
  }
  if (
    cat === "telescope" ||
    cat === "science" ||
    cat === "astronomy" ||
    upper.includes("HST") ||
    upper.includes("HUBBLE")
  ) {
    return "telescope";
  }
  if (
    cat === "weather" ||
    cat === "geo" ||
    upper.includes("NOAA") ||
    upper.includes("HIMAWARI") ||
    upper.includes("SUOMI") ||
    upper.includes("GOES") ||
    upper.includes("METEOSAT") ||
    upper.includes("METOP") ||
    upper.includes("FENGYUN")
  ) {
    return "weather";
  }
  return "leo";
}

/**
 * Returns RGBA floats + marker pixel size + label priority for each satellite tier.
 */
export function getSatelliteVisualStyle(sat: Pick<TwinSatelliteItem, "name" | "category">): {
  readonly tier: SatelliteVisualTier;
  readonly rgb: readonly [number, number, number];
  readonly trackRgba: readonly [number, number, number, number];
  readonly sizePx: number;
  readonly priority: number;
} {
  const tier = classifySatelliteVisualTier(sat.name, sat.category);
  const upper = sat.name.toUpperCase();
  if (tier === "station") {
    const isIss = upper.includes("ISS") || upper.includes("ZARYA");
    return {
      tier,
      rgb: isIss ? [0.22, 0.85, 1.0] : [0.99, 0.78, 0.25],
      trackRgba: isIss ? [0.22, 0.82, 0.98, 0.72] : [0.98, 0.75, 0.24, 0.62],
      sizePx: isIss ? 13.5 : 12.2,
      priority: isIss ? 0 : 1,
    };
  }
  if (tier === "telescope") {
    return {
      tier,
      rgb: [0.92, 0.56, 0.99],
      trackRgba: [0.88, 0.52, 0.98, 0.58],
      sizePx: 11.8,
      priority: 2,
    };
  }
  if (tier === "weather") {
    const isHimawari = upper.includes("HIMAWARI");
    const isNoaa = upper.includes("NOAA-20") || upper.includes("NOAA-21");
    return {
      tier,
      rgb: [0.22, 0.86, 0.68],
      trackRgba: [0.22, 0.82, 0.65, isHimawari || isNoaa ? 0.52 : 0.34],
      sizePx: isHimawari || isNoaa ? 11.2 : 9.8,
      priority: isHimawari || isNoaa ? 3 : 4,
    };
  }
  return {
    tier,
    rgb: [0.75, 0.52, 0.99],
    trackRgba: [0.65, 0.55, 0.98, 0.32],
    sizePx: 9.2,
    priority: 5,
  };
}

/**
 * Parses `/api/globe/satellites` responses cleanly across both SGP4 live payloads
 * and reference fallback payloads.
 */
export function parseSatellitesEnvelope(payload: unknown): ParsedSatellitesEnvelope | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return null;
  }
  const root = payload as Record<string, unknown>;
  const rawItems = Array.isArray(root["items"]) ? root["items"] : [];
  const mode = asMode(root["mode"]);
  const source = typeof root["source"] === "string" ? root["source"] : "satellites";
  const fetchedAt = typeof root["fetchedAt"] === "string" ? root["fetchedAt"] : "";
  const staleReason = typeof root["staleReason"] === "string" ? root["staleReason"] : null;

  const items: TwinSatelliteItem[] = [];
  for (let idx = 0; idx < rawItems.length; idx += 1) {
    const raw = rawItems[idx];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      continue;
    }
    const sat = raw as Record<string, unknown>;
    const lat = asFiniteNumber(sat["lat"]);
    const lon = asFiniteNumber(sat["lon"]);
    if (lat === null || lon === null || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
      continue;
    }

    const altitudeKm =
      asFiniteNumber(sat["altitudeKm"]) ??
      asFiniteNumber(sat["altKm"]) ??
      420;
    const velocityKms =
      asFiniteNumber(sat["velocityKms"]) ??
      asFiniteNumber(sat["speedKms"]) ??
      null;
    const inclinationDeg =
      asFiniteNumber(sat["inclinationDeg"]) ??
      asFiniteNumber(sat["inclination"]) ??
      null;
    const periodMinutes =
      asFiniteNumber(sat["periodMin"]) ??
      asFiniteNumber(sat["periodMinutes"]) ??
      null;
    const noradId =
      asFiniteNumber(sat["noradId"]) ??
      asFiniteNumber(sat["catId"]) ??
      null;

    const rawTrack = Array.isArray(sat["orbitTrack"])
      ? sat["orbitTrack"]
      : Array.isArray(sat["track"])
        ? sat["track"]
        : [];
    const track: TwinSatelliteTrackPoint[] = [];
    for (const rawPt of rawTrack) {
      if (!rawPt || typeof rawPt !== "object" || Array.isArray(rawPt)) {
        continue;
      }
      const pt = rawPt as Record<string, unknown>;
      const ptLat = asFiniteNumber(pt["lat"]);
      const ptLon = asFiniteNumber(pt["lon"]);
      if (ptLat === null || ptLon === null || ptLat < -90 || ptLat > 90 || ptLon < -180 || ptLon > 180) {
        continue;
      }
      const ptAlt = asFiniteNumber(pt["altKm"]) ?? asFiniteNumber(pt["altitudeKm"]);
      track.push(ptAlt !== null ? { lon: ptLon, lat: ptLat, altKm: ptAlt } : { lon: ptLon, lat: ptLat });
    }

    const name =
      typeof sat["name"] === "string" && sat["name"].trim().length > 0
        ? sat["name"].trim()
        : `SAT-${noradId ?? idx + 1}`;
    const id =
      typeof sat["id"] === "string" && sat["id"].trim().length > 0
        ? sat["id"].trim()
        : noradId !== null
          ? `norad-${Math.round(noradId)}`
          : `sat-${idx + 1}`;
    const category =
      typeof sat["category"] === "string" && sat["category"].trim().length > 0
        ? sat["category"].trim()
        : typeof sat["group"] === "string" && sat["group"].trim().length > 0
          ? sat["group"].trim()
          : classifySatelliteVisualTier(name);
    const epochIso =
      typeof sat["epochIso"] === "string"
        ? sat["epochIso"]
        : typeof sat["epoch"] === "string"
          ? sat["epoch"]
          : null;

    const orbitRegime =
      typeof sat["orbitRegime"] === "string" && sat["orbitRegime"].trim().length > 0
        ? sat["orbitRegime"].trim()
        : null;

    items.push({
      id,
      noradId: noradId !== null ? Math.round(noradId) : null,
      name,
      category,
      orbitRegime,
      lon,
      lat,
      altitudeKm: Math.max(120, altitudeKm),
      velocityKms,
      inclinationDeg,
      periodMinutes,
      epochIso,
      mode,
      track,
    });
  }

  return { mode, source, fetchedAt, staleReason, items };
}

function isSafeSameOriginRadarTemplate(template: string): boolean {
  if (
    !template.startsWith("/api/globe/weather/tile/") ||
    template.includes("..") ||
    template.includes("://") ||
    /[\u0000-\u0020\u007f]/.test(template)
  ) {
    return false;
  }
  return template.includes("{z}") && template.includes("{x}") && template.includes("{y}");
}

/**
 * Parses `/api/globe/weather` and returns a validated RainViewer precipitation radar
 * raster tile URL template. Prefers the server's same-origin proxy `tileUrlTemplate`
 * (`/api/globe/weather/tile/{z}/{x}/{y}.png?path=...`, zero new CSP origins!) and falls
 * back fail-closed to strict `validateRadarHostUrl` host verification if absent.
 */
export function parseWeatherRadarEnvelope(
  payload: unknown,
  allowedHosts: readonly string[] = DEFAULT_RADAR_ALLOWED_HOSTS,
): ParsedWeatherRadarFrame | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return null;
  }
  const root = payload as Record<string, unknown>;
  const rawItems = Array.isArray(root["items"]) ? root["items"] : [];
  if (rawItems.length === 0) {
    return null;
  }

  const mode = asMode(root["mode"]);
  const source = typeof root["source"] === "string" ? root["source"] : "rainviewer-public-radar";

  interface CandidateFrame {
    readonly id: string;
    readonly kind: "observed" | "nowcast";
    readonly timestamp: string;
    readonly host: string;
    readonly tilePath: string;
    readonly urlTemplate: string;
  }

  const validFrames: CandidateFrame[] = [];
  for (const raw of rawItems) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      continue;
    }
    const rec = raw as Record<string, unknown>;
    const hostRaw = typeof rec["host"] === "string" ? rec["host"].trim().replace(/\/+$/, "") : "";
    const tilePathRaw = typeof rec["tilePath"] === "string" ? rec["tilePath"].trim() : "";
    const timestamp = typeof rec["timestamp"] === "string" ? rec["timestamp"].trim() : "";
    const sameOriginTemplateRaw =
      typeof rec["tileUrlTemplate"] === "string" ? rec["tileUrlTemplate"].trim() : "";
    if (!timestamp) {
      continue;
    }

    let urlTemplate = "";
    if (sameOriginTemplateRaw && isSafeSameOriginRadarTemplate(sameOriginTemplateRaw)) {
      urlTemplate = sameOriginTemplateRaw;
    } else {
      if (!hostRaw || !tilePathRaw.startsWith("/") || tilePathRaw.includes("..")) {
        continue;
      }
      // Strict allow-listed HTTPS radar host check (REQ-PG-XSEC-003).
      const probeUrl = `${hostRaw}${tilePathRaw}/256/2/0/0/2/1_1.png`;
      if (!validateRadarHostUrl(probeUrl, allowedHosts)) {
        continue;
      }
      urlTemplate = `${hostRaw}${tilePathRaw}/256/{z}/{x}/{y}/2/1_1.png`;
    }

    const kind = rec["kind"] === "nowcast" ? "nowcast" : "observed";
    const id = typeof rec["id"] === "string" && rec["id"].trim().length > 0 ? rec["id"].trim() : `radar:${timestamp}`;
    validFrames.push({ id, kind, timestamp, host: hostRaw, tilePath: tilePathRaw, urlTemplate });
  }

  if (validFrames.length === 0) {
    return null;
  }

  // Prefer the newest observed precipitation radar sweep; fall back to latest frame if only nowcast exists.
  const observed = validFrames.filter((f) => f.kind === "observed");
  const chosen = observed.length > 0 ? observed[observed.length - 1]! : validFrames[validFrames.length - 1]!;

  return {
    id: chosen.id,
    kind: chosen.kind,
    timestamp: chosen.timestamp,
    host: chosen.host,
    tilePath: chosen.tilePath,
    urlTemplate: chosen.urlTemplate,
    mode,
    source,
    frameCount: validFrames.length,
  };
}

/**
 * Extracts validated `deepSkyTargets` from `/api/globe/solar` response, falling back
 * cleanly to `FALLBACK_ROMAN_FIRST_LIGHT_TARGETS` when absent or empty.
 */
export function extractDeepSkyTargetsFromSolarEnvelope(
  envelope: unknown,
): readonly DeepSkyTargetItem[] {
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) {
    return FALLBACK_ROMAN_FIRST_LIGHT_TARGETS;
  }
  const root = envelope as Record<string, unknown>;
  const rawTargets = Array.isArray(root["deepSkyTargets"]) ? root["deepSkyTargets"] : null;
  if (!rawTargets || rawTargets.length === 0) {
    return FALLBACK_ROMAN_FIRST_LIGHT_TARGETS;
  }

  const parsed: DeepSkyTargetItem[] = [];
  for (const raw of rawTargets) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      continue;
    }
    const rec = raw as Record<string, unknown>;
    const id = typeof rec["id"] === "string" ? rec["id"].trim() : "";
    const name = typeof rec["name"] === "string" ? rec["name"].trim() : "";
    const raDeg = asFiniteNumber(rec["raDeg"]);
    const decDeg = asFiniteNumber(rec["decDeg"]);
    if (!id || !name || raDeg === null || decDeg === null || decDeg < -90 || decDeg > 90) {
      continue;
    }

    let unitDirEcliptic = equatorialRaDecToEclipticUnit(raDeg, decDeg);
    const rawVec = rec["unitDirEcliptic"];
    if (rawVec && typeof rawVec === "object" && !Array.isArray(rawVec)) {
      const v = rawVec as Record<string, unknown>;
      const vx = asFiniteNumber(v["x"]);
      const vy = asFiniteNumber(v["y"]);
      const vz = asFiniteNumber(v["z"]);
      if (vx !== null && vy !== null && vz !== null) {
        const len = Math.hypot(vx, vy, vz);
        if (len > 0.5 && len < 1.5) {
          unitDirEcliptic = { x: vx / len, y: vy / len, z: vz / len };
        }
      }
    }

    const rawUrl = typeof rec["nasaGalleryUrl"] === "string" ? rec["nasaGalleryUrl"].trim() : "";
    const nasaGalleryUrl = rawUrl && validateExternalEntityUrl(rawUrl) ? rawUrl : "";

    parsed.push({
      id,
      name,
      shortLabel: abbreviateDeepSkyLabel(name),
      raDeg,
      decDeg,
      unitDirEcliptic,
      constellation: typeof rec["constellation"] === "string" ? rec["constellation"].trim() : "Deep Sky",
      distanceLabel: typeof rec["distanceLabel"] === "string" ? rec["distanceLabel"].trim() : "Extragalactic",
      releaseDate: typeof rec["releaseDate"] === "string" ? rec["releaseDate"].trim() : "2026-12-07",
      summary: typeof rec["summary"] === "string" ? rec["summary"].trim() : "Nancy Grace Roman Space Telescope first-light target.",
      nasaGalleryUrl,
    });
  }

  return parsed.length > 0 ? parsed : FALLBACK_ROMAN_FIRST_LIGHT_TARGETS;
}

/**
 * Formats J2000 Right Ascension (0..360 deg) into standard sexagesimal `HHh MMm` plus degrees.
 */
export function formatRightAscension(raDeg: number): string {
  if (!Number.isFinite(raDeg)) return "—";
  const norm = ((raDeg % 360) + 360) % 360;
  const totalHours = norm / 15;
  const hours = Math.floor(totalHours);
  const mins = Math.round((totalHours - hours) * 60);
  const carryH = mins === 60 ? (hours + 1) % 24 : hours;
  const finalM = mins === 60 ? 0 : mins;
  return `${String(carryH).padStart(2, "0")}h ${String(finalM).padStart(2, "0")}m (${norm.toFixed(2)}°)`;
}

/**
 * Formats J2000 Declination (-90..+90 deg) into standard sexagesimal `±DD° MM'` plus degrees.
 */
export function formatDeclination(decDeg: number): string {
  if (!Number.isFinite(decDeg)) return "—";
  const sign = decDeg >= 0 ? "+" : "−";
  const abs = Math.abs(decDeg);
  const deg = Math.floor(abs);
  const arcMin = Math.round((abs - deg) * 60);
  const carryD = arcMin === 60 ? deg + 1 : deg;
  const finalM = arcMin === 60 ? 0 : arcMin;
  return `${sign}${carryD}° ${String(finalM).padStart(2, "0")}' (${decDeg >= 0 ? "+" : ""}${decDeg.toFixed(2)}°)`;
}

/**
 * Formats geographic ground-track coordinates cleanly as `27.47° S, 153.03° E`.
 */
export function formatGroundLatLon(latDeg: number, lonDeg: number): string {
  if (!Number.isFinite(latDeg) || !Number.isFinite(lonDeg)) return "—";
  const latStr = `${Math.abs(latDeg).toFixed(2)}° ${latDeg >= 0 ? "N" : "S"}`;
  const lonStr = `${Math.abs(lonDeg).toFixed(2)}° ${lonDeg >= 0 ? "E" : "W"}`;
  return `${latStr}, ${lonStr}`;
}
