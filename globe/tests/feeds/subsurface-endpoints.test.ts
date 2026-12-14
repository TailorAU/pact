import assert from "node:assert/strict";
import test from "node:test";
import zlib from "node:zlib";
import {
  buildAuAquifersResponse,
  buildAuEnergyResponse,
  buildAuGeologyResponse,
  buildDemProfile,
  buildEsriImageryQueryUrl,
  buildFallbackImageryMetadata,
  buildLiveImageryMetadata,
  CURATED_AU_AQUIFERS,
  CURATED_AU_GEOLOGY_BASINS,
  decodePngToRgb,
  decodeTerrariumElevationM,
  encodeConstantTerrariumPng,
  encodeRgbPng,
  encodeTerrariumRgb,
  haversineDistanceM,
  isPngSignature,
  latLonToDemTileFraction,
  mergeLiveGaAquifersGeoJson,
  mergeLiveGaGeologyGeoJson,
  normalizeEsriCaptureDate,
  parseAuAquifersQuery,
  parseAuEnergyQuery,
  parseAuGeologyQuery,
  parseDemProfileBody,
  parseDemProfilePoints,
  parseDemProfileQuery,
  parseEsriImageryMetadataResponse,
  parseImageryMetadataQuery,
  sampleTerrariumPngBilinear,
  SEA_LEVEL_TERRARIUM_256_PNG,
  selectProfileZoom,
  triangulatePolygonToSurfaceMesh,
  validateDemTileCoords,
} from "../../src/slices/feeds/index.js";

function makeFilteredPng(
  width: number,
  height: number,
  rgb: Uint8Array,
  filterType: 0 | 1 | 2 | 3 | 4,
): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    crcTable[i] = c >>> 0;
  }
  const chunk = (type: string, data: Uint8Array): Buffer => {
    const out = Buffer.alloc(12 + data.byteLength);
    out.writeUInt32BE(data.byteLength, 0);
    out.write(type, 4, 4, "ascii");
    Buffer.from(data.buffer, data.byteOffset, data.byteLength).copy(out, 8);
    let crc = 0xffffffff;
    for (let i = 4; i < 8 + data.byteLength; i += 1) {
      crc = crcTable[(crc ^ out[i]!) & 0xff]! ^ (crc >>> 8);
    }
    out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 8 + data.byteLength);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2; // RGB

  const bpp = 3;
  const stride = width * bpp;
  const raw = Buffer.alloc(height * (1 + stride));

  const paeth = (a: number, b: number, c: number): number => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    if (pa <= pb && pa <= pc) return a;
    if (pb <= pc) return b;
    return c;
  };

  for (let y = 0; y < height; y += 1) {
    const dst = y * (1 + stride);
    raw[dst] = filterType;
    for (let i = 0; i < stride; i += 1) {
      const cur = rgb[y * stride + i]!;
      const a = i >= bpp ? rgb[y * stride + i - bpp]! : 0;
      const b = y > 0 ? rgb[(y - 1) * stride + i]! : 0;
      const c = y > 0 && i >= bpp ? rgb[(y - 1) * stride + i - bpp]! : 0;
      let pred = 0;
      if (filterType === 1) pred = a;
      else if (filterType === 2) pred = b;
      else if (filterType === 3) pred = (a + b) >>> 1;
      else if (filterType === 4) pred = paeth(a, b, c);
      raw[dst + 1 + i] = (cur - pred) & 0xff;
    }
  }

  return Buffer.concat([
    sig,
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", new Uint8Array(0)),
  ]);
}

