import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import zlib from "node:zlib";
import { STAGE4_CSP_TEST_CONFIG } from "../../src/gates/csp-gate.js";
import { createGlobeServer, GLOBE_TELEMETRY_FEEDS } from "../../src/server/app.js";
import {
  classifyGeomagneticStormScale,
  classifyXrayFlare,
  createLiveTelemetryHandlers,
  type FetchLike,
  parseGaCorridorsGeoJson,
  parseNoaaGoesXrays,
  parseNoaaPlanetaryKp,
  parseNoaaSolarWindPlasma,
  parseOpenMeteoEra5Climate,
  selectLatestNemwebDispatchZip,
} from "../../src/server/live-feeds.js";
import type { PhysicsResolveResponse } from "../../src/slices/physics/index.js";
import {
  PROJECTED_REFERENCE_GRAPH,
  REFERENCE_EPISTEMIC_METADATA,
  REFERENCE_EPISTEMIC_RECORDS,
} from "../../src/server/reference-graph.js";
import { getCompiledPactSchema } from "../../src/slices/pact/index.js";
import { validateExternalEntityUrl } from "../../src/slices/security/index.js";
import { decodePngToRgb, decodeTerrariumElevationM, encodeConstantTerrariumPng } from "../../src/slices/feeds/index.js";
import "../feeds/subsurface-endpoints.test.js";
import "../physics/physics-kernel.test.js";
import "./physics-endpoints.test.js";

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildStoredPkzip(filename: string, contentUtf8: string): Uint8Array {
  const nameBuf = Buffer.from(filename, "utf8");
  const rawBuf = Buffer.from(contentUtf8, "utf8");
  const compressed = zlib.deflateRawSync(rawBuf);
  const crc = crc32(rawBuf);

  const lfh = Buffer.alloc(30 + nameBuf.length);
  lfh.writeUInt32LE(0x04034b50, 0);
  lfh.writeUInt16LE(20, 4);
  lfh.writeUInt16LE(0, 6);
  lfh.writeUInt16LE(8, 8); // deflate
  lfh.writeUInt32LE(crc, 14);
  lfh.writeUInt32LE(compressed.length, 18);
  lfh.writeUInt32LE(rawBuf.length, 22);
  lfh.writeUInt16LE(nameBuf.length, 26);
  lfh.writeUInt16LE(0, 28);
  nameBuf.copy(lfh, 30);

  const cdOffset = lfh.length + compressed.length;
  const cdh = Buffer.alloc(46 + nameBuf.length);
  cdh.writeUInt32LE(0x02014b50, 0);
  cdh.writeUInt16LE(20, 4);
  cdh.writeUInt16LE(20, 6);
  cdh.writeUInt16LE(0, 8);
  cdh.writeUInt16LE(8, 10);
  cdh.writeUInt32LE(crc, 16);
  cdh.writeUInt32LE(compressed.length, 20);
  cdh.writeUInt32LE(rawBuf.length, 24);
  cdh.writeUInt16LE(nameBuf.length, 28);
  cdh.writeUInt32LE(0, 42);
  nameBuf.copy(cdh, 46);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cdh.length, 12);
  eocd.writeUInt32LE(cdOffset, 16);
  eocd.writeUInt16LE(0, 20);

  return new Uint8Array(Buffer.concat([lfh, compressed, cdh, eocd]));
}

function makeStreamingMockResponse(
  status: number,
  payload: Uint8Array | string,
  onCancel?: () => void,
) {
  const bytes = typeof payload === "string" ? Buffer.from(payload, "utf8") : Buffer.from(payload);
  let sent = false;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (!sent) {
        sent = true;
        if (bytes.byteLength > 0) {
          controller.enqueue(new Uint8Array(bytes));
        }
        controller.close();
      }
    },
    cancel() {
      onCancel?.();
    },
  });
  return {
    ok: status >= 200 && status < 300,
    status,
    body,
    async arrayBuffer(): Promise<ArrayBuffer> {
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    },
    async text(): Promise<string> {
      return bytes.toString("utf8");
    },
  };
}

test("M7 reference graph provides 20 honest public-domain 4D records with valid external URLs, null-proto metadata, and chronological DAG", () => {
  assert.equal(REFERENCE_EPISTEMIC_RECORDS.length, 20);
  assert.equal(PROJECTED_REFERENCE_GRAPH.length, 20);
  assert.equal(Object.getPrototypeOf(REFERENCE_EPISTEMIC_METADATA), null);

  const axioms = PROJECTED_REFERENCE_GRAPH.filter((n) => n.placeless);
  assert.ok(axioms.length >= 4, "Universal axioms and multilateral compacts must remain placeless");
  for (const ax of axioms) {
    assert.equal(ax.x, null);
    assert.equal(ax.y, null);
  }

  const tsById = new Map(PROJECTED_REFERENCE_GRAPH.map((n) => [n.id, n.effectiveTimestampMs]));
  for (const rec of REFERENCE_EPISTEMIC_RECORDS) {
    const childTs = tsById.get(rec.id)!;
    for (const parentId of rec.dependsOn) {
      const parentTs = tsById.get(parentId)!;
      assert.ok(parentTs <= childTs, `Anachronistic dependency: ${rec.id} (${childTs}) depends on newer ${parentId} (${parentTs})`);
    }
  }

  for (const node of PROJECTED_REFERENCE_GRAPH) {
    assert.equal(node.badge, "reference");
    const meta = REFERENCE_EPISTEMIC_METADATA[node.id];
    assert.ok(meta, `Missing metadata for ${node.id}`);
    if (meta.sourceUrl !== null) {
      assert.equal(validateExternalEntityUrl(meta.sourceUrl), true);
    }
  }
});

test("M7 selectLatestNemwebDispatchZip handles real 16-digit AEMO sequence IDs and mixed-width numeric tie-breaking", () => {
  const html = [
    '<a href="PUBLIC_DISPATCHIS_202612041445_0000000552135680.zip">older</a>',
    '<a href="PUBLIC_DISPATCHIS_202612041450_00000009999999.zip">14-digit-smaller-seq</a>',
    '<a href="PUBLIC_DISPATCHIS_202612041450_0000000552135684.zip">16-digit-larger-seq</a>',
  ].join("\n");
  assert.equal(
    selectLatestNemwebDispatchZip(html),
    "PUBLIC_DISPATCHIS_202612041450_0000000552135684.zip",
  );
  assert.equal(selectLatestNemwebDispatchZip("<html>no zips here</html>"), null);
});

