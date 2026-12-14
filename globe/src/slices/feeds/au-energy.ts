import type {
  EnergyInterconnectorDispatch,
  EnergyRegionDispatch,
} from "./energy-dispatch.js";
import { parseStrictBbox, type QldBbox } from "./qld-live.js";

export type AuEnergyLayer = "all" | "nem" | "facilities" | "transmission" | "pipelines";
export type AuEnergyFacilityType = "generation" | "substation" | "storage";

export const AU_ENERGY_ATTRIBUTION =
  "Geoscience Australia (National Energy Infrastructure) & Australian Energy Market Operator (AEMO NEMWEB)";
export const AU_ENERGY_LICENSE =
  "CC BY 4.0 Commonwealth of Australia (Geoscience Australia); AEMO NEMWEB Public Data";

const VALID_LAYERS: ReadonlySet<string> = new Set([
  "all",
  "nem",
  "facilities",
  "transmission",
  "pipelines",
]);
const SAFE_REGION_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{1,15}$/;

export type EnergyLonLat = readonly [number, number];

export interface AuNemRegionSummary {
  readonly id: string;
  readonly name: string;
  readonly state: string;
  readonly lat: number;
  readonly lon: number;
  readonly rrp: number | null;
  readonly demandMw: number | null;
}

export interface AuNemInterconnectorSummary {
  readonly id: string;
  readonly fromRegion: string;
  readonly toRegion: string;
  readonly mwFlow: number;
}

export interface AuNemTelemetryBundle {
  readonly mode: "live" | "degraded" | "fallback";
  readonly source: string;
  readonly fetchedAt: string;
  readonly staleReason: string | null;
  readonly regions: readonly AuNemRegionSummary[];
  readonly interconnectors: readonly AuNemInterconnectorSummary[];
}

export interface AuTransmissionLine {
  readonly id: string;
  readonly name: string;
  readonly network: "NEM" | "SWIS" | "NWIS";
  readonly voltageKv: number;
  readonly regions: readonly string[];
  readonly states: readonly string[];
  readonly coordinates: readonly EnergyLonLat[];
  readonly bbox: QldBbox;
  readonly source: string;
}

export interface AuGasPipeline {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly diameterMm: number;
  readonly lengthKm: number;
  readonly regions: readonly string[];
  readonly states: readonly string[];
  readonly coordinates: readonly EnergyLonLat[];
  readonly bbox: QldBbox;
  readonly source: string;
}

export interface AuEnergyFacility {
  readonly id: string;
  readonly name: string;
  readonly facilityType: AuEnergyFacilityType;
  readonly fuelType: string | null;
  readonly capacityMw: number | null;
  readonly voltageKv: number | null;
  readonly region: string;
  readonly state: string;
  readonly lat: number;
  readonly lon: number;
  readonly source: string;
}

export interface AuEnergySummary {
  readonly nemRegionsCount: number;
  readonly totalNemDemandMw: number | null;
  readonly transmissionLineCount: number;
  readonly pipelineCount: number;
  readonly facilityCount: number;
  readonly totalFacilityCapacityMw: number;
}

export interface AuEnergyQuery {
  readonly bbox: QldBbox | null;
  readonly region: string | null;
  readonly layer: AuEnergyLayer;
}

export interface AuEnergyResponse {
  readonly mode: "live" | "degraded" | "fallback";
  readonly fetchedAt: string;
  readonly filters: {
    readonly bbox: QldBbox | null;
    readonly region: string | null;
    readonly layer: AuEnergyLayer;
  };
  readonly nem: AuNemTelemetryBundle | null;
  readonly transmissionLines: readonly AuTransmissionLine[];
  readonly pipelines: readonly AuGasPipeline[];
  readonly facilities: readonly AuEnergyFacility[];
  readonly summary: AuEnergySummary;
  readonly attribution: string;
  readonly license: string;
}

