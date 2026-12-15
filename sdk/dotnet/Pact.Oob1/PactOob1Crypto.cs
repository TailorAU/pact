using System.Buffers.Text;
using System.Numerics;
using System.Security.Cryptography;

namespace Pact.Oob1;

/// <summary>
/// Decompressed NIST P-256 public key coordinates and SEC1 encodings.
/// </summary>
/// <param name="X">Exact 32-byte big-endian X coordinate.</param>
/// <param name="Y">Exact 32-byte big-endian Y coordinate.</param>
/// <param name="Compressed">Exact 33-byte SEC1 compressed point (<c>0x02</c> or <c>0x03</c> prefix + X).</param>
/// <param name="Uncompressed">Exact 65-byte SEC1 uncompressed point (<c>0x04</c> + X + Y).</param>
public sealed record P256PublicKeyPoint(byte[] X, byte[] Y, byte[] Compressed, byte[] Uncompressed);

/// <summary>
/// Intermediate cryptographic values produced during <c>mode = 2</c> E2E (<c>ECDH-ES+A256GCM</c>) encryption or decryption.
/// Matches all 9 conformance vector intermediates in <c>06-e2e-encrypted-roundtrip.json</c>.
/// </summary>
/// <param name="EpkCompressed">33-byte SEC1 compressed ephemeral public key.</param>
/// <param name="SharedSecret">32-byte raw ECDH P-256 X-coordinate shared secret.</param>
/// <param name="Salt">32-byte zero HKDF-SHA-256 salt.</param>
/// <param name="Info">Deterministic CBOR HKDF <c>info</c> bytes.</param>
/// <param name="Aad">Deterministic CBOR AES-256-GCM outer AAD bytes.</param>
/// <param name="Cek">32-byte derived AES-256-GCM content encryption key.</param>
/// <param name="Iv">12-byte AES-256-GCM nonce.</param>
/// <param name="Ciphertext">AES-256-GCM ciphertext bytes.</param>
/// <param name="Tag">16-byte AES-256-GCM authentication tag.</param>
public sealed record PactOob1E2eIntermediates(
    byte[] EpkCompressed,
    byte[] SharedSecret,
    byte[] Salt,
    byte[] Info,
    byte[] Aad,
    byte[] Cek,
    byte[] Iv,
    byte[] Ciphertext,
    byte[] Tag);

/// <summary>
/// Output of <see cref="PactOob1Crypto.EncryptE2e"/>.
/// </summary>
/// <param name="Envelope">Typed <c>mode = 2</c> encrypted envelope.</param>
/// <param name="CborBytes">Canonical deterministic CBOR bytes of the outer <c>mode = 2</c> envelope.</param>
/// <param name="AsciiP1">Single-packet <c>P1.&lt;base64url&gt;</c> ASCII/SMS encoding.</param>
/// <param name="Intermediates">All intermediate cryptographic derivation artifacts.</param>
public sealed record PactOob1E2eEncryptResult(
    PactOob1EncryptedEnvelope Envelope,
    byte[] CborBytes,
    string AsciiP1,
    PactOob1E2eIntermediates Intermediates);

/// <summary>
/// Output of <see cref="PactOob1Crypto.DecryptE2e"/>.
/// </summary>
/// <param name="Success">Whether decryption and GCM authentication succeeded.</param>
/// <param name="ErrorCode">Normative <c>oob.*</c> error code on failure; <c>null</c> on success.</param>
/// <param name="Reason">Diagnostic error reason on failure; <c>null</c> on success.</param>
/// <param name="PlaintextBytes">Decrypted inner <c>mode = 1</c> CBOR bytes on success; <c>null</c> on failure.</param>
/// <param name="Intermediates">Intermediate cryptographic values on success; <c>null</c> on failure.</param>
public sealed record PactOob1E2eDecryptResult(
    bool Success,
    string? ErrorCode,
    string? Reason,
    byte[]? PlaintextBytes,
    PactOob1E2eIntermediates? Intermediates);

/// <summary>
/// Cryptographic primitives for PACT-OOB-1:
/// explicit NIST P-256 on-curve validation, SEC1 compressed/uncompressed point encoding,
/// ES256 (ECDSA P-256 + SHA-256, fixed 64-byte IEEE P1363 <c>r || s</c>),
/// E2E Sign-then-Encrypt (<c>ECDH-ES+A256GCM</c> via raw X-coordinate ECDH + HKDF-SHA-256 + AES-256-GCM),
/// CRC-16/CCITT-FALSE, and strict canonical Base64Url.
/// </summary>
public static class PactOob1Crypto
{
    /// <summary>NIST P-256 prime field modulus <c>p</c>.</summary>
    public static readonly BigInteger P256P = BytesToBigInteger(
        Convert.FromHexString("ffffffff00000001000000000000000000000000ffffffffffffffffffffffff"));

    /// <summary>NIST P-256 curve coefficient <c>a = p - 3</c>.</summary>
    public static readonly BigInteger P256A = P256P - 3;

    /// <summary>NIST P-256 curve coefficient <c>b</c>.</summary>
    public static readonly BigInteger P256B = BytesToBigInteger(
        Convert.FromHexString("5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b"));

    /// <summary>NIST P-256 subgroup order <c>n</c>.</summary>
    public static readonly BigInteger P256N = BytesToBigInteger(
        Convert.FromHexString("ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551"));

    /// <summary>NIST P-256 base point X coordinate <c>Gx</c>.</summary>
    public static readonly BigInteger P256Gx = BytesToBigInteger(
        Convert.FromHexString("6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296"));

    /// <summary>NIST P-256 base point Y coordinate <c>Gy</c>.</summary>
    public static readonly BigInteger P256Gy = BytesToBigInteger(
        Convert.FromHexString("4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5"));

    private static readonly BigInteger P256SqrtExp = (P256P + BigInteger.One) >> 2;
    private static readonly BigInteger TwoPow256 = BigInteger.One << 256;

    /// <summary>32 zero bytes — explicit HKDF-SHA-256 salt (RFC 5869 §2.2 equivalent to empty salt).</summary>
    public static ReadOnlySpan<byte> E2eHkdfSalt => _e2eHkdfSalt;

    private static readonly byte[] _e2eHkdfSalt = new byte[32];

    /// <summary>
    /// Converts big-endian unsigned bytes into a non-negative <see cref="BigInteger"/>.
    /// </summary>
    /// <param name="bytes">Big-endian unsigned bytes.</param>
    /// <returns>The non-negative <see cref="BigInteger"/>.</returns>
    public static BigInteger BytesToBigInteger(ReadOnlySpan<byte> bytes) =>
        new(bytes, isUnsigned: true, isBigEndian: true);

