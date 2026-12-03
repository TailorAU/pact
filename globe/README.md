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

## Red-First Discipline

- `tests/acceptance/feature-hashes.tsv` pins the canonical LF SHA-256 digest of all six `.feature` files in `docs/globe/stage2/acceptance/`. Editing a `.feature` file without explicitly updating the pin fails CI.
- `tests/acceptance/done-reqs.txt` lists requirements claimed as implemented (`1 / 40` in Stage 4: `REQ-PG-XSEC-002`). Every listed requirement MUST pass; every unlisted requirement MUST fail red (`NotImplementedSliceError` or failing assertion) so nothing can silently pass vacuously.
