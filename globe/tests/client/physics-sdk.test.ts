import assert from "node:assert/strict";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import test from "node:test";
import type {
  FluxDomain,
  FluxOverlaySpec,
  PhysicsBoundaryResolveResponse,
  PhysicsProofReceipt,
  SatVolumeSpec,
  SeamProofRequest,
  SeamProofResponse,
} from "../../src/client/fabric-overlay-types.js";
import {
  fetchOrEvaluateConservationLedger,
  fetchPhysicsBoundary,
  fetchPhysicsJwks,
  fetchStandardsPhysics,
  isPhysicsProofReceipt,
  PactPhysicsApiError,
  PHYSICS_PROOF_EVALUATOR_ID,
  postPhysicsCounterfactual,
  postSeamProof,
} from "../../src/client/physics-client.js";
import {
  buildConfidentialSeamDemoVisuals,
  buildSyntheticTwoFabricSeamRequest,
  CONFIDENTIAL_SEAM_ALL_CHECKS,
  executeConfidentialSeamDemo,
  SYNTHETIC_SEAM_DEMO_LOCATION,
} from "../../src/client/physics-seam-demo.js";
import {
  buildFluxOverlayBuffers,
  buildSatVolumeBuffers,
  checkSat3dClash,
  filterFluxOverlaysAtTime,
  filterSatVolumesAtTime,
  FLUX_DOMAIN_PROFILES,
  pickFluxOverlayRay,
  pickSatVolumeRay,
  SAT_STATUS_STYLES,
} from "../../src/client/physics-visuals.js";
import { DEFAULT_SUBSURFACE_MODE_STATE } from "../../src/client/subsurface-math.js";
import { STAGE4_CSP_TEST_CONFIG } from "../../src/gates/csp-gate.js";
import { createGlobeServer } from "../../src/server/app.js";
import { PACT_PHYSICS_THEOREMS } from "../../src/slices/solar/lean-proofs-manifest.js";
import { GLOBE_PACKAGE_ROOT } from "../acceptance/gherkin-runner.js";

const SAFE_DEFAULTS = {
  assetClass: "substation" as const,
  windGustMs: 42,
  ambientTempC: 34,
  faultCurrentKa: 6,
  soilResistivityOhmM: 80,
};

