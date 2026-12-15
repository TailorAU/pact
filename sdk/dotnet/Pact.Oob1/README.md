# `Pact.Oob1` — .NET 10 Library for `PACT-OOB-1`

> **Draft Optional Profile — RFC [#143](https://github.com/TailorAU/pact/issues/143)** (MIT License)
> Normative draft specification: [`spec/v2.3/profiles/pact-oob-1.md`](../../../spec/v2.3/profiles/pact-oob-1.md)

`Pact.Oob1` is a **zero-external-dependency `.NET 10`** library implementing the `PACT-OOB-1` transport-agnostic, self-authenticating compact out-of-band envelope and framing profile. It is designed for offline/air-gapped nodes communicating over untrusted, bandwidth-constrained links such as SMS hardware modems, sub-GHz LoRa, narrowband RF, or satellite Short Burst Data (SBD).

## Features

- **Strict RFC 8949 §4.2 Deterministic CBOR (`PactOob1Cbor`)**: Shortest-length integer encoding, definite-length containers only, byte-wise lexicographic map keys, strict UTF-8, zero floats, zero semantic tags, and zero trailing bytes (`oob.non_canonical_cbor`).
- **NIST P-256 Cryptography (`PactOob1Crypto`)**:
  - Explicit `BigInteger` NIST P-256 on-curve validation ($y^2 \equiv x^3 - 3x + b \pmod p$, $0 \le x, y < p$, non-infinity) on both pinned JWKS keys and incoming E2E `epk`.
  - SEC1 compressed (33B) and uncompressed (65B) point encoding/decoding.
  - ES256 (`ECDsa` NIST P-256 + SHA-256) fixed 64-byte IEEE P1363 (`r || s`) signing & verification, plus optional deterministic RFC 6979 signing.
  - Sign-then-Encrypt E2E (`ECDH-ES+A256GCM`) using raw 32-byte X-coordinate ECDH (`DeriveRawSecretAgreement`), HKDF-SHA-256, deterministic CBOR AAD, and AES-256-GCM (16-byte tag).
  - CRC-16/CCITT-FALSE (`0x1021` / `0xFFFF`, check value `0x29B1`).
- **Framing & Out-of-Order Reassembly (`PactOob1Framing`, `PactOob1Reassembler`)**:
  - Single-packet ASCII/SMS (`P1.<base64url>`).
  - Multi-segment ASCII (`P1F.<frame_id>.<seq>/<total>.<crc16_hex>.<chunk>`).
  - Multi-segment compact 10-byte binary frames (`[0x50, 0x31, frame_id(4B), seq(1B), total(1B), crc16_be(2B)] || chunk`).
- **Fail-Closed Offline Verifier (`PactOob1Verifier`)**: Enforces locally pinned JWKS (`use`/`alg`/revocation/on-curve checks), untrusted transport metadata isolation, atomic post-validation replay protection (`IPactOob1ReplayStore` / `InMemoryPactOob1ReplayStore`), UTC clock-skew windows, PACT §25 `execution_authorised == false`, §20.6 `human_principal` escalation binding, and nested `mode = 2` rejection.

## Quick Usage

### 1. Sign a Control-Plane Envelope (`mode = 1`)

```csharp
using System.Security.Cryptography;
using Pact.Oob1;

var body = new DecideResponse(
    ReqId: "req-10001",
    Verdict: "allow",
    LatencyMs: 37,
    ReceiptHash: SHA256.HashData("receipt-payload"u8),
    ExecutionAuthorised: false);

long now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
PactOob1SignResult signed = PactOob1Verifier.Sign(
    kid: "node-alpha-sig-1",
    body: body,
    seq: 1,
    nonce: RandomNumberGenerator.GetBytes(12),
    iat: (ulong)now,
    exp: (ulong)(now + 300),
    privateKeyBytes32: signerPrivateScalar32);

string smsPacket = signed.AsciiP1; // "P1.<base64url>"
```

### 2. Optional Sign-then-Encrypt E2E (`mode = 2`) & Multi-Segment Framing

```csharp
using System.Security.Cryptography;
using Pact.Oob1;

PactOob1PinnedKeySet pinnedKeys = PactOob1PinnedKeySet.FromJson(jwksJson);
PactOob1Jwk recipientKey = pinnedKeys.FindByKid("node-beta-enc-1")!;

PactOob1E2eEncryptResult encrypted = PactOob1Verifier.Encrypt(
    plaintextSignedEnvelopeBytes: signed.CborBytes,
    recipientKey: recipientKey);

byte[] frameId = RandomNumberGenerator.GetBytes(4);
string[] smsSegments = PactOob1Framing.EncodeAsciiFrames(
    encrypted.CborBytes,
    frameId,
    maxChunkChars: 110);
```

### 3. Out-of-Order Reassembly & Offline Verification

```csharp
using Pact.Oob1;

ReassembledFrameResult reassembled = PactOob1Framing.ReassembleAsciiFrames(smsSegments);

var replayStore = new InMemoryPactOob1ReplayStore();
var options = new PactOob1VerificationOptions
{
    PinnedKeys = pinnedKeys,
    ReplayStore = replayStore,
    RecipientPrivateKeys = new Dictionary<string, byte[]>
    {
        ["node-beta-enc-1"] = recipientPrivateScalar32,
    },
    ClockSkewSeconds = 300,
};

PactOob1VerificationResult result = PactOob1Verifier.VerifyOffline(reassembled.PayloadBytes, options);
if (!result.Ok)
{
    // Fail closed with normative oob.* error code (e.g. "oob.invalid_signature")
    throw new PactOob1Exception(result.ErrorCode!, result.Reason!);
}

var response = (DecideResponse)result.Envelope!.TypedBody;
```

## Build, Test & Pack

Run the full 14/14 cross-language conformance parity suite against `spec/v2.3/profiles/pact-oob-1/vectors/`:

```bash
dotnet test sdk/dotnet/Pact.Oob1.Tests/Pact.Oob1.Tests.csproj --configuration Release --verbosity normal
```

Pack the NuGet package:

```bash
dotnet pack sdk/dotnet/Pact.Oob1/Pact.Oob1.csproj --configuration Release
```
