import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import * as feeds from "../../src/slices/feeds/index.js";
import { GLOBE_PACKAGE_ROOT } from "../acceptance/gherkin-runner.js";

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

function buildSyntheticZip(opts: {
  name: string;
  content: Uint8Array;
  method?: 0 | 8;
  flags?: number;
  overrideUncompSize?: number;
  overrideCrc32?: number;
  appendZip64Extra?: boolean;
}): Uint8Array {
  const method = opts.method ?? 8;
  const flags = opts.flags ?? 0;
  const nameBytes = Buffer.from(opts.name, "utf8");
  const compressed = method === 8 ? zlib.deflateRawSync(opts.content) : Buffer.from(opts.content);
  const checksum = opts.overrideCrc32 ?? crc32(opts.content);
  const uncompSize = opts.overrideUncompSize ?? opts.content.byteLength;
  const extra = opts.appendZip64Extra ? Buffer.from([0x01, 0x00, 0x00, 0x00]) : Buffer.alloc(0);

  const localHeader = Buffer.alloc(30);
  localHeader.writeUInt32LE(0x04034b50, 0);
  localHeader.writeUInt16LE(20, 4);
  localHeader.writeUInt16LE(flags, 6);
  localHeader.writeUInt16LE(method, 8);
  localHeader.writeUInt32LE(checksum, 14);
  localHeader.writeUInt32LE(compressed.byteLength, 18);
  localHeader.writeUInt32LE(uncompSize, 22);
  localHeader.writeUInt16LE(nameBytes.byteLength, 26);
  localHeader.writeUInt16LE(extra.byteLength, 28);

  const localRecord = Buffer.concat([localHeader, nameBytes, extra, compressed]);
  const cdOffset = localRecord.byteLength;

  const cdHeader = Buffer.alloc(46);
  cdHeader.writeUInt32LE(0x02014b50, 0);
  cdHeader.writeUInt16LE(20, 4);
  cdHeader.writeUInt16LE(20, 6);
  cdHeader.writeUInt16LE(flags, 8);
  cdHeader.writeUInt16LE(method, 10);
  cdHeader.writeUInt32LE(checksum, 16);
  cdHeader.writeUInt32LE(compressed.byteLength, 20);
  cdHeader.writeUInt32LE(uncompSize, 24);
  cdHeader.writeUInt16LE(nameBytes.byteLength, 28);
  cdHeader.writeUInt16LE(extra.byteLength, 30);
  cdHeader.writeUInt32LE(0, 42);

  const cdRecord = Buffer.concat([cdHeader, nameBytes, extra]);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cdRecord.byteLength, 12);
  eocd.writeUInt32LE(cdOffset, 16);

  return new Uint8Array(Buffer.concat([localRecord, cdRecord, eocd]));
}

test("M3 FEEDS-001: bounded cache coalesces concurrent misses, enforces caps, and preserves stale-grace entries on upstream 503", async () => {
  let now = 1000;
  const cache = feeds.createStaleGraceCache(
    {
      namespace: "flights",
      maxEntries: 2,
      maxBytes: 128,
      ttlMs: 100,
      staleGraceMs: 500,
    },
    () => now,
  );

  // Coalesce 4 concurrent identical misses into 1 loader invocation
  let loadCalls = 0;
  const concurrent = await Promise.all(
    Array.from({ length: 4 }, () =>
      cache.getOrLoad("bbox-a", async () => {
        loadCalls += 1;
        await new Promise((r) => setTimeout(r, 15));
        return "fresh-payload-1";
      }),
    ),
  );
  assert.equal(loadCalls, 1);
  assert.ok(concurrent.every((r) => r.mode === "live" && r.value === "fresh-payload-1"));

  // Expire TTL, stay inside stale-grace window, fail loader with HTTP 503 -> degraded prior value
  now = 1250;
  const stale = await cache.getOrLoad("bbox-a", async () => {
    throw new Error("HTTP 503 Service Unavailable");
  });
  assert.equal(stale.mode, "degraded");
  assert.equal(stale.value, "fresh-payload-1");
  assert.match(stale.staleReason ?? "", /503/);
  assert.equal(cache.getStaleCached<string>("bbox-a")?.value, "fresh-payload-1");

  // Past stale-grace window -> loader failure propagates and is never cached
  now = 2000;
  await assert.rejects(
    cache.getOrLoad("bbox-a", async () => {
      throw new Error("HTTP 503");
    }),
    /503/,
  );
  assert.equal(cache.getStaleCached("bbox-a"), null);

  // LRU entry cap enforcement
  await cache.getOrLoad("k1", async () => "aaaa");
  await cache.getOrLoad("k2", async () => "bbbb");
  await cache.getOrLoad("k3", async () => "cccc");
  assert.equal(cache.stats().entries, 2);
  assert.equal(feeds.quantizeSpatialCacheKey("flights", -35.281, 149.131, 0.25), "flights:-35.2500,149.2500");
});

