/**
 * Canonical machine-readable fault packet emitted by all PACT Globe Stage 2 & Stage 4 gates.
 * Matches the exact 5-key schema enforced by docs/globe/stage2/tools/validate.py.
 */
export interface GateFaultPacket {
  readonly req_id: string;
  readonly file: string;
  readonly line: number;
  readonly expected: string;
  readonly actual: string;
}

export function makeGateFault(
  reqId: string,
  file: string,
  line: number,
  expected: string,
  actual: string,
): GateFaultPacket {
  return {
    req_id: reqId,
    file,
    line,
    expected,
    actual,
  };
}
