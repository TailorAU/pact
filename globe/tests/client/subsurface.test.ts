import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  clampCameraDistanceKm,
  clampTiltRad,
  computeTwinCameraFrame,
  getBodyPhysicalRadiusKm,
  getMinCameraDistanceKm,
  MAX_TILT_RAD,
  MAX_UNDERGROUND_TILT_RAD,
  vec3Dot,
  vec3Length,
  vec3Normalize,
  vec3Sub,
  type Vec3d,
} from "../../src/client/digital-twin-math.js";
import type {
  CurtainLayerSpec,
  DepthClipConfig,
  PactGlobeConfig,
  PactGlobeHandle,
  SubsurfaceColorRamp,
  SurfaceMeshSpec,
  TubularPathSpec,
} from "../../src/client/fabric-overlay-types.js";
import { GLB_CHUNK_TYPE_BIN, GLB_CHUNK_TYPE_JSON, GLB_MAGIC, GLB_VERSION } from "../../src/client/glb-loader.js";
import {
  buildCurtainBuffers,
  buildSubsurfaceModelRtcMatrix,
  buildSurfaceMeshBuffers,
  buildTubularPathBuffers,
  computeEffectiveSubsurfaceElevM,
  computeFlyToDemPrefetchTiles,
  computeParallelTransportFrames,
  encodeSurfaceMeshBinary,
  geoToBodyFixedKm,
  isElevationWithinDepthClip,
  isPointCutOut,
  isPointInClipPolygon,
  MAX_CLIP_POLYGON_VERTICES,
  normalizeCurtainLiveMask,
  normalizeSubsurfaceMode,
  parseSurfaceMeshBinary,
  parseSurfaceMeshGlb,
  parseSurfaceMeshJson,
  pickCurtainRay,
  pickSurfaceMeshRay,
  pickTubularPathRay,
  sampleColorRamp,
  sampleSubsurfaceAtLatLon,
} from "../../src/client/subsurface-math.js";
import {
  computeTargetTileZoom,
  getMaxTileZoom,
  MAX_TILE_ZOOM,
  selectVisibleQuadtreeTiles,
} from "../../src/client/tile-quadtree.js";
import { computeSolarSystemSnapshot } from "../../src/slices/solar/index.js";
import { GLOBE_PACKAGE_ROOT } from "../acceptance/gherkin-runner.js";

function pad4(bytes: Uint8Array, fill: number): Uint8Array {
  const rem = bytes.byteLength % 4;
  if (rem === 0) return bytes;
  const out = new Uint8Array(bytes.byteLength + (4 - rem));
  out.set(bytes);
  out.fill(fill, bytes.byteLength);
  return out;
}

function makeTestGlb(positions: Float32Array, indices: Uint16Array): ArrayBuffer {
  const posBytes = new Uint8Array(positions.buffer);
  const idxBytes = pad4(new Uint8Array(indices.buffer), 0);
  const bin = new Uint8Array(posBytes.byteLength + idxBytes.byteLength);
  bin.set(posBytes, 0);
  bin.set(idxBytes, posBytes.byteLength);

  const gltf = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posBytes.byteLength },
      { buffer: 0, byteOffset: posBytes.byteLength, byteLength: indices.byteLength },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: positions.length / 3, type: "VEC3" },
      { bufferView: 1, componentType: 5123, count: indices.length, type: "SCALAR" },
    ],
  };

  const jsonBytes = pad4(new TextEncoder().encode(JSON.stringify(gltf)), 0x20);
  const total = 12 + 8 + jsonBytes.byteLength + 8 + bin.byteLength;
  const buf = new ArrayBuffer(total);
  const view = new DataView(buf);
  const u8 = new Uint8Array(buf);
  view.setUint32(0, GLB_MAGIC, true);
  view.setUint32(4, GLB_VERSION, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonBytes.byteLength, true);
  view.setUint32(16, GLB_CHUNK_TYPE_JSON, true);
  u8.set(jsonBytes, 20);
  const binOff = 20 + jsonBytes.byteLength;
  view.setUint32(binOff, bin.byteLength, true);
  view.setUint32(binOff + 4, GLB_CHUNK_TYPE_BIN, true);
  u8.set(bin, binOff + 8);
  return buf;
}

