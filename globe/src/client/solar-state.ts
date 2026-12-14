/**
 * Pure ES2022 state, 3D camera math, Orrery/True-AU projection, time-warp,
 * and PACT §25 latency telemetry helpers for the unified 4D Solar System view.
 * Zero DOM globals so both browser bundles and Node client tests import cleanly.
 */
import {
  parseStrictUtcImageryDate,
  type CelestialBodyId,
} from "../slices/ux/url-hash-state.js";

export type GlobeViewMode = "system" | "earth";
export type SolarScaleMode = "orrery" | "true-au";
export type SolarBodyKind = "star" | "planet" | "dwarf" | "moon" | "spacecraft";
export type PactAutonomyTier = "earth-local" | "cislunar" | "inner-solar" | "deep-space";

export interface Vec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface OrbitPathPointLike {
  readonly xAu: number;
  readonly yAu: number;
  readonly zAu: number;
}

export interface SolarRingMetadataLike {
  readonly innerRadiusMultiplier: number;
  readonly outerRadiusMultiplier: number;
  readonly tiltDeg: number;
  readonly color: string;
  readonly opacity: number;
}

export interface SolarBodyMetadataLike {
  readonly id: string;
  readonly name: string;
  readonly kind: SolarBodyKind;
  readonly parentId: string | null;
  readonly color: string;
  readonly accentColor: string;
  readonly radiusKm: number;
  readonly hasSurfaceGlobe: boolean;
  readonly hasRings?: boolean;
  readonly rings?: SolarRingMetadataLike;
  readonly knownMoonCount?: number;
  readonly orbitalPeriodDays: number;
  readonly axialTiltDeg: number;
  readonly summary: string;
}

export interface SolarBodyStateLike {
  readonly id: string;
  readonly name: string;
  readonly kind: SolarBodyKind;
  readonly parentId: string | null;
  readonly xAu: number;
  readonly yAu: number;
  readonly zAu: number;
  readonly parentRelXAu: number | null;
  readonly parentRelYAu: number | null;
  readonly parentRelZAu: number | null;
  readonly parentDistanceKm: number | null;
  readonly heliocentricAu: number;
  readonly earthDistanceAu: number;
  readonly earthDistanceKm: number;
  readonly oneWayLightSeconds: number;
  readonly orbitalSpeedKms: number;
  readonly pactAutonomyTier: PactAutonomyTier;
  readonly hasSurfaceGlobe: boolean;
  readonly phaseFraction?: number;
}

export interface SolarSpaceWeatherSummaryLike {
  readonly kind: "space-weather";
  readonly id: string;
  readonly mode: "live" | "degraded" | "reference";
  readonly kpIndex: number | null;
  readonly solarWindKms: number | null;
  readonly protonDensity: number | null;
  readonly xrayFluxWm2: number | null;
  readonly xrayClass: string | null;
  readonly stormScale: string;
  readonly rScale: string;
  readonly fetchedAt: string;
  readonly source: string;
}

export interface SolarApiEnvelopeLike {
  readonly mode: "live" | "degraded" | "reference";
  readonly source: string;
  readonly fetchedAt: string;
  readonly staleReason: string | null;
  readonly items: readonly Record<string, unknown>[];
}

export interface TimeWarpPreset {
  readonly id: string;
  readonly label: string;
  readonly shortLabel: string;
  readonly multiplier: number;
}

export const SOLAR_TIME_WARP_PRESETS: readonly TimeWarpPreset[] = [
  { id: "live", label: "Live 1×", shortLabel: "1×", multiplier: 1 },
  { id: "hour", label: "1 hr/s", shortLabel: "1h", multiplier: 3_600 },
  { id: "day", label: "1 day/s", shortLabel: "1d", multiplier: 86_400 },
  { id: "month", label: "30 days/s", shortLabel: "30d", multiplier: 30 * 86_400 },
  { id: "year", label: "1 yr/s", shortLabel: "1y", multiplier: 365.25 * 86_400 },
];

export const MIN_CAMERA_ZOOM = 0.35;
export const MAX_CAMERA_ZOOM = 25;
export const BASE_CAMERA_DISTANCE = 540;
export const TRUE_AU_SCENE_UNITS = 92;

const ORRERY_LOG_K = 2.15;
const ORRERY_LOG_NORM = TRUE_AU_SCENE_UNITS / Math.log1p(ORRERY_LOG_K);

