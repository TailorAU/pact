/**
 * Pure zero-DOM Float64 subsurface 4D mathematics, mesh/binary/GLB parsers,
 * parallel-transport (Bishop) 3D tube geometry, vertical curtain ribbons,
 * cutaway polygon math, depth-clipping predicates, 3D ray picking, and vertical
 * `sampleSubsurface(lat, lon)` intersection queries for PACT Globe (4D).
 *
 * Strictly zero DOM or Node globals so both browser SDK bundles and Node test
 * suites import this module cleanly.
 */
import {
  DEG2RAD,
  latLonToLocalUnit,
  localToWorldDirection,
  vec3Add,
  vec3Cross,
  vec3Dot,
  vec3Length,
  vec3Normalize,
  vec3Scale,
  vec3Sub,
  worldToLocalDirection,
  type Basis3d,
  type Vec3d,
} from "./digital-twin-math.js";
import type {
  CurtainLayerSpec,
  CurtainLiveMaskSpec,
  DepthClipConfig,
  SubsurfaceColorRamp,
  SubsurfaceModeConfig,
  SubsurfaceModeState,
  SubsurfaceSampleHit,
  SubsurfaceSampleResult,
  SurfaceMeshAnchor,
  SurfaceMeshSpec,
  TubularPathSpec,
} from "./fabric-overlay-types.js";
import { buildRightHandedEnuBasis, parseGlb } from "./glb-loader.js";
import { isWithinTemporalWindow, parseRgbaColor } from "./tile-quadtree.js";

export const MAX_CLIP_POLYGON_VERTICES = 32;
export const SURFACE_MESH_BINARY_MAGIC = 0x53454d50; // "PMES" little-endian
export const SURFACE_MESH_BINARY_VERSION = 1;
export const EARTH_MEAN_RADIUS_KM = 6_371;
export const MIN_SUBSURFACE_ELEV_M = -100_000;
export const MAX_SUBSURFACE_ELEV_M = 100_000;

export interface ParsedSurfaceMeshData {
  /** Geographic vertices [lonDeg, latDeg, elevM]. */
  readonly vertices: readonly (readonly [number, number, number])[];
  /** Triangle index triplets indexing into `vertices`. */
  readonly indices: Uint32Array;
  /** Optional per-vertex scalar values matching `vertices.length`. */
  readonly values: Float32Array | null;
}

export interface AnchorRelativeMeshBuffers {
  /** Body-fixed Float64 anchor centroid in km (subtracted from all vertex positions). */
  readonly anchorLocalKm: Vec3d;
  /**
   * Interleaved Float32 vertex buffer (11 floats = 44 bytes per vertex):
   * [posX, posY, posZ, normX, normY, normZ, r, g, b, a, rawElevM]
   */
  readonly vertexData: Float32Array;
  readonly vertexCount: number;
  readonly triangleIndices: Uint32Array;
  readonly wireframeIndices: Uint32Array;
  /** Anchor-relative axis-aligned bounding box in km for fast ray pre-rejection. */
  readonly boundsMinKm: readonly [number, number, number];
  readonly boundsMaxKm: readonly [number, number, number];
  /** Geographic bounding box [west, south, east, north] in degrees for fast vertical sampling. */
  readonly geoBounds: readonly [number, number, number, number];
  /** Anchor-relative Float64 positions (km) packed as 3 floats per vertex for exact picking. */
  readonly localPositionsKm: Float64Array;
}

export interface CurtainMeshBuffers {
  readonly anchorLocalKm: Vec3d;
  /**
   * Interleaved Float32 vertex buffer (9 floats = 36 bytes per vertex):
   * [posX, posY, posZ, normX, normY, normZ, u, v, rawElevM]
   */
  readonly vertexData: Float32Array;
  readonly vertexCount: number;
  readonly triangleIndices: Uint32Array;
  readonly boundsMinKm: readonly [number, number, number];
  readonly boundsMaxKm: readonly [number, number, number];
  readonly localPositionsKm: Float64Array;
  /** Cumulative distance along the curtain trace in meters for each vertex column. */
  readonly columnDistancesM: Float64Array;
  /** Subdivided geographic trace [[lonDeg, latDeg], ...] matching column count. */
  readonly columnLonLat: readonly (readonly [number, number])[];
  readonly totalLengthM: number;
  readonly topElevM: number;
  readonly bottomElevM: number;
}

export interface TubularPathBuffers {
  readonly anchorLocalKm: Vec3d;
  /**
   * Interleaved Float32 vertex buffer (11 floats = 44 bytes per vertex):
   * [posX, posY, posZ, normX, normY, normZ, r, g, b, a, rawElevM]
   */
  readonly vertexData: Float32Array;
  readonly vertexCount: number;
  readonly triangleIndices: Uint32Array;
  readonly boundsMinKm: readonly [number, number, number];
  readonly boundsMaxKm: readonly [number, number, number];
  /** Centerline anchor-relative Float64 points (km), 3 floats per centerline sample. */
  readonly centerlineLocalKm: Float64Array;
  /** Original geographic centerline coordinates [[lon, lat, elevM], ...]. */
  readonly centerlineGeo: readonly (readonly [number, number, number])[];
  /** Cumulative measured depth along the path in meters. */
  readonly measuredDepthsM: Float64Array;
  readonly radiusKm: number;
  readonly radiusM: number;
}

export interface NormalizedCurtainLiveMask {
  readonly enabled: boolean;
  readonly minAlpha: number;
  readonly lumaMin: number;
  readonly lumaMax: number;
  readonly invert: boolean;
  readonly uRange: readonly [number, number];
  readonly vRange: readonly [number, number];
}

export interface SubsurfaceRayHit {
  readonly tKm: number;
  readonly lonDeg: number;
  readonly latDeg: number;
  readonly elevM: number;
  readonly distanceM?: number;
  readonly measuredDepthM?: number;
  readonly value?: number | null;
}

export const DEFAULT_SUBSURFACE_MODE_STATE: SubsurfaceModeState = {
  enabled: false,
  surfaceOpacity: 1,
  clipBounds: null,
  clipPolygon: null,
  verticalExaggeration: 1,
  datumOffsetM: 0,
  allowUndergroundCamera: false,
};

/**
 * Strips duplicate closing point and caps polygon rings to MAX_CLIP_POLYGON_VERTICES (32).
 */
export function normalizeClipPolygon(
  polygon: readonly (readonly [number, number])[] | undefined,
): readonly (readonly [number, number])[] | null {
  if (!Array.isArray(polygon) || polygon.length < 3) {
    return null;
  }
  const clean: [number, number][] = [];
  for (const pt of polygon) {
    if (!Array.isArray(pt) || pt.length < 2) continue;
    const lon = pt[0];
    const lat = pt[1];
    if (typeof lon === "number" && Number.isFinite(lon) && typeof lat === "number" && Number.isFinite(lat)) {
      clean.push([lon, lat]);
    }
  }
  if (clean.length >= 2) {
    const first = clean[0]!;
    const last = clean[clean.length - 1]!;
    if (Math.abs(first[0] - last[0]) < 1e-12 && Math.abs(first[1] - last[1]) < 1e-12) {
      clean.pop();
    }
  }
  if (clean.length < 3) {
    return null;
  }
  if (clean.length <= MAX_CLIP_POLYGON_VERTICES) {
    return clean;
  }
  // Uniformly downsample if caller supplies > 32 ring vertices so shader uniform array stays bounded
  const sampled: [number, number][] = [];
  for (let i = 0; i < MAX_CLIP_POLYGON_VERTICES; i += 1) {
    const idx = Math.floor((i * clean.length) / MAX_CLIP_POLYGON_VERTICES);
    sampled.push(clean[idx]!);
  }
  return sampled;
}

/**
 * Normalizes `SubsurfaceModeConfig` into a validated, immutable `SubsurfaceModeState`.
 */
export function normalizeSubsurfaceMode(opts: SubsurfaceModeConfig | undefined | null): SubsurfaceModeState {
  if (!opts) {
    return DEFAULT_SUBSURFACE_MODE_STATE;
  }
  const enabled = Boolean(opts.enabled);
  const defaultOpacity = enabled ? 0.35 : 1;
  const rawOpacity = opts.surfaceOpacity;
  const surfaceOpacity =
    typeof rawOpacity === "number" && Number.isFinite(rawOpacity)
      ? Math.max(0, Math.min(1, rawOpacity))
      : defaultOpacity;

  let clipBounds: readonly [number, number, number, number] | null = null;
  if (Array.isArray(opts.clipBounds) && opts.clipBounds.length === 4) {
    const [w, s, e, n] = opts.clipBounds;
    if (
      typeof w === "number" &&
      typeof s === "number" &&
      typeof e === "number" &&
      typeof n === "number" &&
      Number.isFinite(w) &&
      Number.isFinite(s) &&
      Number.isFinite(e) &&
      Number.isFinite(n)
    ) {
      clipBounds = [Math.min(w, e), Math.min(s, n), Math.max(w, e), Math.max(s, n)];
    }
  }

  const clipPolygon = normalizeClipPolygon(opts.clipPolygon);
  const verticalExaggeration =
    typeof opts.verticalExaggeration === "number" &&
    Number.isFinite(opts.verticalExaggeration) &&
    opts.verticalExaggeration > 0
      ? Math.min(100, opts.verticalExaggeration)
      : 1;
  const datumOffsetM =
    typeof opts.datumOffsetM === "number" && Number.isFinite(opts.datumOffsetM)
      ? Math.max(-50_000, Math.min(50_000, opts.datumOffsetM))
      : 0;
  const allowUndergroundCamera = enabled && opts.allowUndergroundCamera === true;

  return {
    enabled,
    surfaceOpacity,
    clipBounds,
    clipPolygon,
    verticalExaggeration,
    datumOffsetM,
    allowUndergroundCamera,
  };
}

