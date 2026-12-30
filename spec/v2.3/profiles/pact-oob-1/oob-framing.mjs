/**
 * PACT-OOB-1 Framing & Multi-Segment Reassembly
 * Zero external dependencies — Node.js built-ins only.
 *
 * Implements:
 *   - Single ASCII/SMS packet: `P1.<base64url-no-pad>`
 *   - Multi-segment ASCII framing: `P1F.<frame_id>.<seq>/<total>.<crc16_hex>.<chunk>`
 *       frame_id: 6 base64url chars (exact 4 bytes)
 *       1 <= seq <= total <= 16
 *       crc16_hex: 4 lowercase hex chars, CRC-16/CCITT-FALSE over UTF-8 `<frame_id>.<seq>/<total>.<chunk>`
 *       chunk: non-empty slice of base64url-no-pad(payload)
 *   - Multi-segment compact binary framing (10-byte header):
 *       [0x50, 0x31, frame_id(4B), seq(1B), total(1B), crc16_be(2B)] || chunk
 *       crc16_be: CRC-16/CCITT-FALSE over header bytes 0..7 + chunk
 */

import { crc16CcittFalse, decodeBase64UrlStrict, encodeBase64Url, bytesToHex } from './oob-crypto.mjs';
import { concatBytes } from './cbor-deterministic.mjs';

export const MAX_SEGMENTS = 16;
export const BINARY_MAGIC_0 = 0x50; // 'P'
export const BINARY_MAGIC_1 = 0x31; // '1'
export const BINARY_HEADER_LEN = 10;

const textEncoder = new TextEncoder();

export class OobFramingError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = 'OobFramingError';
    this.code = code;
  }
}

/**
 * Encode raw CBOR payload bytes as a single-segment ASCII/SMS packet `P1.<base64url-no-pad>`.
 * @param {Uint8Array} payloadBytes
 * @returns {string}
 */
export function encodeSingleAscii(payloadBytes) {
  if (!(payloadBytes instanceof Uint8Array) || payloadBytes.length === 0) {
    throw new OobFramingError('oob.frame_malformed', 'Payload must be non-empty Uint8Array');
  }
  return `P1.${encodeBase64Url(payloadBytes)}`;
}

/**
 * Strictly decode a single-segment ASCII/SMS packet `P1.<base64url-no-pad>`.
 * @param {string} packet
 * @returns {Uint8Array}
 */
export function decodeSingleAscii(packet) {
  if (typeof packet !== 'string' || !packet.startsWith('P1.')) {
    throw new OobFramingError('oob.frame_malformed', 'Single ASCII packet must begin with "P1."');
  }
  const b64 = packet.slice(3);
  try {
    return decodeBase64UrlStrict(b64);
  } catch (err) {
    throw new OobFramingError('oob.frame_malformed', `Invalid base64url in P1 packet: ${err.message}`);
  }
}

/**
 * Split a CBOR payload into multi-segment ASCII frames:
 *   `P1F.<frame_id>.<seq>/<total>.<crc16_hex>.<chunk>`
 *
 * @param {Uint8Array} payloadBytes
 * @param {Uint8Array} frameIdBytes4 Exact 4-byte frame identifier
 * @param {number} [maxChunkChars] Maximum chunk characters per segment (default 120 -> <= 141 chars total/SMS segment)
 * @returns {string[]}
 */
export function encodeAsciiFrames(payloadBytes, frameIdBytes4, maxChunkChars = 120) {
  if (!(payloadBytes instanceof Uint8Array) || payloadBytes.length === 0) {
    throw new OobFramingError('oob.frame_malformed', 'Payload must be non-empty Uint8Array');
  }
  if (!(frameIdBytes4 instanceof Uint8Array) || frameIdBytes4.length !== 4) {
    throw new OobFramingError('oob.frame_malformed', 'frame_id must be exact 4 bytes');
  }
  if (!Number.isInteger(maxChunkChars) || maxChunkChars < 1) {
    throw new OobFramingError('oob.frame_malformed', 'maxChunkChars must be a positive integer');
  }

  const frameId = encodeBase64Url(frameIdBytes4); // exact 6 chars
  const fullB64 = encodeBase64Url(payloadBytes);
  const total = Math.ceil(fullB64.length / maxChunkChars);
  if (total < 1 || total > MAX_SEGMENTS) {
    throw new OobFramingError(
      'oob.frame_malformed',
      `Segment count ${total} exceeds PACT-OOB-1 limit (1..${MAX_SEGMENTS})`,
    );
  }

  /** @type {string[]} */
  const frames = [];
  for (let i = 0; i < total; i++) {
    const seq = i + 1;
    const chunk = fullB64.slice(i * maxChunkChars, (i + 1) * maxChunkChars);
    const crcInput = `${frameId}.${seq}/${total}.${chunk}`;
    const crcHex = crc16CcittFalse(textEncoder.encode(crcInput)).toString(16).padStart(4, '0');
    frames.push(`P1F.${frameId}.${seq}/${total}.${crcHex}.${chunk}`);
  }
  return frames;
}

