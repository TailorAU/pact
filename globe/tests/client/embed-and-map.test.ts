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
