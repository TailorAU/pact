using System.Numerics;
using System.Security.Cryptography;
using System.Text;

namespace Pact.Oob1;

/// <summary>
/// Replay-protection state store enforcing per-<c>kid</c> strictly monotonic sequence numbers
/// (<c>seq &gt; last_seen_seq</c>) and seen-nonce rejection.
/// Implementations MUST keep <see cref="TryCheck"/> side-effect-free and MUST perform an atomic
/// re-check and state mutation inside <see cref="TryCommit"/> so concurrent verification of the same
/// or out-of-order envelopes cannot double-accept or roll back <c>last_seen_seq</c>.
/// </summary>
public interface IPactOob1ReplayStore
{
    /// <summary>
    /// Checks whether <paramref name="seq"/> and <paramref name="nonce"/> are fresh for <paramref name="kid"/>
    /// without mutating stored state.
    /// </summary>
    /// <param name="kid">Signer key identifier.</param>
    /// <param name="seq">Envelope sequence number.</param>
    /// <param name="nonce">Envelope nonce bytes.</param>
    /// <param name="errorCode">Populated with <c>oob.replay_seq</c> or <c>oob.replay_nonce</c> on rejection.</param>
    /// <param name="reason">Populated with diagnostic details on rejection.</param>
    /// <returns><c>true</c> if the sequence number and nonce have not been replayed; otherwise <c>false</c>.</returns>
    bool TryCheck(string kid, ulong seq, ReadOnlySpan<byte> nonce, out string? errorCode, out string? reason);

    /// <summary>
    /// Atomically re-checks monotonicity and nonce uniqueness, then commits <paramref name="seq"/> and
    /// <paramref name="nonce"/> for <paramref name="kid"/>.
    /// Called ONLY after full cryptographic, freshness, and semantic validation passes.
    /// </summary>
    /// <param name="kid">Signer key identifier.</param>
    /// <param name="seq">Accepted sequence number.</param>
    /// <param name="nonce">Accepted nonce bytes.</param>
    /// <param name="errorCode">Populated with <c>oob.replay_seq</c> or <c>oob.replay_nonce</c> if a concurrent commit raced ahead.</param>
    /// <param name="reason">Populated with diagnostic details on rejection.</param>
    /// <returns><c>true</c> if committed atomically; <c>false</c> if rejected due to replay or non-monotonic <paramref name="seq"/>.</returns>
    bool TryCommit(string kid, ulong seq, ReadOnlySpan<byte> nonce, out string? errorCode, out string? reason);
}

/// <summary>
/// Thread-safe in-memory implementation of <see cref="IPactOob1ReplayStore"/>.
/// </summary>
public sealed class InMemoryPactOob1ReplayStore : IPactOob1ReplayStore
{
    private readonly Lock _gate = new();
    private readonly Dictionary<string, ulong> _lastSeqByKid = new(StringComparer.Ordinal);
    private readonly Dictionary<string, HashSet<string>> _seenNoncesByKid = new(StringComparer.Ordinal);

    /// <inheritdoc />
    public bool TryCheck(string kid, ulong seq, ReadOnlySpan<byte> nonce, out string? errorCode, out string? reason)
    {
        string nonceHex = Convert.ToHexStringLower(nonce);
        lock (_gate)
        {
            return TryCheckLocked(kid, seq, nonceHex, out errorCode, out reason);
        }
    }

    /// <inheritdoc />
    public bool TryCommit(string kid, ulong seq, ReadOnlySpan<byte> nonce, out string? errorCode, out string? reason)
    {
        string nonceHex = Convert.ToHexStringLower(nonce);
        lock (_gate)
        {
            if (!TryCheckLocked(kid, seq, nonceHex, out errorCode, out reason))
            {
                return false;
            }

            _lastSeqByKid[kid] = seq;
            if (!_seenNoncesByKid.TryGetValue(kid, out HashSet<string>? seen))
            {
                seen = new HashSet<string>(StringComparer.Ordinal);
                _seenNoncesByKid[kid] = seen;
            }

            seen.Add(nonceHex);
            return true;
        }
    }

    private bool TryCheckLocked(string kid, ulong seq, string nonceHex, out string? errorCode, out string? reason)
    {
        if (_lastSeqByKid.TryGetValue(kid, out ulong lastSeq) && seq <= lastSeq)
        {
            errorCode = PactOob1ErrorCodes.ReplaySeq;
            reason = $"Non-monotonic seq for {kid}: got {seq}, last seen {lastSeq}.";
            return false;
        }

        if (_seenNoncesByKid.TryGetValue(kid, out HashSet<string>? seen) && seen.Contains(nonceHex))
        {
            errorCode = PactOob1ErrorCodes.ReplayNonce;
            reason = $"Replayed nonce for {kid}: {nonceHex}.";
            return false;
        }

        errorCode = null;
        reason = null;
        return true;
    }

    /// <summary>
    /// Returns the last accepted sequence number for <paramref name="kid"/>, or <c>0</c> if none has been committed.
    /// </summary>
    /// <param name="kid">Signer key identifier.</param>
    public ulong GetLastSeq(string kid)
    {
        lock (_gate)
        {
            return _lastSeqByKid.TryGetValue(kid, out ulong lastSeq) ? lastSeq : 0;
        }
    }
}

/// <summary>
/// Fail-closed offline PACT-OOB-1 envelope signer, E2E encryptor, and verifier.
/// Enforces every mandatory PACT-OOB-1 invariant: RFC 8949 §4.2 deterministic CBOR, untrusted transport isolation,
/// locally pinned JWKS with explicit <c>use</c>/<c>alg</c> and NIST P-256 on-curve validation, ES256 IEEE P1363 verification,
/// atomic post-validation replay protection, UTC clock-skew enforcement, PACT §25 execution boundary,
/// §20.6 human-principal escalation binding, and nested <c>mode = 2</c> rejection.
/// </summary>
public static class PactOob1Verifier
{
    private static readonly HashSet<string> AllowedVerdicts = new(StringComparer.Ordinal)
    {
        "allow",
        "deny",
        "abstain",
        "escalate",
    };

