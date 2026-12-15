using System.Buffers.Binary;
using System.Numerics;
using System.Text;

namespace Pact.Oob1;

/// <summary>
/// Discriminated CBOR item kind supported by PACT-OOB-1 deterministic CBOR (RFC 8949 §4.2).
/// </summary>
public enum PactCborKind
{
    /// <summary>Major type 0: unsigned 64-bit integer.</summary>
    UnsignedInt = 0,

    /// <summary>Major type 1: negative integer (<c>-1 - n</c>).</summary>
    NegativeInt = 1,

    /// <summary>Major type 2: definite-length byte string.</summary>
    ByteString = 2,

    /// <summary>Major type 3: definite-length UTF-8 text string.</summary>
    TextString = 3,

    /// <summary>Major type 4: definite-length array.</summary>
    Array = 4,

    /// <summary>Major type 5: definite-length map with byte-wise lexicographically sorted keys.</summary>
    Map = 5,

    /// <summary>Major type 7 simple value: boolean (<c>0xf4</c> / <c>0xf5</c>).</summary>
    Boolean = 6,

    /// <summary>Major type 7 simple value: null (<c>0xf6</c>).</summary>
    Null = 7,
}

/// <summary>
/// Immutable representation of a deterministic PACT-OOB-1 CBOR data item (zero floats, zero semantic tags, zero indefinite items).
/// </summary>
public abstract record PactCborValue
{
    /// <summary>Gets the CBOR item kind.</summary>
    public abstract PactCborKind Kind { get; }

    /// <summary>Creates an unsigned integer CBOR item (major type 0).</summary>
    /// <param name="value">Unsigned integer value.</param>
    /// <returns>A <see cref="PactCborUnsignedInt"/> instance.</returns>
    public static PactCborUnsignedInt FromUInt64(ulong value) => new(value);

    /// <summary>Creates an integer CBOR item from a signed 64-bit integer (major type 0 if non-negative, major type 1 if negative).</summary>
    /// <param name="value">Signed integer value.</param>
    /// <returns>A <see cref="PactCborUnsignedInt"/> or <see cref="PactCborNegativeInt"/> instance.</returns>
    public static PactCborValue FromInt64(long value)
    {
        if (value >= 0)
        {
            return new PactCborUnsignedInt((ulong)value);
        }

        // For value < 0, CBOR argument n = -1 - value. Avoid signed overflow at long.MinValue.
        ulong magnitude = (ulong)(-(value + 1));
        return new PactCborNegativeInt(magnitude);
    }

    /// <summary>Creates a byte string CBOR item (major type 2).</summary>
    /// <param name="bytes">Raw bytes (copied).</param>
    /// <returns>A <see cref="PactCborByteString"/> instance.</returns>
    public static PactCborByteString FromBytes(ReadOnlySpan<byte> bytes) => new(bytes.ToArray());

    /// <summary>Creates a UTF-8 text string CBOR item (major type 3).</summary>
    /// <param name="text">UTF-8 string.</param>
    /// <returns>A <see cref="PactCborTextString"/> instance.</returns>
    public static PactCborTextString FromString(string text)
    {
        ArgumentNullException.ThrowIfNull(text);
        return new PactCborTextString(text);
    }

    /// <summary>Creates a boolean CBOR item (major type 7).</summary>
    /// <param name="value">Boolean value.</param>
    /// <returns>A <see cref="PactCborBoolean"/> instance.</returns>
    public static PactCborBoolean FromBoolean(bool value) => value ? PactCborBoolean.True : PactCborBoolean.False;

    /// <summary>Gets the canonical CBOR null item (<c>0xf6</c>).</summary>
    public static PactCborNull Null => PactCborNull.Instance;

    /// <summary>Creates a CBOR array item (major type 4).</summary>
    /// <param name="items">Array elements.</param>
    /// <returns>A <see cref="PactCborArray"/> instance.</returns>
    public static PactCborArray FromArray(params PactCborValue[] items)
    {
        ArgumentNullException.ThrowIfNull(items);
        return new PactCborArray(items);
    }

    /// <summary>Creates a CBOR map item (major type 5) from key/value pairs.</summary>
    /// <param name="entries">Map entries (sorted canonically during encoding).</param>
    /// <returns>A <see cref="PactCborMap"/> instance.</returns>
    public static PactCborMap FromMap(params (PactCborValue Key, PactCborValue Value)[] entries)
    {
        ArgumentNullException.ThrowIfNull(entries);
        return new PactCborMap(entries.Select(static e => new KeyValuePair<PactCborValue, PactCborValue>(e.Key, e.Value)).ToArray());
    }
}

