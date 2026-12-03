import http from "node:http";
import type { RouteSecurityTier, SecurityPolicyConfig } from "../ports/security-policy.js";

export interface GlobeServerOptions {
  readonly securityConfig: SecurityPolicyConfig;
}

export function classifyRouteSecurityTier(pathname: string): RouteSecurityTier {
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  if (normalized === "/globe") {
    return "globe";
  }
  if (normalized === "/globe/embed") {
    return "embed";
  }
  if (normalized === "/maplibre-gl-worker.js") {
    return "worker";
  }
  return "default";
}

/**
 * Clean-room Stage 3 HTTP server skeleton for PACT Globe.
 * Routes /api/v1/pact/*, /api/globe/*, /globe, /globe/embed, and /maplibre-gl-worker.js
 * return 501 Not Implemented until Stage 5 vertical slices land.
 */
export function createGlobeServer(_options: GlobeServerOptions): http.Server {
  return http.createServer((req, res) => {
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://127.0.0.1");
    } catch {
      res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: "bad_request", description: "Malformed request target" }));
      return;
    }

    if (url.pathname === "/healthz") {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ status: "skeleton", stage: 3 }));
      return;
    }

    const tier = classifyRouteSecurityTier(url.pathname);
    res.writeHead(501, { "Content-Type": "application/json; charset=utf-8" });
    res.end(
      JSON.stringify({
        error: "not_implemented",
        stage: 3,
        pathname: url.pathname,
        securityTier: tier,
      }),
    );
  });
}