/**
 * Exact 2D ray-casting point-in-polygon test in geographic (lon, lat) space,
 * supporting both convex and concave polygons (matches GLSL cutaway shader identically).
 */
export function isPointInClipPolygon(
  lonDeg: number,
  latDeg: number,
  polygon: readonly (readonly [number, number])[],
): boolean {
  const ring = normalizeClipPolygon(polygon);
  if (!ring || ring.length < 3) {
    return false;
  }
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i]![0];
    const yi = ring[i]![1];
    const xj = ring[j]![0];
    const yj = ring[j]![1];
    const intersects = yi > latDeg !== yj > latDeg && lonDeg < ((xj - xi) * (latDeg - yi)) / (yj - yi + 1e-18) + xi;
    if (intersects) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * Evaluates whether geographic coordinate (lonDeg, latDeg) is punched open by the active cutaway.
 */
export function isPointCutOut(lonDeg: number, latDeg: number, state: SubsurfaceModeState): boolean {
  if (!state.enabled) {
    return false;
  }
  const hasPoly = state.clipPolygon !== null && state.clipPolygon.length >= 3;
  const hasBounds = state.clipBounds !== null;
  if (!hasPoly && !hasBounds) {
    return false;
  }
  if (hasBounds) {
    const [w, s, e, n] = state.clipBounds!;
    const inBounds = lonDeg >= w && lonDeg <= e && latDeg >= s && latDeg <= n;
    if (!inBounds) {
      return false;
    }
    if (!hasPoly) {
      return true;
    }
  }
  if (hasPoly) {
    return isPointInClipPolygon(lonDeg, latDeg, state.clipPolygon!);
  }
  return false;
}

/**
 * Normalizes optional curtain live-mask settings into GPU shader uniform values.
 */
export function normalizeCurtainLiveMask(mask?: CurtainLiveMaskSpec): NormalizedCurtainLiveMask {
  if (!mask || mask.enabled === false) {
    return {
      enabled: false,
      minAlpha: 0.01,
      lumaMin: 0,
      lumaMax: 1,
      invert: false,
      uRange: [0, 1],
      vRange: [0, 1],
    };
  }
  const minAlpha =
    typeof mask.minAlpha === "number" && Number.isFinite(mask.minAlpha)
      ? Math.max(0, Math.min(1, mask.minAlpha))
      : 0.01;
  const lumaMin =
    typeof mask.lumaMin === "number" && Number.isFinite(mask.lumaMin)
      ? Math.max(0, Math.min(1, mask.lumaMin))
      : 0;
  const lumaMax =
    typeof mask.lumaMax === "number" && Number.isFinite(mask.lumaMax)
      ? Math.max(lumaMin, Math.min(1, mask.lumaMax))
      : 1;
  const u0 =
    mask.uRange && Number.isFinite(mask.uRange[0]) ? Math.max(0, Math.min(1, mask.uRange[0])) : 0;
  const u1 =
    mask.uRange && Number.isFinite(mask.uRange[1]) ? Math.max(u0, Math.min(1, mask.uRange[1])) : 1;
  const v0 =
    mask.vRange && Number.isFinite(mask.vRange[0]) ? Math.max(0, Math.min(1, mask.vRange[0])) : 0;
  const v1 =
    mask.vRange && Number.isFinite(mask.vRange[1]) ? Math.max(v0, Math.min(1, mask.vRange[1])) : 1;
  return {
    enabled: true,
    minAlpha,
    lumaMin,
    lumaMax,
    invert: mask.invert === true,
    uRange: [u0, u1],
    vRange: [v0, v1],
  };
}

/**
 * Checks whether an elevation `elevM` passes the active `DepthClipConfig`.
 */
export function isElevationWithinDepthClip(elevM: number, clip: DepthClipConfig | null | undefined): boolean {
  if (!clip) {
    return true;
  }
  if (typeof clip.minElevM === "number" && Number.isFinite(clip.minElevM) && elevM < clip.minElevM) {
    return false;
  }
  if (typeof clip.maxElevM === "number" && Number.isFinite(clip.maxElevM) && elevM > clip.maxElevM) {
    return false;
  }
  return true;
}

/**
 * Applies subsurface datum offset and vertical exaggeration to a raw elevation in meters.
 */
export function computeEffectiveSubsurfaceElevM(rawElevM: number, state: Pick<SubsurfaceModeState, "datumOffsetM" | "verticalExaggeration">): number {
  const safeRaw = Number.isFinite(rawElevM) ? Math.max(MIN_SUBSURFACE_ELEV_M, Math.min(MAX_SUBSURFACE_ELEV_M, rawElevM)) : 0;
  return (safeRaw + state.datumOffsetM) * state.verticalExaggeration;
}

/**
 * Evaluates a multi-stop color ramp at `value`, linearly interpolating RGBA channels.
 */
export function sampleColorRamp(
  ramp: SubsurfaceColorRamp | undefined,
  value: number,
  fallbackRgba: readonly [number, number, number, number],
): readonly [number, number, number, number] {
  if (!ramp || !Array.isArray(ramp.stops) || ramp.stops.length === 0 || !Number.isFinite(value)) {
    return fallbackRgba;
  }
  const sorted = [...ramp.stops]
    .filter((s) => Number.isFinite(s.value))
    .sort((a, b) => a.value - b.value);
  if (sorted.length === 0) {
    return fallbackRgba;
  }
  if (sorted.length === 1 || value <= sorted[0]!.value) {
    return parseRgbaColor(sorted[0]!.color, fallbackRgba);
  }
  const last = sorted[sorted.length - 1]!;
  if (value >= last.value) {
    return parseRgbaColor(last.color, fallbackRgba);
  }
  for (let i = 0; i + 1 < sorted.length; i += 1) {
    const a = sorted[i]!;
    const b = sorted[i + 1]!;
    if (value >= a.value && value <= b.value) {
      const span = b.value - a.value;
      const t = span > 1e-12 ? Math.max(0, Math.min(1, (value - a.value) / span)) : 0;
      const ca = parseRgbaColor(a.color, fallbackRgba);
      const cb = parseRgbaColor(b.color, fallbackRgba);
      return [
        ca[0] + (cb[0] - ca[0]) * t,
        ca[1] + (cb[1] - ca[1]) * t,
        ca[2] + (cb[2] - ca[2]) * t,
        ca[3] + (cb[3] - ca[3]) * t,
      ];
    }
  }
  return parseRgbaColor(last.color, fallbackRgba);
}

/**
 * Converts a geographic coordinate (lonDeg, latDeg, elevM) into Earth body-fixed Float64 km.
 */
export function geoToBodyFixedKm(lonDeg: number, latDeg: number, elevM: number, radiusKm = EARTH_MEAN_RADIUS_KM): Vec3d {
  const unit = latLonToLocalUnit(lonDeg, latDeg);
  const r = Math.max(1, radiusKm + elevM / 1000);
  return { x: unit.x * r, y: unit.y * r, z: unit.z * r };
}

/**
 * Converts an Earth body-fixed Float64 position (km) back to geographic (lonDeg, latDeg, elevM).
 */
export function bodyFixedKmToGeo(
  posKm: Vec3d,
  radiusKm = EARTH_MEAN_RADIUS_KM,
): { readonly lonDeg: number; readonly latDeg: number; readonly elevM: number } {
  const r = vec3Length(posKm);
  if (r < 1e-9) {
    return { lonDeg: 0, latDeg: 0, elevM: -radiusKm * 1000 };
  }
  const latDeg = Math.asin(Math.max(-1, Math.min(1, posKm.z / r))) * (180 / Math.PI);
  const lonDeg = Math.atan2(posKm.y, posKm.x) * (180 / Math.PI);
  const elevM = (r - radiusKm) * 1000;
  return { lonDeg, latDeg, elevM };
}

/**
 * Builds a column-major Float32 4x4 RTC model matrix transforming anchor-relative body-fixed km
 * into live J2000 world RTC space using Earth's current GMST `basis`.
 */
export function buildSubsurfaceModelRtcMatrix(
  anchorLocalKm: Vec3d,
  bodyPosKm: Vec3d,
  basis: Basis3d,
  eyeKm: Vec3d,
): Float32Array {
  const anchorWorldOffset = localToWorldDirection(anchorLocalKm, basis);
  const tx = bodyPosKm.x + anchorWorldOffset.x - eyeKm.x;
  const ty = bodyPosKm.y + anchorWorldOffset.y - eyeKm.y;
  const tz = bodyPosKm.z + anchorWorldOffset.z - eyeKm.z;
  return new Float32Array([
    basis.east0.x, basis.east0.y, basis.east0.z, 0,
    basis.east90.x, basis.east90.y, basis.east90.z, 0,
    basis.pole.x, basis.pole.y, basis.pole.z, 0,
    tx, ty, tz, 1,
  ]);
}

/**
 * Builds the 3x3 normal matrix matching `basis` (orthonormal rotation, so normalMat === basis).
 */
export function buildSubsurfaceNormalMatrix(basis: Basis3d): Float32Array {
  return new Float32Array([
    basis.east0.x, basis.east0.y, basis.east0.z,
    basis.east90.x, basis.east90.y, basis.east90.z,
    basis.pole.x, basis.pole.y, basis.pole.z,
  ]);
}

/**
 * Parses a JSON surface mesh payload (`{ vertices, indices, values? }`).
 */