/**
 * Parse and validate a single `P1F.` ASCII segment.
 * @param {string} segment
 * @returns {{ frameId: string, frameIdBytes: Uint8Array, seq: number, total: number, crcHex: string, chunk: string }}
 */
export function parseAsciiFrame(segment) {
  if (typeof segment !== 'string') {
    throw new OobFramingError('oob.frame_malformed', 'ASCII segment must be a string');
  }
  const match = /^P1F\.([A-Za-z0-9_-]{6})\.([1-9][0-9]*)\/([1-9][0-9]*)\.([0-9a-f]{4})\.([A-Za-z0-9_-]+)$/.exec(
    segment,
  );
  if (!match) {
    throw new OobFramingError('oob.frame_malformed', 'ASCII frame does not match P1F syntax');
  }
  const [, frameId, seqStr, totalStr, crcHex, chunk] = match;

  let frameIdBytes;
  try {
    frameIdBytes = decodeBase64UrlStrict(frameId);
  } catch {
    throw new OobFramingError('oob.frame_malformed', 'Non-canonical base64url frame_id');
  }
  if (frameIdBytes.length !== 4) {
    throw new OobFramingError('oob.frame_malformed', 'frame_id must decode to exact 4 bytes');
  }

  const seq = Number(seqStr);
  const total = Number(totalStr);
  if (total < 1 || total > MAX_SEGMENTS || seq < 1 || seq > total) {
    throw new OobFramingError(
      'oob.frame_malformed',
      `Invalid segment index ${seq}/${total} (must satisfy 1 <= seq <= total <= ${MAX_SEGMENTS})`,
    );
  }

  const crcInput = `${frameId}.${seq}/${total}.${chunk}`;
  const expectedCrcHex = crc16CcittFalse(textEncoder.encode(crcInput)).toString(16).padStart(4, '0');
  if (crcHex !== expectedCrcHex) {
    throw new OobFramingError(
      'oob.frame_crc_mismatch',
      `CRC-16 mismatch on segment ${seq}/${total}: got ${crcHex}, expected ${expectedCrcHex}`,
    );
  }

  return { frameId, frameIdBytes, seq, total, crcHex, chunk };
}

/**
 * Reassemble an array of `P1F.` ASCII frames (in any arrival order) into raw payload bytes.
 * Fail-closed on corrupt CRC, mismatched frame_id/total, conflicting duplicate seq, or incomplete set.
 *
 * @param {string[]} segments
 * @returns {{ frameId: string, total: number, payloadBytes: Uint8Array }}
 */
