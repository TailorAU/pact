/**
 * Customer-agnostic public MIT Fabric Overlay & SDK TypeScript contracts for PACT Globe (4D).
 *
 * Pure ES2022 interfaces with zero DOM or Node globals so both browser SDK bundles and
 * Node test suites import this module cleanly.
 */

import type { SubsolarPointState } from "./digital-twin-math.js";

export type { SubsolarPointState };

export type GeoJsonPosition = readonly number[];

export interface GeoJsonPoint {
  readonly type: "Point";
  readonly coordinates: GeoJsonPosition;
}

export interface GeoJsonMultiPoint {
  readonly type: "MultiPoint";
  readonly coordinates: readonly GeoJsonPosition[];
}

export interface GeoJsonLineString {
  readonly type: "LineString";
  readonly coordinates: readonly GeoJsonPosition[];
}

export interface GeoJsonMultiLineString {
  readonly type: "MultiLineString";
  readonly coordinates: readonly (readonly GeoJsonPosition[])[];
}

export interface GeoJsonPolygon {
  readonly type: "Polygon";
  readonly coordinates: readonly (readonly GeoJsonPosition[])[];
}

export interface GeoJsonMultiPolygon {
  readonly type: "MultiPolygon";
  readonly coordinates: readonly (readonly (readonly GeoJsonPosition[])[])[];
}

export interface GeoJsonGeometryCollection {
  readonly type: "GeometryCollection";
  readonly geometries: readonly GeoJsonGeometry[];
}

export type GeoJsonGeometry =
  | GeoJsonPoint
  | GeoJsonMultiPoint
  | GeoJsonLineString
  | GeoJsonMultiLineString
  | GeoJsonPolygon
  | GeoJsonMultiPolygon
  | GeoJsonGeometryCollection;

export interface GeoJsonFeature {
  readonly type: "Feature";
  readonly id?: string | number | null;
  readonly geometry: GeoJsonGeometry | null;
  readonly properties?: Readonly<Record<string, unknown>> | null;
}

export interface GeoJsonFeatureCollection {
  readonly type: "FeatureCollection";
  readonly features: readonly GeoJsonFeature[];
}

export type TerrainDemEncoding = "terrarium" | "terrain-rgb";

export type AltitudeMode = "clampToGround" | "relativeToGround" | "absolute";

export interface TerrainDemConfig {
  readonly urlTemplate: string;
  readonly encoding: TerrainDemEncoding;
  readonly minZoom?: number;
  readonly maxZoom?: number;
  readonly tileSize?: number;
  readonly verticalExaggeration?: number;
  readonly attribution?: string;
  /** Geographic bounds [west, south, east, north] in degrees. */
  readonly bounds?: readonly [number, number, number, number];
}

export interface CustomRasterLayerSpec {
  readonly id: string;
  readonly urlTemplate: string;
  readonly minZoom?: number;
  readonly maxZoom?: number;
  readonly tileSize?: number;
  readonly opacity?: number;
  readonly visible?: boolean;
  readonly zIndex?: number;
  /** Geographic bounds [west, south, east, north] in degrees. */
  readonly bounds?: readonly [number, number, number, number];
  readonly attribution?: string;
}

export interface GeoJsonOverlayStyle {
  readonly fillColor?: string;
  readonly strokeColor?: string;
  readonly strokeWidth?: number;
  readonly pointColor?: string;
  readonly pointRadiusPx?: number;
  readonly opacity?: number;
  readonly extrudeHeightM?: number;
  readonly extrudeHeightProperty?: string;
  readonly altitudeMode?: AltitudeMode;
}

export interface GeoJsonOverlaySpec {
  readonly id: string;
  readonly data: GeoJsonFeatureCollection;
  readonly style?: GeoJsonOverlayStyle;
  readonly visible?: boolean;
  readonly pickable?: boolean;
  readonly visibleFrom?: string;
  readonly visibleUntil?: string;
}

export interface Model3dSpec {
  readonly id: string;
  readonly url?: string;
  readonly glbBytes?: ArrayBuffer;
  readonly lat: number;
  readonly lon: number;
  readonly altM?: number;
  readonly altitudeMode?: AltitudeMode;
  readonly headingDeg?: number;
  readonly pitchDeg?: number;
  readonly rollDeg?: number;
  readonly scale?: number | readonly [number, number, number];
  readonly visible?: boolean;
  readonly opacity?: number;
  readonly tintColor?: string;
  readonly properties?: Readonly<Record<string, unknown>>;
  readonly visibleFrom?: string;
  readonly visibleUntil?: string;
}

export type Model3dStatePatch = Partial<Omit<Model3dSpec, "id">>;

export type TimelineMilestoneKind = "milestone" | "phase" | "compliance-clash" | "capture";