test("Primitive 1 (SubsurfaceMode): opacity defaults, clipBounds, convex/concave clipPolygon, and underground camera safety", () => {
  const disabled = normalizeSubsurfaceMode({ enabled: false });
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.surfaceOpacity, 1);
  assert.equal(disabled.allowUndergroundCamera, false);

  const enabledDefault = normalizeSubsurfaceMode({ enabled: true });
  assert.equal(enabledDefault.enabled, true);
  assert.equal(enabledDefault.surfaceOpacity, 0.35);
  assert.equal(enabledDefault.verticalExaggeration, 1);
  assert.equal(enabledDefault.datumOffsetM, 0);

  // clipBounds cutout check
  const boundsMode = normalizeSubsurfaceMode({
    enabled: true,
    surfaceOpacity: 1.0,
    clipBounds: [152.9, -27.6, 153.1, -27.4],
    verticalExaggeration: 2.5,
    datumOffsetM: 120,
    allowUndergroundCamera: true,
  });
  assert.equal(isPointCutOut(153.0, -27.5, boundsMode), true);
  assert.equal(isPointCutOut(153.2, -27.5, boundsMode), false);
  assert.equal(computeEffectiveSubsurfaceElevM(-1000, boundsMode), (-1000 + 120) * 2.5);

  // Concave L-shaped clipPolygon cutout check (point in concave notch MUST be false)
  const concaveL: readonly (readonly [number, number])[] = [
    [150.0, -26.0],
    [150.4, -26.0],
    [150.4, -25.8],
    [150.2, -25.8],
    [150.2, -25.6],
    [150.0, -25.6],
    [150.0, -26.0], // closing vertex stripped cleanly
  ];
  assert.equal(isPointInClipPolygon(150.1, -25.9, concaveL), true);
  assert.equal(isPointInClipPolygon(150.1, -25.7, concaveL), true);
  assert.equal(isPointInClipPolygon(150.3, -25.7, concaveL), false, "Notch of concave L-polygon must stay outside");

  const polyMode = normalizeSubsurfaceMode({ enabled: true, clipPolygon: concaveL });
  assert.equal(polyMode.clipPolygon?.length, 6);
  assert.equal(isPointCutOut(150.1, -25.9, polyMode), true);
  assert.equal(isPointCutOut(150.3, -25.7, polyMode), false);

  // Rings exceeding 32 vertices are safely downsampled to MAX_CLIP_POLYGON_VERTICES
  const bigRing: [number, number][] = [];
  for (let i = 0; i < 64; i += 1) {
    const a = (i / 64) * Math.PI * 2;
    bigRing.push([150 + Math.cos(a) * 0.1, -25 + Math.sin(a) * 0.1]);
  }
  const capped = normalizeSubsurfaceMode({ enabled: true, clipPolygon: bigRing });
  assert.equal(capped.clipPolygon?.length, MAX_CLIP_POLYGON_VERTICES);

  // Underground camera smoothly descends below 0 m elevation (e.g. -2,500 m) while preventing Earth-center singularity
  const earthR = getBodyPhysicalRadiusKm("earth");
  const aboveFloor = getMinCameraDistanceKm("earth", false);
  const underFloor = getMinCameraDistanceKm("earth", true);
  assert.ok(aboveFloor > earthR);
  assert.ok(underFloor < earthR && underFloor >= earthR * 0.5, "Underground floor must be below surface and far from center");
  assert.equal(clampCameraDistanceKm("earth", earthR - 2.5, true), earthR - 2.5);
  assert.equal(clampCameraDistanceKm("earth", 0, true), underFloor, "Earth center singularity must be prevented");

  // Underground camera tilt extends smoothly past horizon (> MAX_TILT_RAD) to look upward through cutaway
  assert.equal(clampTiltRad(2.2, false), MAX_TILT_RAD);
  assert.ok(clampTiltRad(2.2, true) > MAX_TILT_RAD && clampTiltRad(2.2, true) <= MAX_UNDERGROUND_TILT_RAD);

  const at = new Date("2026-12-14T00:00:00Z");
  const snap = computeSolarSystemSnapshot(at);
  const underFrame = computeTwinCameraFrame(
    {
      focusBodyId: "earth",
      lonDeg: 153.0,
      latDeg: -27.5,
      distanceKm: earthR - 1.5, // -1,500 m underground
      tiltRad: 2.0,
      bearingRad: 0.4,
      rollRad: 0.1,
    },
    snap,
    at,
    1440,
    900,
    undefined,
    { allowUnderground: true },
  );
  assert.ok(underFrame.signedAltitudeKm < -1.4, `Expected underground signedAltitudeKm ~ -1.5, got ${underFrame.signedAltitudeKm}`);
  assert.ok(Number.isFinite(underFrame.eyeKm.x) && Number.isFinite(underFrame.forward.x));
});

