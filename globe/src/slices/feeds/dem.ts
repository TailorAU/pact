import zlib from "node:zlib";

export const DEM_MIN_ZOOM = 0;
export const DEM_MAX_TILE_ZOOM = 15;
export const DEM_MAX_PROFILE_ZOOM = 14;
export const DEM_DEFAULT_SAMPLES = 64;
export const DEM_MIN_SAMPLES = 2;
export const DEM_MAX_SAMPLES = 512;
export const DEM_MAX_INPUT_POINTS = 256;
export const DEM_MAX_PROFILE_TILES = 32;
export const DEM_AUTO_ZOOM_TILE_BUDGET = 16;
export const DEM_MAX_PNG_DIMENSION = 2048;
export const DEM_MAX_PNG_INFLATE_BYTES = 16 * 1024 * 1024;
export const MAX_DEM_MERCATOR_LAT = 85.05112877980659;
export const DEM_ATTRIBUTION =
  "Mapzen / AWS Open Data Elevation Tiles (Terrarium DEM) — SRTM, GMTED, NED, ETOPO1";
export const DEM_LICENSE =
  "Public Domain / Open Elevation Data (Mapzen / AWS Open Data Registry)";

const EARTH_MEAN_RADIUS_M = 6_371_008.8;
const EARTH_EQUATORIAL_CIRCUMFERENCE_M = 40_075_016.68557849;
const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const STRICT_NON_NEG_INT_RE = /^(?:0|[1-9]\d{0,9})$/;
const STRICT_NUMBER_RE = /^-?(?:\d+(?:\.\d+)?|\.\d+)$/;

export interface DemTileCoord {
  readonly z: number;
  readonly x: number;
  readonly y: number;
}

export interface DemTileFraction extends DemTileCoord {
  readonly fracX: number;
  readonly fracY: number;
}

export interface DemTileResult {
  readonly bytes: Uint8Array;
  readonly mode: "live" | "fallback";
}

export interface DecodedRgbPng {
  readonly width: number;
  readonly height: number;
  readonly rgb: Uint8Array;
}

export type DemLonLat = readonly [number, number];

export interface DemProfileRequest {
  readonly points: readonly DemLonLat[];
  readonly samples: number;
  readonly zoom?: number;
}

export interface DemProfileSample {
  readonly index: number;
  readonly distanceM: number;
  readonly lon: number;
  readonly lat: number;
  readonly elevationM: number;
}

export interface DemProfileSummary {
  readonly totalDistanceM: number;
  readonly minElevM: number;
  readonly maxElevM: number;
  readonly reliefM: number;
  readonly startElevM: number;
  readonly endElevM: number;
  readonly sampleCount: number;
  readonly zoomUsed: number;
}

