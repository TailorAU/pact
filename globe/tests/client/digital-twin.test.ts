import assert from "node:assert/strict";
import test from "node:test";
import {
  buildRtcViewProjectionMatrix,
  buildSatelliteOrbitalRingUnits,
  clampCameraDistanceKm,
  classifySunCameraHemisphere,
  clipPolylineToNearPlaneRtc,
  computeAdaptiveBodyRadiusKm,
  computeBodyOrientationBasis,
  computeGalacticPlaneBasis,
  computeGmstRad,
  computeHeliocentricOrbitFade,
  computeMarsRotationRad,
  computeSolarHemisphereCameraLonLat,
  computeSolarNorthPoleJ2000,
  computeSolarObserverHemisphereBasis,
  computeSubsolarAtUtcMs,
  computeSubsolarDwellDensity,
  computeSubsolarPoint,
  computeTwinCameraFrame,
  evaluateCameraFlight,
  formatContinuousScaleReadout,
  GALACTIC_ECLIPTIC_INCLINATION_DEG,
  getBodyPhysicalRadiusKm,
  getDefaultFocusDistanceKm,
  getMinCameraDistanceKm,
  latLonToLocalUnit,
  projectSolarNormalToObserverDiskUv,
  projectWorldKmToScreen,
  raycastFocusSphereLatLon,
  sampleSubsolarTrailSegment,
  sampleSubsolarYearSweep,
  slerpUnitVec3,
  SOLAR_AXIAL_TILT_DEG,
  subdivideOrbitTrackUnitVectors,
  surfaceLatLonToWorldKm,
  vec3Cross,
  vec3Dot,
  vec3Length,
  vec3Normalize,
  vec3Scale,
  vec3Sub,
  type TwinCameraState,
} from "../../src/client/digital-twin-math.js";
import {
  computeLiveSunCropRect,
  createInitialLiveSunState,
  formatLiveSunButtonLabel,
  formatLiveSunReadout,
  formatSunHemisphereViewLabel,
  getLiveSunChannelId,
  isLiveSunChannel,
  LIVE_SUN_CHANNEL_ORDER,
  LIVE_SUN_HEMISPHERE_NOTICE,
  nextLiveSunChannel,
} from "../../src/client/solar-state.js";
import {
  BLACK_MARBLE_MAX_ZOOM,
  buildNightLightsTileUrl,
  buildPlanetaryTileFallbackUrl,
  buildPlanetaryTileUrl,
  computeTargetTileZoom,
  getMaxTileZoom,
  isTiledSurfaceBody,
  nightLightsTileKey,
  resolveTileFallbackChain,
  selectVisibleQuadtreeTiles,
  tileBoundsDeg,
  WORLD_TILE_ORIGIN,
} from "../../src/client/tile-quadtree.js";
import { AU_KM, computeSolarSystemSnapshot } from "../../src/slices/solar/index.js";

test("Digital Twin RTC math: GMST sidereal rotation, Mars sol rotation, and Moon tidal lock toward Earth", () => {
  const t0 = new Date("2026-12-07T00:00:00Z");
  const tSiderealDay = new Date(t0.getTime() + 86_164_090.5);
  const gmst0 = computeGmstRad(t0);
  const gmst1 = computeGmstRad(tSiderealDay);
  // After one sidereal day (86,164.0905 s), GMST wraps back to the same angle within 0.002 rad
  const diff = Math.abs(Math.atan2(Math.sin(gmst1 - gmst0), Math.cos(gmst1 - gmst0)));
  assert.ok(diff < 0.002, `Expected sidereal day GMST wrap < 0.002 rad, got ${diff}`);

  const mars0 = computeMarsRotationRad(t0);
  const mars12h = computeMarsRotationRad(new Date(t0.getTime() + 12 * 3_600_000));
  assert.ok(mars0 >= 0 && mars0 < Math.PI * 2);
  assert.ok(mars12h >= 0 && mars12h < Math.PI * 2);
  assert.notEqual(mars0, mars12h);

  // Earth basis is orthonormal and tilts 23.439 deg from ecliptic north
  const snapshot = computeSolarSystemSnapshot(t0);
  const earth = snapshot.find((b) => b.id === "earth")!;
  const moon = snapshot.find((b) => b.id === "moon")!;
  const earthPosKm = { x: earth.xAu * AU_KM, y: earth.yAu * AU_KM, z: earth.zAu * AU_KM };
  const moonPosKm = { x: moon.xAu * AU_KM, y: moon.yAu * AU_KM, z: moon.zAu * AU_KM };

  const earthBasis = computeBodyOrientationBasis("earth", t0, earthPosKm, earthPosKm);
  assert.ok(Math.abs(vec3Length(earthBasis.east0) - 1) < 1e-9);
  assert.ok(Math.abs(vec3Length(earthBasis.east90) - 1) < 1e-9);
  assert.ok(Math.abs(vec3Length(earthBasis.pole) - 1) < 1e-9);
  assert.ok(Math.abs(vec3Dot(earthBasis.east0, earthBasis.pole)) < 1e-9);
  assert.ok(Math.abs(earthBasis.pole.z - Math.cos((23.43928 * Math.PI) / 180)) < 1e-4);

  // Moon tidal lock: east0 (lon=0, lat=0 nearside center) points directly toward Earth!
  const moonBasis = computeBodyOrientationBasis("moon", t0, moonPosKm, earthPosKm);
  const toEarth = vec3Normalize(vec3Sub(earthPosKm, moonPosKm));
  assert.ok(vec3Dot(moonBasis.east0, toEarth) > 0.9999, "Moon nearside prime meridian must face Earth");
});

