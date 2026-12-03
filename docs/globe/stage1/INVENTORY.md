# PACT Globe — Stage 1 Clean-Room Inventory

> **Bottom line:** This inventory classifies all 40 capabilities of **PACT Globe** (`4D` neutral live Earth + epistemic truth/consensus graph + strict `Fabric <-> Fabric` Seam coordination plane + optional local-only robotics teleop) audited from the frozen 32-file prototype baseline (`~554 KB`), separating **GREEN** clean-room patterns from the **RED** defect blacklist (all 59 findings uncovered across RDX Rounds 1–4) before Stage 2 specification and clean-room rebuild inside public MIT `TailorAU/pact`.

- **Pipeline stage:** Stage 1 of 6 (Inventory → Spec + Failing BDD Tests → Skeleton → Cheat-Tested Gates → RDX Slices → Cut-over).
- **Tracking issue:** [TailorAU/pact#96](https://github.com/TailorAU/pact/issues/96).
- **Hard public MIT hygiene rule:** Zero secrets, zero real customer or organisation names, zero cloud provider account/subscription IDs, and zero private personal coordinates appear anywhere in `TailorAU/pact`. All domain requirements use neutral public references or synthetic placeholders.

---

## 1. Frozen Prototype Baseline Summary (Read-Only Reference)

The live prototype currently serving `pact.tailor.au/globe` and `/map` remains **frozen** until Stage 6 cut-over. An uncapped inventory of its globe surface recorded **32 files (~554 KB)**:

| Area | Baseline Files | Size (bytes) | Structural Assessment |
|---|---:|---:|---|
| UI Monoliths (`GlobeApp`, `GlobeCanvas`, `GlobeHud`, `TeleopCockpit`) | 4 | 255,725 | **Split in Stage 3–5:** four 47–75 KB components coupled camera, network polling, WebGL lifecycle, HUD layout, and WebSocket state machines, driving render storms and effect races. |
| Core Libraries (`loom-coord-graph`, `loom-3d-layer`, `aemo-nem`, `teleop`, `cache`, `layers-catalog`, `url-state`, `sat-propagate`, `map-icons`, `static-infra`, `types`, `au-energy-entities.json`) | 12 | 228,159 | **Port cleanly behind typed interfaces:** epistemic coordinate projection, WebGL2 shaders, NER Clause 3.9.3 parser, PKZIP streaming guard, Euclidean velocity/geofence math, and namespaced stale-grace cache are strong candidates for modular clean-room porting. |
| Public Telemetry API Routes (`flights`, `vessels`, `au-energy`, `earth`, `weather`, `satellites`, `infra`, `loom-spatial`) | 8 | 52,849 | **Refactor to pluggable adapters:** isolate provider-specific parsers behind a uniform `PublicTelemetryAdapter` port with streaming byte limits, single-flight coalescing, and honest `live | degraded | reference` modes. |
| Local Teleop Bridge & Tests (`scripts/teleop_h1_bridge.py`, `test_teleop_h1_bridge.py`) | 2 | 30,366 | **Generalize to embodiment-agnostic adapter:** preserve 300 ms dead-man switch, Origin/token CSWSH lock, single pilot lease, explicit `estop_release` edge, and PACT §25 mandate check while decoupling robot kinematics from one vendor model. |
| Security Headers & Tests (`next.config.ts`, `next.config.test.ts`, `globe.test.ts`, CSS/page/SVG) | 6 | 36,693 | **Harden into Stage 4 cheat-tested gates:** separate document CSP (`/globe`), dedicated worker CSP (`/maplibre-gl-worker.js`), and read-only sandboxed embed CSP (`/globe/embed`). |

---

## 2. Capability Classification Summary (`CAPABILITY-MATRIX.yaml`)

All 40 inventoried capabilities live in [`CAPABILITY-MATRIX.yaml`](CAPABILITY-MATRIX.yaml):

- **`keep` (21):** Core neutral 4D capabilities preserved with clean-room interfaces (epistemic 4D projection, real issuing-body HQs, Universal Axioms separation, honest epistemic badges, `T` scrubber with `Live (All T)` reset, 2D/3D dual projection, WebGL2 layer ordering & picking, WebGL context recovery, dedicated worker tile CSP, bounded stale-grace cache, streaming/PKZIP limits, multi-upstream aviation race, binary-safe maritime WS, parallel spatial/XML/orbit hardening, PACT §25 fail-closed hardware gate, deterministic E-Stop & explicit `estop_release` edge, 300 ms dead-man bridge, Private Local-Frame GPS isolation, responsive zero-overlap HUD, keyboard/a11y/URL hash hygiene, route-scoped CSP & URL validation).
- **`change` (11):** Capabilities materially improved in the clean-room rebuild:
  - Rebrand neutral 4D surface cleanly from legacy naming to **PACT Globe** (`4D`), matching the locked **0D Strand → 1D Thread → 2D Fabric → 3D Loom → 4D PACT Globe + strict `Fabric ↔ Fabric` Seam** hierarchy.
  - Add **read-only sandboxed embed viewport (`/globe/embed`)** so external sovereign Loom engines (e.g. a Fabric Workspace UI's allow-listed iframe viewer) can embed public PACT Globe views with **zero credentials, zero localhost teleop bridge, and zero cross-origin state leakage**.
  - Add **PACT v2.3 Seam & Public Truth API (`IPactClient` contract)** exposing read-only public claims, citations, legislation/standard resolvers, and neutral `Fabric ↔ Fabric` Seam descriptor verification (strictly never `Fabric ↔` whole Loom).
  - Decompose the 4 UI monoliths into clean vertical slices and pluggable telemetry/embodiment adapters.
  - Replace hardcoded Australian-only static fixtures with pluggable jurisdiction packs (keeping open public AU legislation/energy packs as the first reference pack without hardcoding them into core domain schemas).
  - Fix high-density orb clustering (spread or cluster jurisdiction pillars cleanly at overview zoom).
  - Generalize local robotics teleop from single-model naming to pluggable embodiment profiles (`unitree-h1` as first reference profile).
- **`drop` (4):** Capabilities deliberately eliminated in clean-room rebuild:
  - Legacy repo-specific customer/site names, hardcoded internal domain hosts, and non-public database seed scripts.
  - App-wide `wss:` wildcards and mixed document/worker CSP shortcuts.
  - Fake geographic pins for placeless universal axioms or multilateral treaties.
  - Embedded private tenant storage inside PACT Globe (sovereign Loom cells own private data exclusively).
- **`later` (4):** Post-cut-over extensions kept out of initial Stage 5 slices (live cross-Loom multi-hop Seam federation relay, multi-user collaborative globe annotations, live production AIS WebSocket key provisioning, physical hardware bench certification beyond simulated/dry-run verification).

---

## 3. RED Defect Blacklist (59 Lessons from RDX Rounds 1–4 — Must Never Recur)

Every defect below occurred in the prototype and MUST be prevented by a Stage 2 requirement + Stage 4 cheat-tested gate:

| Class | Blacklisted Failure Pattern | Prototype Origin | Clean-Room Prevention Gate |
|---|---|---|---|
| **DEF-PG-01** | Dedicated Web Worker (`/maplibre-gl-worker.js`) inherits strict default `connect-src 'self'`, silently blocking all vector/raster tiles and rendering a pitch-black globe | Round 4 (`R4-1`) | Dedicated `/maplibre-gl-worker.js` CSP rule + Stage 4 CSP gate |
| **DEF-PG-02** | Private Local-Frame GPS/camera coordinates leak from local teleop bridge into React state, Chase Cam, `#gv` URL hash, tile requests, or public APIs on live session, disconnect, or cockpit close | Round 1 (`F-08`), Round 2 (`S-2`) | Ingress clamp to public sandbox origin + hard reset on disconnect/close + Stage 4 privacy-egress gate |
| **DEF-PG-03** | Unattested `mandate_id` transmitted over WebSocket, live `hardware -> sim` target-mode downgrade while connected, or bridge omitting `mandate_attested` / `robot_id` verification | Round 1 (`F-06`), Round 2 (`S-1`) | Fail-closed mandate evaluator on client + bridge + locked mode buttons while busy |
| **DEF-PG-04** | Inverted boolean guard (`\|\|` instead of `&&`) in stale pre-release E-Stop filter causing permanent false-green UI or clearing a real post-release E-Stop | Round 3 (`R3-1`) | Pure `isStalePreReleaseEstop` predicate with strict `< 450ms && cmdTs < releaseTs` + unit/BDD gate |
| **DEF-PG-05** | Routine 20 Hz driving heartbeats (`estop: false`) silently unlatching a secondary observer's `estop_edge` or hardware interlock E-Stop | Round 3 (`R3-2`) | Mandatory explicit `estop_release: true` edge required on bridge to clear latched E-Stop |
| **DEF-PG-06** | Pre-telemetry 0–50 ms connect window sending unconfirmed commands or prematurely nulling `wsRef` before `onclose` (stranding UI `"connected"`) | Round 3 (`R3-3`, `R3-4`) | Hold driving heartbeats & `toggleEstop(false)` until first `teleop.state`; keep `wsRef` intact until `onclose` |
| **DEF-PG-07** | Localhost CSWSH (missing `Origin` allow-list / optional constant-time token check), multi-client fighting, malformed NaN/bool payloads refreshing watchdog, or missing `on_command` zero callback on 300 ms dead-man timeout | Round 1 (`F-05`), Round 2 (`W-6`) | Strict Origin allow-list, single active pilot lease, lookahead geofence in `effective_cmd()`, Euclidean speed cap |
| **DEF-PG-08** | Basemap swap burying custom 3D WebGL2 layer behind opaque tiles, ~35.5M× Globe→Mercator Z explosion, or WebGL context-loss orphaned layer leak | Round 1 (`F-01`, `F-02`), Round 2 (`W-4`) | Re-order custom layer to top after non-diff style reload, normalized projection math, clean context-loss teardown |
| **DEF-PG-09** | Timeline scrubber `T` permanently locking out `Live (All T)`, substring false positives in geo-anchor matching (`"slogan"`, `"majorca"`, `"Lake Victoria"`), or static items mislabelled as verified consensus | Round 1 (`F-03`, `F-04`, `W-04`), Round 2 (`W-5`) | Explicit `Live (All T)` sentinel, `\b` word-boundary + authority HQ rules, strict epistemic badges |
| **DEF-PG-10** | Pure-Node PKZIP bomb (`inflateRawSync` without `maxOutputLength`), unbounded `res.text()`, inverted NER 3.9.3 `INTERVENTION=0/1`, wrong interconnector alias (`V-MNSP1` vs `V-S-MNSP1`), Node 22 binary AIS WS `Blob` race, `Promise.any` loser mutating shared trail store, and cache eagerly deleting expired singletons before `loader()` | Round 1 (`F-09`..`F-13`), Round 2 (`W-R2-01`..`07`), Round 4 (`R4-2`) | Streaming byte caps (`readBoundedBytes`), bounded `maxOutputLength`, exact NER 3.9.3 preference, synchronous `arraybuffer` WS decode, pure `Promise.any` race, stale-grace cache preservation |
| **DEF-PG-11** | Multi-viewport HUD collisions (`1040px` 4D dock overlap, `390px` clipped mode pill / GIBS popover / bottom-bar overlap, inaccessible Universal Axioms on mobile, render storms on idle/hover) | Round 1 (`F-16`), Round 2 (`W-3`, `W-8`, `W-R2-06`) | Responsive viewport budget gates (`1440×900`, `1040×900`, `390×844`), zero overlap assertions, stationary skip |
| **DEF-PG-12** | Public MIT hygiene leak (any real customer name, secret token, cloud account ID, or private coordinate committed into repo, spec, test, or telemetry) | Clean-Room Architecture Ruling | Automated `validate.py` hygiene scan + Stage 4 cheat-tested gate |

---

## 4. Integration Contract with Sovereign Loom Engines

PACT Globe is a **separate, neutral, public 4D system** — never embedded inside a single enterprise's private database:

1. **Read-Only Public Truth & Citation Port (`IPactClient`):** External Loom engines query PACT Globe's open HTTP API (`/api/v1/pact/truth`, `/api/v1/pact/citations/:id`) to resolve public legislation, standards, verified claims, and authority HQs by canonical ID, returning immutable versioned citations with `prev_hash` and RFC 8785 SHA-256 content digests.
2. **Strict `Fabric ↔ Fabric` Seam Descriptor Verification:** PACT Globe verifies neutral Seam manifests (`seam_id`, `local_loom_ref`, `local_fabric_ref`, `remote_loom_ref`, `remote_fabric_ref`, `scope`, `status`, mutual PACT v2.3 authorization proofs) rejecting same-Loom, self-Fabric, or whole-Loom targets without ever storing private Fabric content.
3. **Read-Only Sandboxed Embed Viewport (`/globe/embed`):** External Fabric Workspace UIs may render public 4D Globe layers inside an allow-listed sandboxed `<iframe>` (`/globe/embed`) with zero cookies/storage, zero localhost WebSocket access, and origin-validated `postMessage` events — while the interactive Teleop Cockpit (`/globe`) enforces `frame-ancestors 'none'`.

---

## 5. Sources

- Frozen legacy prototype baseline tree (`32` files, `~554 KB`).
- PACT protocol specifications in this repo: `spec/v2.0/SPECIFICATION.md`, `spec/v2.2/SPECIFICATION.md`, `spec/v2.3/SPECIFICATION.md`, `docs/extensions/epistemics.md`, `docs/PACT_FAMILY.md`.
- RDX Rounds 1–4 empirical findings register (`59` total findings across 4 rounds).
