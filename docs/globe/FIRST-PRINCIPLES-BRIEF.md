# First-Principles Requirement Brief & Scope — PACT Globe (`TailorAU/pact`)

> **Bottom line:** Build **PACT Globe** from first principles inside public MIT **`TailorAU/pact`** as the neutral **4D (`X, Y, Z, T`)** live Earth, epistemic truth/consensus graph, and strict `Fabric ↔ Fabric` Seam coordination plane — engineered under the **6-stage clean-room RDX pipeline** (Inventory → Spec + failing `Given/When/Then` tests → Skeleton → cheat-tested Gates → RDX slices with independent Breaker → Cut-over) so any sovereign Loom engine (such as Tailor Engine) or local `.HMAN` node can cite verifiable public truth, verify Seams, embed read-only Globe viewports, and test local robotics under PACT v2.3 §25 human-mandate gates without ever exposing private data.

- **Read this document standalone:** Sections **1–8** require **zero knowledge of any prior codebase, legacy tickets, or internal shorthand**. A fresh engineering session or External Breaker can design, build, and audit PACT Globe directly from §§1–8 plus the machine-validated Stage 2 YAML specifications under [`stage2/spec/requirements/`](stage2/README.md).
- **Stable clause IDs:** Every section uses citable IDs (`PG-MODEL-*`, `PG-UX-*`, `PG-ARCH-*`, `PG-DATA-*`, `PG-M1..M6`, `PG-OUT-*`, `PG-PPI-01..10`, `PG-HOOK-G1..G6`) matching the machine-validated `REQ-PG-*` records and `.feature` acceptance suite.
- **Hard public MIT hygiene rule:** Never hardcode real customer names, private organisation names, cloud provider account/subscription IDs, vendor-only SDK assumptions, or private personal coordinates anywhere in source code, schemas, requirements, tests, or telemetry. Everything jurisdiction- or operator-specific enters through pluggable public datasets or deployment configuration.

---

## 1. Plain-English Mental Model (`PG-MODEL-*`)

**`PG-MODEL-01` (Core Principle):** PACT Globe is the **one neutral, open, public 4D ground** (`X, Y, Z, T`) shared by all sovereign Looms and human `.HMAN` nodes. It combines live physical Earth telemetry (`X, Y, T`) with an auditable epistemic truth & consensus layer (`Z`: legislation, standards, verified claims, universal axioms) and neutral PACT v2.3 protocol verification (Seams and human mandates). **PACT Globe stores zero private enterprise or personal data.**

**`PG-MODEL-02` (The 0D → 4D Hierarchy + Strict Seam):**

```text
4D · PACT GLOBE  (THIS BUILD — TailorAU/pact, public MIT, neutral)
       │          • Live 4D Earth (X, Y, T): basemaps, terrain, aviation, maritime, energy, earth/space/weather
       │          • Epistemic Truth & Consensus (Z): legislation, standards, verified claims, universal axioms
       │          • Neutral Coordination Plane: PACT v2.3 Seam verification & human-mandate contract
       │          • Optional Local-Only Teleop Cockpit (browser -> 127.0.0.1 loopback; zero private egress)
       │
3D · LOOM        (EXTERNAL sovereign tenant cell = ONE enterprise or ONE person's .HMAN)
       │          • Isolated private DB, SSO, master lead, delegations, AI route (NOT stored in PACT Globe)
       │
       ├── 2D · FABRIC  (ONE walled project, site, or standing function inside a Loom)
       │     │           • Physical sites optionally pin to real (X, Y) on PACT Globe
       │     │           • Standing functions anchor to a jurisdiction (zero fake ground pins)
       │     ├── 1D · THREAD  (ONE workstream inside a Fabric)
       │     │     ├── 0D · STRAND  (ONE passive immutable evidence item)
       │     │     └── STITCH       (ONE locked version or human-approved decision)
       │     └── 1D · SEAM  (strict Fabric <-> Fabric bridge across TWO DIFFERENT Looms)
       │                     • Mutually governed by PACT v2.3 proofs; NEVER Fabric <-> whole Loom
       └── 2D · OTHER FABRICS  (strictly unreachable across any Seam)
```