test("Primitive 2 (SurfaceMesh): -10,000 m horizons, binary/JSON/GLB parsing, colorRamp, wireframe, and ray-triangle picking", () => {
  const vertices: readonly (readonly [number, number, number])[] = [
    [152.95, -27.55, -2500],
    [153.05, -27.55, -2700],
    [153.05, -27.45, -10000],
    [152.95, -27.45, -4000],
  ];
  const indices = [0, 1, 2, 0, 2, 3];
  const values = [12, 24, 96, 48];

  // JSON parse
  const parsedJson = parseSurfaceMeshJson({ vertices, indices, values });
  assert.equal(parsedJson.vertices.length, 4);
  assert.equal(parsedJson.indices.length, 6);
  assert.equal(parsedJson.vertices[2]![2], -10000);

  // Binary round-trip (PMES header + values)
  const bin = encodeSurfaceMeshBinary(vertices, indices, values);
  const parsedBin = parseSurfaceMeshBinary(bin);
  assert.equal(parsedBin.vertices.length, 4);
  assert.deepEqual([...parsedBin.indices], indices);
  assert.ok(Math.abs(parsedBin.vertices[2]![2] - -10000) < 1e-2);
  assert.ok(parsedBin.values && Math.abs(parsedBin.values[2]! - 96) < 1e-3);

  // Georeferenced GLB subsurface mesh parsing
  const glbBuf = makeTestGlb(
    new Float32Array([0, 0, 0, 500, 0, 0, 0, -50, -500]),
    new Uint16Array([0, 1, 2]),
  );
  const parsedGlb = parseSurfaceMeshGlb(glbBuf, { lat: -27.5, lon: 153.0, altM: -1800 });
  assert.equal(parsedGlb.vertices.length, 3);
  assert.ok(Math.abs(parsedGlb.vertices[0]![2] - -1800) < 1, `Expected GLB anchor elev ~ -1800 m, got ${parsedGlb.vertices[0]![2]}`);
  assert.ok(Math.abs(parsedGlb.vertices[2]![2] - -1850) < 1, `Expected GLB -50 m vertex ~ -1850 m, got ${parsedGlb.vertices[2]![2]}`);

  // Color ramp + smooth normals + deduplicated wireframe indices (2 triangles sharing diagonal = 5 unique edges = 10 indices)
  const ramp: SubsurfaceColorRamp = {
    mode: "elevation",
    stops: [
      { value: -10000, color: "#1d4ed8" },
      { value: -2500, color: "#f59e0b" },
    ],
  };
  const modeState = normalizeSubsurfaceMode({ enabled: true, verticalExaggeration: 1, datumOffsetM: 0 });
  const buffers = buildSurfaceMeshBuffers(parsedJson, { colorRamp: ramp }, modeState);
  assert.ok(buffers);
  assert.equal(buffers.vertexCount, 4);
  assert.equal(buffers.wireframeIndices.length, 10, "Quad with shared diagonal must yield 5 deduplicated wireframe edges");
  // Raw elevM stored at stride offset +10 for GPU depthClip
  assert.equal(buffers.vertexData[2 * 11 + 10], -10000);
  // Color ramp endpoint check
  const deepCol = sampleColorRamp(ramp, -10000, [0, 0, 0, 1]);
  const shallowCol = sampleColorRamp(ramp, -2500, [0, 0, 0, 1]);
  assert.ok(deepCol[2] > shallowCol[2], "Deep blue stop must have higher blue channel than shallow amber stop");

  // Double-sided ray-triangle picking from directly above center (153.0, -27.5)
  const earthR = getBodyPhysicalRadiusKm("earth");
  const aboveCenter = geoToBodyFixedKm(153.0, -27.5, 500, earthR);
  const targetCenter = geoToBodyFixedKm(153.0, -27.5, -5000, earthR);
  const rayOrigin = vec3Sub(aboveCenter, buffers.anchorLocalKm);
  const rayDir = vec3Normalize(vec3Sub(targetCenter, aboveCenter));

  const hit = pickSurfaceMeshRay(rayOrigin, rayDir, parsedJson, buffers, null);
  assert.ok(hit, "Vertical ray through center of subsurface quad must intersect mesh");
  assert.ok(Math.abs(hit.lonDeg - 153.0) < 0.01);
  assert.ok(Math.abs(hit.latDeg - -27.5) < 0.01);
  assert.ok(hit.elevM < -2500 && hit.elevM > -10000, `Expected interpolated elevM between -2500 and -10000, got ${hit.elevM}`);

  // Depth clip excludes ray hit outside [minElevM, maxElevM]
  const clippedHit = pickSurfaceMeshRay(rayOrigin, rayDir, parsedJson, buffers, { minElevM: -1000, maxElevM: 0 });
  assert.equal(clippedHit, null, "Depth clip above mesh must reject ray-triangle pick");
});

