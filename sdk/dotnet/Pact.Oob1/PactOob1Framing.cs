using System.Buffers.Binary;
using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace Pact.Oob1;

/// <summary>
/// Parsed single multi-segment ASCII frame (<c>P1F.&lt;frame_id&gt;.&lt;seq&gt;/&lt;total&gt;.&lt;crc16_hex&gt;.&lt;chunk&gt;</c>).
/// </summary>
/// <param name="FrameId">Exact 6-character canonical Base64Url frame identifier.</param>
/// <param name="FrameIdBytes">Exact 4-byte frame identifier.</param>
/// <param name="Seq">1-based segment sequence number (<c>1 &lt;= Seq &lt;= Total &lt;= 16</c>).</param>
/// <param name="Total">Total segment count (<c>1..16</c>).</param>
/// <param name="CrcHex">4-character lowercase hexadecimal CRC-16/CCITT-FALSE checksum.</param>
/// <param name="Chunk">Non-empty Base64Url payload chunk.</param>
public sealed record ParsedAsciiFrame(
    string FrameId,
    byte[] FrameIdBytes,
    int Seq,
    int Total,
    string CrcHex,
    string Chunk);

/// <summary>
/// Parsed single compact 10-byte-header binary frame.
/// </summary>
/// <param name="FrameIdHex">Lowercase 8-character hex encoding of the 4-byte frame identifier.</param>
/// <param name="FrameIdBytes">Exact 4-byte frame identifier.</param>
/// <param name="Seq">1-based segment sequence number (<c>1 &lt;= Seq &lt;= Total &lt;= 16</c>).</param>
/// <param name="Total">Total segment count (<c>1..16</c>).</param>
/// <param name="Crc16">Verified CRC-16/CCITT-FALSE checksum.</param>
/// <param name="Chunk">Non-empty raw CBOR chunk bytes.</param>
public sealed record ParsedBinaryFrame(
    string FrameIdHex,
    byte[] FrameIdBytes,
    int Seq,
    int Total,
    ushort Crc16,
    byte[] Chunk);

/// <summary>
/// Output of successful multi-segment reassembly.
/// </summary>
/// <param name="FrameId">Frame identifier (6-char Base64Url for ASCII framing, 8-char lowercase hex for binary framing).</param>
/// <param name="TotalSegments">Total number of segments reassembled.</param>
/// <param name="PayloadBytes">Reassembled raw CBOR envelope bytes.</param>
public sealed record ReassembledFrameResult(string FrameId, int TotalSegments, byte[] PayloadBytes);

/// <summary>
/// Single-packet (<c>P1.*</c>) and multi-segment (<c>P1F.*</c> ASCII and 10-byte binary) framing and fail-closed reassembly.
/// </summary>
public static partial class PactOob1Framing
{
    [GeneratedRegex(@"\AP1F\.([A-Za-z0-9_-]{6})\.([1-9][0-9]*)/([1-9][0-9]*)\.([0-9a-f]{4})\.([A-Za-z0-9_-]+)\z", RegexOptions.CultureInvariant)]
    private static partial Regex AsciiFrameRegex();

    /// <summary>
    /// Encodes raw CBOR payload bytes as a single-segment ASCII/SMS packet <c>P1.&lt;base64url-no-pad&gt;</c>.
    /// </summary>
    /// <param name="payloadBytes">Non-empty CBOR payload bytes.</param>
    /// <returns>Single-segment <c>P1.*</c> string.</returns>
    public static string EncodeSingleAscii(ReadOnlySpan<byte> payloadBytes)
    {
        if (payloadBytes.IsEmpty)
        {
            throw new PactOob1FramingException(PactOob1ErrorCodes.FrameMalformed, "Payload must be non-empty.");
        }

        return $"P1.{PactOob1Crypto.EncodeBase64Url(payloadBytes)}";
    }