    /// <summary>
    /// Converts a non-negative <see cref="BigInteger"/> in <c>[0, 2^256 - 1]</c> to an exact 32-byte big-endian array.
    /// </summary>
    /// <param name="value">Non-negative integer fitting in 32 unsigned bytes.</param>
    /// <returns>Exact 32-byte big-endian representation.</returns>
    public static byte[] BigIntegerToBytes32(BigInteger value)
    {
        if (value.Sign < 0 || value >= TwoPow256)
        {
            throw new ArgumentOutOfRangeException(nameof(value), "BigInteger out of 32-byte unsigned range.");
        }

        byte[] output = new byte[32];
        int byteCount = value.GetByteCount(isUnsigned: true);
        if (byteCount == 0)
        {
            return output;
        }

        if (byteCount > 32)
        {
            throw new ArgumentOutOfRangeException(nameof(value), "BigInteger exceeds 32 bytes.");
        }

        if (!value.TryWriteBytes(output.AsSpan(32 - byteCount, byteCount), out int written, isUnsigned: true, isBigEndian: true)
            || written != byteCount)
        {
            throw new InvalidOperationException("Failed to serialize BigInteger into 32 big-endian bytes.");
        }

        return output;
    }

    /// <summary>
    /// Encodes bytes using canonical RFC 4648 §5 Base64Url without padding.
    /// </summary>
    /// <param name="bytes">Input bytes.</param>
    /// <returns>Unpadded Base64Url string.</returns>
    public static string EncodeBase64Url(ReadOnlySpan<byte> bytes) => Base64Url.EncodeToString(bytes);

    /// <summary>
    /// Strictly decodes canonical RFC 4648 §5 Base64Url (no padding, no whitespace, rejects non-canonical trailing bits).
    /// </summary>
    /// <param name="value">Base64Url string to decode.</param>
    /// <returns>Decoded bytes.</returns>
    /// <exception cref="FormatException">Thrown if the string is empty, contains invalid characters, has invalid length, or has non-canonical trailing bits.</exception>
    public static byte[] DecodeBase64UrlStrict(string value)
    {
        if (string.IsNullOrEmpty(value))
        {
            throw new FormatException("Empty base64url string.");
        }

        if (value.Length % 4 == 1)
        {
            throw new FormatException("Invalid base64url length.");
        }

        for (int i = 0; i < value.Length; i++)
        {
            char c = value[i];
            bool valid =
                (c >= 'A' && c <= 'Z') ||
                (c >= 'a' && c <= 'z') ||
                (c >= '0' && c <= '9') ||
                c == '-' ||
                c == '_';
            if (!valid)
            {
                throw new FormatException($"Invalid character '{c}' in base64url string.");
            }
        }

        byte[] decoded = Base64Url.DecodeFromChars(value);
        if (!string.Equals(Base64Url.EncodeToString(decoded), value, StringComparison.Ordinal))
        {
            throw new FormatException("Non-canonical base64url encoding (non-zero trailing bits).");
        }

        return decoded;
    }

    /// <summary>
    /// Explicit NIST P-256 on-curve validation:
    /// checks <c>0 &lt;= x &lt; p</c>, <c>0 &lt;= y &lt; p</c>, <c>(x, y) != (0, 0)</c>,
    /// and <c>y^2 == x^3 - 3x + b (mod p)</c>.
    /// </summary>
    /// <param name="x">Affine X coordinate.</param>
    /// <param name="y">Affine Y coordinate.</param>
    /// <returns><c>true</c> if <c>(x, y)</c> lies on NIST P-256; otherwise <c>false</c>.</returns>
    public static bool IsOnP256Curve(BigInteger x, BigInteger y)
    {
        if (x.Sign < 0 || x >= P256P || y.Sign < 0 || y >= P256P)
        {
            return false;
        }

        if (x.IsZero && y.IsZero)
        {
            return false;
        }

        BigInteger lhs = Mod(y * y, P256P);
        BigInteger xCubed = Mod(Mod(x * x, P256P) * x, P256P);
        BigInteger rhs = Mod(xCubed + P256A * x + P256B, P256P);
        return lhs == rhs;
    }

    /// <summary>
    /// Explicit NIST P-256 on-curve validation from 32-byte big-endian <c>(x, y)</c> coordinate spans.
    /// </summary>
    /// <param name="xBytes">Exact 32-byte big-endian X coordinate.</param>
    /// <param name="yBytes">Exact 32-byte big-endian Y coordinate.</param>
    /// <returns><c>true</c> if both coordinates are 32 bytes and lie on NIST P-256; otherwise <c>false</c>.</returns>
    public static bool IsOnP256Curve(ReadOnlySpan<byte> xBytes, ReadOnlySpan<byte> yBytes)
    {
        if (xBytes.Length != 32 || yBytes.Length != 32)
        {
            return false;
        }

        return IsOnP256Curve(BytesToBigInteger(xBytes), BytesToBigInteger(yBytes));
    }

    /// <summary>
    /// Derives the NIST P-256 public point from a 32-byte big-endian private scalar <c>d</c>
    /// using constant-time platform elliptic-curve cryptography (<see cref="ECDiffieHellman"/>).
    /// </summary>
    /// <param name="privateKeyBytes32">Exact 32-byte P-256 private scalar in <c>[1, n - 1]</c>.</param>
    /// <returns>Derived <see cref="P256PublicKeyPoint"/>.</returns>
    public static P256PublicKeyPoint DeriveP256PublicKey(ReadOnlySpan<byte> privateKeyBytes32)
    {
        if (privateKeyBytes32.Length != 32)
        {
            throw new ArgumentException("P-256 private scalar must be exact 32 bytes.", nameof(privateKeyBytes32));
        }

        if (!IsValidP256PrivateScalar(privateKeyBytes32))
        {
            throw new ArgumentOutOfRangeException(nameof(privateKeyBytes32), "P-256 private scalar out of range [1, n-1].");
        }

        byte[] dCopy = privateKeyBytes32.ToArray();
        try
        {
            var ecParams = new ECParameters
            {
                Curve = ECCurve.NamedCurves.nistP256,
                D = dCopy,
            };

            using ECDiffieHellman ecdh = ECDiffieHellman.Create(ecParams);
            ECParameters pubParams = ecdh.ExportParameters(includePrivateParameters: false);
            byte[] xBytes = pubParams.Q.X!;
            byte[] yBytes = pubParams.Q.Y!;
            if (!IsOnP256Curve(xBytes, yBytes))
            {
                throw new CryptographicException("Failed to derive valid NIST P-256 public point.");
            }

            byte[] compressed = CompressP256Point(xBytes, yBytes);
            byte[] uncompressed = EncodeUncompressedP256Point(xBytes, yBytes);
            return new P256PublicKeyPoint(xBytes, yBytes, compressed, uncompressed);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(dCopy);
        }
    }