test("Primitive 3 (CurtainLayer): vertical ribbon UV arc length, liveMask normalization, and ray-quad picking", () => {
  const spec: CurtainLayerSpec = {
    id: "seismic-line-01",
    positions: [
      [152.95, -27.5],
      [153.05, -27.5],
    ],
    topElevM: 100,
    bottomElevM: -3500,
    liveMask: { enabled: true, minAlpha: 0.2, lumaMin: 0.15, lumaMax: 0.85, uRange: [0.1, 0.9], vRange: [0, 1] },
    properties: { survey: "Line-01" },
  };
  const modeState = normalizeSubsurfaceMode({ enabled: true });
  const buffers = buildCurtainBuffers(spec, modeState);
  assert.ok(buffers);
  assert.ok(buffers.totalLengthM > 8_000 && buffers.totalLengthM < 12_000, `Expected ~9.8 km ribbon, got ${buffers.totalLengthM}`);
  // First column u=0, last column u=1, top v=0, bottom v=1
  assert.equal(buffers.vertexData[6], 0);
  assert.equal(buffers.vertexData[7], 0);
  assert.equal(buffers.vertexData[9 + 7], 1);
  assert.equal(buffers.vertexData[(buffers.vertexCount - 1) * 9 + 6], 1);
  assert.equal(buffers.vertexData[(buffers.vertexCount - 1) * 9 + 8], -3500);

  const mask = normalizeCurtainLiveMask(spec.liveMask);
  assert.equal(mask.enabled, true);
  assert.deepEqual(mask.uRange, [0.1, 0.9]);

  // Horizontal ray from South (-27.52) aimed North through curtain midpoint (153.0, -27.5, -1700 m)
  const earthR = getBodyPhysicalRadiusKm("earth");
  const southPt = geoToBodyFixedKm(153.0, -27.52, -1700, earthR);
  const midPt = geoToBodyFixedKm(153.0, -27.5, -1700, earthR);
  const rayOrigin = vec3Sub(southPt, buffers.anchorLocalKm);
  const rayDir = vec3Normalize(vec3Sub(midPt, southPt));
  const hit = pickCurtainRay(rayOrigin, rayDir, buffers, null, mask);
  assert.ok(hit, "Horizontal ray aimed across vertical curtain must intersect");
  assert.ok(Math.abs(hit.elevM - -1700) < 35, `Expected hit elevM ~ -1700 m, got ${hit.elevM}`);
  assert.ok(hit.distanceM !== undefined && Math.abs(hit.distanceM - buffers.totalLengthM * 0.5) < 120);

  // liveMask uRange [0.7, 0.9] rejects midpoint u ~ 0.5
  const maskedMiss = pickCurtainRay(rayOrigin, rayDir, buffers, null, normalizeCurtainLiveMask({ uRange: [0.7, 0.9] }));
  assert.equal(maskedMiss, null, "Curtain pick outside liveMask uRange must be discarded");
});

test("Primitive 4 (TubularPaths): parallel-transport frames have zero gimbal-lock flips on vertical boreholes down to -10,000 m", () => {
  // Strictly vertical borehole from +200 m straight down to -10,000 m, then horizontal lateral
  const verticalPts: Vec3d[] = [
    { x: 0, y: 0, z: 0.2 },
    { x: 0, y: 0, z: -2.0 },
    { x: 0, y: 0, z: -5.0 },
    { x: 0, y: 0, z: -10.0 },
    { x: 1.5, y: 0, z: -10.0 },
    { x: 3.0, y: 0, z: -10.0 },
  ];
  const frames = computeParallelTransportFrames(verticalPts);
  assert.equal(frames.normals.length, verticalPts.length);
  for (let i = 0; i < verticalPts.length; i += 1) {
    const t = frames.tangents[i]!;
    const n = frames.normals[i]!;
    const b = frames.binormals[i]!;
    assert.ok(Math.abs(vec3Length(n) - 1) < 1e-9);
    assert.ok(Math.abs(vec3Length(b) - 1) < 1e-9);
    assert.ok(Math.abs(vec3Dot(t, n)) < 1e-9, "Normal must stay strictly orthogonal to tangent");
    assert.ok(Math.abs(vec3Dot(n, b)) < 1e-9, "Normal and binormal must stay orthogonal");
    if (i > 0) {
      // Parallel transport prevents sudden 180-degree normal flips across consecutive vertical rings
      const continuity = vec3Dot(frames.normals[i - 1]!, n);
      assert.ok(continuity > 0.5, `Expected smooth parallel-transport frame continuity > 0.5, got ${continuity} at step ${i}`);
    }
  }

  const tubeSpec: TubularPathSpec = {
    id: "borehole-deep-01",
    positions: [
      [153.0, -27.5, 100],
      [153.0, -27.5, -2500],
      [153.01, -27.5, -6000],
      [153.02, -27.5, -10000],
    ],
    altitudeMode: "absolute",
    radiusM: 25,
    radialSegments: 12,
    colorRamp: {
      mode: "elevation",
      stops: [
        { value: -10000, color: "#ef4444" },
        { value: 0, color: "#22d3ee" },
      ],
    },
    properties: { holeId: "BH-DEEP-01" },
  };
  const modeState = normalizeSubsurfaceMode({ enabled: true });
  const buffers = buildTubularPathBuffers(tubeSpec, modeState);
  assert.ok(buffers);
  assert.equal(buffers.vertexCount, 4 * 13);
  assert.equal(buffers.triangleIndices.length, 3 * 12 * 6);
  // Measured depth along vertical + deviated path must exceed 10,100 m
  const totalMd = buffers.measuredDepthsM[buffers.measuredDepthsM.length - 1]!;
  assert.ok(totalMd > 10_100, `Expected total measured depth > 10,100 m, got ${totalMd}`);

  // Ray-segment pick targeting borehole at -1,200 m vertical section
  const earthR = getBodyPhysicalRadiusKm("earth");
  const fromPt = geoToBodyFixedKm(153.0, -27.51, -1200, earthR);
  const toPt = geoToBodyFixedKm(153.0, -27.5, -1200, earthR);
  const hit = pickTubularPathRay(
    vec3Sub(fromPt, buffers.anchorLocalKm),
    vec3Normalize(vec3Sub(toPt, fromPt)),
    buffers,
    0.05,
    null,
  );
  assert.ok(hit, "Ray aimed at vertical borehole tube must pick it");
  assert.ok(Math.abs(hit.elevM - -1200) < 25, `Expected picked elevM ~ -1200 m, got ${hit.elevM}`);
  assert.ok(hit.measuredDepthM !== undefined && Math.abs(hit.measuredDepthM - 1300) < 35, `Expected MD ~ 1300 m, got ${hit.measuredDepthM}`);
});

