/**
 * Zero-dependency, browser-safe binary glTF 2.0 (.glb) parser and strictly right-handed
 * ENU-to-ECEF / RTC transform builders for PACT Globe (4D) WebGL2 rendering.
 *
 * Right-handed winding guarantee:
 * - glTF 2.0 local coordinates use +X right, +Y up, +Z forward with gl.CCW front faces.
 * - buildRightHandedEnuBasis / buildRightHandedEnuMatrix map:
 *     +X -> local East  (-sin(lon), cos(lon), 0)
 *     +Y -> radial Up   (cos(lat)*cos(lon), cos(lat)*sin(lon), sin(lat))
 *     +Z -> local South (sin(lat)*cos(lon), sin(lat)*sin(lon), -cos(lat))
 *   satisfying East x Up = South and det([East | Up | South]) === +1 across all
 *   latitudes and longitudes so WebGL2 gl.CCW front-face winding never inverts.
 */
import { DEG2RAD, localToWorldDirection, type Basis3d, type Vec3d } from "./digital-twin-math.js";

export const GLB_MAGIC = 0x46546c67; // "glTF"
export const GLB_VERSION = 2;
export const GLB_CHUNK_TYPE_JSON = 0x4e4f534a; // "JSON"
export const GLB_CHUNK_TYPE_BIN = 0x004e4942; // "BIN\0"
export const GLTF_METERS_TO_KM = 0.001;

const COMPONENT_BYTE = 5120;
const COMPONENT_UNSIGNED_BYTE = 5121;
const COMPONENT_SHORT = 5122;
const COMPONENT_UNSIGNED_SHORT = 5123;
const COMPONENT_UNSIGNED_INT = 5125;
const COMPONENT_FLOAT = 5126;

const PRIMITIVE_MODE_TRIANGLES = 4;
const PRIMITIVE_MODE_TRIANGLE_STRIP = 5;
const PRIMITIVE_MODE_TRIANGLE_FAN = 6;

const MAX_GLB_VERTICES = 5_000_000;
const MAX_GLB_INDICES = 15_000_000;

export interface EmbeddedGlbTexture {
  readonly mimeType: string;
  readonly bytes: Uint8Array;
}

export interface ParsedGlbMaterial {
  readonly name: string | null;
  readonly baseColorFactor: readonly [number, number, number, number];
  readonly metallicFactor: number;
  readonly roughnessFactor: number;
  readonly doubleSided: boolean;
  readonly alphaMode: "OPAQUE" | "MASK" | "BLEND";
  readonly alphaCutoff: number;
  readonly baseColorTexture: EmbeddedGlbTexture | null;
}

export interface ParsedGlbPrimitive {
  readonly name: string | null;
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly texCoords: Float32Array | null;
  readonly colors: Float32Array | null;
  readonly indices: Uint32Array;
  readonly vertexCount: number;
  readonly material: ParsedGlbMaterial;
}

export interface ParsedGlbBounds {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
}

export interface ParsedGlbScene {
  readonly primitives: readonly ParsedGlbPrimitive[];
  readonly bounds: ParsedGlbBounds;
  readonly totalVertices: number;
  readonly totalTriangles: number;
}

export interface RightHandedEnuBasis {
  readonly east: Vec3d;
  readonly up: Vec3d;
  readonly south: Vec3d;
  /** Column-major 3x3 proper orthogonal rotation matrix (det === +1). */
  readonly rotation3x3: Float64Array;
}

interface GltfBufferViewJson {
  readonly buffer?: number;
  readonly byteOffset?: number;
  readonly byteLength?: number;
  readonly byteStride?: number;
}

interface GltfAccessorJson {
  readonly bufferView?: number;
  readonly byteOffset?: number;
  readonly componentType?: number;
  readonly normalized?: boolean;
  readonly count?: number;
  readonly type?: string;
}

interface GltfPrimitiveJson {
  readonly attributes?: Record<string, number>;
  readonly indices?: number;
  readonly material?: number;
  readonly mode?: number;
}

interface GltfMeshJson {
  readonly name?: string;
  readonly primitives?: readonly GltfPrimitiveJson[];
}

interface GltfNodeJson {
  readonly name?: string;
  readonly mesh?: number;
  readonly children?: readonly number[];
  readonly matrix?: readonly number[];
  readonly translation?: readonly number[];
  readonly rotation?: readonly number[];
  readonly scale?: readonly number[];
}

interface GltfSceneJson {
  readonly nodes?: readonly number[];
}

interface GltfTextureInfoJson {
  readonly index?: number;
}

interface GltfMaterialJson {
  readonly name?: string;
  readonly pbrMetallicRoughness?: {
    readonly baseColorFactor?: readonly number[];
    readonly metallicFactor?: number;
    readonly roughnessFactor?: number;
    readonly baseColorTexture?: GltfTextureInfoJson;
  };
  readonly doubleSided?: boolean;
  readonly alphaMode?: string;
  readonly alphaCutoff?: number;
}

interface GltfTextureJson {
  readonly source?: number;
}

interface GltfImageJson {
  readonly bufferView?: number;
  readonly mimeType?: string;
  readonly uri?: string;
}

interface GltfRootJson {
  readonly asset?: { readonly version?: string };
  readonly scene?: number;
  readonly scenes?: readonly GltfSceneJson[];
  readonly nodes?: readonly GltfNodeJson[];
  readonly meshes?: readonly GltfMeshJson[];
  readonly accessors?: readonly GltfAccessorJson[];
  readonly bufferViews?: readonly GltfBufferViewJson[];
  readonly materials?: readonly GltfMaterialJson[];
  readonly textures?: readonly GltfTextureJson[];
  readonly images?: readonly GltfImageJson[];
}

function componentByteSize(componentType: number): number {
  switch (componentType) {
    case COMPONENT_BYTE:
    case COMPONENT_UNSIGNED_BYTE:
      return 1;
    case COMPONENT_SHORT:
    case COMPONENT_UNSIGNED_SHORT:
      return 2;
    case COMPONENT_UNSIGNED_INT:
    case COMPONENT_FLOAT:
      return 4;
    default:
      throw new Error(`Unsupported glTF componentType: ${componentType}`);
  }
}

function accessorElementCount(type: string): number {
  switch (type) {
    case "SCALAR":
      return 1;
    case "VEC2":
      return 2;
    case "VEC3":
      return 3;
    case "VEC4":
      return 4;
    case "MAT2":
      return 4;
    case "MAT3":
      return 9;
    case "MAT4":
      return 16;
    default:
      throw new Error(`Unsupported glTF accessor type: ${type}`);
  }
}

