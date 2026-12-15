import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { PublicTruthItem } from "../ports/pact-client.js";
import type { RouteHeaderMap, RouteSecurityTier, SecurityPolicyConfig } from "../ports/security-policy.js";
import type { TelemetryEnvelope } from "../ports/telemetry-adapter.js";
import {
  AU_AQUIFERS_ATTRIBUTION,
  AU_AQUIFERS_LICENSE,
  AU_ENERGY_ATTRIBUTION,
  AU_ENERGY_LICENSE,
  AU_GEOLOGY_ATTRIBUTION,
  AU_GEOLOGY_LICENSE,
  buildAuAquifersResponse,
  buildAuEnergyResponse,
  buildAuGeologyResponse,
  buildDemProfile,
  buildFallbackImageryMetadata,
  buildFallbackSolarImageryResponse,
  CURATED_AU_AQUIFERS,
  CURATED_AU_GAS_PIPELINES,
  CURATED_AU_GEOLOGY_BASINS,
  CURATED_AU_TRANSMISSION_LINES,
  DEM_ATTRIBUTION,
  DEM_LICENSE,
  haversineDistanceM,
  IMAGERY_ATTRIBUTION,
  IMAGERY_LICENSE,
  MAX_DEM_MERCATOR_LAT,
  parseAuAquifersQuery,
  parseAuEnergyQuery,
  parseAuGeologyQuery,
  parseDemProfileBody,
  parseDemProfileQuery,
  parseImageryMetadataQuery,
  parseSolarImageryFrameQuery,
  parseSolarImageryManifestQuery,
  SEA_LEVEL_TERRARIUM_256_PNG,
  SOLAR_IMAGERY_ATTRIBUTION,
  SOLAR_IMAGERY_LICENSE,
  validateDemTileCoords,
  type AuAquifersQuery,
  type AuAquifersResponse,
  type AuEnergyQuery,
  type AuEnergyResponse,
  type AuGeologyQuery,
  type AuGeologyResponse,
  type DemProfileRequest,
  type DemProfileResponse,
  type DemTileResult,
  type ImageryMetadataCoords,
  type ImageryMetadataResponse,
  type SolarImageryFrameQuery,
  type SolarImageryFrameResult,
  type SolarImageryManifestQuery,
  type SolarImageryManifestResponse,
} from "../slices/feeds/index.js";
import {
  parseStrictBbox,
  QLD_ATTRIBUTION,
  QLD_LICENSE,
  type QldBbox,
  type QldFeedEnvelope,
  type QldOperationalSummary,
  type QldTransitModeCounts,
} from "../slices/feeds/qld-live.js";
import {
  filterEpistemicSnapshot,
  getNeutralStackTerminology,
  parseEffectiveTimestampMs,
} from "../slices/graph/index.js";
import {
  getPublicCitationEndpoint,
  PUBLIC_TRUTH_KINDS,
  queryPublicTruthEndpoint,
  verifySeamManifestEndpoint,
} from "../slices/pact/index.js";
import {
  buildReferenceConservationLedger,
  CONSERVATION_LEDGER_ATTRIBUTION,
  ConservationLedgerValidationError,
  CounterfactualValidationError,
  createPhysicsReceiptSigner,
  evaluateConservationLedger,
  evaluatePhysicsCounterfactual,
  evaluateSeamBoundaryProof,
  MAX_VERIFY_BODY_BYTES,
  parseConservationLedgerRequest,
  parseCounterfactualVerifyRequest,
  parsePhysicsResolveBody,
  parsePhysicsResolveQuery,
  parseSeamProofRequest,
  PHYSICS_RESOLVER_ATTRIBUTION,
  PHYSICS_RESOLVER_LICENSE,
  queryStandardsPhysicsOverlay,
  resolveBoundaryConditions,
  SeamProofValidationError,
  STANDARDS_PHYSICS_ATTRIBUTION,
  type CorridorReference,
  type LiveClimateSummary,
  type PhysicsReceiptSigner,
  type ResolvedEarthContext,
} from "../slices/physics/index.js";
import { buildRouteSecurityHeaders, validateRadarHostUrl } from "../slices/security/index.js";
import {
  buildLeanProofSuiteManifest,
  LEAN_PROOF_DOMAINS,
  ROMAN_FIRST_LIGHT_TARGETS,
  type LeanProofDomain,
} from "../slices/solar/index.js";
import {
  buildPactPhysicsSuiteManifest,
  PACT_PHYSICS_DOMAINS,
  type PactPhysicsDomain,
} from "../slices/solar/lean-proofs-manifest.js";
import {
  buildVisibleGraphEdges,
  PROJECTED_REFERENCE_GRAPH,
  REFERENCE_EPISTEMIC_EDGES,
  REFERENCE_EPISTEMIC_METADATA,
} from "./reference-graph.js";

export const GLOBE_TELEMETRY_FEEDS = [
  "flights",
  "maritime",
  "energy",
  "spatial",
  "earth-events",
  "satellites",
  "weather",
  "infra",
  "solar",
] as const;

export type GlobeTelemetryFeedName = (typeof GLOBE_TELEMETRY_FEEDS)[number];

export const QLD_TELEMETRY_FEEDS = [
  "qld",
  "qld/transit",
  "qld/air-quality",
  "qld/emergencies",
  "qld/planning",
] as const;

export type QldTelemetryFeedName = (typeof QLD_TELEMETRY_FEEDS)[number];

export interface GlobeCatalogFeedEntry {
  readonly id: string;
  readonly path: string;
  readonly method: "GET" | "POST" | "GET, POST";
  readonly group: "qld-live" | "global-live" | "epistemic-truth" | "subsurface-truth" | "physics-truth";
  readonly description: string;
  readonly queryParams: readonly string[];
  readonly ttlSeconds: number | null;
  readonly attribution: string;
  readonly license: string;
  readonly cors: "*";
}

export interface GlobeCatalogResponse {
  readonly surface: "PACT Globe (4D)";
  readonly schemaVersion: "1.0";
  readonly generatedAt: string;
  readonly sdk: {
    readonly moduleUrl: "/assets/pact-globe-sdk.js";
    readonly stylesheetUrl: "/assets/globe.css";
    readonly embedUrl: "/globe/embed";
  };
  readonly feeds: readonly GlobeCatalogFeedEntry[];
}

const GLOBE_FEED_ALIASES: ReadonlyMap<string, GlobeTelemetryFeedName> = new Map([
  ["vessels", "maritime"],
  ["earth", "earth-events"],
]);

export type GlobeTelemetryHandlersMap = Partial<
  Record<GlobeTelemetryFeedName, (url: URL, signal?: AbortSignal) => Promise<TelemetryEnvelope<unknown>>> &
    Record<QldTelemetryFeedName, (url: URL, signal?: AbortSignal) => Promise<QldFeedEnvelope<unknown>>> & {
      readonly weatherTile: (upstreamUrl: string, signal?: AbortSignal) => Promise<Uint8Array | null>;
      readonly demTile: (z: number, x: number, y: number, signal?: AbortSignal) => Promise<DemTileResult>;
      readonly demProfile: (request: DemProfileRequest, signal?: AbortSignal) => Promise<DemProfileResponse>;
      readonly imageryMetadata: (coords: ImageryMetadataCoords, signal?: AbortSignal) => Promise<ImageryMetadataResponse>;
      readonly auGeology: (query: AuGeologyQuery, signal?: AbortSignal) => Promise<AuGeologyResponse>;
      readonly auAquifers: (query: AuAquifersQuery, signal?: AbortSignal) => Promise<AuAquifersResponse>;
      readonly auEnergy: (query: AuEnergyQuery, signal?: AbortSignal) => Promise<AuEnergyResponse>;
      readonly solarImagery: (
        query: SolarImageryManifestQuery,
        signal?: AbortSignal,
      ) => Promise<SolarImageryManifestResponse>;
      readonly solarImageryFrame: (
        query: SolarImageryFrameQuery,
        signal?: AbortSignal,
      ) => Promise<SolarImageryFrameResult | null>;
      readonly physicsClimate: (
        lat: number,
        lon: number,
        signal?: AbortSignal,
      ) => Promise<LiveClimateSummary | null>;
      readonly physicsCorridors: (
        lat: number,
        lon: number,
        signal?: AbortSignal,
      ) => Promise<{
        readonly electricity: readonly CorridorReference[];
        readonly gas: readonly CorridorReference[];
        readonly provider: string;
      } | null>;
    }
>;

export interface GlobeServerOptions {
  readonly securityConfig: SecurityPolicyConfig;
  readonly telemetryHandlers?: GlobeTelemetryHandlersMap;
  readonly physicsSigningKeyPem?: string;
}

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;
const STRICT_LIMIT_RE = /^(?:[1-9]\d?|100)$/;
const STRICT_JURISDICTION_RE = /^(?:UNIVERSAL|[A-Za-z]{2,4}(?:-[A-Za-z0-9]{1,8})?)$/i;
const STRICT_RFC3339_RE =
  /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])[Tt]([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.(\d{1,9}))?(?:([Zz])|([+-])([01]\d|2[0-3]):([0-5]\d))$/;
const MAX_JSON_BODY_BYTES = 64 * 1024;
const CITATION_PREFIX = "/api/v1/pact/citations/";
const GLOBE_FEED_PREFIX = "/api/globe/";
const WEATHER_TILE_PATH_RE = /^\/api\/globe\/weather\/tile\/([0-7])\/(\d{1,3})\/(\d{1,3})\.png$/;
const RADAR_FRAME_PATH_RE = /^\/v2\/radar\/[0-9a-zA-Z_-]{1,64}$/;
const RADAR_COLOR_RE = /^[0-8]$/;
const RADAR_OPTIONS_RE = /^[01]_[01]$/;
const TRANSPARENT_1X1_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVQI12NgAAIAAAUAAeImBZsAAAAASUVORK5CYII=",
  "base64",
);
const GLOBE_FEED_SET: ReadonlySet<string> = new Set(GLOBE_TELEMETRY_FEEDS);
const QLD_FEED_SET: ReadonlySet<string> = new Set(QLD_TELEMETRY_FEEDS);
const LEAN_PROOF_DOMAIN_SET: ReadonlySet<string> = new Set(LEAN_PROOF_DOMAINS);
const PACT_PHYSICS_DOMAIN_SET: ReadonlySet<string> = new Set(PACT_PHYSICS_DOMAINS);