test("Primitive 5 (DepthClip & sampleSubsurface): multi-horizon barycentric intersection, depthBelowSurfaceM, and 4D temporal windowing", () => {
  // Two stacked dipping horizons over [152.9..153.1, -27.6..-27.4]
  const upperMeshSpec: SurfaceMeshSpec = {
    id: "horizon-upper",
    vertices: [
      [152.9, -27.6, -400],
      [153.1, -27.6, -600],
      [153.1, -27.4, -600],
      [152.9, -27.4, -400],
    ],
    indices: [0, 1, 2, 0, 2, 3],
    properties: { formation: "Upper Sandstone" },
    visibleFrom: "2026-01-01T00:00:00Z",
    visibleUntil: "2030-12-31T00:00:00Z",
  };
  const deepMeshSpec: SurfaceMeshSpec = {
    id: "horizon-deep",
    vertices: [
      [152.9, -27.6, -2400],
      [153.1, -27.6, -2600],
      [153.1, -27.4, -2600],
      [152.9, -27.4, -2400],
    ],
    indices: [0, 1, 2, 0, 2, 3],
    properties: { formation: "Deep Basement" },
    visibleFrom: "2026-01-01T00:00:00Z",
    visibleUntil: "2035-12-31T00:00:00Z",
  };
  const futureMeshSpec: SurfaceMeshSpec = {
    id: "horizon-future-only",
    vertices: [
      [152.9, -27.6, -1200],
      [153.1, -27.6, -1200],
      [153.1, -27.4, -1200],
      [152.9, -27.4, -1200],
    ],
    indices: [0, 1, 2, 0, 2, 3],
    visibleFrom: "2032-01-01T00:00:00Z",
  };

  const upperData = parseSurfaceMeshJson(upperMeshSpec);
  const deepData = parseSurfaceMeshJson(deepMeshSpec);
  const futureData = parseSurfaceMeshJson(futureMeshSpec);

  const curtainSpec: CurtainLayerSpec = {
    id: "curtain-center",
    positions: [
      [152.95, -27.5],
      [153.05, -27.5],
    ],
    topElevM: 0,
    bottomElevM: -2000,
  };
  const curtainBuffers = buildCurtainBuffers(curtainSpec, normalizeSubsurfaceMode({ enabled: true }));

  const tubeSpec: TubularPathSpec = {
    id: "tube-center",
    positions: [
      [153.0, -27.5, 50],
      [153.0, -27.5, -1800],
    ],
    radiusM: 20,
  };
  const tubeBuffers = buildTubularPathBuffers(tubeSpec, normalizeSubsurfaceMode({ enabled: true }));

  // Sample at midpoint (lat=-27.5, lon=153.0) in 2028 with DEM surface = +250 m
  // Exact barycentric interpolation: upper = -500 m (depthBelowSurfaceM = 750 m), deep = -2500 m (depthBelowSurfaceM = 2750 m)
  const res2028 = sampleSubsurfaceAtLatLon(-27.5, 153.0, {
    surfaceMeshes: [
      { spec: deepMeshSpec, data: deepData },
      { spec: upperMeshSpec, data: upperData },
      { spec: futureMeshSpec, data: futureData },
    ],
    curtains: [{ spec: curtainSpec, buffers: curtainBuffers }],
    tubularPaths: [{ spec: tubeSpec, buffers: tubeBuffers }],
    surfaceElevM: 250,
    currentTimeMs: Date.parse("2028-06-01T00:00:00Z"),
    depthClip: null,
  });

  assert.equal(res2028.surfaceElevM, 250);
  const meshHits = res2028.hits.filter((h) => h.kind === "surface-mesh");
  assert.equal(meshHits.length, 2, "Future horizon must be filtered out in 2028");
  assert.equal(meshHits[0]!.layerId, "horizon-upper", "Hits must be sorted shallowest-to-deepest");
  assert.ok(Math.abs(meshHits[0]!.elevM - -500) < 1e-6);
  assert.ok(Math.abs(meshHits[0]!.depthBelowSurfaceM! - 750) < 1e-6);
  assert.equal(meshHits[1]!.layerId, "horizon-deep");
  assert.ok(Math.abs(meshHits[1]!.elevM - -2500) < 1e-6);
  assert.ok(Math.abs(meshHits[1]!.depthBelowSurfaceM! - 2750) < 1e-6);
  assert.ok(res2028.hits.some((h) => h.kind === "curtain"), "Curtain hit within horizontal tolerance must be included");
  assert.ok(res2028.hits.some((h) => h.kind === "tubular-path"), "Tubular path hit within tolerance must be included");

  // Depth clip [-1500, 0] keeps upper (-500 m) and excludes deep (-2500 m)
  const clip: DepthClipConfig = { minElevM: -1500, maxElevM: 0 };
  assert.equal(isElevationWithinDepthClip(-500, clip), true);
  assert.equal(isElevationWithinDepthClip(-2500, clip), false);
  const clippedRes = sampleSubsurfaceAtLatLon(-27.5, 153.0, {
    surfaceMeshes: [
      { spec: upperMeshSpec, data: upperData },
      { spec: deepMeshSpec, data: deepData },
    ],
    surfaceElevM: 250,
    currentTimeMs: Date.parse("2028-06-01T00:00:00Z"),
    depthClip: clip,
  });
  assert.deepEqual(
    clippedRes.hits.map((h) => h.layerId),
    ["horizon-upper"],
  );

  // In 2033, upper (visibleUntil 2030) hides and future-only (visibleFrom 2032) appears!
  const res2033 = sampleSubsurfaceAtLatLon(-27.5, 153.0, {
    surfaceMeshes: [
      { spec: upperMeshSpec, data: upperData },
      { spec: deepMeshSpec, data: deepData },
      { spec: futureMeshSpec, data: futureData },
    ],
    surfaceElevM: 250,
    currentTimeMs: Date.parse("2033-06-01T00:00:00Z"),
    depthClip: null,
  });
  assert.deepEqual(
    res2033.hits.map((h) => h.layerId),
    ["horizon-future-only", "horizon-deep"],
  );
});