test("M7 live telemetry handlers execute streaming ADS-B race, 16-digit NEMWEB PKZIP NER 3.9.3, EONET+USGS, satellites, spatial, and true-timestamp stale-grace", async () => {
  const validateEnvelope = getCompiledPactSchema(
    "https://pact-spec.dev/schemas/globe/v1/telemetry-envelope.schema.json",
  );
  assert.ok(validateEnvelope);

  let fakeNow = Date.UTC(2026, 11, 4, 4, 0, 0);
  const initialIso = new Date(fakeNow).toISOString();
  let failUpstreams = false;
  const abortedLosers: string[] = [];
  let non2xxCancelled = 0;

  const nemCsv = [
    "I,DISPATCH,PRICE,2,SETTLEMENTDATE,RUNNO,REGIONID,DISPATCHINTERVAL,INTERVENTION,RRP",
    "D,DISPATCH,PRICE,2,2026/12/04 04:00:00,1,NSW1,1,0,92.50",
    "D,DISPATCH,PRICE,2,2026/12/04 04:00:00,1,NSW1,1,1,180.00",
    "D,DISPATCH,PRICE,2,2026/12/04 04:00:00,1,QLD1,1,0,84.10",
    "D,DISPATCH,PRICE,2,2026/12/04 04:00:00,1,VIC1,1,0,71.25",
    "D,DISPATCH,PRICE,2,2026/12/04 04:00:00,1,SA1,1,0,65.00",
    "D,DISPATCH,PRICE,2,2026/12/04 04:00:00,1,TAS1,1,0,58.40",
    "I,DISPATCH,REGIONSUM,5,SETTLEMENTDATE,RUNNO,REGIONID,DISPATCHINTERVAL,INTERVENTION,TOTALDEMAND",
    "D,DISPATCH,REGIONSUM,5,2026/12/04 04:00:00,1,NSW1,1,0,7100",
    "D,DISPATCH,REGIONSUM,5,2026/12/04 04:00:00,1,NSW1,1,1,7350",
    "D,DISPATCH,REGIONSUM,5,2026/12/04 04:00:00,1,QLD1,1,0,6120",
    "D,DISPATCH,REGIONSUM,5,2026/12/04 04:00:00,1,VIC1,1,0,5010",
    "D,DISPATCH,REGIONSUM,5,2026/12/04 04:00:00,1,SA1,1,0,1450",
    "D,DISPATCH,REGIONSUM,5,2026/12/04 04:00:00,1,TAS1,1,0,1120",
    "I,DISPATCH,INTERCONNECTORRES,4,SETTLEMENTDATE,RUNNO,INTERCONNECTORID,DISPATCHINTERVAL,INTERVENTION,MWFLOW",
    "D,DISPATCH,INTERCONNECTORRES,4,2026/12/04 04:00:00,1,V-S-MNSP1,1,0,110",
    "D,DISPATCH,INTERCONNECTORRES,4,2026/12/04 04:00:00,1,V-S-MNSP1,1,1,155",
  ].join("\n");
  const nemZip = buildStoredPkzip("PUBLIC_DISPATCHIS_202612040400_0000000552135684.CSV", nemCsv);

  const mockFetch: FetchLike = async (input, init) => {
    const parsedUrl = new URL(input);
    if (failUpstreams) {
      return makeStreamingMockResponse(503, "Service Unavailable", () => {
        non2xxCancelled += 1;
      });
    }
    if (parsedUrl.hostname === "api.adsb.lol") {
      return makeStreamingMockResponse(
        200,
        JSON.stringify({
          ac: [
            { hex: "7C1A2B", flight: "   ", lat: -27.47, lon: 153.03, alt_baro: 35000, gs: 460.2, track: 185.5 },
            { hex: "BAD", lat: -27.47, lon: 153.03 },
          ],
        }),
      );
    }
    if (parsedUrl.hostname === "opendata.adsb.fi") {
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => {
            abortedLosers.push(parsedUrl.hostname);
            reject(new Error("aborted"));
          },
          { once: true },
        );
      });
    }
    if (parsedUrl.hostname === "api.rainviewer.com") {
      return makeStreamingMockResponse(
        200,
        JSON.stringify({
          host: "https://tilecache.rainviewer.com",
          radar: {
            past: [{ time: 1764820800, path: "/v2/radar/1764820800" }],
            nowcast: [{ time: 1764821400, path: "/v2/radar/1764821400" }],
          },
        }),
      );
    }
    if (parsedUrl.hostname === "nemweb.com.au" && parsedUrl.pathname.endsWith("/DispatchIS_Reports/")) {
      return makeStreamingMockResponse(
        200,
        '<a href="PUBLIC_DISPATCHIS_202612040355_0000000552135680.zip">old</a><a href="PUBLIC_DISPATCHIS_202612040400_0000000552135684.zip">new</a>',
      );
    }
    if (parsedUrl.hostname === "nemweb.com.au" && parsedUrl.pathname.endsWith(".zip")) {
      return makeStreamingMockResponse(200, nemZip);
    }
    if (parsedUrl.hostname === "eonet.gsfc.nasa.gov") {
      return makeStreamingMockResponse(
        200,
        JSON.stringify({
          events: [
            {
              id: "EONET_1",
              title: "Pacific Storm Watch",
              categories: [{ title: "  " }],
              geometry: [{ date: "2026-12-04T03:00:00Z", coordinates: [153.5, -26.5] }],
              sources: [{ url: "javascript:alert(1)" }],
            },
            {
              id: "EONET_POLY",
              title: "Polygon Wildfire",
              categories: [{ title: "Wildfires" }],
              geometry: [
                {
                  date: "not-a-date",
                  coordinates: [[[150, -30], [152, -30], [152, -28], [150, -28]]],
                },
              ],
              sources: [],
            },
          ],
        }),
      );
    }
    if (parsedUrl.hostname === "earthquake.usgs.gov") {
      return makeStreamingMockResponse(
        200,
        JSON.stringify({
          features: [
            {
              id: "us7000abcd",
              properties: {
                title: "M 5.2 Kermadec Islands",
                mag: 5.2,
                time: Date.UTC(2026, 11, 4, 2, 0, 0),
                url: "https://earthquake.usgs.gov/earthquakes/eventpage/us7000abcd",
              },
              geometry: { coordinates: [-177.9, -29.8, 10] },
            },
            {
              id: "us7000badtime",
              properties: {
                title: "M 4.6 Corrupt Time Test",
                mag: 4.6,
                time: 1e20, // out-of-range Date -> must NOT drop valid quakes!
                url: "https://earthquake.usgs.gov/earthquakes/eventpage/us7000badtime",
              },
              geometry: { coordinates: [145.0, -35.0, 10] },
            },
          ],
        }),
      );
    }
    if (parsedUrl.hostname === "celestrak.org") {
      if (parsedUrl.searchParams.get("GROUP") === "stations") {
        return makeStreamingMockResponse(
          200,
          JSON.stringify([
            {
              OBJECT_NAME: "ISS (ZARYA)",
              NORAD_CAT_ID: 25544,
              EPOCH: "2026-12-04T03:00:00.000000",
              MEAN_MOTION: 15.4958,
              ECCENTRICITY: 0.00052,
              INCLINATION: 51.64,
              RA_OF_ASC_NODE: 112.4,
              ARG_OF_PERICENTER: 68.2,
              MEAN_ANOMALY: 292.1,
              MEAN_MOTION_DOT: 0.00012,
              BSTAR: 0.00021,
            },
            {
              OBJECT_NAME: "CSS (TIANHE)",
              NORAD_CAT_ID: 48274,
              EPOCH: "2026-12-04T03:00:00.000000",
              MEAN_MOTION: 15.5882,
              ECCENTRICITY: 0.00064,
              INCLINATION: 41.47,
              RA_OF_ASC_NODE: 245.6,
              ARG_OF_PERICENTER: 132.0,
              MEAN_ANOMALY: 44.8,
              MEAN_MOTION_DOT: 0.00014,
              BSTAR: 0.00024,
            },
          ]),
        );
      }
      if (parsedUrl.searchParams.get("GROUP") === "weather") {
        return makeStreamingMockResponse(
          200,
          JSON.stringify([
            {
              OBJECT_NAME: "NOAA 20",
              NORAD_CAT_ID: 43013,
              EPOCH: "2026-12-04T03:00:00.000000",
              MEAN_MOTION: 14.1956,
              ECCENTRICITY: 0.00014,
              INCLINATION: 98.74,
              RA_OF_ASC_NODE: 282.1,
              ARG_OF_PERICENTER: 89.3,
              MEAN_ANOMALY: 270.8,
              MEAN_MOTION_DOT: 0.000001,
              BSTAR: 0.00003,
            },
            {
              OBJECT_NAME: "HIMAWARI-9",
              NORAD_CAT_ID: 41836,
              EPOCH: "2026-12-04T03:00:00.000000",
              MEAN_MOTION: 1.0027245,
              ECCENTRICITY: 0.00011,
              INCLINATION: 0.0154,
              RA_OF_ASC_NODE: 71.8378,
              ARG_OF_PERICENTER: 218.2829,
              MEAN_ANOMALY: 166.4079,
              MEAN_MOTION_DOT: 0,
              BSTAR: 0,
            },
          ]),
        );
      }
    }
    if (parsedUrl.hostname === "services.swpc.noaa.gov") {
      if (parsedUrl.pathname.endsWith("noaa-planetary-k-index.json")) {
        return makeStreamingMockResponse(
          200,
          JSON.stringify([
            ["time_tag", "Kp", "a_running", "station_count"],
            ["2026-12-04 03:00:00.000", "3.33", "18", "8"],
          ]),
        );
      }
      if (parsedUrl.pathname.endsWith("propagated-solar-wind-1-hour.json")) {
        return makeStreamingMockResponse(
          200,
          JSON.stringify([
            ["time_tag", "speed", "density", "temperature"],
            ["2026-12-04T03:50:00Z", 462.8, 5.4, 92000],
            ["2026-12-04T03:55:00Z", null, null, null],
          ]),
        );
      }
      if (parsedUrl.pathname.endsWith("xrays-6-hour.json")) {
        return makeStreamingMockResponse(
          200,
          JSON.stringify([
            { time_tag: "2026-12-04T03:58:00Z", flux: 2.1e-7, energy: "0.05-0.4nm" },
            { time_tag: "2026-12-04T03:59:00Z", flux: 2.4e-6, energy: "0.1-0.8nm" },
          ]),
        );
      }
    }
    return makeStreamingMockResponse(404, "not found");
  };

  const server = createGlobeServer({
    securityConfig: STAGE4_CSP_TEST_CONFIG,
    telemetryHandlers: createLiveTelemetryHandlers({
      fetchImpl: mockFetch,
      timeoutMs: 2000,
      now: () => fakeNow,
    }),
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    for (const feed of GLOBE_TELEMETRY_FEEDS) {
      const res = await fetch(`${base}/api/globe/${feed}`);
      assert.equal(res.status, 200);
      const body = (await res.json()) as {
        mode: string;
        source: string;
        fetchedAt: string;
        items: Record<string, unknown>[];
      };
      assert.equal(Boolean(validateEnvelope(body)), true, `Invalid envelope for ${feed}: ${JSON.stringify(validateEnvelope.errors)}`);

      if (feed === "flights") {
        assert.equal(body.mode, "live");
        assert.equal(body.items.length, 1);
        assert.equal(body.items[0]?.["icao"], "7c1a2b");
        assert.equal(body.items[0]?.["callsign"], null, "Whitespace callsign must normalize to null");
        assert.ok(abortedLosers.includes("opendata.adsb.fi"), "Losing aviation upstream must be aborted immediately");
      } else if (feed === "energy") {
        assert.equal(body.mode, "live");
        const nsw = body.items.find((i) => i["kind"] === "region" && i["id"] === "NSW1");
        const vs = body.items.find((i) => i["kind"] === "interconnector" && i["id"] === "V-S-MNSP1");
        assert.equal(nsw?.["rrp"], 92.5);
        assert.equal(nsw?.["demandMw"], 7350);
        assert.equal(vs?.["mwFlow"], 155);
      } else if (feed === "earth-events") {
        assert.equal(body.mode, "live");
        assert.equal(body.items.length, 4);
        const eonet = body.items.find((i) => i["id"] === "eonet:EONET_1");
        const eonetPoly = body.items.find((i) => i["id"] === "eonet:EONET_POLY");
        const usgsBadTime = body.items.find((i) => i["id"] === "usgs:us7000badtime");
        assert.equal(eonet?.["sourceUrl"], null);
        assert.equal(eonet?.["category"], "Natural Event");
        assert.equal(eonetPoly?.["lat"], -29);
        assert.equal(eonetPoly?.["lon"], 151);
        assert.equal(eonetPoly?.["timestamp"], null);
        assert.equal(usgsBadTime?.["timestamp"], null);
      } else if (feed === "satellites") {
        assert.equal(body.mode, "live");
        assert.equal(body.source, "celestrak-gp");
        assert.equal(body.items.length, 4);
        const iss = body.items.find((i) => i["noradId"] === 25544);
        assert.ok(iss && typeof iss["altitudeKm"] === "number" && iss["altitudeKm"] > 380 && iss["altitudeKm"] < 460);
        assert.equal(iss["altKm"], iss["altitudeKm"]);
        assert.ok(typeof iss["velocityKms"] === "number" && iss["velocityKms"] > 7.4 && iss["velocityKms"] < 7.9);
        assert.ok(Array.isArray(iss["orbitTrack"]) && iss["orbitTrack"].length >= 9);
      } else if (feed === "maritime") {
        assert.equal(body.mode, "reference");
        assert.equal(body.items.length, 0);
      } else if (feed === "spatial") {
        assert.equal(body.mode, "reference");
        assert.equal(body.items.length, 10);
      } else if (feed === "weather") {
        assert.equal(body.mode, "live");
        assert.equal(body.source, "rainviewer-public-radar");
        assert.equal(body.items.length, 2);
      } else if (feed === "infra") {
        assert.equal(body.mode, "reference");
        assert.equal(body.source, "pact-globe-infra-reference");
        assert.ok(body.items.length >= 4);
      } else if (feed === "solar") {
        assert.equal(body.mode, "live");
        assert.equal(body.source, "noaa-swpc");
        assert.equal(body.items.length, 27);
        const weather = body.items[0]!;
        assert.equal(weather["kind"], "space-weather");
        assert.equal(weather["kpIndex"], 3.33);
        assert.equal(weather["solarWindKms"], 462.8);
        assert.equal(weather["protonDensity"], 5.4);
        assert.equal(weather["xrayClass"], "C2.4");
        assert.equal(weather["stormScale"], "G0 (Quiet)");
        assert.equal(weather["rScale"], "R0");
        const roman = body.items.find((i) => i["id"] === "roman");
        assert.ok(roman && typeof roman["heliocentricAu"] === "number" && roman["heliocentricAu"] > 0.99 && roman["heliocentricAu"] < 1.035);
        const voyager1 = body.items.find((i) => i["id"] === "voyager-1");
        assert.ok(voyager1 && typeof voyager1["heliocentricAu"] === "number" && voyager1["heliocentricAu"] > 155);
        const deepSky = (body as { deepSkyTargets?: readonly { id: string }[] }).deepSkyTargets;
        assert.ok(Array.isArray(deepSky) && deepSky.length === 4);
      }
    }

    // PG-DATA-04 route aliases: /api/globe/vessels & /api/globe/earth
    const vesselsRes = await fetch(`${base}/api/globe/vessels`);
    assert.equal(vesselsRes.status, 200);
    const vesselsBody = (await vesselsRes.json()) as { mode: string; items: unknown[] };
    assert.equal(Boolean(validateEnvelope(vesselsBody)), true);
    assert.equal(vesselsBody.mode, "reference");

    const earthRes = await fetch(`${base}/api/globe/earth`);
    assert.equal(earthRes.status, 200);
    const earthBody = (await earthRes.json()) as { mode: string; items: unknown[] };
    assert.equal(Boolean(validateEnvelope(earthBody)), true);
    assert.equal(earthBody.mode, "live");
    assert.equal(earthBody.items.length, 4);

    // Spatial prefix query
    const spRes = await fetch(`${base}/api/globe/spatial?q=AU-NEM-QLD1`);
    assert.equal(spRes.status, 200);
    const spJson = (await spRes.json()) as { items: { id: string }[] };
    assert.equal(spJson.items.length, 1);
    assert.equal(spJson.items[0]?.id, "AU-NEM-QLD1");

    // Advance past 15 s flights TTL and trigger 503 outage -> must serve degraded stale-grace with ORIGINAL fetchedAt and cancel non-2xx bodies!
    fakeNow += 20_000;
    failUpstreams = true;
    const degradedFlights = await fetch(`${base}/api/globe/flights`);
    assert.equal(degradedFlights.status, 200);
    const degJson = (await degradedFlights.json()) as {
      mode: string;
      fetchedAt: string;
      staleReason: string | null;
      items: unknown[];
    };
    assert.equal(Boolean(validateEnvelope(degJson)), true);
    assert.equal(degJson.mode, "degraded");
    assert.equal(degJson.fetchedAt, initialIso, "Stale-grace response must preserve original upstream fetchedAt");
    assert.ok(typeof degJson.staleReason === "string" && degJson.staleReason.length > 0);
    assert.equal(degJson.items.length, 1);
    assert.ok(non2xxCancelled >= 2, "Non-2xx response bodies must be cancelled to prevent Undici socket leaks");
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
});