/// <summary>CBOR major type 0 unsigned integer.</summary>
/// <param name="Value">Unsigned 64-bit integer value.</param>
public sealed record PactCborUnsignedInt(ulong Value) : PactCborValue
{
    /// <inheritdoc />
    public override PactCborKind Kind => PactCborKind.UnsignedInt;
}

/// <summary>CBOR major type 1 negative integer representing <c>-1 - Argument</c>.</summary>
/// <param name="Argument">Non-negative CBOR integer argument <c>n</c> such that the integer value is <c>-1 - n</c>.</param>
public sealed record PactCborNegativeInt(ulong Argument) : PactCborValue
{
    /// <inheritdoc />
    public override PactCborKind Kind => PactCborKind.NegativeInt;

    /// <summary>Gets the exact mathematical value as a <see cref="BigInteger"/> (<c>-1 - Argument</c>).</summary>
    public BigInteger ExactValue => -BigInteger.One - new BigInteger(Argument);
}

/// <summary>CBOR major type 2 definite-length byte string.</summary>
public sealed record PactCborByteString : PactCborValue
{
    private readonly byte[] _bytes;

    /// <summary>Creates a byte string CBOR item.</summary>
    /// <param name="bytes">Byte array (defensively copied).</param>
    public PactCborByteString(byte[] bytes)
    {
        ArgumentNullException.ThrowIfNull(bytes);
        _bytes = bytes.ToArray();
    }

    /// <inheritdoc />
    public override PactCborKind Kind => PactCborKind.ByteString;

    /// <summary>Gets a read-only view of the underlying bytes.</summary>
    public ReadOnlyMemory<byte> Memory => _bytes;

    /// <summary>Returns a defensive copy of the underlying bytes.</summary>
    public byte[] ToArray() => _bytes.ToArray();

    /// <inheritdoc />
    public bool Equals(PactCborByteString? other) =>
        other is not null && _bytes.AsSpan().SequenceEqual(other._bytes);

    /// <inheritdoc />
    public override int GetHashCode()
    {
        var hc = new HashCode();
        hc.AddBytes(_bytes);
        return hc.ToHashCode();
    }
}

/// <summary>CBOR major type 3 definite-length UTF-8 text string.</summary>
/// <param name="Value">UTF-8 string value.</param>
public sealed record PactCborTextString(string Value) : PactCborValue
{
    /// <inheritdoc />
    public override PactCborKind Kind => PactCborKind.TextString;
}

/// <summary>CBOR major type 4 definite-length array.</summary>
public sealed record PactCborArray : PactCborValue
{
    private readonly PactCborValue[] _items;

    /// <summary>Creates a CBOR array item.</summary>
    /// <param name="items">Elements of the array.</param>
    public PactCborArray(IReadOnlyList<PactCborValue> items)
    {
        ArgumentNullException.ThrowIfNull(items);
        _items = items.ToArray();
    }

    /// <inheritdoc />
    public override PactCborKind Kind => PactCborKind.Array;

    /// <summary>Gets the array elements.</summary>
    public IReadOnlyList<PactCborValue> Items => _items;

    /// <inheritdoc />
    public bool Equals(PactCborArray? other) =>
        other is not null && _items.SequenceEqual(other._items);

    /// <inheritdoc />
    public override int GetHashCode()
    {
        var hc = new HashCode();
        foreach (PactCborValue item in _items)
        {
            hc.Add(item);
        }

        return hc.ToHashCode();
    }
}

/// <summary>CBOR major type 5 definite-length map.</summary>
public sealed record PactCborMap : PactCborValue
{
    private readonly KeyValuePair<PactCborValue, PactCborValue>[] _entries;

    /// <summary>Creates a CBOR map item.</summary>
    /// <param name="entries">Map entries.</param>
    public PactCborMap(IReadOnlyList<KeyValuePair<PactCborValue, PactCborValue>> entries)
    {
        ArgumentNullException.ThrowIfNull(entries);
        _entries = entries.ToArray();
    }

    /// <inheritdoc />
    public override PactCborKind Kind => PactCborKind.Map;

    /// <summary>Gets the map entries.</summary>
    public IReadOnlyList<KeyValuePair<PactCborValue, PactCborValue>> Entries => _entries;

    /// <summary>Gets the number of entries in this map.</summary>
    public int Count => _entries.Length;

