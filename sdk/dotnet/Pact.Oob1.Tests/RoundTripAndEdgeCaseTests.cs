using System.Security.Cryptography;
using Xunit;

namespace Pact.Oob1.Tests;

public sealed class RoundTripAndEdgeCaseTests
{
    private static (PactOob1PinnedKeySet KeySet, byte[] SignerPriv, byte[] RecipientPriv) CreateFreshKeySet()
    {
        using var sigKey = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        ECParameters sigParams = sigKey.ExportParameters(includePrivateParameters: true);

        using var encKey = ECDiffieHellman.Create(ECCurve.NamedCurves.nistP256);
        ECParameters encParams = encKey.ExportParameters(includePrivateParameters: true);

        var keySet = new PactOob1PinnedKeySet([
            new PactOob1Jwk
            {
                Kid = "live-node-sig-1",
                Kty = "EC",
                Crv = "P-256",
                X = PactOob1Crypto.EncodeBase64Url(sigParams.Q.X!),
                Y = PactOob1Crypto.EncodeBase64Url(sigParams.Q.Y!),
                Use = "sig",
                Alg = PactOob1Constants.AllowedSignatureAlgorithm,
                PactRole = "decision_node",
                Status = "active",
            },
            new PactOob1Jwk
            {
                Kid = "live-node-enc-1",
                Kty = "EC",
                Crv = "P-256",
                X = PactOob1Crypto.EncodeBase64Url(encParams.Q.X!),
                Y = PactOob1Crypto.EncodeBase64Url(encParams.Q.Y!),
                Use = "enc",
                Alg = PactOob1Constants.AllowedEncryptionAlgorithm,
                PactRole = "decision_node",
                Status = "active",
            },
        ]);

        return (keySet, sigParams.D!, encParams.D!);
    }

