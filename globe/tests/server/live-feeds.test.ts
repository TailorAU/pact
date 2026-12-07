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
  parseNoaaGoesXrays,
  parseNoaaPlanetaryKp,
  parseNoaaSolarWindPlasma,
  selectLatestNemwebDispatchZip,
} from "../../src/server/live-feeds.js";
import {
  PROJECTED_REFERENCE_GRAPH,
  REFERENCE_EPISTEMIC_METADATA,
  REFERENCE_EPISTEMIC_RECORDS,
} from "../../src/server/reference-graph.js";
import { getCompiledPactSchema } from "../../src/slices/pact/index.js";
import { validateExternalEntityUrl } from "../../src/slices/security/index.js";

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
        assert.equal(body.mode, "reference");
        assert.equal(body.items.length, 4);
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
        assert.equal(body.items.length, 26);
        const weather = body.items[0]!;
        assert.equal(weather["kind"], "space-weather");
        assert.equal(weather["kpIndex"], 3.33);
        assert.equal(weather["solarWindKms"], 462.8);
        assert.equal(weather["protonDensity"], 5.4);
        assert.equal(weather["xrayClass"], "C2.4");
        assert.equal(weather["stormScale"], "G0 (Quiet)");
        assert.equal(weather["rScale"], "R0");
        const voyager1 = body.items.find((i) => i["id"] === "voyager-1");
        assert.ok(voyager1 && typeof voyager1["heliocentricAu"] === "number" && voyager1["heliocentricAu"] > 155);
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
  });
  const negSats = await negNowHandlers.satellites(new URL("http://127.0.0.1/api/globe/satellites"));
  assert.equal(negSats.items.length, 4);
  for (const item of negSats.items as { lat: number; lon: number; track: readonly { lat: number; lon: number }[] }[]) {
    assert.ok(item.track.some((pt) => pt.lat === item.lat && pt.lon === item.lon));
  }

  const nanNowHandlers = createLiveTelemetryHandlers({
    now: () => Number.NaN,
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
  assert.equal(partialRes.items.length, 26);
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
  assert.equal(staleRes.items.length, 26);

  // 4. Cold total outage (no cache) -> reference mode with quiet-sun fallback + 25 live J2000 bodies
  const coldFailHandlers = createLiveTelemetryHandlers({
    now: () => nowMs,
    timeoutMs: 1_000,
    fetchImpl: async () => makeStreamingMockResponse(503, "all noaa down"),
  });
  const refRes = await coldFailHandlers.solar(new URL("http://127.0.0.1/api/globe/solar"));
  assert.equal(Boolean(validateEnvelope(refRes)), true);
  assert.equal(refRes.mode, "reference");
  assert.equal(refRes.source, "pact-globe-solar-reference");
  assert.equal(refRes.items.length, 26);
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
  assert.equal(hungSolar.items.length, 26);
  assert.ok(elapsed < 3_200, `Expected <= 2500ms solar weather timeout (with jitter margin), took ${elapsed}ms`);
});
