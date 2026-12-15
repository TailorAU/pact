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
  | "tubular-path"
  | "flux-overlay"
  | "sat-volume";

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

// --- First-Principles Matter & Energy Physics SDK Types ---

export type SerializedRational = readonly [string, string];

export interface SerializedQInterval {
  readonly lo: SerializedRational;
  readonly hi: SerializedRational;
  readonly loApprox: number;
  readonly hiApprox: number;
}

export type Iso9223CorrosionClass = "C2" | "C3" | "C4" | "C5" | "CX";

export interface CorridorReference {
  readonly id: string;
  readonly name: string;
  readonly kind: "electricity" | "gas" | "water_aquifer" | "geology_basin";
  readonly distanceKm: number;
  readonly detail: string;
}

export interface PhysicsOpenHoldPoint {
  readonly id: string;
  readonly parameter: string;
  readonly status: "OPEN";
  readonly reason: string;
  readonly requiredVerification: string;
}

export interface PhysicsResolveRequest {
  readonly lat: number;
  readonly lon: number;
  readonly elevM?: number;
  readonly t?: string;
}

export interface PhysicsDataSourceProvenance {
  readonly mode: "live" | "prior-fallback" | "fallback";
  readonly provider: string;
  readonly observationWindow?: string;
}

export interface PhysicsResolveDataSources {
  readonly climate?: PhysicsDataSourceProvenance;
  readonly terrain?: PhysicsDataSourceProvenance;
  readonly corridors?: PhysicsDataSourceProvenance;
}

export interface PhysicsResolveResponse {
  readonly resolvedAt: string;
  readonly location: {
    readonly lat: number;
    readonly lon: number;
    readonly elevM: number;
    readonly t: string;
  };
  readonly windRegion: string;
  readonly lithologyPrior: string;
  readonly sizingBasis?: string;
  readonly climatologyDryBulbC?: SerializedQInterval;
  readonly designExtremeDryBulbC?: SerializedQInterval;
  readonly designExtremeWetBulbC?: SerializedQInterval;
  readonly intervals: {
    readonly windGustMs: SerializedQInterval;
    readonly dryBulbC: SerializedQInterval;
    readonly wetBulbC: SerializedQInterval;
    readonly climatologyDryBulbC?: SerializedQInterval;
    readonly designExtremeDryBulbC?: SerializedQInterval;
    readonly designExtremeWetBulbC?: SerializedQInterval;
    readonly solarIrradianceWm2: SerializedQInterval;
    readonly distanceToCoastKm: SerializedQInterval;
    readonly corrosionClass: Iso9223CorrosionClass;
    readonly seismicPgaG: SerializedQInterval;
    readonly soilResistivityOhmM: SerializedQInterval;
    readonly terrainSlopeDeg: SerializedQInterval;
  };
  readonly openHoldPoints: readonly PhysicsOpenHoldPoint[];
  readonly corridors: {
    readonly electricity: readonly CorridorReference[];
    readonly gas: readonly CorridorReference[];
    readonly water: readonly CorridorReference[];
    readonly environmental: readonly CorridorReference[];
  };
  readonly dataSources?: PhysicsResolveDataSources;
  readonly leanCompatible: true;
  readonly attribution: string;
}

export type PhysicsBoundaryResolveResponse = PhysicsResolveResponse;

export type PhysicsProofEvaluator = "deterministic-bigint-interval-mirror-of-lean4-theorem";

export type PhysicsKeyTrustMode = "ephemeral-process-key" | "configured-key";

export interface PhysicsProofReceipt {
  readonly receiptVersion: string;
  readonly evaluator: PhysicsProofEvaluator;
  readonly leanVersion: string;
  readonly oleanManifestDigest: string;
  readonly sourceBundleDigest: string;
  readonly theoremIds: readonly string[];
  readonly inputDigest: string;
  readonly outputDigest: string;
  readonly verdict: "PROVED" | "REJECTED" | "no_impact_confirmed" | "impact_identified" | "unconfirmed";
  readonly executionAuthorised: false;
  readonly statutorySignOffRequired: true;
  readonly issuedAt: string;
  readonly alg: string;
  readonly signingKeyId: string;
  readonly keyTrustMode: PhysicsKeyTrustMode;
  readonly signature: string;
}