test("Digital Twin Float64 RTC camera: continuous scale from 500 m surface altitude to 200 AU with zero precision loss", () => {
  const at = new Date("2026-12-07T22:30:00Z");
  const snapshot = computeSolarSystemSnapshot(at);

  // Mars at ~1.52 AU (> 220 million km from Sun) at 1 km altitude retains sub-pixel precision via Float64 RTC!
  const marsR = getBodyPhysicalRadiusKm("mars");
  const marsCam: TwinCameraState = {
    focusBodyId: "mars",
    lonDeg: 77.58,
    latDeg: 18.38,
    distanceKm: marsR + 1.0,
    tiltRad: 0,
    bearingRad: 0,
  };
  const frame = computeTwinCameraFrame(marsCam, snapshot, at, 1440, 900);
  assert.ok(Math.abs(frame.altitudeKm - 1.0) < 0.01);

  const jezeroWorld = surfaceLatLonToWorldKm(frame.focusPosKm, frame.focusBasis, marsR, 77.58, 18.38, 0);
  const proj = projectWorldKmToScreen(jezeroWorld, frame, 1440, 900);
  assert.equal(proj.visible, true);
  assert.ok(Math.abs(proj.x - 720) < 0.5, `Expected Jezero dead-center X=720, got ${proj.x}`);
  assert.ok(Math.abs(proj.y - 450) < 0.5, `Expected Jezero dead-center Y=450, got ${proj.y}`);

  // Raycast center pixel back onto Mars sphere recovers (77.58, 18.38) accurately
  const hit = raycastFocusSphereLatLon(720, 450, 1440, 900, frame);
  assert.ok(hit);
  assert.ok(Math.abs(hit.lonDeg - 77.58) < 0.05);
  assert.ok(Math.abs(hit.latDeg - 18.38) < 0.05);

  // View-projection matrix contains finite Float32 values
  const vp = buildRtcViewProjectionMatrix(frame, 0.05, 50_000);
  assert.equal(vp.length, 16);
  for (const v of vp) {
    assert.ok(Number.isFinite(v), "View-projection matrix entry must be finite");
  }

  // Adaptive radius returns EXACT 1.000x physical radius throughout orbital & cislunar range, and smoothly boosts at deep-space AU
  const earthR = getBodyPhysicalRadiusKm("earth");
  assert.equal(computeAdaptiveBodyRadiusKm("earth", earthR, earthR * 3, true), earthR);
  assert.equal(computeAdaptiveBodyRadiusKm("earth", earthR, 384_400, true), earthR);
  const deepRadius = computeAdaptiveBodyRadiusKm("earth", earthR, 15 * AU_KM, false);
  assert.ok(deepRadius > earthR, "Deep-space visual radius should smoothly boost for visibility at 15 AU");

  // Smooth continuous flight from Earth orbit to Mars orbit
  const earthState = snapshot.find((b) => b.id === "earth")!;
  const marsState = snapshot.find((b) => b.id === "mars")!;
  const earthPos = { x: earthState.xAu * AU_KM, y: earthState.yAu * AU_KM, z: earthState.zAu * AU_KM };
  const marsPos = { x: marsState.xAu * AU_KM, y: marsState.yAu * AU_KM, z: marsState.zAu * AU_KM };
  const fromCam: TwinCameraState = {
    focusBodyId: "earth",
    lonDeg: 135,
    latDeg: -22,
    distanceKm: getDefaultFocusDistanceKm("earth"),
    tiltRad: 0.2,
    bearingRad: 0,
  };
  const toCam: TwinCameraState = {
    focusBodyId: "mars",
    lonDeg: 75,
    latDeg: 8,
    distanceKm: getDefaultFocusDistanceKm("mars"),
    tiltRad: 0.15,
    bearingRad: 0,
  };
  const flight = {
    startMs: 1000,
    durationMs: 1000,
    from: fromCam,
    to: toCam,
    fromFocusPosKm: earthPos,
    toFocusPosKm: marsPos,
  };
  const mid = evaluateCameraFlight(flight, 1500, marsPos);
  assert.equal(mid.done, false);
  assert.ok(mid.camera.distanceKm > fromCam.distanceKm, "Interplanetary flight arcs upward mid-journey");
  const end = evaluateCameraFlight(flight, 2100, marsPos);
  assert.equal(end.done, true);
  assert.equal(end.camera.focusBodyId, "mars");

  // Continuous scale readout across all orders of magnitude
  assert.match(formatContinuousScaleReadout(14 * AU_KM, 696_340, "sun").shortText, /14\.0 AU/);
  assert.match(formatContinuousScaleReadout(384_400 + earthR, earthR, "earth").shortText, /384k km/);
  assert.match(formatContinuousScaleReadout(earthR + 12.4, earthR, "earth").shortText, /12\.4 km/);
  assert.match(formatContinuousScaleReadout(earthR + 0.5, earthR, "earth").shortText, /500 m/);

  // Distance clamping honors surface floor & 210 AU ceiling
  assert.equal(clampCameraDistanceKm("earth", 1), getMinCameraDistanceKm("earth"));
  assert.ok(clampCameraDistanceKm("sun", 1e15) <= 210 * AU_KM + 1);
  assert.ok(Math.abs(vec3Length(latLonToLocalUnit(135, -24)) - 1) < 1e-12);
});