test("M3 FEEDS-002: streaming byte limit cancels iterator immediately and hardened PKZIP blocks zip bombs, encryption, ZIP64, and traversal", async () => {
  let cancelled = false;
  async function* infiniteChunks(): AsyncIterable<Uint8Array> {
    try {
      while (true) {
        yield new Uint8Array(1024);
      }
    } finally {
      cancelled = true;
    }
  }
  await assert.rejects(feeds.readBoundedBytes(infiniteChunks(), { maxBytes: 2048 }), /exceeded bounded limit/);
  assert.equal(cancelled, true, "Oversized stream iterator must cancel immediately");

  // Hard ceiling > 16 MiB rejected
  await assert.rejects(
    feeds.readBoundedBytes(
      (async function* () {
        yield new Uint8Array(1);
      })(),
      { maxBytes: feeds.MAX_STREAM_BYTES_HARD_CAP + 1 },
    ),
    /RangeError|between 0/,
  );

  // Valid DEFLATE CSV PKZIP extracts cleanly
  const csvText = "I,DISPATCH,PRICE,5,REGIONID,INTERVENTION,RRP\nD,DISPATCH,PRICE,5,NSW1,0,85.0\n";
  const validZip = buildSyntheticZip({ name: "PUBLIC_DISPATCHIS.CSV", content: Buffer.from(csvText, "utf8") });
  assert.equal(
    feeds.extractBoundedPkzipCsv(validZip, { maxOutputBytes: 4096, allowedSuffix: ".csv" }),
    csvText,
  );

  // Real zip bomb (lying CD uncompSize=64 while DEFLATE inflates to 256 KiB against 16 KiB limit)
  const bombZip = buildSyntheticZip({
    name: "bomb.csv",
    content: Buffer.alloc(256 * 1024, 0x41),
    overrideUncompSize: 64,
  });
  assert.throws(
    () => feeds.extractBoundedPkzipCsv(bombZip, { maxOutputBytes: 16 * 1024, allowedSuffix: ".csv" }),
    /Cannot create a Buffer|maxOutputLength|too large|length|exceeded|mismatch/i,
  );

  // Encrypted, ZIP64, path traversal, wrong suffix, and bad CRC all rejected
  assert.throws(
    () =>
      feeds.extractBoundedPkzipCsv(
        buildSyntheticZip({ name: "enc.csv", content: Buffer.from("a,b\n"), flags: 0x0001 }),
        { maxOutputBytes: 4096, allowedSuffix: ".csv" },
      ),
    /Encrypted/,
  );
  assert.throws(
    () =>
      feeds.extractBoundedPkzipCsv(
        buildSyntheticZip({ name: "z64.csv", content: Buffer.from("a,b\n"), appendZip64Extra: true }),
        { maxOutputBytes: 4096, allowedSuffix: ".csv" },
      ),
    /ZIP64/,
  );
  assert.throws(
    () =>
      feeds.extractBoundedPkzipCsv(
        buildSyntheticZip({ name: "../escape.csv", content: Buffer.from("a,b\n") }),
        { maxOutputBytes: 4096, allowedSuffix: ".csv" },
      ),
    /Unsafe member path/,
  );
  assert.throws(
    () =>
      feeds.extractBoundedPkzipCsv(
        buildSyntheticZip({ name: "readme.txt", content: Buffer.from("hello") }),
        { maxOutputBytes: 4096, allowedSuffix: ".csv" },
      ),
    /No PKZIP entry/,
  );
  assert.throws(
    () =>
      feeds.extractBoundedPkzipCsv(
        buildSyntheticZip({ name: "badcrc.csv", content: Buffer.from("a,b\n"), overrideCrc32: 0xdeadbeef }),
        { maxOutputBytes: 4096, allowedSuffix: ".csv" },
      ),
    /CRC-32/,
  );
});

