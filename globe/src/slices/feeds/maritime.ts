export type MaritimeRawFrame = string | ArrayBuffer | ArrayBufferView;

export interface MaritimeDecodeResult {
  readonly decodedCount: number;
  readonly serverError: string | null;
  readonly vessels: readonly Record<string, unknown>[];
}

export interface MaritimeSocketLike {
  binaryType: string;
  addEventListener(type: "message", listener: (ev: { readonly data: unknown }) => void): void;
  addEventListener(type: "close", listener: () => void): void;
  addEventListener(type: "error", listener: () => void): void;
}

const UTF8_DECODER = new TextDecoder("utf-8", { fatal: false });

function decodeFrameToTextSync(frame: MaritimeRawFrame): string {
  if (typeof frame === "string") {
    return frame;
  }
  if (frame instanceof ArrayBuffer) {
    return UTF8_DECODER.decode(new Uint8Array(frame));
  }
  return UTF8_DECODER.decode(new Uint8Array(frame.buffer, frame.byteOffset, frame.byteLength));
}

function extractErrorMessage(rawErr: unknown): string {
  if (typeof rawErr === "string") {
    const trimmed = rawErr.trim();
    return trimmed || "maritime server error";
  }
  if (rawErr && typeof rawErr === "object" && !Array.isArray(rawErr)) {
    const errObj = rawErr as Record<string, unknown>;
    const nested = errObj["message"] ?? errObj["Message"] ?? errObj["error"] ?? errObj["Error"];
    if (typeof nested === "string" && nested.trim().length > 0) {
      return nested.trim();
    }
    try {
      const json = JSON.stringify(rawErr);
      if (json && json !== "{}") {
        return json.slice(0, 256);
      }
    } catch {
      // Fallback below.
    }
  }
  return String(rawErr).trim() || "maritime server error";
}

function classifyDecodedObject(
  text: string,
  vessels: Record<string, unknown>[],
): { readonly decoded: boolean; readonly errorMessage: string | null } {
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { decoded: false, errorMessage: null };
    }
    const rec = parsed as Record<string, unknown>;
    const hasLowerError = Object.hasOwn(rec, "error");
    const hasUpperError = Object.hasOwn(rec, "Error");
    if (hasLowerError || hasUpperError) {
      const rawErr = hasLowerError ? rec["error"] : rec["Error"];
      if (rawErr !== undefined && rawErr !== null && rawErr !== false) {
        return { decoded: true, errorMessage: extractErrorMessage(rawErr) };
      }
    }
    vessels.push(rec);
    return { decoded: true, errorMessage: null };
  } catch {
    return { decoded: false, errorMessage: null };
  }
}

/**
 * Decodes maritime AIS string, ArrayBuffer, and TypedArray frames synchronously
 * so binary vessel and server-error payloads never drop across close races (REQ-PG-FEEDS-005).
 */
export function decodeMaritimeFramesSynchronously(
  frames: readonly MaritimeRawFrame[],
): MaritimeDecodeResult {
  let decodedCount = 0;
  let serverError: string | null = null;
  const vessels: Record<string, unknown>[] = [];

  for (const frame of frames) {
    const text = decodeFrameToTextSync(frame);
    const outcome = classifyDecodedObject(text, vessels);
    if (outcome.decoded) {
      decodedCount += 1;
    }
    if (outcome.errorMessage !== null) {
      serverError = outcome.errorMessage;
    }
  }

  return { decodedCount, serverError, vessels };
}

/**
 * Configures ws.binaryType = "arraybuffer", decodes synchronous frames inline inside onMessage,
 * and awaits any asynchronous Blob decodes before settling on close (REQ-PG-FEEDS-005).
 */
export function collectMaritimeSocketWindow(ws: MaritimeSocketLike): Promise<MaritimeDecodeResult> {
  ws.binaryType = "arraybuffer";

  let decodedCount = 0;
  let serverError: string | null = null;
  const vessels: Record<string, unknown>[] = [];
  const pendingBlobs: Promise<void>[] = [];

  function ingestText(text: string): void {
    const outcome = classifyDecodedObject(text, vessels);
    if (outcome.decoded) {
      decodedCount += 1;
    }
    if (outcome.errorMessage !== null) {
      serverError = outcome.errorMessage;
    }
  }

  return new Promise<MaritimeDecodeResult>((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      void Promise.allSettled(pendingBlobs).then(() => {
        resolve({ decodedCount, serverError, vessels });
      });
    };

    ws.addEventListener("message", (ev) => {
      if (settled) {
        return;
      }
      const data = ev.data;
      if (typeof data === "string" || data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
        ingestText(decodeFrameToTextSync(data));
      } else if (
        data &&
        typeof data === "object" &&
        "text" in data &&
        typeof (data as { text: unknown }).text === "function"
      ) {
        const blobPromise = Promise.resolve()
          .then(() => (data as { text(): Promise<string> }).text())
          .then(
            (txt) => ingestText(txt),
            () => {
              // Ignore malformed Blob decode failure while keeping settlement deterministic.
            },
          );
        pendingBlobs.push(blobPromise);
      }
    });

    ws.addEventListener("close", finish);
    ws.addEventListener("error", () => {
      if (settled) {
        return;
      }
      if (serverError === null) {
        serverError = "maritime WebSocket transport error";
      }
    });
  });
}
