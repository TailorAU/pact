import assert from "node:assert/strict";
import test from "node:test";
import {
  computeGmstRad,
  parseCelesTrakOmmJson,
  parseTleApiJson,
  parseTleRecord,
  propagateGpStateAt,
  propagateSatelliteWithTrack,
  REFERENCE_GP_SATELLITES,
  selectCuratedSatellites,
} from "../../src/slices/feeds/index.js";

test("parseCelesTrakOmmJson parses real CelesTrak OMM JSON and skips malformed records", () => {
  const parsed = parseCelesTrakOmmJson([
    {
      OBJECT_NAME: "ISS (ZARYA)",
      NORAD_CAT_ID: 25544,
      EPOCH: "2026-12-10T14:08:38.123456",
      MEAN_MOTION: 15.4958,
      ECCENTRICITY: 0.00052,
      INCLINATION: 51.64,
      RA_OF_ASC_NODE: 112.4,
      ARG_OF_PERICENTER: 68.2,
      MEAN_ANOMALY: 292.1,
      MEAN_MOTION_DOT: 0.00012,
      BSTAR: 0.00021,
    },
    { OBJECT_NAME: "BAD_ECC", NORAD_CAT_ID: 99999, EPOCH: "2026-12-10T00:00:00", MEAN_MOTION: 15, ECCENTRICITY: 1.5, INCLINATION: 51, RA_OF_ASC_NODE: 0, ARG_OF_PERICENTER: 0, MEAN_ANOMALY: 0 },
    { OBJECT_NAME: "BAD_NORAD", NORAD_CAT_ID: -1, EPOCH: "2026-12-10T00:00:00", MEAN_MOTION: 15, ECCENTRICITY: 0.01, INCLINATION: 51, RA_OF_ASC_NODE: 0, ARG_OF_PERICENTER: 0, MEAN_ANOMALY: 0 },
    null,
  ]);

  assert.equal(parsed.length, 1);
  assert.equal(parsed[0]!.noradId, 25544);
  assert.equal(parsed[0]!.name, "ISS (ZARYA)");
  assert.equal(parsed[0]!.epochIso, "2026-12-10T14:08:38.123Z");
  assert.equal(parsed[0]!.inclinationDeg, 51.64);
});

test("parseTleRecord and parseTleApiJson parse live ISS & Himawari-9 TLEs accurately", () => {
  const himawari = parseTleRecord(
    "HIMAWARI-9",
    "1 41836U 16064A   26344.65657788 -.00000258  00000+0  00000+0 0  9994",
    "2 41836   0.0154  71.8378 0001108 218.2829 166.4079  1.00272450 36980",
  );
  assert.ok(himawari);
  assert.equal(himawari.noradId, 41836);
  assert.equal(himawari.name, "HIMAWARI-9");
  assert.ok(Math.abs(himawari.inclinationDeg - 0.0154) < 1e-4);
  assert.ok(Math.abs(himawari.eccentricity - 0.0001108) < 1e-7);
  assert.ok(Math.abs(himawari.meanMotionRevPerDay - 1.0027245) < 1e-6);

  const apiParsed = parseTleApiJson({
    member: [
      {
        name: "ISS [Segment 60]",
        line1: "1 25544U 98067A   26343.84114907  .00007229  00000+0  13536-3 0  9995",
        line2: "2 25544  51.6316 174.1221 0004621  85.1204 275.0211 15.49761234485123",
      },
      {
        name: "HIMAWARI-9",
        line1: "1 41836U 16064A   26344.65657788 -.00000258  00000+0  00000+0 0  9994",
        line2: "2 41836   0.0154  71.8378 0001108 218.2829 166.4079  1.00272450 36980",
      },
    ],
  });
  assert.equal(apiParsed.length, 2);
  assert.equal(apiParsed[0]!.name, "ISS (ZARYA)");
  assert.equal(apiParsed[1]!.name, "HIMAWARI-9");

  // Reject mismatched NORAD IDs across line 1 & line 2
  assert.equal(
    parseTleRecord(
      "MISMATCH",
      "1 25544U 98067A   26343.84114907  .00007229  00000+0  13536-3 0  9995",
      "2 41836   0.0154  71.8378 0001108 218.2829 166.4079  1.00272450 36980",
    ),
    null,
  );
});