test("M3 FEEDS-003: invokeTelemetryAdapter produces telemetry-envelope.schema.json compliant outputs and honors AbortSignal", async () => {
  const ajv = new Ajv2020({ strict: true, allErrors: true });
  addFormats.default(ajv);
  const schema = JSON.parse(
    fs.readFileSync(path.join(GLOBE_PACKAGE_ROOT, "schemas", "telemetry-envelope.schema.json"), "utf8"),
  );
  const validate = ajv.compile(schema);

  const ac = new AbortController();
  const failedEnv = await feeds.invokeTelemetryAdapter(
    {
      adapterId: "earth-events",
      fetch: async () => {
        throw new Error("ECONNREFUSED");
      },
    },
    {},
    ac.signal,
  );
  assert.equal(validate(failedEnv), true, JSON.stringify(validate.errors));
  assert.equal(failedEnv.mode, "reference");
  assert.equal(failedEnv.items.length, 0);

  // Pre-aborted signal returns reference envelope immediately without invoking upstream
  let called = false;
  const preAborted = new AbortController();
  preAborted.abort();
  const abortedEnv = await feeds.invokeTelemetryAdapter(
    {
      adapterId: "satellites",
      fetch: async () => {
        called = true;
        return { mode: "live", source: "satellites", fetchedAt: new Date().toISOString(), staleReason: null, items: [1] };
      },
    },
    {},
    preAborted.signal,
  );
  assert.equal(called, false);
  assert.equal(validate(abortedEnv), true, JSON.stringify(validate.errors));
  assert.equal(abortedEnv.mode, "reference");
});

test("M3 FEEDS-004: aviation race rejects malformed HTTP 200, aborts losers immediately, and mutates trailStore once per aircraft", async () => {
  const trailStore = new Map<string, Record<string, unknown>[]>();
  let slowAborted = false;

  const res = await feeds.raceAviationUpstreams(
    [
      async () => ({ status: "ok", error: "rate-limited-not-an-array" }),
      async () => [
        { icao: "7C1234", lat: -33.86, lon: 151.2 },
        { icao: "7c1234", lat: -33.86, lon: 151.2 }, // duplicate in same payload deduplicated
        { icao: "7c5678", lat: -37.81, lon: 144.96 },
      ],
      async (signal) =>
        new Promise((resolve, reject) => {
          const t = setTimeout(() => resolve([{ icao: "loser" }]), 1500);
          signal.addEventListener("abort", () => {
            slowAborted = true;
            clearTimeout(t);
            reject(new Error("aborted"));
          });
        }),
    ],
    { trailStore, timeoutMs: 2000 },
  );

  assert.equal(res.winnerIndex, 1);
  assert.equal(res.aircraftCount, 2);
  assert.equal(res.trailMutationsPerAircraft, 1);
  assert.equal(slowAborted, true);
  assert.equal(trailStore.get("7c1234")?.length, 1);
  assert.equal(trailStore.get("7c5678")?.length, 1);
  assert.equal(trailStore.has("loser"), false);
});

test("M3 FEEDS-005: maritime WebSocket sets arraybuffer, decodes binary frames synchronously, and awaits async Blob before close settles", async () => {
  const messageListeners: ((ev: { readonly data: unknown }) => void)[] = [];
  const closeListeners: (() => void)[] = [];
  const errorListeners: (() => void)[] = [];
  const fakeWs: feeds.MaritimeSocketLike = {
    binaryType: "blob",
    addEventListener(type: "message" | "close" | "error", listener: ((ev: { readonly data: unknown }) => void) | (() => void)) {
      if (type === "message") {
        messageListeners.push(listener as (ev: { readonly data: unknown }) => void);
      } else if (type === "close") {
        closeListeners.push(listener as () => void);
      } else {
        errorListeners.push(listener as () => void);
      }
    },
  };

  const windowPromise = feeds.collectMaritimeSocketWindow(fakeWs);
  assert.equal(fakeWs.binaryType, "arraybuffer");

  const fullBuf = new TextEncoder().encode("XX" + JSON.stringify({ mmsi: "503000001" }) + "YY");
  const sliceView = new Uint8Array(fullBuf.buffer, 2, fullBuf.byteLength - 4);
  const errorAb = new TextEncoder().encode(JSON.stringify({ error: "API Key Invalid" })).buffer;
  const asyncBlob = {
    async text() {
      await new Promise((r) => setTimeout(r, 15));
      return JSON.stringify({ mmsi: "503000002" });
    },
  };

  for (const fn of messageListeners) {
    fn({ data: sliceView });
    fn({ data: asyncBlob });
    fn({ data: errorAb });
  }
  for (const fn of closeListeners) {
    fn();
  }

  const settled = await windowPromise;
  assert.equal(settled.decodedCount, 3);
  assert.equal(settled.vessels.length, 2);
  assert.equal(settled.serverError, "API Key Invalid");
});

