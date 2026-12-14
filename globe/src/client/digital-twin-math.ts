/**
 * Pure Float64 Relative-To-Center (RTC) 3D mathematics, astronomical rotations (GMST, Mars sol,
 * Lunar tidal lock), dual-stage projection matrices, smooth 3D camera flights, and ray picking
 * for the unified single-canvas PACT System (4D) WebGL2 Digital Twin.
 *
 * Coordinate convention:
 * - World space: Float64 Heliocentric J2000 Ecliptic Cartesian in KILOMETERS (1 unit = 1 km).
 * - Before creating WebGL2 Float32 matrices/uniforms, all positions are subtracted from the
 *   Float64 camera eye position (RTC) so street/crater altitude (500 m) at 1.52 AU (228 Mkm)
 *   renders with zero Float32 precision jitter.
 *
 * Strictly zero DOM globals so both browser bundles and Node test suites import cleanly.
 */
import { AU_KM, computeEarthHeliocentricAu, getSolarBodyMetadata, type SolarBodyState } from "../slices/solar/ephemeris.js";

export interface Vec3d {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface Basis3d {
  /** Body-fixed +X unit vector (lon=0 deg, lat=0 deg) in J2000 ecliptic frame */
  readonly east0: Vec3d;
  /** Body-fixed +Y unit vector (lon=90 deg E, lat=0 deg) in J2000 ecliptic frame */
  readonly east90: Vec3d;
  /** Body-fixed +Z unit vector (North rotational pole, lat=+90 deg) in J2000 ecliptic frame */
  readonly pole: Vec3d;
}

export interface TwinCameraState {
  readonly focusBodyId: string;
  /** Sub-camera longitude in focused body's reference frame (degrees, -180..180) */
  readonly lonDeg: number;
  /** Sub-camera latitude in focused body's reference frame (degrees, -85..85) */
  readonly latDeg: number;
  /** Distance from focused body center in kilometers (continuous: R*1.00025 .. 210 AU) */
  readonly distanceKm: number;
  /** Horizon tilt angle in radians (0 = nadir toward planet center, up to 1.26 rad above ground or 2.89 rad underground) */
  readonly tiltRad: number;
  /** Compass heading bearing in radians (0 = north up) */
  readonly bearingRad: number;
  /** Optional camera roll angle in radians around the forward viewing axis (default 0) */
  readonly rollRad?: number;
}

export interface TwinCameraFrame {
  readonly eyeKm: Vec3d;
  readonly targetKm: Vec3d;
  readonly forward: Vec3d;
  readonly right: Vec3d;
  readonly up: Vec3d;
  readonly fovYRad: number;
  readonly aspect: number;
  readonly focusBodyId: string;
  readonly focusPosKm: Vec3d;
  readonly focusRadiusKm: number;
  readonly focusBasis: Basis3d;
  readonly distanceKm: number;
  readonly altitudeKm: number;
  /** Signed elevation relative to mean body sphere radius in km (negative when camera is underground). */
  readonly signedAltitudeKm: number;
}

export interface TwinFlightState {
  readonly startMs: number;
  readonly durationMs: number;
  readonly from: TwinCameraState;
  readonly to: TwinCameraState;
  readonly fromFocusPosKm: Vec3d;
  readonly toFocusPosKm: Vec3d;
}

export interface ProjectedPoint2D {
  readonly x: number;
  readonly y: number;
  readonly depthKm: number;
  readonly visible: boolean;
}

export interface SubsolarPointState {
  /** Subsolar latitude (solar declination) in degrees (-23.44..+23.44) */
  readonly latDeg: number;
  /** Subsolar longitude in degrees (-180..180) */
  readonly lonDeg: number;
  /** Center-to-center Earth-Sun heliocentric distance in km */
  readonly heliocentricKm: number;
  /** Center-to-center Earth-Sun heliocentric distance in AU */
  readonly heliocentricAu: number;
  /** Exact surface-to-Sun distance from the subsolar point (closest point on Earth to Sun) in km */
  readonly surfaceDistanceToSunKm: number;
  /** Westward ground sweep speed of the subsolar point along its parallel in km/h */
  readonly groundSpeedKmh: number;
  /** Float64 J2000 world position (km) of the subsolar point on Earth's surface */
  readonly worldPosKm: Vec3d;
  /** Unit outward normal in Earth body-fixed coordinates pointing toward the Sun */
  readonly localUnit: Vec3d;
}

export interface SubsolarTrailSample {
  readonly utcMs: number;
  readonly latDeg: number;
  readonly lonDeg: number;
  readonly localUnit: Vec3d;
}

export const DEG2RAD = Math.PI / 180;
export const RAD2DEG = 180 / Math.PI;
export const MAX_CAMERA_DISTANCE_KM = 210 * AU_KM;
export const DEFAULT_FOV_Y_RAD = 45 * DEG2RAD;
export const MAX_TILT_RAD = 1.26; // ~72 deg low orbital horizon view
export const MAX_UNDERGROUND_TILT_RAD = Math.PI * 0.92; // ~165 deg so underground camera can look up through cutaway
export const MIN_UNDERGROUND_ELEV_KM = -50; // -50,000 m below mean surface, safely away from planet center singularity

const J2000_UNIX_MS = Date.UTC(2000, 0, 1, 12, 0, 0);
const MS_PER_DAY = 86_400_000;
const EARTH_OBLIQUITY_RAD = 23.43928 * DEG2RAD;
const MARS_OBLIQUITY_RAD = 25.19 * DEG2RAD;

export function vec3Add(a: Vec3d, b: Vec3d): Vec3d {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

export function vec3Sub(a: Vec3d, b: Vec3d): Vec3d {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

export function vec3Scale(v: Vec3d, s: number): Vec3d {
  return { x: v.x * s, y: v.y * s, z: v.z * s };
}

export function vec3Dot(a: Vec3d, b: Vec3d): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function vec3Cross(a: Vec3d, b: Vec3d): Vec3d {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

export function vec3Length(v: Vec3d): number {
  return Math.hypot(v.x, v.y, v.z);
}

export function vec3Normalize(v: Vec3d): Vec3d {
  const len = Math.hypot(v.x, v.y, v.z);
  if (!Number.isFinite(len) || len < 1e-18) {
    return { x: 1, y: 0, z: 0 };
  }
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

export function wrapLonDeg(lonDeg: number): number {
  if (!Number.isFinite(lonDeg)) {
    return 0;
  }
  let v = ((lonDeg + 180) % 360 + 360) % 360 - 180;
  if (Object.is(v, -0) || v === -180) {
    v = 180;
  }
  return v === 180 && lonDeg < 0 ? -180 : v;
}

export function clampLatDeg(latDeg: number): number {
  if (!Number.isFinite(latDeg)) {
    return 0;
  }
  return Math.max(-85, Math.min(85, latDeg));
}

export function clampTiltRad(tiltRad: number, allowUnderground = false): number {
  if (!Number.isFinite(tiltRad)) {
    return 0;
  }
  const maxTilt = allowUnderground ? MAX_UNDERGROUND_TILT_RAD : MAX_TILT_RAD;
  return Math.max(0, Math.min(maxTilt, tiltRad));
}

export function getBodyPhysicalRadiusKm(bodyId: string): number {
  const meta = getSolarBodyMetadata(bodyId);
  if (!meta) {
    return 6_371;
  }
  return Math.max(0.005, meta.radiusKm);
}

export function getMinCameraDistanceKm(bodyId: string, allowUnderground = false): number {
  const r = getBodyPhysicalRadiusKm(bodyId);
  if (bodyId === "sun") {
    return r * 3.5;
  }
  if (bodyId === "earth" || bodyId === "moon" || bodyId === "mars") {
    if (allowUnderground) {
      return Math.max(r * 0.5, r + MIN_UNDERGROUND_ELEV_KM);
    }
    // Allow smooth site-scale descent right down to 25 m AGL on Earth, Moon, and Mars!
    return r + 0.025;
  }
  const meta = getSolarBodyMetadata(bodyId);
  if (meta?.kind === "spacecraft") {
    return 50;
  }
  return Math.max(25, r * 1.6);
}

export function clampCameraDistanceKm(
  bodyId: string,
  distanceKm: number,
  allowUnderground = false,
  minGroundElevKm?: number,
): number {
  let minD = getMinCameraDistanceKm(bodyId, allowUnderground);
  if (!allowUnderground && minGroundElevKm !== undefined && Number.isFinite(minGroundElevKm)) {
    const r = getBodyPhysicalRadiusKm(bodyId);
    minD = Math.max(minD, r + minGroundElevKm + 0.02);
  }
  if (!Number.isFinite(distanceKm)) {
    return getDefaultFocusDistanceKm(bodyId);
  }
  return Math.max(minD, Math.min(MAX_CAMERA_DISTANCE_KM, distanceKm));
}

export function getDefaultFocusDistanceKm(bodyId: string): number {
  if (bodyId === "sun") {
    // Full inner + outer Solar System overview (~18 AU)
    return 18 * AU_KM;
  }
  if (bodyId === "earth") {
    return 6_371 * 3.1; // ~19,750 km from center (~13,380 km orbital altitude — full sunlit hemisphere + limb + Moon!)
  }
  if (bodyId === "moon") {
    return 1_737.4 * 3.2; // ~5,560 km from center (~3,820 km altitude — crisp LRO craters + Earth in space!)
  }
  if (bodyId === "mars") {
    return 3_389.5 * 3.2; // ~10,846 km from center (~7,456 km altitude — Viking/MOLA globe + Phobos/Deimos!)
  }
  if (bodyId === "saturn") {
    return 58_232 * 5.6; // Shows full 3D tilted A/B/C rings + Cassini Division + Enceladus/Titan
  }
  if (bodyId === "jupiter") {
    return 69_911 * 4.4;
  }
  const meta = getSolarBodyMetadata(bodyId);
  if (meta?.kind === "spacecraft") {
    return 1_200_000;
  }
  return Math.max(120, getBodyPhysicalRadiusKm(bodyId) * 3.8);
}

/**
 * Computes IAU Greenwich Mean Sidereal Time (GMST) in radians for any UTC timestamp.
 * Matches Earth's exact sidereal rotation period (~86,164.0905 s) so real sunlight illuminates
 * the live day/night hemisphere accurately.
 */
export function computeGmstRad(utcDate: Date): number {
  const d = (utcDate.getTime() - J2000_UNIX_MS) / MS_PER_DAY;
  const gmstDeg = 280.46061837 + 360.98564736629 * d;
  const norm = ((gmstDeg % 360) + 360) % 360;
  return norm * DEG2RAD;
}

/**
 * Computes IAU WGCCRE Mars prime meridian rotation angle W in radians (24h 37m 22.66s sidereal day).
 */
export function computeMarsRotationRad(utcDate: Date): number {
  const d = (utcDate.getTime() - J2000_UNIX_MS) / MS_PER_DAY;
  const wDeg = 176.63 + 350.89198226 * d;
  const norm = ((wDeg % 360) + 360) % 360;
  return norm * DEG2RAD;
}

/**
 * Computes an orthonormal body-fixed coordinate basis (east0, east90, pole) in J2000 ecliptic
 * space incorporating real axial obliquity, live sidereal rotation (Earth GMST / Mars sol /
 * gas giant spin), and lunar tidal lock toward Earth.
 */
export function computeBodyOrientationBasis(
  bodyId: string,
  utcDate: Date,
  bodyPosKm: Vec3d,
  earthPosKm: Vec3d,
): Basis3d {
  if (bodyId === "sun") {
    return {
      east0: { x: 1, y: 0, z: 0 },
      east90: { x: 0, y: 1, z: 0 },
      pole: { x: 0, y: 0, z: 1 },
    };
  }

  if (bodyId === "earth") {
    const cosE = Math.cos(EARTH_OBLIQUITY_RAD);
    const sinE = Math.sin(EARTH_OBLIQUITY_RAD);
    // Right-handed J2000 equatorial basis in ecliptic coordinates:
    // +X = Vernal Equinox, +Z = North Celestial Pole tilted +23.44 deg toward +Y (June solstice sunward)
    const eqX: Vec3d = { x: 1, y: 0, z: 0 };
    const eqY: Vec3d = { x: 0, y: cosE, z: -sinE };
    const pole: Vec3d = { x: 0, y: sinE, z: cosE };
    const gmst = computeGmstRad(utcDate);
    const cg = Math.cos(gmst);
    const sg = Math.sin(gmst);
    const east0 = vec3Add(vec3Scale(eqX, cg), vec3Scale(eqY, sg));
    const east90 = vec3Add(vec3Scale(eqX, -sg), vec3Scale(eqY, cg));
    return { east0, east90, pole };
  }

  if (bodyId === "moon") {
    // Lunar tidal lock: sub-Earth point (lon=0, lat=0) continuously faces Earth
    const toEarth = vec3Normalize(vec3Sub(earthPosKm, bodyPosKm));
    const eclNorth: Vec3d = { x: 0, y: 0, z: 1 };
    const east90 = vec3Normalize(vec3Cross(eclNorth, toEarth));
    const pole = vec3Normalize(vec3Cross(toEarth, east90));
    return { east0: toEarth, east90, pole };
  }

  if (bodyId === "mars") {
    const cosM = Math.cos(MARS_OBLIQUITY_RAD);
    const sinM = Math.sin(MARS_OBLIQUITY_RAD);
    // Mars north pole tilted 25.19 deg in J2000 ecliptic
    const nodeRad = 82.9 * DEG2RAD;
    const cn = Math.cos(nodeRad);
    const sn = Math.sin(nodeRad);
    const eqX: Vec3d = { x: cn, y: sn, z: 0 };
    const eqY: Vec3d = { x: -sn * cosM, y: cn * cosM, z: -sinM };
    const pole: Vec3d = { x: -sn * sinM, y: cn * sinM, z: cosM };
    const w = computeMarsRotationRad(utcDate);
    const cw = Math.cos(w);
    const sw = Math.sin(w);
    const east0 = vec3Normalize(vec3Add(vec3Scale(eqX, cw), vec3Scale(eqY, sw)));
    const east90 = vec3Normalize(vec3Cross(pole, east0));
    return { east0, east90, pole };
  }

  const meta = getSolarBodyMetadata(bodyId);
  const tiltRad = ((meta?.axialTiltDeg ?? 0) * DEG2RAD);
  const cosT = Math.cos(tiltRad);
  const sinT = Math.sin(tiltRad);
  const eqX: Vec3d = { x: 1, y: 0, z: 0 };
  const eqY: Vec3d = { x: 0, y: cosT, z: -sinT };
  const pole: Vec3d = { x: 0, y: sinT, z: cosT };

  // Gentle live rotation for gas giants & other worlds
  const d = (utcDate.getTime() - J2000_UNIX_MS) / MS_PER_DAY;
  const spinDegPerDay = bodyId === "jupiter" ? 870.5 : bodyId === "saturn" ? 810.8 : 360;
  const spin = (((d * spinDegPerDay) % 360) + 360) % 360 * DEG2RAD;
  const cs = Math.cos(spin);
  const ss = Math.sin(spin);
  const east0 = vec3Normalize(vec3Add(vec3Scale(eqX, cs), vec3Scale(eqY, ss)));
  const east90 = vec3Normalize(vec3Cross(pole, east0));
  return { east0, east90, pole };
}

/**
 * Converts geographic/planetographic (lonDeg, latDeg) into a unit normal vector in body-fixed space
 * (+X = lon 0, +Y = lon 90E, +Z = North Pole).
 */
export function latLonToLocalUnit(lonDeg: number, latDeg: number): Vec3d {
  const lon = lonDeg * DEG2RAD;
  const lat = latDeg * DEG2RAD;
  const cosLat = Math.cos(lat);
  return {
    x: cosLat * Math.cos(lon),
    y: cosLat * Math.sin(lon),
    z: Math.sin(lat),
  };
}

/**
 * Transforms a body-fixed vector into J2000 ecliptic world space using the body's Basis3d.
 */
export function localToWorldDirection(local: Vec3d, basis: Basis3d): Vec3d {
  return {
    x: basis.east0.x * local.x + basis.east90.x * local.y + basis.pole.x * local.z,
    y: basis.east0.y * local.x + basis.east90.y * local.y + basis.pole.y * local.z,
    z: basis.east0.z * local.x + basis.east90.z * local.y + basis.pole.z * local.z,
  };
}

/**
 * Transforms a J2000 ecliptic direction into body-fixed local coordinates.
 */
export function worldToLocalDirection(world: Vec3d, basis: Basis3d): Vec3d {
  return {
    x: vec3Dot(world, basis.east0),
    y: vec3Dot(world, basis.east90),
    z: vec3Dot(world, basis.pole),
  };
}

/**
 * Converts a (lonDeg, latDeg, altitudeKm) point on a body into Float64 J2000 world position (km).
 */
export function surfaceLatLonToWorldKm(
  bodyPosKm: Vec3d,
  basis: Basis3d,
  radiusKm: number,
  lonDeg: number,
  latDeg: number,
  altitudeKm = 0,
): Vec3d {
  const local = latLonToLocalUnit(lonDeg, latDeg);
  const dir = localToWorldDirection(local, basis);
  return vec3Add(bodyPosKm, vec3Scale(dir, radiusKm + altitudeKm));
}

/**
 * Converts a SolarBodyState's J2000 heliocentric AU position into Float64 km.
 */
export function bodyStateToWorldKm(state: Pick<SolarBodyState, "xAu" | "yAu" | "zAu">): Vec3d {
  return {
    x: state.xAu * AU_KM,
    y: state.yAu * AU_KM,
    z: state.zAu * AU_KM,
  };
}

const EARTH_MEAN_RADIUS_KM = 6_371;
const TROPICAL_YEAR_MS = 365.2422 * MS_PER_DAY;

/**
 * Computes the exact live Subsolar Point (the point on Earth's surface directly beneath the Sun
 * and closest to the Sun) from UTC time and Earth's J2000 heliocentric position (km).
 */
export function computeSubsolarPoint(utcDate: Date, earthPosKm: Vec3d): SubsolarPointState {
  const basis = computeBodyOrientationBasis("earth", utcDate, earthPosKm, earthPosKm);
  const sunDir = vec3Normalize(vec3Scale(earthPosKm, -1));
  const localSun = vec3Normalize(worldToLocalDirection(sunDir, basis));
  const latDeg = Math.asin(Math.max(-1, Math.min(1, localSun.z))) * RAD2DEG;
  const lonDeg = wrapLonDeg(Math.atan2(localSun.y, localSun.x) * RAD2DEG);
  const heliocentricKm = vec3Length(earthPosKm);
  const heliocentricAu = heliocentricKm / AU_KM;
  const surfaceDistanceToSunKm = Math.max(0, heliocentricKm - EARTH_MEAN_RADIUS_KM);
  const groundSpeedKmh = (2 * Math.PI * EARTH_MEAN_RADIUS_KM * Math.cos(latDeg * DEG2RAD)) / 24;
  const worldPosKm = surfaceLatLonToWorldKm(earthPosKm, basis, EARTH_MEAN_RADIUS_KM, lonDeg, latDeg, 0);
  return {
    latDeg,
    lonDeg,
    heliocentricKm,
    heliocentricAu,
    surfaceDistanceToSunKm,
    groundSpeedKmh,
    worldPosKm,
    localUnit: localSun,
  };
}

/**
 * Evaluates the exact subsolar point for any UTC millisecond epoch using Earth's Keplerian orbit.
 */
export function computeSubsolarAtUtcMs(utcMs: number): SubsolarPointState {
  const safeMs = Number.isFinite(utcMs) ? utcMs : Date.now();
  const atUtc = new Date(safeMs);
  const earthAu = computeEarthHeliocentricAu(atUtc);
  const earthPosKm: Vec3d = {
    x: earthAu.xAu * AU_KM,
    y: earthAu.yAu * AU_KM,
    z: earthAu.zAu * AU_KM,
  };
  return computeSubsolarPoint(atUtc, earthPosKm);
}

/**
 * Samples smoothly spaced subsolar surface points between `fromMs` (exclusive) and `toMs` (inclusive)
 * so fast Time Warp never creates jagged chord jumps across Earth's curved surface.
 */
export function sampleSubsolarTrailSegment(
  fromMs: number,
  toMs: number,
  maxStepMs = 900_000,
  maxSamples = 256,
): readonly SubsolarTrailSample[] {
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs === toMs) {
    return [];
  }
  const delta = toMs - fromMs;
  const absDelta = Math.abs(delta);
  const safeMaxStep = Math.max(60_000, maxStepMs);
  const safeMaxSamples = Math.max(1, Math.min(4_000, Math.floor(maxSamples)));
  const steps = Math.max(1, Math.min(safeMaxSamples, Math.ceil(absDelta / safeMaxStep)));
  const out: SubsolarTrailSample[] = [];
  for (let i = 1; i <= steps; i += 1) {
    const ms = i === steps ? toMs : fromMs + (delta * i) / steps;
    const pt = computeSubsolarAtUtcMs(ms);
    out.push({
      utcMs: ms,
      latDeg: pt.latDeg,
      lonDeg: pt.lonDeg,
      localUnit: pt.localUnit,
    });
  }
  return out;
}

/**
 * Computes a complete 365-day subsolar exposure sweep (default 3,650 astronomical steps)
 * ending at `endUtcDate`, revealing the dense solstice dwell bands along the Tropics of
 * Cancer & Capricorn (~+/-23.44 deg) vs rapid equinox crossings across the equatorial belt.
 */
export function sampleSubsolarYearSweep(
  endUtcDate: Date = new Date(),
  stepCount = 3_650,
): readonly SubsolarTrailSample[] {
  const endMs = Number.isFinite(endUtcDate.getTime()) ? endUtcDate.getTime() : Date.now();
  const startMs = endMs - TROPICAL_YEAR_MS;
  const count = Math.max(365, Math.min(4_000, Math.floor(stepCount)));
  const out: SubsolarTrailSample[] = [];
  for (let i = 0; i < count; i += 1) {
    const frac = count > 1 ? i / (count - 1) : 1;
    const ms = startMs + TROPICAL_YEAR_MS * frac;
    const pt = computeSubsolarAtUtcMs(ms);
    out.push({
      utcMs: ms,
      latDeg: pt.latDeg,
      lonDeg: pt.lonDeg,
      localUnit: pt.localUnit,
    });
  }
  return out;
}

/**
 * Smooth C1 adaptive visual radius in km:
 * - When `trueScale === true`: returns exact 1.000x physical radius in km (`Math.max(0.005, physicalRadiusKm)`),
 *   with ZERO angular inflation for Sun, planets, dwarf planets, moons, or spacecraft.
 * - Default (`trueScale === false`, Visual/Orrery mode):
 *   - Close up (within ~18..100+ planetary radii, including ALL orbital & Earth-Moon scales):
 *     returns EXACT 1.000x true physical radius (zero exaggeration, zero pop!).
 *   - In deep-space Solar System views (> ~1.4 Mkm for Earth, > ~500,000 km for small worlds):
 *     smoothly ramps up to a gentle minimum angular radius so every planet/moon remains a
 *     visible, clickable, sunlit 3D sphere at 1 AU..200 AU.
 */
export function computeAdaptiveBodyRadiusKm(
  bodyId: string,
  physicalRadiusKm: number,
  distanceToCameraKm: number,
  isFocusedBody: boolean,
  focusCameraDistanceKm?: number,
  trueScale = false,
): number {
  const safeR = Math.max(0.005, physicalRadiusKm);
  if (trueScale) {
    return safeR;
  }
  if (!Number.isFinite(distanceToCameraKm) || distanceToCameraKm <= 0) {
    return safeR;
  }
  // Scale adaptive visibility boost smoothly by camera distance from the focused body:
  // 0.0 when orbiting close to Earth/Moon/Mars/Saturn (< 0.015 AU), ramping smoothly to 1.0
  // only as the camera pulls out into interplanetary Solar System space (0.015 AU -> 0.25 AU).
  let macroFactor = 1;
  if (focusCameraDistanceKm !== undefined && Number.isFinite(focusCameraDistanceKm) && !isFocusedBody) {
    const startKm = 0.015 * AU_KM;
    const endKm = 0.25 * AU_KM;
    const mRaw = (focusCameraDistanceKm - startKm) / (endKm - startKm);
    const m = Math.max(0, Math.min(1, mRaw));
    macroFactor = m * m * (3 - 2 * m);
  }
  if (macroFactor <= 0) {
    return safeR;
  }
  const minAngularRad =
    bodyId === "sun"
      ? 0.022
      : bodyId === "jupiter" || bodyId === "saturn"
        ? 0.0115
        : bodyId === "earth" || bodyId === "venus" || bodyId === "mars" || bodyId === "uranus" || bodyId === "neptune"
          ? 0.0085
          : bodyId === "mercury" || bodyId === "pluto" || bodyId === "ceres"
            ? 0.0062
            : 0.0046;

  // Threshold distance where physical radius naturally subtends minAngularRad
  const naturalThresholdKm = safeR / minAngularRad;
  // When focused on Earth/Moon/Mars, keep exact 1.000x physical size out past its full local moon neighborhood
  const rampStartKm = isFocusedBody ? Math.max(naturalThresholdKm, safeR * 45) : Math.max(naturalThresholdKm, safeR * 18);
  if (distanceToCameraKm <= rampStartKm) {
    return safeR;
  }
  const rampEndKm = rampStartKm * 3.5;
  const tRaw = (distanceToCameraKm - rampStartKm) / Math.max(1, rampEndKm - rampStartKm);
  const t = Math.max(0, Math.min(1, tRaw));
  const smooth = t * t * (3 - 2 * t);
  const boosted = Math.max(safeR, distanceToCameraKm * minAngularRad);
  return safeR + (boosted - safeR) * smooth * macroFactor;
}

/**
 * Smoothly fades heliocentric planetary orbit lines down to 0 when zoomed close to a planet
 * (< 250,000 km) and back to 1 as the camera zooms out into interplanetary space (3,500,000 km).
 */
export function computeHeliocentricOrbitFade(cameraDistanceKm: number): number {
  if (!Number.isFinite(cameraDistanceKm) || cameraDistanceKm <= 250_000) {
    return 0;
  }
  if (cameraDistanceKm >= 3_500_000) {
    return 1;
  }
  const t = (cameraDistanceKm - 250_000) / (3_500_000 - 250_000);
  return t * t * (3 - 2 * t);
}

/**
 * Clips a 3D RTC polyline against the camera near plane (`dot(p, forward) > nearKm`) BEFORE
 * submitting to WebGL2 so orbit chords crossing near/behind the camera never produce sharp
 * screen-space V-kinks or wrap-around streaks. Returns a Float32Array of `gl.LINES` vertex pairs.
 */
export function clipPolylineToNearPlaneRtc(
  ptsRtc: readonly Vec3d[],
  forward: Vec3d,
  nearKm: number,
): Float32Array {
  if (ptsRtc.length < 2) {
    return new Float32Array(0);
  }
  const clipNear = Math.max(1e-3, nearKm * 1.05);
  const out: number[] = [];
  for (let i = 0; i + 1 < ptsRtc.length; i += 1) {
    const a = ptsRtc[i]!;
    const b = ptsRtc[i + 1]!;
    const da = vec3Dot(a, forward);
    const db = vec3Dot(b, forward);
    if (da <= clipNear && db <= clipNear) {
      continue;
    }
    if (da > clipNear && db > clipNear) {
      out.push(a.x, a.y, a.z, b.x, b.y, b.z);
      continue;
    }
    const denom = db - da;
    if (Math.abs(denom) < 1e-12) {
      continue;
    }
    const t = Math.max(0, Math.min(1, (clipNear - da) / denom));
    const ix = a.x + (b.x - a.x) * t;
    const iy = a.y + (b.y - a.y) * t;
    const iz = a.z + (b.z - a.z) * t;
    if (da > clipNear) {
      out.push(a.x, a.y, a.z, ix, iy, iz);
    } else {
      out.push(ix, iy, iz, b.x, b.y, b.z);
    }
  }
  return new Float32Array(out);
}

/**
 * Smoothly slerp-subdivides a satellite ground/orbit track on the unit sphere so even coarse
 * 12-to-24-point feeds render as silky 128+ segment circular/elliptical 3D orbital rings.
 */
export function subdivideOrbitTrackUnitVectors(
  track: readonly { readonly lon: number; readonly lat: number }[],
  minSegments = 128,
): readonly Vec3d[] {
  if (track.length < 2) {
    return [];
  }
  const rawUnits: Vec3d[] = [];
  for (const pt of track) {
    if (Number.isFinite(pt.lon) && Number.isFinite(pt.lat)) {
      rawUnits.push(latLonToLocalUnit(pt.lon, pt.lat));
    }
  }
  if (rawUnits.length < 2) {
    return [];
  }
  const spanCount = rawUnits.length - 1;
  const targetSegs = Math.max(spanCount, Math.floor(minSegments));
  const stepsPerSpan = Math.max(1, Math.ceil(targetSegs / spanCount));
  const out: Vec3d[] = [rawUnits[0]!];
  for (let i = 0; i < spanCount; i += 1) {
    const a = rawUnits[i]!;
    const b = rawUnits[i + 1]!;
    for (let s = 1; s <= stepsPerSpan; s += 1) {
      out.push(s === stepsPerSpan ? b : slerpUnitVec3(a, b, s / stepsPerSpan));
    }
  }
  return out;
}

/**
 * Constructs a mathematically exact, closed 128-segment 3D inclined circular orbital ring on the
 * unit sphere passing directly through `(satLonDeg, satLatDeg)` at the satellite's orbital inclination
 * inferred from `track` — eliminating Mercator sine-wave polar dimples and coarse chord corners.
 */
export function buildSatelliteOrbitalRingUnits(
  satLonDeg: number,
  satLatDeg: number,
  track: readonly { readonly lon: number; readonly lat: number }[],
  segments = 128,
): readonly Vec3d[] {
  const safeSegs = Math.max(32, Math.floor(segments));
  let maxLatDeg = Math.abs(satLatDeg);
  let ascending = true;
  let bestDistSq = Number.POSITIVE_INFINITY;
  for (let i = 0; i < track.length; i += 1) {
    const pt = track[i]!;
    if (!Number.isFinite(pt.lat) || !Number.isFinite(pt.lon)) continue;
    const absL = Math.abs(pt.lat);
    if (absL > maxLatDeg) {
      maxLatDeg = absL;
    }
    const dLat = pt.lat - satLatDeg;
    let dLon = pt.lon - satLonDeg;
    if (dLon > 180) dLon -= 360;
    if (dLon < -180) dLon += 360;
    const distSq = dLat * dLat + dLon * dLon;
    if (distSq < bestDistSq && i + 1 < track.length) {
      const nxt = track[i + 1]!;
      if (Number.isFinite(nxt.lat)) {
        bestDistSq = distSq;
        ascending = nxt.lat >= pt.lat;
      }
    }
  }

  const phi = Math.max(-89.5, Math.min(89.5, satLatDeg)) * DEG2RAD;
  const lam = satLonDeg * DEG2RAD;
  const inc = Math.max(Math.abs(phi) + 1e-4, Math.min(89.5 * DEG2RAD, maxLatDeg * DEG2RAD));

  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);
  const cosLam = Math.cos(lam);
  const sinLam = Math.sin(lam);

  // Unit radial to satellite (U) and local tangent East / North basis
  const uVec: Vec3d = { x: cosPhi * cosLam, y: cosPhi * sinLam, z: sinPhi };
  const eEast: Vec3d = { x: -sinLam, y: cosLam, z: 0 };
  const eNorth: Vec3d = { x: -sinPhi * cosLam, y: -sinPhi * sinLam, z: cosPhi };

  // Exact spherical trigonometry: cos(inc) = cos(phi) * cos(az)
  const cosAz = Math.max(-1, Math.min(1, Math.cos(inc) / Math.max(1e-5, cosPhi)));
  const sinAz = (ascending ? 1 : -1) * Math.sqrt(Math.max(0, 1 - cosAz * cosAz));
  const vVec = vec3Normalize(vec3Add(vec3Scale(eEast, cosAz), vec3Scale(eNorth, sinAz)));

  const out: Vec3d[] = [];
  for (let k = 0; k <= safeSegs; k += 1) {
    const theta = (k / safeSegs) * Math.PI * 2;
    const ct = Math.cos(theta);
    const st = Math.sin(theta);
    out.push({
      x: uVec.x * ct + vVec.x * st,
      y: uVec.y * ct + vVec.y * st,
      z: uVec.z * ct + vVec.z * st,
    });
  }
  return out;
}

/**
 * Computes the complete Float64 RTC 3D camera frame for the current focus body & UTC epoch.
 * Supports nadir orbital/surface views AND low-horizon tilt looking across the planet limb
 * toward the real Sun, Moon, and Solar System.
 */
export function computeTwinCameraFrame(
  camera: TwinCameraState,
  snapshot: readonly SolarBodyState[],
  utcDate: Date,
  width: number,
  height: number,
  overrideFocusPosKm?: Vec3d,
  options?: { readonly allowUnderground?: boolean; readonly minGroundElevKm?: number },
): TwinCameraFrame {
  const byId = new Map<string, SolarBodyState>();
  for (const b of snapshot) {
    byId.set(b.id, b);
  }
  const earthState = byId.get("earth");
  const earthPosKm = earthState ? bodyStateToWorldKm(earthState) : { x: AU_KM, y: 0, z: 0 };
  const focusState = byId.get(camera.focusBodyId) ?? byId.get("sun");
  const focusBodyId = focusState?.id ?? "sun";
  const focusPosKm = overrideFocusPosKm ?? (focusState ? bodyStateToWorldKm(focusState) : { x: 0, y: 0, z: 0 });
  const focusRadiusKm = getBodyPhysicalRadiusKm(focusBodyId);
  const focusBasis = computeBodyOrientationBasis(focusBodyId, utcDate, focusPosKm, earthPosKm);

  const allowUnderground = options?.allowUnderground === true;
  const clampedDist = clampCameraDistanceKm(focusBodyId, camera.distanceKm, allowUnderground, options?.minGroundElevKm);
  const radialLocal = latLonToLocalUnit(camera.lonDeg, camera.latDeg);
  const radialWorld = vec3Normalize(localToWorldDirection(radialLocal, focusBasis));
  const eyeKm = vec3Add(focusPosKm, vec3Scale(radialWorld, clampedDist));

  // Local tangent East/North vectors at sub-camera point
  const eastRaw = vec3Cross(focusBasis.pole, radialWorld);
  const eastWorld = vec3Length(eastRaw) > 1e-9 ? vec3Normalize(eastRaw) : focusBasis.east90;
  const northWorld = vec3Normalize(vec3Cross(radialWorld, eastWorld));

  // Rotate tangent frame by compass bearing
  const cb = Math.cos(camera.bearingRad);
  const sb = Math.sin(camera.bearingRad);
  const headingDir = vec3Normalize(vec3Add(vec3Scale(northWorld, cb), vec3Scale(eastWorld, sb)));
  const rightDir = vec3Normalize(vec3Cross(headingDir, radialWorld));

  // Apply horizon tilt (0 = nadir straight toward body center; >0 = tilt toward horizon along headingDir; >PI/2 = looking up when underground)
  const tilt = clampTiltRad(camera.tiltRad, allowUnderground);
  const ct = Math.cos(tilt);
  const st = Math.sin(tilt);
  const nadirDir = vec3Scale(radialWorld, -1);
  const forward = vec3Normalize(vec3Add(vec3Scale(nadirDir, ct), vec3Scale(headingDir, st)));
  let up = vec3Normalize(vec3Cross(rightDir, forward));
  let right = vec3Normalize(vec3Cross(forward, up));

  const rollRad = typeof camera.rollRad === "number" && Number.isFinite(camera.rollRad) ? camera.rollRad : 0;
  if (Math.abs(rollRad) > 1e-9) {
    const cr = Math.cos(rollRad);
    const sr = Math.sin(rollRad);
    const rolledRight = vec3Normalize(vec3Add(vec3Scale(right, cr), vec3Scale(up, sr)));
    const rolledUp = vec3Normalize(vec3Sub(vec3Scale(up, cr), vec3Scale(right, sr)));
    right = rolledRight;
    up = rolledUp;
  }

  const targetKm = vec3Add(eyeKm, vec3Scale(forward, clampedDist));
  const signedAltitudeKm = clampedDist - focusRadiusKm;
  const altitudeKm = Math.max(0, signedAltitudeKm);
  const safeW = Math.max(1, width);
  const safeH = Math.max(1, height);

  return {
    eyeKm,
    targetKm,
    forward,
    right,
    up,
    fovYRad: DEFAULT_FOV_Y_RAD,
    aspect: safeW / safeH,
    focusBodyId,
    focusPosKm,
    focusRadiusKm,
    focusBasis,
    distanceKm: clampedDist,
    altitudeKm,
    signedAltitudeKm,
  };
}

/**
 * Evaluates a smooth continuous 3D camera flight between two bodies/viewpoints.
 * Uses cubic ease-in-out + logarithmic distance interpolation so flying from Earth
 * surface to Moon, Mars, Saturn, or Solar System overview has zero pop or cut.
 */
export function evaluateCameraFlight(
  flight: TwinFlightState,
  nowMs: number,
  currentTargetPosKm: Vec3d,
): { readonly camera: TwinCameraState; readonly focusPosKm: Vec3d; readonly done: boolean } {
  const rawT = flight.durationMs > 0 ? (nowMs - flight.startMs) / flight.durationMs : 1;
  const t = Math.max(0, Math.min(1, rawT));
  const ease = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

  const sameBody = flight.from.focusBodyId === flight.to.focusBodyId;
  const focusPosKm: Vec3d = sameBody
    ? currentTargetPosKm
    : {
        x: flight.fromFocusPosKm.x + (currentTargetPosKm.x - flight.fromFocusPosKm.x) * ease,
        y: flight.fromFocusPosKm.y + (currentTargetPosKm.y - flight.fromFocusPosKm.y) * ease,
        z: flight.fromFocusPosKm.z + (currentTargetPosKm.z - flight.fromFocusPosKm.z) * ease,
      };

  // Arc camera slightly higher mid-flight when hopping between distinct bodies so you see the journey through space
  const logD0 = Math.log(Math.max(1, flight.from.distanceKm));
  const logD1 = Math.log(Math.max(1, flight.to.distanceKm));
  let logDist = logD0 + (logD1 - logD0) * ease;
  if (!sameBody) {
    const hopKm = vec3Length(vec3Sub(currentTargetPosKm, flight.fromFocusPosKm));
    const peakLog = Math.log(Math.max(flight.from.distanceKm, flight.to.distanceKm, hopKm * 0.45));
    const arcBoost = Math.sin(Math.PI * t) * Math.max(0, peakLog - Math.max(logD0, logD1)) * 0.55;
    logDist += arcBoost;
  }

  let dLon = flight.to.lonDeg - flight.from.lonDeg;
  if (dLon > 180) dLon -= 360;
  if (dLon < -180) dLon += 360;

  const allowUndergroundTilt = flight.from.tiltRad > MAX_TILT_RAD || flight.to.tiltRad > MAX_TILT_RAD;
  const fromRoll = flight.from.rollRad ?? 0;
  const toRoll = flight.to.rollRad ?? 0;
  const interpRoll = fromRoll + (toRoll - fromRoll) * ease;

  const camera: TwinCameraState = {
    focusBodyId: t >= 0.5 ? flight.to.focusBodyId : flight.from.focusBodyId,
    lonDeg: wrapLonDeg(flight.from.lonDeg + dLon * ease),
    latDeg: clampLatDeg(flight.from.latDeg + (flight.to.latDeg - flight.from.latDeg) * ease),
    distanceKm: Math.exp(logDist),
    tiltRad: clampTiltRad(flight.from.tiltRad + (flight.to.tiltRad - flight.from.tiltRad) * ease, allowUndergroundTilt),
    bearingRad: flight.from.bearingRad + (flight.to.bearingRad - flight.from.bearingRad) * ease,
    ...(Math.abs(interpRoll) > 1e-9 ? { rollRad: interpRoll } : {}),
  };

  return { camera: t >= 1 ? flight.to : camera, focusPosKm, done: t >= 1 };
}

/**
 * Builds a column-major Float32 WebGL2 View-Projection matrix for RTC coordinates
 * (where every vertex is already expressed as `worldPosKm - eyeKm`).
 */
export function buildRtcViewProjectionMatrix(
  frame: TwinCameraFrame,
  nearKm: number,
  farKm: number,
): Float32Array {
  const f = 1 / Math.tan(frame.fovYRad * 0.5);
  const nf = 1 / (nearKm - farKm);
  const p00 = f / frame.aspect;
  const p11 = f;
  const p22 = (farKm + nearKm) * nf;
  const p32 = 2 * farKm * nearKm * nf;

  // View rotation (camera at origin in RTC space):
  // x_cam = dot(right, p), y_cam = dot(up, p), z_cam = -dot(forward, p)
  const rx = frame.right.x;
  const ry = frame.right.y;
  const rz = frame.right.z;
  const ux = frame.up.x;
  const uy = frame.up.y;
  const uz = frame.up.z;
  const bx = -frame.forward.x;
  const by = -frame.forward.y;
  const bz = -frame.forward.z;

  // Column-major P * V
  const m = new Float32Array(16);
  // Column 0
  m[0] = p00 * rx;
  m[1] = p11 * ux;
  m[2] = p22 * bx;
  m[3] = -bx;
  // Column 1
  m[4] = p00 * ry;
  m[5] = p11 * uy;
  m[6] = p22 * by;
  m[7] = -by;
  // Column 2
  m[8] = p00 * rz;
  m[9] = p11 * uz;
  m[10] = p22 * bz;
  m[11] = -bz;
  // Column 3 (translation is 0 in RTC view, p32 in projection)
  m[12] = 0;
  m[13] = 0;
  m[14] = p32;
  m[15] = 0;
  return m;
}

/**
 * Projects a Float64 world point (km) onto 2D viewport CSS pixels using the exact same
 * RTC camera basis as WebGL2.
 */
export function projectWorldKmToScreen(
  worldPosKm: Vec3d,
  frame: TwinCameraFrame,
  width: number,
  height: number,
): ProjectedPoint2D {
  const rel = vec3Sub(worldPosKm, frame.eyeKm);
  const depthKm = vec3Dot(rel, frame.forward);
  if (depthKm <= 1e-4) {
    return { x: 0, y: 0, depthKm, visible: false };
  }
  const f = 1 / Math.tan(frame.fovYRad * 0.5);
  const camX = vec3Dot(rel, frame.right);
  const camY = vec3Dot(rel, frame.up);
  const ndcX = (camX / depthKm) * (f / frame.aspect);
  const ndcY = (camY / depthKm) * f;
  return {
    x: (ndcX * 0.5 + 0.5) * width,
    y: (0.5 - ndcY * 0.5) * height,
    depthKm,
    visible: true,
  };
}

/**
 * Computes a unit world-space ray direction from a viewport pixel coordinate.
 */
export function screenPixelToWorldRay(
  screenX: number,
  screenY: number,
  width: number,
  height: number,
  frame: TwinCameraFrame,
): Vec3d {
  const ndcX = (screenX / Math.max(1, width)) * 2 - 1;
  const ndcY = 1 - (screenY / Math.max(1, height)) * 2;
  const tanHalfY = Math.tan(frame.fovYRad * 0.5);
  const x = ndcX * tanHalfY * frame.aspect;
  const y = ndcY * tanHalfY;
  return vec3Normalize(
    vec3Add(
      frame.forward,
      vec3Add(vec3Scale(frame.right, x), vec3Scale(frame.up, y)),
    ),
  );
}

/**
 * Intersects a screen pixel ray against the focused planetary sphere to recover body-fixed (lon, lat).
 */
export function raycastFocusSphereLatLon(
  screenX: number,
  screenY: number,
  width: number,
  height: number,
  frame: TwinCameraFrame,
): { readonly lonDeg: number; readonly latDeg: number } | null {
  const rayDir = screenPixelToWorldRay(screenX, screenY, width, height, frame);
  const oc = vec3Sub(frame.eyeKm, frame.focusPosKm);
  const b = vec3Dot(oc, rayDir);
  const c = vec3Dot(oc, oc) - frame.focusRadiusKm * frame.focusRadiusKm;
  const disc = b * b - c;
  if (disc < 0) {
    return null;
  }
  const t = -b - Math.sqrt(disc);
  if (t <= 0) {
    return null;
  }
  const hitWorld = vec3Add(frame.eyeKm, vec3Scale(rayDir, t));
  const radialWorld = vec3Normalize(vec3Sub(hitWorld, frame.focusPosKm));
  const local = worldToLocalDirection(radialWorld, frame.focusBasis);
  const latDeg = Math.asin(Math.max(-1, Math.min(1, local.z))) * RAD2DEG;
  const lonDeg = Math.atan2(local.y, local.x) * RAD2DEG;
  return { lonDeg, latDeg };
}

export const EARTH_OBLIQUITY_DEG = 23.43928;
export const GALACTIC_ECLIPTIC_INCLINATION_DEG = 60.19;

/**
 * Exact spherical linear interpolation (slerp) between two unit vectors on the sphere.
 */
export function slerpUnitVec3(a: Vec3d, b: Vec3d, t: number): Vec3d {
  const clampedT = Math.max(0, Math.min(1, t));
  const dot = Math.max(-1, Math.min(1, vec3Dot(a, b)));
  const omega = Math.acos(dot);
  if (omega < 1e-5) {
    return vec3Normalize({
      x: a.x + (b.x - a.x) * clampedT,
      y: a.y + (b.y - a.y) * clampedT,
      z: a.z + (b.z - a.z) * clampedT,
    });
  }
  const sinOmega = Math.sin(omega);
  if (Math.abs(sinOmega) < 1e-6) {
    return vec3Normalize({
      x: a.x + (b.x - a.x) * clampedT,
      y: a.y + (b.y - a.y) * clampedT,
      z: a.z + (b.z - a.z) * clampedT,
    });
  }
  const w0 = Math.sin((1 - clampedT) * omega) / sinOmega;
  const w1 = Math.sin(clampedT * omega) / sinOmega;
  return vec3Normalize({
    x: a.x * w0 + b.x * w1,
    y: a.y * w0 + b.y * w1,
    z: a.z * w0 + b.z * w1,
  });
}

/**
 * Computes the analytical normalized subsolar annual dwell density [0..1] at geographic latitude `latDeg`:
 * d(phi) = 1 / sqrt(max(0.012, sin^2(eps) - sin^2(phi))) for |phi| <= eps (23.439 deg), smoothly feathered outside.
 * Peaks along the Tropics of Capricorn & Cancer (~+/-23.44 deg) where solar declination turns around at solstices.
 */
export function computeSubsolarDwellDensity(latDeg: number): number {
  if (!Number.isFinite(latDeg)) {
    return 0;
  }
  const absLat = Math.abs(latDeg);
  if (absLat >= 24.15) {
    return 0;
  }
  const sinEps = Math.sin(EARTH_OBLIQUITY_RAD);
  const sinLat = Math.sin(latDeg * DEG2RAD);
  const denom = Math.max(0.012, sinEps * sinEps - sinLat * sinLat);
  const raw = 1 / Math.sqrt(denom);
  const minRaw = 1 / sinEps;
  const maxRaw = 1 / Math.sqrt(0.012);
  const norm = Math.max(0, Math.min(1, (raw - minRaw) / (maxRaw - minRaw)));
  if (absLat <= 23.15) {
    return norm;
  }
  const f = (absLat - 23.15) / (24.15 - 23.15);
  const smoothFade = 1 - f * f * (3 - 2 * f);
  return norm * smoothFade;
}

/**
 * Orthonormal J2000 Ecliptic Galactic Plane basis tilted at the real 60.2 deg inclination
 * (east0 = Galactic Center in Sagittarius, pole = North Galactic Pole).
 */
export function computeGalacticPlaneBasis(): Basis3d {
  const ngpLon = 179.321 * DEG2RAD;
  const ngpLat = 29.811 * DEG2RAD;
  const pole = vec3Normalize({
    x: Math.cos(ngpLat) * Math.cos(ngpLon),
    y: Math.cos(ngpLat) * Math.sin(ngpLon),
    z: Math.sin(ngpLat),
  });
  const gcLon = 266.85 * DEG2RAD;
  const gcLat = -5.54 * DEG2RAD;
  const gcRaw: Vec3d = {
    x: Math.cos(gcLat) * Math.cos(gcLon),
    y: Math.cos(gcLat) * Math.sin(gcLon),
    z: Math.sin(gcLat),
  };
  const proj = vec3Dot(gcRaw, pole);
  const east0 = vec3Normalize(vec3Sub(gcRaw, vec3Scale(pole, proj)));
  const east90 = vec3Normalize(vec3Cross(pole, east0));
  return { east0, east90, pole };
}

/** Carrington / IAU solar equator inclination to the J2000 ecliptic (degrees). */
export const SOLAR_AXIAL_TILT_DEG = 7.25;
/** J2000 ecliptic longitude of the ascending node of the solar equator (degrees). */
export const SOLAR_ASCENDING_NODE_DEG = 75.76;

export type SolarObserverViewpointId = "goes-19" | "stereo-a" | "custom";
export type SunHemisphereView = "earth-facing" | "limb" | "far-side";

export interface SolarObserverViewpoint {
  readonly id: SolarObserverViewpointId;
  readonly label: string;
  /** Heliocentric observer position in J2000 ecliptic km (e.g. Earth/GOES-19 or STEREO-A). */
  readonly observerPosKm: Vec3d;
  /** Heliocentric Sun position in J2000 ecliptic km (defaults to origin). */
  readonly sunPosKm?: Vec3d;
}

export interface SolarObserverHemisphereBasis {
  readonly observerId: SolarObserverViewpointId;
  /** Unit vector from Sun center toward observer (center of observed disk, dot(N, dir) = +1). */
  readonly dir: Vec3d;
  /** Unit vector toward observer image-right (Solar West on disk, +u in GOES-19 SUVI). */
  readonly right: Vec3d;
  /** Unit vector toward Solar North projected onto observer sky plane (image-up, -v in GOES-19 SUVI). */
  readonly north: Vec3d;
  /** Sun's real 7.25 deg tilted rotational North Pole in J2000 ecliptic coordinates. */
  readonly solarPole: Vec3d;
  /** Sub-observer heliographic latitude B0 in degrees (+7.25 deg early Sep, -7.25 deg early Mar). */
  readonly subObserverLatDeg: number;
  /** Observer J2000 ecliptic longitude as seen from the Sun (degrees, -180..180). */
  readonly observerEclipticLonDeg: number;
  /** Observer J2000 ecliptic latitude as seen from the Sun (degrees, -90..90). */
  readonly observerEclipticLatDeg: number;
}

export interface SolarDiskUvProjection {
  readonly visible: boolean;
  readonly frontDot: number;
  readonly u: number;
  readonly v: number;
}

/**
 * Returns the Sun's true rotational North Pole unit vector in J2000 ecliptic coordinates
 * (Carrington / IAU inclination i = 7.25 deg, ascending node Omega = 75.76 deg, matching
 * IAU J2000 equatorial RA 286.13 deg, Dec +63.87 deg).
 */
export function computeSolarNorthPoleJ2000(): Vec3d {
  const iRad = SOLAR_AXIAL_TILT_DEG * DEG2RAD;
  const omegaRad = SOLAR_ASCENDING_NODE_DEG * DEG2RAD;
  return vec3Normalize({
    x: Math.sin(omegaRad) * Math.sin(iRad),
    y: -Math.cos(omegaRad) * Math.sin(iRad),
    z: Math.cos(iRad),
  });
}

/**
 * Computes the right-handed orthonormal sky-plane basis for a heliocentric solar-observing
 * spacecraft (GOES-19 in geostationary Earth orbit today; extensible to STEREO-A, Solar Orbiter, etc.)
 * anchored strictly to the live J2000 Sun -> observer vector and the Sun's 7.25 deg axial tilt.
 *
 * Basis orientation matches NOAA GOES-19 SUVI solar-north-up quicklook geometry:
 * - `dir`: Sun -> observer (dot(N, dir) > 0 is the physically observed hemisphere; <= 0 is unobserved far side)
 * - `north`: Solar North projected perpendicular to `dir` (-v in texture UV, top of disk)
 * - `right`: cross(north, dir) = Solar West (+u in texture UV, right of disk as seen from observer)
 */
export function computeSolarObserverHemisphereBasis(
  viewpoint: SolarObserverViewpoint,
): SolarObserverHemisphereBasis {
  const sunPos = viewpoint.sunPosKm ?? { x: 0, y: 0, z: 0 };
  const rawDir = vec3Sub(viewpoint.observerPosKm, sunPos);
  const rawLen = vec3Length(rawDir);
  const dir: Vec3d =
    Number.isFinite(rawLen) && rawLen > 1e-6
      ? { x: rawDir.x / rawLen, y: rawDir.y / rawLen, z: rawDir.z / rawLen }
      : { x: 1, y: 0, z: 0 };

  const solarPole = computeSolarNorthPoleJ2000();
  const poleDotDir = Math.max(-1, Math.min(1, vec3Dot(solarPole, dir)));
  const northRaw = vec3Sub(solarPole, vec3Scale(dir, poleDotDir));
  let north: Vec3d;
  if (vec3Length(northRaw) > 1e-6) {
    north = vec3Normalize(northRaw);
  } else {
    // Polar-observer fallback (e.g. hypothetical polar solar orbiter directly over solar pole)
    const fallbackRef: Vec3d = Math.abs(dir.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
    north = vec3Normalize(vec3Cross(fallbackRef, dir));
  }
  const right = vec3Normalize(vec3Cross(north, dir));

  const subObserverLatDeg = Math.asin(poleDotDir) * (180 / Math.PI);
  const observerEclipticLonDeg = wrapLonDeg(Math.atan2(dir.y, dir.x) * (180 / Math.PI));
  const observerEclipticLatDeg = Math.asin(Math.max(-1, Math.min(1, dir.z))) * (180 / Math.PI);

  return {
    observerId: viewpoint.id,
    dir,
    right,
    north,
    solarPole,
    subObserverLatDeg,
    observerEclipticLonDeg,
    observerEclipticLatDeg,
  };
}

/**
 * Computes Sun-centered J2000 ecliptic (lonDeg, latDeg) camera coordinates to inspect:
 * - `"earth-facing"`: squarely facing the live GOES-19 observed hemisphere from Earth's direction
 * - `"limb"`: quadrature view (+90 deg along ecliptic) showing both live observed & unobserved halves
 * - `"far-side"`: anti-Earth hemisphere (+180 deg) showing the honest unobserved solar far side
 */
export function computeSolarHemisphereCameraLonLat(
  basis: SolarObserverHemisphereBasis,
  side: SunHemisphereView,
): { readonly lonDeg: number; readonly latDeg: number } {
  const offsetDeg = side === "earth-facing" ? 0 : side === "limb" ? 90 : 180;
  // Earth-facing sits squarely on the Sun->Earth GOES-19 line of sight (0 deg elevation offset)
  // so 100% of the visible silhouette is observed Earth-facing disk; limb/far-side keep a gentle +6 deg tilt.
  const latOffsetDeg = side === "earth-facing" ? 0 : 6;
  return {
    lonDeg: wrapLonDeg(basis.observerEclipticLonDeg + offsetDeg),
    latDeg: clampLatDeg(basis.observerEclipticLatDeg + latOffsetDeg),
  };
}

/**
 * Classifies which solar hemisphere the 3D camera is currently facing relative to the
 * solar observer's line of sight (`Sun -> Earth` for GOES-19).
 */
export function classifySunCameraHemisphere(
  cameraPosKm: Vec3d,
  sunPosKm: Vec3d,
  basis: SolarObserverHemisphereBasis,
): { readonly side: SunHemisphereView; readonly facingDot: number } {
  const camVec = vec3Sub(cameraPosKm, sunPosKm);
  const len = vec3Length(camVec);
  if (!Number.isFinite(len) || len <= 1e-6) {
    return { side: "earth-facing", facingDot: 1 };
  }
  const camDir = { x: camVec.x / len, y: camVec.y / len, z: camVec.z / len };
  const facingDot = Math.max(-1, Math.min(1, vec3Dot(camDir, basis.dir)));
  const side: SunHemisphereView =
    facingDot > 0.25 ? "earth-facing" : facingDot < -0.25 ? "far-side" : "limb";
  return { side, facingDot };
}

/**
 * Projects a J2000 outward normal on the Sun sphere into the observer's orthographic disk UV
 * space (matching `SUN_FS`). Returns `visible: false` for EVERY far-side normal (`dot(N, dir) <= 0`)
 * so Earth-side GOES-19 telemetry is never mapped onto the unobserved far side.
 */
export function projectSolarNormalToObserverDiskUv(
  normalWorld: Vec3d,
  basis: SolarObserverHemisphereBasis,
  croppedDiskRadiusUv: number,
): SolarDiskUvProjection {
  const n = vec3Normalize(normalWorld);
  const frontDot = vec3Dot(n, basis.dir);
  if (frontDot <= 1e-9) {
    return { visible: false, frontDot, u: 0.5, v: 0.5 };
  }
  let dx = vec3Dot(n, basis.right);
  let dy = vec3Dot(n, basis.north);
  const r2 = dx * dx + dy * dy;
  if (r2 > 1) {
    const inv = 1 / Math.sqrt(r2);
    dx *= inv;
    dy *= inv;
  }
  const r = Math.hypot(dx, dy);
  const inset = 0.992;
  const mx = r > 1e-6 ? dx * inset : 0;
  const my = r > 1e-6 ? dy * inset : 0;
  return {
    visible: true,
    frontDot,
    u: 0.5 + mx * croppedDiskRadiusUv,
    v: 0.5 - my * croppedDiskRadiusUv,
  };
}

/**
 * Formats a continuous human-readable scale / altitude readout across the entire 10-order-of-magnitude
 * continuum (from 500 m surface altitude to 200+ AU interstellar space).
 */
export function formatContinuousScaleReadout(
  distanceKm: number,
  focusRadiusKm: number,
  focusBodyId: string,
): { readonly shortText: string; readonly fullText: string } {
  if (!Number.isFinite(distanceKm) || distanceKm <= 0) {
    return { shortText: "0 km", fullText: "0 km" };
  }
  const au = distanceKm / AU_KM;
  if (focusBodyId === "sun" || au >= 0.08) {
    const auFmt = au >= 100 ? au.toFixed(0) : au >= 10 ? au.toFixed(1) : au.toFixed(2);
    return {
      shortText: `${auFmt} AU`,
      fullText: `${auFmt} AU (${Math.round(distanceKm / 1_000_000).toLocaleString("en-US")} Mkm)`,
    };
  }
  const altKm = Math.max(0, distanceKm - focusRadiusKm);
  if (altKm >= 100_000) {
    const k = Math.round(altKm / 1_000);
    return {
      shortText: `${k.toLocaleString("en-US")}k km`,
      fullText: `${Math.round(altKm).toLocaleString("en-US")} km alt`,
    };
  }
  if (altKm >= 100) {
    const r = Math.round(altKm);
    return {
      shortText: `${r.toLocaleString("en-US")} km`,
      fullText: `${r.toLocaleString("en-US")} km alt`,
    };
  }
  if (altKm >= 1) {
    return {
      shortText: `${altKm.toFixed(1)} km`,
      fullText: `${altKm.toFixed(1)} km alt`,
    };
  }
  const meters = Math.max(10, Math.round(altKm * 1000));
  return {
    shortText: `${meters} m`,
    fullText: `${meters} m alt`,
  };
}