export function reassembleAsciiFrames(segments) {
  if (!Array.isArray(segments) || segments.length === 0) {
    throw new OobFramingError('oob.frame_incomplete', 'No segments provided for reassembly');
  }

  /** @type {string | null} */
  let expectedFrameId = null;
  /** @type {number | null} */
  let expectedTotal = null;
  /** @type {Map<number, string>} */
  const chunksBySeq = new Map();

  for (const seg of segments) {
    const parsed = parseAsciiFrame(seg);
    if (expectedFrameId === null) {
      expectedFrameId = parsed.frameId;
      expectedTotal = parsed.total;
    } else {
      if (parsed.frameId !== expectedFrameId) {
        throw new OobFramingError(
          'oob.frame_malformed',
          `Mismatched frame_id in reassembly set: ${parsed.frameId} !== ${expectedFrameId}`,
        );
      }
      if (parsed.total !== expectedTotal) {
        throw new OobFramingError(
          'oob.frame_total_mismatch',
          `Conflicting total count for frame ${expectedFrameId}: ${parsed.total} !== ${expectedTotal}`,
        );
      }
    }

    const existing = chunksBySeq.get(parsed.seq);
    if (existing !== undefined) {
      if (existing !== parsed.chunk) {
        throw new OobFramingError(
          'oob.frame_duplicate_conflict',
          `Conflicting duplicate segment seq=${parsed.seq} for frame ${expectedFrameId}`,
        );
      }
      // Identical retransmission is ignored idempotently.
      continue;
    }
    chunksBySeq.set(parsed.seq, parsed.chunk);
  }

  if (expectedTotal === null || expectedFrameId === null || chunksBySeq.size !== expectedTotal) {
    const missing = [];
    for (let s = 1; s <= (expectedTotal ?? 0); s++) {
      if (!chunksBySeq.has(s)) missing.push(s);
    }
    throw new OobFramingError(
      'oob.frame_incomplete',
      `Incomplete frame set (${chunksBySeq.size}/${expectedTotal}); missing seq: [${missing.join(', ')}]`,
    );
  }

  let joined = '';
  for (let s = 1; s <= expectedTotal; s++) {
    joined += chunksBySeq.get(s);
  }

  let payloadBytes;
  try {
    payloadBytes = decodeBase64UrlStrict(joined);
  } catch (err) {
    throw new OobFramingError('oob.frame_malformed', `Reassembled base64url is invalid: ${err.message}`);
  }

  return { frameId: expectedFrameId, total: expectedTotal, payloadBytes };
}

/**
 * Split a CBOR payload into compact binary frames (10-byte header + chunk):
 *   [0x50, 0x31, frame_id(4B), seq(1B), total(1B), crc16_be(2B)] || chunk
 *
 * @param {Uint8Array} payloadBytes
 * @param {Uint8Array} frameIdBytes4
 * @param {number} [maxChunkBytes] Maximum chunk payload bytes per frame (default 100)
 * @returns {Uint8Array[]}
 */
export function encodeBinaryFrames(payloadBytes, frameIdBytes4, maxChunkBytes = 100) {
  if (!(payloadBytes instanceof Uint8Array) || payloadBytes.length === 0) {
    throw new OobFramingError('oob.frame_malformed', 'Payload must be non-empty Uint8Array');
  }
  if (!(frameIdBytes4 instanceof Uint8Array) || frameIdBytes4.length !== 4) {
    throw new OobFramingError('oob.frame_malformed', 'frame_id must be exact 4 bytes');
  }
  if (!Number.isInteger(maxChunkBytes) || maxChunkBytes < 1) {
    throw new OobFramingError('oob.frame_malformed', 'maxChunkBytes must be a positive integer');
  }

  const total = Math.ceil(payloadBytes.length / maxChunkBytes);
  if (total < 1 || total > MAX_SEGMENTS) {
    throw new OobFramingError(
      'oob.frame_malformed',
      `Segment count ${total} exceeds PACT-OOB-1 limit (1..${MAX_SEGMENTS})`,
    );
  }

  /** @type {Uint8Array[]} */
  const frames = [];
  for (let i = 0; i < total; i++) {
    const seq = i + 1;
    const chunk = payloadBytes.subarray(i * maxChunkBytes, (i + 1) * maxChunkBytes);
    const crcPrefix = new Uint8Array(8);
    crcPrefix[0] = BINARY_MAGIC_0;
    crcPrefix[1] = BINARY_MAGIC_1;
    crcPrefix.set(frameIdBytes4, 2);
    crcPrefix[6] = seq;
    crcPrefix[7] = total;

    const crc = crc16CcittFalse(concatBytes([crcPrefix, chunk]));
    const frame = new Uint8Array(BINARY_HEADER_LEN + chunk.length);
    frame.set(crcPrefix, 0);
    frame[8] = (crc >>> 8) & 0xff;
    frame[9] = crc & 0xff;
    frame.set(chunk, BINARY_HEADER_LEN);
    frames.push(frame);
  }
  return frames;
}

/**
 * Parse and validate a single compact binary frame.
 * @param {Uint8Array} frame
 * @returns {{ frameIdHex: string, frameIdBytes: Uint8Array, seq: number, total: number, crc: number, chunk: Uint8Array }}
 */
