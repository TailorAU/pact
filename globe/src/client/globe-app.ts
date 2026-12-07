/**
 * Full interactive PACT Globe (4D) client for /globe:
 * - Real MapLibre GL 3D/2D globe with OpenFreeMap Dark/Light vector basemaps & NASA GIBS UTC satellite imagery.
 * - 4D epistemic nodes with dense jurisdiction pillar layout (layoutDenseJurisdictionPillar),
 *   antimeridian dependency arcs, WebGL2 custom layer (orderCustomLayerAfterBasemap + VAO restore + context recovery),
 *   Universal Axioms drawer, and T time scrubber + Live (All T).
 * - Live telemetry overlays (/api/globe/flights, energy, earth-events, satellites) with AbortController cancellation.
 * - Keyboard shortcuts & Search modal guarded by evaluateShortcutAndModalA11y (Ctrl/Meta/Alt/AltGraph/IME).
 * - Local-only Teleop Cockpit (/globe ONLY) with fail-closed E-Stop, full inbound teleop.state parsing,
 *   20 Hz Sandbox Drive loop (WASD/Arrows + D-Pad), Private Local-Frame Mode, PACT §25 hardware mandate/proof
 *   inputs + Speed/Geofence sliders (onMandateLimitEdited), Spacebar E-Stop priority, POV 220 ms error-halt
 *   reticle, and race-safe loopback WebSocket client.
 * - Strict #gv= URL hash sanitization on boot & hashchange (zero private robot coords).
 */
import type { ProjectedNode4D } from "../ports/epistemic-graph.js";
import type { PactAuthorizationProof } from "../ports/pact-client.js";
import { validateExternalEntityUrl, validateLocalCameraUrl } from "../slices/security/csp-and-urls.js";
import {
  getSolarBodyMetadata,
  SOLAR_SYSTEM_BODIES,
  type SolarBodyMetadata,
  type SolarBodyState,
} from "../slices/solar/ephemeris.js";
import {
  listEmbodimentProfiles,
  shouldSpacebarTriggerEstop,
  STALE_ESTOP_SUPPRESS_WINDOW_MS,
  UNITREE_H1_REFERENCE_PROFILE,
} from "../slices/teleop/index.js";
import {
  evaluateShortcutAndModalA11y,
  formatUtcImageryDate,
  parseGlobeHash,
  parseStrictUtcImageryDate,
  POV_REFRESH_INTERVAL_MS,
  serializeGlobeHash,
  stepPovCameraPollState,
  type CelestialBodyId,
  type PovPollState,
} from "../slices/ux/index.js";
import {
  type BasemapMode,
  buildEpistemicEdgesGeoJson,
  buildEpistemicNodesGeoJson,
  buildGibsTileUrl,
  createEpistemicWebGl2CustomLayer,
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
  OPENFREEMAP_LIGHT_STYLE,
  PACT_WEBGL2_LAYER_ID,
  performWebGlContextLossTeardown,
  pickForegroundEpistemicFeatureId,
  SATELLITES_SOURCE_ID,
  setMapProjectionSafe,
} from "./globe-shared.js";
import {
  describePactAutonomyTier,
  extractSpaceWeatherFromSolarEnvelope,
  formatEarthDistance,
  formatHeliocentricAu,
  formatLightTimeSeconds,
  formatSpaceWeatherPill,
  formatUtcClockTimestamp,
  resolveInitialGlobeView,
  resolveVisualParentId,
  SOLAR_TIME_WARP_PRESETS,
  type GlobeViewMode,
  type SolarApiEnvelopeLike,
  type SolarScaleMode,
  type SolarSpaceWeatherSummaryLike,
} from "./solar-state.js";
import { createSolarSystemRenderer, type SolarSystemController } from "./solar-system.js";
import {
  applyInboundTeleopState,
  applyMandateLimitEdit,
  applyTeleopConnecting,
  applyTeleopDisconnectOrClose,
  applyTeleopSocketOpen,
  buildLoopbackBridgeWsUrl,
  buildMandateJcsPayloadJson,
  buildTeleopDriveStep,
  buildTeleopEstopAction,
  canReleaseTeleopEstop,
  canSendDriveHeartbeat,
  createInitialTeleopState,
  evaluateClientHardwareUnlock,
  expirePendingReleaseIfTimedOut,
  isModeSelectorDisabled,
  requestTeleopEstopRelease,
  resolveActiveProfile,
  TELEOP_DRIVE_INTERVAL_MS,
  type TeleopClientState,
  type TeleopDriveInput,
  type TeleopPosture,
} from "./teleop-state.js";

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

