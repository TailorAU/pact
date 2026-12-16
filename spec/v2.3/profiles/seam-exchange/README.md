# PACT v2.3 Seam Exchange Reference Suite (`pact.seam-exchange/v0.1`)

Zero-dependency Node.js 24+ reference verifier, in-process HTTP stand-in server, test keypair set,
and positive/negative conformance fixtures for [`../seam-exchange.md`](../seam-exchange.md).

## Contents

| File / Directory | Purpose |
| --- | --- |
| `canonical-jcs.mjs` | RFC 8785 (JCS) canonical JSON serializer and `canonicalSigningBytes()` helper |
| `seam-crypto.mjs` | Native Node 24 `ML-DSA-87` (FIPS 204, exact 4,627-byte signature) and `ES256` (64-byte IEEE P1363 + NIST P-256 on-curve check) sign/verify |
| `seam-verifier.mjs` | Australian residency startup gate, dual-horizon expiry checks, single-use replay cache, Seam state machine, and all 10 named runtime refusal codes |
| `seam-standin-server.mjs` | Runnable in-process `node:http` stand-in server exposing all 9 profile endpoints |
| `test-keys.json` | Public JWKS (`TEST-ONLY — NEVER USE IN PRODUCTION`) for `fabric-alpha` and `fabric-beta` (`ML-DSA-87` + `ES256`) plus separate `unpinned_keys` |
| `test-private-keys.json` | Matching private keys (`TEST-ONLY — NEVER USE IN PRODUCTION`) used only by `generate-fixtures.mjs` |
| `generate-fixtures.mjs` | Fixture generator and `--check` drift + cryptographic verifier |
| `fixtures/` | Committed positive (`01`–`06`) and negative (`07`–`09`) JSON conformance fixtures |
| `test-seam-exchange.mjs` | End-to-end conformance suite (AJV draft-2020 strict validation, raw 4,627-byte `ML-DSA-87` & `ES256` verification, live loopback HTTP stand-in tests, and `--check` drift check) |

## Quick Start (Node.js 24+)

Requires Node.js 24+ (OpenSSL 3.5+ with native `ml-dsa-87` support). No new repository npm
dependencies are required; `test-seam-exchange.mjs` loads `ajv` and `ajv-formats` from `NODE_PATH`,
global npm packages, or an adjacent workspace `node_modules`.

```bash
# Run full conformance test suite (AJV draft-2020 strict + crypto + live HTTP stand-in + drift check)
node spec/v2.3/profiles/seam-exchange/test-seam-exchange.mjs

# Verify committed fixtures have 0 drift and valid 4,627-byte ML-DSA-87 / 64-byte ES256 signatures
node spec/v2.3/profiles/seam-exchange/generate-fixtures.mjs --check

# Start the stand-in server locally on 127.0.0.1:8787 (fails closed if region is non-AU)
node spec/v2.3/profiles/seam-exchange/seam-standin-server.mjs
```

## Building an In-Process Stand-In Server in Any Language

To implement a conformant `pact.seam-exchange/v0.1` peer or test stand-in in Go, Python, Rust,
C#, Java, or TypeScript:

1. **Enforce Australian startup residency fail-closed:** Validate `countryCode === "AU"` and
   `configuredRegion` against the 8 accepted Australian regions before binding a socket; abort with
   `pact_residency_invalid` naming the configured endpoint if invalid.
2. **Load all five closed JSON Schema 2020-12 files** from [`../../schemas/`](../../schemas/):
   - `seam-lifecycle.json`
   - `seam-query.json`
   - `seam-extract-release.json` (exact 8 top-level keys, `verdict === "HELD"`, zero internal/source IDs)
   - `seam-gap-receipt.json`
   - `seam-variation-opened.json`
3. **Implement RFC 8785 (JCS) canonicalization** over the full JSON message with `signature.sig`
   removed so `alg`, `key_id`, `hash_alg`, `correlation_id`, `nonce`, `issued_at`, `expires_at`,
   and all payload fields are cryptographically bound.
4. **Support full-length `ML-DSA-87` signatures:** Allocate at least 8,192 characters for
   `signature.sig` so 4,627-byte FIPS 204 signatures (6,170 unpadded base64url chars) are never
   truncated. Reject `none`, `HS256`/`HMAC*`, `EdDSA`/`Ed25519`, `RS256`, and unpinned keys.
5. **Keep both expiry horizons separate:**
   - Seam mandate lifetime: `term_days` integer `1..366` (default `90`) + `seam_expires_at`
     (`seam_term_invalid` / `seam_not_open`).
   - Per-message replay TTL: single-use `>= 128`-bit `nonce` + `expires_at <= issued_at + 300s`
     (`pact_replayed` / `pact_expired` / `envelope_malformed`).
6. **Verify against `fixtures/01-*.json` through `09-*.json`:** Every positive fixture MUST verify
   and pass HTTP processing; every negative fixture MUST fail with the exact `expected_code` and
   `expected_http_status` recorded in the fixture metadata.
