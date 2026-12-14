import type { EpistemicRecordInput, ProjectedNode4D } from "../ports/epistemic-graph.js";
import { projectEpistemicGraph4D } from "../slices/graph/index.js";
import {
  getStandardsPhysicsBindingsForGraphNode,
  type StandardPhysicsBinding,
} from "../slices/physics/index.js";
import { validateExternalEntityUrl } from "../slices/security/index.js";

export interface ReferenceEpistemicMeta {
  readonly id: string;
  readonly title: string;
  readonly kind: EpistemicRecordInput["kind"];
  readonly summary: string;
  readonly sourceUrl: string | null;
  readonly effectiveAt: string;
  readonly dependsOn: readonly string[];
  readonly leanProofIds?: readonly string[];
  readonly standardsPhysicsBindings?: readonly StandardPhysicsBinding[];
}

export interface EnrichedGraphEdge {
  readonly from: string;
  readonly to: string;
  readonly dashed: boolean;
}

interface ReferenceSeedEntry {
  readonly record: EpistemicRecordInput;
  readonly summary: string;
  readonly sourceUrl: string;
  readonly leanProofIds?: readonly string[];
}

const REFERENCE_SEEDS: readonly ReferenceSeedEntry[] = [
  {
    record: {
      id: "urn:pact:axiom:thermodynamics-second-law",
      kind: "axiom",
      title: "Second Law of Thermodynamics (Physical Conservation Axiom)",
      jurisdiction: "UNIVERSAL",
      epistemicTier: "empirical",
      consensusState: "verified",
      effectiveAt: "1850-01-01T00:00:00Z",
      dependsOn: [],
      isStaticFixture: true,
    },
    summary: "Universal physical invariant governing entropy and energy conversion across all jurisdictions.",
    sourceUrl: "https://www.bipm.org/en/measurement-units",
    leanProofIds: [
      "lean4:orbital:central_force_conserves_angMom",
      "lean4:orbital:vis_viva_bound_energy",
      "lean4:orbital:ellipse_radius_bounds",
      "lean4:orbital:certified_j2000_planetary_envelopes",
      "lean4:frames:subsolar_unique_closest_point",
      "lean4:frames:earth_obliquity_sidereal_in_SO3",
    ],
  },
  {
    record: {
      id: "urn:pact:axiom:conservation-of-authority",
      kind: "axiom",
      title: "PACT Universal Axiom — Human Authority Preserved",
      jurisdiction: "UNIVERSAL",
      epistemicTier: "convention",
      consensusState: "verified",
      effectiveAt: "2026-01-01T00:00:00Z",
      dependsOn: [],
      isStaticFixture: true,
    },
    summary: "Autonomous agents sense, analyze, and draft under explicit human authority; never silently lock or expand mandates.",
    sourceUrl: "https://pact-spec.dev/",
    leanProofIds: [
      "lean4:causality:rtt_causal_lower_bound",
      "lean4:causality:earth_local_teleop_feasible",
      "lean4:causality:lunar_deadman_impossible",
      "lean4:causality:mars_autonomy_mandatory",
      "lean4:causality:outer_planets_deep_space_mandatory",
      "lean4:causality:voyager1_interstellar_delay",
      "lean4:causality:pact_autonomy_tier_classification",
    ],
  },
  {
    record: {
      id: "urn:pact:axiom:non-repudiation-jcs",
      kind: "axiom",
      title: "PACT Universal Axiom — Deterministic Canonical Digest",
      jurisdiction: "UNIVERSAL",
      epistemicTier: "convention",
      consensusState: "verified",
      effectiveAt: "2026-01-01T00:00:00Z",
      dependsOn: [],
      isStaticFixture: true,
    },
    summary: "Every cross-Loom Fabric-to-Fabric Seam proof hashes deterministically over RFC 8785 canonical JSON.",
    sourceUrl: "https://www.rfc-editor.org/rfc/rfc8785",
  },
  {
    record: {
      id: "urn:pact:compact:metre-convention-1875",
      kind: "compact",
      title: "Metre Convention (Multilateral Metrology Compact)",
      jurisdiction: "INTL",
      epistemicTier: "institutional",
      consensusState: "verified",
      effectiveAt: "1875-05-20T00:00:00Z",
      dependsOn: ["urn:pact:axiom:thermodynamics-second-law"],
      isStaticFixture: true,
    },
    summary: "International treaty establishing permanent metrology governance and the BIPM.",
    sourceUrl: "https://www.bipm.org/en/metre-convention",
  },
  {
    record: {
      id: "urn:pact:standard:bipm-si-brochure-9",
      kind: "standard",
      title: "BIPM SI Brochure 9th Edition (International System of Units)",
      jurisdiction: "INTL",
      epistemicTier: "empirical",
      consensusState: "verified",
      effectiveAt: "2019-05-20T00:00:00Z",
      dependsOn: ["urn:pact:compact:metre-convention-1875"],
      isStaticFixture: true,
      authorityHint: "Bureau International des Poids et Mesures",
    },
    summary: "Authoritative physical definitions of the seven SI base units grounded in defining physical constants.",
    sourceUrl: "https://www.bipm.org/en/publications/si-brochure",
    leanProofIds: [
      "lean4:foundation:dim_mul_comm",
      "lean4:foundation:dim_mul_assoc",
      "lean4:foundation:dim_mul_inv_cancel",
      "lean4:foundation:interval_mem_add",
      "lean4:foundation:interval_mem_mul",
      "lean4:foundation:interval_mem_sq",
    ],
  },
  {
    record: {
      id: "urn:pact:standard:icao-annex-2",
      kind: "standard",
      title: "ICAO Annex 2 — Rules of the Air",
      jurisdiction: "INTL",
      epistemicTier: "institutional",
      consensusState: "verified",
      effectiveAt: "1948-04-15T00:00:00Z",
      dependsOn: [],
      isStaticFixture: true,
      authorityHint: "ICAO",
    },
    summary: "Global civil aviation airspace, transponder, and flight-plan rules published by ICAO in Montreal.",
    sourceUrl: "https://www.icao.int/",
  },
  {
    record: {
      id: "urn:pact:standard:imo-solas-1974",
      kind: "standard",
      title: "IMO SOLAS 1974 — Safety of Life at Sea & AIS Carriage",
      jurisdiction: "INTL",
      epistemicTier: "institutional",
      consensusState: "verified",
      effectiveAt: "1980-05-25T00:00:00Z",
      dependsOn: [],
      isStaticFixture: true,
      authorityHint: "IMO",
    },
    summary: "International maritime safety treaty mandating Automatic Identification System (AIS) broadcasts.",
    sourceUrl: "https://www.imo.org/",
  },
  {
    record: {
      id: "urn:pact:standard:ieee-754-2019",
      kind: "standard",
      title: "IEEE 754-2019 Floating-Point Arithmetic Standard",
      jurisdiction: "INTL",
      epistemicTier: "convention",
      consensusState: "verified",
      effectiveAt: "2019-07-22T00:00:00Z",
      dependsOn: ["urn:pact:standard:bipm-si-brochure-9"],
      isStaticFixture: true,
      authorityHint: "IEEE",
    },
    summary: "Standardized binary and decimal floating-point representation relied upon by RFC 8785 number serialization.",
    sourceUrl: "https://standards.ieee.org/",
  },
  {
    record: {
      id: "urn:pact:standard:rfc-8785-jcs",
      kind: "standard",
      title: "IETF RFC 8785 — JSON Canonicalization Scheme (JCS)",
      jurisdiction: "INTL",
      epistemicTier: "convention",
      consensusState: "verified",
      effectiveAt: "2020-06-01T00:00:00Z",
      dependsOn: ["urn:pact:standard:ieee-754-2019"],
      isStaticFixture: true,
      authorityHint: "IETF RFC 8785",
    },
    summary: "Deterministic canonical JSON serialization format used for PACT v2.3 mandate and Seam signatures.",
    sourceUrl: "https://www.rfc-editor.org/rfc/rfc8785",
  },
  {
    record: {
      id: "urn:pact:standard:oecd-ai-principles",
      kind: "standard",
      title: "OECD AI Principles — Human-Centric Trustworthy AI",
      jurisdiction: "INTL",
      epistemicTier: "policy",
      consensusState: "aligned",
      effectiveAt: "2019-05-22T00:00:00Z",
      dependsOn: [],
      isStaticFixture: true,
      authorityHint: "OECD",
    },
    summary: "Intergovernmental principles establishing human oversight, transparency, robustness, and accountability for AI systems.",
    sourceUrl: "https://oecd.ai/en/ai-principles",
  },
  {
    record: {
      id: "urn:pact:standard:iso-27001-2022",
      kind: "standard",
      title: "ISO/IEC 27001:2022 Information Security Management",
      jurisdiction: "INTL",
      epistemicTier: "institutional",
      consensusState: "aligned",
      effectiveAt: "2022-10-25T00:00:00Z",
      dependsOn: ["urn:pact:standard:oecd-ai-principles"],
      isStaticFixture: true,
      authorityHint: "ISO/IEC",
    },
    summary: "International standard for information security management systems, access boundaries, and audit controls.",
    sourceUrl: "https://www.iso.org/standard/27001",
  },
  {
    record: {
      id: "urn:pact:standard:iso-42001-2023",
      kind: "standard",
      title: "ISO/IEC 42001:2023 Artificial Intelligence Management System",
      jurisdiction: "INTL",
      epistemicTier: "institutional",
      consensusState: "aligned",
      effectiveAt: "2023-12-18T00:00:00Z",
      dependsOn: ["urn:pact:standard:iso-27001-2022", "urn:pact:standard:oecd-ai-principles"],
      isStaticFixture: true,
      authorityHint: "ISO/IEC",
    },
    summary: "Management system requirements for establishing, maintaining, and auditing responsible AI governance.",
    sourceUrl: "https://www.iso.org/standard/81230.html",
  },
  {
    record: {
      id: "urn:pact:standard:nist-ai-rmf-1",
      kind: "standard",
      title: "NIST AI Risk Management Framework 1.0",
      jurisdiction: "US",
      epistemicTier: "practice",
      consensusState: "aligned",
      effectiveAt: "2023-01-26T00:00:00Z",
      dependsOn: ["urn:pact:standard:oecd-ai-principles"],
      isStaticFixture: true,
      authorityHint: "NIST",
    },
    summary: "Structured Govern, Map, Measure, and Manage framework for operational AI risk controls.",
    sourceUrl: "https://www.nist.gov/itl/ai-risk-management-framework",
  },
  {
    record: {
      id: "urn:pact:legislation:au-nsw:epaa-1979",
      kind: "legislation",
      title: "NSW Environmental Planning and Assessment Act 1979",
      jurisdiction: "AU-NSW",
      epistemicTier: "institutional",
      consensusState: "verified",
      effectiveAt: "1979-12-21T00:00:00Z",
      dependsOn: [],
      isStaticFixture: true,
    },
    summary: "Primary statutory planning and development approval framework for New South Wales.",
    sourceUrl: "https://legislation.nsw.gov.au/",
  },
  {
    record: {
      id: "urn:pact:legislation:nz:rma-1991",
      kind: "legislation",
      title: "New Zealand Resource Management Act 1991",
      jurisdiction: "NZ",
      epistemicTier: "institutional",
      consensusState: "verified",
      effectiveAt: "1991-10-01T00:00:00Z",
      dependsOn: [],
      isStaticFixture: true,
    },
    summary: "Statutory framework governing sustainable management of natural and physical resources in New Zealand.",
    sourceUrl: "https://www.legislation.govt.nz/",
  },
  {
    record: {
      id: "urn:pact:legislation:au:ner-3-9-3",
      kind: "legislation",
      title: "Australian National Electricity Rules — Clause 3.9.3 (Intervention Pricing)",
      jurisdiction: "AU",
      epistemicTier: "institutional",
      consensusState: "verified",
      effectiveAt: "1998-12-13T00:00:00Z",
      dependsOn: ["urn:pact:compact:metre-convention-1875"],
      isStaticFixture: true,
      authorityHint: "AEMO",
    },
    summary: "Governs NEM regional dispatch RRP (INTERVENTION=0) and physical demand/flow dispatch (INTERVENTION=1).",
    sourceUrl: "https://energy-rules.aemc.gov.au/ner",
  },
  {
    record: {
      id: "urn:pact:legislation:au-qld:ep-act-1994",
      kind: "legislation",
      title: "Queensland Environmental Protection Act 1994",
      jurisdiction: "AU-QLD",
      epistemicTier: "institutional",
      consensusState: "verified",
      effectiveAt: "1994-12-01T00:00:00Z",
      dependsOn: [],
      isStaticFixture: true,
    },
    summary: "Queensland statutory environmental authority, EIS, and emissions compliance regime.",
    sourceUrl: "https://www.legislation.qld.gov.au/",
  },
  {
    record: {
      id: "urn:pact:legislation:au:epbc-1999",
      kind: "legislation",
      title: "Commonwealth Environment Protection and Biodiversity Conservation Act 1999",
      jurisdiction: "AU",
      epistemicTier: "institutional",
      consensusState: "verified",
      effectiveAt: "1999-07-16T00:00:00Z",
      dependsOn: ["urn:pact:legislation:au-qld:ep-act-1994"],
      isStaticFixture: true,
      authorityHint: "Parliament of Australia",
    },
    summary: "Australian federal environmental assessment and approval legislation for matters of national environmental significance.",
    sourceUrl: "https://www.legislation.gov.au/",
  },
  {
    record: {
      id: "urn:pact:legislation:eu:ai-act-2024",
      kind: "legislation",
      title: "European Union AI Act (Regulation (EU) 2024/1689)",
      jurisdiction: "EU",
      epistemicTier: "institutional",
      consensusState: "aligned",
      effectiveAt: "2024-08-01T00:00:00Z",
      dependsOn: ["urn:pact:standard:iso-42001-2023", "urn:pact:standard:oecd-ai-principles"],
      isStaticFixture: true,
    },
    summary: "Risk-tiered statutory framework for AI systems deployed in or affecting the European Union.",
    sourceUrl: "https://eur-lex.europa.eu/",
  },
  {
    record: {
      id: "urn:pact:claim:cross-loom-seam-2026",
      kind: "claim",
      title: "Cross-Loom Fabric-to-Fabric Seam Interoperability Profile (Draft)",
      jurisdiction: "SG",
      epistemicTier: "frontier",
      consensusState: "proposed",
      effectiveAt: "2026-06-01T00:00:00Z",
      dependsOn: [
        "urn:pact:axiom:conservation-of-authority",
        "urn:pact:axiom:non-repudiation-jcs",
        "urn:pact:standard:rfc-8785-jcs",
        "urn:pact:standard:iso-42001-2023",
        "urn:pact:legislation:au:epbc-1999",
      ],
      isStaticFixture: true,
    },
    summary: "Proposed mutual-attestation profile governing scoped read-only Fabric-to-Fabric Seams across sovereign Loom cells.",
    sourceUrl: "https://pact-spec.dev/",
  },
];

