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
  vec3Add,
  vec3Dot,
  vec3Length,
  vec3Scale,
  vec3Sub,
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

export function getMaxTileZoom(body: TiledBodyId, basemap: BasemapMode): number {
  if (body === "moon" || body === "mars") {
    return 7;
  }
  return basemap === "satellite" ? 16 : 15;
}

export function tileCoordKey(body: TiledBodyId, basemap: BasemapMode, utcDate: string, z: number, x: number, y: number): string {
  const layerTag = body === "earth" ? (basemap === "satellite" && utcDate ? `sat-${utcDate}` : basemap) : body;
  return `${body}:${layerTag}:${z}/${x}/${y}`;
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
 * Computes the target maximum quadtree zoom level for a given camera distance & viewport size.
 */
export function computeTargetTileZoom(
  cameraDistKm: number,
  bodyRadiusKm: number,
  viewportMinPx: number,
  maxZoom: number,
): number {
  const altKm = Math.max(0.25, cameraDistKm - bodyRadiusKm);
  const focalPx = Math.max(240, viewportMinPx) / (2 * Math.tan(22.5 * DEG2RAD));
  const kmPerPx = altKm / focalPx;
  const circumferenceKm = 2 * Math.PI * Math.max(100, bodyRadiusKm);
  const rawZ = Math.log2(circumferenceKm / Math.max(1e-6, 256 * kmPerPx));
  return Math.max(1, Math.min(maxZoom, Math.floor(rawZ + 0.55)));
}

/**
 * Pure spherical quadtree tile selector with horizon culling, frustum culling, and adaptive LOD.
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
}): readonly SelectedQuadtreeTile[] {
  const { frame, bodyPosKm, bodyRadiusKm, viewportWidth, viewportHeight, maxZoom } = options;
  const maxTiles = options.maxTiles ?? 64;

  const camFromCenter = vec3Sub(frame.eyeKm, bodyPosKm);
  const camDistKm = vec3Length(camFromCenter);
  if (!Number.isFinite(camDistKm) || camDistKm <= bodyRadiusKm * 0.5) {
    return [];
  }
  const camDirWorld = vec3Scale(camFromCenter, 1 / camDistKm);
  const horizonCos = Math.min(0.9999, bodyRadiusKm / Math.max(bodyRadiusKm * 1.00001, camDistKm));
  const tanHalfY = Math.tan(frame.fovYRad * 0.5);
  const focalPx = Math.max(200, viewportHeight) / (2 * tanHalfY);
  const targetMaxZ = computeTargetTileZoom(camDistKm, bodyRadiusKm, Math.min(viewportWidth, viewportHeight), maxZoom);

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

    // Sample center + 4 corners on sphere
    const sampleCoords: readonly [number, number][] = [
      [midLon, midLat],
      [b.lonMin, b.latMin],
      [b.lonMax, b.latMin],
      [b.lonMin, b.latMax],
      [b.lonMax, b.latMax],
    ];

    const centerLocal = latLonToLocalUnit(midLon, midLat);
    const centerDir = localToWorldDirection(centerLocal, frame.focusBasis);
    const dLatRad = (b.latMax - b.latMin) * DEG2RAD;
    const dLonRad = (b.lonMax - b.lonMin) * DEG2RAD * Math.max(0.15, Math.cos(midLat * DEG2RAD));
    const tileRadiusRad = Math.hypot(dLatRad, dLonRad) * 0.62;

    // 1. Horizon cull: if even the closest part of the patch is well behind the horizon, skip!
    const cosAng = vec3Dot(centerDir, camDirWorld);
    const maxVisibleAngle = Math.acos(horizonCos) + tileRadiusRad + 0.14;
    if (cosAng < Math.cos(Math.min(Math.PI, maxVisibleAngle))) {
      return null;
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
      const ptWorld = vec3Add(bodyPosKm, vec3Scale(dir, bodyRadiusKm));
      const rel = vec3Sub(ptWorld, frame.eyeKm);
      const dist = vec3Length(rel);
      if (dist < minSampleDist) {
        minSampleDist = dist;
      }
      const depth = vec3Dot(rel, frame.forward);
      if (depth > 0.01) {
        anyInFront = true;
        const nx = (vec3Dot(rel, frame.right) / depth) / (tanHalfY * frame.aspect);
        const ny = (vec3Dot(rel, frame.up) / depth) / tanHalfY;
        if (nx < minNdcX) minNdcX = nx;
        if (nx > maxNdcX) maxNdcX = nx;
        if (ny < minNdcY) minNdcY = ny;
        if (ny > maxNdcY) maxNdcY = ny;
      }
    }

    if (!anyInFront) {
      return null;
    }
    const pad = z <= 2 ? 0.65 : 0.25;
    if (maxNdcX < -1 - pad || minNdcX > 1 + pad || maxNdcY < -1 - pad || minNdcY > 1 + pad) {
      return null;
    }

    const arcKm = bodyRadiusKm * Math.max(dLatRad, dLonRad);
    const screenSizePx = (arcKm / Math.max(0.25, minSampleDist)) * focalPx;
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