test("DEM Terrarium PNG codec: sea-level 256x256 fallback, all 5 PNG filters (0-4), and elevation math", () => {
  // 1. Precomputed 256x256 sea-level Terrarium PNG decodes to exact 0 m (RGB 128, 0, 0)
  assert.equal(isPngSignature(SEA_LEVEL_TERRARIUM_256_PNG), true);
  const seaDecoded = decodePngToRgb(SEA_LEVEL_TERRARIUM_256_PNG);
  assert.equal(seaDecoded.width, 256);
  assert.equal(seaDecoded.height, 256);
  assert.equal(seaDecoded.rgb[0], 128);
  assert.equal(seaDecoded.rgb[1], 0);
  assert.equal(seaDecoded.rgb[2], 0);
  assert.equal(decodeTerrariumElevationM(128, 0, 0), 0);
  assert.equal(sampleTerrariumPngBilinear(seaDecoded, 0.5, 0.5), 0);

  // 2. Round-trip negative and high-altitude elevations
  for (const elev of [-10984, -450.25, -0.5, 0, 123.75, 2228, 8848.86]) {
    const [r, g, b] = encodeTerrariumRgb(elev);
    const decodedElev = decodeTerrariumElevationM(r, g, b);
    assert.ok(Math.abs(decodedElev - elev) < 0.01, `Round-trip mismatch for ${elev}m: got ${decodedElev}`);
  }

  // 3. Decode all 5 PNG scanline filter types (0: None, 1: Sub, 2: Up, 3: Average, 4: Paeth)
  const w = 8;
  const h = 8;
  const rgb = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const elev = -200 + x * 135.5 + y * 92.25;
      const [r, g, b] = encodeTerrariumRgb(elev);
      const off = (y * w + x) * 3;
      rgb[off] = r;
      rgb[off + 1] = g;
      rgb[off + 2] = b;
    }
  }
  for (const filterType of [0, 1, 2, 3, 4] as const) {
    const png = makeFilteredPng(w, h, rgb, filterType);
    const dec = decodePngToRgb(png);
    assert.equal(dec.width, w);
    assert.equal(dec.height, h);
    assert.deepEqual(dec.rgb, rgb, `PNG filter ${filterType} decode mismatch`);
  }

  // 4. Bilinear interpolation on a 2x2 synthetic elevation ramp (0m..300m)
  const rampRgb = new Uint8Array(2 * 2 * 3);
  const corners = [0, 100, 200, 300];
  for (let i = 0; i < 4; i += 1) {
    const [r, g, b] = encodeTerrariumRgb(corners[i]!);
    rampRgb[i * 3] = r;
    rampRgb[i * 3 + 1] = g;
    rampRgb[i * 3 + 2] = b;
  }
  const rampDecoded = decodePngToRgb(encodeRgbPng(2, 2, rampRgb));
  const midElev = sampleTerrariumPngBilinear(rampDecoded, 0.5, 0.5);
  assert.ok(Math.abs(midElev - 150) < 0.05, `Expected 150m bilinear center, got ${midElev}`);
});