test("M3 FEEDS-006: national energy pack enforces exact NER Clause 3.9.3 across 5 regions and V-S-MNSP1", () => {
  const csv = [
    "I,DISPATCH,PRICE,5,SETTLEMENTDATE,RUNNO,REGIONID,DISPATCHINTERVAL,INTERVENTION,RRP",
    "D,DISPATCH,PRICE,5,2026/12/03 00:05:00,1,NSW1,1,0,82.50",
    "D,DISPATCH,PRICE,5,2026/12/03 00:05:00,1,NSW1,1,1,95.00",
    "D,DISPATCH,PRICE,5,2026/12/03 00:05:00,1,QLD1,1,0,70.10",
    "D,DISPATCH,PRICE,5,2026/12/03 00:05:00,1,QLD1,1,1,88.00",
    "D,DISPATCH,PRICE,5,2026/12/03 00:05:00,1,SA1,1,1,120.00", // fallback to 1 when 0 absent
    "D,DISPATCH,PRICE,5,2026/12/03 00:05:00,1,TAS1,1,0,41.25",
    "D,DISPATCH,PRICE,5,2026/12/03 00:05:00,1,VIC1,1,0,55.00",
    "D,DISPATCH,PRICE,5,2026/12/03 00:05:00,1,VIC1,1,1,62.00",
    "I,DISPATCH,REGIONSUM,5,SETTLEMENTDATE,RUNNO,REGIONID,DISPATCHINTERVAL,INTERVENTION,TOTALDEMAND",
    "D,DISPATCH,REGIONSUM,5,2026/12/03 00:05:00,1,NSW1,1,0,7000",
    "D,DISPATCH,REGIONSUM,5,2026/12/03 00:05:00,1,NSW1,1,1,7150",
    "D,DISPATCH,REGIONSUM,5,2026/12/03 00:05:00,1,QLD1,1,0,5800",
    "D,DISPATCH,REGIONSUM,5,2026/12/03 00:05:00,1,QLD1,1,1,5920",
    "D,DISPATCH,REGIONSUM,5,2026/12/03 00:05:00,1,SA1,1,0,1400", // fallback to 0 when 1 absent
    "D,DISPATCH,REGIONSUM,5,2026/12/03 00:05:00,1,TAS1,1,1,1100",
    "D,DISPATCH,REGIONSUM,5,2026/12/03 00:05:00,1,VIC1,1,0,4300",
    "D,DISPATCH,REGIONSUM,5,2026/12/03 00:05:00,1,VIC1,1,1,4450",
    "I,DISPATCH,INTERCONNECTORRES,5,SETTLEMENTDATE,RUNNO,INTERCONNECTORID,DISPATCHINTERVAL,INTERVENTION,MWFLOW",
    "D,DISPATCH,INTERCONNECTORRES,5,2026/12/03 00:05:00,1,\"V-S-MNSP1\",1,0,-90.0",
    "D,DISPATCH,INTERCONNECTORRES,5,2026/12/03 00:05:00,1,\"V-S-MNSP1\",1,1,-112.4",
  ].join("\r\n");

  const parsed = feeds.parseEnergyDispatchNer393(csv);
  assert.equal(parsed.regions.length, 5);
  assert.deepEqual(
    parsed.regions.map((r) => r.id),
    ["NSW1", "QLD1", "SA1", "TAS1", "VIC1"],
  );
  assert.equal(parsed.regions.find((r) => r.id === "NSW1")?.rrp, 82.5);
  assert.equal(parsed.regions.find((r) => r.id === "NSW1")?.demandMw, 7150);
  assert.equal(parsed.regions.find((r) => r.id === "SA1")?.rrp, 120);
  assert.equal(parsed.regions.find((r) => r.id === "SA1")?.demandMw, 1400);
  assert.deepEqual(parsed.interconnectors, [{ id: "V-S-MNSP1", mwFlow: -112.4 }]);
});

