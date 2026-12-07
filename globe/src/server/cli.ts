#!/usr/bin/env node
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { SecurityPolicyConfig } from "../ports/security-policy.js";
import { buildRouteSecurityHeaders } from "../slices/security/index.js";
import { createGlobeServer } from "./app.js";
import { createLiveTelemetryHandlers } from "./live-feeds.js";

const STRICT_PORT_RE = /^[1-9]\d{0,4}$/;
const CONTROL_OR_WS_RE = /[\u0000-\u0020\u007f]/;

export interface ParsedGlobeCliArgs {
  readonly host: string;
  readonly port: number;
  readonly checkOnly: boolean;
  readonly allowNonLoopback: boolean;
}

export function isCanonicalLoopbackHost(host: string): boolean {
  if (typeof host !== "string" || CONTROL_OR_WS_RE.test(host)) {
    return false;
  }
  const lower = host.toLowerCase();
  return lower === "127.0.0.1" || lower === "localhost" || lower === "::1" || lower === "[::1]";
}

function splitCsvEnv(value: string | undefined, fallback: readonly string[]): readonly string[] {
  if (value === undefined) {
    return fallback;
  }
  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

export const DEFAULT_TILE_ORIGINS: readonly string[] = [
  "https://tiles.openfreemap.org",
  "https://server.arcgisonline.com",
];
export const DEFAULT_IMAGERY_ORIGINS: readonly string[] = [
  "https://gibs.earthdata.nasa.gov",
  "https://cartocdn-gusc.global.ssl.fastly.net",
];

export function loadSecurityConfigFromEnv(env: NodeJS.ProcessEnv = process.env): SecurityPolicyConfig {
  return {
    tileOrigins: splitCsvEnv(env["PACT_TILE_ORIGINS"], DEFAULT_TILE_ORIGINS),
    imageryOrigins: splitCsvEnv(env["PACT_IMAGERY_ORIGINS"], DEFAULT_IMAGERY_ORIGINS),
    teleopRelayOrigins: splitCsvEnv(env["PACT_TELEOP_RELAY_ORIGINS"], []),
    embedFrameAncestors: splitCsvEnv(env["PACT_EMBED_FRAME_ANCESTORS"], []),
    radarAllowedHosts: splitCsvEnv(env["PACT_RADAR_ALLOWED_HOSTS"], ["tilecache.rainviewer.com"]),
  };
}

function normalizeBindHost(rawHost: string): string {
  if (rawHost.length === 0 || rawHost.startsWith("-") || CONTROL_OR_WS_RE.test(rawHost)) {
    throw new RangeError(`Invalid --host value: '${rawHost}'`);
  }
  if (rawHost.includes("[") || rawHost.includes("]")) {
    if (!rawHost.startsWith("[") || !rawHost.endsWith("]")) {
      throw new RangeError(`Invalid bracketed --host value: '${rawHost}'`);
    }
    const inner = rawHost.slice(1, -1);
    if (!net.isIPv6(inner)) {
      throw new RangeError(`Invalid bracketed IPv6 --host value: '${rawHost}'`);
    }
    return inner;
  }
  return rawHost;
}

function parseStrictPort(value: unknown, sourceLabel: string): number {
  if (typeof value !== "string" || CONTROL_OR_WS_RE.test(value) || !STRICT_PORT_RE.test(value)) {
    throw new RangeError(`Invalid ${sourceLabel} value: '${String(value)}'`);
  }
  const parsedPort = Number.parseInt(value, 10);
  if (parsedPort < 1 || parsedPort > 65535) {
    throw new RangeError(`Refusing out-of-range port: ${parsedPort}`);
  }
  return parsedPort;
}

export function parseGlobeCliArgs(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): ParsedGlobeCliArgs {
  let rawHost = "127.0.0.1";
  let port = 8090;
  let explicitPort = false;
  let checkOnly = false;
  let allowNonLoopback = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--check-only") {
      checkOnly = true;
      continue;
    }
    if (arg === "--allow-non-loopback") {
      allowNonLoopback = true;
      continue;
    }
    if (arg === "--host" || arg.startsWith("--host=")) {
      const value = arg === "--host" ? argv[++i] : arg.slice("--host=".length);
      if (typeof value !== "string" || value.length === 0 || value.startsWith("-") || CONTROL_OR_WS_RE.test(value)) {
        throw new RangeError("Invalid --host value");
      }
      rawHost = value;
      continue;
    }
    if (arg === "--port" || arg.startsWith("--port=")) {
      const value = arg === "--port" ? argv[++i] : arg.slice("--port=".length);
      port = parseStrictPort(value, "--port");
      explicitPort = true;
      continue;
    }
    throw new RangeError(`Unknown CLI argument: '${arg}'`);
  }

  if (!explicitPort && typeof env["PORT"] === "string" && env["PORT"].length > 0) {
    port = parseStrictPort(env["PORT"], "PORT");
  }

  const normalizedHost = normalizeBindHost(rawHost);

  if (!allowNonLoopback && !isCanonicalLoopbackHost(rawHost)) {
    throw new RangeError(
      `Refusing non-loopback bind host '${rawHost}' without explicit --allow-non-loopback`,
    );
  }

  return { host: normalizedHost, port, checkOnly, allowNonLoopback };
}