test("WebGL2 Spherical Quadtree Tile Engine: verified tile URLs, Mercator bounds, parent fallback UVs, and visible culling", () => {
  assert.equal(isTiledSurfaceBody("earth"), true);
  assert.equal(isTiledSurfaceBody("moon"), true);
  assert.equal(isTiledSurfaceBody("mars"), true);
  assert.equal(isTiledSurfaceBody("saturn"), false);

  assert.equal(getMaxTileZoom("earth", "dark"), 15);
  assert.equal(getMaxTileZoom("earth", "satellite"), 18);
  assert.equal(getMaxTileZoom("moon", "dark"), 7);
  assert.equal(getMaxTileZoom("mars", "dark"), 7);

  // Verified HTTPS tile URLs on explicit allow-listed origins (zero watermarked endpoints)
  const darkUrl = buildPlanetaryTileUrl("earth", "dark", "", 2, 3, 2);
  assert.equal(new URL(darkUrl).origin, WORLD_TILE_ORIGIN);
  assert.match(darkUrl, /World_Dark_Gray_Base\/MapServer\/tile\/2\/2\/3$/);

  const lightUrl = buildPlanetaryTileUrl("earth", "light", "", 2, 3, 2);
  assert.equal(new URL(lightUrl).origin, WORLD_TILE_ORIGIN);
  assert.match(lightUrl, /World_Light_Gray_Base\/MapServer\/tile\/2\/2\/3$/);

  const satImageryUrl = buildPlanetaryTileUrl("earth", "satellite", "", 2, 3, 1);
  assert.equal(new URL(satImageryUrl).origin, WORLD_TILE_ORIGIN);
  assert.match(satImageryUrl, /World_Imagery\/MapServer\/tile\/2\/1\/3$/);

  const satGibsUrl = buildPlanetaryTileUrl("earth", "satellite", "2026-12-05", 2, 3, 1);
  assert.equal(new URL(satGibsUrl).origin, "https://gibs.earthdata.nasa.gov");
  assert.match(satGibsUrl, /2026-12-05\/GoogleMapsCompatible_Level9\/2\/1\/3\.jpg$/);

  const satFallback = buildPlanetaryTileFallbackUrl("earth", "satellite", 2, 3, 1);
  assert.ok(satFallback && new URL(satFallback).origin === WORLD_TILE_ORIGIN);

  const moonUrl = buildPlanetaryTileUrl("moon", "dark", "2026-12-05", 2, 2, 1);
  assert.equal(new URL(moonUrl).origin, "https://cartocdn-gusc.global.ssl.fastly.net");
  assert.match(moonUrl, /opm-moon-basemap-v0-1\/all\/2\/2\/1\.png$/);

  const marsUrl = buildPlanetaryTileUrl("mars", "dark", "2026-12-05", 2, 2, 1);
  assert.equal(new URL(marsUrl).origin, "https://cartocdn-gusc.global.ssl.fastly.net");
  assert.match(marsUrl, /opm-mars-basemap-v0-2\/all\/2\/2\/1\.png$/);

  // Exact EPSG:3857 WebMercator bounds at z=1
  const nw = tileBoundsDeg(1, 0, 0);
  assert.equal(nw.lonMin, -180);
  assert.equal(nw.lonMax, 0);
  assert.ok(nw.latMax > 85 && Math.abs(nw.latMin) < 1e-9);

  // Parent fallback chain maps child (z=3, x=5, y=6) onto loaded ancestor (z=1, x=1, y=1) with exact sub-UV rect
  const loaded = new Map<string, string>([["1/1/1", "tex-root-se"]]);
  const fallback = resolveTileFallbackChain(3, 5, 6, (z, x, y) => loaded.get(`${z}/${x}/${y}`) ?? null);
  assert.ok(fallback);
  assert.equal(fallback.texture, "tex-root-se");
  assert.equal(fallback.sourceZ, 1);
  assert.equal(fallback.uv.u0, 0.25);
  assert.equal(fallback.uv.u1, 0.5);
  assert.equal(fallback.uv.v0, 0.5);
  assert.equal(fallback.uv.v1, 0.75);

  // Quadtree selects bounded visible tiles for Earth orbital view & deepens zoom at low altitude
  const at = new Date("2026-12-07T22:30:00Z");
  const snapshot = computeSolarSystemSnapshot(at);
  const earthR = getBodyPhysicalRadiusKm("earth");
  const orbFrame = computeTwinCameraFrame(
    { focusBodyId: "earth", lonDeg: 135, latDeg: -24, distanceKm: earthR * 3.0, tiltRad: 0.15, bearingRad: 0 },
    snapshot,
    at,
    1440,
    900,
  );
  const orbTiles = selectVisibleQuadtreeTiles({
    frame: orbFrame,
    bodyPosKm: orbFrame.focusPosKm,
    bodyRadiusKm: earthR,
    viewportWidth: 1440,
    viewportHeight: 900,
    maxZoom: 15,
    maxTiles: 48,
  });
  assert.ok(orbTiles.length >= 4 && orbTiles.length <= 48, `Expected 4..48 visible Earth tiles, got ${orbTiles.length}`);

  const lowZ = computeTargetTileZoom(earthR + 25, earthR, 900, 15);
  const highZ = computeTargetTileZoom(earthR + 15_000, earthR, 900, 15);
  assert.ok(lowZ > highZ, `Expected higher tile zoom at 25 km alt (${lowZ}) than 15,000 km alt (${highZ})`);
});

