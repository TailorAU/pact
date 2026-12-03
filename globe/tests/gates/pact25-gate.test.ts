import assert from "node:assert/strict";
import test from "node:test";
import { evaluatePact25TeleopGate, type Pact25GateSubject } from "../../src/gates/pact25-gate.js";

const MAX_PROOF_SKEW_MS = 5 * 60_000;

function createCompliantPact25Subject(): Pact25GateSubject {
  return {
    evaluateHardwareAuthGate: (mode, connectedRobotId, mandate, nowMs) => {
      if (mode !== "hardware") {
        return { allowed: true, wireFrame: {} };
      }
      const proof = mandate.authorizationProof;
      const assertedMs = proof?.asserted_at ? Date.parse(proof.asserted_at) : Number.NaN;
      const proofFresh = Number.isFinite(assertedMs) && Math.abs(nowMs - assertedMs) <= MAX_PROOF_SKEW_MS;
      const proofValid =
        Boolean(proof) &&
        proofFresh &&
        proof?.effect_class === "external-irreversible" &&
        typeof proof.payload_hash === "string" &&
        proof.payload_hash.length >= 43 &&
        proof.scope === `pact.apply.teleop:${connectedRobotId}`;
      const allowed =
        mandate.humanAttested &&
        mandate.robotId === connectedRobotId &&
        mandate.expiresAtMs > nowMs &&
        proofValid;
      if (!allowed) {
        return { allowed: false, wireFrame: { estop: true } };
      }
      return {
        allowed: true,
        wireFrame: {
          mandate_id: mandate.mandateId,
          mandate_attested: true,
          authorization_proof: proof!,
        },
      };
    },
    onMandateLimitEdited: (mandate, newLimits) => {
      const { authorizationProof: _cleared, ...rest } = mandate;
      return {
        ...rest,
        maxVxMps: newLimits.maxVxMps ?? mandate.maxVxMps,
        geofenceRadiusM: newLimits.geofenceRadiusM ?? mandate.geofenceRadiusM,
        humanAttested: false,
      };
    },
    areTargetModeButtonsDisabled: (bridgeStatus) => bridgeStatus !== "disconnected",
    isStalePreReleaseEstop: ({ releasePendingAtMs, nowMs, cmdTs }) =>
      releasePendingAtMs > 0 &&
      nowMs >= releasePendingAtMs &&
      nowMs - releasePendingAtMs < 450 &&
      typeof cmdTs === "number" &&
      Number.isFinite(cmdTs) &&
      cmdTs < releasePendingAtMs,
    applyBridgeEstopReleaseEdge: (latchedEstop, incoming) => {
      if (incoming.estop) {
        return { latchedEstop: true, accepted: true };
      }
      if (latchedEstop) {
        if (incoming.estop_release === true) {
          return { latchedEstop: false, accepted: true };
        }
        return { latchedEstop: true, accepted: false };
      }
      return { latchedEstop: false, accepted: true };
    },
    evaluateDeadmanWatchdog: (lastCmdMonotonicMs, nowMonotonicMs, timeoutMs) => {
      const triggered = nowMonotonicMs - lastCmdMonotonicMs >= timeoutMs;
      return {
        triggered,
        command: triggered ? [0, 0, 0, "stand", true] : [0.2, 0, 0, "walk", false],
      };
    },
    stepTeleopWsLifecycle: (receivedFirstTelemetry, topBarCloseRequested) => ({
      maySendDriveHeartbeat: receivedFirstTelemetry && !topBarCloseRequested,
      wsRefPreservedUntilOnClose: true,
    }),
    evaluateObserverCommand: (activePilotId, senderClientId, incoming) => {
      if (senderClientId !== activePilotId) {
        if (incoming.estop_edge === true && incoming.estop) {
          return { accepted: true, latchedEstop: true };
        }
        return { accepted: false, latchedEstop: false };
      }
      return { accepted: true, latchedEstop: incoming.estop };
    },
    enforceBridgeSecurityAndKinematics: (
      origin,
      allowedOrigins,
      rawVx,
      rawVy,
      maxVx,
      distanceFromOriginM,
      geofenceRadiusM,
      movingOutward = false,
    ) => {
      if (!origin || origin === "null" || !allowedOrigins.includes(origin)) {
        return { wsCloseCode: 1008, vx: 0, vy: 0 };
      }
      if (typeof rawVx !== "number" || typeof rawVy !== "number" || !Number.isFinite(rawVx) || !Number.isFinite(rawVy)) {
        return { wsCloseCode: null, vx: 0, vy: 0 };
      }
      const maxVy = maxVx * 0.45;
      let vx = Math.max(-maxVx, Math.min(maxVx, rawVx));
      let vy = Math.max(-maxVy, Math.min(maxVy, rawVy));
      const speed = Math.hypot(vx, vy);
      if (speed > maxVx && speed > 0) {
        const scale = maxVx / speed;
        vx *= scale;
        vy *= scale;
      }
      if (distanceFromOriginM >= geofenceRadiusM && movingOutward) {
        vx = 0;
        vy = 0;
      }
      return { wsCloseCode: null, vx, vy };
    },
  };
}

