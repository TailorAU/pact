using System.Text.Json;
using System.Text.Json.Serialization;

namespace Pact.Oob1;

/// <summary>
/// Result of validating a pinned JWK against PACT-OOB-1 fail-closed key constraints.
/// </summary>
/// <param name="Success"><c>true</c> if the JWK passed all status, <c>use</c>, <c>alg</c>, <c>kty</c>/<c>crv</c>, and NIST P-256 on-curve checks.</param>
/// <param name="ErrorCode">Normative <c>oob.*</c> error code on failure; <c>null</c> on success.</param>
/// <param name="Reason">Diagnostic failure message; <c>null</c> on success.</param>
/// <param name="X">Validated 32-byte big-endian X coordinate on success.</param>
/// <param name="Y">Validated 32-byte big-endian Y coordinate on success.</param>
public sealed record PactOob1JwkValidationResult(
    bool Success,
    string? ErrorCode,
    string? Reason,
    byte[]? X,
    byte[]? Y);

/// <summary>
/// A locally pinned JWK entry in a federated PACT-OOB-1 key set.
/// Enforces fail-closed checks on explicit <c>use</c>, <c>alg</c>, <c>kty="EC"</c>, <c>crv="P-256"</c>, revocation state, and NIST P-256 curve membership.
/// </summary>
public sealed record PactOob1Jwk
{
    /// <summary>Key identifier (<c>kid</c>).</summary>
    [JsonPropertyName("kid")]
    public string Kid { get; init; } = string.Empty;

    /// <summary>Key type (MUST be <c>"EC"</c>).</summary>
    [JsonPropertyName("kty")]
    public string? Kty { get; init; }

    /// <summary>Elliptic curve (MUST be <c>"P-256"</c>).</summary>
    [JsonPropertyName("crv")]
    public string? Crv { get; init; }

    /// <summary>Base64Url-encoded 32-byte X coordinate.</summary>
    [JsonPropertyName("x")]
    public string? X { get; init; }

    /// <summary>Base64Url-encoded 32-byte Y coordinate.</summary>
    [JsonPropertyName("y")]
    public string? Y { get; init; }

    /// <summary>Explicit key usage (<c>"sig"</c> for <c>mode = 1</c> or <c>"enc"</c> for <c>mode = 2</c>; missing/empty fails closed).</summary>
    [JsonPropertyName("use")]
    public string? Use { get; init; }

    /// <summary>Explicit algorithm (<c>"ES256"</c> for <c>mode = 1</c> or <c>"ECDH-ES+A256GCM"</c> for <c>mode = 2</c>; missing/empty fails closed).</summary>
    [JsonPropertyName("alg")]
    public string? Alg { get; init; }

    /// <summary>Optional PACT role (e.g. <c>"decision_node"</c> or <c>"human_principal"</c> required for <c>escalate.ack</c>).</summary>
    [JsonPropertyName("pact_role")]
    public string? PactRole { get; init; }

    /// <summary>Key lifecycle status (e.g. <c>"active"</c> or <c>"revoked"</c>).</summary>
    [JsonPropertyName("status")]
    public string? Status { get; init; }

    /// <summary>Optional explicit boolean revocation flag.</summary>
    [JsonPropertyName("revoked")]
    public bool Revoked { get; init; }

    /// <summary>Returns <c>true</c> if this key is revoked (either <c>status == "revoked"</c> or <c>revoked == true</c>).</summary>
    [JsonIgnore]
    public bool IsRevoked => Revoked || string.Equals(Status, "revoked", StringComparison.Ordinal);

    /// <summary>
    /// Validates this JWK fail-closed for <c>mode = 1</c> ES256 signature verification
    /// (not revoked, <c>use == "sig"</c>, <c>alg == "ES256"</c>, <c>kty == "EC"</c>, <c>crv == "P-256"</c>, and point on NIST P-256).
    /// </summary>
    /// <returns>Validation result with decoded 32-byte <c>(X, Y)</c> on success.</returns>
    public PactOob1JwkValidationResult ValidateForSigning() =>
        ValidateForPurpose(expectedUse: "sig", expectedAlg: PactOob1Constants.AllowedSignatureAlgorithm);

    /// <summary>
    /// Validates this JWK fail-closed for <c>mode = 2</c> E2E encryption/decryption
    /// (not revoked, <c>use == "enc"</c>, <c>alg == "ECDH-ES+A256GCM"</c>, <c>kty == "EC"</c>, <c>crv == "P-256"</c>, and point on NIST P-256).
    /// </summary>
    /// <returns>Validation result with decoded 32-byte <c>(X, Y)</c> on success.</returns>
    public PactOob1JwkValidationResult ValidateForEncryption() =>
        ValidateForPurpose(expectedUse: "enc", expectedAlg: PactOob1Constants.AllowedEncryptionAlgorithm);