test("Subsolar Point Astronomy: exact solstices, March equinox, Dec 11 Coral Sea/QLD meridian, and 1-year solstice dwell sweep", () => {
  const evalSubsolar = (iso: string) => {
    const dt = new Date(iso);
    const snap = computeSolarSystemSnapshot(dt);
    const earth = snap.find((b) => b.id === "earth")!;
    const earthPosKm = { x: earth.xAu * AU_KM, y: earth.yAu * AU_KM, z: earth.zAu * AU_KM };
    return { pt: computeSubsolarPoint(dt, earthPosKm), earthPosKm };
  };

  // 1. June Solstice (~2026-06-21T08:24Z): Sun over Tropic of Cancer (+23.44 deg), near aphelion (> 151 Mkm)
  const june = evalSubsolar("2026-06-21T08:24:00Z");
  assert.ok(Math.abs(june.pt.latDeg - 23.44) < 0.15, `Expected June solstice lat ~+23.44 deg, got ${june.pt.latDeg}`);
  assert.ok(june.pt.surfaceDistanceToSunKm > 151_000_000 && june.pt.surfaceDistanceToSunKm < 153_000_000);
  assert.ok(Math.abs(june.pt.heliocentricKm - june.pt.surfaceDistanceToSunKm - 6_371) < 1e-6);
  assert.ok(Math.abs(vec3Length(june.pt.localUnit) - 1) < 1e-9);
  const juneSurfDist = vec3Length(vec3Sub(june.pt.worldPosKm, june.earthPosKm));
  assert.ok(Math.abs(juneSurfDist - 6_371) < 1e-4, `Expected subsolar worldPosKm on Earth radius 6371 km, got ${juneSurfDist}`);

  // 2. December Solstice (~2026-12-21T20:50Z): Sun over Tropic of Capricorn (-23.44 deg), near perihelion (< 148 Mkm)
  const decSol = evalSubsolar("2026-12-21T20:50:00Z");
  assert.ok(Math.abs(decSol.pt.latDeg + 23.44) < 0.15, `Expected Dec solstice lat ~-23.44 deg, got ${decSol.pt.latDeg}`);
  assert.ok(decSol.pt.surfaceDistanceToSunKm > 146_000_000 && decSol.pt.surfaceDistanceToSunKm < 148_000_000);

  // 3. March Equinox (~2026-03-20T14:46Z): Sun crossing Equator (~0 deg), max equatorial ground speed (~1668 km/h)
  const marEq = evalSubsolar("2026-03-20T14:46:00Z");
  assert.ok(Math.abs(marEq.pt.latDeg) < 0.25, `Expected March equinox lat ~0 deg, got ${marEq.pt.latDeg}`);
  assert.ok(marEq.pt.groundSpeedKmh > 1_665 && marEq.pt.groundSpeedKmh < 1_670);

  // 4. Dec 11 00:45 UTC: lat ~ -23.0 deg, lon in Coral Sea / Western Pacific meridian east of QLD, speed ~ 1535 km/h
  const dec11 = evalSubsolar("2026-12-11T00:45:00Z");
  assert.ok(Math.abs(dec11.pt.latDeg + 23.0) < 0.35, `Expected Dec 11 00:45 UTC lat ~-23.0 deg, got ${dec11.pt.latDeg}`);
  assert.ok(dec11.pt.lonDeg > 155 && dec11.pt.lonDeg < 175, `Expected Coral Sea / East QLD meridian, got ${dec11.pt.lonDeg}`);
  assert.ok(dec11.pt.groundSpeedKmh > 1_515 && dec11.pt.groundSpeedKmh < 1_560, `Expected ~1535 km/h, got ${dec11.pt.groundSpeedKmh}`);

  // Fast single-body helper matches full snapshot computation identically
  const fastPt = computeSubsolarAtUtcMs(Date.parse("2026-12-11T00:45:00Z"));
  assert.ok(Math.abs(fastPt.latDeg - dec11.pt.latDeg) < 1e-6);
  assert.ok(Math.abs(fastPt.lonDeg - dec11.pt.lonDeg) < 1e-6);

  // 5. Smooth Time Warp trail subdivision produces bounded angular steps (< 5 deg) across a 6-hour jump
  const tStart = Date.parse("2026-12-11T00:45:00Z");
  const tEnd = tStart + 6 * 3_600_000;
  const seg = sampleSubsolarTrailSegment(tStart, tEnd, 600_000, 160);
  assert.ok(seg.length >= 36, `Expected >= 36 subdivided points across 6h, got ${seg.length}`);
  for (let i = 1; i < seg.length; i += 1) {
    const dot = Math.max(-1, Math.min(1, vec3Dot(seg[i - 1]!.localUnit, seg[i]!.localUnit)));
    const angDeg = Math.acos(dot) * (180 / Math.PI);
    assert.ok(angDeg < 3.5, `Expected smooth subsolar trail step < 3.5 deg, got ${angDeg}`);
  }

  // 6. 1-Year 3,650-step subsolar exposure sweep spans +/-23.44 deg with denser dwell along the Tropics than the Equator
  const yearSweep = sampleSubsolarYearSweep(new Date("2026-12-11T00:45:00Z"), 3_650);
  assert.equal(yearSweep.length, 3_650);
  let minLat = 90;
  let maxLat = -90;
  let tropicBandCount = 0;
  let equatorBandCount = 0;
  for (const s of yearSweep) {
    if (s.latDeg < minLat) minLat = s.latDeg;
    if (s.latDeg > maxLat) maxLat = s.latDeg;
    if (Math.abs(s.latDeg) >= 20.0) tropicBandCount += 1;
    if (Math.abs(s.latDeg) <= 3.44) equatorBandCount += 1;
  }
  assert.ok(minLat < -23.3 && minLat > -23.6, `Expected minLat ~ -23.44, got ${minLat}`);
  assert.ok(maxLat > 23.3 && maxLat < 23.6, `Expected maxLat ~ +23.44, got ${maxLat}`);
  // Two 3.44-deg solstice dwell bands (total 6.88 deg) hold FAR more samples than the 6.88-deg equatorial band!
  assert.ok(
    tropicBandCount > equatorBandCount * 2.5,
    `Expected dense solstice dwell bands (${tropicBandCount}) >> equatorial crossings (${equatorBandCount})`,
  );
});

test("Photorealism math: analytical 1-Yr solstice dwell density, 60.2-deg Galactic plane basis, and 96-segment slerp", () => {
  // 1. Analytical subsolar dwell density peaks cleanly at Tropics (+/-23.44 deg), drops smoothly to 0 outside
  const dEq = computeSubsolarDwellDensity(0);
  const dMid = computeSubsolarDwellDensity(15);
  const dTropicS = computeSubsolarDwellDensity(-23.439);
  const dTropicN = computeSubsolarDwellDensity(23.439);
  const dOutside = computeSubsolarDwellDensity(28);
  assert.ok(Math.abs(dEq) < 1e-4, `Expected normalized equator dwell ~0, got ${dEq}`);
  assert.ok(dMid > dEq && dMid < dTropicS, `Expected monotonic rise from equator to tropics: ${dEq} < ${dMid} < ${dTropicS}`);
  assert.ok(dTropicS > 0.65 && Math.abs(dTropicS - dTropicN) < 1e-6, `Expected symmetric solstice peak, got ${dTropicS}`);
  assert.equal(dOutside, 0, "Expected zero subsolar dwell beyond +/-24.15 deg");

  // 2. Orthonormal J2000 Galactic plane basis tilted ~60.2 deg to the ecliptic
  const gal = computeGalacticPlaneBasis();
  assert.ok(Math.abs(vec3Length(gal.east0) - 1) < 1e-9);
  assert.ok(Math.abs(vec3Length(gal.east90) - 1) < 1e-9);
  assert.ok(Math.abs(vec3Length(gal.pole) - 1) < 1e-9);
  assert.ok(Math.abs(vec3Dot(gal.east0, gal.pole)) < 1e-9);
  assert.ok(Math.abs(vec3Dot(gal.east0, gal.east90)) < 1e-9);
  const inclDeg = Math.acos(Math.max(-1, Math.min(1, gal.pole.z))) * (180 / Math.PI);
  assert.ok(
    Math.abs(inclDeg - GALACTIC_ECLIPTIC_INCLINATION_DEG) < 0.05,
    `Expected Galactic inclination ~60.19 deg, got ${inclDeg}`,
  );

  // 3. Exact slerp midpoint stays unit length and bisects angular arc evenly across 96 segments
  const a = latLonToLocalUnit(153.0, -27.5);
  const b = latLonToLocalUnit(-122.4, 37.8);
  const mid = slerpUnitVec3(a, b, 0.5);
  assert.ok(Math.abs(vec3Length(mid) - 1) < 1e-9);
  const angA = Math.acos(Math.max(-1, Math.min(1, vec3Dot(a, mid))));
  const angB = Math.acos(Math.max(-1, Math.min(1, vec3Dot(b, mid))));
  assert.ok(Math.abs(angA - angB) < 1e-6, `Expected exact angular bisection, got ${angA} vs ${angB}`);
});

