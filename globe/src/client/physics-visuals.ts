/**
 * Pure zero-DOM Float64 First-Principles Physics Visual Geometry & 3D/4D SAT Engine
 * for PACT Globe (4D).
 *
 * Provides:
 * - Animated Physical Flux Overlay tube geometry (`electrons`, `heat`, `fluid`, `molecules`, `photons`)
 *   with Bishop parallel-transport framing, negative-Z subsurface support down to -10,000 m,
 *   verticalExaggeration & datumOffsetM alignment, 4D temporal filtering, and exact ray picking.
 * - 3D Oriented Bounding Box (OBB) SAT Volume X-Ray & Wireframe geometry with underground corridor
 *   support, depthClip elevation attributes, and exact ray-OBB picking.
 * - Exact 15-axis 3D SAT + 4D temporal window disjointness check (`checkSat3dClash`) mirroring
 *   `PactPhysics.Laws.Geometry4D`.
 *
 * Strictly zero DOM or Node globals so both browser SDK bundles and Node test suites import cleanly.
 */
import {
  vec3Add,
  vec3Cross,
  vec3Dot,
  vec3Length,
  vec3Normalize,
  vec3Scale,
  vec3Sub,
  type Vec3d,
} from "./digital-twin-math.js";
import type {
  DepthClipConfig,
  FluxDomain,
  FluxOverlaySpec,
  Sat3dClashResult,
  SatVolumeSpec,
  SatVolumeStatus,
  SubsurfaceModeState,
} from "./fabric-overlay-types.js";
import { buildRightHandedEnuBasis } from "./glb-loader.js";
import {
  bodyFixedKmToGeo,
  closestRaySegmentDistance,
  computeEffectiveSubsurfaceElevM,
  computeParallelTransportFrames,
  EARTH_MEAN_RADIUS_KM,
  geoToBodyFixedKm,
  isElevationWithinDepthClip,
  type SubsurfaceRayHit,
} from "./subsurface-math.js";
import { isWithinTemporalWindow, parseRgbaColor } from "./tile-quadtree.js";

export interface FluxDomainProfile {
  readonly domain: FluxDomain;
  readonly label: string;
  readonly primaryColor: string;
  readonly primaryRgba: readonly [number, number, number, number];
  readonly pulseAccentRgba: readonly [number, number, number, number];
  readonly defaultPulseSpeed: number;
  readonly pulseFrequency: number;
  readonly pulseSharpness: number;
  readonly defaultUnit: string;
}

export const FLUX_DOMAIN_PROFILES: Readonly<Record<FluxDomain, FluxDomainProfile>> = {
  electrons: {
    domain: "electrons",
    label: "Electrons (Electric Power)",
    primaryColor: "#38bdf8",
    primaryRgba: [0.22, 0.74, 0.97, 1.0],
    pulseAccentRgba: [0.88, 0.97, 1.0, 1.0],
    defaultPulseSpeed: 2.6,
    pulseFrequency: 3.8,
    pulseSharpness: 5.5,
    defaultUnit: "MW",
  },
  heat: {
    domain: "heat",
    label: "Heat (Thermal Flux)",
    primaryColor: "#f97316",
    primaryRgba: [0.98, 0.45, 0.09, 1.0],
    pulseAccentRgba: [1.0, 0.94, 0.54, 1.0],
    defaultPulseSpeed: 1.25,
    pulseFrequency: 2.2,
    pulseSharpness: 3.0,
    defaultUnit: "MWth",
  },
  fluid: {
    domain: "fluid",
    label: "Fluid (Hydraulic Flow)",
    primaryColor: "#14b8a6",
    primaryRgba: [0.08, 0.72, 0.65, 1.0],
    pulseAccentRgba: [0.6, 0.97, 0.89, 1.0],
    defaultPulseSpeed: 1.55,
    pulseFrequency: 2.8,
    pulseSharpness: 3.4,
    defaultUnit: "L/s",
  },
  molecules: {
    domain: "molecules",
    label: "Molecules (Gas / Chemical Mass)",
    primaryColor: "#a855f7",
    primaryRgba: [0.66, 0.33, 0.97, 1.0],
    pulseAccentRgba: [0.2, 0.88, 0.64, 1.0],
    defaultPulseSpeed: 1.75,
    pulseFrequency: 4.2,
    pulseSharpness: 4.8,
    defaultUnit: "kg/s",
  },
  photons: {
    domain: "photons",
    label: "Photons (Radiant / Optical)",
    primaryColor: "#facc15",
    primaryRgba: [0.98, 0.8, 0.08, 1.0],
    pulseAccentRgba: [1.0, 1.0, 0.94, 1.0],
    defaultPulseSpeed: 3.8,
    pulseFrequency: 5.0,
    pulseSharpness: 6.5,
    defaultUnit: "kW/m2",
  },
};

