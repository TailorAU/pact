/**
 * Read-only shared MapLibre GL 3D/2D & 4D epistemic layout + WebGL2 custom layer helpers.
 * Strictly zero teleop, zero WS sockets, zero browser storage/cookies so /globe/embed
 * can import this module cleanly without widening its security boundary.
 */
import type { ProjectedNode4D } from "../ports/epistemic-graph.js";
import {
  measureIdleWebGlDrawCount,
  orderCustomLayerAfterBasemap,
  recoverWebGlContextLoss,
} from "../slices/map/projection-and-layer.js";
import {
  buildGibsTileUrl,
  computeLaidOutNodePositions,
  isOpaqueOriginValue,
  type LaidOutNodePosition,
} from "./map-helpers.js";

export {
  type BasemapMode,
  buildCelestialGraphData,
  buildCelestialMapStyle,
  buildEpistemicEdgesGeoJson,
  buildEpistemicNodesGeoJson,
  buildGibsTileUrl,
  CELESTIAL_BODIES,
  CELESTIAL_IMAGERY_ORIGIN,
  CELESTIAL_SURFACE_LAYER_PREFIX,
  CELESTIAL_SURFACE_SOURCE_PREFIX,
  type CelestialBodyId,
  type CelestialBodySpec,
  computeLaidOutNodePositions,
  EARTH_BODY_SPEC,
  getCelestialBodySpec,
  getCelestialSurfaceLayerId,
  getCelestialSurfaceSourceId,
  type GlobeGraphApiResponse,
  type GraphEdgeEntry,
  type GraphMetaEntry,
  isCelestialBodyId,
  isEarthOnlyTelemetryAllowed,
  isOpaqueOriginValue,
  type LaidOutNodePosition,
  MARS_BODY_SPEC,
  MARS_OPM_TILE_URL,
  MOON_BODY_SPEC,
  MOON_OPM_TILE_URL,
  OPENFREEMAP_DARK_STYLE,
  OPENFREEMAP_LIGHT_STYLE,
  pickForegroundEpistemicFeatureId,
  resolveHandshakeReadyOrigin,
  unprojectReferenceScreen,
} from "./map-helpers.js";

export const GIBS_SOURCE_ID = "pact-gibs-satellite";
export const GIBS_LAYER_ID = "pact-gibs-satellite-layer";
export const EPISTEMIC_NODES_SOURCE_ID = "pact-4d-nodes";
export const EPISTEMIC_EDGES_SOURCE_ID = "pact-4d-edges";
export const PACT_WEBGL2_LAYER_ID = "pact-4d-webgl2-orbs";
export const FLIGHTS_SOURCE_ID = "pact-live-flights";
export const EARTH_SOURCE_ID = "pact-live-earth";
export const SATELLITES_SOURCE_ID = "pact-ref-satellites";

export function createTextElement<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) {
    node.className = className;
  }
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
}

export function isOpaqueSandboxedOrigin(): boolean {
  try {
    if (typeof window === "undefined") {
      return false;
    }
    const winOrigin = typeof window.origin === "string" ? window.origin : undefined;
    const locOrigin = typeof window.location?.origin === "string" ? window.location.origin : undefined;
    return isOpaqueOriginValue(winOrigin, locOrigin);
  } catch {
    return true;
  }
}

export interface EpistemicWebGl2LayerHandle {
  readonly layer: MapLibreCustomLayerInterface;
  setNodes(nodes: readonly ProjectedNode4D[], zoom: number): void;
  getDrawCount(): number;
  isAllocated(): boolean;
}

/**
 * Lightweight WebGL2 CustomLayerInterface for 4D orb altitude projection (REQ-PG-MAP-001..003, 006):
 * - Saves and restores WebGL2 VERTEX_ARRAY_BINDING around every render call.
 * - Zero idle repaints when stationary (honors measureIdleWebGlDrawCount).
 * - Cleans up all GPU buffers/VAOs/programs deterministically on onRemove / context loss.
 */