test("Photorealism Pass 2: NASA VIIRS Black Marble tiles, true-scale distant planets near Earth, near-plane orbit clipping, and 128-segment satellite rings", () => {
  // 1. NASA VIIRS Black Marble night-lights URL uses allow-listed gibs.earthdata.nasa.gov with WMTS {z}/{y}/{x}.png & maxZoom=8
  assert.equal(BLACK_MARBLE_MAX_ZOOM, 8);
  const bmUrl = buildNightLightsTileUrl(2, 1, 2);
  assert.equal(new URL(bmUrl).origin, "https://gibs.earthdata.nasa.gov");
  assert.equal(
    bmUrl,
    "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_Black_Marble/default/GoogleMapsCompatible_Level8/2/2/1.png",
  );
  const clampedBmUrl = buildNightLightsTileUrl(12, 3, 4);
  assert.match(clampedBmUrl, /GoogleMapsCompatible_Level8\/8\/4\/3\.png$/);
  assert.equal(nightLightsTileKey(2, 1, 2), "earth:night-lights:2/1/2");

  // 2. Distant planets stay at EXACT 1.000x physical scale when orbiting close to Earth (< 0.015 AU), ramping only in interplanetary space
  const saturnR = getBodyPhysicalRadiusKm("saturn");
  const jupiterR = getBodyPhysicalRadiusKm("jupiter");
  const earthOrbitDistKm = getDefaultFocusDistanceKm("earth"); // ~19,750 km
  assert.equal(
    computeAdaptiveBodyRadiusKm("saturn", saturnR, 9.5 * AU_KM, false, earthOrbitDistKm),
    saturnR,
    "Saturn must NOT inflate when orbiting close to Earth",
  );
  assert.equal(
    computeAdaptiveBodyRadiusKm("jupiter", jupiterR, 5.2 * AU_KM, false, earthOrbitDistKm),
    jupiterR,
    "Jupiter must NOT inflate when orbiting close to Earth",
  );
  const midMacro = computeAdaptiveBodyRadiusKm("saturn", saturnR, 9.5 * AU_KM, false, 0.12 * AU_KM);
  const fullMacro = computeAdaptiveBodyRadiusKm("saturn", saturnR, 9.5 * AU_KM, false, 18 * AU_KM);
  assert.ok(midMacro > saturnR && midMacro < fullMacro, "Adaptive boost should ramp smoothly between 0.015 AU and 0.25 AU");
  assert.ok(fullMacro > saturnR * 10, "Full Solar System overview retains clickable boosted orrery planets");

  // 3. Heliocentric planetary orbit fade suppresses diagonal grid lines near Earth and fades them in smoothly past 250,000 km
  assert.equal(computeHeliocentricOrbitFade(earthOrbitDistKm), 0);
  assert.equal(computeHeliocentricOrbitFade(250_000), 0);
  const midFade = computeHeliocentricOrbitFade(1_875_000);
  assert.ok(midFade > 0.45 && midFade < 0.55, `Expected ~0.5 midpoint orbit fade, got ${midFade}`);
  assert.equal(computeHeliocentricOrbitFade(3_500_000), 1);

  // 4. Camera near-plane polyline clipping eliminates behind-camera V-kink vertices cleanly
  const forward = { x: 0, y: 0, z: -1 };
  const clipped = clipPolylineToNearPlaneRtc(
    [
      { x: -100, y: 0, z: 50 }, // behind camera (depth = -50)
      { x: 100, y: 0, z: -150 }, // in front (depth = +150)
      { x: 200, y: 50, z: -300 }, // in front (depth = +300)
      { x: 300, y: 50, z: 20 }, // behind camera (depth = -20)
    ],
    forward,
    10,
  );
  assert.equal(clipped.length, 3 * 2 * 3, "Expected 3 clipped line segments (6 vertices = 18 floats)");
  for (let i = 0; i < clipped.length; i += 3) {
    const depth = -(clipped[i + 2] ?? 0);
    assert.ok(depth >= 10, `Every clipped vertex must stay strictly in front of near plane (>= 10 km), got ${depth}`);
  }

  // 5. Coarse 12-point satellite track slerp-subdivides to >= 128 silky smooth spherical ring segments
  const coarseTrack: { lon: number; lat: number }[] = [];
  for (let i = 0; i <= 12; i += 1) {
    coarseTrack.push({ lon: -180 + i * 30, lat: Math.sin((i / 12) * Math.PI * 2) * 51.6 });
  }
  const smoothRing = subdivideOrbitTrackUnitVectors(coarseTrack, 128);
  assert.ok(smoothRing.length >= 129, `Expected >= 129 vertices (128+ segments), got ${smoothRing.length}`);
  for (let i = 0; i < smoothRing.length; i += 1) {
    assert.ok(Math.abs(vec3Length(smoothRing[i]!) - 1) < 1e-6);
    if (i > 0) {
      const dot = Math.max(-1, Math.min(1, vec3Dot(smoothRing[i - 1]!, smoothRing[i]!)));
      const deg = Math.acos(dot) * (180 / Math.PI);
      assert.ok(deg < 4.5, `Expected silky segment angle < 4.5 deg, got ${deg}`);
    }
  }

  // 6. True 3D 128-segment circular inclined satellite orbital ring passes exactly through satellite at inclination 81.8 deg with uniform ~2.81 deg spacing
  const polarRing = buildSatelliteOrbitalRingUnits(110, 22, [{ lon: 110, lat: 22 }, { lon: 114, lat: 81.8 }], 128);
  assert.equal(polarRing.length, 129);
  const satUnit = latLonToLocalUnit(110, 22);
  assert.ok(vec3Dot(polarRing[0]!, satUnit) > 0.999999, "Ring must start directly on satellite position");
  assert.ok(vec3Dot(polarRing[128]!, satUnit) > 0.999999, "Ring must close cleanly on satellite position");
  let ringMaxLat = 0;
  for (let i = 1; i < polarRing.length; i += 1) {
    const u = polarRing[i]!;
    ringMaxLat = Math.max(ringMaxLat, Math.abs(Math.asin(Math.max(-1, Math.min(1, u.z))) * (180 / Math.PI)));
    const stepDeg = Math.acos(Math.max(-1, Math.min(1, vec3Dot(polarRing[i - 1]!, u)))) * (180 / Math.PI);
    assert.ok(Math.abs(stepDeg - 360 / 128) < 0.05, `Expected uniform ~2.81 deg segment step, got ${stepDeg}`);
  }
  assert.ok(Math.abs(ringMaxLat - 81.8) < 0.25, `Expected orbital inclination ~81.8 deg, got ${ringMaxLat}`);
});

