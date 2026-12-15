using System.Text;

namespace Pact.Oob1;

/// <summary>
/// Request identifier for <see cref="DecideRequest"/> and <see cref="DecideResponse"/>:
/// either a UTF-8 text string (<c>1..64</c> bytes) or a raw byte string (<c>8..32</c> bytes).
/// </summary>
public sealed record PactOob1RequestId
{
    private readonly byte[]? _bytesValue;

    /// <summary>Gets the UTF-8 string value if this identifier is a CBOR <c>tstr</c>; otherwise <c>null</c>.</summary>
    public string? StringValue { get; }

    /// <summary>Gets the raw byte value if this identifier is a CBOR <c>bstr</c>; otherwise <c>null</c>.</summary>
    public ReadOnlyMemory<byte>? BytesValue => _bytesValue is null ? null : _bytesValue;

    /// <summary>Returns <c>true</c> if this identifier is encoded as a UTF-8 text string.</summary>
    public bool IsString => StringValue is not null;

    private PactOob1RequestId(string stringValue)
    {
        StringValue = stringValue;
    }

    private PactOob1RequestId(byte[] bytesValue)
    {
        _bytesValue = bytesValue.ToArray();
    }

    /// <summary>Creates a <see cref="PactOob1RequestId"/> from a UTF-8 text string (<c>1..64</c> UTF-8 bytes).</summary>
    /// <param name="value">Request identifier string.</param>
    public static PactOob1RequestId FromString(string value)
    {
        ArgumentNullException.ThrowIfNull(value);
        int byteLen = Encoding.UTF8.GetByteCount(value);
        if (byteLen < 1 || byteLen > 64)
        {
            throw new ArgumentOutOfRangeException(nameof(value), "String req_id must be 1..64 UTF-8 bytes.");
        }

        return new PactOob1RequestId(value);
    }

    /// <summary>Creates a <see cref="PactOob1RequestId"/> from raw bytes (<c>8..32</c> bytes).</summary>
    /// <param name="bytes">Request identifier bytes.</param>
    public static PactOob1RequestId FromBytes(ReadOnlySpan<byte> bytes)
    {
        if (bytes.Length < 8 || bytes.Length > 32)
        {
            throw new ArgumentOutOfRangeException(nameof(bytes), "Binary req_id must be 8..32 bytes.");
        }

        return new PactOob1RequestId(bytes.ToArray());
    }

    /// <summary>Implicitly converts a string into a <see cref="PactOob1RequestId"/>.</summary>
    public static implicit operator PactOob1RequestId(string value) => FromString(value);

    /// <summary>Converts this identifier to its canonical CBOR representation.</summary>
    public PactCborValue ToCborValue() =>
        StringValue is not null ? PactCborValue.FromString(StringValue) : PactCborValue.FromBytes(_bytesValue!);

    /// <inheritdoc />
    public bool Equals(PactOob1RequestId? other)
    {
        if (other is null)
        {
            return false;
        }

        if (StringValue is not null || other.StringValue is not null)
        {
            return string.Equals(StringValue, other.StringValue, StringComparison.Ordinal);
        }

        return _bytesValue is not null && other._bytesValue is not null && _bytesValue.AsSpan().SequenceEqual(other._bytesValue);
    }

    /// <inheritdoc />
    public override int GetHashCode()
    {
        if (StringValue is not null)
        {
            return StringComparer.Ordinal.GetHashCode(StringValue);
        }

        var hc = new HashCode();
        hc.AddBytes(_bytesValue);
        return hc.ToHashCode();
    }
}

/// <summary>
/// Common contract for strongly-typed PACT-OOB-1 control-plane message bodies (<c>type = 1..6</c>).
/// </summary>
public interface IPactOob1MessageBody
{
    /// <summary>Gets the PACT-OOB-1 message type identifier.</summary>
    PactOob1MessageType MessageType { get; }

    /// <summary>Serializes this body to its canonical integer-keyed CBOR map.</summary>
    PactCborMap ToCborMap();
}