export interface SatStatusStyle {
  readonly status: SatVolumeStatus;
  readonly fillRgba: readonly [number, number, number, number];
  readonly wireRgba: readonly [number, number, number, number];
  readonly hex: string;
}

export const SAT_STATUS_STYLES: Readonly<Record<SatVolumeStatus, SatStatusStyle>> = {
  proved: {
    status: "proved",
    fillRgba: [0.06, 0.73, 0.51, 1.0],
    wireRgba: [0.2, 0.96, 0.69, 0.95],
    hex: "#10b981",
  },
  clash: {
    status: "clash",
    fillRgba: [0.94, 0.27, 0.27, 1.0],
    wireRgba: [1.0, 0.52, 0.52, 0.98],
    hex: "#ef4444",
  },
  corridor: {
    status: "corridor",
    fillRgba: [0.22, 0.74, 0.97, 1.0],
    wireRgba: [0.56, 0.9, 1.0, 0.92],
    hex: "#38bdf8",
  },
  "hold-point": {
    status: "hold-point",
    fillRgba: [0.96, 0.62, 0.04, 1.0],
    wireRgba: [1.0, 0.82, 0.28, 0.95],
    hex: "#f59e0b",
  },
};

export interface FluxOverlayBuffers {
  readonly anchorLocalKm: Vec3d;
  /**
   * Interleaved Float32 vertex buffer (12 floats = 48 bytes per vertex):
   * [posX, posY, posZ, normX, normY, normZ, r, g, b, a, rawElevM, arcCycle]
   */
  readonly vertexData: Float32Array;
  readonly vertexCount: number;
  readonly triangleIndices: Uint32Array;
  readonly boundsMinKm: readonly [number, number, number];
  readonly boundsMaxKm: readonly [number, number, number];
  readonly centerlineLocalKm: Float64Array;
  readonly centerlineGeo: readonly (readonly [number, number, number])[];
  readonly measuredDepthsM: Float64Array;
  readonly totalLengthM: number;
  readonly radiusKm: number;
  readonly radiusM: number;
  readonly domain: FluxDomain;
  readonly pulseAccentRgba: readonly [number, number, number, number];
  readonly pulseSpeed: number;
  readonly pulseFrequency: number;
  readonly pulseSharpness: number;
}

export interface SatVolumeBuffers {
  readonly anchorLocalKm: Vec3d;
  /**
   * Interleaved Float32 vertex buffer (11 floats = 44 bytes per vertex):
   * [posX, posY, posZ, normX, normY, normZ, r, g, b, a, rawElevM]
   */
  readonly vertexData: Float32Array;
  readonly vertexCount: number;
  readonly triangleIndices: Uint32Array;
  readonly wireframeIndices: Uint32Array;
  readonly boundsMinKm: readonly [number, number, number];
  readonly boundsMaxKm: readonly [number, number, number];
  /** Orthonormal OBB axes in Earth body-fixed space (eastRot, northRot, up). */
  readonly axisEast: Vec3d;
  readonly axisNorth: Vec3d;
  readonly axisUp: Vec3d;
  /** Visual half-extents in km (with verticalExaggeration applied to Z). */
  readonly halfExtentsKm: readonly [number, number, number];
  /** Physical raw elevation span in meters (un-exaggerated, for depthClip). */
  readonly rawElevMinM: number;
  readonly rawElevMaxM: number;
  readonly centerElevM: number;
  readonly status: SatVolumeStatus;
  readonly wireRgba: readonly [number, number, number, number];
}

export function getFluxDomainProfile(domain: FluxDomain): FluxDomainProfile {
  return FLUX_DOMAIN_PROFILES[domain] ?? FLUX_DOMAIN_PROFILES.electrons;
}

export function getSatStatusStyle(status: SatVolumeStatus | undefined): SatStatusStyle {
  if (status && Object.hasOwn(SAT_STATUS_STYLES, status)) {
    return SAT_STATUS_STYLES[status];
  }
  return SAT_STATUS_STYLES.corridor;
}

/**
 * Builds anchor-relative Float32 WebGL2 buffers for an animated directional physical flux conduit
 * using Bishop parallel-transport framing and arc-length pulse coordinates.
 */
