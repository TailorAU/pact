/**
 * Pure zero-DOM End-to-End RFC #133 Confidential Boundary Seam Proof Demo Builder & Visuals
 * for PACT Globe (4D).
 *
 * Constructs two vendor-neutral synthetic adjoining Fabrics:
 *  - Fabric A · Modular Energy Facility
 *  - Fabric B · Adjoining Corridor
 * sharing a common fence line, strictly exposing outer boundary envelopes ONLY
 * (`exposes_interior_design: false`, ZERO interior layout arrays or proprietary equipment lists).
 *
 * Pure ES2022 with zero DOM or Node globals so both browser SDK bundles and Node tests import cleanly.
 */
import type {
  ConfidentialSeamDemoOptions,
  ConfidentialSeamDemoResult,
  FluxOverlaySpec,
  PhysicsResolveRequest,
  SatVolumeSpec,
  SeamDemoScenario,
  SeamProofCheckKind,
  SeamProofReceipt,
  SeamProofRequest,
} from "./fabric-overlay-types.js";

export const SYNTHETIC_SEAM_DEMO_LOCATION = {
  lat: -23.8,
  lon: 151.1,
  elevM: 18,
  label: "Synthetic Subtropical Coastal Site (-23.80°, 151.10°)",
} as const;

export const SYNTHETIC_FABRIC_A_LABEL = "Fabric A · Modular Energy Facility" as const;
export const SYNTHETIC_FABRIC_B_LABEL = "Fabric B · Adjoining Corridor" as const;

export const CONFIDENTIAL_SEAM_ALL_CHECKS: readonly SeamProofCheckKind[] = [
  "sat_3d_clash",
  "epr_step_touch",
  "stormwater_containment",
  "noise_contour",
  "thermal_plume",
  "radiant_heat_flux",
] as const;

export const CONFIDENTIAL_SEAM_SAT_IDS = [
  "seam-demo-fabric-a",
  "seam-demo-fabric-b",
  "seam-demo-fence-line",
] as const;

export const CONFIDENTIAL_SEAM_FLUX_IDS = [
  "seam-demo-flux-epr",
  "seam-demo-flux-thermal",
  "seam-demo-flux-stormwater",
] as const;

const METERS_PER_DEG_LAT = 111_195;

function offsetGeoMeters(
  centerLat: number,
  centerLon: number,
  eastM: number,
  northM: number,
): readonly [number, number] {
  const cosLat = Math.max(0.1, Math.cos((centerLat * Math.PI) / 180));
  const lat = centerLat + northM / METERS_PER_DEG_LAT;
  const lon = centerLon + eastM / (METERS_PER_DEG_LAT * cosLat);
  return [lon, lat];
}

/**
 * Pure builder constructing a vendor-neutral synthetic two-Fabric RFC #133 Seam proof request
 * covering all 6 fence-line physical invariant checks (`sat_3d_clash`, `epr_step_touch`,
 * `stormwater_containment`, `noise_contour`, `thermal_plume`, `radiant_heat_flux`).
 *
 * Strictly contains outer boundary envelopes only — ZERO interior layout or proprietary fields.
 */