/// <summary>
/// Type 1 (<c>decide.req</c>): compact structured decision request from a peer or local node.
/// </summary>
/// <param name="ReqId">Request identifier (<c>tstr 1..64B</c> or <c>bstr 8..32B</c>).</param>
/// <param name="SubjectRef">Opaque resource/subject reference (<c>1..128</c> UTF-8 bytes).</param>
/// <param name="PolicyDigest">Exact 32-byte SHA-256 policy digest.</param>
/// <param name="Params">Optional map of <c>tstr(1..64B)</c> keys to primitive CBOR values (zero floats).</param>
public sealed record DecideRequest(
    PactOob1RequestId ReqId,
    string SubjectRef,
    byte[] PolicyDigest,
    IReadOnlyDictionary<string, PactCborValue>? Params = null) : IPactOob1MessageBody
{
    /// <inheritdoc />
    public PactOob1MessageType MessageType => PactOob1MessageType.DecideRequest;

    /// <inheritdoc />
    public PactCborMap ToCborMap()
    {
        var entries = new List<KeyValuePair<PactCborValue, PactCborValue>>(4)
        {
            new(PactCborValue.FromUInt64(1), ReqId.ToCborValue()),
            new(PactCborValue.FromUInt64(2), PactCborValue.FromString(SubjectRef)),
            new(PactCborValue.FromUInt64(3), PactCborValue.FromBytes(PolicyDigest)),
        };

        if (Params is not null)
        {
            var paramEntries = Params
                .Select(static kv => new KeyValuePair<PactCborValue, PactCborValue>(PactCborValue.FromString(kv.Key), kv.Value))
                .ToArray();
            entries.Add(new(PactCborValue.FromUInt64(4), new PactCborMap(paramEntries)));
        }

        return new PactCborMap(entries);
    }
}

/// <summary>
/// Type 2 (<c>decide.res</c>): signed decision response subject to the PACT §25 execution boundary.
/// </summary>
/// <param name="ReqId">Matching request identifier.</param>
/// <param name="Verdict">Decision verdict: <c>"allow"</c>, <c>"deny"</c>, <c>"abstain"</c>, or <c>"escalate"</c>.</param>
/// <param name="LatencyMs">Decision evaluation latency in milliseconds.</param>
/// <param name="ReceiptHash">Exact 32-byte SHA-256 decision receipt hash.</param>
/// <param name="ExecutionAuthorised">MUST be <c>false</c> per PACT §25 (any other value fails closed with <c>oob.execution_boundary_violation</c>).</param>
public sealed record DecideResponse(
    PactOob1RequestId ReqId,
    string Verdict,
    ulong LatencyMs,
    byte[] ReceiptHash,
    bool ExecutionAuthorised = false) : IPactOob1MessageBody
{
    /// <inheritdoc />
    public PactOob1MessageType MessageType => PactOob1MessageType.DecideResponse;

    /// <inheritdoc />
    public PactCborMap ToCborMap() => PactCborValue.FromMap(
        (PactCborValue.FromUInt64(1), ReqId.ToCborValue()),
        (PactCborValue.FromUInt64(2), PactCborValue.FromString(Verdict)),
        (PactCborValue.FromUInt64(3), PactCborValue.FromUInt64(LatencyMs)),
        (PactCborValue.FromUInt64(4), PactCborValue.FromBytes(ReceiptHash)),
        (PactCborValue.FromUInt64(5), PactCborValue.FromBoolean(ExecutionAuthorised)));
}

/// <summary>
/// Type 3 (<c>mandate.revoke</c> / <c>kill</c>): authenticated PACT §25 emergency stop or mandate/agent revocation.
/// </summary>
/// <param name="TargetKind">Target kind: <c>"mandate"</c>, <c>"agent"</c>, or <c>"node_estop"</c>.</param>
/// <param name="TargetId">Target identifier (<c>1..128</c> UTF-8 bytes).</param>
/// <param name="ReasonCode">Structured reason code (<c>1..64</c> UTF-8 bytes).</param>
/// <param name="EffectiveAt">UTC Unix epoch seconds when revocation takes effect.</param>
public sealed record MandateRevoke(
    string TargetKind,
    string TargetId,
    string ReasonCode,
    ulong EffectiveAt) : IPactOob1MessageBody
{
    /// <inheritdoc />
    public PactOob1MessageType MessageType => PactOob1MessageType.MandateRevoke;

    /// <inheritdoc />
    public PactCborMap ToCborMap() => PactCborValue.FromMap(
        (PactCborValue.FromUInt64(1), PactCborValue.FromString(TargetKind)),
        (PactCborValue.FromUInt64(2), PactCborValue.FromString(TargetId)),
        (PactCborValue.FromUInt64(3), PactCborValue.FromString(ReasonCode)),
        (PactCborValue.FromUInt64(4), PactCborValue.FromUInt64(EffectiveAt)));
}