function countEffectiveEmbedFrameAncestors(securityConfig: SecurityPolicyConfig): number {
  const csp = buildRouteSecurityHeaders("embed", securityConfig)["Content-Security-Policy"];
  for (const directive of csp.split(";")) {
    const tokens = directive.trim().split(/\s+/).filter(Boolean);
    if (tokens[0] === "frame-ancestors") {
      const sources = tokens.slice(1).filter((t) => t !== "'none'");
      return sources.length;
    }
  }
  return 0;
}

function canonicalRealPath(filePath: string): string {
  try {
    return fs.realpathSync(filePath);
  } catch {
    return path.resolve(filePath);
  }
}

function isMainModule(): boolean {
  if (!process.argv[1]) {
    return false;
  }
  const argPath = canonicalRealPath(process.argv[1]);
  const selfPath = canonicalRealPath(fileURLToPath(import.meta.url));
  return process.platform === "win32"
    ? argPath.toLowerCase() === selfPath.toLowerCase()
    : argPath === selfPath;
}

if (isMainModule()) {
  try {
    const parsed = parseGlobeCliArgs(process.argv.slice(2), process.env);
    const securityConfig = loadSecurityConfigFromEnv(process.env);
    const liveFeedsEnv = (process.env["PACT_LIVE_FEEDS"] ?? "").trim().toLowerCase();
    const liveFeedsEnabled = liveFeedsEnv !== "0" && liveFeedsEnv !== "false";
    const server = createGlobeServer({
      securityConfig,
      ...(liveFeedsEnabled ? { telemetryHandlers: createLiveTelemetryHandlers() } : {}),
    });

    if (parsed.checkOnly) {
      console.log(
        JSON.stringify({
          status: "ok",
          checkOnly: true,
          host: parsed.host,
          port: parsed.port,
          liveFeedsEnabled,
          embedFrameAncestorsCount: countEffectiveEmbedFrameAncestors(securityConfig),
        }),
      );
      process.exit(0);
    }

    const shutdown = (): void => {
      const deadline = setTimeout(() => {
        server.closeAllConnections?.();
        process.exit(0);
      }, 5_000);
      deadline.unref();
      server.close(() => {
        clearTimeout(deadline);
        process.exit(0);
      });
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);

    server.on("error", (err: Error) => {
      console.error(err.message);
      process.exit(1);
    });

    server.listen(parsed.port, parsed.host, () => {
      console.log(
        JSON.stringify({
          status: "listening",
          host: parsed.host,
          port: parsed.port,
          surface: "PACT Globe (4D)",
        }),
      );
    });
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(2);
  }
}