export function parseSurfaceMeshJson(payload: unknown): ParsedSurfaceMeshData {
  if (!payload || typeof payload !== "object") {
    throw new Error("Surface mesh JSON payload must be an object");
  }
  const obj = payload as Record<string, unknown>;
  const rawVerts = obj["vertices"];
  const rawIndices = obj["indices"];
  if (!Array.isArray(rawVerts) || !Array.isArray(rawIndices)) {
    throw new Error("Surface mesh JSON requires vertices and indices arrays");
  }
  const vertices: [number, number, number][] = [];
  for (const v of rawVerts) {
    if (Array.isArray(v) && v.length >= 3) {
      const lon = Number(v[0]);
      const lat = Number(v[1]);
      const elevM = Number(v[2]);
      if (Number.isFinite(lon) && Number.isFinite(lat) && Number.isFinite(elevM)) {
        vertices.push([lon, lat, elevM]);
        continue;
      }
    }
    throw new Error("Invalid vertex tuple in surface mesh JSON (expected [lon, lat, elevM])");
  }
  const triLen = rawIndices.length - (rawIndices.length % 3);
  const indices = new Uint32Array(triLen);
  for (let i = 0; i < triLen; i += 1) {
    const idx = Number(rawIndices[i]);
    if (!Number.isInteger(idx) || idx < 0 || idx >= vertices.length) {
      throw new Error(`Surface mesh triangle index ${idx} out of vertex bounds (${vertices.length})`);
    }
    indices[i] = idx;
  }
  let values: Float32Array | null = null;
  if (Array.isArray(obj["values"]) && obj["values"].length === vertices.length) {
    values = new Float32Array(vertices.length);
    for (let i = 0; i < vertices.length; i += 1) {
      const val = Number(obj["values"][i]);
      values[i] = Number.isFinite(val) ? val : 0;
    }
  }
  return { vertices, indices, values };
}

/**
 * Encodes a geographic surface mesh into compact binary format (`PMES` v1 header + Float32 positions + Uint32 indices + optional Float32 values).
 */
export function encodeSurfaceMeshBinary(
  vertices: readonly (readonly [number, number, number])[],
  indices: readonly number[],
  values?: readonly number[] | null,
): ArrayBuffer {
  const vCount = vertices.length;
  const iCount = indices.length - (indices.length % 3);
  const hasValues = Array.isArray(values) && values.length === vCount;
  const totalBytes = 20 + vCount * 12 + iCount * 4 + (hasValues ? vCount * 4 : 0);
  const buf = new ArrayBuffer(totalBytes);
  const view = new DataView(buf);
  view.setUint32(0, SURFACE_MESH_BINARY_MAGIC, true);
  view.setUint32(4, SURFACE_MESH_BINARY_VERSION, true);
  view.setUint32(8, vCount, true);
  view.setUint32(12, iCount, true);
  view.setUint32(16, hasValues ? 1 : 0, true);

  let off = 20;
  for (let i = 0; i < vCount; i += 1) {
    const v = vertices[i]!;
    view.setFloat32(off, v[0], true);
    view.setFloat32(off + 4, v[1], true);
    view.setFloat32(off + 8, v[2], true);
    off += 12;
  }
  for (let i = 0; i < iCount; i += 1) {
    view.setUint32(off, indices[i]!, true);
    off += 4;
  }
  if (hasValues && values) {
    for (let i = 0; i < vCount; i += 1) {
      view.setFloat32(off, values[i]!, true);
      off += 4;
    }
  }
  return buf;
}

/**
 * Parses compact binary surface meshes (`PMES` v1 header OR compact headerless `[u32 vCount, u32 iCount, f32[v*3], u32[i]]`).
 */
export function parseSurfaceMeshBinary(buffer: ArrayBuffer): ParsedSurfaceMeshData {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 8) {
    throw new Error("Binary surface mesh buffer is too small");
  }
  const view = new DataView(buffer);
  const firstWord = view.getUint32(0, true);

  let vCount = 0;
  let iCount = 0;
  let hasValues = false;
  let off = 0;

  if (firstWord === SURFACE_MESH_BINARY_MAGIC) {
    if (buffer.byteLength < 20) {
      throw new Error("Truncated PMES binary surface mesh header");
    }
    const version = view.getUint32(4, true);
    if (version !== SURFACE_MESH_BINARY_VERSION) {
      throw new Error(`Unsupported PMES binary surface mesh version: ${version}`);
    }
    vCount = view.getUint32(8, true);
    iCount = view.getUint32(12, true);
    const flags = view.getUint32(16, true);
    hasValues = (flags & 1) !== 0;
    off = 20;
  } else {
    vCount = firstWord;
    iCount = view.getUint32(4, true);
    off = 8;
  }

  const requiredBytes = off + vCount * 12 + iCount * 4 + (hasValues ? vCount * 4 : 0);
  if (vCount > 2_000_000 || iCount > 6_000_000 || requiredBytes > buffer.byteLength) {
    throw new Error(`Binary surface mesh dimensions (${vCount} verts, ${iCount} indices) exceed buffer size ${buffer.byteLength}`);
  }

  const vertices: [number, number, number][] = [];
  for (let i = 0; i < vCount; i += 1) {
    const lon = view.getFloat32(off, true);
    const lat = view.getFloat32(off + 4, true);
    const elevM = view.getFloat32(off + 8, true);
    off += 12;
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || !Number.isFinite(elevM)) {
      throw new Error(`Non-finite vertex coordinate in binary surface mesh at index ${i}`);
    }
    vertices.push([lon, lat, elevM]);
  }

  const triLen = iCount - (iCount % 3);
  const indices = new Uint32Array(triLen);
  for (let i = 0; i < triLen; i += 1) {
    const idx = view.getUint32(off, true);
    off += 4;
    if (idx >= vCount) {
      throw new Error(`Binary surface mesh index ${idx} out of bounds (${vCount})`);
    }
    indices[i] = idx;
  }
  // Skip any trailing non-multiple-of-3 indices before reading values
  off += (iCount - triLen) * 4;

  let values: Float32Array | null = null;
  if (hasValues) {
    values = new Float32Array(vCount);
    for (let i = 0; i < vCount; i += 1) {
      values[i] = view.getFloat32(off, true);
      off += 4;
    }
  }
  return { vertices, indices, values };
}

/**
 * Parses a georeferenced `.glb` binary glTF 2.0 scene into a geographic `ParsedSurfaceMeshData`
 * using the right-handed ENU anchor so it integrates with depthClip, colorRamp, wireframe, and sampleSubsurface.
 */
export function parseSurfaceMeshGlb(
  buffer: ArrayBuffer,
  anchor?: SurfaceMeshAnchor,
  radiusKm = EARTH_MEAN_RADIUS_KM,
): ParsedSurfaceMeshData {
  const scene = parseGlb(buffer);
  const lat = anchor?.lat ?? 0;
  const lon = anchor?.lon ?? 0;
  const altM = anchor?.altM ?? 0;
  const headingDeg = anchor?.headingDeg ?? 0;
  const pitchDeg = anchor?.pitchDeg ?? 0;
  const rollDeg = anchor?.rollDeg ?? 0;
  const scale = anchor?.scale ?? 1;
  const sx = Array.isArray(scale) ? scale[0] : (scale as number);
  const sy = Array.isArray(scale) ? scale[1] : (scale as number);
  const sz = Array.isArray(scale) ? scale[2] : (scale as number);

  const basis = buildRightHandedEnuBasis(lat, lon, headingDeg, pitchDeg, rollDeg);
  const originBodyKm = geoToBodyFixedKm(lon, lat, altM, radiusKm);

  const vertices: [number, number, number][] = [];
  const indicesArr: number[] = [];

  for (const prim of scene.primitives) {
    const baseIdx = vertices.length;
    for (let v = 0; v < prim.vertexCount; v += 1) {
      const lx = (prim.positions[v * 3] ?? 0) * sx * 0.001;
      const ly = (prim.positions[v * 3 + 1] ?? 0) * sy * 0.001;
      const lz = (prim.positions[v * 3 + 2] ?? 0) * sz * 0.001;
      const worldBody: Vec3d = {
        x: originBodyKm.x + basis.east.x * lx + basis.up.x * ly + basis.south.x * lz,
        y: originBodyKm.y + basis.east.y * lx + basis.up.y * ly + basis.south.y * lz,
        z: originBodyKm.z + basis.east.z * lx + basis.up.z * ly + basis.south.z * lz,
      };
      const geo = bodyFixedKmToGeo(worldBody, radiusKm);
      vertices.push([geo.lonDeg, geo.latDeg, geo.elevM]);
    }
    for (let i = 0; i + 2 < prim.indices.length; i += 3) {
      indicesArr.push(
        baseIdx + (prim.indices[i] ?? 0),
        baseIdx + (prim.indices[i + 1] ?? 0),
        baseIdx + (prim.indices[i + 2] ?? 0),
      );
    }
  }
  return { vertices, indices: new Uint32Array(indicesArr), values: null };
}

/**
 * Builds anchor-relative Float32 WebGL2 vertex buffers, smooth area-weighted per-vertex normals,
 * color-ramp vertex colors, and deduplicated wireframe edge indices for a subsurface `SurfaceMeshSpec`.
 */