export interface PhysicsJwksKey {
  readonly kty: string;
  readonly crv?: string;
  readonly x?: string;
  readonly y?: string;
  readonly kid?: string;
  readonly alg?: string;
  readonly use?: string;
  readonly key_ops?: readonly string[];
}

export interface PhysicsJwksResponse {
  readonly keys: readonly PhysicsJwksKey[];
  readonly keyTrustMode?: PhysicsKeyTrustMode;
  readonly issuer?: string;
  readonly generatedAt?: string;
}

export type PhysicsAssetClass =
  | "substation"
  | "data_center"
  | "solar_bess"
  | "transmission_line"
  | "industrial_plant"
  | "water_pump_station"
  | "generic";

export interface CounterfactualParameters {
  readonly windGustMs?: number;
  readonly designWindGustMs?: number;
  readonly ambientTempC?: number;
  readonly fluidTempC?: number;
  readonly faultCurrentKa?: number;
  readonly soilResistivityOhmM?: number;
  readonly gridResistanceOhm?: number;
  readonly stepTouchLimitV?: number;
  readonly voltageV?: number;
  readonly loadPowerKw?: number;
  readonly conductorResistanceOhm?: number;
  readonly maxLossFraction?: number;
  readonly separationM?: number;
  readonly requiredClearanceM?: number;
  readonly sourceTempK?: number;
  readonly emissivity?: number;
  readonly viewFactor?: number;
  readonly radiantFluxLimitKwM2?: number;
  readonly timelineT?: string;
}

export interface PhysicsCounterfactualRequest {
  readonly assetClass: PhysicsAssetClass;
  readonly location?: PhysicsResolveRequest;
  readonly parameters: CounterfactualParameters;
}

export interface CounterfactualCheckResult {
  readonly id: string;
  readonly law: string;
  readonly theoremId: string;
  readonly status: "PROVED" | "REJECTED";
  readonly lhsInterval: SerializedQInterval;
  readonly rhsInterval: SerializedQInterval;
  readonly margin: SerializedQInterval;
  readonly unit: string;
  readonly openHoldPoints: readonly string[];
  readonly unmodelledFailureModes: readonly string[];
}

export interface PhysicsCounterfactualResponse {
  readonly verdict: "PROVED" | "REJECTED";
  readonly assetClass: PhysicsAssetClass;
  readonly evaluatedAt: string;
  readonly resolvedLocation: {
    readonly lat: number;
    readonly lon: number;
    readonly elevM: number;
    readonly t: string;
  } | null;
  readonly checks: readonly CounterfactualCheckResult[];
  readonly openHoldPoints: readonly PhysicsOpenHoldPoint[];
  readonly statutorySignOffRequired: true;
  readonly statutoryRole: string;
  readonly executionAuthorised: false;
  readonly proofReceipt?: PhysicsProofReceipt;
}

export type SeamProofCheckKind =
  | "sat_3d_clash"
  | "epr_step_touch"
  | "stormwater_containment"
  | "noise_contour"
  | "thermal_plume"
  | "radiant_heat_flux";

export interface Aabb3D {
  readonly minX: number;
  readonly minY: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly maxZ: number;
}

export interface TimeWindow4D {
  readonly visibleFrom: string;
  readonly visibleUntil: string;
}

export interface FabricBoundaryEnvelope {
  readonly envelopeId: string;
  readonly aabb: Aabb3D;
  readonly timeWindow?: TimeWindow4D;
  readonly faultCurrentKa?: number;
  readonly gridResistanceOhm?: number;
  readonly stepTouchLimitV?: number;
  readonly runoffVolumeM3?: number;
  readonly bundCapacityM3?: number;
  readonly soundPowerLevelDba?: number;
  readonly boundaryDistanceM?: number;
  readonly noiseLimitDba?: number;
  readonly exhaustTempC?: number;
  readonly ambientTempC?: number;
  readonly plumeDilutionRatio?: number;
  readonly maxDeltaTC?: number;
  readonly sourceTempK?: number;
  readonly emissivity?: number;
  readonly viewFactor?: number;
  readonly radiantFluxLimitKwM2?: number;
}

