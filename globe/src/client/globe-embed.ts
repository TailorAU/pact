/**
 * Strictly read-only /globe/embed viewport client (REQ-PG-MAP-005, DEF-PG-01):
 * - Zero teleop imports, zero WS sockets, zero browser storage/cookies.
 * - Initializes verifiedParentOrigin on boot via resolveHandshakeReadyOrigin(policy.allowedParentOrigins)
 *   so pre-handshake node clicks deliver entitySelected to an exact allowlisted parent origin (never "*").
 * - Gracefully handles opaque-origin <iframe sandbox="allow-scripts"> (without allow-same-origin)
 *   so browsers never throw an uncaught cross-origin Worker SecurityError.
 * - Validates every inbound postMessage against window.parent !== window, event.source === window.parent,
 *   exact allowed origin, and embed-postmessage.schema.json via handleEmbedPostMessage.
 * - Queues pre-load setLayers/selectEntity commands until map load/graph hydration completes.
 */
import type { EmbedOriginPolicy } from "../ports/embed-bridge.js";
import { handleEmbedPostMessage } from "../slices/map/embed-viewport.js";
import {
  buildEpistemicEdgesGeoJson,
  buildEpistemicNodesGeoJson,
  createEpistemicWebGl2CustomLayer,
  createTextElement,
  EPISTEMIC_EDGES_SOURCE_ID,
  EPISTEMIC_NODES_SOURCE_ID,
  type GlobeGraphApiResponse,
  installPactDataLayers,
  isOpaqueSandboxedOrigin,
  OPENFREEMAP_DARK_STYLE,
  PACT_WEBGL2_LAYER_ID,
  performWebGlContextLossTeardown,
  pickForegroundEpistemicFeatureId,
  resolveHandshakeReadyOrigin,
  setMapProjectionSafe,
} from "./globe-shared.js";
import {
  handleEmbedFabricOverlayMessage,
  type EmbedGeoJsonOverlayPayload,
} from "./tile-quadtree.js";

function parseAllowedParentOrigins(): readonly string[] {
  const raw = document.body.dataset["embedOrigins"] ?? "";
  if (!raw.trim()) {
    return [];
  }
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s !== "*" && s.toLowerCase() !== "null");
}

