/**
 * Read-only shared MapLibre GL 3D/2D & 4D epistemic GeoJSON layer helpers.
 * Strictly zero teleop, zero WS sockets, zero browser storage/cookies so /globe/embed
 * can import this module cleanly without widening its security boundary.
 */
import type { ProjectedNode4D } from "../ports/epistemic-graph.js";

export interface GraphMetaEntry {
  readonly id: string;
  readonly title: string;
  readonly kind: string;
  readonly summary: string;
  readonly sourceUrl: string | null;
  readonly effectiveAt: string;
  readonly dependsOn: readonly string[];
}

export interface GraphEdgeEntry {
  readonly from: string;
  readonly to: string;
  readonly dashed: boolean;
}

export interface GlobeGraphApiResponse {
  readonly mode: string;
  readonly fetchedAt: string;
  readonly terminology: { readonly surfaceName: string; readonly layers: readonly string[] };
  readonly snapshot: {
    readonly groundNodes: readonly ProjectedNode4D[];
    readonly universalAxioms: readonly ProjectedNode4D[];
    readonly visibleNodeCount: number;
    readonly visibleEdgeCount: number;
  };
  readonly edges: readonly GraphEdgeEntry[];
  readonly metadata: Readonly<Record<string, GraphMetaEntry>>;
}

export const OPENFREEMAP_DARK_STYLE = "https://tiles.openfreemap.org/styles/dark";
export const GIBS_SOURCE_ID = "pact-gibs-satellite";
export const GIBS_LAYER_ID = "pact-gibs-satellite-layer";
export const EPISTEMIC_NODES_SOURCE_ID = "pact-4d-nodes";
export const EPISTEMIC_EDGES_SOURCE_ID = "pact-4d-edges";
export const FLIGHTS_SOURCE_ID = "pact-live-flights";
export const EARTH_SOURCE_ID = "pact-live-earth";
export const SATELLITES_SOURCE_ID = "pact-ref-satellites";

const STRICT_UTC_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function buildGibsTileUrl(utcDate: string): string {
  const safeDate = STRICT_UTC_DATE_RE.test(utcDate) ? utcDate : "2026-12-01";
  return `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_SNPP_CorrectedReflectance_TrueColor/default/${safeDate}/GoogleMapsCompatible_Level9/{z}/{y}/{x}.jpg`;
}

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

export function buildEpistemicNodesGeoJson(
  groundNodes: readonly ProjectedNode4D[],
  metadata: Readonly<Record<string, GraphMetaEntry>>,
): Record<string, unknown> {
  const features = groundNodes
    .filter((n) => typeof n.x === "number" && Number.isFinite(n.x) && typeof n.y === "number" && Number.isFinite(n.y))
    .map((n) => {
      const meta = Object.hasOwn(metadata, n.id) ? metadata[n.id] : undefined;
      return {
        type: "Feature",
        geometry: {
          type: "Point",
          coordinates: [n.x, n.y],
        },
        properties: {
          id: n.id,
          title: meta?.title ?? n.id,
          kind: meta?.kind ?? "reference",
          jurisdiction: n.jurisdiction ?? "INTL",
          z: n.z,
          badge: n.badge,
          color: n.shaderColorHex,
          radius: Math.min(14, 6 + n.z * 1.8),
          city: n.authorityHq?.city ?? "",
          body: n.authorityHq?.body ?? "",
        },
      };
    });
  return { type: "FeatureCollection", features };
}

function shortestPathArcPoints(
  lonA: number,
  latA: number,
  lonB: number,
  latB: number,
  steps = 24,
): readonly { readonly lon: number; readonly lat: number }[] {
  let dLon = lonB - lonA;
  if (dLon > 180) {
    dLon -= 360;
  } else if (dLon < -180) {
    dLon += 360;
  }
  const pts: { readonly lon: number; readonly lat: number }[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    let lon = lonA + dLon * t;
    if (lon > 180) {
      lon -= 360;
    } else if (lon < -180) {
      lon += 360;
    }
    const lat = latA + (latB - latA) * t;
    pts.push({ lon, lat });
  }
  return pts;
}

export function buildEpistemicEdgesGeoJson(
  groundNodes: readonly ProjectedNode4D[],
  edges: readonly GraphEdgeEntry[],
): Record<string, unknown> {
  const byId = new Map<string, { readonly lon: number; readonly lat: number }>();
  for (const n of groundNodes) {
    if (typeof n.x === "number" && Number.isFinite(n.x) && typeof n.y === "number" && Number.isFinite(n.y)) {
      byId.set(n.id, { lon: n.x, lat: n.y });
    }
  }
  const features: Record<string, unknown>[] = [];
  for (const edge of edges) {
    const a = byId.get(edge.from);
    const b = byId.get(edge.to);
    if (!a || !b) {
      continue;
    }
    const arcPoints = shortestPathArcPoints(a.lon, a.lat, b.lon, b.lat, 24);
    // Split segments crossing the antimeridian so MapLibre draws clean wrapped great circles.
    const segments: [number, number][][] = [];
    let current: [number, number][] = [];
    for (let i = 0; i < arcPoints.length; i += 1) {
      const pt = arcPoints[i]!;
      const prev = current.length > 0 ? current[current.length - 1]! : null;
      if (prev && Math.abs(pt.lon - prev[0]) > 180) {
        if (current.length >= 2) {
          segments.push(current);
        }
        current = [[pt.lon, pt.lat]];
      } else {
        current.push([pt.lon, pt.lat]);
      }
    }
    if (current.length >= 2) {
      segments.push(current);
    }
    for (const coords of segments) {
      features.push({
        type: "Feature",
        geometry: { type: "LineString", coordinates: coords },
        properties: { from: edge.from, to: edge.to, dashed: edge.dashed },
      });
    }
  }
  return { type: "FeatureCollection", features };
}

export function installPactDataLayers(
  map: MapLibreMapInstance,
  satelliteEnabled: boolean,
  satelliteDateUtc: string,
): void {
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

export function setMapProjectionSafe(map: MapLibreMapInstance, mode: "globe" | "mercator"): void {
  try {
    map.setProjection({ type: mode });
  } catch {
    // Graceful fallback if renderer lacks globe projection support.
  }
}
