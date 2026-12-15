import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { GLOBE_PACKAGE_ROOT } from "../acceptance/gherkin-runner.js";
import {
  buildReferenceConservationLedger,
  CERTIFIED_MATERIALS,
  CODATA_2022,
  CODATA_2022_CATALOG,
  computeGalvanicPotentialDeltaV,
  computeResistivityAtTempK,
  createPhysicsReceiptSigner,
  evaluatePhysicsCounterfactual,
  evaluateSeamBoundaryProof,
  getCertifiedMaterial,
  getElementBySymbol,
  getElementByZ,
  IUPAC_ELEMENTS,
  loadLeanManifestBinding,
  parseSeamProofRequest,
  PHYSICS_RECEIPT_EVALUATOR,
  PINNED_LEAN_MANIFEST_BINDING,
  Q_ONE,
  qDiv,
  qEq,
  qFromDecimalString,
  qFromInt,
  qFromNumber,
  qGt,
  qLe,
  qMul,
  qToNumber,
  qiAdd,
  qiContains,
  qiDiv,
  qiFromNumbers,
  qiLog10,
  qiMul,
  qiPoint,
  qiPowNat,
  qiSq,
  qiSqrt,
  qiSub,
  resolveBoundaryConditions,
  SEAM_PROOF_CHECKS,
  serializeQInterval,
  STANDARDS_PHYSICS_BINDINGS,
  verifyPhysicsProofReceipt,
  verifyStoichiometricClosure,
} from "../../src/slices/physics/index.js";
import {
  buildLeanProofSuiteManifest,
  buildPactPhysicsSuiteManifest,
  PACT_PHYSICS_DOMAINS,
  PACT_PHYSICS_THEOREMS,
} from "../../src/slices/solar/lean-proofs-manifest.js";

test("Exact BigInt rational interval arithmetic preserves soundness and outward rounding", () => {
  const a = qiFromNumbers(-3, 2);
  const b = qiFromNumbers(4, 5);

  const sum = qiAdd(a, b);
  assert.equal(qEq(sum.lo, qFromInt(1)), true);
  assert.equal(qEq(sum.hi, qFromInt(7)), true);

  const diff = qiSub(a, b);
  assert.equal(qEq(diff.lo, qFromInt(-8)), true);
  assert.equal(qEq(diff.hi, qFromInt(-2)), true);

  const prod = qiMul(a, b);
  assert.equal(qEq(prod.lo, qFromInt(-15)), true);
  assert.equal(qEq(prod.hi, qFromInt(10)), true);

  // Tight squaring across zero: [-3, 2]^2 = [0, 9]
  const sq = qiSq(a);
  assert.equal(qEq(sq.lo, qFromInt(0)), true);
  assert.equal(qEq(sq.hi, qFromInt(9)), true);

  // Zero-straddling division rejected fail-closed
  assert.throws(() => qiDiv(b, a), /zero-straddling/i);

  // Certified outward-rounded sqrt: lo^2 <= 2 <= hi^2
  const sqrt2 = qiSqrt(qiPoint(qFromInt(2)));
  assert.equal(qLe(qMul(sqrt2.lo, sqrt2.lo), qFromInt(2)), true);
  assert.equal(qLe(qFromInt(2), qMul(sqrt2.hi, sqrt2.hi)), true);
  assert.ok(Math.abs(qToNumber(sqrt2.lo) - Math.SQRT2) < 1e-8);

  // Certified outward-rounded log10
  const log1 = qiLog10(qiPoint(Q_ONE));
  assert.equal(qiContains(log1, qFromInt(0)), true);
  const log100 = qiLog10(qiPoint(qFromInt(100)));
  assert.equal(qiContains(log100, qFromInt(2)), true);
  const log2 = qiLog10(qiPoint(qFromInt(2)));
  assert.ok(qToNumber(log2.lo) <= Math.LOG10E * Math.LN2);
  assert.ok(qToNumber(log2.hi) >= Math.LOG10E * Math.LN2);
  assert.throws(() => qiLog10(qiPoint(qFromInt(0))), /strictly positive/i);

  // Serialized QInterval is lossless JSON
  const ser = serializeQInterval(sqrt2);
  assert.equal(typeof ser.lo[0], "string");
  assert.equal(typeof ser.lo[1], "string");
  assert.ok(Number.isFinite(ser.loApprox));
  assert.ok(Number.isFinite(ser.hiApprox));
});