export function buildFluxOverlayBuffers(
  spec: FluxOverlaySpec,
  modeState: Pick<SubsurfaceModeState, "datumOffsetM" | "verticalExaggeration">,
  sampleGroundElevM?: (lat: number, lon: number) => number | null,
  radiusKm = EARTH_MEAN_RADIUS_KM,
): FluxOverlayBuffers | null {
  if (!Array.isArray(spec.positions) || spec.positions.length < 2) {
    return null;
  }

  const profile = getFluxDomainProfile(spec.domain);
  const rawPoints: [number, number, number][] = [];
  const absPositions: Vec3d[] = [];

  for (const pt of spec.positions) {
    if (!Array.isArray(pt) || pt.length < 3) continue;
    const lon = Number(pt[0]);
    const lat = Number(pt[1]);
    let rawElevM = Number(pt[2]);
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || !Number.isFinite(rawElevM)) continue;
    if (spec.altitudeMode === "relativeToGround" && sampleGroundElevM) {
      const ground = sampleGroundElevM(lat, lon);
      if (ground !== null && Number.isFinite(ground)) {
        rawElevM += ground;
      }
    }
    const effElevM = computeEffectiveSubsurfaceElevM(rawElevM, modeState);
    const bodyPos = geoToBodyFixedKm(lon, lat, effElevM, radiusKm);
    if (absPositions.length > 0) {
      const prev = absPositions[absPositions.length - 1]!;
      if (vec3Length(vec3Sub(bodyPos, prev)) < 1e-7) {
        continue;
      }
    }
    rawPoints.push([lon, lat, rawElevM]);
    absPositions.push(bodyPos);
  }

  if (absPositions.length < 2) {
    return null;
  }

  // Subdivide long segments so the flow conduit stays curved along Earth & pulses render smoothly
  const subdividedGeo: [number, number, number][] = [rawPoints[0]!];
  const subdividedBody: Vec3d[] = [absPositions[0]!];
  for (let i = 1; i < absPositions.length; i += 1) {
    const aGeo = rawPoints[i - 1]!;
    const bGeo = rawPoints[i]!;
    const aPos = absPositions[i - 1]!;
    const bPos = absPositions[i]!;
    const segKm = vec3Length(vec3Sub(bPos, aPos));
    const steps = segKm > 25 ? Math.min(24, Math.ceil(segKm / 25)) : 1;
    for (let s = 1; s <= steps; s += 1) {
      const f = s / steps;
      const lon = aGeo[0] + (bGeo[0] - aGeo[0]) * f;
      const lat = aGeo[1] + (bGeo[1] - aGeo[1]) * f;
      const elevM = aGeo[2] + (bGeo[2] - aGeo[2]) * f;
      const eff = computeEffectiveSubsurfaceElevM(elevM, modeState);
      subdividedGeo.push([lon, lat, elevM]);
      subdividedBody.push(geoToBodyFixedKm(lon, lat, eff, radiusKm));
    }
  }

  const nPts = subdividedBody.length;
  let sumX = 0;
  let sumY = 0;
  let sumZ = 0;
  for (const p of subdividedBody) {
    sumX += p.x;
    sumY += p.y;
    sumZ += p.z;
  }
  const anchorLocalKm: Vec3d = { x: sumX / nPts, y: sumY / nPts, z: sumZ / nPts };
  const localCenterline: Vec3d[] = subdividedBody.map((p) => vec3Sub(p, anchorLocalKm));

  const centerlineLocalKm = new Float64Array(nPts * 3);
  const measuredDepthsM = new Float64Array(nPts);
  let cumM = 0;
  for (let i = 0; i < nPts; i += 1) {
    const p = localCenterline[i]!;
    centerlineLocalKm[i * 3] = p.x;
    centerlineLocalKm[i * 3 + 1] = p.y;
    centerlineLocalKm[i * 3 + 2] = p.z;
    if (i > 0) {
      cumM += vec3Length(vec3Sub(p, localCenterline[i - 1]!)) * 1000;
    }
    measuredDepthsM[i] = cumM;
  }

  const radiusM =
    typeof spec.radiusM === "number" && Number.isFinite(spec.radiusM) && spec.radiusM > 0
      ? Math.min(5_000, Math.max(0.25, spec.radiusM))
      : 10;
  const radiusKmVal = radiusM / 1000;
  const radialSegs = 12;
  const frames = computeParallelTransportFrames(localCenterline);
  const ringVerts = radialSegs + 1;
  const vertexCount = nPts * ringVerts;
  const vertexData = new Float32Array(vertexCount * 12);

  const baseColor = parseRgbaColor(spec.color, profile.primaryRgba);
  const wavelengthM = Math.max(radiusM * 8, Math.min(2_500, Math.max(40, cumM / 6)));

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;

  for (let i = 0; i < nPts; i += 1) {
    const center = localCenterline[i]!;
    const normal = frames.normals[i]!;
    const binormal = frames.binormals[i]!;
    const rawElevM = subdividedGeo[i]![2];
    const arcCycle = measuredDepthsM[i]! / wavelengthM;

    for (let j = 0; j <= radialSegs; j += 1) {
      const theta = (j / radialSegs) * Math.PI * 2;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);
      const nx = normal.x * cosT + binormal.x * sinT;
      const ny = normal.y * cosT + binormal.y * sinT;
      const nz = normal.z * cosT + binormal.z * sinT;
      const px = center.x + nx * radiusKmVal;
      const py = center.y + ny * radiusKmVal;
      const pz = center.z + nz * radiusKmVal;

      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (pz < minZ) minZ = pz;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
      if (pz > maxZ) maxZ = pz;

      const off = (i * ringVerts + j) * 12;
      vertexData[off] = px;
      vertexData[off + 1] = py;
      vertexData[off + 2] = pz;
      vertexData[off + 3] = nx;
      vertexData[off + 4] = ny;
      vertexData[off + 5] = nz;
      vertexData[off + 6] = baseColor[0];
      vertexData[off + 7] = baseColor[1];
      vertexData[off + 8] = baseColor[2];
      vertexData[off + 9] = baseColor[3];
      vertexData[off + 10] = rawElevM;
      vertexData[off + 11] = arcCycle;
    }
  }

  const triangleIndices = new Uint32Array((nPts - 1) * radialSegs * 6);
  let idx = 0;
  for (let i = 0; i < nPts - 1; i += 1) {
    for (let j = 0; j < radialSegs; j += 1) {
      const a = i * ringVerts + j;
      const b = a + 1;
      const c = (i + 1) * ringVerts + j;
      const d = c + 1;
      triangleIndices[idx++] = a;
      triangleIndices[idx++] = c;
      triangleIndices[idx++] = b;
      triangleIndices[idx++] = b;
      triangleIndices[idx++] = c;
      triangleIndices[idx++] = d;
    }
  }

  const flowSpeed =
    typeof spec.flowSpeed === "number" && Number.isFinite(spec.flowSpeed)
      ? Math.max(-20, Math.min(20, spec.flowSpeed))
      : profile.defaultPulseSpeed;

  return {
    anchorLocalKm,
    vertexData,
    vertexCount,
    triangleIndices,
    boundsMinKm: [minX, minY, minZ],
    boundsMaxKm: [maxX, maxY, maxZ],
    centerlineLocalKm,
    centerlineGeo: subdividedGeo,
    measuredDepthsM,
    totalLengthM: cumM,
    radiusKm: radiusKmVal,
    radiusM,
    domain: profile.domain,
    pulseAccentRgba: profile.pulseAccentRgba,
    pulseSpeed: flowSpeed,
    pulseFrequency: profile.pulseFrequency,
    pulseSharpness: profile.pulseSharpness,
  };
}