    /// <summary>
    /// Strictly decodes a single-segment ASCII/SMS packet <c>P1.&lt;base64url-no-pad&gt;</c>.
    /// Rejects missing prefix, whitespace, padding, invalid characters, or non-canonical trailing bits.
    /// </summary>
    /// <param name="packet">ASCII packet string.</param>
    /// <returns>Decoded raw CBOR payload bytes.</returns>
    public static byte[] DecodeSingleAscii(string packet)
    {
        if (string.IsNullOrEmpty(packet) || !packet.StartsWith("P1.", StringComparison.Ordinal))
        {
            throw new PactOob1FramingException(
                PactOob1ErrorCodes.FrameMalformed,
                "Single ASCII packet must begin with \"P1.\".");
        }

        string b64 = packet[3..];
        try
        {
            return PactOob1Crypto.DecodeBase64UrlStrict(b64);
        }
        catch (FormatException ex)
        {
            throw new PactOob1FramingException(
                PactOob1ErrorCodes.FrameMalformed,
                $"Invalid base64url in P1 packet: {ex.Message}",
                ex);
        }
    }

    /// <summary>
    /// Splits a CBOR payload into multi-segment ASCII frames:
    /// <c>P1F.&lt;frame_id&gt;.&lt;seq&gt;/&lt;total&gt;.&lt;crc16_hex&gt;.&lt;chunk&gt;</c>.
    /// </summary>
    /// <param name="payloadBytes">Non-empty CBOR payload bytes.</param>
    /// <param name="frameIdBytes4">Exact 4-byte frame identifier.</param>
    /// <param name="maxChunkChars">Maximum chunk characters per segment (default 120).</param>
    /// <returns>Ordered array of <c>P1F.*</c> segments.</returns>
    public static string[] EncodeAsciiFrames(
        ReadOnlySpan<byte> payloadBytes,
        ReadOnlySpan<byte> frameIdBytes4,
        int maxChunkChars = 120)
    {
        if (payloadBytes.IsEmpty)
        {
            throw new PactOob1FramingException(PactOob1ErrorCodes.FrameMalformed, "Payload must be non-empty.");
        }

        if (frameIdBytes4.Length != 4)
        {
            throw new PactOob1FramingException(PactOob1ErrorCodes.FrameMalformed, "frame_id must be exact 4 bytes.");
        }

        if (maxChunkChars < 1)
        {
            throw new PactOob1FramingException(PactOob1ErrorCodes.FrameMalformed, "maxChunkChars must be >= 1.");
        }

        string frameId = PactOob1Crypto.EncodeBase64Url(frameIdBytes4); // exact 6 chars
        string fullB64 = PactOob1Crypto.EncodeBase64Url(payloadBytes);
        long totalLong = ((long)fullB64.Length + maxChunkChars - 1L) / maxChunkChars;
        if (totalLong < 1 || totalLong > PactOob1Constants.MaxSegments)
        {
            throw new PactOob1FramingException(
                PactOob1ErrorCodes.FrameMalformed,
                $"Segment count {totalLong} exceeds PACT-OOB-1 limit (1..{PactOob1Constants.MaxSegments}).");
        }

        int total = (int)totalLong;

        string[] frames = new string[total];
        for (int i = 0; i < total; i++)
        {
            int seq = i + 1;
            int start = i * maxChunkChars;
            int len = Math.Min(maxChunkChars, fullB64.Length - start);
            string chunk = fullB64.Substring(start, len);
            string crcInput = $"{frameId}.{seq}/{total}.{chunk}";
            ushort crc = PactOob1Crypto.Crc16CcittFalse(Encoding.UTF8.GetBytes(crcInput));
            string crcHex = crc.ToString("x4", CultureInfo.InvariantCulture);
            frames[i] = $"P1F.{frameId}.{seq}/{total}.{crcHex}.{chunk}";
        }

        return frames;
    }