const NEM_REGION_METADATA: readonly {
  readonly id: string;
  readonly name: string;
  readonly state: string;
  readonly lat: number;
  readonly lon: number;
}[] = [
  { id: "NSW1", name: "New South Wales (NEM)", state: "NSW", lat: -33.8688, lon: 151.2093 },
  { id: "QLD1", name: "Queensland (NEM)", state: "QLD", lat: -27.4698, lon: 153.0251 },
  { id: "VIC1", name: "Victoria (NEM)", state: "VIC", lat: -37.8136, lon: 144.9631 },
  { id: "SA1", name: "South Australia (NEM)", state: "SA", lat: -34.9285, lon: 138.6007 },
  { id: "TAS1", name: "Tasmania (NEM)", state: "TAS", lat: -42.8821, lon: 147.3272 },
];

const NEM_INTERCONNECTOR_ENDPOINTS: Readonly<Record<string, readonly [string, string]>> = {
  "NSW1-QLD1": ["NSW1", "QLD1"],
  "N-Q-MNSP1": ["NSW1", "QLD1"],
  "VIC1-NSW1": ["VIC1", "NSW1"],
  "V-SA": ["VIC1", "SA1"],
  "V-S-MNSP1": ["VIC1", "SA1"],
  "T-V-MNSP1": ["TAS1", "VIC1"],
};

function lineBbox(coords: readonly EnergyLonLat[]): QldBbox {
  let west = Number.POSITIVE_INFINITY;
  let south = Number.POSITIVE_INFINITY;
  let east = Number.NEGATIVE_INFINITY;
  let north = Number.NEGATIVE_INFINITY;
  for (const [lon, lat] of coords) {
    if (lon < west) west = lon;
    if (lon > east) east = lon;
    if (lat < south) south = lat;
    if (lat > north) north = lat;
  }
  return [
    Number(west.toFixed(4)),
    Number(south.toFixed(4)),
    Number(east.toFixed(4)),
    Number(north.toFixed(4)),
  ];
}

function makeTransmissionLine(
  spec: Omit<AuTransmissionLine, "bbox" | "source"> & { readonly source?: string },
): AuTransmissionLine {
  return {
    ...spec,
    bbox: lineBbox(spec.coordinates),
    source: spec.source ?? "geoscience-australia-national-electricity-lines",
  };
}

function makeGasPipeline(
  spec: Omit<AuGasPipeline, "bbox" | "source"> & { readonly source?: string },
): AuGasPipeline {
  return {
    ...spec,
    bbox: lineBbox(spec.coordinates),
    source: spec.source ?? "geoscience-australia-national-gas-pipelines",
  };
}

/**
 * Curated public Australian high-voltage transmission corridors (220–500 kV NEM/SWIS/NWIS)
 * from Geoscience Australia National Energy Infrastructure (CC BY 4.0).
 */
