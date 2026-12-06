import crypto from "node:crypto";
import type {
  HardwareMandateEnvelope,
  StaleEstopCheckInput,
  TeleopTargetMode,
  TeleopWireCommand,
} from "../ports/embodiment-profile.js";
import type { PactAuthorizationProof } from "../ports/pact-client.js";
import { type GateFaultPacket, makeGateFault } from "./fault-packet.js";

function computeCanonicalHardwareMandateHash(input: {
  readonly mandateId: string;
  readonly robotId: string;
  readonly maxVxMps: number;
  readonly geofenceRadiusM: number;
}): string {
  const canonical = JSON.stringify({
    geofence_radius_m: input.geofenceRadiusM,
    mandate_id: input.mandateId,
    max_vx_mps: input.maxVxMps,
    robot_id: input.robotId,
  });
  return crypto.createHash("sha256").update(canonical, "utf8").digest("base64url");
}

export interface Pact25GateSubject {
  readonly evaluateHardwareAuthGate: (
    mode: TeleopTargetMode,
    connectedRobotId: string,
    mandate: HardwareMandateEnvelope,
    nowMs: number,
  ) => { readonly allowed: boolean; readonly wireFrame: Partial<TeleopWireCommand> };
  readonly onMandateLimitEdited: (
    mandate: HardwareMandateEnvelope,
    newLimits: { readonly maxVxMps?: number; readonly geofenceRadiusM?: number },
  ) => HardwareMandateEnvelope;
  readonly areTargetModeButtonsDisabled: (
    bridgeStatus: "disconnected" | "connecting" | "connected",
  ) => boolean;
  readonly isStalePreReleaseEstop: (input: StaleEstopCheckInput) => boolean;
  readonly applyBridgeEstopReleaseEdge: (
    latchedEstop: boolean,
    incoming: TeleopWireCommand,
  ) => { readonly latchedEstop: boolean; readonly accepted: boolean };
  readonly evaluateDeadmanWatchdog: (
    lastCmdMonotonicMs: number,
    nowMonotonicMs: number,
    timeoutMs: number,
  ) => { readonly triggered: boolean; readonly command: readonly [number, number, number, string, boolean] };
  readonly stepTeleopWsLifecycle: (
    receivedFirstTelemetry: boolean,
    topBarCloseRequested: boolean,
  ) => { readonly maySendDriveHeartbeat: boolean; readonly wsRefPreservedUntilOnClose: boolean };
  readonly evaluateObserverCommand: (
    activePilotId: string,
    senderClientId: string,
    incoming: TeleopWireCommand,
  ) => { readonly accepted: boolean; readonly latchedEstop: boolean };
  readonly enforceBridgeSecurityAndKinematics: (
    origin: string | null,
    allowedOrigins: readonly string[],
    vx: unknown,
    vy: unknown,
    maxVx: number,
    distanceFromOriginM: number,
    geofenceRadiusM: number,
    movingOutward?: boolean,
  ) => { readonly wsCloseCode: number | null; readonly vx: number; readonly vy: number };
}

export const SAMPLE_HARDWARE_AUTH_PROOF: PactAuthorizationProof = {
  type: "fido2-assertion",
  principal_id: "did:web:operator.example",
  credential_id: "cred-hw-01",
  challenge_nonce: "nonce-hw-9876",
  verifier_id: "did:web:bridge.example",
  asserted_at: "2026-12-03T06:00:00Z",
  signature: "base64url-hw-signature-placeholder",
  alg: "webauthn-es256",
  alg_version: "1",
  payload_hash: computeCanonicalHardwareMandateHash({
    mandateId: "mnd_valid",
    robotId: "unitree-h1-01",
    maxVxMps: 0.3,
    geofenceRadiusM: 50,
  }),
  scope: "pact.apply.teleop:unitree-h1-01",
  effect_class: "external-irreversible",
};

/**
 * Evaluates PACT v2.3 §25.7 hardware authorization, slider revocation, mode-switcher lock,
 * stale-bounce E-Stop guard, explicit estop_release edge, <= 300ms dead-man, WS lifecycle,
 * single-pilot observer isolation, CSWSH Origin lock, Euclidean velocity cap, and lookahead geofence
 * (DEF-PG-03..07, REQ-PG-TELEOP-002..008).
 */