    /// <summary>
    /// Parses and validates a single <c>P1F.*</c> ASCII segment including strict syntax, bounds, canonical <c>frame_id</c>, and CRC-16/CCITT-FALSE.
    /// </summary>
    /// <param name="segment">ASCII segment string.</param>
    /// <returns>Validated <see cref="ParsedAsciiFrame"/>.</returns>
    public static ParsedAsciiFrame ParseAsciiFrame(string segment)
    {
        if (string.IsNullOrEmpty(segment))
        {
            throw new PactOob1FramingException(PactOob1ErrorCodes.FrameMalformed, "ASCII segment must be a non-empty string.");
        }

        Match match = AsciiFrameRegex().Match(segment);
        if (!match.Success)
        {
            throw new PactOob1FramingException(PactOob1ErrorCodes.FrameMalformed, "ASCII frame does not match P1F syntax.");
        }

        string frameId = match.Groups[1].Value;
        string seqStr = match.Groups[2].Value;
        string totalStr = match.Groups[3].Value;
        string crcHex = match.Groups[4].Value;
        string chunk = match.Groups[5].Value;

        byte[] frameIdBytes;
        try
        {
            frameIdBytes = PactOob1Crypto.DecodeBase64UrlStrict(frameId);
        }
        catch (FormatException ex)
        {
            throw new PactOob1FramingException(PactOob1ErrorCodes.FrameMalformed, "Non-canonical base64url frame_id.", ex);
        }

        if (frameIdBytes.Length != 4)
        {
            throw new PactOob1FramingException(PactOob1ErrorCodes.FrameMalformed, "frame_id must decode to exact 4 bytes.");
        }

        if (!int.TryParse(seqStr, NumberStyles.None, CultureInfo.InvariantCulture, out int seq)
            || !int.TryParse(totalStr, NumberStyles.None, CultureInfo.InvariantCulture, out int total)
            || total < 1
            || total > PactOob1Constants.MaxSegments
            || seq < 1
            || seq > total)
        {
            throw new PactOob1FramingException(
                PactOob1ErrorCodes.FrameMalformed,
                $"Invalid segment index {seqStr}/{totalStr} (must satisfy 1 <= seq <= total <= {PactOob1Constants.MaxSegments}).");
        }

        string crcInput = $"{frameId}.{seq}/{total}.{chunk}";
        ushort expectedCrc = PactOob1Crypto.Crc16CcittFalse(Encoding.UTF8.GetBytes(crcInput));
        string expectedCrcHex = expectedCrc.ToString("x4", CultureInfo.InvariantCulture);
        if (!string.Equals(crcHex, expectedCrcHex, StringComparison.Ordinal))
        {
            throw new PactOob1FramingException(
                PactOob1ErrorCodes.FrameCrcMismatch,
                $"CRC-16 mismatch on segment {seq}/{total}: got {crcHex}, expected {expectedCrcHex}.");
        }

        return new ParsedAsciiFrame(frameId, frameIdBytes, seq, total, crcHex, chunk);
    }

    /// <summary>
    /// Reassembles <c>P1F.*</c> ASCII segments arriving in any order into raw payload bytes.
    /// Fail-closed on corrupt CRC-16, mismatched <c>frame_id</c> or <c>total</c>, conflicting duplicate <c>seq</c>, or incomplete sets.
    /// </summary>
    /// <param name="segments">Segments to reassemble.</param>
    /// <returns><see cref="ReassembledFrameResult"/>.</returns>
    public static ReassembledFrameResult ReassembleAsciiFrames(IEnumerable<string> segments)
    {
        ArgumentNullException.ThrowIfNull(segments);
        var reassembler = new PactOob1Reassembler();
        string? frameId = null;
        foreach (string segment in segments)
        {
            ParsedAsciiFrame parsed = reassembler.AddAsciiSegment(segment, expectedFrameId: frameId);
            frameId ??= parsed.FrameId;
        }

        if (frameId is null)
        {
            throw new PactOob1FramingException(PactOob1ErrorCodes.FrameIncomplete, "No segments provided for reassembly.");
        }

        return reassembler.CompleteAscii(frameId);
    }

