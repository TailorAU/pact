namespace Pact.Oob1;

/// <summary>
/// Normative constants, algorithm identifiers, wire budgets, and typed error codes for the PACT-OOB-1 profile.
/// </summary>
public static class PactOob1Constants
{
    /// <summary>PACT-OOB-1 envelope version (<c>1</c>).</summary>
    public const ulong Version = 1;

    /// <summary>Signed envelope mode (<c>mode = 1</c>).</summary>
    public const ulong ModeSigned = 1;

    /// <summary>E2E Sign-then-Encrypt envelope mode (<c>mode = 2</c>).</summary>
    public const ulong ModeEncrypted = 2;

    /// <summary>Strictly whitelisted signature algorithm (<c>ES256</c>).</summary>
    public const string AllowedSignatureAlgorithm = "ES256";

    /// <summary>Strictly whitelisted E2E encryption algorithm (<c>ECDH-ES+A256GCM</c>).</summary>
    public const string AllowedEncryptionAlgorithm = "ECDH-ES+A256GCM";

    /// <summary>Domain separator for deterministic CBOR <c>Sig_structure</c>.</summary>
    public const string SigDomainSeparator = "PACT-OOB-1-SIG";

    /// <summary>Domain separator for deterministic CBOR E2E HKDF <c>info</c>.</summary>
    public const string E2eHkdfDomainSeparator = "PACT-OOB-1-E2E";

    /// <summary>Domain separator for deterministic CBOR E2E AES-256-GCM AAD.</summary>
    public const string E2eAadDomainSeparator = "PACT-OOB-1-AAD";

    /// <summary>Required JWK <c>pact_role</c> for human-in-the-loop <c>escalate.ack</c> signers.</summary>
    public const string HumanPrincipalRole = "human_principal";

    /// <summary>Default offline clock-skew tolerance in seconds (<c>300</c>).</summary>
    public const long DefaultClockSkewSeconds = 300;

    /// <summary>Hard upper ceiling for offline clock-skew tolerance in seconds (<c>900</c>).</summary>
    public const long MaxClockSkewSeconds = 900;

    /// <summary>Maximum binary wire budget in bytes for core signed control-plane envelopes (<c>340</c>).</summary>
    public const int MaxBinaryBudgetBytes = 340;

    /// <summary>Maximum single-packet <c>P1.*</c> ASCII/SMS length in characters (<c>459</c>, 3 concatenated SMS segments).</summary>
    public const int MaxAsciiSinglePacketChars = 459;

    /// <summary>Maximum number of segments allowed in a multi-segment frame (<c>16</c>).</summary>
    public const int MaxSegments = 16;

    /// <summary>First magic byte of compact binary frames (<c>0x50</c>, ASCII <c>'P'</c>).</summary>
    public const byte BinaryMagic0 = 0x50;

    /// <summary>Second magic byte of compact binary frames (<c>0x31</c>, ASCII <c>'1'</c>).</summary>
    public const byte BinaryMagic1 = 0x31;

    /// <summary>Compact binary frame header length in bytes (<c>10</c>).</summary>
    public const int BinaryHeaderLength = 10;

    /// <summary>Minimum allowed CBOR nesting depth ceiling.</summary>
    public const int DefaultMaxCborDepth = 32;
}

/// <summary>
/// Normative fail-closed PACT-OOB-1 error codes.
/// </summary>
public static class PactOob1ErrorCodes
{
    /// <summary>RFC 8949 §4.2 deterministic CBOR canonicality violation.</summary>
    public const string NonCanonicalCbor = "oob.non_canonical_cbor";

    /// <summary>Invalid envelope/body schema, version, mode, nonce length, nested mode=2, or missing/extra keys.</summary>
    public const string MalformedEnvelope = "oob.malformed_envelope";

    /// <summary>Disallowed <c>alg</c>/<c>enc</c> or pinned JWK <c>kty</c>/<c>crv</c>/<c>alg</c>/<c>use</c> mismatch.</summary>
    public const string AlgDisallowed = "oob.alg_disallowed";

    /// <summary>Key identifier (<c>kid</c> or <c>rkid</c>) not present in locally pinned JWKS.</summary>
    public const string KidUnknown = "oob.kid_unknown";

    /// <summary>Key identifier (<c>kid</c> or <c>rkid</c>) marked revoked in locally pinned JWKS.</summary>
    public const string KidRevoked = "oob.kid_revoked";

    /// <summary>Pinned JWKS public key or incoming E2E <c>epk</c> fails NIST P-256 on-curve check.</summary>
    public const string KeyOffCurve = "oob.key_off_curve";