    /// <summary>Attempts to retrieve the value associated with an unsigned integer key.</summary>
    /// <param name="key">Unsigned integer key.</param>
    /// <param name="value">Found value, if any.</param>
    /// <returns><c>true</c> if the key exists; otherwise <c>false</c>.</returns>
    public bool TryGetValue(ulong key, out PactCborValue? value)
    {
        foreach (var entry in _entries)
        {
            if (entry.Key is PactCborUnsignedInt u && u.Value == key)
            {
                value = entry.Value;
                return true;
            }
        }

        value = null;
        return false;
    }

    /// <summary>Attempts to retrieve the value associated with a UTF-8 text string key.</summary>
    /// <param name="key">Text string key.</param>
    /// <param name="value">Found value, if any.</param>
    /// <returns><c>true</c> if the key exists; otherwise <c>false</c>.</returns>
    public bool TryGetValue(string key, out PactCborValue? value)
    {
        foreach (var entry in _entries)
        {
            if (entry.Key is PactCborTextString t && string.Equals(t.Value, key, StringComparison.Ordinal))
            {
                value = entry.Value;
                return true;
            }
        }

        value = null;
        return false;
    }

    /// <summary>Checks whether all keys are unsigned integers covering all <paramref name="requiredKeys"/> and only keys in <paramref name="requiredKeys"/> or <paramref name="optionalKeys"/>.</summary>
    /// <param name="requiredKeys">Required integer keys.</param>
    /// <param name="optionalKeys">Optional integer keys.</param>
    /// <returns><c>true</c> if the map satisfies the exact key schema; otherwise <c>false</c>.</returns>
    public bool HasExactUnsignedIntKeys(ReadOnlySpan<ulong> requiredKeys, ReadOnlySpan<ulong> optionalKeys = default)
    {
        foreach (ulong req in requiredKeys)
        {
            if (!TryGetValue(req, out _))
            {
                return false;
            }
        }

        foreach (var entry in _entries)
        {
            if (entry.Key is not PactCborUnsignedInt u)
            {
                return false;
            }

            if (!requiredKeys.Contains(u.Value) && !optionalKeys.Contains(u.Value))
            {
                return false;
            }
        }

        return true;
    }

    /// <inheritdoc />
    public bool Equals(PactCborMap? other) =>
        other is not null && _entries.SequenceEqual(other._entries);

    /// <inheritdoc />
    public override int GetHashCode()
    {
        var hc = new HashCode();
        foreach (var entry in _entries)
        {
            hc.Add(entry.Key);
            hc.Add(entry.Value);
        }

        return hc.ToHashCode();
    }
}

/// <summary>CBOR major type 7 boolean simple value (<c>0xf4</c> or <c>0xf5</c>).</summary>
/// <param name="Value">Boolean value.</param>
public sealed record PactCborBoolean(bool Value) : PactCborValue
{
    /// <summary>Singleton <c>true</c> CBOR value.</summary>
    public static readonly PactCborBoolean True = new(true);

    /// <summary>Singleton <c>false</c> CBOR value.</summary>
    public static readonly PactCborBoolean False = new(false);

    /// <inheritdoc />
    public override PactCborKind Kind => PactCborKind.Boolean;
}

/// <summary>CBOR major type 7 null simple value (<c>0xf6</c>).</summary>
public sealed record PactCborNull : PactCborValue
{
    /// <summary>Singleton <c>null</c> CBOR value.</summary>
    public static readonly PactCborNull Instance = new();

    private PactCborNull()
    {
    }

    /// <inheritdoc />
    public override PactCborKind Kind => PactCborKind.Null;
}

/// <summary>
/// RFC 8949 Section 4.2 Deterministic CBOR encoder and strict fail-closed canonical decoder for PACT-OOB-1.
/// Rejects non-shortest integer encodings, unsorted or duplicate map keys, indefinite-length containers,
/// floating-point numbers, semantic tags (major type 6), invalid UTF-8, excessive nesting, and trailing bytes
/// with <see cref="PactOob1CborException"/> (<c>oob.non_canonical_cbor</c>).
/// </summary>
public static class PactOob1Cbor
{
    private static readonly UTF8Encoding StrictUtf8 = new(encoderShouldEmitUTF8Identifier: false, throwOnInvalidBytes: true);

