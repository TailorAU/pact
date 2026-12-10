/**
 * Browser-safe, zero-dependency Terrain DEM decoder and bilinear elevation sampler
 * supporting Terrarium and Terrain-RGB tile pyramids with bounded LRU caching,
 * in-flight request deduplication, AbortController cleanup, and parent-tile fallback.
 *
 * Strictly zero DOM-only type references so both browser SDK bundles and Node test
 * suites import and compile this module cleanly.
 */
import type { TerrainDemConfig, TerrainDemEncoding } from "./fabric-overlay-types.js";

export const DEFAULT_DEM_MAX_CACHE_TILES = 96;
export const MAX_DEM_MERCATOR_LAT = 85.05112877980659;

export interface DemTilePixels {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array | Uint8ClampedArray;
}

export interface DemTileFraction {
  readonly z: number;
  readonly x: number;
  readonly y: number;
  readonly fracX: number;
  readonly fracY: number;
}

export interface TerrainDemSamplerOptions {
  readonly maxCacheTiles?: number;
  readonly fetchImpl?: (url: string, init?: { readonly signal?: AbortSignal }) => Promise<Response>;
  readonly decodeImageToRgba?: (bytes: ArrayBuffer, mimeType?: string) => Promise<DemTilePixels | null>;
  readonly onTileLoaded?: (z: number, x: number, y: number) => void;
}

interface CachedDemTile {
  readonly key: string;
  readonly z: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly elevations: Float32Array;
}

interface InFlightDemTile {
  readonly promise: Promise<boolean>;
  readonly abort: AbortController;
}

interface BrowserImageBitmapLike {
  readonly width: number;
  readonly height: number;
  close(): void;
}

interface BrowserCanvas2dContextLike {
  drawImage(image: BrowserImageBitmapLike, dx: number, dy: number): void;
  getImageData(
    sx: number,
    sy: number,
    sw: number,
    sh: number,
  ): { readonly width: number; readonly height: number; readonly data: Uint8ClampedArray };
}

interface BrowserCanvasLike {
  width: number;
  height: number;
  getContext(
    contextId: "2d",
    options?: { readonly willReadFrequently?: boolean },
  ): BrowserCanvas2dContextLike | null;
}

/**
 * Decodes Terrarium RGB channels to elevation in meters:
 *   elevation_m = (R * 256 + G + B / 256) - 32768
 */
export function decodeTerrariumElevationM(r: number, g: number, b: number): number {
  return r * 256 + g + b / 256 - 32768;
}

/**
 * Decodes Terrain-RGB channels to elevation in meters:
 *   elevation_m = -10000 + (R * 65536 + G * 256 + B) * 0.1
 */
export function decodeTerrainRgbElevationM(r: number, g: number, b: number): number {
  return -10000 + (r * 65536 + g * 256 + b) * 0.1;
}

/**
 * Decodes an RGB triplet using the configured DEM encoding.
 */
export function decodeDemRgbElevationM(
  encoding: TerrainDemEncoding,
  r: number,
  g: number,
  b: number,
): number {
  return encoding === "terrain-rgb"
    ? decodeTerrainRgbElevationM(r, g, b)
    : decodeTerrariumElevationM(r, g, b);
}

/**
 * Encodes an elevation in meters into Terrarium RGB channels [0..255].
 */
export function encodeTerrariumRgb(elevationM: number): [number, number, number] {
  const safe = Number.isFinite(elevationM) ? elevationM : 0;
  const units = Math.max(0, Math.min(0xffffff, Math.round((safe + 32768) * 256)));
  return [(units >>> 16) & 255, (units >>> 8) & 255, units & 255];
}

/**
 * Encodes an elevation in meters into Terrain-RGB channels [0..255].
 */
export function encodeTerrainRgb(elevationM: number): [number, number, number] {
  const safe = Number.isFinite(elevationM) ? elevationM : 0;
  const units = Math.max(0, Math.min(0xffffff, Math.round((safe + 10000) * 10)));
  return [(units >>> 16) & 255, (units >>> 8) & 255, units & 255];
}

