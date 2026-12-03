Feature: Multi-Viewport Responsive HUD, Accessibility, CSP, and Public MIT Hygiene
  PACT Globe guarantees zero-overlap responsive layout across viewports, strict keyboard, POV, and URL
  sanitization, four-tier route-scoped CSP, and zero secrets or customer names anywhere in the repo.

  @REQ-PG-UX-001
  Scenario: Render zero HUD overlaps across 1440x900, 1040x900, and 390x844 viewports
    Given /globe is loaded at 1440x900, 1040x900 (4D dock open and then Teleop Cockpit open), and 390x844 (imagery date popover open)
    When DOM bounding rectangles of all HUD surfaces are compared
    Then zero bounding boxes overlap across all three viewports
    And the 4D dock hides automatically when the Teleop Cockpit opens
    And the mobile 390px view exposes Universal Axioms and renders the date popover within viewport bounds

  @REQ-PG-UX-002
  Scenario: Enforce modifier-key shortcut guards and accessible modal ARIA semantics
    Given a user presses Ctrl+C on /globe and opens the Search modal via keyboard
    When keydown handlers and modal accessibility assertions execute
    Then Ctrl+C is not swallowed by single-key shortcuts
    And the Search modal enforces role="dialog", aria-modal="true", focus trap, Escape dismissal, and >= 36 px touch targets

  @REQ-PG-UX-003
  Scenario: Halt POV 4.5 Hz refresh timer on image error and recover on Retry or URL change
    Given a local bridge advertises an unreachable loopback JPEG camera_url
    When the POV img element emits onError
    Then povErrorUrl is recorded and the 220 ms refresh interval stops sending requests for that URL
    And polling resumes only when the operator clicks Retry, changes camera_url, or reconnects

  @REQ-PG-UX-004
  Scenario: Sanitize URL #gv hash state for ICAO targets, UTC imagery dates, and private robot exclusion
    Given a #gv hash containing a malformed flight target, an explicit gd imagery date, and an active private-frame robot session
    When parseGlobeHash and serializeGlobeHash execute
    Then invalid flight ICAO parameters are rejected against the strict hex regex
    And explicit UTC imagery dates hydrate accurately without timezone drift
    And serialized hashes contain zero private robot coordinates

  @REQ-PG-XSEC-001
  Scenario: Enforce four-tier route-scoped Content-Security-Policy profiles
    Given HTTP header responses for /, /globe, /maplibre-gl-worker.js, and /globe/embed
    When CSP directives across all four routes are inspected
    Then zero routes emit blanket wss: wildcards
    And /globe enforces frame-ancestors 'none'
    And /maplibre-gl-worker.js permits configured tile hosts with zero WebSocket or localhost origins
    And /globe/embed permits configured frame-ancestors with zero WebSocket or localhost origins

  @REQ-PG-XSEC-002
  Scenario: Fail CI with structured JSON fault packets on hygiene, schema, cloud GUID, or banned-word violations
    Given cheat-test fixtures containing a synthetic secret token, a cloud subscription GUID, a deny-listed customer name, a missing PACT_NAMES_FILE under PACT_GATE=1, or a banned vague word
    When docs/globe/stage2/tools/validate.py executes
    Then the validator exits non-zero
    And outputs JSON fault packets containing req_id, file, line, expected, and actual

  @REQ-PG-XSEC-003
  Scenario: Enforce runtime URL allow-lists for external entity links, local POV cameras, and radar hosts
    Given candidate URLs javascript:alert(1), https://evil.example/cam.jpg, and https://untrusted.example/radar
    When the external link, local POV camera, and weather radar URL validators run
    Then all three untrusted URLs are rejected
    And valid https entity links, loopback http://127.0.0.1 cameras, and allow-listed radar hosts are accepted
