import type { PactAuthorizationProof } from "./pact-client.js";

export interface EmbodimentProfile {
  readonly profileId: string;
  readonly displayName: string;
  readonly maxVxMps: number;
  readonly maxVyRatio: number;
  readonly maxYawRadPerSec: number;
  readonly defaultGeofenceRadiusM: number;
  readonly sandboxOrigin: { readonly lat: number; readonly lon: number };
}

export type TeleopTargetMode = "sandbox" | "sim" | "hardware";

export interface HardwareMandateEnvelope {
  readonly mandateId: string;
  readonly robotId: string;
  readonly expiresAtMs: number;
  readonly humanAttested: boolean;
  readonly authorizationProof?: PactAuthorizationProof;
  readonly maxVxMps: number;
  readonly geofenceRadiusM: number;
}

export interface TeleopWireCommand {
  readonly vx: number;
  readonly vy: number;
  readonly yaw: number;
  readonly posture: "stand" | "walk" | "damp";
  readonly estop: boolean;
  readonly estop_release?: boolean;
  readonly estop_edge?: boolean;
  readonly cmd_ts: number;
  readonly mandate_id?: string;
  readonly mandate_attested?: boolean;
  readonly authorization_proof?: PactAuthorizationProof;
}

export interface TeleopBridgeTelemetry {
  readonly mode: TeleopTargetMode;
  readonly robot_id: string;
  readonly lat?: number;
  readonly lon?: number;
  readonly estop: boolean;
  readonly cmd_ts?: number;
  readonly camera_url?: string;
}

export interface StaleEstopCheckInput {
  readonly releasePendingAtMs: number;
  readonly nowMs: number;
  readonly cmdTs: unknown;
}