    /// <summary>
    /// Compares two encoded CBOR byte spans in unsigned byte-wise lexicographic order (RFC 8949 §4.2.1).
    /// </summary>
    /// <param name="left">Left byte span.</param>
    /// <param name="right">Right byte span.</param>
    /// <returns>Negative if <paramref name="left"/> &lt; <paramref name="right"/>, 0 if equal, positive otherwise.</returns>
    public static int CompareBytes(ReadOnlySpan<byte> left, ReadOnlySpan<byte> right) => left.SequenceCompareTo(right);

    /// <summary>
    /// Encodes a <see cref="PactCborValue"/> using RFC 8949 §4.2 deterministic CBOR.
    /// Map keys are automatically sorted in ascending unsigned byte-wise lexicographic order,
    /// and duplicate keys throw <see cref="PactOob1CborException"/>.
    /// </summary>
    /// <param name="value">CBOR value to encode.</param>
    /// <param name="maxDepth">Maximum allowed container nesting depth (default 32).</param>
    /// <returns>Canonical deterministic CBOR bytes.</returns>
    public static byte[] Encode(PactCborValue value, int maxDepth = PactOob1Constants.DefaultMaxCborDepth)
    {
        ArgumentNullException.ThrowIfNull(value);
        using var ms = new MemoryStream(256);
        WriteValue(ms, value, depth: 0, maxDepth);
        return ms.ToArray();
    }

    /// <summary>
    /// Strictly decodes RFC 8949 §4.2 deterministic CBOR bytes.
    /// Fails closed with <see cref="PactOob1CborException"/> (<c>oob.non_canonical_cbor</c>) on any canonicality violation.
    /// </summary>
    /// <param name="bytes">Raw CBOR bytes.</param>
    /// <param name="maxDepth">Maximum allowed container nesting depth (default 32).</param>
    /// <returns>The decoded <see cref="PactCborValue"/>.</returns>
    public static PactCborValue Decode(ReadOnlySpan<byte> bytes, int maxDepth = PactOob1Constants.DefaultMaxCborDepth)
    {
        if (bytes.IsEmpty)
        {
            throw new PactOob1CborException("CBOR input must be non-empty.");
        }

        int offset = 0;
        PactCborValue root = ReadItem(bytes, ref offset, depth: 0, maxDepth);
        if (offset != bytes.Length)
        {
            throw new PactOob1CborException(
                $"Trailing bytes after CBOR root item ({bytes.Length - offset} extra byte(s)).");
        }

        return root;
    }

    private static void WriteHead(Stream output, int major, ulong argument)
    {
        byte majorBits = (byte)(major << 5);
        if (argument <= 23)
        {
            output.WriteByte((byte)(majorBits | (byte)argument));
            return;
        }

        if (argument <= 0xff)
        {
            output.WriteByte((byte)(majorBits | 24));
            output.WriteByte((byte)argument);
            return;
        }

        if (argument <= 0xffff)
        {
            Span<byte> buf = stackalloc byte[3];
            buf[0] = (byte)(majorBits | 25);
            BinaryPrimitives.WriteUInt16BigEndian(buf[1..], (ushort)argument);
            output.Write(buf);
            return;
        }

        if (argument <= 0xffffffff)
        {
            Span<byte> buf = stackalloc byte[5];
            buf[0] = (byte)(majorBits | 26);
            BinaryPrimitives.WriteUInt32BigEndian(buf[1..], (uint)argument);
            output.Write(buf);
            return;
        }

        Span<byte> buf9 = stackalloc byte[9];
        buf9[0] = (byte)(majorBits | 27);
        BinaryPrimitives.WriteUInt64BigEndian(buf9[1..], argument);
        output.Write(buf9);
    }