/// <summary>
/// Type 4 (<c>escalate.req</c>): out-of-band human-in-the-loop escalation request carrying a single-use challenge nonce (§20.6).
/// </summary>
/// <param name="EscalationId">Unique escalation identifier (<c>1..64</c> UTF-8 bytes).</param>
/// <param name="ChallengeNonce">Exact 16-byte single-use challenge nonce.</param>
/// <param name="ActionDigest">Exact 32-byte SHA-256 digest of the proposed action.</param>
/// <param name="Summary">Bounded human-readable summary (<c>1..64</c> Unicode scalar values).</param>
public sealed record EscalateRequest(
    string EscalationId,
    byte[] ChallengeNonce,
    byte[] ActionDigest,
    string Summary) : IPactOob1MessageBody
{
    /// <inheritdoc />
    public PactOob1MessageType MessageType => PactOob1MessageType.EscalateRequest;

    /// <inheritdoc />
    public PactCborMap ToCborMap() => PactCborValue.FromMap(
        (PactCborValue.FromUInt64(1), PactCborValue.FromString(EscalationId)),
        (PactCborValue.FromUInt64(2), PactCborValue.FromBytes(ChallengeNonce)),
        (PactCborValue.FromUInt64(3), PactCborValue.FromBytes(ActionDigest)),
        (PactCborValue.FromUInt64(4), PactCborValue.FromString(Summary)));
}

/// <summary>
/// Type 5 (<c>escalate.ack</c>): human principal approval, dissent, or deferral bound to a pending <see cref="EscalateRequest"/>.
/// </summary>
/// <param name="EscalationId">Matching escalation identifier (<c>1..64</c> UTF-8 bytes).</param>
/// <param name="ChallengeNonce">Exact 16-byte echo of the pending challenge nonce.</param>
/// <param name="ActionDigest">Exact 32-byte echo of the pending action digest.</param>
/// <param name="Decision">Principal decision: <c>"approve"</c>, <c>"dissent"</c>, or <c>"defer"</c>.</param>
/// <param name="PrincipalKid">MUST equal the outer envelope <c>kid</c>, and the pinned key MUST have <c>pact_role == "human_principal"</c>.</param>
public sealed record EscalateAck(
    string EscalationId,
    byte[] ChallengeNonce,
    byte[] ActionDigest,
    string Decision,
    string PrincipalKid) : IPactOob1MessageBody
{
    /// <inheritdoc />
    public PactOob1MessageType MessageType => PactOob1MessageType.EscalateAck;

    /// <inheritdoc />
    public PactCborMap ToCborMap() => PactCborValue.FromMap(
        (PactCborValue.FromUInt64(1), PactCborValue.FromString(EscalationId)),
        (PactCborValue.FromUInt64(2), PactCborValue.FromBytes(ChallengeNonce)),
        (PactCborValue.FromUInt64(3), PactCborValue.FromBytes(ActionDigest)),
        (PactCborValue.FromUInt64(4), PactCborValue.FromString(Decision)),
        (PactCborValue.FromUInt64(5), PactCborValue.FromString(PrincipalKid)));
}

