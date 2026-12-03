import { NotImplementedSliceError } from "../../ports/errors.js";
import type {
  BoundedReadOptions,
  PublicTelemetryAdapter,
  StaleGraceCache,
  StaleGraceCacheOptions,
  TelemetryEnvelope,
  ZipExtractOptions,
} from "../../ports/telemetry-adapter.js";

export function createStaleGraceCache(_options: StaleGraceCacheOptions): StaleGraceCache {
  throw new NotImplementedSliceError("REQ-PG-FEEDS-001", "slices/feeds/cache");
}

export async function readBoundedBytes(
  _chunks: AsyncIterable<Uint8Array>,
  _options: BoundedReadOptions,
): Promise<Uint8Array> {
  throw new NotImplementedSliceError("REQ-PG-FEEDS-002", "slices/feeds/bounded-io");
}

export function extractBoundedPkzipCsv(_archive: Uint8Array, _options: ZipExtractOptions): string {
  throw new NotImplementedSliceError("REQ-PG-FEEDS-002", "slices/feeds/bounded-io");
}

export async function invokeTelemetryAdapter<T, TQuery>(
  _adapter: PublicTelemetryAdapter<T, TQuery>,
  _query: TQuery,
  _signal: AbortSignal,
): Promise<TelemetryEnvelope<T>> {
  throw new NotImplementedSliceError("REQ-PG-FEEDS-003", "ports/telemetry-adapter");
}

export async function raceAviationUpstreams(
  _fetchers: readonly ((signal: AbortSignal) => Promise<unknown>)[],
): Promise<{ readonly aircraftCount: number; readonly trailMutationsPerAircraft: number }> {
  throw new NotImplementedSliceError("REQ-PG-FEEDS-004", "slices/feeds/aviation");
}

export function decodeMaritimeFramesSynchronously(
  _frames: readonly (string | ArrayBuffer | Uint8Array)[],
): { readonly decodedCount: number; readonly serverError: string | null } {
  throw new NotImplementedSliceError("REQ-PG-FEEDS-005", "slices/feeds/maritime");
}

export function parseEnergyDispatchNer393(_dispatchCsv: string): {
  readonly regions: readonly { readonly id: string; readonly rrp: number; readonly demandMw: number }[];
  readonly interconnectors: readonly { readonly id: string; readonly mwFlow: number }[];
} {
  throw new NotImplementedSliceError("REQ-PG-FEEDS-006", "packs/au-public/energy-dispatch");
}

export async function queryPublicSpatialTruth(
  _queries: readonly (() => Promise<unknown>)[],
  _stations: readonly string[],
  _lookupPrefix: string,
): Promise<{ readonly dbConnected: boolean; readonly mode: "live" | "degraded" | "reference"; readonly matchedStation: string | null }> {
  throw new NotImplementedSliceError("REQ-PG-FEEDS-007", "slices/feeds/spatial-db");
}

export function decodeXmlSinglePassAndPropagateOrbit(
  _xmlPayload: string,
  _stepMinutes: number,
): { readonly decodedText: string; readonly trackPoints: readonly { readonly lat: number; readonly lon: number }[] } {
  throw new NotImplementedSliceError("REQ-PG-FEEDS-008", "slices/feeds/xml-and-orbit-guards");
}
