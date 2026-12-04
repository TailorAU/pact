import type { RouteHeaderMap, RouteSecurityTier, SecurityPolicyConfig } from "../../ports/security-policy.js";

const FORBIDDEN_ORIGIN_CHARS_RE = /[\u0000-\u001f\u007f\s;,*'\\]/;
const FORBIDDEN_URL_CHARS_RE = /[\u0000-\u001f\u007f\s]/;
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
    const octets = host.split(".");
    return octets.every((octet) => (octet === "0" || /^[1-9]\d{0,2}$/.test(octet)) && Number(octet) <= 255);
  }
  const labels = host.split(".");
  return labels.every((label) => DNS_LABEL_RE.test(label));
}

function isAnyLoopbackOrUnspecifiedHost(host: string): boolean {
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

function isStrictLoopbackHost(host: string): boolean {
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
}

function extractRawAuthority(rawUrl: string): { readonly authority: string; readonly rawHost: string } | null {
  if (typeof rawUrl !== "string" || rawUrl.length === 0 || FORBIDDEN_URL_CHARS_RE.test(rawUrl)) {
    return null;
  }
  const schemeSep = rawUrl.indexOf("://");
  if (schemeSep <= 0) {
    return null;
  }
  const rest = rawUrl.slice(schemeSep + 3);
  let authorityEnd = rest.length;
  for (let i = 0; i < rest.length; i += 1) {
    const ch = rest.charCodeAt(i);
    if (ch === 47 || ch === 63 || ch === 35) {
      authorityEnd = i;
      break;
    }
  }
  const authority = rest.slice(0, authorityEnd);
  if (!authority || authority.includes("@") || authority.includes("\\")) {
    return null;
  }
  let rawHost: string;
  if (authority.startsWith("[")) {
    const closeBracket = authority.indexOf("]");
    if (closeBracket === -1) {
      return null;
    }
    rawHost = authority.slice(0, closeBracket + 1);
  } else {
    const colonIdx = authority.indexOf(":");
    rawHost = colonIdx === -1 ? authority : authority.slice(0, colonIdx);
  }
  if (!rawHost) {
    return null;
  }
  return { authority, rawHost };
}

function sanitizeOrigins(
  origins: readonly string[],
  mode: "https-no-loopback" | "wss-no-loopback" | "embed-ancestor",
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of origins) {
    if (typeof raw !== "string" || raw.length === 0 || FORBIDDEN_ORIGIN_CHARS_RE.test(raw)) {
      continue;
    }
    const extracted = extractRawAuthority(raw);
    if (!extracted) {
      continue;
    }
    // Pure origin strings must not carry path, query, or fragment suffixes.
    const schemeSep = raw.indexOf("://");
    if (raw.slice(schemeSep + 3) !== extracted.authority) {
      continue;
    }
    try {
      const parsed = new URL(raw);
      if (
        parsed.username ||
        parsed.password ||
        parsed.pathname !== "/" ||
        parsed.search !== "" ||
        parsed.hash !== ""
      ) {
        continue;
      }
      const host = parsed.hostname.toLowerCase();
      if (!isValidCanonicalHostname(host) || extracted.rawHost.endsWith(".")) {
        continue;
      }
      if (mode === "https-no-loopback") {
        if (parsed.protocol !== "https:" || isAnyLoopbackOrUnspecifiedHost(host)) {
          continue;
        }
      } else if (mode === "wss-no-loopback") {
        if (parsed.protocol !== "wss:" || isAnyLoopbackOrUnspecifiedHost(host)) {
          continue;
        }
      } else {
        const allowHttpDev = parsed.protocol === "http:" && isStrictLoopbackHost(host);
        if (parsed.protocol !== "https:" && !allowHttpDev) {
          continue;
        }
      }
      const normalized = `${parsed.protocol}//${host}${parsed.port ? `:${parsed.port}` : ""}`;
      if (!seen.has(normalized)) {
        seen.add(normalized);
        out.push(normalized);
      }
    } catch {
      // Ignore malformed origin config entries fail-closed.
    }
  }
  return out;
}

/**
 * Builds strict four-tier route-scoped HTTP security headers (REQ-PG-XSEC-001, DEF-PG-01):
 * - default: zero tile/imagery hosts, zero WS/loopback, frame-ancestors 'none'
 * - globe: configured tile/imagery hosts + loopback WS + explicit wss:// relay hosts (zero blanket wss:), frame-ancestors 'none'
 * - worker: configured tile/imagery hosts only, zero WS/loopback
 * - embed: configured tile/imagery hosts, configured frame-ancestors (failing closed to 'none' when empty), zero WS/loopback
 */