export interface DemProfileResponse {
  readonly mode: "live" | "fallback";
  readonly fetchedAt: string;
  readonly samples: readonly DemProfileSample[];
  readonly summary: DemProfileSummary;
  readonly attribution: string;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function computeCrc32(bytes: Uint8Array, start = 0, end = bytes.byteLength): number {
  let crc = 0xffffffff;
  for (let i = start; i < end; i += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + data.byteLength);
  out.writeUInt32BE(data.byteLength, 0);
  out.write(type, 4, 4, "ascii");
  if (data.byteLength > 0) {
    Buffer.from(data.buffer, data.byteOffset, data.byteLength).copy(out, 8);
  }
  const crc = computeCrc32(out, 4, 8 + data.byteLength);
  out.writeUInt32BE(crc, 8 + data.byteLength);
  return out;
}

function normalizeZero(n: number): number {
  return Object.is(n, -0) ? 0 : n;
}

function roundTo(value: number, digits: number): number {
  const factor = Math.pow(10, digits);
  return normalizeZero(Math.round(value * factor) / factor);
}

/**
 * Checks the canonical 8-byte PNG file signature.
 */
export function isPngSignature(bytes: Uint8Array): boolean {
  if (bytes.byteLength < PNG_SIGNATURE.byteLength) {
    return false;
  }
  for (let i = 0; i < PNG_SIGNATURE.byteLength; i += 1) {
    if (bytes[i] !== PNG_SIGNATURE[i]) {
      return false;
    }
  }
  return true;
}

/**
 * Decodes Terrarium RGB channels to elevation in metres:
 *   elevation_m = (R * 256 + G + B / 256) - 32768
 */
export function decodeTerrariumElevationM(r: number, g: number, b: number): number {
  return r * 256 + g + b / 256 - 32768;
}

/**
 * Encodes an elevation in metres into Terrarium RGB channels [0..255].
 */
export function encodeTerrariumRgb(elevationM: number): [number, number, number] {
  const safe = Number.isFinite(elevationM) ? elevationM : 0;
  const units = Math.max(0, Math.min(0xffffff, Math.round((safe + 32768) * 256)));
  return [(units >>> 16) & 255, (units >>> 8) & 255, units & 255];
}

/**
 * Zero-dependency 8-bit RGB PNG encoder using Node's built-in node:zlib.
 */
export function encodeRgbPng(width: number, height: number, rgb: Uint8Array): Buffer {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > DEM_MAX_PNG_DIMENSION ||
    height > DEM_MAX_PNG_DIMENSION
  ) {
    throw new RangeError(`Invalid PNG dimensions: ${width}x${height}`);
  }
  const expectedRgbBytes = width * height * 3;
  if (rgb.byteLength !== expectedRgbBytes) {
    throw new RangeError(
      `Expected ${expectedRgbBytes} RGB bytes for ${width}x${height} PNG, got ${rgb.byteLength}`,
    );
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth = 8
  ihdr[9] = 2; // color type = 2 (Truecolour RGB)
  ihdr[10] = 0; // compression = deflate
  ihdr[11] = 0; // filter = adaptive
  ihdr[12] = 0; // interlace = none

  const stride = width * 3;
  const raw = Buffer.alloc(height * (1 + stride));
  for (let y = 0; y < height; y += 1) {
    const rowDst = y * (1 + stride);
    raw[rowDst] = 0; // PNG filter type 0 (None)
    const rowSrc = y * stride;
    raw.set(rgb.subarray(rowSrc, rowSrc + stride), rowDst + 1);
  }

  const compressed = zlib.deflateSync(raw);
  return Buffer.concat([
    Buffer.from(PNG_SIGNATURE),
    makePngChunk("IHDR", ihdr),
    makePngChunk("IDAT", compressed),
    makePngChunk("IEND", new Uint8Array(0)),
  ]);
}

/**
 * Generates a deterministic constant-elevation Terrarium RGB PNG tile.
 */
export function encodeConstantTerrariumPng(
  width: number,
  height: number,
  elevationM: number,
): Buffer {
  const [r, g, b] = encodeTerrariumRgb(elevationM);
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0; i < rgb.byteLength; i += 3) {
    rgb[i] = r;
    rgb[i + 1] = g;
    rgb[i + 2] = b;
  }
  return encodeRgbPng(width, height, rgb);
}

/**
 * Precomputed 256x256 deterministic sea-level Terrarium PNG (RGB(128, 0, 0) = 0 m).
 */
export const SEA_LEVEL_TERRARIUM_256_PNG: Buffer = encodeConstantTerrariumPng(256, 256, 0);

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) {
    return a;
  }
  if (pb <= pc) {
    return b;
  }
  return c;
}

/**
 * Zero-dependency 8-bit non-interlaced PNG decoder using node:zlib.
 * Supports PNG filter types 0 (None), 1 (Sub), 2 (Up), 3 (Average), and 4 (Paeth),
 * and color types 0 (Grayscale), 2 (RGB), 3 (Indexed PLTE), 4 (Grayscale+Alpha), and 6 (RGBA).
 */