    private static readonly HashSet<string> AllowedTargetKinds = new(StringComparer.Ordinal)
    {
        "mandate",
        "agent",
        "node_estop",
    };

    private static readonly HashSet<string> AllowedEscalateDecisions = new(StringComparer.Ordinal)
    {
        "approve",
        "dissent",
        "defer",
    };

    /// <summary>
    /// Signs a strongly-typed control-plane message body into a canonical <c>mode = 1</c> PACT-OOB-1 envelope.
    /// </summary>
    /// <param name="kid">Signer key identifier (<c>1..64</c> UTF-8 bytes).</param>
    /// <param name="body">Strongly-typed control-plane message body (<c>type = 1..6</c>).</param>
    /// <param name="seq">Per-<c>kid</c> monotonic sequence number (<c>&gt;= 1</c>).</param>
    /// <param name="nonce">Per-message unique nonce (<c>8..16</c> bytes).</param>
    /// <param name="iat">Issued-at UTC Unix epoch seconds.</param>
    /// <param name="exp">Expiry UTC Unix epoch seconds.</param>
    /// <param name="privateKeyBytes32">Exact 32-byte NIST P-256 private scalar.</param>
    /// <param name="deterministicRfc6979">If <c>true</c>, uses deterministic RFC 6979 HMAC-SHA-256 ECDSA; otherwise uses <see cref="ECDsa"/>.</param>
    /// <returns><see cref="PactOob1SignResult"/>.</returns>
    public static PactOob1SignResult Sign(
        string kid,
        IPactOob1MessageBody body,
        ulong seq,
        ReadOnlySpan<byte> nonce,
        ulong iat,
        ulong exp,
        ReadOnlySpan<byte> privateKeyBytes32,
        bool deterministicRfc6979 = false)
    {
        ArgumentNullException.ThrowIfNull(kid);
        ArgumentNullException.ThrowIfNull(body);

        PactCborMap bodyMap = body.ToCborMap();
        byte[] sigStructureBytes = PactOob1Crypto.BuildSigStructureBytes(
            PactOob1Constants.Version,
            PactOob1Constants.AllowedSignatureAlgorithm,
            kid,
            (ulong)body.MessageType,
            seq,
            nonce,
            iat,
            exp,
            bodyMap);

        byte[] sig = deterministicRfc6979
            ? PactOob1Crypto.SignEs256P1363Deterministic(privateKeyBytes32, sigStructureBytes)
            : PactOob1Crypto.SignEs256P1363(privateKeyBytes32, sigStructureBytes);

        var envelope = new PactOob1SignedEnvelope(
            Version: PactOob1Constants.Version,
            Mode: PactOob1Constants.ModeSigned,
            Alg: PactOob1Constants.AllowedSignatureAlgorithm,
            Kid: kid,
            Type: body.MessageType,
            Seq: seq,
            Nonce: nonce.ToArray(),
            Iat: iat,
            Exp: exp,
            Body: bodyMap,
            TypedBody: body,
            Signature: sig);

        byte[] cborBytes = PactOob1Cbor.Encode(envelope.ToCborMap());
        string asciiP1 = PactOob1Framing.EncodeSingleAscii(cborBytes);
        return new PactOob1SignResult(envelope, sigStructureBytes, sig, cborBytes, asciiP1);
    }

    /// <summary>
    /// Signs a strongly-typed control-plane message body using an existing NIST P-256 <see cref="ECDsa"/> instance.
    /// </summary>
    /// <param name="kid">Signer key identifier (<c>1..64</c> UTF-8 bytes).</param>
    /// <param name="body">Strongly-typed control-plane message body.</param>
    /// <param name="seq">Per-<c>kid</c> monotonic sequence number (<c>&gt;= 1</c>).</param>
    /// <param name="nonce">Per-message unique nonce (<c>8..16</c> bytes).</param>
    /// <param name="iat">Issued-at UTC Unix epoch seconds.</param>
    /// <param name="exp">Expiry UTC Unix epoch seconds.</param>
    /// <param name="ecdsa">Configured NIST P-256 <see cref="ECDsa"/> signing key.</param>
    /// <returns><see cref="PactOob1SignResult"/>.</returns>
    public static PactOob1SignResult Sign(
        string kid,
        IPactOob1MessageBody body,
        ulong seq,
        ReadOnlySpan<byte> nonce,
        ulong iat,
        ulong exp,
        ECDsa ecdsa)
    {
        ArgumentNullException.ThrowIfNull(kid);
        ArgumentNullException.ThrowIfNull(body);
        ArgumentNullException.ThrowIfNull(ecdsa);

        PactCborMap bodyMap = body.ToCborMap();
        byte[] sigStructureBytes = PactOob1Crypto.BuildSigStructureBytes(
            PactOob1Constants.Version,
            PactOob1Constants.AllowedSignatureAlgorithm,
            kid,
            (ulong)body.MessageType,
            seq,
            nonce,
            iat,
            exp,
            bodyMap);

        byte[] sig = PactOob1Crypto.SignEs256P1363(ecdsa, sigStructureBytes);

        var envelope = new PactOob1SignedEnvelope(
            Version: PactOob1Constants.Version,
            Mode: PactOob1Constants.ModeSigned,
            Alg: PactOob1Constants.AllowedSignatureAlgorithm,
            Kid: kid,
            Type: body.MessageType,
            Seq: seq,
            Nonce: nonce.ToArray(),
            Iat: iat,
            Exp: exp,
            Body: bodyMap,
            TypedBody: body,
            Signature: sig);

        byte[] cborBytes = PactOob1Cbor.Encode(envelope.ToCborMap());
        string asciiP1 = PactOob1Framing.EncodeSingleAscii(cborBytes);
        return new PactOob1SignResult(envelope, sigStructureBytes, sig, cborBytes, asciiP1);
    }

