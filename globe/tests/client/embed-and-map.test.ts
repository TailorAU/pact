import assert from "node:assert/strict";
import test from "node:test";
import {
  buildCelestialGraphData,
  buildCelestialMapStyle,
  buildEpistemicEdgesGeoJson,
  buildEpistemicNodesGeoJson,
  CELESTIAL_BODIES,
  CELESTIAL_IMAGERY_ORIGIN,
  computeLaidOutNodePositions,
  getCelestialBodySpec,
  getCelestialSurfaceLayerId,
  getCelestialSurfaceSourceId,
  isCelestialBodyId,
  isEarthOnlyTelemetryAllowed,
  isOpaqueOriginValue,
  MARS_OPM_TILE_URL,
  MOON_OPM_TILE_URL,
  OPENFREEMAP_DARK_STYLE,
  OPENFREEMAP_LIGHT_STYLE,
  pickForegroundEpistemicFeatureId,
  resolveHandshakeReadyOrigin,
} from "../../src/client/map-helpers.js";
import {
  applyUtcDatePreservingTimeOfDay,
  clampCameraPitch,
  clampCameraZoom,
  computeCameraBasis,
  describePactAutonomyTier,
  extractSpaceWeatherFromSolarEnvelope,
  formatEarthDistance,
  formatHeliocentricAu,
  formatLightTimeSeconds,
  formatLocalTimeHm,
  formatSpaceWeatherPill,
  formatUtcAndLocalClockTimestamp,
  formatUtcClockTimestamp,
  mapOrreryRadius,
  mapSolarBodiesToScenePositions,
  projectWorldPoint,
  recommendedFocusZoomForBody,
  resolveInitialGlobeView,
  SOLAR_TIME_WARP_PRESETS,
  type SolarBodyStateLike,
} from "../../src/client/solar-state.js";
import type { ProjectedNode4D } from "../../src/ports/epistemic-graph.js";
import { PROJECTED_REFERENCE_GRAPH, REFERENCE_EPISTEMIC_EDGES, REFERENCE_EPISTEMIC_METADATA } from "../../src/server/reference-graph.js";
import { validateExternalEntityUrl } from "../../src/slices/security/index.js";

function makeCanberraNode(id: string, z = 1): ProjectedNode4D {
  return {
    id,
    x: 149.13,
    y: -35.2809,
    z,
    effectiveTimestampMs: Date.UTC(2020, 0, 1),
    placeless: false,
    jurisdiction: "AU",
    badge: "reference",
    shaderColorHex: "#38bdf8",
    dashedEdge: false,
    epistemicTier: "institutional",
    authorityHq: { body: "Parliament of Australia", city: "Canberra", lon: 149.13, lat: -35.2809 },
  };
}

test("PGB-003: layoutDenseJurisdictionPillar separates co-located Canberra nodes and clusters dense pillars at overview zoom", () => {
  const groundNodes = PROJECTED_REFERENCE_GRAPH.filter((n) => !n.placeless);
  const canberraRaw = groundNodes.filter((n) => n.jurisdiction === "AU");
  assert.ok(canberraRaw.length >= 2, "Reference graph should contain >= 2 co-located AU/Canberra nodes");

  const laidOut = computeLaidOutNodePositions(groundNodes, 3.0);
  const canberraLaidOut = laidOut.filter((p) => canberraRaw.some((c) => c.id === p.id));
  assert.equal(canberraLaidOut.length, canberraRaw.length);

  // Co-located Canberra nodes must have distinct separated coordinates (never stacked identically)
  const coordSet = new Set(canberraLaidOut.map((p) => `${p.lon.toFixed(4)},${p.lat.toFixed(4)}`));
  assert.equal(coordSet.size, canberraLaidOut.length, "Co-located Canberra nodes must separate cleanly");
  for (const p of canberraLaidOut) {
    assert.ok(Number.isFinite(p.altitudePx) && p.altitudePx >= 0);
  }

  // Dense > 12 co-located nodes at overview zoom <= 6 cluster into selectable summary pillars conserving count
  const denseCanberra = Array.from({ length: 24 }, (_, idx) => makeCanberraNode(`urn:pact:au:statute-${idx}`, idx % 3));
  const overviewGeo = buildEpistemicNodesGeoJson(denseCanberra, {}, 4.0) as {
    features: { properties: { clusterCount: number; kind: string } }[];
  };
  const totalCount = overviewGeo.features.reduce((sum, f) => sum + f.properties.clusterCount, 0);
  assert.equal(totalCount, 24);
  assert.ok(overviewGeo.features.every((f) => f.properties.kind === "cluster"));

  // Edges connect cleanly across antimeridian with finite coordinates
  const enrichedEdges = REFERENCE_EPISTEMIC_EDGES.map((e) => ({ ...e, dashed: false }));
  const edgesGeo = buildEpistemicEdgesGeoJson(groundNodes, enrichedEdges, 2.5) as {
    features: { geometry: { type: string; coordinates: [number, number][] } }[];
  };
  assert.ok(edgesGeo.features.length > 0);
  for (const feat of edgesGeo.features) {
    assert.equal(feat.geometry.type, "LineString");
    assert.ok(feat.geometry.coordinates.length >= 2);
  }

  // Foreground depth-ordered picking prefers higher-Z (smaller ndcZ) orb
  const picked = pickForegroundEpistemicFeatureId([
    { properties: { id: "node-low", z: 0 } },
    { properties: { id: "node-high", z: 4 } },
    { properties: { id: "node-mid", z: 2 } },
  ]);
  assert.equal(picked, "node-high");

  // Light basemap URL exists on same allow-listed OpenFreeMap origin alongside Dark
  assert.equal(new URL(OPENFREEMAP_DARK_STYLE).origin, "https://tiles.openfreemap.org");
  assert.equal(new URL(OPENFREEMAP_LIGHT_STYLE).origin, "https://tiles.openfreemap.org");
  assert.notEqual(OPENFREEMAP_LIGHT_STYLE, OPENFREEMAP_DARK_STYLE);
  assert.ok(buildEpistemicNodesGeoJson(groundNodes, REFERENCE_EPISTEMIC_METADATA, 2.1));
});