function assertNonNegativeSafeInt(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new Error(`Invalid glTF ${label}: ${String(value)}`);
  }
  return value;
}

function readComponentNumber(
  view: DataView,
  byteOffset: number,
  componentType: number,
  normalized: boolean,
): number {
  switch (componentType) {
    case COMPONENT_BYTE: {
      const v = view.getInt8(byteOffset);
      return normalized ? Math.max(-1, v / 127) : v;
    }
    case COMPONENT_UNSIGNED_BYTE: {
      const v = view.getUint8(byteOffset);
      return normalized ? v / 255 : v;
    }
    case COMPONENT_SHORT: {
      const v = view.getInt16(byteOffset, true);
      return normalized ? Math.max(-1, v / 32767) : v;
    }
    case COMPONENT_UNSIGNED_SHORT: {
      const v = view.getUint16(byteOffset, true);
      return normalized ? v / 65535 : v;
    }
    case COMPONENT_UNSIGNED_INT:
      return view.getUint32(byteOffset, true);
    case COMPONENT_FLOAT:
      return view.getFloat32(byteOffset, true);
    default:
      throw new Error(`Unsupported glTF componentType: ${componentType}`);
  }
}

function resolveBufferViewSlice(
  root: GltfRootJson,
  bufferViewIndex: number,
  binChunk: Uint8Array | null,
): { readonly offset: number; readonly length: number; readonly stride: number; readonly chunk: Uint8Array } {
  if (!binChunk) {
    throw new Error("GLB references bufferView without a BIN chunk");
  }
  const views = root.bufferViews;
  if (!Array.isArray(views) || bufferViewIndex < 0 || bufferViewIndex >= views.length) {
    throw new Error(`glTF bufferView index out of range: ${bufferViewIndex}`);
  }
  const bv = views[bufferViewIndex];
  if (!bv || typeof bv !== "object") {
    throw new Error(`Invalid glTF bufferView at index ${bufferViewIndex}`);
  }
  const byteOffset = bv.byteOffset === undefined ? 0 : assertNonNegativeSafeInt(bv.byteOffset, "bufferView.byteOffset");
  const byteLength = assertNonNegativeSafeInt(bv.byteLength, "bufferView.byteLength");
  if (byteOffset > binChunk.byteLength || byteLength > binChunk.byteLength - byteOffset) {
    throw new Error(
      `glTF bufferView[${bufferViewIndex}] out of BIN chunk bounds (${byteOffset}+${byteLength} > ${binChunk.byteLength})`,
    );
  }
  const stride = bv.byteStride === undefined ? 0 : assertNonNegativeSafeInt(bv.byteStride, "bufferView.byteStride");
  if (stride > 252) {
    throw new Error(`glTF bufferView[${bufferViewIndex}] byteStride exceeds 252: ${stride}`);
  }
  return { offset: byteOffset, length: byteLength, stride, chunk: binChunk };
}

function readAccessorAsFloat32(
  root: GltfRootJson,
  accessorIndex: number,
  binChunk: Uint8Array | null,
  expectedTypes: readonly string[],
  maxCount: number,
): { readonly data: Float32Array; readonly count: number; readonly components: number } {
  const accessors = root.accessors;
  if (!Array.isArray(accessors) || accessorIndex < 0 || accessorIndex >= accessors.length) {
    throw new Error(`glTF accessor index out of range: ${accessorIndex}`);
  }
  const acc = accessors[accessorIndex];
  if (!acc || typeof acc !== "object") {
    throw new Error(`Invalid glTF accessor at index ${accessorIndex}`);
  }
  if (typeof acc.type !== "string" || !expectedTypes.includes(acc.type)) {
    throw new Error(`glTF accessor[${accessorIndex}] has unexpected type '${String(acc.type)}'`);
  }
  const components = accessorElementCount(acc.type);
  const compSize = componentByteSize(acc.componentType ?? -1);
  const count = assertNonNegativeSafeInt(acc.count, "accessor.count");
  if (count > maxCount) {
    throw new Error(`glTF accessor[${accessorIndex}] count ${count} exceeds safety limit ${maxCount}`);
  }
  const out = new Float32Array(count * components);
  if (count === 0 || acc.bufferView === undefined) {
    return { data: out, count, components };
  }

  const bv = resolveBufferViewSlice(root, assertNonNegativeSafeInt(acc.bufferView, "accessor.bufferView"), binChunk);
  const accOffset = acc.byteOffset === undefined ? 0 : assertNonNegativeSafeInt(acc.byteOffset, "accessor.byteOffset");
  const elemBytes = compSize * components;
  const stride = bv.stride > 0 ? bv.stride : elemBytes;
  if (stride < elemBytes) {
    throw new Error(`glTF accessor[${accessorIndex}] byteStride ${stride} smaller than element size ${elemBytes}`);
  }
  const lastElemEnd = accOffset + (count - 1) * stride + elemBytes;
  if (accOffset > bv.length || lastElemEnd > bv.length) {
    throw new Error(`glTF accessor[${accessorIndex}] exceeds bufferView bounds (${lastElemEnd} > ${bv.length})`);
  }

  const view = new DataView(bv.chunk.buffer, bv.chunk.byteOffset + bv.offset, bv.length);
  const normalized = acc.normalized === true;
  const compType = acc.componentType!;
  for (let i = 0; i < count; i += 1) {
    const base = accOffset + i * stride;
    for (let c = 0; c < components; c += 1) {
      out[i * components + c] = readComponentNumber(view, base + c * compSize, compType, normalized);
    }
  }
  return { data: out, count, components };
}

