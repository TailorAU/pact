const MAX_HASH_LENGTH = 4096;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;
const ICAO_HEX_RE = /^[0-9a-f]{6}$/i;
const STRICT_UTC_DATE_RE = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const VALID_MODES = new Set(["epistemic", "telemetry", "hybrid"]);
const VALID_BODIES = new Set<CelestialBodyId>(["system", "earth", "moon", "mars"]);
const VALID_JURISDICTION_RE = /^(?:UNIVERSAL|[A-Z]{2,4}(?:-[A-Z0-9]{1,8})?)$/;

export type CelestialBodyId = "system" | "earth" | "moon" | "mars";
const VALID_LAYER_TOKEN_RE = /^[a-z][a-z0-9-]{0,23}$/;
const VALID_TIME_PRESET_RE = /^(?:now|past|ahead|\d{4}-\d{2}-\d{2})$/;
const PRIVATE_ROBOT_KEY_RE = /^(?:r|robot)$/i;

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
 * Formats a Date strictly in UTC (`YYYY-MM-DD`) with zero local-midnight drift.
 */
export function formatUtcImageryDate(date: Date): string | null {
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) {
    return null;
  }
  const year = date.getUTCFullYear();
  if (year < 1 || year > 9999) {
    return null;
  }
  const yyyy = String(year).padStart(4, "0");
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(date.getUTCDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * Validates and formats a YYYY-MM-DD imagery date strictly in UTC with zero local-midnight drift
 * and full proleptic-Gregorian calendar validation (rejecting e.g. 2026-02-30 or year 0000).
 */
export function parseStrictUtcImageryDate(raw: string): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const m = STRICT_UTC_DATE_RE.exec(raw);
  if (!m) {
    return null;
  }
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (year < 1 || year > 9999) {
    return null;
  }
  const check = new Date(0);
  check.setUTCFullYear(year, month - 1, day);
  check.setUTCHours(0, 0, 0, 0);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    return null;
  }
  return formatUtcImageryDate(check);
}

export interface ParsedGlobeHashState {
  readonly validFlightIcao: string | null;
  readonly utcImageryDate: string | null;
  readonly mode: string | null;
  readonly jurisdiction: string | null;
  readonly layers: readonly string[];
  readonly timeHorizon: string | null;
  readonly body?: CelestialBodyId | null;
}

export interface GlobeHashState extends ParsedGlobeHashState {
  readonly serializedHash: string;
}

const EMPTY_PARSED: ParsedGlobeHashState = {
  validFlightIcao: null,
  utcImageryDate: null,
  mode: null,
  jurisdiction: null,
  layers: [],
  timeHorizon: null,
  body: null,
};

/**
 * Parses a `#gv=...` URL hash strictly against allow-listed public parameters (REQ-PG-UX-004, DEF-PG-02):
 * - Rejects malformed flight ICAO targets (strict 6-digit hex `^[0-9a-f]{6}$`).
 * - Validates `gd` imagery dates strictly in UTC (`YYYY-MM-DD`).
 * - Preserves explicit default parameters (e.g. `m:epistemic`) without overwriting them.
 * - Drops all private robot keys (`r:`, `robot:`) and all unknown/non-allow-listed keys.
 * - Fails closed on oversized input, control characters, or malformed/triple percent-encoding.
 */