export interface InitialGlobeViewResolution {
  readonly viewMode: GlobeViewMode;
  readonly focusBodyId: string;
  readonly openInspector: boolean;
}

/**
 * Resolves initial route + URL hash into unified Solar System vs Earth 4D surface mode.
 * - `#gv=b:earth` opens Earth 4D directly.
 * - `#gv=b:moon` / `#gv=b:mars` open the live 3D Solar System smoothly focused on Moon / Mars.
 * - `#gv=b:system` opens the live 3D Solar System overview.
 * - Without a hash `b:` token, `data-default-body="earth"` (/map) opens Earth 4D;
 *   all other defaults (/globe and /globe/system) open the live 3D Solar System.
 */
export function resolveInitialGlobeView(
  defaultBodyAttr: string | undefined,
  hashBody: CelestialBodyId | null | undefined,
): InitialGlobeViewResolution {
  if (hashBody === "earth") {
    return { viewMode: "earth", focusBodyId: "earth", openInspector: false };
  }
  if (hashBody === "moon" || hashBody === "mars") {
    return { viewMode: "system", focusBodyId: hashBody, openInspector: true };
  }
  if (hashBody === "system") {
    return { viewMode: "system", focusBodyId: "sun", openInspector: false };
  }
  if (defaultBodyAttr?.trim().toLowerCase() === "earth") {
    return { viewMode: "earth", focusBodyId: "earth", openInspector: false };
  }
  return { viewMode: "system", focusBodyId: "sun", openInspector: false };
}

/**
 * Maps a heliocentric distance (AU) to smooth, strictly monotonic scene radius in Orrery mode.
 * Keeps Sun, Mercury..Neptune, Pluto, Ceres, and Voyager 1 all clearly distinct and clickable at once.
 */
export function mapOrreryRadius(rAu: number): number {
  if (!Number.isFinite(rAu) || rAu <= 0) {
    return 0;
  }
  return ORRERY_LOG_NORM * Math.log1p(rAu * ORRERY_LOG_K);
}

/**
 * Maps a 3D heliocentric J2000 position (AU) into 3D scene units for either Orrery or True AU mode.
 */
export function mapHeliocentricAuToScene(
  xAu: number,
  yAu: number,
  zAu: number,
  scaleMode: SolarScaleMode,
): Vec3 {
  if (scaleMode === "true-au") {
    return {
      x: xAu * TRUE_AU_SCENE_UNITS,
      y: yAu * TRUE_AU_SCENE_UNITS,
      z: zAu * TRUE_AU_SCENE_UNITS,
    };
  }
  const rAu = Math.hypot(xAu, yAu, zAu);
  if (rAu < 1e-9) {
    return { x: 0, y: 0, z: 0 };
  }
  const mappedR = mapOrreryRadius(rAu);
  const ratio = mappedR / rAu;
  return {
    x: xAu * ratio,
    y: yAu * ratio,
    z: zAu * ratio,
  };
}

/**
 * Visual satellite orbit radius (scene units) around parent planet in Orrery mode,
 * keeping natural moons & JWST clearly visible outside the parent sphere (and Saturn's rings)
 * while preserving exact real-time 3D parent-relative phase direction.
 */
const ORRERY_SATELLITE_RADIUS_MAP: Readonly<Record<string, number>> = {
  moon: 12.0,
  jwst: 16.5,
  roman: 19.8,
  phobos: 6.2,
  deimos: 9.2,
  io: 13.0,
  europa: 16.2,
  ganymede: 19.8,
  callisto: 24.0,
  enceladus: 19.5,
  titan: 25.5,
};

export function getOrrerySatelliteOffsetRadius(bodyId: string, parentRelativeAu: number): number {
  const fixed = ORRERY_SATELLITE_RADIUS_MAP[bodyId];
  if (fixed !== undefined) {
    return fixed;
  }
  return Math.max(8, Math.min(26, 8 + Math.log1p(Math.max(0, parentRelativeAu) * 400) * 4));
}

export function resolveVisualParentId(body: Pick<SolarBodyStateLike, "id" | "parentId">): string | null {
  if (typeof body.parentId === "string" && body.parentId.length > 0 && body.parentId !== "sun") {
    return body.parentId;
  }
  if (body.id === "moon" || body.id === "jwst" || body.id === "roman") {
    return "earth";
  }
  if (body.id === "phobos" || body.id === "deimos") {
    return "mars";
  }
  if (body.id === "io" || body.id === "europa" || body.id === "ganymede" || body.id === "callisto") {
    return "jupiter";
  }
  if (body.id === "titan" || body.id === "enceladus") {
    return "saturn";
  }
  return null;
}