    [Fact]
    public void LiveRoundTrip_Sign_Encrypt_Frame_OutOfOrderReassemble_Decrypt_Verify()
    {
        var (keySet, signerPriv, recipientPriv) = CreateFreshKeySet();
        long now = 1797300000;

        // Use binary req_id (16 bytes) and optional params including negative integer & null
        var body = new DecideRequest(
            ReqId: PactOob1RequestId.FromBytes(RandomNumberGenerator.GetBytes(16)),
            SubjectRef: "site-substation-07/breaker-b",
            PolicyDigest: SHA256.HashData("policy-v1"u8),
            Params: new Dictionary<string, PactCborValue>
            {
                ["temp_c"] = PactCborValue.FromInt64(-15),
                ["mode"] = PactCborValue.FromString("island"),
                ["override"] = PactCborValue.Null,
                ["dry_run"] = PactCborValue.FromBoolean(false),
            });

        // Sign via native .NET 10 ECDsa (non-deterministic CSPRNG k)
        PactOob1SignResult signed = PactOob1Verifier.Sign(
            kid: "live-node-sig-1",
            body: body,
            seq: 1,
            nonce: RandomNumberGenerator.GetBytes(12),
            iat: (ulong)now,
            exp: (ulong)(now + 600),
            privateKeyBytes32: signerPriv,
            deterministicRfc6979: false);

        Assert.True(signed.CborBytes.Length <= PactOob1Constants.MaxBinaryBudgetBytes);
        Assert.True(signed.AsciiP1.Length <= PactOob1Constants.MaxAsciiSinglePacketChars);

        // Encrypt using random ephemeral P-256 key & random 12B IV
        PactOob1E2eEncryptResult encrypted = PactOob1Verifier.Encrypt(
            signed.CborBytes,
            keySet.FindByKid("live-node-enc-1")!);

        // Multi-segment ASCII framing -> out-of-order + idempotent duplicate retransmission
        byte[] frameId = RandomNumberGenerator.GetBytes(4);
        string[] asciiFrames = PactOob1Framing.EncodeAsciiFrames(encrypted.CborBytes, frameId, maxChunkChars: 100);
        Assert.True(asciiFrames.Length >= 3);

        var reassembler = new PactOob1Reassembler();
        string? asciiFrameId = null;
        foreach (string seg in asciiFrames.Reverse().Append(asciiFrames[0]))
        {
            ParsedAsciiFrame parsed = reassembler.AddAsciiSegment(seg);
            asciiFrameId = parsed.FrameId;
        }

        Assert.True(reassembler.IsAsciiComplete(asciiFrameId!));
        ReassembledFrameResult asciiReassembled = reassembler.CompleteAscii(asciiFrameId!);
        Assert.Equal(encrypted.CborBytes, asciiReassembled.PayloadBytes);

        // Multi-segment Binary framing -> out-of-order + idempotent duplicate retransmission
        byte[][] binFrames = PactOob1Framing.EncodeBinaryFrames(encrypted.CborBytes, frameId, maxChunkBytes: 85);
        Assert.True(binFrames.Length >= 3);
        string? binFrameIdHex = null;
        foreach (byte[] frame in binFrames.Reverse().Append(binFrames[1]))
        {
            ParsedBinaryFrame parsed = reassembler.AddBinaryFrame(frame);
            binFrameIdHex = parsed.FrameIdHex;
        }

        Assert.True(reassembler.IsBinaryComplete(binFrameIdHex!));
        ReassembledFrameResult binReassembled = reassembler.CompleteBinary(binFrameIdHex!);
        Assert.Equal(encrypted.CborBytes, binReassembled.PayloadBytes);

        // Offline verify with replay store
        var replayStore = new InMemoryPactOob1ReplayStore();
        var opts = new PactOob1VerificationOptions
        {
            PinnedKeys = keySet,
            RecipientPrivateKeys = new Dictionary<string, byte[]> { ["live-node-enc-1"] = recipientPriv },
            NowUnixSeconds = now + 5,
            ClockSkewSeconds = 300,
            ReplayStore = replayStore,
        };

        PactOob1VerificationResult verified = PactOob1Verifier.VerifyOffline(binReassembled.PayloadBytes, opts);
        Assert.True(verified.Ok, verified.Reason);
        Assert.NotNull(verified.E2e);
        Assert.True(verified.E2e!.Decrypted);
        Assert.False(verified.Verification!.TransportMetadataTrusted);

        var decodedReq = Assert.IsType<DecideRequest>(verified.Envelope!.TypedBody);
        Assert.Equal(body.ReqId, decodedReq.ReqId);
        Assert.Equal(body.SubjectRef, decodedReq.SubjectRef);
        Assert.Equal(PactCborValue.FromInt64(-15), decodedReq.Params!["temp_c"]);

        // Replaying the exact reassembled packet MUST fail with oob.replay_seq
        PactOob1VerificationResult replayed = PactOob1Verifier.VerifyOffline(asciiReassembled.PayloadBytes, opts);
        Assert.False(replayed.Ok);
        Assert.Equal(PactOob1ErrorCodes.ReplaySeq, replayed.ErrorCode);
    }

    [Fact]
    public void NestedMode2Envelope_RejectedFailClosedWithMalformedEnvelope()
    {
        var (keySet, signerPriv, recipientPriv) = CreateFreshKeySet();
        long now = 1797300000;

        var body = new MandateRevoke("node_estop", "node-99", "drill", (ulong)now);
        PactOob1SignResult signed = PactOob1Verifier.Sign(
            "live-node-sig-1",
            body,
            seq: 1,
            nonce: RandomNumberGenerator.GetBytes(12),
            iat: (ulong)now,
            exp: (ulong)(now + 300),
            privateKeyBytes32: signerPriv);

        PactOob1Jwk recipientJwk = keySet.FindByKid("live-node-enc-1")!;
        PactOob1E2eEncryptResult innerE2e = PactOob1Verifier.Encrypt(signed.CborBytes, recipientJwk);
        PactOob1E2eEncryptResult outerNestedE2e = PactOob1Verifier.Encrypt(innerE2e.CborBytes, recipientJwk);

        PactOob1VerificationResult res = PactOob1Verifier.VerifyOffline(
            outerNestedE2e.CborBytes,
            new PactOob1VerificationOptions
            {
                PinnedKeys = keySet,
                RecipientPrivateKeys = new Dictionary<string, byte[]> { ["live-node-enc-1"] = recipientPriv },
                NowUnixSeconds = now,
            });

        Assert.False(res.Ok);
        Assert.Equal(PactOob1ErrorCodes.MalformedEnvelope, res.ErrorCode);
    }

