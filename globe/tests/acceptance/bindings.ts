import assert from "node:assert/strict";
import type { ScenarioBinding } from "./gherkin-runner.js";
import { NotImplementedSliceError } from "../../src/ports/errors.js";
import type { ProjectedNode4D } from "../../src/ports/epistemic-graph.js";
import { isLoopbackOrWsToken, parseCspDirectiveTokens } from "../../src/gates/csp-gate.js";
import * as graph from "../../src/slices/graph/index.js";
import * as map from "../../src/slices/map/index.js";
import * as feeds from "../../src/slices/feeds/index.js";
import * as pact from "../../src/slices/pact/index.js";
import * as teleop from "../../src/slices/teleop/index.js";
import { computeHardwareMandatePayloadHash } from "../../src/slices/teleop/pact25-gate.js";
import * as ux from "../../src/slices/ux/index.js";
import * as security from "../../src/slices/security/index.js";

const DEFAULT_SECURITY_CONFIG = {
  tileOrigins: ["https://tiles.openfreemap.org"],
  imageryOrigins: ["https://gibs.earthdata.nasa.gov"],
  teleopRelayOrigins: ["wss://relay.example.test"],
  embedFrameAncestors: ["https://loom.example.test"],
  radarAllowedHosts: ["tilecache.rainviewer.com"],
} as const;

const REFERENCE_H1_PROFILE = {
  profileId: "unitree-h1",
  displayName: "Unitree H1 (Reference)",
  maxVxMps: 0.3,
  maxVyRatio: 0.45,
  maxYawRadPerSec: 0.6,
  defaultGeofenceRadiusM: 50,
  sandboxOrigin: { lat: -35.2809, lon: 149.13 },
} as const;

function makeFreshSampleAuthProof(nowMs: number = Date.now(), payloadHash?: string) {
  return {
    type: "fido2-assertion",
    principal_id: "did:web:human.example",
    credential_id: "cred-01",
    challenge_nonce: "nonce-123456",
    verifier_id: "did:web:globe.example",
    asserted_at: new Date(nowMs).toISOString(),
    signature: "base64url-signature-placeholder",
    alg: "webauthn-es256",
    alg_version: "1",
    payload_hash:
      payloadHash ??
      pact.computeSeamManifestPayloadHash({
        seam_id: "seam_alpha_beta_01",
        local_loom_ref: "loom:org-alpha",
        local_fabric_ref: "fabric:alpha",
        remote_loom_ref: "loom:org-beta",
        remote_fabric_ref: "fabric:beta",
        scope: ["citations.read"],
        status: "active",
      }),
    scope: "pact.apply.seam:seam_alpha_beta_01",
    effect_class: "external-irreversible" as const,
  };
}

function sampleNode(overrides: Partial<ProjectedNode4D> & Pick<ProjectedNode4D, "id">): ProjectedNode4D {
  return {
    jurisdiction: "AU",
    x: 149.13,
    y: -35.28,
    z: 0,
    effectiveTimestampMs: Date.UTC(2025, 0, 1),
    placeless: false,
    authorityHq: null,
    badge: "reference",
    shaderColorHex: "#64748b",
    dashedEdge: false,
    ...overrides,
  };
}

/**
 * Executable 1:1 bindings for all 40 Stage 2 @REQ-PG-* scenarios.
 * Every binding exercises its own vertical-slice entrypoint directly with non-trivial
 * positive and negative assertions so trivial empty/constant stubs cannot pass in Stage 5.
 */
