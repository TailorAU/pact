import assert from "node:assert/strict";
import test from "node:test";
import {
  computeTimeScrubberCutoff,
  EPISTEMIC_STATE_PALETTE,
  EPISTEMIC_TIER_PALETTE,
  filterEpistemicSnapshot,
  getNeutralStackTerminology,
  layoutDenseJurisdictionPillar,
  parseEffectiveTimestampMs,
  partitionGroundAndUniversalAxioms,
  projectEpistemicGraph4D,
  resolveAuthorityHeadquarters,
} from "../../src/slices/graph/index.js";

test("M1 GRAPH-001: Tarjan SCC depth prevents cycle nodes or dependents dropping below transitive ancestors + rejects duplicates & invalid calendar dates", () => {
  // r0 <- r1 <- r2 <- r3 <- b <-> c <- z (must keep b, c >= 4 and z >= 5 regardless of node names!)
  const nodes = projectEpistemicGraph4D([
    { id: "r0", kind: "legislation", title: "Root 1898", jurisdiction: "AU", epistemicTier: "institutional", consensusState: "verified", effectiveAt: "1898-05-01", dependsOn: [] },
    { id: "r1", kind: "claim", title: "R1", jurisdiction: "AU", epistemicTier: "empirical", consensusState: "aligned", effectiveAt: "1950-06-15T12:30:00Z", dependsOn: ["r0"] },
    { id: "r2", kind: "claim", title: "R2", jurisdiction: "AU", epistemicTier: "empirical", consensusState: "aligned", effectiveAt: "1980-01-01", dependsOn: ["r1"] },
    { id: "r3", kind: "claim", title: "R3", jurisdiction: "AU", epistemicTier: "empirical", consensusState: "aligned", effectiveAt: "2000-01-01", dependsOn: ["r2"] },
    { id: "b", kind: "claim", title: "Cycle B", jurisdiction: "AU", epistemicTier: "conjecture", consensusState: "open", effectiveAt: "2026-01-01", dependsOn: ["c", "r3"] },
    { id: "c", kind: "claim", title: "Cycle C", jurisdiction: "AU", epistemicTier: "conjecture", consensusState: "open", effectiveAt: "2026-01-01", dependsOn: ["b"] },
    { id: "z", kind: "claim", title: "Downstream Z", jurisdiction: "AU", epistemicTier: "interpretive", consensusState: "open", effectiveAt: "2026-06-01", dependsOn: ["c"] },
  ]);

  const byId = new Map(nodes.map((n) => [n.id, n]));
  assert.equal(byId.get("r0")?.z, 0);
  assert.equal(byId.get("r3")?.z, 3);
  assert.equal(byId.get("b")?.z, 4);
  assert.equal(byId.get("c")?.z, 4);
  assert.equal(byId.get("z")?.z, 5);
  assert.equal(new Date(byId.get("r0")!.effectiveTimestampMs).getUTCFullYear(), 1898);

  // BCE & pre-1900 ISO dates preserved strictly in UTC; invalid calendar & 2-digit dates rejected
  assert.equal(new Date(parseEffectiveTimestampMs("-500-01-01")).getUTCFullYear(), -500);
  assert.equal(new Date(parseEffectiveTimestampMs("1898-05-01t12:00:00z")).getUTCHours(), 12);
  for (const badDate of ["2023-02-29", "1900-02-29", "2024-04-31", "-0003-02-29", "99-05-01", "invalid-date", ""]) {
    assert.throws(() => parseEffectiveTimestampMs(badDate), RangeError, `Must reject invalid date '${badDate}'`);
  }

  // Duplicate record IDs throw explicitly
  assert.throws(
    () =>
      projectEpistemicGraph4D([
        { id: "dup", kind: "claim", title: "A", jurisdiction: "AU", epistemicTier: "empirical", consensusState: "open", effectiveAt: "2026-01-01", dependsOn: [] },
        { id: "dup", kind: "claim", title: "B", jurisdiction: "AU", epistemicTier: "empirical", consensusState: "open", effectiveAt: "2026-01-01", dependsOn: [] },
      ]),
    /Duplicate epistemic record id/,
  );
});

