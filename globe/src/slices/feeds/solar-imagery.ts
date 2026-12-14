/**
 * Pure NOAA SWPC GOES-19 SUVI live solar EUV imagery manifest parsing,
 * strict SSRF/traversal filename allowlisting, and evenly-spaced frame selection
 * for PACT Globe (4D).
 */

export const SOLAR_IMAGERY_CHANNELS = ["304", "171", "195"] as const;
export type SolarImageryChannel = (typeof SOLAR_IMAGERY_CHANNELS)[number];

export const SOLAR_IMAGERY_DEFAULT_CHANNEL: SolarImageryChannel = "304";
export const SOLAR_IMAGERY_DEFAULT_COUNT = 12;
export const SOLAR_IMAGERY_MIN_COUNT = 1;
export const SOLAR_IMAGERY_MAX_COUNT = 24;
export const SOLAR_IMAGERY_DEFAULT_WINDOW_HOURS = 5;
export const SOLAR_IMAGERY_INSTRUMENT = "GOES-19 SUVI";
export const SOLAR_IMAGERY_DISK_CENTER_UV: readonly [number, number] = [0.5, 0.5];
export const SOLAR_IMAGERY_DISK_RADIUS_UV = 0.31;
export const SOLAR_IMAGERY_ATTRIBUTION = "NOAA Space Weather Prediction Center (GOES-19 SUVI)";
export const SOLAR_IMAGERY_LICENSE = "Public Domain (US Government / NOAA SWPC)";
export const MAX_SOLAR_IMAGERY_FRAME_BYTES = 3 * 1024 * 1024;

const NOAA_SWPC_ORIGIN = "https://services.swpc.noaa.gov";

// Strict SSRF & path-traversal allowlist matching real GOES-19 SUVI primary PNG filenames.
export const SOLAR_IMAGERY_FRAME_FILENAME_RE =
  /^or_suvi-l2-ci(304|171|195)_g\d{2}_s\d{8}T\d{6}Z_e\d{8}T\d{6}Z_v[\d-]+\.png$/;