function readIndexAccessor(
  root: GltfRootJson,
  accessorIndex: number,
  binChunk: Uint8Array | null,
  vertexCount: number,
): Uint32Array {
  const accessors = root.accessors;
  if (!Array.isArray(accessors) || accessorIndex < 0 || accessorIndex >= accessors.length) {
    throw new Error(`glTF index accessor out of range: ${accessorIndex}`);
  }
  const acc = accessors[accessorIndex];
  if (!acc || typeof acc !== "object") {
    throw new Error(`Invalid glTF index accessor at index ${accessorIndex}`);
  }
  if (acc.type !== "SCALAR") {
    throw new Error(`glTF index accessor[${accessorIndex}] must be SCALAR, got '${String(acc.type)}'`);
  }
  const compType = acc.componentType ?? -1;
  if (
    compType !== COMPONENT_UNSIGNED_BYTE &&
    compType !== COMPONENT_UNSIGNED_SHORT &&
    compType !== COMPONENT_UNSIGNED_INT
  ) {
    throw new Error(`glTF index accessor[${accessorIndex}] unsupported componentType: ${compType}`);
  }
  const compSize = componentByteSize(compType);
  const count = assertNonNegativeSafeInt(acc.count, "index accessor.count");
  if (count > MAX_GLB_INDICES) {
    throw new Error(`glTF index count ${count} exceeds safety limit ${MAX_GLB_INDICES}`);
  }
  const out = new Uint32Array(count);
  if (count === 0 || acc.bufferView === undefined) {
    return out;
  }

  const bv = resolveBufferViewSlice(root, assertNonNegativeSafeInt(acc.bufferView, "accessor.bufferView"), binChunk);
  const accOffset = acc.byteOffset === undefined ? 0 : assertNonNegativeSafeInt(acc.byteOffset, "accessor.byteOffset");
  const stride = bv.stride > 0 ? bv.stride : compSize;
  if (stride < compSize) {
    throw new Error(`glTF index accessor[${accessorIndex}] invalid stride ${stride}`);
  }
  const lastEnd = accOffset + (count - 1) * stride + compSize;
  if (accOffset > bv.length || lastEnd > bv.length) {
    throw new Error(`glTF index accessor[${accessorIndex}] exceeds bufferView bounds (${lastEnd} > ${bv.length})`);
  }

  const view = new DataView(bv.chunk.buffer, bv.chunk.byteOffset + bv.offset, bv.length);
  for (let i = 0; i < count; i += 1) {
    const off = accOffset + i * stride;
    const idx =
      compType === COMPONENT_UNSIGNED_BYTE
        ? view.getUint8(off)
        : compType === COMPONENT_UNSIGNED_SHORT
          ? view.getUint16(off, true)
          : view.getUint32(off, true);
    if (idx >= vertexCount) {
      throw new Error(`glTF triangle index ${idx} out of vertex bounds (${vertexCount})`);
    }
    out[i] = idx;
  }
  return out;
}

function expandIndicesToTriangles(rawIndices: Uint32Array, mode: number): Uint32Array {
  if (mode === PRIMITIVE_MODE_TRIANGLES) {
    const triLen = rawIndices.length - (rawIndices.length % 3);
    return triLen === rawIndices.length ? rawIndices : rawIndices.subarray(0, triLen);
  }
  if (mode === PRIMITIVE_MODE_TRIANGLE_STRIP) {
    if (rawIndices.length < 3) {
      return new Uint32Array(0);
    }
    const triCount = rawIndices.length - 2;
    const out = new Uint32Array(triCount * 3);
    for (let i = 0; i < triCount; i += 1) {
      const a = rawIndices[i] ?? 0;
      const b = rawIndices[i + 1] ?? 0;
      const c = rawIndices[i + 2] ?? 0;
      if ((i & 1) === 0) {
        out[i * 3] = a;
        out[i * 3 + 1] = b;
        out[i * 3 + 2] = c;
      } else {
        out[i * 3] = b;
        out[i * 3 + 1] = a;
        out[i * 3 + 2] = c;
      }
    }
    return out;
  }
  if (mode === PRIMITIVE_MODE_TRIANGLE_FAN) {
    if (rawIndices.length < 3) {
      return new Uint32Array(0);
    }
    const triCount = rawIndices.length - 2;
    const out = new Uint32Array(triCount * 3);
    const rootIdx = rawIndices[0] ?? 0;
    for (let i = 0; i < triCount; i += 1) {
      out[i * 3] = rootIdx;
      out[i * 3 + 1] = rawIndices[i + 1] ?? 0;
      out[i * 3 + 2] = rawIndices[i + 2] ?? 0;
    }
    return out;
  }
  return new Uint32Array(0);
}

function generateSmoothNormals(positions: Float32Array, indices: Uint32Array, vertexCount: number): Float32Array {
  const normals = new Float32Array(vertexCount * 3);
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const i0 = indices[i] ?? 0;
    const i1 = indices[i + 1] ?? 0;
    const i2 = indices[i + 2] ?? 0;
    const p0x = positions[i0 * 3] ?? 0;
    const p0y = positions[i0 * 3 + 1] ?? 0;
    const p0z = positions[i0 * 3 + 2] ?? 0;
    const e1x = (positions[i1 * 3] ?? 0) - p0x;
    const e1y = (positions[i1 * 3 + 1] ?? 0) - p0y;
    const e1z = (positions[i1 * 3 + 2] ?? 0) - p0z;
    const e2x = (positions[i2 * 3] ?? 0) - p0x;
    const e2y = (positions[i2 * 3 + 1] ?? 0) - p0y;
    const e2z = (positions[i2 * 3 + 2] ?? 0) - p0z;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;

    normals[i0 * 3] = (normals[i0 * 3] ?? 0) + nx;
    normals[i0 * 3 + 1] = (normals[i0 * 3 + 1] ?? 0) + ny;
    normals[i0 * 3 + 2] = (normals[i0 * 3 + 2] ?? 0) + nz;
    normals[i1 * 3] = (normals[i1 * 3] ?? 0) + nx;
    normals[i1 * 3 + 1] = (normals[i1 * 3 + 1] ?? 0) + ny;
    normals[i1 * 3 + 2] = (normals[i1 * 3 + 2] ?? 0) + nz;
    normals[i2 * 3] = (normals[i2 * 3] ?? 0) + nx;
    normals[i2 * 3 + 1] = (normals[i2 * 3 + 1] ?? 0) + ny;
    normals[i2 * 3 + 2] = (normals[i2 * 3 + 2] ?? 0) + nz;
  }

  for (let v = 0; v < vertexCount; v += 1) {
    const off = v * 3;
    const nx = normals[off] ?? 0;
    const ny = normals[off + 1] ?? 0;
    const nz = normals[off + 2] ?? 0;
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-12) {
      normals[off] = nx / len;
      normals[off + 1] = ny / len;
      normals[off + 2] = nz / len;
    } else {
      normals[off] = 0;
      normals[off + 1] = 1;
      normals[off + 2] = 0;
    }
  }
  return normals;
}

function makeIdentityMat4(): Float64Array {
  const m = new Float64Array(16);
  m[0] = 1;
  m[5] = 1;
  m[10] = 1;
  m[15] = 1;
  return m;
}