test("M7 regressions: single-flight client disconnect isolation, stalled stream cancellation, partial earth outage degradation, negative/NaN nowFn, and fractional timeoutMs", async () => {
  // 1. Client A disconnect MUST NOT abort Client B's shared single-flight upstream fetch
  let releaseUpstream: (() => void) | null = null;
  let upstreamAborted = false;
  const sharedHandlers = createLiveTelemetryHandlers({
    timeoutMs: 2000,
    fetchImpl: async (input, init) => {
      const u = new URL(input);
      if (u.hostname === "api.adsb.lol") {
        init?.signal?.addEventListener("abort", () => {
          upstreamAborted = true;
        });
        await new Promise<void>((resolve) => {
          releaseUpstream = resolve;
        });
        return makeStreamingMockResponse(
          200,
          JSON.stringify({ ac: [{ hex: "abcdef", lat: -27.5, lon: 153.0 }] }),
        );
      }
      return makeStreamingMockResponse(503, "down");
    },
  });

  const cA = new AbortController();
  const cB = new AbortController();
  const url = new URL("http://127.0.0.1/api/globe/flights?lat=-27.5&lon=153.0&dist=100");
  const pA = sharedHandlers.flights(url, cA.signal);
  const pB = sharedHandlers.flights(url, cB.signal);
  // Wait a microtask so loader enters fetchImpl
  await new Promise((r) => setTimeout(r, 15));
  cA.abort(new Error("client A disconnected"));
  const resA = await pA;
  assert.equal(resA.mode, "reference");
  assert.equal(upstreamAborted, false, "Client A disconnect must NOT abort shared upstream loader");
  releaseUpstream!();
  const resB = await pB;
  assert.equal(resB.mode, "live");
  assert.equal(resB.items.length, 1);

  // 2. Stalled ReadableStream MUST be cancelled immediately when timeoutMs fires
  let stalledReaderCancelled = false;
  const stalledHandlers = createLiveTelemetryHandlers({
    timeoutMs: 30,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      body: new ReadableStream<Uint8Array>({
        pull() {
          return new Promise<void>(() => {});
        },
        cancel() {
          stalledReaderCancelled = true;
        },
      }),
      async arrayBuffer() {
        return new ArrayBuffer(0);
      },
      async text() {
        return "";
      },
    }),
  });
  const stalledRes = await stalledHandlers.energy(new URL("http://127.0.0.1/api/globe/energy"));
  assert.equal(stalledRes.mode, "reference");
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(stalledReaderCancelled, true, "Stalled ReadableStream reader must be cancelled on timeout");

  // 3. Partial earth-events outage (EONET down, USGS up) must report mode: "degraded" honestly
  const partialEarthHandlers = createLiveTelemetryHandlers({
    timeoutMs: 1000,
    fetchImpl: async (input) => {
      const u = new URL(input);
      if (u.hostname === "eonet.gsfc.nasa.gov") {
        return makeStreamingMockResponse(503, "eonet down");
      }
      return makeStreamingMockResponse(
        200,
        JSON.stringify({
          features: [
            {
              id: "eq1",
              properties: { title: "M 5.0 Test", mag: 5.0, time: Date.UTC(2026, 11, 4, 1, 0, 0) },
              geometry: { coordinates: [150.0, -33.0, 10] },
            },
          ],
        }),
      );
    },
  });
  const partialEarth = await partialEarthHandlers["earth-events"](new URL("http://127.0.0.1/api/globe/earth-events"));
  assert.equal(partialEarth.mode, "degraded");
  assert.equal(partialEarth.staleReason, "nasa_eonet_unavailable");
  assert.equal(partialEarth.items.length, 1);

  // 4. Negative & NaN nowFn() + fractional timeoutMs (0.5 -> clamped >= 1 ms) never crash or snap satellites to (0,0)
  const negNowHandlers = createLiveTelemetryHandlers({
    timeoutMs: 0.5,
    now: () => -120_000,
    fetchImpl: async () => makeStreamingMockResponse(503, "offline"),
  });
  const negSats = await negNowHandlers.satellites(new URL("http://127.0.0.1/api/globe/satellites"));
  assert.equal(negSats.mode, "reference");
  assert.ok(negSats.items.length >= 4);
  for (const item of negSats.items as { lat: number; lon: number; track: readonly { lat: number; lon: number }[] }[]) {
    assert.ok(item.track.some((pt) => pt.lat === item.lat && pt.lon === item.lon));
  }

  const nanNowHandlers = createLiveTelemetryHandlers({
    now: () => Number.NaN,
    fetchImpl: async () => makeStreamingMockResponse(503, "offline"),
  });
  const nanSats = await nanNowHandlers.satellites(new URL("http://127.0.0.1/api/globe/satellites"));
  assert.equal(nanSats.mode, "reference");
  assert.match(nanSats.fetchedAt, /^\d{4}-\d{2}-\d{2}T/);

  // 5. PGB-002: Hanging aviation upstreams abort within <= 2,000 ms even when default timeoutMs is 8,000 ms
  const hangingAviationHandlers = createLiveTelemetryHandlers({
    fetchImpl: async (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      }),
  });
  const tStart = Date.now();
  const hungFlights = await hangingAviationHandlers.flights(new URL("http://127.0.0.1/api/globe/flights?lat=-33.8&lon=151.2"));
  const elapsedMs = Date.now() - tStart;
  assert.equal(hungFlights.mode, "reference");
  assert.ok(elapsedMs < 2500, `Expected <= 2000ms aviation miss SLA (with jitter margin), took ${elapsedMs}ms`);

  // 6. PGB-002: Maritime slice wiring (binary frame decode) & spatial-db slice wiring (concurrent queryPublicSpatialTruth)
  const wiredHandlers = createLiveTelemetryHandlers({
    maritimeFramesProvider: async () => [
      new TextEncoder().encode(JSON.stringify({ mmsi: "503000111", lat: -33.85, lon: 151.22 })).buffer,
    ],
    spatialQueries: [
      async () => [{ id: "DB-STATION-1", name: "Live Spatial Node", lat: -27.47, lon: 153.02 }],
    ],
  });
  const liveMaritime = await wiredHandlers.maritime(new URL("http://127.0.0.1/api/globe/maritime"));
  assert.equal(liveMaritime.mode, "live");
  assert.equal(liveMaritime.items.length, 1);

  const liveSpatial = await wiredHandlers.spatial(new URL("http://127.0.0.1/api/globe/spatial?q=AU-NEM"));
  assert.equal(liveSpatial.mode, "live");
  assert.equal(liveSpatial.source, "pact-globe-spatial-db");
  assert.equal(liveSpatial.items.length, 1);
});

