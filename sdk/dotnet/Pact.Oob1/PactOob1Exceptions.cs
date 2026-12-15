namespace Pact.Oob1;

/// <summary>
/// Base exception for fail-closed PACT-OOB-1 protocol errors carrying a normative <c>oob.*</c> error code.
/// </summary>
public class PactOob1Exception : Exception
{
    /// <summary>
    /// Gets the normative PACT-OOB-1 error code (see <see cref="PactOob1ErrorCodes"/>).
    /// </summary>
    public string ErrorCode { get; }

    /// <summary>
    /// Creates a new <see cref="PactOob1Exception"/>.
    /// </summary>
    /// <param name="errorCode">Normative <c>oob.*</c> error code.</param>
    /// <param name="message">Diagnostic description.</param>
    /// <param name="innerException">Optional inner exception.</param>
    public PactOob1Exception(string errorCode, string message, Exception? innerException = null)
        : base(message, innerException)
    {
        ErrorCode = errorCode;
    }
}

/// <summary>
/// Exception thrown when deterministic RFC 8949 §4.2 CBOR encoding or strict decoding fails.
/// Always carries <see cref="PactOob1ErrorCodes.NonCanonicalCbor"/> unless specified otherwise.
/// </summary>
public sealed class PactOob1CborException : PactOob1Exception
{
    /// <summary>
    /// Creates a new <see cref="PactOob1CborException"/>.
    /// </summary>
    /// <param name="message">Diagnostic description.</param>
    /// <param name="errorCode">Error code (defaults to <see cref="PactOob1ErrorCodes.NonCanonicalCbor"/>).</param>
    /// <param name="innerException">Optional inner exception.</param>
    public PactOob1CborException(
        string message,
        string errorCode = PactOob1ErrorCodes.NonCanonicalCbor,
        Exception? innerException = null)
        : base(errorCode, message, innerException)
    {
    }
}

/// <summary>
/// Exception thrown when <c>P1.</c>, <c>P1F.</c>, or compact 10-byte binary framing/reassembly fails closed.
/// </summary>
public sealed class PactOob1FramingException : PactOob1Exception
{
    /// <summary>
    /// Creates a new <see cref="PactOob1FramingException"/>.
    /// </summary>
    /// <param name="errorCode">Normative framing error code (<c>oob.frame_*</c>).</param>
    /// <param name="message">Diagnostic description.</param>
    /// <param name="innerException">Optional inner exception.</param>
    public PactOob1FramingException(string errorCode, string message, Exception? innerException = null)
        : base(errorCode, message, innerException)
    {
    }
}