test("Primitive 6 (Close-Range Site Polish): z=18 satellite ceiling, DEM-aware quadtree selection, and flyTo DEM prefetch tiles", () => {
  assert.equal(MAX_TILE_ZOOM, 18);
  assert.equal(getMaxTileZoom("earth", "satellite"), 18);

  const earthR = getBodyPhysicalRadiusKm("earth");
  // Camera at 1,280 m MSL hovering 80 m AGL above a 1,200 m elevated plateau:
  // Sea-level target zoom is lower than DEM-aware AGL target zoom, which reaches z=18!
  const seaLevelZ = computeTargetTileZoom(earthR + 1.28, earthR, 900, MAX_TILE_ZOOM, 0);
  const demAwareZ = computeTargetTileZoom(earthR + 1.28, earthR, 900, MAX_TILE_ZOOM, 1.2);
  assert.equal(demAwareZ, 18, `Expected z=18 at 80 m AGL over 1,200 m plateau, got ${demAwareZ}`);
  assert.ok(demAwareZ > seaLevelZ, `DEM-aware zoom (${demAwareZ}) must exceed sea-level zoom (${seaLevelZ})`);

  // Quadtree selects z=17..18 tiles for close-range 80 m AGL site view over 1,200 m plateau
  const at = new Date("2026-12-14T02:00:00Z");
  const snapshot = computeSolarSystemSnapshot(at);
  const siteFrame = computeTwinCameraFrame(
    {
      focusBodyId: "earth",
      lonDeg: 153.0,
      latDeg: -27.5,
      distanceKm: earthR + 1.28,
      tiltRad: 0.25,
      bearingRad: 0,
    },
    snapshot,
    at,
    1440,
    900,
  );
  const tiles = selectVisibleQuadtreeTiles({
    frame: siteFrame,
    bodyPosKm: siteFrame.focusPosKm,
    bodyRadiusKm: earthR,
    viewportWidth: 1440,
    viewportHeight: 900,
    maxZoom: MAX_TILE_ZOOM,
    maxTiles: 64,
    sampleElevationM: () => 1200,
    verticalExaggeration: 1,
  });
  const maxSelectedZ = tiles.reduce((acc, t) => Math.max(acc, t.z), 0);
  assert.ok(maxSelectedZ >= 17, `Expected close-range DEM-aware quadtree zoom >= 17, got z=${maxSelectedZ}`);

  // flyTo DEM tile prefetch produces center + 3x3 ring + parent fallback tile
  const prefetchTiles = computeFlyToDemPrefetchTiles(-27.5, 153.0, 0.5, 0, 14);
  assert.equal(prefetchTiles.length, 10, "Expected 9 tiles at target z + 1 parent fallback tile");
  assert.equal(prefetchTiles[0]!.z, 14);
  assert.equal(prefetchTiles[prefetchTiles.length - 1]!.z, 13);

  // Subsurface model RTC matrix keeps orthonormal basis and finite translation
  const rtcMat = buildSubsurfaceModelRtcMatrix(
    { x: 100, y: 200, z: 300 },
    siteFrame.focusPosKm,
    siteFrame.focusBasis,
    siteFrame.eyeKm,
  );
  assert.equal(rtcMat.length, 16);
  for (const v of rtcMat) {
    assert.ok(Number.isFinite(v));
  }
});