export const CURATED_AU_TRANSMISSION_LINES: readonly AuTransmissionLine[] = [
  makeTransmissionLine({
    id: "au-tx:qni-330",
    name: "Queensland–NSW Interconnector (QNI 330 kV)",
    network: "NEM",
    voltageKv: 330,
    regions: ["QLD1", "NSW1"],
    states: ["QLD", "NSW"],
    coordinates: [
      [151.1, -27.95],
      [151.45, -28.9],
      [151.65, -30.5],
      [150.92, -32.25],
    ],
  }),
  makeTransmissionLine({
    id: "au-tx:qld-central-se-275",
    name: "Central to South East Queensland 275 kV Backbone",
    network: "NEM",
    voltageKv: 275,
    regions: ["QLD1"],
    states: ["QLD"],
    coordinates: [
      [151.22, -23.85],
      [151.55, -25.1],
      [151.91, -26.78],
      [152.97, -27.32],
    ],
  }),
  makeTransmissionLine({
    id: "au-tx:qld-north-275",
    name: "North to Central Queensland 275 kV Corridor",
    network: "NEM",
    voltageKv: 275,
    regions: ["QLD1"],
    states: ["QLD"],
    coordinates: [
      [146.82, -19.26],
      [148.2, -20.55],
      [149.18, -21.14],
      [150.32, -23.51],
      [151.22, -23.85],
    ],
  }),
  makeTransmissionLine({
    id: "au-tx:qld-western-downs-275",
    name: "Surat / Western Downs to South East Queensland 275 kV Corridor",
    network: "NEM",
    voltageKv: 275,
    regions: ["QLD1"],
    states: ["QLD"],
    coordinates: [
      [150.28, -26.72],
      [150.75, -26.92],
      [151.91, -26.78],
      [152.97, -27.32],
    ],
  }),
  makeTransmissionLine({
    id: "au-tx:nsw-hunter-snowy-500",
    name: "NSW Hunter – Sydney – Snowy 330/500 kV Backbone",
    network: "NEM",
    voltageKv: 500,
    regions: ["NSW1"],
    states: ["NSW"],
    coordinates: [
      [150.95, -32.4],
      [151.52, -33.06],
      [150.82, -33.81],
      [149.13, -35.28],
      [148.29, -35.61],
    ],
  }),
  makeTransmissionLine({
    id: "au-tx:energyconnect-330",
    name: "Project EnergyConnect SA–NSW 330 kV Interconnector",
    network: "NEM",
    voltageKv: 330,
    regions: ["SA1", "NSW1"],
    states: ["SA", "NSW"],
    coordinates: [
      [139.07, -33.99],
      [141.0, -34.15],
      [142.16, -34.18],
      [145.6, -34.65],
      [147.36, -35.12],
    ],
  }),
  makeTransmissionLine({
    id: "au-tx:vic-500-backbone",
    name: "Victoria Latrobe Valley – Melbourne – Heywood 500 kV Backbone",
    network: "NEM",
    voltageKv: 500,
    regions: ["VIC1", "SA1"],
    states: ["VIC", "SA"],
    coordinates: [
      [146.57, -38.25],
      [145.1, -37.85],
      [144.36, -38.15],
      [141.63, -38.13],
      [138.6, -34.93],
    ],
  }),
  makeTransmissionLine({
    id: "au-tx:basslink-hvdc",
    name: "Basslink Victoria–Tasmania 400 kV HVDC Interconnector",
    network: "NEM",
    voltageKv: 400,
    regions: ["VIC1", "TAS1"],
    states: ["VIC", "TAS"],
    coordinates: [
      [146.57, -38.25],
      [146.89, -38.67],
      [146.84, -41.12],
    ],
  }),
  makeTransmissionLine({
    id: "au-tx:swis-330-backbone",
    name: "WA SWIS Perth – Collie – Geraldton 330 kV Backbone",
    network: "SWIS",
    voltageKv: 330,
    regions: ["WA-SWIS"],
    states: ["WA"],
    coordinates: [
      [114.61, -28.77],
      [115.86, -31.95],
      [115.8, -32.24],
      [116.3, -33.44],
    ],
  }),
  makeTransmissionLine({
    id: "au-tx:nwis-220-corridor",
    name: "WA NWIS Pilbara 220 kV Transmission Corridor",
    network: "NWIS",
    voltageKv: 220,
    regions: ["WA-NWIS"],
    states: ["WA"],
    coordinates: [
      [116.84, -20.73],
      [117.15, -20.78],
      [118.6, -20.31],
    ],
  }),
];

/**
 * Curated public Australian national gas transmission pipelines
 * (Geoscience Australia / AEMO Gas Bulletin Board public datasets).
 */
