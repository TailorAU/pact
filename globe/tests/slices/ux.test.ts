import assert from "node:assert/strict";
import test from "node:test";
import { evaluatePrivacyBoundaryGate } from "../../src/gates/privacy-gate.js";
import * as teleop from "../../src/slices/teleop/index.js";
import * as ux from "../../src/slices/ux/index.js";

test("M6 UX-001: zero bounding-box overlap and zero overflow across 1440x900, 1040x900, 844x390, and 390x844 viewports", () => {
  // Zero-area rects never overlap
  assert.equal(
    ux.rectsOverlap(
      { id: "a", x: 10, y: 10, width: 0, height: 10 },
      { id: "b", x: 5, y: 5, width: 20, height: 20 },
    ),
    false,
  );

  const desktop = ux.computeResponsiveHudLayout(1440, 900, false, false);
  assert.equal(desktop.overlapCount, 0);
  assert.equal(desktop.horizontalOverflowPx, 0);
  assert.equal(desktop.verticalOverflowPx, 0);
  assert.equal(desktop.dockVisible, true);
  assert.ok(desktop.dockHorizontalClearancePx !== null && desktop.dockHorizontalClearancePx >= 24);
  assert.equal(desktop.universalAxiomsAccessible, true);

  const narrowDockOpen = ux.computeResponsiveHudLayout(1040, 900, false, false);
  assert.equal(narrowDockOpen.overlapCount, 0);
  assert.equal(narrowDockOpen.horizontalOverflowPx, 0);
  assert.equal(narrowDockOpen.verticalOverflowPx, 0);
  assert.equal(narrowDockOpen.dockVisible, true);
  assert.ok(narrowDockOpen.dockHorizontalClearancePx !== null && narrowDockOpen.dockHorizontalClearancePx >= 24);

  const narrowTeleopOpen = ux.computeResponsiveHudLayout(1040, 900, true, false);
  assert.equal(narrowTeleopOpen.overlapCount, 0);
  assert.equal(narrowTeleopOpen.horizontalOverflowPx, 0);
  assert.equal(narrowTeleopOpen.verticalOverflowPx, 0);
  assert.equal(narrowTeleopOpen.dockVisible, false);
  assert.equal(narrowTeleopOpen.dockHorizontalClearancePx, null);
  assert.ok(narrowTeleopOpen.rects.some((r) => r.id === "teleop-cockpit"));
  assert.ok(!narrowTeleopOpen.rects.some((r) => r.id === "epistemic-4d-dock"));

  const narrowBoth = ux.computeResponsiveHudLayout(1040, 900, true, true);
  assert.equal(narrowBoth.overlapCount, 0);
  assert.equal(narrowBoth.horizontalOverflowPx, 0);
  assert.equal(narrowBoth.verticalOverflowPx, 0);
  assert.ok(narrowBoth.rects.some((r) => r.id === "imagery-date-popover"));

  const mobile = ux.computeResponsiveHudLayout(390, 844, false, false);
  assert.equal(mobile.overlapCount, 0);
  assert.equal(mobile.horizontalOverflowPx, 0);
  assert.equal(mobile.verticalOverflowPx, 0);
  assert.equal(mobile.dockVisible, false);
  assert.equal(mobile.universalAxiomsAccessible, true);

  const mobilePopover = ux.computeResponsiveHudLayout(390, 844, false, true);
  assert.equal(mobilePopover.overlapCount, 0);
  assert.equal(mobilePopover.horizontalOverflowPx, 0);
  assert.equal(mobilePopover.verticalOverflowPx, 0);
  const utilityBar = mobilePopover.rects.find((r) => r.id === "mobile-utility-bar");
  const datePop = mobilePopover.rects.find((r) => r.id === "imagery-date-popover");
  assert.ok(utilityBar && datePop);
  assert.ok(datePop.y + datePop.height <= utilityBar.y, "Date popover must open strictly above mobile utility bar");

  // Boundary sweep including landscape mobile (844x390), tight desktop (640x260), and tight mobile (320x200)
  for (const [w, h] of [
    [320, 200],
    [320, 480],
    [639, 390],
    [640, 260],
    [844, 390],
    [1040, 400],
    [1440, 900],
  ] as const) {
    for (const teleopOpen of [false, true]) {
      for (const dateOpen of [false, true]) {
        const res = ux.computeResponsiveHudLayout(w, h, teleopOpen, dateOpen);
        assert.equal(res.overlapCount, 0, `Unexpected overlap at ${w}x${h} teleop=${teleopOpen} date=${dateOpen}`);
        assert.equal(res.horizontalOverflowPx, 0, `Horizontal overflow at ${w}x${h}`);
        assert.equal(res.verticalOverflowPx, 0, `Vertical overflow at ${w}x${h}`);
        if (res.dockVisible) {
          assert.ok(res.dockHorizontalClearancePx !== null && res.dockHorizontalClearancePx >= 24);
        }
      }
    }
  }

  // Undersized viewport reports honest non-zero overflow instead of masking it
  const undersized = ux.computeResponsiveHudLayout(280, 150, false, false);
  assert.ok(undersized.horizontalOverflowPx > 0);
  assert.ok(undersized.verticalOverflowPx > 0);
});

