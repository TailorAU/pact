import assert from "node:assert/strict";
import test from "node:test";
import { computeBodyOrientationBasis } from "../../src/client/digital-twin-math.js";
import type {
  CustomRasterLayerSpec,
  FeatureSelectEvent,
  GeoJsonOverlaySpec,
  Model3dSpec,
  PactGlobeConfig,
  TerrainDemConfig,
  Timeline4dConfig,
} from "../../src/client/fabric-overlay-types.js";
import {
  buildRightHandedEnuBasis,
  buildRightHandedEnuMatrix,
  computeRotationDeterminant3x3,
  enuMatrixToWorldRtcMatrix,
  GLB_CHUNK_TYPE_BIN,
  GLB_CHUNK_TYPE_JSON,
  GLB_MAGIC,
  GLB_VERSION,
  parseGlb,
} from "../../src/client/glb-loader.js";
import {
  buildDemTileUrl,
  decodeTerrainRgbElevationM,
  decodeTerrariumElevationM,
  DEFAULT_DEM_MAX_CACHE_TILES,
  encodeTerrainRgb,
  encodeTerrariumRgb,
  latLonToDemTileFraction,
  TerrainDemSampler,
} from "../../src/client/terrain-dem.js";

function padTo4(bytes: Uint8Array, padByte: number): Uint8Array {
  const rem = bytes.byteLength % 4;
  if (rem === 0) {
    return bytes;
  }
  const padded = new Uint8Array(bytes.byteLength + (4 - rem));
  padded.set(bytes);
  padded.fill(padByte, bytes.byteLength);
  return padded;
}

function buildSyntheticGlb(jsonObj: Record<string, unknown>, binPayload?: Uint8Array): ArrayBuffer {
  const jsonBytes = padTo4(new TextEncoder().encode(JSON.stringify(jsonObj)), 0x20);
  const binBytes = binPayload ? padTo4(binPayload, 0x00) : null;
  const totalLength = 12 + 8 + jsonBytes.byteLength + (binBytes ? 8 + binBytes.byteLength : 0);
  const buf = new ArrayBuffer(totalLength);
  const view = new DataView(buf);
  const u8 = new Uint8Array(buf);

  view.setUint32(0, GLB_MAGIC, true);
  view.setUint32(4, GLB_VERSION, true);
  view.setUint32(8, totalLength, true);

  let off = 12;
  view.setUint32(off, jsonBytes.byteLength, true);
  view.setUint32(off + 4, GLB_CHUNK_TYPE_JSON, true);
  off += 8;
  u8.set(jsonBytes, off);
  off += jsonBytes.byteLength;

  if (binBytes) {
    view.setUint32(off, binBytes.byteLength, true);
    view.setUint32(off + 4, GLB_CHUNK_TYPE_BIN, true);
    off += 8;
    u8.set(binBytes, off);
  }
  return buf;
}

function makeRgbaTile(
  encoding: "terrarium" | "terrain-rgb",
  elevations: readonly number[],
): Uint8Array {
  const out = new Uint8Array(elevations.length * 4);
  for (let i = 0; i < elevations.length; i += 1) {
    const elev = elevations[i] ?? 0;
    const [r, g, b] = encoding === "terrain-rgb" ? encodeTerrainRgb(elev) : encodeTerrariumRgb(elev);
    out[i * 4] = r;
    out[i * 4 + 1] = g;
    out[i * 4 + 2] = b;
    out[i * 4 + 3] = 255;
  }
  return out;
}