export const CURATED_AU_GAS_PIPELINES: readonly AuGasPipeline[] = [
  makeGasPipeline({
    id: "au-pipe:swqp",
    code: "SWQP",
    name: "South West Queensland Pipeline",
    diameterMm: 450,
    lengthKm: 937,
    regions: ["QLD1", "SA1"],
    states: ["QLD", "SA"],
    coordinates: [
      [140.2, -28.1],
      [143.0, -27.6],
      [146.2, -26.9],
      [149.18, -26.58],
    ],
  }),
  makeGasPipeline({
    id: "au-pipe:qgp",
    code: "QGP",
    name: "Queensland Gas Pipeline",
    diameterMm: 324,
    lengthKm: 627,
    regions: ["QLD1"],
    states: ["QLD"],
    coordinates: [
      [149.18, -26.58],
      [149.8, -25.1],
      [150.5, -24.2],
      [151.25, -23.84],
      [150.51, -23.38],
    ],
  }),
  makeGasPipeline({
    id: "au-pipe:msp",
    code: "MSP",
    name: "Moomba to Sydney Pipeline",
    diameterMm: 864,
    lengthKm: 2029,
    regions: ["SA1", "NSW1"],
    states: ["SA", "NSW"],
    coordinates: [
      [140.2, -28.1],
      [143.8, -31.2],
      [148.3, -34.31],
      [150.95, -33.9],
    ],
  }),
  makeGasPipeline({
    id: "au-pipe:egp",
    code: "EGP",
    name: "Eastern Gas Pipeline",
    diameterMm: 450,
    lengthKm: 797,
    regions: ["VIC1", "NSW1"],
    states: ["VIC", "NSW"],
    coordinates: [
      [147.07, -38.18],
      [149.12, -36.23],
      [150.89, -34.48],
      [151.03, -33.86],
    ],
  }),
  makeGasPipeline({
    id: "au-pipe:dbngp",
    code: "DBNGP",
    name: "Dampier to Bunbury Natural Gas Pipeline",
    diameterMm: 660,
    lengthKm: 1539,
    regions: ["WA-NWIS", "WA-SWIS"],
    states: ["WA"],
    coordinates: [
      [116.71, -20.66],
      [115.2, -23.5],
      [114.61, -28.77],
      [115.86, -31.95],
      [115.64, -33.33],
    ],
  }),
  makeGasPipeline({
    id: "au-pipe:maps",
    code: "MAPS",
    name: "Moomba to Adelaide Pipeline System",
    diameterMm: 559,
    lengthKm: 1185,
    regions: ["SA1"],
    states: ["SA"],
    coordinates: [
      [140.2, -28.1],
      [139.5, -30.8],
      [138.6, -33.5],
      [138.52, -34.8],
    ],
  }),
  makeGasPipeline({
    id: "au-pipe:rbp",
    code: "RBP",
    name: "Roma to Brisbane Pipeline",
    diameterMm: 406,
    lengthKm: 438,
    regions: ["QLD1"],
    states: ["QLD"],
    coordinates: [
      [149.18, -26.58],
      [150.6, -27.15],
      [151.95, -27.56],
      [153.12, -27.43],
    ],
  }),
];

/**
 * Curated public Australian generation, substation, and utility-scale storage facilities
 * (Geoscience Australia National Energy Infrastructure public reference).
 */
