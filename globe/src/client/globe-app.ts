/**
 * Full interactive PACT Globe (4D) client for /globe:
 * - Real MapLibre GL 3D/2D globe with OpenFreeMap dark vector basemap & NASA GIBS UTC satellite imagery.
 * - 4D epistemic nodes, antimeridian dependency arcs, Universal Axioms drawer, T time scrubber + Live (All T).
 * - Live telemetry overlays (/api/globe/flights, energy, earth-events, satellites) with AbortController cancellation.
 * - Keyboard shortcuts & Search modal guarded by evaluateShortcutAndModalA11y (Ctrl/Meta/Alt/AltGraph/IME).
 * - Local-only Teleop Cockpit (/globe ONLY) with Private Local-Frame Mode, fail-closed PACT §25 hardware gate,
 *   fail-closed latched E-Stop on boot + exact bridge/policy.py wire schema, Spacebar E-Stop priority,
 *   POV 220 ms error-halt reticle, and race-safe loopback WebSocket client.
 * - Strict #gv= URL hash sanitization on boot & hashchange (zero private robot coords).
 */
import type { ProjectedNode4D } from "../ports/epistemic-graph.js";
import { recoverWebGlContextLoss } from "../slices/map/projection-and-layer.js";
import { validateExternalEntityUrl, validateLocalCameraUrl } from "../slices/security/csp-and-urls.js";
import {
  areTargetModeButtonsDisabled,
  evaluateHardwareAuthGate,
  listEmbodimentProfiles,
  shouldSpacebarTriggerEstop,
} from "../slices/teleop/index.js";
import {
  evaluateShortcutAndModalA11y,
  formatUtcImageryDate,
  parseGlobeHash,
  parseStrictUtcImageryDate,
  POV_REFRESH_INTERVAL_MS,
  serializeGlobeHash,
  stepPovCameraPollState,
  type PovPollState,
} from "../slices/ux/index.js";
import {
  buildEpistemicEdgesGeoJson,
  buildEpistemicNodesGeoJson,
  buildGibsTileUrl,
  createTextElement,
  EARTH_SOURCE_ID,
  EPISTEMIC_EDGES_SOURCE_ID,
  EPISTEMIC_NODES_SOURCE_ID,
  FLIGHTS_SOURCE_ID,
  GIBS_LAYER_ID,
  GIBS_SOURCE_ID,
  type GlobeGraphApiResponse,
  type GraphMetaEntry,
  installPactDataLayers,
  OPENFREEMAP_DARK_STYLE,
  SATELLITES_SOURCE_ID,
  setMapProjectionSafe,
} from "./globe-shared.js";

interface TelemetryResponse {
  readonly mode: "live" | "degraded" | "reference";
  readonly source: string;
  readonly fetchedAt: string;
  readonly staleReason: string | null;
  readonly items: readonly Record<string, unknown>[];
}

type TelemetryLayerKey = "flights" | "energy" | "earth" | "orbits";
const TOGGLEABLE_LAYERS = new Set<TelemetryLayerKey>(["flights", "energy", "earth", "orbits"]);
const MODE_BADGE_CLASS_MAP: Readonly<Record<string, string>> = {
  live: "pg-badge pg-badge-live",
  degraded: "pg-badge pg-badge-degraded",
  reference: "pg-badge pg-badge-reference",
};

