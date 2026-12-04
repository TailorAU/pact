import zlib from "node:zlib";
import type { BoundedReadOptions, ZipExtractOptions } from "../../ports/telemetry-adapter.js";

export const MAX_STREAM_BYTES_HARD_CAP = 16 * 1024 * 1024;
export const MAX_ZIP_OUTPUT_BYTES_HARD_CAP = 32 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 1024;
const EOCD_SIG = 0x06054b50;
const ZIP64_LOCATOR_SIG = 0x07064b50;
const CD_HEADER_SIG = 0x02014b50;
const LOCAL_HEADER_SIG = 0x04034b50;
const ENCRYPTED_FLAGS_MASK = 0x0001 | 0x0040 | 0x2000;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function computeCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.byteLength; i += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function validateExtraFieldNoZip64(archive: Uint8Array, extraStart: number, extraLen: number): void {
  if (extraStart < 0 || extraLen < 0 || extraStart + extraLen > archive.byteLength) {
    throw new Error("PKZIP extra field out of bounds");
  }
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  let offset = extraStart;
  const end = extraStart + extraLen;
  while (offset < end) {
    if (offset + 4 > end) {
      throw new Error("Malformed truncated PKZIP extra field header");
    }
    const headerId = view.getUint16(offset, true);
    const dataSize = view.getUint16(offset + 2, true);
    if (offset + 4 + dataSize > end) {
      throw new Error("Malformed PKZIP extra field length exceeds bounds");
    }
    if (headerId === 0x0001) {
      throw new Error("ZIP64 extra field is not permitted");
    }
    offset += 4 + dataSize;
  }
}

function isSafeArchiveMemberPath(name: string): boolean {
  if (!name || name.includes("\0") || name.includes("\\") || name.startsWith("/") || name.includes(":")) {
    return false;
  }
  const segments = name.split("/");
  return segments.every((seg) => seg !== "..");
}

/**
 * Consumes an async byte stream with strict hard ceiling <= 16 MiB, copies yielded chunks
 * to prevent buffer aliasing, and cancels upstream iterators immediately on overflow or AbortSignal
 * without deadlocking stalled async generators (REQ-PG-FEEDS-002).
 */
export async function readBoundedBytes(
  chunks: AsyncIterable<Uint8Array>,
  options: BoundedReadOptions,
): Promise<Uint8Array> {
  if (
    !Number.isInteger(options.maxBytes) ||
    options.maxBytes < 0 ||
    options.maxBytes > MAX_STREAM_BYTES_HARD_CAP
  ) {
    throw new RangeError(`maxBytes must be an integer between 0 and ${MAX_STREAM_BYTES_HARD_CAP}`);
  }

  const signal = options.signal;
  if (signal?.aborted) {
    throw new Error("Bounded stream read aborted before start");
  }

  const iterator = chunks[Symbol.asyncIterator]();
  const collected: Uint8Array[] = [];
  let totalBytes = 0;
  let nextInFlight = false;

  let onAbort: (() => void) | null = null;
  const abortPromise = signal
    ? new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(new Error("Bounded stream read aborted"));
        signal.addEventListener("abort", onAbort, { once: true });
      })
    : null;
  abortPromise?.catch(() => {});

  try {
    while (true) {
      if (signal?.aborted) {
        throw new Error("Bounded stream read aborted");
      }
      nextInFlight = true;
      const next = abortPromise ? await Promise.race([abortPromise, iterator.next()]) : await iterator.next();
      nextInFlight = false;

      if (signal?.aborted) {
        throw new Error("Bounded stream read aborted");
      }
      if (next.done) {
        break;
      }
      const chunk = next.value;
      if (!(chunk instanceof Uint8Array)) {
        throw new TypeError("Bounded stream yielded non-Uint8Array chunk");
      }
      if (chunk.byteLength === 0) {
        continue;
      }
      if (totalBytes + chunk.byteLength > options.maxBytes) {
        throw new Error(`Stream exceeded bounded limit of ${options.maxBytes} bytes`);
      }
      collected.push(chunk.slice());
      totalBytes += chunk.byteLength;
    }
  } catch (err) {
    if (nextInFlight && signal?.aborted) {
      // Non-blocking cleanup prevents ECMA-262 async generator return() deadlock while cancelling ReadableStreams.
      try {
        void Promise.resolve(iterator.return?.()).catch(() => {});
      } catch {
        // Ignore secondary cleanup error.
      }
    } else {
      try {
        await iterator.return?.();
      } catch {
        // Ignore secondary close error after primary stream cancellation.
      }
    }
    throw err;
  } finally {
    if (signal && onAbort) {
      signal.removeEventListener("abort", onAbort);
    }
  }

  const out = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of collected) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Hardened pure-Node PKZIP CSV extractor (REQ-PG-FEEDS-002):
 * - Validates EOCD bounds, single-disk layout, non-ZIP64, non-encrypted flags, safe paths, and allowedSuffix.
 * - Cross-checks Central Directory against Local File Header (name, method, flags, sizes, CRC-32) before reads.
 * - Inflates with zlib.inflateRawSync({ maxOutputLength <= 32 MiB }) and verifies exact length & IEEE CRC-32.
 */