**`PG-MODEL-03` (System Boundary — Three Separate Products):**
1. **PACT + PACT Globe (THIS BUILD — `TailorAU/pact`, public MIT):** Open protocol spec (`spec/v2.3`), CLI, MCP, reference server, **plus** PACT Globe (`globe/`): 4D public Earth + epistemic graph + public citation API + neutral `Fabric ↔ Fabric` Seam verification + optional local loopback robotics teleop.
2. **Sovereign Loom Engines (EXTERNAL — e.g. Tailor Engine, `.HMAN`, third-party implementers):** Own private 3D Loom cells, 2D Fabrics, 1D Threads, 0D Strands, Stitches, SSO, and private Decision Cards. Integrate with PACT Globe strictly via read-only public citation/Seam HTTP APIs (`IPactClient`) and read-only sandboxed iframe embeds (`/globe/embed`).
3. **Sovereign AI Routing Gateways (EXTERNAL — e.g. SOVRGN):** Own model routing, residency receipts, and metering. PACT Globe runs no LLM router or private inference gateway.

**`PG-MODEL-04` (Epistemic & Geographic Honesty):**
- Standards or norms issued by a real body route strictly to that body's verified headquarters (`BIPM → Sèvres`, `ISO/IEC/UN/WHO → Geneva`, `NIST/IEEE/IETF → United States`).
- Truly placeless universal axioms (pure mathematics, physical constants) and multilateral compacts NEVER receive synthetic geographic pins; they live off the ground map by default in a dedicated **Universal Axioms** drawer accessible on every viewport.
- Every node maps its orthogonal `au.tailor.pact/epistemics` consensus state (`proposed`, `open`, `contested`, `aligned`, `verified`) and epistemic tier (`empirical`, `institutional`, `interpretive`, `conjecture`, plus domain refinements `convention`, `practice`, `policy`, `frontier` per `docs/extensions/epistemics.md`) onto deterministic UI badges and matching shader swatches; static fixtures strictly display `reference` badges and NEVER verified-consensus badges.

---

## 2. User & Integrator Experience (`PG-UX-*`)

- **`PG-UX-01` (Public 2D/3D/4D Globe — `/globe`):** Cold visitors open `/globe` with zero sign-in required, toggle between 2D Mercator and 3D spherical Globe projections, switch Dark / Satellite / Light basemaps with custom WebGL2 4D orbs and shortest-path arcs always rendered cleanly above opaque tiles, scrub effective time `T` (including pre-1900 legislation) and restore `Live (All T)` in one click, inspect Universal Axioms, search entities by coordinate/ID/name, and share reproducible `#gv` URLs.
- **`PG-UX-02` (Read-Only Sandboxed Embed Viewport — `/globe/embed`):** External Loom engines embed `/globe/embed` inside a sandboxed `<iframe>` floating window (e.g. a Fabric Workspace UI viewport) with zero cookies, zero credentials, zero localhost WebSocket bridge, allow-listed `frame-ancestors`, and typed `postMessage` focus/selection events.
- **`PG-UX-03` (Local Robotics Teleop Cockpit — Top-Level `/globe` Only):** Operators optionally open the Teleop Cockpit on top-level `/globe` (never inside `/globe/embed`) to pilot a public sandbox embodiment or connect strictly browser-to-loopback (`ws://127.0.0.1:*` / `ws://localhost:*` / configured TLS relay host allow-list) to a local simulator or hardware bridge. Hardware mode starts fail-closed E-Stop latched and enforces PACT v2.3 §25.7 human authorization (`authorization_proof` per §17.6 layered with structural mandate verification), explicit `estop_release: true` unlatch, Spacebar E-Stop even on focused sliders, 300 ms dead-man cutoff, Euclidean speed limits, lookahead geofence, and strict Private Local-Frame GPS isolation.
- **`PG-UX-04` (Zero-Overlap Multi-Viewport Responsiveness):** Desktop (`1440×900`), narrow desktop (`1040×900`), and mobile (`390×844`) render with `0 px` overlap across header, mode pill, drawers, 4D dock (automatically hidden when Teleop Cockpit is open), utility bar, date popover, and zoom/coordinate badge.