function multiplyMat4(a: Float64Array, b: Float64Array): Float64Array {
  const out = new Float64Array(16);
  for (let col = 0; col < 4; col += 1) {
    const b0 = b[col * 4] ?? 0;
    const b1 = b[col * 4 + 1] ?? 0;
    const b2 = b[col * 4 + 2] ?? 0;
    const b3 = b[col * 4 + 3] ?? 0;
    for (let row = 0; row < 4; row += 1) {
      out[col * 4 + row] =
        (a[row] ?? 0) * b0 +
        (a[4 + row] ?? 0) * b1 +
        (a[8 + row] ?? 0) * b2 +
        (a[12 + row] ?? 0) * b3;
    }
  }
  return out;
}

function composeNodeLocalMatrix(node: GltfNodeJson): Float64Array {
  if (Array.isArray(node.matrix) && node.matrix.length === 16) {
    const m = new Float64Array(16);
    for (let i = 0; i < 16; i += 1) {
      const val = node.matrix[i];
      if (typeof val !== "number" || !Number.isFinite(val)) {
        throw new Error("Invalid non-finite element in glTF node.matrix");
      }
      m[i] = val;
    }
    return m;
  }

  const tx = node.translation?.[0] ?? 0;
  const ty = node.translation?.[1] ?? 0;
  const tz = node.translation?.[2] ?? 0;

  let qx = node.rotation?.[0] ?? 0;
  let qy = node.rotation?.[1] ?? 0;
  let qz = node.rotation?.[2] ?? 0;
  let qw = node.rotation?.[3] ?? 1;
  const qLen = Math.hypot(qx, qy, qz, qw);
  if (qLen > 1e-12) {
    qx /= qLen;
    qy /= qLen;
    qz /= qLen;
    qw /= qLen;
  } else {
    qx = 0;
    qy = 0;
    qz = 0;
    qw = 1;
  }

  const sx = node.scale?.[0] ?? 1;
  const sy = node.scale?.[1] ?? 1;
  const sz = node.scale?.[2] ?? 1;

  const xx = qx * qx;
  const yy = qy * qy;
  const zz = qz * qz;
  const xy = qx * qy;
  const xz = qx * qz;
  const yz = qy * qz;
  const wx = qw * qx;
  const wy = qw * qy;
  const wz = qw * qz;

  const m = new Float64Array(16);
  // Column 0
  m[0] = (1 - 2 * (yy + zz)) * sx;
  m[1] = 2 * (xy + wz) * sx;
  m[2] = 2 * (xz - wy) * sx;
  m[3] = 0;
  // Column 1
  m[4] = 2 * (xy - wz) * sy;
  m[5] = (1 - 2 * (xx + zz)) * sy;
  m[6] = 2 * (yz + wx) * sy;
  m[7] = 0;
  // Column 2
  m[8] = 2 * (xz + wy) * sz;
  m[9] = 2 * (yz - wx) * sz;
  m[10] = (1 - 2 * (xx + yy)) * sz;
  m[11] = 0;
  // Column 3
  m[12] = tx;
  m[13] = ty;
  m[14] = tz;
  m[15] = 1;
  return m;
}

function mat4Upper3x3Det(m: Float64Array): number {
  const a00 = m[0] ?? 0;
  const a10 = m[1] ?? 0;
  const a20 = m[2] ?? 0;
  const a01 = m[4] ?? 0;
  const a11 = m[5] ?? 0;
  const a21 = m[6] ?? 0;
  const a02 = m[8] ?? 0;
  const a12 = m[9] ?? 0;
  const a22 = m[10] ?? 0;
  return (
    a00 * (a11 * a22 - a12 * a21) -
    a01 * (a10 * a22 - a12 * a20) +
    a02 * (a10 * a21 - a11 * a20)
  );
}