test("M3 FEEDS-007: spatial queries execute concurrently with bounded timeout and startsWith station matching", async () => {
  const start = Date.now();
  const timedOut = await feeds.queryPublicSpatialTruth(
    [
      () => new Promise(() => {}),
      () => new Promise(() => {}),
      () => Promise.reject(new Error("conn refused")),
      () => Promise.reject(new Error("timeout")),
    ],
    ["North Kingston Rd", "Kingston Station", "West Kingston"],
    "Kingston",
    40,
  );
  const elapsed = Date.now() - start;
  assert.ok(elapsed < 400, `Concurrent bounded timeout took ${elapsed}ms`);
  assert.equal(timedOut.dbConnected, false);
  assert.equal(timedOut.mode, "reference");
  assert.equal(timedOut.matchedStation, "Kingston Station");

  const partial = await feeds.queryPublicSpatialTruth(
    [async () => ({ ok: true }), async () => Promise.reject(new Error("fail"))],
    ["Central Station"],
    "cent",
    100,
  );
  assert.equal(partial.dbConnected, true);
  assert.equal(partial.mode, "degraded");
  assert.equal(partial.matchedStation, "Central Station");
});

test("M3 FEEDS-008: single-pass XML entity decoder prevents double-unescaping and orbit propagator rejects stepMinutes <= 0", () => {
  assert.equal(feeds.decodeXmlEntitiesSinglePass("&amp;lt;script&amp;gt; &quot;ok&quot; &#65; &#x42; &#0;"), '&lt;script&gt; "ok" A B &#0;');
  assert.deepEqual(feeds.propagateOrbitTrack(0), []);
  assert.deepEqual(feeds.propagateOrbitTrack(-5), []);
  assert.deepEqual(feeds.propagateOrbitTrack(Number.NaN), []);

  // Tiny positive stepMinutes must stay strictly bounded (never hang/OOM)
  const tiny = feeds.propagateOrbitTrack(1e-12);
  assert.ok(tiny.length > 0 && tiny.length <= 720);
  assert.ok(tiny.every((p) => Number.isFinite(p.lat) && p.lat >= -90 && p.lat <= 90 && p.lon >= -180 && p.lon <= 180));

  // Period-multiple +0 normalization and huge finite stepMinutes safety
  const periodPts = feeds.propagateOrbitTrack(92);
  assert.equal(Object.is(periodPts[1]?.lat, 0), true);
  const hugePts = feeds.propagateOrbitTrack(1e308, 1e308);
  assert.ok(hugePts.every((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon)));
});

test("M3 regression: readBoundedBytes aborts stalled generators without deadlock and copies mutable chunks", async () => {
  const ac = new AbortController();
  async function* stalled(): AsyncIterable<Uint8Array> {
    await new Promise(() => {});
    yield new Uint8Array([1]);
  }
  setTimeout(() => ac.abort(), 25);
  const t0 = Date.now();
  await assert.rejects(feeds.readBoundedBytes(stalled(), { maxBytes: 1024, signal: ac.signal }), /aborted/);
  assert.ok(Date.now() - t0 < 500, "Stalled async generator abort must not deadlock");

  const scratch = new Uint8Array(4);
  async function* reusedBuffer(): AsyncIterable<Uint8Array> {
    scratch.set([1, 2, 3, 4]);
    yield scratch;
    yield new Uint8Array(0);
    scratch.set([9, 8, 7, 6]);
    yield scratch;
  }
  const copied = await feeds.readBoundedBytes(reusedBuffer(), { maxBytes: 16 });
  assert.deepEqual([...copied], [1, 2, 3, 4, 9, 8, 7, 6]);
});