    /// <summary>
    /// Checks whether a 32-byte big-endian private scalar lies strictly within <c>[1, n - 1]</c>.
    /// </summary>
    /// <param name="privateKeyBytes32">Candidate 32-byte NIST P-256 private scalar.</param>
    /// <returns><c>true</c> if valid; otherwise <c>false</c>.</returns>
    public static bool IsValidP256PrivateScalar(ReadOnlySpan<byte> privateKeyBytes32)
    {
        if (privateKeyBytes32.Length != 32)
        {
            return false;
        }

        BigInteger d = BytesToBigInteger(privateKeyBytes32);
        return d >= BigInteger.One && d < P256N;
    }

    /// <summary>
    /// Encodes a validated NIST P-256 point <c>(x, y)</c> as a 33-byte SEC1 compressed point.
    /// </summary>
    /// <param name="xBytes">Exact 32-byte big-endian X coordinate.</param>
    /// <param name="yBytes">Exact 32-byte big-endian Y coordinate.</param>
    /// <returns>Exact 33-byte SEC1 compressed point.</returns>
    public static byte[] CompressP256Point(ReadOnlySpan<byte> xBytes, ReadOnlySpan<byte> yBytes)
    {
        if (xBytes.Length != 32 || yBytes.Length != 32)
        {
            throw new PactOob1Exception(PactOob1ErrorCodes.KeyOffCurve, "P-256 coordinates must be 32 bytes each.");
        }

        BigInteger x = BytesToBigInteger(xBytes);
        BigInteger y = BytesToBigInteger(yBytes);
        if (!IsOnP256Curve(x, y))
        {
            throw new PactOob1Exception(PactOob1ErrorCodes.KeyOffCurve, "Point is not on NIST P-256 curve.");
        }

        byte[] output = new byte[33];
        output[0] = y.IsEven ? (byte)0x02 : (byte)0x03;
        xBytes.CopyTo(output.AsSpan(1, 32));
        return output;
    }

    /// <summary>
    /// Encodes a validated NIST P-256 point <c>(x, y)</c> as a 65-byte SEC1 uncompressed point (<c>0x04 || x || y</c>).
    /// </summary>
    /// <param name="xBytes">Exact 32-byte big-endian X coordinate.</param>
    /// <param name="yBytes">Exact 32-byte big-endian Y coordinate.</param>
    /// <returns>Exact 65-byte SEC1 uncompressed point.</returns>
    public static byte[] EncodeUncompressedP256Point(ReadOnlySpan<byte> xBytes, ReadOnlySpan<byte> yBytes)
    {
        if (xBytes.Length != 32 || yBytes.Length != 32 || !IsOnP256Curve(xBytes, yBytes))
        {
            throw new PactOob1Exception(PactOob1ErrorCodes.KeyOffCurve, "Point is not on NIST P-256 curve.");
        }

        byte[] output = new byte[65];
        output[0] = 0x04;
        xBytes.CopyTo(output.AsSpan(1, 32));
        yBytes.CopyTo(output.AsSpan(33, 32));
        return output;
    }

    /// <summary>
    /// Decodes and strictly validates a 33-byte SEC1 compressed NIST P-256 point.
    /// Rejects off-curve points, invalid prefixes, and out-of-range coordinates with <see cref="PactOob1ErrorCodes.KeyOffCurve"/>.
    /// </summary>
    /// <param name="compressed">Exact 33-byte SEC1 compressed point.</param>
    /// <returns>Validated <see cref="P256PublicKeyPoint"/>.</returns>
    public static P256PublicKeyPoint DecompressP256Point(ReadOnlySpan<byte> compressed)
    {
        if (compressed.Length != 33)
        {
            throw new PactOob1Exception(
                PactOob1ErrorCodes.KeyOffCurve,
                "Compressed SEC1 P-256 point must be exact 33 bytes.");
        }

        byte prefix = compressed[0];
        if (prefix is not (0x02 or 0x03))
        {
            throw new PactOob1Exception(
                PactOob1ErrorCodes.KeyOffCurve,
                $"Invalid compressed SEC1 prefix: 0x{prefix:x2}.");
        }

        byte[] xBytes = compressed.Slice(1, 32).ToArray();
        BigInteger x = BytesToBigInteger(xBytes);
        if (x >= P256P)
        {
            throw new PactOob1Exception(
                PactOob1ErrorCodes.KeyOffCurve,
                "Compressed P-256 X coordinate >= p.");
        }

        BigInteger xCubed = Mod(Mod(x * x, P256P) * x, P256P);
        BigInteger rhs = Mod(xCubed + P256A * x + P256B, P256P);
        // Since p == 3 (mod 4), sqrt(rhs) = rhs^((p+1)/4) mod p.
        BigInteger y = BigInteger.ModPow(rhs, P256SqrtExp, P256P);
        if (Mod(y * y, P256P) != rhs)
        {
            throw new PactOob1Exception(
                PactOob1ErrorCodes.KeyOffCurve,
                "Compressed point does not lie on NIST P-256 curve (no modular square root).");
        }

        bool expectedOdd = prefix == 0x03;
        bool isOdd = !y.IsEven;
        if (isOdd != expectedOdd)
        {
            y = P256P - y;
        }

        if (!IsOnP256Curve(x, y))
        {
            throw new PactOob1Exception(
                PactOob1ErrorCodes.KeyOffCurve,
                "Decompressed point failed NIST P-256 on-curve check.");
        }

        byte[] yBytes = BigIntegerToBytes32(y);
        byte[] uncompressed = new byte[65];
        uncompressed[0] = 0x04;
        xBytes.CopyTo(uncompressed, 1);
        yBytes.CopyTo(uncompressed, 33);
        return new P256PublicKeyPoint(xBytes, yBytes, compressed.ToArray(), uncompressed);
    }

