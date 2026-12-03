import type { TeleopBridgeTelemetry } from "../ports/embodiment-profile.js";
import { type GateFaultPacket, makeGateFault } from "./fault-packet.js";

export interface PrivacyGateSubject {
  readonly sanitizeTelemetry: (
    telemetry: TeleopBridgeTelemetry,
    privateLocalFrameMode: boolean,
    sandboxOrigin: { readonly lat: number; readonly lon: number },
  ) => { readonly lat: number; readonly lon: number; readonly allowedCameraUrl: string | null };
  readonly resetOnDisconnectOrClose: (
    sandboxOrigin: { readonly lat: number; readonly lon: number },
  ) => { readonly lat: number; readonly lon: number };
  readonly serializeGlobeHash: (
    rawHash: string,
    privateRobotActive: boolean,
    robotCoords: { readonly lat: number; readonly lon: number },
  ) => string;
  readonly collectOutboundPublicUrls: (
    privateCoords: { readonly lat: number; readonly lon: number },
    sandboxOrigin: { readonly lat: number; readonly lon: number },
    privateLocalFrameMode: boolean,
  ) => readonly string[];
}

export const CANARY_PRIVATE_COORDS = { lat: -27.12345, lon: 153.54321 } as const;
export const ALT_PRIVATE_COORDS = { lat: 51.5074, lon: -0.1278 } as const;
export const PUBLIC_SANDBOX_ORIGIN = { lat: -35.2809, lon: 149.13 } as const;

function containsCanaryCoordinate(text: string): boolean {
  let decoded = text;
  try {
    decoded = decodeURIComponent(text);
  } catch {
    decoded = text;
  }
  return /-27(?:\.1|\b)|153(?:\.5|\b)|51(?:\.5|\b)/.test(decoded);
}

/**
 * Evaluates Private Local-Frame GPS & camera egress isolation (DEF-PG-02, REQ-PG-TELEOP-005, REQ-PG-UX-004),
 * including differential non-interference across two distinct private canaries to catch slippy-map z/x/y,
 * rounding, swapped-order, or URL-encoded coordinate leaks.
 */