test("Fabric overlay type contracts support synthetic customer-agnostic configs cleanly", () => {
  const dem: TerrainDemConfig = {
    urlTemplate: "https://dem.example.test/{z}/{x}/{y}.png",
    encoding: "terrarium",
    minZoom: 0,
    maxZoom: 14,
    verticalExaggeration: 1.5,
  };
  const raster: CustomRasterLayerSpec = {
    id: "site-alpha-ortho",
    urlTemplate: "https://tiles.example.test/{z}/{x}/{y}.png",
    opacity: 0.85,
    visible: true,
    zIndex: 10,
    bounds: [152.9, -27.6, 153.2, -27.3],
  };
  const overlay: GeoJsonOverlaySpec = {
    id: "site-alpha-zones",
    data: {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          id: "facility-a",
          geometry: {
            type: "Polygon",
            coordinates: [
              [
                [153.0, -27.5],
                [153.01, -27.5],
                [153.01, -27.49],
                [153.0, -27.49],
                [153.0, -27.5],
              ],
            ],
          },
          properties: { name: "Facility A", heightM: 25 },
        },
      ],
    },
    style: { fillColor: "#22d3ee", extrudeHeightProperty: "heightM", altitudeMode: "clampToGround" },
  };
  const model: Model3dSpec = {
    id: "facility-a-model",
    lat: -27.5,
    lon: 153.0,
    altitudeMode: "clampToGround",
    headingDeg: 45,
    scale: [1, 1, 1],
  };
  const timeline: Timeline4dConfig = {
    mode: "schedule",
    startIso: "2026-01-01T00:00:00Z",
    endIso: "2036-12-31T23:59:59Z",
    milestones: [
      {
        id: "ms-1",
        isoDate: "2028-06-15T00:00:00Z",
        label: "Buffer setback check",
        kind: "compliance-clash",
        severity: "critical",
      },
    ],
  };
  const events: FeatureSelectEvent[] = [];
  const cfg: PactGlobeConfig = {
    publicTruthBaseUrl: "https://pact.example.test",
    initialBody: "earth",
    basemap: "satellite",
    terrainDem: dem,
    customRasterLayers: [raster],
    geoJsonOverlays: [overlay],
    models3d: [model],
    timeline4d: timeline,
    onFeatureSelect: (ev) => events.push(ev),
  };
  assert.equal(cfg.models3d?.length, 1);
  assert.equal(events.length, 0);
});

test("DEM decoders: exact Terrarium and Terrain-RGB equations across sea level, Mt Everest, and negative depressions", () => {
  // Terrarium: (R * 256 + G + B / 256) - 32768
  assert.equal(decodeTerrariumElevationM(128, 0, 0), 0);
  assert.equal(decodeTerrariumElevationM(162, 144, 0), 8848);
  assert.equal(decodeTerrariumElevationM(126, 81, 128), -430.5);
  assert.equal(decodeTerrariumElevationM(0, 0, 0), -32768);

  // Terrain-RGB: -10000 + (R * 65536 + G * 256 + B) * 0.1
  assert.ok(Math.abs(decodeTerrainRgbElevationM(1, 134, 160) - 0) < 1e-9);
  assert.ok(Math.abs(decodeTerrainRgbElevationM(2, 224, 64) - 8848) < 1e-9);
  assert.ok(Math.abs(decodeTerrainRgbElevationM(1, 117, 207) - -430.5) < 1e-9);
  assert.equal(decodeTerrainRgbElevationM(0, 0, 0), -10000);

  // Round-trip encode -> decode precision
  for (const elev of [-430.5, -12.3, 0, 42.5, 512.25, 2228, 8848]) {
    const [tr, tg, tb] = encodeTerrariumRgb(elev);
    assert.ok(
      Math.abs(decodeTerrariumElevationM(tr, tg, tb) - elev) <= 1 / 256 + 1e-9,
      `Terrarium round-trip failed for ${elev}`,
    );
    const [mr, mg, mb] = encodeTerrainRgb(elev);
    assert.ok(
      Math.abs(decodeTerrainRgbElevationM(mr, mg, mb) - elev) <= 0.1 + 1e-9,
      `Terrain-RGB round-trip failed for ${elev}`,
    );
  }
});