    [Fact]
    public void StrictBase64Url_RejectsPaddingWhitespaceAndNonCanonicalTrailingBits()
    {
        // Canonical single byte 0x00 -> "AA"; "AB" has non-zero trailing pad bits and MUST be rejected
        Assert.Equal([0x00], PactOob1Crypto.DecodeBase64UrlStrict("AA"));
        Assert.Throws<FormatException>(() => PactOob1Crypto.DecodeBase64UrlStrict("AB"));
        Assert.Throws<FormatException>(() => PactOob1Crypto.DecodeBase64UrlStrict("AA=="));
        Assert.Throws<FormatException>(() => PactOob1Crypto.DecodeBase64UrlStrict(" AA"));
        Assert.Throws<FormatException>(() => PactOob1Crypto.DecodeBase64UrlStrict("A"));
        Assert.Throws<FormatException>(() => PactOob1Crypto.DecodeBase64UrlStrict(string.Empty));

        // P1.* wrapper propagates oob.frame_malformed
        var ex = Assert.Throws<PactOob1FramingException>(() => PactOob1Framing.DecodeSingleAscii("P1.AB"));
        Assert.Equal(PactOob1ErrorCodes.FrameMalformed, ex.ErrorCode);
    }

    [Fact]
    public void StrictCbor_RejectsInvalidUtf8_SemanticTag_Float16_Float32_And_ExcessiveDepth()
    {
        // Invalid UTF-8 text string: major 3, len 2, bytes 0xff 0xfe
        var utf8Ex = Assert.Throws<PactOob1CborException>(() => PactOob1Cbor.Decode([0x62, 0xff, 0xfe]));
        Assert.Equal(PactOob1ErrorCodes.NonCanonicalCbor, utf8Ex.ErrorCode);

        // Semantic tag 1 around uint 0: 0xc1 0x00
        var tagEx = Assert.Throws<PactOob1CborException>(() => PactOob1Cbor.Decode([0xc1, 0x00]));
        Assert.Equal(PactOob1ErrorCodes.NonCanonicalCbor, tagEx.ErrorCode);

        // Float16 (0xf9 0x3c 0x00) and Float32 (0xfa 0x3f 0x80 0x00 0x00)
        Assert.Throws<PactOob1CborException>(() => PactOob1Cbor.Decode([0xf9, 0x3c, 0x00]));
        Assert.Throws<PactOob1CborException>(() => PactOob1Cbor.Decode([0xfa, 0x3f, 0x80, 0x00, 0x00]));

        // Excessive nesting (> 32)
        byte[] deepArrays = new byte[40];
        Array.Fill(deepArrays, (byte)0x81, 0, 39);
        deepArrays[39] = 0x00;
        Assert.Throws<PactOob1CborException>(() => PactOob1Cbor.Decode(deepArrays));
    }

