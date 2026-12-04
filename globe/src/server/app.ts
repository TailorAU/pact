import http from "node:http";
import type { PublicTruthItem } from "../ports/pact-client.js";
import type { RouteHeaderMap, RouteSecurityTier, SecurityPolicyConfig } from "../ports/security-policy.js";
import {
  getPublicCitationEndpoint,
  PUBLIC_TRUTH_KINDS,
  queryPublicTruthEndpoint,
  verifySeamManifestEndpoint,
} from "../slices/pact/index.js";
import { buildRouteSecurityHeaders } from "../slices/security/index.js";

export interface GlobeServerOptions {
  readonly securityConfig: SecurityPolicyConfig;
}

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;
const STRICT_LIMIT_RE = /^(?:[1-9]\d?|100)$/;
const MAX_JSON_BODY_BYTES = 64 * 1024;
const CITATION_PREFIX = "/api/v1/pact/citations/";

export function classifyRouteSecurityTier(pathname: string): RouteSecurityTier {
  if (pathname === "/maplibre-gl-worker.js") {
    return "worker";
  }
  let end = pathname.length;
  while (end > 1 && pathname.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  const normalized = end === pathname.length ? pathname : pathname.slice(0, end);
  if (normalized === "/globe") {
    return "globe";
  }
  if (normalized === "/globe/embed") {
    return "embed";
  }
  return "default";
}

type ResponseHeaders = RouteHeaderMap & { readonly Allow?: string; readonly Connection?: string };

function sendJson(
  res: http.ServerResponse,
  statusCode: number,
  payload: unknown,
  headers: ResponseHeaders,
  onFinished?: () => void,
): void {
  if (res.writableEnded) {
    return;
  }
  if (onFinished) {
    res.once("finish", onFinished);
  }
  res.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8", ...headers });
  res.end(JSON.stringify(payload));
}

function sendPactError(
  res: http.ServerResponse,
  statusCode: number,
  code: string,
  description: string,
  headers: ResponseHeaders,
  onFinished?: () => void,
): void {
  sendJson(res, statusCode, { errors: [{ code, description }] }, headers, onFinished);
}

class BodyTooLargeError extends Error {}

function isJsonMediaType(contentType: string | undefined): boolean {
  if (!contentType) {
    return false;
  }
  const mediaType = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  return mediaType === "application/json";
}

function readBoundedJsonBody(req: http.IncomingMessage, maxBytes: number): Promise<unknown> {
  const rawLength = req.headers["content-length"];
  if (typeof rawLength === "string" && /^\d+$/.test(rawLength.trim())) {
    const declared = Number(rawLength.trim());
    if (Number.isFinite(declared) && declared > maxBytes) {
      return Promise.reject(new BodyTooLargeError(`Request body exceeded ${maxBytes} byte limit`));
    }
  }

  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const fail = (err: Error): void => {
      if (!settled) {
        settled = true;
        chunks.length = 0;
        reject(err);
      }
    };

    req.on("data", (chunk: Buffer | string) => {
      if (settled) {
        return;
      }
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      total += buf.byteLength;
      if (total > maxBytes) {
        fail(new BodyTooLargeError(`Request body exceeded ${maxBytes} byte limit`));
        return;
      }
      chunks.push(buf);
    });

    req.on("end", () => {
      if (settled) {
        return;
      }
      settled = true;
      const text = Buffer.concat(chunks).toString("utf8");
      chunks.length = 0;
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new SyntaxError("Malformed JSON request body"));
      }
    });

    req.on("error", (err) => fail(err));
    req.on("aborted", () => fail(new Error("Request aborted")));
  });
}

