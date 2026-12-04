# PACT Globe (4D) — Hardened Multi-Stage Production Container
# Build from repository root so spec/v2.3/schemas/*.json are included cleanly:
#   docker build -f globe/Dockerfile -t pact-globe:latest .

FROM node:22-alpine AS builder
WORKDIR /app

# Install dependencies with deterministic lockfile
COPY globe/package.json globe/package-lock.json ./globe/
RUN npm --prefix globe ci

# Copy frozen PACT v2.3 schemas and PACT Globe sources, build server + strict-CSP browser bundles
COPY spec/v2.3/schemas ./spec/v2.3/schemas
COPY globe ./globe
RUN npm --prefix globe run build \
 && npm --prefix globe prune --omit=dev

# ── Runtime Layer (non-root, read-only /app, zero devDependencies, zero bundled pkg managers) ──
FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=8090

# Strip base-image package managers from runtime layer so unreferenced package-manager
# trees (e.g. bundled npm/tar, yarn, corepack) never ship into production images. Self-verifying assertions.
RUN rm -rf /usr/local/lib/node_modules/npm \
           /usr/local/lib/node_modules/corepack \
           /usr/local/bin/npm \
           /usr/local/bin/npx \
           /usr/local/bin/corepack \
           /usr/local/bin/yarn \
           /usr/local/bin/yarnpkg \
           /opt/yarn-* \
 && if command -v npm >/dev/null 2>&1; then echo "npm still present after strip" >&2; exit 1; fi \
 && if command -v npx >/dev/null 2>&1; then echo "npx still present after strip" >&2; exit 1; fi \
 && if command -v corepack >/dev/null 2>&1; then echo "corepack still present after strip" >&2; exit 1; fi \
 && if command -v yarn >/dev/null 2>&1; then echo "yarn still present after strip" >&2; exit 1; fi \
 && node --version

RUN addgroup --system --gid 1001 pactglobe \
 && adduser --system --uid 1001 --ingroup pactglobe --no-create-home pactglobe

# Keep immutable application code, client bundles, and frozen schemas root-owned (read-only to pactglobe)
COPY --from=builder --chown=root:root /app/spec/v2.3/schemas ./spec/v2.3/schemas
COPY --from=builder --chown=root:root /app/globe/schemas ./globe/schemas
COPY --from=builder --chown=root:root /app/globe/package.json ./globe/package.json
COPY --from=builder --chown=root:root /app/globe/node_modules ./globe/node_modules
COPY --from=builder --chown=root:root /app/globe/dist/src ./globe/dist/src
COPY --from=builder --chown=root:root /app/globe/dist/client ./globe/dist/client

USER pactglobe
EXPOSE 8090

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "const raw=process.env.PORT||'8090';const p=/^[1-9]\\d{0,4}$/.test(raw)&&Number(raw)<=65535?raw:'';if(!p)process.exit(1);fetch('http://127.0.0.1:'+p+'/healthz',{signal:AbortSignal.timeout(4000)}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

CMD ["node", "/app/globe/dist/src/server/cli.js", "--host", "0.0.0.0", "--allow-non-loopback"]