test("Built ESM SDK bundle exports all 6 subsurface primitives & close-range site helpers cleanly", async () => {
  const clientSdkPath = path.join(GLOBE_PACKAGE_ROOT, "dist", "client", "pact-globe-sdk.js");
  assert.equal(fs.existsSync(clientSdkPath), true, `Missing browser ESM SDK bundle: ${clientSdkPath}`);
  const mod = (await import(`file://${clientSdkPath.replace(/\\/g, "/")}`)) as Record<string, unknown>;

  const requiredExports = [
    "mountPactGlobe",
    "MAX_TILE_ZOOM",
    "normalizeSubsurfaceMode",
    "isPointCutOut",
    "isPointInClipPolygon",
    "parseSurfaceMeshJson",
    "parseSurfaceMeshBinary",
    "encodeSurfaceMeshBinary",
    "parseSurfaceMeshGlb",
    "buildSurfaceMeshBuffers",
    "buildCurtainBuffers",
    "buildTubularPathBuffers",
    "computeParallelTransportFrames",
    "sampleSubsurfaceAtLatLon",
    "computeFlyToDemPrefetchTiles",
  ] as const;

  for (const name of requiredExports) {
    assert.ok(name in mod, `Expected SDK export '${name}' in dist/client/pact-globe-sdk.js`);
  }
  assert.equal(mod["MAX_TILE_ZOOM"], 18);

  // Type-level verification that PactGlobeConfig accepts subsurfaceMode, depthClip, surfaceMeshes, curtainLayers, tubularPaths
  const cfg: PactGlobeConfig = {
    initialBody: "earth",
    subsurfaceMode: {
      enabled: true,
      surfaceOpacity: 0.4,
      clipBounds: [152.9, -27.6, 153.1, -27.4],
      allowUndergroundCamera: true,
    },
    depthClip: { minElevM: -3000, maxElevM: 200 },
    surfaceMeshes: [
      {
        id: "h1",
        vertices: [
          [152.9, -27.6, -500],
          [153.1, -27.6, -500],
          [153.0, -27.4, -500],
        ],
        indices: [0, 1, 2],
      },
    ],
    curtainLayers: [
      {
        id: "c1",
        positions: [
          [152.95, -27.5],
          [153.05, -27.5],
        ],
        topElevM: 0,
        bottomElevM: -2000,
      },
    ],
    tubularPaths: [
      {
        id: "t1",
        positions: [
          [153.0, -27.5, 0],
          [153.0, -27.5, -2500],
        ],
        radiusM: 12,
      },
    ],
  };
  assert.equal(cfg.subsurfaceMode?.enabled, true);
});