test("CODATA 2022 exact identities hold in BigInt rational intervals", () => {
  assert.equal(CODATA_2022_CATALOG.length, 11);

  // R = N_A * k_B exact
  const rComputed = qiMul(CODATA_2022.NA, CODATA_2022.kB);
  assert.equal(qEq(rComputed.lo, CODATA_2022.R.lo), true);
  assert.equal(qEq(rComputed.hi, CODATA_2022.R.hi), true);

  // F = N_A * e exact
  const fComputed = qiMul(CODATA_2022.NA, CODATA_2022.e);
  assert.equal(qEq(fComputed.lo, CODATA_2022.F.lo), true);
  assert.equal(qEq(fComputed.hi, CODATA_2022.F.hi), true);

  // 1 ∈ c^2 * mu_0 * epsilon_0
  const emProduct = qiMul(qiMul(qiPowNat(CODATA_2022.c, 2), CODATA_2022.mu0), CODATA_2022.epsilon0);
  assert.equal(qiContains(emProduct, Q_ONE), true, "Expected 1 ∈ c^2 * mu_0 * epsilon_0");

  // Exact standard gravity g = 980665 / 100000
  assert.equal(qEq(CODATA_2022.g.lo, qFromDecimalString("9.80665")), true);
});

test("Universal Matter Kernel contains all 118 IUPAC elements (Z=1..118) with positive atomic masses and galvanic/resistivity laws", () => {
  assert.equal(IUPAC_ELEMENTS.length, 118);
  const seenSymbols = new Set<string>();
  for (let z = 1; z <= 118; z += 1) {
    const el = getElementByZ(z);
    assert.ok(el, `Missing element Z=${z}`);
    assert.equal(el.atomicNumber, z);
    assert.equal(seenSymbols.has(el.symbol), false, `Duplicate symbol ${el.symbol}`);
    seenSymbols.add(el.symbol);
    assert.equal(qGt(el.atomicMassGmol, qFromInt(0)), true, `Non-positive atomic mass on Z=${z}`);
    assert.equal(getElementBySymbol(el.symbol)?.atomicNumber, z);
  }

  // Galvanic corrosion risk: |E°(Cu) - E°(Al)| > 0.30 V, |E°(Cu) - E°(Cu)| === 0
  const cu = getElementBySymbol("Cu")!;
  const al = getElementBySymbol("Al")!;
  const cuAlDelta = computeGalvanicPotentialDeltaV(cu, al)!;
  assert.equal(qGt(cuAlDelta, qFromDecimalString("0.30")), true);
  const cuCuDelta = computeGalvanicPotentialDeltaV(cu, cu)!;
  assert.equal(qEq(cuCuDelta, qFromInt(0)), true);

  // Metal resistivity monotonicity with temperature
  const rho20 = computeResistivityAtTempK(cu, qiPoint(qFromDecimalString("293.15")))!;
  const rho80 = computeResistivityAtTempK(cu, qiPoint(qFromDecimalString("353.15")))!;
  assert.equal(qGt(rho80.lo, rho20.hi), true);
});