export const CURATED_AU_ENERGY_FACILITIES: readonly AuEnergyFacility[] = [
  {
    id: "au-fac:gladstone-ps",
    name: "Gladstone Power Station",
    facilityType: "generation",
    fuelType: "Black Coal",
    capacityMw: 1680,
    voltageKv: 275,
    region: "QLD1",
    state: "QLD",
    lat: -23.8548,
    lon: 151.2194,
    source: "geoscience-australia-power-stations",
  },
  {
    id: "au-fac:stanwell-ps",
    name: "Stanwell Power Station",
    facilityType: "generation",
    fuelType: "Black Coal",
    capacityMw: 1460,
    voltageKv: 275,
    region: "QLD1",
    state: "QLD",
    lat: -23.5086,
    lon: 150.3204,
    source: "geoscience-australia-power-stations",
  },
  {
    id: "au-fac:tarong-ps",
    name: "Tarong Power Station",
    facilityType: "generation",
    fuelType: "Black Coal",
    capacityMw: 1843,
    voltageKv: 275,
    region: "QLD1",
    state: "QLD",
    lat: -26.7812,
    lon: 151.9144,
    source: "geoscience-australia-power-stations",
  },
  {
    id: "au-fac:wivenhoe-ph",
    name: "Wivenhoe Pumped Hydro Power Station",
    facilityType: "storage",
    fuelType: "Pumped Hydro",
    capacityMw: 570,
    voltageKv: 275,
    region: "QLD1",
    state: "QLD",
    lat: -27.3924,
    lon: 152.6078,
    source: "geoscience-australia-power-stations",
  },
  {
    id: "au-fac:south-pine-sub",
    name: "South Pine 275 kV Substation",
    facilityType: "substation",
    fuelType: null,
    capacityMw: null,
    voltageKv: 275,
    region: "QLD1",
    state: "QLD",
    lat: -27.3215,
    lon: 152.9712,
    source: "geoscience-australia-substations",
  },
  {
    id: "au-fac:bayswater-ps",
    name: "Bayswater Power Station",
    facilityType: "generation",
    fuelType: "Black Coal",
    capacityMw: 2640,
    voltageKv: 500,
    region: "NSW1",
    state: "NSW",
    lat: -32.3958,
    lon: 150.9491,
    source: "geoscience-australia-power-stations",
  },
  {
    id: "au-fac:tumut3-hydro",
    name: "Tumut 3 Hydroelectric Power Station",
    facilityType: "storage",
    fuelType: "Pumped Hydro",
    capacityMw: 1800,
    voltageKv: 330,
    region: "NSW1",
    state: "NSW",
    lat: -35.6114,
    lon: 148.2928,
    source: "geoscience-australia-power-stations",
  },
  {
    id: "au-fac:sydney-west-sub",
    name: "Sydney West 330/500 kV Substation",
    facilityType: "substation",
    fuelType: null,
    capacityMw: null,
    voltageKv: 500,
    region: "NSW1",
    state: "NSW",
    lat: -33.8124,
    lon: 150.8186,
    source: "geoscience-australia-substations",
  },
  {
    id: "au-fac:loy-yang-a",
    name: "Loy Yang A Power Station",
    facilityType: "generation",
    fuelType: "Brown Coal",
    capacityMw: 2210,
    voltageKv: 500,
    region: "VIC1",
    state: "VIC",
    lat: -38.2528,
    lon: 146.5742,
    source: "geoscience-australia-power-stations",
  },
  {
    id: "au-fac:victorian-big-battery",
    name: "Victorian Big Battery (Moorabool)",
    facilityType: "storage",
    fuelType: "Battery Storage",
    capacityMw: 300,
    voltageKv: 500,
    region: "VIC1",
    state: "VIC",
    lat: -38.0794,
    lon: 144.2874,
    source: "geoscience-australia-power-stations",
  },
  {
    id: "au-fac:hornsdale-reserve",
    name: "Hornsdale Power Reserve",
    facilityType: "storage",
    fuelType: "Battery Storage",
    capacityMw: 150,
    voltageKv: 275,
    region: "SA1",
    state: "SA",
    lat: -33.0856,
    lon: 138.5403,
    source: "geoscience-australia-power-stations",
  },
  {
    id: "au-fac:torrens-island-ps",
    name: "Torrens Island Power Station",
    facilityType: "generation",
    fuelType: "Natural Gas",
    capacityMw: 800,
    voltageKv: 275,
    region: "SA1",
    state: "SA",
    lat: -34.8056,
    lon: 138.5236,
    source: "geoscience-australia-power-stations",
  },
  {
    id: "au-fac:gordon-hydro",
    name: "Gordon Hydroelectric Power Station",
    facilityType: "generation",
    fuelType: "Hydro",
    capacityMw: 432,
    voltageKv: 220,
    region: "TAS1",
    state: "TAS",
    lat: -42.7336,
    lon: 145.9769,
    source: "geoscience-australia-power-stations",
  },
  {
    id: "au-fac:muja-ps",
    name: "Muja Power Station",
    facilityType: "generation",
    fuelType: "Black Coal",
    capacityMw: 854,
    voltageKv: 330,
    region: "WA-SWIS",
    state: "WA",
    lat: -33.4436,
    lon: 116.3056,
    source: "geoscience-australia-power-stations",
  },
  {
    id: "au-fac:karratha-sub",
    name: "Karratha 220 kV Substation",
    facilityType: "substation",
    fuelType: null,
    capacityMw: null,
    voltageKv: 220,
    region: "WA-NWIS",
    state: "WA",
    lat: -20.7364,
    lon: 116.8461,
    source: "geoscience-australia-substations",
  },
];