test("Solar feed: NOAA SWPC live, partial outage degradation, stale-grace preservation, cold reference fallback, and 2,500 ms timeout", async () => {
  const validateEnvelope = getCompiledPactSchema(
    "https://pact-spec.dev/schemas/globe/v1/telemetry-envelope.schema.json",
  );
  assert.ok(validateEnvelope);

  // 1. Unit checks for NOAA SWPC parsers (array-of-arrays + array-of-objects + flare/storm scales)
  assert.equal(classifyGeomagneticStormScale(3.0), "G0 (Quiet)");
  assert.equal(classifyGeomagneticStormScale(5.0), "G1 (Minor)");
  assert.equal(classifyGeomagneticStormScale(6.3), "G2 (Moderate)");
  assert.equal(classifyGeomagneticStormScale(7.0), "G3 (Strong)");
  assert.equal(classifyGeomagneticStormScale(8.0), "G4 (Severe)");
  assert.equal(classifyGeomagneticStormScale(9.0), "G5 (Extreme)");

  assert.deepEqual(classifyXrayFlare(4.2e-7), { xrayClass: "B4.2", rScale: "R0" });
  assert.deepEqual(classifyXrayFlare(1.8e-6), { xrayClass: "C1.8", rScale: "R0" });
  assert.deepEqual(classifyXrayFlare(2.5e-5), { xrayClass: "M2.5", rScale: "R1" });
  assert.deepEqual(classifyXrayFlare(1.5e-4), { xrayClass: "X1.5", rScale: "R3" });

  assert.equal(parseNoaaPlanetaryKp([{ time_tag: "2026-12-07T09:00:00Z", kp_index: 5.33 }])?.kpIndex, 5.33);
  assert.equal(parseNoaaSolarWindPlasma([{ time_tag: "2026-12-07T10:00:00Z", bulk_speed: 520.4, proton_density: 7.2 }])?.solarWindKms, 520.4);
  assert.equal(parseNoaaGoesXrays([{ time_tag: "2026-12-07T10:00:00Z", flux: 5.5e-5, energy: "0.1-0.8nm" }])?.rScale, "R2");

  // 2. Partial NOAA outage (xrays 503) -> degraded with partial reason + live 25 J2000 bodies
  let nowMs = Date.UTC(2026, 11, 7, 11, 0, 0);
  let failAll = false;
  const partialHandlers = createLiveTelemetryHandlers({
    now: () => nowMs,
    timeoutMs: 1_500,
    fetchImpl: async (input) => {
      if (failAll) {
        return makeStreamingMockResponse(503, "down");
      }
      const u = new URL(input);
      if (u.pathname.endsWith("noaa-planetary-k-index.json")) {
        return makeStreamingMockResponse(200, JSON.stringify([["time_tag", "Kp"], ["2026-12-07 09:00:00.000", "5.67"]]));
      }
      if (u.pathname.endsWith("propagated-solar-wind-1-hour.json")) {
        return makeStreamingMockResponse(200, JSON.stringify([["time_tag", "speed", "density"], ["2026-12-07T10:55:00Z", 540.5, 8.1]]));
      }
      return makeStreamingMockResponse(503, "xrays down");
    },
  });

  const partialRes = await partialHandlers.solar(new URL("http://127.0.0.1/api/globe/solar"));
  assert.equal(Boolean(validateEnvelope(partialRes)), true);
  assert.equal(partialRes.mode, "degraded");
  assert.equal(partialRes.source, "noaa-swpc-partial");
  assert.equal(partialRes.staleReason, "noaa_swpc_xrays_unavailable");
  assert.equal(partialRes.items.length, 27);
  assert.equal(partialRes.deepSkyTargets?.length, 4);
  const partialWeather = partialRes.items[0] as Record<string, unknown>;
  assert.equal(partialWeather["kpIndex"], 5.67);
  assert.equal(partialWeather["stormScale"], "G1 (Minor)");

  // 3. Stale-grace hit after 120s TTL expiry when all NOAA upstreams fail
  const originalFetchedAt = partialRes.fetchedAt;
  nowMs += 150_000;
  failAll = true;
  const staleRes = await partialHandlers.solar(new URL("http://127.0.0.1/api/globe/solar"));
  assert.equal(Boolean(validateEnvelope(staleRes)), true);
  assert.equal(staleRes.mode, "degraded");
  assert.equal(staleRes.fetchedAt, originalFetchedAt);
  assert.equal(staleRes.items.length, 27);
  assert.equal(staleRes.deepSkyTargets?.length, 4);

  // 4. Cold total outage (no cache) -> reference mode with quiet-sun fallback + 26 live J2000 bodies
  const coldFailHandlers = createLiveTelemetryHandlers({
    now: () => nowMs,
    timeoutMs: 1_000,
    fetchImpl: async () => makeStreamingMockResponse(503, "all noaa down"),
  });
  const refRes = await coldFailHandlers.solar(new URL("http://127.0.0.1/api/globe/solar"));
  assert.equal(Boolean(validateEnvelope(refRes)), true);
  assert.equal(refRes.mode, "reference");
  assert.equal(refRes.source, "pact-globe-solar-reference");
  assert.equal(refRes.items.length, 27);
  assert.equal(refRes.deepSkyTargets?.length, 4);
  const refWeather = refRes.items[0] as Record<string, unknown>;
  assert.equal(refWeather["kind"], "space-weather");
  assert.equal(refWeather["mode"], "reference");

  // 5. Hanging NOAA SWPC endpoints respect <= 2,500 ms timeout bound even when default timeoutMs is 8,000 ms
  const hangingSolarHandlers = createLiveTelemetryHandlers({
    fetchImpl: async (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      }),
  });
  const t0 = Date.now();
  const hungSolar = await hangingSolarHandlers.solar(new URL("http://127.0.0.1/api/globe/solar"));
  const elapsed = Date.now() - t0;
  assert.equal(hungSolar.mode, "reference");
  assert.equal(hungSolar.items.length, 27);
  assert.equal(hungSolar.deepSkyTargets?.length, 4);
  assert.ok(elapsed < 3_200, `Expected <= 2500ms solar weather timeout (with jitter margin), took ${elapsed}ms`);
});

function buildSyntheticGtfsRtPayload(): Uint8Array {
  const varint = (v: number): number[] => {
    let n = v;
    const out: number[] = [];
    do {
      let b = n & 0x7f;
      n >>>= 7;
      if (n > 0) b |= 0x80;
      out.push(b);
    } while (n > 0);
    return out;
  };
  const fieldBytes = (f: number, bytes: readonly number[]): number[] => [
    ...varint((f << 3) | 2),
    ...varint(bytes.length),
    ...bytes,
  ];
  const fieldStr = (f: number, s: string): number[] => fieldBytes(f, [...new TextEncoder().encode(s)]);
  const fieldF32 = (f: number, val: number): number[] => {
    const ab = new ArrayBuffer(4);
    new DataView(ab).setFloat32(0, val, true);
    return [...varint((f << 3) | 5), ...new Uint8Array(ab)];
  };
  const entity = (id: string, route: string, label: string, lat: number, lon: number): number[] =>
    fieldBytes(2, [
      ...fieldStr(1, id),
      ...fieldBytes(4, [
        ...fieldBytes(1, fieldStr(5, route)),
        ...fieldBytes(2, [...fieldF32(1, lat), ...fieldF32(2, lon)]),
        ...fieldBytes(8, [...fieldStr(1, id), ...fieldStr(2, label)]),
      ]),
    ]);

  return new Uint8Array([
    ...entity("rail-bris", "BNFG-5", "1E49", -27.465, 153.026),
    ...entity("ferry-bris", "F1-18", "Neville Bonner", -27.472, 153.029),
    ...entity("tram-gc", "L1-32", "1", -28.002, 153.428),
    ...entity("bus-bris", "411-4", "1001", -27.492, 152.994),
  ]);
}