test("Certified materials enforce exact stoichiometric closure (sum w_i === 1), LiFePO4 Faraday capacity, and soil Hold Points", () => {
  assert.ok(CERTIFIED_MATERIALS.length >= 18);
  for (const mat of CERTIFIED_MATERIALS) {
    const closure = verifyStoichiometricClosure(mat.stoichiometry.map((s) => s.massFraction));
    assert.equal(
      closure.conserved,
      true,
      `Material ${mat.id} stoichiometry sum failed: residual ${closure.residual[0]}/${closure.residual[1]}`,
    );
    if (mat.kind === "soil_rock") {
      assert.equal(mat.holdPoints.includes("HP-SOIL-RHO"), true, `${mat.id} missing HP-SOIL-RHO`);
      assert.equal(mat.holdPoints.includes("HP-GEOTECH-PGA"), true, `${mat.id} missing HP-GEOTECH-PGA`);
    }
  }

  // Faraday theoretical specific capacity of LiFePO4: F / (3.6 * M_LiFePO4) ∈ [169, 171] mAh/g
  const lfp = getCertifiedMaterial("LiFePO4")!;
  assert.ok(lfp.molarMassGmol);
  const specificCapMahG = qDiv(CODATA_2022.F.lo, qMul(qFromDecimalString("3.6"), lfp.molarMassGmol));
  const capVal = qToNumber(specificCapMahG);
  assert.ok(capVal >= 169 && capVal <= 171, `Expected LiFePO4 capacity in [169, 171] mAh/g, got ${capVal}`);
});

test("Solar geometry irradiance distinguishes local noon vs night and 1/V^2 Joule loss scaling is exact", () => {
  // Brisbane (-27.47, 153.03): UTC 02:00 ≈ 12:00 AEST (daytime), UTC 14:00 ≈ 00:00 AEST (night)
  const noon = resolveBoundaryConditions({ lat: -27.47, lon: 153.03, t: "2026-12-21T02:00:00Z" });
  const midnight = resolveBoundaryConditions({ lat: -27.47, lon: 153.03, t: "2026-12-21T14:00:00Z" });
  assert.ok(noon.intervals.solarIrradianceWm2.loApprox > 600);
  assert.equal(midnight.intervals.solarIrradianceWm2.loApprox, 0);
  assert.equal(midnight.intervals.solarIrradianceWm2.hiApprox, 0);

  // 1/V^2 Joule loss scaling: 800 V vs 400 V -> exact 1/4 loss fraction
  const res400 = evaluatePhysicsCounterfactual({
    assetClass: "data_center",
    parameters: { voltageV: 400, loadPowerKw: 100, conductorResistanceOhm: 0.04, maxLossFraction: 0.1 },
  });
  const res800 = evaluatePhysicsCounterfactual({
    assetClass: "data_center",
    parameters: { voltageV: 800, loadPowerKw: 100, conductorResistanceOhm: 0.04, maxLossFraction: 0.1 },
  });
  const loss400 = res400.checks.find((c) => c.id === "joule_loss_voltage_drop")!;
  const loss800 = res800.checks.find((c) => c.id === "joule_loss_voltage_drop")!;
  assert.equal(
    qEq(
      qFromNumber(loss400.lhsInterval.loApprox),
      qMul(qFromInt(4), qFromNumber(loss800.lhsInterval.loApprox)),
    ),
    true,
  );
});

