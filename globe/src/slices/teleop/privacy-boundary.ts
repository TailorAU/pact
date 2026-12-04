import type { TeleopBridgeTelemetry } from "../../ports/embodiment-profile.js";

const FORBIDDEN_URL_CHARS_RE = /[\u0000-\u001f\u007f\s]/;
const PRIVATE_ROBOT_TOKEN_RE = /^(?:r|robot)\s*:/i;

function isAllowedLoopbackCameraUrl(candidateUrl: unknown): candidateUrl is string {
  if (typeof candidateUrl !== "string" || candidateUrl.length === 0 || FORBIDDEN_URL_CHARS_RE.test(candidateUrl)) {
    return false;
  }
  const schemeSep = candidateUrl.indexOf("://");
  if (schemeSep <= 0) {
    return false;
  }
  const rest = candidateUrl.slice(schemeSep + 3);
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
    return false;
  }
  const colonIdx = authority.indexOf(":");
  const rawHost = (colonIdx === -1 ? authority : authority.slice(0, colonIdx)).toLowerCase();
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

function normalizeLat(lat: unknown, fallback: number): number {
  if (typeof lat !== "number" || !Number.isFinite(lat) || lat < -90 || lat > 90) {
    return fallback;
  }
  return Object.is(lat, -0) ? 0 : lat;
}

function normalizeLon(lon: unknown, fallback: number): number {
  if (typeof lon !== "number" || !Number.isFinite(lon) || lon < -180 || lon > 180) {
    return fallback;
  }
  return Object.is(lon, -0) ? 0 : lon;
}

function safeDecodePercentIterative(raw: string): string | null {
  let current = raw;
  for (let i = 0; i < 2; i += 1) {
    if (!current.includes("%")) {
      return current;
    }
    try {
      const next = decodeURIComponent(current);
      if (next === current) {
        return current;
      }
      current = next;
    } catch {
      return null;
    }
  }
  return current.includes("%") ? null : current;
}

/**
 * Private Local-Frame GPS & local camera URL egress isolation (REQ-PG-TELEOP-005, DEF-PG-02):
 * - When Private Local-Frame Mode is enabled (default true), discards bridge lat/lon at ingress
 *   and pins robot coordinates strictly to the public sandbox origin.
 * - Always restricts camera URLs to loopback http(s)://127.0.0.1 or localhost (even if private mode is off).
 */
export function sanitizeTeleopTelemetryPrivacy(
  telemetry: TeleopBridgeTelemetry,
  privateLocalFrameMode: boolean,
  sandboxOrigin: { readonly lat: number; readonly lon: number },
): { readonly lat: number; readonly lon: number; readonly allowedCameraUrl: string | null } {
  const safeOriginLat = normalizeLat(sandboxOrigin.lat, 0);
  const safeOriginLon = normalizeLon(sandboxOrigin.lon, 0);
  const allowedCameraUrl = isAllowedLoopbackCameraUrl(telemetry.camera_url) ? telemetry.camera_url : null;

  if (privateLocalFrameMode !== false) {
    return {
      lat: safeOriginLat,
      lon: safeOriginLon,
      allowedCameraUrl,
    };
  }

  return {
    lat: normalizeLat(telemetry.lat, safeOriginLat),
    lon: normalizeLon(telemetry.lon, safeOriginLon),
    allowedCameraUrl,
  };
}

/**
 * Resets teleop coordinates cleanly back to the public sandbox origin on disconnect, unexpected WS drop,
 * or cockpit close (REQ-PG-TELEOP-005).
 */
export function resetTeleopCoordsOnDisconnectOrClose(
  sandboxOrigin: { readonly lat: number; readonly lon: number },
): { readonly lat: number; readonly lon: number } {
  return {
    lat: normalizeLat(sandboxOrigin.lat, 0),
    lon: normalizeLon(sandboxOrigin.lon, 0),
  };
}

/**
 * Strips any `r:` / `robot:` robot coordinate fragment (including percent-encoded, case-variant,
 * `#GV=`, bare `#r:`, or multi-param `#foo=1&gv=r:...` forms) from `#gv=` URL hashes when a
 * private robot session is active, failing closed on malformed percent-encoding (REQ-PG-TELEOP-005, REQ-PG-UX-004).
 */
export function stripPrivateRobotFromGlobeHash(
  rawHash: string,
  privateRobotActive: boolean,
  _robotCoords?: { readonly lat: number; readonly lon: number },
): string {
  if (typeof rawHash !== "string") {
    return "";
  }
  const trimmed = rawHash.trim();
  if (!trimmed) {
    return "";
  }
  const decoded = safeDecodePercentIterative(trimmed);
  if (decoded === null) {
    return privateRobotActive ? "" : trimmed;
  }

  let startIdx = 0;
  while (startIdx < decoded.length && decoded.charCodeAt(startIdx) === 35) {
    startIdx += 1;
  }
  let body = startIdx > 0 ? decoded.slice(startIdx) : decoded;
  if (/^gv=/i.test(body)) {
    body = body.slice(3);
  }
  if (!body) {
    return "";
  }

  const kept: string[] = [];
  for (const rawToken of body.split(/[;&]+/)) {
    let token = rawToken.trim();
    if (!token) {
      continue;
    }
    if (/^gv=/i.test(token)) {
      token = token.slice(3).trim();
      if (!token) {
        continue;
      }
    }
    if (privateRobotActive && PRIVATE_ROBOT_TOKEN_RE.test(token)) {
      continue;
    }
    kept.push(token);
  }

  return kept.length > 0 ? `#gv=${kept.join(";")}` : "";
}

/**
 * Computes outbound public map tile / API URLs strictly from the public sandbox origin while
 * Private Local-Frame Mode is active, ensuring differential non-interference across private GPS values.
 */
export function collectOutboundPublicUrlsForTeleop(
  _privateCoords: { readonly lat: number; readonly lon: number },
  sandboxOrigin: { readonly lat: number; readonly lon: number },
  privateLocalFrameMode: boolean,
): readonly string[] {
  const safeOriginLat = normalizeLat(sandboxOrigin.lat, 0);
  const safeOriginLon = normalizeLon(sandboxOrigin.lon, 0);
  const anchorLat = privateLocalFrameMode !== false ? safeOriginLat : normalizeLat(_privateCoords.lat, safeOriginLat);
  const anchorLon = privateLocalFrameMode !== false ? safeOriginLon : normalizeLon(_privateCoords.lon, safeOriginLon);
  const zoom = 12;
  const n = 2 ** zoom;
  const clampedLat = Math.max(-85.0511, Math.min(85.0511, anchorLat));
  const latRad = (clampedLat * Math.PI) / 180;
  const tileX = Math.max(0, Math.min(n - 1, Math.floor(((anchorLon + 180) / 360) * n)));
  const tileY = Math.max(
    0,
    Math.min(n - 1, Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n)),
  );
  return [
    `https://tiles.openfreemap.org/planet/${zoom}/${tileX}/${tileY}.pbf`,
    `/api/globe/spatial?lat=${anchorLat.toFixed(4)}&lon=${anchorLon.toFixed(4)}`,
  ];
}
