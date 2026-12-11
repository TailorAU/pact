export type TelemetryMode = "live" | "degraded" | "reference";

export interface TelemetryEnvelope<T> {
  readonly mode: TelemetryMode;
  readonly source: string;
  readonly fetchedAt: string;
  readonly staleReason?: string | null;
  readonly items: readonly T[];
  readonly deepSkyTargets?: readonly unknown[];
}

export interface PublicTelemetryAdapter<T, TQuery = Record<string, never>> {
  readonly adapterId: string;
  fetch(query: TQuery, signal: AbortSignal): Promise<TelemetryEnvelope<T>>;
}

export interface StaleGraceCacheOptions {
  readonly namespace: string;
  readonly maxEntries: number;
  readonly maxBytes: number;
  readonly ttlMs: number;
  readonly staleGraceMs: number;
}

export interface StaleGraceCacheResult<T> {
  readonly value: T;
  readonly mode: "live" | "degraded";
  readonly staleReason?: string;
}

export interface StaleGraceCache {
  getOrLoad<T>(
    key: string,
    loader: () => Promise<T>,
  ): Promise<StaleGraceCacheResult<T>>;
}

export interface BoundedReadOptions {
  readonly maxBytes: number;
  readonly signal?: AbortSignal;
}

export interface ZipExtractOptions {
  readonly maxOutputBytes: number;
  readonly allowedSuffix: string;
}
