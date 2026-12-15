/**
 * Customer-agnostic public MIT Fabric Overlay Host & `mountPactGlobe(el, config)` SDK
 * for PACT Globe (4D).
 *
 * Mounts the unified single-canvas WebGL2 Digital Twin engine inside any DOM container with:
 * - DEM terrain displacement (`terrarium` / `terrain-rgb`) + `sampleElevationM(lat, lon)`
 * - Reactive custom raster tile layers, GeoJSON overlays (Points/Lines/Polygons/3D Extrusions),
 *   and right-handed glTF/GLB 3D models seated on terrain without remounting
 * - Accurate 3D ray/screen `onFeatureSelect` & `onFeatureHover` callbacks
 * - Optional read-only public 4D feed pass-through (`publicTruthBaseUrl` + `publicFeeds`)
 * - Seamless `Live UTC` <-> `Project Schedule` (e.g. 2026-2036) `T` bar with clickable
 *   milestone & `compliance-clash` markers and `visibleFrom`/`visibleUntil` temporal filtering.
 */
import { AU_KM } from "../slices/solar/ephemeris.js";
import {
  clampTiltRad,
  DEG2RAD,
  getBodyPhysicalRadiusKm,
  getDefaultFocusDistanceKm,
  type TwinCameraState,
} from "./digital-twin-math.js";
import {
  createDigitalTwinRenderer,
  type DigitalTwinController,
  type TwinEnergyMarker,
  type TwinEventItem,
  type TwinFlightItem,
} from "./digital-twin.js";
import type {
  ConfidentialSeamDemoOptions,
  ConfidentialSeamDemoResult,
  FeatureSelectEvent,
  GeoJsonOverlaySpec,
  PactGlobeBasemap,
  PactGlobeConfig,
  PactGlobeFlyToTarget,
  PactGlobeHandle,
  PhysicsInspectorOptions,
  Timeline4dMode,
} from "./fabric-overlay-types.js";
import {
  fetchOrEvaluateConservationLedger,
  fetchPhysicsBoundary,
  fetchPhysicsJwks,
  fetchStandardsPhysics,
  postPhysicsCounterfactual,
  postSeamProof,
} from "./physics-client.js";
import {
  CONFIDENTIAL_SEAM_FLUX_IDS,
  CONFIDENTIAL_SEAM_SAT_IDS,
  executeConfidentialSeamDemo,
} from "./physics-seam-demo.js";
import {
  createPhysicsProvenancePanel,
  type PhysicsProvenancePanelController,
} from "./physics-drawer.js";
import {
  parseQldAirQualityEnvelope,
  parseQldEmergenciesEnvelope,
  parseQldPlanningEnvelope,
  parseQldSummaryEnvelope,
  parseQldTransitEnvelope,
  QLD_TRANSIT_REFRESH_MS,
  resolveQldPublicFeeds,
} from "./qld-state.js";
import {
  extractSpaceWeatherFromSolarEnvelope,
  formatUtcClockTimestamp,
  type SolarApiEnvelopeLike,
} from "./solar-state.js";
import type { GlobeGraphApiResponse } from "./map-helpers.js";
import {
  computeMilestoneTrackPercent,
  interpolateScheduleIso,
  isTiledSurfaceBody,
  normalizePublicTruthBaseUrl,
  resolvePublicFeedsFlags,
  resolveTimelineState,
} from "./tile-quadtree.js";

// Re-export all Fabric Overlay types, DEM decoders/sampler, GLB loader/ENU math, and First-Principles Physics SDK
export type {
  Aabb3D,
  AltitudeMode,
  CameraOrientationInput,
  ConfidentialSeamDemoOptions,
  ConfidentialSeamDemoResult,
  ConservationLedgerRequest,
  ConservationLedgerResponse,
  ConservationViolation,
  CorridorReference,
  CounterfactualCheckResult,
  CounterfactualParameters,
  CurtainLayerSpec,
  CurtainLiveMaskSpec,
  CustomRasterLayerSpec,
  DepthClipConfig,
  FabricBoundaryEnvelope,
  FeatureSelectEvent,
  FeatureSelectKind,
  FluxDomain,
  FluxOverlaySpec,
  GeoJsonFeature,
  GeoJsonFeatureCollection,
  GeoJsonGeometry,
  GeoJsonGeometryCollection,
  GeoJsonLineString,
  GeoJsonMultiLineString,
  GeoJsonMultiPoint,
  GeoJsonMultiPolygon,
  GeoJsonOverlaySpec,
  GeoJsonOverlayStyle,
  GeoJsonPoint,
  GeoJsonPolygon,
  GeoJsonPosition,
  Iso9223CorrosionClass,
  LedgerAssetInput,
  LedgerAssetVerification,
  LedgerCircularityInput,
  LedgerEnergyStreamsInput,
  LedgerMaterialInput,
  LedgerWaterStreamsInput,
  LiveSunChannel,
  LiveSunMode,
  LiveSunState,
  Model3dSpec,
  Model3dStatePatch,
  PactGlobeBasemap,
  PactGlobeCameraView,
  PactGlobeConfig,
  PactGlobeFlyToTarget,
  PactGlobeHandle,
  PactGlobeInitialBody,
  PactGlobeInitialView,
  PermittedQuantum,
  PhysicsAssetClass,
  PhysicsBoundaryResolveResponse,
  PhysicsCounterfactualRequest,
  PhysicsCounterfactualResponse,
  PhysicsDataSourceProvenance,
  PhysicsInspectorOptions,
  PhysicsJwksKey,
  PhysicsJwksResponse,
  PhysicsKeyTrustMode,
  PhysicsOpenHoldPoint,
  PhysicsProofEvaluator,
  PhysicsProofReceipt,
  PhysicsResolveDataSources,
  PhysicsResolveRequest,
  PhysicsResolveResponse,
  PublicFeedsConfig,
  QldPublicFeedsConfig,
  Sat3dClashResult,
  SatVolumeSpec,
  SatVolumeStatus,
  SeamCheckResult,
  SeamDemoScenario,
  SeamProofCheckKind,
  SeamProofReceipt,
  SeamProofRequest,
  SeamProofResponse,
  SerializedQInterval,
  SerializedRational,
  StandardPhysicsBinding,
  StandardsPhysicsQuery,
  StandardsPhysicsResponse,
  SubsolarPointState,
  SubsurfaceColorRamp,
  SubsurfaceColorStop,
  SubsurfaceModeConfig,
  SubsurfaceModeState,
  SubsurfaceSampleHit,
  SubsurfaceSampleResult,
  SurfaceMeshAnchor,
  SurfaceMeshFormat,
  SurfaceMeshSpec,
  TerrainDemConfig,
  TerrainDemEncoding,
  TimeWindow4D,
  Timeline4dConfig,
  Timeline4dMode,
  TimelineMilestone,
  TimelineMilestoneKind,
  TimelineMilestoneSeverity,
  TubularPathSpec,
} from "./fabric-overlay-types.js";

