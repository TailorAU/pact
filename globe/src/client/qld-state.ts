/**
 * Pure ES2022 Queensland Live Public Data state, regional presets, and payload parsers
 * for PACT Globe (4D) and `mountPactGlobe` SDK.
 *
 * Zero DOM or Node globals so browser bundles and Node test suites share the exact same logic.
 */
import type {
  GeoJsonFeature,
  GeoJsonGeometry,
  GeoJsonOverlaySpec,
  QldPublicFeedsConfig,
} from "./fabric-overlay-types.js";

export type TwinQldTransitMode = "rail" | "ferry" | "tram" | "bus";

export interface TwinQldTransitItem {
  readonly id: string;
  readonly label: string;
  readonly routeId: string;
  readonly mode: TwinQldTransitMode;
  readonly lon: number;
  readonly lat: number;
  readonly bearingDeg: number | null;
  readonly speedKmh: number | null;
  readonly timestamp: string | null;
}

export interface TwinQldAirQualityItem {
  readonly id: string;
  readonly name: string;
  readonly region: string;
  readonly lon: number;
  readonly lat: number;
  readonly aqi: number | null;
  readonly category: string;
  readonly colorHex: string;
  readonly pm25: number | null;
  readonly pm10: number | null;
  readonly ozone: number | null;
  readonly no2: number | null;
  readonly so2: number | null;
  readonly updatedAt: string | null;
}

export interface TwinQldIncidentItem {
  readonly id: string;
  readonly title: string;
  readonly category: string;
  readonly alertLevel: string;
  readonly status: string;
  readonly location: string;
  readonly lon: number;
  readonly lat: number;
  readonly updatedAt: string | null;
  readonly sourceUrl: string | null;
}

export interface TwinQldEnergyItem {
  readonly id: string;
  readonly label: string;
  readonly fuelType: string;
  readonly lon: number;
  readonly lat: number;
  readonly summaryText: string;
  readonly outputMw: number | null;
  readonly capacityMw: number | null;
}

export type QldFeedMode = "live" | "degraded" | "reference";
export type QldLayerKey = "transit" | "airQuality" | "emergencies" | "planning";

export interface QldRegionPreset {
  readonly id: "all-qld" | "seq-brisbane" | "gladstone" | "townsville-nq";
  readonly label: string;
  readonly lat: number;
  readonly lon: number;
  readonly altitudeKm: number;
}

export const QLD_REGION_PRESETS: readonly QldRegionPreset[] = [
  { id: "all-qld", label: "All QLD", lat: -23.8, lon: 147.0, altitudeKm: 2150 },
  { id: "seq-brisbane", label: "SEQ / Brisbane", lat: -27.47, lon: 153.025, altitudeKm: 82 },
  { id: "gladstone", label: "Gladstone", lat: -23.843, lon: 151.255, altitudeKm: 70 },
  { id: "townsville-nq", label: "Townsville / NQ", lat: -19.259, lon: 146.817, altitudeKm: 130 },
];

export const QLD_TRANSIT_REFRESH_MS = 20_000;
export const QLD_SUMMARY_REFRESH_MS = 60_000;
export const QLD_EMERGENCIES_REFRESH_MS = 120_000;
export const QLD_AIR_QUALITY_REFRESH_MS = 300_000;

export const QLD_PLANNING_SDA_OVERLAY_ID = "qld-planning-sda";
export const QLD_PLANNING_PDA_OVERLAY_ID = "qld-planning-pda";

export interface ResolvedQldPublicFeeds {
  readonly enabled: boolean;
  readonly transit: boolean;
  readonly airQuality: boolean;
  readonly emergencies: boolean;
  readonly planning: boolean;
  readonly energyQld1: boolean;
  readonly bboxQuery: string | null;
}

export interface QldGridSummary {
  readonly qld1DemandMw: number | null;
  readonly qld1PriceAudMwh: number | null;
  readonly qniFlowMw: number | null;
  readonly terranoraFlowMw: number | null;
  readonly transitVehiclesLive: number;
  readonly transitByMode: {
    readonly rail: number;
    readonly ferry: number;
    readonly tram: number;
    readonly bus: number;
  };
  readonly airStationsLive: number;
  readonly activeIncidents: number;
  readonly activeWarnings: number;
  readonly planningZonesCount: number;
}