function computeNormalMatrix3x3(m: Float64Array): Float64Array {
  // Inverse-transpose of upper-left 3x3 (column-major)
  const a00 = m[0] ?? 0;
  const a10 = m[1] ?? 0;
  const a20 = m[2] ?? 0;
  const a01 = m[4] ?? 0;
  const a11 = m[5] ?? 0;
  const a21 = m[6] ?? 0;
  const a02 = m[8] ?? 0;
  const a12 = m[9] ?? 0;
  const a22 = m[10] ?? 0;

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
  const out = new Float64Array(9);
  if (Math.abs(det) < 1e-18) {
    out[0] = 1;
    out[4] = 1;
    out[8] = 1;
    return out;
  }
  const invDet = 1 / det;
  // Cofactor matrix divided by det is directly (M^-1)^T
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

function decodeBase64DataUri(uri: string): EmbeddedGlbTexture | null {
  const match = /^data:([^;,]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(uri);
  if (!match || !match[1] || !match[2]) {
    return null;
  }
  const mimeType = match[1].trim();
  const cleanB64 = match[2].replace(/\s+/g, "");
  const g = globalThis as unknown as Record<string, unknown>;
  if (typeof g["atob"] === "function") {
    const bin = (g["atob"] as (s: string) => string)(cleanB64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i) & 0xff;
    }
    return { mimeType, bytes };
  }
  return null;
}

function resolveMaterial(
  root: GltfRootJson,
  materialIndex: number | undefined,
  binChunk: Uint8Array | null,
): ParsedGlbMaterial {
  const defaultMaterial: ParsedGlbMaterial = {
    name: null,
    baseColorFactor: [1, 1, 1, 1],
    metallicFactor: 1,
    roughnessFactor: 1,
    doubleSided: false,
    alphaMode: "OPAQUE",
    alphaCutoff: 0.5,
    baseColorTexture: null,
  };
  if (materialIndex === undefined) {
    return defaultMaterial;
  }
  const mats = root.materials;
  if (!Array.isArray(mats) || materialIndex < 0 || materialIndex >= mats.length) {
    throw new Error(`glTF material index out of range: ${materialIndex}`);
  }
  const mat = mats[materialIndex];
  if (!mat || typeof mat !== "object") {
    return defaultMaterial;
  }

  const pbr = mat.pbrMetallicRoughness;
  const rawColor = pbr?.baseColorFactor;
  const baseColorFactor: readonly [number, number, number, number] =
    Array.isArray(rawColor) && rawColor.length >= 4
      ? [
          Number.isFinite(rawColor[0]) ? Number(rawColor[0]) : 1,
          Number.isFinite(rawColor[1]) ? Number(rawColor[1]) : 1,
          Number.isFinite(rawColor[2]) ? Number(rawColor[2]) : 1,
          Number.isFinite(rawColor[3]) ? Number(rawColor[3]) : 1,
        ]
      : [1, 1, 1, 1];
  const metallicFactor =
    typeof pbr?.metallicFactor === "number" && Number.isFinite(pbr.metallicFactor) ? pbr.metallicFactor : 1;
  const roughnessFactor =
    typeof pbr?.roughnessFactor === "number" && Number.isFinite(pbr.roughnessFactor) ? pbr.roughnessFactor : 1;
  const alphaMode =
    mat.alphaMode === "MASK" || mat.alphaMode === "BLEND" ? mat.alphaMode : "OPAQUE";
  const alphaCutoff =
    typeof mat.alphaCutoff === "number" && Number.isFinite(mat.alphaCutoff) ? mat.alphaCutoff : 0.5;

  let baseColorTexture: EmbeddedGlbTexture | null = null;
  const texIndex = pbr?.baseColorTexture?.index;
  if (typeof texIndex === "number" && Array.isArray(root.textures)) {
    if (texIndex < 0 || texIndex >= root.textures.length) {
      throw new Error(`glTF texture index out of range: ${texIndex}`);
    }
    const sourceIdx = root.textures[texIndex]?.source;
    if (typeof sourceIdx === "number" && Array.isArray(root.images)) {
      if (sourceIdx < 0 || sourceIdx >= root.images.length) {
        throw new Error(`glTF image index out of range: ${sourceIdx}`);
      }
      const img = root.images[sourceIdx];
      if (img && img.bufferView !== undefined) {
        const bv = resolveBufferViewSlice(
          root,
          assertNonNegativeSafeInt(img.bufferView, "image.bufferView"),
          binChunk,
        );
        const bytes = new Uint8Array(bv.length);
        bytes.set(bv.chunk.subarray(bv.offset, bv.offset + bv.length));
        baseColorTexture = {
          mimeType: typeof img.mimeType === "string" && img.mimeType.length > 0 ? img.mimeType : "image/png",
          bytes,
        };
      } else if (img && typeof img.uri === "string" && img.uri.startsWith("data:")) {
        baseColorTexture = decodeBase64DataUri(img.uri);
      }
    }
  }

  return {
    name: typeof mat.name === "string" ? mat.name : null,
    baseColorFactor,
    metallicFactor,
    roughnessFactor,
    doubleSided: mat.doubleSided === true,
    alphaMode,
    alphaCutoff,
    baseColorTexture,
  };
}

/**
 * Strictly parses a binary glTF 2.0 (.glb) ArrayBuffer with full header, chunk,
 * bufferView, accessor, and index bounds checking, flattening node transforms into
 * WebGL2-ready triangle primitives.
 */
export function parseGlb(buffer: ArrayBuffer): ParsedGlbScene {
  if (!(buffer instanceof ArrayBuffer)) {
    throw new Error("GLB input must be an ArrayBuffer");
  }
  if (buffer.byteLength < 12) {
    throw new Error(`GLB truncated: expected at least 12-byte header, got ${buffer.byteLength} bytes`);
  }

  const headerView = new DataView(buffer);
  const magic = headerView.getUint32(0, true);
  if (magic !== GLB_MAGIC) {
    throw new Error(`Invalid GLB magic: 0x${magic.toString(16)} (expected 0x${GLB_MAGIC.toString(16)})`);
  }
  const version = headerView.getUint32(4, true);
  if (version !== GLB_VERSION) {
    throw new Error(`Unsupported GLB version: ${version} (expected ${GLB_VERSION})`);
  }
  const totalLength = headerView.getUint32(8, true);
  if (totalLength < 12 || totalLength > buffer.byteLength) {
    throw new Error(`GLB declared length ${totalLength} exceeds buffer size ${buffer.byteLength}`);
  }

  let offset = 12;
  if (offset + 8 > totalLength) {
    throw new Error("GLB missing required JSON chunk header");
  }
  const jsonChunkLength = headerView.getUint32(offset, true);
  const jsonChunkType = headerView.getUint32(offset + 4, true);
  offset += 8;
  if (jsonChunkType !== GLB_CHUNK_TYPE_JSON) {
    throw new Error(`GLB first chunk must be JSON (0x${GLB_CHUNK_TYPE_JSON.toString(16)}), got 0x${jsonChunkType.toString(16)}`);
  }
  if (jsonChunkLength === 0 || jsonChunkLength > totalLength - offset) {
    throw new Error(`GLB JSON chunk length ${jsonChunkLength} out of bounds`);
  }

  const jsonBytes = new Uint8Array(buffer, offset, jsonChunkLength);
  offset += jsonChunkLength;

  let root: GltfRootJson;
  try {
    const jsonText = new TextDecoder("utf-8").decode(jsonBytes);
    const parsed: unknown = JSON.parse(jsonText);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("GLB JSON root must be an object");
    }
    root = parsed as GltfRootJson;
  } catch (err) {
    throw new Error(`Malformed GLB JSON chunk: ${err instanceof Error ? err.message : String(err)}`);
  }

  let binChunk: Uint8Array | null = null;
  while (offset < totalLength) {
    if (offset + 8 > totalLength) {
      throw new Error("GLB truncated chunk header");
    }
    const chunkLen = headerView.getUint32(offset, true);
    const chunkType = headerView.getUint32(offset + 4, true);
    offset += 8;
    if (chunkLen > totalLength - offset) {
      throw new Error(`GLB chunk length ${chunkLen} exceeds remaining ${totalLength - offset} bytes`);
    }
    if (chunkType === GLB_CHUNK_TYPE_BIN) {
      if (binChunk !== null) {
        throw new Error("GLB contains duplicate BIN chunks");
      }
      binChunk = new Uint8Array(buffer, offset, chunkLen);
    }
    offset += chunkLen;
  }

  const flattenedMeshInstances: Array<{ readonly meshIndex: number; readonly worldMatrix: Float64Array; readonly nodeName: string | null }> = [];
  const nodes = Array.isArray(root.nodes) ? root.nodes : [];
  const meshes = Array.isArray(root.meshes) ? root.meshes : [];

  if (nodes.length > 0) {
    const visiting = new Set<number>();
    const visitNode = (nodeIdx: number, parentWorld: Float64Array): void => {
      if (!Number.isInteger(nodeIdx) || nodeIdx < 0 || nodeIdx >= nodes.length) {
        throw new Error(`glTF node index out of range: ${nodeIdx}`);
      }
      if (visiting.has(nodeIdx)) {
        throw new Error(`Cyclic node hierarchy detected in GLB at node ${nodeIdx}`);
      }
      visiting.add(nodeIdx);
      const node = nodes[nodeIdx]!;
      const local = composeNodeLocalMatrix(node);
      const world = multiplyMat4(parentWorld, local);
      if (node.mesh !== undefined) {
        const meshIndex = assertNonNegativeSafeInt(node.mesh, "node.mesh");
        if (meshIndex >= meshes.length) {
          throw new Error(`glTF mesh index out of range: ${meshIndex}`);
        }
        flattenedMeshInstances.push({
          meshIndex,
          worldMatrix: world,
          nodeName: typeof node.name === "string" ? node.name : null,
        });
      }
      if (Array.isArray(node.children)) {
        for (const childIdx of node.children) {
          visitNode(childIdx, world);
        }
      }
      visiting.delete(nodeIdx);
    };

    const identity = makeIdentityMat4();
    let rootNodeIndices: readonly number[];
    if (Array.isArray(root.scenes) && root.scenes.length > 0) {
      const sceneIdx = root.scene === undefined ? 0 : assertNonNegativeSafeInt(root.scene, "scene");
      if (sceneIdx >= root.scenes.length) {
        throw new Error(`glTF scene index out of range: ${sceneIdx}`);
      }
      rootNodeIndices = root.scenes[sceneIdx]?.nodes ?? [];
    } else {
      const childSet = new Set<number>();
      for (const n of nodes) {
        if (Array.isArray(n.children)) {
          for (const c of n.children) {
            childSet.add(c);
          }
        }
      }
      const roots: number[] = [];
      for (let i = 0; i < nodes.length; i += 1) {
        if (!childSet.has(i)) {
          roots.push(i);
        }
      }
      rootNodeIndices = roots;
    }

    for (const rootIdx of rootNodeIndices) {
      visitNode(rootIdx, identity);
    }
  } else {
    const identity = makeIdentityMat4();
    for (let m = 0; m < meshes.length; m += 1) {
      flattenedMeshInstances.push({ meshIndex: m, worldMatrix: identity, nodeName: null });
    }
  }

  const primitives: ParsedGlbPrimitive[] = [];
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  let totalVertices = 0;
  let totalTriangles = 0;

  for (const instance of flattenedMeshInstances) {
    const mesh = meshes[instance.meshIndex];
    if (!mesh || !Array.isArray(mesh.primitives)) {
      continue;
    }
    const world = instance.worldMatrix;
    const normalMat = computeNormalMatrix3x3(world);
    const invertWinding = mat4Upper3x3Det(world) < 0;

    for (const prim of mesh.primitives) {
      if (!prim || typeof prim !== "object" || !prim.attributes || prim.attributes["POSITION"] === undefined) {
        continue;
      }
      const mode = prim.mode ?? PRIMITIVE_MODE_TRIANGLES;
      if (
        mode !== PRIMITIVE_MODE_TRIANGLES &&
        mode !== PRIMITIVE_MODE_TRIANGLE_STRIP &&
        mode !== PRIMITIVE_MODE_TRIANGLE_FAN
      ) {
        continue;
      }

      const posAcc = readAccessorAsFloat32(
        root,
        assertNonNegativeSafeInt(prim.attributes["POSITION"], "primitive.attributes.POSITION"),
        binChunk,
        ["VEC3"],
        MAX_GLB_VERTICES,
      );
      const vertexCount = posAcc.count;
      if (vertexCount === 0) {
        continue;
      }

      // Transform positions by flattened node worldMatrix
      const positions = new Float32Array(vertexCount * 3);
      for (let v = 0; v < vertexCount; v += 1) {
        const x = posAcc.data[v * 3] ?? 0;
        const y = posAcc.data[v * 3 + 1] ?? 0;
        const z = posAcc.data[v * 3 + 2] ?? 0;
        const wx = (world[0] ?? 0) * x + (world[4] ?? 0) * y + (world[8] ?? 0) * z + (world[12] ?? 0);
        const wy = (world[1] ?? 0) * x + (world[5] ?? 0) * y + (world[9] ?? 0) * z + (world[13] ?? 0);
        const wz = (world[2] ?? 0) * x + (world[6] ?? 0) * y + (world[10] ?? 0) * z + (world[14] ?? 0);
        positions[v * 3] = wx;
        positions[v * 3 + 1] = wy;
        positions[v * 3 + 2] = wz;
        if (wx < minX) minX = wx;
        if (wy < minY) minY = wy;
        if (wz < minZ) minZ = wz;
        if (wx > maxX) maxX = wx;
        if (wy > maxY) maxY = wy;
        if (wz > maxZ) maxZ = wz;
      }

      let rawIndices: Uint32Array;
      if (prim.indices !== undefined) {
        rawIndices = readIndexAccessor(
          root,
          assertNonNegativeSafeInt(prim.indices, "primitive.indices"),
          binChunk,
          vertexCount,
        );
      } else {
        rawIndices = new Uint32Array(vertexCount);
        for (let i = 0; i < vertexCount; i += 1) {
          rawIndices[i] = i;
        }
      }
      const indices = expandIndicesToTriangles(rawIndices, mode);
      if (invertWinding) {
        for (let i = 0; i + 2 < indices.length; i += 3) {
          const tmp = indices[i + 1] ?? 0;
          indices[i + 1] = indices[i + 2] ?? 0;
          indices[i + 2] = tmp;
        }
      }

      let normals: Float32Array;
      if (prim.attributes["NORMAL"] !== undefined) {
        const normAcc = readAccessorAsFloat32(
          root,
          assertNonNegativeSafeInt(prim.attributes["NORMAL"], "primitive.attributes.NORMAL"),
          binChunk,
          ["VEC3"],
          MAX_GLB_VERTICES,
        );
        if (normAcc.count !== vertexCount) {
          throw new Error(`glTF NORMAL count (${normAcc.count}) does not match POSITION count (${vertexCount})`);
        }
        normals = new Float32Array(vertexCount * 3);
        for (let v = 0; v < vertexCount; v += 1) {
          const nx = normAcc.data[v * 3] ?? 0;
          const ny = normAcc.data[v * 3 + 1] ?? 0;
          const nz = normAcc.data[v * 3 + 2] ?? 0;
          const tx = (normalMat[0] ?? 0) * nx + (normalMat[3] ?? 0) * ny + (normalMat[6] ?? 0) * nz;
          const ty = (normalMat[1] ?? 0) * nx + (normalMat[4] ?? 0) * ny + (normalMat[7] ?? 0) * nz;
          const tz = (normalMat[2] ?? 0) * nx + (normalMat[5] ?? 0) * ny + (normalMat[8] ?? 0) * nz;
          const len = Math.hypot(tx, ty, tz);
          if (len > 1e-12) {
            normals[v * 3] = tx / len;
            normals[v * 3 + 1] = ty / len;
            normals[v * 3 + 2] = tz / len;
          } else {
            normals[v * 3] = 0;
            normals[v * 3 + 1] = 1;
            normals[v * 3 + 2] = 0;
          }
        }
      } else {
        normals = generateSmoothNormals(positions, indices, vertexCount);
      }

      let texCoords: Float32Array | null = null;
      if (prim.attributes["TEXCOORD_0"] !== undefined) {
        const uvAcc = readAccessorAsFloat32(
          root,
          assertNonNegativeSafeInt(prim.attributes["TEXCOORD_0"], "primitive.attributes.TEXCOORD_0"),
          binChunk,
          ["VEC2"],
          MAX_GLB_VERTICES,
        );
        if (uvAcc.count !== vertexCount) {
          throw new Error(`glTF TEXCOORD_0 count (${uvAcc.count}) does not match POSITION count (${vertexCount})`);
        }
        texCoords = uvAcc.data;
      }

      let colors: Float32Array | null = null;
      if (prim.attributes["COLOR_0"] !== undefined) {
        const colAcc = readAccessorAsFloat32(
          root,
          assertNonNegativeSafeInt(prim.attributes["COLOR_0"], "primitive.attributes.COLOR_0"),
          binChunk,
          ["VEC3", "VEC4"],
          MAX_GLB_VERTICES,
        );
        if (colAcc.count !== vertexCount) {
          throw new Error(`glTF COLOR_0 count (${colAcc.count}) does not match POSITION count (${vertexCount})`);
        }
        if (colAcc.components === 4) {
          colors = colAcc.data;
        } else {
          colors = new Float32Array(vertexCount * 4);
          for (let v = 0; v < vertexCount; v += 1) {
            colors[v * 4] = colAcc.data[v * 3] ?? 1;
            colors[v * 4 + 1] = colAcc.data[v * 3 + 1] ?? 1;
            colors[v * 4 + 2] = colAcc.data[v * 3 + 2] ?? 1;
            colors[v * 4 + 3] = 1;
          }
        }
      }

      const material = resolveMaterial(root, prim.material, binChunk);
      primitives.push({
        name: instance.nodeName ?? (typeof mesh.name === "string" ? mesh.name : null),
        positions,
        normals,
        texCoords,
        colors,
        indices,
        vertexCount,
        material,
      });
      totalVertices += vertexCount;
      totalTriangles += Math.floor(indices.length / 3);
    }
  }

  const hasBounds = Number.isFinite(minX);
  return {
    primitives,
    bounds: hasBounds
      ? { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }
      : { min: [0, 0, 0], max: [0, 0, 0] },
    totalVertices,
    totalTriangles,
  };
}