export const STAGE2_SCENARIO_BINDINGS: ReadonlyMap<string, ScenarioBinding> = new Map<string, ScenarioBinding>([
  // --- GRAPH (7) ---
  [
    "REQ-PG-GRAPH-001",
    () => {
      const nodes = graph.projectEpistemicGraph4D([
        {
          id: "statute-1898",
          kind: "legislation",
          title: "Historical Statute 1898",
          jurisdiction: "AU",
          epistemicTier: "institutional",
          consensusState: "verified",
          effectiveAt: "1898-05-01",
          dependsOn: [],
        },
        {
          id: "dep-1",
          kind: "claim",
          title: "Dependent Claim",
          jurisdiction: "AU",
          epistemicTier: "interpretive",
          consensusState: "aligned",
          effectiveAt: "2026-01-01",
          dependsOn: ["statute-1898"],
        },
        {
          id: "cyc-a",
          kind: "claim",
          title: "Cycle A",
          jurisdiction: "AU",
          epistemicTier: "conjecture",
          consensusState: "open",
          effectiveAt: "2026-01-01",
          dependsOn: ["cyc-b"],
        },
        {
          id: "cyc-b",
          kind: "claim",
          title: "Cycle B",
          jurisdiction: "AU",
          epistemicTier: "conjecture",
          consensusState: "open",
          effectiveAt: "2026-01-01",
          dependsOn: ["cyc-a"],
        },
      ]);
      const root = nodes.find((n) => n.id === "statute-1898");
      const dep = nodes.find((n) => n.id === "dep-1");
      const cycA = nodes.find((n) => n.id === "cyc-a");
      const cycB = nodes.find((n) => n.id === "cyc-b");
      assert.ok(root && dep && cycA && cycB);
      assert.equal(root.z, 0);
      assert.equal(dep.z, 1);
      assert.ok(Number.isFinite(cycA.z) && cycA.z >= 0);
      assert.ok(Number.isFinite(cycB.z) && cycB.z >= 0);
      assert.equal(new Date(root.effectiveTimestampMs).getUTCFullYear(), 1898);
    },
  ],
  [
    "REQ-PG-GRAPH-002",
    () => {
      const bipm = graph.resolveAuthorityHeadquarters("BIPM SI Brochure", "INTL");
      const iso = graph.resolveAuthorityHeadquarters("ISO-27001", "INTL");
      const who = graph.resolveAuthorityHeadquarters("WHO International Health Regulations", "INTL");
      const trap = graph.resolveAuthorityHeadquarters("marketing slogan in majorca near Lake Victoria", "INTL");
      assert.equal(bipm?.city, "Sevres");
      assert.equal(iso?.city, "Geneva");
      assert.equal(who?.city, "Geneva");
      assert.equal(trap, null);
    },
  ],
  [
    "REQ-PG-GRAPH-003",
    () => {
      const projected = graph.projectEpistemicGraph4D([
        {
          id: "const-c",
          kind: "axiom",
          title: "Speed of light constant (BIPM 1983)",
          jurisdiction: "UNIV",
          epistemicTier: "empirical",
          consensusState: "verified",
          effectiveAt: "1983-10-21",
          dependsOn: [],
        },
        {
          id: "compact-tri",
          kind: "compact",
          title: "Trilateral Cooperation Compact",
          jurisdiction: "INTL",
          epistemicTier: "policy",
          consensusState: "aligned",
          effectiveAt: "2024-01-01",
          dependsOn: [],
        },
        {
          id: "statute-au",
          kind: "legislation",
          title: "Public Energy Disclosure Act",
          jurisdiction: "AU",
          epistemicTier: "institutional",
          consensusState: "verified",
          effectiveAt: "2022-07-01",
          dependsOn: [],
        },
      ]);
      const partitioned = graph.partitionGroundAndUniversalAxioms(projected);
      assert.deepEqual(
        partitioned.ground.map((n) => n.id),
        ["statute-au"],
      );
      assert.deepEqual(
        partitioned.universalAxioms.map((n) => n.id).sort(),
        ["compact-tri", "const-c"],
      );
    },
  ],
  [
    "REQ-PG-GRAPH-004",
    () => {
      const projected = graph.projectEpistemicGraph4D([
        {
          id: "static-ref",
          kind: "legislation",
          title: "Seeded Static Reference Act",
          jurisdiction: "AU",
          epistemicTier: "institutional",
          consensusState: "verified",
          effectiveAt: "2020-01-01",
          dependsOn: [],
          isStaticFixture: true,
        },
        {
          id: "contested-1",
          kind: "claim",
          title: "Contested Interpretive Claim",
          jurisdiction: "AU",
          epistemicTier: "interpretive",
          consensusState: "contested",
          effectiveAt: "2025-06-01",
          dependsOn: ["static-ref"],
        },
        {
          id: "proposed-conj",
          kind: "claim",
          title: "Proposed Conjecture",
          jurisdiction: "AU",
          epistemicTier: "conjecture",
          consensusState: "proposed",
          effectiveAt: "2025-07-01",
          dependsOn: [],
        },
        {
          id: "future-1",
          kind: "claim",
          title: "Future Claim",
          jurisdiction: "AU",
          epistemicTier: "empirical",
          consensusState: "verified",
          effectiveAt: "2027-01-01",
          dependsOn: ["contested-1"],
        },
        {
          id: "us-other",
          kind: "legislation",
          title: "US Statute",
          jurisdiction: "US",
          epistemicTier: "institutional",
          consensusState: "verified",
          effectiveAt: "2024-01-01",
          dependsOn: [],
        },
      ]);
      const edges = [
        { from: "contested-1", to: "static-ref" },
        { from: "future-1", to: "contested-1" },
        { from: "us-other", to: "static-ref" },
      ];
      const snap = graph.filterEpistemicSnapshot(projected, edges, {
        jurisdiction: "AU",
        maxEffectiveTimestampMs: Date.UTC(2026, 0, 1),
      });
      assert.equal(snap.visibleNodeCount, 3);
      assert.equal(snap.visibleEdgeCount, 1);
      const staticNode = snap.groundNodes.find((n) => n.id === "static-ref");
      const proposedNode = snap.groundNodes.find((n) => n.id === "proposed-conj");
      assert.ok(staticNode && proposedNode);
      assert.equal(staticNode.badge, "reference");
      assert.equal(proposedNode.badge, "proposed");
      assert.equal(proposedNode.epistemicTier, "conjecture");
    },
  ],
  [
    "REQ-PG-GRAPH-005",
    () => {
      const historical = graph.computeTimeScrubberCutoff(0.5, false);
      assert.ok(Number.isFinite(historical));
      const liveReset = graph.computeTimeScrubberCutoff(0.5, true);
      assert.equal(liveReset, Number.POSITIVE_INFINITY);
      const sentinel = graph.computeTimeScrubberCutoff(1, false);
      assert.equal(sentinel, Number.POSITIVE_INFINITY);
    },
  ],
  [
    "REQ-PG-GRAPH-006",
    () => {
      const denseNodes = Array.from({ length: 60 }, (_, idx) => sampleNode({ id: `statute-${idx}` }));
      const placements = graph.layoutDenseJurisdictionPillar(denseNodes, 4.5);
      assert.ok(placements.length > 0);
      const represented = placements.reduce((sum, p) => sum + p.clusterCount, 0);
      assert.equal(represented, 60);
      for (let i = 0; i < placements.length; i += 1) {
        for (let j = i + 1; j < placements.length; j += 1) {
          const dx = placements[i]!.screenX - placements[j]!.screenX;
          const dy = placements[i]!.screenY - placements[j]!.screenY;
          assert.ok(Math.hypot(dx, dy) >= 6, "Overview orbs/clusters must maintain >= 6 px spacing");
        }
      }
    },
  ],
  [
    "REQ-PG-GRAPH-007",
    () => {
      const terms = graph.getNeutralStackTerminology();
      assert.equal(terms.surfaceName, "PACT Globe");
      for (const expected of ["PACT Globe", "Loom", "Fabric", "Thread", "Strand", "Seam"]) {
        assert.ok(terms.layers.includes(expected), `Missing stack term ${expected}`);
      }
    },
  ],

  // --- MAP (7) ---
  [
    "REQ-PG-MAP-001",
    () => {
      const alt10 = map.computeNormalizedScreenAltitude(2, 10.5);
      const alt11 = map.computeNormalizedScreenAltitude(2, 11.5);
      const alt12 = map.computeNormalizedScreenAltitude(2, 12.5);
      assert.ok(Number.isFinite(alt10) && alt10 > 0);
      assert.ok(Number.isFinite(alt11) && alt11 > 0);
      assert.ok(Number.isFinite(alt12) && alt12 > 0);
      const r1 = Math.max(alt11 / alt10, alt10 / alt11);
      const r2 = Math.max(alt12 / alt11, alt11 / alt12);
      assert.ok(r1 <= 2 && r2 <= 2, `Z altitude ratio must stay within 2x per zoom step (got ${r1}, ${r2})`);
    },
  ],
  [
    "REQ-PG-MAP-002",
    () => {
      const res = map.orderCustomLayerAfterBasemap(["bg", "satellite-tiles"], "pact-4d-layer");
      assert.equal(res.orderedLayers.at(-1), "pact-4d-layer");
      assert.equal(res.vaoRestored, true);
    },
  ],
  [
    "REQ-PG-MAP-003",
    () => {
      const res = map.recoverWebGlContextLoss(1, 2);
      assert.equal(res.activeLayerCount, 1);
      assert.equal(res.clearedTimers, 2);
      assert.equal(res.consoleErrors, 0);
    },
  ],
  [
    "REQ-PG-MAP-004",
    () => {
      const headers = map.buildWorkerCspHeaders(DEFAULT_SECURITY_CONFIG);
      const { directives, duplicates } = parseCspDirectiveTokens(headers["Content-Security-Policy"]);
      assert.deepEqual(duplicates, []);
      const connectSrc = directives.get("connect-src") ?? new Set<string>();
      const imgSrc = directives.get("img-src") ?? new Set<string>();
      assert.equal(connectSrc.has("https://tiles.openfreemap.org"), true);
      assert.equal(imgSrc.has("https://gibs.earthdata.nasa.gov"), true);
      for (const token of connectSrc) {
        assert.equal(isLoopbackOrWsToken(token), false, `Forbidden WS/loopback token in worker CSP: ${token}`);
      }
    },
  ],
  [
    "REQ-PG-MAP-005",
    () => {
      const parentRef = {};
      const spoofedWindow = {};
      const policy = { allowedParentOrigins: ["https://loom.example.test"] };
      const ok = map.handleEmbedPostMessage(
        { origin: "https://loom.example.test", source: parentRef, data: { type: "setLayers", layers: ["epistemic"] } },
        parentRef,
        policy,
      );
      assert.equal(ok.accepted, true);
      assert.equal(ok.outbound?.targetOrigin, "https://loom.example.test");

      const badOrigin = map.handleEmbedPostMessage(
        { origin: "https://evil.example.test", source: parentRef, data: { type: "setLayers", layers: ["epistemic"] } },
        parentRef,
        policy,
      );
      assert.equal(badOrigin.accepted, false);

      const badSource = map.handleEmbedPostMessage(
        { origin: "https://loom.example.test", source: spoofedWindow, data: { type: "setLayers", layers: ["epistemic"] } },
        parentRef,
        policy,
      );
      assert.equal(badSource.accepted, false);
    },
  ],
  [
    "REQ-PG-MAP-006",
    () => {
      const idleDraws = map.measureIdleWebGlDrawCount(5000, false);
      assert.equal(idleDraws, 0);
      const pulseDraws = map.measureIdleWebGlDrawCount(5000, true);
      assert.ok(pulseDraws > 0);
    },
  ],
  [
    "REQ-PG-MAP-007",
    () => {
      const res = map.generateAntimeridianArcAndPick(151, -122, [
        { id: "out-of-frustum", ndcZ: -1.5 },
        { id: "far", ndcZ: 0.7 },
        { id: "near", ndcZ: 0.2 },
      ]);
      assert.ok(res.maxDeltaLonDeg > 0 && res.maxDeltaLonDeg <= 180);
      assert.equal(res.pickedId, "near");
    },
  ],

  // --- FEEDS (8) ---
  [
    "REQ-PG-FEEDS-001",
    async () => {
      const cache = feeds.createStaleGraceCache({
        namespace: "test",
        maxEntries: 8,
        maxBytes: 4096,
        ttlMs: 1,
        staleGraceMs: 5000,
      });
      const first = await cache.getOrLoad("k1", async () => "valid-payload");
      assert.equal(first.mode, "live");
      assert.equal(first.value, "valid-payload");
      await new Promise((r) => setTimeout(r, 5));
      const degraded = await cache.getOrLoad("k1", async () => {
        throw new Error("HTTP 503");
      });
      assert.equal(degraded.mode, "degraded");
      assert.equal(degraded.value, "valid-payload");
    },
  ],
  [
    "REQ-PG-FEEDS-002",
    async () => {
      async function* smallChunks(): AsyncIterable<Uint8Array> {
        yield new Uint8Array([1, 2, 3]);
      }
      const ok = await feeds.readBoundedBytes(smallChunks(), { maxBytes: 1500 });
      assert.equal(ok.byteLength, 3);

      async function* oversizedChunks(): AsyncIterable<Uint8Array> {
        yield new Uint8Array(1024);
        yield new Uint8Array(1024);
      }
      await assert.rejects(
        feeds.readBoundedBytes(oversizedChunks(), { maxBytes: 1500 }),
        (err) => !(err instanceof NotImplementedSliceError),
      );
      assert.throws(
        () =>
          feeds.extractBoundedPkzipCsv(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), {
            maxOutputBytes: 32 * 1024 * 1024,
            allowedSuffix: ".csv",
          }),
        (err) => !(err instanceof NotImplementedSliceError),
      );
    },
  ],
  [
    "REQ-PG-FEEDS-003",
    async () => {
      const controller = new AbortController();
      const env = await feeds.invokeTelemetryAdapter(
        {
          adapterId: "probe",
          fetch: async () => {
            throw new Error("upstream unavailable");
          },
        },
        {},
        controller.signal,
      );
      assert.ok(env.mode === "degraded" || env.mode === "reference");
      assert.ok(env.source.length > 0);
    },
  ],
  [
    "REQ-PG-FEEDS-004",
    async () => {
      const res = await feeds.raceAviationUpstreams([
        async () => ({ malformed: true }),
        async () => [{ icao: "7c1234" }],
      ]);
      assert.equal(res.aircraftCount, 1);
      assert.equal(res.trailMutationsPerAircraft, 1);
    },
  ],
  [
    "REQ-PG-FEEDS-005",
    () => {
      const vesselFrame = new TextEncoder().encode(JSON.stringify({ mmsi: "503000001" })).buffer;
      const errorFrame = new TextEncoder().encode(JSON.stringify({ error: "API Key Invalid" })).buffer;
      const res = feeds.decodeMaritimeFramesSynchronously([vesselFrame, errorFrame]);
      assert.equal(res.decodedCount, 2);
      assert.equal(res.serverError, "API Key Invalid");
    },
  ],
  [
    "REQ-PG-FEEDS-006",
    () => {
      const sampleCsv = [
        "I,DISPATCH,PRICE,5,SETTLEMENTDATE,RUNNO,REGIONID,DISPATCHINTERVAL,INTERVENTION,RRP",
        "D,DISPATCH,PRICE,5,2026/12/03 00:05:00,1,NSW1,1,0,82.50",
        "D,DISPATCH,PRICE,5,2026/12/03 00:05:00,1,NSW1,1,1,95.00",
        "I,DISPATCH,REGIONSUM,5,SETTLEMENTDATE,RUNNO,REGIONID,DISPATCHINTERVAL,INTERVENTION,TOTALDEMAND",
        "D,DISPATCH,REGIONSUM,5,2026/12/03 00:05:00,1,NSW1,1,0,7000",
        "D,DISPATCH,REGIONSUM,5,2026/12/03 00:05:00,1,NSW1,1,1,7150",
        "I,DISPATCH,INTERCONNECTORRES,5,SETTLEMENTDATE,RUNNO,INTERCONNECTORID,DISPATCHINTERVAL,INTERVENTION,MWFLOW",
        "D,DISPATCH,INTERCONNECTORRES,5,2026/12/03 00:05:00,1,V-S-MNSP1,1,1,-112.4",
      ].join("\n");
      const res = feeds.parseEnergyDispatchNer393(sampleCsv);
      const nsw = res.regions.find((r) => r.id === "NSW1");
      const murraylink = res.interconnectors.find((i) => i.id === "V-S-MNSP1");
      assert.equal(res.regions.length, 1);
      assert.equal(nsw?.rrp, 82.5);
      assert.equal(nsw?.demandMw, 7150);
      assert.equal(murraylink?.mwFlow, -112.4);
    },
  ],
  [
    "REQ-PG-FEEDS-007",
    async () => {
      const res = await feeds.queryPublicSpatialTruth(
        [async () => Promise.reject(new Error("down")), async () => Promise.reject(new Error("down"))],
        ["North Kingston Rd", "Kingston Station"],
        "Kingston",
      );
      assert.equal(res.dbConnected, false);
      assert.equal(res.mode, "reference");
      assert.equal(res.matchedStation, "Kingston Station");
    },
  ],
  [
    "REQ-PG-FEEDS-008",
    () => {
      const res = feeds.decodeXmlSinglePassAndPropagateOrbit("&amp;lt;script&amp;gt;", 0);
      assert.equal(res.decodedText, "&lt;script&gt;");
      assert.equal(res.trackPoints.length, 0);
    },
  ],

  // --- PACT (3) ---
  [
    "REQ-PG-PACT-001",
    async () => {
      const truth = await pact.queryPublicTruthEndpoint({ jurisdiction: "INTL", limit: 20 });
      assert.ok(truth.items.length > 0 && truth.items.length <= 20);
      const firstId = truth.items[0]!.id;
      const found = await pact.getPublicCitationEndpoint(firstId);
      assert.ok(found && found.citation.content_digest.startsWith("sha256:"));
      const missing = await pact.getPublicCitationEndpoint("unknown-citation-id");
      assert.equal(missing, null);
    },
  ],
  [
    "REQ-PG-PACT-002",
    async () => {
      const freshProof = makeFreshSampleAuthProof();
      const valid = await pact.verifySeamManifestEndpoint({
        seam_id: "seam_alpha_beta_01",
        local_loom_ref: "loom:org-alpha",
        local_fabric_ref: "fabric:alpha",
        remote_loom_ref: "loom:org-beta",
        remote_fabric_ref: "fabric:beta",
        scope: ["citations.read"],
        status: "active",
        local_proof: freshProof,
        remote_proof: freshProof,
      });
      assert.equal(valid.statusCode, 200);

      const wildcard = await pact.verifySeamManifestEndpoint({
        seam_id: "seam_bad_wildcard",
        local_loom_ref: "loom:org-alpha",
        local_fabric_ref: "fabric:alpha",
        remote_loom_ref: "loom:org-beta",
        remote_fabric_ref: "*",
        scope: ["citations.read"],
        status: "active",
        local_proof: freshProof,
        remote_proof: freshProof,
      });
      assert.equal(wildcard.statusCode, 400);

      const sameLoom = await pact.verifySeamManifestEndpoint({
        seam_id: "seam_bad_sameloom",
        local_loom_ref: "loom:org-alpha",
        local_fabric_ref: "fabric:alpha",
        remote_loom_ref: "loom:org-alpha",
        remote_fabric_ref: "fabric:gamma",
        scope: ["citations.read"],
        status: "active",
        local_proof: freshProof,
        remote_proof: freshProof,
      });
      assert.equal(sameLoom.statusCode, 400);

      const expiredProof = await pact.verifySeamManifestEndpoint({
        seam_id: "seam_bad_proof",
        local_loom_ref: "loom:org-alpha",
        local_fabric_ref: "fabric:alpha",
        remote_loom_ref: "loom:org-beta",
        remote_fabric_ref: "fabric:beta",
        scope: ["citations.read"],
        status: "active",
        local_proof: { ...freshProof, asserted_at: "2020-01-01T00:00:00Z" },
        remote_proof: freshProof,
      });
      assert.equal(expiredProof.statusCode, 403);
    },
  ],
  [
    "REQ-PG-PACT-003",
    () => {
      const freshProof = makeFreshSampleAuthProof();
      const badPrivate = pact.validateGlobePactBoundaryPayload("seam-verify-request", { private_fabric_body: "secret" });
      assert.equal(badPrivate.statusCode, 400);
      assert.equal(badPrivate.rejectedPrivateData, true);

      const { verifier_id: _omitted, ...invalidProof } = freshProof;
      const badProof = pact.validateGlobePactBoundaryPayload("seam-verify-request", {
        seam_id: "seam_invalid_proof",
        local_loom_ref: "loom:org-alpha",
        local_fabric_ref: "fabric:alpha",
        remote_loom_ref: "loom:org-beta",
        remote_fabric_ref: "fabric:beta",
        scope: ["citations.read"],
        status: "active",
        local_proof: invalidProof,
        remote_proof: freshProof,
      });
      assert.equal(badProof.statusCode, 400);
    },
  ],

  // --- TELEOP (8) ---
  [
    "REQ-PG-TELEOP-001",
    () => {
      const embed = teleop.stepSandboxEmbodiment(REFERENCE_H1_PROFILE, 0.2, 0.1, 0.05, "/globe/embed");
      assert.equal(embed.mounted, false);
      const top = teleop.stepSandboxEmbodiment(REFERENCE_H1_PROFILE, 0.2, 0.1, 0.05, "/globe");
      assert.equal(top.mounted, true);
      assert.ok(top.vx <= REFERENCE_H1_PROFILE.maxVxMps);
    },
  ],
  [
    "REQ-PG-TELEOP-002",
    () => {
      const now = Date.now();
      const unattested = teleop.evaluateHardwareAuthGate(
        "hardware",
        "unitree-h1-01",
        {
          mandateId: "mnd_1",
          robotId: "unitree-h1-01",
          expiresAtMs: now + 60_000,
          humanAttested: false,
          maxVxMps: 0.3,
          geofenceRadiusM: 50,
        },
        now,
      );
      assert.equal(unattested.allowed, false);
      assert.equal(unattested.wireFrame.mandate_id, undefined);

      const mandateWithoutProof = teleop.evaluateHardwareAuthGate(
        "hardware",
        "unitree-h1-01",
        {
          mandateId: "mnd_1",
          robotId: "unitree-h1-01",
          expiresAtMs: now + 60_000,
          humanAttested: true,
          maxVxMps: 0.3,
          geofenceRadiusM: 50,
        },
        now,
      );
      assert.equal(mandateWithoutProof.allowed, false);

      const validWithProof = teleop.evaluateHardwareAuthGate(
        "hardware",
        "unitree-h1-01",
        {
          mandateId: "mnd_1",
          robotId: "unitree-h1-01",
          expiresAtMs: now + 60_000,
          humanAttested: true,
          authorizationProof: {
            ...makeFreshSampleAuthProof(
              now,
              computeHardwareMandatePayloadHash({
                mandateId: "mnd_1",
                robotId: "unitree-h1-01",
                maxVxMps: 0.3,
                geofenceRadiusM: 50,
              }),
            ),
            scope: "pact.apply.teleop:unitree-h1-01",
          },
          maxVxMps: 0.3,
          geofenceRadiusM: 50,
        },
        now,
      );
      assert.equal(validWithProof.allowed, true);
    },
  ],
  [
    "REQ-PG-TELEOP-003",
    () => {
      assert.equal(teleop.isStalePreReleaseEstop({ releasePendingAtMs: 10000, nowMs: 10100, cmdTs: 9950 }), true);
      assert.equal(teleop.isStalePreReleaseEstop({ releasePendingAtMs: 10000, nowMs: 10450, cmdTs: 9950 }), false);
      assert.equal(teleop.isStalePreReleaseEstop({ releasePendingAtMs: 10000, nowMs: 10020, cmdTs: 10000 }), false);
      assert.equal(teleop.isStalePreReleaseEstop({ releasePendingAtMs: 10000, nowMs: 10020, cmdTs: undefined }), false);
    },
  ],
  [
    "REQ-PG-TELEOP-004",
    () => {
      const active = teleop.evaluateDeadmanWatchdog(10_000, 10_150, 300);
      assert.equal(active.triggered, false);
      const expired = teleop.evaluateDeadmanWatchdog(10_000, 10_350, 300);
      assert.equal(expired.triggered, true);
      assert.deepEqual(expired.command.slice(0, 3), [0, 0, 0]);
    },
  ],
  [
    "REQ-PG-TELEOP-005",
    () => {
      const sanitized = teleop.sanitizeTeleopTelemetryPrivacy(
        {
          mode: "hardware",
          robot_id: "h1",
          lat: -27.12345,
          lon: 153.54321,
          estop: false,
          camera_url: "https://evil.example/cam.jpg",
        },
        true,
        REFERENCE_H1_PROFILE.sandboxOrigin,
      );
      assert.equal(sanitized.lat, REFERENCE_H1_PROFILE.sandboxOrigin.lat);
      assert.equal(sanitized.lon, REFERENCE_H1_PROFILE.sandboxOrigin.lon);
      assert.equal(sanitized.allowedCameraUrl, null);
    },
  ],
  [
    "REQ-PG-TELEOP-006",
    () => {
      const routine = teleop.applyBridgeEstopReleaseEdge(true, {
        vx: 0.2,
        vy: 0,
        yaw: 0,
        posture: "walk",
        estop: false,
        cmd_ts: 100,
      });
      assert.equal(routine.latchedEstop, true);
      assert.equal(routine.accepted, false);

      const explicit = teleop.applyBridgeEstopReleaseEdge(true, {
        vx: 0,
        vy: 0,
        yaw: 0,
        posture: "stand",
        estop: false,
        estop_release: true,
        cmd_ts: 101,
      });
      assert.equal(explicit.latchedEstop, false);
      assert.equal(explicit.accepted, true);
    },
  ],
  [
    "REQ-PG-TELEOP-007",
    () => {
      const pre = teleop.stepTeleopWsLifecycle(false, true);
      assert.equal(pre.maySendDriveHeartbeat, false);
      assert.equal(pre.wsRefPreservedUntilOnClose, true);
      const ready = teleop.stepTeleopWsLifecycle(true, false);
      assert.equal(ready.maySendDriveHeartbeat, true);
    },
  ],
  [
    "REQ-PG-TELEOP-008",
    () => {
      const badOrigin = teleop.enforceBridgeSecurityAndKinematics(
        "https://evil.example.test",
        ["https://globe.example.test"],
        0.3,
        0.3,
        0.3,
        10,
        50,
      );
      assert.equal(badOrigin.wsCloseCode, 1008);

      const diagonal = teleop.enforceBridgeSecurityAndKinematics(
        "https://globe.example.test",
        ["https://globe.example.test"],
        0.3,
        0.3,
        0.3,
        10,
        50,
      );
      assert.equal(diagonal.wsCloseCode, null);
      assert.ok(Math.hypot(diagonal.vx, diagonal.vy) <= 0.3 + 1e-9);
      assert.ok(Math.abs(diagonal.vy) <= 0.135 + 1e-9);
    },
  ],

  // --- UX (4) ---
  [
    "REQ-PG-UX-001",
    () => {
      const narrowTeleop = ux.computeResponsiveHudLayout(1040, 900, true);
      assert.equal(narrowTeleop.dockVisible, false);
      const mobile = ux.computeResponsiveHudLayout(390, 844, false);
      assert.equal(mobile.universalAxiomsAccessible, true);
      assert.ok(mobile.rects.length > 0);
    },
  ],
  [
    "REQ-PG-UX-002",
    () => {
      const ctrlC = ux.evaluateShortcutAndModalA11y({ key: "c", ctrlKey: true, metaKey: false, altKey: false }, true);
      assert.equal(ctrlC.shortcutHandled, false);
      assert.equal(ctrlC.dialogRole, "dialog");
      assert.ok(ctrlC.minTouchTargetPx >= 36);
    },
  ],
  [
    "REQ-PG-UX-003",
    () => {
      const halted = ux.handlePovCameraError("http://127.0.0.1:8080/frame.jpg", false);
      assert.equal(halted.povErrorUrl, "http://127.0.0.1:8080/frame.jpg");
      assert.equal(halted.refreshIntervalActive, false);
      const retried = ux.handlePovCameraError("http://127.0.0.1:8080/frame.jpg", true);
      assert.equal(retried.povErrorUrl, null);
      assert.equal(retried.refreshIntervalActive, true);
    },
  ],
  [
    "REQ-PG-UX-004",
    () => {
      const badIcao = ux.parseAndSerializeGlobeHash("#gv=f:INVALID_ICAO;gd:2026-12-01", true);
      assert.equal(badIcao.validFlightIcao, null);
      assert.equal(badIcao.utcImageryDate, "2026-12-01");
      assert.ok(!badIcao.serializedHash.includes("-27."));
      const goodIcao = ux.parseAndSerializeGlobeHash("#gv=f:7c1a2b;gd:2026-12-01", false);
      assert.equal(goodIcao.validFlightIcao, "7c1a2b");
    },
  ],

  // --- XSEC (3) ---
  [
    "REQ-PG-XSEC-001",
    () => {
      const def = parseCspDirectiveTokens(security.buildRouteSecurityHeaders("default", DEFAULT_SECURITY_CONFIG)["Content-Security-Policy"]).directives;
      const glb = parseCspDirectiveTokens(security.buildRouteSecurityHeaders("globe", DEFAULT_SECURITY_CONFIG)["Content-Security-Policy"]).directives;
      const wrk = parseCspDirectiveTokens(security.buildRouteSecurityHeaders("worker", DEFAULT_SECURITY_CONFIG)["Content-Security-Policy"]).directives;
      const emb = parseCspDirectiveTokens(security.buildRouteSecurityHeaders("embed", DEFAULT_SECURITY_CONFIG)["Content-Security-Policy"]).directives;
      for (const directives of [def, glb, wrk, emb]) {
        const connectSrc = directives.get("connect-src") ?? new Set<string>();
        assert.equal(connectSrc.has("wss:"), false, "Blanket wss: token is forbidden");
      }
      assert.equal(glb.get("frame-ancestors")?.has("'none'"), true);
      const wrkConnect = wrk.get("connect-src") ?? new Set<string>();
      assert.equal(wrkConnect.has("https://tiles.openfreemap.org"), true);
      for (const token of wrkConnect) {
        assert.equal(isLoopbackOrWsToken(token), false, `Forbidden WS/loopback token in worker CSP: ${token}`);
      }
      const embConnect = emb.get("connect-src") ?? new Set<string>();
      for (const token of embConnect) {
        assert.equal(isLoopbackOrWsToken(token), false, `Forbidden WS/loopback token in embed CSP: ${token}`);
      }
      assert.equal(emb.get("frame-ancestors")?.has("https://loom.example.test"), true);
    },
  ],
  [
    "REQ-PG-XSEC-002",
    async () => {
      const clean = await security.runPublicMitHygieneGate(".", { requireNamesFile: false });
      assert.equal(clean.passed, true);
      assert.equal(clean.faults.length, 0);
      const missing = await security.runPublicMitHygieneGate("__nonexistent_hygiene_target__");
      assert.equal(missing.passed, false);
      assert.ok(missing.faults.length > 0);
      assert.deepEqual(Object.keys(missing.faults[0]!).sort(), ["actual", "expected", "file", "line", "req_id"]);
      const gateFailClosed = await security.runPublicMitHygieneGate(".", {
        namesFile: null,
        requireNamesFile: true,
      });
      assert.equal(gateFailClosed.passed, false);
      assert.ok(gateFailClosed.faults.some((f) => f.req_id === "REQ-PG-XSEC-002"));
    },
  ],
  [
    "REQ-PG-XSEC-003",
    () => {
      assert.equal(security.validateExternalEntityUrl("javascript:alert(1)"), false);
      assert.equal(security.validateExternalEntityUrl("https://example.org/statute"), true);
      assert.equal(security.validateLocalCameraUrl("https://evil.example/cam.jpg"), false);
      assert.equal(security.validateLocalCameraUrl("http://127.0.0.1:8080/cam.jpg"), true);
      assert.equal(security.validateRadarHostUrl("https://untrusted.example/r.png", ["tilecache.rainviewer.com"]), false);
      assert.equal(security.validateRadarHostUrl("https://tilecache.rainviewer.com/v2/r.png", ["tilecache.rainviewer.com"]), true);
    },
  ],
]);
