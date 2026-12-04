import type { TeleopWireCommand } from "../../ports/embodiment-profile.js";

const FORBIDDEN_ORIGIN_CHARS_RE = /[\u0000-\u001f\u007f\s;,*'\\]/;
const DNS_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const ALL_DIGITS_RE = /^[0-9]+$/;
const IPV4_RE = /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/;
const IPV6_BRACKETED_RE = /^\[[0-9a-f:]+\]$/;
const PORT_RE = /^[1-9][0-9]{0,4}$/;
const MAX_VY_RATIO = 0.45;
const LOOKAHEAD_DT_S = 0.25;

function isValidCanonicalHostname(host: string): boolean {
  if (!host || host.length > 253 || host.startsWith(".") || host.endsWith(".") || host.includes("..")) {
    return false;
  }
  if (host.startsWith("[") || host.endsWith("]")) {
    return host.length <= 45 && IPV6_BRACKETED_RE.test(host) && host.includes(":");
  }
  if (IPV4_RE.test(host)) {
    return host.split(".").every((octet) => (octet === "0" || /^[1-9][0-9]{0,2}$/.test(octet)) && Number(octet) <= 255);
  }
  const labels = host.split(".");
  if (ALL_DIGITS_RE.test(labels[labels.length - 1] ?? "")) {
    return false;
  }
  return labels.every((label) => DNS_LABEL_RE.test(label));
}

function isStrictLoopbackHost(host: string): boolean {
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
}

function parseStrictOrigin(origin: unknown, requireExactSerialization: boolean): string | null {
  if (typeof origin !== "string" || origin.length === 0 || FORBIDDEN_ORIGIN_CHARS_RE.test(origin)) {
    return null;
  }
  if (origin.toLowerCase() === "null") {
    return null;
  }
  const schemeSep = origin.indexOf("://");
  if (schemeSep <= 0) {
    return null;
  }
  const rest = origin.slice(schemeSep + 3);
  if (!rest || rest.includes("/") || rest.includes("?") || rest.includes("#") || rest.includes("@") || rest.endsWith(":")) {
    return null;
  }

  let rawHost: string;
  let rawPort = "";
  if (rest.startsWith("[")) {
    const closeBracket = rest.indexOf("]");
    if (closeBracket === -1) {
      return null;
    }
    rawHost = rest.slice(0, closeBracket + 1);
    const tail = rest.slice(closeBracket + 1);
    if (tail.length > 0) {
      if (!tail.startsWith(":")) {
        return null;
      }
      rawPort = tail.slice(1);
    }
  } else {
    const colonIdx = rest.indexOf(":");
    if (colonIdx === -1) {
      rawHost = rest;
    } else {
      rawHost = rest.slice(0, colonIdx);
      rawPort = rest.slice(colonIdx + 1);
    }
  }

  if (!rawHost) {
    return null;
  }
  if (rawPort !== "") {
    if (!PORT_RE.test(rawPort)) {
      return null;
    }
    const portNum = Number(rawPort);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      return null;
    }
  }

  try {
    const parsed = new URL(origin);
    if (
      parsed.username ||
      parsed.password ||
      parsed.pathname !== "/" ||
      parsed.search !== "" ||
      parsed.hash !== ""
    ) {
      return null;
    }
    const host = parsed.hostname.toLowerCase();
    // Reject octal/hex/integer IPv4 and non-canonical IPv6 rewrites even in config arrays.
    if (!isValidCanonicalHostname(host) || rawHost.toLowerCase() !== host) {
      return null;
    }
    const allowHttpDev = parsed.protocol === "http:" && isStrictLoopbackHost(host);
    if (parsed.protocol !== "https:" && !allowHttpDev) {
      return null;
    }
    const serialized = `${parsed.protocol}//${host}${parsed.port ? `:${parsed.port}` : ""}`;
    if (requireExactSerialization && origin !== serialized) {
      return null;
    }
    return serialized;
  } catch {
    return null;
  }
}

function normalizeZero(n: number): number {
  return Object.is(n, -0) ? 0 : n;
}