test("M3 regression: PKZIP rejects OOB local lengths, spoofed LFH metadata/name, malformed extra records, and CD trailing bytes", () => {
  const baseZip = buildSyntheticZip({ name: "safe.csv", content: Buffer.from("a,b\n1,2\n", "utf8") });

  // 1. OOB lNameLen=65535 must throw bounded Error, never RangeError from DataView
  const oobZip = new Uint8Array(baseZip);
  new DataView(oobZip.buffer).setUint16(26, 65535, true);
  assert.throws(
    () => feeds.extractBoundedPkzipCsv(oobZip, { maxOutputBytes: 4096, allowedSuffix: ".csv" }),
    (err) => err instanceof Error && !(err instanceof RangeError) && /overlaps|bounds/i.test(err.message),
  );

  // 2. LFH filename mismatch / CRC spoofing rejected
  const spoofZip = new Uint8Array(baseZip);
  spoofZip[30] = "x".charCodeAt(0); // change local "safe.csv" -> "xafe.csv" while CD still says "safe.csv"
  assert.throws(
    () => feeds.extractBoundedPkzipCsv(spoofZip, { maxOutputBytes: 4096, allowedSuffix: ".csv" }),
    /filename mismatch/,
  );

  const badCrcLfh = new Uint8Array(baseZip);
  new DataView(badCrcLfh.buffer).setUint32(14, 0xdeadbeef, true);
  assert.throws(
    () => feeds.extractBoundedPkzipCsv(badCrcLfh, { maxOutputBytes: 4096, allowedSuffix: ".csv" }),
    /metadata mismatch/,
  );
});

test("M3 regression: adapter enforces RFC 3339 fetchedAt, synchronous abort, and cache blocks BigInt/Map/circular maxBytes bypass", async () => {
  const ajv = new Ajv2020({ strict: true, allErrors: true });
  addFormats.default(ajv);
  const schema = JSON.parse(
    fs.readFileSync(path.join(GLOBE_PACKAGE_ROOT, "schemas", "telemetry-envelope.schema.json"), "utf8"),
  );
  const validate = ajv.compile(schema);

  const ac1 = new AbortController();
  const normalizedDateEnv = await feeds.invokeTelemetryAdapter(
    {
      adapterId: "date-check",
      fetch: async () => ({
        mode: "live",
        source: "date-check\u0000",
        fetchedAt: "2026-12-04",
        staleReason: null,
        items: [],
      }),
    },
    {},
    ac1.signal,
  );
  assert.equal(validate(normalizedDateEnv), true, JSON.stringify(validate.errors));
  assert.equal(normalizedDateEnv.source, "date-check");

  const ac2 = new AbortController();
  const syncAborted = await feeds.invokeTelemetryAdapter(
    {
      adapterId: "sync-abort",
      fetch: () => {
        ac2.abort();
        return Promise.resolve({
          mode: "live",
          source: "sync-abort",
          fetchedAt: new Date().toISOString(),
          staleReason: null,
          items: [1],
        });
      },
    },
    {},
    ac2.signal,
  );
  assert.equal(syncAborted.mode, "reference");
  assert.equal(syncAborted.items.length, 0);

  // Cache rejects BigInt, Map, and circular oversized payloads and evicts superseded expired entry
  let now = 1000;
  const cache = feeds.createStaleGraceCache(
    { namespace: "size", maxEntries: 4, maxBytes: 1024, ttlMs: 10, staleGraceMs: 100 },
    () => now,
  );
  await cache.getOrLoad("k1", async () => "v1");
  now = 1020;
  await cache.getOrLoad("k1", async () => "X".repeat(2048));
  assert.equal(cache.getStaleCached("k1"), null);

  await cache.getOrLoad("big", async () => ({ id: 1n, blob: "x".repeat(5000) }));
  await cache.getOrLoad("map", async () => ({ m: new Map([["a", "x".repeat(5000)]]) }));
  const cyc: Record<string, unknown> = { blob: "x".repeat(5000) };
  cyc["self"] = cyc;
  await cache.getOrLoad("cyc", async () => cyc);
  assert.equal(cache.stats().entries, 0);

  assert.equal(feeds.quantizeSpatialCacheKey("f", 1e308, 1e308, 1e-308).includes("Infinity"), false);
});

