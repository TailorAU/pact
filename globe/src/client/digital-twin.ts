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
  surfaceLatLonToWorldKm,
  vec3Add,
  vec3Dot,
  vec3Length,
  vec3Normalize,
  vec3Scale,
  vec3Sub,
  worldToLocalDirection,
  wrapLonDeg,
  type Basis3d,
  type TwinCameraFrame,
  type TwinCameraState,
  type TwinFlightState,
  type Vec3d,
} from "./digital-twin-math.js";
import {
  buildCelestialGraphData,
  computeLaidOutNodePositions,
  type BasemapMode,
  type GlobeGraphApiResponse,
  type GraphMetaEntry,
} from "./map-helpers.js";
import {
  formatLightTimeSeconds,
  resolveVisualParentId,
  type SolarSpaceWeatherSummaryLike,
} from "./solar-state.js";
import {
  buildPlanetaryTileFallbackUrl,
  buildPlanetaryTileUrl,
  getMaxTileZoom,
  isTiledSurfaceBody,
  resolveTileFallbackChain,
  selectVisibleQuadtreeTiles,
  tileCoordKey,
  type ResolvedTileTexture,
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
  readonly kind: "epistemic" | "flight" | "event" | "energy";
  readonly id: string;
  readonly title: string;
  readonly bodyId: TiledBodyId;
  readonly node?: ProjectedNode4D;
  readonly meta?: GraphMetaEntry;
  readonly subtitle?: string;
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
}

export interface DigitalTwinCallbacks {
  readonly onSelectBody: (body: SolarBodyState, meta: SolarBodyMetadata | null, userInitiated: boolean) => void;
  readonly onPickFeature: (feature: TwinPickedFeature) => void;
  readonly onTelemetryTick: (telemetry: DigitalTwinTelemetryState, snapshot: readonly SolarBodyState[]) => void;
  readonly onContextLost?: () => void;
  readonly onContextRestored?: () => void;
}

export interface DigitalTwinController {
  start(): void;
  pause(): void;
  dispose(): void;
  resize(): void;
  flyToBody(bodyId: string, options?: { readonly distanceKm?: number; readonly lonDeg?: number; readonly latDeg?: number; readonly tiltRad?: number; readonly durationMs?: number; readonly instant?: boolean }): void;
  flyToLatLon(bodyId: TiledBodyId, lonDeg: number, latDeg: number, altitudeKm?: number): void;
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
  setTeleopMarker(marker: { readonly lon: number; readonly lat: number; readonly visible: boolean }): void;
  getFocusBodyId(): string;
  getCameraState(): TwinCameraState;
  getLatestSnapshot(): readonly SolarBodyState[];
  getTileStats(): { readonly cachedCount: number; readonly inflightCount: number; readonly loadedTotal: number };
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