    /// <summary>
    /// Splits a CBOR payload into compact binary frames with a 10-byte header:
    /// <c>[0x50, 0x31, frame_id(4B), seq(1B), total(1B), crc16_be(2B)] || chunk</c>.
    /// </summary>
    /// <param name="payloadBytes">Non-empty CBOR payload bytes.</param>
    /// <param name="frameIdBytes4">Exact 4-byte frame identifier.</param>
    /// <param name="maxChunkBytes">Maximum raw payload chunk bytes per frame (default 100).</param>
    /// <returns>Ordered array of compact binary frames.</returns>
    public static byte[][] EncodeBinaryFrames(
        ReadOnlySpan<byte> payloadBytes,
        ReadOnlySpan<byte> frameIdBytes4,
        int maxChunkBytes = 100)
    {
        if (payloadBytes.IsEmpty)
        {
            throw new PactOob1FramingException(PactOob1ErrorCodes.FrameMalformed, "Payload must be non-empty.");
        }

        if (frameIdBytes4.Length != 4)
        {
            throw new PactOob1FramingException(PactOob1ErrorCodes.FrameMalformed, "frame_id must be exact 4 bytes.");
        }

        if (maxChunkBytes < 1)
        {
            throw new PactOob1FramingException(PactOob1ErrorCodes.FrameMalformed, "maxChunkBytes must be >= 1.");
        }

        long totalLong = ((long)payloadBytes.Length + maxChunkBytes - 1L) / maxChunkBytes;
        if (totalLong < 1 || totalLong > PactOob1Constants.MaxSegments)
        {
            throw new PactOob1FramingException(
                PactOob1ErrorCodes.FrameMalformed,
                $"Segment count {totalLong} exceeds PACT-OOB-1 limit (1..{PactOob1Constants.MaxSegments}).");
        }

        int total = (int)totalLong;

        byte[][] frames = new byte[total][];
        for (int i = 0; i < total; i++)
        {
            int seq = i + 1;
            int start = i * maxChunkBytes;
            int len = Math.Min(maxChunkBytes, payloadBytes.Length - start);
            ReadOnlySpan<byte> chunk = payloadBytes.Slice(start, len);

            byte[] crcInput = new byte[8 + len];
            crcInput[0] = PactOob1Constants.BinaryMagic0;
            crcInput[1] = PactOob1Constants.BinaryMagic1;
            frameIdBytes4.CopyTo(crcInput.AsSpan(2, 4));
            crcInput[6] = (byte)seq;
            crcInput[7] = (byte)total;
            chunk.CopyTo(crcInput.AsSpan(8, len));

            ushort crc = PactOob1Crypto.Crc16CcittFalse(crcInput);

            byte[] frame = new byte[PactOob1Constants.BinaryHeaderLength + len];
            crcInput.AsSpan(0, 8).CopyTo(frame.AsSpan(0, 8));
            BinaryPrimitives.WriteUInt16BigEndian(frame.AsSpan(8, 2), crc);
            chunk.CopyTo(frame.AsSpan(PactOob1Constants.BinaryHeaderLength, len));
            frames[i] = frame;
        }

        return frames;
    }