test("M1 GRAPH-002: case-sensitive acronym HQs reject English/chemistry traps and short-circuit UNIV", () => {
  assert.equal(resolveAuthorityHeadquarters("BIPM SI Brochure 9th Ed", "INTL")?.city, "Sevres");
  assert.equal(resolveAuthorityHeadquarters("ISO/IEC 27001 Information Security", "INTL")?.city, "Geneva");
  assert.equal(resolveAuthorityHeadquarters("ISO-27001", "INTL")?.city, "Geneva");
  assert.equal(resolveAuthorityHeadquarters("WHO International Health Regulations", "INTL")?.city, "Geneva");
  assert.equal(resolveAuthorityHeadquarters("NIST SP 800-53 Rev 5", "INTL")?.city, "Gaithersburg");
  assert.equal(resolveAuthorityHeadquarters("RFC 8785 JSON Canonicalization Scheme (IETF)", "INTL")?.city, "Washington");
  assert.equal(resolveAuthorityHeadquarters("IMO SOLAS Convention", "INTL")?.city, "London");
  assert.equal(resolveAuthorityHeadquarters("ICAO Annex 10", "INTL")?.city, "Montreal");

  // Substring, lowercase English, chemistry hyphen, and domestic-acronym traps MUST reject
  for (const trap of [
    "marketing slogan competition",
    "holiday in majorca",
    "Lake Victoria hydrology study",
    "Citizens who vote in local elections",
    "iso-octane fuel rating study",
    "ISO-thermal atmospheric profile",
    "Imo State rainfall dataset",
    "Custom ASIC semiconductor timing spec",
  ]) {
    assert.equal(resolveAuthorityHeadquarters(trap, "INTL"), null, `Trap '${trap}' must not match any HQ`);
  }

  // Domestic statute mentioning lowercase "who" stays in its own state jurisdiction (Brisbane, NOT Geneva!)
  assert.equal(resolveAuthorityHeadquarters("Act for persons who hold licences", "AU-QLD")?.city, "Brisbane");
  // UNIV records NEVER pin to ground even if title mentions BIPM
  assert.equal(resolveAuthorityHeadquarters("Speed of light constant (BIPM 1983)", "UNIV"), null);
});

test("M1 GRAPH-003: placeless universal axioms, UNIV claims, and multilateral compacts stay off ground pins", () => {
  const projected = projectEpistemicGraph4D([
    { id: "axiom-c", kind: "axiom", title: "Speed of light c = 299792458 m/s", jurisdiction: "UNIV", epistemicTier: "empirical", consensusState: "verified", effectiveAt: "1983-10-21", dependsOn: [] },
    { id: "univ-claim", kind: "claim", title: "Universal conservation law (BIPM)", jurisdiction: "UNIV", epistemicTier: "empirical", consensusState: "verified", effectiveAt: "1983-10-21", dependsOn: [] },
    { id: "compact-trilateral", kind: "compact", title: "Trilateral Scientific Cooperation Compact", jurisdiction: "INTL", epistemicTier: "policy", consensusState: "aligned", effectiveAt: "2024-03-01", dependsOn: [] },
    { id: "statute-canberra", kind: "legislation", title: "Public Energy Disclosure Act", jurisdiction: "AU", epistemicTier: "institutional", consensusState: "verified", effectiveAt: "2022-07-01", dependsOn: [] },
  ]);

  const { ground, universalAxioms } = partitionGroundAndUniversalAxioms(projected);
  assert.deepEqual(ground.map((n) => n.id), ["statute-canberra"]);
  assert.deepEqual(universalAxioms.map((n) => n.id).sort(), ["axiom-c", "compact-trilateral", "univ-claim"]);
});

test("M1 GRAPH-004: orthogonal epistemics consensusState + all 8 tiers, static reference honesty, and fail-closed filter", () => {
  const projected = projectEpistemicGraph4D([
    { id: "static-seed", kind: "legislation", title: "Seeded Static Reference Item", jurisdiction: "AU", epistemicTier: "institutional", consensusState: "verified", effectiveAt: "2020-01-01", dependsOn: [], isStaticFixture: true },
    { id: "proposed-conj", kind: "claim", title: "Proposed Conjecture", jurisdiction: "AU", epistemicTier: "conjecture", consensusState: "proposed", effectiveAt: "2025-05-01", dependsOn: ["static-seed"] },
    { id: "contested-interp", kind: "claim", title: "Contested Interpretive", jurisdiction: "AU", epistemicTier: "interpretive", consensusState: "contested", effectiveAt: "2025-06-01", dependsOn: ["static-seed"] },
    { id: "us-statute", kind: "legislation", title: "US Statute", jurisdiction: "US", epistemicTier: "institutional", consensusState: "verified", effectiveAt: "2024-01-01", dependsOn: [] },
  ]);

  const staticNode = projected.find((n) => n.id === "static-seed")!;
  const proposedNode = projected.find((n) => n.id === "proposed-conj")!;
  const contestedNode = projected.find((n) => n.id === "contested-interp")!;
  assert.equal(staticNode.badge, "reference");
  assert.equal(staticNode.shaderColorHex, EPISTEMIC_STATE_PALETTE.reference);
  // Proposed state MUST NOT be clobbered by conjecture tier; both dimensions stay orthogonal!
  assert.equal(proposedNode.badge, "proposed");
  assert.equal(proposedNode.consensusState, "proposed");
  assert.equal(proposedNode.epistemicTier, "conjecture");
  assert.equal(proposedNode.shaderColorHex, EPISTEMIC_STATE_PALETTE.proposed);
  assert.equal(proposedNode.tierColorHex, EPISTEMIC_TIER_PALETTE.conjecture);
  assert.equal(contestedNode.badge, "contested");
  assert.equal(contestedNode.dashedEdge, true);

  // All 8 docs/extensions/epistemics.md §3 tiers have distinct legend palette entries
  assert.equal(Object.keys(EPISTEMIC_TIER_PALETTE).length, 8);

  // Fail closed on undefined jurisdiction and NaN timestamps
  const filtered = filterEpistemicSnapshot(
    [
      ...projected,
      { id: "no-jur", x: 149.13, y: -35.28, z: 0, effectiveTimestampMs: Date.UTC(2024, 0, 1), placeless: false, authorityHq: null, badge: "open", shaderColorHex: "#3b82f6", dashedEdge: false },
      { id: "nan-ts", jurisdiction: "AU", x: 149.13, y: -35.28, z: 0, effectiveTimestampMs: Number.NaN, placeless: false, authorityHq: null, badge: "open", shaderColorHex: "#3b82f6", dashedEdge: false },
    ],
    [{ from: "proposed-conj", to: "static-seed" }, { from: "us-statute", to: "static-seed" }],
    { jurisdiction: "AU", maxEffectiveTimestampMs: Date.UTC(2025, 5, 15) },
  );
  assert.equal(filtered.visibleNodeCount, 3);
  assert.equal(filtered.visibleEdgeCount, 1);
});

