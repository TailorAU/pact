export type RouteSecurityTier = "default" | "globe" | "worker" | "embed";

export interface SecurityPolicyConfig {
  readonly tileOrigins: readonly string[];
  readonly imageryOrigins: readonly string[];
  readonly teleopRelayOrigins: readonly string[];
  /** Defaults strictly to "'none'" unless explicit allow-listed parent origins are configured. */
  readonly embedFrameAncestors: readonly string[];
  readonly radarAllowedHosts: readonly string[];
}

export interface RouteHeaderMap {
  readonly "Content-Security-Policy": string;
  readonly "X-Content-Type-Options": "nosniff";
  readonly "Referrer-Policy": string;
}