export function decodePngToRgb(bytes: Uint8Array): DecodedRgbPng {
  if (!isPngSignature(bytes)) {
    throw new Error("Invalid PNG signature");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = -1;
  let sawIhdr = false;
  let sawIend = false;
  let palette: Uint8Array | null = null;
  const idatChunks: Uint8Array[] = [];
  let totalIdatBytes = 0;

  while (offset + 12 <= bytes.byteLength) {
    const length = view.getUint32(offset, false);
    const typeStart = offset + 4;
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    const crcEnd = dataEnd + 4;
    if (length > 0x7fffffff || crcEnd > bytes.byteLength) {
      throw new Error("Truncated or oversized PNG chunk");
    }
    const type = String.fromCharCode(
      bytes[typeStart]!,
      bytes[typeStart + 1]!,
      bytes[typeStart + 2]!,
      bytes[typeStart + 3]!,
    );

    if (type === "IHDR") {
      if (sawIhdr || length !== 13) {
        throw new Error("Invalid PNG IHDR chunk");
      }
      width = view.getUint32(dataStart, false);
      height = view.getUint32(dataStart + 4, false);
      bitDepth = bytes[dataStart + 8]!;
      colorType = bytes[dataStart + 9]!;
      const compression = bytes[dataStart + 10]!;
      const filterMethod = bytes[dataStart + 11]!;
      const interlace = bytes[dataStart + 12]!;

      if (
        width < 1 ||
        height < 1 ||
        width > DEM_MAX_PNG_DIMENSION ||
        height > DEM_MAX_PNG_DIMENSION
      ) {
        throw new Error(`PNG dimensions out of allowed bounds: ${width}x${height}`);
      }
      if (bitDepth !== 8) {
        throw new Error(`Unsupported PNG bit depth: ${bitDepth}`);
      }
      if (compression !== 0 || filterMethod !== 0 || interlace !== 0) {
        throw new Error("Unsupported PNG compression, filter, or interlace method");
      }
      sawIhdr = true;
    } else if (type === "PLTE") {
      if (length === 0 || length % 3 !== 0) {
        throw new Error("Invalid PNG PLTE palette length");
      }
      palette = bytes.subarray(dataStart, dataEnd);
    } else if (type === "IDAT") {
      if (!sawIhdr) {
        throw new Error("PNG IDAT appeared before IHDR");
      }
      totalIdatBytes += length;
      if (totalIdatBytes > DEM_MAX_PNG_INFLATE_BYTES) {
        throw new Error("PNG IDAT payload exceeds maximum byte budget");
      }
      idatChunks.push(bytes.subarray(dataStart, dataEnd));
    } else if (type === "IEND") {
      sawIend = true;
      break;
    }

    offset = crcEnd;
  }

  if (!sawIhdr || !sawIend || idatChunks.length === 0) {
    throw new Error("Incomplete PNG stream (missing IHDR, IDAT, or IEND)");
  }

  let bpp: number;
  switch (colorType) {
    case 0:
      bpp = 1;
      break;
    case 2:
      bpp = 3;
      break;
    case 3:
      bpp = 1;
      if (!palette) {
        throw new Error("Indexed PNG missing PLTE chunk");
      }
      break;
    case 4:
      bpp = 2;
      break;
    case 6:
      bpp = 4;
      break;
    default:
      throw new Error(`Unsupported PNG color type: ${colorType}`);
  }

  const stride = width * bpp;
  const expectedInflated = height * (1 + stride);
  if (expectedInflated > DEM_MAX_PNG_INFLATE_BYTES) {
    throw new Error("Inflated PNG size exceeds hard cap");
  }

  const combinedIdat = Buffer.concat(idatChunks);
  const inflated = zlib.inflateSync(combinedIdat, { maxOutputLength: expectedInflated });
  if (inflated.byteLength !== expectedInflated) {
    throw new Error(
      `Inflated PNG length mismatch: expected ${expectedInflated}, got ${inflated.byteLength}`,
    );
  }

  const prevRow = new Uint8Array(stride);
  const curRow = new Uint8Array(stride);
  const rgb = new Uint8Array(width * height * 3);

  for (let y = 0; y < height; y += 1) {
    const rowOff = y * (1 + stride);
    const filterType = inflated[rowOff]!;
    for (let i = 0; i < stride; i += 1) {
      const raw = inflated[rowOff + 1 + i]!;
      const a = i >= bpp ? curRow[i - bpp]! : 0;
      const b = y > 0 ? prevRow[i]! : 0;
      const c = y > 0 && i >= bpp ? prevRow[i - bpp]! : 0;

      let recon: number;
      if (filterType === 0) {
        recon = raw;
      } else if (filterType === 1) {
        recon = (raw + a) & 0xff;
      } else if (filterType === 2) {
        recon = (raw + b) & 0xff;
      } else if (filterType === 3) {
        recon = (raw + ((a + b) >>> 1)) & 0xff;
      } else if (filterType === 4) {
        recon = (raw + paethPredictor(a, b, c)) & 0xff;
      } else {
        throw new Error(`Unsupported PNG scanline filter type: ${filterType}`);
      }
      curRow[i] = recon;
    }

    const outRowOff = y * width * 3;
    if (colorType === 2) {
      rgb.set(curRow, outRowOff);
    } else if (colorType === 6) {
      for (let x = 0; x < width; x += 1) {
        const s = x * 4;
        const d = outRowOff + x * 3;
        rgb[d] = curRow[s]!;
        rgb[d + 1] = curRow[s + 1]!;
        rgb[d + 2] = curRow[s + 2]!;
      }
    } else if (colorType === 0) {
      for (let x = 0; x < width; x += 1) {
        const v = curRow[x]!;
        const d = outRowOff + x * 3;
        rgb[d] = v;
        rgb[d + 1] = v;
        rgb[d + 2] = v;
      }
    } else if (colorType === 4) {
      for (let x = 0; x < width; x += 1) {
        const v = curRow[x * 2]!;
        const d = outRowOff + x * 3;
        rgb[d] = v;
        rgb[d + 1] = v;
        rgb[d + 2] = v;
      }
    } else if (colorType === 3 && palette) {
      const paletteEntries = Math.floor(palette.byteLength / 3);
      for (let x = 0; x < width; x += 1) {
        const idx = curRow[x]!;
        if (idx >= paletteEntries) {
          throw new Error(`PNG palette index ${idx} out of bounds (${paletteEntries})`);
        }
        const d = outRowOff + x * 3;
        rgb[d] = palette[idx * 3]!;
        rgb[d + 1] = palette[idx * 3 + 1]!;
        rgb[d + 2] = palette[idx * 3 + 2]!;
      }
    }

    prevRow.set(curRow);
  }

  return { width, height, rgb };
}

/**
 * Strictly validates DEM slippy-tile coordinates: z in 0..15, integer x/y in 0..(2^z - 1).
 */
export function validateDemTileCoords(zRaw: string, xRaw: string, yRaw: string): DemTileCoord {
  if (
    !STRICT_NON_NEG_INT_RE.test(zRaw) ||
    !STRICT_NON_NEG_INT_RE.test(xRaw) ||
    !STRICT_NON_NEG_INT_RE.test(yRaw)
  ) {
    throw new RangeError("DEM tile coordinates z, x, y must be non-negative integers");
  }
  const z = Number.parseInt(zRaw, 10);
  const x = Number.parseInt(xRaw, 10);
  const y = Number.parseInt(yRaw, 10);
  if (z < DEM_MIN_ZOOM || z > DEM_MAX_TILE_ZOOM) {
    throw new RangeError(`DEM tile zoom must be an integer between ${DEM_MIN_ZOOM} and ${DEM_MAX_TILE_ZOOM}`);
  }
  const maxCoord = (1 << z) - 1;
  if (x < 0 || x > maxCoord || y < 0 || y > maxCoord) {
    throw new RangeError(
      `DEM tile coordinates (${x}, ${y}) out of range 0..${maxCoord} for zoom ${z}`,
    );
  }
  return { z, x, y };
}

/**
 * Converts (latDeg, lonDeg) to slippy tile (z, x, y) and sub-tile fractions [0, 1).
 * Matches globe/src/client/terrain-dem.ts exactly.
 */
export function latLonToDemTileFraction(latDeg: number, lonDeg: number, z: number): DemTileFraction {
  const safeZ = Math.max(DEM_MIN_ZOOM, Math.min(DEM_MAX_TILE_ZOOM, Math.floor(z)));
  const n = Math.pow(2, safeZ);
  const clampedLat = Math.max(-MAX_DEM_MERCATOR_LAT, Math.min(MAX_DEM_MERCATOR_LAT, latDeg));
  const wrappedLon = ((((lonDeg + 180) % 360) + 360) % 360) - 180;
  const txFloat = Math.max(0, Math.min(n - 1e-12, ((wrappedLon + 180) / 360) * n));
  const latRad = (clampedLat * Math.PI) / 180;
  const mercY = (1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) * 0.5;
  const tyFloat = Math.max(0, Math.min(n - 1e-12, mercY * n));
  const x = Math.floor(txFloat);
  const y = Math.floor(tyFloat);
  return {
    z: safeZ,
    x,
    y,
    fracX: txFloat - x,
    fracY: tyFloat - y,
  };
}

/**
 * Bilinearly samples Terrarium elevation (metres) from a decoded RGB PNG tile.
 */
export function sampleTerrariumPngBilinear(
  decoded: DecodedRgbPng,
  fracX: number,
  fracY: number,
): number {
  const maxX = Math.max(0, decoded.width - 1);
  const maxY = Math.max(0, decoded.height - 1);
  const px = Math.max(0, Math.min(maxX, fracX * maxX));
  const py = Math.max(0, Math.min(maxY, fracY * maxY));
  const x0 = Math.floor(px);
  const y0 = Math.floor(py);
  const x1 = Math.min(maxX, x0 + 1);
  const y1 = Math.min(maxY, y0 + 1);
  const fx = px - x0;
  const fy = py - y0;

  const sampleAt = (ix: number, iy: number): number => {
    const off = (iy * decoded.width + ix) * 3;
    return decodeTerrariumElevationM(
      decoded.rgb[off] ?? 128,
      decoded.rgb[off + 1] ?? 0,
      decoded.rgb[off + 2] ?? 0,
    );
  };

  const e00 = sampleAt(x0, y0);
  const e10 = sampleAt(x1, y0);
  const e01 = sampleAt(x0, y1);
  const e11 = sampleAt(x1, y1);
  const top = e00 + (e10 - e00) * fx;
  const bottom = e01 + (e11 - e01) * fx;
  return top + (bottom - top) * fy;
}

/**
 * Great-circle Haversine distance in metres on mean Earth sphere.
 */
export function haversineDistanceM(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const sinHalfLat = Math.sin(dLat / 2);
  const sinHalfLon = Math.sin(dLon / 2);
  const a =
    sinHalfLat * sinHalfLat +
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * sinHalfLon * sinHalfLon;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  return EARTH_MEAN_RADIUS_M * c;
}

function validateLonLatPair(lon: unknown, lat: unknown): DemLonLat {
  if (
    typeof lon !== "number" ||
    typeof lat !== "number" ||
    !Number.isFinite(lon) ||
    !Number.isFinite(lat)
  ) {
    throw new RangeError("Transect coordinates must be finite numeric [lon, lat] pairs");
  }
  if (lon < -180 || lon > 180 || lat < -90 || lat > 90) {
    throw new RangeError("Transect coordinates out of WGS84 bounds (lon -180..180, lat -90..90)");
  }
  return [normalizeZero(lon), normalizeZero(lat)];
}

/**
 * Parses transect points from semicolon-separated `lon,lat;lon,lat` text,
 * JSON string `[[lon,lat],...]`, or an array of `[lon, lat]` tuples.
 */
export function parseDemProfilePoints(raw: unknown): readonly DemLonLat[] {
  let pairs: DemLonLat[] = [];

  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      throw new RangeError("points parameter is required with at least 2 lon,lat coordinates");
    }
    if (trimmed.startsWith("[")) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        throw new RangeError("Malformed JSON points array");
      }
      return parseDemProfilePoints(parsed);
    }
    const segments = trimmed.split(";").map((s) => s.trim()).filter((s) => s.length > 0);
    if (segments.length < 2 || segments.length > DEM_MAX_INPUT_POINTS) {
      throw new RangeError(
        `points must contain between 2 and ${DEM_MAX_INPUT_POINTS} coordinates`,
      );
    }
    pairs = segments.map((seg) => {
      const parts = seg.split(",").map((p) => p.trim());
      if (parts.length !== 2 || !STRICT_NUMBER_RE.test(parts[0]!) || !STRICT_NUMBER_RE.test(parts[1]!)) {
        throw new RangeError(`Invalid lon,lat coordinate pair: '${seg}'`);
      }
      return validateLonLatPair(Number(parts[0]), Number(parts[1]));
    });
  } else if (Array.isArray(raw)) {
    if (raw.length < 2 || raw.length > DEM_MAX_INPUT_POINTS) {
      throw new RangeError(
        `points must contain between 2 and ${DEM_MAX_INPUT_POINTS} coordinates`,
      );
    }
    pairs = raw.map((item) => {
      if (!Array.isArray(item) || item.length !== 2) {
        throw new RangeError("Each transect point must be a [lon, lat] pair");
      }
      return validateLonLatPair(item[0], item[1]);
    });
  } else {
    throw new RangeError("points must be a 'lon,lat;lon,lat' string or [[lon, lat], ...] array");
  }

  return pairs;
}

