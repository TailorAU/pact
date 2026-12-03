/**
 * Error thrown by Stage 3 clean-room vertical-slice stubs prior to Stage 5 implementation.
 * The wired red-first BDD harness asserts that every requirement not yet in done-reqs.txt
 * genuinely fails (never vacuously passes).
 */
export class NotImplementedSliceError extends Error {
  public readonly reqId: string;
  public readonly slice: string;

  public constructor(reqId: string, slice: string, detail?: string) {
    super(
      detail
        ? `[RED-FIRST] ${reqId} (${slice}) not implemented: ${detail}`
        : `[RED-FIRST] ${reqId} (${slice}) not implemented`,
    );
    this.name = "NotImplementedSliceError";
    this.reqId = reqId;
    this.slice = slice;
  }
}
