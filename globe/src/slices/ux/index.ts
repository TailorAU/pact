import { NotImplementedSliceError } from "../../ports/errors.js";

export interface ViewportRect {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export function computeResponsiveHudLayout(
  _viewportWidth: number,
  _viewportHeight: number,
  _teleopOpen: boolean,
): { readonly rects: readonly ViewportRect[]; readonly dockVisible: boolean; readonly universalAxiomsAccessible: boolean } {
  throw new NotImplementedSliceError("REQ-PG-UX-001", "slices/ux/responsive-hud");
}

export function evaluateShortcutAndModalA11y(
  _keyEvent: { readonly key: string; readonly ctrlKey: boolean; readonly metaKey: boolean; readonly altKey: boolean },
  _modalOpen: boolean,
): { readonly shortcutHandled: boolean; readonly dialogRole: string | null; readonly minTouchTargetPx: number } {
  throw new NotImplementedSliceError("REQ-PG-UX-002", "slices/ux/a11y-and-shortcuts");
}

export function handlePovCameraError(
  _cameraUrl: string,
  _retryClicked: boolean,
): { readonly povErrorUrl: string | null; readonly refreshIntervalActive: boolean } {
  throw new NotImplementedSliceError("REQ-PG-UX-003", "slices/ux/pov-error-halt");
}

export function parseAndSerializeGlobeHash(
  _rawHash: string,
  _privateRobotActive: boolean,
): { readonly validFlightIcao: string | null; readonly utcImageryDate: string | null; readonly serializedHash: string } {
  throw new NotImplementedSliceError("REQ-PG-UX-004", "slices/ux/url-hash-state");
}
