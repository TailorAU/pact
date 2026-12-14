/**
 * Streaming WebGL2 Spherical Quadtree Tile Engine for Earth, Moon, and Mars in PACT System (4D).
 *
 * Pure ES2022 quadtree math & URL generation are exported without DOM dependencies so Node tests
 * verify tile selection, WebMercator bounds, parent fallback UV chains, and verified HTTPS origins.
 *
 * Verified CORS-enabled public tile origins (HTTP 200 + Access-Control-Allow-Origin: *):
 * - Earth Dark:      https://basemaps.cartocdn.com/dark_all/{z}/{x}/{y}@2x.png
 * - Earth Light:     https://basemaps.cartocdn.com/light_all/{z}/{x}/{y}@2x.png
 * - Earth Satellite: https://gibs.earthdata.nasa.gov (VIIRS NOAA-20 / SNPP + BlueMarble fallback)
 * - Moon LRO WAC:    https://cartocdn-gusc.global.ssl.fastly.net (OpenPlanetaryMap v0-1)
 * - Mars Viking:     https://cartocdn-gusc.global.ssl.fastly.net (OpenPlanetaryMap v0-2)
 */
import type { EmbedMessageEventLike, EmbedOriginPolicy } from "../ports/embed-bridge.js";
import type {
  GeoJsonOverlaySpec,
  GeoJsonPosition,
  Model3dSpec,
  PactGlobeConfig,
  PublicFeedsConfig,
  Timeline4dConfig,
  Timeline4dMode,
  TimelineMilestone,
} from "./fabric-overlay-types.js";
import {
  MARS_OPM_TILE_URL,
  MOON_OPM_TILE_URL,
  type BasemapMode,
  type CelestialBodyId,
} from "./map-helpers.js";
import {
  DEG2RAD,
  latLonToLocalUnit,
  localToWorldDirection,
  RAD2DEG,
  vec3Add,
  vec3Dot,
  vec3Length,
  vec3Scale,
  vec3Sub,
  worldToLocalDirection,
  type TwinCameraFrame,
  type Vec3d,
} from "./digital-twin-math.js";

export type TiledBodyId = CelestialBodyId; // "earth" | "moon" | "mars"

export const WORLD_TILE_ORIGIN = "https://server.arcgisonline.com";
export const WORLD_IMAGERY_TILE_TEMPLATE =
  "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}";
export const WORLD_DARK_TILE_TEMPLATE =
  "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}";
export const WORLD_LIGHT_TILE_TEMPLATE =
  "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}";
export const GIBS_BLUEMARBLE_TILE_TEMPLATE =
  "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/BlueMarble_ShadedRelief_Bathymetry/default/GoogleMapsCompatible_Level8/{z}/{y}/{x}.jpg";
export const GIBS_BLACK_MARBLE_TILE_TEMPLATE =
  "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_Black_Marble/default/GoogleMapsCompatible_Level8/{z}/{y}/{x}.png";
export const BLACK_MARBLE_MAX_ZOOM = 8;

const STRICT_UTC_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_MERCATOR_LAT = 85.05112877980659;

export interface TileCoord {
  readonly z: number;
  readonly x: number;
  readonly y: number;
}

export interface TileBoundsDeg {
  readonly lonMin: number;
  readonly lonMax: number;
  readonly latMin: number;
  readonly latMax: number;
}

export type GeoBoundsWsen = readonly [number, number, number, number];

export interface DisplacedPatchGeometry {
  /**
   * Interleaved vertex buffer per vertex (9 floats = 36 bytes):
   *   [localDirX, localDirY, localDirZ, elevKm, localNormalX, localNormalY, localNormalZ, gridU, gridV]
   */
  readonly vertices: Float32Array;
  readonly hasElevation: boolean;
  readonly maxElevationM: number;
}

export function doesTileIntersectBounds(tile: TileBoundsDeg, bounds?: GeoBoundsWsen): boolean {
  if (!bounds) {
    return true;
  }
  const [west, south, east, north] = bounds;
  if (!Number.isFinite(west) || !Number.isFinite(south) || !Number.isFinite(east) || !Number.isFinite(north)) {
    return true;
  }
  return tile.lonMax >= west && tile.lonMin <= east && tile.latMax >= south && tile.latMin <= north;
}

export function buildCustomRasterTileUrl(urlTemplate: string, z: number, x: number, y: number): string {
  const maxY = Math.pow(2, z) - 1;
  const tmsY = Math.max(0, maxY - y);
  return urlTemplate
    .replaceAll("{z}", String(z))
    .replaceAll("{x}", String(x))
    .replaceAll("{y}", String(y))
    .replaceAll("{-y}", String(tmsY))
    .replaceAll("{tms_y}", String(tmsY));
}

export function customRasterTileKey(
  layerId: string,
  urlTemplate: string,
  z: number,
  x: number,
  y: number,
): string {
  return `custom:${layerId}:${urlTemplate}:${z}/${x}/${y}`;
}

/**
 * Builds a radially displaced spherical quadtree tile patch with sunlit finite-difference
 * surface normals in body-fixed coordinates for DEM terrain rendering (Terrarium / Terrain-RGB).
 * Pure math (zero DOM globals) so Node tests verify vertex displacement and slope normals directly.
 */
