/**
 * Unified single-canvas live 3D WebGL2 Digital Twin client for /globe, /globe/system, and /map:
 * - ONE <canvas> rendering the entire 4D Solar System & streaming WebGL2 quadtree planetary
 *   surfaces (Earth Dark/Light/NASA GIBS, Moon NASA LRO WAC, Mars NASA Viking/MOLA) with
 *   ZERO mode wall, ZERO MapLibre on /globe, and continuous Float64 RTC zoom (500 m .. 210 AU).
 * - Always-live 1x UTC clock + 4D Time Warp + live NOAA SWPC Space Weather + auto-refreshing
 *   Earth telemetry (ADS-B flights, AEMO NEM energy, NASA EONET/USGS events, satellites, 4D graph).
 * - Local-only Teleop Cockpit (/globe ONLY) with fail-closed E-Stop, 20 Hz Sandbox Drive loop,
 *   Private Local-Frame Mode, PACT §25 hardware mandate/proof inputs, Spacebar E-Stop priority,
 *   POV 220 ms error-halt reticle, and race-safe loopback WebSocket client.
 * - Strict #gv= URL hash sanitization on boot & hashchange (zero private robot coords).
 */
import type { ProjectedNode4D } from "../ports/epistemic-graph.js";
import type { PactAuthorizationProof } from "../ports/pact-client.js";
import { validateExternalEntityUrl, validateLocalCameraUrl } from "../slices/security/csp-and-urls.js";
import {
  AU_KM,
  getSolarBodyMetadata,
  SOLAR_SYSTEM_BODIES,
  type SolarBodyMetadata,
  type SolarBodyState,
} from "../slices/solar/ephemeris.js";
import {
  buildLeanProofSuiteManifest,
  type LeanProofDomain,
  type LeanProofSuiteManifest,
  type LeanProofTheoremEntry,
  type PactPhysicsTheoremEntry,
} from "../slices/solar/lean-proofs-manifest.js";
import {
  buildPactPhysicsProofsSection,
  createPhysicsProvenancePanel,
} from "./physics-drawer.js";
import {
  CONFIDENTIAL_SEAM_FLUX_IDS,
  CONFIDENTIAL_SEAM_SAT_IDS,
} from "./physics-seam-demo.js";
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
  getBodyPhysicalRadiusKm,
  getDefaultFocusDistanceKm,
  type SubsolarPointState,
  type TwinCameraState,
} from "./digital-twin-math.js";
import {
  createDigitalTwinRenderer,
  type DigitalTwinController,
  type DigitalTwinTelemetryState,
  type TwinEnergyMarker,
  type TwinEventItem,
  type TwinFlightItem,
  type TwinPickedFeature,
  type TwinSatelliteItem,
} from "./digital-twin.js";
import {
  buildCelestialGraphData,
  type BasemapMode,
  type GlobeGraphApiResponse,
  type GraphMetaEntry,
} from "./map-helpers.js";
import {
  applyUtcDatePreservingTimeOfDay,
  createInitialLiveSunState,
  describePactAutonomyTier,
  extractSpaceWeatherFromSolarEnvelope,
  formatEarthDistance,
  formatHeliocentricAu,
  formatLightTimeSeconds,
  formatLiveSunButtonLabel,
  formatLiveSunReadout,
  formatLocalTimeHm,
  formatSpaceWeatherPill,
  formatSunHemisphereViewLabel,
  formatUtcAndLocalClockTimestamp,
  formatUtcClockTimestamp,
  LIVE_SUN_CHANNEL_ORDER,
  LIVE_SUN_HEMISPHERE_NOTICE,
  nextLiveSunChannel,
  resolveVisualParentId,
  SOLAR_TIME_WARP_PRESETS,
  type LiveSunChannel,
  type LiveSunHemisphereSide,
  type LiveSunState,
  type SolarApiEnvelopeLike,
  type SolarSpaceWeatherSummaryLike,
} from "./solar-state.js";
import {
  extractDeepSkyTargetsFromSolarEnvelope,
  FALLBACK_ROMAN_FIRST_LIGHT_TARGETS,
  formatDeclination,
  formatGroundLatLon,
  formatRightAscension,
  parseSatellitesEnvelope,
  parseWeatherRadarEnvelope,
  RADAR_DEFAULT_OPACITY,
  RADAR_MAX_ZOOM,
  RADAR_RASTER_LAYER_ID,
  RADAR_REFRESH_MS,
  SATELLITES_LIVE_REFRESH_MS,
  type DeepSkyTargetItem,
  type ParsedWeatherRadarFrame,
} from "./space-overlays.js";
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
import {
  computeMilestoneTrackPercent,
  interpolateScheduleIso,
  isTiledSurfaceBody,
  resolveTimelineState,
  type TiledBodyId,
} from "./tile-quadtree.js";
import type {
  FeatureSelectEvent,
  Timeline4dConfig,
  Timeline4dMode,
  TimelineMilestone,
} from "./fabric-overlay-types.js";
import {
  formatQldFreshnessBadge,
  formatSignedMw,
  parseQldAirQualityEnvelope,
  parseQldEmergenciesEnvelope,
  parseQldPlanningEnvelope,
  parseQldSummaryEnvelope,
  parseQldTransitEnvelope,
  QLD_AIR_QUALITY_REFRESH_MS,
  QLD_EMERGENCIES_REFRESH_MS,
  QLD_PLANNING_PDA_OVERLAY_ID,
  QLD_PLANNING_SDA_OVERLAY_ID,
  QLD_REGION_PRESETS,
  QLD_SUMMARY_REFRESH_MS,
  QLD_TRANSIT_REFRESH_MS,
  type ParsedQldAirQuality,
  type ParsedQldEmergencies,
  type ParsedQldPlanning,
  type ParsedQldSummary,
  type ParsedQldTransit,
  type QldLayerKey,
  type QldRegionPreset,
} from "./qld-state.js";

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

const NEM_REGION_COORDS: Readonly<Record<string, readonly [number, number]>> = {
  QLD1: [153.0251, -27.4698],
  NSW1: [151.2093, -33.8688],
  VIC1: [144.9631, -37.8136],
  SA1: [138.6007, -34.9285],
  TAS1: [147.3272, -42.8821],
};

function createTextElement<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) {
    node.className = className;
  }
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
}

