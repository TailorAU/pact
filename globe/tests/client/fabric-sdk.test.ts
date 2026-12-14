import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { computeTwinCameraFrame, getBodyPhysicalRadiusKm } from "../../src/client/digital-twin-math.js";
import type {
  FeatureSelectEvent,
  GeoJsonOverlaySpec,
  Model3dSpec,
  Timeline4dConfig,
} from "../../src/client/fabric-overlay-types.js";
import {
  buildCustomRasterTileUrl,
  buildDisplacedTilePatchGeometry,
  computeMilestoneTrackPercent,
  customRasterTileKey,
  DEFAULT_SCHEDULE_END_ISO,
  DEFAULT_SCHEDULE_START_ISO,
  doesTileIntersectBounds,
  filterModelsAtTime,
  filterOverlaysAtTime,
  handleEmbedFabricOverlayMessage,
  interpolateScheduleIso,
  intersectRayAabb,
  isWithinTemporalWindow,
  normalizePublicTruthBaseUrl,
  parseRgbaColor,
  pointInPolygonRings2D,
  resolvePublicFeedsFlags,
  resolveTimelineState,
  selectVisibleQuadtreeTiles,
  tileBoundsDeg,
  triangulateRing2D,
} from "../../src/client/tile-quadtree.js";
import { computeSolarSystemSnapshot } from "../../src/slices/solar/index.js";
import { GLOBE_PACKAGE_ROOT } from "../acceptance/gherkin-runner.js";

test("DEM Terrain Mesh: buildDisplacedTilePatchGeometry displaces vertices radially and computes sunlit sloped normals", () => {
  const tile = tileBoundsDeg(10, 896, 588);
  const midLon = (tile.lonMin + tile.lonMax) * 0.5;
  const midLat = (tile.latMin + tile.latMax) * 0.5;

  // Synthetic Gaussian hill peaking at 450 m at tile center
  const sampleHillM = (lat: number, lon: number): number => {
    const dLon = (lon - midLon) * 10;
    const dLat = (lat - midLat) * 10;
    return 450 * Math.exp(-(dLon * dLon + dLat * dLat));
  };

  const displaced = buildDisplacedTilePatchGeometry(tile, 8, 6371, sampleHillM, 2.0);
  assert.equal(displaced.hasElevation, true);
  assert.ok(displaced.maxElevationM > 400, `Expected peak > 400m, got ${displaced.maxElevationM}`);
  // 9x9 grid = 81 vertices * 9 floats = 729 floats
  assert.equal(displaced.vertices.length, 81 * 9);

  // Center vertex (ix=4, iy=4 => vertex index 40) must have positive elevation displacement (~0.9 km with 2x exag)
  const centerOff = (4 * 9 + 4) * 9;
  const centerElevKm = displaced.vertices[centerOff + 3]!;
  assert.ok(centerElevKm > 0.75 && centerElevKm <= 0.91, `Expected ~0.9 km displaced height, got ${centerElevKm}`);

  // Sloped flank vertex (ix=2, iy=4) must have a unit-length normal tilted away from pure radial Up!
  const flankOff = (4 * 9 + 2) * 9;
  const ux = displaced.vertices[flankOff]!;
  const uy = displaced.vertices[flankOff + 1]!;
  const uz = displaced.vertices[flankOff + 2]!;
  const nx = displaced.vertices[flankOff + 4]!;
  const ny = displaced.vertices[flankOff + 5]!;
  const nz = displaced.vertices[flankOff + 6]!;
  const nLen = Math.hypot(nx, ny, nz);
  assert.ok(Math.abs(nLen - 1) < 1e-5, `Expected unit normal, got length ${nLen}`);
  const dotUp = ux * nx + uy * ny + uz * nz;
  assert.ok(dotUp < 0.9999 && dotUp > 0.2, `Expected sloped normal tilted from radial Up, got dot=${dotUp}`);

  // Null elevation sampler yields flat patch (hasElevation=false, elevKm=0)
  const flat = buildDisplacedTilePatchGeometry(tile, 4, 6371, () => null, 1.0);
  assert.equal(flat.hasElevation, false);
  assert.equal(flat.vertices[3], 0);
});

