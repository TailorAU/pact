import type {
  EpistemicGraphFilter,
  EpistemicGraphSnapshot,
  OverviewPlacement,
  ProjectedNode4D,
} from "../../ports/epistemic-graph.js";

const TIMELINE_MIN_MS = Date.UTC(1850, 0, 1);
const TIMELINE_MAX_MS = Date.UTC(2030, 0, 1);
const GOLDEN_ANGLE_RAD = Math.PI * (3 - Math.sqrt(5));
const OVERVIEW_ZOOM_THRESHOLD = 6;
const DENSE_PILLAR_THRESHOLD = 12;
const MIN_SCREEN_SPACING_PX = 8; // >= 6 px guaranteed center-to-center spacing (REQ-PG-GRAPH-006)
const COLLISION_MIN_DIST_PX = 6.05;

function hasFiniteGroundCoords(node: ProjectedNode4D): boolean {
  return (
    !node.placeless &&
    typeof node.x === "number" &&
    Number.isFinite(node.x) &&
    typeof node.y === "number" &&
    Number.isFinite(node.y)
  );
}

export function partitionGroundAndUniversalAxioms(nodes: readonly ProjectedNode4D[]): {
  readonly ground: readonly ProjectedNode4D[];
  readonly universalAxioms: readonly ProjectedNode4D[];
} {
  const ground: ProjectedNode4D[] = [];
  const universalAxioms: ProjectedNode4D[] = [];

  for (const node of nodes) {
    if (hasFiniteGroundCoords(node)) {
      ground.push(node);
    } else {
      universalAxioms.push(node);
    }
  }

  return { ground, universalAxioms };
}

export function filterEpistemicSnapshot(
  nodes: readonly ProjectedNode4D[],
  edges: readonly { readonly from: string; readonly to: string }[],
  filter: EpistemicGraphFilter,
): EpistemicGraphSnapshot {
  if (Number.isNaN(filter.maxEffectiveTimestampMs)) {
    return { groundNodes: [], universalAxioms: [], visibleNodeCount: 0, visibleEdgeCount: 0 };
  }

  const targetJurisdiction = filter.jurisdiction?.trim().toUpperCase();
  const visibleNodes = nodes.filter((node) => {
    if (!Number.isFinite(node.effectiveTimestampMs) || node.effectiveTimestampMs > filter.maxEffectiveTimestampMs) {
      return false;
    }
    if (targetJurisdiction && targetJurisdiction !== "ALL") {
      if ((node.jurisdiction ?? "").trim().toUpperCase() !== targetJurisdiction) {
        return false;
      }
    }
    return true;
  });

  const visibleIds = new Set(visibleNodes.map((n) => n.id));
  let visibleEdgeCount = 0;
  for (const edge of edges) {
    if (visibleIds.has(edge.from) && visibleIds.has(edge.to)) {
      visibleEdgeCount += 1;
    }
  }

  const { ground, universalAxioms } = partitionGroundAndUniversalAxioms(visibleNodes);
  return {
    groundNodes: ground,
    universalAxioms,
    visibleNodeCount: visibleNodes.length,
    visibleEdgeCount,
  };
}

/**
 * Computes effective time cutoff T from normalized scrubber position [0..1] (REQ-PG-GRAPH-005).
 * Clicking Live (resetLive=true) or dragging to the rightmost sentinel (>= 1) restores
 * Number.POSITIVE_INFINITY ("Live (All T)"). Values <= 0 (including -Infinity) clamp to earliest history.
 */
export function computeTimeScrubberCutoff(sliderPosition: number, resetLive: boolean): number {
  if (resetLive || Number.isNaN(sliderPosition) || sliderPosition >= 1) {
    return Number.POSITIVE_INFINITY;
  }
  if (sliderPosition <= 0) {
    return TIMELINE_MIN_MS;
  }
  return Math.round(TIMELINE_MIN_MS + sliderPosition * (TIMELINE_MAX_MS - TIMELINE_MIN_MS));
}

function projectToReferenceScreen(lon: number, lat: number, zoom: number): { x: number; y: number } {
  const safeZoom = Number.isFinite(zoom) ? Math.max(0, Math.min(18, zoom)) : 0;
  const scale = 256 * Math.pow(2, safeZoom);
  const x = ((lon + 180) / 360) * scale;
  const clampedLat = Math.max(-85, Math.min(85, lat));
  const latRad = (clampedLat * Math.PI) / 180;
  const mercN = Math.log(Math.tan(Math.PI / 4 + latRad / 2));
  const y = (0.5 - mercN / (2 * Math.PI)) * scale;
  return { x, y };
}