test("PactPhysics manifest has exact 1:1 parity with globe/proofs/PactPhysics/Audit.lean, Challenge.lean, Proof.lean, and all backend theoremIds", () => {
  const combined = buildLeanProofSuiteManifest();
  assert.equal(combined.suite, "PactSolarPhysics");
  assert.equal(combined.pactPhysics.suite, "PactPhysics");
  assert.equal(combined.pactPhysics.elementCount, 118);
  assert.equal(combined.pactPhysics.totalTheorems, PACT_PHYSICS_THEOREMS.length);
  for (const dom of PACT_PHYSICS_DOMAINS) {
    assert.ok(combined.pactPhysics.domains[dom] > 0, `Expected >0 PactPhysics theorems in ${dom}`);
  }
  const thermoOnly = buildPactPhysicsSuiteManifest("thermo");
  assert.equal(thermoOnly.domains.thermo, thermoOnly.totalTheorems);
  assert.equal(thermoOnly.domains.mass, 0);

  // Strict 1:1 verbatim parity against merged globe/proofs/PactPhysics/Audit.lean, Proof.lean, Challenge.lean
  const repoRoot = path.resolve(GLOBE_PACKAGE_ROOT, "..");
  const auditPath = path.join(repoRoot, combined.pactPhysics.auditFilePath);
  assert.equal(fs.existsSync(auditPath), true, `Missing ${combined.pactPhysics.auditFilePath}`);
  const auditText = fs.readFileSync(auditPath, "utf8");

  const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const validIds = new Set<string>();

  for (const entry of PACT_PHYSICS_THEOREMS) {
    assert.equal(validIds.has(entry.id), false, `Duplicate PactPhysics theorem id ${entry.id}`);
    validIds.add(entry.id);

    const fullSymbol = `${entry.module}.${entry.theoremName}`;
    const auditLineRe = new RegExp(`^#print\\s+axioms\\s+${escapeRe(fullSymbol)}\\s*$`, "m");
    assert.equal(
      auditLineRe.test(auditText),
      true,
      `Audit.lean missing exact '#print axioms ${fullSymbol}' for manifest entry ${entry.id}`,
    );

    const proofFullPath = path.join(repoRoot, entry.leanFilePath);
    assert.equal(fs.existsSync(proofFullPath), true, `Missing Lean file ${entry.leanFilePath}`);
    const proofText = fs.readFileSync(proofFullPath, "utf8");

    if (entry.challengeFilePath && entry.challengeSpecName) {
      const challengeFullPath = path.join(repoRoot, entry.challengeFilePath);
      assert.equal(fs.existsSync(challengeFullPath), true, `Missing Challenge file ${entry.challengeFilePath}`);
      const challengeText = fs.readFileSync(challengeFullPath, "utf8");
      assert.equal(
        new RegExp(`\\bdef\\s+${escapeRe(entry.challengeSpecName)}\\s*:\\s*Prop\\b`).test(challengeText),
        true,
        `Missing 'def ${entry.challengeSpecName} : Prop' in ${entry.challengeFilePath}`,
      );
      assert.equal(
        new RegExp(`\\btheorem\\s+${escapeRe(entry.theoremName)}\\s*:\\s*${escapeRe(entry.challengeSpecName)}\\b`).test(proofText),
        true,
        `Missing 'theorem ${entry.theoremName} : ${entry.challengeSpecName}' in ${entry.leanFilePath}`,
      );
    } else {
      assert.equal(
        new RegExp(`\\btheorem\\s+${escapeRe(entry.theoremName)}\\b`).test(proofText),
        true,
        `Missing 'theorem ${entry.theoremName}' in ${entry.leanFilePath}`,
      );
    }
  }

  // Verify every backend module's emitted theoremId resolves inside PACT_PHYSICS_THEOREMS
  for (const c of CODATA_2022_CATALOG) {
    assert.equal(validIds.has(c.theoremId), true, `CODATA ${c.symbol} references unknown theoremId ${c.theoremId}`);
  }
  for (const m of CERTIFIED_MATERIALS) {
    assert.equal(validIds.has(m.theoremId), true, `Material ${m.id} references unknown theoremId ${m.theoremId}`);
  }
  for (const s of STANDARDS_PHYSICS_BINDINGS) {
    assert.equal(validIds.has(s.physicalLaw.theoremId), true, `Standard ${s.standardCode} references unknown theoremId ${s.physicalLaw.theoremId}`);
  }
  const verifySample = evaluatePhysicsCounterfactual({ assetClass: "data_center", parameters: {} });
  for (const chk of verifySample.checks) {
    assert.equal(validIds.has(chk.theoremId), true, `Verifier check ${chk.id} references unknown theoremId ${chk.theoremId}`);
  }
  const seamSample = evaluateSeamBoundaryProof(
    parseSeamProofRequest({
      requestId: "req-parity-001",
      proposedRevisionDigest: "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      opaqueScopeRef: "scope-parity-01",
      seamId: "seam:a:b",
      fabricABoundary: { envelopeId: "env-a", aabb: { minX: 0, minY: 0, minZ: 0, maxX: 10, maxY: 10, maxZ: 10 } },
      fabricBBoundary: { envelopeId: "env-b", aabb: { minX: 20, minY: 0, minZ: 0, maxX: 30, maxY: 10, maxZ: 10 } },
      checks: [...SEAM_PROOF_CHECKS],
    }),
  );
  for (const chk of seamSample.checks) {
    assert.equal(validIds.has(chk.theoremId), true, `Seam check ${chk.check} references unknown theoremId ${chk.theoremId}`);
  }
  const ledgerSample = buildReferenceConservationLedger();
  for (const tid of ledgerSample.theoremIds) {
    assert.equal(validIds.has(tid), true, `Ledger references unknown theoremId ${tid}`);
  }

  // Static scan: EVERY `lean4:physics:*` string literal anywhere in globe/src/slices/physics/*.ts must exist in PACT_PHYSICS_THEOREMS
  const physicsSliceDir = path.join(GLOBE_PACKAGE_ROOT, "src", "slices", "physics");
  const literalRe = /lean4:physics:[a-z0-9_]+:[a-z0-9_]+/g;
  let scannedLiterals = 0;
  for (const entry of fs.readdirSync(physicsSliceDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".ts")) continue;
    const src = fs.readFileSync(path.join(physicsSliceDir, entry.name), "utf8");
    for (const match of src.matchAll(literalRe)) {
      scannedLiterals += 1;
      assert.equal(
        validIds.has(match[0]),
        true,
        `Stale/unknown theoremId literal '${match[0]}' in globe/src/slices/physics/${entry.name}`,
      );
    }
  }
  assert.ok(scannedLiterals >= 20, `Expected >= 20 scanned lean4:physics:* literals, found ${scannedLiterals}`);
});

