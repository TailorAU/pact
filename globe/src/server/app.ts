import http from "node:http";
import type { RouteSecurityTier, SecurityPolicyConfig } from "../ports/security-policy.js";
import { buildRouteSecurityHeaders } from "../slices/security/index.js";

export interface GlobeServerOptions {
  readonly securityConfig: SecurityPolicyConfig;
}

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;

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

function sendBadRequest(res: http.ServerResponse, securityConfig: SecurityPolicyConfig): void {
  const secHeaders = buildRouteSecurityHeaders("default", securityConfig);
  res.writeHead(400, { "Content-Type": "application/json; charset=utf-8", ...secHeaders });
  res.end(JSON.stringify({ error: "bad_request", description: "Malformed request target" }));
}

/**
 * Clean-room HTTP server for PACT Globe applying strict four-tier route-scoped CSP headers
 * across /, /globe, /globe/embed, /maplibre-gl-worker.js, /api/globe/*, and /api/v1/pact/*.
 */
export function createGlobeServer(options: GlobeServerOptions): http.Server {
  return http.createServer((req, res) => {
    const rawTarget = req.url ?? "/";
    if (
      !rawTarget.startsWith("/") ||
      rawTarget.startsWith("//") ||
      rawTarget.includes("\\") ||
      CONTROL_CHARS_RE.test(rawTarget)
    ) {
      sendBadRequest(res, options.securityConfig);
      return;
    }
    let url: URL;
    try {
      url = new URL(rawTarget, "http://127.0.0.1");
    } catch {
      sendBadRequest(res, options.securityConfig);
      return;
    }
    if (url.origin !== "http://127.0.0.1") {
      sendBadRequest(res, options.securityConfig);
      return;
    }

    const tier = classifyRouteSecurityTier(url.pathname);
    const secHeaders = buildRouteSecurityHeaders(tier, options.securityConfig);

    if (url.pathname === "/healthz") {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", ...secHeaders });
      res.end(JSON.stringify({ status: "skeleton", stage: 3 }));
      return;
    }

    res.writeHead(501, { "Content-Type": "application/json; charset=utf-8", ...secHeaders });
    res.end(
      JSON.stringify({
        error: "not_implemented",
        stage: 5,
        pathname: url.pathname,
        securityTier: tier,
      }),
    );
  });
}