    [Fact]
    public void InvalidClockSkew_And_ExceedingMaxSegments_FailClosed()
    {
        var (keySet, _, _) = CreateFreshKeySet();

        PactOob1VerificationResult tooLargeSkew = PactOob1Verifier.VerifyOffline(
            [0xa0],
            new PactOob1VerificationOptions { PinnedKeys = keySet, ClockSkewSeconds = 901 });
        Assert.False(tooLargeSkew.Ok);
        Assert.Equal(PactOob1ErrorCodes.ClockWindowInvalid, tooLargeSkew.ErrorCode);

        PactOob1VerificationResult negativeSkew = PactOob1Verifier.VerifyOffline(
            [0xa0],
            new PactOob1VerificationOptions { PinnedKeys = keySet, ClockSkewSeconds = -1 });
        Assert.False(negativeSkew.Ok);
        Assert.Equal(PactOob1ErrorCodes.ClockWindowInvalid, negativeSkew.ErrorCode);

        // > 16 segments rejected
        var frameEx = Assert.Throws<PactOob1FramingException>(() =>
            PactOob1Framing.EncodeBinaryFrames(new byte[170], new byte[4], maxChunkBytes: 10));
        Assert.Equal(PactOob1ErrorCodes.FrameMalformed, frameEx.ErrorCode);
    }

    [Fact]
    public void EscalateAck_ChallengeOrDigestOrPrincipalKidMismatch_And_MissingRecipientKey_FailClosed()
    {
        using var humanKey = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        ECParameters humanParams = humanKey.ExportParameters(includePrivateParameters: true);
        var (baseKeySet, signerPriv, _) = CreateFreshKeySet();

        var keySet = new PactOob1PinnedKeySet(baseKeySet.Keys.Append(new PactOob1Jwk
        {
            Kid = "live-human-1",
            Kty = "EC",
            Crv = "P-256",
            X = PactOob1Crypto.EncodeBase64Url(humanParams.Q.X!),
            Y = PactOob1Crypto.EncodeBase64Url(humanParams.Q.Y!),
            Use = "sig",
            Alg = PactOob1Constants.AllowedSignatureAlgorithm,
            PactRole = PactOob1Constants.HumanPrincipalRole,
            Status = "active",
        }));

        long now = 1797300000;
        byte[] challenge = RandomNumberGenerator.GetBytes(16);
        byte[] wrongChallenge = RandomNumberGenerator.GetBytes(16);
        byte[] actionDigest = SHA256.HashData("action-1"u8);
        byte[] wrongDigest = SHA256.HashData("action-2"u8);

        // Sign via ECDsa instance overload
        var validAck = new EscalateAck("esc-99", challenge, actionDigest, "approve", "live-human-1");
        PactOob1SignResult signedAck = PactOob1Verifier.Sign(
            "live-human-1",
            validAck,
            seq: 1,
            nonce: RandomNumberGenerator.GetBytes(12),
            iat: (ulong)now,
            exp: (ulong)(now + 300),
            ecdsa: humanKey);

        // Challenge mismatch -> oob.escalation_binding_mismatch
        PactOob1VerificationResult badChallenge = PactOob1Verifier.VerifyOffline(
            signedAck.CborBytes,
            new PactOob1VerificationOptions
            {
                PinnedKeys = keySet,
                NowUnixSeconds = now,
                PendingEscalation = new PactOob1PendingEscalation("esc-99", wrongChallenge, actionDigest),
            });
        Assert.False(badChallenge.Ok);
        Assert.Equal(PactOob1ErrorCodes.EscalationBindingMismatch, badChallenge.ErrorCode);

        // Action digest mismatch -> oob.escalation_binding_mismatch
        PactOob1VerificationResult badDigest = PactOob1Verifier.VerifyOffline(
            signedAck.CborBytes,
            new PactOob1VerificationOptions
            {
                PinnedKeys = keySet,
                NowUnixSeconds = now,
                PendingEscalation = new PactOob1PendingEscalation("esc-99", challenge, wrongDigest),
            });
        Assert.False(badDigest.Ok);
        Assert.Equal(PactOob1ErrorCodes.EscalationBindingMismatch, badDigest.ErrorCode);

        // principal_kid != envelope kid -> oob.escalation_binding_mismatch
        var mismatchedPrincipal = new EscalateAck("esc-99", challenge, actionDigest, "approve", "someone-else");
        PactOob1SignResult signedMismatch = PactOob1Verifier.Sign(
            "live-human-1",
            mismatchedPrincipal,
            seq: 2,
            nonce: RandomNumberGenerator.GetBytes(12),
            iat: (ulong)now,
            exp: (ulong)(now + 300),
            ecdsa: humanKey);
        PactOob1VerificationResult badPrincipal = PactOob1Verifier.VerifyOffline(
            signedMismatch.CborBytes,
            new PactOob1VerificationOptions { PinnedKeys = keySet, NowUnixSeconds = now });
        Assert.False(badPrincipal.Ok);
        Assert.Equal(PactOob1ErrorCodes.EscalationBindingMismatch, badPrincipal.ErrorCode);

        // Missing recipient private key on mode=2 -> oob.e2e_decrypt_failed
        var revoke = new MandateRevoke("agent", "agent-07", "policy_breach", (ulong)now);
        PactOob1SignResult signedRevoke = PactOob1Verifier.Sign(
            "live-node-sig-1",
            revoke,
            seq: 1,
            nonce: RandomNumberGenerator.GetBytes(12),
            iat: (ulong)now,
            exp: (ulong)(now + 300),
            privateKeyBytes32: signerPriv);
        PactOob1E2eEncryptResult encrypted = PactOob1Verifier.Encrypt(
            signedRevoke.CborBytes,
            keySet.FindByKid("live-node-enc-1")!);
        PactOob1VerificationResult missingKeyRes = PactOob1Verifier.VerifyOffline(
            encrypted.CborBytes,
            new PactOob1VerificationOptions { PinnedKeys = keySet, NowUnixSeconds = now });
        Assert.False(missingKeyRes.Ok);
        Assert.Equal(PactOob1ErrorCodes.E2eDecryptFailed, missingKeyRes.ErrorCode);
    }

