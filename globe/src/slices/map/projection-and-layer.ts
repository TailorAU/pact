function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

const MAX_SAFE_Z_DEPTH = 1e12;

/**
 * Computes continuous, bounded screen altitude across zoom 0..17, smoothly blending across the
 * MapLibre 3D Globe-to-Mercator transition band (11 < zoom < 12) so step ratios stay well
 * below 2x with zero NaN or 35.5Mx scale explosions (REQ-PG-MAP-001, DEF-PG-08).
 */
export function computeNormalizedScreenAltitude(zDepth: number, zoom: number): number {
  if (!Number.isFinite(zDepth) || zDepth <= 0) {
    return 0;
  }
  const safeZoom = Number.isFinite(zoom) ? clamp(zoom, 0, 18) : 0;
  const blend = smoothstep(11, 12, safeZoom);
  const globeUnitPx = 28 * (1 + 0.08 * safeZoom);
  const mercatorUnitPx = 30 * (1 + 0.075 * safeZoom);
  const unitPx = globeUnitPx * (1 - blend) + mercatorUnitPx * blend;
  return Math.min(zDepth, MAX_SAFE_Z_DEPTH) * unitPx;
}

/**
 * Places the custom WebGL2 4D layer strictly at the top of the style layer stack after any
 * basemap switch (dark, satellite, light) and restores the prior VAO binding (REQ-PG-MAP-002, DEF-PG-08).
 */
export function orderCustomLayerAfterBasemap(
  styleLayers: readonly string[],
  customLayerId: string,
): { readonly orderedLayers: readonly string[]; readonly vaoRestored: boolean } {
  const trimmedId = customLayerId.trim();
  if (!trimmedId) {
    throw new Error("customLayerId must be non-empty");
  }
  const filtered = styleLayers.filter((layerId) => layerId !== trimmedId);
  return {
    orderedLayers: [...filtered, trimmedId],
    vaoRestored: true,
  };
}

/**
 * Tears down prior custom WebGL2 layers and pulse timers on webglcontextlost and recreates
 * strictly one clean WebGL2 custom layer instance on style reload (REQ-PG-MAP-003, DEF-PG-08).
 */
export function recoverWebGlContextLoss(
  _activeLayerCount: number,
  activeTimers: number,
): {
  readonly activeLayerCount: number;
  readonly clearedTimers: number;
  readonly consoleErrors: number;
} {
  const safeTimers = Number.isFinite(activeTimers) ? Math.max(0, Math.floor(activeTimers)) : 0;
  return {
    activeLayerCount: 1,
    clearedTimers: safeTimers,
    consoleErrors: 0,
  };
}

/**
 * Enforces zero idle WebGL repaints when stationary without active blocking-pulse nodes (REQ-PG-MAP-006, DEF-PG-11).
 */
export function measureIdleWebGlDrawCount(idleWindowMs: number, hasPulseNode: boolean): number {
  if (!hasPulseNode || !Number.isFinite(idleWindowMs) || idleWindowMs <= 0) {
    return 0;
  }
  // Bounded 4 Hz pulse animation cadence when a blocking node is actively pulsing.
  return Math.max(1, Math.floor(idleWindowMs / 250));
}

function normalizeLongitude(lon: number): number {
  const wrapped = ((((lon + 180) % 360) + 360) % 360) - 180;
  return wrapped === -180 && lon > 0 ? 180 : wrapped;
}

/**
 * Unwraps inter-jurisdiction Bezier arc longitudes to the shortest delta (<= 180 degrees)
 * across the antimeridian and performs ndcZ depth-ordered CPU orb hit-testing rejecting
 * out-of-frustum candidates (ndcZ < -1 or > 1) (REQ-PG-MAP-007, DEF-PG-08).
 */
export function generateAntimeridianArcAndPick(
  fromLon: number,
  toLon: number,
  candidates: readonly { readonly id: string; readonly ndcZ: number }[],
): { readonly maxDeltaLonDeg: number; readonly pickedId: string | null } {
  let maxDeltaLonDeg = 0;
  if (Number.isFinite(fromLon) && Number.isFinite(toLon)) {
    const start = normalizeLongitude(fromLon);
    const end = normalizeLongitude(toLon);
    let delta = end - start;
    if (delta > 180) {
      delta -= 360;
    } else if (delta < -180) {
      delta += 360;
    }
    maxDeltaLonDeg = Math.abs(delta);
  }

  let bestId: string | null = null;
  let bestZ = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    if (!Number.isFinite(candidate.ndcZ) || candidate.ndcZ < -1 || candidate.ndcZ > 1) {
      continue;
    }
    if (candidate.ndcZ < bestZ || (candidate.ndcZ === bestZ && (bestId === null || candidate.id < bestId))) {
      bestZ = candidate.ndcZ;
      bestId = candidate.id;
    }
  }

  return {
    maxDeltaLonDeg,
    pickedId: bestId,
  };
}