/**
 * Maps a parent-relative 3D offset (AU) of a moon/satellite into scene space around parentPos.
 */
export function mapMoonLocalOffsetToScene(
  bodyId: string,
  relXAu: number,
  relYAu: number,
  relZAu: number,
  parentPos: Vec3,
  scaleMode: SolarScaleMode,
): Vec3 {
  if (scaleMode === "true-au") {
    return {
      x: parentPos.x + relXAu * TRUE_AU_SCENE_UNITS,
      y: parentPos.y + relYAu * TRUE_AU_SCENE_UNITS,
      z: parentPos.z + relZAu * TRUE_AU_SCENE_UNITS,
    };
  }
  const relLen = Math.hypot(relXAu, relYAu, relZAu);
  const visualR = getOrrerySatelliteOffsetRadius(bodyId, relLen);
  if (relLen > 1e-12) {
    const k = visualR / relLen;
    return {
      x: parentPos.x + relXAu * k,
      y: parentPos.y + relYAu * k,
      z: parentPos.z + relZAu * k,
    };
  }
  const pr = Math.hypot(parentPos.x, parentPos.y, parentPos.z) || 1;
  return {
    x: parentPos.x + (parentPos.x / pr) * visualR,
    y: parentPos.y + (parentPos.y / pr) * visualR,
    z: parentPos.z,
  };
}

/**
 * Maps an entire snapshot of bodies into 3D scene coordinates, preserving parent-relative
 * moon & L2 spacecraft orbit geometry cleanly in Orrery mode and exact physical scale in True AU mode.
 */
export function mapSolarBodiesToScenePositions(
  bodies: readonly SolarBodyStateLike[],
  scaleMode: SolarScaleMode,
): ReadonlyMap<string, Vec3> {
  const byId = new Map<string, SolarBodyStateLike>();
  for (const b of bodies) {
    byId.set(b.id, b);
  }
  const positions = new Map<string, Vec3>();

  // Pass 1: primary heliocentric bodies (Sun, planets, dwarf planets, heliocentric spacecraft)
  for (const b of bodies) {
    const parentId = resolveVisualParentId(b);
    if (!parentId) {
      positions.set(b.id, mapHeliocentricAuToScene(b.xAu, b.yAu, b.zAu, scaleMode));
    }
  }

  // Pass 2: natural satellites & Earth-L2 spacecraft
  for (const b of bodies) {
    const parentId = resolveVisualParentId(b);
    if (!parentId) {
      continue;
    }
    const parentBody = byId.get(parentId);
    const parentPos = positions.get(parentId);
    if (scaleMode === "true-au" || !parentBody || !parentPos) {
      positions.set(b.id, mapHeliocentricAuToScene(b.xAu, b.yAu, b.zAu, scaleMode));
      continue;
    }
    const dx = b.parentRelXAu !== null ? b.parentRelXAu : b.xAu - parentBody.xAu;
    const dy = b.parentRelYAu !== null ? b.parentRelYAu : b.yAu - parentBody.yAu;
    const dz = b.parentRelZAu !== null ? b.parentRelZAu : b.zAu - parentBody.zAu;
    positions.set(b.id, mapMoonLocalOffsetToScene(b.id, dx, dy, dz, parentPos, scaleMode));
  }

  return positions;
}

export interface SolarCameraState {
  readonly target: Vec3;
  readonly azimuthRad: number;
  readonly pitchRad: number;
  readonly zoom: number;
}

export interface ProjectedScreenPoint {
  readonly x: number;
  readonly y: number;
  readonly depth: number;
  readonly scale: number;
  readonly visible: boolean;
}

export interface CameraBasis {
  readonly eye: Vec3;
  readonly right: Vec3;
  readonly up: Vec3;
  readonly forward: Vec3;
  readonly focalPx: number;
  readonly halfW: number;
  readonly halfH: number;
}

export function clampCameraPitch(pitchRad: number): number {
  const maxPitch = (84 * Math.PI) / 180;
  return Math.max(-maxPitch, Math.min(maxPitch, pitchRad));
}

export function clampCameraZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) {
    return 1;
  }
  return Math.max(MIN_CAMERA_ZOOM, Math.min(MAX_CAMERA_ZOOM, zoom));
}