async function handleRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  options: GlobeServerOptions,
): Promise<void> {
  const defaultHeaders = buildRouteSecurityHeaders("default", options.securityConfig);
  const rawTarget = req.url ?? "/";
  if (
    !rawTarget.startsWith("/") ||
    rawTarget.startsWith("//") ||
    rawTarget.includes("\\") ||
    CONTROL_CHARS_RE.test(rawTarget)
  ) {
    sendPactError(res, 400, "request.malformed_target", "Malformed request target", defaultHeaders);
    return;
  }

  let url: URL;
  try {
    url = new URL(rawTarget, "http://127.0.0.1");
  } catch {
    sendPactError(res, 400, "request.malformed_target", "Malformed request target", defaultHeaders);
    return;
  }
  if (url.origin !== "http://127.0.0.1") {
    sendPactError(res, 400, "request.malformed_target", "Malformed request target", defaultHeaders);
    return;
  }

  const tier = classifyRouteSecurityTier(url.pathname);
  const secHeaders = buildRouteSecurityHeaders(tier, options.securityConfig);
  const method = (req.method ?? "GET").toUpperCase();

  if (url.pathname === "/healthz") {
    sendJson(res, 200, { status: "skeleton", stage: 3 }, secHeaders);
    return;
  }

  if (url.pathname === "/api/v1/pact/truth") {
    if (method !== "GET") {
      sendPactError(res, 405, "http.method_not_allowed", "GET is required for /api/v1/pact/truth", {
        ...secHeaders,
        Allow: "GET",
      });
      return;
    }
    for (const key of new Set(url.searchParams.keys())) {
      if (url.searchParams.getAll(key).length > 1) {
        sendPactError(res, 400, "truth.invalid_query", "Duplicate query parameters are not permitted", secHeaders);
        return;
      }
    }

    const jurisdiction = url.searchParams.get("jurisdiction") ?? undefined;
    const rawKind = url.searchParams.get("kind");
    const asOf = url.searchParams.get("asOf") ?? undefined;
    const cursor = url.searchParams.get("cursor") ?? undefined;
    const rawLimit = url.searchParams.get("limit");

    let kind: PublicTruthItem["kind"] | undefined;
    if (rawKind !== null) {
      if (!PUBLIC_TRUTH_KINDS.has(rawKind as PublicTruthItem["kind"])) {
        sendPactError(res, 400, "truth.invalid_query", "Unsupported truth kind query parameter", secHeaders);
        return;
      }
      kind = rawKind as PublicTruthItem["kind"];
    }

    let limit: number | undefined;
    if (rawLimit !== null) {
      if (!STRICT_LIMIT_RE.test(rawLimit)) {
        sendPactError(res, 400, "truth.invalid_query", "limit must be an integer between 1 and 100", secHeaders);
        return;
      }
      limit = Number.parseInt(rawLimit, 10);
    }

    try {
      const payload = await queryPublicTruthEndpoint({
        ...(jurisdiction !== undefined ? { jurisdiction } : {}),
        ...(kind !== undefined ? { kind } : {}),
        ...(asOf !== undefined ? { asOf } : {}),
        ...(cursor !== undefined ? { cursor } : {}),
        ...(limit !== undefined ? { limit } : {}),
      });
      sendJson(res, 200, payload, secHeaders);
    } catch (err) {
      const desc = err instanceof Error ? err.message : "Invalid truth query parameters";
      sendPactError(res, 400, "truth.invalid_query", desc, secHeaders);
    }
    return;
  }

  if (url.pathname.startsWith(CITATION_PREFIX)) {
    if (method !== "GET") {
      sendPactError(res, 405, "http.method_not_allowed", "GET is required for /api/v1/pact/citations/:id", {
        ...secHeaders,
        Allow: "GET",
      });
      return;
    }
    const rawId = url.pathname.slice(CITATION_PREFIX.length);
    if (!rawId || rawId.includes("/")) {
      sendPactError(res, 400, "citation.invalid_id", "Invalid citation identifier path", secHeaders);
      return;
    }
    let decodedId: string;
    try {
      decodedId = decodeURIComponent(rawId);
    } catch {
      sendPactError(res, 400, "citation.invalid_id", "Malformed percent-encoding in citation identifier", secHeaders);
      return;
    }
    if (
      !decodedId ||
      decodedId.length > 256 ||
      decodedId !== decodedId.trim() ||
      decodedId.includes("/") ||
      decodedId.includes("\\") ||
      decodedId === "." ||
      decodedId === ".." ||
      CONTROL_CHARS_RE.test(decodedId)
    ) {
      sendPactError(res, 400, "citation.invalid_id", "Invalid citation identifier", secHeaders);
      return;
    }
    const found = await getPublicCitationEndpoint(decodedId);
    if (!found) {
      sendPactError(res, 404, "citation.not_found", "Public citation was not found", secHeaders);
      return;
    }
    sendJson(res, 200, found, secHeaders);
    return;
  }

  if (url.pathname === "/api/v1/pact/seams/verify") {
    if (method !== "POST") {
      sendPactError(res, 405, "http.method_not_allowed", "POST is required for /api/v1/pact/seams/verify", {
        ...secHeaders,
        Allow: "POST",
      });
      return;
    }
    if (!isJsonMediaType(req.headers["content-type"])) {
      req.resume();
      sendPactError(res, 415, "http.unsupported_media_type", "Content-Type must be application/json", {
        ...secHeaders,
        Connection: "close",
      });
      return;
    }
    let body: unknown;
    try {
      body = await readBoundedJsonBody(req, MAX_JSON_BODY_BYTES);
    } catch (err) {
      if (err instanceof BodyTooLargeError) {
        req.resume();
        sendPactError(
          res,
          413,
          "request.body_too_large",
          err.message,
          { ...secHeaders, Connection: "close" },
          () => {
            req.socket?.end();
          },
        );
        return;
      }
      sendPactError(res, 400, "request.invalid_json", "Request body must be valid JSON", secHeaders);
      return;
    }
    const outcome = await verifySeamManifestEndpoint(body);
    sendJson(res, outcome.statusCode, outcome.body, secHeaders);
    return;
  }

  sendJson(
    res,
    501,
    {
      error: "not_implemented",
      stage: 5,
      pathname: url.pathname,
      securityTier: tier,
    },
    secHeaders,
  );
}

/**
 * Clean-room HTTP server for PACT Globe applying strict four-tier route-scoped CSP headers
 * across /, /globe, /globe/embed, /maplibre-gl-worker.js, /api/globe/*, and /api/v1/pact/*.
 */
export function createGlobeServer(options: GlobeServerOptions): http.Server {
  return http.createServer((req, res) => {
    void handleRequest(req, res, options).catch(() => {
      const defaultHeaders = buildRouteSecurityHeaders("default", options.securityConfig);
      sendPactError(res, 500, "server.internal_error", "Internal server error", defaultHeaders);
    });
  });
}
