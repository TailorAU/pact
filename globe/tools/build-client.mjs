#!/usr/bin/env node
/**
 * Builds the strict-CSP browser assets for PACT Globe (4D) into globe/dist/client/:
 *   - maplibre-gl-worker.js  (official strict-CSP MapLibre GL worker)
 *   - maplibre-gl-csp.js     (official strict-CSP MapLibre GL runtime)
 *   - maplibre-gl.css        (official MapLibre GL stylesheet)
 *   - globe.css              (responsive zero-overlap PACT Globe HUD stylesheet)
 *   - globe-app.js           (interactive /globe application bundle)
 *   - globe-embed.js         (strictly read-only /globe/embed bundle — zero teleop/WS/storage)
 *   - pact-globe-sdk.js      (reusable public-MIT ESM Fabric Overlay Host & mountPactGlobe SDK)
 * Also emits globe/dist/sdk/index.js (+ .map) for package "./sdk" exports.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const GLOBE_ROOT = path.resolve(THIS_DIR, "..");
const OUT_DIR = path.join(GLOBE_ROOT, "dist", "client");
const SDK_OUT_DIR = path.join(GLOBE_ROOT, "dist", "sdk");
const MAPLIBRE_DIST = path.join(GLOBE_ROOT, "node_modules", "maplibre-gl", "dist");

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.mkdirSync(SDK_OUT_DIR, { recursive: true });

  const copies = [
    [path.join(MAPLIBRE_DIST, "maplibre-gl-csp-worker.js"), path.join(OUT_DIR, "maplibre-gl-worker.js")],
    [path.join(MAPLIBRE_DIST, "maplibre-gl-csp.js"), path.join(OUT_DIR, "maplibre-gl-csp.js")],
    [path.join(MAPLIBRE_DIST, "maplibre-gl.css"), path.join(OUT_DIR, "maplibre-gl.css")],
    [path.join(GLOBE_ROOT, "src", "client", "globe.css"), path.join(OUT_DIR, "globe.css")],
  ];

  for (const [src, dest] of copies) {
    if (!fs.existsSync(src)) {
      throw new Error(`Missing required browser asset source: ${src}`);
    }
    fs.copyFileSync(src, dest);
  }

  await Promise.all([
    build({
      entryPoints: [path.join(GLOBE_ROOT, "src", "client", "globe-app.ts")],
      outfile: path.join(OUT_DIR, "globe-app.js"),
      bundle: true,
      format: "iife",
      platform: "browser",
      target: ["es2022"],
      sourcemap: false,
      minify: false,
      legalComments: "none",
    }),
    build({
      entryPoints: [path.join(GLOBE_ROOT, "src", "client", "globe-embed.ts")],
      outfile: path.join(OUT_DIR, "globe-embed.js"),
      bundle: true,
      format: "iife",
      platform: "browser",
      target: ["es2022"],
      sourcemap: false,
      minify: false,
      legalComments: "none",
    }),
    build({
      entryPoints: [path.join(GLOBE_ROOT, "src", "client", "sdk.ts")],
      outfile: path.join(OUT_DIR, "pact-globe-sdk.js"),
      bundle: true,
      format: "esm",
      platform: "browser",
      target: ["es2022"],
      sourcemap: true,
      minify: false,
      legalComments: "none",
    }),
    build({
      entryPoints: [path.join(GLOBE_ROOT, "src", "client", "sdk.ts")],
      outfile: path.join(SDK_OUT_DIR, "index.js"),
      bundle: true,
      format: "esm",
      platform: "browser",
      target: ["es2022"],
      sourcemap: true,
      minify: false,
      legalComments: "none",
    }),
  ]);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