export function buildSurfaceMeshBuffers(
  data: ParsedSurfaceMeshData,
  spec: Pick<SurfaceMeshSpec, "color" | "colorRamp">,
  modeState: Pick<SubsurfaceModeState, "datumOffsetM" | "verticalExaggeration">,
  radiusKm = EARTH_MEAN_RADIUS_KM,
): AnchorRelativeMeshBuffers | null {
  const vCount = data.vertices.length;
  const triLen = data.indices.length - (data.indices.length % 3);
  if (vCount < 3 || triLen < 3) {
    return null;
  }

  const absPositions = new Float64Array(vCount * 3);
  let sumX = 0;
  let sumY = 0;
  let sumZ = 0;
  let west = Number.POSITIVE_INFINITY;
  let south = Number.POSITIVE_INFINITY;
  let east = Number.NEGATIVE_INFINITY;
  let north = Number.NEGATIVE_INFINITY;

  for (let i = 0; i < vCount; i += 1) {
    const [lon, lat, rawElevM] = data.vertices[i]!;
    if (lon < west) west = lon;
    if (lon > east) east = lon;
    if (lat < south) south = lat;
    if (lat > north) north = lat;
    const effElevM = computeEffectiveSubsurfaceElevM(rawElevM, modeState);
    const p = geoToBodyFixedKm(lon, lat, effElevM, radiusKm);
    absPositions[i * 3] = p.x;
    absPositions[i * 3 + 1] = p.y;
    absPositions[i * 3 + 2] = p.z;
    sumX += p.x;
    sumY += p.y;
    sumZ += p.z;
  }

  const anchorLocalKm: Vec3d = { x: sumX / vCount, y: sumY / vCount, z: sumZ / vCount };
  const localPositionsKm = new Float64Array(vCount * 3);
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;

  for (let i = 0; i < vCount; i += 1) {
    const lx = absPositions[i * 3]! - anchorLocalKm.x;
    const ly = absPositions[i * 3 + 1]! - anchorLocalKm.y;
    const lz = absPositions[i * 3 + 2]! - anchorLocalKm.z;
    localPositionsKm[i * 3] = lx;
    localPositionsKm[i * 3 + 1] = ly;
    localPositionsKm[i * 3 + 2] = lz;
    if (lx < minX) minX = lx;
    if (ly < minY) minY = ly;
    if (lz < minZ) minZ = lz;
    if (lx > maxX) maxX = lx;
    if (ly > maxY) maxY = ly;
    if (lz > maxZ) maxZ = lz;
  }

  // Area-weighted smooth per-vertex normals + deduplicated wireframe edge list
  const normals = new Float64Array(vCount * 3);
  const edgeSet = new Set<string>();
  const wireList: number[] = [];
  const addEdge = (a: number, b: number): void => {
    const lo = a < b ? a : b;
    const hi = a < b ? b : a;
    const key = `${lo}:${hi}`;
    if (!edgeSet.has(key)) {
      edgeSet.add(key);
      wireList.push(lo, hi);
    }
  };

  for (let i = 0; i < triLen; i += 3) {
    const i0 = data.indices[i]!;
    const i1 = data.indices[i + 1]!;
    const i2 = data.indices[i + 2]!;
    addEdge(i0, i1);
    addEdge(i1, i2);
    addEdge(i2, i0);

    const p0x = localPositionsKm[i0 * 3]!;
    const p0y = localPositionsKm[i0 * 3 + 1]!;
    const p0z = localPositionsKm[i0 * 3 + 2]!;
    const e1x = localPositionsKm[i1 * 3]! - p0x;
    const e1y = localPositionsKm[i1 * 3 + 1]! - p0y;
    const e1z = localPositionsKm[i1 * 3 + 2]! - p0z;
    const e2x = localPositionsKm[i2 * 3]! - p0x;
    const e2y = localPositionsKm[i2 * 3 + 1]! - p0y;
    const e2z = localPositionsKm[i2 * 3 + 2]! - p0z;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;

    normals[i0 * 3] = normals[i0 * 3]! + nx;
    normals[i0 * 3 + 1] = normals[i0 * 3 + 1]! + ny;
    normals[i0 * 3 + 2] = normals[i0 * 3 + 2]! + nz;
    normals[i1 * 3] = normals[i1 * 3]! + nx;
    normals[i1 * 3 + 1] = normals[i1 * 3 + 1]! + ny;
    normals[i1 * 3 + 2] = normals[i1 * 3 + 2]! + nz;
    normals[i2 * 3] = normals[i2 * 3]! + nx;
    normals[i2 * 3 + 1] = normals[i2 * 3 + 1]! + ny;
    normals[i2 * 3 + 2] = normals[i2 * 3 + 2]! + nz;
  }

  const baseColor = parseRgbaColor(spec.color, [0.32, 0.72, 0.94, 1.0]);
  const vertexData = new Float32Array(vCount * 11);
  const useValueRamp = spec.colorRamp?.mode === "value" && data.values !== null;

  for (let i = 0; i < vCount; i += 1) {
    const [lon, lat, rawElevM] = data.vertices[i]!;
    let nx = normals[i * 3]!;
    let ny = normals[i * 3 + 1]!;
    let nz = normals[i * 3 + 2]!;
    const nLen = Math.hypot(nx, ny, nz);
    if (nLen > 1e-12) {
      nx /= nLen;
      ny /= nLen;
      nz /= nLen;
    } else {
      const radial = latLonToLocalUnit(lon, lat);
      nx = radial.x;
      ny = radial.y;
      nz = radial.z;
    }

    const rampVal = useValueRamp ? (data.values![i] ?? rawElevM) : rawElevM;
    const rgba = spec.colorRamp ? sampleColorRamp(spec.colorRamp, rampVal, baseColor) : baseColor;

    const o = i * 11;
    vertexData[o] = localPositionsKm[i * 3]!;
    vertexData[o + 1] = localPositionsKm[i * 3 + 1]!;
    vertexData[o + 2] = localPositionsKm[i * 3 + 2]!;
    vertexData[o + 3] = nx;
    vertexData[o + 4] = ny;
    vertexData[o + 5] = nz;
    vertexData[o + 6] = rgba[0];
    vertexData[o + 7] = rgba[1];
    vertexData[o + 8] = rgba[2];
    vertexData[o + 9] = rgba[3];
    vertexData[o + 10] = rawElevM;
  }

  return {
    anchorLocalKm,
    vertexData,
    vertexCount: vCount,
    triangleIndices: triLen === data.indices.length ? data.indices : data.indices.subarray(0, triLen),
    wireframeIndices: new Uint32Array(wireList),
    boundsMinKm: [minX, minY, minZ],
    boundsMaxKm: [maxX, maxY, maxZ],
    geoBounds: [west, south, east, north],
    localPositionsKm,
  };
}

/**
 * Great-circle surface arc distance in meters between two geographic points.
 */
export function haversineDistanceM(lonA: number, latA: number, lonB: number, latB: number, radiusKm = EARTH_MEAN_RADIUS_KM): number {
  const dLat = (latB - latA) * DEG2RAD;
  const dLon = (lonB - lonA) * DEG2RAD;
  const a =
    Math.sin(dLat * 0.5) * Math.sin(dLat * 0.5) +
    Math.cos(latA * DEG2RAD) * Math.cos(latB * DEG2RAD) * Math.sin(dLon * 0.5) * Math.sin(dLon * 0.5);
  const c = 2 * Math.atan2(Math.sqrt(Math.max(0, a)), Math.sqrt(Math.max(0, 1 - a)));
  return radiusKm * 1000 * c;
}

/**
 * Builds a vertical subdivided ribbon strip along `spec.positions` between `topElevM` and `bottomElevM`,
 * UV-mapped horizontally by cumulative arc length (0..1) and vertically (0 = topElevM -> 1 = bottomElevM).
 */