export type TimelineMilestoneSeverity = "info" | "warn" | "critical";

export interface TimelineMilestone {
  readonly id: string;
  readonly isoDate: string;
  readonly label: string;
  readonly kind?: TimelineMilestoneKind;
  readonly severity?: TimelineMilestoneSeverity;
  readonly description?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export type Timeline4dMode = "live" | "schedule";

export interface Timeline4dConfig {
  readonly mode?: Timeline4dMode;
  readonly startIso?: string;
  readonly endIso?: string;
  readonly initialIso?: string;
  readonly milestones?: readonly TimelineMilestone[];
}

export type FeatureSelectKind = "geojson" | "model3d" | "public-4d" | "celestial";

export interface FeatureSelectEvent {
  readonly layerId: string;
  readonly featureId: string | null;
  readonly kind: FeatureSelectKind;
  readonly properties: Record<string, unknown>;
  readonly lngLat: [number, number];
  readonly elevationM: number | null;
}

export interface QldPublicFeedsConfig {
  readonly transit?: boolean;
  readonly airQuality?: boolean;
  readonly emergencies?: boolean;
  readonly planning?: boolean;
  readonly energyQld1?: boolean;
  /** Optional geographic bounding box [west, south, east, north] in degrees for transit/planning filtering. */
  readonly bbox?: readonly [number, number, number, number];
}

export interface PublicFeedsConfig {
  readonly energy?: boolean;
  readonly flights?: boolean;
  readonly solar?: boolean;
  readonly earthEvents?: boolean;
  readonly weather?: boolean;
  readonly graph?: boolean;
  readonly truth?: boolean;
  /** Enable all Queensland live public feeds (`true`) or individual QLD operational layers. */
  readonly qld?: boolean | QldPublicFeedsConfig;
}

export type PactGlobeInitialBody = "system" | "earth" | "moon" | "mars";

export type PactGlobeBasemap = "satellite" | "dark" | "light";

export interface PactGlobeInitialView {
  readonly lat: number;
  readonly lon: number;
  readonly altitudeKm?: number;
  readonly pitchDeg?: number;
  readonly bearingDeg?: number;
}

export interface PactGlobeFlyToTarget {
  readonly bodyId?: string;
  readonly lat?: number;
  readonly lon?: number;
  readonly altitudeKm?: number;
  readonly durationMs?: number;
}

export interface PactGlobeConfig {
  readonly publicTruthBaseUrl?: string;
  readonly initialBody?: PactGlobeInitialBody;
  readonly initialView?: PactGlobeInitialView;
  readonly basemap?: PactGlobeBasemap;
  readonly showHud?: boolean;
  readonly trueScale?: boolean;
  readonly publicFeeds?: PublicFeedsConfig;
  readonly terrainDem?: TerrainDemConfig | null;
  readonly customRasterLayers?: readonly CustomRasterLayerSpec[];
  readonly geoJsonOverlays?: readonly GeoJsonOverlaySpec[];
  readonly models3d?: readonly Model3dSpec[];
  readonly timeline4d?: Timeline4dConfig;
  readonly onFeatureSelect?: (event: FeatureSelectEvent) => void;
  readonly onFeatureHover?: (event: FeatureSelectEvent | null) => void;
  readonly onTimelineChange?: (isoDate: string, mode: Timeline4dMode) => void;
  readonly onMilestoneSelect?: (milestone: TimelineMilestone) => void;
}

export interface PactGlobeHandle {
  sampleElevationM(lat: number, lon: number): number | null;
  sampleElevationAsync(lat: number, lon: number): Promise<number | null>;
  updateOverlays(overlays: readonly GeoJsonOverlaySpec[]): void;
  setOverlayVisibility(id: string, visible: boolean): void;
  removeOverlay(id: string): void;
  setRasterLayer(layer: CustomRasterLayerSpec): void;
  removeRasterLayer(id: string): void;
  mountModel(model: Model3dSpec): Promise<void>;
  setModelState(modelId: string, patch: Model3dStatePatch): Promise<void>;
  removeModel(modelId: string): void;
  setTerrainDem(config: TerrainDemConfig | null): void;
  setTimelineConfig(config: Timeline4dConfig): void;
  setTimelineMode(mode: Timeline4dMode): void;
  setTimelineTime(isoDate: string): void;
  flyTo(target: PactGlobeFlyToTarget): void;
  setBasemap(basemap: PactGlobeBasemap): void;
  setTrueScale(enabled: boolean): void;
  isTrueScale(): boolean;
  setSubsolarSpotlight(enabled: boolean): void;
  getSubsolarPoint(): SubsolarPointState | null;
  setSubsolarPaintEnabled(enabled: boolean): void;
  paintSubsolarYear(): void;
  clearSubsolarPaint(): void;
  dispose(): void;
}