    private static void WriteValue(Stream output, PactCborValue value, int depth, int maxDepth)
    {
        if (depth > maxDepth)
        {
            throw new PactOob1CborException("Maximum CBOR nesting depth exceeded.");
        }

        switch (value)
        {
            case PactCborUnsignedInt u:
                WriteHead(output, 0, u.Value);
                break;

            case PactCborNegativeInt n:
                WriteHead(output, 1, n.Argument);
                break;

            case PactCborByteString b:
            {
                ReadOnlySpan<byte> span = b.Memory.Span;
                WriteHead(output, 2, (ulong)span.Length);
                output.Write(span);
                break;
            }

            case PactCborTextString t:
            {
                byte[] utf8;
                try
                {
                    utf8 = StrictUtf8.GetBytes(t.Value);
                }
                catch (EncoderFallbackException ex)
                {
                    throw new PactOob1CborException("Invalid UTF-16 surrogate in CBOR text string.", innerException: ex);
                }

                WriteHead(output, 3, (ulong)utf8.Length);
                output.Write(utf8);
                break;
            }

            case PactCborArray arr:
            {
                WriteHead(output, 4, (ulong)arr.Items.Count);
                foreach (PactCborValue item in arr.Items)
                {
                    WriteValue(output, item, depth + 1, maxDepth);
                }

                break;
            }

            case PactCborMap map:
            {
                var encodedEntries = new (byte[] KeyBytes, byte[] ValueBytes)[map.Entries.Count];
                for (int i = 0; i < map.Entries.Count; i++)
                {
                    using var kms = new MemoryStream(32);
                    WriteValue(kms, map.Entries[i].Key, depth + 1, maxDepth);
                    using var vms = new MemoryStream(64);
                    WriteValue(vms, map.Entries[i].Value, depth + 1, maxDepth);
                    encodedEntries[i] = (kms.ToArray(), vms.ToArray());
                }

                Array.Sort(encodedEntries, static (a, b) => CompareBytes(a.KeyBytes, b.KeyBytes));
                for (int i = 1; i < encodedEntries.Length; i++)
                {
                    if (CompareBytes(encodedEntries[i - 1].KeyBytes, encodedEntries[i].KeyBytes) == 0)
                    {
                        throw new PactOob1CborException("Duplicate map key detected during deterministic CBOR encoding.");
                    }
                }

                WriteHead(output, 5, (ulong)encodedEntries.Length);
                foreach (var (keyBytes, valueBytes) in encodedEntries)
                {
                    output.Write(keyBytes);
                    output.Write(valueBytes);
                }

                break;
            }

            case PactCborBoolean b:
                output.WriteByte(b.Value ? (byte)0xf5 : (byte)0xf4);
                break;

            case PactCborNull:
                output.WriteByte(0xf6);
                break;

            default:
                throw new PactOob1CborException($"Unsupported CBOR value type: {value.GetType().Name}.");
        }
    }

    private static void EnsureAvailable(ReadOnlySpan<byte> bytes, int offset, int needed)
    {
        if (needed < 0 || bytes.Length - offset < needed)
        {
            throw new PactOob1CborException("Unexpected end of CBOR input.");
        }
    }

    private static ulong ReadCanonicalArgument(ReadOnlySpan<byte> bytes, ref int offset, int ai)
    {
        if (ai < 24)
        {
            return (ulong)ai;
        }

        if (ai == 24)
        {
            EnsureAvailable(bytes, offset, 1);
            byte val = bytes[offset++];
            if (val < 24)
            {
                throw new PactOob1CborException($"Non-shortest 1-byte integer encoding: {val}.");
            }

            return val;
        }

        if (ai == 25)
        {
            EnsureAvailable(bytes, offset, 2);
            ushort val = BinaryPrimitives.ReadUInt16BigEndian(bytes.Slice(offset, 2));
            offset += 2;
            if (val <= 0xff)
            {
                throw new PactOob1CborException($"Non-shortest 2-byte integer encoding: {val}.");
            }

            return val;
        }

        if (ai == 26)
        {
            EnsureAvailable(bytes, offset, 4);
            uint val = BinaryPrimitives.ReadUInt32BigEndian(bytes.Slice(offset, 4));
            offset += 4;
            if (val <= 0xffff)
            {
                throw new PactOob1CborException($"Non-shortest 4-byte integer encoding: {val}.");
            }

            return val;
        }

        if (ai == 27)
        {
            EnsureAvailable(bytes, offset, 8);
            ulong val = BinaryPrimitives.ReadUInt64BigEndian(bytes.Slice(offset, 8));
            offset += 8;
            if (val <= 0xffffffff)
            {
                throw new PactOob1CborException($"Non-shortest 8-byte integer encoding: {val}.");
            }

            return val;
        }

        if (ai == 31)
        {
            throw new PactOob1CborException("Indefinite-length CBOR items are forbidden.");
        }

        throw new PactOob1CborException($"Reserved CBOR additional info: {ai}.");
    }