    /// <summary>
    /// Encrypts a complete canonical <c>mode = 1</c> signed envelope CBOR payload into a <c>mode = 2</c> E2E envelope.
    /// </summary>
    /// <param name="plaintextSignedEnvelopeBytes">Canonical CBOR bytes of a <c>mode = 1</c> signed envelope.</param>
    /// <param name="recipientKey">Pinned recipient JWK (<c>use="enc"</c>, <c>alg="ECDH-ES+A256GCM"</c>).</param>
    /// <param name="ephemeralPrivateKeyBytes32">Optional 32-byte ephemeral P-256 scalar (random CSPRNG when omitted).</param>
    /// <param name="ivBytes12">Optional 12-byte AES-256-GCM IV (random CSPRNG when omitted).</param>
    /// <returns><see cref="PactOob1E2eEncryptResult"/>.</returns>
    public static PactOob1E2eEncryptResult Encrypt(
        ReadOnlySpan<byte> plaintextSignedEnvelopeBytes,
        PactOob1Jwk recipientKey,
        ReadOnlySpan<byte> ephemeralPrivateKeyBytes32 = default,
        ReadOnlySpan<byte> ivBytes12 = default) =>
        PactOob1Crypto.EncryptE2e(plaintextSignedEnvelopeBytes, recipientKey, ephemeralPrivateKeyBytes32, ivBytes12);

    /// <summary>
    /// Verifies a single-packet <c>P1.&lt;base64url&gt;</c> ASCII/SMS envelope offline, failing closed on any violation.
    /// </summary>
    /// <param name="asciiP1Packet">Single-segment <c>P1.*</c> string.</param>
    /// <param name="options">Verification options (pinned JWKS, clock, replay store, recipient keys).</param>
    /// <returns><see cref="PactOob1VerificationResult"/>.</returns>
    public static PactOob1VerificationResult VerifyOffline(string asciiP1Packet, PactOob1VerificationOptions options)
    {
        if (options is null || options.PinnedKeys is null)
        {
            return PactOob1VerificationResult.Fail(
                PactOob1ErrorCodes.KidUnknown,
                "Pinned JWKS is required for offline verification.");
        }

        if (options.ClockSkewSeconds < 0 || options.ClockSkewSeconds > PactOob1Constants.MaxClockSkewSeconds)
        {
            return PactOob1VerificationResult.Fail(
                PactOob1ErrorCodes.ClockWindowInvalid,
                $"clockSkewSeconds must be in [0, {PactOob1Constants.MaxClockSkewSeconds}].");
        }

        byte[] rawBytes;
        try
        {
            rawBytes = PactOob1Framing.DecodeSingleAscii(asciiP1Packet);
        }
        catch (PactOob1FramingException ex)
        {
            return PactOob1VerificationResult.Fail(ex.ErrorCode, ex.Message);
        }

        return VerifyInternal(rawBytes, options, allowE2e: true);
    }

    /// <summary>
    /// Verifies raw canonical CBOR envelope bytes (<c>mode = 1</c> or <c>mode = 2</c>) offline, failing closed on any violation.
    /// </summary>
    /// <param name="cborBytes">Raw CBOR bytes.</param>
    /// <param name="options">Verification options (pinned JWKS, clock, replay store, recipient keys).</param>
    /// <returns><see cref="PactOob1VerificationResult"/>.</returns>
    public static PactOob1VerificationResult VerifyOffline(ReadOnlySpan<byte> cborBytes, PactOob1VerificationOptions options)
    {
        if (options is null || options.PinnedKeys is null)
        {
            return PactOob1VerificationResult.Fail(
                PactOob1ErrorCodes.KidUnknown,
                "Pinned JWKS is required for offline verification.");
        }

        if (options.ClockSkewSeconds < 0 || options.ClockSkewSeconds > PactOob1Constants.MaxClockSkewSeconds)
        {
            return PactOob1VerificationResult.Fail(
                PactOob1ErrorCodes.ClockWindowInvalid,
                $"clockSkewSeconds must be in [0, {PactOob1Constants.MaxClockSkewSeconds}].");
        }

        return VerifyInternal(cborBytes, options, allowE2e: true);
    }

    private static PactOob1VerificationResult VerifyInternal(
        ReadOnlySpan<byte> rawBytes,
        PactOob1VerificationOptions options,
        bool allowE2e)
    {
        // Note: options.TransportMetadata is intentionally NEVER consulted for authentication or authorization.
        _ = options.TransportMetadata;

        long now = options.NowUnixSeconds ?? DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        long skew = options.ClockSkewSeconds;

        PactCborValue decoded;
        try
        {
            decoded = PactOob1Cbor.Decode(rawBytes);
        }
        catch (PactOob1CborException ex)
        {
            return PactOob1VerificationResult.Fail(ex.ErrorCode, ex.Message);
        }

        if (decoded is not PactCborMap map)
        {
            return PactOob1VerificationResult.Fail(
                PactOob1ErrorCodes.MalformedEnvelope,
                "Top-level CBOR item must be a map.");
        }

        if (!map.TryGetValue(1, out PactCborValue? vVal)
            || vVal is not PactCborUnsignedInt vInt
            || vInt.Value != PactOob1Constants.Version)
        {
            return PactOob1VerificationResult.Fail(
                PactOob1ErrorCodes.MalformedEnvelope,
                "Unsupported envelope version.");
        }

        if (!map.TryGetValue(2, out PactCborValue? modeVal) || modeVal is not PactCborUnsignedInt modeInt)
        {
            return PactOob1VerificationResult.Fail(
                PactOob1ErrorCodes.MalformedEnvelope,
                "Envelope mode must be an unsigned integer.");
        }

        if (modeInt.Value == PactOob1Constants.ModeEncrypted)
        {
            return VerifyMode2(map, options, allowE2e);
        }

        if (modeInt.Value != PactOob1Constants.ModeSigned)
        {
            return PactOob1VerificationResult.Fail(
                PactOob1ErrorCodes.MalformedEnvelope,
                $"Unsupported envelope mode: {modeInt.Value}.");
        }

        return VerifyMode1(map, options, now, skew);
    }

