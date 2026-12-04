import type {
  CitationResponse,
  IPactClient,
  PublicTruthItem,
  PublicTruthQuery,
  PublicTruthResponse,
} from "../../ports/pact-client.js";
import { sha256JcsDigest } from "./jcs.js";
import { verifySeamManifestEndpoint } from "./seam-verifier.js";

type PublicTruthSeed = Omit<PublicTruthItem, "prev_hash" | "content_digest">;

const CANONICAL_PUBLIC_TRUTH_SEEDS: readonly PublicTruthSeed[] = [
  {
    id: "au-constitution-1901",
    kind: "legislation",
    title: "Commonwealth of Australia Constitution Act 1900 (in force 1901)",
    jurisdiction: "AU",
    epistemic_tier: "institutional",
    consensus_state: "verified",
    effective_at: "1901-01-01",
    z_depth: 0,
    authority_hq: { body: "Parliament of Australia", city: "Canberra", lon: 149.1244, lat: -35.3082 },
    depends_on: [],
    source_url: "https://www.legislation.gov.au/C2004Q00685/latest/text",
  },
  {
    id: "un-outer-space-treaty-1967",
    kind: "compact",
    title: "Treaty on Principles Governing the Activities of States in Outer Space",
    jurisdiction: "INTL",
    epistemic_tier: "institutional",
    consensus_state: "verified",
    effective_at: "1967-10-10",
    z_depth: 0,
    authority_hq: { body: "UN", city: "New York", lon: -73.968, lat: 40.7489 },
    depends_on: [],
    source_url: "https://www.unoosa.org/oosa/en/ourwork/spacelaw/treaties/introouterspacetreaty.html",
  },
  {
    id: "const-speed-of-light-1983",
    kind: "axiom",
    title: "Exact Speed of Light in Vacuum (c = 299,792,458 m/s, 17th CGPM)",
    jurisdiction: "UNIV",
    epistemic_tier: "empirical",
    consensus_state: "verified",
    effective_at: "1983-10-21",
    z_depth: 0,
    authority_hq: null,
    depends_on: [],
    source_url: "https://www.bipm.org/en/committees/cg/cgpm/17-1983/resolution-1",
  },
  {
    id: "au-privacy-act-1988",
    kind: "legislation",
    title: "Privacy Act 1988 (Cth)",
    jurisdiction: "AU",
    epistemic_tier: "institutional",
    consensus_state: "verified",
    effective_at: "1988-12-14",
    z_depth: 1,
    authority_hq: { body: "Parliament of Australia", city: "Canberra", lon: 149.1244, lat: -35.3082 },
    depends_on: ["au-constitution-1901"],
    source_url: "https://www.legislation.gov.au/C2004A03712/latest/text",
  },
  {
    id: "who-ihr-2005",
    kind: "compact",
    title: "WHO International Health Regulations (2005)",
    jurisdiction: "INTL",
    epistemic_tier: "institutional",
    consensus_state: "verified",
    effective_at: "2007-06-15",
    z_depth: 0,
    authority_hq: { body: "WHO", city: "Geneva", lon: 6.1342, lat: 46.2328 },
    depends_on: [],
    source_url: "https://www.who.int/health-topics/international-health-regulations",
  },
  {
    id: "bipm-si-brochure-9",
    kind: "standard",
    title: "BIPM SI Brochure 9th Edition (Redefinition of SI Base Units)",
    jurisdiction: "INTL",
    epistemic_tier: "institutional",
    consensus_state: "verified",
    effective_at: "2019-05-20",
    z_depth: 1,
    authority_hq: { body: "BIPM", city: "Sevres", lon: 2.2206, lat: 48.8294 },
    depends_on: ["const-speed-of-light-1983"],
    source_url: "https://www.bipm.org/en/publications/si-brochure",
  },
  {
    id: "rfc-8785-jcs",
    kind: "standard",
    title: "RFC 8785 JSON Canonicalization Scheme (JCS)",
    jurisdiction: "INTL",
    epistemic_tier: "convention",
    consensus_state: "verified",
    effective_at: "2020-06-01",
    z_depth: 0,
    authority_hq: { body: "IETF", city: "Fremont", lon: -121.9886, lat: 37.5485 },
    depends_on: [],
    source_url: "https://www.rfc-editor.org/rfc/rfc8785",
  },
  {
    id: "au-ner-clause-3-9-3",
    kind: "legislation",
    title: "National Electricity Rules Clause 3.9.3 (Intervention Pricing)",
    jurisdiction: "AU",
    epistemic_tier: "policy",
    consensus_state: "verified",
    effective_at: "2021-10-01",
    z_depth: 1,
    authority_hq: { body: "AEMC", city: "Sydney", lon: 151.2093, lat: -33.8688 },
    depends_on: ["au-constitution-1901"],
    source_url: "https://energy-rules.aemc.gov.au/ner",
  },
  {
    id: "iso-27001-2022",
    kind: "standard",
    title: "ISO/IEC 27001:2022 Information Security Management Systems",
    jurisdiction: "INTL",
    epistemic_tier: "convention",
    consensus_state: "verified",
    effective_at: "2022-10-25",
    z_depth: 0,
    authority_hq: { body: "ISO", city: "Geneva", lon: 6.134, lat: 46.218 },
    depends_on: [],
    source_url: "https://www.iso.org/standard/27001",
  },
  {
    id: "pact-v2-3-protocol-spec",
    kind: "standard",
    title: "PACT v2.3 Open Governance & Human Authorization Specification",
    jurisdiction: "INTL",
    epistemic_tier: "convention",
    consensus_state: "verified",
    effective_at: "2026-11-01",
    z_depth: 1,
    authority_hq: { body: "PACT", city: "Canberra", lon: 149.13, lat: -35.2809 },
    depends_on: ["rfc-8785-jcs"],
    source_url: "https://github.com/TailorAU/pact",
  },
];