/**
 * Picks a 3D animated physical flux overlay along a ray in anchor-relative km,
 * honoring active `DepthClipConfig`.
 */
export function pickFluxOverlayRay(
  rayOriginKm: Vec3d,
  rayDir: Vec3d,
  buffers: FluxOverlayBuffers,
  minPickRadiusKm = 0.015,
  depthClip?: DepthClipConfig | null,
): SubsurfaceRayHit | null {
  const nPts = buffers.centerlineGeo.length;
  if (nPts < 2) {
    return null;
  }
  const pickRadiusKm = Math.max(buffers.radiusKm * 1.45, minPickRadiusKm);
  let bestT = Number.POSITIVE_INFINITY;
  let bestHit: SubsurfaceRayHit | null = null;

  for (let i = 0; i + 1 < nPts; i += 1) {
    const a: Vec3d = {
      x: buffers.centerlineLocalKm[i * 3]!,
      y: buffers.centerlineLocalKm[i * 3 + 1]!,
      z: buffers.centerlineLocalKm[i * 3 + 2]!,
    };
    const b: Vec3d = {
      x: buffers.centerlineLocalKm[(i + 1) * 3]!,
      y: buffers.centerlineLocalKm[(i + 1) * 3 + 1]!,
      z: buffers.centerlineLocalKm[(i + 1) * 3 + 2]!,
    };
    const res = closestRaySegmentDistance(rayOriginKm, rayDir, a, b);
    if (res.rayT <= 0 || res.distKm > pickRadiusKm || res.rayT >= bestT) {
      continue;
    }
    const geoA = buffers.centerlineGeo[i]!;
    const geoB = buffers.centerlineGeo[i + 1]!;
    const rawElevM = geoA[2] + (geoB[2] - geoA[2]) * res.segT;
    if (!isElevationWithinDepthClip(rawElevM, depthClip)) {
      continue;
    }
    const lonDeg = geoA[0] + (geoB[0] - geoA[0]) * res.segT;
    const latDeg = geoA[1] + (geoB[1] - geoA[1]) * res.segT;
    const mdA = buffers.measuredDepthsM[i]!;
    const mdB = buffers.measuredDepthsM[i + 1]!;
    bestT = res.rayT;
    bestHit = {
      tKm: res.rayT,
      lonDeg,
      latDeg,
      elevM: rawElevM,
      measuredDepthM: mdA + (mdB - mdA) * res.segT,
    };
  }
  return bestHit;
}