export function buildGlobeCatalog(generatedAt = new Date().toISOString()): GlobeCatalogResponse {
  return {
    surface: "PACT Globe (4D)",
    schemaVersion: "1.0",
    generatedAt,
    sdk: {
      moduleUrl: "/assets/pact-globe-sdk.js",
      stylesheetUrl: "/assets/globe.css",
      embedUrl: "/globe/embed",
    },
    feeds: [
      {
        id: "qld",
        path: "/api/globe/qld",
        method: "GET",
        group: "qld-live",
        description:
          "Combined live Queensland operational summary across QLD1 grid, SEQ transit, DESI air quality, QFD/BOM alerts, and public SDA/PDA planning zones.",
        queryParams: [],
        ttlSeconds: 15,
        attribution: QLD_ATTRIBUTION.summary,
        license: QLD_LICENSE.summary,
        cors: "*",
      },
      {
        id: "qld-transit",
        path: "/api/globe/qld/transit",
        method: "GET",
        group: "qld-live",
        description:
          "Live TransLink South East Queensland GTFS-RT vehicle positions (rail, CityCat/SMBI ferries, G:link trams, buses), prioritized up to 400 vehicles.",
        queryParams: ["bbox"],
        ttlSeconds: 15,
        attribution: QLD_ATTRIBUTION.transit,
        license: QLD_LICENSE.ccByQld,
        cors: "*",
      },
      {
        id: "qld-air-quality",
        path: "/api/globe/qld/air-quality",
        method: "GET",
        group: "qld-live",
        description:
          "Live Queensland DESI air quality monitoring stations (PM2.5, PM10, Ozone, NO2, SO2, AQI category).",
        queryParams: [],
        ttlSeconds: 300,
        attribution: QLD_ATTRIBUTION.airQuality,
        license: QLD_LICENSE.ccByQld,
        cors: "*",
      },
      {
        id: "qld-emergencies",
        path: "/api/globe/qld/emergencies",
        method: "GET",
        group: "qld-live",
        description:
          "Live Queensland Fire Department (QFD) bushfire/smoke alerts and Bureau of Meteorology (BOM) Queensland weather warnings.",
        queryParams: [],
        ttlSeconds: 120,
        attribution: QLD_ATTRIBUTION.emergencies,
        license: QLD_LICENSE.emergencies,
        cors: "*",
      },
      {
        id: "qld-planning",
        path: "/api/globe/qld/planning",
        method: "GET",
        group: "qld-live",
        description:
          "Gazetted Queensland State Development Areas (SDAs) and Priority Development Areas (PDAs) as simplified WGS84 GeoJSON polygons.",
        queryParams: ["bbox", "type"],
        ttlSeconds: 3600,
        attribution: QLD_ATTRIBUTION.planning,
        license: QLD_LICENSE.ccByQld,
        cors: "*",
      },
      {
        id: "energy",
        path: "/api/globe/energy",
        method: "GET",
        group: "global-live",
        description: "Live Australian NEM regional dispatch prices, demand MW, and interconnector flows (NER Clause 3.9.3).",
        queryParams: [],
        ttlSeconds: 60,
        attribution: QLD_ATTRIBUTION.energy,
        license: QLD_LICENSE.aemo,
        cors: "*",
      },
      {
        id: "flights",
        path: "/api/globe/flights",
        method: "GET",
        group: "global-live",
        description: "Live ADS-B public aircraft positions around a quantized coordinate cell.",
        queryParams: ["lat", "lon", "dist"],
        ttlSeconds: 15,
        attribution: "Public ADS-B Exchange Mirrors (adsb.lol / adsb.fi)",
        license: "Open Public ADS-B Data",
        cors: "*",
      },
      {
        id: "earth-events",
        path: "/api/globe/earth-events",
        method: "GET",
        group: "global-live",
        description: "Live global natural events and M4.5+ earthquakes.",
        queryParams: [],
        ttlSeconds: 120,
        attribution: "NASA EONET & USGS Earthquake Hazards Program",
        license: "Public Domain (US Government)",
        cors: "*",
      },
      {
        id: "weather",
        path: "/api/globe/weather",
        method: "GET",
        group: "global-live",
        description: "Live global weather radar frame timestamps.",
        queryParams: [],
        ttlSeconds: 120,
        attribution: "RainViewer Public Weather Radar API",
        license: "Public Weather Radar Data",
        cors: "*",
      },
      {
        id: "solar",
        path: "/api/globe/solar",
        method: "GET",
        group: "global-live",
        description:
          "Live J2000 solar system ephemerides (26 bodies including JWST & Nancy Grace Roman at L2), Roman Dec 7 2026 first-light deep-sky targets, and NOAA SWPC space weather indices.",
        queryParams: [],
        ttlSeconds: 120,
        attribution: "NOAA Space Weather Prediction Center, NASA Roman First-Light & J2000 Ephemeris",
        license: "Public Domain (NOAA SWPC / NASA)",
        cors: "*",
      },
      {
        id: "solarImagery",
        path: "/api/globe/solar/imagery",
        method: "GET",
        group: "global-live",
        description:
          "Live NOAA SWPC GOES-19 SUVI multi-frame EUV solar animation manifest (304 Å, 171 Å, 195 Å) with same-origin proxied PNG frames.",
        queryParams: ["channel", "count"],
        ttlSeconds: 120,
        attribution: SOLAR_IMAGERY_ATTRIBUTION,
        license: SOLAR_IMAGERY_LICENSE,
        cors: "*",
      },
      {
        id: "satellites",
        path: "/api/globe/satellites",
        method: "GET",
        group: "global-live",
        description:
          "Live SGP4/J2 orbital propagation for ISS, Tiangong, Hubble, NOAA-20/21, Himawari-9, and curated public satellites (30-min GP/TLE cache).",
        queryParams: [],
        ttlSeconds: 1800,
        attribution: "CelesTrak GP / Public TLE Orbital Elements & PACT Globe SGP4 Propagator",
        license: "Public Domain / MIT",
        cors: "*",
      },
      {
        id: "maritime",
        path: "/api/globe/maritime",
        method: "GET",
        group: "global-live",
        description: "Public AIS maritime vessel telemetry adapter.",
        queryParams: [],
        ttlSeconds: 60,
        attribution: "PACT Globe Maritime Adapter",
        license: "MIT",
        cors: "*",
      },
      {
        id: "spatial",
        path: "/api/globe/spatial",
        method: "GET",
        group: "global-live",
        description: "Public spatial reference stations and authority nodes.",
        queryParams: ["q"],
        ttlSeconds: 300,
        attribution: "PACT Globe Public Spatial Reference",
        license: "MIT",
        cors: "*",
      },
      {
        id: "infra",
        path: "/api/globe/infra",
        method: "GET",
        group: "global-live",
        description: "Curated public submarine cable and HVDC interconnector references.",
        queryParams: [],
        ttlSeconds: 3600,
        attribution: "PACT Globe Public Infrastructure Reference",
        license: "MIT",
        cors: "*",
      },
      {
        id: "graph",
        path: "/api/globe/graph",
        method: "GET",
        group: "epistemic-truth",
        description: "4D epistemic truth/consensus graph filtered by jurisdiction and ISO-8601 effective timestamp.",
        queryParams: ["jurisdiction", "asOf"],
        ttlSeconds: null,
        attribution: "PACT Protocol Public Epistemic Reference Graph",
        license: "MIT",
        cors: "*",
      },
      {
        id: "proofs",
        path: "/api/globe/proofs",
        method: "GET",
        group: "epistemic-truth",
        description:
          "Machine-checked Lean 4.36.0 first-principles physics proof catalog covering PactSolarPhysics (39 theorems) and PactPhysics (CODATA 2022, 118 IUPAC elements, certified materials, and 5 conservation-law modules).",
        queryParams: ["domain", "suite"],
        ttlSeconds: 300,
        attribution: "PACT Protocol Lean 4 Formal Physics Suites (PactSolarPhysics & PactPhysics)",
        license: "MIT",
        cors: "*",
      },
      {
        id: "pact-truth",
        path: "/api/v1/pact/truth",
        method: "GET",
        group: "epistemic-truth",
        description: "PACT v2.3 paginated public truth registry (legislation, standards, claims, axioms).",
        queryParams: ["jurisdiction", "kind", "asOf", "cursor", "limit"],
        ttlSeconds: null,
        attribution: "PACT Protocol Public Truth Plane",
        license: "MIT",
        cors: "*",
      },
      {
        id: "demTiles",
        path: "/api/globe/dem/{z}/{x}/{y}.png",
        method: "GET",
        group: "subsurface-truth",
        description:
          "Same-origin Terrarium RGB DEM elevation PNG tiles (z=0..15) backed by public Mapzen/AWS Elevation Tiles with deterministic sea-level PNG fallback.",
        queryParams: [],
        ttlSeconds: 86400,
        attribution: DEM_ATTRIBUTION,
        license: DEM_LICENSE,
        cors: "*",
      },
      {
        id: "demProfile",
        path: "/api/globe/dem/profile",
        method: "GET, POST",
        group: "subsurface-truth",
        description:
          "Multi-point surface elevation transect sampled from Terrarium DEM tiles with bilinear interpolation and relief summary.",
        queryParams: ["points", "samples", "zoom"],
        ttlSeconds: 3600,
        attribution: DEM_ATTRIBUTION,
        license: DEM_LICENSE,
        cors: "*",
      },
      {
        id: "imageryMetadata",
        path: "/api/globe/imagery/metadata",
        method: "GET",
        group: "subsurface-truth",
        description:
          "Satellite basemap vintage, ground resolution, and zoom metadata for WGS84 (lat, lon) from Esri World Imagery public REST metadata with honest fallback.",
        queryParams: ["lat", "lon"],
        ttlSeconds: 3600,
        attribution: IMAGERY_ATTRIBUTION,
        license: IMAGERY_LICENSE,
        cors: "*",
      },
      {
        id: "auGeology",
        path: "/api/globe/au/geology",
        method: "GET",
        group: "subsurface-truth",
        description:
          "Major Australian geological basins and stratigraphic boundaries with negative top/base elevations in GeoJSON or 3D indexed surface mesh format.",
        queryParams: ["bbox", "state", "basin", "format"],
        ttlSeconds: 86400,
        attribution: AU_GEOLOGY_ATTRIBUTION,
        license: AU_GEOLOGY_LICENSE,
        cors: "*",
      },
      {
        id: "auAquifers",
        path: "/api/globe/au/aquifers",
        method: "GET",
        group: "subsurface-truth",
        description:
          "Major Australian groundwater aquifers and Great Artesian Basin hydrostratigraphic units with confinement, salinity, and GeoJSON or 3D mesh output.",
        queryParams: ["bbox", "basin", "format"],
        ttlSeconds: 86400,
        attribution: AU_AQUIFERS_ATTRIBUTION,
        license: AU_AQUIFERS_LICENSE,
        cors: "*",
      },
      {
        id: "auEnergy",
        path: "/api/globe/au/energy",
        method: "GET",
        group: "subsurface-truth",
        description:
          "Australian national energy infrastructure (NEM/SWIS/NWIS transmission corridors, gas pipelines, generation/storage/substations) bundled with live AEMO NEM market telemetry.",
        queryParams: ["bbox", "region", "layer"],
        ttlSeconds: 60,
        attribution: AU_ENERGY_ATTRIBUTION,
        license: AU_ENERGY_LICENSE,
        cors: "*",
      },
      {
        id: "physicsResolve",
        path: "/api/globe/physics/resolve",
        method: "GET, POST",
        group: "physics-truth",
        description:
          "4D Earth-to-Physics boundary-condition resolver returning certified BigInt rational intervals (wind, thermal, solar, corrosivity, seismic PGA, soil resistivity, slope) with open geotechnical Hold Points and public corridor references.",
        queryParams: ["lat", "lon", "elevM", "t"],
        ttlSeconds: 300,
        attribution: PHYSICS_RESOLVER_ATTRIBUTION,
        license: PHYSICS_RESOLVER_LICENSE,
        cors: "*",
      },
      {
        id: "physicsSeamProof",
        path: "/api/globe/physics/seam-proof",
        method: "POST",
        group: "physics-truth",
        description:
          "Confidential cross-Seam boundary proof evaluator (RFC #133 pact.mediated.impact-assessment/v0.1) running exact rational interval checks (SAT 3D/4D, IEEE 80 EPR, bunding, ISO 9613-2 noise, thermal plume, Stefan-Boltzmann flux) with fail-closed proprietary interior rejection.",
        queryParams: [],
        ttlSeconds: null,
        attribution: "PACT Protocol Confidential Seam Physical Proof Engine (RFC #133)",
        license: "MIT",
        cors: "*",
      },
      {
        id: "physicsStandards",
        path: "/api/globe/physics/standards",
        method: "GET",
        group: "physics-truth",
        description:
          "Standards-to-Physics Z-Truth overlay mapping public engineering codes (AS/NZS 1170.2, AS 4100, AS 3600, IEEE 80, AS/NZS 7000, ISO 9613-2, AS 1940, NER 3.9.3, QLD EP Act) to PactPhysics laws, empirical safety envelopes, unmodelled failure modes, and mandatory RPEQ/CPEng sign-off.",
        queryParams: ["jurisdiction", "code"],
        ttlSeconds: 3600,
        attribution: STANDARDS_PHYSICS_ATTRIBUTION,
        license: "MIT",
        cors: "*",
      },
      {
        id: "physicsVerify",
        path: "/api/globe/physics/verify",
        method: "POST",
        group: "physics-truth",
        description:
          "Sandboxed, injection-hardened counterfactual first-principles stress-tester evaluating certified BigInt rational interval inequalities across thermodynamics, wind/buckling, 1/V^2 Joule loss, IEEE 80 EPR, Paschen clearance, radiant flux, and 4D SAT clearance.",
        queryParams: [],
        ttlSeconds: null,
        attribution: "PACT Protocol Certified Counterfactual Physics Verifier (PactPhysics)",
        license: "MIT",
        cors: "*",
      },
      {
        id: "physicsLedger",
        path: "/api/globe/physics/ledger",
        method: "GET, POST",
        group: "physics-truth",
        description:
          "Conservation-checked mass, energy, water, circularity, and embodied carbon ledger verifying exact stoichiometric closure (sum w_i = 1), zero-water cooling balance, 1st Law P_in = P_out + P_loss, and 2nd Law Carnot bounds.",
        queryParams: [],
        ttlSeconds: 300,
        attribution: CONSERVATION_LEDGER_ATTRIBUTION,
        license: "MIT",
        cors: "*",
      },
      {
        id: "physicsJwks",
        path: "/api/globe/physics/jwks",
        method: "GET",
        group: "physics-truth",
        description:
          "Public NIST P-256 (ES256) JSON Web Key Set (JWKS) and Lean 4.36.0 .olean manifest digests for independent cryptographic verification of PACT Globe Physics ProofReceipts.",
        queryParams: [],
        ttlSeconds: 300,
        attribution: "PACT Protocol Physics ProofReceipt Verification Keys (ES256 / Lean 4.36.0)",
        license: "MIT",
        cors: "*",
      },
    ],
  };
}
const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const GLOBE_PACKAGE_ROOT =
  path.basename(path.resolve(THIS_DIR, "..", "..")) === "dist"
    ? path.resolve(THIS_DIR, "..", "..", "..")
    : path.resolve(THIS_DIR, "..", "..");
const CLIENT_ASSETS_DIR = path.join(GLOBE_PACKAGE_ROOT, "dist", "client");

interface StaticAssetSpec {
  readonly filename: string;
  readonly contentType: string;
  readonly cacheControl: string;
  readonly publicReadOnlyCors?: boolean;
}

const PUBLIC_READONLY_CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
} as const;

const STATIC_ASSET_ALLOWLIST: ReadonlyMap<string, StaticAssetSpec> = new Map([
  [
    "/maplibre-gl-worker.js",
    {
      filename: "maplibre-gl-worker.js",
      contentType: "application/javascript; charset=utf-8",
      cacheControl: "public, max-age=3600",
    },
  ],
  [
    "/assets/maplibre-gl-csp.js",
    {
      filename: "maplibre-gl-csp.js",
      contentType: "application/javascript; charset=utf-8",
      cacheControl: "public, max-age=3600",
    },
  ],
  [
    "/assets/maplibre-gl.css",
    {
      filename: "maplibre-gl.css",
      contentType: "text/css; charset=utf-8",
      cacheControl: "public, max-age=3600",
    },
  ],
  [
    "/assets/globe.css",
    {
      filename: "globe.css",
      contentType: "text/css; charset=utf-8",
      cacheControl: "public, max-age=300",
      publicReadOnlyCors: true,
    },
  ],
  [
    "/assets/globe-app.js",
    {
      filename: "globe-app.js",
      contentType: "application/javascript; charset=utf-8",
      cacheControl: "public, max-age=300",
    },
  ],
  [
    "/assets/globe-embed.js",
    {
      filename: "globe-embed.js",
      contentType: "application/javascript; charset=utf-8",
      cacheControl: "public, max-age=300",
    },
  ],
  [
    "/assets/pact-globe-sdk.js",
    {
      filename: "pact-globe-sdk.js",
      contentType: "application/javascript; charset=utf-8",
      cacheControl: "public, max-age=300",
      publicReadOnlyCors: true,
    },
  ],
  [
    "/assets/pact-globe-sdk.js.map",
    {
      filename: "pact-globe-sdk.js.map",
      contentType: "application/json; charset=utf-8",
      cacheControl: "public, max-age=300",
      publicReadOnlyCors: true,
    },
  ],
]);

