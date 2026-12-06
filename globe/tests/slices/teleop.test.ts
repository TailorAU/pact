import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import path from "node:path";
import test from "node:test";
import { evaluatePact25TeleopGate } from "../../src/gates/pact25-gate.js";
import { evaluatePrivacyBoundaryGate } from "../../src/gates/privacy-gate.js";
import * as teleop from "../../src/slices/teleop/index.js";
import { computeHardwareMandatePayloadHash } from "../../src/slices/teleop/pact25-gate.js";
import { GLOBE_PACKAGE_ROOT } from "../acceptance/gherkin-runner.js";

test("M5 TELEOP-002..008: real slices/teleop passes Stage 4 evaluatePact25TeleopGate with 0 faults", () => {
  const faults = evaluatePact25TeleopGate(
    {
      evaluateHardwareAuthGate: teleop.evaluateHardwareAuthGate,
      onMandateLimitEdited: teleop.onMandateLimitEdited,
      areTargetModeButtonsDisabled: teleop.areTargetModeButtonsDisabled,
      isStalePreReleaseEstop: teleop.isStalePreReleaseEstop,
      applyBridgeEstopReleaseEdge: teleop.applyBridgeEstopReleaseEdge,
      evaluateDeadmanWatchdog: teleop.evaluateDeadmanWatchdog,
      stepTeleopWsLifecycle: teleop.stepTeleopWsLifecycle,
      evaluateObserverCommand: teleop.evaluateObserverCommand,
      enforceBridgeSecurityAndKinematics: teleop.enforceBridgeSecurityAndKinematics,
    },
    "globe/src/slices/teleop",
  );
  assert.deepEqual(faults, [], `Stage 4 PACT §25 gate faults: ${JSON.stringify(faults)}`);
});

test("M5 TELEOP-005: real slices/teleop passes Stage 4 evaluatePrivacyBoundaryGate with 0 faults", () => {
  const faults = evaluatePrivacyBoundaryGate(
    {
      sanitizeTelemetry: teleop.sanitizeTeleopTelemetryPrivacy,
      resetOnDisconnectOrClose: teleop.resetTeleopCoordsOnDisconnectOrClose,
      serializeGlobeHash: teleop.stripPrivateRobotFromGlobeHash,
      collectOutboundPublicUrls: teleop.collectOutboundPublicUrlsForTeleop,
    },
    "globe/src/slices/teleop/privacy-boundary.ts",
  );
  assert.deepEqual(faults, [], `Stage 4 Privacy gate faults: ${JSON.stringify(faults)}`);
});

test("M5 TELEOP-001 & TELEOP-003: pluggable embodiment registry, /globe-only mount, zero idle drift, and Spacebar E-Stop priority on range sliders", () => {
  const h1 = teleop.getEmbodimentProfile("unitree-h1");
  assert.ok(h1);
  assert.equal(teleop.listEmbodimentProfiles().length >= 1, true);

  const embedded = teleop.stepSandboxEmbodiment(h1, 0.25, 0.1, 0.5, "/globe/embed");
  assert.equal(embedded.mounted, false);
  assert.equal(embedded.vx, 0);

  const moving = teleop.stepSandboxEmbodiment(h1, 2.5, 0.1, 1.0, "/globe");
  assert.equal(moving.mounted, true);
  assert.equal(moving.vx, h1.maxVxMps);

  const idle = teleop.stepSandboxEmbodiment(h1, 0, 0, 1.0, "/globe");
  assert.equal(idle.lat, h1.sandboxOrigin.lat);
  assert.equal(idle.lon, h1.sandboxOrigin.lon);

  // Spacebar latches E-Stop even on focused range sliders, while yielding to text inputs/textareas
  assert.equal(teleop.shouldSpacebarTriggerEstop(" ", "INPUT", "range"), true);
  assert.equal(teleop.shouldSpacebarTriggerEstop("Spacebar", "BUTTON"), true);
  assert.equal(teleop.shouldSpacebarTriggerEstop(" ", "INPUT", "text"), false);
  assert.equal(teleop.shouldSpacebarTriggerEstop(" ", "TEXTAREA"), false);
});

test("M5 Python 3.12 loopback bridge unittest suite (globe/bridge/test_policy.py) passes", () => {
  const pythonBin = process.platform === "win32" ? "python" : "python3";
  const bridgeDir = path.join(GLOBE_PACKAGE_ROOT, "bridge");
  const run = spawnSync(pythonBin, ["-B", "-m", "unittest", "discover", "-s", bridgeDir, "-p", "test_*.py", "-v"], {
    encoding: "utf8",
  });
  assert.equal(run.status, 0, `Python bridge tests failed:\n${run.stdout}\n${run.stderr}`);
});