    /// <summary>
    /// Decodes and strictly validates a 65-byte SEC1 uncompressed NIST P-256 point (<c>0x04 || x || y</c>).
    /// </summary>
    /// <param name="uncompressed">Exact 65-byte SEC1 uncompressed point.</param>
    /// <returns>Validated <see cref="P256PublicKeyPoint"/>.</returns>
    public static P256PublicKeyPoint DecodeUncompressedP256Point(ReadOnlySpan<byte> uncompressed)
    {
        if (uncompressed.Length != 65 || uncompressed[0] != 0x04)
        {
            throw new PactOob1Exception(
                PactOob1ErrorCodes.KeyOffCurve,
                "Uncompressed SEC1 P-256 point must be exact 65 bytes beginning with 0x04.");
        }

        byte[] xBytes = uncompressed.Slice(1, 32).ToArray();
        byte[] yBytes = uncompressed.Slice(33, 32).ToArray();
        if (!IsOnP256Curve(xBytes, yBytes))
        {
            throw new PactOob1Exception(
                PactOob1ErrorCodes.KeyOffCurve,
                "Uncompressed point does not lie on NIST P-256 curve.");
        }

        byte[] compressed = CompressP256Point(xBytes, yBytes);
        return new P256PublicKeyPoint(xBytes, yBytes, compressed, uncompressed.ToArray());
    }

    /// <summary>
    /// Builds the deterministic CBOR <c>Sig_structure</c> bytes:
    /// <c>["PACT-OOB-1-SIG", v, alg, kid, type, seq, nonce, iat, exp, body]</c>.
    /// </summary>
    /// <param name="version">Envelope version (<c>1</c>).</param>
    /// <param name="alg">Signature algorithm (<c>"ES256"</c>).</param>
    /// <param name="kid">Signer key identifier.</param>
    /// <param name="type">Message type (<c>1..6</c>).</param>
    /// <param name="seq">Monotonic sequence number.</param>
    /// <param name="nonce">Message nonce (<c>8..16</c> bytes).</param>
    /// <param name="iat">Issued-at UTC Unix epoch seconds.</param>
    /// <param name="exp">Expiry UTC Unix epoch seconds.</param>
    /// <param name="body">Canonical CBOR body map.</param>
    /// <returns>Deterministic CBOR bytes to sign or verify.</returns>
    public static byte[] BuildSigStructureBytes(
        ulong version,
        string alg,
        string kid,
        ulong type,
        ulong seq,
        ReadOnlySpan<byte> nonce,
        ulong iat,
        ulong exp,
        PactCborMap body)
    {
        ArgumentNullException.ThrowIfNull(alg);
        ArgumentNullException.ThrowIfNull(kid);
        ArgumentNullException.ThrowIfNull(body);

        var sigStruct = PactCborValue.FromArray(
            PactCborValue.FromString(PactOob1Constants.SigDomainSeparator),
            PactCborValue.FromUInt64(version),
            PactCborValue.FromString(alg),
            PactCborValue.FromString(kid),
            PactCborValue.FromUInt64(type),
            PactCborValue.FromUInt64(seq),
            PactCborValue.FromBytes(nonce),
            PactCborValue.FromUInt64(iat),
            PactCborValue.FromUInt64(exp),
            body);

        return PactOob1Cbor.Encode(sigStruct);
    }

    /// <summary>
    /// Builds deterministic CBOR HKDF <c>info</c> bytes:
    /// <c>["PACT-OOB-1-E2E", 1, "ECDH-ES+A256GCM", rkid, epk]</c>.
    /// </summary>
    /// <param name="rkid">Recipient key identifier.</param>
    /// <param name="epkCompressed33">33-byte SEC1 compressed ephemeral public key.</param>
    /// <returns>Deterministic CBOR HKDF <c>info</c> bytes.</returns>
    public static byte[] BuildE2eHkdfInfo(string rkid, ReadOnlySpan<byte> epkCompressed33)
    {
        ArgumentNullException.ThrowIfNull(rkid);
        var info = PactCborValue.FromArray(
            PactCborValue.FromString(PactOob1Constants.E2eHkdfDomainSeparator),
            PactCborValue.FromUInt64(PactOob1Constants.Version),
            PactCborValue.FromString(PactOob1Constants.AllowedEncryptionAlgorithm),
            PactCborValue.FromString(rkid),
            PactCborValue.FromBytes(epkCompressed33));
        return PactOob1Cbor.Encode(info);
    }

    /// <summary>
    /// Builds deterministic CBOR AES-256-GCM outer AAD bytes:
    /// <c>["PACT-OOB-1-AAD", 1, 2, "ECDH-ES+A256GCM", rkid, epk, iv]</c>.
    /// </summary>
    /// <param name="rkid">Recipient key identifier.</param>
    /// <param name="epkCompressed33">33-byte SEC1 compressed ephemeral public key.</param>
    /// <param name="iv12">12-byte AES-256-GCM nonce.</param>
    /// <returns>Deterministic CBOR outer AAD bytes.</returns>
    public static byte[] BuildE2eAad(string rkid, ReadOnlySpan<byte> epkCompressed33, ReadOnlySpan<byte> iv12)
    {
        ArgumentNullException.ThrowIfNull(rkid);
        var aad = PactCborValue.FromArray(
            PactCborValue.FromString(PactOob1Constants.E2eAadDomainSeparator),
            PactCborValue.FromUInt64(PactOob1Constants.Version),
            PactCborValue.FromUInt64(PactOob1Constants.ModeEncrypted),
            PactCborValue.FromString(PactOob1Constants.AllowedEncryptionAlgorithm),
            PactCborValue.FromString(rkid),
            PactCborValue.FromBytes(epkCompressed33),
            PactCborValue.FromBytes(iv12));
        return PactOob1Cbor.Encode(aad);
    }

    /// <summary>
    /// Signs message bytes with ES256 (ECDSA NIST P-256 + SHA-256) using constant-time platform <see cref="ECDsa"/>,
    /// returning an exact 64-byte IEEE P1363 (<c>r || s</c>) signature.
    /// </summary>
    /// <param name="privateKeyBytes32">Exact 32-byte NIST P-256 private scalar.</param>
    /// <param name="messageBytes">Message bytes to sign (typically <c>Sig_structure</c> CBOR bytes).</param>
    /// <returns>Exact 64-byte IEEE P1363 signature.</returns>
    public static byte[] SignEs256P1363(ReadOnlySpan<byte> privateKeyBytes32, ReadOnlySpan<byte> messageBytes)
    {
        if (privateKeyBytes32.Length != 32)
        {
            throw new ArgumentException("P-256 private scalar must be exact 32 bytes.", nameof(privateKeyBytes32));
        }

        if (!IsValidP256PrivateScalar(privateKeyBytes32))
        {
            throw new ArgumentOutOfRangeException(nameof(privateKeyBytes32), "P-256 private scalar out of range [1, n-1].");
        }

        byte[] dCopy = privateKeyBytes32.ToArray();
        try
        {
            var ecParams = new ECParameters
            {
                Curve = ECCurve.NamedCurves.nistP256,
                D = dCopy,
            };

            using ECDsa ecdsa = ECDsa.Create(ecParams);
            return SignEs256P1363(ecdsa, messageBytes);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(dCopy);
        }
    }