test("DEM tile coordinate validation & profile transect math (GET/POST parsing, auto-zoom, relief summary)", async () => {
  // Tile coord validation
  assert.deepEqual(validateDemTileCoords("0", "0", "0"), { z: 0, x: 0, y: 0 });
  assert.deepEqual(validateDemTileCoords("10", "947", "593"), { z: 10, x: 947, y: 593 });
  assert.deepEqual(validateDemTileCoords("15", "32767", "32767"), { z: 15, x: 32767, y: 32767 });
  assert.throws(() => validateDemTileCoords("16", "0", "0"), /zoom/);
  assert.throws(() => validateDemTileCoords("-1", "0", "0"), /non-negative/);
  assert.throws(() => validateDemTileCoords("2", "4", "0"), /out of range/);
  assert.throws(() => validateDemTileCoords("2", "0", "4"), /out of range/);
  assert.throws(() => validateDemTileCoords("abc", "0", "0"), /non-negative/);

  // Point parsing (semicolon & JSON)
  const pts1 = parseDemProfilePoints("152.9,-27.5;153.1,-27.4");
  assert.deepEqual(pts1, [[152.9, -27.5], [153.1, -27.4]]);
  const pts2 = parseDemProfilePoints("[[152.9,-27.5],[153.0,-27.45],[153.1,-27.4]]");
  assert.equal(pts2.length, 3);
  assert.throws(() => parseDemProfilePoints("152.9,-27.5"), /between 2/);
  assert.throws(() => parseDemProfilePoints("181,-27.5;153,-27.4"), /WGS84/);
  assert.throws(() => parseDemProfileQuery(new URL("http://127.0.0.1/api/globe/dem/profile")), /points/);
  assert.throws(
    () => parseDemProfileQuery(new URL("http://127.0.0.1/api/globe/dem/profile?points=152.9,-27.5;153.1,-27.4&samples=1")),
    /samples/,
  );
  assert.throws(
    () => parseDemProfileBody({ points: [[152.9, -27.5], [153.1, -27.4]], zoom: 15 }),
    /zoom/,
  );

  // Haversine sanity: Brisbane to ~22 km NE
  const distM = haversineDistanceM(152.9, -27.5, 153.1, -27.4);
  assert.ok(distM > 20_000 && distM < 25_000, `Unexpected Haversine distance: ${distM}`);

  // Auto-zoom stays within 0..14 and respects tile budget
  const autoZoom = selectProfileZoom(
    [
      { lon: 152.9, lat: -27.5 },
      { lon: 153.1, lat: -27.4 },
    ],
    distM,
  );
  assert.ok(autoZoom >= 8 && autoZoom <= 14);

  // Build profile with deterministic elevation tiles (tile x=947 -> 420m, tile x=948 -> 120m)
  const tile420 = encodeConstantTerrariumPng(16, 16, 420);
  const tile120 = encodeConstantTerrariumPng(16, 16, 120);
  const startFrac = latLonToDemTileFraction(-27.5, 152.9, 10);
  const profile = await buildDemProfile(
    { points: [[152.9, -27.5], [153.1, -27.4]], samples: 16, zoom: 10 },
    async (_z, x) => ({
      bytes: x === startFrac.x ? tile420 : tile120,
      mode: "live",
    }),
    "2026-12-14T10:00:00.000Z",
  );
  assert.equal(profile.mode, "live");
  assert.equal(profile.samples.length, 16);
  assert.equal(profile.summary.sampleCount, 16);
  assert.equal(profile.summary.zoomUsed, 10);
  assert.equal(profile.samples[0]?.distanceM, 0);
  assert.equal(profile.samples[15]?.distanceM, profile.summary.totalDistanceM);
  assert.equal(profile.summary.startElevM, 420);
  assert.ok(profile.summary.maxElevM >= profile.summary.minElevM);
  assert.equal(profile.summary.reliefM, Number((profile.summary.maxElevM - profile.summary.minElevM).toFixed(2)));
});