export {
  buildFluxOverlayBuffers,
  buildSatVolumeBuffers,
  checkSat3dClash,
  filterFluxOverlaysAtTime,
  filterSatVolumesAtTime,
  FLUX_DOMAIN_PROFILES,
  getFluxDomainProfile,
  getSatStatusStyle,
  pickFluxOverlayRay,
  pickSatVolumeRay,
  SAT_STATUS_STYLES,
  type FluxDomainProfile,
  type FluxOverlayBuffers,
  type SatStatusStyle,
  type SatVolumeBuffers,
} from "./physics-visuals.js";

export {
  fetchOrEvaluateConservationLedger,
  fetchPhysicsBoundary,
  fetchPhysicsJwks,
  fetchStandardsPhysics,
  isPhysicsProofReceipt,
  PactPhysicsApiError,
  PHYSICS_PROOF_EVALUATOR_ID,
  postPhysicsCounterfactual,
  postSeamProof,
  type PhysicsClientCallOptions,
  type PhysicsFetchLike,
} from "./physics-client.js";

export {
  buildConfidentialSeamDemoVisuals,
  buildSyntheticTwoFabricSeamRequest,
  CONFIDENTIAL_SEAM_ALL_CHECKS,
  CONFIDENTIAL_SEAM_FLUX_IDS,
  CONFIDENTIAL_SEAM_SAT_IDS,
  executeConfidentialSeamDemo,
  SYNTHETIC_FABRIC_A_LABEL,
  SYNTHETIC_FABRIC_B_LABEL,
  SYNTHETIC_SEAM_DEMO_LOCATION,
  type ConfidentialSeamDemoHostAdapter,
} from "./physics-seam-demo.js";

export {
  barycentricInTriangle2D,
  bodyFixedKmToGeo,
  buildCurtainBuffers,
  buildSubsurfaceModelRtcMatrix,
  buildSubsurfaceNormalMatrix,
  buildSurfaceMeshBuffers,
  buildTubularPathBuffers,
  closestRaySegmentDistance,
  computeEffectiveSubsurfaceElevM,
  computeFlyToDemPrefetchTiles,
  computeParallelTransportFrames,
  DEFAULT_SUBSURFACE_MODE_STATE,
  encodeSurfaceMeshBinary,
  geoToBodyFixedKm,
  haversineDistanceM,
  intersectRayTriangle,
  isElevationWithinDepthClip,
  isPointCutOut,
  isPointInClipPolygon,
  MAX_CLIP_POLYGON_VERTICES,
  normalizeClipPolygon,
  normalizeCurtainLiveMask,
  normalizeSubsurfaceMode,
  parseSurfaceMeshBinary,
  parseSurfaceMeshGlb,
  parseSurfaceMeshJson,
  pickCurtainRay,
  pickSurfaceMeshRay,
  pickTubularPathRay,
  sampleColorRamp,
  sampleSubsurfaceAtLatLon,
  SURFACE_MESH_BINARY_MAGIC,
  SURFACE_MESH_BINARY_VERSION,
  worldRayToAnchorLocalRay,
  type AnchorRelativeMeshBuffers,
  type CurtainMeshBuffers,
  type NormalizedCurtainLiveMask,
  type ParsedSurfaceMeshData,
  type SubsurfaceRayHit,
  type SubsurfaceSampleLayerInputs,
  type TubularPathBuffers,
} from "./subsurface-math.js";

export {
  buildDemTileUrl,
  decodeDemRgbElevationM,
  decodeTerrainRgbElevationM,
  decodeTerrariumElevationM,
  DEFAULT_DEM_MAX_CACHE_TILES,
  encodeTerrainRgb,
  encodeTerrariumRgb,
  isWithinDemBounds,
  latLonToDemTileFraction,
  TerrainDemSampler,
  type DemTileFraction,
  type DemTilePixels,
  type TerrainDemSamplerOptions,
} from "./terrain-dem.js";

export {
  buildRightHandedEnuBasis,
  buildRightHandedEnuMatrix,
  computeRotationDeterminant3x3,
  enuMatrixToWorldRtcMatrix,
  GLB_CHUNK_TYPE_BIN,
  GLB_CHUNK_TYPE_JSON,
  GLB_MAGIC,
  GLB_VERSION,
  GLTF_METERS_TO_KM,
  parseGlb,
  type EmbeddedGlbTexture,
  type ParsedGlbBounds,
  type ParsedGlbMaterial,
  type ParsedGlbPrimitive,
  type ParsedGlbScene,
  type RightHandedEnuBasis,
} from "./glb-loader.js";

export {
  computeMilestoneTrackPercent,
  DEFAULT_SCHEDULE_END_ISO,
  DEFAULT_SCHEDULE_START_ISO,
  filterModelsAtTime,
  filterOverlaysAtTime,
  interpolateScheduleIso,
  isWithinTemporalWindow,
  MAX_TILE_ZOOM,
  normalizePublicTruthBaseUrl,
  resolvePublicFeedsFlags,
  resolveTimelineState,
  type ResolvedTimelineState,
} from "./tile-quadtree.js";

export {
  QLD_REGION_PRESETS,
  resolveQldPublicFeeds,
  type QldRegionPreset,
  type ResolvedQldPublicFeeds,
} from "./qld-state.js";

const NEM_COORDS: Readonly<Record<string, readonly [number, number]>> = {
  QLD1: [153.0251, -27.4698],
  NSW1: [151.2093, -33.8688],
  VIC1: [144.9631, -37.8136],
  SA1: [138.6007, -34.9285],
  TAS1: [147.3272, -42.8821],
};

interface TelemetryEnvelopeLike {
  readonly mode: string;
  readonly items: readonly Record<string, unknown>[];
}

function createEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function resolveInitialSdkCamera(config: PactGlobeConfig): TwinCameraState {
  const initialBody = config.initialBody ?? "earth";
  const focusBodyId = initialBody === "system" ? "sun" : initialBody;
  if (config.initialView && isTiledSurfaceBody(focusBodyId)) {
    const r = getBodyPhysicalRadiusKm(focusBodyId);
    const allowUnderground = config.subsurfaceMode?.enabled === true && config.subsurfaceMode?.allowUndergroundCamera === true;
    const minAltKm = allowUnderground ? -50 : 0.025;
    const altKm =
      typeof config.initialView.altitudeKm === "number" && Number.isFinite(config.initialView.altitudeKm)
        ? Math.max(minAltKm, config.initialView.altitudeKm)
        : Math.max(25, r * 0.6);
    const tiltRad = clampTiltRad((config.initialView.pitchDeg ?? 20) * DEG2RAD, allowUnderground);
    const bearingRad = (config.initialView.bearingDeg ?? 0) * DEG2RAD;
    // Offset sub-camera point backward along -bearing so pitched initialView frames target (lat, lon) dead center
    const groundShiftKm = Math.min(r * 0.35, Math.max(0, altKm) * Math.tan(Math.min(1.38, tiltRad)));
    const shiftDeg = (groundShiftKm / r) * (180 / Math.PI);
    const latDeg = Math.max(-84, Math.min(84, config.initialView.lat - shiftDeg * Math.cos(bearingRad)));
    const cosLat = Math.max(0.15, Math.cos(config.initialView.lat * DEG2RAD));
    const lonDeg = config.initialView.lon - (shiftDeg * Math.sin(bearingRad)) / cosLat;
    return {
      focusBodyId,
      lonDeg,
      latDeg,
      distanceKm: r + altKm,
      tiltRad,
      bearingRad,
    };
  }
  if (focusBodyId === "sun") {
    return {
      focusBodyId: "sun",
      lonDeg: -45,
      latDeg: 34,
      distanceKm: 20 * AU_KM,
      tiltRad: 0,
      bearingRad: 0,
    };
  }
  return {
    focusBodyId,
    lonDeg: 135,
    latDeg: -22,
    distanceKm: getDefaultFocusDistanceKm(focusBodyId),
    tiltRad: 0.22,
    bearingRad: 0,
  };
}

/**
 * Mounts the customer-agnostic PACT Globe (4D) Fabric Overlay Host inside `el`.
 * All reactive updates (`updateOverlays`, `setRasterLayer`, `setModelState`, `setTerrainDem`,
 * `setTimelineMode`, `setTimelineTime`, etc.) mutate the live single-canvas WebGL2 engine in place
 * without remounting or losing the WebGL2 context.
 */
