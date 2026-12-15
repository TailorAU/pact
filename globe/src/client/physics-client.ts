/**
 * Customer-agnostic public MIT Physics API HTTP client for PACT Globe (4D).
 *
 * Pure ES2022 fetch wrappers calling same-origin or `publicTruthBaseUrl`
 * `/api/globe/physics/*` endpoints with strict response validation and typed error handling.
 */
import type {
  ConservationLedgerRequest,
  ConservationLedgerResponse,
  PhysicsCounterfactualRequest,
  PhysicsCounterfactualResponse,
  PhysicsJwksResponse,
  PhysicsProofReceipt,
  PhysicsResolveRequest,
  PhysicsResolveResponse,
  SeamProofReceipt,
  SeamProofRequest,
  StandardsPhysicsQuery,
  StandardsPhysicsResponse,
} from "./fabric-overlay-types.js";
import { normalizePublicTruthBaseUrl } from "./tile-quadtree.js";

export type PhysicsFetchLike = (
  input: string,
  init?: {
    readonly method?: string;
    readonly headers?: Readonly<Record<string, string>>;
    readonly body?: string;
    readonly mode?: "cors" | "same-origin" | "no-cors";
    readonly signal?: AbortSignal;
  },
) => Promise<{
  readonly ok: boolean;
  readonly status: number;
  json(): Promise<unknown>;
}>;

export interface PhysicsClientCallOptions {
  readonly signal?: AbortSignal;
  readonly fetchImpl?: PhysicsFetchLike;
}

export class PactPhysicsApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "PactPhysicsApiError";
    this.status = status;
    this.code = code;
  }
}

function resolveFetch(opts?: PhysicsClientCallOptions): PhysicsFetchLike {
  if (opts?.fetchImpl) {
    return opts.fetchImpl;
  }
  if (typeof fetch !== "function") {
    throw new PactPhysicsApiError(0, "physics_client.no_fetch", "Global fetch API is not available");
  }
  return fetch as unknown as PhysicsFetchLike;
}

function buildApiUrl(baseUrl: string | undefined, pathname: string, query?: URLSearchParams): string {
  const norm = normalizePublicTruthBaseUrl(baseUrl);
  const qs = query && Array.from(query.keys()).length > 0 ? `?${query.toString()}` : "";
  return `${norm}${pathname}${qs}`;
}

async function parseJsonResponse<T>(res: { readonly ok: boolean; readonly status: number; json(): Promise<unknown> }, endpoint: string): Promise<T> {
  let payload: unknown;
  try {
    payload = await res.json();
  } catch {
    throw new PactPhysicsApiError(res.status, "physics_client.invalid_json", `Invalid JSON response from ${endpoint} (HTTP ${res.status})`);
  }
  if (!res.ok) {
    const rec = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : null;
    const errObj = rec && rec["error"] && typeof rec["error"] === "object" ? (rec["error"] as Record<string, unknown>) : rec;
    const code = typeof errObj?.["code"] === "string" ? errObj["code"] : `http_${res.status}`;
    const message =
      typeof errObj?.["message"] === "string"
        ? errObj["message"]
        : `Physics API request to ${endpoint} failed with HTTP ${res.status}`;
    throw new PactPhysicsApiError(res.status, code, message);
  }
  if (!payload || typeof payload !== "object") {
    throw new PactPhysicsApiError(res.status, "physics_client.malformed_payload", `Unexpected non-object payload from ${endpoint}`);
  }
  return payload as T;
}

export async function fetchPhysicsBoundary(
  baseUrl: string | undefined,
  req: PhysicsResolveRequest,
  opts?: PhysicsClientCallOptions,
): Promise<PhysicsResolveResponse> {
  if (typeof req.lat !== "number" || !Number.isFinite(req.lat) || req.lat < -90 || req.lat > 90) {
    throw new PactPhysicsApiError(400, "physics_resolve.invalid_lat", "lat must be a finite number in [-90, 90]");
  }
  if (typeof req.lon !== "number" || !Number.isFinite(req.lon) || req.lon < -180 || req.lon > 180) {
    throw new PactPhysicsApiError(400, "physics_resolve.invalid_lon", "lon must be a finite number in [-180, 180]");
  }
  const params = new URLSearchParams();
  params.set("lat", String(req.lat));
  params.set("lon", String(req.lon));
  if (req.elevM !== undefined) {
    params.set("elevM", String(req.elevM));
  }
  if (req.t !== undefined && req.t.trim().length > 0) {
    params.set("t", req.t.trim());
  }
  const url = buildApiUrl(baseUrl, "/api/globe/physics/resolve", params);
  const fetcher = resolveFetch(opts);
  const res = await fetcher(url, {
    method: "GET",
    headers: { Accept: "application/json" },
    ...(opts?.signal ? { signal: opts.signal } : {}),
  });
  return parseJsonResponse<PhysicsResolveResponse>(res, "/api/globe/physics/resolve");
}

