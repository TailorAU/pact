# `PACT-OOB-1` Reference Implementation & Conformance Vectors

> **Draft Optional Profile — RFC [#143](https://github.com/TailorAU/pact/issues/143)** (comment window open through **29 December 2026 at 23:59 UTC**).
> Normative draft specification: [`../pact-oob-1.md`](../pact-oob-1.md).
> Post-quantum migration is tracked separately in RFC [#132](https://github.com/TailorAU/pact/issues/132) (no quantum-safe claim).

This directory contains a **zero-dependency** Node.js ESM reference implementation (Node.js built-ins only — `node:crypto`, `node:assert`, `node:fs`, `node:path`, `node:child_process`) and **14 deterministic conformance vectors** so independent implementations in .NET, TypeScript/Node, Rust, Python, Go, or C can verify byte-for-byte interoperability.

---

## Quick Start

Run the full conformance suite (14 vectors + primitive self-tests + wire budget assertions + zero-drift check):

```bash
node spec/v2.3/profiles/pact-oob-1/test-oob-1.mjs
```

Verify zero drift between `generate-vectors.mjs` and the committed key/vector JSON files:

```bash
node spec/v2.3/profiles/pact-oob-1/generate-vectors.mjs --check
```

---

## Files

| File | Purpose |
| --- | --- |
| `cbor-deterministic.mjs` | Pure RFC 8949 §4.2 deterministic CBOR encoder & strict fail-closed canonical decoder |
| `oob-crypto.mjs` | Explicit NIST P-256 on-curve check, SEC1 33-byte point compress/decompress, RFC 6979 ES256 (64-byte IEEE P1363), ECDH-P256 + HKDF-SHA-256 + AES-256-GCM E2E, CRC-16/CCITT-FALSE |
| `oob-framing.mjs` | `P1.<base64url>` single packet, `P1F.*` multi-segment ASCII framer/reassembler, 10-byte header compact binary framer/reassembler |
| `oob-verifier.mjs` | Full fail-closed offline envelope signer & verifier (JWKS pinning, on-curve check, `alg` whitelist, untrusted-transport isolation, replay state, clock skew, PACT §25 & §20.6 invariants) |
| `test-jwks.json` | **TEST-ONLY** deterministic synthetic P-256 pinned JWKS (active node, human principal, E2E recipient, revoked key, deliberately off-curve key, deliberately mismatched-`alg` key) |
| `test-private-keys.json` | **TEST-ONLY** synthetic P-256 private scalars so any language can reproduce signing, ECDH, and E2E intermediates |
| `generate-vectors.mjs` | Deterministic generator (`--check` asserts `0` drift) |
| `vectors/01-*.json` .. `vectors/14-*.json` | 14 committed positive & negative conformance vectors |
| `test-oob-1.mjs` | Zero-dependency conformance runner |

> **Security notice:** All keys in `test-jwks.json` and `test-private-keys.json` are publicly committed **TEST-ONLY** synthetic scalars derived from fixed strings. Never use them in any non-test environment.

---

## Cross-Language Interoperability Guide

### .NET 10 Reference SDK (`sdk/dotnet/Pact.Oob1/`)

A complete, zero-external-dependency MIT `.NET 10` library and 14/14 conformance parity xUnit suite lives at [`sdk/dotnet/Pact.Oob1/`](../../../../sdk/dotnet/Pact.Oob1/README.md):

```bash
dotnet test sdk/dotnet/Pact.Oob1.Tests/Pact.Oob1.Tests.csproj --configuration Release --verbosity normal
```

Every primitive in `PACT-OOB-1` maps directly to .NET 10 BCL types with zero third-party packages:

1. **Deterministic CBOR (`System.Formats.Cbor`):**
   - Use `new CborWriter(CborConformanceMode.Canonical)` and `new CborReader(bytes, CborConformanceMode.Canonical, allowMultipleRootLevelValues: false)`.
   - All `PACT-OOB-1` envelope and body maps use homogeneous unsigned integer keys (`1..N`), and optional `decide.req` `params` maps use homogeneous UTF-8 text string keys. For both homogeneous unsigned-integer maps and homogeneous text-string maps, RFC 8949 §4.2.1 byte-wise lexicographic ordering and `CborConformanceMode.Canonical` produce **byte-for-byte identical** key ordering.
   - Reject any CBOR tag (`CborReaderState.Tag`), floating-point state (`HalfPrecisionFloat`, `SinglePrecisionFloat`, `DoublePrecisionFloat`), or indefinite-length container (`ReadStartMap() == null`) fail-closed before acceptance.
2. **ES256 Signing & Verification (`ECDsa`):**
   - Curve: `ECCurve.NamedCurves.nistP256`.
   - Format: `DSASignatureFormat.IeeeP1363FixedFieldConcatenation` (exact 64-byte `r || s`, matching `sig` directly with zero ASN.1 DER conversion).
   - Call `ecdsa.VerifyData(sigStructureBytes, sig64, HashAlgorithmName.SHA256, DSASignatureFormat.IeeeP1363FixedFieldConcatenation)`.
   - Explicitly validate the JWK `(x, y)` coordinates against $y^2 \equiv x^3 - 3x + b \pmod p$ (`0 <= x, y < p`, non-infinity) in addition to `ECParameters.Validate()` before importing untrusted/updated JWKS entries.
3. **E2E Encryption (`ECDiffieHellman`, `HKDF`, `AesGcm`):**
   - Decompress the 33-byte SEC1 `epk` and verify it lies on NIST P-256 BEFORE importing into `ECDiffieHellman.Create(epkParams)`.
   - Raw shared secret: `recipientEcdh.DeriveRawSecretAgreement(epkEcdh.PublicKey)` returns the exact 32-byte big-endian X-coordinate matching `shared_secret_hex` in `vectors/06-e2e-encrypted-roundtrip.json`.
   - Key derivation: `HKDF.DeriveKey(HashAlgorithmName.SHA256, sharedSecret, outputLength: 32, salt: new byte[32], info: infoBytes)` (in RFC 5869 HKDF-SHA-256, `new byte[32]` of zeros and `ReadOnlySpan<byte>.Empty` produce identical output).
   - AEAD: `using var aes = new AesGcm(cek, tagSizeInBytes: 16); aes.Decrypt(iv, ct, tag, plaintext, aad);`.
4. **CRC-16/CCITT-FALSE:**
   - Polynomial `0x1021`, initial value `0xFFFF`, unreflected, final XOR `0x0000`. Verify against `"123456789"` -> `0x29B1`.

### Rust / Python / Go / C Notes

- **Rust:** `ciborium` / `minicbor` (with canonical sorting & strict decoding), `p256::ecdsa` (RFC 6979 P1363 `Signature::to_bytes()` is fixed 64 bytes), `p256::ecdh::diffie_hellman`, `hkdf::Hkdf::<Sha256>`, `aes_gcm::Aes256Gcm`.
- **Python (`cryptography`):** Canonical CBOR encoder (`cbor2` with `canonical=True` plus strict validator), `ec.SECP256R1()`, `utils.decode_dss_signature` / `encode_dss_signature` to convert between DER and fixed 64-byte IEEE P1363 `r || s`, `HKDF(SHA256(), length=32, salt=b'\x00'*32, info=info)`, `AESGCM(cek)`.
- **Go:** `fxamacker/cbor` (`CoreDetEncOptions()` + strict canonical decode), `crypto/ecdsa` + `elliptic.P256()` (pad `r` and `s` to 32 bytes big-endian), `crypto/ecdh.P256()`, `golang.org/x/crypto/hkdf`, `crypto/cipher.NewGCM`.

All implementations should validate every intermediate hex string in `vectors/06-e2e-encrypted-roundtrip.json` (`shared_secret_hex`, `salt_hex`, `info_hex`, `aad_hex`, `cek_hex`, `iv_hex`, `ct_hex`, `tag_hex`) and pass all 14 positive and negative vectors in `vectors/`.