test("PGB-004: resolveHandshakeReadyOrigin initializes exact allowlisted origin on boot (never '*') and detects opaque sandbox", () => {
  // Single allowlisted parent origin works immediately on boot even without document.referrer
  assert.equal(resolveHandshakeReadyOrigin(["http://127.0.0.1:18091"], ""), "http://127.0.0.1:18091");

  // Multiple allowlisted origins match exact referrer origin
  assert.equal(
    resolveHandshakeReadyOrigin(["https://app.example", "https://workspace.example"], "https://workspace.example/fabric/1"),
    "https://workspace.example",
  );

  // Multiple origins with unallowlisted or empty referrer fail closed (null)
  assert.equal(resolveHandshakeReadyOrigin(["https://a.example", "https://b.example"], "https://evil.example/"), null);
  assert.equal(resolveHandshakeReadyOrigin(["https://a.example", "https://b.example"], ""), null);

  // Wildcard "*" and "null" are strictly rejected fail-closed
  assert.equal(resolveHandshakeReadyOrigin(["*"], "https://a.example"), null);
  assert.equal(resolveHandshakeReadyOrigin(["null"], ""), null);
  assert.equal(resolveHandshakeReadyOrigin([], ""), null);

  // Opaque-origin detection for <iframe sandbox="allow-scripts"> (without allow-same-origin)
  assert.equal(isOpaqueOriginValue("null", "null"), true);
  assert.equal(isOpaqueOriginValue("null", "http://127.0.0.1:8090"), true);
  assert.equal(isOpaqueOriginValue("http://127.0.0.1:8090", "http://127.0.0.1:8090"), false);
});

