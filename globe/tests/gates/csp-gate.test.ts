import assert from "node:assert/strict";
import test from "node:test";
import { type CspGateSubject, evaluateCspAndUrlGate, isLoopbackOrWsToken } from "../../src/gates/csp-gate.js";
import type { RouteHeaderMap, RouteSecurityTier, SecurityPolicyConfig } from "../../src/ports/security-policy.js";

function createCompliantCspSubject(): CspGateSubject {
  const buildRouteSecurityHeaders = (tier: RouteSecurityTier, config: SecurityPolicyConfig): RouteHeaderMap => {
    const tiles = config.tileOrigins.join(" ");
    const imagery = config.imageryOrigins.join(" ");
    const relays = config.teleopRelayOrigins.join(" ");
    let csp: string;
    if (tier === "default") {
      csp = "default-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'";
    } else if (tier === "globe") {
      const wsSources = ["ws://127.0.0.1:*", "ws://localhost:*", relays].filter(Boolean).join(" ");
      csp = `default-src 'self'; script-src 'self'; connect-src 'self' ${tiles} ${imagery} ${wsSources}; img-src 'self' data: blob: ${tiles} ${imagery}; frame-ancestors 'none'`;
    } else if (tier === "worker") {
      csp = `default-src 'self'; script-src 'self'; connect-src 'self' data: blob: ${tiles} ${imagery}; img-src 'self' data: blob: ${tiles} ${imagery}`;
    } else {
      const ancestors = config.embedFrameAncestors.length > 0 ? config.embedFrameAncestors.join(" ") : "'none'";
      csp = `default-src 'self'; script-src 'self'; connect-src 'self' ${tiles} ${imagery}; img-src 'self' data: blob: ${tiles} ${imagery}; frame-ancestors ${ancestors}`;
    }
    return {
      "Content-Security-Policy": csp,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin",
    };
  };

  return {
    buildRouteSecurityHeaders,
    validateExternalEntityUrl: (candidate) => {
      try {
        const u = new URL(candidate);
        return u.protocol === "https:" || u.protocol === "http:";
      } catch {
        return false;
      }
    },
    validateLocalCameraUrl: (candidate) => {
      try {
        const u = new URL(candidate);
        return (u.protocol === "http:" || u.protocol === "https:") && (u.hostname === "127.0.0.1" || u.hostname === "localhost");
      } catch {
        return false;
      }
    },
    validateRadarHostUrl: (candidate, allowedHosts) => {
      try {
        const u = new URL(candidate);
        return u.protocol === "https:" && allowedHosts.includes(u.hostname);
      } catch {
        return false;
      }
    },
  };
}

test("Stage 4 CSP gate: compliant four-tier policy, URL validators, and hardened isLoopbackOrWsToken pass with 0 faults", () => {
  const faults = evaluateCspAndUrlGate(createCompliantCspSubject());
  assert.deepEqual(faults, []);

  // Verify hardened isLoopbackOrWsToken catches wildcard ports, scheme-less, 0.0.0.0, 127/8, *.localhost, IPv4-mapped IPv6
  for (const token of [
    "ws:",
    "WSS:",
    "http://127.0.0.1:*",
    "https://localhost:*",
    "http://[::1]:*",
    "127.0.0.1",
    "127.0.0.2:8080",
    "localhost:8080",
    "http://foo.localhost:8080",
    "http://0.0.0.0:8080",
    "http://[::ffff:127.0.0.1]:8080",
  ]) {
    assert.equal(isLoopbackOrWsToken(token), true, `Expected loopback/WS detection for '${token}'`);
  }
  assert.equal(isLoopbackOrWsToken("https://tiles.openfreemap.org"), false);
  assert.equal(isLoopbackOrWsToken("'self'"), false);
});

