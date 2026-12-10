# PACT Globe (`globe/`) — Clean-Room RDX Package

> **Bottom line:** Clean-room Stage 3–4 package for **PACT Globe (4D)** inside public MIT `TailorAU/pact` ([#96](https://github.com/TailorAU/pact/issues/96)): strict TypeScript vertical-slice ports, JSON Schema 2020-12 contracts referencing `spec/v2.3/schemas/`, cheat-tested security/privacy/CSP/Seam/PACT §25 fault-packet gates (`src/gates/`, `tests/gates/`, `tools/run-gates.mjs`), local loopback teleop bridge skeleton, architecture boundary tests, and a SHA-256-pinned red-first Gherkin acceptance harness wired directly to [`../docs/globe/stage2/acceptance/`](../docs/globe/stage2/acceptance/).

## Layout

- `schemas/` — Versioned JSON Schema 2020-12 envelopes for public truth, canonical citations, strict cross-Loom `Fabric <-> Fabric` Seam verification (referencing `spec/v2.3/schemas/authorization-proof.json`, `mandate.json`, and `error-response.json`), `/globe/embed` `postMessage`, and uniform `live | degraded | reference` telemetry responses.
- `src/ports/` — Vendor-neutral TypeScript interfaces (`epistemic-graph`, `telemetry-adapter`, `pact-client`, `embodiment-profile`, `security-policy`, `embed-bridge`).
- `src/gates/` — Reusable Stage 4 fault-packet gate evaluators (`csp-gate`, `privacy-gate`, `pact25-gate`, `seam-gate`) emitting canonical `{req_id, file, line, expected, actual}` JSON fault packets.
- `src/slices/` — Vertical-slice modules (`graph`, `map`, `feeds`, `pact`, `teleop`, `ux`, `security`); `REQ-PG-XSEC-002` is live and promoted to `done-reqs.txt` (`1/40`), with the remaining 39 requirements red-pending for Stage 5 slices.
- `src/server/` — Clean-room Node HTTP server routing skeleton (`/`, `/globe`, `/globe/embed`, `/maplibre-gl-worker.js`, `/api/globe/*`, `/api/v1/pact/*`).
- `bridge/` — Optional browser-to-loopback Python 3.12 teleop bridge skeleton (`policy.py`, `server.py`).
- `tools/run-gates.mjs` — Unified Stage 4 gate runner (`npm run gates`) enforcing hygiene, all cheat-tested gates, schemas, architecture boundaries, and BDD finish-line invariants.
- `tests/` — Cheat-tested Stage 4 gates (`gates/`), schema compilation & negative-vector tests (`schemas/`), architecture boundary gates (`architecture/`), and the wired red-first Stage 2 Gherkin acceptance runner (`acceptance/`).

## Commands

```bash
cd globe
npm ci
npm run typecheck
npm test
npm run gates
npm run acceptance:report
```

## Fabric Overlay Host & `mountPactGlobe(el, config)` SDK

PACT Globe ships a zero-dependency, public-MIT ESM browser SDK served at `/assets/pact-globe-sdk.js` (and exported via `globe/package.json` `./sdk`) so any authenticated Loom cell or host application can mount the unified single-canvas WebGL2 4D globe directly into a container and compose private local overlays alongside read-only public 4D feeds:

- **DEM Terrain Displacement (`terrarium` & `terrain-rgb`)**: radial quadtree patch displacement with sunlit slope shading + `handle.sampleElevationM(lat, lon)` / `handle.sampleElevationAsync(lat, lon)`.
- **Reactive Overlays Without Remounting**: live `setRasterLayer`, `removeRasterLayer`, `updateOverlays` (GeoJSON Points, LineStrings, Polygons, 3D extruded prisms), `setOverlayVisibility`, `removeOverlay`, `mountModel`, `setModelState`, `removeModel`, and `setTerrainDem` without resetting WebGL2 state.
- **Right-Handed 3D `glTF`/`GLB` Seating**: `parseGlb` + `buildRightHandedEnuMatrix` (`det === +1`, `gl.CCW`) automatically seat `clampToGround` / `relativeToGround` structures onto sampled DEM elevation with zero backface culling.
- **3D Picking & Public 4D Pass-Through**: `onFeatureSelect` & `onFeatureHover` callbacks returning `{ layerId, featureId, kind, properties, lngLat, elevationM }`, plus optional `publicTruthBaseUrl` and `publicFeeds` read-only pass-through.
- **Project-Schedule Mode (`timeline4d`)**: seamless `Live UTC` <-> `Project Schedule` (e.g. `2026-01-01` to `2036-12-31`) scrubber on the `T` bar with clickable `milestone` and `compliance-clash` markers and `visibleFrom`/`visibleUntil` overlay/model window filtering.

### Synthetic Usage Example

```html
<link rel="stylesheet" href="https://pact.tailor.au/assets/globe.css" />
<div id="site-alpha-globe" style="width: 100%; height: 640px;"></div>
<script type="module">
  import { mountPactGlobe } from "https://pact.tailor.au/assets/pact-globe-sdk.js";

  const handle = mountPactGlobe(document.getElementById("site-alpha-globe"), {
    publicTruthBaseUrl: "https://pact.tailor.au",
    initialBody: "earth",
    initialView: { lat: -25.0, lon: 135.0, altitudeKm: 3.5, pitchDeg: 35, bearingDeg: 0 },
    basemap: "satellite",
    publicFeeds: { graph: true, solar: true, energy: true, flights: false },
    terrainDem: {
      urlTemplate: "https://tiles.example.test/dem/{z}/{x}/{y}.png",
      encoding: "terrarium",
      minZoom: 0,
      maxZoom: 14,
      verticalExaggeration: 1.5,
    },
    customRasterLayers: [
      {
        id: "site-alpha-ortho",
        urlTemplate: "https://tiles.example.test/ortho/{z}/{x}/{y}.png",
        bounds: [134.95, -25.05, 135.05, -24.95],
        opacity: 0.85,
        zIndex: 10,
      },
    ],
    geoJsonOverlays: [
      {
        id: "site-alpha-zones",
        visibleFrom: "2026-06-01T00:00:00Z",
        visibleUntil: "2034-12-31T23:59:59Z",
        style: { fillColor: "#38bdf8", strokeColor: "#e0f2fe", opacity: 0.72, extrudeHeightProperty: "heightM" },
        data: {
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              id: "facility-a-footprint",
              properties: { name: "Facility A", heightM: 45 },
              geometry: {
                type: "Polygon",
                coordinates: [[[134.99, -25.01], [135.01, -25.01], [135.01, -24.99], [134.99, -24.99], [134.99, -25.01]]],
              },
            },
          ],
        },
      },
    ],
    models3d: [
      {
        id: "facility-a-model",
        url: "https://assets.example.test/models/facility-a.glb",
        lat: -25.0,
        lon: 135.0,
        altitudeMode: "clampToGround",
        headingDeg: 45,
        scale: 1,
      },
    ],
    timeline4d: {
      mode: "schedule",
      startIso: "2026-01-01T00:00:00Z",
      endIso: "2036-12-31T23:59:59Z",
      initialIso: "2028-03-15T00:00:00Z",
      milestones: [
        { id: "m-phase-1", isoDate: "2027-07-01T00:00:00Z", label: "Phase 1 Commissioning", kind: "milestone" },
        { id: "m-clash-1", isoDate: "2030-09-15T00:00:00Z", label: "Permit Renewal Overlap", kind: "compliance-clash", severity: "critical" },
      ],
    },
    onFeatureSelect: (ev) => console.log("Selected:", ev.layerId, ev.featureId, ev.elevationM),
    onTimelineChange: (isoDate, mode) => console.log("Timeline:", mode, isoDate),
    onMilestoneSelect: (ms) => console.log("Milestone:", ms.id, ms.kind),
  });

  // Live reactive updates without remounting
  handle.setRasterLayer({
    id: "site-alpha-ortho",
    urlTemplate: "https://tiles.example.test/ortho/{z}/{x}/{y}.png",
    opacity: 0.5,
  });
  await handle.setModelState("facility-a-model", { headingDeg: 90, tintColor: "#fbbf24" });
  console.log("Elevation (m):", await handle.sampleElevationAsync(-25.0, 135.0));
</script>
```

## Red-First Discipline

- `tests/acceptance/feature-hashes.tsv` pins the canonical LF SHA-256 digest of all six `.feature` files in `docs/globe/stage2/acceptance/`. Editing a `.feature` file without explicitly updating the pin fails CI.
- `tests/acceptance/done-reqs.txt` lists requirements claimed as implemented (`1 / 40` in Stage 4: `REQ-PG-XSEC-002`). Every listed requirement MUST pass; every unlisted requirement MUST fail red (`NotImplementedSliceError` or failing assertion) so nothing can silently pass vacuously.