test("M6 UX-002: modifier-key (Ctrl/Meta/Alt/AltGraph), IME/defaultPrevented/editable guards, and modal ARIA semantics", () => {
  // Active single-key shortcuts ('g', '/', 'Escape') plus 'c' must NEVER fire with modifiers or IME/defaultPrevented
  for (const ev of [
    { key: "c", ctrlKey: true, metaKey: false, altKey: false },
    { key: "g", ctrlKey: true, metaKey: false, altKey: false },
    { key: "g", ctrlKey: false, metaKey: true, altKey: false },
    { key: "/", ctrlKey: true, metaKey: false, altKey: false },
    { key: "/", ctrlKey: false, metaKey: true, altKey: false },
    { key: "g", ctrlKey: false, metaKey: false, altKey: true },
    { key: "g", ctrlKey: false, metaKey: false, altKey: false, altGraphKey: true },
    {
      key: "g",
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      getModifierState: (m: string) => m === "AltGraph",
    },
    { key: "g", ctrlKey: false, metaKey: false, altKey: false, isComposing: true },
    { key: "Escape", ctrlKey: false, metaKey: false, altKey: false, isComposing: true },
    { key: "Escape", ctrlKey: true, metaKey: false, altKey: false },
    { key: "g", ctrlKey: false, metaKey: false, altKey: false, defaultPrevented: true },
  ]) {
    assert.equal(ux.evaluateShortcutAndModalA11y(ev, false).shortcutHandled, false);
    assert.equal(ux.evaluateShortcutAndModalA11y(ev, true).shortcutHandled, false);
  }

  // Single-key shortcuts work when modal is closed & target is non-editable
  const openSearch = ux.evaluateShortcutAndModalA11y(
    { key: "/", ctrlKey: false, metaKey: false, altKey: false },
    false,
  );
  assert.equal(openSearch.shortcutHandled, true);
  assert.equal(openSearch.dialogRole, null);
  assert.equal(openSearch.ariaModal, false);
  assert.ok(openSearch.minTouchTargetPx >= 36);

  // Editable input target is not hijacked by single-key shortcut
  const typingInInput = ux.evaluateShortcutAndModalA11y(
    { key: "g", ctrlKey: false, metaKey: false, altKey: false, isEditableTarget: true },
    false,
  );
  assert.equal(typingInInput.shortcutHandled, false);

  // Open modal exposes full dialog ARIA, blocks background single-key shortcuts, and dismisses on Escape
  const modalBgKey = ux.evaluateShortcutAndModalA11y(
    { key: "g", ctrlKey: false, metaKey: false, altKey: false },
    true,
  );
  assert.equal(modalBgKey.shortcutHandled, false);
  assert.equal(modalBgKey.dialogRole, "dialog");
  assert.equal(modalBgKey.ariaModal, true);
  assert.equal(modalBgKey.focusTrapActive, true);
  assert.equal(modalBgKey.escapeDismisses, true);
  assert.ok(modalBgKey.minTouchTargetPx >= 36);

  const modalEscape = ux.evaluateShortcutAndModalA11y(
    { key: "Escape", ctrlKey: false, metaKey: false, altKey: false },
    true,
  );
  assert.equal(modalEscape.shortcutHandled, true);
});