export interface ParsedQldSummary {
  readonly mode: QldFeedMode;
  readonly source: string;
  readonly fetchedAt: string;
  readonly staleReason: string | null;
  readonly attribution: string;
  readonly license: string;
  readonly summary: QldGridSummary;
  readonly energyMarkers: readonly TwinQldEnergyItem[];
}

export interface ParsedQldTransit {
  readonly mode: QldFeedMode;
  readonly fetchedAt: string;
  readonly staleReason: string | null;
  readonly attribution: string;
  readonly totalLiveVehicles: number;
  readonly byMode: {
    readonly rail: number;
    readonly ferry: number;
    readonly tram: number;
    readonly bus: number;
  };
  readonly items: readonly TwinQldTransitItem[];
}

export interface ParsedQldAirQuality {
  readonly mode: QldFeedMode;
  readonly fetchedAt: string;
  readonly staleReason: string | null;
  readonly attribution: string;
  readonly items: readonly TwinQldAirQualityItem[];
}

export interface QldWeatherWarningItem {
  readonly id: string;
  readonly title: string;
  readonly level: string;
  readonly sourceAgency: string;
  readonly summary: string | null;
  readonly lat: number | null;
  readonly lon: number | null;
  readonly updatedAt: string | null;
  readonly infoUrl: string | null;
}

export interface ParsedQldEmergencies {
  readonly mode: QldFeedMode;
  readonly fetchedAt: string;
  readonly staleReason: string | null;
  readonly attribution: string;
  readonly incidentCount: number;
  readonly warningCount: number;
  readonly incidents: readonly TwinQldIncidentItem[];
  readonly warnings: readonly QldWeatherWarningItem[];
}

