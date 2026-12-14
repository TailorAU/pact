import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import test from "node:test";
import { isLoopbackOrWsToken, parseCspDirectiveTokens, STAGE4_CSP_TEST_CONFIG } from "../../src/gates/csp-gate.js";
import {
  classifyRouteSecurityTier,
  createGlobeServer,
  GLOBE_TELEMETRY_FEEDS,
  QLD_TELEMETRY_FEEDS,
} from "../../src/server/app.js";
import {
  DEFAULT_IMAGERY_ORIGINS,
  isCanonicalLoopbackHost,
  loadSecurityConfigFromEnv,
  parseGlobeCliArgs,
} from "../../src/server/cli.js";
import { getCompiledPactSchema } from "../../src/slices/pact/index.js";
import { GLOBE_PACKAGE_ROOT } from "../acceptance/gherkin-runner.js";

function assertExternalScriptsOnly(html: string, expectedSrcs: readonly string[]): void {
  const lower = html.toLowerCase();
  assert.equal(lower.includes("<style"), false, "Inline <style> tags are forbidden");
  const expectedLines = expectedSrcs.map((src) => `<script src="${src}" defer></script>`);
  const scriptLines = html
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.toLowerCase().includes("<script") || line.toLowerCase().includes("</script"));
  assert.deepEqual(scriptLines, expectedLines);
}

test("classifyRouteSecurityTier maps exact four security tiers without leaking on multi-slash 404 paths", () => {
  assert.equal(classifyRouteSecurityTier("/"), "default");
  assert.equal(classifyRouteSecurityTier("/api/v1/pact/truth"), "default");
  assert.equal(classifyRouteSecurityTier("/api/globe/graph"), "default");
  assert.equal(classifyRouteSecurityTier("/globe"), "globe");
  assert.equal(classifyRouteSecurityTier("/globe/"), "globe");
  assert.equal(classifyRouteSecurityTier("/globe///"), "default");
  assert.equal(classifyRouteSecurityTier("/globe/system"), "globe");
  assert.equal(classifyRouteSecurityTier("/globe/system/"), "globe");
  assert.equal(classifyRouteSecurityTier("/globe/system///"), "default");
  assert.equal(classifyRouteSecurityTier("/globe/system/nonexistent"), "default");
  assert.equal(classifyRouteSecurityTier("/map"), "globe");
  assert.equal(classifyRouteSecurityTier("/map/"), "globe");
  assert.equal(classifyRouteSecurityTier("/map///"), "default");
  assert.equal(classifyRouteSecurityTier("/favicon.ico"), "default");
  assert.equal(classifyRouteSecurityTier("/globe/embed"), "embed");
  assert.equal(classifyRouteSecurityTier("/globe/embed/"), "embed");
  assert.equal(classifyRouteSecurityTier("/globe/embed///"), "default");
  assert.equal(classifyRouteSecurityTier("/maplibre-gl-worker.js"), "worker");
});