export function buildCurtainBuffers(
  spec: Pick<CurtainLayerSpec, "positions" | "topElevM" | "bottomElevM">,
  modeState: Pick<SubsurfaceModeState, "datumOffsetM" | "verticalExaggeration">,
  radiusKm = EARTH_MEAN_RADIUS_KM,
): CurtainMeshBuffers | null {
  const rawPts: [number, number][] = [];
  for (const pos of spec.positions) {
    if (Array.isArray(pos) && pos.length >= 2 && Number.isFinite(pos[0]) && Number.isFinite(pos[1])) {
      rawPts.push([pos[0], pos[1]]);
    }
  }
  if (rawPts.length < 2) {
    return null;
  }

  // Gently subdivide long segments (> 25 km) so curtain ribbon hugs Earth curvature cleanly
  const trace: [number, number][] = [rawPts[0]!];
  const cumDist: number[] = [0];
  let totalLengthM = 0;
  for (let i = 1; i < rawPts.length; i += 1) {
    const prev = rawPts[i - 1]!;
    const curr = rawPts[i]!;
    const segM = haversineDistanceM(prev[0], prev[1], curr[0], curr[1], radiusKm);
    if (segM < 1e-3) continue;
    const subSteps = Math.max(1, Math.min(32, Math.ceil(segM / 25_000)));
    for (let s = 1; s <= subSteps; s += 1) {
      const f = s / subSteps;
      const lon = prev[0] + (curr[0] - prev[0]) * f;
      const lat = prev[1] + (curr[1] - prev[1]) * f;
      totalLengthM += segM / subSteps;
      trace.push([lon, lat]);
      cumDist.push(totalLengthM);
    }
  }
  if (trace.length < 2 || totalLengthM <= 0) {
    return null;
  }

  const topRaw = Number.isFinite(spec.topElevM) ? spec.topElevM : 0;
  const botRaw = Number.isFinite(spec.bottomElevM) ? spec.bottomElevM : -1000;
  const topEff = computeEffectiveSubsurfaceElevM(topRaw, modeState);
  const botEff = computeEffectiveSubsurfaceElevM(botRaw, modeState);

  const cols = trace.length;
  const vCount = cols * 2;
  const absPositions = new Float64Array(vCount * 3);
  let sumX = 0;
  let sumY = 0;
  let sumZ = 0;

  for (let i = 0; i < cols; i += 1) {
    const [lon, lat] = trace[i]!;
    const topP = geoToBodyFixedKm(lon, lat, topEff, radiusKm);
    const botP = geoToBodyFixedKm(lon, lat, botEff, radiusKm);
    const tOff = i * 2 * 3;
    const bOff = (i * 2 + 1) * 3;
    absPositions[tOff] = topP.x;
    absPositions[tOff + 1] = topP.y;
    absPositions[tOff + 2] = topP.z;
    absPositions[bOff] = botP.x;
    absPositions[bOff + 1] = botP.y;
    absPositions[bOff + 2] = botP.z;
    sumX += topP.x + botP.x;
    sumY += topP.y + botP.y;
    sumZ += topP.z + botP.z;
  }

  const anchorLocalKm: Vec3d = { x: sumX / vCount, y: sumY / vCount, z: sumZ / vCount };
  const localPositionsKm = new Float64Array(vCount * 3);
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;

  for (let i = 0; i < vCount; i += 1) {
    const lx = absPositions[i * 3]! - anchorLocalKm.x;
    const ly = absPositions[i * 3 + 1]! - anchorLocalKm.y;
    const lz = absPositions[i * 3 + 2]! - anchorLocalKm.z;
    localPositionsKm[i * 3] = lx;
    localPositionsKm[i * 3 + 1] = ly;
    localPositionsKm[i * 3 + 2] = lz;
    if (lx < minX) minX = lx;
    if (ly < minY) minY = ly;
    if (lz < minZ) minZ = lz;
    if (lx > maxX) maxX = lx;
    if (ly > maxY) maxY = ly;
    if (lz > maxZ) maxZ = lz;
  }

  const vertexData = new Float32Array(vCount * 9);
  for (let i = 0; i < cols; i += 1) {
    const [lon, lat] = trace[i]!;
    const u = cumDist[i]! / totalLengthM;
    const radial = latLonToLocalUnit(lon, lat);
    const iPrev = Math.max(0, i - 1);
    const iNext = Math.min(cols - 1, i + 1);
    const tan: Vec3d = {
      x: localPositionsKm[iNext * 6]! - localPositionsKm[iPrev * 6]!,
      y: localPositionsKm[iNext * 6 + 1]! - localPositionsKm[iPrev * 6 + 1]!,
      z: localPositionsKm[iNext * 6 + 2]! - localPositionsKm[iPrev * 6 + 2]!,
    };
    const norm = vec3Normalize(vec3Cross(tan, radial));

    // Top vertex (v = 0)
    const vt = i * 2;
    const ot = vt * 9;
    vertexData[ot] = localPositionsKm[vt * 3]!;
    vertexData[ot + 1] = localPositionsKm[vt * 3 + 1]!;
    vertexData[ot + 2] = localPositionsKm[vt * 3 + 2]!;
    vertexData[ot + 3] = norm.x;
    vertexData[ot + 4] = norm.y;
    vertexData[ot + 5] = norm.z;
    vertexData[ot + 6] = u;
    vertexData[ot + 7] = 0;
    vertexData[ot + 8] = topRaw;

    // Bottom vertex (v = 1)
    const vb = vt + 1;
    const ob = vb * 9;
    vertexData[ob] = localPositionsKm[vb * 3]!;
    vertexData[ob + 1] = localPositionsKm[vb * 3 + 1]!;
    vertexData[ob + 2] = localPositionsKm[vb * 3 + 2]!;
    vertexData[ob + 3] = norm.x;
    vertexData[ob + 4] = norm.y;
    vertexData[ob + 5] = norm.z;
    vertexData[ob + 6] = u;
    vertexData[ob + 7] = 1;
    vertexData[ob + 8] = botRaw;
  }

  const quadCount = cols - 1;
  const triangleIndices = new Uint32Array(quadCount * 6);
  let iOff = 0;
  for (let i = 0; i < quadCount; i += 1) {
    const t0 = i * 2;
    const b0 = t0 + 1;
    const t1 = t0 + 2;
    const b1 = t0 + 3;
    triangleIndices[iOff++] = t0;
    triangleIndices[iOff++] = b0;
    triangleIndices[iOff++] = t1;
    triangleIndices[iOff++] = t1;
    triangleIndices[iOff++] = b0;
    triangleIndices[iOff++] = b1;
  }

  return {
    anchorLocalKm,
    vertexData,
    vertexCount: vCount,
    triangleIndices,
    boundsMinKm: [minX, minY, minZ],
    boundsMaxKm: [maxX, maxY, maxZ],
    localPositionsKm,
    columnDistancesM: new Float64Array(cumDist),
    columnLonLat: trace,
    totalLengthM,
    topElevM: topRaw,
    bottomElevM: botRaw,
  };
}

/**
 * Parallel-transport (Bishop) frame propagation along an arbitrary 3D polyline.
 * Guarantees twist-free orthonormal (normal, binormal) frames with zero gimbal-lock flips
 * even on strictly vertical boreholes or sharp horizontal kick-offs!
 */