function defaultUtcImageryDate(): string {
  const twoDaysAgo = new Date(Date.now() - 2 * 86_400_000);
  return formatUtcImageryDate(twoDaysAgo) ?? "2026-12-05";
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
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

function resolveInitialTwinCamera(
  defaultBodyAttr: string | undefined,
  hashBody: CelestialBodyId | null | undefined,
): { readonly camera: TwinCameraState; readonly focusBodyId: string } {
  const picked =
    hashBody === "earth" || hashBody === "moon" || hashBody === "mars"
      ? hashBody
      : hashBody === "system"
        ? "sun"
        : defaultBodyAttr?.trim().toLowerCase() === "earth"
          ? "earth"
          : "sun";

  if (picked === "earth") {
    return {
      focusBodyId: "earth",
      camera: {
        focusBodyId: "earth",
        lonDeg: 135,
        latDeg: -22,
        distanceKm: getDefaultFocusDistanceKm("earth"),
        tiltRad: 0.22,
        bearingRad: 0,
      },
    };
  }
  if (picked === "moon") {
    return {
      focusBodyId: "moon",
      camera: {
        focusBodyId: "moon",
        lonDeg: 12,
        latDeg: 6,
        distanceKm: getDefaultFocusDistanceKm("moon"),
        tiltRad: 0.14,
        bearingRad: 0,
      },
    };
  }
  if (picked === "mars") {
    return {
      focusBodyId: "mars",
      camera: {
        focusBodyId: "mars",
        lonDeg: 75,
        latDeg: 8,
        distanceKm: getDefaultFocusDistanceKm("mars"),
        tiltRad: 0.16,
        bearingRad: 0,
      },
    };
  }
  return {
    focusBodyId: "sun",
    camera: {
      focusBodyId: "sun",
      lonDeg: -45,
      latDeg: 34,
      distanceKm: 20 * AU_KM,
      tiltRad: 0,
      bearingRad: 0,
    },
  };
}

function bootGlobeApp(): void {
  const rawContainer = document.getElementById("pact-globe-viewport");
  if (!rawContainer) {
    return;
  }
  const container: HTMLElement = rawContainer;

  const initialHash = parseGlobeHash(window.location.hash);
  const initialSetup = resolveInitialTwinCamera(document.body.dataset["defaultBody"], initialHash.body);

  let basemapMode: BasemapMode = "satellite";
  let utcImageryDate = initialHash.utcImageryDate ?? "";
  const selectedJurisdiction = initialHash.jurisdiction ?? "";
  let activeFocusBodyId = initialSetup.focusBodyId;
  let nearSurfaceBody: TiledBodyId | null = isTiledSurfaceBody(activeFocusBodyId) ? activeFocusBodyId : null;

  let earthGraphData: GlobeGraphApiResponse | null = null;
  let lastEnergyPayload: TelemetryResponse | null = null;
  let solarWeather: SolarSpaceWeatherSummaryLike | null = null;
  let lastModeBadgeText = "LIVE 4D";
  let lastModeBadgeClass = "pg-badge pg-badge-live";

  const initialHashLayers = initialHash.layers.filter((l): l is TelemetryLayerKey =>
    TOGGLEABLE_LAYERS.has(l as TelemetryLayerKey),
  );
  // On Earth digital twin, enable live flights + orbits + energy markers seamlessly by default (or honor hash layers)
  const activeLayers = new Set<TelemetryLayerKey>(
    initialHashLayers.length > 0 ? initialHashLayers : ["flights", "energy", "orbits"],
  );

  let solarInspectorOpen = false;
  let solarInspectorMode: "body" | "weather" | "subsolar" | "deepsky" = "body";
  let trueScaleOn = false;
  let liveSunState: LiveSunState = createInitialLiveSunState("304");
  let sunCameraHemisphere: LiveSunHemisphereSide = "earth-facing";
  let sunSubEarthLatDeg: number | undefined = undefined;
  let deepSkyTargets: readonly DeepSkyTargetItem[] = FALLBACK_ROMAN_FIRST_LIGHT_TARGETS;
  let deepSkyVisible = true;
  let selectedDeepSkyId: string | null = null;
  let lastSatellitesList: readonly TwinSatelliteItem[] = [];
  let activeSatelliteDetailId: string | null = null;
  let satellitesRefreshTimer: number | null = null;
  let radarEnabled = false;
  let radarAbort: AbortController | null = null;
  let radarSeq = 0;
  let radarRefreshTimer: number | null = null;
  let lastRadarFrame: ParsedWeatherRadarFrame | null = null;
  let subsolarSpotlightOn = false;
  let subsolarTrackingOn = false;
  let subsolarPaintOn = false;
  let subsolarTrailCount = 0;
  let subsolarTrailIsYearSweep = false;
  let latestSubsolarState: SubsolarPointState | null = null;
  let teleopOpen = false;
  let datePopoverOpen = false;
  let axiomsOpen = false;
  let leanProofManifest: LeanProofSuiteManifest = buildLeanProofSuiteManifest();
  let leanProofsFetched = false;
  let leanProofsLoading = false;
  let lastAxiomsNodes: readonly ProjectedNode4D[] = [];
  let lastAxiomsMeta: Readonly<Record<string, GraphMetaEntry>> = {};
  let detailOpen = false;
  let detailMode: "none" | "entity" | "energy" = "none";
  let qldDrawerOpen = false;
  let searchOpen = false;
  let lastFocusedBeforeSearch: HTMLElement | null = null;

  // Queensland Live Operations state (strictly opt-in, collapsed by default, auto-aborted off Earth)
  const activeQldLayers = new Set<QldLayerKey>();
  let activeQldRegionId: QldRegionPreset["id"] = "all-qld";
  let lastQldSummary: ParsedQldSummary | null = null;
  let lastQldTransit: ParsedQldTransit | null = null;
  let lastQldAir: ParsedQldAirQuality | null = null;
  let lastQldEmergencies: ParsedQldEmergencies | null = null;
  let lastQldPlanning: ParsedQldPlanning | null = null;
  let qldSummaryAbort: AbortController | null = null;
  let qldSummarySeq = 0;
  const qldLayerAbort: Record<QldLayerKey, AbortController | null> = {
    transit: null,
    airQuality: null,
    emergencies: null,
    planning: null,
  };
  const qldLayerSeq: Record<QldLayerKey, number> = {
    transit: 0,
    airQuality: 0,
    emergencies: 0,
    planning: 0,
  };
  let qldSummaryTimer: number | null = null;
  let qldTransitTimer: number | null = null;
  let qldEmergenciesTimer: number | null = null;
  let qldAirTimer: number | null = null;

  // Per-channel fetch cancellation & sequencing
  let graphAbort: AbortController | null = null;
  let graphSeq = 0;
  let solarAbort: AbortController | null = null;
  let solarWeatherPollTimer: number | null = null;
  let earthRefreshTimer: number | null = null;
  let earthTelemetryLoadedOnce = false;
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

  function getActiveGraphForBody(bodyId: string): GlobeGraphApiResponse | null {
    if (bodyId === "moon") return buildCelestialGraphData("moon");
    if (bodyId === "mars") return buildCelestialGraphData("mars");
    return earthGraphData;
  }

  function buildCanonicalHash(): string {
    const hashBody: CelestialBodyId =
      activeFocusBodyId === "earth" || activeFocusBodyId === "moon" || activeFocusBodyId === "mars"
        ? activeFocusBodyId
        : "system";
    return serializeGlobeHash({
      validFlightIcao: initialHash.validFlightIcao,
      utcImageryDate: utcImageryDate || null,
      mode: initialHash.mode ?? "epistemic",
      jurisdiction: selectedJurisdiction || null,
      layers: [...activeLayers],
      timeHorizon: "now",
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

  // --- Unified Responsive HUD (ZERO Mode Switcher, ZERO Overlap across 1440/1040/844/390) ---

  // 1. Top Left Brand
  const brandBar = createTextElement("header", "pg-surface pg-brand");
  brandBar.id = "hud-brand";
  brandBar.dataset["hud"] = "header-brand";
  const brandTitle = createTextElement("span", "pg-brand-title", "PACT System (4D)");
  const modeBadge = createTextElement("span", lastModeBadgeClass, lastModeBadgeText);
  brandBar.append(brandTitle, modeBadge);

  // 2. Top Center Unified Continuum Bar (Quick-Focus Bodies · Live Scale · Contextual Surface/Layers · Search)
  const modePill = createTextElement("nav", "pg-surface pg-mode-pill");
  modePill.id = "hud-mode-pill";
  modePill.dataset["hud"] = "top-mode-pill";
  modePill.setAttribute("aria-label", "PACT System 4D continuous digital twin controls");

  const quickFocusGroup = createTextElement("div", "pg-body-group");
  quickFocusGroup.id = "hud-quick-focus";
  quickFocusGroup.setAttribute("role", "group");
  quickFocusGroup.setAttribute("aria-label", "Fly smoothly to Solar System bodies");

  const QUICK_BODIES: readonly { readonly id: string; readonly label: string }[] = [
    { id: "sun", label: "System" },
    { id: "earth", label: "Earth" },
    { id: "moon", label: "Moon" },
    { id: "mars", label: "Mars" },
    { id: "saturn", label: "Saturn" },
  ];
  const quickFocusButtons = new Map<string, HTMLButtonElement>();
  for (const qb of QUICK_BODIES) {
    const isInitial = qb.id === activeFocusBodyId;
    const btn = createTextElement(
      "button",
      isInitial ? "pg-btn pg-btn-compact pg-body-btn pg-btn-active" : "pg-btn pg-btn-compact pg-body-btn",
      qb.label,
    );
    btn.type = "button";
    btn.dataset["body"] = qb.id === "sun" ? "system" : qb.id;
    btn.dataset["focus"] = qb.id;
    btn.setAttribute("aria-pressed", String(isInitial));
    quickFocusButtons.set(qb.id, btn);
    quickFocusGroup.append(btn);
  }

  const solarJumpSelect = document.createElement("select");
  solarJumpSelect.id = "pg-solar-jump-select";
  solarJumpSelect.name = "solarFocusBody";
  solarJumpSelect.className = "pg-select pg-solar-select";
  solarJumpSelect.setAttribute("aria-label", "Fly to any Solar System body");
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
      if (!grp.kinds.includes(meta.kind)) continue;
      const opt = document.createElement("option");
      opt.value = meta.id;
      opt.textContent = meta.parentId && meta.parentId !== "sun" ? `${meta.name} (${meta.parentId})` : meta.name;
      if (meta.id === activeFocusBodyId) {
        opt.selected = true;
      }
      optGroup.append(opt);
    }
    solarJumpSelect.append(optGroup);
  }

  const scaleReadoutPill = createTextElement("span", "pg-scale-pill", "14.0 AU");
  scaleReadoutPill.id = "pg-scale-readout";
  scaleReadoutPill.title = "Continuous distance / orbital altitude";

  // 1:1 True Physical Scale toggle (visible across BOTH Solar System and planetary/Earth views)
  const btnTrueScale = createTextElement("button", "pg-btn pg-btn-compact pg-truescale-pill-btn", "1:1 Scale");
  btnTrueScale.id = "pg-true-scale-btn";
  btnTrueScale.type = "button";
  btnTrueScale.setAttribute("aria-pressed", "false");
  btnTrueScale.dataset["trueScale"] = "off";
  btnTrueScale.setAttribute("aria-label", "Toggle 1:1 true physical scale");
  btnTrueScale.title = "Toggle 1:1 true physical scale across Sun, planets, moons, rings, and orbits";

  const pillDivider = createTextElement("span", "pg-pill-divider");
  pillDivider.setAttribute("aria-hidden", "true");

  // Earth basemap toggles (visible seamlessly when near Earth)
  const btnBasemapSatellite = createTextElement("button", "pg-btn pg-btn-compact pg-btn-active", "Sat");
  btnBasemapSatellite.type = "button";
  btnBasemapSatellite.dataset["basemap"] = "satellite";
  btnBasemapSatellite.setAttribute("aria-label", "Photorealistic Satellite and NASA GIBS imagery");
  btnBasemapSatellite.setAttribute("aria-pressed", "true");

  const btnBasemapDark = createTextElement("button", "pg-btn pg-btn-compact", "Dark");
  btnBasemapDark.type = "button";
  btnBasemapDark.dataset["basemap"] = "dark";
  btnBasemapDark.setAttribute("aria-pressed", "false");

  const btnBasemapLight = createTextElement("button", "pg-btn pg-btn-compact", "Light");
  btnBasemapLight.type = "button";
  btnBasemapLight.dataset["basemap"] = "light";
  btnBasemapLight.setAttribute("aria-pressed", "false");

  // Earth live telemetry layer toggles
  const btnFlights = createTextElement("button", "pg-btn pg-btn-compact", "Flights");
  btnFlights.type = "button";
  const btnEnergy = createTextElement("button", "pg-btn pg-btn-compact", "NEM");
  btnEnergy.type = "button";
  const btnEarth = createTextElement("button", "pg-btn pg-btn-compact", "Events");
  btnEarth.type = "button";
  btnEarth.setAttribute("aria-label", "Toggle NASA EONET and USGS Earth events");
  const btnOrbits = createTextElement("button", "pg-btn pg-btn-compact", "Sats");
  btnOrbits.type = "button";
  btnOrbits.id = "pg-sats-btn";
  btnOrbits.setAttribute("aria-label", "Toggle live Earth orbital satellites");

  // Live RainViewer precipitation radar overlay toggle (OFF by default on cold load)
  const btnRadar = createTextElement("button", "pg-btn pg-btn-compact pg-radar-pill-btn", "Radar");
  btnRadar.id = "pg-radar-btn";
  btnRadar.type = "button";
  btnRadar.setAttribute("aria-pressed", "false");
  btnRadar.setAttribute("aria-label", "Toggle live RainViewer global precipitation radar overlay");
  btnRadar.title = "Toggle live RainViewer precipitation radar over Earth";

  // Subsolar Point Spotlight toggle (OFF by default on cold load)
  const btnSubsolar = createTextElement("button", "pg-btn pg-btn-compact pg-subsolar-pill-btn", "Sun Spot");
  btnSubsolar.id = "pg-subsolar-btn";
  btnSubsolar.type = "button";
  btnSubsolar.setAttribute("aria-pressed", "false");
  btnSubsolar.setAttribute("aria-label", "Toggle live Subsolar Point spotlight and surface exposure paint");
  btnSubsolar.title = "Toggle live Subsolar Point spotlight (closest point on Earth to Sun)";

  // Solar orbits & Roman Deep-Sky First-Light toggles
  const btnSolarOrbits = createTextElement("button", "pg-btn pg-btn-compact pg-btn-active", "Orbits");
  btnSolarOrbits.id = "pg-solar-orbits-btn";
  btnSolarOrbits.type = "button";
  btnSolarOrbits.setAttribute("aria-pressed", "true");

  const btnDeepSky = createTextElement("button", "pg-btn pg-btn-compact pg-deepsky-pill-btn pg-btn-active", "Deep Sky");
  btnDeepSky.id = "pg-deepsky-btn";
  btnDeepSky.type = "button";
  btnDeepSky.setAttribute("aria-pressed", "true");
  btnDeepSky.setAttribute("aria-label", "Toggle Nancy Grace Roman Dec 7, 2026 First-Light deep-sky targets");
  btnDeepSky.title = "Toggle Roman Space Telescope Dec 7, 2026 First-Light deep-sky targets on celestial sphere";

  // Live GOES-19 SUVI Solar EUV wavelength cycler (visible in System / Sun view, hidden on Earth/Moon/Mars)
  const btnSunLive = createTextElement(
    "button",
    "pg-btn pg-btn-compact pg-sunlive-pill-btn pg-btn-active",
    formatLiveSunButtonLabel(liveSunState.channel),
  );
  btnSunLive.id = "pg-sun-live-btn";
  btnSunLive.type = "button";
  btnSunLive.dataset["sunChannel"] = liveSunState.channel;
  btnSunLive.setAttribute("aria-pressed", "true");
  btnSunLive.setAttribute("aria-label", "Cycle live NOAA GOES-19 SUVI solar EUV wavelength");
  btnSunLive.title = formatLiveSunReadout(liveSunState);

  const btnSearch = createTextElement("button", "pg-btn pg-btn-compact", "Search /");
  btnSearch.type = "button";

  const btnQldPill = createTextElement("button", "pg-btn pg-btn-compact pg-qld-pill-btn", "QLD");
  btnQldPill.id = "pg-qld-pill-btn";
  btnQldPill.type = "button";
  btnQldPill.setAttribute("aria-pressed", "false");
  btnQldPill.setAttribute("aria-label", "Focus Queensland and open QLD Live operational feeds");
  btnQldPill.title = "Fly to Queensland & open QLD Live feeds";

  const layerButtonMap: Readonly<Record<TelemetryLayerKey, HTMLButtonElement>> = {
    flights: btnFlights,
    energy: btnEnergy,
    earth: btnEarth,
    orbits: btnOrbits,
  };

  const earthSurfaceControls: readonly HTMLElement[] = [
    btnBasemapDark,
    btnBasemapLight,
    btnBasemapSatellite,
    btnSubsolar,
    btnFlights,
    btnEnergy,
    btnEarth,
    btnOrbits,
    btnRadar,
  ];

  modePill.append(
    quickFocusGroup,
    btnQldPill,
    solarJumpSelect,
    scaleReadoutPill,
    btnTrueScale,
    pillDivider,
    btnBasemapDark,
    btnBasemapLight,
    btnBasemapSatellite,
    btnSubsolar,
    btnFlights,
    btnEnergy,
    btnEarth,
    btnOrbits,
    btnRadar,
    btnSolarOrbits,
    btnDeepSky,
    btnSunLive,
    btnSearch,
  );

  // 3. Top Right: Always-Live NOAA SWPC Space Weather + Teleop Cockpit
  const topRight = createTextElement("div", "pg-surface pg-top-right");
  topRight.id = "hud-top-right";
  topRight.dataset["hud"] = "top-right-controls";

  const btnSolarWeather = createTextElement("button", "pg-btn pg-btn-compact pg-weather-btn");
  btnSolarWeather.id = "hud-solar-weather";
  btnSolarWeather.type = "button";
  btnSolarWeather.setAttribute("aria-label", "Live NOAA SWPC space weather status");
  const solarWeatherDot = createTextElement("span", "pg-weather-dot");
  const solarWeatherLabel = createTextElement("span", undefined, "Kp —");
  btnSolarWeather.append(solarWeatherDot, solarWeatherLabel);

  const btnTeleop = createTextElement("button", "pg-btn pg-btn-compact", "Teleop");
  btnTeleop.type = "button";
  btnTeleop.setAttribute("aria-pressed", "false");
  topRight.append(btnSolarWeather, btnTeleop);

  // 4. Bottom Left: Overview · Axioms · UTC Date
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

  // 5. Bottom Center: Always-Live 4D UTC Clock & Time Warp Dock (hides when Teleop opens)
  const solarDock = createTextElement("section", "pg-surface pg-solar-dock");
  solarDock.id = "hud-solar-dock";
  solarDock.dataset["hud"] = "solar-4d-dock";
  solarDock.setAttribute("aria-label", "4D live UTC clock and time-warp controls");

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

  const initialClockDate = new Date();
  const solarClockText = createTextElement(
    "span",
    "pg-solar-clock",
    formatUtcAndLocalClockTimestamp(initialClockDate),
  );
  solarClockText.id = "pg-solar-clock";
  solarClockText.title = `${formatUtcClockTimestamp(initialClockDate)} · ${formatLocalTimeHm(initialClockDate)} Local`;

  function renderLiveClockText(date: Date): void {
    solarClockText.textContent = formatUtcAndLocalClockTimestamp(date);
    solarClockText.title = `${formatUtcClockTimestamp(date)} · ${formatLocalTimeHm(date)} Local`;
  }

  // Optional Project-Schedule T-Bar controls (hidden in default Live UTC mode so /globe layout is unchanged)
  let appTimeline = resolveTimelineState({ mode: "live" });
  let appTimelineOnChange: ((isoDate: string, mode: Timeline4dMode) => void) | null = null;
  let appTimelineOnMilestone: ((milestone: TimelineMilestone) => void) | null = null;

  const scheduleModeToggle = createTextElement("div", "pg-timeline-mode-toggle");
  scheduleModeToggle.hidden = true;
  const btnAppLiveMode = createTextElement("button", "pg-btn pg-timeline-mode-btn pg-btn-active", "Live UTC");
  btnAppLiveMode.type = "button";
  const btnAppScheduleMode = createTextElement("button", "pg-btn pg-timeline-mode-btn", "Schedule");
  btnAppScheduleMode.type = "button";
  scheduleModeToggle.append(btnAppLiveMode, btnAppScheduleMode);

  const scheduleBar = createTextElement("div", "pg-schedule-bar");
  scheduleBar.hidden = true;
  const scheduleStartEl = createTextElement("span", "pg-schedule-bound", "2026");
  const scheduleTrack = createTextElement("div", "pg-schedule-track-wrap");
  const scheduleSlider = document.createElement("input");
  scheduleSlider.type = "range";
  scheduleSlider.min = "0";
  scheduleSlider.max = "1000";
  scheduleSlider.step = "1";
  scheduleSlider.className = "pg-schedule-slider";
  scheduleSlider.setAttribute("aria-label", "Project schedule scrubber");
  const scheduleMilestonesEl = createTextElement("div", "pg-milestone-layer");
  scheduleTrack.append(scheduleSlider, scheduleMilestonesEl);
  const scheduleEndEl = createTextElement("span", "pg-schedule-bound", "2036");
  scheduleBar.append(scheduleStartEl, scheduleTrack, scheduleEndEl);

  solarDock.append(
    scheduleModeToggle,
    btnSolarPlay,
    warpGroup,
    btnSolarNow,
    scheduleBar,
    solarClockText,
  );

  function syncAppScheduleDock(): void {
    const isSched = appTimeline.mode === "schedule";
    solarDock.classList.toggle("pg-dock-schedule", isSched);
    btnSolarPlay.hidden = isSched;
    warpGroup.hidden = isSched;
    btnSolarNow.hidden = isSched;
    scheduleBar.hidden = !isSched;
    btnAppLiveMode.classList.toggle("pg-btn-active", !isSched);
    btnAppLiveMode.setAttribute("aria-pressed", String(!isSched));
    btnAppScheduleMode.classList.toggle("pg-btn-active", isSched);
    btnAppScheduleMode.setAttribute("aria-pressed", String(isSched));
    scheduleStartEl.textContent = appTimeline.startIso.slice(0, 4);
    scheduleEndEl.textContent = appTimeline.endIso.slice(0, 4);
    if (isSched) {
      const pct = computeMilestoneTrackPercent(appTimeline.currentIso, appTimeline.startIso, appTimeline.endIso);
      scheduleSlider.value = String(Math.round(pct * 10));
      solarClockText.textContent = appTimeline.currentIso.slice(0, 10);
      scheduleMilestonesEl.replaceChildren();
      for (const ms of appTimeline.milestones) {
        const msPct = computeMilestoneTrackPercent(ms.isoDate, appTimeline.startIso, appTimeline.endIso);
        const cls =
          ms.kind === "compliance-clash" || ms.severity === "critical"
            ? "pg-milestone-marker pg-milestone-clash"
            : ms.kind === "phase"
              ? "pg-milestone-marker pg-milestone-phase"
              : "pg-milestone-marker";
        const btn = createTextElement("button", cls);
        btn.type = "button";
        btn.style.left = `${msPct.toFixed(2)}%`;
        btn.title = `${ms.label} (${ms.isoDate.slice(0, 10)})`;
        btn.dataset["milestoneId"] = ms.id;
        btn.dataset["milestoneKind"] = ms.kind ?? "milestone";
        btn.addEventListener("click", () => {
          const msEpoch = Date.parse(ms.isoDate);
          if (Number.isFinite(msEpoch)) {
            const iso = new Date(msEpoch).toISOString();
            appTimeline = { ...appTimeline, currentMs: msEpoch, currentIso: iso };
            twinController?.setPlaying(false);
            twinController?.setSimulationDate(new Date(msEpoch));
            syncAppScheduleDock();
            appTimelineOnChange?.(iso, "schedule");
          }
          appTimelineOnMilestone?.(ms);
        });
        scheduleMilestonesEl.append(btn);
      }
    }
  }

  btnAppLiveMode.addEventListener("click", () => {
    const nowDate = new Date();
    const nowMs = nowDate.getTime();
    appTimeline = { ...appTimeline, mode: "live", currentMs: nowMs, currentIso: nowDate.toISOString() };
    utcImageryDate = "";
    dateInput.value = defaultUtcImageryDate();
    dateStatus.textContent = "Live UTC (default)";
    twinController?.setUtcImageryDate("");
    twinController?.resetToLiveNow();
    syncUrlHash();
    syncAppScheduleDock();
    renderLiveClockText(nowDate);
    appTimelineOnChange?.(appTimeline.currentIso, "live");
  });

  btnAppScheduleMode.addEventListener("click", () => {
    const clampedMs = Math.max(appTimeline.startMs, Math.min(appTimeline.endMs, appTimeline.currentMs));
    appTimeline = { ...appTimeline, mode: "schedule", currentMs: clampedMs, currentIso: new Date(clampedMs).toISOString() };
    twinController?.setPlaying(false);
    twinController?.setSimulationDate(new Date(clampedMs));
    syncAppScheduleDock();
    appTimelineOnChange?.(appTimeline.currentIso, "schedule");
  });

  scheduleSlider.addEventListener("input", () => {
    const iso = interpolateScheduleIso(Number(scheduleSlider.value) / 1000, appTimeline.startIso, appTimeline.endIso);
    const ms = Date.parse(iso);
    appTimeline = { ...appTimeline, currentMs: ms, currentIso: iso };
    twinController?.setPlaying(false);
    twinController?.setSimulationDate(new Date(ms));
    solarClockText.textContent = iso.slice(0, 10);
    appTimelineOnChange?.(iso, "schedule");
  });

  // Expose optional programmatic schedule configuration hook for host pages without altering default /globe HUD
  (window as unknown as Record<string, unknown>)["__pactGlobeConfigureTimeline"] = (
    cfg: Timeline4dConfig,
    callbacks?: {
      readonly onTimelineChange?: (isoDate: string, mode: Timeline4dMode) => void;
      readonly onMilestoneSelect?: (milestone: TimelineMilestone) => void;
    },
  ): void => {
    appTimeline = resolveTimelineState(cfg);
    appTimelineOnChange = callbacks?.onTimelineChange ?? null;
    appTimelineOnMilestone = callbacks?.onMilestoneSelect ?? null;
    scheduleModeToggle.hidden = false;
    if (appTimeline.mode === "schedule") {
      twinController?.setPlaying(false);
      twinController?.setSimulationDate(new Date(appTimeline.currentMs));
    } else {
      twinController?.resetToLiveNow();
    }
    syncAppScheduleDock();
  };

  // 6. Bottom Right Scale & Attribution Badge
  const zoomBadge = createTextElement("div", "pg-surface pg-zoom-badge");
  zoomBadge.id = "hud-zoom-badge";
  zoomBadge.dataset["hud"] = "zoom-badge";
  const zoomText = createTextElement("span", undefined, "14.0 AU");
  const projText = createTextElement("span", undefined, "3D");
  zoomBadge.append(zoomText, projText);

  // 7. Mobile Utility Bar & Compact Scale Badge (< 640px)
  const mobileBar = createTextElement("div", "pg-surface pg-mobile-bar");
  mobileBar.id = "hud-mobile-bar";
  mobileBar.dataset["hud"] = "mobile-utility-bar";
  const btnMobileSolarPlay = createTextElement("button", "pg-btn pg-btn-active", "⏸");
  btnMobileSolarPlay.type = "button";
  btnMobileSolarPlay.setAttribute("aria-label", "Pause or resume orbital simulation");
  const btnMobileSolarWarp = createTextElement("button", "pg-btn", "1×");
  btnMobileSolarWarp.type = "button";
  btnMobileSolarWarp.setAttribute("aria-label", "Cycle time-warp speed");
  const btnMobileSolarWeather = createTextElement("button", "pg-btn", "☀ Kp");
  btnMobileSolarWeather.type = "button";
  btnMobileSolarWeather.setAttribute("aria-label", "Open live space weather");
  const btnMobileOverview = createTextElement("button", "pg-btn", "System");
  btnMobileOverview.type = "button";
  const btnMobileTeleop = createTextElement("button", "pg-btn", "Teleop");
  btnMobileTeleop.type = "button";
  mobileBar.append(
    btnMobileSolarPlay,
    btnMobileSolarWarp,
    btnMobileSolarWeather,
    btnMobileOverview,
    btnMobileTeleop,
  );

  const mobileZoom = createTextElement("div", "pg-surface pg-mobile-zoom", "14 AU");
  mobileZoom.id = "hud-mobile-zoom";
  mobileZoom.dataset["hud"] = "compact-zoom-badge";

  // 8. Body & Space Weather Inspector Drawer (right)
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

  // 9. Imagery / Epoch Date Popover
  const datePopover = createTextElement("section", "pg-surface pg-date-popover");
  datePopover.id = "hud-date-popover";
  datePopover.dataset["hud"] = "imagery-date-popover";
  datePopover.setAttribute("aria-label", "UTC date for NASA GIBS imagery and Solar System epoch");
  datePopover.hidden = true;
  const datePopHead = createTextElement("div", "pg-meta-row");
  const datePopTitle = createTextElement("strong", undefined, "UTC Epoch & Satellite Date (gd)");
  const btnCloseDate = createTextElement("button", "pg-btn pg-btn-compact", "Close");
  btnCloseDate.type = "button";
  datePopHead.append(datePopTitle, btnCloseDate);
  const dateInput = document.createElement("input");
  dateInput.id = "pg-utc-date-input";
  dateInput.name = "utcImageryDate";
  dateInput.type = "date";
  dateInput.className = "pg-input";
  dateInput.value = utcImageryDate || defaultUtcImageryDate();
  dateInput.setAttribute("aria-label", "UTC date YYYY-MM-DD");
  const dateStatus = createTextElement(
    "div",
    "pg-meta-row",
    utcImageryDate ? `UTC ${utcImageryDate}` : "Live UTC (default)",
  );
  const btnApplyDate = createTextElement("button", "pg-btn", "Apply UTC Date");
  btnApplyDate.type = "button";
  datePopover.append(datePopHead, dateInput, dateStatus, btnApplyDate);

  // 10. Universal Axioms & First-Principles Physics Provenance Drawer (NO new top-bar tab)
  const axiomsDrawer = createTextElement("aside", "pg-surface pg-drawer-left pg-axioms-drawer");
  axiomsDrawer.id = "hud-axioms-drawer";
  axiomsDrawer.dataset["hud"] = "universal-axioms-drawer";
  axiomsDrawer.setAttribute("aria-label", "Universal Axioms & Physics Provenance");
  axiomsDrawer.hidden = true;
  const axiomsHead = createTextElement("div", "pg-drawer-head");
  const axiomsTitle = createTextElement("h2", "pg-drawer-title", "Axioms & Physics Provenance");
  const btnCloseAxioms = createTextElement("button", "pg-btn pg-btn-compact", "Close");
  btnCloseAxioms.type = "button";
  axiomsHead.append(axiomsTitle, btnCloseAxioms);
  const axiomsScrollBody = createTextElement("div", "pg-drawer-body pg-axioms-scroll");
  const physicsPanel = createPhysicsProvenancePanel({
    getLocation: () => {
      const cam = twinController?.getCameraView();
      return cam && Number.isFinite(cam.lat) && Number.isFinite(cam.lon) ? { lat: cam.lat, lon: cam.lon } : null;
    },
    onApplySeamVisuals: ({ satVolumes, fluxOverlays }) => {
      twinController?.setSatVolumes(satVolumes);
      twinController?.setFluxOverlays(fluxOverlays);
    },
    onClearSeamVisuals: () => {
      for (const id of CONFIDENTIAL_SEAM_SAT_IDS) {
        twinController?.removeSatVolume(id);
      }
      for (const id of CONFIDENTIAL_SEAM_FLUX_IDS) {
        twinController?.removeFluxOverlay(id);
      }
    },
    onFlyToSite: (loc) => {
      const earthR = getBodyPhysicalRadiusKm("earth");
      const altKm = 0.56;
      const tiltRad = 0.62;
      const bearingRad = 0.14;
      const groundShiftKm = altKm * Math.tan(tiltRad);
      const shiftDeg = (groundShiftKm / earthR) * (180 / Math.PI);
      const cosLat = Math.max(0.15, Math.cos((loc.lat * Math.PI) / 180));
      twinController?.flyToBody("earth", {
        latDeg: loc.lat - shiftDeg * Math.cos(bearingRad),
        lonDeg: loc.lon - (shiftDeg * Math.sin(bearingRad)) / cosLat,
        distanceKm: earthR + altKm,
        tiltRad,
        bearingRad,
        durationMs: 900,
      });
    },
  });
  const axiomsBody = createTextElement("div", "pg-axioms-nodes-host");
  axiomsScrollBody.append(physicsPanel.element, axiomsBody);
  axiomsDrawer.append(axiomsHead, axiomsScrollBody);

  // 11. Entity Detail & NEM Energy Drawer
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

  // 11b. Queensland Live Operations Drawer (collapsed by default on cold load — zero HUD overlaps)
  const qldDrawer = createTextElement("aside", "pg-surface pg-qld-drawer");
  qldDrawer.id = "hud-qld-drawer";
  qldDrawer.dataset["hud"] = "qld-live-drawer";
  qldDrawer.setAttribute("aria-label", "Queensland Live Public Data");
  qldDrawer.hidden = true;

  const qldHead = createTextElement("div", "pg-drawer-head");
  const qldHeadMeta = createTextElement("div", "pg-qld-head-meta");
  const qldTitle = createTextElement("h2", "pg-drawer-title", "QLD Live");
  const qldFreshnessBadge = createTextElement("span", "pg-badge pg-badge-reference", "REF");
  qldFreshnessBadge.id = "pg-qld-freshness-badge";
  qldHeadMeta.append(qldTitle, qldFreshnessBadge);
  const btnCloseQld = createTextElement("button", "pg-btn pg-btn-compact", "Close");
  btnCloseQld.type = "button";
  qldHead.append(qldHeadMeta, btnCloseQld);

  const qldBody = createTextElement("div", "pg-drawer-body");

  // Regional Focus Presets
  const qldPresetCard = createTextElement("div", "pg-card");
  qldPresetCard.append(createTextElement("span", "pg-telemetry-label", "Queensland Focus"));
  const qldPresetRow = createTextElement("div", "pg-qld-preset-row");
  const qldPresetButtons = new Map<QldRegionPreset["id"], HTMLButtonElement>();
  for (const preset of QLD_REGION_PRESETS) {
    const pb = createTextElement("button", "pg-btn pg-qld-preset-btn", preset.label);
    pb.type = "button";
    pb.dataset["qldRegion"] = preset.id;
    pb.setAttribute("aria-pressed", String(preset.id === activeQldRegionId));
    qldPresetButtons.set(preset.id, pb);
    qldPresetRow.append(pb);
  }
  qldPresetCard.append(qldPresetRow);

  // Live QLD1 Grid Bar
  const qldGridBar = createTextElement("div", "pg-qld-grid-bar");
  qldGridBar.id = "pg-qld-grid-bar";
  const qldGridHead = createTextElement("div", "pg-qld-grid-head");
  qldGridHead.append(createTextElement("span", "pg-telemetry-label", "QLD1 Grid (AEMO NEM)"));
  const qldGridBadge = createTextElement("span", "pg-badge pg-badge-reference", "REF");
  qldGridHead.append(qldGridBadge);
  const qldGridMetrics = createTextElement("div", "pg-qld-grid-metrics");
  const makeQldMetricCell = (label: string, id: string): HTMLElement => {
    const cell = createTextElement("div", "pg-telemetry-cell");
    cell.append(createTextElement("span", "pg-telemetry-label", label));
    const val = createTextElement("span", "pg-telemetry-value", "—");
    val.id = id;
    cell.append(val);
    qldGridMetrics.append(cell);
    return val;
  };
  const qldDemandVal = makeQldMetricCell("Demand", "pg-qld-demand");
  const qldSpotVal = makeQldMetricCell("Spot Price", "pg-qld-price");
  const qldQniVal = makeQldMetricCell("QNI Flow", "pg-qld-qni");
  const qldTerranoraVal = makeQldMetricCell("Terranora", "pg-qld-terranora");
  qldGridBar.append(qldGridHead, qldGridMetrics);

  // Live QLD Layer Toggles
  const qldLayersCard = createTextElement("div", "pg-card");
  qldLayersCard.append(createTextElement("span", "pg-telemetry-label", "Live Queensland Layers"));
  const qldLayerList = createTextElement("div", "pg-qld-layer-list");

  const makeQldLayerButton = (
    key: QldLayerKey,
    name: string,
    subtitle: string,
    dotHex: string,
  ): { readonly btn: HTMLButtonElement; readonly badge: HTMLElement; readonly sub: HTMLElement } => {
    const btn = createTextElement("button", "pg-btn pg-qld-layer-btn");
    btn.type = "button";
    btn.dataset["qldLayer"] = key;
    btn.setAttribute("aria-pressed", "false");
    const left = createTextElement("div", "pg-qld-layer-left");
    const dot = createTextElement("span", "pg-qld-layer-dot");
    dot.style.background = dotHex;
    const textWrap = createTextElement("div", "pg-qld-layer-text");
    const nameEl = createTextElement("span", "pg-qld-layer-name", name);
    const subEl = createTextElement("span", "pg-qld-layer-sub", subtitle);
    textWrap.append(nameEl, subEl);
    left.append(dot, textWrap);
    const badge = createTextElement("span", "pg-badge", "OFF");
    btn.append(left, badge);
    qldLayerList.append(btn);
    return { btn, badge, sub: subEl };
  };

  const qldTransitCtrl = makeQldLayerButton("transit", "SEQ Transit", "TransLink GTFS-RT (20 s)", "#38bdf8");
  const qldTransitLegend = createTextElement("div", "pg-qld-legend-row");
  qldTransitLegend.id = "pg-qld-transit-legend";
  for (const [label, hex] of [
    ["Rail", "#38bdf8"],
    ["Ferry", "#2dd4bf"],
    ["Tram", "#facc15"],
    ["Bus", "#c084fc"],
  ] as const) {
    const item = createTextElement("span", "pg-qld-legend-item");
    const sw = createTextElement("span", "pg-qld-legend-swatch");
    sw.style.background = hex;
    item.append(sw, document.createTextNode(label));
    qldTransitLegend.append(item);
  }
  qldTransitLegend.hidden = true;
  qldLayerList.append(qldTransitLegend);

  const qldAirCtrl = makeQldLayerButton("airQuality", "Air Quality", "QLD DESI Live Stations", "#10b981");
  const qldEmergenciesCtrl = makeQldLayerButton("emergencies", "Incidents & Warnings", "QFD Fire · BOM QLD", "#f97316");
  const qldPlanningCtrl = makeQldLayerButton("planning", "QLD Planning", "Gazetted SDAs & PDAs", "#f59e0b");

  const qldLayerControls: Readonly<
    Record<QldLayerKey, { readonly btn: HTMLButtonElement; readonly badge: HTMLElement; readonly sub: HTMLElement }>
  > = {
    transit: qldTransitCtrl,
    airQuality: qldAirCtrl,
    emergencies: qldEmergenciesCtrl,
    planning: qldPlanningCtrl,
  };
  qldLayersCard.append(qldLayerList);

  // Live BOM Warnings & Active QFD Incidents List (shown inside drawer when emergencies active or warnings exist)
  const qldWarningsCard = createTextElement("div", "pg-card");
  qldWarningsCard.id = "pg-qld-warnings-card";
  qldWarningsCard.hidden = true;
  const qldWarningsHead = createTextElement("span", "pg-telemetry-label", "BOM QLD Warnings & Active Incidents");
  const qldWarningsList = createTextElement("div", "pg-qld-warnings-list");
  qldWarningsCard.append(qldWarningsHead, qldWarningsList);

  const qldAttribNote = createTextElement(
    "div",
    "pg-qld-attrib",
    "Public Open Data: CC BY 4.0 Queensland Government (TransLink, DESI, QFD, Spatial Info QLD), AEMO & BOM.",
  );

  qldBody.append(qldPresetCard, qldGridBar, qldLayersCard, qldWarningsCard, qldAttribNote);
  qldDrawer.append(qldHead, qldBody);

  // 12. Local Teleop Cockpit (/globe ONLY)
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

  // 13. Accessible Search Modal (searches ALL 25 Solar System bodies AND Earth/Moon/Mars 4D records!)
  const modalBackdrop = createTextElement("div", "pg-modal-backdrop");
  modalBackdrop.id = "hud-search-backdrop";
  modalBackdrop.hidden = true;

  const searchModal = createTextElement("div", "pg-modal");
  searchModal.id = "hud-search-modal";
  searchModal.setAttribute("role", "dialog");
  searchModal.setAttribute("aria-modal", "true");
  searchModal.setAttribute("aria-labelledby", "pg-search-modal-title");

  const searchHead = createTextElement("div", "pg-drawer-head");
  const searchTitle = createTextElement("h2", "pg-drawer-title", "Search PACT System (4D)");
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
  searchInput.placeholder = "Search planets, moons, Voyager 1, craters, statutes, axioms...";
  searchInput.setAttribute("aria-label", "Search Solar System bodies and 4D records");
  const searchResults = createTextElement("div", "pg-modal-results");
  searchInputWrap.append(searchInput);
  searchModal.append(searchHead, searchInputWrap, searchResults);
  modalBackdrop.append(searchModal);

  document.body.append(
    brandBar,
    modePill,
    topRight,
    bottomLeft,
    solarDock,
    zoomBadge,
    mobileBar,
    mobileZoom,
    solarInspector,
    datePopover,
    axiomsDrawer,
    detailDrawer,
    qldDrawer,
    teleopDrawer,
    modalBackdrop,
  );

  // --- UI Synchronization ---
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

  function syncLayerButtons(): void {
    for (const key of ["flights", "energy", "earth", "orbits"] as const) {
      const btn = layerButtonMap[key];
      const on = activeLayers.has(key);
      btn.setAttribute("aria-pressed", String(on));
      btn.classList.toggle("pg-btn-active", on);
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

  function syncContextualHud(): void {
    const isNearEarth = nearSurfaceBody === "earth";
    document.body.dataset["body"] = nearSurfaceBody ?? (activeFocusBodyId === "sun" ? "system" : activeFocusBodyId);

    for (const [id, btn] of quickFocusButtons.entries()) {
      const active = activeFocusBodyId === id;
      btn.setAttribute("aria-pressed", String(active));
      btn.classList.toggle("pg-btn-active", active);
    }
    if (solarJumpSelect.value !== activeFocusBodyId) {
      solarJumpSelect.value = activeFocusBodyId;
    }

    for (const ctrl of earthSurfaceControls) {
      ctrl.hidden = !isNearEarth;
    }
    btnSolarOrbits.hidden = isNearEarth;
    btnDeepSky.hidden = isNearEarth;
    btnSunLive.hidden = activeFocusBodyId !== "sun" || nearSurfaceBody !== null;
    syncLiveSunButtonUi();
    btnRadar.setAttribute("aria-pressed", String(radarEnabled));
    btnRadar.classList.toggle("pg-btn-active", radarEnabled);
    btnDeepSky.setAttribute("aria-pressed", String(deepSkyVisible));
    btnDeepSky.classList.toggle("pg-btn-active", deepSkyVisible);
    btnTrueScale.setAttribute("aria-pressed", String(trueScaleOn));
    btnTrueScale.dataset["trueScale"] = trueScaleOn ? "on" : "off";
    btnTrueScale.classList.toggle("pg-btn-active", trueScaleOn);
    document.body.dataset["trueScale"] = trueScaleOn ? "on" : "off";
    document.body.dataset["radar"] = radarEnabled ? "on" : "off";

    modeBadge.textContent = lastModeBadgeText;
    modeBadge.className = lastModeBadgeClass;

    const activeGraph = getActiveGraphForBody(nearSurfaceBody ?? "earth");
    const axiomCount = activeGraph?.snapshot.universalAxioms.length ?? 0;
    btnAxioms.textContent = `Axioms (${axiomCount})`;
    if (activeGraph) {
      renderAxiomsList(activeGraph.snapshot.universalAxioms, activeGraph.metadata);
    }

    syncSpaceWeatherUi();
    syncLayerButtons();
    syncBasemapButtons();
    btnSubsolar.setAttribute("aria-pressed", String(subsolarSpotlightOn));
    btnSubsolar.classList.toggle("pg-btn-active", subsolarSpotlightOn);
  }

  function syncPanels(): void {
    const isNarrow = window.innerWidth < 1120;
    // REQ-PG-UX-001: bottom dock hides automatically whenever Teleop Cockpit opens!
    solarDock.hidden = teleopOpen;
    teleopDrawer.hidden = !teleopOpen;
    datePopover.hidden = !datePopoverOpen;
    axiomsDrawer.hidden = !axiomsOpen || (isNarrow && (teleopOpen || datePopoverOpen));
    detailDrawer.hidden = !detailOpen || (isNarrow && (teleopOpen || datePopoverOpen));
    qldDrawer.hidden =
      !qldDrawerOpen || detailOpen || axiomsOpen || datePopoverOpen || (isNarrow && (teleopOpen || solarInspectorOpen));
    solarInspector.hidden = !solarInspectorOpen || teleopOpen || (isNarrow && (datePopoverOpen || qldDrawerOpen));
    modalBackdrop.hidden = !searchOpen;

    btnTeleop.setAttribute("aria-pressed", String(teleopOpen));
    btnAxioms.setAttribute("aria-pressed", String(axiomsOpen));
    btnDateDesktop.setAttribute("aria-pressed", String(datePopoverOpen));
    btnMobileTeleop.setAttribute("aria-pressed", String(teleopOpen));
    btnQldPill.setAttribute("aria-pressed", String(qldDrawerOpen));
    btnQldPill.classList.toggle("pg-btn-active", qldDrawerOpen);
  }

  function closeAllFloating(): void {
    axiomsOpen = false;
    detailOpen = false;
    detailMode = "none";
    datePopoverOpen = false;
    solarInspectorOpen = false;
    qldDrawerOpen = false;
  }

  // --- POV & Teleop Timers ---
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
    if (failedUrl) {
      applyPovState(stepPovCameraPollState(povState, { type: "error", cameraUrl: failedUrl }));
    }
  });
  btnPovRetry.addEventListener("click", () => {
    applyPovState(stepPovCameraPollState(povState, { type: "retry" }));
  });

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
    if (heldDriveKeys.has("KeyW") || heldDriveKeys.has("ArrowUp")) forward = 1;
    else if (heldDriveKeys.has("KeyS") || heldDriveKeys.has("ArrowDown")) forward = -1;
    if (heldDriveKeys.has("KeyA") || heldDriveKeys.has("ArrowLeft")) yaw = 1;
    else if (heldDriveKeys.has("KeyD") || heldDriveKeys.has("ArrowRight")) yaw = -1;
    if (heldDriveKeys.has("KeyQ")) strafe = 1;
    else if (heldDriveKeys.has("KeyE")) strafe = -1;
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

    twinController?.setTeleopMarker({
      lon: teleopState.lon,
      lat: teleopState.lat,
      visible: teleopOpen,
    });

    if (driveEnabled && driveHeartbeatTimer === null) {
      startDriveHeartbeat();
    } else if (!driveEnabled && driveHeartbeatTimer !== null) {
      stopDriveHeartbeat();
    }
  }

  function startDriveHeartbeat(): void {
    stopDriveHeartbeat();
    if (!canSendDriveHeartbeat(teleopState)) return;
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
      const wsToClose = teleopWs;
      closingSockets.add(wsToClose);
      try {
        wsToClose.close();
      } catch {
        if (teleopWs === wsToClose) teleopWs = null;
      }
    }
    bridgeStatus.textContent = "Bridge: ws://127.0.0.1:8765 (disconnected)";
    btnBridgeToggle.textContent = "Connect Loopback Bridge";
    syncTeleopUi();
  }

  // --- Axioms, Entity & Energy Drawers ---
  const LEAN_DOMAIN_SECTIONS: readonly { readonly domain: LeanProofDomain; readonly label: string }[] = [
    { domain: "orbital", label: "Orbital Mechanics" },
    { domain: "frames", label: "Reference Frames & Subsolar Geometry" },
    { domain: "causality", label: "Relativity & PACT §25 Causality" },
    { domain: "foundation", label: "Foundation: Intervals & SI-2019 Units" },
  ];

  function formatLeanBadgeText(manifest: LeanProofSuiteManifest): string {
    const shortVer = manifest.leanVersion.endsWith(".0")
      ? manifest.leanVersion.slice(0, -2)
      : manifest.leanVersion;
    return `Lean ${shortVer} · ${manifest.verifiedTheorems}/${manifest.totalTheorems} Verified · ${manifest.sorryCount} sorry`;
  }

  function isLeanProofManifestPayload(value: unknown): value is LeanProofSuiteManifest {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return false;
    }
    const candidate = value as Partial<LeanProofSuiteManifest>;
    return (
      candidate.suite === "PactSolarPhysics" &&
      typeof candidate.leanVersion === "string" &&
      typeof candidate.totalTheorems === "number" &&
      typeof candidate.verifiedTheorems === "number" &&
      candidate.sorryCount === 0 &&
      Array.isArray(candidate.theorems)
    );
  }

  function ensureLeanProofsLoaded(): void {
    if (leanProofsFetched || leanProofsLoading) {
      return;
    }
    leanProofsLoading = true;
    void fetch("/api/globe/proofs", { headers: { Accept: "application/json" } })
      .then(async (res) => {
        if (!res.ok) return;
        const parsed: unknown = await res.json();
        if (isLeanProofManifestPayload(parsed)) {
          leanProofManifest = parsed;
          leanProofsFetched = true;
          renderAxiomsList(lastAxiomsNodes, lastAxiomsMeta);
        }
      })
      .catch(() => {
        // Keep compiled manifest fallback on transient offline/network error
      })
      .finally(() => {
        leanProofsLoading = false;
      });
  }

  function buildLeanProofsSection(manifest: LeanProofSuiteManifest): HTMLElement {
    const section = createTextElement("section", "pg-proofs-section");
    section.id = "pg-lean-proofs-section";
    section.setAttribute("aria-label", "Machine-checked Lean 4 physics proofs");

    if (manifest.pactPhysics) {
      section.append(buildPactPhysicsProofsSection(manifest.pactPhysics));
    }

    const headRow = createTextElement("div", "pg-proofs-head");
    headRow.append(createTextElement("strong", "pg-proofs-heading", "PactSolarPhysics · Orbital & Causality Proofs"));
    const verifiedBadge = createTextElement("span", "pg-badge pg-badge-lean", formatLeanBadgeText(manifest));
    verifiedBadge.id = "pg-lean-verified-badge";
    headRow.append(verifiedBadge);

    const kernelMeta = createTextElement(
      "div",
      "pg-meta-row pg-proofs-meta",
      `Stdlib-only kernel · ${manifest.allowedAxioms.join(", ")} · ${manifest.nativeDecideCount} native_decide`,
    );
    section.append(headRow, kernelMeta);

    const byDomain = new Map<LeanProofDomain, LeanProofTheoremEntry[]>();
    for (const thm of manifest.theorems) {
      const list = byDomain.get(thm.domain);
      if (list) {
        list.push(thm);
      } else {
        byDomain.set(thm.domain, [thm]);
      }
    }

    for (const grp of LEAN_DOMAIN_SECTIONS) {
      const items = byDomain.get(grp.domain) ?? [];
      if (items.length === 0) continue;

      const details = document.createElement("details");
      details.className = "pg-proof-group";
      details.dataset["proofDomain"] = grp.domain;
      if (grp.domain === "causality") {
        details.open = true;
      }

      const summary = document.createElement("summary");
      summary.className = "pg-proof-summary";
      summary.append(
        createTextElement("span", undefined, grp.label),
        createTextElement("span", "pg-badge pg-badge-lean-count", `${items.length}/${items.length}`),
      );
      details.append(summary);

      const list = createTextElement("ul", "pg-proof-list");
      for (const thm of items) {
        const li = createTextElement("li", "pg-proof-item");
        const topLine = createTextElement("div", "pg-proof-item-head");
        topLine.append(
          createTextElement("span", "pg-proof-check", "✓"),
          createTextElement("code", "pg-proof-name", thm.theoremName),
        );
        const stmt = createTextElement("p", "pg-proof-statement", thm.physicalLawStatement);
        const srcPath = createTextElement(
          "div",
          "pg-proof-path",
          `${thm.module} · ${thm.leanFilePath.replace(/^globe\/proofs\//, "")}`,
        );
        li.append(topLine, stmt, srcPath);
        list.append(li);
      }
      details.append(list);
      section.append(details);
    }

    return section;
  }

  function renderAxiomsList(
    axioms: readonly ProjectedNode4D[],
    metadata: Readonly<Record<string, GraphMetaEntry>>,
  ): void {
    lastAxiomsNodes = axioms;
    lastAxiomsMeta = metadata;
    axiomsBody.replaceChildren();
    if (axioms.length === 0) {
      axiomsBody.append(createTextElement("div", "pg-meta-row", "No universal axioms visible for current filter."));
    } else {
      for (const ax of axioms) {
        const meta = Object.hasOwn(metadata, ax.id) ? metadata[ax.id] : undefined;
        const cardBtn = createTextElement("button", "pg-card-btn");
        cardBtn.type = "button";
        const metaRow = createTextElement("span", "pg-meta-row");
        metaRow.append(createTextElement("span", undefined, `${ax.badge.toUpperCase()} · Z=${ax.z} · Placeless`));
        const proofCount = meta?.leanProofIds?.length ?? 0;
        if (proofCount > 0) {
          metaRow.append(createTextElement("span", "pg-badge pg-badge-lean", `Lean 4 · ${proofCount} proofs`));
        }
        cardBtn.append(
          createTextElement("strong", undefined, meta?.title ?? ax.id),
          metaRow,
        );
        cardBtn.addEventListener("click", () => showEntityDetail(ax, meta));
        axiomsBody.append(cardBtn);
      }
    }
    axiomsBody.append(buildLeanProofsSection(leanProofManifest));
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
        ? `Authority: ${node.authorityHq.body} (${node.authorityHq.city})`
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

    if (meta?.leanProofIds && meta.leanProofIds.length > 0) {
      const byId = new Map<string, LeanProofTheoremEntry | PactPhysicsTheoremEntry>(
        leanProofManifest.theorems.map((t) => [t.id, t]),
      );
      if (leanProofManifest.pactPhysics) {
        for (const t of leanProofManifest.pactPhysics.theorems) {
          byId.set(t.id, t);
        }
      }
      const linked = meta.leanProofIds
        .map((id) => byId.get(id))
        .filter((item): item is LeanProofTheoremEntry | PactPhysicsTheoremEntry => item !== undefined);
      if (linked.length > 0) {
        const proofCard = createTextElement("div", "pg-card pg-proof-linked-card");
        const proofHead = createTextElement("div", "pg-proofs-head");
        proofHead.append(
          createTextElement("strong", "pg-proofs-heading", "Linked Lean 4 Proofs"),
          createTextElement(
            "span",
            "pg-badge pg-badge-lean",
            `${linked.length} verified · 0 sorry`,
          ),
        );
        const list = createTextElement("ul", "pg-proof-list");
        for (const thm of linked) {
          const li = createTextElement("li", "pg-proof-item");
          const topLine = createTextElement("div", "pg-proof-item-head");
          topLine.append(
            createTextElement("span", "pg-proof-check", "✓"),
            createTextElement("code", "pg-proof-name", thm.theoremName),
          );
          li.append(topLine, createTextElement("p", "pg-proof-statement", thm.physicalLawStatement));
          list.append(li);
        }
        proofCard.append(proofHead, list);
        detailBody.append(proofCard);
      }
    }

    axiomsOpen = false;
    datePopoverOpen = false;
    detailOpen = true;
    detailMode = "entity";
    syncPanels();
  }

  function showSimpleFeatureDetail(feature: TwinPickedFeature): void {
    if (feature.node) {
      showEntityDetail(feature.node, feature.meta);
      return;
    }
    if (feature.kind === "energy" && lastEnergyPayload) {
      showEnergyPanel(lastEnergyPayload);
      return;
    }
    if (feature.kind === "subsolar") {
      renderSubsolarInspector(true);
      return;
    }
    if (feature.kind === "deep-sky") {
      const target = deepSkyTargets.find((t) => t.id === feature.id);
      if (target) {
        renderDeepSkyInspector(target, true);
        return;
      }
    }
    if (feature.kind === "satellite") {
      activeSatelliteDetailId = feature.id;
      showSatelliteDetailCard(feature);
      return;
    }
    activeSatelliteDetailId = null;
    detailBody.replaceChildren();
    detailTitle.textContent = feature.title;
    const card = createTextElement("div", "pg-card");
    const kindLabel =
      feature.kind === "qld-transit"
        ? "SEQ TRANSIT"
        : feature.kind === "qld-air"
          ? "QLD AIR QUALITY"
          : feature.kind === "qld-incident"
            ? "QLD INCIDENT"
            : feature.kind === "qld-energy"
              ? "QLD1 ENERGY"
              : feature.kind.toUpperCase();
    card.append(
      createTextElement("span", "pg-badge pg-badge-live", kindLabel),
      createTextElement("div", "pg-meta-row", feature.subtitle ?? "Live PACT Digital Twin telemetry item."),
    );
    const props = feature.properties;
    if (props) {
      if (feature.kind === "qld-air") {
        const grid = createTextElement("div", "pg-telemetry-grid");
        const airRows: readonly [string, string][] = [
          ["AQI", typeof props["aqi"] === "number" ? String(Math.round(props["aqi"])) : "—"],
          ["Category", String(props["category"] ?? "Observed")],
          ["PM2.5", typeof props["pm25"] === "number" ? `${props["pm25"].toFixed(1)} µg/m³` : "—"],
          ["Ozone (O₃)", typeof props["ozone"] === "number" ? `${props["ozone"].toFixed(3)} ppm` : "—"],
          ["PM10", typeof props["pm10"] === "number" ? `${props["pm10"].toFixed(1)} µg/m³` : "—"],
          ["NO₂", typeof props["no2"] === "number" ? `${props["no2"].toFixed(3)} ppm` : "—"],
        ];
        for (const [lbl, val] of airRows) {
          const c = createTextElement("div", "pg-telemetry-cell");
          c.append(createTextElement("span", "pg-telemetry-label", lbl), createTextElement("span", "pg-telemetry-value", val));
          grid.append(c);
        }
        card.append(grid);
      } else if (feature.kind === "qld-transit") {
        const grid = createTextElement("div", "pg-telemetry-grid");
        const transitRows: readonly [string, string][] = [
          ["Mode", String(props["mode"] ?? "bus").toUpperCase()],
          ["Route", String(props["routeId"] || "—")],
          ["Vehicle", String(props["label"] ?? feature.id)],
          [
            "Speed",
            typeof props["speedKmh"] === "number" ? `${Math.round(props["speedKmh"])} km/h` : "—",
          ],
          [
            "Bearing",
            typeof props["bearingDeg"] === "number" ? `${Math.round(props["bearingDeg"])}°` : "—",
          ],
          [
            "Position",
            typeof feature.lat === "number" && typeof feature.lon === "number"
              ? `${feature.lat.toFixed(4)}, ${feature.lon.toFixed(4)}`
              : "—",
          ],
        ];
        for (const [lbl, val] of transitRows) {
          const c = createTextElement("div", "pg-telemetry-cell");
          c.append(createTextElement("span", "pg-telemetry-label", lbl), createTextElement("span", "pg-telemetry-value", val));
          grid.append(c);
        }
        card.append(grid);
      } else if (feature.kind === "qld-incident") {
        if (typeof props["updatedAt"] === "string" && props["updatedAt"]) {
          card.append(createTextElement("div", "pg-meta-row", `Updated: ${props["updatedAt"]}`));
        }
        if (typeof props["sourceUrl"] === "string" && validateExternalEntityUrl(props["sourceUrl"])) {
          const link = document.createElement("a");
          link.className = "pg-link";
          link.href = props["sourceUrl"];
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          link.textContent = "Open Official Queensland Alert ->";
          card.append(link);
        }
      }
    }
    if (qldDrawerOpen) {
      const btnBackQld = createTextElement("button", "pg-btn pg-btn-compact", "<- Back to QLD Live");
      btnBackQld.type = "button";
      btnBackQld.addEventListener("click", () => {
        detailOpen = false;
        detailMode = "none";
        syncPanels();
      });
      card.append(btnBackQld);
    }
    detailBody.append(card);
    axiomsOpen = false;
    datePopoverOpen = false;
    detailOpen = true;
    detailMode = "entity";
    syncPanels();
  }

  function showSatelliteDetailCard(feature: TwinPickedFeature): void {
    detailBody.replaceChildren();
    detailTitle.textContent = feature.title;
    const props = feature.properties ?? {};
    const satMode = props["mode"] === "live" || props["mode"] === "degraded" ? String(props["mode"]) : "reference";
    const card = createTextElement("div", "pg-card");
    const badgeRow = createTextElement("div", "pg-meta-row");
    badgeRow.append(
      createTextElement(
        "span",
        satMode === "live" ? "pg-badge pg-badge-live" : satMode === "degraded" ? "pg-badge pg-badge-degraded" : "pg-badge pg-badge-reference",
        satMode === "live" ? "LIVE SGP4" : satMode.toUpperCase(),
      ),
      createTextElement("span", "pg-badge", String(props["category"] ?? "ORBITAL").toUpperCase()),
    );
    if (typeof props["orbitRegime"] === "string" && props["orbitRegime"]) {
      badgeRow.append(createTextElement("span", "pg-badge", props["orbitRegime"].toUpperCase()));
    }
    if (typeof props["noradId"] === "number" && Number.isFinite(props["noradId"])) {
      badgeRow.append(createTextElement("span", "pg-badge", `NORAD #${Math.round(props["noradId"])}`));
    }
    card.append(badgeRow);

    const altKm = typeof props["altitudeKm"] === "number" && Number.isFinite(props["altitudeKm"]) ? props["altitudeKm"] : null;
    const velKms = typeof props["velocityKms"] === "number" && Number.isFinite(props["velocityKms"]) ? props["velocityKms"] : null;
    const incDeg = typeof props["inclinationDeg"] === "number" && Number.isFinite(props["inclinationDeg"]) ? props["inclinationDeg"] : null;
    const periodMin = typeof props["periodMinutes"] === "number" && Number.isFinite(props["periodMinutes"]) ? props["periodMinutes"] : null;
    const lat = typeof feature.lat === "number" && Number.isFinite(feature.lat) ? feature.lat : null;
    const lon = typeof feature.lon === "number" && Number.isFinite(feature.lon) ? feature.lon : null;

    const grid = createTextElement("div", "pg-telemetry-grid");
    const satRows: readonly [string, string][] = [
      ["Altitude", altKm !== null ? `${altKm >= 1000 ? Math.round(altKm).toLocaleString("en-US") : altKm.toFixed(1)} km` : "—"],
      ["Orbital Speed", velKms !== null ? `${velKms.toFixed(2)} km/s` : "—"],
      ["Inclination", incDeg !== null ? `${incDeg.toFixed(2)}°` : "—"],
      ["Orbital Period", periodMin !== null ? `${periodMin.toFixed(1)} min` : "—"],
      ["Ground Track", lat !== null && lon !== null ? formatGroundLatLon(lat, lon) : "—"],
      ["Refresh", "Live · 10 s SGP4"],
    ];
    for (const [lbl, val] of satRows) {
      const c = createTextElement("div", "pg-telemetry-cell");
      c.append(createTextElement("span", "pg-telemetry-label", lbl), createTextElement("span", "pg-telemetry-value", val));
      grid.append(c);
    }
    card.append(grid);

    if (lat !== null && lon !== null) {
      const btnCenterSat = createTextElement("button", "pg-btn pg-btn-compact", "Center on Ground Track");
      btnCenterSat.type = "button";
      btnCenterSat.addEventListener("click", () => {
        const viewAlt = altKm !== null && altKm > 5_000 ? 18_000 : 4_800;
        twinController?.flyToLatLon("earth", lon, lat, viewAlt, 850);
      });
      card.append(btnCenterSat);
    }

    detailBody.append(card);
    axiomsOpen = false;
    datePopoverOpen = false;
    detailOpen = true;
    detailMode = "entity";
    syncPanels();
  }

  function renderDeepSkyInspector(target: DeepSkyTargetItem, openPanel: boolean): void {
    solarInspectorMode = "deepsky";
    selectedDeepSkyId = target.id;
    inspectorRenderedBodyId = null;
    clearLiveSunInspectorRefs();
    clearSubsolarInspectorRefs();
    solarInspectorSwatch.style.background = "#e879f9";
    solarInspectorTitle.textContent = target.name;
    solarInspectorBody.replaceChildren();

    const headerCard = createTextElement("div", "pg-card");
    const badgeRow = createTextElement("div", "pg-meta-row");
    badgeRow.append(
      createTextElement("span", "pg-badge pg-badge-deepsky", "ROMAN FIRST LIGHT"),
      createTextElement("span", "pg-badge pg-badge-system", target.releaseDate),
      createTextElement("span", "pg-badge", "AGU 2026"),
    );
    headerCard.append(badgeRow, createTextElement("div", "pg-meta-row", target.summary));

    const grid = createTextElement("div", "pg-telemetry-grid");
    const rows: readonly [string, string][] = [
      ["J2000 RA", formatRightAscension(target.raDeg)],
      ["J2000 Dec", formatDeclination(target.decDeg)],
      ["Constellation", target.constellation],
      ["Distance", target.distanceLabel],
    ];
    for (const [lbl, val] of rows) {
      const cell = createTextElement("div", "pg-telemetry-cell");
      cell.append(createTextElement("span", "pg-telemetry-label", lbl), createTextElement("span", "pg-telemetry-value", val));
      grid.append(cell);
    }

    const actionsCard = createTextElement("div", "pg-card");
    const actionRow = createTextElement("div", "pg-subsolar-actions");
    const btnCenterSky = createTextElement("button", "pg-btn pg-btn-compact", "Center Sky Direction");
    btnCenterSky.type = "button";
    btnCenterSky.addEventListener("click", () => {
      twinController?.lookAtDeepSkyTarget(target.id);
    });
    const btnFlyRoman = createTextElement("button", "pg-btn pg-btn-compact", "Fly to Roman (L2)");
    btnFlyRoman.type = "button";
    btnFlyRoman.addEventListener("click", () => {
      if (getSolarBodyMetadata("roman")) {
        twinController?.flyToBody("roman");
      } else {
        twinController?.flyToBody("jwst");
      }
    });
    actionRow.append(btnCenterSky, btnFlyRoman);
    actionsCard.append(actionRow);

    if (target.nasaGalleryUrl && validateExternalEntityUrl(target.nasaGalleryUrl)) {
      const link = document.createElement("a");
      link.className = "pg-link";
      link.href = target.nasaGalleryUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "Open NASA Roman First-Light Gallery ->";
      actionsCard.append(link);
    }

    const targetsCard = createTextElement("div", "pg-card");
    targetsCard.append(createTextElement("span", "pg-telemetry-label", "Dec 7, 2026 First-Light Targets (4)"));
    const chipRow = createTextElement("div", "pg-chip-row");
    for (const item of deepSkyTargets) {
      const chip = createTextElement(
        "button",
        item.id === target.id ? "pg-btn pg-btn-compact pg-btn-active" : "pg-btn pg-btn-compact",
        item.shortLabel,
      );
      chip.type = "button";
      chip.addEventListener("click", () => {
        twinController?.lookAtDeepSkyTarget(item.id);
        renderDeepSkyInspector(item, true);
      });
      chipRow.append(chip);
    }
    targetsCard.append(chipRow);

    solarInspectorBody.append(headerCard, grid, actionsCard, targetsCard);
    if (openPanel) {
      solarInspectorOpen = true;
      datePopoverOpen = false;
      syncPanels();
    }
  }

  function showGeoJsonFeatureDetail(event: FeatureSelectEvent): void {
    const props = event.properties;
    detailBody.replaceChildren();
    const title = typeof props["name"] === "string" && props["name"] ? props["name"] : (event.featureId ?? event.layerId);
    detailTitle.textContent = title;
    const card = createTextElement("div", "pg-card");
    const zoneLabel =
      typeof props["zoneLabel"] === "string"
        ? props["zoneLabel"]
        : typeof props["zoneType"] === "string"
          ? props["zoneType"]
          : "QLD Planning Zone";
    const badgeRow = createTextElement("div", "pg-meta-row");
    badgeRow.append(
      createTextElement("span", "pg-badge pg-badge-live", zoneLabel),
      createTextElement("span", "pg-badge", String(props["status"] ?? "Gazetted")),
    );
    card.append(badgeRow);
    const grid = createTextElement("div", "pg-telemetry-grid");
    const planningRows: readonly [string, string][] = [
      ["Zone Type", String(props["zoneType"] ?? "SDA/PDA")],
      ["LGA", typeof props["lgaName"] === "string" && props["lgaName"] ? props["lgaName"] : "Queensland"],
      [
        "Area",
        typeof props["areaHa"] === "number" && Number.isFinite(props["areaHa"])
          ? `${Math.round(props["areaHa"]).toLocaleString("en-US")} ha`
          : "—",
      ],
      [
        "Gazetted",
        typeof props["gazettedDate"] === "string" && props["gazettedDate"] ? props["gazettedDate"].slice(0, 10) : "Gazetted",
      ],
    ];
    for (const [lbl, val] of planningRows) {
      const c = createTextElement("div", "pg-telemetry-cell");
      c.append(createTextElement("span", "pg-telemetry-label", lbl), createTextElement("span", "pg-telemetry-value", val));
      grid.append(c);
    }
    card.append(grid);
    if (typeof props["attribution"] === "string" && props["attribution"]) {
      card.append(createTextElement("div", "pg-qld-attrib", `Source: ${props["attribution"]}`));
    }
    if (qldDrawerOpen) {
      const btnBackQld = createTextElement("button", "pg-btn pg-btn-compact", "<- Back to QLD Live");
      btnBackQld.type = "button";
      btnBackQld.addEventListener("click", () => {
        detailOpen = false;
        detailMode = "none";
        syncPanels();
      });
      card.append(btnBackQld);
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

  // --- Body, Space Weather & Subsolar Point Inspector ---
  let inspectorRenderedBodyId: string | null = null;
  let inspectorHelioValue: HTMLElement | null = null;
  let inspectorEarthDistValue: HTMLElement | null = null;
  let inspectorLightTimeValue: HTMLElement | null = null;
  let inspectorVelocityValue: HTMLElement | null = null;
  let inspectorCoordsLine: HTMLElement | null = null;
  let inspectorLiveSunReadout: HTMLElement | null = null;
  let inspectorLiveSunFrames: HTMLElement | null = null;
  let inspectorLiveSunHemisphereView: HTMLElement | null = null;
  let weatherLiveSunValue: HTMLElement | null = null;
  const inspectorLiveSunChips = new Map<LiveSunChannel, HTMLButtonElement>();
  const inspectorSunHemisphereBtns = new Map<LiveSunHemisphereSide, HTMLButtonElement>();

  function clearLiveSunInspectorRefs(): void {
    inspectorLiveSunReadout = null;
    inspectorLiveSunFrames = null;
    inspectorLiveSunHemisphereView = null;
    weatherLiveSunValue = null;
    inspectorLiveSunChips.clear();
    inspectorSunHemisphereBtns.clear();
  }

  function syncLiveSunButtonUi(): void {
    const ch = liveSunState.channel;
    btnSunLive.textContent = formatLiveSunButtonLabel(ch);
    btnSunLive.dataset["sunChannel"] = ch;
    btnSunLive.setAttribute("aria-pressed", String(ch !== "off"));
    btnSunLive.classList.toggle("pg-btn-active", ch !== "off");
    btnSunLive.title = `${formatLiveSunReadout(liveSunState)} · ${LIVE_SUN_HEMISPHERE_NOTICE}`;
    document.body.dataset["sunChannel"] = ch;
    document.body.dataset["sunHemisphere"] = sunCameraHemisphere;

    const readout = formatLiveSunReadout(liveSunState);
    if (inspectorLiveSunReadout) {
      inspectorLiveSunReadout.textContent = readout;
    }
    if (inspectorLiveSunFrames) {
      inspectorLiveSunFrames.textContent =
        ch === "off"
          ? "Procedural photosphere"
          : liveSunState.totalFrames > 0
            ? `${liveSunState.loadedFrames}/${liveSunState.totalFrames} live frames`
            : liveSunState.mode === "loading"
              ? "Connecting to NOAA SWPC..."
              : "Procedural fallback";
    }
    if (inspectorLiveSunHemisphereView) {
      inspectorLiveSunHemisphereView.textContent = formatSunHemisphereViewLabel(
        sunCameraHemisphere,
        ch,
        sunSubEarthLatDeg,
        liveSunState.mode,
      );
    }
    for (const [chipCh, chipBtn] of inspectorLiveSunChips.entries()) {
      const active = chipCh === ch;
      chipBtn.classList.toggle("pg-btn-active", active);
      chipBtn.setAttribute("aria-pressed", String(active));
    }
    for (const [side, sideBtn] of inspectorSunHemisphereBtns.entries()) {
      const active = side === sunCameraHemisphere;
      sideBtn.classList.toggle("pg-btn-active", active);
      sideBtn.setAttribute("aria-pressed", String(active));
    }
    if (weatherLiveSunValue) {
      weatherLiveSunValue.textContent = readout;
    }
  }

  let subsolarLatVal: HTMLElement | null = null;
  let subsolarLonVal: HTMLElement | null = null;
  let subsolarDistVal: HTMLElement | null = null;
  let subsolarSpeedVal: HTMLElement | null = null;
  let subsolarPaintStatusEl: HTMLElement | null = null;
  let subsolarTrackBtn: HTMLButtonElement | null = null;
  let subsolarPaintBtn: HTMLButtonElement | null = null;

  function formatSubsolarLat(latDeg: number): string {
    return `${Math.abs(latDeg).toFixed(2)}° ${latDeg >= 0 ? "N" : "S"}`;
  }

  function formatSubsolarLon(lonDeg: number): string {
    return `${Math.abs(lonDeg).toFixed(2)}° ${lonDeg >= 0 ? "E" : "W"}`;
  }

  function syncSubsolarInspectorValues(): void {
    const sub = latestSubsolarState ?? twinController?.getSubsolarPoint() ?? null;
    if (sub && subsolarLatVal && subsolarLonVal && subsolarDistVal && subsolarSpeedVal) {
      subsolarLatVal.textContent = formatSubsolarLat(sub.latDeg);
      subsolarLonVal.textContent = formatSubsolarLon(sub.lonDeg);
      subsolarDistVal.textContent = `${(sub.surfaceDistanceToSunKm / 1_000_000).toFixed(2)} Mkm`;
      subsolarSpeedVal.textContent = `${Math.round(sub.groundSpeedKmh).toLocaleString("en-US")} km/h`;
    }
    if (subsolarTrackBtn) {
      subsolarTrackBtn.setAttribute("aria-pressed", String(subsolarTrackingOn));
      subsolarTrackBtn.classList.toggle("pg-btn-active", subsolarTrackingOn);
      subsolarTrackBtn.textContent = subsolarTrackingOn ? "Tracking On" : "Track Spotlight";
    }
    if (subsolarPaintBtn) {
      subsolarPaintBtn.setAttribute("aria-pressed", String(subsolarPaintOn));
      subsolarPaintBtn.classList.toggle("pg-btn-active", subsolarPaintOn);
      subsolarPaintBtn.textContent = subsolarPaintOn ? "Paint Path: ON" : "Paint Path";
    }
    if (subsolarPaintStatusEl) {
      if (!subsolarPaintOn || subsolarTrailCount === 0) {
        subsolarPaintStatusEl.textContent =
          "Surface Paint: OFF — toggle Paint Path or Paint 1 Yr to trace golden solar exposure over Earth.";
      } else if (subsolarTrailIsYearSweep) {
        subsolarPaintStatusEl.textContent = `Surface Paint: ${subsolarTrailCount.toLocaleString("en-US")} pts · 1-Yr Solstice Dwell (±23.4°) & Equinox Sweep`;
      } else {
        subsolarPaintStatusEl.textContent = `Surface Paint: ${subsolarTrailCount.toLocaleString("en-US")} live pts (advance clock or Time Warp to sweep)`;
      }
    }
  }

  function renderSubsolarInspector(openPanel: boolean): void {
    const alreadySubsolar =
      solarInspectorMode === "subsolar" &&
      subsolarLatVal !== null &&
      subsolarLonVal !== null &&
      subsolarDistVal !== null &&
      subsolarSpeedVal !== null;
    if (alreadySubsolar) {
      syncSubsolarInspectorValues();
      if (openPanel && !solarInspectorOpen) {
        solarInspectorOpen = true;
        datePopoverOpen = false;
        syncPanels();
      }
      return;
    }

    solarInspectorMode = "subsolar";
    inspectorRenderedBodyId = null;
    clearLiveSunInspectorRefs();
    solarInspectorSwatch.style.background = "#fbbf24";
    solarInspectorTitle.textContent = "☀ Subsolar Point";
    solarInspectorBody.replaceChildren();

    const headerCard = createTextElement("div", "pg-card");
    const badgeRow = createTextElement("div", "pg-meta-row");
    badgeRow.append(
      createTextElement("span", "pg-badge pg-badge-system", "CLOSEST TO SUN"),
      createTextElement("span", "pg-badge pg-badge-live", "90° SOLAR ZENITH"),
    );
    headerCard.append(
      badgeRow,
      createTextElement(
        "div",
        "pg-meta-row",
        "Exact point on Earth's surface directly beneath the Sun where solar rays strike at 90° zenith.",
      ),
    );

    const grid = createTextElement("div", "pg-telemetry-grid");
    const makeCell = (label: string, id: string): HTMLElement => {
      const cell = createTextElement("div", "pg-telemetry-cell");
      cell.append(createTextElement("span", "pg-telemetry-label", label));
      const val = createTextElement("span", "pg-telemetry-value", "—");
      val.id = id;
      cell.append(val);
      grid.append(cell);
      return val;
    };
    subsolarLatVal = makeCell("Latitude", "pg-subsolar-lat");
    subsolarLonVal = makeCell("Longitude", "pg-subsolar-lon");
    subsolarDistVal = makeCell("Sun Distance", "pg-subsolar-dist");
    subsolarSpeedVal = makeCell("Ground Speed", "pg-subsolar-speed");

    const navCard = createTextElement("div", "pg-card");
    navCard.append(createTextElement("span", "pg-telemetry-label", "Spotlight Camera"));
    const navRow = createTextElement("div", "pg-subsolar-actions");
    const btnFly = createTextElement("button", "pg-btn pg-btn-compact pg-btn-primary", "Fly to Spotlight");
    btnFly.id = "pg-subsolar-fly-btn";
    btnFly.type = "button";
    btnFly.addEventListener("click", () => {
      if (!subsolarSpotlightOn) {
        subsolarSpotlightOn = true;
        twinController?.setSubsolarSpotlight(true);
        syncContextualHud();
      }
      twinController?.flyToSubsolar(900);
    });

    const btnTrack = createTextElement("button", "pg-btn pg-btn-compact", "Track Spotlight");
    btnTrack.id = "pg-subsolar-track-btn";
    btnTrack.type = "button";
    btnTrack.setAttribute("aria-pressed", String(subsolarTrackingOn));
    btnTrack.addEventListener("click", () => {
      subsolarTrackingOn = !subsolarTrackingOn;
      if (subsolarTrackingOn && !subsolarSpotlightOn) {
        subsolarSpotlightOn = true;
        twinController?.setSubsolarSpotlight(true);
        syncContextualHud();
      }
      twinController?.setSubsolarTracking(subsolarTrackingOn);
      syncSubsolarInspectorValues();
    });
    subsolarTrackBtn = btnTrack;
    navRow.append(btnFly, btnTrack);
    navCard.append(navRow);

    const paintCard = createTextElement("div", "pg-card");
    paintCard.append(createTextElement("span", "pg-telemetry-label", "Earth Surface Exposure Paint"));
    const paintRow = createTextElement("div", "pg-subsolar-actions");
    const btnPaint = createTextElement("button", "pg-btn pg-btn-compact", "Paint Path");
    btnPaint.id = "pg-subsolar-paint-btn";
    btnPaint.type = "button";
    btnPaint.setAttribute("aria-pressed", String(subsolarPaintOn));
    btnPaint.addEventListener("click", () => {
      subsolarPaintOn = !subsolarPaintOn;
      twinController?.setSubsolarPaintEnabled(subsolarPaintOn);
      subsolarTrailCount = twinController?.getSubsolarTrailCount() ?? 0;
      if (!subsolarPaintOn) {
        subsolarTrailIsYearSweep = false;
      }
      syncSubsolarInspectorValues();
    });
    subsolarPaintBtn = btnPaint;

    const btnPaintYear = createTextElement("button", "pg-btn pg-btn-compact pg-subsolar-pill-btn", "Paint 1 Yr");
    btnPaintYear.id = "pg-subsolar-paint-year-btn";
    btnPaintYear.type = "button";
    btnPaintYear.title = "Paint a full 365-day subsolar sweep across Earth showing solstice dwell bands along ±23.4°";
    btnPaintYear.addEventListener("click", () => {
      twinController?.paintSubsolarYear();
      subsolarPaintOn = true;
      subsolarTrailIsYearSweep = true;
      subsolarTrailCount = twinController?.getSubsolarTrailCount() ?? 3_650;
      syncSubsolarInspectorValues();
    });

    const btnClearPaint = createTextElement("button", "pg-btn pg-btn-compact", "Clear Paint");
    btnClearPaint.id = "pg-subsolar-clear-paint-btn";
    btnClearPaint.type = "button";
    btnClearPaint.addEventListener("click", () => {
      twinController?.clearSubsolarPaint();
      subsolarPaintOn = false;
      subsolarTrailIsYearSweep = false;
      subsolarTrailCount = 0;
      syncSubsolarInspectorValues();
    });
    paintRow.append(btnPaint, btnPaintYear, btnClearPaint);

    subsolarPaintStatusEl = createTextElement("div", "pg-meta-row", "");
    subsolarPaintStatusEl.id = "pg-subsolar-paint-status";
    paintCard.append(paintRow, subsolarPaintStatusEl);

    solarInspectorBody.append(headerCard, grid, navCard, paintCard);
    syncSubsolarInspectorValues();
    if (openPanel) {
      solarInspectorOpen = true;
      datePopoverOpen = false;
      syncPanels();
    }
  }

  function clearSubsolarInspectorRefs(): void {
    subsolarLatVal = null;
    subsolarLonVal = null;
    subsolarDistVal = null;
    subsolarSpeedVal = null;
    subsolarPaintStatusEl = null;
    subsolarTrackBtn = null;
    subsolarPaintBtn = null;
  }

  function renderSolarSpaceWeatherInspector(): void {
    solarInspectorMode = "weather";
    inspectorRenderedBodyId = null;
    clearLiveSunInspectorRefs();
    clearSubsolarInspectorRefs();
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

    const suviRow = createTextElement("div", "pg-meta-row", formatLiveSunReadout(liveSunState));
    suviRow.id = "pg-weather-live-sun-readout";
    weatherLiveSunValue = suviRow;
    statusCard.append(suviRow);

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
    if (
      inspectorRenderedBodyId === body.id &&
      inspectorHelioValue &&
      inspectorEarthDistValue &&
      inspectorLightTimeValue &&
      inspectorVelocityValue &&
      inspectorCoordsLine
    ) {
      inspectorHelioValue.textContent = formatHeliocentricAu(body.heliocentricAu);
      inspectorEarthDistValue.textContent = formatEarthDistance(body.earthDistanceAu, body.earthDistanceKm);
      inspectorLightTimeValue.textContent = `${formatLightTimeSeconds(body.oneWayLightSeconds)} (2c ${formatLightTimeSeconds(body.oneWayLightSeconds * 2)})`;
      inspectorVelocityValue.textContent = `${body.orbitalSpeedKms.toFixed(2)} km/s`;
      const parentSuffix =
        body.parentId && body.parentId !== "sun" && body.parentDistanceKm !== null
          ? ` · ${Math.round(body.parentDistanceKm).toLocaleString("en-US")} km from ${body.parentId}`
          : "";
      inspectorCoordsLine.textContent = `J2000 (${body.xAu.toFixed(3)}, ${body.yAu.toFixed(3)}, ${body.zAu.toFixed(3)}) AU${parentSuffix}`;
      if (body.id === "sun") {
        syncLiveSunButtonUi();
      }
      if (openPanel && !solarInspectorOpen) {
        solarInspectorOpen = true;
        datePopoverOpen = false;
        syncPanels();
      }
      return;
    }

    inspectorRenderedBodyId = body.id;
    clearLiveSunInspectorRefs();
    clearSubsolarInspectorRefs();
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
    if (body.hasSurfaceGlobe) {
      badgeRow.append(createTextElement("span", "pg-badge pg-badge-live", "3D SURFACE TILES"));
    }
    headerCard.append(badgeRow);
    if (meta?.summary) {
      headerCard.append(createTextElement("div", "pg-meta-row", meta.summary));
    }

    const grid = createTextElement("div", "pg-telemetry-grid");
    const makeCell = (label: string, initialValue: string): HTMLElement => {
      const cell = createTextElement("div", "pg-telemetry-cell");
      cell.append(
        createTextElement("span", "pg-telemetry-label", label),
        createTextElement("span", "pg-telemetry-value", initialValue),
      );
      grid.append(cell);
      return cell.lastElementChild as HTMLElement;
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

    const tierInfo = describePactAutonomyTier(body.pactAutonomyTier);
    const tierCard = createTextElement("div", "pg-card");
    const tierHead = createTextElement("div", "pg-meta-row");
    tierHead.append(
      createTextElement("span", tierInfo.badgeClass, tierInfo.badgeText),
      createTextElement("strong", undefined, tierInfo.headline),
    );
    tierCard.append(tierHead, createTextElement("div", "pg-meta-row", tierInfo.explanation));

    solarInspectorBody.append(headerCard, grid, tierCard);

    if (body.id === "sun") {
      const liveSunCard = createTextElement("div", "pg-card");
      liveSunCard.id = "pg-sun-imagery-card";
      liveSunCard.append(createTextElement("span", "pg-telemetry-label", "Live Solar EUV Imagery"));
      const readoutEl = createTextElement("div", "pg-meta-row", formatLiveSunReadout(liveSunState));
      readoutEl.id = "pg-sun-live-readout";
      const framesEl = createTextElement(
        "div",
        "pg-meta-row",
        liveSunState.channel === "off"
          ? "Procedural photosphere"
          : liveSunState.totalFrames > 0
            ? `${liveSunState.loadedFrames}/${liveSunState.totalFrames} live frames`
            : liveSunState.mode === "loading"
              ? "Connecting to NOAA SWPC..."
              : "Procedural fallback",
      );
      inspectorLiveSunReadout = readoutEl;
      inspectorLiveSunFrames = framesEl;
      const noticeEl = createTextElement("div", "pg-meta-row", LIVE_SUN_HEMISPHERE_NOTICE);
      noticeEl.id = "pg-sun-hemisphere-notice";
      const hemisphereViewEl = createTextElement(
        "div",
        "pg-meta-row",
        formatSunHemisphereViewLabel(
          sunCameraHemisphere,
          liveSunState.channel,
          sunSubEarthLatDeg,
          liveSunState.mode,
        ),
      );
      hemisphereViewEl.id = "pg-sun-hemisphere-view";
      inspectorLiveSunHemisphereView = hemisphereViewEl;
      const chipRow = createTextElement("div", "pg-chip-row");
      for (const ch of LIVE_SUN_CHANNEL_ORDER) {
        const label = ch === "off" ? "Off" : `${ch} Å`;
        const active = liveSunState.channel === ch;
        const chip = createTextElement(
          "button",
          active ? "pg-btn pg-btn-compact pg-btn-active" : "pg-btn pg-btn-compact",
          label,
        );
        chip.type = "button";
        chip.dataset["sunChannelChip"] = ch;
        chip.setAttribute("aria-pressed", String(active));
        chip.addEventListener("click", () => {
          twinController?.setLiveSunChannel(ch);
          if (twinController) {
            liveSunState = twinController.getLiveSunState();
          }
          syncLiveSunButtonUi();
        });
        inspectorLiveSunChips.set(ch, chip);
        chipRow.append(chip);
      }
      const hemisphereRow = createTextElement("div", "pg-chip-row");
      const hemisphereChoices: readonly { readonly side: LiveSunHemisphereSide; readonly label: string }[] = [
        { side: "earth-facing", label: "Earth Side" },
        { side: "limb", label: "Limb" },
        { side: "far-side", label: "Far Side" },
      ];
      for (const choice of hemisphereChoices) {
        const active = sunCameraHemisphere === choice.side;
        const btn = createTextElement(
          "button",
          active ? "pg-btn pg-btn-compact pg-btn-active" : "pg-btn pg-btn-compact",
          choice.label,
        );
        btn.type = "button";
        btn.dataset["sunHemisphereBtn"] = choice.side;
        btn.setAttribute("aria-pressed", String(active));
        btn.addEventListener("click", () => {
          twinController?.flyToSunHemisphere(choice.side);
        });
        inspectorSunHemisphereBtns.set(choice.side, btn);
        hemisphereRow.append(btn);
      }
      liveSunCard.append(readoutEl, framesEl, noticeEl, hemisphereViewEl, chipRow, hemisphereRow);
      solarInspectorBody.append(liveSunCard);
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
          if (parentId === "sun") {
            twinController?.flyToSunHemisphere("earth-facing");
          } else {
            twinController?.flyToBody(parentId);
          }
        });
        chipRow.append(btnParent);
      }
      for (const child of children) {
        const btnChild = createTextElement("button", "pg-btn pg-btn-compact", child.name);
        btnChild.type = "button";
        btnChild.addEventListener("click", () => twinController?.flyToBody(child.id));
        chipRow.append(btnChild);
      }
      navCard.append(chipRow);
      solarInspectorBody.append(navCard);
    }

    if (body.id === "roman" && deepSkyTargets.length > 0) {
      const firstLightCard = createTextElement("div", "pg-card");
      firstLightCard.append(
        createTextElement("span", "pg-telemetry-label", "Dec 7, 2026 AGU First-Light Deep-Sky Targets"),
      );
      const dsChipRow = createTextElement("div", "pg-chip-row");
      for (const target of deepSkyTargets) {
        const chip = createTextElement("button", "pg-btn pg-btn-compact", `✦ ${target.shortLabel}`);
        chip.type = "button";
        chip.addEventListener("click", () => {
          twinController?.lookAtDeepSkyTarget(target.id);
          renderDeepSkyInspector(target, true);
        });
        dsChipRow.append(chip);
      }
      firstLightCard.append(dsChipRow);
      solarInspectorBody.append(firstLightCard);
    }

    if (openPanel) {
      solarInspectorOpen = true;
      datePopoverOpen = false;
      syncPanels();
    }
  }

  // --- Live Telemetry Fetch & Auto-Refresh ---
  function clearQldTimers(): void {
    if (qldSummaryTimer !== null) {
      window.clearInterval(qldSummaryTimer);
      qldSummaryTimer = null;
    }
    if (qldTransitTimer !== null) {
      window.clearInterval(qldTransitTimer);
      qldTransitTimer = null;
    }
    if (qldEmergenciesTimer !== null) {
      window.clearInterval(qldEmergenciesTimer);
      qldEmergenciesTimer = null;
    }
    if (qldAirTimer !== null) {
      window.clearInterval(qldAirTimer);
      qldAirTimer = null;
    }
  }

  function abortAllQldFetches(clearLayers = false): void {
    qldSummaryAbort?.abort();
    qldSummaryAbort = null;
    qldSummarySeq += 1;
    for (const key of ["transit", "airQuality", "emergencies", "planning"] as const) {
      qldLayerAbort[key]?.abort();
      qldLayerAbort[key] = null;
      qldLayerSeq[key] += 1;
    }
    clearQldTimers();
    if (clearLayers) {
      activeQldLayers.clear();
      twinController?.setQldTransit([], false);
      twinController?.setQldAirQuality([], false);
      twinController?.setQldIncidents([], false);
      twinController?.setQldEnergyMarkers([], false);
      twinController?.removeOverlay(QLD_PLANNING_SDA_OVERLAY_ID);
      twinController?.removeOverlay(QLD_PLANNING_PDA_OVERLAY_ID);
      syncQldUi();
    }
  }

  function syncQldPresetButtons(): void {
    for (const [id, btn] of qldPresetButtons.entries()) {
      const active = id === activeQldRegionId;
      btn.setAttribute("aria-pressed", String(active));
      btn.classList.toggle("pg-btn-active", active);
    }
  }

  function renderQldWarningsList(): void {
    qldWarningsList.replaceChildren();
    const warnings = lastQldEmergencies?.warnings ?? [];
    const incidents = lastQldEmergencies?.incidents ?? [];
    const showCard = activeQldLayers.has("emergencies") && (warnings.length > 0 || incidents.length > 0);
    qldWarningsCard.hidden = !showCard;
    if (!showCard) return;

    for (const w of warnings.slice(0, 6)) {
      const btn = createTextElement("button", "pg-qld-warning-item");
      btn.type = "button";
      btn.append(
        createTextElement("strong", undefined, `[BOM] ${w.title}`),
        createTextElement("span", "pg-meta-row", `${w.level}${w.updatedAt ? ` · ${w.updatedAt.slice(0, 16)}` : ""}`),
      );
      btn.addEventListener("click", () => {
        if (w.lat !== null && w.lon !== null) {
          twinController?.flyToLatLon("earth", w.lon, w.lat, 180, 850);
        } else {
          flyToQldPreset("all-qld");
        }
        showSimpleFeatureDetail({
          kind: "qld-incident",
          id: w.id,
          title: w.title,
          bodyId: "earth",
          subtitle: `${w.sourceAgency} Weather Warning · ${w.level}${w.summary ? ` — ${w.summary}` : ""}`,
          ...(w.lat !== null ? { lat: w.lat } : {}),
          ...(w.lon !== null ? { lon: w.lon } : {}),
          properties: {
            qldCategory: "warning",
            sourceAgency: w.sourceAgency,
            level: w.level,
            updatedAt: w.updatedAt,
            sourceUrl: w.infoUrl,
          },
        });
      });
      qldWarningsList.append(btn);
    }

    for (const inc of incidents.slice(0, 6)) {
      const btn = createTextElement("button", "pg-qld-warning-item");
      btn.type = "button";
      btn.append(
        createTextElement("strong", undefined, `[QFD] ${inc.title}`),
        createTextElement("span", "pg-meta-row", `${inc.alertLevel} · ${inc.lat.toFixed(2)}°, ${inc.lon.toFixed(2)}°`),
      );
      btn.addEventListener("click", () => {
        twinController?.flyToLatLon("earth", inc.lon, inc.lat, 38, 850);
        showSimpleFeatureDetail({
          kind: "qld-incident",
          id: inc.id,
          title: inc.title,
          bodyId: "earth",
          subtitle: `${inc.alertLevel} · ${inc.category}`,
          lat: inc.lat,
          lon: inc.lon,
          properties: {
            qldCategory: "emergency",
            alertLevel: inc.alertLevel,
            updatedAt: inc.updatedAt,
            sourceUrl: inc.sourceUrl,
          },
        });
      });
      qldWarningsList.append(btn);
    }
  }

  function syncQldUi(): void {
    syncQldPresetButtons();
    const sum = lastQldSummary?.summary;
    const badge = formatQldFreshnessBadge(lastQldSummary?.mode, lastQldSummary?.staleReason);
    qldFreshnessBadge.textContent = badge.text;
    qldFreshnessBadge.className = badge.className;
    qldGridBadge.textContent = badge.text;
    qldGridBadge.className = badge.className;

    qldDemandVal.textContent =
      sum && sum.qld1DemandMw !== null ? `${Math.round(sum.qld1DemandMw).toLocaleString("en-US")} MW` : "—";
    qldSpotVal.textContent =
      sum && sum.qld1PriceAudMwh !== null ? `$${sum.qld1PriceAudMwh.toFixed(2)}/MWh` : "—";
    qldQniVal.textContent = formatSignedMw(sum?.qniFlowMw ?? null);
    qldTerranoraVal.textContent = formatSignedMw(sum?.terranoraFlowMw ?? null);

    const transitOn = activeQldLayers.has("transit");
    qldTransitCtrl.btn.setAttribute("aria-pressed", String(transitOn));
    qldTransitCtrl.btn.classList.toggle("pg-btn-active", transitOn);
    qldTransitLegend.hidden = !transitOn;
    const liveVehCount = lastQldTransit?.totalLiveVehicles ?? sum?.transitVehiclesLive ?? 0;
    qldTransitCtrl.badge.textContent = transitOn ? `${liveVehCount.toLocaleString("en-US")}` : "OFF";
    qldTransitCtrl.badge.className = transitOn ? "pg-badge pg-badge-live" : "pg-badge";
    if (transitOn && lastQldTransit) {
      const m = lastQldTransit.byMode;
      qldTransitCtrl.sub.textContent = `Rail ${m.rail} · Ferry ${m.ferry} · Tram ${m.tram} · Bus ${m.bus}`;
    } else {
      qldTransitCtrl.sub.textContent = "TransLink GTFS-RT (20 s)";
    }

    const airOn = activeQldLayers.has("airQuality");
    qldAirCtrl.btn.setAttribute("aria-pressed", String(airOn));
    qldAirCtrl.btn.classList.toggle("pg-btn-active", airOn);
    const airCount = lastQldAir?.items.length ?? sum?.airStationsLive ?? 0;
    qldAirCtrl.badge.textContent = airOn ? `${airCount}` : "OFF";
    qldAirCtrl.badge.className = airOn ? "pg-badge pg-badge-live" : "pg-badge";

    const emgOn = activeQldLayers.has("emergencies");
    qldEmergenciesCtrl.btn.setAttribute("aria-pressed", String(emgOn));
    qldEmergenciesCtrl.btn.classList.toggle("pg-btn-active", emgOn);
    const incCount = lastQldEmergencies?.incidentCount ?? sum?.activeIncidents ?? 0;
    const warnCount = lastQldEmergencies?.warningCount ?? sum?.activeWarnings ?? 0;
    qldEmergenciesCtrl.badge.textContent = emgOn ? `${incCount} / ${warnCount}W` : "OFF";
    qldEmergenciesCtrl.badge.className = emgOn ? "pg-badge pg-badge-degraded" : "pg-badge";

    const planOn = activeQldLayers.has("planning");
    qldPlanningCtrl.btn.setAttribute("aria-pressed", String(planOn));
    qldPlanningCtrl.btn.classList.toggle("pg-btn-active", planOn);
    const planCount = lastQldPlanning
      ? lastQldPlanning.sdaCount + lastQldPlanning.pdaCount
      : (sum?.planningZonesCount ?? 0);
    qldPlanningCtrl.badge.textContent = planOn ? `${planCount}` : "OFF";
    qldPlanningCtrl.badge.className = planOn ? "pg-badge pg-badge-reference" : "pg-badge";
    if (planOn && lastQldPlanning) {
      qldPlanningCtrl.sub.textContent = `${lastQldPlanning.sdaCount} SDAs · ${lastQldPlanning.pdaCount} PDAs`;
    } else {
      qldPlanningCtrl.sub.textContent = "Gazetted SDAs & PDAs";
    }

    renderQldWarningsList();
  }

  async function fetchQldSummary(): Promise<void> {
    if (document.hidden) return;
    qldSummaryAbort?.abort();
    const ac = new AbortController();
    qldSummaryAbort = ac;
    const mySeq = ++qldSummarySeq;
    try {
      const res = await fetch("/api/globe/qld", { signal: ac.signal });
      if (!res.ok || ac.signal.aborted || mySeq !== qldSummarySeq) return;
      const parsed = parseQldSummaryEnvelope(await res.json());
      if (!parsed || ac.signal.aborted || mySeq !== qldSummarySeq) return;
      lastQldSummary = parsed;
      if (qldDrawerOpen || activeQldLayers.size > 0) {
        twinController?.setQldEnergyMarkers(parsed.energyMarkers, true);
      }
      syncQldUi();
    } catch {
      // Offline or aborted.
    }
  }

  async function fetchQldLayer(layerKey: QldLayerKey): Promise<void> {
    if (!activeQldLayers.has(layerKey) || document.hidden) return;
    qldLayerAbort[layerKey]?.abort();
    const ac = new AbortController();
    qldLayerAbort[layerKey] = ac;
    const mySeq = ++qldLayerSeq[layerKey];

    try {
      if (layerKey === "transit") {
        const res = await fetch("/api/globe/qld/transit", { signal: ac.signal });
        if (!res.ok || ac.signal.aborted || mySeq !== qldLayerSeq.transit || !activeQldLayers.has("transit")) return;
        const parsed = parseQldTransitEnvelope(await res.json());
        if (!parsed || ac.signal.aborted || mySeq !== qldLayerSeq.transit) return;
        lastQldTransit = parsed;
        twinController?.setQldTransit(parsed.items, true);
        syncQldUi();
        return;
      }

      if (layerKey === "airQuality") {
        const res = await fetch("/api/globe/qld/air-quality", { signal: ac.signal });
        if (!res.ok || ac.signal.aborted || mySeq !== qldLayerSeq.airQuality || !activeQldLayers.has("airQuality")) return;
        const parsed = parseQldAirQualityEnvelope(await res.json());
        if (!parsed || ac.signal.aborted || mySeq !== qldLayerSeq.airQuality) return;
        lastQldAir = parsed;
        twinController?.setQldAirQuality(parsed.items, true);
        syncQldUi();
        return;
      }

      if (layerKey === "emergencies") {
        const res = await fetch("/api/globe/qld/emergencies", { signal: ac.signal });
        if (!res.ok || ac.signal.aborted || mySeq !== qldLayerSeq.emergencies || !activeQldLayers.has("emergencies")) return;
        const parsed = parseQldEmergenciesEnvelope(await res.json());
        if (!parsed || ac.signal.aborted || mySeq !== qldLayerSeq.emergencies) return;
        lastQldEmergencies = parsed;
        twinController?.setQldIncidents(parsed.incidents, true);
        syncQldUi();
        return;
      }

      // planning (SDAs & PDAs via native WebGL2 GeoJSON overlay renderer)
      const res = await fetch("/api/globe/qld/planning", { signal: ac.signal });
      if (!res.ok || ac.signal.aborted || mySeq !== qldLayerSeq.planning || !activeQldLayers.has("planning")) return;
      const parsed = parseQldPlanningEnvelope(await res.json());
      if (!parsed || ac.signal.aborted || mySeq !== qldLayerSeq.planning) return;
      lastQldPlanning = parsed;
      twinController?.updateOverlays([parsed.sdaOverlay, parsed.pdaOverlay]);
      syncQldUi();
    } catch {
      // Offline or aborted.
    }
  }

  function ensureQldRefreshTimers(): void {
    if (qldDrawerOpen && qldSummaryTimer === null) {
      qldSummaryTimer = window.setInterval(() => {
        if (!document.hidden && qldDrawerOpen) {
          void fetchQldSummary();
        }
      }, QLD_SUMMARY_REFRESH_MS);
    } else if (!qldDrawerOpen && qldSummaryTimer !== null) {
      window.clearInterval(qldSummaryTimer);
      qldSummaryTimer = null;
    }

    if (activeQldLayers.has("transit") && qldTransitTimer === null) {
      qldTransitTimer = window.setInterval(() => {
        if (!document.hidden && activeQldLayers.has("transit")) {
          void fetchQldLayer("transit");
        }
      }, QLD_TRANSIT_REFRESH_MS);
    } else if (!activeQldLayers.has("transit") && qldTransitTimer !== null) {
      window.clearInterval(qldTransitTimer);
      qldTransitTimer = null;
    }

    if (activeQldLayers.has("emergencies") && qldEmergenciesTimer === null) {
      qldEmergenciesTimer = window.setInterval(() => {
        if (!document.hidden && activeQldLayers.has("emergencies")) {
          void fetchQldLayer("emergencies");
        }
      }, QLD_EMERGENCIES_REFRESH_MS);
    } else if (!activeQldLayers.has("emergencies") && qldEmergenciesTimer !== null) {
      window.clearInterval(qldEmergenciesTimer);
      qldEmergenciesTimer = null;
    }

    if (activeQldLayers.has("airQuality") && qldAirTimer === null) {
      qldAirTimer = window.setInterval(() => {
        if (!document.hidden && activeQldLayers.has("airQuality")) {
          void fetchQldLayer("airQuality");
        }
      }, QLD_AIR_QUALITY_REFRESH_MS);
    } else if (!activeQldLayers.has("airQuality") && qldAirTimer !== null) {
      window.clearInterval(qldAirTimer);
      qldAirTimer = null;
    }
  }

  function toggleQldLayer(layerKey: QldLayerKey): void {
    const turningOn = !activeQldLayers.has(layerKey);
    if (turningOn) {
      activeQldLayers.add(layerKey);
      void fetchQldLayer(layerKey);
    } else {
      activeQldLayers.delete(layerKey);
      qldLayerAbort[layerKey]?.abort();
      qldLayerAbort[layerKey] = null;
      qldLayerSeq[layerKey] += 1;
      if (layerKey === "transit") twinController?.setQldTransit([], false);
      if (layerKey === "airQuality") twinController?.setQldAirQuality([], false);
      if (layerKey === "emergencies") twinController?.setQldIncidents([], false);
      if (layerKey === "planning") {
        twinController?.removeOverlay(QLD_PLANNING_SDA_OVERLAY_ID);
        twinController?.removeOverlay(QLD_PLANNING_PDA_OVERLAY_ID);
      }
    }
    ensureQldRefreshTimers();
    syncQldUi();
  }

  function flyToQldPreset(presetId: QldRegionPreset["id"]): void {
    const preset = QLD_REGION_PRESETS.find((p) => p.id === presetId) ?? QLD_REGION_PRESETS[0]!;
    activeQldRegionId = preset.id;
    syncQldPresetButtons();
    twinController?.flyToLatLon("earth", preset.lon, preset.lat, preset.altitudeKm, 950);
  }

  function stopSatellitesRefreshTimer(): void {
    if (satellitesRefreshTimer !== null) {
      window.clearInterval(satellitesRefreshTimer);
      satellitesRefreshTimer = null;
    }
  }

  function syncSatellitesRefreshTimer(): void {
    const shouldRun = activeLayers.has("orbits") && nearSurfaceBody === "earth";
    if (!shouldRun) {
      stopSatellitesRefreshTimer();
      return;
    }
    if (satellitesRefreshTimer === null) {
      satellitesRefreshTimer = window.setInterval(() => {
        if (!document.hidden && activeLayers.has("orbits") && nearSurfaceBody === "earth") {
          void fetchTelemetryLayer("orbits", false);
        }
      }, SATELLITES_LIVE_REFRESH_MS);
    }
  }

  function stopRadarTimer(): void {
    if (radarRefreshTimer !== null) {
      window.clearInterval(radarRefreshTimer);
      radarRefreshTimer = null;
    }
  }

  function syncRadarRefreshTimer(): void {
    const shouldRun = radarEnabled && nearSurfaceBody === "earth";
    if (!shouldRun) {
      stopRadarTimer();
      return;
    }
    if (radarRefreshTimer === null) {
      radarRefreshTimer = window.setInterval(() => {
        if (!document.hidden && radarEnabled && nearSurfaceBody === "earth") {
          void fetchAndApplyRadarOverlay();
        }
      }, RADAR_REFRESH_MS);
    }
  }

  async function fetchAndApplyRadarOverlay(): Promise<void> {
    if (!radarEnabled) {
      return;
    }
    radarAbort?.abort();
    const ac = new AbortController();
    radarAbort = ac;
    const mySeq = ++radarSeq;
    try {
      const res = await fetch("/api/globe/weather", { signal: ac.signal });
      if (!res.ok || ac.signal.aborted || mySeq !== radarSeq || !radarEnabled) {
        return;
      }
      const payload: unknown = await res.json();
      if (ac.signal.aborted || mySeq !== radarSeq || !radarEnabled) {
        return;
      }
      const frame = parseWeatherRadarEnvelope(payload);
      if (!frame) {
        return;
      }
      lastRadarFrame = frame;
      twinController?.setRasterLayer({
        id: RADAR_RASTER_LAYER_ID,
        urlTemplate: frame.urlTemplate,
        minZoom: 0,
        maxZoom: RADAR_MAX_ZOOM,
        tileSize: 256,
        opacity: RADAR_DEFAULT_OPACITY,
        visible: true,
        zIndex: 40,
        attribution: "RainViewer Global Precipitation Radar",
      });
      btnRadar.title = `RainViewer Live Precipitation Radar (${frame.kind} · ${frame.timestamp.slice(11, 16)} UTC)`;
    } catch {
      // Offline or aborted.
    }
  }

  function toggleRadarLayer(): void {
    radarEnabled = !radarEnabled;
    if (!radarEnabled) {
      radarAbort?.abort();
      radarAbort = null;
      radarSeq += 1;
      lastRadarFrame = null;
      stopRadarTimer();
      twinController?.removeRasterLayer(RADAR_RASTER_LAYER_ID);
      btnRadar.title = "Toggle live RainViewer precipitation radar over Earth";
    } else {
      void fetchAndApplyRadarOverlay();
      syncRadarRefreshTimer();
    }
    syncContextualHud();
  }

  function abortEarthTelemetryFetches(): void {
    for (const key of ["flights", "energy", "earth", "orbits"] as const) {
      layerAbort[key]?.abort();
      layerAbort[key] = null;
      layerSeq[key] += 1;
    }
    stopSatellitesRefreshTimer();
    radarAbort?.abort();
    radarAbort = null;
    radarSeq += 1;
    stopRadarTimer();
    abortAllQldFetches(true);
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
    const qs = params.toString();
    const url = qs ? `/api/globe/graph?${qs}` : "/api/globe/graph";
    try {
      const res = await fetch(url, { signal: ac.signal });
      if (!res.ok || ac.signal.aborted || mySeq !== graphSeq) return;
      const data = (await res.json()) as GlobeGraphApiResponse;
      if (ac.signal.aborted || mySeq !== graphSeq) return;
      earthGraphData = data;
      twinController?.setEarthGraph(data);
      syncContextualHud();
    } catch {
      // Offline or superseded.
    }
  }

  async function fetchTelemetryLayer(
    layerKey: TelemetryLayerKey,
    openEnergyDrawer = false,
  ): Promise<void> {
    if (!activeLayers.has(layerKey)) {
      return;
    }
    layerAbort[layerKey]?.abort();
    const ac = new AbortController();
    layerAbort[layerKey] = ac;
    const mySeq = ++layerSeq[layerKey];

    try {
      if (layerKey === "flights") {
        const cam = twinController?.getCameraState();
        const lat = cam ? cam.latDeg : -25;
        const lon = cam ? cam.lonDeg : 135;
        const res = await fetch(`/api/globe/flights?lat=${lat.toFixed(2)}&lon=${lon.toFixed(2)}&dist=250`, {
          signal: ac.signal,
        });
        if (!res.ok || ac.signal.aborted || mySeq !== layerSeq.flights || !activeLayers.has("flights")) return;
        const payload = (await res.json()) as TelemetryResponse;
        if (ac.signal.aborted || mySeq !== layerSeq.flights) return;
        const items: TwinFlightItem[] = [];
        for (const i of payload.items) {
          if (typeof i["lat"] === "number" && Number.isFinite(i["lat"]) && typeof i["lon"] === "number" && Number.isFinite(i["lon"])) {
            const altFt = typeof i["altBaroFt"] === "number" && Number.isFinite(i["altBaroFt"]) ? i["altBaroFt"] : 32_000;
            items.push({
              icao: String(i["icao"] ?? ""),
              callsign: String(i["callsign"] ?? i["icao"] ?? "ACFT"),
              lon: i["lon"],
              lat: i["lat"],
              altitudeKm: Math.max(1, altFt * 0.0003048),
            });
          }
        }
        twinController?.setFlights(items, true);
        return;
      }

      if (layerKey === "earth") {
        const res = await fetch("/api/globe/earth-events", { signal: ac.signal });
        if (!res.ok || ac.signal.aborted || mySeq !== layerSeq.earth || !activeLayers.has("earth")) return;
        const payload = (await res.json()) as TelemetryResponse;
        if (ac.signal.aborted || mySeq !== layerSeq.earth) return;
        const items: TwinEventItem[] = [];
        for (const i of payload.items) {
          if (typeof i["lat"] === "number" && Number.isFinite(i["lat"]) && typeof i["lon"] === "number" && Number.isFinite(i["lon"])) {
            items.push({
              id: String(i["id"] ?? ""),
              title: String(i["title"] ?? "Earth Event"),
              category: String(i["category"] ?? "Natural Event"),
              lon: i["lon"],
              lat: i["lat"],
            });
          }
        }
        twinController?.setEarthEvents(items, true);
        return;
      }

      if (layerKey === "orbits") {
        const res = await fetch("/api/globe/satellites", { signal: ac.signal });
        if (!res.ok || ac.signal.aborted || mySeq !== layerSeq.orbits || !activeLayers.has("orbits")) return;
        const payload: unknown = await res.json();
        if (ac.signal.aborted || mySeq !== layerSeq.orbits) return;
        const parsed = parseSatellitesEnvelope(payload);
        if (!parsed) return;
        lastSatellitesList = parsed.items;
        twinController?.setSatellites(parsed.items, true);
        if (detailOpen && detailMode === "entity" && activeSatelliteDetailId) {
          const updatedSat = parsed.items.find((s) => s.id === activeSatelliteDetailId);
          if (updatedSat) {
            showSatelliteDetailCard({
              kind: "satellite",
              id: updatedSat.id ?? activeSatelliteDetailId,
              title: updatedSat.name,
              bodyId: "earth",
              lon: updatedSat.lon,
              lat: updatedSat.lat,
              properties: {
                id: updatedSat.id ?? activeSatelliteDetailId,
                noradId: updatedSat.noradId ?? null,
                name: updatedSat.name,
                category: updatedSat.category ?? "orbital",
                orbitRegime: updatedSat.orbitRegime ?? null,
                altitudeKm: updatedSat.altitudeKm,
                velocityKms: updatedSat.velocityKms ?? null,
                inclinationDeg: updatedSat.inclinationDeg ?? null,
                periodMinutes: updatedSat.periodMinutes ?? null,
                epochIso: updatedSat.epochIso ?? null,
                mode: updatedSat.mode ?? parsed.mode,
                lat: updatedSat.lat,
                lon: updatedSat.lon,
              },
            });
          }
        }
        return;
      }

      // energy (AEMO NEM)
      const res = await fetch("/api/globe/energy", { signal: ac.signal });
      if (!res.ok || ac.signal.aborted || mySeq !== layerSeq.energy || !activeLayers.has("energy")) return;
      const payload = (await res.json()) as TelemetryResponse;
      if (ac.signal.aborted || mySeq !== layerSeq.energy) return;
      lastEnergyPayload = payload;
      const markers: TwinEnergyMarker[] = [];
      for (const item of payload.items) {
        if (item["kind"] !== "region") continue;
        const id = String(item["id"] ?? "");
        const coords = NEM_REGION_COORDS[id];
        if (!coords) continue;
        const rrp = typeof item["rrp"] === "number" && Number.isFinite(item["rrp"]) ? `$${item["rrp"].toFixed(2)}/MWh` : "n/a";
        const mw = typeof item["demandMw"] === "number" && Number.isFinite(item["demandMw"]) ? `${Math.round(item["demandMw"])} MW` : "n/a";
        markers.push({
          id,
          label: id,
          lon: coords[0],
          lat: coords[1],
          rrpText: `${rrp} · Demand ${mw}`,
        });
      }
      twinController?.setEnergyMarkers(markers, true);
      if (openEnergyDrawer) {
        showEnergyPanel(payload);
      }
    } catch {
      // Offline or aborted.
    }
  }

  function toggleTelemetryLayer(layerKey: TelemetryLayerKey): void {
    const turningOn = !activeLayers.has(layerKey);
    if (turningOn) {
      activeLayers.add(layerKey);
    } else {
      activeLayers.delete(layerKey);
      layerAbort[layerKey]?.abort();
      layerAbort[layerKey] = null;
      layerSeq[layerKey] += 1;
      if (layerKey === "flights") twinController?.setFlights([], false);
      if (layerKey === "earth") twinController?.setEarthEvents([], false);
      if (layerKey === "orbits") {
        lastSatellitesList = [];
        activeSatelliteDetailId = null;
        stopSatellitesRefreshTimer();
        twinController?.setSatellites([], false);
      }
      if (layerKey === "energy") {
        twinController?.setEnergyMarkers([], false);
        if (detailMode === "energy") {
          detailOpen = false;
          detailMode = "none";
          syncPanels();
        }
      }
    }
    syncLayerButtons();
    syncSatellitesRefreshTimer();
    syncUrlHash();
    if (turningOn) {
      void fetchTelemetryLayer(layerKey, layerKey === "energy");
    }
  }

  function refreshActiveEarthLayers(): void {
    if (document.hidden || nearSurfaceBody !== "earth") {
      return;
    }
    for (const key of activeLayers) {
      void fetchTelemetryLayer(key, false);
    }
  }

  async function fetchLiveSolarWeather(): Promise<void> {
    solarAbort?.abort();
    const ac = new AbortController();
    solarAbort = ac;
    try {
      const res = await fetch("/api/globe/solar", { signal: ac.signal });
      if (!res.ok || ac.signal.aborted) return;
      const payload = (await res.json()) as SolarApiEnvelopeLike;
      if (ac.signal.aborted) return;
      const weather = extractSpaceWeatherFromSolarEnvelope(payload);
      solarWeather = weather;
      twinController?.setSpaceWeather(weather);
      const nextDeepSky = extractDeepSkyTargetsFromSolarEnvelope(payload);
      deepSkyTargets = nextDeepSky;
      twinController?.setDeepSkyTargets(nextDeepSky);
      if (solarInspectorOpen && solarInspectorMode === "deepsky" && selectedDeepSkyId) {
        const refreshedTarget = deepSkyTargets.find((t) => t.id === selectedDeepSkyId);
        if (refreshedTarget) {
          renderDeepSkyInspector(refreshedTarget, false);
        }
      }
      const safeMode = Object.hasOwn(MODE_BADGE_CLASS_MAP, payload.mode) ? payload.mode : "reference";
      lastModeBadgeText = safeMode === "live" ? "LIVE 4D" : safeMode.toUpperCase();
      lastModeBadgeClass =
        safeMode === "live" ? "pg-badge pg-badge-live" : (MODE_BADGE_CLASS_MAP[safeMode] ?? "pg-badge pg-badge-system");
      modeBadge.textContent = lastModeBadgeText;
      modeBadge.className = lastModeBadgeClass;
      syncSpaceWeatherUi();
      if (solarInspectorOpen && solarInspectorMode === "weather") {
        renderSolarSpaceWeatherInspector();
      }
    } catch {
      // Offline or aborted.
    }
  }

  // --- Instantiate ONE SINGLE Unified WebGL2 Digital Twin Renderer ---
  let twinController: DigitalTwinController | null = null;
  twinController = createDigitalTwinRenderer(container, initialSetup.camera, {
    onSelectBody: (body, meta, userInitiated) => {
      activeFocusBodyId = body.id;
      const keepSubsolarOpen = body.id === "earth" && solarInspectorOpen && solarInspectorMode === "subsolar";
      if (userInitiated && !qldDrawerOpen && !keepSubsolarOpen) {
        renderSolarBodyInspector(body, meta, true);
      } else if (body.id === "sun" && !userInitiated) {
        solarInspectorOpen = false;
        syncPanels();
      }
      syncContextualHud();
      syncUrlHash();
    },
    onPickFeature: (feature) => {
      showSimpleFeatureDetail(feature);
    },
    onFeatureSelect: (event) => {
      if (event.kind === "geojson") {
        showGeoJsonFeatureDetail(event);
      }
    },
    onTelemetryTick: (telemetry: DigitalTwinTelemetryState) => {
      if (appTimeline.mode === "live") {
        renderLiveClockText(telemetry.simDate);
      }
      scaleReadoutPill.textContent = telemetry.scaleShort;
      scaleReadoutPill.title = telemetry.scaleFull;
      zoomText.textContent = telemetry.scaleShort;
      projText.textContent = telemetry.focusBody ? telemetry.focusBody.name : "3D";
      mobileZoom.textContent = telemetry.scaleShort;

      const prevNear = nearSurfaceBody;
      const prevFocus = activeFocusBodyId;
      nearSurfaceBody = telemetry.isNearSurfaceBody;
      activeFocusBodyId = telemetry.focusBodyId;

      if (prevNear !== nearSurfaceBody || prevFocus !== activeFocusBodyId) {
        if (prevNear === "earth" && nearSurfaceBody !== "earth") {
          abortEarthTelemetryFetches();
          if (qldDrawerOpen) {
            qldDrawerOpen = false;
            syncPanels();
          }
        }
        if (nearSurfaceBody === "earth" && !earthTelemetryLoadedOnce) {
          earthTelemetryLoadedOnce = true;
          refreshActiveEarthLayers();
        }
        if (nearSurfaceBody === "earth") {
          syncSatellitesRefreshTimer();
          if (radarEnabled) {
            if (!lastRadarFrame) {
              void fetchAndApplyRadarOverlay();
            }
            syncRadarRefreshTimer();
          }
        }
        syncContextualHud();
      }

      if (telemetry.focusBody && solarInspectorOpen && solarInspectorMode === "body") {
        renderSolarBodyInspector(telemetry.focusBody, getSolarBodyMetadata(telemetry.focusBody.id), false);
      }
      latestSubsolarState = telemetry.subsolarPoint;
      subsolarSpotlightOn = telemetry.subsolarSpotlightEnabled;
      subsolarTrackingOn = telemetry.subsolarTracking;
      subsolarPaintOn = telemetry.subsolarPaintEnabled;
      subsolarTrailCount = telemetry.subsolarTrailCount;
      subsolarTrailIsYearSweep = telemetry.subsolarTrailIsYearSweep;
      if (trueScaleOn !== telemetry.trueScale) {
        trueScaleOn = telemetry.trueScale;
        btnTrueScale.setAttribute("aria-pressed", String(trueScaleOn));
        btnTrueScale.dataset["trueScale"] = trueScaleOn ? "on" : "off";
        btnTrueScale.classList.toggle("pg-btn-active", trueScaleOn);
        document.body.dataset["trueScale"] = trueScaleOn ? "on" : "off";
      }
      if (
        liveSunState.channel !== telemetry.liveSun.channel ||
        liveSunState.mode !== telemetry.liveSun.mode ||
        liveSunState.loadedFrames !== telemetry.liveSun.loadedFrames ||
        liveSunState.totalFrames !== telemetry.liveSun.totalFrames ||
        liveSunState.currentFrameObservedAt !== telemetry.liveSun.currentFrameObservedAt ||
        sunCameraHemisphere !== telemetry.sunCameraHemisphere ||
        sunSubEarthLatDeg?.toFixed(1) !== telemetry.sunSubEarthLatDeg.toFixed(1)
      ) {
        liveSunState = telemetry.liveSun;
        sunCameraHemisphere = telemetry.sunCameraHemisphere;
        sunSubEarthLatDeg = telemetry.sunSubEarthLatDeg;
        syncLiveSunButtonUi();
      }
      btnSubsolar.setAttribute("aria-pressed", String(subsolarSpotlightOn));
      btnSubsolar.classList.toggle("pg-btn-active", subsolarSpotlightOn);
      if (solarInspectorOpen && solarInspectorMode === "subsolar") {
        syncSubsolarInspectorValues();
      }
    },
  });

  // --- Search Modal (Unified across Solar System + Earth/Moon/Mars 4D records!) ---
  function renderSearchResults(query: string): void {
    searchResults.replaceChildren();
    const q = query.trim().toLowerCase();

    const snapshot = twinController?.getLatestSnapshot() ?? [];
    const bodyMatches = snapshot.filter((body) => {
      const meta = getSolarBodyMetadata(body.id);
      if (!q) return true;
      return (
        body.id.toLowerCase().includes(q) ||
        body.name.toLowerCase().includes(q) ||
        body.kind.toLowerCase().includes(q) ||
        (body.parentId?.toLowerCase().includes(q) ?? false) ||
        (meta?.summary.toLowerCase().includes(q) ?? false)
      );
    });

    for (const body of bodyMatches.slice(0, 8)) {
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
        if (body.id === "sun") {
          twinController?.flyToSunHemisphere("earth-facing");
        } else {
          twinController?.flyToBody(body.id);
        }
      });
      searchResults.append(btn);
    }

    const deepSkyMatches = deepSkyTargets.filter((target) => {
      if (!q) return false;
      return (
        target.id.toLowerCase().includes(q) ||
        target.name.toLowerCase().includes(q) ||
        target.constellation.toLowerCase().includes(q) ||
        target.summary.toLowerCase().includes(q) ||
        "roman".includes(q) ||
        "first light".includes(q) ||
        "deep sky".includes(q)
      );
    });
    for (const target of deepSkyMatches.slice(0, 4)) {
      const btn = createTextElement("button", "pg-card-btn");
      btn.type = "button";
      btn.append(
        createTextElement("strong", undefined, `✦ ${target.name}`),
        createTextElement(
          "span",
          "pg-meta-row",
          `ROMAN FIRST LIGHT · ${target.constellation} · ${target.distanceLabel}`,
        ),
      );
      btn.addEventListener("click", () => {
        searchOpen = false;
        deepSkyVisible = true;
        twinController?.setShowDeepSky(true);
        syncPanels();
        twinController?.lookAtDeepSkyTarget(target.id);
        renderDeepSkyInspector(target, true);
        syncContextualHud();
      });
      searchResults.append(btn);
    }

    if (lastSatellitesList.length > 0 && q) {
      const satMatches = lastSatellitesList.filter((sat) => {
        const noradStr = sat.noradId ? String(sat.noradId) : "";
        return (
          sat.name.toLowerCase().includes(q) ||
          (sat.category?.toLowerCase().includes(q) ?? false) ||
          noradStr.includes(q) ||
          "satellite".includes(q)
        );
      });
      for (const sat of satMatches.slice(0, 4)) {
        const btn = createTextElement("button", "pg-card-btn");
        btn.type = "button";
        btn.append(
          createTextElement("strong", undefined, sat.name),
          createTextElement(
            "span",
            "pg-meta-row",
            `LIVE SGP4 · Alt ${Math.round(sat.altitudeKm).toLocaleString("en-US")} km · ${formatGroundLatLon(sat.lat, sat.lon)}`,
          ),
        );
        btn.addEventListener("click", () => {
          searchOpen = false;
          syncPanels();
          const viewAlt = sat.altitudeKm > 5_000 ? 18_000 : 4_800;
          twinController?.flyToLatLon("earth", sat.lon, sat.lat, viewAlt, 850);
          const satId = sat.id ?? sat.name;
          activeSatelliteDetailId = satId;
          showSatelliteDetailCard({
            kind: "satellite",
            id: satId,
            title: sat.name,
            bodyId: "earth",
            lon: sat.lon,
            lat: sat.lat,
            properties: {
              id: satId,
              noradId: sat.noradId ?? null,
              name: sat.name,
              category: sat.category ?? "orbital",
              orbitRegime: sat.orbitRegime ?? null,
              altitudeKm: sat.altitudeKm,
              velocityKms: sat.velocityKms ?? null,
              inclinationDeg: sat.inclinationDeg ?? null,
              periodMinutes: sat.periodMinutes ?? null,
              epochIso: sat.epochIso ?? null,
              mode: sat.mode ?? "reference",
              lat: sat.lat,
              lon: sat.lon,
            },
          });
        });
        searchResults.append(btn);
      }
    }

    const graphs: readonly { readonly bodyId: TiledBodyId; readonly data: GlobeGraphApiResponse }[] = [
      ...(earthGraphData ? [{ bodyId: "earth" as const, data: earthGraphData }] : []),
      { bodyId: "moon" as const, data: buildCelestialGraphData("moon") },
      { bodyId: "mars" as const, data: buildCelestialGraphData("mars") },
    ];

    let recordCount = 0;
    for (const entry of graphs) {
      if (recordCount >= 8) break;
      const allNodes = [...entry.data.snapshot.groundNodes, ...entry.data.snapshot.universalAxioms];
      for (const node of allNodes) {
        if (recordCount >= 8) break;
        const meta = Object.hasOwn(entry.data.metadata, node.id) ? entry.data.metadata[node.id] : undefined;
        const matches =
          !q ||
          node.id.toLowerCase().includes(q) ||
          (meta?.title.toLowerCase().includes(q) ?? false) ||
          (node.jurisdiction?.toLowerCase().includes(q) ?? false) ||
          (node.authorityHq?.city.toLowerCase().includes(q) ?? false);
        if (!matches) continue;
        recordCount += 1;
        const btn = createTextElement("button", "pg-card-btn");
        btn.type = "button";
        btn.append(
          createTextElement("strong", undefined, meta?.title ?? node.id),
          createTextElement(
            "span",
            "pg-meta-row",
            `${entry.bodyId.toUpperCase()} · ${node.jurisdiction ?? "INTL"} · Z=${node.z}`,
          ),
        );
        btn.addEventListener("click", () => {
          searchOpen = false;
          syncPanels();
          if (typeof node.x === "number" && Number.isFinite(node.x) && typeof node.y === "number" && Number.isFinite(node.y)) {
            twinController?.flyToLatLon(entry.bodyId, node.x, node.y);
          } else {
            twinController?.flyToBody(entry.bodyId);
          }
          showEntityDetail(node, meta);
        });
        searchResults.append(btn);
      }
    }

    if (searchResults.childElementCount === 0) {
      searchResults.append(createTextElement("div", "pg-meta-row", "No matching Solar System bodies or 4D records."));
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
  for (const [id, btn] of quickFocusButtons.entries()) {
    btn.addEventListener("click", () => {
      if (id === "sun") {
        twinController?.flyToOverview();
      } else {
        twinController?.flyToBody(id);
      }
    });
  }

  solarJumpSelect.addEventListener("change", () => {
    if (solarJumpSelect.value === "sun") {
      twinController?.flyToSunHemisphere("earth-facing");
    } else if (solarJumpSelect.value) {
      twinController?.flyToBody(solarJumpSelect.value);
    }
  });

  let activeWarpIndex = 0;
  function applySolarWarpPreset(index: number): void {
    const safeIdx = ((index % SOLAR_TIME_WARP_PRESETS.length) + SOLAR_TIME_WARP_PRESETS.length) % SOLAR_TIME_WARP_PRESETS.length;
    activeWarpIndex = safeIdx;
    const preset = SOLAR_TIME_WARP_PRESETS[safeIdx]!;
    twinController?.setTimeWarpMultiplier(preset.multiplier);
    btnMobileSolarWarp.textContent = preset.shortLabel;
    for (const [id, wb] of warpButtons.entries()) {
      const active = id === preset.id;
      wb.setAttribute("aria-pressed", String(active));
      wb.classList.toggle("pg-btn-active", active);
    }
  }

  function syncSolarPlayButtons(): void {
    const isPlaying = twinController?.isPlaying() ?? true;
    const glyph = isPlaying ? "⏸" : "▶";
    btnSolarPlay.textContent = glyph;
    btnSolarPlay.setAttribute("aria-pressed", String(isPlaying));
    btnSolarPlay.classList.toggle("pg-btn-active", isPlaying);
    btnMobileSolarPlay.textContent = glyph;
    btnMobileSolarPlay.setAttribute("aria-pressed", String(isPlaying));
    btnMobileSolarPlay.classList.toggle("pg-btn-active", isPlaying);
  }

  btnSolarPlay.addEventListener("click", () => {
    if (!twinController) return;
    twinController.setPlaying(!twinController.isPlaying());
    syncSolarPlayButtons();
  });
  btnMobileSolarPlay.addEventListener("click", () => {
    if (!twinController) return;
    twinController.setPlaying(!twinController.isPlaying());
    syncSolarPlayButtons();
  });

  for (let i = 0; i < SOLAR_TIME_WARP_PRESETS.length; i += 1) {
    const preset = SOLAR_TIME_WARP_PRESETS[i]!;
    warpButtons.get(preset.id)?.addEventListener("click", () => {
      applySolarWarpPreset(i);
      if (twinController && !twinController.isPlaying()) {
        twinController.setPlaying(true);
        syncSolarPlayButtons();
      }
    });
  }
  btnMobileSolarWarp.addEventListener("click", () => applySolarWarpPreset(activeWarpIndex + 1));

  btnSolarNow.addEventListener("click", () => {
    utcImageryDate = "";
    dateInput.value = defaultUtcImageryDate();
    dateStatus.textContent = "Live UTC (default)";
    twinController?.setUtcImageryDate("");
    twinController?.resetToLiveNow();
    applySolarWarpPreset(0);
    syncSolarPlayButtons();
    if (appTimeline.mode === "live") {
      renderLiveClockText(twinController?.getSimulationDate() ?? new Date());
    }
    syncUrlHash();
  });

  btnTrueScale.addEventListener("click", () => {
    if (!twinController) return;
    const next = !twinController.isTrueScale();
    trueScaleOn = next;
    twinController.setTrueScale(next);
    btnTrueScale.setAttribute("aria-pressed", String(next));
    btnTrueScale.dataset["trueScale"] = next ? "on" : "off";
    btnTrueScale.classList.toggle("pg-btn-active", next);
    document.body.dataset["trueScale"] = next ? "on" : "off";
  });

  btnSolarOrbits.addEventListener("click", () => {
    if (!twinController) return;
    const next = !twinController.getShowOrbits();
    twinController.setShowOrbits(next);
    btnSolarOrbits.setAttribute("aria-pressed", String(next));
    btnSolarOrbits.classList.toggle("pg-btn-active", next);
  });

  btnDeepSky.addEventListener("click", () => {
    if (!twinController) return;
    const next = !twinController.getShowDeepSky();
    deepSkyVisible = next;
    twinController.setShowDeepSky(next);
    btnDeepSky.setAttribute("aria-pressed", String(next));
    btnDeepSky.classList.toggle("pg-btn-active", next);
    if (!next && solarInspectorOpen && solarInspectorMode === "deepsky") {
      solarInspectorOpen = false;
      syncPanels();
    }
  });

  btnSunLive.addEventListener("click", () => {
    if (!twinController) return;
    const next = nextLiveSunChannel(twinController.getLiveSunState().channel);
    twinController.setLiveSunChannel(next);
    liveSunState = twinController.getLiveSunState();
    syncLiveSunButtonUi();
  });

  btnSolarOverview.addEventListener("click", () => {
    solarInspectorOpen = false;
    twinController?.flyToOverview();
    syncPanels();
  });
  btnMobileOverview.addEventListener("click", () => {
    solarInspectorOpen = false;
    twinController?.flyToOverview();
    syncPanels();
  });

  const toggleWeatherInspector = (): void => {
    if (solarInspectorOpen && solarInspectorMode === "weather") {
      solarInspectorOpen = false;
      syncPanels();
    } else {
      renderSolarSpaceWeatherInspector();
    }
  };
  btnSolarWeather.addEventListener("click", toggleWeatherInspector);
  btnMobileSolarWeather.addEventListener("click", toggleWeatherInspector);
  btnCloseSolarInspector.addEventListener("click", () => {
    solarInspectorOpen = false;
    syncPanels();
  });

  const applyBasemap = (mode: BasemapMode): void => {
    basemapMode = mode;
    twinController?.setBasemapMode(mode);
    syncBasemapButtons();
  };
  btnBasemapDark.addEventListener("click", () => applyBasemap("dark"));
  btnBasemapLight.addEventListener("click", () => applyBasemap("light"));
  btnBasemapSatellite.addEventListener("click", () => applyBasemap("satellite"));

  btnFlights.addEventListener("click", () => toggleTelemetryLayer("flights"));
  btnEnergy.addEventListener("click", () => toggleTelemetryLayer("energy"));
  btnEarth.addEventListener("click", () => toggleTelemetryLayer("earth"));
  btnOrbits.addEventListener("click", () => toggleTelemetryLayer("orbits"));
  btnRadar.addEventListener("click", () => toggleRadarLayer());

  btnSubsolar.addEventListener("click", () => {
    const next = !subsolarSpotlightOn;
    subsolarSpotlightOn = next;
    twinController?.setSubsolarSpotlight(next);
    if (!next) {
      subsolarTrackingOn = false;
      if (solarInspectorOpen && solarInspectorMode === "subsolar") {
        solarInspectorOpen = false;
        syncPanels();
      }
    } else {
      latestSubsolarState = twinController?.getSubsolarPoint() ?? latestSubsolarState;
      renderSubsolarInspector(true);
    }
    syncContextualHud();
  });

  btnQldPill.addEventListener("click", () => {
    const opening = !qldDrawerOpen;
    if (opening) {
      axiomsOpen = false;
      detailOpen = false;
      detailMode = "none";
      datePopoverOpen = false;
      if (window.innerWidth < 1120) {
        solarInspectorOpen = false;
        if (teleopOpen) setTeleopOpenState(false);
      }
      qldDrawerOpen = true;
      flyToQldPreset(activeQldRegionId);
      void fetchQldSummary();
    } else {
      qldDrawerOpen = false;
      if (activeQldLayers.size === 0) {
        twinController?.setQldEnergyMarkers([], false);
      }
    }
    ensureQldRefreshTimers();
    syncQldUi();
    syncPanels();
  });

  btnCloseQld.addEventListener("click", () => {
    qldDrawerOpen = false;
    if (activeQldLayers.size === 0) {
      twinController?.setQldEnergyMarkers([], false);
    }
    ensureQldRefreshTimers();
    syncPanels();
  });

  for (const [presetId, pb] of qldPresetButtons.entries()) {
    pb.addEventListener("click", () => flyToQldPreset(presetId));
  }

  for (const key of ["transit", "airQuality", "emergencies", "planning"] as const) {
    qldLayerControls[key].btn.addEventListener("click", () => toggleQldLayer(key));
  }

  btnSearch.addEventListener("click", openSearchModal);
  btnCloseSearch.addEventListener("click", closeSearchModal);
  searchInput.addEventListener("input", () => renderSearchResults(searchInput.value));
  modalBackdrop.addEventListener("click", (ev) => {
    if (ev.target === modalBackdrop) closeSearchModal();
  });

  const setTeleopOpenState = (open: boolean): void => {
    teleopOpen = open;
    if (teleopOpen) {
      datePopoverOpen = false;
      solarInspectorOpen = false;
      if (window.innerWidth < 1120) {
        axiomsOpen = false;
        detailOpen = false;
        detailMode = "none";
      }
    } else {
      disconnectBridge(true);
    }
    syncTeleopUi();
    syncPanels();
  };

  btnTeleop.addEventListener("click", () => setTeleopOpenState(!teleopOpen));
  btnMobileTeleop.addEventListener("click", () => setTeleopOpenState(!teleopOpen));
  btnCloseTeleop.addEventListener("click", () => setTeleopOpenState(false));

  btnAxioms.addEventListener("click", () => {
    const next = !axiomsOpen;
    closeAllFloating();
    axiomsOpen = next;
    if (next) {
      ensureLeanProofsLoaded();
      physicsPanel.hydrate();
      if (window.innerWidth < 1120 && teleopOpen) {
        setTeleopOpenState(false);
      }
    }
    syncPanels();
  });
  btnCloseAxioms.addEventListener("click", () => {
    axiomsOpen = false;
    syncPanels();
  });

  btnCloseDetail.addEventListener("click", () => {
    detailOpen = false;
    detailMode = "none";
    activeSatelliteDetailId = null;
    syncPanels();
  });

  btnDateDesktop.addEventListener("click", () => {
    const next = !datePopoverOpen;
    closeAllFloating();
    datePopoverOpen = next;
    syncPanels();
  });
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
    const nextSimDate = applyUtcDatePreservingTimeOfDay(valid, twinController?.getSimulationDate() ?? new Date());
    twinController?.setUtcImageryDate(valid);
    twinController?.setSimulationDate(nextSimDate);
    if (appTimeline.mode === "live") {
      renderLiveClockText(nextSimDate);
    }
    syncUrlHash();
    datePopoverOpen = false;
    syncPanels();
  });

  // --- Teleop D-Pad, Posture, Sliders, PACT §25 Hardware Gate & Loopback WS ---
  function bindDpadButton(
    btn: HTMLButtonElement,
    patch: { forward?: -1 | 0 | 1; strafe?: -1 | 0 | 1; yaw?: -1 | 0 | 1 },
  ): void {
    const engage = (): void => {
      if (!canSendDriveHeartbeat(teleopState)) return;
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
  btnDriveStop.addEventListener("click", clearActiveDriveInputs);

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

  embodimentSelect.addEventListener("change", () => {
    if (isModeSelectorDisabled(teleopState)) return;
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
      mandate: { ...teleopState.mandate, humanAttested: attestedCheckbox.checked },
      hardwareGateAllowed: attestedCheckbox.checked ? teleopState.hardwareGateAllowed : false,
    };
    syncTeleopUi();
  });

  btnComputeJcs.addEventListener("click", () => {
    const canonicalJson = buildMandateJcsPayloadJson({
      mandateId: mandateIdInput.value.trim(),
      robotId: teleopState.robotId,
      maxVxMps: teleopState.mandate.maxVxMps,
      geofenceRadiusM: teleopState.mandate.geofenceRadiusM,
    });
    void computeSha256Base64Url(canonicalJson).then((hash) => {
      hwGateMsg.textContent = hash
        ? `JCS SHA-256 payload_hash: ${hash}`
        : "WebCrypto unavailable for JCS SHA-256 digest";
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
        if (teleopWs !== ws || closingSockets.has(ws)) return;
        teleopState = applyTeleopSocketOpen(teleopState);
        bridgeStatus.textContent = "Bridge: connected — awaiting initial teleop.state...";
        btnBridgeToggle.textContent = "Disconnect Bridge";
        syncTeleopUi();
      });
      ws.addEventListener("message", (ev) => {
        if (teleopWs !== ws || closingSockets.has(ws)) return;
        try {
          const parsed = JSON.parse(String(ev.data)) as unknown;
          const prevCamUrl = teleopState.cameraUrl;
          const res = applyInboundTeleopState(teleopState, parsed, Date.now());
          if (!res.accepted) return;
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
        if (teleopWs !== ws || closingSockets.has(ws)) return;
        hadError = true;
        bridgeStatus.textContent = "Bridge: unavailable on loopback ws://127.0.0.1:8765";
      });
      ws.addEventListener("close", () => {
        if (teleopWs !== ws) return;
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

  // --- Window & Keyboard Events ---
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

    if (!a11y.shortcutHandled) return;
    const lower = ev.key.toLowerCase();
    if (lower === "escape") {
      if (searchOpen) {
        ev.preventDefault();
        closeSearchModal();
      } else if (datePopoverOpen || axiomsOpen || detailOpen || teleopOpen || solarInspectorOpen || qldDrawerOpen) {
        ev.preventDefault();
        closeAllFloating();
        ensureQldRefreshTimers();
        if (teleopOpen) setTeleopOpenState(false);
        else syncPanels();
      }
    } else if (lower === "/" && !searchOpen) {
      ev.preventDefault();
      openSearchModal();
    } else if (lower === "t" && !searchOpen) {
      ev.preventDefault();
      setTeleopOpenState(!teleopOpen);
    }
  });

  window.addEventListener("keyup", (ev: KeyboardEvent) => {
    if (DRIVE_KEY_CODES.has(ev.code)) {
      heldDriveKeys.delete(ev.code);
    }
  });

  window.addEventListener("hashchange", () => {
    const parsed = parseGlobeHash(window.location.hash);
    if (window.location.hash.length > 0) {
      const cleaned = serializeGlobeHash(parsed);
      if (cleaned !== window.location.hash) {
        window.history.replaceState(null, "", cleaned || window.location.pathname + window.location.search);
      }
    }
    const nextGd = parsed.utcImageryDate ?? "";
    if (nextGd !== utcImageryDate) {
      utcImageryDate = nextGd;
      if (nextGd) {
        dateInput.value = nextGd;
        dateStatus.textContent = `UTC ${nextGd}`;
        const nextSimDate = applyUtcDatePreservingTimeOfDay(nextGd, twinController?.getSimulationDate() ?? new Date());
        twinController?.setUtcImageryDate(nextGd);
        twinController?.setSimulationDate(nextSimDate);
        if (appTimeline.mode === "live") {
          renderLiveClockText(nextSimDate);
        }
      } else {
        dateInput.value = defaultUtcImageryDate();
        dateStatus.textContent = "Live UTC (default)";
        twinController?.setUtcImageryDate("");
        twinController?.resetToLiveNow();
        if (appTimeline.mode === "live") {
          renderLiveClockText(twinController?.getSimulationDate() ?? new Date());
        }
      }
    }
  });

  window.addEventListener("resize", () => {
    syncPanels();
    twinController?.resize();
  });

  window.addEventListener("pagehide", () => {
    graphAbort?.abort();
    solarAbort?.abort();
    if (solarWeatherPollTimer !== null) {
      window.clearInterval(solarWeatherPollTimer);
      solarWeatherPollTimer = null;
    }
    if (earthRefreshTimer !== null) {
      window.clearInterval(earthRefreshTimer);
      earthRefreshTimer = null;
    }
    twinController?.dispose();
    abortEarthTelemetryFetches();
    disconnectBridge(true);
  });

  // --- Boot Always-Live Digital Twin ---
  if (initialHash.utcImageryDate) {
    const bootSimDate = applyUtcDatePreservingTimeOfDay(initialHash.utcImageryDate, new Date());
    twinController.setUtcImageryDate(initialHash.utcImageryDate);
    twinController.setSimulationDate(bootSimDate);
    renderLiveClockText(bootSimDate);
  }
  syncContextualHud();
  syncQldUi();
  syncPanels();
  syncTeleopUi();
  renderPovState();
  twinController.start();

  // Immediately hydrate live 4D graph + NOAA SWPC space weather + Earth telemetry if starting on Earth
  void fetchAndRenderGraph();
  void fetchLiveSolarWeather();
  if (nearSurfaceBody === "earth") {
    earthTelemetryLoadedOnce = true;
    refreshActiveEarthLayers();
    syncSatellitesRefreshTimer();
  }

  solarWeatherPollTimer = window.setInterval(() => {
    if (!document.hidden) {
      void fetchLiveSolarWeather();
    }
  }, 300_000);

  earthRefreshTimer = window.setInterval(() => {
    if (document.hidden || nearSurfaceBody !== "earth") {
      return;
    }
    for (const key of activeLayers) {
      // Satellites have their own dedicated 10 s live SGP4 refresh timer
      if (key === "orbits") continue;
      void fetchTelemetryLayer(key, false);
    }
  }, 45_000);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", bootGlobeApp, { once: true });
} else {
  bootGlobeApp();
}