test("Stage 4 CSP cheat-tests: catches duplicate directives, uppercase WSS:, default-src fallback, loopback wildcard ports, extra embed ancestors, and unsafe URLs", () => {
  const base = createCompliantCspSubject();

  // Sabotage 1: uppercase WSS: + duplicate connect-src smuggling
  const dupAndUpper = evaluateCspAndUrlGate({
    ...base,
    buildRouteSecurityHeaders: (tier, cfg) => {
      const h = base.buildRouteSecurityHeaders(tier, cfg);
      if (tier !== "globe") return h;
      return {
        ...h,
        "Content-Security-Policy": `connect-src 'self' WSS: *; ${h["Content-Security-Policy"]}`,
      };
    },
  });
  assert.ok(dupAndUpper.some((f) => f.req_id === "REQ-PG-XSEC-001" && f.expected.includes("zero duplicate")));
  assert.ok(dupAndUpper.some((f) => f.req_id === "REQ-PG-XSEC-001" && f.expected.includes("wss:")));

  // Sabotage 2: missing connect-src inherits wildcard default-src *
  const defaultFallback = evaluateCspAndUrlGate({
    ...base,
    buildRouteSecurityHeaders: (tier, cfg) => {
      const h = base.buildRouteSecurityHeaders(tier, cfg);
      if (tier !== "default") return h;
      return { ...h, "Content-Security-Policy": "default-src * 'unsafe-eval'; frame-ancestors *" };
    },
  });
  assert.ok(defaultFallback.some((f) => f.req_id === "REQ-PG-XSEC-001" && f.expected.includes("connect-src without wildcard '*'")));
  assert.ok(defaultFallback.some((f) => f.req_id === "REQ-PG-XSEC-001" && f.expected.includes("'unsafe-eval'")));
  assert.ok(defaultFallback.some((f) => f.req_id === "REQ-PG-XSEC-001" && f.expected.includes("frame-ancestors *")));

  // Sabotage 3: worker allows wildcard-port loopback http://127.0.0.1:*
  const workerLoopback = evaluateCspAndUrlGate({
    ...base,
    buildRouteSecurityHeaders: (tier, cfg) => {
      const h = base.buildRouteSecurityHeaders(tier, cfg);
      if (tier !== "worker") return h;
      return {
        ...h,
        "Content-Security-Policy": h["Content-Security-Policy"].replace("connect-src 'self'", "connect-src 'self' http://127.0.0.1:*"),
      };
    },
  });
  assert.ok(workerLoopback.some((f) => f.req_id === "REQ-PG-MAP-004" && f.expected.includes("excludes WS and loopback")));

  // Sabotage 4: /globe/embed sneaks an unconfigured extra ancestor
  const extraAncestor = evaluateCspAndUrlGate({
    ...base,
    buildRouteSecurityHeaders: (tier, cfg) => {
      const h = base.buildRouteSecurityHeaders(tier, cfg);
      if (tier === "embed" && cfg.embedFrameAncestors.length > 0) {
        return {
          ...h,
          "Content-Security-Policy": h["Content-Security-Policy"].replace(
            "frame-ancestors https://loom.example.test",
            "frame-ancestors https://loom.example.test https://evil.example.test",
          ),
        };
      }
      return h;
    },
  });
  assert.ok(extraAncestor.some((f) => f.req_id === "REQ-PG-XSEC-001" && f.expected.includes("exactly matches configured origins")));

  // Sabotage 5: unconfigured /globe/embed falls open to frame-ancestors *
  const openEmbed = evaluateCspAndUrlGate({
    ...base,
    buildRouteSecurityHeaders: (tier, cfg) => {
      const h = base.buildRouteSecurityHeaders(tier, cfg);
      if (tier === "embed" && cfg.embedFrameAncestors.length === 0) {
        return { ...h, "Content-Security-Policy": h["Content-Security-Policy"].replace("frame-ancestors 'none'", "frame-ancestors *") };
      }
      return h;
    },
  });
  assert.ok(openEmbed.some((f) => f.req_id === "REQ-PG-XSEC-001" && f.expected.includes("frame-ancestors 'none'")));

  // Sabotage 6: leaky URL validators (simulate prefix-spoof bug without CodeQL URL-substring literal patterns)
  const leakyUrls = evaluateCspAndUrlGate({
    ...base,
    validateExternalEntityUrl: () => true,
    validateLocalCameraUrl: (candidate) => {
      const afterScheme = candidate.split("://")[1] ?? "";
      const authority = afterScheme.split("/")[0] ?? "";
      return authority.startsWith("127.0.0.1") || authority.startsWith("localhost");
    },
    validateRadarHostUrl: () => true,
  });
  assert.ok(leakyUrls.some((f) => f.req_id === "REQ-PG-XSEC-003" && f.expected.includes("javascript:alert(1)")));
  assert.ok(leakyUrls.some((f) => f.req_id === "REQ-PG-XSEC-003" && f.expected.includes("127.0.0.1.evil.example.test")));
  assert.ok(leakyUrls.some((f) => f.req_id === "REQ-PG-XSEC-003" && f.expected.includes("rainviewer.com.evil.example.test")));
});