  fragColor = vec4(albedo * shade + rim, 1.0);
}`;

const TILE_PATCH_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aGridUv;
uniform mat4 uViewProj;
uniform vec3 uCenterRtc;
uniform float uRadiusKm;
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
  // Slight 0.06% lift above fallback sphere eliminates any z-fighting with polar base sphere
  vec3 posRtc = uCenterRtc + worldDir * (uRadiusKm * 1.0006);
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
out vec4 fragColor;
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
    fragColor = vec4(col, 1.0);
    return;
  }

  if (uBodyMode == 1) {
    // Earth Light Positron: crisp bright map + gentle solar shading
    float dayMix = smoothstep(-0.22, 0.28, ndotl);
    vec3 col = texel.rgb * (0.52 + 0.48 * dayMix);
    float fresnel = pow(1.0 - max(0.0, dot(n, v)), 3.6);
    col += vec3(0.28, 0.64, 0.98) * fresnel * 0.30;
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
  let teleopMarker: { readonly lon: number; readonly lat: number; readonly visible: boolean } = {
    lon: 153.0251,
    lat: -27.4698,
    visible: false,
  };

  let camera: TwinCameraState = { ...initialCamera };
  let targetDistanceKm = initialCamera.distanceKm;
  let activeFlight: TwinFlightState | null = null;
  let latestSnapshot: readonly SolarBodyState[] = computeSolarSystemSnapshot(new Date(simTimeMs));
  let latestFrame: TwinCameraFrame = computeTwinCameraFrame(camera, latestSnapshot, new Date(simTimeMs), cssWidth, cssHeight);
  let latestPickedBodies: readonly ProjectedBodyPick[] = [];
  let latestPickedFeatures: readonly ProjectedMarkerPick[] = [];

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
    atmoProg: WebGLProgram;
    ringProg: WebGLProgram;
    coronaProg: WebGLProgram;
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
    ringVao: WebGLVertexArrayObject;
    ringVbo: WebGLBuffer;
    ringVertexCount: number;
    coronaVao: WebGLVertexArrayObject;
    coronaVbo: WebGLBuffer;
    dynLineVao: WebGLVertexArrayObject;
    dynLineVbo: WebGLBuffer;
    dynPointVao: WebGLVertexArrayObject;
    dynPointVbo: WebGLBuffer;
    tileManager: PlanetaryTileManager;
  }

  let gpu: GpuResources | null = null;

  function disposeGpuResources(): void {
    if (!gpu || !gl) {
      gpu = null;
      return;
    }
    gpu.tileManager.dispose();
    const progs = [
      gpu.starProg,
      gpu.lineProg,
      gpu.pointProg,
      gpu.planetProg,
      gpu.tileProg,
      gpu.atmoProg,
      gpu.ringProg,
      gpu.coronaProg,
    ];
    for (const p of progs) {
      gl.deleteProgram(p);
    }
    const vaos = [
      gpu.starVao,
      gpu.sphereVao,
      gpu.patchVao,
      gpu.ringVao,
      gpu.coronaVao,
      gpu.dynLineVao,
      gpu.dynPointVao,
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
      gpu.ringVbo,
      gpu.coronaVbo,
      gpu.dynLineVbo,
      gpu.dynPointVbo,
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
    const atmoProg = linkProgram(gl, ATMO_VS, ATMO_FS);
    const ringProg = linkProgram(gl, RING_VS, RING_FS);
    const coronaProg = linkProgram(gl, CORONA_VS, CORONA_FS);
    if (!starProg || !lineProg || !pointProg || !planetProg || !tileProg || !atmoProg || !ringProg || !coronaProg) {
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

    gl.bindVertexArray(null);

    const tileManager = createPlanetaryTileManager(gl, () => {
      // Tile upload triggers crisp next frame seamlessly
    });
    // Pre-warm root z=1 tiles for Earth so diving straight down is instantaneous
    tileManager.warmBaseTiles("earth", basemapMode, utcImageryDate);

    return {
      starProg,
      lineProg,
      pointProg,
      planetProg,
      tileProg,
      atmoProg,
      ringProg,
      coronaProg,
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
      ringVao,
      ringVbo,
      ringVertexCount: ringGeom.vertexCount,
      coronaVao,
      coronaVbo,
      dynLineVao,
      dynLineVbo,
      dynPointVao,
      dynPointVbo,
      tileManager,
    };
  }

  gpu = initGpuResources();

  const onWebGlContextLost = (ev: Event): void => {
    ev.preventDefault();
    void recoverWebGlContextLoss(1, 0);
    gpu?.tileManager.dispose();
    gpu = null;
    callbacks.onContextLost?.();
  };
  const onWebGlContextRestored = (): void => {
    gpu = initGpuResources();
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
    g.uniform1f(g.getUniformLocation(res.planetProg, "uTime"), pulsePhase);

    g.bindVertexArray(res.sphereVao);
    g.drawElements(g.TRIANGLES, res.sphereIndexCount, g.UNSIGNED_SHORT, 0);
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

    g.useProgram(res.tileProg);
    g.uniformMatrix4fv(g.getUniformLocation(res.tileProg, "uViewProj"), false, vp);
    g.uniform3f(g.getUniformLocation(res.tileProg, "uCenterRtc"), centerRtc.x, centerRtc.y, centerRtc.z);
    g.uniform1f(g.getUniformLocation(res.tileProg, "uRadiusKm"), radiusKm);
    g.uniform3f(g.getUniformLocation(res.tileProg, "uEast0"), basis.east0.x, basis.east0.y, basis.east0.z);
    g.uniform3f(g.getUniformLocation(res.tileProg, "uEast90"), basis.east90.x, basis.east90.y, basis.east90.z);
    g.uniform3f(g.getUniformLocation(res.tileProg, "uPole"), basis.pole.x, basis.pole.y, basis.pole.z);
    g.uniform3f(g.getUniformLocation(res.tileProg, "uSunDir"), sunDir.x, sunDir.y, sunDir.z);
    g.uniform1i(g.getUniformLocation(res.tileProg, "uBodyMode"), bodyMode);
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
    } else if (Math.abs(targetDistanceKm - camera.distanceKm) > camera.distanceKm * 1e-4) {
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

    if (gl && gpu && !gl.isContextLost()) {
      const res = gpu;
      res.tileManager.beginFrame(frameSeq);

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

          // 2a. Base sunlit 3D sphere (seamless polar cap & zero-flash base under streaming tiles)
          drawProceduralBody(gl, res, vpNear, rel, visR, basis, sunDir, meta, styleId);

          // 2b. Streaming WebGL2 Spherical Quadtree Tiles for Earth, Moon, AND Mars!
          if (isTiledSurfaceBody(state.id) && distToEyeKm < visR * 45) {
            drawTiledPlanetarySurface(gl, res, vpNear, state.id, worldPos, rel, visR, basis, sunDir, frame);
          }

          // 2c. Atmospheric Rayleigh Rim Halo
          if (state.id === "earth") {
            drawAtmosphereRim(gl, res, vpNear, rel, visR, sunDir, [0.28, 0.72, 1.0], 1.032, 0.72);
          } else if (state.id === "mars") {
            drawAtmosphereRim(gl, res, vpNear, rel, visR, sunDir, [0.96, 0.56, 0.34], 1.026, 0.52);
          } else if (state.id === "venus" || state.id === "titan") {
            drawAtmosphereRim(gl, res, vpNear, rel, visR, sunDir, [0.96, 0.82, 0.52], 1.028, 0.45);
          }

          // 2d. 3D Sunlit Planetary Rings with analytic planet shadow (Saturn, Uranus)
          if (meta?.hasRings) {
            drawPlanetaryRings(gl, res, vpNear, rel, visR, basis, sunDir, meta);
          }

          // 2e. Live 3D Data Layers on Earth / Moon / Mars when in planetary vicinity
          if (isTiledSurfaceBody(state.id) && state.id === frame.focusBodyId && distToEyeKm < visR * 20) {
            renderPlanetaryDataLayers(gl, res, vpNear, state.id, worldPos, basis, visR, frame, pickedFeatures);
          }
        }
      }
    }

    latestPickedBodies = pickedBodies;
    latestPickedFeatures = pickedFeatures;

    // --- Crisp Non-Overlapping Projected 2D Labels (DOM overlay, zero extra <canvas>) ---
    updateProjectedLabels(pickedBodies, frame, earthPosKm, worldPosById);

    // Expose clean diagnostic data attributes on viewport container
    const scaleReadout = formatContinuousScaleReadout(frame.distanceKm, frame.focusRadiusKm, frame.focusBodyId);
    const tileStats = gpu?.tileManager.getStats() ?? { cachedCount: 0, inflightCount: 0, loadedTotal: 0 };
    hostContainer.dataset["focusBody"] = frame.focusBodyId;
    hostContainer.dataset["altitudeKm"] = frame.altitudeKm.toFixed(1);
    hostContainer.dataset["tilesLoaded"] = String(tileStats.loadedTotal);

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

  const onPointerMove = (ev: PointerEvent): void => {
    if (!activePointers.has(ev.pointerId)) return;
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

    // 1. Check 3D surface markers / flights / events / epistemic orbs first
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
      readonly durationMs?: number;
      readonly instant?: boolean;
    },
  ): void {
    const found = latestSnapshot.find((b) => b.id === bodyId);
    if (!found) return;
    const defaults = defaultLonLatForBody(bodyId);
    const nextState: TwinCameraState = {
      focusBodyId: bodyId,
      lonDeg: options?.lonDeg ?? defaults.lonDeg,
      latDeg: options?.latDeg ?? defaults.latDeg,
      distanceKm: clampCameraDistanceKm(bodyId, options?.distanceKm ?? getDefaultFocusDistanceKm(bodyId)),
      tiltRad: clampTiltRad(options?.tiltRad ?? defaults.tiltRad),
      bearingRad: 0,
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
    callbacks.onSelectBody(found, metaById.get(found.id) ?? getSolarBodyMetadata(found.id), true);
  }

  function flyToLatLon(bodyId: TiledBodyId, lonDeg: number, latDeg: number, altitudeKm?: number): void {
    const r = getBodyPhysicalRadiusKm(bodyId);
    const alt = altitudeKm ?? Math.max(800, r * 0.75);
    flyToBody(bodyId, { lonDeg, latDeg, distanceKm: r + alt, tiltRad: 0.25, durationMs: 900 });
  }

  function flyToOverview(instant = false): void {
    flyToBody("sun", { distanceKm: 20 * AU_KM, lonDeg: -45, latDeg: 34, tiltRad: 0, instant });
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
    setTeleopMarker: (marker) => {
      teleopMarker = marker;
    },
    getFocusBodyId: () => camera.focusBodyId,
    getCameraState: () => camera,
    getLatestSnapshot: () => latestSnapshot,
    getTileStats: () => gpu?.tileManager.getStats() ?? { cachedCount: 0, inflightCount: 0, loadedTotal: 0 },
  };
}