test("QLD live telemetry handlers: TransLink GTFS-RT, DESI Air Quality, QFD/BOM Emergencies, Spatial QLD SDAs/PDAs, combined /api/globe/qld summary, bbox filtering, stale-grace, and 2,500 ms transit timeout", async () => {
  let nowMs = Date.UTC(2026, 11, 11, 7, 0, 0);
  const initialIso = new Date(nowMs).toISOString();
  let failUpstreams = false;
  let failBomOnly = false;
  const gtfsBytes = buildSyntheticGtfsRtPayload();

  const nemCsv = [
    "I,DISPATCH,PRICE,2,SETTLEMENTDATE,RUNNO,REGIONID,DISPATCHINTERVAL,INTERVENTION,RRP",
    "D,DISPATCH,PRICE,2,2026/12/11 07:00:00,1,QLD1,1,0,62.60",
    "I,DISPATCH,REGIONSUM,5,SETTLEMENTDATE,RUNNO,REGIONID,DISPATCHINTERVAL,INTERVENTION,TOTALDEMAND",
    "D,DISPATCH,REGIONSUM,5,2026/12/11 07:00:00,1,QLD1,1,0,6523.7",
    "I,DISPATCH,INTERCONNECTORRES,4,SETTLEMENTDATE,RUNNO,INTERCONNECTORID,DISPATCHINTERVAL,INTERVENTION,MWFLOW",
    "D,DISPATCH,INTERCONNECTORRES,4,2026/12/11 07:00:00,1,NSW1-QLD1,1,0,364.9",
    "D,DISPATCH,INTERCONNECTORRES,4,2026/12/11 07:00:00,1,N-Q-MNSP1,1,0,25.9",
  ].join("\n");
  const nemZip = buildStoredPkzip("PUBLIC_DISPATCHIS_202612110700_0000000552135700.CSV", nemCsv);

  const desiXml = `<?xml version="1.0"?><airdata><category name="Air Quality"><region name="South East Queensland"><station name="South Brisbane" information="https://apps.des.qld.gov.au/air-quality/stations/?station=sbr" longitude="153.0321" latitude="-27.4848" measurementhour="7" measurementdate="2026-12-11"><measurement name="Particle PM2.5" index="22" rating="1" rating_name="Very Good">5.5</measurement></station></region></category></airdata>`;
  const qfdXml = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom" xmlns:georss="http://www.georss.org/georss"><entry><id>QFD1</id><title>Advice - GLADSTONE</title><category term="Advice"/><updated>2026-12-11T06:45:00+10:00</updated><georss:point>-23.84 151.25</georss:point><content>Smoke in area.</content></entry></feed>`;
  const bomXml = `<?xml version="1.0"?><rss version="2.0"><channel><item><title>Initial Minor Flood Warning for the Lower Condamine River</title><link>http://reg.bom.gov.au/qld/warnings/flood/lower-condamine.shtml</link><pubDate>Fri, 11 Dec 2026 06:00:00 GMT</pubDate></item></channel></rss>`;
  const sdaGeoJson = JSON.stringify({
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: { objectid: 1, sda_name: "Gladstone State Development Area", gazdate: 1219968000000, sdaareaha: 28000 },
        geometry: { type: "Polygon", coordinates: [[[151.1, -23.95], [151.3, -23.95], [151.3, -23.75], [151.1, -23.75], [151.1, -23.95]]] },
      },
    ],
  });
  const pdaGeoJson = JSON.stringify({
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: { objectid: 2, pda_name: "Bowen Hills", gazetted_date: 1206662400000, pda_status: "Declared", lga_name: "Brisbane" },
        geometry: { type: "Polygon", coordinates: [[[153.03, -27.45], [153.05, -27.45], [153.05, -27.43], [153.03, -27.43], [153.03, -27.45]]] },
      },
    ],
  });

  const handlers = createLiveTelemetryHandlers({
    now: () => nowMs,
    timeoutMs: 2_000,
    fetchImpl: async (input) => {
      if (failUpstreams) {
        return makeStreamingMockResponse(503, "outage");
      }
      const u = new URL(input);
      if (u.hostname === "gtfsrt.api.translink.com.au") {
        return makeStreamingMockResponse(200, gtfsBytes);
      }
      if (u.hostname === "apps.des.qld.gov.au") {
        return makeStreamingMockResponse(200, desiXml);
      }
      if (u.hostname === "publiccontent-gis-psba-qld-gov-au.s3.amazonaws.com") {
        return makeStreamingMockResponse(200, qfdXml);
      }
      if (u.hostname === "reg.bom.gov.au") {
        if (failBomOnly) {
          return makeStreamingMockResponse(503, "bom down");
        }
        return makeStreamingMockResponse(200, bomXml);
      }
      if (u.hostname === "spatial-gis.information.qld.gov.au") {
        if (u.pathname.includes("StateDevelopmentAreas")) {
          return makeStreamingMockResponse(200, sdaGeoJson);
        }
        if (u.pathname.includes("PriorityDevelopmentAreas")) {
          return makeStreamingMockResponse(200, pdaGeoJson);
        }
      }
      if (u.hostname === "nemweb.com.au" && u.pathname.endsWith("/DispatchIS_Reports/")) {
        return makeStreamingMockResponse(200, '<a href="PUBLIC_DISPATCHIS_202612110700_0000000552135700.zip">new</a>');
      }
      if (u.hostname === "nemweb.com.au" && u.pathname.endsWith(".zip")) {
        return makeStreamingMockResponse(200, nemZip);
      }
      return makeStreamingMockResponse(404, "not found");
    },
  });

  const server = createGlobeServer({ securityConfig: STAGE4_CSP_TEST_CONFIG, telemetryHandlers: handlers });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    // 1. Live /api/globe/qld/transit (full + bbox filtered)
    const transitFull = (await (await fetch(`${base}/api/globe/qld/transit`)).json()) as {
      mode: string;
      source: string;
      totalLiveVehicles: number;
      byMode: { rail: number; ferry: number; tram: number; bus: number };
      items: readonly { mode: string }[];
    };
    assert.equal(transitFull.mode, "live");
    assert.equal(transitFull.source, "translink-seq-gtfsrt");
    assert.equal(transitFull.totalLiveVehicles, 4);
    assert.deepEqual(transitFull.byMode, { rail: 1, ferry: 1, tram: 1, bus: 1 });
    assert.equal(transitFull.items.length, 4);

    const transitGc = (await (await fetch(`${base}/api/globe/qld/transit?bbox=153.3,-28.1,153.5,-27.9`)).json()) as {
      totalLiveVehicles: number;
      bbox: number[];
      items: readonly { id: string }[];
    };
    assert.equal(transitGc.totalLiveVehicles, 1);
    assert.deepEqual(transitGc.bbox, [153.3, -28.1, 153.5, -27.9]);
    assert.equal(transitGc.items[0]?.id, "qld-transit:tram-gc");

    // 2. Live /api/globe/qld/air-quality
    const airRes = (await (await fetch(`${base}/api/globe/qld/air-quality`)).json()) as {
      mode: string;
      items: readonly { id: string; pm25: number }[];
    };
    assert.equal(airRes.mode, "live");
    assert.equal(airRes.items.length, 1);
    assert.equal(airRes.items[0]?.pm25, 5.5);

    // 3. Live /api/globe/qld/emergencies
    const emergRes = (await (await fetch(`${base}/api/globe/qld/emergencies`)).json()) as {
      mode: string;
      incidentCount: number;
      warningCount: number;
      items: readonly { qldCategory: string }[];
    };
    assert.equal(emergRes.mode, "live");
    assert.equal(emergRes.incidentCount, 1);
    assert.equal(emergRes.warningCount, 1);
    assert.equal(emergRes.items.length, 2);

    // 4. Live /api/globe/qld/planning (all + bbox filtered for Gladstone + type=pda)
    const planAll = (await (await fetch(`${base}/api/globe/qld/planning`)).json()) as {
      mode: string;
      sdaCount: number;
      pdaCount: number;
      items: readonly { id: string; geometry: { type: string } }[];
    };
    assert.equal(planAll.mode, "live");
    assert.equal(planAll.sdaCount, 1);
    assert.equal(planAll.pdaCount, 1);
    assert.equal(planAll.items.length, 2);

    const planGladstone = (await (await fetch(`${base}/api/globe/qld/planning?bbox=151.0,-24.0,151.5,-23.5`)).json()) as {
      sdaCount: number;
      pdaCount: number;
      items: readonly { id: string }[];
    };
    assert.equal(planGladstone.sdaCount, 1);
    assert.equal(planGladstone.pdaCount, 0);
    assert.equal(planGladstone.items[0]?.id, "qld-sda:1");

    const planPda = (await (await fetch(`${base}/api/globe/qld/planning?type=pda`)).json()) as {
      sdaCount: number;
      pdaCount: number;
      items: readonly { id: string }[];
    };
    assert.equal(planPda.sdaCount, 0);
    assert.equal(planPda.pdaCount, 1);
    assert.equal(planPda.items[0]?.id, "qld-pda:2");

    // 5. Combined /api/globe/qld summary reusing all single-flight caches + QLD1 energy
    const qldSum = (await (await fetch(`${base}/api/globe/qld`)).json()) as {
      mode: string;
      summary: {
        qld1DemandMw: number;
        qld1PriceAudMwh: number;
        qniFlowMw: number;
        terranoraFlowMw: number;
        transitVehiclesLive: number;
        airStationsLive: number;
        activeIncidents: number;
        activeWarnings: number;
        planningZonesCount: number;
      };
      items: readonly { qldCategory: string }[];
    };
    assert.equal(qldSum.mode, "live");
    assert.equal(qldSum.summary.qld1DemandMw, 6523.7);
    assert.equal(qldSum.summary.qld1PriceAudMwh, 62.6);
    assert.equal(qldSum.summary.qniFlowMw, 364.9);
    assert.equal(qldSum.summary.terranoraFlowMw, 25.9);
    assert.equal(qldSum.summary.transitVehiclesLive, 4);
    assert.equal(qldSum.summary.airStationsLive, 1);
    assert.equal(qldSum.summary.activeIncidents, 1);
    assert.equal(qldSum.summary.activeWarnings, 1);
    assert.equal(qldSum.summary.planningZonesCount, 2);
    const categories = new Set(qldSum.items.map((i) => i.qldCategory));
    for (const cat of ["energy", "transit", "air-quality", "emergency", "warning", "planning"]) {
      assert.equal(categories.has(cat), true, `Combined /api/globe/qld missing category ${cat}`);
    }

    // 6. Stale-grace preservation on /api/globe/qld/transit after 15s TTL expires during upstream outage
    nowMs += 20_000;
    failUpstreams = true;
    const staleTransit = (await (await fetch(`${base}/api/globe/qld/transit`)).json()) as {
      mode: string;
      fetchedAt: string;
      staleReason: string | null;
      totalLiveVehicles: number;
    };
    assert.equal(staleTransit.mode, "degraded");
    assert.equal(staleTransit.fetchedAt, initialIso);
    assert.ok(staleTransit.staleReason);
    assert.equal(staleTransit.totalLiveVehicles, 4);

    // 7. Partial outage on emergencies (BOM down, QFD up) after 120s TTL expires -> degraded with QFD live
    failUpstreams = false;
    failBomOnly = true;
    nowMs += 130_000;
    const partialEmerg = (await (await fetch(`${base}/api/globe/qld/emergencies`)).json()) as {
      mode: string;
      staleReason: string | null;
      incidentCount: number;
      warningCount: number;
    };
    assert.equal(partialEmerg.mode, "degraded");
    assert.equal(partialEmerg.staleReason, "bom_qld_unavailable");
    assert.equal(partialEmerg.incidentCount, 1);
    assert.equal(partialEmerg.warningCount, 0);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }

  // 8. Hanging TransLink upstream respects <= 2,500 ms timeout bound even when default timeoutMs is 8,000 ms
  const hangingTransitHandlers = createLiveTelemetryHandlers({
    fetchImpl: async (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      }),
  });
  const t0 = Date.now();
  const hungTransit = await hangingTransitHandlers["qld/transit"](new URL("http://127.0.0.1/api/globe/qld/transit"));
  const elapsed = Date.now() - t0;
  assert.equal(hungTransit.mode, "reference");
  assert.equal(hungTransit.staleReason, "translink_seq_unavailable");
  assert.ok(elapsed < 3_200, `Expected <= 2500ms QLD transit timeout (with jitter margin), took ${elapsed}ms`);

  // 9. Regression: ArcGIS HTTP 200 {"error": ...} or empty features must NOT poison the 1-hour planning cache as live
  const arcgisErrHandlers = createLiveTelemetryHandlers({
    fetchImpl: async (input) => {
      const u = new URL(input);
      if (u.pathname.includes("StateDevelopmentAreas")) {
        return makeStreamingMockResponse(200, JSON.stringify({ error: { code: 499, message: "Token Required" } }));
      }
      return makeStreamingMockResponse(200, pdaGeoJson);
    },
  });
  const partialPlan = await arcgisErrHandlers["qld/planning"](new URL("http://127.0.0.1/api/globe/qld/planning"));
  assert.equal(partialPlan.mode, "degraded");
  assert.equal(partialPlan.staleReason, "spatial_qld_sda_unavailable");
  assert.equal(partialPlan.sdaCount, 0);
  assert.equal(partialPlan.pdaCount, 1);

  const bothArcgisErrHandlers = createLiveTelemetryHandlers({
    fetchImpl: async () =>
      makeStreamingMockResponse(200, JSON.stringify({ error: { code: 500, message: "Upstream ArcGIS error" } })),
  });
  const refPlan = await bothArcgisErrHandlers["qld/planning"](new URL("http://127.0.0.1/api/globe/qld/planning"));
  assert.equal(refPlan.mode, "reference");
  assert.equal(refPlan.staleReason, "spatial_qld_unavailable");
  assert.equal(refPlan.items.length, 0);
});