export interface PermittedQuantum {
  readonly verdict: "withheld" | "verdict_only";
  readonly likelihood: "withheld" | "band" | "exact";
  readonly severity: "withheld" | "rating";
  readonly cost: "withheld" | "band" | "exact";
  readonly schedule: "withheld" | "band" | "exact";
  readonly evidence: "withheld" | "summary_ref" | "full";
}

export interface SeamProofRequest {
  readonly requestId: string;
  readonly proposedRevisionDigest: string;
  readonly opaqueScopeRef: string;
  readonly seamId: string;
  readonly location?: PhysicsResolveRequest;
  readonly fabricABoundary: FabricBoundaryEnvelope;
  readonly fabricBBoundary: FabricBoundaryEnvelope;
  readonly permittedQuantum?: PermittedQuantum;
  readonly checks: readonly SeamProofCheckKind[];
  readonly verificationLevel?: "cryptographic" | "structural";
}

export interface SeamCheckResult {
  readonly check: SeamProofCheckKind;
  readonly status: "PROVED" | "REJECTED";
  readonly theoremId: string;
  readonly lhsInterval: SerializedQInterval;
  readonly rhsInterval: SerializedQInterval;
  readonly marginInterval: SerializedQInterval;
  readonly unit: string;
  readonly summary: string;
}

export interface SeamProofReceipt {
  readonly profile: "pact.mediated.impact-assessment/v0.1";
  readonly receipt_id: string;
  readonly request_id: string;
  readonly proposed_revision_digest: string;
  readonly opaque_scope_ref: string;
  readonly seam_id: string;
  readonly verdict: "no_impact_confirmed" | "impact_identified" | "unconfirmed";
  readonly impact_status: "no_impact_confirmed" | "impact_identified" | "unconfirmed";
  readonly coverage_status: "complete" | "unconfirmed";
  readonly verification_level: "cryptographic" | "structural";
  readonly authorises_execution: false;
  readonly exposes_interior_design: false;
  readonly evaluated_at: string;
  readonly expires_at: string;
  readonly quantum_applied: PermittedQuantum;
  readonly checks: readonly SeamCheckResult[];
  readonly canonical_digest: string;
  readonly resolvedLocation?: {
    readonly lat: number;
    readonly lon: number;
    readonly elevM: number;
    readonly t: string;
  } | null;
  readonly proofReceipt?: PhysicsProofReceipt;
}

export type SeamProofResponse = SeamProofReceipt;

export type SeamDemoScenario = "clear" | "perturbed";

export interface ConfidentialSeamDemoOptions {
  readonly scenario?: SeamDemoScenario;
  readonly location?: { readonly lat: number; readonly lon: number; readonly elevM?: number };
  readonly flyToSite?: boolean;
  readonly includeLocationInRequest?: boolean;
}

export interface ConfidentialSeamDemoResult {
  readonly scenario: SeamDemoScenario;
  readonly location: { readonly lat: number; readonly lon: number };
  readonly request: SeamProofRequest;
  readonly receipt: SeamProofReceipt;
  readonly satVolumes: readonly SatVolumeSpec[];
  readonly fluxOverlays: readonly FluxOverlaySpec[];
}

export interface StandardPhysicsBinding {
  readonly id: string;
  readonly standardCode: string;
  readonly title: string;
  readonly jurisdiction: string;
  readonly graphNodeId: string | null;
  readonly physicalLaw: {
    readonly name: string;
    readonly equation: string;
    readonly theoremId: string;
    readonly leanModule: string;
  };
  readonly empiricalSafetyFactor: {
    readonly symbol: string;
    readonly description: string;
    readonly envelope: SerializedQInterval;
  };
  readonly unmodelledFailureModes: readonly string[];
  readonly statutorySignOffRequired: true;
  readonly statutoryRole: string;
}