    private static PactOob1VerificationResult VerifyMode2(
        PactCborMap map,
        PactOob1VerificationOptions options,
        bool allowE2e)
    {
        if (!allowE2e)
        {
            return PactOob1VerificationResult.Fail(
                PactOob1ErrorCodes.MalformedEnvelope,
                "Nested mode=2 E2E envelopes are forbidden.");
        }

        ReadOnlySpan<ulong> requiredMode2Keys = [1, 2, 3, 4, 5, 6, 7, 8];
        if (!map.HasExactUnsignedIntKeys(requiredMode2Keys))
        {
            return PactOob1VerificationResult.Fail(
                PactOob1ErrorCodes.MalformedEnvelope,
                "mode=2 E2E envelope requires exact keys {1..8}.");
        }

        if (!map.TryGetValue(3, out PactCborValue? encVal)
            || encVal is not PactCborTextString encStr
            || !string.Equals(encStr.Value, PactOob1Constants.AllowedEncryptionAlgorithm, StringComparison.Ordinal))
        {
            return PactOob1VerificationResult.Fail(
                PactOob1ErrorCodes.AlgDisallowed,
                "Disallowed E2E enc algorithm.");
        }

        if (!map.TryGetValue(4, out PactCborValue? rkidVal)
            || !IsNonEmptyUtf8String(rkidVal, 64, out string rkid))
        {
            return PactOob1VerificationResult.Fail(
                PactOob1ErrorCodes.MalformedEnvelope,
                "Invalid rkid in mode=2 envelope.");
        }

        PactOob1Jwk? recipientJwk = options.PinnedKeys.FindByKid(rkid);
        if (recipientJwk is null)
        {
            return PactOob1VerificationResult.Fail(
                PactOob1ErrorCodes.KidUnknown,
                $"Recipient rkid not found in pinned JWKS: {rkid}.");
        }

        PactOob1JwkValidationResult keyCheck = recipientJwk.ValidateForEncryption();
        if (!keyCheck.Success)
        {
            return PactOob1VerificationResult.Fail(keyCheck.ErrorCode!, keyCheck.Reason!);
        }

        if (options.RecipientPrivateKeys is null
            || !options.RecipientPrivateKeys.TryGetValue(rkid, out byte[]? recipientPrivKey)
            || recipientPrivKey is null
            || recipientPrivKey.Length != 32)
        {
            return PactOob1VerificationResult.Fail(
                PactOob1ErrorCodes.E2eDecryptFailed,
                $"Missing local recipient private key for rkid={rkid}.");
        }

        PactOob1E2eDecryptResult decrypted = PactOob1Crypto.DecryptE2e(map, recipientPrivKey);
        if (!decrypted.Success)
        {
            return PactOob1VerificationResult.Fail(decrypted.ErrorCode!, decrypted.Reason!);
        }

        PactOob1VerificationResult innerResult = VerifyInternal(decrypted.PlaintextBytes!, options, allowE2e: false);
        if (!innerResult.Ok)
        {
            return innerResult;
        }

        return innerResult with
        {
            E2e = new PactOob1E2eVerificationInfo(
                Decrypted: true,
                Enc: PactOob1Constants.AllowedEncryptionAlgorithm,
                Rkid: rkid,
                PlaintextBytes: decrypted.PlaintextBytes!),
        };
    }

