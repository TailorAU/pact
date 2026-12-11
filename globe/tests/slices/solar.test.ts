import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  AU_KM,
  AU_LIGHT_SECONDS,
  classifyPactAutonomyTier,
  computeSolarSystemSnapshot,
  equatorialJ2000ToEclipticUnit,
  formatLightTime,
  getSolarBodyMetadata,
  J2000_OBLIQUITY_DEG,
  ROMAN_FIRST_LIGHT_TARGETS,
  sampleBodyOrbitPath,
  sampleMoonLocalOrbitPath,
  SOLAR_SYSTEM_BODIES,
} from "../../src/slices/solar/index.js";
import { GLOBE_PACKAGE_ROOT } from "../acceptance/gherkin-runner.js";

test("SOLAR_SYSTEM_BODIES includes Sun, 8 planets, Ceres, Pluto, 9 moons, and 6 spacecraft (incl. JWST & Roman at L2) with valid metadata", () => {
  assert.equal(SOLAR_SYSTEM_BODIES.length, 26);
  const ids = new Set(SOLAR_SYSTEM_BODIES.map((b) => b.id));
  assert.equal(ids.size, SOLAR_SYSTEM_BODIES.length, "All solar body IDs must be unique");

  const expectedIds = [
    "sun",
    "mercury",
    "venus",
    "earth",
    "moon",
    "mars",
    "phobos",
    "deimos",
    "ceres",
    "jupiter",
    "io",
    "europa",
    "ganymede",
    "callisto",
    "saturn",
    "enceladus",
    "titan",
    "uranus",
    "neptune",
    "pluto",
    "jwst",
    "roman",
    "parker",
    "new-horizons",
    "voyager-2",
    "voyager-1",
  ];
  for (const id of expectedIds) {
    assert.ok(getSolarBodyMetadata(id), `Expected metadata for ${id}`);
  }
  assert.equal(getSolarBodyMetadata("nonexistent-body"), null);

  const surfaceBodies = new Set(["earth", "moon", "mars"]);
  for (const body of SOLAR_SYSTEM_BODIES) {
    assert.equal(
      body.hasSurfaceGlobe,
      surfaceBodies.has(body.id),
      `Expected hasSurfaceGlobe=${surfaceBodies.has(body.id)} for ${body.id}`,
    );
  }

  const saturn = getSolarBodyMetadata("saturn")!;
  assert.equal(saturn.hasRings, true);
  assert.ok(saturn.rings && saturn.rings.outerRadiusMultiplier > saturn.rings.innerRadiusMultiplier);
  assert.ok((saturn.knownMoonCount ?? 0) >= 100);

  const jupiter = getSolarBodyMetadata("jupiter")!;
  assert.ok((jupiter.knownMoonCount ?? 0) >= 90);
});