    /// <summary>
    /// Parses and validates a single compact 10-byte-header binary frame including magic, bounds, non-empty chunk, and CRC-16/CCITT-FALSE.
    /// </summary>
    /// <param name="frame">Raw binary frame bytes.</param>
    /// <returns>Validated <see cref="ParsedBinaryFrame"/>.</returns>
    public static ParsedBinaryFrame ParseBinaryFrame(ReadOnlySpan<byte> frame)
    {
        if (frame.Length <= PactOob1Constants.BinaryHeaderLength)
        {
            throw new PactOob1FramingException(
                PactOob1ErrorCodes.FrameMalformed,
                $"Binary frame must be > {PactOob1Constants.BinaryHeaderLength} bytes (non-empty chunk required).");
        }

        if (frame[0] != PactOob1Constants.BinaryMagic0 || frame[1] != PactOob1Constants.BinaryMagic1)
        {
            throw new PactOob1FramingException(
                PactOob1ErrorCodes.FrameMalformed,
                "Invalid binary frame magic (expected 0x50 0x31).");
        }

        byte[] frameIdBytes = frame.Slice(2, 4).ToArray();
        string frameIdHex = Convert.ToHexStringLower(frameIdBytes);
        int seq = frame[6];
        int total = frame[7];
        if (total < 1 || total > PactOob1Constants.MaxSegments || seq < 1 || seq > total)
        {
            throw new PactOob1FramingException(
                PactOob1ErrorCodes.FrameMalformed,
                $"Invalid binary segment index {seq}/{total} (must satisfy 1 <= seq <= total <= {PactOob1Constants.MaxSegments}).");
        }

        ushort receivedCrc = BinaryPrimitives.ReadUInt16BigEndian(frame.Slice(8, 2));
        ReadOnlySpan<byte> chunk = frame[PactOob1Constants.BinaryHeaderLength..];

        byte[] crcInput = new byte[8 + chunk.Length];
        frame[..8].CopyTo(crcInput.AsSpan(0, 8));
        chunk.CopyTo(crcInput.AsSpan(8, chunk.Length));
        ushort expectedCrc = PactOob1Crypto.Crc16CcittFalse(crcInput);

        if (receivedCrc != expectedCrc)
        {
            throw new PactOob1FramingException(
                PactOob1ErrorCodes.FrameCrcMismatch,
                $"Binary frame CRC-16 mismatch on seq={seq}/{total}: got 0x{receivedCrc:x4}, expected 0x{expectedCrc:x4}.");
        }

        return new ParsedBinaryFrame(frameIdHex, frameIdBytes, seq, total, receivedCrc, chunk.ToArray());
    }

    /// <summary>
    /// Reassembles compact binary frames arriving in any order into raw payload bytes.
    /// Fail-closed on corrupt CRC-16, mismatched <c>frame_id</c> or <c>total</c>, conflicting duplicate <c>seq</c>, or incomplete sets.
    /// </summary>
    /// <param name="frames">Binary frames to reassemble.</param>
    /// <returns><see cref="ReassembledFrameResult"/>.</returns>
    public static ReassembledFrameResult ReassembleBinaryFrames(IEnumerable<byte[]> frames)
    {
        ArgumentNullException.ThrowIfNull(frames);
        var reassembler = new PactOob1Reassembler();
        string? frameIdHex = null;
        foreach (byte[] frame in frames)
        {
            if (frame is null)
            {
                throw new PactOob1FramingException(PactOob1ErrorCodes.FrameMalformed, "Binary frame cannot be null.");
            }

            ParsedBinaryFrame parsed = reassembler.AddBinaryFrame(frame, expectedFrameIdHex: frameIdHex);
            frameIdHex ??= parsed.FrameIdHex;
        }

        if (frameIdHex is null)
        {
            throw new PactOob1FramingException(PactOob1ErrorCodes.FrameIncomplete, "No binary frames provided for reassembly.");
        }

        return reassembler.CompleteBinary(frameIdHex);
    }
}

/// <summary>
/// Stateful out-of-order multi-segment frame reassembler for both ASCII (<c>P1F.*</c>) and compact binary frames.
/// Supports incremental ingestion over asynchronous links (SMS modems, LoRa, satcom SBD) while enforcing all
/// fail-closed PACT-OOB-1 reassembly invariants.
/// </summary>
public sealed class PactOob1Reassembler
{
    private sealed class AsciiBuffer(int total)
    {
        public int Total { get; } = total;
        public Dictionary<int, string> ChunksBySeq { get; } = new(total);
    }

    private sealed class BinaryBuffer(int total)
    {
        public int Total { get; } = total;
        public Dictionary<int, byte[]> ChunksBySeq { get; } = new(total);
    }

    private readonly Dictionary<string, AsciiBuffer> _asciiBuffers = new(StringComparer.Ordinal);
    private readonly Dictionary<string, BinaryBuffer> _binaryBuffers = new(StringComparer.Ordinal);