test("mountPactGlobe handle lifecycle: subsurface APIs, camera zoomBy/setOrientation/getCameraView, and flyTo DEM prefetch", async () => {
  // Minimal deterministic DOM shim so mountPactGlobe executes its full controller wiring in Node
  class MockElement {
    public readonly tagName: string;
    public className = "";
    public textContent = "";
    public title = "";
    public hidden = false;
    public type = "";
    public min = "";
    public max = "";
    public step = "";
    public value = "";
    public width = 1440;
    public height = 900;
    public clientWidth = 1440;
    public clientHeight = 900;
    public dataset: Record<string, string> = {};
    public style: Record<string, string> = {};
    public children: MockElement[] = [];
    public readonly classList = {
      toggle: (): boolean => false,
    };
    public constructor(tag: string) {
      this.tagName = tag.toUpperCase();
    }
    public append(...nodes: MockElement[]): void {
      this.children.push(...nodes);
    }
    public replaceChildren(...nodes: MockElement[]): void {
      this.children = [...nodes];
    }
    public remove(): void {}
    public setAttribute(): void {}
    public addEventListener(): void {}
    public removeEventListener(): void {}
    public getBoundingClientRect(): { left: number; top: number; width: number; height: number } {
      return { left: 0, top: 0, width: 1440, height: 900 };
    }
    public getContext(): null {
      return null;
    }
  }

  const g = globalThis as unknown as Record<string, unknown>;
  const origDoc = g["document"];
  const origWin = g["window"];
  const origFetch = g["fetch"];
  const fetchedUrls: string[] = [];

  g["document"] = {
    hidden: false,
    createElement: (tag: string) => new MockElement(tag),
  };
  g["window"] = {
    innerWidth: 1440,
    innerHeight: 900,
    devicePixelRatio: 1,
    addEventListener: () => {},
    removeEventListener: () => {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
  };
  g["fetch"] = async (url: string) => {
    fetchedUrls.push(String(url));
    return new Response(new Uint8Array(0), { status: 404 });
  };

  try {
    const clientSdkPath = path.join(GLOBE_PACKAGE_ROOT, "dist", "client", "pact-globe-sdk.js");
    const sdkMod = (await import(`file://${clientSdkPath.replace(/\\/g, "/")}`)) as {
      readonly mountPactGlobe: (el: unknown, cfg?: PactGlobeConfig) => PactGlobeHandle;
    };
    const host = new MockElement("div");
    const handle = sdkMod.mountPactGlobe(host, {
      initialBody: "earth",
      initialView: { lat: -27.5, lon: 153.0, altitudeKm: 2.0, pitchDeg: 35, bearingDeg: 15 },
      showHud: false,
      terrainDem: {
        urlTemplate: "https://dem.example.test/{z}/{x}/{y}.png",
        encoding: "terrarium",
        minZoom: 0,
        maxZoom: 12,
      },
      subsurfaceMode: {
        enabled: true,
        surfaceOpacity: 0.4,
        clipBounds: [152.9, -27.6, 153.1, -27.4],
        allowUndergroundCamera: true,
      },
    });

    // 1. Subsurface mode state round-trip
    assert.equal(handle.getSubsurfaceMode().enabled, true);
    assert.equal(handle.getSubsurfaceMode().surfaceOpacity, 0.4);
    assert.equal(handle.getSubsurfaceMode().allowUndergroundCamera, true);

    // 2. Mount subsurface horizon, curtain, and borehole tube
    await handle.setSurfaceMesh({
      id: "seam-a",
      vertices: [
        [152.9, -27.6, -800],
        [153.1, -27.6, -800],
        [153.1, -27.4, -800],
        [152.9, -27.4, -800],
      ],
      indices: [0, 1, 2, 0, 2, 3],
      properties: { unit: "Seam A" },
    });
    await handle.setCurtainLayer({
      id: "section-1",
      positions: [
        [152.95, -27.5],
        [153.05, -27.5],
      ],
      topElevM: 0,
      bottomElevM: -2000,
    });
    handle.setTubularPaths([
      {
        id: "well-1",
        positions: [
          [153.0, -27.5, 50],
          [153.0, -27.5, -2500],
        ],
        radiusM: 15,
      },
    ]);

    // 3. sampleSubsurface returns mounted horizon + curtain + tube hits
    const sample = handle.sampleSubsurface(-27.5, 153.0);
    assert.ok(sample.hits.some((h) => h.layerId === "seam-a" && Math.abs(h.elevM - -800) < 1e-3));
    assert.ok(sample.hits.some((h) => h.layerId === "section-1" && h.kind === "curtain"));
    assert.ok(sample.hits.some((h) => h.layerId === "well-1" && h.kind === "tubular-path"));

    // 4. Depth clip filters sampleSubsurface cleanly
    handle.setDepthClip({ minElevM: -500, maxElevM: 200 });
    assert.deepEqual(handle.getDepthClip(), { minElevM: -500, maxElevM: 200 });
    const clippedSample = handle.sampleSubsurface(-27.5, 153.0);
    assert.equal(clippedSample.hits.some((h) => h.layerId === "seam-a"), false);
    handle.setDepthClip(null);
    assert.equal(handle.getDepthClip(), null);

    // 5. Camera site controls: setOrientation, zoomBy, getCameraView, underground flyTo
    handle.setOrientation({ headingDeg: 90, tiltDeg: 60, rollDeg: 5 });
    const view1 = handle.getCameraView();
    assert.equal(view1.body, "earth");
    assert.ok(Math.abs(view1.headingDeg - 90) < 0.01);
    assert.ok(Math.abs(view1.tiltDeg - 60) < 0.01);
    assert.ok(Math.abs(view1.rollDeg - 5) < 0.01);
    assert.equal(view1.underground, false);

    // zoomBy(< 1) moves camera closer; instant flyTo underground reports underground=true
    const distBefore = view1.distanceKm;
    handle.zoomBy(0.5);
    handle.flyTo({ bodyId: "earth", lat: -27.5, lon: 153.0, altitudeKm: -0.5, durationMs: 0 });
    const viewUnder = handle.getCameraView();
    assert.ok(viewUnder.distanceKm < distBefore);
    assert.equal(viewUnder.underground, true);
    assert.ok(viewUnder.altM < -400);

    // 6. flyTo immediately prefetches target DEM tiles around destination (lat, lon)
    assert.ok(
      fetchedUrls.some((u) => u.startsWith("https://dem.example.test/12/")),
      `Expected flyTo to prefetch z=12 DEM tiles, got ${JSON.stringify(fetchedUrls.slice(0, 5))}`,
    );

    // 7. Clean removals & dispose
    handle.removeSurfaceMesh("seam-a");
    handle.removeCurtainLayer("section-1");
    handle.removeTubularPath("well-1");
    assert.equal(handle.sampleSubsurface(-27.5, 153.0).hits.length, 0);
    handle.dispose();
  } finally {
    if (origDoc === undefined) delete g["document"];
    else g["document"] = origDoc;
    if (origWin === undefined) delete g["window"];
    else g["window"] = origWin;
    if (origFetch === undefined) delete g["fetch"];
    else g["fetch"] = origFetch;
  }
});