/**
 * Wraps longitude into [-180, 180) and clamps latitude into WebMercator bounds,
 * returning integer tile coordinates (x, y) and sub-tile fractions in [0, 1).
 */
export function latLonToDemTileFraction(latDeg: number, lonDeg: number, z: number): DemTileFraction {
  const safeZ = Math.max(0, Math.min(22, Math.floor(z)));
  const n = Math.pow(2, safeZ);
  const clampedLat = Math.max(-MAX_DEM_MERCATOR_LAT, Math.min(MAX_DEM_MERCATOR_LAT, latDeg));
  const wrappedLon = (((lonDeg + 180) % 360) + 360) % 360 - 180;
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
 * Checks whether (latDeg, lonDeg) lies inside optional [west, south, east, north] bounds.
 */
export function isWithinDemBounds(
  latDeg: number,
  lonDeg: number,
  bounds?: readonly [number, number, number, number],
): boolean {
  if (!bounds) {
    return true;
  }
  const [west, south, east, north] = bounds;
  if (latDeg < south || latDeg > north) {
    return false;
  }
  const wrappedLon = (((lonDeg + 180) % 360) + 360) % 360 - 180;
  if (west <= east) {
    return wrappedLon >= west && wrappedLon <= east;
  }
  // Antimeridian-crossing bounds (west > east)
  return wrappedLon >= west || wrappedLon <= east;
}

/**
 * Expands a DEM URL template containing {z}, {x}, {y}, or TMS {-y} tokens.
 */
export function buildDemTileUrl(urlTemplate: string, z: number, x: number, y: number): string {
  const flippedY = Math.pow(2, z) - 1 - y;
  return urlTemplate
    .replace(/\{z\}/g, String(z))
    .replace(/\{x\}/g, String(x))
    .replace(/\{-y\}/g, String(flippedY))
    .replace(/\{y\}/g, String(y));
}

function makeDemTileKey(z: number, x: number, y: number): string {
  return `${z}/${x}/${y}`;
}

function decodeRgbaGridToElevations(
  encoding: TerrainDemEncoding,
  width: number,
  height: number,
  rgba: Uint8Array | Uint8ClampedArray,
): Float32Array {
  const count = width * height;
  const elevations = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    const off = i * 4;
    const r = rgba[off] ?? 0;
    const g = rgba[off + 1] ?? 0;
    const b = rgba[off + 2] ?? 0;
    elevations[i] = decodeDemRgbElevationM(encoding, r, g, b);
  }
  return elevations;
}

function sampleBilinearTile(tile: CachedDemTile, fracX: number, fracY: number): number {
  const maxX = Math.max(0, tile.width - 1);
  const maxY = Math.max(0, tile.height - 1);
  const px = Math.max(0, Math.min(maxX, fracX * maxX));
  const py = Math.max(0, Math.min(maxY, fracY * maxY));
  const x0 = Math.floor(px);
  const y0 = Math.floor(py);
  const x1 = Math.min(maxX, x0 + 1);
  const y1 = Math.min(maxY, y0 + 1);
  const fx = px - x0;
  const fy = py - y0;

  const row0 = y0 * tile.width;
  const row1 = y1 * tile.width;
  const e00 = tile.elevations[row0 + x0] ?? 0;
  const e10 = tile.elevations[row0 + x1] ?? e00;
  const e01 = tile.elevations[row1 + x0] ?? e00;
  const e11 = tile.elevations[row1 + x1] ?? e00;

  const top = e00 + (e10 - e00) * fx;
  const bottom = e01 + (e11 - e01) * fx;
  return top + (bottom - top) * fy;
}