test("TerrainDemSampler: bilinear interpolation, parent-tile fallback, bounds clipping, and bounded LRU cache", () => {
  const sampler = new TerrainDemSampler({
    urlTemplate: "https://dem.example.test/{z}/{x}/{y}.png",
    encoding: "terrarium",
    minZoom: 0,
    maxZoom: 4,
    bounds: [-180, -85, 180, 85],
  });

  // Inject z=0 2x2 sloped tile: NW=0, NE=100, SW=200, SE=300
  // At (lat=0, lon=0) -> fracX=0.5, fracY=0.5 -> exact bilinear center = 150 m
  sampler.injectTilePixels(0, 0, 0, 2, 2, makeRgbaTile("terrarium", [0, 100, 200, 300]));
  const centerElev = sampler.sampleElevationM(0, 0);
  assert.ok(centerElev !== null);
  assert.ok(Math.abs(centerElev - 150) < 0.02, `Expected 150m at tile center, got ${centerElev}`);

  // At lon=-90 (fracX=0.25), lat=0 (fracY=0.5): top=25, bottom=225 -> center=125 m
  const westMid = sampler.sampleElevationM(0, -90);
  assert.ok(westMid !== null);
  assert.ok(Math.abs(westMid - 125) < 0.02, `Expected 125m at frac=(0.25,0.5), got ${westMid}`);

  // Parent fallback vs child override: inject high-res z=2 tile covering (lat=0, lon=0)
  const frac2 = latLonToDemTileFraction(0, 0, 2);
  sampler.injectTilePixels(2, frac2.x, frac2.y, 2, 2, makeRgbaTile("terrarium", [500, 500, 500, 500]));
  const childElev = sampler.sampleElevationM(0, 0);
  assert.ok(childElev !== null && Math.abs(childElev - 500) < 0.02, `Expected child tile 500m, got ${childElev}`);
  // Query outside that z=2 child falls back smoothly to z=0 parent!
  const parentFallback = sampler.sampleElevationM(0, -90);
  assert.ok(parentFallback !== null && Math.abs(parentFallback - 125) < 0.02);

  // Terrain-RGB encoding + bounds clipping
  sampler.setConfig({
    urlTemplate: "https://dem.example.test/{z}/{x}/{-y}.png",
    encoding: "terrain-rgb",
    minZoom: 0,
    maxZoom: 2,
    bounds: [150, -30, 155, -25],
  });
  assert.equal(sampler.getCacheSize(), 0, "setConfig must clear prior tile cache");
  assert.equal(buildDemTileUrl("https://dem.example.test/{z}/{x}/{-y}.png", 2, 1, 0), "https://dem.example.test/2/1/3.png");
  sampler.injectTilePixels(0, 0, 0, 1, 1, makeRgbaTile("terrain-rgb", [412.5]));
  assert.equal(sampler.sampleElevationM(0, 0), null, "Out-of-bounds point must return null");
  const insideElev = sampler.sampleElevationM(-27.5, 153.0);
  assert.ok(insideElev !== null && Math.abs(insideElev - 412.5) < 0.15);

  // Bounded LRU cache eviction (default max 96 tiles)
  assert.equal(DEFAULT_DEM_MAX_CACHE_TILES, 96);
  const lruSampler = new TerrainDemSampler({
    urlTemplate: "https://dem.example.test/{z}/{x}/{y}.png",
    encoding: "terrarium",
    minZoom: 0,
    maxZoom: 8,
  });
  const tile1x1 = makeRgbaTile("terrarium", [10]);
  for (let i = 0; i < 110; i += 1) {
    lruSampler.injectTilePixels(8, i, 0, 1, 1, tile1x1);
  }
  assert.equal(lruSampler.getCacheSize(), 96, "LRU cache must stay bounded at 96 tiles");
  assert.equal(lruSampler.hasTile(8, 0, 0), false, "Oldest tile must be evicted");
  assert.equal(lruSampler.hasTile(8, 109, 0), true, "Most recently inserted tile must be retained");
});