test("Satellites live SGP4 cache (per-request motion, TLE-API fallback, stale-grace) and same-origin radar tile proxy", async () => {
  let nowMs = Date.UTC(2026, 11, 11, 4, 0, 0);
  let failUpstreams = false;
  let tleFetchCount = 0;
  let tileFetchCount = 0;
  const fakePng = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVQI12NgAAIAAAUAAeImBZsAAAAASUVORK5CYII=",
    "base64",
  );

  const handlers = createLiveTelemetryHandlers({
    now: () => nowMs,
    timeoutMs: 1_500,
    fetchImpl: async (input) => {
      const u = new URL(input);
      if (failUpstreams) {
        return makeStreamingMockResponse(503, "outage");
      }
      if (u.hostname === "celestrak.org") {
        return makeStreamingMockResponse(503, "celestrak rate limited");
      }
      if (u.hostname === "tle.ivanstanojevic.me") {
        tleFetchCount += 1;
        return makeStreamingMockResponse(
          200,
          JSON.stringify({
            member: [
              {
                name: "ISS [Segment 60]",
                line1: "1 25544U 98067A   26343.84114907  .00007229  00000+0  13536-3 0  9995",
                line2: "2 25544  51.6316 174.1221 0004621  85.1204 275.0211 15.49761234485123",
              },
            ],
          }),
        );
      }
      if (u.hostname === "tilecache.rainviewer.com") {
        tileFetchCount += 1;
        return makeStreamingMockResponse(200, fakePng);
      }
      return makeStreamingMockResponse(404, "not found");
    },
  });

  // 1. TLE-API live fallback when CelesTrak is 503
  const sat1 = await handlers.satellites(new URL("http://127.0.0.1/api/globe/satellites"));
  assert.equal(sat1.mode, "live");
  assert.equal(sat1.source, "tle-api-gp");
  assert.equal(sat1.items.length, 1);
  const iss1 = sat1.items[0] as { lat: number; lon: number; name: string };
  assert.equal(iss1.name, "ISS (ZARYA)");
  const initialFetchCount = tleFetchCount;

  // 2. 10 seconds later: cache hit (zero new upstream fetch) BUT live SGP4 position advances!
  nowMs += 10_000;
  const sat2 = await handlers.satellites(new URL("http://127.0.0.1/api/globe/satellites"));
  assert.equal(tleFetchCount, initialFetchCount, "30-min TLE cache must avoid refetching within TTL");
  const iss2 = sat2.items[0] as { lat: number; lon: number };
  assert.ok(iss2.lat !== iss1.lat || iss2.lon !== iss1.lon, "Per-request SGP4 propagation must advance position every second");

  // 3. Past 30-min TTL during total outage -> serves stale-grace degraded with live propagation
  nowMs += 31 * 60_000;
  failUpstreams = true;
  const sat3 = await handlers.satellites(new URL("http://127.0.0.1/api/globe/satellites"));
  assert.equal(sat3.mode, "degraded");
  assert.equal(sat3.items.length, 1);

  // 4. Same-origin RainViewer radar tile proxy via HTTP server (0 new CSP origins!)
  failUpstreams = false;
  const server = createGlobeServer({ securityConfig: STAGE4_CSP_TEST_CONFIG, telemetryHandlers: handlers });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    const okTile = await fetch(`${base}/api/globe/weather/tile/2/3/2.png?path=%2Fv2%2Fradar%2F1764820800`);
    assert.equal(okTile.status, 200);
    assert.equal(okTile.headers.get("content-type"), "image/png");
    assert.equal(okTile.headers.get("access-control-allow-origin"), "*");
    const buf = Buffer.from(await okTile.arrayBuffer());
    assert.equal(buf[0], 0x89);
    assert.equal(buf[1], 0x50);
    assert.equal(tileFetchCount, 1);

    // Second request served from radar tile cache
    const cachedTile = await fetch(`${base}/api/globe/weather/tile/2/3/2.png?path=%2Fv2%2Fradar%2F1764820800`);
    assert.equal(cachedTile.status, 200);
    assert.equal(tileFetchCount, 1);

    // Invalid path / out-of-range tile coords rejected with 400; POST rejected with 405
    assert.equal((await fetch(`${base}/api/globe/weather/tile/2/99/2.png?path=%2Fv2%2Fradar%2F123`)).status, 400);
    assert.equal((await fetch(`${base}/api/globe/weather/tile/2/1/1.png?path=%2Fetc%2Fpasswd`)).status, 400);
    assert.equal((await fetch(`${base}/api/globe/weather/tile/2/1/1.png?path=%2Fv2%2Fradar%2F123`, { method: "POST" })).status, 405);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
});