test("M6 UX-003: POV camera onError halts 220 ms timer, enforces loopback URLs, blocks stale/disconnected resurrection, and recovers cleanly", () => {
  const urlA = "http://127.0.0.1:8080/frame.jpg";
  const urlB = "http://localhost:8081/frame.jpg";

  // Non-loopback / unsafe URLs always fail closed even when retryClicked=true
  for (const badUrl of [
    "https://evil.example/cam.jpg",
    "javascript:alert(1)",
    "http://127.0.0.1.evil.example/cam.jpg",
    "http://user:pass@127.0.0.1:8080/frame.jpg",
    "http://[::1]:8080/frame.jpg",
    "http://0.0.0.0:8080/frame.jpg",
  ]) {
    assert.equal(ux.normalizeLocalLoopbackCameraUrl(badUrl), null);
    const outErr = ux.handlePovCameraError(badUrl, false);
    assert.equal(outErr.refreshIntervalActive, false);
    assert.equal(outErr.povErrorUrl, null);
    assert.equal(outErr.retryControlVisible, false);

    const outRetry = ux.handlePovCameraError(badUrl, true);
    assert.equal(outRetry.refreshIntervalActive, false);
    assert.equal(outRetry.refreshIntervalMs, 0);
  }

  const halted = ux.handlePovCameraError(urlA, false);
  assert.equal(halted.povErrorUrl, urlA);
  assert.equal(halted.refreshIntervalActive, false);
  assert.equal(halted.fallbackReticleVisible, true);
  assert.equal(halted.retryControlVisible, true);
  assert.equal(halted.refreshIntervalMs, 0);

  const retried = ux.handlePovCameraError(urlA, true);
  assert.equal(retried.povErrorUrl, null);
  assert.equal(retried.refreshIntervalActive, true);
  assert.equal(retried.fallbackReticleVisible, false);
  assert.equal(retried.retryControlVisible, false);
  assert.equal(retried.refreshIntervalMs, ux.POV_REFRESH_INTERVAL_MS);

  // State machine lifecycle
  const s0: ux.PovPollState = {
    activeUrl: urlA,
    povErrorUrl: null,
    refreshIntervalActive: true,
    fallbackReticleVisible: false,
    retryControlVisible: false,
  };

  // Empty error does NOT halt an active valid camera
  const sEmptyErr = ux.stepPovCameraPollState(s0, { type: "error", cameraUrl: "" });
  assert.equal(sEmptyErr.refreshIntervalActive, true);
  assert.equal(sEmptyErr.activeUrl, urlA);

  const s1 = ux.stepPovCameraPollState(s0, { type: "error", cameraUrl: urlA });
  assert.equal(s1.povErrorUrl, urlA);
  assert.equal(s1.refreshIntervalActive, false);
  assert.equal(s1.retryControlVisible, true);

  // Re-emitting the same failing URL keeps polling halted
  const s2 = ux.stepPovCameraPollState(s1, { type: "urlChanged", cameraUrl: urlA });
  assert.equal(s2.refreshIntervalActive, false);
  assert.equal(s2.povErrorUrl, urlA);

  // Changing to a non-loopback URL fails closed
  const sBadChange = ux.stepPovCameraPollState(s2, { type: "urlChanged", cameraUrl: "https://evil.example/cam.jpg" });
  assert.equal(sBadChange.activeUrl, null);
  assert.equal(sBadChange.refreshIntervalActive, false);

  // Stale error arriving after disconnect (activeUrl === null) MUST NOT resurrect urlA
  const sAfterDisconnect = ux.stepPovCameraPollState(sBadChange, { type: "error", cameraUrl: urlA });
  assert.equal(sAfterDisconnect.activeUrl, null);
  assert.equal(sAfterDisconnect.povErrorUrl, null);
  assert.equal(sAfterDisconnect.refreshIntervalActive, false);
  assert.equal(sAfterDisconnect.retryControlVisible, false);

  // Changing to a new valid loopback URL clears povErrorUrl and resumes polling
  const s3 = ux.stepPovCameraPollState(s2, { type: "urlChanged", cameraUrl: urlB });
  assert.equal(s3.activeUrl, urlB);
  assert.equal(s3.povErrorUrl, null);
  assert.equal(s3.refreshIntervalActive, true);

  // Late stale error from urlA MUST NOT halt polling for urlB
  const s4 = ux.stepPovCameraPollState(s3, { type: "error", cameraUrl: urlA });
  assert.equal(s4.activeUrl, urlB);
  assert.equal(s4.povErrorUrl, null);
  assert.equal(s4.refreshIntervalActive, true);

  // Error on urlB halts, then Retry resumes
  const s5 = ux.stepPovCameraPollState(s4, { type: "error", cameraUrl: urlB });
  assert.equal(s5.refreshIntervalActive, false);
  const s6 = ux.stepPovCameraPollState(s5, { type: "retry" });
  assert.equal(s6.refreshIntervalActive, true);
  assert.equal(s6.povErrorUrl, null);

  // Error then reconnect clears error and resumes; non-loopback reconnect fails closed
  const s7 = ux.stepPovCameraPollState(s6, { type: "error", cameraUrl: urlB });
  const s8 = ux.stepPovCameraPollState(s7, { type: "reconnect", cameraUrl: urlB });
  assert.equal(s8.refreshIntervalActive, true);
  assert.equal(s8.povErrorUrl, null);

  const sBadReconnect = ux.stepPovCameraPollState(s8, {
    type: "reconnect",
    cameraUrl: "http://127.0.0.1.evil.example/cam.jpg",
  });
  assert.equal(sBadReconnect.activeUrl, null);
  assert.equal(sBadReconnect.refreshIntervalActive, false);
});