test("Stage 5 live HTTP server serves /, /healthz, /globe, /globe/embed, /maplibre-gl-worker.js, /api/globe/*, HEAD, and hardened 404/405 with four-tier CSP", async () => {
  const validateEnvelope = getCompiledPactSchema(
    "https://pact-spec.dev/schemas/globe/v1/telemetry-envelope.schema.json",
  );
  assert.ok(validateEnvelope, "telemetry-envelope schema must be compiled");

  const server = createGlobeServer({
    securityConfig: STAGE4_CSP_TEST_CONFIG,
    telemetryHandlers: {
      flights: async () => ({
        mode: "live",
        source: "test-adsb-adapter",
        fetchedAt: "2026-12-01T00:00:00Z",
        staleReason: null,
        items: [{ icao: "7c1a2b" }],
      }),
      maritime: async () => {
        throw new Error("simulated upstream outage");
      },
      energy: async () => ({
        mode: "live",
        source: "   ",
        fetchedAt: "+010000-01-01T00:00:00Z",
        staleReason: null,
        items: [],
      }),
      spatial: async () =>
        ({
          mode: "live",
          source: "bigint-test",
          fetchedAt: "2026-12-01T00:00:00Z",
          staleReason: null,
          items: [1n],
        }) as unknown as {
          mode: "live";
          source: string;
          fetchedAt: string;
          staleReason: null;
          items: unknown[];
        },
      "earth-events": async () =>
        null as unknown as {
          mode: "live";
          source: string;
          fetchedAt: string;
          staleReason: null;
          items: unknown[];
        },
    },
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    // 1. GET / and HEAD /
    const rootRes = await fetch(`${base}/`);
    assert.equal(rootRes.status, 200);
    assert.match(rootRes.headers.get("content-type") ?? "", /^text\/html;/);
    const rootHtml = await rootRes.text();
    assert.match(rootHtml, /PACT Globe \(4D\)/);
    assert.doesNotMatch(rootHtml, /<script\b|<style\b/i);

    const headHealth = await fetch(`${base}/healthz`, { method: "HEAD" });
    assert.equal(headHealth.status, 200);
    assert.ok(Number(headHealth.headers.get("content-length") ?? "0") > 0);
    assert.equal(await headHealth.text(), "");

    // 2. GET /healthz
    const healthRes = await fetch(`${base}/healthz`);
    assert.equal(healthRes.status, 200);
    const healthJson = (await healthRes.json()) as {
      status: string;
      stage: number;
      surface: string;
      requirements: { total: number; done: number };
    };
    assert.equal(healthJson.status, "ok");
    assert.equal(healthJson.stage, 5);
    assert.equal(healthJson.surface, "PACT Globe (4D)");
    assert.deepEqual(healthJson.requirements, { total: 40, done: 40 });

    // 3. GET /globe, /globe/, /globe/system, /globe/system/, /map, /map/ (PGB-002) and /favicon.ico (PGB-007)
    for (const p of ["/globe", "/globe/", "/globe/system", "/globe/system/", "/map", "/map/"]) {
      const globeRes = await fetch(`${base}${p}`);
      assert.equal(globeRes.status, 200, `Expected 200 for ${p}`);
      assert.match(globeRes.headers.get("content-type") ?? "", /^text\/html;/);
      const globeCsp = parseCspDirectiveTokens(globeRes.headers.get("content-security-policy") ?? "").directives;
      assert.equal(globeCsp.get("frame-ancestors")?.has("'none'"), true);
      const globeHtml = await globeRes.text();
      assert.match(globeHtml, /PACT Globe \(4D\)/);
      assert.match(globeHtml, /Fabric/);
      if (p.startsWith("/map")) {
        assert.match(globeHtml, /<title>PACT Globe \(4D\)<\/title>/);
        assert.match(globeHtml, /data-default-body="earth"/);
      } else {
        assert.match(globeHtml, /<title>PACT System \(4D\)<\/title>/);
        assert.match(globeHtml, /data-default-body="system"/);
      }
      assertExternalScriptsOnly(globeHtml, ["/assets/globe-app.js"]);
    }

    const favRes = await fetch(`${base}/favicon.ico`);
    assert.equal(favRes.status, 200);
    assert.equal(favRes.headers.get("content-type"), "image/x-icon");
    const favCsp = parseCspDirectiveTokens(favRes.headers.get("content-security-policy") ?? "").directives;
    assert.equal(favCsp.get("frame-ancestors")?.has("'none'"), true);
    assert.equal(favCsp.get("connect-src")?.has("https://tiles.openfreemap.org"), false);
    const favBuf = new Uint8Array(await favRes.arrayBuffer());
    assert.ok(favBuf.byteLength > 22, "Favicon ICO payload must be non-empty");
    assert.deepEqual([...favBuf.slice(0, 6)], [0x00, 0x00, 0x01, 0x00, 0x01, 0x00], "Valid ICO header magic bytes");
    const favHead = await fetch(`${base}/favicon.ico`, { method: "HEAD" });
    assert.equal(favHead.status, 200);
    assert.equal(await favHead.text(), "");

    // 4. GET /globe/embed and /globe/embed/
    for (const p of ["/globe/embed", "/globe/embed/"]) {
      const embedRes = await fetch(`${base}${p}`);
      assert.equal(embedRes.status, 200);
      assert.match(embedRes.headers.get("content-type") ?? "", /^text\/html;/);
      const embedCsp = parseCspDirectiveTokens(embedRes.headers.get("content-security-policy") ?? "").directives;
      assert.equal(embedCsp.get("frame-ancestors")?.has("https://loom.example.test"), true);
      for (const token of embedCsp.get("connect-src") ?? []) {
        assert.equal(isLoopbackOrWsToken(token), false);
      }
      const embedHtml = await embedRes.text();
      assert.match(embedHtml, /data-readonly="true"/);
      assert.match(embedHtml, /data-embed-origins="https:\/\/loom\.example\.test"/);
      assertExternalScriptsOnly(embedHtml, ["/assets/maplibre-gl-csp.js", "/assets/globe-embed.js"]);
      assert.doesNotMatch(embedHtml, /globe-app\.js|teleop|localStorage|sessionStorage|WebSocket/i);
    }

    // 5. GET / HEAD / 405 / traversal 404 on /maplibre-gl-worker.js & all /assets/* browser bundles
    const workerRes = await fetch(`${base}/maplibre-gl-worker.js`);
    assert.equal(workerRes.status, 200);
    assert.match(workerRes.headers.get("content-type") ?? "", /^application\/javascript;/);
    const workerBody = await workerRes.text();
    assert.ok(workerBody.length > 50_000, "Worker route must serve the real built MapLibre CSP worker bundle");
    const workerCsp = parseCspDirectiveTokens(workerRes.headers.get("content-security-policy") ?? "").directives;
    assert.equal(workerCsp.get("connect-src")?.has("https://tiles.openfreemap.org"), true);
    for (const token of workerCsp.get("connect-src") ?? []) {
      assert.equal(isLoopbackOrWsToken(token), false);
    }

    for (const [assetPath, expectedCt] of [
      ["/assets/maplibre-gl-csp.js", /^application\/javascript;/],
      ["/assets/maplibre-gl.css", /^text\/css;/],
      ["/assets/globe.css", /^text\/css;/],
      ["/assets/globe-app.js", /^application\/javascript;/],
      ["/assets/globe-embed.js", /^application\/javascript;/],
    ] as const) {
      const aRes = await fetch(`${base}${assetPath}`);
      assert.equal(aRes.status, 200, `Expected 200 for ${assetPath}`);
      assert.match(aRes.headers.get("content-type") ?? "", expectedCt);
      const text = await aRes.text();
      assert.ok(text.length > 500, `Expected non-empty built bundle for ${assetPath}`);

      const headAsset = await fetch(`${base}${assetPath}`, { method: "HEAD" });
      assert.equal(headAsset.status, 200, `Expected HEAD 200 for ${assetPath}`);
      assert.ok(Number(headAsset.headers.get("content-length") ?? "0") > 500);
      assert.equal(await headAsset.text(), "");

      const postAsset = await fetch(`${base}${assetPath}`, { method: "POST" });
      assert.equal(postAsset.status, 405, `Expected POST 405 for ${assetPath}`);
      assert.equal(postAsset.headers.get("allow"), "GET, HEAD");
    }

    for (const badAssetPath of ["/assets/..%2fpackage.json", "/assets/missing.js", "/assets/globe-app.js/"]) {
      const badRes = await fetch(`${base}${badAssetPath}`);
      assert.equal(badRes.status, 404, `Expected 404 for ${badAssetPath}`);
    }

    // 6. GET /api/globe/graph (full, AU, UNIVERSAL, and invalid query handling)
    const graphRes = await fetch(`${base}/api/globe/graph`);
    assert.equal(graphRes.status, 200);
    const graphJson = (await graphRes.json()) as {
      mode: string;
      terminology: { surfaceName: string; layers: readonly string[] };
      snapshot: { groundNodes: readonly unknown[]; universalAxioms: readonly unknown[]; visibleNodeCount: number };
    };
    assert.equal(graphJson.mode, "reference");
    assert.equal(graphJson.terminology.surfaceName, "PACT Globe");
    assert.ok(graphJson.terminology.layers.includes("Seam"));
    assert.ok(graphJson.snapshot.groundNodes.length >= 1);
    assert.ok(graphJson.snapshot.universalAxioms.length >= 1);

    const graphAu = await fetch(`${base}/api/globe/graph?jurisdiction=AU&asOf=2000-01-01T00:00:00Z`);
    assert.equal(graphAu.status, 200);
    const graphAuJson = (await graphAu.json()) as {
      snapshot: { visibleNodeCount: number };
      edges: readonly unknown[];
      metadata: Record<string, { title: string }>;
    };
    assert.equal(graphAuJson.snapshot.visibleNodeCount, 2);
    assert.equal(Object.keys(graphAuJson.metadata).length, 2);

    const graphAuEarly = await fetch(`${base}/api/globe/graph?jurisdiction=AU&asOf=1999-01-01T00:00:00Z`);
    assert.equal(graphAuEarly.status, 200);
    const graphAuEarlyJson = (await graphAuEarly.json()) as { snapshot: { visibleNodeCount: number } };
    assert.equal(graphAuEarlyJson.snapshot.visibleNodeCount, 1);

    const graphUniversal = await fetch(`${base}/api/globe/graph?jurisdiction=UNIVERSAL`);
    assert.equal(graphUniversal.status, 200);
    const graphUniversalJson = (await graphUniversal.json()) as { snapshot: { universalAxioms: readonly unknown[] } };
    assert.ok(graphUniversalJson.snapshot.universalAxioms.length >= 1);

    const graphBadDate = await fetch(`${base}/api/globe/graph?asOf=not-a-date`);
    assert.equal(graphBadDate.status, 400);

    const graphDup = await fetch(`${base}/api/globe/graph?jurisdiction=AU&jurisdiction=NZ`);
    assert.equal(graphDup.status, 400);

    // 7. All 6 /api/globe/<feed> telemetry routes conform strictly to telemetry-envelope.schema.json
    for (const feed of GLOBE_TELEMETRY_FEEDS) {
      const res = await fetch(`${base}/api/globe/${feed}`);
      assert.equal(res.status, 200, `Expected 200 for /api/globe/${feed}`);
      const payload = (await res.json()) as {
        mode: string;
        source: string;
        staleReason: string | null;
        items: unknown[];
      };
      const isValid: boolean = Boolean(validateEnvelope(payload));
      assert.equal(
        isValid,
        true,
        `Invalid telemetry-envelope for ${feed}: ${JSON.stringify(validateEnvelope.errors)}`,
      );
      if (feed === "flights") {
        assert.equal(payload.mode, "live");
        assert.equal(payload.items.length, 1);
      } else if (feed === "maritime") {
        assert.equal(payload.mode, "degraded");
        assert.equal(payload.staleReason, "upstream_unavailable");
      } else if (feed === "energy") {
        assert.equal(payload.mode, "live");
        assert.equal(payload.source, "pact-globe:energy");
      } else if (feed === "spatial") {
        // BigInt unserializable handler degrades cleanly to 200 degraded instead of crashing 500
        assert.equal(payload.mode, "degraded");
        assert.equal(payload.staleReason, "upstream_unavailable");
      } else if (feed === "earth-events") {
        // Null handler payload degrades cleanly to 200 degraded
        assert.equal(payload.mode, "degraded");
        assert.equal(payload.staleReason, "upstream_invalid_payload");
      } else {
        assert.equal(payload.mode, "reference");
        assert.equal(payload.items.length, 0);
      }
    }

    const feedDup = await fetch(`${base}/api/globe/flights?region=AU&region=NZ`);
    assert.equal(feedDup.status, 400);

    // PG-DATA-04 route aliases: /api/globe/vessels -> maritime, /api/globe/earth -> earth-events
    const vesselsRes = await fetch(`${base}/api/globe/vessels`);
    assert.equal(vesselsRes.status, 200);
    const vesselsJson = (await vesselsRes.json()) as { mode: string; staleReason: string | null };
    assert.equal(Boolean(validateEnvelope(vesselsJson)), true);
    assert.equal(vesselsJson.mode, "degraded");
    assert.equal(vesselsJson.staleReason, "upstream_unavailable");

    const earthAliasRes = await fetch(`${base}/api/globe/earth`);
    assert.equal(earthAliasRes.status, 200);
    const earthAliasJson = (await earthAliasRes.json()) as { mode: string; staleReason: string | null };
    assert.equal(Boolean(validateEnvelope(earthAliasJson)), true);
    assert.equal(earthAliasJson.mode, "degraded");
    assert.equal(earthAliasJson.staleReason, "upstream_invalid_payload");

    // 8. 405 Method Not Allowed on read-only routes
    for (const roPath of [
      "/",
      "/healthz",
      "/favicon.ico",
      "/globe",
      "/globe/system",
      "/map",
      "/globe/embed",
      "/maplibre-gl-worker.js",
      "/api/globe/graph",
      "/api/globe/flights",
      "/api/globe/vessels",
      "/api/globe/earth",
      "/api/globe/weather",
      "/api/globe/infra",
      "/api/globe/solar",
    ]) {
      const mRes = await fetch(`${base}${roPath}`, { method: "POST" });
      assert.equal(mRes.status, 405, `Expected 405 for POST ${roPath}`);
      assert.equal(mRes.headers.get("allow"), "GET, HEAD");
    }

    // 9. 404 PACT §A.1 error emits default CSP (zero privilege leak on /globe///, /map///, or /globe/embed///)
    //    and static description (zero pathname reflection)
    for (const nfPath of [
      "/does-not-exist",
      "/globe///",
      "/globe/system///",
      "/globe/system/nonexistent",
      "/map///",
      "/globe/embed///",
      "/<script>alert(1)</script>",
    ]) {
      const notFound = await fetch(`${base}${nfPath}`);
      assert.equal(notFound.status, 404, `Expected 404 for ${nfPath}`);
      const nfCsp = parseCspDirectiveTokens(notFound.headers.get("content-security-policy") ?? "").directives;
      assert.equal(nfCsp.get("frame-ancestors")?.has("'none'"), true);
      assert.equal(nfCsp.get("connect-src")?.has("https://tiles.openfreemap.org"), false);
      for (const token of nfCsp.get("connect-src") ?? []) {
        assert.equal(isLoopbackOrWsToken(token), false);
      }
      const nfJson = (await notFound.json()) as { errors: { code: string; description: string }[] };
      assert.equal(nfJson.errors[0]?.code, "http.not_found");
      assert.equal(nfJson.errors[0]?.description, "Route not found");
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
});

test("Stage 5 CLI enforces canonical loopback bind defaults, strict flag/port parsing, and --check-only mode", () => {
  assert.equal(isCanonicalLoopbackHost("127.0.0.1"), true);
  assert.equal(isCanonicalLoopbackHost("LOCALHOST"), true);
  assert.equal(isCanonicalLoopbackHost("::1"), true);
  assert.equal(isCanonicalLoopbackHost("[::1]"), true);
  assert.equal(isCanonicalLoopbackHost("[127.0.0.1]"), false);
  assert.equal(isCanonicalLoopbackHost("[localhost]"), false);
  assert.equal(isCanonicalLoopbackHost("0.0.0.0"), false);

  assert.deepEqual(parseGlobeCliArgs(["--host", "[::1]", "--port=8091", "--check-only"], {}), {
    host: "::1",
    port: 8091,
    checkOnly: true,
    allowNonLoopback: false,
  });

  assert.throws(() => parseGlobeCliArgs(["--host", "0.0.0.0"], {}), /Refusing non-loopback/);
  assert.throws(() => parseGlobeCliArgs(["--host", "--check-only", "--allow-non-loopback"], {}), /Invalid --host/);
  assert.throws(() => parseGlobeCliArgs(["--host", "[127.0.0.1]"], {}), /Invalid bracketed IPv6/);
  assert.throws(() => parseGlobeCliArgs(["--host", "[0.0.0.0]", "--allow-non-loopback"], {}), /Invalid bracketed IPv6/);
  assert.throws(() => parseGlobeCliArgs(["--port", "0"], {}), /Invalid --port/);
  assert.throws(() => parseGlobeCliArgs(["--port", "08090"], {}), /Invalid --port/);
  assert.throws(() => parseGlobeCliArgs(["--port", " 8090\n"], {}), /Invalid --port/);
  assert.throws(() => parseGlobeCliArgs(["--port", "70000"], {}), /out-of-range/);
  assert.throws(() => parseGlobeCliArgs(["--unknown-flag"], {}), /Unknown CLI argument/);

  const explicitBind = parseGlobeCliArgs(["--host", "0.0.0.0", "--allow-non-loopback", "--port", "8080"], {});
  assert.equal(explicitBind.host, "0.0.0.0");
  assert.equal(explicitBind.allowNonLoopback, true);

  // PORT environment variable fallback when --port is omitted; explicit --port takes precedence
  assert.equal(parseGlobeCliArgs(["--check-only"], {}).port, 8090);
  assert.equal(parseGlobeCliArgs(["--check-only"], { PORT: "" }).port, 8090);
  assert.equal(parseGlobeCliArgs(["--check-only"], { PORT: "3000" }).port, 3000);
  assert.equal(parseGlobeCliArgs(["--check-only"], { PORT: "65535" }).port, 65535);
  assert.equal(parseGlobeCliArgs(["--check-only", "--port", "8095"], { PORT: "3000" }).port, 8095);
  assert.equal(parseGlobeCliArgs(["--check-only", "--port", "8095"], { PORT: "invalid" }).port, 8095);
  assert.throws(() => parseGlobeCliArgs(["--check-only"], { PORT: "   " }), /Invalid PORT/);
  assert.throws(() => parseGlobeCliArgs(["--check-only"], { PORT: "8090abc" }), /Invalid PORT/);
  assert.throws(() => parseGlobeCliArgs(["--check-only"], { PORT: "-1" }), /Invalid PORT/);
  assert.throws(() => parseGlobeCliArgs(["--check-only"], { PORT: "0" }), /Invalid PORT/);
  assert.throws(() => parseGlobeCliArgs(["--check-only"], { PORT: "65536" }), /out-of-range/);
  assert.throws(() => parseGlobeCliArgs(["--check-only"], { PORT: "70000" }), /out-of-range/);

  const envCfg = loadSecurityConfigFromEnv({
    PACT_EMBED_FRAME_ANCESTORS: "https://loom.example.test, https://partner.example.test",
  });
  assert.deepEqual(envCfg.embedFrameAncestors, [
    "https://loom.example.test",
    "https://partner.example.test",
  ]);
  assert.deepEqual(envCfg.imageryOrigins, DEFAULT_IMAGERY_ORIGINS);
  assert.deepEqual(envCfg.imageryOrigins, [
    "https://gibs.earthdata.nasa.gov",
    "https://cartocdn-gusc.global.ssl.fastly.net",
  ]);

  // Subprocess verification of compiled CLI entrypoint (including effective embed ancestor count & PORT env)
  const cliScript = path.join(GLOBE_PACKAGE_ROOT, "dist", "src", "server", "cli.js");
  const cleanEnv: NodeJS.ProcessEnv = { ...process.env };
  delete cleanEnv["PORT"];

  const okRun = spawnSync(process.execPath, [cliScript, "--check-only", "--port", "8090"], {
    encoding: "utf8",
    env: {
      ...cleanEnv,
      PACT_EMBED_FRAME_ANCESTORS: "https://loom.example.test, http://insecure.example.test, *",
    },
  });
  assert.equal(okRun.status, 0, `Expected CLI --check-only exit 0, stderr=${okRun.stderr}`);
  const verdict = JSON.parse(okRun.stdout.trim()) as {
    status: string;
    checkOnly: boolean;
    port: number;
    embedFrameAncestorsCount: number;
  };
  assert.equal(verdict.status, "ok");
  assert.equal(verdict.checkOnly, true);
  assert.equal(verdict.port, 8090);
  assert.equal(verdict.embedFrameAncestorsCount, 1);

  const envPortRun = spawnSync(process.execPath, [cliScript, "--check-only"], {
    encoding: "utf8",
    env: { ...cleanEnv, PORT: "9092" },
  });
  assert.equal(envPortRun.status, 0, `Expected PORT env CLI exit 0, stderr=${envPortRun.stderr}`);
  const envPortVerdict = JSON.parse(envPortRun.stdout.trim()) as { port: number };
  assert.equal(envPortVerdict.port, 9092);

  const badHostRun = spawnSync(process.execPath, [cliScript, "--host", "0.0.0.0", "--check-only"], {
    encoding: "utf8",
    env: cleanEnv,
  });
  assert.equal(badHostRun.status, 2);
  assert.match(badHostRun.stderr, /Refusing non-loopback/);
});

test("Celestial CSP allowlist: default imagery origins permit Moon & Mars tiles on /globe, /maplibre-gl-worker.js, and /globe/embed with zero leakage to / or WS", async () => {
  const defaultCfg = loadSecurityConfigFromEnv({
    PACT_EMBED_FRAME_ANCESTORS: "https://loom.example.test",
  });
  const server = createGlobeServer({ securityConfig: defaultCfg });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;
    const celestialOrigin = "https://cartocdn-gusc.global.ssl.fastly.net";
    const worldTileOrigin = "https://server.arcgisonline.com";

    const rootCsp = parseCspDirectiveTokens((await fetch(`${base}/`)).headers.get("content-security-policy") ?? "").directives;
    assert.equal(rootCsp.get("connect-src")?.has(celestialOrigin), false);
    assert.equal(rootCsp.get("img-src")?.has(celestialOrigin), false);
    assert.equal(rootCsp.get("connect-src")?.has(worldTileOrigin), false);
    assert.equal(rootCsp.get("img-src")?.has(worldTileOrigin), false);

    for (const route of ["/globe", "/globe/system", "/map", "/maplibre-gl-worker.js", "/globe/embed"]) {
      const res = await fetch(`${base}${route}`);
      assert.equal(res.status, 200);
      const csp = parseCspDirectiveTokens(res.headers.get("content-security-policy") ?? "").directives;
      assert.equal(csp.get("connect-src")?.has(celestialOrigin), true, `Expected ${celestialOrigin} in ${route} connect-src`);
      assert.equal(csp.get("img-src")?.has(celestialOrigin), true, `Expected ${celestialOrigin} in ${route} img-src`);
      assert.equal(csp.get("connect-src")?.has(worldTileOrigin), true, `Expected ${worldTileOrigin} in ${route} connect-src`);
      assert.equal(csp.get("img-src")?.has(worldTileOrigin), true, `Expected ${worldTileOrigin} in ${route} img-src`);
      if (route === "/maplibre-gl-worker.js" || route === "/globe/embed") {
        for (const token of csp.get("connect-src") ?? []) {
          assert.equal(isLoopbackOrWsToken(token), false, `Leaked WS/loopback token ${token} in ${route}`);
        }
      }
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
});

test("Public read-only CORS: wildcard ACAO emitted strictly on public GET/HEAD API & SDK assets, never on HTML shells or POST routes", async () => {
  const clientDistDir = path.join(GLOBE_PACKAGE_ROOT, "dist", "client");
  const createdTempFiles: string[] = [];
  const syntheticAssets: readonly [string, string][] = [
    ["pact-globe-sdk.js", "export function mountPactGlobe() { return null; }\n"],
    ["pact-globe-sdk.js.map", '{"version":3,"sources":[],"mappings":""}\n'],
  ];

  fs.mkdirSync(clientDistDir, { recursive: true });
  for (const [filename, content] of syntheticAssets) {
    const full = path.join(clientDistDir, filename);
    if (!fs.existsSync(full)) {
      fs.writeFileSync(full, content, "utf8");
      createdTempFiles.push(full);
    }
  }

  const server = createGlobeServer({ securityConfig: STAGE4_CSP_TEST_CONFIG });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    // Read-only public endpoints MUST emit Access-Control-Allow-Origin: * and omit Vary: Origin
    for (const corsRoute of [
      "/api/globe/catalog",
      "/api/globe/graph",
      "/api/globe/energy",
      "/api/globe/flights",
      "/api/globe/solar",
      "/api/globe/weather",
      "/api/globe/earth-events",
      "/api/globe/qld",
      "/api/globe/qld/transit",
      "/api/globe/qld/air-quality",
      "/api/globe/qld/emergencies",
      "/api/globe/qld/planning",
      "/api/v1/pact/truth",
      "/assets/globe.css",
      "/assets/pact-globe-sdk.js",
      "/assets/pact-globe-sdk.js.map",
    ]) {
      for (const method of ["GET", "HEAD"] as const) {
        const res = await fetch(`${base}${corsRoute}`, { method });
        assert.equal(res.status, 200, `Expected 200 for ${method} ${corsRoute}`);
        assert.equal(
          res.headers.get("access-control-allow-origin"),
          "*",
          `Expected Access-Control-Allow-Origin: * on ${method} ${corsRoute}`,
        );
        assert.equal(res.headers.get("vary"), null, `Expected clean stateless wildcard without Vary on ${method} ${corsRoute}`);
      }

      // POST on read-only CORS routes must return 405 WITHOUT wildcard CORS
      const postRes = await fetch(`${base}${corsRoute}`, { method: "POST" });
      assert.equal(postRes.status, 405, `Expected 405 for POST ${corsRoute}`);
      assert.equal(
        postRes.headers.get("access-control-allow-origin"),
        null,
        `POST ${corsRoute} must not emit Access-Control-Allow-Origin`,
      );
    }

    // HTML shells, non-SDK bundles, and POST endpoints MUST NOT emit Access-Control-Allow-Origin
    for (const noCorsRoute of [
      "/",
      "/healthz",
      "/globe",
      "/globe/system",
      "/map",
      "/globe/embed",
      "/assets/globe-app.js",
      "/assets/globe-embed.js",
    ]) {
      const res = await fetch(`${base}${noCorsRoute}`);
      assert.equal(res.status, 200, `Expected 200 for ${noCorsRoute}`);
      assert.equal(
        res.headers.get("access-control-allow-origin"),
        null,
        `Unexpected Access-Control-Allow-Origin on ${noCorsRoute}`,
      );
    }

    const verifyPost = await fetch(`${base}/api/v1/pact/seams/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(
      verifyPost.headers.get("access-control-allow-origin"),
      null,
      "POST /api/v1/pact/seams/verify must not emit Access-Control-Allow-Origin",
    );
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    for (const tempFile of createdTempFiles) {
      fs.rmSync(tempFile, { force: true });
    }
  }
});

test("QLD routes and /api/globe/catalog enforce strict query validation, public CORS, nosniff, and safe fallbacks", async () => {
  const server = createGlobeServer({
    securityConfig: STAGE4_CSP_TEST_CONFIG,
    telemetryHandlers: {
      "qld/air-quality": async () => {
        throw new Error("simulated desi outage");
      },
    },
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    // 1. /api/globe/catalog discovery payload
    const catRes = await fetch(`${base}/api/globe/catalog`);
    assert.equal(catRes.status, 200);
    assert.equal(catRes.headers.get("access-control-allow-origin"), "*");
    assert.equal(catRes.headers.get("x-content-type-options"), "nosniff");
    const catalog = (await catRes.json()) as {
      surface: string;
      schemaVersion: string;
      sdk: { moduleUrl: string; stylesheetUrl: string; embedUrl: string };
      feeds: readonly { id: string; path: string; queryParams: readonly string[]; attribution: string; license: string }[];
    };
    assert.equal(catalog.surface, "PACT Globe (4D)");
    assert.equal(catalog.schemaVersion, "1.0");
    assert.equal(catalog.sdk.moduleUrl, "/assets/pact-globe-sdk.js");
    const paths = new Set(catalog.feeds.map((f) => f.path));
    for (const qldFeed of QLD_TELEMETRY_FEEDS) {
      assert.equal(paths.has(`/api/globe/${qldFeed}`), true, `Catalog missing /api/globe/${qldFeed}`);
    }
    assert.equal(paths.has("/api/v1/pact/truth"), true);
    const transitMeta = catalog.feeds.find((f) => f.path === "/api/globe/qld/transit");
    assert.ok(transitMeta?.queryParams.includes("bbox"));
    assert.ok((transitMeta?.license ?? "").includes("CC BY 4.0"));

    // Duplicate query params rejected on catalog & QLD routes
    assert.equal((await fetch(`${base}/api/globe/catalog?a=1&a=2`)).status, 400);
    assert.equal((await fetch(`${base}/api/globe/qld/transit?bbox=152,-28,154,-27&bbox=150,-28,151,-27`)).status, 400);

    // 2. Strict bbox and type validation on /api/globe/qld/transit and /api/globe/qld/planning
    const badBboxTransit = await fetch(`${base}/api/globe/qld/transit?bbox=153,-27,152,-26`);
    assert.equal(badBboxTransit.status, 400);
    assert.equal(badBboxTransit.headers.get("access-control-allow-origin"), "*");
    const badBboxPlan = await fetch(`${base}/api/globe/qld/planning?bbox=not-a-bbox`);
    assert.equal(badBboxPlan.status, 400);
    const badTypePlan = await fetch(`${base}/api/globe/qld/planning?type=invalid`);
    assert.equal(badTypePlan.status, 400);

    // Valid bbox/type passes with reference fallback when handler omitted
    const okPlan = await fetch(`${base}/api/globe/qld/planning?bbox=152.5,-28.0,153.5,-27.0&type=sda`);
    assert.equal(okPlan.status, 200);
    const okPlanJson = (await okPlan.json()) as { mode: string; bbox: number[]; attribution: string; license: string };
    assert.equal(okPlanJson.mode, "reference");
    assert.deepEqual(okPlanJson.bbox, [152.5, -28, 153.5, -27]);
    assert.ok(okPlanJson.license.includes("CC BY 4.0"));

    // Handler exception degrades cleanly to 200 degraded (never 500)
    const degAir = await fetch(`${base}/api/globe/qld/air-quality`);
    assert.equal(degAir.status, 200);
    const degAirJson = (await degAir.json()) as { mode: string; staleReason: string | null; attribution: string };
    assert.equal(degAirJson.mode, "degraded");
    assert.equal(degAirJson.staleReason, "upstream_unavailable");
    assert.ok(degAirJson.attribution.includes("DESI"));

    // 3. Catalog registers all 6 subsurface/site public-truth endpoints
    const ids = new Set(catalog.feeds.map((f) => f.id));
    for (const expectedId of [
      "demTiles",
      "demProfile",
      "imageryMetadata",
      "auGeology",
      "auAquifers",
      "auEnergy",
    ]) {
      assert.equal(ids.has(expectedId), true, `Catalog missing expected feed id '${expectedId}'`);
    }
    assert.equal(paths.has("/api/globe/dem/{z}/{x}/{y}.png"), true);
    assert.equal(paths.has("/api/globe/dem/profile"), true);
    assert.equal(paths.has("/api/globe/imagery/metadata"), true);
    assert.equal(paths.has("/api/globe/au/geology"), true);
    assert.equal(paths.has("/api/globe/au/aquifers"), true);
    assert.equal(paths.has("/api/globe/au/energy"), true);

    // 4. Fallback mode (PACT_LIVE_FEEDS=0 / no handlers) + strict A.1 400/405/413/415 validation on all new endpoints
    const demTileFallback = await fetch(`${base}/api/globe/dem/10/947/593.png`);
    assert.equal(demTileFallback.status, 200);
    assert.equal(demTileFallback.headers.get("content-type"), "image/png");
    assert.equal(demTileFallback.headers.get("cache-control"), "public, max-age=86400");
    assert.equal(demTileFallback.headers.get("x-pact-feed-mode"), "fallback");
    assert.equal(demTileFallback.headers.get("access-control-allow-origin"), "*");
    const pngBytes = new Uint8Array(await demTileFallback.arrayBuffer());
    assert.deepEqual([...pngBytes.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);

    for (const badDemPath of [
      "/api/globe/dem/16/0/0.png",
      "/api/globe/dem/2/4/0.png",
      "/api/globe/dem/2/0/4.png",
      "/api/globe/dem/-1/0/0.png",
      "/api/globe/dem/not-a-tile",
    ]) {
      const bad = await fetch(`${base}${badDemPath}`);
      assert.equal(bad.status, 400, `Expected 400 for ${badDemPath}`);
      const errJson = (await bad.json()) as { errors: readonly { code: string; description: string }[] };
      assert.ok(Array.isArray(errJson.errors) && errJson.errors.length === 1);
      assert.equal(errJson.errors[0]?.code, "dem.invalid_tile");
    }
    assert.equal((await fetch(`${base}/api/globe/dem/10/947/593.png`, { method: "POST" })).status, 405);

    const profFallback = await fetch(`${base}/api/globe/dem/profile?points=152.9,-27.5;153.1,-27.4&samples=8`);
    assert.equal(profFallback.status, 200);
    const profJson = (await profFallback.json()) as { mode: string; samples: readonly { elevationM: number }[]; summary: { sampleCount: number } };
    assert.equal(profJson.mode, "fallback");
    assert.equal(profJson.summary.sampleCount, 8);
    assert.ok(profJson.samples.every((s) => s.elevationM === 0));

    assert.equal((await fetch(`${base}/api/globe/dem/profile`)).status, 400);
    assert.equal((await fetch(`${base}/api/globe/dem/profile?points=152.9,-27.5`)).status, 400);
    assert.equal(
      (
        await fetch(`${base}/api/globe/dem/profile`, {
          method: "POST",
          headers: { "Content-Type": "text/plain" },
          body: "bad",
        })
      ).status,
      415,
    );
    assert.equal(
      (
        await fetch(`${base}/api/globe/dem/profile`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "x".repeat(70 * 1024),
        })
      ).status,
      413,
    );
    assert.equal((await fetch(`${base}/api/globe/dem/profile`, { method: "PUT" })).status, 405);

    const metaFallback = await fetch(`${base}/api/globe/imagery/metadata?lat=-27.47&lon=153.02`);
    assert.equal(metaFallback.status, 200);
    const metaJson = (await metaFallback.json()) as { mode: string; captureDate: string | null; verified: boolean; provider: string };
    assert.equal(metaJson.mode, "fallback");
    assert.equal(metaJson.provider, "Esri World Imagery");
    assert.equal(metaJson.captureDate, null);
    assert.equal(metaJson.verified, false);
    assert.equal((await fetch(`${base}/api/globe/imagery/metadata`)).status, 400);
    assert.equal((await fetch(`${base}/api/globe/imagery/metadata?lat=95&lon=153`)).status, 400);

    const geolFallback = await fetch(`${base}/api/globe/au/geology?format=mesh`);
    assert.equal(geolFallback.status, 200);
    const geolFallbackJson = (await geolFallback.json()) as { mode: string; format: string; count: number; meshes: readonly { vertices: readonly [number, number, number][] }[] };
    assert.equal(geolFallbackJson.mode, "fallback");
    assert.equal(geolFallbackJson.format, "mesh");
    assert.equal(geolFallbackJson.count, 13);
    assert.ok(geolFallbackJson.meshes.every((m) => m.vertices.every((v) => v[2] < 0)));
    assert.equal((await fetch(`${base}/api/globe/au/geology?format=bad`)).status, 400);

    const aqFallback = await fetch(`${base}/api/globe/au/aquifers?basin=GAB`);
    assert.equal(aqFallback.status, 200);
    const aqFallbackJson = (await aqFallback.json()) as { mode: string; count: number };
    assert.equal(aqFallbackJson.mode, "fallback");
    assert.equal(aqFallbackJson.count, 4);
    assert.equal((await fetch(`${base}/api/globe/au/aquifers?bbox=invalid`)).status, 400);

    const energyFallback = await fetch(`${base}/api/globe/au/energy?layer=pipelines`);
    assert.equal(energyFallback.status, 200);
    const energyFallbackJson = (await energyFallback.json()) as { mode: string; nem: unknown; pipelines: readonly { code: string }[] };
    assert.equal(energyFallbackJson.mode, "fallback");
    assert.equal(energyFallbackJson.nem, null);
    assert.equal(energyFallbackJson.pipelines.length, 7);
    assert.equal((await fetch(`${base}/api/globe/au/energy?layer=unknown`)).status, 400);

    // 5. Catalog registers solarImagery + fallback/validation on /api/globe/solar/imagery* (never 500s)
    assert.equal(ids.has("solarImagery"), true, "Catalog missing solarImagery feed");
    assert.equal(paths.has("/api/globe/solar/imagery"), true);

    const solarImgFallback = await fetch(`${base}/api/globe/solar/imagery?channel=304&count=12`);
    assert.equal(solarImgFallback.status, 200);
    assert.equal(solarImgFallback.headers.get("access-control-allow-origin"), "*");
    assert.equal(solarImgFallback.headers.get("x-pact-feed-mode"), "fallback");
    const solarImgJson = (await solarImgFallback.json()) as {
      mode: string;
      channel: string;
      wavelengthAngstrom: number;
      instrument: string;
      diskCenterUv: number[];
      diskRadiusUv: number;
      frames: unknown[];
    };
    assert.equal(solarImgJson.mode, "fallback");
    assert.equal(solarImgJson.channel, "304");
    assert.equal(solarImgJson.wavelengthAngstrom, 304);
    assert.equal(solarImgJson.instrument, "GOES-19 SUVI");
    assert.deepEqual(solarImgJson.diskCenterUv, [0.5, 0.5]);
    assert.equal(solarImgJson.diskRadiusUv, 0.31);
    assert.deepEqual(solarImgJson.frames, []);

    const badChannel = await fetch(`${base}/api/globe/solar/imagery?channel=999`);
    assert.equal(badChannel.status, 400);
    const badChannelErr = (await badChannel.json()) as { errors: readonly { code: string }[] };
    assert.equal(badChannelErr.errors[0]?.code, "solar_imagery.invalid_query");
    assert.equal((await fetch(`${base}/api/globe/solar/imagery`, { method: "POST" })).status, 405);

    const badFrameTraversal = await fetch(`${base}/api/globe/solar/imagery/frame?channel=304&file=..%2Fsecret.png`);
    assert.equal(badFrameTraversal.status, 400);
    const badFrameMismatch = await fetch(
      `${base}/api/globe/solar/imagery/frame?channel=304&file=or_suvi-l2-ci171_g19_s20261214T180000Z_e20261214T180400Z_v1-0-2.png`,
    );
    assert.equal(badFrameMismatch.status, 400);
    const disabledFrame = await fetch(
      `${base}/api/globe/solar/imagery/frame?channel=304&file=or_suvi-l2-ci304_g19_s20261214T180000Z_e20261214T180400Z_v1-0-2.png`,
    );
    assert.equal(disabledFrame.status, 503);
    assert.equal(disabledFrame.headers.get("x-pact-feed-mode"), "fallback");
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
});