test("Low-altitude site quadtree selection returns high-zoom tiles covering pitched site center without culling", () => {
  const at = new Date("2028-06-01T02:00:00Z");
  const snapshot = computeSolarSystemSnapshot(at);
  const earthR = getBodyPhysicalRadiusKm("earth");
  const frame = computeTwinCameraFrame(
    {
      focusBodyId: "earth",
      lonDeg: 135.0,
      latDeg: -25.015,
      distanceKm: earthR + 2.2,
      tiltRad: 38 * (Math.PI / 180),
      bearingRad: 0,
    },
    snapshot,
    at,
    1440,
    900,
  );
  const tiles = selectVisibleQuadtreeTiles({
    frame,
    bodyPosKm: frame.focusPosKm,
    bodyRadiusKm: earthR,
    viewportWidth: 1440,
    viewportHeight: 900,
    maxZoom: 15,
    maxTiles: 64,
  });
  assert.ok(tiles.length >= 2, `Expected >= 2 visible site tiles at 2.2 km alt, got ${tiles.length}`);
  assert.ok(
    tiles.some((t) => t.z >= 10 && t.lonMin <= 135.0 && t.lonMax >= 135.0 && t.latMin <= -25.0 && t.latMax >= -25.0),
    `Expected high-zoom tile covering (135.0, -25.0), got ${JSON.stringify(tiles.slice(0, 6))}`,
  );
});

test("Custom Raster Layers: URL templating (XYZ & TMS), cache key invalidation on urlTemplate update, and bounds clipping", () => {
  assert.equal(
    buildCustomRasterTileUrl("https://tiles.example.test/ortho/{z}/{x}/{y}.png", 12, 3584, 2352),
    "https://tiles.example.test/ortho/12/3584/2352.png",
  );
  // TMS {-y} flips y against 2^z - 1
  assert.equal(
    buildCustomRasterTileUrl("https://tiles.example.test/tms/{z}/{x}/{-y}.png", 2, 1, 1),
    "https://tiles.example.test/tms/2/1/2.png",
  );

  // Updating urlTemplate produces a distinct cache key so live setRasterLayer updates never serve stale tiles
  const k1 = customRasterTileKey("site-alpha-ortho", "https://tiles.example.test/v1/{z}/{x}/{y}.png", 10, 1, 2);
  const k2 = customRasterTileKey("site-alpha-ortho", "https://tiles.example.test/v2/{z}/{x}/{y}.png", 10, 1, 2);
  assert.notEqual(k1, k2);

  const tile = tileBoundsDeg(4, 14, 9);
  assert.equal(doesTileIntersectBounds(tile, undefined), true);
  assert.equal(
    doesTileIntersectBounds(tile, [tile.lonMin + 0.1, tile.latMin + 0.1, tile.lonMax - 0.1, tile.latMax - 0.1]),
    true,
  );
  assert.equal(doesTileIntersectBounds(tile, [-170, 50, -160, 60]), false);
});