export function computeCameraBasis(
  camera: SolarCameraState,
  width: number,
  height: number,
  centerYFraction = 0.5,
): CameraBasis {
  const dist = BASE_CAMERA_DISTANCE / clampCameraZoom(camera.zoom);
  const cosP = Math.cos(camera.pitchRad);
  const sinP = Math.sin(camera.pitchRad);
  const cosA = Math.cos(camera.azimuthRad);
  const sinA = Math.sin(camera.azimuthRad);

  const eye: Vec3 = {
    x: camera.target.x + dist * cosP * cosA,
    y: camera.target.y + dist * cosP * sinA,
    z: camera.target.z + dist * sinP,
  };

  const fx = camera.target.x - eye.x;
  const fy = camera.target.y - eye.y;
  const fz = camera.target.z - eye.z;
  const fLen = Math.hypot(fx, fy, fz) || 1;
  const forward: Vec3 = { x: fx / fLen, y: fy / fLen, z: fz / fLen };

  const rx = forward.y;
  const ry = -forward.x;
  const rLen = Math.hypot(rx, ry) || 1;
  const right: Vec3 = { x: rx / rLen, y: ry / rLen, z: 0 };

  const up: Vec3 = {
    x: right.y * forward.z - right.z * forward.y,
    y: right.z * forward.x - right.x * forward.z,
    z: right.x * forward.y - right.y * forward.x,
  };

  const minDim = Math.max(160, Math.min(width, height));
  const focalPx = minDim * 0.98;
  return {
    eye,
    right,
    up,
    forward,
    focalPx,
    halfW: width * 0.5,
    halfH: height * centerYFraction,
  };
}

export function projectWorldPoint(point: Vec3, basis: CameraBasis): ProjectedScreenPoint {
  const dx = point.x - basis.eye.x;
  const dy = point.y - basis.eye.y;
  const dz = point.z - basis.eye.z;

  const camZ = dx * basis.forward.x + dy * basis.forward.y + dz * basis.forward.z;
  if (camZ <= 2) {
    return { x: 0, y: 0, depth: camZ, scale: 0, visible: false };
  }
  const camX = dx * basis.right.x + dy * basis.right.y + dz * basis.right.z;
  const camY = dx * basis.up.x + dy * basis.up.y + dz * basis.up.z;

  const scale = basis.focalPx / camZ;
  return {
    x: basis.halfW + camX * scale,
    y: basis.halfH - camY * scale,
    depth: camZ,
    scale,
    visible: true,
  };
}

export function recommendedFocusZoomForBody(bodyId: string, kind: SolarBodyKind): number {
  if (bodyId === "sun") {
    return 0.85;
  }
  if (kind === "moon") {
    return 10.5;
  }
  if (bodyId === "saturn" || bodyId === "jupiter") {
    return 5.6;
  }
  if (bodyId === "earth" || bodyId === "mars") {
    return 6.6;
  }
  if (kind === "spacecraft") {
    return 4.2;
  }
  return 4.8;
}

export function formatLightTimeSeconds(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return "0 ms";
  }
  if (seconds < 1) {
    return `${Math.round(seconds * 1000)} ms`;
  }
  if (seconds < 60) {
    return `${seconds.toFixed(2)} s`;
  }
  if (seconds < 3600) {
    const mins = Math.floor(seconds / 60);
    const remSec = Math.round(seconds % 60);
    return remSec === 60 ? `${mins + 1}m 00s` : `${mins}m ${String(remSec).padStart(2, "0")}s`;
  }
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  return `${hrs}h ${String(mins).padStart(2, "0")}m`;
}

export function formatEarthDistance(au: number, km: number): string {
  if (!Number.isFinite(au) || !Number.isFinite(km)) {
    return "n/a";
  }
  if (km < 1) {
    return "0 km (Reference Frame)";
  }
  if (km < 2_000_000) {
    return `${Math.round(km).toLocaleString("en-US")} km (${au.toFixed(4)} AU)`;
  }
  const mkm = km / 1_000_000;
  const auFmt = au >= 100 ? au.toFixed(1) : au >= 10 ? au.toFixed(2) : au.toFixed(3);
  return `${auFmt} AU · ${mkm >= 1000 ? `${(mkm / 1000).toFixed(2)} Bkm` : `${mkm.toFixed(1)} Mkm`}`;
}

export function formatHeliocentricAu(au: number): string {
  if (!Number.isFinite(au) || au < 1e-4) {
    return "0.000 AU (Origin)";
  }
  if (au >= 100) {
    return `${au.toFixed(1)} AU`;
  }
  if (au >= 10) {
    return `${au.toFixed(2)} AU`;
  }
  return `${au.toFixed(3)} AU`;
}