test("J2000 ephemeris computes accurate heliocentric & parent-relative distances, speeds, light-time, and PACT autonomy tiers", () => {
  const at2026 = new Date("2026-12-07T11:00:00Z");
  const snapshot = computeSolarSystemSnapshot(at2026);
  assert.equal(snapshot.length, 26);
  const byId = new Map(snapshot.map((b) => [b.id, b]));

  const sun = byId.get("sun")!;
  assert.equal(sun.heliocentricAu, 0);
  assert.ok(sun.oneWayLightSeconds > 490 && sun.oneWayLightSeconds < 508, `Earth-Sun light-time ~499s, got ${sun.oneWayLightSeconds}`);
  assert.equal(sun.pactAutonomyTier, "inner-solar");

  const mercury = byId.get("mercury")!;
  assert.ok(mercury.heliocentricAu >= 0.30 && mercury.heliocentricAu <= 0.47);

  const venus = byId.get("venus")!;
  assert.ok(venus.heliocentricAu >= 0.71 && venus.heliocentricAu <= 0.735);

  const earth = byId.get("earth")!;
  assert.ok(earth.heliocentricAu >= 0.98 && earth.heliocentricAu <= 1.02, `Earth ~1.0 AU, got ${earth.heliocentricAu}`);
  assert.equal(earth.earthDistanceAu, 0);
  assert.equal(earth.earthDistanceKm, 0);
  assert.equal(earth.oneWayLightSeconds, 0);
  assert.ok(earth.orbitalSpeedKms > 29.0 && earth.orbitalSpeedKms < 30.6);
  assert.equal(earth.pactAutonomyTier, "earth-local");
  assert.equal(earth.hasSurfaceGlobe, true);

  const moon = byId.get("moon")!;
  assert.equal(moon.parentId, "earth");
  assert.ok(moon.parentDistanceKm !== null && moon.parentDistanceKm > 350_000 && moon.parentDistanceKm < 410_000);
  assert.ok(moon.oneWayLightSeconds > 1.18 && moon.oneWayLightSeconds < 1.38, `Moon light-time ~1.28s, got ${moon.oneWayLightSeconds}`);
  assert.equal(moon.pactAutonomyTier, "cislunar");
  assert.ok(moon.phaseFraction !== undefined && moon.phaseFraction >= 0 && moon.phaseFraction <= 1);
  assert.ok(Math.abs(moon.xAu - (earth.xAu + moon.parentRelXAu!)) < 1e-12);

  const mars = byId.get("mars")!;
  assert.ok(mars.heliocentricAu >= 1.38 && mars.heliocentricAu <= 1.67, `Mars 1.38-1.67 AU, got ${mars.heliocentricAu}`);
  assert.equal(mars.pactAutonomyTier, "inner-solar");

  const phobos = byId.get("phobos")!;
  const deimos = byId.get("deimos")!;
  assert.equal(phobos.parentId, "mars");
  assert.equal(deimos.parentId, "mars");
  assert.ok(phobos.parentDistanceKm! > 8_800 && phobos.parentDistanceKm! < 10_000);
  assert.ok(deimos.parentDistanceKm! > 22_500 && deimos.parentDistanceKm! < 24_500);

  const ceres = byId.get("ceres")!;
  assert.ok(ceres.heliocentricAu >= 2.54 && ceres.heliocentricAu <= 3.0);

  const jupiter = byId.get("jupiter")!;
  assert.ok(jupiter.heliocentricAu >= 4.95 && jupiter.heliocentricAu <= 5.46, `Jupiter 4.95-5.46 AU, got ${jupiter.heliocentricAu}`);
  assert.equal(jupiter.pactAutonomyTier, "deep-space");

  for (const [moonId, minKm, maxKm] of [
    ["io", 415_000, 428_000],
    ["europa", 660_000, 682_000],
    ["ganymede", 1_060_000, 1_080_000],
    ["callisto", 1_860_000, 1_905_000],
  ] as const) {
    const jm = byId.get(moonId)!;
    assert.equal(jm.parentId, "jupiter");
    assert.ok(
      jm.parentDistanceKm! >= minKm && jm.parentDistanceKm! <= maxKm,
      `${moonId} distance ${jm.parentDistanceKm} km out of [${minKm}, ${maxKm}]`,
    );
    assert.ok(Math.abs(jm.xAu - (jupiter.xAu + jm.parentRelXAu!)) < 1e-12);
  }

  const saturn = byId.get("saturn")!;
  assert.ok(saturn.heliocentricAu >= 9.0 && saturn.heliocentricAu <= 10.1, `Saturn 9.0-10.1 AU, got ${saturn.heliocentricAu}`);
  assert.equal(saturn.pactAutonomyTier, "deep-space");

  const enceladus = byId.get("enceladus")!;
  const titan = byId.get("titan")!;
  assert.equal(enceladus.parentId, "saturn");
  assert.equal(titan.parentId, "saturn");
  assert.ok(enceladus.parentDistanceKm! > 232_000 && enceladus.parentDistanceKm! < 244_000);
  assert.ok(titan.parentDistanceKm! > 1_175_000 && titan.parentDistanceKm! < 1_265_000);

  const uranus = byId.get("uranus")!;
  assert.ok(uranus.heliocentricAu >= 18.2 && uranus.heliocentricAu <= 20.2);

  const neptune = byId.get("neptune")!;
  assert.ok(neptune.heliocentricAu >= 29.8 && neptune.heliocentricAu <= 30.3, `Neptune 29.8-30.3 AU, got ${neptune.heliocentricAu}`);

  const pluto = byId.get("pluto")!;
  assert.ok(pluto.heliocentricAu >= 29.5 && pluto.heliocentricAu <= 49.5);
  assert.equal(pluto.pactAutonomyTier, "deep-space");

  const jwst = byId.get("jwst")!;
  assert.ok(jwst.heliocentricAu >= 0.99 && jwst.heliocentricAu <= 1.035, `JWST ~1.01 AU, got ${jwst.heliocentricAu}`);
  assert.ok(jwst.earthDistanceKm >= 1_200_000 && jwst.earthDistanceKm <= 2_100_000);
  assert.equal(jwst.pactAutonomyTier, "cislunar");

  const roman = byId.get("roman")!;
  assert.equal(roman.kind, "spacecraft");
  assert.ok(roman.heliocentricAu >= 0.99 && roman.heliocentricAu <= 1.035, `Roman ~1.01 AU, got ${roman.heliocentricAu}`);
  assert.ok(roman.earthDistanceKm >= 1_200_000 && roman.earthDistanceKm <= 2_100_000);
  assert.equal(roman.pactAutonomyTier, "cislunar");
  const jwstRomanSepAu = Math.hypot(roman.xAu - jwst.xAu, roman.yAu - jwst.yAu, roman.zAu - jwst.zAu);
  assert.ok(jwstRomanSepAu > 0.001, `Roman and JWST must be distinctly separated at Sun-Earth L2, got ${jwstRomanSepAu} AU`);

  const parker = byId.get("parker")!;
  assert.ok(parker.heliocentricAu >= 0.04 && parker.heliocentricAu <= 0.76);

  const newHorizons = byId.get("new-horizons")!;
  assert.ok(newHorizons.heliocentricAu > 60 && newHorizons.heliocentricAu < 75);

  const voyager2 = byId.get("voyager-2")!;
  assert.ok(voyager2.heliocentricAu > 140 && voyager2.zAu < -50);

  const voyager1 = byId.get("voyager-1")!;
  assert.ok(voyager1.heliocentricAu > 155, `Voyager 1 > 155 AU, got ${voyager1.heliocentricAu}`);
  assert.ok(voyager1.zAu > 50, "Voyager 1 climbs north of the ecliptic");
  assert.equal(voyager1.pactAutonomyTier, "deep-space");

  // Confirm live orbital motion over 24 hours (Io moves > 180 deg, Earth advances ~1 deg)
  const plus1Day = computeSolarSystemSnapshot(new Date(at2026.getTime() + 86_400_000));
  const io0 = byId.get("io")!;
  const io1 = plus1Day.find((b) => b.id === "io")!;
  assert.ok(Math.hypot(io1.parentRelXAu! - io0.parentRelXAu!, io1.parentRelYAu! - io0.parentRelYAu!) > 0.002);
});