/**
 * Computes the strictly right-handed local ENU rotation basis in body-fixed ECEF coordinates:
 *   +X (col 0) = East, +Y (col 1) = radial outward Up, +Z (col 2) = South,
 * composed with proper right-handed heading (yaw CW from North around +Y), pitch, and roll.
 * Guaranteed det(rotation3x3) === +1 across Northern/Southern hemispheres and poles.
 */
export function buildRightHandedEnuBasis(
  latDeg: number,
  lonDeg: number,
  headingDeg = 0,
  pitchDeg = 0,
  rollDeg = 0,
): RightHandedEnuBasis {
  const lat = (Number.isFinite(latDeg) ? latDeg : 0) * DEG2RAD;
  const lon = (Number.isFinite(lonDeg) ? lonDeg : 0) * DEG2RAD;
  const cosLat = Math.cos(lat);
  const sinLat = Math.sin(lat);
  const cosLon = Math.cos(lon);
  const sinLon = Math.sin(lon);

  // Base right-handed ENU columns: East x Up === South, det([East | Up | South]) === +1
  const e0x = -sinLon;
  const e0y = cosLon;
  const e0z = 0;

  const u0x = cosLat * cosLon;
  const u0y = cosLat * sinLon;
  const u0z = sinLat;

  const s0x = sinLat * cosLon;
  const s0y = sinLat * sinLon;
  const s0z = -cosLat;

  // Local right-handed Euler rotation: R_local = Ry(-heading) * Rx(pitch) * Rz(roll)
  const yaw = -(Number.isFinite(headingDeg) ? headingDeg : 0) * DEG2RAD;
  const pitch = (Number.isFinite(pitchDeg) ? pitchDeg : 0) * DEG2RAD;
  const roll = (Number.isFinite(rollDeg) ? rollDeg : 0) * DEG2RAD;

  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cx = Math.cos(pitch);
  const sx = Math.sin(pitch);
  const cz = Math.cos(roll);
  const sz = Math.sin(roll);

  // R_local columns (column-major): Ry * Rx * Rz
  const l00 = cy * cz + sy * sx * sz;
  const l10 = cx * sz;
  const l20 = -sy * cz + cy * sx * sz;

  const l01 = -cy * sz + sy * sx * cz;
  const l11 = cx * cz;
  const l21 = sy * sz + cy * sx * cz;

  const l02 = sy * cx;
  const l12 = -sx;
  const l22 = cy * cx;

  // Multiply R_enu * R_local (column-major 3x3)
  const r = new Float64Array(9);
  // Column 0 (transformed +X / East)
  r[0] = e0x * l00 + u0x * l10 + s0x * l20;
  r[1] = e0y * l00 + u0y * l10 + s0y * l20;
  r[2] = e0z * l00 + u0z * l10 + s0z * l20;
  // Column 1 (transformed +Y / Up)
  r[3] = e0x * l01 + u0x * l11 + s0x * l21;
  r[4] = e0y * l01 + u0y * l11 + s0y * l21;
  r[5] = e0z * l01 + u0z * l11 + s0z * l21;
  // Column 2 (transformed +Z / South)
  r[6] = e0x * l02 + u0x * l12 + s0x * l22;
  r[7] = e0y * l02 + u0y * l12 + s0y * l22;
  r[8] = e0z * l02 + u0z * l12 + s0z * l22;

  return {
    east: { x: r[0] ?? 0, y: r[1] ?? 0, z: r[2] ?? 0 },
    up: { x: r[3] ?? 0, y: r[4] ?? 0, z: r[5] ?? 0 },
    south: { x: r[6] ?? 0, y: r[7] ?? 0, z: r[8] ?? 0 },
    rotation3x3: r,
  };
}

