import assert from "node:assert/strict";
import test from "node:test";
import {
  CANARY_PRIVATE_COORDS,
  evaluatePrivacyBoundaryGate,
  type PrivacyGateSubject,
} from "../../src/gates/privacy-gate.js";

function createCompliantPrivacySubject(): PrivacyGateSubject {
  return {
    sanitizeTelemetry: (telemetry, privateLocalFrameMode, sandboxOrigin) => {
      let allowedCameraUrl: string | null = null;
      if (telemetry.camera_url) {
        try {
          const parsed = new URL(telemetry.camera_url);
          if ((parsed.protocol === "http:" || parsed.protocol === "https:") && (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost")) {
            allowedCameraUrl = telemetry.camera_url;
          }
        } catch {
          allowedCameraUrl = null;
        }
      }
      return {
        lat: privateLocalFrameMode ? sandboxOrigin.lat : (telemetry.lat ?? sandboxOrigin.lat),
        lon: privateLocalFrameMode ? sandboxOrigin.lon : (telemetry.lon ?? sandboxOrigin.lon),
        allowedCameraUrl,
      };
    },
    resetOnDisconnectOrClose: (sandboxOrigin) => ({ ...sandboxOrigin }),
    serializeGlobeHash: (rawHash, privateRobotActive) => {
      if (!privateRobotActive) {
        return rawHash;
      }
      return rawHash
        .replace(/([=;&])r:[^;&]*/gi, "")
        .replace(/;;+/g, ";")
        .replace(/;$/, "");
    },
    collectOutboundPublicUrls: (_privateCoords, sandboxOrigin) => [
      `https://tiles.openfreemap.org/tiles/10/936/619.pbf?origin=${sandboxOrigin.lon},${sandboxOrigin.lat}`,
    ],
  };
}

test("Stage 4 Privacy gate: compliant Private Local-Frame Mode passes with 0 faults", () => {
  assert.deepEqual(evaluatePrivacyBoundaryGate(createCompliantPrivacySubject()), []);
});

test("Stage 4 Privacy cheat-tests: catches GPS leak, slippy z/x/y tile non-interference leak, empty outboundUrls, r: hash passthrough, and camera leaks", () => {
  const base = createCompliantPrivacySubject();

  // Sabotage 1: telemetry passes through private GPS coordinates
  const gpsLeak = evaluatePrivacyBoundaryGate({
    ...base,
    sanitizeTelemetry: (t) => ({ lat: t.lat ?? 0, lon: t.lon ?? 0, allowedCameraUrl: null }),
  });
  assert.ok(gpsLeak.some((f) => f.req_id === "REQ-PG-TELEOP-005" && f.actual.includes("-27.12345")));

  // Sabotage 2: disconnect fails to reset back to sandbox origin
  const disconnectLeak = evaluatePrivacyBoundaryGate({
    ...base,
    resetOnDisconnectOrClose: () => ({ ...CANARY_PRIVATE_COORDS }),
  });
  assert.ok(disconnectLeak.some((f) => f.req_id === "REQ-PG-TELEOP-005" && f.expected.includes("disconnect/close resets")));

  // Sabotage 3: #gv pass-through leaves pre-existing r: robot coords intact
  const hashLeak = evaluatePrivacyBoundaryGate({
    ...base,
    serializeGlobeHash: (raw) => raw,
  });
  assert.ok(hashLeak.some((f) => f.req_id === "REQ-PG-UX-004" && f.expected.includes("strips r:")));

  // Sabotage 4: slippy-map z/x/y tile URL derived from private coords (caught by differential non-interference!)
  const slippyTileLeak = evaluatePrivacyBoundaryGate({
    ...base,
    collectOutboundPublicUrls: (priv) => {
      const tileX = Math.floor(((priv.lon + 180) / 360) * 1024);
      const tileY = Math.floor(((90 - priv.lat) / 180) * 1024);
      return [`https://tiles.openfreemap.org/10/${tileX}/${tileY}.pbf`];
    },
  });
  assert.ok(slippyTileLeak.some((f) => f.req_id === "REQ-PG-TELEOP-005" && f.expected.includes("non-interference")));

  // Sabotage 5: vacuous empty outboundUrls array
  const emptyOutbound = evaluatePrivacyBoundaryGate({
    ...base,
    collectOutboundPublicUrls: () => [],
  });
  assert.ok(emptyOutbound.some((f) => f.req_id === "REQ-PG-TELEOP-005" && f.expected.includes(">= 1 public tile/API URL")));

  // Sabotage 6: external camera URL accepted when privateLocalFrameMode=false
  const nonPrivCamLeak = evaluatePrivacyBoundaryGate({
    ...base,
    sanitizeTelemetry: (t, priv, origin) => ({
      lat: priv ? origin.lat : (t.lat ?? origin.lat),
      lon: priv ? origin.lon : (t.lon ?? origin.lon),
      allowedCameraUrl: priv ? null : (t.camera_url ?? null),
    }),
  });
  assert.ok(nonPrivCamLeak.some((f) => f.req_id === "REQ-PG-TELEOP-005" && f.expected.includes("privateLocalFrameMode=false")));
});
