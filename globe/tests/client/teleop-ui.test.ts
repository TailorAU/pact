import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import {
  applyInboundTeleopState,
  applyMandateLimitEdit,
  applyTeleopConnecting,
  applyTeleopDisconnectOrClose,
  applyTeleopSocketOpen,
  buildLoopbackBridgeWsUrl,
  buildMandateJcsPayloadJson,
  buildTeleopDriveStep,
  buildTeleopEstopAction,
  canReleaseTeleopEstop,
  canSendDriveHeartbeat,
  createInitialTeleopState,
  evaluateClientHardwareUnlock,
  expirePendingReleaseIfTimedOut,
  isModeSelectorDisabled,
  requestTeleopEstopRelease,
} from "../../src/client/teleop-state.js";
import type { PactAuthorizationProof } from "../../src/ports/pact-client.js";
import { UNITREE_H1_REFERENCE_PROFILE } from "../../src/slices/teleop/index.js";

function computeJcsPayloadHash(params: {
  readonly mandateId: string;
  readonly robotId: string;
  readonly maxVxMps: number;
  readonly geofenceRadiusM: number;
}): string {
  const canonical = buildMandateJcsPayloadJson(params);
  return crypto.createHash("sha256").update(canonical, "utf8").digest("base64url");
}

function makeValidHardwareProof(params: {
  readonly mandateId: string;
  readonly robotId: string;
  readonly maxVxMps: number;
  readonly geofenceRadiusM: number;
  readonly nowMs: number;
}): PactAuthorizationProof {
  return {
    type: "fido2-assertion",
    principal_id: "did:key:z6MkpTHR8VNsBxYAAWHut2Geadd9jSwuBV8xRoAnwWsdvktH",
    credential_id: "cred-unitree-h1-operator-01",
    challenge_nonce: "nonce-2026-12-06-teleop",
    verifier_id: "did:web:pact-verifier.example",
    verifier_signed_nonce: true,
    asserted_at: new Date(params.nowMs).toISOString(),
    signature: "MEUCIQDKvalidSignatureExampleBase64UrlEncodedBytes0123456789",
    alg: "webauthn-es256",
    alg_version: "1.0",
    payload_hash: computeJcsPayloadHash(params),
    scope: `pact.apply.teleop:${params.robotId}`,
    effect_class: "external-irreversible",
  };
}

test("PGB-001: boots fail-closed with unitree-h1 profile ID and refuses E-Stop release while disconnected", () => {
  const state = createInitialTeleopState();
  assert.equal(state.robotId, UNITREE_H1_REFERENCE_PROFILE.profileId);
  assert.equal(state.robotId, "unitree-h1");
  assert.notEqual(state.robotId, "unitree-h1-01");
  assert.equal(state.estop, true);
  assert.equal(state.connState, "disconnected");
  assert.equal(state.receivedFirstTelemetry, false);
  assert.equal(canReleaseTeleopEstop(state), false);
  assert.equal(canSendDriveHeartbeat(state), false);
  assert.equal(isModeSelectorDisabled(state), false);

  const attempt = requestTeleopEstopRelease(state, 1_796_500_000_000);
  assert.equal(attempt.accepted, false);
  assert.equal(attempt.frame, null);
  assert.equal(attempt.state.estop, true);
  assert.equal(attempt.state.lastReason, "release_refused_disconnected");
});