async function computeSha256Base64Url(text: string): Promise<string | null> {
  if (typeof window === "undefined" || !window.crypto?.subtle) {
    return null;
  }
  const bytes = new TextEncoder().encode(text);
  const digest = new Uint8Array(await window.crypto.subtle.digest("SHA-256", bytes));
  let binary = "";
  for (let i = 0; i < digest.length; i += 1) {
    binary += String.fromCharCode(digest[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function bootGlobeApp(): void {
  const rawContainer = document.getElementById("pact-globe-viewport");
  if (!rawContainer) {
    return;
  }
  const container: HTMLElement = rawContainer;

  const initialHash = parseGlobeHash(window.location.hash);
  const initialResolution = resolveInitialGlobeView(document.body.dataset["defaultBody"], initialHash.body);
  let activeView: GlobeViewMode = initialResolution.viewMode;
  let projectionMode: "globe" | "mercator" = "globe";
  let basemapMode: BasemapMode = "dark";
  let vectorBaseStyle: "dark" | "light" = "dark";
  let utcImageryDate = initialHash.utcImageryDate ?? defaultUtcImageryDate();
  let selectedJurisdiction = initialHash.jurisdiction ?? "";
  let selectedYear: number | null = parseYearFromTimeHorizon(initialHash.timeHorizon);
  let earthGraphData: GlobeGraphApiResponse | null = null;
  let lastEarthModeBadgeText = "REFERENCE";
  let lastEarthModeBadgeClass = "pg-badge pg-badge-reference";
  let lastSolarModeBadgeText = "LIVE 4D";
  let lastSolarModeBadgeClass = "pg-badge pg-badge-system";
  let solarWeather: SolarSpaceWeatherSummaryLike | null = null;
  let solarInspectorOpen = initialResolution.openInspector;
  let solarInspectorMode: "body" | "weather" = "body";
  let activeSolarBodyId = initialResolution.focusBodyId;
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
  let styleChangeSeq = 0;
  let lastLayoutZoom = 2.1;
  let activeCustomLayerCount = 0;
  let lastFocusedBeforeSearch: HTMLElement | null = null;
  const webgl2LayerHandle = createEpistemicWebGl2CustomLayer();
  let map: MapLibreMapInstance | null = null;
  let solarAbort: AbortController | null = null;
  let solarWeatherPollTimer: number | null = null;

  function getActiveGraphData(): GlobeGraphApiResponse | null {
    return activeView === "earth" ? earthGraphData : null;
  }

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

  // Cached GeoJSON for re-hydration across Dark/Light basemap style switches
  let cachedFlightsGeoJson: Record<string, unknown> | null = null;
  let cachedEarthGeoJson: Record<string, unknown> | null = null;
  let cachedSatellitesGeoJson: Record<string, unknown> | null = null;

  // Teleop local state (fail-closed E-Stop latched on boot; Private Local-Frame enforced)
  let teleopState: TeleopClientState = createInitialTeleopState(UNITREE_H1_REFERENCE_PROFILE);
  let teleopWs: WebSocket | null = null;
  const closingSockets = new WeakSet<WebSocket>();
  let povTimer: number | null = null;
  let driveHeartbeatTimer: number | null = null;
  let releasePendingTimer: number | null = null;
  let selectedPosture: TeleopPosture = "stand";
  const heldDriveKeys = new Set<string>();
  let dpadInput: { forward: -1 | 0 | 1; strafe: -1 | 0 | 1; yaw: -1 | 0 | 1 } = {
    forward: 0,
    strafe: 0,
    yaw: 0,
  };
  let povState: PovPollState = {
    activeUrl: null,
    povErrorUrl: null,
    refreshIntervalActive: false,
    fallbackReticleVisible: true,
    retryControlVisible: false,
  };

  function buildCanonicalHash(): string {
    const hashBody: CelestialBodyId =
      activeView === "earth"
        ? "earth"
        : activeSolarBodyId === "moon" || activeSolarBodyId === "mars"
          ? activeSolarBodyId
          : "system";
    return serializeGlobeHash({
      validFlightIcao: initialHash.validFlightIcao,
      utcImageryDate,
      mode: initialHash.mode ?? "epistemic",
      jurisdiction: selectedJurisdiction || null,
      layers: [...activeLayers],
      timeHorizon: selectedYear !== null ? `${String(selectedYear).padStart(4, "0")}-12-31` : "now",
      body: hashBody,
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

  // 0. Full-viewport 3D Solar System Orrery host container
  const solarViewport = createTextElement("div", "pg-solar-viewport");
  solarViewport.id = "pact-solar-viewport";
  solarViewport.setAttribute("role", "application");
  solarViewport.setAttribute("aria-label", "PACT System 4D live interactive 3D Solar System");
  solarViewport.hidden = activeView !== "system";

  // --- Build Responsive HUD DOM ---
  // 1. Top Brand (desktop >= 640px)
  const brandBar = createTextElement("header", "pg-surface pg-brand");
  brandBar.id = "hud-brand";
  brandBar.dataset["hud"] = "header-brand";
  const brandTitle = createTextElement(
    "span",
    "pg-brand-title",
    activeView === "system" ? "PACT System (4D)" : "PACT Globe · 4D",
  );
  const modeBadge = createTextElement(
    "span",
    activeView === "system" ? lastSolarModeBadgeClass : lastEarthModeBadgeClass,
    activeView === "system" ? lastSolarModeBadgeText : lastEarthModeBadgeText,
  );
  brandBar.append(brandTitle, modeBadge);

  // 2. Top Mode Pill (desktop + mobile)
  const modePill = createTextElement("nav", "pg-surface pg-mode-pill");
  modePill.id = "hud-mode-pill";
  modePill.dataset["hud"] = "top-mode-pill";
  modePill.setAttribute("aria-label", "PACT System view switcher and layer controls");

  const bodyGroup = createTextElement("div", "pg-body-group");
  bodyGroup.id = "hud-body-switcher";
  bodyGroup.setAttribute("role", "group");
  bodyGroup.setAttribute("aria-label", "Solar System and Earth 4D view switcher");

  const btnViewSystem = createTextElement(
    "button",
    activeView === "system" ? "pg-btn pg-btn-compact pg-body-btn pg-btn-active" : "pg-btn pg-btn-compact pg-body-btn",
    "Solar System",
  );
  btnViewSystem.type = "button";
  btnViewSystem.dataset["body"] = "system";
  btnViewSystem.setAttribute("aria-pressed", String(activeView === "system"));

  const btnViewEarth = createTextElement(
    "button",
    activeView === "earth" ? "pg-btn pg-btn-compact pg-body-btn pg-btn-active" : "pg-btn pg-btn-compact pg-body-btn",
    "Earth 4D",
  );
  btnViewEarth.type = "button";
  btnViewEarth.dataset["body"] = "earth";
  btnViewEarth.setAttribute("aria-pressed", String(activeView === "earth"));

  bodyGroup.append(btnViewSystem, btnViewEarth);

  const pillDivider = createTextElement("span", "pg-pill-divider");
  pillDivider.setAttribute("aria-hidden", "true");

  // Solar System mode pill controls
  const btnSolarScale = createTextElement("button", "pg-btn pg-btn-compact pg-btn-active", "Orrery");
  btnSolarScale.id = "pg-solar-scale-btn";
  btnSolarScale.type = "button";
  btnSolarScale.title = "Toggle Orrery vs True AU physical scale";
  btnSolarScale.setAttribute("aria-pressed", "false");

  const btnSolarOrbits = createTextElement("button", "pg-btn pg-btn-compact pg-btn-active", "Orbits");
  btnSolarOrbits.id = "pg-solar-orbits-btn";
  btnSolarOrbits.type = "button";
  btnSolarOrbits.setAttribute("aria-pressed", "true");

  const solarJumpSelect = document.createElement("select");
  solarJumpSelect.id = "pg-solar-jump-select";
  solarJumpSelect.name = "solarFocusBody";
  solarJumpSelect.className = "pg-select pg-solar-select";
  solarJumpSelect.setAttribute("aria-label", "Focus Solar System body");
  const jumpGroups: readonly { readonly label: string; readonly kinds: readonly string[] }[] = [
    { label: "Star & Planets", kinds: ["star", "planet"] },
    { label: "Moons", kinds: ["moon"] },
    { label: "Dwarf Planets", kinds: ["dwarf"] },
    { label: "Deep Space Probes", kinds: ["spacecraft"] },
  ];
  for (const grp of jumpGroups) {
    const optGroup = document.createElement("optgroup");
    optGroup.label = grp.label;
    for (const meta of SOLAR_SYSTEM_BODIES) {
      if (!grp.kinds.includes(meta.kind)) {
        continue;
      }
      const opt = document.createElement("option");
      opt.value = meta.id;
      opt.textContent = meta.parentId && meta.parentId !== "sun" ? `${meta.name} (${meta.parentId})` : meta.name;
      if (meta.id === activeSolarBodyId) {
        opt.selected = true;
      }
      optGroup.append(opt);
    }
    solarJumpSelect.append(optGroup);
  }

  const solarOnlyControls: readonly HTMLElement[] = [btnSolarScale, btnSolarOrbits, solarJumpSelect];

  // Earth 4D mode pill controls
  const btnProjection = createTextElement("button", "pg-btn pg-btn-compact pg-btn-active", "3D");
  btnProjection.type = "button";
  btnProjection.setAttribute("aria-pressed", "true");

  const btnBasemapDark = createTextElement("button", "pg-btn pg-btn-compact pg-btn-active", "Dark");
  btnBasemapDark.type = "button";
  btnBasemapDark.dataset["basemap"] = "dark";
  btnBasemapDark.setAttribute("aria-pressed", "true");

  const btnBasemapLight = createTextElement("button", "pg-btn pg-btn-compact", "Light");
  btnBasemapLight.type = "button";
  btnBasemapLight.dataset["basemap"] = "light";
  btnBasemapLight.setAttribute("aria-pressed", "false");

  const btnBasemapSatellite = createTextElement("button", "pg-btn pg-btn-compact", "Satellite");
  btnBasemapSatellite.type = "button";
  btnBasemapSatellite.dataset["basemap"] = "satellite";
  btnBasemapSatellite.setAttribute("aria-pressed", "false");

  const btnFlights = createTextElement("button", "pg-btn pg-btn-compact", "Flights");
  btnFlights.type = "button";
  btnFlights.setAttribute("aria-pressed", "false");

  const btnEnergy = createTextElement("button", "pg-btn pg-btn-compact", "NEM");
  btnEnergy.type = "button";
  btnEnergy.setAttribute("aria-pressed", "false");

  const btnEarth = createTextElement("button", "pg-btn pg-btn-compact", "Events");
  btnEarth.type = "button";
  btnEarth.setAttribute("aria-label", "Toggle Earth natural events layer");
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

  const earthOnlyControls: readonly HTMLElement[] = [
    btnProjection,
    btnBasemapDark,
    btnBasemapLight,
    btnBasemapSatellite,
    btnFlights,
    btnEnergy,
    btnEarth,
    btnOrbits,
  ];

  modePill.append(
    bodyGroup,
    pillDivider,
    btnSolarScale,
    btnSolarOrbits,
    solarJumpSelect,
    btnProjection,
    btnBasemapDark,
    btnBasemapLight,
    btnBasemapSatellite,
    btnFlights,
    btnEnergy,
    btnEarth,
    btnOrbits,
    btnSearch,
  );

  // 3. Top Right Controls (desktop >= 640px)
  const topRight = createTextElement("div", "pg-surface pg-top-right");
  topRight.id = "hud-top-right";
  topRight.dataset["hud"] = "top-right-controls";
  const btnSolarWeather = createTextElement("button", "pg-btn pg-btn-compact pg-weather-btn");
  btnSolarWeather.id = "hud-solar-weather";
  btnSolarWeather.type = "button";
  btnSolarWeather.setAttribute("aria-label", "Live NOAA SWPC space weather status");
  const solarWeatherDot = createTextElement("span", "pg-weather-dot");
  const solarWeatherLabel = createTextElement("span", undefined, "Kp — · Solar");
  btnSolarWeather.append(solarWeatherDot, solarWeatherLabel);

  const btnTeleop = createTextElement("button", "pg-btn pg-btn-compact", "Teleop Cockpit");
  btnTeleop.type = "button";
  btnTeleop.setAttribute("aria-pressed", "false");
  topRight.append(btnSolarWeather, btnTeleop);

  // 4. Bottom Left Controls (desktop >= 640px)
  const bottomLeft = createTextElement("div", "pg-surface pg-bottom-left");
  bottomLeft.id = "hud-bottom-left";
  bottomLeft.dataset["hud"] = "bottom-left-axioms-control";
  const btnSolarOverview = createTextElement("button", "pg-btn pg-btn-compact", "Overview");
  btnSolarOverview.id = "pg-solar-overview-btn";
  btnSolarOverview.type = "button";
  const btnAxioms = createTextElement("button", "pg-btn pg-btn-compact", "Axioms (0)");
  btnAxioms.type = "button";
  btnAxioms.setAttribute("aria-pressed", "false");
  const btnDateDesktop = createTextElement("button", "pg-btn pg-btn-compact", "UTC Date");
  btnDateDesktop.type = "button";
  btnDateDesktop.setAttribute("aria-pressed", "false");
  bottomLeft.append(btnSolarOverview, btnAxioms, btnDateDesktop);

  // 4b. Bottom Center 4D Solar Time Warp Dock (System mode, desktop >= 640px)
  const solarDock = createTextElement("section", "pg-surface pg-solar-dock");
  solarDock.id = "hud-solar-dock";
  solarDock.dataset["hud"] = "solar-4d-dock";
  solarDock.setAttribute("aria-label", "4D Solar System live UTC clock and time-warp controls");

  const btnSolarPlay = createTextElement("button", "pg-btn pg-btn-compact pg-btn-active", "⏸");
  btnSolarPlay.id = "pg-solar-play-btn";
  btnSolarPlay.type = "button";
  btnSolarPlay.setAttribute("aria-label", "Pause or resume orbital simulation");
  btnSolarPlay.setAttribute("aria-pressed", "true");

  const warpGroup = createTextElement("div", "pg-warp-group");
  warpGroup.setAttribute("role", "group");
  warpGroup.setAttribute("aria-label", "Time warp speed");
  const warpButtons = new Map<string, HTMLButtonElement>();
  for (const preset of SOLAR_TIME_WARP_PRESETS) {
    const isLive = preset.id === "live";
    const wb = createTextElement(
      "button",
      isLive ? "pg-btn pg-btn-compact pg-btn-active" : "pg-btn pg-btn-compact",
      preset.shortLabel,
    );
    wb.type = "button";
    wb.dataset["warp"] = preset.id;
    wb.title = preset.label;
    wb.setAttribute("aria-pressed", String(isLive));
    warpButtons.set(preset.id, wb);
    warpGroup.append(wb);
  }

  const btnSolarNow = createTextElement("button", "pg-btn pg-btn-compact", "Live");
  btnSolarNow.id = "pg-solar-now-btn";
  btnSolarNow.type = "button";
  btnSolarNow.title = "Snap simulation clock to real-time UTC";

  const solarClockText = createTextElement("span", "pg-solar-clock", formatUtcClockTimestamp(new Date()));
  solarClockText.id = "pg-solar-clock";

  solarDock.append(btnSolarPlay, warpGroup, btnSolarNow, solarClockText);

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
  const btnMobileSolarPlay = createTextElement("button", "pg-btn pg-btn-active", "⏸");
  btnMobileSolarPlay.type = "button";
  btnMobileSolarPlay.setAttribute("aria-label", "Pause or resume orbital simulation");
  const btnMobileSolarWarp = createTextElement("button", "pg-btn", "1×");
  btnMobileSolarWarp.type = "button";
  btnMobileSolarWarp.setAttribute("aria-label", "Cycle solar time-warp speed");
  const btnMobileSolarWeather = createTextElement("button", "pg-btn", "☀ Kp");
  btnMobileSolarWeather.type = "button";
  btnMobileSolarWeather.setAttribute("aria-label", "Open live space weather");
  const btnMobileSolarBodies = createTextElement("button", "pg-btn", "Bodies");
  btnMobileSolarBodies.type = "button";

  const btnMobileAxioms = createTextElement("button", "pg-btn", "Axioms");
  btnMobileAxioms.type = "button";
  const btnMobileDate = createTextElement("button", "pg-btn", "UTC Date");
  btnMobileDate.type = "button";
  const btnMobileSearch = createTextElement("button", "pg-btn", "Search");
  btnMobileSearch.type = "button";
  const btnMobileTeleop = createTextElement("button", "pg-btn", "Teleop");
  btnMobileTeleop.type = "button";
  mobileBar.append(
    btnMobileSolarPlay,
    btnMobileSolarWarp,
    btnMobileSolarWeather,
    btnMobileSolarBodies,
    btnMobileAxioms,
    btnMobileDate,
    btnMobileSearch,
    btnMobileTeleop,
  );

  const mobileZoom = createTextElement("div", "pg-surface pg-mobile-zoom", "1.0×");
  mobileZoom.id = "hud-mobile-zoom";
  mobileZoom.dataset["hud"] = "compact-zoom-badge";

  // 7b. Solar System Body & Space Weather Inspector Drawer
  const solarInspector = createTextElement("aside", "pg-surface pg-solar-inspector");
  solarInspector.id = "hud-solar-inspector";
  solarInspector.dataset["hud"] = "solar-body-inspector";
  solarInspector.setAttribute("aria-label", "Solar System body telemetry and PACT autonomy latency");
  solarInspector.hidden = true;
  const solarInspectorHead = createTextElement("div", "pg-drawer-head");
  const solarInspectorTitleWrap = createTextElement("div", "pg-meta-row");
  const solarInspectorSwatch = createTextElement("span", "pg-solar-swatch");
  const solarInspectorTitle = createTextElement("h2", "pg-drawer-title", "Sun");
  solarInspectorTitleWrap.append(solarInspectorSwatch, solarInspectorTitle);
  const btnCloseSolarInspector = createTextElement("button", "pg-btn pg-btn-compact", "Close");
  btnCloseSolarInspector.type = "button";
  solarInspectorHead.append(solarInspectorTitleWrap, btnCloseSolarInspector);
  const solarInspectorBody = createTextElement("div", "pg-drawer-body");
  solarInspector.append(solarInspectorHead, solarInspectorBody);

  // 8. Imagery Date Popover (bounded strictly above bottom bar & attribution)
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

  // 11a. Status & Embodiment Profile Card
  const teleopStatusCard = createTextElement("div", "pg-card");
  const teleopModeRow = createTextElement("div", "pg-meta-row");
  const teleopModeBadge = createTextElement("span", "pg-badge pg-badge-estop", "SANDBOX");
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
    if (prof.profileId === UNITREE_H1_REFERENCE_PROFILE.profileId) {
      opt.selected = true;
    }
    embodimentSelect.append(opt);
  }

  const telemetryReadout = createTextElement(
    "div",
    "pg-meta-row",
    `Robot: ${teleopState.robotId} · Pos: ${teleopState.lat.toFixed(4)}, ${teleopState.lon.toFixed(4)} · Vel: 0.00 m/s`,
  );
  telemetryReadout.id = "pg-teleop-telemetry";
  teleopStatusCard.append(teleopModeRow, embodimentSelect, telemetryReadout);

  // 11b. Fail-Closed E-Stop Card
  const estopCard = createTextElement("div", "pg-card");
  const estopRow = createTextElement("div", "pg-meta-row");
  const btnEstop = createTextElement("button", "pg-btn pg-btn-danger", "E-STOP (Space)");
  btnEstop.id = "pg-btn-estop";
  btnEstop.type = "button";
  const btnReleaseEstop = createTextElement("button", "pg-btn pg-btn-compact", "Release E-Stop");
  btnReleaseEstop.id = "pg-btn-release-estop";
  btnReleaseEstop.type = "button";
  btnReleaseEstop.disabled = true;
  estopRow.append(btnEstop, btnReleaseEstop);
  const estopStatus = createTextElement(
    "div",
    "pg-meta-row",
    "E-Stop: ENGAGED (connect loopback bridge & await teleop.state)",
  );
  estopStatus.id = "pg-estop-status";
  estopCard.append(estopRow, estopStatus);

  // 11c. Sandbox Drive Controls (WASD/Arrows + Clickable D-Pad + 20 Hz heartbeat)
  const driveCard = createTextElement("div", "pg-card");
  const driveHeader = createTextElement("div", "pg-meta-row", "Drive Controls (WASD / Arrows / D-Pad · 20 Hz)");
  const dpadGrid = createTextElement("div", "pg-dpad-grid");

  const dpadSpacer1 = createTextElement("span", "pg-dpad-spacer", ".");
  const btnDriveFwd = createTextElement("button", "pg-btn pg-btn-compact", "▲");
  btnDriveFwd.type = "button";
  btnDriveFwd.id = "pg-dpad-fwd";
  btnDriveFwd.setAttribute("aria-label", "Drive forward");
  const dpadSpacer2 = createTextElement("span", "pg-dpad-spacer", ".");

  const btnDriveLeft = createTextElement("button", "pg-btn pg-btn-compact", "◀");
  btnDriveLeft.type = "button";
  btnDriveLeft.id = "pg-dpad-left";
  btnDriveLeft.setAttribute("aria-label", "Turn left");

  const btnDriveStop = createTextElement("button", "pg-btn pg-btn-compact", "■");
  btnDriveStop.type = "button";
  btnDriveStop.id = "pg-dpad-stop";
  btnDriveStop.setAttribute("aria-label", "Zero drive velocity");

  const btnDriveRight = createTextElement("button", "pg-btn pg-btn-compact", "▶");
  btnDriveRight.type = "button";
  btnDriveRight.id = "pg-dpad-right";
  btnDriveRight.setAttribute("aria-label", "Turn right");

  const dpadSpacer3 = createTextElement("span", "pg-dpad-spacer", ".");
  const btnDriveRev = createTextElement("button", "pg-btn pg-btn-compact", "▼");
  btnDriveRev.type = "button";
  btnDriveRev.id = "pg-dpad-rev";
  btnDriveRev.setAttribute("aria-label", "Drive reverse");
  const dpadSpacer4 = createTextElement("span", "pg-dpad-spacer", ".");

  dpadGrid.append(
    dpadSpacer1,
    btnDriveFwd,
    dpadSpacer2,
    btnDriveLeft,
    btnDriveStop,
    btnDriveRight,
    dpadSpacer3,
    btnDriveRev,
    dpadSpacer4,
  );

  const postureRow = createTextElement("div", "pg-meta-row");
  const postureButtons: Record<TeleopPosture, HTMLButtonElement> = {
    stand: createTextElement("button", "pg-btn pg-btn-compact pg-btn-active", "Stand"),
    walk: createTextElement("button", "pg-btn pg-btn-compact", "Walk"),
    damp: createTextElement("button", "pg-btn pg-btn-compact", "Damp"),
  };
  for (const posture of ["stand", "walk", "damp"] as const) {
    postureButtons[posture].type = "button";
    postureButtons[posture].setAttribute("aria-pressed", String(posture === selectedPosture));
    postureRow.append(postureButtons[posture]);
  }
  driveCard.append(driveHeader, dpadGrid, postureRow);

  // 11d. Speed & Geofence Limits + PACT §25 Hardware Mandate/Proof Controls
  const mandateCard = createTextElement("div", "pg-card");
  const speedSliderRow = createTextElement("div", "pg-slider-row");
  const speedSliderLabel = createTextElement(
    "label",
    "pg-meta-row",
    `Speed Cap: ${teleopState.mandate.maxVxMps.toFixed(2)} m/s`,
  );
  speedSliderLabel.htmlFor = "pg-teleop-speed-slider";
  const speedSlider = document.createElement("input");
  speedSlider.id = "pg-teleop-speed-slider";
  speedSlider.type = "range";
  speedSlider.className = "pg-range";
  speedSlider.min = "0.05";
  speedSlider.max = "1.50";
  speedSlider.step = "0.05";
  speedSlider.value = teleopState.mandate.maxVxMps.toFixed(2);
  speedSliderRow.append(speedSliderLabel, speedSlider);

  const fenceSliderRow = createTextElement("div", "pg-slider-row");
  const fenceSliderLabel = createTextElement(
    "label",
    "pg-meta-row",
    `Geofence Radius: ${teleopState.mandate.geofenceRadiusM.toFixed(0)} m`,
  );
  fenceSliderLabel.htmlFor = "pg-teleop-geofence-slider";
  const fenceSlider = document.createElement("input");
  fenceSlider.id = "pg-teleop-geofence-slider";
  fenceSlider.type = "range";
  fenceSlider.className = "pg-range";
  fenceSlider.min = "2";
  fenceSlider.max = "100";
  fenceSlider.step = "1";
  fenceSlider.value = String(teleopState.mandate.geofenceRadiusM);
  fenceSliderRow.append(fenceSliderLabel, fenceSlider);

  const mandateIdInput = document.createElement("input");
  mandateIdInput.id = "pg-mandate-id";
  mandateIdInput.type = "text";
  mandateIdInput.className = "pg-input";
  mandateIdInput.placeholder = "PACT §25 Mandate ID (e.g. urn:pact:mandate:...)";
  mandateIdInput.setAttribute("aria-label", "PACT Section 25 mandate ID");

  const proofJsonInput = document.createElement("textarea");
  proofJsonInput.id = "pg-mandate-proof-json";
  proofJsonInput.className = "pg-textarea";
  proofJsonInput.placeholder = "Paste signed §17.6 external-irreversible authorization_proof JSON...";
  proofJsonInput.setAttribute("aria-label", "PACT Section 17.6 authorization proof JSON");

  const attestedLabel = createTextElement("label", "pg-checkbox-row");
  const attestedCheckbox = document.createElement("input");
  attestedCheckbox.id = "pg-mandate-attested";
  attestedCheckbox.type = "checkbox";
  const attestedText = createTextElement("span", undefined, "Human operator attested current speed & geofence limits");
  attestedLabel.append(attestedCheckbox, attestedText);

  const mandateActions = createTextElement("div", "pg-meta-row");
  const btnTryHw = createTextElement("button", "pg-btn pg-btn-compact", "Check PACT §25 Unlock");
  btnTryHw.id = "pg-btn-try-hw";
  btnTryHw.type = "button";
  const btnComputeJcs = createTextElement("button", "pg-btn pg-btn-compact", "JCS Hash");
  btnComputeJcs.id = "pg-btn-jcs-hash";
  btnComputeJcs.type = "button";
  mandateActions.append(btnTryHw, btnComputeJcs);

  const hwGateMsg = createTextElement(
    "div",
    "pg-meta-row",
    "PACT §25 Hardware Gate: locked (valid signed mandate proof required)",
  );
  hwGateMsg.id = "pg-hw-gate-msg";

  mandateCard.append(
    speedSliderRow,
    fenceSliderRow,
    mandateIdInput,
    proofJsonInput,
    attestedLabel,
    mandateActions,
    hwGateMsg,
  );

  // 11e. Loopback POV Camera Card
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

  // 11f. Loopback Bridge Connection Card
  const bridgeCard = createTextElement("div", "pg-card");
  const bridgeTokenInput = document.createElement("input");
  bridgeTokenInput.id = "pg-bridge-token";
  bridgeTokenInput.type = "password";
  bridgeTokenInput.className = "pg-input";
  bridgeTokenInput.placeholder = "Optional bridge --auth-token (memory only)";
  bridgeTokenInput.autocomplete = "off";
  bridgeTokenInput.setAttribute("aria-label", "Optional loopback bridge authentication token");
  const bridgeStatus = createTextElement("div", "pg-meta-row", "Bridge: ws://127.0.0.1:8765 (disconnected)");
  bridgeStatus.id = "pg-bridge-status";
  const btnBridgeToggle = createTextElement("button", "pg-btn pg-btn-compact", "Connect Loopback Bridge");
  btnBridgeToggle.id = "pg-btn-bridge-toggle";
  btnBridgeToggle.type = "button";
  bridgeCard.append(bridgeTokenInput, bridgeStatus, btnBridgeToggle);

  teleopBody.append(teleopStatusCard, estopCard, driveCard, mandateCard, povCard, bridgeCard);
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
    solarViewport,
    brandBar,
    modePill,
    topRight,
    bottomLeft,
    solarDock,
    dock4d,
    zoomBadge,
    mobileBar,
    mobileZoom,
    solarInspector,
    datePopover,
    axiomsDrawer,
    detailDrawer,
    teleopDrawer,
    modalBackdrop,
  );

  // --- Panel visibility coordinator (guarantees zero overlap across viewports) ---
  function syncSpaceWeatherUi(): void {
    const formatted = formatSpaceWeatherPill(solarWeather);
    solarWeatherLabel.textContent = formatted.compactText;
    btnSolarWeather.title = formatted.fullText;
    solarWeatherDot.className =
      formatted.severity === "storm"
        ? "pg-weather-dot pg-weather-dot-storm"
        : formatted.severity === "elevated"
          ? "pg-weather-dot pg-weather-dot-elevated"
          : "pg-weather-dot";
    btnMobileSolarWeather.textContent =
      solarWeather && typeof solarWeather.kpIndex === "number"
        ? `☀ Kp${solarWeather.kpIndex.toFixed(0)}`
        : "☀ Kp";
  }

  function syncBodyUi(): void {
    const isSystem = activeView === "system";
    const isEarth = !isSystem;
    document.body.dataset["body"] = isSystem ? "system" : "earth";
    solarViewport.hidden = !isSystem;

    brandTitle.textContent = isSystem ? "PACT System (4D)" : "PACT Globe · 4D";
    if (isSystem) {
      modeBadge.textContent = lastSolarModeBadgeText;
      modeBadge.className = lastSolarModeBadgeClass;
      searchInput.placeholder = "Search Sun, planets, moons, Voyager 1, JWST...";
      searchTitle.textContent = "Search PACT System (4D)";
      datePopTitle.textContent = "Solar System UTC Epoch (gd)";
      btnApplyDate.textContent = "Jump to UTC Date";
    } else {
      modeBadge.textContent = lastEarthModeBadgeText;
      modeBadge.className = lastEarthModeBadgeClass;
      searchInput.placeholder = "Search statutes, standards, axioms, jurisdictions...";
      searchTitle.textContent = "Search PACT Globe (4D)";
      datePopTitle.textContent = "NASA GIBS UTC Date (gd)";
      btnApplyDate.textContent = "Apply Satellite Date";
    }

    btnViewSystem.setAttribute("aria-pressed", String(isSystem));
    btnViewSystem.classList.toggle("pg-btn-active", isSystem);
    btnViewEarth.setAttribute("aria-pressed", String(isEarth));
    btnViewEarth.classList.toggle("pg-btn-active", isEarth);

    for (const ctrl of solarOnlyControls) {
      ctrl.hidden = !isSystem;
    }
    for (const ctrl of earthOnlyControls) {
      ctrl.hidden = !isEarth;
    }
    btnSolarWeather.hidden = !isSystem;
    btnTeleop.hidden = !isEarth;
    btnSolarOverview.hidden = !isSystem;
    btnAxioms.hidden = !isEarth;
    btnDateDesktop.hidden = false;

    btnMobileSolarPlay.hidden = !isSystem;
    btnMobileSolarWarp.hidden = !isSystem;
    btnMobileSolarWeather.hidden = !isSystem;
    btnMobileSolarBodies.hidden = !isSystem;
    btnMobileAxioms.hidden = !isEarth;
    btnMobileDate.hidden = !isEarth;
    btnMobileSearch.hidden = !isEarth;
    btnMobileTeleop.hidden = !isEarth;

    syncSpaceWeatherUi();
  }

  function syncPanels(): void {
    const isNarrow = window.innerWidth < 1120;
    const isSystem = activeView === "system";
    const isEarth = !isSystem;
    // REQ-PG-UX-001: 4D dock hides automatically whenever Teleop Cockpit opens (or in System mode)!
    dock4d.hidden = teleopOpen || !isEarth;
    solarDock.hidden = !isSystem;
    teleopDrawer.hidden = !teleopOpen || !isEarth;
    datePopover.hidden = !datePopoverOpen;
    axiomsDrawer.hidden = !axiomsOpen || !isEarth || (isNarrow && (teleopOpen || datePopoverOpen));
    detailDrawer.hidden = !detailOpen || !isEarth || (isNarrow && (teleopOpen || datePopoverOpen));
    solarInspector.hidden = !solarInspectorOpen || !isSystem || (isNarrow && datePopoverOpen);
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
    solarInspectorOpen = false;
  }

  // --- POV Camera polling state machine (REQ-PG-UX-003, REQ-PG-XSEC-003) ---
  function stopPovTimer(): void {
    if (povTimer !== null) {
      window.clearInterval(povTimer);
      povTimer = null;
    }
  }

  function stopDriveHeartbeat(): void {
    if (driveHeartbeatTimer !== null) {
      window.clearInterval(driveHeartbeatTimer);
      driveHeartbeatTimer = null;
    }
  }

  function clearReleasePendingTimer(): void {
    if (releasePendingTimer !== null) {
      window.clearTimeout(releasePendingTimer);
      releasePendingTimer = null;
    }
  }

  function clearActiveDriveInputs(): void {
    heldDriveKeys.clear();
    dpadInput = { forward: 0, strafe: 0, yaw: 0 };
  }

  function countActiveTimers(): number {
    return (povTimer !== null ? 1 : 0) + (driveHeartbeatTimer !== null ? 1 : 0) + (releasePendingTimer !== null ? 1 : 0);
  }

  function stopAllClientTimers(): void {
    stopPovTimer();
    stopDriveHeartbeat();
    clearReleasePendingTimer();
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

  // --- Teleop UI & 20 Hz Drive Loop ---
  function sendWireFrame(frame: unknown): boolean {
    if (!teleopWs || closingSockets.has(teleopWs) || teleopWs.readyState !== WebSocket.OPEN) {
      return false;
    }
    try {
      teleopWs.send(JSON.stringify(frame));
      return true;
    } catch {
      return false;
    }
  }

  function readCurrentDriveInput(): TeleopDriveInput {
    let forward: -1 | 0 | 1 = dpadInput.forward;
    let strafe: -1 | 0 | 1 = dpadInput.strafe;
    let yaw: -1 | 0 | 1 = dpadInput.yaw;
    if (heldDriveKeys.has("KeyW") || heldDriveKeys.has("ArrowUp")) {
      forward = 1;
    } else if (heldDriveKeys.has("KeyS") || heldDriveKeys.has("ArrowDown")) {
      forward = -1;
    }
    if (heldDriveKeys.has("KeyA") || heldDriveKeys.has("ArrowLeft")) {
      yaw = 1;
    } else if (heldDriveKeys.has("KeyD") || heldDriveKeys.has("ArrowRight")) {
      yaw = -1;
    }
    if (heldDriveKeys.has("KeyQ")) {
      strafe = 1;
    } else if (heldDriveKeys.has("KeyE")) {
      strafe = -1;
    }
    return { forward, strafe, yaw, posture: selectedPosture };
  }

  function syncTeleopUi(): void {
    const canRelease = canReleaseTeleopEstop(teleopState);
    const modeLocked = isModeSelectorDisabled(teleopState);
    const driveEnabled = canSendDriveHeartbeat(teleopState);

    btnReleaseEstop.disabled = !canRelease;
    embodimentSelect.disabled = modeLocked;
    btnTryHw.disabled = modeLocked;
    bridgeTokenInput.disabled = modeLocked;

    for (const btn of [btnDriveFwd, btnDriveRev, btnDriveLeft, btnDriveRight, btnDriveStop]) {
      btn.disabled = !driveEnabled;
    }

    if (teleopState.estop) {
      if (teleopState.connState !== "connected") {
        estopStatus.textContent = "E-Stop: ENGAGED (connect loopback bridge & await teleop.state)";
      } else if (!teleopState.receivedFirstTelemetry) {
        estopStatus.textContent = "E-Stop: ENGAGED (awaiting initial bridge teleop.state)";
      } else if (teleopState.releasePendingAtMs > 0) {
        estopStatus.textContent = "E-Stop: ENGAGED (release requested — awaiting bridge confirmation)";
      } else {
        estopStatus.textContent = `E-Stop: ENGAGED (${teleopState.lastReason})`;
      }
      teleopModeBadge.className = "pg-badge pg-badge-estop";
    } else {
      estopStatus.textContent = `E-Stop: CLEAR (${teleopState.deadmanMs} ms deadman armed)`;
      teleopModeBadge.className =
        teleopState.mode === "hardware" ? "pg-badge pg-badge-degraded" : "pg-badge pg-badge-reference";
    }

    teleopModeBadge.textContent = teleopState.mode === "hardware" ? "HARDWARE" : "SANDBOX";
    telemetryReadout.textContent = `Robot: ${teleopState.robotId} · Pos: ${teleopState.lat.toFixed(4)}, ${teleopState.lon.toFixed(4)} · Vel: ${teleopState.vx.toFixed(2)} m/s`;
    attestedCheckbox.checked = teleopState.mandate.humanAttested;

    if (driveEnabled && driveHeartbeatTimer === null) {
      startDriveHeartbeat();
    } else if (!driveEnabled && driveHeartbeatTimer !== null) {
      stopDriveHeartbeat();
    }
  }

  function startDriveHeartbeat(): void {
    stopDriveHeartbeat();
    if (!canSendDriveHeartbeat(teleopState)) {
      return;
    }
    const tickDrive = (): void => {
      if (!canSendDriveHeartbeat(teleopState) || document.hidden) {
        stopDriveHeartbeat();
        return;
      }
      const step = buildTeleopDriveStep(teleopState, readCurrentDriveInput(), Date.now());
      teleopState = step.state;
      if (step.estopRequired) {
        triggerEstop("hardware_mandate_expired");
        return;
      }
      if (step.frame) {
        sendWireFrame(step.frame);
      }
      telemetryReadout.textContent = `Robot: ${teleopState.robotId} · Pos: ${teleopState.lat.toFixed(4)}, ${teleopState.lon.toFixed(4)} · Vel: ${teleopState.vx.toFixed(2)} m/s`;
    };
    driveHeartbeatTimer = window.setInterval(tickDrive, TELEOP_DRIVE_INTERVAL_MS);
  }

  function triggerEstop(reason = "pilot_estop"): void {
    clearActiveDriveInputs();
    stopDriveHeartbeat();
    clearReleasePendingTimer();
    const action = buildTeleopEstopAction(teleopState, Date.now(), reason);
    teleopState = action.state;
    sendWireFrame(action.frame);
    syncTeleopUi();
  }

  function disconnectBridge(topBarCloseRequested = false): void {
    clearActiveDriveInputs();
    stopPovTimer();
    stopDriveHeartbeat();
    clearReleasePendingTimer();
    applyPovState(stepPovCameraPollState(povState, { type: "urlChanged", cameraUrl: null }));
    const transition = applyTeleopDisconnectOrClose(teleopState, {
      topBarCloseRequested,
      reason: topBarCloseRequested ? "cockpit_closed" : "disconnected",
    });
    teleopState = transition.state;
    if (teleopWs && !closingSockets.has(teleopWs)) {
      // REQ-PG-TELEOP-007: preserve wsRef intact across ws.close() while ignoring late frames until onclose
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
    bridgeStatus.textContent = "Bridge: ws://127.0.0.1:8765 (disconnected)";
    btnBridgeToggle.textContent = "Connect Loopback Bridge";
    syncTeleopUi();
  }

  // --- Lazy MapLibre GL Initialization (Earth 4D mode only; zero external tile traffic in Solar System mode) ---
  function abortEarthTelemetryFetches(): void {
    for (const key of ["flights", "energy", "earth", "orbits"] as const) {
      layerAbort[key]?.abort();
      layerAbort[key] = null;
      layerSeq[key] += 1;
    }
  }

  function applyVisibleTelemetryLayers(): void {
    const activeMap = map;
    if (!activeMap || activeView !== "earth") {
      return;
    }
    if (activeMap.getLayer("pact-live-flights-layer")) {
      activeMap.setLayoutProperty("pact-live-flights-layer", "visibility", activeLayers.has("flights") ? "visible" : "none");
      if (cachedFlightsGeoJson) {
        activeMap.getSource(FLIGHTS_SOURCE_ID)?.setData(cachedFlightsGeoJson);
      }
    }
    if (activeMap.getLayer("pact-live-earth-layer")) {
      activeMap.setLayoutProperty("pact-live-earth-layer", "visibility", activeLayers.has("earth") ? "visible" : "none");
      if (cachedEarthGeoJson) {
        activeMap.getSource(EARTH_SOURCE_ID)?.setData(cachedEarthGeoJson);
      }
    }
    for (const lid of ["pact-ref-satellites-track", "pact-ref-satellites-pos"]) {
      if (activeMap.getLayer(lid)) {
        activeMap.setLayoutProperty(lid, "visibility", activeLayers.has("orbits") ? "visible" : "none");
      }
    }
    if (cachedSatellitesGeoJson) {
      activeMap.getSource(SATELLITES_SOURCE_ID)?.setData(cachedSatellitesGeoJson);
    }
  }

  function hydrateMapLayers(): void {
    const activeMap = map;
    if (!activeMap) {
      return;
    }
    mapLoaded = true;
    setMapProjectionSafe(activeMap, projectionMode);
    activeCustomLayerCount = installPactDataLayers(
      activeMap,
      basemapMode === "satellite",
      utcImageryDate,
      webgl2LayerHandle.layer,
      true,
    );
    applyVisibleTelemetryLayers();
    const activeGraph = getActiveGraphData();
    if (activeGraph) {
      renderGraphOnMap(activeGraph);
    }
    updateZoomBadges();
  }

  function loadStyleWithHydration(styleSpec: string | Record<string, unknown>, onReady?: () => void): void {
    const activeMap = map;
    if (!activeMap) {
      return;
    }
    const mySeq = ++styleChangeSeq;
    mapLoaded = false;
    activeMap.once("style.load", () => {
      if (mySeq !== styleChangeSeq) {
        return;
      }
      hydrateMapLayers();
      onReady?.();
    });
    activeMap.setStyle(styleSpec, { diff: false });
  }

  function ensureEarthMapInitialized(): MapLibreMapInstance | null {
    if (map) {
      return map;
    }
    const maplibregl = window.maplibregl;
    if (!maplibregl) {
      return null;
    }
    maplibregl.setWorkerUrl("/maplibre-gl-worker.js");
    const created = new maplibregl.Map({
      container,
      style: vectorBaseStyle === "light" ? OPENFREEMAP_LIGHT_STYLE : OPENFREEMAP_DARK_STYLE,
      center: [135, -24],
      zoom: 2.1,
      pitch: 22,
      bearing: 0,
      attributionControl: { compact: true },
    });
    map = created;

    const mapCanvas = created.getCanvas();
    mapCanvas.addEventListener("webglcontextlost", (ev) => {
      ev.preventDefault();
      mapLoaded = false;
      performWebGlContextLossTeardown(
        created,
        PACT_WEBGL2_LAYER_ID,
        activeCustomLayerCount,
        countActiveTimers(),
        stopAllClientTimers,
      );
      activeCustomLayerCount = 0;
    });
    mapCanvas.addEventListener("webglcontextrestored", () => {
      hydrateMapLayers();
      renderPovState();
      syncTeleopUi();
    });

    created.on("load", () => {
      hydrateMapLayers();
      void fetchAndRenderGraph();
      if (activeView === "earth") {
        for (const layerKey of initialToggleLayers) {
          void setTelemetryLayerState(layerKey, true, false);
        }
      }
    });

    created.on("zoom", updateZoomBadges);
    created.on("zoomend", () => {
      const activeGraph = getActiveGraphData();
      if (!activeGraph || !mapLoaded) {
        return;
      }
      const nextZoom = created.getZoom();
      if (Math.abs(nextZoom - lastLayoutZoom) >= 0.4) {
        renderGraphOnMap(activeGraph);
      }
    });

    created.on("mouseenter", "pact-4d-nodes-core", () => {
      mapCanvas.style.cursor = "pointer";
    });
    created.on("mouseleave", "pact-4d-nodes-core", () => {
      mapCanvas.style.cursor = "";
    });

    created.on("click", "pact-4d-nodes-core", (ev) => {
      const activeGraph = getActiveGraphData();
      const id = pickForegroundEpistemicFeatureId(ev.features);
      if (!id || !activeGraph) {
        return;
      }
      if (id.startsWith("cluster:")) {
        const coords = ev.features?.[0]?.geometry?.coordinates;
        if (Array.isArray(coords) && typeof coords[0] === "number" && typeof coords[1] === "number") {
          created.flyTo({ center: [coords[0], coords[1]], zoom: Math.max(7, created.getZoom() + 2), duration: 500 });
        }
        return;
      }
      const found = activeGraph.snapshot.groundNodes.find((n) => n.id === id);
      if (found) {
        const meta = Object.hasOwn(activeGraph.metadata, id) ? activeGraph.metadata[id] : undefined;
        showEntityDetail(found, meta);
      }
    });

    return created;
  }

  function updateZoomBadges(): void {
    if (activeView === "system") {
      const zoomVal = solarController ? solarController.getCameraZoom() : 1.0;
      const scaleTag = solarController && solarController.getScaleMode() === "true-au" ? "AU" : "ORR";
      const zFmt = `${zoomVal.toFixed(1)}×`;
      zoomText.textContent = zFmt;
      projText.textContent = scaleTag;
      mobileZoom.textContent = zFmt;
      return;
    }
    const z = map ? map.getZoom().toFixed(1) : "2.1";
    zoomText.textContent = `z${z}`;
    projText.textContent = projectionMode === "globe" ? "3D" : "2D";
    mobileZoom.textContent = `z${z}`;
  }

  function renderGraphOnMap(data: GlobeGraphApiResponse): void {
    const activeMap = map;
    if (!activeMap) {
      return;
    }
    const zoom = activeMap.getZoom();
    lastLayoutZoom = zoom;
    const nodesSrc = activeMap.getSource(EPISTEMIC_NODES_SOURCE_ID);
    const edgesSrc = activeMap.getSource(EPISTEMIC_EDGES_SOURCE_ID);
    if (nodesSrc) {
      nodesSrc.setData(buildEpistemicNodesGeoJson(data.snapshot.groundNodes, data.metadata, zoom));
    }
    if (edgesSrc) {
      edgesSrc.setData(buildEpistemicEdgesGeoJson(data.snapshot.groundNodes, data.edges, zoom));
    }
    webgl2LayerHandle.setNodes(data.snapshot.groundNodes, zoom);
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
      earthGraphData = data;
      if (mapLoaded && activeView === "earth") {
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
    const activeMap = map;
    if (activeView !== "earth" || !activeMap) {
      return;
    }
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
      if (activeMap.getLayer("pact-live-flights-layer")) {
        activeMap.setLayoutProperty("pact-live-flights-layer", "visibility", turningOn ? "visible" : "none");
      }
      if (!turningOn) {
        return;
      }
      const ac = new AbortController();
      layerAbort.flights = ac;
      const c = activeMap.getCenter();
      try {
        const res = await fetch(`/api/globe/flights?lat=${c.lat.toFixed(2)}&lon=${c.lng.toFixed(2)}&dist=250`, {
          signal: ac.signal,
        });
        if (
          !res.ok ||
          ac.signal.aborted ||
          mySeq !== layerSeq.flights ||
          !activeLayers.has("flights") ||
          activeView !== "earth"
        ) {
          return;
        }
        const payload = (await res.json()) as TelemetryResponse;
        if (
          ac.signal.aborted ||
          mySeq !== layerSeq.flights ||
          !activeLayers.has("flights") ||
          activeView !== "earth"
        ) {
          return;
        }
        const safeMode = Object.hasOwn(MODE_BADGE_CLASS_MAP, payload.mode) ? payload.mode : "reference";
        lastEarthModeBadgeText = safeMode.toUpperCase();
        lastEarthModeBadgeClass = MODE_BADGE_CLASS_MAP[safeMode] ?? "pg-badge pg-badge-reference";
        modeBadge.textContent = lastEarthModeBadgeText;
        modeBadge.className = lastEarthModeBadgeClass;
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
        cachedFlightsGeoJson = { type: "FeatureCollection", features };
        activeMap.getSource(FLIGHTS_SOURCE_ID)?.setData(cachedFlightsGeoJson);
      } catch {
        // Offline or aborted.
      }
      return;
    }

    if (layerKey === "earth") {
      if (activeMap.getLayer("pact-live-earth-layer")) {
        activeMap.setLayoutProperty("pact-live-earth-layer", "visibility", turningOn ? "visible" : "none");
      }
      if (!turningOn) {
        return;
      }
      const ac = new AbortController();
      layerAbort.earth = ac;
      try {
        const res = await fetch("/api/globe/earth-events", { signal: ac.signal });
        if (
          !res.ok ||
          ac.signal.aborted ||
          mySeq !== layerSeq.earth ||
          !activeLayers.has("earth") ||
          activeView !== "earth"
        ) {
          return;
        }
        const payload = (await res.json()) as TelemetryResponse;
        if (
          ac.signal.aborted ||
          mySeq !== layerSeq.earth ||
          !activeLayers.has("earth") ||
          activeView !== "earth"
        ) {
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
        cachedEarthGeoJson = { type: "FeatureCollection", features };
        activeMap.getSource(EARTH_SOURCE_ID)?.setData(cachedEarthGeoJson);
      } catch {
        // Offline or aborted.
      }
      return;
    }

    if (layerKey === "orbits") {
      for (const lid of ["pact-ref-satellites-track", "pact-ref-satellites-pos"]) {
        if (activeMap.getLayer(lid)) {
          activeMap.setLayoutProperty(lid, "visibility", turningOn ? "visible" : "none");
        }
      }
      if (!turningOn) {
        return;
      }
      const ac = new AbortController();
      layerAbort.orbits = ac;
      try {
        const res = await fetch("/api/globe/satellites", { signal: ac.signal });
        if (
          !res.ok ||
          ac.signal.aborted ||
          mySeq !== layerSeq.orbits ||
          !activeLayers.has("orbits") ||
          activeView !== "earth"
        ) {
          return;
        }
        const payload = (await res.json()) as TelemetryResponse;
        if (
          ac.signal.aborted ||
          mySeq !== layerSeq.orbits ||
          !activeLayers.has("orbits") ||
          activeView !== "earth"
        ) {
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
        cachedSatellitesGeoJson = { type: "FeatureCollection", features };
        activeMap.getSource(SATELLITES_SOURCE_ID)?.setData(cachedSatellitesGeoJson);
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
      if (
        !res.ok ||
        ac.signal.aborted ||
        mySeq !== layerSeq.energy ||
        !activeLayers.has("energy") ||
        activeView !== "earth"
      ) {
        return;
      }
      const payload = (await res.json()) as TelemetryResponse;
      if (
        ac.signal.aborted ||
        mySeq !== layerSeq.energy ||
        !activeLayers.has("energy") ||
        activeView !== "earth"
      ) {
        return;
      }
      showEnergyPanel(payload);
    } catch {
      // Offline or aborted.
    }
  }

  function syncBasemapButtons(): void {
    const modes: readonly [BasemapMode, HTMLButtonElement][] = [
      ["dark", btnBasemapDark],
      ["light", btnBasemapLight],
      ["satellite", btnBasemapSatellite],
    ];
    for (const [m, btn] of modes) {
      const active = basemapMode === m;
      btn.setAttribute("aria-pressed", String(active));
      btn.classList.toggle("pg-btn-active", active);
    }
    document.body.dataset["basemap"] = basemapMode;
  }

  function applyBasemapMode(nextMode: BasemapMode, forceSatelliteRefresh = false): void {
    const activeMap = map;
    if (activeView !== "earth" || !activeMap) {
      return;
    }
    const prevMode = basemapMode;
    basemapMode = nextMode;
    syncBasemapButtons();

    if (nextMode === "dark" || nextMode === "light") {
      if (vectorBaseStyle !== nextMode) {
        vectorBaseStyle = nextMode;
        loadStyleWithHydration(nextMode === "light" ? OPENFREEMAP_LIGHT_STYLE : OPENFREEMAP_DARK_STYLE);
        return;
      }
      if (mapLoaded && activeMap.getLayer(GIBS_LAYER_ID)) {
        activeMap.setLayoutProperty(GIBS_LAYER_ID, "visibility", "none");
      }
      return;
    }

    // satellite mode
    if (!mapLoaded) {
      return;
    }
    if (forceSatelliteRefresh || prevMode !== "satellite" || !activeMap.getLayer(GIBS_LAYER_ID)) {
      if (activeMap.getLayer(GIBS_LAYER_ID)) {
        activeMap.removeLayer(GIBS_LAYER_ID);
      }
      if (activeMap.getSource(GIBS_SOURCE_ID)) {
        activeMap.removeSource(GIBS_SOURCE_ID);
      }
      activeMap.addSource(GIBS_SOURCE_ID, {
        type: "raster",
        tiles: [buildGibsTileUrl(utcImageryDate)],
        tileSize: 256,
        maxzoom: 9,
        attribution: "NASA GIBS VIIRS",
      });
      activeMap.addLayer(
        {
          id: GIBS_LAYER_ID,
          type: "raster",
          source: GIBS_SOURCE_ID,
          layout: { visibility: "visible" },
          paint: { "raster-opacity": 0.88 },
        },
        activeMap.getLayer("pact-4d-edges-solid") ? "pact-4d-edges-solid" : undefined,
      );
    } else {
      activeMap.setLayoutProperty(GIBS_LAYER_ID, "visibility", "visible");
    }
  }

  // --- Unified 3D Solar System Controller, Body Inspector & Live NOAA SWPC Weather ---
  let inspectorRenderedBodyId: string | null = null;
  let inspectorHelioValue: HTMLElement | null = null;
  let inspectorEarthDistValue: HTMLElement | null = null;
  let inspectorLightTimeValue: HTMLElement | null = null;
  let inspectorVelocityValue: HTMLElement | null = null;
  let inspectorCoordsLine: HTMLElement | null = null;

  function renderSolarSpaceWeatherInspector(): void {
    solarInspectorMode = "weather";
    inspectorRenderedBodyId = null;
    solarInspectorSwatch.style.background = "#fbbf24";
    solarInspectorTitle.textContent = "NOAA SWPC Space Weather";
    solarInspectorBody.replaceChildren();

    const w = solarWeather;
    const statusCard = createTextElement("div", "pg-card");
    const badgeRow = createTextElement("div", "pg-meta-row");
    const mode = w?.mode ?? "reference";
    badgeRow.append(
      createTextElement("span", MODE_BADGE_CLASS_MAP[mode] ?? "pg-badge pg-badge-reference", mode.toUpperCase()),
      createTextElement("span", "pg-badge pg-badge-system", w?.stormScale ?? "G0"),
      createTextElement("span", "pg-badge", w?.rScale ?? "R0"),
    );
    statusCard.append(
      badgeRow,
      createTextElement("div", "pg-meta-row", `Source: ${w?.source ?? "NOAA SWPC /api/globe/solar"}`),
    );

    const grid = createTextElement("div", "pg-telemetry-grid");
    const cells: readonly [string, string][] = [
      ["Planetary Kp", w && w.kpIndex !== null ? w.kpIndex.toFixed(1) : "n/a"],
      ["Solar Wind", w && w.solarWindKms !== null ? `${Math.round(w.solarWindKms)} km/s` : "n/a"],
      ["GOES X-Ray", w?.xrayClass ?? "n/a"],
      ["Proton Density", w && w.protonDensity !== null ? `${w.protonDensity.toFixed(1)} p/cm³` : "n/a"],
    ];
    for (const [label, val] of cells) {
      const cell = createTextElement("div", "pg-telemetry-cell");
      cell.append(
        createTextElement("span", "pg-telemetry-label", label),
        createTextElement("span", "pg-telemetry-value", val),
      );
      grid.append(cell);
    }

    const pactNote = createTextElement("div", "pg-card");
    pactNote.append(
      createTextElement("strong", undefined, "PACT §25 Solar-Weather Mandate Impact"),
      createTextElement(
        "div",
        "pg-meta-row",
        "High Kp (>= 5) or M/X-class X-ray flares degrade GNSS and deep-space RF links, elevating cislunar and orbital agents to autonomous PACT local-mandate fallbacks.",
      ),
    );

    solarInspectorBody.append(statusCard, grid, pactNote);
    solarInspectorOpen = true;
    datePopoverOpen = false;
    syncPanels();
  }

  function renderSolarBodyInspector(body: SolarBodyState, meta: SolarBodyMetadata | null, openPanel: boolean): void {
    solarInspectorMode = "body";
    activeSolarBodyId = body.id;
    solarJumpSelect.value = body.id;

    // Fast live-telemetry value update without rebuilding DOM if already showing this body
    if (inspectorRenderedBodyId === body.id && inspectorHelioValue && inspectorEarthDistValue && inspectorLightTimeValue && inspectorVelocityValue && inspectorCoordsLine) {
      inspectorHelioValue.textContent = formatHeliocentricAu(body.heliocentricAu);
      inspectorEarthDistValue.textContent = formatEarthDistance(body.earthDistanceAu, body.earthDistanceKm);
      inspectorLightTimeValue.textContent = `${formatLightTimeSeconds(body.oneWayLightSeconds)} (2c ${formatLightTimeSeconds(body.oneWayLightSeconds * 2)})`;
      inspectorVelocityValue.textContent = `${body.orbitalSpeedKms.toFixed(2)} km/s`;
      const parentSuffix =
        body.parentId && body.parentId !== "sun" && body.parentDistanceKm !== null
          ? ` · ${Math.round(body.parentDistanceKm).toLocaleString("en-US")} km from ${body.parentId}`
          : "";
      inspectorCoordsLine.textContent = `J2000 (${body.xAu.toFixed(3)}, ${body.yAu.toFixed(3)}, ${body.zAu.toFixed(3)}) AU${parentSuffix}`;
      if (openPanel && !solarInspectorOpen) {
        solarInspectorOpen = true;
        datePopoverOpen = false;
        syncPanels();
      }
      return;
    }

    inspectorRenderedBodyId = body.id;
    solarInspectorSwatch.style.background = meta?.color ?? "#38bdf8";
    solarInspectorTitle.textContent = body.name;
    solarInspectorBody.replaceChildren();

    const headerCard = createTextElement("div", "pg-card");
    const badgeRow = createTextElement("div", "pg-meta-row");
    badgeRow.append(createTextElement("span", "pg-badge pg-badge-system", body.kind.toUpperCase()));
    const parentId = resolveVisualParentId(body);
    if (parentId) {
      const parentMeta = getSolarBodyMetadata(parentId);
      badgeRow.append(createTextElement("span", "pg-badge", `Orbits ${parentMeta?.name ?? parentId}`));
    }
    if (meta && meta.orbitalPeriodDays > 0) {
      const periodText =
        meta.orbitalPeriodDays >= 365
          ? `${(meta.orbitalPeriodDays / 365.25).toFixed(2)} yr orbit`
          : `${meta.orbitalPeriodDays.toFixed(1)} d orbit`;
      badgeRow.append(createTextElement("span", "pg-badge", periodText));
    }
    headerCard.append(badgeRow);
    if (meta?.summary) {
      headerCard.append(createTextElement("div", "pg-meta-row", meta.summary));
    }

    // 4-cell live telemetry grid
    const grid = createTextElement("div", "pg-telemetry-grid");
    const makeCell = (label: string, initialValue: string): HTMLElement => {
      const cell = createTextElement("div", "pg-telemetry-cell");
      const lbl = createTextElement("span", "pg-telemetry-label", label);
      const val = createTextElement("span", "pg-telemetry-value", initialValue);
      cell.append(lbl, val);
      grid.append(cell);
      return val;
    };
    inspectorHelioValue = makeCell("Heliocentric", formatHeliocentricAu(body.heliocentricAu));
    inspectorEarthDistValue = makeCell("Earth Distance", formatEarthDistance(body.earthDistanceAu, body.earthDistanceKm));
    inspectorLightTimeValue = makeCell(
      "One-Way Light-Time",
      `${formatLightTimeSeconds(body.oneWayLightSeconds)} (2c ${formatLightTimeSeconds(body.oneWayLightSeconds * 2)})`,
    );
    inspectorVelocityValue = makeCell("Orbital Velocity", `${body.orbitalSpeedKms.toFixed(2)} km/s`);

    const parentSuffix =
      body.parentId && body.parentId !== "sun" && body.parentDistanceKm !== null
        ? ` · ${Math.round(body.parentDistanceKm).toLocaleString("en-US")} km from ${body.parentId}`
        : "";
    inspectorCoordsLine = createTextElement(
      "div",
      "pg-meta-row",
      `J2000 (${body.xAu.toFixed(3)}, ${body.yAu.toFixed(3)}, ${body.zAu.toFixed(3)}) AU${parentSuffix}`,
    );
    headerCard.append(inspectorCoordsLine);

    // PACT §25 Autonomy Latency Tier card
    const tierInfo = describePactAutonomyTier(body.pactAutonomyTier);
    const tierCard = createTextElement("div", "pg-card");
    const tierHead = createTextElement("div", "pg-meta-row");
    tierHead.append(
      createTextElement("span", tierInfo.badgeClass, tierInfo.badgeText),
      createTextElement("strong", undefined, tierInfo.headline),
    );
    tierCard.append(tierHead, createTextElement("div", "pg-meta-row", tierInfo.explanation));

    solarInspectorBody.append(headerCard, grid, tierCard);

    // Earth 4D Surface drill-down CTA (per #48: Earth hasSurfaceGlobe === true)
    if (body.hasSurfaceGlobe && body.id === "earth") {
      const btnEnterEarth = createTextElement("button", "pg-btn pg-btn-primary", "Enter Earth 4D Surface ->");
      btnEnterEarth.id = "pg-enter-earth-btn";
      btnEnterEarth.type = "button";
      btnEnterEarth.addEventListener("click", () => {
        switchViewMode("earth", true);
      });
      solarInspectorBody.append(btnEnterEarth);
    }

    // Child moons / spacecraft orbiting this body OR parent link
    const children = SOLAR_SYSTEM_BODIES.filter((m) => resolveVisualParentId(m) === body.id);
    if (children.length > 0 || parentId) {
      const navCard = createTextElement("div", "pg-card");
      navCard.append(
        createTextElement(
          "span",
          "pg-telemetry-label",
          children.length > 0 ? `Live Orbiting Satellites (${children.length})` : "Parent System",
        ),
      );
      const chipRow = createTextElement("div", "pg-chip-row");
      if (parentId) {
        const parentMeta = getSolarBodyMetadata(parentId);
        const btnParent = createTextElement("button", "pg-btn pg-btn-compact", `<- ${parentMeta?.name ?? parentId}`);
        btnParent.type = "button";
        btnParent.addEventListener("click", () => {
          solarController?.focusBody(parentId);
        });
        chipRow.append(btnParent);
      }
      for (const child of children) {
        const btnChild = createTextElement("button", "pg-btn pg-btn-compact", child.name);
        btnChild.type = "button";
        btnChild.addEventListener("click", () => {
          solarController?.focusBody(child.id);
        });
        chipRow.append(btnChild);
      }
      navCard.append(chipRow);
      solarInspectorBody.append(navCard);
    }

    if (openPanel) {
      solarInspectorOpen = true;
      datePopoverOpen = false;
      syncPanels();
    }
  }

  let solarController: SolarSystemController | null = null;
  solarController = createSolarSystemRenderer(solarViewport, {
    onSelectBody: (body, meta) => {
      renderSolarBodyInspector(body, meta, true);
      syncUrlHash();
    },
    onEnterEarthSurface: () => {
      switchViewMode("earth", true);
    },
    onTelemetryTick: (simDate, _snapshot, selectedBody, cameraZoom, scaleMode) => {
      solarClockText.textContent = formatUtcClockTimestamp(simDate);
      if (activeView === "system") {
        const zFmt = `${cameraZoom.toFixed(1)}×`;
        zoomText.textContent = zFmt;
        projText.textContent = scaleMode === "true-au" ? "AU" : "ORR";
        mobileZoom.textContent = zFmt;
        if (selectedBody && solarInspectorOpen && solarInspectorMode === "body") {
          renderSolarBodyInspector(selectedBody, getSolarBodyMetadata(selectedBody.id), false);
        }
      }
    },
  });

  async function fetchLiveSolarWeather(): Promise<void> {
    solarAbort?.abort();
    const ac = new AbortController();
    solarAbort = ac;
    try {
      const res = await fetch("/api/globe/solar", { signal: ac.signal });
      if (!res.ok || ac.signal.aborted) {
        return;
      }
      const payload = (await res.json()) as SolarApiEnvelopeLike;
      if (ac.signal.aborted) {
        return;
      }
      const weather = extractSpaceWeatherFromSolarEnvelope(payload);
      solarWeather = weather;
      solarController?.setSpaceWeather(weather);
      const safeMode = Object.hasOwn(MODE_BADGE_CLASS_MAP, payload.mode) ? payload.mode : "reference";
      lastSolarModeBadgeText = safeMode === "live" ? "LIVE 4D" : safeMode.toUpperCase();
      lastSolarModeBadgeClass =
        safeMode === "live" ? "pg-badge pg-badge-live" : (MODE_BADGE_CLASS_MAP[safeMode] ?? "pg-badge pg-badge-system");
      if (activeView === "system") {
        modeBadge.textContent = lastSolarModeBadgeText;
        modeBadge.className = lastSolarModeBadgeClass;
      }
      syncSpaceWeatherUi();
      if (solarInspectorOpen && solarInspectorMode === "weather") {
        renderSolarSpaceWeatherInspector();
      }
    } catch {
      // Offline or aborted — J2000 client ephemeris continues running seamlessly.
    }
  }

  function switchViewMode(nextView: GlobeViewMode, persistHash = true): void {
    if (nextView === activeView) {
      return;
    }
    abortEarthTelemetryFetches();
    detailOpen = false;
    detailMode = "none";
    datePopoverOpen = false;
    axiomsOpen = false;
    if (nextView === "system" && teleopOpen) {
      setTeleopOpenState(false);
    }

    activeView = nextView;
    syncBodyUi();
    syncPanels();
    if (persistHash) {
      syncUrlHash();
    }

    if (nextView === "system") {
      solarController?.start();
      updateZoomBadges();
      void fetchLiveSolarWeather();
      return;
    }

    // Switching to Earth 4D: immediately pause 3D Solar System RAF for zero background CPU burn
    solarController?.pause();
    solarInspectorOpen = false;
    syncPanels();

    const activeMap = ensureEarthMapInitialized();
    if (activeMap) {
      activeMap.resize();
      if (mapLoaded) {
        updateZoomBadges();
      }
      if (!earthGraphData) {
        void fetchAndRenderGraph();
      }
      for (const layerKey of [...activeLayers]) {
        if (
          (layerKey === "flights" && !cachedFlightsGeoJson) ||
          (layerKey === "earth" && !cachedEarthGeoJson) ||
          (layerKey === "orbits" && !cachedSatellitesGeoJson)
        ) {
          void setTelemetryLayerState(layerKey, true, false);
        }
      }
    }
  }

  // --- Search Modal Rendering & Focus Trap (REQ-PG-UX-002) ---
  function renderSearchResults(query: string): void {
    searchResults.replaceChildren();
    const q = query.trim().toLowerCase();

    if (activeView === "system") {
      const snapshot = solarController?.getLatestSnapshot() ?? [];
      const matches = snapshot.filter((body) => {
        const meta = getSolarBodyMetadata(body.id);
        if (!q) {
          return true;
        }
        return (
          body.id.toLowerCase().includes(q) ||
          body.name.toLowerCase().includes(q) ||
          body.kind.toLowerCase().includes(q) ||
          (body.parentId?.toLowerCase().includes(q) ?? false) ||
          (meta?.summary.toLowerCase().includes(q) ?? false)
        );
      });
      for (const body of matches.slice(0, 14)) {
        const btn = createTextElement("button", "pg-card-btn");
        btn.type = "button";
        btn.append(
          createTextElement("strong", undefined, body.name),
          createTextElement(
            "span",
            "pg-meta-row",
            `${body.kind.toUpperCase()} · ${formatEarthDistance(body.earthDistanceAu, body.earthDistanceKm)} · c ${formatLightTimeSeconds(body.oneWayLightSeconds)}`,
          ),
        );
        btn.addEventListener("click", () => {
          searchOpen = false;
          syncPanels();
          solarController?.focusBody(body.id);
        });
        searchResults.append(btn);
      }
      if (matches.length === 0) {
        searchResults.append(createTextElement("div", "pg-meta-row", "No matching Solar System bodies."));
      }
      return;
    }

    const activeGraph = getActiveGraphData();
    if (!activeGraph) {
      searchResults.append(createTextElement("div", "pg-meta-row", "Loading 4D graph..."));
      return;
    }
    const allNodes = [...activeGraph.snapshot.groundNodes, ...activeGraph.snapshot.universalAxioms];
    const matches = allNodes.filter((n) => {
      const meta = Object.hasOwn(activeGraph.metadata, n.id) ? activeGraph.metadata[n.id] : undefined;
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
      const meta = Object.hasOwn(activeGraph.metadata, node.id) ? activeGraph.metadata[node.id] : undefined;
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
          map &&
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
  btnViewSystem.addEventListener("click", () => switchViewMode("system", true));
  btnViewEarth.addEventListener("click", () => switchViewMode("earth", true));

  let activeWarpIndex = 0;
  function applySolarWarpPreset(index: number): void {
    const safeIdx = ((index % SOLAR_TIME_WARP_PRESETS.length) + SOLAR_TIME_WARP_PRESETS.length) % SOLAR_TIME_WARP_PRESETS.length;
    activeWarpIndex = safeIdx;
    const preset = SOLAR_TIME_WARP_PRESETS[safeIdx]!;
    solarController?.setTimeWarpMultiplier(preset.multiplier);
    btnMobileSolarWarp.textContent = preset.shortLabel;
    for (const [id, wb] of warpButtons.entries()) {
      const active = id === preset.id;
      wb.setAttribute("aria-pressed", String(active));
      wb.classList.toggle("pg-btn-active", active);
    }
  }

  function syncSolarPlayButtons(): void {
    const isPlaying = solarController?.isPlaying() ?? true;
    const glyph = isPlaying ? "⏸" : "▶";
    btnSolarPlay.textContent = glyph;
    btnSolarPlay.setAttribute("aria-pressed", String(isPlaying));
    btnSolarPlay.classList.toggle("pg-btn-active", isPlaying);
    btnMobileSolarPlay.textContent = glyph;
    btnMobileSolarPlay.setAttribute("aria-pressed", String(isPlaying));
    btnMobileSolarPlay.classList.toggle("pg-btn-active", isPlaying);
  }

  btnSolarPlay.addEventListener("click", () => {
    if (!solarController) return;
    solarController.setPlaying(!solarController.isPlaying());
    syncSolarPlayButtons();
  });
  btnMobileSolarPlay.addEventListener("click", () => {
    if (!solarController) return;
    solarController.setPlaying(!solarController.isPlaying());
    syncSolarPlayButtons();
  });

  for (let i = 0; i < SOLAR_TIME_WARP_PRESETS.length; i += 1) {
    const preset = SOLAR_TIME_WARP_PRESETS[i]!;
    const wb = warpButtons.get(preset.id);
    wb?.addEventListener("click", () => {
      applySolarWarpPreset(i);
      if (solarController && !solarController.isPlaying()) {
        solarController.setPlaying(true);
        syncSolarPlayButtons();
      }
    });
  }
  btnMobileSolarWarp.addEventListener("click", () => {
    applySolarWarpPreset(activeWarpIndex + 1);
  });

  btnSolarNow.addEventListener("click", () => {
    solarController?.resetToLiveNow();
    applySolarWarpPreset(0);
    syncSolarPlayButtons();
  });

  btnSolarScale.addEventListener("click", () => {
    if (!solarController) return;
    const next: SolarScaleMode = solarController.getScaleMode() === "orrery" ? "true-au" : "orrery";
    solarController.setScaleMode(next);
    btnSolarScale.textContent = next === "orrery" ? "Orrery" : "True AU";
    btnSolarScale.setAttribute("aria-pressed", String(next === "true-au"));
    updateZoomBadges();
  });

  btnSolarOrbits.addEventListener("click", () => {
    if (!solarController) return;
    const next = !solarController.getShowOrbits();
    solarController.setShowOrbits(next);
    btnSolarOrbits.setAttribute("aria-pressed", String(next));
    btnSolarOrbits.classList.toggle("pg-btn-active", next);
  });

  solarJumpSelect.addEventListener("change", () => {
    if (solarJumpSelect.value) {
      solarController?.focusBody(solarJumpSelect.value);
    }
  });

  btnSolarOverview.addEventListener("click", () => {
    solarInspectorOpen = false;
    solarController?.resetView();
    solarInspectorOpen = false;
    syncPanels();
  });

  btnSolarWeather.addEventListener("click", () => {
    if (solarInspectorOpen && solarInspectorMode === "weather") {
      solarInspectorOpen = false;
      syncPanels();
    } else {
      renderSolarSpaceWeatherInspector();
    }
  });
  btnMobileSolarWeather.addEventListener("click", () => {
    if (solarInspectorOpen && solarInspectorMode === "weather") {
      solarInspectorOpen = false;
      syncPanels();
    } else {
      renderSolarSpaceWeatherInspector();
    }
  });
  btnMobileSolarBodies.addEventListener("click", openSearchModal);

  btnCloseSolarInspector.addEventListener("click", () => {
    solarInspectorOpen = false;
    syncPanels();
  });

  btnProjection.addEventListener("click", () => {
    projectionMode = projectionMode === "globe" ? "mercator" : "globe";
    btnProjection.textContent = projectionMode === "globe" ? "3D" : "2D";
    btnProjection.setAttribute("aria-pressed", String(projectionMode === "globe"));
    if (map) {
      setMapProjectionSafe(map, projectionMode);
    }
    updateZoomBadges();
  });

  btnBasemapDark.addEventListener("click", () => applyBasemapMode("dark"));
  btnBasemapLight.addEventListener("click", () => applyBasemapMode("light"));
  btnBasemapSatellite.addEventListener("click", () => applyBasemapMode("satellite"));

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
      // Closing cockpit always disconnects any active bridge and halts POV + drive polling!
      disconnectBridge(true);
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
    if (activeView === "system") {
      solarController?.setSimulationDate(new Date(`${valid}T12:00:00Z`));
    } else {
      applyBasemapMode("satellite", true);
    }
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

  // --- Teleop D-Pad & Posture Controls ---
  function bindDpadButton(
    btn: HTMLButtonElement,
    patch: { forward?: -1 | 0 | 1; strafe?: -1 | 0 | 1; yaw?: -1 | 0 | 1 },
  ): void {
    const engage = (): void => {
      if (!canSendDriveHeartbeat(teleopState)) {
        return;
      }
      dpadInput = {
        forward: patch.forward ?? 0,
        strafe: patch.strafe ?? 0,
        yaw: patch.yaw ?? 0,
      };
    };
    const release = (): void => {
      dpadInput = { forward: 0, strafe: 0, yaw: 0 };
    };
    btn.addEventListener("pointerdown", engage);
    btn.addEventListener("pointerup", release);
    btn.addEventListener("pointerleave", release);
    btn.addEventListener("pointercancel", release);
    btn.addEventListener("blur", release);
  }

  bindDpadButton(btnDriveFwd, { forward: 1 });
  bindDpadButton(btnDriveRev, { forward: -1 });
  bindDpadButton(btnDriveLeft, { yaw: 1 });
  bindDpadButton(btnDriveRight, { yaw: -1 });
  btnDriveStop.addEventListener("click", () => {
    clearActiveDriveInputs();
  });

  for (const posture of ["stand", "walk", "damp"] as const) {
    postureButtons[posture].addEventListener("click", () => {
      selectedPosture = posture;
      for (const p of ["stand", "walk", "damp"] as const) {
        const active = p === selectedPosture;
        postureButtons[p].setAttribute("aria-pressed", String(active));
        postureButtons[p].classList.toggle("pg-btn-active", active);
      }
    });
  }

  // --- Teleop Embodiment, Speed/Geofence Sliders & PACT §25 Hardware Gate ---
  embodimentSelect.addEventListener("change", () => {
    if (isModeSelectorDisabled(teleopState)) {
      return;
    }
    const profile = resolveActiveProfile(embodimentSelect.value || UNITREE_H1_REFERENCE_PROFILE.profileId);
    teleopState = createInitialTeleopState(profile);
    speedSlider.value = profile.maxVxMps.toFixed(2);
    speedSliderLabel.textContent = `Speed Cap: ${profile.maxVxMps.toFixed(2)} m/s`;
    fenceSlider.value = String(profile.defaultGeofenceRadiusM);
    fenceSliderLabel.textContent = `Geofence Radius: ${profile.defaultGeofenceRadiusM.toFixed(0)} m`;
    syncTeleopUi();
  });

  function handleMandateLimitsSliderEdit(): void {
    const nextMaxVx = Number(speedSlider.value);
    const nextFence = Number(fenceSlider.value);
    speedSliderLabel.textContent = `Speed Cap: ${nextMaxVx.toFixed(2)} m/s`;
    fenceSliderLabel.textContent = `Geofence Radius: ${nextFence.toFixed(0)} m`;
    const edited = applyMandateLimitEdit(
      teleopState,
      { maxVxMps: nextMaxVx, geofenceRadiusM: nextFence },
      Date.now(),
    );
    teleopState = edited.state;
    hwGateMsg.textContent = "PACT §25 Gate: limits edited — attestation revoked, re-attest required";
    if (teleopState.connState === "connected") {
      sendWireFrame(edited.limitsFrame);
    }
    syncTeleopUi();
  }

  speedSlider.addEventListener("input", handleMandateLimitsSliderEdit);
  fenceSlider.addEventListener("input", handleMandateLimitsSliderEdit);

  attestedCheckbox.addEventListener("change", () => {
    teleopState = {
      ...teleopState,
      mandate: {
        ...teleopState.mandate,
        humanAttested: attestedCheckbox.checked,
      },
      hardwareGateAllowed: attestedCheckbox.checked ? teleopState.hardwareGateAllowed : false,
    };
    syncTeleopUi();
  });

  btnComputeJcs.addEventListener("click", () => {
    const mandateId = mandateIdInput.value.trim();
    const canonicalJson = buildMandateJcsPayloadJson({
      mandateId,
      robotId: teleopState.robotId,
      maxVxMps: teleopState.mandate.maxVxMps,
      geofenceRadiusM: teleopState.mandate.geofenceRadiusM,
    });
    void computeSha256Base64Url(canonicalJson).then((hash) => {
      if (hash) {
        hwGateMsg.textContent = `JCS SHA-256 payload_hash: ${hash}`;
      } else {
        hwGateMsg.textContent = "WebCrypto unavailable for JCS SHA-256 digest";
      }
    });
  });

  btnTryHw.addEventListener("click", () => {
    const selectedProfileId = embodimentSelect.value || UNITREE_H1_REFERENCE_PROFILE.profileId;
    if (teleopState.robotId !== selectedProfileId && teleopState.connState === "disconnected") {
      teleopState = { ...teleopState, robotId: selectedProfileId };
    }
    let parsedProof: PactAuthorizationProof | undefined;
    const rawProofText = proofJsonInput.value.trim();
    if (rawProofText) {
      try {
        const candidate = JSON.parse(rawProofText) as unknown;
        if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
          parsedProof = candidate as PactAuthorizationProof;
        }
      } catch {
        parsedProof = undefined;
      }
    }
    const nowMs = Date.now();
    const res = evaluateClientHardwareUnlock(
      teleopState,
      {
        mandateId: mandateIdInput.value.trim(),
        humanAttested: attestedCheckbox.checked,
        expiresAtMs: nowMs + 5 * 60 * 1000,
        ...(parsedProof !== undefined ? { authorizationProof: parsedProof } : {}),
      },
      nowMs,
    );
    teleopState = res.state;
    hwGateMsg.textContent = res.message;
    syncTeleopUi();
  });

  btnEstop.addEventListener("click", () => triggerEstop("pilot_estop"));
  btnReleaseEstop.addEventListener("click", () => {
    const nowMs = Date.now();
    const req = requestTeleopEstopRelease(teleopState, nowMs);
    teleopState = req.state;
    if (!req.accepted || !req.frame) {
      syncTeleopUi();
      return;
    }
    sendWireFrame(req.frame);
    clearReleasePendingTimer();
    releasePendingTimer = window.setTimeout(() => {
      releasePendingTimer = null;
      teleopState = expirePendingReleaseIfTimedOut(teleopState, Date.now());
      syncTeleopUi();
    }, STALE_ESTOP_SUPPRESS_WINDOW_MS + 10);
    syncTeleopUi();
  });

  btnBridgeToggle.addEventListener("click", () => {
    if (teleopWs && !closingSockets.has(teleopWs)) {
      disconnectBridge(false);
      return;
    }
    teleopState = applyTeleopConnecting(teleopState);
    bridgeStatus.textContent = "Bridge: connecting ws://127.0.0.1:8765...";
    btnBridgeToggle.textContent = "Cancel Connection";
    syncTeleopUi();
    try {
      const wsUrl = buildLoopbackBridgeWsUrl(bridgeTokenInput.value);
      const ws = new WebSocket(wsUrl);
      let hadError = false;
      teleopWs = ws;
      ws.addEventListener("open", () => {
        if (teleopWs !== ws || closingSockets.has(ws)) {
          return;
        }
        teleopState = applyTeleopSocketOpen(teleopState);
        bridgeStatus.textContent = "Bridge: connected — awaiting initial teleop.state...";
        btnBridgeToggle.textContent = "Disconnect Bridge";
        syncTeleopUi();
      });
      ws.addEventListener("message", (ev) => {
        if (teleopWs !== ws || closingSockets.has(ws)) {
          return;
        }
        try {
          const parsed = JSON.parse(String(ev.data)) as unknown;
          const prevCamUrl = teleopState.cameraUrl;
          const res = applyInboundTeleopState(teleopState, parsed, Date.now());
          if (!res.accepted) {
            return;
          }
          teleopState = res.state;
          if (res.estopTripped || teleopState.estop) {
            clearActiveDriveInputs();
            stopDriveHeartbeat();
          }
          if (!teleopState.estop || teleopState.releasePendingAtMs === 0) {
            clearReleasePendingTimer();
          }
          if (teleopState.cameraUrl !== prevCamUrl) {
            applyPovState(stepPovCameraPollState(povState, { type: "urlChanged", cameraUrl: teleopState.cameraUrl }));
          }
          bridgeStatus.textContent = `Bridge: connected (${teleopState.mode.toUpperCase()} · ${teleopState.robotId} · Private Frame ON)`;
          syncTeleopUi();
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
        const wasIntentionalClose = closingSockets.has(ws);
        teleopWs = null;
        clearActiveDriveInputs();
        stopDriveHeartbeat();
        clearReleasePendingTimer();
        const disconnected = applyTeleopDisconnectOrClose(teleopState, {
          topBarCloseRequested: wasIntentionalClose,
          reason: "ws_closed",
        });
        teleopState = disconnected.state;
        applyPovState(stepPovCameraPollState(povState, { type: "urlChanged", cameraUrl: null }));
        if (!hadError && !wasIntentionalClose) {
          bridgeStatus.textContent = "Bridge: ws://127.0.0.1:8765 (disconnected)";
        }
        btnBridgeToggle.textContent = "Connect Loopback Bridge";
        syncTeleopUi();
      });
    } catch {
      const disconnected = applyTeleopDisconnectOrClose(teleopState, { reason: "ws_blocked" });
      teleopState = disconnected.state;
      bridgeStatus.textContent = "Bridge: connection blocked";
      btnBridgeToggle.textContent = "Connect Loopback Bridge";
      syncTeleopUi();
    }
  });

  // Stop driving cleanly on window blur / tab hidden
  window.addEventListener("blur", () => {
    clearActiveDriveInputs();
    stopDriveHeartbeat();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      clearActiveDriveInputs();
      stopDriveHeartbeat();
    }
  });

  const DRIVE_KEY_CODES = new Set(["KeyW", "KeyA", "KeyS", "KeyD", "KeyQ", "KeyE", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);

  // Global keyboard handler: REQ-PG-UX-002 modifier guards + focus trap + REQ-PG-TELEOP-003 Spacebar E-Stop + WASD/Arrows
  window.addEventListener("keydown", (ev: KeyboardEvent) => {
    if (teleopOpen && !searchOpen && (ev.code === "Space" || ev.key === " " || ev.key === "Spacebar")) {
      const targetEl = ev.target instanceof HTMLElement ? ev.target : null;
      const targetTag = targetEl ? targetEl.tagName : "BODY";
      const targetType = targetEl instanceof HTMLInputElement ? targetEl.type : undefined;
      if (shouldSpacebarTriggerEstop(ev.key, targetTag, targetType, Boolean(targetEl?.isContentEditable))) {
        ev.preventDefault();
        triggerEstop("spacebar_estop");
        return;
      }
    }

    if (
      teleopOpen &&
      !searchOpen &&
      canSendDriveHeartbeat(teleopState) &&
      !ev.ctrlKey &&
      !ev.metaKey &&
      !ev.altKey &&
      !isEditableElement(ev.target) &&
      DRIVE_KEY_CODES.has(ev.code)
    ) {
      ev.preventDefault();
      heldDriveKeys.add(ev.code);
      return;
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
      } else if (datePopoverOpen || axiomsOpen || detailOpen || teleopOpen || solarInspectorOpen) {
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
    } else if (lower === "g" && !searchOpen && activeView === "earth") {
      ev.preventDefault();
      btnProjection.click();
    } else if (lower === "t" && !searchOpen && activeView === "earth") {
      ev.preventDefault();
      setTeleopOpenState(!teleopOpen);
    }
  });

  window.addEventListener("keyup", (ev: KeyboardEvent) => {
    if (DRIVE_KEY_CODES.has(ev.code)) {
      heldDriveKeys.delete(ev.code);
    }
  });

  window.addEventListener("resize", () => {
    syncPanels();
    if (activeView === "system") {
      solarController?.resize();
    }
    map?.resize();
  });

  window.addEventListener("pagehide", () => {
    graphAbort?.abort();
    solarAbort?.abort();
    if (solarWeatherPollTimer !== null) {
      window.clearInterval(solarWeatherPollTimer);
      solarWeatherPollTimer = null;
    }
    solarController?.dispose();
    abortEarthTelemetryFetches();
    disconnectBridge(true);
  });

  syncBodyUi();
  syncBasemapButtons();
  syncPanels();
  syncTeleopUi();
  renderPovState();

  if (activeView === "system") {
    if (initialHash.utcImageryDate) {
      solarController?.setSimulationDate(new Date(`${initialHash.utcImageryDate}T12:00:00Z`));
    }
    solarController?.start();
    if (initialResolution.focusBodyId !== "sun") {
      solarController?.focusBody(initialResolution.focusBodyId);
    }
    void fetchLiveSolarWeather();
    solarWeatherPollTimer = window.setInterval(() => {
      if (activeView === "system" && !document.hidden) {
        void fetchLiveSolarWeather();
      }
    }, 300_000);
  } else {
    ensureEarthMapInitialized();
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", bootGlobeApp, { once: true });
} else {
  bootGlobeApp();
}
