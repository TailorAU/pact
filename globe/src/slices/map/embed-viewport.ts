import type {
  EmbedInboundMessage,
  EmbedMessageEventLike,
  EmbedOriginPolicy,
  EmbedOutboundMessage,
} from "../../ports/embed-bridge.js";

const LAYER_ID_RE = /^[a-z][a-z0-9_-]{1,63}$/;
const FORBIDDEN_ORIGIN_CHARS_RE = /[\u0000-\u001f\u007f\s;,*'\\]/;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;
const DNS_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const IPV4_RE = /^\d+\.\d+\.\d+\.\d+$/;
const IPV6_BRACKETED_RE = /^\[[0-9a-f:]+\]$/;
const FORBIDDEN_ENTITY_IDS = new Set(["__proto__", "constructor", "prototype"]);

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

function isStrictLoopbackHost(host: string): boolean {
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
}

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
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
  if (!rest || rest.includes("/") || rest.includes("?") || rest.includes("#") || rest.includes("@")) {
    return null;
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
    if (!isValidCanonicalHostname(host)) {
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

function parseInboundEmbedMessage(data: unknown): EmbedInboundMessage | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return null;
  }
  const proto = Object.getPrototypeOf(data);
  if (proto !== Object.prototype && proto !== null) {
    return null;
  }
  const obj = data as Record<string, unknown>;
  if (!Object.hasOwn(obj, "type")) {
    return null;
  }
  const ownKeys = Reflect.ownKeys(obj);
  if (ownKeys.some((k) => typeof k !== "string")) {
    return null;
  }
  const keys = ownKeys as string[];
  const type = obj["type"];

  if (type === "flyTo") {
    const allowedKeys = new Set(["type", "lon", "lat", "zoom", "pitch", "bearing"]);
    if (
      keys.some((k) => !allowedKeys.has(k)) ||
      !Object.hasOwn(obj, "lon") ||
      !Object.hasOwn(obj, "lat") ||
      !Object.hasOwn(obj, "zoom")
    ) {
      return null;
    }
    const lon = obj["lon"];
    const lat = obj["lat"];
    const zoom = obj["zoom"];
    const hasPitch = Object.hasOwn(obj, "pitch");
    const hasBearing = Object.hasOwn(obj, "bearing");
    const pitch = hasPitch ? obj["pitch"] : undefined;
    const bearing = hasBearing ? obj["bearing"] : undefined;
    if (
      typeof lon !== "number" ||
      !Number.isFinite(lon) ||
      lon < -180 ||
      lon > 180 ||
      typeof lat !== "number" ||
      !Number.isFinite(lat) ||
      lat < -90 ||
      lat > 90 ||
      typeof zoom !== "number" ||
      !Number.isFinite(zoom) ||
      zoom < 0 ||
      zoom > 18
    ) {
      return null;
    }
    if (hasPitch && (typeof pitch !== "number" || !Number.isFinite(pitch) || pitch < 0 || pitch > 85)) {
      return null;
    }
    if (hasBearing && (typeof bearing !== "number" || !Number.isFinite(bearing) || bearing < -180 || bearing > 360)) {
      return null;
    }
    return {
      type: "flyTo",
      lon: normalizeZero(lon),
      lat: normalizeZero(lat),
      zoom: normalizeZero(zoom),
      ...(hasPitch && typeof pitch === "number" ? { pitch: normalizeZero(pitch) } : {}),
      ...(hasBearing && typeof bearing === "number" ? { bearing: normalizeZero(bearing) } : {}),
    };
  }

  if (type === "selectEntity") {
    if (keys.length !== 2 || !keys.includes("type") || !Object.hasOwn(obj, "entityId")) {
      return null;
    }
    const entityId = obj["entityId"];
    if (
      typeof entityId !== "string" ||
      entityId.length < 1 ||
      entityId.length > 256 ||
      entityId !== entityId.trim() ||
      CONTROL_CHARS_RE.test(entityId) ||
      FORBIDDEN_ENTITY_IDS.has(entityId)
    ) {
      return null;
    }
    return { type: "selectEntity", entityId };
  }

  if (type === "setLayers") {
    if (keys.length !== 2 || !keys.includes("type") || !Object.hasOwn(obj, "layers")) {
      return null;
    }
    const layers = obj["layers"];
    if (!Array.isArray(layers) || layers.length > 32) {
      return null;
    }
    const seen = new Set<string>();
    const validated: string[] = [];
    for (const item of layers) {
      if (typeof item !== "string" || !LAYER_ID_RE.test(item) || seen.has(item)) {
        return null;
      }
      seen.add(item);
      validated.push(item);
    }
    return { type: "setLayers", layers: validated };
  }

  return null;
}

/**
 * Strict read-only /globe/embed postMessage gate (REQ-PG-MAP-005):
 * - Enforces event.source === expectedParent (window.parent object) and exact serialized allow-listed event.origin.
 * - Schema-validates inbound flyTo, selectEntity, and setLayers commands (rejecting outbound/unknown shapes).
 * - Targets outbound messages strictly to the verified parent origin (never '*').
 * - Performs zero cookie, storage, or teleop access (opaque sandbox compatible).
 */
export function handleEmbedPostMessage(
  event: EmbedMessageEventLike,
  expectedParent: unknown,
  policy: EmbedOriginPolicy,
): {
  readonly accepted: boolean;
  readonly command?: EmbedInboundMessage;
  readonly outbound?: { readonly targetOrigin: string; readonly payload: EmbedOutboundMessage };
} {
  if (typeof expectedParent !== "object" || expectedParent === null || event.source !== expectedParent) {
    return { accepted: false };
  }

  const verifiedOrigin = parseStrictOrigin(event.origin, true);
  if (!verifiedOrigin) {
    return { accepted: false };
  }

  const allowedSet = new Set(
    policy.allowedParentOrigins
      .map((origin) => parseStrictOrigin(origin, false))
      .filter((origin): origin is string => origin !== null),
  );
  if (!allowedSet.has(verifiedOrigin)) {
    return { accepted: false };
  }

  const command = parseInboundEmbedMessage(event.data);
  if (!command) {
    return { accepted: false };
  }

  const outboundPayload: EmbedOutboundMessage =
    command.type === "selectEntity"
      ? { type: "entitySelected", entityId: command.entityId }
      : { type: "ready", version: "1.0" };

  return {
    accepted: true,
    command,
    outbound: {
      targetOrigin: verifiedOrigin,
      payload: outboundPayload,
    },
  };
}