test("Imagery metadata: coordinate validation, SRC_DATE2 normalization, Esri parsing, and honest fallback", () => {
  // Coordinate validation
  assert.deepEqual(
    parseImageryMetadataQuery(new URL("http://127.0.0.1/api/globe/imagery/metadata?lat=-27.47&lon=153.02")),
    { lat: -27.47, lon: 153.02 },
  );
  assert.throws(() => parseImageryMetadataQuery(new URL("http://127.0.0.1/api/globe/imagery/metadata?lat=-27.47")), /required/);
  assert.throws(() => parseImageryMetadataQuery(new URL("http://127.0.0.1/api/globe/imagery/metadata?lat=91&lon=153")), /lat/);
  assert.throws(() => parseImageryMetadataQuery(new URL("http://127.0.0.1/api/globe/imagery/metadata?lat=-27&lon=181")), /lon/);
  assert.throws(() => parseImageryMetadataQuery(new URL("http://127.0.0.1/api/globe/imagery/metadata?lat=NaN&lon=153")), /finite/);

  // SRC_DATE2 normalization
  assert.equal(normalizeEsriCaptureDate(20240515), "2024-05-15");
  assert.equal(normalizeEsriCaptureDate("20240515"), "2024-05-15");
  assert.equal(normalizeEsriCaptureDate(Date.UTC(2025, 2, 18)), "2025-03-18");
  assert.equal(normalizeEsriCaptureDate("2025-08-22T00:00:00Z"), "2025-08-22");
  assert.equal(normalizeEsriCaptureDate("05/15/2024"), "2024-05-15");
  assert.equal(normalizeEsriCaptureDate(20240230), null); // invalid calendar date
  assert.equal(normalizeEsriCaptureDate(null), null);
  assert.equal(normalizeEsriCaptureDate("unknown"), null);

  // Esri query response chooses highest-resolution verified record
  const parsed = parseEsriImageryMetadataResponse({
    features: [
      { attributes: { SRC_DATE2: 20210110, SRC_RES: 15.0, NICE_NAME: "Landsat 15m", MAX_MAP_LEVEL: 15 } },
      { attributes: { SRC_DATE2: 20250614, SRC_RES: 0.15, NICE_NAME: "Maxar Vivid 15cm", MAX_MAP_LEVEL: 19 } },
    ],
  });
  assert.ok(parsed);
  assert.equal(parsed.captureDate, "2025-06-14");
  assert.equal(parsed.resolutionM, 0.15);
  assert.equal(parsed.maxZoom, 19);

  const live = buildLiveImageryMetadata(-27.47, 153.02, parsed, "2026-12-14T10:00:00.000Z");
  assert.equal(live.mode, "live");
  assert.equal(live.verified, true);
  assert.equal(live.captureDate, "2025-06-14");
  assert.equal(live.provider, "Esri World Imagery");

  // Omitted SRC_DATE2 stays null and verified=false (never fabricated)
  const undated = parseEsriImageryMetadataResponse({
    results: [{ attributes: { SRC_RES: 0.3, NICE_NAME: "Esri Basemap", MAX_MAP_LEVEL: 18 } }],
  });
  assert.ok(undated);
  const liveUndated = buildLiveImageryMetadata(-27.47, 153.02, undated);
  assert.equal(liveUndated.captureDate, null);
  assert.equal(liveUndated.verified, false);

  // Verify query URL uses Esri PascalCase MinMapLevel,MaxMapLevel (never uppercase MIN_MAP_LEVEL)
  const queryUrl = buildEsriImageryQueryUrl(-27.47, 153.02);
  assert.ok(queryUrl.includes("MinMapLevel"));
  assert.ok(queryUrl.includes("MaxMapLevel"));
  assert.equal(queryUrl.includes("MIN_MAP_LEVEL"), false);

  // Esri identify response with real alias keys ("DATE (YYYYMMDD)", "RESOLUTION (M)", "SOURCE", "NICE_DESC")
  const identifyAliases = parseEsriImageryMetadataResponse({
    results: [
      {
        attributes: {
          "DATE (YYYYMMDD)": "20251117",
          "RESOLUTION (M)": "0.34",
          SOURCE: "Maxar",
          NICE_DESC: "Maxar Vivid 34cm",
          MaxMapLevel: "19",
        },
      },
    ],
  });
  assert.ok(identifyAliases);
  assert.equal(identifyAliases.captureDate, "2025-11-17");
  assert.equal(identifyAliases.resolutionM, 0.34);
  assert.equal(identifyAliases.maxZoom, 19);
  assert.equal(identifyAliases.source, "Maxar");

  // Honest fallback
  const fallback = buildFallbackImageryMetadata(-27.47, 153.02, "2026-12-14T10:00:00.000Z");
  assert.equal(fallback.mode, "fallback");
  assert.equal(fallback.provider, "Esri World Imagery");
  assert.equal(fallback.captureDate, null);
  assert.equal(fallback.resolutionM, 0.3);
  assert.equal(fallback.maxZoom, 18);
  assert.equal(fallback.verified, false);
});