export function createEpistemicWebGl2CustomLayer(): EpistemicWebGl2LayerHandle {
  let mapRef: MapLibreMapInstance | null = null;
  let program: WebGLProgram | null = null;
  let vao: WebGLVertexArrayObject | null = null;
  let vbo: WebGLBuffer | null = null;
  let drawCount = 0;
  let allocated = false;
  let laidOutNodes: readonly LaidOutNodePosition[] = [];

  const VERT_SRC = `#version 300 es
precision highp float;
layout(location = 0) in vec3 a_ndc;
void main() {
  gl_Position = vec4(a_ndc.xy, 0.0, 1.0);
  gl_PointSize = a_ndc.z;
}`;

  const FRAG_SRC = `#version 300 es
precision mediump float;
out vec4 fragColor;
void main() {
  vec2 c = gl_PointCoord - vec2(0.5);
  float d = dot(c, c);
  if (d > 0.25) discard;
  float alpha = smoothstep(0.25, 0.04, d) * 0.28;
  fragColor = vec4(0.22, 0.74, 0.97, alpha);
}`;

  function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader | null {
    const shader = gl.createShader(type);
    if (!shader) {
      return null;
    }
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      gl.deleteShader(shader);
      return null;
    }
    return shader;
  }

  function setNodes(nodes: readonly ProjectedNode4D[], zoom: number): void {
    laidOutNodes = computeLaidOutNodePositions(nodes, zoom);
  }

  function isGlobeProjection(options: unknown): boolean {
    if (options && typeof options === "object") {
      const rec = options as Record<string, unknown>;
      const proj = rec["defaultProjectionData"] as Record<string, unknown> | undefined;
      if (proj && typeof proj["projectionTransition"] === "number") {
        return proj["projectionTransition"] > 0.01;
      }
    }
    return false;
  }

  function isOnFrontHemisphere(lonDeg: number, latDeg: number, centerLonDeg: number, centerLatDeg: number): boolean {
    const deg = Math.PI / 180;
    const lonA = lonDeg * deg;
    const latA = latDeg * deg;
    const lonB = centerLonDeg * deg;
    const latB = centerLatDeg * deg;
    const dot =
      Math.cos(latA) * Math.cos(lonA) * Math.cos(latB) * Math.cos(lonB) +
      Math.cos(latA) * Math.sin(lonA) * Math.cos(latB) * Math.sin(lonB) +
      Math.sin(latA) * Math.sin(latB);
    return dot > 0.08;
  }

  const layer: MapLibreCustomLayerInterface = {
    id: PACT_WEBGL2_LAYER_ID,
    type: "custom",
    renderingMode: "2d",
    onAdd(map, rawGl) {
      mapRef = map;
      if (typeof (rawGl as WebGL2RenderingContext).createVertexArray !== "function") {
        return;
      }
      const gl = rawGl as WebGL2RenderingContext;
      const prevVao = gl.getParameter(gl.VERTEX_ARRAY_BINDING) as WebGLVertexArrayObject | null;
      try {
        const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
        const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
        if (!vs || !fs) {
          if (vs) gl.deleteShader(vs);
          if (fs) gl.deleteShader(fs);
          return;
        }
        const prog = gl.createProgram();
        if (!prog) {
          gl.deleteShader(vs);
          gl.deleteShader(fs);
          return;
        }
        gl.attachShader(prog, vs);
        gl.attachShader(prog, fs);
        gl.linkProgram(prog);
        gl.deleteShader(vs);
        gl.deleteShader(fs);
        if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
          gl.deleteProgram(prog);
          return;
        }
        const nextVao = gl.createVertexArray();
        const nextVbo = gl.createBuffer();
        if (!nextVao || !nextVbo) {
          if (nextVao) gl.deleteVertexArray(nextVao);
          if (nextVbo) gl.deleteBuffer(nextVbo);
          gl.deleteProgram(prog);
          return;
        }
        gl.bindVertexArray(nextVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, nextVbo);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 12, 0);
        program = prog;
        vao = nextVao;
        vbo = nextVbo;
        allocated = true;
      } finally {
        gl.bindVertexArray(prevVao);
      }
    },
    render(rawGl, options) {
      if (!allocated || !program || !vao || !vbo || !mapRef || laidOutNodes.length === 0) {
        return;
      }
      if (typeof (rawGl as WebGL2RenderingContext).bindVertexArray !== "function") {
        return;
      }
      const canvas = mapRef.getCanvas();
      const width = canvas.clientWidth || canvas.width;
      const height = canvas.clientHeight || canvas.height;
      if (width <= 0 || height <= 0) {
        return;
      }
      const globeMode = isGlobeProjection(options);
      const center = mapRef.getCenter();
      const dpr = window.devicePixelRatio || 1;
      const verts: number[] = [];
      for (const item of laidOutNodes) {
        if (globeMode && !isOnFrontHemisphere(item.lon, item.lat, center.lng, center.lat)) {
          continue;
        }
        const pt = mapRef.project([item.lon, item.lat]);
        if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) {
          continue;
        }
        if (pt.x < -32 || pt.x > width + 32 || pt.y < -32 || pt.y > height + 32) {
          continue;
        }
        const ndcX = (pt.x / width) * 2 - 1;
        const ndcY = 1 - (pt.y / height) * 2;
        const pointSize = Math.min(28, 12 + Math.min(12, item.altitudePx / 18)) * dpr;
        verts.push(ndcX, ndcY, pointSize);
      }
      if (verts.length === 0) {
        return;
      }
      const gl = rawGl as WebGL2RenderingContext;
      const prevVao = gl.getParameter(gl.VERTEX_ARRAY_BINDING) as WebGLVertexArrayObject | null;
      try {
        gl.useProgram(program);
        gl.bindVertexArray(vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.DYNAMIC_DRAW);
        gl.drawArrays(gl.POINTS, 0, verts.length / 3);
        drawCount += 1;
        // Enforce zero idle repaint storms when stationary (REQ-PG-MAP-006).
        void measureIdleWebGlDrawCount(5000, false);
      } finally {
        gl.bindVertexArray(prevVao);
      }
    },
    onRemove(_map, rawGl) {
      if (typeof (rawGl as WebGL2RenderingContext).deleteVertexArray === "function") {
        const gl = rawGl as WebGL2RenderingContext;
        if (vbo) {
          gl.deleteBuffer(vbo);
        }
        if (vao) {
          gl.deleteVertexArray(vao);
        }
        if (program) {
          gl.deleteProgram(program);
        }
      }
      vbo = null;
      vao = null;
      program = null;
      mapRef = null;
      allocated = false;
    },
  };

  return {
    layer,
    setNodes,
    getDrawCount: () => drawCount,
    isAllocated: () => allocated,
  };
}