test("GeoJSON Overlays & 3D Picking: concave ear-clipping, hole-aware point-in-polygon, RGBA parsing, and 3D Ray-AABB", () => {
  // Concave L-shaped polygon (6 vertices -> 4 triangles = 12 indices)
  const lShape: readonly (readonly [number, number])[] = [
    [135.0, -25.0],
    [135.2, -25.0],
    [135.2, -24.9],
    [135.1, -24.9],
    [135.1, -24.8],
    [135.0, -24.8],
    [135.0, -25.0],
  ];
  const tri = triangulateRing2D(lShape);
  assert.equal(tri.points.length, 6);
  assert.equal(tri.indices.length, 12);

  // Point-in-polygon with outer ring + inner courtyard hole
  const outer: readonly (readonly [number, number])[] = [
    [135.0, -25.0],
    [135.4, -25.0],
    [135.4, -24.6],
    [135.0, -24.6],
    [135.0, -25.0],
  ];
  const hole: readonly (readonly [number, number])[] = [
    [135.15, -24.85],
    [135.25, -24.85],
    [135.25, -24.75],
    [135.15, -24.75],
    [135.15, -24.85],
  ];
  assert.equal(pointInPolygonRings2D(135.05, -24.95, [outer, hole]), true);
  assert.equal(pointInPolygonRings2D(135.2, -24.8, [outer, hole]), false, "Point inside hole must be excluded");
  assert.equal(pointInPolygonRings2D(136.0, -24.8, [outer, hole]), false);

  // RGBA color parser (#RGB, #RRGGBB, #RRGGBBAA, rgba(...))
  const cHex = parseRgbaColor("#ff8000", [0, 0, 0, 1]);
  assert.ok(Math.abs(cHex[0] - 1) < 1e-3 && Math.abs(cHex[1] - 128 / 255) < 1e-3 && cHex[2] === 0);
  const cRgba = parseRgbaColor("rgba(56, 189, 248, 0.5)", [0, 0, 0, 1]);
  assert.ok(Math.abs(cRgba[3] - 0.5) < 1e-6);

  // Exact 3D Ray-AABB intersection for 3D GLB model picking
  const tHit = intersectRayAabb(
    { x: 0, y: 0, z: 10 },
    { x: 0, y: 0, z: -1 },
    [-2, -2, -2],
    [2, 2, 2],
  );
  assert.ok(tHit !== null && Math.abs(tHit - 8) < 1e-9);
  const tMiss = intersectRayAabb(
    { x: 5, y: 5, z: 10 },
    { x: 0, y: 0, z: -1 },
    [-2, -2, -2],
    [2, 2, 2],
  );
  assert.equal(tMiss, null);

  // FeatureSelectEvent payload contract check
  const sampleEvent: FeatureSelectEvent = {
    layerId: "site-alpha-zones",
    featureId: "facility-a-block",
    kind: "geojson",
    properties: { name: "Facility A", heightM: 42 },
    lngLat: [135.0, -25.0],
    elevationM: 215.5,
  };
  assert.equal(sampleEvent.layerId, "site-alpha-zones");
  assert.equal(sampleEvent.kind, "geojson");
  assert.equal(sampleEvent.elevationM, 215.5);
});

test("Project Schedule 4D Timeline (2026-2036): milestones, compliance-clash ordering, scrubbing, and visibleFrom/visibleUntil filtering", () => {
  const cfg: Timeline4dConfig = {
    mode: "schedule",
    startIso: DEFAULT_SCHEDULE_START_ISO,
    endIso: DEFAULT_SCHEDULE_END_ISO,
    initialIso: "2028-06-15T00:00:00Z",
    milestones: [
      { id: "ms-close", isoDate: "2035-01-01T00:00:00Z", label: "Closure Rehab", kind: "phase" },
      { id: "ms-clash", isoDate: "2030-07-01T00:00:00Z", label: "Permit Overlap", kind: "compliance-clash", severity: "critical" },
      { id: "ms-start", isoDate: "2027-01-01T00:00:00Z", label: "Site Alpha Mobilisation", kind: "milestone" },
    ],
  };

  const resolved = resolveTimelineState(cfg);
  assert.equal(resolved.mode, "schedule");
  assert.deepEqual(
    resolved.milestones.map((m) => m.id),
    ["ms-start", "ms-clash", "ms-close"],
  );

  // Midpoint track percent for 2031-07-01 across 2026..2036 is ~50%
  const midPct = computeMilestoneTrackPercent("2031-07-01T00:00:00Z", DEFAULT_SCHEDULE_START_ISO, DEFAULT_SCHEDULE_END_ISO);
  assert.ok(midPct > 48 && midPct < 52, `Expected ~50%, got ${midPct}`);
  assert.equal(computeMilestoneTrackPercent("2020-01-01T00:00:00Z", DEFAULT_SCHEDULE_START_ISO, DEFAULT_SCHEDULE_END_ISO), 0);
  assert.equal(computeMilestoneTrackPercent("2045-01-01T00:00:00Z", DEFAULT_SCHEDULE_START_ISO, DEFAULT_SCHEDULE_END_ISO), 100);

  // Scrubbing fraction 0 -> start, 1 -> end
  assert.equal(interpolateScheduleIso(0, DEFAULT_SCHEDULE_START_ISO, DEFAULT_SCHEDULE_END_ISO), DEFAULT_SCHEDULE_START_ISO);
  assert.equal(interpolateScheduleIso(1, DEFAULT_SCHEDULE_START_ISO, DEFAULT_SCHEDULE_END_ISO), DEFAULT_SCHEDULE_END_ISO);

  // Temporal window filtering for overlays & 3D models
  const overlays: readonly GeoJsonOverlaySpec[] = [
    {
      id: "phase-1-pad",
      visibleFrom: "2026-06-01T00:00:00Z",
      visibleUntil: "2030-12-31T23:59:59Z",
      data: { type: "FeatureCollection", features: [] },
    },
    {
      id: "phase-2-expansion",
      visibleFrom: "2031-01-01T00:00:00Z",
      visibleUntil: "2036-12-31T23:59:59Z",
      data: { type: "FeatureCollection", features: [] },
    },
    {
      id: "hidden-layer",
      visible: false,
      data: { type: "FeatureCollection", features: [] },
    },
  ];
  const models: readonly Model3dSpec[] = [
    { id: "facility-a", lat: -25.0, lon: 135.0, visibleFrom: "2027-01-01T00:00:00Z", visibleUntil: "2032-12-31T00:00:00Z" },
    { id: "facility-b", lat: -25.01, lon: 135.01, visibleFrom: "2033-01-01T00:00:00Z" },
  ];

  assert.deepEqual(
    filterOverlaysAtTime(overlays, "2028-06-15T00:00:00Z").map((o) => o.id),
    ["phase-1-pad"],
  );
  assert.deepEqual(
    filterOverlaysAtTime(overlays, "2033-06-15T00:00:00Z").map((o) => o.id),
    ["phase-2-expansion"],
  );
  assert.deepEqual(
    filterModelsAtTime(models, "2029-01-01T00:00:00Z").map((m) => m.id),
    ["facility-a"],
  );
  assert.deepEqual(
    filterModelsAtTime(models, "2034-01-01T00:00:00Z").map((m) => m.id),
    ["facility-b"],
  );
  assert.equal(isWithinTemporalWindow(Date.parse("2026-01-01T00:00:00Z"), "2026-06-01T00:00:00Z"), false);
});