export function buildDisplacedTilePatchGeometry(
  tile: TileBoundsDeg,
  gridN: number,
  radiusKm: number,
  sampleElevationM: (latDeg: number, lonDeg: number) => number | null,
  verticalExaggeration = 1,
): DisplacedPatchGeometry {
  const safeGrid = Math.max(2, Math.min(32, Math.floor(gridN)));
  const exag = Number.isFinite(verticalExaggeration) && verticalExaggeration > 0 ? verticalExaggeration : 1;
  const vertCount = (safeGrid + 1) * (safeGrid + 1);
  const vertices = new Float32Array(vertCount * 9);

  const mercMax = Math.log(Math.tan(Math.PI * 0.25 + Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, tile.latMax)) * DEG2RAD * 0.5));
  const mercMin = Math.log(Math.tan(Math.PI * 0.25 + Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, tile.latMin)) * DEG2RAD * 0.5));
  const stepLonDeg = Math.max(1e-5, (tile.lonMax - tile.lonMin) / (safeGrid * 2));
  const stepLatDeg = Math.max(1e-5, (tile.latMax - tile.latMin) / (safeGrid * 2));
  const radiusM = Math.max(1, radiusKm) * 1000;

  let hasElevation = false;
  let maxElevationM = 0;
  let off = 0;

  for (let iy = 0; iy <= safeGrid; iy += 1) {
    const v = iy / safeGrid;
    const mercY = mercMax + (mercMin - mercMax) * v;
    const latRad = Math.atan(Math.sinh(mercY));
    const latDeg = latRad * (180 / Math.PI);
    const cosLat = Math.cos(latRad);
    const sinLat = Math.sin(latRad);
    const dxM = Math.max(1, 2 * stepLonDeg * DEG2RAD * radiusM * Math.max(0.05, cosLat));
    const dyM = Math.max(1, 2 * stepLatDeg * DEG2RAD * radiusM);

    for (let ix = 0; ix <= safeGrid; ix += 1) {
      const u = ix / safeGrid;
      const lonDeg = tile.lonMin + (tile.lonMax - tile.lonMin) * u;
      const lonRad = lonDeg * DEG2RAD;
      const cosLon = Math.cos(lonRad);
      const sinLon = Math.sin(lonRad);

      // Outward unit radial vector (Up in body-fixed frame)
      const ux = cosLat * cosLon;
      const uy = cosLat * sinLon;
      const uz = sinLat;

      const rawH = sampleElevationM(latDeg, lonDeg);
      const hM = rawH !== null && Number.isFinite(rawH) ? rawH : 0;
      if (rawH !== null && Number.isFinite(rawH)) {
        hasElevation = true;
        if (Math.abs(rawH) > Math.abs(maxElevationM)) {
          maxElevationM = rawH;
        }
      }
      const elevKm = (hM * exag) / 1000;

      // Sunlit slope normal via central finite differences in local ENU tangent frame
      let nx = ux;
      let ny = uy;
      let nz = uz;
      if (rawH !== null) {
        const hE = sampleElevationM(latDeg, lonDeg + stepLonDeg) ?? hM;
        const hW = sampleElevationM(latDeg, lonDeg - stepLonDeg) ?? hM;
        const hN = sampleElevationM(Math.min(MAX_MERCATOR_LAT, latDeg + stepLatDeg), lonDeg) ?? hM;
        const hS = sampleElevationM(Math.max(-MAX_MERCATOR_LAT, latDeg - stepLatDeg), lonDeg) ?? hM;

        const dhdx = ((hE - hW) * exag) / dxM;
        const dhdy = ((hN - hS) * exag) / dyM;

        // Body-fixed local East & North tangent unit vectors
        const ex = -sinLon;
        const ey = cosLon;
        const ez = 0;
        const northX = -sinLat * cosLon;
        const northY = -sinLat * sinLon;
        const northZ = cosLat;

        const rx = ux - dhdx * ex - dhdy * northX;
        const ry = uy - dhdx * ey - dhdy * northY;
        const rz = uz - dhdx * ez - dhdy * northZ;
        const rLen = Math.hypot(rx, ry, rz);
        if (Number.isFinite(rLen) && rLen > 1e-9) {
          nx = rx / rLen;
          ny = ry / rLen;
          nz = rz / rLen;
        }
      }

      vertices[off++] = ux;
      vertices[off++] = uy;
      vertices[off++] = uz;
      vertices[off++] = elevKm;
      vertices[off++] = nx;
      vertices[off++] = ny;
      vertices[off++] = nz;
      vertices[off++] = u;
      vertices[off++] = v;
    }
  }

  return { vertices, hasElevation, maxElevationM };
}

export interface SelectedQuadtreeTile extends TileCoord, TileBoundsDeg {}

export interface TileUvSubRect {
  readonly u0: number;
  readonly v0: number;
  readonly u1: number;
  readonly v1: number;
}

export interface ResolvedTileTexture<T> {
  readonly texture: T;
  readonly uv: TileUvSubRect;
  readonly sourceZ: number;
}

export function isTiledSurfaceBody(bodyId: string): bodyId is TiledBodyId {
  return bodyId === "earth" || bodyId === "moon" || bodyId === "mars";
}

export const MAX_TILE_ZOOM = 18;

export function getMaxTileZoom(body: TiledBodyId, basemap: BasemapMode): number {
  if (body === "moon" || body === "mars") {
    return 7;
  }
  return basemap === "satellite" ? MAX_TILE_ZOOM : 15;
}

export function tileCoordKey(body: TiledBodyId, basemap: BasemapMode, utcDate: string, z: number, x: number, y: number): string {
  const layerTag = body === "earth" ? (basemap === "satellite" && utcDate ? `sat-${utcDate}` : basemap) : body;
  return `${body}:${layerTag}:${z}/${x}/${y}`;
}

export function nightLightsTileKey(z: number, x: number, y: number): string {
  return `earth:night-lights:${z}/${x}/${y}`;
}

export function buildNightLightsTileUrl(z: number, x: number, y: number): string {
  const safeZ = Math.max(0, Math.min(BLACK_MARBLE_MAX_ZOOM, Math.floor(z)));
  return GIBS_BLACK_MARBLE_TILE_TEMPLATE
    .replace("{z}", String(safeZ))
    .replace("{y}", String(y))
    .replace("{x}", String(x));
}

export function buildPlanetaryTileUrl(
  body: TiledBodyId,
  basemap: BasemapMode,
  utcDate: string,
  z: number,
  x: number,
  y: number,
): string {
  if (body === "moon") {
    return MOON_OPM_TILE_URL.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y));
  }
  if (body === "mars") {
    return MARS_OPM_TILE_URL.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y));
  }
  if (basemap === "light") {
    return WORLD_LIGHT_TILE_TEMPLATE.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y));
  }
  if (basemap === "dark") {
    return WORLD_DARK_TILE_TEMPLATE.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y));
  }
  // Earth Satellite: when a specific UTC date (gd) is explicitly provided and z <= 8, stream daily NASA GIBS VIIRS;
  // otherwise stream seamless high-res World Imagery all the way from 200 AU down to street level (z=16)!
  if (STRICT_UTC_DATE_RE.test(utcDate) && z <= 8) {
    const year = Number(utcDate.slice(0, 4));
    const product =
      year >= 2020 ? "VIIRS_NOAA20_CorrectedReflectance_TrueColor" : "VIIRS_SNPP_CorrectedReflectance_TrueColor";
    return `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/${product}/default/${utcDate}/GoogleMapsCompatible_Level9/${z}/${y}/${x}.jpg`;
  }
  return WORLD_IMAGERY_TILE_TEMPLATE.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y));
}

