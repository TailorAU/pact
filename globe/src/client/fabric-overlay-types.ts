/**
 * Customer-agnostic public MIT Fabric Overlay & SDK TypeScript contracts for PACT Globe (4D).
 *
 * Pure ES2022 interfaces with zero DOM or Node globals so both browser SDK bundles and
 * Node test suites import this module cleanly.
 */

import type { SubsolarPointState } from "./digital-twin-math.js";
import type { LiveSunChannel, LiveSunMode, LiveSunState } from "./solar-state.js";

export type { LiveSunChannel, LiveSunMode, LiveSunState, SubsolarPointState };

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

export type FeatureSelectKind =
  | "geojson"
  | "model3d"
  | "public-4d"
  | "celestial"
  | "surface-mesh"
  | "curtain"
  | "tubular-path";

export interface FeatureSelectEvent {
  readonly layerId: string;
  readonly featureId: string | null;
  readonly kind: FeatureSelectKind;
  readonly properties: Record<string, unknown>;
  readonly lngLat: [number, number];
  readonly elevationM: number | null;
  /** Exact picked elevation in meters (populated for subsurface meshes, curtains, and tubular paths). */
  readonly elevM?: number | null;
  /** Distance along a vertical curtain cross-section in meters (populated for kind === "curtain"). */
  readonly distanceM?: number;
  /** Measured depth along a 3D tubular path in meters (populated for kind === "tubular-path"). */
  readonly measuredDepthM?: number;
}

export interface SubsurfaceColorStop {
  readonly value: number;
  readonly color: string;
}

export interface SubsurfaceColorRamp {
  /** Whether stops map against vertex elevation in meters ("elevation", default) or per-vertex scalar values ("value"). */
  readonly mode?: "elevation" | "value";
  readonly stops: readonly SubsurfaceColorStop[];
  readonly clamp?: boolean;
}

export interface SubsurfaceModeConfig {
  readonly enabled: boolean;
  /** Surface tile/globe opacity in [0..1] (defaults to 1 when disabled, 0.35 when enabled and omitted). */
  readonly surfaceOpacity?: number;
  /** Optional geographic cutaway window [west, south, east, north] in degrees punched open in the surface shader. */
  readonly clipBounds?: readonly [number, number, number, number];
  /** Optional arbitrary convex/concave geographic cutaway polygon ring [[lon, lat], ...] (up to 32 vertices). */
  readonly clipPolygon?: readonly (readonly [number, number])[];
  /** Vertical exaggeration applied to subsurface meshes, curtains, tubes, and negative-Z polylines (default 1). */
  readonly verticalExaggeration?: number;
  /** Datum elevation offset in meters added before vertical exaggeration (default 0). */
  readonly datumOffsetM?: number;
  /** Allows camera pitch/tilt and orbit smoothly below 0 m elevation when subsurface mode is enabled. */
  readonly allowUndergroundCamera?: boolean;
}

export interface SubsurfaceModeState {
  readonly enabled: boolean;
  readonly surfaceOpacity: number;
  readonly clipBounds: readonly [number, number, number, number] | null;
  readonly clipPolygon: readonly (readonly [number, number])[] | null;
  readonly verticalExaggeration: number;
  readonly datumOffsetM: number;
  readonly allowUndergroundCamera: boolean;
}

export type SurfaceMeshFormat = "json" | "binary" | "glb";

export interface SurfaceMeshAnchor {
  readonly lat: number;
  readonly lon: number;
  readonly altM?: number;
  readonly headingDeg?: number;
  readonly pitchDeg?: number;
  readonly rollDeg?: number;
  readonly scale?: number | readonly [number, number, number];
}

export interface SurfaceMeshSpec {
  readonly id: string;
  /** Geographic vertices [lonDeg, latDeg, elevM] (supports negative elevM down to -10,000 m and deeper). */
  readonly vertices?: readonly (readonly [number, number, number])[];
  /** Triangle index triplets indexing into `vertices`. */
  readonly indices?: readonly number[];
  /** Optional scalar property per vertex for `colorRamp` (`mode: "value"`). */
  readonly values?: readonly number[];
  /** Optional remote JSON, compact binary, or georeferenced GLB mesh URL. */
  readonly url?: string;
  readonly format?: SurfaceMeshFormat;
  /** Optional georeference anchor when loading a local-ENU `.glb` subsurface surface mesh. */
  readonly anchor?: SurfaceMeshAnchor;
  readonly color?: string;
  readonly opacity?: number;
  readonly wireframe?: boolean;
  readonly wireframeColor?: string;
  readonly colorRamp?: SubsurfaceColorRamp;
  readonly visible?: boolean;
  readonly pickable?: boolean;
  readonly properties?: Readonly<Record<string, unknown>>;
  readonly visibleFrom?: string;
  readonly visibleUntil?: string;
}

export interface CurtainLiveMaskSpec {
  readonly enabled?: boolean;
  readonly minAlpha?: number;
  readonly lumaMin?: number;
  readonly lumaMax?: number;
  readonly invert?: boolean;
  /** Horizontal normalized UV window [uMin, uMax] in [0..1]. */
  readonly uRange?: readonly [number, number];
  /** Vertical normalized UV window [vMin, vMax] in [0..1] (0 = topElevM, 1 = bottomElevM). */
  readonly vRange?: readonly [number, number];
}