/**
 * Builds anchor-relative Float32 WebGL2 buffers (24 flat-normal vertices, 36 triangle indices,
 * 24 wireframe edge indices) for an oriented 3D SAT volume / underground corridor X-Ray box.
 */
export function buildSatVolumeBuffers(
  spec: SatVolumeSpec,
  modeState: Pick<SubsurfaceModeState, "datumOffsetM" | "verticalExaggeration">,
  radiusKm = EARTH_MEAN_RADIUS_KM,
): SatVolumeBuffers | null {
  if (
    !Number.isFinite(spec.centerLon) ||
    !Number.isFinite(spec.centerLat) ||
    !Number.isFinite(spec.centerElevM) ||
    !Array.isArray(spec.halfExtentsM) ||
    spec.halfExtentsM.length < 3
  ) {
    return null;
  }
  const hxM = Math.max(0.05, Math.abs(Number(spec.halfExtentsM[0])));
  const hyM = Math.max(0.05, Math.abs(Number(spec.halfExtentsM[1])));
  const hzM = Math.max(0.05, Math.abs(Number(spec.halfExtentsM[2])));
  if (!Number.isFinite(hxM) || !Number.isFinite(hyM) || !Number.isFinite(hzM)) {
    return null;
  }

  const headingDeg = typeof spec.headingDeg === "number" && Number.isFinite(spec.headingDeg) ? spec.headingDeg : 0;
  const effCenterElevM = computeEffectiveSubsurfaceElevM(spec.centerElevM, modeState);
  const anchorLocalKm = geoToBodyFixedKm(spec.centerLon, spec.centerLat, effCenterElevM, radiusKm);
  const basis = buildRightHandedEnuBasis(spec.centerLat, spec.centerLon, headingDeg, 0, 0);

  const axisEast: Vec3d = basis.east;
  const axisNorth: Vec3d = vec3Scale(basis.south, -1);
  const axisUp: Vec3d = basis.up;

  const hxKm = hxM / 1000;
  const hyKm = hyM / 1000;
  const hzKm = (hzM * modeState.verticalExaggeration) / 1000;

  const style = getSatStatusStyle(spec.status);
  const fill = style.fillRgba;

  // 8 box corners in OBB local coordinates (sx, sy, sz) in {-1, +1}
  const makeCorner = (sx: number, sy: number, sz: number): { readonly pos: Vec3d; readonly rawElevM: number } => ({
    pos: {
      x: axisEast.x * sx * hxKm + axisNorth.x * sy * hyKm + axisUp.x * sz * hzKm,
      y: axisEast.y * sx * hxKm + axisNorth.y * sy * hyKm + axisUp.y * sz * hzKm,
      z: axisEast.z * sx * hxKm + axisNorth.z * sy * hyKm + axisUp.z * sz * hzKm,
    },
    rawElevM: spec.centerElevM + sz * hzM,
  });

  // 6 faces with outward face normals (4 vertices per face = 24 vertices)
  const faces: readonly {
    readonly normal: Vec3d;
    readonly corners: readonly [
      readonly [number, number, number],
      readonly [number, number, number],
      readonly [number, number, number],
      readonly [number, number, number],
    ];
  }[] = [
    // +Z (Top)
    {
      normal: axisUp,
      corners: [
        [-1, -1, 1],
        [1, -1, 1],
        [1, 1, 1],
        [-1, 1, 1],
      ],
    },
    // -Z (Bottom)
    {
      normal: vec3Scale(axisUp, -1),
      corners: [
        [-1, 1, -1],
        [1, 1, -1],
        [1, -1, -1],
        [-1, -1, -1],
      ],
    },
    // +X (East)
    {
      normal: axisEast,
      corners: [
        [1, -1, -1],
        [1, 1, -1],
        [1, 1, 1],
        [1, -1, 1],
      ],
    },
    // -X (West)
    {
      normal: vec3Scale(axisEast, -1),
      corners: [
        [-1, 1, -1],
        [-1, -1, -1],
        [-1, -1, 1],
        [-1, 1, 1],
      ],
    },
    // +Y (North)
    {
      normal: axisNorth,
      corners: [
        [1, 1, -1],
        [-1, 1, -1],
        [-1, 1, 1],
        [1, 1, 1],
      ],
    },
    // -Y (South)
    {
      normal: vec3Scale(axisNorth, -1),
      corners: [
        [-1, -1, -1],
        [1, -1, -1],
        [1, -1, 1],
        [-1, -1, 1],
      ],
    },
  ];

  const vertexCount = 24;
  const vertexData = new Float32Array(vertexCount * 11);
  const triangleIndices = new Uint32Array(36);

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;

  for (let f = 0; f < 6; f += 1) {
    const face = faces[f]!;
    const baseV = f * 4;
    for (let c = 0; c < 4; c += 1) {
      const [sx, sy, sz] = face.corners[c]!;
      const corner = makeCorner(sx, sy, sz);
      const { x, y, z } = corner.pos;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;

      const off = (baseV + c) * 11;
      vertexData[off] = x;
      vertexData[off + 1] = y;
      vertexData[off + 2] = z;
      vertexData[off + 3] = face.normal.x;
      vertexData[off + 4] = face.normal.y;
      vertexData[off + 5] = face.normal.z;
      vertexData[off + 6] = fill[0];
      vertexData[off + 7] = fill[1];
      vertexData[off + 8] = fill[2];
      vertexData[off + 9] = fill[3];
      vertexData[off + 10] = corner.rawElevM;
    }
    const ti = f * 6;
    triangleIndices[ti] = baseV;
    triangleIndices[ti + 1] = baseV + 1;
    triangleIndices[ti + 2] = baseV + 2;
    triangleIndices[ti + 3] = baseV;
    triangleIndices[ti + 4] = baseV + 2;
    triangleIndices[ti + 5] = baseV + 3;
  }

  // Wireframe edges referencing top face (0..3) and bottom face (4..7) + 4 vertical pillars from East/West faces
  // Top face (0: -1,-1,+1; 1: +1,-1,+1; 2: +1,+1,+1; 3: -1,+1,+1)
  // Bottom face (4: -1,+1,-1; 5: +1,+1,-1; 6: +1,-1,-1; 7: -1,-1,-1)
  const wireframeIndices = new Uint32Array([
    // Top rectangle
    0, 1, 1, 2, 2, 3, 3, 0,
    // Bottom rectangle
    4, 5, 5, 6, 6, 7, 7, 4,
    // 4 vertical edges
    0, 7, 1, 6, 2, 5, 3, 4,
  ]);

  return {
    anchorLocalKm,
    vertexData,
    vertexCount,
    triangleIndices,
    wireframeIndices,
    boundsMinKm: [minX, minY, minZ],
    boundsMaxKm: [maxX, maxY, maxZ],
    axisEast,
    axisNorth,
    axisUp,
    halfExtentsKm: [hxKm, hyKm, hzKm],
    rawElevMinM: spec.centerElevM - hzM,
    rawElevMaxM: spec.centerElevM + hzM,
    centerElevM: spec.centerElevM,
    status: style.status,
    wireRgba: style.wireRgba,
  };
}

