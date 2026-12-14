# PACT Optional Profile: `PACT-OOB-1` — Compact Out-of-Band Envelope & Framing

> **Status: DRAFT — Open for Public Comment (RFC [#143](https://github.com/TailorAU/pact/issues/143))**
>
> - **Comment window:** Opens **15 December 2026** · Closes **29 December 2026 at 23:59 UTC** (`GOVERNANCE.md` §1(3)).
> - **Target specification line:** Optional profile in `spec/v2.3/`. Frozen specifications (`spec/v2.2/` and `spec/v0.3/`–`spec/v2.0/`) are **not modified**.
> - **Post-quantum posture:** This profile uses classical `ES256` (ECDSA NIST P-256 + SHA-256) and `ECDH-ES+A256GCM` (ECDH NIST P-256 + HKDF-SHA-256 + AES-256-GCM) with explicit algorithm-agility headers (`alg` / `enc`) bound inside signed/authenticated inputs. Post-quantum and hybrid-PQ migration is tracked separately in RFC [#132](https://github.com/TailorAU/pact/issues/132). **This profile makes no quantum-safe claim.**
> - **Normative language:** The key words MUST, MUST NOT, REQUIRED, SHOULD, SHOULD NOT, and MAY in this document are to be interpreted as described in [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119).

---

## 1. Purpose & Scope

Standard PACT transports rely on IP networking, HTTPS/TLS, DNS, and full JSON payloads. When public internet, DNS, or cloud connectivity is unavailable — for example on physically isolated on-premise decision nodes communicating over cellular SMS hardware modems, unlicensed sub-GHz LoRa (such as AU915), licensed narrowband RF, or satellite Short Burst Data (SBD) — operators still require authenticated, replay-resistant, sub-second control-plane coordination and PACT §25 emergency stops.

`PACT-OOB-1` defines a **transport-agnostic, self-authenticating compact binary and ASCII wire profile** so any two independent implementations (.NET, Node.js/TypeScript, Rust, Python, Go, C) produce and verify **byte-for-byte identical** envelopes over bandwidth-constrained, completely untrusted links.

Implementations advertising support for this optional profile set `capabilities.oob1: true` in their `§15.1` Implementation Profile (`/.well-known/pact.json`).

---

## 2. Canonical Wire Serialisation (RFC 8949 Section 4.2)

All `PACT-OOB-1` envelopes and cryptographic inputs MUST be encoded using **RFC 8949 Section 4.2 Deterministic CBOR** ([RFC 8949](https://www.rfc-editor.org/rfc/rfc8949)):

1. **Integer map keys (`1..N`):** Top-level envelope maps and control-plane message body maps MUST use positive unsigned integer keys (`1..N`) for wire compactness.
2. **Shortest-length integer encoding:** Every CBOR integer argument (major types `0`..`5`) MUST use its shortest valid encoding (`0..23` in the initial byte; `24..255` with `0x18`; `256..65535` with `0x19`; `65536..4294967295` with `0x1a`; `>= 4294967296` with `0x1b`).
3. **Definite-length containers only:** Indefinite-length byte strings, text strings, arrays, and maps (additional info `31`) MUST NOT be emitted and MUST be rejected fail-closed.
4. **Byte-wise lexicographic map key ordering (RFC 8949 §4.2.1):** Map entries MUST be ordered by ascending unsigned byte-wise lexicographic order of their canonically encoded CBOR key bytes. Duplicate map keys MUST be rejected fail-closed.
5. **Strict UTF-8:** All text strings (major type `3`) MUST be valid UTF-8.
6. **Zero floating-point numbers and zero semantic tags in signed cores:** CBOR float16 (`0xf9`), float32 (`0xfa`), float64 (`0xfb`), negative zero, and CBOR semantic tags (major type `6`) MUST NOT appear in `PACT-OOB-1` envelopes and MUST be rejected fail-closed.
7. **Zero trailing bytes:** Decoders MUST reject any trailing bytes after the root CBOR item.
8. **Fail-closed canonicality:** Any violation of rules 1–7 MUST fail closed with error code `oob.non_canonical_cbor`.

---

## 3. Envelope Formats

### 3.1 Signed Envelope (`mode = 1`)

A signed `PACT-OOB-1` envelope is a deterministic CBOR map with exact integer keys `1..11` (no missing or additional keys):

| Key | Name | CBOR Type | Constraints |
| --- | --- | --- | --- |
| `1` | `v` | `uint` | MUST be `1` |
| `2` | `mode` | `uint` | MUST be `1` (signed envelope) |
| `3` | `alg` | `tstr` | MUST be `"ES256"` (strict whitelist) |
| `4` | `kid` | `tstr` | Signer key identifier (`1..64` UTF-8 bytes), resolved against locally pinned JWKS |
| `5` | `type` | `uint` | Control-plane message type (`1..6`, see §4) |
| `6` | `seq` | `uint` | Per-`kid` strictly monotonic sequence number (`>= 1`) |
| `7` | `nonce` | `bstr` | Per-message unique nonce (`8..16` bytes) |
| `8` | `iat` | `uint` | Issued-at timestamp, UTC Unix epoch seconds |
| `9` | `exp` | `uint` | Expiry timestamp, UTC Unix epoch seconds (`exp >= iat`) |
| `10` | `body` | `map` | Type-specific canonical CBOR map (see §4) |
| `11` | `sig` | `bstr` | Exact `64`-byte IEEE P1363 ECDSA P-256 signature (`r \|\| s`) |

#### Exact `Sig_structure`

The message signed by `ES256` (ECDSA over NIST P-256 `secp256r1` + SHA-256) is the deterministic CBOR encoding of the 10-element array:

```text
Sig_structure = [
  "PACT-OOB-1-SIG",   ; tstr domain separator
  1,                  ; uint v (envelope[1])
  "ES256",            ; tstr alg (envelope[3])
  kid,                ; tstr (envelope[4])
  type,               ; uint (envelope[5])
  seq,                ; uint (envelope[6])
  nonce,              ; bstr (envelope[7])
  iat,                ; uint (envelope[8])
  exp,                ; uint (envelope[9])
  body                ; map (envelope[10])
]
```

- **Signature encoding:** Fixed **64-byte IEEE P1363 `r || s`** (32-byte big-endian unsigned `r` concatenated with 32-byte big-endian unsigned `s`). Verifiers MUST verify `1 <= r < n` and `1 <= s < n` where `n` is the NIST P-256 subgroup order (`0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551`).
- **Deterministic signing (RECOMMENDED):** Signers SHOULD use [RFC 6979](https://www.rfc-editor.org/rfc/rfc6979) deterministic ECDSA (HMAC-SHA-256) to prevent nonce-reuse key recovery on entropy-constrained hardware and to guarantee reproducible conformance vectors. Verifiers MUST accept any valid IEEE P1363 P-256 signature passing `1 <= r, s < n`.

### 3.2 Optional E2E Encrypted Envelope (`mode = 2`, Sign-then-Encrypt)

When link confidentiality is required over untrusted carriers, a sender wraps the **complete canonical CBOR bytes of a valid `mode = 1` signed envelope** as the AEAD plaintext inside a `mode = 2` outer envelope. This Sign-then-Encrypt construction preserves standalone offline auditability of the inner signed envelope after decryption.

Nested `mode = 2` envelopes (a `mode = 2` envelope inside another `mode = 2` envelope) MUST be rejected fail-closed (`oob.malformed_envelope`).

The outer `mode = 2` envelope is a deterministic CBOR map with exact integer keys `1..8`:

| Key | Name | CBOR Type | Constraints |
| --- | --- | --- | --- |
| `1` | `v` | `uint` | MUST be `1` |
| `2` | `mode` | `uint` | MUST be `2` (E2E encrypted envelope) |
| `3` | `enc` | `tstr` | MUST be `"ECDH-ES+A256GCM"` |
| `4` | `rkid` | `tstr` | Recipient key identifier (`1..64` UTF-8 bytes) |
| `5` | `epk` | `bstr` | Exact `33`-byte compressed SEC1 NIST P-256 ephemeral public key (`0x02` or `0x03` prefix + 32-byte big-endian `x`), validated on-curve |
| `6` | `iv` | `bstr` | Exact `12`-byte (96-bit) AES-256-GCM nonce |
| `7` | `ct` | `bstr` | Non-empty AES-256-GCM ciphertext (`ct.length === plaintext.length`) |
| `8` | `tag` | `bstr` | Exact `16`-byte (128-bit) AES-256-GCM authentication tag |

#### Exact Key Derivation & Outer AAD

1. **ECDH shared secret:**
   - Validate both the recipient's pinned public key and incoming `epk` on NIST P-256 (see §6.2) BEFORE executing ECDH.
   - `shared_secret = ECDH_P256_X(epk_priv, recipient_pub)` — exact **32-byte big-endian X-coordinate** of the resulting elliptic-curve point (SEC 1 §3.3.1 / NIST SP 800-56A).
2. **HKDF-SHA-256 ([RFC 5869](https://www.rfc-editor.org/rfc/rfc5869)):**
   - `salt = 32 zero bytes` (`0000000000000000000000000000000000000000000000000000000000000000` — per RFC 5869 §2.2, byte-identical to an empty salt `b""` in HKDF-SHA-256).
   - `info = canonical_cbor(["PACT-OOB-1-E2E", 1, "ECDH-ES+A256GCM", rkid, epk])` (where `epk` is the exact 33-byte compressed SEC1 `bstr`).
   - `cek = HKDF-SHA-256(ikm = shared_secret, salt = salt, info = info, length = 32)`.
3. **Outer AAD:**
   - `aad = canonical_cbor(["PACT-OOB-1-AAD", 1, 2, "ECDH-ES+A256GCM", rkid, epk, iv])`.
4. **AEAD:**
   - `(ct, tag) = AES-256-GCM-Encrypt(key = cek, iv = iv, plaintext = mode_1_cbor_bytes, aad = aad)`.
   - On decryption, any tag or AAD mismatch MUST fail closed with `oob.e2e_decrypt_failed`. After decryption, the inner plaintext MUST pass full `mode = 1` verification before acceptance.

---

## 4. Control-Plane Message Types (`type = 1..6`)

All message body maps MUST use exact integer keys (no missing required keys, no unknown keys).

### Type `1` — `decide.req`

Compact structured decision request from a peer or local node.

| Key | Name | CBOR Type | Constraints |
| --- | --- | --- | --- |
| `1` | `req_id` | `tstr` or `bstr` | `tstr` (`1..64` UTF-8 bytes) or `bstr` (`8..32` bytes) |
| `2` | `subject_ref` | `tstr` | Opaque resource/subject reference (`1..128` UTF-8 bytes) |
| `3` | `policy_digest` | `bstr` | Exact `32`-byte SHA-256 policy digest |
| `4` | `params` | `map` (optional) | Optional map of `tstr` (`1..64` bytes) to primitive CBOR values (`tstr`, `int`, `bool`, `bstr`, `null`; zero floats) |

### Type `2` — `decide.res`

Signed decision response. Subject to the **PACT §25 execution boundary**.

| Key | Name | CBOR Type | Constraints |
| --- | --- | --- | --- |
| `1` | `req_id` | `tstr` or `bstr` | Matching request identifier |
| `2` | `verdict` | `tstr` | Enum: `"allow"` \| `"deny"` \| `"abstain"` \| `"escalate"` |
| `3` | `latency_ms` | `uint` | Decision evaluation latency in milliseconds |
| `4` | `receipt_hash` | `bstr` | Exact `32`-byte SHA-256 decision receipt hash |
| `5` | `execution_authorised` | `bool` | **MUST be `false`.** Any other value (including `true`) MUST fail closed with `oob.execution_boundary_violation` (PACT §25). |

### Type `3` — `mandate.revoke` / `kill` (PACT §25)

Authenticated emergency stop or mandate/agent revocation. Immediately halts or revokes the target upon valid offline verification.

| Key | Name | CBOR Type | Constraints |
| --- | --- | --- | --- |
| `1` | `target_kind` | `tstr` | Enum: `"mandate"` \| `"agent"` \| `"node_estop"` |
| `2` | `target_id` | `tstr` | Target identifier (`1..128` UTF-8 bytes) |
| `3` | `reason_code` | `tstr` | Structured reason code (`1..64` UTF-8 bytes) |
| `4` | `effective_at` | `uint` | UTC Unix epoch seconds when revocation takes effect |

### Type `4` — `escalate.req`

Out-of-band human-in-the-loop escalation request carrying a single-use `challenge_nonce` per PACT `v2.3` §20.6.

| Key | Name | CBOR Type | Constraints |
| --- | --- | --- | --- |
| `1` | `escalation_id` | `tstr` | Unique escalation identifier (`1..64` UTF-8 bytes) |
| `2` | `challenge_nonce` | `bstr` | Exact `16`-byte single-use challenge nonce (§20.6) |
| `3` | `action_digest` | `bstr` | Exact `32`-byte SHA-256 digest of the proposed action |
| `4` | `summary` | `tstr` | Bounded human-readable summary (`1..64` Unicode characters) |

### Type `5` — `escalate.ack`

Human principal approval, dissent, or deferral bound to a pending `escalate.req`.

| Key | Name | CBOR Type | Constraints |
| --- | --- | --- | --- |
| `1` | `escalation_id` | `tstr` | Matching escalation identifier (`1..64` UTF-8 bytes) |
| `2` | `challenge_nonce` | `bstr` | Exact `16`-byte echo of the pending `escalate.req` `challenge_nonce` |
| `3` | `action_digest` | `bstr` | Exact `32`-byte echo of the pending `escalate.req` `action_digest` |
| `4` | `decision` | `tstr` | Enum: `"approve"` \| `"dissent"` \| `"defer"` |
| `5` | `principal_kid` | `tstr` | MUST equal the outer envelope `kid`, and the resolved pinned JWKS key MUST have `pact_role === "human_principal"` (otherwise `oob.escalation_binding_mismatch`) |

### Type `6` — `audit.anchor`

Signed offline tamper-evidence checkpoint linking a local event chain.

| Key | Name | CBOR Type | Constraints |
| --- | --- | --- | --- |
| `1` | `chain_id` | `tstr` | Audit chain identifier (`1..64` UTF-8 bytes) |
| `2` | `height` | `uint` | Monotonic checkpoint height |
| `3` | `merkle_root` | `bstr` | Exact `32`-byte SHA-256 Merkle root |
| `4` | `prev_anchor_hash` | `bstr` | Exact `32`-byte SHA-256 hash of previous anchor |
| `5` | `event_count` | `uint` | Count of events anchored in this checkpoint |
| `6` | `anchored_at` | `uint` | UTC Unix epoch seconds |

---

## 5. Framing & Wire Size Budgets

### 5.1 Single-Packet Forms

1. **Single binary packet (LoRa / narrowband RF / satellite SBD):** Raw canonical CBOR bytes of the `mode = 1` or `mode = 2` envelope. Core signed control-plane messages MUST fit within **`<= 340 bytes`** (reference vectors measure `187–240 bytes` signed and `297 bytes` E2E encrypted).
2. **Single ASCII / SMS packet:** `P1.<base64url-no-pad>` using strictly canonical RFC 4648 §5 base64url alphabet (`[A-Za-z0-9_-]`) without `=` padding or whitespace. Core signed control-plane messages MUST fit within **`<= 459` GSM-7/ASCII characters** (`1–3` concatenated SMS segments; reference vectors measure `253–323 chars` signed and `399 chars` E2E encrypted).

### 5.2 Multi-Segment ASCII Framing (`P1F.*`)

When an envelope exceeds a transport's single-segment MTU, split the canonical `base64url-no-pad(cbor_bytes)` string into `1 <= total <= 16` non-empty substrings (`chunk`), and emit each segment as:

```text
P1F.<frame_id>.<seq>/<total>.<crc16_hex>.<chunk>
```

- `frame_id`: Exact `6` canonical base64url-no-pad characters encoding a `4`-byte (32-bit) frame identifier.
- `seq` / `total`: Decimal integers with no leading zeros satisfying `1 <= seq <= total <= 16`.
- `crc16_hex`: Exact `4` lowercase hexadecimal characters (`[0-9a-f]{4}`) of **CRC-16/CCITT-FALSE** (polynomial `0x1021`, init `0xFFFF`, `refin=false`, `refout=false`, `xorout=0x0000`; check value for ASCII `"123456789"` = `0x29B1`) computed over the UTF-8 bytes of `<frame_id>.<seq>/<total>.<chunk>`.
- `chunk`: Non-empty slice of `base64url-no-pad(cbor_bytes)`. Reassembly concatenates `chunk[1] + ... + chunk[total]` and decodes strict canonical base64url.

### 5.3 Multi-Segment Compact Binary Framing (`10`-Byte Header)

For binary RF/LoRa/SBD transports requiring segmentation:

```text
[ 0x50, 0x31, frame_id (4B), seq (1B), total (1B), crc16_be (2B) ] || chunk_bytes
```

- Magic bytes: `0x50 0x31` (ASCII `"P1"`).
- `frame_id`: `4` bytes.
- `seq`, `total`: `1`-byte unsigned integers (`1 <= seq <= total <= 16`).
- `crc16_be`: `2`-byte big-endian CRC-16/CCITT-FALSE computed over header bytes `0..7` inclusive concatenated with `chunk_bytes`.
- `chunk_bytes`: Non-empty raw slice of the CBOR payload.

### 5.4 Fail-Closed Reassembly Rules

Reassemblers for both ASCII and binary framing MUST:

1. Accept segments arriving in **any order** (out-of-order delivery).
2. Reject any segment failing CRC-16 verification (`oob.frame_crc_mismatch`).
3. Reject any segment with malformed syntax, invalid `seq`/`total` bounds, empty chunk, or mismatched `frame_id` (`oob.frame_malformed`).
4. Reject conflicting `total` counts for the same `frame_id` (`oob.frame_total_mismatch`).
5. Reject duplicate `seq` segments carrying **conflicting** chunk content (`oob.frame_duplicate_conflict`). Byte-identical retransmissions of an already buffered `seq` MAY be ignored idempotently.
6. Reject incomplete/truncated segment sets (`oob.frame_incomplete`).
7. Execute full cryptographic envelope verification (`mode = 2` AEAD decrypt if encrypted + `mode = 1` ES256 signature, replay, clock-skew, and schema checks) ONLY after complete reassembly.

### 5.5 Measured Reference Vector Budgets

| Message Type | Binary CBOR (Bytes) | `P1.*` ASCII (Chars) | SMS Segments | Budget (`<= 340B` / `<= 459ch`) |
| --- | --- | --- | --- | --- |
| `decide.req` (`mode = 1`) | `222` | `299` | `2` | PASS |
| `decide.res` (`mode = 1`) | `187` | `253` | `2` | PASS |
| `mandate.revoke` (`mode = 1`) | `187` | `253` | `2` | PASS |
| `escalate.req` (`mode = 1`) | `240` | `323` | `3` | PASS |
| `escalate.ack` (`mode = 1`) | `219` | `295` | `2` | PASS |
| `audit.anchor` (`mode = 1`) | `228` | `307` | `3` | PASS |
| `decide.res` E2E (`mode = 2`) | `297` | `399` | `3` | PASS |

---

## 6. Mandatory Fail-Closed Security Invariants

1. **Untrusted transport isolation:** Underlying transport metadata — SMS sender MSISDN or alphanumeric ID, LoRa DevEUI/RSSI, satellite IMEI, RF callsign, or carrier verification flags — MUST NEVER be treated as authentication or authorization. An envelope arriving from a "known" carrier identifier with a missing, invalid, unenrolled, or revoked cryptographic signature MUST fail closed.
2. **Offline ES256 against locally pinned federated JWKS + explicit NIST P-256 on-curve check:**
   - Verifiers MUST resolve `kid` (and `rkid` for `mode = 2`) exclusively against a locally pinned federated JWKS (`kty: "EC"`, `crv: "P-256"`).
   - Unenrolled `kid`s (`oob.kid_unknown`) and revoked `kid`s (`oob.kid_revoked`) MUST fail closed.
   - Before using any JWKS public key `(x, y)` or any incoming E2E compressed `epk`, implementations MUST explicitly verify the NIST P-256 curve equation:
     - $0 \le x < p$, $0 \le y < p$, $(x, y) \neq (0, 0)$, and
     - $y^2 \equiv x^3 - 3x + b \pmod p$
     - Failure MUST reject with `oob.key_off_curve`.
3. **Strict algorithm whitelist:** `mode = 1` envelopes MUST carry `alg === "ES256"` and matching pinned JWK `alg === "ES256"` (`use === "sig"`). `mode = 2` envelopes MUST carry `enc === "ECDH-ES+A256GCM"` and matching pinned JWK `alg === "ECDH-ES+A256GCM"` (`use === "enc"`). Any other algorithm (`none`, `HS256`, `RS256`, etc.) MUST fail closed with `oob.alg_disallowed`.
4. **Replay & freshness protection:**
   - Every accepted `mode = 1` envelope MUST have `seq > last_seen_seq` for its `kid` (`oob.replay_seq` on `seq <= last_seen_seq`) AND a previously unseen `nonce` for that `kid` (`oob.replay_nonce` on reuse).
   - Verifiers MUST NOT update `last_seen_seq` or the seen-nonce cache until **every** cryptographic, timestamp, and semantic check has succeeded (preventing forged-envelope replay-state poisoning).
   - Timestamp checks with configurable offline `clock_skew_seconds` (default `300 s`, hard upper ceiling `900 s`): reject `exp < iat` (`oob.clock_window_invalid`), `now > exp + clock_skew_seconds` (`oob.expired`), and `iat > now + clock_skew_seconds` (`oob.not_yet_valid`).
5. **PACT §25 & §20.6 boundaries:**
   - `decide.res` MUST carry `execution_authorised === false` (`oob.execution_boundary_violation`).
   - `escalate.ack` MUST be signed by an enrolled `human_principal` key matching `principal_kid === kid` and matching the pending `(escalation_id, challenge_nonce, action_digest)` (`oob.escalation_binding_mismatch`).

---

## 7. Typed Error Codes

| Error Code | Trigger |
| --- | --- |
| `oob.non_canonical_cbor` | RFC 8949 §4.2 violation (non-shortest int, unsorted/duplicate keys, indefinite container, float, semantic tag, invalid UTF-8, trailing bytes) |
| `oob.malformed_envelope` | Invalid envelope/body schema, version, mode, nonce length, nested `mode = 2`, or missing/extra keys |
| `oob.alg_disallowed` | Disallowed `alg`/`enc` or JWK `kty`/`crv`/`alg`/`use` mismatch |
| `oob.kid_unknown` | `kid` or `rkid` not present in locally pinned JWKS |
| `oob.kid_revoked` | `kid` or `rkid` marked revoked in locally pinned JWKS |
| `oob.key_off_curve` | Pinned JWKS `(x, y)` or incoming E2E `epk` fails NIST P-256 on-curve check |
| `oob.invalid_signature` | IEEE P1363 `(r, s)` out of `[1, n-1]` or ECDSA P-256 SHA-256 verification failure |
| `oob.replay_seq` | `seq < 1` or `seq <= last_seen_seq` for `kid` |
| `oob.replay_nonce` | `nonce` already observed for `kid` |
| `oob.clock_window_invalid` | `exp < iat` or invalid verifier `clock_skew_seconds` |
| `oob.expired` | `now > exp + clock_skew_seconds` |
| `oob.not_yet_valid` | `iat > now + clock_skew_seconds` |
| `oob.execution_boundary_violation` | `decide.res` `execution_authorised !== false` (PACT §25) |
| `oob.escalation_binding_mismatch` | `escalate.ack` principal role/kid mismatch or challenge/action digest mismatch (§20.6) |
| `oob.e2e_decrypt_failed` | AES-256-GCM tag/AAD verification failure or missing recipient private key |
| `oob.frame_malformed` | Invalid `P1.`/`P1F.`/binary frame syntax, bounds, empty chunk, or non-canonical base64url |
| `oob.frame_crc_mismatch` | Frame CRC-16/CCITT-FALSE verification failure |
| `oob.frame_total_mismatch` | Segments sharing `frame_id` disagree on `total` |
| `oob.frame_duplicate_conflict` | Duplicate `seq` segment carries conflicting chunk content |
| `oob.frame_incomplete` | Incomplete/truncated multi-segment set |

---

## 8. Conformance Vectors & Reference Implementation

A zero-dependency Node.js reference implementation, deterministic test-only P-256 key set, and **14 deterministic conformance vectors** (positive and negative) live under [`./pact-oob-1/`](./pact-oob-1/README.md):

1. `01-decide-req-signed.json` — valid signed `decide.req`
2. `02-decide-res-signed.json` — valid signed `decide.res` + §25 `execution_authorised: true` rejection
3. `03-mandate-revoke-kill.json` — valid signed `mandate.revoke` / `node_estop` (PACT §25)
4. `04-escalate-req-and-ack.json` — valid paired `escalate.req` + `escalate.ack` + non-human signer rejection
5. `05-audit-anchor-signed.json` — valid signed `audit.anchor`
6. `06-e2e-encrypted-roundtrip.json` — valid `mode = 2` E2E round-trip with full HKDF/AAD intermediates + tampered GCM tag rejection
7. `07-multisegment-reassembly-valid.json` — out-of-order ASCII `P1F.*` & 10-byte binary reassembly + full verification
8. `08-bad-signature-tampered.json` — flipped signature bit, tampered body verdict, and zero `(r, s)` rejection
9. `09-replayed-nonce-and-seq.json` — equal `seq`, lower `seq`, and reused `nonce` rejection
10. `10-expired-and-future-skew.json` — `±300 s` skew acceptance, expired, future `iat`, and `exp < iat` rejection
11. `11-spoofed-transport-metadata.json` — spoofed SMS/LoRa/satcom metadata with invalid/unenrolled/revoked keys rejected
12. `12-invalid-jwks-off-curve-and-alg-downgrade.json` — off-curve JWKS, off-curve E2E `epk`, `alg: "none"`, `alg: "HS256"`, JWKS `RS256`, and revoked key rejected
13. `13-multisegment-corrupt-truncated-duplicate.json` — corrupt CRC-16, truncated set, conflicting duplicate `seq`, and mismatched `total` rejected (ASCII & binary)
14. `14-non-canonical-cbor.json` — non-shortest int, unsorted keys, indefinite map, float64, trailing byte, and duplicate key rejected