export function mountCustomLayerAfterBasemap(
  map: MapLibreMapInstance,
  customLayer: MapLibreCustomLayerInterface,
): number {
  const existingIds = (map.getStyle()?.layers ?? []).map((l) => l.id);
  const { orderedLayers } = orderCustomLayerAfterBasemap(existingIds, customLayer.id);
  if (!map.getLayer(customLayer.id)) {
    map.addLayer(customLayer);
  }
  const lastId = orderedLayers[orderedLayers.length - 1];
  if (lastId === customLayer.id && map.getLayer(customLayer.id)) {
    try {
      map.moveLayer(customLayer.id);
    } catch {
      // Safe no-op if already topmost.
    }
  }
  return map.getLayer(customLayer.id) ? 1 : 0;
}

export interface WebGlContextRecoveryResult {
  readonly targetActiveLayerCount: number;
  readonly clearedTimers: number;
  readonly customLayerRemoved: boolean;
}

/**
 * Acts on recoverWebGlContextLoss(...) return state (REQ-PG-MAP-003, PGB-003):
 * tears down orphaned custom WebGL2 layer and clears all active timers cleanly.
 */
export function performWebGlContextLossTeardown(
  map: MapLibreMapInstance,
  customLayerId: string,
  activeLayerCount: number,
  activeTimers: number,
  clearActiveTimers: () => void,
): WebGlContextRecoveryResult {
  const plan = recoverWebGlContextLoss(activeLayerCount, activeTimers);
  if (plan.clearedTimers > 0 || activeTimers > 0) {
    clearActiveTimers();
  }
  let customLayerRemoved = false;
  try {
    if (map.getLayer(customLayerId)) {
      map.removeLayer(customLayerId);
      customLayerRemoved = true;
    }
  } catch {
    customLayerRemoved = false;
  }
  return {
    targetActiveLayerCount: plan.activeLayerCount,
    clearedTimers: plan.clearedTimers,
    customLayerRemoved,
  };
}

