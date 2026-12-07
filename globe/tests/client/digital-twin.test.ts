import assert from "node:assert/strict";
import test from "node:test";
import {
  buildRtcViewProjectionMatrix,
  clampCameraDistanceKm,
  computeAdaptiveBodyRadiusKm,
  computeBodyOrientationBasis,
  computeGmstRad,
  computeMarsRotationRad,
  computeTwinCameraFrame,
  evaluateCameraFlight,
  formatContinuousScaleReadout,
  getBodyPhysicalRadiusKm,
  getDefaultFocusDistanceKm,
  getMinCameraDistanceKm,
  latLonToLocalUnit,
  projectWorldKmToScreen,
  raycastFocusSphereLatLon,
  surfaceLatLonToWorldKm,
  vec3Dot,
  vec3Length,
  vec3Normalize,
  vec3Sub,
  type TwinCameraState,
} from "../../src/client/digital-twin-math.js";
import {
  buildPlanetaryTileFallbackUrl,
  buildPlanetaryTileUrl,
  computeTargetTileZoom,
  getMaxTileZoom,
  isTiledSurfaceBody,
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
  assert.equal(getMaxTileZoom("earth", "satellite"), 16);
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