export function buildPlanetaryTileFallbackUrl(
  body: TiledBodyId,
  basemap: BasemapMode,
  z: number,
  x: number,
  y: number,
): string | null {
  if (body === "earth" && basemap === "satellite") {
    return WORLD_IMAGERY_TILE_TEMPLATE.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y));
  }
  return null;
}

/**
 * Exact EPSG:3857 WebMercator tile bounds in degrees.
 * y = 0 is the North edge (+85.051 deg), y = 2^z - 1 is the South edge (-85.051 deg).
 */
export function tileBoundsDeg(z: number, x: number, y: number): TileBoundsDeg {
  const n = Math.pow(2, z);
  const lonMin = (x / n) * 360 - 180;
  const lonMax = ((x + 1) / n) * 360 - 180;
  const latMax = Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * (180 / Math.PI);
  const latMin = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 1)) / n))) * (180 / Math.PI);
  return {
    lonMin,
    lonMax,
    latMin: Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, latMin)),
    latMax: Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, latMax)),
  };
}

/**
 * Walks up the quadtree parent hierarchy to find the highest-resolution already-loaded
 * ancestor texture and computes its exact UV sub-rectangle so zooming never flashes black.
 */
export function resolveTileFallbackChain<T>(
  z: number,
  x: number,
  y: number,
  lookup: (tz: number, tx: number, ty: number) => T | null,
): ResolvedTileTexture<T> | null {
  const direct = lookup(z, x, y);
  if (direct !== null) {
    return { texture: direct, uv: { u0: 0, v0: 0, u1: 1, v1: 1 }, sourceZ: z };
  }
  let cz = z;
  let cx = x;
  let cy = y;
  let u0 = 0;
  let v0 = 0;
  let span = 1;

  while (cz > 0) {
    const qx = cx & 1;
    const qy = cy & 1;
    span *= 0.5;
    u0 = u0 * 0.5 + qx * 0.5;
    v0 = v0 * 0.5 + qy * 0.5;
    cz -= 1;
    cx >>= 1;
    cy >>= 1;
    const parentTex = lookup(cz, cx, cy);
    if (parentTex !== null) {
      return {
        texture: parentTex,
        uv: { u0, v0, u1: u0 + span, v1: v0 + span },
        sourceZ: cz,
      };
    }
  }
  return null;
}

/**
 * Computes the target maximum quadtree zoom level for a given camera distance, local DEM surface elevation & viewport size.
 */
export function computeTargetTileZoom(
  cameraDistKm: number,
  bodyRadiusKm: number,
  viewportMinPx: number,
  maxZoom: number,
  surfaceElevKm = 0,
): number {
  const safeSurfElevKm = Number.isFinite(surfaceElevKm) ? surfaceElevKm : 0;
  const altKm = Math.max(0.02, Math.abs(cameraDistKm - (bodyRadiusKm + safeSurfElevKm)));
  const focalPx = Math.max(240, viewportMinPx) / (2 * Math.tan(22.5 * DEG2RAD));
  const kmPerPx = altKm / focalPx;
  const circumferenceKm = 2 * Math.PI * Math.max(100, bodyRadiusKm);
  const rawZ = Math.log2(circumferenceKm / Math.max(1e-6, 256 * kmPerPx));
  return Math.max(1, Math.min(maxZoom, Math.floor(rawZ + 0.55)));
}

/**
 * Pure spherical quadtree tile selector with horizon culling, frustum culling, DEM-aware AGL LOD,
 * and close-range site subdivision up to z=18.
 * Returns at most `maxTiles` visible leaf tiles sorted coarse-to-fine.
 */