export interface PactLatencyTierDescription {
  readonly badgeText: string;
  readonly badgeClass: string;
  readonly headline: string;
  readonly explanation: string;
}

export function describePactAutonomyTier(tier: PactAutonomyTier): PactLatencyTierDescription {
  switch (tier) {
    case "earth-local":
      return {
        badgeText: "EARTH-LOCAL (< 100 ms)",
        badgeClass: "pg-badge pg-badge-tier-local",
        headline: "Direct 300 ms Deadman Teleop",
        explanation:
          "Sub-100 ms terrestrial link supports PACT §25 human-in-the-loop 300 ms deadman teleoperation and real-time operator E-Stop.",
      };
    case "cislunar":
      return {
        badgeText: "CISLUNAR (~1.3 s c)",
        badgeClass: "pg-badge pg-badge-tier-cislunar",
        headline: "Supervised Local Autonomy",
        explanation:
          "2.6 s round-trip light-time exceeds 300 ms deadman teleop; requires PACT §25 bounded local safety envelopes with Earth supervisory audit.",
      };
    case "inner-solar":
      return {
        badgeText: "INNER SOLAR (3–25 min c)",
        badgeClass: "pg-badge pg-badge-tier-inner",
        headline: "Bounded Local Autonomy Mandate",
        explanation:
          "Multi-minute light-time makes joystick teleop physically impossible; agents execute under pre-signed PACT §25 local autonomy mandates.",
      };
    case "deep-space":
      return {
        badgeText: "DEEP SPACE (> 30 min c)",
        badgeClass: "pg-badge pg-badge-tier-deep",
        headline: "Sovereign Local Mandate Execution",
        explanation:
          "Multi-hour one-way light-time requires autonomous fault recovery and verifiable PACT mandate bounds with asynchronous Earth audit logs.",
      };
  }
}

export function formatUtcClockTimestamp(date: Date): string {
  const y = String(date.getUTCFullYear()).padStart(4, "0");
  const mo = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  const h = String(date.getUTCHours()).padStart(2, "0");
  const mi = String(date.getUTCMinutes()).padStart(2, "0");
  const s = String(date.getUTCSeconds()).padStart(2, "0");
  return `${y}-${mo}-${d} ${h}:${mi}:${s} UTC`;
}

let cachedLocalHmFormatter: Intl.DateTimeFormat | null | undefined;

function getDefaultLocalHmFormatter(): Intl.DateTimeFormat | null {
  if (cachedLocalHmFormatter !== undefined) {
    return cachedLocalHmFormatter;
  }
  try {
    cachedLocalHmFormatter = new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
  } catch {
    cachedLocalHmFormatter = null;
  }
  return cachedLocalHmFormatter;
}

export function formatLocalTimeHm(date: Date, timeZone?: string): string {
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) {
    return "--:--";
  }
  try {
    const formatter = timeZone
      ? new Intl.DateTimeFormat("en-GB", {
          hour: "2-digit",
          minute: "2-digit",
          hourCycle: "h23",
          timeZone,
        })
      : getDefaultLocalHmFormatter();
    if (formatter) {
      const parts = formatter.formatToParts(date);
      const hh = parts.find((p) => p.type === "hour")?.value;
      const mm = parts.find((p) => p.type === "minute")?.value;
      if (hh && mm) {
        const normalizedH = hh === "24" ? "00" : hh.padStart(2, "0");
        return `${normalizedH}:${mm.padStart(2, "0")}`;
      }
    }
  } catch {
    // Fallback to local Date getters when Intl timeZone lookup is unavailable.
  }
  const h = String(date.getHours()).padStart(2, "0");
  const mi = String(date.getMinutes()).padStart(2, "0");
  return `${h}:${mi}`;
}

export function formatUtcAndLocalClockTimestamp(date: Date, timeZone?: string): string {
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) {
    return "---- -- -- --:-- UTC · --:-- Local";
  }
  const y = String(date.getUTCFullYear()).padStart(4, "0");
  const mo = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  const h = String(date.getUTCHours()).padStart(2, "0");
  const mi = String(date.getUTCMinutes()).padStart(2, "0");
  const localHm = formatLocalTimeHm(date, timeZone);
  return `${y}-${mo}-${d} ${h}:${mi} UTC · ${localHm} Local`;
}