    private static PactCborValue ReadItem(ReadOnlySpan<byte> bytes, ref int offset, int depth, int maxDepth)
    {
        if (depth > maxDepth)
        {
            throw new PactOob1CborException("Maximum CBOR nesting depth exceeded.");
        }

        EnsureAvailable(bytes, offset, 1);
        byte initial = bytes[offset++];
        int major = initial >> 5;
        int ai = initial & 0x1f;

        switch (major)
        {
            case 0:
            {
                ulong val = ReadCanonicalArgument(bytes, ref offset, ai);
                return new PactCborUnsignedInt(val);
            }

            case 1:
            {
                ulong val = ReadCanonicalArgument(bytes, ref offset, ai);
                return new PactCborNegativeInt(val);
            }

            case 2:
            {
                ulong lenU64 = ReadCanonicalArgument(bytes, ref offset, ai);
                if (lenU64 > (ulong)(bytes.Length - offset))
                {
                    throw new PactOob1CborException("Byte string length exceeds remaining input.");
                }

                int len = (int)lenU64;
                byte[] slice = bytes.Slice(offset, len).ToArray();
                offset += len;
                return new PactCborByteString(slice);
            }

            case 3:
            {
                ulong lenU64 = ReadCanonicalArgument(bytes, ref offset, ai);
                if (lenU64 > (ulong)(bytes.Length - offset))
                {
                    throw new PactOob1CborException("Text string length exceeds remaining input.");
                }

                int len = (int)lenU64;
                ReadOnlySpan<byte> slice = bytes.Slice(offset, len);
                offset += len;
                try
                {
                    string text = StrictUtf8.GetString(slice);
                    return new PactCborTextString(text);
                }
                catch (DecoderFallbackException ex)
                {
                    throw new PactOob1CborException("Invalid UTF-8 in CBOR text string.", innerException: ex);
                }
            }

            case 4:
            {
                ulong lenU64 = ReadCanonicalArgument(bytes, ref offset, ai);
                if (lenU64 > (ulong)(bytes.Length - offset))
                {
                    throw new PactOob1CborException("Array length exceeds remaining input.");
                }

                int len = (int)lenU64;
                var items = new PactCborValue[len];
                for (int i = 0; i < len; i++)
                {
                    items[i] = ReadItem(bytes, ref offset, depth + 1, maxDepth);
                }

                return new PactCborArray(items);
            }

            case 5:
            {
                ulong lenU64 = ReadCanonicalArgument(bytes, ref offset, ai);
                if (lenU64 > (ulong)(bytes.Length - offset))
                {
                    throw new PactOob1CborException("Map length exceeds remaining input.");
                }

                int len = (int)lenU64;
                var entries = new KeyValuePair<PactCborValue, PactCborValue>[len];
                int prevKeyStart = -1;
                int prevKeyLen = 0;

                for (int i = 0; i < len; i++)
                {
                    int keyStart = offset;
                    PactCborValue key = ReadItem(bytes, ref offset, depth + 1, maxDepth);
                    int keyLen = offset - keyStart;

                    if (prevKeyStart >= 0)
                    {
                        ReadOnlySpan<byte> prevKeyBytes = bytes.Slice(prevKeyStart, prevKeyLen);
                        ReadOnlySpan<byte> currKeyBytes = bytes.Slice(keyStart, keyLen);
                        int cmp = CompareBytes(prevKeyBytes, currKeyBytes);
                        if (cmp == 0)
                        {
                            throw new PactOob1CborException("Duplicate map key in CBOR map.");
                        }

                        if (cmp > 0)
                        {
                            throw new PactOob1CborException(
                                "CBOR map keys are not in RFC 8949 §4.2.1 byte-wise lexicographic order.");
                        }
                    }

                    prevKeyStart = keyStart;
                    prevKeyLen = keyLen;
                    PactCborValue val = ReadItem(bytes, ref offset, depth + 1, maxDepth);
                    entries[i] = new KeyValuePair<PactCborValue, PactCborValue>(key, val);
                }

                return new PactCborMap(entries);
            }

            case 6:
                throw new PactOob1CborException("CBOR semantic tags are forbidden in PACT-OOB-1 core envelopes.");

            case 7:
                return ai switch
                {
                    20 => PactCborBoolean.False,
                    21 => PactCborBoolean.True,
                    22 => PactCborNull.Instance,
                    25 or 26 or 27 => throw new PactOob1CborException(
                        "Floating-point values are forbidden in PACT-OOB-1 CBOR."),
                    24 => throw new PactOob1CborException(
                        "Non-canonical or unsupported 1-byte simple value in CBOR."),
                    31 => throw new PactOob1CborException(
                        "Unexpected indefinite-length break code (0xff)."),
                    _ => throw new PactOob1CborException($"Unsupported CBOR simple value: {ai}."),
                };

            default:
                throw new PactOob1CborException($"Invalid CBOR major type: {major}.");
        }
    }
}
