import type { RouteHeaderMap, SecurityPolicyConfig } from "../../ports/security-policy.js";

const FORBIDDEN_ORIGIN_CHARS_RE = /[\u0000-\u001f\u007f\s;,*'\\]/;
const DNS_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const IPV4_RE = /^\d+\.\d+\.\d+\.\d+$/;
const IPV6_BRACKETED_RE = /^\[[0-9a-f:]+\]$/;

function isValidCanonicalHostname(host: string): boolean {
  if (!host || host.length > 253 || host.startsWith(".") || host.endsWith(".") || host.includes("..")) {
    return false;
  }
  if (host.startsWith("[") || host.endsWith("]")) {
    return host.length <= 45 && IPV6_BRACKETED_RE.test(host) && host.includes(":");
  }
  if (IPV4_RE.test(host)) {
    return host.split(".").every((octet) => (octet === "0" || /^[1-9]\d{0,2}$/.test(octet)) && Number(octet) <= 255);
  }
  return host.split(".").every((label) => DNS_LABEL_RE.test(label));
}

function isLoopbackOrUnspecifiedHost(host: string): boolean {
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "0.0.0.0" ||
    host === "[::1]" ||
    host === "[::]" ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host) ||
    /^\[::ffff:(?:7f[0-9a-f]{2}:[0-9a-f]{1,4}|0:0)\]$/.test(host) ||
    /^\[::7f[0-9a-f]{2}:[0-9a-f]{1,4}\]$/.test(host)
  );
}

function sanitizeHttpsTileOrigins(origins: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of origins) {
    if (typeof raw !== "string" || raw.length === 0 || FORBIDDEN_ORIGIN_CHARS_RE.test(raw)) {
      continue;
    }
    const schemeSep = raw.indexOf("://");
    if (schemeSep <= 0) {
      continue;
    }
    const rest = raw.slice(schemeSep + 3);
    if (!rest || rest.includes("/") || rest.includes("?") || rest.includes("#") || rest.includes("@")) {
      continue;
    }
    const rawHost = rest.startsWith("[") ? rest.slice(0, rest.indexOf("]") + 1) : rest.split(":")[0] ?? "";
    if (!rawHost || rawHost.endsWith(".")) {
      continue;
    }
    try {
      const parsed = new URL(raw);
      if (
        parsed.protocol !== "https:" ||
        parsed.username ||
        parsed.password ||
        parsed.pathname !== "/" ||
        parsed.search !== "" ||
        parsed.hash !== ""
      ) {
        continue;
      }
      const host = parsed.hostname.toLowerCase();
      if (!isValidCanonicalHostname(host) || isLoopbackOrUnspecifiedHost(host)) {
        continue;
      }
      const origin = `${parsed.protocol}//${host}${parsed.port ? `:${parsed.port}` : ""}`;
      if (!seen.has(origin)) {
        seen.add(origin);
        out.push(origin);
      }
    } catch {
      // Ignore invalid origin entries fail-closed.
    }
  }
  return out;
}

/**
 * Delivers least-privilege Content-Security-Policy headers for /maplibre-gl-worker.js
 * permitting only 'self', data:, blob:, and configured HTTPS tile/imagery hosts with zero
 * ws/wss or loopback origins (REQ-PG-MAP-004, DEF-PG-01).
 */
export function buildWorkerCspHeaders(config: SecurityPolicyConfig): RouteHeaderMap {
  const mediaOrigins = sanitizeHttpsTileOrigins([...config.tileOrigins, ...config.imageryOrigins]);
  const tokens = ["'self'", "data:", "blob:", ...mediaOrigins].join(" ");
  return {
    "Content-Security-Policy": `default-src 'self'; script-src 'self'; connect-src ${tokens}; img-src ${tokens}`,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
  };
}