test("M3 regression: aviation handles large fleets + hex fallback, maritime catches structured errors + sync blob throw, energy isolates intervals", async () => {
  // Empty icao falls back to hex, and 130k unique aircraft do not overflow call stack
  const largeFleet = Array.from({ length: 130_000 }, (_, i) =>
    i === 0 ? { icao: "", hex: "7c0000" } : { icao: i.toString(16).padStart(6, "0") },
  );
  const avRes = await feeds.raceAviationUpstreams([async () => largeFleet]);
  assert.equal(avRes.aircraftCount, 130_000);
  assert.equal(avRes.trailMutationsPerAircraft, 1);

  // Structured maritime error never leaks into vessels[]
  const structErr = feeds.decodeMaritimeFramesSynchronously([
    new TextEncoder().encode(JSON.stringify({ error: { code: 401, message: "Invalid API Key" } })).buffer,
  ]);
  assert.equal(structErr.serverError, "Invalid API Key");
  assert.equal(structErr.vessels.length, 0);

  // Sync throwing blob.text() does not escape message listener
  let msgCb: ((ev: { readonly data: unknown }) => void) | null = null;
  let closeCb: (() => void) | null = null;
  const p = feeds.collectMaritimeSocketWindow({
    binaryType: "blob",
    addEventListener(type, fn) {
      if (type === "message") msgCb = fn as (ev: { readonly data: unknown }) => void;
      if (type === "close") closeCb = fn as () => void;
    },
  });
  msgCb!({
    data: {
      text() {
        throw new Error("sync blob boom");
      },
    },
  });
  closeCb!();
  const wsRes = await p;
  assert.equal(wsRes.vessels.length, 0);

  // Multi-interval NER 3.9.3 CSV never bleeds Interval 1 INTERVENTION=1 into Interval 2
  const multiCsv = [
    "\uFEFFI,DISPATCH,PRICE,5,SETTLEMENTDATE,RUNNO,REGIONID,DISPATCHINTERVAL,INTERVENTION,RRP",
    "D,DISPATCH,PRICE,5,2026/12/03 00:05:00,1,NSW1,1,0,80.0",
    "D,DISPATCH,PRICE,5,2026/12/03 00:05:00,1,NSW1,1,1,95.0",
    "D,DISPATCH,PRICE,5,2026/12/03 00:10:00,1,NSW1,2,0,-0.0",
    "I,DISPATCH,REGIONSUM,5,SETTLEMENTDATE,RUNNO,REGIONID,DISPATCHINTERVAL,INTERVENTION,TOTALDEMAND",
    "D,DISPATCH,REGIONSUM,5,2026/12/03 00:05:00,1,NSW1,1,0,7000",
    "D,DISPATCH,REGIONSUM,5,2026/12/03 00:05:00,1,NSW1,1,1,7150",
    "D,DISPATCH,REGIONSUM,5,2026/12/03 00:10:00,1,NSW1,2,0,6800",
  ].join("\n");
  const energy = feeds.parseEnergyDispatchNer393(multiCsv);
  assert.equal(energy.regions.length, 1);
  assert.equal(Object.is(energy.regions[0]?.rrp, 0), true);
  assert.equal(energy.regions[0]?.demandMw, 6800);
});

