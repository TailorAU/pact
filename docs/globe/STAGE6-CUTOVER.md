# PACT Globe (4D) — Stage 6 Cut-Over & Rollback Runbook

> **Bottom line:** Deploy the hardened clean-room `globe/Dockerfile` container from public MIT `TailorAU/pact` behind the production `pact.tailor.au/globe` endpoint **only after** an independent External Breaker session signs off with `0` open `STOPS IT` findings and a local `PACT_GATE=1` deny-name hygiene scan passes with `0` faults. Keep the legacy host live and frozen until every post-deploy verification check below passes.

---

## 1. Mandatory Pre-Cutover Gates

All four gates must be green on the exact release commit SHA before shifting any production traffic:

1. **Automated CI & Gates (`0` faults, `40/40` requirements green):**

   ```bash
   npm --prefix globe ci
   npm --prefix globe run typecheck
   npm --prefix globe test
   npm --prefix globe run gates
   npm --prefix globe run acceptance:report
   python3 -B -m unittest discover -s globe/bridge -p "test_*.py" -v
   ```

2. **Public MIT Hygiene Gate with Private Deny-List (`0` faults):**

   ```bash
   PACT_GATE=1 PACT_NAMES_FILE=/path/to/private-names.txt \
     python3 -B docs/globe/stage2/tools/validate.py \
       --extra-scan docs/pact-stack-architecture.svg docs/PACT_FAMILY.md globe
   ```

3. **Hardened Container Build & Local Smoke Test:**

   ```bash
   docker build -f globe/Dockerfile -t pact-globe:release .
   docker run --rm -d --name pact-globe-smoke -p 127.0.0.1:8090:8090 \
     -e PACT_EMBED_FRAME_ANCESTORS="https://app.example.test" \
     pact-globe:release
   for _ in $(seq 1 20); do curl -fsS http://127.0.0.1:8090/healthz && break; sleep 0.5; done
   docker rm -f pact-globe-smoke
   ```

4. **Independent External Breaker Sign-Off:** Fresh independent Breaker session reproduces checks 1–3, audits HTTP CSP, cross-Loom Seam verification, PACT §25 teleop boundaries, and multi-viewport Chrome rendering, and records `0` open `STOPS IT` findings on the tracking issue.

---

## 2. Production Runtime Configuration

All tenant- and environment-specific settings are injected strictly via environment variables (zero secrets required for public read-only operation):

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `8090` | Listening TCP port (`1..65535`); validated strictly on boot |
| `PACT_EMBED_FRAME_ANCESTORS` | *(empty → `'none'`)* | Comma-separated HTTPS parent origins permitted to iframe `/globe/embed` |
| `PACT_TILE_ORIGINS` | `https://tiles.openfreemap.org` | Comma-separated HTTPS map vector/raster tile origins |
| `PACT_IMAGERY_ORIGINS` | `https://gibs.earthdata.nasa.gov` | Comma-separated HTTPS satellite imagery origins |
| `PACT_TELEOP_RELAY_ORIGINS` | *(empty)* | Optional comma-separated explicit `wss://` relay origins for `/globe` (zero blanket `wss:`) |
| `PACT_RADAR_ALLOWED_HOSTS` | `tilecache.rainviewer.com` | Comma-separated allow-listed HTTPS weather radar hostnames |
| `PACT_LIVE_FEEDS` | `1` (`true`) | Set `0` or `false` to disable outbound public telemetry fetches and serve reference envelopes only |

Container runtime guarantees enforced by `globe/Dockerfile`:

- Runs as unprivileged user `pactglobe` (UID/GID `1001`, `--no-create-home`) with `/app` application files and frozen schemas owned `root:root` (read-only at runtime).
- Zero devDependencies (`typescript`, `esbuild`) and zero base-image package managers (`npm`, `npx`, `corepack`, `yarn`) in the runtime image.
- Built-in exec-form `/healthz` `HEALTHCHECK` using Node's native `fetch` with explicit `AbortSignal.timeout(4000)`.

---

## 3. Cut-Over Execution & Post-Deploy Verification

1. Deploy `pact-globe:release` to the target container host with production `PORT` and `PACT_EMBED_FRAME_ANCESTORS`.
2. Verify the new revision directly before switching production DNS / ingress:
   - `GET /healthz` returns HTTP `200` with `{"status":"ok","stage":5,"surface":"PACT Globe (4D)","requirements":{"total":40,"done":40}}`.
   - `GET /globe` returns HTTP `200` with `frame-ancestors 'none'` and zero blanket `wss:` in `Content-Security-Policy`.
   - `GET /globe/embed` returns HTTP `200` with configured `frame-ancestors` and zero `ws://` / `localhost` / `127.0.0.1` in `connect-src`.
   - `GET /maplibre-gl-worker.js` returns HTTP `200` (`application/javascript`), configured tile and imagery origins only, zero `ws://` / `localhost`.
   - `GET /api/globe/graph` and `GET /api/v1/pact/truth` return HTTP `200` JSON with `X-Content-Type-Options: nosniff`.
   - `GET /globe///` and `GET /globe/embed///` return HTTP `404` with default restrictive CSP and static `"Route not found"` body.
3. Verify live rendered `/globe` in Chrome across `1440x900`, `1040x900` (4D dock open and Teleop Cockpit open), and `390x844` (UTC date popover and Axioms drawer):
   - `0` console errors, `0` CSP violations, `0` DOM `.pg-surface` overlaps, `0 px` horizontal overflow.
4. Shift production ingress for `/globe`, `/globe/embed`, `/maplibre-gl-worker.js`, `/assets/*`, `/api/globe/*`, and `/api/v1/pact/*` to the new container.
5. Soak for 24 hours with zero 5xx spikes or CSP regression alerts.

---

## 4. Rollback & Legacy Retirement

- **Immediate Rollback:** Repoint ingress back to the frozen legacy deployment if any post-deploy check in §3 fails (`< 2 min` rollback because the legacy container stays untouched and warm during cut-over).
- **Legacy Retirement:** Only after §3 and the 24-hour soak succeed with zero regressions, archive the frozen legacy repository and decommission its container revision.