function parseStrictBoundedInt(
  raw: unknown,
  label: string,
  min: number,
  max: number,
): number {
  let value: number;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!STRICT_NON_NEG_INT_RE.test(trimmed)) {
      throw new RangeError(`${label} must be an integer between ${min} and ${max}`);
    }
    value = Number.parseInt(trimmed, 10);
  } else if (typeof raw === "number" && Number.isInteger(raw)) {
    value = raw;
  } else {
    throw new RangeError(`${label} must be an integer between ${min} and ${max}`);
  }
  if (value < min || value > max) {
    throw new RangeError(`${label} must be an integer between ${min} and ${max}`);
  }
  return value;
}

export function parseDemProfileQuery(url: URL): DemProfileRequest {
  const rawPoints = url.searchParams.get("points");
  if (rawPoints === null) {
    throw new RangeError("Missing required points query parameter");
  }
  const points = parseDemProfilePoints(rawPoints);
  const rawSamples = url.searchParams.get("samples");
  const samples =
    rawSamples !== null
      ? parseStrictBoundedInt(rawSamples, "samples", DEM_MIN_SAMPLES, DEM_MAX_SAMPLES)
      : DEM_DEFAULT_SAMPLES;
  const rawZoom = url.searchParams.get("zoom");
  if (rawZoom !== null) {
    const zoom = parseStrictBoundedInt(rawZoom, "zoom", DEM_MIN_ZOOM, DEM_MAX_PROFILE_ZOOM);
    return { points, samples, zoom };
  }
  return { points, samples };
}