export function parseBinaryFrame(frame) {
  if (!(frame instanceof Uint8Array) || frame.length <= BINARY_HEADER_LEN) {
    throw new OobFramingError(
      'oob.frame_malformed',
      `Binary frame must be > ${BINARY_HEADER_LEN} bytes (non-empty chunk required)`,
    );
  }
  if (frame[0] !== BINARY_MAGIC_0 || frame[1] !== BINARY_MAGIC_1) {
    throw new OobFramingError('oob.frame_malformed', 'Invalid binary frame magic (expected 0x50 0x31)');
  }
  const frameIdBytes = frame.slice(2, 6);
  const frameIdHex = bytesToHex(frameIdBytes);
  const seq = frame[6];
  const total = frame[7];
  if (total < 1 || total > MAX_SEGMENTS || seq < 1 || seq > total) {
    throw new OobFramingError(
      'oob.frame_malformed',
      `Invalid binary segment index ${seq}/${total} (must satisfy 1 <= seq <= total <= ${MAX_SEGMENTS})`,
    );
  }
  const receivedCrc = (frame[8] << 8) | frame[9];
  const chunk = frame.slice(BINARY_HEADER_LEN);
  const expectedCrc = crc16CcittFalse(concatBytes([frame.subarray(0, 8), chunk]));
  if (receivedCrc !== expectedCrc) {
    throw new OobFramingError(
      'oob.frame_crc_mismatch',
      `Binary frame CRC-16 mismatch on seq=${seq}/${total}: got 0x${receivedCrc.toString(16).padStart(4, '0')}, expected 0x${expectedCrc.toString(16).padStart(4, '0')}`,
    );
  }
  return { frameIdHex, frameIdBytes, seq, total, crc: receivedCrc, chunk };
}

/**
 * Reassemble an array of compact binary frames (in any arrival order) into raw payload bytes.
 * @param {Uint8Array[]} frames
 * @returns {{ frameIdHex: string, total: number, payloadBytes: Uint8Array }}
 */
export function reassembleBinaryFrames(frames) {
  if (!Array.isArray(frames) || frames.length === 0) {
    throw new OobFramingError('oob.frame_incomplete', 'No binary frames provided for reassembly');
  }

  /** @type {string | null} */
  let expectedFrameIdHex = null;
  /** @type {number | null} */
  let expectedTotal = null;
  /** @type {Map<number, Uint8Array>} */
  const chunksBySeq = new Map();

  for (const frame of frames) {
    const parsed = parseBinaryFrame(frame);
    if (expectedFrameIdHex === null) {
      expectedFrameIdHex = parsed.frameIdHex;
      expectedTotal = parsed.total;
    } else {
      if (parsed.frameIdHex !== expectedFrameIdHex) {
        throw new OobFramingError(
          'oob.frame_malformed',
          `Mismatched binary frame_id: ${parsed.frameIdHex} !== ${expectedFrameIdHex}`,
        );
      }
      if (parsed.total !== expectedTotal) {
        throw new OobFramingError(
          'oob.frame_total_mismatch',
          `Conflicting binary total count: ${parsed.total} !== ${expectedTotal}`,
        );
      }
    }

    const existing = chunksBySeq.get(parsed.seq);
    if (existing !== undefined) {
      if (bytesToHex(existing) !== bytesToHex(parsed.chunk)) {
        throw new OobFramingError(
          'oob.frame_duplicate_conflict',
          `Conflicting duplicate binary segment seq=${parsed.seq} for frame ${expectedFrameIdHex}`,
        );
      }
      continue;
    }
    chunksBySeq.set(parsed.seq, parsed.chunk);
  }

  if (expectedTotal === null || expectedFrameIdHex === null || chunksBySeq.size !== expectedTotal) {
    throw new OobFramingError(
      'oob.frame_incomplete',
      `Incomplete binary frame set (${chunksBySeq.size}/${expectedTotal})`,
    );
  }

  /** @type {Uint8Array[]} */
  const ordered = [];
  for (let s = 1; s <= expectedTotal; s++) {
    ordered.push(chunksBySeq.get(s));
  }
  return { frameIdHex: expectedFrameIdHex, total: expectedTotal, payloadBytes: concatBytes(ordered) };
}