export function mountPactGlobe(el: HTMLElement, config: PactGlobeConfig = {}): PactGlobeHandle {
  if (!el) {
    throw new Error("mountPactGlobe requires a valid target HTMLElement");
  }

  let disposed = false;
  const root = createEl("div", "pg-sdk-root");
  root.dataset["sdk"] = "pact-globe";
  const canvasHost = createEl("div", "pg-sdk-canvas-host");
  root.append(canvasHost);
  el.replaceChildren(root);

  const initialCamera = resolveInitialSdkCamera(config);
  const initialBasemap: PactGlobeBasemap = config.basemap ?? "satellite";
  let timelineState = resolveTimelineState(config.timeline4d);
  let hasScheduleCapability =
    config.timeline4d !== undefined &&
    (config.timeline4d.mode === "schedule" ||
      config.timeline4d.startIso !== undefined ||
      config.timeline4d.endIso !== undefined ||
      (config.timeline4d.milestones?.length ?? 0) > 0);

  // Scoped HUD elements (optional via showHud !== false)
  let scaleBadge: HTMLElement | null = null;
  let btnTrueScale: HTMLButtonElement | null = null;
  let dockEl: HTMLElement | null = null;
  let liveControlsWrap: HTMLElement | null = null;
  let scheduleBarWrap: HTMLElement | null = null;
  let modeToggleWrap: HTMLElement | null = null;
  let btnModeLive: HTMLButtonElement | null = null;
  let btnModeSchedule: HTMLButtonElement | null = null;
  let scheduleSlider: HTMLInputElement | null = null;
  let scheduleStartLabel: HTMLElement | null = null;
  let scheduleEndLabel: HTMLElement | null = null;
  let milestoneLayerEl: HTMLElement | null = null;
  let dockDateText: HTMLElement | null = null;
  let activeTooltipEl: HTMLElement | null = null;
  const basemapButtons = new Map<PactGlobeBasemap, HTMLButtonElement>();

  const baseUrl = normalizePublicTruthBaseUrl(config.publicTruthBaseUrl);
  const initialLiveSunChannel = config.liveSunChannel ?? "304";

  const twin: DigitalTwinController = createDigitalTwinRenderer(canvasHost, initialCamera, {
    initialLiveSunChannel,
    liveSunApiBaseUrl: baseUrl,
    onSelectBody: () => {
      // Handled smoothly inside the single-canvas Digital Twin.
    },
    onPickFeature: () => {
      // Public 4D markers also emit normalized FeatureSelectEvent via onFeatureSelect.
    },
    onFeatureSelect: (event: FeatureSelectEvent) => {
      config.onFeatureSelect?.(event);
    },
    onFeatureHover: (event: FeatureSelectEvent | null) => {
      config.onFeatureHover?.(event);
    },
    onTelemetryTick: (telemetry) => {
      if (scaleBadge) {
        scaleBadge.textContent = telemetry.scaleShort;
        scaleBadge.title = telemetry.scaleFull;
      }
      if (dockDateText && timelineState.mode === "live") {
        dockDateText.textContent = formatUtcClockTimestamp(telemetry.simDate);
      }
    },
  });

  twin.setBasemapMode(initialBasemap);
  if (config.trueScale !== undefined) {
    twin.setTrueScale(Boolean(config.trueScale));
  }
  root.dataset["trueScale"] = twin.isTrueScale() ? "on" : "off";

  function syncTimelineUi(): void {
    root.dataset["timelineMode"] = timelineState.mode;
    root.dataset["timelineIso"] = timelineState.currentIso;
    if (!dockEl) return;

    const isSchedule = timelineState.mode === "schedule";
    dockEl.classList.toggle("pg-dock-schedule", isSchedule);
    if (modeToggleWrap) {
      modeToggleWrap.hidden = !hasScheduleCapability && !isSchedule;
    }
    if (btnModeLive && btnModeSchedule) {
      btnModeLive.classList.toggle("pg-btn-active", !isSchedule);
      btnModeLive.setAttribute("aria-pressed", String(!isSchedule));
      btnModeSchedule.classList.toggle("pg-btn-active", isSchedule);
      btnModeSchedule.setAttribute("aria-pressed", String(isSchedule));
    }
    if (liveControlsWrap) {
      liveControlsWrap.hidden = isSchedule;
    }
    if (scheduleBarWrap) {
      scheduleBarWrap.hidden = !isSchedule;
    }
    if (scheduleStartLabel) {
      scheduleStartLabel.textContent = timelineState.startIso.slice(0, 4);
    }
    if (scheduleEndLabel) {
      scheduleEndLabel.textContent = timelineState.endIso.slice(0, 4);
    }
    if (scheduleSlider) {
      const pct = computeMilestoneTrackPercent(timelineState.currentIso, timelineState.startIso, timelineState.endIso);
      scheduleSlider.value = String(Math.round(pct * 10));
    }
    if (dockDateText) {
      dockDateText.textContent = isSchedule
        ? timelineState.currentIso.slice(0, 10)
        : formatUtcClockTimestamp(twin.getSimulationDate());
    }
    renderMilestoneMarkers();
  }

  function renderMilestoneMarkers(): void {
    if (!milestoneLayerEl) return;
    milestoneLayerEl.replaceChildren();
    if (timelineState.mode !== "schedule") return;

    for (const ms of timelineState.milestones) {
      const pct = computeMilestoneTrackPercent(ms.isoDate, timelineState.startIso, timelineState.endIso);
      const kind = ms.kind ?? "milestone";
      const cls =
        kind === "compliance-clash" || ms.severity === "critical"
          ? "pg-milestone-marker pg-milestone-clash"
          : kind === "phase"
            ? "pg-milestone-marker pg-milestone-phase"
            : kind === "capture"
              ? "pg-milestone-marker pg-milestone-capture"
              : ms.severity === "warn"
                ? "pg-milestone-marker pg-milestone-warn"
                : "pg-milestone-marker";
      const btn = createEl("button", cls);
      btn.type = "button";
      btn.style.left = `${pct.toFixed(2)}%`;
      btn.dataset["milestoneId"] = ms.id;
      btn.dataset["milestoneKind"] = kind;
      btn.dataset["milestoneDate"] = ms.isoDate;
      const tipText = `${ms.label} (${ms.isoDate.slice(0, 10)})${ms.description ? ` — ${ms.description}` : ""}`;
      btn.title = tipText;
      btn.setAttribute("aria-label", tipText);

      const showTip = (): void => {
        if (!milestoneLayerEl) return;
        if (activeTooltipEl) activeTooltipEl.remove();
        const tip = createEl("div", "pg-milestone-tooltip", tipText);
        tip.style.left = `${pct.toFixed(2)}%`;
        milestoneLayerEl.append(tip);
        activeTooltipEl = tip;
      };
      const hideTip = (): void => {
        if (activeTooltipEl) {
          activeTooltipEl.remove();
          activeTooltipEl = null;
        }
      };
      btn.addEventListener("mouseenter", showTip);
      btn.addEventListener("focus", showTip);
      btn.addEventListener("mouseleave", hideTip);
      btn.addEventListener("blur", hideTip);
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const parsedMs = Date.parse(ms.isoDate);
        if (Number.isFinite(parsedMs)) {
          const nextIso = new Date(parsedMs).toISOString();
          timelineState = { ...timelineState, currentMs: parsedMs, currentIso: nextIso };
          twin.setPlaying(false);
          twin.setSimulationDate(new Date(parsedMs));
          syncTimelineUi();
          config.onTimelineChange?.(nextIso, "schedule");
        }
        config.onMilestoneSelect?.(ms);
      });
      milestoneLayerEl.append(btn);
    }
  }

  function applyTimelineMode(mode: Timeline4dMode, emitCallback: boolean): void {
    if (mode === "schedule") {
      hasScheduleCapability = true;
      const clampedMs = Math.max(timelineState.startMs, Math.min(timelineState.endMs, timelineState.currentMs));
      const iso = new Date(clampedMs).toISOString();
      timelineState = { ...timelineState, mode: "schedule", currentMs: clampedMs, currentIso: iso };
      twin.setPlaying(false);
      twin.setSimulationDate(new Date(clampedMs));
      syncTimelineUi();
      if (emitCallback) {
        config.onTimelineChange?.(iso, "schedule");
      }
    } else {
      const nowMs = Date.now();
      const iso = new Date(nowMs).toISOString();
      timelineState = { ...timelineState, mode: "live", currentMs: nowMs, currentIso: iso };
      twin.resetToLiveNow();
      syncTimelineUi();
      if (emitCallback) {
        config.onTimelineChange?.(iso, "live");
      }
    }
  }

  if (config.showHud !== false) {
    const topBar = createEl("div", "pg-sdk-top-bar");
    const navPill = createEl("div", "pg-surface pg-mode-pill");
    for (const [label, bodyId] of [
      ["System", "sun"],
      ["Earth", "earth"],
      ["Moon", "moon"],
      ["Mars", "mars"],
    ] as const) {
      const b = createEl("button", "pg-btn pg-btn-compact", label);
      b.type = "button";
      b.addEventListener("click", () => {
        if (bodyId === "sun") twin.flyToOverview();
        else twin.flyToBody(bodyId);
      });
      navPill.append(b);
    }
    const divider = createEl("span", "pg-pill-divider");
    navPill.append(divider);
    for (const mode of ["satellite", "dark", "light"] as const) {
      const b = createEl(
        "button",
        mode === initialBasemap ? "pg-btn pg-btn-compact pg-btn-active" : "pg-btn pg-btn-compact",
        mode === "satellite" ? "Sat" : mode === "dark" ? "Dark" : "Light",
      );
      b.type = "button";
      b.setAttribute("aria-pressed", String(mode === initialBasemap));
      b.addEventListener("click", () => handleSetBasemap(mode));
      basemapButtons.set(mode, b);
      navPill.append(b);
    }
    scaleBadge = createEl("span", "pg-scale-pill", "3D");
    navPill.append(scaleBadge);
    const initialTrueScale = twin.isTrueScale();
    btnTrueScale = createEl(
      "button",
      initialTrueScale
        ? "pg-btn pg-btn-compact pg-truescale-pill-btn pg-btn-active"
        : "pg-btn pg-btn-compact pg-truescale-pill-btn",
      "1:1 Scale",
    );
    btnTrueScale.type = "button";
    btnTrueScale.setAttribute("aria-pressed", String(initialTrueScale));
    btnTrueScale.dataset["trueScale"] = initialTrueScale ? "on" : "off";
    btnTrueScale.title = "Toggle 1:1 true physical scale across Sun, planets, moons, rings, and orbits";
    btnTrueScale.addEventListener("click", () => handleSetTrueScale(!twin.isTrueScale()));
    navPill.append(btnTrueScale);
    topBar.append(navPill);

    // Bottom T Bar (Live UTC <-> Project Schedule)
    dockEl = createEl("section", "pg-surface pg-sdk-dock");
    dockEl.setAttribute("aria-label", "4D timeline controls");
    dockEl.dataset["hud"] = "sdk-timeline-dock";

    modeToggleWrap = createEl("div", "pg-timeline-mode-toggle");
    modeToggleWrap.setAttribute("role", "group");
    modeToggleWrap.setAttribute("aria-label", "Timeline mode");
    btnModeLive = createEl("button", "pg-btn pg-timeline-mode-btn", "Live UTC");
    btnModeLive.type = "button";
    btnModeLive.dataset["timelineModeBtn"] = "live";
    btnModeLive.addEventListener("click", () => applyTimelineMode("live", true));

    btnModeSchedule = createEl("button", "pg-btn pg-timeline-mode-btn", "Schedule");
    btnModeSchedule.type = "button";
    btnModeSchedule.dataset["timelineModeBtn"] = "schedule";
    btnModeSchedule.addEventListener("click", () => applyTimelineMode("schedule", true));
    modeToggleWrap.append(btnModeLive, btnModeSchedule);

    liveControlsWrap = createEl("div", "pg-warp-group");
    const btnPlay = createEl("button", "pg-btn pg-btn-compact pg-btn-active", "⏸");
    btnPlay.type = "button";
    btnPlay.addEventListener("click", () => {
      const next = !twin.isPlaying();
      twin.setPlaying(next);
      btnPlay.textContent = next ? "⏸" : "▶";
      btnPlay.classList.toggle("pg-btn-active", next);
    });
    const btnNow = createEl("button", "pg-btn pg-btn-compact", "Live");
    btnNow.type = "button";
    btnNow.addEventListener("click", () => applyTimelineMode("live", true));
    liveControlsWrap.append(btnPlay, btnNow);

    scheduleBarWrap = createEl("div", "pg-schedule-bar");
    scheduleStartLabel = createEl("span", "pg-schedule-bound", timelineState.startIso.slice(0, 4));
    const trackWrap = createEl("div", "pg-schedule-track-wrap");
    scheduleSlider = document.createElement("input");
    scheduleSlider.type = "range";
    scheduleSlider.min = "0";
    scheduleSlider.max = "1000";
    scheduleSlider.step = "1";
    scheduleSlider.className = "pg-schedule-slider";
    scheduleSlider.setAttribute("aria-label", "Project schedule date scrubber");
    scheduleSlider.addEventListener("input", () => {
      const frac = Number(scheduleSlider!.value) / 1000;
      const iso = interpolateScheduleIso(frac, timelineState.startIso, timelineState.endIso);
      const ms = Date.parse(iso);
      timelineState = { ...timelineState, currentMs: ms, currentIso: iso };
      twin.setPlaying(false);
      twin.setSimulationDate(new Date(ms));
      if (dockDateText) {
        dockDateText.textContent = iso.slice(0, 10);
      }
      root.dataset["timelineIso"] = iso;
      config.onTimelineChange?.(iso, "schedule");
    });
    milestoneLayerEl = createEl("div", "pg-milestone-layer");
    trackWrap.append(scheduleSlider, milestoneLayerEl);
    scheduleEndLabel = createEl("span", "pg-schedule-bound", timelineState.endIso.slice(0, 4));
    scheduleBarWrap.append(scheduleStartLabel, trackWrap, scheduleEndLabel);

    dockDateText = createEl("span", "pg-solar-clock", timelineState.currentIso.slice(0, 10));
    dockEl.append(modeToggleWrap, liveControlsWrap, scheduleBarWrap, dockDateText);
    root.append(topBar, dockEl);
  }

  // Apply initial terrain, rasters, overlays, models, and timeline
  if (config.terrainDem) {
    twin.setTerrainDem(config.terrainDem);
  }
  if (config.customRasterLayers) {
    for (const layer of config.customRasterLayers) {
      twin.setRasterLayer(layer);
    }
  }
  if (config.geoJsonOverlays) {
    twin.updateOverlays(config.geoJsonOverlays);
  }
  if (config.models3d) {
    for (const model of config.models3d) {
      void twin.mountModel(model);
    }
  }
  if (config.subsurfaceMode) {
    twin.setSubsurfaceMode(config.subsurfaceMode);
  }
  if (config.depthClip !== undefined) {
    twin.setDepthClip(config.depthClip);
  }
  if (config.surfaceMeshes) {
    for (const mesh of config.surfaceMeshes) {
      void twin.setSurfaceMesh(mesh);
    }
  }
  if (config.curtainLayers) {
    for (const curtain of config.curtainLayers) {
      void twin.setCurtainLayer(curtain);
    }
  }
  if (config.tubularPaths) {
    twin.setTubularPaths(config.tubularPaths);
  }
  if (config.fluxOverlays) {
    twin.setFluxOverlays(config.fluxOverlays);
  }
  if (config.satVolumes) {
    twin.setSatVolumes(config.satVolumes);
  }
  applyTimelineMode(timelineState.mode, false);

  // Lazy on-demand Physics Provenance Inspector drawer (ZERO top-bar tab)
  let physicsDrawerEl: HTMLElement | null = null;
  let physicsPanel: PhysicsProvenancePanelController | null = null;

  function openPhysicsInspector(opts?: PhysicsInspectorOptions): void {
    if (disposed) return;
    if (!physicsDrawerEl || !physicsPanel) {
      physicsDrawerEl = createEl("aside", "pg-surface pg-drawer-left pg-sdk-physics-drawer");
      physicsDrawerEl.dataset["hud"] = "sdk-physics-inspector";
      physicsDrawerEl.setAttribute("aria-label", "Physics Provenance Inspector");

      const head = createEl("div", "pg-drawer-head");
      const title = createEl("h2", "pg-drawer-title", "Physics Provenance & Axioms");
      const closeBtn = createEl("button", "pg-btn pg-btn-compact", "Close");
      closeBtn.type = "button";
      closeBtn.addEventListener("click", () => {
        if (physicsDrawerEl) {
          physicsDrawerEl.hidden = true;
        }
      });
      head.append(title, closeBtn);

      const body = createEl("div", "pg-drawer-body");
      physicsPanel = createPhysicsProvenancePanel({
        apiBaseUrl: baseUrl,
        includeProofsSuite: true,
        getLocation: () => {
          const cam = twin.getCameraView();
          return Number.isFinite(cam.lat) && Number.isFinite(cam.lon) ? { lat: cam.lat, lon: cam.lon } : null;
        },
        onApplySeamVisuals: ({ satVolumes, fluxOverlays }) => {
          twin.setSatVolumes(satVolumes);
          twin.setFluxOverlays(fluxOverlays);
        },
        onClearSeamVisuals: () => {
          clearConfidentialSeamDemo();
        },
        onFlyToSite: (loc) => {
          flyToSeamDemoSite(loc);
        },
      });
      body.append(physicsPanel.element);
      physicsDrawerEl.append(head, body);
      root.append(physicsDrawerEl);
    }
    physicsDrawerEl.hidden = false;
    physicsPanel.hydrate(opts);
  }

  // --- Read-Only Public 4D Feed Pass-Through ---
  const feedFlags = resolvePublicFeedsFlags(config);
  const qldFeeds = resolveQldPublicFeeds(feedFlags.qld);
  const feedAbort = new AbortController();
  let feedPollTimer: number | null = null;
  let qldTransitTimer: number | null = null;
  let activeQldPlanningOverlays: readonly GeoJsonOverlaySpec[] = [];

  async function hydrateQldTransit(): Promise<void> {
    if (disposed || feedAbort.signal.aborted || !qldFeeds.transit) return;
    const bboxSuffix = qldFeeds.bboxQuery ? `?bbox=${encodeURIComponent(qldFeeds.bboxQuery)}` : "";
    try {
      const r = await fetch(`${baseUrl}/api/globe/qld/transit${bboxSuffix}`, {
        mode: "cors",
        signal: feedAbort.signal,
      });
      if (!r.ok || disposed || feedAbort.signal.aborted) return;
      const parsed = parseQldTransitEnvelope(await r.json());
      if (parsed && !disposed) {
        twin.setQldTransit(parsed.items, true);
        root.dataset["publicQldTransitCount"] = String(parsed.items.length);
      }
    } catch {
      // Offline or aborted.
    }
  }

  async function hydratePublicFeeds(): Promise<void> {
    if (disposed || feedAbort.signal.aborted) return;
    const signal = feedAbort.signal;

    const tasks: Promise<void>[] = [];
    if (feedFlags.graph) {
      tasks.push(
        fetch(`${baseUrl}/api/globe/graph`, { mode: "cors", signal })
          .then((r) => (r.ok ? (r.json() as Promise<GlobeGraphApiResponse>) : null))
          .then((data) => {
            if (data && !disposed) {
              twin.setEarthGraph(data);
              root.dataset["publicGraphLoaded"] = "true";
            }
          })
          .catch(() => {}),
      );
    }
    if (feedFlags.solar) {
      tasks.push(
        fetch(`${baseUrl}/api/globe/solar`, { mode: "cors", signal })
          .then((r) => (r.ok ? (r.json() as Promise<SolarApiEnvelopeLike>) : null))
          .then((payload) => {
            if (payload && !disposed) {
              twin.setSpaceWeather(extractSpaceWeatherFromSolarEnvelope(payload));
              root.dataset["publicSolarLoaded"] = "true";
            }
          })
          .catch(() => {}),
      );
    }
    if (feedFlags.energy) {
      tasks.push(
        fetch(`${baseUrl}/api/globe/energy`, { mode: "cors", signal })
          .then((r) => (r.ok ? (r.json() as Promise<TelemetryEnvelopeLike>) : null))
          .then((payload) => {
            if (!payload || disposed || !Array.isArray(payload.items)) return;
            const markers: TwinEnergyMarker[] = [];
            for (const item of payload.items) {
              if (item["kind"] !== "region") continue;
              const id = String(item["id"] ?? "");
              const coords = NEM_COORDS[id];
              if (!coords) continue;
              const rrp = typeof item["rrp"] === "number" ? `$${item["rrp"].toFixed(2)}/MWh` : "n/a";
              const mw = typeof item["demandMw"] === "number" ? `${Math.round(item["demandMw"])} MW` : "n/a";
              markers.push({ id, label: id, lon: coords[0], lat: coords[1], rrpText: `${rrp} · ${mw}` });
            }
            twin.setEnergyMarkers(markers, true);
            root.dataset["publicEnergyCount"] = String(markers.length);
          })
          .catch(() => {}),
      );
    }
    if (feedFlags.flights) {
      const cam = twin.getCameraState();
      tasks.push(
        fetch(
          `${baseUrl}/api/globe/flights?lat=${cam.latDeg.toFixed(2)}&lon=${cam.lonDeg.toFixed(2)}&dist=250`,
          { mode: "cors", signal },
        )
          .then((r) => (r.ok ? (r.json() as Promise<TelemetryEnvelopeLike>) : null))
          .then((payload) => {
            if (!payload || disposed || !Array.isArray(payload.items)) return;
            const items: TwinFlightItem[] = [];
            for (const i of payload.items) {
              if (typeof i["lat"] === "number" && typeof i["lon"] === "number") {
                const altFt = typeof i["altBaroFt"] === "number" ? i["altBaroFt"] : 32_000;
                items.push({
                  icao: String(i["icao"] ?? ""),
                  callsign: String(i["callsign"] ?? i["icao"] ?? "ACFT"),
                  lon: i["lon"],
                  lat: i["lat"],
                  altitudeKm: Math.max(1, altFt * 0.0003048),
                });
              }
            }
            twin.setFlights(items, true);
            root.dataset["publicFlightsCount"] = String(items.length);
          })
          .catch(() => {}),
      );
    }
    if (feedFlags.earthEvents) {
      tasks.push(
        fetch(`${baseUrl}/api/globe/earth-events`, { mode: "cors", signal })
          .then((r) => (r.ok ? (r.json() as Promise<TelemetryEnvelopeLike>) : null))
          .then((payload) => {
            if (!payload || disposed || !Array.isArray(payload.items)) return;
            const items: TwinEventItem[] = [];
            for (const i of payload.items) {
              if (typeof i["lat"] === "number" && typeof i["lon"] === "number") {
                items.push({
                  id: String(i["id"] ?? ""),
                  title: String(i["title"] ?? "Earth Event"),
                  category: String(i["category"] ?? "Natural Event"),
                  lon: i["lon"],
                  lat: i["lat"],
                });
              }
            }
            twin.setEarthEvents(items, true);
            root.dataset["publicEarthEventsCount"] = String(items.length);
          })
          .catch(() => {}),
      );
    }
    if (feedFlags.weather) {
      tasks.push(
        fetch(`${baseUrl}/api/globe/weather`, { mode: "cors", signal })
          .then((r) => (r.ok ? r.json() : null))
          .then((payload) => {
            if (payload && !disposed) {
              root.dataset["publicWeatherLoaded"] = "true";
            }
          })
          .catch(() => {}),
      );
    }
    if (feedFlags.truth) {
      tasks.push(
        fetch(`${baseUrl}/api/v1/pact/truth`, { mode: "cors", signal })
          .then((r) => (r.ok ? (r.json() as Promise<{ readonly items?: readonly unknown[] }>) : null))
          .then((payload) => {
            if (payload && !disposed && Array.isArray(payload.items)) {
              root.dataset["publicTruthCount"] = String(payload.items.length);
            }
          })
          .catch(() => {}),
      );
    }
    if (qldFeeds.enabled) {
      if (qldFeeds.energyQld1) {
        tasks.push(
          fetch(`${baseUrl}/api/globe/qld`, { mode: "cors", signal })
            .then((r) => (r.ok ? r.json() : null))
            .then((payload) => {
              const parsed = parseQldSummaryEnvelope(payload);
              if (parsed && !disposed) {
                twin.setQldEnergyMarkers(parsed.energyMarkers, true);
                root.dataset["publicQldEnergyCount"] = String(parsed.energyMarkers.length);
              }
            })
            .catch(() => {}),
        );
      }
      if (qldFeeds.transit) {
        tasks.push(hydrateQldTransit());
      }
      if (qldFeeds.airQuality) {
        tasks.push(
          fetch(`${baseUrl}/api/globe/qld/air-quality`, { mode: "cors", signal })
            .then((r) => (r.ok ? r.json() : null))
            .then((payload) => {
              const parsed = parseQldAirQualityEnvelope(payload);
              if (parsed && !disposed) {
                twin.setQldAirQuality(parsed.items, true);
                root.dataset["publicQldAirCount"] = String(parsed.items.length);
              }
            })
            .catch(() => {}),
        );
      }
      if (qldFeeds.emergencies) {
        tasks.push(
          fetch(`${baseUrl}/api/globe/qld/emergencies`, { mode: "cors", signal })
            .then((r) => (r.ok ? r.json() : null))
            .then((payload) => {
              const parsed = parseQldEmergenciesEnvelope(payload);
              if (parsed && !disposed) {
                twin.setQldIncidents(parsed.incidents, true);
                root.dataset["publicQldIncidentsCount"] = String(parsed.incidents.length);
              }
            })
            .catch(() => {}),
        );
      }
      if (qldFeeds.planning) {
        const bboxSuffix = qldFeeds.bboxQuery ? `?bbox=${encodeURIComponent(qldFeeds.bboxQuery)}` : "";
        tasks.push(
          fetch(`${baseUrl}/api/globe/qld/planning${bboxSuffix}`, { mode: "cors", signal })
            .then((r) => (r.ok ? r.json() : null))
            .then((payload) => {
              const parsed = parseQldPlanningEnvelope(payload);
              if (parsed && !disposed) {
                activeQldPlanningOverlays = [parsed.sdaOverlay, parsed.pdaOverlay];
                for (const ov of activeQldPlanningOverlays) {
                  twin.upsertOverlay(ov);
                }
                root.dataset["publicQldPlanningCount"] = String(parsed.sdaCount + parsed.pdaCount);
              }
            })
            .catch(() => {}),
        );
      }
    }
    await Promise.all(tasks);
  }

  const anyPublicFeedEnabled =
    feedFlags.energy ||
    feedFlags.flights ||
    feedFlags.solar ||
    feedFlags.earthEvents ||
    feedFlags.weather ||
    feedFlags.graph ||
    feedFlags.truth ||
    qldFeeds.enabled;
  if (anyPublicFeedEnabled) {
    void hydratePublicFeeds();
    if (typeof window !== "undefined") {
      feedPollTimer = window.setInterval(() => {
        if (!document.hidden) {
          void hydratePublicFeeds();
        }
      }, 60_000);
      if (qldFeeds.transit) {
        qldTransitTimer = window.setInterval(() => {
          if (!document.hidden) {
            void hydrateQldTransit();
          }
        }, QLD_TRANSIT_REFRESH_MS);
      }
    }
  }

  // Responsive container resize
  let resizeObserver: ResizeObserver | null = null;
  const onWinResize = (): void => {
    if (!disposed) twin.resize();
  };
  if (typeof ResizeObserver === "function") {
    resizeObserver = new ResizeObserver(() => {
      if (!disposed) twin.resize();
    });
    resizeObserver.observe(root);
  }
  if (typeof window !== "undefined") {
    window.addEventListener("resize", onWinResize);
  }

  twin.start();

  function handleSetBasemap(basemap: PactGlobeBasemap): void {
    twin.setBasemapMode(basemap);
    for (const [m, btn] of basemapButtons.entries()) {
      const active = m === basemap;
      btn.classList.toggle("pg-btn-active", active);
      btn.setAttribute("aria-pressed", String(active));
    }
  }

  function handleSetTrueScale(enabled: boolean): void {
    const next = Boolean(enabled);
    twin.setTrueScale(next);
    root.dataset["trueScale"] = next ? "on" : "off";
    if (btnTrueScale) {
      btnTrueScale.setAttribute("aria-pressed", String(next));
      btnTrueScale.dataset["trueScale"] = next ? "on" : "off";
      btnTrueScale.classList.toggle("pg-btn-active", next);
    }
  }

  function handleFlyTo(target: PactGlobeFlyToTarget): void {
    const bodyId = target.bodyId ?? twin.getFocusBodyId();
    const minAltKm = twin.getSubsurfaceMode().allowUndergroundCamera ? -50 : 0.025;
    if (isTiledSurfaceBody(bodyId) && target.lat !== undefined && target.lon !== undefined) {
      const r = getBodyPhysicalRadiusKm(bodyId);
      const altKm = target.altitudeKm ?? Math.max(5, twin.getCameraState().distanceKm - r);
      twin.flyToBody(bodyId, {
        lonDeg: target.lon,
        latDeg: target.lat,
        distanceKm: r + Math.max(minAltKm, altKm),
        ...(target.durationMs !== undefined ? { durationMs: target.durationMs } : {}),
        instant: target.durationMs === 0,
      });
    } else if (bodyId === "system" || bodyId === "sun") {
      twin.flyToOverview(target.durationMs === 0);
    } else {
      twin.flyToBody(bodyId, {
        ...(target.lat !== undefined ? { latDeg: target.lat } : {}),
        ...(target.lon !== undefined ? { lonDeg: target.lon } : {}),
        ...(target.altitudeKm !== undefined
          ? { distanceKm: getBodyPhysicalRadiusKm(bodyId) + Math.max(minAltKm, target.altitudeKm) }
          : {}),
        ...(target.durationMs !== undefined ? { durationMs: target.durationMs } : {}),
        instant: target.durationMs === 0,
      });
    }
  }

  function flyToSeamDemoSite(loc: { readonly lat: number; readonly lon: number }): void {
    const r = getBodyPhysicalRadiusKm("earth");
    const altKm = 0.56;
    const tiltRad = 0.62;
    const bearingRad = 0.14;
    const groundShiftKm = altKm * Math.tan(tiltRad);
    const shiftDeg = (groundShiftKm / r) * (180 / Math.PI);
    const cosLat = Math.max(0.15, Math.cos(loc.lat * DEG2RAD));
    twin.flyToBody("earth", {
      latDeg: loc.lat - shiftDeg * Math.cos(bearingRad),
      lonDeg: loc.lon - (shiftDeg * Math.sin(bearingRad)) / cosLat,
      distanceKm: r + altKm,
      tiltRad,
      bearingRad,
      durationMs: 900,
    });
  }

  function clearConfidentialSeamDemo(): void {
    for (const id of CONFIDENTIAL_SEAM_SAT_IDS) {
      twin.removeSatVolume(id);
    }
    for (const id of CONFIDENTIAL_SEAM_FLUX_IDS) {
      twin.removeFluxOverlay(id);
    }
  }

  function handleRunConfidentialSeamDemo(
    opts?: ConfidentialSeamDemoOptions,
  ): Promise<ConfidentialSeamDemoResult> {
    return executeConfidentialSeamDemo(
      {
        postSeamProof: (req) => postSeamProof(baseUrl, req, { signal: feedAbort.signal }),
        setSatVolumes: (volumes) => twin.setSatVolumes(volumes),
        setFluxOverlays: (overlays) => twin.setFluxOverlays(overlays),
        flyToSite: (loc) => flyToSeamDemoSite(loc),
      },
      opts,
    );
  }

  return {
    sampleElevationM: (lat, lon) => twin.sampleElevationM(lat, lon),
    sampleElevationAsync: (lat, lon) => twin.sampleElevationAsync(lat, lon),
    updateOverlays: (overlays) => {
      twin.updateOverlays(overlays);
      for (const qldOv of activeQldPlanningOverlays) {
        twin.upsertOverlay(qldOv);
      }
    },
    setOverlayVisibility: (id, visible) => twin.setOverlayVisibility(id, visible),
    removeOverlay: (id) => twin.removeOverlay(id),
    setRasterLayer: (layer) => twin.setRasterLayer(layer),
    removeRasterLayer: (id) => twin.removeRasterLayer(id),
    mountModel: (model) => twin.mountModel(model),
    setModelState: (modelId, patch) => twin.setModelState(modelId, patch),
    removeModel: (modelId) => twin.removeModel(modelId),
    setTerrainDem: (demConfig) => twin.setTerrainDem(demConfig),
    setSubsurfaceMode: (opts) => twin.setSubsurfaceMode(opts),
    getSubsurfaceMode: () => twin.getSubsurfaceMode(),
    setSurfaceMesh: (spec) => twin.setSurfaceMesh(spec),
    removeSurfaceMesh: (id) => twin.removeSurfaceMesh(id),
    setCurtainLayer: (spec) => twin.setCurtainLayer(spec),
    removeCurtainLayer: (id) => twin.removeCurtainLayer(id),
    setTubularPaths: (paths) => twin.setTubularPaths(paths),
    removeTubularPath: (id) => twin.removeTubularPath(id),
    setFluxOverlays: (overlays) => twin.setFluxOverlays(overlays),
    removeFluxOverlay: (id) => twin.removeFluxOverlay(id),
    setSatVolumes: (volumes) => twin.setSatVolumes(volumes),
    removeSatVolume: (id) => twin.removeSatVolume(id),
    resolvePhysicsBoundary: (req) => fetchPhysicsBoundary(baseUrl, req, { signal: feedAbort.signal }),
    verifyPhysicsCounterfactual: (req) => postPhysicsCounterfactual(baseUrl, req, { signal: feedAbort.signal }),
    verifySeamProof: (req) => postSeamProof(baseUrl, req, { signal: feedAbort.signal }),
    fetchPhysicsJwks: () => fetchPhysicsJwks(baseUrl, { signal: feedAbort.signal }),
    runConfidentialSeamDemo: (opts) => handleRunConfidentialSeamDemo(opts),
    clearConfidentialSeamDemo,
    fetchStandardsPhysicsBindings: (query) => fetchStandardsPhysics(baseUrl, query, { signal: feedAbort.signal }),
    evaluateConservationLedger: (req) => fetchOrEvaluateConservationLedger(baseUrl, req, { signal: feedAbort.signal }),
    openPhysicsInspector,
    setDepthClip: (clip) => twin.setDepthClip(clip),
    getDepthClip: () => twin.getDepthClip(),
    sampleSubsurface: (lat, lon) => twin.sampleSubsurface(lat, lon),
    zoomBy: (factor, screenAnchor) => twin.zoomBy(factor, screenAnchor),
    setOrientation: (orientation) => twin.setOrientation(orientation),
    getCameraView: () => twin.getCameraView(),
    setTimelineConfig: (tlConfig) => {
      timelineState = resolveTimelineState(tlConfig);
      hasScheduleCapability =
        tlConfig.mode === "schedule" ||
        tlConfig.startIso !== undefined ||
        tlConfig.endIso !== undefined ||
        (tlConfig.milestones?.length ?? 0) > 0;
      applyTimelineMode(timelineState.mode, true);
    },
    setTimelineMode: (mode) => applyTimelineMode(mode, true),
    setTimelineTime: (isoDate) => {
      const ms = Date.parse(isoDate);
      if (!Number.isFinite(ms)) return;
      const clampedMs =
        timelineState.mode === "schedule"
          ? Math.max(timelineState.startMs, Math.min(timelineState.endMs, ms))
          : ms;
      const canonical = new Date(clampedMs).toISOString();
      timelineState = { ...timelineState, currentMs: clampedMs, currentIso: canonical };
      twin.setSimulationDate(new Date(clampedMs));
      syncTimelineUi();
      config.onTimelineChange?.(canonical, timelineState.mode);
    },
    flyTo: handleFlyTo,
    setBasemap: handleSetBasemap,
    setTrueScale: handleSetTrueScale,
    isTrueScale: () => twin.isTrueScale(),
    setLiveSunChannel: (channel) => {
      twin.setLiveSunChannel(channel);
      root.dataset["sunChannel"] = twin.getLiveSunState().channel;
    },
    getLiveSunState: () => twin.getLiveSunState(),
    setSubsolarSpotlight: (enabled) => twin.setSubsolarSpotlight(enabled),
    getSubsolarPoint: () => twin.getSubsolarPoint(),
    setSubsolarPaintEnabled: (enabled) => twin.setSubsolarPaintEnabled(enabled),
    paintSubsolarYear: () => twin.paintSubsolarYear(),
    clearSubsolarPaint: () => twin.clearSubsolarPaint(),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      feedAbort.abort();
      if (feedPollTimer !== null && typeof window !== "undefined") {
        window.clearInterval(feedPollTimer);
        feedPollTimer = null;
      }
      if (qldTransitTimer !== null && typeof window !== "undefined") {
        window.clearInterval(qldTransitTimer);
        qldTransitTimer = null;
      }
      physicsPanel?.dispose();
      physicsPanel = null;
      physicsDrawerEl?.remove();
      physicsDrawerEl = null;
      activeQldPlanningOverlays = [];
      resizeObserver?.disconnect();
      if (typeof window !== "undefined") {
        window.removeEventListener("resize", onWinResize);
      }
      twin.dispose();
      el.replaceChildren();
    },
  };
}
