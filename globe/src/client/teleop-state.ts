/**
 * Pure ES2022 Teleop Cockpit client state machine & bridge wire protocol (PGB-001 / REQ-PG-TELEOP-001..008).
 * Imported exclusively by globe-app.ts (/globe) and globe/tests/client/teleop-ui.test.ts.
 * NEVER imported by globe-shared.ts or globe-embed.ts (/globe/embed remains strictly zero-teleop).
 */
import type {
  EmbodimentProfile,
  HardwareMandateEnvelope,
  TeleopBridgeTelemetry,
  TeleopWireCommand,
} from "../ports/embodiment-profile.js";
import type { PactAuthorizationProof } from "../ports/pact-client.js";
import {
  areTargetModeButtonsDisabled,
  evaluateHardwareAuthGate,
  getEmbodimentProfile,
  isStalePreReleaseEstop,
  MAX_DEADMAN_TIMEOUT_MS,
  onMandateLimitEdited,
  resetTeleopCoordsOnDisconnectOrClose,
  sanitizeTeleopTelemetryPrivacy,
  STALE_ESTOP_SUPPRESS_WINDOW_MS,
  stepSandboxEmbodiment,
  stepTeleopWsLifecycle,
  UNITREE_H1_REFERENCE_PROFILE,
} from "../slices/teleop/index.js";

export type BridgeConnState = "disconnected" | "connecting" | "connected";
export type WireTeleopMode = "sandbox" | "hardware";
export type TeleopPosture = "stand" | "walk" | "damp";

export const TELEOP_DRIVE_HEARTBEAT_HZ = 20;
export const TELEOP_DRIVE_INTERVAL_MS = 1000 / TELEOP_DRIVE_HEARTBEAT_HZ;
export const LOOPBACK_BRIDGE_WS_BASE = "ws://127.0.0.1:8765";

export interface TeleopDriveInput {
  readonly forward: -1 | 0 | 1;
  readonly strafe: -1 | 0 | 1;
  readonly yaw: -1 | 0 | 1;
  readonly posture: TeleopPosture;
}

export interface TeleopClientState {
  readonly connState: BridgeConnState;
  readonly receivedFirstTelemetry: boolean;
  readonly topBarCloseRequested: boolean;
  readonly estop: boolean;
  readonly releasePendingAtMs: number;
  readonly mode: WireTeleopMode;
  readonly robotId: string;
  readonly privateLocalFrameMode: boolean;
  readonly lat: number;
  readonly lon: number;
  readonly vx: number;
  readonly vy: number;
  readonly yaw: number;
  readonly posture: TeleopPosture;
  readonly deadmanMs: number;
  readonly lastReason: string;
  readonly lastCmdTs: number | null;
  readonly cameraUrl: string | null;
  readonly mandate: HardwareMandateEnvelope;
  readonly hardwareGateAllowed: boolean;
}

export interface TeleopEstopFrame {
  readonly type: "teleop.estop";
  readonly estop: true;
  readonly estop_edge: true;
  readonly cmd_ts: number;
}

export interface TeleopReleaseFrame extends TeleopWireCommand {
  readonly type: "teleop.release";
  readonly estop: false;
  readonly estop_release: true;
}

export interface TeleopDriveFrame extends TeleopWireCommand {
  readonly type: "teleop.drive";
  readonly estop: false;
}

export interface TeleopLimitsFrame {
  readonly type: "teleop.limits";
  readonly max_vx_mps: number;
  readonly geofence_radius_m: number;
  readonly cmd_ts: number;
}

export type TeleopOutboundFrame =
  | TeleopEstopFrame
  | TeleopReleaseFrame
  | TeleopDriveFrame
  | TeleopLimitsFrame;

const VALID_POSTURES = new Set<TeleopPosture>(["stand", "walk", "damp"]);
const IMMEDIATE_ESTOP_REASONS = new Set<string>([
  "pilot_estop",
  "observer_estop",
  "deadman_timeout",
  "release_rejected",
  "pilot_disconnected",
]);