---

## 3. Architecture & Trust Boundaries (`PG-ARCH-*`, `PG-DATA-*`)

```text
┌────────────────────────────────────────────────────────────────────────────┐
│ Top-Level Browser (/globe: frame-ancestors 'none')                         │
│   ├── MapLibre Dedicated Worker (/maplibre-gl-worker.js: tile-only CSP)    │
│   ├── Read-Only Embed (/globe/embed: allow-listed iframe, NO teleop WS)    │
│   └── Optional Local Teleop WS (browser -> 127.0.0.1:8098 ONLY; no cloud)  │
└──────────────────────────┬─────────────────────────────────────────────────┘
                           │ Public HTTPS Read-Only APIs (zero tenant data)
┌──────────────────────────▼─────────────────────────────────────────────────┐
│ PACT Globe Server (Stateless Public Edge / Container · MIT)                │
│  • M1 Epistemic 4D Graph & Citation Resolver (/api/v1/pact/*)              │
│  • M2 Map/WebGL2 + Worker CSP + Read-Only Embed (/globe, /globe/embed)     │
│  • M3 Pluggable Public Telemetry Adapters (streaming byte caps + cache)    │
│  • M4 PACT v2.3 Seam Manifest Verifier (strict Fabric <-> Fabric)          │
│  • M5 Embodiment-Agnostic Local Teleop Protocol & Python Bridge (local)    │
│  • M6 Responsive HUD & Multi-Viewport Gates                                │
└────────────────────────────────────────────────────────────────────────────┘
```

- **`PG-DATA-01` (Zero Private Data Persistence):** PACT Globe stores ONLY public datasets (open legislation, standards, public citations, neutral Seam manifests containing opaque IDs and cryptographic proofs, and ephemeral bounded in-memory telemetry caches). No private Loom document, user PII, or personal `.HMAN` record is ever persisted.
- **`PG-DATA-02` (Bounded Memory & Streaming Reads):** Every outbound telemetry fetch uses streaming byte caps (`readBoundedBytes`), bounded PKZIP decompression (`maxOutputLength`, EOCD/ZIP64/encryption/`.csv` validation), namespaced caches (`maxEntries` + `maxBytes`), quantized spatial keys, single-flight coalescing, and stale-grace preservation across upstream outages.
- **`PG-DATA-03` (Four-Tier CSP Isolation):**
  1. Default routes (`/`): strict `'self'` with zero map tile or WebSocket wildcards.
  2. `/globe`: `frame-ancestors 'none'`, explicit allow-listed tile hosts + loopback WS + configured TLS relay allow-list (never blanket `wss:`).
  3. `/maplibre-gl-worker.js`: least-privilege tile/font/sprite HTTPS hosts only (`data: blob:` + 4 tile hosts; zero `ws:`/`wss:`/localhost).
  4. `/globe/embed`: read-only tile hosts only + configured `frame-ancestors` allow-list (default `'none'`); zero `ws:`/`wss:`/localhost; zero teleop UI mounted; zero cookie or `localStorage` access.
- **`PG-DATA-04` (API Route Namespace Split):**
  - **`/api/v1/pact/*`** serves versioned PACT protocol & public epistemic truth endpoints (`/api/v1/pact/truth`, `/api/v1/pact/citations/:id`, `/api/v1/pact/seams/verify`).
  - **`/api/globe/*`** serves public live Earth telemetry adapters (`/api/globe/flights`, `/api/globe/vessels`, `/api/globe/energy`, `/api/globe/earth`, `/api/globe/weather`, `/api/globe/satellites`, `/api/globe/infra`, `/api/globe/spatial`).

---

## 4. The Six Build Modules (`PG-M1`–`PG-M6`)