test("Stage 4 PACT §25 gate: compliant teleop controller passes with 0 faults", () => {
  assert.deepEqual(evaluatePact25TeleopGate(createCompliantPact25Subject()), []);
});

test("Stage 4 PACT §25 cheat-tests: catches boolean-only unlock, expired proof, slider non-revocation, Infinity velocity, observer drive, and E-Stop bugs", () => {
  const base = createCompliantPact25Subject();

  // Sabotage 1: accepts humanAttested boolean without §17.6 proof + fails to revoke on slider edit + keeps mode unlocked
  const weakAuth = evaluatePact25TeleopGate({
    ...base,
    evaluateHardwareAuthGate: (_m, _r, mandate) => ({
      allowed: mandate.humanAttested,
      wireFrame: { mandate_id: mandate.mandateId },
    }),
    onMandateLimitEdited: (mandate, limits) => ({ ...mandate, maxVxMps: limits.maxVxMps ?? mandate.maxVxMps }),
    areTargetModeButtonsDisabled: () => false,
  });
  assert.ok(weakAuth.some((f) => f.req_id === "REQ-PG-TELEOP-002" && f.expected.includes("authorization_proof")));
  assert.ok(weakAuth.some((f) => f.req_id === "REQ-PG-TELEOP-002" && f.expected.includes("expired authorization_proof")));
  assert.ok(weakAuth.some((f) => f.req_id === "REQ-PG-TELEOP-002" && f.expected.includes("revokes humanAttested")));
  assert.ok(weakAuth.some((f) => f.req_id === "REQ-PG-TELEOP-002" && f.expected.includes("target-mode switcher disabled")));

  // Sabotage 2: stale-bounce guard omits Number.isFinite (-Infinity bypass) + inverted ||
  const badStaleGuard = evaluatePact25TeleopGate({
    ...base,
    isStalePreReleaseEstop: ({ releasePendingAtMs, nowMs, cmdTs }) =>
      releasePendingAtMs > 0 && nowMs - releasePendingAtMs < 450 && typeof cmdTs === "number" && cmdTs < releasePendingAtMs,
  });
  assert.ok(badStaleGuard.some((f) => f.req_id === "REQ-PG-TELEOP-003" && f.expected.includes("-Infinity")));

  // Sabotage 3: contradictory estop=true + estop_release=true unlatches instead of E-Stop winning
  const badEstopPrecedence = evaluatePact25TeleopGate({
    ...base,
    applyBridgeEstopReleaseEdge: (_latched, incoming) =>
      incoming.estop_release === true ? { latchedEstop: false, accepted: true } : { latchedEstop: true, accepted: false },
  });
  assert.ok(badEstopPrecedence.some((f) => f.req_id === "REQ-PG-TELEOP-006" && f.expected.includes("estop=true wins")));

  // Sabotage 4: Infinity velocity clamped to +0.3 instead of zeroed + observer drive accepted
  const badBridge = evaluatePact25TeleopGate({
    ...base,
    evaluateObserverCommand: () => ({ accepted: true, latchedEstop: false }),
    enforceBridgeSecurityAndKinematics: (origin, allowed, rawVx, rawVy, maxVx) => {
      if (!origin || !allowed.includes(origin)) return { wsCloseCode: 1008, vx: 0, vy: 0 };
      const vx = typeof rawVx === "number" && !Number.isNaN(rawVx) ? Math.max(-maxVx, Math.min(maxVx, rawVx)) : 0;
      const vy = typeof rawVy === "number" && !Number.isNaN(rawVy) ? Math.max(-maxVx, Math.min(maxVx, rawVy)) : 0;
      return { wsCloseCode: null, vx, vy };
    },
  });
  assert.ok(badBridge.some((f) => f.req_id === "REQ-PG-TELEOP-008" && f.expected.includes("secondary observer drive")));
  assert.ok(badBridge.some((f) => f.req_id === "REQ-PG-TELEOP-008" && f.expected.includes("Infinity")));
});
