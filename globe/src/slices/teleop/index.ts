import { NotImplementedSliceError } from "../../ports/errors.js";
import type {
  EmbodimentProfile,
  HardwareMandateEnvelope,
  StaleEstopCheckInput,
  TeleopBridgeTelemetry,
  TeleopTargetMode,
  TeleopWireCommand,
} from "../../ports/embodiment-profile.js";

export function stepSandboxEmbodiment(
  _profile: EmbodimentProfile,
  _vx: number,
  _yaw: number,
  _dtSec: number,
  _route: "/globe" | "/globe/embed",
): { readonly mounted: boolean; readonly lat: number; readonly lon: number; readonly vx: number } {
  throw new NotImplementedSliceError("REQ-PG-TELEOP-001", "slices/teleop/embodiment-sandbox");
}

export function evaluateHardwareAuthGate(
  _mode: TeleopTargetMode,
  _connectedRobotId: string,
  _mandate: HardwareMandateEnvelope,
  _nowMs: number,
): { readonly allowed: boolean; readonly wireFrame: Partial<TeleopWireCommand> } {
  throw new NotImplementedSliceError("REQ-PG-TELEOP-002", "slices/teleop/pact25-gate");
}

export function isStalePreReleaseEstop(_input: StaleEstopCheckInput): boolean {
  throw new NotImplementedSliceError("REQ-PG-TELEOP-003", "slices/teleop/estop-guard");
}

export function evaluateDeadmanWatchdog(
  _lastCmdMonotonicMs: number,
  _nowMonotonicMs: number,
  _timeoutMs: number,
): { readonly triggered: boolean; readonly command: readonly [number, number, number, string, boolean] } {
  throw new NotImplementedSliceError("REQ-PG-TELEOP-004", "slices/teleop/deadman-watchdog");
}

export function sanitizeTeleopTelemetryPrivacy(
  _telemetry: TeleopBridgeTelemetry,
  _privateLocalFrameMode: boolean,
  _sandboxOrigin: { readonly lat: number; readonly lon: number },
): { readonly lat: number; readonly lon: number; readonly allowedCameraUrl: string | null } {
  throw new NotImplementedSliceError("REQ-PG-TELEOP-005", "slices/teleop/privacy-boundary");
}

export function applyBridgeEstopReleaseEdge(
  _latchedEstop: boolean,
  _incoming: TeleopWireCommand,
): { readonly latchedEstop: boolean; readonly accepted: boolean } {
  throw new NotImplementedSliceError("REQ-PG-TELEOP-006", "slices/teleop/estop-release-edge");
}

export function stepTeleopWsLifecycle(
  _receivedFirstTelemetry: boolean,
  _topBarCloseRequested: boolean,
): { readonly maySendDriveHeartbeat: boolean; readonly wsRefPreservedUntilOnClose: boolean } {
  throw new NotImplementedSliceError("REQ-PG-TELEOP-007", "slices/teleop/ws-lifecycle");
}

export function enforceBridgeSecurityAndKinematics(
  _origin: string | null,
  _allowedOrigins: readonly string[],
  _vx: unknown,
  _vy: unknown,
  _maxVx: number,
  _distanceFromOriginM: number,
  _geofenceRadiusM: number,
  _movingOutward = false,
): { readonly wsCloseCode: number | null; readonly vx: number; readonly vy: number } {
  throw new NotImplementedSliceError("REQ-PG-TELEOP-008", "slices/teleop/bridge-guards");
}
