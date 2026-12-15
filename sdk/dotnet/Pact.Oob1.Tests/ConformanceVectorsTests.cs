using System.Numerics;
using System.Text;
using System.Text.Json;
using Xunit;

namespace Pact.Oob1.Tests;

public sealed class ConformanceVectorsTests
{
    private static readonly string ProfileDir = ResolveProfileDir();
    private static readonly string VectorsDir = Path.Combine(ProfileDir, "vectors");
    private static readonly PactOob1PinnedKeySet PinnedKeys = PactOob1PinnedKeySet.FromJson(
        File.ReadAllText(Path.Combine(ProfileDir, "test-jwks.json")));
    private static readonly JsonDocument PrivateKeysDoc = JsonDocument.Parse(
        File.ReadAllText(Path.Combine(ProfileDir, "test-private-keys.json")));
    private static readonly Dictionary<string, byte[]> AllPrivateKeys = LoadPrivateKeys(PrivateKeysDoc);
    private static readonly Dictionary<string, byte[]> RecipientPrivateKeys = LoadPrivateKeys(PrivateKeysDoc, useFilter: "enc");

    private static string ResolveProfileDir()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null)
        {
            string candidate = Path.Combine(dir.FullName, "spec", "v2.3", "profiles", "pact-oob-1");
            if (Directory.Exists(Path.Combine(candidate, "vectors")))
            {
                return candidate;
            }

            dir = dir.Parent;
        }

        throw new DirectoryNotFoundException("Unable to locate spec/v2.3/profiles/pact-oob-1/vectors from test output directory.");
    }

    private static Dictionary<string, byte[]> LoadPrivateKeys(JsonDocument doc, string? useFilter = null)
    {
        var map = new Dictionary<string, byte[]>(StringComparer.Ordinal);
        foreach (JsonElement key in doc.RootElement.GetProperty("keys").EnumerateArray())
        {
            if (useFilter is not null && key.GetProperty("use").GetString() != useFilter)
            {
                continue;
            }

            string kid = key.GetProperty("kid").GetString()!;
            byte[] dBytes = Convert.FromHexString(key.GetProperty("d_hex").GetString()!);
            map[kid] = dBytes;
        }

        return map;
    }

    private static JsonDocument LoadVector(string filename) =>
        JsonDocument.Parse(File.ReadAllText(Path.Combine(VectorsDir, filename)));

    private static void AssertWireBudgets(int cborBytes, int asciiP1Chars)
    {
        Assert.True(
            cborBytes <= PactOob1Constants.MaxBinaryBudgetBytes,
            $"Binary size {cborBytes}B exceeds {PactOob1Constants.MaxBinaryBudgetBytes}B budget.");
        Assert.True(
            asciiP1Chars <= PactOob1Constants.MaxAsciiSinglePacketChars,
            $"ASCII P1 length {asciiP1Chars} exceeds {PactOob1Constants.MaxAsciiSinglePacketChars} char budget.");
    }

    private static void AssertSigStructureAndCanonicalRoundTrip(JsonElement vectorObj, byte[] rawBytes)
    {
        string expectedCborHex = vectorObj.GetProperty("cbor_hex").GetString()!;
        string expectedSigStructHex = vectorObj.GetProperty("sig_structure_hex").GetString()!;
        string expectedAsciiP1 = vectorObj.GetProperty("ascii_p1").GetString()!;

        // 1. Strict canonical CBOR decode & byte-for-byte re-encode parity
        PactCborValue decoded = PactOob1Cbor.Decode(rawBytes);
        byte[] reencoded = PactOob1Cbor.Encode(decoded);
        Assert.Equal(expectedCborHex, Convert.ToHexStringLower(reencoded));
        Assert.Equal(expectedAsciiP1, PactOob1Framing.EncodeSingleAscii(reencoded));

        // 2. Byte-for-byte Sig_structure parity
        var map = Assert.IsType<PactCborMap>(decoded);
        byte[] sigStruct = PactOob1Crypto.BuildSigStructureBytes(
            version: ((PactCborUnsignedInt)GetRequired(map, 1)).Value,
            alg: ((PactCborTextString)GetRequired(map, 3)).Value,
            kid: ((PactCborTextString)GetRequired(map, 4)).Value,
            type: ((PactCborUnsignedInt)GetRequired(map, 5)).Value,
            seq: ((PactCborUnsignedInt)GetRequired(map, 6)).Value,
            nonce: ((PactCborByteString)GetRequired(map, 7)).Memory.Span,
            iat: ((PactCborUnsignedInt)GetRequired(map, 8)).Value,
            exp: ((PactCborUnsignedInt)GetRequired(map, 9)).Value,
            body: (PactCborMap)GetRequired(map, 10));

        Assert.Equal(expectedSigStructHex, Convert.ToHexStringLower(sigStruct));

        // 3. Deterministic RFC 6979 ES256 signature reproduction parity
        string kid = ((PactCborTextString)GetRequired(map, 4)).Value;
        string expectedSigHex = vectorObj.GetProperty("sig_p1363_hex").GetString()!;
        if (AllPrivateKeys.TryGetValue(kid, out byte[]? privKey))
        {
            byte[] reproducedSig = PactOob1Crypto.SignEs256P1363Deterministic(privKey, sigStruct);
            Assert.Equal(expectedSigHex, Convert.ToHexStringLower(reproducedSig));
        }
    }

    private static PactCborValue GetRequired(PactCborMap map, ulong key)
    {
        Assert.True(map.TryGetValue(key, out PactCborValue? val));
        return val!;
    }

    [Fact]
    public void Prim01_Crc16_P256CurveMath_Sec1RoundTrip_And_Rfc6979()
    {
        // CRC-16/CCITT-FALSE standard check value
        ushort check = PactOob1Crypto.Crc16CcittFalse("123456789"u8);
        Assert.Equal((ushort)0x29B1, check);

        // NIST P-256 on-curve / off-curve checks
        Assert.True(PactOob1Crypto.IsOnP256Curve(PactOob1Crypto.P256Gx, PactOob1Crypto.P256Gy));
        Assert.False(PactOob1Crypto.IsOnP256Curve(PactOob1Crypto.P256Gx, PactOob1Crypto.P256Gy + BigInteger.One));
        Assert.False(PactOob1Crypto.IsOnP256Curve(BigInteger.Zero, BigInteger.Zero));
        Assert.False(PactOob1Crypto.IsOnP256Curve(PactOob1Crypto.P256P, BigInteger.One));

        // SEC1 compressed & uncompressed round-trip for node-beta-enc-1
        JsonElement beta = PrivateKeysDoc.RootElement.GetProperty("keys")
            .EnumerateArray()
            .Single(k => k.GetProperty("kid").GetString() == "node-beta-enc-1");
        byte[] xBytes = Convert.FromHexString(beta.GetProperty("x_hex").GetString()!);
        byte[] yBytes = Convert.FromHexString(beta.GetProperty("y_hex").GetString()!);
        string expectedCompressedHex = beta.GetProperty("pub_compressed_hex").GetString()!;

        byte[] compressed = PactOob1Crypto.CompressP256Point(xBytes, yBytes);
        Assert.Equal(expectedCompressedHex, Convert.ToHexStringLower(compressed));

        P256PublicKeyPoint decompressed = PactOob1Crypto.DecompressP256Point(compressed);
        Assert.Equal(beta.GetProperty("x_hex").GetString(), Convert.ToHexStringLower(decompressed.X));
        Assert.Equal(beta.GetProperty("y_hex").GetString(), Convert.ToHexStringLower(decompressed.Y));

        P256PublicKeyPoint decodedUncompressed = PactOob1Crypto.DecodeUncompressedP256Point(decompressed.Uncompressed);
        Assert.Equal(expectedCompressedHex, Convert.ToHexStringLower(decodedUncompressed.Compressed));

        // Official RFC 6979 Appendix A.2.5 (P-256 / SHA-256, msg="sample")
        byte[] rfcPriv = Convert.FromHexString("c9afa9d845ba75166b5c215767b1d6934e50c3db36e89b127b8a622b120f6721");
        byte[] rfcSig = PactOob1Crypto.SignEs256P1363Deterministic(rfcPriv, "sample"u8);
        Assert.Equal(
            "efd48b2aacb6a8fd1140dd9cd45e81d69d2c877b56aaf991c34d0ea84eaf3716",
            Convert.ToHexStringLower(rfcSig.AsSpan(0, 32)));
        Assert.Equal(
            "f7cb1c942d657c41d436c7a1b6e29f65f3e900dbb9aff4064dc4ab2f843acda8",
            Convert.ToHexStringLower(rfcSig.AsSpan(32, 32)));
    }

    [Fact]
    public void Vector01_DecideReqSigned_ByteForByteParityAndVerify()
    {
        using JsonDocument doc = LoadVector("01-decide-req-signed.json");
        JsonElement v = doc.RootElement;
        byte[] bytes = Convert.FromHexString(v.GetProperty("cbor_hex").GetString()!);
        string asciiP1 = v.GetProperty("ascii_p1").GetString()!;

        Assert.Equal(v.GetProperty("cbor_bytes").GetInt32(), bytes.Length);
        Assert.Equal(v.GetProperty("ascii_p1_chars").GetInt32(), asciiP1.Length);
        AssertWireBudgets(bytes.Length, asciiP1.Length);
        AssertSigStructureAndCanonicalRoundTrip(v, bytes);

        var opts = new PactOob1VerificationOptions
        {
            PinnedKeys = PinnedKeys,
            NowUnixSeconds = v.GetProperty("now").GetInt64(),
            ClockSkewSeconds = v.GetProperty("clock_skew_seconds").GetInt64(),
        };

        PactOob1VerificationResult resBin = PactOob1Verifier.VerifyOffline(bytes, opts);
        Assert.True(resBin.Ok, resBin.Reason);
        Assert.Equal("decide.req", resBin.Envelope!.TypeName);
        Assert.Equal("cryptographic", resBin.Verification!.VerificationLevel);
        var typed = Assert.IsType<DecideRequest>(resBin.Envelope.TypedBody);
        Assert.Equal("req-10001", typed.ReqId.StringValue);
        Assert.Equal("site-grid-west-01/feeder-a", typed.SubjectRef);

        // Verify typed model round-trips to exact same CBOR & Sig_structure bytes
        PactOob1SignResult reSigned = PactOob1Verifier.Sign(
            resBin.Envelope.Kid,
            typed,
            resBin.Envelope.Seq,
            resBin.Envelope.Nonce,
            resBin.Envelope.Iat,
            resBin.Envelope.Exp,
            AllPrivateKeys[resBin.Envelope.Kid],
            deterministicRfc6979: true);
        Assert.Equal(v.GetProperty("cbor_hex").GetString(), Convert.ToHexStringLower(reSigned.CborBytes));

        PactOob1VerificationResult resAscii = PactOob1Verifier.VerifyOffline(asciiP1, opts);
        Assert.True(resAscii.Ok, resAscii.Reason);
    }

    [Fact]
    public void Vector02_DecideResSigned_And_ExecutionBoundaryViolationRejected()
    {
        using JsonDocument doc = LoadVector("02-decide-res-signed.json");
        JsonElement v = doc.RootElement;
        byte[] bytes = Convert.FromHexString(v.GetProperty("cbor_hex").GetString()!);
        string asciiP1 = v.GetProperty("ascii_p1").GetString()!;

        AssertWireBudgets(bytes.Length, asciiP1.Length);
        AssertSigStructureAndCanonicalRoundTrip(v, bytes);

        var opts = new PactOob1VerificationOptions
        {
            PinnedKeys = PinnedKeys,
            NowUnixSeconds = v.GetProperty("now").GetInt64(),
            ClockSkewSeconds = v.GetProperty("clock_skew_seconds").GetInt64(),
        };

        PactOob1VerificationResult res = PactOob1Verifier.VerifyOffline(asciiP1, opts);
        Assert.True(res.Ok, res.Reason);
        var body = Assert.IsType<DecideResponse>(res.Envelope!.TypedBody);
        Assert.False(body.ExecutionAuthorised);
        Assert.Equal("allow", body.Verdict);
        Assert.Equal(37UL, body.LatencyMs);

        // Negative PACT §25 execution_authorised = true sub-case
        JsonElement neg = v.GetProperty("negative_execution_boundary_subcase");
        byte[] negBytes = Convert.FromHexString(neg.GetProperty("cbor_hex").GetString()!);
        PactOob1VerificationResult negRes = PactOob1Verifier.VerifyOffline(negBytes, opts);
        Assert.False(negRes.Ok);
        Assert.Equal(neg.GetProperty("expected_error_code").GetString(), negRes.ErrorCode);
    }

    [Fact]
    public void Vector03_MandateRevokeKill_ByteForByteParityAndVerify()
    {
        using JsonDocument doc = LoadVector("03-mandate-revoke-kill.json");
        JsonElement v = doc.RootElement;
        byte[] bytes = Convert.FromHexString(v.GetProperty("cbor_hex").GetString()!);
        string asciiP1 = v.GetProperty("ascii_p1").GetString()!;

        AssertWireBudgets(bytes.Length, asciiP1.Length);
        AssertSigStructureAndCanonicalRoundTrip(v, bytes);

        var opts = new PactOob1VerificationOptions
        {
            PinnedKeys = PinnedKeys,
            NowUnixSeconds = v.GetProperty("now").GetInt64(),
            ClockSkewSeconds = v.GetProperty("clock_skew_seconds").GetInt64(),
        };

        PactOob1VerificationResult res = PactOob1Verifier.VerifyOffline(asciiP1, opts);
        Assert.True(res.Ok, res.Reason);
        Assert.Equal("mandate.revoke", res.Envelope!.TypeName);
        var body = Assert.IsType<MandateRevoke>(res.Envelope.TypedBody);
        Assert.Equal("node_estop", body.TargetKind);
        Assert.Equal("node-alpha-01", body.TargetId);
    }

    [Fact]
    public void Vector04_EscalateReqAndAck_PairedBinding_And_NonHumanRejected()
    {
        using JsonDocument doc = LoadVector("04-escalate-req-and-ack.json");
        JsonElement v = doc.RootElement;
        JsonElement reqObj = v.GetProperty("escalate_req");
        JsonElement ackObj = v.GetProperty("escalate_ack");

        byte[] reqBytes = Convert.FromHexString(reqObj.GetProperty("cbor_hex").GetString()!);
        byte[] ackBytes = Convert.FromHexString(ackObj.GetProperty("cbor_hex").GetString()!);

        AssertWireBudgets(reqBytes.Length, reqObj.GetProperty("ascii_p1_chars").GetInt32());
        AssertWireBudgets(ackBytes.Length, ackObj.GetProperty("ascii_p1_chars").GetInt32());
        AssertSigStructureAndCanonicalRoundTrip(reqObj, reqBytes);
        AssertSigStructureAndCanonicalRoundTrip(ackObj, ackBytes);

        long now = v.GetProperty("now").GetInt64();
        long skew = v.GetProperty("clock_skew_seconds").GetInt64();

        PactOob1VerificationResult reqRes = PactOob1Verifier.VerifyOffline(
            reqObj.GetProperty("ascii_p1").GetString()!,
            new PactOob1VerificationOptions { PinnedKeys = PinnedKeys, NowUnixSeconds = now, ClockSkewSeconds = skew });
        Assert.True(reqRes.Ok, reqRes.Reason);
        var escReq = Assert.IsType<EscalateRequest>(reqRes.Envelope!.TypedBody);

        var pending = new PactOob1PendingEscalation(escReq.EscalationId, escReq.ChallengeNonce, escReq.ActionDigest);
        PactOob1VerificationResult ackRes = PactOob1Verifier.VerifyOffline(
            ackObj.GetProperty("ascii_p1").GetString()!,
            new PactOob1VerificationOptions
            {
                PinnedKeys = PinnedKeys,
                NowUnixSeconds = now,
                ClockSkewSeconds = skew,
                PendingEscalation = pending,
            });
        Assert.True(ackRes.Ok, ackRes.Reason);
        var escAck = Assert.IsType<EscalateAck>(ackRes.Envelope!.TypedBody);
        Assert.Equal("approve", escAck.Decision);
        Assert.Equal(PactOob1Constants.HumanPrincipalRole, ackRes.Verification!.SignerRole);

        // Negative sub-case: decision_node cannot issue escalate.ack
        JsonElement badAck = v.GetProperty("negative_non_human_ack_subcase");
        PactOob1VerificationResult badAckRes = PactOob1Verifier.VerifyOffline(
            Convert.FromHexString(badAck.GetProperty("cbor_hex").GetString()!),
            new PactOob1VerificationOptions
            {
                PinnedKeys = PinnedKeys,
                NowUnixSeconds = now,
                ClockSkewSeconds = skew,
                PendingEscalation = pending,
            });
        Assert.False(badAckRes.Ok);
        Assert.Equal(badAck.GetProperty("expected_error_code").GetString(), badAckRes.ErrorCode);
    }

    [Fact]
    public void Vector05_AuditAnchorSigned_ByteForByteParityAndVerify()
    {
        using JsonDocument doc = LoadVector("05-audit-anchor-signed.json");
        JsonElement v = doc.RootElement;
        byte[] bytes = Convert.FromHexString(v.GetProperty("cbor_hex").GetString()!);
        string asciiP1 = v.GetProperty("ascii_p1").GetString()!;

        AssertWireBudgets(bytes.Length, asciiP1.Length);
        AssertSigStructureAndCanonicalRoundTrip(v, bytes);

        PactOob1VerificationResult res = PactOob1Verifier.VerifyOffline(
            asciiP1,
            new PactOob1VerificationOptions
            {
                PinnedKeys = PinnedKeys,
                NowUnixSeconds = v.GetProperty("now").GetInt64(),
                ClockSkewSeconds = v.GetProperty("clock_skew_seconds").GetInt64(),
            });
        Assert.True(res.Ok, res.Reason);
        Assert.Equal("audit.anchor", res.Envelope!.TypeName);
        var body = Assert.IsType<AuditAnchor>(res.Envelope.TypedBody);
        Assert.Equal(128UL, body.Height);
        Assert.Equal(256UL, body.EventCount);
    }

    [Fact]
    public void Vector06_E2eEncryptedRoundTrip_All9Intermediates_DecryptVerify_And_TamperedTagRejected()
    {
        using JsonDocument doc = LoadVector("06-e2e-encrypted-roundtrip.json");
        JsonElement v = doc.RootElement;
        string rkid = v.GetProperty("rkid").GetString()!;
        byte[] outerBytes = Convert.FromHexString(v.GetProperty("outer_e2e_cbor_hex").GetString()!);
        byte[] innerBytes = Convert.FromHexString(v.GetProperty("inner_signed_cbor_hex").GetString()!);
        string asciiP1 = v.GetProperty("ascii_p1").GetString()!;

        AssertWireBudgets(outerBytes.Length, asciiP1.Length);
        Assert.Equal(v.GetProperty("outer_e2e_cbor_hex").GetString(), Convert.ToHexStringLower(PactOob1Cbor.Encode(PactOob1Cbor.Decode(outerBytes))));

        // 1. Encrypt from inner_signed_cbor_hex + deterministic epk & iv -> byte-for-byte parity on all 9 intermediates + outer CBOR
        PactOob1Jwk recipientJwk = PinnedKeys.FindByKid(rkid)!;
        byte[] epkPriv = AllPrivateKeys[v.GetProperty("epk_test_key_id").GetString()!];
        byte[] iv = Convert.FromHexString(v.GetProperty("iv_hex").GetString()!);

        PactOob1E2eEncryptResult encrypted = PactOob1Verifier.Encrypt(innerBytes, recipientJwk, epkPriv, iv);
        Assert.Equal(v.GetProperty("epk_compressed_hex").GetString(), Convert.ToHexStringLower(encrypted.Intermediates.EpkCompressed));
        Assert.Equal(v.GetProperty("shared_secret_hex").GetString(), Convert.ToHexStringLower(encrypted.Intermediates.SharedSecret));
        Assert.Equal(v.GetProperty("salt_hex").GetString(), Convert.ToHexStringLower(encrypted.Intermediates.Salt));
        Assert.Equal(v.GetProperty("info_hex").GetString(), Convert.ToHexStringLower(encrypted.Intermediates.Info));
        Assert.Equal(v.GetProperty("aad_hex").GetString(), Convert.ToHexStringLower(encrypted.Intermediates.Aad));
        Assert.Equal(v.GetProperty("cek_hex").GetString(), Convert.ToHexStringLower(encrypted.Intermediates.Cek));
        Assert.Equal(v.GetProperty("iv_hex").GetString(), Convert.ToHexStringLower(encrypted.Intermediates.Iv));
        Assert.Equal(v.GetProperty("ct_hex").GetString(), Convert.ToHexStringLower(encrypted.Intermediates.Ciphertext));
        Assert.Equal(v.GetProperty("tag_hex").GetString(), Convert.ToHexStringLower(encrypted.Intermediates.Tag));
        Assert.Equal(v.GetProperty("outer_e2e_cbor_hex").GetString(), Convert.ToHexStringLower(encrypted.CborBytes));
        Assert.Equal(asciiP1, encrypted.AsciiP1);

        // 2. Decrypt directly via PactOob1Crypto.DecryptE2e -> byte-for-byte parity on all 9 intermediates + inner_signed_cbor
        var outerMap = Assert.IsType<PactCborMap>(PactOob1Cbor.Decode(outerBytes));
        PactOob1E2eDecryptResult dec = PactOob1Crypto.DecryptE2e(outerMap, RecipientPrivateKeys[rkid]);
        Assert.True(dec.Success, dec.Reason);
        Assert.Equal(v.GetProperty("epk_compressed_hex").GetString(), Convert.ToHexStringLower(dec.Intermediates!.EpkCompressed));
        Assert.Equal(v.GetProperty("shared_secret_hex").GetString(), Convert.ToHexStringLower(dec.Intermediates.SharedSecret));
        Assert.Equal(v.GetProperty("salt_hex").GetString(), Convert.ToHexStringLower(dec.Intermediates.Salt));
        Assert.Equal(v.GetProperty("info_hex").GetString(), Convert.ToHexStringLower(dec.Intermediates.Info));
        Assert.Equal(v.GetProperty("aad_hex").GetString(), Convert.ToHexStringLower(dec.Intermediates.Aad));
        Assert.Equal(v.GetProperty("cek_hex").GetString(), Convert.ToHexStringLower(dec.Intermediates.Cek));
        Assert.Equal(v.GetProperty("iv_hex").GetString(), Convert.ToHexStringLower(dec.Intermediates.Iv));
        Assert.Equal(v.GetProperty("ct_hex").GetString(), Convert.ToHexStringLower(dec.Intermediates.Ciphertext));
        Assert.Equal(v.GetProperty("tag_hex").GetString(), Convert.ToHexStringLower(dec.Intermediates.Tag));
        Assert.Equal(v.GetProperty("inner_signed_cbor_hex").GetString(), Convert.ToHexStringLower(dec.PlaintextBytes!));

        // 3. Full VerifyOffline decrypt + inner ES256 verification
        var opts = new PactOob1VerificationOptions
        {
            PinnedKeys = PinnedKeys,
            RecipientPrivateKeys = RecipientPrivateKeys,
            NowUnixSeconds = v.GetProperty("now").GetInt64(),
            ClockSkewSeconds = v.GetProperty("clock_skew_seconds").GetInt64(),
        };
        PactOob1VerificationResult verified = PactOob1Verifier.VerifyOffline(asciiP1, opts);
        Assert.True(verified.Ok, verified.Reason);
        Assert.NotNull(verified.E2e);
        Assert.True(verified.E2e!.Decrypted);
        Assert.Equal(rkid, verified.E2e.Rkid);
        Assert.Equal(v.GetProperty("inner_signed_cbor_hex").GetString(), Convert.ToHexStringLower(verified.E2e.PlaintextBytes));

        // 4. Tampered GCM tag must fail closed
        JsonElement tampered = v.GetProperty("negative_tampered_tag_subcase");
        PactOob1VerificationResult badRes = PactOob1Verifier.VerifyOffline(
            Convert.FromHexString(tampered.GetProperty("outer_e2e_cbor_hex").GetString()!),
            opts);
        Assert.False(badRes.Ok);
        Assert.Equal(tampered.GetProperty("expected_error_code").GetString(), badRes.ErrorCode);
    }

    [Fact]
    public void Vector07_MultiSegmentReassemblyValid_OutOfOrder_And_ReframingParity()
    {
        using JsonDocument doc = LoadVector("07-multisegment-reassembly-valid.json");
        JsonElement v = doc.RootElement;
        string expectedHex = v.GetProperty("expected_payload_cbor_hex").GetString()!;
        byte[] expectedBytes = Convert.FromHexString(expectedHex);
        byte[] frameIdBytes = Convert.FromHexString(v.GetProperty("frame_id_hex").GetString()!);

        var opts = new PactOob1VerificationOptions
        {
            PinnedKeys = PinnedKeys,
            RecipientPrivateKeys = RecipientPrivateKeys,
            NowUnixSeconds = v.GetProperty("now").GetInt64(),
            ClockSkewSeconds = v.GetProperty("clock_skew_seconds").GetInt64(),
        };

        // ASCII out-of-order reassembly + verify
        string[] asciiOutOfOrder = v.GetProperty("ascii_segments_out_of_order")
            .EnumerateArray()
            .Select(e => e.GetString()!)
            .ToArray();
        ReassembledFrameResult asciiResult = PactOob1Framing.ReassembleAsciiFrames(asciiOutOfOrder);
        Assert.Equal(expectedHex, Convert.ToHexStringLower(asciiResult.PayloadBytes));
        PactOob1VerificationResult asciiVerified = PactOob1Verifier.VerifyOffline(asciiResult.PayloadBytes, opts);
        Assert.True(asciiVerified.Ok, asciiVerified.Reason);

        // Round-trip ASCII re-framing byte-for-byte parity
        string[] asciiCanonicalExpected = v.GetProperty("ascii_segments_canonical")
            .EnumerateArray()
            .Select(e => e.GetString()!)
            .ToArray();
        string[] asciiReframed = PactOob1Framing.EncodeAsciiFrames(
            expectedBytes,
            frameIdBytes,
            maxChunkChars: v.GetProperty("ascii_max_chunk_chars").GetInt32());
        Assert.Equal(asciiCanonicalExpected, asciiReframed);

        // Binary out-of-order reassembly + verify
        byte[][] binaryOutOfOrder = v.GetProperty("binary_segments_out_of_order_hex")
            .EnumerateArray()
            .Select(e => Convert.FromHexString(e.GetString()!))
            .ToArray();
        ReassembledFrameResult binaryResult = PactOob1Framing.ReassembleBinaryFrames(binaryOutOfOrder);
        Assert.Equal(expectedHex, Convert.ToHexStringLower(binaryResult.PayloadBytes));
        PactOob1VerificationResult binaryVerified = PactOob1Verifier.VerifyOffline(binaryResult.PayloadBytes, opts);
        Assert.True(binaryVerified.Ok, binaryVerified.Reason);

        // Round-trip Binary re-framing byte-for-byte parity
        string[] binaryCanonicalExpected = v.GetProperty("binary_segments_canonical_hex")
            .EnumerateArray()
            .Select(e => e.GetString()!)
            .ToArray();
        byte[][] binaryReframed = PactOob1Framing.EncodeBinaryFrames(
            expectedBytes,
            frameIdBytes,
            maxChunkBytes: v.GetProperty("binary_max_chunk_bytes").GetInt32());
        Assert.Equal(binaryCanonicalExpected, binaryReframed.Select(Convert.ToHexStringLower).ToArray());
    }

    [Fact]
    public void Vector08_BadSignatureAndTampered_AllCasesRejectedWithoutPoisoningReplayState()
    {
        using JsonDocument doc = LoadVector("08-bad-signature-tampered.json");
        JsonElement v = doc.RootElement;
        var replayStore = new InMemoryPactOob1ReplayStore();
        var opts = new PactOob1VerificationOptions
        {
            PinnedKeys = PinnedKeys,
            NowUnixSeconds = v.GetProperty("now").GetInt64(),
            ClockSkewSeconds = v.GetProperty("clock_skew_seconds").GetInt64(),
            ReplayStore = replayStore,
        };

        foreach (JsonElement c in v.GetProperty("cases").EnumerateArray())
        {
            byte[] cbor = Convert.FromHexString(c.GetProperty("cbor_hex").GetString()!);
            PactOob1VerificationResult res = PactOob1Verifier.VerifyOffline(cbor, opts);
            Assert.False(res.Ok, $"Case {c.GetProperty("name").GetString()} must fail.");
            Assert.Equal(c.GetProperty("expected_error_code").GetString(), res.ErrorCode);
        }

        // Forged/invalid envelopes must NEVER poison replay state
        Assert.Equal(0UL, replayStore.GetLastSeq("node-alpha-sig-1"));
    }

    [Fact]
    public void Vector09_ReplayedNonceAndSeq_And_NoReplayPoisoningOnBadSig()
    {
        using JsonDocument doc = LoadVector("09-replayed-nonce-and-seq.json");
        JsonElement v = doc.RootElement;
        var replayStore = new InMemoryPactOob1ReplayStore();
        var opts = new PactOob1VerificationOptions
        {
            PinnedKeys = PinnedKeys,
            NowUnixSeconds = v.GetProperty("now").GetInt64(),
            ClockSkewSeconds = v.GetProperty("clock_skew_seconds").GetInt64(),
            ReplayStore = replayStore,
        };

        // First feed a tampered high-seq packet; verify it does NOT poison replay state before step 1
        byte[] firstStepBytes = Convert.FromHexString(v.GetProperty("sequence")[0].GetProperty("cbor_hex").GetString()!);
        byte[] tamperedFirst = firstStepBytes.ToArray();
        tamperedFirst[^1] ^= 0x01;
        PactOob1VerificationResult poisonedAttempt = PactOob1Verifier.VerifyOffline(tamperedFirst, opts);
        Assert.False(poisonedAttempt.Ok);
        Assert.Equal(PactOob1ErrorCodes.InvalidSignature, poisonedAttempt.ErrorCode);
        Assert.Equal(0UL, replayStore.GetLastSeq("node-alpha-sig-1"));

        foreach (JsonElement step in v.GetProperty("sequence").EnumerateArray())
        {
            byte[] cbor = Convert.FromHexString(step.GetProperty("cbor_hex").GetString()!);
            PactOob1VerificationResult res = PactOob1Verifier.VerifyOffline(cbor, opts);
            string expect = step.GetProperty("expect").GetString()!;
            if (expect == "accept")
            {
                Assert.True(res.Ok, $"Step {step.GetProperty("step").GetString()} expected accept: {res.Reason}");
            }
            else
            {
                Assert.False(res.Ok, $"Step {step.GetProperty("step").GetString()} expected reject.");
                Assert.Equal(step.GetProperty("expected_error_code").GetString(), res.ErrorCode);
            }
        }
    }

    [Fact]
    public void Vector10_ExpiredAndFutureClockSkew_AllCasesMatch()
    {
        using JsonDocument doc = LoadVector("10-expired-and-future-skew.json");
        JsonElement v = doc.RootElement;
        var opts = new PactOob1VerificationOptions
        {
            PinnedKeys = PinnedKeys,
            NowUnixSeconds = v.GetProperty("now").GetInt64(),
            ClockSkewSeconds = v.GetProperty("clock_skew_seconds").GetInt64(),
        };

        foreach (JsonElement c in v.GetProperty("cases").EnumerateArray())
        {
            byte[] cbor = Convert.FromHexString(c.GetProperty("cbor_hex").GetString()!);
            PactOob1VerificationResult res = PactOob1Verifier.VerifyOffline(cbor, opts);
            if (c.GetProperty("expect").GetString() == "accept")
            {
                Assert.True(res.Ok, $"Case {c.GetProperty("name").GetString()} expected accept: {res.Reason}");
            }
            else
            {
                Assert.False(res.Ok, $"Case {c.GetProperty("name").GetString()} expected reject.");
                Assert.Equal(c.GetProperty("expected_error_code").GetString(), res.ErrorCode);
            }
        }
    }

    [Fact]
    public void Vector11_SpoofedTransportMetadata_AllCasesRejectedFailClosed()
    {
        using JsonDocument doc = LoadVector("11-spoofed-transport-metadata.json");
        JsonElement v = doc.RootElement;
        long now = v.GetProperty("now").GetInt64();
        long skew = v.GetProperty("clock_skew_seconds").GetInt64();

        foreach (JsonElement c in v.GetProperty("cases").EnumerateArray())
        {
            JsonElement meta = c.GetProperty("untrusted_transport_metadata");
            var transportMeta = new PactOob1TransportMetadata(
                Channel: meta.TryGetProperty("channel", out JsonElement ch) ? ch.GetString() : null,
                SenderMsisdn: meta.TryGetProperty("sender_msisdn", out JsonElement msisdn) ? msisdn.GetString() : null,
                DevEui: meta.TryGetProperty("dev_eui", out JsonElement dev) ? dev.GetString() : null,
                Imei: meta.TryGetProperty("imei", out JsonElement imei) ? imei.GetString() : null,
                CarrierVerifiedFlag: meta.TryGetProperty("carrier_verified_flag", out JsonElement cv) ? cv.GetBoolean() : null);

            byte[] cbor = Convert.FromHexString(c.GetProperty("cbor_hex").GetString()!);
            PactOob1VerificationResult res = PactOob1Verifier.VerifyOffline(
                cbor,
                new PactOob1VerificationOptions
                {
                    PinnedKeys = PinnedKeys,
                    NowUnixSeconds = now,
                    ClockSkewSeconds = skew,
                    TransportMetadata = transportMeta,
                });
            Assert.False(res.Ok, $"Case {c.GetProperty("name").GetString()} must fail despite spoofed transport metadata.");
            Assert.Equal(c.GetProperty("expected_error_code").GetString(), res.ErrorCode);
        }
    }

    [Fact]
    public void Vector12_InvalidJwksOffCurveAndAlgDowngrade_AllCasesRejected()
    {
        using JsonDocument doc = LoadVector("12-invalid-jwks-off-curve-and-alg-downgrade.json");
        JsonElement v = doc.RootElement;
        var opts = new PactOob1VerificationOptions
        {
            PinnedKeys = PinnedKeys,
            RecipientPrivateKeys = RecipientPrivateKeys,
            NowUnixSeconds = v.GetProperty("now").GetInt64(),
            ClockSkewSeconds = v.GetProperty("clock_skew_seconds").GetInt64(),
        };

        foreach (JsonElement c in v.GetProperty("cases").EnumerateArray())
        {
            byte[] cbor = Convert.FromHexString(c.GetProperty("cbor_hex").GetString()!);
            PactOob1VerificationResult res = PactOob1Verifier.VerifyOffline(cbor, opts);
            Assert.False(res.Ok, $"Case {c.GetProperty("name").GetString()} must fail.");
            Assert.Equal(c.GetProperty("expected_error_code").GetString(), res.ErrorCode);
        }
    }

    [Fact]
    public void Vector13_MultiSegmentCorruptTruncatedDuplicate_AllCasesRejected()
    {
        using JsonDocument doc = LoadVector("13-multisegment-corrupt-truncated-duplicate.json");
        JsonElement v = doc.RootElement;

        foreach (JsonElement c in v.GetProperty("cases").EnumerateArray())
        {
            string expectedCode = c.GetProperty("expected_error_code").GetString()!;
            string framing = c.GetProperty("framing").GetString()!;
            PactOob1FramingException ex = Assert.Throws<PactOob1FramingException>(() =>
            {
                if (framing == "ascii")
                {
                    string[] segments = c.GetProperty("segments").EnumerateArray().Select(s => s.GetString()!).ToArray();
                    PactOob1Framing.ReassembleAsciiFrames(segments);
                }
                else
                {
                    byte[][] frames = c.GetProperty("segments_hex").EnumerateArray().Select(s => Convert.FromHexString(s.GetString()!)).ToArray();
                    PactOob1Framing.ReassembleBinaryFrames(frames);
                }
            });
            Assert.Equal(expectedCode, ex.ErrorCode);
        }
    }

    [Fact]
    public void Vector14_NonCanonicalCbor_AllCasesRejected()
    {
        using JsonDocument doc = LoadVector("14-non-canonical-cbor.json");
        JsonElement v = doc.RootElement;
        var opts = new PactOob1VerificationOptions
        {
            PinnedKeys = PinnedKeys,
            NowUnixSeconds = v.GetProperty("now").GetInt64(),
            ClockSkewSeconds = v.GetProperty("clock_skew_seconds").GetInt64(),
        };

        foreach (JsonElement c in v.GetProperty("cases").EnumerateArray())
        {
            byte[] cbor = Convert.FromHexString(c.GetProperty("cbor_hex").GetString()!);
            PactOob1VerificationResult res = PactOob1Verifier.VerifyOffline(cbor, opts);
            Assert.False(res.Ok, $"Case {c.GetProperty("name").GetString()} must fail.");
            Assert.Equal(c.GetProperty("expected_error_code").GetString(), res.ErrorCode);
        }
    }

    [Fact]
    public void Reg01_JwkMissingEmptyOrCrossUse_All10CasesFailClosedWithAlgDisallowed()
    {
        using JsonDocument v02Doc = LoadVector("02-decide-res-signed.json");
        using JsonDocument v06Doc = LoadVector("06-e2e-encrypted-roundtrip.json");
        JsonElement v02 = v02Doc.RootElement;
        JsonElement v06 = v06Doc.RootElement;
        byte[] v02Bytes = Convert.FromHexString(v02.GetProperty("cbor_hex").GetString()!);
        byte[] v06Bytes = Convert.FromHexString(v06.GetProperty("outer_e2e_cbor_hex").GetString()!);

        PactOob1PinnedKeySet CloneWithMutatedKey(string targetKid, Func<PactOob1Jwk, PactOob1Jwk> mutator) =>
            new(PinnedKeys.Keys.Select(k => k.Kid == targetKid ? mutator(k) : k));

        // 5 mode=1 cases
        (string Label, Func<PactOob1Jwk, PactOob1Jwk> Mutator)[] mode1Cases =
        [
            ("mode1-missing-use", k => k with { Use = null }),
            ("mode1-empty-use", k => k with { Use = string.Empty }),
            ("mode1-missing-alg", k => k with { Alg = null }),
            ("mode1-empty-alg", k => k with { Alg = string.Empty }),
            ("mode1-cross-use-enc", k => k with { Use = "enc" }),
        ];

        foreach (var (label, mutator) in mode1Cases)
        {
            PactOob1VerificationResult res = PactOob1Verifier.VerifyOffline(
                v02Bytes,
                new PactOob1VerificationOptions
                {
                    PinnedKeys = CloneWithMutatedKey("node-alpha-sig-1", mutator),
                    NowUnixSeconds = v02.GetProperty("now").GetInt64(),
                    ClockSkewSeconds = v02.GetProperty("clock_skew_seconds").GetInt64(),
                });
            Assert.False(res.Ok, $"{label} must fail closed.");
            Assert.Equal(PactOob1ErrorCodes.AlgDisallowed, res.ErrorCode);
        }

        // 5 mode=2 cases
        (string Label, Func<PactOob1Jwk, PactOob1Jwk> Mutator)[] mode2Cases =
        [
            ("mode2-missing-use", k => k with { Use = null }),
            ("mode2-empty-use", k => k with { Use = string.Empty }),
            ("mode2-missing-alg", k => k with { Alg = null }),
            ("mode2-empty-alg", k => k with { Alg = string.Empty }),
            ("mode2-cross-use-sig", k => k with { Use = "sig" }),
        ];

        foreach (var (label, mutator) in mode2Cases)
        {
            PactOob1VerificationResult res = PactOob1Verifier.VerifyOffline(
                v06Bytes,
                new PactOob1VerificationOptions
                {
                    PinnedKeys = CloneWithMutatedKey("node-beta-enc-1", mutator),
                    RecipientPrivateKeys = RecipientPrivateKeys,
                    NowUnixSeconds = v06.GetProperty("now").GetInt64(),
                    ClockSkewSeconds = v06.GetProperty("clock_skew_seconds").GetInt64(),
                });
            Assert.False(res.Ok, $"{label} must fail closed.");
            Assert.Equal(PactOob1ErrorCodes.AlgDisallowed, res.ErrorCode);
        }
    }
}