test("PGB-001: refuses E-Stop release and drive heartbeats after WS open before initial teleop.state (REQ-PG-TELEOP-007 / DEF-PG-06)", () => {
  let state = createInitialTeleopState();
  state = applyTeleopConnecting(state);
  assert.equal(isModeSelectorDisabled(state), true);
  assert.equal(canReleaseTeleopEstop(state), false);

  state = applyTeleopSocketOpen(state);
  assert.equal(state.connState, "connected");
  assert.equal(state.receivedFirstTelemetry, false);
  assert.equal(state.estop, true);
  assert.equal(canReleaseTeleopEstop(state), false);
  assert.equal(canSendDriveHeartbeat(state), false);

  const preTelemetryRelease = requestTeleopEstopRelease(state, 1_796_500_000_100);
  assert.equal(preTelemetryRelease.accepted, false);
  assert.equal(preTelemetryRelease.frame, null);
  assert.equal(preTelemetryRelease.state.estop, true);
  assert.equal(preTelemetryRelease.state.lastReason, "release_refused_pre_telemetry");

  // Incomplete teleop.state missing robot_id must NOT mark telemetry confirmed
  const partial = applyInboundTeleopState(state, { type: "teleop.state", estop: true, mode: "sandbox" }, 1_796_500_000_120);
  assert.equal(partial.state.receivedFirstTelemetry, false);
  assert.equal(canReleaseTeleopEstop(partial.state), false);

  // Full initial teleop.state confirming mode + robot_id enables Release E-Stop while keeping estop=true
  const synced = applyInboundTeleopState(
    partial.state,
    {
      type: "teleop.state",
      estop: true,
      cmd_ts: 1_796_500_000_150,
      mode: "sandbox",
      robot_id: "unitree-h1",
      lat: -27.12345,
      lon: 153.54321,
      deadman_ms: 300,
      reason: "connected",
      camera_url: "https://evil.example/cam.jpg",
    },
    1_796_500_000_155,
  );
  assert.equal(synced.accepted, true);
  assert.equal(synced.state.receivedFirstTelemetry, true);
  assert.equal(synced.state.estop, true);
  assert.equal(canReleaseTeleopEstop(synced.state), true);
  // Private Local-Frame Mode pins coordinates to public sandbox origin and strips non-loopback camera_url
  assert.equal(synced.state.lat, UNITREE_H1_REFERENCE_PROFILE.sandboxOrigin.lat);
  assert.equal(synced.state.lon, UNITREE_H1_REFERENCE_PROFILE.sandboxOrigin.lon);
  assert.equal(synced.state.cameraUrl, null);
});

test("PGB-001: requires bridge teleop.state confirmation to display CLEAR and trips immediately on deadman_timeout / observer_estop (DEF-PG-04)", () => {
  let state = applyTeleopSocketOpen(applyTeleopConnecting(createInitialTeleopState()));
  state = applyInboundTeleopState(
    state,
    {
      type: "teleop.state",
      estop: true,
      cmd_ts: 10_000,
      mode: "sandbox",
      robot_id: "unitree-h1",
      reason: "connected",
      camera_url: "http://127.0.0.1:8888/frame.jpg",
    },
    10_000,
  ).state;
  assert.equal(state.cameraUrl, "http://127.0.0.1:8888/frame.jpg");

  // Clicking Release E-Stop emits teleop.release but keeps estop=true until bridge confirms!
  const rel = requestTeleopEstopRelease(state, 10_100);
  assert.equal(rel.accepted, true);
  assert.equal(rel.state.estop, true);
  assert.equal(rel.state.releasePendingAtMs, 10_100);
  assert.equal(rel.frame?.type, "teleop.release");
  assert.equal(rel.frame?.estop, false);
  assert.equal(rel.frame?.estop_release, true);
  assert.equal(rel.frame?.cmd_ts, 10_100);
  assert.equal(canSendDriveHeartbeat(rel.state), false);

  // Bridge confirms estop: false -> UI transitions to CLEAR and enables 20 Hz drive heartbeats
  const cleared = applyInboundTeleopState(
    rel.state,
    {
      type: "teleop.state",
      estop: false,
      cmd_ts: 10_110,
      mode: "sandbox",
      robot_id: "unitree-h1",
      reason: "released",
      deadman_ms: 300,
    },
    10_115,
  );
  assert.equal(cleared.state.estop, false);
  assert.equal(cleared.state.releasePendingAtMs, 0);
  assert.equal(canSendDriveHeartbeat(cleared.state), true);

  // 20 Hz drive step produces clamped teleop.drive frame
  const drive = buildTeleopDriveStep(
    cleared.state,
    { forward: 1, strafe: 1, yaw: 1, posture: "stand" },
    10_150,
  );
  assert.equal(drive.estopRequired, false);
  assert.ok(drive.frame);
  assert.equal(drive.frame.type, "teleop.drive");
  assert.equal(drive.frame.estop, false);
  assert.equal(drive.frame.posture, "walk");
  assert.ok(Math.hypot(drive.frame.vx, drive.frame.vy) <= UNITREE_H1_REFERENCE_PROFILE.maxVxMps + 1e-6);

  // Bridge 300 ms deadman watchdog trip flips UI immediately back to ENGAGED
  const deadmanTrip = applyInboundTeleopState(
    drive.state,
    {
      type: "teleop.state",
      estop: true,
      cmd_ts: 10_500,
      mode: "sandbox",
      robot_id: "unitree-h1",
      reason: "deadman_timeout",
    },
    10_505,
  );
  assert.equal(deadmanTrip.estopTripped, true);
  assert.equal(deadmanTrip.state.estop, true);
  assert.equal(deadmanTrip.state.vx, 0);
  assert.equal(deadmanTrip.state.vy, 0);
  assert.equal(deadmanTrip.state.lastReason, "deadman_timeout");
  assert.equal(canSendDriveHeartbeat(deadmanTrip.state), false);

  // Re-clear, then simulate secondary observer E-Stop trip
  const rel2 = requestTeleopEstopRelease(deadmanTrip.state, 11_000);
  const cleared2 = applyInboundTeleopState(
    rel2.state,
    { type: "teleop.state", estop: false, cmd_ts: 11_010, mode: "sandbox", robot_id: "unitree-h1", reason: "released" },
    11_015,
  );
  assert.equal(cleared2.state.estop, false);

  const observerTrip = applyInboundTeleopState(
    cleared2.state,
    {
      type: "teleop.state",
      estop: true,
      cmd_ts: 11_050,
      mode: "sandbox",
      robot_id: "unitree-h1",
      reason: "observer_estop",
    },
    11_055,
  );
  assert.equal(observerTrip.estopTripped, true);
  assert.equal(observerTrip.state.estop, true);
  assert.equal(observerTrip.state.lastReason, "observer_estop");
});