test("M6 UX-004: strict ICAO hex, UTC imagery dates, UNIVERSAL jurisdiction, case normalization, and fail-closed private robot hash stripping", () => {
  // Invalid ICAO rejected, valid UTC date kept, explicit default m:epistemic preserved, private r:/robot: stripped
  const dirty = ux.parseAndSerializeGlobeHash(
    "#gv=m:epistemic;f:INVALID_ICAO;gd:2026-12-01;r:-27.12345,153.54321;robot:-27.12345,153.54321;lat:-27.12345",
    true,
  );
  assert.equal(dirty.validFlightIcao, null);
  assert.equal(dirty.utcImageryDate, "2026-12-01");
  assert.equal(dirty.mode, "epistemic");
  assert.equal(dirty.serializedHash, "#gv=m:epistemic;gd:2026-12-01");

  // Valid 6-digit hex ICAO normalized lowercase + UNIVERSAL jurisdiction supported
  const valid = ux.parseAndSerializeGlobeHash("#gv=f:7C1A2B;gd:2024-02-29;q:au-qld;l:flights,axioms", false);
  assert.equal(valid.validFlightIcao, "7c1a2b");
  assert.equal(valid.utcImageryDate, "2024-02-29");
  assert.equal(valid.jurisdiction, "AU-QLD");
  assert.deepEqual(valid.layers, ["axioms", "flights"]);
  assert.equal(valid.serializedHash, "#gv=f:7c1a2b;gd:2024-02-29;q:AU-QLD;l:axioms,flights");

  const univ = ux.parseAndSerializeGlobeHash("#gv=q:universal", false);
  assert.equal(univ.jurisdiction, "UNIVERSAL");
  assert.equal(univ.serializedHash, "#gv=q:UNIVERSAL");

  // Celestial body / solar-system deep-link tokens (b:system / b:earth / b:moon / b:mars) normalize cleanly, reject invalid bodies, and never weaken r: stripping
  const systemHash = ux.parseAndSerializeGlobeHash("#gv=b:SYSTEM;r:-27.47,153.02", true);
  assert.equal(systemHash.body, "system");
  assert.equal(systemHash.serializedHash, "#gv=b:system");

  const moonHash = ux.parseAndSerializeGlobeHash("#gv=b:MOON;r:-27.12345,153.54321", true);
  assert.equal(moonHash.body, "moon");
  assert.equal(moonHash.serializedHash, "#gv=b:moon");

  const marsHash = ux.parseAndSerializeGlobeHash("#gv=m:epistemic;b:mars;robot:-27.12,153.54", true);
  assert.equal(marsHash.body, "mars");
  assert.equal(marsHash.serializedHash, "#gv=m:epistemic;b:mars");

  const earthHash = ux.parseAndSerializeGlobeHash("#gv=b:earth;r:-27.47,153.02", true);
  assert.equal(earthHash.body, "earth");
  assert.equal(earthHash.serializedHash, "#gv=b:earth");

  const invalidBodyHash = ux.parseAndSerializeGlobeHash("#gv=b:pluto", false);
  assert.equal(invalidBodyHash.body, null);
  assert.equal(invalidBodyHash.serializedHash, "");

  // serializeGlobeHash normalizes mixed case across all fields consistently
  assert.equal(
    ux.serializeGlobeHash({
      validFlightIcao: "7C1A2B",
      utcImageryDate: "2026-12-01",
      mode: "EPISTEMIC",
      jurisdiction: "au-qld",
      layers: ["Flights", "AXIOMS"],
      timeHorizon: "NOW",
    }),
    "#gv=m:epistemic;f:7c1a2b;gd:2026-12-01;q:AU-QLD;l:axioms,flights;t:now",
  );

  // Calendar validation rejects non-existent dates and year 0000
  assert.equal(ux.parseStrictUtcImageryDate("2026-02-30"), null);
  assert.equal(ux.parseStrictUtcImageryDate("1900-02-29"), null);
  assert.equal(ux.parseStrictUtcImageryDate("0000-01-01"), null);
  assert.equal(ux.parseStrictUtcImageryDate("2000-02-29"), "2000-02-29");
  assert.equal(ux.formatUtcImageryDate(new Date(Date.UTC(2026, 11, 1, 23, 59, 59))), "2026-12-01");

  // Percent-encoded and double-encoded private robot coords stripped; triple/malformed fails closed to ""
  const singleEncoded = ux.parseAndSerializeGlobeHash("#gv=gd:2026-12-01;r%3A-27.12345%2C153.54321", true);
  assert.equal(singleEncoded.serializedHash, "#gv=gd:2026-12-01");

  const doubleEncoded = ux.parseAndSerializeGlobeHash("#gv=gd:2026-12-01;%2572%253A-27.12345%252C153.54321", true);
  assert.equal(doubleEncoded.serializedHash, "#gv=gd:2026-12-01");

  const tripleEncoded = ux.parseAndSerializeGlobeHash("#gv=gd:2026-12-01;%252572%25253A-27.12345", true);
  assert.equal(tripleEncoded.serializedHash, "");

  const malformedPct = ux.parseAndSerializeGlobeHash("#gv=gd:2026-12-01;r:%E0%A4%A", true);
  assert.equal(malformedPct.serializedHash, "");

  // Control characters & oversized hash fail closed
  assert.equal(ux.parseAndSerializeGlobeHash("#gv=gd:2026-12-01\u0000", true).serializedHash, "");
  assert.equal(ux.parseAndSerializeGlobeHash(`#gv=${"a".repeat(5000)}`, true).serializedHash, "");

  // Direct Stage 4 Privacy Boundary Gate check combining slices/teleop + real slices/ux serializer!
  const privacyFaults = evaluatePrivacyBoundaryGate(
    {
      sanitizeTelemetry: (t, priv, origin) => teleop.sanitizeTeleopTelemetryPrivacy(t, priv, origin),
      resetOnDisconnectOrClose: (origin) => teleop.resetTeleopCoordsOnDisconnectOrClose(origin),
      serializeGlobeHash: (rawHash, privateRobotActive) =>
        ux.parseAndSerializeGlobeHash(rawHash, privateRobotActive).serializedHash,
      collectOutboundPublicUrls: (priv, origin, privMode) =>
        teleop.collectOutboundPublicUrlsForTeleop(priv, origin, privMode),
    },
    "globe/src/slices/ux/url-hash-state.ts",
  );
  assert.deepEqual(privacyFaults, [], `Privacy gate faults with real UX hash serializer: ${JSON.stringify(privacyFaults)}`);
});