export function extractBoundedPkzipCsv(archive: Uint8Array, options: ZipExtractOptions): string {
  if (!(archive instanceof Uint8Array) || archive.byteLength < 22) {
    throw new Error("Invalid PKZIP archive: truncated below minimum EOCD size");
  }
  if (
    !Number.isInteger(options.maxOutputBytes) ||
    options.maxOutputBytes < 1 ||
    options.maxOutputBytes > MAX_ZIP_OUTPUT_BYTES_HARD_CAP
  ) {
    throw new RangeError(`maxOutputBytes must be an integer between 1 and ${MAX_ZIP_OUTPUT_BYTES_HARD_CAP}`);
  }
  const suffix = options.allowedSuffix.trim().toLowerCase();
  if (!suffix || suffix.includes("/") || suffix.includes("\\") || suffix.includes("..")) {
    throw new RangeError("Invalid allowedSuffix for PKZIP extraction");
  }

  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  const minEocd = Math.max(0, archive.byteLength - 22 - 65535);
  let eocdOffset = -1;
  for (let pos = archive.byteLength - 22; pos >= minEocd; pos -= 1) {
    if (view.getUint32(pos, true) === EOCD_SIG) {
      const commentLen = view.getUint16(pos + 20, true);
      if (pos + 22 + commentLen === archive.byteLength) {
        eocdOffset = pos;
        break;
      }
    }
  }
  if (eocdOffset === -1) {
    throw new Error("Invalid PKZIP archive: EOCD signature not found");
  }
  if (eocdOffset >= 20 && view.getUint32(eocdOffset - 20, true) === ZIP64_LOCATOR_SIG) {
    throw new Error("ZIP64 archives are not permitted");
  }

  const diskNum = view.getUint16(eocdOffset + 4, true);
  const cdStartDisk = view.getUint16(eocdOffset + 6, true);
  const entriesOnDisk = view.getUint16(eocdOffset + 8, true);
  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);

  if (diskNum !== 0 || cdStartDisk !== 0) {
    throw new Error("Multi-disk PKZIP archives are not permitted");
  }
  if (totalEntries === 0 || entriesOnDisk !== totalEntries || totalEntries === 0xffff) {
    throw new Error("Invalid or ZIP64 entry count in PKZIP EOCD");
  }
  if (totalEntries > MAX_ZIP_ENTRIES) {
    throw new Error(`PKZIP entry count ${totalEntries} exceeds cap ${MAX_ZIP_ENTRIES}`);
  }
  if (cdSize === 0xffffffff || cdOffset === 0xffffffff || cdOffset + cdSize > eocdOffset) {
    throw new Error("Invalid or ZIP64 Central Directory bounds");
  }

  const decoder = new TextDecoder("utf-8", { fatal: false });
  interface CdMatch {
    readonly method: number;
    readonly crc32: number;
    readonly compSize: number;
    readonly uncompSize: number;
    readonly localHeaderOffset: number;
    readonly name: string;
  }

  let matched: CdMatch | null = null;
  let cursor = cdOffset;
  const cdEnd = cdOffset + cdSize;

  for (let idx = 0; idx < totalEntries; idx += 1) {
    if (cursor + 46 > cdEnd || view.getUint32(cursor, true) !== CD_HEADER_SIG) {
      throw new Error("Malformed PKZIP Central Directory header");
    }
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const crc32 = view.getUint32(cursor + 16, true);
    const compSize = view.getUint32(cursor + 20, true);
    const uncompSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    const recordEnd = cursor + 46 + nameLen + extraLen + commentLen;
    if (recordEnd > cdEnd) {
      throw new Error("Truncated PKZIP Central Directory entry");
    }
    if (compSize === 0xffffffff || uncompSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
      throw new Error("ZIP64 Central Directory entry is not permitted");
    }
    validateExtraFieldNoZip64(archive, cursor + 46 + nameLen, extraLen);
    if ((flags & ENCRYPTED_FLAGS_MASK) !== 0) {
      throw new Error("Encrypted PKZIP entries are not permitted");
    }

    const name = decoder.decode(archive.subarray(cursor + 46, cursor + 46 + nameLen));
    if (!isSafeArchiveMemberPath(name)) {
      throw new Error("Unsafe member path in PKZIP archive");
    }
    if (!matched && !name.endsWith("/") && name.toLowerCase().endsWith(suffix)) {
      matched = { method, crc32, compSize, uncompSize, localHeaderOffset, name };
    }
    cursor = recordEnd;
  }

  if (cursor !== cdEnd) {
    throw new Error("Malformed PKZIP Central Directory trailing bytes");
  }
  if (!matched) {
    throw new Error(`No PKZIP entry matched required suffix '${suffix}'`);
  }
  if (matched.uncompSize > options.maxOutputBytes) {
    throw new Error(`PKZIP entry '${matched.name}' uncompressed size exceeds limit ${options.maxOutputBytes}`);
  }
  if (matched.localHeaderOffset + 30 > cdOffset) {
    throw new Error("PKZIP Local File Header out of bounds");
  }
  if (view.getUint32(matched.localHeaderOffset, true) !== LOCAL_HEADER_SIG) {
    throw new Error("Invalid PKZIP Local File Header signature");
  }

  const lFlags = view.getUint16(matched.localHeaderOffset + 6, true);
  const lMethod = view.getUint16(matched.localHeaderOffset + 8, true);
  const lCrc32 = view.getUint32(matched.localHeaderOffset + 14, true);
  const lCompSize = view.getUint32(matched.localHeaderOffset + 18, true);
  const lUncompSize = view.getUint32(matched.localHeaderOffset + 22, true);
  const lNameLen = view.getUint16(matched.localHeaderOffset + 26, true);
  const lExtraLen = view.getUint16(matched.localHeaderOffset + 28, true);

  if ((lFlags & ENCRYPTED_FLAGS_MASK) !== 0) {
    throw new Error("Encrypted PKZIP Local File Header is not permitted");
  }
  if (lMethod !== matched.method) {
    throw new Error("PKZIP Local File Header compression method mismatch");
  }
  if (lCompSize === 0xffffffff || lUncompSize === 0xffffffff) {
    throw new Error("ZIP64 Local File Header sizes are not permitted");
  }
  const hasDataDescriptor = (lFlags & 0x0008) !== 0;
  if (!hasDataDescriptor) {
    if (lCrc32 !== matched.crc32 || lCompSize !== matched.compSize || lUncompSize !== matched.uncompSize) {
      throw new Error("PKZIP Local File Header metadata mismatch against Central Directory");
    }
  } else {
    if (
      (lCrc32 !== 0 && lCrc32 !== matched.crc32) ||
      (lCompSize !== 0 && lCompSize !== matched.compSize) ||
      (lUncompSize !== 0 && lUncompSize !== matched.uncompSize)
    ) {
      throw new Error("PKZIP Local File Header data-descriptor metadata mismatch");
    }
  }

  const lNameStart = matched.localHeaderOffset + 30;
  const lExtraStart = lNameStart + lNameLen;
  const dataStart = lExtraStart + lExtraLen;
  const dataEnd = dataStart + matched.compSize;
  if (lExtraStart > cdOffset || dataStart > cdOffset || dataEnd > cdOffset) {
    throw new Error("PKZIP Local File Header or payload overlaps Central Directory");
  }

  const localName = decoder.decode(archive.subarray(lNameStart, lExtraStart));
  if (localName !== matched.name) {
    throw new Error("PKZIP Local File Header filename mismatch against Central Directory");
  }
  validateExtraFieldNoZip64(archive, lExtraStart, lExtraLen);

  const compressed = archive.subarray(dataStart, dataEnd);
  let inflated: Uint8Array;
  if (matched.method === 0) {
    if (matched.compSize !== matched.uncompSize) {
      throw new Error("Invalid STORE PKZIP entry bounds");
    }
    inflated = compressed;
  } else if (matched.method === 8) {
    inflated = zlib.inflateRawSync(compressed, { maxOutputLength: options.maxOutputBytes });
  } else {
    throw new Error(`Unsupported PKZIP compression method ${matched.method}`);
  }

  if (inflated.byteLength > options.maxOutputBytes || inflated.byteLength !== matched.uncompSize) {
    throw new Error("PKZIP decompressed size mismatch or limit exceeded");
  }
  if (computeCrc32(inflated) !== matched.crc32) {
    throw new Error("PKZIP CRC-32 integrity check failed");
  }
  return decoder.decode(inflated);
}