function defaultUtcImageryDate(): string {
  const d = new Date(Date.now() - 2 * 86_400_000);
  const y = String(d.getUTCFullYear()).padStart(4, "0");
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function renderOpaqueSandboxFallback(container: HTMLElement): void {
  const fallback = createTextElement("section", "pg-surface pg-embed-sandbox-fallback");
  fallback.setAttribute("aria-label", "PACT Globe opaque sandbox fallback");
  const heading = createTextElement("strong", undefined, "PACT Globe (4D) — Read-Only Sandboxed Embed");
  const detail = createTextElement(
    "p",
    "pg-meta-row",
    "Running in opaque-origin sandbox mode (allow-scripts without allow-same-origin). WebGL Worker tile loading is isolated by browser origin policy; enable allow-same-origin for full vector map tiles.",
  );
  fallback.append(heading, detail);
  container.replaceChildren(fallback);
}

function bootEmbed(): void {
  const container = document.getElementById("pact-globe-embed-viewport");
  if (!container) {
    return;
  }

  const badge = createTextElement("div", "pg-surface pg-embed-badge");
  const titleEl = createTextElement("span", undefined, "PACT Globe (4D)");
  const roTag = createTextElement("span", "pg-badge pg-badge-reference", "READ-ONLY EMBED");
  badge.append(titleEl, roTag);
  document.body.append(badge);

  const policy: EmbedOriginPolicy = {
    allowedParentOrigins: parseAllowedParentOrigins(),
  };

  // PGB-004: initialize verifiedParentOrigin on boot from exact allowlisted parent origin (never "*").
  let verifiedParentOrigin: string | null = resolveHandshakeReadyOrigin(
    policy.allowedParentOrigins,
    document.referrer,
  );
  let graphData: GlobeGraphApiResponse | null = null;
  let mapLoaded = false;
  let pendingLayers: readonly string[] | null = null;
  let pendingEntityId: string | null = null;
  let activeTimeIso: string | null = null;
  const mountedOverlays = new Map<string, EmbedGeoJsonOverlayPayload>();
  let activeCustomLayerCount = 0;
  let lastLayoutZoom = 2.0;
  const satelliteDateUtc = defaultUtcImageryDate();

  function overlaySourceId(id: string): string {
    return `pact-embed-overlay-${id}`;
  }

  function applyLocalOverlay(overlay: EmbedGeoJsonOverlayPayload): void {
    if (!map || !mapLoaded) {
      return;
    }
    const srcId = overlaySourceId(overlay.id);
    const fillId = `${srcId}-fill`;
    const lineId = `${srcId}-line`;
    const ptId = `${srcId}-point`;
    const existing = map.getSource(srcId);
    if (existing) {
      existing.setData(overlay.data);
    } else {
      map.addSource(srcId, { type: "geojson", data: overlay.data });
    }
    const vis = overlay.visible === false ? "none" : "visible";
    const fillColor = overlay.style?.fillColor ?? "#38bdf8";
    const strokeColor = overlay.style?.strokeColor ?? "#7dd3fc";
    const strokeWidth = overlay.style?.strokeWidth ?? 2;
    const pointColor = overlay.style?.pointColor ?? "#f59e0b";
    const pointRadius = overlay.style?.pointRadiusPx ?? 6;
    const opacity = overlay.style?.opacity ?? 0.55;

    for (const lid of [ptId, lineId, fillId]) {
      if (map.getLayer(lid)) {
        map.removeLayer(lid);
      }
    }
    map.addLayer({
      id: fillId,
      type: "fill",
      source: srcId,
      filter: ["==", ["geometry-type"], "Polygon"],
      layout: { visibility: vis },
      paint: { "fill-color": fillColor, "fill-opacity": opacity },
    });
    map.addLayer({
      id: lineId,
      type: "line",
      source: srcId,
      filter: ["any", ["==", ["geometry-type"], "LineString"], ["==", ["geometry-type"], "Polygon"]],
      layout: { visibility: vis },
      paint: { "line-color": strokeColor, "line-width": strokeWidth, "line-opacity": Math.min(1, opacity + 0.25) },
    });
    map.addLayer({
      id: ptId,
      type: "circle",
      source: srcId,
      filter: ["==", ["geometry-type"], "Point"],
      layout: { visibility: vis },
      paint: {
        "circle-color": pointColor,
        "circle-radius": pointRadius,
        "circle-opacity": Math.min(1, opacity + 0.35),
        "circle-stroke-width": 1.5,
        "circle-stroke-color": "#f8fafc",
      },
    });
  }

  function removeLocalOverlay(id: string): void {
    mountedOverlays.delete(id);
    if (!map) {
      return;
    }
    const srcId = overlaySourceId(id);
    for (const lid of [`${srcId}-point`, `${srcId}-line`, `${srcId}-fill`]) {
      if (map.getLayer(lid)) {
        map.removeLayer(lid);
      }
    }
    if (map.getSource(srcId)) {
      map.removeSource(srcId);
    }
  }

  function replayLocalOverlays(): void {
    for (const overlay of mountedOverlays.values()) {
      applyLocalOverlay(overlay);
    }
  }

  function postToVerifiedParent(payload: Record<string, unknown>): void {
    if (!verifiedParentOrigin || verifiedParentOrigin === "*" || window.parent === window) {
      return;
    }
    window.parent.postMessage(payload, verifiedParentOrigin);
  }

  const maplibregl = window.maplibregl;
  const opaqueOrigin = isOpaqueSandboxedOrigin();
  let map: MapLibreMapInstance | null = null;
  const webgl2LayerHandle = createEpistemicWebGl2CustomLayer();

  if (opaqueOrigin || !maplibregl) {
    // PGB-004: gracefully degrade under opaque-origin sandbox="allow-scripts" without throwing Worker SecurityError.
    renderOpaqueSandboxFallback(container);
    postToVerifiedParent({ type: "ready", version: "1.0" });
  } else {
    try {
      maplibregl.setWorkerUrl("/maplibre-gl-worker.js");
      map = new maplibregl.Map({
        container,
        style: OPENFREEMAP_DARK_STYLE,
        center: [135, -24],
        zoom: 2.0,
        pitch: 18,
        bearing: 0,
        attributionControl: { compact: true },
      });
    } catch {
      map = null;
      renderOpaqueSandboxFallback(container);
      postToVerifiedParent({ type: "ready", version: "1.0" });
    }
  }

  function applyLayerSelection(layers: readonly string[]): void {
    if (!map) {
      return;
    }
    const showNodes = layers.includes("epistemic") || layers.includes("axioms");
    const vis = showNodes ? "visible" : "none";
    for (const layerId of ["pact-4d-nodes-core", "pact-4d-nodes-halo", "pact-4d-edges-solid", "pact-4d-edges-dashed"]) {
      if (map.getLayer(layerId)) {
        map.setLayoutProperty(layerId, "visibility", vis);
      }
    }
  }

  function flyToEntityIfPresent(entityId: string): void {
    if (!map) {
      return;
    }
    const target = graphData?.snapshot.groundNodes.find((n) => n.id === entityId);
    if (
      target &&
      typeof target.x === "number" &&
      Number.isFinite(target.x) &&
      typeof target.y === "number" &&
      Number.isFinite(target.y)
    ) {
      map.flyTo({ center: [target.x, target.y], zoom: 5, duration: 600 });
    }
  }

  function renderGraph(data: GlobeGraphApiResponse): void {
    if (!map) {
      return;
    }
    const zoom = map.getZoom();
    lastLayoutZoom = zoom;
    const nodesSrc = map.getSource(EPISTEMIC_NODES_SOURCE_ID);
    const edgesSrc = map.getSource(EPISTEMIC_EDGES_SOURCE_ID);
    if (nodesSrc) {
      nodesSrc.setData(buildEpistemicNodesGeoJson(data.snapshot.groundNodes, data.metadata, zoom));
    }
    if (edgesSrc) {
      edgesSrc.setData(buildEpistemicEdgesGeoJson(data.snapshot.groundNodes, data.edges, zoom));
    }
    webgl2LayerHandle.setNodes(data.snapshot.groundNodes, zoom);
  }

  async function loadGraph(asOfIso?: string): Promise<void> {
    if (opaqueOrigin) {
      return;
    }
    try {
      const url = asOfIso ? `/api/globe/graph?asOf=${encodeURIComponent(asOfIso)}` : "/api/globe/graph";
      const res = await fetch(url);
      if (!res.ok) {
        return;
      }
      const data = (await res.json()) as GlobeGraphApiResponse;
      graphData = data;
      if (mapLoaded) {
        renderGraph(data);
        if (pendingEntityId) {
          flyToEntityIfPresent(pendingEntityId);
          pendingEntityId = null;
        }
      }
    } catch {
      // Fail quietly in read-only embed when network is unavailable.
    }
  }

  if (map) {
    const activeMap = map;
    const canvas = activeMap.getCanvas();
    canvas.addEventListener("webglcontextlost", (ev) => {
      ev.preventDefault();
      mapLoaded = false;
      performWebGlContextLossTeardown(activeMap, PACT_WEBGL2_LAYER_ID, activeCustomLayerCount, 0, () => {});
      activeCustomLayerCount = 0;
    });
    canvas.addEventListener("webglcontextrestored", () => {
      mapLoaded = true;
      setMapProjectionSafe(activeMap, "globe");
      activeCustomLayerCount = installPactDataLayers(activeMap, false, satelliteDateUtc, webgl2LayerHandle.layer);
      if (graphData) {
        renderGraph(graphData);
      }
      if (pendingLayers) {
        applyLayerSelection(pendingLayers);
      }
      replayLocalOverlays();
    });

    activeMap.on("load", () => {
      mapLoaded = true;
      setMapProjectionSafe(activeMap, "globe");
      activeCustomLayerCount = installPactDataLayers(activeMap, false, satelliteDateUtc, webgl2LayerHandle.layer);
      if (pendingLayers) {
        applyLayerSelection(pendingLayers);
      }
      replayLocalOverlays();
      void loadGraph(activeTimeIso ?? undefined);
      if (!verifiedParentOrigin) {
        verifiedParentOrigin = resolveHandshakeReadyOrigin(policy.allowedParentOrigins, document.referrer);
      }
      postToVerifiedParent({ type: "ready", version: "1.0" });
    });

    activeMap.on("zoomend", () => {
      if (!graphData || !mapLoaded) {
        return;
      }
      const nextZoom = activeMap.getZoom();
      if (Math.abs(nextZoom - lastLayoutZoom) >= 0.4) {
        renderGraph(graphData);
      }
    });

    activeMap.on("click", "pact-4d-nodes-core", (ev) => {
      const entityId = pickForegroundEpistemicFeatureId(ev.features);
      if (entityId && !entityId.startsWith("cluster:")) {
        postToVerifiedParent({ type: "entitySelected", entityId });
      }
    });
  }

  window.addEventListener("message", (event: MessageEvent) => {
    if (window.parent === window || event.source !== window.parent) {
      return;
    }
    const result = handleEmbedPostMessage(
      { origin: event.origin, source: event.source, data: event.data },
      window.parent,
      policy,
    );
    if (result.accepted && result.command && result.outbound) {
      verifiedParentOrigin = result.outbound.targetOrigin;
      const cmd = result.command;

      if (cmd.type === "flyTo" && map) {
        map.flyTo({
          center: [cmd.lon, cmd.lat],
          zoom: cmd.zoom,
          ...(cmd.pitch !== undefined ? { pitch: cmd.pitch } : {}),
          ...(cmd.bearing !== undefined ? { bearing: cmd.bearing } : {}),
          duration: 600,
        });
      } else if (cmd.type === "selectEntity") {
        if (graphData && mapLoaded) {
          flyToEntityIfPresent(cmd.entityId);
        } else {
          pendingEntityId = cmd.entityId;
        }
      } else if (cmd.type === "setLayers") {
        pendingLayers = cmd.layers;
        if (mapLoaded) {
          applyLayerSelection(cmd.layers);
        }
      }

      postToVerifiedParent(result.outbound.payload as unknown as Record<string, unknown>);
      return;
    }

    const overlayResult = handleEmbedFabricOverlayMessage(
      { origin: event.origin, source: event.source, data: event.data },
      window.parent,
      policy,
    );
    if (!overlayResult.accepted || !overlayResult.command || !overlayResult.outbound) {
      return;
    }
    verifiedParentOrigin = overlayResult.outbound.targetOrigin;
    const ocmd = overlayResult.command;
    if (ocmd.type === "setTime") {
      activeTimeIso = ocmd.isoDate;
      container.dataset["timeIso"] = ocmd.isoDate;
      void loadGraph(ocmd.isoDate);
    } else if (ocmd.type === "mountGeoJsonOverlay") {
      mountedOverlays.set(ocmd.overlay.id, ocmd.overlay);
      if (mapLoaded) {
        applyLocalOverlay(ocmd.overlay);
      }
    } else if (ocmd.type === "unmountOverlay") {
      removeLocalOverlay(ocmd.id);
    }
    postToVerifiedParent(overlayResult.outbound.payload as unknown as Record<string, unknown>);
  });
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bootEmbed, { once: true });
  } else {
    bootEmbed();
  }
}