test("Public-truth subsurface & site HTTP endpoints: live DEM tiles/profile, Esri imagery metadata, GA geology/aquifers, and AU energy+NEM", async () => {
  const nowMs = Date.UTC(2026, 11, 14, 10, 0, 0);
  let demFetchCount = 0;
  let esriFetchCount = 0;
  let failDem = false;
  let omitCaptureDate = false;
  const liveTile312m = encodeConstantTerrariumPng(16, 16, 312.5);

  const nemCsv = [
    "I,DISPATCH,PRICE,2,SETTLEMENTDATE,RUNNO,REGIONID,DISPATCHINTERVAL,INTERVENTION,RRP",
    "D,DISPATCH,PRICE,2,2026/12/14 10:00:00,1,NSW1,1,0,91.20",
    "D,DISPATCH,PRICE,2,2026/12/14 10:00:00,1,QLD1,1,0,68.40",
    "D,DISPATCH,PRICE,2,2026/12/14 10:00:00,1,VIC1,1,0,52.10",
    "D,DISPATCH,PRICE,2,2026/12/14 10:00:00,1,SA1,1,0,74.80",
    "D,DISPATCH,PRICE,2,2026/12/14 10:00:00,1,TAS1,1,0,46.00",
    "I,DISPATCH,REGIONSUM,5,SETTLEMENTDATE,RUNNO,REGIONID,DISPATCHINTERVAL,INTERVENTION,TOTALDEMAND",
    "D,DISPATCH,REGIONSUM,5,2026/12/14 10:00:00,1,NSW1,1,0,8100.5",
    "D,DISPATCH,REGIONSUM,5,2026/12/14 10:00:00,1,QLD1,1,0,6412.3",
    "D,DISPATCH,REGIONSUM,5,2026/12/14 10:00:00,1,VIC1,1,0,5020.0",
    "D,DISPATCH,REGIONSUM,5,2026/12/14 10:00:00,1,SA1,1,0,1390.2",
    "D,DISPATCH,REGIONSUM,5,2026/12/14 10:00:00,1,TAS1,1,0,1080.4",
    "I,DISPATCH,INTERCONNECTORRES,4,SETTLEMENTDATE,RUNNO,INTERCONNECTORID,DISPATCHINTERVAL,INTERVENTION,MWFLOW",
    "D,DISPATCH,INTERCONNECTORRES,4,2026/12/14 10:00:00,1,NSW1-QLD1,1,0,415.2",
  ].join("\n");
  const nemZip = buildStoredPkzip("PUBLIC_DISPATCHIS_202612141000_0000000552139999.CSV", nemCsv);

  const gaGeolGeoJson = JSON.stringify({
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: { PROVINCE_NAME: "Surat Basin", AGE: "Early Jurassic - Early Cretaceous" },
        geometry: {
          type: "Polygon",
          coordinates: [[[147.2, -25.1], [151.7, -25.3], [151.2, -29.4], [147.0, -28.0], [147.2, -25.1]]],
        },
      },
    ],
  });
  const gaAquiferGeoJson = JSON.stringify({
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: { AQUIFER_NAME: "Cadna-owie–Hooray Aquifer" },
        geometry: {
          type: "Polygon",
          coordinates: [[[138.0, -21.5], [149.8, -22.0], [148.5, -30.0], [137.0, -26.0], [138.0, -21.5]]],
        },
      },
    ],
  });

  const handlers = createLiveTelemetryHandlers({
    now: () => nowMs,
    timeoutMs: 2_000,
    fetchImpl: async (input) => {
      const u = new URL(input);
      if (u.hostname === "s3.amazonaws.com" && u.pathname.startsWith("/elevation-tiles-prod/terrarium/")) {
        demFetchCount += 1;
        if (failDem) {
          return makeStreamingMockResponse(503, "s3 outage");
        }
        return makeStreamingMockResponse(200, liveTile312m);
      }
      if (u.hostname === "server.arcgisonline.com" && u.pathname.includes("World_Imagery")) {
        esriFetchCount += 1;
        if (omitCaptureDate) {
          return makeStreamingMockResponse(
            200,
            JSON.stringify({
              features: [{ attributes: { SRC_RES: 0.3, NICE_NAME: "World Imagery", MAX_MAP_LEVEL: 18 } }],
            }),
          );
        }
        return makeStreamingMockResponse(
          200,
          JSON.stringify({
            features: [
              {
                attributes: {
                  SRC_DATE2: 20250912,
                  SRC_RES: 0.15,
                  NICE_NAME: "Maxar Vivid 15cm",
                  MAX_MAP_LEVEL: 19,
                },
              },
            ],
          }),
        );
      }
      if (u.hostname === "services.ga.gov.au") {
        if (u.pathname.includes("GA_Geological_Provinces")) {
          return makeStreamingMockResponse(200, gaGeolGeoJson);
        }
        if (u.pathname.includes("GAB_Hydrogeology")) {
          return makeStreamingMockResponse(200, gaAquiferGeoJson);
        }
      }
      if (u.hostname === "nemweb.com.au" && u.pathname.endsWith("/DispatchIS_Reports/")) {
        return makeStreamingMockResponse(200, '<a href="PUBLIC_DISPATCHIS_202612141000_0000000552139999.zip">latest</a>');
      }
      if (u.hostname === "nemweb.com.au" && u.pathname.endsWith(".zip")) {
        return makeStreamingMockResponse(200, nemZip);
      }
      return makeStreamingMockResponse(404, "not found");
    },
  });

  const server = createGlobeServer({ securityConfig: STAGE4_CSP_TEST_CONFIG, telemetryHandlers: handlers });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    // 1. Live DEM tile + single-flight LRU cache + fallback on upstream outage
    const tile1 = await fetch(`${base}/api/globe/dem/10/947/593.png`);
    assert.equal(tile1.status, 200);
    assert.equal(tile1.headers.get("content-type"), "image/png");
    assert.equal(tile1.headers.get("cache-control"), "public, max-age=86400");
    assert.equal(tile1.headers.get("x-pact-feed-mode"), "live");
    assert.equal(tile1.headers.get("access-control-allow-origin"), "*");
    const tile1Dec = decodePngToRgb(new Uint8Array(await tile1.arrayBuffer()));
    assert.ok(Math.abs(decodeTerrariumElevationM(tile1Dec.rgb[0]!, tile1Dec.rgb[1]!, tile1Dec.rgb[2]!) - 312.5) < 0.02);
    assert.equal(demFetchCount, 1);

    // Cached second hit
    const tile2 = await fetch(`${base}/api/globe/dem/10/947/593.png`);
    assert.equal(tile2.status, 200);
    assert.equal(tile2.headers.get("x-pact-feed-mode"), "live");
    assert.equal(demFetchCount, 1);

    // Upstream failure -> deterministic 256x256 sea-level Terrarium PNG with X-Pact-Feed-Mode: fallback
    failDem = true;
    const tileFail = await fetch(`${base}/api/globe/dem/10/948/593.png`);
    assert.equal(tileFail.status, 200);
    assert.equal(tileFail.headers.get("x-pact-feed-mode"), "fallback");
    const seaDec = decodePngToRgb(new Uint8Array(await tileFail.arrayBuffer()));
    assert.equal(seaDec.width, 256);
    assert.equal(seaDec.height, 256);
    assert.equal(decodeTerrariumElevationM(seaDec.rgb[0]!, seaDec.rgb[1]!, seaDec.rgb[2]!), 0);
    failDem = false;

    // 2. Live DEM profile via GET and POST
    const profGet = await fetch(`${base}/api/globe/dem/profile?points=152.9,-27.5;153.1,-27.4&samples=16&zoom=10`);
    assert.equal(profGet.status, 200);
    const profGetJson = (await profGet.json()) as {
      mode: string;
      samples: readonly { elevationM: number }[];
      summary: { sampleCount: number; zoomUsed: number; minElevM: number; maxElevM: number; totalDistanceM: number };
      attribution: string;
    };
    assert.equal(profGetJson.mode, "live");
    assert.equal(profGetJson.samples.length, 16);
    assert.equal(profGetJson.summary.sampleCount, 16);
    assert.equal(profGetJson.summary.zoomUsed, 10);
    assert.equal(profGetJson.summary.minElevM, 312.5);
    assert.equal(profGetJson.summary.maxElevM, 312.5);
    assert.ok(profGetJson.summary.totalDistanceM > 20_000);

    const profPost = await fetch(`${base}/api/globe/dem/profile`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ points: [[152.9, -27.5], [153.1, -27.4]], samples: 8, zoom: 10 }),
    });
    assert.equal(profPost.status, 200);
    const profPostJson = (await profPost.json()) as { mode: string; samples: readonly { elevationM: number }[] };
    assert.equal(profPostJson.mode, "live");
    assert.equal(profPostJson.samples.length, 8);

    // 3. Live Imagery metadata + cache + honest null captureDate when upstream omits SRC_DATE2
    const meta1 = await fetch(`${base}/api/globe/imagery/metadata?lat=-27.47&lon=153.02`);
    assert.equal(meta1.status, 200);
    const meta1Json = (await meta1.json()) as {
      mode: string;
      captureDate: string | null;
      resolutionM: number;
      maxZoom: number;
      verified: boolean;
      provider: string;
    };
    assert.equal(meta1Json.mode, "live");
    assert.equal(meta1Json.captureDate, "2025-09-12");
    assert.equal(meta1Json.resolutionM, 0.15);
    assert.equal(meta1Json.maxZoom, 19);
    assert.equal(meta1Json.verified, true);
    assert.equal(esriFetchCount, 1);

    // Same cell cached
    const meta1Cached = await fetch(`${base}/api/globe/imagery/metadata?lat=-27.4701&lon=153.0201`);
    assert.equal(meta1Cached.status, 200);
    assert.equal(esriFetchCount, 1);

    // Different cell with omitted SRC_DATE2 -> never fabricates captureDate!
    omitCaptureDate = true;
    const metaUndated = await fetch(`${base}/api/globe/imagery/metadata?lat=-33.86&lon=151.21`);
    assert.equal(metaUndated.status, 200);
    const metaUndatedJson = (await metaUndated.json()) as {
      mode: string;
      captureDate: string | null;
      verified: boolean;
    };
    assert.equal(metaUndatedJson.mode, "live");
    assert.equal(metaUndatedJson.captureDate, null);
    assert.equal(metaUndatedJson.verified, false);

    // 4. Live GA Geology (GeoJSON + format=mesh) & Aquifers (GAB + format=mesh)
    const geolRes = await fetch(`${base}/api/globe/au/geology?state=QLD`);
    assert.equal(geolRes.status, 200);
    const geolJson = (await geolRes.json()) as { mode: string; type: string; features: readonly { properties: { topElevM: number } }[] };
    assert.equal(geolJson.mode, "live");
    assert.equal(geolJson.type, "FeatureCollection");
    assert.ok(geolJson.features.length >= 4);
    assert.ok(geolJson.features.every((f) => f.properties.topElevM < 0));

    const geolMeshRes = await fetch(`${base}/api/globe/au/geology?basin=surat&format=mesh`);
    assert.equal(geolMeshRes.status, 200);
    const geolMeshJson = (await geolMeshRes.json()) as {
      mode: string;
      format: string;
      meshes: readonly { id: string; vertices: readonly [number, number, number][]; indices: readonly number[] }[];
    };
    assert.equal(geolMeshJson.mode, "live");
    assert.equal(geolMeshJson.format, "mesh");
    assert.equal(geolMeshJson.meshes.length, 1);
    assert.ok(geolMeshJson.meshes[0]!.vertices.every((v) => v[2] < 0));

    const aqMeshRes = await fetch(`${base}/api/globe/au/aquifers?basin=GAB&format=mesh`);
    assert.equal(aqMeshRes.status, 200);
    const aqMeshJson = (await aqMeshRes.json()) as {
      mode: string;
      format: string;
      meshes: readonly { id: string; vertices: readonly [number, number, number][]; indices: readonly number[] }[];
    };
    assert.equal(aqMeshJson.mode, "live");
    assert.equal(aqMeshJson.format, "mesh");
    assert.equal(aqMeshJson.meshes.length, 4);
    assert.ok(aqMeshJson.meshes.every((m) => m.vertices.every((v) => v[2] < 0)));

    // 5. Live AU Energy combining AEMO NEM telemetry + GA infrastructure
    const energyRes = await fetch(`${base}/api/globe/au/energy?region=QLD1`);
    assert.equal(energyRes.status, 200);
    const energyJson = (await energyRes.json()) as {
      mode: string;
      nem: { mode: string; regions: readonly { id: string; rrp: number; demandMw: number }[]; interconnectors: readonly { id: string; mwFlow: number }[] };
      transmissionLines: readonly { id: string }[];
      pipelines: readonly { code: string }[];
      facilities: readonly { id: string }[];
      summary: { nemRegionsCount: number; totalNemDemandMw: number };
    };
    assert.equal(energyJson.mode, "live");
    assert.equal(energyJson.nem.mode, "live");
    assert.equal(energyJson.nem.regions.length, 1);
    assert.equal(energyJson.nem.regions[0]?.id, "QLD1");
    assert.equal(energyJson.nem.regions[0]?.rrp, 68.4);
    assert.equal(energyJson.nem.regions[0]?.demandMw, 6412.3);
    assert.equal(energyJson.nem.interconnectors[0]?.id, "NSW1-QLD1");
    assert.ok(energyJson.transmissionLines.length >= 3);
    assert.ok(energyJson.pipelines.some((p) => p.code === "QGP"));
    assert.ok(energyJson.facilities.length >= 4);
    assert.equal(energyJson.summary.totalNemDemandMw, 6412.3);

    // 6. Esri MapServer/0/query HTTP 200 {"error":...} falls through to MapServer/identify with real alias keys
    let queryCalls = 0;
    let identifyCalls = 0;
    const identifyFallbackHandlers = createLiveTelemetryHandlers({
      now: () => nowMs,
      timeoutMs: 2_000,
      fetchImpl: async (input) => {
        const u = new URL(input);
        if (u.pathname.endsWith("/MapServer/0/query")) {
          queryCalls += 1;
          return makeStreamingMockResponse(
            200,
            JSON.stringify({ error: { code: 400, message: "Failed to execute query." } }),
          );
        }
        if (u.pathname.endsWith("/MapServer/identify")) {
          identifyCalls += 1;
          return makeStreamingMockResponse(
            200,
            JSON.stringify({
              results: [
                {
                  attributes: {
                    "DATE (YYYYMMDD)": "20251117",
                    "RESOLUTION (M)": "0.34",
                    SOURCE: "Maxar",
                    SOURCE_INFO: "Maxar Vivid",
                    MaxMapLevel: "19",
                  },
                },
              ],
            }),
          );
        }
        return makeStreamingMockResponse(404, "not found");
      },
    });
    const fallbackMeta = await identifyFallbackHandlers.imageryMetadata({ lat: -27.47, lon: 153.02 });
    assert.equal(queryCalls, 1);
    assert.equal(identifyCalls, 1);
    assert.equal(fallbackMeta.mode, "live");
    assert.equal(fallbackMeta.captureDate, "2025-11-17");
    assert.equal(fallbackMeta.resolutionM, 0.34);
    assert.equal(fallbackMeta.maxZoom, 19);
    assert.equal(fallbackMeta.verified, true);
    assert.equal(fallbackMeta.source, "Maxar");
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
});