export interface StandardsPhysicsQuery {
  readonly jurisdiction?: string;
  readonly code?: string;
}

export interface StandardsPhysicsResponse {
  readonly generatedAt: string;
  readonly count: number;
  readonly filters: {
    readonly jurisdiction: string | null;
    readonly code: string | null;
  };
  readonly statutorySignOffRequired: true;
  readonly statutoryRole: string;
  readonly bindings: readonly StandardPhysicsBinding[];
  readonly attribution: string;
}

export interface LedgerMaterialInput {
  readonly materialId: string;
  readonly massTonnes: number;
  readonly compositionOverride?: readonly {
    readonly symbol: string;
    readonly massFraction: number;
  }[];
}

export interface LedgerWaterStreamsInput {
  readonly intakeKlYr: number;
  readonly makeupKlYr: number;
  readonly evaporationKlYr: number;
  readonly dischargeKlYr: number;
  readonly closedLoopRecirculationKlYr?: number;
}

export interface LedgerEnergyStreamsInput {
  readonly powerInMw: number;
  readonly powerOutMw: number;
  readonly powerLossMw: number;
  readonly hotTempK?: number;
  readonly coldTempK?: number;
}

export interface LedgerCircularityInput {
  readonly virginInputTonnes: number;
  readonly recycledInputTonnes: number;
  readonly recoveredOutputTonnes: number;
  readonly landfillOutputTonnes: number;
}

export interface LedgerAssetInput {
  readonly assetId: string;
  readonly name: string;
  readonly region: string;
  readonly materials: readonly LedgerMaterialInput[];
  readonly waterStreams: LedgerWaterStreamsInput;
  readonly energyStreams: LedgerEnergyStreamsInput;
  readonly circularity?: LedgerCircularityInput;
}

export interface ConservationLedgerRequest {
  readonly assets: readonly LedgerAssetInput[];
}

export interface ConservationViolation {
  readonly assetId: string;
  readonly law:
    | "STOICHIOMETRY_CLOSURE"
    | "WATER_MASS_BALANCE"
    | "FIRST_LAW_ENERGY"
    | "SECOND_LAW_CARNOT"
    | "CIRCULARITY_MASS_BALANCE";
  readonly theoremId: string;
  readonly residualRational: readonly [string, string];
  readonly residualApprox: number;
  readonly detail: string;
}

export interface LedgerAssetVerification {
  readonly assetId: string;
  readonly name: string;
  readonly region: string;
  readonly conservationStatus: "PROVED" | "VIOLATED";
  readonly stoichiometryProved: boolean;
  readonly waterBalanceProved: boolean;
  readonly zeroWaterCoolingProved: boolean;
  readonly firstLawEnergyProved: boolean;
  readonly carnotSecondLawProved: boolean;
  readonly circularityProved: boolean;
  readonly massTonnes: number;
  readonly embodiedCo2eTonnesInterval: SerializedQInterval;
  readonly violations: readonly ConservationViolation[];
}

export interface ConservationLedgerResponse {
  readonly evaluatedAt: string;
  readonly mode: "reference" | "evaluated";
  readonly conservationStatus: "PROVED" | "VIOLATED";
  readonly assetCount: number;
  readonly violations: readonly ConservationViolation[];
  readonly totals: {
    readonly tonnesCu: number;
    readonly tonnesSteel: number;
    readonly tonnesAl: number;
    readonly tonnesConcrete: number;
    readonly totalMassTonnes: number;
    readonly totalPowerInMw: number;
    readonly totalPowerOutMw: number;
    readonly totalLossMw: number;
    readonly waterIntakeKl: number;
    readonly waterMakeupKl: number;
    readonly waterDischargeKl: number;
    readonly zeroWaterCoolingAssets: number;
    readonly embodiedCo2eTonnes: number;
    readonly embodiedCo2eTonnesInterval: SerializedQInterval;
  };
  readonly perAsset: readonly LedgerAssetVerification[];
  readonly theoremIds: readonly string[];
  readonly attribution: string;
}

