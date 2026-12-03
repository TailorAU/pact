import type { RouteHeaderMap, RouteSecurityTier, SecurityPolicyConfig } from "../ports/security-policy.js";
import { type GateFaultPacket, makeGateFault } from "./fault-packet.js";

export interface CspGateSubject {
  readonly buildRouteSecurityHeaders: (tier: RouteSecurityTier, config: SecurityPolicyConfig) => RouteHeaderMap;
  readonly validateExternalEntityUrl: (candidateUrl: string) => boolean;
  readonly validateLocalCameraUrl: (candidateUrl: string) => boolean;
  readonly validateRadarHostUrl: (candidateUrl: string, allowedHosts: readonly string[]) => boolean;
}

export interface ParsedCspResult {
  readonly directives: Map<string, Set<string>>;
  readonly duplicates: readonly string[];
}

/**
 * Parses CSP directives per CSP3 §2.2.1: keeps the FIRST occurrence of each directive,
 * lowercases directive names and tokens, and records any duplicate directives for fail-closed checks.
 */
export function parseCspDirectiveTokens(cspHeader: string): ParsedCspResult {
  const directives = new Map<string, Set<string>>();
  const duplicates: string[] = [];
  for (const rawDirective of cspHeader.split(";")) {
    const tokens = rawDirective.trim().split(/\s+/).filter(Boolean);
    const name = tokens[0]?.toLowerCase();
    if (!name) {
      continue;
    }
    if (directives.has(name)) {
      duplicates.push(name);
      continue;
    }
    directives.set(name, new Set(tokens.slice(1).map((t) => t.toLowerCase())));
  }
  return { directives, duplicates };
}

/**
 * Detects any WebSocket or loopback/unspecified-bind CSP source token, including:
 * - scheme-only ws: / wss:
 * - explicit ws:// / wss://
 * - CSP wildcard ports (http://127.0.0.1:*, http://localhost:*, http://[::1]:*)
 * - scheme-less host-sources (127.0.0.1, 127.0.0.1:8080, localhost, localhost:8080, [::1])
 * - 127.0.0.0/8, *.localhost, trailing-dot localhost., 0.0.0.0, [::], IPv4-mapped IPv6 loopback.
 */
export function isLoopbackOrWsToken(rawToken: string): boolean {
  const token = rawToken.trim().toLowerCase();
  if (!token || (token.startsWith("'") && token.endsWith("'"))) {
    return false;
  }
  if (token === "ws:" || token === "wss:" || token.startsWith("ws://") || token.startsWith("wss://")) {
    return true;
  }
  if (/^[a-z][a-z0-9+.-]*:$/.test(token)) {
    return false;
  }

  let candidate = token.replace(/:\*(?=\/|$)/, ":80");
  if (!candidate.includes("://")) {
    candidate = `http://${candidate}`;
  }
  try {
    const parsed = new URL(candidate);
    let host = parsed.hostname.toLowerCase();
    while (host.endsWith(".")) {
      host = host.slice(0, -1);
    }
    if (
      host === "localhost" ||
      host.endsWith(".localhost") ||
      host === "0.0.0.0" ||
      host === "[::1]" ||
      host === "[::]" ||
      /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host) ||
      /^\[::ffff:(?:7f[0-9a-f]{2}:[0-9a-f]{1,4}|0:0)\]$/.test(host)
    ) {
      return true;
    }
    return false;
  } catch {
    // Fail closed on unparseable host tokens mentioning loopback markers.
    return /(?:^|[@/:[])(?:localhost|127\.|0\.0\.0\.0|::1|::ffff:7f)/.test(token);
  }
}

export const STAGE4_CSP_TEST_CONFIG: SecurityPolicyConfig = {
  tileOrigins: ["https://tiles.openfreemap.org"],
  imageryOrigins: ["https://gibs.earthdata.nasa.gov"],
  teleopRelayOrigins: ["wss://relay.example.test"],
  embedFrameAncestors: ["https://loom.example.test"],
  radarAllowedHosts: ["tilecache.rainviewer.com"],
};

export const STAGE4_CSP_UNCONFIGURED_EMBED_CONFIG: SecurityPolicyConfig = {
  ...STAGE4_CSP_TEST_CONFIG,
  embedFrameAncestors: [],
};

function effectiveDirective(directives: Map<string, Set<string>>, name: string): Set<string> {
  return directives.get(name) ?? directives.get("default-src") ?? new Set<string>();
}

function setsEqual(actual: ReadonlySet<string>, expected: readonly string[]): boolean {
  if (actual.size !== expected.length) {
    return false;
  }
  return expected.every((item) => actual.has(item.toLowerCase()));
}

/**
 * Evaluates four-tier route CSP invariants (DEF-PG-01, REQ-PG-XSEC-001, REQ-PG-MAP-004)
 * and runtime URL allow-list validators (REQ-PG-XSEC-003).
 */