    /// <summary>
    /// Signs message bytes with ES256 using an existing NIST P-256 <see cref="ECDsa"/> instance,
    /// returning an exact 64-byte IEEE P1363 (<c>r || s</c>) signature.
    /// </summary>
    /// <param name="ecdsa">Configured NIST P-256 <see cref="ECDsa"/> signing key.</param>
    /// <param name="messageBytes">Message bytes to sign.</param>
    /// <returns>Exact 64-byte IEEE P1363 signature.</returns>
    public static byte[] SignEs256P1363(ECDsa ecdsa, ReadOnlySpan<byte> messageBytes)
    {
        ArgumentNullException.ThrowIfNull(ecdsa);
        byte[] sig = ecdsa.SignData(
            messageBytes,
            HashAlgorithmName.SHA256,
            DSASignatureFormat.IeeeP1363FixedFieldConcatenation);
        if (sig.Length != 64 || !AreP1363ComponentsInRange(sig))
        {
            throw new CryptographicException("ECDsa produced an invalid IEEE P1363 P-256 signature.");
        }

        return sig;
    }

    /// <summary>
    /// Signs message bytes with deterministic RFC 6979 (HMAC-SHA-256) ECDSA NIST P-256 + SHA-256,
    /// returning an exact 64-byte IEEE P1363 (<c>r || s</c>) signature.
    /// Useful for reproducible conformance testing and entropy-constrained hardware nodes.
    /// </summary>
    /// <param name="privateKeyBytes32">Exact 32-byte NIST P-256 private scalar.</param>
    /// <param name="messageBytes">Message bytes to sign.</param>
    /// <returns>Exact 64-byte deterministic IEEE P1363 signature.</returns>
    public static byte[] SignEs256P1363Deterministic(ReadOnlySpan<byte> privateKeyBytes32, ReadOnlySpan<byte> messageBytes)
    {
        if (privateKeyBytes32.Length != 32)
        {
            throw new ArgumentException("P-256 private scalar must be exact 32 bytes.", nameof(privateKeyBytes32));
        }

        BigInteger d = BytesToBigInteger(privateKeyBytes32);
        if (d < BigInteger.One || d >= P256N)
        {
            throw new ArgumentOutOfRangeException(nameof(privateKeyBytes32), "P-256 private scalar out of range [1, n-1].");
        }

        byte[] hash = SHA256.HashData(messageBytes);
        BigInteger z = BytesToBigInteger(hash);
        BigInteger k = Rfc6979GenerateK(privateKeyBytes32, hash);

        var pt = ScalarMultiply(k, (P256Gx, P256Gy))
            ?? throw new CryptographicException("Unexpected point at infinity during RFC 6979 signing.");
        BigInteger r = pt.X % P256N;
        if (r.IsZero)
        {
            throw new CryptographicException("Unexpected r == 0 during RFC 6979 signing.");
        }

        BigInteger s = Mod(ModInverse(k, P256N) * Mod(z + r * d, P256N), P256N);
        if (s.IsZero)
        {
            throw new CryptographicException("Unexpected s == 0 during RFC 6979 signing.");
        }

        byte[] sig = new byte[64];
        BigIntegerToBytes32(r).CopyTo(sig, 0);
        BigIntegerToBytes32(s).CopyTo(sig, 32);
        return sig;
    }

    /// <summary>
    /// Verifies a fixed 64-byte IEEE P1363 (<c>r || s</c>) ES256 signature against a NIST P-256 public key <c>(x, y)</c>.
    /// Explicitly checks <c>1 &lt;= r &lt; n</c>, <c>1 &lt;= s &lt; n</c>, and NIST P-256 on-curve validity before invoking <see cref="ECDsa"/>.
    /// </summary>
    /// <param name="publicKeyX">Exact 32-byte big-endian X coordinate.</param>
    /// <param name="publicKeyY">Exact 32-byte big-endian Y coordinate.</param>
    /// <param name="messageBytes">Signed message bytes.</param>
    /// <param name="signatureP1363">Exact 64-byte IEEE P1363 signature.</param>
    /// <returns><c>true</c> if the signature is valid; otherwise <c>false</c>.</returns>
    public static bool VerifyEs256P1363(
        ReadOnlySpan<byte> publicKeyX,
        ReadOnlySpan<byte> publicKeyY,
        ReadOnlySpan<byte> messageBytes,
        ReadOnlySpan<byte> signatureP1363)
    {
        if (signatureP1363.Length != 64 || !AreP1363ComponentsInRange(signatureP1363))
        {
            return false;
        }

        if (!IsOnP256Curve(publicKeyX, publicKeyY))
        {
            return false;
        }

        var ecParams = new ECParameters
        {
            Curve = ECCurve.NamedCurves.nistP256,
            Q = new ECPoint { X = publicKeyX.ToArray(), Y = publicKeyY.ToArray() },
        };

        using ECDsa ecdsa = ECDsa.Create(ecParams);
        return ecdsa.VerifyData(
            messageBytes,
            signatureP1363,
            HashAlgorithmName.SHA256,
            DSASignatureFormat.IeeeP1363FixedFieldConcatenation);
    }

    /// <summary>
    /// Checks that a 64-byte IEEE P1363 signature has both <c>r</c> and <c>s</c> strictly within <c>[1, n - 1]</c>.
    /// </summary>
    /// <param name="signatureP1363">64-byte <c>r || s</c> signature.</param>
    /// <returns><c>true</c> if both components are in range; otherwise <c>false</c>.</returns>
    public static bool AreP1363ComponentsInRange(ReadOnlySpan<byte> signatureP1363)
    {
        if (signatureP1363.Length != 64)
        {
            return false;
        }

        BigInteger r = BytesToBigInteger(signatureP1363[..32]);
        BigInteger s = BytesToBigInteger(signatureP1363[32..64]);
        return r >= BigInteger.One && r < P256N && s >= BigInteger.One && s < P256N;
    }