export function parseDemProfileBody(body: unknown): DemProfileRequest {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new RangeError("Request body must be a JSON object with a points property");
  }
  const rec = body as Record<string, unknown>;
  const points = parseDemProfilePoints(rec["points"]);
  const samples =
    rec["samples"] !== undefined
      ? parseStrictBoundedInt(rec["samples"], "samples", DEM_MIN_SAMPLES, DEM_MAX_SAMPLES)
      : DEM_DEFAULT_SAMPLES;
  if (rec["zoom"] !== undefined) {
    const zoom = parseStrictBoundedInt(rec["zoom"], "zoom", DEM_MIN_ZOOM, DEM_MAX_PROFILE_ZOOM);
    return { points, samples, zoom };
  }
  return { points, samples };
}

export interface ResampledPosition {
  readonly index: number;
  readonly distanceM: number;
  readonly lon: number;
  readonly lat: number;
}

export function resamplePolyline(
  points: readonly DemLonLat[],
  sampleCount: number,
): { readonly totalDistanceM: number; readonly positions: readonly ResampledPosition[] } {
  const cumulative: number[] = [0];
  let totalDistanceM = 0;
  for (let i = 1; i < points.length; i += 1) {
    const prev = points[i - 1]!;
    const curr = points[i]!;
    totalDistanceM += haversineDistanceM(prev[0], prev[1], curr[0], curr[1]);
    cumulative.push(totalDistanceM);
  }

  const positions: ResampledPosition[] = [];
  if (totalDistanceM === 0) {
    const p0 = points[0]!;
    for (let i = 0; i < sampleCount; i += 1) {
      positions.push({
        index: i,
        distanceM: 0,
        lon: roundTo(p0[0], 6),
        lat: roundTo(p0[1], 6),
      });
    }
    return { totalDistanceM: 0, positions };
  }

  let segIdx = 0;
  for (let i = 0; i < sampleCount; i += 1) {
    const targetD = i === sampleCount - 1 ? totalDistanceM : (i / (sampleCount - 1)) * totalDistanceM;
    while (segIdx < cumulative.length - 2 && cumulative[segIdx + 1]! < targetD) {
      segIdx += 1;
    }
    const segStart = cumulative[segIdx]!;
    const segEnd = cumulative[segIdx + 1]!;
    const segLen = segEnd - segStart;
    const t = segLen > 0 ? Math.max(0, Math.min(1, (targetD - segStart) / segLen)) : 0;
    const a = points[segIdx]!;
    const b = points[segIdx + 1]!;
    const lon = a[0] + (b[0] - a[0]) * t;
    const lat = a[1] + (b[1] - a[1]) * t;
    positions.push({
      index: i,
      distanceM: roundTo(targetD, 2),
      lon: roundTo(lon, 6),
      lat: roundTo(lat, 6),
    });
  }

  return { totalDistanceM: roundTo(totalDistanceM, 2), positions };
}