export function buildSyntheticTwoFabricSeamRequest(
  scenario: SeamDemoScenario,
  location?: PhysicsResolveRequest,
): SeamProofRequest {
  const isPerturbed = scenario === "perturbed";
  const timeWindow = {
    visibleFrom: "2026-01-01T00:00:00.000Z",
    visibleUntil: "2036-12-31T23:59:59.000Z",
  };

  // Clear baseline: 6 m fence-line separation (Fabric A [-84, -3], Fabric B [+3, +84]), 6 kA fault.
  // Perturbed (-8 m / +12 kA): Fabric A shifts +8 m east ([-76, +5]) encroaching 2 m across Fabric B [+3, +84],
  // fault surges +12 kA -> 18 kA, runoff increases, acoustic setback drops, thermal/radiant loads spike.
  const fabricABoundary = isPerturbed
    ? {
        envelopeId: "env-fabric-a-energy-facility",
        aabb: { minX: -76, minY: -55, minZ: -6, maxX: 5, maxY: 55, maxZ: 28 },
        timeWindow,
        faultCurrentKa: 18,
        gridResistanceOhm: 0.45,
        stepTouchLimitV: 1200,
        runoffVolumeM3: 245,
        bundCapacityM3: 240,
        soundPowerLevelDba: 96,
        boundaryDistanceM: 22,
        noiseLimitDba: 55,
        exhaustTempC: 82,
        ambientTempC: 42.5,
        plumeDilutionRatio: 8,
        maxDeltaTC: 3.0,
        sourceTempK: 1050,
        emissivity: 0.9,
        viewFactor: 0.12,
        radiantFluxLimitKwM2: 4.7,
      }
    : {
        envelopeId: "env-fabric-a-energy-facility",
        aabb: { minX: -84, minY: -55, minZ: -6, maxX: -3, maxY: 55, maxZ: 28 },
        timeWindow,
        faultCurrentKa: 6,
        gridResistanceOhm: 0.45,
        stepTouchLimitV: 1200,
        runoffVolumeM3: 180,
        bundCapacityM3: 240,
        soundPowerLevelDba: 96,
        boundaryDistanceM: 48,
        noiseLimitDba: 55,
        exhaustTempC: 64,
        ambientTempC: 42.5,
        plumeDilutionRatio: 12,
        maxDeltaTC: 3.0,
        sourceTempK: 820,
        emissivity: 0.85,
        viewFactor: 0.06,
        radiantFluxLimitKwM2: 4.7,
      };

  const fabricBBoundary = {
    envelopeId: "env-fabric-b-adjoining-corridor",
    aabb: { minX: 3, minY: -55, minZ: -6, maxX: 84, maxY: 55, maxZ: 24 },
    timeWindow,
    stepTouchLimitV: 1200,
    noiseLimitDba: 55,
    maxDeltaTC: 3.0,
    radiantFluxLimitKwM2: 4.7,
  };

  return {
    requestId: isPerturbed ? "req-seam-demo-perturbed-0001" : "req-seam-demo-clear-0001",
    proposedRevisionDigest: isPerturbed
      ? "sha256:9f3b7d1e5c8a2460b7d9f1a3c5e7092b4d6f8a0c2e4b6d8f0a2c4e6b8d0f2a41"
      : "sha256:4a7c9e2b1d8f3056a4c2e8f1b9d7035a6c8e1f2d4b6a8c0e2f4a6b8c0d2e4f60",
    opaqueScopeRef: "scope:fabric-a-fabric-b:fence-line-envelope",
    seamId: "seam:synthetic-coastal-corridor-01",
    ...(location !== undefined
      ? {
          location: {
            lat: location.lat,
            lon: location.lon,
            ...(location.elevM !== undefined ? { elevM: location.elevM } : {}),
            ...(location.t !== undefined ? { t: location.t } : {}),
          },
        }
      : {}),
    fabricABoundary,
    fabricBBoundary,
    permittedQuantum: {
      verdict: "verdict_only",
      likelihood: "withheld",
      severity: "withheld",
      cost: "withheld",
      schedule: "withheld",
      evidence: "summary_ref",
    },
    checks: [...CONFIDENTIAL_SEAM_ALL_CHECKS],
    verificationLevel: "cryptographic",
  };
}

/**
 * Builds the 3D WebGL2 SAT outer boundary volumes + animated boundary flux streams
 * (`electrons` EPR corridor, `heat` radiant/thermal plume, `fluid` stormwater bund)
 * around the shared fence line of Fabric A and Fabric B.
 */