async function defaultBrowserDecodeImageToRgba(
  bytes: ArrayBuffer,
  mimeType?: string,
): Promise<DemTilePixels | null> {
  const g = globalThis as unknown as Record<string, unknown>;
  const createBitmap = g["createImageBitmap"];
  if (typeof createBitmap !== "function") {
    return null;
  }
  const blob = new Blob([bytes], { type: mimeType && mimeType.length > 0 ? mimeType : "image/png" });
  let bitmap: BrowserImageBitmapLike;
  try {
    bitmap = await (
      createBitmap as (
        source: Blob,
        options?: { readonly colorSpaceConversion?: string; readonly premultiplyAlpha?: string },
      ) => Promise<BrowserImageBitmapLike>
    )(blob, { colorSpaceConversion: "none", premultiplyAlpha: "none" });
  } catch {
    bitmap = await (createBitmap as (source: Blob) => Promise<BrowserImageBitmapLike>)(blob);
  }

  try {
    const width = bitmap.width;
    const height = bitmap.height;
    if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
      return null;
    }

    let canvas: BrowserCanvasLike | null = null;
    const OffscreenCanvasCtor = g["OffscreenCanvas"];
    if (typeof OffscreenCanvasCtor === "function") {
      canvas = new (OffscreenCanvasCtor as new (w: number, h: number) => BrowserCanvasLike)(width, height);
    } else {
      const doc = g["document"] as { createElement?: (tag: string) => unknown } | undefined;
      if (doc && typeof doc.createElement === "function") {
        const el = doc.createElement("canvas") as BrowserCanvasLike;
        el.width = width;
        el.height = height;
        canvas = el;
      }
    }
    if (!canvas) {
      return null;
    }
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) {
      return null;
    }
    ctx.drawImage(bitmap, 0, 0);
    const imageData = ctx.getImageData(0, 0, width, height);
    return {
      width: imageData.width,
      height: imageData.height,
      rgba: imageData.data,
    };
  } finally {
    bitmap.close();
  }
}

/**
 * Stateful DEM tile pyramid sampler with bounded LRU cache, in-flight deduplication,
 * AbortController cancellation on config swap/dispose, synchronous parent-tile fallback,
 * and on-demand async tile fetching.
 */
export class TerrainDemSampler {
  private config: TerrainDemConfig | null = null;
  private readonly maxCacheTiles: number;
  private readonly fetchImpl: ((url: string, init?: { readonly signal?: AbortSignal }) => Promise<Response>) | null;
  private readonly decodeImageToRgba: (bytes: ArrayBuffer, mimeType?: string) => Promise<DemTilePixels | null>;
  private readonly onTileLoaded: ((z: number, x: number, y: number) => void) | null;
  private readonly cache = new Map<string, CachedDemTile>();
  private readonly inFlight = new Map<string, InFlightDemTile>();
  private generation = 0;
  private disposed = false;

  public constructor(config: TerrainDemConfig | null = null, options: TerrainDemSamplerOptions = {}) {
    const rawMax = options.maxCacheTiles ?? DEFAULT_DEM_MAX_CACHE_TILES;
    this.maxCacheTiles = Number.isFinite(rawMax) && rawMax >= 1 ? Math.floor(rawMax) : DEFAULT_DEM_MAX_CACHE_TILES;
    this.fetchImpl =
      options.fetchImpl ??
      (typeof globalThis.fetch === "function" ? (url, init) => globalThis.fetch(url, init) : null);
    this.decodeImageToRgba = options.decodeImageToRgba ?? defaultBrowserDecodeImageToRgba;
    this.onTileLoaded = options.onTileLoaded ?? null;
    if (config) {
      this.config = { ...config };
    }
  }

  public getConfig(): TerrainDemConfig | null {
    return this.config ? { ...this.config } : null;
  }

  public getVerticalExaggeration(): number {
    const ex = this.config?.verticalExaggeration;
    return typeof ex === "number" && Number.isFinite(ex) && ex > 0 ? ex : 1;
  }

  public getCacheSize(): number {
    return this.cache.size;
  }

  public getInFlightCount(): number {
    return this.inFlight.size;
  }

  public hasTile(z: number, x: number, y: number): boolean {
    return this.cache.has(makeDemTileKey(z, x, y));
  }