test("AU Geology & Aquifers: all curated basins/aquifers, GeoJSON + format=mesh negative elevM, concave triangulation, filters & GA live merge", () => {
  // 1. All 13 major geological basins present with negative topElevM > baseElevM
  assert.equal(CURATED_AU_GEOLOGY_BASINS.length, 13);
  for (const b of CURATED_AU_GEOLOGY_BASINS) {
    assert.ok(b.topElevM < 0, `${b.name} topElevM must be negative`);
    assert.ok(b.baseElevM < b.topElevM, `${b.name} baseElevM must be deeper than topElevM`);
  }

  // 2. All 9 major aquifers present with negative topElevM > baseElevM
  assert.equal(CURATED_AU_AQUIFERS.length, 9);
  for (const a of CURATED_AU_AQUIFERS) {
    assert.ok(a.topElevM < 0, `${a.name} topElevM must be negative`);
    assert.ok(a.baseElevM < a.topElevM, `${a.name} baseElevM must be deeper than topElevM`);
  }

  // 3. Concave polygon ear-clipping triangulation produces valid indexed triangles with negative elevM
  const concaveMesh = triangulatePolygonToSurfaceMesh(
    "test-concave",
    [
      [150, -26],
      [152, -26],
      [151, -27], // concave notch
      [152, -28],
      [150, -28],
      [150, -26],
    ],
    -750,
    { name: "Concave Horizon" },
  );
  assert.equal(concaveMesh.vertices.length, 5);
  assert.equal(concaveMesh.indices.length, 9); // 5-gon -> 3 triangles = 9 indices
  for (const v of concaveMesh.vertices) {
    assert.equal(v[2], -750);
  }
  for (const idx of concaveMesh.indices) {
    assert.ok(idx >= 0 && idx < concaveMesh.vertices.length);
  }

  // 4. Geology QLD + mesh format
  const geolQuery = parseAuGeologyQuery(new URL("http://127.0.0.1/api/globe/au/geology?state=QLD&format=mesh"));
  const geolMesh = buildAuGeologyResponse(CURATED_AU_GEOLOGY_BASINS, geolQuery, "fallback");
  assert.equal("meshes" in geolMesh, true);
  if ("meshes" in geolMesh) {
    assert.ok(geolMesh.meshes.length >= 4, "Expected Surat, Bowen, Cooper-Eromanga, Galilee in QLD");
    for (const m of geolMesh.meshes) {
      assert.ok(m.vertices.length >= 3);
      assert.ok(m.indices.length >= 3 && m.indices.length % 3 === 0);
      for (const v of m.vertices) {
        assert.ok(v[2] < 0, `Mesh ${m.id} vertex elevM must be negative`);
      }
    }
  }

  // 5. Aquifers GAB + mesh format returns all 4 Great Artesian Basin units
  const aqQuery = parseAuAquifersQuery(new URL("http://127.0.0.1/api/globe/au/aquifers?basin=GAB&format=mesh"));
  const aqMesh = buildAuAquifersResponse(CURATED_AU_AQUIFERS, aqQuery, "fallback");
  assert.equal("meshes" in aqMesh, true);
  if ("meshes" in aqMesh) {
    assert.equal(aqMesh.meshes.length, 4);
    for (const m of aqMesh.meshes) {
      assert.ok(m.vertices.every((v) => v[2] < 0));
    }
  }

  // 6. Invalid query params rejected
  assert.throws(() => parseAuGeologyQuery(new URL("http://127.0.0.1/api/globe/au/geology?format=xml")), /format/);
  assert.throws(() => parseAuGeologyQuery(new URL("http://127.0.0.1/api/globe/au/geology?state=INVALID")), /state/);
  assert.throws(() => parseAuAquifersQuery(new URL("http://127.0.0.1/api/globe/au/aquifers?bbox=153,-27,152,-26")), /bbox|west|east|invalid/i);

  // 7. Live GA GeoJSON merge enriches matching basin/aquifer while preserving negative elevations
  const mergedGeol = mergeLiveGaGeologyGeoJson({
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: { PROVINCE_NAME: "Surat Basin", AGE: "Jurassic-Cretaceous" },
        geometry: {
          type: "Polygon",
          coordinates: [[[147.1, -25.2], [151.6, -25.2], [151.6, -29.5], [147.1, -29.5], [147.1, -25.2]]],
        },
      },
    ],
  });
  assert.equal(mergedGeol.enriched, true);
  const surat = mergedGeol.units.find((u) => u.basinCode === "SURAT");
  assert.equal(surat?.source, "geoscience-australia-wfs-live");
  assert.equal(surat?.topElevM, -180);

  const mergedAq = mergeLiveGaAquifersGeoJson({
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: { AQUIFER_NAME: "Hutton Sandstone Aquifer" },
        geometry: {
          type: "Polygon",
          coordinates: [[[140.2, -23.1], [150.8, -23.1], [150.8, -29.5], [140.2, -29.5], [140.2, -23.1]]],
        },
      },
    ],
  });
  assert.equal(mergedAq.enriched, true);
  assert.equal(mergedAq.units.find((a) => a.id === "au-aq:gab-hutton")?.source, "ga-bom-groundwater-live");
});