function loadStaticClientAsset(
  spec: StaticAssetSpec,
  assetCache: Map<string, Buffer>,
): Buffer | null {
  const cached = assetCache.get(spec.filename);
  if (cached) {
    return cached;
  }
  const fullPath = path.join(CLIENT_ASSETS_DIR, spec.filename);
  try {
    const data = fs.readFileSync(fullPath);
    assetCache.set(spec.filename, data);
    return data;
  } catch {
    return null;
  }
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/'/g, "&#39;");
}

function extractSanitizedEmbedOrigins(embedHeaders: RouteHeaderMap): string {
  const csp = embedHeaders["Content-Security-Policy"];
  for (const directive of csp.split(";")) {
    const tokens = directive.trim().split(/\s+/).filter(Boolean);
    if (tokens[0] === "frame-ancestors") {
      return tokens
        .slice(1)
        .filter((t) => t !== "'none'")
        .join(",");
    }
  }
  return "";
}

const LANDING_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>PACT Globe (4D) — Neutral Public Truth Plane</title>
</head>
<body data-surface="pact-root">
  <main>
    <h1>PACT Globe (4D)</h1>
    <p>Neutral open-protocol public Earth, epistemic truth/consensus graph, and Fabric-to-Fabric Seam verification plane.</p>
    <nav aria-label="PACT Globe routes">
      <ul>
        <li><a href="/globe">Interactive PACT System &amp; Globe (4D)</a></li>
        <li><a href="/globe/system">PACT System (4D) — Live Solar System</a></li>
        <li><a href="/map">PACT Globe (4D) — Earth Surface</a></li>
        <li><a href="/globe/embed">Read-Only Embed Surface</a></li>
        <li><a href="/api/globe/graph">4D Epistemic Graph API</a></li>
        <li><a href="/api/globe/proofs">Lean 4 Physics Proofs API</a></li>
        <li><a href="/api/globe/solar">Live Solar System &amp; Space Weather API</a></li>
        <li><a href="/api/v1/pact/truth">PACT Public Truth API</a></li>
        <li><a href="/healthz">Health Status</a></li>
      </ul>
    </nav>
  </main>
</body>
</html>
`;

function renderGlobePageHtml(defaultBody: "system" | "earth"): string {
  const title = defaultBody === "system" ? "PACT System (4D)" : "PACT Globe (4D)";
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${title}</title>
  <link rel="stylesheet" href="/assets/globe.css" />
  <script src="/assets/globe-app.js" defer></script>
</head>
<body data-surface="pact-globe" data-tier="globe" data-default-body="${defaultBody}" data-stack="PACT Globe (4D) -> Loom (3D) -> Fabric (2D) -> Thread (1D) -> Strand (0D) | Seam: Fabric <-> Fabric">
  <main id="pact-globe-viewport" class="pg-viewport" role="application" aria-label="PACT Globe 4D spatial viewport"></main>
</body>
</html>
`;
}

const GLOBE_SYSTEM_PAGE_HTML = renderGlobePageHtml("system");
const GLOBE_MAP_PAGE_HTML = renderGlobePageHtml("earth");