export function selectVisibleQuadtreeTiles(options: {
  readonly frame: TwinCameraFrame;
  readonly bodyPosKm: Vec3d;
  readonly bodyRadiusKm: number;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly maxZoom: number;
  readonly maxTiles?: number;
  readonly sampleElevationM?: (latDeg: number, lonDeg: number) => number | null;
  readonly verticalExaggeration?: number;
}): readonly SelectedQuadtreeTile[] {
  const { frame, bodyPosKm, bodyRadiusKm, viewportWidth, viewportHeight, maxZoom } = options;
  const maxTiles = options.maxTiles ?? 64;
  const sampleDem = options.sampleElevationM;
  const demExag =
    typeof options.verticalExaggeration === "number" &&
    Number.isFinite(options.verticalExaggeration) &&
    options.verticalExaggeration > 0
      ? options.verticalExaggeration
      : 1;

  const camFromCenter = vec3Sub(frame.eyeKm, bodyPosKm);
  const camDistKm = vec3Length(camFromCenter);
  if (!Number.isFinite(camDistKm) || camDistKm <= bodyRadiusKm * 0.5) {
    return [];
  }
  const camDirWorld = vec3Scale(camFromCenter, 1 / camDistKm);
  const horizonCos = Math.min(0.9999, bodyRadiusKm / Math.max(bodyRadiusKm * 1.00001, camDistKm));
  const tanHalfY = Math.tan(frame.fovYRad * 0.5);
  const focalPx = Math.max(200, viewportHeight) / (2 * tanHalfY);

  // Compute sub-camera & ray-ground look-at (lon, lat) so low-altitude site views never cull covering ancestor tiles
  const camLocal = worldToLocalDirection(camDirWorld, frame.focusBasis);
  const camLatDeg = Math.asin(Math.max(-1, Math.min(1, camLocal.z))) * RAD2DEG;
  const camLonDeg = Math.atan2(camLocal.y, camLocal.x) * RAD2DEG;
  let lookLonDeg = camLonDeg;
  let lookLatDeg = camLatDeg;
  {
    const oc = camFromCenter;
    const bDot = vec3Dot(oc, frame.forward);
    const cVal = vec3Dot(oc, oc) - bodyRadiusKm * bodyRadiusKm;
    const disc = bDot * bDot - cVal;
    if (disc >= 0) {
      const tHit = -bDot - Math.sqrt(disc);
      if (tHit > 0) {
        const hitWorld = vec3Add(frame.eyeKm, vec3Scale(frame.forward, tHit));
        const hitDir = vec3Scale(vec3Sub(hitWorld, bodyPosKm), 1 / Math.max(1e-6, vec3Length(vec3Sub(hitWorld, bodyPosKm))));
        const hitLocal = worldToLocalDirection(hitDir, frame.focusBasis);
        lookLatDeg = Math.asin(Math.max(-1, Math.min(1, hitLocal.z))) * RAD2DEG;
        lookLonDeg = Math.atan2(hitLocal.y, hitLocal.x) * RAD2DEG;
      }
    }
  }

  // DEM-aware AGL altitude so 50-150 m AGL views over elevated plateaus pick crisp z=17..18 tiles!
  const sampleElevKm = (latDeg: number, lonDeg: number): number => {
    if (!sampleDem) return 0;
    const hM = sampleDem(latDeg, lonDeg);
    return hM !== null && Number.isFinite(hM) ? (hM * demExag) / 1000 : 0;
  };
  const localSurfaceElevKm = sampleDem
    ? Math.max(sampleElevKm(lookLatDeg, lookLonDeg), sampleElevKm(camLatDeg, camLonDeg))
    : 0;
  const targetMaxZ = computeTargetTileZoom(
    camDistKm,
    bodyRadiusKm,
    Math.min(viewportWidth, viewportHeight),
    maxZoom,
    localSurfaceElevKm,
  );

  // When viewing from far orbit, z=2 (16 tiles max, ~6-8 visible) gives crisp full-sphere coverage immediately
  const minSubdivideZ = camDistKm < bodyRadiusKm * 28 ? Math.min(2, maxZoom) : 1;

  interface Candidate {
    readonly z: number;
    readonly x: number;
    readonly y: number;
    readonly bounds: TileBoundsDeg;
    readonly screenSizePx: number;
  }

  const isTileVisibleAndSized = (z: number, x: number, y: number): Candidate | null => {
    const b = tileBoundsDeg(z, x, y);
    const midLon = (b.lonMin + b.lonMax) * 0.5;
    const midLat = (b.latMin + b.latMax) * 0.5;

    const clampedLookLon = Math.max(b.lonMin, Math.min(b.lonMax, lookLonDeg));
    const clampedLookLat = Math.max(b.latMin, Math.min(b.latMax, lookLatDeg));
    const clampedCamLon = Math.max(b.lonMin, Math.min(b.lonMax, camLonDeg));
    const clampedCamLat = Math.max(b.latMin, Math.min(b.latMax, camLatDeg));
    const containsLookOrCam =
      (lookLonDeg >= b.lonMin && lookLonDeg <= b.lonMax && lookLatDeg >= b.latMin && lookLatDeg <= b.latMax) ||
      (camLonDeg >= b.lonMin && camLonDeg <= b.lonMax && camLatDeg >= b.latMin && camLatDeg <= b.latMax);

    // Sample closest tile point to look-at & sub-camera + center + 4 corners on sphere
    const sampleCoords: readonly [number, number][] = [
      [clampedLookLon, clampedLookLat],
      [clampedCamLon, clampedCamLat],
      [midLon, midLat],
      [b.lonMin, b.latMin],
      [b.lonMax, b.latMin],
      [b.lonMin, b.latMax],
      [b.lonMax, b.latMax],
    ];

    const closestDir = localToWorldDirection(latLonToLocalUnit(clampedCamLon, clampedCamLat), frame.focusBasis);
    const dLatRad = (b.latMax - b.latMin) * DEG2RAD;
    const dLonRad = (b.lonMax - b.lonMin) * DEG2RAD * Math.max(0.15, Math.cos(midLat * DEG2RAD));
    const tileRadiusRad = Math.hypot(dLatRad, dLonRad) * 0.62;

    // 1. Horizon cull (never cull a tile covering the sub-camera or look-at point)
    if (!containsLookOrCam) {
      const cosAng = vec3Dot(closestDir, camDirWorld);
      const maxVisibleAngle = Math.acos(horizonCos) + Math.min(0.35, tileRadiusRad) + 0.12;
      if (cosAng < Math.cos(Math.min(Math.PI, maxVisibleAngle))) {
        return null;
      }
    }

    // 2. Frustum cull + nearest distance estimate
    let minNdcX = Number.POSITIVE_INFINITY;
    let maxNdcX = Number.NEGATIVE_INFINITY;
    let minNdcY = Number.POSITIVE_INFINITY;
    let maxNdcY = Number.NEGATIVE_INFINITY;
    let anyInFront = false;
    let minSampleDist = Number.POSITIVE_INFINITY;

    for (const [lon, lat] of sampleCoords) {
      const dir = localToWorldDirection(latLonToLocalUnit(lon, lat), frame.focusBasis);
      const ptElevKm = sampleDem ? sampleElevKm(lat, lon) : 0;
      const ptWorld = vec3Add(bodyPosKm, vec3Scale(dir, bodyRadiusKm + ptElevKm));
      const rel = vec3Sub(ptWorld, frame.eyeKm);
      const dist = vec3Length(rel);
      if (dist < minSampleDist) {
        minSampleDist = dist;
      }
      const depth = vec3Dot(rel, frame.forward);
      if (depth > 0.005) {
        anyInFront = true;
        const nx = (vec3Dot(rel, frame.right) / depth) / (tanHalfY * frame.aspect);
        const ny = (vec3Dot(rel, frame.up) / depth) / tanHalfY;
        if (nx < minNdcX) minNdcX = nx;
        if (nx > maxNdcX) maxNdcX = nx;
        if (ny < minNdcY) minNdcY = ny;
        if (ny > maxNdcY) maxNdcY = ny;
      }
    }

    if (!containsLookOrCam) {
      if (!anyInFront) {
        return null;
      }
      const pad = z <= 2 ? 0.65 : 0.25;
      if (maxNdcX < -1 - pad || minNdcX > 1 + pad || maxNdcY < -1 - pad || minNdcY > 1 + pad) {
        return null;
      }
    }

    const arcKm = bodyRadiusKm * Math.max(dLatRad, dLonRad);
    const screenSizePx = (arcKm / Math.max(0.02, minSampleDist)) * focalPx;
    return { z, x, y, bounds: b, screenSizePx };
  };

  // Start at z=1 (4 tiles covering whole sphere cleanly)
  const queue: Candidate[] = [];
  for (let x = 0; x < 2; x += 1) {
    for (let y = 0; y < 2; y += 1) {
      const c = isTileVisibleAndSized(1, x, y);
      if (c) {
        queue.push(c);
      }
    }
  }

  const leaves: SelectedQuadtreeTile[] = [];
  while (queue.length > 0) {
    // Subdivide largest screen-space tiles first when under budget
    queue.sort((a, b) => b.screenSizePx - a.screenSizePx);
    const cur = queue.shift()!;
    const shouldSubdivide =
      cur.z < targetMaxZ &&
      (cur.z < minSubdivideZ || cur.screenSizePx > 265) &&
      leaves.length + queue.length + 4 <= maxTiles;

    if (shouldSubdivide) {
      const nz = cur.z + 1;
      const children: Candidate[] = [];
      for (let dx = 0; dx < 2; dx += 1) {
        for (let dy = 0; dy < 2; dy += 1) {
          const child = isTileVisibleAndSized(nz, cur.x * 2 + dx, cur.y * 2 + dy);
          if (child) {
            children.push(child);
          }
        }
      }
      if (children.length > 0) {
        queue.push(...children);
        continue;
      }
    }

    leaves.push({
      z: cur.z,
      x: cur.x,
      y: cur.y,
      lonMin: cur.bounds.lonMin,
      lonMax: cur.bounds.lonMax,
      latMin: cur.bounds.latMin,
      latMax: cur.bounds.latMax,
    });
  }

  return leaves.sort((a, b) => a.z - b.z || a.x - b.x || a.y - b.y);
}