export async function postPhysicsCounterfactual(
  baseUrl: string | undefined,
  req: PhysicsCounterfactualRequest,
  opts?: PhysicsClientCallOptions,
): Promise<PhysicsCounterfactualResponse> {
  const url = buildApiUrl(baseUrl, "/api/globe/physics/verify");
  const fetcher = resolveFetch(opts);
  const res = await fetcher(url, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(req),
    ...(opts?.signal ? { signal: opts.signal } : {}),
  });
  return parseJsonResponse<PhysicsCounterfactualResponse>(res, "/api/globe/physics/verify");
}

export async function postSeamProof(
  baseUrl: string | undefined,
  req: SeamProofRequest,
  opts?: PhysicsClientCallOptions,
): Promise<SeamProofReceipt> {
  const url = buildApiUrl(baseUrl, "/api/globe/physics/seam-proof");
  const fetcher = resolveFetch(opts);
  const res = await fetcher(url, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(req),
    ...(opts?.signal ? { signal: opts.signal } : {}),
  });
  return parseJsonResponse<SeamProofReceipt>(res, "/api/globe/physics/seam-proof");
}

export async function fetchStandardsPhysics(
  baseUrl: string | undefined,
  query?: StandardsPhysicsQuery,
  opts?: PhysicsClientCallOptions,
): Promise<StandardsPhysicsResponse> {
  const params = new URLSearchParams();
  if (query?.jurisdiction) {
    params.set("jurisdiction", query.jurisdiction);
  }
  if (query?.code) {
    params.set("code", query.code);
  }
  const url = buildApiUrl(baseUrl, "/api/globe/physics/standards", params);
  const fetcher = resolveFetch(opts);
  const res = await fetcher(url, {
    method: "GET",
    headers: { Accept: "application/json" },
    ...(opts?.signal ? { signal: opts.signal } : {}),
  });
  return parseJsonResponse<StandardsPhysicsResponse>(res, "/api/globe/physics/standards");
}

export async function fetchOrEvaluateConservationLedger(
  baseUrl: string | undefined,
  req?: ConservationLedgerRequest,
  opts?: PhysicsClientCallOptions,
): Promise<ConservationLedgerResponse> {
  const url = buildApiUrl(baseUrl, "/api/globe/physics/ledger");
  const fetcher = resolveFetch(opts);
  if (req === undefined) {
    const res = await fetcher(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      ...(opts?.signal ? { signal: opts.signal } : {}),
    });
    return parseJsonResponse<ConservationLedgerResponse>(res, "/api/globe/physics/ledger");
  }
  const res = await fetcher(url, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(req),
    ...(opts?.signal ? { signal: opts.signal } : {}),
  });
  return parseJsonResponse<ConservationLedgerResponse>(res, "/api/globe/physics/ledger");
}

export const PHYSICS_PROOF_EVALUATOR_ID = "deterministic-bigint-interval-mirror-of-lean4-theorem" as const;

export function isPhysicsProofReceipt(value: unknown): value is PhysicsProofReceipt {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const rec = value as Record<string, unknown>;
  return (
    typeof rec["receiptVersion"] === "string" &&
    rec["evaluator"] === PHYSICS_PROOF_EVALUATOR_ID &&
    typeof rec["leanVersion"] === "string" &&
    typeof rec["oleanManifestDigest"] === "string" &&
    typeof rec["sourceBundleDigest"] === "string" &&
    Array.isArray(rec["theoremIds"]) &&
    typeof rec["inputDigest"] === "string" &&
    typeof rec["outputDigest"] === "string" &&
    typeof rec["verdict"] === "string" &&
    rec["executionAuthorised"] === false &&
    rec["statutorySignOffRequired"] === true &&
    typeof rec["issuedAt"] === "string" &&
    typeof rec["alg"] === "string" &&
    typeof rec["signingKeyId"] === "string" &&
    typeof rec["keyTrustMode"] === "string" &&
    typeof rec["signature"] === "string"
  );
}

export async function fetchPhysicsJwks(
  baseUrl: string | undefined,
  opts?: PhysicsClientCallOptions,
): Promise<PhysicsJwksResponse> {
  const url = buildApiUrl(baseUrl, "/api/globe/physics/jwks");
  const fetcher = resolveFetch(opts);
  const res = await fetcher(url, {
    method: "GET",
    headers: { Accept: "application/json" },
    ...(opts?.signal ? { signal: opts.signal } : {}),
  });
  const payload = await parseJsonResponse<PhysicsJwksResponse>(res, "/api/globe/physics/jwks");
  if (!Array.isArray(payload.keys)) {
    throw new PactPhysicsApiError(
      res.status,
      "physics_jwks.malformed_payload",
      "Expected JWKS response with a 'keys' array from /api/globe/physics/jwks",
    );
  }
  return payload;
}
