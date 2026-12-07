/**
 * Interactive 3D Solar System Orrery Canvas Renderer for PACT System (4D).
 * - Pure procedural Canvas 2D with true 3D perspective camera, depth sorting,
 *   sunward directional lighting, 2-pass 3D tilted planetary rings (Saturn & Uranus),
 *   multi-layer celestial starfield, Keplerian asteroid belt, inclined 3D orbits,
 *   real-time orbiting moons, deep-space spacecraft markers, and animated light-time
 *   signal pulse from Earth to the selected body.
 * - Zero external network requests, zero new CSP origins, zero background CPU when paused.
 */
import {
  computeSolarSystemSnapshot,
  getSolarBodyMetadata,
  sampleBodyOrbitPath,
  sampleMoonLocalOrbitPath,
  SOLAR_SYSTEM_BODIES,
  type OrbitPathPoint,
  type SolarBodyMetadata,
  type SolarBodyState,
} from "../slices/solar/ephemeris.js";
import {
  clampCameraPitch,
  clampCameraZoom,
  computeCameraBasis,
  formatLightTimeSeconds,
  mapHeliocentricAuToScene,
  mapMoonLocalOffsetToScene,
  mapOrreryRadius,
  mapSolarBodiesToScenePositions,
  projectWorldPoint,
  recommendedFocusZoomForBody,
  resolveVisualParentId,
  type CameraBasis,
  type ProjectedScreenPoint,
  type SolarCameraState,
  type SolarScaleMode,
  type SolarSpaceWeatherSummaryLike,
  type Vec3,
} from "./solar-state.js";

export interface SolarSystemRendererCallbacks {
  readonly onSelectBody: (body: SolarBodyState, meta: SolarBodyMetadata | null) => void;
  readonly onEnterEarthSurface: () => void;
  readonly onTelemetryTick: (
    simDate: Date,
    snapshot: readonly SolarBodyState[],
    selectedBody: SolarBodyState | null,
    cameraZoom: number,
    scaleMode: SolarScaleMode,
  ) => void;
}

export interface SolarSystemController {
  start(): void;
  pause(): void;
  dispose(): void;
  resize(): void;
  isRunning(): boolean;
  focusBody(bodyId: string, zoomOverride?: number): void;
  resetView(): void;
  setScaleMode(mode: SolarScaleMode): void;
  getScaleMode(): SolarScaleMode;
  setShowOrbits(visible: boolean): void;
  getShowOrbits(): boolean;
  setPlaying(playing: boolean): void;
  isPlaying(): boolean;
  setTimeWarpMultiplier(multiplier: number): void;
  getTimeWarpMultiplier(): number;
  setSimulationDate(date: Date): void;
  getSimulationDate(): Date;
  resetToLiveNow(): void;
  setSpaceWeather(weather: SolarSpaceWeatherSummaryLike | null): void;
  getSelectedBodyId(): string;
  getLatestSnapshot(): readonly SolarBodyState[];
  getCameraZoom(): number;
}

interface StarParticle {
  readonly dir: Vec3;
  readonly size: number;
  readonly alpha: number;
  readonly color: string;
  readonly phase: number;
}

interface AsteroidDot {
  readonly rAu: number;
  readonly angle0: number;
  readonly inclRad: number;
  readonly nodeRad: number;
  readonly omegaRadPerDay: number;
  readonly size: number;
  readonly alpha: number;
}

interface ProjectedBodyDrawItem {
  readonly state: SolarBodyState;
  readonly meta: SolarBodyMetadata | null;
  readonly worldPos: Vec3;
  readonly screen: ProjectedScreenPoint;
  readonly radiusPx: number;
  readonly parentId: string | null;
}

function createMulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function generateCelestialStarfield(count: number): readonly StarParticle[] {
  const rand = createMulberry32(0x50414354);
  const palette = ["#f8fafc", "#e0f2fe", "#dbeafe", "#fef3c7", "#fde68a", "#cbd5e1"];
  const stars: StarParticle[] = [];
  for (let i = 0; i < count; i += 1) {
    const u = rand() * 2 - 1;
    const theta = rand() * Math.PI * 2;
    const s = Math.sqrt(Math.max(0, 1 - u * u));
    const bright = rand();
    stars.push({
      dir: { x: s * Math.cos(theta), y: s * Math.sin(theta), z: u },
      size: bright > 0.92 ? 1.85 : bright > 0.72 ? 1.3 : 0.85,
      alpha: 0.28 + bright * 0.68,
      color: palette[Math.floor(rand() * palette.length)] ?? "#f8fafc",
      phase: rand() * Math.PI * 2,
    });
  }
  return stars;
}

function generateAsteroidBelt(count: number): readonly AsteroidDot[] {
  const rand = createMulberry32(0x41535452);
  const dots: AsteroidDot[] = [];
  for (let i = 0; i < count; i += 1) {
    const rAu = 2.15 + rand() * 1.18;
    const periodDays = 365.25 * Math.pow(rAu, 1.5);
    dots.push({
      rAu,
      angle0: rand() * Math.PI * 2,
      inclRad: (rand() - 0.5) * 0.24,
      nodeRad: rand() * Math.PI * 2,
      omegaRadPerDay: (Math.PI * 2) / periodDays,
      size: 0.8 + rand() * 0.9,
      alpha: 0.16 + rand() * 0.28,
    });
  }
  return dots;
}

function computeBodyVisualRadiusPx(
  state: SolarBodyState,
  screenScale: number,
  isSelected: boolean,
  isFocusedParent: boolean,
): number {
  let baseSceneRadius: number;
  switch (state.id) {
    case "sun":
      baseSceneRadius = 14.5;
      break;
    case "jupiter":
      baseSceneRadius = 7.4;
      break;
    case "saturn":
      baseSceneRadius = 6.4;
      break;
    case "uranus":
      baseSceneRadius = 4.6;
      break;
    case "neptune":
      baseSceneRadius = 4.5;
      break;
    case "earth":
      baseSceneRadius = 4.1;
      break;
    case "venus":
      baseSceneRadius = 3.8;
      break;
    case "mars":
      baseSceneRadius = 3.3;
      break;
    case "mercury":
      baseSceneRadius = 2.5;
      break;
    case "pluto":
    case "ceres":
      baseSceneRadius = 2.3;
      break;
    default:
      baseSceneRadius = state.kind === "spacecraft" ? 3.0 : state.kind === "moon" ? 1.85 : 3.0;
  }

  const raw = baseSceneRadius * screenScale * 0.82;
  const minPx =
    state.id === "sun"
      ? 14
      : state.kind === "planet"
        ? 4.6
        : state.kind === "spacecraft"
          ? 4.2
          : state.kind === "moon"
            ? isSelected || isFocusedParent
              ? 3.4
              : 2.2
            : 3.4;
  const maxPx =
    state.id === "sun"
      ? 68
      : state.kind === "planet"
        ? 44
        : state.kind === "spacecraft"
          ? 11
          : 18;
  return Math.max(minPx, Math.min(maxPx, raw));
}