function countUniqueTilesAtZoom(
  positions: readonly { readonly lon: number; readonly lat: number }[],
  zoom: number,
): number {
  const keys = new Set<string>();
  for (const pos of positions) {
    const frac = latLonToDemTileFraction(pos.lat, pos.lon, zoom);
    keys.add(`${frac.x}/${frac.y}`);
  }
  return keys.size;
}

export function selectProfileZoom(
  positions: readonly { readonly lon: number; readonly lat: number }[],
  totalDistanceM: number,
  requestedZoom?: number,
): number {
  if (requestedZoom !== undefined) {
    const uniqueCount = countUniqueTilesAtZoom(positions, requestedZoom);
    if (uniqueCount > DEM_MAX_PROFILE_TILES) {
      throw new RangeError(
        `Requested zoom ${requestedZoom} spans ${uniqueCount} DEM tiles (max ${DEM_MAX_PROFILE_TILES}); lower zoom or shorten transect`,
      );
    }
    return requestedZoom;
  }

  const avgLat =
    positions.reduce((acc, p) => acc + p.lat, 0) / Math.max(1, positions.length);
  const cosLat = Math.max(0.15, Math.cos((avgLat * Math.PI) / 180));
  const rawStepM = totalDistanceM > 0 ? totalDistanceM / Math.max(1, positions.length - 1) : 30;
  const targetStepM =
    totalDistanceM > 0 ? Math.min(rawStepM, totalDistanceM / 32) : 30;
  // Target roughly 1 pixel per sample spacing, clamped to [0, 14]
  const rawZoom = Math.ceil(
    Math.log2((EARTH_EQUATORIAL_CIRCUMFERENCE_M * cosLat) / (256 * Math.max(1, targetStepM))),
  );
  let zoom = Math.max(DEM_MIN_ZOOM, Math.min(DEM_MAX_PROFILE_ZOOM, rawZoom));
  while (zoom > DEM_MIN_ZOOM && countUniqueTilesAtZoom(positions, zoom) > DEM_AUTO_ZOOM_TILE_BUDGET) {
    zoom -= 1;
  }
  return zoom;
}