test("Public 4D Pass-Through config normalization & feed flag resolution", () => {
  assert.equal(normalizePublicTruthBaseUrl("https://pact.tailor.au///"), "https://pact.tailor.au");
  assert.equal(normalizePublicTruthBaseUrl(undefined), "");

  // When publicTruthBaseUrl is provided without publicFeeds, streams core public 4D feeds read-only
  const withBase = resolvePublicFeedsFlags({ publicTruthBaseUrl: "https://pact.tailor.au" });
  assert.equal(withBase.graph, true);
  assert.equal(withBase.solar, true);
  assert.equal(withBase.energy, true);
  assert.equal(withBase.flights, true);

  // Explicit toggles override defaults cleanly
  const explicit = resolvePublicFeedsFlags({
    publicTruthBaseUrl: "https://pact.tailor.au",
    publicFeeds: { energy: true, flights: false, truth: true, weather: true },
  });
  assert.equal(explicit.energy, true);
  assert.equal(explicit.flights, false);
  assert.equal(explicit.truth, true);
  assert.equal(explicit.weather, true);
  assert.equal(explicit.graph, false);

  // Offline/standalone config with neither publicTruthBaseUrl nor publicFeeds performs zero unrequested fetches
  const offline = resolvePublicFeedsFlags({});
  assert.equal(Object.values(offline).some(Boolean), false);
});