function hexToRgb(hex: string): readonly [number, number, number] {
  const clean = hex.replace("#", "").trim();
  if (clean.length === 6) {
    const n = Number.parseInt(clean, 16);
    if (Number.isFinite(n)) {
      return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    }
  }
  return [148, 163, 184];
}

function rgbaFromHex(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
}

function shiftHexColor(hex: string, factor: number): string {
  const [r, g, b] = hexToRgb(hex);
  const clamp = (v: number): number => Math.max(0, Math.min(255, Math.round(v)));
  return `rgb(${clamp(r * factor)}, ${clamp(g * factor)}, ${clamp(b * factor)})`;
}

export function createSolarSystemRenderer(
  hostContainer: HTMLElement,
  callbacks: SolarSystemRendererCallbacks,
): SolarSystemController {
  const canvas = document.createElement("canvas");
  canvas.className = "pg-solar-canvas";
  canvas.setAttribute("aria-label", "Interactive 3D PACT Solar System viewport");
  hostContainer.replaceChildren(canvas);

  const ctx = canvas.getContext("2d");

  const stars = generateCelestialStarfield(440);
  const asteroids = generateAsteroidBelt(360);
  const metaById = new Map<string, SolarBodyMetadata>();
  for (const m of SOLAR_SYSTEM_BODIES) {
    metaById.set(m.id, m);
  }

  let cssWidth = Math.max(320, hostContainer.clientWidth || window.innerWidth || 1280);
  let cssHeight = Math.max(200, hostContainer.clientHeight || window.innerHeight || 720);
  let dpr = Math.min(2, window.devicePixelRatio || 1);

  let running = false;
  let disposed = false;
  let rafId: number | null = null;
  let lastFrameMs = 0;
  let lastUiTickMs = 0;
  let pulsePhase = 0;

  let simTimeMs = Date.now();
  let playing = true;
  let timeWarpMultiplier = 1;
  let scaleMode: SolarScaleMode = "orrery";
  let showOrbits = true;
  let spaceWeather: SolarSpaceWeatherSummaryLike | null = null;

  let selectedBodyId = "sun";
  let hoveredBodyId: string | null = null;

  let camera: SolarCameraState = {
    target: { x: 0, y: 0, z: 0 },
    azimuthRad: -0.78,
    pitchRad: 0.48,
    zoom: 0.85,
  };
  let desiredZoom = 0.85;
  let desiredPitchRad = 0.48;
  let desiredAzimuthRad = -0.78;

  let latestSnapshot: readonly SolarBodyState[] = computeSolarSystemSnapshot(new Date(simTimeMs));
  let latestProjectedBodies: readonly ProjectedBodyDrawItem[] = [];

  // Cached heliocentric & moon orbit samples (recomputed when epoch shifts by > 30 days)
  let orbitCacheEpochMs = Number.NaN;
  const heliocentricOrbitCache = new Map<string, readonly OrbitPathPoint[]>();
  const moonLocalOrbitCache = new Map<string, readonly OrbitPathPoint[]>();

  function refreshOrbitCachesIfNeeded(epochMs: number): void {
    if (Number.isFinite(orbitCacheEpochMs) && Math.abs(epochMs - orbitCacheEpochMs) < 30 * 86_400_000) {
      return;
    }
    orbitCacheEpochMs = epochMs;
    const atUtc = new Date(epochMs);
    heliocentricOrbitCache.clear();
    moonLocalOrbitCache.clear();
    for (const meta of SOLAR_SYSTEM_BODIES) {
      if (meta.id === "sun") {
        continue;
      }
      if (meta.kind === "moon") {
        moonLocalOrbitCache.set(meta.id, sampleMoonLocalOrbitPath(meta.id, atUtc, 48));
      } else {
        const segs = meta.kind === "spacecraft" ? 48 : 96;
        heliocentricOrbitCache.set(meta.id, sampleBodyOrbitPath(meta.id, atUtc, segs));
      }
    }
  }

  function resize(): void {
    if (disposed) {
      return;
    }
    cssWidth = Math.max(240, hostContainer.clientWidth || window.innerWidth || 1280);
    cssHeight = Math.max(180, hostContainer.clientHeight || window.innerHeight || 720);
    dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(cssWidth * dpr);
    canvas.height = Math.round(cssHeight * dpr);
    if (!running) {
      renderFrame(0);
    }
  }

  function pickBodyAtScreen(clientX: number, clientY: number): ProjectedBodyDrawItem | null {
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    let best: ProjectedBodyDrawItem | null = null;
    let bestScore = Number.POSITIVE_INFINITY;
    for (const item of latestProjectedBodies) {
      if (!item.screen.visible) {
        continue;
      }
      const hitRadius = Math.max(16, item.radiusPx + 7);
      const dist = Math.hypot(x - item.screen.x, y - item.screen.y);
      if (dist <= hitRadius) {
        // Prefer closer screen match, slightly favoring smaller/foreground bodies over Sun halo
        const score = dist - (item.state.id === "sun" ? -3 : 0);
        if (score < bestScore) {
          bestScore = score;
          best = item;
        }
      }
    }
    return best;
  }

  // --- Pointer, Wheel & Pinch Camera Controls ---
  const activePointers = new Map<number, { x: number; y: number }>();
  let dragStartX = 0;
  let dragStartY = 0;
  let lastDragX = 0;
  let lastDragY = 0;
  let pointerMovedPx = 0;
  let lastPinchDist = 0;
  let lastTapTimeMs = 0;
  let lastTapBodyId: string | null = null;

  function computePinchDistance(): number {
    const pts = [...activePointers.values()];
    if (pts.length < 2) {
      return 0;
    }
    return Math.hypot(pts[0]!.x - pts[1]!.x, pts[0]!.y - pts[1]!.y);
  }

  const onPointerDown = (ev: PointerEvent): void => {
    if (ev.button !== 0 && ev.pointerType === "mouse") {
      return;
    }
    try {
      canvas.setPointerCapture(ev.pointerId);
    } catch {
      // Synthetic pointer events in tests may not support capture.
    }
    activePointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (activePointers.size === 1) {
      dragStartX = ev.clientX;
      dragStartY = ev.clientY;
      lastDragX = ev.clientX;
      lastDragY = ev.clientY;
      pointerMovedPx = 0;
    } else if (activePointers.size === 2) {
      lastPinchDist = computePinchDistance();
      pointerMovedPx = 999;
    }
  };

  const onPointerMove = (ev: PointerEvent): void => {
    if (activePointers.has(ev.pointerId)) {
      activePointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      if (activePointers.size === 1) {
        const dx = ev.clientX - lastDragX;
        const dy = ev.clientY - lastDragY;
        lastDragX = ev.clientX;
        lastDragY = ev.clientY;
        pointerMovedPx = Math.max(pointerMovedPx, Math.hypot(ev.clientX - dragStartX, ev.clientY - dragStartY));
        desiredAzimuthRad -= dx * 0.0065;
        desiredPitchRad = clampCameraPitch(desiredPitchRad + dy * 0.0065);
      } else if (activePointers.size === 2) {
        const nextDist = computePinchDistance();
        if (lastPinchDist > 10 && nextDist > 10) {
          desiredZoom = clampCameraZoom(desiredZoom * (nextDist / lastPinchDist));
        }
        lastPinchDist = nextDist;
      }
      return;
    }
    // Hover detection
    const hit = pickBodyAtScreen(ev.clientX, ev.clientY);
    const nextHover = hit?.state.id ?? null;
    if (nextHover !== hoveredBodyId) {
      hoveredBodyId = nextHover;
      canvas.style.cursor = hoveredBodyId ? "pointer" : "";
    }
  };

  const onPointerUp = (ev: PointerEvent): void => {
    const wasSingleDrag = activePointers.size === 1;
    activePointers.delete(ev.pointerId);
    if (activePointers.size < 2) {
      lastPinchDist = 0;
    }
    if (wasSingleDrag && pointerMovedPx < 7) {
      const hit = pickBodyAtScreen(ev.clientX, ev.clientY);
      if (hit) {
        const nowMs = performance.now();
        const isDoubleTap = lastTapBodyId === hit.state.id && nowMs - lastTapTimeMs < 380;
        lastTapBodyId = hit.state.id;
        lastTapTimeMs = nowMs;
        if (isDoubleTap && hit.state.id === "earth") {
          callbacks.onEnterEarthSurface();
        } else if (isDoubleTap) {
          focusBody(hit.state.id, clampCameraZoom(desiredZoom * 1.65));
        } else {
          focusBody(hit.state.id);
        }
      }
    }
  };

  const onWheel = (ev: WheelEvent): void => {
    ev.preventDefault();
    const factor = Math.exp(-ev.deltaY * 0.0014);
    desiredZoom = clampCameraZoom(desiredZoom * factor);
  };

  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointercancel", onPointerUp);
  canvas.addEventListener("wheel", onWheel, { passive: false });

  // --- Drawing Subroutines ---
  function drawDeepSpaceBackdrop(c: CanvasRenderingContext2D, basis: CameraBasis): void {
    // Rich cosmic void gradient
    const bg = c.createRadialGradient(
      cssWidth * 0.5,
      cssHeight * 0.48,
      20,
      cssWidth * 0.5,
      cssHeight * 0.5,
      Math.max(cssWidth, cssHeight) * 0.78,
    );
    bg.addColorStop(0, "#081226");
    bg.addColorStop(0.55, "#030712");
    bg.addColorStop(1, "#000208");
    c.fillStyle = bg;
    c.fillRect(0, 0, cssWidth, cssHeight);

    // Subtle galactic dust band glow
    const neb = c.createRadialGradient(
      cssWidth * 0.25,
      cssHeight * 0.22,
      10,
      cssWidth * 0.25,
      cssHeight * 0.22,
      cssWidth * 0.55,
    );
    neb.addColorStop(0, "rgba(30, 58, 138, 0.14)");
    neb.addColorStop(1, "rgba(0, 0, 0, 0)");
    c.fillStyle = neb;
    c.fillRect(0, 0, cssWidth, cssHeight);

    // Celestial sphere stars projected purely by camera orientation
    for (const s of stars) {
      const fz = s.dir.x * basis.forward.x + s.dir.y * basis.forward.y + s.dir.z * basis.forward.z;
      if (fz <= 0.08) {
        continue;
      }
      const rx = s.dir.x * basis.right.x + s.dir.y * basis.right.y + s.dir.z * basis.right.z;
      const uy = s.dir.x * basis.up.x + s.dir.y * basis.up.y + s.dir.z * basis.up.z;
      const sx = basis.halfW + (rx / fz) * basis.focalPx;
      const sy = basis.halfH - (uy / fz) * basis.focalPx;
      if (sx < -4 || sx > cssWidth + 4 || sy < -4 || sy > cssHeight + 4) {
        continue;
      }
      const twinkle = 0.85 + 0.15 * Math.sin(pulsePhase * 1.9 + s.phase);
      c.globalAlpha = s.alpha * twinkle;
      c.fillStyle = s.color;
      c.beginPath();
      c.arc(sx, sy, s.size, 0, Math.PI * 2);
      c.fill();
    }
    c.globalAlpha = 1;
  }

  function drawEclipticReferenceRings(c: CanvasRenderingContext2D, basis: CameraBasis): void {
    const ringsAu = scaleMode === "orrery" ? [1, 5, 10, 30] : [1, 5, 10, 20, 30];
    c.save();
    c.lineWidth = 0.75;
    c.setLineDash([3, 6]);
    for (const au of ringsAu) {
      const r = scaleMode === "orrery" ? mapOrreryRadius(au) : au * 92;
      c.strokeStyle = "rgba(100, 116, 139, 0.13)";
      c.beginPath();
      let started = false;
      const segs = 72;
      for (let i = 0; i <= segs; i += 1) {
        const ang = (i / segs) * Math.PI * 2;
        const p = projectWorldPoint({ x: Math.cos(ang) * r, y: Math.sin(ang) * r, z: 0 }, basis);
        if (!p.visible) {
          started = false;
          continue;
        }
        if (!started) {
          c.moveTo(p.x, p.y);
          started = true;
        } else {
          c.lineTo(p.x, p.y);
        }
      }
      c.stroke();
    }
    c.restore();
  }

  function drawAsteroidBelt(c: CanvasRenderingContext2D, basis: CameraBasis): void {
    const daysSinceJ2000 = (simTimeMs - Date.UTC(2000, 0, 1, 12, 0, 0)) / 86_400_000;
    c.fillStyle = "rgba(186, 198, 214, 0.75)";
    for (const dot of asteroids) {
      const ang = dot.angle0 + dot.omegaRadPerDay * daysSinceJ2000;
      const cosN = Math.cos(dot.nodeRad);
      const sinN = Math.sin(dot.nodeRad);
      const u = Math.cos(ang);
      const v = Math.sin(ang);
      const cosI = Math.cos(dot.inclRad);
      const sinI = Math.sin(dot.inclRad);
      const xAu = dot.rAu * (u * cosN - v * cosI * sinN);
      const yAu = dot.rAu * (u * sinN + v * cosI * cosN);
      const zAu = dot.rAu * (v * sinI);
      const pos = mapHeliocentricAuToScene(xAu, yAu, zAu, scaleMode);
      const p = projectWorldPoint(pos, basis);
      if (!p.visible || p.x < -4 || p.x > cssWidth + 4 || p.y < -4 || p.y > cssHeight + 4) {
        continue;
      }
      c.globalAlpha = dot.alpha;
      c.fillRect(p.x, p.y, dot.size, dot.size);
    }
    c.globalAlpha = 1;
  }

  function drawOrbits(
    c: CanvasRenderingContext2D,
    basis: CameraBasis,
    scenePositions: ReadonlyMap<string, Vec3>,
  ): void {
    if (!showOrbits) {
      return;
    }

    // 1. Heliocentric orbits & spacecraft trajectories
    for (const meta of SOLAR_SYSTEM_BODIES) {
      if (meta.id === "sun" || meta.kind === "moon") {
        continue;
      }
      const pts = heliocentricOrbitCache.get(meta.id);
      if (!pts || pts.length < 2) {
        continue;
      }
      const isActive = meta.id === selectedBodyId || meta.id === hoveredBodyId;
      const isSpacecraft = meta.kind === "spacecraft";
      c.save();
      c.lineWidth = isActive ? 1.8 : isSpacecraft ? 1.0 : 1.05;
      if (isSpacecraft) {
        c.setLineDash([4, 4]);
      }
      c.strokeStyle = isActive
        ? rgbaFromHex(meta.accentColor || meta.color, 0.85)
        : rgbaFromHex(meta.color, isSpacecraft ? 0.34 : 0.28);
      c.beginPath();
      let started = false;
      for (const pt of pts) {
        const w = mapHeliocentricAuToScene(pt.xAu, pt.yAu, pt.zAu, scaleMode);
        const s = projectWorldPoint(w, basis);
        if (!s.visible) {
          started = false;
          continue;
        }
        if (!started) {
          c.moveTo(s.x, s.y);
          started = true;
        } else {
          c.lineTo(s.x, s.y);
        }
      }
      c.stroke();
      c.restore();
    }

    // 2. Local tilted 3D moon orbits around parent planets
    const selectedParentId = resolveVisualParentId({
      id: selectedBodyId,
      parentId: metaById.get(selectedBodyId)?.parentId ?? null,
    });
    for (const meta of SOLAR_SYSTEM_BODIES) {
      if (meta.kind !== "moon") {
        continue;
      }
      const parentId = resolveVisualParentId({ id: meta.id, parentId: meta.parentId });
      if (!parentId) {
        continue;
      }
      const parentPos = scenePositions.get(parentId);
      if (!parentPos) {
        continue;
      }
      // Always render Earth's Moon orbit; render Mars/Jupiter/Saturn moon orbits when zoomed in or focused
      const showThisMoonOrbit =
        meta.id === "moon" ||
        selectedBodyId === parentId ||
        selectedBodyId === meta.id ||
        selectedParentId === parentId ||
        camera.zoom >= 2.2;
      if (!showThisMoonOrbit) {
        continue;
      }
      const pts = moonLocalOrbitCache.get(meta.id);
      if (!pts || pts.length < 2) {
        continue;
      }
      const isActive = meta.id === selectedBodyId || meta.id === hoveredBodyId;
      c.save();
      c.lineWidth = isActive ? 1.5 : 0.9;
      c.strokeStyle = isActive
        ? rgbaFromHex(meta.accentColor || meta.color, 0.85)
        : rgbaFromHex(meta.color, 0.32);
      c.beginPath();
      let started = false;
      for (const pt of pts) {
        const w = mapMoonLocalOffsetToScene(meta.id, pt.xAu, pt.yAu, pt.zAu, parentPos, scaleMode);
        const s = projectWorldPoint(w, basis);
        if (!s.visible) {
          started = false;
          continue;
        }
        if (!started) {
          c.moveTo(s.x, s.y);
          started = true;
        } else {
          c.lineTo(s.x, s.y);
        }
      }
      c.stroke();
      c.restore();
    }
  }

  function drawSun(c: CanvasRenderingContext2D, x: number, y: number, r: number): void {
    const kpBoost = spaceWeather?.kpIndex ? Math.min(0.22, spaceWeather.kpIndex * 0.025) : 0.05;
    const shimmer = 1 + Math.sin(pulsePhase * 2.4) * (0.03 + kpBoost * 0.18);

    // Outer solar corona
    const outerR = r * 4.4 * shimmer;
    const corona = c.createRadialGradient(x, y, r * 0.5, x, y, outerR);
    corona.addColorStop(0, "rgba(255, 248, 214, 0.92)");
    corona.addColorStop(0.24, "rgba(251, 191, 36, 0.52)");
    corona.addColorStop(0.55, "rgba(249, 115, 22, 0.18)");
    corona.addColorStop(1, "rgba(249, 115, 22, 0)");
    c.fillStyle = corona;
    c.beginPath();
    c.arc(x, y, outerR, 0, Math.PI * 2);
    c.fill();

    // Crisp luminous photosphere core
    const core = c.createRadialGradient(x - r * 0.2, y - r * 0.2, r * 0.1, x, y, r);
    core.addColorStop(0, "#ffffff");
    core.addColorStop(0.42, "#fef08a");
    core.addColorStop(0.82, "#f59e0b");
    core.addColorStop(1, "#ea580c");
    c.fillStyle = core;
    c.beginPath();
    c.arc(x, y, r, 0, Math.PI * 2);
    c.fill();
  }

  function drawPlanetaryRingPass(
    c: CanvasRenderingContext2D,
    item: ProjectedBodyDrawItem,
    basis: CameraBasis,
    pass: "back" | "front",
  ): void {
    const rings = item.meta?.rings;
    if (!rings) {
      return;
    }
    const tiltRad = (rings.tiltDeg * Math.PI) / 180;
    // Fixed planet ring plane basis (tilted around X axis)
    const uAxis: Vec3 = { x: 1, y: 0, z: 0 };
    const vAxis: Vec3 = { x: 0, y: Math.cos(tiltRad), z: Math.sin(tiltRad) };
    const rScene = item.radiusPx / Math.max(0.001, item.screen.scale);
    const innerR = rScene * rings.innerRadiusMultiplier;
    const outerR = rScene * rings.outerRadiusMultiplier;
    const isSaturn = item.state.id === "saturn";

    // Render translucent concentric bands split cleanly into back vs front half relative to camera depth
    const bands = isSaturn
      ? [
          { t0: 0.0, t1: 0.24, color: "rgba(180, 154, 112, 0.26)" }, // C ring
          { t0: 0.26, t1: 0.66, color: "rgba(238, 214, 168, 0.66)" }, // B ring (brightest)
          // Cassini division gap between 0.66..0.74
          { t0: 0.74, t1: 1.0, color: "rgba(216, 192, 148, 0.46)" }, // A ring
        ]
      : [{ t0: 0.0, t1: 1.0, color: rgbaFromHex(rings.color, rings.opacity * 0.75) }];

    const steps = 48;
    const bodyDepth = item.screen.depth;
    for (const band of bands) {
      const rIn = innerR + (outerR - innerR) * band.t0;
      const rOut = innerR + (outerR - innerR) * band.t1;
      c.fillStyle = band.color;
      for (let i = 0; i < steps; i += 1) {
        const a0 = (i / steps) * Math.PI * 2;
        const a1 = ((i + 1) / steps) * Math.PI * 2;
        const am = (a0 + a1) * 0.5;
        const midWorld: Vec3 = {
          x: item.worldPos.x + (Math.cos(am) * uAxis.x + Math.sin(am) * vAxis.x) * ((rIn + rOut) * 0.5),
          y: item.worldPos.y + (Math.cos(am) * uAxis.y + Math.sin(am) * vAxis.y) * ((rIn + rOut) * 0.5),
          z: item.worldPos.z + (Math.cos(am) * uAxis.z + Math.sin(am) * vAxis.z) * ((rIn + rOut) * 0.5),
        };
        const midProj = projectWorldPoint(midWorld, basis);
        if (!midProj.visible) {
          continue;
        }
        const isBehind = midProj.depth > bodyDepth;
        if ((pass === "back" && !isBehind) || (pass === "front" && isBehind)) {
          continue;
        }
        const p0In = projectWorldPoint(
          {
            x: item.worldPos.x + (Math.cos(a0) * uAxis.x + Math.sin(a0) * vAxis.x) * rIn,
            y: item.worldPos.y + (Math.cos(a0) * uAxis.y + Math.sin(a0) * vAxis.y) * rIn,
            z: item.worldPos.z + (Math.cos(a0) * uAxis.z + Math.sin(a0) * vAxis.z) * rIn,
          },
          basis,
        );
        const p1In = projectWorldPoint(
          {
            x: item.worldPos.x + (Math.cos(a1) * uAxis.x + Math.sin(a1) * vAxis.x) * rIn,
            y: item.worldPos.y + (Math.cos(a1) * uAxis.y + Math.sin(a1) * vAxis.y) * rIn,
            z: item.worldPos.z + (Math.cos(a1) * uAxis.z + Math.sin(a1) * vAxis.z) * rIn,
          },
          basis,
        );
        const p1Out = projectWorldPoint(
          {
            x: item.worldPos.x + (Math.cos(a1) * uAxis.x + Math.sin(a1) * vAxis.x) * rOut,
            y: item.worldPos.y + (Math.cos(a1) * uAxis.y + Math.sin(a1) * vAxis.y) * rOut,
            z: item.worldPos.z + (Math.cos(a1) * uAxis.z + Math.sin(a1) * vAxis.z) * rOut,
          },
          basis,
        );
        const p0Out = projectWorldPoint(
          {
            x: item.worldPos.x + (Math.cos(a0) * uAxis.x + Math.sin(a0) * vAxis.x) * rOut,
            y: item.worldPos.y + (Math.cos(a0) * uAxis.y + Math.sin(a0) * vAxis.y) * rOut,
            z: item.worldPos.z + (Math.cos(a0) * uAxis.z + Math.sin(a0) * vAxis.z) * rOut,
          },
          basis,
        );
        if (!p0In.visible || !p1In.visible || !p1Out.visible || !p0Out.visible) {
          continue;
        }
        c.beginPath();
        c.moveTo(p0In.x, p0In.y);
        c.lineTo(p1In.x, p1In.y);
        c.lineTo(p1Out.x, p1Out.y);
        c.lineTo(p0Out.x, p0Out.y);
        c.closePath();
        c.fill();
      }
    }
  }

  function drawShadedSphere(
    c: CanvasRenderingContext2D,
    item: ProjectedBodyDrawItem,
    sunScreen: ProjectedScreenPoint,
  ): void {
    const x = item.screen.x;
    const y = item.screen.y;
    const r = item.radiusPx;
    const baseHex = item.meta?.color ?? "#94a3b8";
    const accentHex = item.meta?.accentColor ?? "#e2e8f0";

    // Compute 2D sunward highlight direction on screen
    let lx = -0.42;
    let ly = -0.38;
    if (sunScreen.visible) {
      const dx = sunScreen.x - x;
      const dy = sunScreen.y - y;
      const d = Math.hypot(dx, dy);
      if (d > 1) {
        lx = (dx / d) * 0.48;
        ly = (dy / d) * 0.48;
      }
    }

    // Subtle atmospheric limb glow for Earth, Venus, Neptune, Titan
    if (item.state.id === "earth" || item.state.id === "venus" || item.state.id === "neptune" || item.state.id === "titan") {
      const glow = c.createRadialGradient(x, y, r * 0.85, x, y, r * 1.48);
      glow.addColorStop(0, rgbaFromHex(accentHex, 0.34));
      glow.addColorStop(1, rgbaFromHex(accentHex, 0));
      c.fillStyle = glow;
      c.beginPath();
      c.arc(x, y, r * 1.48, 0, Math.PI * 2);
      c.fill();
    }

    c.save();
    c.beginPath();
    c.arc(x, y, r, 0, Math.PI * 2);
    c.clip();

    // Base sphere gradient lit from Sun direction
    const grad = c.createRadialGradient(x + lx * r, y + ly * r, r * 0.08, x, y, r * 1.15);
    grad.addColorStop(0, shiftHexColor(baseHex, 1.38));
    grad.addColorStop(0.55, baseHex);
    grad.addColorStop(1, shiftHexColor(baseHex, 0.24));
    c.fillStyle = grad;
    c.fillRect(x - r - 1, y - r - 1, r * 2 + 2, r * 2 + 2);

    // Distinct procedural planetary textures when radius is legible
    if (r >= 5) {
      if (item.state.id === "jupiter") {
        const bands = [
          { yOff: -0.58, h: 0.22, col: "rgba(229, 200, 160, 0.45)" },
          { yOff: -0.28, h: 0.24, col: "rgba(180, 108, 66, 0.56)" },
          { yOff: 0.02, h: 0.18, col: "rgba(244, 224, 192, 0.48)" },
          { yOff: 0.24, h: 0.22, col: "rgba(168, 96, 58, 0.52)" },
          { yOff: 0.54, h: 0.22, col: "rgba(205, 174, 138, 0.36)" },
        ];
        for (const b of bands) {
          c.fillStyle = b.col;
          c.fillRect(x - r, y + b.yOff * r, r * 2, b.h * r);
        }
        // Great Red Spot
        c.fillStyle = "rgba(217, 83, 47, 0.85)";
        c.beginPath();
        c.ellipse(x + r * 0.22, y + r * 0.26, r * 0.26, r * 0.14, -0.08, 0, Math.PI * 2);
        c.fill();
      } else if (item.state.id === "saturn") {
        c.fillStyle = "rgba(254, 243, 199, 0.3)";
        c.fillRect(x - r, y - r * 0.25, r * 2, r * 0.22);
        c.fillStyle = "rgba(180, 140, 82, 0.32)";
        c.fillRect(x - r, y + r * 0.08, r * 2, r * 0.26);
      } else if (item.state.id === "earth") {
        // Stylized emerald/ochre continents + polar ice
        c.fillStyle = "rgba(34, 197, 94, 0.52)";
        c.beginPath();
        c.ellipse(x - r * 0.25, y - r * 0.15, r * 0.34, r * 0.22, 0.35, 0, Math.PI * 2);
        c.fill();
        c.beginPath();
        c.ellipse(x + r * 0.3, y + r * 0.22, r * 0.28, r * 0.19, -0.25, 0, Math.PI * 2);
        c.fill();
        c.fillStyle = "rgba(248, 250, 252, 0.42)";
        c.beginPath();
        c.ellipse(x, y - r * 0.86, r * 0.45, r * 0.14, 0, 0, Math.PI * 2);
        c.fill();
      } else if (item.state.id === "mars") {
        // Dark basalt province + pale north polar cap
        c.fillStyle = "rgba(124, 45, 18, 0.4)";
        c.beginPath();
        c.ellipse(x + r * 0.16, y + r * 0.08, r * 0.38, r * 0.2, 0.25, 0, Math.PI * 2);
        c.fill();
        c.fillStyle = "rgba(255, 247, 237, 0.48)";
        c.beginPath();
        c.ellipse(x, y - r * 0.88, r * 0.32, r * 0.12, 0, 0, Math.PI * 2);
        c.fill();
      }

      // Apply soft night-side terminator shadow overlay on top of surface features
      const shadow = c.createRadialGradient(
        x + lx * r * 1.15,
        y + ly * r * 1.15,
        r * 0.28,
        x - lx * r * 0.7,
        y - ly * r * 0.7,
        r * 1.45,
      );
      shadow.addColorStop(0, "rgba(0, 0, 0, 0)");
      shadow.addColorStop(0.58, "rgba(2, 6, 23, 0.14)");
      shadow.addColorStop(1, "rgba(2, 6, 23, 0.76)");
      c.fillStyle = shadow;
      c.fillRect(x - r - 1, y - r - 1, r * 2 + 2, r * 2 + 2);
    }

    c.restore();
  }

  function drawSpacecraftMarker(c: CanvasRenderingContext2D, item: ProjectedBodyDrawItem): void {
    const x = item.screen.x;
    const y = item.screen.y;
    const r = Math.max(5.5, item.radiusPx);
    const col = item.meta?.color ?? "#38bdf8";

    // Subtle telemetry ping ring
    const ping = ((pulsePhase * 0.65 + (item.state.id.length % 5) * 0.2) % 1);
    c.strokeStyle = rgbaFromHex(col, (1 - ping) * 0.5);
    c.lineWidth = 1.1;
    c.beginPath();
    c.arc(x, y, r + ping * 10, 0, Math.PI * 2);
    c.stroke();

    // Crisp diamond spacecraft chevron
    c.fillStyle = col;
    c.strokeStyle = "#f8fafc";
    c.lineWidth = 1.25;
    c.beginPath();
    c.moveTo(x, y - r);
    c.lineTo(x + r * 0.82, y);
    c.lineTo(x, y + r);
    c.lineTo(x - r * 0.82, y);
    c.closePath();
    c.fill();
    c.stroke();
  }

  function drawSelectionReticle(c: CanvasRenderingContext2D, item: ProjectedBodyDrawItem, isHovered: boolean): void {
    const x = item.screen.x;
    const y = item.screen.y;
    const r = item.radiusPx + (item.state.id === "saturn" ? item.radiusPx * 1.1 : 6);
    c.save();
    c.strokeStyle = isHovered ? "rgba(125, 211, 252, 0.75)" : "rgba(56, 189, 248, 0.92)";
    c.lineWidth = isHovered ? 1.2 : 1.6;
    c.setLineDash(isHovered ? [3, 3] : [6, 4]);
    c.beginPath();
    c.arc(x, y, Math.max(12, r), 0, Math.PI * 2);
    c.stroke();
    c.restore();
  }

  function drawEarthLightTimePulse(
    c: CanvasRenderingContext2D,
    earthItem: ProjectedBodyDrawItem | undefined,
    selectedItem: ProjectedBodyDrawItem | undefined,
  ): void {
    if (!earthItem || !selectedItem || selectedItem.state.id === "earth") {
      return;
    }
    if (!earthItem.screen.visible || !selectedItem.screen.visible) {
      return;
    }
    const x1 = earthItem.screen.x;
    const y1 = earthItem.screen.y;
    const x2 = selectedItem.screen.x;
    const y2 = selectedItem.screen.y;
    const segLen = Math.hypot(x2 - x1, y2 - y1);
    if (segLen < 24) {
      return;
    }

    // Glowing light-speed telemetry link beam
    c.save();
    const grad = c.createLinearGradient(x1, y1, x2, y2);
    grad.addColorStop(0, "rgba(56, 189, 248, 0.85)");
    grad.addColorStop(1, "rgba(251, 191, 36, 0.85)");
    c.strokeStyle = grad;
    c.lineWidth = 1.5;
    c.setLineDash([5, 5]);
    c.beginPath();
    c.moveTo(x1, y1);
    c.lineTo(x2, y2);
    c.stroke();
    c.setLineDash([]);

    // Animated traveling photon pulse packet from Earth -> Target
    const t = (pulsePhase * 0.42) % 1;
    const px = x1 + (x2 - x1) * t;
    const py = y1 + (y2 - y1) * t;
    const halo = c.createRadialGradient(px, py, 1, px, py, 12);
    halo.addColorStop(0, "rgba(255, 255, 255, 0.95)");
    halo.addColorStop(0.45, "rgba(56, 189, 248, 0.72)");
    halo.addColorStop(1, "rgba(56, 189, 248, 0)");
    c.fillStyle = halo;
    c.beginPath();
    c.arc(px, py, 12, 0, Math.PI * 2);
    c.fill();

    // Expanding signal arrival ring at target
    const arrival = (pulsePhase * 0.42 + 0.5) % 1;
    c.strokeStyle = `rgba(251, 191, 36, ${((1 - arrival) * 0.58).toFixed(3)})`;
    c.lineWidth = 1.25;
    c.beginPath();
    c.arc(x2, y2, selectedItem.radiusPx + 4 + arrival * 18, 0, Math.PI * 2);
    c.stroke();

    // Crisp midpoint light-time pill
    if (segLen >= 76) {
      const mx = (x1 + x2) * 0.5;
      const my = (y1 + y2) * 0.5 - 12;
      const label = `c · ${formatLightTimeSeconds(selectedItem.state.oneWayLightSeconds)}`;
      c.font = '700 10.5px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
      const tw = c.measureText(label).width;
      const pw = tw + 12;
      const ph = 18;
      c.fillStyle = "rgba(8, 15, 30, 0.86)";
      c.strokeStyle = "rgba(56, 189, 248, 0.6)";
      c.lineWidth = 1;
      c.beginPath();
      c.roundRect(mx - pw * 0.5, my - ph * 0.5, pw, ph, 9);
      c.fill();
      c.stroke();
      c.fillStyle = "#bae6fd";
      c.textAlign = "center";
      c.textBaseline = "middle";
      c.fillText(label, mx, my + 0.5);
    }
    c.restore();
  }

  function drawNonOverlappingLabels(
    c: CanvasRenderingContext2D,
    items: readonly ProjectedBodyDrawItem[],
  ): void {
    const selectedParent = resolveVisualParentId({
      id: selectedBodyId,
      parentId: metaById.get(selectedBodyId)?.parentId ?? null,
    });
    const priority = (item: ProjectedBodyDrawItem): number => {
      if (item.state.id === selectedBodyId) return 0;
      if (item.state.id === hoveredBodyId) return 1;
      if (item.state.id === "sun") return 2;
      if (item.state.id === "earth") return 3;
      if (item.state.kind === "planet") return 4;
      if (item.parentId === selectedBodyId || item.parentId === selectedParent) return 5;
      if (item.state.kind === "spacecraft") return 6;
      if (item.state.kind === "dwarf") return 7;
      return 8;
    };

    const sorted = [...items].sort((a, b) => priority(a) - priority(b));
    const placed: { x1: number; y1: number; x2: number; y2: number }[] = [];

    c.save();
    c.textBaseline = "middle";
    c.textAlign = "left";

    for (const item of sorted) {
      if (!item.screen.visible) {
        continue;
      }
      // Hide distant non-selected moons unless zoomed in or parent is focused
      if (
        item.state.kind === "moon" &&
        item.state.id !== "moon" &&
        item.state.id !== selectedBodyId &&
        item.state.id !== hoveredBodyId &&
        item.parentId !== selectedBodyId &&
        item.parentId !== selectedParent &&
        camera.zoom < 2.6
      ) {
        continue;
      }

      const isActive = item.state.id === selectedBodyId || item.state.id === hoveredBodyId;
      const fontSize = isActive ? 12 : item.state.kind === "moon" ? 10 : 11;
      c.font = `${isActive ? "700" : "600"} ${fontSize}px ui-sans-serif, system-ui, -apple-system, sans-serif`;
      const text = item.state.name;
      const w = c.measureText(text).width + 6;
      const h = fontSize + 5;
      const lx = item.screen.x + item.radiusPx + 6;
      const ly = item.screen.y;

      // Stay clear of top/bottom HUD bands
      if (lx < 8 || lx + w > cssWidth - 8 || ly < 58 || ly > cssHeight - 66) {
        continue;
      }
      const box = { x1: lx - 2, y1: ly - h * 0.5, x2: lx + w, y2: ly + h * 0.5 };
      const collides = placed.some(
        (p) => !(box.x2 < p.x1 || box.x1 > p.x2 || box.y2 < p.y1 || box.y1 > p.y2),
      );
      if (collides && !isActive) {
        continue;
      }
      placed.push(box);

      c.fillStyle = "rgba(2, 6, 23, 0.72)";
      c.fillRect(lx - 3, ly - h * 0.5, w, h);
      c.fillStyle = isActive
        ? "#f0f9ff"
        : item.state.kind === "spacecraft"
          ? "#7dd3fc"
          : item.state.kind === "moon"
            ? "#cbd5e1"
            : "#e2e8f0";
      c.fillText(text, lx, ly);
    }
    c.restore();
  }

  function renderFrame(dtSec: number): void {
    if (disposed || !ctx) {
      return;
    }

    if (playing && dtSec > 0) {
      simTimeMs += dtSec * 1000 * timeWarpMultiplier;
    }
    pulsePhase += Math.min(0.1, Math.max(0, dtSec));

    const simDate = new Date(simTimeMs);
    refreshOrbitCachesIfNeeded(simTimeMs);
    latestSnapshot = computeSolarSystemSnapshot(simDate);
    const scenePositions = mapSolarBodiesToScenePositions(latestSnapshot, scaleMode);

    // Smoothly track focused body & damp camera angles/zoom
    const focusPos = scenePositions.get(selectedBodyId) ?? { x: 0, y: 0, z: 0 };
    const lerp = dtSec > 0 ? 1 - Math.exp(-Math.min(0.12, dtSec) * 9) : 1;
    camera = {
      target: {
        x: camera.target.x + (focusPos.x - camera.target.x) * lerp,
        y: camera.target.y + (focusPos.y - camera.target.y) * lerp,
        z: camera.target.z + (focusPos.z - camera.target.z) * lerp,
      },
      azimuthRad: camera.azimuthRad + (desiredAzimuthRad - camera.azimuthRad) * lerp,
      pitchRad: camera.pitchRad + (desiredPitchRad - camera.pitchRad) * lerp,
      zoom: camera.zoom + (desiredZoom - camera.zoom) * lerp,
    };

    const centerYFraction = cssWidth < 640 && selectedBodyId !== "sun" ? 0.34 : 0.5;
    const basis = computeCameraBasis(camera, cssWidth, cssHeight, centerYFraction);
    const sunScreen = projectWorldPoint({ x: 0, y: 0, z: 0 }, basis);

    const projected: ProjectedBodyDrawItem[] = [];
    let earthItem: ProjectedBodyDrawItem | undefined;
    let selectedItem: ProjectedBodyDrawItem | undefined;

    for (const state of latestSnapshot) {
      const worldPos = scenePositions.get(state.id) ?? { x: 0, y: 0, z: 0 };
      const screen = projectWorldPoint(worldPos, basis);
      const parentId = resolveVisualParentId(state);
      const isSelected = state.id === selectedBodyId;
      const isFocusedParent = parentId !== null && parentId === selectedBodyId;
      const radiusPx = computeBodyVisualRadiusPx(state, screen.scale, isSelected, isFocusedParent);
      const item: ProjectedBodyDrawItem = {
        state,
        meta: metaById.get(state.id) ?? getSolarBodyMetadata(state.id),
        worldPos,
        screen,
        radiusPx,
        parentId,
      };
      projected.push(item);
      if (state.id === "earth") {
        earthItem = item;
      }
      if (isSelected) {
        selectedItem = item;
      }
    }
    latestProjectedBodies = projected;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // 1. Deep-space starfield & backdrop
    drawDeepSpaceBackdrop(ctx, basis);

    // 2. Ecliptic reference grid & asteroid belt
    drawEclipticReferenceRings(ctx, basis);
    drawAsteroidBelt(ctx, basis);

    // 3. 3D inclined elliptical orbits & local moon orbits
    drawOrbits(ctx, basis, scenePositions);

    // 4. Light-speed telemetry beam from Earth -> Selected Body
    drawEarthLightTimePulse(ctx, earthItem, selectedItem);

    // 5. Painter's depth-sorted bodies (back-to-front) with 2-pass 3D rings!
    const drawOrder = [...projected].filter((p) => p.screen.visible).sort((a, b) => b.screen.depth - a.screen.depth);
    for (const item of drawOrder) {
      if (item.state.id === "sun") {
        drawSun(ctx, item.screen.x, item.screen.y, item.radiusPx);
      } else if (item.state.kind === "spacecraft") {
        drawSpacecraftMarker(ctx, item);
      } else {
        if (item.meta?.hasRings) {
          drawPlanetaryRingPass(ctx, item, basis, "back");
        }
        drawShadedSphere(ctx, item, sunScreen);
        if (item.meta?.hasRings) {
          drawPlanetaryRingPass(ctx, item, basis, "front");
        }
      }

      if (item.state.id === selectedBodyId) {
        drawSelectionReticle(ctx, item, false);
      } else if (item.state.id === hoveredBodyId) {
        drawSelectionReticle(ctx, item, true);
      }
    }

    // 6. Crisp non-overlapping body labels
    drawNonOverlappingLabels(ctx, drawOrder);

    ctx.restore();

    const nowMs = performance.now();
    if (nowMs - lastUiTickMs >= 200 || dtSec === 0) {
      lastUiTickMs = nowMs;
      callbacks.onTelemetryTick(simDate, latestSnapshot, selectedItem?.state ?? null, camera.zoom, scaleMode);
    }
  }

  function loop(nowMs: number): void {
    if (!running || disposed) {
      rafId = null;
      return;
    }
    if (document.hidden) {
      lastFrameMs = nowMs;
      rafId = window.requestAnimationFrame(loop);
      return;
    }
    const dtSec = lastFrameMs > 0 ? Math.min(0.1, (nowMs - lastFrameMs) / 1000) : 0.016;
    lastFrameMs = nowMs;
    renderFrame(dtSec);
    rafId = window.requestAnimationFrame(loop);
  }

  function start(): void {
    if (disposed || running) {
      return;
    }
    running = true;
    resize();
    lastFrameMs = performance.now();
    renderFrame(0);
    rafId = window.requestAnimationFrame(loop);
  }

  function pause(): void {
    running = false;
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  function dispose(): void {
    pause();
    disposed = true;
    canvas.removeEventListener("pointerdown", onPointerDown);
    canvas.removeEventListener("pointermove", onPointerMove);
    canvas.removeEventListener("pointerup", onPointerUp);
    canvas.removeEventListener("pointercancel", onPointerUp);
    canvas.removeEventListener("wheel", onWheel);
    hostContainer.replaceChildren();
  }

  function focusBody(bodyId: string, zoomOverride?: number): void {
    const found = latestSnapshot.find((b) => b.id === bodyId);
    if (!found) {
      return;
    }
    selectedBodyId = found.id;
    desiredZoom = clampCameraZoom(
      zoomOverride !== undefined ? zoomOverride : recommendedFocusZoomForBody(found.id, found.kind),
    );
    callbacks.onSelectBody(found, metaById.get(found.id) ?? getSolarBodyMetadata(found.id));
    if (!running) {
      renderFrame(0);
    }
  }

  function resetView(): void {
    selectedBodyId = "sun";
    desiredZoom = 0.85;
    desiredPitchRad = 0.48;
    desiredAzimuthRad = -0.78;
    const sunState = latestSnapshot.find((b) => b.id === "sun");
    if (sunState) {
      callbacks.onSelectBody(sunState, metaById.get("sun") ?? getSolarBodyMetadata("sun"));
    }
    if (!running) {
      renderFrame(0);
    }
  }

  function setScaleMode(mode: SolarScaleMode): void {
    if (scaleMode === mode) {
      return;
    }
    scaleMode = mode;
    if (mode === "true-au" && selectedBodyId === "sun") {
      desiredZoom = 0.65;
    } else if (mode === "orrery" && selectedBodyId === "sun") {
      desiredZoom = 0.85;
    }
    renderFrame(0);
  }

  function setShowOrbits(visible: boolean): void {
    showOrbits = visible;
    if (!running) {
      renderFrame(0);
    }
  }

  function setPlaying(nextPlaying: boolean): void {
    playing = nextPlaying;
  }

  function setTimeWarpMultiplier(multiplier: number): void {
    if (Number.isFinite(multiplier) && multiplier > 0) {
      timeWarpMultiplier = multiplier;
    }
  }

  function setSimulationDate(date: Date): void {
    if (date instanceof Date && Number.isFinite(date.getTime())) {
      simTimeMs = date.getTime();
      renderFrame(0);
    }
  }

  function resetToLiveNow(): void {
    simTimeMs = Date.now();
    timeWarpMultiplier = 1;
    playing = true;
    renderFrame(0);
  }

  function setSpaceWeather(weather: SolarSpaceWeatherSummaryLike | null): void {
    spaceWeather = weather;
  }

  return {
    start,
    pause,
    dispose,
    resize,
    isRunning: () => running,
    focusBody,
    resetView,
    setScaleMode,
    getScaleMode: () => scaleMode,
    setShowOrbits,
    getShowOrbits: () => showOrbits,
    setPlaying,
    isPlaying: () => playing,
    setTimeWarpMultiplier,
    getTimeWarpMultiplier: () => timeWarpMultiplier,
    setSimulationDate,
    getSimulationDate: () => new Date(simTimeMs),
    resetToLiveNow,
    setSpaceWeather,
    getSelectedBodyId: () => selectedBodyId,
    getLatestSnapshot: () => latestSnapshot,
    getCameraZoom: () => camera.zoom,
  };
}