/**
 * Evaluates a multi-point elevation transect by sampling Terrarium DEM tiles
 * with pure Node PNG decoding and bilinear interpolation.
 */
export async function buildDemProfile(
  request: DemProfileRequest,
  loadTile: (z: number, x: number, y: number) => Promise<DemTileResult>,
  fetchedAt = new Date().toISOString(),
): Promise<DemProfileResponse> {
  const { totalDistanceM, positions } = resamplePolyline(request.points, request.samples);
  const zoomUsed = selectProfileZoom(positions, totalDistanceM, request.zoom);

  const fractions = positions.map((pos) => latLonToDemTileFraction(pos.lat, pos.lon, zoomUsed));
  const uniqueCoords = new Map<string, DemTileCoord>();
  for (const frac of fractions) {
    const key = `${frac.z}/${frac.x}/${frac.y}`;
    if (!uniqueCoords.has(key)) {
      uniqueCoords.set(key, { z: frac.z, x: frac.x, y: frac.y });
    }
  }

  const decodedTiles = new Map<string, DecodedRgbPng>();
  let allLive = uniqueCoords.size > 0;

  await Promise.all(
    [...uniqueCoords.entries()].map(async ([key, coord]) => {
      const tile = await loadTile(coord.z, coord.x, coord.y);
      if (tile.mode !== "live") {
        allLive = false;
      }
      try {
        decodedTiles.set(key, decodePngToRgb(tile.bytes));
      } catch {
        allLive = false;
        decodedTiles.set(key, decodePngToRgb(SEA_LEVEL_TERRARIUM_256_PNG));
      }
    }),
  );

  const samples: DemProfileSample[] = [];
  let minElevM = Number.POSITIVE_INFINITY;
  let maxElevM = Number.NEGATIVE_INFINITY;

  for (let i = 0; i < positions.length; i += 1) {
    const pos = positions[i]!;
    const frac = fractions[i]!;
    const tileKey = `${frac.z}/${frac.x}/${frac.y}`;
    const decoded = decodedTiles.get(tileKey);
    const rawElev = decoded ? sampleTerrariumPngBilinear(decoded, frac.fracX, frac.fracY) : 0;
    const elevationM = roundTo(rawElev, 2);
    if (elevationM < minElevM) minElevM = elevationM;
    if (elevationM > maxElevM) maxElevM = elevationM;
    samples.push({
      index: pos.index,
      distanceM: pos.distanceM,
      lon: pos.lon,
      lat: pos.lat,
      elevationM,
    });
  }

  const safeMin = Number.isFinite(minElevM) ? minElevM : 0;
  const safeMax = Number.isFinite(maxElevM) ? maxElevM : 0;
  const startElevM = samples[0]?.elevationM ?? 0;
  const endElevM = samples[samples.length - 1]?.elevationM ?? 0;

  return {
    mode: allLive ? "live" : "fallback",
    fetchedAt,
    samples,
    summary: {
      totalDistanceM,
      minElevM: safeMin,
      maxElevM: safeMax,
      reliefM: roundTo(safeMax - safeMin, 2),
      startElevM,
      endElevM,
      sampleCount: samples.length,
      zoomUsed,
    },
    attribution: DEM_ATTRIBUTION,
  };
}
