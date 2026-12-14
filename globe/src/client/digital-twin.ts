/**
 * ONE SINGLE UNIFIED LIVE 3D WEBGL2 DIGITAL TWIN ENGINE for PACT System (4D).
 *
 * Renders the ENTIRE Solar System — Sun, 8 planets, Pluto, Ceres, 9 live orbiting moons,
 * Keplerian Asteroid Belt, 5 deep-space spacecraft, Saturn/Uranus 3D sunlit rings with planet
 * shadows, AND streaming WebGL2 quadtree planetary surfaces (Earth Dark/Light/NASA GIBS,
 * Moon NASA LRO WAC, Mars NASA Viking/MOLA) with live GMST rotation, real-time Sun day/night
 * terminator, Rayleigh atmospheric rim glow, and live 3D data layers (ADS-B flights, AEMO NEM
 * energy, NASA EONET events, satellites, PACT 4D Truth Graph orbs/arcs, Moon/Mars landmarks)
 * — inside ONE single full-viewport <canvas> with ZERO second view and ZERO mode wall.
 */
import type { ProjectedNode4D } from "../ports/epistemic-graph.js";
import { recoverWebGlContextLoss } from "../slices/map/projection-and-layer.js";
import {
  AU_KM,
  computeSolarSystemSnapshot,
  getSolarBodyMetadata,
  sampleBodyOrbitPath,
  sampleMoonLocalOrbitPath,
  SOLAR_SYSTEM_BODIES,
  type OrbitPathPoint,
  type SolarBodyMetadata,
  type SolarBodyState,
} from "../slices/solar/ephemeris.js";
import {
  buildRtcViewProjectionMatrix,
  buildSatelliteOrbitalRingUnits,
  clampCameraDistanceKm,
  clampLatDeg,
  clampTiltRad,
  classifySunCameraHemisphere,
  clipPolylineToNearPlaneRtc,
  computeAdaptiveBodyRadiusKm,
  computeBodyOrientationBasis,
  computeGalacticPlaneBasis,
  computeHeliocentricOrbitFade,
  computeSolarHemisphereCameraLonLat,
  computeSolarObserverHemisphereBasis,
  computeSubsolarAtUtcMs,
  computeSubsolarPoint,
  computeTwinCameraFrame,
  DEG2RAD,
  evaluateCameraFlight,
  formatContinuousScaleReadout,
  getBodyPhysicalRadiusKm,
  getDefaultFocusDistanceKm,
  latLonToLocalUnit,
  localToWorldDirection,
  projectWorldKmToScreen,
  RAD2DEG,
  raycastFocusSphereLatLon,
  sampleSubsolarTrailSegment,
  sampleSubsolarYearSweep,
  screenPixelToWorldRay,
  slerpUnitVec3,
  surfaceLatLonToWorldKm,
  vec3Add,
  vec3Cross,
  vec3Dot,
  vec3Length,
  vec3Normalize,
  vec3Scale,
  vec3Sub,
  worldToLocalDirection,
  wrapLonDeg,
  type Basis3d,
  type SolarObserverHemisphereBasis,
  type SubsolarPointState,
  type SubsolarTrailSample,
  type SunHemisphereView,
  type TwinCameraFrame,
  type TwinCameraState,
  type TwinFlightState,
  type Vec3d,
} from "./digital-twin-math.js";
import type {
  CameraOrientationInput,
  CurtainLayerSpec,
  CustomRasterLayerSpec,
  DepthClipConfig,
  FeatureSelectEvent,
  FluxOverlaySpec,
  GeoJsonFeature,
  GeoJsonGeometry,
  GeoJsonOverlaySpec,
  GeoJsonPosition,
  Model3dSpec,
  Model3dStatePatch,
  PactGlobeCameraView,
  SatVolumeSpec,
  SubsurfaceModeConfig,
  SubsurfaceModeState,
  SubsurfaceSampleResult,
  SurfaceMeshSpec,
  TerrainDemConfig,
  TubularPathSpec,
} from "./fabric-overlay-types.js";
import {
  buildRightHandedEnuMatrix,
  enuMatrixToWorldRtcMatrix,
  parseGlb,
  type ParsedGlbMaterial,
  type ParsedGlbScene,
} from "./glb-loader.js";
import {
  buildCelestialGraphData,
  computeLaidOutNodePositions,
  type BasemapMode,
  type GlobeGraphApiResponse,
  type GraphMetaEntry,
} from "./map-helpers.js";
import type {
  TwinQldAirQualityItem,
  TwinQldEnergyItem,
  TwinQldIncidentItem,
  TwinQldTransitItem,
  TwinQldTransitMode,
} from "./qld-state.js";
export type {
  TwinQldAirQualityItem,
  TwinQldEnergyItem,
  TwinQldIncidentItem,
  TwinQldTransitItem,
  TwinQldTransitMode,
};
import {
  computeLiveSunCropRect,
  createInitialLiveSunState,
  formatLightTimeSeconds,
  getLiveSunChannelId,
  getLiveSunChannelLabel,
  getLiveSunChannelWavelength,
  isLiveSunChannel,
  LIVE_SUN_DEFAULT_DISK_CENTER_UV,
  LIVE_SUN_DEFAULT_DISK_RADIUS_UV,
  LIVE_SUN_TEXTURE_SIZE,
  resolveVisualParentId,
  type LiveSunChannel,
  type LiveSunMode,
  type LiveSunState,
  type SolarSpaceWeatherSummaryLike,
} from "./solar-state.js";
export type { LiveSunChannel, LiveSunMode, LiveSunState };
import {
  FALLBACK_ROMAN_FIRST_LIGHT_TARGETS,
  formatGroundLatLon,
  getSatelliteVisualStyle,
  type DeepSkyTargetItem,
  type TwinSatelliteItem,
  type TwinSatelliteTrackPoint,
} from "./space-overlays.js";
export type { DeepSkyTargetItem, TwinSatelliteItem, TwinSatelliteTrackPoint };
import {
  buildCurtainBuffers,
  buildSubsurfaceModelRtcMatrix,
  buildSubsurfaceNormalMatrix,
  buildSurfaceMeshBuffers,
  buildTubularPathBuffers,
  computeEffectiveSubsurfaceElevM,
  computeFlyToDemPrefetchTiles,
  DEFAULT_SUBSURFACE_MODE_STATE,
  MAX_CLIP_POLYGON_VERTICES,
  normalizeCurtainLiveMask,
  normalizeSubsurfaceMode,
  parseSurfaceMeshBinary,
  parseSurfaceMeshGlb,
  parseSurfaceMeshJson,
  pickCurtainRay,
  pickSurfaceMeshRay,
  pickTubularPathRay,
  sampleSubsurfaceAtLatLon,
  SURFACE_MESH_BINARY_MAGIC,
  worldRayToAnchorLocalRay,
  type AnchorRelativeMeshBuffers,
  type CurtainMeshBuffers,
  type ParsedSurfaceMeshData,
  type TubularPathBuffers,
} from "./subsurface-math.js";
import {
  buildFluxOverlayBuffers,
  buildSatVolumeBuffers,
  pickFluxOverlayRay,
  pickSatVolumeRay,
  type FluxOverlayBuffers,
  type SatVolumeBuffers,
} from "./physics-visuals.js";
import { TerrainDemSampler } from "./terrain-dem.js";
import {
  BLACK_MARBLE_MAX_ZOOM,
  buildCustomRasterTileUrl,
  buildDisplacedTilePatchGeometry,
  buildNightLightsTileUrl,
  buildPlanetaryTileFallbackUrl,
  buildPlanetaryTileUrl,
  customRasterTileKey,
  doesTileIntersectBounds,
  getMaxTileZoom,
  intersectRayAabb,
  isTiledSurfaceBody,
  isWithinTemporalWindow,
  MAX_TILE_ZOOM,
  nightLightsTileKey,
  parseRgbaColor,
  pointInPolygonRings2D,
  resolveTileFallbackChain,
  selectVisibleQuadtreeTiles,
  tileCoordKey,
  triangulateRing2D,
  type ResolvedTileTexture,
  type SelectedQuadtreeTile,
  type TileCoord,
  type TiledBodyId,
} from "./tile-quadtree.js";

interface AnisotropicFilterConfig {
  readonly param: number;
  readonly level: number;
}

function getAnisotropicFilterConfig(gl: WebGL2RenderingContext): AnisotropicFilterConfig | null {
  try {
    const ext = (gl.getExtension("EXT_texture_filter_anisotropic") ??
      gl.getExtension("WEBKIT_EXT_TEXTURE_FILTER_ANISOTROPIC") ??
      gl.getExtension("MOZ_EXT_TEXTURE_FILTER_ANISOTROPIC")) as {
      readonly TEXTURE_MAX_ANISOTROPY_EXT: number;
      readonly MAX_TEXTURE_MAX_ANISOTROPY_EXT: number;
    } | null;
    if (!ext) {
      return null;
    }
    const rawMax = Number(gl.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT));
    const level = Number.isFinite(rawMax) && rawMax >= 1 ? Math.min(16, rawMax) : 1;
    return level > 1 ? { param: ext.TEXTURE_MAX_ANISOTROPY_EXT, level } : null;
  } catch {
    return null;
  }
}

interface CachedTileEntry {
  readonly key: string;
  readonly texture: WebGLTexture;
  readonly z: number;
  lastUsedFrame: number;
}

interface InFlightTile {
  readonly key: string;
  readonly abort: AbortController;
}

interface PlanetaryTileManager {
  beginFrame(frameSeq: number): void;
  ensureTilesQueued(
    body: TiledBodyId,
    basemap: BasemapMode,
    utcDate: string,
    tiles: readonly TileCoord[],
  ): void;
  resolveTexture(
    body: TiledBodyId,
    basemap: BasemapMode,
    utcDate: string,
    z: number,
    x: number,
    y: number,
  ): ResolvedTileTexture<WebGLTexture> | null;
  warmBaseTiles(body: TiledBodyId, basemap: BasemapMode, utcDate: string): void;
  ensureNightLightsQueued(tiles: readonly TileCoord[]): void;
  resolveNightLightsTexture(z: number, x: number, y: number): ResolvedTileTexture<WebGLTexture> | null;
  warmNightLightsBaseTiles(): void;
  getStats(): { readonly cachedCount: number; readonly inflightCount: number; readonly loadedTotal: number };
  dispose(): void;
}

function createPlanetaryTileManager(
  gl: WebGL2RenderingContext,
  onTileReady: () => void,
  maxCachedTextures = 192,
  maxConcurrentFetches = 8,
): PlanetaryTileManager {
  const aniso = getAnisotropicFilterConfig(gl);
  const cache = new Map<string, CachedTileEntry>();
  const inflight = new Map<string, InFlightTile>();
  const failedAt = new Map<string, number>();
  const nightCache = new Map<string, CachedTileEntry>();
  const nightInflight = new Map<string, InFlightTile>();
  const nightFailedAt = new Map<string, number>();
  const maxNightCachedTextures = 96;
  const maxNightConcurrentFetches = 6;
  let currentFrame = 0;
  let loadedTotal = 0;
  let disposed = false;

  function evictIfNeeded(): void {
    if (cache.size <= maxCachedTextures) {
      return;
    }
    const candidates = [...cache.values()].filter((e) => e.z > 1).sort((a, b) => a.lastUsedFrame - b.lastUsedFrame);
    while (cache.size > maxCachedTextures && candidates.length > 0) {
      const oldest = candidates.shift()!;
      cache.delete(oldest.key);
      try {
        gl.deleteTexture(oldest.texture);
      } catch {
        // Ignore if context already lost.
      }
    }
  }

  function evictNightIfNeeded(): void {
    if (nightCache.size <= maxNightCachedTextures) {
      return;
    }
    const candidates = [...nightCache.values()].filter((e) => e.z > 1).sort((a, b) => a.lastUsedFrame - b.lastUsedFrame);
    while (nightCache.size > maxNightCachedTextures && candidates.length > 0) {
      const oldest = candidates.shift()!;
      nightCache.delete(oldest.key);
      try {
        gl.deleteTexture(oldest.texture);
      } catch {
        // Ignore if context already lost.
      }
    }
  }

  function uploadBitmapToTexture(source: ImageBitmap): WebGLTexture | null {
    if (disposed || gl.isContextLost()) {
      return null;
    }
    const tex = gl.createTexture();
    if (!tex) {
      return null;
    }
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.generateMipmap(gl.TEXTURE_2D);
    if (aniso) {
      gl.texParameterf(gl.TEXTURE_2D, aniso.param, aniso.level);
    }
    gl.bindTexture(gl.TEXTURE_2D, null);
    return tex;
  }

  async function fetchTile(
    key: string,
    url: string,
    fallbackUrl: string | null,
    z: number,
  ): Promise<void> {
    if (disposed || cache.has(key) || inflight.has(key)) {
      return;
    }
    const ac = new AbortController();
    inflight.set(key, { key, abort: ac });

    const tryLoadUrl = async (targetUrl: string): Promise<ImageBitmap | null> => {
      const res = await fetch(targetUrl, { mode: "cors", signal: ac.signal });
      if (!res.ok) {
        return null;
      }
      const blob = await res.blob();
      if (ac.signal.aborted || disposed) {
        return null;
      }
      if (typeof createImageBitmap === "function") {
        return await createImageBitmap(blob);
      }
      return null;
    };

    try {
      let bitmap = await tryLoadUrl(url);
      if (!bitmap && fallbackUrl && !ac.signal.aborted && !disposed) {
        bitmap = await tryLoadUrl(fallbackUrl);
      }
      if (!bitmap || ac.signal.aborted || disposed) {
        bitmap?.close();
        if (!ac.signal.aborted) {
          failedAt.set(key, Date.now());
        }
        return;
      }
      const tex = uploadBitmapToTexture(bitmap);
      bitmap.close();
      if (tex) {
        cache.set(key, { key, texture: tex, z, lastUsedFrame: currentFrame });
        loadedTotal += 1;
        failedAt.delete(key);
        evictIfNeeded();
        onTileReady();
      }
    } catch {
      if (!ac.signal.aborted) {
        failedAt.set(key, Date.now());
      }
    } finally {
      if (inflight.get(key)?.abort === ac) {
        inflight.delete(key);
      }
    }
  }

  function queueSingleTile(body: TiledBodyId, basemap: BasemapMode, utcDate: string, z: number, x: number, y: number): void {
    if (disposed || inflight.size >= maxConcurrentFetches) {
      return;
    }
    const key = tileCoordKey(body, basemap, utcDate, z, x, y);
    if (cache.has(key) || inflight.has(key)) {
      return;
    }
    const lastFail = failedAt.get(key);
    if (lastFail !== undefined && Date.now() - lastFail < 20_000) {
      return;
    }
    const url = buildPlanetaryTileUrl(body, basemap, utcDate, z, x, y);
    const fallbackUrl = buildPlanetaryTileFallbackUrl(body, basemap, z, x, y);
    void fetchTile(key, url, fallbackUrl, z);
  }

  function beginFrame(frameSeq: number): void {
    currentFrame = frameSeq;
  }

  function ensureTilesQueued(
    body: TiledBodyId,
    basemap: BasemapMode,
    utcDate: string,
    tiles: readonly TileCoord[],
  ): void {
    if (disposed) {
      return;
    }
    const wantedKeys = new Set<string>();
    for (let rx = 0; rx < 2; rx += 1) {
      for (let ry = 0; ry < 2; ry += 1) {
        wantedKeys.add(tileCoordKey(body, basemap, utcDate, 1, rx, ry));
      }
    }
    for (const t of tiles) {
      wantedKeys.add(tileCoordKey(body, basemap, utcDate, t.z, t.x, t.y));
    }

    for (const [k, entry] of inflight.entries()) {
      if (!wantedKeys.has(k) && !k.includes(":1/")) {
        entry.abort.abort();
        inflight.delete(k);
      }
    }

    for (let rx = 0; rx < 2; rx += 1) {
      for (let ry = 0; ry < 2; ry += 1) {
        queueSingleTile(body, basemap, utcDate, 1, rx, ry);
      }
    }
    for (const t of tiles) {
      if (inflight.size >= maxConcurrentFetches) {
        break;
      }
      queueSingleTile(body, basemap, utcDate, t.z, t.x, t.y);
    }
  }

  function warmBaseTiles(body: TiledBodyId, basemap: BasemapMode, utcDate: string): void {
    for (let x = 0; x < 2; x += 1) {
      for (let y = 0; y < 2; y += 1) {
        queueSingleTile(body, basemap, utcDate, 1, x, y);
      }
    }
  }

  function resolveTexture(
    body: TiledBodyId,
    basemap: BasemapMode,
    utcDate: string,
    z: number,
    x: number,
    y: number,
  ): ResolvedTileTexture<WebGLTexture> | null {
    return resolveTileFallbackChain(z, x, y, (tz, tx, ty) => {
      const k = tileCoordKey(body, basemap, utcDate, tz, tx, ty);
      const hit = cache.get(k);
      if (hit) {
        hit.lastUsedFrame = currentFrame;
        return hit.texture;
      }
      return null;
    });
  }

  async function fetchNightTile(key: string, url: string, z: number): Promise<void> {
    if (disposed || nightCache.has(key) || nightInflight.has(key)) {
      return;
    }
    const ac = new AbortController();
    nightInflight.set(key, { key, abort: ac });
    try {
      const res = await fetch(url, { mode: "cors", signal: ac.signal });
      if (!res.ok || ac.signal.aborted || disposed) {
        if (!ac.signal.aborted) {
          nightFailedAt.set(key, Date.now());
        }
        return;
      }
      const blob = await res.blob();
      if (ac.signal.aborted || disposed || typeof createImageBitmap !== "function") {
        return;
      }
      const bitmap = await createImageBitmap(blob);
      if (ac.signal.aborted || disposed) {
        bitmap.close();
        return;
      }
      const tex = uploadBitmapToTexture(bitmap);
      bitmap.close();
      if (tex) {
        nightCache.set(key, { key, texture: tex, z, lastUsedFrame: currentFrame });
        loadedTotal += 1;
        nightFailedAt.delete(key);
        evictNightIfNeeded();
        onTileReady();
      }
    } catch {
      if (!ac.signal.aborted) {
        nightFailedAt.set(key, Date.now());
      }
    } finally {
      if (nightInflight.get(key)?.abort === ac) {
        nightInflight.delete(key);
      }
    }
  }

  function queueSingleNightTile(z: number, x: number, y: number): void {
    if (disposed || nightInflight.size >= maxNightConcurrentFetches) {
      return;
    }
    let nz = z;
    let nx = x;
    let ny = y;
    if (nz > BLACK_MARBLE_MAX_ZOOM) {
      const shift = nz - BLACK_MARBLE_MAX_ZOOM;
      nz = BLACK_MARBLE_MAX_ZOOM;
      nx >>= shift;
      ny >>= shift;
    }
    const key = nightLightsTileKey(nz, nx, ny);
    if (nightCache.has(key) || nightInflight.has(key)) {
      return;
    }
    const lastFail = nightFailedAt.get(key);
    if (lastFail !== undefined && Date.now() - lastFail < 20_000) {
      return;
    }
    const url = buildNightLightsTileUrl(nz, nx, ny);
    void fetchNightTile(key, url, nz);
  }

  function ensureNightLightsQueued(tiles: readonly TileCoord[]): void {
    if (disposed) {
      return;
    }
    const wantedKeys = new Set<string>();
    for (let rx = 0; rx < 2; rx += 1) {
      for (let ry = 0; ry < 2; ry += 1) {
        wantedKeys.add(nightLightsTileKey(1, rx, ry));
      }
    }
    const mappedTiles: TileCoord[] = [];
    for (const t of tiles) {
      let nz = t.z;
      let nx = t.x;
      let ny = t.y;
      if (nz > BLACK_MARBLE_MAX_ZOOM) {
        const shift = nz - BLACK_MARBLE_MAX_ZOOM;
        nz = BLACK_MARBLE_MAX_ZOOM;
        nx >>= shift;
        ny >>= shift;
      }
      const k = nightLightsTileKey(nz, nx, ny);
      if (!wantedKeys.has(k)) {
        wantedKeys.add(k);
        mappedTiles.push({ z: nz, x: nx, y: ny });
      }
    }

    for (const [k, entry] of nightInflight.entries()) {
      if (!wantedKeys.has(k) && !k.includes(":1/")) {
        entry.abort.abort();
        nightInflight.delete(k);
      }
    }

    for (let rx = 0; rx < 2; rx += 1) {
      for (let ry = 0; ry < 2; ry += 1) {
        queueSingleNightTile(1, rx, ry);
      }
    }
    for (const t of mappedTiles) {
      if (nightInflight.size >= maxNightConcurrentFetches) {
        break;
      }
      queueSingleNightTile(t.z, t.x, t.y);
    }
  }

  function warmNightLightsBaseTiles(): void {
    for (let x = 0; x < 2; x += 1) {
      for (let y = 0; y < 2; y += 1) {
        queueSingleNightTile(1, x, y);
      }
    }
  }

  function resolveNightLightsTexture(z: number, x: number, y: number): ResolvedTileTexture<WebGLTexture> | null {
    return resolveTileFallbackChain(z, x, y, (tz, tx, ty) => {
      if (tz > BLACK_MARBLE_MAX_ZOOM) {
        return null;
      }
      const k = nightLightsTileKey(tz, tx, ty);
      const hit = nightCache.get(k);
      if (hit) {
        hit.lastUsedFrame = currentFrame;
        return hit.texture;
      }
      return null;
    });
  }

  function dispose(): void {
    disposed = true;
    for (const entry of inflight.values()) {
      entry.abort.abort();
    }
    inflight.clear();
    for (const entry of nightInflight.values()) {
      entry.abort.abort();
    }
    nightInflight.clear();
    for (const entry of cache.values()) {
      try {
        gl.deleteTexture(entry.texture);
      } catch {
        // Context may already be lost.
      }
    }
    for (const entry of nightCache.values()) {
      try {
        gl.deleteTexture(entry.texture);
      } catch {
        // Context may already be lost.
      }
    }
    cache.clear();
    failedAt.clear();
    nightCache.clear();
    nightFailedAt.clear();
  }

  return {
    beginFrame,
    ensureTilesQueued,
    resolveTexture,
    warmBaseTiles,
    ensureNightLightsQueued,
    resolveNightLightsTexture,
    warmNightLightsBaseTiles,
    getStats: () => ({
      cachedCount: cache.size + nightCache.size,
      inflightCount: inflight.size + nightInflight.size,
      loadedTotal,
    }),
    dispose,
  };
}

interface CustomRasterTileManager {
  beginFrame(frameSeq: number): void;
  ensureTilesQueued(layer: CustomRasterLayerSpec, tiles: readonly SelectedQuadtreeTile[]): void;
  resolveTexture(
    layer: CustomRasterLayerSpec,
    z: number,
    x: number,
    y: number,
  ): ResolvedTileTexture<WebGLTexture> | null;
  purgeLayer(layerId: string): void;
  dispose(): void;
}

function createCustomRasterTileManager(
  gl: WebGL2RenderingContext,
  maxCachedTextures = 96,
  maxConcurrentFetches = 6,
): CustomRasterTileManager {
  const aniso = getAnisotropicFilterConfig(gl);
  const cache = new Map<string, CachedTileEntry>();
  const inflight = new Map<string, InFlightTile>();
  const failedAt = new Map<string, number>();
  let currentFrame = 0;
  let disposed = false;

  function evictIfNeeded(): void {
    if (cache.size <= maxCachedTextures) {
      return;
    }
    const candidates = [...cache.values()].sort((a, b) => a.lastUsedFrame - b.lastUsedFrame);
    while (cache.size > maxCachedTextures && candidates.length > 0) {
      const oldest = candidates.shift()!;
      cache.delete(oldest.key);
      try {
        gl.deleteTexture(oldest.texture);
      } catch {
        // Ignore if context lost.
      }
    }
  }

  function uploadBitmap(bitmap: ImageBitmap): WebGLTexture | null {
    if (disposed || gl.isContextLost()) {
      return null;
    }
    const tex = gl.createTexture();
    if (!tex) {
      return null;
    }
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
    gl.generateMipmap(gl.TEXTURE_2D);
    if (aniso) {
      gl.texParameterf(gl.TEXTURE_2D, aniso.param, aniso.level);
    }
    gl.bindTexture(gl.TEXTURE_2D, null);
    return tex;
  }

  async function fetchTile(key: string, url: string, z: number): Promise<void> {
    if (disposed || cache.has(key) || inflight.has(key)) {
      return;
    }
    const ac = new AbortController();
    inflight.set(key, { key, abort: ac });
    try {
      const res = await fetch(url, { mode: "cors", signal: ac.signal });
      if (!res.ok || ac.signal.aborted || disposed) {
        if (!ac.signal.aborted) failedAt.set(key, Date.now());
        return;
      }
      const blob = await res.blob();
      if (ac.signal.aborted || disposed || typeof createImageBitmap !== "function") {
        return;
      }
      const bitmap = await createImageBitmap(blob);
      if (ac.signal.aborted || disposed) {
        bitmap.close();
        return;
      }
      const tex = uploadBitmap(bitmap);
      bitmap.close();
      if (tex) {
        cache.set(key, { key, texture: tex, z, lastUsedFrame: currentFrame });
        failedAt.delete(key);
        evictIfNeeded();
      }
    } catch {
      if (!ac.signal.aborted) {
        failedAt.set(key, Date.now());
      }
    } finally {
      if (inflight.get(key)?.abort === ac) {
        inflight.delete(key);
      }
    }
  }

  function queueTile(layer: CustomRasterLayerSpec, z: number, x: number, y: number): void {
    if (disposed || inflight.size >= maxConcurrentFetches) {
      return;
    }
    const key = customRasterTileKey(layer.id, layer.urlTemplate, z, x, y);
    if (cache.has(key) || inflight.has(key)) {
      return;
    }
    const lastFail = failedAt.get(key);
    if (lastFail !== undefined && Date.now() - lastFail < 15_000) {
      return;
    }
    const url = buildCustomRasterTileUrl(layer.urlTemplate, z, x, y);
    void fetchTile(key, url, z);
  }

  function ensureTilesQueued(layer: CustomRasterLayerSpec, tiles: readonly SelectedQuadtreeTile[]): void {
    if (disposed || layer.visible === false || !layer.urlTemplate) {
      return;
    }
    const minZ = Math.max(0, Math.floor(layer.minZoom ?? 0));
    const maxZ = Math.max(minZ, Math.floor(layer.maxZoom ?? 18));
    const seen = new Set<string>();
    for (const tile of tiles) {
      if (inflight.size >= maxConcurrentFetches) {
        break;
      }
      if (!doesTileIntersectBounds(tile, layer.bounds)) {
        continue;
      }
      let tz = tile.z;
      let tx = tile.x;
      let ty = tile.y;
      if (tz > maxZ) {
        const shift = tz - maxZ;
        tz = maxZ;
        tx >>= shift;
        ty >>= shift;
      }
      if (tz < minZ) {
        continue;
      }
      const coordTag = `${tz}/${tx}/${ty}`;
      if (seen.has(coordTag)) {
        continue;
      }
      seen.add(coordTag);
      queueTile(layer, tz, tx, ty);
    }
  }

  function resolveTexture(
    layer: CustomRasterLayerSpec,
    z: number,
    x: number,
    y: number,
  ): ResolvedTileTexture<WebGLTexture> | null {
    const minZ = Math.max(0, Math.floor(layer.minZoom ?? 0));
    return resolveTileFallbackChain(z, x, y, (tz, tx, ty) => {
      if (tz < minZ) {
        return null;
      }
      const key = customRasterTileKey(layer.id, layer.urlTemplate, tz, tx, ty);
      const hit = cache.get(key);
      if (hit) {
        hit.lastUsedFrame = currentFrame;
        return hit.texture;
      }
      return null;
    });
  }

  function purgeLayer(layerId: string): void {
    const prefix = `custom:${layerId}:`;
    for (const [k, entry] of inflight.entries()) {
      if (k.startsWith(prefix)) {
        entry.abort.abort();
        inflight.delete(k);
      }
    }
    for (const [k, entry] of cache.entries()) {
      if (k.startsWith(prefix)) {
        cache.delete(k);
        try {
          gl.deleteTexture(entry.texture);
        } catch {
          // Ignore if context lost.
        }
      }
    }
    for (const k of [...failedAt.keys()]) {
      if (k.startsWith(prefix)) {
        failedAt.delete(k);
      }
    }
  }

  function dispose(): void {
    disposed = true;
    for (const entry of inflight.values()) {
      entry.abort.abort();
    }
    inflight.clear();
    for (const entry of cache.values()) {
      try {
        gl.deleteTexture(entry.texture);
      } catch {
        // Ignore if context lost.
      }
    }
    cache.clear();
    failedAt.clear();
  }

  return {
    beginFrame: (frameSeq: number) => {
      currentFrame = frameSeq;
    },
    ensureTilesQueued,
    resolveTexture,
    purgeLayer,
    dispose,
  };
}

interface LiveSunFrameTexture {
  readonly file: string;
  readonly observedAt: string;
  readonly texture: WebGLTexture;
}

interface LiveSunRenderBinding {
  readonly enabled: boolean;
  readonly texA: WebGLTexture | null;
  readonly texB: WebGLTexture | null;
  readonly blend: number;
  readonly channelId: number;
  readonly croppedDiskRadiusUv: number;
}

interface LiveSunTextureManager {
  setChannel(channel: LiveSunChannel): void;
  setApiBaseUrl(baseUrl: string): void;
  advance(dtSec: number): void;
  getRenderBinding(): LiveSunRenderBinding;
  getState(): LiveSunState;
  dispose(): void;
}

const LIVE_SUN_PLAYBACK_FPS = 3.5;
const LIVE_SUN_FRAME_COUNT = 12;
const LIVE_SUN_MANIFEST_REFRESH_MS = 5 * 60_000;

function createLiveSunTextureManager(
  gl: WebGL2RenderingContext,
  initialChannel: LiveSunChannel,
  initialApiBaseUrl: string,
  onStateChange: () => void,
): LiveSunTextureManager {
  const aniso = getAnisotropicFilterConfig(gl);
  let channel: LiveSunChannel = initialChannel;
  let apiBaseUrl = initialApiBaseUrl.replace(/\/+$/, "");
  let mode: LiveSunMode = channel === "off" ? "off" : "loading";
  let frames: LiveSunFrameTexture[] = [];
  let totalFrames = 0;
  let latestObservedAt: string | null = null;
  let diskCenterUv: readonly [number, number] = LIVE_SUN_DEFAULT_DISK_CENTER_UV;
  let diskRadiusUv = LIVE_SUN_DEFAULT_DISK_RADIUS_UV;
  let croppedDiskRadiusUv = computeLiveSunCropRect(1280, 1280, diskCenterUv, diskRadiusUv).croppedDiskRadiusUv;
  let playbackPos = 0;
  let generation = 0;
  let activeAbort: AbortController | null = null;
  let refreshTimer: number | null = null;
  let disposed = false;

  let scratchCanvas: OffscreenCanvas | HTMLCanvasElement | null = null;
  let scratchCtx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null = null;

  function ensureScratchCanvas(): {
    readonly canvas: OffscreenCanvas | HTMLCanvasElement;
    readonly ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;
  } | null {
    if (scratchCanvas && scratchCtx) {
      return { canvas: scratchCanvas, ctx: scratchCtx };
    }
    try {
      if (typeof OffscreenCanvas === "function") {
        const oc = new OffscreenCanvas(LIVE_SUN_TEXTURE_SIZE, LIVE_SUN_TEXTURE_SIZE);
        const ctx = oc.getContext("2d");
        if (ctx) {
          scratchCanvas = oc;
          scratchCtx = ctx;
          return { canvas: oc, ctx };
        }
      }
      if (typeof document !== "undefined") {
        const c = document.createElement("canvas");
        c.width = LIVE_SUN_TEXTURE_SIZE;
        c.height = LIVE_SUN_TEXTURE_SIZE;
        const ctx = c.getContext("2d");
        if (ctx) {
          scratchCanvas = c;
          scratchCtx = ctx;
          return { canvas: c, ctx };
        }
      }
    } catch {
      // Canvas 2D unavailable.
    }
    return null;
  }

  function deleteFrameTextures(list: readonly LiveSunFrameTexture[]): void {
    for (const entry of list) {
      try {
        gl.deleteTexture(entry.texture);
      } catch {
        // Ignore if WebGL context is already lost.
      }
    }
  }

  function clearRefreshTimer(): void {
    if (refreshTimer !== null && typeof window !== "undefined") {
      window.clearInterval(refreshTimer);
      refreshTimer = null;
    }
  }

  function uploadCroppedBitmap(bitmap: ImageBitmap): WebGLTexture | null {
    if (disposed || gl.isContextLost()) {
      return null;
    }
    const crop = computeLiveSunCropRect(bitmap.width, bitmap.height, diskCenterUv, diskRadiusUv);
    croppedDiskRadiusUv = crop.croppedDiskRadiusUv;

    const scratch = ensureScratchCanvas();
    let uploadSource: TexImageSource = bitmap;
    if (scratch) {
      scratch.ctx.clearRect(0, 0, LIVE_SUN_TEXTURE_SIZE, LIVE_SUN_TEXTURE_SIZE);
      scratch.ctx.drawImage(
        bitmap,
        crop.sx,
        crop.sy,
        crop.sw,
        crop.sh,
        0,
        0,
        LIVE_SUN_TEXTURE_SIZE,
        LIVE_SUN_TEXTURE_SIZE,
      );
      uploadSource = scratch.canvas;
    }

    const tex = gl.createTexture();
    if (!tex) {
      return null;
    }
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, uploadSource);
    gl.generateMipmap(gl.TEXTURE_2D);
    if (aniso) {
      gl.texParameterf(gl.TEXTURE_2D, aniso.param, aniso.level);
    }
    gl.bindTexture(gl.TEXTURE_2D, null);
    return tex;
  }

  async function fetchAndUploadFrame(
    frameUrl: string,
    signal: AbortSignal,
    expectedGen: number,
  ): Promise<WebGLTexture | null> {
    const resolvedUrl = frameUrl.startsWith("/") ? `${apiBaseUrl}${frameUrl}` : frameUrl;
    const res = await fetch(resolvedUrl, {
      ...(apiBaseUrl ? { mode: "cors" as const } : {}),
      signal,
    });
    if (!res.ok || signal.aborted || disposed || expectedGen !== generation) {
      return null;
    }
    const blob = await res.blob();
    if (signal.aborted || disposed || expectedGen !== generation || typeof createImageBitmap !== "function") {
      return null;
    }
    const bitmap = await createImageBitmap(blob);
    try {
      if (signal.aborted || disposed || expectedGen !== generation) {
        return null;
      }
      return uploadCroppedBitmap(bitmap);
    } finally {
      bitmap.close();
    }
  }

  function insertChronologicalFrame(entry: LiveSunFrameTexture): void {
    const next = frames.filter((f) => f.file !== entry.file);
    next.push(entry);
    next.sort((a, b) => a.observedAt.localeCompare(b.observedAt) || a.file.localeCompare(b.file));
    frames = next;
  }

  async function loadChannel(targetChannel: LiveSunChannel, isRefresh: boolean): Promise<void> {
    if (disposed) {
      return;
    }
    activeAbort?.abort();
    activeAbort = null;
    const gen = ++generation;

    if (targetChannel === "off") {
      clearRefreshTimer();
      deleteFrameTextures(frames);
      frames = [];
      totalFrames = 0;
      latestObservedAt = null;
      playbackPos = 0;
      mode = "off";
      onStateChange();
      return;
    }

    if (!isRefresh) {
      deleteFrameTextures(frames);
      frames = [];
      totalFrames = 0;
      latestObservedAt = null;
      playbackPos = 0;
      mode = "loading";
      onStateChange();
    }

    const ac = new AbortController();
    activeAbort = ac;

    try {
      const manifestUrl = `${apiBaseUrl}/api/globe/solar/imagery?channel=${encodeURIComponent(targetChannel)}&count=${LIVE_SUN_FRAME_COUNT}`;
      const res = await fetch(manifestUrl, {
        ...(apiBaseUrl ? { mode: "cors" as const } : {}),
        signal: ac.signal,
      });
      if (!res.ok || ac.signal.aborted || disposed || gen !== generation) {
        if (!ac.signal.aborted && gen === generation && frames.length === 0) {
          mode = "fallback";
          onStateChange();
        }
        return;
      }

      const payload = (await res.json()) as {
        readonly mode?: unknown;
        readonly diskCenterUv?: unknown;
        readonly diskRadiusUv?: unknown;
        readonly latestObservedAt?: unknown;
        readonly frames?: unknown;
      };
      if (ac.signal.aborted || disposed || gen !== generation) {
        return;
      }

      const rawFrames = Array.isArray(payload.frames) ? payload.frames : [];
      const manifestFrames: { readonly file: string; readonly observedAt: string; readonly url: string }[] = [];
      for (const item of rawFrames) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        const rec = item as Record<string, unknown>;
        if (
          typeof rec["file"] === "string" &&
          typeof rec["observedAt"] === "string" &&
          typeof rec["url"] === "string"
        ) {
          manifestFrames.push({ file: rec["file"], observedAt: rec["observedAt"], url: rec["url"] });
        }
      }

      if (payload.mode !== "live" || manifestFrames.length === 0) {
        if (frames.length === 0) {
          mode = "fallback";
          totalFrames = 0;
          latestObservedAt = null;
          onStateChange();
        }
        return;
      }

      if (
        Array.isArray(payload.diskCenterUv) &&
        typeof payload.diskCenterUv[0] === "number" &&
        typeof payload.diskCenterUv[1] === "number"
      ) {
        diskCenterUv = [payload.diskCenterUv[0], payload.diskCenterUv[1]];
      }
      if (typeof payload.diskRadiusUv === "number" && Number.isFinite(payload.diskRadiusUv)) {
        diskRadiusUv = payload.diskRadiusUv;
      }
      totalFrames = manifestFrames.length;
      latestObservedAt =
        typeof payload.latestObservedAt === "string"
          ? payload.latestObservedAt
          : (manifestFrames[manifestFrames.length - 1]?.observedAt ?? null);

      const wantedFiles = new Set(manifestFrames.map((f) => f.file));
      const existingByFile = new Map<string, LiveSunFrameTexture>();
      const staleFrames: LiveSunFrameTexture[] = [];
      for (const existing of frames) {
        if (wantedFiles.has(existing.file)) {
          existingByFile.set(existing.file, existing);
        } else {
          staleFrames.push(existing);
        }
      }
      if (staleFrames.length > 0) {
        frames = [...existingByFile.values()].sort(
          (a, b) => a.observedAt.localeCompare(b.observedAt) || a.file.localeCompare(b.file),
        );
        deleteFrameTextures(staleFrames);
      }

      // 1. Load LATEST frame FIRST so the 3D Sun immediately shows real live GOES-19 imagery!
      const latestSpec = manifestFrames[manifestFrames.length - 1]!;
      if (!existingByFile.has(latestSpec.file)) {
        const tex = await fetchAndUploadFrame(latestSpec.url, ac.signal, gen);
        if (ac.signal.aborted || disposed || gen !== generation) {
          if (tex) {
            try {
              gl.deleteTexture(tex);
            } catch {
              // Ignore context lost.
            }
          }
          return;
        }
        if (tex) {
          const entry: LiveSunFrameTexture = {
            file: latestSpec.file,
            observedAt: latestSpec.observedAt,
            texture: tex,
          };
          existingByFile.set(latestSpec.file, entry);
          insertChronologicalFrame(entry);
          mode = "live";
          onStateChange();
        }
      } else if (frames.length > 0) {
        mode = "live";
        onStateChange();
      }

      // 2. Progressively fetch remaining frames in chronological order (2 concurrent workers)
      const remaining = manifestFrames
        .slice(0, manifestFrames.length - 1)
        .filter((spec) => !existingByFile.has(spec.file));
      let cursor = 0;
      const worker = async (): Promise<void> => {
        while (cursor < remaining.length) {
          if (ac.signal.aborted || disposed || gen !== generation) {
            return;
          }
          const spec = remaining[cursor++]!;
          try {
            const tex = await fetchAndUploadFrame(spec.url, ac.signal, gen);
            if (!tex) continue;
            if (ac.signal.aborted || disposed || gen !== generation) {
              try {
                gl.deleteTexture(tex);
              } catch {
                // Ignore context lost.
              }
              return;
            }
            const entry: LiveSunFrameTexture = {
              file: spec.file,
              observedAt: spec.observedAt,
              texture: tex,
            };
            existingByFile.set(spec.file, entry);
            insertChronologicalFrame(entry);
            mode = "live";
            onStateChange();
          } catch {
            // Skip transient single-frame error while keeping remaining loop frames alive.
          }
        }
      };

      await Promise.all([worker(), worker()]);

      if (gen === generation && !disposed && frames.length === 0) {
        mode = "fallback";
        onStateChange();
      }
    } catch {
      if (gen === generation && !disposed && !ac.signal.aborted && frames.length === 0) {
        mode = "fallback";
        onStateChange();
      }
    }
  }

  function ensureRefreshTimer(): void {
    clearRefreshTimer();
    if (channel === "off" || disposed || typeof window === "undefined") {
      return;
    }
    refreshTimer = window.setInterval(() => {
      if (!disposed && channel !== "off" && (typeof document === "undefined" || !document.hidden)) {
        void loadChannel(channel, true);
      }
    }, LIVE_SUN_MANIFEST_REFRESH_MS);
  }

  function setChannel(nextChannel: LiveSunChannel): void {
    if (disposed) {
      return;
    }
    const safeChannel: LiveSunChannel = isLiveSunChannel(nextChannel) ? nextChannel : "304";
    if (safeChannel === channel && (safeChannel === "off" || frames.length > 0 || activeAbort !== null)) {
      return;
    }
    channel = safeChannel;
    ensureRefreshTimer();
    void loadChannel(channel, false);
  }

  function setApiBaseUrl(baseUrl: string): void {
    const normalized = baseUrl.replace(/\/+$/, "");
    if (normalized === apiBaseUrl) {
      return;
    }
    apiBaseUrl = normalized;
    if (channel !== "off" && !disposed) {
      void loadChannel(channel, false);
    }
  }

  function advance(dtSec: number): void {
    if (channel === "off" || frames.length < 2 || !Number.isFinite(dtSec) || dtSec <= 0) {
      return;
    }
    playbackPos = (playbackPos + Math.min(0.25, dtSec) * LIVE_SUN_PLAYBACK_FPS) % frames.length;
  }

  function getRenderBinding(): LiveSunRenderBinding {
    const channelId = getLiveSunChannelId(channel);
    if (channel === "off" || frames.length === 0) {
      return {
        enabled: false,
        texA: null,
        texB: null,
        blend: 0,
        channelId,
        croppedDiskRadiusUv,
      };
    }
    if (frames.length === 1) {
      return {
        enabled: true,
        texA: frames[0]!.texture,
        texB: frames[0]!.texture,
        blend: 0,
        channelId,
        croppedDiskRadiusUv,
      };
    }
    const n = frames.length;
    const pos = ((playbackPos % n) + n) % n;
    const idxA = Math.floor(pos) % n;
    const idxB = (idxA + 1) % n;
    return {
      enabled: true,
      texA: frames[idxA]!.texture,
      texB: frames[idxB]!.texture,
      blend: pos - Math.floor(pos),
      channelId,
      croppedDiskRadiusUv,
    };
  }

  function getState(): LiveSunState {
    const n = frames.length;
    const idx = n > 0 ? Math.floor(((playbackPos % n) + n) % n) % n : -1;
    const currentFrameObservedAt = idx >= 0 ? (frames[idx]?.observedAt ?? latestObservedAt) : latestObservedAt;
    return {
      channel,
      mode,
      wavelengthAngstrom: getLiveSunChannelWavelength(channel),
      label: getLiveSunChannelLabel(channel),
      instrument: "GOES-19 SUVI",
      loadedFrames: frames.length,
      totalFrames,
      latestObservedAt,
      currentFrameObservedAt,
    };
  }

  function dispose(): void {
    disposed = true;
    generation += 1;
    activeAbort?.abort();
    activeAbort = null;
    clearRefreshTimer();
    deleteFrameTextures(frames);
    frames = [];
    scratchCanvas = null;
    scratchCtx = null;
  }

  if (channel !== "off") {
    ensureRefreshTimer();
    void loadChannel(channel, false);
  }

  return {
    setChannel,
    setApiBaseUrl,
    advance,
    getRenderBinding,
    getState,
    dispose,
  };
}

export interface TwinFlightItem {
  readonly icao: string;
  readonly callsign: string;
  readonly lon: number;
  readonly lat: number;
  readonly altitudeKm: number;
}

export interface TwinEventItem {
  readonly id: string;
  readonly title: string;
  readonly category: string;
  readonly lon: number;
  readonly lat: number;
}

export interface TwinEnergyMarker {
  readonly id: string;
  readonly label: string;
  readonly lon: number;
  readonly lat: number;
  readonly rrpText: string;
}

export interface TwinPickedFeature {
  readonly kind:
    | "epistemic"
    | "flight"
    | "event"
    | "energy"
    | "satellite"
    | "deep-sky"
    | "subsolar"
    | "qld-transit"
    | "qld-air"
    | "qld-incident"
    | "qld-energy";
  readonly id: string;
  readonly title: string;
  readonly bodyId: TiledBodyId | "sun";
  readonly node?: ProjectedNode4D;
  readonly meta?: GraphMetaEntry;
  readonly subtitle?: string;
  readonly lon?: number;
  readonly lat?: number;
  readonly properties?: Readonly<Record<string, unknown>>;
}

export interface DigitalTwinTelemetryState {
  readonly simDate: Date;
  readonly focusBodyId: string;
  readonly focusBody: SolarBodyState | null;
  readonly distanceKm: number;
  readonly altitudeKm: number;
  readonly scaleShort: string;
  readonly scaleFull: string;
  readonly lonDeg: number;
  readonly latDeg: number;
  readonly isNearSurfaceBody: TiledBodyId | null;
  readonly tilesLoadedTotal: number;
  readonly subsolarPoint: SubsolarPointState | null;
  readonly subsolarSpotlightEnabled: boolean;
  readonly subsolarTracking: boolean;
  readonly subsolarPaintEnabled: boolean;
  readonly subsolarTrailCount: number;
  readonly subsolarTrailIsYearSweep: boolean;
  readonly trueScale: boolean;
  readonly liveSun: LiveSunState;
  readonly sunCameraHemisphere: SunHemisphereView;
  readonly sunSubEarthLatDeg: number;
}

export interface DigitalTwinCallbacks {
  readonly onSelectBody: (body: SolarBodyState, meta: SolarBodyMetadata | null, userInitiated: boolean) => void;
  readonly onPickFeature: (feature: TwinPickedFeature) => void;
  readonly onTelemetryTick: (telemetry: DigitalTwinTelemetryState, snapshot: readonly SolarBodyState[]) => void;
  readonly onFeatureSelect?: (event: FeatureSelectEvent) => void;
  readonly onFeatureHover?: (event: FeatureSelectEvent | null) => void;
  readonly onContextLost?: () => void;
  readonly onContextRestored?: () => void;
  readonly initialLiveSunChannel?: LiveSunChannel;
  readonly liveSunApiBaseUrl?: string;
}

export interface DigitalTwinFabricStats {
  readonly hasTerrainDem: boolean;
  readonly rasterLayerCount: number;
  readonly overlayCount: number;
  readonly modelCount: number;
  readonly loadedModelCount: number;
  readonly surfaceMeshCount: number;
  readonly curtainLayerCount: number;
  readonly tubularPathCount: number;
  readonly fluxOverlayCount: number;
  readonly satVolumeCount: number;
  readonly subsurfaceEnabled: boolean;
}

export interface DigitalTwinController {
  start(): void;
  pause(): void;
  dispose(): void;
  resize(): void;
  flyToBody(bodyId: string, options?: { readonly distanceKm?: number; readonly lonDeg?: number; readonly latDeg?: number; readonly tiltRad?: number; readonly bearingRad?: number; readonly durationMs?: number; readonly instant?: boolean }): void;
  flyToLatLon(bodyId: TiledBodyId, lonDeg: number, latDeg: number, altitudeKm?: number, durationMs?: number): void;
  flyToOverview(instant?: boolean): void;
  flyToSunHemisphere(
    side: SunHemisphereView,
    options?: { readonly distanceKm?: number; readonly durationMs?: number; readonly instant?: boolean },
  ): void;
  setBasemapMode(mode: BasemapMode): void;
  getBasemapMode(): BasemapMode;
  setUtcImageryDate(dateStr: string): void;
  setShowOrbits(visible: boolean): void;
  getShowOrbits(): boolean;
  setTrueScale(enabled: boolean): void;
  isTrueScale(): boolean;
  setLiveSunChannel(channel: LiveSunChannel): void;
  getLiveSunState(): LiveSunState;
  setShowDeepSky(visible: boolean): void;
  getShowDeepSky(): boolean;
  setDeepSkyTargets(targets: readonly DeepSkyTargetItem[], visible?: boolean): void;
  lookAtDeepSkyTarget(targetId: string, durationMs?: number): void;
  setPlaying(playing: boolean): void;
  isPlaying(): boolean;
  setTimeWarpMultiplier(multiplier: number): void;
  getTimeWarpMultiplier(): number;
  setSimulationDate(date: Date): void;
  getSimulationDate(): Date;
  resetToLiveNow(): void;
  setSpaceWeather(weather: SolarSpaceWeatherSummaryLike | null): void;
  setEarthGraph(graph: GlobeGraphApiResponse | null): void;
  setFlights(items: readonly TwinFlightItem[], visible: boolean): void;
  setEarthEvents(items: readonly TwinEventItem[], visible: boolean): void;
  setEnergyMarkers(items: readonly TwinEnergyMarker[], visible: boolean): void;
  setSatellites(items: readonly TwinSatelliteItem[], visible: boolean): void;
  setQldTransit(items: readonly TwinQldTransitItem[], visible: boolean): void;
  setQldAirQuality(items: readonly TwinQldAirQualityItem[], visible: boolean): void;
  setQldIncidents(items: readonly TwinQldIncidentItem[], visible: boolean): void;
  setQldEnergyMarkers(items: readonly TwinQldEnergyItem[], visible: boolean): void;
  setTeleopMarker(marker: { readonly lon: number; readonly lat: number; readonly visible: boolean }): void;
  // Subsolar Point Spotlight & Surface Exposure Paint APIs
  setSubsolarSpotlight(enabled: boolean): void;
  isSubsolarSpotlightEnabled(): boolean;
  getSubsolarPoint(): SubsolarPointState | null;
  flyToSubsolar(durationMs?: number): void;
  setSubsolarTracking(enabled: boolean): void;
  isSubsolarTracking(): boolean;
  setSubsolarPaintEnabled(enabled: boolean): void;
  isSubsolarPaintEnabled(): boolean;
  paintSubsolarYear(): void;
  clearSubsolarPaint(): void;
  getSubsolarTrailCount(): number;
  // Fabric Overlay Host & SDK APIs
  setTerrainDem(config: TerrainDemConfig | null): void;
  sampleElevationM(lat: number, lon: number): number | null;
  sampleElevationAsync(lat: number, lon: number): Promise<number | null>;
  setRasterLayer(layer: CustomRasterLayerSpec): void;
  removeRasterLayer(id: string): void;
  updateOverlays(overlays: readonly GeoJsonOverlaySpec[]): void;
  upsertOverlay(overlay: GeoJsonOverlaySpec): void;
  setOverlayVisibility(id: string, visible: boolean): void;
  removeOverlay(id: string): void;
  mountModel(model: Model3dSpec): Promise<void>;
  setModelState(modelId: string, patch: Model3dStatePatch): Promise<void>;
  removeModel(modelId: string): void;
  // Unified Surface-to-Subsurface 4D Engine APIs
  setSubsurfaceMode(opts: SubsurfaceModeConfig): void;
  getSubsurfaceMode(): SubsurfaceModeState;
  setSurfaceMesh(spec: SurfaceMeshSpec): Promise<void>;
  removeSurfaceMesh(id: string): void;
  setCurtainLayer(spec: CurtainLayerSpec): Promise<void>;
  removeCurtainLayer(id: string): void;
  setTubularPaths(paths: readonly TubularPathSpec[]): void;
  removeTubularPath(id: string): void;
  setFluxOverlays(overlays: readonly FluxOverlaySpec[]): void;
  removeFluxOverlay(id: string): void;
  setSatVolumes(volumes: readonly SatVolumeSpec[]): void;
  removeSatVolume(id: string): void;
  setDepthClip(clip: DepthClipConfig | null): void;
  getDepthClip(): DepthClipConfig | null;
  sampleSubsurface(lat: number, lon: number): SubsurfaceSampleResult;
  // Site-Scale Camera Controls
  zoomBy(factor: number, screenAnchor?: { readonly x: number; readonly y: number }): void;
  setOrientation(orientation: CameraOrientationInput): void;
  getCameraView(): PactGlobeCameraView;
  getFocusBodyId(): string;
  getCameraState(): TwinCameraState;
  getLatestSnapshot(): readonly SolarBodyState[];
  getTileStats(): { readonly cachedCount: number; readonly inflightCount: number; readonly loadedTotal: number };
  getFabricStats(): DigitalTwinFabricStats;
}

interface ProjectedMarkerPick {
  readonly screenX: number;
  readonly screenY: number;
  readonly radiusPx: number;
  readonly feature: TwinPickedFeature;
}

interface ProjectedBodyPick {
  readonly body: SolarBodyState;
  readonly meta: SolarBodyMetadata | null;
  readonly screenX: number;
  readonly screenY: number;
  readonly radiusPx: number;
  readonly depthKm: number;
}

function createMulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hexToRgbFloat(hex: string): readonly [number, number, number] {
  const clean = hex.replace("#", "").trim();
  if (clean.length === 6) {
    const n = Number.parseInt(clean, 16);
    if (Number.isFinite(n)) {
      return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
    }
  }
  return [0.58, 0.64, 0.72];
}

function computeNormalMat3FromMat4(m: Float32Array): Float32Array {
  const a00 = m[0] ?? 1;
  const a10 = m[1] ?? 0;
  const a20 = m[2] ?? 0;
  const a01 = m[4] ?? 0;
  const a11 = m[5] ?? 1;
  const a21 = m[6] ?? 0;
  const a02 = m[8] ?? 0;
  const a12 = m[9] ?? 0;
  const a22 = m[10] ?? 1;

  const c00 = a11 * a22 - a12 * a21;
  const c10 = -(a01 * a22 - a02 * a21);
  const c20 = a01 * a12 - a02 * a11;

  const c01 = -(a10 * a22 - a12 * a20);
  const c11 = a00 * a22 - a02 * a20;
  const c21 = -(a00 * a12 - a02 * a10);

  const c02 = a10 * a21 - a11 * a20;
  const c12 = -(a00 * a21 - a01 * a20);
  const c22 = a00 * a11 - a01 * a10;

  const det = a00 * c00 + a01 * c01 + a02 * c02;
  const out = new Float32Array(9);
  if (Math.abs(det) < 1e-24) {
    out[0] = 1;
    out[4] = 1;
    out[8] = 1;
    return out;
  }
  const invDet = 1 / det;
  out[0] = c00 * invDet;
  out[1] = c10 * invDet;
  out[2] = c20 * invDet;
  out[3] = c01 * invDet;
  out[4] = c11 * invDet;
  out[5] = c21 * invDet;
  out[6] = c02 * invDet;
  out[7] = c12 * invDet;
  out[8] = c22 * invDet;
  return out;
}

function distancePointToSegment2D(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) {
    return Math.hypot(px - ax, py - ay);
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function mercatorY(latDeg: number): number {
  const clamped = Math.max(-85.05112877980659, Math.min(85.05112877980659, latDeg));
  const rad = clamped * DEG2RAD;
  return Math.log(Math.tan(Math.PI * 0.25 + rad * 0.5));
}

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader | null {
  const s = gl.createShader(type);
  if (!s) return null;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    gl.deleteShader(s);
    return null;
  }
  return s;
}

function linkProgram(gl: WebGL2RenderingContext, vsSrc: string, fsSrc: string): WebGLProgram | null {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  if (!vs || !fs) {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    return null;
  }
  const prog = gl.createProgram();
  if (!prog) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return null;
  }
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    gl.deleteProgram(prog);
    return null;
  }
  return prog;
}

// --- GLSL ES 3.00 Shaders ---

const MILKY_WAY_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aQuad;
uniform vec3 uForward;
uniform vec3 uRight;
uniform vec3 uUp;
uniform float uTanHalfY;
uniform float uAspect;
out vec3 vDir;
void main() {
  gl_Position = vec4(aQuad, 0.99995, 1.0);
  vDir = uForward + uRight * (aQuad.x * uTanHalfY * uAspect) + uUp * (aQuad.y * uTanHalfY);
}`;

const MILKY_WAY_FS = `#version 300 es
precision highp float;
in vec3 vDir;
uniform vec3 uGalCenter;
uniform vec3 uGalEast;
uniform vec3 uGalNorth;
out vec4 fragColor;

float hash31(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.x + p.y) * p.z);
}

float noise3d(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float n000 = hash31(i + vec3(0.0, 0.0, 0.0));
  float n100 = hash31(i + vec3(1.0, 0.0, 0.0));
  float n010 = hash31(i + vec3(0.0, 1.0, 0.0));
  float n110 = hash31(i + vec3(1.0, 1.0, 0.0));
  float n001 = hash31(i + vec3(0.0, 0.0, 1.0));
  float n101 = hash31(i + vec3(1.0, 0.0, 1.0));
  float n011 = hash31(i + vec3(0.0, 1.0, 1.0));
  float n111 = hash31(i + vec3(1.0, 1.0, 1.0));
  float nx00 = mix(n000, n100, f.x);
  float nx10 = mix(n010, n110, f.x);
  float nx01 = mix(n001, n101, f.x);
  float nx11 = mix(n011, n111, f.x);
  float nxy0 = mix(nx00, nx10, f.y);
  float nxy1 = mix(nx01, nx11, f.y);
  return mix(nxy0, nxy1, f.z);
}

float fbm3(vec3 p) {
  float acc = 0.0;
  float amp = 0.52;
  for (int i = 0; i < 4; i++) {
    acc += amp * noise3d(p);
    p = p * 2.08 + vec3(13.7, -9.2, 5.4);
    amp *= 0.48;
  }
  return acc;
}

void main() {
  vec3 d = normalize(vDir);
  // Real J2000 Galactic coordinates tilted 60.2 deg to the Ecliptic plane
  float gx = dot(d, uGalCenter);
  float gy = dot(d, uGalEast);
  float gz = dot(d, uGalNorth);
  float galLon = atan(gy, gx);

  // Subtle gossamer galactic plane envelope + wider starlight halo + Sagittarius core bulge
  float bandCore = exp(-pow(gz / 0.145, 2.0));
  float bandWide = exp(-pow(gz / 0.34, 2.0));
  float coreDir = pow(max(0.0, cos(galLon) * 0.5 + 0.5), 2.4);
  float bulge = exp(-pow(gz / 0.22, 2.0)) * coreDir;

  vec3 gPos = vec3(gx, gy, gz * 2.4);
  float clouds = fbm3(gPos * 3.6);
  float fineWisps = fbm3(gPos * 8.2 + vec3(4.1, -2.7, 1.9));
  float dustNoise = fbm3(gPos * 6.4 + vec3(-7.3, 3.8, -5.1));

  // Great Rift dark interstellar dust lanes right along the galactic equator
  float riftMask = exp(-pow((gz + (dustNoise - 0.5) * 0.085) / 0.052, 2.0));
  float riftCut = 1.0 - riftMask * smoothstep(0.36, 0.74, dustNoise) * 0.68;

  float cloudStructure = smoothstep(0.24, 0.84, clouds * 0.68 + fineWisps * 0.32);
  float mwDensity = (bandCore * (0.42 + 0.58 * cloudStructure) + bandWide * 0.22 * clouds + bulge * 0.52) * riftCut;

  vec3 deepSpace = vec3(0.005, 0.010, 0.022);
  vec3 outerDiskCol = vec3(0.11, 0.16, 0.27);
  vec3 coreGlowCol = vec3(0.22, 0.19, 0.16);
  vec3 mwCol = mix(outerDiskCol, coreGlowCol, clamp(coreDir * 0.65 + bulge * 0.45, 0.0, 1.0));
  vec3 col = deepSpace + mwCol * mwDensity * 0.52;
  fragColor = vec4(col, 1.0);
}`;

const STAR_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aDir;
layout(location = 1) in vec4 aColorSize;
uniform mat4 uViewProj;
uniform float uDpr;
out vec3 vColor;
out float vSize;
void main() {
  vec4 clip = uViewProj * vec4(aDir * 1.0e8, 1.0);
  gl_Position = vec4(clip.xy, clip.w * 0.9999, clip.w);
  gl_PointSize = aColorSize.w * uDpr;
  vColor = aColorSize.rgb;
  vSize = aColorSize.w;
}`;

const STAR_FS = `#version 300 es
precision mediump float;
in vec3 vColor;
in float vSize;
out vec4 fragColor;
void main() {
  vec2 c = gl_PointCoord - vec2(0.5);
  float d = dot(c, c);
  if (d > 0.25) discard;
  // Crisp Airy-disk pinpoint core with delicate blackbody spectral halo
  float core = exp(-d * 34.0);
  float halo = exp(-d * 11.5) * smoothstep(1.2, 2.8, vSize) * 0.42;
  float alpha = clamp(core + halo, 0.0, 1.0) * smoothstep(0.25, 0.16, d);
  vec3 col = mix(vColor, vec3(1.0, 0.99, 0.97), core * 0.52);
  fragColor = vec4(col, alpha);
}`;

const LINE_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPosRtc;
uniform mat4 uViewProj;
void main() {
  gl_Position = uViewProj * vec4(aPosRtc, 1.0);
}`;

const LINE_FS = `#version 300 es
precision mediump float;
uniform vec4 uColor;
out vec4 fragColor;
void main() {
  fragColor = uColor;
}`;

const ARC_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPosRtc;
layout(location = 1) in float aArcT;
uniform mat4 uViewProj;
out float vArcT;
out float vCamDist;
void main() {
  gl_Position = uViewProj * vec4(aPosRtc, 1.0);
  vArcT = aArcT;
  vCamDist = length(aPosRtc);
}`;

const ARC_FS = `#version 300 es
precision mediump float;
in float vArcT;
in float vCamDist;
uniform vec4 uColor;
uniform int uDashed;
uniform float uPulse;
uniform float uRefDistKm;
out vec4 fragColor;
void main() {
  // Smooth endpoint taper + luminous apex highlight + gentle depth attenuation
  float endFade = smoothstep(0.0, 0.06, vArcT) * smoothstep(1.0, 0.94, vArcT);
  float apexGlow = 0.78 + 0.26 * sin(3.14159265 * vArcT);
  float depthFade = clamp(1.18 - 0.34 * (vCamDist / max(1.0, uRefDistKm)), 0.48, 1.0);
  float dashMask = 1.0;
  if (uDashed == 1) {
    float wave = fract(vArcT * 26.0 - uPulse * 0.45);
    dashMask = smoothstep(0.0, 0.08, wave) * smoothstep(0.68, 0.56, wave);
    if (dashMask < 0.04) discard;
  }
  vec3 col = mix(uColor.rgb, vec3(1.0, 0.97, 0.92), 0.16 * sin(3.14159265 * vArcT));
  fragColor = vec4(col, uColor.a * endFade * apexGlow * depthFade * dashMask);
}`;

const POINT_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPosRtc;
layout(location = 1) in vec4 aColor;
layout(location = 2) in float aSize;
uniform mat4 uViewProj;
uniform float uDpr;
out vec4 vColor;
void main() {
  gl_Position = uViewProj * vec4(aPosRtc, 1.0);
  gl_PointSize = aSize * uDpr;
  vColor = aColor;
}`;

const POINT_FS = `#version 300 es
precision mediump float;
in vec4 vColor;
uniform int uPointStyle; // 0=UI marker with ring, 1=crisp pinpoint celestial planet glint
out vec4 fragColor;
void main() {
  vec2 c = gl_PointCoord - vec2(0.5);
  float d = dot(c, c);
  if (d > 0.25) discard;
  if (uPointStyle == 1) {
    float core = exp(-d * 38.0);
    float halo = exp(-d * 12.0) * 0.44;
    float alpha = clamp(core + halo, 0.0, 1.0) * smoothstep(0.25, 0.14, d);
    vec3 col = mix(vColor.rgb, vec3(1.0, 0.99, 0.96), core * 0.65);
    fragColor = vec4(col, vColor.a * alpha);
    return;
  }
  float core = smoothstep(0.25, 0.08, d);
  float ring = smoothstep(0.16, 0.11, d) - smoothstep(0.08, 0.04, d);
  vec3 col = mix(vColor.rgb, vec3(1.0), ring * 0.45);
  fragColor = vec4(col, vColor.a * core);
}`;

const PLANET_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aLocalPos;
uniform mat4 uViewProj;
uniform vec3 uCenterRtc;
uniform float uRadiusKm;
uniform vec3 uEast0;
uniform vec3 uEast90;
uniform vec3 uPole;
out vec3 vLocal;
out vec3 vWorldNormal;
out vec3 vWorldPosRtc;
void main() {
  vec3 worldDir = normalize(uEast0 * aLocalPos.x + uEast90 * aLocalPos.y + uPole * aLocalPos.z);
  vec3 posRtc = uCenterRtc + worldDir * uRadiusKm;
  gl_Position = uViewProj * vec4(posRtc, 1.0);
  vLocal = aLocalPos;
  vWorldNormal = worldDir;
  vWorldPosRtc = posRtc;
}`;

const SURFACE_CUTOUT_GLSL = `
uniform float uSurfaceOpacity;
uniform int uCutoutMode; // 0=none, 1=bounds, 2=polygon
uniform vec4 uCutoutBounds; // (westRad, southRad, eastRad, northRad)
uniform int uCutoutPolyCount;
uniform vec2 uCutoutPoly[33]; // closed ring: [0..N-1] + closing vertex at [N]

bool isSurfaceCutOut(vec3 localDir) {
  if (uCutoutMode == 0) return false;
  float lonRad = atan(localDir.y, localDir.x);
  float latRad = asin(clamp(localDir.z, -1.0, 1.0));
  if (uCutoutMode == 1) {
    return lonRad >= uCutoutBounds.x && lonRad <= uCutoutBounds.z && latRad >= uCutoutBounds.y && latRad <= uCutoutBounds.w;
  }
  if (uCutoutMode == 2 && uCutoutPolyCount >= 3) {
    if (uCutoutBounds.z > uCutoutBounds.x) {
      if (lonRad < uCutoutBounds.x || lonRad > uCutoutBounds.z || latRad < uCutoutBounds.y || latRad > uCutoutBounds.w) {
        return false;
      }
    }
    bool inside = false;
    for (int i = 0; i < 32; i++) {
      if (i >= uCutoutPolyCount) break;
      vec2 pi = uCutoutPoly[i];
      vec2 pj = uCutoutPoly[i + 1];
      if ((pi.y > latRad) != (pj.y > latRad)) {
        float xIntersect = ((pj.x - pi.x) * (latRad - pi.y)) / (pj.y - pi.y + 1e-7) + pi.x;
        if (lonRad < xIntersect) {
          inside = !inside;
        }
      }
    }
    return inside;
  }
  return false;
}
`;

const PLANET_FS = `#version 300 es
precision highp float;
in vec3 vLocal;
in vec3 vWorldNormal;
in vec3 vWorldPosRtc;
uniform vec3 uBaseColor;
uniform vec3 uAccentColor;
uniform vec3 uSunDir;
uniform int uStyleId; // 0=generic, 1=sun, 2=earth-base, 3=mars-base, 4=jupiter, 5=saturn, 6=moon-base
uniform int uSubsolarEnabled;
uniform int uSubsolarYearBand;
uniform float uTime;
${SURFACE_CUTOUT_GLSL}
out vec4 fragColor;

float hash31p(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.x + p.y) * p.z);
}

float noise3p(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float n000 = hash31p(i + vec3(0.0, 0.0, 0.0));
  float n100 = hash31p(i + vec3(1.0, 0.0, 0.0));
  float n010 = hash31p(i + vec3(0.0, 1.0, 0.0));
  float n110 = hash31p(i + vec3(1.0, 1.0, 0.0));
  float n001 = hash31p(i + vec3(0.0, 0.0, 1.0));
  float n101 = hash31p(i + vec3(1.0, 0.0, 1.0));
  float n011 = hash31p(i + vec3(0.0, 1.0, 1.0));
  float n111 = hash31p(i + vec3(1.0, 1.0, 1.0));
  float nx00 = mix(n000, n100, f.x);
  float nx10 = mix(n010, n110, f.x);
  float nx01 = mix(n001, n101, f.x);
  float nx11 = mix(n011, n111, f.x);
  float nxy0 = mix(nx00, nx10, f.y);
  float nxy1 = mix(nx01, nx11, f.y);
  return mix(nxy0, nxy1, f.z);
}

float fbm3p(vec3 p) {
  float acc = 0.0;
  float amp = 0.54;
  for (int i = 0; i < 4; i++) {
    acc += amp * noise3p(p);
    p = p * 2.02 + vec3(11.3, -7.1, 4.9);
    amp *= 0.46;
  }
  return acc;
}

float orenNayarDiffuse(vec3 n, vec3 l, vec3 v, float sigma) {
  float ndotl = max(0.0, dot(n, l));
  float ndotv = max(0.0, dot(n, v));
  if (ndotl <= 0.0) return 0.0;
  float s2 = sigma * sigma;
  float A = 1.0 - 0.5 * (s2 / (s2 + 0.33));
  float B = 0.45 * (s2 / (s2 + 0.09));
  float thetaI = acos(clamp(ndotl, 0.0, 1.0));
  float thetaR = acos(clamp(ndotv, 0.0, 1.0));
  float alpha = max(thetaI, thetaR);
  float beta = min(min(thetaI, thetaR), 1.46);
  vec3 lPerp = l - n * ndotl;
  vec3 vPerp = v - n * ndotv;
  float lLen = length(lPerp);
  float vLen = length(vPerp);
  float cosPhi = (lLen > 1e-4 && vLen > 1e-4) ? dot(lPerp, vPerp) / (lLen * vLen) : 0.0;
  float sinAlpha = sin(alpha);
  float tanBeta = sin(beta) / max(cos(beta), 0.11);
  return ndotl * (A + B * max(0.0, cosPhi) * sinAlpha * tanBeta);
}

vec3 applyPlanetSubsolarYearBand(vec3 col, vec3 localDir) {
  if (uSubsolarYearBand != 1) return col;
  float sinLat = clamp(localDir.z, -1.0, 1.0);
  float absLat = abs(degrees(asin(sinLat)));
  const float sinEps = 0.397777;
  float insideTropic = 1.0 - smoothstep(23.15, 24.15, absLat);
  if (insideTropic <= 0.001) return col;
  float rawDensity = 1.0 / sqrt(max(0.012, sinEps * sinEps - sinLat * sinLat));
  float normDwell = clamp((rawDensity - 2.514) / (9.129 - 2.514), 0.0, 1.0);
  float bandAlpha = mix(0.11, 0.33, pow(normDwell, 0.85)) * insideTropic;
  float tropicLine = exp(-pow((absLat - 23.44) / 0.36, 2.0));
  vec3 bandCol = mix(vec3(0.98, 0.72, 0.22), vec3(1.0, 0.88, 0.44), normDwell);
  col = mix(col, mix(col * 1.16, bandCol, 0.56), bandAlpha);
  col += vec3(1.0, 0.86, 0.40) * (tropicLine * 0.28);
  return col;
}

void main() {
  vec3 n = normalize(vWorldNormal);
  vec3 v = normalize(-vWorldPosRtc);
  if (uStyleId == 1) {
    // Luminous Sun photosphere with astrophysical limb darkening (pow(mu, 0.45)) + convection granulation
    vec3 p = normalize(vLocal);
    float g1 = sin(p.x * 18.0 + uTime * 0.35) * cos(p.y * 19.0 - uTime * 0.28) * sin(p.z * 17.0 + uTime * 0.22);
    float g2 = sin(p.x * 37.0 - p.y * 29.0 + uTime * 0.5) * cos(p.z * 34.0 + p.x * 23.0 - uTime * 0.42);
    float g3 = cos(p.y * 62.0 + p.z * 54.0 + uTime * 0.7);
    float gran = clamp(0.52 + 0.26 * g1 + 0.14 * g2 + 0.08 * g3, 0.0, 1.0);
    float mu = max(0.0, dot(n, v));
    float limb = pow(mu, 0.45);
    vec3 limbCol = vec3(0.90, 0.28, 0.04);
    vec3 midCol = vec3(1.0, 0.74, 0.26);
    vec3 coreCol = vec3(1.0, 0.98, 0.86);
    vec3 col = mix(limbCol, midCol, smoothstep(0.0, 0.55, limb));
    col = mix(col, coreCol, smoothstep(0.45, 1.0, limb * 0.86 + gran * 0.24));
    fragColor = vec4(col, 1.0);
    return;
  }

  vec3 albedo = uBaseColor;
  vec3 pLoc = normalize(vLocal);
  if (uStyleId == 2 && isSurfaceCutOut(pLoc)) {
    discard;
  }
  float lat = asin(clamp(pLoc.z, -1.0, 1.0));
  float lon = atan(pLoc.y, pLoc.x);

  if (uStyleId == 4) {
    // Jupiter: silky Juno/Cassini latitude-banded atmospheric turbulence (longitude-stretched 3D FBM, zero harsh speckle) + Great Red Spot
    float shear = (fbm3p(vec3(pLoc.x * 1.45, pLoc.y * 1.45, pLoc.z * 7.5)) - 0.5) * 0.22;
    float latW = lat + shear;
    float eddy = fbm3p(vec3(pLoc.x * 2.1, pLoc.y * 2.1, pLoc.z * 11.0 + shear * 2.0));
    float b1 = 0.5 + 0.5 * sin(latW * 13.5);
    float b2 = 0.5 + 0.5 * cos(latW * 24.0 + 0.8 * (eddy - 0.5));
    float beltMix = clamp(0.54 * b1 + 0.28 * b2 + 0.18 * eddy, 0.0, 1.0);
    vec3 darkBelt = vec3(0.67, 0.44, 0.29);
    vec3 ochreMid = vec3(0.84, 0.68, 0.50);
    vec3 creamZone = vec3(0.94, 0.89, 0.79);
    albedo = mix(darkBelt, ochreMid, smoothstep(0.15, 0.58, beltMix));
    albedo = mix(albedo, creamZone, smoothstep(0.52, 0.90, beltMix));
    float polarCool = smoothstep(0.95, 1.45, abs(lat));
    albedo = mix(albedo, vec3(0.58, 0.55, 0.52), polarCool * 0.42);
    float dLon = atan(sin(lon - 0.8), cos(lon - 0.8));
    float stormD = length(vec2(dLon * 1.15, (lat + 0.38) * 2.25));
    float swirl = fbm3p(vec3(pLoc.x * 5.0, pLoc.y * 5.0, pLoc.z * 9.0));
    float spot = smoothstep(0.32, 0.10, stormD + (swirl - 0.5) * 0.04);
    albedo = mix(albedo, mix(vec3(0.84, 0.36, 0.22), vec3(0.92, 0.54, 0.36), swirl), spot * 0.86);
  } else if (uStyleId == 5) {
    // Saturn: silky Cassini cream-gold latitude bands with smooth longitude-stretched atmospheric turbulence (zero speckle!)
    float shear = (fbm3p(vec3(pLoc.x * 1.2, pLoc.y * 1.2, pLoc.z * 8.5)) - 0.5) * 0.11;
    float latW = lat + shear;
    float fineFlow = fbm3p(vec3(pLoc.x * 1.7, pLoc.y * 1.7, pLoc.z * 13.0));
    float eqBand = exp(-pow(latW / 0.22, 2.0));
    float midBands = 0.5 + 0.32 * sin(latW * 14.0) + 0.18 * cos(latW * 23.0 + fineFlow * 1.1);
    vec3 warmOchre = vec3(0.76, 0.65, 0.46);
    vec3 butterCream = vec3(0.93, 0.86, 0.70);
    vec3 paleGold = vec3(0.96, 0.91, 0.77);
    albedo = mix(warmOchre, butterCream, clamp(midBands * 0.72 + fineFlow * 0.28, 0.0, 1.0));
    albedo = mix(albedo, paleGold, eqBand * 0.52);
    float polarHex = smoothstep(0.96, 1.46, abs(lat));
    albedo = mix(albedo, vec3(0.58, 0.60, 0.58), polarHex * 0.45);
  } else if (uStyleId == 2) {
    // Earth procedural fallback under streaming tiles (deep ocean + subtle polar cap)
    float polar = smoothstep(1.38, 1.48, abs(lat));
    albedo = mix(vec3(0.05, 0.14, 0.27), vec3(0.78, 0.86, 0.94), polar * 0.7);
  } else if (uStyleId == 3) {
    // Mars procedural fallback under streaming tiles
    float polar = smoothstep(1.38, 1.49, abs(lat));
    float reg = 0.5 + 0.5 * sin(lon * 4.0 + lat * 3.0) * cos(lon * 2.0 - lat * 5.0);
    albedo = mix(vec3(0.56, 0.24, 0.14), vec3(0.82, 0.42, 0.26), reg * 0.6);
    albedo = mix(albedo, vec3(0.95, 0.91, 0.86), polar * 0.8);
  } else if (uStyleId == 6) {
    // Moon procedural fallback under streaming tiles
    float maria = 0.5 + 0.5 * sin(lon * 3.0 + 0.4) * cos(lat * 3.0 - 0.2);
    albedo = mix(vec3(0.34, 0.36, 0.40), vec3(0.68, 0.70, 0.74), maria * 0.7);
  }

  float ndotl = dot(n, uSunDir);
  float ndotv = max(0.0, dot(n, v));

  if (uStyleId == 6) {
    // Moon: Oren-Nayar rough regolith (sigma=0.85) + crisp airless terminator + subtle blue-grey earthshine
    float onDiff = orenNayarDiffuse(n, uSunDir, v, 0.85);
    float crispTerm = smoothstep(-0.03, 0.04, ndotl);
    vec3 litCol = albedo * onDiff * 1.18 * crispTerm;
    vec3 earthshine = albedo * vec3(0.048, 0.054, 0.066);
    fragColor = vec4(litCol + earthshine, 1.0);
    return;
  }

  if (uStyleId == 3) {
    // Mars: Oren-Nayar dusty terrain (sigma=0.68) + delicate butterscotch-peach limb haze
    float onDiff = orenNayarDiffuse(n, uSunDir, v, 0.68);
    float dayMask = smoothstep(-0.16, 0.18, ndotl);
    float dusk = exp(-pow((ndotl + 0.02) / 0.14, 2.0));
    vec3 outCol = albedo * (0.06 + 1.08 * onDiff) + albedo * vec3(0.24, 0.11, 0.05) * dusk * 0.25;
    float fresnel = pow(1.0 - ndotv, 3.2);
    vec3 marsHaze = mix(vec3(0.92, 0.58, 0.36), vec3(0.98, 0.70, 0.48), fresnel);
    outCol = mix(outCol, marsHaze * (0.35 + 0.55 * dayMask), clamp(fresnel * (0.42 * dayMask + 0.18 * dusk), 0.0, 0.55));
    fragColor = vec4(outCol, 1.0);
    return;
  }

  float lit = smoothstep(-0.14, 0.20, ndotl);
  float diffuse = max(0.0, ndotl);
  float ambient = uStyleId == 2 ? 0.08 : 0.10;
  float shade = ambient + (1.0 - ambient) * (0.20 * lit + 0.80 * pow(diffuse, 0.82));
  vec3 outCol = albedo * shade;

  if (uStyleId == 2) {
    // Earth fallback: broad rough-ocean GGX glint + narrow sunlit Rayleigh veil + analytical 1-Yr band
    vec3 h = normalize(uSunDir + v);
    float ndoth = max(0.0, dot(n, h));
    float a2 = 0.34 * 0.34;
    float dDenom = ndoth * ndoth * (a2 - 1.0) + 1.0;
    float ggx = pow(a2 / max(1e-4, dDenom), 2.0);
    float glint = min(0.24, ggx * 0.22) * smoothstep(0.0, 0.24, ndotl);
    outCol += vec3(1.0, 0.96, 0.88) * glint * (1.0 - smoothstep(1.32, 1.46, abs(lat)));
    float fresnel = pow(1.0 - ndotv, 2.9);
    float twilight = exp(-pow((ndotl + 0.01) * 14.0, 2.0));
    vec3 veilCol = mix(vec3(0.24, 0.56, 0.96), vec3(0.96, 0.56, 0.28), twilight * 0.30);
    outCol = mix(outCol, veilCol * (0.42 + 0.46 * diffuse + 0.16 * twilight), clamp(fresnel * (0.42 * lit + 0.10 * twilight), 0.0, 0.58));
    outCol = applyPlanetSubsolarYearBand(outCol, normalize(vLocal));
  } else if (uStyleId == 4 || uStyleId == 5) {
    // Gas giant physical limb darkening (Minnaert/Cassini-style soft rolloff toward limb + warm scattering rim)
    float limbDark = mix(0.62, 1.0, pow(ndotv, uStyleId == 5 ? 0.30 : 0.25));
    outCol *= limbDark;
    float fresnel = pow(1.0 - ndotv, 3.8);
    outCol += uAccentColor * fresnel * (0.18 * max(0.0, ndotl + 0.10));
  } else {
    float fresnel = pow(1.0 - ndotv, 3.4);
    outCol += uAccentColor * fresnel * (0.28 * max(0.0, ndotl + 0.15));
  }

  if (uStyleId == 2 && uSubsolarEnabled == 1) {
    float ang = acos(clamp(ndotl, -1.0, 1.0));
    float corePool = exp(-pow(ang / 0.11, 2.0));
    float penumbra = smoothstep(0.19, 0.03, ang);
    float innerRing = exp(-pow((ang - 0.022) / 0.0038, 2.0));
    float outerRing = exp(-pow((ang - 0.092) / 0.0052, 2.0));
    float zenithDot = exp(-pow(ang / 0.0085, 2.0));
    outCol *= (1.0 + 0.28 * corePool + 0.10 * penumbra);
    outCol += vec3(1.0, 0.85, 0.46) * (0.24 * corePool + 0.08 * penumbra);
    outCol += vec3(1.0, 0.94, 0.70) * (0.58 * innerRing + 0.34 * outerRing + 0.46 * zenithDot);
  }

  float surfAlpha = uStyleId == 2 ? clamp(uSurfaceOpacity, 0.0, 1.0) : 1.0;
  if (surfAlpha <= 0.002) discard;
  fragColor = vec4(outCol, surfAlpha);
}`;

const TILE_PATCH_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aGridUv;
uniform mat4 uViewProj;
uniform vec3 uCenterRtc;
uniform float uRadiusKm;
uniform float uPatchLiftKm;
uniform vec3 uEast0;
uniform vec3 uEast90;
uniform vec3 uPole;
uniform vec4 uBounds; // (lonMinRad, lonMaxRad, mercYMax, mercYMin)
uniform vec4 uUvRect; // (u0, v0, u1, v1) ancestor sub-rect
uniform vec4 uNightUvRect; // (u0, v0, u1, v1) Black Marble night-lights ancestor sub-rect
out vec2 vTexUv;
out vec2 vNightUv;
out vec3 vLocalDir;
out vec3 vWorldNormal;
out vec3 vWorldPosRtc;
void main() {
  float lonRad = mix(uBounds.x, uBounds.y, aGridUv.x);
  float mercY = mix(uBounds.z, uBounds.w, aGridUv.y);
  float latRad = atan(sinh(mercY));
  float cosLat = cos(latRad);
  vec3 localDir = vec3(cosLat * cos(lonRad), cosLat * sin(lonRad), sin(latRad));
  vec3 worldDir = normalize(uEast0 * localDir.x + uEast90 * localDir.y + uPole * localDir.z);
  // Adaptive lift above fallback sphere eliminates z-fighting while keeping ground-clamped overlays visible at all altitudes
  vec3 posRtc = uCenterRtc + worldDir * (uRadiusKm + uPatchLiftKm);
  gl_Position = uViewProj * vec4(posRtc, 1.0);
  vTexUv = vec2(mix(uUvRect.x, uUvRect.z, aGridUv.x), mix(uUvRect.y, uUvRect.w, aGridUv.y));
  vNightUv = vec2(mix(uNightUvRect.x, uNightUvRect.z, aGridUv.x), mix(uNightUvRect.y, uNightUvRect.w, aGridUv.y));
  vLocalDir = localDir;
  vWorldNormal = worldDir;
  vWorldPosRtc = posRtc;
}`;

const TILE_PATCH_FS = `#version 300 es
precision highp float;
in vec2 vTexUv;
in vec2 vNightUv;
in vec3 vLocalDir;
in vec3 vWorldNormal;
in vec3 vWorldPosRtc;
uniform sampler2D uTileTex;
uniform sampler2D uNightTex;
uniform int uHasNightTex;
uniform vec3 uSunDir;
uniform int uBodyMode; // 0=earth-dark, 1=earth-light, 2=earth-sat, 3=moon, 4=mars
uniform int uSubsolarEnabled;
uniform int uSubsolarYearBand;
${SURFACE_CUTOUT_GLSL}
out vec4 fragColor;

float orenNayarDiffuse(vec3 n, vec3 l, vec3 v, float sigma) {
  float ndotl = max(0.0, dot(n, l));
  float ndotv = max(0.0, dot(n, v));
  if (ndotl <= 0.0) return 0.0;
  float s2 = sigma * sigma;
  float A = 1.0 - 0.5 * (s2 / (s2 + 0.33));
  float B = 0.45 * (s2 / (s2 + 0.09));
  float thetaI = acos(clamp(ndotl, 0.0, 1.0));
  float thetaR = acos(clamp(ndotv, 0.0, 1.0));
  float alpha = max(thetaI, thetaR);
  float beta = min(min(thetaI, thetaR), 1.46);
  vec3 lPerp = l - n * ndotl;
  vec3 vPerp = v - n * ndotv;
  float lLen = length(lPerp);
  float vLen = length(vPerp);
  float cosPhi = (lLen > 1e-4 && vLen > 1e-4) ? dot(lPerp, vPerp) / (lLen * vLen) : 0.0;
  float sinAlpha = sin(alpha);
  float tanBeta = sin(beta) / max(cos(beta), 0.11);
  return ndotl * (A + B * max(0.0, cosPhi) * sinAlpha * tanBeta);
}

vec3 applySubsolarYearBand(vec3 col, vec3 localDir) {
  if (uSubsolarYearBand != 1) return col;
  float sinLat = clamp(localDir.z, -1.0, 1.0);
  float absLat = abs(degrees(asin(sinLat)));
  // Exact physical subsolar dwell density d(phi) = 1 / sqrt(max(0.012, sin^2(eps) - sin^2(phi))) for |phi| <= 23.439 deg
  const float sinEps = 0.397777;
  float insideTropic = 1.0 - smoothstep(23.15, 24.15, absLat);
  if (insideTropic <= 0.001) return col;
  float rawDensity = 1.0 / sqrt(max(0.012, sinEps * sinEps - sinLat * sinLat));
  float normDwell = clamp((rawDensity - 2.514) / (9.129 - 2.514), 0.0, 1.0);
  // Subtle translucent golden heatmap (~0.11 at equator -> ~0.33 along Tropic solstice dwell peaks)
  float bandAlpha = mix(0.11, 0.33, pow(normDwell, 0.85)) * insideTropic;
  float tropicLine = exp(-pow((absLat - 23.44) / 0.36, 2.0));
  float eqLine = exp(-pow(absLat / 0.24, 2.0)) * 0.06;
  vec3 bandCol = mix(vec3(0.98, 0.72, 0.22), vec3(1.0, 0.88, 0.44), normDwell);
  col = mix(col, mix(col * 1.18, bandCol, 0.56), bandAlpha);
  col += vec3(1.0, 0.86, 0.40) * (tropicLine * 0.28 + eqLine);
  return col;
}

vec3 applySubsolarSpotlight(vec3 col, float ndotl) {
  if (uSubsolarEnabled != 1) return col;
  float ang = acos(clamp(ndotl, -1.0, 1.0));
  float corePool = exp(-pow(ang / 0.11, 2.0));
  float penumbra = smoothstep(0.19, 0.03, ang);
  float innerRing = exp(-pow((ang - 0.022) / 0.0036, 2.0));
  float outerRing = exp(-pow((ang - 0.092) / 0.0050, 2.0));
  float zenithDot = exp(-pow(ang / 0.0085, 2.0));
  col *= (1.0 + 0.28 * corePool + 0.10 * penumbra);
  col += vec3(1.0, 0.85, 0.46) * (0.24 * corePool + 0.08 * penumbra);
  col += vec3(1.0, 0.94, 0.70) * (0.58 * innerRing + 0.34 * outerRing + 0.46 * zenithDot);
  return col;
}

void main() {
  vec3 localDir = normalize(vLocalDir);
  if (uBodyMode <= 2 && isSurfaceCutOut(localDir)) {
    discard;
  }
  float surfAlpha = uBodyMode <= 2 ? clamp(uSurfaceOpacity, 0.0, 1.0) : 1.0;
  if (surfAlpha <= 0.002) discard;
  vec4 texel = texture(uTileTex, vTexUv);
  vec3 n = normalize(vWorldNormal);
  vec3 v = normalize(-vWorldPosRtc);
  float ndotl = dot(n, uSunDir);
  float ndotv = max(0.0, dot(n, v));

  if (uBodyMode == 0) {
    // Earth Dark Matter: crisp map legibility + subtle sunlit day glow & atmospheric limb
    float dayMix = smoothstep(-0.18, 0.25, ndotl);
    vec3 col = texel.rgb * (0.68 + 0.42 * dayMix);
    float twilight = exp(-pow((ndotl - 0.01) * 7.5, 2.0));
    col += vec3(0.03, 0.07, 0.14) * dayMix + vec3(0.14, 0.07, 0.03) * twilight * 0.40;
    float fresnel = pow(1.0 - ndotv, 3.6);
    col += vec3(0.20, 0.56, 0.94) * fresnel * (0.06 + 0.46 * dayMix);
    col = applySubsolarYearBand(col, localDir);
    col = applySubsolarSpotlight(col, ndotl);
    fragColor = vec4(col, surfAlpha);
    return;
  }

  if (uBodyMode == 1) {
    // Earth Light Positron: crisp bright map + gentle solar shading
    float dayMix = smoothstep(-0.22, 0.28, ndotl);
    vec3 col = texel.rgb * (0.54 + 0.46 * dayMix);
    float fresnel = pow(1.0 - ndotv, 3.8);
    col += vec3(0.24, 0.58, 0.96) * fresnel * (0.04 + 0.24 * dayMix);
    col = applySubsolarYearBand(col, localDir);
    col = applySubsolarSpotlight(col, ndotl);
    fragColor = vec4(col, surfAlpha);
    return;
  }

  if (uBodyMode == 2) {
    // Earth Satellite True Color: ISS/Himawari-9 solar lighting + REAL NASA VIIRS Black Marble night city lights + broad GGX ocean glint
    float diffuse = max(0.0, ndotl);
    float dayFactor = smoothstep(-0.15, 0.14, ndotl);
    float nightMask = smoothstep(0.06, -0.14, ndotl);
    // Razor-thin grazing atmospheric sunset band so arid deserts (Arabia/Sahara/Outback) keep natural sand/ochre
    float twilight = exp(-pow((ndotl + 0.01) * 14.0, 2.0));
    float lum = dot(texel.rgb, vec3(0.299, 0.587, 0.114));

    // Clean chrominance water mask (suppressed cleanly over bright clouds, desert & vegetation)
    float blueOverRed = smoothstep(0.012, 0.085, texel.b - texel.r);
    float blueOverGreen = smoothstep(-0.008, 0.055, texel.b - texel.g * 0.92);
    float cloudSuppress = smoothstep(0.43, 0.28, lum);
    float landSuppress = smoothstep(0.07, -0.015, texel.g - texel.b);
    float oceanMask = clamp(blueOverRed * blueOverGreen * cloudSuppress * landSuppress, 0.0, 1.0);

    // Natural pitch-blue orbital night hemisphere + sunlit true-color day hemisphere
    vec3 nightBase = texel.rgb * vec3(0.044, 0.056, 0.086);
    vec3 sunLit = texel.rgb * (0.10 * dayFactor + 0.98 * pow(diffuse, 0.78));
    vec3 col = mix(nightBase, sunLit, dayFactor);

    // NASA VIIRS nighttime urban illumination smoothly blended onto Earth's dark hemisphere (0 on sunlit side)
    if (uHasNightTex == 1 && nightMask > 0.001) {
      vec4 nightTexel = texture(uNightTex, vNightUv);
      vec3 nightRgb = nightTexel.rgb * nightTexel.a;
      float cityLum = max(nightRgb.r, max(nightRgb.g, nightRgb.b));
      // Separate true bright urban lights (> 0.30) from faint moonlit desert albedo in VIIRS composite so deserts stay dark midnight
      float cityCore = smoothstep(0.30, 0.60, cityLum);
      float cityHalo = smoothstep(0.20, 0.46, cityLum) * 0.34;
      float cityStrength = clamp(cityCore + cityHalo, 0.0, 1.0);
      vec3 warmGold = mix(vec3(1.0, 0.58, 0.16), vec3(1.0, 0.91, 0.66), smoothstep(0.42, 0.90, cityLum));
      vec3 cityGlow = warmGold * pow(max(0.0, (cityLum - 0.19) / 0.81), 0.92) * cityStrength * 1.65;
      vec3 moonlitRelief = nightRgb * vec3(0.06, 0.075, 0.10);
      col += (moonlitRelief + cityGlow) * nightMask;
    }

    // Subtle razor-thin sunset/sunrise atmospheric terminator glow (non-burnt!)
    vec3 sunsetLight = vec3(0.96, 0.52, 0.24) * twilight * 0.18;
    col += texel.rgb * sunsetLight + vec3(0.08, 0.036, 0.014) * twilight * 0.18;

    // Realistic broad GGX rough-ocean sun glint (roughness ~ 0.34, silky water reflection <= 0.26 max, ZERO billiard-ball dot!)
    if (oceanMask > 0.01 && ndotl > -0.01) {
      vec3 h = normalize(uSunDir + v);
      float ndoth = max(0.0, dot(n, h));
      float a = 0.34;
      float a2 = a * a;
      float dDenom = ndoth * ndoth * (a2 - 1.0) + 1.0;
      float ggxLobe = pow(a2 / max(1e-4, dDenom), 2.0);
      float fresnelWater = 0.04 + 0.96 * pow(1.0 - max(0.0, dot(v, h)), 5.0);
      float sunGate = smoothstep(-0.01, 0.24, ndotl);
      float glintStrength = min(0.26, ggxLobe * (0.18 + 0.14 * fresnelWater) * sunGate);
      vec3 glintTint = mix(vec3(1.0, 0.84, 0.64), vec3(1.0, 0.96, 0.88), smoothstep(0.05, 0.38, ndotl));
      col += glintTint * oceanMask * glintStrength;
    }

    // Subtle orbital aerial perspective (blue Rayleigh veil on sunlit limb, fading cleanly to 0 on night limb)
    float limbAir = pow(1.0 - ndotv, 2.85);
    float limbEdge = pow(1.0 - ndotv, 5.2);
    vec3 rayleighVeil = mix(vec3(0.22, 0.54, 0.96), vec3(0.56, 0.80, 1.0), limbEdge);
    vec3 atmoTint = mix(rayleighVeil, vec3(0.98, 0.54, 0.26), twilight * 0.30);
    float veilStrength = clamp(limbAir * (0.44 * dayFactor + 0.10 * twilight), 0.0, 0.58);
    col = mix(col, atmoTint * (0.38 + 0.48 * diffuse + 0.16 * twilight), veilStrength);

    col = applySubsolarYearBand(col, localDir);
    col = applySubsolarSpotlight(col, ndotl);
    fragColor = vec4(col, surfAlpha);
    return;
  }

  if (uBodyMode == 3) {
    // Moon NASA LRO WAC: Oren-Nayar rough regolith (sigma=0.85) + crisp crater shadow terminator + subtle blue-grey earthshine
    float onDiff = orenNayarDiffuse(n, uSunDir, v, 0.85);
    float crispTerm = smoothstep(-0.035, 0.045, ndotl);
    vec3 litCol = texel.rgb * (1.20 * onDiff * crispTerm);
    vec3 earthshine = texel.rgb * vec3(0.048, 0.055, 0.068);
    fragColor = vec4(litCol + earthshine, 1.0);
    return;
  }

  // Mars NASA Viking/MOLA: Oren-Nayar dusty terrain (sigma=0.68) + warm butterscotch-peach Rayleigh horizon limb haze
  float onDiff = orenNayarDiffuse(n, uSunDir, v, 0.68);
  float dayMask = smoothstep(-0.16, 0.18, ndotl);
  float dusk = exp(-pow((ndotl + 0.02) / 0.14, 2.0));
  vec3 col = texel.rgb * (0.058 + 1.08 * onDiff) + texel.rgb * vec3(0.24, 0.12, 0.05) * dusk * 0.26;
  float fresnel = pow(1.0 - ndotv, 3.1);
  vec3 marsHaze = mix(vec3(0.92, 0.58, 0.36), vec3(0.98, 0.72, 0.48), pow(1.0 - ndotv, 5.0));
  float hazeMix = clamp(fresnel * (0.40 * dayMask + 0.20 * dusk), 0.0, 0.56);
  col = mix(col, marsHaze * (0.36 + 0.54 * dayMask + 0.20 * dusk), hazeMix);
  fragColor = vec4(col, 1.0);
}`;

const ATMO_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aLocalPos;
uniform mat4 uViewProj;
uniform vec3 uCenterRtc;
uniform float uOuterRadiusKm;
out vec3 vNormal;
out vec3 vPosRtc;
void main() {
  vec3 n = normalize(aLocalPos);
  vec3 posRtc = uCenterRtc + n * uOuterRadiusKm;
  gl_Position = uViewProj * vec4(posRtc, 1.0);
  vNormal = n;
  vPosRtc = posRtc;
}`;

const ATMO_FS = `#version 300 es
precision highp float;
in vec3 vNormal;
in vec3 vPosRtc;
uniform vec3 uCenterRtc;
uniform float uPlanetRadiusKm;
uniform float uOuterRadiusKm;
uniform vec3 uSunDir;
uniform vec3 uAtmoColor;
uniform float uIntensity;
uniform int uAtmoMode; // 0=Earth Rayleigh+Mie, 1=Mars dusty peach, 2=Venus/Titan haze
out vec4 fragColor;
void main() {
  // Analytic ray-sphere closest approach height h in [0..1] across outer atmosphere envelope:
  // Maximum density right at planetary surface limb (h=0), fading smoothly to alpha=0.0 BEFORE h=1 (ZERO hard outer circle cutoff!)
  vec3 rayDir = normalize(vPosRtc);
  float tClosest = max(0.0, dot(uCenterRtc, rayDir));
  vec3 closestFromCenter = rayDir * tClosest - uCenterRtc;
  float rClosest = length(closestFromCenter);
  float atmoThickness = max(1.0, uOuterRadiusKm - uPlanetRadiusKm);
  float h = clamp((rClosest - uPlanetRadiusKm) / atmoThickness, 0.0, 1.0);

  // Smooth zero-boundary window guarantees alpha reaches exact 0.0 well inside the geometric sphere silhouette
  float outerFade = smoothstep(1.0, 0.72, h);
  if (outerFade <= 0.001) discard;

  vec3 limbDir = rClosest > 1e-3 ? closestFromCenter / rClosest : normalize(vNormal);
  float ndotl = dot(limbDir, uSunDir);

  // Multi-layer atmospheric optical depth (dense lower troposphere + tenuous upper Rayleigh stratosphere)
  float lowDensity = exp(-h * 8.4);
  float highDensity = exp(-h * 3.5);
  float opticalDepth = (lowDensity * 0.68 + highDensity * 0.42) * outerFade;

  if (uAtmoMode == 0) {
    // Earth: radiant cobalt-to-sky-blue sunlit limb + crisp warm sunset crescent + strict 0.0 pitch-dark night limb (ndotl < -0.22)
    float nightCutoff = smoothstep(-0.22, -0.10, ndotl);
    if (nightCutoff <= 0.001) discard;
    float dayFactor = smoothstep(-0.18, 0.22, ndotl) * nightCutoff;
    float twilight = exp(-pow((ndotl + 0.01) * 10.5, 2.0)) * nightCutoff;
    float miePhase = 0.58 + 0.42 * pow(max(0.0, dot(rayDir, uSunDir) * 0.5 + 0.5), 4.0);

    vec3 lowSkyCol = vec3(0.54, 0.82, 1.0);
    vec3 highRayleighCol = vec3(0.10, 0.34, 0.88);
    vec3 dayRadiance = (lowSkyCol * lowDensity * 0.60 + highRayleighCol * highDensity * 0.48) * dayFactor * outerFade;

    vec3 sunsetCol = mix(vec3(0.96, 0.42, 0.14), vec3(1.0, 0.70, 0.30), lowDensity);
    vec3 twilightRadiance = sunsetCol * (lowDensity * 0.66 + highDensity * 0.14) * outerFade * twilight * miePhase * 0.64;

    vec3 radiance = (dayRadiance + twilightRadiance) * uIntensity;
    if (dot(radiance, radiance) <= 1e-6) discard;
    fragColor = vec4(radiance, 1.0);
    return;
  }

  if (uAtmoMode == 1) {
    // Mars: delicate warm butterscotch-peach Rayleigh/dust horizon limb haze, stronger along Martian dusk
    float dayFactor = smoothstep(-0.20, 0.24, ndotl);
    float dusk = exp(-pow((ndotl + 0.01) / 0.14, 2.0));
    vec3 lowPeach = vec3(0.96, 0.68, 0.46);
    vec3 highDust = vec3(0.76, 0.38, 0.20);
    vec3 marsRadiance = (lowPeach * lowDensity * 0.58 + highDust * highDensity * 0.42) * outerFade * (dayFactor * 0.84 + dusk * 0.52) * uIntensity;
    if (dot(marsRadiance, marsRadiance) <= 1e-6) discard;
    fragColor = vec4(marsRadiance, 1.0);
    return;
  }

  // Venus / Titan golden-amber hazy limb
  float dayFactor = smoothstep(-0.22, 0.28, ndotl);
  vec3 radiance = uAtmoColor * opticalDepth * dayFactor * uIntensity;
  if (dot(radiance, radiance) <= 1e-6) discard;
  fragColor = vec4(radiance, 1.0);
}`;

const CLOUD_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aLocalPos;
uniform mat4 uViewProj;
uniform vec3 uCenterRtc;
uniform float uCloudRadiusKm;
uniform vec3 uEast0;
uniform vec3 uEast90;
uniform vec3 uPole;
out vec3 vLocalDir;
out vec3 vWorldNormal;
out vec3 vWorldPosRtc;
void main() {
  vec3 localDir = normalize(aLocalPos);
  vec3 worldDir = normalize(uEast0 * localDir.x + uEast90 * localDir.y + uPole * localDir.z);
  vec3 posRtc = uCenterRtc + worldDir * uCloudRadiusKm;
  gl_Position = uViewProj * vec4(posRtc, 1.0);
  vLocalDir = localDir;
  vWorldNormal = worldDir;
  vWorldPosRtc = posRtc;
}`;

const CLOUD_FS = `#version 300 es
precision highp float;
in vec3 vLocalDir;
in vec3 vWorldNormal;
in vec3 vWorldPosRtc;
uniform vec3 uSunDir;
uniform float uCloudDrift;
uniform float uCloudOpacity;
out vec4 fragColor;

float hash31c(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.x + p.y) * p.z);
}

float noise3c(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float n000 = hash31c(i + vec3(0.0, 0.0, 0.0));
  float n100 = hash31c(i + vec3(1.0, 0.0, 0.0));
  float n010 = hash31c(i + vec3(0.0, 1.0, 0.0));
  float n110 = hash31c(i + vec3(1.0, 1.0, 0.0));
  float n001 = hash31c(i + vec3(0.0, 0.0, 1.0));
  float n101 = hash31c(i + vec3(1.0, 0.0, 1.0));
  float n011 = hash31c(i + vec3(0.0, 1.0, 1.0));
  float n111 = hash31c(i + vec3(1.0, 1.0, 1.0));
  float nx00 = mix(n000, n100, f.x);
  float nx10 = mix(n010, n110, f.x);
  float nx01 = mix(n001, n101, f.x);
  float nx11 = mix(n011, n111, f.x);
  float nxy0 = mix(nx00, nx10, f.y);
  float nxy1 = mix(nx01, nx11, f.y);
  return mix(nxy0, nxy1, f.z);
}

float fbm4c(vec3 p) {
  float acc = 0.0;
  float amp = 0.52;
  for (int i = 0; i < 4; i++) {
    acc += amp * noise3c(p);
    p = p * 2.08 + vec3(7.3, -5.1, 11.7);
    amp *= 0.48;
  }
  return acc;
}

float sampleCloudDensity(vec3 p) {
  // Subtle synoptic meteorological swirling & trade-wind stretching (ITCZ + mid-latitude cyclone tracks + clear desert belts)
  float absLat = abs(asin(clamp(p.z, -1.0, 1.0)));
  vec3 flow = vec3(
    fbm4c(p * 2.4 + vec3(1.7, -3.2, 0.8)) - 0.5,
    fbm4c(p * 2.4 + vec3(-4.1, 2.3, 5.4)) - 0.5,
    fbm4c(p * 2.4 + vec3(2.9, 4.7, -2.6)) - 0.5
  );
  vec3 warped = p + flow * 0.42;
  float synoptic = fbm4c(vec3(warped.x * 3.1, warped.y * 3.1, warped.z * 4.4));
  float fineWisps = fbm4c(warped * 8.6 + vec3(-2.1, 6.4, 3.3));
  // Natural clear-sky bias in subtropical high-pressure belts (~22-32 deg), richer mid-lat storm tracks & ITCZ
  float itcz = exp(-pow(absLat / 0.18, 2.0)) * 0.09;
  float stormTrack = exp(-pow((absLat - 0.86) / 0.28, 2.0)) * 0.11;
  float subtropicClear = exp(-pow((absLat - 0.44) / 0.18, 2.0)) * 0.08;
  float raw = synoptic * 0.72 + fineWisps * 0.28 + itcz + stormTrack - subtropicClear;
  return smoothstep(0.51, 0.80, raw);
}

void main() {
  if (uCloudOpacity <= 0.002) discard;
  vec3 n = normalize(vWorldNormal);
  vec3 v = normalize(-vWorldPosRtc);
  float ndotl = dot(n, uSunDir);
  // Keep night hemisphere unobstructed so NASA Black Marble city lights shine crisply through
  float dayGate = smoothstep(-0.14, 0.14, ndotl);
  if (dayGate <= 0.002) discard;

  // Gently rotate cloud field in body-fixed longitude for live atmospheric trade-wind drift
  float cD = cos(uCloudDrift);
  float sD = sin(uCloudDrift);
  vec3 pLoc = normalize(vLocalDir);
  vec3 pRot = vec3(pLoc.x * cD - pLoc.y * sD, pLoc.x * sD + pLoc.y * cD, pLoc.z);

  float cloud = sampleCloudDensity(pRot);
  // Subtle directional cloud-top self-shadowing + soft ground-shadow veil tint
  float cloudShifted = sampleCloudDensity(normalize(pRot + vec3(0.012, -0.008, 0.006)));
  float shadowMask = clamp((cloudShifted - cloud) * 1.4, 0.0, 0.35);

  if (cloud <= 0.015 && shadowMask <= 0.02) discard;

  float diffuse = max(0.0, ndotl);
  float twilight = exp(-pow((ndotl + 0.01) * 13.0, 2.0));
  float limbFade = smoothstep(0.02, 0.20, max(0.0, dot(n, v)));

  vec3 cloudBaseCol = mix(vec3(0.76, 0.82, 0.90), vec3(0.98, 0.99, 1.0), pow(diffuse, 0.62));
  cloudBaseCol = mix(cloudBaseCol, vec3(1.0, 0.76, 0.56), twilight * 0.38);
  vec3 shadowCol = vec3(0.06, 0.10, 0.16);

  vec3 outCol = mix(shadowCol, cloudBaseCol, smoothstep(0.02, 0.18, cloud));
  float alpha = clamp((cloud * 0.44 + shadowMask * 0.12) * dayGate * limbFade * uCloudOpacity, 0.0, 0.52);
  if (alpha <= 0.004) discard;
  fragColor = vec4(outCol, alpha);
}`;

const RING_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aRingCoord; // (cos(a), sin(a)), radius in aRingT
layout(location = 1) in float aRingT;
uniform mat4 uViewProj;
uniform vec3 uCenterRtc;
uniform float uInnerKm;
uniform float uOuterKm;
uniform vec3 uEast0;
uniform vec3 uEast90;
out float vRingT;
out vec3 vOffsetWorld;
void main() {
  float r = mix(uInnerKm, uOuterKm, aRingT);
  vec3 offset = (uEast0 * aRingCoord.x + uEast90 * aRingCoord.y) * r;
  gl_Position = uViewProj * vec4(uCenterRtc + offset, 1.0);
  vRingT = aRingT;
  vOffsetWorld = offset;
}`;

const RING_FS = `#version 300 es
precision highp float;
in float vRingT;
in vec3 vOffsetWorld;
uniform vec3 uSunDir;
uniform float uPlanetRadiusKm;
uniform int uIsSaturn;
out vec4 fragColor;
void main() {
  // Analytic cylindrical planet shadow cast across rings away from Sun
  float projAlongSun = dot(vOffsetWorld, uSunDir);
  float shadow = 1.0;
  if (projAlongSun < 0.0) {
    vec3 perp = vOffsetWorld - uSunDir * projAlongSun;
    float dPerp = length(perp);
    shadow = smoothstep(uPlanetRadiusKm * 0.96, uPlanetRadiusKm * 1.04, dPerp);
  }
  if (uIsSaturn == 1) {
    // Anti-aliased C ring (0..0.24), B ring (0.26..0.64), soft Cassini Division (0.645..0.725), A ring (0.73..1.0)
    float fw = max(0.001, fwidth(vRingT));
    float cassiniGap =
      smoothstep(0.645 - fw, 0.652 + fw, vRingT) * (1.0 - smoothstep(0.718 - fw, 0.725 + fw, vRingT));
    float ringPresence = 1.0 - cassiniGap;
    if (ringPresence <= 0.01) {
      discard;
    }
    // Damp fine high-frequency ringlet ripples automatically at long distances so rings NEVER speckle/moire!
    float detailAa = smoothstep(0.045, 0.004, fw);
    float fine = 1.0 - 0.12 * detailAa + 0.12 * detailAa * sin(vRingT * 96.0) * cos(vRingT * 37.0);
    vec3 col = mix(
      vec3(0.70, 0.62, 0.48),
      vec3(0.93, 0.86, 0.70),
      smoothstep(0.22, 0.28, vRingT) * (1.0 - 0.35 * smoothstep(0.68, 0.76, vRingT))
    );
    float alpha = mix(0.30, 0.76, smoothstep(0.20, 0.30, vRingT));
    alpha = mix(alpha, 0.54, smoothstep(0.68, 0.76, vRingT)) * ringPresence;
    fragColor = vec4(col * fine * (0.20 + 0.80 * shadow), alpha);
  } else {
    fragColor = vec4(vec3(0.56, 0.86, 0.92) * (0.25 + 0.75 * shadow), 0.28);
  }
}`;

const CORONA_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aQuad;
uniform mat4 uViewProj;
uniform vec3 uCenterRtc;
uniform vec3 uRight;
uniform vec3 uUp;
uniform float uSizeKm;
out vec2 vUv;
void main() {
  vec3 posRtc = uCenterRtc + (uRight * aQuad.x + uUp * aQuad.y) * uSizeKm;
  gl_Position = uViewProj * vec4(posRtc, 1.0);
  vUv = aQuad;
}`;

const CORONA_FS = `#version 300 es
precision mediump float;
in vec2 vUv;
uniform float uPulse;
uniform float uTime;
uniform int uSunChannelId; // 0=off, 1=304A crimson-orange, 2=171A radiant gold, 3=195A warm amber-emerald
uniform float uObsFacing;  // 1.0 = Earth-facing GOES-19 side, 0.0 = unobserved far side
out vec4 fragColor;
void main() {
  float r = length(vUv);
  if (r > 1.0) discard;
  float ang = atan(vUv.y, vUv.x);
  // Multi-layer volumetric solar corona + subtle animated radial coronal streamers
  float innerCore = exp(-r * r * 20.0);
  float midCorona = exp(-r * 4.4) * (0.68 + 0.08 * uPulse);
  float outerHalo = pow(max(0.0, 1.0 - r), 3.6) * 0.46;
  float ray1 = 0.5 + 0.5 * sin(ang * 5.0 + uTime * 0.16 + r * 2.2);
  float ray2 = 0.5 + 0.5 * cos(ang * 8.0 - uTime * 0.11 - r * 1.5);
  float equatorial = 0.62 + 0.38 * cos(ang * 2.0 + 0.35);
  float streamers = (0.35 + 0.65 * ray1 * ray2) * equatorial * smoothstep(0.10, 0.32, r) * pow(max(0.0, 1.0 - r), 2.3) * 0.44;
  float edgeZero = smoothstep(1.0, 0.78, r);
  float intensity = (innerCore * 0.85 + midCorona * 0.56 + outerHalo * 0.65 + streamers * 0.85) * edgeZero;

  vec3 neutralOuter = vec3(0.76, 0.34, 0.08);
  vec3 neutralMid = vec3(0.92, 0.68, 0.36);
  vec3 neutralCore = vec3(0.96, 0.88, 0.70);

  vec3 outerTint = vec3(0.96, 0.42, 0.08);
  vec3 midTint = vec3(1.0, 0.86, 0.52);
  vec3 coreTint = vec3(1.0, 0.98, 0.88);
  if (uSunChannelId == 1) {
    // 304 A fiery crimson-orange
    outerTint = vec3(0.94, 0.18, 0.04);
    midTint = vec3(1.0, 0.52, 0.14);
    coreTint = vec3(1.0, 0.84, 0.52);
  } else if (uSunChannelId == 2) {
    // 171 A radiant gold
    outerTint = vec3(0.90, 0.54, 0.06);
    midTint = vec3(1.0, 0.88, 0.38);
    coreTint = vec3(1.0, 0.98, 0.80);
  } else if (uSunChannelId == 3) {
    // 195 A warm copper-amber corona (matches NOAA GOES-19 SUVI 195 A composite colormap)
    outerTint = vec3(0.76, 0.40, 0.10);
    midTint = vec3(0.96, 0.68, 0.28);
    coreTint = vec3(1.0, 0.90, 0.66);
  }

  if (uSunChannelId > 0) {
    float obsT = clamp(uObsFacing, 0.0, 1.0);
    outerTint = mix(neutralOuter, outerTint, obsT);
    midTint = mix(neutralMid, midTint, obsT);
    coreTint = mix(neutralCore, coreTint, obsT);
    intensity *= mix(0.66, 1.0, obsT);
  }

  vec3 col = mix(outerTint, midTint, clamp(midCorona + streamers, 0.0, 1.0));
  col = mix(col, coreTint, clamp(innerCore * 1.35, 0.0, 1.0));
  fragColor = vec4(col, clamp(intensity, 0.0, 1.0));
}`;

const SUN_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aLocalPos;
uniform mat4 uViewProj;
uniform vec3 uCenterRtc;
uniform float uRadiusKm;
uniform vec3 uEast0;
uniform vec3 uEast90;
uniform vec3 uPole;
out vec3 vLocal;
out vec3 vWorldNormal;
out vec3 vWorldPosRtc;
void main() {
  vec3 worldDir = normalize(uEast0 * aLocalPos.x + uEast90 * aLocalPos.y + uPole * aLocalPos.z);
  vec3 posRtc = uCenterRtc + worldDir * uRadiusKm;
  gl_Position = uViewProj * vec4(posRtc, 1.0);
  vLocal = aLocalPos;
  vWorldNormal = worldDir;
  vWorldPosRtc = posRtc;
}`;

const SUN_FS = `#version 300 es
precision highp float;
in vec3 vLocal;
in vec3 vWorldNormal;
in vec3 vWorldPosRtc;
uniform sampler2D uSunTexA;
uniform sampler2D uSunTexB;
uniform float uSunFrameBlend;
uniform int uLiveSunEnabled;
uniform int uSunChannelId; // 0=off, 1=304A, 2=171A, 3=195A
uniform float uDiskRadiusCropped;
uniform vec3 uSunObsDir;
uniform vec3 uSunObsRight;
uniform vec3 uSunObsNorth;
uniform vec3 uSolarPole;
uniform float uTime;
out vec4 fragColor;

void main() {
  vec3 n = normalize(vWorldNormal);
  vec3 v = normalize(-vWorldPosRtc);
  float ndotv = clamp(dot(n, v), 0.0, 1.0);

  // Heliographic 3D frame anchored to the Sun's true 7.25 deg rotational pole & Earth central meridian
  vec3 sPole = normalize(uSolarPole);
  vec3 sEqXRaw = uSunObsDir - sPole * dot(uSunObsDir, sPole);
  vec3 sEqX = length(sEqXRaw) > 1e-4 ? normalize(sEqXRaw) : normalize(uSunObsRight);
  vec3 sEqY = normalize(cross(sPole, sEqX));
  vec3 helioP = vec3(dot(n, sEqX), dot(n, sEqY), dot(n, sPole));

  // Organic 3D heliographic solar convection granulation (rotated multi-octave waves, zero plaid/pole pinching)
  vec3 gp = helioP;
  vec3 gw = vec3(
    sin(dot(gp, vec3(7.3, 11.1, -5.9)) + uTime * 0.14),
    cos(dot(gp, vec3(-9.7, 6.4, 10.3)) - uTime * 0.12),
    sin(dot(gp, vec3(6.1, -10.8, 8.7)) + uTime * 0.10)
  );
  vec3 q = gp + gw * 0.11;
  float g1 = sin(dot(q, vec3(14.2, -11.6, 8.9)) + uTime * 0.22) * cos(dot(q, vec3(9.4, 15.1, -10.7)) - uTime * 0.18);
  float g2 = sin(dot(q, vec3(-24.5, 19.3, 21.8)) + uTime * 0.32) * cos(dot(q, vec3(18.7, 26.2, 14.9)) - uTime * 0.26);
  float g3 = sin(dot(q, vec3(41.0, -33.0, 29.0)) + uTime * 0.42) * 0.5 + cos(dot(q, vec3(-29.0, -37.0, 44.0)) - uTime * 0.36) * 0.5;
  float gran = clamp(0.52 + 0.25 * g1 + 0.15 * g2 + 0.08 * g3, 0.0, 1.0);

  if (uLiveSunEnabled == 0) {
    float limb = pow(ndotv, 0.45);
    vec3 limbCol = vec3(0.90, 0.28, 0.04);
    vec3 midCol = vec3(1.0, 0.74, 0.26);
    vec3 coreCol = vec3(1.0, 0.98, 0.86);
    vec3 col = mix(limbCol, midCol, smoothstep(0.0, 0.55, limb));
    col = mix(col, coreCol, smoothstep(0.45, 1.0, limb * 0.86 + gran * 0.24));
    fragColor = vec4(col, 1.0);
    return;
  }

  // Heliocentric Earth-locked GOES-19 SUVI projection: ONLY the Earth-facing hemisphere (obsFront > 0)
  // is physically observed by geostationary GOES-19; flares remain pinned in 3D space as camera orbits.
  float obsFront = dot(n, uSunObsDir);
  vec2 diskCoord = vec2(dot(n, uSunObsRight), dot(n, uSunObsNorth));
  float r2 = dot(diskCoord, diskCoord);
  if (r2 > 1.0) {
    diskCoord *= inversesqrt(r2);
  }
  vec2 mapped = diskCoord * 0.992;
  vec2 sunUv = vec2(0.5 + mapped.x * uDiskRadiusCropped, 0.5 - mapped.y * uDiskRadiusCropped);

  // Sample outside non-uniform branch for clean mipmap derivatives; strictly masked to zero for obsFront <= 0
  vec3 texA = texture(uSunTexA, sunUv).rgb;
  vec3 texB = texture(uSunTexB, sunUv).rgb;
  float blendT = smoothstep(0.0, 1.0, clamp(uSunFrameBlend, 0.0, 1.0));
  vec3 liveCol = mix(texA, texB, blendT);

  // Wavelength-matched EUV chromosphere palette for Earth-facing limb sheen
  vec3 chanEdgeCol = vec3(0.96, 0.30, 0.05);
  vec3 chanHotCol = vec3(1.00, 0.74, 0.28);
  if (uSunChannelId == 2) {
    chanEdgeCol = vec3(0.92, 0.58, 0.08);
    chanHotCol = vec3(1.00, 0.92, 0.50);
  } else if (uSunChannelId == 3) {
    chanEdgeCol = vec3(0.78, 0.44, 0.14);
    chanHotCol = vec3(0.98, 0.80, 0.44);
  }

  float limbBright = pow(1.0 - ndotv, 2.2) * (0.18 + 0.10 * gran);
  vec3 observedCol = liveCol * (0.95 + 0.13 * pow(ndotv, 0.35)) + chanHotCol * limbBright * 0.38;
  float luma = dot(liveCol, vec3(0.299, 0.587, 0.114));
  float darkLimbGuard = (1.0 - smoothstep(0.04, 0.20, obsFront)) * (1.0 - smoothstep(0.06, 0.22, luma));
  vec3 chromoRim = mix(chanEdgeCol * 0.85, chanHotCol, clamp(0.30 + 0.65 * gran, 0.0, 1.0));
  observedCol = mix(observedCol, chromoRim, clamp(darkLimbGuard * 0.75, 0.0, 0.82));

  // Honest, clearly distinct UNOBSERVED FAR-SIDE photosphere (obsFront <= 0.0 — zero GOES-19 duplication!)
  // Calm, subdued glowing quiet-Sun amber photosphere + subtle anti-aliased 30 deg heliographic graticule.
  float farLimb = pow(ndotv, 0.52);
  vec3 farDeep = vec3(0.24, 0.105, 0.042);
  vec3 farMid = vec3(0.46, 0.22, 0.082);
  vec3 farWarm = vec3(0.66, 0.34, 0.13);
  vec3 farSideCol = mix(farDeep, farMid, clamp(0.26 + 0.74 * gran, 0.0, 1.0));
  farSideCol = mix(farSideCol, farWarm, smoothstep(0.32, 1.0, farLimb * 0.78 + gran * 0.28) * 0.62);
  // Warm luminous stellar silhouette rim so the star still glows unmistakably like a star at 20 AU overview
  farSideCol += vec3(0.56, 0.27, 0.09) * pow(1.0 - ndotv, 2.5) * 0.52;

  // Seamless branch-cut-free 30 deg Stonyhurst heliographic graticule ONLY on unobserved far side
  float hLat = asin(clamp(helioP.z, -1.0, 1.0));
  float hLon = atan(helioP.y, helioP.x);
  float sLat = sin(hLat * 6.0);
  float sLon = sin(hLon * 6.0);
  float fwLat = max(fwidth(sLat), 0.004);
  float fwLon = max(fwidth(sLon), 0.004);
  float latLine = 1.0 - smoothstep(0.0, fwLat * 1.35, abs(sLat));
  float lonLine = (1.0 - smoothstep(0.0, fwLon * 1.35, abs(sLon))) * smoothstep(0.18, 0.34, cos(hLat));
  float farGridMask = smoothstep(-0.02, -0.14, obsFront) * smoothstep(0.08, 0.32, ndotv);
  float gridLine = max(latLine, lonLine) * farGridMask;
  farSideCol = mix(farSideCol, vec3(0.84, 0.66, 0.44), gridLine * 0.22);

  // Strict Earth-limb boundary: obsMask === 0.0 everywhere on obsFront <= 0.0 (zero far-side telemetry bleed)
  float obsMask = smoothstep(0.0, 0.09, obsFront);
  vec3 finalCol = mix(farSideCol, observedCol, obsMask);

  // Clean Earth-limb transition:
  // - Viewed from Earth side (grazing silhouette at obsFront > 0, ndotv ~ 0): glowing chromospheric rim
  // - Viewed obliquely / quadrature (obsFront ~ 0, ndotv > 0.2): crisp subtle GOES-19 observation horizon line
  float limbBand = exp(-obsFront * obsFront * 520.0);
  float earthSilhouetteMask = (1.0 - smoothstep(0.0, 0.18, ndotv)) * smoothstep(0.0, 0.06, obsFront);
  finalCol = mix(finalCol, chromoRim, earthSilhouetteMask * 0.72);
  float horizonRing = limbBand * smoothstep(0.14, 0.42, ndotv);
  finalCol += mix(chanHotCol, vec3(0.95, 0.88, 0.76), 0.55) * horizonRing * 0.26;

  fragColor = vec4(clamp(finalCol, 0.0, 1.0), 1.0);
}`;

const TERRAIN_PATCH_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aLocalDir;
layout(location = 1) in float aElevKm;
layout(location = 2) in vec3 aLocalNormal;
layout(location = 3) in vec2 aGridUv;
uniform mat4 uViewProj;
uniform vec3 uCenterRtc;
uniform float uRadiusKm;
uniform float uPatchLiftKm;
uniform vec3 uEast0;
uniform vec3 uEast90;
uniform vec3 uPole;
uniform vec4 uUvRect;
uniform vec4 uNightUvRect;
out vec2 vTexUv;
out vec2 vNightUv;
out vec3 vLocalDir;
out vec3 vWorldNormal;
out vec3 vRadialDir;
out vec3 vWorldPosRtc;
out vec2 vLonLatRad;
void main() {
  vec3 localUnit = normalize(aLocalDir);
  vec3 worldDir = normalize(uEast0 * localUnit.x + uEast90 * localUnit.y + uPole * localUnit.z);
  vec3 worldNorm = normalize(uEast0 * aLocalNormal.x + uEast90 * aLocalNormal.y + uPole * aLocalNormal.z);
  vec3 posRtc = uCenterRtc + worldDir * (uRadiusKm + uPatchLiftKm + aElevKm);
  gl_Position = uViewProj * vec4(posRtc, 1.0);
  vTexUv = vec2(mix(uUvRect.x, uUvRect.z, aGridUv.x), mix(uUvRect.y, uUvRect.w, aGridUv.y));
  vNightUv = vec2(mix(uNightUvRect.x, uNightUvRect.z, aGridUv.x), mix(uNightUvRect.y, uNightUvRect.w, aGridUv.y));
  vLocalDir = localUnit;
  vWorldNormal = worldNorm;
  vRadialDir = worldDir;
  vWorldPosRtc = posRtc;
  vLonLatRad = vec2(atan(localUnit.y, localUnit.x), asin(clamp(localUnit.z, -1.0, 1.0)));
}`;

const TERRAIN_PATCH_FS = `#version 300 es
precision highp float;
in vec2 vTexUv;
in vec2 vNightUv;
in vec3 vLocalDir;
in vec3 vWorldNormal;
in vec3 vRadialDir;
in vec3 vWorldPosRtc;
in vec2 vLonLatRad;
uniform sampler2D uTileTex;
uniform sampler2D uNightTex;
uniform int uHasNightTex;
uniform vec3 uSunDir;
uniform int uBodyMode; // 0=earth-dark, 1=earth-light, 2=earth-sat, 5=custom-raster-overlay
uniform int uSubsolarEnabled;
uniform int uSubsolarYearBand;
uniform float uOpacity;
uniform int uUseClip;
uniform vec4 uClipBounds; // (westRad, southRad, eastRad, northRad)
${SURFACE_CUTOUT_GLSL}
out vec4 fragColor;

vec3 applyTerrainSubsolarYearBand(vec3 col, vec3 localDir) {
  if (uSubsolarYearBand != 1) return col;
  float sinLat = clamp(localDir.z, -1.0, 1.0);
  float absLat = abs(degrees(asin(sinLat)));
  const float sinEps = 0.397777;
  float insideTropic = 1.0 - smoothstep(23.15, 24.15, absLat);
  if (insideTropic <= 0.001) return col;
  float rawDensity = 1.0 / sqrt(max(0.012, sinEps * sinEps - sinLat * sinLat));
  float normDwell = clamp((rawDensity - 2.514) / (9.129 - 2.514), 0.0, 1.0);
  float bandAlpha = mix(0.11, 0.33, pow(normDwell, 0.85)) * insideTropic;
  float tropicLine = exp(-pow((absLat - 23.44) / 0.36, 2.0));
  float eqLine = exp(-pow(absLat / 0.24, 2.0)) * 0.06;
  vec3 bandCol = mix(vec3(0.98, 0.72, 0.22), vec3(1.0, 0.88, 0.44), normDwell);
  col = mix(col, mix(col * 1.18, bandCol, 0.56), bandAlpha);
  col += vec3(1.0, 0.86, 0.40) * (tropicLine * 0.28 + eqLine);
  return col;
}

vec3 applyTerrainSubsolarSpotlight(vec3 col, float solarNdotl) {
  if (uSubsolarEnabled != 1) return col;
  float ang = acos(clamp(solarNdotl, -1.0, 1.0));
  float corePool = exp(-pow(ang / 0.11, 2.0));
  float penumbra = smoothstep(0.19, 0.03, ang);
  float innerRing = exp(-pow((ang - 0.022) / 0.0036, 2.0));
  float outerRing = exp(-pow((ang - 0.092) / 0.0050, 2.0));
  float zenithDot = exp(-pow(ang / 0.0085, 2.0));
  col *= (1.0 + 0.28 * corePool + 0.10 * penumbra);
  col += vec3(1.0, 0.85, 0.46) * (0.24 * corePool + 0.08 * penumbra);
  col += vec3(1.0, 0.94, 0.70) * (0.58 * innerRing + 0.34 * outerRing + 0.46 * zenithDot);
  return col;
}

void main() {
  vec3 localDir = normalize(vLocalDir);
  if (isSurfaceCutOut(localDir)) {
    discard;
  }
  if (uUseClip == 1) {
    if (
      vLonLatRad.x < uClipBounds.x ||
      vLonLatRad.x > uClipBounds.z ||
      vLonLatRad.y < uClipBounds.y ||
      vLonLatRad.y > uClipBounds.w
    ) {
      discard;
    }
  }
  float surfAlpha = clamp(uSurfaceOpacity, 0.0, 1.0);
  if (uBodyMode != 5 && surfAlpha <= 0.002) discard;
  vec4 texel = texture(uTileTex, vTexUv);
  vec3 n = normalize(vWorldNormal);
  vec3 radialN = normalize(vRadialDir);
  vec3 v = normalize(-vWorldPosRtc);
  // Blend real Sun direction with subtle overhead key light so DEM terrain relief reads crisply at any UTC hour
  vec3 reliefLight = normalize(uSunDir * 0.76 + normalize(v + vec3(0.18, 0.24, 0.32)) * 0.24);
  float ndotl = dot(n, reliefLight);
  float solarNdotl = dot(radialN, uSunDir);
  float ndotv = max(0.0, dot(radialN, v));

  if (uBodyMode == 5) {
    float alpha = texel.a * uOpacity * surfAlpha;
    if (alpha <= 0.004) discard;
    float shade = 0.56 + 0.44 * max(0.0, ndotl);
    fragColor = vec4(texel.rgb * shade, alpha);
    return;
  }

  if (uBodyMode == 0) {
    float dayMix = smoothstep(-0.22, 0.35, ndotl);
    vec3 col = texel.rgb * (0.58 + 0.52 * dayMix);
    float fresnel = pow(1.0 - ndotv, 3.6);
    col += vec3(0.20, 0.56, 0.94) * fresnel * (0.06 + 0.42 * dayMix);
    col = applyTerrainSubsolarYearBand(col, localDir);
    col = applyTerrainSubsolarSpotlight(col, solarNdotl);
    fragColor = vec4(col, surfAlpha);
    return;
  }

  if (uBodyMode == 1) {
    float dayMix = smoothstep(-0.22, 0.35, ndotl);
    vec3 col = texel.rgb * (0.50 + 0.52 * dayMix);
    col = applyTerrainSubsolarYearBand(col, localDir);
    col = applyTerrainSubsolarSpotlight(col, solarNdotl);
    fragColor = vec4(col, surfAlpha);
    return;
  }

  // Earth Satellite with DEM terrain relief + NASA VIIRS Black Marble night city lights + broad GGX ocean glint + narrow twilight
  float diffuse = max(0.0, ndotl);
  float dayFactor = smoothstep(-0.15, 0.14, solarNdotl);
  float nightMask = smoothstep(0.06, -0.14, solarNdotl);
  float twilight = exp(-pow((solarNdotl + 0.01) * 14.0, 2.0));
  float lum = dot(texel.rgb, vec3(0.299, 0.587, 0.114));

  float blueOverRed = smoothstep(0.012, 0.085, texel.b - texel.r);
  float blueOverGreen = smoothstep(-0.008, 0.055, texel.b - texel.g * 0.92);
  float cloudSuppress = smoothstep(0.43, 0.28, lum);
  float landSuppress = smoothstep(0.07, -0.015, texel.g - texel.b);
  float oceanMask = clamp(blueOverRed * blueOverGreen * cloudSuppress * landSuppress, 0.0, 1.0);

  vec3 nightBase = texel.rgb * vec3(0.044, 0.056, 0.086);
  vec3 sunLit = texel.rgb * (0.12 * dayFactor + 0.96 * pow(diffuse, 0.80));
  vec3 col = mix(nightBase, sunLit, dayFactor);

  if (uHasNightTex == 1 && nightMask > 0.001) {
    vec4 nightTexel = texture(uNightTex, vNightUv);
    vec3 nightRgb = nightTexel.rgb * nightTexel.a;
    float cityLum = max(nightRgb.r, max(nightRgb.g, nightRgb.b));
    float cityCore = smoothstep(0.30, 0.60, cityLum);
    float cityHalo = smoothstep(0.20, 0.46, cityLum) * 0.34;
    float cityStrength = clamp(cityCore + cityHalo, 0.0, 1.0);
    vec3 warmGold = mix(vec3(1.0, 0.58, 0.16), vec3(1.0, 0.91, 0.66), smoothstep(0.42, 0.90, cityLum));
    vec3 cityGlow = warmGold * pow(max(0.0, (cityLum - 0.19) / 0.81), 0.92) * cityStrength * 1.65;
    vec3 moonlitRelief = nightRgb * vec3(0.06, 0.075, 0.10);
    col += (moonlitRelief + cityGlow) * nightMask;
  }

  col += texel.rgb * vec3(0.96, 0.52, 0.24) * twilight * 0.18 + vec3(0.08, 0.036, 0.014) * twilight * 0.18;

  if (oceanMask > 0.01 && solarNdotl > -0.01) {
    vec3 h = normalize(uSunDir + v);
    float ndoth = max(0.0, dot(radialN, h));
    float a = 0.34;
    float a2 = a * a;
    float dDenom = ndoth * ndoth * (a2 - 1.0) + 1.0;
    float ggxLobe = pow(a2 / max(1e-4, dDenom), 2.0);
    float fresnelWater = 0.04 + 0.96 * pow(1.0 - max(0.0, dot(v, h)), 5.0);
    float sunGate = smoothstep(-0.01, 0.24, solarNdotl);
    float glintStrength = min(0.26, ggxLobe * (0.18 + 0.14 * fresnelWater) * sunGate);
    vec3 glintTint = mix(vec3(1.0, 0.84, 0.64), vec3(1.0, 0.96, 0.88), smoothstep(0.05, 0.38, solarNdotl));
    col += glintTint * oceanMask * glintStrength;
  }

  float limbAir = pow(1.0 - ndotv, 2.85);
  vec3 atmoTint = mix(vec3(0.24, 0.56, 0.96), vec3(0.98, 0.54, 0.26), twilight * 0.30);
  col = mix(col, atmoTint * (0.38 + 0.48 * diffuse + 0.16 * twilight), clamp(limbAir * (0.42 * dayFactor + 0.10 * twilight), 0.0, 0.56));
  col = applyTerrainSubsolarYearBand(col, localDir);
  col = applyTerrainSubsolarSpotlight(col, solarNdotl);
  fragColor = vec4(col, surfAlpha);
}`;

const SUBSOLAR_BEAM_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aRingCoord;
layout(location = 1) in float aAxialT;
uniform mat4 uViewProj;
uniform vec3 uBaseOriginRtc;
uniform vec3 uSunDir;
uniform vec3 uTangentU;
uniform vec3 uTangentV;
uniform float uBaseRadiusKm;
uniform float uTopRadiusKm;
uniform float uLengthKm;
out float vAxialT;
out vec3 vWorldNormal;
out vec3 vWorldPosRtc;
void main() {
  float r = mix(uBaseRadiusKm, uTopRadiusKm, aAxialT);
  vec3 radialDir = uTangentU * aRingCoord.x + uTangentV * aRingCoord.y;
  vec3 posRtc = uBaseOriginRtc + uSunDir * (aAxialT * uLengthKm) + radialDir * r;
  float slope = (uTopRadiusKm - uBaseRadiusKm) / max(1.0, uLengthKm);
  vWorldNormal = normalize(radialDir - uSunDir * slope);
  vWorldPosRtc = posRtc;
  vAxialT = aAxialT;
  gl_Position = uViewProj * vec4(posRtc, 1.0);
}`;

const SUBSOLAR_BEAM_FS = `#version 300 es
precision highp float;
in float vAxialT;
in vec3 vWorldNormal;
in vec3 vWorldPosRtc;
uniform vec3 uEarthCenterRtc;
uniform float uEarthRadiusKm;
uniform float uOpacity;
uniform float uEdgePower;
uniform float uPulse;
uniform vec3 uCoreColor;
uniform vec3 uOuterColor;
out vec4 fragColor;
void main() {
  vec3 n = normalize(vWorldNormal);
  vec3 v = normalize(-vWorldPosRtc);
  // Smooth volumetric view-angle soft edge falloff: vanishes seamlessly to 0 at grazing cone silhouette
  float edgeSoft = pow(abs(dot(n, v)), uEdgePower);
  // Radial height above Earth's surface feathers the cone base smoothly into the surface spotlight pool (ZERO sharp limb line!)
  float altAboveSurf = length(vWorldPosRtc - uEarthCenterRtc) - uEarthRadiusKm;
  float surfFeather = smoothstep(-28.0, 240.0, altAboveSurf);
  float baseBlend = smoothstep(0.0, 0.055, vAxialT) * surfFeather;
  float spaceFade = pow(max(0.0, 1.0 - vAxialT), 2.1);
  // Warm atmospheric scatter halo where the volumetric beam meets Earth's upper atmosphere & surface pool
  float scatterHalo = exp(-pow(max(0.0, altAboveSurf) / 360.0, 2.0)) * smoothstep(-15.0, 110.0, altAboveSurf);
  float shimmer = 0.96 + 0.04 * sin(vAxialT * 11.0 - uPulse * 2.1);
  float alpha = uOpacity * edgeSoft * (baseBlend * spaceFade + scatterHalo * 0.68) * shimmer;
  if (alpha <= 0.0015) discard;
  vec3 col = mix(uCoreColor, uOuterColor, smoothstep(0.0, 0.85, vAxialT));
  col += vec3(1.0, 0.90, 0.62) * scatterHalo * 0.34;
  fragColor = vec4(col, alpha);
}`;

const SUBSOLAR_TRAIL_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aLocalDir;
layout(location = 1) in float aEdge;
layout(location = 2) in float aAlpha;
uniform mat4 uViewProj;
uniform vec3 uCenterRtc;
uniform float uRadiusKm;
uniform float uLiftKm;
uniform vec3 uEast0;
uniform vec3 uEast90;
uniform vec3 uPole;
out float vEdge;
out float vAlpha;
out vec3 vWorldDir;
out vec3 vPosRtc;
void main() {
  vec3 worldDir = normalize(uEast0 * aLocalDir.x + uEast90 * aLocalDir.y + uPole * aLocalDir.z);
  vec3 posRtc = uCenterRtc + worldDir * (uRadiusKm + uLiftKm);
  gl_Position = uViewProj * vec4(posRtc, 1.0);
  vEdge = aEdge;
  vAlpha = aAlpha;
  vWorldDir = worldDir;
  vPosRtc = posRtc;
}`;

const SUBSOLAR_TRAIL_FS = `#version 300 es
precision highp float;
in float vEdge;
in float vAlpha;
in vec3 vWorldDir;
in vec3 vPosRtc;
uniform float uBaseOpacity;
out vec4 fragColor;
void main() {
  // Backface & horizon limb fade guarantees live trail NEVER protrudes past Earth's curved silhouette!
  float limbFade = smoothstep(0.04, 0.18, dot(normalize(vWorldDir), normalize(-vPosRtc)));
  if (limbFade <= 0.002) discard;
  // Feathered Gaussian multi-layer golden glow (keeps satellite foliage sharp underneath)
  float outerGlow = exp(-vEdge * vEdge * 3.4) * smoothstep(1.0, 0.72, abs(vEdge));
  float innerCore = exp(-vEdge * vEdge * 14.0);
  float alpha = uBaseOpacity * vAlpha * limbFade * (outerGlow * 0.72 + innerCore * 0.45);
  if (alpha <= 0.002) discard;
  vec3 col = mix(vec3(0.98, 0.66, 0.16), vec3(1.0, 0.92, 0.56), innerCore * 0.75);
  fragColor = vec4(col, alpha);
}`;

const FABRIC_MESH_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec2 aTexCoord;
layout(location = 3) in vec4 aColor;
uniform mat4 uViewProj;
uniform mat4 uModelRtc;
uniform mat3 uNormalMat;
out vec3 vWorldNormal;
out vec3 vWorldPosRtc;
out vec2 vTexCoord;
out vec4 vColor;
void main() {
  vec4 posRtc = uModelRtc * vec4(aPos, 1.0);
  gl_Position = uViewProj * posRtc;
  vWorldPosRtc = posRtc.xyz;
  vWorldNormal = normalize(uNormalMat * aNormal);
  vTexCoord = aTexCoord;
  vColor = aColor;
}`;

const FABRIC_MESH_FS = `#version 300 es
precision highp float;
in vec3 vWorldNormal;
in vec3 vWorldPosRtc;
in vec2 vTexCoord;
in vec4 vColor;
uniform vec3 uSunDir;
uniform vec4 uBaseColorFactor;
uniform vec4 uTintColor;
uniform vec2 uMetallicRoughness;
uniform float uOpacity;
uniform int uHasTexture;
uniform sampler2D uBaseColorTex;
uniform int uAlphaMode; // 0=OPAQUE, 1=MASK, 2=BLEND
uniform float uAlphaCutoff;
out vec4 fragColor;
void main() {
  vec4 texColor = uHasTexture == 1 ? texture(uBaseColorTex, vTexCoord) : vec4(1.0);
  vec4 albedo = uBaseColorFactor * uTintColor * vColor * texColor;
  float alpha = albedo.a * uOpacity;
  if (uAlphaMode == 1 && alpha < uAlphaCutoff) {
    discard;
  }
  if (uAlphaMode == 0) {
    alpha = uOpacity;
  }
  vec3 n = normalize(vWorldNormal);
  if (!gl_FrontFacing) {
    n = -n;
  }
  vec3 v = normalize(-vWorldPosRtc);
  // Key sun + fill light so right-handed 3D GLB structures & extrusions are crisply lit from all angles
  vec3 keyDir = normalize(uSunDir * 0.65 + v * 0.35);
  vec3 fillDir = normalize(vec3(-keyDir.y, keyDir.x, 0.5));
  float ndotlKey = max(0.0, dot(n, keyDir));
  float ndotlFill = max(0.0, dot(n, fillDir));
  vec3 hVec = normalize(keyDir + v);
  float rough = clamp(uMetallicRoughness.y, 0.12, 1.0);
  float shininess = mix(48.0, 6.0, rough);
  float spec = pow(max(0.0, dot(n, hVec)), shininess) * (0.18 + 0.35 * uMetallicRoughness.x);
  vec3 lit = albedo.rgb * (0.36 + 0.56 * ndotlKey + 0.18 * ndotlFill) + vec3(spec);
  fragColor = vec4(lit, clamp(alpha, 0.0, 1.0));
}`;

const SUBSURFACE_MESH_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec4 aColor;
layout(location = 3) in float aElevM;
uniform mat4 uViewProj;
uniform mat4 uModelRtc;
uniform mat3 uNormalMat;
out vec3 vWorldNormal;
out vec3 vWorldPosRtc;
out vec4 vColor;
out float vElevM;
void main() {
  vec4 posRtc = uModelRtc * vec4(aPos, 1.0);
  gl_Position = uViewProj * posRtc;
  vWorldPosRtc = posRtc.xyz;
  vWorldNormal = normalize(uNormalMat * aNormal);
  vColor = aColor;
  vElevM = aElevM;
}`;

const SUBSURFACE_MESH_FS = `#version 300 es
precision highp float;
in vec3 vWorldNormal;
in vec3 vWorldPosRtc;
in vec4 vColor;
in float vElevM;
uniform vec3 uSunDir;
uniform float uOpacity;
uniform int uDepthClipEnabled;
uniform float uDepthClipMin;
uniform float uDepthClipMax;
uniform int uIsWireframe;
uniform vec4 uWireframeColor;
out vec4 fragColor;
void main() {
  if (uDepthClipEnabled == 1 && (vElevM < uDepthClipMin || vElevM > uDepthClipMax)) {
    discard;
  }
  if (uIsWireframe == 1) {
    float wa = clamp(uWireframeColor.a * uOpacity, 0.0, 1.0);
    if (wa <= 0.002) discard;
    fragColor = vec4(uWireframeColor.rgb, wa);
    return;
  }
  vec3 n = normalize(vWorldNormal);
  if (!gl_FrontFacing) {
    n = -n;
  }
  vec3 v = normalize(-vWorldPosRtc);
  // Multi-light underground shading so geological horizons & borehole tubes stay crisp from above & below
  vec3 keyDir = normalize(uSunDir * 0.45 + v * 0.55);
  vec3 fillDir = normalize(vec3(-keyDir.y, keyDir.x, 0.45));
  float ndotlKey = max(0.0, dot(n, keyDir));
  float ndotlFill = max(0.0, dot(n, fillDir));
  vec3 hVec = normalize(keyDir + v);
  float spec = pow(max(0.0, dot(n, hVec)), 28.0) * 0.16;
  float rim = pow(1.0 - max(0.0, dot(n, v)), 2.8) * 0.12;
  vec3 lit = vColor.rgb * (0.34 + 0.56 * ndotlKey + 0.22 * ndotlFill) + vec3(spec) + vColor.rgb * rim;
  float alpha = clamp(vColor.a * uOpacity, 0.0, 1.0);
  if (alpha <= 0.002) discard;
  fragColor = vec4(lit, alpha);
}`;

const SUBSURFACE_CURTAIN_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec2 aUv;
layout(location = 3) in float aElevM;
uniform mat4 uViewProj;
uniform mat4 uModelRtc;
uniform mat3 uNormalMat;
out vec3 vWorldNormal;
out vec3 vWorldPosRtc;
out vec2 vUv;
out float vElevM;
void main() {
  vec4 posRtc = uModelRtc * vec4(aPos, 1.0);
  gl_Position = uViewProj * posRtc;
  vWorldPosRtc = posRtc.xyz;
  vWorldNormal = normalize(uNormalMat * aNormal);
  vUv = aUv;
  vElevM = aElevM;
}`;

const SUBSURFACE_CURTAIN_FS = `#version 300 es
precision highp float;
in vec3 vWorldNormal;
in vec3 vWorldPosRtc;
in vec2 vUv;
in float vElevM;
uniform vec3 uSunDir;
uniform vec4 uColor;
uniform float uOpacity;
uniform int uHasTex;
uniform sampler2D uCurtainTex;
uniform int uDepthClipEnabled;
uniform float uDepthClipMin;
uniform float uDepthClipMax;
uniform int uLiveMaskEnabled;
uniform float uMaskMinAlpha;
uniform float uMaskLumaMin;
uniform float uMaskLumaMax;
uniform int uMaskInvert;
uniform vec2 uMaskURange;
uniform vec2 uMaskVRange;
out vec4 fragColor;
void main() {
  if (uDepthClipEnabled == 1 && (vElevM < uDepthClipMin || vElevM > uDepthClipMax)) {
    discard;
  }
  if (uLiveMaskEnabled == 1) {
    if (vUv.x < uMaskURange.x || vUv.x > uMaskURange.y || vUv.y < uMaskVRange.x || vUv.y > uMaskVRange.y) {
      discard;
    }
  }
  vec4 sampleCol = uHasTex == 1 ? texture(uCurtainTex, vUv) : vec4(1.0);
  if (uLiveMaskEnabled == 1) {
    if (sampleCol.a < uMaskMinAlpha) {
      discard;
    }
    float luma = dot(sampleCol.rgb, vec3(0.299, 0.587, 0.114));
    bool inBand = (luma >= uMaskLumaMin && luma <= uMaskLumaMax);
    if (uMaskInvert == 1 ? inBand : !inBand) {
      discard;
    }
  }
  vec3 baseRgb = uHasTex == 1 ? sampleCol.rgb * uColor.rgb : uColor.rgb;
  float alpha = clamp(sampleCol.a * uColor.a * uOpacity, 0.0, 1.0);
  if (alpha <= 0.002) discard;
  vec3 n = normalize(vWorldNormal);
  if (!gl_FrontFacing) {
    n = -n;
  }
  vec3 v = normalize(-vWorldPosRtc);
  vec3 keyDir = normalize(uSunDir * 0.35 + v * 0.65);
  float shade = 0.68 + 0.32 * max(0.0, dot(n, keyDir));
  fragColor = vec4(baseRgb * shade, alpha);
}`;

const SUBSURFACE_LINE_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPosRtc;
layout(location = 1) in float aElevM;
uniform mat4 uViewProj;
out float vElevM;
void main() {
  gl_Position = uViewProj * vec4(aPosRtc, 1.0);
  vElevM = aElevM;
}`;

const SUBSURFACE_LINE_FS = `#version 300 es
precision mediump float;
in float vElevM;
uniform vec4 uColor;
uniform int uDepthClipEnabled;
uniform float uDepthClipMin;
uniform float uDepthClipMax;
out vec4 fragColor;
void main() {
  if (uDepthClipEnabled == 1 && (vElevM < uDepthClipMin || vElevM > uDepthClipMax)) {
    discard;
  }
  fragColor = uColor;
}`;

const PHYSICS_FLUX_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec4 aColor;
layout(location = 3) in float aElevM;
layout(location = 4) in float aArcCycle;
uniform mat4 uViewProj;
uniform mat4 uModelRtc;
uniform mat3 uNormalMat;
out vec3 vWorldNormal;
out vec3 vWorldPosRtc;
out vec4 vColor;
out float vElevM;
out float vArcCycle;
void main() {
  vec4 posRtc = uModelRtc * vec4(aPos, 1.0);
  gl_Position = uViewProj * posRtc;
  vWorldPosRtc = posRtc.xyz;
  vWorldNormal = normalize(uNormalMat * aNormal);
  vColor = aColor;
  vElevM = aElevM;
  vArcCycle = aArcCycle;
}`;

const PHYSICS_FLUX_FS = `#version 300 es
precision highp float;
in vec3 vWorldNormal;
in vec3 vWorldPosRtc;
in vec4 vColor;
in float vElevM;
in float vArcCycle;
uniform vec3 uSunDir;
uniform float uTime;
uniform float uFlowSpeed;
uniform float uPulseFreq;
uniform float uPulseSharpness;
uniform vec4 uPulseAccent;
uniform float uOpacity;
uniform int uDepthClipEnabled;
uniform float uDepthClipMin;
uniform float uDepthClipMax;
out vec4 fragColor;
void main() {
  if (uDepthClipEnabled == 1 && (vElevM < uDepthClipMin || vElevM > uDepthClipMax)) {
    discard;
  }
  vec3 n = normalize(vWorldNormal);
  if (!gl_FrontFacing) {
    n = -n;
  }
  vec3 v = normalize(-vWorldPosRtc);
  float phase = fract(vArcCycle * uPulseFreq - uTime * uFlowSpeed);
  float head = smoothstep(0.62, 0.95, phase) * smoothstep(1.0, 0.95, phase);
  float tail = pow(max(0.0001, phase), uPulseSharpness) * (1.0 - smoothstep(0.95, 1.0, phase));
  float pulse = clamp(head * 1.15 + tail * 0.95, 0.0, 1.35);

  float ndotv = abs(dot(n, v));
  float fresnel = pow(1.0 - ndotv, 2.0);
  vec3 keyDir = normalize(uSunDir * 0.35 + v * 0.65);
  float shade = 0.45 + 0.55 * max(0.0, dot(n, keyDir));

  vec3 baseRgb = vColor.rgb * shade;
  vec3 pulseRgb = mix(vColor.rgb * 1.35, uPulseAccent.rgb, clamp(pulse * 0.82, 0.0, 1.0));
  vec3 finalRgb = mix(baseRgb, pulseRgb, clamp(pulse * 0.78 + fresnel * 0.25, 0.0, 1.0)) + uPulseAccent.rgb * (pulse * 0.32 + fresnel * 0.14);
  float alpha = clamp(vColor.a * uOpacity * (0.64 + 0.36 * pulse + fresnel * 0.16), 0.0, 1.0);
  if (alpha <= 0.002) discard;
  fragColor = vec4(finalRgb, alpha);
}`;

const PHYSICS_SAT_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec4 aColor;
layout(location = 3) in float aElevM;
uniform mat4 uViewProj;
uniform mat4 uModelRtc;
uniform mat3 uNormalMat;
out vec3 vWorldNormal;
out vec3 vWorldPosRtc;
out vec4 vColor;
out float vElevM;
void main() {
  vec4 posRtc = uModelRtc * vec4(aPos, 1.0);
  gl_Position = uViewProj * posRtc;
  vWorldPosRtc = posRtc.xyz;
  vWorldNormal = normalize(uNormalMat * aNormal);
  vColor = aColor;
  vElevM = aElevM;
}`;

const PHYSICS_SAT_FS = `#version 300 es
precision highp float;
in vec3 vWorldNormal;
in vec3 vWorldPosRtc;
in vec4 vColor;
in float vElevM;
uniform vec3 uSunDir;
uniform float uOpacity;
uniform float uTime;
uniform int uXray;
uniform int uIsClash;
uniform int uIsWireframe;
uniform vec4 uWireframeColor;
uniform int uDepthClipEnabled;
uniform float uDepthClipMin;
uniform float uDepthClipMax;
out vec4 fragColor;
void main() {
  if (uDepthClipEnabled == 1 && (vElevM < uDepthClipMin || vElevM > uDepthClipMax)) {
    discard;
  }
  float clashPulse = uIsClash == 1 ? (0.78 + 0.22 * sin(uTime * 5.0)) : 1.0;
  if (uIsWireframe == 1) {
    float wa = clamp(uWireframeColor.a * uOpacity * clashPulse, 0.0, 1.0);
    if (wa <= 0.002) discard;
    fragColor = vec4(uWireframeColor.rgb * (0.95 + 0.2 * clashPulse), wa);
    return;
  }
  vec3 n = normalize(vWorldNormal);
  if (!gl_FrontFacing) {
    n = -n;
  }
  vec3 v = normalize(-vWorldPosRtc);
  float ndotv = abs(dot(n, v));
  float fresnel = pow(1.0 - ndotv, 1.7);
  vec3 keyDir = normalize(uSunDir * 0.4 + v * 0.6);
  float shade = 0.52 + 0.48 * max(0.0, dot(n, keyDir));
  float xrayScan = uXray == 1 ? (0.90 + 0.10 * sin(vElevM * 0.45 - uTime * 2.2)) : 1.0;
  vec3 lit = vColor.rgb * shade * xrayScan + vColor.rgb * (fresnel * 0.62) + vec3(fresnel * 0.14);
  float baseAlpha = uXray == 1 ? (uOpacity * (0.45 + 0.55 * fresnel)) : uOpacity;
  float alpha = clamp(vColor.a * baseAlpha * clashPulse, 0.0, 1.0);
  if (alpha <= 0.002) discard;
  fragColor = vec4(lit, alpha);
}`;

// --- Geometry Builders ---

function buildUvSphereGeometry(latSegs: number, lonSegs: number): { readonly verts: Float32Array; readonly indices: Uint16Array } {
  const verts: number[] = [];
  const indices: number[] = [];
  for (let iy = 0; iy <= latSegs; iy += 1) {
    const v = iy / latSegs;
    const lat = (0.5 - v) * Math.PI;
    const cosLat = Math.cos(lat);
    const sinLat = Math.sin(lat);
    for (let ix = 0; ix <= lonSegs; ix += 1) {
      const u = ix / lonSegs;
      const lon = u * Math.PI * 2;
      verts.push(cosLat * Math.cos(lon), cosLat * Math.sin(lon), sinLat);
    }
  }
  const stride = lonSegs + 1;
  for (let iy = 0; iy < latSegs; iy += 1) {
    for (let ix = 0; ix < lonSegs; ix += 1) {
      const a = iy * stride + ix;
      const b = a + 1;
      const c = (iy + 1) * stride + ix;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }
  return { verts: new Float32Array(verts), indices: new Uint16Array(indices) };
}

function buildPatchGridGeometry(gridN: number): { readonly uvs: Float32Array; readonly indices: Uint16Array } {
  const uvs: number[] = [];
  const indices: number[] = [];
  for (let y = 0; y <= gridN; y += 1) {
    const v = y / gridN;
    for (let x = 0; x <= gridN; x += 1) {
      const u = x / gridN;
      uvs.push(u, v);
    }
  }
  const stride = gridN + 1;
  for (let y = 0; y < gridN; y += 1) {
    for (let x = 0; x < gridN; x += 1) {
      const a = y * stride + x;
      const b = a + 1;
      const c = (y + 1) * stride + x;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }
  return { uvs: new Float32Array(uvs), indices: new Uint16Array(indices) };
}

function buildRingGeometry(segments: number): { readonly data: Float32Array; readonly vertexCount: number } {
  // Triangle strip: (cos, sin, t) alternating t=0 and t=1
  const data = new Float32Array((segments + 1) * 2 * 3);
  let off = 0;
  for (let i = 0; i <= segments; i += 1) {
    const a = (i / segments) * Math.PI * 2;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    data[off++] = ca;
    data[off++] = sa;
    data[off++] = 0;
    data[off++] = ca;
    data[off++] = sa;
    data[off++] = 1;
  }
  return { data, vertexCount: (segments + 1) * 2 };
}

function buildVolumetricConeGeometry(
  radialSegs: number,
  axialSegs: number,
): { readonly data: Float32Array; readonly indices: Uint16Array; readonly indexCount: number } {
  // Smooth multi-ring tapered 3D cone: (cos(a), sin(a), axialT) with denser rings near atmospheric base
  const verts: number[] = [];
  const indices: number[] = [];
  for (let iy = 0; iy <= axialSegs; iy += 1) {
    const tLin = iy / axialSegs;
    const t = Math.pow(tLin, 1.45);
    for (let ix = 0; ix <= radialSegs; ix += 1) {
      const a = (ix / radialSegs) * Math.PI * 2;
      verts.push(Math.cos(a), Math.sin(a), t);
    }
  }
  const stride = radialSegs + 1;
  for (let iy = 0; iy < axialSegs; iy += 1) {
    for (let ix = 0; ix < radialSegs; ix += 1) {
      const a = iy * stride + ix;
      const b = a + 1;
      const c = (iy + 1) * stride + ix;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }
  return { data: new Float32Array(verts), indices: new Uint16Array(indices), indexCount: indices.length };
}

function buildStarfieldData(count: number, galacticBasis: Basis3d): Float32Array {
  const rand = createMulberry32(0x50414354);
  // Realistic Planck blackbody stellar color classes (O/B, A, F, G, K, M)
  const pickBlackbodyColor = (u: number): readonly [number, number, number] => {
    if (u < 0.06) return [0.64, 0.78, 1.0]; // O/B blue-white supergiant
    if (u < 0.14) return [0.76, 0.86, 1.0]; // B/A pale blue-white
    if (u < 0.36) return [0.94, 0.96, 1.0]; // A/F crisp white
    if (u < 0.62) return [1.0, 0.95, 0.84]; // G solar warm white-gold
    if (u < 0.85) return [1.0, 0.84, 0.63]; // K warm amber-gold
    return [1.0, 0.68, 0.48]; // M soft orange-red
  };

  const out = new Float32Array(count * 7);
  let off = 0;
  for (let i = 0; i < count; i += 1) {
    let dir: Vec3d;
    if (i < Math.floor(count * 0.34)) {
      // 34% concentrated organically along the real 60.2-deg tilted Milky Way galactic plane
      const lon = rand() * Math.PI * 2;
      // Box-Muller Gaussian galactic latitude around plane (sigma ~ 9.5 deg)
      const g1 = Math.max(1e-6, rand());
      const g2 = rand();
      const gauss = Math.sqrt(-2 * Math.log(g1)) * Math.cos(2 * Math.PI * g2);
      const galLat = Math.max(-1.45, Math.min(1.45, gauss * 0.165));
      const cosB = Math.cos(galLat);
      const localGal: Vec3d = {
        x: cosB * Math.cos(lon),
        y: cosB * Math.sin(lon),
        z: Math.sin(galLat),
      };
      dir = vec3Normalize(localToWorldDirection(localGal, galacticBasis));
    } else {
      const u = rand() * 2 - 1;
      const theta = rand() * Math.PI * 2;
      const s = Math.sqrt(Math.max(0, 1 - u * u));
      dir = { x: s * Math.cos(theta), y: s * Math.sin(theta), z: u };
    }

    // Power-law visual magnitude distribution: many delicate faint pinpoint stars, sparse bright 1st-mag stars
    const magRoll = rand();
    const power = Math.pow(magRoll, 3.2);
    const spec = pickBlackbodyColor(rand());
    const lum = 0.22 + 0.78 * Math.pow(magRoll, 1.35);
    const ptSize = 0.95 + 2.25 * power;

    out[off++] = dir.x;
    out[off++] = dir.y;
    out[off++] = dir.z;
    out[off++] = spec[0] * lum;
    out[off++] = spec[1] * lum;
    out[off++] = spec[2] * lum;
    out[off++] = ptSize;
  }
  return out;
}

interface AsteroidSeed {
  readonly rAu: number;
  readonly angle0: number;
  readonly inclRad: number;
  readonly nodeRad: number;
  readonly omegaRadPerDay: number;
}

function buildAsteroidSeeds(count: number): readonly AsteroidSeed[] {
  const rand = createMulberry32(0x41535452);
  const out: AsteroidSeed[] = [];
  for (let i = 0; i < count; i += 1) {
    const rAu = 2.15 + rand() * 1.18;
    const periodDays = 365.25 * Math.pow(rAu, 1.5);
    out.push({
      rAu,
      angle0: rand() * Math.PI * 2,
      inclRad: (rand() - 0.5) * 0.24,
      nodeRad: rand() * Math.PI * 2,
      omegaRadPerDay: (Math.PI * 2) / periodDays,
    });
  }
  return out;
}

export function createDigitalTwinRenderer(
  hostContainer: HTMLElement,
  initialCamera: TwinCameraState,
  callbacks: DigitalTwinCallbacks,
): DigitalTwinController {
  // Strictly ONE single <canvas> inside #pact-globe-viewport + lightweight DOM label overlay
  const canvas = document.createElement("canvas");
  canvas.className = "pg-twin-canvas";
  canvas.setAttribute("aria-label", "PACT System 4D live unified 3D WebGL2 Digital Twin");

  const labelLayer = document.createElement("div");
  labelLayer.className = "pg-label-layer";
  labelLayer.setAttribute("aria-hidden", "true");

  hostContainer.replaceChildren(canvas, labelLayer);

  const gl = canvas.getContext("webgl2", {
    antialias: true,
    alpha: false,
    depth: true,
    powerPreference: "high-performance",
  });

  hostContainer.dataset["webgl2"] = gl ? "true" : "false";

  const metaById = new Map<string, SolarBodyMetadata>();
  for (const m of SOLAR_SYSTEM_BODIES) {
    metaById.set(m.id, m);
  }
  const moonGraph = buildCelestialGraphData("moon");
  const marsGraph = buildCelestialGraphData("mars");
  const galacticBasis = computeGalacticPlaneBasis();
  const asteroidSeeds = buildAsteroidSeeds(420);
  const starData = buildStarfieldData(3_600, galacticBasis);

  let cssWidth = Math.max(320, hostContainer.clientWidth || window.innerWidth || 1280);
  let cssHeight = Math.max(200, hostContainer.clientHeight || window.innerHeight || 720);
  let dpr = Math.min(2, window.devicePixelRatio || 1);

  let running = false;
  let disposed = false;
  let rafId: number | null = null;
  let frameSeq = 0;
  let lastFrameMs = 0;
  let lastUiTickMs = 0;
  let pulsePhase = 0;

  let simTimeMs = Date.now();
  let playing = true;
  let timeWarpMultiplier = 1;
  let showOrbits = true;
  let trueScale = false;
  let showDeepSky = true;
  let liveSunChannel: LiveSunChannel =
    callbacks.initialLiveSunChannel && isLiveSunChannel(callbacks.initialLiveSunChannel)
      ? callbacks.initialLiveSunChannel
      : "304";
  const liveSunApiBaseUrl = callbacks.liveSunApiBaseUrl ?? "";
  hostContainer.dataset["trueScale"] = "off";
  hostContainer.dataset["sunChannel"] = liveSunChannel;
  let deepSkyTargets: readonly DeepSkyTargetItem[] = FALLBACK_ROMAN_FIRST_LIGHT_TARGETS;
  let basemapMode: BasemapMode = "satellite";
  let utcImageryDate = "";
  let spaceWeather: SolarSpaceWeatherSummaryLike | null = null;

  let earthGraph: GlobeGraphApiResponse | null = null;
  let flights: readonly TwinFlightItem[] = [];
  let flightsVisible = false;
  let earthEvents: readonly TwinEventItem[] = [];
  let earthEventsVisible = false;
  let energyMarkers: readonly TwinEnergyMarker[] = [];
  let energyVisible = false;
  let satellites: readonly TwinSatelliteItem[] = [];
  let satellitesVisible = false;
  let qldTransit: readonly TwinQldTransitItem[] = [];
  let qldTransitVisible = false;
  let qldAirQuality: readonly TwinQldAirQualityItem[] = [];
  let qldAirQualityVisible = false;
  let qldIncidents: readonly TwinQldIncidentItem[] = [];
  let qldIncidentsVisible = false;
  let qldEnergyMarkers: readonly TwinQldEnergyItem[] = [];
  let qldEnergyVisible = false;
  let teleopMarker: { readonly lon: number; readonly lat: number; readonly visible: boolean } = {
    lon: 153.0251,
    lat: -27.4698,
    visible: false,
  };

  // --- Subsolar Point Spotlight & Translucent Surface Exposure Paint State (OFF by default on cold load) ---
  const MAX_SUBSOLAR_TRAIL_POINTS = 4_000;
  let subsolarSpotlightEnabled = false;
  let subsolarTracking = false;
  let subsolarPaintEnabled = false;
  let subsolarTrailIsYearSweep = false;
  let subsolarTrail: SubsolarTrailSample[] = [];
  let lastSubsolarTrailSampleMs: number | null = null;
  let subsolarTrailDirty = false;
  let subsolarTrailVertexCount = 0;
  let latestSubsolarPoint: SubsolarPointState | null = null;

  let camera: TwinCameraState = { ...initialCamera };
  let targetDistanceKm = initialCamera.distanceKm;
  let activeFlight: TwinFlightState | null = null;
  let latestSnapshot: readonly SolarBodyState[] = computeSolarSystemSnapshot(new Date(simTimeMs));
  let latestFrame: TwinCameraFrame = computeTwinCameraFrame(camera, latestSnapshot, new Date(simTimeMs), cssWidth, cssHeight);
  let latestPickedBodies: readonly ProjectedBodyPick[] = [];
  let latestPickedFeatures: readonly ProjectedMarkerPick[] = [];
  let latestSatLabels: { readonly name: string; readonly screenX: number; readonly screenY: number; readonly priority: number }[] = [];
  let latestDeepSkyLabels: { readonly id: string; readonly shortLabel: string; readonly screenX: number; readonly screenY: number }[] = [];

  // --- Fabric Overlay Host State (DEM, Custom Rasters, GeoJSON Overlays, 3D Right-Handed GLB Models) ---
  let demVersion = 0;
  const demPatchCache = new Map<string, { readonly vertices: Float32Array; readonly hasElevation: boolean }>();
  const demSampler = new TerrainDemSampler(null, {
    onTileLoaded: () => {
      demVersion += 1;
      demPatchCache.clear();
    },
  });
  const customRasterLayers = new Map<string, CustomRasterLayerSpec>();
  const geoJsonOverlays = new Map<string, GeoJsonOverlaySpec>();

  interface GpuGlbPrimitive {
    readonly vao: WebGLVertexArrayObject;
    readonly posVbo: WebGLBuffer;
    readonly normVbo: WebGLBuffer;
    readonly uvVbo: WebGLBuffer | null;
    readonly colVbo: WebGLBuffer | null;
    readonly ibo: WebGLBuffer;
    readonly indexCount: number;
    readonly material: ParsedGlbMaterial;
    texture: WebGLTexture | null;
  }

  interface MountedModelEntry {
    spec: Model3dSpec;
    parsed: ParsedGlbScene | null;
    gpuPrims: GpuGlbPrimitive[];
    abort: AbortController | null;
    loadSeq: number;
  }

  const mountedModels = new Map<string, MountedModelEntry>();

  // --- Unified Surface-to-Subsurface 4D State (Meshes, Curtains, Tubular Paths, Cutaway, Depth Clip) ---
  let subsurfaceMode: SubsurfaceModeState = DEFAULT_SUBSURFACE_MODE_STATE;
  let depthClip: DepthClipConfig | null = null;
  const anisoFilter = gl ? getAnisotropicFilterConfig(gl) : null;

  interface GpuSubsurfaceMesh {
    readonly vao: WebGLVertexArrayObject;
    readonly vbo: WebGLBuffer;
    readonly triIbo: WebGLBuffer;
    readonly wireIbo: WebGLBuffer;
    readonly triIndexCount: number;
    readonly wireIndexCount: number;
  }

  interface MountedSurfaceMeshEntry {
    spec: SurfaceMeshSpec;
    data: ParsedSurfaceMeshData | null;
    buffers: AnchorRelativeMeshBuffers | null;
    gpuMesh: GpuSubsurfaceMesh | null;
    abort: AbortController | null;
    loadSeq: number;
  }

  interface GpuCurtainMesh {
    readonly vao: WebGLVertexArrayObject;
    readonly vbo: WebGLBuffer;
    readonly ibo: WebGLBuffer;
    readonly indexCount: number;
  }

  interface MountedCurtainEntry {
    spec: CurtainLayerSpec;
    buffers: CurtainMeshBuffers | null;
    gpuMesh: GpuCurtainMesh | null;
    texture: WebGLTexture | null;
    abort: AbortController | null;
    loadSeq: number;
  }

  interface GpuTubularMesh {
    readonly vao: WebGLVertexArrayObject;
    readonly vbo: WebGLBuffer;
    readonly ibo: WebGLBuffer;
    readonly indexCount: number;
  }

  interface MountedTubularEntry {
    spec: TubularPathSpec;
    buffers: TubularPathBuffers | null;
    gpuMesh: GpuTubularMesh | null;
  }

  interface MountedFluxEntry {
    spec: FluxOverlaySpec;
    buffers: FluxOverlayBuffers | null;
    gpuMesh: GpuTubularMesh | null;
  }

  interface MountedSatVolumeEntry {
    spec: SatVolumeSpec;
    buffers: SatVolumeBuffers | null;
    gpuMesh: GpuSubsurfaceMesh | null;
  }

  const surfaceMeshes = new Map<string, MountedSurfaceMeshEntry>();
  const curtainLayers = new Map<string, MountedCurtainEntry>();
  const tubularPaths = new Map<string, MountedTubularEntry>();
  const fluxOverlays = new Map<string, MountedFluxEntry>();
  const satVolumes = new Map<string, MountedSatVolumeEntry>();

  function disposeGpuSubsurfaceMesh(m: GpuSubsurfaceMesh | null): void {
    if (!m || !gl) return;
    try {
      gl.deleteVertexArray(m.vao);
      gl.deleteBuffer(m.vbo);
      gl.deleteBuffer(m.triIbo);
      gl.deleteBuffer(m.wireIbo);
    } catch {
      // Ignore if context lost.
    }
  }

  function disposeGpuCurtainMesh(m: GpuCurtainMesh | null): void {
    if (!m || !gl) return;
    try {
      gl.deleteVertexArray(m.vao);
      gl.deleteBuffer(m.vbo);
      gl.deleteBuffer(m.ibo);
    } catch {
      // Ignore if context lost.
    }
  }

  function disposeGpuTubularMesh(m: GpuTubularMesh | null): void {
    if (!m || !gl) return;
    try {
      gl.deleteVertexArray(m.vao);
      gl.deleteBuffer(m.vbo);
      gl.deleteBuffer(m.ibo);
    } catch {
      // Ignore if context lost.
    }
  }

  function uploadSurfaceMeshToGpu(buffers: AnchorRelativeMeshBuffers | null): GpuSubsurfaceMesh | null {
    if (!buffers || !gl || gl.isContextLost()) return null;
    const vao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    const triIbo = gl.createBuffer();
    const wireIbo = gl.createBuffer();
    if (!vao || !vbo || !triIbo || !wireIbo) {
      if (vao) gl.deleteVertexArray(vao);
      if (vbo) gl.deleteBuffer(vbo);
      if (triIbo) gl.deleteBuffer(triIbo);
      if (wireIbo) gl.deleteBuffer(wireIbo);
      return null;
    }
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, buffers.vertexData, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 44, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 44, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 44, 24);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, 44, 40);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, triIbo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, buffers.triangleIndices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, wireIbo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, buffers.wireframeIndices, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
    return {
      vao,
      vbo,
      triIbo,
      wireIbo,
      triIndexCount: buffers.triangleIndices.length,
      wireIndexCount: buffers.wireframeIndices.length,
    };
  }

  function uploadCurtainToGpu(buffers: CurtainMeshBuffers | null): GpuCurtainMesh | null {
    if (!buffers || !gl || gl.isContextLost()) return null;
    const vao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    const ibo = gl.createBuffer();
    if (!vao || !vbo || !ibo) {
      if (vao) gl.deleteVertexArray(vao);
      if (vbo) gl.deleteBuffer(vbo);
      if (ibo) gl.deleteBuffer(ibo);
      return null;
    }
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, buffers.vertexData, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 36, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 36, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 36, 24);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, 36, 32);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, buffers.triangleIndices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    return { vao, vbo, ibo, indexCount: buffers.triangleIndices.length };
  }

  function uploadTubularToGpu(buffers: TubularPathBuffers | null): GpuTubularMesh | null {
    if (!buffers || !gl || gl.isContextLost()) return null;
    const vao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    const ibo = gl.createBuffer();
    if (!vao || !vbo || !ibo) {
      if (vao) gl.deleteVertexArray(vao);
      if (vbo) gl.deleteBuffer(vbo);
      if (ibo) gl.deleteBuffer(ibo);
      return null;
    }
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, buffers.vertexData, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 44, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 44, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 44, 24);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, 44, 40);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, buffers.triangleIndices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    return { vao, vbo, ibo, indexCount: buffers.triangleIndices.length };
  }

  function uploadFluxToGpu(buffers: FluxOverlayBuffers | null): GpuTubularMesh | null {
    if (!buffers || !gl || gl.isContextLost()) return null;
    const vao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    const ibo = gl.createBuffer();
    if (!vao || !vbo || !ibo) {
      if (vao) gl.deleteVertexArray(vao);
      if (vbo) gl.deleteBuffer(vbo);
      if (ibo) gl.deleteBuffer(ibo);
      return null;
    }
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, buffers.vertexData, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 48, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 48, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 48, 24);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, 48, 40);
    gl.enableVertexAttribArray(4);
    gl.vertexAttribPointer(4, 1, gl.FLOAT, false, 48, 44);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, buffers.triangleIndices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    return { vao, vbo, ibo, indexCount: buffers.triangleIndices.length };
  }

  function uploadSatVolumeToGpu(buffers: SatVolumeBuffers | null): GpuSubsurfaceMesh | null {
    if (!buffers || !gl || gl.isContextLost()) return null;
    const vao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    const triIbo = gl.createBuffer();
    const wireIbo = gl.createBuffer();
    if (!vao || !vbo || !triIbo || !wireIbo) {
      if (vao) gl.deleteVertexArray(vao);
      if (vbo) gl.deleteBuffer(vbo);
      if (triIbo) gl.deleteBuffer(triIbo);
      if (wireIbo) gl.deleteBuffer(wireIbo);
      return null;
    }
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, buffers.vertexData, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 44, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 44, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 44, 24);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, 44, 40);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, triIbo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, buffers.triangleIndices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, wireIbo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, buffers.wireframeIndices, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
    return {
      vao,
      vbo,
      triIbo,
      wireIbo,
      triIndexCount: buffers.triangleIndices.length,
      wireIndexCount: buffers.wireframeIndices.length,
    };
  }

  function rebuildAllSubsurfaceGeometry(): void {
    const earthR = getBodyPhysicalRadiusKm("earth");
    for (const entry of surfaceMeshes.values()) {
      if (!entry.data) continue;
      disposeGpuSubsurfaceMesh(entry.gpuMesh);
      entry.buffers = buildSurfaceMeshBuffers(entry.data, entry.spec, subsurfaceMode, earthR);
      entry.gpuMesh = uploadSurfaceMeshToGpu(entry.buffers);
    }
    for (const entry of curtainLayers.values()) {
      disposeGpuCurtainMesh(entry.gpuMesh);
      entry.buffers = buildCurtainBuffers(entry.spec, subsurfaceMode, earthR);
      entry.gpuMesh = uploadCurtainToGpu(entry.buffers);
    }
    for (const entry of tubularPaths.values()) {
      disposeGpuTubularMesh(entry.gpuMesh);
      entry.buffers = buildTubularPathBuffers(
        entry.spec,
        subsurfaceMode,
        (lat, lon) => demSampler.sampleElevationM(lat, lon),
        earthR,
      );
      entry.gpuMesh = uploadTubularToGpu(entry.buffers);
    }
    for (const entry of fluxOverlays.values()) {
      disposeGpuTubularMesh(entry.gpuMesh);
      entry.buffers = buildFluxOverlayBuffers(
        entry.spec,
        subsurfaceMode,
        (lat, lon) => demSampler.sampleElevationM(lat, lon),
        earthR,
      );
      entry.gpuMesh = uploadFluxToGpu(entry.buffers);
    }
    for (const entry of satVolumes.values()) {
      disposeGpuSubsurfaceMesh(entry.gpuMesh);
      entry.buffers = buildSatVolumeBuffers(entry.spec, subsurfaceMode, earthR);
      entry.gpuMesh = uploadSatVolumeToGpu(entry.buffers);
    }
  }

  interface FabricPickCandidate {
    readonly event: FeatureSelectEvent;
    readonly screenX: number;
    readonly screenY: number;
    readonly radiusPx: number;
    readonly depthKm: number;
    readonly kind: "point" | "line" | "polygon" | "extrusion" | "model3d";
    readonly polygonRings?: readonly (readonly GeoJsonPosition[])[];
    readonly polylineScreenPts?: readonly (readonly [number, number])[];
    readonly modelBounds?: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] };
    readonly modelWorldRtc?: Float32Array;
    readonly modelCenterWorldKm?: Vec3d;
    readonly extrusionTopKm?: number;
  }

  let latestFabricPicks: readonly FabricPickCandidate[] = [];
  let lastHoveredKey = "";

  function sampleScaledElevationKm(latDeg: number, lonDeg: number): number {
    const hM = demSampler.sampleElevationM(latDeg, lonDeg);
    if (hM === null || !Number.isFinite(hM)) {
      return 0;
    }
    return (hM * demSampler.getVerticalExaggeration()) / 1000;
  }

  function resolveEffectiveAltitudeKm(
    latDeg: number,
    lonDeg: number,
    altM: number | undefined,
    mode: "clampToGround" | "relativeToGround" | "absolute" | undefined,
  ): number {
    const m = mode ?? "clampToGround";
    const safeAltM = typeof altM === "number" && Number.isFinite(altM) ? altM : 0;
    if (m === "absolute") {
      return computeEffectiveSubsurfaceElevM(safeAltM, subsurfaceMode) / 1000;
    }
    const groundKm = sampleScaledElevationKm(latDeg, lonDeg);
    if (m === "relativeToGround") {
      return groundKm + (safeAltM * subsurfaceMode.verticalExaggeration) / 1000;
    }
    return groundKm;
  }

  function disposeModelGpuPrims(prims: GpuGlbPrimitive[]): void {
    if (!gl) return;
    for (const p of prims) {
      try {
        gl.deleteVertexArray(p.vao);
        gl.deleteBuffer(p.posVbo);
        gl.deleteBuffer(p.normVbo);
        if (p.uvVbo) gl.deleteBuffer(p.uvVbo);
        if (p.colVbo) gl.deleteBuffer(p.colVbo);
        gl.deleteBuffer(p.ibo);
        if (p.texture) gl.deleteTexture(p.texture);
      } catch {
        // Ignore if context lost.
      }
    }
    prims.length = 0;
  }

  function uploadParsedGlbToGpu(parsed: ParsedGlbScene): GpuGlbPrimitive[] {
    if (!gl || gl.isContextLost()) {
      return [];
    }
    const out: GpuGlbPrimitive[] = [];
    for (const prim of parsed.primitives) {
      if (prim.indices.length === 0 || prim.vertexCount === 0) {
        continue;
      }
      const vao = gl.createVertexArray();
      const posVbo = gl.createBuffer();
      const normVbo = gl.createBuffer();
      const ibo = gl.createBuffer();
      if (!vao || !posVbo || !normVbo || !ibo) {
        if (vao) gl.deleteVertexArray(vao);
        if (posVbo) gl.deleteBuffer(posVbo);
        if (normVbo) gl.deleteBuffer(normVbo);
        if (ibo) gl.deleteBuffer(ibo);
        continue;
      }
      gl.bindVertexArray(vao);

      gl.bindBuffer(gl.ARRAY_BUFFER, posVbo);
      gl.bufferData(gl.ARRAY_BUFFER, prim.positions, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 12, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, normVbo);
      gl.bufferData(gl.ARRAY_BUFFER, prim.normals, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 12, 0);

      let uvVbo: WebGLBuffer | null = null;
      if (prim.texCoords) {
        uvVbo = gl.createBuffer();
        if (uvVbo) {
          gl.bindBuffer(gl.ARRAY_BUFFER, uvVbo);
          gl.bufferData(gl.ARRAY_BUFFER, prim.texCoords, gl.STATIC_DRAW);
          gl.enableVertexAttribArray(2);
          gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 8, 0);
        }
      } else {
        gl.disableVertexAttribArray(2);
        gl.vertexAttrib2f(2, 0, 0);
      }

      let colVbo: WebGLBuffer | null = null;
      if (prim.colors) {
        colVbo = gl.createBuffer();
        if (colVbo) {
          gl.bindBuffer(gl.ARRAY_BUFFER, colVbo);
          gl.bufferData(gl.ARRAY_BUFFER, prim.colors, gl.STATIC_DRAW);
          gl.enableVertexAttribArray(3);
          gl.vertexAttribPointer(3, 4, gl.FLOAT, false, 16, 0);
        }
      } else {
        gl.disableVertexAttribArray(3);
        gl.vertexAttrib4f(3, 1, 1, 1, 1);
      }

      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, prim.indices, gl.STATIC_DRAW);
      gl.bindVertexArray(null);

      const gpuPrim: GpuGlbPrimitive = {
        vao,
        posVbo,
        normVbo,
        uvVbo,
        colVbo,
        ibo,
        indexCount: prim.indices.length,
        material: prim.material,
        texture: null,
      };
      out.push(gpuPrim);

      if (prim.material.baseColorTexture && typeof createImageBitmap === "function") {
        const texData = prim.material.baseColorTexture;
        const copyBytes = new Uint8Array(texData.bytes.byteLength);
        copyBytes.set(texData.bytes);
        const blob = new Blob([copyBytes], { type: texData.mimeType || "image/png" });
        void createImageBitmap(blob)
          .then((bitmap) => {
            if (disposed || !gl || gl.isContextLost()) {
              bitmap.close();
              return;
            }
            const tex = gl.createTexture();
            if (tex) {
              gl.bindTexture(gl.TEXTURE_2D, tex);
              gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
              gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
              gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
              gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
              gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
              gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
              gl.generateMipmap(gl.TEXTURE_2D);
              if (anisoFilter) {
                gl.texParameterf(gl.TEXTURE_2D, anisoFilter.param, anisoFilter.level);
              }
              gl.bindTexture(gl.TEXTURE_2D, null);
              gpuPrim.texture = tex;
            }
            bitmap.close();
          })
          .catch(() => {
            // Gracefully fall back to baseColorFactor if embedded texture cannot decode.
          });
      }
    }
    return out;
  }

  // Cached heliocentric & moon orbit paths
  let orbitCacheEpochMs = Number.NaN;
  const heliocentricOrbitCache = new Map<string, readonly OrbitPathPoint[]>();
  const moonLocalOrbitCache = new Map<string, readonly OrbitPathPoint[]>();

  // Pooled DOM labels (zero innerHTML, zero GC churn)
  const labelPool: HTMLSpanElement[] = [];
  function getLabelNode(index: number): HTMLSpanElement {
    while (labelPool.length <= index) {
      const span = document.createElement("span");
      span.className = "pg-3d-label";
      span.hidden = true;
      labelLayer.append(span);
      labelPool.push(span);
    }
    return labelPool[index]!;
  }

  // --- WebGL2 Resources ---
  interface GpuResources {
    milkyWayProg: WebGLProgram;
    starProg: WebGLProgram;
    lineProg: WebGLProgram;
    arcProg: WebGLProgram;
    pointProg: WebGLProgram;
    planetProg: WebGLProgram;
    sunProg: WebGLProgram;
    tileProg: WebGLProgram;
    terrainPatchProg: WebGLProgram;
    fabricMeshProg: WebGLProgram;
    subsurfaceMeshProg: WebGLProgram;
    subsurfaceCurtainProg: WebGLProgram;
    subsurfaceLineProg: WebGLProgram;
    physicsFluxProg: WebGLProgram;
    physicsSatProg: WebGLProgram;
    atmoProg: WebGLProgram;
    cloudProg: WebGLProgram;
    ringProg: WebGLProgram;
    coronaProg: WebGLProgram;
    subsolarBeamProg: WebGLProgram;
    subsolarTrailProg: WebGLProgram;
    starVao: WebGLVertexArrayObject;
    starVbo: WebGLBuffer;
    sphereVao: WebGLVertexArrayObject;
    sphereVbo: WebGLBuffer;
    sphereIbo: WebGLBuffer;
    sphereIndexCount: number;
    patchVao: WebGLVertexArrayObject;
    patchVbo: WebGLBuffer;
    patchIbo: WebGLBuffer;
    patchIndexCount: number;
    dynTerrainVao: WebGLVertexArrayObject;
    dynTerrainVbo: WebGLBuffer;
    dynMeshVao: WebGLVertexArrayObject;
    dynMeshVbo: WebGLBuffer;
    ringVao: WebGLVertexArrayObject;
    ringVbo: WebGLBuffer;
    ringVertexCount: number;
    coneVao: WebGLVertexArrayObject;
    coneVbo: WebGLBuffer;
    coneIbo: WebGLBuffer;
    coneIndexCount: number;
    coronaVao: WebGLVertexArrayObject;
    coronaVbo: WebGLBuffer;
    dynLineVao: WebGLVertexArrayObject;
    dynLineVbo: WebGLBuffer;
    dynSubsurfaceLineVao: WebGLVertexArrayObject;
    dynSubsurfaceLineVbo: WebGLBuffer;
    dynArcVao: WebGLVertexArrayObject;
    dynArcVbo: WebGLBuffer;
    dynPointVao: WebGLVertexArrayObject;
    dynPointVbo: WebGLBuffer;
    dynTrailVao: WebGLVertexArrayObject;
    dynTrailVbo: WebGLBuffer;
    neutralTerrainTex: WebGLTexture;
    transparentBlackTex: WebGLTexture;
    tileManager: PlanetaryTileManager;
    customRasterManager: CustomRasterTileManager;
    liveSunManager: LiveSunTextureManager;
  }

  let gpu: GpuResources | null = null;

  function disposeGpuResources(): void {
    for (const entry of mountedModels.values()) {
      disposeModelGpuPrims(entry.gpuPrims);
    }
    for (const entry of surfaceMeshes.values()) {
      disposeGpuSubsurfaceMesh(entry.gpuMesh);
      entry.gpuMesh = null;
    }
    for (const entry of curtainLayers.values()) {
      disposeGpuCurtainMesh(entry.gpuMesh);
      entry.gpuMesh = null;
      if (entry.texture && gl) {
        try {
          gl.deleteTexture(entry.texture);
        } catch {
          // Ignore if context lost.
        }
        entry.texture = null;
      }
    }
    for (const entry of tubularPaths.values()) {
      disposeGpuTubularMesh(entry.gpuMesh);
      entry.gpuMesh = null;
    }
    for (const entry of fluxOverlays.values()) {
      disposeGpuTubularMesh(entry.gpuMesh);
      entry.gpuMesh = null;
    }
    for (const entry of satVolumes.values()) {
      disposeGpuSubsurfaceMesh(entry.gpuMesh);
      entry.gpuMesh = null;
    }
    if (!gpu || !gl) {
      gpu = null;
      return;
    }
    gpu.tileManager.dispose();
    gpu.customRasterManager.dispose();
    gpu.liveSunManager.dispose();
    gl.deleteTexture(gpu.neutralTerrainTex);
    gl.deleteTexture(gpu.transparentBlackTex);
    const progs = [
      gpu.milkyWayProg,
      gpu.starProg,
      gpu.lineProg,
      gpu.arcProg,
      gpu.pointProg,
      gpu.planetProg,
      gpu.sunProg,
      gpu.tileProg,
      gpu.terrainPatchProg,
      gpu.fabricMeshProg,
      gpu.subsurfaceMeshProg,
      gpu.subsurfaceCurtainProg,
      gpu.subsurfaceLineProg,
      gpu.physicsFluxProg,
      gpu.physicsSatProg,
      gpu.atmoProg,
      gpu.cloudProg,
      gpu.ringProg,
      gpu.coronaProg,
      gpu.subsolarBeamProg,
      gpu.subsolarTrailProg,
    ];
    for (const p of progs) {
      gl.deleteProgram(p);
    }
    const vaos = [
      gpu.starVao,
      gpu.sphereVao,
      gpu.patchVao,
      gpu.dynTerrainVao,
      gpu.dynMeshVao,
      gpu.ringVao,
      gpu.coneVao,
      gpu.coronaVao,
      gpu.dynLineVao,
      gpu.dynSubsurfaceLineVao,
      gpu.dynArcVao,
      gpu.dynPointVao,
      gpu.dynTrailVao,
    ];
    for (const v of vaos) {
      gl.deleteVertexArray(v);
    }
    const vbos = [
      gpu.starVbo,
      gpu.sphereVbo,
      gpu.sphereIbo,
      gpu.patchVbo,
      gpu.patchIbo,
      gpu.dynTerrainVbo,
      gpu.dynMeshVbo,
      gpu.ringVbo,
      gpu.coneVbo,
      gpu.coneIbo,
      gpu.coronaVbo,
      gpu.dynLineVbo,
      gpu.dynSubsurfaceLineVbo,
      gpu.dynArcVbo,
      gpu.dynPointVbo,
      gpu.dynTrailVbo,
    ];
    for (const b of vbos) {
      gl.deleteBuffer(b);
    }
    gpu = null;
  }

  function initGpuResources(): GpuResources | null {
    if (!gl || gl.isContextLost()) {
      return null;
    }
    const milkyWayProg = linkProgram(gl, MILKY_WAY_VS, MILKY_WAY_FS);
    const starProg = linkProgram(gl, STAR_VS, STAR_FS);
    const lineProg = linkProgram(gl, LINE_VS, LINE_FS);
    const arcProg = linkProgram(gl, ARC_VS, ARC_FS);
    const pointProg = linkProgram(gl, POINT_VS, POINT_FS);
    const planetProg = linkProgram(gl, PLANET_VS, PLANET_FS);
    const sunProg = linkProgram(gl, SUN_VS, SUN_FS);
    const tileProg = linkProgram(gl, TILE_PATCH_VS, TILE_PATCH_FS);
    const terrainPatchProg = linkProgram(gl, TERRAIN_PATCH_VS, TERRAIN_PATCH_FS);
    const fabricMeshProg = linkProgram(gl, FABRIC_MESH_VS, FABRIC_MESH_FS);
    const subsurfaceMeshProg = linkProgram(gl, SUBSURFACE_MESH_VS, SUBSURFACE_MESH_FS);
    const subsurfaceCurtainProg = linkProgram(gl, SUBSURFACE_CURTAIN_VS, SUBSURFACE_CURTAIN_FS);
    const subsurfaceLineProg = linkProgram(gl, SUBSURFACE_LINE_VS, SUBSURFACE_LINE_FS);
    const physicsFluxProg = linkProgram(gl, PHYSICS_FLUX_VS, PHYSICS_FLUX_FS);
    const physicsSatProg = linkProgram(gl, PHYSICS_SAT_VS, PHYSICS_SAT_FS);
    const atmoProg = linkProgram(gl, ATMO_VS, ATMO_FS);
    const cloudProg = linkProgram(gl, CLOUD_VS, CLOUD_FS);
    const ringProg = linkProgram(gl, RING_VS, RING_FS);
    const coronaProg = linkProgram(gl, CORONA_VS, CORONA_FS);
    const subsolarBeamProg = linkProgram(gl, SUBSOLAR_BEAM_VS, SUBSOLAR_BEAM_FS);
    const subsolarTrailProg = linkProgram(gl, SUBSOLAR_TRAIL_VS, SUBSOLAR_TRAIL_FS);
    if (
      !milkyWayProg ||
      !starProg ||
      !lineProg ||
      !arcProg ||
      !pointProg ||
      !planetProg ||
      !sunProg ||
      !tileProg ||
      !terrainPatchProg ||
      !fabricMeshProg ||
      !subsurfaceMeshProg ||
      !subsurfaceCurtainProg ||
      !subsurfaceLineProg ||
      !physicsFluxProg ||
      !physicsSatProg ||
      !atmoProg ||
      !cloudProg ||
      !ringProg ||
      !coronaProg ||
      !subsolarBeamProg ||
      !subsolarTrailProg
    ) {
      return null;
    }

    // 1. Starfield VAO
    const starVao = gl.createVertexArray()!;
    const starVbo = gl.createBuffer()!;
    gl.bindVertexArray(starVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, starVbo);
    gl.bufferData(gl.ARRAY_BUFFER, starData, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 28, 12);

    // 2. Unit UV Sphere VAO (48x72 silky smooth planetary & atmosphere silhouette)
    const sphereGeom = buildUvSphereGeometry(48, 72);
    const sphereVao = gl.createVertexArray()!;
    const sphereVbo = gl.createBuffer()!;
    const sphereIbo = gl.createBuffer()!;
    gl.bindVertexArray(sphereVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, sphereVbo);
    gl.bufferData(gl.ARRAY_BUFFER, sphereGeom.verts, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 12, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, sphereIbo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, sphereGeom.indices, gl.STATIC_DRAW);

    // 3. Quadtree Tile Patch Grid VAO (16x16 per spherical patch)
    const patchGeom = buildPatchGridGeometry(16);
    const patchVao = gl.createVertexArray()!;
    const patchVbo = gl.createBuffer()!;
    const patchIbo = gl.createBuffer()!;
    gl.bindVertexArray(patchVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, patchVbo);
    gl.bufferData(gl.ARRAY_BUFFER, patchGeom.uvs, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, patchIbo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, patchGeom.indices, gl.STATIC_DRAW);

    // 4. Planetary Ring VAO
    const ringGeom = buildRingGeometry(128);
    const ringVao = gl.createVertexArray()!;
    const ringVbo = gl.createBuffer()!;
    gl.bindVertexArray(ringVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, ringVbo);
    gl.bufferData(gl.ARRAY_BUFFER, ringGeom.data, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 12, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 12, 8);

    // 4b. Volumetric 3D Tapered Solar Spotlight Cone VAO (48 circumferential x 12 axial rings)
    const coneGeom = buildVolumetricConeGeometry(48, 12);
    const coneVao = gl.createVertexArray()!;
    const coneVbo = gl.createBuffer()!;
    const coneIbo = gl.createBuffer()!;
    gl.bindVertexArray(coneVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, coneVbo);
    gl.bufferData(gl.ARRAY_BUFFER, coneGeom.data, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 12, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 12, 8);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, coneIbo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, coneGeom.indices, gl.STATIC_DRAW);

    // 5. Corona & Sky Dome Fullscreen Quad VAO
    const coronaVao = gl.createVertexArray()!;
    const coronaVbo = gl.createBuffer()!;
    gl.bindVertexArray(coronaVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, coronaVbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);

    // 6. Dynamic Lines VAO
    const dynLineVao = gl.createVertexArray()!;
    const dynLineVbo = gl.createBuffer()!;
    gl.bindVertexArray(dynLineVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, dynLineVbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 12, 0);

    // 6a. Dynamic Subsurface Depth-Clipped 3D Lines VAO (pos3 + elevM1 = 16 bytes)
    const dynSubsurfaceLineVao = gl.createVertexArray()!;
    const dynSubsurfaceLineVbo = gl.createBuffer()!;
    gl.bindVertexArray(dynSubsurfaceLineVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, dynSubsurfaceLineVbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 16, 12);

    // 6b. Dynamic Smooth 96-Segment Geodesic Arc VAO (pos3 + arcT1 = 16 bytes)
    const dynArcVao = gl.createVertexArray()!;
    const dynArcVbo = gl.createBuffer()!;
    gl.bindVertexArray(dynArcVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, dynArcVbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 16, 12);

    // 7. Dynamic Points VAO (pos3, color4, size1 = 8 floats = 32 bytes)
    const dynPointVao = gl.createVertexArray()!;
    const dynPointVbo = gl.createBuffer()!;
    gl.bindVertexArray(dynPointVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, dynPointVbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 32, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 32, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 32, 28);

    // 8. Dynamic Displaced Terrain Patch VAO (localDir3, elevKm1, localNorm3, gridUv2 = 9 floats = 36 bytes)
    const dynTerrainVao = gl.createVertexArray()!;
    const dynTerrainVbo = gl.createBuffer()!;
    gl.bindVertexArray(dynTerrainVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, dynTerrainVbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 36, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 36, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 36, 16);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 2, gl.FLOAT, false, 36, 28);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, patchIbo);

    // 9. Dynamic Fabric GeoJSON Mesh VAO (pos3, norm3, uv2, color4 = 12 floats = 48 bytes)
    const dynMeshVao = gl.createVertexArray()!;
    const dynMeshVbo = gl.createBuffer()!;
    gl.bindVertexArray(dynMeshVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, dynMeshVbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 48, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 48, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 48, 24);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 4, gl.FLOAT, false, 48, 32);

    // 10. Dynamic Subsolar Painted Surface Ribbon VAO (localDir3, edge1, alpha1 = 5 floats = 20 bytes)
    const dynTrailVao = gl.createVertexArray()!;
    const dynTrailVbo = gl.createBuffer()!;
    gl.bindVertexArray(dynTrailVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, dynTrailVbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 20, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 20, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 20, 16);
    subsolarTrailDirty = true;

    gl.bindVertexArray(null);

    const tileManager = createPlanetaryTileManager(gl, () => {
      // Tile upload triggers crisp next frame seamlessly
    });
    const customRasterManager = createCustomRasterTileManager(gl);
    const neutralTerrainTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, neutralTerrainTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      1,
      1,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      new Uint8Array([92, 114, 102, 255]),
    );
    const transparentBlackTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, transparentBlackTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      1,
      1,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      new Uint8Array([0, 0, 0, 0]),
    );
    gl.bindTexture(gl.TEXTURE_2D, null);
    // Pre-warm root z=1 tiles for Earth day imagery AND NASA VIIRS Black Marble night city lights
    tileManager.warmBaseTiles("earth", basemapMode, utcImageryDate);
    tileManager.warmNightLightsBaseTiles();
    const liveSunManager = createLiveSunTextureManager(gl, liveSunChannel, liveSunApiBaseUrl, () => {
      if (!running && !disposed) {
        renderFrame(0);
      }
    });

    return {
      milkyWayProg,
      starProg,
      lineProg,
      arcProg,
      pointProg,
      planetProg,
      sunProg,
      tileProg,
      terrainPatchProg,
      fabricMeshProg,
      subsurfaceMeshProg,
      subsurfaceCurtainProg,
      subsurfaceLineProg,
      physicsFluxProg,
      physicsSatProg,
      atmoProg,
      cloudProg,
      ringProg,
      coronaProg,
      subsolarBeamProg,
      subsolarTrailProg,
      starVao,
      starVbo,
      sphereVao,
      sphereVbo,
      sphereIbo,
      sphereIndexCount: sphereGeom.indices.length,
      patchVao,
      patchVbo,
      patchIbo,
      patchIndexCount: patchGeom.indices.length,
      dynTerrainVao,
      dynTerrainVbo,
      dynMeshVao,
      dynMeshVbo,
      ringVao,
      ringVbo,
      ringVertexCount: ringGeom.vertexCount,
      coneVao,
      coneVbo,
      coneIbo,
      coneIndexCount: coneGeom.indexCount,
      coronaVao,
      coronaVbo,
      dynLineVao,
      dynLineVbo,
      dynSubsurfaceLineVao,
      dynSubsurfaceLineVbo,
      dynArcVao,
      dynArcVbo,
      dynPointVao,
      dynPointVbo,
      dynTrailVao,
      dynTrailVbo,
      neutralTerrainTex,
      transparentBlackTex,
      tileManager,
      customRasterManager,
      liveSunManager,
    };
  }

  gpu = initGpuResources();

  const onWebGlContextLost = (ev: Event): void => {
    ev.preventDefault();
    void recoverWebGlContextLoss(1, 0);
    gpu?.tileManager.dispose();
    gpu?.customRasterManager.dispose();
    gpu?.liveSunManager.dispose();
    for (const entry of mountedModels.values()) {
      entry.gpuPrims = [];
    }
    for (const entry of surfaceMeshes.values()) {
      entry.gpuMesh = null;
    }
    for (const entry of curtainLayers.values()) {
      entry.gpuMesh = null;
      entry.texture = null;
    }
    for (const entry of tubularPaths.values()) {
      entry.gpuMesh = null;
    }
    for (const entry of fluxOverlays.values()) {
      entry.gpuMesh = null;
    }
    for (const entry of satVolumes.values()) {
      entry.gpuMesh = null;
    }
    gpu = null;
    callbacks.onContextLost?.();
  };
  const onWebGlContextRestored = (): void => {
    gpu = initGpuResources();
    for (const entry of mountedModels.values()) {
      if (entry.parsed) {
        entry.gpuPrims = uploadParsedGlbToGpu(entry.parsed);
      }
    }
    for (const entry of surfaceMeshes.values()) {
      if (entry.buffers) {
        entry.gpuMesh = uploadSurfaceMeshToGpu(entry.buffers);
      }
    }
    for (const entry of curtainLayers.values()) {
      if (entry.buffers) {
        entry.gpuMesh = uploadCurtainToGpu(entry.buffers);
      }
      if (entry.spec.textureUrl) {
        void loadCurtainTexture(entry);
      }
    }
    for (const entry of tubularPaths.values()) {
      if (entry.buffers) {
        entry.gpuMesh = uploadTubularToGpu(entry.buffers);
      }
    }
    for (const entry of fluxOverlays.values()) {
      if (entry.buffers) {
        entry.gpuMesh = uploadFluxToGpu(entry.buffers);
      }
    }
    for (const entry of satVolumes.values()) {
      if (entry.buffers) {
        entry.gpuMesh = uploadSatVolumeToGpu(entry.buffers);
      }
    }
    callbacks.onContextRestored?.();
  };
  canvas.addEventListener("webglcontextlost", onWebGlContextLost);
  canvas.addEventListener("webglcontextrestored", onWebGlContextRestored);

  function refreshOrbitCachesIfNeeded(epochMs: number): void {
    if (Number.isFinite(orbitCacheEpochMs) && Math.abs(epochMs - orbitCacheEpochMs) < 30 * 86_400_000) {
      return;
    }
    orbitCacheEpochMs = epochMs;
    const atUtc = new Date(epochMs);
    heliocentricOrbitCache.clear();
    moonLocalOrbitCache.clear();
    for (const meta of SOLAR_SYSTEM_BODIES) {
      if (meta.id === "sun") continue;
      if (meta.kind === "moon") {
        moonLocalOrbitCache.set(meta.id, sampleMoonLocalOrbitPath(meta.id, atUtc, 192));
      } else {
        heliocentricOrbitCache.set(meta.id, sampleBodyOrbitPath(meta.id, atUtc, meta.kind === "spacecraft" ? 128 : 256));
      }
    }
  }

  function resize(): void {
    if (disposed) return;
    cssWidth = Math.max(240, hostContainer.clientWidth || window.innerWidth || 1280);
    cssHeight = Math.max(180, hostContainer.clientHeight || window.innerHeight || 720);
    dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(cssWidth * dpr);
    canvas.height = Math.round(cssHeight * dpr);
    if (gl && !gl.isContextLost()) {
      gl.viewport(0, 0, canvas.width, canvas.height);
    }
  }

  // --- Drawing Helpers ---

  function drawLineStripRtc(
    g: WebGL2RenderingContext,
    res: GpuResources,
    vp: Float32Array,
    ptsRtc: Float32Array,
    color: readonly [number, number, number, number],
    mode: number = g.LINE_STRIP,
  ): void {
    if (ptsRtc.length < 6) return;
    g.useProgram(res.lineProg);
    g.uniformMatrix4fv(g.getUniformLocation(res.lineProg, "uViewProj"), false, vp);
    g.uniform4f(g.getUniformLocation(res.lineProg, "uColor"), color[0], color[1], color[2], color[3]);
    g.bindVertexArray(res.dynLineVao);
    g.bindBuffer(gl!.ARRAY_BUFFER, res.dynLineVbo);
    g.bufferData(g.ARRAY_BUFFER, ptsRtc, g.DYNAMIC_DRAW);
    g.drawArrays(mode, 0, ptsRtc.length / 3);
  }

  function drawArcStripRtc(
    g: WebGL2RenderingContext,
    res: GpuResources,
    vp: Float32Array,
    arcData: Float32Array,
    color: readonly [number, number, number, number],
    dashed: boolean,
    refDistKm: number,
  ): void {
    if (arcData.length < 8) return;
    g.useProgram(res.arcProg);
    g.uniformMatrix4fv(g.getUniformLocation(res.arcProg, "uViewProj"), false, vp);
    g.uniform4f(g.getUniformLocation(res.arcProg, "uColor"), color[0], color[1], color[2], color[3]);
    g.uniform1i(g.getUniformLocation(res.arcProg, "uDashed"), dashed ? 1 : 0);
    g.uniform1f(g.getUniformLocation(res.arcProg, "uPulse"), pulsePhase);
    g.uniform1f(g.getUniformLocation(res.arcProg, "uRefDistKm"), refDistKm);
    g.bindVertexArray(res.dynArcVao);
    g.bindBuffer(g.ARRAY_BUFFER, res.dynArcVbo);
    g.bufferData(g.ARRAY_BUFFER, arcData, g.DYNAMIC_DRAW);
    g.drawArrays(g.LINE_STRIP, 0, arcData.length / 4);
  }

  function drawPointsRtc(
    g: WebGL2RenderingContext,
    res: GpuResources,
    vp: Float32Array,
    data: Float32Array,
    pointStyle: 0 | 1 = 0,
  ): void {
    if (data.length < 8) return;
    g.useProgram(res.pointProg);
    g.uniformMatrix4fv(g.getUniformLocation(res.pointProg, "uViewProj"), false, vp);
    g.uniform1f(g.getUniformLocation(res.pointProg, "uDpr"), dpr);
    g.uniform1i(g.getUniformLocation(res.pointProg, "uPointStyle"), pointStyle);
    g.bindVertexArray(res.dynPointVao);
    g.bindBuffer(g.ARRAY_BUFFER, res.dynPointVbo);
    g.bufferData(g.ARRAY_BUFFER, data, g.DYNAMIC_DRAW);
    g.drawArrays(g.POINTS, 0, data.length / 8);
  }

  function applySurfaceCutoutUniforms(
    g: WebGL2RenderingContext,
    prog: WebGLProgram,
    isEarthSurface: boolean,
  ): void {
    const active = isEarthSurface && subsurfaceMode.enabled;
    const opacity = active ? subsurfaceMode.surfaceOpacity : 1.0;
    g.uniform1f(g.getUniformLocation(prog, "uSurfaceOpacity"), opacity);
    if (!active) {
      g.uniform1i(g.getUniformLocation(prog, "uCutoutMode"), 0);
      g.uniform1i(g.getUniformLocation(prog, "uCutoutPolyCount"), 0);
      return;
    }
    const poly = subsurfaceMode.clipPolygon;
    const bounds = subsurfaceMode.clipBounds;
    if (poly && poly.length >= 3) {
      const n = Math.min(MAX_CLIP_POLYGON_VERTICES, poly.length);
      const flat = new Float32Array((MAX_CLIP_POLYGON_VERTICES + 1) * 2);
      let w = Number.POSITIVE_INFINITY;
      let s = Number.POSITIVE_INFINITY;
      let e = Number.NEGATIVE_INFINITY;
      let north = Number.NEGATIVE_INFINITY;
      for (let i = 0; i < n; i += 1) {
        const lonRad = poly[i]![0] * DEG2RAD;
        const latRad = poly[i]![1] * DEG2RAD;
        flat[i * 2] = lonRad;
        flat[i * 2 + 1] = latRad;
        if (lonRad < w) w = lonRad;
        if (lonRad > e) e = lonRad;
        if (latRad < s) s = latRad;
        if (latRad > north) north = latRad;
      }
      // Close ring at slot [n] so GLSL iterates strictly constant-indexed pairs (uCutoutPoly[i], uCutoutPoly[i+1])
      flat[n * 2] = flat[0]!;
      flat[n * 2 + 1] = flat[1]!;
      if (bounds) {
        w = Math.max(w, bounds[0] * DEG2RAD);
        s = Math.max(s, bounds[1] * DEG2RAD);
        e = Math.min(e, bounds[2] * DEG2RAD);
        north = Math.min(north, bounds[3] * DEG2RAD);
      }
      g.uniform1i(g.getUniformLocation(prog, "uCutoutMode"), 2);
      g.uniform4f(g.getUniformLocation(prog, "uCutoutBounds"), w, s, e, north);
      g.uniform1i(g.getUniformLocation(prog, "uCutoutPolyCount"), n);
      g.uniform2fv(g.getUniformLocation(prog, "uCutoutPoly"), flat);
    } else if (bounds) {
      g.uniform1i(g.getUniformLocation(prog, "uCutoutMode"), 1);
      g.uniform4f(
        g.getUniformLocation(prog, "uCutoutBounds"),
        bounds[0] * DEG2RAD,
        bounds[1] * DEG2RAD,
        bounds[2] * DEG2RAD,
        bounds[3] * DEG2RAD,
      );
      g.uniform1i(g.getUniformLocation(prog, "uCutoutPolyCount"), 0);
    } else {
      g.uniform1i(g.getUniformLocation(prog, "uCutoutMode"), 0);
      g.uniform1i(g.getUniformLocation(prog, "uCutoutPolyCount"), 0);
    }
  }

  function applyDepthClipUniforms(g: WebGL2RenderingContext, prog: WebGLProgram): void {
    const minVal =
      depthClip && typeof depthClip.minElevM === "number" && Number.isFinite(depthClip.minElevM)
        ? depthClip.minElevM
        : -1e9;
    const maxVal =
      depthClip && typeof depthClip.maxElevM === "number" && Number.isFinite(depthClip.maxElevM)
        ? depthClip.maxElevM
        : 1e9;
    const enabled =
      depthClip !== null &&
      ((typeof depthClip.minElevM === "number" && Number.isFinite(depthClip.minElevM)) ||
        (typeof depthClip.maxElevM === "number" && Number.isFinite(depthClip.maxElevM)));
    g.uniform1i(g.getUniformLocation(prog, "uDepthClipEnabled"), enabled ? 1 : 0);
    g.uniform1f(g.getUniformLocation(prog, "uDepthClipMin"), minVal);
    g.uniform1f(g.getUniformLocation(prog, "uDepthClipMax"), maxVal);
  }

  function drawSubsurfaceLineStripRtc(
    g: WebGL2RenderingContext,
    res: GpuResources,
    vp: Float32Array,
    ptsElevRtc: Float32Array,
    color: readonly [number, number, number, number],
    mode: number = g.LINE_STRIP,
  ): void {
    if (ptsElevRtc.length < 8) return;
    g.useProgram(res.subsurfaceLineProg);
    g.uniformMatrix4fv(g.getUniformLocation(res.subsurfaceLineProg, "uViewProj"), false, vp);
    g.uniform4f(g.getUniformLocation(res.subsurfaceLineProg, "uColor"), color[0], color[1], color[2], color[3]);
    applyDepthClipUniforms(g, res.subsurfaceLineProg);
    g.bindVertexArray(res.dynSubsurfaceLineVao);
    g.bindBuffer(g.ARRAY_BUFFER, res.dynSubsurfaceLineVbo);
    g.bufferData(g.ARRAY_BUFFER, ptsElevRtc, g.DYNAMIC_DRAW);
    g.drawArrays(mode, 0, ptsElevRtc.length / 4);
  }

  function drawSubsurfaceLayers(
    g: WebGL2RenderingContext,
    res: GpuResources,
    vp: Float32Array,
    bodyPosKm: Vec3d,
    basis: Basis3d,
    sunDir: Vec3d,
    frame: TwinCameraFrame,
  ): void {
    if (
      surfaceMeshes.size === 0 &&
      curtainLayers.size === 0 &&
      tubularPaths.size === 0 &&
      fluxOverlays.size === 0 &&
      satVolumes.size === 0
    ) {
      return;
    }

    const normalMat = buildSubsurfaceNormalMatrix(basis);

    const drawPass = (translucentPass: boolean): void => {
      g.enable(g.DEPTH_TEST);
      g.depthFunc(g.LEQUAL);
      g.depthMask(!translucentPass);
      g.disable(g.CULL_FACE);
      if (translucentPass) {
        g.enable(g.BLEND);
        g.blendFunc(g.SRC_ALPHA, g.ONE_MINUS_SRC_ALPHA);
      }

      // 1. Subsurface Meshes (geological horizons, fault surfaces, ore shells, aquifers)
      if (surfaceMeshes.size > 0) {
        g.useProgram(res.subsurfaceMeshProg);
        g.uniformMatrix4fv(g.getUniformLocation(res.subsurfaceMeshProg, "uViewProj"), false, vp);
        g.uniformMatrix3fv(g.getUniformLocation(res.subsurfaceMeshProg, "uNormalMat"), false, normalMat);
        g.uniform3f(g.getUniformLocation(res.subsurfaceMeshProg, "uSunDir"), sunDir.x, sunDir.y, sunDir.z);
        applyDepthClipUniforms(g, res.subsurfaceMeshProg);

        const uModelRtcLoc = g.getUniformLocation(res.subsurfaceMeshProg, "uModelRtc");
        const uOpacityLoc = g.getUniformLocation(res.subsurfaceMeshProg, "uOpacity");
        const uIsWireLoc = g.getUniformLocation(res.subsurfaceMeshProg, "uIsWireframe");
        const uWireColLoc = g.getUniformLocation(res.subsurfaceMeshProg, "uWireframeColor");

        for (const entry of surfaceMeshes.values()) {
          if (entry.spec.visible === false || !entry.buffers || !entry.gpuMesh) continue;
          if (!isWithinTemporalWindow(simTimeMs, entry.spec.visibleFrom, entry.spec.visibleUntil)) continue;
          const opacity = Math.max(0, Math.min(1, entry.spec.opacity ?? 0.92));
          if (opacity <= 0.002) continue;
          const isTrans = opacity < 0.99;
          if (isTrans !== translucentPass) continue;

          const modelRtc = buildSubsurfaceModelRtcMatrix(entry.buffers.anchorLocalKm, bodyPosKm, basis, frame.eyeKm);
          g.uniformMatrix4fv(uModelRtcLoc, false, modelRtc);
          g.uniform1f(uOpacityLoc, opacity);
          g.uniform1i(uIsWireLoc, 0);

          g.bindVertexArray(entry.gpuMesh.vao);
          g.bindBuffer(g.ELEMENT_ARRAY_BUFFER, entry.gpuMesh.triIbo);
          g.drawElements(g.TRIANGLES, entry.gpuMesh.triIndexCount, g.UNSIGNED_INT, 0);

          if (entry.spec.wireframe && entry.gpuMesh.wireIndexCount > 0) {
            const wireRgba = parseRgbaColor(entry.spec.wireframeColor, [0.95, 0.98, 1.0, 0.42]);
            g.uniform1i(uIsWireLoc, 1);
            g.uniform4f(uWireColLoc, wireRgba[0], wireRgba[1], wireRgba[2], wireRgba[3]);
            g.bindBuffer(g.ELEMENT_ARRAY_BUFFER, entry.gpuMesh.wireIbo);
            g.drawElements(g.LINES, entry.gpuMesh.wireIndexCount, g.UNSIGNED_INT, 0);
            g.bindBuffer(g.ELEMENT_ARRAY_BUFFER, entry.gpuMesh.triIbo);
          }
        }
      }

      // 2. Vertical Curtain Layers (seismic / GPR / resistivity cross-sections with GPU liveMask)
      if (curtainLayers.size > 0) {
        g.useProgram(res.subsurfaceCurtainProg);
        g.uniformMatrix4fv(g.getUniformLocation(res.subsurfaceCurtainProg, "uViewProj"), false, vp);
        g.uniformMatrix3fv(g.getUniformLocation(res.subsurfaceCurtainProg, "uNormalMat"), false, normalMat);
        g.uniform3f(g.getUniformLocation(res.subsurfaceCurtainProg, "uSunDir"), sunDir.x, sunDir.y, sunDir.z);
        g.uniform1i(g.getUniformLocation(res.subsurfaceCurtainProg, "uCurtainTex"), 0);
        applyDepthClipUniforms(g, res.subsurfaceCurtainProg);

        const uModelRtcLoc = g.getUniformLocation(res.subsurfaceCurtainProg, "uModelRtc");
        const uColorLoc = g.getUniformLocation(res.subsurfaceCurtainProg, "uColor");
        const uOpacityLoc = g.getUniformLocation(res.subsurfaceCurtainProg, "uOpacity");
        const uHasTexLoc = g.getUniformLocation(res.subsurfaceCurtainProg, "uHasTex");
        const uLiveMaskEnabledLoc = g.getUniformLocation(res.subsurfaceCurtainProg, "uLiveMaskEnabled");
        const uMaskMinAlphaLoc = g.getUniformLocation(res.subsurfaceCurtainProg, "uMaskMinAlpha");
        const uMaskLumaMinLoc = g.getUniformLocation(res.subsurfaceCurtainProg, "uMaskLumaMin");
        const uMaskLumaMaxLoc = g.getUniformLocation(res.subsurfaceCurtainProg, "uMaskLumaMax");
        const uMaskInvertLoc = g.getUniformLocation(res.subsurfaceCurtainProg, "uMaskInvert");
        const uMaskURangeLoc = g.getUniformLocation(res.subsurfaceCurtainProg, "uMaskURange");
        const uMaskVRangeLoc = g.getUniformLocation(res.subsurfaceCurtainProg, "uMaskVRange");

        for (const entry of curtainLayers.values()) {
          if (entry.spec.visible === false || !entry.buffers || !entry.gpuMesh) continue;
          if (!isWithinTemporalWindow(simTimeMs, entry.spec.visibleFrom, entry.spec.visibleUntil)) continue;
          const opacity = Math.max(0, Math.min(1, entry.spec.opacity ?? 0.92));
          if (opacity <= 0.002) continue;
          const isTrans = opacity < 0.99 || entry.texture !== null;
          if (isTrans !== translucentPass) continue;

          const modelRtc = buildSubsurfaceModelRtcMatrix(entry.buffers.anchorLocalKm, bodyPosKm, basis, frame.eyeKm);
          const colRgba = parseRgbaColor(entry.spec.color, entry.texture ? [1, 1, 1, 1] : [0.22, 0.78, 0.96, 1]);
          const mask = normalizeCurtainLiveMask(entry.spec.liveMask);

          g.uniformMatrix4fv(uModelRtcLoc, false, modelRtc);
          g.uniform4f(uColorLoc, colRgba[0], colRgba[1], colRgba[2], colRgba[3]);
          g.uniform1f(uOpacityLoc, opacity);
          g.uniform1i(uLiveMaskEnabledLoc, mask.enabled ? 1 : 0);
          g.uniform1f(uMaskMinAlphaLoc, mask.minAlpha);
          g.uniform1f(uMaskLumaMinLoc, mask.lumaMin);
          g.uniform1f(uMaskLumaMaxLoc, mask.lumaMax);
          g.uniform1i(uMaskInvertLoc, mask.invert ? 1 : 0);
          g.uniform2f(uMaskURangeLoc, mask.uRange[0], mask.uRange[1]);
          g.uniform2f(uMaskVRangeLoc, mask.vRange[0], mask.vRange[1]);

          if (entry.texture) {
            g.activeTexture(g.TEXTURE0);
            g.bindTexture(g.TEXTURE_2D, entry.texture);
            g.uniform1i(uHasTexLoc, 1);
          } else {
            g.uniform1i(uHasTexLoc, 0);
          }

          g.bindVertexArray(entry.gpuMesh.vao);
          g.drawElements(g.TRIANGLES, entry.gpuMesh.indexCount, g.UNSIGNED_INT, 0);
        }
      }

      // 3. 3D Parallel-Transport Tubular Paths (boreholes, wells, tunnels, directional pipelines)
      if (tubularPaths.size > 0) {
        g.useProgram(res.subsurfaceMeshProg);
        g.uniformMatrix4fv(g.getUniformLocation(res.subsurfaceMeshProg, "uViewProj"), false, vp);
        g.uniformMatrix3fv(g.getUniformLocation(res.subsurfaceMeshProg, "uNormalMat"), false, normalMat);
        g.uniform3f(g.getUniformLocation(res.subsurfaceMeshProg, "uSunDir"), sunDir.x, sunDir.y, sunDir.z);
        applyDepthClipUniforms(g, res.subsurfaceMeshProg);

        const uModelRtcLoc = g.getUniformLocation(res.subsurfaceMeshProg, "uModelRtc");
        const uOpacityLoc = g.getUniformLocation(res.subsurfaceMeshProg, "uOpacity");
        const uIsWireLoc = g.getUniformLocation(res.subsurfaceMeshProg, "uIsWireframe");

        for (const entry of tubularPaths.values()) {
          if (entry.spec.visible === false || !entry.buffers || !entry.gpuMesh) continue;
          if (!isWithinTemporalWindow(simTimeMs, entry.spec.visibleFrom, entry.spec.visibleUntil)) continue;
          const opacity = Math.max(0, Math.min(1, entry.spec.opacity ?? 1.0));
          if (opacity <= 0.002) continue;
          const isTrans = opacity < 0.99;
          if (isTrans !== translucentPass) continue;

          const modelRtc = buildSubsurfaceModelRtcMatrix(entry.buffers.anchorLocalKm, bodyPosKm, basis, frame.eyeKm);
          g.uniformMatrix4fv(uModelRtcLoc, false, modelRtc);
          g.uniform1f(uOpacityLoc, opacity);
          g.uniform1i(uIsWireLoc, 0);

          g.bindVertexArray(entry.gpuMesh.vao);
          g.drawElements(g.TRIANGLES, entry.gpuMesh.indexCount, g.UNSIGNED_INT, 0);
        }
      }

      // 4. Animated Physical Flux Overlays (electrons, heat, fluid, molecules, photons)
      if (fluxOverlays.size > 0 && translucentPass) {
        g.useProgram(res.physicsFluxProg);
        g.uniformMatrix4fv(g.getUniformLocation(res.physicsFluxProg, "uViewProj"), false, vp);
        g.uniformMatrix3fv(g.getUniformLocation(res.physicsFluxProg, "uNormalMat"), false, normalMat);
        g.uniform3f(g.getUniformLocation(res.physicsFluxProg, "uSunDir"), sunDir.x, sunDir.y, sunDir.z);
        g.uniform1f(g.getUniformLocation(res.physicsFluxProg, "uTime"), pulsePhase);
        applyDepthClipUniforms(g, res.physicsFluxProg);

        const uModelRtcLoc = g.getUniformLocation(res.physicsFluxProg, "uModelRtc");
        const uFlowSpeedLoc = g.getUniformLocation(res.physicsFluxProg, "uFlowSpeed");
        const uPulseFreqLoc = g.getUniformLocation(res.physicsFluxProg, "uPulseFreq");
        const uPulseSharpLoc = g.getUniformLocation(res.physicsFluxProg, "uPulseSharpness");
        const uPulseAccentLoc = g.getUniformLocation(res.physicsFluxProg, "uPulseAccent");
        const uOpacityLoc = g.getUniformLocation(res.physicsFluxProg, "uOpacity");

        for (const entry of fluxOverlays.values()) {
          if (entry.spec.visible === false || !entry.buffers || !entry.gpuMesh) continue;
          if (!isWithinTemporalWindow(simTimeMs, entry.spec.visibleFrom, entry.spec.visibleUntil)) continue;
          const opacity = Math.max(0, Math.min(1, entry.spec.opacity ?? 0.94));
          if (opacity <= 0.002) continue;

          const modelRtc = buildSubsurfaceModelRtcMatrix(entry.buffers.anchorLocalKm, bodyPosKm, basis, frame.eyeKm);
          const acc = entry.buffers.pulseAccentRgba;
          g.uniformMatrix4fv(uModelRtcLoc, false, modelRtc);
          g.uniform1f(uFlowSpeedLoc, entry.buffers.pulseSpeed);
          g.uniform1f(uPulseFreqLoc, entry.buffers.pulseFrequency);
          g.uniform1f(uPulseSharpLoc, entry.buffers.pulseSharpness);
          g.uniform4f(uPulseAccentLoc, acc[0], acc[1], acc[2], acc[3]);
          g.uniform1f(uOpacityLoc, opacity);

          g.bindVertexArray(entry.gpuMesh.vao);
          g.drawElements(g.TRIANGLES, entry.gpuMesh.indexCount, g.UNSIGNED_INT, 0);
        }
      }

      // 5. 3D SAT Volumes & Underground Corridor X-Ray Boxes
      if (satVolumes.size > 0 && translucentPass) {
        g.useProgram(res.physicsSatProg);
        g.uniformMatrix4fv(g.getUniformLocation(res.physicsSatProg, "uViewProj"), false, vp);
        g.uniformMatrix3fv(g.getUniformLocation(res.physicsSatProg, "uNormalMat"), false, normalMat);
        g.uniform3f(g.getUniformLocation(res.physicsSatProg, "uSunDir"), sunDir.x, sunDir.y, sunDir.z);
        g.uniform1f(g.getUniformLocation(res.physicsSatProg, "uTime"), pulsePhase);
        applyDepthClipUniforms(g, res.physicsSatProg);

        const uModelRtcLoc = g.getUniformLocation(res.physicsSatProg, "uModelRtc");
        const uOpacityLoc = g.getUniformLocation(res.physicsSatProg, "uOpacity");
        const uXrayLoc = g.getUniformLocation(res.physicsSatProg, "uXray");
        const uIsClashLoc = g.getUniformLocation(res.physicsSatProg, "uIsClash");
        const uIsWireLoc = g.getUniformLocation(res.physicsSatProg, "uIsWireframe");
        const uWireColLoc = g.getUniformLocation(res.physicsSatProg, "uWireframeColor");

        for (const entry of satVolumes.values()) {
          if (entry.spec.visible === false || !entry.buffers || !entry.gpuMesh) continue;
          if (!isWithinTemporalWindow(simTimeMs, entry.spec.visibleFrom, entry.spec.visibleUntil)) continue;
          const isXray = entry.spec.xray === true;
          const isClash = entry.buffers.status === "clash";
          const opacity = Math.max(0, Math.min(1, entry.spec.opacity ?? (isXray ? 0.34 : 0.42)));
          if (opacity <= 0.002) continue;

          const modelRtc = buildSubsurfaceModelRtcMatrix(entry.buffers.anchorLocalKm, bodyPosKm, basis, frame.eyeKm);
          g.uniformMatrix4fv(uModelRtcLoc, false, modelRtc);
          g.uniform1f(uOpacityLoc, opacity);
          g.uniform1i(uXrayLoc, isXray ? 1 : 0);
          g.uniform1i(uIsClashLoc, isClash ? 1 : 0);
          g.uniform1i(uIsWireLoc, 0);

          g.bindVertexArray(entry.gpuMesh.vao);
          g.bindBuffer(g.ELEMENT_ARRAY_BUFFER, entry.gpuMesh.triIbo);
          g.drawElements(g.TRIANGLES, entry.gpuMesh.triIndexCount, g.UNSIGNED_INT, 0);

          if (entry.spec.wireframe !== false && entry.gpuMesh.wireIndexCount > 0) {
            const w = entry.buffers.wireRgba;
            g.uniform1i(uIsWireLoc, 1);
            g.uniform1f(uOpacityLoc, Math.min(1, opacity + 0.55));
            g.uniform4f(uWireColLoc, w[0], w[1], w[2], w[3]);
            g.bindBuffer(g.ELEMENT_ARRAY_BUFFER, entry.gpuMesh.wireIbo);
            g.drawElements(g.LINES, entry.gpuMesh.wireIndexCount, g.UNSIGNED_INT, 0);
            g.bindBuffer(g.ELEMENT_ARRAY_BUFFER, entry.gpuMesh.triIbo);
          }

          // When X-Ray mode is explicitly requested, draw subtle through-terrain X-Ray edges so
          // deep underground corridors remain legible even under opaque terrain surfaces.
          if (isXray && entry.spec.wireframe !== false && entry.gpuMesh.wireIndexCount > 0) {
            const w = entry.buffers.wireRgba;
            g.depthFunc(g.GREATER);
            g.uniform1i(uIsWireLoc, 1);
            g.uniform1f(uOpacityLoc, Math.min(0.7, opacity + 0.25));
            g.uniform4f(uWireColLoc, w[0], w[1], w[2], w[3] * 0.72);
            g.bindBuffer(g.ELEMENT_ARRAY_BUFFER, entry.gpuMesh.wireIbo);
            g.drawElements(g.LINES, entry.gpuMesh.wireIndexCount, g.UNSIGNED_INT, 0);
            g.bindBuffer(g.ELEMENT_ARRAY_BUFFER, entry.gpuMesh.triIbo);
            g.depthFunc(g.LEQUAL);
          }
        }
      }
    };

    drawPass(false);
    drawPass(true);
    g.depthMask(true);
    g.bindVertexArray(null);
  }

  function drawProceduralBody(
    g: WebGL2RenderingContext,
    res: GpuResources,
    vp: Float32Array,
    centerRtc: Vec3d,
    radiusKm: number,
    basis: Basis3d,
    sunDir: Vec3d,
    meta: SolarBodyMetadata | null,
    styleId: number,
  ): void {
    const baseRgb = hexToRgbFloat(meta?.color ?? "#94a3b8");
    const accRgb = hexToRgbFloat(meta?.accentColor ?? "#e2e8f0");
    g.useProgram(res.planetProg);
    g.uniformMatrix4fv(g.getUniformLocation(res.planetProg, "uViewProj"), false, vp);
    g.uniform3f(g.getUniformLocation(res.planetProg, "uCenterRtc"), centerRtc.x, centerRtc.y, centerRtc.z);
    g.uniform1f(g.getUniformLocation(res.planetProg, "uRadiusKm"), radiusKm);
    g.uniform3f(g.getUniformLocation(res.planetProg, "uEast0"), basis.east0.x, basis.east0.y, basis.east0.z);
    g.uniform3f(g.getUniformLocation(res.planetProg, "uEast90"), basis.east90.x, basis.east90.y, basis.east90.z);
    g.uniform3f(g.getUniformLocation(res.planetProg, "uPole"), basis.pole.x, basis.pole.y, basis.pole.z);
    g.uniform3f(g.getUniformLocation(res.planetProg, "uBaseColor"), baseRgb[0], baseRgb[1], baseRgb[2]);
    g.uniform3f(g.getUniformLocation(res.planetProg, "uAccentColor"), accRgb[0], accRgb[1], accRgb[2]);
    g.uniform3f(g.getUniformLocation(res.planetProg, "uSunDir"), sunDir.x, sunDir.y, sunDir.z);
    g.uniform1i(g.getUniformLocation(res.planetProg, "uStyleId"), styleId);
    g.uniform1i(g.getUniformLocation(res.planetProg, "uSubsolarEnabled"), styleId === 2 && subsolarSpotlightEnabled ? 1 : 0);
    g.uniform1i(
      g.getUniformLocation(res.planetProg, "uSubsolarYearBand"),
      styleId === 2 && subsolarPaintEnabled && subsolarTrailIsYearSweep ? 1 : 0,
    );
    g.uniform1f(g.getUniformLocation(res.planetProg, "uTime"), pulsePhase);
    applySurfaceCutoutUniforms(g, res.planetProg, styleId === 2);

    g.bindVertexArray(res.sphereVao);
    g.drawElements(g.TRIANGLES, res.sphereIndexCount, g.UNSIGNED_SHORT, 0);
  }

  function drawSunSphere(
    g: WebGL2RenderingContext,
    res: GpuResources,
    vp: Float32Array,
    centerRtc: Vec3d,
    radiusKm: number,
    basis: Basis3d,
    obsBasis: SolarObserverHemisphereBasis,
  ): void {
    const binding = res.liveSunManager.getRenderBinding();
    g.useProgram(res.sunProg);
    g.uniformMatrix4fv(g.getUniformLocation(res.sunProg, "uViewProj"), false, vp);
    g.uniform3f(g.getUniformLocation(res.sunProg, "uCenterRtc"), centerRtc.x, centerRtc.y, centerRtc.z);
    g.uniform1f(g.getUniformLocation(res.sunProg, "uRadiusKm"), radiusKm);
    g.uniform3f(g.getUniformLocation(res.sunProg, "uEast0"), basis.east0.x, basis.east0.y, basis.east0.z);
    g.uniform3f(g.getUniformLocation(res.sunProg, "uEast90"), basis.east90.x, basis.east90.y, basis.east90.z);
    g.uniform3f(g.getUniformLocation(res.sunProg, "uPole"), basis.pole.x, basis.pole.y, basis.pole.z);
    g.uniform3f(g.getUniformLocation(res.sunProg, "uSunObsDir"), obsBasis.dir.x, obsBasis.dir.y, obsBasis.dir.z);
    g.uniform3f(g.getUniformLocation(res.sunProg, "uSunObsRight"), obsBasis.right.x, obsBasis.right.y, obsBasis.right.z);
    g.uniform3f(g.getUniformLocation(res.sunProg, "uSunObsNorth"), obsBasis.north.x, obsBasis.north.y, obsBasis.north.z);
    g.uniform3f(g.getUniformLocation(res.sunProg, "uSolarPole"), obsBasis.solarPole.x, obsBasis.solarPole.y, obsBasis.solarPole.z);
    g.uniform1f(g.getUniformLocation(res.sunProg, "uTime"), pulsePhase);
    g.uniform1i(g.getUniformLocation(res.sunProg, "uLiveSunEnabled"), binding.enabled ? 1 : 0);
    g.uniform1i(g.getUniformLocation(res.sunProg, "uSunChannelId"), binding.channelId);
    g.uniform1f(g.getUniformLocation(res.sunProg, "uSunFrameBlend"), binding.blend);
    g.uniform1f(g.getUniformLocation(res.sunProg, "uDiskRadiusCropped"), binding.croppedDiskRadiusUv);

    g.activeTexture(g.TEXTURE0);
    g.bindTexture(g.TEXTURE_2D, binding.texA ?? res.transparentBlackTex);
    g.uniform1i(g.getUniformLocation(res.sunProg, "uSunTexA"), 0);

    g.activeTexture(g.TEXTURE1);
    g.bindTexture(g.TEXTURE_2D, binding.texB ?? res.transparentBlackTex);
    g.uniform1i(g.getUniformLocation(res.sunProg, "uSunTexB"), 1);

    g.bindVertexArray(res.sphereVao);
    g.drawElements(g.TRIANGLES, res.sphereIndexCount, g.UNSIGNED_SHORT, 0);
  }

  function getOrBuildTerrainPatch(
    tile: SelectedQuadtreeTile,
    radiusKm: number,
    demMaxZ: number,
  ): { readonly vertices: Float32Array; readonly hasElevation: boolean } {
    const key = `${tile.z}/${tile.x}/${tile.y}:${demVersion}`;
    const cached = demPatchCache.get(key);
    if (cached) {
      return cached;
    }
    const built = buildDisplacedTilePatchGeometry(
      tile,
      16,
      radiusKm,
      (lat, lon) => demSampler.sampleElevationM(lat, lon, Math.min(demMaxZ, tile.z)),
      demSampler.getVerticalExaggeration(),
    );
    const entry = { vertices: built.vertices, hasElevation: built.hasElevation };
    demPatchCache.set(key, entry);
    if (demPatchCache.size > 96) {
      const oldest = demPatchCache.keys().next().value;
      if (oldest !== undefined) {
        demPatchCache.delete(oldest);
      }
    }
    return entry;
  }

  function drawTiledPlanetarySurface(
    g: WebGL2RenderingContext,
    res: GpuResources,
    vp: Float32Array,
    bodyId: TiledBodyId,
    bodyPosKm: Vec3d,
    centerRtc: Vec3d,
    radiusKm: number,
    basis: Basis3d,
    sunDir: Vec3d,
    frame: TwinCameraFrame,
  ): void {
    const maxZ = Math.min(MAX_TILE_ZOOM, getMaxTileZoom(bodyId, basemapMode));
    const tileFrame: TwinCameraFrame = {
      ...frame,
      focusBodyId: bodyId,
      focusPosKm: bodyPosKm,
      focusRadiusKm: radiusKm,
      focusBasis: basis,
    };
    const hasEarthDem = bodyId === "earth" && demSampler.getConfig() !== null;
    const tiles = selectVisibleQuadtreeTiles({
      frame: tileFrame,
      bodyPosKm,
      bodyRadiusKm: radiusKm,
      viewportWidth: cssWidth,
      viewportHeight: cssHeight,
      maxZoom: maxZ,
      maxTiles: 64,
      ...(hasEarthDem
        ? {
            sampleElevationM: (latDeg: number, lonDeg: number) => demSampler.sampleElevationM(latDeg, lonDeg),
            verticalExaggeration: demSampler.getVerticalExaggeration(),
          }
        : {}),
    });
    res.tileManager.ensureTilesQueued(bodyId, basemapMode, utcImageryDate, tiles);
    const useNightLights = bodyId === "earth" && basemapMode === "satellite";
    if (useNightLights) {
      res.tileManager.ensureNightLightsQueued(tiles);
    }

    const bodyMode =
      bodyId === "moon"
        ? 3
        : bodyId === "mars"
          ? 4
          : basemapMode === "light"
            ? 1
            : basemapMode === "satellite"
              ? 2
              : 0;

    const demConfig = bodyId === "earth" ? demSampler.getConfig() : null;
    const demMinZ = demConfig ? Math.max(0, Math.floor(demConfig.minZoom ?? 0)) : 0;
    const demMaxZ = demConfig ? Math.max(demMinZ, Math.floor(demConfig.maxZoom ?? 14)) : 14;
    const visibleRasters =
      bodyId === "earth"
        ? [...customRasterLayers.values()]
            .filter((layer) => layer.visible !== false && (layer.opacity ?? 1) > 0.001)
            .sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0) || a.id.localeCompare(b.id))
        : [];

    if (demConfig) {
      for (const tile of tiles) {
        if (!doesTileIntersectBounds(tile, demConfig.bounds)) continue;
        let dz = tile.z;
        let dx = tile.x;
        let dy = tile.y;
        if (dz > demMaxZ) {
          const shift = dz - demMaxZ;
          dz = demMaxZ;
          dx >>= shift;
          dy >>= shift;
        }
        if (dz >= demMinZ) {
          void demSampler.prefetchTile(dz, dx, dy);
        }
      }
    }

    for (const layer of visibleRasters) {
      res.customRasterManager.ensureTilesQueued(layer, tiles);
    }

    const useTerrainShader = bodyId === "earth" && (demConfig !== null || visibleRasters.length > 0);
    const adaptiveLiftKm = Math.min(radiusKm * 0.0006, Math.max(0.001, frame.altitudeKm * 0.0008));

    if (!useTerrainShader) {
      g.useProgram(res.tileProg);
      g.uniformMatrix4fv(g.getUniformLocation(res.tileProg, "uViewProj"), false, vp);
      g.uniform3f(g.getUniformLocation(res.tileProg, "uCenterRtc"), centerRtc.x, centerRtc.y, centerRtc.z);
      g.uniform1f(g.getUniformLocation(res.tileProg, "uRadiusKm"), radiusKm);
      g.uniform1f(g.getUniformLocation(res.tileProg, "uPatchLiftKm"), adaptiveLiftKm);
      g.uniform3f(g.getUniformLocation(res.tileProg, "uEast0"), basis.east0.x, basis.east0.y, basis.east0.z);
      g.uniform3f(g.getUniformLocation(res.tileProg, "uEast90"), basis.east90.x, basis.east90.y, basis.east90.z);
      g.uniform3f(g.getUniformLocation(res.tileProg, "uPole"), basis.pole.x, basis.pole.y, basis.pole.z);
      g.uniform3f(g.getUniformLocation(res.tileProg, "uSunDir"), sunDir.x, sunDir.y, sunDir.z);
      g.uniform1i(g.getUniformLocation(res.tileProg, "uBodyMode"), bodyMode);
      g.uniform1i(g.getUniformLocation(res.tileProg, "uSubsolarEnabled"), bodyId === "earth" && subsolarSpotlightEnabled ? 1 : 0);
      g.uniform1i(
        g.getUniformLocation(res.tileProg, "uSubsolarYearBand"),
        bodyId === "earth" && subsolarPaintEnabled && subsolarTrailIsYearSweep ? 1 : 0,
      );
      g.uniform1i(g.getUniformLocation(res.tileProg, "uTileTex"), 0);
      g.uniform1i(g.getUniformLocation(res.tileProg, "uNightTex"), 1);
      applySurfaceCutoutUniforms(g, res.tileProg, bodyId === "earth");

      const uBoundsLoc = g.getUniformLocation(res.tileProg, "uBounds");
      const uUvRectLoc = g.getUniformLocation(res.tileProg, "uUvRect");
      const uNightUvRectLoc = g.getUniformLocation(res.tileProg, "uNightUvRect");
      const uHasNightTexLoc = g.getUniformLocation(res.tileProg, "uHasNightTex");
      g.bindVertexArray(res.patchVao);

      for (const tile of tiles) {
        const resolved = res.tileManager.resolveTexture(bodyId, basemapMode, utcImageryDate, tile.z, tile.x, tile.y);
        if (!resolved) {
          continue;
        }
        g.activeTexture(g.TEXTURE0);
        g.bindTexture(g.TEXTURE_2D, resolved.texture);
        g.activeTexture(g.TEXTURE1);
        const resolvedNight = useNightLights ? res.tileManager.resolveNightLightsTexture(tile.z, tile.x, tile.y) : null;
        if (resolvedNight) {
          g.bindTexture(g.TEXTURE_2D, resolvedNight.texture);
          g.uniform4f(
            uNightUvRectLoc,
            resolvedNight.uv.u0,
            resolvedNight.uv.v0,
            resolvedNight.uv.u1,
            resolvedNight.uv.v1,
          );
          g.uniform1i(uHasNightTexLoc, 1);
        } else {
          g.bindTexture(g.TEXTURE_2D, res.transparentBlackTex);
          g.uniform4f(uNightUvRectLoc, 0, 0, 1, 1);
          g.uniform1i(uHasNightTexLoc, 0);
        }
        g.uniform4f(
          uBoundsLoc,
          tile.lonMin * DEG2RAD,
          tile.lonMax * DEG2RAD,
          mercatorY(tile.latMax),
          mercatorY(tile.latMin),
        );
        g.uniform4f(uUvRectLoc, resolved.uv.u0, resolved.uv.v0, resolved.uv.u1, resolved.uv.v1);
        g.drawElements(g.TRIANGLES, res.patchIndexCount, g.UNSIGNED_SHORT, 0);
      }
      g.activeTexture(g.TEXTURE0);
      return;
    }

    // Displaced DEM terrain + custom raster compositing pass on Earth
    g.useProgram(res.terrainPatchProg);
    g.uniformMatrix4fv(g.getUniformLocation(res.terrainPatchProg, "uViewProj"), false, vp);
    g.uniform3f(g.getUniformLocation(res.terrainPatchProg, "uCenterRtc"), centerRtc.x, centerRtc.y, centerRtc.z);
    g.uniform1f(g.getUniformLocation(res.terrainPatchProg, "uRadiusKm"), radiusKm);
    g.uniform3f(g.getUniformLocation(res.terrainPatchProg, "uEast0"), basis.east0.x, basis.east0.y, basis.east0.z);
    g.uniform3f(g.getUniformLocation(res.terrainPatchProg, "uEast90"), basis.east90.x, basis.east90.y, basis.east90.z);
    g.uniform3f(g.getUniformLocation(res.terrainPatchProg, "uPole"), basis.pole.x, basis.pole.y, basis.pole.z);
    g.uniform3f(g.getUniformLocation(res.terrainPatchProg, "uSunDir"), sunDir.x, sunDir.y, sunDir.z);
    g.uniform1i(g.getUniformLocation(res.terrainPatchProg, "uSubsolarEnabled"), bodyId === "earth" && subsolarSpotlightEnabled ? 1 : 0);
    g.uniform1i(
      g.getUniformLocation(res.terrainPatchProg, "uSubsolarYearBand"),
      bodyId === "earth" && subsolarPaintEnabled && subsolarTrailIsYearSweep ? 1 : 0,
    );
    g.uniform1i(g.getUniformLocation(res.terrainPatchProg, "uTileTex"), 0);
    g.uniform1i(g.getUniformLocation(res.terrainPatchProg, "uNightTex"), 1);
    applySurfaceCutoutUniforms(g, res.terrainPatchProg, bodyId === "earth");

    const uPatchLiftLoc = g.getUniformLocation(res.terrainPatchProg, "uPatchLiftKm");
    const uUvRectLoc = g.getUniformLocation(res.terrainPatchProg, "uUvRect");
    const uNightUvRectLoc = g.getUniformLocation(res.terrainPatchProg, "uNightUvRect");
    const uHasNightTexLoc = g.getUniformLocation(res.terrainPatchProg, "uHasNightTex");
    const uBodyModeLoc = g.getUniformLocation(res.terrainPatchProg, "uBodyMode");
    const uOpacityLoc = g.getUniformLocation(res.terrainPatchProg, "uOpacity");
    const uUseClipLoc = g.getUniformLocation(res.terrainPatchProg, "uUseClip");
    const uClipBoundsLoc = g.getUniformLocation(res.terrainPatchProg, "uClipBounds");

    g.bindVertexArray(res.dynTerrainVao);
    g.bindBuffer(g.ARRAY_BUFFER, res.dynTerrainVbo);

    // 1. Base Earth tiles with DEM radial displacement & sunlit hillshading
    g.uniform1i(uBodyModeLoc, bodyMode);
    g.uniform1f(uOpacityLoc, 1.0);
    g.uniform1i(uUseClipLoc, 0);

    for (const tile of tiles) {
      const patch = getOrBuildTerrainPatch(tile, radiusKm, demMaxZ);
      const resolved = res.tileManager.resolveTexture(bodyId, basemapMode, utcImageryDate, tile.z, tile.x, tile.y);
      if (!resolved && !patch.hasElevation) {
        continue;
      }
      g.bufferData(g.ARRAY_BUFFER, patch.vertices, g.DYNAMIC_DRAW);
      g.uniform1f(uPatchLiftLoc, patch.hasElevation ? 0 : adaptiveLiftKm);
      g.activeTexture(g.TEXTURE0);
      if (resolved) {
        g.bindTexture(g.TEXTURE_2D, resolved.texture);
        g.uniform4f(uUvRectLoc, resolved.uv.u0, resolved.uv.v0, resolved.uv.u1, resolved.uv.v1);
      } else {
        g.bindTexture(g.TEXTURE_2D, res.neutralTerrainTex);
        g.uniform4f(uUvRectLoc, 0, 0, 1, 1);
      }
      g.activeTexture(g.TEXTURE1);
      const resolvedNight = useNightLights ? res.tileManager.resolveNightLightsTexture(tile.z, tile.x, tile.y) : null;
      if (resolvedNight) {
        g.bindTexture(g.TEXTURE_2D, resolvedNight.texture);
        g.uniform4f(
          uNightUvRectLoc,
          resolvedNight.uv.u0,
          resolvedNight.uv.v0,
          resolvedNight.uv.u1,
          resolvedNight.uv.v1,
        );
        g.uniform1i(uHasNightTexLoc, 1);
      } else {
        g.bindTexture(g.TEXTURE_2D, res.transparentBlackTex);
        g.uniform4f(uNightUvRectLoc, 0, 0, 1, 1);
        g.uniform1i(uHasNightTexLoc, 0);
      }
      g.drawElements(g.TRIANGLES, res.patchIndexCount, g.UNSIGNED_SHORT, 0);
    }
    g.activeTexture(g.TEXTURE0);

    // 2. Custom Raster Overlay Layers (zIndex-ordered, bounds-clipped, draped over displaced terrain)
    if (visibleRasters.length > 0) {
      g.enable(g.BLEND);
      g.blendFunc(g.SRC_ALPHA, g.ONE_MINUS_SRC_ALPHA);
      g.depthMask(false);
      g.uniform1i(uBodyModeLoc, 5);

      for (let layerIdx = 0; layerIdx < visibleRasters.length; layerIdx += 1) {
        const layer = visibleRasters[layerIdx]!;
        const opacity = Math.max(0, Math.min(1, layer.opacity ?? 1));
        g.uniform1f(uOpacityLoc, opacity);
        if (layer.bounds) {
          g.uniform1i(uUseClipLoc, 1);
          g.uniform4f(
            uClipBoundsLoc,
            layer.bounds[0] * DEG2RAD,
            layer.bounds[1] * DEG2RAD,
            layer.bounds[2] * DEG2RAD,
            layer.bounds[3] * DEG2RAD,
          );
        } else {
          g.uniform1i(uUseClipLoc, 0);
        }

        const layerLiftKm = adaptiveLiftKm + 0.0012 * (layerIdx + 1);
        for (const tile of tiles) {
          if (!doesTileIntersectBounds(tile, layer.bounds)) {
            continue;
          }
          const resolved = res.customRasterManager.resolveTexture(layer, tile.z, tile.x, tile.y);
          if (!resolved) {
            continue;
          }
          const patch = getOrBuildTerrainPatch(tile, radiusKm, demMaxZ);
          g.bufferData(g.ARRAY_BUFFER, patch.vertices, g.DYNAMIC_DRAW);
          g.uniform1f(uPatchLiftLoc, patch.hasElevation ? 0.0012 * (layerIdx + 1) : layerLiftKm);
          g.bindTexture(g.TEXTURE_2D, resolved.texture);
          g.uniform4f(uUvRectLoc, resolved.uv.u0, resolved.uv.v0, resolved.uv.u1, resolved.uv.v1);
          g.drawElements(g.TRIANGLES, res.patchIndexCount, g.UNSIGNED_SHORT, 0);
        }
      }
      g.depthMask(true);
    }
  }

  function renderFabricOverlaysAndModels(
    g: WebGL2RenderingContext,
    res: GpuResources,
    vp: Float32Array,
    bodyPosKm: Vec3d,
    basis: Basis3d,
    radiusKm: number,
    sunDir: Vec3d,
    frame: TwinCameraFrame,
    fabricPicksOut: FabricPickCandidate[],
  ): void {
    const camFromBody = vec3Normalize(vec3Sub(frame.eyeKm, bodyPosKm));
    const surfaceBaseLiftKm =
      demSampler.getConfig() === null
        ? Math.min(radiusKm * 0.0006, Math.max(0.001, frame.altitudeKm * 0.0008))
        : 0;
    const overlayClearanceKm = Math.max(0.004, frame.altitudeKm * 0.0006);
    const meshVerts: number[] = [];
    const pointVerts: number[] = [];
    const lineBatches: Array<{ readonly pts: Float32Array; readonly color: readonly [number, number, number, number] }> = [];
    const subsurfaceLineBatches: Array<{ readonly pts: Float32Array; readonly color: readonly [number, number, number, number] }> = [];

    const pushMeshTri = (
      a: Vec3d,
      b: Vec3d,
      c: Vec3d,
      n: Vec3d,
      col: readonly [number, number, number, number],
    ): void => {
      meshVerts.push(
        a.x, a.y, a.z, n.x, n.y, n.z, 0, 0, col[0], col[1], col[2], col[3],
        b.x, b.y, b.z, n.x, n.y, n.z, 0, 0, col[0], col[1], col[2], col[3],
        c.x, c.y, c.z, n.x, n.y, n.z, 0, 0, col[0], col[1], col[2], col[3],
      );
    };

    const resolveFeatureExtrudeM = (overlay: GeoJsonOverlaySpec, feat: GeoJsonFeature): number => {
      const propName = overlay.style?.extrudeHeightProperty;
      if (propName && feat.properties && Object.hasOwn(feat.properties, propName)) {
        const raw = feat.properties[propName];
        if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
          return raw;
        }
      }
      const fixed = overlay.style?.extrudeHeightM;
      return typeof fixed === "number" && Number.isFinite(fixed) && fixed > 0 ? fixed : 0;
    };

    const processGeometry = (
      overlay: GeoJsonOverlaySpec,
      feat: GeoJsonFeature,
      geom: GeoJsonGeometry,
      featureId: string | null,
      props: Record<string, unknown>,
    ): void => {
      const style = overlay.style;
      const opacity = Math.max(0, Math.min(1, style?.opacity ?? 0.78));
      const fillRgba = parseRgbaColor(style?.fillColor, [0.22, 0.74, 0.97, 1.0]);
      const strokeRgba = parseRgbaColor(style?.strokeColor, [0.49, 0.83, 0.99, 1.0]);
      const pointRgba = parseRgbaColor(style?.pointColor, [0.96, 0.62, 0.04, 1.0]);
      const pointPx = Math.max(4, Math.min(28, style?.pointRadiusPx ?? 10));
      const altMode = style?.altitudeMode ?? "clampToGround";
      const pickable = overlay.pickable !== false;
      const exag = demSampler.getVerticalExaggeration();

      if (geom.type === "GeometryCollection") {
        for (const sub of geom.geometries) {
          processGeometry(overlay, feat, sub, featureId, props);
        }
        return;
      }

      if (geom.type === "Point" || geom.type === "MultiPoint") {
        const coordsList = geom.type === "Point" ? [geom.coordinates] : geom.coordinates;
        for (const pos of coordsList) {
          const lon = pos[0];
          const lat = pos[1];
          if (typeof lon !== "number" || typeof lat !== "number" || !Number.isFinite(lon) || !Number.isFinite(lat)) {
            continue;
          }
          const altKm = resolveEffectiveAltitudeKm(lat, lon, pos[2], altMode) + surfaceBaseLiftKm + overlayClearanceKm;
          const worldPt = surfaceLatLonToWorldKm(bodyPosKm, basis, radiusKm, lon, lat, altKm);
          const rtc = vec3Sub(worldPt, frame.eyeKm);
          pointVerts.push(rtc.x, rtc.y, rtc.z, pointRgba[0], pointRgba[1], pointRgba[2], pointRgba[3] * opacity, pointPx);
          if (pickable) {
            const dir = vec3Normalize(vec3Sub(worldPt, bodyPosKm));
            if (vec3Dot(dir, camFromBody) > 0.02) {
              const proj = projectWorldKmToScreen(worldPt, frame, cssWidth, cssHeight);
              if (proj.visible) {
                fabricPicksOut.push({
                  kind: "point",
                  screenX: proj.x,
                  screenY: proj.y,
                  radiusPx: Math.max(12, pointPx + 4),
                  depthKm: proj.depthKm,
                  event: {
                    layerId: overlay.id,
                    featureId,
                    kind: "geojson",
                    properties: props,
                    lngLat: [lon, lat],
                    elevationM: demSampler.sampleElevationM(lat, lon),
                  },
                });
              }
            }
          }
        }
        return;
      }

      if (geom.type === "LineString" || geom.type === "MultiLineString") {
        const lines = geom.type === "LineString" ? [geom.coordinates] : geom.coordinates;
        const isTrue3dLine = altMode === "absolute" || altMode === "relativeToGround";
        for (const line of lines) {
          if (line.length < 2) continue;
          const rtcPts: number[] = [];
          const rtcElevPts: number[] = [];
          const screenPts: [number, number][] = [];
          let sumLon = 0;
          let sumLat = 0;
          let sumElevM = 0;
          let validCount = 0;
          let minDepth = Number.POSITIVE_INFINITY;
          for (const pos of line) {
            const lon = pos[0];
            const lat = pos[1];
            if (typeof lon !== "number" || typeof lat !== "number" || !Number.isFinite(lon) || !Number.isFinite(lat)) {
              continue;
            }
            const rawZ = typeof pos[2] === "number" && Number.isFinite(pos[2]) ? pos[2] : undefined;
            const groundM = demSampler.sampleElevationM(lat, lon) ?? 0;
            const resolvedElevM =
              altMode === "absolute"
                ? (rawZ ?? 0)
                : altMode === "relativeToGround"
                  ? groundM + (rawZ ?? 0)
                  : groundM;
            const altKm = isTrue3dLine
              ? resolveEffectiveAltitudeKm(lat, lon, rawZ, altMode)
              : resolveEffectiveAltitudeKm(lat, lon, rawZ, altMode) + surfaceBaseLiftKm + overlayClearanceKm;
            const worldPt = surfaceLatLonToWorldKm(bodyPosKm, basis, radiusKm, lon, lat, altKm);
            const rtc = vec3Sub(worldPt, frame.eyeKm);
            if (isTrue3dLine) {
              rtcElevPts.push(rtc.x, rtc.y, rtc.z, resolvedElevM);
            } else {
              rtcPts.push(rtc.x, rtc.y, rtc.z);
            }
            sumLon += lon;
            sumLat += lat;
            sumElevM += resolvedElevM;
            validCount += 1;
            const proj = projectWorldKmToScreen(worldPt, frame, cssWidth, cssHeight);
            if (proj.visible) {
              screenPts.push([proj.x, proj.y]);
              if (proj.depthKm < minDepth) minDepth = proj.depthKm;
            }
          }
          const lineColor: readonly [number, number, number, number] = [
            strokeRgba[0],
            strokeRgba[1],
            strokeRgba[2],
            Math.min(1, strokeRgba[3] * opacity + 0.15),
          ];
          if (isTrue3dLine && rtcElevPts.length >= 8) {
            subsurfaceLineBatches.push({
              pts: new Float32Array(rtcElevPts),
              color: lineColor,
            });
          } else if (rtcPts.length >= 6) {
            lineBatches.push({
              pts: new Float32Array(rtcPts),
              color: lineColor,
            });
          }
          if (pickable && validCount > 0 && screenPts.length >= 2) {
            const avgLon = sumLon / validCount;
            const avgLat = sumLat / validCount;
            const avgElev = isTrue3dLine ? sumElevM / validCount : demSampler.sampleElevationM(avgLat, avgLon);
            fabricPicksOut.push({
              kind: "line",
              screenX: screenPts[0]![0],
              screenY: screenPts[0]![1],
              radiusPx: 10,
              depthKm: minDepth,
              polylineScreenPts: screenPts,
              event: {
                layerId: overlay.id,
                featureId,
                kind: "geojson",
                properties: props,
                lngLat: [avgLon, avgLat],
                elevationM: avgElev,
                ...(isTrue3dLine ? { elevM: avgElev } : {}),
              },
            });
          }
        }
        return;
      }

      if (geom.type === "Polygon" || geom.type === "MultiPolygon") {
        const polygons = geom.type === "Polygon" ? [geom.coordinates] : geom.coordinates;
        const extrudeM = resolveFeatureExtrudeM(overlay, feat);
        const extrudeKm = (extrudeM * exag) / 1000;

        for (const rings of polygons) {
          const outer = rings[0];
          if (!outer || outer.length < 3) continue;
          const tri = triangulateRing2D(outer);
          if (tri.points.length < 3 || tri.indices.length < 3) continue;

          // Compute centroid for lighting normal & picking metadata
          let sumLon = 0;
          let sumLat = 0;
          for (const pt of tri.points) {
            sumLon += pt[0];
            sumLat += pt[1];
          }
          const cLon = sumLon / tri.points.length;
          const cLat = sumLat / tri.points.length;
          const baseCenterAltKm = resolveEffectiveAltitudeKm(cLat, cLon, undefined, altMode);
          const basePtsRtc: Vec3d[] = [];
          const topPtsRtc: Vec3d[] = [];
          const outlinePts: number[] = [];
          const topUpDir = vec3Normalize(localToWorldDirection(latLonToLocalUnit(cLon, cLat), basis));

          for (const [lon, lat] of tri.points) {
            const vBaseAltKm =
              resolveEffectiveAltitudeKm(lat, lon, undefined, altMode) + surfaceBaseLiftKm + overlayClearanceKm;
            const vTopAltKm = extrudeKm > 0 ? vBaseAltKm + extrudeKm : vBaseAltKm;
            const bWorld = surfaceLatLonToWorldKm(bodyPosKm, basis, radiusKm, lon, lat, vBaseAltKm);
            const tWorld = surfaceLatLonToWorldKm(bodyPosKm, basis, radiusKm, lon, lat, vTopAltKm);
            const bRtc = vec3Sub(bWorld, frame.eyeKm);
            const tRtc = vec3Sub(tWorld, frame.eyeKm);
            basePtsRtc.push(bRtc);
            topPtsRtc.push(tRtc);
            outlinePts.push(tRtc.x, tRtc.y, tRtc.z);
          }
          if (topPtsRtc.length > 0) {
            const first = topPtsRtc[0]!;
            outlinePts.push(first.x, first.y, first.z);
            lineBatches.push({
              pts: new Float32Array(outlinePts),
              color: [strokeRgba[0], strokeRgba[1], strokeRgba[2], Math.min(1, strokeRgba[3] * opacity + 0.2)],
            });
          }

          const topCol: readonly [number, number, number, number] = [
            fillRgba[0],
            fillRgba[1],
            fillRgba[2],
            fillRgba[3] * opacity,
          ];
          const wallCol: readonly [number, number, number, number] = [
            fillRgba[0] * 0.88,
            fillRgba[1] * 0.88,
            fillRgba[2] * 0.88,
            Math.min(1, fillRgba[3] * opacity + 0.12),
          ];

          // Top cap triangles (CCW outward)
          for (let i = 0; i + 2 < tri.indices.length; i += 3) {
            const a = topPtsRtc[tri.indices[i]!]!;
            const b = topPtsRtc[tri.indices[i + 1]!]!;
            const c = topPtsRtc[tri.indices[i + 2]!]!;
            pushMeshTri(a, b, c, topUpDir, topCol);
          }

          // Extruded 3D side walls (CCW outward)
          if (extrudeKm > 0) {
            const nPts = tri.points.length;
            for (let i = 0; i < nPts; i += 1) {
              const j = (i + 1) % nPts;
              const b0 = basePtsRtc[i]!;
              const b1 = basePtsRtc[j]!;
              const t0 = topPtsRtc[i]!;
              const t1 = topPtsRtc[j]!;
              const edge = vec3Sub(b1, b0);
              const upVec = vec3Sub(t0, b0);
              const wallNormal = vec3Normalize({
                x: edge.y * upVec.z - edge.z * upVec.y,
                y: edge.z * upVec.x - edge.x * upVec.z,
                z: edge.x * upVec.y - edge.y * upVec.x,
              });
              pushMeshTri(b0, b1, t1, wallNormal, wallCol);
              pushMeshTri(b0, t1, t0, wallNormal, wallCol);
            }
          }

          if (pickable) {
            const cTopWorld = surfaceLatLonToWorldKm(
              bodyPosKm,
              basis,
              radiusKm,
              cLon,
              cLat,
              baseCenterAltKm + extrudeKm,
            );
            const proj = projectWorldKmToScreen(cTopWorld, frame, cssWidth, cssHeight);
            if (proj.visible) {
              fabricPicksOut.push({
                kind: extrudeKm > 0 ? "extrusion" : "polygon",
                screenX: proj.x,
                screenY: proj.y,
                radiusPx: 14,
                depthKm: proj.depthKm,
                polygonRings: rings,
                extrusionTopKm: baseCenterAltKm + extrudeKm,
                event: {
                  layerId: overlay.id,
                  featureId,
                  kind: "geojson",
                  properties: props,
                  lngLat: [cLon, cLat],
                  elevationM: demSampler.sampleElevationM(cLat, cLon),
                },
              });
            }
          }
        }
      }
    };

    // 1. Collect & render GeoJSON overlays
    for (const overlay of geoJsonOverlays.values()) {
      if (overlay.visible === false) continue;
      if (!isWithinTemporalWindow(simTimeMs, overlay.visibleFrom, overlay.visibleUntil)) continue;
      for (let i = 0; i < overlay.data.features.length; i += 1) {
        const feat = overlay.data.features[i];
        if (!feat || !feat.geometry) continue;
        const fid =
          feat.id !== undefined && feat.id !== null
            ? String(feat.id)
            : typeof feat.properties?.["id"] === "string"
              ? feat.properties["id"]
              : `${overlay.id}-${i}`;
        const props: Record<string, unknown> = feat.properties ? { ...feat.properties } : {};
        processGeometry(overlay, feat, feat.geometry, fid, props);
      }
    }

    const identityMat4 = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    const identityMat3 = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);

    if (meshVerts.length > 0) {
      g.enable(g.BLEND);
      g.blendFunc(g.SRC_ALPHA, g.ONE_MINUS_SRC_ALPHA);
      g.disable(g.CULL_FACE);
      g.useProgram(res.fabricMeshProg);
      g.uniformMatrix4fv(g.getUniformLocation(res.fabricMeshProg, "uViewProj"), false, vp);
      g.uniformMatrix4fv(g.getUniformLocation(res.fabricMeshProg, "uModelRtc"), false, identityMat4);
      g.uniformMatrix3fv(g.getUniformLocation(res.fabricMeshProg, "uNormalMat"), false, identityMat3);
      g.uniform3f(g.getUniformLocation(res.fabricMeshProg, "uSunDir"), sunDir.x, sunDir.y, sunDir.z);
      g.uniform4f(g.getUniformLocation(res.fabricMeshProg, "uBaseColorFactor"), 1, 1, 1, 1);
      g.uniform4f(g.getUniformLocation(res.fabricMeshProg, "uTintColor"), 1, 1, 1, 1);
      g.uniform2f(g.getUniformLocation(res.fabricMeshProg, "uMetallicRoughness"), 0.15, 0.72);
      g.uniform1f(g.getUniformLocation(res.fabricMeshProg, "uOpacity"), 1.0);
      g.uniform1i(g.getUniformLocation(res.fabricMeshProg, "uHasTexture"), 0);
      g.uniform1i(g.getUniformLocation(res.fabricMeshProg, "uAlphaMode"), 2);
      g.uniform1f(g.getUniformLocation(res.fabricMeshProg, "uAlphaCutoff"), 0.5);

      g.bindVertexArray(res.dynMeshVao);
      g.bindBuffer(g.ARRAY_BUFFER, res.dynMeshVbo);
      g.bufferData(g.ARRAY_BUFFER, new Float32Array(meshVerts), g.DYNAMIC_DRAW);
      g.drawArrays(g.TRIANGLES, 0, meshVerts.length / 12);
    }

    for (const batch of lineBatches) {
      drawLineStripRtc(g, res, vp, batch.pts, batch.color);
    }
    for (const batch of subsurfaceLineBatches) {
      drawSubsurfaceLineStripRtc(g, res, vp, batch.pts, batch.color);
    }

    if (pointVerts.length > 0) {
      g.enable(g.BLEND);
      g.blendFunc(g.SRC_ALPHA, g.ONE_MINUS_SRC_ALPHA);
      drawPointsRtc(g, res, vp, new Float32Array(pointVerts));
    }

    // 2. Render mounted right-handed 3D glTF/GLB models seated on terrain!
    if (mountedModels.size > 0) {
      g.useProgram(res.fabricMeshProg);
      g.uniformMatrix4fv(g.getUniformLocation(res.fabricMeshProg, "uViewProj"), false, vp);
      g.uniform3f(g.getUniformLocation(res.fabricMeshProg, "uSunDir"), sunDir.x, sunDir.y, sunDir.z);
      g.uniform1i(g.getUniformLocation(res.fabricMeshProg, "uBaseColorTex"), 0);

      const uModelRtcLoc = g.getUniformLocation(res.fabricMeshProg, "uModelRtc");
      const uNormalMatLoc = g.getUniformLocation(res.fabricMeshProg, "uNormalMat");
      const uBaseColorLoc = g.getUniformLocation(res.fabricMeshProg, "uBaseColorFactor");
      const uTintColorLoc = g.getUniformLocation(res.fabricMeshProg, "uTintColor");
      const uMrLoc = g.getUniformLocation(res.fabricMeshProg, "uMetallicRoughness");
      const uOpacityLoc = g.getUniformLocation(res.fabricMeshProg, "uOpacity");
      const uHasTexLoc = g.getUniformLocation(res.fabricMeshProg, "uHasTexture");
      const uAlphaModeLoc = g.getUniformLocation(res.fabricMeshProg, "uAlphaMode");
      const uAlphaCutoffLoc = g.getUniformLocation(res.fabricMeshProg, "uAlphaCutoff");

      // Strictly enforce right-handed glTF 2.0 CCW front-face winding!
      g.frontFace(g.CCW);

      for (const entry of mountedModels.values()) {
        const spec = entry.spec;
        if (spec.visible === false || !entry.parsed || entry.gpuPrims.length === 0) {
          continue;
        }
        if (!isWithinTemporalWindow(simTimeMs, spec.visibleFrom, spec.visibleUntil)) {
          continue;
        }
        const effectiveAltKm = resolveEffectiveAltitudeKm(spec.lat, spec.lon, spec.altM, spec.altitudeMode);
        const enuMat = buildRightHandedEnuMatrix(
          spec.lat,
          spec.lon,
          radiusKm,
          effectiveAltKm * 1000,
          spec.headingDeg ?? 0,
          spec.pitchDeg ?? 0,
          spec.rollDeg ?? 0,
          spec.scale ?? 1,
        );
        const modelRtc = enuMatrixToWorldRtcMatrix(enuMat, bodyPosKm, basis, frame.eyeKm);
        const normalMat = computeNormalMat3FromMat4(modelRtc);
        const tintRgba = parseRgbaColor(spec.tintColor, [1, 1, 1, 1]);
        const modelOpacity = Math.max(0, Math.min(1, spec.opacity ?? 1));

        g.uniformMatrix4fv(uModelRtcLoc, false, modelRtc);
        g.uniformMatrix3fv(uNormalMatLoc, false, normalMat);
        g.uniform4f(uTintColorLoc, tintRgba[0], tintRgba[1], tintRgba[2], tintRgba[3]);
        g.uniform1f(uOpacityLoc, modelOpacity);

        for (const prim of entry.gpuPrims) {
          const mat = prim.material;
          if (mat.doubleSided) {
            g.disable(g.CULL_FACE);
          } else {
            g.enable(g.CULL_FACE);
            g.cullFace(g.BACK);
          }
          const alphaModeInt =
            modelOpacity < 0.99 || mat.alphaMode === "BLEND" ? 2 : mat.alphaMode === "MASK" ? 1 : 0;
          if (alphaModeInt === 2) {
            g.enable(g.BLEND);
            g.blendFunc(g.SRC_ALPHA, g.ONE_MINUS_SRC_ALPHA);
          }
          g.uniform4f(
            uBaseColorLoc,
            mat.baseColorFactor[0],
            mat.baseColorFactor[1],
            mat.baseColorFactor[2],
            mat.baseColorFactor[3],
          );
          g.uniform2f(uMrLoc, mat.metallicFactor, mat.roughnessFactor);
          g.uniform1i(uAlphaModeLoc, alphaModeInt);
          g.uniform1f(uAlphaCutoffLoc, mat.alphaCutoff);

          if (prim.texture) {
            g.activeTexture(g.TEXTURE0);
            g.bindTexture(g.TEXTURE_2D, prim.texture);
            g.uniform1i(uHasTexLoc, 1);
          } else {
            g.uniform1i(uHasTexLoc, 0);
          }

          g.bindVertexArray(prim.vao);
          g.drawElements(g.TRIANGLES, prim.indexCount, g.UNSIGNED_INT, 0);
        }

        // Register 3D ray + projected screen pick candidate for this model
        const b = entry.parsed.bounds;
        const cx = (b.min[0] + b.max[0]) * 0.5;
        const cy = (b.min[1] + b.max[1]) * 0.5;
        const cz = (b.min[2] + b.max[2]) * 0.5;
        const centerRtc: Vec3d = {
          x: (modelRtc[0] ?? 0) * cx + (modelRtc[4] ?? 0) * cy + (modelRtc[8] ?? 0) * cz + (modelRtc[12] ?? 0),
          y: (modelRtc[1] ?? 0) * cx + (modelRtc[5] ?? 0) * cy + (modelRtc[9] ?? 0) * cz + (modelRtc[13] ?? 0),
          z: (modelRtc[2] ?? 0) * cx + (modelRtc[6] ?? 0) * cy + (modelRtc[10] ?? 0) * cz + (modelRtc[14] ?? 0),
        };
        const centerWorld = vec3Add(frame.eyeKm, centerRtc);
        const proj = projectWorldKmToScreen(centerWorld, frame, cssWidth, cssHeight);
        if (proj.visible) {
          const sxLen = Math.hypot(modelRtc[0] ?? 0, modelRtc[1] ?? 0, modelRtc[2] ?? 0);
          const syLen = Math.hypot(modelRtc[4] ?? 0, modelRtc[5] ?? 0, modelRtc[6] ?? 0);
          const szLen = Math.hypot(modelRtc[8] ?? 0, modelRtc[9] ?? 0, modelRtc[10] ?? 0);
          const halfDiagKm =
            0.5 *
            Math.hypot(
              (b.max[0] - b.min[0]) * sxLen,
              (b.max[1] - b.min[1]) * syLen,
              (b.max[2] - b.min[2]) * szLen,
            );
          const fPx = cssHeight / (2 * Math.tan(frame.fovYRad * 0.5));
          const screenRadPx = Math.max(14, (halfDiagKm / Math.max(0.05, proj.depthKm)) * fPx);
          fabricPicksOut.push({
            kind: "model3d",
            screenX: proj.x,
            screenY: proj.y,
            radiusPx: screenRadPx,
            depthKm: proj.depthKm,
            modelBounds: b,
            modelWorldRtc: modelRtc,
            modelCenterWorldKm: centerWorld,
            event: {
              layerId: spec.id,
              featureId: spec.id,
              kind: "model3d",
              properties: {
                ...(spec.properties ?? {}),
                modelId: spec.id,
                visible: true,
                altitudeMode: spec.altitudeMode ?? "clampToGround",
              },
              lngLat: [spec.lon, spec.lat],
              elevationM: demSampler.sampleElevationM(spec.lat, spec.lon),
            },
          });
        }
      }

      g.disable(g.CULL_FACE);
      g.bindVertexArray(null);
    }
  }

  function drawAtmosphereRim(
    g: WebGL2RenderingContext,
    res: GpuResources,
    vp: Float32Array,
    centerRtc: Vec3d,
    radiusKm: number,
    sunDir: Vec3d,
    color: readonly [number, number, number],
    thicknessScale: number,
    intensity: number,
    atmoMode: number,
  ): void {
    g.enable(g.BLEND);
    g.blendFunc(g.ONE, g.ONE);
    g.depthMask(false);
    // Render back faces of outer atmosphere envelope so depth buffer cleanly clips over the solid planet disk
    // while analytic ray-sphere optical depth fades softly to alpha=0 well inside the outer silhouette!
    g.enable(g.CULL_FACE);
    g.frontFace(g.CCW);
    g.cullFace(g.FRONT);
    g.useProgram(res.atmoProg);
    g.uniformMatrix4fv(g.getUniformLocation(res.atmoProg, "uViewProj"), false, vp);
    g.uniform3f(g.getUniformLocation(res.atmoProg, "uCenterRtc"), centerRtc.x, centerRtc.y, centerRtc.z);
    g.uniform1f(g.getUniformLocation(res.atmoProg, "uPlanetRadiusKm"), radiusKm * 0.999);
    g.uniform1f(g.getUniformLocation(res.atmoProg, "uOuterRadiusKm"), radiusKm * thicknessScale);
    g.uniform3f(g.getUniformLocation(res.atmoProg, "uSunDir"), sunDir.x, sunDir.y, sunDir.z);
    g.uniform3f(g.getUniformLocation(res.atmoProg, "uAtmoColor"), color[0], color[1], color[2]);
    g.uniform1f(g.getUniformLocation(res.atmoProg, "uIntensity"), intensity);
    g.uniform1i(g.getUniformLocation(res.atmoProg, "uAtmoMode"), atmoMode);
    g.bindVertexArray(res.sphereVao);
    g.drawElements(g.TRIANGLES, res.sphereIndexCount, g.UNSIGNED_SHORT, 0);
    g.cullFace(g.BACK);
    g.disable(g.CULL_FACE);
    g.depthMask(true);
    g.blendFunc(g.SRC_ALPHA, g.ONE_MINUS_SRC_ALPHA);
  }

  function drawEarthCloudDeck(
    g: WebGL2RenderingContext,
    res: GpuResources,
    vp: Float32Array,
    centerRtc: Vec3d,
    radiusKm: number,
    basis: Basis3d,
    sunDir: Vec3d,
    altitudeKm: number,
  ): void {
    // Fade orbital cloud deck smoothly out below 2,000 km altitude so low-altitude terrain & QLD/SDK overlays stay 100% sharp
    const rawFade = (altitudeKm - 400) / (2_000 - 400);
    const t = Math.max(0, Math.min(1, rawFade));
    const cloudOpacity = t * t * (3 - 2 * t);
    if (cloudOpacity <= 0.004) {
      return;
    }
    // Gentle realistic global trade-wind drift tied to simulation time (radians)
    const driftRad = ((simTimeMs / 86_400_000) * 0.14) % (Math.PI * 2);

    g.enable(g.DEPTH_TEST);
    g.depthMask(false);
    g.enable(g.BLEND);
    g.blendFunc(g.SRC_ALPHA, g.ONE_MINUS_SRC_ALPHA);
    g.enable(g.CULL_FACE);
    g.frontFace(g.CCW);
    g.cullFace(g.BACK);

    g.useProgram(res.cloudProg);
    g.uniformMatrix4fv(g.getUniformLocation(res.cloudProg, "uViewProj"), false, vp);
    g.uniform3f(g.getUniformLocation(res.cloudProg, "uCenterRtc"), centerRtc.x, centerRtc.y, centerRtc.z);
    g.uniform1f(g.getUniformLocation(res.cloudProg, "uCloudRadiusKm"), radiusKm * (trueScale ? 1.0018 : 1.003));
    g.uniform3f(g.getUniformLocation(res.cloudProg, "uEast0"), basis.east0.x, basis.east0.y, basis.east0.z);
    g.uniform3f(g.getUniformLocation(res.cloudProg, "uEast90"), basis.east90.x, basis.east90.y, basis.east90.z);
    g.uniform3f(g.getUniformLocation(res.cloudProg, "uPole"), basis.pole.x, basis.pole.y, basis.pole.z);
    g.uniform3f(g.getUniformLocation(res.cloudProg, "uSunDir"), sunDir.x, sunDir.y, sunDir.z);
    g.uniform1f(g.getUniformLocation(res.cloudProg, "uCloudDrift"), driftRad);
    g.uniform1f(g.getUniformLocation(res.cloudProg, "uCloudOpacity"), cloudOpacity);

    g.bindVertexArray(res.sphereVao);
    g.drawElements(g.TRIANGLES, res.sphereIndexCount, g.UNSIGNED_SHORT, 0);
    g.disable(g.CULL_FACE);
    g.depthMask(true);
  }

  function drawPlanetaryRings(
    g: WebGL2RenderingContext,
    res: GpuResources,
    vp: Float32Array,
    centerRtc: Vec3d,
    planetRadiusKm: number,
    basis: Basis3d,
    sunDir: Vec3d,
    meta: SolarBodyMetadata,
  ): void {
    if (!meta.rings) return;
    g.enable(g.BLEND);
    g.blendFunc(g.SRC_ALPHA, g.ONE_MINUS_SRC_ALPHA);
    g.depthMask(false);
    g.useProgram(res.ringProg);
    g.uniformMatrix4fv(g.getUniformLocation(res.ringProg, "uViewProj"), false, vp);
    g.uniform3f(g.getUniformLocation(res.ringProg, "uCenterRtc"), centerRtc.x, centerRtc.y, centerRtc.z);
    g.uniform1f(g.getUniformLocation(res.ringProg, "uInnerKm"), planetRadiusKm * meta.rings.innerRadiusMultiplier);
    g.uniform1f(g.getUniformLocation(res.ringProg, "uOuterKm"), planetRadiusKm * meta.rings.outerRadiusMultiplier);
    g.uniform3f(g.getUniformLocation(res.ringProg, "uEast0"), basis.east0.x, basis.east0.y, basis.east0.z);
    g.uniform3f(g.getUniformLocation(res.ringProg, "uEast90"), basis.east90.x, basis.east90.y, basis.east90.z);
    g.uniform3f(g.getUniformLocation(res.ringProg, "uSunDir"), sunDir.x, sunDir.y, sunDir.z);
    g.uniform1f(g.getUniformLocation(res.ringProg, "uPlanetRadiusKm"), planetRadiusKm);
    g.uniform1i(g.getUniformLocation(res.ringProg, "uIsSaturn"), meta.id === "saturn" ? 1 : 0);
    g.bindVertexArray(res.ringVao);
    g.drawArrays(g.TRIANGLE_STRIP, 0, res.ringVertexCount);
    g.depthMask(true);
  }

  function drawSunCorona(
    g: WebGL2RenderingContext,
    res: GpuResources,
    vp: Float32Array,
    sunRtc: Vec3d,
    frame: TwinCameraFrame,
    sunVisualRadiusKm: number,
    obsFacing: number,
  ): void {
    const kpBoost = spaceWeather?.kpIndex ? Math.min(0.3, spaceWeather.kpIndex * 0.03) : 0.05;
    const binding = res.liveSunManager.getRenderBinding();
    const distKm = vec3Length(sunRtc);
    const closeFactor = Math.max(0, Math.min(1, (distKm / Math.max(1, sunVisualRadiusKm) - 4.0) / 14.0));
    const coronaMult = trueScale
      ? 2.2 + kpBoost * 0.4
      : (2.35 + closeFactor * 2.15) + kpBoost * (0.4 + closeFactor * 0.6);
    g.enable(g.BLEND);
    g.blendFunc(g.SRC_ALPHA, g.ONE);
    g.depthMask(false);
    g.useProgram(res.coronaProg);
    g.uniformMatrix4fv(g.getUniformLocation(res.coronaProg, "uViewProj"), false, vp);
    g.uniform3f(g.getUniformLocation(res.coronaProg, "uCenterRtc"), sunRtc.x, sunRtc.y, sunRtc.z);
    g.uniform3f(g.getUniformLocation(res.coronaProg, "uRight"), frame.right.x, frame.right.y, frame.right.z);
    g.uniform3f(g.getUniformLocation(res.coronaProg, "uUp"), frame.up.x, frame.up.y, frame.up.z);
    g.uniform1f(g.getUniformLocation(res.coronaProg, "uSizeKm"), sunVisualRadiusKm * coronaMult);
    g.uniform1f(g.getUniformLocation(res.coronaProg, "uPulse"), Math.sin(pulsePhase * 2.2));
    g.uniform1f(g.getUniformLocation(res.coronaProg, "uTime"), pulsePhase);
    g.uniform1i(g.getUniformLocation(res.coronaProg, "uSunChannelId"), binding.enabled ? binding.channelId : 0);
    g.uniform1f(g.getUniformLocation(res.coronaProg, "uObsFacing"), obsFacing);
    g.bindVertexArray(res.coronaVao);
    g.drawArrays(g.TRIANGLE_STRIP, 0, 4);
    g.depthMask(true);
    g.blendFunc(g.SRC_ALPHA, g.ONE_MINUS_SRC_ALPHA);
  }

  function rebuildSubsolarTrailGpuBuffer(g: WebGL2RenderingContext, res: GpuResources): void {
    subsolarTrailDirty = false;
    if (subsolarTrail.length < 2) {
      subsolarTrailVertexCount = 0;
      return;
    }

    // Slerp-subdivide any angular step > 1.5 deg (<= 2 deg) so live trails follow Earth's curvature with zero chords
    const maxAngleRad = 1.5 * DEG2RAD;
    const expanded: { readonly dir: Vec3d; readonly alpha: number }[] = [];
    const totalRaw = subsolarTrail.length;
    const maxExpanded = 48_000;

    for (let i = 0; i < totalRaw; i += 1) {
      const curr = subsolarTrail[i]!;
      const currAlpha = subsolarTrailIsYearSweep ? 1.0 : 0.30 + 0.70 * (i / Math.max(1, totalRaw - 1));
      if (i === 0) {
        expanded.push({ dir: curr.localUnit, alpha: currAlpha });
        continue;
      }
      const prev = subsolarTrail[i - 1]!;
      const prevAlpha = subsolarTrailIsYearSweep ? 1.0 : 0.30 + 0.70 * ((i - 1) / Math.max(1, totalRaw - 1));
      const dot = Math.max(-1, Math.min(1, vec3Dot(prev.localUnit, curr.localUnit)));
      const angle = Math.acos(dot);
      const subSteps = angle > maxAngleRad ? Math.min(24, Math.ceil(angle / maxAngleRad)) : 1;
      for (let s = 1; s <= subSteps; s += 1) {
        if (expanded.length >= maxExpanded) break;
        const t = s / subSteps;
        const dir = subSteps === 1 ? curr.localUnit : slerpUnitVec3(prev.localUnit, curr.localUnit, t);
        expanded.push({ dir, alpha: prevAlpha + (currAlpha - prevAlpha) * t });
      }
      if (expanded.length >= maxExpanded) break;
    }

    if (expanded.length < 2) {
      subsolarTrailVertexCount = 0;
      return;
    }

    const halfWidthRad = 0.0086;
    const verts = new Float32Array(expanded.length * 2 * 5);
    let off = 0;
    for (let i = 0; i < expanded.length; i += 1) {
      const p = expanded[i]!.dir;
      const a = expanded[i]!.alpha;
      const pPrev = expanded[Math.max(0, i - 1)]!.dir;
      const pNext = expanded[Math.min(expanded.length - 1, i + 1)]!.dir;
      let tangent = vec3Sub(pNext, pPrev);
      if (vec3Length(tangent) < 1e-8) {
        tangent = Math.abs(p.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
      } else {
        tangent = vec3Normalize(tangent);
      }
      const side = vec3Normalize(vec3Cross(p, tangent));
      const left = vec3Normalize(vec3Add(p, vec3Scale(side, halfWidthRad)));
      const right = vec3Normalize(vec3Add(p, vec3Scale(side, -halfWidthRad)));

      verts[off++] = left.x;
      verts[off++] = left.y;
      verts[off++] = left.z;
      verts[off++] = -1.0;
      verts[off++] = a;

      verts[off++] = right.x;
      verts[off++] = right.y;
      verts[off++] = right.z;
      verts[off++] = 1.0;
      verts[off++] = a;
    }

    g.bindBuffer(g.ARRAY_BUFFER, res.dynTrailVbo);
    g.bufferData(g.ARRAY_BUFFER, verts, g.DYNAMIC_DRAW);
    subsolarTrailVertexCount = expanded.length * 2;
  }

  function drawSubsolarPaintedTrail(
    g: WebGL2RenderingContext,
    res: GpuResources,
    vp: Float32Array,
    centerRtc: Vec3d,
    radiusKm: number,
    basis: Basis3d,
    frame: TwinCameraFrame,
  ): void {
    // 1-Yr annual exposure sweep is rendered per-pixel via exact analytical shader (uSubsolarYearBand)
    // with zero geometric chords and zero limb overhang; only draw the 3D live/Time-Warp ribbon here.
    if (!subsolarPaintEnabled || subsolarTrailIsYearSweep || subsolarTrail.length < 2) {
      return;
    }
    if (subsolarTrailDirty) {
      rebuildSubsolarTrailGpuBuffer(g, res);
    }
    if (subsolarTrailVertexCount < 4) {
      return;
    }

    // Strictly flush at 0.0010 * R above Earth's curved surface (scaled smoothly down at low altitude)
    const adaptiveTileLiftKm = Math.min(radiusKm * 0.0006, Math.max(0.001, frame.altitudeKm * 0.0008));
    const liftKm =
      frame.altitudeKm < 500
        ? Math.min(radiusKm * 0.001, Math.max(adaptiveTileLiftKm + 0.06, frame.altitudeKm * 0.0035))
        : radiusKm * 0.001;

    g.enable(g.DEPTH_TEST);
    g.depthMask(false);
    g.disable(g.CULL_FACE);
    g.enable(g.BLEND);
    g.blendFunc(g.SRC_ALPHA, g.ONE_MINUS_SRC_ALPHA);

    g.useProgram(res.subsolarTrailProg);
    g.uniformMatrix4fv(g.getUniformLocation(res.subsolarTrailProg, "uViewProj"), false, vp);
    g.uniform3f(g.getUniformLocation(res.subsolarTrailProg, "uCenterRtc"), centerRtc.x, centerRtc.y, centerRtc.z);
    g.uniform1f(g.getUniformLocation(res.subsolarTrailProg, "uRadiusKm"), radiusKm);
    g.uniform1f(g.getUniformLocation(res.subsolarTrailProg, "uLiftKm"), liftKm);
    g.uniform3f(g.getUniformLocation(res.subsolarTrailProg, "uEast0"), basis.east0.x, basis.east0.y, basis.east0.z);
    g.uniform3f(g.getUniformLocation(res.subsolarTrailProg, "uEast90"), basis.east90.x, basis.east90.y, basis.east90.z);
    g.uniform3f(g.getUniformLocation(res.subsolarTrailProg, "uPole"), basis.pole.x, basis.pole.y, basis.pole.z);
    // Feathered translucent warm solar gold so satellite rainforests & deserts stay crisp underneath
    g.uniform1f(g.getUniformLocation(res.subsolarTrailProg, "uBaseOpacity"), 0.44);

    g.bindVertexArray(res.dynTrailVao);
    g.drawArrays(g.TRIANGLE_STRIP, 0, subsolarTrailVertexCount);
    g.bindVertexArray(null);
    g.depthMask(true);
  }

  function drawSubsolarBeam(
    g: WebGL2RenderingContext,
    res: GpuResources,
    vp: Float32Array,
    centerRtc: Vec3d,
    radiusKm: number,
    sunDir: Vec3d,
  ): void {
    // Build orthonormal tangent basis perpendicular to sunDir
    const refAxis: Vec3d = Math.abs(sunDir.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
    const tangentU = vec3Normalize(vec3Cross(refAxis, sunDir));
    const tangentV = vec3Normalize(vec3Cross(sunDir, tangentU));

    g.enable(g.DEPTH_TEST);
    g.depthMask(false);
    g.disable(g.CULL_FACE);
    g.enable(g.BLEND);
    g.blendFunc(g.SRC_ALPHA, g.ONE);

    g.useProgram(res.subsolarBeamProg);
    g.uniformMatrix4fv(g.getUniformLocation(res.subsolarBeamProg, "uViewProj"), false, vp);
    g.uniform3f(g.getUniformLocation(res.subsolarBeamProg, "uEarthCenterRtc"), centerRtc.x, centerRtc.y, centerRtc.z);
    g.uniform1f(g.getUniformLocation(res.subsolarBeamProg, "uEarthRadiusKm"), radiusKm);
    g.uniform3f(g.getUniformLocation(res.subsolarBeamProg, "uSunDir"), sunDir.x, sunDir.y, sunDir.z);
    g.uniform3f(g.getUniformLocation(res.subsolarBeamProg, "uTangentU"), tangentU.x, tangentU.y, tangentU.z);
    g.uniform3f(g.getUniformLocation(res.subsolarBeamProg, "uTangentV"), tangentV.x, tangentV.y, tangentV.z);
    g.uniform1f(g.getUniformLocation(res.subsolarBeamProg, "uPulse"), pulsePhase);

    const uBaseOriginLoc = g.getUniformLocation(res.subsolarBeamProg, "uBaseOriginRtc");
    const uBaseRadiusLoc = g.getUniformLocation(res.subsolarBeamProg, "uBaseRadiusKm");
    const uTopRadiusLoc = g.getUniformLocation(res.subsolarBeamProg, "uTopRadiusKm");
    const uLengthLoc = g.getUniformLocation(res.subsolarBeamProg, "uLengthKm");
    const uOpacityLoc = g.getUniformLocation(res.subsolarBeamProg, "uOpacity");
    const uEdgePowerLoc = g.getUniformLocation(res.subsolarBeamProg, "uEdgePower");
    const uCoreColLoc = g.getUniformLocation(res.subsolarBeamProg, "uCoreColor");
    const uOuterColLoc = g.getUniformLocation(res.subsolarBeamProg, "uOuterColor");

    g.bindVertexArray(res.coneVao);

    // 1. Outer soft volumetric penumbra envelope (warm Tyndall atmospheric scatter, ultra-soft edge falloff)
    const outerRecessKm = radiusKm * (1 - Math.cos(0.118)) + 3.0;
    const outerOrigin = vec3Add(centerRtc, vec3Scale(sunDir, radiusKm - outerRecessKm));
    g.uniform3f(uBaseOriginLoc, outerOrigin.x, outerOrigin.y, outerOrigin.z);
    g.uniform1f(uBaseRadiusLoc, radiusKm * Math.sin(0.114));
    g.uniform1f(uTopRadiusLoc, radiusKm * 0.29);
    g.uniform1f(uLengthLoc, 5_600 + outerRecessKm);
    g.uniform1f(uOpacityLoc, 0.25);
    g.uniform1f(uEdgePowerLoc, 2.15);
    g.uniform3f(uCoreColLoc, 1.0, 0.86, 0.50);
    g.uniform3f(uOuterColLoc, 1.0, 0.64, 0.18);
    g.drawElements(g.TRIANGLES, res.coneIndexCount, g.UNSIGNED_SHORT, 0);

    // 2. Main volumetric spotlight shaft matching the surface pool
    const midRecessKm = radiusKm * (1 - Math.cos(0.082)) + 2.5;
    const midOrigin = vec3Add(centerRtc, vec3Scale(sunDir, radiusKm - midRecessKm));
    g.uniform3f(uBaseOriginLoc, midOrigin.x, midOrigin.y, midOrigin.z);
    g.uniform1f(uBaseRadiusLoc, radiusKm * Math.sin(0.078));
    g.uniform1f(uTopRadiusLoc, radiusKm * 0.19);
    g.uniform1f(uLengthLoc, 4_900 + midRecessKm);
    g.uniform1f(uOpacityLoc, 0.34);
    g.uniform1f(uEdgePowerLoc, 1.85);
    g.uniform3f(uCoreColLoc, 1.0, 0.93, 0.68);
    g.uniform3f(uOuterColLoc, 1.0, 0.72, 0.24);
    g.drawElements(g.TRIANGLES, res.coneIndexCount, g.UNSIGNED_SHORT, 0);

    // 3. Luminous inner zenith core beam
    const innerOrigin = vec3Add(centerRtc, vec3Scale(sunDir, radiusKm - 5.0));
    g.uniform3f(uBaseOriginLoc, innerOrigin.x, innerOrigin.y, innerOrigin.z);
    g.uniform1f(uBaseRadiusLoc, radiusKm * Math.sin(0.024));
    g.uniform1f(uTopRadiusLoc, radiusKm * 0.072);
    g.uniform1f(uLengthLoc, 4_200 + 5.0);
    g.uniform1f(uOpacityLoc, 0.44);
    g.uniform1f(uEdgePowerLoc, 1.8);
    g.uniform3f(uCoreColLoc, 1.0, 0.97, 0.84);
    g.uniform3f(uOuterColLoc, 1.0, 0.82, 0.42);
    g.drawElements(g.TRIANGLES, res.coneIndexCount, g.UNSIGNED_SHORT, 0);

    g.bindVertexArray(null);
    g.depthMask(true);
    g.blendFunc(g.SRC_ALPHA, g.ONE_MINUS_SRC_ALPHA);
  }

  function renderPlanetaryDataLayers(
    g: WebGL2RenderingContext,
    res: GpuResources,
    vp: Float32Array,
    bodyId: TiledBodyId,
    bodyPosKm: Vec3d,
    basis: Basis3d,
    radiusKm: number,
    nearKm: number,
    frame: TwinCameraFrame,
    pickedOut: ProjectedMarkerPick[],
  ): void {
    const graphData = bodyId === "earth" ? earthGraph : bodyId === "moon" ? moonGraph : marsGraph;
    const altKm = Math.max(1, frame.distanceKm - radiusKm);
    const pseudoZoom = Math.max(1, Math.min(12, Math.log2((2 * Math.PI * radiusKm) / Math.max(10, altKm * 0.85))));
    const pointVerts: number[] = [];

    // 1. PACT 4D Epistemic Truth Graph Orbs (or Curated Moon/Mars Landmarks) + 3D Great-Circle Arcs
    if (graphData) {
      const laidOut = computeLaidOutNodePositions(graphData.snapshot.groundNodes, pseudoZoom);
      const posById = new Map<string, { readonly lon: number; readonly lat: number; readonly z: number }>();
      for (const item of laidOut) {
        const zVal = item.node?.z ?? 1;
        posById.set(item.id, { lon: item.lon, lat: item.lat, z: zVal });
        if (item.node) {
          posById.set(item.node.id, { lon: item.lon, lat: item.lat, z: zVal });
        }
        const liftKm = trueScale
          ? radiusKm * (0.0012 + zVal * 0.0012)
          : radiusKm * (0.004 + zVal * 0.0045);
        const worldPt = surfaceLatLonToWorldKm(bodyPosKm, basis, radiusKm, item.lon, item.lat, liftKm);
        const rtc = vec3Sub(worldPt, frame.eyeKm);
        const rgb = hexToRgbFloat(item.node?.shaderColorHex ?? "#38bdf8");
        const pxSize = trueScale ? Math.min(11, 6 + zVal * 1.0) : Math.min(18, 9 + zVal * 1.8);
        pointVerts.push(rtc.x, rtc.y, rtc.z, rgb[0], rgb[1], rgb[2], 0.96, pxSize);

        // Register clickable pick when on front hemisphere
        const dirFromBody = vec3Normalize(vec3Sub(worldPt, bodyPosKm));
        const camFromBody = vec3Normalize(vec3Sub(frame.eyeKm, bodyPosKm));
        if (vec3Dot(dirFromBody, camFromBody) > 0.05) {
          const proj = projectWorldKmToScreen(worldPt, frame, cssWidth, cssHeight);
          if (proj.visible) {
            const meta = item.node && Object.hasOwn(graphData.metadata, item.node.id)
              ? graphData.metadata[item.node.id]
              : undefined;
            pickedOut.push({
              screenX: proj.x,
              screenY: proj.y,
              radiusPx: Math.max(12, pxSize * 0.9),
              feature: {
                kind: "epistemic",
                id: item.id,
                title: meta?.title ?? item.id,
                bodyId,
                ...(item.node ? { node: item.node } : {}),
                ...(meta ? { meta } : {}),
              },
            });
          }
        }
      }

      // Silky 96-segment slerp 3D lifted great-circle dependency arcs with endpoint & depth alpha polish
      for (const edge of graphData.edges) {
        const a = posById.get(edge.from);
        const b = posById.get(edge.to);
        if (!a || !b) continue;
        const ua = localToWorldDirection(latLonToLocalUnit(a.lon, a.lat), basis);
        const ub = localToWorldDirection(latLonToLocalUnit(b.lon, b.lat), basis);
        const steps = 96;
        const arcVerts = new Float32Array((steps + 1) * 4);
        const chordDist = vec3Length(vec3Sub(ub, ua));
        const maxLift = trueScale
          ? radiusKm * Math.min(0.035, 0.004 + chordDist * 0.018)
          : radiusKm * Math.min(0.14, 0.015 + chordDist * 0.065);
        const baseLift = trueScale ? radiusKm * 0.0015 : radiusKm * 0.005;
        for (let i = 0; i <= steps; i += 1) {
          const t = i / steps;
          const interp = slerpUnitVec3(ua, ub, t);
          const lift = Math.sin(Math.PI * t) * maxLift + baseLift;
          const w = vec3Add(bodyPosKm, vec3Scale(interp, radiusKm + lift));
          const rtc = vec3Sub(w, frame.eyeKm);
          arcVerts[i * 4] = rtc.x;
          arcVerts[i * 4 + 1] = rtc.y;
          arcVerts[i * 4 + 2] = rtc.z;
          arcVerts[i * 4 + 3] = t;
        }
        drawArcStripRtc(
          g,
          res,
          vp,
          arcVerts,
          edge.dashed ? [0.98, 0.68, 0.14, 0.76] : [0.28, 0.78, 0.98, 0.64],
          Boolean(edge.dashed),
          frame.distanceKm,
        );
      }
    }

    // 2. Earth-only Live Telemetry Layers (strictly suppressed on Moon & Mars)
    if (bodyId === "earth") {
      if (flightsVisible && flights.length > 0) {
        for (const fl of flights) {
          const worldPt = surfaceLatLonToWorldKm(
            bodyPosKm,
            basis,
            radiusKm,
            fl.lon,
            fl.lat,
            trueScale ? Math.max(0.1, fl.altitudeKm) : Math.max(12, fl.altitudeKm * 2.5),
          );
          const rtc = vec3Sub(worldPt, frame.eyeKm);
          pointVerts.push(rtc.x, rtc.y, rtc.z, 0.22, 0.85, 1.0, 0.95, trueScale ? 4.5 : 7.5);
          const dirFromBody = vec3Normalize(vec3Sub(worldPt, bodyPosKm));
          const camFromBody = vec3Normalize(vec3Sub(frame.eyeKm, bodyPosKm));
          if (vec3Dot(dirFromBody, camFromBody) > 0.12) {
            const proj = projectWorldKmToScreen(worldPt, frame, cssWidth, cssHeight);
            if (proj.visible) {
              pickedOut.push({
                screenX: proj.x,
                screenY: proj.y,
                radiusPx: 10,
                feature: {
                  kind: "flight",
                  id: fl.icao,
                  title: `Flight ${fl.callsign}`,
                  bodyId: "earth",
                  subtitle: `ICAO ${fl.icao.toUpperCase()} · ${fl.lat.toFixed(2)}°, ${fl.lon.toFixed(2)}° · ${fl.altitudeKm.toFixed(1)} km`,
                },
              });
            }
          }
        }
      }

      if (earthEventsVisible && earthEvents.length > 0) {
        for (const ev of earthEvents) {
          const worldPt = surfaceLatLonToWorldKm(
            bodyPosKm,
            basis,
            radiusKm,
            ev.lon,
            ev.lat,
            radiusKm * (trueScale ? 0.0012 : 0.008),
          );
          const rtc = vec3Sub(worldPt, frame.eyeKm);
          pointVerts.push(rtc.x, rtc.y, rtc.z, 0.98, 0.45, 0.09, 0.95, trueScale ? 7.5 : 11.5);
          const dirFromBody = vec3Normalize(vec3Sub(worldPt, bodyPosKm));
          const camFromBody = vec3Normalize(vec3Sub(frame.eyeKm, bodyPosKm));
          if (vec3Dot(dirFromBody, camFromBody) > 0.1) {
            const proj = projectWorldKmToScreen(worldPt, frame, cssWidth, cssHeight);
            if (proj.visible) {
              pickedOut.push({
                screenX: proj.x,
                screenY: proj.y,
                radiusPx: 12,
                feature: {
                  kind: "event",
                  id: ev.id,
                  title: ev.title,
                  bodyId: "earth",
                  subtitle: `${ev.category} · ${ev.lat.toFixed(2)}°, ${ev.lon.toFixed(2)}°`,
                },
              });
            }
          }
        }
      }

      if (energyVisible && energyMarkers.length > 0) {
        for (const em of energyMarkers) {
          const worldPt = surfaceLatLonToWorldKm(
            bodyPosKm,
            basis,
            radiusKm,
            em.lon,
            em.lat,
            radiusKm * (trueScale ? 0.0015 : 0.01),
          );
          const rtc = vec3Sub(worldPt, frame.eyeKm);
          pointVerts.push(rtc.x, rtc.y, rtc.z, 0.06, 0.73, 0.51, 0.98, trueScale ? 8.0 : 12.5);
          const dirFromBody = vec3Normalize(vec3Sub(worldPt, bodyPosKm));
          const camFromBody = vec3Normalize(vec3Sub(frame.eyeKm, bodyPosKm));
          if (vec3Dot(dirFromBody, camFromBody) > 0.1) {
            const proj = projectWorldKmToScreen(worldPt, frame, cssWidth, cssHeight);
            if (proj.visible) {
              pickedOut.push({
                screenX: proj.x,
                screenY: proj.y,
                radiusPx: 13,
                feature: {
                  kind: "energy",
                  id: em.id,
                  title: `NEM ${em.label}`,
                  bodyId: "earth",
                  subtitle: em.rrpText,
                },
              });
            }
          }
        }
      }

      if (satellitesVisible && satellites.length > 0) {
        const earthCenterFromEye = vec3Sub(bodyPosKm, frame.eyeKm);
        const earthDistSq = vec3Dot(earthCenterFromEye, earthCenterFromEye);
        const occludeR = radiusKm * 0.992;
        const occludeRSq = occludeR * occludeR;

        for (let satIdx = 0; satIdx < satellites.length; satIdx += 1) {
          const sat = satellites[satIdx]!;
          const satAlt = Math.max(120, sat.altitudeKm);
          const style = getSatelliteVisualStyle(sat);
          const worldPt = surfaceLatLonToWorldKm(bodyPosKm, basis, radiusKm, sat.lon, sat.lat, satAlt);
          const rtc = vec3Sub(worldPt, frame.eyeKm);
          const satSizePx = trueScale ? Math.max(4.5, style.sizePx * 0.48) : style.sizePx;
          pointVerts.push(rtc.x, rtc.y, rtc.z, style.rgb[0], style.rgb[1], style.rgb[2], 0.98, satSizePx);

          // Render smooth 3D orbital trajectory arc at true 3D altitude
          if (sat.track.length >= 2) {
            const rtcPts: Vec3d[] = [];
            if (sat.track.length >= 6) {
              // Slerp-subdivide consecutive SGP4 propagated track points at their true altitudes
              for (let ti = 0; ti < sat.track.length; ti += 1) {
                const aPt = sat.track[ti]!;
                const aUnit = latLonToLocalUnit(aPt.lon, aPt.lat);
                const aAlt = Math.max(120, aPt.altKm ?? satAlt);
                if (ti === 0) {
                  const dirW = localToWorldDirection(aUnit, basis);
                  rtcPts.push(vec3Sub(vec3Add(bodyPosKm, vec3Scale(dirW, radiusKm + aAlt)), frame.eyeKm));
                  continue;
                }
                const prevPt = sat.track[ti - 1]!;
                const prevUnit = latLonToLocalUnit(prevPt.lon, prevPt.lat);
                const prevAlt = Math.max(120, prevPt.altKm ?? satAlt);
                const dot = Math.max(-1, Math.min(1, vec3Dot(prevUnit, aUnit)));
                const angRad = Math.acos(dot);
                const subSteps = Math.max(1, Math.min(12, Math.ceil(angRad / (4 * DEG2RAD))));
                for (let s = 1; s <= subSteps; s += 1) {
                  const frac = s / subSteps;
                  const u = subSteps === 1 ? aUnit : slerpUnitVec3(prevUnit, aUnit, frac);
                  const altInterp = prevAlt + (aAlt - prevAlt) * frac;
                  const dirW = localToWorldDirection(u, basis);
                  rtcPts.push(vec3Sub(vec3Add(bodyPosKm, vec3Scale(dirW, radiusKm + altInterp)), frame.eyeKm));
                }
              }
            } else {
              const smoothUnits = buildSatelliteOrbitalRingUnits(sat.lon, sat.lat, sat.track, 128);
              const satRadiusKm = radiusKm + satAlt;
              for (const u of smoothUnits) {
                const dirWorld = localToWorldDirection(u, basis);
                const w = vec3Add(bodyPosKm, vec3Scale(dirWorld, satRadiusKm));
                rtcPts.push(vec3Sub(w, frame.eyeKm));
              }
            }
            const clipped = clipPolylineToNearPlaneRtc(rtcPts, frame.forward, nearKm);
            if (clipped.length >= 6) {
              drawLineStripRtc(g, res, vp, clipped, style.trackRgba, g.LINES);
            }
          }

          // Exact sphere-ray horizon occlusion test so hidden far-side satellites are neither clickable nor labeled
          const satDist = vec3Length(rtc);
          let occludedByEarth = false;
          if (satDist > 1e-3) {
            const rayDir = vec3Scale(rtc, 1 / satDist);
            const projAlong = vec3Dot(earthCenterFromEye, rayDir);
            if (projAlong > 0 && projAlong < satDist) {
              const perpSq = Math.max(0, earthDistSq - projAlong * projAlong);
              if (perpSq < occludeRSq) {
                occludedByEarth = true;
              }
            }
          }

          if (!occludedByEarth) {
            const proj = projectWorldKmToScreen(worldPt, frame, cssWidth, cssHeight);
            if (proj.visible) {
              const altText = `${satAlt >= 1000 ? Math.round(satAlt).toLocaleString("en-US") : satAlt.toFixed(1)} km`;
              const velText =
                typeof sat.velocityKms === "number" && Number.isFinite(sat.velocityKms)
                  ? ` · ${sat.velocityKms.toFixed(2)} km/s`
                  : "";
              const incText =
                typeof sat.inclinationDeg === "number" && Number.isFinite(sat.inclinationDeg)
                  ? ` · ${sat.inclinationDeg.toFixed(1)}° inc`
                  : "";
              pickedOut.push({
                screenX: proj.x,
                screenY: proj.y,
                radiusPx: trueScale ? 11 : 15,
                feature: {
                  kind: "satellite",
                  id: sat.id ?? `sat-${satIdx + 1}`,
                  title: sat.name,
                  bodyId: "earth",
                  subtitle: `Alt ${altText}${velText}${incText} · ${formatGroundLatLon(sat.lat, sat.lon)}`,
                  lon: sat.lon,
                  lat: sat.lat,
                  properties: {
                    id: sat.id ?? `sat-${satIdx + 1}`,
                    noradId: sat.noradId ?? null,
                    name: sat.name,
                    category: sat.category ?? style.tier,
                    orbitRegime: sat.orbitRegime ?? null,
                    altitudeKm: satAlt,
                    velocityKms: sat.velocityKms ?? null,
                    inclinationDeg: sat.inclinationDeg ?? null,
                    periodMinutes: sat.periodMinutes ?? null,
                    epochIso: sat.epochIso ?? null,
                    mode: sat.mode ?? "reference",
                    lat: sat.lat,
                    lon: sat.lon,
                  },
                },
              });
              if (style.priority <= 4) {
                latestSatLabels.push({
                  name: sat.name,
                  screenX: proj.x,
                  screenY: proj.y,
                  priority: style.priority,
                });
              }
            }
          }
        }
      }

      if (teleopMarker.visible) {
        const worldPt = surfaceLatLonToWorldKm(bodyPosKm, basis, radiusKm, teleopMarker.lon, teleopMarker.lat, radiusKm * 0.006);
        const rtc = vec3Sub(worldPt, frame.eyeKm);
        pointVerts.push(rtc.x, rtc.y, rtc.z, 0.96, 0.25, 0.25, 1.0, 14.0);
      }

      if (subsolarSpotlightEnabled && latestSubsolarPoint) {
        const sub = latestSubsolarPoint;
        const subLiftKm = Math.max(radiusKm * 0.0025, Math.min(radiusKm * 0.006, altKm * 0.0018));
        const worldPt = surfaceLatLonToWorldKm(bodyPosKm, basis, radiusKm, sub.lonDeg, sub.latDeg, subLiftKm);
        const rtc = vec3Sub(worldPt, frame.eyeKm);
        const pulseSz = 14.0 + 1.6 * Math.sin(pulsePhase * 3.2);
        pointVerts.push(rtc.x, rtc.y, rtc.z, 1.0, 0.88, 0.36, 0.98, pulseSz);

        const dirFromBody = vec3Normalize(vec3Sub(worldPt, bodyPosKm));
        const camFromBody = vec3Normalize(vec3Sub(frame.eyeKm, bodyPosKm));
        if (vec3Dot(dirFromBody, camFromBody) > 0.02) {
          const proj = projectWorldKmToScreen(worldPt, frame, cssWidth, cssHeight);
          if (proj.visible) {
            const latStr = `${Math.abs(sub.latDeg).toFixed(2)}° ${sub.latDeg >= 0 ? "N" : "S"}`;
            const lonStr = `${Math.abs(sub.lonDeg).toFixed(2)}° ${sub.lonDeg >= 0 ? "E" : "W"}`;
            const distMkm = (sub.surfaceDistanceToSunKm / 1_000_000).toFixed(2);
            pickedOut.push({
              screenX: proj.x,
              screenY: proj.y,
              radiusPx: 18,
              feature: {
                kind: "subsolar",
                id: "subsolar-point",
                title: "☀ Subsolar Point",
                bodyId: "earth",
                subtitle: `Closest point to Sun · ${latStr}, ${lonStr} · ${distMkm} Mkm · ${Math.round(sub.groundSpeedKmh).toLocaleString("en-US")} km/h`,
                lon: sub.lonDeg,
                lat: sub.latDeg,
                properties: {
                  summary: "Closest point to Sun",
                  latDeg: sub.latDeg,
                  lonDeg: sub.lonDeg,
                  heliocentricAu: sub.heliocentricAu,
                  surfaceDistanceToSunKm: sub.surfaceDistanceToSunKm,
                  groundSpeedKmh: sub.groundSpeedKmh,
                },
              },
            });
          }
        }
      }

      const qldSurfaceLiftKm = Math.min(radiusKm * 0.0014, Math.max(0.03, altKm * 0.0022));

      if (qldTransitVisible && qldTransit.length > 0) {
        const headingSegs: number[] = [];
        for (const veh of qldTransit) {
          const lift = veh.mode === "rail" ? qldSurfaceLiftKm * 1.18 : qldSurfaceLiftKm;
          const worldPt = surfaceLatLonToWorldKm(bodyPosKm, basis, radiusKm, veh.lon, veh.lat, lift);
          const rtc = vec3Sub(worldPt, frame.eyeKm);
          const colorRgb: readonly [number, number, number] =
            veh.mode === "rail"
              ? [0.22, 0.74, 0.97]
              : veh.mode === "ferry"
                ? [0.18, 0.83, 0.75]
                : veh.mode === "tram"
                  ? [0.98, 0.8, 0.08]
                  : [0.75, 0.52, 0.99];
          const pxSize =
            veh.mode === "rail" ? 10.5 : veh.mode === "ferry" ? 10.0 : veh.mode === "tram" ? 9.8 : 8.0;
          pointVerts.push(rtc.x, rtc.y, rtc.z, colorRgb[0], colorRgb[1], colorRgb[2], 0.96, pxSize);

          if (altKm < 420 && veh.bearingDeg !== null && Number.isFinite(veh.bearingDeg)) {
            const bRad = veh.bearingDeg * DEG2RAD;
            const stepDeg = Math.max(0.002, Math.min(0.015, altKm * 0.00005));
            const cosLat = Math.max(0.25, Math.cos(veh.lat * DEG2RAD));
            const nextLat = veh.lat + Math.cos(bRad) * stepDeg;
            const nextLon = veh.lon + (Math.sin(bRad) * stepDeg) / cosLat;
            const tipWorld = surfaceLatLonToWorldKm(bodyPosKm, basis, radiusKm, nextLon, nextLat, lift);
            const tipRtc = vec3Sub(tipWorld, frame.eyeKm);
            headingSegs.push(rtc.x, rtc.y, rtc.z, tipRtc.x, tipRtc.y, tipRtc.z);
          }

          const dirFromBody = vec3Normalize(vec3Sub(worldPt, bodyPosKm));
          const camFromBody = vec3Normalize(vec3Sub(frame.eyeKm, bodyPosKm));
          if (vec3Dot(dirFromBody, camFromBody) > 0.08) {
            const proj = projectWorldKmToScreen(worldPt, frame, cssWidth, cssHeight);
            if (proj.visible) {
              const speedStr = veh.speedKmh !== null ? `${Math.round(veh.speedKmh)} km/h` : "speed n/a";
              const brgStr = veh.bearingDeg !== null ? `${Math.round(veh.bearingDeg)}°` : "—";
              pickedOut.push({
                screenX: proj.x,
                screenY: proj.y,
                radiusPx: Math.max(10, pxSize + 2),
                feature: {
                  kind: "qld-transit",
                  id: veh.id,
                  title: `${veh.mode.toUpperCase()} ${veh.routeId || veh.label}`,
                  bodyId: "earth",
                  subtitle: `Vehicle ${veh.label} · ${speedStr} · Heading ${brgStr}`,
                  lon: veh.lon,
                  lat: veh.lat,
                  properties: {
                    qldCategory: "transit",
                    vehicleId: veh.id,
                    label: veh.label,
                    routeId: veh.routeId,
                    mode: veh.mode,
                    speedKmh: veh.speedKmh,
                    bearingDeg: veh.bearingDeg,
                    timestamp: veh.timestamp,
                  },
                },
              });
            }
          }
        }
        if (headingSegs.length >= 6) {
          drawLineStripRtc(g, res, vp, new Float32Array(headingSegs), [0.88, 0.96, 1.0, 0.72], g.LINES);
        }
      }

      if (qldAirQualityVisible && qldAirQuality.length > 0) {
        for (const st of qldAirQuality) {
          const worldPt = surfaceLatLonToWorldKm(bodyPosKm, basis, radiusKm, st.lon, st.lat, qldSurfaceLiftKm * 1.45);
          const rtc = vec3Sub(worldPt, frame.eyeKm);
          const rgb = hexToRgbFloat(st.colorHex || "#10b981");
          pointVerts.push(rtc.x, rtc.y, rtc.z, rgb[0], rgb[1], rgb[2], 0.98, 13.0);
          const dirFromBody = vec3Normalize(vec3Sub(worldPt, bodyPosKm));
          const camFromBody = vec3Normalize(vec3Sub(frame.eyeKm, bodyPosKm));
          if (vec3Dot(dirFromBody, camFromBody) > 0.08) {
            const proj = projectWorldKmToScreen(worldPt, frame, cssWidth, cssHeight);
            if (proj.visible) {
              const aqiText = st.aqi !== null ? `AQI ${Math.round(st.aqi)} (${st.category})` : st.category;
              const pmText = st.pm25 !== null ? ` · PM2.5 ${st.pm25.toFixed(1)} µg/m³` : "";
              const o3Text = st.ozone !== null ? ` · O₃ ${st.ozone.toFixed(3)} ppm` : "";
              pickedOut.push({
                screenX: proj.x,
                screenY: proj.y,
                radiusPx: 14,
                feature: {
                  kind: "qld-air",
                  id: st.id,
                  title: `Air Quality: ${st.name}`,
                  bodyId: "earth",
                  subtitle: `${st.region} · ${aqiText}${pmText}${o3Text}`,
                  lon: st.lon,
                  lat: st.lat,
                  properties: {
                    qldCategory: "air-quality",
                    stationId: st.id,
                    name: st.name,
                    region: st.region,
                    aqi: st.aqi,
                    category: st.category,
                    pm25: st.pm25,
                    pm10: st.pm10,
                    ozone: st.ozone,
                    no2: st.no2,
                    so2: st.so2,
                    updatedAt: st.updatedAt,
                  },
                },
              });
            }
          }
        }
      }

      if (qldIncidentsVisible && qldIncidents.length > 0) {
        const pulseBoost = 1.5 * Math.sin(pulsePhase * 4.0);
        for (const inc of qldIncidents) {
          const worldPt = surfaceLatLonToWorldKm(bodyPosKm, basis, radiusKm, inc.lon, inc.lat, qldSurfaceLiftKm * 1.75);
          const rtc = vec3Sub(worldPt, frame.eyeKm);
          const levelLower = inc.alertLevel.toLowerCase();
          const isEmergency = levelLower.includes("emergency") || levelLower.includes("severe");
          const isWatch = levelLower.includes("watch") || levelLower.includes("act") || levelLower.includes("warning");
          const rgb: readonly [number, number, number] = isEmergency
            ? [0.96, 0.22, 0.22]
            : isWatch
              ? [0.98, 0.48, 0.12]
              : [0.98, 0.75, 0.14];
          const pxSize = (isEmergency ? 15.0 : isWatch ? 13.0 : 11.5) + (isEmergency ? pulseBoost : 0);
          pointVerts.push(rtc.x, rtc.y, rtc.z, rgb[0], rgb[1], rgb[2], 0.98, pxSize);
          const dirFromBody = vec3Normalize(vec3Sub(worldPt, bodyPosKm));
          const camFromBody = vec3Normalize(vec3Sub(frame.eyeKm, bodyPosKm));
          if (vec3Dot(dirFromBody, camFromBody) > 0.08) {
            const proj = projectWorldKmToScreen(worldPt, frame, cssWidth, cssHeight);
            if (proj.visible) {
              pickedOut.push({
                screenX: proj.x,
                screenY: proj.y,
                radiusPx: 14,
                feature: {
                  kind: "qld-incident",
                  id: inc.id,
                  title: inc.title,
                  bodyId: "earth",
                  subtitle: `${inc.alertLevel} · ${inc.category}${inc.location ? ` · ${inc.location}` : ""}${inc.status ? ` (${inc.status})` : ""}`,
                  lon: inc.lon,
                  lat: inc.lat,
                  properties: {
                    qldCategory: "emergency",
                    incidentId: inc.id,
                    title: inc.title,
                    category: inc.category,
                    alertLevel: inc.alertLevel,
                    status: inc.status,
                    location: inc.location,
                    updatedAt: inc.updatedAt,
                    sourceUrl: inc.sourceUrl,
                  },
                },
              });
            }
          }
        }
      }

      if (qldEnergyVisible && qldEnergyMarkers.length > 0) {
        for (const gen of qldEnergyMarkers) {
          const worldPt = surfaceLatLonToWorldKm(bodyPosKm, basis, radiusKm, gen.lon, gen.lat, qldSurfaceLiftKm * 1.6);
          const rtc = vec3Sub(worldPt, frame.eyeKm);
          pointVerts.push(rtc.x, rtc.y, rtc.z, 0.2, 0.83, 0.6, 0.98, 12.0);
          const dirFromBody = vec3Normalize(vec3Sub(worldPt, bodyPosKm));
          const camFromBody = vec3Normalize(vec3Sub(frame.eyeKm, bodyPosKm));
          if (vec3Dot(dirFromBody, camFromBody) > 0.08) {
            const proj = projectWorldKmToScreen(worldPt, frame, cssWidth, cssHeight);
            if (proj.visible) {
              pickedOut.push({
                screenX: proj.x,
                screenY: proj.y,
                radiusPx: 13,
                feature: {
                  kind: "qld-energy",
                  id: gen.id,
                  title: gen.label,
                  bodyId: "earth",
                  subtitle: gen.summaryText,
                  lon: gen.lon,
                  lat: gen.lat,
                  properties: {
                    qldCategory: "energy",
                    generatorId: gen.id,
                    label: gen.label,
                    fuelType: gen.fuelType,
                    outputMw: gen.outputMw,
                    capacityMw: gen.capacityMw,
                    summaryText: gen.summaryText,
                  },
                },
              });
            }
          }
        }
      }
    }

    if (pointVerts.length > 0) {
      g.enable(g.BLEND);
      g.blendFunc(g.SRC_ALPHA, g.ONE_MINUS_SRC_ALPHA);
      drawPointsRtc(g, res, vp, new Float32Array(pointVerts));
    }
  }

  function renderFrame(dtSec: number): void {
    if (disposed) return;
    frameSeq += 1;

    if (playing && dtSec > 0) {
      simTimeMs += dtSec * 1000 * timeWarpMultiplier;
    }
    pulsePhase += Math.min(0.1, Math.max(0, dtSec));

    const simDate = new Date(simTimeMs);
    refreshOrbitCachesIfNeeded(simTimeMs);
    latestSnapshot = computeSolarSystemSnapshot(simDate);

    const byId = new Map<string, SolarBodyState>();
    const worldPosById = new Map<string, Vec3d>();
    for (const b of latestSnapshot) {
      byId.set(b.id, b);
      worldPosById.set(b.id, { x: b.xAu * AU_KM, y: b.yAu * AU_KM, z: b.zAu * AU_KM });
    }
    // Guarantee every moon uses exact unscaled parent-relative J2000 physical offset (zero radial push)
    for (const b of latestSnapshot) {
      if (
        b.kind === "moon" &&
        b.parentId &&
        b.parentRelXAu !== null &&
        b.parentRelYAu !== null &&
        b.parentRelZAu !== null
      ) {
        const parentPos = worldPosById.get(b.parentId);
        if (parentPos) {
          worldPosById.set(b.id, {
            x: parentPos.x + b.parentRelXAu * AU_KM,
            y: parentPos.y + b.parentRelYAu * AU_KM,
            z: parentPos.z + b.parentRelZAu * AU_KM,
          });
        }
      }
    }
    const earthPosKm = worldPosById.get("earth") ?? { x: AU_KM, y: 0, z: 0 };
    latestSubsolarPoint = computeSubsolarPoint(simDate, earthPosKm);

    // Record live subsolar surface exposure trail when Paint Path is active
    if (subsolarPaintEnabled) {
      if (lastSubsolarTrailSampleMs === null) {
        subsolarTrail.push({
          utcMs: simTimeMs,
          latDeg: latestSubsolarPoint.latDeg,
          lonDeg: latestSubsolarPoint.lonDeg,
          localUnit: latestSubsolarPoint.localUnit,
        });
        lastSubsolarTrailSampleMs = simTimeMs;
        subsolarTrailDirty = true;
      } else {
        const deltaMs = Math.abs(simTimeMs - lastSubsolarTrailSampleMs);
        if (deltaMs >= 30_000) {
          const segSamples = sampleSubsolarTrailSegment(lastSubsolarTrailSampleMs, simTimeMs, 600_000, 160);
          if (segSamples.length > 0) {
            for (const s of segSamples) {
              subsolarTrail.push(s);
            }
            if (subsolarTrail.length > MAX_SUBSOLAR_TRAIL_POINTS) {
              subsolarTrail = subsolarTrail.slice(subsolarTrail.length - MAX_SUBSOLAR_TRAIL_POINTS);
            }
            lastSubsolarTrailSampleMs = simTimeMs;
            subsolarTrailDirty = true;
          }
        }
      }
    }

    // Evaluate smooth continuous 3D camera flight or exponential wheel zoom damping
    let overrideFocusPosKm: Vec3d | undefined;
    if (activeFlight) {
      const targetPos = worldPosById.get(activeFlight.to.focusBodyId) ?? { x: 0, y: 0, z: 0 };
      const step = evaluateCameraFlight(activeFlight, performance.now(), targetPos);
      camera = step.camera;
      targetDistanceKm = camera.distanceKm;
      overrideFocusPosKm = step.focusPosKm;
      if (step.done) {
        activeFlight = null;
      }
    } else if (subsolarTracking && subsolarSpotlightEnabled && camera.focusBodyId === "earth") {
      camera = {
        ...camera,
        lonDeg: latestSubsolarPoint.lonDeg,
        latDeg: clampLatDeg(latestSubsolarPoint.latDeg),
      };
    }
    const localGroundElevKm =
      camera.focusBodyId === "earth" && demSampler.getConfig() !== null
        ? sampleScaledElevationKm(camera.latDeg, camera.lonDeg)
        : undefined;
    if (!activeFlight && Math.abs(targetDistanceKm - camera.distanceKm) > camera.distanceKm * 1e-4) {
      const lerp = dtSec > 0 ? 1 - Math.exp(-Math.min(0.12, dtSec) * 11) : 1;
      const logCur = Math.log(Math.max(1, camera.distanceKm));
      const logDst = Math.log(Math.max(1, targetDistanceKm));
      camera = {
        ...camera,
        distanceKm: clampCameraDistanceKm(
          camera.focusBodyId,
          Math.exp(logCur + (logDst - logCur) * lerp),
          subsurfaceMode.allowUndergroundCamera,
          localGroundElevKm,
        ),
      };
    }

    const frame = computeTwinCameraFrame(
      camera,
      latestSnapshot,
      simDate,
      cssWidth,
      cssHeight,
      overrideFocusPosKm,
      {
        allowUnderground: subsurfaceMode.allowUndergroundCamera,
        ...(localGroundElevKm !== undefined ? { minGroundElevKm: localGroundElevKm } : {}),
      },
    );
    latestFrame = frame;

    const sunPosKm = worldPosById.get("sun") ?? { x: 0, y: 0, z: 0 };
    const sunObsBasis = computeSolarObserverHemisphereBasis({
      id: "goes-19",
      label: "GOES-19 SUVI",
      observerPosKm: earthPosKm,
      sunPosKm,
    });
    const sunHemisphere = classifySunCameraHemisphere(frame.eyeKm, sunPosKm, sunObsBasis);
    const sunObsFacing = Math.max(0, Math.min(1, (sunHemisphere.facingDot + 0.35) / 0.7));

    const pickedBodies: ProjectedBodyPick[] = [];
    const pickedFeatures: ProjectedMarkerPick[] = [];
    const fabricPicks: FabricPickCandidate[] = [];
    latestSatLabels = [];
    latestDeepSkyLabels = [];

    if (gl && gpu && !gl.isContextLost()) {
      const res = gpu;
      res.tileManager.beginFrame(frameSeq);
      res.customRasterManager.beginFrame(frameSeq);
      res.liveSunManager.advance(dtSec);

      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0.008, 0.016, 0.038, 1.0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

      // === PASS 1: DEEP SPACE (Starfield, Orbits, Asteroid Belt, Sun, Far Solar System Bodies) ===
      const farNearKm = Math.max(500, frame.distanceKm * 1e-4);
      const farFarKm = 4.5e10; // ~300 AU
      const vpDeep = buildRtcViewProjectionMatrix(frame, farNearKm, farFarKm);

      // 1a-0. Gossamer Deep-Space Milky Way Galactic Dust Band (60.2 deg inclination to ecliptic)
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(false);
      gl.useProgram(res.milkyWayProg);
      gl.uniform3f(gl.getUniformLocation(res.milkyWayProg, "uForward"), frame.forward.x, frame.forward.y, frame.forward.z);
      gl.uniform3f(gl.getUniformLocation(res.milkyWayProg, "uRight"), frame.right.x, frame.right.y, frame.right.z);
      gl.uniform3f(gl.getUniformLocation(res.milkyWayProg, "uUp"), frame.up.x, frame.up.y, frame.up.z);
      gl.uniform1f(gl.getUniformLocation(res.milkyWayProg, "uTanHalfY"), Math.tan(frame.fovYRad * 0.5));
      gl.uniform1f(gl.getUniformLocation(res.milkyWayProg, "uAspect"), frame.aspect);
      gl.uniform3f(gl.getUniformLocation(res.milkyWayProg, "uGalCenter"), galacticBasis.east0.x, galacticBasis.east0.y, galacticBasis.east0.z);
      gl.uniform3f(gl.getUniformLocation(res.milkyWayProg, "uGalEast"), galacticBasis.east90.x, galacticBasis.east90.y, galacticBasis.east90.z);
      gl.uniform3f(gl.getUniformLocation(res.milkyWayProg, "uGalNorth"), galacticBasis.pole.x, galacticBasis.pole.y, galacticBasis.pole.z);
      gl.bindVertexArray(res.coronaVao);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.enable(gl.DEPTH_TEST);

      // 1a. Starfield sky dome (blackbody stellar color temperatures + power-law brightness)
      gl.useProgram(res.starProg);
      gl.uniformMatrix4fv(gl.getUniformLocation(res.starProg, "uViewProj"), false, vpDeep);
      gl.uniform1f(gl.getUniformLocation(res.starProg, "uDpr"), dpr);
      gl.bindVertexArray(res.starVao);
      gl.drawArrays(gl.POINTS, 0, starData.length / 7);
      gl.depthMask(true);

      // 1b. Main Asteroid Belt (live Keplerian particles when zoomed out > 0.02 AU; in 1:1 Scale only shown as subtle guide when Orbits is ON)
      if (frame.distanceKm > 0.02 * AU_KM && (!trueScale || showOrbits)) {
        const daysSinceJ2000 = (simTimeMs - Date.UTC(2000, 0, 1, 12, 0, 0)) / 86_400_000;
        const astBuf = new Float32Array(asteroidSeeds.length * 8);
        const astAlpha = trueScale ? 0.16 : 0.36;
        const astSize = trueScale ? 1.2 : 1.6;
        let aOff = 0;
        for (const dot of asteroidSeeds) {
          const ang = dot.angle0 + dot.omegaRadPerDay * daysSinceJ2000;
          const cosN = Math.cos(dot.nodeRad);
          const sinN = Math.sin(dot.nodeRad);
          const u = Math.cos(ang);
          const v = Math.sin(ang);
          const cosI = Math.cos(dot.inclRad);
          const sinI = Math.sin(dot.inclRad);
          const wx = dot.rAu * (u * cosN - v * cosI * sinN) * AU_KM;
          const wy = dot.rAu * (u * sinN + v * cosI * cosN) * AU_KM;
          const wz = dot.rAu * (v * sinI) * AU_KM;
          astBuf[aOff++] = wx - frame.eyeKm.x;
          astBuf[aOff++] = wy - frame.eyeKm.y;
          astBuf[aOff++] = wz - frame.eyeKm.z;
          astBuf[aOff++] = 0.72;
          astBuf[aOff++] = 0.78;
          astBuf[aOff++] = 0.85;
          astBuf[aOff++] = astAlpha;
          astBuf[aOff++] = astSize;
        }
        drawPointsRtc(gl, res, vpDeep, astBuf);
      }

      // 1c. True 3D inclined Keplerian orbits (256-seg) & moon orbits (192-seg), near-plane clipped (zero V-kinks!)
      if (showOrbits) {
        const helioOrbitFade = computeHeliocentricOrbitFade(frame.distanceKm);
        for (const meta of SOLAR_SYSTEM_BODIES) {
          if (meta.id === "sun") continue;
          const isFocus = meta.id === frame.focusBodyId;
          const rgb = hexToRgbFloat(isFocus ? meta.accentColor : meta.color);

          if (meta.kind === "moon") {
            const parentId = resolveVisualParentId(meta);
            if (!parentId) continue;
            const parentPos = worldPosById.get(parentId);
            if (!parentPos) continue;
            const distToParent = vec3Length(vec3Sub(parentPos, frame.eyeKm));
            if (distToParent > 0.35 * AU_KM && parentId !== frame.focusBodyId && meta.id !== frame.focusBodyId) {
              continue;
            }
            // Gently fade Earth's Moon orbit line out when orbiting close to Earth (< 35,000 km) so it doesn't slash behind ISS hero views
            let moonFade = 1;
            if (!isFocus && parentId === "earth" && frame.focusBodyId === "earth") {
              const mfRaw = (frame.distanceKm - 35_000) / (180_000 - 35_000);
              const mf = Math.max(0, Math.min(1, mfRaw));
              moonFade = mf * mf * (3 - 2 * mf);
            }
            if (moonFade <= 0.005) {
              continue;
            }
            const pts = moonLocalOrbitCache.get(meta.id);
            if (!pts || pts.length < 2) continue;
            const rtcPts: Vec3d[] = [];
            for (const p of pts) {
              rtcPts.push({
                x: parentPos.x + p.xAu * AU_KM - frame.eyeKm.x,
                y: parentPos.y + p.yAu * AU_KM - frame.eyeKm.y,
                z: parentPos.z + p.zAu * AU_KM - frame.eyeKm.z,
              });
            }
            const clipped = clipPolylineToNearPlaneRtc(rtcPts, frame.forward, farNearKm);
            if (clipped.length >= 6) {
              drawLineStripRtc(gl, res, vpDeep, clipped, [rgb[0], rgb[1], rgb[2], (isFocus ? 0.78 : 0.34) * moonFade], gl.LINES);
            }
          } else {
            // Gently fade heliocentric planetary orbits out when zoomed close to Earth/Moon/Mars so solar-system grid lines never slash across orbital views
            if (helioOrbitFade <= 0.005) {
              continue;
            }
            const pts = heliocentricOrbitCache.get(meta.id);
            if (!pts || pts.length < 2) continue;
            const rtcPts: Vec3d[] = [];
            for (const p of pts) {
              rtcPts.push({
                x: p.xAu * AU_KM - frame.eyeKm.x,
                y: p.yAu * AU_KM - frame.eyeKm.y,
                z: p.zAu * AU_KM - frame.eyeKm.z,
              });
            }
            const clipped = clipPolylineToNearPlaneRtc(rtcPts, frame.forward, farNearKm);
            if (clipped.length >= 6) {
              const baseAlpha = isFocus ? 0.78 : meta.kind === "spacecraft" ? 0.36 : 0.28;
              drawLineStripRtc(gl, res, vpDeep, clipped, [rgb[0], rgb[1], rgb[2], baseAlpha * helioOrbitFade], gl.LINES);
            }
          }
        }
      }

      // 1d. Animated light-speed (c) telemetry beam from Earth -> Focused Body (hidden in pure naked-eye 1:1 Scale when Orbits is OFF)
      const focusState = byId.get(frame.focusBodyId);
      if (focusState && focusState.id !== "earth" && frame.distanceKm > frame.focusRadiusKm * 4 && (!trueScale || showOrbits)) {
        const targetPos = worldPosById.get(focusState.id)!;
        const beamVerts = new Float32Array([
          earthPosKm.x - frame.eyeKm.x,
          earthPosKm.y - frame.eyeKm.y,
          earthPosKm.z - frame.eyeKm.z,
          targetPos.x - frame.eyeKm.x,
          targetPos.y - frame.eyeKm.y,
          targetPos.z - frame.eyeKm.z,
        ]);
        drawLineStripRtc(gl, res, vpDeep, beamVerts, [0.22, 0.74, 0.97, 0.55], gl.LINES);

        // Traveling photon pulse packet
        const pulseT = (pulsePhase * 0.38) % 1;
        const px = earthPosKm.x + (targetPos.x - earthPosKm.x) * pulseT - frame.eyeKm.x;
        const py = earthPosKm.y + (targetPos.y - earthPosKm.y) * pulseT - frame.eyeKm.y;
        const pz = earthPosKm.z + (targetPos.z - earthPosKm.z) * pulseT - frame.eyeKm.z;
        drawPointsRtc(gl, res, vpDeep, new Float32Array([px, py, pz, 0.95, 0.98, 1.0, 0.98, trueScale ? 4.5 : 11.0]));
      }

      // Determine near pass boundary: focused body & any body within nearFarKm render at high-precision Pass 2!
      const isCloseOrUnderground = frame.signedAltitudeKm < 2.0 || subsurfaceMode.enabled;
      const nearNearKm = isCloseOrUnderground
        ? Math.max(0.004, Math.min(Math.max(0.02, Math.abs(frame.signedAltitudeKm)) * 0.015, frame.focusRadiusKm * 0.08))
        : Math.max(0.04, Math.min(frame.altitudeKm * 0.015, frame.focusRadiusKm * 0.08));
      const nearFarKm = Math.max(frame.focusRadiusKm * 80, frame.distanceKm * 8);
      const isNearPassBody = (b: SolarBodyState, distToEyeKm: number): boolean => {
        if (b.id === frame.focusBodyId && frame.focusBodyId !== "sun") {
          return true;
        }
        return distToEyeKm > nearNearKm * 2 && distToEyeKm < nearFarKm * 0.75;
      };

      const spacecraftPoints: number[] = [];
      const planetGlintPoints: number[] = [];
      const farCrosshairSegs: number[] = [];
      const nearBodies: { readonly state: SolarBodyState; readonly meta: SolarBodyMetadata | null; readonly worldPos: Vec3d; readonly distToEyeKm: number }[] = [];
      const tanHalfYFrame = Math.tan(frame.fovYRad * 0.5);
      const fPxFrame = cssHeight / (2 * tanHalfYFrame);

      const pushTrueScaleSubpixelIndicator = (
        state: SolarBodyState,
        meta: SolarBodyMetadata | null,
        rel: Vec3d,
        distToEyeKm: number,
        glintsOut: number[],
        crosshairsOut: number[],
      ): void => {
        const isDistantMinorMoon =
          state.kind === "moon" &&
          state.id !== "moon" &&
          state.id !== frame.focusBodyId &&
          resolveVisualParentId(state) !== frame.focusBodyId &&
          frame.distanceKm > 0.25 * AU_KM;
        if (isDistantMinorMoon) {
          return;
        }
        const isClosePlanetSky =
          frame.focusBodyId !== "sun" &&
          frame.distanceKm < 0.015 * AU_KM &&
          state.id !== "sun" &&
          state.id !== frame.focusBodyId &&
          resolveVisualParentId(state) !== frame.focusBodyId &&
          !(frame.focusBodyId === "moon" && state.id === "earth");

        // Crisp <= 2 px real-star pinpoint glint (never inflates the 3D sphere!)
        if (state.kind === "spacecraft") {
          if (!showOrbits && state.id !== frame.focusBodyId) {
            return;
          }
          const rgb = hexToRgbFloat(meta?.color ?? "#57d9ff");
          glintsOut.push(rel.x, rel.y, rel.z, rgb[0], rgb[1], rgb[2], 0.9, 1.6);
        } else if (state.id === "sun") {
          glintsOut.push(rel.x, rel.y, rel.z, 1.0, 0.96, 0.82, 0.98, 2.0);
        } else if (state.kind === "planet") {
          const glintRgb = hexToRgbFloat(meta?.accentColor ?? meta?.color ?? "#f8fafc");
          const glintPx =
            state.id === "venus" || state.id === "jupiter" || state.id === "earth" || state.id === "saturn"
              ? 2.0
              : 1.7;
          glintsOut.push(rel.x, rel.y, rel.z, glintRgb[0], glintRgb[1], glintRgb[2], 0.95, glintPx);
        } else if (!isClosePlanetSky) {
          const glintRgb = hexToRgbFloat(meta?.accentColor ?? meta?.color ?? "#e2e8f0");
          glintsOut.push(rel.x, rel.y, rel.z, glintRgb[0], glintRgb[1], glintRgb[2], 0.88, 1.5);
        }

        // Subtle clickable crosshair when Orbits is ON (hidden cleanly when Orbits is OFF for pure naked-eye space realism)
        if (showOrbits && !isClosePlanetSky) {
          const worldPerPx = (2 * Math.max(1, distToEyeKm) * tanHalfYFrame) / Math.max(240, cssHeight);
          const tickIn = worldPerPx * 4.5;
          const tickOut = worldPerPx * 8.5;
          const tickDirs: readonly Vec3d[] = [
            frame.up,
            vec3Scale(frame.up, -1),
            frame.right,
            vec3Scale(frame.right, -1),
          ];
          for (const td of tickDirs) {
            const p0 = vec3Add(rel, vec3Scale(td, tickIn));
            const p1 = vec3Add(rel, vec3Scale(td, tickOut));
            crosshairsOut.push(p0.x, p0.y, p0.z, p1.x, p1.y, p1.z);
          }
        }
      };

      // 1e. Render all distant Solar System bodies in Pass 1
      for (const state of latestSnapshot) {
        const worldPos = worldPosById.get(state.id)!;
        const meta = metaById.get(state.id) ?? getSolarBodyMetadata(state.id);
        const rel = vec3Sub(worldPos, frame.eyeKm);
        const distToEyeKm = vec3Length(rel);
        const physR = getBodyPhysicalRadiusKm(state.id);
        const visR = computeAdaptiveBodyRadiusKm(
          state.id,
          physR,
          distToEyeKm,
          state.id === frame.focusBodyId,
          frame.distanceKm,
          trueScale,
        );

        // Record clickable pick projection
        const proj = projectWorldKmToScreen(worldPos, frame, cssWidth, cssHeight);
        if (proj.visible) {
          const radPx = Math.max(6, (visR / Math.max(1, proj.depthKm)) * fPxFrame);
          pickedBodies.push({
            body: state,
            meta,
            screenX: proj.x,
            screenY: proj.y,
            radiusPx: radPx,
            depthKm: proj.depthKm,
          });
        }

        if (state.kind === "spacecraft") {
          const isL2Sibling =
            (state.id === "jwst" || state.id === "roman") &&
            (frame.focusBodyId === "jwst" || frame.focusBodyId === "roman");
          if (frame.distanceKm >= 0.015 * AU_KM || state.id === frame.focusBodyId || isL2Sibling) {
            if (trueScale) {
              pushTrueScaleSubpixelIndicator(state, meta, rel, distToEyeKm, planetGlintPoints, farCrosshairSegs);
            } else {
              const rgb = hexToRgbFloat(meta?.color ?? "#57d9ff");
              spacecraftPoints.push(rel.x, rel.y, rel.z, rgb[0], rgb[1], rgb[2], 0.96, 10.5);
            }
          }
          continue;
        }

        if (isNearPassBody(state, distToEyeKm)) {
          nearBodies.push({ state, meta, worldPos, distToEyeKm });
          continue;
        }

        const basis = computeBodyOrientationBasis(state.id, simDate, worldPos, earthPosKm);
        const sunDir = state.id === "sun" ? { x: 0, y: 0, z: 1 } : vec3Normalize(vec3Scale(worldPos, -1));
        const styleId =
          state.id === "sun"
            ? 1
            : state.id === "earth"
              ? 2
              : state.id === "mars"
                ? 3
                : state.id === "jupiter"
                  ? 4
                  : state.id === "saturn"
                    ? 5
                    : state.id === "moon"
                      ? 6
                      : 0;

        const screenRadiusPx = (visR / Math.max(1, distToEyeKm)) * fPxFrame;
        const screenDiameterPx = screenRadiusPx * 2;
        if (trueScale) {
          if (screenDiameterPx < 2.0) {
            pushTrueScaleSubpixelIndicator(state, meta, rel, distToEyeKm, planetGlintPoints, farCrosshairSegs);
          }
        } else if (state.id !== "sun" && state.kind === "planet" && screenRadiusPx < 2.2) {
          // Distant planet viewed from planetary orbit: render as a crisp, subtle star-like pinpoint celestial glint (like Venus/Jupiter/Saturn from ISS)
          const glintRgb = hexToRgbFloat(meta?.accentColor ?? meta?.color ?? "#f8fafc");
          const glintPx = state.id === "venus" || state.id === "jupiter" ? 5.2 : state.id === "saturn" || state.id === "mars" ? 4.4 : 3.4;
          planetGlintPoints.push(rel.x, rel.y, rel.z, glintRgb[0], glintRgb[1], glintRgb[2], 0.92, glintPx);
        }

        if (state.id === "sun") {
          drawSunSphere(gl, res, vpDeep, rel, visR, basis, sunObsBasis);
          drawSunCorona(gl, res, vpDeep, rel, frame, visR, sunObsFacing);
        } else {
          drawProceduralBody(gl, res, vpDeep, rel, visR, basis, sunDir, meta, styleId);
          if (meta?.hasRings && screenRadiusPx >= (trueScale ? 0.5 : 1.2)) {
            drawPlanetaryRings(gl, res, vpDeep, rel, visR, basis, sunDir, meta);
          }
        }
      }

      if (farCrosshairSegs.length > 0) {
        gl.disable(gl.DEPTH_TEST);
        gl.depthMask(false);
        drawLineStripRtc(gl, res, vpDeep, new Float32Array(farCrosshairSegs), [0.68, 0.86, 1.0, 0.38], gl.LINES);
        gl.depthMask(true);
        gl.enable(gl.DEPTH_TEST);
      }

      if (planetGlintPoints.length > 0) {
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
        gl.depthMask(false);
        drawPointsRtc(gl, res, vpDeep, new Float32Array(planetGlintPoints), 1);
        gl.depthMask(true);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      }

      if (spacecraftPoints.length > 0) {
        drawPointsRtc(gl, res, vpDeep, new Float32Array(spacecraftPoints), 0);
      }

      // 1f. Dec 7, 2026 Nancy Grace Roman First-Light Deep-Sky Targets on the 3D celestial sphere
      const deepSkyVisibleNow =
        showDeepSky &&
        deepSkyTargets.length > 0 &&
        (frame.distanceKm >= 0.015 * AU_KM || frame.focusBodyId === "roman" || frame.focusBodyId === "jwst");
      if (deepSkyVisibleNow) {
        const SKY_RADIUS_KM = 2.0e10;
        const reticleSegs: number[] = [];
        const deepSkyGlints: number[] = [];
        const tanHalfY = Math.tan(frame.fovYRad * 0.5);
        const worldPerPx = (2 * SKY_RADIUS_KM * tanHalfY) / Math.max(240, cssHeight);
        const pulseScale = 1 + 0.08 * Math.sin(pulsePhase * 2.2);
        const diamondR = worldPerPx * 11.0 * pulseScale;
        const tickIn = worldPerPx * 14.0;
        const tickOut = worldPerPx * 21.0;

        for (const target of deepSkyTargets) {
          const dir = target.unitDirEcliptic;
          const rtc = vec3Scale(dir, SKY_RADIUS_KM);
          const worldPt = vec3Add(frame.eyeKm, rtc);
          const proj = projectWorldKmToScreen(worldPt, frame, cssWidth, cssHeight);
          if (!proj.visible) {
            continue;
          }

          // Screen-aligned luminous astronomical diamond + 4 reticle ticks on the celestial sphere
          const rightV = vec3Scale(frame.right, diamondR);
          const upV = vec3Scale(frame.up, diamondR);
          const top = vec3Add(rtc, upV);
          const right = vec3Add(rtc, rightV);
          const bottom = vec3Sub(rtc, upV);
          const left = vec3Sub(rtc, rightV);
          reticleSegs.push(
            top.x, top.y, top.z, right.x, right.y, right.z,
            right.x, right.y, right.z, bottom.x, bottom.y, bottom.z,
            bottom.x, bottom.y, bottom.z, left.x, left.y, left.z,
            left.x, left.y, left.z, top.x, top.y, top.z,
          );
          const tickDirs: readonly Vec3d[] = [
            frame.up,
            vec3Scale(frame.up, -1),
            frame.right,
            vec3Scale(frame.right, -1),
          ];
          for (const td of tickDirs) {
            const p0 = vec3Add(rtc, vec3Scale(td, tickIn));
            const p1 = vec3Add(rtc, vec3Scale(td, tickOut));
            reticleSegs.push(p0.x, p0.y, p0.z, p1.x, p1.y, p1.z);
          }
          deepSkyGlints.push(rtc.x, rtc.y, rtc.z, 0.98, 0.78, 1.0, 0.96, 9.0);

          if (proj.x >= 8 && proj.x <= cssWidth - 8 && proj.y >= 48 && proj.y <= cssHeight - 54) {
            pickedFeatures.push({
              screenX: proj.x,
              screenY: proj.y,
              radiusPx: 22,
              feature: {
                kind: "deep-sky",
                id: target.id,
                title: target.name,
                bodyId: "sun",
                subtitle: `${target.constellation} · ${target.distanceLabel} · Roman First Light (${target.releaseDate})`,
                properties: {
                  id: target.id,
                  name: target.name,
                  shortLabel: target.shortLabel,
                  raDeg: target.raDeg,
                  decDeg: target.decDeg,
                  constellation: target.constellation,
                  distanceLabel: target.distanceLabel,
                  releaseDate: target.releaseDate,
                  summary: target.summary,
                  nasaGalleryUrl: target.nasaGalleryUrl,
                  unitDirEcliptic: target.unitDirEcliptic,
                },
              },
            });
            latestDeepSkyLabels.push({
              id: target.id,
              shortLabel: target.shortLabel,
              screenX: proj.x,
              screenY: proj.y,
            });
          }
        }

        if (reticleSegs.length > 0) {
          gl.disable(gl.DEPTH_TEST);
          gl.depthMask(false);
          drawLineStripRtc(gl, res, vpDeep, new Float32Array(reticleSegs), [0.95, 0.72, 1.0, 0.9], gl.LINES);
          drawPointsRtc(gl, res, vpDeep, new Float32Array(deepSkyGlints), 1);
          gl.depthMask(true);
          gl.enable(gl.DEPTH_TEST);
        }
      }

      // === PASS 2: NEAR HIGH-PRECISION STAGE (Clear Depth Only — SAME WebGL2 Frame!) ===
      if (nearBodies.length > 0) {
        gl.clear(gl.DEPTH_BUFFER_BIT);
        const vpNear = buildRtcViewProjectionMatrix(frame, nearNearKm, nearFarKm);
        const nearGlintPoints: number[] = [];
        const nearCrosshairSegs: number[] = [];

        // Sort far-to-near so translucent atmospheres & rings layer cleanly
        nearBodies.sort((a, b) => b.distToEyeKm - a.distToEyeKm);

        for (const item of nearBodies) {
          const { state, meta, worldPos, distToEyeKm } = item;
          const rel = vec3Sub(worldPos, frame.eyeKm);
          const physR = getBodyPhysicalRadiusKm(state.id);
          const visR = computeAdaptiveBodyRadiusKm(
            state.id,
            physR,
            distToEyeKm,
            state.id === frame.focusBodyId,
            frame.distanceKm,
            trueScale,
          );
          const screenRadiusPx = (visR / Math.max(1, distToEyeKm)) * fPxFrame;
          const screenDiameterPx = screenRadiusPx * 2;
          const basis = computeBodyOrientationBasis(state.id, simDate, worldPos, earthPosKm);
          const sunDir = state.id === "sun" ? { x: 0, y: 0, z: 1 } : vec3Normalize(vec3Scale(worldPos, -1));
          const styleId =
            state.id === "sun"
              ? 1
              : state.id === "earth"
                ? 2
                : state.id === "mars"
                  ? 3
                  : state.id === "jupiter"
                    ? 4
                    : state.id === "saturn"
                      ? 5
                      : state.id === "moon"
                        ? 6
                        : 0;

          if (trueScale && screenDiameterPx < 2.0) {
            pushTrueScaleSubpixelIndicator(state, meta, rel, distToEyeKm, nearGlintPoints, nearCrosshairSegs);
          }

          // 2a-2b. Planetary Surface + Unified Surface-to-Subsurface 4D Depth & Cutaway Compositing
          const willDrawTiles =
            isTiledSurfaceBody(state.id) && distToEyeKm < visR * (state.id === "earth" ? 90 : 45);
          const hasSubsurfaceLayers =
            state.id === "earth" &&
            state.id === frame.focusBodyId &&
            distToEyeKm < visR * 25 &&
            (surfaceMeshes.size > 0 ||
              curtainLayers.size > 0 ||
              tubularPaths.size > 0 ||
              fluxOverlays.size > 0 ||
              satVolumes.size > 0);
          const earthSubsurfaceActive = state.id === "earth" && subsurfaceMode.enabled;
          const surfaceTranslucent = earthSubsurfaceActive && subsurfaceMode.surfaceOpacity < 0.999;

          if (surfaceTranslucent) {
            // X-ray / translucent surface mode: render subsurface layers FIRST with full depth test so
            // underground geometry depth-sorts cleanly without sphere occlusion, then blend surface over top!
            if (hasSubsurfaceLayers) {
              drawSubsurfaceLayers(gl, res, vpNear, worldPos, basis, sunDir, frame);
            }
            if (subsurfaceMode.surfaceOpacity > 0.004) {
              gl.enable(gl.BLEND);
              gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
              gl.depthMask(false);
              if (willDrawTiles) {
                drawTiledPlanetarySurface(gl, res, vpNear, state.id, worldPos, rel, visR, basis, sunDir, frame);
              } else {
                drawProceduralBody(gl, res, vpNear, rel, visR, basis, sunDir, meta, styleId);
              }
              gl.depthMask(true);
            }
          } else {
            // Standard opaque surface OR punched cutaway window (discard in surface shader clears depth in hole!)
            if (state.id === "sun") {
              drawSunSphere(gl, res, vpNear, rel, visR, basis, sunObsBasis);
              drawSunCorona(gl, res, vpNear, rel, frame, visR, sunObsFacing);
            } else {
              if (willDrawTiles) {
                gl.enable(gl.POLYGON_OFFSET_FILL);
                gl.polygonOffset(2, 2);
              }
              drawProceduralBody(gl, res, vpNear, rel, visR, basis, sunDir, meta, styleId);
              if (willDrawTiles) {
                gl.disable(gl.POLYGON_OFFSET_FILL);
              }
            }

            if (willDrawTiles) {
              drawTiledPlanetarySurface(gl, res, vpNear, state.id, worldPos, rel, visR, basis, sunDir, frame);
            }

            if (hasSubsurfaceLayers) {
              drawSubsurfaceLayers(gl, res, vpNear, worldPos, basis, sunDir, frame);
            }
          }

          // 2b-ii. Translucent Golden Painted Subsolar Exposure Trail directly on Earth's curved surface
          if (state.id === "earth" && subsolarPaintEnabled && subsolarTrail.length >= 2) {
            drawSubsolarPaintedTrail(gl, res, vpNear, rel, visR, basis, frame);
          }

          // 2b-iii. Subtle 3D Orbital Cloud Veil on Earth Satellite Mode (fades cleanly out below 2,000 km altitude!)
          if (state.id === "earth" && basemapMode === "satellite" && (!earthSubsurfaceActive || frame.signedAltitudeKm > 400)) {
            drawEarthCloudDeck(gl, res, vpNear, rel, visR, basis, sunDir, Math.max(0, distToEyeKm - visR));
          }

          // 2c. Physically-Based Rayleigh + Mie Atmospheric Limb Halo (zero hard outer cutoff, pitch-dark night limb)
          if (state.id === "earth" && !(earthSubsurfaceActive && frame.signedAltitudeKm < 120)) {
            drawAtmosphereRim(
              gl,
              res,
              vpNear,
              rel,
              visR,
              sunDir,
              [0.24, 0.62, 1.0],
              trueScale ? 1.018 : 1.058,
              trueScale ? 0.78 : 0.92,
              0,
            );
            // 2c-ii. Seamless 48-Segment Volumetric 3D Solar Spotlight Cone extending toward the Sun
            if (subsolarSpotlightEnabled) {
              drawSubsolarBeam(gl, res, vpNear, rel, visR, sunDir);
            }
          } else if (state.id === "mars") {
            drawAtmosphereRim(
              gl,
              res,
              vpNear,
              rel,
              visR,
              sunDir,
              [0.96, 0.62, 0.38],
              trueScale ? 1.015 : 1.044,
              trueScale ? 0.52 : 0.64,
              1,
            );
          } else if (state.id === "venus" || state.id === "titan") {
            drawAtmosphereRim(
              gl,
              res,
              vpNear,
              rel,
              visR,
              sunDir,
              [0.96, 0.82, 0.52],
              trueScale ? 1.016 : 1.045,
              trueScale ? 0.44 : 0.52,
              2,
            );
          }

          // 2d. 3D Sunlit Planetary Rings with analytic planet shadow (Saturn, Uranus)
          if (meta?.hasRings && (!trueScale || screenRadiusPx >= 0.5)) {
            drawPlanetaryRings(gl, res, vpNear, rel, visR, basis, sunDir, meta);
          }

          // 2e. Fabric GeoJSON Overlays (Points/Lines/Polygons/3D Extrusions) & Right-Handed 3D GLB Models on Earth
          if (
            state.id === "earth" &&
            state.id === frame.focusBodyId &&
            distToEyeKm < visR * 25 &&
            (geoJsonOverlays.size > 0 || mountedModels.size > 0)
          ) {
            renderFabricOverlaysAndModels(gl, res, vpNear, worldPos, basis, visR, sunDir, frame, fabricPicks);
          }

          // 2f. Live 3D Data Layers on Earth / Moon / Mars when in planetary vicinity
          if (isTiledSurfaceBody(state.id) && state.id === frame.focusBodyId && distToEyeKm < visR * 20) {
            renderPlanetaryDataLayers(gl, res, vpNear, state.id, worldPos, basis, visR, nearNearKm, frame, pickedFeatures);
          }
        }

        if (nearCrosshairSegs.length > 0) {
          gl.disable(gl.DEPTH_TEST);
          gl.depthMask(false);
          drawLineStripRtc(gl, res, vpNear, new Float32Array(nearCrosshairSegs), [0.68, 0.86, 1.0, 0.38], gl.LINES);
          gl.depthMask(true);
          gl.enable(gl.DEPTH_TEST);
        }

        if (nearGlintPoints.length > 0) {
          gl.enable(gl.BLEND);
          gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
          gl.depthMask(false);
          drawPointsRtc(gl, res, vpNear, new Float32Array(nearGlintPoints), 1);
          gl.depthMask(true);
          gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        }
      }
    }

    latestPickedBodies = pickedBodies;
    latestPickedFeatures = pickedFeatures;
    latestFabricPicks = fabricPicks;

    // --- Crisp Non-Overlapping Projected 2D Labels (DOM overlay, zero extra <canvas>) ---
    updateProjectedLabels(pickedBodies, frame, earthPosKm, worldPosById);

    // Expose clean diagnostic data attributes on viewport container
    const scaleReadout = formatContinuousScaleReadout(frame.distanceKm, frame.focusRadiusKm, frame.focusBodyId);
    const tileStats = gpu?.tileManager.getStats() ?? { cachedCount: 0, inflightCount: 0, loadedTotal: 0 };
    const liveSunState = gpu?.liveSunManager.getState() ?? createInitialLiveSunState(liveSunChannel);
    hostContainer.dataset["focusBody"] = frame.focusBodyId;
    hostContainer.dataset["altitudeKm"] = frame.altitudeKm.toFixed(1);
    hostContainer.dataset["tilesLoaded"] = String(tileStats.loadedTotal);
    hostContainer.dataset["subsolar"] = subsolarSpotlightEnabled ? "on" : "off";
    hostContainer.dataset["subsolarPaint"] = subsolarPaintEnabled ? "on" : "off";
    hostContainer.dataset["deepSky"] = showDeepSky ? "on" : "off";
    hostContainer.dataset["trueScale"] = trueScale ? "on" : "off";
    hostContainer.dataset["sunChannel"] = liveSunState.channel;
    hostContainer.dataset["sunMode"] = liveSunState.mode;
    hostContainer.dataset["sunFramesLoaded"] = String(liveSunState.loadedFrames);
    hostContainer.dataset["sunHemisphere"] = sunHemisphere.side;
    hostContainer.dataset["sunSubEarthLatDeg"] = sunObsBasis.subObserverLatDeg.toFixed(2);
    hostContainer.dataset["satellitesCount"] = String(satellitesVisible ? satellites.length : 0);

    const nowMs = performance.now();
    if (nowMs - lastUiTickMs >= 160 || dtSec === 0) {
      lastUiTickMs = nowMs;
      const isNearSurfaceBody: TiledBodyId | null =
        isTiledSurfaceBody(frame.focusBodyId) && frame.distanceKm < frame.focusRadiusKm * 22
          ? frame.focusBodyId
          : null;
      callbacks.onTelemetryTick(
        {
          simDate,
          focusBodyId: frame.focusBodyId,
          focusBody: byId.get(frame.focusBodyId) ?? null,
          distanceKm: frame.distanceKm,
          altitudeKm: frame.altitudeKm,
          scaleShort: scaleReadout.shortText,
          scaleFull: scaleReadout.fullText,
          lonDeg: camera.lonDeg,
          latDeg: camera.latDeg,
          isNearSurfaceBody,
          tilesLoadedTotal: tileStats.loadedTotal,
          subsolarPoint: latestSubsolarPoint,
          subsolarSpotlightEnabled,
          subsolarTracking,
          subsolarPaintEnabled,
          subsolarTrailCount: subsolarTrail.length,
          subsolarTrailIsYearSweep,
          trueScale,
          liveSun: liveSunState,
          sunCameraHemisphere: sunHemisphere.side,
          sunSubEarthLatDeg: sunObsBasis.subObserverLatDeg,
        },
        latestSnapshot,
      );
    }
  }

  function updateProjectedLabels(
    bodies: readonly ProjectedBodyPick[],
    frame: TwinCameraFrame,
    earthPosKm: Vec3d,
    worldPosById: ReadonlyMap<string, Vec3d>,
  ): void {
    const priority = (p: ProjectedBodyPick): number => {
      if (p.body.id === frame.focusBodyId) return 0;
      if (p.body.id === "sun") return 1;
      if (p.body.id === "earth") return 2;
      if (p.body.kind === "planet") return 3;
      if (resolveVisualParentId(p.body) === frame.focusBodyId) return 4;
      if (p.body.kind === "spacecraft") return 5;
      if (p.body.kind === "dwarf") return 6;
      return 7;
    };

    const sorted = [...bodies].sort((a, b) => priority(a) - priority(b));
    const placed: { x1: number; y1: number; x2: number; y2: number }[] = [];
    let labelIdx = 0;

    // 0. Live Subsolar Point marker label ("☀ Subsolar") when spotlight is enabled on Earth
    if (
      subsolarSpotlightEnabled &&
      latestSubsolarPoint &&
      frame.focusBodyId === "earth" &&
      frame.distanceKm < frame.focusRadiusKm * 20
    ) {
      const subDir = vec3Normalize(vec3Sub(latestSubsolarPoint.worldPosKm, earthPosKm));
      const camFromEarth = vec3Normalize(vec3Sub(frame.eyeKm, earthPosKm));
      if (vec3Dot(subDir, camFromEarth) > 0.04) {
        const subProj = projectWorldKmToScreen(latestSubsolarPoint.worldPosKm, frame, cssWidth, cssHeight);
        if (subProj.visible) {
          const lx = subProj.x + 14;
          const ly = subProj.y - 12;
          if (lx > 12 && lx + 82 < cssWidth - 12 && ly > 62 && ly < cssHeight - 76) {
            const node = getLabelNode(labelIdx++);
            node.className = "pg-3d-label pg-3d-label-subsolar";
            node.textContent = "☀ Subsolar";
            node.style.transform = `translate3d(${Math.round(lx)}px, ${Math.round(ly)}px, 0) translate(0, -50%)`;
            node.hidden = false;
            placed.push({ x1: lx - 4, y1: ly - 11, x2: lx + 84, y2: ly + 11 });
          }
        }
      }
    }

    // 1. Midpoint light-time (c) pill when viewing another body from space (hidden in pure naked-eye 1:1 Scale when Orbits is OFF)
    const focusBody = bodies.find((b) => b.body.id === frame.focusBodyId);
    if (
      focusBody &&
      focusBody.body.id !== "earth" &&
      frame.distanceKm > frame.focusRadiusKm * 5 &&
      (!trueScale || showOrbits)
    ) {
      const earthProj = projectWorldKmToScreen(earthPosKm, frame, cssWidth, cssHeight);
      const targetPos = worldPosById.get(focusBody.body.id);
      const targetProj = targetPos ? projectWorldKmToScreen(targetPos, frame, cssWidth, cssHeight) : null;
      if (earthProj.visible && targetProj?.visible) {
        const segLen = Math.hypot(targetProj.x - earthProj.x, targetProj.y - earthProj.y);
        if (segLen >= 90) {
          const mx = (earthProj.x + targetProj.x) * 0.5;
          const my = (earthProj.y + targetProj.y) * 0.5 - 12;
          if (mx > 64 && mx < cssWidth - 64 && my > 62 && my < cssHeight - 76) {
            const node = getLabelNode(labelIdx++);
            node.className = "pg-3d-label pg-3d-label-lighttime";
            node.textContent = `c · ${formatLightTimeSeconds(focusBody.body.oneWayLightSeconds)}`;
            node.style.transform = `translate3d(${Math.round(mx)}px, ${Math.round(my)}px, 0) translate(-50%, -50%)`;
            node.hidden = false;
            placed.push({ x1: mx - 46, y1: my - 11, x2: mx + 46, y2: my + 11 });
          }
        }
      }
    }

    // 2. Solar System body labels (hide self label when zoomed close, hide occluded distant bodies,
    // and hide cleanly in 1:1 Scale when Orbits is OFF for pure naked-eye space realism!)
    const focusRelFromEye = vec3Sub(frame.focusPosKm, frame.eyeKm);
    const focusDistFromEye = vec3Length(focusRelFromEye);
    const focusDirFromEye = vec3Normalize(focusRelFromEye);
    const focusOccludeRadiusKm = frame.focusRadiusKm * 1.02;

    if (!trueScale || showOrbits) {
      for (const item of sorted) {
        if (labelIdx >= 18) break;
        const isSelfClose = item.body.id === frame.focusBodyId && frame.distanceKm < frame.focusRadiusKm * 8;
        if (isSelfClose) continue;
        // When orbiting close to a planet/moon (< 0.015 AU), keep labels to Sun + local system (avoid cluttering Earth's sky with distant pinpoint planet labels)
        if (
          frame.focusBodyId !== "sun" &&
          frame.distanceKm < 0.015 * AU_KM &&
          item.body.id !== "sun" &&
          item.body.id !== frame.focusBodyId &&
          resolveVisualParentId(item.body) !== frame.focusBodyId &&
          !(frame.focusBodyId === "moon" && item.body.id === "earth")
        ) {
          continue;
        }
        if (item.body.id !== frame.focusBodyId && frame.focusBodyId !== "sun" && item.depthKm > focusDistFromEye) {
          const bodyPos = worldPosById.get(item.body.id);
          if (bodyPos) {
            const rayDir = vec3Normalize(vec3Sub(bodyPos, frame.eyeKm));
            const projAlong = vec3Dot(focusRelFromEye, rayDir);
            if (projAlong > 0 && projAlong < item.depthKm) {
              const perpSq = Math.max(0, focusDistFromEye * focusDistFromEye - projAlong * projAlong);
              if (perpSq < focusOccludeRadiusKm * focusOccludeRadiusKm) {
                continue;
              }
            }
          }
        }
        if (
          item.body.kind === "moon" &&
          item.body.id !== "moon" &&
          item.body.id !== frame.focusBodyId &&
          resolveVisualParentId(item.body) !== frame.focusBodyId &&
          frame.distanceKm > 0.25 * AU_KM &&
          vec3Dot(focusDirFromEye, focusDirFromEye) > 0
        ) {
          continue;
        }

        const labelPadPx = trueScale ? Math.min(28, Math.max(item.radiusPx, 8)) + 5 : Math.min(28, item.radiusPx) + 6;
        const lx = item.screenX + labelPadPx;
        const ly = item.screenY;
        const w = item.body.name.length * 6.8 + 14;
        const h = 18;
        if (lx < 12 || lx + w > cssWidth - 12 || ly < 60 || ly > cssHeight - 74) {
          continue;
        }
        const box = { x1: lx - 2, y1: ly - h * 0.5, x2: lx + w, y2: ly + h * 0.5 };
        const collides = placed.some((p) => !(box.x2 < p.x1 || box.x1 > p.x2 || box.y2 < p.y1 || box.y1 > p.y2));
        if (collides) continue;
        placed.push(box);

        const node = getLabelNode(labelIdx++);
        node.className =
          item.body.id === frame.focusBodyId
            ? "pg-3d-label pg-3d-label-active"
            : item.body.kind === "spacecraft"
              ? "pg-3d-label pg-3d-label-probe"
              : "pg-3d-label";
        node.textContent = item.body.name;
        node.style.transform = `translate3d(${Math.round(lx)}px, ${Math.round(ly)}px, 0) translate(0, -50%)`;
        node.hidden = false;
      }
    }

    // 3. Priority live Earth orbital satellite labels (ISS, Tiangong, Hubble, NOAA-20/21, Himawari-9)
    if (satellitesVisible && latestSatLabels.length > 0 && frame.focusBodyId === "earth") {
      const sortedSats = [...latestSatLabels].sort((a, b) => a.priority - b.priority);
      let satLabelsPlaced = 0;
      for (const sat of sortedSats) {
        if (satLabelsPlaced >= 6 || labelIdx >= 24) break;
        const lx = sat.screenX + 12;
        const ly = sat.screenY;
        const w = sat.name.length * 6.5 + 14;
        const h = 18;
        if (lx < 12 || lx + w > cssWidth - 12 || ly < 60 || ly > cssHeight - 74) {
          continue;
        }
        const box = { x1: lx - 2, y1: ly - h * 0.5, x2: lx + w, y2: ly + h * 0.5 };
        if (placed.some((p) => !(box.x2 < p.x1 || box.x1 > p.x2 || box.y2 < p.y1 || box.y1 > p.y2))) {
          continue;
        }
        placed.push(box);
        const node = getLabelNode(labelIdx++);
        node.className = "pg-3d-label pg-3d-label-sat";
        node.textContent = sat.name;
        node.style.transform = `translate3d(${Math.round(lx)}px, ${Math.round(ly)}px, 0) translate(0, -50%)`;
        node.hidden = false;
        satLabelsPlaced += 1;
      }
    }

    // 4. Dec 7, 2026 Roman First-Light Deep-Sky Target celestial sphere labels
    if (showDeepSky && latestDeepSkyLabels.length > 0) {
      for (const ds of latestDeepSkyLabels) {
        if (labelIdx >= 26) break;
        const text = `✦ ${ds.shortLabel}`;
        const lx = ds.screenX + 14;
        const ly = ds.screenY;
        const w = text.length * 6.4 + 14;
        const h = 18;
        if (lx < 12 || lx + w > cssWidth - 12 || ly < 60 || ly > cssHeight - 74) {
          continue;
        }
        const box = { x1: lx - 2, y1: ly - h * 0.5, x2: lx + w, y2: ly + h * 0.5 };
        if (placed.some((p) => !(box.x2 < p.x1 || box.x1 > p.x2 || box.y2 < p.y1 || box.y1 > p.y2))) {
          continue;
        }
        placed.push(box);
        const node = getLabelNode(labelIdx++);
        node.className = "pg-3d-label pg-3d-label-deepsky";
        node.textContent = text;
        node.style.transform = `translate3d(${Math.round(lx)}px, ${Math.round(ly)}px, 0) translate(0, -50%)`;
        node.hidden = false;
      }
    }

    for (let i = labelIdx; i < labelPool.length; i += 1) {
      labelPool[i]!.hidden = true;
    }
  }

  // --- Pointer, Wheel & Touch Navigation ---
  const activePointers = new Map<number, { x: number; y: number }>();
  let dragStartX = 0;
  let dragStartY = 0;
  let lastDragX = 0;
  let lastDragY = 0;
  let pointerMovedPx = 0;
  let tiltMode = false;
  let lastPinchDist = 0;
  let lastTapMs = 0;
  let lastTapTarget = "";
  let panAnchorLatLon: { readonly lonDeg: number; readonly latDeg: number; readonly radiusKm: number } | null = null;
  let orbitPivotLatLon: { readonly lonDeg: number; readonly latDeg: number; readonly rangeKm: number } | null = null;

  function computePinchDist(): number {
    const pts = [...activePointers.values()];
    if (pts.length < 2) return 0;
    return Math.hypot(pts[0]!.x - pts[1]!.x, pts[0]!.y - pts[1]!.y);
  }

  const onContextMenu = (ev: MouseEvent): void => {
    ev.preventDefault();
  };

  function getActiveGroundElevKm(latDeg: number, lonDeg: number): number {
    if (camera.focusBodyId !== "earth" || demSampler.getConfig() === null) {
      return 0;
    }
    return sampleScaledElevationKm(latDeg, lonDeg);
  }

  function raycastSphereAtRadiusLatLon(
    sx: number,
    sy: number,
    radiusKm: number,
    frameOverride: TwinCameraFrame = latestFrame,
  ): { readonly lonDeg: number; readonly latDeg: number; readonly tKm: number } | null {
    const rayDir = screenPixelToWorldRay(sx, sy, cssWidth, cssHeight, frameOverride);
    const oc = vec3Sub(frameOverride.eyeKm, frameOverride.focusPosKm);
    const b = vec3Dot(oc, rayDir);
    const c = vec3Dot(oc, oc) - radiusKm * radiusKm;
    const disc = b * b - c;
    if (disc < 0) return null;
    const t = -b - Math.sqrt(disc);
    if (t <= 0) return null;
    const hitWorld = vec3Add(frameOverride.eyeKm, vec3Scale(rayDir, t));
    const radialWorld = vec3Normalize(vec3Sub(hitWorld, frameOverride.focusPosKm));
    const local = worldToLocalDirection(radialWorld, frameOverride.focusBasis);
    const latDeg = Math.asin(Math.max(-1, Math.min(1, local.z))) * (180 / Math.PI);
    const lonDeg = Math.atan2(local.y, local.x) * (180 / Math.PI);
    return { lonDeg, latDeg, tKm: t };
  }

  const onPointerDown = (ev: PointerEvent): void => {
    if (ev.button !== 0 && ev.button !== 2 && ev.pointerType === "mouse") return;
    activeFlight = null;
    subsolarTracking = false;
    try {
      canvas.setPointerCapture(ev.pointerId);
    } catch {
      // Synthetic events in tests may omit pointer capture.
    }
    activePointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (activePointers.size === 1) {
      dragStartX = ev.clientX;
      dragStartY = ev.clientY;
      lastDragX = ev.clientX;
      lastDragY = ev.clientY;
      pointerMovedPx = 0;
      tiltMode = ev.button === 2 || ev.shiftKey;
      panAnchorLatLon = null;
      orbitPivotLatLon = null;
      const rect = canvas.getBoundingClientRect();
      const sx = ev.clientX - rect.left;
      const sy = ev.clientY - rect.top;
      if (isTiledSurfaceBody(camera.focusBodyId) && latestFrame.distanceKm < latestFrame.focusRadiusKm * 3.0) {
        const groundElevKm = getActiveGroundElevKm(camera.latDeg, camera.lonDeg);
        const surfR = latestFrame.focusRadiusKm + groundElevKm;
        if (tiltMode) {
          const centerHit = raycastSphereAtRadiusLatLon(cssWidth * 0.5, cssHeight * 0.5, surfR);
          if (centerHit) {
            orbitPivotLatLon = { lonDeg: centerHit.lonDeg, latDeg: centerHit.latDeg, rangeKm: centerHit.tKm };
          }
        } else {
          const hit = raycastSphereAtRadiusLatLon(sx, sy, surfR);
          if (hit) {
            panAnchorLatLon = { lonDeg: hit.lonDeg, latDeg: hit.latDeg, radiusKm: surfR };
          }
        }
      }
    } else if (activePointers.size === 2) {
      lastPinchDist = computePinchDist();
      pointerMovedPx = 999;
      panAnchorLatLon = null;
      orbitPivotLatLon = null;
    }
  };

  function testModel3dRayHit(sx: number, sy: number, cand: FabricPickCandidate): number | null {
    const m = cand.modelWorldRtc;
    const b = cand.modelBounds;
    if (m && b) {
      // Transform RTC ray (origin = 0, dir = worldRay) into model-local space by inverting upper 3x3 + translation
      const rayDir = screenPixelToWorldRay(sx, sy, cssWidth, cssHeight, latestFrame);
      const tx = m[12] ?? 0;
      const ty = m[13] ?? 0;
      const tz = m[14] ?? 0;
      const a00 = m[0] ?? 1;
      const a10 = m[1] ?? 0;
      const a20 = m[2] ?? 0;
      const a01 = m[4] ?? 0;
      const a11 = m[5] ?? 1;
      const a21 = m[6] ?? 0;
      const a02 = m[8] ?? 0;
      const a12 = m[9] ?? 0;
      const a22 = m[10] ?? 1;

      const c00 = a11 * a22 - a12 * a21;
      const c01 = -(a10 * a22 - a12 * a20);
      const c02 = a10 * a21 - a11 * a20;
      const c10 = -(a01 * a22 - a02 * a21);
      const c11 = a00 * a22 - a02 * a20;
      const c12 = -(a00 * a21 - a01 * a20);
      const c20 = a01 * a12 - a02 * a11;
      const c21 = -(a00 * a12 - a02 * a10);
      const c22 = a00 * a11 - a01 * a10;

      const det = a00 * c00 + a01 * c01 + a02 * c02;
      if (Math.abs(det) > 1e-24) {
        const invDet = 1 / det;
        const ox = -tx;
        const oy = -ty;
        const oz = -tz;
        const localOrigin: Vec3d = {
          x: (c00 * ox + c10 * oy + c20 * oz) * invDet,
          y: (c01 * ox + c11 * oy + c21 * oz) * invDet,
          z: (c02 * ox + c12 * oy + c22 * oz) * invDet,
        };
        const localDir: Vec3d = {
          x: (c00 * rayDir.x + c10 * rayDir.y + c20 * rayDir.z) * invDet,
          y: (c01 * rayDir.x + c11 * rayDir.y + c21 * rayDir.z) * invDet,
          z: (c02 * rayDir.x + c12 * rayDir.y + c22 * rayDir.z) * invDet,
        };
        const pad = 0.05;
        const tHit = intersectRayAabb(
          localOrigin,
          localDir,
          [b.min[0] - pad, b.min[1] - pad, b.min[2] - pad],
          [b.max[0] + pad, b.max[1] + pad, b.max[2] + pad],
        );
        if (tHit !== null) {
          return tHit;
        }
      }
    }
    const dScreen = Math.hypot(sx - cand.screenX, sy - cand.screenY);
    if (dScreen <= cand.radiusPx) {
      return cand.depthKm;
    }
    return null;
  }

  function pickSubsurfaceFeatureAtScreen(sx: number, sy: number): FeatureSelectEvent | null {
    if (
      latestFrame.focusBodyId !== "earth" ||
      (surfaceMeshes.size === 0 &&
        curtainLayers.size === 0 &&
        tubularPaths.size === 0 &&
        fluxOverlays.size === 0 &&
        satVolumes.size === 0)
    ) {
      return null;
    }
    const rayDirWorld = screenPixelToWorldRay(sx, sy, cssWidth, cssHeight, latestFrame);
    let bestEvent: FeatureSelectEvent | null = null;
    let bestT = Number.POSITIVE_INFINITY;

    // 1. Tubular paths (prioritize thin borehole tubes with screen-adaptive minimum radius)
    const minTubePickRadiusKm = Math.max(0.008, Math.abs(latestFrame.signedAltitudeKm) * 0.006);
    for (const entry of tubularPaths.values()) {
      if (entry.spec.visible === false || entry.spec.pickable === false || !entry.buffers) continue;
      if (!isWithinTemporalWindow(simTimeMs, entry.spec.visibleFrom, entry.spec.visibleUntil)) continue;
      const localRay = worldRayToAnchorLocalRay(
        latestFrame.eyeKm,
        rayDirWorld,
        latestFrame.focusPosKm,
        latestFrame.focusBasis,
        entry.buffers.anchorLocalKm,
      );
      const hit = pickTubularPathRay(localRay.origin, localRay.dir, entry.buffers, minTubePickRadiusKm, depthClip);
      if (hit && hit.tKm < bestT) {
        bestT = hit.tKm;
        bestEvent = {
          layerId: entry.spec.id,
          featureId: entry.spec.id,
          kind: "tubular-path",
          properties: entry.spec.properties ? { ...entry.spec.properties } : {},
          lngLat: [hit.lonDeg, hit.latDeg],
          elevationM: hit.elevM,
          elevM: hit.elevM,
          ...(hit.measuredDepthM !== undefined ? { measuredDepthM: hit.measuredDepthM } : {}),
        };
      }
    }

    // 2. Vertical curtain cross-sections
    for (const entry of curtainLayers.values()) {
      if (entry.spec.visible === false || entry.spec.pickable === false || !entry.buffers) continue;
      if (!isWithinTemporalWindow(simTimeMs, entry.spec.visibleFrom, entry.spec.visibleUntil)) continue;
      const localRay = worldRayToAnchorLocalRay(
        latestFrame.eyeKm,
        rayDirWorld,
        latestFrame.focusPosKm,
        latestFrame.focusBasis,
        entry.buffers.anchorLocalKm,
      );
      const mask = normalizeCurtainLiveMask(entry.spec.liveMask);
      const hit = pickCurtainRay(localRay.origin, localRay.dir, entry.buffers, depthClip, mask);
      if (hit && hit.tKm < bestT) {
        bestT = hit.tKm;
        bestEvent = {
          layerId: entry.spec.id,
          featureId: entry.spec.id,
          kind: "curtain",
          properties: entry.spec.properties ? { ...entry.spec.properties } : {},
          lngLat: [hit.lonDeg, hit.latDeg],
          elevationM: hit.elevM,
          elevM: hit.elevM,
          ...(hit.distanceM !== undefined ? { distanceM: hit.distanceM } : {}),
        };
      }
    }

    // 3. Subsurface surface meshes (exact double-sided Möller-Trumbore ray-triangle)
    for (const entry of surfaceMeshes.values()) {
      if (entry.spec.visible === false || entry.spec.pickable === false || !entry.data || !entry.buffers) continue;
      if (!isWithinTemporalWindow(simTimeMs, entry.spec.visibleFrom, entry.spec.visibleUntil)) continue;
      const localRay = worldRayToAnchorLocalRay(
        latestFrame.eyeKm,
        rayDirWorld,
        latestFrame.focusPosKm,
        latestFrame.focusBasis,
        entry.buffers.anchorLocalKm,
      );
      const hit = pickSurfaceMeshRay(localRay.origin, localRay.dir, entry.data, entry.buffers, depthClip);
      if (hit && hit.tKm < bestT) {
        bestT = hit.tKm;
        bestEvent = {
          layerId: entry.spec.id,
          featureId: entry.spec.id,
          kind: "surface-mesh",
          properties: {
            ...(entry.spec.properties ?? {}),
            ...(hit.value !== null && hit.value !== undefined ? { value: hit.value } : {}),
          },
          lngLat: [hit.lonDeg, hit.latDeg],
          elevationM: hit.elevM,
          elevM: hit.elevM,
        };
      }
    }

    // 4. Animated Physical Flux Overlays
    for (const entry of fluxOverlays.values()) {
      if (entry.spec.visible === false || entry.spec.pickable === false || !entry.buffers) continue;
      if (!isWithinTemporalWindow(simTimeMs, entry.spec.visibleFrom, entry.spec.visibleUntil)) continue;
      const localRay = worldRayToAnchorLocalRay(
        latestFrame.eyeKm,
        rayDirWorld,
        latestFrame.focusPosKm,
        latestFrame.focusBasis,
        entry.buffers.anchorLocalKm,
      );
      const hit = pickFluxOverlayRay(localRay.origin, localRay.dir, entry.buffers, minTubePickRadiusKm, depthClip);
      if (hit && hit.tKm < bestT) {
        bestT = hit.tKm;
        bestEvent = {
          layerId: entry.spec.id,
          featureId: entry.spec.id,
          kind: "flux-overlay",
          properties: {
            ...(entry.spec.properties ?? {}),
            domain: entry.spec.domain,
            ...(entry.spec.magnitude !== undefined ? { magnitude: entry.spec.magnitude } : {}),
            ...(entry.spec.unit !== undefined ? { unit: entry.spec.unit } : {}),
          },
          lngLat: [hit.lonDeg, hit.latDeg],
          elevationM: hit.elevM,
          elevM: hit.elevM,
          ...(hit.measuredDepthM !== undefined ? { measuredDepthM: hit.measuredDepthM } : {}),
        };
      }
    }

    // 5. 3D SAT Volumes & Underground Corridors
    const earthR = getBodyPhysicalRadiusKm("earth");
    for (const entry of satVolumes.values()) {
      if (entry.spec.visible === false || entry.spec.pickable === false || !entry.buffers) continue;
      if (!isWithinTemporalWindow(simTimeMs, entry.spec.visibleFrom, entry.spec.visibleUntil)) continue;
      const localRay = worldRayToAnchorLocalRay(
        latestFrame.eyeKm,
        rayDirWorld,
        latestFrame.focusPosKm,
        latestFrame.focusBasis,
        entry.buffers.anchorLocalKm,
      );
      const hit = pickSatVolumeRay(localRay.origin, localRay.dir, entry.buffers, depthClip, earthR);
      if (hit && hit.tKm < bestT) {
        bestT = hit.tKm;
        bestEvent = {
          layerId: entry.spec.id,
          featureId: entry.spec.id,
          kind: "sat-volume",
          properties: {
            ...(entry.spec.properties ?? {}),
            status: entry.buffers.status,
            ...(entry.spec.label !== undefined ? { label: entry.spec.label } : {}),
          },
          lngLat: [hit.lonDeg, hit.latDeg],
          elevationM: hit.elevM,
          elevM: hit.elevM,
        };
      }
    }

    return bestEvent;
  }

  function pickFabricFeatureAtScreen(sx: number, sy: number): FeatureSelectEvent | null {
    // 0. Subsurface 3D meshes, curtains, and tubular paths (exact ray-triangle / ray-quad / ray-segment picking)
    const subsurfaceHit = pickSubsurfaceFeatureAtScreen(sx, sy);
    if (subsurfaceHit) {
      return subsurfaceHit;
    }

    // 1. 3D GLB models (closest 3D Ray-AABB or projected screen bounding sphere)
    let bestModel: FeatureSelectEvent | null = null;
    let bestModelDepth = Number.POSITIVE_INFINITY;
    for (const cand of latestFabricPicks) {
      if (cand.kind !== "model3d") continue;
      const tHit = testModel3dRayHit(sx, sy, cand);
      if (tHit !== null && tHit < bestModelDepth) {
        bestModelDepth = tHit;
        bestModel = cand.event;
      }
    }
    if (bestModel) {
      return bestModel;
    }

    // 2. GeoJSON Points (closest screen circle)
    let bestPoint: FeatureSelectEvent | null = null;
    let bestPointDist = Number.POSITIVE_INFINITY;
    for (const cand of latestFabricPicks) {
      if (cand.kind !== "point") continue;
      const d = Math.hypot(sx - cand.screenX, sy - cand.screenY);
      if (d <= cand.radiusPx && d < bestPointDist) {
        bestPointDist = d;
        bestPoint = cand.event;
      }
    }
    if (bestPoint) {
      return bestPoint;
    }

    // 3. GeoJSON Extruded Prisms & Polygons (3D raycast to top/base sphere + point-in-polygon)
    const baseHit = raycastFocusSphereLatLon(sx, sy, cssWidth, cssHeight, latestFrame);
    let bestPoly: FeatureSelectEvent | null = null;
    let bestPolyDepth = Number.POSITIVE_INFINITY;
    for (const cand of latestFabricPicks) {
      if ((cand.kind !== "extrusion" && cand.kind !== "polygon") || !cand.polygonRings) continue;
      let hitCoord: { readonly lonDeg: number; readonly latDeg: number } | null = null;
      if (cand.extrusionTopKm !== undefined && cand.extrusionTopKm > 0) {
        const topHit = raycastSphereAtRadiusLatLon(sx, sy, latestFrame.focusRadiusKm + cand.extrusionTopKm);
        if (topHit && pointInPolygonRings2D(topHit.lonDeg, topHit.latDeg, cand.polygonRings)) {
          hitCoord = topHit;
        }
      }
      if (!hitCoord && baseHit && pointInPolygonRings2D(baseHit.lonDeg, baseHit.latDeg, cand.polygonRings)) {
        hitCoord = baseHit;
      }
      if (hitCoord && cand.depthKm < bestPolyDepth) {
        bestPolyDepth = cand.depthKm;
        bestPoly = {
          ...cand.event,
          lngLat: [hitCoord.lonDeg, hitCoord.latDeg],
          elevationM: demSampler.sampleElevationM(hitCoord.latDeg, hitCoord.lonDeg),
        };
      }
    }
    if (bestPoly) {
      return bestPoly;
    }

    // 4. GeoJSON LineStrings (closest screen segment within 8 px)
    let bestLine: FeatureSelectEvent | null = null;
    let bestLineDist = 8.5;
    for (const cand of latestFabricPicks) {
      if (cand.kind !== "line" || !cand.polylineScreenPts) continue;
      for (let i = 0; i + 1 < cand.polylineScreenPts.length; i += 1) {
        const a = cand.polylineScreenPts[i]!;
        const b = cand.polylineScreenPts[i + 1]!;
        const d = distancePointToSegment2D(sx, sy, a[0], a[1], b[0], b[1]);
        if (d < bestLineDist) {
          bestLineDist = d;
          bestLine = cand.event;
        }
      }
    }
    if (bestLine) {
      return bestLine;
    }

    return null;
  }

  function convertPublicMarkerToFeatureEvent(feat: TwinPickedFeature): FeatureSelectEvent {
    const lon =
      typeof feat.lon === "number" && Number.isFinite(feat.lon)
        ? feat.lon
        : typeof feat.node?.x === "number" && Number.isFinite(feat.node.x)
          ? feat.node.x
          : camera.lonDeg;
    const lat =
      typeof feat.lat === "number" && Number.isFinite(feat.lat)
        ? feat.lat
        : typeof feat.node?.y === "number" && Number.isFinite(feat.node.y)
          ? feat.node.y
          : camera.latDeg;
    return {
      layerId: `public-${feat.kind}`,
      featureId: feat.id,
      kind: "public-4d",
      properties: {
        ...(feat.properties ?? {}),
        title: feat.title,
        kind: feat.kind,
        bodyId: feat.bodyId,
        ...(feat.subtitle ? { subtitle: feat.subtitle } : {}),
        ...(feat.node?.jurisdiction ? { jurisdiction: feat.node.jurisdiction } : {}),
      },
      lngLat: [lon, lat],
      elevationM: feat.bodyId === "earth" ? demSampler.sampleElevationM(lat, lon) : null,
    };
  }

  function pickHoverEventAtScreen(sx: number, sy: number): FeatureSelectEvent | null {
    const fabricHit = pickFabricFeatureAtScreen(sx, sy);
    if (fabricHit) return fabricHit;

    let bestFeat: ProjectedMarkerPick | null = null;
    let bestFeatDist = Number.POSITIVE_INFINITY;
    for (const f of latestPickedFeatures) {
      const d = Math.hypot(sx - f.screenX, sy - f.screenY);
      if (d <= f.radiusPx && d < bestFeatDist) {
        bestFeatDist = d;
        bestFeat = f;
      }
    }
    if (bestFeat) {
      return convertPublicMarkerToFeatureEvent(bestFeat.feature);
    }

    for (const b of latestPickedBodies) {
      if (b.body.id === camera.focusBodyId && latestFrame.distanceKm < latestFrame.focusRadiusKm * 6) {
        continue;
      }
      const hitR = Math.max(18, b.radiusPx + 6);
      if (Math.hypot(sx - b.screenX, sy - b.screenY) <= hitR) {
        return {
          layerId: "solar-system",
          featureId: b.body.id,
          kind: "celestial",
          properties: {
            name: b.body.name,
            bodyKind: b.body.kind,
            heliocentricAu: b.body.heliocentricAu,
          },
          lngLat: [0, 0],
          elevationM: null,
        };
      }
    }
    return null;
  }

  const onPointerMove = (ev: PointerEvent): void => {
    if (!activePointers.has(ev.pointerId)) {
      if (
        callbacks.onFeatureHover ||
        latestFabricPicks.length > 0 ||
        surfaceMeshes.size > 0 ||
        curtainLayers.size > 0 ||
        tubularPaths.size > 0
      ) {
        const rect = canvas.getBoundingClientRect();
        const sx = ev.clientX - rect.left;
        const sy = ev.clientY - rect.top;
        const hovered = pickHoverEventAtScreen(sx, sy);
        const hoverKey = hovered ? `${hovered.kind}:${hovered.layerId}:${hovered.featureId ?? ""}` : "";
        canvas.style.cursor = hovered ? "pointer" : "";
        if (hoverKey !== lastHoveredKey) {
          lastHoveredKey = hoverKey;
          callbacks.onFeatureHover?.(hovered);
        }
      }
      return;
    }
    activePointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (activePointers.size === 1) {
      const dx = ev.clientX - lastDragX;
      const dy = ev.clientY - lastDragY;
      lastDragX = ev.clientX;
      lastDragY = ev.clientY;
      pointerMovedPx = Math.max(pointerMovedPx, Math.hypot(ev.clientX - dragStartX, ev.clientY - dragStartY));

      if (tiltMode) {
        const nextBearing = camera.bearingRad - dx * 0.0055;
        const nextTilt = clampTiltRad(camera.tiltRad - dy * 0.0055, subsurfaceMode.allowUndergroundCamera);
        if (orbitPivotLatLon && isTiledSurfaceBody(camera.focusBodyId)) {
          // Ground-pivot 360-degree orbit/tilt keeping the looked-at target centered!
          const r = latestFrame.focusRadiusKm;
          const horizKm = Math.min(r * 0.35, Math.abs(latestFrame.signedAltitudeKm) * Math.tan(Math.min(1.38, nextTilt)));
          const shiftDeg = (horizKm / Math.max(1, r)) * RAD2DEG;
          const nextLat = clampLatDeg(orbitPivotLatLon.latDeg - shiftDeg * Math.cos(nextBearing));
          const cosLat = Math.max(0.15, Math.cos(orbitPivotLatLon.latDeg * DEG2RAD));
          const nextLon = wrapLonDeg(orbitPivotLatLon.lonDeg - (shiftDeg * Math.sin(nextBearing)) / cosLat);
          camera = {
            ...camera,
            lonDeg: nextLon,
            latDeg: nextLat,
            bearingRad: nextBearing,
            tiltRad: nextTilt,
          };
        } else {
          camera = {
            ...camera,
            bearingRad: nextBearing,
            tiltRad: nextTilt,
          };
        }
      } else {
        let pannedByRay = false;
        if (panAnchorLatLon && isTiledSurfaceBody(camera.focusBodyId)) {
          const rect = canvas.getBoundingClientRect();
          const curHit = raycastSphereAtRadiusLatLon(ev.clientX - rect.left, ev.clientY - rect.top, panAnchorLatLon.radiusKm);
          if (curHit) {
            let dLon = panAnchorLatLon.lonDeg - curHit.lonDeg;
            if (dLon > 180) dLon -= 360;
            if (dLon < -180) dLon += 360;
            const dLat = panAnchorLatLon.latDeg - curHit.latDeg;
            // Guard against grazing horizon singularities while keeping 1:1 ground lock under the cursor
            const maxStepDeg = Math.max(0.2, Math.min(25, (Math.max(0.05, latestFrame.altitudeKm) / latestFrame.focusRadiusKm) * RAD2DEG * 2.5));
            if (Math.abs(dLon) <= maxStepDeg && Math.abs(dLat) <= maxStepDeg) {
              camera = {
                ...camera,
                lonDeg: wrapLonDeg(camera.lonDeg + dLon),
                latDeg: clampLatDeg(camera.latDeg + dLat),
              };
              pannedByRay = true;
            }
          }
        }
        if (!pannedByRay) {
          // Scale angular pan speed cleanly to current altitude ratio so both site-level and Solar-System orbits feel effortless!
          const altRatio = Math.min(
            1,
            Math.max(0.00015, Math.abs(latestFrame.signedAltitudeKm) / Math.max(100, latestFrame.focusRadiusKm)),
          );
          const degPerPx = 0.24 * Math.pow(altRatio, 0.72);
          const cosB = Math.cos(camera.bearingRad);
          const sinB = Math.sin(camera.bearingRad);
          const dLon = ((-dx * cosB - dy * sinB) * degPerPx) / Math.max(0.25, Math.cos(camera.latDeg * DEG2RAD));
          const dLat = (dy * cosB - dx * sinB) * degPerPx;
          camera = {
            ...camera,
            lonDeg: wrapLonDeg(camera.lonDeg + dLon),
            latDeg: clampLatDeg(camera.latDeg + dLat),
          };
        }
      }
    } else if (activePointers.size === 2) {
      const nextDist = computePinchDist();
      if (lastPinchDist > 10 && nextDist > 10) {
        const ratio = lastPinchDist / nextDist;
        const groundKm = getActiveGroundElevKm(camera.latDeg, camera.lonDeg);
        targetDistanceKm = clampCameraDistanceKm(
          camera.focusBodyId,
          targetDistanceKm * ratio,
          subsurfaceMode.allowUndergroundCamera,
          demSampler.getConfig() !== null && camera.focusBodyId === "earth" ? groundKm : undefined,
        );
      }
      lastPinchDist = nextDist;
    }
  };

  const onPointerUp = (ev: PointerEvent): void => {
    const wasSingle = activePointers.size === 1;
    activePointers.delete(ev.pointerId);
    if (activePointers.size < 2) lastPinchDist = 0;
    if (!wasSingle || pointerMovedPx >= 7 || tiltMode) return;

    const rect = canvas.getBoundingClientRect();
    const sx = ev.clientX - rect.left;
    const sy = ev.clientY - rect.top;

    // 0. Check Fabric 3D GLB models & GeoJSON overlays first!
    const fabricHit = pickFabricFeatureAtScreen(sx, sy);
    if (fabricHit) {
      callbacks.onFeatureSelect?.(fabricHit);
      return;
    }

    // 1. Check 3D surface markers / flights / events / epistemic orbs
    let bestFeat: ProjectedMarkerPick | null = null;
    let bestFeatDist = Number.POSITIVE_INFINITY;
    for (const f of latestPickedFeatures) {
      const d = Math.hypot(sx - f.screenX, sy - f.screenY);
      if (d <= f.radiusPx && d < bestFeatDist) {
        bestFeatDist = d;
        bestFeat = f;
      }
    }
    if (bestFeat) {
      callbacks.onPickFeature(bestFeat.feature);
      callbacks.onFeatureSelect?.(convertPublicMarkerToFeatureEvent(bestFeat.feature));
      return;
    }

    // 2. Check 3D Solar System bodies
    let bestBody: ProjectedBodyPick | null = null;
    let bestScore = Number.POSITIVE_INFINITY;
    for (const b of latestPickedBodies) {
      // Skip clicking the surface planet itself when already deep in its orbit (allow double-click zoom instead)
      if (b.body.id === camera.focusBodyId && latestFrame.distanceKm < latestFrame.focusRadiusKm * 6) {
        continue;
      }
      const hitR = Math.max(18, b.radiusPx + 6);
      const d = Math.hypot(sx - b.screenX, sy - b.screenY);
      if (d <= hitR && d < bestScore) {
        bestScore = d;
        bestBody = b;
      }
    }

    const nowMs = performance.now();
    if (bestBody) {
      callbacks.onFeatureSelect?.({
        layerId: "solar-system",
        featureId: bestBody.body.id,
        kind: "celestial",
        properties: {
          name: bestBody.body.name,
          bodyKind: bestBody.body.kind,
          heliocentricAu: bestBody.body.heliocentricAu,
        },
        lngLat: [0, 0],
        elevationM: null,
      });
      const isDouble = lastTapTarget === bestBody.body.id && nowMs - lastTapMs < 380;
      lastTapTarget = bestBody.body.id;
      lastTapMs = nowMs;
      if (isDouble && isTiledSurfaceBody(bestBody.body.id)) {
        flyToBody(bestBody.body.id, { distanceKm: getBodyPhysicalRadiusKm(bestBody.body.id) * 2.4 });
      } else if (bestBody.body.id === "sun") {
        flyToSunHemisphere("earth-facing");
      } else {
        flyToBody(bestBody.body.id);
      }
      return;
    }

    // 3. Double-click on surface smoothly zooms closer to that (lon, lat)
    const hitLatLon = raycastFocusSphereLatLon(sx, sy, cssWidth, cssHeight, latestFrame);
    if (hitLatLon) {
      const isDoubleSurface = lastTapTarget === "__surface__" && nowMs - lastTapMs < 380;
      lastTapTarget = "__surface__";
      lastTapMs = nowMs;
      if (isDoubleSurface) {
        const nextDist = clampCameraDistanceKm(
          camera.focusBodyId,
          latestFrame.focusRadiusKm + Math.max(2, latestFrame.altitudeKm * 0.35),
        );
        flyToBody(camera.focusBodyId, {
          lonDeg: hitLatLon.lonDeg,
          latDeg: hitLatLon.latDeg,
          distanceKm: nextDist,
          durationMs: 650,
        });
      }
    }
  };

  function zoomBy(factor: number, screenAnchor?: { readonly x: number; readonly y: number }): void {
    if (!Number.isFinite(factor) || factor <= 0) {
      return;
    }
    activeFlight = null;
    const focusR = latestFrame.focusRadiusKm;
    const groundKm = getActiveGroundElevKm(camera.latDeg, camera.lonDeg);
    const minGroundArg =
      demSampler.getConfig() !== null && camera.focusBodyId === "earth" ? groundKm : undefined;

    let beforeHit: { readonly lonDeg: number; readonly latDeg: number } | null = null;
    const anchorSurfR = focusR + groundKm;
    if (
      screenAnchor &&
      isTiledSurfaceBody(camera.focusBodyId) &&
      latestFrame.distanceKm < focusR * 4.5 &&
      Number.isFinite(screenAnchor.x) &&
      Number.isFinite(screenAnchor.y)
    ) {
      beforeHit = raycastSphereAtRadiusLatLon(screenAnchor.x, screenAnchor.y, anchorSurfR, latestFrame);
    }

    let nextDistKm: number;
    if (camera.focusBodyId !== "sun" && targetDistanceKm < focusR * 4.5) {
      const signedAlt = targetDistanceKm - (focusR + groundKm);
      if (subsurfaceMode.allowUndergroundCamera && signedAlt <= 0.05 && factor < 1) {
        // Smooth descent below surface when underground camera is unlocked!
        const stepKm = Math.max(0.05, Math.abs(signedAlt) * (1 - factor) + 0.15 * (1 - factor));
        nextDistKm = targetDistanceKm - stepKm;
      } else if (subsurfaceMode.allowUndergroundCamera && signedAlt < 0 && factor > 1) {
        const stepKm = Math.max(0.05, Math.abs(signedAlt) * (factor - 1) + 0.15 * (factor - 1));
        nextDistKm = targetDistanceKm + stepKm;
      } else {
        const aglKm = Math.max(0.025, signedAlt);
        nextDistKm = focusR + groundKm + aglKm * factor;
      }
    } else {
      nextDistKm = targetDistanceKm * factor;
    }

    targetDistanceKm = clampCameraDistanceKm(
      camera.focusBodyId,
      nextDistKm,
      subsurfaceMode.allowUndergroundCamera,
      minGroundArg,
    );

    // Zoom-to-cursor: keep the geographic point under `screenAnchor` pinned smoothly!
    if (beforeHit && screenAnchor) {
      const tentativeCam: TwinCameraState = { ...camera, distanceKm: targetDistanceKm };
      const tentativeFrame = computeTwinCameraFrame(
        tentativeCam,
        latestSnapshot,
        new Date(simTimeMs),
        cssWidth,
        cssHeight,
        undefined,
        {
          allowUnderground: subsurfaceMode.allowUndergroundCamera,
          ...(minGroundArg !== undefined ? { minGroundElevKm: minGroundArg } : {}),
        },
      );
      const afterHit = raycastSphereAtRadiusLatLon(screenAnchor.x, screenAnchor.y, anchorSurfR, tentativeFrame);
      if (afterHit) {
        let dLon = beforeHit.lonDeg - afterHit.lonDeg;
        if (dLon > 180) dLon -= 360;
        if (dLon < -180) dLon += 360;
        const dLat = beforeHit.latDeg - afterHit.latDeg;
        if (Math.abs(dLon) < 20 && Math.abs(dLat) < 20) {
          camera = {
            ...camera,
            lonDeg: wrapLonDeg(camera.lonDeg + dLon),
            latDeg: clampLatDeg(camera.latDeg + dLat),
          };
        }
      }
    }
    if (!running) {
      camera = { ...camera, distanceKm: targetDistanceKm };
      renderFrame(0);
    }
  }

  function setOrientation(orientation: CameraOrientationInput): void {
    activeFlight = null;
    const nextBearing =
      typeof orientation.headingDeg === "number" && Number.isFinite(orientation.headingDeg)
        ? orientation.headingDeg * DEG2RAD
        : camera.bearingRad;
    const nextTilt =
      typeof orientation.tiltDeg === "number" && Number.isFinite(orientation.tiltDeg)
        ? clampTiltRad(orientation.tiltDeg * DEG2RAD, subsurfaceMode.allowUndergroundCamera)
        : camera.tiltRad;
    const nextRoll =
      typeof orientation.rollDeg === "number" && Number.isFinite(orientation.rollDeg)
        ? orientation.rollDeg * DEG2RAD
        : (camera.rollRad ?? 0);
    camera = {
      ...camera,
      bearingRad: nextBearing,
      tiltRad: nextTilt,
      rollRad: nextRoll,
    };
    if (!running) {
      renderFrame(0);
    }
  }

  function getCameraView(): PactGlobeCameraView {
    const focusR = getBodyPhysicalRadiusKm(camera.focusBodyId);
    const distKm = camera.distanceKm;
    const altM = (distKm - focusR) * 1000;
    const groundM = camera.focusBodyId === "earth" ? demSampler.sampleElevationM(camera.latDeg, camera.lonDeg) : null;
    const aglM = groundM !== null ? altM - groundM : altM;
    const headingDeg = (((camera.bearingRad * RAD2DEG) % 360) + 360) % 360;
    const tiltDeg = camera.tiltRad * RAD2DEG;
    const rollDeg = (camera.rollRad ?? 0) * RAD2DEG;
    const underground = altM < (groundM ?? 0);
    return {
      body: camera.focusBodyId,
      lat: camera.latDeg,
      lon: camera.lonDeg,
      altM,
      aglM,
      distanceKm: distKm,
      headingDeg,
      tiltDeg,
      rollDeg,
      underground,
    };
  }

  const onWheel = (ev: WheelEvent): void => {
    ev.preventDefault();
    const clampedDelta = Math.max(-240, Math.min(240, ev.deltaY));
    const factor = Math.exp(clampedDelta * 0.0022);
    const rect = canvas.getBoundingClientRect();
    zoomBy(factor, { x: ev.clientX - rect.left, y: ev.clientY - rect.top });
  };

  canvas.addEventListener("contextmenu", onContextMenu);
  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointercancel", onPointerUp);
  canvas.addEventListener("wheel", onWheel, { passive: false });

  // --- Animation Loop ---
  function loop(nowMs: number): void {
    if (!running || disposed) {
      rafId = null;
      return;
    }
    if (document.hidden) {
      lastFrameMs = nowMs;
      rafId = window.requestAnimationFrame(loop);
      return;
    }
    const dtSec = lastFrameMs > 0 ? Math.min(0.1, (nowMs - lastFrameMs) / 1000) : 0.016;
    lastFrameMs = nowMs;
    renderFrame(dtSec);
    rafId = window.requestAnimationFrame(loop);
  }

  function start(): void {
    if (disposed || running) return;
    running = true;
    resize();
    lastFrameMs = performance.now();
    renderFrame(0);
    rafId = window.requestAnimationFrame(loop);
  }

  function pause(): void {
    running = false;
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  function dispose(): void {
    pause();
    disposed = true;
    demSampler.dispose();
    demPatchCache.clear();
    customRasterLayers.clear();
    geoJsonOverlays.clear();
    for (const entry of mountedModels.values()) {
      entry.abort?.abort();
      disposeModelGpuPrims(entry.gpuPrims);
    }
    mountedModels.clear();
    for (const entry of surfaceMeshes.values()) {
      entry.abort?.abort();
      disposeGpuSubsurfaceMesh(entry.gpuMesh);
    }
    surfaceMeshes.clear();
    for (const entry of curtainLayers.values()) {
      entry.abort?.abort();
      disposeGpuCurtainMesh(entry.gpuMesh);
      if (entry.texture && gl) {
        try {
          gl.deleteTexture(entry.texture);
        } catch {
          // Ignore if context lost.
        }
      }
    }
    curtainLayers.clear();
    for (const entry of tubularPaths.values()) {
      disposeGpuTubularMesh(entry.gpuMesh);
    }
    tubularPaths.clear();
    for (const entry of fluxOverlays.values()) {
      disposeGpuTubularMesh(entry.gpuMesh);
    }
    fluxOverlays.clear();
    for (const entry of satVolumes.values()) {
      disposeGpuSubsurfaceMesh(entry.gpuMesh);
    }
    satVolumes.clear();
    canvas.removeEventListener("contextmenu", onContextMenu);
    canvas.removeEventListener("pointerdown", onPointerDown);
    canvas.removeEventListener("pointermove", onPointerMove);
    canvas.removeEventListener("pointerup", onPointerUp);
    canvas.removeEventListener("pointercancel", onPointerUp);
    canvas.removeEventListener("wheel", onWheel);
    canvas.removeEventListener("webglcontextlost", onWebGlContextLost);
    canvas.removeEventListener("webglcontextrestored", onWebGlContextRestored);
    disposeGpuResources();
    hostContainer.replaceChildren();
  }

  async function loadModelGeometry(entry: MountedModelEntry): Promise<void> {
    entry.abort?.abort();
    const mySeq = ++entry.loadSeq;
    const spec = entry.spec;

    let rawBytes: ArrayBuffer | null = null;
    if (spec.glbBytes instanceof ArrayBuffer && spec.glbBytes.byteLength >= 12) {
      rawBytes = spec.glbBytes;
    } else if (typeof spec.url === "string" && spec.url.trim().length > 0) {
      const ac = new AbortController();
      entry.abort = ac;
      try {
        const res = await fetch(spec.url, { mode: "cors", signal: ac.signal });
        if (!res.ok || ac.signal.aborted || disposed || entry.loadSeq !== mySeq) {
          return;
        }
        rawBytes = await res.arrayBuffer();
      } catch {
        return;
      } finally {
        if (entry.abort === ac) {
          entry.abort = null;
        }
      }
    }
    if (!rawBytes || disposed || entry.loadSeq !== mySeq) {
      return;
    }
    try {
      const parsed = parseGlb(rawBytes);
      if (disposed || entry.loadSeq !== mySeq) {
        return;
      }
      disposeModelGpuPrims(entry.gpuPrims);
      entry.parsed = parsed;
      entry.gpuPrims = uploadParsedGlbToGpu(parsed);
    } catch {
      // Reject malformed GLB gracefully without crashing the WebGL2 render loop.
    }
  }

  function setTerrainDem(config: TerrainDemConfig | null): void {
    demSampler.setConfig(config);
    demVersion += 1;
    demPatchCache.clear();
  }

  function sampleElevationM(lat: number, lon: number): number | null {
    return demSampler.sampleElevationM(lat, lon);
  }

  function sampleElevationAsync(lat: number, lon: number): Promise<number | null> {
    return demSampler.sampleElevationAsync(lat, lon);
  }

  function setRasterLayer(layer: CustomRasterLayerSpec): void {
    if (!layer || !layer.id) return;
    const prev = customRasterLayers.get(layer.id);
    if (prev && prev.urlTemplate !== layer.urlTemplate) {
      gpu?.customRasterManager.purgeLayer(layer.id);
    }
    customRasterLayers.set(layer.id, { ...layer });
  }

  function removeRasterLayer(id: string): void {
    customRasterLayers.delete(id);
    gpu?.customRasterManager.purgeLayer(id);
  }

  function updateOverlays(overlays: readonly GeoJsonOverlaySpec[]): void {
    geoJsonOverlays.clear();
    for (const ov of overlays) {
      if (ov && ov.id) {
        geoJsonOverlays.set(ov.id, { ...ov });
      }
    }
  }

  function upsertOverlay(overlay: GeoJsonOverlaySpec): void {
    if (overlay && overlay.id) {
      geoJsonOverlays.set(overlay.id, { ...overlay });
    }
  }

  function setOverlayVisibility(id: string, visible: boolean): void {
    const existing = geoJsonOverlays.get(id);
    if (existing) {
      geoJsonOverlays.set(id, { ...existing, visible });
    }
  }

  function removeOverlay(id: string): void {
    geoJsonOverlays.delete(id);
  }

  async function mountModel(model: Model3dSpec): Promise<void> {
    if (!model || !model.id) return;
    const existing = mountedModels.get(model.id);
    if (existing) {
      existing.abort?.abort();
      disposeModelGpuPrims(existing.gpuPrims);
    }
    const entry: MountedModelEntry = {
      spec: { ...model },
      parsed: null,
      gpuPrims: [],
      abort: null,
      loadSeq: existing ? existing.loadSeq + 1 : 1,
    };
    mountedModels.set(model.id, entry);
    await loadModelGeometry(entry);
  }

  async function setModelState(modelId: string, patch: Model3dStatePatch): Promise<void> {
    const entry = mountedModels.get(modelId);
    if (!entry) return;
    const prevUrl = entry.spec.url;
    const prevBytes = entry.spec.glbBytes;
    entry.spec = { ...entry.spec, ...patch, id: modelId };
    const geometryChanged =
      (patch.url !== undefined && patch.url !== prevUrl) ||
      (patch.glbBytes !== undefined && patch.glbBytes !== prevBytes);
    if (geometryChanged) {
      await loadModelGeometry(entry);
    }
  }

  function removeModel(modelId: string): void {
    const entry = mountedModels.get(modelId);
    if (!entry) return;
    entry.abort?.abort();
    disposeModelGpuPrims(entry.gpuPrims);
    mountedModels.delete(modelId);
  }

  // --- Unified Surface-to-Subsurface 4D Engine Controllers ---

  function setSubsurfaceMode(opts: SubsurfaceModeConfig): void {
    const prev = subsurfaceMode;
    subsurfaceMode = normalizeSubsurfaceMode(opts);
    hostContainer.dataset["subsurface"] = subsurfaceMode.enabled ? "on" : "off";
    hostContainer.dataset["subsurfaceOpacity"] = subsurfaceMode.surfaceOpacity.toFixed(2);
    if (
      prev.verticalExaggeration !== subsurfaceMode.verticalExaggeration ||
      prev.datumOffsetM !== subsurfaceMode.datumOffsetM
    ) {
      rebuildAllSubsurfaceGeometry();
    }
    if (!subsurfaceMode.allowUndergroundCamera) {
      const groundKm = getActiveGroundElevKm(camera.latDeg, camera.lonDeg);
      const minGroundArg = demSampler.getConfig() !== null && camera.focusBodyId === "earth" ? groundKm : undefined;
      camera = {
        ...camera,
        distanceKm: clampCameraDistanceKm(camera.focusBodyId, camera.distanceKm, false, minGroundArg),
        tiltRad: clampTiltRad(camera.tiltRad, false),
      };
      targetDistanceKm = clampCameraDistanceKm(camera.focusBodyId, targetDistanceKm, false, minGroundArg);
    }
    if (!running) {
      renderFrame(0);
    }
  }

  function getSubsurfaceMode(): SubsurfaceModeState {
    return {
      ...subsurfaceMode,
      clipBounds: subsurfaceMode.clipBounds ? [...subsurfaceMode.clipBounds] : null,
      clipPolygon: subsurfaceMode.clipPolygon ? subsurfaceMode.clipPolygon.map((pt) => [pt[0], pt[1]] as const) : null,
    };
  }

  async function loadSurfaceMeshPayload(entry: MountedSurfaceMeshEntry): Promise<void> {
    entry.abort?.abort();
    const mySeq = ++entry.loadSeq;
    const spec = entry.spec;
    const earthR = getBodyPhysicalRadiusKm("earth");

    if (Array.isArray(spec.vertices) && Array.isArray(spec.indices) && spec.vertices.length >= 3 && spec.indices.length >= 3) {
      try {
        const parsed = parseSurfaceMeshJson({
          vertices: spec.vertices,
          indices: spec.indices,
          ...(spec.values ? { values: spec.values } : {}),
        });
        disposeGpuSubsurfaceMesh(entry.gpuMesh);
        entry.data = parsed;
        entry.buffers = buildSurfaceMeshBuffers(parsed, spec, subsurfaceMode, earthR);
        entry.gpuMesh = uploadSurfaceMeshToGpu(entry.buffers);
      } catch {
        // Ignore malformed inline mesh without crashing render loop.
      }
      return;
    }

    if (typeof spec.url !== "string" || spec.url.trim().length === 0) {
      return;
    }

    const ac = new AbortController();
    entry.abort = ac;
    try {
      const res = await fetch(spec.url, { mode: "cors", signal: ac.signal });
      if (!res.ok || ac.signal.aborted || disposed || entry.loadSeq !== mySeq) {
        return;
      }
      const lowerUrl = spec.url.toLowerCase();
      const fmt =
        spec.format ??
        (lowerUrl.endsWith(".glb") ? "glb" : lowerUrl.endsWith(".bin") || lowerUrl.endsWith(".pmes") ? "binary" : "json");

      let parsed: ParsedSurfaceMeshData;
      if (fmt === "glb") {
        const bytes = await res.arrayBuffer();
        if (ac.signal.aborted || disposed || entry.loadSeq !== mySeq) return;
        parsed = parseSurfaceMeshGlb(bytes, spec.anchor, earthR);
      } else if (fmt === "binary") {
        const bytes = await res.arrayBuffer();
        if (ac.signal.aborted || disposed || entry.loadSeq !== mySeq) return;
        parsed = parseSurfaceMeshBinary(bytes);
      } else {
        const contentType = res.headers?.get("content-type") ?? "";
        if (contentType.includes("octet-stream")) {
          const bytes = await res.arrayBuffer();
          if (ac.signal.aborted || disposed || entry.loadSeq !== mySeq) return;
          const view = bytes.byteLength >= 4 ? new DataView(bytes) : null;
          if (view && view.getUint32(0, true) === SURFACE_MESH_BINARY_MAGIC) {
            parsed = parseSurfaceMeshBinary(bytes);
          } else {
            parsed = parseSurfaceMeshGlb(bytes, spec.anchor, earthR);
          }
        } else {
          const json: unknown = await res.json();
          if (ac.signal.aborted || disposed || entry.loadSeq !== mySeq) return;
          parsed = parseSurfaceMeshJson(json);
        }
      }

      if (disposed || entry.loadSeq !== mySeq) return;
      disposeGpuSubsurfaceMesh(entry.gpuMesh);
      entry.data = parsed;
      entry.buffers = buildSurfaceMeshBuffers(parsed, entry.spec, subsurfaceMode, earthR);
      entry.gpuMesh = uploadSurfaceMeshToGpu(entry.buffers);
      if (!running) {
        renderFrame(0);
      }
    } catch {
      // Gracefully ignore fetch/parse errors without crashing the WebGL2 render loop.
    } finally {
      if (entry.abort === ac) {
        entry.abort = null;
      }
    }
  }

  async function setSurfaceMesh(spec: SurfaceMeshSpec): Promise<void> {
    if (!spec || !spec.id) return;
    const existing = surfaceMeshes.get(spec.id);
    if (existing) {
      existing.abort?.abort();
      disposeGpuSubsurfaceMesh(existing.gpuMesh);
    }
    const entry: MountedSurfaceMeshEntry = {
      spec: { ...spec },
      data: null,
      buffers: null,
      gpuMesh: null,
      abort: null,
      loadSeq: existing ? existing.loadSeq + 1 : 1,
    };
    surfaceMeshes.set(spec.id, entry);
    await loadSurfaceMeshPayload(entry);
  }

  function removeSurfaceMesh(id: string): void {
    const entry = surfaceMeshes.get(id);
    if (!entry) return;
    entry.abort?.abort();
    disposeGpuSubsurfaceMesh(entry.gpuMesh);
    surfaceMeshes.delete(id);
  }

  async function loadCurtainTexture(entry: MountedCurtainEntry): Promise<void> {
    entry.abort?.abort();
    const mySeq = ++entry.loadSeq;
    const texUrl = entry.spec.textureUrl;
    if (!texUrl || typeof texUrl !== "string" || texUrl.trim().length === 0 || !gl || gl.isContextLost()) {
      return;
    }
    const ac = new AbortController();
    entry.abort = ac;
    try {
      const res = await fetch(texUrl, { mode: "cors", signal: ac.signal });
      if (!res.ok || ac.signal.aborted || disposed || entry.loadSeq !== mySeq) {
        return;
      }
      const blob = await res.blob();
      if (ac.signal.aborted || disposed || entry.loadSeq !== mySeq || typeof createImageBitmap !== "function") {
        return;
      }
      const bitmap = await createImageBitmap(blob);
      if (ac.signal.aborted || disposed || entry.loadSeq !== mySeq || !gl || gl.isContextLost()) {
        bitmap.close();
        return;
      }
      if (entry.texture) {
        try {
          gl.deleteTexture(entry.texture);
        } catch {
          // Ignore if context lost.
        }
        entry.texture = null;
      }
      const tex = gl.createTexture();
      if (tex) {
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
        gl.generateMipmap(gl.TEXTURE_2D);
        if (anisoFilter) {
          gl.texParameterf(gl.TEXTURE_2D, anisoFilter.param, anisoFilter.level);
        }
        gl.bindTexture(gl.TEXTURE_2D, null);
        entry.texture = tex;
      }
      bitmap.close();
      if (!running) {
        renderFrame(0);
      }
    } catch {
      // Fall back to solid curtain color cleanly if texture fails to load.
    } finally {
      if (entry.abort === ac) {
        entry.abort = null;
      }
    }
  }

  async function setCurtainLayer(spec: CurtainLayerSpec): Promise<void> {
    if (!spec || !spec.id) return;
    const existing = curtainLayers.get(spec.id);
    const sameTex = existing && existing.spec.textureUrl === spec.textureUrl && existing.texture !== null;
    if (existing) {
      if (!sameTex) {
        existing.abort?.abort();
        if (existing.texture && gl) {
          try {
            gl.deleteTexture(existing.texture);
          } catch {
            // Ignore.
          }
        }
      }
      disposeGpuCurtainMesh(existing.gpuMesh);
    }
    const earthR = getBodyPhysicalRadiusKm("earth");
    const buffers = buildCurtainBuffers(spec, subsurfaceMode, earthR);
    const gpuMesh = uploadCurtainToGpu(buffers);
    const entry: MountedCurtainEntry = {
      spec: { ...spec },
      buffers,
      gpuMesh,
      texture: sameTex ? existing.texture : null,
      abort: null,
      loadSeq: existing ? existing.loadSeq + 1 : 1,
    };
    curtainLayers.set(spec.id, entry);
    if (!sameTex && spec.textureUrl) {
      await loadCurtainTexture(entry);
    }
  }

  function removeCurtainLayer(id: string): void {
    const entry = curtainLayers.get(id);
    if (!entry) return;
    entry.abort?.abort();
    disposeGpuCurtainMesh(entry.gpuMesh);
    if (entry.texture && gl) {
      try {
        gl.deleteTexture(entry.texture);
      } catch {
        // Ignore.
      }
    }
    curtainLayers.delete(id);
  }

  function setTubularPaths(paths: readonly TubularPathSpec[]): void {
    const nextIds = new Set<string>();
    const earthR = getBodyPhysicalRadiusKm("earth");
    for (const p of paths) {
      if (!p || !p.id) continue;
      nextIds.add(p.id);
      const existing = tubularPaths.get(p.id);
      if (existing) {
        disposeGpuTubularMesh(existing.gpuMesh);
      }
      const buffers = buildTubularPathBuffers(
        p,
        subsurfaceMode,
        (lat, lon) => demSampler.sampleElevationM(lat, lon),
        earthR,
      );
      const gpuMesh = uploadTubularToGpu(buffers);
      tubularPaths.set(p.id, { spec: { ...p }, buffers, gpuMesh });
    }
    for (const [id, entry] of [...tubularPaths.entries()]) {
      if (!nextIds.has(id)) {
        disposeGpuTubularMesh(entry.gpuMesh);
        tubularPaths.delete(id);
      }
    }
  }

  function removeTubularPath(id: string): void {
    const entry = tubularPaths.get(id);
    if (!entry) return;
    disposeGpuTubularMesh(entry.gpuMesh);
    tubularPaths.delete(id);
  }

  function setFluxOverlays(overlays: readonly FluxOverlaySpec[]): void {
    const nextIds = new Set<string>();
    const earthR = getBodyPhysicalRadiusKm("earth");
    for (const ov of overlays) {
      if (!ov || !ov.id) continue;
      nextIds.add(ov.id);
      const existing = fluxOverlays.get(ov.id);
      if (existing) {
        disposeGpuTubularMesh(existing.gpuMesh);
      }
      const buffers = buildFluxOverlayBuffers(
        ov,
        subsurfaceMode,
        (lat, lon) => demSampler.sampleElevationM(lat, lon),
        earthR,
      );
      const gpuMesh = uploadFluxToGpu(buffers);
      fluxOverlays.set(ov.id, { spec: { ...ov }, buffers, gpuMesh });
    }
    for (const [id, entry] of [...fluxOverlays.entries()]) {
      if (!nextIds.has(id)) {
        disposeGpuTubularMesh(entry.gpuMesh);
        fluxOverlays.delete(id);
      }
    }
  }

  function removeFluxOverlay(id: string): void {
    const entry = fluxOverlays.get(id);
    if (!entry) return;
    disposeGpuTubularMesh(entry.gpuMesh);
    fluxOverlays.delete(id);
  }

  function setSatVolumes(volumes: readonly SatVolumeSpec[]): void {
    const nextIds = new Set<string>();
    const earthR = getBodyPhysicalRadiusKm("earth");
    for (const vol of volumes) {
      if (!vol || !vol.id) continue;
      nextIds.add(vol.id);
      const existing = satVolumes.get(vol.id);
      if (existing) {
        disposeGpuSubsurfaceMesh(existing.gpuMesh);
      }
      const buffers = buildSatVolumeBuffers(vol, subsurfaceMode, earthR);
      const gpuMesh = uploadSatVolumeToGpu(buffers);
      satVolumes.set(vol.id, { spec: { ...vol }, buffers, gpuMesh });
    }
    for (const [id, entry] of [...satVolumes.entries()]) {
      if (!nextIds.has(id)) {
        disposeGpuSubsurfaceMesh(entry.gpuMesh);
        satVolumes.delete(id);
      }
    }
  }

  function removeSatVolume(id: string): void {
    const entry = satVolumes.get(id);
    if (!entry) return;
    disposeGpuSubsurfaceMesh(entry.gpuMesh);
    satVolumes.delete(id);
  }

  function setDepthClip(clip: DepthClipConfig | null): void {
    if (!clip) {
      depthClip = null;
    } else {
      const minElevM = typeof clip.minElevM === "number" && Number.isFinite(clip.minElevM) ? clip.minElevM : undefined;
      const maxElevM = typeof clip.maxElevM === "number" && Number.isFinite(clip.maxElevM) ? clip.maxElevM : undefined;
      depthClip =
        minElevM === undefined && maxElevM === undefined
          ? null
          : {
              ...(minElevM !== undefined ? { minElevM } : {}),
              ...(maxElevM !== undefined ? { maxElevM } : {}),
            };
    }
    if (!running) {
      renderFrame(0);
    }
  }

  function getDepthClip(): DepthClipConfig | null {
    return depthClip ? { ...depthClip } : null;
  }

  function sampleSubsurface(lat: number, lon: number): SubsurfaceSampleResult {
    const surfaceElevM = demSampler.sampleElevationM(lat, lon);
    const meshes = [...surfaceMeshes.values()].map((e) => ({
      spec: e.spec,
      data: e.data,
      ...(e.buffers ? { geoBounds: e.buffers.geoBounds } : {}),
    }));
    const curtains = [...curtainLayers.values()].map((e) => ({ spec: e.spec, buffers: e.buffers }));
    const tubes = [...tubularPaths.values()].map((e) => ({ spec: e.spec, buffers: e.buffers }));
    return sampleSubsurfaceAtLatLon(lat, lon, {
      surfaceMeshes: meshes,
      curtains,
      tubularPaths: tubes,
      surfaceElevM,
      currentTimeMs: simTimeMs,
      depthClip,
    });
  }

  function computeSunlitLonDegForBody(bodyId: string, fallbackLon: number, phaseOffsetDeg = 24): number {
    const body = latestSnapshot.find((b) => b.id === bodyId);
    const earth = latestSnapshot.find((b) => b.id === "earth");
    if (!body || body.id === "sun") return fallbackLon;
    const bodyPos: Vec3d = { x: body.xAu * AU_KM, y: body.yAu * AU_KM, z: body.zAu * AU_KM };
    const earthPos: Vec3d = earth ? { x: earth.xAu * AU_KM, y: earth.yAu * AU_KM, z: earth.zAu * AU_KM } : { x: AU_KM, y: 0, z: 0 };
    const basis = computeBodyOrientationBasis(bodyId, new Date(simTimeMs), bodyPos, earthPos);
    const sunDir = vec3Normalize(vec3Scale(bodyPos, -1));
    const localSun = worldToLocalDirection(sunDir, basis);
    const subSolarLon = Math.atan2(localSun.y, localSun.x) * (180 / Math.PI);
    return wrapLonDeg(subSolarLon + phaseOffsetDeg);
  }

  function defaultLonLatForBody(bodyId: string): { readonly lonDeg: number; readonly latDeg: number; readonly tiltRad: number } {
    if (bodyId === "earth") return { lonDeg: 135, latDeg: -22, tiltRad: 0.22 };
    if (bodyId === "moon") return { lonDeg: computeSunlitLonDegForBody("moon", 12, 26), latDeg: 10, tiltRad: 0.14 };
    if (bodyId === "mars") return { lonDeg: computeSunlitLonDegForBody("mars", 75, 24), latDeg: 12, tiltRad: 0.16 };
    if (bodyId === "saturn") return { lonDeg: computeSunlitLonDegForBody("saturn", -38, 28), latDeg: 26, tiltRad: 0.05 };
    if (bodyId === "sun") return { lonDeg: -45, latDeg: 34, tiltRad: 0 };
    return { lonDeg: computeSunlitLonDegForBody(bodyId, -35, 24), latDeg: 18, tiltRad: 0.08 };
  }

  function flyToBody(
    bodyId: string,
    options?: {
      readonly distanceKm?: number;
      readonly lonDeg?: number;
      readonly latDeg?: number;
      readonly tiltRad?: number;
      readonly bearingRad?: number;
      readonly durationMs?: number;
      readonly instant?: boolean;
    },
    preserveSubsolarTracking = false,
    notifyUserInitiated = true,
  ): void {
    const found = latestSnapshot.find((b) => b.id === bodyId);
    if (!found) return;
    if (!preserveSubsolarTracking) {
      subsolarTracking = false;
    }
    const defaults = defaultLonLatForBody(bodyId);
    const nextLon = options?.lonDeg ?? defaults.lonDeg;
    const nextLat = options?.latDeg ?? defaults.latDeg;
    const targetGroundKm =
      bodyId === "earth" && demSampler.getConfig() !== null ? sampleScaledElevationKm(nextLat, nextLon) : undefined;
    const nextState: TwinCameraState = {
      focusBodyId: bodyId,
      lonDeg: nextLon,
      latDeg: nextLat,
      distanceKm: clampCameraDistanceKm(
        bodyId,
        options?.distanceKm ?? getDefaultFocusDistanceKm(bodyId),
        subsurfaceMode.allowUndergroundCamera,
        targetGroundKm,
      ),
      tiltRad: clampTiltRad(options?.tiltRad ?? defaults.tiltRad, subsurfaceMode.allowUndergroundCamera),
      bearingRad: options?.bearingRad ?? 0,
    };

    if (isTiledSurfaceBody(bodyId)) {
      gpu?.tileManager.warmBaseTiles(bodyId, basemapMode, utcImageryDate);
    }
    // Prefetch target DEM tiles immediately on flyTo so terrain elevation is warm on arrival!
    if (bodyId === "earth") {
      const demCfg = demSampler.getConfig();
      if (demCfg) {
        const earthR = getBodyPhysicalRadiusKm("earth");
        const arrivalAltKm = Math.max(0.05, Math.abs(nextState.distanceKm - earthR));
        const demTiles = computeFlyToDemPrefetchTiles(
          nextState.latDeg,
          nextState.lonDeg,
          arrivalAltKm,
          demCfg.minZoom ?? 0,
          demCfg.maxZoom ?? 14,
          earthR,
        );
        for (const t of demTiles) {
          void demSampler.prefetchTile(t.z, t.x, t.y);
        }
      }
    }

    const reducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (options?.instant || reducedMotion) {
      activeFlight = null;
      camera = nextState;
      targetDistanceKm = nextState.distanceKm;
      if (!running) renderFrame(0);
    } else {
      const fromPos = latestFrame.focusPosKm;
      const toPos: Vec3d = { x: found.xAu * AU_KM, y: found.yAu * AU_KM, z: found.zAu * AU_KM };
      activeFlight = {
        startMs: performance.now(),
        durationMs: options?.durationMs ?? 1_150,
        from: { ...camera },
        to: nextState,
        fromFocusPosKm: fromPos,
        toFocusPosKm: toPos,
      };
    }
    callbacks.onSelectBody(found, metaById.get(found.id) ?? getSolarBodyMetadata(found.id), notifyUserInitiated);
  }

  function flyToLatLon(
    bodyId: TiledBodyId,
    lonDeg: number,
    latDeg: number,
    altitudeKm?: number,
    durationMs?: number,
  ): void {
    const r = getBodyPhysicalRadiusKm(bodyId);
    const alt = altitudeKm ?? Math.max(800, r * 0.75);
    flyToBody(bodyId, {
      lonDeg,
      latDeg,
      distanceKm: r + alt,
      tiltRad: 0.25,
      durationMs: durationMs ?? 900,
    });
  }

  function flyToOverview(instant = false): void {
    subsolarTracking = false;
    flyToBody("sun", { distanceKm: 20 * AU_KM, lonDeg: -45, latDeg: 34, tiltRad: 0, instant }, false, false);
  }

  function flyToSunHemisphere(
    side: SunHemisphereView,
    options?: { readonly distanceKm?: number; readonly durationMs?: number; readonly instant?: boolean },
  ): void {
    subsolarTracking = false;
    const earthBody = latestSnapshot.find((b) => b.id === "earth");
    const sunBody = latestSnapshot.find((b) => b.id === "sun");
    const earthPos: Vec3d = earthBody
      ? { x: earthBody.xAu * AU_KM, y: earthBody.yAu * AU_KM, z: earthBody.zAu * AU_KM }
      : { x: AU_KM, y: 0, z: 0 };
    const sunPos: Vec3d = sunBody
      ? { x: sunBody.xAu * AU_KM, y: sunBody.yAu * AU_KM, z: sunBody.zAu * AU_KM }
      : { x: 0, y: 0, z: 0 };
    const obsBasis = computeSolarObserverHemisphereBasis({
      id: "goes-19",
      label: "GOES-19 SUVI",
      observerPosKm: earthPos,
      sunPosKm: sunPos,
    });
    const { lonDeg, latDeg } = computeSolarHemisphereCameraLonLat(obsBasis, side);
    flyToBody("sun", {
      distanceKm: options?.distanceKm ?? getBodyPhysicalRadiusKm("sun") * 4.5,
      lonDeg,
      latDeg,
      tiltRad: 0,
      ...(options?.durationMs !== undefined ? { durationMs: options.durationMs } : {}),
      ...(options?.instant !== undefined ? { instant: options.instant } : {}),
    });
  }

  function lookAtDeepSkyTarget(targetId: string, durationMs = 900): void {
    const target = deepSkyTargets.find((t) => t.id === targetId);
    if (!target) {
      return;
    }
    showDeepSky = true;
    hostContainer.dataset["deepSky"] = "on";
    // Compute Sun-centered ecliptic camera opposite unitDirEcliptic with a gentle 14-deg offset
    // so the luminous deep-sky reticle frames cleanly in open deep space beside the Solar System!
    const u = target.unitDirEcliptic;
    const radToDeg = 180 / Math.PI;
    const latDeg = clampLatDeg(Math.asin(Math.max(-1, Math.min(1, -u.z))) * radToDeg - 8);
    const lonDeg = wrapLonDeg(Math.atan2(-u.y, -u.x) * radToDeg + 14);
    flyToBody(
      "sun",
      {
        lonDeg,
        latDeg,
        distanceKm: 16 * AU_KM,
        tiltRad: 0,
        bearingRad: 0,
        durationMs,
      },
      false,
      false,
    );
  }

  function getSubsolarPoint(): SubsolarPointState | null {
    if (latestSubsolarPoint) {
      return latestSubsolarPoint;
    }
    return computeSubsolarAtUtcMs(simTimeMs);
  }

  function setSubsolarSpotlight(enabled: boolean): void {
    const next = Boolean(enabled);
    subsolarSpotlightEnabled = next;
    if (!next) {
      subsolarTracking = false;
    } else if (!latestSubsolarPoint) {
      latestSubsolarPoint = computeSubsolarAtUtcMs(simTimeMs);
    }
    hostContainer.dataset["subsolar"] = subsolarSpotlightEnabled ? "on" : "off";
  }

  function flyToSubsolar(durationMs = 950): void {
    const sub = computeSubsolarAtUtcMs(simTimeMs);
    latestSubsolarPoint = sub;
    const earthR = getBodyPhysicalRadiusKm("earth");
    // Frame from a slight oblique orbital offset so both the surface spotlight pool AND 3D sunbeam cone read unmistakably!
    flyToBody(
      "earth",
      {
        lonDeg: wrapLonDeg(sub.lonDeg - 18),
        latDeg: clampLatDeg(sub.latDeg + 7),
        distanceKm: earthR * 2.95,
        tiltRad: 0.22,
        durationMs,
      },
      subsolarTracking,
      false,
    );
  }

  function setSubsolarTracking(enabled: boolean): void {
    const next = Boolean(enabled);
    if (next && !subsolarSpotlightEnabled) {
      subsolarSpotlightEnabled = true;
      hostContainer.dataset["subsolar"] = "on";
    }
    subsolarTracking = next;
    if (next) {
      flyToSubsolar(750);
    }
  }

  function setSubsolarPaintEnabled(enabled: boolean): void {
    const next = Boolean(enabled);
    subsolarPaintEnabled = next;
    hostContainer.dataset["subsolarPaint"] = subsolarPaintEnabled ? "on" : "off";
    if (next && subsolarTrail.length === 0) {
      const pt = computeSubsolarAtUtcMs(simTimeMs);
      latestSubsolarPoint = pt;
      subsolarTrail = [
        {
          utcMs: simTimeMs,
          latDeg: pt.latDeg,
          lonDeg: pt.lonDeg,
          localUnit: pt.localUnit,
        },
      ];
      lastSubsolarTrailSampleMs = simTimeMs;
      subsolarTrailIsYearSweep = false;
      subsolarTrailDirty = true;
    }
  }

  function paintSubsolarYear(): void {
    const sweep = sampleSubsolarYearSweep(new Date(simTimeMs), 3_650);
    subsolarTrail = [...sweep];
    lastSubsolarTrailSampleMs = simTimeMs;
    subsolarTrailIsYearSweep = true;
    subsolarPaintEnabled = true;
    subsolarTrailDirty = true;
    hostContainer.dataset["subsolarPaint"] = "on";
  }

  function clearSubsolarPaint(): void {
    subsolarTrail = [];
    lastSubsolarTrailSampleMs = null;
    subsolarTrailIsYearSweep = false;
    subsolarTrailVertexCount = 0;
    subsolarTrailDirty = true;
    subsolarPaintEnabled = false;
    hostContainer.dataset["subsolarPaint"] = "off";
  }

  return {
    start,
    pause,
    dispose,
    resize,
    flyToBody,
    flyToLatLon,
    flyToOverview,
    flyToSunHemisphere,
    setBasemapMode: (mode) => {
      basemapMode = mode;
      gpu?.tileManager.warmBaseTiles("earth", basemapMode, utcImageryDate);
      if (mode === "satellite") {
        gpu?.tileManager.warmNightLightsBaseTiles();
      }
    },
    getBasemapMode: () => basemapMode,
    setUtcImageryDate: (dateStr) => {
      utcImageryDate = dateStr;
      if (basemapMode === "satellite") {
        gpu?.tileManager.warmBaseTiles("earth", "satellite", utcImageryDate);
      }
    },
    setShowOrbits: (visible) => {
      showOrbits = visible;
    },
    getShowOrbits: () => showOrbits,
    setTrueScale: (enabled) => {
      trueScale = Boolean(enabled);
      hostContainer.dataset["trueScale"] = trueScale ? "on" : "off";
      if (!running) {
        renderFrame(0);
      }
    },
    isTrueScale: () => trueScale,
    setLiveSunChannel: (nextChannel) => {
      const safeChannel: LiveSunChannel = isLiveSunChannel(nextChannel) ? nextChannel : "304";
      liveSunChannel = safeChannel;
      gpu?.liveSunManager.setChannel(safeChannel);
      const nextState = gpu?.liveSunManager.getState() ?? createInitialLiveSunState(safeChannel);
      hostContainer.dataset["sunChannel"] = nextState.channel;
      hostContainer.dataset["sunMode"] = nextState.mode;
      hostContainer.dataset["sunFramesLoaded"] = String(nextState.loadedFrames);
      if (!running) {
        renderFrame(0);
      }
    },
    getLiveSunState: () => gpu?.liveSunManager.getState() ?? createInitialLiveSunState(liveSunChannel),
    setShowDeepSky: (visible) => {
      showDeepSky = visible;
      hostContainer.dataset["deepSky"] = showDeepSky ? "on" : "off";
    },
    getShowDeepSky: () => showDeepSky,
    setDeepSkyTargets: (targets, visible) => {
      if (targets.length > 0) {
        deepSkyTargets = targets;
      }
      if (typeof visible === "boolean") {
        showDeepSky = visible;
        hostContainer.dataset["deepSky"] = showDeepSky ? "on" : "off";
      }
    },
    lookAtDeepSkyTarget,
    setPlaying: (nextPlaying) => {
      playing = nextPlaying;
    },
    isPlaying: () => playing,
    setTimeWarpMultiplier: (mult) => {
      if (Number.isFinite(mult) && mult > 0) timeWarpMultiplier = mult;
    },
    getTimeWarpMultiplier: () => timeWarpMultiplier,
    setSimulationDate: (date) => {
      if (date instanceof Date && Number.isFinite(date.getTime())) {
        simTimeMs = date.getTime();
      }
    },
    getSimulationDate: () => new Date(simTimeMs),
    resetToLiveNow: () => {
      simTimeMs = Date.now();
      timeWarpMultiplier = 1;
      playing = true;
    },
    setSpaceWeather: (weather) => {
      spaceWeather = weather;
    },
    setEarthGraph: (graph) => {
      earthGraph = graph;
    },
    setFlights: (items, visible) => {
      flights = items;
      flightsVisible = visible;
    },
    setEarthEvents: (items, visible) => {
      earthEvents = items;
      earthEventsVisible = visible;
    },
    setEnergyMarkers: (items, visible) => {
      energyMarkers = items;
      energyVisible = visible;
    },
    setSatellites: (items, visible) => {
      satellites = items;
      satellitesVisible = visible;
    },
    setQldTransit: (items, visible) => {
      qldTransit = items;
      qldTransitVisible = visible;
    },
    setQldAirQuality: (items, visible) => {
      qldAirQuality = items;
      qldAirQualityVisible = visible;
    },
    setQldIncidents: (items, visible) => {
      qldIncidents = items;
      qldIncidentsVisible = visible;
    },
    setQldEnergyMarkers: (items, visible) => {
      qldEnergyMarkers = items;
      qldEnergyVisible = visible;
    },
    setTeleopMarker: (marker) => {
      teleopMarker = marker;
    },
    setSubsolarSpotlight,
    isSubsolarSpotlightEnabled: () => subsolarSpotlightEnabled,
    getSubsolarPoint,
    flyToSubsolar,
    setSubsolarTracking,
    isSubsolarTracking: () => subsolarTracking,
    setSubsolarPaintEnabled,
    isSubsolarPaintEnabled: () => subsolarPaintEnabled,
    paintSubsolarYear,
    clearSubsolarPaint,
    getSubsolarTrailCount: () => subsolarTrail.length,
    setTerrainDem,
    sampleElevationM,
    sampleElevationAsync,
    setRasterLayer,
    removeRasterLayer,
    updateOverlays,
    upsertOverlay,
    setOverlayVisibility,
    removeOverlay,
    mountModel,
    setModelState,
    removeModel,
    setSubsurfaceMode,
    getSubsurfaceMode,
    setSurfaceMesh,
    removeSurfaceMesh,
    setCurtainLayer,
    removeCurtainLayer,
    setTubularPaths,
    removeTubularPath,
    setFluxOverlays,
    removeFluxOverlay,
    setSatVolumes,
    removeSatVolume,
    setDepthClip,
    getDepthClip,
    sampleSubsurface,
    zoomBy,
    setOrientation,
    getCameraView,
    getFocusBodyId: () => camera.focusBodyId,
    getCameraState: () => camera,
    getLatestSnapshot: () => latestSnapshot,
    getTileStats: () => gpu?.tileManager.getStats() ?? { cachedCount: 0, inflightCount: 0, loadedTotal: 0 },
    getFabricStats: () => {
      let loadedModelCount = 0;
      for (const entry of mountedModels.values()) {
        if (entry.parsed && entry.gpuPrims.length > 0) {
          loadedModelCount += 1;
        }
      }
      return {
        hasTerrainDem: demSampler.getConfig() !== null,
        rasterLayerCount: customRasterLayers.size,
        overlayCount: geoJsonOverlays.size,
        modelCount: mountedModels.size,
        loadedModelCount,
        surfaceMeshCount: surfaceMeshes.size,
        curtainLayerCount: curtainLayers.size,
        tubularPathCount: tubularPaths.size,
        fluxOverlayCount: fluxOverlays.size,
        satVolumeCount: satVolumes.size,
        subsurfaceEnabled: subsurfaceMode.enabled,
      };
    },
  };
}