function defaultUtcImageryDate(): string {
  const twoDaysAgo = new Date(Date.now() - 2 * 86_400_000);
  return formatUtcImageryDate(twoDaysAgo) ?? "2026-12-01";
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

function parseYearFromTimeHorizon(horizon: string | null): number | null {
  if (!horizon || horizon === "now" || horizon === "past" || horizon === "ahead") {
    return null;
  }
  const match = /^(\d{4})-\d{2}-\d{2}$/.exec(horizon);
  if (!match) {
    return null;
  }
  const yr = Number(match[1]);
  return Number.isInteger(yr) && yr >= 1850 && yr <= 2026 ? yr : null;
}

function bootGlobeApp(): void {
  const container = document.getElementById("pact-globe-viewport");
  const maplibregl = window.maplibregl;
  if (!container || !maplibregl) {
    return;
  }

  maplibregl.setWorkerUrl("/maplibre-gl-worker.js");

  const initialHash = parseGlobeHash(window.location.hash);
  let projectionMode: "globe" | "mercator" = "globe";
  let satelliteEnabled = false;
  let utcImageryDate = initialHash.utcImageryDate ?? defaultUtcImageryDate();
  let selectedJurisdiction = initialHash.jurisdiction ?? "";
  let selectedYear: number | null = parseYearFromTimeHorizon(initialHash.timeHorizon);
  let graphData: GlobeGraphApiResponse | null = null;
  let detailMode: "none" | "entity" | "energy" = "none";
  const initialToggleLayers: TelemetryLayerKey[] = initialHash.layers.filter((l): l is TelemetryLayerKey =>
    TOGGLEABLE_LAYERS.has(l as TelemetryLayerKey),
  );
  const activeLayers = new Set<TelemetryLayerKey>();
  let teleopOpen = false;
  let datePopoverOpen = false;
  let axiomsOpen = false;
  let detailOpen = false;
  let searchOpen = false;
  let mapLoaded = false;
  let lastFocusedBeforeSearch: HTMLElement | null = null;

  // Per-channel fetch cancellation & sequencing (prevents stale async races)
  let graphAbort: AbortController | null = null;
  let graphSeq = 0;
  const layerAbort: Record<TelemetryLayerKey, AbortController | null> = {
    flights: null,
    energy: null,
    earth: null,
    orbits: null,
  };
  const layerSeq: Record<TelemetryLayerKey, number> = {
    flights: 0,
    energy: 0,
    earth: 0,
    orbits: 0,
  };

  // Teleop local state (fail-closed E-Stop latched on boot; Private Local-Frame enforced)
  let teleopEstop = true;
  let teleopMode: "sim" | "hardware" = "sim";
  let bridgeConnState: "disconnected" | "connecting" | "connected" = "disconnected";
  let teleopWs: WebSocket | null = null;
  const closingSockets = new WeakSet<WebSocket>();
  let povTimer: number | null = null;
  let povState: PovPollState = {
    activeUrl: null,
    povErrorUrl: null,
    refreshIntervalActive: false,
    fallbackReticleVisible: true,
    retryControlVisible: false,
  };

  function buildCanonicalHash(): string {
    return serializeGlobeHash({
      validFlightIcao: initialHash.validFlightIcao,
      utcImageryDate,
      mode: initialHash.mode ?? "epistemic",
      jurisdiction: selectedJurisdiction || null,
      layers: [...activeLayers],
      timeHorizon: selectedYear !== null ? `${String(selectedYear).padStart(4, "0")}-12-31` : "now",
    });
  }

  function syncUrlHash(): void {
    const nextHash = buildCanonicalHash();
    if (window.location.hash !== nextHash) {
      window.history.replaceState(null, "", nextHash || window.location.pathname + window.location.search);
    }
  }

  // REQ-PG-TELEOP-005 / REQ-PG-UX-004: strip any pre-existing r:/robot:/invalid hash immediately on boot!
  if (window.location.hash.length > 0) {
    const cleanedBootHash = serializeGlobeHash(parseGlobeHash(window.location.hash));
    if (cleanedBootHash !== window.location.hash) {
      window.history.replaceState(null, "", cleanedBootHash || window.location.pathname + window.location.search);
    }
  }

  window.addEventListener("hashchange", () => {
    if (window.location.hash.length > 0) {
      const cleaned = serializeGlobeHash(parseGlobeHash(window.location.hash));
      if (cleaned !== window.location.hash) {
        window.history.replaceState(null, "", cleaned || window.location.pathname + window.location.search);
      }
    }
  });

  // --- Build Responsive HUD DOM ---
  // 1. Top Brand (desktop >= 640px)
  const brandBar = createTextElement("header", "pg-surface pg-brand");
  brandBar.id = "hud-brand";
  brandBar.dataset["hud"] = "header-brand";
  const brandTitle = createTextElement("span", "pg-brand-title", "PACT Globe · 4D");
  const modeBadge = createTextElement("span", "pg-badge pg-badge-reference", "REFERENCE");
  brandBar.append(brandTitle, modeBadge);

  // 2. Top Mode Pill (desktop + mobile)
  const modePill = createTextElement("nav", "pg-surface pg-mode-pill");
  modePill.id = "hud-mode-pill";
  modePill.dataset["hud"] = "top-mode-pill";
  modePill.setAttribute("aria-label", "PACT Globe view and layer controls");

  const btnProjection = createTextElement("button", "pg-btn pg-btn-compact pg-btn-active", "3D");
  btnProjection.type = "button";
  btnProjection.setAttribute("aria-pressed", "true");

  const btnSatellite = createTextElement("button", "pg-btn pg-btn-compact", "Dark");
  btnSatellite.type = "button";
  btnSatellite.setAttribute("aria-pressed", "false");

  const btnFlights = createTextElement("button", "pg-btn pg-btn-compact", "Flights");
  btnFlights.type = "button";
  btnFlights.setAttribute("aria-pressed", "false");

  const btnEnergy = createTextElement("button", "pg-btn pg-btn-compact", "NEM");
  btnEnergy.type = "button";
  btnEnergy.setAttribute("aria-pressed", "false");

  const btnEarth = createTextElement("button", "pg-btn pg-btn-compact", "Earth");
  btnEarth.type = "button";
  btnEarth.setAttribute("aria-pressed", "false");

  const btnOrbits = createTextElement("button", "pg-btn pg-btn-compact", "Orbits");
  btnOrbits.type = "button";
  btnOrbits.setAttribute("aria-pressed", "false");

  const btnSearch = createTextElement("button", "pg-btn pg-btn-compact", "Search /");
  btnSearch.type = "button";

  const layerButtonMap: Readonly<Record<TelemetryLayerKey, HTMLButtonElement>> = {
    flights: btnFlights,
    energy: btnEnergy,
    earth: btnEarth,
    orbits: btnOrbits,
  };

  modePill.append(btnProjection, btnSatellite, btnFlights, btnEnergy, btnEarth, btnOrbits, btnSearch);

  // 3. Top Right Controls (desktop >= 640px)
  const topRight = createTextElement("div", "pg-surface pg-top-right");
  topRight.id = "hud-top-right";
  topRight.dataset["hud"] = "top-right-controls";
  const btnTeleop = createTextElement("button", "pg-btn pg-btn-compact", "Teleop Cockpit");
  btnTeleop.type = "button";
  btnTeleop.setAttribute("aria-pressed", "false");
  topRight.append(btnTeleop);

  // 4. Bottom Left Controls (desktop >= 640px)
  const bottomLeft = createTextElement("div", "pg-surface pg-bottom-left");
  bottomLeft.id = "hud-bottom-left";
  bottomLeft.dataset["hud"] = "bottom-left-axioms-control";
  const btnAxioms = createTextElement("button", "pg-btn pg-btn-compact", "Axioms (0)");
  btnAxioms.type = "button";
  btnAxioms.setAttribute("aria-pressed", "false");
  const btnDateDesktop = createTextElement("button", "pg-btn pg-btn-compact", "UTC Date");
  btnDateDesktop.type = "button";
  btnDateDesktop.setAttribute("aria-pressed", "false");
  bottomLeft.append(btnAxioms, btnDateDesktop);

  // 5. Bottom 4D Dock (desktop >= 640px — hides automatically when Teleop Cockpit opens!)
  const dock4d = createTextElement("section", "pg-surface pg-4d-dock");
  dock4d.id = "hud-4d-dock";
  dock4d.dataset["hud"] = "epistemic-4d-dock";
  dock4d.setAttribute("aria-label", "4D epistemic timeline and jurisdiction controls");

  const dockYearLabel = createTextElement(
    "span",
    "pg-dock-label",
    selectedYear !== null ? `T <= ${selectedYear}` : "Live (All T)",
  );
  const dockRange = document.createElement("input");
  dockRange.id = "pg-time-range";
  dockRange.name = "timeYear";
  dockRange.type = "range";
  dockRange.className = "pg-range";
  dockRange.min = "1850";
  dockRange.max = "2026";
  dockRange.value = String(selectedYear ?? 2026);
  dockRange.setAttribute("aria-label", "Epistemic timeline year cutoff");

  const btnLiveReset = createTextElement(
    "button",
    selectedYear === null ? "pg-btn pg-btn-compact pg-btn-active" : "pg-btn pg-btn-compact",
    "All T",
  );
  btnLiveReset.type = "button";

  const jurSelect = document.createElement("select");
  jurSelect.id = "pg-jurisdiction-select";
  jurSelect.name = "jurisdiction";
  jurSelect.className = "pg-select";
  jurSelect.setAttribute("aria-label", "Filter by jurisdiction");
  for (const [val, label] of [
    ["", "All Regions"],
    ["AU", "AU Federal"],
    ["AU-QLD", "AU-QLD"],
    ["AU-NSW", "AU-NSW"],
    ["EU", "EU"],
    ["NZ", "NZ"],
    ["US", "US"],
    ["INTL", "INTL"],
    ["UNIVERSAL", "Universal"],
  ] as const) {
    const opt = document.createElement("option");
    opt.value = val;
    opt.textContent = label;
    if (val === selectedJurisdiction) {
      opt.selected = true;
    }
    jurSelect.append(opt);
  }
  dock4d.append(dockYearLabel, dockRange, btnLiveReset, jurSelect);

  // 6. Bottom Right Zoom Badge (desktop >= 640px)
  const zoomBadge = createTextElement("div", "pg-surface pg-zoom-badge");
  zoomBadge.id = "hud-zoom-badge";
  zoomBadge.dataset["hud"] = "zoom-badge";
  const zoomText = createTextElement("span", undefined, "z2.1");
  const projText = createTextElement("span", undefined, "3D");
  zoomBadge.append(zoomText, projText);

  // 7. Mobile Utility Bar & Compact Zoom Badge (< 640px)
  const mobileBar = createTextElement("div", "pg-surface pg-mobile-bar");
  mobileBar.id = "hud-mobile-bar";
  mobileBar.dataset["hud"] = "mobile-utility-bar";
  const btnMobileAxioms = createTextElement("button", "pg-btn", "Axioms");
  btnMobileAxioms.type = "button";
  const btnMobileDate = createTextElement("button", "pg-btn", "UTC Date");
  btnMobileDate.type = "button";
  const btnMobileSearch = createTextElement("button", "pg-btn", "Search");
  btnMobileSearch.type = "button";
  const btnMobileTeleop = createTextElement("button", "pg-btn", "Teleop");
  btnMobileTeleop.type = "button";
  mobileBar.append(btnMobileAxioms, btnMobileDate, btnMobileSearch, btnMobileTeleop);

  const mobileZoom = createTextElement("div", "pg-surface pg-mobile-zoom", "z2.1");
  mobileZoom.id = "hud-mobile-zoom";
  mobileZoom.dataset["hud"] = "compact-zoom-badge";

  // 8. Imagery Date Popover (bounded strictly above bottom bar)
  const datePopover = createTextElement("section", "pg-surface pg-date-popover");
  datePopover.id = "hud-date-popover";
  datePopover.dataset["hud"] = "imagery-date-popover";
  datePopover.setAttribute("aria-label", "UTC satellite imagery date");
  datePopover.hidden = true;
  const datePopHead = createTextElement("div", "pg-meta-row");
  const datePopTitle = createTextElement("strong", undefined, "NASA GIBS UTC Date (gd)");
  const btnCloseDate = createTextElement("button", "pg-btn pg-btn-compact", "Close");
  btnCloseDate.type = "button";
  datePopHead.append(datePopTitle, btnCloseDate);
  const dateInput = document.createElement("input");
  dateInput.id = "pg-utc-date-input";
  dateInput.name = "utcImageryDate";
  dateInput.type = "date";
  dateInput.className = "pg-input";
  dateInput.value = utcImageryDate;
  dateInput.setAttribute("aria-label", "UTC imagery date YYYY-MM-DD");
  const dateStatus = createTextElement("div", "pg-meta-row", `UTC ${utcImageryDate}`);
  const btnApplyDate = createTextElement("button", "pg-btn", "Apply Satellite Date");
  btnApplyDate.type = "button";
  datePopover.append(datePopHead, dateInput, dateStatus, btnApplyDate);

  // 9. Universal Axioms Drawer
  const axiomsDrawer = createTextElement("aside", "pg-surface pg-drawer-left");
  axiomsDrawer.id = "hud-axioms-drawer";
  axiomsDrawer.dataset["hud"] = "universal-axioms-drawer";
  axiomsDrawer.setAttribute("aria-label", "Universal Axioms");
  axiomsDrawer.hidden = true;
  const axiomsHead = createTextElement("div", "pg-drawer-head");
  const axiomsTitle = createTextElement("h2", "pg-drawer-title", "Universal Axioms (Placeless)");
  const btnCloseAxioms = createTextElement("button", "pg-btn pg-btn-compact", "Close");
  btnCloseAxioms.type = "button";
  axiomsHead.append(axiomsTitle, btnCloseAxioms);
  const axiomsBody = createTextElement("div", "pg-drawer-body");
  axiomsDrawer.append(axiomsHead, axiomsBody);

  // 10. Entity Detail & Telemetry Drawer
  const detailDrawer = createTextElement("aside", "pg-surface pg-drawer-left");
  detailDrawer.id = "hud-detail-drawer";
  detailDrawer.dataset["hud"] = "entity-detail-drawer";
  detailDrawer.setAttribute("aria-label", "Entity detail panel");
  detailDrawer.hidden = true;
  const detailHead = createTextElement("div", "pg-drawer-head");
  const detailTitle = createTextElement("h2", "pg-drawer-title", "Entity Details");
  const btnCloseDetail = createTextElement("button", "pg-btn pg-btn-compact", "Close");
  btnCloseDetail.type = "button";
  detailHead.append(detailTitle, btnCloseDetail);
  const detailBody = createTextElement("div", "pg-drawer-body");
  detailDrawer.append(detailHead, detailBody);

  // 11. Local Teleop Cockpit (/globe ONLY)
  const teleopDrawer = createTextElement("aside", "pg-surface pg-drawer-right");
  teleopDrawer.id = "hud-teleop-cockpit";
  teleopDrawer.dataset["hud"] = "teleop-cockpit";
  teleopDrawer.setAttribute("aria-label", "Local Teleop Cockpit");
  teleopDrawer.hidden = true;

  const teleopHead = createTextElement("div", "pg-drawer-head");
  const teleopTitle = createTextElement("h2", "pg-drawer-title", "Local Teleop Cockpit");
  const btnCloseTeleop = createTextElement("button", "pg-btn pg-btn-compact", "Close");
  btnCloseTeleop.type = "button";
  teleopHead.append(teleopTitle, btnCloseTeleop);

  const teleopBody = createTextElement("div", "pg-drawer-body");

  const teleopStatusCard = createTextElement("div", "pg-card");
  const teleopModeRow = createTextElement("div", "pg-meta-row");
  const teleopModeBadge = createTextElement("span", "pg-badge pg-badge-estop", "SIM SANDBOX");
  const teleopPrivBadge = createTextElement("span", "pg-badge pg-badge-live", "PRIVATE FRAME ON");
  teleopModeRow.append(teleopModeBadge, teleopPrivBadge);

  const embodimentSelect = document.createElement("select");
  embodimentSelect.id = "pg-embodiment-select";
  embodimentSelect.name = "embodimentProfile";
  embodimentSelect.className = "pg-select";
  embodimentSelect.setAttribute("aria-label", "Embodiment profile");
  for (const prof of listEmbodimentProfiles()) {
    const opt = document.createElement("option");
    opt.value = prof.profileId;
    opt.textContent = `${prof.displayName} (vMax ${prof.maxVxMps} m/s)`;
    embodimentSelect.append(opt);
  }

  const hwGateMsg = createTextElement(
    "div",
    "pg-meta-row",
    "PACT §25 Hardware Gate: locked (valid signed mandate proof required)",
  );
  const btnTryHw = createTextElement("button", "pg-btn pg-btn-compact", "Check PACT §25 Hardware Unlock");
  btnTryHw.type = "button";
  teleopStatusCard.append(teleopModeRow, embodimentSelect, hwGateMsg, btnTryHw);

  const estopCard = createTextElement("div", "pg-card");
  const estopRow = createTextElement("div", "pg-meta-row");
  const btnEstop = createTextElement("button", "pg-btn pg-btn-danger", "E-STOP (Space)");
  btnEstop.type = "button";
  const btnReleaseEstop = createTextElement("button", "pg-btn pg-btn-compact", "Release E-Stop");
  btnReleaseEstop.type = "button";
  estopRow.append(btnEstop, btnReleaseEstop);
  const estopStatus = createTextElement("div", "pg-meta-row", "E-Stop: LATCHED — explicit Release E-Stop required");
  estopCard.append(estopRow, estopStatus);

  const povCard = createTextElement("div", "pg-card");
  const povLabel = createTextElement("div", "pg-meta-row", "Loopback POV Camera (127.0.0.1 only)");
  const povBox = createTextElement("div", "pg-pov-box");
  const povImg = document.createElement("img");
  povImg.className = "pg-pov-img";
  povImg.alt = "Local robot POV camera feed";
  povImg.hidden = true;
  const povReticle = createTextElement("div", "pg-pov-reticle");
  const povReticleText = createTextElement("span", undefined, "POV standby — connect loopback bridge");
  const btnPovRetry = createTextElement("button", "pg-btn pg-btn-compact", "Retry POV");
  btnPovRetry.type = "button";
  btnPovRetry.hidden = true;
  povReticle.append(povReticleText, btnPovRetry);
  povBox.append(povImg, povReticle);
  povCard.append(povLabel, povBox);

  const bridgeCard = createTextElement("div", "pg-card");
  const bridgeStatus = createTextElement("div", "pg-meta-row", "Bridge: ws://127.0.0.1:8765 (disconnected)");
  const btnBridgeToggle = createTextElement("button", "pg-btn pg-btn-compact", "Connect Loopback Bridge");
  btnBridgeToggle.type = "button";
  bridgeCard.append(bridgeStatus, btnBridgeToggle);

  teleopBody.append(teleopStatusCard, estopCard, povCard, bridgeCard);
  teleopDrawer.append(teleopHead, teleopBody);

  // 12. Accessible Search Modal (role="dialog", aria-modal="true", focus trap, Escape dismissal)
  const modalBackdrop = createTextElement("div", "pg-modal-backdrop");
  modalBackdrop.id = "hud-search-backdrop";
  modalBackdrop.hidden = true;

  const searchModal = createTextElement("div", "pg-modal");
  searchModal.id = "hud-search-modal";
  searchModal.setAttribute("role", "dialog");
  searchModal.setAttribute("aria-modal", "true");
  searchModal.setAttribute("aria-labelledby", "pg-search-modal-title");

  const searchHead = createTextElement("div", "pg-drawer-head");
  const searchTitle = createTextElement("h2", "pg-drawer-title", "Search PACT Globe (4D)");
  searchTitle.id = "pg-search-modal-title";
  const btnCloseSearch = createTextElement("button", "pg-btn pg-btn-compact", "Close (Esc)");
  btnCloseSearch.type = "button";
  searchHead.append(searchTitle, btnCloseSearch);

  const searchInputWrap = createTextElement("div", "pg-drawer-body");
  const searchInput = document.createElement("input");
  searchInput.id = "pg-search-input";
  searchInput.name = "searchQuery";
  searchInput.type = "search";
  searchInput.className = "pg-input";
  searchInput.placeholder = "Search statutes, standards, axioms, jurisdictions...";
  searchInput.setAttribute("aria-label", "Search 4D epistemic nodes");
  const searchResults = createTextElement("div", "pg-modal-results");
  searchInputWrap.append(searchInput);
  searchModal.append(searchHead, searchInputWrap, searchResults);
  modalBackdrop.append(searchModal);

  document.body.append(
    brandBar,
    modePill,
    topRight,
    bottomLeft,
    dock4d,
    zoomBadge,
    mobileBar,
    mobileZoom,
    datePopover,
    axiomsDrawer,
    detailDrawer,
    teleopDrawer,
    modalBackdrop,
  );

  // --- Panel visibility coordinator (guarantees zero overlap across viewports) ---
  function syncPanels(): void {
    const isNarrow = window.innerWidth < 1120;
    // REQ-PG-UX-001: 4D dock hides automatically whenever Teleop Cockpit opens!
    dock4d.hidden = teleopOpen;
    teleopDrawer.hidden = !teleopOpen;
    datePopover.hidden = !datePopoverOpen;
    axiomsDrawer.hidden = !axiomsOpen || (isNarrow && (teleopOpen || datePopoverOpen));
    detailDrawer.hidden = !detailOpen || (isNarrow && (teleopOpen || datePopoverOpen));
    modalBackdrop.hidden = !searchOpen;

    btnTeleop.setAttribute("aria-pressed", String(teleopOpen));
    btnAxioms.setAttribute("aria-pressed", String(axiomsOpen));
    btnDateDesktop.setAttribute("aria-pressed", String(datePopoverOpen));
    btnMobileAxioms.setAttribute("aria-pressed", String(axiomsOpen));
    btnMobileDate.setAttribute("aria-pressed", String(datePopoverOpen));
    btnMobileTeleop.setAttribute("aria-pressed", String(teleopOpen));
  }

  function closeAllFloating(): void {
    axiomsOpen = false;
    detailOpen = false;
    detailMode = "none";
    datePopoverOpen = false;
  }

  function syncBridgeModeLock(): void {
    const locked = areTargetModeButtonsDisabled(bridgeConnState);
    btnTryHw.disabled = locked;
    embodimentSelect.disabled = locked;
  }

  // --- POV Camera polling state machine (REQ-PG-UX-003, REQ-PG-XSEC-003) ---
  function stopPovTimer(): void {
    if (povTimer !== null) {
      window.clearInterval(povTimer);
      povTimer = null;
    }
  }

  function renderPovState(): void {
    stopPovTimer();
    if (povState.refreshIntervalActive && povState.activeUrl && validateLocalCameraUrl(povState.activeUrl)) {
      const safeBaseUrl = povState.activeUrl;
      povImg.hidden = false;
      povReticle.hidden = true;
      btnPovRetry.hidden = true;
      const tick = (): void => {
        if (!validateLocalCameraUrl(safeBaseUrl)) {
          stopPovTimer();
          return;
        }
        try {
          const parsed = new URL(safeBaseUrl);
          parsed.searchParams.set("_t", String(Date.now()));
          povImg.dataset["povUrl"] = safeBaseUrl;
          povImg.src = parsed.toString();
        } catch {
          stopPovTimer();
        }
      };
      tick();
      povTimer = window.setInterval(tick, POV_REFRESH_INTERVAL_MS);
    } else {
      povImg.hidden = true;
      povImg.removeAttribute("src");
      delete povImg.dataset["povUrl"];
      povReticle.hidden = false;
      povReticleText.textContent = povState.povErrorUrl
        ? `POV camera halted on error (${povState.povErrorUrl})`
        : "POV standby — connect loopback bridge";
      btnPovRetry.hidden = !povState.retryControlVisible;
    }
  }

  function applyPovState(nextState: PovPollState): void {
    const unchanged =
      nextState.activeUrl === povState.activeUrl &&
      nextState.povErrorUrl === povState.povErrorUrl &&
      nextState.refreshIntervalActive === povState.refreshIntervalActive &&
      nextState.retryControlVisible === povState.retryControlVisible;
    povState = nextState;
    if (!unchanged) {
      renderPovState();
    }
  }

  povImg.addEventListener("error", () => {
    const failedUrl = povImg.dataset["povUrl"] ?? "";
    if (!failedUrl) {
      return;
    }
    applyPovState(stepPovCameraPollState(povState, { type: "error", cameraUrl: failedUrl }));
  });

  btnPovRetry.addEventListener("click", () => {
    applyPovState(stepPovCameraPollState(povState, { type: "retry" }));
  });

  // --- Teleop E-Stop & Race-Safe Loopback WS Lifecycle (REQ-PG-TELEOP-002..007) ---
  function syncEstopUi(): void {
    btnReleaseEstop.disabled = !teleopEstop;
    estopStatus.textContent = teleopEstop
      ? "E-Stop: LATCHED — explicit Release E-Stop required"
      : "E-Stop: CLEAR (300 ms deadman armed)";
    teleopModeBadge.className = teleopEstop ? "pg-badge pg-badge-estop" : "pg-badge pg-badge-reference";
  }

  function triggerEstop(): void {
    teleopEstop = true;
    syncEstopUi();
    if (teleopWs && !closingSockets.has(teleopWs) && teleopWs.readyState === WebSocket.OPEN) {
      teleopWs.send(
        JSON.stringify({
          estop: true,
          estop_edge: true,
          vx: 0,
          vy: 0,
          yaw: 0,
          posture: "stand",
          cmd_ts: Date.now() / 1000,
        }),
      );
    }
  }

  function disconnectBridge(): void {
    stopPovTimer();
    applyPovState(stepPovCameraPollState(povState, { type: "urlChanged", cameraUrl: null }));
    if (teleopWs && !closingSockets.has(teleopWs)) {
      // REQ-PG-TELEOP-007: preserve ws ref across ws.close() while ignoring late frames until onclose
      const wsToClose = teleopWs;
      closingSockets.add(wsToClose);
      try {
        wsToClose.close();
      } catch {
        if (teleopWs === wsToClose) {
          teleopWs = null;
        }
      }
    }
    bridgeConnState = "disconnected";
    teleopEstop = true;
    syncEstopUi();
    syncBridgeModeLock();
    bridgeStatus.textContent = "Bridge: ws://127.0.0.1:8765 (disconnected)";
    btnBridgeToggle.textContent = "Connect Loopback Bridge";
  }

  // --- MapLibre GL Initialization ---
  const map = new maplibregl.Map({
    container,
    style: OPENFREEMAP_DARK_STYLE,
    center: [135, -24],
    zoom: 2.1,
    pitch: 22,
    bearing: 0,
    attributionControl: true,
  });

  function applyVisibleTelemetryLayers(): void {
    if (map.getLayer("pact-live-flights-layer")) {
      map.setLayoutProperty("pact-live-flights-layer", "visibility", activeLayers.has("flights") ? "visible" : "none");
    }
    if (map.getLayer("pact-live-earth-layer")) {
      map.setLayoutProperty("pact-live-earth-layer", "visibility", activeLayers.has("earth") ? "visible" : "none");
    }
    for (const lid of ["pact-ref-satellites-track", "pact-ref-satellites-pos"]) {
      if (map.getLayer(lid)) {
        map.setLayoutProperty(lid, "visibility", activeLayers.has("orbits") ? "visible" : "none");
      }
    }
  }

  const canvas = map.getCanvas();
  canvas.addEventListener("webglcontextlost", (ev) => {
    ev.preventDefault();
    mapLoaded = false;
    recoverWebGlContextLoss(1, povTimer !== null ? 1 : 0);
    stopPovTimer();
  });
  canvas.addEventListener("webglcontextrestored", () => {
    mapLoaded = true;
    setMapProjectionSafe(map, projectionMode);
    installPactDataLayers(map, satelliteEnabled, utcImageryDate);
    applyVisibleTelemetryLayers();
    if (graphData) {
      renderGraphOnMap(graphData);
    }
    renderPovState();
  });

  function updateZoomBadges(): void {
    const z = map.getZoom().toFixed(1);
    zoomText.textContent = `z${z}`;
    projText.textContent = projectionMode === "globe" ? "3D" : "2D";
    mobileZoom.textContent = `z${z}`;
  }

  function renderGraphOnMap(data: GlobeGraphApiResponse): void {
    const nodesSrc = map.getSource(EPISTEMIC_NODES_SOURCE_ID);
    const edgesSrc = map.getSource(EPISTEMIC_EDGES_SOURCE_ID);
    if (nodesSrc) {
      nodesSrc.setData(buildEpistemicNodesGeoJson(data.snapshot.groundNodes, data.metadata));
    }
    if (edgesSrc) {
      edgesSrc.setData(buildEpistemicEdgesGeoJson(data.snapshot.groundNodes, data.edges));
    }
    const axiomCount = data.snapshot.universalAxioms.length;
    btnAxioms.textContent = `Axioms (${axiomCount})`;
    btnMobileAxioms.textContent = `Axioms (${axiomCount})`;
    renderAxiomsList(data.snapshot.universalAxioms, data.metadata);
  }

  function renderAxiomsList(
    axioms: readonly ProjectedNode4D[],
    metadata: Readonly<Record<string, GraphMetaEntry>>,
  ): void {
    axiomsBody.replaceChildren();
    if (axioms.length === 0) {
      axiomsBody.append(createTextElement("div", "pg-meta-row", "No universal axioms visible for current filter."));
      return;
    }
    for (const ax of axioms) {
      const meta = Object.hasOwn(metadata, ax.id) ? metadata[ax.id] : undefined;
      const cardBtn = createTextElement("button", "pg-card-btn");
      cardBtn.type = "button";
      const t = createTextElement("strong", undefined, meta?.title ?? ax.id);
      const sub = createTextElement("span", "pg-meta-row", `${ax.badge.toUpperCase()} · Z=${ax.z} · Placeless`);
      cardBtn.append(t, sub);
      cardBtn.addEventListener("click", () => {
        showEntityDetail(ax, meta);
      });
      axiomsBody.append(cardBtn);
    }
  }

  function showEntityDetail(node: ProjectedNode4D, meta?: GraphMetaEntry): void {
    detailBody.replaceChildren();
    detailTitle.textContent = meta?.title ?? node.id;

    const card = createTextElement("div", "pg-card");
    const badgeRow = createTextElement("div", "pg-meta-row");
    badgeRow.append(
      createTextElement("span", "pg-badge pg-badge-reference", node.badge),
      createTextElement("span", "pg-badge", node.epistemicTier ?? "convention"),
      createTextElement("span", "pg-badge", `Z=${node.z}`),
    );
    const metaInfo = createTextElement(
      "div",
      "pg-meta-row",
      `Jurisdiction: ${node.jurisdiction ?? "INTL"} · Effective: ${meta?.effectiveAt.slice(0, 10) ?? "n/a"}`,
    );
    const hqInfo = createTextElement(
      "div",
      "pg-meta-row",
      node.authorityHq
        ? `Issuing Authority: ${node.authorityHq.body} (${node.authorityHq.city})`
        : "Placeless Universal Axiom / Multilateral Compact (never ground-pinned)",
    );
    const summary = createTextElement("p", undefined, meta?.summary ?? "Public reference epistemic record.");
    card.append(badgeRow, metaInfo, hqInfo, summary);

    if (meta?.sourceUrl && validateExternalEntityUrl(meta.sourceUrl)) {
      const link = document.createElement("a");
      link.className = "pg-link";
      link.href = meta.sourceUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "Open Authoritative Public Source ->";
      card.append(link);
    }

    detailBody.append(card);
    axiomsOpen = false;
    datePopoverOpen = false;
    detailOpen = true;
    detailMode = "entity";
    syncPanels();
  }

  function showEnergyPanel(payload: TelemetryResponse): void {
    detailBody.replaceChildren();
    detailTitle.textContent = "Australian NEM Dispatch (NER 3.9.3)";

    const statusCard = createTextElement("div", "pg-card");
    const badgeClass = MODE_BADGE_CLASS_MAP[payload.mode] ?? "pg-badge pg-badge-reference";
    const row = createTextElement("div", "pg-meta-row");
    row.append(
      createTextElement("span", badgeClass, payload.mode),
      createTextElement("span", undefined, `Source: ${payload.source}`),
    );
    statusCard.append(row);
    if (payload.staleReason) {
      statusCard.append(createTextElement("div", "pg-meta-row", `Note: ${payload.staleReason}`));
    }
    detailBody.append(statusCard);

    for (const item of payload.items) {
      if (item["kind"] === "region") {
        const card = createTextElement("div", "pg-card");
        const id = String(item["id"] ?? "");
        const rrp = typeof item["rrp"] === "number" && Number.isFinite(item["rrp"]) ? `$${item["rrp"].toFixed(2)}/MWh` : "n/a";
        const mw = typeof item["demandMw"] === "number" && Number.isFinite(item["demandMw"]) ? `${Math.round(item["demandMw"])} MW` : "n/a";
        card.append(
          createTextElement("strong", undefined, `${id} · ${rrp}`),
          createTextElement("div", "pg-meta-row", `Physical Demand (INT=1): ${mw}`),
        );
        detailBody.append(card);
      }
    }

    axiomsOpen = false;
    datePopoverOpen = false;
    detailOpen = true;
    detailMode = "energy";
    syncPanels();
  }

  async function fetchAndRenderGraph(): Promise<void> {
    graphAbort?.abort();
    const ac = new AbortController();
    graphAbort = ac;
    const mySeq = ++graphSeq;

    const params = new URLSearchParams();
    if (selectedJurisdiction) {
      params.set("jurisdiction", selectedJurisdiction);
    }
    if (selectedYear !== null) {
      params.set("asOf", `${String(selectedYear).padStart(4, "0")}-12-31T23:59:59Z`);
    }
    const qs = params.toString();
    const url = qs ? `/api/globe/graph?${qs}` : "/api/globe/graph";
    try {
      const res = await fetch(url, { signal: ac.signal });
      if (!res.ok || ac.signal.aborted || mySeq !== graphSeq) {
        return;
      }
      const data = (await res.json()) as GlobeGraphApiResponse;
      if (ac.signal.aborted || mySeq !== graphSeq) {
        return;
      }
      graphData = data;
      if (mapLoaded) {
        renderGraphOnMap(data);
      }
    } catch {
      // Offline or superseded by newer query.
    }
  }

  async function setTelemetryLayerState(
    layerKey: TelemetryLayerKey,
    turningOn: boolean,
    persistHash: boolean,
  ): Promise<void> {
    const btn = layerButtonMap[layerKey];
    layerAbort[layerKey]?.abort();
    layerAbort[layerKey] = null;
    const mySeq = ++layerSeq[layerKey];

    if (turningOn) {
      activeLayers.add(layerKey);
    } else {
      activeLayers.delete(layerKey);
    }
    btn.setAttribute("aria-pressed", String(turningOn));
    btn.classList.toggle("pg-btn-active", turningOn);
    if (persistHash) {
      syncUrlHash();
    }

    if (layerKey === "flights") {
      if (map.getLayer("pact-live-flights-layer")) {
        map.setLayoutProperty("pact-live-flights-layer", "visibility", turningOn ? "visible" : "none");
      }
      if (!turningOn) {
        return;
      }
      const ac = new AbortController();
      layerAbort.flights = ac;
      const c = map.getCenter();
      try {
        const res = await fetch(`/api/globe/flights?lat=${c.lat.toFixed(2)}&lon=${c.lng.toFixed(2)}&dist=250`, {
          signal: ac.signal,
        });
        if (!res.ok || ac.signal.aborted || mySeq !== layerSeq.flights || !activeLayers.has("flights")) {
          return;
        }
        const payload = (await res.json()) as TelemetryResponse;
        if (ac.signal.aborted || mySeq !== layerSeq.flights || !activeLayers.has("flights")) {
          return;
        }
        const safeMode = Object.hasOwn(MODE_BADGE_CLASS_MAP, payload.mode) ? payload.mode : "reference";
        modeBadge.textContent = safeMode.toUpperCase();
        modeBadge.className = MODE_BADGE_CLASS_MAP[safeMode] ?? "pg-badge pg-badge-reference";
        const features = payload.items
          .filter(
            (i) =>
              typeof i["lat"] === "number" &&
              Number.isFinite(i["lat"]) &&
              typeof i["lon"] === "number" &&
              Number.isFinite(i["lon"]),
          )
          .map((i) => ({
            type: "Feature",
            geometry: { type: "Point", coordinates: [i["lon"], i["lat"]] },
            properties: { icao: i["icao"], callsign: i["callsign"] ?? i["icao"] },
          }));
        map.getSource(FLIGHTS_SOURCE_ID)?.setData({ type: "FeatureCollection", features });
      } catch {
        // Offline or aborted.
      }
      return;
    }

    if (layerKey === "earth") {
      if (map.getLayer("pact-live-earth-layer")) {
        map.setLayoutProperty("pact-live-earth-layer", "visibility", turningOn ? "visible" : "none");
      }
      if (!turningOn) {
        return;
      }
      const ac = new AbortController();
      layerAbort.earth = ac;
      try {
        const res = await fetch("/api/globe/earth-events", { signal: ac.signal });
        if (!res.ok || ac.signal.aborted || mySeq !== layerSeq.earth || !activeLayers.has("earth")) {
          return;
        }
        const payload = (await res.json()) as TelemetryResponse;
        if (ac.signal.aborted || mySeq !== layerSeq.earth || !activeLayers.has("earth")) {
          return;
        }
        const features = payload.items
          .filter(
            (i) =>
              typeof i["lat"] === "number" &&
              Number.isFinite(i["lat"]) &&
              typeof i["lon"] === "number" &&
              Number.isFinite(i["lon"]),
          )
          .map((i) => ({
            type: "Feature",
            geometry: { type: "Point", coordinates: [i["lon"], i["lat"]] },
            properties: { id: i["id"], title: i["title"], category: i["category"] },
          }));
        map.getSource(EARTH_SOURCE_ID)?.setData({ type: "FeatureCollection", features });
      } catch {
        // Offline or aborted.
      }
      return;
    }

    if (layerKey === "orbits") {
      for (const lid of ["pact-ref-satellites-track", "pact-ref-satellites-pos"]) {
        if (map.getLayer(lid)) {
          map.setLayoutProperty(lid, "visibility", turningOn ? "visible" : "none");
        }
      }
      if (!turningOn) {
        return;
      }
      const ac = new AbortController();
      layerAbort.orbits = ac;
      try {
        const res = await fetch("/api/globe/satellites", { signal: ac.signal });
        if (!res.ok || ac.signal.aborted || mySeq !== layerSeq.orbits || !activeLayers.has("orbits")) {
          return;
        }
        const payload = (await res.json()) as TelemetryResponse;
        if (ac.signal.aborted || mySeq !== layerSeq.orbits || !activeLayers.has("orbits")) {
          return;
        }
        const features: Record<string, unknown>[] = [];
        for (const sat of payload.items) {
          if (
            typeof sat["lon"] === "number" &&
            Number.isFinite(sat["lon"]) &&
            typeof sat["lat"] === "number" &&
            Number.isFinite(sat["lat"])
          ) {
            features.push({
              type: "Feature",
              geometry: { type: "Point", coordinates: [sat["lon"], sat["lat"]] },
              properties: { name: sat["name"] },
            });
          }
          if (Array.isArray(sat["track"])) {
            let seg: [number, number][] = [];
            for (const rawPt of sat["track"]) {
              if (!rawPt || typeof rawPt !== "object" || Array.isArray(rawPt)) {
                continue;
              }
              const pt = rawPt as Record<string, unknown>;
              const ptLat = pt["lat"];
              const ptLon = pt["lon"];
              if (typeof ptLat !== "number" || !Number.isFinite(ptLat) || typeof ptLon !== "number" || !Number.isFinite(ptLon)) {
                continue;
              }
              const prev = seg.length > 0 ? seg[seg.length - 1]! : null;
              if (prev && Math.abs(ptLon - prev[0]) > 180) {
                if (seg.length >= 2) {
                  features.push({ type: "Feature", geometry: { type: "LineString", coordinates: seg }, properties: {} });
                }
                seg = [[ptLon, ptLat]];
              } else {
                seg.push([ptLon, ptLat]);
              }
            }
            if (seg.length >= 2) {
              features.push({ type: "Feature", geometry: { type: "LineString", coordinates: seg }, properties: {} });
            }
          }
        }
        map.getSource(SATELLITES_SOURCE_ID)?.setData({ type: "FeatureCollection", features });
      } catch {
        // Offline or aborted.
      }
      return;
    }

    // energy
    if (!turningOn) {
      if (detailMode === "energy") {
        detailOpen = false;
        detailMode = "none";
        syncPanels();
      }
      return;
    }
    const ac = new AbortController();
    layerAbort.energy = ac;
    try {
      const res = await fetch("/api/globe/energy", { signal: ac.signal });
      if (!res.ok || ac.signal.aborted || mySeq !== layerSeq.energy || !activeLayers.has("energy")) {
        return;
      }
      const payload = (await res.json()) as TelemetryResponse;
      if (ac.signal.aborted || mySeq !== layerSeq.energy || !activeLayers.has("energy")) {
        return;
      }
      showEnergyPanel(payload);
    } catch {
      // Offline or aborted.
    }
  }

  function applySatelliteState(): void {
    btnSatellite.textContent = satelliteEnabled ? "Satellite" : "Dark";
    btnSatellite.setAttribute("aria-pressed", String(satelliteEnabled));
    btnSatellite.classList.toggle("pg-btn-active", satelliteEnabled);
    if (!mapLoaded) {
      return;
    }
    if (map.getLayer(GIBS_LAYER_ID)) {
      map.removeLayer(GIBS_LAYER_ID);
    }
    if (map.getSource(GIBS_SOURCE_ID)) {
      map.removeSource(GIBS_SOURCE_ID);
    }
    map.addSource(GIBS_SOURCE_ID, {
      type: "raster",
      tiles: [buildGibsTileUrl(utcImageryDate)],
      tileSize: 256,
      maxzoom: 9,
      attribution: "NASA GIBS VIIRS",
    });
    map.addLayer(
      {
        id: GIBS_LAYER_ID,
        type: "raster",
        source: GIBS_SOURCE_ID,
        layout: { visibility: satelliteEnabled ? "visible" : "none" },
        paint: { "raster-opacity": 0.88 },
      },
      map.getLayer("pact-4d-edges-solid") ? "pact-4d-edges-solid" : undefined,
    );
  }

  // --- Search Modal Rendering & Focus Trap (REQ-PG-UX-002) ---
  function renderSearchResults(query: string): void {
    searchResults.replaceChildren();
    if (!graphData) {
      searchResults.append(createTextElement("div", "pg-meta-row", "Loading 4D graph..."));
      return;
    }
    const q = query.trim().toLowerCase();
    const allNodes = [...graphData.snapshot.groundNodes, ...graphData.snapshot.universalAxioms];
    const matches = allNodes.filter((n) => {
      const meta = Object.hasOwn(graphData!.metadata, n.id) ? graphData!.metadata[n.id] : undefined;
      if (!q) {
        return true;
      }
      return (
        n.id.toLowerCase().includes(q) ||
        (meta?.title.toLowerCase().includes(q) ?? false) ||
        (n.jurisdiction?.toLowerCase().includes(q) ?? false) ||
        (n.authorityHq?.city.toLowerCase().includes(q) ?? false)
      );
    });
    for (const node of matches.slice(0, 12)) {
      const meta = Object.hasOwn(graphData.metadata, node.id) ? graphData.metadata[node.id] : undefined;
      const btn = createTextElement("button", "pg-card-btn");
      btn.type = "button";
      btn.append(
        createTextElement("strong", undefined, meta?.title ?? node.id),
        createTextElement(
          "span",
          "pg-meta-row",
          `${node.jurisdiction ?? "INTL"} · Z=${node.z} · ${node.placeless ? "Universal Axiom" : (node.authorityHq?.city ?? "")}`,
        ),
      );
      btn.addEventListener("click", () => {
        searchOpen = false;
        syncPanels();
        if (
          typeof node.x === "number" &&
          Number.isFinite(node.x) &&
          typeof node.y === "number" &&
          Number.isFinite(node.y)
        ) {
          map.flyTo({ center: [node.x, node.y], zoom: 4.5, duration: 700 });
        }
        showEntityDetail(node, meta);
      });
      searchResults.append(btn);
    }
    if (matches.length === 0) {
      searchResults.append(createTextElement("div", "pg-meta-row", "No matching public records."));
    }
  }

  function openSearchModal(): void {
    lastFocusedBeforeSearch = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    searchOpen = true;
    syncPanels();
    renderSearchResults(searchInput.value);
    searchInput.focus();
  }

  function closeSearchModal(): void {
    searchOpen = false;
    syncPanels();
    if (lastFocusedBeforeSearch && document.contains(lastFocusedBeforeSearch)) {
      lastFocusedBeforeSearch.focus();
    } else {
      btnSearch.focus();
    }
    lastFocusedBeforeSearch = null;
  }

  // --- Wire UI Event Listeners ---
  btnProjection.addEventListener("click", () => {
    projectionMode = projectionMode === "globe" ? "mercator" : "globe";
    btnProjection.textContent = projectionMode === "globe" ? "3D" : "2D";
    btnProjection.setAttribute("aria-pressed", String(projectionMode === "globe"));
    setMapProjectionSafe(map, projectionMode);
    updateZoomBadges();
  });

  btnSatellite.addEventListener("click", () => {
    satelliteEnabled = !satelliteEnabled;
    applySatelliteState();
  });

  btnFlights.addEventListener("click", () => void setTelemetryLayerState("flights", !activeLayers.has("flights"), true));
  btnEnergy.addEventListener("click", () => void setTelemetryLayerState("energy", !activeLayers.has("energy"), true));
  btnEarth.addEventListener("click", () => void setTelemetryLayerState("earth", !activeLayers.has("earth"), true));
  btnOrbits.addEventListener("click", () => void setTelemetryLayerState("orbits", !activeLayers.has("orbits"), true));
  btnSearch.addEventListener("click", openSearchModal);
  btnMobileSearch.addEventListener("click", openSearchModal);
  btnCloseSearch.addEventListener("click", closeSearchModal);
  searchInput.addEventListener("input", () => renderSearchResults(searchInput.value));
  modalBackdrop.addEventListener("click", (ev) => {
    if (ev.target === modalBackdrop) {
      closeSearchModal();
    }
  });

  const setTeleopOpenState = (open: boolean): void => {
    teleopOpen = open;
    if (teleopOpen) {
      datePopoverOpen = false;
      if (window.innerWidth < 1120) {
        axiomsOpen = false;
        detailOpen = false;
        detailMode = "none";
      }
    } else {
      // Closing cockpit always disconnects any active bridge and halts POV polling!
      disconnectBridge();
    }
    syncPanels();
  };

  btnTeleop.addEventListener("click", () => setTeleopOpenState(!teleopOpen));
  btnMobileTeleop.addEventListener("click", () => setTeleopOpenState(!teleopOpen));
  btnCloseTeleop.addEventListener("click", () => setTeleopOpenState(false));

  const toggleAxioms = (): void => {
    const next = !axiomsOpen;
    closeAllFloating();
    axiomsOpen = next;
    if (next && window.innerWidth < 1120 && teleopOpen) {
      setTeleopOpenState(false);
    }
    syncPanels();
  };
  btnAxioms.addEventListener("click", toggleAxioms);
  btnMobileAxioms.addEventListener("click", toggleAxioms);
  btnCloseAxioms.addEventListener("click", () => {
    axiomsOpen = false;
    syncPanels();
  });

  btnCloseDetail.addEventListener("click", () => {
    detailOpen = false;
    detailMode = "none";
    syncPanels();
  });

  const toggleDatePopover = (): void => {
    const next = !datePopoverOpen;
    closeAllFloating();
    datePopoverOpen = next;
    if (next && window.innerWidth < 640 && teleopOpen) {
      setTeleopOpenState(false);
    }
    syncPanels();
  };
  btnDateDesktop.addEventListener("click", toggleDatePopover);
  btnMobileDate.addEventListener("click", toggleDatePopover);
  btnCloseDate.addEventListener("click", () => {
    datePopoverOpen = false;
    syncPanels();
  });

  btnApplyDate.addEventListener("click", () => {
    const valid = parseStrictUtcImageryDate(dateInput.value);
    if (!valid) {
      dateStatus.textContent = "Invalid UTC date (expected YYYY-MM-DD)";
      return;
    }
    utcImageryDate = valid;
    dateStatus.textContent = `UTC ${utcImageryDate}`;
    satelliteEnabled = true;
    applySatelliteState();
    syncUrlHash();
    datePopoverOpen = false;
    syncPanels();
  });

  dockRange.addEventListener("input", () => {
    selectedYear = Number(dockRange.value);
    dockYearLabel.textContent = `T <= ${selectedYear}`;
    btnLiveReset.classList.remove("pg-btn-active");
    syncUrlHash();
    void fetchAndRenderGraph();
  });

  btnLiveReset.addEventListener("click", () => {
    selectedYear = null;
    dockRange.value = "2026";
    dockYearLabel.textContent = "Live (All T)";
    btnLiveReset.classList.add("pg-btn-active");
    syncUrlHash();
    void fetchAndRenderGraph();
  });

  jurSelect.addEventListener("change", () => {
    selectedJurisdiction = jurSelect.value;
    syncUrlHash();
    void fetchAndRenderGraph();
  });

  // Teleop PACT §25 Hardware Gate, E-Stop & Loopback WS bridge controls
  btnTryHw.addEventListener("click", () => {
    const selectedProfileId = embodimentSelect.value || "unitree-h1-01";
    const verdict = evaluateHardwareAuthGate(
      "hardware",
      selectedProfileId,
      {
        mandateId: "",
        robotId: selectedProfileId,
        expiresAtMs: 0,
        humanAttested: false,
        maxVxMps: 0.3,
        geofenceRadiusM: 3.0,
      },
      Date.now(),
    );
    teleopMode = verdict.allowed ? "hardware" : "sim";
    teleopModeBadge.textContent = verdict.allowed ? "HARDWARE ARMED" : "SIM SANDBOX";
    hwGateMsg.textContent = verdict.allowed
      ? "PACT §25 Gate: authorized"
      : "PACT §25 Gate: denied (signed §17.6 external-irreversible proof required)";
  });

  btnEstop.addEventListener("click", triggerEstop);
  btnReleaseEstop.addEventListener("click", () => {
    teleopEstop = false;
    syncEstopUi();
    if (teleopWs && !closingSockets.has(teleopWs) && teleopWs.readyState === WebSocket.OPEN) {
      teleopWs.send(
        JSON.stringify({
          estop: false,
          estop_release: true,
          vx: 0,
          vy: 0,
          yaw: 0,
          posture: "stand",
          cmd_ts: Date.now() / 1000,
        }),
      );
    }
  });

  btnBridgeToggle.addEventListener("click", () => {
    if (teleopWs && !closingSockets.has(teleopWs)) {
      disconnectBridge();
      return;
    }
    bridgeConnState = "connecting";
    syncBridgeModeLock();
    bridgeStatus.textContent = "Bridge: connecting ws://127.0.0.1:8765...";
    btnBridgeToggle.textContent = "Cancel Connection";
    try {
      const ws = new WebSocket("ws://127.0.0.1:8765");
      let hadError = false;
      teleopWs = ws;
      ws.addEventListener("open", () => {
        if (teleopWs !== ws || closingSockets.has(ws)) {
          return;
        }
        bridgeConnState = "connected";
        syncBridgeModeLock();
        bridgeStatus.textContent = `Bridge: connected (${teleopMode.toUpperCase()}, Private Frame ON)`;
        btnBridgeToggle.textContent = "Disconnect Bridge";
      });
      ws.addEventListener("message", (ev) => {
        if (teleopWs !== ws || closingSockets.has(ws)) {
          return;
        }
        try {
          const parsed = JSON.parse(String(ev.data)) as unknown;
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            return;
          }
          const msg = parsed as Record<string, unknown>;
          if (Object.hasOwn(msg, "camera_url")) {
            const nextCamUrl = typeof msg["camera_url"] === "string" ? msg["camera_url"] : null;
            applyPovState(stepPovCameraPollState(povState, { type: "urlChanged", cameraUrl: nextCamUrl }));
          }
        } catch {
          // Ignore malformed frame.
        }
      });
      ws.addEventListener("error", () => {
        if (teleopWs !== ws || closingSockets.has(ws)) {
          return;
        }
        hadError = true;
        bridgeStatus.textContent = "Bridge: unavailable on loopback ws://127.0.0.1:8765";
      });
      ws.addEventListener("close", () => {
        if (teleopWs !== ws) {
          return;
        }
        teleopWs = null;
        bridgeConnState = "disconnected";
        teleopEstop = true;
        syncEstopUi();
        syncBridgeModeLock();
        applyPovState(stepPovCameraPollState(povState, { type: "urlChanged", cameraUrl: null }));
        if (!hadError && !closingSockets.has(ws)) {
          bridgeStatus.textContent = "Bridge: ws://127.0.0.1:8765 (disconnected)";
        }
        btnBridgeToggle.textContent = "Connect Loopback Bridge";
      });
    } catch {
      bridgeConnState = "disconnected";
      syncBridgeModeLock();
      bridgeStatus.textContent = "Bridge: connection blocked";
      btnBridgeToggle.textContent = "Connect Loopback Bridge";
    }
  });

  // Global keyboard handler: REQ-PG-UX-002 modifier guards + focus trap + REQ-PG-TELEOP-003 Spacebar E-Stop
  window.addEventListener("keydown", (ev: KeyboardEvent) => {
    if (teleopOpen && !searchOpen && (ev.code === "Space" || ev.key === " " || ev.key === "Spacebar")) {
      const targetEl = ev.target instanceof HTMLElement ? ev.target : null;
      const targetTag = targetEl ? targetEl.tagName : "BODY";
      const targetType = targetEl instanceof HTMLInputElement ? targetEl.type : undefined;
      if (shouldSpacebarTriggerEstop(ev.key, targetTag, targetType, Boolean(targetEl?.isContentEditable))) {
        ev.preventDefault();
        triggerEstop();
        return;
      }
    }

    if (searchOpen && ev.key === "Tab") {
      const focusables = searchModal.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      if (focusables.length > 0) {
        const first = focusables[0]!;
        const last = focusables[focusables.length - 1]!;
        if (!searchModal.contains(document.activeElement)) {
          ev.preventDefault();
          (ev.shiftKey ? last : first).focus();
          return;
        }
        if (ev.shiftKey && document.activeElement === first) {
          ev.preventDefault();
          last.focus();
        } else if (!ev.shiftKey && document.activeElement === last) {
          ev.preventDefault();
          first.focus();
        }
      }
      return;
    }

    const a11y = evaluateShortcutAndModalA11y(
      {
        key: ev.key,
        ctrlKey: ev.ctrlKey,
        metaKey: ev.metaKey,
        altKey: ev.altKey,
        isComposing: ev.isComposing,
        defaultPrevented: ev.defaultPrevented,
        isEditableTarget: isEditableElement(ev.target),
        getModifierState: (m) => ev.getModifierState(m),
      },
      searchOpen,
    );

    if (!a11y.shortcutHandled) {
      return;
    }
    const lower = ev.key.toLowerCase();
    if (lower === "escape") {
      if (searchOpen) {
        ev.preventDefault();
        closeSearchModal();
      } else if (datePopoverOpen || axiomsOpen || detailOpen || teleopOpen) {
        ev.preventDefault();
        closeAllFloating();
        if (teleopOpen) {
          setTeleopOpenState(false);
        } else {
          syncPanels();
        }
      }
    } else if (lower === "/" && !searchOpen) {
      ev.preventDefault();
      openSearchModal();
    } else if (lower === "g" && !searchOpen) {
      ev.preventDefault();
      btnProjection.click();
    } else if (lower === "t" && !searchOpen) {
      ev.preventDefault();
      setTeleopOpenState(!teleopOpen);
    }
  });

  // Map lifecycle
  map.on("load", () => {
    mapLoaded = true;
    setMapProjectionSafe(map, projectionMode);
    installPactDataLayers(map, satelliteEnabled, utcImageryDate);
    updateZoomBadges();
    void fetchAndRenderGraph();
    for (const layerKey of initialToggleLayers) {
      void setTelemetryLayerState(layerKey, true, false);
    }
  });

  map.on("zoom", updateZoomBadges);

  map.on("click", "pact-4d-nodes-core", (ev) => {
    const props = ev.features?.[0]?.properties;
    const id = typeof props?.["id"] === "string" ? props["id"] : null;
    if (!id || !graphData) {
      return;
    }
    const found = graphData.snapshot.groundNodes.find((n) => n.id === id);
    if (found) {
      const meta = Object.hasOwn(graphData.metadata, id) ? graphData.metadata[id] : undefined;
      showEntityDetail(found, meta);
    }
  });

  window.addEventListener("resize", () => {
    syncPanels();
    map.resize();
  });

  window.addEventListener("pagehide", () => {
    graphAbort?.abort();
    for (const k of ["flights", "energy", "earth", "orbits"] as const) {
      layerAbort[k]?.abort();
    }
    disconnectBridge();
  });

  syncPanels();
  syncEstopUi();
  syncBridgeModeLock();
  renderPovState();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", bootGlobeApp, { once: true });
} else {
  bootGlobeApp();
}