test("J2/SGP4 propagation computes realistic ISS LEO, NOAA-20 SSO, and Himawari-9 GEO altitudes, velocities, and live second-by-second motion", () => {
  const t0 = Date.UTC(2026, 11, 11, 4, 0, 0);
  const gmst = computeGmstRad(t0);
  assert.ok(gmst >= 0 && gmst < Math.PI * 2);

  const issEl = REFERENCE_GP_SATELLITES.find((s) => s.noradId === 25544)!;
  const noaaEl = REFERENCE_GP_SATELLITES.find((s) => s.noradId === 43013)!;
  const himawariEl = REFERENCE_GP_SATELLITES.find((s) => s.noradId === 41836)!;

  const iss = propagateSatelliteWithTrack(issEl, new Date(t0));
  assert.equal(iss.id, "norad-25544");
  assert.equal(iss.orbitRegime, "LEO");
  assert.equal(iss.category, "station");
  assert.ok(iss.altitudeKm >= 380 && iss.altitudeKm <= 460, `Expected ISS altitude ~420 km, got ${iss.altitudeKm}`);
  assert.equal(iss.altKm, iss.altitudeKm);
  assert.ok(iss.velocityKms >= 7.5 && iss.velocityKms <= 7.8, `Expected ISS speed ~7.66 km/s, got ${iss.velocityKms}`);
  assert.ok(iss.periodMin >= 91.5 && iss.periodMin <= 94.5, `Expected ISS period ~92.9 min, got ${iss.periodMin}`);
  assert.ok(Math.abs(iss.lat) <= 52.5, `Expected ISS |lat| <= 52.5 deg, got ${iss.lat}`);
  assert.ok(iss.orbitTrack.length >= 9);
  assert.deepEqual(iss.orbitTrack[0], { lat: iss.lat, lon: iss.lon, altKm: iss.altitudeKm });
  assert.equal(iss.track, iss.orbitTrack);

  // Confirm live second-by-second motion (10 seconds later ISS moves ~76.6 km -> > 0.3 deg)
  const issPlus10s = propagateGpStateAt(issEl, t0 + 10_000);
  const dLat = Math.abs(issPlus10s.lat - iss.lat);
  const dLon = Math.abs(issPlus10s.lon - iss.lon);
  assert.ok(dLat > 0.01 || dLon > 0.01, "ISS position must advance over 10 seconds");

  // NOAA-20 Sun-synchronous polar orbit (~824 km, ~7.44 km/s, ~101.4 min)
  const noaa = propagateSatelliteWithTrack(noaaEl, new Date(t0));
  assert.equal(noaa.orbitRegime, "LEO");
  assert.equal(noaa.category, "weather");
  assert.ok(noaa.altitudeKm >= 780 && noaa.altitudeKm <= 870, `Expected NOAA-20 alt ~824 km, got ${noaa.altitudeKm}`);
  assert.ok(noaa.velocityKms >= 7.2 && noaa.velocityKms <= 7.6);
  assert.ok(noaa.periodMin >= 99 && noaa.periodMin <= 104);

  // Himawari-9 Geostationary orbit (~35,786 km, ~3.07 km/s, ~1436 min, near equator)
  const hima = propagateSatelliteWithTrack(himawariEl, new Date(t0));
  assert.equal(hima.orbitRegime, "GEO");
  assert.ok(hima.altitudeKm >= 35_400 && hima.altitudeKm <= 36_200, `Expected GEO alt ~35,786 km, got ${hima.altitudeKm}`);
  assert.ok(hima.velocityKms >= 2.95 && hima.velocityKms <= 3.2, `Expected GEO speed ~3.07 km/s, got ${hima.velocityKms}`);
  assert.ok(hima.periodMin >= 1420 && hima.periodMin <= 1450);
  assert.ok(Math.abs(hima.lat) <= 1.0, `Expected GEO |lat| <= 1 deg, got ${hima.lat}`);
});

test("selectCuratedSatellites deduplicates, prioritizes ISS/CSS/Hubble/NOAA/Himawari, filters debris, and enforces cap", () => {
  const baseEpoch = Date.UTC(2026, 11, 10, 0, 0, 0);
  const makeSat = (noradId: number, name: string) => ({
    noradId,
    name,
    epochMs: baseEpoch,
    epochIso: new Date(baseEpoch).toISOString(),
    meanMotionRevPerDay: 15.1,
    eccentricity: 0.001,
    inclinationDeg: 51.6,
    raanDeg: 10,
    argPerigeeDeg: 20,
    meanAnomalyDeg: 30,
    meanMotionDot: 0,
    bstar: 0,
  });

  const input = [
    makeSat(90001, "COSMOS 2251 DEB"),
    makeSat(90002, "SL-16 R/B"),
    makeSat(41836, "HIMAWARI-9"),
    makeSat(25544, "ISS (ZARYA)"),
    makeSat(25544, "ISS DUPLICATE"),
    makeSat(48274, "CSS (TIANHE)"),
    ...Array.from({ length: 50 }, (_, idx) => makeSat(70000 + idx, `PUBLIC-SAT-${idx}`)),
  ];

  const curated = selectCuratedSatellites(input, 40);
  assert.equal(curated.length, 40);
  assert.equal(curated[0]!.noradId, 25544);
  assert.equal(curated[1]!.noradId, 48274);
  assert.equal(curated[2]!.noradId, 41836);
  assert.equal(curated.some((s) => s.name.includes("DEB") || s.name.includes("R/B")), false);
  assert.equal(new Set(curated.map((s) => s.noradId)).size, 40);
});