    [Fact]
    public async Task ReplayStore_ConcurrentVerifyNeverDoubleAccepts_And_NeverRollsBackSeq()
    {
        var (keySet, signerPriv, _) = CreateFreshKeySet();
        long now = 1797300000;

        // Direct monotonic rollback guard
        var store = new InMemoryPactOob1ReplayStore();
        Assert.True(store.TryCommit("k1", 10, RandomNumberGenerator.GetBytes(12), out _, out _));
        Assert.False(store.TryCommit("k1", 5, RandomNumberGenerator.GetBytes(12), out string? errCode, out _));
        Assert.Equal(PactOob1ErrorCodes.ReplaySeq, errCode);
        Assert.Equal(10UL, store.GetLastSeq("k1"));

        // 50 rounds x 8 concurrent threads racing on the exact same valid envelope
        var raceStore = new InMemoryPactOob1ReplayStore();
        for (int round = 1; round <= 50; round++)
        {
            var body = new MandateRevoke("agent", $"agent-{round}", "drill", (ulong)now);
            PactOob1SignResult signed = PactOob1Verifier.Sign(
                "live-node-sig-1",
                body,
                seq: (ulong)round,
                nonce: RandomNumberGenerator.GetBytes(12),
                iat: (ulong)now,
                exp: (ulong)(now + 300),
                privateKeyBytes32: signerPriv);

            var opts = new PactOob1VerificationOptions
            {
                PinnedKeys = keySet,
                NowUnixSeconds = now,
                ReplayStore = raceStore,
            };

            const int threadCount = 8;
            using var barrier = new Barrier(threadCount);
            var results = new PactOob1VerificationResult[threadCount];

            Task[] tasks = Enumerable.Range(0, threadCount).Select(idx => Task.Run(() =>
            {
                barrier.SignalAndWait();
                results[idx] = PactOob1Verifier.VerifyOffline(signed.CborBytes, opts);
            })).ToArray();
            await Task.WhenAll(tasks);

            Assert.Equal(1, results.Count(r => r.Ok));
            foreach (PactOob1VerificationResult rejected in results.Where(r => !r.Ok))
            {
                Assert.True(
                    rejected.ErrorCode is PactOob1ErrorCodes.ReplaySeq or PactOob1ErrorCodes.ReplayNonce,
                    $"Unexpected error code under contention: {rejected.ErrorCode}");
            }
        }

        Assert.Equal(50UL, raceStore.GetLastSeq("live-node-sig-1"));
    }