export function buildConfidentialSeamDemoVisuals(
  scenario: SeamDemoScenario,
  location: { readonly lat: number; readonly lon: number },
  verdict?: SeamProofReceipt["verdict"],
): {
  readonly satVolumes: readonly SatVolumeSpec[];
  readonly fluxOverlays: readonly FluxOverlaySpec[];
} {
  const isClash = scenario === "perturbed" || verdict === "impact_identified";
  const fabricAEastOffsetM = isClash ? -35.5 : -43.5;
  const fabricBEastOffsetM = 43.5;

  const [aLon, aLat] = offsetGeoMeters(location.lat, location.lon, fabricAEastOffsetM, 0);
  const [bLon, bLat] = offsetGeoMeters(location.lat, location.lon, fabricBEastOffsetM, 0);
  const [fenceLon, fenceLat] = offsetGeoMeters(location.lat, location.lon, isClash ? 4.0 : 0, 0);

  const satVolumes: readonly SatVolumeSpec[] = [
    {
      id: CONFIDENTIAL_SEAM_SAT_IDS[0],
      centerLon: aLon,
      centerLat: aLat,
      centerElevM: 24,
      halfExtentsM: [40.5, 55, 22],
      headingDeg: 0,
      status: isClash ? "clash" : "proved",
      xray: true,
      wireframe: true,
      opacity: isClash ? 0.5 : 0.4,
      visible: true,
      pickable: true,
      label: `${SYNTHETIC_FABRIC_A_LABEL} (Outer Boundary Envelope)`,
      properties: {
        fabric: SYNTHETIC_FABRIC_A_LABEL,
        seamId: "seam:synthetic-coastal-corridor-01",
        scenario,
        exposesInteriorDesign: false,
      },
    },
    {
      id: CONFIDENTIAL_SEAM_SAT_IDS[1],
      centerLon: bLon,
      centerLat: bLat,
      centerElevM: 22,
      halfExtentsM: [40.5, 55, 20],
      headingDeg: 0,
      status: isClash ? "clash" : "corridor",
      xray: true,
      wireframe: true,
      opacity: isClash ? 0.5 : 0.4,
      visible: true,
      pickable: true,
      label: `${SYNTHETIC_FABRIC_B_LABEL} (Outer Boundary Envelope)`,
      properties: {
        fabric: SYNTHETIC_FABRIC_B_LABEL,
        seamId: "seam:synthetic-coastal-corridor-01",
        scenario,
        exposesInteriorDesign: false,
      },
    },
    {
      id: CONFIDENTIAL_SEAM_SAT_IDS[2],
      centerLon: fenceLon,
      centerLat: fenceLat,
      centerElevM: 24,
      halfExtentsM: [isClash ? 3.5 : 2.0, 62, 24],
      headingDeg: 0,
      status: isClash ? "clash" : "hold-point",
      xray: true,
      wireframe: true,
      opacity: isClash ? 0.62 : 0.34,
      visible: true,
      pickable: true,
      label: isClash
        ? "Shared Fence Line — 3D SAT Boundary Clash Zone"
        : "Shared Fence Line — 6 m Clear Boundary Corridor",
      properties: {
        seamId: "seam:synthetic-coastal-corridor-01",
        boundaryPlane: true,
        scenario,
        exposesInteriorDesign: false,
      },
    },
  ];

  // 1. Electrons: IEEE 80 EPR step/touch fault corridor across the shared fence line
  const [eprW_Lon, eprW_Lat] = offsetGeoMeters(location.lat, location.lon, -70, 26);
  const [eprM_Lon, eprM_Lat] = offsetGeoMeters(location.lat, location.lon, 0, 26);
  const [eprE_Lon, eprE_Lat] = offsetGeoMeters(location.lat, location.lon, 70, 26);

  // 2. Heat: Thermal plume & Stefan-Boltzmann radiant heat flux crossing fence line
  const [th1_Lon, th1_Lat] = offsetGeoMeters(location.lat, location.lon, -48, 0);
  const [th2_Lon, th2_Lat] = offsetGeoMeters(location.lat, location.lon, -6, 0);
  const [th3_Lon, th3_Lat] = offsetGeoMeters(location.lat, location.lon, 48, 0);

  // 3. Fluid: Stormwater containment bund & boundary perimeter drainage channel
  const [sw1_Lon, sw1_Lat] = offsetGeoMeters(location.lat, location.lon, -76, -46);
  const [sw2_Lon, sw2_Lat] = offsetGeoMeters(location.lat, location.lon, -4, -46);
  const [sw3_Lon, sw3_Lat] = offsetGeoMeters(location.lat, location.lon, 76, -46);

  const fluxOverlays: readonly FluxOverlaySpec[] = [
    {
      id: CONFIDENTIAL_SEAM_FLUX_IDS[0],
      domain: "electrons",
      positions: [
        [eprW_Lon, eprW_Lat, 16],
        [eprM_Lon, eprM_Lat, 18],
        [eprE_Lon, eprE_Lat, 16],
      ],
      radiusM: isClash ? 6.0 : 4.5,
      magnitude: isClash ? 18 : 6,
      unit: "kA",
      flowSpeed: isClash ? 4.4 : 2.4,
      color: isClash ? "#ef4444" : "#38bdf8",
      opacity: 0.92,
      visible: true,
      pickable: true,
      properties: {
        check: "epr_step_touch",
        label: isClash ? "EPR Fault Corridor (18 kA · REJECTED)" : "EPR Fault Corridor (6 kA · PROVED)",
        scenario,
      },
    },
    {
      id: CONFIDENTIAL_SEAM_FLUX_IDS[1],
      domain: "heat",
      positions: [
        [th1_Lon, th1_Lat, 34],
        [th2_Lon, th2_Lat, 44],
        [th3_Lon, th3_Lat, 48],
      ],
      radiusM: isClash ? 6.5 : 4.8,
      magnitude: isClash ? 7.4 : 1.3,
      unit: "kW/m2",
      flowSpeed: isClash ? 2.6 : 1.3,
      color: isClash ? "#ef4444" : "#f97316",
      opacity: 0.9,
      visible: true,
      pickable: true,
      properties: {
        check: "thermal_plume",
        label: isClash ? "Thermal Plume & Radiant Flux (REJECTED)" : "Thermal Plume & Radiant Flux (PROVED)",
        scenario,
      },
    },
    {
      id: CONFIDENTIAL_SEAM_FLUX_IDS[2],
      domain: "fluid",
      positions: [
        [sw1_Lon, sw1_Lat, 8],
        [sw2_Lon, sw2_Lat, 8],
        [sw3_Lon, sw3_Lat, 8],
      ],
      radiusM: isClash ? 5.5 : 4.2,
      magnitude: isClash ? 245 : 180,
      unit: "m3",
      flowSpeed: isClash ? 2.8 : 1.5,
      color: isClash ? "#f97316" : "#14b8a6",
      opacity: 0.88,
      visible: true,
      pickable: true,
      properties: {
        check: "stormwater_containment",
        label: isClash ? "Stormwater Bund Overflow Risk (REJECTED)" : "Stormwater Bund Containment (PROVED)",
        scenario,
      },
    },
  ];

  return { satVolumes, fluxOverlays };
}