/**
 * Computes readable screen-space orb/cluster placements for dense co-located jurisdiction pillars
 * (REQ-PG-GRAPH-006):
 * - Deterministic sorting by bucket key and node ID.
 * - At zoom <= 6 with > 12 co-located nodes, clusters into selectable summary pillars conserving total count.
 * - At zoom > 6 (or <= 12 nodes), expands individual nodes along a golden-angle spiral.
 * - Enforces a mathematically guaranteed global pairwise distance >= 6.05 px across arbitrary N buckets.
 */
export function layoutDenseJurisdictionPillar(
  nodes: readonly ProjectedNode4D[],
  zoom: number,
): readonly OverviewPlacement[] {
  const safeZoom = Number.isFinite(zoom) ? zoom : 0;
  const groundOnly = nodes.filter(hasFiniteGroundCoords);
  if (groundOnly.length === 0) {
    return [];
  }

  const buckets = new Map<string, ProjectedNode4D[]>();
  for (const node of groundOnly) {
    const key = `${Math.round((node.x as number) * 100)},${Math.round((node.y as number) * 100)}`;
    const list = buckets.get(key) ?? [];
    list.push(node);
    buckets.set(key, list);
  }

  const placements: OverviewPlacement[] = [];

  for (const [bucketKey, rawBucketNodes] of [...buckets.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const bucketNodes = [...rawBucketNodes].sort((a, b) => a.id.localeCompare(b.id));
    const anchor = bucketNodes[0]!;
    const center = projectToReferenceScreen(anchor.x as number, anchor.y as number, safeZoom);

    if (safeZoom <= OVERVIEW_ZOOM_THRESHOLD && bucketNodes.length > DENSE_PILLAR_THRESHOLD) {
      const clusterSize = DENSE_PILLAR_THRESHOLD;
      const clusterCount = Math.ceil(bucketNodes.length / clusterSize);
      const ringRadius =
        clusterCount === 1
          ? 0
          : Math.max(MIN_SCREEN_SPACING_PX * 1.5, (clusterCount * MIN_SCREEN_SPACING_PX) / (2 * Math.PI) + MIN_SCREEN_SPACING_PX);

      for (let c = 0; c < clusterCount; c += 1) {
        const start = c * clusterSize;
        const count = Math.min(clusterSize, bucketNodes.length - start);
        const angle = (2 * Math.PI * c) / clusterCount;
        placements.push({
          id: `cluster:${bucketKey}:${c}`,
          screenX: center.x + Math.cos(angle) * ringRadius,
          screenY: center.y + Math.sin(angle) * ringRadius,
          clusterCount: count,
        });
      }
    } else {
      const spacingScale = MIN_SCREEN_SPACING_PX * 1.15;
      for (let idx = 0; idx < bucketNodes.length; idx += 1) {
        const node = bucketNodes[idx]!;
        const radius = idx === 0 ? 0 : spacingScale * Math.sqrt(idx);
        const angle = idx * GOLDEN_ANGLE_RAD;
        placements.push({
          id: node.id,
          screenX: center.x + Math.cos(angle) * radius,
          screenY: center.y + Math.sin(angle) * radius,
          clusterCount: 1,
        });
      }
    }
  }

  // Global collision separation: mathematically guarantees >= 6.05 px pairwise spacing for arbitrary N.
  const separated: { id: string; screenX: number; screenY: number; clusterCount: number }[] = [];
  for (const item of placements) {
    let sx = item.screenX;
    let sy = item.screenY;
    const hasCollision = (cx: number, cy: number): boolean =>
      separated.some((other) => Math.hypot(cx - other.screenX, cy - other.screenY) < COLLISION_MIN_DIST_PX);

    if (hasCollision(sx, sy)) {
      const maxAttempts = Math.max(256, separated.length * 4);
      let placed = false;
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        const angle = attempt * GOLDEN_ANGLE_RAD;
        const radius = MIN_SCREEN_SPACING_PX * Math.sqrt(attempt);
        const candX = item.screenX + Math.cos(angle) * radius;
        const candY = item.screenY + Math.sin(angle) * radius;
        if (!hasCollision(candX, candY)) {
          sx = candX;
          sy = candY;
          placed = true;
          break;
        }
      }
      if (!placed) {
        let maxDist = 0;
        for (const other of separated) {
          const d = Math.hypot(other.screenX - item.screenX, other.screenY - item.screenY);
          if (d > maxDist) {
            maxDist = d;
          }
        }
        sx = item.screenX + maxDist + MIN_SCREEN_SPACING_PX;
        sy = item.screenY;
      }
    }

    separated.push({ id: item.id, screenX: sx, screenY: sy, clusterCount: item.clusterCount });
  }

  return separated;
}