/**
 * Applies a strict UTC calendar date (`YYYY-MM-DD`) while preserving the UTC time-of-day
 * (`HH:MM:SS.sss`) from `referenceUtc` rather than forcing `12:00:00Z`.
 */
export function applyUtcDatePreservingTimeOfDay(
  dateYmd: string,
  referenceUtc: Date = new Date(),
): Date {
  const safeRef =
    referenceUtc instanceof Date && Number.isFinite(referenceUtc.getTime())
      ? referenceUtc
      : new Date();
  const validYmd = parseStrictUtcImageryDate(dateYmd);
  if (!validYmd) {
    return new Date(safeRef.getTime());
  }
  const year = Number(validYmd.slice(0, 4));
  const month = Number(validYmd.slice(5, 7));
  const day = Number(validYmd.slice(8, 10));
  const result = new Date(0);
  result.setUTCFullYear(year, month - 1, day);
  result.setUTCHours(
    safeRef.getUTCHours(),
    safeRef.getUTCMinutes(),
    safeRef.getUTCSeconds(),
    safeRef.getUTCMilliseconds(),
  );
  return result;
}

export function extractSpaceWeatherFromSolarEnvelope(
  envelope: SolarApiEnvelopeLike | null | undefined,
): SolarSpaceWeatherSummaryLike | null {
  if (!envelope || !Array.isArray(envelope.items)) {
    return null;
  }
  const weatherItem = envelope.items.find((item) => item["kind"] === "space-weather");
  if (!weatherItem) {
    return null;
  }
  const modeRaw = weatherItem["mode"];
  const mode: "live" | "degraded" | "reference" =
    modeRaw === "live" || modeRaw === "degraded" || modeRaw === "reference" ? modeRaw : envelope.mode;
  return {
    kind: "space-weather",
    id: typeof weatherItem["id"] === "string" ? weatherItem["id"] : "noaa-swpc",
    mode,
    kpIndex: typeof weatherItem["kpIndex"] === "number" && Number.isFinite(weatherItem["kpIndex"]) ? weatherItem["kpIndex"] : null,
    solarWindKms:
      typeof weatherItem["solarWindKms"] === "number" && Number.isFinite(weatherItem["solarWindKms"])
        ? weatherItem["solarWindKms"]
        : null,
    protonDensity:
      typeof weatherItem["protonDensity"] === "number" && Number.isFinite(weatherItem["protonDensity"])
        ? weatherItem["protonDensity"]
        : null,
    xrayFluxWm2:
      typeof weatherItem["xrayFluxWm2"] === "number" && Number.isFinite(weatherItem["xrayFluxWm2"])
        ? weatherItem["xrayFluxWm2"]
        : null,
    xrayClass: typeof weatherItem["xrayClass"] === "string" ? weatherItem["xrayClass"] : null,
    stormScale: typeof weatherItem["stormScale"] === "string" ? weatherItem["stormScale"] : "G0",
    rScale: typeof weatherItem["rScale"] === "string" ? weatherItem["rScale"] : "R0",
    fetchedAt: typeof weatherItem["fetchedAt"] === "string" ? weatherItem["fetchedAt"] : envelope.fetchedAt,
    source: typeof weatherItem["source"] === "string" ? weatherItem["source"] : envelope.source,
  };
}

export interface FormattedSpaceWeatherPill {
  readonly compactText: string;
  readonly fullText: string;
  readonly severity: "nominal" | "elevated" | "storm";
}

export function formatSpaceWeatherPill(weather: SolarSpaceWeatherSummaryLike | null): FormattedSpaceWeatherPill {
  if (!weather) {
    return {
      compactText: "Kp — · Solar",
      fullText: "NOAA SWPC Space Weather: loading...",
      severity: "nominal",
    };
  }
  const kpStr =
    typeof weather.kpIndex === "number" && Number.isFinite(weather.kpIndex)
      ? `Kp ${weather.kpIndex.toFixed(1)}`
      : "Kp —";
  const windStr =
    typeof weather.solarWindKms === "number" && Number.isFinite(weather.solarWindKms)
      ? `${Math.round(weather.solarWindKms)} km/s`
      : null;
  const xrayStr = weather.xrayClass && weather.xrayClass.trim().length > 0 ? weather.xrayClass.trim() : null;

  const compactParts = [kpStr];
  if (windStr) {
    compactParts.push(windStr);
  } else if (xrayStr) {
    compactParts.push(xrayStr);
  }

  const fullParts = [kpStr];
  if (windStr) {
    fullParts.push(`Wind ${windStr}`);
  }
  if (xrayStr) {
    fullParts.push(`X-Ray ${xrayStr}`);
  }
  if (weather.stormScale && weather.stormScale !== "G0") {
    fullParts.push(weather.stormScale);
  }
  if (weather.rScale && weather.rScale !== "R0") {
    fullParts.push(weather.rScale);
  }

  let severity: "nominal" | "elevated" | "storm" = "nominal";
  const kp = weather.kpIndex ?? 0;
  if (kp >= 5 || (xrayStr && (xrayStr.startsWith("X") || xrayStr.startsWith("M")))) {
    severity = "storm";
  } else if (kp >= 4 || (weather.solarWindKms ?? 0) >= 550) {
    severity = "elevated";
  }

  return {
    compactText: compactParts.join(" · "),
    fullText: fullParts.join(" · "),
    severity,
  };
}