| ID | Module | Clean-Room Deliverable |
|---|---|---|
| **`PG-M1`** | **4D Epistemic Coordinate Graph & Truth Layer** | `X, Y, Z, T` graph engine, real authority HQ routing (`\b` word-boundary rules), Universal Axioms off-map drawer, honest epistemic statuses & live filtered stats, `T` scrubber with `Live (All T)` reset, overview cluster readability. |
| **`PG-M2`** | **2D/3D MapLibre + WebGL2 + Embed Viewport** | Modular vertical-slice map & WebGL2 custom layer (top ordering after basemap swaps, normalized Globe→Mercator Z math, shortest-path antimeridian arcs, `ndcZ` depth picking, clean `webglcontextlost` recovery), dedicated worker CSP, and read-only `/globe/embed` iframe viewport. |
| **`PG-M3`** | **Pluggable Public Telemetry Adapters** | Uniform `PublicTelemetryAdapter` port (`live | degraded | reference`), bounded namespaced stale-grace cache, pure `Promise.any` ADS-B race, binary-safe synchronous `arraybuffer` AIS WS decode, pluggable jurisdiction energy dispatch pack (NER Clause 3.9.3 reference pack), parallel DB/XML/orbit hardening. |
| **`PG-M4`** | **PACT v2.3 Protocol & Strict Seam Verification** | Versioned `IPactClient` HTTP contract (`/api/v1/pact/truth`, `/api/v1/pact/citations/:id`, `/api/v1/pact/seams/verify`), strict `Fabric ↔ Fabric` Seam manifest verifier rejecting `Fabric ↔` whole Loom descriptors, aligned with `spec/v2.3/schemas/*.json`. |
| **`PG-M5`** | **Local Teleop Cockpit & PACT §25 Bridge** | Embodiment-agnostic teleop profiles (`unitree-h1` reference profile), PACT §25 fail-closed hardware gate, `isStalePreReleaseEstop` (`&&`, `< 450 ms`), explicit `estop_release: true` unlatch edge, pre-telemetry hold, `wsRef` safe teardown, 300 ms dead-man Python bridge, CSWSH Origin/token lock, lookahead geofence, Euclidean speed clamp, and Private Local-Frame GPS isolation. |
| **`PG-M6`** | **Responsive Multi-Viewport HUD & Hygiene Gates** | Zero-overlap HUD across `1440×900`, `1040×900`, and `390×844`, keyboard modifier hygiene, accessible modals & touch targets, strict URL hash sanitization, and Stage 4 cheat-tested gates emitting JSON fault packets `{req_id, file, line, expected, actual}`. |

---

## 5. Explicit Anti-Scope (`PG-OUT-*`)

1. **No private Loom/Fabric tenant database, SSO login, or enterprise document storage** (owned by external Loom engines).
2. **No LLM router, inference proxy, or AI metering/billing ledger** (owned by external SOVRGN / AINK).
3. **No real customer names, private site names, cloud account IDs, or credentials** anywhere in `TailorAU/pact`.
4. **No teleop WebSocket actuation inside `/globe/embed` iframes** (strictly top-level `/globe` only).
5. **No fake geographic pins for placeless axioms or multilateral treaties.**

---

## 6. Measurable Go-Live PPIs & Release Gates (`PG-PPI-01`–`PG-PPI-10`)

