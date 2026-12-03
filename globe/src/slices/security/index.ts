import { NotImplementedSliceError } from "../../ports/errors.js";
import type { RouteHeaderMap, RouteSecurityTier, SecurityPolicyConfig } from "../../ports/security-policy.js";

export function buildRouteSecurityHeaders(
  _tier: RouteSecurityTier,
  _config: SecurityPolicyConfig,
): RouteHeaderMap {
  throw new NotImplementedSliceError("REQ-PG-XSEC-001", "slices/security/route-csp");
}

export async function runPublicMitHygieneGate(_rootDir: string): Promise<{
  readonly passed: boolean;
  readonly faults: readonly {
    readonly req_id: string;
    readonly file: string;
    readonly line: number;
    readonly expected: string;
    readonly actual: string;
  }[];
}> {
  throw new NotImplementedSliceError("REQ-PG-XSEC-002", "slices/security/public-mit-hygiene");
}

export function validateExternalEntityUrl(_candidateUrl: string): boolean {
  throw new NotImplementedSliceError("REQ-PG-XSEC-003", "slices/security/url-validators");
}

export function validateLocalCameraUrl(_candidateUrl: string): boolean {
  throw new NotImplementedSliceError("REQ-PG-XSEC-003", "slices/security/url-validators");
}

export function validateRadarHostUrl(_candidateUrl: string, _allowedHosts: readonly string[]): boolean {
  throw new NotImplementedSliceError("REQ-PG-XSEC-003", "slices/security/url-validators");
}