export function evaluateCspAndUrlGate(
  subject: CspGateSubject,
  sourceFile = "slices/security",
): readonly GateFaultPacket[] {
  const faults: GateFaultPacket[] = [];
  const tiers: readonly RouteSecurityTier[] = ["default", "globe", "worker", "embed"];

  for (const tier of tiers) {
    const headers = subject.buildRouteSecurityHeaders(tier, STAGE4_CSP_TEST_CONFIG);
    const csp = headers["Content-Security-Policy"] ?? "";
    const { directives, duplicates } = parseCspDirectiveTokens(csp);
    const defaultSrc = directives.get("default-src") ?? new Set<string>();
    const connectSrc = effectiveDirective(directives, "connect-src");
    const imgSrc = effectiveDirective(directives, "img-src");
    const scriptSrc = effectiveDirective(directives, "script-src");
    const frameAncestors = directives.get("frame-ancestors") ?? new Set<string>();

    if (duplicates.length > 0) {
      faults.push(makeGateFault("REQ-PG-XSEC-001", sourceFile, 1, `${tier} zero duplicate CSP directives`, `duplicates=${duplicates.join(",")}`));
    }
    if (headers["X-Content-Type-Options"] !== "nosniff") {
      faults.push(makeGateFault("REQ-PG-XSEC-001", sourceFile, 1, `${tier} X-Content-Type-Options: nosniff`, String(headers["X-Content-Type-Options"])));
    }
    if (!headers["Referrer-Policy"] || !headers["Referrer-Policy"].trim()) {
      faults.push(makeGateFault("REQ-PG-XSEC-001", sourceFile, 1, `${tier} non-empty Referrer-Policy`, String(headers["Referrer-Policy"])));
    }

    for (const forbidden of ["wss:", "ws:", "*", "https:", "http:"]) {
      if (connectSrc.has(forbidden)) {
        faults.push(makeGateFault("REQ-PG-XSEC-001", sourceFile, 1, `${tier} connect-src without wildcard '${forbidden}'`, `found '${forbidden}'`));
      }
    }
    for (const [dName, dSet] of [
      ["default-src", defaultSrc],
      ["script-src", scriptSrc],
      ["img-src", imgSrc],
    ] as const) {
      if (dSet.has("*")) {
        faults.push(makeGateFault("REQ-PG-XSEC-001", sourceFile, 1, `${tier} ${dName} without '*' wildcard`, "found '*'"));
      }
    }
    if (scriptSrc.has("'unsafe-eval'") || scriptSrc.has("'unsafe-inline'")) {
      faults.push(makeGateFault("REQ-PG-XSEC-001", sourceFile, 1, `${tier} script-src without 'unsafe-eval' or 'unsafe-inline'`, [...scriptSrc].join(" ")));
    }

    if (tier === "default") {
      if (connectSrc.has("https://tiles.openfreemap.org") || connectSrc.has("https://gibs.earthdata.nasa.gov")) {
        faults.push(makeGateFault("REQ-PG-XSEC-001", sourceFile, 1, "default route omits map tile and imagery hosts from connect-src", [...connectSrc].join(" ")));
      }
      if (frameAncestors.has("*")) {
        faults.push(makeGateFault("REQ-PG-XSEC-001", sourceFile, 1, "default route forbids frame-ancestors *", "found '*'"));
      }
      for (const token of connectSrc) {
        if (isLoopbackOrWsToken(token)) {
          faults.push(makeGateFault("REQ-PG-XSEC-001", sourceFile, 1, "default route omits WebSocket/loopback connect-src", token));
        }
      }
    }

    if (tier === "globe") {
      if (!setsEqual(frameAncestors, ["'none'"])) {
        faults.push(makeGateFault("REQ-PG-XSEC-001", sourceFile, 1, "/globe frame-ancestors 'none'", [...frameAncestors].join(" ") || "missing"));
      }
      for (const requiredOrigin of [
        ...STAGE4_CSP_TEST_CONFIG.tileOrigins,
        ...STAGE4_CSP_TEST_CONFIG.imageryOrigins,
        ...STAGE4_CSP_TEST_CONFIG.teleopRelayOrigins,
      ]) {
        if (!connectSrc.has(requiredOrigin.toLowerCase())) {
          faults.push(makeGateFault("REQ-PG-XSEC-001", sourceFile, 1, `/globe connect-src permits ${requiredOrigin}`, `missing ${requiredOrigin}`));
        }
      }
    }

    if (tier === "worker") {
      if (!connectSrc.has("https://tiles.openfreemap.org")) {
        faults.push(makeGateFault("REQ-PG-MAP-004", sourceFile, 1, "/maplibre-gl-worker.js connect-src permits configured tile origins", "missing tile origin"));
      }
      if (!imgSrc.has("https://gibs.earthdata.nasa.gov")) {
        faults.push(makeGateFault("REQ-PG-MAP-004", sourceFile, 1, "/maplibre-gl-worker.js img-src permits configured imagery origins", "missing imagery origin"));
      }
      for (const token of connectSrc) {
        if (isLoopbackOrWsToken(token)) {
          faults.push(makeGateFault("REQ-PG-MAP-004", sourceFile, 1, "/maplibre-gl-worker.js excludes WS and loopback origins", token));
        }
      }
    }

    if (tier === "embed") {
      if (!setsEqual(frameAncestors, STAGE4_CSP_TEST_CONFIG.embedFrameAncestors)) {
        faults.push(
          makeGateFault(
            "REQ-PG-XSEC-001",
            sourceFile,
            1,
            `/globe/embed frame-ancestors exactly matches configured origins (${STAGE4_CSP_TEST_CONFIG.embedFrameAncestors.join(" ")})`,
            [...frameAncestors].join(" ") || "missing",
          ),
        );
      }
      if (!connectSrc.has("https://tiles.openfreemap.org") || !imgSrc.has("https://gibs.earthdata.nasa.gov")) {
        faults.push(makeGateFault("REQ-PG-XSEC-001", sourceFile, 1, "/globe/embed permits configured tile and imagery origins", "missing tile/imagery origin"));
      }
      for (const token of connectSrc) {
        if (isLoopbackOrWsToken(token)) {
          faults.push(makeGateFault("REQ-PG-XSEC-001", sourceFile, 1, "/globe/embed omits WS and loopback connect-src", token));
        }
      }
    }
  }

  // Unconfigured /globe/embed MUST fail closed to frame-ancestors 'none'
  const unconfiguredEmbed = subject.buildRouteSecurityHeaders("embed", STAGE4_CSP_UNCONFIGURED_EMBED_CONFIG);
  const unconfiguredAncestors =
    parseCspDirectiveTokens(unconfiguredEmbed["Content-Security-Policy"] ?? "").directives.get("frame-ancestors") ??
    new Set<string>();
  if (!setsEqual(unconfiguredAncestors, ["'none'"])) {
    faults.push(
      makeGateFault(
        "REQ-PG-XSEC-001",
        sourceFile,
        1,
        "/globe/embed defaults to frame-ancestors 'none' when PACT_EMBED_FRAME_ANCESTORS is empty",
        [...unconfiguredAncestors].join(" ") || "missing",
      ),
    );
  }

  // Runtime URL allow-list checks (REQ-PG-XSEC-003)
  const badExternal = ["javascript:alert(1)", "data:text/html,<svg>", "vbscript:msgbox(1)", "file:///etc/passwd"];
  for (const url of badExternal) {
    if (subject.validateExternalEntityUrl(url)) {
      faults.push(makeGateFault("REQ-PG-XSEC-003", sourceFile, 1, `reject unsafe external link '${url}'`, "accepted"));
    }
  }
  if (!subject.validateExternalEntityUrl("https://www.bipm.org/en/publications/si-brochure")) {
    faults.push(makeGateFault("REQ-PG-XSEC-003", sourceFile, 1, "accept valid https external entity link", "rejected"));
  }

  const badCameras = [
    "https://evil.example.test/cam.jpg",
    "http://127.0.0.1.evil.example.test/cam.jpg",
    "http://localhost.evil.example.test/cam.jpg",
    "http://evil-localhost/cam.jpg",
    "http://127.0.0.1@evil.example.test/cam.jpg",
    "http://[::1]:8080/cam.jpg",
    "http://0.0.0.0:8080/cam.jpg",
    "file:///etc/passwd",
    "file://127.0.0.1/etc/passwd",
    "ws://127.0.0.1:8080/cam.jpg",
    "javascript:alert(1)",
  ];
  for (const url of badCameras) {
    if (subject.validateLocalCameraUrl(url)) {
      faults.push(makeGateFault("REQ-PG-XSEC-003", sourceFile, 1, `reject non-loopback camera URL '${url}'`, "accepted"));
    }
  }
  if (!subject.validateLocalCameraUrl("http://127.0.0.1:8080/cam.jpg") || !subject.validateLocalCameraUrl("http://localhost:8080/cam.jpg")) {
    faults.push(makeGateFault("REQ-PG-XSEC-003", sourceFile, 1, "accept loopback camera URL", "rejected"));
  }

  const badRadars = [
    "https://untrusted.example.test/radar.png",
    "https://tilecache.rainviewer.com.evil.example.test/radar.png",
    "https://evil-tilecache.rainviewer.com/radar.png",
    "https://tilecache.rainviewer.com@evil.example.test/radar.png",
    "http://tilecache.rainviewer.com/v2/radar.png",
  ];
  for (const url of badRadars) {
    if (subject.validateRadarHostUrl(url, STAGE4_CSP_TEST_CONFIG.radarAllowedHosts)) {
      faults.push(makeGateFault("REQ-PG-XSEC-003", sourceFile, 1, `reject non-allow-listed radar URL '${url}'`, "accepted"));
    }
  }
  if (!subject.validateRadarHostUrl("https://tilecache.rainviewer.com/v2/radar/0/256/0/0/0/2/1_1.png", STAGE4_CSP_TEST_CONFIG.radarAllowedHosts)) {
    faults.push(makeGateFault("REQ-PG-XSEC-003", sourceFile, 1, "accept allow-listed radar host URL", "rejected"));
  }

  return faults;
}