test("M1 GRAPH-005: timeline scrubber historical cutoff, -Infinity clamp, and Live (All T) reset", () => {
  const historical = computeTimeScrubberCutoff(0.5, false);
  assert.ok(Number.isFinite(historical));
  assert.equal(computeTimeScrubberCutoff(Number.NEGATIVE_INFINITY, false), Date.UTC(1850, 0, 1));
  assert.equal(computeTimeScrubberCutoff(-5, false), Date.UTC(1850, 0, 1));
  assert.equal(computeTimeScrubberCutoff(0.25, true), Number.POSITIVE_INFINITY);
  assert.equal(computeTimeScrubberCutoff(1, false), Number.POSITIVE_INFINITY);
});

test("M1 GRAPH-006: dense pillar clustering, expansion, NaN zoom safety, and >= 6 px global spacing across 80+ overlapping buckets", () => {
  const denseRecords = Array.from({ length: 60 }, (_, idx) => ({
    id: `au-statute-${String(idx).padStart(2, "0")}`,
    kind: "legislation" as const,
    title: `Australian Statute ${idx}`,
    jurisdiction: "AU",
    epistemicTier: "institutional" as const,
    consensusState: "verified" as const,
    effectiveAt: "2020-01-01",
    dependsOn: [],
  }));
  const projected = projectEpistemicGraph4D(denseRecords);

  const overview = layoutDenseJurisdictionPillar(projected, 4.5);
  assert.ok(overview.length > 0 && overview.length < 60);
  assert.equal(overview.reduce((sum, p) => sum + p.clusterCount, 0), 60);

  const expanded = layoutDenseJurisdictionPillar(projected, 9);
  assert.equal(expanded.length, 60);

  // Stress test: 80 distinct adjacent 0.02-deg buckets at zoom 4.5 MUST maintain >= 6 px pairwise spacing
  const manyBuckets = Array.from({ length: 80 }, (_, idx) => ({
    id: `hub-${String(idx).padStart(3, "0")}`,
    jurisdiction: "AU",
    x: 150 + idx * 0.02,
    y: -33.8,
    z: 0,
    effectiveTimestampMs: Date.UTC(2025, 0, 1),
    placeless: false,
    authorityHq: null,
    badge: "verified",
    shaderColorHex: "#10b981",
    dashedEdge: false,
  }));
  const stressed = layoutDenseJurisdictionPillar(manyBuckets, 4.5);
  assert.equal(stressed.length, 80);
  for (let i = 0; i < stressed.length; i += 1) {
    for (let j = i + 1; j < stressed.length; j += 1) {
      const dist = Math.hypot(stressed[i]!.screenX - stressed[j]!.screenX, stressed[i]!.screenY - stressed[j]!.screenY);
      assert.ok(dist >= 6, `Pair (${i}, ${j}) collided at ${dist} px < 6 px`);
    }
  }

  // Non-finite zoom and NaN coordinates never output NaN screen coordinates
  const safeFromNan = layoutDenseJurisdictionPillar(
    [
      ...projected.slice(0, 3),
      { id: "bad-xy", jurisdiction: "AU", x: Number.NaN, y: -35, z: 0, effectiveTimestampMs: Date.UTC(2025, 0, 1), placeless: false, authorityHq: null, badge: "open", shaderColorHex: "#3b82f6", dashedEdge: false },
    ],
    Number.NaN,
  );
  assert.equal(safeFromNan.length, 3);
  assert.ok(safeFromNan.every((p) => Number.isFinite(p.screenX) && Number.isFinite(p.screenY)));
});

test("M1 GRAPH-007: locked neutral 0D-to-4D + Seam stack terminology", () => {
  const terms = getNeutralStackTerminology();
  assert.equal(terms.surfaceName, "PACT Globe");
  assert.deepEqual(terms.layers, ["PACT Globe", "Loom", "Fabric", "Thread", "Strand", "Stitch", "Seam"]);
});