    /// <summary>IEEE P1363 <c>(r, s)</c> out of <c>[1, n-1]</c> or ECDSA P-256 SHA-256 verification failure.</summary>
    public const string InvalidSignature = "oob.invalid_signature";

    /// <summary>Sequence number <c>&lt; 1</c> or <c>&lt;= last_seen_seq</c> for <c>kid</c>.</summary>
    public const string ReplaySeq = "oob.replay_seq";

    /// <summary>Nonce already observed for <c>kid</c>.</summary>
    public const string ReplayNonce = "oob.replay_nonce";

    /// <summary><c>exp &lt; iat</c> or invalid verifier <c>clockSkewSeconds</c>.</summary>
    public const string ClockWindowInvalid = "oob.clock_window_invalid";

    /// <summary><c>now &gt; exp + clockSkewSeconds</c>.</summary>
    public const string Expired = "oob.expired";

    /// <summary><c>iat &gt; now + clockSkewSeconds</c>.</summary>
    public const string NotYetValid = "oob.not_yet_valid";

    /// <summary><c>decide.res</c> carries <c>execution_authorised != false</c> (PACT §25).</summary>
    public const string ExecutionBoundaryViolation = "oob.execution_boundary_violation";

    /// <summary><c>escalate.ack</c> principal role/<c>kid</c> mismatch or pending challenge/action digest mismatch (§20.6).</summary>
    public const string EscalationBindingMismatch = "oob.escalation_binding_mismatch";

    /// <summary>AES-256-GCM tag/AAD verification failure or missing recipient private key.</summary>
    public const string E2eDecryptFailed = "oob.e2e_decrypt_failed";

    /// <summary>Invalid <c>P1.</c>/<c>P1F.</c>/binary frame syntax, bounds, empty chunk, or non-canonical base64url.</summary>
    public const string FrameMalformed = "oob.frame_malformed";

    /// <summary>Frame CRC-16/CCITT-FALSE verification failure.</summary>
    public const string FrameCrcMismatch = "oob.frame_crc_mismatch";

    /// <summary>Segments sharing a <c>frame_id</c> disagree on <c>total</c>.</summary>
    public const string FrameTotalMismatch = "oob.frame_total_mismatch";

    /// <summary>Duplicate <c>seq</c> segment carries conflicting chunk content.</summary>
    public const string FrameDuplicateConflict = "oob.frame_duplicate_conflict";

    /// <summary>Incomplete or truncated multi-segment set.</summary>
    public const string FrameIncomplete = "oob.frame_incomplete";
}

/// <summary>
/// Control-plane message types defined by PACT-OOB-1 (<c>type = 1..6</c>).
/// </summary>
public enum PactOob1MessageType : ulong
{
    /// <summary>Type 1: <c>decide.req</c> — compact structured decision request.</summary>
    DecideRequest = 1,

    /// <summary>Type 2: <c>decide.res</c> — signed decision response (PACT §25 execution boundary).</summary>
    DecideResponse = 2,

    /// <summary>Type 3: <c>mandate.revoke</c> — authenticated emergency stop or mandate/agent revocation (PACT §25).</summary>
    MandateRevoke = 3,

    /// <summary>Type 4: <c>escalate.req</c> — human-in-the-loop escalation request (§20.6).</summary>
    EscalateRequest = 4,

    /// <summary>Type 5: <c>escalate.ack</c> — human principal approval, dissent, or deferral (§20.6).</summary>
    EscalateAck = 5,

    /// <summary>Type 6: <c>audit.anchor</c> — signed offline tamper-evidence checkpoint.</summary>
    AuditAnchor = 6,
}

/// <summary>
/// Helpers for mapping <see cref="PactOob1MessageType"/> values to wire names.
/// </summary>
public static class PactOob1MessageTypeExtensions
{
    /// <summary>
    /// Returns the canonical PACT-OOB-1 wire name (e.g. <c>"decide.req"</c>) for a message type.
    /// </summary>
    /// <param name="type">The message type.</param>
    /// <returns>The wire name string.</returns>
    public static string ToWireName(this PactOob1MessageType type) => type switch
    {
        PactOob1MessageType.DecideRequest => "decide.req",
        PactOob1MessageType.DecideResponse => "decide.res",
        PactOob1MessageType.MandateRevoke => "mandate.revoke",
        PactOob1MessageType.EscalateRequest => "escalate.req",
        PactOob1MessageType.EscalateAck => "escalate.ack",
        PactOob1MessageType.AuditAnchor => "audit.anchor",
        _ => throw new ArgumentOutOfRangeException(nameof(type), type, "Unsupported PACT-OOB-1 message type."),
    };
}