/// <summary>
/// Type 6 (<c>audit.anchor</c>): signed offline tamper-evidence checkpoint linking a local event chain.
/// </summary>
/// <param name="ChainId">Audit chain identifier (<c>1..64</c> UTF-8 bytes).</param>
/// <param name="Height">Monotonic checkpoint height.</param>
/// <param name="MerkleRoot">Exact 32-byte SHA-256 Merkle root.</param>
/// <param name="PrevAnchorHash">Exact 32-byte SHA-256 hash of previous anchor.</param>
/// <param name="EventCount">Count of events anchored in this checkpoint.</param>
/// <param name="AnchoredAt">UTC Unix epoch seconds.</param>
public sealed record AuditAnchor(
    string ChainId,
    ulong Height,
    byte[] MerkleRoot,
    byte[] PrevAnchorHash,
    ulong EventCount,
    ulong AnchoredAt) : IPactOob1MessageBody
{
    /// <inheritdoc />
    public PactOob1MessageType MessageType => PactOob1MessageType.AuditAnchor;

    /// <inheritdoc />
    public PactCborMap ToCborMap() => PactCborValue.FromMap(
        (PactCborValue.FromUInt64(1), PactCborValue.FromString(ChainId)),
        (PactCborValue.FromUInt64(2), PactCborValue.FromUInt64(Height)),
        (PactCborValue.FromUInt64(3), PactCborValue.FromBytes(MerkleRoot)),
        (PactCborValue.FromUInt64(4), PactCborValue.FromBytes(PrevAnchorHash)),
        (PactCborValue.FromUInt64(5), PactCborValue.FromUInt64(EventCount)),
        (PactCborValue.FromUInt64(6), PactCborValue.FromUInt64(AnchoredAt)));
}

/// <summary>
/// Decoded and verified <c>mode = 1</c> signed PACT-OOB-1 envelope (exact CBOR map keys <c>1..11</c>).
/// </summary>
/// <param name="Version">Envelope version (<c>1</c>).</param>
/// <param name="Mode">Envelope mode (<c>1</c>).</param>
/// <param name="Alg">Signature algorithm (<c>"ES256"</c>).</param>
/// <param name="Kid">Signer key identifier resolved against pinned JWKS.</param>
/// <param name="Type">Control-plane message type (<c>1..6</c>).</param>
/// <param name="Seq">Per-<c>kid</c> monotonic sequence number (<c>&gt;= 1</c>).</param>
/// <param name="Nonce">Message nonce (<c>8..16</c> bytes).</param>
/// <param name="Iat">Issued-at UTC Unix epoch seconds.</param>
/// <param name="Exp">Expiry UTC Unix epoch seconds.</param>
/// <param name="Body">Canonical CBOR body map.</param>
/// <param name="TypedBody">Strongly-typed message body record.</param>
/// <param name="Signature">Exact 64-byte IEEE P1363 (<c>r || s</c>) ES256 signature.</param>
public sealed record PactOob1SignedEnvelope(
    ulong Version,
    ulong Mode,
    string Alg,
    string Kid,
    PactOob1MessageType Type,
    ulong Seq,
    byte[] Nonce,
    ulong Iat,
    ulong Exp,
    PactCborMap Body,
    IPactOob1MessageBody TypedBody,
    byte[] Signature)
{
    /// <summary>Gets the canonical wire name for <see cref="Type"/> (e.g. <c>"decide.req"</c>).</summary>
    public string TypeName => Type.ToWireName();

    /// <summary>Serializes this signed envelope to its canonical CBOR map (<c>keys 1..11</c>).</summary>
    public PactCborMap ToCborMap() => PactCborValue.FromMap(
        (PactCborValue.FromUInt64(1), PactCborValue.FromUInt64(Version)),
        (PactCborValue.FromUInt64(2), PactCborValue.FromUInt64(Mode)),
        (PactCborValue.FromUInt64(3), PactCborValue.FromString(Alg)),
        (PactCborValue.FromUInt64(4), PactCborValue.FromString(Kid)),
        (PactCborValue.FromUInt64(5), PactCborValue.FromUInt64((ulong)Type)),
        (PactCborValue.FromUInt64(6), PactCborValue.FromUInt64(Seq)),
        (PactCborValue.FromUInt64(7), PactCborValue.FromBytes(Nonce)),
        (PactCborValue.FromUInt64(8), PactCborValue.FromUInt64(Iat)),
        (PactCborValue.FromUInt64(9), PactCborValue.FromUInt64(Exp)),
        (PactCborValue.FromUInt64(10), Body),
        (PactCborValue.FromUInt64(11), PactCborValue.FromBytes(Signature)));
}