// ============================================================================
// Pure Zero-DOM Fabric Overlay, Picking, Schedule Timeline & Embed Validators
// ============================================================================

export function parseRgbaColor(
  color: string | undefined,
  fallback: readonly [number, number, number, number],
): readonly [number, number, number, number] {
  if (!color || typeof color !== "string") {
    return fallback;
  }
  const s = color.trim();
  if (s.startsWith("#")) {
    const hex = s.slice(1);
    if (hex.length === 3) {
      const r = Number.parseInt(hex[0]! + hex[0]!, 16);
      const g = Number.parseInt(hex[1]! + hex[1]!, 16);
      const b = Number.parseInt(hex[2]! + hex[2]!, 16);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        return [r / 255, g / 255, b / 255, fallback[3]];
      }
    } else if (hex.length === 6) {
      const n = Number.parseInt(hex, 16);
      if (Number.isFinite(n)) {
        return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, fallback[3]];
      }
    } else if (hex.length === 8) {
      const r = Number.parseInt(hex.slice(0, 2), 16);
      const g = Number.parseInt(hex.slice(2, 4), 16);
      const b = Number.parseInt(hex.slice(4, 6), 16);
      const a = Number.parseInt(hex.slice(6, 8), 16);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b) && Number.isFinite(a)) {
        return [r / 255, g / 255, b / 255, a / 255];
      }
    }
  }
  const rgbaMatch = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*([0-9.]+))?\s*\)$/i.exec(s);
  if (rgbaMatch) {
    const r = Math.min(255, Number(rgbaMatch[1])) / 255;
    const g = Math.min(255, Number(rgbaMatch[2])) / 255;
    const b = Math.min(255, Number(rgbaMatch[3])) / 255;
    const a = rgbaMatch[4] !== undefined ? Math.max(0, Math.min(1, Number(rgbaMatch[4]))) : fallback[3];
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b) && Number.isFinite(a)) {
      return [r, g, b, a];
    }
  }
  return fallback;
}

/**
 * Evaluates whether an overlay or 3D model is visible at `currentTimeMs` given optional
 * ISO-8601 `visibleFrom` and `visibleUntil` inclusive temporal window bounds.
 */
export function isWithinTemporalWindow(
  currentTimeMs: number,
  visibleFrom?: string,
  visibleUntil?: string,
): boolean {
  if (!Number.isFinite(currentTimeMs)) {
    return true;
  }
  if (visibleFrom) {
    const fromMs = Date.parse(visibleFrom);
    if (Number.isFinite(fromMs) && currentTimeMs < fromMs) {
      return false;
    }
  }
  if (visibleUntil) {
    const untilMs = Date.parse(visibleUntil);
    if (Number.isFinite(untilMs) && currentTimeMs > untilMs) {
      return false;
    }
  }
  return true;
}

function stripClosingRingPoint(ring: readonly GeoJsonPosition[]): readonly (readonly [number, number])[] {
  const pts: [number, number][] = [];
  for (const pos of ring) {
    const lon = pos[0];
    const lat = pos[1];
    if (typeof lon === "number" && Number.isFinite(lon) && typeof lat === "number" && Number.isFinite(lat)) {
      pts.push([lon, lat]);
    }
  }
  if (pts.length >= 2) {
    const first = pts[0]!;
    const last = pts[pts.length - 1]!;
    if (Math.abs(first[0] - last[0]) < 1e-12 && Math.abs(first[1] - last[1]) < 1e-12) {
      pts.pop();
    }
  }
  return pts;
}

function signedArea2D(pts: readonly (readonly [number, number])[]): number {
  let area = 0;
  for (let i = 0; i < pts.length; i += 1) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    area += a[0] * b[1] - b[0] * a[1];
  }
  return area * 0.5;
}

function pointInTriangle2D(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
): boolean {
  const c1 = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
  const c2 = (cx - bx) * (py - by) - (cy - by) * (px - bx);
  const c3 = (ax - cx) * (py - cy) - (ay - cy) * (px - cx);
  return c1 >= -1e-12 && c2 >= -1e-12 && c3 >= -1e-12;
}

/**
 * Pure ear-clipping 2D triangulation returning CCW triangle index triplets into normalized CCW ring points.
 */
export function triangulateRing2D(
  ring: readonly GeoJsonPosition[],
): { readonly points: readonly (readonly [number, number])[]; readonly indices: readonly number[] } {
  const raw = stripClosingRingPoint(ring);
  if (raw.length < 3) {
    return { points: raw, indices: [] };
  }
  const points = signedArea2D(raw) < 0 ? [...raw].reverse() : [...raw];
  const remaining: number[] = [];
  for (let i = 0; i < points.length; i += 1) {
    remaining.push(i);
  }
  const indices: number[] = [];
  let guard = points.length * points.length + 16;

  while (remaining.length > 3 && guard > 0) {
    guard -= 1;
    let clipped = false;
    const len = remaining.length;
    for (let i = 0; i < len; i += 1) {
      const iPrev = remaining[(i + len - 1) % len]!;
      const iCurr = remaining[i]!;
      const iNext = remaining[(i + 1) % len]!;
      const a = points[iPrev]!;
      const b = points[iCurr]!;
      const c = points[iNext]!;
      const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      if (cross <= 1e-14) {
        continue;
      }
      let containsAny = false;
      for (let j = 0; j < len; j += 1) {
        const idx = remaining[j]!;
        if (idx === iPrev || idx === iCurr || idx === iNext) continue;
        const p = points[idx]!;
        if (pointInTriangle2D(p[0], p[1], a[0], a[1], b[0], b[1], c[0], c[1])) {
          containsAny = true;
          break;
        }
      }
      if (!containsAny) {
        indices.push(iPrev, iCurr, iNext);
        remaining.splice(i, 1);
        clipped = true;
        break;
      }
    }
    if (!clipped) {
      break;
    }
  }
  if (remaining.length === 3) {
    indices.push(remaining[0]!, remaining[1]!, remaining[2]!);
  } else if (remaining.length > 3) {
    const root = remaining[0]!;
    for (let i = 1; i + 1 < remaining.length; i += 1) {
      indices.push(root, remaining[i]!, remaining[i + 1]!);
    }
  }
  return { points, indices };
}

