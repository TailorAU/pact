# PACT Globe (`globe/`) — Clean-Room RDX Package

> **Bottom line:** Clean-room Stage 3 skeleton for **PACT Globe (4D)** inside public MIT `TailorAU/pact` ([#96](https://github.com/TailorAU/pact/issues/96)): strict TypeScript vertical-slice ports, JSON Schema 2020-12 contracts referencing `spec/v2.3/schemas/`, local loopback teleop bridge skeleton, architecture boundary tests, and a SHA-256-pinned red-first Gherkin acceptance harness wired directly to [`../docs/globe/stage2/acceptance/`](../docs/globe/stage2/acceptance/).

## Layout

- `schemas/` — Versioned JSON Schema 2020-12 envelopes for public truth, canonical citations, strict cross-Loom `Fabric <-> Fabric` Seam verification (referencing `spec/v2.3/schemas/authorization-proof.json`, `mandate.json`, and `error-response.json`), `/globe/embed` `postMessage`, and uniform `live | degraded | reference` telemetry responses.
- `src/ports/` — Vendor-neutral TypeScript interfaces (`epistemic-graph`, `telemetry-adapter`, `pact-client`, `embodiment-profile`, `security-policy`, `embed-bridge`).
- `src/slices/` — Vertical-slice stubs (`graph`, `map`, `feeds`, `pact`, `teleop`, `ux`, `security`) throwing `NotImplementedSliceError` until Stage 5 RDX slices land.
- `src/server/` — Clean-room Node HTTP server routing skeleton (`/`, `/globe`, `/globe/embed`, `/maplibre-gl-worker.js`, `/api/globe/*`, `/api/v1/pact/*`).
- `bridge/` — Optional browser-to-loopback Python 3.12 teleop bridge skeleton (`policy.py`, `server.py`).
- `tests/` — Schema compilation & negative-vector tests (`schemas/`), architecture boundary gates (`architecture/`), and the wired red-first Stage 2 Gherkin acceptance runner (`acceptance/`).

## Commands

```bash
cd globe
npm ci
npm run typecheck
npm test
npm run acceptance:report
```

## Red-First Discipline

- `tests/acceptance/feature-hashes.tsv` pins the canonical LF SHA-256 digest of all six `.feature` files in `docs/globe/stage2/acceptance/`. Editing a `.feature` file without explicitly updating the pin fails CI.
- `tests/acceptance/done-reqs.txt` lists requirements claimed as implemented (`0 / 40` in Stage 3). Every listed requirement MUST pass; every unlisted requirement MUST fail red (`NotImplementedSliceError` or failing assertion) so nothing can silently pass vacuously.
