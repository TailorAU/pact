/**
 * Strictly read-only /globe/embed viewport client (REQ-PG-MAP-005, DEF-PG-01):
 * - Zero teleop imports, zero WS sockets, zero browser storage/cookies.
 * - Validates every inbound postMessage against window.parent !== window, event.source === window.parent,
 *   exact allowed origin, and embed-postmessage.schema.json via handleEmbedPostMessage.
 * - Queues pre-load setLayers/selectEntity commands until map load/graph hydration completes.
 * - Posts outbound ready/entitySelected messages strictly to an exact verified targetOrigin.
 */
import type { EmbedOriginPolicy } from "../ports/embed-bridge.js";
import { handleEmbedPostMessage } from "../slices/map/embed-viewport.js";
import { recoverWebGlContextLoss } from "../slices/map/projection-and-layer.js";
import {
  buildEpistemicEdgesGeoJson,
  buildEpistemicNodesGeoJson,
  createTextElement,
  EPISTEMIC_EDGES_SOURCE_ID,
  EPISTEMIC_NODES_SOURCE_ID,
  type GlobeGraphApiResponse,
  installPactDataLayers,
  OPENFREEMAP_DARK_STYLE,
  setMapProjectionSafe,
} from "./globe-shared.js";

function parseAllowedParentOrigins(): readonly string[] {
  const raw = document.body.dataset["embedOrigins"] ?? "";
  if (!raw.trim()) {
    return [];
  }
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function defaultUtcImageryDate(): string {
  const d = new Date(Date.now() - 2 * 86_400_000);
  const y = String(d.getUTCFullYear()).padStart(4, "0");
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function resolveHandshakeReadyOrigin(allowedParentOrigins: readonly string[]): string | null {
  if (allowedParentOrigins.length === 0) {
    return null;
  }
  if (document.referrer) {
    try {
      const refOrigin = new URL(document.referrer).origin;
      if (allowedParentOrigins.includes(refOrigin)) {
        return refOrigin;
      }
    } catch {
      return null;
    }
  }
  return allowedParentOrigins.length === 1 ? allowedParentOrigins[0]! : null;
}

function bootEmbed(): void {
  const container = document.getElementById("pact-globe-embed-viewport");
  const maplibregl = window.maplibregl;
  if (!container || !maplibregl) {
    return;
  }

  maplibregl.setWorkerUrl("/maplibre-gl-worker.js");

  const badge = createTextElement("div", "pg-surface pg-embed-badge");
  const titleEl = createTextElement("span", undefined, "PACT Globe (4D)");
  const roTag = createTextElement("span", "pg-badge pg-badge-reference", "READ-ONLY EMBED");
  badge.append(titleEl, roTag);
  document.body.append(badge);

  const policy: EmbedOriginPolicy = {
    allowedParentOrigins: parseAllowedParentOrigins(),
  };

  let verifiedParentOrigin: string | null = null;
  let graphData: GlobeGraphApiResponse | null = null;
  let mapLoaded = false;
  let pendingLayers: readonly string[] | null = null;
  let pendingEntityId: string | null = null;
  const satelliteDateUtc = defaultUtcImageryDate();

  const map = new maplibregl.Map({
    container,
    style: OPENFREEMAP_DARK_STYLE,
    center: [135, -24],
    zoom: 2.0,
    pitch: 18,
    bearing: 0,
    attributionControl: true,
  });

  function applyLayerSelection(layers: readonly string[]): void {
    const showNodes = layers.includes("epistemic") || layers.includes("axioms");
    const vis = showNodes ? "visible" : "none";
    for (const layerId of ["pact-4d-nodes-core", "pact-4d-nodes-halo", "pact-4d-edges-solid", "pact-4d-edges-dashed"]) {
      if (map.getLayer(layerId)) {
        map.setLayoutProperty(layerId, "visibility", vis);
      }
    }
  }

  function flyToEntityIfPresent(entityId: string): void {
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
    const nodesSrc = map.getSource(EPISTEMIC_NODES_SOURCE_ID);
    const edgesSrc = map.getSource(EPISTEMIC_EDGES_SOURCE_ID);
    if (nodesSrc) {
      nodesSrc.setData(buildEpistemicNodesGeoJson(data.snapshot.groundNodes, data.metadata));
    }
    if (edgesSrc) {
      edgesSrc.setData(buildEpistemicEdgesGeoJson(data.snapshot.groundNodes, data.edges));
    }
  }

  async function loadGraph(): Promise<void> {
    try {
      const res = await fetch("/api/globe/graph");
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

  function postToVerifiedParent(payload: Record<string, unknown>): void {
    if (!verifiedParentOrigin || window.parent === window) {
      return;
    }
    window.parent.postMessage(payload, verifiedParentOrigin);
  }

  const canvas = map.getCanvas();
  canvas.addEventListener("webglcontextlost", (ev) => {
    ev.preventDefault();
    mapLoaded = false;
    recoverWebGlContextLoss(1, 0);
  });
  canvas.addEventListener("webglcontextrestored", () => {
    mapLoaded = true;
    setMapProjectionSafe(map, "globe");
    installPactDataLayers(map, false, satelliteDateUtc);
    if (graphData) {
      renderGraph(graphData);
    }
    if (pendingLayers) {
      applyLayerSelection(pendingLayers);
    }
  });

  map.on("load", () => {
    mapLoaded = true;
    setMapProjectionSafe(map, "globe");
    installPactDataLayers(map, false, satelliteDateUtc);
    if (pendingLayers) {
      applyLayerSelection(pendingLayers);
    }
    void loadGraph();
    if (window.parent !== window) {
      const readyTarget = resolveHandshakeReadyOrigin(policy.allowedParentOrigins);
      if (readyTarget) {
        window.parent.postMessage({ type: "ready", version: "1.0" }, readyTarget);
      }
    }
  });

  map.on("click", "pact-4d-nodes-core", (ev) => {
    const props = ev.features?.[0]?.properties;
    const entityId = typeof props?.["id"] === "string" ? props["id"] : null;
    if (entityId) {
      postToVerifiedParent({ type: "entitySelected", entityId });
    }
  });

  window.addEventListener("message", (event: MessageEvent) => {
    if (window.parent === window || event.source !== window.parent) {
      return;
    }
    const result = handleEmbedPostMessage(
      { origin: event.origin, source: event.source, data: event.data },
      window.parent,
      policy,
    );
    if (!result.accepted || !result.command || !result.outbound) {
      return;
    }
    verifiedParentOrigin = result.outbound.targetOrigin;
    const cmd = result.command;

    if (cmd.type === "flyTo") {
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
  });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", bootEmbed, { once: true });
} else {
  bootEmbed();
}