    private static PactOob1VerificationResult VerifyMode1(
        PactCborMap map,
        PactOob1VerificationOptions options,
        long now,
        long skew)
    {
        ReadOnlySpan<ulong> requiredMode1Keys = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
        if (!map.HasExactUnsignedIntKeys(requiredMode1Keys))
        {
            return PactOob1VerificationResult.Fail(
                PactOob1ErrorCodes.MalformedEnvelope,
                "mode=1 signed envelope requires exact keys {1..11}.");
        }

        if (!map.TryGetValue(3, out PactCborValue? algVal)
            || algVal is not PactCborTextString algStr
            || !string.Equals(algStr.Value, PactOob1Constants.AllowedSignatureAlgorithm, StringComparison.Ordinal))
        {
            return PactOob1VerificationResult.Fail(
                PactOob1ErrorCodes.AlgDisallowed,
                $"Disallowed signature algorithm (only \"{PactOob1Constants.AllowedSignatureAlgorithm}\" permitted).");
        }

        map.TryGetValue(4, out PactCborValue? kidVal);
        map.TryGetValue(5, out PactCborValue? typeVal);
        map.TryGetValue(6, out PactCborValue? seqVal);
        map.TryGetValue(7, out PactCborValue? nonceVal);
        map.TryGetValue(8, out PactCborValue? iatVal);
        map.TryGetValue(9, out PactCborValue? expVal);
        map.TryGetValue(10, out PactCborValue? bodyVal);
        map.TryGetValue(11, out PactCborValue? sigVal);

        if (!IsNonEmptyUtf8String(kidVal, 64, out string kid))
        {
            return PactOob1VerificationResult.Fail(
                PactOob1ErrorCodes.MalformedEnvelope,
                "kid must be tstr(1..64B).");
        }

        if (typeVal is not PactCborUnsignedInt typeInt || typeInt.Value < 1 || typeInt.Value > 6)
        {
            return PactOob1VerificationResult.Fail(
                PactOob1ErrorCodes.MalformedEnvelope,
                "Unsupported message type.");
        }

        var messageType = (PactOob1MessageType)typeInt.Value;

        if (seqVal is not PactCborUnsignedInt seqInt || seqInt.Value < 1)
        {
            return PactOob1VerificationResult.Fail(
                PactOob1ErrorCodes.ReplaySeq,
                "seq must be uint >= 1.");
        }

        if (nonceVal is not PactCborByteString nonceBstr || nonceBstr.Memory.Length < 8 || nonceBstr.Memory.Length > 16)
        {
            return PactOob1VerificationResult.Fail(
                PactOob1ErrorCodes.MalformedEnvelope,
                "nonce must be bstr of length 8..16 bytes.");
        }

        if (iatVal is not PactCborUnsignedInt iatInt || expVal is not PactCborUnsignedInt expInt)
        {
            return PactOob1VerificationResult.Fail(
                PactOob1ErrorCodes.MalformedEnvelope,
                "iat and exp must be uint UTC epoch seconds.");
        }

        if (bodyVal is not PactCborMap bodyMap)
        {
            return PactOob1VerificationResult.Fail(
                PactOob1ErrorCodes.MalformedEnvelope,
                "body must be a CBOR map.");
        }

        if (sigVal is not PactCborByteString sigBstr || sigBstr.Memory.Length != 64)
        {
            return PactOob1VerificationResult.Fail(
                PactOob1ErrorCodes.InvalidSignature,
                "sig must be exact 64-byte IEEE P1363 (r || s).");
        }

        // Resolve kid exclusively in locally pinned JWKS (untrusted transport metadata is NEVER consulted).
        PactOob1Jwk? signerJwk = options.PinnedKeys.FindByKid(kid);
        if (signerJwk is null)
        {
            return PactOob1VerificationResult.Fail(
                PactOob1ErrorCodes.KidUnknown,
                $"Signer kid not enrolled in pinned JWKS: {kid}.");
        }

        PactOob1JwkValidationResult keyCheck = signerJwk.ValidateForSigning();
        if (!keyCheck.Success)
        {
            return PactOob1VerificationResult.Fail(keyCheck.ErrorCode!, keyCheck.Reason!);
        }

        // Verify ES256 IEEE P1363 signature over deterministic CBOR Sig_structure.
        byte[] sigStructureBytes = PactOob1Crypto.BuildSigStructureBytes(
            PactOob1Constants.Version,
            algStr.Value,
            kid,
            typeInt.Value,
            seqInt.Value,
            nonceBstr.Memory.Span,
            iatInt.Value,
            expInt.Value,
            bodyMap);

        if (!PactOob1Crypto.VerifyEs256P1363(keyCheck.X!, keyCheck.Y!, sigStructureBytes, sigBstr.Memory.Span))
        {
            return PactOob1VerificationResult.Fail(
                PactOob1ErrorCodes.InvalidSignature,
                "ES256 signature verification failed.");
        }

        // Timestamp & clock-skew freshness enforcement (overflow-safe via BigInteger).
        if (expInt.Value < iatInt.Value)
        {
            return PactOob1VerificationResult.Fail(
                PactOob1ErrorCodes.ClockWindowInvalid,
                $"Envelope exp ({expInt.Value}) < iat ({iatInt.Value}).");
        }

        BigInteger nowBig = new(now);
        BigInteger skewBig = new(skew);
        BigInteger iatBig = new(iatInt.Value);
        BigInteger expBig = new(expInt.Value);

        if (nowBig > expBig + skewBig)
        {
            return PactOob1VerificationResult.Fail(
                PactOob1ErrorCodes.Expired,
                $"Envelope expired: now ({now}) > exp ({expInt.Value}) + skew ({skew}).");
        }

        if (iatBig > nowBig + skewBig)
        {
            return PactOob1VerificationResult.Fail(
                PactOob1ErrorCodes.NotYetValid,
                $"Envelope iat in future beyond skew: iat ({iatInt.Value}) > now ({now}) + skew ({skew}).");
        }

        // Replay protection check (read-only until all semantic checks pass).
        if (options.ReplayStore is not null
            && !options.ReplayStore.TryCheck(kid, seqInt.Value, nonceBstr.Memory.Span, out string? replayCode, out string? replayReason))
        {
            return PactOob1VerificationResult.Fail(
                replayCode ?? PactOob1ErrorCodes.ReplaySeq,
                replayReason ?? "Replay protection rejected envelope.");
        }

        // Type-specific control-plane body schema & PACT §25 / §20.6 invariants.
        if (!TryValidateAndParseBody(
            messageType,
            bodyMap,
            kid,
            signerJwk,
            options.PendingEscalation,
            out IPactOob1MessageBody? typedBody,
            out string? bodyErrorCode,
            out string? bodyErrorReason))
        {
            return PactOob1VerificationResult.Fail(bodyErrorCode!, bodyErrorReason!);
        }

        // Atomically re-check and commit replay state ONLY after every cryptographic, freshness, replay, and semantic check passes.
        if (options.ReplayStore is not null
            && !options.ReplayStore.TryCommit(kid, seqInt.Value, nonceBstr.Memory.Span, out string? commitCode, out string? commitReason))
        {
            return PactOob1VerificationResult.Fail(
                commitCode ?? PactOob1ErrorCodes.ReplaySeq,
                commitReason ?? "Replay protection rejected concurrent or non-monotonic commit.");
        }

        var envelope = new PactOob1SignedEnvelope(
            Version: PactOob1Constants.Version,
            Mode: PactOob1Constants.ModeSigned,
            Alg: algStr.Value,
            Kid: kid,
            Type: messageType,
            Seq: seqInt.Value,
            Nonce: nonceBstr.ToArray(),
            Iat: iatInt.Value,
            Exp: expInt.Value,
            Body: bodyMap,
            TypedBody: typedBody!,
            Signature: sigBstr.ToArray());

        var metadata = new PactOob1VerificationMetadata(
            VerificationLevel: "cryptographic",
            AlgTier: "classical",
            Alg: PactOob1Constants.AllowedSignatureAlgorithm,
            SignerRole: signerJwk.PactRole,
            TransportMetadataTrusted: false);

        return new PactOob1VerificationResult(true, null, null, envelope, metadata, E2e: null);
    }