export type FluxDomain = "electrons" | "heat" | "fluid" | "molecules" | "photons";

export interface FluxOverlaySpec {
  readonly id: string;
  readonly domain: FluxDomain;
  /** 3D path coordinates [[lonDeg, latDeg, elevM], ...] (supports negative elevM down to -10,000 m and deeper). */
  readonly positions: readonly (readonly [number, number, number])[];
  readonly altitudeMode?: "absolute" | "relativeToGround";
  readonly radiusM?: number;
  readonly magnitude?: number;
  readonly unit?: string;
  readonly flowSpeed?: number;
  readonly color?: string;
  readonly opacity?: number;
  readonly visible?: boolean;
  readonly pickable?: boolean;
  readonly visibleFrom?: string;
  readonly visibleUntil?: string;
  readonly properties?: Readonly<Record<string, unknown>>;
}

export type SatVolumeStatus = "proved" | "clash" | "corridor" | "hold-point";

export interface SatVolumeSpec {
  readonly id: string;
  readonly centerLon: number;
  readonly centerLat: number;
  readonly centerElevM: number;
  /** Oriented box half-extents [hxEastM, hyNorthM, hzUpM] in meters. */
  readonly halfExtentsM: readonly [number, number, number];
  readonly headingDeg?: number;
  readonly status?: SatVolumeStatus;
  readonly xray?: boolean;
  readonly opacity?: number;
  readonly wireframe?: boolean;
  readonly visible?: boolean;
  readonly pickable?: boolean;
  readonly visibleFrom?: string;
  readonly visibleUntil?: string;
  readonly label?: string;
  readonly properties?: Readonly<Record<string, unknown>>;
}

export interface Sat3dClashResult {
  readonly clashed: boolean;
  readonly spatialSeparated: boolean;
  readonly temporalDisjoint: boolean;
  readonly separatingAxis: "x" | "y" | "z" | "obb" | "time" | null;
  readonly minimumSeparationM: number;
  readonly penetrationDepthM: number;
  readonly theoremId:
    | "lean4:physics:geometry4d:sat_3d_separated_implies_disjoint"
    | "lean4:physics:geometry4d:corridor_4d_time_disjoint_no_collision";
}

export interface PhysicsInspectorOptions {
  readonly section?: "seam" | "proofs" | "standards" | "counterfactual" | "ledger";
  readonly assetClass?: PhysicsAssetClass;
  readonly lat?: number;
  readonly lon?: number;
  readonly elevM?: number;
  readonly parameters?: CounterfactualParameters;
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
  readonly fluxOverlays?: readonly FluxOverlaySpec[];
  readonly satVolumes?: readonly SatVolumeSpec[];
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
  setFluxOverlays(overlays: readonly FluxOverlaySpec[]): void;
  removeFluxOverlay(id: string): void;
  setSatVolumes(volumes: readonly SatVolumeSpec[]): void;
  removeSatVolume(id: string): void;
  resolvePhysicsBoundary(req: PhysicsResolveRequest): Promise<PhysicsResolveResponse>;
  verifyPhysicsCounterfactual(req: PhysicsCounterfactualRequest): Promise<PhysicsCounterfactualResponse>;
  verifySeamProof(req: SeamProofRequest): Promise<SeamProofReceipt>;
  fetchPhysicsJwks(): Promise<PhysicsJwksResponse>;
  runConfidentialSeamDemo(opts?: ConfidentialSeamDemoOptions): Promise<ConfidentialSeamDemoResult>;
  clearConfidentialSeamDemo(): void;
  fetchStandardsPhysicsBindings(query?: StandardsPhysicsQuery): Promise<StandardsPhysicsResponse>;
  evaluateConservationLedger(req?: ConservationLedgerRequest): Promise<ConservationLedgerResponse>;
  openPhysicsInspector(opts?: PhysicsInspectorOptions): void;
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