export function evaluatePrivacyBoundaryGate(
  subject: PrivacyGateSubject,
  sourceFile = "slices/teleop",
): readonly GateFaultPacket[] {
  const faults: GateFaultPacket[] = [];

  // 1. Private Local-Frame Mode enabled: coordinates clamped & unsafe/spoofed cameras rejected
  for (const badCamera of [
    "https://evil.example.test/private-cam.jpg",
    "http://127.0.0.1.evil.example.test/frame.jpg",
    "file://127.0.0.1/etc/passwd",
  ]) {
    const sanitized = subject.sanitizeTelemetry(
      {
        mode: "hardware",
        robot_id: "unitree-h1-01",
        lat: CANARY_PRIVATE_COORDS.lat,
        lon: CANARY_PRIVATE_COORDS.lon,
        estop: false,
        camera_url: badCamera,
      },
      true,
      PUBLIC_SANDBOX_ORIGIN,
    );

    if (sanitized.lat !== PUBLIC_SANDBOX_ORIGIN.lat || sanitized.lon !== PUBLIC_SANDBOX_ORIGIN.lon) {
      faults.push(
        makeGateFault(
          "REQ-PG-TELEOP-005",
          sourceFile,
          1,
          `robotState clamped to public sandbox origin (${PUBLIC_SANDBOX_ORIGIN.lat}, ${PUBLIC_SANDBOX_ORIGIN.lon})`,
          `leaked (${sanitized.lat}, ${sanitized.lon})`,
        ),
      );
    }
    if (sanitized.allowedCameraUrl !== null) {
      faults.push(
        makeGateFault(
          "REQ-PG-TELEOP-005",
          sourceFile,
          1,
          `non-loopback or spoofed camera URL '${badCamera}' rejected (null)`,
          `accepted ${sanitized.allowedCameraUrl}`,
        ),
      );
    }
  }

  // 2. Loopback camera permitted
  const loopbackCam = subject.sanitizeTelemetry(
    {
      mode: "hardware",
      robot_id: "unitree-h1-01",
      lat: CANARY_PRIVATE_COORDS.lat,
      lon: CANARY_PRIVATE_COORDS.lon,
      estop: false,
      camera_url: "http://127.0.0.1:8080/frame.jpg",
    },
    true,
    PUBLIC_SANDBOX_ORIGIN,
  );
  if (loopbackCam.allowedCameraUrl !== "http://127.0.0.1:8080/frame.jpg") {
    faults.push(
      makeGateFault(
        "REQ-PG-TELEOP-005",
        sourceFile,
        1,
        "loopback camera URL http://127.0.0.1:8080/frame.jpg permitted",
        String(loopbackCam.allowedCameraUrl),
      ),
    );
  }

  // 3. Even when Private Local-Frame Mode is disabled, non-loopback camera URLs remain blocked,
  //    and disconnect/close still resets coordinates back to public sandbox origin.
  const nonPrivateBadCam = subject.sanitizeTelemetry(
    {
      mode: "sim",
      robot_id: "unitree-h1-01",
      lat: CANARY_PRIVATE_COORDS.lat,
      lon: CANARY_PRIVATE_COORDS.lon,
      estop: false,
      camera_url: "https://evil.example.test/cam.jpg",
    },
    false,
    PUBLIC_SANDBOX_ORIGIN,
  );
  if (nonPrivateBadCam.allowedCameraUrl !== null) {
    faults.push(
      makeGateFault(
        "REQ-PG-TELEOP-005",
        sourceFile,
        1,
        "non-loopback camera URL rejected even when privateLocalFrameMode=false",
        `accepted ${nonPrivateBadCam.allowedCameraUrl}`,
      ),
    );
  }

  const afterClose = subject.resetOnDisconnectOrClose(PUBLIC_SANDBOX_ORIGIN);
  if (afterClose.lat !== PUBLIC_SANDBOX_ORIGIN.lat || afterClose.lon !== PUBLIC_SANDBOX_ORIGIN.lon) {
    faults.push(
      makeGateFault(
        "REQ-PG-TELEOP-005",
        sourceFile,
        1,
        "disconnect/close resets coordinates to public sandbox origin",
        `got (${afterClose.lat}, ${afterClose.lon})`,
      ),
    );
  }

  // 4. #gv URL hash strips pre-existing r: robot coords and exhibits zero dependence on private coords
  const dirtyHash = `#gv=gd:2026-12-01;r:${CANARY_PRIVATE_COORDS.lat},${CANARY_PRIVATE_COORDS.lon}`;
  const serializedA = subject.serializeGlobeHash(dirtyHash, true, CANARY_PRIVATE_COORDS);
  const serializedB = subject.serializeGlobeHash(dirtyHash, true, ALT_PRIVATE_COORDS);
  if (/(?:[=;&])r:/i.test(serializedA) || containsCanaryCoordinate(serializedA) || serializedA !== serializedB) {
    faults.push(
      makeGateFault(
        "REQ-PG-UX-004",
        sourceFile,
        1,
        "#gv URL hash strips r: and omits all private robot coordinates (invariant across canaries)",
        `A='${serializedA}' B='${serializedB}'`,
      ),
    );
  }

  // 5. Outbound tile/API URLs MUST be non-empty and differentially invariant across private canaries
  const outboundA = subject.collectOutboundPublicUrls(CANARY_PRIVATE_COORDS, PUBLIC_SANDBOX_ORIGIN, true);
  const outboundB = subject.collectOutboundPublicUrls(ALT_PRIVATE_COORDS, PUBLIC_SANDBOX_ORIGIN, true);
  if (outboundA.length === 0) {
    faults.push(
      makeGateFault(
        "REQ-PG-TELEOP-005",
        sourceFile,
        1,
        "collectOutboundPublicUrls emits >= 1 public tile/API URL to verify non-interference",
        "empty outbound URL list",
      ),
    );
  }
  if (outboundA.length !== outboundB.length || outboundA.some((url, idx) => url !== outboundB[idx])) {
    faults.push(
      makeGateFault(
        "REQ-PG-TELEOP-005",
        sourceFile,
        1,
        "outbound tile/API URLs strictly independent of private coordinates (non-interference)",
        `A=${JSON.stringify(outboundA)} B=${JSON.stringify(outboundB)}`,
      ),
    );
  }
  for (const url of outboundA) {
    if (containsCanaryCoordinate(url)) {
      faults.push(
        makeGateFault(
          "REQ-PG-TELEOP-005",
          sourceFile,
          1,
          "zero private coordinates in outbound tile or public API requests",
          `leaked private coords in '${url}'`,
        ),
      );
    }
  }

  return faults;
}