    private PactOob1JwkValidationResult ValidateForPurpose(string expectedUse, string expectedAlg)
    {
        if (IsRevoked)
        {
            return new PactOob1JwkValidationResult(
                false,
                PactOob1ErrorCodes.KidRevoked,
                $"Key {Kid} is revoked.",
                null,
                null);
        }

        if (!string.Equals(Use, expectedUse, StringComparison.Ordinal))
        {
            return new PactOob1JwkValidationResult(
                false,
                PactOob1ErrorCodes.AlgDisallowed,
                $"Key {Kid} must declare use=\"{expectedUse}\" (got \"{Use ?? "<missing>"}\").",
                null,
                null);
        }

        if (!string.Equals(Alg, expectedAlg, StringComparison.Ordinal))
        {
            return new PactOob1JwkValidationResult(
                false,
                PactOob1ErrorCodes.AlgDisallowed,
                $"Key {Kid} must declare alg=\"{expectedAlg}\" (got \"{Alg ?? "<missing>"}\").",
                null,
                null);
        }

        if (!string.Equals(Kty, "EC", StringComparison.Ordinal) || !string.Equals(Crv, "P-256", StringComparison.Ordinal))
        {
            return new PactOob1JwkValidationResult(
                false,
                PactOob1ErrorCodes.AlgDisallowed,
                $"Unsupported JWK key type/curve for {Kid}: kty={Kty ?? "<missing>"}, crv={Crv ?? "<missing>"}.",
                null,
                null);
        }

        byte[] xBytes;
        byte[] yBytes;
        try
        {
            xBytes = PactOob1Crypto.DecodeBase64UrlStrict(X ?? string.Empty);
            yBytes = PactOob1Crypto.DecodeBase64UrlStrict(Y ?? string.Empty);
        }
        catch (FormatException ex)
        {
            return new PactOob1JwkValidationResult(
                false,
                PactOob1ErrorCodes.KeyOffCurve,
                $"Invalid JWK coordinate encoding for {Kid}: {ex.Message}",
                null,
                null);
        }

        if (xBytes.Length != 32 || yBytes.Length != 32)
        {
            return new PactOob1JwkValidationResult(
                false,
                PactOob1ErrorCodes.KeyOffCurve,
                $"P-256 JWK coordinates for {Kid} must be exact 32 bytes each.",
                null,
                null);
        }

        if (!PactOob1Crypto.IsOnP256Curve(xBytes, yBytes))
        {
            return new PactOob1JwkValidationResult(
                false,
                PactOob1ErrorCodes.KeyOffCurve,
                $"JWK public key (x, y) for {Kid} does not lie on NIST P-256 curve.",
                null,
                null);
        }

        return new PactOob1JwkValidationResult(true, null, null, xBytes, yBytes);
    }
}

/// <summary>
/// Locally pinned federated JWKS container used by <see cref="PactOob1Verifier"/> for offline key resolution.
/// </summary>
public sealed class PactOob1PinnedKeySet
{
    private readonly List<PactOob1Jwk> _keys;

    /// <summary>Creates a pinned key set from the provided JWK entries.</summary>
    /// <param name="keys">Pinned JWKs (cannot contain <c>null</c> entries).</param>
    public PactOob1PinnedKeySet(IEnumerable<PactOob1Jwk> keys)
    {
        ArgumentNullException.ThrowIfNull(keys);
        var list = keys.ToList();
        if (list.Any(static k => k is null))
        {
            throw new ArgumentException("JWKS keys collection cannot contain null entries.", nameof(keys));
        }

        _keys = list;
    }

    /// <summary>Gets all pinned JWK entries in this key set.</summary>
    public IReadOnlyList<PactOob1Jwk> Keys => _keys;

    /// <summary>
    /// Resolves a pinned JWK by exact <paramref name="kid"/>, returning <c>null</c> if unenrolled.
    /// </summary>
    /// <param name="kid">Key identifier.</param>
    /// <returns>Matching <see cref="PactOob1Jwk"/> or <c>null</c>.</returns>
    public PactOob1Jwk? FindByKid(string kid)
    {
        if (string.IsNullOrEmpty(kid))
        {
            return null;
        }

        foreach (PactOob1Jwk key in _keys)
        {
            if (string.Equals(key.Kid, kid, StringComparison.Ordinal))
            {
                return key;
            }
        }

        return null;
    }

    /// <summary>
    /// Parses a JWKS JSON document (<c>{ "keys": [ ... ] }</c>) into a <see cref="PactOob1PinnedKeySet"/>.
    /// </summary>
    /// <param name="jwksJson">Raw JWKS JSON string.</param>
    /// <returns>Parsed <see cref="PactOob1PinnedKeySet"/>.</returns>
    public static PactOob1PinnedKeySet FromJson(string jwksJson)
    {
        ArgumentNullException.ThrowIfNull(jwksJson);
        JwksDocument? doc = JsonSerializer.Deserialize<JwksDocument>(jwksJson);
        if (doc?.Keys is null)
        {
            throw new JsonException("JWKS document must contain a \"keys\" array.");
        }

        if (doc.Keys.Any(static k => k is null))
        {
            throw new JsonException("JWKS \"keys\" array cannot contain null entries.");
        }

        return new PactOob1PinnedKeySet(doc.Keys!);
    }

    private sealed class JwksDocument
    {
        [JsonPropertyName("keys")]
        public List<PactOob1Jwk?>? Keys { get; init; }
    }
}