test("True 1:1 Physical Scale: zero angular inflation across Sun, planets, moons, dwarfs, and spacecraft while preserving default Orrery mode", () => {
  const bodies = [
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
    "voyager-1",
    "voyager-2",
    "new-horizons",
  ] as const;

  for (const id of bodies) {
    const physR = getBodyPhysicalRadiusKm(id);
    // True 1:1 Scale returns EXACT 1.000x physical radius at arbitrary deep-space distances (1e9 km / 2e9 km)
    assert.equal(
      computeAdaptiveBodyRadiusKm(id, physR, 1e9, false, 2e9, true),
      physR,
      `${id} must remain strictly 1.000x physical radius when trueScale=true (unfocused)`,
    );
    assert.equal(
      computeAdaptiveBodyRadiusKm(id, physR, 1e9, true, 2e9, true),
      physR,
      `${id} must remain strictly 1.000x physical radius when trueScale=true (focused)`,
    );
  }

  // Custom ISS / spacecraft physical radius (0.055 km) also stays uninflated in trueScale=true
  assert.equal(computeAdaptiveBodyRadiusKm("iss", 0.055, 1e9, false, 2e9, true), 0.055);
  assert.equal(
    computeAdaptiveBodyRadiusKm("iss", getBodyPhysicalRadiusKm("iss"), 1e9, false, 2e9, true),
    getBodyPhysicalRadiusKm("iss"),
  );

  // Default Visual/Orrery mode (trueScale omitted or false) is 100% preserved
  for (const id of ["sun", "earth", "moon", "mars", "saturn", "jupiter", "pluto"] as const) {
    const physR = getBodyPhysicalRadiusKm(id);
    const defaultVal = computeAdaptiveBodyRadiusKm(id, physR, 1e9, false, 2e9);
    const explicitFalseVal = computeAdaptiveBodyRadiusKm(id, physR, 1e9, false, 2e9, false);
    assert.equal(defaultVal, explicitFalseVal, `${id} default trueScale must match explicit false`);
    assert.ok(defaultVal > physR, `${id} should retain Orrery angular boost at 1e9 km when trueScale=false`);
  }

  // Verify exact physical J2000 parent-relative moon distances (zero minimum-separation push)
  const snap = computeSolarSystemSnapshot(new Date("2026-12-13T12:00:00Z"));
  const earth = snap.find((b) => b.id === "earth")!;
  const moon = snap.find((b) => b.id === "moon")!;
  assert.ok(moon.parentRelXAu !== null && moon.parentRelYAu !== null && moon.parentRelZAu !== null);
  const earthMoonDistKm = Math.hypot(moon.parentRelXAu, moon.parentRelYAu, moon.parentRelZAu) * AU_KM;
  assert.ok(
    earthMoonDistKm > 356_000 && earthMoonDistKm < 407_000,
    `Expected exact physical Earth-Moon distance (356k..407k km), got ${earthMoonDistKm}`,
  );
  const earthRadiusRatio = earthMoonDistKm / getBodyPhysicalRadiusKm("earth");
  assert.ok(
    earthRadiusRatio > 55 && earthRadiusRatio < 64,
    `Expected ~60.3 Earth radii Earth-Moon separation, got ${earthRadiusRatio}`,
  );
  // Heliocentric position matches earth + parentRel to sub-meter accuracy
  const moonHelioDiffKm =
    Math.hypot(
      moon.xAu - (earth.xAu + moon.parentRelXAu),
      moon.yAu - (earth.yAu + moon.parentRelYAu),
      moon.zAu - (earth.zAu + moon.parentRelZAu),
    ) * AU_KM;
  assert.ok(moonHelioDiffKm < 1e-3, `Expected exact parent-relative lunar offset, diff=${moonHelioDiffKm} km`);
});

test("LiveSunChannel state, cycling, readout formatting, and ±0.36 UV NOAA caption-removal crop geometry", () => {
  assert.deepEqual(LIVE_SUN_CHANNEL_ORDER, ["304", "171", "195", "off"]);
  assert.equal(isLiveSunChannel("304"), true);
  assert.equal(isLiveSunChannel("171"), true);
  assert.equal(isLiveSunChannel("195"), true);
  assert.equal(isLiveSunChannel("off"), true);
  assert.equal(isLiveSunChannel("999"), false);

  assert.equal(nextLiveSunChannel("304"), "171");
  assert.equal(nextLiveSunChannel("171"), "195");
  assert.equal(nextLiveSunChannel("195"), "off");
  assert.equal(nextLiveSunChannel("off"), "304");

  assert.equal(getLiveSunChannelId("off"), 0);
  assert.equal(getLiveSunChannelId("304"), 1);
  assert.equal(getLiveSunChannelId("171"), 2);
  assert.equal(getLiveSunChannelId("195"), 3);

  assert.equal(formatLiveSunButtonLabel("304"), "Sun 304Å");
  assert.equal(formatLiveSunButtonLabel("171"), "Sun 171Å");
  assert.equal(formatLiveSunButtonLabel("195"), "Sun 195Å");
  assert.equal(formatLiveSunButtonLabel("off"), "Sun Off");

  const initial = createInitialLiveSunState("304");
  assert.equal(initial.channel, "304");
  assert.equal(initial.mode, "loading");
  assert.equal(initial.wavelengthAngstrom, 304);
  assert.equal(initial.instrument, "GOES-19 SUVI");

  const liveReadout = formatLiveSunReadout({
    ...initial,
    mode: "live",
    loadedFrames: 12,
    totalFrames: 12,
    latestObservedAt: "2026-12-14T18:04:00.000Z",
    currentFrameObservedAt: "2026-12-14T18:04:00.000Z",
  });
  assert.equal(liveReadout, "GOES-19 SUVI 304 Å · 18:04 UTC");
  assert.match(formatLiveSunReadout(createInitialLiveSunState("off")), /Off/);

  // Crop ±0.36 UV around (0.5, 0.5) on 1280x1280 permanently removes NOAA bottom caption (v >= 0.95)
  const crop = computeLiveSunCropRect(1280, 1280, [0.5, 0.5], 0.31);
  assert.ok(Math.abs(crop.sx - 179.2) < 0.1);
  assert.ok(Math.abs(crop.sy - 179.2) < 0.1);
  assert.ok(Math.abs(crop.sw - 921.6) < 0.1);
  assert.ok(Math.abs(crop.sh - 921.6) < 0.1);
  assert.ok((crop.sy + crop.sh) / 1280 <= 0.87, "Crop bottom must stay strictly above NOAA v>=0.95 caption strip");
  assert.ok(crop.croppedDiskRadiusUv > 0.41 && crop.croppedDiskRadiusUv < 0.44);
});