/**
 * Exact 3D ray vs oriented bounding box (OBB) slab intersection in anchor-relative km,
 * honoring active `DepthClipConfig`.
 */
export function pickSatVolumeRay(
  rayOriginKm: Vec3d,
  rayDir: Vec3d,
  buffers: SatVolumeBuffers,
  depthClip?: DepthClipConfig | null,
  radiusKm = EARTH_MEAN_RADIUS_KM,
): SubsurfaceRayHit | null {
  const axes: readonly Vec3d[] = [buffers.axisEast, buffers.axisNorth, buffers.axisUp];
  let tMin = Number.NEGATIVE_INFINITY;
  let tMax = Number.POSITIVE_INFINITY;

  for (let i = 0; i < 3; i += 1) {
    const axis = axes[i]!;
    const half = buffers.halfExtentsKm[i]!;
    const p = vec3Dot(rayOriginKm, axis);
    const d = vec3Dot(rayDir, axis);
    if (Math.abs(d) < 1e-12) {
      if (p < -half || p > half) {
        return null;
      }
      continue;
    }
    let t1 = (-half - p) / d;
    let t2 = (half - p) / d;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax || tMax <= 0) {
      return null;
    }
  }

  const tHit = tMin > 0 ? tMin : tMax;
  if (!Number.isFinite(tHit) || tHit <= 0) {
    return null;
  }

  const localHit = vec3Add(rayOriginKm, vec3Scale(rayDir, tHit));
  const upFrac = buffers.halfExtentsKm[2] > 1e-9 ? vec3Dot(localHit, buffers.axisUp) / buffers.halfExtentsKm[2] : 0;
  const halfRawZ = (buffers.rawElevMaxM - buffers.rawElevMinM) * 0.5;
  const rawElevM = buffers.centerElevM + Math.max(-1, Math.min(1, upFrac)) * halfRawZ;
  if (!isElevationWithinDepthClip(rawElevM, depthClip)) {
    return null;
  }

  const bodyHit = vec3Add(buffers.anchorLocalKm, localHit);
  const geo = bodyFixedKmToGeo(bodyHit, radiusKm);
  return {
    tKm: tHit,
    lonDeg: geo.lonDeg,
    latDeg: geo.latDeg,
    elevM: rawElevM,
  };
}