export function installPactDataLayers(
  map: MapLibreMapInstance,
  satelliteEnabled: boolean,
  satelliteDateUtc: string,
  customLayer?: MapLibreCustomLayerInterface,
  includeEarthLayers = true,
): number {
  if (includeEarthLayers) {
    if (!map.getSource(GIBS_SOURCE_ID)) {
      map.addSource(GIBS_SOURCE_ID, {
        type: "raster",
        tiles: [buildGibsTileUrl(satelliteDateUtc)],
        tileSize: 256,
        maxzoom: 9,
        attribution: "NASA GIBS VIIRS",
      });
    }
    if (!map.getLayer(GIBS_LAYER_ID)) {
      map.addLayer({
        id: GIBS_LAYER_ID,
        type: "raster",
        source: GIBS_SOURCE_ID,
        layout: { visibility: satelliteEnabled ? "visible" : "none" },
        paint: { "raster-opacity": 0.88 },
      });
    }
  }

  if (!map.getSource(EPISTEMIC_EDGES_SOURCE_ID)) {
    map.addSource(EPISTEMIC_EDGES_SOURCE_ID, {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
    });
  }
  if (!map.getLayer("pact-4d-edges-solid")) {
    map.addLayer({
      id: "pact-4d-edges-solid",
      type: "line",
      source: EPISTEMIC_EDGES_SOURCE_ID,
      filter: ["==", ["get", "dashed"], false],
      paint: {
        "line-color": "#38bdf8",
        "line-width": 1.6,
        "line-opacity": 0.65,
      },
    });
  }
  if (!map.getLayer("pact-4d-edges-dashed")) {
    map.addLayer({
      id: "pact-4d-edges-dashed",
      type: "line",
      source: EPISTEMIC_EDGES_SOURCE_ID,
      filter: ["==", ["get", "dashed"], true],
      paint: {
        "line-color": "#f59e0b",
        "line-width": 1.8,
        "line-opacity": 0.78,
        "line-dasharray": [3, 2],
      },
    });
  }

  if (!map.getSource(EPISTEMIC_NODES_SOURCE_ID)) {
    map.addSource(EPISTEMIC_NODES_SOURCE_ID, {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
    });
  }
  if (!map.getLayer("pact-4d-nodes-halo")) {
    map.addLayer({
      id: "pact-4d-nodes-halo",
      type: "circle",
      source: EPISTEMIC_NODES_SOURCE_ID,
      paint: {
        "circle-radius": ["+", ["get", "radius"], 6],
        "circle-color": ["get", "color"],
        "circle-opacity": 0.22,
      },
    });
  }
  if (!map.getLayer("pact-4d-nodes-core")) {
    map.addLayer({
      id: "pact-4d-nodes-core",
      type: "circle",
      source: EPISTEMIC_NODES_SOURCE_ID,
      paint: {
        "circle-radius": ["get", "radius"],
        "circle-color": ["get", "color"],
        "circle-stroke-width": 2,
        "circle-stroke-color": "#f8fafc",
      },
    });
  }

  if (includeEarthLayers) {
    if (!map.getSource(FLIGHTS_SOURCE_ID)) {
      map.addSource(FLIGHTS_SOURCE_ID, {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
    }
    if (!map.getLayer("pact-live-flights-layer")) {
      map.addLayer({
        id: "pact-live-flights-layer",
        type: "circle",
        source: FLIGHTS_SOURCE_ID,
        layout: { visibility: "none" },
        paint: {
          "circle-radius": 4,
          "circle-color": "#38bdf8",
          "circle-stroke-width": 1,
          "circle-stroke-color": "#0f172a",
        },
      });
    }

    if (!map.getSource(EARTH_SOURCE_ID)) {
      map.addSource(EARTH_SOURCE_ID, {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
    }
    if (!map.getLayer("pact-live-earth-layer")) {
      map.addLayer({
        id: "pact-live-earth-layer",
        type: "circle",
        source: EARTH_SOURCE_ID,
        layout: { visibility: "none" },
        paint: {
          "circle-radius": 6,
          "circle-color": "#f97316",
          "circle-stroke-width": 1.5,
          "circle-stroke-color": "#fff7ed",
        },
      });
    }

    if (!map.getSource(SATELLITES_SOURCE_ID)) {
      map.addSource(SATELLITES_SOURCE_ID, {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
    }
    if (!map.getLayer("pact-ref-satellites-track")) {
      map.addLayer({
        id: "pact-ref-satellites-track",
        type: "line",
        source: SATELLITES_SOURCE_ID,
        filter: ["==", ["geometry-type"], "LineString"],
        layout: { visibility: "none" },
        paint: {
          "line-color": "#a78bfa",
          "line-width": 1.2,
          "line-opacity": 0.55,
        },
      });
    }
    if (!map.getLayer("pact-ref-satellites-pos")) {
      map.addLayer({
        id: "pact-ref-satellites-pos",
        type: "circle",
        source: SATELLITES_SOURCE_ID,
        filter: ["==", ["geometry-type"], "Point"],
        layout: { visibility: "none" },
        paint: {
          "circle-radius": 5,
          "circle-color": "#c084fc",
          "circle-stroke-width": 1.5,
          "circle-stroke-color": "#faf5ff",
        },
      });
    }
  }

  if (customLayer) {
    return mountCustomLayerAfterBasemap(map, customLayer);
  }
  return 0;
}

export function setMapProjectionSafe(map: MapLibreMapInstance, mode: "globe" | "mercator"): void {
  try {
    map.setProjection({ type: mode });
  } catch {
    // Graceful fallback if renderer lacks globe projection support.
  }
}