export function parseGlobeHash(rawHash: string): ParsedGlobeHashState {
  if (typeof rawHash !== "string" || rawHash.length > MAX_HASH_LENGTH) {
    return EMPTY_PARSED;
  }
  const trimmed = rawHash.trim();
  if (!trimmed) {
    return EMPTY_PARSED;
  }
  const decoded = safeDecodePercentIterative(trimmed);
  if (decoded === null || decoded.length > MAX_HASH_LENGTH || CONTROL_CHARS_RE.test(decoded)) {
    return EMPTY_PARSED;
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
    return EMPTY_PARSED;
  }

  let validFlightIcao: string | null = null;
  let utcImageryDate: string | null = null;
  let mode: string | null = null;
  let jurisdiction: string | null = null;
  let timeHorizon: string | null = null;
  let bodyId: CelestialBodyId | null = null;
  const layerSet = new Set<string>();

  for (const rawPart of body.split(/[;&]+/)) {
    let part = rawPart.trim();
    if (!part) {
      continue;
    }
    if (/^gv=/i.test(part)) {
      part = part.slice(3).trim();
      if (!part) {
        continue;
      }
    }
    const colonIdx = part.indexOf(":");
    if (colonIdx <= 0) {
      continue;
    }
    const key = part.slice(0, colonIdx).trim().toLowerCase();
    const val = part.slice(colonIdx + 1).trim();
    if (!key || !val) {
      continue;
    }

    if (PRIVATE_ROBOT_KEY_RE.test(key)) {
      // Never hydrate private robot coordinates into public shareable URL state.
      continue;
    }

    if (key === "f") {
      if (ICAO_HEX_RE.test(val)) {
        validFlightIcao = val.toLowerCase();
      }
      continue;
    }

    if (key === "gd") {
      const parsedDate = parseStrictUtcImageryDate(val);
      if (parsedDate !== null) {
        utcImageryDate = parsedDate;
      }
      continue;
    }

    if (key === "m") {
      const lowerMode = val.toLowerCase();
      if (VALID_MODES.has(lowerMode)) {
        mode = lowerMode;
      }
      continue;
    }

    if (key === "b") {
      const lowerBody = val.toLowerCase() as CelestialBodyId;
      if (VALID_BODIES.has(lowerBody)) {
        bodyId = lowerBody;
      }
      continue;
    }

    if (key === "q") {
      const upperJurisdiction = val.toUpperCase();
      if (VALID_JURISDICTION_RE.test(upperJurisdiction)) {
        jurisdiction = upperJurisdiction;
      }
      continue;
    }

    if (key === "l") {
      for (const token of val.split(",")) {
        const clean = token.trim().toLowerCase();
        if (VALID_LAYER_TOKEN_RE.test(clean) && layerSet.size < 16) {
          layerSet.add(clean);
        }
      }
      continue;
    }

    if (key === "t") {
      const lowerT = val.toLowerCase();
      if (VALID_TIME_PRESET_RE.test(lowerT)) {
        if (lowerT === "now" || lowerT === "past" || lowerT === "ahead") {
          timeHorizon = lowerT;
        } else {
          const validDate = parseStrictUtcImageryDate(lowerT);
          if (validDate !== null) {
            timeHorizon = validDate;
          }
        }
      }
    }
  }

  return {
    validFlightIcao,
    utcImageryDate,
    mode,
    jurisdiction,
    layers: [...layerSet].sort(),
    timeHorizon,
    body: bodyId,
  };
}

/**
 * Serializes validated public Globe hash state into canonical `#gv=...` format.
 * Consistently normalizes case across all public tokens and emits zero private robot coordinates.
 */
export function serializeGlobeHash(state: ParsedGlobeHashState): string {
  const outTokens: string[] = [];
  if (typeof state.mode === "string") {
    const lowerMode = state.mode.trim().toLowerCase();
    if (VALID_MODES.has(lowerMode)) {
      outTokens.push(`m:${lowerMode}`);
    }
  }
  if (typeof state.validFlightIcao === "string") {
    const trimmedIcao = state.validFlightIcao.trim();
    if (ICAO_HEX_RE.test(trimmedIcao)) {
      outTokens.push(`f:${trimmedIcao.toLowerCase()}`);
    }
  }
  if (typeof state.utcImageryDate === "string") {
    const validGd = parseStrictUtcImageryDate(state.utcImageryDate.trim());
    if (validGd !== null) {
      outTokens.push(`gd:${validGd}`);
    }
  }
  if (typeof state.jurisdiction === "string") {
    const upperJurisdiction = state.jurisdiction.trim().toUpperCase();
    if (VALID_JURISDICTION_RE.test(upperJurisdiction)) {
      outTokens.push(`q:${upperJurisdiction}`);
    }
  }
  if (Array.isArray(state.layers) && state.layers.length > 0) {
    const cleanLayers = [
      ...new Set(
        state.layers
          .filter((l): l is string => typeof l === "string")
          .map((l) => l.trim().toLowerCase())
          .filter((l) => VALID_LAYER_TOKEN_RE.test(l)),
      ),
    ]
      .sort()
      .slice(0, 16);
    if (cleanLayers.length > 0) {
      outTokens.push(`l:${cleanLayers.join(",")}`);
    }
  }
  if (typeof state.timeHorizon === "string") {
    const lowerT = state.timeHorizon.trim().toLowerCase();
    if (lowerT === "now" || lowerT === "past" || lowerT === "ahead") {
      outTokens.push(`t:${lowerT}`);
    } else {
      const validT = parseStrictUtcImageryDate(lowerT);
      if (validT !== null) {
        outTokens.push(`t:${validT}`);
      }
    }
  }
  if (typeof state.body === "string") {
    const lowerBody = state.body.trim().toLowerCase() as CelestialBodyId;
    if (VALID_BODIES.has(lowerBody)) {
      outTokens.push(`b:${lowerBody}`);
    }
  }
  return outTokens.length > 0 ? `#gv=${outTokens.join(";")}` : "";
}

/**
 * Parses and re-serializes `#gv=...` URL hash state in one atomic sanitized step (REQ-PG-UX-004, DEF-PG-02).
 * Private robot coordinates are unconditionally excluded from serialized public hashes.
 */
export function parseAndSerializeGlobeHash(
  rawHash: string,
  _privateRobotActive: boolean,
): GlobeHashState {
  const parsed = parseGlobeHash(rawHash);
  return {
    ...parsed,
    serializedHash: serializeGlobeHash(parsed),
  };
}