test("Light-time math, formatting, and PACT §25 autonomy tier classification", () => {
  assert.ok(Math.abs(AU_LIGHT_SECONDS - 499.00478) < 0.01);
  assert.ok(Math.abs(AU_KM - 149_597_870.7) < 0.1);

  assert.equal(classifyPactAutonomyTier("earth", 0), "earth-local");
  assert.equal(classifyPactAutonomyTier("iss", 0.01), "earth-local");
  assert.equal(classifyPactAutonomyTier("moon", 1.28), "cislunar");
  assert.equal(classifyPactAutonomyTier("jwst", 5.01), "cislunar");
  assert.equal(classifyPactAutonomyTier("mars", 420), "inner-solar");
  assert.equal(classifyPactAutonomyTier("jupiter", 2400), "deep-space");

  assert.equal(formatLightTime(0), "0 ms");
  assert.equal(formatLightTime(0.042), "42 ms");
  assert.equal(formatLightTime(1.284), "1.28 s");
  assert.equal(formatLightTime(499), "8m 19s");
  assert.equal(formatLightTime(4800), "1h 20m");
});

test("Orbit path sampling emits closed inclined 3D ellipses for planets/moons and escape trails for interstellar probes", () => {
  const at = new Date("2026-12-07T11:00:00Z");

  const earthOrbit = sampleBodyOrbitPath("earth", at, 64);
  assert.equal(earthOrbit.length, 65);
  assert.deepEqual(earthOrbit[0], earthOrbit[earthOrbit.length - 1]);

  const plutoOrbit = sampleBodyOrbitPath("pluto", at, 72);
  assert.equal(plutoOrbit.length, 73);
  assert.deepEqual(plutoOrbit[0], plutoOrbit[plutoOrbit.length - 1]);
  const maxAbsZ = Math.max(...plutoOrbit.map((p) => Math.abs(p.zAu)));
  assert.ok(maxAbsZ > 8, `Pluto 17 deg inclined orbit must have > 8 AU Z excursion, got ${maxAbsZ}`);

  const jwstOrbit = sampleBodyOrbitPath("jwst", at, 48);
  assert.equal(jwstOrbit.length, 49);
  const jwstR = Math.hypot(jwstOrbit[0]!.xAu, jwstOrbit[0]!.yAu, jwstOrbit[0]!.zAu);
  assert.ok(jwstR > 0.99 && jwstR < 1.035);

  const romanOrbit = sampleBodyOrbitPath("roman", at, 48);
  assert.equal(romanOrbit.length, 49);
  const romanR = Math.hypot(romanOrbit[0]!.xAu, romanOrbit[0]!.yAu, romanOrbit[0]!.zAu);
  assert.ok(romanR > 0.99 && romanR < 1.035);

  const titanLocal = sampleMoonLocalOrbitPath("titan", at, 48);
  assert.equal(titanLocal.length, 49);
  assert.deepEqual(titanLocal[0], titanLocal[titanLocal.length - 1]);
  const titanMaxZ = Math.max(...titanLocal.map((p) => Math.abs(p.zAu)));
  assert.ok(titanMaxZ > 0.002, "Titan orbit must tilt in Saturn's ring plane");

  const titanHelio = sampleBodyOrbitPath("titan", at, 48);
  assert.equal(titanHelio.length, 49);

  const voyagerTrail = sampleBodyOrbitPath("voyager-1", at, 32);
  assert.ok(voyagerTrail.length >= 17);
  const vStart = Math.hypot(voyagerTrail[0]!.xAu, voyagerTrail[0]!.yAu, voyagerTrail[0]!.zAu);
  const vEnd = Math.hypot(
    voyagerTrail[voyagerTrail.length - 1]!.xAu,
    voyagerTrail[voyagerTrail.length - 1]!.yAu,
    voyagerTrail[voyagerTrail.length - 1]!.zAu,
  );
  assert.ok(vEnd > vStart && vEnd > 155);

  assert.deepEqual(sampleBodyOrbitPath("sun", at), []);
  assert.deepEqual(sampleBodyOrbitPath("unknown", at), []);
  assert.deepEqual(sampleMoonLocalOrbitPath("earth", at), []);
});