export interface ParsedQldPlanning {
  readonly mode: QldFeedMode;
  readonly fetchedAt: string;
  readonly staleReason: string | null;
  readonly attribution: string;
  readonly sdaCount: number;
  readonly pdaCount: number;
  readonly sdaOverlay: GeoJsonOverlaySpec;
  readonly pdaOverlay: GeoJsonOverlaySpec;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function numOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function strOrNull(v: unknown): string | null {
  return typeof v === "string" && v.trim().length > 0 ? v.trim() : null;
}

function normalizeMode(raw: unknown): QldFeedMode {
  if (raw === "live" || raw === "degraded" || raw === "reference") {
    return raw;
  }
  return "reference";
}

function normalizeTransitMode(raw: unknown): TwinQldTransitMode {
  if (raw === "rail" || raw === "ferry" || raw === "tram" || raw === "bus") {
    return raw;
  }
  return "bus";
}

export function formatQldBboxQuery(bbox?: readonly [number, number, number, number]): string | null {
  if (!bbox || bbox.length !== 4) {
    return null;
  }
  const [west, south, east, north] = bbox;
  if (
    !Number.isFinite(west) ||
    !Number.isFinite(south) ||
    !Number.isFinite(east) ||
    !Number.isFinite(north) ||
    west < -180 ||
    east > 180 ||
    south < -90 ||
    north > 90 ||
    west >= east ||
    south >= north
  ) {
    return null;
  }
  return `${west.toFixed(4)},${south.toFixed(4)},${east.toFixed(4)},${north.toFixed(4)}`;
}

export function resolveQldPublicFeeds(qld: boolean | QldPublicFeedsConfig | undefined): ResolvedQldPublicFeeds {
  if (qld === true) {
    return {
      enabled: true,
      transit: true,
      airQuality: true,
      emergencies: true,
      planning: true,
      energyQld1: true,
      bboxQuery: null,
    };
  }
  if (!qld || typeof qld !== "object") {
    return {
      enabled: false,
      transit: false,
      airQuality: false,
      emergencies: false,
      planning: false,
      energyQld1: false,
      bboxQuery: null,
    };
  }
  const transit = Boolean(qld.transit);
  const airQuality = Boolean(qld.airQuality);
  const emergencies = Boolean(qld.emergencies);
  const planning = Boolean(qld.planning);
  const energyQld1 = Boolean(qld.energyQld1);
  return {
    enabled: transit || airQuality || emergencies || planning || energyQld1,
    transit,
    airQuality,
    emergencies,
    planning,
    energyQld1,
    bboxQuery: formatQldBboxQuery(qld.bbox),
  };
}

export function formatQldFreshnessBadge(
  mode: QldFeedMode | string | undefined,
  staleReason?: string | null,
): { readonly text: "LIVE" | "STALE" | "REF"; readonly className: string } {
  if (mode === "live" && !staleReason) {
    return { text: "LIVE", className: "pg-badge pg-badge-live" };
  }
  if (mode === "degraded" || (mode === "live" && Boolean(staleReason))) {
    return { text: "STALE", className: "pg-badge pg-badge-degraded" };
  }
  return { text: "REF", className: "pg-badge pg-badge-reference" };
}

export function mapAqiToColorHex(
  aqiRating: number | null,
  aqiCategory: string,
  aqiIndex: number | null,
): string {
  const cat = aqiCategory.trim().toLowerCase();
  if (aqiRating === 5 || cat.includes("very poor")) return "#ef4444";
  if (aqiRating === 4 || cat === "poor") return "#f97316";
  if (aqiRating === 3 || cat === "fair") return "#eab308";
  if (aqiRating === 2 || cat === "good") return "#22c55e";
  if (aqiRating === 1 || cat.includes("very good")) return "#10b981";
  if (aqiIndex !== null) {
    if (aqiIndex >= 150) return "#ef4444";
    if (aqiIndex >= 100) return "#f97316";
    if (aqiIndex >= 67) return "#eab308";
    if (aqiIndex >= 34) return "#22c55e";
    return "#10b981";
  }
  return "#94a3b8";
}

export function formatSignedMw(mw: number | null): string {
  if (mw === null || !Number.isFinite(mw)) {
    return "—";
  }
  const rounded = Math.round(mw);
  return `${rounded > 0 ? "+" : ""}${rounded} MW`;
}

export function parseQldSummaryEnvelope(raw: unknown): ParsedQldSummary | null {
  if (!isRecord(raw)) return null;
  const mode = normalizeMode(raw["mode"]);
  const source = strOrNull(raw["source"]) ?? "qld-live";
  const fetchedAt = strOrNull(raw["fetchedAt"]) ?? "";
  const staleReason = strOrNull(raw["staleReason"]);
  const attribution = strOrNull(raw["attribution"]) ?? "Queensland Government Open Data & AEMO";
  const license = strOrNull(raw["license"]) ?? "CC BY 4.0 Queensland Government";

  const sumRaw = isRecord(raw["summary"]) ? raw["summary"] : {};
  const byModeRaw = isRecord(sumRaw["transitByMode"]) ? sumRaw["transitByMode"] : {};

  const summary: QldGridSummary = {
    qld1DemandMw: numOrNull(sumRaw["qld1DemandMw"]),
    qld1PriceAudMwh: numOrNull(sumRaw["qld1PriceAudMwh"]),
    qniFlowMw: numOrNull(sumRaw["qniFlowMw"]),
    terranoraFlowMw: numOrNull(sumRaw["terranoraFlowMw"]),
    transitVehiclesLive: numOrNull(sumRaw["transitVehiclesLive"]) ?? 0,
    transitByMode: {
      rail: numOrNull(byModeRaw["rail"]) ?? 0,
      ferry: numOrNull(byModeRaw["ferry"]) ?? 0,
      tram: numOrNull(byModeRaw["tram"]) ?? 0,
      bus: numOrNull(byModeRaw["bus"]) ?? 0,
    },
    airStationsLive: numOrNull(sumRaw["airStationsLive"]) ?? 0,
    activeIncidents: numOrNull(sumRaw["activeIncidents"]) ?? 0,
    activeWarnings: numOrNull(sumRaw["activeWarnings"]) ?? 0,
    planningZonesCount: numOrNull(sumRaw["planningZonesCount"]) ?? 0,
  };

  const energyMarkers: TwinQldEnergyItem[] = [];
  if (Array.isArray(raw["items"])) {
    for (const entry of raw["items"]) {
      if (!isRecord(entry) || entry["qldCategory"] !== "energy") continue;
      const lat = numOrNull(entry["lat"]);
      const lon = numOrNull(entry["lon"]);
      if (lat === null || lon === null) continue;
      const id = strOrNull(entry["id"]) ?? `qld-energy-${energyMarkers.length}`;
      const name = strOrNull(entry["name"]) ?? id;
      const kind = strOrNull(entry["kind"]) ?? "generator";
      const fuelType = strOrNull(entry["fuelType"]) ?? kind;
      const capMw = numOrNull(entry["capacityMw"]);
      const demandMw = numOrNull(entry["demandMw"]);
      const price = numOrNull(entry["priceAudMwh"]);
      const mwFlow = numOrNull(entry["mwFlow"]);

      let summaryText = `${fuelType}`;
      if (kind === "region") {
        const pStr = price !== null ? `$${price.toFixed(2)}/MWh` : "price n/a";
        const dStr = demandMw !== null ? `${Math.round(demandMw).toLocaleString("en-US")} MW` : "demand n/a";
        summaryText = `QLD1 Spot ${pStr} · Demand ${dStr}`;
      } else if (kind === "interconnector") {
        summaryText = `Interconnector flow ${formatSignedMw(mwFlow)}`;
      } else if (capMw !== null) {
        summaryText = `${fuelType} · ${Math.round(capMw).toLocaleString("en-US")} MW nameplate`;
      }
      energyMarkers.push({
        id,
        label: name,
        fuelType,
        lon,
        lat,
        summaryText,
        outputMw: demandMw ?? mwFlow,
        capacityMw: capMw,
      });
    }
  }

  return {
    mode,
    source,
    fetchedAt,
    staleReason,
    attribution,
    license,
    summary,
    energyMarkers,
  };
}

export function parseQldTransitEnvelope(raw: unknown): ParsedQldTransit | null {
  if (!isRecord(raw)) return null;
  const mode = normalizeMode(raw["mode"]);
  const fetchedAt = strOrNull(raw["fetchedAt"]) ?? "";
  const staleReason = strOrNull(raw["staleReason"]);
  const attribution = strOrNull(raw["attribution"]) ?? "Queensland Government (TransLink SEQ GTFS-RT)";

  const byModeRaw = isRecord(raw["byMode"]) ? raw["byMode"] : {};
  const byMode = {
    rail: numOrNull(byModeRaw["rail"]) ?? 0,
    ferry: numOrNull(byModeRaw["ferry"]) ?? 0,
    tram: numOrNull(byModeRaw["tram"]) ?? 0,
    bus: numOrNull(byModeRaw["bus"]) ?? 0,
  };

  const items: TwinQldTransitItem[] = [];
  if (Array.isArray(raw["items"])) {
    for (const entry of raw["items"]) {
      if (!isRecord(entry)) continue;
      const lat = numOrNull(entry["lat"]);
      const lon = numOrNull(entry["lon"]);
      if (lat === null || lon === null) continue;
      const vehicleId = strOrNull(entry["vehicleId"]) ?? strOrNull(entry["id"]) ?? `veh-${items.length}`;
      const label = strOrNull(entry["label"]) ?? vehicleId;
      const routeShort = strOrNull(entry["routeShort"]);
      const routeId = routeShort ?? strOrNull(entry["routeId"]) ?? "";
      const speedMps = numOrNull(entry["speedMps"]);
      const bearing = numOrNull(entry["bearing"]);
      items.push({
        id: strOrNull(entry["id"]) ?? vehicleId,
        label,
        routeId,
        mode: normalizeTransitMode(entry["mode"]),
        lon,
        lat,
        bearingDeg: bearing,
        speedKmh: speedMps !== null ? speedMps * 3.6 : null,
        timestamp: strOrNull(entry["timestamp"]),
      });
    }
  }

  const totalLiveVehicles = numOrNull(raw["totalLiveVehicles"]) ?? items.length;
  return {
    mode,
    fetchedAt,
    staleReason,
    attribution,
    totalLiveVehicles,
    byMode,
    items,
  };
}

export function parseQldAirQualityEnvelope(raw: unknown): ParsedQldAirQuality | null {
  if (!isRecord(raw)) return null;
  const mode = normalizeMode(raw["mode"]);
  const fetchedAt = strOrNull(raw["fetchedAt"]) ?? "";
  const staleReason = strOrNull(raw["staleReason"]);
  const attribution = strOrNull(raw["attribution"]) ?? "Queensland Government (DESI Air Quality)";

  const items: TwinQldAirQualityItem[] = [];
  if (Array.isArray(raw["items"])) {
    for (const entry of raw["items"]) {
      if (!isRecord(entry)) continue;
      const lat = numOrNull(entry["lat"]);
      const lon = numOrNull(entry["lon"]);
      if (lat === null || lon === null) continue;
      const aqiIndex = numOrNull(entry["aqiIndex"]);
      const aqiRating = numOrNull(entry["aqiRating"]);
      const aqiCategory = strOrNull(entry["aqiCategory"]) ?? "Observed";
      items.push({
        id: strOrNull(entry["id"]) ?? `aqi-${items.length}`,
        name: strOrNull(entry["name"]) ?? "QLD Station",
        region: strOrNull(entry["region"]) ?? "Queensland",
        lon,
        lat,
        aqi: aqiIndex,
        category: aqiCategory,
        colorHex: mapAqiToColorHex(aqiRating, aqiCategory, aqiIndex),
        pm25: numOrNull(entry["pm25"]),
        pm10: numOrNull(entry["pm10"]),
        ozone: numOrNull(entry["ozone"]),
        no2: numOrNull(entry["no2"]),
        so2: numOrNull(entry["so2"]),
        updatedAt: strOrNull(entry["measuredAt"]),
      });
    }
  }

  return {
    mode,
    fetchedAt,
    staleReason,
    attribution,
    items,
  };
}

export function parseQldEmergenciesEnvelope(raw: unknown): ParsedQldEmergencies | null {
  if (!isRecord(raw)) return null;
  const mode = normalizeMode(raw["mode"]);
  const fetchedAt = strOrNull(raw["fetchedAt"]) ?? "";
  const staleReason = strOrNull(raw["staleReason"]);
  const attribution =
    strOrNull(raw["attribution"]) ?? "Queensland Fire Department (QFD) & Australian Bureau of Meteorology (BOM)";

  const incidents: TwinQldIncidentItem[] = [];
  const warnings: QldWeatherWarningItem[] = [];

  if (Array.isArray(raw["items"])) {
    for (const entry of raw["items"]) {
      if (!isRecord(entry)) continue;
      const id = strOrNull(entry["id"]) ?? `emg-${incidents.length + warnings.length}`;
      const title = strOrNull(entry["title"]) ?? "Queensland Alert";
      const level = strOrNull(entry["level"]) ?? "Advice";
      const sourceAgency = strOrNull(entry["sourceAgency"]) ?? "QFD";
      const summary = strOrNull(entry["summary"]);
      const lat = numOrNull(entry["lat"]);
      const lon = numOrNull(entry["lon"]);
      const updatedAt = strOrNull(entry["updatedAt"]);
      const infoUrl = strOrNull(entry["infoUrl"]);
      const isWarning = entry["kind"] === "weather-warning" || entry["qldCategory"] === "warning" || sourceAgency === "BOM";

      if (isWarning) {
        warnings.push({
          id,
          title,
          level,
          sourceAgency,
          summary,
          lat,
          lon,
          updatedAt,
          infoUrl,
        });
      }
      if (lat !== null && lon !== null && !isWarning) {
        incidents.push({
          id,
          title,
          category: sourceAgency === "QFD" ? "QFD Fire / Emergency" : sourceAgency,
          alertLevel: level,
          status: summary ?? level,
          location: "",
          lon,
          lat,
          updatedAt,
          sourceUrl: infoUrl,
        });
      }
    }
  }

  return {
    mode,
    fetchedAt,
    staleReason,
    attribution,
    incidentCount: numOrNull(raw["incidentCount"]) ?? incidents.length,
    warningCount: numOrNull(raw["warningCount"]) ?? warnings.length,
    incidents,
    warnings,
  };
}

function isPolygonGeometry(raw: unknown): raw is GeoJsonGeometry {
  if (!isRecord(raw)) return false;
  return (raw["type"] === "Polygon" || raw["type"] === "MultiPolygon") && Array.isArray(raw["coordinates"]);
}

export function parseQldPlanningEnvelope(raw: unknown): ParsedQldPlanning | null {
  if (!isRecord(raw)) return null;
  const mode = normalizeMode(raw["mode"]);
  const fetchedAt = strOrNull(raw["fetchedAt"]) ?? "";
  const staleReason = strOrNull(raw["staleReason"]);
  const attribution = strOrNull(raw["attribution"]) ?? "Queensland Government (Spatial Information Queensland)";
  const license = strOrNull(raw["license"]) ?? "CC BY 4.0 Queensland Government";

  const sdaFeatures: GeoJsonFeature[] = [];
  const pdaFeatures: GeoJsonFeature[] = [];

  if (Array.isArray(raw["items"])) {
    for (const entry of raw["items"]) {
      if (!isRecord(entry) || !isPolygonGeometry(entry["geometry"])) continue;
      const zoneType = entry["zoneType"] === "PDA" ? "PDA" : "SDA";
      const id = strOrNull(entry["id"]) ?? `qld-${zoneType.toLowerCase()}-${sdaFeatures.length + pdaFeatures.length}`;
      const name = strOrNull(entry["name"]) ?? `${zoneType} Zone`;
      const feature: GeoJsonFeature = {
        type: "Feature",
        id,
        geometry: entry["geometry"],
        properties: {
          id,
          name,
          zoneType,
          zoneLabel: zoneType === "SDA" ? "State Development Area (SDA)" : "Priority Development Area (PDA)",
          status: strOrNull(entry["status"]) ?? "Gazetted",
          lgaName: strOrNull(entry["lgaName"]),
          areaHa: numOrNull(entry["areaHa"]),
          gazettedDate: strOrNull(entry["gazettedDate"]),
          centroidLat: numOrNull(entry["lat"]),
          centroidLon: numOrNull(entry["lon"]),
          qldCategory: "planning",
          attribution,
          license,
        },
      };
      if (zoneType === "PDA") {
        pdaFeatures.push(feature);
      } else {
        sdaFeatures.push(feature);
      }
    }
  }

  const sdaOverlay: GeoJsonOverlaySpec = {
    id: QLD_PLANNING_SDA_OVERLAY_ID,
    visible: true,
    pickable: true,
    style: {
      fillColor: "#f59e0b",
      strokeColor: "#fde68a",
      opacity: 0.34,
      altitudeMode: "clampToGround",
    },
    data: {
      type: "FeatureCollection",
      features: sdaFeatures,
    },
  };

  const pdaOverlay: GeoJsonOverlaySpec = {
    id: QLD_PLANNING_PDA_OVERLAY_ID,
    visible: true,
    pickable: true,
    style: {
      fillColor: "#06b6d4",
      strokeColor: "#67e8f9",
      opacity: 0.36,
      altitudeMode: "clampToGround",
    },
    data: {
      type: "FeatureCollection",
      features: pdaFeatures,
    },
  };

  return {
    mode,
    fetchedAt,
    staleReason,
    attribution,
    sdaCount: numOrNull(raw["sdaCount"]) ?? sdaFeatures.length,
    pdaCount: numOrNull(raw["pdaCount"]) ?? pdaFeatures.length,
    sdaOverlay,
    pdaOverlay,
  };
}