/**
 * Single-pilot lease isolation (REQ-PG-TELEOP-008, DEF-PG-07):
 * - Active pilot commands are accepted (latching E-Stop whenever estop === true, rejecting non-boolean estop fail-closed).
 * - Secondary observers are strictly blocked from driving or releasing E-Stop, and may ONLY
 *   assert an emergency stop via `estop === true && estop_edge === true`.
 */
export function evaluateObserverCommand(
  activePilotId: string,
  senderClientId: string,
  incoming: TeleopWireCommand,
): { readonly accepted: boolean; readonly latchedEstop: boolean } {
  if (
    typeof activePilotId !== "string" ||
    !activePilotId.trim() ||
    typeof senderClientId !== "string" ||
    !senderClientId.trim() ||
    !incoming ||
    typeof incoming !== "object" ||
    Array.isArray(incoming)
  ) {
    return { accepted: false, latchedEstop: true };
  }

  if (senderClientId !== activePilotId) {
    if (incoming.estop === true && incoming.estop_edge === true) {
      return { accepted: true, latchedEstop: true };
    }
    return { accepted: false, latchedEstop: false };
  }

  if (typeof incoming.estop !== "boolean") {
    return { accepted: false, latchedEstop: true };
  }

  return {
    accepted: true,
    latchedEstop: incoming.estop,
  };
}

/**
 * Enforces CSWSH Origin lock (WS code 1008), strict finite-number payload validation (rejecting
 * NaN/Infinity/boolean-as-float), lateral (`<= 0.45 * maxVx`) + Euclidean (`hypot(vx, vy) <= maxVx`)
 * speed caps, and lookahead geofence clamping with inward recovery (REQ-PG-TELEOP-008, DEF-PG-07).
 */
export function enforceBridgeSecurityAndKinematics(
  origin: string | null,
  allowedOrigins: readonly string[],
  vx: unknown,
  vy: unknown,
  maxVx: number,
  distanceFromOriginM: number,
  geofenceRadiusM: number,
  movingOutward = false,
): { readonly wsCloseCode: number | null; readonly vx: number; readonly vy: number } {
  const verifiedOrigin = parseStrictOrigin(origin, true);
  const allowedSet = new Set(
    allowedOrigins
      .map((entry) => parseStrictOrigin(entry, false))
      .filter((entry): entry is string => entry !== null),
  );
  if (!verifiedOrigin || !allowedSet.has(verifiedOrigin)) {
    return { wsCloseCode: 1008, vx: 0, vy: 0 };
  }

  if (
    typeof vx !== "number" ||
    !Number.isFinite(vx) ||
    typeof vy !== "number" ||
    !Number.isFinite(vy) ||
    typeof maxVx !== "number" ||
    !Number.isFinite(maxVx) ||
    maxVx <= 0 ||
    typeof distanceFromOriginM !== "number" ||
    !Number.isFinite(distanceFromOriginM) ||
    distanceFromOriginM < 0 ||
    typeof geofenceRadiusM !== "number" ||
    !Number.isFinite(geofenceRadiusM) ||
    geofenceRadiusM <= 0
  ) {
    return { wsCloseCode: null, vx: 0, vy: 0 };
  }

  const maxVy = maxVx * MAX_VY_RATIO;
  let clampedVx = Math.max(-maxVx, Math.min(maxVx, vx));
  let clampedVy = Math.max(-maxVy, Math.min(maxVy, vy));

  const speed = Math.hypot(clampedVx, clampedVy);
  if (speed > maxVx && speed > 0) {
    const scale = maxVx / speed;
    clampedVx *= scale;
    clampedVy *= scale;
  }

  const clampedSpeed = Math.hypot(clampedVx, clampedVy);
  if (
    movingOutward &&
    (distanceFromOriginM >= geofenceRadiusM || distanceFromOriginM + clampedSpeed * LOOKAHEAD_DT_S > geofenceRadiusM)
  ) {
    return { wsCloseCode: null, vx: 0, vy: 0 };
  }

  return {
    wsCloseCode: null,
    vx: normalizeZero(clampedVx),
    vy: normalizeZero(clampedVy),
  };
}