export interface CurtainLayerSpec {
  readonly id: string;
  /** Geographic trace positions [[lonDeg, latDeg], ...] along which the vertical cross-section ribbon runs. */
  readonly positions: readonly (readonly [number, number])[];
  /** Top elevation of the vertical curtain in meters. */
  readonly topElevM: number;
  /** Bottom elevation of the vertical curtain in meters (supports negative depths down to -10,000 m and deeper). */
  readonly bottomElevM: number;
  readonly textureUrl?: string;
  readonly color?: string;
  readonly opacity?: number;
  readonly liveMask?: CurtainLiveMaskSpec;
  readonly visible?: boolean;
  readonly pickable?: boolean;
  readonly properties?: Readonly<Record<string, unknown>>;
  readonly visibleFrom?: string;
  readonly visibleUntil?: string;
}

export interface TubularPathSpec {
  readonly id: string;
  /** 3D trajectory coordinates [[lonDeg, latDeg, elevM], ...] (supports negative elevM down to -10,000 m and deeper). */
  readonly positions: readonly (readonly [number, number, number])[];
  readonly altitudeMode?: "absolute" | "relativeToGround";
  /** Cylinder radius in meters (default 5). */
  readonly radiusM?: number;
  /** Radial tessellation segments around the tube circumference (default 10). */
  readonly radialSegments?: number;
  readonly color?: string;
  readonly colorRamp?: SubsurfaceColorRamp;
  readonly vertexValues?: readonly number[];
  readonly vertexColors?: readonly string[];
  readonly opacity?: number;
  readonly visible?: boolean;
  readonly pickable?: boolean;
  readonly properties?: Readonly<Record<string, unknown>>;
  readonly visibleFrom?: string;
  readonly visibleUntil?: string;
}

export interface DepthClipConfig {
  readonly minElevM?: number;
  readonly maxElevM?: number;
}

export interface SubsurfaceSampleHit {
  readonly layerId: string;
  readonly kind: "surface-mesh" | "curtain" | "tubular-path";
  readonly elevM: number;
  readonly depthBelowSurfaceM: number | null;
  readonly value?: number | null;
  readonly distanceM?: number;
  readonly measuredDepthM?: number;
  readonly properties: Readonly<Record<string, unknown>>;
}

export interface SubsurfaceSampleResult {
  readonly lat: number;
  readonly lon: number;
  readonly surfaceElevM: number | null;
  readonly hits: readonly SubsurfaceSampleHit[];
}

export interface CameraOrientationInput {
  readonly headingDeg?: number;
  readonly tiltDeg?: number;
  readonly rollDeg?: number;
}

export interface PactGlobeCameraView {
  readonly body: string;
  readonly lat: number;
  readonly lon: number;
  readonly altM: number;
  readonly aglM: number | null;
  readonly distanceKm: number;
  readonly headingDeg: number;
  readonly tiltDeg: number;
  readonly rollDeg: number;
  readonly underground: boolean;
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
  readonly liveSunChannel?: LiveSunChannel;
  readonly publicFeeds?: PublicFeedsConfig;
  readonly terrainDem?: TerrainDemConfig | null;
  readonly customRasterLayers?: readonly CustomRasterLayerSpec[];
  readonly geoJsonOverlays?: readonly GeoJsonOverlaySpec[];
  readonly models3d?: readonly Model3dSpec[];
  readonly subsurfaceMode?: SubsurfaceModeConfig;
  readonly depthClip?: DepthClipConfig | null;
  readonly surfaceMeshes?: readonly SurfaceMeshSpec[];
  readonly curtainLayers?: readonly CurtainLayerSpec[];
  readonly tubularPaths?: readonly TubularPathSpec[];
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
  setSubsurfaceMode(opts: SubsurfaceModeConfig): void;
  getSubsurfaceMode(): SubsurfaceModeState;
  setSurfaceMesh(spec: SurfaceMeshSpec): Promise<void>;
  removeSurfaceMesh(id: string): void;
  setCurtainLayer(spec: CurtainLayerSpec): Promise<void>;
  removeCurtainLayer(id: string): void;
  setTubularPaths(paths: readonly TubularPathSpec[]): void;
  removeTubularPath(id: string): void;
  setDepthClip(clip: DepthClipConfig | null): void;
  getDepthClip(): DepthClipConfig | null;
  sampleSubsurface(lat: number, lon: number): SubsurfaceSampleResult;
  zoomBy(factor: number, screenAnchor?: { readonly x: number; readonly y: number }): void;
  setOrientation(orientation: CameraOrientationInput): void;
  getCameraView(): PactGlobeCameraView;
  setTimelineConfig(config: Timeline4dConfig): void;
  setTimelineMode(mode: Timeline4dMode): void;
  setTimelineTime(isoDate: string): void;
  flyTo(target: PactGlobeFlyToTarget): void;
  setBasemap(basemap: PactGlobeBasemap): void;
  setTrueScale(enabled: boolean): void;
  isTrueScale(): boolean;
  setLiveSunChannel(channel: LiveSunChannel): void;
  getLiveSunState(): LiveSunState;
  setSubsolarSpotlight(enabled: boolean): void;
  getSubsolarPoint(): SubsolarPointState | null;
  setSubsolarPaintEnabled(enabled: boolean): void;
  paintSubsolarYear(): void;
  clearSubsolarPaint(): void;
  dispose(): void;
}
