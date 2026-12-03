import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { classifyRouteSecurityTier, createGlobeServer } from "../../src/server/app.js";

test("classifyRouteSecurityTier maps all four security tiers accurately (including trailing slashes)", () => {
  assert.equal(classifyRouteSecurityTier("/"), "default");
  assert.equal(classifyRouteSecurityTier("/api/v1/pact/truth"), "default");
  assert.equal(classifyRouteSecurityTier("/globe"), "globe");
  assert.equal(classifyRouteSecurityTier("/globe/"), "globe");
  assert.equal(classifyRouteSecurityTier("/globe/embed"), "embed");
  assert.equal(classifyRouteSecurityTier("/globe/embed/"), "embed");
  assert.equal(classifyRouteSecurityTier("/maplibre-gl-worker.js"), "worker");
});

test("Stage 3 HTTP server skeleton serves /healthz 200 and 501 for unimplemented routes", async () => {
  const server = createGlobeServer({
    securityConfig: {
      tileOrigins: [],
      imageryOrigins: [],
      teleopRelayOrigins: [],
      embedFrameAncestors: [],
      radarAllowedHosts: [],
    },
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const healthRes = await fetch(`http://127.0.0.1:${port}/healthz`);
    assert.equal(healthRes.status, 200);
    const healthJson = (await healthRes.json()) as { status: string; stage: number };
    assert.equal(healthJson.status, "skeleton");
    assert.equal(healthJson.stage, 3);

    const embedRes = await fetch(`http://127.0.0.1:${port}/globe/embed`);
    assert.equal(embedRes.status, 501);
    const embedJson = (await embedRes.json()) as { securityTier: string };
    assert.equal(embedJson.securityTier, "embed");
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
});