test("/globe/embed browser-local Fabric postMessage actions (setTime, mountGeoJsonOverlay, unmountOverlay) enforce strict origin/source/schema checks", () => {
  const parentWin = { role: "parent" };
  const spoofWin = { role: "spoof" };
  const policy = { allowedParentOrigins: ["https://loom.example.test"] };

  // 1. setTime accepted & normalized to canonical ISO UTC
  const timeOk = handleEmbedFabricOverlayMessage(
    { origin: "https://loom.example.test", source: parentWin, data: { type: "setTime", isoDate: "2030-05-01" } },
    parentWin,
    policy,
  );
  assert.equal(timeOk.accepted, true);
  assert.equal(timeOk.outbound?.targetOrigin, "https://loom.example.test");
  assert.deepEqual(timeOk.outbound?.payload, { type: "timeUpdated", isoDate: "2030-05-01T00:00:00.000Z" });

  // 2. mountGeoJsonOverlay accepted (both nested overlay and flat forms)
  const fc = {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: { name: "Site Alpha Pad" },
        geometry: { type: "Point", coordinates: [135.0, -25.0] },
      },
    ],
  };
  const mountOk = handleEmbedFabricOverlayMessage(
    {
      origin: "https://loom.example.test",
      source: parentWin,
      data: {
        type: "mountGeoJsonOverlay",
        overlay: { id: "site-alpha-overlay", data: fc, style: { fillColor: "#38bdf8", opacity: 0.7 }, visible: true },
      },
    },
    parentWin,
    policy,
  );
  assert.equal(mountOk.accepted, true);
  assert.deepEqual(mountOk.outbound?.payload, { type: "overlayMounted", id: "site-alpha-overlay" });

  // 3. unmountOverlay accepted
  const unmountOk = handleEmbedFabricOverlayMessage(
    { origin: "https://loom.example.test", source: parentWin, data: { type: "unmountOverlay", id: "site-alpha-overlay" } },
    parentWin,
    policy,
  );
  assert.equal(unmountOk.accepted, true);
  assert.deepEqual(unmountOk.outbound?.payload, { type: "overlayUnmounted", id: "site-alpha-overlay" });

  // 4. Reject untrusted origin, null origin, spoof source, prototype pollution ID, invalid CSS color, and malformed date
  const badCases = [
    { origin: "https://evil.example.test", source: parentWin, data: { type: "setTime", isoDate: "2030-05-01" } },
    { origin: "null", source: parentWin, data: { type: "setTime", isoDate: "2030-05-01" } },
    { origin: "https://loom.example.test", source: spoofWin, data: { type: "setTime", isoDate: "2030-05-01" } },
    { origin: "https://loom.example.test", source: parentWin, data: { type: "setTime", isoDate: "not-a-date" } },
    { origin: "https://loom.example.test", source: parentWin, data: { type: "unmountOverlay", id: "__proto__" } },
    {
      origin: "https://loom.example.test",
      source: parentWin,
      data: {
        type: "mountGeoJsonOverlay",
        overlay: { id: "bad-color", data: fc, style: { fillColor: "url(javascript:alert(1))" } },
      },
    },
    {
      origin: "https://loom.example.test",
      source: parentWin,
      data: { type: "mountGeoJsonOverlay", overlay: { id: "extra", data: fc, injected: true } },
    },
  ];
  for (const ev of badCases) {
    assert.equal(handleEmbedFabricOverlayMessage(ev, parentWin, policy).accepted, false);
  }
});

test("Built ESM SDK bundle (dist/client/pact-globe-sdk.js & dist/sdk/index.js) exports mountPactGlobe, DEM decoders, and GLB ENU helpers", async () => {
  const clientSdkPath = path.join(GLOBE_PACKAGE_ROOT, "dist", "client", "pact-globe-sdk.js");
  const pkgSdkPath = path.join(GLOBE_PACKAGE_ROOT, "dist", "sdk", "index.js");
  const sdkTypesPath = path.join(GLOBE_PACKAGE_ROOT, "dist", "sdk-types", "client", "sdk.d.ts");
  assert.equal(fs.existsSync(clientSdkPath), true, `Missing browser ESM SDK bundle: ${clientSdkPath}`);
  assert.equal(fs.existsSync(pkgSdkPath), true, `Missing package ESM SDK bundle: ${pkgSdkPath}`);
  assert.equal(fs.existsSync(sdkTypesPath), true, `Missing SDK TypeScript declarations: ${sdkTypesPath}`);

  const mod = (await import(`file://${clientSdkPath.replace(/\\/g, "/")}`)) as Record<string, unknown>;
  assert.equal(typeof mod["mountPactGlobe"], "function");
  assert.equal(typeof mod["decodeTerrariumElevationM"], "function");
  assert.equal(typeof mod["decodeTerrainRgbElevationM"], "function");
  assert.equal(typeof mod["parseGlb"], "function");
  assert.equal(typeof mod["buildRightHandedEnuMatrix"], "function");
  assert.equal(typeof mod["TerrainDemSampler"], "function");

  const decodeTerrarium = mod["decodeTerrariumElevationM"] as (r: number, g: number, b: number) => number;
  assert.equal(decodeTerrarium(128, 0, 0), 0);
});

// Ensure standalone subsurface 4D & physics SDK test suites run automatically under npm test & npm run test:client
import "./subsurface.test.js";
import "./physics-sdk.test.js";