async function withServer(fn: (baseUrl: string) => Promise<void>): Promise<void> {
  const server = createGlobeServer({ securityConfig: STAGE4_CSP_TEST_CONFIG });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const addr = server.address() as AddressInfo;
    await fn(`http://127.0.0.1:${addr.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
}

test("3D SAT & 4D Temporal Clash Detection: axis-aligned, rotated 15-axis OBB, deep underground (-8500 m), and temporal disjointness", () => {
  const baseLon = 153.025;
  const baseLat = -27.47;

  // 1. Overlapping boxes at -150 m underground
  const boxA: SatVolumeSpec = {
    id: "corridor-hv-a",
    centerLon: baseLon,
    centerLat: baseLat,
    centerElevM: -150,
    halfExtentsM: [25, 25, 10],
    status: "corridor",
  };
  const boxBOverlap: SatVolumeSpec = {
    id: "corridor-water-b",
    centerLon: baseLon + 0.0002, // ~19.7 m East (< 50 m sum of half-extents)
    centerLat: baseLat,
    centerElevM: -150,
    halfExtentsM: [25, 25, 10],
    status: "clash",
  };
  const overlapRes = checkSat3dClash(boxA, boxBOverlap);
  assert.equal(overlapRes.clashed, true);
  assert.equal(overlapRes.spatialSeparated, false);
  assert.equal(overlapRes.temporalDisjoint, false);
  assert.equal(overlapRes.separatingAxis, null);
  assert.ok(overlapRes.penetrationDepthM > 10 && overlapRes.penetrationDepthM < 35);
  assert.equal(overlapRes.theoremId, "lean4:physics:geometry4d:sat_3d_separated_implies_disjoint");

  // 2. Vertically separated underground corridors (Z axis at -8500 m vs -8540 m)
  const deepUpper: SatVolumeSpec = {
    id: "deep-upper",
    centerLon: baseLon,
    centerLat: baseLat,
    centerElevM: -8_500,
    halfExtentsM: [40, 40, 12],
  };
  const deepLower: SatVolumeSpec = {
    id: "deep-lower",
    centerLon: baseLon,
    centerLat: baseLat,
    centerElevM: -8_540,
    halfExtentsM: [40, 40, 12],
  };
  const deepZRes = checkSat3dClash(deepUpper, deepLower);
  assert.equal(deepZRes.clashed, false);
  assert.equal(deepZRes.spatialSeparated, true);
  assert.equal(deepZRes.separatingAxis, "z");
  assert.ok(Math.abs(deepZRes.minimumSeparationM - 16) < 0.5, `Expected ~16 m Z gap, got ${deepZRes.minimumSeparationM}`);

  // 3. Separated along East (X)
  const eastBox: SatVolumeSpec = {
    id: "east-sep",
    centerLon: baseLon + 0.001, // ~98.6 m East at -27.47 deg lat
    centerLat: baseLat,
    centerElevM: -150,
    halfExtentsM: [20, 20, 10],
  };
  const xSepRes = checkSat3dClash(boxA, eastBox);
  assert.equal(xSepRes.clashed, false);
  assert.equal(xSepRes.spatialSeparated, true);
  assert.equal(xSepRes.separatingAxis, "x");
  assert.ok(xSepRes.minimumSeparationM > 40);

  // 4. Rotated 45° OBB separation where naive axis-aligned boxes would overlap diagonally
  // Each rotated 20x20 square has half-diagonal 28.28m, so offsetting (22m, 22m) has center dist 31.11m
  // which is strictly greater than 20*cos(0)+20*cos(0)? Wait: along the 45° normal (1/sqrt2, 1/sqrt2),
  // proj of (22,22) = 31.11m; if halfExtentsM = [14, 14, 10] rotated 45°, half-proj = 14m each -> sum 28m < 31.11m!
  // Meanwhile naive AABB half-extent of 45° square is 14*sqrt(2) = 19.8m -> sum 39.6m > 22m (AABB overlaps in X & Y!).
  const rotA: SatVolumeSpec = {
    id: "obb-rot-a",
    centerLon: baseLon,
    centerLat: baseLat,
    centerElevM: -50,
    halfExtentsM: [14, 14, 10],
    headingDeg: 45,
  };
  const metersPerDegLat = 111_195;
  const metersPerDegLon = metersPerDegLat * Math.cos((baseLat * Math.PI) / 180);
  const rotB: SatVolumeSpec = {
    id: "obb-rot-b",
    centerLon: baseLon + 22 / metersPerDegLon,
    centerLat: baseLat + 22 / metersPerDegLat,
    centerElevM: -50,
    halfExtentsM: [14, 14, 10],
    headingDeg: 45,
  };
  const rotRes = checkSat3dClash(rotA, rotB);
  assert.equal(rotRes.clashed, false, "Exact 15-axis OBB SAT must separate diagonally offset 45° boxes");
  assert.equal(rotRes.spatialSeparated, true);
  assert.equal(rotRes.separatingAxis, "obb");
  assert.ok(rotRes.minimumSeparationM > 2.5 && rotRes.minimumSeparationM < 4.0);

  // 5. 4D Temporal Window Disjointness (overlapping in space, disjoint in time)
  const phase1: SatVolumeSpec = {
    ...boxA,
    id: "phase-1-trench",
    visibleFrom: "2026-01-01T00:00:00Z",
    visibleUntil: "2028-12-31T23:59:59Z",
  };
  const phase2: SatVolumeSpec = {
    ...boxA,
    id: "phase-2-trench",
    visibleFrom: "2030-01-01T00:00:00Z",
    visibleUntil: "2034-12-31T23:59:59Z",
  };
  const tempDisjoint = checkSat3dClash(phase1, phase2);
  assert.equal(tempDisjoint.clashed, false);
  assert.equal(tempDisjoint.temporalDisjoint, true);
  assert.equal(tempDisjoint.separatingAxis, "time");
  assert.equal(tempDisjoint.theoremId, "lean4:physics:geometry4d:corridor_4d_time_disjoint_no_collision");

  // Explicit timestamp check: active vs inactive
  const atMid = checkSat3dClash(phase1, phase2, "2027-06-01T00:00:00Z");
  assert.equal(atMid.clashed, false);
  assert.equal(atMid.temporalDisjoint, true);
  assert.equal(atMid.theoremId, "lean4:physics:geometry4d:corridor_4d_time_disjoint_no_collision");

  // Every theoremId emitted by checkSat3dClash must resolve 1:1 in PACT_PHYSICS_THEOREMS
  const manifestIds = new Set(PACT_PHYSICS_THEOREMS.map((t) => t.id));
  for (const res of [overlapRes, deepZRes, xSepRes, rotRes, tempDisjoint, atMid]) {
    assert.equal(
      manifestIds.has(res.theoremId),
      true,
      `checkSat3dClash emitted unverified theoremId '${res.theoremId}' missing from PACT_PHYSICS_THEOREMS`,
    );
  }

  // Overlapping temporal windows at active timestamp -> spatial clash detected
  const phase1b: SatVolumeSpec = {
    ...boxA,
    id: "phase-1b-trench",
    visibleFrom: "2027-01-01T00:00:00Z",
    visibleUntil: "2031-01-01T00:00:00Z",
  };
  const bothActive = checkSat3dClash(phase1, phase1b, "2028-01-01T00:00:00Z");
  assert.equal(bothActive.clashed, true);
  assert.equal(bothActive.temporalDisjoint, false);
});

test("Physical Flux Overlays: all 5 domains build WebGL2 pulse buffers, support -10,000 m negative Z, depthClip picking, and 4D filtering", () => {
  const domains: readonly FluxDomain[] = ["electrons", "heat", "fluid", "molecules", "photons"];
  const seenSpeeds = new Set<number>();

  for (const domain of domains) {
    const profile = FLUX_DOMAIN_PROFILES[domain];
    assert.ok(profile.primaryColor.startsWith("#"));
    seenSpeeds.add(profile.defaultPulseSpeed);

    const spec: FluxOverlaySpec = {
      id: `flux-${domain}`,
      domain,
      positions: [
        [153.02, -27.47, -2_500],
        [153.03, -27.47, -6_000],
        [153.04, -27.465, -10_000],
      ],
      radiusM: 18,
      magnitude: 240,
      unit: profile.defaultUnit,
    };
    const buffers = buildFluxOverlayBuffers(spec, { datumOffsetM: 0, verticalExaggeration: 2 });
    assert.ok(buffers !== null, `Expected buffers for ${domain}`);
    assert.equal(buffers.domain, domain);
    assert.equal(buffers.vertexData.length, buffers.vertexCount * 12);
    assert.ok(buffers.triangleIndices.length > 0);
    assert.ok(buffers.totalLengthM > 5_000);

    // Raw elevation attribute (offset +10) preserves exact negative depth down to -10,000 m
    const lastVertRawElev = buffers.vertexData[(buffers.vertexCount - 1) * 12 + 10]!;
    assert.ok(Math.abs(lastVertRawElev - -10_000) < 1e-2, `Expected -10000 m raw elev, got ${lastVertRawElev}`);

    // Arc-cycle coordinate (offset +11) increases monotonically from 0 along the path
    const startCycle = buffers.vertexData[11]!;
    const endCycle = buffers.vertexData[(buffers.vertexCount - 1) * 12 + 11]!;
    assert.equal(startCycle, 0);
    assert.ok(endCycle > 1, `Expected positive arcCycle along path, got ${endCycle}`);

    // Ray picking aimed directly at the anchor-relative midpoint hits cleanly
    const midIdx = Math.floor(buffers.centerlineGeo.length / 2);
    const midPt = {
      x: buffers.centerlineLocalKm[midIdx * 3]!,
      y: buffers.centerlineLocalKm[midIdx * 3 + 1]!,
      z: buffers.centerlineLocalKm[midIdx * 3 + 2]!,
    };
    const hit = pickFluxOverlayRay({ x: midPt.x, y: midPt.y, z: midPt.z + 2 }, { x: 0, y: 0, z: -1 }, buffers, 0.05, null);
    assert.ok(hit !== null, `Expected ray hit on flux conduit ${domain}`);
    assert.ok(hit.elevM < -2_000 && hit.elevM > -10_001);
    assert.ok((hit.measuredDepthM ?? 0) > 0);

    // Depth clip above -1000 m must exclude the deep conduit hit
    const clipped = pickFluxOverlayRay(
      { x: midPt.x, y: midPt.y, z: midPt.z + 2 },
      { x: 0, y: 0, z: -1 },
      buffers,
      0.05,
      { minElevM: -1_000, maxElevM: 500 },
    );
    assert.equal(clipped, null, "Depth clip must filter out flux hits outside [minElevM, maxElevM]");
  }

  assert.equal(seenSpeeds.size, 5, "All 5 flux domains must have distinct characteristic pulse speeds");

  // 4D temporal window filtering
  const timedFlux: readonly FluxOverlaySpec[] = [
    {
      id: "flux-stage-1",
      domain: "electrons",
      positions: [
        [153.0, -27.5, -100],
        [153.01, -27.5, -100],
      ],
      visibleFrom: "2026-01-01T00:00:00Z",
      visibleUntil: "2029-12-31T00:00:00Z",
    },
    {
      id: "flux-hidden",
      domain: "heat",
      positions: [
        [153.0, -27.5, -100],
        [153.01, -27.5, -100],
      ],
      visible: false,
    },
  ];
  assert.deepEqual(
    filterFluxOverlaysAtTime(timedFlux, "2027-06-01T00:00:00Z").map((f) => f.id),
    ["flux-stage-1"],
  );
  assert.deepEqual(
    filterFluxOverlaysAtTime(timedFlux, "2032-06-01T00:00:00Z").map((f) => f.id),
    [],
  );
});

test("3D SAT Volume X-Ray Geometry: builds 24-vertex OBB buffers, wireframe edges, underground picking, and depthClip", () => {
  const vol: SatVolumeSpec = {
    id: "sat-underground-corridor",
    centerLon: 153.025,
    centerLat: -27.47,
    centerElevM: -4_200,
    halfExtentsM: [120, 45, 25],
    headingDeg: 35,
    status: "proved",
    xray: true,
    wireframe: true,
    visibleFrom: "2026-01-01T00:00:00Z",
    visibleUntil: "2035-01-01T00:00:00Z",
  };
  const buffers = buildSatVolumeBuffers(vol, DEFAULT_SUBSURFACE_MODE_STATE);
  assert.ok(buffers !== null);
  assert.equal(buffers.vertexCount, 24);
  assert.equal(buffers.vertexData.length, 24 * 11);
  assert.equal(buffers.triangleIndices.length, 36);
  assert.equal(buffers.wireframeIndices.length, 24);
  assert.equal(buffers.status, "proved");
  assert.deepEqual(buffers.wireRgba, SAT_STATUS_STYLES.proved.wireRgba);
  assert.equal(buffers.rawElevMinM, -4_225);
  assert.equal(buffers.rawElevMaxM, -4_175);

  // Ray through anchor-relative origin (0,0,0) along -axisUp hits cleanly
  const rayOrigin = { x: buffers.axisUp.x * 1.5, y: buffers.axisUp.y * 1.5, z: buffers.axisUp.z * 1.5 };
  const rayDir = { x: -buffers.axisUp.x, y: -buffers.axisUp.y, z: -buffers.axisUp.z };
  const hit = pickSatVolumeRay(rayOrigin, rayDir, buffers, null);
  assert.ok(hit !== null);
  assert.ok(hit.elevM >= -4_226 && hit.elevM <= -4_174);

  // Off-target ray misses
  const miss = pickSatVolumeRay(
    { x: buffers.axisEast.x * 5, y: buffers.axisEast.y * 5, z: buffers.axisEast.z * 5 },
    rayDir,
    buffers,
    null,
  );
  assert.equal(miss, null);

  // Depth clip excludes -4200 m box when clip is [-500, 500]
  const clipped = pickSatVolumeRay(rayOrigin, rayDir, buffers, { minElevM: -500, maxElevM: 500 });
  assert.equal(clipped, null);

  // Temporal filtering
  assert.equal(filterSatVolumesAtTime([vol], "2028-05-01T00:00:00Z").length, 1);
  assert.equal(filterSatVolumesAtTime([vol], "2038-05-01T00:00:00Z").length, 0);
});

test("Physics HTTP Client: URL construction, validation, and typed PactPhysicsApiError handling", async () => {
  // Invalid latitude fails client-side cleanly before calling fetch
  await assert.rejects(
    () => fetchPhysicsBoundary("https://pact.example.test", { lat: 95, lon: 150 }),
    (err: unknown) => err instanceof PactPhysicsApiError && err.status === 400 && err.code === "physics_resolve.invalid_lat",
  );

  // HTTP 400 error payload parsed into PactPhysicsApiError
  await assert.rejects(
    () =>
      postPhysicsCounterfactual(
        "https://pact.example.test/",
        { assetClass: "substation", parameters: { windGustMs: 999 } },
        {
          fetchImpl: async (url, init) => {
            assert.equal(url, "https://pact.example.test/api/globe/physics/verify");
            assert.equal(init?.method, "POST");
            assert.equal(init?.headers?.["Content-Type"], "application/json");
            return {
              ok: false,
              status: 400,
              json: async () => ({
                error: { code: "physics_verify.invalid_parameter", message: "windGustMs out of bounds" },
              }),
            };
          },
        },
      ),
    (err: unknown) =>
      err instanceof PactPhysicsApiError &&
      err.status === 400 &&
      err.code === "physics_verify.invalid_parameter" &&
      err.message.includes("out of bounds"),
  );
});

test("Physics SDK Live E2E: resolve, counterfactual PROVED -> REJECTED transition, RFC #133 seam proof, standards overlay & conservation ledger", async () => {
  await withServer(async (baseUrl) => {
    // 1. Resolve boundary conditions
    const resolved = await fetchPhysicsBoundary(baseUrl, {
      lat: -27.47,
      lon: 153.025,
      elevM: 12,
      t: "2026-12-15T00:00:00Z",
    });
    assert.equal(resolved.leanCompatible, true);
    assert.ok(resolved.openHoldPoints.length >= 2);
    assert.ok(resolved.intervals.windGustMs.hiApprox > 0);

    // 2. Counterfactual PROVED with safe baseline slider values
    const proved = await postPhysicsCounterfactual(baseUrl, {
      assetClass: SAFE_DEFAULTS.assetClass,
      parameters: {
        windGustMs: SAFE_DEFAULTS.windGustMs,
        ambientTempC: SAFE_DEFAULTS.ambientTempC,
        faultCurrentKa: SAFE_DEFAULTS.faultCurrentKa,
        soilResistivityOhmM: SAFE_DEFAULTS.soilResistivityOhmM,
      },
    });
    assert.equal(proved.verdict, "PROVED");
    assert.equal(proved.statutorySignOffRequired, true);
    assert.equal(proved.executionAuthorised, false);
    assert.ok(proved.checks.length >= 6);
    assert.equal(proved.checks.every((c) => c.status === "PROVED"), true);

    // 3. Counterfactual REJECTED when sliders are stressed past physical limits
    const rejected = await postPhysicsCounterfactual(baseUrl, {
      assetClass: "substation",
      parameters: {
        windGustMs: 96,
        ambientTempC: 58,
        faultCurrentKa: 28,
        soilResistivityOhmM: 220,
      },
    });
    assert.equal(rejected.verdict, "REJECTED");
    assert.equal(rejected.statutorySignOffRequired, true);
    assert.equal(rejected.executionAuthorised, false);
    const byId = new Map(rejected.checks.map((c) => [c.id, c]));
    assert.equal(byId.get("wind_structural_fos")?.status, "REJECTED");
    assert.equal(byId.get("dry_cooling_second_law")?.status, "REJECTED");
    assert.equal(byId.get("ieee80_epr_step_touch")?.status, "REJECTED");
    assert.ok((byId.get("wind_structural_fos")?.unmodelledFailureModes.length ?? 0) > 0);

    // 4. RFC #133 Seam Proof
    const seamReq: SeamProofRequest = {
      requestId: "req-sdk-seam-0001",
      proposedRevisionDigest: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      opaqueScopeRef: "scope:fabric-a-to-fabric-b:boundary",
      seamId: "seam:corridor-01",
      fabricABoundary: {
        envelopeId: "env-a",
        aabb: { minX: 0, minY: 0, minZ: -50, maxX: 50, maxY: 50, maxZ: 20 },
        faultCurrentKa: 6,
        gridResistanceOhm: 0.5,
        stepTouchLimitV: 1500,
      },
      fabricBBoundary: {
        envelopeId: "env-b",
        aabb: { minX: 120, minY: 0, minZ: -50, maxX: 180, maxY: 50, maxZ: 20 },
      },
      checks: ["sat_3d_clash", "epr_step_touch"],
      verificationLevel: "cryptographic",
    };
    const receipt = await postSeamProof(baseUrl, seamReq);
    assert.equal(receipt.profile, "pact.mediated.impact-assessment/v0.1");
    assert.equal(receipt.verdict, "no_impact_confirmed");
    assert.equal(receipt.authorises_execution, false);
    assert.equal(receipt.exposes_interior_design, false);

    // 5. Standards-to-Physics Overlay
    const standards = await fetchStandardsPhysics(baseUrl);
    assert.equal(standards.statutorySignOffRequired, true);
    assert.ok(standards.bindings.length >= 5);
    assert.ok(standards.bindings.every((b) => b.unmodelledFailureModes.length > 0 && b.physicalLaw.theoremId.startsWith("lean4:physics:")));

    // 6. Conservation Ledger (GET reference + POST violation)
    const refLedger = await fetchOrEvaluateConservationLedger(baseUrl);
    assert.equal(refLedger.conservationStatus, "PROVED");
    assert.ok(refLedger.totals.tonnesCu > 0);

    const badLedger = await fetchOrEvaluateConservationLedger(baseUrl, {
      assets: [
        {
          assetId: "bad-energy-asset",
          name: "Synthetic Energy Violation",
          region: "QLD1",
          materials: [{ materialId: "CopperETP", massTonnes: 10 }],
          waterStreams: { intakeKlYr: 0, makeupKlYr: 0, evaporationKlYr: 0, dischargeKlYr: 0 },
          energyStreams: { powerInMw: 100, powerOutMw: 95, powerLossMw: 10 },
        },
      ],
    });
    assert.equal(badLedger.conservationStatus, "VIOLATED");
    assert.ok(badLedger.violations.some((v) => v.law === "FIRST_LAW_ENERGY"));
  });
});

test("Confidential Boundary Seam Proof (RFC #133): buildSyntheticTwoFabricSeamRequest, zero interior exposure, 6 checks, and live clear vs perturbed transition", async () => {
  const clearReq = buildSyntheticTwoFabricSeamRequest("clear");
  const perturbedReq = buildSyntheticTwoFabricSeamRequest("perturbed");
  const locatedReq = buildSyntheticTwoFabricSeamRequest("clear", {
    lat: -23.8,
    lon: 151.1,
    elevM: 18,
    t: "2026-12-15T00:00:00Z",
  });

  // 1. All 6 fence-line physical checks must be requested in both scenarios
  assert.deepEqual(clearReq.checks, [...CONFIDENTIAL_SEAM_ALL_CHECKS]);
  assert.deepEqual(perturbedReq.checks, [...CONFIDENTIAL_SEAM_ALL_CHECKS]);
  assert.equal(clearReq.checks.length, 6);
  assert.equal(clearReq.location, undefined);
  assert.deepEqual(locatedReq.location, {
    lat: -23.8,
    lon: 151.1,
    elevM: 18,
    t: "2026-12-15T00:00:00Z",
  });

  // 2. Recursive check confirming ZERO interior / proprietary keys exist anywhere in the payloads
  const forbiddenRe = /(interior|proprietary|private|secret|cad|bim|rack|schematic|equipment|mesh|vertic)/i;
  const walkKeys = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) walkKeys(item);
      return;
    }
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      assert.equal(forbiddenRe.test(k), false, `Forbidden interior/proprietary key '${k}' found in Seam request`);
      walkKeys(v);
    }
  };
  walkKeys(clearReq);
  walkKeys(perturbedReq);
  walkKeys(locatedReq);

  // 3. Live end-to-end execution through executeConfidentialSeamDemo (runConfidentialSeamDemo core)
  await withServer(async (baseUrl) => {
    const satCalls: (readonly SatVolumeSpec[])[] = [];
    const fluxCalls: (readonly FluxOverlaySpec[])[] = [];
    const flyCalls: { readonly lat: number; readonly lon: number }[] = [];

    const host = {
      postSeamProof: (req: SeamProofRequest): Promise<SeamProofResponse> => postSeamProof(baseUrl, req),
      setSatVolumes: (vols: readonly SatVolumeSpec[]) => {
        satCalls.push(vols);
      },
      setFluxOverlays: (ovs: readonly FluxOverlaySpec[]) => {
        fluxCalls.push(ovs);
      },
      flyToSite: (loc: { readonly lat: number; readonly lon: number }) => {
        flyCalls.push(loc);
      },
    };

    const clearDemo = await executeConfidentialSeamDemo(host, { scenario: "clear" });
    assert.equal(clearDemo.scenario, "clear");
    assert.equal(clearDemo.receipt.verdict, "no_impact_confirmed");
    assert.equal(clearDemo.receipt.exposes_interior_design, false);
    assert.equal(clearDemo.receipt.authorises_execution, false);
    assert.equal(clearDemo.receipt.checks.length, 6);
    assert.equal(clearDemo.receipt.checks.every((c) => c.status === "PROVED"), true);
    assert.equal(clearDemo.satVolumes.length, 3);
    assert.equal(clearDemo.satVolumes[0]?.status, "proved");
    assert.equal(clearDemo.satVolumes[1]?.status, "corridor");
    assert.equal(clearDemo.fluxOverlays.length, 3);
    assert.deepEqual(
      clearDemo.fluxOverlays.map((f) => f.domain),
      ["electrons", "heat", "fluid"],
    );
    assert.equal(flyCalls.length, 1);
    assert.equal(flyCalls[0]?.lat, SYNTHETIC_SEAM_DEMO_LOCATION.lat);

    // Every SAT volume & flux overlay must compile cleanly into WebGL2 buffers
    for (const vol of clearDemo.satVolumes) {
      const buf = buildSatVolumeBuffers(vol, DEFAULT_SUBSURFACE_MODE_STATE);
      assert.ok(buf !== null, `Expected valid WebGL2 SAT buffers for ${vol.id}`);
    }
    for (const fl of clearDemo.fluxOverlays) {
      const buf = buildFluxOverlayBuffers(fl, DEFAULT_SUBSURFACE_MODE_STATE);
      assert.ok(buf !== null, `Expected valid WebGL2 flux buffers for ${fl.id}`);
    }

    // Perturbed scenario (-8 m / +12 kA) flips live to impact_identified + red clash SAT volumes
    const perturbedDemo = await executeConfidentialSeamDemo(host, { scenario: "perturbed" });
    assert.equal(perturbedDemo.scenario, "perturbed");
    assert.equal(perturbedDemo.receipt.verdict, "impact_identified");
    assert.equal(perturbedDemo.receipt.exposes_interior_design, false);
    assert.equal(perturbedDemo.receipt.authorises_execution, false);
    assert.equal(perturbedDemo.receipt.checks.length, 6);
    assert.equal(perturbedDemo.receipt.checks.every((c) => c.status === "REJECTED"), true);
    assert.equal(perturbedDemo.satVolumes.every((v) => v.status === "clash"), true);
    assert.ok(satCalls.length >= 4);
    assert.ok(fluxCalls.length >= 4);

    // Visual builder responds cleanly to explicit impact_identified verdict override
    const clashVisuals = buildConfidentialSeamDemoVisuals("clear", { lat: -23.8, lon: 151.1 }, "impact_identified");
    assert.equal(clashVisuals.satVolumes.every((v) => v.status === "clash"), true);
  });
});

test("PhysicsProofReceipt contract, Design Extreme vs Climatology type compatibility, and fetchPhysicsJwks client", async () => {
  const validReceipt: PhysicsProofReceipt = {
    receiptVersion: "pact-physics-receipt/v1",
    evaluator: PHYSICS_PROOF_EVALUATOR_ID,
    leanVersion: "4.36.0",
    oleanManifestDigest: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    sourceBundleDigest: "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    theoremIds: ["lean4:physics:geometry4d:cross_seam_confidential_boundary_clearance"],
    inputDigest: "sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
    outputDigest: "sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
    verdict: "no_impact_confirmed",
    executionAuthorised: false,
    statutorySignOffRequired: true,
    issuedAt: "2026-12-15T00:00:00.000Z",
    alg: "ES256",
    signingKeyId: "pact-physics-k1",
    keyTrustMode: "ephemeral-process-key",
    signature: "ZmFrZS1pZWVlLXAxMzYzLXNpZ25hdHVyZQ",
  };
  assert.equal(isPhysicsProofReceipt(validReceipt), true);

  // Fail-closed rejection on wrong evaluator or executionAuthorised=true
  assert.equal(isPhysicsProofReceipt({ ...validReceipt, evaluator: "live-lean4-subprocess" }), false);
  assert.equal(isPhysicsProofReceipt({ ...validReceipt, executionAuthorised: true }), false);
  assert.equal(isPhysicsProofReceipt(null), false);

  // Backwards-compatible PhysicsBoundaryResolveResponse supports both Climatology + Design Extreme + dataSources
  const mockResolve: PhysicsBoundaryResolveResponse = {
    resolvedAt: "2026-12-15T00:00:00.000Z",
    location: { lat: -23.8, lon: 151.1, elevM: 18, t: "2026-12-15T00:00:00.000Z" },
    windRegion: "AS/NZS 1170.2 Region C (Cyclonic)",
    lithologyPrior: "Regional Alluvial (Prior)",
    sizingBasis: "design-extreme-0.4pct-50yr-ari",
    intervals: {
      windGustMs: { lo: ["59", "1"], hi: ["69", "1"], loApprox: 59, hiApprox: 69 },
      dryBulbC: { lo: ["403", "10"], hi: ["425", "10"], loApprox: 40.3, hiApprox: 42.5 },
      climatologyDryBulbC: { lo: ["271", "10"], hi: ["356", "10"], loApprox: 27.1, hiApprox: 35.6 },
      designExtremeDryBulbC: { lo: ["403", "10"], hi: ["425", "10"], loApprox: 40.3, hiApprox: 42.5 },
      designExtremeWetBulbC: { lo: ["265", "10"], hi: ["295", "10"], loApprox: 26.5, hiApprox: 29.5 },
      wetBulbC: { lo: ["265", "10"], hi: ["295", "10"], loApprox: 26.5, hiApprox: 29.5 },
      solarIrradianceWm2: { lo: ["800", "1"], hi: ["950", "1"], loApprox: 800, hiApprox: 950 },
      distanceToCoastKm: { lo: ["12", "1"], hi: ["15", "1"], loApprox: 12, hiApprox: 15 },
      corrosionClass: "C4",
      seismicPgaG: { lo: ["6", "100"], hi: ["11", "100"], loApprox: 0.06, hiApprox: 0.11 },
      soilResistivityOhmM: { lo: ["25", "1"], hi: ["250", "1"], loApprox: 25, hiApprox: 250 },
      terrainSlopeDeg: { lo: ["0", "1"], hi: ["5", "1"], loApprox: 0, hiApprox: 5 },
    },
    dataSources: {
      climate: { mode: "live", provider: "Open-Meteo ERA5 Archive", observationWindow: "2016-2025" },
      terrain: { mode: "prior-fallback", provider: "Terrarium DEM Prior" },
      corridors: { mode: "prior-fallback", provider: "Curated Public AU Corridors" },
    },
    openHoldPoints: [],
    corridors: { electricity: [], gas: [], water: [], environmental: [] },
    leanCompatible: true,
    attribution: "Synthetic Test",
  };
  assert.ok((mockResolve.intervals.designExtremeDryBulbC?.loApprox ?? 0) >= 40.0);
  assert.ok((mockResolve.intervals.climatologyDryBulbC?.hiApprox ?? 0) < (mockResolve.intervals.designExtremeDryBulbC?.loApprox ?? 0));

  // fetchPhysicsJwks parses valid NIST P-256 JWK response
  const jwks = await fetchPhysicsJwks("https://pact.example.test/", {
    fetchImpl: async (url, init) => {
      assert.equal(url, "https://pact.example.test/api/globe/physics/jwks");
      assert.equal(init?.method, "GET");
      return {
        ok: true,
        status: 200,
        json: async () => ({
          keyTrustMode: "ephemeral-process-key",
          keys: [{ kty: "EC", crv: "P-256", kid: "pact-physics-k1", alg: "ES256", use: "sig", x: "abc", y: "def" }],
        }),
      };
    },
  });
  assert.equal(jwks.keys.length, 1);
  assert.equal(jwks.keys[0]?.crv, "P-256");

  // fetchPhysicsJwks rejects malformed non-JWKS payload cleanly
  await assert.rejects(
    () =>
      fetchPhysicsJwks("https://pact.example.test", {
        fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ unexpected: true }) }),
      }),
    (err: unknown) => err instanceof PactPhysicsApiError && err.code === "physics_jwks.malformed_payload",
  );
});

test("Built ESM SDK bundle exports physics SDK hooks, checkSat3dClash, and strict zero-innerHTML / zero periodic-table tab hygiene", async () => {
  const clientSdkPath = path.join(GLOBE_PACKAGE_ROOT, "dist", "client", "pact-globe-sdk.js");
  assert.equal(fs.existsSync(clientSdkPath), true, `Missing browser ESM SDK bundle: ${clientSdkPath}`);
  const mod = (await import(`file://${clientSdkPath.replace(/\\/g, "/")}`)) as Record<string, unknown>;
  for (const fnName of [
    "checkSat3dClash",
    "buildFluxOverlayBuffers",
    "buildSatVolumeBuffers",
    "pickFluxOverlayRay",
    "pickSatVolumeRay",
    "fetchPhysicsBoundary",
    "fetchPhysicsJwks",
    "isPhysicsProofReceipt",
    "postPhysicsCounterfactual",
    "postSeamProof",
    "fetchStandardsPhysics",
    "fetchOrEvaluateConservationLedger",
    "buildSyntheticTwoFabricSeamRequest",
    "buildConfidentialSeamDemoVisuals",
    "executeConfidentialSeamDemo",
    "PactPhysicsApiError",
  ]) {
    assert.equal(typeof mod[fnName], "function", `Expected SDK bundle export '${fnName}'`);
  }
  assert.equal(mod["PHYSICS_PROOF_EVALUATOR_ID"], "deterministic-bigint-interval-mirror-of-lean4-theorem");

  for (const rel of [
    "physics-visuals.ts",
    "physics-seam-demo.ts",
    "physics-client.ts",
    "physics-drawer.ts",
    "sdk.ts",
    "globe-app.ts",
  ]) {
    const src = fs.readFileSync(path.join(GLOBE_PACKAGE_ROOT, "src", "client", rel), "utf8");
    assert.equal(/\binnerHTML\b/.test(src), false, `Forbidden innerHTML in ${rel}`);
    assert.equal(/periodic[- ]table/i.test(src), false, `No gimmick periodic-table tab allowed in ${rel}`);
    assert.equal(/sgr\s*a\*/i.test(src), false, `No parked Sgr A* UI allowed in ${rel}`);
  }
});