    /// <summary>
    /// Validates and buffers a single <c>P1F.*</c> ASCII segment.
    /// Byte-identical retransmissions of an already buffered <c>seq</c> are ignored idempotently;
    /// conflicting duplicates throw <see cref="PactOob1ErrorCodes.FrameDuplicateConflict"/>.
    /// </summary>
    /// <param name="segment">ASCII segment string.</param>
    /// <param name="expectedFrameId">Optional expected <c>frame_id</c>; if supplied and mismatched, throws <see cref="PactOob1ErrorCodes.FrameMalformed"/>.</param>
    /// <returns>The parsed segment metadata.</returns>
    public ParsedAsciiFrame AddAsciiSegment(string segment, string? expectedFrameId = null)
    {
        ParsedAsciiFrame parsed = PactOob1Framing.ParseAsciiFrame(segment);
        if (expectedFrameId is not null && !string.Equals(parsed.FrameId, expectedFrameId, StringComparison.Ordinal))
        {
            throw new PactOob1FramingException(
                PactOob1ErrorCodes.FrameMalformed,
                $"Mismatched frame_id in reassembly set: {parsed.FrameId} != {expectedFrameId}.");
        }

        if (!_asciiBuffers.TryGetValue(parsed.FrameId, out AsciiBuffer? buffer))
        {
            buffer = new AsciiBuffer(parsed.Total);
            _asciiBuffers[parsed.FrameId] = buffer;
        }
        else if (buffer.Total != parsed.Total)
        {
            throw new PactOob1FramingException(
                PactOob1ErrorCodes.FrameTotalMismatch,
                $"Conflicting total count for frame {parsed.FrameId}: {parsed.Total} != {buffer.Total}.");
        }

        if (buffer.ChunksBySeq.TryGetValue(parsed.Seq, out string? existing))
        {
            if (!string.Equals(existing, parsed.Chunk, StringComparison.Ordinal))
            {
                throw new PactOob1FramingException(
                    PactOob1ErrorCodes.FrameDuplicateConflict,
                    $"Conflicting duplicate segment seq={parsed.Seq} for frame {parsed.FrameId}.");
            }

            return parsed;
        }

        buffer.ChunksBySeq[parsed.Seq] = parsed.Chunk;
        return parsed;
    }

    /// <summary>
    /// Returns <c>true</c> if all <c>1..total</c> segments for an ASCII <paramref name="frameId"/> have been buffered.
    /// </summary>
    /// <param name="frameId">6-character Base64Url frame identifier.</param>
    public bool IsAsciiComplete(string frameId) =>
        _asciiBuffers.TryGetValue(frameId, out AsciiBuffer? buffer) && buffer.ChunksBySeq.Count == buffer.Total;

    /// <summary>
    /// Completes reassembly for an ASCII <paramref name="frameId"/>, decoding canonical Base64Url and clearing its buffer.
    /// Throws <see cref="PactOob1ErrorCodes.FrameIncomplete"/> if any segment is missing.
    /// </summary>
    /// <param name="frameId">6-character Base64Url frame identifier.</param>
    /// <returns>Reassembled payload bytes and metadata.</returns>
    public ReassembledFrameResult CompleteAscii(string frameId)
    {
        if (!_asciiBuffers.TryGetValue(frameId, out AsciiBuffer? buffer) || buffer.ChunksBySeq.Count != buffer.Total)
        {
            int count = buffer?.ChunksBySeq.Count ?? 0;
            int total = buffer?.Total ?? 0;
            throw new PactOob1FramingException(
                PactOob1ErrorCodes.FrameIncomplete,
                $"Incomplete ASCII frame set for {frameId} ({count}/{total}).");
        }

        var sb = new StringBuilder();
        for (int seq = 1; seq <= buffer.Total; seq++)
        {
            sb.Append(buffer.ChunksBySeq[seq]);
        }

        byte[] payload;
        try
        {
            payload = PactOob1Crypto.DecodeBase64UrlStrict(sb.ToString());
        }
        catch (FormatException ex)
        {
            throw new PactOob1FramingException(
                PactOob1ErrorCodes.FrameMalformed,
                $"Reassembled base64url is invalid: {ex.Message}",
                ex);
        }

        _asciiBuffers.Remove(frameId);
        return new ReassembledFrameResult(frameId, buffer.Total, payload);
    }