    /// <summary>
    /// Computes the exact 32-byte raw big-endian X-coordinate ECDH P-256 shared secret via
    /// <see cref="ECDiffieHellman.DeriveRawSecretAgreement"/> (NOT SHA-256-hashed <c>DeriveKeyMaterial</c>).
    /// Explicitly validates the peer public key on NIST P-256 before executing ECDH.
    /// </summary>
    /// <param name="privateKeyBytes32">Local 32-byte NIST P-256 private scalar.</param>
    /// <param name="peerPublicKeyX">Peer 32-byte X coordinate.</param>
    /// <param name="peerPublicKeyY">Peer 32-byte Y coordinate.</param>
    /// <returns>Exact 32-byte raw big-endian X-coordinate shared secret.</returns>
    public static byte[] ComputeEcdhP256SharedSecret(
        ReadOnlySpan<byte> privateKeyBytes32,
        ReadOnlySpan<byte> peerPublicKeyX,
        ReadOnlySpan<byte> peerPublicKeyY)
    {
        if (!IsOnP256Curve(peerPublicKeyX, peerPublicKeyY))
        {
            throw new PactOob1Exception(
                PactOob1ErrorCodes.KeyOffCurve,
                "Peer ECDH public key does not lie on NIST P-256 curve.");
        }

        if (privateKeyBytes32.Length != 32 || !IsValidP256PrivateScalar(privateKeyBytes32))
        {
            throw new CryptographicException("Local ECDH P-256 private scalar must be 32 bytes in [1, n-1].");
        }

        byte[] dCopy = privateKeyBytes32.ToArray();
        try
        {
            var localParams = new ECParameters
            {
                Curve = ECCurve.NamedCurves.nistP256,
                D = dCopy,
            };
            var peerParams = new ECParameters
            {
                Curve = ECCurve.NamedCurves.nistP256,
                Q = new ECPoint { X = peerPublicKeyX.ToArray(), Y = peerPublicKeyY.ToArray() },
            };

            using ECDiffieHellman localEcdh = ECDiffieHellman.Create(localParams);
            using ECDiffieHellman peerEcdh = ECDiffieHellman.Create(peerParams);
            byte[] secret = localEcdh.DeriveRawSecretAgreement(peerEcdh.PublicKey);
            if (secret.Length != 32)
            {
                throw new CryptographicException($"ECDH P-256 shared secret must be 32 bytes (got {secret.Length}).");
            }

            return secret;
        }
        finally
        {
            CryptographicOperations.ZeroMemory(dCopy);
        }
    }

    /// <summary>
    /// Derives the 32-byte AES-256-GCM content encryption key (CEK) via HKDF-SHA-256 (RFC 5869).
    /// </summary>
    /// <param name="sharedSecret32">32-byte raw ECDH P-256 shared secret.</param>
    /// <param name="info">Deterministic CBOR HKDF <c>info</c> bytes.</param>
    /// <returns>32-byte AES-256-GCM CEK.</returns>
    public static byte[] DeriveE2eCek(ReadOnlySpan<byte> sharedSecret32, ReadOnlySpan<byte> info)
    {
        byte[] output = new byte[32];
        HKDF.DeriveKey(
            HashAlgorithmName.SHA256,
            ikm: sharedSecret32,
            output: output,
            salt: E2eHkdfSalt,
            info: info);
        return output;
    }

    /// <summary>
    /// Wraps the canonical CBOR bytes of a <c>mode = 1</c> signed envelope inside a <c>mode = 2</c> E2E
    /// Sign-then-Encrypt (<c>ECDH-ES+A256GCM</c>) envelope.
    /// </summary>
    /// <param name="plaintextSignedEnvelopeBytes">Complete canonical CBOR bytes of a <c>mode = 1</c> signed envelope.</param>
    /// <param name="recipientKey">Validated pinned recipient JWK (<c>use="enc"</c>, <c>alg="ECDH-ES+A256GCM"</c>).</param>
    /// <param name="ephemeralPrivateKeyBytes32">Optional 32-byte ephemeral P-256 scalar for deterministic vector testing (random CSPRNG when omitted).</param>
    /// <param name="ivBytes12">Optional 12-byte AES-256-GCM nonce for deterministic vector testing (random CSPRNG when omitted).</param>
    /// <returns><see cref="PactOob1E2eEncryptResult"/> containing the outer envelope, canonical CBOR, <c>P1.*</c> ASCII string, and all cryptographic intermediates.</returns>
    public static PactOob1E2eEncryptResult EncryptE2e(
        ReadOnlySpan<byte> plaintextSignedEnvelopeBytes,
        PactOob1Jwk recipientKey,
        ReadOnlySpan<byte> ephemeralPrivateKeyBytes32 = default,
        ReadOnlySpan<byte> ivBytes12 = default)
    {
        ArgumentNullException.ThrowIfNull(recipientKey);
        if (plaintextSignedEnvelopeBytes.IsEmpty)
        {
            throw new PactOob1Exception(
                PactOob1ErrorCodes.MalformedEnvelope,
                "Plaintext signed envelope must be non-empty.");
        }

        var keyCheck = recipientKey.ValidateForEncryption();
        if (!keyCheck.Success)
        {
            throw new PactOob1Exception(keyCheck.ErrorCode!, keyCheck.Reason!);
        }

        byte[] iv;
        if (ivBytes12.IsEmpty)
        {
            iv = RandomNumberGenerator.GetBytes(12);
        }
        else
        {
            if (ivBytes12.Length != 12)
            {
                throw new ArgumentException("AES-256-GCM IV must be exact 12 bytes.", nameof(ivBytes12));
            }

            iv = ivBytes12.ToArray();
        }

        byte[] epkCompressed;
        byte[] sharedSecret;
        var recipientParams = new ECParameters
        {
            Curve = ECCurve.NamedCurves.nistP256,
            Q = new ECPoint { X = keyCheck.X!, Y = keyCheck.Y! },
        };

        using (ECDiffieHellman recipientEcdh = ECDiffieHellman.Create(recipientParams))
        {
            if (ephemeralPrivateKeyBytes32.IsEmpty)
            {
                using ECDiffieHellman ephemeralEcdh = ECDiffieHellman.Create(ECCurve.NamedCurves.nistP256);
                ECParameters epkPubParams = ephemeralEcdh.ExportParameters(includePrivateParameters: false);
                epkCompressed = CompressP256Point(epkPubParams.Q.X!, epkPubParams.Q.Y!);
                sharedSecret = ephemeralEcdh.DeriveRawSecretAgreement(recipientEcdh.PublicKey);
            }
            else
            {
                if (ephemeralPrivateKeyBytes32.Length != 32)
                {
                    throw new ArgumentException("Ephemeral private key must be exact 32 bytes.", nameof(ephemeralPrivateKeyBytes32));
                }

                if (!IsValidP256PrivateScalar(ephemeralPrivateKeyBytes32))
                {
                    throw new ArgumentOutOfRangeException(nameof(ephemeralPrivateKeyBytes32), "Ephemeral private scalar out of range [1, n-1].");
                }

                byte[] dCopy = ephemeralPrivateKeyBytes32.ToArray();
                try
                {
                    using ECDiffieHellman ephemeralEcdh = ECDiffieHellman.Create(new ECParameters
                    {
                        Curve = ECCurve.NamedCurves.nistP256,
                        D = dCopy,
                    });
                    ECParameters epkPubParams = ephemeralEcdh.ExportParameters(includePrivateParameters: false);
                    epkCompressed = CompressP256Point(epkPubParams.Q.X!, epkPubParams.Q.Y!);
                    sharedSecret = ephemeralEcdh.DeriveRawSecretAgreement(recipientEcdh.PublicKey);
                }
                finally
                {
                    CryptographicOperations.ZeroMemory(dCopy);
                }
            }
        }

        if (sharedSecret.Length != 32)
        {
            throw new CryptographicException($"ECDH P-256 shared secret must be 32 bytes (got {sharedSecret.Length}).");
        }

        byte[] info = BuildE2eHkdfInfo(recipientKey.Kid, epkCompressed);
        byte[] cek = DeriveE2eCek(sharedSecret, info);
        byte[] aad = BuildE2eAad(recipientKey.Kid, epkCompressed, iv);

        byte[] ciphertext = new byte[plaintextSignedEnvelopeBytes.Length];
        byte[] tag = new byte[16];
        using (var aes = new AesGcm(cek, tagSizeInBytes: 16))
        {
            aes.Encrypt(iv, plaintextSignedEnvelopeBytes, ciphertext, tag, aad);
        }

        var envelope = new PactOob1EncryptedEnvelope(
            Version: PactOob1Constants.Version,
            Mode: PactOob1Constants.ModeEncrypted,
            Enc: PactOob1Constants.AllowedEncryptionAlgorithm,
            Rkid: recipientKey.Kid,
            Epk: epkCompressed,
            Iv: iv,
            Ciphertext: ciphertext,
            Tag: tag);

        byte[] cborBytes = PactOob1Cbor.Encode(envelope.ToCborMap());
        string asciiP1 = PactOob1Framing.EncodeSingleAscii(cborBytes);

        var intermediates = new PactOob1E2eIntermediates(
            EpkCompressed: epkCompressed.ToArray(),
            SharedSecret: sharedSecret,
            Salt: _e2eHkdfSalt.ToArray(),
            Info: info,
            Aad: aad,
            Cek: cek,
            Iv: iv.ToArray(),
            Ciphertext: ciphertext.ToArray(),
            Tag: tag.ToArray());

        return new PactOob1E2eEncryptResult(envelope, cborBytes, asciiP1, intermediates);
    }