test("Celestial switcher: Earth | Moon | Mars specs, CORS WebMercator tiles, telemetry suppression, and planetary landmark graphs", () => {
  assert.deepEqual(CELESTIAL_BODIES, ["earth", "moon", "mars"]);
  assert.equal(isCelestialBodyId("earth"), true);
  assert.equal(isCelestialBodyId("moon"), true);
  assert.equal(isCelestialBodyId("mars"), true);
  assert.equal(isCelestialBodyId("venus"), false);

  // Earth-only telemetry strictly allowed on Earth and suppressed on Moon & Mars
  assert.equal(isEarthOnlyTelemetryAllowed("earth"), true);
  assert.equal(isEarthOnlyTelemetryAllowed("moon"), false);
  assert.equal(isEarthOnlyTelemetryAllowed("mars"), false);

  // Verified single public HTTPS origin for both Moon & Mars WebMercator XYZ tiles
  assert.equal(new URL(MOON_OPM_TILE_URL).origin, CELESTIAL_IMAGERY_ORIGIN);
  assert.equal(new URL(MARS_OPM_TILE_URL).origin, CELESTIAL_IMAGERY_ORIGIN);
  assert.match(MOON_OPM_TILE_URL, /\{z\}\/\{x\}\/\{y\}\.png$/);
  assert.match(MARS_OPM_TILE_URL, /\{z\}\/\{x\}\/\{y\}\.png$/);

  for (const body of ["moon", "mars"] as const) {
    const spec = getCelestialBodySpec(body);
    assert.equal(spec.id, body);
    assert.ok(spec.tileUrl !== null);
    assert.equal(new URL(spec.tileUrl!).origin, CELESTIAL_IMAGERY_ORIGIN);

    const style = buildCelestialMapStyle(body, "globe") as {
      version: number;
      projection: { type: string };
      sources: Record<string, { type: string; tiles: string[]; maxzoom: number }>;
      layers: { id: string; type: string }[];
      glyphs?: unknown;
      sprite?: unknown;
    };
    assert.equal(style.version, 8);
    assert.equal(style.projection.type, "globe");
    assert.equal(style.glyphs, undefined, "Celestial style must not fetch external font glyphs");
    assert.equal(style.sprite, undefined, "Celestial style must not fetch external sprites");
    const expectedSourceId = getCelestialSurfaceSourceId(body);
    const expectedLayerId = getCelestialSurfaceLayerId(body);
    assert.equal(style.sources[expectedSourceId]?.type, "raster");
    assert.deepEqual(style.sources[expectedSourceId]?.tiles, [spec.tileUrl]);
    assert.ok(style.layers.some((l) => l.id === expectedLayerId && l.type === "raster"));

    const graph = buildCelestialGraphData(body);
    assert.equal(graph.snapshot.groundNodes.length, 6);
    assert.ok(graph.snapshot.universalAxioms.length >= 2);
    assert.ok(graph.edges.length >= 4);

    for (const node of graph.snapshot.groundNodes) {
      assert.equal(typeof node.x, "number");
      assert.equal(typeof node.y, "number");
      assert.ok((node.x as number) >= -180 && (node.x as number) <= 180);
      assert.ok((node.y as number) >= -85 && (node.y as number) <= 85);
      const meta = graph.metadata[node.id];
      assert.ok(meta, `Missing metadata for ${node.id}`);
      if (meta.sourceUrl) {
        assert.equal(validateExternalEntityUrl(meta.sourceUrl), true, `Invalid external URL for ${node.id}`);
      }
    }

    const nodesGeo = buildEpistemicNodesGeoJson(graph.snapshot.groundNodes, graph.metadata, 2.0) as {
      features: { geometry: { coordinates: [number, number] }; properties: { id: string } }[];
    };
    assert.equal(nodesGeo.features.length, 6);
    const edgesGeo = buildEpistemicEdgesGeoJson(graph.snapshot.groundNodes, graph.edges, 2.0) as {
      features: { geometry: { type: string; coordinates: [number, number][] } }[];
    };
    assert.ok(edgesGeo.features.length >= graph.edges.length);
    for (const feat of edgesGeo.features) {
      assert.equal(feat.geometry.type, "LineString");
      assert.ok(feat.geometry.coordinates.length >= 2);
    }
  }

  // Earth restoration spec carries default Earth camera and zero planetary tile override
  const earthSpec = getCelestialBodySpec("earth");
  assert.equal(earthSpec.tileUrl, null);
  assert.deepEqual(earthSpec.defaultCenter, [135, -24]);
});