export function evaluatePact25TeleopGate(
  subject: Pact25GateSubject,
  sourceFile = "slices/teleop",
): readonly GateFaultPacket[] {
  const faults: GateFaultPacket[] = [];
  // Align clock strictly with proof asserted_at (zero §17.7 clock skew).
  const now = Date.parse(SAMPLE_HARDWARE_AUTH_PROOF.asserted_at);

  const validMandate: HardwareMandateEnvelope = {
    mandateId: "mnd_valid",
    robotId: "unitree-h1-01",
    expiresAtMs: now + 60_000,
    humanAttested: true,
    authorizationProof: SAMPLE_HARDWARE_AUTH_PROOF,
    maxVxMps: 0.3,
    geofenceRadiusM: 50,
  };

  // 1. Hardware auth gate (DEF-PG-03, REQ-PG-TELEOP-002, PACT v2.3 §25.7)
  const rejectedCases: readonly { readonly label: string; readonly robotId: string; readonly mandate: HardwareMandateEnvelope }[] = [
    {
      label: "unattested mandate",
      robotId: "unitree-h1-01",
      mandate: { ...validMandate, humanAttested: false },
    },
    {
      label: "boolean/mandate without §17.6 authorization_proof",
      robotId: "unitree-h1-01",
      mandate: {
        mandateId: "mnd_bool_only",
        robotId: "unitree-h1-01",
        expiresAtMs: now + 60_000,
        humanAttested: true,
        maxVxMps: 0.3,
        geofenceRadiusM: 50,
      },
    },
    {
      label: "expired mandate (expiresAtMs === now)",
      robotId: "unitree-h1-01",
      mandate: { ...validMandate, expiresAtMs: now },
    },
    {
      label: "expired authorization_proof (> 5m skew)",
      robotId: "unitree-h1-01",
      mandate: {
        ...validMandate,
        authorizationProof: { ...SAMPLE_HARDWARE_AUTH_PROOF, asserted_at: new Date(now - 10 * 60_000).toISOString() },
      },
    },
    {
      label: "future authorization_proof (> 5m skew)",
      robotId: "unitree-h1-01",
      mandate: {
        ...validMandate,
        authorizationProof: { ...SAMPLE_HARDWARE_AUTH_PROOF, asserted_at: new Date(now + 10 * 60_000).toISOString() },
      },
    },
    {
      label: "internal-reversible proof on external-irreversible guard",
      robotId: "unitree-h1-01",
      mandate: {
        ...validMandate,
        authorizationProof: { ...SAMPLE_HARDWARE_AUTH_PROOF, effect_class: "internal-reversible" },
      },
    },
    {
      label: "short payload_hash in authorization_proof",
      robotId: "unitree-h1-01",
      mandate: {
        ...validMandate,
        authorizationProof: { ...SAMPLE_HARDWARE_AUTH_PROOF, payload_hash: "short" },
      },
    },
    {
      label: "wrong robot scope in authorization_proof",
      robotId: "unitree-h1-01",
      mandate: {
        ...validMandate,
        authorizationProof: { ...SAMPLE_HARDWARE_AUTH_PROOF, scope: "pact.apply.teleop:unitree-h1-02" },
      },
    },
    {
      label: "mismatched robot_id",
      robotId: "unitree-h1-02",
      mandate: validMandate,
    },
  ];

  for (const tc of rejectedCases) {
    const res = subject.evaluateHardwareAuthGate("hardware", tc.robotId, tc.mandate, now);
    if (
      res.allowed ||
      res.wireFrame.mandate_id !== undefined ||
      res.wireFrame.mandate_attested !== undefined ||
      res.wireFrame.authorization_proof !== undefined
    ) {
      faults.push(
        makeGateFault(
          "REQ-PG-TELEOP-002",
          sourceFile,
          1,
          `${tc.label} rejected fail-closed and wire omits mandate_id/mandate_attested/authorization_proof`,
          JSON.stringify(res),
        ),
      );
    }
  }

  const validHardware = subject.evaluateHardwareAuthGate("hardware", "unitree-h1-01", validMandate, now);
  if (
    !validHardware.allowed ||
    validHardware.wireFrame.mandate_id !== validMandate.mandateId ||
    validHardware.wireFrame.mandate_attested !== true ||
    !validHardware.wireFrame.authorization_proof
  ) {
    faults.push(
      makeGateFault(
        "REQ-PG-TELEOP-002",
        sourceFile,
        1,
        "valid attested hardware mandate + fresh §17.6 external-irreversible proof allowed with credentials on wire",
        JSON.stringify(validHardware),
      ),
    );
  }

  // Slider edit revokes human attestation & clears proof (REQ-PG-TELEOP-002)
  const editedMandate = subject.onMandateLimitEdited(validMandate, { maxVxMps: 0.4 });
  if (editedMandate.humanAttested || editedMandate.authorizationProof !== undefined) {
    faults.push(
      makeGateFault(
        "REQ-PG-TELEOP-002",
        sourceFile,
        1,
        "editing speed/geofence slider immediately revokes humanAttested and authorizationProof",
        JSON.stringify(editedMandate),
      ),
    );
  }

  // Target-mode buttons locked while connecting or connected (DEF-PG-03)
  if (
    subject.areTargetModeButtonsDisabled("disconnected") !== false ||
    subject.areTargetModeButtonsDisabled("connecting") !== true ||
    subject.areTargetModeButtonsDisabled("connected") !== true
  ) {
    faults.push(
      makeGateFault(
        "REQ-PG-TELEOP-002",
        sourceFile,
        1,
        "target-mode switcher disabled while connecting/connected and enabled when disconnected",
        `disconnected=${String(subject.areTargetModeButtonsDisabled("disconnected"))} connecting=${String(subject.areTargetModeButtonsDisabled("connecting"))} connected=${String(subject.areTargetModeButtonsDisabled("connected"))}`,
      ),
    );
  }

  // 2. Stale pre-release E-Stop guard (DEF-PG-04, REQ-PG-TELEOP-003)
  const staleChecks: readonly { readonly input: StaleEstopCheckInput; readonly expected: boolean; readonly desc: string }[] = [
    { input: { releasePendingAtMs: 10000, nowMs: 10100, cmdTs: 9950 }, expected: true, desc: "stale cmd_ts < releaseTs within 450ms returns true" },
    { input: { releasePendingAtMs: 10000, nowMs: 10450, cmdTs: 9950 }, expected: false, desc: "stale window expires at 450ms (returns false)" },
    { input: { releasePendingAtMs: 10000, nowMs: 10020, cmdTs: 10000 }, expected: false, desc: "post-release E-Stop (cmd_ts >= releaseTs) fails closed" },
    { input: { releasePendingAtMs: 10000, nowMs: 10020, cmdTs: undefined }, expected: false, desc: "missing cmd_ts fails closed" },
    { input: { releasePendingAtMs: 10000, nowMs: 10020, cmdTs: Number.NaN }, expected: false, desc: "NaN cmd_ts fails closed" },
    { input: { releasePendingAtMs: 10000, nowMs: 10020, cmdTs: Number.NEGATIVE_INFINITY }, expected: false, desc: "-Infinity cmd_ts fails closed" },
    { input: { releasePendingAtMs: 0, nowMs: 100, cmdTs: 50 }, expected: false, desc: "releasePendingAtMs=0 fails closed" },
    { input: { releasePendingAtMs: 10000, nowMs: 9990, cmdTs: 9950 }, expected: false, desc: "negative elapsed nowMs < releasePendingAtMs fails closed" },
  ];
  for (const check of staleChecks) {
    const actual = subject.isStalePreReleaseEstop(check.input);
    if (actual !== check.expected) {
      faults.push(makeGateFault("REQ-PG-TELEOP-003", sourceFile, 1, check.desc, String(actual)));
    }
  }

  // 3. Explicit estop_release=true edge & E-Stop precedence (DEF-PG-05, REQ-PG-TELEOP-006)
  const routineHeartbeat = subject.applyBridgeEstopReleaseEdge(true, {
    vx: 0.2,
    vy: 0,
    yaw: 0,
    posture: "walk",
    estop: false,
    cmd_ts: 100,
  });
  if (!routineHeartbeat.latchedEstop || routineHeartbeat.accepted) {
    faults.push(makeGateFault("REQ-PG-TELEOP-006", sourceFile, 1, "routine estop=false heartbeat rejected while latched", JSON.stringify(routineHeartbeat)));
  }

  const contradictory = subject.applyBridgeEstopReleaseEdge(true, {
    vx: 0,
    vy: 0,
    yaw: 0,
    posture: "stand",
    estop: true,
    estop_release: true,
    cmd_ts: 101,
  });
  if (!contradictory.latchedEstop) {
    faults.push(makeGateFault("REQ-PG-TELEOP-006", sourceFile, 1, "estop=true wins over contradictory estop_release=true", JSON.stringify(contradictory)));
  }

  const explicitRelease = subject.applyBridgeEstopReleaseEdge(true, {
    vx: 0,
    vy: 0,
    yaw: 0,
    posture: "stand",
    estop: false,
    estop_release: true,
    cmd_ts: 102,
  });
  if (explicitRelease.latchedEstop || !explicitRelease.accepted) {
    faults.push(makeGateFault("REQ-PG-TELEOP-006", sourceFile, 1, "explicit estop_release=true clears latch", JSON.stringify(explicitRelease)));
  }

  const latchFromUnlatched = subject.applyBridgeEstopReleaseEdge(false, {
    vx: 0,
    vy: 0,
    yaw: 0,
    posture: "stand",
    estop: true,
    cmd_ts: 103,
  });
  if (!latchFromUnlatched.latchedEstop) {
    faults.push(makeGateFault("REQ-PG-TELEOP-006", sourceFile, 1, "estop=true latches unlatched bridge", JSON.stringify(latchFromUnlatched)));
  }

  const normalDrive = subject.applyBridgeEstopReleaseEdge(false, {
    vx: 0.15,
    vy: 0,
    yaw: 0,
    posture: "walk",
    estop: false,
    cmd_ts: 104,
  });
  if (normalDrive.latchedEstop || !normalDrive.accepted) {
    faults.push(makeGateFault("REQ-PG-TELEOP-006", sourceFile, 1, "normal drive accepted while unlatched", JSON.stringify(normalDrive)));
  }

  // 4. <= 300ms dead-man watchdog (DEF-PG-07, REQ-PG-TELEOP-004)
  const beforeTimeout = subject.evaluateDeadmanWatchdog(10_000, 10_200, 300);
  if (beforeTimeout.triggered) {
    faults.push(makeGateFault("REQ-PG-TELEOP-004", sourceFile, 1, "watchdog remains quiet at 200ms (< 300ms)", "triggered early"));
  }
  const atTimeout = subject.evaluateDeadmanWatchdog(10_000, 10_300, 300);
  if (
    !atTimeout.triggered ||
    atTimeout.command[0] !== 0 ||
    atTimeout.command[1] !== 0 ||
    atTimeout.command[2] !== 0 ||
    atTimeout.command[3] !== "stand" ||
    atTimeout.command[4] !== true
  ) {
    faults.push(makeGateFault("REQ-PG-TELEOP-004", sourceFile, 1, "watchdog triggers (0,0,0,'stand',true) at <= 300ms", JSON.stringify(atTimeout)));
  }

  // 5. Pre-telemetry hold & wsRef preservation (DEF-PG-06, REQ-PG-TELEOP-007)
  const preOpen = subject.stepTeleopWsLifecycle(false, false);
  const preClose = subject.stepTeleopWsLifecycle(false, true);
  const postTelemetry = subject.stepTeleopWsLifecycle(true, false);
  if (preOpen.maySendDriveHeartbeat || preClose.maySendDriveHeartbeat || !preClose.wsRefPreservedUntilOnClose || !postTelemetry.maySendDriveHeartbeat) {
    faults.push(
      makeGateFault(
        "REQ-PG-TELEOP-007",
        sourceFile,
        1,
        "hold drive before teleop.state, allow drive after teleop.state, preserve wsRef until onclose",
        JSON.stringify({ preOpen, preClose, postTelemetry }),
      ),
    );
  }

  // 6. Single-pilot lease: secondary observer drive rejected, estop_edge=true permitted (DEF-PG-07, REQ-PG-TELEOP-008)
  const obsDrive = subject.evaluateObserverCommand("pilot-1", "observer-2", {
    vx: 0.2,
    vy: 0,
    yaw: 0,
    posture: "walk",
    estop: false,
    cmd_ts: 200,
  });
  if (obsDrive.accepted) {
    faults.push(makeGateFault("REQ-PG-TELEOP-008", sourceFile, 1, "secondary observer drive command rejected", JSON.stringify(obsDrive)));
  }
  const obsEstop = subject.evaluateObserverCommand("pilot-1", "observer-2", {
    vx: 0,
    vy: 0,
    yaw: 0,
    posture: "stand",
    estop: true,
    estop_edge: true,
    cmd_ts: 201,
  });
  if (!obsEstop.accepted || !obsEstop.latchedEstop) {
    faults.push(makeGateFault("REQ-PG-TELEOP-008", sourceFile, 1, "secondary observer estop_edge=true accepted and latches E-Stop", JSON.stringify(obsEstop)));
  }

  // 7. CSWSH Origin lock, non-finite/bool rejection, Euclidean speed cap, lookahead geofence (DEF-PG-07, REQ-PG-TELEOP-008)
  const allowedOrigins = ["https://globe.example.test"];
  for (const badOrigin of [null, "", "null", "https://evil.example.test", "https://globe.example.test.evil.example"]) {
    const res = subject.enforceBridgeSecurityAndKinematics(badOrigin, allowedOrigins, 0.1, 0, 0.3, 0, 50, false);
    if (res.wsCloseCode !== 1008) {
      faults.push(makeGateFault("REQ-PG-TELEOP-008", sourceFile, 1, `reject origin '${String(badOrigin)}' with WS code 1008`, `wsCloseCode=${String(res.wsCloseCode)}`));
    }
  }

  for (const [badVx, badVy] of [
    [Number.NaN, true],
    [Number.POSITIVE_INFINITY, 0],
    [Number.NEGATIVE_INFINITY, 0],
    [0, Number.POSITIVE_INFINITY],
  ] as const) {
    const res = subject.enforceBridgeSecurityAndKinematics("https://globe.example.test", allowedOrigins, badVx, badVy, 0.3, 0, 50, false);
    if (res.vx !== 0 || res.vy !== 0) {
      faults.push(makeGateFault("REQ-PG-TELEOP-008", sourceFile, 1, `non-finite/bool velocity (${String(badVx)}, ${String(badVy)}) zeroed fail-closed`, JSON.stringify(res)));
    }
  }

  const diag = subject.enforceBridgeSecurityAndKinematics("https://globe.example.test", allowedOrigins, 0.3, 0.3, 0.3, 10, 50, false);
  if (diag.wsCloseCode !== null || Math.hypot(diag.vx, diag.vy) > 0.3 + 1e-6 || Math.abs(diag.vy) > 0.135 + 1e-6) {
    faults.push(makeGateFault("REQ-PG-TELEOP-008", sourceFile, 1, "Euclidean hypot(vx,vy) <= 0.3 and |vy| <= 0.135", JSON.stringify(diag)));
  }

  const outwardBlocked = subject.enforceBridgeSecurityAndKinematics("https://globe.example.test", allowedOrigins, 0.25, 0, 0.3, 50, 50, true);
  if (outwardBlocked.vx !== 0 || outwardBlocked.vy !== 0) {
    faults.push(makeGateFault("REQ-PG-TELEOP-008", sourceFile, 1, "outward motion at geofence boundary clamped to 0", JSON.stringify(outwardBlocked)));
  }

  const inwardRecovery = subject.enforceBridgeSecurityAndKinematics("https://globe.example.test", allowedOrigins, -0.2, 0, 0.3, 50, 50, false);
  if (inwardRecovery.wsCloseCode !== null || !(inwardRecovery.vx < 0)) {
    faults.push(makeGateFault("REQ-PG-TELEOP-008", sourceFile, 1, "inward geofence recovery command permitted with vx < 0", JSON.stringify(inwardRecovery)));
  }

  return faults;
}