test("PGB-001: handles stale pre-release E-Stop suppression (< 450 ms) and fails closed at >= 450 ms or post-release cmd_ts", () => {
  let state = applyTeleopSocketOpen(applyTeleopConnecting(createInitialTeleopState()));
  state = applyInboundTeleopState(
    state,
    { type: "teleop.state", estop: true, cmd_ts: 9_900, mode: "sandbox", robot_id: "unitree-h1", reason: "connected" },
    9_950,
  ).state;

  const rel = requestTeleopEstopRelease(state, 10_000);
  assert.equal(rel.state.releasePendingAtMs, 10_000);

  // Stale pre-release frame (cmd_ts=9950 < 10000) within 450 ms window is suppressed
  const stale = applyInboundTeleopState(
    rel.state,
    { type: "teleop.state", estop: true, cmd_ts: 9_950, mode: "sandbox", robot_id: "unitree-h1", reason: "connected" },
    10_100,
  );
  assert.equal(stale.suppressedStaleEstop, true);
  assert.equal(stale.state.releasePendingAtMs, 10_000);

  // Same cmd_ts at t=10450 (>= 450 ms) is NOT suppressed and clears pending release fail-closed
  const expired = applyInboundTeleopState(
    rel.state,
    { type: "teleop.state", estop: true, cmd_ts: 9_950, mode: "sandbox", robot_id: "unitree-h1", reason: "connected" },
    10_450,
  );
  assert.equal(expired.suppressedStaleEstop, false);
  assert.equal(expired.state.estop, true);
  assert.equal(expired.state.releasePendingAtMs, 0);

  // Post-release cmd_ts >= releasePendingAtMs (or missing cmd_ts) fails closed immediately
  const postRelease = applyInboundTeleopState(
    rel.state,
    { type: "teleop.state", estop: true, cmd_ts: 10_000, mode: "sandbox", robot_id: "unitree-h1", reason: "release_rejected" },
    10_020,
  );
  assert.equal(postRelease.suppressedStaleEstop, false);
  assert.equal(postRelease.state.estop, true);
  assert.equal(postRelease.state.releasePendingAtMs, 0);

  const missingTs = applyInboundTeleopState(
    rel.state,
    { type: "teleop.state", estop: true, mode: "sandbox", robot_id: "unitree-h1", reason: "connected" },
    10_020,
  );
  assert.equal(missingTs.suppressedStaleEstop, false);
  assert.equal(missingTs.state.estop, true);
  assert.equal(missingTs.state.releasePendingAtMs, 0);

  // Pending release timeout helper snaps back cleanly at >= 450 ms
  const timedOut = expirePendingReleaseIfTimedOut(rel.state, 10_450);
  assert.equal(timedOut.estop, true);
  assert.equal(timedOut.releasePendingAtMs, 0);
  assert.equal(timedOut.lastReason, "release_timeout");
});