test("Solar System 4D client: route/hash view resolution, System <-> Earth transitions, Orrery/True-AU 3D projection, and telemetry formatting", () => {
  // Route + hash view resolution
  assert.deepEqual(resolveInitialGlobeView("system", null), {
    viewMode: "system",
    focusBodyId: "sun",
    openInspector: false,
  });
  assert.deepEqual(resolveInitialGlobeView("earth", null), {
    viewMode: "earth",
    focusBodyId: "earth",
    openInspector: false,
  });
  assert.deepEqual(resolveInitialGlobeView("system", "earth"), {
    viewMode: "earth",
    focusBodyId: "earth",
    openInspector: false,
  });
  assert.deepEqual(resolveInitialGlobeView("system", "moon"), {
    viewMode: "system",
    focusBodyId: "moon",
    openInspector: true,
  });
  assert.deepEqual(resolveInitialGlobeView("system", "mars"), {
    viewMode: "system",
    focusBodyId: "mars",
    openInspector: true,
  });
  assert.deepEqual(resolveInitialGlobeView("earth", "system"), {
    viewMode: "system",
    focusBodyId: "sun",
    openInspector: false,
  });

  // Orrery radial compression is strictly monotonic from Sun to Voyager 1
  const sampleAu = [0, 0.39, 0.72, 1.0, 1.52, 2.77, 5.2, 9.54, 19.2, 30.1, 39.5, 60, 138, 166];
  const mappedR = sampleAu.map(mapOrreryRadius);
  assert.equal(mappedR[0], 0);
  for (let i = 1; i < mappedR.length; i += 1) {
    assert.ok(mappedR[i]! > mappedR[i - 1]!, `Expected monotonic Orrery radius at index ${i}`);
  }

  // Moon & Saturn satellite scene offsets stay clearly separated from parent planet in Orrery mode
  const mockBodies: SolarBodyStateLike[] = [
    {
      id: "sun",
      name: "Sun",
      kind: "star",
      parentId: null,
      xAu: 0,
      yAu: 0,
      zAu: 0,
      parentRelXAu: null,
      parentRelYAu: null,
      parentRelZAu: null,
      parentDistanceKm: null,
      heliocentricAu: 0,
      earthDistanceAu: 1,
      earthDistanceKm: 149_597_870.7,
      oneWayLightSeconds: 499.005,
      orbitalSpeedKms: 0,
      pactAutonomyTier: "inner-solar",
      hasSurfaceGlobe: false,
    },
    {
      id: "earth",
      name: "Earth",
      kind: "planet",
      parentId: "sun",
      xAu: 1,
      yAu: 0,
      zAu: 0,
      parentRelXAu: null,
      parentRelYAu: null,
      parentRelZAu: null,
      parentDistanceKm: null,
      heliocentricAu: 1,
      earthDistanceAu: 0,
      earthDistanceKm: 0,
      oneWayLightSeconds: 0,
      orbitalSpeedKms: 29.78,
      pactAutonomyTier: "earth-local",
      hasSurfaceGlobe: true,
    },
    {
      id: "moon",
      name: "Moon",
      kind: "moon",
      parentId: "earth",
      xAu: 1.00257,
      yAu: 0,
      zAu: 0,
      parentRelXAu: 0.00257,
      parentRelYAu: 0,
      parentRelZAu: 0,
      parentDistanceKm: 384_400,
      heliocentricAu: 1.00257,
      earthDistanceAu: 0.00257,
      earthDistanceKm: 384_400,
      oneWayLightSeconds: 1.282,
      orbitalSpeedKms: 1.022,
      pactAutonomyTier: "cislunar",
      hasSurfaceGlobe: false,
    },
  ];
  const orreryPos = mapSolarBodiesToScenePositions(mockBodies, "orrery");
  const earthOrr = orreryPos.get("earth")!;
  const moonOrr = orreryPos.get("moon")!;
  assert.ok(Math.hypot(moonOrr.x - earthOrr.x, moonOrr.y - earthOrr.y, moonOrr.z - earthOrr.z) >= 10);

  const truePos = mapSolarBodiesToScenePositions(mockBodies, "true-au");
  const earthTrue = truePos.get("earth")!;
  const moonTrue = truePos.get("moon")!;
  assert.ok(Math.abs(earthTrue.x - 92) < 1e-6);
  assert.ok(Math.abs(moonTrue.x - earthTrue.x - 0.00257 * 92) < 1e-4);

  // 3D Camera projection centers target at (halfW, halfH) and clamps zoom/pitch safely
  assert.equal(clampCameraZoom(0.01), 0.35);
  assert.equal(clampCameraZoom(999), 25);
  assert.ok(Math.abs(clampCameraPitch(Math.PI)) < Math.PI / 2);
  const basis = computeCameraBasis(
    { target: { x: 0, y: 0, z: 0 }, azimuthRad: -0.7, pitchRad: 0.45, zoom: 1.0 },
    1440,
    900,
  );
  const centerProj = projectWorldPoint({ x: 0, y: 0, z: 0 }, basis);
  assert.equal(centerProj.visible, true);
  assert.ok(Math.abs(centerProj.x - 720) < 1e-6);
  assert.ok(Math.abs(centerProj.y - 450) < 1e-6);
  assert.ok(recommendedFocusZoomForBody("saturn", "planet") > recommendedFocusZoomForBody("sun", "star"));

  // Light-time, distance, UTC clock, PACT §25 latency tiers, and NOAA SWPC weather pill formatting
  assert.equal(formatLightTimeSeconds(0.045), "45 ms");
  assert.equal(formatLightTimeSeconds(1.282), "1.28 s");
  assert.equal(formatLightTimeSeconds(499), "8m 19s");
  assert.equal(formatLightTimeSeconds(81_480), "22h 38m");
  assert.match(formatEarthDistance(0, 0), /Reference Frame/);
  assert.match(formatEarthDistance(0.00257, 384_400), /384,400 km/);
  assert.match(formatEarthDistance(1.52, 227_400_000), /1\.520 AU/);
  assert.match(formatEarthDistance(166.2, 24_863_000_000), /Bkm/);
  assert.equal(formatHeliocentricAu(0), "0.000 AU (Origin)");
  assert.equal(formatHeliocentricAu(9.54), "9.540 AU");
  assert.equal(formatUtcClockTimestamp(new Date(Date.UTC(2026, 11, 7, 11, 5, 9))), "2026-12-07 11:05:09 UTC");
  assert.equal(SOLAR_TIME_WARP_PRESETS[0]?.multiplier, 1);

  for (const tier of ["earth-local", "cislunar", "inner-solar", "deep-space"] as const) {
    const desc = describePactAutonomyTier(tier);
    assert.ok(desc.badgeText.length > 0);
    assert.ok(desc.explanation.includes("PACT"));
  }

  const weather = extractSpaceWeatherFromSolarEnvelope({
    mode: "live",
    source: "NOAA SWPC",
    fetchedAt: "2026-12-07T11:00:00Z",
    staleReason: null,
    items: [
      {
        kind: "space-weather",
        id: "noaa-swpc",
        mode: "live",
        kpIndex: 5.3,
        solarWindKms: 612,
        protonDensity: 8.4,
        xrayFluxWm2: 2.1e-5,
        xrayClass: "M2.1",
        stormScale: "G1",
        rScale: "R1",
        fetchedAt: "2026-12-07T11:00:00Z",
        source: "NOAA SWPC",
      },
    ],
  });
  assert.ok(weather);
  const pill = formatSpaceWeatherPill(weather);
  assert.equal(pill.severity, "storm");
  assert.equal(pill.compactText, "Kp 5.3 · 612 km/s");
  assert.match(pill.fullText, /M2\.1/);
  assert.equal(formatSpaceWeatherPill(null).severity, "nominal");
});