test("TerrainDemSampler: async fetch deduplication and AbortController cleanup on setConfig/dispose", async () => {
  let fetchCount = 0;
  let capturedSignal: AbortSignal | undefined;
  let resolveFetch: ((res: Response) => void) | null = null;

  const sampler = new TerrainDemSampler(
    {
      urlTemplate: "https://dem.example.test/{z}/{x}/{y}.png",
      encoding: "terrarium",
      minZoom: 0,
      maxZoom: 2,
    },
    {
      fetchImpl: (_url, init) => {
        fetchCount += 1;
        capturedSignal = init?.signal;
        return new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        });
      },
      decodeImageToRgba: async () => ({
        width: 1,
        height: 1,
        rgba: makeRgbaTile("terrarium", [321]),
      }),
    },
  );

  // Concurrent requests for the same tile deduplicate to 1 fetch
  const p1 = sampler.sampleElevationAsync(-27.5, 153.0, 2);
  const p2 = sampler.sampleElevationAsync(-27.5, 153.0, 2);
  assert.equal(fetchCount, 1, "Concurrent tile requests must deduplicate");
  assert.equal(sampler.getInFlightCount(), 1);
  assert.ok(resolveFetch);
  (resolveFetch as (res: Response) => void)(new Response(new Uint8Array([1, 2, 3]), { status: 200 }));

  const [e1, e2] = await Promise.all([p1, p2]);
  assert.ok(e1 !== null && Math.abs(e1 - 321) < 0.02);
  assert.ok(e2 !== null && Math.abs(e2 - 321) < 0.02);
  assert.equal(sampler.getInFlightCount(), 0);

  // AbortController fires on dispose()
  const p3 = sampler.sampleElevationAsync(10, 10, 2);
  assert.equal(fetchCount, 2);
  assert.equal(capturedSignal?.aborted, false);
  sampler.dispose();
  assert.equal(capturedSignal?.aborted, true, "dispose() must abort in-flight tile requests");
  assert.equal(sampler.getCacheSize(), 0);
  // Resolve hanging fetch cleanly and confirm disposed sampler returns null
  (resolveFetch as (res: Response) => void)(new Response(new Uint8Array([1]), { status: 200 }));
  assert.equal(await p3, null);
});

test("GLB parser: parses geometry, auto-normals, node TRS flattening, PBR material, and embedded textures", () => {
  // Build a single right-handed CCW triangle in local space (omitting NORMAL to test auto-generation)
  const positions = new Float32Array([
    0, 0, 0,
    10, 0, 0,
    0, 0, -10,
  ]);
  const texCoords = new Float32Array([0, 0, 1, 0, 0, 1]);
  const indices = new Uint16Array([0, 1, 2]);
  const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  // Pack BIN buffer with 4-byte alignment
  const posBytes = new Uint8Array(positions.buffer);
  const uvBytes = new Uint8Array(texCoords.buffer);
  const idxBytes = padTo4(new Uint8Array(indices.buffer), 0);
  const imgBytes = padTo4(fakePng, 0);

  const posOff = 0;
  const uvOff = posOff + posBytes.byteLength;
  const idxOff = uvOff + uvBytes.byteLength;
  const imgOff = idxOff + idxBytes.byteLength;
  const bin = new Uint8Array(imgOff + imgBytes.byteLength);
  bin.set(posBytes, posOff);
  bin.set(uvBytes, uvOff);
  bin.set(idxBytes, idxOff);
  bin.set(imgBytes, imgOff);

  const gltf = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [
      { name: "site-alpha-root", translation: [5, 2, -3], children: [1] },
      { name: "facility-a-deck", mesh: 0, scale: [2, 1, 2] },
    ],
    meshes: [
      {
        name: "deck-mesh",
        primitives: [
          {
            attributes: { POSITION: 0, TEXCOORD_0: 1 },
            indices: 2,
            material: 0,
          },
        ],
      },
    ],
    materials: [
      {
        name: "steel-deck",
        doubleSided: true,
        pbrMetallicRoughness: {
          baseColorFactor: [0.2, 0.7, 0.9, 1],
          metallicFactor: 0.4,
          roughnessFactor: 0.6,
          baseColorTexture: { index: 0 },
        },
      },
    ],
    textures: [{ source: 0 }],
    images: [{ bufferView: 3, mimeType: "image/png" }],
    bufferViews: [
      { buffer: 0, byteOffset: posOff, byteLength: posBytes.byteLength },
      { buffer: 0, byteOffset: uvOff, byteLength: uvBytes.byteLength },
      { buffer: 0, byteOffset: idxOff, byteLength: indices.byteLength },
      { buffer: 0, byteOffset: imgOff, byteLength: fakePng.byteLength },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: "VEC3" },
      { bufferView: 1, componentType: 5126, count: 3, type: "VEC2" },
      { bufferView: 2, componentType: 5123, count: 3, type: "SCALAR" },
    ],
  };

  const scene = parseGlb(buildSyntheticGlb(gltf, bin));
  assert.equal(scene.primitives.length, 1);
  assert.equal(scene.totalVertices, 3);
  assert.equal(scene.totalTriangles, 1);

  const prim = scene.primitives[0]!;
  assert.equal(prim.name, "facility-a-deck");
  // Flattened position: v0=(5,2,-3), v1=(25,2,-3), v2=(5,2,-23)
  assert.deepEqual([...prim.positions], [5, 2, -3, 25, 2, -3, 5, 2, -23]);
  assert.deepEqual([...prim.indices], [0, 1, 2]);
  // Auto-generated CCW normal for (0,0,0)->(20,0,0)->(0,0,-20) points +Y = (0, 1, 0)
  for (let v = 0; v < 3; v += 1) {
    assert.ok(Math.abs((prim.normals[v * 3] ?? 0) - 0) < 1e-6);
    assert.ok(Math.abs((prim.normals[v * 3 + 1] ?? 0) - 1) < 1e-6);
    assert.ok(Math.abs((prim.normals[v * 3 + 2] ?? 0) - 0) < 1e-6);
  }
  assert.deepEqual([...(prim.texCoords ?? [])], [0, 0, 1, 0, 0, 1]);
  assert.deepEqual(prim.material.baseColorFactor, [0.2, 0.7, 0.9, 1]);
  assert.equal(prim.material.metallicFactor, 0.4);
  assert.equal(prim.material.roughnessFactor, 0.6);
  assert.equal(prim.material.doubleSided, true);
  assert.equal(prim.material.baseColorTexture?.mimeType, "image/png");
  assert.deepEqual([...(prim.material.baseColorTexture?.bytes ?? [])], [...fakePng]);
  assert.deepEqual(scene.bounds.min, [5, 2, -23]);
  assert.deepEqual(scene.bounds.max, [25, 2, -3]);
});