    /// <summary>
    /// Decrypts a decoded <c>mode = 2</c> outer CBOR map using the recipient's 32-byte NIST P-256 private scalar.
    /// Strictly validates <c>epk</c> on NIST P-256 BEFORE executing ECDH and enforces AES-256-GCM tag and outer AAD.
    /// </summary>
    /// <param name="outerMap">Decoded outer CBOR map (<c>mode = 2</c>).</param>
    /// <param name="recipientPrivateKeyBytes32">Recipient's 32-byte NIST P-256 private scalar.</param>
    /// <returns><see cref="PactOob1E2eDecryptResult"/> containing the inner plaintext bytes and intermediates on success, or a fail-closed error code.</returns>
    public static PactOob1E2eDecryptResult DecryptE2e(PactCborMap outerMap, ReadOnlySpan<byte> recipientPrivateKeyBytes32)
    {
        ArgumentNullException.ThrowIfNull(outerMap);

        if (!outerMap.TryGetValue(4, out PactCborValue? rkidVal)
            || rkidVal is not PactCborTextString rkidStr
            || string.IsNullOrEmpty(rkidStr.Value)
            || System.Text.Encoding.UTF8.GetByteCount(rkidStr.Value) > 64)
        {
            return new PactOob1E2eDecryptResult(
                false,
                PactOob1ErrorCodes.MalformedEnvelope,
                "Invalid rkid in E2E envelope.",
                null,
                null);
        }

        if (!outerMap.TryGetValue(5, out PactCborValue? epkVal)
            || epkVal is not PactCborByteString epkBstr
            || epkBstr.Memory.Length != 33)
        {
            return new PactOob1E2eDecryptResult(
                false,
                PactOob1ErrorCodes.KeyOffCurve,
                "epk must be a 33-byte compressed SEC1 P-256 point.",
                null,
                null);
        }

        P256PublicKeyPoint epkDecompressed;
        try
        {
            epkDecompressed = DecompressP256Point(epkBstr.Memory.Span);
        }
        catch (PactOob1Exception ex)
        {
            return new PactOob1E2eDecryptResult(
                false,
                PactOob1ErrorCodes.KeyOffCurve,
                $"Invalid ephemeral public key (epk): {ex.Message}",
                null,
                null);
        }

        if (!outerMap.TryGetValue(6, out PactCborValue? ivVal)
            || ivVal is not PactCborByteString ivBstr
            || ivBstr.Memory.Length != 12)
        {
            return new PactOob1E2eDecryptResult(
                false,
                PactOob1ErrorCodes.MalformedEnvelope,
                "iv must be exact 12 bytes.",
                null,
                null);
        }

        if (!outerMap.TryGetValue(7, out PactCborValue? ctVal)
            || ctVal is not PactCborByteString ctBstr
            || ctBstr.Memory.Length == 0)
        {
            return new PactOob1E2eDecryptResult(
                false,
                PactOob1ErrorCodes.MalformedEnvelope,
                "ct must be a non-empty byte string.",
                null,
                null);
        }

        if (!outerMap.TryGetValue(8, out PactCborValue? tagVal)
            || tagVal is not PactCborByteString tagBstr
            || tagBstr.Memory.Length != 16)
        {
            return new PactOob1E2eDecryptResult(
                false,
                PactOob1ErrorCodes.MalformedEnvelope,
                "tag must be exact 16 bytes.",
                null,
                null);
        }

        if (recipientPrivateKeyBytes32.Length != 32 || !IsValidP256PrivateScalar(recipientPrivateKeyBytes32))
        {
            return new PactOob1E2eDecryptResult(
                false,
                PactOob1ErrorCodes.E2eDecryptFailed,
                "Recipient private key must be a valid 32-byte NIST P-256 scalar in [1, n-1].",
                null,
                null);
        }

        try
        {
            byte[] epkBytes = epkBstr.ToArray();
            byte[] ivBytes = ivBstr.ToArray();
            byte[] ctBytes = ctBstr.ToArray();
            byte[] tagBytes = tagBstr.ToArray();

            byte[] sharedSecret = ComputeEcdhP256SharedSecret(recipientPrivateKeyBytes32, epkDecompressed.X, epkDecompressed.Y);
            byte[] info = BuildE2eHkdfInfo(rkidStr.Value, epkBytes);
            byte[] cek = DeriveE2eCek(sharedSecret, info);
            byte[] aad = BuildE2eAad(rkidStr.Value, epkBytes, ivBytes);

            byte[] plaintext = new byte[ctBytes.Length];
            using (var aes = new AesGcm(cek, tagSizeInBytes: 16))
            {
                aes.Decrypt(ivBytes, ctBytes, tagBytes, plaintext, aad);
            }

            var intermediates = new PactOob1E2eIntermediates(
                EpkCompressed: epkBytes,
                SharedSecret: sharedSecret,
                Salt: _e2eHkdfSalt.ToArray(),
                Info: info,
                Aad: aad,
                Cek: cek,
                Iv: ivBytes,
                Ciphertext: ctBytes,
                Tag: tagBytes);

            return new PactOob1E2eDecryptResult(true, null, null, plaintext, intermediates);
        }
        catch (CryptographicException ex)
        {
            return new PactOob1E2eDecryptResult(
                false,
                PactOob1ErrorCodes.E2eDecryptFailed,
                $"AES-256-GCM decryption failed: {ex.Message}",
                null,
                null);
        }
    }