/**
 * Builds a strictly right-handed local ENU-to-ECEF column-major Float64Array(16) matrix
 * mapping glTF 2.0 coordinates (meters: +X East, +Y Up, +Z South) into body-fixed
 * kilometers (matching digital-twin-math.ts).
 */
export function buildRightHandedEnuMatrix(
  latDeg: number,
  lonDeg: number,
  radiusKm: number,
  altM = 0,
  headingDeg = 0,
  pitchDeg = 0,
  rollDeg = 0,
  scale: number | readonly [number, number, number] = 1,
): Float64Array {
  const safeLat = Number.isFinite(latDeg) ? latDeg : 0;
  const safeLon = Number.isFinite(lonDeg) ? lonDeg : 0;
  const safeRadiusKm = Number.isFinite(radiusKm) && radiusKm > 0 ? radiusKm : 6_371;
  const safeAltM = Number.isFinite(altM) ? altM : 0;

  let sx: number;
  let sy: number;
  let sz: number;
  if (typeof scale === "number") {
    const s = Number.isFinite(scale) && scale > 0 ? scale : 1;
    sx = s;
    sy = s;
    sz = s;
  } else {
    sx = Number.isFinite(scale[0]) && scale[0] > 0 ? scale[0] : 1;
    sy = Number.isFinite(scale[1]) && scale[1] > 0 ? scale[1] : 1;
    sz = Number.isFinite(scale[2]) && scale[2] > 0 ? scale[2] : 1;
  }

  const basis = buildRightHandedEnuBasis(safeLat, safeLon, headingDeg, pitchDeg, rollDeg);
  const r = basis.rotation3x3;

  const latRad = safeLat * DEG2RAD;
  const lonRad = safeLon * DEG2RAD;
  const totalRadiusKm = safeRadiusKm + safeAltM * GLTF_METERS_TO_KM;
  const tx = Math.cos(latRad) * Math.cos(lonRad) * totalRadiusKm;
  const ty = Math.cos(latRad) * Math.sin(lonRad) * totalRadiusKm;
  const tz = Math.sin(latRad) * totalRadiusKm;

  const scaleXKm = sx * GLTF_METERS_TO_KM;
  const scaleYKm = sy * GLTF_METERS_TO_KM;
  const scaleZKm = sz * GLTF_METERS_TO_KM;

  const m = new Float64Array(16);
  // Column 0 (+X -> East, scaled meters -> km)
  m[0] = (r[0] ?? 0) * scaleXKm;
  m[1] = (r[1] ?? 0) * scaleXKm;
  m[2] = (r[2] ?? 0) * scaleXKm;
  m[3] = 0;
  // Column 1 (+Y -> Up, scaled meters -> km)
  m[4] = (r[3] ?? 0) * scaleYKm;
  m[5] = (r[4] ?? 0) * scaleYKm;
  m[6] = (r[5] ?? 0) * scaleYKm;
  m[7] = 0;
  // Column 2 (+Z -> South, scaled meters -> km)
  m[8] = (r[6] ?? 0) * scaleZKm;
  m[9] = (r[7] ?? 0) * scaleZKm;
  m[10] = (r[8] ?? 0) * scaleZKm;
  m[11] = 0;
  // Column 3 (ECEF translation in km)
  m[12] = tx;
  m[13] = ty;
  m[14] = tz;
  m[15] = 1;
  return m;
}

