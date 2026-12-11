/**
 * Pure ES2022 map layout, basemap, arc, picking, and embed origin handshake helpers.
 * Zero DOM globals, zero teleop imports, zero WS/storage so both browser bundles and
 * Node test suites (globe/tests/client/*) import this module cleanly.
 */
import type { OverviewPlacement, ProjectedNode4D } from "../ports/epistemic-graph.js";
import { layoutDenseJurisdictionPillar } from "../slices/graph/layout.js";
import {
  computeNormalizedScreenAltitude,
  generateAntimeridianArcAndPick,
} from "../slices/map/projection-and-layer.js";

export interface GraphMetaEntry {
  readonly id: string;
  readonly title: string;
  readonly kind: string;
  readonly summary: string;
  readonly sourceUrl: string | null;
  readonly effectiveAt: string;
  readonly dependsOn: readonly string[];
  readonly leanProofIds?: readonly string[];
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

export type BasemapMode = "dark" | "light" | "satellite";

export const OPENFREEMAP_DARK_STYLE = "https://tiles.openfreemap.org/styles/dark";
export const OPENFREEMAP_LIGHT_STYLE = "https://tiles.openfreemap.org/styles/positron";

const STRICT_UTC_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function buildGibsTileUrl(utcDate: string): string {
  const safeDate = STRICT_UTC_DATE_RE.test(utcDate) ? utcDate : "2026-12-01";
  return `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_SNPP_CorrectedReflectance_TrueColor/default/${safeDate}/GoogleMapsCompatible_Level9/{z}/{y}/{x}.jpg`;
}

export function isOpaqueOriginValue(winOrigin: string | undefined, locOrigin: string | undefined): boolean {
  return winOrigin === "null" || locOrigin === "null";
}

/**
 * Resolves an exact allowlisted parent origin for pre-handshake embed messaging (PGB-004).
 * Never returns "*", "null", or an unallowlisted origin.
 */
export function resolveHandshakeReadyOrigin(
  allowedParentOrigins: readonly string[],
  referrer = "",
): string | null {
  const safeOrigins = allowedParentOrigins.filter(
    (origin) => typeof origin === "string" && origin.length > 0 && origin !== "*" && origin.toLowerCase() !== "null",
  );
  if (safeOrigins.length === 0) {
    return null;
  }
  if (referrer) {
    try {
      const refOrigin = new URL(referrer).origin;
      if (refOrigin !== "null" && safeOrigins.includes(refOrigin)) {
        return refOrigin;
      }
    } catch {
      return null;
    }
  }
  return safeOrigins.length === 1 ? safeOrigins[0]! : null;
}

export function unprojectReferenceScreen(
  screenX: number,
  screenY: number,
  zoom: number,
): { readonly lon: number; readonly lat: number } {
  const safeZoom = Number.isFinite(zoom) ? Math.max(0, Math.min(18, zoom)) : 0;
  const scale = 256 * Math.pow(2, safeZoom);
  let lon = (screenX / scale) * 360 - 180;
  lon = ((((lon + 180) % 360) + 360) % 360) - 180;
  const mercN = (0.5 - screenY / scale) * (2 * Math.PI);
  const rawLat = (2 * Math.atan(Math.exp(mercN)) - Math.PI / 2) * (180 / Math.PI);
  const lat = Math.max(-85, Math.min(85, rawLat));
  return {
    lon: Object.is(lon, -0) ? 0 : lon,
    lat: Object.is(lat, -0) ? 0 : lat,
  };
}

export interface LaidOutNodePosition {
  readonly id: string;
  readonly lon: number;
  readonly lat: number;
  readonly clusterCount: number;
  readonly altitudePx: number;
  readonly node: ProjectedNode4D | null;
}

export function computeLaidOutNodePositions(
  groundNodes: readonly ProjectedNode4D[],
  zoom: number,
): readonly LaidOutNodePosition[] {
  const safeZoom = Number.isFinite(zoom) ? Math.max(0, Math.min(18, zoom)) : 2.1;
  const placements: readonly OverviewPlacement[] = layoutDenseJurisdictionPillar(groundNodes, safeZoom);
  const byId = new Map<string, ProjectedNode4D>();
  for (const node of groundNodes) {
    byId.set(node.id, node);
  }
  const out: LaidOutNodePosition[] = [];
  for (const placement of placements) {
    const geo = unprojectReferenceScreen(placement.screenX, placement.screenY, safeZoom);
    const matched = byId.get(placement.id) ?? null;
    const zDepth = matched ? matched.z : 1;
    out.push({
      id: placement.id,
      lon: geo.lon,
      lat: geo.lat,
      clusterCount: placement.clusterCount,
      altitudePx: computeNormalizedScreenAltitude(zDepth, safeZoom),
      node: matched,
    });
  }
  return out;
}

export function buildEpistemicNodesGeoJson(
  groundNodes: readonly ProjectedNode4D[],
  metadata: Readonly<Record<string, GraphMetaEntry>>,
  zoom = 2.1,
): Record<string, unknown> {
  const laidOut = computeLaidOutNodePositions(groundNodes, zoom);
  const features = laidOut.map((item) => {
    const n = item.node;
    const meta = n && Object.hasOwn(metadata, n.id) ? metadata[n.id] : undefined;
    const isCluster = item.clusterCount > 1 || n === null;
    const zVal = n ? n.z : 1;
    const baseRadius = isCluster
      ? Math.min(18, 9 + Math.log2(Math.max(2, item.clusterCount)) * 2.2)
      : Math.min(14, 6 + zVal * 1.5 + Math.min(2.5, item.altitudePx / 120));
    return {
      type: "Feature",
      geometry: {
        type: "Point",
        coordinates: [item.lon, item.lat],
      },
      properties: {
        id: item.id,
        title: isCluster ? `Jurisdiction Cluster (${item.clusterCount} records)` : (meta?.title ?? item.id),
        kind: isCluster ? "cluster" : (meta?.kind ?? "reference"),
        jurisdiction: n?.jurisdiction ?? "INTL",
        z: zVal,
        altitudePx: Number(item.altitudePx.toFixed(2)),
        clusterCount: item.clusterCount,
        badge: isCluster ? "cluster" : (n?.badge ?? "reference"),
        color: isCluster ? "#38bdf8" : (n?.shaderColorHex ?? "#38bdf8"),
        radius: Number(baseRadius.toFixed(2)),
        city: n?.authorityHq?.city ?? "",
        body: n?.authorityHq?.body ?? "",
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
  const arcCheck = generateAntimeridianArcAndPick(lonA, lonB, []);
  let dLon = lonB - lonA;
  if (dLon > 180) {
    dLon -= 360;
  } else if (dLon < -180) {
    dLon += 360;
  }
  if (Math.abs(dLon) > arcCheck.maxDeltaLonDeg + 1e-6) {
    dLon = Math.sign(dLon) * arcCheck.maxDeltaLonDeg;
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
    const lift = Math.sin(Math.PI * t) * Math.min(4.5, Math.hypot(dLon, latB - latA) * 0.06);
    const lat = Math.max(-85, Math.min(85, latA + (latB - latA) * t + lift));
    pts.push({ lon, lat });
  }
  return pts;
}

export function buildEpistemicEdgesGeoJson(
  groundNodes: readonly ProjectedNode4D[],
  edges: readonly GraphEdgeEntry[],
  zoom = 2.1,
): Record<string, unknown> {
  const byId = new Map<string, { readonly lon: number; readonly lat: number }>();
  for (const pos of computeLaidOutNodePositions(groundNodes, zoom)) {
    if (pos.node) {
      byId.set(pos.node.id, { lon: pos.lon, lat: pos.lat });
    }
  }
  for (const n of groundNodes) {
    if (
      !byId.has(n.id) &&
      typeof n.x === "number" &&
      Number.isFinite(n.x) &&
      typeof n.y === "number" &&
      Number.isFinite(n.y)
    ) {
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

export function pickForegroundEpistemicFeatureId(
  features: readonly { readonly properties?: Record<string, unknown> | null }[] | undefined,
): string | null {
  if (!features || features.length === 0) {
    return null;
  }
  const candidates: { readonly id: string; readonly ndcZ: number }[] = [];
  for (const feat of features) {
    const props = feat.properties;
    const id = typeof props?.["id"] === "string" ? props["id"] : null;
    if (!id) {
      continue;
    }
    const z = typeof props?.["z"] === "number" && Number.isFinite(props["z"]) ? props["z"] : 0;
    const ndcZ = Math.max(-0.99, Math.min(0.99, 0.5 - z * 0.08));
    candidates.push({ id, ndcZ });
  }
  return generateAntimeridianArcAndPick(0, 0, candidates).pickedId;
}

export {
  buildCelestialGraphData,
  buildCelestialMapStyle,
  CELESTIAL_BODIES,
  CELESTIAL_IMAGERY_ORIGIN,
  CELESTIAL_SURFACE_LAYER_PREFIX,
  CELESTIAL_SURFACE_SOURCE_PREFIX,
  EARTH_BODY_SPEC,
  getCelestialBodySpec,
  getCelestialSurfaceLayerId,
  getCelestialSurfaceSourceId,
  isCelestialBodyId,
  isEarthOnlyTelemetryAllowed,
  MARS_BODY_SPEC,
  MARS_OPM_TILE_URL,
  MOON_BODY_SPEC,
  MOON_OPM_TILE_URL,
  type CelestialBodyId,
  type CelestialBodySpec,
} from "./celestial-bodies.js";