    /// <summary>
    /// Computes CRC-16/CCITT-FALSE (polynomial <c>0x1021</c>, init <c>0xFFFF</c>, unreflected, xorout <c>0x0000</c>).
    /// Standard check value: <c>Crc16CcittFalse("123456789"u8) == 0x29B1</c>.
    /// </summary>
    /// <param name="bytes">Input bytes.</param>
    /// <returns>16-bit unsigned CRC checksum.</returns>
    public static ushort Crc16CcittFalse(ReadOnlySpan<byte> bytes)
    {
        int crc = 0xffff;
        for (int i = 0; i < bytes.Length; i++)
        {
            crc ^= bytes[i] << 8;
            for (int bit = 0; bit < 8; bit++)
            {
                if ((crc & 0x8000) != 0)
                {
                    crc = ((crc << 1) ^ 0x1021) & 0xffff;
                }
                else
                {
                    crc = (crc << 1) & 0xffff;
                }
            }
        }

        return (ushort)crc;
    }

    private static BigInteger Mod(BigInteger a, BigInteger modulus)
    {
        BigInteger r = a % modulus;
        return r.Sign >= 0 ? r : r + modulus;
    }

    private static BigInteger ModInverse(BigInteger a, BigInteger modulus)
    {
        BigInteger t = BigInteger.Zero;
        BigInteger newT = BigInteger.One;
        BigInteger r = modulus;
        BigInteger newR = Mod(a, modulus);

        while (!newR.IsZero)
        {
            BigInteger q = r / newR;
            (t, newT) = (newT, t - q * newT);
            (r, newR) = (newR, r - q * newR);
        }

        if (r != BigInteger.One)
        {
            throw new ArithmeticException("Modular inverse does not exist.");
        }

        return t.Sign < 0 ? t + modulus : t;
    }

    private static (BigInteger X, BigInteger Y)? PointAdd(
        (BigInteger X, BigInteger Y)? p1,
        (BigInteger X, BigInteger Y)? p2)
    {
        if (p1 is null)
        {
            return p2;
        }

        if (p2 is null)
        {
            return p1;
        }

        var (x1, y1) = p1.Value;
        var (x2, y2) = p2.Value;

        if (x1 == x2)
        {
            if (Mod(y1 + y2, P256P).IsZero)
            {
                return null;
            }

            BigInteger lamDouble = Mod((3 * x1 * x1 + P256A) * ModInverse(2 * y1, P256P), P256P);
            BigInteger x3Double = Mod(lamDouble * lamDouble - 2 * x1, P256P);
            BigInteger y3Double = Mod(lamDouble * (x1 - x3Double) - y1, P256P);
            return (x3Double, y3Double);
        }

        BigInteger lam = Mod((y2 - y1) * ModInverse(x2 - x1, P256P), P256P);
        BigInteger x3 = Mod(lam * lam - x1 - x2, P256P);
        BigInteger y3 = Mod(lam * (x1 - x3) - y1, P256P);
        return (x3, y3);
    }

    private static (BigInteger X, BigInteger Y)? ScalarMultiply(BigInteger k, (BigInteger X, BigInteger Y) point)
    {
        if (k < BigInteger.One || k >= P256N)
        {
            throw new ArgumentOutOfRangeException(nameof(k), "P-256 scalar out of range [1, n-1].");
        }

        (BigInteger X, BigInteger Y)? result = null;
        (BigInteger X, BigInteger Y)? addend = point;
        BigInteger rem = k;
        while (rem.Sign > 0)
        {
            if (!rem.IsEven)
            {
                result = PointAdd(result, addend);
            }

            addend = PointAdd(addend, addend);
            rem >>= 1;
        }

        return result;
    }

    private static BigInteger Rfc6979GenerateK(ReadOnlySpan<byte> privKeyBytes32, ReadOnlySpan<byte> hashBytes32)
    {
        static byte[] HmacConcat(byte[] key, params byte[][] parts)
        {
            using var hmac = new HMACSHA256(key);
            int total = 0;
            foreach (byte[] p in parts)
            {
                total += p.Length;
            }

            byte[] buf = new byte[total];
            int offset = 0;
            foreach (byte[] p in parts)
            {
                p.CopyTo(buf, offset);
                offset += p.Length;
            }

            return hmac.ComputeHash(buf);
        }

        byte[] priv = privKeyBytes32.ToArray();
        BigInteger h1Int = BytesToBigInteger(hashBytes32) % P256N;
        byte[] h1Octets = BigIntegerToBytes32(h1Int);

        byte[] v = new byte[32];
        Array.Fill(v, (byte)0x01);
        byte[] k = new byte[32];

        k = HmacConcat(k, v, [0x00], priv, h1Octets);
        v = HmacConcat(k, v);
        k = HmacConcat(k, v, [0x01], priv, h1Octets);
        v = HmacConcat(k, v);

        for (int attempt = 0; attempt < 1000; attempt++)
        {
            v = HmacConcat(k, v);
            BigInteger candidate = BytesToBigInteger(v);
            if (candidate >= BigInteger.One && candidate < P256N)
            {
                return candidate;
            }

            k = HmacConcat(k, v, [0x00]);
            v = HmacConcat(k, v);
        }

        throw new CryptographicException("RFC 6979 failed to derive a valid k.");
    }
}
