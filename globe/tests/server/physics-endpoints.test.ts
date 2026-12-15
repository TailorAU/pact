import assert from "node:assert/strict";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import test from "node:test";
import { STAGE4_CSP_TEST_CONFIG } from "../../src/gates/csp-gate.js";
import { createGlobeServer } from "../../src/server/app.js";
import {
  PINNED_LEAN_MANIFEST_BINDING,
  verifyPhysicsProofReceipt,
  type ConservationLedgerResponse,
  type CounterfactualVerifyResponse,
  type PhysicsJwksDocument,
  type PhysicsResolveResponse,
  type SeamProofReceipt,
  type StandardsPhysicsResponse,
} from "../../src/slices/physics/index.js";
import { GLOBE_PACKAGE_ROOT } from "../acceptance/gherkin-runner.js";

async function withServer(
  run: (base: string) => Promise<void>,
  demOverride?: { elevationM: number; reliefM: number },
): Promise<void> {
  const server = createGlobeServer({
    securityConfig: STAGE4_CSP_TEST_CONFIG,
    ...(demOverride
      ? {
          telemetryHandlers: {
            demProfile: async (req) => ({
              mode: "live",
              fetchedAt: "2026-12-15T00:00:00.000Z",
              samples: [
                { index: 0, distanceM: 0, lon: req.points[0]![0], lat: req.points[0]![1], elevationM: demOverride.elevationM },
                { index: 1, distanceM: 55, lon: req.points[0]![0], lat: req.points[0]![1], elevationM: demOverride.elevationM + demOverride.reliefM / 2 },
                { index: 2, distanceM: 110, lon: req.points[1]![0], lat: req.points[1]![1], elevationM: demOverride.elevationM + demOverride.reliefM },
              ],
              summary: {
                totalDistanceM: 110,
                minElevM: demOverride.elevationM,
                maxElevM: demOverride.elevationM + demOverride.reliefM,
                reliefM: demOverride.reliefM,
                startElevM: demOverride.elevationM,
                endElevM: demOverride.elevationM + demOverride.reliefM,
                sampleCount: 3,
                zoomUsed: 12,
              },
              attribution: "Test DEM",
            }),
          },
        }
      : {}),
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
}

test("GET /api/globe/catalog registers all 5 physics APIs and GET /api/globe/proofs serves both PactSolarPhysics and PactPhysics", async () => {
  await withServer(async (base) => {
    const catRes = await fetch(`${base}/api/globe/catalog`);
    assert.equal(catRes.status, 200);
    const catalog = (await catRes.json()) as {
      feeds: readonly { id: string; path: string; method: string; group: string; cors: string }[];
    };
    const expectedIds = [
      ["physicsResolve", "/api/globe/physics/resolve"],
      ["physicsSeamProof", "/api/globe/physics/seam-proof"],
      ["physicsStandards", "/api/globe/physics/standards"],
      ["physicsVerify", "/api/globe/physics/verify"],
      ["physicsLedger", "/api/globe/physics/ledger"],
      ["physicsJwks", "/api/globe/physics/jwks"],
    ] as const;
    for (const [id, path] of expectedIds) {
      const entry = catalog.feeds.find((f) => f.id === id);
      assert.ok(entry, `Catalog missing ${id}`);
      assert.equal(entry.path, path);
      assert.equal(entry.cors, "*");
    }

    // Proofs default includes pactPhysics alongside PactSolarPhysics
    const proofsRes = await fetch(`${base}/api/globe/proofs`);
    assert.equal(proofsRes.status, 200);
    const proofsJson = (await proofsRes.json()) as {
      suite: string;
      totalTheorems: number;
      oleanManifestDigest: string;
      sourceBundleDigest: string;
      pactPhysics: { suite: string; elementCount: number; conservationModules: readonly string[]; totalTheorems: number };
    };
    assert.equal(proofsJson.suite, "PactSolarPhysics");
    assert.equal(proofsJson.totalTheorems, 39);
    assert.equal(proofsJson.oleanManifestDigest, PINNED_LEAN_MANIFEST_BINDING.oleanManifestDigest);
    assert.equal(proofsJson.sourceBundleDigest, PINNED_LEAN_MANIFEST_BINDING.sourceBundleDigest);
    assert.equal(proofsJson.pactPhysics.suite, "PactPhysics");
    assert.equal(proofsJson.pactPhysics.elementCount, 118);
    assert.deepEqual(proofsJson.pactPhysics.conservationModules, [
      "Mass",
      "Thermo",
      "Mechanics",
      "ElectroMag",
      "Geometry4D",
    ]);

    // Suite filter for PactPhysics + domain filter also exposes Lean manifest digests
    const ppRes = await fetch(`${base}/api/globe/proofs?suite=PactPhysics&domain=electromag`);
    assert.equal(ppRes.status, 200);
    const ppJson = (await ppRes.json()) as {
      suite: string;
      totalTheorems: number;
      oleanManifestDigest: string;
      sourceBundleDigest: string;
      domains: Record<string, number>;
    };
    assert.equal(ppJson.suite, "PactPhysics");
    assert.equal(ppJson.oleanManifestDigest, PINNED_LEAN_MANIFEST_BINDING.oleanManifestDigest);
    assert.equal(ppJson.sourceBundleDigest, PINNED_LEAN_MANIFEST_BINDING.sourceBundleDigest);
    assert.ok(ppJson.totalTheorems >= 3);
    assert.equal(ppJson.domains["electromag"], ppJson.totalTheorems);

    // Invalid suite or domain rejected 400
    assert.equal((await fetch(`${base}/api/globe/proofs?suite=Bogus`)).status, 400);
    assert.equal((await fetch(`${base}/api/globe/proofs?suite=PactPhysics&domain=bogus`)).status, 400);
  });
});

test("Feature 2: GET & POST /api/globe/physics/resolve returns certified rational intervals, Hold Points, DEM slope, and AU corridors", async () => {
  await withServer(
    async (base) => {
      // GET coastal QLD point (daytime)
      const res = await fetch(`${base}/api/globe/physics/resolve?lat=-23.84&lon=151.26&t=2026-12-15T02:00:00Z`);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("access-control-allow-origin"), "*");
      const data = (await res.json()) as PhysicsResolveResponse;
      assert.equal(data.leanCompatible, true);
      assert.equal(data.location.elevM, 45);
      assert.ok(data.intervals.windGustMs.loApprox >= 59, "Expected Region C cyclonic wind gust");
      assert.ok(data.intervals.solarIrradianceWm2.loApprox > 500, "Expected daytime solar irradiance");
      assert.ok(["C4", "C5", "CX"].includes(data.intervals.corrosionClass));
      assert.ok(data.intervals.terrainSlopeDeg.hiApprox > 2, "Expected live DEM slope from mocked handler");

      // Mandatory open geotechnical/coastal Hold Points
      const hpIds = new Set(data.openHoldPoints.map((hp) => hp.id));
      assert.equal(hpIds.has("HP-SOIL-RHO"), true);
      assert.equal(hpIds.has("HP-GEOTECH-PGA"), true);
      assert.equal(hpIds.has("HP-COAST-CORR"), true);
      for (const hp of data.openHoldPoints) {
        assert.equal(hp.status, "OPEN");
      }

      // Public AU corridors resolved
      assert.ok(data.corridors.electricity.length > 0);
      assert.ok(data.corridors.gas.length > 0);
      assert.ok(data.corridors.environmental.length > 0);

      // POST works identically
      const postRes = await fetch(`${base}/api/globe/physics/resolve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lat: -27.47, lon: 153.03, elevM: 18, t: "2026-12-15T02:00:00Z" }),
      });
      assert.equal(postRes.status, 200);
      const postData = (await postRes.json()) as PhysicsResolveResponse;
      assert.equal(postData.location.elevM, 18);

      // Validation errors (400 / 405 / 415)
      assert.equal((await fetch(`${base}/api/globe/physics/resolve?lat=999&lon=150`)).status, 400);
      assert.equal((await fetch(`${base}/api/globe/physics/resolve?lat=-27&lon=153&lat=-28`)).status, 400);
      assert.equal((await fetch(`${base}/api/globe/physics/resolve?lat=-27&lon=153&extra=1`)).status, 400);
      assert.equal((await fetch(`${base}/api/globe/physics/resolve`, { method: "DELETE" })).status, 405);
      assert.equal(
        (
          await fetch(`${base}/api/globe/physics/resolve`, {
            method: "POST",
            headers: { "Content-Type": "text/plain" },
            body: "lat=-27",
          })
        ).status,
        415,
      );
    },
    { elevationM: 42, reliefM: 6 },
  );
});

test("Feature 3: POST /api/globe/physics/seam-proof emits RFC #133 receipts and fails closed on proprietary interior smuggling", async () => {
  await withServer(async (base) => {
    const validBase = {
      requestId: "req-seam-0001",
      proposedRevisionDigest: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      opaqueScopeRef: "scope-seam-north-01",
      seamId: "seam:fabric-a:fabric-b",
      fabricABoundary: {
        envelopeId: "env-fabric-a-01",
        aabb: { minX: 0, minY: 0, minZ: 0, maxX: 50, maxY: 40, maxZ: 12 },
        faultCurrentKa: 8,
        gridResistanceOhm: 0.4,
        runoffVolumeM3: 100,
        bundCapacityM3: 130,
        soundPowerLevelDba: 92,
        boundaryDistanceM: 120,
        exhaustTempC: 55,
        ambientTempC: 35,
        plumeDilutionRatio: 12,
        sourceTempK: 700,
        emissivity: 0.85,
        viewFactor: 0.04,
      },
      fabricBBoundary: {
        envelopeId: "env-fabric-b-01",
        aabb: { minX: 60, minY: 0, minZ: 0, maxX: 110, maxY: 40, maxZ: 12 },
        stepTouchLimitV: 1500,
        noiseLimitDba: 50,
        maxDeltaTC: 3.0,
        radiantFluxLimitKwM2: 4.7,
      },
      checks: [
        "sat_3d_clash",
        "epr_step_touch",
        "stormwater_containment",
        "noise_contour",
        "thermal_plume",
        "radiant_heat_flux",
      ],
    };

    const okRes = await fetch(`${base}/api/globe/physics/seam-proof`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(validBase),
    });
    assert.equal(okRes.status, 200);
    const receipt = (await okRes.json()) as SeamProofReceipt;
    assert.equal(receipt.profile, "pact.mediated.impact-assessment/v0.1");
    assert.equal(receipt.verdict, "no_impact_confirmed");
    assert.equal(receipt.impact_status, "no_impact_confirmed");
    assert.equal(receipt.coverage_status, "complete");
    assert.equal(receipt.authorises_execution, false);
    assert.equal(receipt.exposes_interior_design, false);
    assert.match(receipt.canonical_digest, /^sha256:[0-9a-f]{64}$/);
    assert.equal(receipt.checks.length, 6);
    for (const c of receipt.checks) {
      assert.equal(c.status, "PROVED");
    }

    // 4D time-windowed non-overlap: overlapping 3D AABB but disjoint timeWindow -> PROVED
    const timeDisjointRes = await fetch(`${base}/api/globe/physics/seam-proof`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...validBase,
        fabricABoundary: {
          envelopeId: "env-a",
          aabb: { minX: 0, minY: 0, minZ: 0, maxX: 50, maxY: 50, maxZ: 10 },
          timeWindow: { visibleFrom: "2026-01-01T00:00:00Z", visibleUntil: "2026-06-01T00:00:00Z" },
        },
        fabricBBoundary: {
          envelopeId: "env-b",
          aabb: { minX: 25, minY: 25, minZ: 0, maxX: 75, maxY: 75, maxZ: 10 },
          timeWindow: { visibleFrom: "2026-07-01T00:00:00Z", visibleUntil: "2026-12-01T00:00:00Z" },
        },
        checks: ["sat_3d_clash"],
      }),
    });
    assert.equal(timeDisjointRes.status, 200);
    const timeDisjointReceipt = (await timeDisjointRes.json()) as SeamProofReceipt;
    assert.equal(timeDisjointReceipt.verdict, "no_impact_confirmed");
    assert.equal(
      timeDisjointReceipt.checks[0]?.theoremId,
      "lean4:physics:geometry4d:corridor_4d_time_disjoint_no_collision",
    );

    // Overlapping 3D without disjoint time -> impact_identified
    const clashRes = await fetch(`${base}/api/globe/physics/seam-proof`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...validBase,
        fabricBBoundary: {
          ...validBase.fabricBBoundary,
          aabb: { minX: 40, minY: 0, minZ: 0, maxX: 90, maxY: 40, maxZ: 12 },
        },
        checks: ["sat_3d_clash"],
      }),
    });
    assert.equal(clashRes.status, 200);
    const clashReceipt = (await clashRes.json()) as SeamProofReceipt;
    assert.equal(clashReceipt.verdict, "impact_identified");
    assert.equal(clashReceipt.checks[0]?.status, "REJECTED");

    // RFC #133 fail-closed: structural verificationLevel NEVER emits no_impact_confirmed
    const structRes = await fetch(`${base}/api/globe/physics/seam-proof`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...validBase, verificationLevel: "structural" }),
    });
    assert.equal(structRes.status, 200);
    const structReceipt = (await structRes.json()) as SeamProofReceipt;
    assert.equal(structReceipt.verdict, "unconfirmed");
    assert.equal(structReceipt.coverage_status, "unconfirmed");

    // RFC #133 Impact Quantum: withheld verdict & withheld evidence
    const withheldRes = await fetch(`${base}/api/globe/physics/seam-proof`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...validBase,
        permittedQuantum: {
          verdict: "withheld",
          likelihood: "withheld",
          severity: "withheld",
          cost: "withheld",
          schedule: "withheld",
          evidence: "withheld",
        },
      }),
    });
    assert.equal(withheldRes.status, 200);
    const withheldReceipt = (await withheldRes.json()) as SeamProofReceipt;
    assert.equal(withheldReceipt.verdict, "unconfirmed");
    assert.equal(withheldReceipt.checks.length, 0);

    // Adversarial smuggling of proprietary interior fields MUST fail closed & never echo secret payload!
    const secretMarker = "TOP-SECRET-INTERIOR-CAD-BLUEPRINT-999";
    const smuggledPayloads = [
      { ...validBase, interiorGeometry: { secret: secretMarker } },
      { ...validBase, fabricABoundary: { ...validBase.fabricABoundary, privateAssets: [secretMarker] } },
      { ...validBase, fabricBBoundary: { ...validBase.fabricBBoundary, subVolumes: [{ id: secretMarker }] } },
      { ...validBase, fabricABoundary: { ...validBase.fabricABoundary, rackLayout: secretMarker } },
      { ...validBase, fabricABoundary: { ...validBase.fabricABoundary, unexpectedField: secretMarker } },
    ];
    for (const bad of smuggledPayloads) {
      const r = await fetch(`${base}/api/globe/physics/seam-proof`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(bad),
      });
      assert.equal(r.status, 400);
      const text = await r.text();
      assert.equal(text.includes("seam_proof.proprietary_interior_rejected"), true);
      assert.equal(text.includes(secretMarker), false, "Must NEVER echo smuggled proprietary data");
    }

    // Method & media-type enforcement
    assert.equal((await fetch(`${base}/api/globe/physics/seam-proof`)).status, 405);
    assert.equal(
      (
        await fetch(`${base}/api/globe/physics/seam-proof`, {
          method: "POST",
          headers: { "Content-Type": "text/plain" },
          body: "{}",
        })
      ).status,
      415,
    );
  });
});

test("Feature 4: GET /api/globe/physics/standards and /api/globe/graph expose standards-to-physics bindings with RPEQ sign-off", async () => {
  await withServer(async (base) => {
    const res = await fetch(`${base}/api/globe/physics/standards`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
    const body = (await res.json()) as StandardsPhysicsResponse;
    assert.ok(body.count >= 8);
    assert.equal(body.statutorySignOffRequired, true);
    assert.match(body.statutoryRole, /RPEQ/);

    for (const b of body.bindings) {
      assert.ok(b.physicalLaw.theoremId.startsWith("lean4:physics:"));
      assert.ok(b.unmodelledFailureModes.length >= 2);
      assert.equal(b.statutorySignOffRequired, true);
      assert.match(b.statutoryRole, /RPEQ/);
    }

    // Filtered query
    const windRes = await fetch(`${base}/api/globe/physics/standards?code=1170.2`);
    assert.equal(windRes.status, 200);
    const windBody = (await windRes.json()) as StandardsPhysicsResponse;
    assert.equal(windBody.count, 1);
    assert.equal(windBody.bindings[0]?.standardCode, "AS/NZS 1170.2");
    assert.equal(windBody.bindings[0]?.unmodelledFailureModes.includes("aeroelastic flutter"), true);

    // Invalid query rejected
    assert.equal((await fetch(`${base}/api/globe/physics/standards?bogus=1`)).status, 400);
    assert.equal((await fetch(`${base}/api/globe/physics/standards?code=1&code=2`)).status, 400);

    // /api/globe/graph Z-truth enrichment preserves 20 nodes and attaches standardsPhysicsBindings
    const graphRes = await fetch(`${base}/api/globe/graph`);
    assert.equal(graphRes.status, 200);
    const graphJson = (await graphRes.json()) as {
      snapshot: { groundNodes: readonly unknown[]; universalAxioms: readonly unknown[] };
      metadata: Record<string, { standardsPhysicsBindings?: readonly { standardCode: string }[] }>;
    };
    assert.equal(graphJson.snapshot.groundNodes.length + graphJson.snapshot.universalAxioms.length, 20);
    const nerBindings = graphJson.metadata["urn:pact:legislation:au:ner-3-9-3"]?.standardsPhysicsBindings ?? [];
    assert.ok(nerBindings.length >= 2, "Expected NER 3.9.3 Z-truth node enriched with standardsPhysicsBindings");
    const epActBindings = graphJson.metadata["urn:pact:legislation:au-qld:ep-act-1994"]?.standardsPhysicsBindings ?? [];
    assert.ok(epActBindings.length >= 2, "Expected QLD EP Act Z-truth node enriched with standardsPhysicsBindings");
  });
});

test("Feature 5: POST /api/globe/physics/verify proves/rejects counterfactuals and blocks injection/oversized fuzz payloads", async () => {
  await withServer(async (base) => {
    // 1. Passing counterfactual with location auto-resolution
    const passRes = await fetch(`${base}/api/globe/physics/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        assetClass: "data_center",
        location: { lat: -27.47, lon: 153.03, t: "2026-12-15T02:00:00Z" },
        parameters: {
          designWindGustMs: 75,
          fluidTempC: 60,
          faultCurrentKa: 5,
          gridResistanceOhm: 0.4,
          voltageV: 800,
          loadPowerKw: 400,
          conductorResistanceOhm: 0.04,
          separationM: 6,
          requiredClearanceM: 3,
        },
      }),
    });
    assert.equal(passRes.status, 200);
    const passData = (await passRes.json()) as CounterfactualVerifyResponse;
    assert.equal(passData.verdict, "PROVED");
    assert.equal(passData.checks.length, 7);
    assert.equal(passData.statutorySignOffRequired, true);
    assert.equal(passData.executionAuthorised, false);
    assert.ok(passData.openHoldPoints.some((hp) => hp.id === "HP-SOIL-RHO"));

    // 2. Second Law Clausius violation (ambientTempC 58 > fluidTempC 55) -> REJECTED
    const failRes = await fetch(`${base}/api/globe/physics/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        assetClass: "data_center",
        parameters: {
          ambientTempC: 58,
          fluidTempC: 55,
          windGustMs: 95,
          designWindGustMs: 65,
        },
      }),
    });
    assert.equal(failRes.status, 200);
    const failData = (await failRes.json()) as CounterfactualVerifyResponse;
    assert.equal(failData.verdict, "REJECTED");
    assert.equal(failData.checks.find((c) => c.id === "dry_cooling_second_law")?.status, "REJECTED");
    assert.equal(failData.checks.find((c) => c.id === "wind_structural_fos")?.status, "REJECTED");

    // 3. Adversarial injection & fuzzing attacks -> 400 / 413
    const attackBodies = [
      JSON.stringify({ assetClass: "substation; rm -rf /", parameters: {} }),
      JSON.stringify({ assetClass: "$(whoami)", parameters: {} }),
      JSON.stringify({ assetClass: "data_center", parameters: { windGustMs: 999999 } }),
      JSON.stringify({ assetClass: "data_center", parameters: { eval: "process.exit(1)" } }),
      JSON.stringify({ assetClass: "data_center", extraRootProp: true, parameters: {} }),
      '{"assetClass":"data_center","__proto__":{"polluted":true},"parameters":{}}',
      "{not valid json",
    ];
    for (const raw of attackBodies) {
      const r = await fetch(`${base}/api/globe/physics/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: raw,
      });
      assert.equal(r.status, 400, `Expected 400 for attack payload: ${raw}`);
    }

    // 4. Oversized payload > 32 KiB -> 413
    const hugeBody = JSON.stringify({
      assetClass: "generic",
      parameters: {},
      pad: "A".repeat(40_000),
    });
    const tooLarge = await fetch(`${base}/api/globe/physics/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: hugeBody,
    });
    assert.equal(tooLarge.status, 413);
  });
});

test("Feature 6: GET & POST /api/globe/physics/ledger verifies conservation laws and fails closed on non-conserving claims", async () => {
  await withServer(async (base) => {
    // 1. GET synthetic reference multi-site rollup
    const refRes = await fetch(`${base}/api/globe/physics/ledger`);
    assert.equal(refRes.status, 200);
    assert.equal(refRes.headers.get("access-control-allow-origin"), "*");
    const refData = (await refRes.json()) as ConservationLedgerResponse;
    assert.equal(refData.mode, "reference");
    assert.equal(refData.conservationStatus, "PROVED");
    assert.equal(refData.violations.length, 0);
    assert.ok(refData.totals.tonnesCu > 0);
    assert.ok(refData.totals.tonnesSteel > 0);
    assert.ok(refData.totals.tonnesAl > 0);
    assert.ok(refData.totals.tonnesConcrete > 0);
    assert.ok(refData.totals.totalLossMw > 0);
    assert.ok(refData.totals.embodiedCo2eTonnes > 0);
    assert.equal(refData.totals.zeroWaterCoolingAssets, 2);

    // 2. POST violating stoichiometry (sum w_i = 0.9 != 1) -> VIOLATED
    const badStoichRes = await fetch(`${base}/api/globe/physics/ledger`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        assets: [
          {
            assetId: "asset-bad-stoich",
            name: "Bad Stoichiometry Asset",
            region: "AU-QLD",
            materials: [
              {
                materialId: "CarbonSteel",
                massTonnes: 100,
                compositionOverride: [
                  { symbol: "Fe", massFraction: 0.85 },
                  { symbol: "C", massFraction: 0.05 },
                ],
              },
            ],
            waterStreams: { intakeKlYr: 0, makeupKlYr: 0, evaporationKlYr: 0, dischargeKlYr: 0 },
            energyStreams: { powerInMw: 10, powerOutMw: 9, powerLossMw: 1 },
          },
        ],
      }),
    });
    assert.equal(badStoichRes.status, 200);
    const badStoich = (await badStoichRes.json()) as ConservationLedgerResponse;
    assert.equal(badStoich.conservationStatus, "VIOLATED");
    assert.equal(badStoich.violations.some((v) => v.law === "STOICHIOMETRY_CLOSURE"), true);

    // 3. POST perpetual motion (powerOutMw > powerInMw) & Carnot violation -> VIOLATED
    const badEnergyRes = await fetch(`${base}/api/globe/physics/ledger`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        assets: [
          {
            assetId: "asset-perpetual-motion",
            name: "Perpetual Motion Claim",
            region: "AU-NSW",
            materials: [{ materialId: "CopperETP", massTonnes: 20 }],
            waterStreams: { intakeKlYr: 100, makeupKlYr: 0, evaporationKlYr: 40, dischargeKlYr: 10 },
            energyStreams: {
              powerInMw: 50,
              powerOutMw: 60,
              powerLossMw: 0,
              hotTempK: 400,
              coldTempK: 300,
            },
            circularity: {
              virginInputTonnes: 100,
              recycledInputTonnes: 20,
              recoveredOutputTonnes: 90,
              landfillOutputTonnes: 10,
            },
          },
        ],
      }),
    });
    assert.equal(badEnergyRes.status, 200);
    const badEnergy = (await badEnergyRes.json()) as ConservationLedgerResponse;
    assert.equal(badEnergy.conservationStatus, "VIOLATED");
    const violationLaws = new Set(badEnergy.violations.map((v) => v.law));
    assert.equal(violationLaws.has("FIRST_LAW_ENERGY"), true);
    assert.equal(violationLaws.has("SECOND_LAW_CARNOT"), true);
    assert.equal(violationLaws.has("WATER_MASS_BALANCE"), true);
    assert.equal(violationLaws.has("CIRCULARITY_MASS_BALANCE"), true);

    // 4. Unknown material rejected 400
    const badMatRes = await fetch(`${base}/api/globe/physics/ledger`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        assets: [
          {
            assetId: "asset-unknown-mat",
            name: "Unobtanium",
            region: "AU-QLD",
            materials: [{ materialId: "Unobtanium999", massTonnes: 10 }],
            waterStreams: { intakeKlYr: 0, makeupKlYr: 0, evaporationKlYr: 0, dischargeKlYr: 0 },
            energyStreams: { powerInMw: 10, powerOutMw: 9, powerLossMw: 1 },
          },
        ],
      }),
    });
    assert.equal(badMatRes.status, 400);
  });
});

test("Hardening: /api/globe/physics/jwks + signed ES256 proofReceipt on /verify & /seam-proof + seam-proof location auto-resolution", async () => {
  const manifestPath = path.join(GLOBE_PACKAGE_ROOT, "proofs", "olean-manifest.json");
  const manifestJson = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Record<string, unknown>;

  await withServer(async (base) => {
    // 1. Fetch public ES256 JWKS
    const jwksRes = await fetch(`${base}/api/globe/physics/jwks`);
    assert.equal(jwksRes.status, 200);
    assert.equal(jwksRes.headers.get("access-control-allow-origin"), "*");
    const jwks = (await jwksRes.json()) as PhysicsJwksDocument;
    assert.equal(jwks.keys.length, 1);
    assert.equal(jwks.keys[0]?.kty, "EC");
    assert.equal(jwks.keys[0]?.crv, "P-256");
    assert.equal(jwks.keys[0]?.alg, "ES256");
    assert.equal(jwks.keyTrustMode, "ephemeral-process-key");
    assert.equal(jwks.oleanManifestDigest, PINNED_LEAN_MANIFEST_BINDING.oleanManifestDigest);

    // 2. /api/globe/physics/resolve at (-23.8, 151.1) returns designExtremeDryBulbC >= 40 C + HP-CLIMATE-SITE-MET
    const resResolve = await fetch(`${base}/api/globe/physics/resolve?lat=-23.8&lon=151.1&t=2026-12-15T02:00:00Z`);
    assert.equal(resResolve.status, 200);
    const resolved = (await resResolve.json()) as PhysicsResolveResponse;
    assert.equal(resolved.sizingBasis, "design-extreme-0.4pct-50yr-ari");
    assert.ok(resolved.intervals.designExtremeDryBulbC.loApprox >= 40.0);
    assert.ok(resolved.intervals.climatologyDryBulbC.hiApprox < resolved.intervals.designExtremeDryBulbC.loApprox);
    assert.deepEqual(resolved.intervals.dryBulbC, resolved.intervals.designExtremeDryBulbC);
    assert.equal(resolved.openHoldPoints.some((hp) => hp.id === "HP-CLIMATE-SITE-MET"), true);
    assert.equal(resolved.dataSources.climate.mode, "prior-fallback");

    // 3. POST /api/globe/physics/verify attaches valid ES256 proofReceipt verified against /jwks + manifest
    const verifyRes = await fetch(`${base}/api/globe/physics/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        assetClass: "data_center",
        location: { lat: -23.8, lon: 151.1, t: "2026-12-15T02:00:00Z" },
        parameters: { fluidTempC: 42 },
      }),
    });
    assert.equal(verifyRes.status, 200);
    const verifyJson = (await verifyRes.json()) as CounterfactualVerifyResponse;
    assert.equal(verifyJson.verdict, "REJECTED", "fluidTempC=42 must REJECT under designExtremeDryBulbC >= 40.3 C");
    assert.ok(verifyJson.proofReceipt, "Expected signed proofReceipt on /verify response");
    const verifyCheck = verifyPhysicsProofReceipt(verifyJson.proofReceipt, jwks, {
      manifest: manifestJson,
      fullResponse: verifyJson as unknown as Record<string, unknown>,
    });
    assert.equal(verifyCheck.valid, true, JSON.stringify(verifyCheck.errors));

    // Tampered verify response fails outputDigest check
    const tamperedVerify = verifyPhysicsProofReceipt(verifyJson.proofReceipt, jwks, {
      manifest: manifestJson,
      fullResponse: { ...(verifyJson as unknown as Record<string, unknown>), verdict: "PROVED" },
    });
    assert.equal(tamperedVerify.valid, false);

    // 4. POST /api/globe/physics/seam-proof with optional location auto-resolves design-extreme ambient + attaches ES256 proofReceipt
    const seamRes = await fetch(`${base}/api/globe/physics/seam-proof`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        requestId: "req-seam-loc-001",
        proposedRevisionDigest: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
        opaqueScopeRef: "scope-seam-loc-01",
        seamId: "seam:fabric-a:fabric-b",
        location: { lat: -23.8, lon: 151.1, t: "2026-12-15T02:00:00Z" },
        fabricABoundary: {
          envelopeId: "env-fabric-a-loc",
          aabb: { minX: 0, minY: 0, minZ: 0, maxX: 50, maxY: 40, maxZ: 12 },
          exhaustTempC: 60,
          plumeDilutionRatio: 10,
          sourceTempK: 700,
          emissivity: 0.85,
          viewFactor: 0.04,
        },
        fabricBBoundary: {
          envelopeId: "env-fabric-b-loc",
          aabb: { minX: 60, minY: 0, minZ: 0, maxX: 110, maxY: 40, maxZ: 12 },
          maxDeltaTC: 3.0,
          radiantFluxLimitKwM2: 4.7,
        },
        checks: ["sat_3d_clash", "thermal_plume", "radiant_heat_flux"],
      }),
    });
    assert.equal(seamRes.status, 200);
    const seamJson = (await seamRes.json()) as SeamProofReceipt;
    assert.equal(seamJson.verdict, "no_impact_confirmed");
    assert.equal(seamJson.exposes_interior_design, false);
    assert.equal(seamJson.authorises_execution, false);
    assert.ok(seamJson.resolved_boundary_context);
    assert.ok(seamJson.resolved_boundary_context.designExtremeDryBulbC.loApprox >= 40.0);
    assert.ok(seamJson.resolved_boundary_context.openHoldPoints.some((hp) => hp.id === "HP-CLIMATE-SITE-MET"));
    // Verify thermal_plume used designExtremeDryBulbC.hi (>=42.5 C -> deltaT = (60 - 42.5)/10 = 1.75 K, NOT (60 - 35)/10 = 2.5 K)
    const plumeChk = seamJson.checks.find((c) => c.check === "thermal_plume");
    assert.ok(plumeChk && plumeChk.lhsInterval.hiApprox <= 1.8, `Expected design-extreme deltaT <= 1.8 K, got ${plumeChk?.lhsInterval.hiApprox}`);

    assert.ok(seamJson.proofReceipt, "Expected signed proofReceipt on /seam-proof response");
    const seamCheck = verifyPhysicsProofReceipt(seamJson.proofReceipt, jwks, {
      manifest: manifestJson,
      fullResponse: seamJson as unknown as Record<string, unknown>,
    });
    assert.equal(seamCheck.valid, true, JSON.stringify(seamCheck.errors));

    // 5. Proprietary interior smuggling inside location rejected fail-closed (400, 0 echo)
    const leakMarker = "SECRET-INTERIOR-LOCATION-DATA-777";
    const smuggleLocRes = await fetch(`${base}/api/globe/physics/seam-proof`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        requestId: "req-seam-loc-002",
        proposedRevisionDigest: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
        opaqueScopeRef: "scope-seam-loc-02",
        seamId: "seam:fabric-a:fabric-b",
        location: { lat: -23.8, lon: 151.1, interiorCad: leakMarker },
        fabricABoundary: { envelopeId: "env-a", aabb: { minX: 0, minY: 0, minZ: 0, maxX: 10, maxY: 10, maxZ: 10 } },
        fabricBBoundary: { envelopeId: "env-b", aabb: { minX: 20, minY: 0, minZ: 0, maxX: 30, maxY: 10, maxZ: 10 } },
        checks: ["sat_3d_clash"],
      }),
    });
    assert.equal(smuggleLocRes.status, 400);
    const smuggleText = await smuggleLocRes.text();
    assert.equal(smuggleText.includes("seam_proof.proprietary_interior_rejected"), true);
    assert.equal(smuggleText.includes(leakMarker), false);
  });
});