function normalizeZero(n: number): number {
  return Object.is(n, -0) ? 0 : n;
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function toIntMs(nowMs: number): number {
  return Number.isFinite(nowMs) ? Math.floor(nowMs) : Math.floor(Date.now());
}

export function resolveActiveProfile(robotId: string): EmbodimentProfile {
  return getEmbodimentProfile(robotId) ?? UNITREE_H1_REFERENCE_PROFILE;
}

export function buildLoopbackBridgeWsUrl(authToken?: string): string {
  const trimmed = typeof authToken === "string" ? authToken.trim() : "";
  if (!trimmed) {
    return LOOPBACK_BRIDGE_WS_BASE;
  }
  return `${LOOPBACK_BRIDGE_WS_BASE}?token=${encodeURIComponent(trimmed)}`;
}

/**
 * Produces exact RFC 8785 JCS canonical JSON over the hardware mandate parameters
 * matching globe/bridge/policy.py and slices/teleop/pact25-gate.ts (PGB-005).
 */
export function buildMandateJcsPayloadJson(params: {
  readonly mandateId: string;
  readonly robotId: string;
  readonly maxVxMps: number;
  readonly geofenceRadiusM: number;
}): string {
  return JSON.stringify({
    geofence_radius_m: normalizeZero(params.geofenceRadiusM),
    mandate_id: params.mandateId,
    max_vx_mps: normalizeZero(params.maxVxMps),
    robot_id: params.robotId,
  });
}

export function createInitialTeleopState(profile: EmbodimentProfile = UNITREE_H1_REFERENCE_PROFILE): TeleopClientState {
  const origin = resetTeleopCoordsOnDisconnectOrClose(profile.sandboxOrigin);
  return {
    connState: "disconnected",
    receivedFirstTelemetry: false,
    topBarCloseRequested: false,
    estop: true,
    releasePendingAtMs: 0,
    mode: "sandbox",
    robotId: profile.profileId,
    privateLocalFrameMode: true,
    lat: origin.lat,
    lon: origin.lon,
    vx: 0,
    vy: 0,
    yaw: 0,
    posture: "stand",
    deadmanMs: MAX_DEADMAN_TIMEOUT_MS,
    lastReason: "boot_latched",
    lastCmdTs: null,
    cameraUrl: null,
    mandate: {
      mandateId: "",
      robotId: profile.profileId,
      expiresAtMs: 0,
      humanAttested: false,
      maxVxMps: profile.maxVxMps,
      geofenceRadiusM: profile.defaultGeofenceRadiusM,
    },
    hardwareGateAllowed: false,
  };
}

export function canReleaseTeleopEstop(state: TeleopClientState): boolean {
  if (!state.estop) {
    return false;
  }
  if (state.connState !== "connected" || !state.receivedFirstTelemetry) {
    return false;
  }
  const lifecycle = stepTeleopWsLifecycle(state.receivedFirstTelemetry, state.topBarCloseRequested);
  if (!lifecycle.maySendDriveHeartbeat) {
    return false;
  }
  if (state.mode === "hardware" && !state.hardwareGateAllowed) {
    return false;
  }
  return true;
}

export function canSendDriveHeartbeat(state: TeleopClientState): boolean {
  if (state.connState !== "connected" || state.estop || !state.receivedFirstTelemetry) {
    return false;
  }
  const lifecycle = stepTeleopWsLifecycle(state.receivedFirstTelemetry, state.topBarCloseRequested);
  if (!lifecycle.maySendDriveHeartbeat) {
    return false;
  }
  if (state.mode === "hardware" && !state.hardwareGateAllowed) {
    return false;
  }
  return true;
}

export function isModeSelectorDisabled(state: TeleopClientState): boolean {
  return areTargetModeButtonsDisabled(state.connState);
}

export function applyTeleopConnecting(state: TeleopClientState): TeleopClientState {
  return {
    ...state,
    connState: "connecting",
    receivedFirstTelemetry: false,
    topBarCloseRequested: false,
    estop: true,
    releasePendingAtMs: 0,
    vx: 0,
    vy: 0,
    yaw: 0,
    lastReason: "connecting",
  };
}

export function applyTeleopSocketOpen(state: TeleopClientState): TeleopClientState {
  return {
    ...state,
    connState: "connected",
    receivedFirstTelemetry: false,
    estop: true,
    releasePendingAtMs: 0,
    vx: 0,
    vy: 0,
    yaw: 0,
    lastReason: "awaiting_telemetry",
  };
}

export function applyTeleopDisconnectOrClose(
  state: TeleopClientState,
  options: { readonly topBarCloseRequested?: boolean; readonly reason?: string } = {},
): {
  readonly state: TeleopClientState;
  readonly wsRefPreservedUntilOnClose: boolean;
} {
  const topBarClose = options.topBarCloseRequested === true;
  const lifecycle = stepTeleopWsLifecycle(false, topBarClose);
  const profile = resolveActiveProfile(state.robotId);
  const resetCoords = resetTeleopCoordsOnDisconnectOrClose(profile.sandboxOrigin);
  return {
    state: {
      ...state,
      connState: "disconnected",
      receivedFirstTelemetry: false,
      topBarCloseRequested: topBarClose,
      estop: true,
      releasePendingAtMs: 0,
      lat: resetCoords.lat,
      lon: resetCoords.lon,
      vx: 0,
      vy: 0,
      yaw: 0,
      posture: "stand",
      cameraUrl: null,
      lastReason: options.reason ?? "disconnected",
    },
    wsRefPreservedUntilOnClose: lifecycle.wsRefPreservedUntilOnClose,
  };
}

export function buildTeleopEstopAction(
  state: TeleopClientState,
  nowMs: number,
  reason = "pilot_estop",
): { readonly state: TeleopClientState; readonly frame: TeleopEstopFrame } {
  const cmdTs = toIntMs(nowMs);
  return {
    state: {
      ...state,
      estop: true,
      releasePendingAtMs: 0,
      vx: 0,
      vy: 0,
      yaw: 0,
      posture: "stand",
      lastReason: reason,
    },
    frame: {
      type: "teleop.estop",
      estop: true,
      estop_edge: true,
      cmd_ts: cmdTs,
    },
  };
}

/**
 * Fail-closed E-Stop release request (PGB-001 / REQ-PG-TELEOP-007 / DEF-PG-06):
 * - Refuses whenever disconnected, connecting, pre-telemetry, closing, or unattested hardware.
 * - Never flips UI `estop` to false before receiving bridge `teleop.state` confirmation (`estop: false`).
 */
export function requestTeleopEstopRelease(
  state: TeleopClientState,
  nowMs: number,
): {
  readonly accepted: boolean;
  readonly state: TeleopClientState;
  readonly frame: TeleopReleaseFrame | null;
  readonly denialReason: string | null;
} {
  if (state.connState !== "connected") {
    return {
      accepted: false,
      state: { ...state, estop: true, releasePendingAtMs: 0, lastReason: "release_refused_disconnected" },
      frame: null,
      denialReason: "Bridge must be connected before releasing E-Stop",
    };
  }
  const lifecycle = stepTeleopWsLifecycle(state.receivedFirstTelemetry, state.topBarCloseRequested);
  if (!state.receivedFirstTelemetry || !lifecycle.maySendDriveHeartbeat) {
    return {
      accepted: false,
      state: { ...state, estop: true, releasePendingAtMs: 0, lastReason: "release_refused_pre_telemetry" },
      frame: null,
      denialReason: "Awaiting initial bridge teleop.state confirming mode and robot_id",
    };
  }

  let hwWireFields: Partial<TeleopWireCommand> = {};
  if (state.mode === "hardware") {
    const verdict = evaluateHardwareAuthGate("hardware", state.robotId, state.mandate, nowMs);
    if (!verdict.allowed) {
      return {
        accepted: false,
        state: {
          ...state,
          estop: true,
          releasePendingAtMs: 0,
          hardwareGateAllowed: false,
          lastReason: "release_refused_hardware_gate",
        },
        frame: null,
        denialReason: "PACT §25 hardware authorization proof required",
      };
    }
    hwWireFields = verdict.wireFrame;
  }

  const cmdTs = toIntMs(nowMs);
  const frame: TeleopReleaseFrame = {
    type: "teleop.release",
    estop: false,
    estop_release: true,
    vx: 0,
    vy: 0,
    yaw: 0,
    posture: "stand",
    cmd_ts: cmdTs,
    ...(hwWireFields.mandate_id !== undefined ? { mandate_id: hwWireFields.mandate_id } : {}),
    ...(hwWireFields.mandate_attested !== undefined ? { mandate_attested: hwWireFields.mandate_attested } : {}),
    ...(hwWireFields.authorization_proof !== undefined ? { authorization_proof: hwWireFields.authorization_proof } : {}),
  };

  return {
    accepted: true,
    state: {
      ...state,
      // Stay fail-closed latched until bridge teleop.state confirms estop: false!
      estop: true,
      releasePendingAtMs: cmdTs,
      lastReason: "release_pending",
    },
    frame,
    denialReason: null,
  };
}

export function expirePendingReleaseIfTimedOut(state: TeleopClientState, nowMs: number): TeleopClientState {
  if (state.releasePendingAtMs <= 0) {
    return state;
  }
  const elapsed = nowMs - state.releasePendingAtMs;
  if (!Number.isFinite(elapsed) || elapsed < 0 || elapsed >= STALE_ESTOP_SUPPRESS_WINDOW_MS) {
    return {
      ...state,
      estop: true,
      releasePendingAtMs: 0,
      vx: 0,
      vy: 0,
      yaw: 0,
      lastReason: "release_timeout",
    };
  }
  return state;
}

export interface InboundTeleopStateResult {
  readonly accepted: boolean;
  readonly state: TeleopClientState;
  readonly suppressedStaleEstop: boolean;
  readonly estopTripped: boolean;
}

/**
 * Parses ALL inbound `teleop.state` fields (`estop`, `cmd_ts`, `lat`, `lon`, `mode`, `robot_id`,
 * `camera_url`, `reason`, `deadman_ms`, `vx`, `vy`, `yaw`, `posture`, `max_vx_mps`, `geofence_radius_m`)
 * and enforces stale-bounce suppression, Private Local-Frame privacy isolation, and fail-closed E-Stop.
 */
export function applyInboundTeleopState(
  state: TeleopClientState,
  rawMsg: unknown,
  nowMs: number,
): InboundTeleopStateResult {
  if (!rawMsg || typeof rawMsg !== "object" || Array.isArray(rawMsg)) {
    return { accepted: false, state, suppressedStaleEstop: false, estopTripped: false };
  }
  const msg = rawMsg as Record<string, unknown>;
  const msgType = typeof msg["type"] === "string" ? msg["type"] : null;
  if (msgType !== null && msgType !== "teleop.state") {
    return { accepted: false, state, suppressedStaleEstop: false, estopTripped: false };
  }

  const rawMode = msg["mode"];
  const normalizedMode: WireTeleopMode | null =
    rawMode === "hardware"
      ? "hardware"
      : rawMode === "sandbox" || rawMode === "sim"
        ? "sandbox"
        : null;
  const rawRobotId = typeof msg["robot_id"] === "string" ? msg["robot_id"].trim() : "";
  const hasConfirmedIdentity = normalizedMode !== null && rawRobotId.length > 0;

  const nextMode: WireTeleopMode = normalizedMode ?? state.mode;
  const nextRobotId: string = rawRobotId || state.robotId;
  const profile = resolveActiveProfile(nextRobotId);

  const rawEstop = Object.hasOwn(msg, "estop") ? msg["estop"] : undefined;
  const incomingEstop: boolean = typeof rawEstop === "boolean" ? rawEstop : true;
  const rawCmdTs = Object.hasOwn(msg, "cmd_ts") ? msg["cmd_ts"] : undefined;
  const cmdTsNum = typeof rawCmdTs === "number" && Number.isFinite(rawCmdTs) ? rawCmdTs : null;
  const reason = typeof msg["reason"] === "string" && msg["reason"].trim().length > 0 ? msg["reason"].trim() : state.lastReason;
  const deadmanMs =
    typeof msg["deadman_ms"] === "number" && Number.isFinite(msg["deadman_ms"]) && msg["deadman_ms"] > 0
      ? Math.min(MAX_DEADMAN_TIMEOUT_MS, Math.round(msg["deadman_ms"]))
      : state.deadmanMs;

  const rawLat = typeof msg["lat"] === "number" && Number.isFinite(msg["lat"]) ? msg["lat"] : undefined;
  const rawLon = typeof msg["lon"] === "number" && Number.isFinite(msg["lon"]) ? msg["lon"] : undefined;
  const rawCamUrl = typeof msg["camera_url"] === "string" ? msg["camera_url"] : undefined;

  const telemetryForPrivacy: TeleopBridgeTelemetry = {
    mode: nextMode,
    robot_id: nextRobotId,
    estop: incomingEstop,
    ...(rawLat !== undefined ? { lat: rawLat } : {}),
    ...(rawLon !== undefined ? { lon: rawLon } : {}),
    ...(cmdTsNum !== null ? { cmd_ts: cmdTsNum } : {}),
    ...(rawCamUrl !== undefined ? { camera_url: rawCamUrl } : {}),
  };

  const sanitized = sanitizeTeleopTelemetryPrivacy(
    telemetryForPrivacy,
    state.privateLocalFrameMode,
    profile.sandboxOrigin,
  );

  // If bridge reports a different robot_id, revoke prior attestation fail-closed.
  let nextMandate = state.mandate;
  let nextHwAllowed = state.hardwareGateAllowed;
  if (rawRobotId && rawRobotId !== state.mandate.robotId) {
    nextMandate = {
      mandateId: state.mandate.mandateId,
      robotId: rawRobotId,
      expiresAtMs: state.mandate.expiresAtMs,
      humanAttested: false,
      maxVxMps: state.mandate.maxVxMps,
      geofenceRadiusM: state.mandate.geofenceRadiusM,
    };
    nextHwAllowed = false;
  }

  let nextEstop = state.estop;
  let nextReleasePendingAtMs = state.releasePendingAtMs;
  let suppressedStaleEstop = false;
  let estopTripped = false;
  let nextReason = reason;

  if (incomingEstop) {
    const staleBounce =
      !IMMEDIATE_ESTOP_REASONS.has(reason) &&
      isStalePreReleaseEstop({
        releasePendingAtMs: state.releasePendingAtMs,
        nowMs,
        cmdTs: rawCmdTs,
      });

    if (staleBounce) {
      suppressedStaleEstop = true;
      nextReason = state.lastReason;
    } else {
      if (!state.estop) {
        estopTripped = true;
      }
      nextEstop = true;
      nextReleasePendingAtMs = 0;
    }
  } else {
    // Bridge explicitly confirmed estop === false; clear only if identity is confirmed.
    if (hasConfirmedIdentity || state.receivedFirstTelemetry) {
      nextEstop = false;
      nextReleasePendingAtMs = 0;
    } else {
      nextEstop = true;
    }
  }

  const nextVx =
    nextEstop || typeof msg["vx"] !== "number" || !Number.isFinite(msg["vx"]) ? 0 : normalizeZero(msg["vx"]);
  const nextVy =
    nextEstop || typeof msg["vy"] !== "number" || !Number.isFinite(msg["vy"]) ? 0 : normalizeZero(msg["vy"]);
  const nextYaw =
    nextEstop || typeof msg["yaw"] !== "number" || !Number.isFinite(msg["yaw"]) ? 0 : normalizeZero(msg["yaw"]);
  const nextPosture: TeleopPosture =
    !nextEstop && typeof msg["posture"] === "string" && VALID_POSTURES.has(msg["posture"] as TeleopPosture)
      ? (msg["posture"] as TeleopPosture)
      : "stand";

  return {
    accepted: true,
    suppressedStaleEstop,
    estopTripped,
    state: {
      ...state,
      receivedFirstTelemetry: state.receivedFirstTelemetry || hasConfirmedIdentity,
      mode: nextMode,
      robotId: nextRobotId,
      estop: nextEstop,
      releasePendingAtMs: nextReleasePendingAtMs,
      lat: sanitized.lat,
      lon: sanitized.lon,
      vx: nextVx,
      vy: nextVy,
      yaw: nextYaw,
      posture: nextPosture,
      deadmanMs,
      lastReason: nextReason,
      lastCmdTs: cmdTsNum ?? state.lastCmdTs,
      cameraUrl: Object.hasOwn(msg, "camera_url") ? sanitized.allowedCameraUrl : state.cameraUrl,
      mandate: nextMandate,
      hardwareGateAllowed: nextHwAllowed,
    },
  };
}

export function applyMandateLimitEdit(
  state: TeleopClientState,
  newLimits: { readonly maxVxMps?: number; readonly geofenceRadiusM?: number },
  nowMs: number,
): { readonly state: TeleopClientState; readonly limitsFrame: TeleopLimitsFrame } {
  const updatedMandate = onMandateLimitEdited(state.mandate, newLimits);
  const nextEstop = state.mode === "hardware" ? true : state.estop;
  return {
    state: {
      ...state,
      mandate: updatedMandate,
      hardwareGateAllowed: false,
      estop: nextEstop,
      releasePendingAtMs: nextEstop ? 0 : state.releasePendingAtMs,
      lastReason: "limits_edited_attestation_revoked",
    },
    limitsFrame: {
      type: "teleop.limits",
      max_vx_mps: updatedMandate.maxVxMps,
      geofence_radius_m: updatedMandate.geofenceRadiusM,
      cmd_ts: toIntMs(nowMs),
    },
  };
}

export function evaluateClientHardwareUnlock(
  state: TeleopClientState,
  updates: {
    readonly mandateId: string;
    readonly humanAttested: boolean;
    readonly expiresAtMs: number;
    readonly authorizationProof?: PactAuthorizationProof;
  },
  nowMs: number,
): { readonly allowed: boolean; readonly state: TeleopClientState; readonly message: string } {
  const nextMandate: HardwareMandateEnvelope = {
    mandateId: updates.mandateId.trim(),
    robotId: state.robotId,
    expiresAtMs: updates.expiresAtMs,
    humanAttested: updates.humanAttested,
    maxVxMps: state.mandate.maxVxMps,
    geofenceRadiusM: state.mandate.geofenceRadiusM,
    ...(updates.authorizationProof !== undefined ? { authorizationProof: updates.authorizationProof } : {}),
  };
  const verdict = evaluateHardwareAuthGate("hardware", state.robotId, nextMandate, nowMs);
  return {
    allowed: verdict.allowed,
    state: {
      ...state,
      mandate: nextMandate,
      hardwareGateAllowed: verdict.allowed,
    },
    message: verdict.allowed
      ? `PACT §25 Gate: authorized for ${state.robotId}`
      : "PACT §25 Gate: denied (valid signed §17.6 external-irreversible proof bound to robot_id required)",
  };
}

export function buildTeleopDriveStep(
  state: TeleopClientState,
  input: TeleopDriveInput,
  nowMs: number,
  dtSec = 1 / TELEOP_DRIVE_HEARTBEAT_HZ,
): {
  readonly state: TeleopClientState;
  readonly frame: TeleopDriveFrame | null;
  readonly estopRequired: boolean;
} {
  if (!canSendDriveHeartbeat(state)) {
    return { state, frame: null, estopRequired: false };
  }

  let hwWireFields: Partial<TeleopWireCommand> = {};
  if (state.mode === "hardware") {
    const verdict = evaluateHardwareAuthGate("hardware", state.robotId, state.mandate, nowMs);
    if (!verdict.allowed) {
      return {
        state: {
          ...state,
          estop: true,
          hardwareGateAllowed: false,
          vx: 0,
          vy: 0,
          yaw: 0,
          lastReason: "hardware_mandate_expired",
        },
        frame: null,
        estopRequired: true,
      };
    }
    hwWireFields = verdict.wireFrame;
  }

  const profile = resolveActiveProfile(state.robotId);
  const maxVx = Math.min(profile.maxVxMps, state.mandate.maxVxMps);
  const maxVy = maxVx * profile.maxVyRatio;
  let vx = input.forward * maxVx;
  let vy = input.strafe * maxVy;
  const speed = Math.hypot(vx, vy);
  if (speed > maxVx && speed > 0) {
    const scale = maxVx / speed;
    vx *= scale;
    vy *= scale;
  }
  const yaw = clamp(input.yaw * profile.maxYawRadPerSec, -profile.maxYawRadPerSec, profile.maxYawRadPerSec);
  const moving = vx !== 0 || vy !== 0 || yaw !== 0;
  const posture: TeleopPosture = moving && input.posture === "stand" ? "walk" : input.posture;

  const simStep = stepSandboxEmbodiment(
    {
      ...profile,
      maxVxMps: maxVx,
      defaultGeofenceRadiusM: state.mandate.geofenceRadiusM,
      sandboxOrigin: { lat: state.lat, lon: state.lon },
    },
    vx,
    yaw,
    dtSec,
    "/globe",
  );

function trunc4(n: number): number {
  return normalizeZero(Math.trunc(n * 10_000) / 10_000);
}

  const frame: TeleopDriveFrame = {
    type: "teleop.drive",
    estop: false,
    vx: trunc4(vx),
    vy: trunc4(vy),
    yaw: trunc4(yaw),
    posture,
    cmd_ts: toIntMs(nowMs),
    ...(hwWireFields.mandate_id !== undefined ? { mandate_id: hwWireFields.mandate_id } : {}),
    ...(hwWireFields.mandate_attested !== undefined ? { mandate_attested: hwWireFields.mandate_attested } : {}),
    ...(hwWireFields.authorization_proof !== undefined ? { authorization_proof: hwWireFields.authorization_proof } : {}),
  };

  return {
    state: {
      ...state,
      vx: frame.vx,
      vy: frame.vy,
      yaw: frame.yaw,
      posture: frame.posture,
      lat: state.privateLocalFrameMode ? state.lat : simStep.lat,
      lon: state.privateLocalFrameMode ? state.lon : simStep.lon,
    },
    frame,
    estopRequired: false,
  };
}