export function pointInRing2D(lon: number, lat: number, ring: readonly GeoJsonPosition[]): boolean {
  const pts = stripClosingRingPoint(ring);
  if (pts.length < 3) {
    return false;
  }
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const pi = pts[i]!;
    const pj = pts[j]!;
    const xi = pi[0];
    const yi = pi[1];
    const xj = pj[0];
    const yj = pj[1];
    const intersects = yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-18) + xi;
    if (intersects) {
      inside = !inside;
    }
  }
  return inside;
}

export function pointInPolygonRings2D(
  lon: number,
  lat: number,
  rings: readonly (readonly GeoJsonPosition[])[],
): boolean {
  const outer = rings[0];
  if (!outer || !pointInRing2D(lon, lat, outer)) {
    return false;
  }
  for (let i = 1; i < rings.length; i += 1) {
    if (pointInRing2D(lon, lat, rings[i]!)) {
      return false;
    }
  }
  return true;
}

/**
 * Exact Ray-AABB slab intersection returning nearest positive t (or null on miss).
 */
export function intersectRayAabb(
  origin: Vec3d,
  dir: Vec3d,
  min: readonly [number, number, number],
  max: readonly [number, number, number],
): number | null {
  let tMin = Number.NEGATIVE_INFINITY;
  let tMax = Number.POSITIVE_INFINITY;
  const axes: readonly [number, number, number, number][] = [
    [origin.x, dir.x, min[0], max[0]],
    [origin.y, dir.y, min[1], max[1]],
    [origin.z, dir.z, min[2], max[2]],
  ];
  for (const [o, d, bMin, bMax] of axes) {
    if (Math.abs(d) < 1e-12) {
      if (o < bMin || o > bMax) {
        return null;
      }
    } else {
      let t1 = (bMin - o) / d;
      let t2 = (bMax - o) / d;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
      if (t1 > tMin) tMin = t1;
      if (t2 < tMax) tMax = t2;
      if (tMin > tMax) {
        return null;
      }
    }
  }
  if (tMax < 0) {
    return null;
  }
  return tMin >= 0 ? tMin : tMax;
}

export const DEFAULT_SCHEDULE_START_ISO = "2026-01-01T00:00:00.000Z";
export const DEFAULT_SCHEDULE_END_ISO = "2036-12-31T23:59:59.000Z";

export interface ResolvedTimelineState {
  readonly mode: Timeline4dMode;
  readonly startIso: string;
  readonly endIso: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly currentIso: string;
  readonly currentMs: number;
  readonly milestones: readonly TimelineMilestone[];
}

function parseIsoMsOrFallback(iso: string | undefined, fallbackMs: number): number {
  if (!iso || typeof iso !== "string") {
    return fallbackMs;
  }
  const ms = Date.parse(iso.trim());
  return Number.isFinite(ms) ? ms : fallbackMs;
}

export function resolveTimelineState(config?: Timeline4dConfig): ResolvedTimelineState {
  const defaultStartMs = Date.parse(DEFAULT_SCHEDULE_START_ISO);
  const defaultEndMs = Date.parse(DEFAULT_SCHEDULE_END_ISO);
  const startMs = parseIsoMsOrFallback(config?.startIso, defaultStartMs);
  let endMs = parseIsoMsOrFallback(config?.endIso, defaultEndMs);
  if (endMs <= startMs) {
    endMs = startMs + 365 * 86_400_000;
  }
  const mode: Timeline4dMode = config?.mode === "schedule" ? "schedule" : "live";
  const rawCurrentMs =
    config?.initialIso !== undefined
      ? parseIsoMsOrFallback(config.initialIso, mode === "schedule" ? startMs : Date.now())
      : mode === "schedule"
        ? startMs
        : Date.now();
  const currentMs = mode === "schedule" ? Math.max(startMs, Math.min(endMs, rawCurrentMs)) : rawCurrentMs;
  const milestones = Array.isArray(config?.milestones)
    ? [...config.milestones].filter((m) => Number.isFinite(Date.parse(m.isoDate)))
    : [];
  milestones.sort((a, b) => Date.parse(a.isoDate) - Date.parse(b.isoDate));
  return {
    mode,
    startIso: new Date(startMs).toISOString(),
    endIso: new Date(endMs).toISOString(),
    startMs,
    endMs,
    currentIso: new Date(currentMs).toISOString(),
    currentMs,
    milestones,
  };
}

export function computeMilestoneTrackPercent(isoDate: string, startIso: string, endIso: string): number {
  const startMs = parseIsoMsOrFallback(startIso, Date.parse(DEFAULT_SCHEDULE_START_ISO));
  const endMs = parseIsoMsOrFallback(endIso, Date.parse(DEFAULT_SCHEDULE_END_ISO));
  const ms = Date.parse(isoDate);
  if (!Number.isFinite(ms) || endMs <= startMs) {
    return 0;
  }
  const ratio = (ms - startMs) / (endMs - startMs);
  return Math.max(0, Math.min(100, ratio * 100));
}

export function interpolateScheduleIso(fraction: number, startIso: string, endIso: string): string {
  const startMs = parseIsoMsOrFallback(startIso, Date.parse(DEFAULT_SCHEDULE_START_ISO));
  const endMs = parseIsoMsOrFallback(endIso, Date.parse(DEFAULT_SCHEDULE_END_ISO));
  const clamped = Number.isFinite(fraction) ? Math.max(0, Math.min(1, fraction)) : 0;
  const ms = Math.round(startMs + (endMs - startMs) * clamped);
  return new Date(ms).toISOString();
}

export function normalizePublicTruthBaseUrl(baseUrl?: string): string {
  if (!baseUrl || typeof baseUrl !== "string") {
    return "";
  }
  const trimmed = baseUrl.trim();
  if (!trimmed) {
    return "";
  }
  return trimmed.replace(/\/+$/, "");
}