export function computeParallelTransportFrames(
  points: readonly Vec3d[],
): { readonly tangents: readonly Vec3d[]; readonly normals: readonly Vec3d[]; readonly binormals: readonly Vec3d[] } {
  const n = points.length;
  const tangents: Vec3d[] = [];
  const normals: Vec3d[] = [];
  const binormals: Vec3d[] = [];
  if (n < 2) {
    return { tangents, normals, binormals };
  }

  for (let i = 0; i < n; i += 1) {
    const prev = points[Math.max(0, i - 1)]!;
    const next = points[Math.min(n - 1, i + 1)]!;
    let t = vec3Sub(next, prev);
    if (vec3Length(t) < 1e-12) {
      t = i > 0 ? tangents[i - 1]! : { x: 0, y: 0, z: -1 };
    } else {
      t = vec3Normalize(t);
    }
    tangents.push(t);
  }

  const t0 = tangents[0]!;
  const ref: Vec3d = Math.abs(t0.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
  const n0 = vec3Normalize(vec3Cross(ref, t0));
  const b0 = vec3Normalize(vec3Cross(t0, n0));
  normals.push(n0);
  binormals.push(b0);

  for (let i = 1; i < n; i += 1) {
    const prevT = tangents[i - 1]!;
    const currT = tangents[i]!;
    let nextN = normals[i - 1]!;
    const axis = vec3Cross(prevT, currT);
    const axisLen = vec3Length(axis);
    if (axisLen > 1e-10) {
      const k = vec3Scale(axis, 1 / axisLen);
      const cosTheta = Math.max(-1, Math.min(1, vec3Dot(prevT, currT)));
      const sinTheta = Math.min(1, axisLen);
      // Rodrigues' rotation formula rotating prevN onto plane perpendicular to currT
      const kCrossN = vec3Cross(k, nextN);
      const kDotN = vec3Dot(k, nextN);
      nextN = {
        x: nextN.x * cosTheta + kCrossN.x * sinTheta + k.x * kDotN * (1 - cosTheta),
        y: nextN.y * cosTheta + kCrossN.y * sinTheta + k.y * kDotN * (1 - cosTheta),
        z: nextN.z * cosTheta + kCrossN.z * sinTheta + k.z * kDotN * (1 - cosTheta),
      };
    }
    // Gram-Schmidt re-orthogonalization guarantees exact unit perpendicular frame
    const proj = vec3Dot(nextN, currT);
    nextN = vec3Normalize(vec3Sub(nextN, vec3Scale(currT, proj)));
    const nextB = vec3Normalize(vec3Cross(currT, nextN));
    normals.push(nextN);
    binormals.push(nextB);
  }

  return { tangents, normals, binormals };
}

/**
 * Generates smooth 3D cylindrical tube geometry via parallel-transport frames in Float64
 * body-fixed RTC space, supporting negative elevations down to -10,000 m+, per-vertex color ramps,
 * measured depth tracking, and exact depthClip elevation interpolation.
 */
export function buildTubularPathBuffers(
  spec: TubularPathSpec,
  modeState: Pick<SubsurfaceModeState, "datumOffsetM" | "verticalExaggeration">,
  sampleGroundElevM?: (latDeg: number, lonDeg: number) => number | null,
  radiusKmPlanet = EARTH_MEAN_RADIUS_KM,
): TubularPathBuffers | null {
  const geoPts: [number, number, number][] = [];
  const rawIndices: number[] = [];
  for (let i = 0; i < spec.positions.length; i += 1) {
    const pos = spec.positions[i]!;
    if (
      Array.isArray(pos) &&
      pos.length >= 3 &&
      Number.isFinite(pos[0]) &&
      Number.isFinite(pos[1]) &&
      Number.isFinite(pos[2])
    ) {
      geoPts.push([pos[0], pos[1], pos[2]]);
      rawIndices.push(i);
    }
  }
  if (geoPts.length < 2) {
    return null;
  }

  const radiusM = typeof spec.radiusM === "number" && Number.isFinite(spec.radiusM) && spec.radiusM > 0 ? spec.radiusM : 5;
  const tubeRadiusKm = radiusM / 1000;
  const segs = Math.max(4, Math.min(32, Math.floor(spec.radialSegments ?? 10)));
  const altMode = spec.altitudeMode ?? "absolute";

  const absPts: Vec3d[] = [];
  const resolvedElevsM: number[] = [];
  let sumX = 0;
  let sumY = 0;
  let sumZ = 0;

  for (const [lon, lat, zM] of geoPts) {
    const groundM = altMode === "relativeToGround" ? (sampleGroundElevM?.(lat, lon) ?? 0) : 0;
    const rawElevM = altMode === "relativeToGround" ? groundM + zM : zM;
    resolvedElevsM.push(rawElevM);
    const effElevM = computeEffectiveSubsurfaceElevM(rawElevM, modeState);
    const p = geoToBodyFixedKm(lon, lat, effElevM, radiusKmPlanet);
    absPts.push(p);
    sumX += p.x;
    sumY += p.y;
    sumZ += p.z;
  }

  const nPts = absPts.length;
  const anchorLocalKm: Vec3d = { x: sumX / nPts, y: sumY / nPts, z: sumZ / nPts };
  const localPts: Vec3d[] = absPts.map((p) => vec3Sub(p, anchorLocalKm));
  const centerlineLocalKm = new Float64Array(nPts * 3);
  const measuredDepthsM = new Float64Array(nPts);

  let mdM = 0;
  for (let i = 0; i < nPts; i += 1) {
    const p = localPts[i]!;
    centerlineLocalKm[i * 3] = p.x;
    centerlineLocalKm[i * 3 + 1] = p.y;
    centerlineLocalKm[i * 3 + 2] = p.z;
    if (i > 0) {
      // Measured depth in true unexaggerated physical meters
      const prevGeo = geoPts[i - 1]!;
      const currGeo = geoPts[i]!;
      const horizM = haversineDistanceM(prevGeo[0], prevGeo[1], currGeo[0], currGeo[1], radiusKmPlanet);
      const dzM = resolvedElevsM[i]! - resolvedElevsM[i - 1]!;
      mdM += Math.hypot(horizM, dzM);
    }
    measuredDepthsM[i] = mdM;
  }

  const { normals, binormals } = computeParallelTransportFrames(localPts);
  const baseColor = parseRgbaColor(spec.color, [0.98, 0.72, 0.22, 1.0]);
  const ringStride = segs + 1;
  const vCount = nPts * ringStride;
  const vertexData = new Float32Array(vCount * 11);

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;

  for (let i = 0; i < nPts; i += 1) {
    const c = localPts[i]!;
    const nVec = normals[i]!;
    const bVec = binormals[i]!;
    const rawElevM = resolvedElevsM[i]!;
    const origIdx = rawIndices[i]!;

    let rgba: readonly [number, number, number, number] = baseColor;
    const explicitCol = spec.vertexColors?.[origIdx];
    if (typeof explicitCol === "string" && explicitCol.length > 0) {
      rgba = parseRgbaColor(explicitCol, baseColor);
    } else if (spec.colorRamp) {
      const rampVal =
        spec.colorRamp.mode === "value" && spec.vertexValues && Number.isFinite(spec.vertexValues[origIdx])
          ? spec.vertexValues[origIdx]!
          : rawElevM;
      rgba = sampleColorRamp(spec.colorRamp, rampVal, baseColor);
    }

    for (let s = 0; s <= segs; s += 1) {
      const theta = (s / segs) * Math.PI * 2;
      const ct = Math.cos(theta);
      const st = Math.sin(theta);
      const nx = nVec.x * ct + bVec.x * st;
      const ny = nVec.y * ct + bVec.y * st;
      const nz = nVec.z * ct + bVec.z * st;
      const px = c.x + nx * tubeRadiusKm;
      const py = c.y + ny * tubeRadiusKm;
      const pz = c.z + nz * tubeRadiusKm;

      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (pz < minZ) minZ = pz;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
      if (pz > maxZ) maxZ = pz;

      const o = (i * ringStride + s) * 11;
      vertexData[o] = px;
      vertexData[o + 1] = py;
      vertexData[o + 2] = pz;
      vertexData[o + 3] = nx;
      vertexData[o + 4] = ny;
      vertexData[o + 5] = nz;
      vertexData[o + 6] = rgba[0];
      vertexData[o + 7] = rgba[1];
      vertexData[o + 8] = rgba[2];
      vertexData[o + 9] = rgba[3];
      vertexData[o + 10] = rawElevM;
    }
  }

  const triangleIndices = new Uint32Array((nPts - 1) * segs * 6);
  let iOff = 0;
  for (let i = 0; i < nPts - 1; i += 1) {
    const row0 = i * ringStride;
    const row1 = (i + 1) * ringStride;
    for (let s = 0; s < segs; s += 1) {
      const a = row0 + s;
      const b = row0 + s + 1;
      const c = row1 + s;
      const d = row1 + s + 1;
      triangleIndices[iOff++] = a;
      triangleIndices[iOff++] = c;
      triangleIndices[iOff++] = b;
      triangleIndices[iOff++] = b;
      triangleIndices[iOff++] = c;
      triangleIndices[iOff++] = d;
    }
  }

  const resolvedGeo: [number, number, number][] = geoPts.map((g, idx) => [g[0], g[1], resolvedElevsM[idx]!]);

  return {
    anchorLocalKm,
    vertexData,
    vertexCount: vCount,
    triangleIndices,
    boundsMinKm: [minX, minY, minZ],
    boundsMaxKm: [maxX, maxY, maxZ],
    centerlineLocalKm,
    centerlineGeo: resolvedGeo,
    measuredDepthsM,
    radiusKm: tubeRadiusKm,
    radiusM,
  };
}

/**
 * Exact double-sided Möller–Trumbore ray-triangle intersection in Float64.
 */
export function intersectRayTriangle(
  origin: Vec3d,
  dir: Vec3d,
  v0: Vec3d,
  v1: Vec3d,
  v2: Vec3d,
): { readonly t: number; readonly u: number; readonly v: number; readonly w: number } | null {
  const e1 = vec3Sub(v1, v0);
  const e2 = vec3Sub(v2, v0);
  const h = vec3Cross(dir, e2);
  const a = vec3Dot(e1, h);
  if (Math.abs(a) < 1e-12) {
    return null;
  }
  const f = 1 / a;
  const s = vec3Sub(origin, v0);
  const u = f * vec3Dot(s, h);
  if (u < -1e-6 || u > 1 + 1e-6) {
    return null;
  }
  const q = vec3Cross(s, e1);
  const v = f * vec3Dot(dir, q);
  if (v < -1e-6 || u + v > 1 + 1e-6) {
    return null;
  }
  const t = f * vec3Dot(e2, q);
  if (t <= 1e-6) {
    return null;
  }
  const cu = Math.max(0, Math.min(1, u));
  const cv = Math.max(0, Math.min(1 - cu, v));
  return { t, u: cu, v: cv, w: 1 - cu - cv };
}

function intersectRayAabbLocal(
  origin: Vec3d,
  dir: Vec3d,
  bMin: readonly [number, number, number],
  bMax: readonly [number, number, number],
  pad = 0,
): boolean {
  let tMin = -Infinity;
  let tMax = Infinity;
  const axes: readonly [number, number, number, number][] = [
    [origin.x, dir.x, bMin[0] - pad, bMax[0] + pad],
    [origin.y, dir.y, bMin[1] - pad, bMax[1] + pad],
    [origin.z, dir.z, bMin[2] - pad, bMax[2] + pad],
  ];
  for (const [o, d, lo, hi] of axes) {
    if (Math.abs(d) < 1e-12) {
      if (o < lo || o > hi) return false;
    } else {
      let t1 = (lo - o) / d;
      let t2 = (hi - o) / d;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
      if (t1 > tMin) tMin = t1;
      if (t2 < tMax) tMax = t2;
      if (tMin > tMax) return false;
    }
  }
  return tMax >= 0;
}

/**
 * Transforms a world-space ray (eyeKm, rayDirWorld) into anchor-relative Earth body-fixed space.
 */
export function worldRayToAnchorLocalRay(
  eyeKm: Vec3d,
  rayDirWorld: Vec3d,
  bodyPosKm: Vec3d,
  basis: Basis3d,
  anchorLocalKm: Vec3d,
): { readonly origin: Vec3d; readonly dir: Vec3d } {
  const eyeLocal = worldToLocalDirection(vec3Sub(eyeKm, bodyPosKm), basis);
  const origin = vec3Sub(eyeLocal, anchorLocalKm);
  const dir = vec3Normalize(worldToLocalDirection(rayDirWorld, basis));
  return { origin, dir };
}

/**
 * Exact ray-triangle picking against a subsurface `SurfaceMesh` in anchor-relative body-fixed space.
 */
export function pickSurfaceMeshRay(
  rayOriginLocal: Vec3d,
  rayDirLocal: Vec3d,
  data: ParsedSurfaceMeshData,
  buffers: AnchorRelativeMeshBuffers,
  depthClip?: DepthClipConfig | null,
): SubsurfaceRayHit | null {
  if (!intersectRayAabbLocal(rayOriginLocal, rayDirLocal, buffers.boundsMinKm, buffers.boundsMaxKm, 0.01)) {
    return null;
  }
  let bestHit: SubsurfaceRayHit | null = null;
  const pos = buffers.localPositionsKm;
  const indices = buffers.triangleIndices;

  for (let i = 0; i + 2 < indices.length; i += 3) {
    const i0 = indices[i]!;
    const i1 = indices[i + 1]!;
    const i2 = indices[i + 2]!;
    const v0: Vec3d = { x: pos[i0 * 3]!, y: pos[i0 * 3 + 1]!, z: pos[i0 * 3 + 2]! };
    const v1: Vec3d = { x: pos[i1 * 3]!, y: pos[i1 * 3 + 1]!, z: pos[i1 * 3 + 2]! };
    const v2: Vec3d = { x: pos[i2 * 3]!, y: pos[i2 * 3 + 1]!, z: pos[i2 * 3 + 2]! };
    const hit = intersectRayTriangle(rayOriginLocal, rayDirLocal, v0, v1, v2);
    if (!hit || (bestHit && hit.t >= bestHit.tKm)) {
      continue;
    }
    const g0 = data.vertices[i0]!;
    const g1 = data.vertices[i1]!;
    const g2 = data.vertices[i2]!;
    const lonDeg = hit.w * g0[0] + hit.u * g1[0] + hit.v * g2[0];
    const latDeg = hit.w * g0[1] + hit.u * g1[1] + hit.v * g2[1];
    const elevM = hit.w * g0[2] + hit.u * g1[2] + hit.v * g2[2];
    if (!isElevationWithinDepthClip(elevM, depthClip)) {
      continue;
    }
    const value = data.values
      ? hit.w * (data.values[i0] ?? 0) + hit.u * (data.values[i1] ?? 0) + hit.v * (data.values[i2] ?? 0)
      : null;
    bestHit = { tKm: hit.t, lonDeg, latDeg, elevM, value };
  }
  return bestHit;
}

/**
 * Exact ray-quad picking against a vertical curtain layer, returning exact `elevM` and `distanceM`.
 */
export function pickCurtainRay(
  rayOriginLocal: Vec3d,
  rayDirLocal: Vec3d,
  buffers: CurtainMeshBuffers,
  depthClip?: DepthClipConfig | null,
  liveMask?: NormalizedCurtainLiveMask,
): SubsurfaceRayHit | null {
  if (!intersectRayAabbLocal(rayOriginLocal, rayDirLocal, buffers.boundsMinKm, buffers.boundsMaxKm, 0.01)) {
    return null;
  }
  let bestHit: SubsurfaceRayHit | null = null;
  const pos = buffers.localPositionsKm;
  const indices = buffers.triangleIndices;

  for (let i = 0; i + 2 < indices.length; i += 3) {
    const i0 = indices[i]!;
    const i1 = indices[i + 1]!;
    const i2 = indices[i + 2]!;
    const v0: Vec3d = { x: pos[i0 * 3]!, y: pos[i0 * 3 + 1]!, z: pos[i0 * 3 + 2]! };
    const v1: Vec3d = { x: pos[i1 * 3]!, y: pos[i1 * 3 + 1]!, z: pos[i1 * 3 + 2]! };
    const v2: Vec3d = { x: pos[i2 * 3]!, y: pos[i2 * 3 + 1]!, z: pos[i2 * 3 + 2]! };
    const hit = intersectRayTriangle(rayOriginLocal, rayDirLocal, v0, v1, v2);
    if (!hit || (bestHit && hit.t >= bestHit.tKm)) {
      continue;
    }

    const u0 = buffers.vertexData[i0 * 9 + 6]!;
    const v0Uv = buffers.vertexData[i0 * 9 + 7]!;
    const u1 = buffers.vertexData[i1 * 9 + 6]!;
    const v1Uv = buffers.vertexData[i1 * 9 + 7]!;
    const u2 = buffers.vertexData[i2 * 9 + 6]!;
    const v2Uv = buffers.vertexData[i2 * 9 + 7]!;

    const u = hit.w * u0 + hit.u * u1 + hit.v * u2;
    const v = hit.w * v0Uv + hit.u * v1Uv + hit.v * v2Uv;
    if (liveMask?.enabled) {
      if (u < liveMask.uRange[0] || u > liveMask.uRange[1] || v < liveMask.vRange[0] || v > liveMask.vRange[1]) {
        continue;
      }
    }

    const elevM = buffers.topElevM + (buffers.bottomElevM - buffers.topElevM) * v;
    if (!isElevationWithinDepthClip(elevM, depthClip)) {
      continue;
    }
    const distanceM = u * buffers.totalLengthM;
    const col0 = Math.floor(i0 / 2);
    const col1 = Math.floor(i1 / 2);
    const col2 = Math.floor(i2 / 2);
    const g0 = buffers.columnLonLat[col0]!;
    const g1 = buffers.columnLonLat[col1]!;
    const g2 = buffers.columnLonLat[col2]!;
    const lonDeg = hit.w * g0[0] + hit.u * g1[0] + hit.v * g2[0];
    const latDeg = hit.w * g0[1] + hit.u * g1[1] + hit.v * g2[1];

    bestHit = { tKm: hit.t, lonDeg, latDeg, elevM, distanceM };
  }
  return bestHit;
}

/**
 * Closest distance between a ray (origin + t * dir, t >= 0) and a 3D segment (a -> b).
 */
export function closestRaySegmentDistance(
  rayOrigin: Vec3d,
  rayDir: Vec3d,
  a: Vec3d,
  b: Vec3d,
): { readonly distKm: number; readonly rayT: number; readonly segT: number } {
  const u = rayDir; // unit length
  const v = vec3Sub(b, a);
  const w = vec3Sub(rayOrigin, a);
  const aDot = vec3Dot(u, u);
  const bDot = vec3Dot(u, v);
  const cDot = vec3Dot(v, v);
  const dDot = vec3Dot(u, w);
  const eDot = vec3Dot(v, w);
  const denom = aDot * cDot - bDot * bDot;

  let sc: number;
  let tc: number;

  if (denom < 1e-12) {
    sc = Math.max(0, -dDot / Math.max(1e-12, aDot));
    tc = cDot > 1e-12 ? Math.max(0, Math.min(1, (sc * bDot + eDot) / cDot)) : 0;
  } else {
    sc = (bDot * eDot - cDot * dDot) / denom;
    tc = (aDot * eDot - bDot * dDot) / denom;
    if (tc < 0) {
      tc = 0;
      sc = Math.max(0, -dDot / Math.max(1e-12, aDot));
    } else if (tc > 1) {
      tc = 1;
      sc = Math.max(0, (bDot - dDot) / Math.max(1e-12, aDot));
    } else if (sc < 0) {
      sc = 0;
      tc = Math.max(0, Math.min(1, eDot / Math.max(1e-12, cDot)));
    }
  }

  const pRay = vec3Add(rayOrigin, vec3Scale(u, sc));
  const pSeg = vec3Add(a, vec3Scale(v, tc));
  return { distKm: vec3Length(vec3Sub(pRay, pSeg)), rayT: sc, segT: tc };
}

/**
 * Ray-segment picking against a 3D tubular path, returning exact `elevM` and `measuredDepthM`.
 */
export function pickTubularPathRay(
  rayOriginLocal: Vec3d,
  rayDirLocal: Vec3d,
  buffers: TubularPathBuffers,
  minPickRadiusKm = 0,
  depthClip?: DepthClipConfig | null,
): SubsurfaceRayHit | null {
  const tolKm = Math.max(buffers.radiusKm * 1.35, minPickRadiusKm);
  if (!intersectRayAabbLocal(rayOriginLocal, rayDirLocal, buffers.boundsMinKm, buffers.boundsMaxKm, tolKm)) {
    return null;
  }
  const nPts = buffers.centerlineGeo.length;
  const pts = buffers.centerlineLocalKm;
  let bestHit: SubsurfaceRayHit | null = null;

  for (let i = 0; i + 1 < nPts; i += 1) {
    const a: Vec3d = { x: pts[i * 3]!, y: pts[i * 3 + 1]!, z: pts[i * 3 + 2]! };
    const b: Vec3d = { x: pts[(i + 1) * 3]!, y: pts[(i + 1) * 3 + 1]!, z: pts[(i + 1) * 3 + 2]! };
    const res = closestRaySegmentDistance(rayOriginLocal, rayDirLocal, a, b);
    if (res.rayT <= 1e-6 || res.distKm > tolKm) {
      continue;
    }
    if (bestHit && res.rayT >= bestHit.tKm) {
      continue;
    }
    const ga = buffers.centerlineGeo[i]!;
    const gb = buffers.centerlineGeo[i + 1]!;
    const lonDeg = ga[0] + (gb[0] - ga[0]) * res.segT;
    const latDeg = ga[1] + (gb[1] - ga[1]) * res.segT;
    const elevM = ga[2] + (gb[2] - ga[2]) * res.segT;
    if (!isElevationWithinDepthClip(elevM, depthClip)) {
      continue;
    }
    const mdA = buffers.measuredDepthsM[i]!;
    const mdB = buffers.measuredDepthsM[i + 1]!;
    const measuredDepthM = mdA + (mdB - mdA) * res.segT;
    bestHit = { tKm: res.rayT, lonDeg, latDeg, elevM, measuredDepthM };
  }
  return bestHit;
}

/**
 * Exact 2D barycentric weights for point (px, py) in triangle (a, b, c).
 * Returns null if point is strictly outside the triangle.
 */
export function barycentricInTriangle2D(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
): readonly [number, number, number] | null {
  const v0x = bx - ax;
  const v0y = by - ay;
  const v1x = cx - ax;
  const v1y = cy - ay;
  const denom = v0x * v1y - v1x * v0y;
  if (Math.abs(denom) < 1e-18) {
    return null;
  }
  const v2x = px - ax;
  const v2y = py - ay;
  const inv = 1 / denom;
  const w1 = (v2x * v1y - v1x * v2y) * inv;
  const w2 = (v0x * v2y - v2x * v0y) * inv;
  const w0 = 1 - w1 - w2;
  const eps = -1e-7;
  if (w0 < eps || w1 < eps || w2 < eps) {
    return null;
  }
  const c0 = Math.max(0, w0);
  const c1 = Math.max(0, w1);
  const c2 = Math.max(0, w2);
  const sum = c0 + c1 + c2;
  return sum > 0 ? [c0 / sum, c1 / sum, c2 / sum] : null;
}

export interface SubsurfaceSampleLayerInputs {
  readonly surfaceMeshes: readonly {
    readonly spec: SurfaceMeshSpec;
    readonly data: ParsedSurfaceMeshData | null;
    readonly geoBounds?: readonly [number, number, number, number];
  }[];
  readonly curtains?: readonly {
    readonly spec: CurtainLayerSpec;
    readonly buffers: CurtainMeshBuffers | null;
  }[];
  readonly tubularPaths?: readonly {
    readonly spec: TubularPathSpec;
    readonly buffers: TubularPathBuffers | null;
  }[];
  readonly surfaceElevM: number | null;
  readonly currentTimeMs: number;
  readonly depthClip?: DepthClipConfig | null;
  /** Horizontal matching tolerance in meters for vertical ray intersections against curtains/tubes (default 25 m). */
  readonly linearToleranceM?: number;
}

function pointToSegment2DParam(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): { readonly t: number; readonly closestX: number; readonly closestY: number } {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-18) {
    return { t: 0, closestX: ax, closestY: ay };
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return { t, closestX: ax + t * dx, closestY: ay + t * dy };
}

/**
 * Vertical geographic ray intersection query at `(lat, lon)` testing:
 * 1. Every mounted visible surface mesh (exact barycentric triangle intersection in `(lon, lat)` space),
 * 2. Every visible vertical curtain within horizontal tolerance,
 * 3. Every visible tubular path within `max(radiusM, linearToleranceM)`.
 *
 * Returns `surfaceElevM`, `depthBelowSurfaceM = surfaceElevM - elevM`, and `hits` sorted shallowest-to-deepest.
 */
export function sampleSubsurfaceAtLatLon(
  lat: number,
  lon: number,
  inputs: SubsurfaceSampleLayerInputs,
): SubsurfaceSampleResult {
  const hits: SubsurfaceSampleHit[] = [];
  const { surfaceElevM, currentTimeMs, depthClip } = inputs;
  const tolM = Math.max(1, inputs.linearToleranceM ?? 25);

  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return { lat, lon, surfaceElevM, hits };
  }

  // 1. Surface meshes — exact barycentric interpolation per intersecting triangle
  for (const mesh of inputs.surfaceMeshes) {
    if (mesh.spec.visible === false || !mesh.data) continue;
    if (!isWithinTemporalWindow(currentTimeMs, mesh.spec.visibleFrom, mesh.spec.visibleUntil)) continue;
    if (mesh.geoBounds) {
      const [w, s, e, n] = mesh.geoBounds;
      if (lon < w - 1e-7 || lon > e + 1e-7 || lat < s - 1e-7 || lat > n + 1e-7) {
        continue;
      }
    }
    const { vertices, indices, values } = mesh.data;
    const meshHitElevs: number[] = [];
    for (let i = 0; i + 2 < indices.length; i += 3) {
      const i0 = indices[i]!;
      const i1 = indices[i + 1]!;
      const i2 = indices[i + 2]!;
      const v0 = vertices[i0]!;
      const v1 = vertices[i1]!;
      const v2 = vertices[i2]!;
      const bary = barycentricInTriangle2D(lon, lat, v0[0], v0[1], v1[0], v1[1], v2[0], v2[1]);
      if (!bary) continue;
      const elevM = bary[0] * v0[2] + bary[1] * v1[2] + bary[2] * v2[2];
      if (!isElevationWithinDepthClip(elevM, depthClip)) continue;
      // Deduplicate shared-edge hits within 1 mm on the same mesh
      if (meshHitElevs.some((prev) => Math.abs(prev - elevM) < 1e-3)) continue;
      meshHitElevs.push(elevM);
      const value = values
        ? bary[0] * (values[i0] ?? 0) + bary[1] * (values[i1] ?? 0) + bary[2] * (values[i2] ?? 0)
        : null;
      hits.push({
        layerId: mesh.spec.id,
        kind: "surface-mesh",
        elevM,
        depthBelowSurfaceM: surfaceElevM !== null ? surfaceElevM - elevM : null,
        value,
        properties: mesh.spec.properties ? { ...mesh.spec.properties } : {},
      });
    }
  }

  // 2. Vertical curtains within horizontal tolerance
  if (inputs.curtains) {
    for (const curtain of inputs.curtains) {
      if (curtain.spec.visible === false || !curtain.buffers) continue;
      if (!isWithinTemporalWindow(currentTimeMs, curtain.spec.visibleFrom, curtain.spec.visibleUntil)) continue;
      const trace = curtain.buffers.columnLonLat;
      let bestDistM = Number.POSITIVE_INFINITY;
      let bestAlongM = 0;
      for (let i = 0; i + 1 < trace.length; i += 1) {
        const a = trace[i]!;
        const b = trace[i + 1]!;
        const proj = pointToSegment2DParam(lon, lat, a[0], a[1], b[0], b[1]);
        const dM = haversineDistanceM(lon, lat, proj.closestX, proj.closestY);
        if (dM < bestDistM) {
          bestDistM = dM;
          const d0 = curtain.buffers.columnDistancesM[i]!;
          const d1 = curtain.buffers.columnDistancesM[i + 1]!;
          bestAlongM = d0 + (d1 - d0) * proj.t;
        }
      }
      if (bestDistM <= tolM) {
        const top = curtain.buffers.topElevM;
        const bot = curtain.buffers.bottomElevM;
        const midElev = (top + bot) * 0.5;
        const clampedElev = isElevationWithinDepthClip(midElev, depthClip)
          ? midElev
          : isElevationWithinDepthClip(top, depthClip)
            ? top
            : isElevationWithinDepthClip(bot, depthClip)
              ? bot
              : null;
        if (clampedElev !== null) {
          hits.push({
            layerId: curtain.spec.id,
            kind: "curtain",
            elevM: clampedElev,
            depthBelowSurfaceM: surfaceElevM !== null ? surfaceElevM - clampedElev : null,
            distanceM: bestAlongM,
            properties: {
              ...(curtain.spec.properties ?? {}),
              topElevM: top,
              bottomElevM: bot,
            },
          });
        }
      }
    }
  }

  // 3. Tubular paths within horizontal tolerance (max(radiusM, tolM))
  if (inputs.tubularPaths) {
    for (const tube of inputs.tubularPaths) {
      if (tube.spec.visible === false || !tube.buffers) continue;
      if (!isWithinTemporalWindow(currentTimeMs, tube.spec.visibleFrom, tube.spec.visibleUntil)) continue;
      const geo = tube.buffers.centerlineGeo;
      const tubeTolM = Math.max(tube.buffers.radiusM, tolM);
      let bestDistM = Number.POSITIVE_INFINITY;
      let bestElevM = 0;
      let bestMdM = 0;
      for (let i = 0; i + 1 < geo.length; i += 1) {
        const a = geo[i]!;
        const b = geo[i + 1]!;
        const proj = pointToSegment2DParam(lon, lat, a[0], a[1], b[0], b[1]);
        const dM = haversineDistanceM(lon, lat, proj.closestX, proj.closestY);
        if (dM < bestDistM) {
          bestDistM = dM;
          bestElevM = a[2] + (b[2] - a[2]) * proj.t;
          const md0 = tube.buffers.measuredDepthsM[i]!;
          const md1 = tube.buffers.measuredDepthsM[i + 1]!;
          bestMdM = md0 + (md1 - md0) * proj.t;
        }
      }
      if (bestDistM <= tubeTolM && isElevationWithinDepthClip(bestElevM, depthClip)) {
        hits.push({
          layerId: tube.spec.id,
          kind: "tubular-path",
          elevM: bestElevM,
          depthBelowSurfaceM: surfaceElevM !== null ? surfaceElevM - bestElevM : null,
          measuredDepthM: bestMdM,
          properties: tube.spec.properties ? { ...tube.spec.properties } : {},
        });
      }
    }
  }

  // Sort shallowest-to-deepest (highest elevationM first)
  hits.sort((a, b) => b.elevM - a.elevM || a.layerId.localeCompare(b.layerId));
  return { lat, lon, surfaceElevM, hits };
}