/// <summary>
/// Outer <c>mode = 2</c> E2E Sign-then-Encrypt PACT-OOB-1 envelope (exact CBOR map keys <c>1..8</c>).
/// </summary>
/// <param name="Version">Envelope version (<c>1</c>).</param>
/// <param name="Mode">Envelope mode (<c>2</c>).</param>
/// <param name="Enc">Encryption algorithm (<c>"ECDH-ES+A256GCM"</c>).</param>
/// <param name="Rkid">Recipient key identifier (<c>1..64</c> UTF-8 bytes).</param>
/// <param name="Epk">Exact 33-byte SEC1 compressed NIST P-256 ephemeral public key.</param>
/// <param name="Iv">Exact 12-byte AES-256-GCM nonce.</param>
/// <param name="Ciphertext">Non-empty AES-256-GCM ciphertext.</param>
/// <param name="Tag">Exact 16-byte AES-256-GCM authentication tag.</param>
public sealed record PactOob1EncryptedEnvelope(
    ulong Version,
    ulong Mode,
    string Enc,
    string Rkid,
    byte[] Epk,
    byte[] Iv,
    byte[] Ciphertext,
    byte[] Tag)
{
    /// <summary>Serializes this outer E2E envelope to its canonical CBOR map (<c>keys 1..8</c>).</summary>
    public PactCborMap ToCborMap() => PactCborValue.FromMap(
        (PactCborValue.FromUInt64(1), PactCborValue.FromUInt64(Version)),
        (PactCborValue.FromUInt64(2), PactCborValue.FromUInt64(Mode)),
        (PactCborValue.FromUInt64(3), PactCborValue.FromString(Enc)),
        (PactCborValue.FromUInt64(4), PactCborValue.FromString(Rkid)),
        (PactCborValue.FromUInt64(5), PactCborValue.FromBytes(Epk)),
        (PactCborValue.FromUInt64(6), PactCborValue.FromBytes(Iv)),
        (PactCborValue.FromUInt64(7), PactCborValue.FromBytes(Ciphertext)),
        (PactCborValue.FromUInt64(8), PactCborValue.FromBytes(Tag)));
}

/// <summary>
/// Untrusted underlying transport metadata (SMS sender MSISDN, LoRa DevEUI/RSSI, satellite IMEI, RF callsign).
/// Accepted strictly for diagnostic logging; NEVER consulted for authentication or authorization.
/// </summary>
public sealed record PactOob1TransportMetadata(
    string? Channel = null,
    string? SenderMsisdn = null,
    string? DevEui = null,
    string? Imei = null,
    bool? CarrierVerifiedFlag = null,
    IReadOnlyDictionary<string, string>? AdditionalProperties = null);

/// <summary>
/// Pending human-in-the-loop escalation challenge context used to verify an incoming <see cref="EscalateAck"/> (§20.6).
/// </summary>
/// <param name="EscalationId">Expected escalation identifier.</param>
/// <param name="ChallengeNonce">Expected 16-byte single-use challenge nonce.</param>
/// <param name="ActionDigest">Expected 32-byte SHA-256 action digest.</param>
public sealed record PactOob1PendingEscalation(
    string EscalationId,
    byte[] ChallengeNonce,
    byte[] ActionDigest);

/// <summary>
/// Output of <see cref="PactOob1Verifier.Sign(string, IPactOob1MessageBody, ulong, ReadOnlySpan{byte}, ulong, ulong, ReadOnlySpan{byte}, bool)"/>.
/// </summary>
/// <param name="Envelope">Signed envelope model.</param>
/// <param name="SigStructureBytes">Deterministic CBOR <c>Sig_structure</c> bytes that were signed.</param>
/// <param name="Signature">Exact 64-byte IEEE P1363 (<c>r || s</c>) signature.</param>
/// <param name="CborBytes">Canonical deterministic CBOR bytes of the <c>mode = 1</c> envelope.</param>
/// <param name="AsciiP1">Single-packet <c>P1.&lt;base64url&gt;</c> ASCII/SMS encoding.</param>
public sealed record PactOob1SignResult(
    PactOob1SignedEnvelope Envelope,
    byte[] SigStructureBytes,
    byte[] Signature,
    byte[] CborBytes,
    string AsciiP1);