test("Same-origin NOAA GOES-19 SUVI solar imagery proxy: manifest single-flight cache, stale-grace, PNG LRU cache, and SSRF validation", async () => {
  let nowMs = Date.UTC(2026, 11, 14, 18, 10, 0);
  let manifestFetchCount = 0;
  let frameFetchCount = 0;
  let failUpstream = false;
  let serveCorruptFrame = false;

  const samplePng = encodeConstantTerrariumPng(8, 8, 120);
  const startMs = Date.UTC(2026, 11, 14, 12, 0, 0);
  const mockManifest: { readonly url: string }[] = [];
  for (let i = 0; i < 90; i += 1) {
    const s = new Date(startMs + i * 4 * 60_000);
    const e = new Date(startMs + (i + 1) * 4 * 60_000);
    const fmt = (d: Date): string =>
      `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}T${String(d.getUTCHours()).padStart(2, "0")}${String(d.getUTCMinutes()).padStart(2, "0")}${String(d.getUTCSeconds()).padStart(2, "0")}Z`;
    mockManifest.push({
      url: `/images/animations/suvi/primary/304/or_suvi-l2-ci304_g19_s${fmt(s)}_e${fmt(e)}_v1-0-2.png`,
    });
  }

  const handlers = createLiveTelemetryHandlers({
    now: () => nowMs,
    timeoutMs: 2_000,
    fetchImpl: async (input) => {
      if (failUpstream) {
        return makeStreamingMockResponse(503, "noaa down");
      }
      const u = new URL(input);
      if (u.hostname === "services.swpc.noaa.gov" && u.pathname === "/products/animations/suvi-primary-304.json") {
        manifestFetchCount += 1;
        return makeStreamingMockResponse(200, JSON.stringify(mockManifest));
      }
      if (u.hostname === "services.swpc.noaa.gov" && u.pathname.startsWith("/images/animations/suvi/primary/304/")) {
        frameFetchCount += 1;
        return makeStreamingMockResponse(200, serveCorruptFrame ? "not-a-png" : samplePng);
      }
      return makeStreamingMockResponse(404, "not found");
    },
  });

  const server = createGlobeServer({ securityConfig: STAGE4_CSP_TEST_CONFIG, telemetryHandlers: handlers });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    // 1. Live manifest fetch returns 12 evenly-spaced frames with latest frame included
    const m1 = await fetch(`${base}/api/globe/solar/imagery?channel=304&count=12`);
    assert.equal(m1.status, 200);
    assert.equal(m1.headers.get("x-pact-feed-mode"), "live");
    assert.equal(m1.headers.get("access-control-allow-origin"), "*");
    const j1 = (await m1.json()) as {
      mode: string;
      channel: string;
      latestObservedAt: string;
      frames: readonly { file: string; observedAt: string; url: string }[];
    };
    assert.equal(j1.mode, "live");
    assert.equal(j1.channel, "304");
    assert.equal(j1.frames.length, 12);
    assert.equal(manifestFetchCount, 1);

    // 2. Second request within 120s TTL hits single-flight cache (0 new upstream fetches)
    const m2 = await fetch(`${base}/api/globe/solar/imagery?channel=304&count=6`);
    assert.equal(m2.status, 200);
    const j2 = (await m2.json()) as { frames: readonly unknown[] };
    assert.equal(j2.frames.length, 6);
    assert.equal(manifestFetchCount, 1);

    // 3. Past 120s TTL while upstream fails -> stale-grace serves cached live frames cleanly
    nowMs += 130_000;
    failUpstream = true;
    const m3 = await fetch(`${base}/api/globe/solar/imagery?channel=304&count=12`);
    assert.equal(m3.status, 200);
    const j3 = (await m3.json()) as { mode: string; frames: readonly unknown[] };
    assert.equal(j3.mode, "live");
    assert.equal(j3.frames.length, 12);
    assert.equal(manifestFetchCount, 1);

    // 4. Proxy frame endpoint returns PNG with immutable cache headers & LRU hit on second request
    failUpstream = false;
    const latestUrl = j1.frames[j1.frames.length - 1]!.url;
    const f1 = await fetch(`${base}${latestUrl}`);
    assert.equal(f1.status, 200);
    assert.equal(f1.headers.get("content-type"), "image/png");
    assert.equal(f1.headers.get("cache-control"), "public, max-age=86400, immutable");
    assert.equal(f1.headers.get("x-pact-feed-mode"), "live");
    const pngBytes = new Uint8Array(await f1.arrayBuffer());
    assert.deepEqual([...pngBytes.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
    assert.equal(frameFetchCount, 1);

    const f2 = await fetch(`${base}${latestUrl}`);
    assert.equal(f2.status, 200);
    assert.equal(frameFetchCount, 1);

    // 5. Corrupt non-PNG upstream payload rejected cleanly (503, never cached)
    serveCorruptFrame = true;
    const firstUrl = j1.frames[0]!.url;
    const corruptRes = await fetch(`${base}${firstUrl}`);
    assert.equal(corruptRes.status, 503);
    assert.equal(frameFetchCount, 2);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
});

test("Physics live feeds: Open-Meteo ERA5 climate archive + Geoscience Australia public corridors with honest prior fallback", async () => {
  // 1. Unit-test Open-Meteo ERA5 parser with km/h -> m/s conversion and Southern Hemisphere summer window
  const times: string[] = [];
  const temps: number[] = [];
  const gustsKmh: number[] = [];
  for (let i = 0; i < 400; i += 1) {
    const dt = new Date(Date.UTC(2024, 0, 1 + i));
    const iso = dt.toISOString().slice(0, 10);
    const m = dt.getUTCMonth() + 1;
    times.push(iso);
    const isSummer = m === 12 || m === 1 || m === 2;
    temps.push(isSummer ? 28 + (i % 9) : 20 + (i % 6));
    gustsKmh.push(i === 100 ? 108.0 : 45.0); // 108 km/h === 30.0 m/s
  }
  const era5Parsed = parseOpenMeteoEra5Climate(
    {
      daily_units: { time: "iso8601", temperature_2m_max: "°C", wind_gusts_10m_max: "km/h" },
      daily: { time: times, temperature_2m_max: temps, wind_gusts_10m_max: gustsKmh },
    },
    -23.8,
  );
  assert.ok(era5Parsed);
  assert.ok(era5Parsed.summerP50C >= 30 && era5Parsed.summerP50C <= 34);
  assert.ok(era5Parsed.summerP95C >= 35);
  assert.equal(era5Parsed.max10YrC, 36);
  assert.equal(era5Parsed.maxGustMs, 30);

  // 2. Unit-test GA ArcGIS GeoJSON corridor parser
  const gaGasSample = {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        id: 101,
        properties: {
          objectid: 101,
          feature_name: "Central Coastal Gas Transmission Main",
          feature_type: "Gas Pipeline",
          status: "Operational",
          length_km: 115.4,
        },
        geometry: {
          type: "LineString",
          coordinates: [
            [151.05, -23.82],
            [151.15, -23.78],
          ],
        },
      },
    ],
  };
  const gaElecSample = {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        id: 202,
        properties: {
          objectid: 202,
          feature_name: "Central Coastal 275kV Backbone",
          feature_type: "Power Line",
          capacity_kv: 275,
          status: "Operational",
          state: "QLD",
        },
        geometry: {
          type: "LineString",
          coordinates: [
            [151.08, -23.81],
            [151.14, -23.79],
          ],
        },
      },
    ],
  };
  const parsedGas = parseGaCorridorsGeoJson(gaGasSample, "gas", -23.8, 151.1);
  assert.equal(parsedGas.length, 1);
  assert.equal(parsedGas[0]?.name, "Central Coastal Gas Transmission Main");
  assert.ok(parsedGas[0]!.distanceKm < 10);

  // 3. End-to-end HTTP /api/globe/physics/resolve with mocked Open-Meteo ERA5 + GA ArcGIS + cache hit
  let era5Fetches = 0;
  let gaGasFetches = 0;
  let gaElecFetches = 0;
  let failGa = false;
  const nowMs = Date.UTC(2026, 11, 15, 2, 0, 0);

  const handlers = createLiveTelemetryHandlers({
    now: () => nowMs,
    timeoutMs: 2_000,
    fetchImpl: async (input) => {
      const u = new URL(input);
      if (u.hostname === "archive-api.open-meteo.com") {
        era5Fetches += 1;
        return makeStreamingMockResponse(
          200,
          JSON.stringify({
            daily_units: { time: "iso8601", temperature_2m_max: "°C", wind_gusts_10m_max: "m/s" },
            daily: {
              time: times,
              temperature_2m_max: temps,
              wind_gusts_10m_max: gustsKmh.map((v) => v / 3.6),
            },
          }),
        );
      }
      if (u.hostname === "services.ga.gov.au" && u.pathname.includes("Oil_Gas_Pipelines/MapServer/1")) {
        gaGasFetches += 1;
        if (failGa) return makeStreamingMockResponse(403, "Forbidden");
        return makeStreamingMockResponse(200, JSON.stringify(gaGasSample));
      }
      if (u.hostname === "services.ga.gov.au" && u.pathname.includes("Electricity_Infrastructure/MapServer/2")) {
        gaElecFetches += 1;
        if (failGa) return makeStreamingMockResponse(403, "Forbidden");
        return makeStreamingMockResponse(200, JSON.stringify(gaElecSample));
      }
      return makeStreamingMockResponse(404, "not found");
    },
  });

  const server = createGlobeServer({ securityConfig: STAGE4_CSP_TEST_CONFIG, telemetryHandlers: handlers });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    const r1 = await fetch(`${base}/api/globe/physics/resolve?lat=-23.8&lon=151.1&t=2026-12-15T02:00:00Z`);
    assert.equal(r1.status, 200);
    const d1 = (await r1.json()) as PhysicsResolveResponse;
    assert.equal(d1.dataSources.climate.mode, "live");
    assert.equal(d1.dataSources.climate.observationWindow, "2016-01-01/2025-12-31");
    assert.equal(d1.dataSources.corridors.mode, "live");
    // Regional design floor (>=40.3 C) still holds even when mild ERA5 max is 36 C!
    assert.ok(d1.intervals.designExtremeDryBulbC.loApprox >= 40.3);
    assert.equal(d1.corridors.electricity[0]?.name, "Central Coastal 275kV Backbone");
    assert.equal(d1.corridors.gas[0]?.name, "Central Coastal Gas Transmission Main");
    assert.equal(era5Fetches, 1);
    assert.equal(gaGasFetches, 1);
    assert.equal(gaElecFetches, 1);

    // Second request in same quantized cell hits single-flight cache (0 new upstream fetches)
    const r2 = await fetch(`${base}/api/globe/physics/resolve?lat=-23.81&lon=151.11&t=2026-12-15T02:00:00Z`);
    assert.equal(r2.status, 200);
    assert.equal(era5Fetches, 1);
    assert.equal(gaGasFetches, 1);
    assert.equal(gaElecFetches, 1);

    // GA 403 at a fresh cell falls back honestly to curated AU corridors with mode: "prior-fallback"
    failGa = true;
    const r3 = await fetch(`${base}/api/globe/physics/resolve?lat=-27.5&lon=153.0&t=2026-12-15T02:00:00Z`);
    assert.equal(r3.status, 200);
    const d3 = (await r3.json()) as PhysicsResolveResponse;
    assert.equal(d3.dataSources.climate.mode, "live");
    assert.equal(d3.dataSources.corridors.mode, "prior-fallback");
    assert.ok(d3.corridors.electricity.length > 0);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
});