/**
 * Pure helper computing the DEM tile coordinates to prefetch on `flyTo(lat, lon, altitudeKm)`:
 * selects target zoom appropriate for arrival altitude (clamped to [minZoom, maxZoom]) and returns
 * center tile + 3x3 neighbor ring + parent fallback tile.
 */
export function computeFlyToDemPrefetchTiles(
  latDeg: number,
  lonDeg: number,
  targetAltitudeKm: number,
  minZoom = 0,
  maxZoom = 14,
  radiusKm = EARTH_MEAN_RADIUS_KM,
): readonly { readonly z: number; readonly x: number; readonly y: number }[] {
  if (!Number.isFinite(latDeg) || !Number.isFinite(lonDeg)) {
    return [];
  }
  const safeMin = Math.max(0, Math.min(22, Math.floor(minZoom)));
  const safeMax = Math.max(safeMin, Math.min(22, Math.floor(maxZoom)));
  const altKm = Math.max(0.05, Number.isFinite(targetAltitudeKm) ? targetAltitudeKm : 5);
  const rawZ = Math.floor(Math.log2((2 * Math.PI * radiusKm) / Math.max(0.05, altKm * 2.2)));
  const z = Math.max(safeMin, Math.min(safeMax, rawZ));

  const n = Math.pow(2, z);
  const clampedLat = Math.max(-85.05112877980659, Math.min(85.05112877980659, latDeg));
  const wrappedLon = (((lonDeg + 180) % 360) + 360) % 360 - 180;
  const cx = Math.max(0, Math.min(n - 1, Math.floor(((wrappedLon + 180) / 360) * n)));
  const latRad = clampedLat * DEG2RAD;
  const mercY = (1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) * 0.5;
  const cy = Math.max(0, Math.min(n - 1, Math.floor(mercY * n)));

  const out: { readonly z: number; readonly x: number; readonly y: number }[] = [];
  const seen = new Set<string>();
  const push = (tz: number, tx: number, ty: number): void => {
    const dim = Math.pow(2, tz);
    const wx = ((tx % dim) + dim) % dim;
    const wy = Math.max(0, Math.min(dim - 1, ty));
    const key = `${tz}/${wx}/${wy}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push({ z: tz, x: wx, y: wy });
    }
  };

  push(z, cx, cy);
  for (let dx = -1; dx <= 1; dx += 1) {
    for (let dy = -1; dy <= 1; dy += 1) {
      if (dx === 0 && dy === 0) continue;
      push(z, cx + dx, cy + dy);
    }
  }
  if (z > safeMin) {
    push(z - 1, cx >> 1, cy >> 1);
  }
  return out;
}
