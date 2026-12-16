# PACT v2.3 Profile: Seam Exchange (`pact.seam-exchange/v0.1`)

> **Status: DRAFT.** Additive profile for PACT v2.3 ([`SPECIFICATION.md`](../SPECIFICATION.md)).
> Not stable, not released, and not yet promoted. Aligned with post-quantum readiness RFC
> [#132](https://github.com/TailorAU/pact/issues/132).

## 1. Purpose and Scope

This profile defines the wire contract, closed JSON Schema 2020-12 envelopes, cryptographic signature
suite, replay protection, Australian residency startup attestation, and fail-closed refusal semantics
for **Fabric-to-Fabric Seam Exchange** (`pact.seam-exchange/v0.1`).

A **Seam** is a bounded, bilateral, time-limited exchange mandate connecting **two distinct Fabrics**
across isolated Looms. It permits structured cross-Fabric queries and release-gated extract delivery
without sharing a database, exposing source blobs or internal identifiers, or introducing any
administrative back door.

Every message defined by this profile:

- Uses a **closed** JSON Schema 2020-12 envelope (`additionalProperties: false`).
- Carries a uniform `signature` object covering the **RFC 8785 (JCS)** canonical JSON of the entire
  message with `signature.sig` removed.
- Enforces **post-quantum-ready signing** (`ML-DSA-87`, NIST FIPS 204, 4,627-byte raw signature
  stored whole without truncation) alongside transitional `ES256`.
- Separates **Seam mandate lifetime** (`1..366` whole days) from **per-message replay TTL**
  (`<= 300` seconds + single-use 128-bit nonce) so the two expiry horizons are never conflated.

## 2. Discovery and Australian Residency Attestation

### 2.1 `GET /.well-known/pact.json`

An implementation supporting this profile MUST advertise `capabilities.seamExchange: true` and
include `regionAttestation` and `cryptography` metadata in its §15.1 Implementation Profile:

```json
{
  "name": "Reference Seam Stand-In",
  "version": "0.1.0",
  "specVersion": "2.3",
  "conformanceLevel": "extended",
  "profiles": ["pact.seam-exchange/v0.1"],
  "capabilities": {
    "seamExchange": true
  },
  "regionAttestation": {
    "countryCode": "AU",
    "configuredRegion": "australiaeast",
    "acceptedRegions": [
      "australiaeast",
      "australiasoutheast",
      "ap-southeast-2",
      "ap-southeast-4",
      "au-sydney",
      "au-melbourne",
      "au-canberra",
      "au-brisbane"
    ],
    "endpoint": "https://loom-alpha.example.test"
  },
  "cryptography": {
    "supportedSignatureAlgs": ["ML-DSA-87", "ES256"],
    "preferredSignatureAlg": "ML-DSA-87",
    "supportedDigestAlgs": ["sha256", "sha384", "sha512"],
    "minimumCryptographicTier": "pq-ready"
  },
  "endpoints": {
    "rest": "https://loom-alpha.example.test/api/pact/v2.3",
    "seamJwks": "https://loom-alpha.example.test/.well-known/pact-seam-jwks.json"
  }
}
```

### 2.2 Fail-Closed Startup Residency Check (`pact_residency_invalid`)

At process startup — **before** binding any network listener or accepting Seam traffic — a server
implementing `pact.seam-exchange/v0.1` MUST validate its configured deployment residency against the
accepted Australian region set:

- `countryCode` MUST equal `"AU"` (exact uppercase match).
- `configuredRegion` (case-insensitive normalized to lowercase) MUST belong to `acceptedRegions`:
  - `australiaeast`
  - `australiasoutheast`
  - `ap-southeast-2`
  - `ap-southeast-4`
  - `au-sydney`
  - `au-melbourne`
  - `au-canberra`
  - `au-brisbane`

If residency validation fails, the server MUST fail closed at startup with error code
`pact_residency_invalid`, MUST explicitly name the configured endpoint and rejected region in the
fault diagnostic, and MUST NOT bind or serve any HTTP route.

### 2.3 `GET /.well-known/pact-seam-jwks.json`

Publishes pinned public verification keys for Seam Exchange peers. Every key entry MUST include
`kid`, `use: "sig"`, `alg` (`"ML-DSA-87"` or `"ES256"`), and `fabric_id` binding the key to a
specific Fabric:

- For `ML-DSA-87`: JSON Web Key with `"kty": "AKP"`, `"alg": "ML-DSA-87"`, and `"pub"` containing
  the unpadded base64url-encoded 2,592-byte raw FIPS 204 public key (optionally accompanied by
  `spki_pem` for OpenSSL 3.5+ interoperability).
- For `ES256`: JSON Web Key with `"kty": "EC"`, `"crv": "P-256"`, `"alg": "ES256"`, and unpadded
  base64url `"x"` and `"y"` coordinates verified to lie on the NIST P-256 curve.

Verifiers MUST resolve `signature.key_id` strictly against pinned peer keys. Unpinned keys, keys
whose `alg` differs from `signature.alg`, or keys not bound to an authorized peer Fabric MUST fail
closed with `envelope_key_mismatch` (HTTP `403`).

## 3. HTTP Endpoints

Implementations of `pact.seam-exchange/v0.1` expose the following nine HTTP endpoints:

| Method | Path | Schema | Purpose |
| --- | --- | --- | --- |
| `GET` | `/.well-known/pact.json` | §15.1 Profile | Advertise `capabilities.seamExchange`, `regionAttestation`, `cryptography`, and endpoints |
| `GET` | `/.well-known/pact-seam-jwks.json` | Seam JWKS | Publish pinned `ML-DSA-87` (`AKP`) and `ES256` (`EC` P-256) verification keys |
| `POST` | `/api/pact/v2.3/seams/propose` | [`seam-lifecycle.json`](../schemas/seam-lifecycle.json) | Propose a bounded Fabric-to-Fabric Seam mandate (`seam.propose`) |
| `POST` | `/api/pact/v2.3/seams/{seam_id}/approve` | [`seam-lifecycle.json`](../schemas/seam-lifecycle.json) | Approve and open a proposed Seam (`seam.approve`) |
| `POST` | `/api/pact/v2.3/seams/{seam_id}/revoke` | [`seam-lifecycle.json`](../schemas/seam-lifecycle.json) | Immediately revoke and close a Seam (`seam.revoke`) |
| `POST` | `/api/pact/v2.3/seams/{seam_id}/queries` | [`seam-query.json`](../schemas/seam-query.json) | Submit a bounded query across an open Seam (`seam.query`) |
| `POST` | `/api/pact/v2.3/seams/{seam_id}/queries/{query_id}/extract-release` | [`seam-extract-release.json`](../schemas/seam-extract-release.json) | Deliver a `HELD` extract across an open Seam (exact 8 fields) |
| `POST` | `/api/pact/v2.3/seams/{seam_id}/queries/{query_id}/gap-receipt` | [`seam-gap-receipt.json`](../schemas/seam-gap-receipt.json) | Record a signed gap receipt with zero extract payload |
| `POST` | `/api/pact/v2.3/seams/{seam_id}/queries/{query_id}/variation-opened` | [`seam-variation-opened.json`](../schemas/seam-variation-opened.json) | Signal `status: "variation_opened"` with zero internal details |

Path parameters `{seam_id}` and `{query_id}` MUST exactly match the corresponding `seam_id` and
`query_id` fields inside the signed JSON body. A mismatch MUST fail closed with
`envelope_malformed` (HTTP `400`).

## 4. Closed Message Envelopes and Schemas

All five JSON Schema 2020-12 files live in [`spec/v2.3/schemas/`](../schemas/) and compile cleanly
under AJV draft-2020 with `strict: true` and `additionalProperties: false`.

### 4.1 Uniform `signature` Envelope Object

Every signed message in this profile carries the identical closed `signature` object:

| Field | Type / Constraint | Normative Rule |
| --- | --- | --- |
| `alg` | `"ML-DSA-87"` \| `"ES256"` | Strict algorithm allow-list; bound inside signed canonical JSON |
| `key_id` | string (`1..256`) | Pinned verification key ID in `/.well-known/pact-seam-jwks.json` |
| `hash_alg` | `"sha256"` \| `"sha384"` \| `"sha512"` | Explicit digest algorithm bound inside signed canonical JSON |
| `sig` | base64url (`64..8192` chars) | Unpadded base64url signature over RFC 8785 JCS of message without `signature.sig` |
| `correlation_id` | string (`1..128`) | Audit correlation ID shared across paired sent/received events |
| `nonce` | base64url (`22..128` chars) | Single-use random nonce with at least 128 bits of entropy (`>= 16` raw bytes) |
| `issued_at` | RFC 3339 `date-time` | UTC signing timestamp |
| `expires_at` | RFC 3339 `date-time` | UTC replay expiry (`issued_at < expires_at <= issued_at + 300s`) |

### 4.2 Canonical Signing Input (RFC 8785 JCS)

Across all five message types, the canonical signing input bytes are constructed as follows:

1. Clone the JSON message object.
2. Delete the `sig` member from the `signature` object (keeping `alg`, `key_id`, `hash_alg`,
   `correlation_id`, `nonce`, `issued_at`, and `expires_at` intact).
3. Serialize the resulting JSON object according to **RFC 8785 (JSON Canonicalization Scheme, JCS)**
   and encode as UTF-8 bytes.

Because `alg`, `key_id`, `hash_alg`, `correlation_id`, `nonce`, `issued_at`, `expires_at`, and every
payload property are inside the canonical byte string, an intermediary cannot strip, swap, or
downgrade any header or metadata field without invalidating the signature (`#132` downgrade
prevention).

### 4.3 Message Type Contracts

1. **Lifecycle ([`seam-lifecycle.json`](../schemas/seam-lifecycle.json)):** Closed `oneOf` union of:
   - `seam.propose`: `message_type`, `seam_id`, `local_fabric_id`, `remote_loom_ref`,
     `remote_fabric_ref`, `scope` (JSON object), `term_days` (`1..366`, default `90`),
     `seam_expires_at`, `signature`. `local_fabric_id` MUST NOT equal `remote_fabric_ref`
     (`seam_same_fabric`).
   - `seam.approve`: `message_type`, `seam_id`, `approved_at`, `signature`.
   - `seam.revoke`: `message_type`, `seam_id`, `revoked_at`, `signature`.
2. **Query ([`seam-query.json`](../schemas/seam-query.json)):** Closed 5-field object:
   `message_type: "seam.query"`, `seam_id`, `query_id`, `query_body` (`1..4000` chars), `signature`.
3. **Extract Release ([`seam-extract-release.json`](../schemas/seam-extract-release.json)):**
   Strictly closed to **exact 8 top-level properties** (`minProperties: 8`, `maxProperties: 8`,
   `additionalProperties: false`):
   `seam_id`, `query_id`, `extract_text` (`1..65536` chars), `digest` (lowercase hex matching
   `hash_alg` of UTF-8 `extract_text`), `hash_alg`, `released_at`, `verdict` (`const: "HELD"`), and
   `signature`.
   - **Zero** source blob IDs, chunk IDs, document anchors, internal record IDs, or person IDs are
     permitted anywhere in the schema.
   - Any `verdict` other than `"HELD"` (for example `"LOOSE"`) MUST fail closed with
     `release_gate_not_held` (HTTP `409`).
4. **Gap Receipt ([`seam-gap-receipt.json`](../schemas/seam-gap-receipt.json)):** Strictly closed
   5-field object (`seam_id`, `query_id`, `reason` `1..500` chars, `recorded_at`, `signature`) with
   **zero extract payload**.
5. **Variation Opened ([`seam-variation-opened.json`](../schemas/seam-variation-opened.json)):**
   Strictly closed 4-field object (`seam_id`, `query_id`, `status: "variation_opened"`, `signature`)
   carrying **zero** internal variation details, budgets, schedules, or card IDs.

## 5. Two Distinct Expiry Horizons

Implementations MUST keep the following two expiry horizons strictly separate and MUST NEVER reuse
one threshold in place of the other:

### 5.1 Horizon 1 — Seam Mandate Lifetime (`term_days` and `seam_expires_at`)

- Governs how long an approved Seam remains open for cross-Fabric queries and releases.
- `MAX_EXPIRY_HORIZON_DAYS = 366` (accommodating a full leap year); default is `90` days.
- `term_days` MUST be a positive integer in `[1, 366]`. Fractional values (such as `2.5`), `0`,
  negative values, or values `>= 367` MUST fail closed with `seam_term_invalid` (HTTP `400`).
- `seam_expires_at` MUST be a valid RFC 3339 timestamp strictly in the future at proposal time and
  MUST align to `term_days` whole days (`1..366` days from the proposal timestamp, within +/- 60
  seconds tolerance for clock rounding). Missing, past, or out-of-range `seam_expires_at` values
  MUST fail closed with `seam_term_invalid` (HTTP `400`).
- Once `now >= seam_expires_at`, the Seam is expired: any operational call (`seam.query`,
  `extract-release`, `gap-receipt`, `variation-opened`) MUST fail closed with `seam_not_open`
  (HTTP `409`).

### 5.2 Horizon 2 — Per-Message Replay TTL (`signature.nonce` and `signature.expires_at`)

- Governs short-lived replay protection for a single HTTP message transmission.
- `signature.nonce` MUST be single-use and carry at least **128 bits of random entropy** (at least
  16 decoded bytes / 22 unpadded base64url characters). Shorter nonces fail closed with
  `envelope_malformed` (HTTP `400`).
- `signature.expires_at` MUST be strictly after `signature.issued_at` and at most
  `signature.issued_at + 300 seconds` (`MAX_MESSAGE_TTL_SECONDS = 300`). Envelopes declaring a TTL
  exceeding 300 seconds or `expires_at <= issued_at` MUST fail closed with `envelope_malformed`
  (HTTP `400`).
- When `now >= signature.expires_at`, the verifier MUST reject the message with `pact_expired`
  (HTTP `401` SHOULD; HTTP `400` MAY).
- Verifiers MUST retain seen nonces until at least `signature.expires_at` (and SHOULD only insert a
  nonce after signature verification succeeds, preventing unauthenticated cache-pollution DoS). A
  repeated nonce MUST fail closed with `pact_replayed` (HTTP `409`).

## 6. Algorithm Allow-List and Post-Quantum Signature Storage

### 6.1 Allowed Algorithms

| `signature.alg` | Standard | Raw Signature Length | Base64url Length | Role |
| --- | --- | --- | --- | --- |
| `ML-DSA-87` | NIST FIPS 204 | **4,627 bytes** | **6,170 chars** | Target post-quantum signature suite |
| `ES256` | FIPS 186-5 / RFC 7518 (P-256, IEEE P1363) | **64 bytes** | **86 chars** | Transitional classical suite |

### 6.2 Mandatory Full-Length PQC Storage

`ML-DSA-87` produces an exact **4,627-byte** raw signature (**6,170** unpadded base64url
characters). Implementations, proxies, audit logs, and relational/document stores MUST store the
complete `signature.sig` string without truncation (recommended minimum storage capacity: 8,192
characters, matching the JSON Schema `maxLength: 8192`). Any truncated signature MUST fail
cryptographic verification with `envelope_signature_invalid` (HTTP `401`).

### 6.3 Forbidden Algorithms and Key Checks

- Verifiers MUST reject `none`, `HS256`, `HS384`, `HS512`, `HMAC*`, `Ed25519`, `EdDSA`, `RS256`,
  and any unknown algorithm fail-closed with `envelope_malformed` (HTTP `400`).
- For `ES256`, verifiers MUST validate that the decoded signature is exactly 64 bytes (IEEE P1363
  `r || s`) and that the public key point `(x, y)` lies on NIST P-256
  (`y^2 mod p === (x^3 - 3x + b) mod p`, `0 < x < p`, `0 < y < p`) before accepting the key.
- For `ML-DSA-87`, verifiers MUST validate that the decoded signature is exactly 4,627 bytes before
  invoking FIPS 204 verification.

## 7. Named Refusal Codes (`Appendix A.1` Error Envelope)

All runtime HTTP refusals MUST return the standard PACT `Appendix A.1` error envelope
([`error-response.json`](../schemas/error-response.json)):

```json
{
  "errors": [
    {
      "code": "release_gate_not_held",
      "description": "Extract release refused: verdict must be HELD.",
      "metadata": {
        "seam_id": "seam-001",
        "query_id": "query-001"
      }
    }
  ]
}
```

### 7.1 Normative Refusal Code Registry

| Code | HTTP Status | Condition |
| --- | --- | --- |
| `pact_not_configured` | `503` | PACT Seam Exchange endpoint, pinned keyset, or residency config is missing or disabled |
| `seam_same_fabric` | `400` | `seam.propose` sets `local_fabric_id === remote_fabric_ref` |
| `seam_term_invalid` | `400` | `term_days` is outside integer `1..366` (e.g. `0`, `367`, `2.5`) or `seam_expires_at` is missing, past, or inconsistent with `term_days` |
| `seam_not_open` | `409` | Operation targets an unknown, `proposed`, `revoked`, or mandate-expired (`now >= seam_expires_at`) Seam |
| `release_gate_not_held` | `409` | `seam.extract_release` carries a `verdict` other than `"HELD"` (e.g. `"LOOSE"`) |
| `pact_replayed` | `409` | `signature.nonce` was already consumed within its replay window |
| `pact_expired` | `401` (SHOULD) / `400` (MAY) | Per-message replay TTL elapsed (`now >= signature.expires_at`) |
| `envelope_malformed` | `400` | Invalid JSON, closed-schema violation, extra undeclared field, disallowed `alg`, `< 128`-bit nonce, message TTL `> 300s`, `reason > 500` chars, digest mismatch, or path/body ID mismatch |
| `envelope_key_mismatch` | `403` | `signature.key_id` is not pinned in peer JWKS, does not match key `alg`, or is not authorized for the Seam Fabric |
| `envelope_signature_invalid` | `401` | Cryptographic verification failed over RFC 8785 JCS canonical payload or raw signature byte length invalid |
| `pact_residency_invalid` | Startup fault (no listener bound) | Configured region is outside accepted Australian regions or `countryCode !== "AU"`; diagnostic MUST name the configured endpoint |

### 7.2 Deterministic Verification Order

To avoid masking domain-specific refusal codes behind generic schema errors, verifiers SHOULD
evaluate incoming requests in the following deterministic order:

1. Configuration readiness -> `pact_not_configured` (`503`).
2. JSON parse and object check -> `envelope_malformed` (`400`).
3. Domain gate and proposal invariants:
   - `extract-release`: `verdict !== "HELD"` -> `release_gate_not_held` (`409`).
   - `propose`: invalid `term_days` / `seam_expires_at` -> `seam_term_invalid` (`400`);
     `local_fabric_id === remote_fabric_ref` -> `seam_same_fabric` (`400`).
4. Closed schema validation, algorithm allow-list, nonce entropy (`>= 128` bits), message TTL
   (`0 < expires_at - issued_at <= 300s`), path/body ID match, and extract `digest` check ->
   `envelope_malformed` (`400`).
5. Pinned key resolution and `alg` / Fabric binding -> `envelope_key_mismatch` (`403`).
6. Cryptographic signature verification over RFC 8785 JCS -> `envelope_signature_invalid` (`401`).
7. Per-message expiry (`now >= signature.expires_at`) -> `pact_expired` (`401`).
8. Single-use replay cache check and insert -> `pact_replayed` (`409`).
9. Seam lifecycle state and mandate expiry (`status === "open"` and `now < seam_expires_at`) ->
   `seam_not_open` (`409`).

## 8. Audit Correlation Invariant

Both Fabrics participating in a Seam MUST record immutable local audit events keyed by
`signature.correlation_id` so paired cross-boundary actions can be reconciled without disclosing
private internal IDs:

| Sending Fabric Event | Receiving Fabric Event | Shared Audit Key | Prohibited Leakage |
| --- | --- | --- | --- |
| `seam.proposed` | `seam.proposed` | `seam_id`, `correlation_id` | Internal user/thread IDs |
| `seam.approved` | `seam.approved` | `seam_id`, `correlation_id` | Internal approval workflow IDs |
| `seam.revoked` | `seam.revoked` | `seam_id`, `correlation_id` | Internal reason notes / actors |
| `seam.query.sent` | `seam.query.received` | `seam_id`, `query_id`, `correlation_id` | Counterparty internal card/blob IDs |
| `seam.extract.released` | `seam.extract.received` | `seam_id`, `query_id`, `correlation_id`, `digest` | Source blob, chunk, anchor, or person IDs |
| `seam.gap.sent` | `seam.gap.received` | `seam_id`, `query_id`, `correlation_id` | Extract text or candidate fragments |
| `seam.variation.sent` | `seam.variation.received` | `seam_id`, `query_id`, `correlation_id` | Variation budget, scope details, or card IDs |

## 9. Conformance Suite and Reference Stand-In Server

A zero-dependency Node.js 24+ reference implementation, fixture generator, live HTTP stand-in
server, and full conformance test suite live in [`./seam-exchange/`](./seam-exchange/README.md).

Implementations claiming conformance to `pact.seam-exchange/v0.1` MUST:

1. Validate all five schemas under JSON Schema 2020-12 strict mode.
2. Verify all positive fixtures — including real **4,627-byte `ML-DSA-87`** and **64-byte `ES256`**
   signatures over RFC 8785 JCS.
3. Reject every negative fixture with the exact named refusal code in Section 7.1.
4. Refuse startup with `pact_residency_invalid` naming the endpoint when configured outside the
   accepted Australian region list.