/**
 * Computes the determinant of the normalized 3x3 rotation component of a column-major
 * 3x3 (length 9) or 4x4 (length 16) matrix. Strictly +1 for right-handed bases.
 */
export function computeRotationDeterminant3x3(matrix: Float64Array | Float32Array): number {
  const stride = matrix.length >= 16 ? 4 : 3;
  const c0x = matrix[0] ?? 0;
  const c0y = matrix[1] ?? 0;
  const c0z = matrix[2] ?? 0;
  const c1x = matrix[stride] ?? 0;
  const c1y = matrix[stride + 1] ?? 0;
  const c1z = matrix[stride + 2] ?? 0;
  const c2x = matrix[stride * 2] ?? 0;
  const c2y = matrix[stride * 2 + 1] ?? 0;
  const c2z = matrix[stride * 2 + 2] ?? 0;

  const l0 = Math.hypot(c0x, c0y, c0z);
  const l1 = Math.hypot(c1x, c1y, c1z);
  const l2 = Math.hypot(c2x, c2y, c2z);
  if (l0 < 1e-18 || l1 < 1e-18 || l2 < 1e-18) {
    return 0;
  }

  const x0 = c0x / l0;
  const y0 = c0y / l0;
  const z0 = c0z / l0;
  const x1 = c1x / l1;
  const y1 = c1y / l1;
  const z1 = c1z / l1;
  const x2 = c2x / l2;
  const y2 = c2y / l2;
  const z2 = c2z / l2;

  return (
    x0 * (y1 * z2 - z1 * y2) -
    x1 * (y0 * z2 - z0 * y2) +
    x2 * (y0 * z1 - z0 * y1)
  );
}

/**
 * Converts a body-fixed Float64 ENU-to-ECEF model matrix into a jitter-free Float32
 * Relative-To-Center (RTC) WebGL2 model matrix in J2000 ecliptic world space.
 */
export function enuMatrixToWorldRtcMatrix(
  enuMat4: Float64Array,
  bodyPosKm: Vec3d,
  focusBasis: Basis3d,
  eyeKm: Vec3d,
): Float32Array {
  const c0 = localToWorldDirection(
    { x: enuMat4[0] ?? 0, y: enuMat4[1] ?? 0, z: enuMat4[2] ?? 0 },
    focusBasis,
  );
  const c1 = localToWorldDirection(
    { x: enuMat4[4] ?? 0, y: enuMat4[5] ?? 0, z: enuMat4[6] ?? 0 },
    focusBasis,
  );
  const c2 = localToWorldDirection(
    { x: enuMat4[8] ?? 0, y: enuMat4[9] ?? 0, z: enuMat4[10] ?? 0 },
    focusBasis,
  );
  const tWorldLocal = localToWorldDirection(
    { x: enuMat4[12] ?? 0, y: enuMat4[13] ?? 0, z: enuMat4[14] ?? 0 },
    focusBasis,
  );

  const out = new Float32Array(16);
  out[0] = c0.x;
  out[1] = c0.y;
  out[2] = c0.z;
  out[3] = 0;
  out[4] = c1.x;
  out[5] = c1.y;
  out[6] = c1.z;
  out[7] = 0;
  out[8] = c2.x;
  out[9] = c2.y;
  out[10] = c2.z;
  out[11] = 0;
  out[12] = bodyPosKm.x + tWorldLocal.x - eyeKm.x;
  out[13] = bodyPosKm.y + tWorldLocal.y - eyeKm.y;
  out[14] = bodyPosKm.z + tWorldLocal.z - eyeKm.z;
  out[15] = 1;
  return out;
}