export function resolvePublicFeedsFlags(
  config: Pick<PactGlobeConfig, "publicTruthBaseUrl" | "publicFeeds">,
): Required<PublicFeedsConfig> {
  const hasExplicitFeeds = config.publicFeeds !== undefined;
  const hasExplicitBase = config.publicTruthBaseUrl !== undefined;
  const defaultWhenBaseConfigured = hasExplicitBase && !hasExplicitFeeds;
  const f = config.publicFeeds;
  return {
    energy: f?.energy ?? defaultWhenBaseConfigured,
    flights: f?.flights ?? defaultWhenBaseConfigured,
    solar: f?.solar ?? defaultWhenBaseConfigured,
    earthEvents: f?.earthEvents ?? false,
    weather: f?.weather ?? false,
    graph: f?.graph ?? defaultWhenBaseConfigured,
    truth: f?.truth ?? false,
    qld: f?.qld ?? false,
  };
}

export function filterOverlaysAtTime(
  overlays: readonly GeoJsonOverlaySpec[],
  isoDate: string,
): readonly GeoJsonOverlaySpec[] {
  const ms = Date.parse(isoDate);
  return overlays.filter(
    (ov) => ov.visible !== false && isWithinTemporalWindow(ms, ov.visibleFrom, ov.visibleUntil),
  );
}

export function filterModelsAtTime(
  models: readonly Model3dSpec[],
  isoDate: string,
): readonly Model3dSpec[] {
  const ms = Date.parse(isoDate);
  return models.filter(
    (m) => m.visible !== false && isWithinTemporalWindow(ms, m.visibleFrom, m.visibleUntil),
  );
}

const EMBED_OVERLAY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const EMBED_ISO_RE =
  /^\d{4}-\d{2}-\d{2}(?:[Tt]\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:[Zz]|[+-]\d{2}:\d{2}))?$/;