function parseWindowBoundMs(iso: string | undefined, fallback: number): number {
  if (!iso) return fallback;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/**
 * Exact 15-axis 3D Oriented Bounding Box Separating Axis Theorem (SAT) + 4D temporal window
 * disjointness check matching `PactPhysics.Laws.Geometry4D`
 * (`sat_3d_separated_implies_disjoint` & `corridor_4d_time_disjoint_no_collision`).
 */
export function checkSat3dClash(
  a: SatVolumeSpec,
  b: SatVolumeSpec,
  timeIso?: string,
  radiusKm = EARTH_MEAN_RADIUS_KM,
): Sat3dClashResult {
  // 1. 4D Temporal Window Disjointness Check (matches PactPhysics.Laws.Geometry4D.corridor_4d_time_disjoint_no_collision)
  if (timeIso !== undefined) {
    const tMs = Date.parse(timeIso);
    if (Number.isFinite(tMs)) {
      const aActive = isWithinTemporalWindow(tMs, a.visibleFrom, a.visibleUntil);
      const bActive = isWithinTemporalWindow(tMs, b.visibleFrom, b.visibleUntil);
      if (!aActive || !bActive) {
        return {
          clashed: false,
          spatialSeparated: false,
          temporalDisjoint: true,
          separatingAxis: "time",
          minimumSeparationM: 0,
          penetrationDepthM: 0,
          theoremId: "lean4:physics:geometry4d:corridor_4d_time_disjoint_no_collision",
        };
      }
    }
  } else {
    const aStart = parseWindowBoundMs(a.visibleFrom, Number.NEGATIVE_INFINITY);
    const aEnd = parseWindowBoundMs(a.visibleUntil, Number.POSITIVE_INFINITY);
    const bStart = parseWindowBoundMs(b.visibleFrom, Number.NEGATIVE_INFINITY);
    const bEnd = parseWindowBoundMs(b.visibleUntil, Number.POSITIVE_INFINITY);
    if (aEnd < bStart || bEnd < aStart) {
      return {
        clashed: false,
        spatialSeparated: false,
        temporalDisjoint: true,
        separatingAxis: "time",
        minimumSeparationM: 0,
        penetrationDepthM: 0,
        theoremId: "lean4:physics:geometry4d:corridor_4d_time_disjoint_no_collision",
      };
    }
  }

  // 2. Exact 15-axis 3D OBB SAT in Earth body-fixed Float64 meters
  const centerAKm = geoToBodyFixedKm(a.centerLon, a.centerLat, a.centerElevM, radiusKm);
  const centerBKm = geoToBodyFixedKm(b.centerLon, b.centerLat, b.centerElevM, radiusKm);
  const deltaM: Vec3d = {
    x: (centerBKm.x - centerAKm.x) * 1000,
    y: (centerBKm.y - centerAKm.y) * 1000,
    z: (centerBKm.z - centerAKm.z) * 1000,
  };

  const headingA = typeof a.headingDeg === "number" && Number.isFinite(a.headingDeg) ? a.headingDeg : 0;
  const headingB = typeof b.headingDeg === "number" && Number.isFinite(b.headingDeg) ? b.headingDeg : 0;
  const basisA = buildRightHandedEnuBasis(a.centerLat, a.centerLon, headingA, 0, 0);
  const basisB = buildRightHandedEnuBasis(b.centerLat, b.centerLon, headingB, 0, 0);

  const axesA: readonly Vec3d[] = [basisA.east, vec3Scale(basisA.south, -1), basisA.up];
  const axesB: readonly Vec3d[] = [basisB.east, vec3Scale(basisB.south, -1), basisB.up];
  const extA: readonly [number, number, number] = [
    Math.max(0, Math.abs(a.halfExtentsM[0])),
    Math.max(0, Math.abs(a.halfExtentsM[1])),
    Math.max(0, Math.abs(a.halfExtentsM[2])),
  ];
  const extB: readonly [number, number, number] = [
    Math.max(0, Math.abs(b.halfExtentsM[0])),
    Math.max(0, Math.abs(b.halfExtentsM[1])),
    Math.max(0, Math.abs(b.halfExtentsM[2])),
  ];

  const isAlignedAabb =
    Math.abs(((headingA % 360) + 360) % 360) < 1e-6 && Math.abs(((headingB % 360) + 360) % 360) < 1e-6;
  const axisLabels: readonly ("x" | "y" | "z")[] = ["x", "y", "z"];

  const candidates: { readonly axis: Vec3d; readonly label: "x" | "y" | "z" | "obb" }[] = [];
  for (let i = 0; i < 3; i += 1) {
    candidates.push({ axis: axesA[i]!, label: isAlignedAabb ? axisLabels[i]! : "obb" });
  }
  for (let j = 0; j < 3; j += 1) {
    candidates.push({ axis: axesB[j]!, label: isAlignedAabb ? axisLabels[j]! : "obb" });
  }
  for (let i = 0; i < 3; i += 1) {
    for (let j = 0; j < 3; j += 1) {
      const cross = vec3Cross(axesA[i]!, axesB[j]!);
      const len = vec3Length(cross);
      if (len > 1e-9) {
        candidates.push({ axis: vec3Normalize(cross), label: "obb" });
      }
    }
  }

  let bestSepGap = Number.NEGATIVE_INFINITY;
  let bestSepLabel: "x" | "y" | "z" | "obb" | null = null;
  let minPenetration = Number.POSITIVE_INFINITY;

  for (const cand of candidates) {
    const L = cand.axis;
    const dist = Math.abs(vec3Dot(deltaM, L));
    const rA =
      Math.abs(vec3Dot(axesA[0]!, L)) * extA[0] +
      Math.abs(vec3Dot(axesA[1]!, L)) * extA[1] +
      Math.abs(vec3Dot(axesA[2]!, L)) * extA[2];
    const rB =
      Math.abs(vec3Dot(axesB[0]!, L)) * extB[0] +
      Math.abs(vec3Dot(axesB[1]!, L)) * extB[1] +
      Math.abs(vec3Dot(axesB[2]!, L)) * extB[2];
    const gap = dist - (rA + rB);
    if (gap > bestSepGap + 1e-6) {
      bestSepGap = gap;
      bestSepLabel = cand.label;
    }
    if (gap <= 0) {
      const pen = -gap;
      if (pen < minPenetration) {
        minPenetration = pen;
      }
    }
  }

  if (bestSepGap > 1e-9) {
    return {
      clashed: false,
      spatialSeparated: true,
      temporalDisjoint: false,
      separatingAxis: bestSepLabel,
      minimumSeparationM: bestSepGap,
      penetrationDepthM: 0,
      theoremId: "lean4:physics:geometry4d:sat_3d_separated_implies_disjoint",
    };
  }

  return {
    clashed: true,
    spatialSeparated: false,
    temporalDisjoint: false,
    separatingAxis: null,
    minimumSeparationM: 0,
    penetrationDepthM: Number.isFinite(minPenetration) ? Math.max(0, minPenetration) : 0,
    theoremId: "lean4:physics:geometry4d:sat_3d_separated_implies_disjoint",
  };
}

/**
 * Filters physical flux overlays active at `atIso` (respecting `visible !== false` and `[visibleFrom, visibleUntil]`).
 */
export function filterFluxOverlaysAtTime(
  overlays: readonly FluxOverlaySpec[],
  atIso: string | number,
): readonly FluxOverlaySpec[] {
  const timeMs = typeof atIso === "number" ? atIso : Date.parse(atIso);
  if (!Number.isFinite(timeMs)) return overlays.filter((o) => o.visible !== false);
  return overlays.filter(
    (o) => o.visible !== false && isWithinTemporalWindow(timeMs, o.visibleFrom, o.visibleUntil),
  );
}

/**
 * Filters 3D SAT volumes active at `atIso` (respecting `visible !== false` and `[visibleFrom, visibleUntil]`).
 */
export function filterSatVolumesAtTime(
  volumes: readonly SatVolumeSpec[],
  atIso: string | number,
): readonly SatVolumeSpec[] {
  const timeMs = typeof atIso === "number" ? atIso : Date.parse(atIso);
  if (!Number.isFinite(timeMs)) return volumes.filter((v) => v.visible !== false);
  return volumes.filter(
    (v) => v.visible !== false && isWithinTemporalWindow(timeMs, v.visibleFrom, v.visibleUntil),
  );
}