function bboxIntersects(a: QldBbox, b: QldBbox): boolean {
  return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
}

function pointInBbox(lon: number, lat: number, bbox: QldBbox): boolean {
  return lon >= bbox[0] && lon <= bbox[2] && lat >= bbox[1] && lat <= bbox[3];
}

function matchesRegionToken(
  filterRegion: string,
  itemRegions: readonly string[],
  itemStates: readonly string[],
): boolean {
  const norm = filterRegion.toUpperCase();
  if (itemRegions.some((r) => r.toUpperCase() === norm)) {
    return true;
  }
  const strippedState = norm.replace(/^AU-/, "").replace(/1$/, "");
  if (itemStates.some((s) => s.toUpperCase() === norm || s.toUpperCase() === strippedState)) {
    return true;
  }
  return itemRegions.some((r) => r.toUpperCase().startsWith(norm));
}

export function parseAuEnergyQuery(url: URL): AuEnergyQuery {
  const bbox = parseStrictBbox(url.searchParams.get("bbox"));
  const rawRegion = url.searchParams.get("region");
  let region: string | null = null;
  if (rawRegion !== null) {
    const trimmed = rawRegion.trim().toUpperCase();
    if (!SAFE_REGION_RE.test(trimmed)) {
      throw new RangeError("Invalid region parameter (e.g. QLD1, NSW1, VIC1, SA1, TAS1, WA-SWIS)");
    }
    region = trimmed;
  }
  const rawLayer = url.searchParams.get("layer");
  let layer: AuEnergyLayer = "all";
  if (rawLayer !== null) {
    const normLayer = rawLayer.trim().toLowerCase();
    if (!VALID_LAYERS.has(normLayer)) {
      throw new RangeError("layer must be one of: all, nem, facilities, transmission, pipelines");
    }
    layer = normLayer as AuEnergyLayer;
  }
  return { bbox, region, layer };
}

export interface LiveNemDispatchInput {
  readonly mode: "live" | "degraded" | "fallback";
  readonly source: string;
  readonly fetchedAt: string;
  readonly staleReason: string | null;
  readonly regions: readonly EnergyRegionDispatch[];
  readonly interconnectors: readonly EnergyInterconnectorDispatch[];
}

/**
 * Combines curated public Australian energy infrastructure with live AEMO NEM
 * dispatch telemetry (reusing energy-dispatch.ts output) and applies bbox/region/layer filters.
 */
