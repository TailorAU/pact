import type { StaleEstopCheckInput, TeleopWireCommand } from "../../ports/embodiment-profile.js";

export const STALE_ESTOP_SUPPRESS_WINDOW_MS = 450;
export const MAX_DEADMAN_TIMEOUT_MS = 300;
const TEXT_INPUT_TYPES = new Set(["text", "search", "url", "email", "password", "tel"]);
const VALID_POSTURES = new Set(["stand", "walk", "damp"]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Spacebar triggers fail-closed E-Stop even when a range slider (`input[type="range"]`) holds focus,
 * yielding only to active text-entry controls (REQ-PG-TELEOP-003).
 */
export function shouldSpacebarTriggerEstop(
  key: string,
  focusedTagName: string,
  focusedInputType?: string,
  isContentEditable = false,
): boolean {
  if (key !== " " && key !== "Spacebar") {
    return false;
  }
  if (isContentEditable) {
    return false;
  }
  const tag = focusedTagName.trim().toUpperCase();
  if (tag === "TEXTAREA") {
    return false;
  }
  if (tag === "INPUT") {
    const normalizedType = (focusedInputType ?? "text").trim().toLowerCase();
    if (normalizedType === "range") {
      return true;
    }
    return !TEXT_INPUT_TYPES.has(normalizedType);
  }
  return true;
}

/**
 * Bounded monotonic-timestamp stale-bounce E-Stop guard (REQ-PG-TELEOP-003, DEF-PG-04):
 * Suppresses an incoming `estop=true` frame ONLY when:
 *   releasePendingAtMs > 0 AND 0 <= (nowMs - releasePendingAtMs) < 450 AND
 *   typeof cmdTs === "number" AND Number.isFinite(cmdTs) AND cmdTs < releasePendingAtMs.
 * Fails closed (returns false -> latch E-Stop immediately) on missing, non-finite, or >= releaseTs timestamps.
 */
export function isStalePreReleaseEstop(input: StaleEstopCheckInput): boolean {
  if (
    typeof input.releasePendingAtMs !== "number" ||
    !Number.isFinite(input.releasePendingAtMs) ||
    input.releasePendingAtMs <= 0 ||
    typeof input.nowMs !== "number" ||
    !Number.isFinite(input.nowMs) ||
    typeof input.cmdTs !== "number" ||
    !Number.isFinite(input.cmdTs)
  ) {
    return false;
  }
  const elapsedMs = input.nowMs - input.releasePendingAtMs;
  return elapsedMs >= 0 && elapsedMs < STALE_ESTOP_SUPPRESS_WINDOW_MS && input.cmdTs < input.releasePendingAtMs;
}

/**
 * <= 300 ms dead-man actuator zero watchdog (REQ-PG-TELEOP-004, DEF-PG-07):
 * Triggers fail-closed `(0, 0, 0, "stand", true)` whenever elapsed monotonic time >= bounded timeout
 * or clock values are invalid/regressive.
 */
export function evaluateDeadmanWatchdog(
  lastCmdMonotonicMs: number,
  nowMonotonicMs: number,
  timeoutMs: number,
): { readonly triggered: boolean; readonly command: readonly [number, number, number, string, boolean] } {
  const effectiveTimeout =
    Number.isFinite(timeoutMs) && timeoutMs > 0
      ? Math.min(MAX_DEADMAN_TIMEOUT_MS, timeoutMs)
      : MAX_DEADMAN_TIMEOUT_MS;

  if (
    !Number.isFinite(lastCmdMonotonicMs) ||
    !Number.isFinite(nowMonotonicMs) ||
    nowMonotonicMs < lastCmdMonotonicMs ||
    nowMonotonicMs - lastCmdMonotonicMs >= effectiveTimeout
  ) {
    return {
      triggered: true,
      command: [0, 0, 0, "stand", true],
    };
  }

  return {
    triggered: false,
    command: [0, 0, 0, "stand", false],
  };
}

/**
 * Enforces explicit `estop_release === true` edge to unlatch a latched bridge E-Stop,
 * with `estop === true` unconditionally winning over contradictory flags (REQ-PG-TELEOP-006, DEF-PG-05).
 */
export function applyBridgeEstopReleaseEdge(
  latchedEstop: boolean,
  incoming: TeleopWireCommand,
): { readonly latchedEstop: boolean; readonly accepted: boolean } {
  if (!isPlainObject(incoming)) {
    return { latchedEstop: true, accepted: false };
  }
  const estop = Object.hasOwn(incoming, "estop") ? incoming["estop"] : undefined;
  if (estop !== false) {
    // estop === true (or malformed non-boolean) ALWAYS wins over estop_release === true.
    return { latchedEstop: true, accepted: estop === true };
  }

  const vx = Object.hasOwn(incoming, "vx") ? incoming["vx"] : undefined;
  const vy = Object.hasOwn(incoming, "vy") ? incoming["vy"] : undefined;
  const yaw = Object.hasOwn(incoming, "yaw") ? incoming["yaw"] : undefined;
  const posture = Object.hasOwn(incoming, "posture") ? incoming["posture"] : undefined;
  const hasCmdTs = Object.hasOwn(incoming, "cmd_ts");
  const cmdTs = hasCmdTs ? incoming["cmd_ts"] : undefined;

  if (
    typeof vx !== "number" ||
    !Number.isFinite(vx) ||
    typeof vy !== "number" ||
    !Number.isFinite(vy) ||
    typeof yaw !== "number" ||
    !Number.isFinite(yaw) ||
    typeof posture !== "string" ||
    !VALID_POSTURES.has(posture) ||
    (hasCmdTs && (typeof cmdTs !== "number" || !Number.isFinite(cmdTs)))
  ) {
    return { latchedEstop: true, accepted: false };
  }

  if (latchedEstop !== false) {
    const estopRelease = Object.hasOwn(incoming, "estop_release") ? incoming["estop_release"] : undefined;
    if (estopRelease === true) {
      return { latchedEstop: false, accepted: true };
    }
    return { latchedEstop: true, accepted: false };
  }

  return { latchedEstop: false, accepted: true };
}

/**
 * Holds 20 Hz driving heartbeats until first `teleop.state` confirms mode/robot_id,
 * and keeps `wsRef` intact until `ws.onclose` during top-bar cockpit close (REQ-PG-TELEOP-007, DEF-PG-06).
 */
export function stepTeleopWsLifecycle(
  receivedFirstTelemetry: boolean,
  topBarCloseRequested: boolean,
): { readonly maySendDriveHeartbeat: boolean; readonly wsRefPreservedUntilOnClose: boolean } {
  return {
    maySendDriveHeartbeat: receivedFirstTelemetry === true && topBarCloseRequested !== true,
    wsRefPreservedUntilOnClose: true,
  };
}