    [Fact]
    public void ParseAsciiFrame_RejectsTrailingNewlines_And_MaxIntChunkDoesNotOverflow()
    {
        byte[] payload = [0xa1, 0x01, 0x01];
        byte[] frameId = [0x01, 0x02, 0x03, 0x04];

        string[] frames = PactOob1Framing.EncodeAsciiFrames(payload, frameId, maxChunkChars: int.MaxValue);
        Assert.Single(frames);
        byte[][] binFrames = PactOob1Framing.EncodeBinaryFrames(payload, frameId, maxChunkBytes: int.MaxValue);
        Assert.Single(binFrames);

        string valid = frames[0];
        var lfEx = Assert.Throws<PactOob1FramingException>(() => PactOob1Framing.ParseAsciiFrame(valid + "\n"));
        Assert.Equal(PactOob1ErrorCodes.FrameMalformed, lfEx.ErrorCode);

        var crlfEx = Assert.Throws<PactOob1FramingException>(() => PactOob1Framing.ParseAsciiFrame(valid + "\r\n"));
        Assert.Equal(PactOob1ErrorCodes.FrameMalformed, crlfEx.ErrorCode);
    }

    [Fact]
    public void InvalidRecipientScalar_NullJwksEntries_And_LoneUtf16Surrogate_FailClosed()
    {
        var (keySet, signerPriv, _) = CreateFreshKeySet();
        long now = 1797300000;

        // Invalid 32-byte recipient scalars (d == 0 and d == n) fail closed with oob.e2e_decrypt_failed
        var body = new MandateRevoke("agent", "agent-01", "drill", (ulong)now);
        PactOob1SignResult signed = PactOob1Verifier.Sign(
            "live-node-sig-1",
            body,
            seq: 1,
            nonce: RandomNumberGenerator.GetBytes(12),
            iat: (ulong)now,
            exp: (ulong)(now + 300),
            privateKeyBytes32: signerPriv);
        PactOob1E2eEncryptResult encrypted = PactOob1Verifier.Encrypt(
            signed.CborBytes,
            keySet.FindByKid("live-node-enc-1")!);

        byte[] zeroScalar = new byte[32];
        byte[] orderScalar = PactOob1Crypto.BigIntegerToBytes32(PactOob1Crypto.P256N);
        foreach (byte[] badScalar in new[] { zeroScalar, orderScalar })
        {
            PactOob1VerificationResult res = PactOob1Verifier.VerifyOffline(
                encrypted.CborBytes,
                new PactOob1VerificationOptions
                {
                    PinnedKeys = keySet,
                    RecipientPrivateKeys = new Dictionary<string, byte[]> { ["live-node-enc-1"] = badScalar },
                    NowUnixSeconds = now,
                });
            Assert.False(res.Ok);
            Assert.Equal(PactOob1ErrorCodes.E2eDecryptFailed, res.ErrorCode);
        }

        // Null JWKS entries rejected cleanly without NRE
        Assert.Throws<System.Text.Json.JsonException>(() => PactOob1PinnedKeySet.FromJson("{\"keys\":[null]}"));
        Assert.Throws<ArgumentException>(() => new PactOob1PinnedKeySet([null!]));

        // Lone UTF-16 surrogate rejected cleanly with PactOob1CborException (oob.non_canonical_cbor)
        var cborEx = Assert.Throws<PactOob1CborException>(() =>
            PactOob1Cbor.Encode(PactCborValue.FromString("\uD800")));
        Assert.Equal(PactOob1ErrorCodes.NonCanonicalCbor, cborEx.ErrorCode);
    }
}