export type LiveSunChannel = "304" | "171" | "195" | "off";

export type LiveSunMode = "live" | "loading" | "fallback" | "off";

export interface LiveSunState {
  readonly channel: LiveSunChannel;
  readonly mode: LiveSunMode;
  readonly wavelengthAngstrom: 304 | 171 | 195 | null;
  readonly label: string;
  readonly instrument: string;
  readonly loadedFrames: number;
  readonly totalFrames: number;
  readonly latestObservedAt: string | null;
  readonly currentFrameObservedAt: string | null;
}

export const LIVE_SUN_CHANNEL_ORDER: readonly LiveSunChannel[] = ["304", "171", "195", "off"];

export const LIVE_SUN_CROP_HALF_UV = 0.36;
export const LIVE_SUN_TEXTURE_SIZE = 512;
export const LIVE_SUN_DEFAULT_DISK_CENTER_UV: readonly [number, number] = [0.5, 0.5];
export const LIVE_SUN_DEFAULT_DISK_RADIUS_UV = 0.31;

export function isLiveSunChannel(value: unknown): value is LiveSunChannel {
  return value === "304" || value === "171" || value === "195" || value === "off";
}

export function nextLiveSunChannel(current: LiveSunChannel): LiveSunChannel {
  const idx = LIVE_SUN_CHANNEL_ORDER.indexOf(current);
  return LIVE_SUN_CHANNEL_ORDER[(idx + 1) % LIVE_SUN_CHANNEL_ORDER.length] ?? "304";
}

export function getLiveSunChannelId(channel: LiveSunChannel): number {
  if (channel === "304") return 1;
  if (channel === "171") return 2;
  if (channel === "195") return 3;
  return 0;
}

export function getLiveSunChannelWavelength(channel: LiveSunChannel): 304 | 171 | 195 | null {
  if (channel === "304") return 304;
  if (channel === "171") return 171;
  if (channel === "195") return 195;
  return null;
}

export function getLiveSunChannelLabel(channel: LiveSunChannel): string {
  switch (channel) {
    case "304":
      return "He II 304 Å · Chromosphere & Prominences";
    case "171":
      return "Fe IX/X 171 Å · Quiet Corona & Loops";
    case "195":
      return "Fe XII 195 Å · Active Regions & Corona";
    case "off":
      return "Procedural Solar Photosphere";
  }
}

export function createInitialLiveSunState(channel: LiveSunChannel = "304"): LiveSunState {
  return {
    channel,
    mode: channel === "off" ? "off" : "loading",
    wavelengthAngstrom: getLiveSunChannelWavelength(channel),
    label: getLiveSunChannelLabel(channel),
    instrument: "GOES-19 SUVI",
    loadedFrames: 0,
    totalFrames: 0,
    latestObservedAt: null,
    currentFrameObservedAt: null,
  };
}

export function formatLiveSunButtonLabel(channel: LiveSunChannel): string {
  if (channel === "off") {
    return "Sun Off";
  }
  return `Sun ${channel}Å`;
}

export function formatLiveSunUtcHm(isoTimestamp: string | null | undefined): string | null {
  if (typeof isoTimestamp !== "string" || isoTimestamp.trim().length === 0) {
    return null;
  }
  const ms = Date.parse(isoTimestamp);
  if (!Number.isFinite(ms)) {
    return null;
  }
  const dt = new Date(ms);
  const hh = String(dt.getUTCHours()).padStart(2, "0");
  const mm = String(dt.getUTCMinutes()).padStart(2, "0");
  return `${hh}:${mm} UTC`;
}