test("applyUtcDatePreservingTimeOfDay preserves UTC time-of-day (never forces 12:00Z) and dual clock formats UTC + Local", () => {
  // Brisbane 08:45 AEST is 22:45 UTC: applying a gd: YYYY-MM-DD date must stay 22:45 UTC, NOT 12:00 UTC!
  const brisbaneMorningUtc = new Date("2026-12-10T22:45:19.345Z");
  const applied = applyUtcDatePreservingTimeOfDay("2026-12-08", brisbaneMorningUtc);
  assert.equal(applied.toISOString(), "2026-12-08T22:45:19.345Z");
  assert.equal(applied.getUTCHours(), 22);
  assert.equal(applied.getUTCMinutes(), 45);
  assert.notEqual(applied.getUTCHours(), 12);
  assert.equal(formatLocalTimeHm(applied, "Australia/Brisbane"), "08:45");
  assert.equal(
    formatUtcAndLocalClockTimestamp(applied, "Australia/Brisbane"),
    "2026-12-08 22:45 UTC · 08:45 Local",
  );
  assert.equal(
    formatUtcAndLocalClockTimestamp(brisbaneMorningUtc, "Australia/Brisbane"),
    "2026-12-10 22:45 UTC · 08:45 Local",
  );

  // Midnight local rollover (14:00 UTC = 00:00 Brisbane AEST) formats cleanly as 00:00, never 24:00
  const brisbaneMidnightUtc = new Date("2026-12-10T14:00:00.000Z");
  assert.equal(formatLocalTimeHm(brisbaneMidnightUtc, "Australia/Brisbane"), "00:00");
  assert.equal(
    formatUtcAndLocalClockTimestamp(brisbaneMidnightUtc, "Australia/Brisbane"),
    "2026-12-10 14:00 UTC · 00:00 Local",
  );

  // Leap day preserved & invalid UTC dates fail safe to a fresh copy of referenceUtc
  assert.equal(
    applyUtcDatePreservingTimeOfDay("2024-02-29", new Date("2026-12-10T00:05:00.000Z")).toISOString(),
    "2024-02-29T00:05:00.000Z",
  );
  const invalidFallback = applyUtcDatePreservingTimeOfDay("2026-02-30", brisbaneMorningUtc);
  assert.equal(invalidFallback.toISOString(), brisbaneMorningUtc.toISOString());
  assert.notEqual(invalidFallback, brisbaneMorningUtc);
});