test("AU National Energy: NEM live telemetry bundle, all 7 gas pipelines, transmission corridors, facilities, region & layer filters", () => {
  const allQuery = parseAuEnergyQuery(new URL("http://127.0.0.1/api/globe/au/energy"));
  const resAll = buildAuEnergyResponse(allQuery, {
    mode: "live",
    source: "aemo-nemweb-ner393",
    fetchedAt: "2026-12-14T10:00:00.000Z",
    staleReason: null,
    regions: [
      { id: "NSW1", rrp: 85.4, demandMw: 8420.5 },
      { id: "QLD1", rrp: 62.6, demandMw: 6523.7 },
      { id: "VIC1", rrp: 54.1, demandMw: 5120.2 },
      { id: "SA1", rrp: 71.0, demandMw: 1420.0 },
      { id: "TAS1", rrp: 48.5, demandMw: 1125.4 },
    ],
    interconnectors: [{ id: "NSW1-QLD1", mwFlow: 364.9 }],
  });
  assert.equal(resAll.mode, "live");
  assert.equal(resAll.nem?.regions.length, 5);
  assert.equal(resAll.summary.nemRegionsCount, 5);
  assert.ok(resAll.summary.totalNemDemandMw !== null && resAll.summary.totalNemDemandMw > 20_000);

  // Verify all 7 required gas pipelines are present
  const pipeCodes = new Set(resAll.pipelines.map((p) => p.code));
  for (const code of ["SWQP", "QGP", "MSP", "EGP", "DBNGP", "MAPS", "RBP"]) {
    assert.equal(pipeCodes.has(code), true, `Missing required national gas pipeline ${code}`);
  }
  assert.ok(resAll.transmissionLines.length >= 8);
  assert.ok(resAll.facilities.length >= 10);

  // Filter by region=QLD1 and layer=pipelines
  const qldPipes = buildAuEnergyResponse(
    parseAuEnergyQuery(new URL("http://127.0.0.1/api/globe/au/energy?region=QLD1&layer=pipelines")),
    null,
  );
  assert.equal(qldPipes.nem, null);
  assert.equal(qldPipes.transmissionLines.length, 0);
  assert.equal(qldPipes.facilities.length, 0);
  assert.ok(qldPipes.pipelines.some((p) => p.code === "QGP"));
  assert.ok(qldPipes.pipelines.some((p) => p.code === "RBP"));
  assert.equal(qldPipes.pipelines.some((p) => p.code === "DBNGP"), false);

  // Invalid layer rejected
  assert.throws(() => parseAuEnergyQuery(new URL("http://127.0.0.1/api/globe/au/energy?layer=bogus")), /layer/);
});
