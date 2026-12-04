const NAMED_XML_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
};

const XML_ENTITY_RE = /&(?:#x([0-9a-fA-F]{1,6})|#([0-9]{1,7})|(amp|lt|gt|quot|apos|nbsp));/g;
const MAX_ORBIT_TRACK_POINTS = 720;
const DEFAULT_ORBIT_PERIOD_MINUTES = 92;

function decodeNumericCodePoint(codePoint: number, original: string): string {
  if (
    !Number.isInteger(codePoint) ||
    codePoint <= 0 ||
    codePoint > 0x10ffff ||
    (codePoint >= 0xd800 && codePoint <= 0xdfff)
  ) {
    return original;
  }
  return String.fromCodePoint(codePoint);
}

/**
 * Decodes XML/HTML entities in a single pass so nested encodings such as
 * "&amp;lt;script&amp;gt;" decode once to "&lt;script&gt;" with zero double-unescaping (REQ-PG-FEEDS-008).
 */
export function decodeXmlEntitiesSinglePass(xmlPayload: string): string {
  return xmlPayload.replace(XML_ENTITY_RE, (match, hex: string | undefined, dec: string | undefined, named: string | undefined) => {
    if (named !== undefined) {
      return NAMED_XML_ENTITIES[named] ?? match;
    }
    if (hex !== undefined) {
      return decodeNumericCodePoint(Number.parseInt(hex, 16), match);
    }
    if (dec !== undefined) {
      return decodeNumericCodePoint(Number.parseInt(dec, 10), match);
    }
    return match;
  });
}

function normalizeZero(n: number): number {
  return Object.is(n, -0) ? 0 : n;
}

function wrapLon(lon: number): number {
  if (!Number.isFinite(lon)) {
    return 0;
  }
  const wrapped = ((((lon + 180) % 360) + 360) % 360) - 180;
  return normalizeZero(wrapped);
}

/**
 * Propagates a bounded orbital ground track, returning immediately with [] when
 * stepMinutes <= 0 or non-finite to eliminate infinite-loop hangs (REQ-PG-FEEDS-008).
 */
export function propagateOrbitTrack(
  stepMinutes: number,
  durationMinutes = DEFAULT_ORBIT_PERIOD_MINUTES,
  inclinationDeg = 51.6,
): readonly { readonly lat: number; readonly lon: number }[] {
  if (!Number.isFinite(stepMinutes) || stepMinutes <= 0) {
    return [];
  }
  if (!Number.isFinite(durationMinutes) || durationMinutes <= 0) {
    return [];
  }
  const safeInclination = Number.isFinite(inclinationDeg) ? Math.max(-90, Math.min(90, inclinationDeg)) : 51.6;
  const maxSteps = Math.min(MAX_ORBIT_TRACK_POINTS, Math.floor(durationMinutes / stepMinutes) + 1);
  const points: { readonly lat: number; readonly lon: number }[] = [];

  const stepPhaseMod = stepMinutes % DEFAULT_ORBIT_PERIOD_MINUTES;
  const stepEarthMod = stepMinutes % 1440;

  for (let i = 0; i < maxSteps; i += 1) {
    const phaseMin = (i * stepPhaseMod) % DEFAULT_ORBIT_PERIOD_MINUTES;
    const phaseRad = (2 * Math.PI * phaseMin) / DEFAULT_ORBIT_PERIOD_MINUTES;
    const rawLat = safeInclination * Math.sin(phaseRad);
    const orbitDeg = (phaseMin / DEFAULT_ORBIT_PERIOD_MINUTES) * 360;
    const earthRotDeg = ((i * stepEarthMod) % 1440) * 0.25;
    const lat = normalizeZero(Number(rawLat.toFixed(6)));
    const lon = normalizeZero(Number(wrapLon(orbitDeg - earthRotDeg).toFixed(6)));
    points.push({ lat, lon });
  }

  return points;
}

export function decodeXmlSinglePassAndPropagateOrbit(
  xmlPayload: string,
  stepMinutes: number,
): { readonly decodedText: string; readonly trackPoints: readonly { readonly lat: number; readonly lon: number }[] } {
  return {
    decodedText: decodeXmlEntitiesSinglePass(xmlPayload),
    trackPoints: propagateOrbitTrack(stepMinutes),
  };
}