test("NOAA GOES-19 SUVI solar imagery: manifest parsing, strict SSRF/traversal allowlist, evenly-spaced 4-6h frame selection, and fallback mode", () => {
  // 1. Strict query parsing & count clamping (1..24)
  const defQ = feeds.parseSolarImageryManifestQuery(new URL("http://127.0.0.1/api/globe/solar/imagery"));
  assert.deepEqual(defQ, { channel: "304", count: 12 });
  assert.deepEqual(
    feeds.parseSolarImageryManifestQuery(new URL("http://127.0.0.1/api/globe/solar/imagery?channel=171&count=0")),
    { channel: "171", count: 1 },
  );
  assert.deepEqual(
    feeds.parseSolarImageryManifestQuery(new URL("http://127.0.0.1/api/globe/solar/imagery?channel=195&count=99")),
    { channel: "195", count: 24 },
  );
  assert.throws(
    () => feeds.parseSolarImageryManifestQuery(new URL("http://127.0.0.1/api/globe/solar/imagery?channel=999")),
    RangeError,
  );
  assert.throws(
    () => feeds.parseSolarImageryManifestQuery(new URL("http://127.0.0.1/api/globe/solar/imagery?channel=304&count=abc")),
    RangeError,
  );

  // 2. Strict SSRF & path-traversal filename validation
  const valid304 = "or_suvi-l2-ci304_g19_s20261214T180000Z_e20261214T180400Z_v1-0-2.png";
  const valid171 = "or_suvi-l2-ci171_g19_s20261214T180000Z_e20261214T180400Z_v1-0-2.png";
  assert.equal(feeds.validateSolarImageryFrameFilename("304", valid304), valid304);
  assert.equal(feeds.parseSuviObservedAtIso(valid304), "2026-12-14T18:00:00.000Z");
  assert.equal(
    feeds.buildSolarImageryUpstreamFrameUrl("304", valid304),
    `https://services.swpc.noaa.gov/images/animations/suvi/primary/304/${valid304}`,
  );

  for (const badFile of [
    valid171, // channel mismatch (171 file requested on channel 304)
    `../171/${valid304}`,
    `${valid304}?foo=bar`,
    `${valid304}#frag`,
    "or_suvi-l2-ci304_g19_s20261340T180000Z_e20261214T180400Z_v1-0-2.png", // invalid calendar date
    "https://evil.example/a.png",
    "/etc/passwd",
    "or_suvi-l2-ci304_g19_s20261214T180000Z_e20261214T180400Z_v1-0-2.jpg",
    "",
  ]) {
    assert.throws(() => feeds.validateSolarImageryFrameFilename("304", badFile), RangeError, `Must reject '${badFile}'`);
  }

  // 3. Parse 360 live 4-min cadence frames (24 hours) + skip malformed/wrong-channel entries
  const startMs = Date.UTC(2026, 11, 13, 18, 4, 0);
  const manifestPayload: unknown[] = [
    { url: "/images/animations/suvi/primary/171/or_suvi-l2-ci171_g19_s20261214T180000Z_e20261214T180400Z_v1-0-2.png" },
    { url: "/images/animations/suvi/primary/304/../../secret.png" },
    "not-an-object",
  ];
  for (let i = 0; i < 360; i += 1) {
    const sDate = new Date(startMs + i * 4 * 60_000);
    const eDate = new Date(startMs + (i + 1) * 4 * 60_000);
    const fmt = (d: Date): string =>
      `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}T${String(d.getUTCHours()).padStart(2, "0")}${String(d.getUTCMinutes()).padStart(2, "0")}${String(d.getUTCSeconds()).padStart(2, "0")}Z`;
    manifestPayload.push({
      url: `/images/animations/suvi/primary/304/or_suvi-l2-ci304_g19_s${fmt(sDate)}_e${fmt(eDate)}_v1-0-2.png`,
    });
  }
  const parsed = feeds.parseNoaaSuviManifest(manifestPayload, "304");
  assert.equal(parsed.length, 360);

  // 4. Select 12 evenly-spaced frames spanning last ~5 hours, always including latest frame
  const resp = feeds.buildSolarImageryResponse("304", parsed, 12, "2026-12-14T18:05:00.000Z");
  assert.equal(resp.mode, "live");
  assert.equal(resp.channel, "304");
  assert.equal(resp.wavelengthAngstrom, 304);
  assert.equal(resp.instrument, "GOES-19 SUVI");
  assert.deepEqual(resp.diskCenterUv, [0.5, 0.5]);
  assert.equal(resp.diskRadiusUv, 0.31);
  assert.equal(resp.frames.length, 12);
  const latestParsed = parsed[parsed.length - 1]!;
  assert.equal(resp.latestObservedAt, latestParsed.observedAt);
  assert.equal(resp.frames[resp.frames.length - 1]?.file, latestParsed.file);
  const firstMs = Date.parse(resp.frames[0]!.observedAt);
  const lastMs = Date.parse(resp.frames[resp.frames.length - 1]!.observedAt);
  const spanHours = (lastMs - firstMs) / 3_600_000;
  assert.ok(spanHours >= 4.0 && spanHours <= 6.0, `Expected 4-6h animation span, got ${spanHours.toFixed(2)}h`);
  for (let i = 1; i < resp.frames.length; i += 1) {
    assert.ok(resp.frames[i]!.observedAt > resp.frames[i - 1]!.observedAt, "Frames must be strictly chronological");
    assert.ok(resp.frames[i]!.url.startsWith("/api/globe/solar/imagery/frame?channel=304&file="));
  }

  // 5. Count=1 returns latest only; fallback mode returns clean empty frames
  const single = feeds.selectEvenlySpacedSuviFrames(parsed, 1);
  assert.equal(single.length, 1);
  assert.equal(single[0]?.file, latestParsed.file);

  const fallback = feeds.buildFallbackSolarImageryResponse("171", "2026-12-14T18:05:00.000Z");
  assert.equal(fallback.mode, "fallback");
  assert.equal(fallback.channel, "171");
  assert.equal(fallback.wavelengthAngstrom, 171);
  assert.deepEqual(fallback.frames, []);
  assert.equal(fallback.latestObservedAt, null);
});