    private static bool TryValidateAndParseBody(
        PactOob1MessageType messageType,
        PactCborMap body,
        string signerKid,
        PactOob1Jwk signerJwk,
        PactOob1PendingEscalation? pendingEscalation,
        out IPactOob1MessageBody? parsedBody,
        out string? errorCode,
        out string? errorReason)
    {
        parsedBody = null;
        errorCode = null;
        errorReason = null;

        switch (messageType)
        {
            case PactOob1MessageType.DecideRequest:
            {
                if (!body.HasExactUnsignedIntKeys([1, 2, 3], [4]))
                {
                    errorCode = PactOob1ErrorCodes.MalformedEnvelope;
                    errorReason = "decide.req requires keys {1,2,3} and optional {4}.";
                    return false;
                }

                body.TryGetValue(1, out PactCborValue? reqIdVal);
                if (!TryParseRequestId(reqIdVal, out PactOob1RequestId? reqId))
                {
                    errorCode = PactOob1ErrorCodes.MalformedEnvelope;
                    errorReason = "decide.req req_id must be tstr(1..64B) or bstr(8..32B).";
                    return false;
                }

                body.TryGetValue(2, out PactCborValue? subjVal);
                if (!IsNonEmptyUtf8String(subjVal, 128, out string subjectRef))
                {
                    errorCode = PactOob1ErrorCodes.MalformedEnvelope;
                    errorReason = "decide.req subject_ref must be tstr(1..128B).";
                    return false;
                }

                body.TryGetValue(3, out PactCborValue? policyVal);
                if (policyVal is not PactCborByteString policyBstr || policyBstr.Memory.Length != 32)
                {
                    errorCode = PactOob1ErrorCodes.MalformedEnvelope;
                    errorReason = "decide.req policy_digest must be exact 32-byte bstr.";
                    return false;
                }

                Dictionary<string, PactCborValue>? parsedParams = null;
                if (body.TryGetValue(4, out PactCborValue? paramsVal))
                {
                    if (paramsVal is not PactCborMap paramsMap)
                    {
                        errorCode = PactOob1ErrorCodes.MalformedEnvelope;
                        errorReason = "decide.req params must be a CBOR map.";
                        return false;
                    }

                    parsedParams = new Dictionary<string, PactCborValue>(paramsMap.Count, StringComparer.Ordinal);
                    foreach (var entry in paramsMap.Entries)
                    {
                        if (!IsNonEmptyUtf8String(entry.Key, 64, out string pk))
                        {
                            errorCode = PactOob1ErrorCodes.MalformedEnvelope;
                            errorReason = "decide.req params keys must be tstr(1..64B).";
                            return false;
                        }

                        bool validPrimitive = entry.Value.Kind is
                            PactCborKind.TextString or
                            PactCborKind.Boolean or
                            PactCborKind.Null or
                            PactCborKind.UnsignedInt or
                            PactCborKind.NegativeInt or
                            PactCborKind.ByteString;
                        if (!validPrimitive)
                        {
                            errorCode = PactOob1ErrorCodes.MalformedEnvelope;
                            errorReason = "decide.req params values must be primitive CBOR values.";
                            return false;
                        }

                        parsedParams[pk] = entry.Value;
                    }
                }

                parsedBody = new DecideRequest(reqId!, subjectRef, policyBstr.ToArray(), parsedParams);
                return true;
            }

            case PactOob1MessageType.DecideResponse:
            {
                if (!body.HasExactUnsignedIntKeys([1, 2, 3, 4, 5]))
                {
                    errorCode = PactOob1ErrorCodes.MalformedEnvelope;
                    errorReason = "decide.res requires exact keys {1,2,3,4,5}.";
                    return false;
                }

                body.TryGetValue(1, out PactCborValue? reqIdVal);
                if (!TryParseRequestId(reqIdVal, out PactOob1RequestId? reqId))
                {
                    errorCode = PactOob1ErrorCodes.MalformedEnvelope;
                    errorReason = "decide.res req_id invalid.";
                    return false;
                }

                body.TryGetValue(2, out PactCborValue? verdictVal);
                if (verdictVal is not PactCborTextString verdictStr || !AllowedVerdicts.Contains(verdictStr.Value))
                {
                    errorCode = PactOob1ErrorCodes.MalformedEnvelope;
                    errorReason = "Invalid decide.res verdict.";
                    return false;
                }

                body.TryGetValue(3, out PactCborValue? latencyVal);
                if (latencyVal is not PactCborUnsignedInt latencyInt)
                {
                    errorCode = PactOob1ErrorCodes.MalformedEnvelope;
                    errorReason = "decide.res latency_ms must be uint.";
                    return false;
                }

                body.TryGetValue(4, out PactCborValue? receiptVal);
                if (receiptVal is not PactCborByteString receiptBstr || receiptBstr.Memory.Length != 32)
                {
                    errorCode = PactOob1ErrorCodes.MalformedEnvelope;
                    errorReason = "decide.res receipt_hash must be exact 32-byte bstr.";
                    return false;
                }

                body.TryGetValue(5, out PactCborValue? execAuthVal);
                if (execAuthVal is not PactCborBoolean execAuthBool || execAuthBool.Value)
                {
                    errorCode = PactOob1ErrorCodes.ExecutionBoundaryViolation;
                    errorReason = "PACT §25 violation: decide.res execution_authorised MUST be false.";
                    return false;
                }

                parsedBody = new DecideResponse(reqId!, verdictStr.Value, latencyInt.Value, receiptBstr.ToArray(), false);
                return true;
            }

            case PactOob1MessageType.MandateRevoke:
            {
                if (!body.HasExactUnsignedIntKeys([1, 2, 3, 4]))
                {
                    errorCode = PactOob1ErrorCodes.MalformedEnvelope;
                    errorReason = "mandate.revoke requires exact keys {1,2,3,4}.";
                    return false;
                }

                body.TryGetValue(1, out PactCborValue? kindVal);
                if (kindVal is not PactCborTextString kindStr || !AllowedTargetKinds.Contains(kindStr.Value))
                {
                    errorCode = PactOob1ErrorCodes.MalformedEnvelope;
                    errorReason = "Invalid mandate.revoke target_kind.";
                    return false;
                }

                body.TryGetValue(2, out PactCborValue? targetIdVal);
                if (!IsNonEmptyUtf8String(targetIdVal, 128, out string targetId))
                {
                    errorCode = PactOob1ErrorCodes.MalformedEnvelope;
                    errorReason = "mandate.revoke target_id must be tstr(1..128B).";
                    return false;
                }

                body.TryGetValue(3, out PactCborValue? reasonVal);
                if (!IsNonEmptyUtf8String(reasonVal, 64, out string reasonCode))
                {
                    errorCode = PactOob1ErrorCodes.MalformedEnvelope;
                    errorReason = "mandate.revoke reason_code must be tstr(1..64B).";
                    return false;
                }

                body.TryGetValue(4, out PactCborValue? effVal);
                if (effVal is not PactCborUnsignedInt effInt)
                {
                    errorCode = PactOob1ErrorCodes.MalformedEnvelope;
                    errorReason = "mandate.revoke effective_at must be uint epoch_s.";
                    return false;
                }

                parsedBody = new MandateRevoke(kindStr.Value, targetId, reasonCode, effInt.Value);
                return true;
            }

            case PactOob1MessageType.EscalateRequest:
            {
                if (!body.HasExactUnsignedIntKeys([1, 2, 3, 4]))
                {
                    errorCode = PactOob1ErrorCodes.MalformedEnvelope;
                    errorReason = "escalate.req requires exact keys {1,2,3,4}.";
                    return false;
                }

                body.TryGetValue(1, out PactCborValue? escIdVal);
                if (!IsNonEmptyUtf8String(escIdVal, 64, out string escalationId))
                {
                    errorCode = PactOob1ErrorCodes.MalformedEnvelope;
                    errorReason = "escalate.req escalation_id must be tstr(1..64B).";
                    return false;
                }

                body.TryGetValue(2, out PactCborValue? chVal);
                if (chVal is not PactCborByteString chBstr || chBstr.Memory.Length != 16)
                {
                    errorCode = PactOob1ErrorCodes.MalformedEnvelope;
                    errorReason = "escalate.req challenge_nonce must be exact 16-byte bstr.";
                    return false;
                }

                body.TryGetValue(3, out PactCborValue? digestVal);
                if (digestVal is not PactCborByteString digestBstr || digestBstr.Memory.Length != 32)
                {
                    errorCode = PactOob1ErrorCodes.MalformedEnvelope;
                    errorReason = "escalate.req action_digest must be exact 32-byte bstr.";
                    return false;
                }

                body.TryGetValue(4, out PactCborValue? summaryVal);
                if (summaryVal is not PactCborTextString summaryStr
                    || summaryStr.Value.Length == 0
                    || CountUnicodeScalars(summaryStr.Value) > 64)
                {
                    errorCode = PactOob1ErrorCodes.MalformedEnvelope;
                    errorReason = "escalate.req summary must be 1..64 Unicode chars.";
                    return false;
                }

                parsedBody = new EscalateRequest(escalationId, chBstr.ToArray(), digestBstr.ToArray(), summaryStr.Value);
                return true;
            }

            case PactOob1MessageType.EscalateAck:
            {
                if (!body.HasExactUnsignedIntKeys([1, 2, 3, 4, 5]))
                {
                    errorCode = PactOob1ErrorCodes.MalformedEnvelope;
                    errorReason = "escalate.ack requires exact keys {1,2,3,4,5}.";
                    return false;
                }

                body.TryGetValue(1, out PactCborValue? escIdVal);
                if (!IsNonEmptyUtf8String(escIdVal, 64, out string escalationId))
                {
                    errorCode = PactOob1ErrorCodes.MalformedEnvelope;
                    errorReason = "escalate.ack escalation_id invalid.";
                    return false;
                }

                body.TryGetValue(2, out PactCborValue? chVal);
                if (chVal is not PactCborByteString chBstr || chBstr.Memory.Length != 16)
                {
                    errorCode = PactOob1ErrorCodes.MalformedEnvelope;
                    errorReason = "escalate.ack challenge_nonce must be exact 16-byte bstr.";
                    return false;
                }

                body.TryGetValue(3, out PactCborValue? digestVal);
                if (digestVal is not PactCborByteString digestBstr || digestBstr.Memory.Length != 32)
                {
                    errorCode = PactOob1ErrorCodes.MalformedEnvelope;
                    errorReason = "escalate.ack action_digest must be exact 32-byte bstr.";
                    return false;
                }

                body.TryGetValue(4, out PactCborValue? decVal);
                if (decVal is not PactCborTextString decStr || !AllowedEscalateDecisions.Contains(decStr.Value))
                {
                    errorCode = PactOob1ErrorCodes.MalformedEnvelope;
                    errorReason = "Invalid escalate.ack decision.";
                    return false;
                }

                body.TryGetValue(5, out PactCborValue? principalVal);
                if (!IsNonEmptyUtf8String(principalVal, 64, out string principalKid))
                {
                    errorCode = PactOob1ErrorCodes.MalformedEnvelope;
                    errorReason = "escalate.ack principal_kid invalid.";
                    return false;
                }

                if (!string.Equals(principalKid, signerKid, StringComparison.Ordinal))
                {
                    errorCode = PactOob1ErrorCodes.EscalationBindingMismatch;
                    errorReason = $"escalate.ack principal_kid ({principalKid}) must equal envelope signer kid ({signerKid}).";
                    return false;
                }

                if (!string.Equals(signerJwk.PactRole, PactOob1Constants.HumanPrincipalRole, StringComparison.Ordinal))
                {
                    errorCode = PactOob1ErrorCodes.EscalationBindingMismatch;
                    errorReason = $"escalate.ack signer {signerKid} is not an enrolled {PactOob1Constants.HumanPrincipalRole}.";
                    return false;
                }

                if (pendingEscalation is not null)
                {
                    bool idMatches = string.Equals(pendingEscalation.EscalationId, escalationId, StringComparison.Ordinal);
                    bool challengeMatches = CryptographicOperations.FixedTimeEquals(
                        pendingEscalation.ChallengeNonce,
                        chBstr.Memory.Span);
                    bool digestMatches = CryptographicOperations.FixedTimeEquals(
                        pendingEscalation.ActionDigest,
                        digestBstr.Memory.Span);
                    if (!idMatches || !challengeMatches || !digestMatches)
                    {
                        errorCode = PactOob1ErrorCodes.EscalationBindingMismatch;
                        errorReason = "escalate.ack does not match pending (escalation_id, challenge_nonce, action_digest).";
                        return false;
                    }
                }

                parsedBody = new EscalateAck(escalationId, chBstr.ToArray(), digestBstr.ToArray(), decStr.Value, principalKid);
                return true;
            }

            case PactOob1MessageType.AuditAnchor:
            {
                if (!body.HasExactUnsignedIntKeys([1, 2, 3, 4, 5, 6]))
                {
                    errorCode = PactOob1ErrorCodes.MalformedEnvelope;
                    errorReason = "audit.anchor requires exact keys {1,2,3,4,5,6}.";
                    return false;
                }

                body.TryGetValue(1, out PactCborValue? chainVal);
                if (!IsNonEmptyUtf8String(chainVal, 64, out string chainId))
                {
                    errorCode = PactOob1ErrorCodes.MalformedEnvelope;
                    errorReason = "audit.anchor chain_id invalid.";
                    return false;
                }

                body.TryGetValue(2, out PactCborValue? heightVal);
                if (heightVal is not PactCborUnsignedInt heightInt)
                {
                    errorCode = PactOob1ErrorCodes.MalformedEnvelope;
                    errorReason = "audit.anchor height must be uint.";
                    return false;
                }

                body.TryGetValue(3, out PactCborValue? merkleVal);
                if (merkleVal is not PactCborByteString merkleBstr || merkleBstr.Memory.Length != 32)
                {
                    errorCode = PactOob1ErrorCodes.MalformedEnvelope;
                    errorReason = "audit.anchor merkle_root must be exact 32-byte bstr.";
                    return false;
                }

                body.TryGetValue(4, out PactCborValue? prevVal);
                if (prevVal is not PactCborByteString prevBstr || prevBstr.Memory.Length != 32)
                {
                    errorCode = PactOob1ErrorCodes.MalformedEnvelope;
                    errorReason = "audit.anchor prev_anchor_hash must be exact 32-byte bstr.";
                    return false;
                }

                body.TryGetValue(5, out PactCborValue? countVal);
                if (countVal is not PactCborUnsignedInt countInt)
                {
                    errorCode = PactOob1ErrorCodes.MalformedEnvelope;
                    errorReason = "audit.anchor event_count must be uint.";
                    return false;
                }

                body.TryGetValue(6, out PactCborValue? anchoredVal);
                if (anchoredVal is not PactCborUnsignedInt anchoredInt)
                {
                    errorCode = PactOob1ErrorCodes.MalformedEnvelope;
                    errorReason = "audit.anchor anchored_at must be uint epoch_s.";
                    return false;
                }

                parsedBody = new AuditAnchor(
                    chainId,
                    heightInt.Value,
                    merkleBstr.ToArray(),
                    prevBstr.ToArray(),
                    countInt.Value,
                    anchoredInt.Value);
                return true;
            }

            default:
                errorCode = PactOob1ErrorCodes.MalformedEnvelope;
                errorReason = $"Unsupported message type: {messageType}.";
                return false;
        }
    }

    private static bool IsNonEmptyUtf8String(PactCborValue? value, int maxUtf8Bytes, out string result)
    {
        if (value is PactCborTextString t && t.Value.Length > 0 && Encoding.UTF8.GetByteCount(t.Value) <= maxUtf8Bytes)
        {
            result = t.Value;
            return true;
        }

        result = string.Empty;
        return false;
    }

    private static bool TryParseRequestId(PactCborValue? value, out PactOob1RequestId? reqId)
    {
        if (IsNonEmptyUtf8String(value, 64, out string str))
        {
            reqId = PactOob1RequestId.FromString(str);
            return true;
        }

        if (value is PactCborByteString bstr && bstr.Memory.Length >= 8 && bstr.Memory.Length <= 32)
        {
            reqId = PactOob1RequestId.FromBytes(bstr.Memory.Span);
            return true;
        }

        reqId = null;
        return false;
    }

    private static int CountUnicodeScalars(string text)
    {
        int count = 0;
        foreach (Rune _ in text.EnumerateRunes())
        {
            count++;
        }

        return count;
    }
}