test("M5 regression: TS hash privacy strips encoded/uppercase/multi-param r:, strict §25.7 proof checks, lookahead geofence, and malformed observer estop", () => {
  // Encoded, uppercase, bare, and multi-param robot coordinates stripped cleanly
  for (const dirty of [
    "#gv=gd:2026-12-01;r%3A-27.12345,153.54321",
    "#GV=r:-27.12345,153.54321",
    "#gv=gd:2026-12-01%3Br:-27.12345,153.54321",
    "#foo=1&gv=r:-27.12345,153.54321",
    "#gv=gd:2026-12-01;r:%E0%A4%A", // malformed % fails closed to ""
  ]) {
    const cleaned = teleop.stripPrivateRobotFromGlobeHash(dirty, true);
    assert.equal(cleaned.includes("-27."), false, `${dirty} -> ${cleaned}`);
    assert.equal(cleaned.includes("153."), false, `${dirty} -> ${cleaned}`);
  }

  // Strict RFC 3339 asserted_at, DID whitespace, biometric bounds, verifier_id, and real JCS payload_hash validation (PGB-005)
  const now = Date.UTC(2026, 11, 3, 6, 0, 0);
  const baseMandate = {
    mandateId: "mnd_1",
    robotId: "unitree-h1-01",
    expiresAtMs: now + 60_000,
    humanAttested: true,
    maxVxMps: 0.3,
    geofenceRadiusM: 50,
  };
  const computedHash = computeHardwareMandatePayloadHash(baseMandate);
  const nodeCryptoHash = crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        geofence_radius_m: baseMandate.geofenceRadiusM,
        mandate_id: baseMandate.mandateId,
        max_vx_mps: baseMandate.maxVxMps,
        robot_id: baseMandate.robotId,
      }),
      "utf8",
    )
    .digest("base64url");
  assert.equal(computedHash, nodeCryptoHash, "Pure-TS SHA-256 JCS payload_hash must match node:crypto byte-for-byte");

  const validProof = {
    type: "fido2-assertion",
    principal_id: "did:web:operator.example",
    credential_id: "cred-1",
    challenge_nonce: "nonce-1",
    verifier_id: "did:web:bridge.example",
    asserted_at: "2026-12-03T06:00:00Z",
    signature: "sig-1",
    alg: "webauthn-es256",
    alg_version: "1",
    payload_hash: computedHash,
    scope: "pact.apply.teleop:unitree-h1-01",
    effect_class: "external-irreversible" as const,
  };
  assert.equal(
    teleop.evaluateHardwareAuthGate("hardware", "unitree-h1-01", { ...baseMandate, authorizationProof: validProof }, now).allowed,
    true,
  );
  // Mutating speed limit without re-hashing fails closed (PGB-005)
  assert.equal(
    teleop.evaluateHardwareAuthGate("hardware", "unitree-h1-01", { ...baseMandate, maxVxMps: 0.4, authorizationProof: validProof }, now).allowed,
    false,
  );
  for (const badProof of [
    { ...validProof, payload_hash: "B".repeat(43) },
    { ...validProof, payload_hash: "A".repeat(43) },
    { ...validProof, asserted_at: "2026-12-03" },
    { ...validProof, principal_id: "did:web:   " },
    { ...validProof, verifier_signed_nonce: true, verifier_id: "not-a-did" },
    {
      ...validProof,
      type: "voice-biometric",
      alg: "resemblyzer-v1",
      utterance_hash: "u1",
      match: { score: -1, threshold: -2 },
    },
  ]) {
    assert.equal(
      teleop.evaluateHardwareAuthGate("hardware", "unitree-h1-01", { ...baseMandate, authorizationProof: badProof as never }, now).allowed,
      false,
    );
  }

  // Lookahead geofence (49.95 + 0.3 * 0.25 = 50.025 > 50) blocks outward motion, port 0 & octal IPv4 origins rejected
  const lookahead = teleop.enforceBridgeSecurityAndKinematics(
    "https://globe.example.test",
    ["https://globe.example.test"],
    0.3,
    0,
    0.3,
    49.95,
    50,
    true,
  );
  assert.deepEqual(lookahead, { wsCloseCode: null, vx: 0, vy: 0 });
  assert.equal(
    teleop.enforceBridgeSecurityAndKinematics("https://globe.example.test:0", ["https://globe.example.test:0"], 0.1, 0, 0.3, 0, 50).wsCloseCode,
    1008,
  );
  assert.equal(
    teleop.enforceBridgeSecurityAndKinematics("http://127.0.0.1", ["http://0177.0.0.1"], 0.1, 0, 0.3, 0, 50).wsCloseCode,
    1008,
  );

  // Malformed non-boolean estop rejected fail-closed in evaluateObserverCommand
  const badPilotEstop = teleop.evaluateObserverCommand("pilot-1", "pilot-1", { estop: "false" } as never);
  assert.deepEqual(badPilotEstop, { accepted: false, latchedEstop: true });
});