function deepFreezeTruthItem(item: PublicTruthItem): PublicTruthItem {
  if (item.authority_hq) {
    Object.freeze(item.authority_hq);
  }
  if (item.depends_on) {
    Object.freeze(item.depends_on);
  }
  return Object.freeze(item);
}

function buildCanonicalLedger(seeds: readonly PublicTruthSeed[]): {
  readonly items: readonly PublicTruthItem[];
  readonly byId: ReadonlyMap<string, PublicTruthItem>;
} {
  const ordered = [...seeds].sort((a, b) =>
    a.effective_at < b.effective_at
      ? -1
      : a.effective_at > b.effective_at
        ? 1
        : a.id < b.id
          ? -1
          : a.id > b.id
            ? 1
            : 0,
  );
  const items: PublicTruthItem[] = [];
  const byId = new Map<string, PublicTruthItem>();
  let prevHash: string | null = null;

  for (const seed of ordered) {
    const hashableBody = {
      ...seed,
      authority_hq: seed.authority_hq ? { ...seed.authority_hq } : null,
      depends_on: seed.depends_on ? [...seed.depends_on] : [],
      prev_hash: prevHash,
    };
    const contentDigest = sha256JcsDigest(hashableBody);
    const record: PublicTruthItem = deepFreezeTruthItem({
      ...hashableBody,
      content_digest: contentDigest,
    });
    items.push(record);
    byId.set(record.id, record);
    prevHash = contentDigest;
  }

  return { items: Object.freeze(items), byId };
}

const CANONICAL_LEDGER = buildCanonicalLedger(CANONICAL_PUBLIC_TRUTH_SEEDS);
const STRICT_DATE_OR_DATETIME_RE =
  /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])(?:T([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.(\d{1,9}))?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d))?$/;
const CANONICAL_CURSOR_RE = /^cur_[A-Za-z0-9_-]{1,124}$/;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;
const MAX_SAFE_DATE_MS = 8_640_000_000_000_000;
const MAX_CURSOR_OFFSET = 1_000_000;

export function parseStrictTruthTimestampMs(raw: string): number | null {
  const m = STRICT_DATE_OR_DATETIME_RE.exec(raw);
  if (!m) {
    return null;
  }
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const check = new Date(0);
  check.setUTCFullYear(year, month - 1, day);
  check.setUTCHours(0, 0, 0, 0);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    return null;
  }
  const parsed = m[4] === undefined ? check.getTime() : Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

export function encodeTruthCursor(offset: number): string {
  return `cur_${Buffer.from(JSON.stringify({ o: offset }), "utf8").toString("base64url")}`;
}