test("GLB parser: rejects malformed, truncated, out-of-bounds, and cyclic GLB payloads", () => {
  // Truncated header
  assert.throws(() => parseGlb(new ArrayBuffer(8)), /truncated/i);

  // Bad magic
  const badMagic = new ArrayBuffer(20);
  new DataView(badMagic).setUint32(0, 0x12345678, true);
  assert.throws(() => parseGlb(badMagic), /Invalid GLB magic/);

  // Wrong version
  const badVer = new ArrayBuffer(20);
  const badVerView = new DataView(badVer);
  badVerView.setUint32(0, GLB_MAGIC, true);
  badVerView.setUint32(4, 1, true);
  badVerView.setUint32(8, 20, true);
  assert.throws(() => parseGlb(badVer), /Unsupported GLB version/);

  // Declared length > buffer size
  const badLen = new ArrayBuffer(20);
  const badLenView = new DataView(badLen);
  badLenView.setUint32(0, GLB_MAGIC, true);
  badLenView.setUint32(4, GLB_VERSION, true);
  badLenView.setUint32(8, 4096, true);
  assert.throws(() => parseGlb(badLen), /exceeds buffer size/);

  // Out-of-bounds bufferView
  const oobViewGlb = buildSyntheticGlb(
    {
      asset: { version: "2.0" },
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 9999 }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3" }],
    },
    new Uint8Array(16),
  );
  assert.throws(() => parseGlb(oobViewGlb), /out of BIN chunk bounds/);

  // Out-of-bounds triangle index
  const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const badIdx = new Uint16Array([0, 1, 99]);
  const bin = new Uint8Array(pos.byteLength + 8);
  bin.set(new Uint8Array(pos.buffer), 0);
  bin.set(new Uint8Array(badIdx.buffer), pos.byteLength);
  const oobIdxGlb = buildSyntheticGlb(
    {
      asset: { version: "2.0" },
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: pos.byteLength },
        { buffer: 0, byteOffset: pos.byteLength, byteLength: badIdx.byteLength },
      ],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 3, type: "VEC3" },
        { bufferView: 1, componentType: 5123, count: 3, type: "SCALAR" },
      ],
    },
    bin,
  );
  assert.throws(() => parseGlb(oobIdxGlb), /out of vertex bounds/);

  // Cyclic node graph
  const cyclicGlb = buildSyntheticGlb({
    asset: { version: "2.0" },
    scenes: [{ nodes: [0] }],
    nodes: [{ children: [1] }, { children: [0] }],
  });
  assert.throws(() => parseGlb(cyclicGlb), /Cyclic node hierarchy/);
});