    /// <summary>
    /// Validates and buffers a single compact 10-byte-header binary frame.
    /// </summary>
    /// <param name="frame">Raw binary frame bytes.</param>
    /// <param name="expectedFrameIdHex">Optional expected 8-char lowercase hex <c>frame_id</c>.</param>
    /// <returns>The parsed binary frame metadata.</returns>
    public ParsedBinaryFrame AddBinaryFrame(ReadOnlySpan<byte> frame, string? expectedFrameIdHex = null)
    {
        ParsedBinaryFrame parsed = PactOob1Framing.ParseBinaryFrame(frame);
        if (expectedFrameIdHex is not null
            && !string.Equals(parsed.FrameIdHex, expectedFrameIdHex, StringComparison.Ordinal))
        {
            throw new PactOob1FramingException(
                PactOob1ErrorCodes.FrameMalformed,
                $"Mismatched binary frame_id: {parsed.FrameIdHex} != {expectedFrameIdHex}.");
        }

        if (!_binaryBuffers.TryGetValue(parsed.FrameIdHex, out BinaryBuffer? buffer))
        {
            buffer = new BinaryBuffer(parsed.Total);
            _binaryBuffers[parsed.FrameIdHex] = buffer;
        }
        else if (buffer.Total != parsed.Total)
        {
            throw new PactOob1FramingException(
                PactOob1ErrorCodes.FrameTotalMismatch,
                $"Conflicting binary total count for frame {parsed.FrameIdHex}: {parsed.Total} != {buffer.Total}.");
        }

        if (buffer.ChunksBySeq.TryGetValue(parsed.Seq, out byte[]? existing))
        {
            if (!existing.AsSpan().SequenceEqual(parsed.Chunk))
            {
                throw new PactOob1FramingException(
                    PactOob1ErrorCodes.FrameDuplicateConflict,
                    $"Conflicting duplicate binary segment seq={parsed.Seq} for frame {parsed.FrameIdHex}.");
            }

            return parsed;
        }

        buffer.ChunksBySeq[parsed.Seq] = parsed.Chunk;
        return parsed;
    }

    /// <summary>
    /// Returns <c>true</c> if all <c>1..total</c> segments for a binary <paramref name="frameIdHex"/> have been buffered.
    /// </summary>
    /// <param name="frameIdHex">8-character lowercase hex frame identifier.</param>
    public bool IsBinaryComplete(string frameIdHex) =>
        _binaryBuffers.TryGetValue(frameIdHex, out BinaryBuffer? buffer) && buffer.ChunksBySeq.Count == buffer.Total;

    /// <summary>
    /// Completes reassembly for a binary <paramref name="frameIdHex"/> and clears its buffer.
    /// Throws <see cref="PactOob1ErrorCodes.FrameIncomplete"/> if any segment is missing.
    /// </summary>
    /// <param name="frameIdHex">8-character lowercase hex frame identifier.</param>
    /// <returns>Reassembled payload bytes and metadata.</returns>
    public ReassembledFrameResult CompleteBinary(string frameIdHex)
    {
        if (!_binaryBuffers.TryGetValue(frameIdHex, out BinaryBuffer? buffer) || buffer.ChunksBySeq.Count != buffer.Total)
        {
            int count = buffer?.ChunksBySeq.Count ?? 0;
            int total = buffer?.Total ?? 0;
            throw new PactOob1FramingException(
                PactOob1ErrorCodes.FrameIncomplete,
                $"Incomplete binary frame set for {frameIdHex} ({count}/{total}).");
        }

        int totalLen = 0;
        for (int seq = 1; seq <= buffer.Total; seq++)
        {
            totalLen += buffer.ChunksBySeq[seq].Length;
        }

        byte[] payload = new byte[totalLen];
        int offset = 0;
        for (int seq = 1; seq <= buffer.Total; seq++)
        {
            byte[] chunk = buffer.ChunksBySeq[seq];
            chunk.CopyTo(payload, offset);
            offset += chunk.Length;
        }

        _binaryBuffers.Remove(frameIdHex);
        return new ReassembledFrameResult(frameIdHex, buffer.Total, payload);
    }
}