export function decodeTruthCursor(cursor: string): number | null {
  if (typeof cursor !== "string" || !CANONICAL_CURSOR_RE.test(cursor)) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor.slice(4), "base64url").toString("utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    const keys = Object.keys(parsed);
    const offset = (parsed as Record<string, unknown>)["o"];
    if (
      keys.length !== 1 ||
      keys[0] !== "o" ||
      typeof offset !== "number" ||
      !Number.isSafeInteger(offset) ||
      Object.is(offset, -0) ||
      offset < 0 ||
      offset > MAX_CURSOR_OFFSET
    ) {
      return null;
    }
    if (encodeTruthCursor(offset) !== cursor) {
      return null;
    }
    return offset;
  } catch {
    return null;
  }
}

export const PUBLIC_TRUTH_KINDS: ReadonlySet<PublicTruthItem["kind"]> = new Set([
  "legislation",
  "standard",
  "claim",
  "axiom",
  "compact",
  "reference",
]);

/**
 * Resolves GET /api/v1/pact/truth queries with deterministic ordering, jurisdiction/kind/asOf
 * filtering, and strict cursor/limit <= 100 pagination (REQ-PG-PACT-001).
 */
export async function queryPublicTruthEndpoint(query: PublicTruthQuery = {}): Promise<PublicTruthResponse> {
  const jurisdictionFilter = query.jurisdiction?.trim().toUpperCase() || null;
  let kindFilter: PublicTruthItem["kind"] | null = null;
  if (query.kind !== undefined) {
    if (!PUBLIC_TRUTH_KINDS.has(query.kind)) {
      throw new RangeError("Unsupported truth kind");
    }
    kindFilter = query.kind;
  }
  let asOfMs: number | null = null;
  if (query.asOf !== undefined) {
    asOfMs = parseStrictTruthTimestampMs(query.asOf.trim());
    if (asOfMs === null) {
      throw new RangeError("Invalid asOf timestamp");
    }
  }

  let limit = 20;
  if (query.limit !== undefined) {
    if (!Number.isInteger(query.limit) || query.limit < 1 || query.limit > 100) {
      throw new RangeError("limit must be an integer between 1 and 100");
    }
    limit = query.limit;
  }

  let offset = 0;
  if (query.cursor !== undefined) {
    const decoded = decodeTruthCursor(query.cursor);
    if (decoded === null) {
      throw new RangeError("Invalid pagination cursor");
    }
    offset = decoded;
  }

  const filtered = CANONICAL_LEDGER.items.filter((item) => {
    if (jurisdictionFilter && item.jurisdiction.toUpperCase() !== jurisdictionFilter) {
      return false;
    }
    if (kindFilter && item.kind !== kindFilter) {
      return false;
    }
    if (asOfMs !== null) {
      const itemMs = parseStrictTruthTimestampMs(item.effective_at);
      if (itemMs === null || itemMs > asOfMs) {
        return false;
      }
    }
    return true;
  });

  const pageItems = filtered.slice(offset, offset + limit);
  const nextOffset = offset + pageItems.length;
  const nextCursor = nextOffset < filtered.length ? encodeTruthCursor(nextOffset) : null;

  return {
    items: pageItems,
    nextCursor,
    total: filtered.length,
  };
}

/**
 * Resolves GET /api/v1/pact/citations/:id returning canonical metadata, authority headquarters,
 * effective timestamp T, prev_hash, and RFC 8785 SHA-256 content_digest, or null when unknown
 * (REQ-PG-PACT-001).
 */
export async function getPublicCitationEndpoint(
  citationId: string,
  nowMs: number = Date.now(),
): Promise<CitationResponse | null> {
  if (
    typeof citationId !== "string" ||
    citationId.length === 0 ||
    citationId.length > 256 ||
    citationId !== citationId.trim() ||
    citationId.includes("/") ||
    citationId.includes("\\") ||
    citationId === "." ||
    citationId === ".." ||
    CONTROL_CHARS_RE.test(citationId)
  ) {
    return null;
  }
  const found = CANONICAL_LEDGER.byId.get(citationId);
  if (!found) {
    return null;
  }
  const safeNow =
    Number.isFinite(nowMs) && Math.abs(nowMs) <= MAX_SAFE_DATE_MS ? nowMs : Date.now();
  return {
    citation: found,
    retrieved_at: new Date(safeNow).toISOString(),
  };
}

export function createLocalPactClient(): IPactClient {
  return {
    queryTruth: (query) => queryPublicTruthEndpoint(query),
    getCitation: (id) => getPublicCitationEndpoint(id),
    verifySeam: (manifest) => verifySeamManifestEndpoint(manifest),
  };
}