const SUVI_START_TIME_RE = /_s(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z_/;
const STRICT_INT_RE = /^-?\d{1,6}$/;

export interface SolarImageryChannelMeta {
  readonly channel: SolarImageryChannel;
  readonly wavelengthAngstrom: 304 | 171 | 195;
  readonly label: string;
  readonly manifestUrl: string;
  readonly upstreamDirPrefix: string;
}

const CHANNEL_META_MAP: Readonly<Record<SolarImageryChannel, SolarImageryChannelMeta>> = {
  "304": {
    channel: "304",
    wavelengthAngstrom: 304,
    label: "He II 304 Å · Chromosphere & Prominences",
    manifestUrl: `${NOAA_SWPC_ORIGIN}/products/animations/suvi-primary-304.json`,
    upstreamDirPrefix: "/images/animations/suvi/primary/304/",
  },
  "171": {
    channel: "171",
    wavelengthAngstrom: 171,
    label: "Fe IX/X 171 Å · Quiet Corona & Loops",
    manifestUrl: `${NOAA_SWPC_ORIGIN}/products/animations/suvi-primary-171.json`,
    upstreamDirPrefix: "/images/animations/suvi/primary/171/",
  },
  "195": {
    channel: "195",
    wavelengthAngstrom: 195,
    label: "Fe XII 195 Å · Active Regions & Corona",
    manifestUrl: `${NOAA_SWPC_ORIGIN}/products/animations/suvi-primary-195.json`,
    upstreamDirPrefix: "/images/animations/suvi/primary/195/",
  },
};

export interface ParsedSuviFrame {
  readonly file: string;
  readonly observedAt: string;
  readonly observedAtMs: number;
}

export interface SolarImageryFrameEntry {
  readonly file: string;
  readonly observedAt: string;
  readonly url: string;
}

export interface SolarImageryManifestQuery {
  readonly channel: SolarImageryChannel;
  readonly count: number;
}

export interface SolarImageryFrameQuery {
  readonly channel: SolarImageryChannel;
  readonly file: string;
}

export interface SolarImageryManifestResponse {
  readonly mode: "live" | "fallback";
  readonly channel: SolarImageryChannel;
  readonly wavelengthAngstrom: 304 | 171 | 195;
  readonly label: string;
  readonly instrument: typeof SOLAR_IMAGERY_INSTRUMENT;
  readonly diskCenterUv: readonly [number, number];
  readonly diskRadiusUv: number;
  readonly fetchedAt: string;
  readonly latestObservedAt: string | null;
  readonly frames: readonly SolarImageryFrameEntry[];
  readonly attribution: string;
}

export interface SolarImageryFrameResult {
  readonly bytes: Uint8Array;
  readonly mode: "live";
}

export function isSolarImageryChannel(value: unknown): value is SolarImageryChannel {
  return value === "304" || value === "171" || value === "195";
}

export function getSolarImageryChannelMeta(channel: SolarImageryChannel): SolarImageryChannelMeta {
  return CHANNEL_META_MAP[channel];
}

/**
 * Parses and validates `channel` (default 304) and `count` (default 12, clamped 1..24).
 */
export function parseSolarImageryManifestQuery(url: URL): SolarImageryManifestQuery {
  const rawChannel = url.searchParams.get("channel");
  let channel: SolarImageryChannel = SOLAR_IMAGERY_DEFAULT_CHANNEL;
  if (rawChannel !== null) {
    const trimmed = rawChannel.trim();
    if (!isSolarImageryChannel(trimmed)) {
      throw new RangeError("channel must be one of: 304, 171, 195");
    }
    channel = trimmed;
  }

  const rawCount = url.searchParams.get("count");
  let count = SOLAR_IMAGERY_DEFAULT_COUNT;
  if (rawCount !== null) {
    const trimmed = rawCount.trim();
    if (!STRICT_INT_RE.test(trimmed)) {
      throw new RangeError("count must be an integer");
    }
    const parsed = Number.parseInt(trimmed, 10);
    count = Math.max(SOLAR_IMAGERY_MIN_COUNT, Math.min(SOLAR_IMAGERY_MAX_COUNT, parsed));
  }

  return { channel, count };
}

/**
 * Strict SSRF & path-traversal filename validation:
 * file MUST match the canonical GOES SUVI PNG pattern AND carry the exact requested channel.
 */
export function validateSolarImageryFrameFilename(
  channel: SolarImageryChannel,
  rawFile: string,
): string {
  if (typeof rawFile !== "string" || rawFile.length === 0 || rawFile.length > 128) {
    throw new RangeError("Invalid SUVI frame filename");
  }
  const match = SOLAR_IMAGERY_FRAME_FILENAME_RE.exec(rawFile);
  if (!match) {
    throw new RangeError("SUVI frame filename failed strict allowlist validation");
  }
  if (match[1] !== channel) {
    throw new RangeError(`SUVI frame filename channel '${match[1]}' does not match requested channel '${channel}'`);
  }
  if (parseSuviObservedAtIso(rawFile) === null) {
    throw new RangeError("SUVI frame filename contains an invalid observation timestamp");
  }
  return rawFile;
}

export function parseSolarImageryFrameQuery(url: URL): SolarImageryFrameQuery {
  const rawChannel = url.searchParams.get("channel");
  if (rawChannel === null || !isSolarImageryChannel(rawChannel.trim())) {
    throw new RangeError("channel must be one of: 304, 171, 195");
  }
  const channel = rawChannel.trim() as SolarImageryChannel;
  const rawFile = url.searchParams.get("file");
  if (rawFile === null) {
    throw new RangeError("Missing required file query parameter");
  }
  const file = validateSolarImageryFrameFilename(channel, rawFile);
  return { channel, file };
}

/**
 * Extracts ISO-8601 UTC observation timestamp from a GOES SUVI filename (`_sYYYYMMDDTHHMMSSZ_`).
 */
export function parseSuviObservedAtIso(filename: string): string | null {
  const m = SUVI_START_TIME_RE.exec(filename);
  if (!m) {
    return null;
  }
  const year = Number.parseInt(m[1]!, 10);
  const month = Number.parseInt(m[2]!, 10);
  const day = Number.parseInt(m[3]!, 10);
  const hour = Number.parseInt(m[4]!, 10);
  const minute = Number.parseInt(m[5]!, 10);
  const second = Number.parseInt(m[6]!, 10);

  if (
    year < 2015 ||
    year > 2100 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    return null;
  }
  const dt = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (
    !Number.isFinite(dt.getTime()) ||
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  return dt.toISOString();
}

export function buildSolarImageryUpstreamFrameUrl(
  channel: SolarImageryChannel,
  file: string,
): string {
  const safeFile = validateSolarImageryFrameFilename(channel, file);
  return `${NOAA_SWPC_ORIGIN}/images/animations/suvi/primary/${channel}/${safeFile}`;
}

export function buildSolarImageryProxyFrameUrl(
  channel: SolarImageryChannel,
  file: string,
): string {
  const safeFile = validateSolarImageryFrameFilename(channel, file);
  return `/api/globe/solar/imagery/frame?channel=${encodeURIComponent(channel)}&file=${encodeURIComponent(safeFile)}`;
}

/**
 * Parses a NOAA SWPC SUVI animation manifest JSON array into validated, deduplicated,
 * chronologically-sorted frames for the requested wavelength channel.
 */
export function parseNoaaSuviManifest(
  payload: unknown,
  channel: SolarImageryChannel,
): readonly ParsedSuviFrame[] {
  if (!Array.isArray(payload)) {
    throw new Error("NOAA SUVI manifest payload is not an array");
  }
  const meta = getSolarImageryChannelMeta(channel);
  const seen = new Set<string>();
  const parsed: ParsedSuviFrame[] = [];

  for (const entry of payload) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      continue;
    }
    const rawUrl = (entry as Record<string, unknown>)["url"];
    if (typeof rawUrl !== "string") {
      continue;
    }
    const trimmed = rawUrl.trim();
    if (!trimmed.startsWith(meta.upstreamDirPrefix)) {
      continue;
    }
    const file = trimmed.slice(meta.upstreamDirPrefix.length);
    if (seen.has(file)) {
      continue;
    }
    const match = SOLAR_IMAGERY_FRAME_FILENAME_RE.exec(file);
    if (!match || match[1] !== channel) {
      continue;
    }
    const observedAt = parseSuviObservedAtIso(file);
    if (!observedAt) {
      continue;
    }
    const observedAtMs = Date.parse(observedAt);
    if (!Number.isFinite(observedAtMs)) {
      continue;
    }
    seen.add(file);
    parsed.push({ file, observedAt, observedAtMs });
  }

  parsed.sort((a, b) => a.observedAtMs - b.observedAtMs || a.file.localeCompare(b.file));
  return parsed;
}