| Clause | Category | Pass Condition |
|---|---|---|
| **`PG-PPI-01`** | **Worker & Basemap Tiles** | `/maplibre-gl-worker.js` serves least-privilege tile CSP with `0` worker CSP blocks; all 3 basemaps (`dark`, `satellite`, `light`) render coastlines/tiles beneath the WebGL2 4D layer. |
| **`PG-PPI-02`** | **Feed Latency & Bounds** | Live aviation endpoint p95 `<= 2.0 s`; spatial truth endpoint p95 `<= 1.0 s`; every upstream read capped (`<= 16 MiB` streaming, PKZIP inflate `<= 32 MiB`); `0` OOM/negative-cache regressions. |
| **`PG-PPI-03`** | **Epistemic Integrity** | `0` placeless universal axioms pinned on ground map by default; `100%` of authority-HQ test cases resolve accurately; `0` static datasets labelled verified consensus; `T` scrubber restores `Live (All T)` in `1` click. |
| **`PG-PPI-04`** | **Private Local-Frame Boundary** | `0` private bridge `lat`/`lon` or local camera URLs transmitted to public URLs, `#gv` hash, tile servers, or public APIs during live session, disconnect, unexpected WS drop, or cockpit close. |
| **`PG-PPI-05`** | **PACT §25 & E-Stop Safety** | `100%` fail-closed hardware boot; `0` unattested `mandate_id` transmissions; `0` routine 20 Hz heartbeats unlatching observer/hardware E-Stop; `<= 300 ms` dead-man actuator zero callback; `0` CSWSH non-allow-listed origins accepted. |
| **`PG-PPI-06`** | **Strict Seam Verification** | `100%` rejection of `Fabric ↔` whole-Loom Seam manifests and invalid/unattested PACT v2.3 proofs; `0` private Fabric content stored on PACT Globe. |
| **`PG-PPI-07`** | **Read-Only Embed Isolation** | `/globe/embed` mounts `0` teleop WebSocket hooks, sets `0` cookies, forbids localhost `connect-src`, and enforces configured `frame-ancestors`. |
| **`PG-PPI-08`** | **Responsive Zero-Overlap** | `0 px` HUD overlap and `0` app console errors at `1440×900`, `1040×900`, and `390×844` (including date popover and mobile Universal Axioms trigger). |
| **`PG-PPI-09`** | **Public MIT Hygiene** | `0` real customer names, secret-looking tokens, cloud account IDs, or private addresses across the entire repository; cheat-tested hygiene gate fails on deliberate violations. |
| **`PG-PPI-10`** | **Independent Breaker Closure** | `100%` of Stage 2 `.feature` acceptance tests pass; `0` open `STOPS IT` findings from an independent External Breaker at the exact pinned commit SHA and file hashes before Stage 6 cut-over. |

---

## 7. Future-Proofing Seams Locked on Day 1 (`PG-HOOK-G1`–`G6`)

- **`PG-HOOK-G1` (`PublicTelemetryAdapter`):** Uniform typed feed adapter returning `{ mode: "live" | "degraded" | "reference", items, fetchedAt, source }` so new open datasets plug in without editing core routes.
- **`PG-HOOK-G2` (`JurisdictionPack`):** Pluggable legislation, energy market, and authority-HQ packs loaded via configuration (keeping national specifics out of core schemas).
- **`PG-HOOK-G3` (`IPactClient` Public Truth & Seam API):** Stable versioned HTTP contract (`/api/v1/pact/*`) for any external sovereign Loom engine's PACT client port and local Seam projection registry.
- **`PG-HOOK-G4` (`EmbedBridgeMessage`):** Versioned, schema-validated `postMessage` contract between `/globe/embed` and allow-listed host Fabric Workspaces (`flyTo`, `selectEntity`, `setLayers`, outbound `ready`), enforcing strict `event.origin` and `event.source === window.parent` checks with explicit `targetOrigin` (never `'*'`).
- **`PG-HOOK-G5` (`EmbodimentProfile`):** Pluggable local robotics kinematic & safety profile interface (`unitree-h1` first reference profile; quadruped/arm/drone profiles attach cleanly).
- **`PG-HOOK-G6` (`GateFaultPacket`):** Standardized JSON fault packet `{ req_id, file, line, expected, actual }` emitted by every Stage 2 and Stage 4 validator.

---

## 8. Open Decisions (Non-Blocking for Stage 3 Skeleton)

1. **Public Read-Only Storage Backend:** Ship Stage 5 PACT Globe public truth index on PostgreSQL (`pgvector`/FTS) or static signed JSON snapshot + optional PostgreSQL adapter?
2. **Embed `frame-ancestors` Allow-List:** Configure allowed Loom workspace origins via environment variable (`PACT_EMBED_FRAME_ANCESTORS`) defaulting to `'none'` when unset (fail-closed)?
3. **Jurisdiction Pack Packaging:** Keep open Australian reference energy/legislation pack in `globe/packs/au-public/` as a clean-room plugin module?
4. **Stage 6 Cut-Over Trigger:** Cut over public `pact.tailor.au/globe` & `/map` to `TailorAU/pact` only after `0` open `STOPS IT` External Breaker sign-off and parity verification against the frozen legacy prototype baseline?