/**
 * Formats a concise human-readable readout for the Sun body inspector & space-weather drawer,
 * e.g. `GOES-19 SUVI 304 Å · 18:04 UTC`.
 */
export function formatLiveSunReadout(state: LiveSunState): string {
  if (state.channel === "off" || state.mode === "off") {
    return "Procedural Photosphere · Live EUV Off";
  }
  const prefix = `${state.instrument} ${state.channel} Å`;
  const hm = formatLiveSunUtcHm(state.currentFrameObservedAt ?? state.latestObservedAt);
  if (state.mode === "live" && hm) {
    return `${prefix} · ${hm}`;
  }
  if (state.mode === "loading") {
    return `${prefix} · Loading live frames...`;
  }
  return `${prefix} · Procedural Fallback`;
}

export const LIVE_SUN_HEMISPHERE_NOTICE =
  "Earth-facing hemisphere (GOES-19) · Far side unobserved";

export type LiveSunHemisphereSide = "earth-facing" | "limb" | "far-side";

export function formatSunHemisphereViewLabel(
  side: LiveSunHemisphereSide,
  channel: LiveSunChannel,
  subEarthLatDeg?: number,
  mode: LiveSunMode = "live",
): string {
  if (channel === "off" || mode === "off") {
    return "Procedural 360° photosphere (Live EUV off)";
  }
  const b0Suffix =
    typeof subEarthLatDeg === "number" && Number.isFinite(subEarthLatDeg)
      ? ` · B₀ ${subEarthLatDeg >= 0 ? "+" : ""}${subEarthLatDeg.toFixed(1)}°`
      : "";
  if (side === "far-side") {
    return `Viewing: Far side (unobserved by GOES-19)${b0Suffix}`;
  }
  const sideLabel = side === "earth-facing" ? "Earth-facing" : "Earth limb";
  if (mode === "loading") {
    return `Viewing: ${sideLabel} (loading GOES-19...)${b0Suffix}`;
  }
  if (mode === "fallback") {
    return `Viewing: ${sideLabel} (GOES-19 unavailable · procedural)${b0Suffix}`;
  }
  if (side === "earth-facing") {
    return `Viewing: Earth-facing (GOES-19 live)${b0Suffix}`;
  }
  return `Viewing: Earth limb (GOES-19 horizon)${b0Suffix}`;
}

export interface LiveSunCropRect {
  readonly sx: number;
  readonly sy: number;
  readonly sw: number;
  readonly sh: number;
  readonly croppedDiskRadiusUv: number;
}

/**
 * Computes the tight ±0.36 UV crop rectangle around the solar disk center (removing the NOAA
 * bottom caption strip at v in [0.95, 1.00] and boosting effective solar disk resolution 1.4x)
 * along with the corresponding inset disk radius in cropped texture UV space.
 */
export function computeLiveSunCropRect(
  srcWidth: number,
  srcHeight: number,
  diskCenterUv: readonly [number, number] = LIVE_SUN_DEFAULT_DISK_CENTER_UV,
  diskRadiusUv = LIVE_SUN_DEFAULT_DISK_RADIUS_UV,
  cropHalfUv = LIVE_SUN_CROP_HALF_UV,
): LiveSunCropRect {
  const safeW = Math.max(1, srcWidth);
  const safeH = Math.max(1, srcHeight);
  const cx = Number.isFinite(diskCenterUv[0]) ? Math.max(0.1, Math.min(0.9, diskCenterUv[0])) : 0.5;
  const cy = Number.isFinite(diskCenterUv[1]) ? Math.max(0.1, Math.min(0.9, diskCenterUv[1])) : 0.5;
  const half = Math.max(0.1, Math.min(0.48, cropHalfUv));
  const sx = Math.max(0, (cx - half) * safeW);
  const sy = Math.max(0, (cy - half) * safeH);
  const sw = Math.max(1, Math.min(safeW - sx, 2 * half * safeW));
  const sh = Math.max(1, Math.min(safeH - sy, 2 * half * safeH));
  // Inset slightly (0.985x) inside diskRadiusUv / (2 * half) so sphere silhouette stays inside bright chromosphere.
  const rawCroppedRadius = Math.max(0.1, diskRadiusUv) / (2 * half);
  const croppedDiskRadiusUv = Math.max(0.1, Math.min(0.49, rawCroppedRadius * 0.985));
  return { sx, sy, sw, sh, croppedDiskRadiusUv };
}
