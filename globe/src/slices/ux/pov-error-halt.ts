export const POV_REFRESH_INTERVAL_MS = 220;
const MAX_CAMERA_URL_LENGTH = 2048;
const UNSAFE_URL_CHARS_RE = /[\u0000-\u0020\u007f\\@]/;

export interface PovCameraErrorOutcome {
  readonly povErrorUrl: string | null;
  readonly refreshIntervalActive: boolean;
  readonly fallbackReticleVisible: boolean;
  readonly retryControlVisible: boolean;
  readonly refreshIntervalMs: number;
}

export interface PovPollState {
  readonly activeUrl: string | null;
  readonly povErrorUrl: string | null;
  readonly refreshIntervalActive: boolean;
  readonly fallbackReticleVisible: boolean;
  readonly retryControlVisible: boolean;
}

export type PovPollEvent =
  | { readonly type: "error"; readonly cameraUrl: string }
  | { readonly type: "retry" }
  | { readonly type: "urlChanged"; readonly cameraUrl: string | null }
  | { readonly type: "reconnect"; readonly cameraUrl: string | null };

/**
 * Strictly validates that a POV camera URL is a canonical loopback http(s) URL
 * (`127.0.0.1` or `localhost`, zero credentials/obfuscation/remote hosts) without
 * importing sibling slices (REQ-PG-UX-003, REQ-PG-TELEOP-005, REQ-PG-XSEC-003).
 */
export function normalizeLocalLoopbackCameraUrl(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_CAMERA_URL_LENGTH || UNSAFE_URL_CHARS_RE.test(trimmed)) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return null;
  }
  const afterScheme = trimmed.slice(parsed.protocol.length);
  if (!afterScheme.startsWith("//")) {
    return null;
  }
  const rest = afterScheme.slice(2);
  let authorityEnd = rest.length;
  for (let i = 0; i < rest.length; i += 1) {
    const ch = rest.charCodeAt(i);
    if (ch === 47 || ch === 63 || ch === 35) {
      authorityEnd = i;
      break;
    }
  }
  const authority = rest.slice(0, authorityEnd);
  if (!authority || authority.includes("[") || authority.includes("]")) {
    return null;
  }
  const colonIdx = authority.indexOf(":");
  const rawHost = (colonIdx >= 0 ? authority.slice(0, colonIdx) : authority).toLowerCase();
  const parsedHost = parsed.hostname.toLowerCase();
  if ((rawHost !== "127.0.0.1" && rawHost !== "localhost") || rawHost !== parsedHost) {
    return null;
  }
  return trimmed;
}

/**
 * Handles local POV camera img onError by recording povErrorUrl and immediately halting
 * the 4.5 Hz (220 ms) refresh interval until Retry is clicked, camera_url changes, or
 * the bridge reconnects (REQ-PG-UX-003, DEF-PG-11). Non-loopback URLs always fail closed.
 */
export function handlePovCameraError(
  cameraUrl: string,
  retryClicked: boolean,
): PovCameraErrorOutcome {
  const normalized = normalizeLocalLoopbackCameraUrl(cameraUrl);
  if (!normalized) {
    return {
      povErrorUrl: null,
      refreshIntervalActive: false,
      fallbackReticleVisible: true,
      retryControlVisible: false,
      refreshIntervalMs: 0,
    };
  }
  if (retryClicked === true) {
    return {
      povErrorUrl: null,
      refreshIntervalActive: true,
      fallbackReticleVisible: false,
      retryControlVisible: false,
      refreshIntervalMs: POV_REFRESH_INTERVAL_MS,
    };
  }
  return {
    povErrorUrl: normalized,
    refreshIntervalActive: false,
    fallbackReticleVisible: true,
    retryControlVisible: true,
    refreshIntervalMs: 0,
  };
}

/**
 * Deterministic state machine for POV camera polling error halt & recovery lifecycle.
 * Strictly enforces loopback camera URLs on every transition and ignores stale errors
 * from superseded or disconnected URLs.
 */
export function stepPovCameraPollState(state: PovPollState, event: PovPollEvent): PovPollState {
  const currentActive = normalizeLocalLoopbackCameraUrl(state.activeUrl);
  const currentError = normalizeLocalLoopbackCameraUrl(state.povErrorUrl);

  if (event.type === "error") {
    const failedUrl = normalizeLocalLoopbackCameraUrl(event.cameraUrl);
    if (currentActive === null || failedUrl === null || failedUrl !== currentActive) {
      // Stale, disconnected, or non-loopback error events never resurrect or halt an unrelated active camera.
      const keepActive = currentActive !== null && state.refreshIntervalActive && currentError !== currentActive;
      return {
        activeUrl: currentActive,
        povErrorUrl: currentActive !== null ? currentError : null,
        refreshIntervalActive: keepActive,
        fallbackReticleVisible: !keepActive,
        retryControlVisible: currentActive !== null && currentError === currentActive,
      };
    }
    return {
      activeUrl: currentActive,
      povErrorUrl: currentActive,
      refreshIntervalActive: false,
      fallbackReticleVisible: true,
      retryControlVisible: true,
    };
  }

  if (event.type === "retry") {
    const hasUrl = currentActive !== null;
    return {
      activeUrl: currentActive,
      povErrorUrl: null,
      refreshIntervalActive: hasUrl,
      fallbackReticleVisible: !hasUrl,
      retryControlVisible: false,
    };
  }

  if (event.type === "urlChanged") {
    const nextUrl = normalizeLocalLoopbackCameraUrl(event.cameraUrl);
    if (!nextUrl) {
      return {
        activeUrl: null,
        povErrorUrl: null,
        refreshIntervalActive: false,
        fallbackReticleVisible: true,
        retryControlVisible: false,
      };
    }
    if (nextUrl === currentError) {
      // Same errored URL remains halted until explicit Retry or reconnect.
      return {
        activeUrl: nextUrl,
        povErrorUrl: currentError,
        refreshIntervalActive: false,
        fallbackReticleVisible: true,
        retryControlVisible: true,
      };
    }
    return {
      activeUrl: nextUrl,
      povErrorUrl: null,
      refreshIntervalActive: true,
      fallbackReticleVisible: false,
      retryControlVisible: false,
    };
  }

  // Reconnect clears any prior povErrorUrl and resumes polling iff a valid loopback camera URL is present.
  const reconnectedUrl = normalizeLocalLoopbackCameraUrl(event.cameraUrl);
  return {
    activeUrl: reconnectedUrl,
    povErrorUrl: null,
    refreshIntervalActive: reconnectedUrl !== null,
    fallbackReticleVisible: reconnectedUrl === null,
    retryControlVisible: false,
  };
}
