import { NotImplementedSliceError } from "../../ports/errors.js";
import type {
  EmbedInboundMessage,
  EmbedMessageEventLike,
  EmbedOriginPolicy,
  EmbedOutboundMessage,
} from "../../ports/embed-bridge.js";
import type { RouteHeaderMap, SecurityPolicyConfig } from "../../ports/security-policy.js";

export function computeNormalizedScreenAltitude(_zDepth: number, _zoom: number): number {
  throw new NotImplementedSliceError("REQ-PG-MAP-001", "slices/map/projection-math");
}

export function orderCustomLayerAfterBasemap(
  _styleLayers: readonly string[],
  _customLayerId: string,
): { readonly orderedLayers: readonly string[]; readonly vaoRestored: boolean } {
  throw new NotImplementedSliceError("REQ-PG-MAP-002", "slices/map/webgl2-layer");
}

export function recoverWebGlContextLoss(_activeLayerCount: number, _activeTimers: number): {
  readonly activeLayerCount: number;
  readonly clearedTimers: number;
  readonly consoleErrors: number;
} {
  throw new NotImplementedSliceError("REQ-PG-MAP-003", "slices/map/context-recovery");
}

export function buildWorkerCspHeaders(_config: SecurityPolicyConfig): RouteHeaderMap {
  throw new NotImplementedSliceError("REQ-PG-MAP-004", "slices/map/worker-csp");
}

export function handleEmbedPostMessage(
  _event: EmbedMessageEventLike,
  _expectedParent: unknown,
  _policy: EmbedOriginPolicy,
): {
  readonly accepted: boolean;
  readonly command?: EmbedInboundMessage;
  readonly outbound?: { readonly targetOrigin: string; readonly payload: EmbedOutboundMessage };
} {
  throw new NotImplementedSliceError("REQ-PG-MAP-005", "slices/map/embed-viewport");
}

export function measureIdleWebGlDrawCount(_idleWindowMs: number, _hasPulseNode: boolean): number {
  throw new NotImplementedSliceError("REQ-PG-MAP-006", "slices/map/vertical-slices");
}

export function generateAntimeridianArcAndPick(
  _fromLon: number,
  _toLon: number,
  _candidates: readonly { readonly id: string; readonly ndcZ: number }[],
): { readonly maxDeltaLonDeg: number; readonly pickedId: string | null } {
  throw new NotImplementedSliceError("REQ-PG-MAP-007", "slices/map/arcs-and-picking");
}