export interface ConfidentialSeamDemoHostAdapter {
  readonly postSeamProof: (req: SeamProofRequest) => Promise<SeamProofReceipt>;
  readonly setSatVolumes: (volumes: readonly SatVolumeSpec[]) => void;
  readonly setFluxOverlays: (overlays: readonly FluxOverlaySpec[]) => void;
  readonly flyToSite?: (location: { readonly lat: number; readonly lon: number }) => void;
}

/**
 * Pure runtime orchestrator for `runConfidentialSeamDemo` — shared cleanly between
 * `mountPactGlobe` SDK and unit tests (zero DOM dependency).
 */
export async function executeConfidentialSeamDemo(
  host: ConfidentialSeamDemoHostAdapter,
  opts: ConfidentialSeamDemoOptions = {},
): Promise<ConfidentialSeamDemoResult> {
  const scenario: SeamDemoScenario = opts.scenario ?? "clear";
  const location = {
    lat: opts.location?.lat ?? SYNTHETIC_SEAM_DEMO_LOCATION.lat,
    lon: opts.location?.lon ?? SYNTHETIC_SEAM_DEMO_LOCATION.lon,
  };
  const requestLocation: PhysicsResolveRequest | undefined =
    opts.includeLocationInRequest === true
      ? {
          lat: location.lat,
          lon: location.lon,
          ...(opts.location?.elevM !== undefined
            ? { elevM: opts.location.elevM }
            : { elevM: SYNTHETIC_SEAM_DEMO_LOCATION.elevM }),
        }
      : undefined;

  const request = buildSyntheticTwoFabricSeamRequest(scenario, requestLocation);

  // Immediately render preliminary fence-line SAT volumes & flux overlays while evaluating
  const initialVisuals = buildConfidentialSeamDemoVisuals(scenario, location);
  host.setSatVolumes(initialVisuals.satVolumes);
  host.setFluxOverlays(initialVisuals.fluxOverlays);
  if (opts.flyToSite !== false) {
    host.flyToSite?.(location);
  }

  const receipt = await host.postSeamProof(request);

  // Re-sync visuals against live server verdict
  const finalVisuals = buildConfidentialSeamDemoVisuals(scenario, location, receipt.verdict);
  host.setSatVolumes(finalVisuals.satVolumes);
  host.setFluxOverlays(finalVisuals.fluxOverlays);

  return {
    scenario,
    location,
    request,
    receipt,
    satVolumes: finalVisuals.satVolumes,
    fluxOverlays: finalVisuals.fluxOverlays,
  };
}