export const REFERENCE_EPISTEMIC_RECORDS: readonly EpistemicRecordInput[] = REFERENCE_SEEDS.map(
  (entry) => entry.record,
);

export const REFERENCE_EPISTEMIC_EDGES: readonly { readonly from: string; readonly to: string }[] =
  REFERENCE_EPISTEMIC_RECORDS.flatMap((rec) =>
    rec.dependsOn.map((parentId) => ({ from: parentId, to: rec.id })),
  );

export const PROJECTED_REFERENCE_GRAPH: readonly ProjectedNode4D[] =
  projectEpistemicGraph4D(REFERENCE_EPISTEMIC_RECORDS);

const DASHED_BY_NODE_ID: ReadonlyMap<string, boolean> = new Map(
  PROJECTED_REFERENCE_GRAPH.map((node) => [node.id, node.dashedEdge]),
);

const metadataNullProto: Record<string, ReferenceEpistemicMeta> = Object.create(null) as Record<
  string,
  ReferenceEpistemicMeta
>;
for (const entry of REFERENCE_SEEDS) {
  const stdBindings = getStandardsPhysicsBindingsForGraphNode(entry.record.id);
  metadataNullProto[entry.record.id] = {
    id: entry.record.id,
    title: entry.record.title,
    kind: entry.record.kind,
    summary: entry.summary,
    sourceUrl: validateExternalEntityUrl(entry.sourceUrl) ? entry.sourceUrl : null,
    effectiveAt: entry.record.effectiveAt,
    dependsOn: entry.record.dependsOn,
    ...(entry.leanProofIds ? { leanProofIds: entry.leanProofIds } : {}),
    ...(stdBindings.length > 0 ? { standardsPhysicsBindings: stdBindings } : {}),
  };
}

export const REFERENCE_EPISTEMIC_METADATA: Readonly<Record<string, ReferenceEpistemicMeta>> =
  Object.freeze(metadataNullProto);

export function buildVisibleGraphEdges(visibleNodeIds: ReadonlySet<string>): readonly EnrichedGraphEdge[] {
  const visibleEdges: EnrichedGraphEdge[] = [];
  for (const edge of REFERENCE_EPISTEMIC_EDGES) {
    if (visibleNodeIds.has(edge.from) && visibleNodeIds.has(edge.to)) {
      visibleEdges.push({
        from: edge.from,
        to: edge.to,
        dashed: Boolean(DASHED_BY_NODE_ID.get(edge.to) || DASHED_BY_NODE_ID.get(edge.from)),
      });
    }
  }
  return visibleEdges;
}