  public buildTileUrl(z: number, x: number, y: number): string | null {
    if (!this.config || !this.config.urlTemplate) {
      return null;
    }
    return buildDemTileUrl(this.config.urlTemplate, z, x, y);
  }

  public setConfig(config: TerrainDemConfig | null): void {
    this.generation += 1;
    this.abortAllInFlight();
    this.cache.clear();
    this.config = config ? { ...config } : null;
  }

  /**
   * Injects decoded RGBA pixels for tile (z, x, y) directly into the LRU cache.
   * Useful for deterministic unit tests and preloaded local tiles.
   */
  public injectTilePixels(
    z: number,
    x: number,
    y: number,
    width: number,
    height: number,
    rgba: Uint8Array | Uint8ClampedArray,
  ): void {
    if (!Number.isInteger(z) || z < 0 || !Number.isInteger(x) || x < 0 || !Number.isInteger(y) || y < 0) {
      throw new RangeError(`Invalid DEM tile coordinates (${z}/${x}/${y})`);
    }
    if (!Number.isInteger(width) || width < 1 || !Number.isInteger(height) || height < 1) {
      throw new RangeError(`Invalid DEM tile dimensions (${width}x${height})`);
    }
    const requiredBytes = width * height * 4;
    if (rgba.length < requiredBytes) {
      throw new RangeError(`DEM RGBA buffer too small: expected >= ${requiredBytes} bytes, got ${rgba.length}`);
    }
    const encoding: TerrainDemEncoding = this.config?.encoding ?? "terrarium";
    const elevations = decodeRgbaGridToElevations(encoding, width, height, rgba);
    this.insertCacheTile({
      key: makeDemTileKey(z, x, y),
      z,
      x,
      y,
      width,
      height,
      elevations,
    });
  }

  /**
   * Synchronously samples bilinear elevation in meters at (lat, lon).
   * Walks loaded tiles from preferredZoom (or maxZoom) down to minZoom so parent tiles
   * provide smooth elevation fallback while higher-resolution child tiles stream in.
   */
  public sampleElevationM(lat: number, lon: number, preferredZoom?: number): number | null {
    if (this.disposed || !this.config || !Number.isFinite(lat) || !Number.isFinite(lon)) {
      return null;
    }
    if (!isWithinDemBounds(lat, lon, this.config.bounds)) {
      return null;
    }
    const { minZoom, maxZoom } = this.resolveZoomRange();
    const startZoom =
      preferredZoom !== undefined && Number.isFinite(preferredZoom)
        ? Math.max(minZoom, Math.min(maxZoom, Math.floor(preferredZoom)))
        : maxZoom;

    for (let z = startZoom; z >= minZoom; z -= 1) {
      const frac = latLonToDemTileFraction(lat, lon, z);
      const cached = this.touchCacheTile(makeDemTileKey(z, frac.x, frac.y));
      if (cached) {
        return sampleBilinearTile(cached, frac.fracX, frac.fracY);
      }
    }
    return null;
  }

  /**
   * Non-blocking tile prefetch with in-flight deduplication and AbortController tracking.
   */
  public prefetchTile(z: number, x: number, y: number): Promise<boolean> {
    if (this.disposed || !this.config) {
      return Promise.resolve(false);
    }
    const { minZoom, maxZoom } = this.resolveZoomRange();
    const safeZ = Math.floor(z);
    if (safeZ < minZoom || safeZ > maxZoom) {
      return Promise.resolve(false);
    }
    return this.fetchAndCacheTile(safeZ, Math.floor(x), Math.floor(y));
  }

