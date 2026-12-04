import assert from "node:assert/strict";
import net from "node:net";
import type { AddressInfo } from "node:net";
import test from "node:test";
import {
  evaluateCspAndUrlGate,
  isLoopbackOrWsToken,
  parseCspDirectiveTokens,
  STAGE4_CSP_TEST_CONFIG,
} from "../../src/gates/csp-gate.js";
import { classifyRouteSecurityTier, createGlobeServer } from "../../src/server/app.js";
import * as map from "../../src/slices/map/index.js";
import * as security from "../../src/slices/security/index.js";

test("M2 XSEC-001 & XSEC-003: real slices/security passes Stage 4 evaluateCspAndUrlGate with 0 faults", () => {
  const faults = evaluateCspAndUrlGate(
    {
      buildRouteSecurityHeaders: security.buildRouteSecurityHeaders,
      validateExternalEntityUrl: security.validateExternalEntityUrl,
      validateLocalCameraUrl: security.validateLocalCameraUrl,
      validateRadarHostUrl: security.validateRadarHostUrl,
    },
    "globe/src/slices/security/csp-and-urls.ts",
  );
  assert.deepEqual(faults, [], `Stage 4 CSP/URL gate faults: ${JSON.stringify(faults)}`);
});

test("M2 XSEC-001 live HTTP server emits exact four-tier CSP headers on /, /globe, /maplibre-gl-worker.js, and /globe/embed", async () => {
  const server = createGlobeServer({ securityConfig: STAGE4_CSP_TEST_CONFIG });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    const rootRes = await fetch(`${base}/`);
    const globeRes = await fetch(`${base}/globe`);
    const workerRes = await fetch(`${base}/maplibre-gl-worker.js`);
    const embedRes = await fetch(`${base}/globe/embed`);

    const rootCsp = parseCspDirectiveTokens(rootRes.headers.get("content-security-policy") ?? "").directives;
    const globeCsp = parseCspDirectiveTokens(globeRes.headers.get("content-security-policy") ?? "").directives;
    const workerCsp = parseCspDirectiveTokens(workerRes.headers.get("content-security-policy") ?? "").directives;
    const embedCsp = parseCspDirectiveTokens(embedRes.headers.get("content-security-policy") ?? "").directives;

    assert.equal(rootCsp.get("connect-src")?.has("https://tiles.openfreemap.org"), false);
    assert.equal(globeCsp.get("frame-ancestors")?.has("'none'"), true);
    assert.equal(workerCsp.get("connect-src")?.has("https://tiles.openfreemap.org"), true);
    assert.equal(embedCsp.get("frame-ancestors")?.has("https://loom.example.test"), true);

    for (const token of workerCsp.get("connect-src") ?? []) {
      assert.equal(isLoopbackOrWsToken(token), false);
    }
    for (const token of embedCsp.get("connect-src") ?? []) {
      assert.equal(isLoopbackOrWsToken(token), false);
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
});

test("M2 MAP-001: continuous bounded Z elevation across zoom 0..17 including 11..12 blend band", () => {
  let prev = map.computeNormalizedScreenAltitude(2, 0);
  assert.ok(prev > 0 && Number.isFinite(prev));
  for (let z = 0.5; z <= 17; z += 0.5) {
    const curr = map.computeNormalizedScreenAltitude(2, z);
    assert.ok(Number.isFinite(curr) && curr > 0);
    const ratio = Math.max(curr / prev, prev / curr);
    assert.ok(ratio <= 1.25, `Zoom ${z} ratio ${ratio} exceeded smooth bound`);
    prev = curr;
  }
  assert.equal(map.computeNormalizedScreenAltitude(0, 11.5), 0);
  assert.equal(map.computeNormalizedScreenAltitude(Number.NaN, 11.5), 0);
});

test("M2 MAP-002 & MAP-003: basemap layer top ordering, VAO restoration, and WebGL context-loss recovery", () => {
  const dark = map.orderCustomLayerAfterBasemap(["bg", "dark-vector", "pact-4d-layer", "labels"], "pact-4d-layer");
  assert.equal(dark.orderedLayers.at(-1), "pact-4d-layer");
  assert.equal(dark.orderedLayers.filter((id) => id === "pact-4d-layer").length, 1);
  assert.equal(dark.vaoRestored, true);

  const satellite = map.orderCustomLayerAfterBasemap(["bg", "satellite-raster"], "pact-4d-layer");
  assert.equal(satellite.orderedLayers.at(-1), "pact-4d-layer");

  const recovered = map.recoverWebGlContextLoss(3, 2);
  assert.equal(recovered.activeLayerCount, 1);
  assert.equal(recovered.clearedTimers, 2);
  assert.equal(recovered.consoleErrors, 0);
});

test("M2 MAP-004: dedicated worker CSP allows tile hosts and strips injected WS/loopback/wildcard entries", () => {
  const headers = map.buildWorkerCspHeaders({
    tileOrigins: ["https://tiles.openfreemap.org", "ws://127.0.0.1:8765", "*", "https://localhost:8443"],
    imageryOrigins: ["https://gibs.earthdata.nasa.gov", "http://127.0.0.1:9000"],
    teleopRelayOrigins: ["wss://relay.example.test"],
    embedFrameAncestors: ["https://loom.example.test"],
    radarAllowedHosts: ["tilecache.rainviewer.com"],
  });
  const { directives, duplicates } = parseCspDirectiveTokens(headers["Content-Security-Policy"]);
  assert.deepEqual(duplicates, []);
  const connectSrc = directives.get("connect-src") ?? new Set<string>();
  assert.equal(connectSrc.has("https://tiles.openfreemap.org"), true);
  assert.equal(connectSrc.has("https://gibs.earthdata.nasa.gov"), true);
  for (const token of connectSrc) {
    assert.equal(isLoopbackOrWsToken(token), false, `Worker leaked WS/loopback token ${token}`);
    assert.notEqual(token, "*");
  }
});

test("M2 MAP-005: /globe/embed postMessage validates parent source, exact origin, inbound schema, and explicit targetOrigin", () => {
  const parentWin = { role: "parent" };
  const otherWin = { role: "spoof" };
  const policy = { allowedParentOrigins: ["https://loom.example.test"] };

  const flyOk = map.handleEmbedPostMessage(
    { origin: "https://loom.example.test", source: parentWin, data: { type: "flyTo", lon: 151.2, lat: -33.86, zoom: 10 } },
    parentWin,
    policy,
  );
  assert.equal(flyOk.accepted, true);
  assert.equal(flyOk.outbound?.targetOrigin, "https://loom.example.test");
  assert.equal(flyOk.outbound?.payload.type, "ready");

  const selectOk = map.handleEmbedPostMessage(
    { origin: "https://loom.example.test", source: parentWin, data: { type: "selectEntity", entityId: "bipm-si-9" } },
    parentWin,
    policy,
  );
  assert.equal(selectOk.accepted, true);
  assert.equal(selectOk.outbound?.payload.type, "entitySelected");

  // Reject untrusted origin, null origin, non-parent source, extra keys, teleopCmd, or outbound-only payload
  for (const badEvent of [
    { origin: "https://evil.example.test", source: parentWin, data: { type: "setLayers", layers: ["epistemic"] } },
    { origin: "null", source: parentWin, data: { type: "setLayers", layers: ["epistemic"] } },
    { origin: "https://loom.example.test", source: otherWin, data: { type: "setLayers", layers: ["epistemic"] } },
    { origin: "https://loom.example.test", source: parentWin, data: { type: "teleopCmd", vx: 0.3 } },
    { origin: "https://loom.example.test", source: parentWin, data: { type: "ready", version: "1.0" } },
    { origin: "https://loom.example.test", source: parentWin, data: { type: "flyTo", lon: 151, lat: -33, zoom: 10, extra: true } },
    { origin: "https://loom.example.test", source: parentWin, data: { type: "setLayers", layers: ["epistemic", "epistemic"] } },
  ]) {
    assert.equal(map.handleEmbedPostMessage(badEvent, parentWin, policy).accepted, false);
  }
});

test("M2 MAP-006 & MAP-007: zero idle WebGL draws, shortest-path antimeridian arc (87 deg), and ndcZ foreground picking", () => {
  assert.equal(map.measureIdleWebGlDrawCount(5000, false), 0);
  assert.ok(map.measureIdleWebGlDrawCount(5000, true) > 0);

  const pacific = map.generateAntimeridianArcAndPick(151, -122, [
    { id: "clipped-near", ndcZ: -1.1 },
    { id: "clipped-far", ndcZ: 1.05 },
    { id: "back-orb", ndcZ: 0.72 },
    { id: "front-orb", ndcZ: 0.18 },
  ]);
  assert.equal(pacific.maxDeltaLonDeg, 87);
  assert.equal(pacific.pickedId, "front-orb");

  const emptyPick = map.generateAntimeridianArcAndPick(0, 10, [{ id: "nan", ndcZ: Number.NaN }]);
  assert.equal(emptyPick.pickedId, null);

  // Non-finite arc endpoints must yield 0 delta instead of fabricating a Prime-Meridian arc
  const badArc = map.generateAntimeridianArcAndPick(Number.NaN, 151, [{ id: "ok", ndcZ: 0.1 }]);
  assert.equal(badArc.maxDeltaLonDeg, 0);
  assert.equal(badArc.pickedId, "ok");

  // Huge zDepth must stay finite (never overflow to Infinity)
  const cappedAlt = map.computeNormalizedScreenAltitude(Number.MAX_VALUE, 12);
  assert.ok(Number.isFinite(cappedAlt) && cappedAlt > 0);
});

test("M2 regression: CSP origin sanitizers reject wildcards, CSP injection, trailing dots, paths, HTTP non-loopback, and IPv6-mapped loopback", () => {
  const poisonedConfig = {
    tileOrigins: [
      "https://tiles.openfreemap.org",
      "https://*",
      "https://*.example.test",
      "https://.",
      "https://tiles.openfreemap.org.",
      "https://evil.example'unsafe-inline'",
      "https://tiles.openfreemap.org/path",
      "https://[::ffff:127.0.0.1]:8443",
      "https://[::ffff:0.0.0.0]:8443",
      "https://[::127.0.0.1]:8443",
    ],
    imageryOrigins: ["https://gibs.earthdata.nasa.gov", "https://gibs.earthdata.nasa.gov?x=1"],
    teleopRelayOrigins: ["wss://relay.example.test", "wss://*", "wss://[::ffff:127.0.0.1]:8765"],
    embedFrameAncestors: [
      "https://loom.example.test",
      "http://unencrypted.example.test",
      "http://localhost:3000",
      "https://*",
      "https://loom.example.test/path",
    ],
    radarAllowedHosts: ["tilecache.rainviewer.com", "tilecache.rainviewer.com."],
  };

  const globeParsed = parseCspDirectiveTokens(
    security.buildRouteSecurityHeaders("globe", poisonedConfig)["Content-Security-Policy"],
  );
  assert.deepEqual(globeParsed.duplicates, []);
  assert.deepEqual([...(globeParsed.directives.get("connect-src") ?? [])].sort(), [
    "'self'",
    "https://gibs.earthdata.nasa.gov",
    "https://tiles.openfreemap.org",
    "ws://127.0.0.1:*",
    "ws://localhost:*",
    "wss://relay.example.test",
  ]);
  assert.deepEqual([...(globeParsed.directives.get("img-src") ?? [])].sort(), [
    "'self'",
    "blob:",
    "data:",
    "http://127.0.0.1:*",
    "http://localhost:*",
    "https://gibs.earthdata.nasa.gov",
    "https://tiles.openfreemap.org",
  ]);
  assert.deepEqual([...(globeParsed.directives.get("frame-ancestors") ?? [])], ["'none'"]);

  for (const workerHeaders of [
    security.buildRouteSecurityHeaders("worker", poisonedConfig),
    map.buildWorkerCspHeaders(poisonedConfig),
  ]) {
    const parsed = parseCspDirectiveTokens(workerHeaders["Content-Security-Policy"]);
    assert.deepEqual(parsed.duplicates, []);
    assert.deepEqual([...(parsed.directives.get("connect-src") ?? [])].sort(), [
      "'self'",
      "blob:",
      "data:",
      "https://gibs.earthdata.nasa.gov",
      "https://tiles.openfreemap.org",
    ]);
    assert.deepEqual([...(parsed.directives.get("img-src") ?? [])].sort(), [
      "'self'",
      "blob:",
      "data:",
      "https://gibs.earthdata.nasa.gov",
      "https://tiles.openfreemap.org",
    ]);
  }

  const embedParsed = parseCspDirectiveTokens(
    security.buildRouteSecurityHeaders("embed", poisonedConfig)["Content-Security-Policy"],
  );
  assert.deepEqual(embedParsed.duplicates, []);
  assert.deepEqual([...(embedParsed.directives.get("connect-src") ?? [])].sort(), [
    "'self'",
    "https://gibs.earthdata.nasa.gov",
    "https://tiles.openfreemap.org",
  ]);
  assert.deepEqual([...(embedParsed.directives.get("frame-ancestors") ?? [])].sort(), [
    "http://localhost:3000",
    "https://loom.example.test",
  ]);

  // Unknown tier fails closed to default CSP
  const unknownTierHeaders = security.buildRouteSecurityHeaders("unknown" as never, STAGE4_CSP_TEST_CONFIG);
  const unknownConnect = parseCspDirectiveTokens(unknownTierHeaders["Content-Security-Policy"]).directives.get("connect-src");
  assert.deepEqual([...(unknownConnect ?? [])], ["'self'"]);
});

test("M2 regression: URL validators reject CRLF, backslash authority, wildcards, numeric IPv4 aliases, and non-default radar ports", () => {
  assert.equal(security.validateExternalEntityUrl("https://www.bipm.org/en\r\n"), false);
  assert.equal(security.validateExternalEntityUrl("https://."), false);
  assert.equal(security.validateExternalEntityUrl("https://*"), false);
  assert.equal(security.validateExternalEntityUrl("https://@www.bipm.org/en"), false);
  assert.equal(security.validateExternalEntityUrl("https://www.bipm.org\\@evil.example/"), false);

  assert.equal(security.validateLocalCameraUrl("http://127.0.0.1:8080/cam.jpg\r\n"), false);
  assert.equal(security.validateLocalCameraUrl("http://127.0.0.1\\@evil.example/cam.jpg"), false);
  assert.equal(security.validateLocalCameraUrl("http://127.0.0.1.:8080/cam.jpg"), false);
  assert.equal(security.validateLocalCameraUrl("http://2130706433:8080/cam.jpg"), false);
  assert.equal(security.validateLocalCameraUrl("http://0x7f000001:8080/cam.jpg"), false);
  assert.equal(security.validateLocalCameraUrl("http://127.1:8080/cam.jpg"), false);

  assert.equal(security.validateRadarHostUrl("https://tilecache.rainviewer.com:8443/v2/radar.png", ["tilecache.rainviewer.com"]), false);
  assert.equal(security.validateRadarHostUrl("https://tilecache.rainviewer.com./v2/radar.png", ["tilecache.rainviewer.com"]), false);
  assert.equal(security.validateRadarHostUrl("https://tilecache.rainviewer.com/v2/radar.png", ["tilecache.rainviewer.com."]), false);
  assert.equal(security.validateRadarHostUrl("https://tilecache.rainviewer.com/v2/radar.png\n", ["tilecache.rainviewer.com"]), false);
});

test("M2 regression: embed postMessage enforces exact serialized origin, plain object own keys, object parent, safe entityId, and +0 normalization", () => {
  const parentWin = { role: "parent" };
  const policy = { allowedParentOrigins: ["https://loom.example.test", "http://unencrypted.example.test"] };

  // Primitive expectedParent rejected
  assert.equal(
    map.handleEmbedPostMessage({ origin: "https://loom.example.test", source: 0, data: { type: "flyTo", lon: 0, lat: 0, zoom: 1 } }, 0, policy).accepted,
    false,
  );
  // Non-exact origin serializations & null rejected
  for (const badOrigin of [
    "https://loom.example.test:443",
    "https://loom.example.test/",
    "https://loom.example.test/path",
    "https://LOOM.example.test",
    "https://loom.example.test\r\n",
    "http://unencrypted.example.test",
    "https://*",
    null as unknown as string,
  ]) {
    assert.equal(
      map.handleEmbedPostMessage({ origin: badOrigin, source: parentWin, data: { type: "flyTo", lon: 0, lat: 0, zoom: 1 } }, parentWin, policy).accepted,
      false,
    );
  }

  // Prototype-inherited type/fields & non-plain object rejected
  const inherited = Object.assign(Object.create({ type: "selectEntity", extra: 1 }), { entityId: "bipm-si-9" });
  assert.equal(map.handleEmbedPostMessage({ origin: "https://loom.example.test", source: parentWin, data: inherited }, parentWin, policy).accepted, false);

  // Whitespace-padded, control-char, and prototype-pollution entityIds rejected
  for (const badId of [" bipm-si-9", "bipm-si-9 ", "bad\nid", "__proto__", "constructor", "prototype"]) {
    assert.equal(
      map.handleEmbedPostMessage({ origin: "https://loom.example.test", source: parentWin, data: { type: "selectEntity", entityId: badId } }, parentWin, policy).accepted,
      false,
    );
  }

  // -0 normalized to +0
  const negZero = map.handleEmbedPostMessage(
    { origin: "https://loom.example.test", source: parentWin, data: { type: "flyTo", lon: -0, lat: -0, zoom: -0, pitch: -0, bearing: -0 } },
    parentWin,
    policy,
  );
  assert.equal(negZero.accepted, true);
  assert.equal(negZero.command?.type, "flyTo");
  if (negZero.command?.type === "flyTo") {
    assert.equal(Object.is(negZero.command.lon, 0), true);
    assert.equal(Object.is(negZero.command.lat, 0), true);
    assert.equal(Object.is(negZero.command.zoom, 0), true);
    assert.equal(Object.is(negZero.command.pitch, 0), true);
    assert.equal(Object.is(negZero.command.bearing, 0), true);
  }
});

test("M2 regression: HTTP server rejects non-origin-form targets, matches worker strictly, and classifies long paths in linear time", async () => {
  assert.equal(classifyRouteSecurityTier("/maplibre-gl-worker.js"), "worker");
  assert.equal(classifyRouteSecurityTier("/maplibre-gl-worker.js/"), "default");
  const startMs = Date.now();
  assert.equal(classifyRouteSecurityTier(`${"/".repeat(25000)}a`), "default");
  assert.ok(Date.now() - startMs < 200, "classifyRouteSecurityTier took too long on long slash path");

  const server = createGlobeServer({ securityConfig: STAGE4_CSP_TEST_CONFIG });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const rawResponse = await new Promise<string>((resolve, reject) => {
      const socket = net.createConnection({ host: "127.0.0.1", port }, () => {
        socket.write("GET //evil.example/globe HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n");
      });
      let chunks = "";
      socket.setEncoding("utf8");
      socket.on("data", (d) => {
        chunks += d;
      });
      socket.on("end", () => resolve(chunks));
      socket.on("error", reject);
    });
    assert.ok(rawResponse.startsWith("HTTP/1.1 400 "), rawResponse.slice(0, 120));
    assert.ok(rawResponse.includes("connect-src 'self'"), rawResponse);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
});