export function buildRouteSecurityHeaders(
  tier: RouteSecurityTier,
  config: SecurityPolicyConfig,
): RouteHeaderMap {
  const tiles = sanitizeOrigins(config.tileOrigins, "https-no-loopback");
  const imagery = sanitizeOrigins(config.imageryOrigins, "https-no-loopback");
  const mediaHosts = [...new Set([...tiles, ...imagery])];
  const relays = sanitizeOrigins(config.teleopRelayOrigins, "wss-no-loopback");
  const embedAncestors = sanitizeOrigins(config.embedFrameAncestors, "embed-ancestor");

  let csp: string;
  if (tier === "globe") {
    const connectTokens = ["'self'", ...mediaHosts, "ws://127.0.0.1:*", "ws://localhost:*", ...relays];
    const imgTokens = ["'self'", "data:", "blob:", "http://127.0.0.1:*", "http://localhost:*", ...mediaHosts];
    csp = `default-src 'self'; script-src 'self'; connect-src ${connectTokens.join(" ")}; img-src ${imgTokens.join(" ")}; frame-ancestors 'none'`;
  } else if (tier === "worker") {
    const connectTokens = ["'self'", "data:", "blob:", ...mediaHosts];
    const imgTokens = ["'self'", "data:", "blob:", ...mediaHosts];
    csp = `default-src 'self'; script-src 'self'; connect-src ${connectTokens.join(" ")}; img-src ${imgTokens.join(" ")}`;
  } else if (tier === "embed") {
    const connectTokens = ["'self'", ...mediaHosts];
    const imgTokens = ["'self'", "data:", "blob:", ...mediaHosts];
    const ancestorTokens = embedAncestors.length > 0 ? embedAncestors : ["'none'"];
    csp = `default-src 'self'; script-src 'self'; connect-src ${connectTokens.join(" ")}; img-src ${imgTokens.join(" ")}; frame-ancestors ${ancestorTokens.join(" ")}`;
  } else {
    csp = "default-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'";
  }

  return {
    "Content-Security-Policy": csp,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
  };
}

/**
 * Validates public external entity href links: strictly http(s):// with canonical hostname and zero userinfo (REQ-PG-XSEC-003).
 */
export function validateExternalEntityUrl(candidateUrl: string): boolean {
  const extracted = extractRawAuthority(candidateUrl);
  if (!extracted || extracted.rawHost.endsWith(".") || /[*'\\]/.test(extracted.rawHost)) {
    return false;
  }
  try {
    const parsed = new URL(candidateUrl);
    if ((parsed.protocol !== "https:" && parsed.protocol !== "http:") || parsed.username || parsed.password) {
      return false;
    }
    return isValidCanonicalHostname(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Restricts local POV camera URLs strictly to http(s)://127.0.0.1 or localhost with zero userinfo or IP obfuscation (REQ-PG-XSEC-003, DEF-PG-02).
 */
export function validateLocalCameraUrl(candidateUrl: string): boolean {
  const extracted = extractRawAuthority(candidateUrl);
  if (!extracted) {
    return false;
  }
  const rawHost = extracted.rawHost.toLowerCase();
  if (rawHost !== "127.0.0.1" && rawHost !== "localhost") {
    return false;
  }
  try {
    const parsed = new URL(candidateUrl);
    if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.username || parsed.password) {
      return false;
    }
    return parsed.hostname.toLowerCase() === rawHost;
  } catch {
    return false;
  }
}

/**
 * Restricts weather radar tile URLs strictly to https:// on default port 443 and exact allow-listed canonical hostnames (REQ-PG-XSEC-003).
 */
export function validateRadarHostUrl(candidateUrl: string, allowedHosts: readonly string[]): boolean {
  const extracted = extractRawAuthority(candidateUrl);
  if (!extracted || extracted.rawHost.endsWith(".") || extracted.authority.includes(":")) {
    return false;
  }
  const normalizedAllowList = new Set<string>();
  for (const rawHostEntry of allowedHosts) {
    if (typeof rawHostEntry !== "string" || FORBIDDEN_ORIGIN_CHARS_RE.test(rawHostEntry) || rawHostEntry.includes("/") || rawHostEntry.includes(":")) {
      continue;
    }
    const lower = rawHostEntry.toLowerCase();
    if (isValidCanonicalHostname(lower)) {
      normalizedAllowList.add(lower);
    }
  }
  if (normalizedAllowList.size === 0) {
    return false;
  }
  try {
    const parsed = new URL(candidateUrl);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.port !== "") {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    return host === extracted.rawHost.toLowerCase() && normalizedAllowList.has(host);
  } catch {
    return false;
  }
}