test("PGB-001: hardware mandate attestation with real RFC 8785 JCS payload_hash, immediate revocation on slider edit, and clean disconnect reset", () => {
  const nowMs = 1_796_500_000_000;
  let state = createInitialTeleopState();

  // Connect to a hardware-mode bridge
  state = applyTeleopSocketOpen(applyTeleopConnecting(state));
  state = applyInboundTeleopState(
    state,
    { type: "teleop.state", estop: true, cmd_ts: nowMs, mode: "hardware", robot_id: "unitree-h1", reason: "connected" },
    nowMs,
  ).state;

  // Unattested hardware release MUST fail closed
  const deniedRel = requestTeleopEstopRelease(state, nowMs + 10);
  assert.equal(deniedRel.accepted, false);
  assert.equal(deniedRel.state.lastReason, "release_refused_hardware_gate");

  // Unlock with real RFC 8785 JCS SHA-256 payload_hash bound to unitree-h1
  const proof = makeValidHardwareProof({
    mandateId: "urn:pact:mandate:unitree-h1-demo",
    robotId: "unitree-h1",
    maxVxMps: state.mandate.maxVxMps,
    geofenceRadiusM: state.mandate.geofenceRadiusM,
    nowMs,
  });
  const unlock = evaluateClientHardwareUnlock(
    state,
    {
      mandateId: "urn:pact:mandate:unitree-h1-demo",
      humanAttested: true,
      expiresAtMs: nowMs + 60_000,
      authorizationProof: proof,
    },
    nowMs + 20,
  );
  assert.equal(unlock.allowed, true);
  assert.equal(unlock.state.hardwareGateAllowed, true);
  assert.equal(canReleaseTeleopEstop(unlock.state), true);

  // Hardware release frame carries mandate_id, mandate_attested, and authorization_proof
  const hwRel = requestTeleopEstopRelease(unlock.state, nowMs + 30);
  assert.equal(hwRel.accepted, true);
  assert.equal(hwRel.frame?.mandate_id, "urn:pact:mandate:unitree-h1-demo");
  assert.equal(hwRel.frame?.mandate_attested, true);
  assert.equal(hwRel.frame?.authorization_proof?.payload_hash, proof.payload_hash);

  // Editing speed or geofence slider IMMEDIATELY revokes attestation & emits teleop.limits
  const edited = applyMandateLimitEdit(unlock.state, { maxVxMps: 0.5, geofenceRadiusM: 25 }, nowMs + 40);
  assert.equal(edited.state.mandate.humanAttested, false);
  assert.equal(edited.state.mandate.authorizationProof, undefined);
  assert.equal(edited.state.hardwareGateAllowed, false);
  assert.equal(edited.state.estop, true);
  assert.equal(edited.limitsFrame.type, "teleop.limits");
  assert.equal(edited.limitsFrame.max_vx_mps, 0.5);
  assert.equal(edited.limitsFrame.geofence_radius_m, 25);

  // Pilot E-Stop & disconnect reset coords cleanly and preserve wsRef until onclose
  const estopAct = buildTeleopEstopAction(edited.state, nowMs + 50);
  assert.equal(estopAct.frame.type, "teleop.estop");
  assert.equal(estopAct.frame.estop, true);
  assert.equal(estopAct.frame.estop_edge, true);

  const disc = applyTeleopDisconnectOrClose(estopAct.state, { topBarCloseRequested: true });
  assert.equal(disc.wsRefPreservedUntilOnClose, true);
  assert.equal(disc.state.connState, "disconnected");
  assert.equal(disc.state.receivedFirstTelemetry, false);
  assert.equal(disc.state.estop, true);
  assert.equal(disc.state.lat, UNITREE_H1_REFERENCE_PROFILE.sandboxOrigin.lat);
  assert.equal(disc.state.lon, UNITREE_H1_REFERENCE_PROFILE.sandboxOrigin.lon);
  assert.equal(buildLoopbackBridgeWsUrl("sec tok"), "ws://127.0.0.1:8765?token=sec%20tok");
  assert.equal(buildLoopbackBridgeWsUrl("   "), "ws://127.0.0.1:8765");
});