test("Right-handed ENU transform: det(rotation3x3) === +1 across Northern/Southern hemispheres, orientations, and RTC world mapping", () => {
  const testLocations: readonly [number, number, number, number, number][] = [
    // [latDeg, lonDeg, headingDeg, pitchDeg, rollDeg]
    [0, 0, 0, 0, 0],
    [-27.47, 153.03, 0, 0, 0],
    [-27.47, 153.03, 137.5, 12.25, -8.75],
    [-33.86, 151.21, 270, -5, 15],
    [51.51, -0.13, 45, 20, -30],
    [35.68, 139.69, 180, 0, 0],
    [89.9, -120, 60, 10, 5],
    [-89.9, 45, 315, -10, -5],
  ];

  for (const [lat, lon, heading, pitch, roll] of testLocations) {
    const basis = buildRightHandedEnuBasis(lat, lon, heading, pitch, roll);
    const detBasis = computeRotationDeterminant3x3(basis.rotation3x3);
    assert.ok(
      Math.abs(detBasis - 1) < 1e-9,
      `Expected det(ENU basis) === +1 at (${lat},${lon}, h=${heading}, p=${pitch}, r=${roll}), got ${detBasis}`,
    );

    const mat4 = buildRightHandedEnuMatrix(lat, lon, 6_371, 250, heading, pitch, roll, [1.5, 2.0, 0.75]);
    const detMat4 = computeRotationDeterminant3x3(mat4);
    assert.ok(
      Math.abs(detMat4 - 1) < 1e-9,
      `Expected det(ENU mat4 rotation) === +1 at (${lat},${lon}), got ${detMat4}`,
    );

    // Translation magnitude equals radiusKm + altM/1000 exactly
    const tMag = Math.hypot(mat4[12] ?? 0, mat4[13] ?? 0, mat4[14] ?? 0);
    assert.ok(Math.abs(tMag - 6_371.25) < 1e-9, `Expected radius 6371.25 km, got ${tMag}`);
  }

  // Axis orientation check at equator prime meridian (lat=0, lon=0, heading=0):
  // +X (East) -> (0, 1, 0), +Y (Up) -> (1, 0, 0), +Z (South) -> (0, 0, -1)
  const eq = buildRightHandedEnuBasis(0, 0, 0, 0, 0);
  assert.ok(Math.abs(eq.east.x) < 1e-12 && Math.abs(eq.east.y - 1) < 1e-12 && Math.abs(eq.east.z) < 1e-12);
  assert.ok(Math.abs(eq.up.x - 1) < 1e-12 && Math.abs(eq.up.y) < 1e-12 && Math.abs(eq.up.z) < 1e-12);
  assert.ok(Math.abs(eq.south.x) < 1e-12 && Math.abs(eq.south.y) < 1e-12 && Math.abs(eq.south.z + 1) < 1e-12);

  // Heading=90 deg (compass East): glTF forward (-Z) must point East (+Y in ECEF at lat=0,lon=0),
  // so +Z points West (-Y in ECEF) and +X points South (-Z in ECEF)
  const h90 = buildRightHandedEnuBasis(0, 0, 90, 0, 0);
  assert.ok(Math.abs(h90.south.y + 1) < 1e-9, `Heading 90 deg: -Z must face East, got south=(${h90.south.x},${h90.south.y},${h90.south.z})`);
  assert.ok(Math.abs(h90.up.x - 1) < 1e-9, "Heading rotation must keep radial Up fixed");

  // RTC world matrix conversion preserves right-handed det === +1
  const earthPos = { x: 149_597_870.7, y: 0, z: 0 };
  const earthBasis = computeBodyOrientationBasis("earth", new Date("2026-12-10T00:00:00Z"), earthPos, earthPos);
  const enuMat = buildRightHandedEnuMatrix(-27.5, 153.0, 6_371, 100, 30, 0, 0, 1);
  const rtcMat = enuMatrixToWorldRtcMatrix(enuMat, earthPos, earthBasis, {
    x: earthPos.x + 6_372,
    y: 0,
    z: 0,
  });
  const detRtc = computeRotationDeterminant3x3(rtcMat);
  assert.ok(Math.abs(detRtc - 1) < 1e-6, `Expected RTC matrix det === +1, got ${detRtc}`);
});