function renderEmbedPageHtml(embedHeaders: RouteHeaderMap): string {
  const safeOrigins = escapeHtmlAttr(extractSanitizedEmbedOrigins(embedHeaders));
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>PACT Globe (4D) — Read-Only Embed</title>
  <link rel="stylesheet" href="/assets/maplibre-gl.css" />
  <link rel="stylesheet" href="/assets/globe.css" />
  <script src="/assets/maplibre-gl-csp.js" defer></script>
  <script src="/assets/globe-embed.js" defer></script>
</head>
<body data-surface="pact-globe-embed" data-tier="embed" data-readonly="true" data-embed-origins="${safeOrigins}">
  <main id="pact-globe-embed-viewport" class="pg-viewport" role="region" aria-label="PACT Globe read-only spatial view"></main>
</body>
</html>
`;
}

const WORKER_FALLBACK_JS = Buffer.from(
  '/* PACT Globe MapLibre WebGL worker fallback (run npm run build:client to populate) */\n"use strict";\n',
  "utf8",
);

/**
 * Deterministic 16x16 32-bit RGBA ICO favicon (neutral teal globe emblem) served on GET /favicon.ico
 * under restrictive default CSP so cold /globe loads emit zero 404 console errors (PGB-007).
 */
function buildGlobeFaviconIco(): Buffer {
  const width = 16;
  const height = 16;
  const xorBytes = width * height * 4;
  const andRowBytes = 4; // 16 bits padded to 32-bit boundary
  const andBytes = height * andRowBytes;
  const dibHeaderSize = 40;
  const imageSize = dibHeaderSize + xorBytes + andBytes;
  const ico = Buffer.alloc(6 + 16 + imageSize);

  // ICONDIR (6 bytes)
  ico.writeUInt16LE(0, 0); // reserved
  ico.writeUInt16LE(1, 2); // type = 1 (ICO)
  ico.writeUInt16LE(1, 4); // count = 1

  // ICONDIRENTRY (16 bytes)
  ico.writeUInt8(width, 6);
  ico.writeUInt8(height, 7);
  ico.writeUInt8(0, 8); // color count
  ico.writeUInt8(0, 9); // reserved
  ico.writeUInt16LE(1, 10); // planes
  ico.writeUInt16LE(32, 12); // bit count
  ico.writeUInt32LE(imageSize, 14);
  ico.writeUInt32LE(22, 18); // offset to DIB

  // BITMAPINFOHEADER (40 bytes)
  let off = 22;
  ico.writeUInt32LE(dibHeaderSize, off);
  ico.writeInt32LE(width, off + 4);
  ico.writeInt32LE(height * 2, off + 8); // XOR + AND height
  ico.writeUInt16LE(1, off + 12); // planes
  ico.writeUInt16LE(32, off + 14); // bpp
  ico.writeUInt32LE(0, off + 16); // BI_RGB
  ico.writeUInt32LE(xorBytes + andBytes, off + 20);
  off += dibHeaderSize;

  // Pixel data (bottom-up BGRA)
  for (let y = height - 1; y >= 0; y -= 1) {
    for (let x = 0; x < width; x += 1) {
      const dx = x - 7.5;
      const dy = y - 7.5;
      const dist = Math.hypot(dx, dy);
      if (dist <= 6.8) {
        const isMeridian = Math.abs(dx) <= 0.8 || Math.abs(dy) <= 0.8;
        // Neutral teal/cyan globe disc with subtle equator & prime meridian
        ico[off] = isMeridian ? 0xf8 : 0xd4; // B
        ico[off + 1] = isMeridian ? 0xd8 : 0xb6; // G
        ico[off + 2] = isMeridian ? 0x38 : 0x06; // R
        ico[off + 3] = 0xff; // A
      } else {
        ico[off] = 0;
        ico[off + 1] = 0;
        ico[off + 2] = 0;
        ico[off + 3] = 0;
      }
      off += 4;
    }
  }
  return ico;
}

const FAVICON_ICO = buildGlobeFaviconIco();

/**
 * Maps exact served route paths to their strict four-tier CSP security profile.
 * Unmatched paths (including multi-slash variants like /globe/// or /map///) fall back to "default".
 */
export function classifyRouteSecurityTier(pathname: string): RouteSecurityTier {
  if (pathname === "/maplibre-gl-worker.js") {
    return "worker";
  }
  if (
    pathname === "/globe" ||
    pathname === "/globe/" ||
    pathname === "/globe/system" ||
    pathname === "/globe/system/" ||
    pathname === "/map" ||
    pathname === "/map/"
  ) {
    return "globe";
  }
  if (pathname === "/globe/embed" || pathname === "/globe/embed/") {
    return "embed";
  }
  return "default";
}

type ResponseHeaders = RouteHeaderMap & {
  readonly Allow?: string;
  readonly Connection?: string;
  readonly "Cache-Control"?: string;
  readonly "Access-Control-Allow-Origin"?: string;
  readonly "X-Pact-Feed-Mode"?: string;
};

function sendBody(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  statusCode: number,
  contentType: string,
  body: string | Buffer,
  headers: ResponseHeaders,
  onFinished?: () => void,
): void {
  if (res.writableEnded || res.headersSent || res.destroyed) {
    return;
  }
  if (onFinished) {
    res.once("finish", onFinished);
  }
  const byteLength = typeof body === "string" ? Buffer.byteLength(body, "utf8") : body.byteLength;
  res.writeHead(statusCode, {
    "Content-Type": contentType,
    "Content-Length": String(byteLength),
    ...headers,
  });
  if ((req.method ?? "GET").toUpperCase() === "HEAD") {
    res.end();
    return;
  }
  res.end(body);
}

function sendJson(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  statusCode: number,
  payload: unknown,
  headers: ResponseHeaders,
  onFinished?: () => void,
): void {
  sendBody(
    req,
    res,
    statusCode,
    "application/json; charset=utf-8",
    JSON.stringify(payload),
    headers,
    onFinished,
  );
}

function sendPactError(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  statusCode: number,
  code: string,
  description: string,
  headers: ResponseHeaders,
  onFinished?: () => void,
): void {
  sendJson(req, res, statusCode, { errors: [{ code, description }] }, headers, onFinished);
}

function requireGetOrHead(
  method: string,
  routeLabel: string,
  req: http.IncomingMessage,
  res: http.ServerResponse,
  headers: RouteHeaderMap,
): boolean {
  if (method !== "GET" && method !== "HEAD") {
    req.resume();
    sendPactError(req, res, 405, "http.method_not_allowed", `GET or HEAD is required for ${routeLabel}`, {
      ...headers,
      Allow: "GET, HEAD",
    });
    return false;
  }
  return true;
}

function hasDuplicateSearchParams(url: URL): boolean {
  for (const key of new Set(url.searchParams.keys())) {
    if (url.searchParams.getAll(key).length > 1) {
      return true;
    }
  }
  return false;
}

function parseStrictRfc3339UtcIso(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const match = STRICT_RFC3339_RE.exec(raw.trim());
  if (!match) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const fracMs = match[7] ? Number(match[7].slice(0, 3).padEnd(3, "0")) : 0;

  const check = new Date(0);
  check.setUTCFullYear(year, month - 1, day);
  check.setUTCHours(hour, minute, second, fracMs);
  if (
    !Number.isFinite(check.getTime()) ||
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }

  let utcMs = check.getTime();
  if (!match[8]) {
    const sign = match[9] === "-" ? -1 : 1;
    const tzHours = Number(match[10]);
    const tzMins = Number(match[11]);
    utcMs -= sign * (tzHours * 60 + tzMins) * 60_000;
  }
  const normalized = new Date(utcMs);
  const normYear = normalized.getUTCFullYear();
  if (!Number.isFinite(normalized.getTime()) || normYear < 0 || normYear > 9999) {
    return null;
  }
  return normalized.toISOString();
}

class BodyTooLargeError extends Error {}

function isJsonMediaType(contentType: string | undefined): boolean {
  if (!contentType) {
    return false;
  }
  const mediaType = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  return mediaType === "application/json";
}

function readBoundedJsonBody(req: http.IncomingMessage, maxBytes: number): Promise<unknown> {
  const rawLength = req.headers["content-length"];
  if (typeof rawLength === "string" && /^\d+$/.test(rawLength.trim())) {
    const declared = Number(rawLength.trim());
    if (Number.isFinite(declared) && declared > maxBytes) {
      return Promise.reject(new BodyTooLargeError(`Request body exceeded ${maxBytes} byte limit`));
    }
  }

  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const fail = (err: Error): void => {
      if (!settled) {
        settled = true;
        chunks.length = 0;
        reject(err);
      }
    };

    req.on("data", (chunk: Buffer | string) => {
      if (settled) {
        return;
      }
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      total += buf.byteLength;
      if (total > maxBytes) {
        fail(new BodyTooLargeError(`Request body exceeded ${maxBytes} byte limit`));
        return;
      }
      chunks.push(buf);
    });

    req.on("end", () => {
      if (settled) {
        return;
      }
      settled = true;
      const text = Buffer.concat(chunks).toString("utf8");
      chunks.length = 0;
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new SyntaxError("Malformed JSON request body"));
      }
    });

    req.on("error", (err) => fail(err));
    req.on("aborted", () => fail(new Error("Request aborted")));
  });
}

function sanitizeTelemetryEnvelope(
  feed: GlobeTelemetryFeedName,
  candidate: unknown,
): TelemetryEnvelope<unknown> {
  if (candidate === null || typeof candidate !== "object" || Array.isArray(candidate)) {
    return {
      mode: "degraded",
      source: `pact-globe:${feed}`,
      fetchedAt: new Date().toISOString(),
      staleReason: "upstream_invalid_payload",
      items: [],
    };
  }
  const obj = candidate as Partial<TelemetryEnvelope<unknown>>;
  const mode = obj.mode === "live" || obj.mode === "degraded" ? obj.mode : "reference";
  const defaultSource = mode === "reference" ? `pact-globe-reference:${feed}` : `pact-globe:${feed}`;
  const source =
    typeof obj.source === "string" && obj.source.trim().length > 0
      ? obj.source.trim().slice(0, 128)
      : defaultSource;
  const fetchedAt = parseStrictRfc3339UtcIso(obj.fetchedAt) ?? new Date().toISOString();
  const items = Array.isArray(obj.items) ? obj.items : [];
  let staleReason: string | null;
  if (mode === "degraded") {
    staleReason =
      typeof obj.staleReason === "string" && obj.staleReason.trim().length > 0
        ? obj.staleReason.trim().slice(0, 256)
        : "upstream_degraded";
  } else if (mode === "live") {
    staleReason = null;
  } else {
    staleReason =
      typeof obj.staleReason === "string" && obj.staleReason.trim().length > 0
        ? obj.staleReason.trim().slice(0, 256)
        : null;
  }
  if (feed === "solar") {
    const deepSkyTargets = Array.isArray(obj.deepSkyTargets)
      ? obj.deepSkyTargets
      : ROMAN_FIRST_LIGHT_TARGETS;
    return { mode, source, fetchedAt, staleReason, items, deepSkyTargets };
  }
  return { mode, source, fetchedAt, staleReason, items };
}

function defaultQldAttribution(feed: QldTelemetryFeedName): { readonly attribution: string; readonly license: string } {
  if (feed === "qld/transit") {
    return { attribution: QLD_ATTRIBUTION.transit, license: QLD_LICENSE.ccByQld };
  }
  if (feed === "qld/air-quality") {
    return { attribution: QLD_ATTRIBUTION.airQuality, license: QLD_LICENSE.ccByQld };
  }
  if (feed === "qld/emergencies") {
    return { attribution: QLD_ATTRIBUTION.emergencies, license: QLD_LICENSE.emergencies };
  }
  if (feed === "qld/planning") {
    return { attribution: QLD_ATTRIBUTION.planning, license: QLD_LICENSE.ccByQld };
  }
  return { attribution: QLD_ATTRIBUTION.summary, license: QLD_LICENSE.summary };
}

function defaultQldSummary(): QldOperationalSummary {
  return {
    qld1DemandMw: null,
    qld1PriceAudMwh: null,
    qniFlowMw: null,
    terranoraFlowMw: null,
    transitVehiclesLive: 0,
    transitByMode: { rail: 0, ferry: 0, tram: 0, bus: 0 },
    airStationsLive: 0,
    activeIncidents: 0,
    activeWarnings: 0,
    planningZonesCount: 0,
  };
}

function buildFallbackQldEnvelope(
  feed: QldTelemetryFeedName,
  mode: "degraded" | "reference",
  staleReason: string | null,
  bbox: QldBbox | null,
): QldFeedEnvelope<unknown> {
  const { attribution, license } = defaultQldAttribution(feed);
  const base: QldFeedEnvelope<unknown> = {
    mode,
    source: mode === "reference" ? `pact-globe-reference:${feed}` : `pact-globe:${feed}`,
    fetchedAt: new Date().toISOString(),
    staleReason,
    attribution,
    license,
    items: [],
  };
  if (feed === "qld") {
    return { ...base, summary: defaultQldSummary() };
  }
  if (feed === "qld/transit") {
    return {
      ...base,
      bbox,
      totalLiveVehicles: 0,
      byMode: { rail: 0, ferry: 0, tram: 0, bus: 0 },
    };
  }
  if (feed === "qld/emergencies") {
    return { ...base, incidentCount: 0, warningCount: 0 };
  }
  if (feed === "qld/planning") {
    return { ...base, bbox, sdaCount: 0, pdaCount: 0 };
  }
  return base;
}

function sanitizeTransitModeCounts(raw: unknown): QldTransitModeCounts {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { rail: 0, ferry: 0, tram: 0, bus: 0 };
  }
  const obj = raw as Record<string, unknown>;
  const safeCount = (v: unknown): number =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;
  return {
    rail: safeCount(obj["rail"]),
    ferry: safeCount(obj["ferry"]),
    tram: safeCount(obj["tram"]),
    bus: safeCount(obj["bus"]),
  };
}

function sanitizeQldEnvelope(
  feed: QldTelemetryFeedName,
  candidate: unknown,
  bbox: QldBbox | null,
): QldFeedEnvelope<unknown> {
  if (candidate === null || typeof candidate !== "object" || Array.isArray(candidate)) {
    return buildFallbackQldEnvelope(feed, "degraded", "upstream_invalid_payload", bbox);
  }
  const obj = candidate as Partial<QldFeedEnvelope<unknown>>;
  const mode = obj.mode === "live" || obj.mode === "degraded" ? obj.mode : "reference";
  const defaultSource = mode === "reference" ? `pact-globe-reference:${feed}` : `pact-globe:${feed}`;
  const source =
    typeof obj.source === "string" && obj.source.trim().length > 0
      ? obj.source.trim().slice(0, 128)
      : defaultSource;
  const fetchedAt = parseStrictRfc3339UtcIso(obj.fetchedAt) ?? new Date().toISOString();
  const items = Array.isArray(obj.items) ? obj.items : [];
  let staleReason: string | null;
  if (mode === "degraded") {
    staleReason =
      typeof obj.staleReason === "string" && obj.staleReason.trim().length > 0
        ? obj.staleReason.trim().slice(0, 256)
        : "upstream_degraded";
  } else if (mode === "live") {
    staleReason = null;
  } else {
    staleReason =
      typeof obj.staleReason === "string" && obj.staleReason.trim().length > 0
        ? obj.staleReason.trim().slice(0, 256)
        : null;
  }
  const defaults = defaultQldAttribution(feed);
  const attribution =
    typeof obj.attribution === "string" && obj.attribution.trim().length > 0
      ? obj.attribution.trim().slice(0, 256)
      : defaults.attribution;
  const license =
    typeof obj.license === "string" && obj.license.trim().length > 0
      ? obj.license.trim().slice(0, 256)
      : defaults.license;

  const base: QldFeedEnvelope<unknown> = {
    mode,
    source,
    fetchedAt,
    staleReason,
    attribution,
    license,
    items,
  };

  if (feed === "qld") {
    const rawSum = obj.summary;
    const summary: QldOperationalSummary =
      rawSum && typeof rawSum === "object" && !Array.isArray(rawSum)
        ? {
            qld1DemandMw: typeof rawSum.qld1DemandMw === "number" && Number.isFinite(rawSum.qld1DemandMw) ? rawSum.qld1DemandMw : null,
            qld1PriceAudMwh: typeof rawSum.qld1PriceAudMwh === "number" && Number.isFinite(rawSum.qld1PriceAudMwh) ? rawSum.qld1PriceAudMwh : null,
            qniFlowMw: typeof rawSum.qniFlowMw === "number" && Number.isFinite(rawSum.qniFlowMw) ? rawSum.qniFlowMw : null,
            terranoraFlowMw: typeof rawSum.terranoraFlowMw === "number" && Number.isFinite(rawSum.terranoraFlowMw) ? rawSum.terranoraFlowMw : null,
            transitVehiclesLive: typeof rawSum.transitVehiclesLive === "number" && Number.isFinite(rawSum.transitVehiclesLive) ? Math.max(0, Math.floor(rawSum.transitVehiclesLive)) : 0,
            transitByMode: sanitizeTransitModeCounts(rawSum.transitByMode),
            airStationsLive: typeof rawSum.airStationsLive === "number" && Number.isFinite(rawSum.airStationsLive) ? Math.max(0, Math.floor(rawSum.airStationsLive)) : 0,
            activeIncidents: typeof rawSum.activeIncidents === "number" && Number.isFinite(rawSum.activeIncidents) ? Math.max(0, Math.floor(rawSum.activeIncidents)) : 0,
            activeWarnings: typeof rawSum.activeWarnings === "number" && Number.isFinite(rawSum.activeWarnings) ? Math.max(0, Math.floor(rawSum.activeWarnings)) : 0,
            planningZonesCount: typeof rawSum.planningZonesCount === "number" && Number.isFinite(rawSum.planningZonesCount) ? Math.max(0, Math.floor(rawSum.planningZonesCount)) : 0,
          }
        : defaultQldSummary();
    return { ...base, summary };
  }

  if (feed === "qld/transit") {
    const totalLiveVehicles =
      typeof obj.totalLiveVehicles === "number" && Number.isFinite(obj.totalLiveVehicles) && obj.totalLiveVehicles >= 0
        ? Math.floor(obj.totalLiveVehicles)
        : items.length;
    return {
      ...base,
      bbox: obj.bbox ?? bbox,
      totalLiveVehicles,
      byMode: sanitizeTransitModeCounts(obj.byMode),
    };
  }

  if (feed === "qld/emergencies") {
    const incidentCount =
      typeof obj.incidentCount === "number" && Number.isFinite(obj.incidentCount) && obj.incidentCount >= 0
        ? Math.floor(obj.incidentCount)
        : 0;
    const warningCount =
      typeof obj.warningCount === "number" && Number.isFinite(obj.warningCount) && obj.warningCount >= 0
        ? Math.floor(obj.warningCount)
        : 0;
    return { ...base, incidentCount, warningCount };
  }

  if (feed === "qld/planning") {
    const sdaCount =
      typeof obj.sdaCount === "number" && Number.isFinite(obj.sdaCount) && obj.sdaCount >= 0
        ? Math.floor(obj.sdaCount)
        : 0;
    const pdaCount =
      typeof obj.pdaCount === "number" && Number.isFinite(obj.pdaCount) && obj.pdaCount >= 0
        ? Math.floor(obj.pdaCount)
        : 0;
    return { ...base, bbox: obj.bbox ?? bbox, sdaCount, pdaCount };
  }

  return base;
}

function minDistanceToPolylineKm(
  lat: number,
  lon: number,
  coords: readonly (readonly [number, number])[],
): number {
  let bestM = Number.POSITIVE_INFINITY;
  for (const [cLon, cLat] of coords) {
    const dM = haversineDistanceM(lat, lon, cLat, cLon);
    if (dM < bestM) bestM = dM;
  }
  return Math.round((bestM / 1000) * 10) / 10;
}

async function buildEarthContextForLocation(
  lat: number,
  lon: number,
  options: GlobeServerOptions,
  signal?: AbortSignal,
): Promise<ResolvedEarthContext> {
  const MAX_CORRIDOR_KM = 600;

  const curatedElectricity: CorridorReference[] = CURATED_AU_TRANSMISSION_LINES.map((line) => ({
    id: line.id,
    name: line.name,
    kind: "electricity" as const,
    distanceKm: minDistanceToPolylineKm(lat, lon, line.coordinates),
    detail: `${line.network} ${line.voltageKv} kV (${line.states.join("/")})`,
  }))
    .filter((c) => c.distanceKm <= MAX_CORRIDOR_KM)
    .sort((a, b) => a.distanceKm - b.distanceKm)
    .slice(0, 3);

  const curatedGas: CorridorReference[] = CURATED_AU_GAS_PIPELINES.map((pipe) => ({
    id: pipe.id,
    name: pipe.name,
    kind: "gas" as const,
    distanceKm: minDistanceToPolylineKm(lat, lon, pipe.coordinates),
    detail: `${pipe.code} ${pipe.diameterMm} mm (${pipe.states.join("/")})`,
  }))
    .filter((c) => c.distanceKm <= MAX_CORRIDOR_KM)
    .sort((a, b) => a.distanceKm - b.distanceKm)
    .slice(0, 3);

  const water: CorridorReference[] = CURATED_AU_AQUIFERS.map((aq) => ({
    id: aq.id,
    name: aq.name,
    kind: "water_aquifer" as const,
    distanceKm: Math.round((haversineDistanceM(lat, lon, aq.centroid[1], aq.centroid[0]) / 1000) * 10) / 10,
    detail: `${aq.basinName} (${aq.confinement}, ${aq.salinityClass})`,
  }))
    .filter((c) => c.distanceKm <= MAX_CORRIDOR_KM)
    .sort((a, b) => a.distanceKm - b.distanceKm)
    .slice(0, 3);

  const matchingBasins = CURATED_AU_GEOLOGY_BASINS.map((basin) => {
    const insideBbox =
      lon >= basin.bbox[0] && lon <= basin.bbox[2] && lat >= basin.bbox[1] && lat <= basin.bbox[3];
    const distKm = insideBbox
      ? 0
      : Math.round((haversineDistanceM(lat, lon, basin.centroid[1], basin.centroid[0]) / 1000) * 10) / 10;
    return { basin, distKm };
  })
    .filter((entry) => entry.distKm <= MAX_CORRIDOR_KM)
    .sort((a, b) => a.distKm - b.distKm);

  const environmental: CorridorReference[] = matchingBasins.slice(0, 3).map(({ basin, distKm }) => ({
    id: basin.id,
    name: basin.name,
    kind: "geology_basin" as const,
    distanceKm: distKm,
    detail: `${basin.age} — ${basin.lithology}`,
  }));

  const primaryBasin = matchingBasins[0]?.basin;

  const demProfileHandler = options.telemetryHandlers?.demProfile;
  const physicsClimateHandler = options.telemetryHandlers?.physicsClimate;
  const physicsCorridorsHandler = options.telemetryHandlers?.physicsCorridors;

  const [demSettled, climateSettled, corridorsSettled] = await Promise.allSettled([
    demProfileHandler && Math.abs(lat) <= MAX_DEM_MERCATOR_LAT - 0.01
      ? demProfileHandler(
          {
            points: [
              [lon, Math.max(-MAX_DEM_MERCATOR_LAT, lat - 0.0005)],
              [lon, Math.min(MAX_DEM_MERCATOR_LAT, lat + 0.0005)],
            ],
            samples: 3,
            zoom: 12,
          },
          signal,
        )
      : Promise.resolve(null),
    physicsClimateHandler ? physicsClimateHandler(lat, lon, signal) : Promise.resolve(null),
    physicsCorridorsHandler ? physicsCorridorsHandler(lat, lon, signal) : Promise.resolve(null),
  ]);

  let demElevationM: number | undefined;
  let demSlopeDeg: number | undefined;
  let demMode: "live" | "fallback" = "fallback";
  let demProvider: string | undefined;
  if (demSettled.status === "fulfilled" && demSettled.value && demSettled.value.samples.length >= 2) {
    const prof = demSettled.value;
    const mid = prof.samples[Math.floor(prof.samples.length / 2)]!;
    demElevationM = mid.elevationM;
    const distM = Math.max(1, prof.summary.totalDistanceM);
    demSlopeDeg = (Math.atan(prof.summary.reliefM / distM) * 180) / Math.PI;
    demMode = prof.mode;
    demProvider = prof.attribution;
  }

  const climate = climateSettled.status === "fulfilled" && climateSettled.value ? climateSettled.value : undefined;

  const liveCorridors =
    corridorsSettled.status === "fulfilled" && corridorsSettled.value ? corridorsSettled.value : null;
  const hasLiveCorridors =
    liveCorridors !== null && (liveCorridors.electricity.length > 0 || liveCorridors.gas.length > 0);
  const electricity =
    liveCorridors && liveCorridors.electricity.length > 0 ? liveCorridors.electricity : curatedElectricity;
  const gas = liveCorridors && liveCorridors.gas.length > 0 ? liveCorridors.gas : curatedGas;

  return {
    ...(demElevationM !== undefined ? { demElevationM } : {}),
    ...(demSlopeDeg !== undefined ? { demSlopeDeg } : {}),
    demMode,
    ...(demProvider !== undefined ? { demProvider } : {}),
    ...(climate !== undefined ? { climate } : {}),
    ...(primaryBasin ? { geologyLithology: primaryBasin.lithology, geologyBasinName: primaryBasin.name } : {}),
    corridorsMode: hasLiveCorridors ? "live" : "prior-fallback",
    ...(hasLiveCorridors && liveCorridors ? { corridorsProvider: liveCorridors.provider } : {}),
    corridors: {
      electricity,
      gas,
      water,
      environmental,
    },
  };
}

async function handleRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  options: GlobeServerOptions,
  assetCache: Map<string, Buffer>,
  receiptSigner: PhysicsReceiptSigner,
): Promise<void> {
  const defaultHeaders = buildRouteSecurityHeaders("default", options.securityConfig);
  const rawTarget = req.url ?? "/";
  if (
    !rawTarget.startsWith("/") ||
    rawTarget.startsWith("//") ||
    rawTarget.includes("\\") ||
    CONTROL_CHARS_RE.test(rawTarget)
  ) {
    req.resume();
    sendPactError(req, res, 400, "request.malformed_target", "Malformed request target", defaultHeaders);
    return;
  }

  let url: URL;
  try {
    url = new URL(rawTarget, "http://127.0.0.1");
  } catch {
    req.resume();
    sendPactError(req, res, 400, "request.malformed_target", "Malformed request target", defaultHeaders);
    return;
  }
  if (url.origin !== "http://127.0.0.1") {
    req.resume();
    sendPactError(req, res, 400, "request.malformed_target", "Malformed request target", defaultHeaders);
    return;
  }

  const tier = classifyRouteSecurityTier(url.pathname);
  const secHeaders = buildRouteSecurityHeaders(tier, options.securityConfig);
  const method = (req.method ?? "GET").toUpperCase();

  if (url.pathname === "/") {
    if (!requireGetOrHead(method, "/", req, res, secHeaders)) {
      return;
    }
    sendBody(req, res, 200, "text/html; charset=utf-8", LANDING_HTML, {
      ...secHeaders,
      "Cache-Control": "no-store",
    });
    return;
  }

  if (url.pathname === "/healthz") {
    if (!requireGetOrHead(method, "/healthz", req, res, secHeaders)) {
      return;
    }
    sendJson(
      req,
      res,
      200,
      {
        status: "ok",
        stage: 5,
        surface: "PACT Globe (4D)",
        requirements: { total: 40, done: 40 },
      },
      { ...secHeaders, "Cache-Control": "no-store" },
    );
    return;
  }

  if (url.pathname === "/favicon.ico") {
    if (!requireGetOrHead(method, "/favicon.ico", req, res, secHeaders)) {
      return;
    }
    sendBody(req, res, 200, "image/x-icon", FAVICON_ICO, {
      ...secHeaders,
      "Cache-Control": "public, max-age=86400",
    });
    return;
  }

  if (
    url.pathname === "/globe" ||
    url.pathname === "/globe/" ||
    url.pathname === "/globe/system" ||
    url.pathname === "/globe/system/" ||
    url.pathname === "/map" ||
    url.pathname === "/map/"
  ) {
    const isMapRoute = url.pathname === "/map" || url.pathname === "/map/";
    const isSystemRoute = url.pathname === "/globe/system" || url.pathname === "/globe/system/";
    const routeLabel = isMapRoute ? "/map" : isSystemRoute ? "/globe/system" : "/globe";
    if (!requireGetOrHead(method, routeLabel, req, res, secHeaders)) {
      return;
    }
    sendBody(
      req,
      res,
      200,
      "text/html; charset=utf-8",
      isMapRoute ? GLOBE_MAP_PAGE_HTML : GLOBE_SYSTEM_PAGE_HTML,
      {
        ...secHeaders,
        "Cache-Control": "no-store",
      },
    );
    return;
  }

  if (url.pathname === "/globe/embed" || url.pathname === "/globe/embed/") {
    if (!requireGetOrHead(method, "/globe/embed", req, res, secHeaders)) {
      return;
    }
    sendBody(req, res, 200, "text/html; charset=utf-8", renderEmbedPageHtml(secHeaders), {
      ...secHeaders,
      "Cache-Control": "no-store",
    });
    return;
  }

  const staticAsset = STATIC_ASSET_ALLOWLIST.get(url.pathname);
  if (staticAsset) {
    if (!requireGetOrHead(method, url.pathname, req, res, secHeaders)) {
      return;
    }
    const payload = loadStaticClientAsset(staticAsset, assetCache);
    if (payload) {
      sendBody(req, res, 200, staticAsset.contentType, payload, {
        ...secHeaders,
        "Cache-Control": staticAsset.cacheControl,
        ...(staticAsset.publicReadOnlyCors ? PUBLIC_READONLY_CORS_HEADERS : {}),
      });
      return;
    }
    if (url.pathname === "/maplibre-gl-worker.js") {
      sendBody(req, res, 200, staticAsset.contentType, WORKER_FALLBACK_JS, {
        ...secHeaders,
        "Cache-Control": "no-store",
      });
      return;
    }
    sendPactError(req, res, 404, "asset.not_built", "Client asset bundle not built", defaultHeaders);
    return;
  }

  if (url.pathname === "/api/globe/catalog") {
    if (!requireGetOrHead(method, "/api/globe/catalog", req, res, secHeaders)) {
      return;
    }
    if (hasDuplicateSearchParams(url)) {
      sendPactError(req, res, 400, "catalog.invalid_query", "Duplicate query parameters are not permitted", {
        ...secHeaders,
        ...PUBLIC_READONLY_CORS_HEADERS,
      });
      return;
    }
    sendJson(req, res, 200, buildGlobeCatalog(), {
      ...secHeaders,
      ...PUBLIC_READONLY_CORS_HEADERS,
      "Cache-Control": "public, max-age=300",
    });
    return;
  }

  if (url.pathname === "/api/globe/proofs") {
    if (!requireGetOrHead(method, "/api/globe/proofs", req, res, secHeaders)) {
      return;
    }
    const proofHeaders: ResponseHeaders = {
      ...secHeaders,
      ...PUBLIC_READONLY_CORS_HEADERS,
    };
    if (hasDuplicateSearchParams(url)) {
      sendPactError(req, res, 400, "proofs.invalid_query", "Duplicate query parameters are not permitted", proofHeaders);
      return;
    }
    const rawSuite = url.searchParams.get("suite");
    const rawDomain = url.searchParams.get("domain");

    if (rawSuite !== null) {
      const suiteNorm = rawSuite.trim();
      if (suiteNorm === "PactPhysics") {
        let physicsDomain: PactPhysicsDomain | undefined;
        if (rawDomain !== null) {
          const domNorm = rawDomain.trim().toLowerCase();
          if (!PACT_PHYSICS_DOMAIN_SET.has(domNorm)) {
            sendPactError(
              req,
              res,
              400,
              "proofs.invalid_domain",
              `domain for PactPhysics must be one of: ${PACT_PHYSICS_DOMAINS.join(", ")}`,
              proofHeaders,
            );
            return;
          }
          physicsDomain = domNorm as PactPhysicsDomain;
        }
        sendJson(
          req,
          res,
          200,
          {
            ...buildPactPhysicsSuiteManifest(physicsDomain),
            oleanManifestDigest: receiptSigner.manifestBinding.oleanManifestDigest,
            sourceBundleDigest: receiptSigner.manifestBinding.sourceBundleDigest,
          },
          {
            ...proofHeaders,
            "Cache-Control": "public, max-age=300",
          },
        );
        return;
      }
      if (suiteNorm !== "PactSolarPhysics") {
        sendPactError(
          req,
          res,
          400,
          "proofs.invalid_suite",
          "suite must be one of: PactSolarPhysics, PactPhysics",
          proofHeaders,
        );
        return;
      }
    }

    let domain: LeanProofDomain | undefined;
    if (rawDomain !== null) {
      const normalized = rawDomain.trim().toLowerCase();
      if (!LEAN_PROOF_DOMAIN_SET.has(normalized)) {
        sendPactError(
          req,
          res,
          400,
          "proofs.invalid_domain",
          "domain must be one of: foundation, orbital, frames, causality",
          proofHeaders,
        );
        return;
      }
      domain = normalized as LeanProofDomain;
    }
    sendJson(
      req,
      res,
      200,
      {
        ...buildLeanProofSuiteManifest(domain),
        oleanManifestDigest: receiptSigner.manifestBinding.oleanManifestDigest,
        sourceBundleDigest: receiptSigner.manifestBinding.sourceBundleDigest,
      },
      {
        ...proofHeaders,
        "Cache-Control": "public, max-age=300",
      },
    );
    return;
  }

  if (url.pathname === "/api/globe/physics/jwks") {
    if (!requireGetOrHead(method, "/api/globe/physics/jwks", req, res, secHeaders)) {
      return;
    }
    const jwksHeaders: ResponseHeaders = {
      ...secHeaders,
      ...PUBLIC_READONLY_CORS_HEADERS,
    };
    if (hasDuplicateSearchParams(url)) {
      sendPactError(req, res, 400, "physics_jwks.invalid_query", "Duplicate query parameters are not permitted", jwksHeaders);
      return;
    }
    sendJson(req, res, 200, receiptSigner.getJwks(), {
      ...jwksHeaders,
      "Cache-Control": "public, max-age=300",
    });
    return;
  }

  if (url.pathname === "/api/globe/physics/resolve") {
    if (method !== "GET" && method !== "HEAD" && method !== "POST") {
      req.resume();
      sendPactError(
        req,
        res,
        405,
        "http.method_not_allowed",
        "GET, HEAD, or POST is required for /api/globe/physics/resolve",
        { ...secHeaders, Allow: "GET, HEAD, POST" },
      );
      return;
    }
    const physHeaders: ResponseHeaders =
      method === "POST" ? { ...secHeaders } : { ...secHeaders, ...PUBLIC_READONLY_CORS_HEADERS };

    let resolveReq;
    if (method === "POST") {
      if (!isJsonMediaType(req.headers["content-type"])) {
        req.resume();
        sendPactError(
          req,
          res,
          415,
          "http.unsupported_media_type",
          "Content-Type must be application/json",
          { ...secHeaders, Connection: "close" },
        );
        return;
      }
      let body: unknown;
      try {
        body = await readBoundedJsonBody(req, MAX_VERIFY_BODY_BYTES);
      } catch (err) {
        if (err instanceof BodyTooLargeError) {
          req.resume();
          sendPactError(
            req,
            res,
            413,
            "request.body_too_large",
            err.message,
            { ...secHeaders, Connection: "close" },
            () => {
              req.socket?.end();
            },
          );
          return;
        }
        sendPactError(req, res, 400, "request.invalid_json", "Request body must be valid JSON", physHeaders);
        return;
      }
      try {
        resolveReq = parsePhysicsResolveBody(body);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Invalid physics resolve body";
        sendPactError(req, res, 400, "physics_resolve.invalid_request", msg, physHeaders);
        return;
      }
    } else {
      if (hasDuplicateSearchParams(url)) {
        sendPactError(
          req,
          res,
          400,
          "physics_resolve.invalid_query",
          "Duplicate query parameters are not permitted",
          physHeaders,
        );
        return;
      }
      try {
        resolveReq = parsePhysicsResolveQuery(url);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Invalid physics resolve query parameters";
        sendPactError(req, res, 400, "physics_resolve.invalid_query", msg, physHeaders);
        return;
      }
    }

    const reqAbort = new AbortController();
    const onClose = (): void => {
      if (!res.writableFinished) {
        reqAbort.abort(new Error("client disconnected"));
      }
    };
    res.once("close", onClose);
    try {
      const earthCtx = await buildEarthContextForLocation(resolveReq.lat, resolveReq.lon, options, reqAbort.signal);
      const payload = resolveBoundaryConditions(resolveReq, earthCtx);
      sendJson(req, res, 200, payload, {
        ...physHeaders,
        "Cache-Control": method === "POST" ? "no-store" : "public, max-age=300",
      });
    } finally {
      res.off("close", onClose);
    }
    return;
  }

  if (url.pathname === "/api/globe/physics/seam-proof") {
    if (method !== "POST") {
      req.resume();
      sendPactError(
        req,
        res,
        405,
        "http.method_not_allowed",
        "POST is required for /api/globe/physics/seam-proof",
        { ...secHeaders, Allow: "POST" },
      );
      return;
    }
    if (!isJsonMediaType(req.headers["content-type"])) {
      req.resume();
      sendPactError(
        req,
        res,
        415,
        "http.unsupported_media_type",
        "Content-Type must be application/json",
        { ...secHeaders, Connection: "close" },
      );
      return;
    }
    let body: unknown;
    try {
      body = await readBoundedJsonBody(req, MAX_VERIFY_BODY_BYTES);
    } catch (err) {
      if (err instanceof BodyTooLargeError) {
        req.resume();
        sendPactError(
          req,
          res,
          413,
          "request.body_too_large",
          err.message,
          { ...secHeaders, Connection: "close" },
          () => {
            req.socket?.end();
          },
        );
        return;
      }
      sendPactError(req, res, 400, "request.invalid_json", "Request body must be valid JSON", secHeaders);
      return;
    }
    let parsed;
    try {
      parsed = parseSeamProofRequest(body);
    } catch (err) {
      if (err instanceof SeamProofValidationError) {
        sendPactError(req, res, 400, err.code, err.message, secHeaders);
        return;
      }
      sendPactError(req, res, 400, "seam_proof.invalid_request", "Invalid seam proof request", secHeaders);
      return;
    }
    const reqAbort = new AbortController();
    const onClose = (): void => {
      if (!res.writableFinished) {
        reqAbort.abort(new Error("client disconnected"));
      }
    };
    res.once("close", onClose);
    try {
      const earthCtx = parsed.location
        ? await buildEarthContextForLocation(parsed.location.lat, parsed.location.lon, options, reqAbort.signal)
        : undefined;
      const receipt = evaluateSeamBoundaryProof(parsed, earthCtx);
      const proofReceipt = receiptSigner.signReceipt({
        theoremIds: receipt.checks.map((c) => c.theoremId),
        inputPayload: parsed,
        outputPayload: receipt,
        verdict: receipt.verdict,
        issuedAt: receipt.evaluated_at,
      });
      sendJson(req, res, 200, { ...receipt, proofReceipt }, { ...secHeaders, "Cache-Control": "no-store" });
    } finally {
      res.off("close", onClose);
    }
    return;
  }

  if (url.pathname === "/api/globe/physics/standards") {
    if (!requireGetOrHead(method, "/api/globe/physics/standards", req, res, secHeaders)) {
      return;
    }
    const stdHeaders: ResponseHeaders = {
      ...secHeaders,
      ...PUBLIC_READONLY_CORS_HEADERS,
    };
    if (hasDuplicateSearchParams(url)) {
      sendPactError(req, res, 400, "physics_standards.invalid_query", "Duplicate query parameters are not permitted", stdHeaders);
      return;
    }
    for (const key of url.searchParams.keys()) {
      if (key !== "jurisdiction" && key !== "code") {
        sendPactError(
          req,
          res,
          400,
          "physics_standards.invalid_query",
          `Unsupported query parameter '${key}'`,
          stdHeaders,
        );
        return;
      }
    }
    const jurisdiction = url.searchParams.get("jurisdiction") ?? undefined;
    const code = url.searchParams.get("code") ?? undefined;
    try {
      const payload = queryStandardsPhysicsOverlay({
        ...(jurisdiction !== undefined ? { jurisdiction } : {}),
        ...(code !== undefined ? { code } : {}),
      });
      sendJson(req, res, 200, payload, { ...stdHeaders, "Cache-Control": "public, max-age=3600" });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Invalid standards query parameters";
      sendPactError(req, res, 400, "physics_standards.invalid_query", msg, stdHeaders);
    }
    return;
  }

  if (url.pathname === "/api/globe/physics/verify") {
    if (method !== "POST") {
      req.resume();
      sendPactError(
        req,
        res,
        405,
        "http.method_not_allowed",
        "POST is required for /api/globe/physics/verify",
        { ...secHeaders, Allow: "POST" },
      );
      return;
    }
    if (!isJsonMediaType(req.headers["content-type"])) {
      req.resume();
      sendPactError(
        req,
        res,
        415,
        "http.unsupported_media_type",
        "Content-Type must be application/json",
        { ...secHeaders, Connection: "close" },
      );
      return;
    }
    let body: unknown;
    try {
      body = await readBoundedJsonBody(req, MAX_VERIFY_BODY_BYTES);
    } catch (err) {
      if (err instanceof BodyTooLargeError) {
        req.resume();
        sendPactError(
          req,
          res,
          413,
          "request.body_too_large",
          err.message,
          { ...secHeaders, Connection: "close" },
          () => {
            req.socket?.end();
          },
        );
        return;
      }
      sendPactError(req, res, 400, "request.invalid_json", "Request body must be valid JSON", secHeaders);
      return;
    }
    let parsed;
    try {
      parsed = parseCounterfactualVerifyRequest(body);
    } catch (err) {
      if (err instanceof CounterfactualValidationError) {
        sendPactError(req, res, 400, err.code, err.message, secHeaders);
        return;
      }
      sendPactError(req, res, 400, "physics_verify.invalid_body", "Invalid counterfactual verification body", secHeaders);
      return;
    }
    const reqAbort = new AbortController();
    const onClose = (): void => {
      if (!res.writableFinished) {
        reqAbort.abort(new Error("client disconnected"));
      }
    };
    res.once("close", onClose);
    try {
      const earthCtx = parsed.location
        ? await buildEarthContextForLocation(parsed.location.lat, parsed.location.lon, options, reqAbort.signal)
        : undefined;
      const result = evaluatePhysicsCounterfactual(parsed, earthCtx);
      const proofReceipt = receiptSigner.signReceipt({
        theoremIds: result.checks.map((c) => c.theoremId),
        inputPayload: parsed,
        outputPayload: result,
        verdict: result.verdict,
        issuedAt: result.evaluatedAt,
      });
      sendJson(req, res, 200, { ...result, proofReceipt }, { ...secHeaders, "Cache-Control": "no-store" });
    } finally {
      res.off("close", onClose);
    }
    return;
  }

  if (url.pathname === "/api/globe/physics/ledger") {
    if (method !== "GET" && method !== "HEAD" && method !== "POST") {
      req.resume();
      sendPactError(
        req,
        res,
        405,
        "http.method_not_allowed",
        "GET, HEAD, or POST is required for /api/globe/physics/ledger",
        { ...secHeaders, Allow: "GET, HEAD, POST" },
      );
      return;
    }
    if (method === "GET" || method === "HEAD") {
      const ledgerHeaders: ResponseHeaders = {
        ...secHeaders,
        ...PUBLIC_READONLY_CORS_HEADERS,
      };
      if (hasDuplicateSearchParams(url)) {
        sendPactError(req, res, 400, "ledger.invalid_query", "Duplicate query parameters are not permitted", ledgerHeaders);
        return;
      }
      sendJson(req, res, 200, buildReferenceConservationLedger(), {
        ...ledgerHeaders,
        "Cache-Control": "public, max-age=300",
      });
      return;
    }

    if (!isJsonMediaType(req.headers["content-type"])) {
      req.resume();
      sendPactError(
        req,
        res,
        415,
        "http.unsupported_media_type",
        "Content-Type must be application/json",
        { ...secHeaders, Connection: "close" },
      );
      return;
    }
    let body: unknown;
    try {
      body = await readBoundedJsonBody(req, MAX_JSON_BODY_BYTES);
    } catch (err) {
      if (err instanceof BodyTooLargeError) {
        req.resume();
        sendPactError(
          req,
          res,
          413,
          "request.body_too_large",
          err.message,
          { ...secHeaders, Connection: "close" },
          () => {
            req.socket?.end();
          },
        );
        return;
      }
      sendPactError(req, res, 400, "request.invalid_json", "Request body must be valid JSON", secHeaders);
      return;
    }
    try {
      const parsed = parseConservationLedgerRequest(body);
      const result = evaluateConservationLedger(parsed, "evaluated");
      sendJson(req, res, 200, result, { ...secHeaders, "Cache-Control": "no-store" });
    } catch (err) {
      if (err instanceof ConservationLedgerValidationError) {
        sendPactError(req, res, 400, err.code, err.message, secHeaders);
        return;
      }
      sendPactError(req, res, 400, "ledger.invalid_request", "Invalid conservation ledger request", secHeaders);
    }
    return;
  }

  if (url.pathname === "/api/globe/graph") {
    if (!requireGetOrHead(method, "/api/globe/graph", req, res, secHeaders)) {
      return;
    }
    if (hasDuplicateSearchParams(url)) {
      sendPactError(req, res, 400, "graph.invalid_query", "Duplicate query parameters are not permitted", {
        ...secHeaders,
        ...PUBLIC_READONLY_CORS_HEADERS,
      });
      return;
    }
    const rawJurisdiction = url.searchParams.get("jurisdiction");
    let jurisdiction: string | undefined;
    if (rawJurisdiction !== null) {
      if (!STRICT_JURISDICTION_RE.test(rawJurisdiction)) {
        sendPactError(req, res, 400, "graph.invalid_query", "Invalid jurisdiction filter", {
          ...secHeaders,
          ...PUBLIC_READONLY_CORS_HEADERS,
        });
        return;
      }
      jurisdiction = rawJurisdiction.toUpperCase();
    }

    const rawAsOf = url.searchParams.get("asOf");
    let maxEffectiveTimestampMs = Number.POSITIVE_INFINITY;
    if (rawAsOf !== null) {
      try {
        maxEffectiveTimestampMs = parseEffectiveTimestampMs(rawAsOf);
      } catch {
        sendPactError(req, res, 400, "graph.invalid_query", "Invalid ISO-8601 asOf parameter", {
          ...secHeaders,
          ...PUBLIC_READONLY_CORS_HEADERS,
        });
        return;
      }
    }

    const snapshot = filterEpistemicSnapshot(PROJECTED_REFERENCE_GRAPH, REFERENCE_EPISTEMIC_EDGES, {
      ...(jurisdiction !== undefined ? { jurisdiction } : {}),
      maxEffectiveTimestampMs,
    });
    const visibleIds = new Set<string>([
      ...snapshot.groundNodes.map((n) => n.id),
      ...snapshot.universalAxioms.map((n) => n.id),
    ]);
    const edges = buildVisibleGraphEdges(visibleIds);
    const metadata: Record<string, (typeof REFERENCE_EPISTEMIC_METADATA)[string]> = {};
    for (const id of visibleIds) {
      if (Object.hasOwn(REFERENCE_EPISTEMIC_METADATA, id)) {
        const meta = REFERENCE_EPISTEMIC_METADATA[id];
        if (meta) {
          metadata[id] = meta;
        }
      }
    }
    sendJson(
      req,
      res,
      200,
      {
        mode: "reference",
        fetchedAt: new Date().toISOString(),
        terminology: getNeutralStackTerminology(),
        snapshot,
        edges,
        metadata,
      },
      { ...secHeaders, ...PUBLIC_READONLY_CORS_HEADERS, "Cache-Control": "no-store" },
    );
    return;
  }

  if (url.pathname === "/api/globe/dem/profile") {
    if (method !== "GET" && method !== "HEAD" && method !== "POST") {
      req.resume();
      sendPactError(
        req,
        res,
        405,
        "http.method_not_allowed",
        "GET, HEAD, or POST is required for /api/globe/dem/profile",
        { ...secHeaders, Allow: "GET, HEAD, POST" },
      );
      return;
    }
    const profileHeaders: ResponseHeaders =
      method === "POST" ? { ...secHeaders } : { ...secHeaders, ...PUBLIC_READONLY_CORS_HEADERS };

    let profileReq: DemProfileRequest;
    if (method === "POST") {
      if (!isJsonMediaType(req.headers["content-type"])) {
        req.resume();
        sendPactError(
          req,
          res,
          415,
          "http.unsupported_media_type",
          "Content-Type must be application/json",
          { ...secHeaders, Connection: "close" },
        );
        return;
      }
      let body: unknown;
      try {
        body = await readBoundedJsonBody(req, MAX_JSON_BODY_BYTES);
      } catch (err) {
        if (err instanceof BodyTooLargeError) {
          req.resume();
          sendPactError(
            req,
            res,
            413,
            "request.body_too_large",
            err.message,
            { ...secHeaders, Connection: "close" },
            () => {
              req.socket?.end();
            },
          );
          return;
        }
        sendPactError(req, res, 400, "request.invalid_json", "Request body must be valid JSON", profileHeaders);
        return;
      }
      try {
        profileReq = parseDemProfileBody(body);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Invalid DEM profile request body";
        sendPactError(req, res, 400, "dem.invalid_profile_body", msg, profileHeaders);
        return;
      }
    } else {
      if (hasDuplicateSearchParams(url)) {
        sendPactError(
          req,
          res,
          400,
          "dem.invalid_query",
          "Duplicate query parameters are not permitted",
          profileHeaders,
        );
        return;
      }
      try {
        profileReq = parseDemProfileQuery(url);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Invalid DEM profile query parameters";
        sendPactError(req, res, 400, "dem.invalid_profile_query", msg, profileHeaders);
        return;
      }
    }

    const reqAbort = new AbortController();
    const onClose = (): void => {
      if (!res.writableFinished) {
        reqAbort.abort(new Error("client disconnected"));
      }
    };
    res.once("close", onClose);
    if (res.destroyed && !res.writableFinished) {
      reqAbort.abort(new Error("client disconnected"));
    }
    try {
      const profileHandler = options.telemetryHandlers?.demProfile;
      const payload = profileHandler
        ? await profileHandler(profileReq, reqAbort.signal)
        : await buildDemProfile(profileReq, async () => ({
            bytes: SEA_LEVEL_TERRARIUM_256_PNG,
            mode: "fallback",
          }));
      sendJson(req, res, 200, payload, {
        ...profileHeaders,
        "Cache-Control": method === "POST" ? "no-store" : "public, max-age=3600",
      });
    } catch (err) {
      if (err instanceof RangeError) {
        sendPactError(req, res, 400, "dem.invalid_profile_query", err.message, profileHeaders);
      } else {
        const fallbackPayload = await buildDemProfile(profileReq, async () => ({
          bytes: SEA_LEVEL_TERRARIUM_256_PNG,
          mode: "fallback",
        }));
        sendJson(req, res, 200, fallbackPayload, {
          ...profileHeaders,
          "Cache-Control": "no-store",
        });
      }
    } finally {
      res.off("close", onClose);
    }
    return;
  }

  if (url.pathname.startsWith("/api/globe/dem/")) {
    if (!requireGetOrHead(method, "/api/globe/dem/{z}/{x}/{y}.png", req, res, secHeaders)) {
      return;
    }
    const demHeaders: ResponseHeaders = {
      ...secHeaders,
      ...PUBLIC_READONLY_CORS_HEADERS,
    };
    if (hasDuplicateSearchParams(url)) {
      sendPactError(
        req,
        res,
        400,
        "dem.invalid_query",
        "Duplicate query parameters are not permitted",
        demHeaders,
      );
      return;
    }
    const tail = url.pathname.slice("/api/globe/dem/".length);
    const parts = tail.split("/");
    if (parts.length !== 3 || !parts[2]!.endsWith(".png")) {
      sendPactError(
        req,
        res,
        400,
        "dem.invalid_tile",
        "DEM tile path must match /api/globe/dem/{z}/{x}/{y}.png",
        demHeaders,
      );
      return;
    }
    let coord: { readonly z: number; readonly x: number; readonly y: number };
    try {
      coord = validateDemTileCoords(parts[0]!, parts[1]!, parts[2]!.slice(0, -4));
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Invalid DEM tile coordinates";
      sendPactError(req, res, 400, "dem.invalid_tile", msg, demHeaders);
      return;
    }

    const demHandler = options.telemetryHandlers?.demTile;
    let result: DemTileResult = { bytes: SEA_LEVEL_TERRARIUM_256_PNG, mode: "fallback" };
    if (demHandler) {
      const reqAbort = new AbortController();
      const onClose = (): void => {
        if (!res.writableFinished) {
          reqAbort.abort(new Error("client disconnected"));
        }
      };
      res.once("close", onClose);
      if (res.destroyed && !res.writableFinished) {
        reqAbort.abort(new Error("client disconnected"));
      }
      try {
        const fetched = await demHandler(coord.z, coord.x, coord.y, reqAbort.signal);
        if (fetched && fetched.bytes.byteLength > 0) {
          result = fetched;
        }
      } catch {
        result = { bytes: SEA_LEVEL_TERRARIUM_256_PNG, mode: "fallback" };
      } finally {
        res.off("close", onClose);
      }
    }

    sendBody(req, res, 200, "image/png", Buffer.from(result.bytes), {
      ...demHeaders,
      "Cache-Control": "public, max-age=86400",
      "X-Pact-Feed-Mode": result.mode,
    });
    return;
  }

  if (url.pathname === "/api/globe/imagery/metadata") {
    if (!requireGetOrHead(method, "/api/globe/imagery/metadata", req, res, secHeaders)) {
      return;
    }
    const metaHeaders: ResponseHeaders = {
      ...secHeaders,
      ...PUBLIC_READONLY_CORS_HEADERS,
    };
    if (hasDuplicateSearchParams(url)) {
      sendPactError(
        req,
        res,
        400,
        "imagery.invalid_query",
        "Duplicate query parameters are not permitted",
        metaHeaders,
      );
      return;
    }
    let coords: ImageryMetadataCoords;
    try {
      coords = parseImageryMetadataQuery(url);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Invalid lat/lon coordinates";
      sendPactError(req, res, 400, "imagery.invalid_coords", msg, metaHeaders);
      return;
    }

    const metaHandler = options.telemetryHandlers?.imageryMetadata;
    let payload: ImageryMetadataResponse;
    if (metaHandler) {
      const reqAbort = new AbortController();
      const onClose = (): void => {
        if (!res.writableFinished) {
          reqAbort.abort(new Error("client disconnected"));
        }
      };
      res.once("close", onClose);
      try {
        payload = await metaHandler(coords, reqAbort.signal);
      } catch {
        payload = buildFallbackImageryMetadata(coords.lat, coords.lon);
      } finally {
        res.off("close", onClose);
      }
    } else {
      payload = buildFallbackImageryMetadata(coords.lat, coords.lon);
    }
    sendJson(req, res, 200, payload, {
      ...metaHeaders,
      "Cache-Control": "public, max-age=3600",
    });
    return;
  }

  if (url.pathname === "/api/globe/au/geology") {
    if (!requireGetOrHead(method, "/api/globe/au/geology", req, res, secHeaders)) {
      return;
    }
    const geolHeaders: ResponseHeaders = {
      ...secHeaders,
      ...PUBLIC_READONLY_CORS_HEADERS,
    };
    if (hasDuplicateSearchParams(url)) {
      sendPactError(
        req,
        res,
        400,
        "au_geology.invalid_query",
        "Duplicate query parameters are not permitted",
        geolHeaders,
      );
      return;
    }
    let query: AuGeologyQuery;
    try {
      query = parseAuGeologyQuery(url);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Invalid geology query parameters";
      sendPactError(req, res, 400, "au_geology.invalid_query", msg, geolHeaders);
      return;
    }

    const geolHandler = options.telemetryHandlers?.auGeology;
    let payload: AuGeologyResponse;
    if (geolHandler) {
      const reqAbort = new AbortController();
      const onClose = (): void => {
        if (!res.writableFinished) {
          reqAbort.abort(new Error("client disconnected"));
        }
      };
      res.once("close", onClose);
      try {
        payload = await geolHandler(query, reqAbort.signal);
      } catch {
        payload = buildAuGeologyResponse(CURATED_AU_GEOLOGY_BASINS, query, "fallback");
      } finally {
        res.off("close", onClose);
      }
    } else {
      payload = buildAuGeologyResponse(CURATED_AU_GEOLOGY_BASINS, query, "fallback");
    }
    sendJson(req, res, 200, payload, {
      ...geolHeaders,
      "Cache-Control": "public, max-age=3600",
    });
    return;
  }

  if (url.pathname === "/api/globe/au/aquifers") {
    if (!requireGetOrHead(method, "/api/globe/au/aquifers", req, res, secHeaders)) {
      return;
    }
    const aqHeaders: ResponseHeaders = {
      ...secHeaders,
      ...PUBLIC_READONLY_CORS_HEADERS,
    };
    if (hasDuplicateSearchParams(url)) {
      sendPactError(
        req,
        res,
        400,
        "au_aquifers.invalid_query",
        "Duplicate query parameters are not permitted",
        aqHeaders,
      );
      return;
    }
    let query: AuAquifersQuery;
    try {
      query = parseAuAquifersQuery(url);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Invalid aquifers query parameters";
      sendPactError(req, res, 400, "au_aquifers.invalid_query", msg, aqHeaders);
      return;
    }

    const aqHandler = options.telemetryHandlers?.auAquifers;
    let payload: AuAquifersResponse;
    if (aqHandler) {
      const reqAbort = new AbortController();
      const onClose = (): void => {
        if (!res.writableFinished) {
          reqAbort.abort(new Error("client disconnected"));
        }
      };
      res.once("close", onClose);
      try {
        payload = await aqHandler(query, reqAbort.signal);
      } catch {
        payload = buildAuAquifersResponse(CURATED_AU_AQUIFERS, query, "fallback");
      } finally {
        res.off("close", onClose);
      }
    } else {
      payload = buildAuAquifersResponse(CURATED_AU_AQUIFERS, query, "fallback");
    }
    sendJson(req, res, 200, payload, {
      ...aqHeaders,
      "Cache-Control": "public, max-age=3600",
    });
    return;
  }

  if (url.pathname === "/api/globe/au/energy") {
    if (!requireGetOrHead(method, "/api/globe/au/energy", req, res, secHeaders)) {
      return;
    }
    const energyHeaders: ResponseHeaders = {
      ...secHeaders,
      ...PUBLIC_READONLY_CORS_HEADERS,
    };
    if (hasDuplicateSearchParams(url)) {
      sendPactError(
        req,
        res,
        400,
        "au_energy.invalid_query",
        "Duplicate query parameters are not permitted",
        energyHeaders,
      );
      return;
    }
    let query: AuEnergyQuery;
    try {
      query = parseAuEnergyQuery(url);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Invalid energy query parameters";
      sendPactError(req, res, 400, "au_energy.invalid_query", msg, energyHeaders);
      return;
    }

    const energyHandler = options.telemetryHandlers?.auEnergy;
    let payload: AuEnergyResponse;
    if (energyHandler) {
      const reqAbort = new AbortController();
      const onClose = (): void => {
        if (!res.writableFinished) {
          reqAbort.abort(new Error("client disconnected"));
        }
      };
      res.once("close", onClose);
      try {
        payload = await energyHandler(query, reqAbort.signal);
      } catch {
        payload = buildAuEnergyResponse(query, null);
      } finally {
        res.off("close", onClose);
      }
    } else {
      payload = buildAuEnergyResponse(query, null);
    }
    sendJson(req, res, 200, payload, {
      ...energyHeaders,
      "Cache-Control": "no-store",
    });
    return;
  }

  if (url.pathname === "/api/globe/solar/imagery") {
    if (!requireGetOrHead(method, "/api/globe/solar/imagery", req, res, secHeaders)) {
      return;
    }
    const solarImgHeaders: ResponseHeaders = {
      ...secHeaders,
      ...PUBLIC_READONLY_CORS_HEADERS,
    };
    if (hasDuplicateSearchParams(url)) {
      sendPactError(
        req,
        res,
        400,
        "solar_imagery.invalid_query",
        "Duplicate query parameters are not permitted",
        solarImgHeaders,
      );
      return;
    }
    let query: SolarImageryManifestQuery;
    try {
      query = parseSolarImageryManifestQuery(url);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Invalid solar imagery query parameters";
      sendPactError(req, res, 400, "solar_imagery.invalid_query", msg, solarImgHeaders);
      return;
    }

    const solarImgHandler = options.telemetryHandlers?.solarImagery;
    let payload: SolarImageryManifestResponse;
    if (solarImgHandler) {
      const reqAbort = new AbortController();
      const onClose = (): void => {
        if (!res.writableFinished) {
          reqAbort.abort(new Error("client disconnected"));
        }
      };
      res.once("close", onClose);
      if (res.destroyed && !res.writableFinished) {
        reqAbort.abort(new Error("client disconnected"));
      }
      try {
        payload = await solarImgHandler(query, reqAbort.signal);
      } catch {
        payload = buildFallbackSolarImageryResponse(query.channel);
      } finally {
        res.off("close", onClose);
      }
    } else {
      payload = buildFallbackSolarImageryResponse(query.channel);
    }
    sendJson(req, res, 200, payload, {
      ...solarImgHeaders,
      "Cache-Control": payload.mode === "live" ? "public, max-age=120" : "no-store",
      "X-Pact-Feed-Mode": payload.mode,
    });
    return;
  }

  if (url.pathname === "/api/globe/solar/imagery/frame") {
    if (!requireGetOrHead(method, "/api/globe/solar/imagery/frame", req, res, secHeaders)) {
      return;
    }
    const frameHeaders: ResponseHeaders = {
      ...secHeaders,
      ...PUBLIC_READONLY_CORS_HEADERS,
    };
    if (hasDuplicateSearchParams(url)) {
      sendPactError(
        req,
        res,
        400,
        "solar_imagery.invalid_query",
        "Duplicate query parameters are not permitted",
        frameHeaders,
      );
      return;
    }
    let query: SolarImageryFrameQuery;
    try {
      query = parseSolarImageryFrameQuery(url);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Invalid solar imagery frame parameters";
      sendPactError(req, res, 400, "solar_imagery.invalid_frame", msg, frameHeaders);
      return;
    }

    const frameHandler = options.telemetryHandlers?.solarImageryFrame;
    if (!frameHandler) {
      sendPactError(
        req,
        res,
        503,
        "solar_imagery.unavailable",
        "Live solar imagery frame proxy is disabled",
        {
          ...frameHeaders,
          "Cache-Control": "no-store",
          "X-Pact-Feed-Mode": "fallback",
        },
      );
      return;
    }

    const reqAbort = new AbortController();
    const onClose = (): void => {
      if (!res.writableFinished) {
        reqAbort.abort(new Error("client disconnected"));
      }
    };
    res.once("close", onClose);
    if (res.destroyed && !res.writableFinished) {
      reqAbort.abort(new Error("client disconnected"));
    }
    try {
      const frame = await frameHandler(query, reqAbort.signal);
      if (frame && frame.bytes.byteLength > 0) {
        sendBody(req, res, 200, "image/png", Buffer.from(frame.bytes), {
          ...frameHeaders,
          "Cache-Control": "public, max-age=86400, immutable",
          "X-Pact-Feed-Mode": "live",
        });
      } else {
        sendPactError(
          req,
          res,
          503,
          "solar_imagery.unavailable",
          "Upstream NOAA GOES-19 SUVI frame is currently unavailable",
          {
            ...frameHeaders,
            "Cache-Control": "no-store",
            "X-Pact-Feed-Mode": "fallback",
          },
        );
      }
    } catch {
      sendPactError(
        req,
        res,
        503,
        "solar_imagery.unavailable",
        "Upstream NOAA GOES-19 SUVI frame is currently unavailable",
        {
          ...frameHeaders,
          "Cache-Control": "no-store",
          "X-Pact-Feed-Mode": "fallback",
        },
      );
    } finally {
      res.off("close", onClose);
    }
    return;
  }

  const weatherTileMatch = WEATHER_TILE_PATH_RE.exec(url.pathname);
  if (weatherTileMatch) {
    if (!requireGetOrHead(method, "/api/globe/weather/tile", req, res, secHeaders)) {
      return;
    }
    const tileHeaders: ResponseHeaders = {
      ...secHeaders,
      ...PUBLIC_READONLY_CORS_HEADERS,
    };
    if (hasDuplicateSearchParams(url)) {
      sendPactError(req, res, 400, "weather.invalid_query", "Duplicate query parameters are not permitted", tileHeaders);
      return;
    }
    const z = Number.parseInt(weatherTileMatch[1]!, 10);
    const x = Number.parseInt(weatherTileMatch[2]!, 10);
    const y = Number.parseInt(weatherTileMatch[3]!, 10);
    const maxCoord = (1 << z) - 1;
    if (x < 0 || x > maxCoord || y < 0 || y > maxCoord) {
      sendPactError(req, res, 400, "weather.invalid_tile", "Radar tile coordinates out of range for zoom", tileHeaders);
      return;
    }
    const rawPath = url.searchParams.get("path") ?? "";
    if (!RADAR_FRAME_PATH_RE.test(rawPath)) {
      sendPactError(req, res, 400, "weather.invalid_path", "Invalid radar frame path parameter", tileHeaders);
      return;
    }
    const rawColor = url.searchParams.get("color") ?? "2";
    const rawOptions = url.searchParams.get("options") ?? "1_1";
    if (!RADAR_COLOR_RE.test(rawColor) || !RADAR_OPTIONS_RE.test(rawOptions)) {
      sendPactError(req, res, 400, "weather.invalid_options", "Invalid radar tile style parameters", tileHeaders);
      return;
    }
    const allowedHost = options.securityConfig.radarAllowedHosts
      .map((h) => h.trim().toLowerCase())
      .find((h) => h.length > 0);
    const upstreamUrl = allowedHost
      ? `https://${allowedHost}${rawPath}/256/${z}/${x}/${y}/${rawColor}/${rawOptions}.png`
      : "";
    if (!upstreamUrl || !validateRadarHostUrl(upstreamUrl, options.securityConfig.radarAllowedHosts)) {
      sendPactError(req, res, 403, "weather.disallowed_host", "Radar tile host is not allow-listed", tileHeaders);
      return;
    }
    const tileHandler = options.telemetryHandlers?.weatherTile;
    if (!tileHandler) {
      sendBody(req, res, 200, "image/png", TRANSPARENT_1X1_PNG, {
        ...tileHeaders,
        "Cache-Control": "no-store",
      });
      return;
    }
    const reqAbort = new AbortController();
    const onClose = (): void => {
      if (!res.writableFinished) {
        reqAbort.abort(new Error("client disconnected"));
      }
    };
    res.once("close", onClose);
    try {
      const tileBytes = await tileHandler(upstreamUrl, reqAbort.signal);
      if (tileBytes && tileBytes.byteLength > 0) {
        sendBody(req, res, 200, "image/png", Buffer.from(tileBytes), {
          ...tileHeaders,
          "Cache-Control": "public, max-age=300",
        });
      } else {
        sendBody(req, res, 200, "image/png", TRANSPARENT_1X1_PNG, {
          ...tileHeaders,
          "Cache-Control": "no-store",
        });
      }
    } catch {
      sendBody(req, res, 200, "image/png", TRANSPARENT_1X1_PNG, {
        ...tileHeaders,
        "Cache-Control": "no-store",
      });
    } finally {
      res.off("close", onClose);
    }
    return;
  }

  if (url.pathname.startsWith(GLOBE_FEED_PREFIX)) {
    const rawFeed = url.pathname.slice(GLOBE_FEED_PREFIX.length);
    const resolvedFeed = GLOBE_FEED_ALIASES.get(rawFeed) ?? rawFeed;
    if (GLOBE_FEED_SET.has(resolvedFeed)) {
      const feedName = resolvedFeed as GlobeTelemetryFeedName;
      if (!requireGetOrHead(method, `/api/globe/${rawFeed}`, req, res, secHeaders)) {
        return;
      }
      if (hasDuplicateSearchParams(url)) {
        sendPactError(req, res, 400, "feed.invalid_query", "Duplicate query parameters are not permitted", {
          ...secHeaders,
          ...PUBLIC_READONLY_CORS_HEADERS,
        });
        return;
      }
      const handler = options.telemetryHandlers?.[feedName];
      let serializedEnvelope: string;
      if (handler) {
        const reqAbort = new AbortController();
        const onClose = (): void => {
          if (!res.writableFinished) {
            reqAbort.abort(new Error("client disconnected"));
          }
        };
        res.once("close", onClose);
        if (res.destroyed && !res.writableFinished) {
          reqAbort.abort(new Error("client disconnected"));
        }
        try {
          const sanitized = sanitizeTelemetryEnvelope(feedName, await handler(url, reqAbort.signal));
          serializedEnvelope = JSON.stringify(sanitized);
        } catch {
          serializedEnvelope = JSON.stringify({
            mode: "degraded",
            source: `pact-globe:${feedName}`,
            fetchedAt: new Date().toISOString(),
            staleReason: "upstream_unavailable",
            items: [],
          });
        } finally {
          res.off("close", onClose);
        }
      } else {
        serializedEnvelope = JSON.stringify({
          mode: "reference",
          source: `pact-globe-reference:${feedName}`,
          fetchedAt: new Date().toISOString(),
          staleReason: null,
          items: [],
          ...(feedName === "solar" ? { deepSkyTargets: ROMAN_FIRST_LIGHT_TARGETS } : {}),
        });
      }
      sendBody(req, res, 200, "application/json; charset=utf-8", serializedEnvelope, {
        ...secHeaders,
        ...PUBLIC_READONLY_CORS_HEADERS,
        "Cache-Control": "no-store",
      });
      return;
    }

    if (QLD_FEED_SET.has(rawFeed)) {
      const qldFeedName = rawFeed as QldTelemetryFeedName;
      if (!requireGetOrHead(method, `/api/globe/${rawFeed}`, req, res, secHeaders)) {
        return;
      }
      const qldCorsHeaders: ResponseHeaders = {
        ...secHeaders,
        ...PUBLIC_READONLY_CORS_HEADERS,
      };
      if (hasDuplicateSearchParams(url)) {
        sendPactError(req, res, 400, "qld.invalid_query", "Duplicate query parameters are not permitted", qldCorsHeaders);
        return;
      }

      let parsedBbox: QldBbox | null = null;
      if (qldFeedName === "qld/transit" || qldFeedName === "qld/planning") {
        try {
          parsedBbox = parseStrictBbox(url.searchParams.get("bbox"));
        } catch (err) {
          const msg = err instanceof Error ? err.message : "Invalid bbox parameter";
          sendPactError(req, res, 400, "qld.invalid_bbox", msg, qldCorsHeaders);
          return;
        }
      }

      if (qldFeedName === "qld/planning") {
        const rawType = url.searchParams.get("type");
        if (rawType !== null) {
          const normType = rawType.trim().toLowerCase();
          if (normType !== "sda" && normType !== "pda") {
            sendPactError(req, res, 400, "qld.invalid_type", "type must be 'sda' or 'pda'", qldCorsHeaders);
            return;
          }
        }
      }

      const handler = options.telemetryHandlers?.[qldFeedName];
      let serializedEnvelope: string;
      if (handler) {
        const reqAbort = new AbortController();
        const onClose = (): void => {
          if (!res.writableFinished) {
            reqAbort.abort(new Error("client disconnected"));
          }
        };
        res.once("close", onClose);
        if (res.destroyed && !res.writableFinished) {
          reqAbort.abort(new Error("client disconnected"));
        }
        try {
          const sanitized = sanitizeQldEnvelope(qldFeedName, await handler(url, reqAbort.signal), parsedBbox);
          serializedEnvelope = JSON.stringify(sanitized);
        } catch {
          serializedEnvelope = JSON.stringify(
            buildFallbackQldEnvelope(qldFeedName, "degraded", "upstream_unavailable", parsedBbox),
          );
        } finally {
          res.off("close", onClose);
        }
      } else {
        serializedEnvelope = JSON.stringify(
          buildFallbackQldEnvelope(qldFeedName, "reference", null, parsedBbox),
        );
      }

      sendBody(req, res, 200, "application/json; charset=utf-8", serializedEnvelope, {
        ...qldCorsHeaders,
        "Cache-Control": "no-store",
      });
      return;
    }
  }

  if (url.pathname === "/api/v1/pact/truth") {
    if (!requireGetOrHead(method, "/api/v1/pact/truth", req, res, secHeaders)) {
      return;
    }
    const truthHeaders: ResponseHeaders = {
      ...secHeaders,
      ...PUBLIC_READONLY_CORS_HEADERS,
    };
    if (hasDuplicateSearchParams(url)) {
      sendPactError(req, res, 400, "truth.invalid_query", "Duplicate query parameters are not permitted", truthHeaders);
      return;
    }

    const jurisdiction = url.searchParams.get("jurisdiction") ?? undefined;
    const rawKind = url.searchParams.get("kind");
    const asOf = url.searchParams.get("asOf") ?? undefined;
    const cursor = url.searchParams.get("cursor") ?? undefined;
    const rawLimit = url.searchParams.get("limit");

    let kind: PublicTruthItem["kind"] | undefined;
    if (rawKind !== null) {
      if (!PUBLIC_TRUTH_KINDS.has(rawKind as PublicTruthItem["kind"])) {
        sendPactError(req, res, 400, "truth.invalid_query", "Unsupported truth kind query parameter", truthHeaders);
        return;
      }
      kind = rawKind as PublicTruthItem["kind"];
    }

    let limit: number | undefined;
    if (rawLimit !== null) {
      if (!STRICT_LIMIT_RE.test(rawLimit)) {
        sendPactError(req, res, 400, "truth.invalid_query", "limit must be an integer between 1 and 100", truthHeaders);
        return;
      }
      limit = Number.parseInt(rawLimit, 10);
    }

    try {
      const payload = await queryPublicTruthEndpoint({
        ...(jurisdiction !== undefined ? { jurisdiction } : {}),
        ...(kind !== undefined ? { kind } : {}),
        ...(asOf !== undefined ? { asOf } : {}),
        ...(cursor !== undefined ? { cursor } : {}),
        ...(limit !== undefined ? { limit } : {}),
      });
      sendJson(req, res, 200, payload, truthHeaders);
    } catch (err) {
      const desc = err instanceof Error ? err.message : "Invalid truth query parameters";
      sendPactError(req, res, 400, "truth.invalid_query", desc, truthHeaders);
    }
    return;
  }

  if (url.pathname.startsWith(CITATION_PREFIX)) {
    if (!requireGetOrHead(method, "/api/v1/pact/citations/:id", req, res, secHeaders)) {
      return;
    }
    const rawId = url.pathname.slice(CITATION_PREFIX.length);
    if (!rawId || rawId.includes("/")) {
      sendPactError(req, res, 400, "citation.invalid_id", "Invalid citation identifier path", secHeaders);
      return;
    }
    let decodedId: string;
    try {
      decodedId = decodeURIComponent(rawId);
    } catch {
      sendPactError(req, res, 400, "citation.invalid_id", "Malformed percent-encoding in citation identifier", secHeaders);
      return;
    }
    if (
      !decodedId ||
      decodedId.length > 256 ||
      decodedId !== decodedId.trim() ||
      decodedId.includes("/") ||
      decodedId.includes("\\") ||
      decodedId === "." ||
      decodedId === ".." ||
      CONTROL_CHARS_RE.test(decodedId)
    ) {
      sendPactError(req, res, 400, "citation.invalid_id", "Invalid citation identifier", secHeaders);
      return;
    }
    const found = await getPublicCitationEndpoint(decodedId);
    if (!found) {
      sendPactError(req, res, 404, "citation.not_found", "Public citation was not found", secHeaders);
      return;
    }
    sendJson(req, res, 200, found, secHeaders);
    return;
  }

  if (url.pathname === "/api/v1/pact/seams/verify") {
    if (method !== "POST") {
      req.resume();
      sendPactError(req, res, 405, "http.method_not_allowed", "POST is required for /api/v1/pact/seams/verify", {
        ...secHeaders,
        Allow: "POST",
      });
      return;
    }
    if (!isJsonMediaType(req.headers["content-type"])) {
      req.resume();
      sendPactError(req, res, 415, "http.unsupported_media_type", "Content-Type must be application/json", {
        ...secHeaders,
        Connection: "close",
      });
      return;
    }
    let body: unknown;
    try {
      body = await readBoundedJsonBody(req, MAX_JSON_BODY_BYTES);
    } catch (err) {
      if (err instanceof BodyTooLargeError) {
        req.resume();
        sendPactError(
          req,
          res,
          413,
          "request.body_too_large",
          err.message,
          { ...secHeaders, Connection: "close" },
          () => {
            req.socket?.end();
          },
        );
        return;
      }
      sendPactError(req, res, 400, "request.invalid_json", "Request body must be valid JSON", secHeaders);
      return;
    }
    const outcome = await verifySeamManifestEndpoint(body);
    sendJson(req, res, outcome.statusCode, outcome.body, secHeaders);
    return;
  }

  req.resume();
  sendPactError(req, res, 404, "http.not_found", "Route not found", defaultHeaders);
}

/**
 * Clean-room HTTP server for PACT Globe applying strict four-tier route-scoped CSP headers
 * across /, /healthz, /globe, /globe/embed, /maplibre-gl-worker.js, /api/globe/*, and /api/v1/pact/*.
 */
export function createGlobeServer(options: GlobeServerOptions): http.Server {
  const assetCache = new Map<string, Buffer>();
  const signingKeyPem = options.physicsSigningKeyPem ?? process.env["PACT_PHYSICS_SIGNING_KEY_PEM"];
  const receiptSigner = createPhysicsReceiptSigner(
    signingKeyPem ? { privateKeyPem: signingKeyPem } : {},
  );
  return http.createServer((req, res) => {
    void handleRequest(req, res, options, assetCache, receiptSigner).catch(() => {
      const defaultHeaders = buildRouteSecurityHeaders("default", options.securityConfig);
      sendPactError(req, res, 500, "server.internal_error", "Internal server error", defaultHeaders);
    });
  });
}