test("Physics resolver separates climatology from engineering design extremes (>=40 C subtropical coast) and uses design extremes in counterfactual verification", () => {
  // 1. Subtropical coastal Region C (-23.8, 151.1)
  const coastalQld = resolveBoundaryConditions({ lat: -23.8, lon: 151.1, t: "2026-12-15T02:00:00Z" });
  assert.equal(coastalQld.sizingBasis, "design-extreme-0.4pct-50yr-ari");
  assert.ok(
    coastalQld.intervals.designExtremeDryBulbC.loApprox >= 40.0,
    `Expected subtropical coastal designExtremeDryBulbC.lo >= 40.0 C, got ${coastalQld.intervals.designExtremeDryBulbC.loApprox}`,
  );
  assert.ok(
    coastalQld.intervals.designExtremeDryBulbC.hiApprox >= 42.0,
    `Expected subtropical coastal designExtremeDryBulbC.hi >= 42.0 C, got ${coastalQld.intervals.designExtremeDryBulbC.hiApprox}`,
  );
  assert.ok(
    coastalQld.intervals.climatologyDryBulbC.hiApprox < coastalQld.intervals.designExtremeDryBulbC.loApprox,
    "Climatology summer range must stay strictly separated from engineering design extremes",
  );
  // Legacy dryBulbC / wetBulbC aliases must point to design extremes (never climatology)
  assert.deepEqual(coastalQld.intervals.dryBulbC, coastalQld.intervals.designExtremeDryBulbC);
  assert.deepEqual(coastalQld.intervals.wetBulbC, coastalQld.intervals.designExtremeWetBulbC);
  assert.ok(coastalQld.intervals.designExtremeWetBulbC.loApprox >= 26.0);
  assert.ok(coastalQld.intervals.designExtremeWetBulbC.hiApprox <= 30.0);
  assert.equal(coastalQld.openHoldPoints.some((hp) => hp.id === "HP-CLIMATE-SITE-MET"), true);
  assert.equal(coastalQld.dataSources.climate.mode, "prior-fallback");
  assert.equal(coastalQld.dataSources.terrain.mode, "prior-fallback");
  assert.equal(coastalQld.dataSources.corridors.mode, "prior-fallback");

  // 2. Arid inland / NW WA yields [44.5, 48.0] C design extreme dry-bulb and lower inland wet-bulb
  const aridInland = resolveBoundaryConditions({ lat: -23.7, lon: 133.9, t: "2026-12-15T02:00:00Z" });
  assert.ok(aridInland.intervals.designExtremeDryBulbC.loApprox >= 44.5);
  assert.ok(aridInland.intervals.designExtremeDryBulbC.hiApprox >= 48.0);
  assert.ok(aridInland.intervals.designExtremeWetBulbC.loApprox >= 20.0);
  assert.ok(aridInland.intervals.designExtremeWetBulbC.hiApprox <= 24.5);

  // 3. Temperate coastal SE Australia (-33.86, 151.21)
  const seCoast = resolveBoundaryConditions({ lat: -33.86, lon: 151.21, t: "2026-12-15T02:00:00Z" });
  assert.ok(seCoast.intervals.designExtremeDryBulbC.loApprox >= 37.5);
  assert.ok(seCoast.intervals.designExtremeDryBulbC.hiApprox >= 40.5);

  // 4. Cool temperate / alpine (-42.88, 147.33)
  const coolTemp = resolveBoundaryConditions({ lat: -42.88, lon: 147.33, t: "2026-12-15T02:00:00Z" });
  assert.ok(coolTemp.intervals.designExtremeDryBulbC.loApprox >= 30.0);
  assert.ok(coolTemp.intervals.designExtremeDryBulbC.hiApprox <= 35.5);

  // 5. Mild ERA5 live climate NEVER undersizes below regional design floor; extreme ERA5 lifts it upward
  const mildLive = resolveBoundaryConditions(
    { lat: -23.8, lon: 151.1, t: "2026-12-15T02:00:00Z" },
    {
      climate: {
        summerP50C: 27.1,
        summerP95C: 32.8,
        p996C: 36.0,
        max10YrC: 38.4,
        maxGustMs: 29.9,
        observationWindow: "2016-01-01/2025-12-31",
        provider: "Open-Meteo ERA5 Test",
      },
    },
  );
  assert.equal(mildLive.dataSources.climate.mode, "live");
  assert.equal(mildLive.intervals.climatologyDryBulbC.loApprox, 27.1);
  assert.equal(mildLive.intervals.climatologyDryBulbC.hiApprox, 32.8);
  assert.ok(mildLive.intervals.designExtremeDryBulbC.loApprox >= 40.3);
  assert.ok(mildLive.intervals.windGustMs.hiApprox >= 69);

  const extremeLive = resolveBoundaryConditions(
    { lat: -23.8, lon: 151.1, t: "2026-12-15T02:00:00Z" },
    {
      climate: {
        summerP50C: 30.0,
        summerP95C: 37.5,
        p996C: 42.0,
        max10YrC: 44.2,
        maxGustMs: 74.5,
        observationWindow: "2016-01-01/2025-12-31",
        provider: "Open-Meteo ERA5 Extreme Test",
      },
    },
  );
  assert.ok(extremeLive.intervals.designExtremeDryBulbC.loApprox >= 43.5);
  assert.ok(extremeLive.intervals.designExtremeDryBulbC.hiApprox >= 46.2);
  assert.ok(extremeLive.intervals.windGustMs.hiApprox >= 74.5);

  // 6. Counterfactual dry cooling at (-23.8, 151.1) with fluidTempC=42 MUST REJECT under design extremes (>=42.5 + 3 > 42)
  const undersizedCooling = evaluatePhysicsCounterfactual({
    assetClass: "data_center",
    location: { lat: -23.8, lon: 151.1, t: "2026-12-15T02:00:00Z" },
    parameters: { fluidTempC: 42 },
  });
  const coolingCheck = undersizedCooling.checks.find((c) => c.id === "dry_cooling_second_law");
  assert.equal(coolingCheck?.status, "REJECTED");
  assert.equal(undersizedCooling.verdict, "REJECTED");
});