export function buildAuEnergyResponse(
  query: AuEnergyQuery,
  nemInput: LiveNemDispatchInput | null,
  fetchedAt = new Date().toISOString(),
): AuEnergyResponse {
  const includeNem = query.layer === "all" || query.layer === "nem";
  const includeTx = query.layer === "all" || query.layer === "transmission";
  const includePipes = query.layer === "all" || query.layer === "pipelines";
  const includeFac = query.layer === "all" || query.layer === "facilities";

  let nemBundle: AuNemTelemetryBundle | null = null;
  if (includeNem) {
    const liveRegionById = new Map<string, EnergyRegionDispatch>();
    for (const r of nemInput?.regions ?? []) {
      liveRegionById.set(r.id.toUpperCase(), r);
    }

    const regions: AuNemRegionSummary[] = NEM_REGION_METADATA.filter((meta) => {
      if (query.bbox && !pointInBbox(meta.lon, meta.lat, query.bbox)) {
        return false;
      }
      if (query.region && !matchesRegionToken(query.region, [meta.id], [meta.state])) {
        return false;
      }
      return true;
    }).map((meta) => {
      const live = liveRegionById.get(meta.id);
      return {
        id: meta.id,
        name: meta.name,
        state: meta.state,
        lat: meta.lat,
        lon: meta.lon,
        rrp: live ? Number(live.rrp.toFixed(2)) : null,
        demandMw: live ? Number(live.demandMw.toFixed(1)) : null,
      };
    });

    const visibleRegionIds = new Set(regions.map((r) => r.id));
    const interconnectors: AuNemInterconnectorSummary[] = (nemInput?.interconnectors ?? [])
      .map((ic) => {
        const pair = NEM_INTERCONNECTOR_ENDPOINTS[ic.id.toUpperCase()] ?? ["NEM", "NEM"];
        return {
          id: ic.id.toUpperCase(),
          fromRegion: pair[0],
          toRegion: pair[1],
          mwFlow: Number(ic.mwFlow.toFixed(1)),
        };
      })
      .filter((ic) => {
        if (!query.region && !query.bbox) {
          return true;
        }
        return visibleRegionIds.has(ic.fromRegion) || visibleRegionIds.has(ic.toRegion);
      });

    nemBundle = {
      mode: nemInput?.mode ?? "fallback",
      source: nemInput?.source ?? "pact-globe-fallback:au-energy-nem",
      fetchedAt: nemInput?.fetchedAt ?? fetchedAt,
      staleReason: nemInput?.staleReason ?? (nemInput ? null : "nem_live_disabled"),
      regions,
      interconnectors,
    };
  }

  const transmissionLines = includeTx
    ? CURATED_AU_TRANSMISSION_LINES.filter((line) => {
        if (query.bbox && !bboxIntersects(line.bbox, query.bbox)) {
          return false;
        }
        if (query.region && !matchesRegionToken(query.region, line.regions, line.states)) {
          return false;
        }
        return true;
      })
    : [];

  const pipelines = includePipes
    ? CURATED_AU_GAS_PIPELINES.filter((pipe) => {
        if (query.bbox && !bboxIntersects(pipe.bbox, query.bbox)) {
          return false;
        }
        if (query.region && !matchesRegionToken(query.region, pipe.regions, pipe.states)) {
          return false;
        }
        return true;
      })
    : [];

  const facilities = includeFac
    ? CURATED_AU_ENERGY_FACILITIES.filter((fac) => {
        if (query.bbox && !pointInBbox(fac.lon, fac.lat, query.bbox)) {
          return false;
        }
        if (query.region && !matchesRegionToken(query.region, [fac.region], [fac.state])) {
          return false;
        }
        return true;
      })
    : [];

  const demandValues = (nemBundle?.regions ?? [])
    .map((r) => r.demandMw)
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  const totalNemDemandMw =
    demandValues.length > 0
      ? Number(demandValues.reduce((acc, v) => acc + v, 0).toFixed(1))
      : null;

  const totalFacilityCapacityMw = facilities.reduce(
    (acc, f) => acc + (typeof f.capacityMw === "number" ? f.capacityMw : 0),
    0,
  );

  const overallMode: "live" | "degraded" | "fallback" =
    nemInput?.mode === "live"
      ? "live"
      : nemInput?.mode === "degraded"
        ? "degraded"
        : "fallback";

  return {
    mode: overallMode,
    fetchedAt: nemInput?.fetchedAt ?? fetchedAt,
    filters: {
      bbox: query.bbox,
      region: query.region,
      layer: query.layer,
    },
    nem: nemBundle,
    transmissionLines,
    pipelines,
    facilities,
    summary: {
      nemRegionsCount: nemBundle?.regions.length ?? 0,
      totalNemDemandMw,
      transmissionLineCount: transmissionLines.length,
      pipelineCount: pipelines.length,
      facilityCount: facilities.length,
      totalFacilityCapacityMw,
    },
    attribution: AU_ENERGY_ATTRIBUTION,
    license: AU_ENERGY_LICENSE,
  };
}