  /**
   * Fetches the target DEM tile on demand (deduplicated) and returns bilinear elevation in meters.
   * Falls back to any already-loaded parent tile if the target tile fails to load.
   */
  public async sampleElevationAsync(lat: number, lon: number, zoom?: number): Promise<number | null> {
    if (this.disposed || !this.config || !Number.isFinite(lat) || !Number.isFinite(lon)) {
      return null;
    }
    if (!isWithinDemBounds(lat, lon, this.config.bounds)) {
      return null;
    }
    const { minZoom, maxZoom } = this.resolveZoomRange();
    const targetZ =
      zoom !== undefined && Number.isFinite(zoom)
        ? Math.max(minZoom, Math.min(maxZoom, Math.floor(zoom)))
        : maxZoom;
    const frac = latLonToDemTileFraction(lat, lon, targetZ);
    const key = makeDemTileKey(targetZ, frac.x, frac.y);

    if (!this.cache.has(key)) {
      const gen = this.generation;
      await this.fetchAndCacheTile(targetZ, frac.x, frac.y);
      if (this.disposed || gen !== this.generation) {
        return null;
      }
    }
    return this.sampleElevationM(lat, lon, targetZ);
  }

  public dispose(): void {
    this.disposed = true;
    this.generation += 1;
    this.abortAllInFlight();
    this.cache.clear();
  }

  private resolveZoomRange(): { readonly minZoom: number; readonly maxZoom: number } {
    const rawMin = this.config?.minZoom ?? 0;
    const rawMax = this.config?.maxZoom ?? 14;
    const minZoom = Number.isFinite(rawMin) ? Math.max(0, Math.min(22, Math.floor(rawMin))) : 0;
    const maxZoom = Number.isFinite(rawMax) ? Math.max(minZoom, Math.min(22, Math.floor(rawMax))) : Math.max(minZoom, 14);
    return { minZoom, maxZoom };
  }

  private touchCacheTile(key: string): CachedDemTile | null {
    const entry = this.cache.get(key);
    if (!entry) {
      return null;
    }
    this.cache.delete(key);
    this.cache.set(key, entry);
    return entry;
  }

  private insertCacheTile(tile: CachedDemTile): void {
    if (this.cache.has(tile.key)) {
      this.cache.delete(tile.key);
    }
    this.cache.set(tile.key, tile);
    while (this.cache.size > this.maxCacheTiles) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      this.cache.delete(oldestKey);
    }
  }

  private abortAllInFlight(): void {
    for (const entry of this.inFlight.values()) {
      entry.abort.abort();
    }
    this.inFlight.clear();
  }

  private fetchAndCacheTile(z: number, x: number, y: number): Promise<boolean> {
    const key = makeDemTileKey(z, x, y);
    if (this.touchCacheTile(key)) {
      return Promise.resolve(true);
    }
    const existing = this.inFlight.get(key);
    if (existing) {
      return existing.promise;
    }
    const url = this.buildTileUrl(z, x, y);
    if (!url || !this.fetchImpl || !this.config) {
      return Promise.resolve(false);
    }

    const abort = new AbortController();
    const gen = this.generation;
    const encoding = this.config.encoding;
    const fetchFn = this.fetchImpl;

    const promise = (async (): Promise<boolean> => {
      try {
        const res = await fetchFn(url, { signal: abort.signal });
        if (!res.ok) {
          return false;
        }
        const bytes = await res.arrayBuffer();
        if (this.disposed || gen !== this.generation || abort.signal.aborted) {
          return false;
        }
        const mimeType = res.headers?.get("content-type") ?? undefined;
        const decoded = await this.decodeImageToRgba(bytes, mimeType);
        if (
          !decoded ||
          this.disposed ||
          gen !== this.generation ||
          abort.signal.aborted ||
          decoded.width < 1 ||
          decoded.height < 1 ||
          decoded.rgba.length < decoded.width * decoded.height * 4
        ) {
          return false;
        }
        const elevations = decodeRgbaGridToElevations(encoding, decoded.width, decoded.height, decoded.rgba);
        this.insertCacheTile({
          key,
          z,
          x,
          y,
          width: decoded.width,
          height: decoded.height,
          elevations,
        });
        this.onTileLoaded?.(z, x, y);
        return true;
      } catch {
        return false;
      } finally {
        const current = this.inFlight.get(key);
        if (current && current.abort === abort) {
          this.inFlight.delete(key);
        }
      }
    })();

    this.inFlight.set(key, { promise, abort });
    return promise;
  }
}