test("Heliocentric Earth-locked GOES-19 solar projection: 7.25° pole, seasonal B0, zero far-side duplication, and STEREO-A extensibility", () => {
  // 1. Sun's rotational pole has exact 7.25 deg Carrington inclination to J2000 ecliptic +Z
  const pole = computeSolarNorthPoleJ2000();
  assert.ok(Math.abs(vec3Length(pole) - 1) < 1e-12);
  const tiltDeg = (Math.acos(Math.max(-1, Math.min(1, pole.z))) * 180) / Math.PI;
  assert.ok(Math.abs(tiltDeg - SOLAR_AXIAL_TILT_DEG) < 1e-9, `Expected 7.25 deg tilt, got ${tiltDeg}`);

  // Cross-verify against IAU J2000 equatorial RA=286.13 deg, Dec=+63.87 deg rotated to ecliptic (eps=23.43928 deg)
  const deg2rad = Math.PI / 180;
  const ra = 286.13 * deg2rad;
  const dec = 63.87 * deg2rad;
  const eps = 23.43928 * deg2rad;
  const eqX = Math.cos(dec) * Math.cos(ra);
  const eqY = Math.cos(dec) * Math.sin(ra);
  const eqZ = Math.sin(dec);
  const iauPoleEcl = {
    x: eqX,
    y: eqY * Math.cos(eps) + eqZ * Math.sin(eps),
    z: -eqY * Math.sin(eps) + eqZ * Math.cos(eps),
  };
  const sepDeg = (Math.acos(Math.max(-1, Math.min(1, vec3Dot(pole, iauPoleEcl)))) * 180) / Math.PI;
  assert.ok(sepDeg < 0.05, `Expected Carrington pole to match IAU J2000 pole within 0.05 deg, got ${sepDeg}`);

  // 2. Seasonal sub-Earth heliographic latitude B0 over Earth's real Keplerian orbit
  const basisForDate = (iso: string) => {
    const snap = computeSolarSystemSnapshot(new Date(iso));
    const earth = snap.find((b) => b.id === "earth")!;
    return computeSolarObserverHemisphereBasis({
      id: "goes-19",
      label: "GOES-19 SUVI",
      observerPosKm: { x: earth.xAu * AU_KM, y: earth.yAu * AU_KM, z: earth.zAu * AU_KM },
    });
  };
  const sepBasis = basisForDate("2026-09-08T12:00:00Z");
  const marBasis = basisForDate("2026-03-06T12:00:00Z");
  const decBasis = basisForDate("2026-12-07T12:00:00Z");
  assert.ok(sepBasis.subObserverLatDeg > 7.0 && sepBasis.subObserverLatDeg <= 7.26, `Expected early Sep B0 ~ +7.25, got ${sepBasis.subObserverLatDeg}`);
  assert.ok(marBasis.subObserverLatDeg < -7.0 && marBasis.subObserverLatDeg >= -7.26, `Expected early Mar B0 ~ -7.25, got ${marBasis.subObserverLatDeg}`);
  assert.ok(Math.abs(decBasis.subObserverLatDeg) < 0.6, `Expected early Dec B0 ~ 0, got ${decBasis.subObserverLatDeg}`);

  // 3. Strict right-handed orthonormality: (right, north, dir)
  for (const b of [sepBasis, marBasis, decBasis]) {
    assert.ok(Math.abs(vec3Length(b.dir) - 1) < 1e-12);
    assert.ok(Math.abs(vec3Length(b.right) - 1) < 1e-12);
    assert.ok(Math.abs(vec3Length(b.north) - 1) < 1e-12);
    assert.ok(Math.abs(vec3Dot(b.dir, b.right)) < 1e-12);
    assert.ok(Math.abs(vec3Dot(b.dir, b.north)) < 1e-12);
    assert.ok(Math.abs(vec3Dot(b.right, b.north)) < 1e-12);
    const crossRN = vec3Cross(b.right, b.north);
    assert.ok(vec3Dot(crossRN, b.dir) > 1 - 1e-12, "Expected right x north == +dir (right-handed sky basis)");
  }

  // 4. Orthographic GOES-19 UV projection: Earth-facing hemisphere maps accurately; far side is NEVER duplicated
  const rUv = 0.424;
  const subEarthUv = projectSolarNormalToObserverDiskUv(decBasis.dir, decBasis, rUv);
  assert.equal(subEarthUv.visible, true);
  assert.ok(Math.abs(subEarthUv.u - 0.5) < 1e-9);
  assert.ok(Math.abs(subEarthUv.v - 0.5) < 1e-9);

  // Solar North slightly inside Earth-facing hemisphere maps to top of SUVI image (v < 0.5)
  const northPatch = vec3Normalize({
    x: decBasis.dir.x * 0.5 + decBasis.north.x * 0.866,
    y: decBasis.dir.y * 0.5 + decBasis.north.y * 0.866,
    z: decBasis.dir.z * 0.5 + decBasis.north.z * 0.866,
  });
  const northUv = projectSolarNormalToObserverDiskUv(northPatch, decBasis, rUv);
  assert.equal(northUv.visible, true);
  assert.ok(Math.abs(northUv.u - 0.5) < 1e-6);
  assert.ok(northUv.v < 0.2, `Expected Solar North near top (v < 0.2), got v=${northUv.v}`);

  // Solar West (+right) maps to right half (u > 0.5); Solar East (-right) maps to left half (u < 0.5)
  const westPatch = vec3Normalize({
    x: decBasis.dir.x * 0.5 + decBasis.right.x * 0.866,
    y: decBasis.dir.y * 0.5 + decBasis.right.y * 0.866,
    z: decBasis.dir.z * 0.5 + decBasis.right.z * 0.866,
  });
  const eastPatch = vec3Normalize({
    x: decBasis.dir.x * 0.5 - decBasis.right.x * 0.866,
    y: decBasis.dir.y * 0.5 - decBasis.right.y * 0.866,
    z: decBasis.dir.z * 0.5 - decBasis.right.z * 0.866,
  });
  assert.ok(projectSolarNormalToObserverDiskUv(westPatch, decBasis, rUv).u > 0.8);
  assert.ok(projectSolarNormalToObserverDiskUv(eastPatch, decBasis, rUv).u < 0.2);

  // Far side (exact limb dot=0, oblique far side dot<0, anti-Earth dot=-1): strictly visible === false
  const exactLimb = decBasis.right;
  const obliqueFar = vec3Normalize({
    x: -decBasis.dir.x * 0.35 + decBasis.right.x * 0.936,
    y: -decBasis.dir.y * 0.35 + decBasis.right.y * 0.936,
    z: -decBasis.dir.z * 0.35 + decBasis.right.z * 0.936,
  });
  const antiEarth = vec3Scale(decBasis.dir, -1);
  assert.equal(projectSolarNormalToObserverDiskUv(exactLimb, decBasis, rUv).visible, false);
  assert.equal(projectSolarNormalToObserverDiskUv(obliqueFar, decBasis, rUv).visible, false);
  assert.equal(projectSolarNormalToObserverDiskUv(antiEarth, decBasis, rUv).visible, false);

  // 5. Camera hemisphere helpers & classification for Earth-facing, Limb, and Far-side viewpoints
  const sunOrigin = { x: 0, y: 0, z: 0 };
  for (const expectedSide of ["earth-facing", "limb", "far-side"] as const) {
    const camLonLat = computeSolarHemisphereCameraLonLat(decBasis, expectedSide);
    const camDir = latLonToLocalUnit(camLonLat.lonDeg, camLonLat.latDeg);
    const camPos = vec3Scale(camDir, getBodyPhysicalRadiusKm("sun") * 4.5);
    const classified = classifySunCameraHemisphere(camPos, sunOrigin, decBasis);
    assert.equal(classified.side, expectedSide);
    if (expectedSide === "earth-facing") {
      assert.ok(
        classified.facingDot > 0.9999,
        `Expected Earth-facing camera squarely on Sun->Earth line of sight (facingDot > 0.9999), got ${classified.facingDot}`,
      );
    }
  }

  // 6. Extensibility: future spacecraft viewpoint (e.g. STEREO-A 55 deg ahead of Earth) & degenerate edge cases
  const stereoPos = vec3Scale(latLonToLocalUnit(decBasis.observerEclipticLonDeg + 55, 0), AU_KM);
  const stereoBasis = computeSolarObserverHemisphereBasis({
    id: "stereo-a",
    label: "STEREO-A EUVI",
    observerPosKm: stereoPos,
  });
  assert.equal(stereoBasis.observerId, "stereo-a");
  assert.ok(Math.abs(vec3Dot(stereoBasis.dir, decBasis.dir) - Math.cos(55 * deg2rad)) < 1e-4);

  const zeroFallback = computeSolarObserverHemisphereBasis({
    id: "custom",
    label: "Degenerate",
    observerPosKm: { x: 0, y: 0, z: 0 },
  });
  assert.ok(Math.abs(vec3Length(zeroFallback.dir) - 1) < 1e-12);
  assert.ok(Math.abs(vec3Dot(zeroFallback.dir, zeroFallback.north)) < 1e-12);

  const polarFallback = computeSolarObserverHemisphereBasis({
    id: "custom",
    label: "Polar Orbiter",
    observerPosKm: vec3Scale(pole, AU_KM),
  });
  assert.ok(Math.abs(vec3Length(polarFallback.north) - 1) < 1e-12);
  assert.ok(Math.abs(vec3Dot(polarFallback.dir, polarFallback.right)) < 1e-12);

  // 7. Honest Sun inspector copy helpers across live, loading, fallback, and off modes
  assert.equal(LIVE_SUN_HEMISPHERE_NOTICE, "Earth-facing hemisphere (GOES-19) · Far side unobserved");
  assert.match(formatSunHemisphereViewLabel("earth-facing", "304", -0.9, "live"), /Earth-facing.*GOES-19 live.*-0\.9°/);
  assert.match(formatSunHemisphereViewLabel("limb", "171", 7.2, "live"), /Earth limb.*\+7\.2°/);
  assert.match(formatSunHemisphereViewLabel("earth-facing", "195", -0.8, "loading"), /loading GOES-19/);
  assert.doesNotMatch(formatSunHemisphereViewLabel("earth-facing", "195", -0.8, "loading"), /GOES-19 live/);
  assert.match(formatSunHemisphereViewLabel("earth-facing", "195", -0.8, "fallback"), /unavailable.*procedural/i);
  assert.doesNotMatch(formatSunHemisphereViewLabel("earth-facing", "195", -0.8, "fallback"), /GOES-19 live/);
  assert.match(formatSunHemisphereViewLabel("far-side", "195", -0.8, "live"), /Far side.*unobserved/i);
  assert.match(formatSunHemisphereViewLabel("far-side", "195", -0.8, "loading"), /Far side.*unobserved/i);
  assert.match(formatSunHemisphereViewLabel("far-side", "off"), /Procedural/);
});