test("ROMAN_FIRST_LIGHT_TARGETS & equatorialJ2000ToEclipticUnit convert Dec 7, 2026 targets accurately via 23.43928 deg obliquity", () => {
  assert.equal(J2000_OBLIQUITY_DEG, 23.43928);

  // Vernal equinox (RA 0, Dec 0) -> (+1, 0, 0)
  const vernal = equatorialJ2000ToEclipticUnit(0, 0);
  assert.ok(Math.abs(vernal.x - 1) < 1e-7 && Math.abs(vernal.y) < 1e-7 && Math.abs(vernal.z) < 1e-7);

  // Summer solstice (RA 90, Dec +23.43928) -> (0, +1, 0) on the ecliptic plane
  const solstice = equatorialJ2000ToEclipticUnit(90, 23.43928);
  assert.ok(Math.abs(solstice.x) < 1e-7 && Math.abs(solstice.y - 1) < 1e-7 && Math.abs(solstice.z) < 1e-7);

  assert.equal(ROMAN_FIRST_LIGHT_TARGETS.length, 4);
  const byId = new Map(ROMAN_FIRST_LIGHT_TARGETS.map((t) => [t.id, t]));
  for (const id of ["carina-nebula", "galactic-center", "lmc-core", "abell-3128"]) {
    const target = byId.get(id);
    assert.ok(target, `Missing Roman first-light target ${id}`);
    assert.equal(target.releaseDate, "2026-12-07");
    assert.match(target.nasaGalleryUrl, /^https:\/\/science\.nasa\.gov\//);
    const norm = Math.hypot(target.unitDirEcliptic.x, target.unitDirEcliptic.y, target.unitDirEcliptic.z);
    assert.ok(Math.abs(norm - 1) < 1e-6, `Expected unit vector for ${id}, got norm=${norm}`);
  }

  // Sgr A* lies near Winter Solstice ecliptic longitude (~266.85 deg) and ecliptic lat (~-5.6 deg)
  const sgrA = byId.get("galactic-center")!;
  const sgrALatDeg = Math.asin(sgrA.unitDirEcliptic.z) * (180 / Math.PI);
  assert.ok(sgrALatDeg > -6.5 && sgrALatDeg < -4.5, `Expected Sgr A* ecliptic lat ~-5.6 deg, got ${sgrALatDeg}`);

  // LMC Core lies near the South Ecliptic Pole (~-85 deg ecliptic latitude)
  const lmc = byId.get("lmc-core")!;
  const lmcLatDeg = Math.asin(lmc.unitDirEcliptic.z) * (180 / Math.PI);
  assert.ok(lmcLatDeg < -80, `Expected LMC near South Ecliptic Pole, got ${lmcLatDeg} deg`);
});

test("Solar slice ephemeris.ts and index.ts are pure browser-safe modules with zero Node-only imports", () => {
  const solarDir = path.join(GLOBE_PACKAGE_ROOT, "src", "slices", "solar");
  for (const file of ["ephemeris.ts", "index.ts"]) {
    const src = fs.readFileSync(path.join(solarDir, file), "utf8");
    assert.equal(/\bnode:[a-z0-9_-]+/i.test(src), false, `Forbidden node:* import in ${file}`);
    assert.equal(/\bBuffer\b|\bprocess\.env\b/.test(src), false, `Forbidden Node global in ${file}`);
  }
});