/**
 * Selects `count` evenly-spaced recent frames spanning the last ~5 hours (4-6h window)
 * in ascending chronological order, ALWAYS including the newest available frame.
 */
export function selectEvenlySpacedSuviFrames(
  frames: readonly ParsedSuviFrame[],
  count: number,
  windowHours = SOLAR_IMAGERY_DEFAULT_WINDOW_HOURS,
): readonly ParsedSuviFrame[] {
  if (frames.length === 0) {
    return [];
  }
  const safeCount = Math.max(
    SOLAR_IMAGERY_MIN_COUNT,
    Math.min(SOLAR_IMAGERY_MAX_COUNT, Math.trunc(count)),
  );
  if (safeCount === 1) {
    return [frames[frames.length - 1]!];
  }

  const latestMs = frames[frames.length - 1]!.observedAtMs;
  const windowMs = Math.max(1, windowHours) * 3_600_000;
  const recentPool = frames.filter((f) => f.observedAtMs >= latestMs - windowMs);
  const pool =
    recentPool.length >= Math.min(safeCount, frames.length)
      ? recentPool
      : frames.slice(Math.max(0, frames.length - Math.max(safeCount, 75)));

  if (pool.length <= safeCount) {
    return pool;
  }

  const selected: ParsedSuviFrame[] = [];
  let prevIdx = -1;
  for (let i = 0; i < safeCount; i += 1) {
    const rawIdx =
      i === safeCount - 1 ? pool.length - 1 : Math.round((i * (pool.length - 1)) / (safeCount - 1));
    const idx = Math.max(prevIdx + 1, Math.min(pool.length - (safeCount - i), rawIdx));
    selected.push(pool[idx]!);
    prevIdx = idx;
  }
  return selected;
}

export function buildFallbackSolarImageryResponse(
  channel: SolarImageryChannel,
  fetchedAt = new Date().toISOString(),
): SolarImageryManifestResponse {
  const meta = getSolarImageryChannelMeta(channel);
  return {
    mode: "fallback",
    channel: meta.channel,
    wavelengthAngstrom: meta.wavelengthAngstrom,
    label: meta.label,
    instrument: SOLAR_IMAGERY_INSTRUMENT,
    diskCenterUv: [...SOLAR_IMAGERY_DISK_CENTER_UV] as [number, number],
    diskRadiusUv: SOLAR_IMAGERY_DISK_RADIUS_UV,
    fetchedAt,
    latestObservedAt: null,
    frames: [],
    attribution: SOLAR_IMAGERY_ATTRIBUTION,
  };
}

export function buildSolarImageryResponse(
  channel: SolarImageryChannel,
  allFrames: readonly ParsedSuviFrame[],
  count: number,
  fetchedAt = new Date().toISOString(),
): SolarImageryManifestResponse {
  const selected = selectEvenlySpacedSuviFrames(allFrames, count);
  if (selected.length === 0) {
    return buildFallbackSolarImageryResponse(channel, fetchedAt);
  }
  const meta = getSolarImageryChannelMeta(channel);
  const latestObservedAt = selected[selected.length - 1]!.observedAt;
  return {
    mode: "live",
    channel: meta.channel,
    wavelengthAngstrom: meta.wavelengthAngstrom,
    label: meta.label,
    instrument: SOLAR_IMAGERY_INSTRUMENT,
    diskCenterUv: [...SOLAR_IMAGERY_DISK_CENTER_UV] as [number, number],
    diskRadiusUv: SOLAR_IMAGERY_DISK_RADIUS_UV,
    fetchedAt,
    latestObservedAt,
    frames: selected.map((f) => ({
      file: f.file,
      observedAt: f.observedAt,
      url: buildSolarImageryProxyFrameUrl(channel, f.file),
    })),
    attribution: SOLAR_IMAGERY_ATTRIBUTION,
  };
}