test("Lean 4.36 olean-manifest.json matches PINNED_LEAN_MANIFEST_BINDING, passes source verification, and binds ES256 ProofReceipts", () => {
  const manifestPath = path.join(GLOBE_PACKAGE_ROOT, "proofs", "olean-manifest.json");
  assert.equal(fs.existsSync(manifestPath), true, "Missing globe/proofs/olean-manifest.json");
  const diskBinding = loadLeanManifestBinding(manifestPath);
  assert.equal(diskBinding.manifestSource, "disk");
  assert.equal(diskBinding.leanVersion, PINNED_LEAN_MANIFEST_BINDING.leanVersion);
  assert.equal(diskBinding.sourceBundleDigest, PINNED_LEAN_MANIFEST_BINDING.sourceBundleDigest);
  assert.equal(diskBinding.oleanBundleDigest, PINNED_LEAN_MANIFEST_BINDING.oleanBundleDigest);
  assert.equal(diskBinding.oleanManifestDigest, PINNED_LEAN_MANIFEST_BINDING.oleanManifestDigest);

  // Verify source bundle via verify-olean-manifest.mjs --check --check-sources-only
  const verifierScript = path.join(GLOBE_PACKAGE_ROOT, "proofs", "verify-olean-manifest.mjs");
  const checkRes = spawnSync(process.execPath, [verifierScript, "--check", "--check-sources-only", "--json"], {
    encoding: "utf8",
  });
  assert.equal(checkRes.status, 0, checkRes.stderr || checkRes.stdout);
  const checkJson = JSON.parse(checkRes.stdout) as {
    status: string;
    sourceBundleDigest: string;
    oleanManifestDigest: string;
  };
  assert.equal(checkJson.status, "verified");
  assert.equal(checkJson.sourceBundleDigest, diskBinding.sourceBundleDigest);
  assert.equal(checkJson.oleanManifestDigest, diskBinding.oleanManifestDigest);

  // Sign & verify ES256 ProofReceipt (ephemeral & configured PEM modes) + tamper rejection
  const manifestJson = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
  const ephemeralSigner = createPhysicsReceiptSigner({ manifestPath });
  assert.equal(ephemeralSigner.keyTrustMode, "ephemeral-process-key");
  const outputBody = { verdict: "PROVED", checks: [] };
  const receipt = ephemeralSigner.signReceipt({
    theoremIds: ["lean4:physics:thermo:second_law_clausius_dry_cooling"],
    inputPayload: { assetClass: "data_center" },
    outputPayload: outputBody,
    verdict: "PROVED",
  });
  assert.equal(receipt.evaluator, PHYSICS_RECEIPT_EVALUATOR);
  assert.equal(receipt.executionAuthorised, false);
  assert.equal(receipt.statutorySignOffRequired, true);
  assert.equal(receipt.oleanManifestDigest, diskBinding.oleanManifestDigest);

  const ok = verifyPhysicsProofReceipt(receipt, ephemeralSigner.getJwks(), {
    manifest: manifestJson,
    fullResponse: { ...outputBody, proofReceipt: receipt },
  });
  assert.equal(ok.valid, true, JSON.stringify(ok.errors));

  // Tamper signature -> fails closed
  const badSig = verifyPhysicsProofReceipt(
    { ...receipt, verdict: "REJECTED" },
    ephemeralSigner.getJwks(),
    { manifest: manifestJson },
  );
  assert.equal(badSig.valid, false);

  // Configured PEM key mode
  const { privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const configuredSigner = createPhysicsReceiptSigner({ privateKeyPem: pem, manifestPath });
  assert.equal(configuredSigner.keyTrustMode, "configured-key");
  const cfgReceipt = configuredSigner.signReceipt({
    theoremIds: ["lean4:physics:thermo:second_law_clausius_dry_cooling"],
    inputPayload: { assetClass: "generic" },
    outputPayload: outputBody,
    verdict: "PROVED",
  });
  assert.equal(cfgReceipt.keyTrustMode, "configured-key");
  assert.equal(verifyPhysicsProofReceipt(cfgReceipt, configuredSigner.getJwks(), { manifest: manifestJson }).valid, true);
});
