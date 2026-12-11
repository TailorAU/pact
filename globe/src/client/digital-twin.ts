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
  clampCameraDistanceKm,
  clampLatDeg,
  clampTiltRad,
  computeAdaptiveBodyRadiusKm,
  computeBodyOrientationBasis,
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
  raycastFocusSphereLatLon,
  sampleSubsolarTrailSegment,
  sampleSubsolarYearSweep,
  screenPixelToWorldRay,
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
  type SubsolarPointState,
  type SubsolarTrailSample,
  type TwinCameraFrame,
  type TwinCameraState,
  type TwinFlightState,
  type Vec3d,
} from "./digital-twin-math.js";
import type {
  CustomRasterLayerSpec,
  FeatureSelectEvent,
  GeoJsonFeature,
  GeoJsonGeometry,
  GeoJsonOverlaySpec,
  GeoJsonPosition,
  Model3dSpec,
  Model3dStatePatch,
  TerrainDemConfig,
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
  formatLightTimeSeconds,
  resolveVisualParentId,
  type SolarSpaceWeatherSummaryLike,
} from "./solar-state.js";
import { TerrainDemSampler } from "./terrain-dem.js";
import {
  buildCustomRasterTileUrl,
  buildDisplacedTilePatchGeometry,
  buildPlanetaryTileFallbackUrl,
  buildPlanetaryTileUrl,
  customRasterTileKey,
  doesTileIntersectBounds,
  getMaxTileZoom,
  intersectRayAabb,
  isTiledSurfaceBody,
  isWithinTemporalWindow,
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
  getStats(): { readonly cachedCount: number; readonly inflightCount: number; readonly loadedTotal: number };
  dispose(): void;
}