/// <summary>
/// E2E decryption metadata attached to a successful <see cref="PactOob1VerificationResult"/> when a <c>mode = 2</c> envelope was decrypted.
/// </summary>
/// <param name="Decrypted">Always <c>true</c> when present.</param>
/// <param name="Enc">Encryption algorithm (<c>"ECDH-ES+A256GCM"</c>).</param>
/// <param name="Rkid">Recipient key identifier used for decryption.</param>
/// <param name="PlaintextBytes">Decrypted inner <c>mode = 1</c> canonical CBOR bytes (for standalone audit retention).</param>
public sealed record PactOob1E2eVerificationInfo(
    bool Decrypted,
    string Enc,
    string Rkid,
    byte[] PlaintextBytes);

/// <summary>
/// Cryptographic verification metadata returned on a successful offline verification.
/// </summary>
/// <param name="VerificationLevel">Always <c>"cryptographic"</c>.</param>
/// <param name="AlgTier">Always <c>"classical"</c> for PACT-OOB-1.</param>
/// <param name="Alg">Verified signature algorithm (<c>"ES256"</c>).</param>
/// <param name="SignerRole">Pinned JWK <c>pact_role</c>, if declared.</param>
/// <param name="TransportMetadataTrusted">Always <c>false</c> (transport metadata is strictly untrusted).</param>
public sealed record PactOob1VerificationMetadata(
    string VerificationLevel,
    string AlgTier,
    string Alg,
    string? SignerRole,
    bool TransportMetadataTrusted);

/// <summary>
/// Fail-closed result of offline PACT-OOB-1 envelope verification.
/// </summary>
/// <param name="Ok"><c>true</c> if every canonicality, cryptographic, freshness, replay, and schema invariant passed.</param>
/// <param name="ErrorCode">Normative <c>oob.*</c> error code on failure; <c>null</c> on success.</param>
/// <param name="Reason">Diagnostic failure message; <c>null</c> on success.</param>
/// <param name="Envelope">Verified <c>mode = 1</c> signed envelope on success; <c>null</c> on failure.</param>
/// <param name="Verification">Verification metadata on success; <c>null</c> on failure.</param>
/// <param name="E2e">Outer E2E decryption metadata if the input was a <c>mode = 2</c> envelope; otherwise <c>null</c>.</param>
public sealed record PactOob1VerificationResult(
    bool Ok,
    string? ErrorCode,
    string? Reason,
    PactOob1SignedEnvelope? Envelope,
    PactOob1VerificationMetadata? Verification,
    PactOob1E2eVerificationInfo? E2e = null)
{
    /// <summary>Creates a failed verification result with a normative <c>oob.*</c> error code.</summary>
    public static PactOob1VerificationResult Fail(string errorCode, string reason) =>
        new(false, errorCode, reason, null, null, null);
}

/// <summary>
/// Options controlling offline verification via <see cref="PactOob1Verifier"/>.
/// </summary>
public sealed class PactOob1VerificationOptions
{
    /// <summary>Locally pinned federated JWKS used for offline key lookup (required).</summary>
    public required PactOob1PinnedKeySet PinnedKeys { get; init; }

    /// <summary>Current UTC Unix epoch seconds for freshness checks (defaults to <see cref="DateTimeOffset.UtcNow"/> when <c>null</c>).</summary>
    public long? NowUnixSeconds { get; init; }

    /// <summary>Configurable offline clock-skew tolerance in seconds (<c>0..900</c>, default <c>300</c>).</summary>
    public long ClockSkewSeconds { get; init; } = PactOob1Constants.DefaultClockSkewSeconds;

    /// <summary>Optional stateful replay store enforcing per-<c>kid</c> monotonic <c>seq</c> and unique nonces.</summary>
    public IPactOob1ReplayStore? ReplayStore { get; init; }

    /// <summary>Optional map of local recipient <c>rkid</c> to 32-byte NIST P-256 private scalar for decrypting <c>mode = 2</c> envelopes.</summary>
    public IReadOnlyDictionary<string, byte[]>? RecipientPrivateKeys { get; init; }

    /// <summary>Optional pending escalation context required to validate <c>escalate.ack</c> challenge/action digest binding (§20.6).</summary>
    public PactOob1PendingEscalation? PendingEscalation { get; init; }

    /// <summary>Optional untrusted transport metadata (logged/ignored; NEVER consulted for authentication or authorization).</summary>
    public PactOob1TransportMetadata? TransportMetadata { get; init; }
}