const EMBED_FORBIDDEN_IDS = new Set(["__proto__", "constructor", "prototype"]);
const EMBED_FORBIDDEN_ORIGIN_CHARS_RE = /[\u0000-\u001f\u007f\s;,*'\\]/;
const EMBED_COLOR_RE =
  /^(?:#[0-9a-fA-F]{3,8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\))$/;
const MAX_EMBED_OVERLAY_FEATURES = 5000;

export interface EmbedGeoJsonStyle {
  readonly fillColor?: string;
  readonly strokeColor?: string;
  readonly strokeWidth?: number;
  readonly pointColor?: string;
  readonly pointRadiusPx?: number;
  readonly opacity?: number;
}

export interface EmbedGeoJsonOverlayPayload {
  readonly id: string;
  readonly data: {
    readonly type: "FeatureCollection";
    readonly features: readonly Record<string, unknown>[];
  };
  readonly style?: EmbedGeoJsonStyle;
  readonly visible?: boolean;
}

export type EmbedFabricOverlayCommand =
  | { readonly type: "setTime"; readonly isoDate: string }
  | { readonly type: "mountGeoJsonOverlay"; readonly overlay: EmbedGeoJsonOverlayPayload }
  | { readonly type: "unmountOverlay"; readonly id: string };

export type EmbedFabricOverlayAck =
  | { readonly type: "timeUpdated"; readonly isoDate: string }
  | { readonly type: "overlayMounted"; readonly id: string }
  | { readonly type: "overlayUnmounted"; readonly id: string };

function isPlainRecordObj(val: unknown): val is Record<string, unknown> {
  if (!val || typeof val !== "object" || Array.isArray(val)) {
    return false;
  }
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function parseStrictEmbedOrigin(origin: unknown, requireExact: boolean): string | null {
  if (typeof origin !== "string" || origin.length === 0 || EMBED_FORBIDDEN_ORIGIN_CHARS_RE.test(origin)) {
    return null;
  }
  if (origin.toLowerCase() === "null") {
    return null;
  }
  const sep = origin.indexOf("://");
  if (sep <= 0) {
    return null;
  }
  const rest = origin.slice(sep + 3);
  if (!rest || rest.includes("/") || rest.includes("?") || rest.includes("#") || rest.includes("@")) {
    return null;
  }
  try {
    const parsed = new URL(origin);
    if (
      parsed.username ||
      parsed.password ||
      parsed.pathname !== "/" ||
      parsed.search !== "" ||
      parsed.hash !== ""
    ) {
      return null;
    }
    const host = parsed.hostname.toLowerCase();
    const isLoopback = host === "localhost" || host === "127.0.0.1" || host === "[::1]";
    if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopback)) {
      return null;
    }
    const serialized = `${parsed.protocol}//${host}${parsed.port ? `:${parsed.port}` : ""}`;
    if (requireExact && origin !== serialized) {
      return null;
    }
    return serialized;
  } catch {
    return null;
  }
}

function parseSafeEmbedOverlayId(raw: unknown): string | null {
  if (typeof raw !== "string" || !EMBED_OVERLAY_ID_RE.test(raw) || EMBED_FORBIDDEN_IDS.has(raw)) {
    return null;
  }
  return raw;
}

function parseSafeEmbedStyle(raw: unknown): EmbedGeoJsonStyle | null {
  if (raw === undefined) {
    return {};
  }
  if (!isPlainRecordObj(raw)) {
    return null;
  }
  const allowed = new Set(["fillColor", "strokeColor", "strokeWidth", "pointColor", "pointRadiusPx", "opacity"]);
  for (const key of Reflect.ownKeys(raw)) {
    if (typeof key !== "string" || !allowed.has(key)) {
      return null;
    }
  }
  const style: {
    fillColor?: string;
    strokeColor?: string;
    strokeWidth?: number;
    pointColor?: string;
    pointRadiusPx?: number;
    opacity?: number;
  } = {};
  if (Object.hasOwn(raw, "fillColor")) {
    if (typeof raw["fillColor"] !== "string" || !EMBED_COLOR_RE.test(raw["fillColor"])) return null;
    style.fillColor = raw["fillColor"];
  }
  if (Object.hasOwn(raw, "strokeColor")) {
    if (typeof raw["strokeColor"] !== "string" || !EMBED_COLOR_RE.test(raw["strokeColor"])) return null;
    style.strokeColor = raw["strokeColor"];
  }
  if (Object.hasOwn(raw, "pointColor")) {
    if (typeof raw["pointColor"] !== "string" || !EMBED_COLOR_RE.test(raw["pointColor"])) return null;
    style.pointColor = raw["pointColor"];
  }
  if (Object.hasOwn(raw, "strokeWidth")) {
    if (typeof raw["strokeWidth"] !== "number" || !Number.isFinite(raw["strokeWidth"]) || raw["strokeWidth"] < 0 || raw["strokeWidth"] > 32) {
      return null;
    }
    style.strokeWidth = raw["strokeWidth"];
  }
  if (Object.hasOwn(raw, "pointRadiusPx")) {
    if (typeof raw["pointRadiusPx"] !== "number" || !Number.isFinite(raw["pointRadiusPx"]) || raw["pointRadiusPx"] < 1 || raw["pointRadiusPx"] > 64) {
      return null;
    }
    style.pointRadiusPx = raw["pointRadiusPx"];
  }
  if (Object.hasOwn(raw, "opacity")) {
    if (typeof raw["opacity"] !== "number" || !Number.isFinite(raw["opacity"]) || raw["opacity"] < 0 || raw["opacity"] > 1) {
      return null;
    }
    style.opacity = raw["opacity"];
  }
  return style;
}

function parseEmbedFeatureCollection(raw: unknown): {
  readonly type: "FeatureCollection";
  readonly features: readonly Record<string, unknown>[];
} | null {
  if (!isPlainRecordObj(raw)) {
    return null;
  }
  if (raw["type"] !== "FeatureCollection" || !Array.isArray(raw["features"])) {
    return null;
  }
  if (raw["features"].length > MAX_EMBED_OVERLAY_FEATURES) {
    return null;
  }
  const features: Record<string, unknown>[] = [];
  for (const item of raw["features"]) {
    if (!isPlainRecordObj(item) || item["type"] !== "Feature" || !isPlainRecordObj(item["geometry"])) {
      return null;
    }
    features.push(item);
  }
  return { type: "FeatureCollection", features };
}

/**
 * Strictly validates browser-local Fabric overlay postMessage actions on /globe/embed:
 *   - setTime: { type: "setTime", isoDate }
 *   - mountGeoJsonOverlay: { type: "mountGeoJsonOverlay", overlay: { id, data, style?, visible? } }
 *     (also supports flat { type: "mountGeoJsonOverlay", id, data, style?, visible? })
 *   - unmountOverlay: { type: "unmountOverlay", id }
 * Enforces exact event.source === expectedParent and exact serialized origin membership.
 */
export function handleEmbedFabricOverlayMessage(
  event: EmbedMessageEventLike,
  expectedParent: unknown,
  policy: EmbedOriginPolicy,
): {
  readonly accepted: boolean;
  readonly command?: EmbedFabricOverlayCommand;
  readonly outbound?: { readonly targetOrigin: string; readonly payload: EmbedFabricOverlayAck };
} {
  if (typeof expectedParent !== "object" || expectedParent === null || event.source !== expectedParent) {
    return { accepted: false };
  }
  const verifiedOrigin = parseStrictEmbedOrigin(event.origin, true);
  if (!verifiedOrigin) {
    return { accepted: false };
  }
  const allowedSet = new Set(
    policy.allowedParentOrigins
      .map((o) => parseStrictEmbedOrigin(o, false))
      .filter((o): o is string => o !== null),
  );
  if (!allowedSet.has(verifiedOrigin)) {
    return { accepted: false };
  }
  if (!isPlainRecordObj(event.data) || !Object.hasOwn(event.data, "type")) {
    return { accepted: false };
  }
  const obj = event.data;
  const ownKeys = Reflect.ownKeys(obj);
  if (ownKeys.some((k) => typeof k !== "string")) {
    return { accepted: false };
  }
  const keys = ownKeys as string[];
  const type = obj["type"];

  if (type === "setTime") {
    if (keys.length !== 2 || !Object.hasOwn(obj, "isoDate")) {
      return { accepted: false };
    }
    const rawIso = obj["isoDate"];
    if (typeof rawIso !== "string" || !EMBED_ISO_RE.test(rawIso.trim())) {
      return { accepted: false };
    }
    const normalized = rawIso.trim().length === 10 ? `${rawIso.trim()}T00:00:00.000Z` : rawIso.trim();
    const parsedMs = Date.parse(normalized);
    if (!Number.isFinite(parsedMs)) {
      return { accepted: false };
    }
    const canonicalIso = new Date(parsedMs).toISOString();
    return {
      accepted: true,
      command: { type: "setTime", isoDate: canonicalIso },
      outbound: { targetOrigin: verifiedOrigin, payload: { type: "timeUpdated", isoDate: canonicalIso } },
    };
  }

  if (type === "unmountOverlay") {
    if (keys.length !== 2 || !Object.hasOwn(obj, "id")) {
      return { accepted: false };
    }
    const id = parseSafeEmbedOverlayId(obj["id"]);
    if (!id) {
      return { accepted: false };
    }
    return {
      accepted: true,
      command: { type: "unmountOverlay", id },
      outbound: { targetOrigin: verifiedOrigin, payload: { type: "overlayUnmounted", id } },
    };
  }

  if (type === "mountGeoJsonOverlay") {
    let sourceObj: Record<string, unknown>;
    if (keys.length === 2 && Object.hasOwn(obj, "overlay")) {
      if (!isPlainRecordObj(obj["overlay"])) {
        return { accepted: false };
      }
      sourceObj = obj["overlay"];
    } else {
      sourceObj = obj;
    }
    const allowedOverlayKeys = new Set(["type", "id", "data", "style", "visible"]);
    for (const k of Reflect.ownKeys(sourceObj)) {
      if (typeof k !== "string" || !allowedOverlayKeys.has(k)) {
        return { accepted: false };
      }
    }
    const id = parseSafeEmbedOverlayId(sourceObj["id"]);
    const data = parseEmbedFeatureCollection(sourceObj["data"]);
    const style = parseSafeEmbedStyle(Object.hasOwn(sourceObj, "style") ? sourceObj["style"] : undefined);
    const hasVisible = Object.hasOwn(sourceObj, "visible");
    if (hasVisible && typeof sourceObj["visible"] !== "boolean") {
      return { accepted: false };
    }
    if (!id || !data || !style) {
      return { accepted: false };
    }
    const overlay: EmbedGeoJsonOverlayPayload = {
      id,
      data,
      style,
      ...(hasVisible ? { visible: sourceObj["visible"] as boolean } : {}),
    };
    return {
      accepted: true,
      command: { type: "mountGeoJsonOverlay", overlay },
      outbound: { targetOrigin: verifiedOrigin, payload: { type: "overlayMounted", id } },
    };
  }

  return { accepted: false };
}