function createPlanetaryTileManager(
  gl: WebGL2RenderingContext,
  onTileReady: () => void,
  maxCachedTextures = 192,
  maxConcurrentFetches = 8,
): PlanetaryTileManager {
  const cache = new Map<string, CachedTileEntry>();
  const inflight = new Map<string, InFlightTile>();
  const failedAt = new Map<string, number>();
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
        // Context may already be lost.
      }
    }
    cache.clear();
    failedAt.clear();
  }

  return {
    beginFrame,
    ensureTilesQueued,
    resolveTexture,
    warmBaseTiles,
    getStats: () => ({ cachedCount: cache.size, inflightCount: inflight.size, loadedTotal }),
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

export interface TwinSatelliteItem {
  readonly name: string;
  readonly lon: number;
  readonly lat: number;
  readonly altitudeKm: number;
  readonly track: readonly { readonly lon: number; readonly lat: number }[];
}

export interface TwinPickedFeature {
  readonly kind:
    | "epistemic"
    | "flight"
    | "event"
    | "energy"
    | "subsolar"
    | "qld-transit"
    | "qld-air"
    | "qld-incident"
    | "qld-energy";
  readonly id: string;
  readonly title: string;
  readonly bodyId: TiledBodyId;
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
}

export interface DigitalTwinCallbacks {
  readonly onSelectBody: (body: SolarBodyState, meta: SolarBodyMetadata | null, userInitiated: boolean) => void;
  readonly onPickFeature: (feature: TwinPickedFeature) => void;
  readonly onTelemetryTick: (telemetry: DigitalTwinTelemetryState, snapshot: readonly SolarBodyState[]) => void;
  readonly onFeatureSelect?: (event: FeatureSelectEvent) => void;
  readonly onFeatureHover?: (event: FeatureSelectEvent | null) => void;
  readonly onContextLost?: () => void;
  readonly onContextRestored?: () => void;
}

export interface DigitalTwinFabricStats {
  readonly hasTerrainDem: boolean;
  readonly rasterLayerCount: number;
  readonly overlayCount: number;
  readonly modelCount: number;
  readonly loadedModelCount: number;
}

export interface DigitalTwinController {
  start(): void;
  pause(): void;
  dispose(): void;
  resize(): void;
  flyToBody(bodyId: string, options?: { readonly distanceKm?: number; readonly lonDeg?: number; readonly latDeg?: number; readonly tiltRad?: number; readonly bearingRad?: number; readonly durationMs?: number; readonly instant?: boolean }): void;
  flyToLatLon(bodyId: TiledBodyId, lonDeg: number, latDeg: number, altitudeKm?: number, durationMs?: number): void;
  flyToOverview(instant?: boolean): void;
  setBasemapMode(mode: BasemapMode): void;
  getBasemapMode(): BasemapMode;
  setUtcImageryDate(dateStr: string): void;
  setShowOrbits(visible: boolean): void;
  getShowOrbits(): boolean;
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

const STAR_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aDir;
layout(location = 1) in vec4 aColorSize;
uniform mat4 uViewProj;
uniform float uDpr;
out vec3 vColor;
void main() {
  vec4 clip = uViewProj * vec4(aDir * 1.0e8, 1.0);
  gl_Position = vec4(clip.xy, clip.w * 0.9999, clip.w);
  gl_PointSize = aColorSize.w * uDpr;
  vColor = aColorSize.rgb;
}`;

const STAR_FS = `#version 300 es
precision mediump float;
in vec3 vColor;
out vec4 fragColor;
void main() {
  vec2 c = gl_PointCoord - vec2(0.5);
  float d = dot(c, c);
  if (d > 0.25) discard;
  float alpha = smoothstep(0.25, 0.02, d);
  fragColor = vec4(vColor, alpha);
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
out vec4 fragColor;
void main() {
  vec2 c = gl_PointCoord - vec2(0.5);
  float d = dot(c, c);
  if (d > 0.25) discard;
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
uniform float uTime;
out vec4 fragColor;
void main() {
  vec3 n = normalize(vWorldNormal);
  vec3 v = normalize(-vWorldPosRtc);
  if (uStyleId == 1) {
    // Luminous Sun photosphere with dynamic granulation
    float lat = vLocal.z;
    float lon = atan(vLocal.y, vLocal.x);
    float gran = 0.5 + 0.5 * sin(lon * 14.0 + uTime * 0.7) * cos(lat * 18.0 - uTime * 0.5);
    float limb = pow(max(0.0, dot(n, v)), 0.45);
    vec3 col = mix(vec3(0.95, 0.42, 0.08), vec3(1.0, 0.95, 0.78), clamp(limb * 0.85 + gran * 0.22, 0.0, 1.0));
    fragColor = vec4(col, 1.0);
    return;
  }

  vec3 albedo = uBaseColor;
  float lat = asin(clamp(vLocal.z, -1.0, 1.0));
  float lon = atan(vLocal.y, vLocal.x);

  if (uStyleId == 4) {
    // Jupiter: rich atmospheric belts + Great Red Spot
    float b1 = sin(lat * 15.0 + 0.35 * sin(lon * 3.0));
    float b2 = cos(lat * 27.0 - 0.2 * sin(lon * 5.0));
    albedo = mix(vec3(0.76, 0.52, 0.34), vec3(0.93, 0.85, 0.73), 0.5 + 0.35 * b1 + 0.15 * b2);
    float stormD = length(vec2((lon - 0.8) * 1.1, (lat + 0.38) * 2.1));
    float spot = smoothstep(0.32, 0.12, stormD);
    albedo = mix(albedo, vec3(0.84, 0.30, 0.18), spot * 0.88);
  } else if (uStyleId == 5) {
    // Saturn: smooth golden atmospheric bands
    float bands = 0.5 + 0.35 * sin(lat * 18.0) + 0.15 * cos(lat * 32.0);
    albedo = mix(vec3(0.74, 0.62, 0.41), vec3(0.95, 0.88, 0.70), bands);
  } else if (uStyleId == 2) {
    // Earth procedural fallback under streaming tiles (deep ocean + subtle polar cap)
    float polar = smoothstep(1.38, 1.48, abs(lat));
    albedo = mix(vec3(0.06, 0.15, 0.28), vec3(0.75, 0.84, 0.92), polar * 0.7);
  } else if (uStyleId == 3) {
    // Mars procedural fallback under streaming tiles
    float polar = smoothstep(1.38, 1.49, abs(lat));
    float reg = 0.5 + 0.5 * sin(lon * 4.0 + lat * 3.0) * cos(lon * 2.0 - lat * 5.0);
    albedo = mix(vec3(0.58, 0.25, 0.15), vec3(0.82, 0.42, 0.26), reg * 0.6);
    albedo = mix(albedo, vec3(0.95, 0.91, 0.86), polar * 0.8);
  } else if (uStyleId == 6) {
    // Moon procedural fallback under streaming tiles
    float maria = 0.5 + 0.5 * sin(lon * 3.0 + 0.4) * cos(lat * 3.0 - 0.2);
    albedo = mix(vec3(0.36, 0.38, 0.42), vec3(0.68, 0.70, 0.74), maria * 0.7);
  }

  float ndotl = dot(n, uSunDir);
  float lit = smoothstep(-0.14, 0.22, ndotl);
  float diffuse = max(0.0, ndotl);
  float ambient = uStyleId == 6 ? 0.14 : 0.22;
  float shade = ambient + (1.0 - ambient) * (0.28 * lit + 0.72 * diffuse);

  // Subtle limb glow
  float fresnel = pow(1.0 - max(0.0, dot(n, v)), 3.2);
  vec3 rim = uAccentColor * fresnel * (0.15 + 0.35 * max(0.0, ndotl + 0.25));
  vec3 outCol = albedo * shade + rim;

  if (uStyleId == 2 && uSubsolarEnabled == 1) {
    float ang = acos(clamp(ndotl, -1.0, 1.0));
    float corePool = exp(-pow(ang / 0.11, 2.0));
    float penumbra = smoothstep(0.18, 0.04, ang);
    float innerRing = exp(-pow((ang - 0.022) / 0.0042, 2.0));
    float outerRing = exp(-pow((ang - 0.095) / 0.0055, 2.0));
    float zenithDot = exp(-pow(ang / 0.009, 2.0));
    outCol *= (1.0 + 0.34 * corePool + 0.12 * penumbra);
    outCol += vec3(1.0, 0.84, 0.42) * (0.28 * corePool + 0.10 * penumbra);
    outCol += vec3(1.0, 0.94, 0.66) * (0.72 * innerRing + 0.44 * outerRing + 0.52 * zenithDot);
  }

  fragColor = vec4(outCol, 1.0);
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
out vec2 vTexUv;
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
  vWorldNormal = worldDir;
  vWorldPosRtc = posRtc;
}`;

const TILE_PATCH_FS = `#version 300 es
precision highp float;
in vec2 vTexUv;
in vec3 vWorldNormal;
in vec3 vWorldPosRtc;
uniform sampler2D uTileTex;
uniform vec3 uSunDir;
uniform int uBodyMode; // 0=earth-dark, 1=earth-light, 2=earth-sat, 3=moon, 4=mars
uniform int uSubsolarEnabled;
out vec4 fragColor;

vec3 applySubsolarSpotlight(vec3 col, float ndotl) {
  if (uSubsolarEnabled != 1) return col;
  float ang = acos(clamp(ndotl, -1.0, 1.0));
  float corePool = exp(-pow(ang / 0.11, 2.0));
  float penumbra = smoothstep(0.18, 0.04, ang);
  float innerRing = exp(-pow((ang - 0.022) / 0.0038, 2.0));
  float outerRing = exp(-pow((ang - 0.095) / 0.0052, 2.0));
  float zenithDot = exp(-pow(ang / 0.009, 2.0));
  col *= (1.0 + 0.34 * corePool + 0.12 * penumbra);
  col += vec3(1.0, 0.84, 0.42) * (0.28 * corePool + 0.10 * penumbra);
  col += vec3(1.0, 0.94, 0.66) * (0.72 * innerRing + 0.44 * outerRing + 0.52 * zenithDot);
  return col;
}

void main() {
  vec4 texel = texture(uTileTex, vTexUv);
  vec3 n = normalize(vWorldNormal);
  vec3 v = normalize(-vWorldPosRtc);
  float ndotl = dot(n, uSunDir);

  if (uBodyMode == 0) {
    // Earth Dark Matter: crisp map legibility + subtle sunlit day glow & atmospheric limb
    float dayMix = smoothstep(-0.18, 0.25, ndotl);
    vec3 col = texel.rgb * (0.68 + 0.42 * dayMix);
    // Warm sunlit horizon twilight band along terminator
    float twilight = exp(-pow((ndotl - 0.02) * 7.0, 2.0));
    col += vec3(0.04, 0.09, 0.16) * dayMix + vec3(0.12, 0.07, 0.04) * twilight * 0.45;
    float fresnel = pow(1.0 - max(0.0, dot(n, v)), 3.5);
    col += vec3(0.22, 0.62, 0.96) * fresnel * (0.28 + 0.45 * dayMix);
    col = applySubsolarSpotlight(col, ndotl);
    fragColor = vec4(col, 1.0);
    return;
  }

  if (uBodyMode == 1) {
    // Earth Light Positron: crisp bright map + gentle solar shading
    float dayMix = smoothstep(-0.22, 0.28, ndotl);
    vec3 col = texel.rgb * (0.52 + 0.48 * dayMix);
    float fresnel = pow(1.0 - max(0.0, dot(n, v)), 3.6);
    col += vec3(0.28, 0.64, 0.98) * fresnel * 0.30;
    col = applySubsolarSpotlight(col, ndotl);
    fragColor = vec4(col, 1.0);
    return;
  }

  if (uBodyMode == 2) {
    // Earth NASA GIBS Satellite True Color: true sunlit day/night solar terminator + twilight + Rayleigh limb
    float diffuse = max(0.0, ndotl);
    float term = smoothstep(-0.14, 0.16, ndotl);
    float shade = 0.16 + 0.84 * (0.25 * term + 0.75 * pow(diffuse, 0.82));
    vec3 col = texel.rgb * shade;
    float twilight = exp(-pow((ndotl + 0.02) * 8.5, 2.0));
    col += vec3(0.26, 0.12, 0.05) * twilight * 0.42;
    float fresnel = pow(1.0 - max(0.0, dot(n, v)), 3.4);
    col += vec3(0.24, 0.66, 1.0) * fresnel * (0.18 + 0.62 * term);
    col = applySubsolarSpotlight(col, ndotl);
    fragColor = vec4(col, 1.0);
    return;
  }

  if (uBodyMode == 3) {
    // Moon NASA LRO WAC: realistic lunar phase terminator + gentle earthshine
    float diffuse = max(0.0, ndotl);
    float shade = 0.24 + 0.76 * pow(diffuse, 0.72);
    vec3 col = texel.rgb * shade;
    fragColor = vec4(col, 1.0);
    return;
  }

  // Mars NASA Viking/MOLA: sunlit red terrain + thin dusty peach atmospheric rim
  float diffuse = max(0.0, ndotl);
  float term = smoothstep(-0.15, 0.20, ndotl);
  float shade = 0.24 + 0.76 * (0.22 * term + 0.78 * pow(diffuse, 0.85));
  vec3 col = texel.rgb * shade;
  float fresnel = pow(1.0 - max(0.0, dot(n, v)), 3.6);
  col += vec3(0.95, 0.56, 0.34) * fresnel * (0.14 + 0.48 * term);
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
uniform vec3 uSunDir;
uniform vec3 uAtmoColor;
uniform float uIntensity;
out vec4 fragColor;
void main() {
  vec3 n = normalize(vNormal);
  vec3 v = normalize(-vPosRtc);
  float rim = pow(clamp(1.0 - abs(dot(n, v)), 0.0, 1.0), 3.4);
  float sunWrap = smoothstep(-0.32, 0.45, dot(n, uSunDir));
  float alpha = rim * uIntensity * (0.24 + 0.76 * sunWrap);
  fragColor = vec4(uAtmoColor * (0.65 + 0.55 * sunWrap), alpha);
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
    // C ring (0..0.24), B ring (0.26..0.64), Cassini Division gap (0.64..0.73), A ring (0.73..1.0)
    if (vRingT > 0.645 && vRingT < 0.725) {
      discard;
    }
    float fine = 0.85 + 0.15 * sin(vRingT * 110.0) * cos(vRingT * 43.0);
    vec3 col = vRingT < 0.25
      ? vec3(0.68, 0.60, 0.46)
      : vRingT < 0.65
        ? vec3(0.93, 0.85, 0.68)
        : vec3(0.84, 0.76, 0.60);
    float alpha = vRingT < 0.25 ? 0.32 : vRingT < 0.65 ? 0.78 : 0.56;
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
out vec4 fragColor;
void main() {
  float r = length(vUv);
  if (r > 1.0) discard;
  float core = exp(-r * r * 14.0);
  float glow = pow(max(0.0, 1.0 - r), 2.8) * (0.72 + 0.12 * uPulse);
  vec3 col = mix(vec3(0.98, 0.46, 0.08), vec3(1.0, 0.97, 0.82), clamp(core * 1.4, 0.0, 1.0));
  fragColor = vec4(col, clamp(core + glow * 0.72, 0.0, 1.0));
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
out vec2 vTexUv;
out vec3 vWorldNormal;
out vec3 vRadialDir;
out vec3 vWorldPosRtc;
out vec2 vLonLatRad;
void main() {
  vec3 worldDir = normalize(uEast0 * aLocalDir.x + uEast90 * aLocalDir.y + uPole * aLocalDir.z);
  vec3 worldNorm = normalize(uEast0 * aLocalNormal.x + uEast90 * aLocalNormal.y + uPole * aLocalNormal.z);
  vec3 posRtc = uCenterRtc + worldDir * (uRadiusKm + uPatchLiftKm + aElevKm);
  gl_Position = uViewProj * vec4(posRtc, 1.0);
  vTexUv = vec2(mix(uUvRect.x, uUvRect.z, aGridUv.x), mix(uUvRect.y, uUvRect.w, aGridUv.y));
  vWorldNormal = worldNorm;
  vRadialDir = worldDir;
  vWorldPosRtc = posRtc;
  vLonLatRad = vec2(atan(aLocalDir.y, aLocalDir.x), asin(clamp(aLocalDir.z, -1.0, 1.0)));
}`;

const TERRAIN_PATCH_FS = `#version 300 es
precision highp float;
in vec2 vTexUv;
in vec3 vWorldNormal;
in vec3 vRadialDir;
in vec3 vWorldPosRtc;
in vec2 vLonLatRad;
uniform sampler2D uTileTex;
uniform vec3 uSunDir;
uniform int uBodyMode; // 0=earth-dark, 1=earth-light, 2=earth-sat, 5=custom-raster-overlay
uniform int uSubsolarEnabled;
uniform float uOpacity;
uniform int uUseClip;
uniform vec4 uClipBounds; // (westRad, southRad, eastRad, northRad)
out vec4 fragColor;

vec3 applyTerrainSubsolarSpotlight(vec3 col, float solarNdotl) {
  if (uSubsolarEnabled != 1) return col;
  float ang = acos(clamp(solarNdotl, -1.0, 1.0));
  float corePool = exp(-pow(ang / 0.11, 2.0));
  float penumbra = smoothstep(0.18, 0.04, ang);
  float innerRing = exp(-pow((ang - 0.022) / 0.0038, 2.0));
  float outerRing = exp(-pow((ang - 0.095) / 0.0052, 2.0));
  float zenithDot = exp(-pow(ang / 0.009, 2.0));
  col *= (1.0 + 0.34 * corePool + 0.12 * penumbra);
  col += vec3(1.0, 0.84, 0.42) * (0.28 * corePool + 0.10 * penumbra);
  col += vec3(1.0, 0.94, 0.66) * (0.72 * innerRing + 0.44 * outerRing + 0.52 * zenithDot);
  return col;
}

void main() {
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
  vec4 texel = texture(uTileTex, vTexUv);
  vec3 n = normalize(vWorldNormal);
  vec3 v = normalize(-vWorldPosRtc);
  // Blend real Sun direction with subtle overhead key light so DEM terrain relief reads crisply at any UTC hour
  vec3 reliefLight = normalize(uSunDir * 0.72 + normalize(v + vec3(0.18, 0.24, 0.32)) * 0.28);
  float ndotl = dot(n, reliefLight);
  float solarNdotl = dot(normalize(vRadialDir), uSunDir);

  if (uBodyMode == 5) {
    float alpha = texel.a * uOpacity;
    if (alpha <= 0.004) discard;
    float shade = 0.56 + 0.44 * max(0.0, ndotl);
    fragColor = vec4(texel.rgb * shade, alpha);
    return;
  }

  if (uBodyMode == 0) {
    float dayMix = smoothstep(-0.22, 0.35, ndotl);
    vec3 col = texel.rgb * (0.58 + 0.52 * dayMix);
    float fresnel = pow(1.0 - max(0.0, dot(n, v)), 3.5);
    col += vec3(0.22, 0.62, 0.96) * fresnel * (0.24 + 0.40 * dayMix);
    col = applyTerrainSubsolarSpotlight(col, solarNdotl);
    fragColor = vec4(col, 1.0);
    return;
  }

  if (uBodyMode == 1) {
    float dayMix = smoothstep(-0.22, 0.35, ndotl);
    vec3 col = texel.rgb * (0.50 + 0.52 * dayMix);
    col = applyTerrainSubsolarSpotlight(col, solarNdotl);
    fragColor = vec4(col, 1.0);
    return;
  }

  float diffuse = max(0.0, ndotl);
  float shade = 0.26 + 0.74 * pow(diffuse, 0.85);
  vec3 col = applyTerrainSubsolarSpotlight(texel.rgb * shade, solarNdotl);
  fragColor = vec4(col, 1.0);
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
uniform float uOpacity;
uniform float uPulse;
out vec4 fragColor;
void main() {
  vec3 n = normalize(vWorldNormal);
  vec3 v = normalize(-vWorldPosRtc);
  float edgeSoft = pow(abs(dot(n, v)), 1.25);
  float baseBlend = smoothstep(0.0, 0.035, vAxialT);
  float spaceFade = pow(max(0.0, 1.0 - vAxialT), 1.55);
  float shimmer = 0.94 + 0.06 * sin(vAxialT * 10.0 - uPulse * 2.4);
  float alpha = uOpacity * edgeSoft * baseBlend * spaceFade * shimmer;
  if (alpha <= 0.002) discard;
  vec3 col = mix(vec3(1.0, 0.94, 0.68), vec3(1.0, 0.72, 0.22), vAxialT);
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
void main() {
  vec3 worldDir = normalize(uEast0 * aLocalDir.x + uEast90 * aLocalDir.y + uPole * aLocalDir.z);
  vec3 posRtc = uCenterRtc + worldDir * (uRadiusKm + uLiftKm);
  gl_Position = uViewProj * vec4(posRtc, 1.0);
  vEdge = aEdge;
  vAlpha = aAlpha;
}`;

const SUBSOLAR_TRAIL_FS = `#version 300 es
precision highp float;
in float vEdge;
in float vAlpha;
uniform float uBaseOpacity;
out vec4 fragColor;
void main() {
  float across = max(0.0, 1.0 - abs(vEdge));
  float soft = smoothstep(0.0, 0.72, across);
  float core = smoothstep(0.45, 1.0, across);
  float alpha = uBaseOpacity * vAlpha * soft;
  if (alpha <= 0.003) discard;
  vec3 col = mix(vec3(0.98, 0.68, 0.16), vec3(1.0, 0.90, 0.48), core * 0.65);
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

function buildStarfieldData(count: number): Float32Array {
  const rand = createMulberry32(0x50414354);
  const spectral: readonly [number, number, number][] = [
    [0.72, 0.85, 1.0],
    [0.88, 0.93, 1.0],
    [1.0, 0.98, 0.94],
    [1.0, 0.91, 0.76],
    [0.98, 0.79, 0.62],
  ];
  const out = new Float32Array(count * 7);
  let off = 0;
  for (let i = 0; i < count; i += 1) {
    const u = rand() * 2 - 1;
    const theta = rand() * Math.PI * 2;
    const s = Math.sqrt(Math.max(0, 1 - u * u));
    const bright = rand();
    const spec = spectral[Math.floor(rand() * spectral.length)] ?? spectral[2]!;
    const lum = 0.35 + 0.65 * Math.pow(bright, 0.6);
    out[off++] = s * Math.cos(theta);
    out[off++] = s * Math.sin(theta);
    out[off++] = u;
    out[off++] = spec[0] * lum;
    out[off++] = spec[1] * lum;
    out[off++] = spec[2] * lum;
    out[off++] = bright > 0.93 ? 2.6 : bright > 0.72 ? 1.7 : 1.1;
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
  const asteroidSeeds = buildAsteroidSeeds(420);
  const starData = buildStarfieldData(1_600);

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
    const safeAltKm = typeof altM === "number" && Number.isFinite(altM) ? altM / 1000 : 0;
    if (m === "absolute") {
      return safeAltKm;
    }
    const groundKm = sampleScaledElevationKm(latDeg, lonDeg);
    if (m === "relativeToGround") {
      return groundKm + safeAltKm;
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
    starProg: WebGLProgram;
    lineProg: WebGLProgram;
    pointProg: WebGLProgram;
    planetProg: WebGLProgram;
    tileProg: WebGLProgram;
    terrainPatchProg: WebGLProgram;
    fabricMeshProg: WebGLProgram;
    atmoProg: WebGLProgram;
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
    coronaVao: WebGLVertexArrayObject;
    coronaVbo: WebGLBuffer;
    dynLineVao: WebGLVertexArrayObject;
    dynLineVbo: WebGLBuffer;
    dynPointVao: WebGLVertexArrayObject;
    dynPointVbo: WebGLBuffer;
    dynTrailVao: WebGLVertexArrayObject;
    dynTrailVbo: WebGLBuffer;
    neutralTerrainTex: WebGLTexture;
    tileManager: PlanetaryTileManager;
    customRasterManager: CustomRasterTileManager;
  }

  let gpu: GpuResources | null = null;

  function disposeGpuResources(): void {
    for (const entry of mountedModels.values()) {
      disposeModelGpuPrims(entry.gpuPrims);
    }
    if (!gpu || !gl) {
      gpu = null;
      return;
    }
    gpu.tileManager.dispose();
    gpu.customRasterManager.dispose();
    gl.deleteTexture(gpu.neutralTerrainTex);
    const progs = [
      gpu.starProg,
      gpu.lineProg,
      gpu.pointProg,
      gpu.planetProg,
      gpu.tileProg,
      gpu.terrainPatchProg,
      gpu.fabricMeshProg,
      gpu.atmoProg,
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
      gpu.coronaVao,
      gpu.dynLineVao,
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
      gpu.coronaVbo,
      gpu.dynLineVbo,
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
    const starProg = linkProgram(gl, STAR_VS, STAR_FS);
    const lineProg = linkProgram(gl, LINE_VS, LINE_FS);
    const pointProg = linkProgram(gl, POINT_VS, POINT_FS);
    const planetProg = linkProgram(gl, PLANET_VS, PLANET_FS);
    const tileProg = linkProgram(gl, TILE_PATCH_VS, TILE_PATCH_FS);
    const terrainPatchProg = linkProgram(gl, TERRAIN_PATCH_VS, TERRAIN_PATCH_FS);
    const fabricMeshProg = linkProgram(gl, FABRIC_MESH_VS, FABRIC_MESH_FS);
    const atmoProg = linkProgram(gl, ATMO_VS, ATMO_FS);
    const ringProg = linkProgram(gl, RING_VS, RING_FS);
    const coronaProg = linkProgram(gl, CORONA_VS, CORONA_FS);
    const subsolarBeamProg = linkProgram(gl, SUBSOLAR_BEAM_VS, SUBSOLAR_BEAM_FS);
    const subsolarTrailProg = linkProgram(gl, SUBSOLAR_TRAIL_VS, SUBSOLAR_TRAIL_FS);
    if (
      !starProg ||
      !lineProg ||
      !pointProg ||
      !planetProg ||
      !tileProg ||
      !terrainPatchProg ||
      !fabricMeshProg ||
      !atmoProg ||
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

    // 2. Unit UV Sphere VAO (36x56 smooth)
    const sphereGeom = buildUvSphereGeometry(36, 56);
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

    // 5. Corona Quad VAO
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
    gl.bindTexture(gl.TEXTURE_2D, null);
    // Pre-warm root z=1 tiles for Earth so diving straight down is instantaneous
    tileManager.warmBaseTiles("earth", basemapMode, utcImageryDate);

    return {
      starProg,
      lineProg,
      pointProg,
      planetProg,
      tileProg,
      terrainPatchProg,
      fabricMeshProg,
      atmoProg,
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
      coronaVao,
      coronaVbo,
      dynLineVao,
      dynLineVbo,
      dynPointVao,
      dynPointVbo,
      dynTrailVao,
      dynTrailVbo,
      neutralTerrainTex,
      tileManager,
      customRasterManager,
    };
  }

  gpu = initGpuResources();

  const onWebGlContextLost = (ev: Event): void => {
    ev.preventDefault();
    void recoverWebGlContextLoss(1, 0);
    gpu?.tileManager.dispose();
    gpu?.customRasterManager.dispose();
    for (const entry of mountedModels.values()) {
      entry.gpuPrims = [];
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
        moonLocalOrbitCache.set(meta.id, sampleMoonLocalOrbitPath(meta.id, atUtc, 64));
      } else {
        heliocentricOrbitCache.set(meta.id, sampleBodyOrbitPath(meta.id, atUtc, meta.kind === "spacecraft" ? 48 : 128));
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

  function drawPointsRtc(
    g: WebGL2RenderingContext,
    res: GpuResources,
    vp: Float32Array,
    data: Float32Array,
  ): void {
    if (data.length < 8) return;
    g.useProgram(res.pointProg);
    g.uniformMatrix4fv(g.getUniformLocation(res.pointProg, "uViewProj"), false, vp);
    g.uniform1f(g.getUniformLocation(res.pointProg, "uDpr"), dpr);
    g.bindVertexArray(res.dynPointVao);
    g.bindBuffer(g.ARRAY_BUFFER, res.dynPointVbo);
    g.bufferData(g.ARRAY_BUFFER, data, g.DYNAMIC_DRAW);
    g.drawArrays(g.POINTS, 0, data.length / 8);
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
    g.uniform1f(g.getUniformLocation(res.planetProg, "uTime"), pulsePhase);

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
    const maxZ = getMaxTileZoom(bodyId, basemapMode);
    const tileFrame: TwinCameraFrame = {
      ...frame,
      focusBodyId: bodyId,
      focusPosKm: bodyPosKm,
      focusRadiusKm: radiusKm,
      focusBasis: basis,
    };
    const tiles = selectVisibleQuadtreeTiles({
      frame: tileFrame,
      bodyPosKm,
      bodyRadiusKm: radiusKm,
      viewportWidth: cssWidth,
      viewportHeight: cssHeight,
      maxZoom: maxZ,
      maxTiles: 64,
    });
    res.tileManager.ensureTilesQueued(bodyId, basemapMode, utcImageryDate, tiles);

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
      g.uniform1i(g.getUniformLocation(res.tileProg, "uTileTex"), 0);

      const uBoundsLoc = g.getUniformLocation(res.tileProg, "uBounds");
      const uUvRectLoc = g.getUniformLocation(res.tileProg, "uUvRect");
      g.bindVertexArray(res.patchVao);
      g.activeTexture(g.TEXTURE0);

      for (const tile of tiles) {
        const resolved = res.tileManager.resolveTexture(bodyId, basemapMode, utcImageryDate, tile.z, tile.x, tile.y);
        if (!resolved) {
          continue;
        }
        g.bindTexture(g.TEXTURE_2D, resolved.texture);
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
    g.uniform1i(g.getUniformLocation(res.terrainPatchProg, "uTileTex"), 0);

    const uPatchLiftLoc = g.getUniformLocation(res.terrainPatchProg, "uPatchLiftKm");
    const uUvRectLoc = g.getUniformLocation(res.terrainPatchProg, "uUvRect");
    const uBodyModeLoc = g.getUniformLocation(res.terrainPatchProg, "uBodyMode");
    const uOpacityLoc = g.getUniformLocation(res.terrainPatchProg, "uOpacity");
    const uUseClipLoc = g.getUniformLocation(res.terrainPatchProg, "uUseClip");
    const uClipBoundsLoc = g.getUniformLocation(res.terrainPatchProg, "uClipBounds");

    g.bindVertexArray(res.dynTerrainVao);
    g.bindBuffer(g.ARRAY_BUFFER, res.dynTerrainVbo);
    g.activeTexture(g.TEXTURE0);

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
      if (resolved) {
        g.bindTexture(g.TEXTURE_2D, resolved.texture);
        g.uniform4f(uUvRectLoc, resolved.uv.u0, resolved.uv.v0, resolved.uv.u1, resolved.uv.v1);
      } else {
        g.bindTexture(g.TEXTURE_2D, res.neutralTerrainTex);
        g.uniform4f(uUvRectLoc, 0, 0, 1, 1);
      }
      g.drawElements(g.TRIANGLES, res.patchIndexCount, g.UNSIGNED_SHORT, 0);
    }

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
        for (const line of lines) {
          if (line.length < 2) continue;
          const rtcPts: number[] = [];
          const screenPts: [number, number][] = [];
          let sumLon = 0;
          let sumLat = 0;
          let validCount = 0;
          let minDepth = Number.POSITIVE_INFINITY;
          for (const pos of line) {
            const lon = pos[0];
            const lat = pos[1];
            if (typeof lon !== "number" || typeof lat !== "number" || !Number.isFinite(lon) || !Number.isFinite(lat)) {
              continue;
            }
            const altKm = resolveEffectiveAltitudeKm(lat, lon, pos[2], altMode) + surfaceBaseLiftKm + overlayClearanceKm;
            const worldPt = surfaceLatLonToWorldKm(bodyPosKm, basis, radiusKm, lon, lat, altKm);
            const rtc = vec3Sub(worldPt, frame.eyeKm);
            rtcPts.push(rtc.x, rtc.y, rtc.z);
            sumLon += lon;
            sumLat += lat;
            validCount += 1;
            const proj = projectWorldKmToScreen(worldPt, frame, cssWidth, cssHeight);
            if (proj.visible) {
              screenPts.push([proj.x, proj.y]);
              if (proj.depthKm < minDepth) minDepth = proj.depthKm;
            }
          }
          if (rtcPts.length >= 6) {
            lineBatches.push({
              pts: new Float32Array(rtcPts),
              color: [strokeRgba[0], strokeRgba[1], strokeRgba[2], Math.min(1, strokeRgba[3] * opacity + 0.15)],
            });
          }
          if (pickable && validCount > 0 && screenPts.length >= 2) {
            const avgLon = sumLon / validCount;
            const avgLat = sumLat / validCount;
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
                elevationM: demSampler.sampleElevationM(avgLat, avgLon),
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
  ): void {
    g.enable(g.BLEND);
    g.blendFunc(g.SRC_ALPHA, g.ONE);
    g.depthMask(false);
    g.useProgram(res.atmoProg);
    g.uniformMatrix4fv(g.getUniformLocation(res.atmoProg, "uViewProj"), false, vp);
    g.uniform3f(g.getUniformLocation(res.atmoProg, "uCenterRtc"), centerRtc.x, centerRtc.y, centerRtc.z);
    g.uniform1f(g.getUniformLocation(res.atmoProg, "uOuterRadiusKm"), radiusKm * thicknessScale);
    g.uniform3f(g.getUniformLocation(res.atmoProg, "uSunDir"), sunDir.x, sunDir.y, sunDir.z);
    g.uniform3f(g.getUniformLocation(res.atmoProg, "uAtmoColor"), color[0], color[1], color[2]);
    g.uniform1f(g.getUniformLocation(res.atmoProg, "uIntensity"), intensity);
    g.bindVertexArray(res.sphereVao);
    g.drawElements(g.TRIANGLES, res.sphereIndexCount, g.UNSIGNED_SHORT, 0);
    g.depthMask(true);
    g.blendFunc(g.SRC_ALPHA, g.ONE_MINUS_SRC_ALPHA);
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
  ): void {
    const kpBoost = spaceWeather?.kpIndex ? Math.min(0.3, spaceWeather.kpIndex * 0.03) : 0.05;
    g.enable(g.BLEND);
    g.blendFunc(g.SRC_ALPHA, g.ONE);
    g.depthMask(false);
    g.useProgram(res.coronaProg);
    g.uniformMatrix4fv(g.getUniformLocation(res.coronaProg, "uViewProj"), false, vp);
    g.uniform3f(g.getUniformLocation(res.coronaProg, "uCenterRtc"), sunRtc.x, sunRtc.y, sunRtc.z);
    g.uniform3f(g.getUniformLocation(res.coronaProg, "uRight"), frame.right.x, frame.right.y, frame.right.z);
    g.uniform3f(g.getUniformLocation(res.coronaProg, "uUp"), frame.up.x, frame.up.y, frame.up.z);
    g.uniform1f(g.getUniformLocation(res.coronaProg, "uSizeKm"), sunVisualRadiusKm * (4.6 + kpBoost));
    g.uniform1f(g.getUniformLocation(res.coronaProg, "uPulse"), Math.sin(pulsePhase * 2.2));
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

    // Slerp-subdivide any angular step > ~3 deg so chords never dip below Earth's curved tiled surface
    const maxAngleRad = 3.0 * DEG2RAD;
    const expanded: { readonly dir: Vec3d; readonly alpha: number }[] = [];
    const totalRaw = subsolarTrail.length;
    const maxExpanded = 46_000;

    for (let i = 0; i < totalRaw; i += 1) {
      const curr = subsolarTrail[i]!;
      const currAlpha = subsolarTrailIsYearSweep ? 1.0 : 0.32 + 0.68 * (i / Math.max(1, totalRaw - 1));
      if (i === 0) {
        expanded.push({ dir: curr.localUnit, alpha: currAlpha });
        continue;
      }
      const prev = subsolarTrail[i - 1]!;
      const prevAlpha = subsolarTrailIsYearSweep ? 1.0 : 0.32 + 0.68 * ((i - 1) / Math.max(1, totalRaw - 1));
      const dot = Math.max(-1, Math.min(1, vec3Dot(prev.localUnit, curr.localUnit)));
      const angle = Math.acos(dot);
      const subSteps = angle > maxAngleRad ? Math.min(14, Math.ceil(angle / maxAngleRad)) : 1;
      for (let s = 1; s <= subSteps; s += 1) {
        if (expanded.length >= maxExpanded) break;
        const t = s / subSteps;
        let dir: Vec3d;
        if (subSteps === 1 || angle < 1e-5) {
          dir = curr.localUnit;
        } else {
          const sinA = Math.sin(angle);
          if (Math.abs(sinA) < 1e-6) {
            dir = vec3Normalize({
              x: prev.localUnit.x + (curr.localUnit.x - prev.localUnit.x) * t,
              y: prev.localUnit.y + (curr.localUnit.y - prev.localUnit.y) * t,
              z: prev.localUnit.z + (curr.localUnit.z - prev.localUnit.z) * t,
            });
          } else {
            const w0 = Math.sin((1 - t) * angle) / sinA;
            const w1 = Math.sin(t * angle) / sinA;
            dir = vec3Normalize({
              x: prev.localUnit.x * w0 + curr.localUnit.x * w1,
              y: prev.localUnit.y * w0 + curr.localUnit.y * w1,
              z: prev.localUnit.z * w0 + curr.localUnit.z * w1,
            });
          }
        }
        expanded.push({ dir, alpha: prevAlpha + (currAlpha - prevAlpha) * t });
      }
      if (expanded.length >= maxExpanded) break;
    }

    if (expanded.length < 2) {
      subsolarTrailVertexCount = 0;
      return;
    }

    const halfWidthRad = subsolarTrailIsYearSweep ? 0.0054 : 0.0078;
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
    if (!subsolarPaintEnabled || subsolarTrail.length < 2) {
      return;
    }
    if (subsolarTrailDirty) {
      rebuildSubsolarTrailGpuBuffer(g, res);
    }
    if (subsolarTrailVertexCount < 4) {
      return;
    }

    // Float cleanly at 0.0012 * R above Earth's curved surface (scaled smoothly down only at low altitude)
    const adaptiveTileLiftKm = Math.min(radiusKm * 0.0006, Math.max(0.001, frame.altitudeKm * 0.0008));
    const liftKm =
      frame.altitudeKm < 500
        ? Math.min(radiusKm * 0.0012, Math.max(adaptiveTileLiftKm + 0.08, frame.altitudeKm * 0.004))
        : radiusKm * 0.0012;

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
    // Translucent warm gold so satellite rainforests & deserts remain clearly visible underneath
    g.uniform1f(
      g.getUniformLocation(res.subsolarTrailProg, "uBaseOpacity"),
      subsolarTrailIsYearSweep ? 0.14 : 0.46,
    );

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

    // Recess cone base slightly (sagitta of ang=0.095 rad on R) so rim meets curved Earth seamlessly via depth test
    const baseRecessKm = radiusKm * (1 - Math.cos(0.096)) + 2.0;
    const baseOriginRtc = vec3Add(centerRtc, vec3Scale(sunDir, radiusKm - baseRecessKm));
    const beamLengthKm = 4_200 + baseRecessKm;

    g.enable(g.DEPTH_TEST);
    g.depthMask(false);
    g.disable(g.CULL_FACE);
    g.enable(g.BLEND);
    g.blendFunc(g.SRC_ALPHA, g.ONE);

    g.useProgram(res.subsolarBeamProg);
    g.uniformMatrix4fv(g.getUniformLocation(res.subsolarBeamProg, "uViewProj"), false, vp);
    g.uniform3f(g.getUniformLocation(res.subsolarBeamProg, "uBaseOriginRtc"), baseOriginRtc.x, baseOriginRtc.y, baseOriginRtc.z);
    g.uniform3f(g.getUniformLocation(res.subsolarBeamProg, "uSunDir"), sunDir.x, sunDir.y, sunDir.z);
    g.uniform3f(g.getUniformLocation(res.subsolarBeamProg, "uTangentU"), tangentU.x, tangentU.y, tangentU.z);
    g.uniform3f(g.getUniformLocation(res.subsolarBeamProg, "uTangentV"), tangentV.x, tangentV.y, tangentV.z);
    g.uniform1f(g.getUniformLocation(res.subsolarBeamProg, "uLengthKm"), beamLengthKm);
    g.uniform1f(g.getUniformLocation(res.subsolarBeamProg, "uPulse"), pulsePhase);

    g.bindVertexArray(res.ringVao);

    // 1. Outer volumetric spotlight cone matching the ang=0.095 (~605 km) surface ring
    g.uniform1f(g.getUniformLocation(res.subsolarBeamProg, "uBaseRadiusKm"), radiusKm * Math.sin(0.095));
    g.uniform1f(g.getUniformLocation(res.subsolarBeamProg, "uTopRadiusKm"), radiusKm * 0.24);
    g.uniform1f(g.getUniformLocation(res.subsolarBeamProg, "uOpacity"), 0.44);
    g.drawArrays(g.TRIANGLE_STRIP, 0, res.ringVertexCount);

    // 2. Luminous inner zenith shaft matching the ang=0.022 (~140 km) inner ring
    const innerOriginRtc = vec3Add(centerRtc, vec3Scale(sunDir, radiusKm - 4.0));
    g.uniform3f(g.getUniformLocation(res.subsolarBeamProg, "uBaseOriginRtc"), innerOriginRtc.x, innerOriginRtc.y, innerOriginRtc.z);
    g.uniform1f(g.getUniformLocation(res.subsolarBeamProg, "uLengthKm"), 4_200 + 4.0);
    g.uniform1f(g.getUniformLocation(res.subsolarBeamProg, "uBaseRadiusKm"), radiusKm * Math.sin(0.022));
    g.uniform1f(g.getUniformLocation(res.subsolarBeamProg, "uTopRadiusKm"), radiusKm * 0.082);
    g.uniform1f(g.getUniformLocation(res.subsolarBeamProg, "uOpacity"), 0.56);
    g.drawArrays(g.TRIANGLE_STRIP, 0, res.ringVertexCount);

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
        const liftKm = radiusKm * (0.004 + zVal * 0.0045);
        const worldPt = surfaceLatLonToWorldKm(bodyPosKm, basis, radiusKm, item.lon, item.lat, liftKm);
        const rtc = vec3Sub(worldPt, frame.eyeKm);
        const rgb = hexToRgbFloat(item.node?.shaderColorHex ?? "#38bdf8");
        const pxSize = Math.min(18, 9 + zVal * 1.8);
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

      // 3D lifted great-circle dependency arcs
      for (const edge of graphData.edges) {
        const a = posById.get(edge.from);
        const b = posById.get(edge.to);
        if (!a || !b) continue;
        const ua = localToWorldDirection(latLonToLocalUnit(a.lon, a.lat), basis);
        const ub = localToWorldDirection(latLonToLocalUnit(b.lon, b.lat), basis);
        const steps = 20;
        const arcVerts = new Float32Array((steps + 1) * 3);
        const chordDist = vec3Length(vec3Sub(ub, ua));
        const maxLift = radiusKm * Math.min(0.14, 0.015 + chordDist * 0.065);
        for (let i = 0; i <= steps; i += 1) {
          const t = i / steps;
          const interp = vec3Normalize({
            x: ua.x + (ub.x - ua.x) * t,
            y: ua.y + (ub.y - ua.y) * t,
            z: ua.z + (ub.z - ua.z) * t,
          });
          const lift = Math.sin(Math.PI * t) * maxLift + radiusKm * 0.005;
          const w = vec3Add(bodyPosKm, vec3Scale(interp, radiusKm + lift));
          const rtc = vec3Sub(w, frame.eyeKm);
          arcVerts[i * 3] = rtc.x;
          arcVerts[i * 3 + 1] = rtc.y;
          arcVerts[i * 3 + 2] = rtc.z;
        }
        drawLineStripRtc(
          g,
          res,
          vp,
          arcVerts,
          edge.dashed ? [0.96, 0.62, 0.04, 0.72] : [0.22, 0.74, 0.97, 0.58],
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
            Math.max(12, fl.altitudeKm * 2.5),
          );
          const rtc = vec3Sub(worldPt, frame.eyeKm);
          pointVerts.push(rtc.x, rtc.y, rtc.z, 0.22, 0.85, 1.0, 0.95, 7.5);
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
          const worldPt = surfaceLatLonToWorldKm(bodyPosKm, basis, radiusKm, ev.lon, ev.lat, radiusKm * 0.008);
          const rtc = vec3Sub(worldPt, frame.eyeKm);
          pointVerts.push(rtc.x, rtc.y, rtc.z, 0.98, 0.45, 0.09, 0.95, 11.5);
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
          const worldPt = surfaceLatLonToWorldKm(bodyPosKm, basis, radiusKm, em.lon, em.lat, radiusKm * 0.01);
          const rtc = vec3Sub(worldPt, frame.eyeKm);
          pointVerts.push(rtc.x, rtc.y, rtc.z, 0.06, 0.73, 0.51, 0.98, 12.5);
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
        for (const sat of satellites) {
          const satAlt = Math.max(400, sat.altitudeKm);
          const worldPt = surfaceLatLonToWorldKm(bodyPosKm, basis, radiusKm, sat.lon, sat.lat, satAlt);
          const rtc = vec3Sub(worldPt, frame.eyeKm);
          pointVerts.push(rtc.x, rtc.y, rtc.z, 0.75, 0.52, 0.99, 0.96, 10.5);
          if (sat.track.length >= 2) {
            const trackVerts = new Float32Array(sat.track.length * 3);
            for (let i = 0; i < sat.track.length; i += 1) {
              const pt = sat.track[i]!;
              const w = surfaceLatLonToWorldKm(bodyPosKm, basis, radiusKm, pt.lon, pt.lat, satAlt);
              const r = vec3Sub(w, frame.eyeKm);
              trackVerts[i * 3] = r.x;
              trackVerts[i * 3 + 1] = r.y;
              trackVerts[i * 3 + 2] = r.z;
            }
            drawLineStripRtc(g, res, vp, trackVerts, [0.65, 0.55, 0.98, 0.52]);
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
    if (!activeFlight && Math.abs(targetDistanceKm - camera.distanceKm) > camera.distanceKm * 1e-4) {
      const lerp = dtSec > 0 ? 1 - Math.exp(-Math.min(0.12, dtSec) * 11) : 1;
      const logCur = Math.log(Math.max(1, camera.distanceKm));
      const logDst = Math.log(Math.max(1, targetDistanceKm));
      camera = {
        ...camera,
        distanceKm: clampCameraDistanceKm(camera.focusBodyId, Math.exp(logCur + (logDst - logCur) * lerp)),
      };
    }

    const frame = computeTwinCameraFrame(camera, latestSnapshot, simDate, cssWidth, cssHeight, overrideFocusPosKm);
    latestFrame = frame;

    const pickedBodies: ProjectedBodyPick[] = [];
    const pickedFeatures: ProjectedMarkerPick[] = [];
    const fabricPicks: FabricPickCandidate[] = [];

    if (gl && gpu && !gl.isContextLost()) {
      const res = gpu;
      res.tileManager.beginFrame(frameSeq);
      res.customRasterManager.beginFrame(frameSeq);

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

      // 1a. Starfield sky dome
      gl.depthMask(false);
      gl.useProgram(res.starProg);
      gl.uniformMatrix4fv(gl.getUniformLocation(res.starProg, "uViewProj"), false, vpDeep);
      gl.uniform1f(gl.getUniformLocation(res.starProg, "uDpr"), dpr);
      gl.bindVertexArray(res.starVao);
      gl.drawArrays(gl.POINTS, 0, starData.length / 7);
      gl.depthMask(true);

      // 1b. Main Asteroid Belt (live Keplerian particles when zoomed out > 0.05 AU)
      if (frame.distanceKm > 0.02 * AU_KM) {
        const daysSinceJ2000 = (simTimeMs - Date.UTC(2000, 0, 1, 12, 0, 0)) / 86_400_000;
        const astBuf = new Float32Array(asteroidSeeds.length * 8);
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
          astBuf[aOff++] = 0.36;
          astBuf[aOff++] = 1.6;
        }
        drawPointsRtc(gl, res, vpDeep, astBuf);
      }

      // 1c. True 3D inclined Keplerian orbits & moon orbits
      if (showOrbits) {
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
            const pts = moonLocalOrbitCache.get(meta.id);
            if (!pts || pts.length < 2) continue;
            const arr = new Float32Array(pts.length * 3);
            for (let i = 0; i < pts.length; i += 1) {
              const p = pts[i]!;
              arr[i * 3] = parentPos.x + p.xAu * AU_KM - frame.eyeKm.x;
              arr[i * 3 + 1] = parentPos.y + p.yAu * AU_KM - frame.eyeKm.y;
              arr[i * 3 + 2] = parentPos.z + p.zAu * AU_KM - frame.eyeKm.z;
            }
            drawLineStripRtc(gl, res, vpDeep, arr, [rgb[0], rgb[1], rgb[2], isFocus ? 0.8 : 0.36]);
          } else {
            const pts = heliocentricOrbitCache.get(meta.id);
            if (!pts || pts.length < 2) continue;
            const arr = new Float32Array(pts.length * 3);
            for (let i = 0; i < pts.length; i += 1) {
              const p = pts[i]!;
              arr[i * 3] = p.xAu * AU_KM - frame.eyeKm.x;
              arr[i * 3 + 1] = p.yAu * AU_KM - frame.eyeKm.y;
              arr[i * 3 + 2] = p.zAu * AU_KM - frame.eyeKm.z;
            }
            drawLineStripRtc(gl, res, vpDeep, arr, [rgb[0], rgb[1], rgb[2], isFocus ? 0.78 : meta.kind === "spacecraft" ? 0.36 : 0.28]);
          }
        }
      }

      // 1d. Animated light-speed (c) telemetry beam from Earth -> Focused Body (when focus !== earth & not deep inside surface)
      const focusState = byId.get(frame.focusBodyId);
      if (focusState && focusState.id !== "earth" && frame.distanceKm > frame.focusRadiusKm * 4) {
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
        drawPointsRtc(gl, res, vpDeep, new Float32Array([px, py, pz, 0.95, 0.98, 1.0, 0.98, 11.0]));
      }

      // Determine near pass boundary: focused body & any body within nearFarKm render at high-precision Pass 2!
      const nearNearKm = Math.max(0.04, Math.min(frame.altitudeKm * 0.015, frame.focusRadiusKm * 0.08));
      const nearFarKm = Math.max(frame.focusRadiusKm * 80, frame.distanceKm * 8);
      const isNearPassBody = (b: SolarBodyState, distToEyeKm: number): boolean => {
        if (b.id === frame.focusBodyId && frame.focusBodyId !== "sun") {
          return true;
        }
        return distToEyeKm > nearNearKm * 2 && distToEyeKm < nearFarKm * 0.75;
      };

      const spacecraftPoints: number[] = [];
      const nearBodies: { readonly state: SolarBodyState; readonly meta: SolarBodyMetadata | null; readonly worldPos: Vec3d; readonly distToEyeKm: number }[] = [];

      // 1e. Render all distant Solar System bodies in Pass 1
      for (const state of latestSnapshot) {
        const worldPos = worldPosById.get(state.id)!;
        const meta = metaById.get(state.id) ?? getSolarBodyMetadata(state.id);
        const rel = vec3Sub(worldPos, frame.eyeKm);
        const distToEyeKm = vec3Length(rel);
        const physR = getBodyPhysicalRadiusKm(state.id);
        const visR = computeAdaptiveBodyRadiusKm(state.id, physR, distToEyeKm, state.id === frame.focusBodyId);

        // Record clickable pick projection
        const proj = projectWorldKmToScreen(worldPos, frame, cssWidth, cssHeight);
        if (proj.visible) {
          const fPx = cssHeight / (2 * Math.tan(frame.fovYRad * 0.5));
          const radPx = Math.max(6, (visR / Math.max(1, proj.depthKm)) * fPx);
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
          const rgb = hexToRgbFloat(meta?.color ?? "#57d9ff");
          spacecraftPoints.push(rel.x, rel.y, rel.z, rgb[0], rgb[1], rgb[2], 0.96, 10.5);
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

        drawProceduralBody(gl, res, vpDeep, rel, visR, basis, sunDir, meta, styleId);
        if (state.id === "sun") {
          drawSunCorona(gl, res, vpDeep, rel, frame, visR);
        } else if (meta?.hasRings) {
          drawPlanetaryRings(gl, res, vpDeep, rel, visR, basis, sunDir, meta);
        }
      }

      if (spacecraftPoints.length > 0) {
        drawPointsRtc(gl, res, vpDeep, new Float32Array(spacecraftPoints));
      }

      // === PASS 2: NEAR HIGH-PRECISION STAGE (Clear Depth Only — SAME WebGL2 Frame!) ===
      if (nearBodies.length > 0) {
        gl.clear(gl.DEPTH_BUFFER_BIT);
        const vpNear = buildRtcViewProjectionMatrix(frame, nearNearKm, nearFarKm);

        // Sort far-to-near so translucent atmospheres & rings layer cleanly
        nearBodies.sort((a, b) => b.distToEyeKm - a.distToEyeKm);

        for (const item of nearBodies) {
          const { state, meta, worldPos, distToEyeKm } = item;
          const rel = vec3Sub(worldPos, frame.eyeKm);
          const physR = getBodyPhysicalRadiusKm(state.id);
          const visR = computeAdaptiveBodyRadiusKm(state.id, physR, distToEyeKm, state.id === frame.focusBodyId);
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

          // 2a. Base sunlit 3D sphere (with polygon offset when tiled surface renders so displaced DEM sits at exact radius + elev)
          const willDrawTiles = isTiledSurfaceBody(state.id) && distToEyeKm < visR * 45;
          if (willDrawTiles) {
            gl.enable(gl.POLYGON_OFFSET_FILL);
            gl.polygonOffset(2, 2);
          }
          drawProceduralBody(gl, res, vpNear, rel, visR, basis, sunDir, meta, styleId);
          if (willDrawTiles) {
            gl.disable(gl.POLYGON_OFFSET_FILL);
          }

          // 2b. Streaming WebGL2 Spherical Quadtree Tiles + DEM Terrain Displacement + Custom Raster Layers!
          if (willDrawTiles) {
            drawTiledPlanetarySurface(gl, res, vpNear, state.id, worldPos, rel, visR, basis, sunDir, frame);
          }

          // 2b-ii. Translucent Golden Painted Subsolar Exposure Trail directly on Earth's curved surface
          if (state.id === "earth" && subsolarPaintEnabled && subsolarTrail.length >= 2) {
            drawSubsolarPaintedTrail(gl, res, vpNear, rel, visR, basis, frame);
          }

          // 2c. Atmospheric Rayleigh Rim Halo
          if (state.id === "earth") {
            drawAtmosphereRim(gl, res, vpNear, rel, visR, sunDir, [0.28, 0.72, 1.0], 1.032, 0.72);
            // 2c-ii. 3D Translucent Golden Solar Spotlight Beam Cone extending ~3,500 km toward the Sun
            if (subsolarSpotlightEnabled) {
              drawSubsolarBeam(gl, res, vpNear, rel, visR, sunDir);
            }
          } else if (state.id === "mars") {
            drawAtmosphereRim(gl, res, vpNear, rel, visR, sunDir, [0.96, 0.56, 0.34], 1.026, 0.52);
          } else if (state.id === "venus" || state.id === "titan") {
            drawAtmosphereRim(gl, res, vpNear, rel, visR, sunDir, [0.96, 0.82, 0.52], 1.028, 0.45);
          }

          // 2d. 3D Sunlit Planetary Rings with analytic planet shadow (Saturn, Uranus)
          if (meta?.hasRings) {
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
            renderPlanetaryDataLayers(gl, res, vpNear, state.id, worldPos, basis, visR, frame, pickedFeatures);
          }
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
    hostContainer.dataset["focusBody"] = frame.focusBodyId;
    hostContainer.dataset["altitudeKm"] = frame.altitudeKm.toFixed(1);
    hostContainer.dataset["tilesLoaded"] = String(tileStats.loadedTotal);
    hostContainer.dataset["subsolar"] = subsolarSpotlightEnabled ? "on" : "off";
    hostContainer.dataset["subsolarPaint"] = subsolarPaintEnabled ? "on" : "off";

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

    // 1. Midpoint light-time (c) pill when viewing another body from space
    const focusBody = bodies.find((b) => b.body.id === frame.focusBodyId);
    if (
      focusBody &&
      focusBody.body.id !== "earth" &&
      frame.distanceKm > frame.focusRadiusKm * 5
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

    // 2. Solar System body labels (hide self label when zoomed close AND hide any distant body occluded behind the focused planet!)
    const focusRelFromEye = vec3Sub(frame.focusPosKm, frame.eyeKm);
    const focusDistFromEye = vec3Length(focusRelFromEye);
    const focusDirFromEye = vec3Normalize(focusRelFromEye);
    const focusOccludeRadiusKm = frame.focusRadiusKm * 1.02;

    for (const item of sorted) {
      if (labelIdx >= 18) break;
      const isSelfClose = item.body.id === frame.focusBodyId && frame.distanceKm < frame.focusRadiusKm * 8;
      if (isSelfClose) continue;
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

      const lx = item.screenX + Math.min(28, item.radiusPx) + 6;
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

  function computePinchDist(): number {
    const pts = [...activePointers.values()];
    if (pts.length < 2) return 0;
    return Math.hypot(pts[0]!.x - pts[1]!.x, pts[0]!.y - pts[1]!.y);
  }

  const onContextMenu = (ev: MouseEvent): void => {
    ev.preventDefault();
  };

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
    } else if (activePointers.size === 2) {
      lastPinchDist = computePinchDist();
      pointerMovedPx = 999;
    }
  };

  function raycastSphereAtRadiusLatLon(
    sx: number,
    sy: number,
    radiusKm: number,
  ): { readonly lonDeg: number; readonly latDeg: number; readonly tKm: number } | null {
    const rayDir = screenPixelToWorldRay(sx, sy, cssWidth, cssHeight, latestFrame);
    const oc = vec3Sub(latestFrame.eyeKm, latestFrame.focusPosKm);
    const b = vec3Dot(oc, rayDir);
    const c = vec3Dot(oc, oc) - radiusKm * radiusKm;
    const disc = b * b - c;
    if (disc < 0) return null;
    const t = -b - Math.sqrt(disc);
    if (t <= 0) return null;
    const hitWorld = vec3Add(latestFrame.eyeKm, vec3Scale(rayDir, t));
    const radialWorld = vec3Normalize(vec3Sub(hitWorld, latestFrame.focusPosKm));
    const local = worldToLocalDirection(radialWorld, latestFrame.focusBasis);
    const latDeg = Math.asin(Math.max(-1, Math.min(1, local.z))) * (180 / Math.PI);
    const lonDeg = Math.atan2(local.y, local.x) * (180 / Math.PI);
    return { lonDeg, latDeg, tKm: t };
  }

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

  function pickFabricFeatureAtScreen(sx: number, sy: number): FeatureSelectEvent | null {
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
      if (callbacks.onFeatureHover || latestFabricPicks.length > 0) {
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
        camera = {
          ...camera,
          bearingRad: camera.bearingRad - dx * 0.0055,
          tiltRad: clampTiltRad(camera.tiltRad - dy * 0.0055),
        };
      } else {
        // Scale angular pan speed cleanly to current altitude ratio so both street-level and Solar-System orbits feel effortless!
        const altRatio = Math.min(1, Math.max(0.0015, latestFrame.altitudeKm / Math.max(100, latestFrame.focusRadiusKm)));
        const degPerPx = 0.24 * Math.pow(altRatio, 0.72);
        const cosB = Math.cos(camera.bearingRad);
        const sinB = Math.sin(camera.bearingRad);
        const dLon = (-dx * cosB - dy * sinB) * degPerPx / Math.max(0.25, Math.cos(camera.latDeg * DEG2RAD));
        const dLat = (dy * cosB - dx * sinB) * degPerPx;
        camera = {
          ...camera,
          lonDeg: wrapLonDeg(camera.lonDeg + dLon),
          latDeg: clampLatDeg(camera.latDeg + dLat),
        };
      }
    } else if (activePointers.size === 2) {
      const nextDist = computePinchDist();
      if (lastPinchDist > 10 && nextDist > 10) {
        const ratio = lastPinchDist / nextDist;
        targetDistanceKm = clampCameraDistanceKm(camera.focusBodyId, targetDistanceKm * ratio);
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

  const onWheel = (ev: WheelEvent): void => {
    ev.preventDefault();
    activeFlight = null;
    // Continuous logarithmic zoom from 500 m altitude all the way out to 210 AU — ZERO hard walls!
    const clampedDelta = Math.max(-240, Math.min(240, ev.deltaY));
    const factor = Math.exp(clampedDelta * 0.0022);
    const focusR = latestFrame.focusRadiusKm;
    const altKm = Math.max(0.4, targetDistanceKm - focusR);

    // Near planetary surface: scale altitude logarithmically for buttery-smooth street <-> orbit zoom!
    if (camera.focusBodyId !== "sun" && targetDistanceKm < focusR * 4.5) {
      const nextAlt = altKm * factor;
      targetDistanceKm = clampCameraDistanceKm(camera.focusBodyId, focusR + nextAlt);
    } else {
      targetDistanceKm = clampCameraDistanceKm(camera.focusBodyId, targetDistanceKm * factor);
    }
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
    const nextState: TwinCameraState = {
      focusBodyId: bodyId,
      lonDeg: options?.lonDeg ?? defaults.lonDeg,
      latDeg: options?.latDeg ?? defaults.latDeg,
      distanceKm: clampCameraDistanceKm(bodyId, options?.distanceKm ?? getDefaultFocusDistanceKm(bodyId)),
      tiltRad: clampTiltRad(options?.tiltRad ?? defaults.tiltRad),
      bearingRad: options?.bearingRad ?? 0,
    };

    if (isTiledSurfaceBody(bodyId)) {
      gpu?.tileManager.warmBaseTiles(bodyId, basemapMode, utcImageryDate);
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
    flyToBody("sun", { distanceKm: 20 * AU_KM, lonDeg: -45, latDeg: 34, tiltRad: 0, instant });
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
    setBasemapMode: (mode) => {
      basemapMode = mode;
      gpu?.tileManager.warmBaseTiles("earth", basemapMode, utcImageryDate);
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
      };
    },
  };
}
