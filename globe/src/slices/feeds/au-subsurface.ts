import { parseStrictBbox, type QldBbox } from "./qld-live.js";

export type SubsurfaceOutputFormat = "geojson" | "mesh";
export type AuStateCode = "QLD" | "NSW" | "VIC" | "SA" | "WA" | "TAS" | "NT" | "ACT";
export type AquiferConfinement = "confined" | "semi-confined" | "unconfined";

export const AU_GEOLOGY_ATTRIBUTION =
  "Geoscience Australia (Australian Geological Provinces) & Australian State Geological Surveys";
export const AU_GEOLOGY_LICENSE =
  "CC BY 4.0 Commonwealth of Australia (Geoscience Australia)";
export const AU_AQUIFERS_ATTRIBUTION =
  "Geoscience Australia & Bureau of Meteorology (Australian Groundwater Explorer / Great Artesian Basin Hydrogeology)";
export const AU_AQUIFERS_LICENSE =
  "CC BY 4.0 Commonwealth of Australia (Geoscience Australia / BOM)";

const VALID_AU_STATES: ReadonlySet<string> = new Set([
  "QLD",
  "NSW",
  "VIC",
  "SA",
  "WA",
  "TAS",
  "NT",
  "ACT",
]);
const SAFE_FILTER_TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9 _/-]{0,63}$/;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]+/g;

export type LonLat = readonly [number, number];
export type LonLatElev = readonly [number, number, number];

export interface AuGeologyUnit {
  readonly id: string;
  readonly basinCode: string;
  readonly name: string;
  readonly provinceType: string;
  readonly states: readonly AuStateCode[];
  readonly jurisdiction: string;
  readonly age: string;
  readonly lithology: string;
  readonly topElevM: number;
  readonly baseElevM: number;
  readonly maxThicknessM: number;
  readonly color: string;
  readonly centroid: LonLat;
  readonly bbox: QldBbox;
  readonly ring: readonly LonLat[];
  readonly source: string;
}

export interface AuAquiferUnit {
  readonly id: string;
  readonly basinCode: string;
  readonly basinName: string;
  readonly basinAliases: readonly string[];
  readonly name: string;
  readonly states: readonly AuStateCode[];
  readonly jurisdiction: string;
  readonly age: string;
  readonly lithology: string;
  readonly topElevM: number;
  readonly baseElevM: number;
  readonly maxThicknessM: number;
  readonly salinityClass: string;
  readonly confinement: AquiferConfinement;
  readonly color: string;
  readonly centroid: LonLat;
  readonly bbox: QldBbox;
  readonly ring: readonly LonLat[];
  readonly source: string;
}

export interface SubsurfaceGeoJsonFeature {
  readonly type: "Feature";
  readonly id: string;
  readonly geometry: {
    readonly type: "Polygon";
    readonly coordinates: readonly (readonly LonLat[])[];
  };
  readonly properties: Readonly<Record<string, unknown>>;
}

export interface SubsurfaceMeshItem {
  readonly id: string;
  readonly vertices: readonly LonLatElev[];
  readonly indices: readonly number[];
  readonly properties: Readonly<Record<string, unknown>>;
}

export interface AuGeologyGeoJsonResponse {
  readonly type: "FeatureCollection";
  readonly mode: "live" | "fallback";
  readonly source: string;
  readonly fetchedAt: string;
  readonly filters: {
    readonly bbox: QldBbox | null;
    readonly state: AuStateCode | null;
    readonly basin: string | null;
    readonly format: "geojson";
  };
  readonly count: number;
  readonly features: readonly SubsurfaceGeoJsonFeature[];
  readonly attribution: string;
  readonly license: string;
}

export interface AuGeologyMeshResponse {
  readonly format: "mesh";
  readonly mode: "live" | "fallback";
  readonly source: string;
  readonly fetchedAt: string;
  readonly filters: {
    readonly bbox: QldBbox | null;
    readonly state: AuStateCode | null;
    readonly basin: string | null;
    readonly format: "mesh";
  };
  readonly count: number;
  readonly meshes: readonly SubsurfaceMeshItem[];
  readonly attribution: string;
  readonly license: string;
}

export type AuGeologyResponse = AuGeologyGeoJsonResponse | AuGeologyMeshResponse;

export interface AuAquifersGeoJsonResponse {
  readonly type: "FeatureCollection";
  readonly mode: "live" | "fallback";
  readonly source: string;
  readonly fetchedAt: string;
  readonly filters: {
    readonly bbox: QldBbox | null;
    readonly basin: string | null;
    readonly format: "geojson";
  };
  readonly count: number;
  readonly features: readonly SubsurfaceGeoJsonFeature[];
  readonly attribution: string;
  readonly license: string;
}

export interface AuAquifersMeshResponse {
  readonly format: "mesh";
  readonly mode: "live" | "fallback";
  readonly source: string;
  readonly fetchedAt: string;
  readonly filters: {
    readonly bbox: QldBbox | null;
    readonly basin: string | null;
    readonly format: "mesh";
  };
  readonly count: number;
  readonly meshes: readonly SubsurfaceMeshItem[];
  readonly attribution: string;
  readonly license: string;
}

export type AuAquifersResponse = AuAquifersGeoJsonResponse | AuAquifersMeshResponse;

export interface AuGeologyQuery {
  readonly bbox: QldBbox | null;
  readonly state: AuStateCode | null;
  readonly basin: string | null;
  readonly format: SubsurfaceOutputFormat;
}

export interface AuAquifersQuery {
  readonly bbox: QldBbox | null;
  readonly basin: string | null;
  readonly format: SubsurfaceOutputFormat;
}

function computeRingBboxAndCentroid(ring: readonly LonLat[]): {
  readonly bbox: QldBbox;
  readonly centroid: LonLat;
} {
  let west = Number.POSITIVE_INFINITY;
  let south = Number.POSITIVE_INFINITY;
  let east = Number.NEGATIVE_INFINITY;
  let north = Number.NEGATIVE_INFINITY;
  let sumLon = 0;
  let sumLat = 0;
  const openLen =
    ring.length > 1 &&
    ring[0]![0] === ring[ring.length - 1]![0] &&
    ring[0]![1] === ring[ring.length - 1]![1]
      ? ring.length - 1
      : ring.length;

  for (let i = 0; i < openLen; i += 1) {
    const [lon, lat] = ring[i]!;
    if (lon < west) west = lon;
    if (lon > east) east = lon;
    if (lat < south) south = lat;
    if (lat > north) north = lat;
    sumLon += lon;
    sumLat += lat;
  }
  const denom = Math.max(1, openLen);
  return {
    bbox: [
      Number(west.toFixed(4)),
      Number(south.toFixed(4)),
      Number(east.toFixed(4)),
      Number(north.toFixed(4)),
    ],
    centroid: [Number((sumLon / denom).toFixed(4)), Number((sumLat / denom).toFixed(4))],
  };
}

function makeGeologyUnit(spec: Omit<AuGeologyUnit, "bbox" | "centroid" | "maxThicknessM" | "source"> & { readonly source?: string }): AuGeologyUnit {
  const { bbox, centroid } = computeRingBboxAndCentroid(spec.ring);
  return {
    ...spec,
    maxThicknessM: Math.abs(spec.baseElevM - spec.topElevM),
    bbox,
    centroid,
    source: spec.source ?? "geoscience-australia-provinces",
  };
}

function makeAquiferUnit(spec: Omit<AuAquiferUnit, "bbox" | "centroid" | "maxThicknessM" | "source"> & { readonly source?: string }): AuAquiferUnit {
  const { bbox, centroid } = computeRingBboxAndCentroid(spec.ring);
  return {
    ...spec,
    maxThicknessM: Math.abs(spec.baseElevM - spec.topElevM),
    bbox,
    centroid,
    source: spec.source ?? "ga-bom-groundwater-explorer",
  };
}

/**
 * Curated public-truth baseline of 13 major Australian geological basins & provinces
 * derived from Geoscience Australia Australian Geological Provinces (CC BY 4.0).
 */
export const CURATED_AU_GEOLOGY_BASINS: readonly AuGeologyUnit[] = [
  makeGeologyUnit({
    id: "au-geol:surat",
    basinCode: "SURAT",
    name: "Surat Basin",
    provinceType: "Sedimentary Basin",
    states: ["QLD", "NSW"],
    jurisdiction: "AU-QLD/NSW",
    age: "Early Jurassic – Early Cretaceous",
    lithology: "Fluvio-lacustrine quartzose sandstone, siltstone, mudstone, and sub-bituminous coal",
    topElevM: -180,
    baseElevM: -2500,
    color: "#d97706",
    ring: [
      [147.2, -25.1],
      [150.4, -25.3],
      [151.7, -27.2],
      [151.1, -29.4],
      [148.5, -29.8],
      [147.0, -28.0],
      [147.2, -25.1],
    ],
  }),
  makeGeologyUnit({
    id: "au-geol:bowen",
    basinCode: "BOWEN",
    name: "Bowen Basin",
    provinceType: "Foreland Sedimentary Basin",
    states: ["QLD"],
    jurisdiction: "AU-QLD",
    age: "Early Permian – Middle Triassic",
    lithology: "Clastic marine-deltaic sandstone, siltstone, bituminous coal measures, and basal volcanics",
    topElevM: -250,
    baseElevM: -6000,
    color: "#b45309",
    ring: [
      [147.6, -20.3],
      [149.1, -21.0],
      [150.4, -23.6],
      [150.1, -25.3],
      [148.2, -25.2],
      [147.4, -22.8],
      [147.6, -20.3],
    ],
  }),
  makeGeologyUnit({
    id: "au-geol:cooper-eromanga",
    basinCode: "COOPER-EROMANGA",
    name: "Cooper–Eromanga Basin",
    provinceType: "Stacked Intracratonic Basin",
    states: ["QLD", "SA", "NT", "NSW"],
    jurisdiction: "AU-QLD/SA/NT/NSW",
    age: "Late Carboniferous – Cretaceous",
    lithology: "Fluvial sandstone reservoirs, lacustrine shale seals, and Permian–Jurassic coal seams",
    topElevM: -900,
    baseElevM: -4200,
    color: "#ea580c",
    ring: [
      [138.2, -23.4],
      [143.6, -22.6],
      [145.6, -25.8],
      [144.2, -29.6],
      [139.4, -29.5],
      [138.0, -26.4],
      [138.2, -23.4],
    ],
  }),
  makeGeologyUnit({
    id: "au-geol:carnarvon",
    basinCode: "CARNARVON",
    name: "Carnarvon Basin",
    provinceType: "Passive Margin Sedimentary Basin",
    states: ["WA"],
    jurisdiction: "AU-WA",
    age: "Silurian – Cenozoic",
    lithology: "Deltaic siliciclastic sandstone, marine claystone, and shelf carbonates",
    topElevM: -320,
    baseElevM: -7500,
    color: "#0284c7",
    ring: [
      [113.4, -21.5],
      [116.8, -19.9],
      [117.4, -21.8],
      [115.6, -25.6],
      [113.2, -25.8],
      [113.4, -21.5],
    ],
  }),
  makeGeologyUnit({
    id: "au-geol:pilbara-craton",
    basinCode: "PILBARA",
    name: "Pilbara Craton",
    provinceType: "Archean Craton",
    states: ["WA"],
    jurisdiction: "AU-WA",
    age: "Paleoarchean – Neoarchean (3.6–2.5 Ga)",
    lithology: "Granitoid domes, greenstone belts, basaltic volcanics, and banded iron formation",
    topElevM: -50,
    baseElevM: -8500,
    color: "#dc2626",
    ring: [
      [116.7, -20.5],
      [120.8, -20.2],
      [121.4, -22.4],
      [119.5, -23.4],
      [116.6, -22.7],
      [116.7, -20.5],
    ],
  }),
  makeGeologyUnit({
    id: "au-geol:canning",
    basinCode: "CANNING",
    name: "Canning Basin",
    provinceType: "Intracratonic Rift & Sag Basin",
    states: ["WA"],
    jurisdiction: "AU-WA",
    age: "Early Ordovician – Cretaceous",
    lithology: "Reef carbonates, evaporites, marine shale, and glacial-fluvial sandstone",
    topElevM: -200,
    baseElevM: -7000,
    color: "#ca8a04",
    ring: [
      [122.0, -17.0],
      [127.6, -18.2],
      [128.4, -22.4],
      [124.5, -23.1],
      [121.6, -20.4],
      [122.0, -17.0],
    ],
  }),
  makeGeologyUnit({
    id: "au-geol:amadeus",
    basinCode: "AMADEUS",
    name: "Amadeus Basin",
    provinceType: "Intracratonic Sedimentary Basin",
    states: ["NT", "WA"],
    jurisdiction: "AU-NT/WA",
    age: "Neoproterozoic – Late Devonian",
    lithology: "Marine sandstone, dolostone, halite evaporites, and siltstone",
    topElevM: -150,
    baseElevM: -6500,
    color: "#c2410c",
    ring: [
      [128.7, -23.4],
      [135.2, -23.3],
      [135.4, -25.1],
      [131.5, -25.6],
      [128.6, -25.0],
      [128.7, -23.4],
    ],
  }),
  makeGeologyUnit({
    id: "au-geol:otway",
    basinCode: "OTWAY",
    name: "Otway Basin",
    provinceType: "Passive Margin Rift Basin",
    states: ["VIC", "SA", "TAS"],
    jurisdiction: "AU-VIC/SA/TAS",
    age: "Late Jurassic – Cenozoic",
    lithology: "Volcanogenic sandstone, mudstone, marl, and marine limestone",
    topElevM: -220,
    baseElevM: -5800,
    color: "#0d9488",
    ring: [
      [139.6, -37.2],
      [143.8, -37.7],
      [144.1, -39.1],
      [141.0, -38.9],
      [139.5, -38.1],
      [139.6, -37.2],
    ],
  }),
  makeGeologyUnit({
    id: "au-geol:gippsland",
    basinCode: "GIPPSLAND",
    name: "Gippsland Basin",
    provinceType: "Passive Margin Rift Basin",
    states: ["VIC", "TAS"],
    jurisdiction: "AU-VIC/TAS",
    age: "Early Cretaceous – Cenozoic",
    lithology: "Fluvio-deltaic sandstone, brown coal measures, and calcareous marl",
    topElevM: -300,
    baseElevM: -6200,
    color: "#0891b2",
    ring: [
      [146.3, -37.8],
      [149.4, -37.7],
      [149.7, -39.1],
      [147.2, -39.3],
      [146.2, -38.7],
      [146.3, -37.8],
    ],
  }),
  makeGeologyUnit({
    id: "au-geol:sydney-gunnedah",
    basinCode: "SYDNEY-GUNNEDAH",
    name: "Sydney–Gunnedah Basin",
    provinceType: "Foreland Sedimentary Basin",
    states: ["NSW"],
    jurisdiction: "AU-NSW",
    age: "Early Permian – Middle Triassic",
    lithology: "Quartzose Hawkesbury-type sandstone, shale, tuff, and Permian coal measures",
    topElevM: -120,
    baseElevM: -4500,
    color: "#7c3aed",
    ring: [
      [149.6, -30.2],
      [151.4, -30.8],
      [152.1, -33.2],
      [151.2, -35.1],
      [149.7, -34.8],
      [149.3, -32.2],
      [149.6, -30.2],
    ],
  }),
  makeGeologyUnit({
    id: "au-geol:galilee",
    basinCode: "GALILEE",
    name: "Galilee Basin",
    provinceType: "Intracratonic Sedimentary Basin",
    states: ["QLD"],
    jurisdiction: "AU-QLD",
    age: "Late Carboniferous – Middle Triassic",
    lithology: "Fluvial quartz sandstone, mudstone, glacial diamictite, and Permian coal seams",
    topElevM: -280,
    baseElevM: -3100,
    color: "#a16207",
    ring: [
      [143.4, -20.5],
      [146.8, -20.8],
      [147.1, -24.8],
      [144.8, -25.3],
      [143.1, -23.0],
      [143.4, -20.5],
    ],
  }),
  makeGeologyUnit({
    id: "au-geol:perth",
    basinCode: "PERTH",
    name: "Perth Basin",
    provinceType: "Passive Margin Rift Basin",
    states: ["WA"],
    jurisdiction: "AU-WA",
    age: "Permian – Cenozoic",
    lithology: "Rift siliciclastic sandstone, marine shale, and coastal limestone",
    topElevM: -140,
    baseElevM: -7200,
    color: "#2563eb",
    ring: [
      [114.7, -27.7],
      [116.1, -28.0],
      [116.3, -33.8],
      [115.2, -34.3],
      [114.6, -31.5],
      [114.7, -27.7],
    ],
  }),
  makeGeologyUnit({
    id: "au-geol:beetaloo-mcarthur",
    basinCode: "BEETALOO-MCARTHUR",
    name: "Beetaloo / McArthur Basin",
    provinceType: "Proterozoic Intracratonic Basin",
    states: ["NT"],
    jurisdiction: "AU-NT",
    age: "Mesoproterozoic (1.8–1.3 Ga)",
    lithology: "Organic-rich marine shale, siltstone, quartz sandstone, and stromatolitic dolostone",
    topElevM: -400,
    baseElevM: -5000,
    color: "#9333ea",
    ring: [
      [132.7, -14.8],
      [136.4, -15.1],
      [136.7, -18.1],
      [133.5, -18.4],
      [132.5, -16.8],
      [132.7, -14.8],
    ],
  }),
];

/**
 * Curated public-truth baseline of 9 major Australian groundwater aquifers & Great Artesian Basin
 * hydrostratigraphic units (Geoscience Australia & Bureau of Meteorology, CC BY 4.0).
 */
export const CURATED_AU_AQUIFERS: readonly AuAquiferUnit[] = [
  makeAquiferUnit({
    id: "au-aq:gab-cadna-owie-hooray",
    basinCode: "GAB",
    basinName: "Great Artesian Basin",
    basinAliases: ["GAB", "Great Artesian Basin", "Eromanga", "Surat"],
    name: "Cadna-owie–Hooray Aquifer",
    states: ["QLD", "SA", "NSW", "NT"],
    jurisdiction: "AU-QLD/SA/NSW/NT",
    age: "Late Jurassic – Early Cretaceous",
    lithology: "Confined artesian quartzose sandstone and siltstone",
    topElevM: -650,
    baseElevM: -1150,
    salinityClass: "Fresh to Brackish (500-1,500 mg/L TDS)",
    confinement: "confined",
    color: "#0284c7",
    ring: [
      [137.8, -21.2],
      [146.5, -21.5],
      [150.2, -26.5],
      [148.5, -30.2],
      [139.0, -30.0],
      [136.8, -25.8],
      [137.8, -21.2],
    ],
  }),
  makeAquiferUnit({
    id: "au-aq:gab-hutton",
    basinCode: "GAB",
    basinName: "Great Artesian Basin",
    basinAliases: ["GAB", "Great Artesian Basin", "Surat", "Eromanga"],
    name: "Hutton Sandstone Aquifer",
    states: ["QLD", "SA", "NSW"],
    jurisdiction: "AU-QLD/SA/NSW",
    age: "Early – Middle Jurassic",
    lithology: "Confined braided-fluvial quartzose sandstone with minor siltstone interbeds",
    topElevM: -1150,
    baseElevM: -1550,
    salinityClass: "Fresh to Brackish (400-1,200 mg/L TDS)",
    confinement: "confined",
    color: "#0369a1",
    ring: [
      [140.0, -23.0],
      [149.8, -24.2],
      [151.0, -28.2],
      [148.0, -29.8],
      [140.5, -29.0],
      [139.4, -26.0],
      [140.0, -23.0],
    ],
  }),
  makeAquiferUnit({
    id: "au-aq:gab-precipice",
    basinCode: "GAB",
    basinName: "Great Artesian Basin",
    basinAliases: ["GAB", "Great Artesian Basin", "Surat"],
    name: "Precipice Sandstone Aquifer",
    states: ["QLD"],
    jurisdiction: "AU-QLD",
    age: "Early Jurassic",
    lithology: "High-permeability basal braided-river quartz sandstone",
    topElevM: -1550,
    baseElevM: -1850,
    salinityClass: "Fresh (<500 mg/L TDS)",
    confinement: "confined",
    color: "#1d4ed8",
    ring: [
      [147.6, -25.0],
      [150.4, -25.4],
      [151.2, -27.5],
      [149.8, -28.6],
      [147.5, -27.8],
      [147.6, -25.0],
    ],
  }),
  makeAquiferUnit({
    id: "au-aq:gab-walloon",
    basinCode: "GAB",
    basinName: "Great Artesian Basin",
    basinAliases: ["GAB", "Great Artesian Basin", "Surat", "Clarence-Moreton"],
    name: "Walloon Coal Measures",
    states: ["QLD", "NSW"],
    jurisdiction: "AU-QLD/NSW",
    age: "Middle Jurassic",
    lithology: "Interbedded lithic sandstone, mudstone, siltstone, and coal seams",
    topElevM: -280,
    baseElevM: -680,
    salinityClass: "Brackish (1,500-5,000 mg/L TDS)",
    confinement: "semi-confined",
    color: "#4338ca",
    ring: [
      [148.2, -25.6],
      [152.2, -26.6],
      [152.6, -29.2],
      [150.2, -29.6],
      [148.0, -27.9],
      [148.2, -25.6],
    ],
  }),
  makeAquiferUnit({
    id: "au-aq:condamine-alluvium",
    basinCode: "MURRAY-DARLING",
    basinName: "Murray–Darling / Condamine",
    basinAliases: ["Murray-Darling", "Condamine", "Darling Downs", "Surat"],
    name: "Condamine Alluvium",
    states: ["QLD"],
    jurisdiction: "AU-QLD",
    age: "Neogene – Quaternary",
    lithology: "Unconfined fluvial sand, gravel, silt, and clay paleochannel deposits",
    topElevM: -15,
    baseElevM: -120,
    salinityClass: "Fresh to Marginal (300-1,000 mg/L TDS)",
    confinement: "unconfined",
    color: "#06b6d4",
    ring: [
      [150.5, -26.7],
      [151.7, -27.0],
      [152.1, -28.2],
      [151.1, -28.3],
      [150.3, -27.4],
      [150.5, -26.7],
    ],
  }),
  makeAquiferUnit({
    id: "au-aq:perth-yarragadee",
    basinCode: "PERTH",
    basinName: "Perth Basin",
    basinAliases: ["Perth", "Perth Basin", "Yarragadee"],
    name: "Perth Basin Yarragadee Aquifer",
    states: ["WA"],
    jurisdiction: "AU-WA",
    age: "Middle – Late Jurassic",
    lithology: "Multi-layered confined fluvial sandstone and discontinuous shale beds",
    topElevM: -220,
    baseElevM: -1950,
    salinityClass: "Fresh (<500 mg/L TDS)",
    confinement: "confined",
    color: "#2563eb",
    ring: [
      [115.0, -29.2],
      [116.0, -29.5],
      [116.1, -33.7],
      [115.2, -34.1],
      [114.9, -31.8],
      [115.0, -29.2],
    ],
  }),
  makeAquiferUnit({
    id: "au-aq:murray-basin",
    basinCode: "MURRAY",
    basinName: "Murray Basin",
    basinAliases: ["Murray", "Murray Basin", "Murray-Darling"],
    name: "Murray Basin Aquifer System",
    states: ["NSW", "VIC", "SA"],
    jurisdiction: "AU-NSW/VIC/SA",
    age: "Paleogene – Quaternary",
    lithology: "Renmark Group sands, Murray Group limestone, and Pliocene Loxton–Parilla sands",
    topElevM: -30,
    baseElevM: -420,
    salinityClass: "Brackish to Saline (1,500-14,000 mg/L TDS)",
    confinement: "semi-confined",
    color: "#0ea5e9",
    ring: [
      [139.4, -33.2],
      [145.8, -33.0],
      [146.4, -36.4],
      [141.2, -36.8],
      [139.2, -35.4],
      [139.4, -33.2],
    ],
  }),
  makeAquiferUnit({
    id: "au-aq:hamersley-pilbara",
    basinCode: "PILBARA",
    basinName: "Pilbara / Hamersley",
    basinAliases: ["Pilbara", "Hamersley", "Hamersley Basin"],
    name: "Hamersley Basin Fractured Rock Aquifer",
    states: ["WA"],
    jurisdiction: "AU-WA",
    age: "Neoarchean – Paleoproterozoic & Cenozoic",
    lithology: "Fractured Wittenoom Dolomite, basalt, banded iron formation, and valley-fill calcrete",
    topElevM: -25,
    baseElevM: -280,
    salinityClass: "Fresh to Marginal (400-1,500 mg/L TDS)",
    confinement: "unconfined",
    color: "#14b8a6",
    ring: [
      [116.6, -21.2],
      [120.4, -21.5],
      [120.5, -23.3],
      [117.6, -23.4],
      [116.5, -22.3],
      [116.6, -21.2],
    ],
  }),
  makeAquiferUnit({
    id: "au-aq:daly-basin",
    basinCode: "DALY",
    basinName: "Daly Basin",
    basinAliases: ["Daly", "Daly Basin"],
    name: "Daly Basin Karstic Carbonate Aquifer",
    states: ["NT"],
    jurisdiction: "AU-NT",
    age: "Cambrian",
    lithology: "Karstic Tindall Limestone and Oolloo Dolostone carbonate aquifers",
    topElevM: -20,
    baseElevM: -340,
    salinityClass: "Fresh (<500 mg/L TDS)",
    confinement: "unconfined",
    color: "#10b981",
    ring: [
      [130.6, -13.6],
      [132.5, -13.9],
      [133.2, -15.3],
      [131.6, -15.6],
      [130.4, -14.6],
      [130.6, -13.6],
    ],
  }),
];

function bboxIntersects(a: QldBbox, b: QldBbox): boolean {
  return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
}

function parseOutputFormat(raw: string | null): SubsurfaceOutputFormat {
  if (raw === null) {
    return "geojson";
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === "geojson" || normalized === "mesh") {
    return normalized;
  }
  throw new RangeError("format must be 'geojson' or 'mesh'");
}

function parseStateFilter(raw: string | null): AuStateCode | null {
  if (raw === null) {
    return null;
  }
  const normalized = raw.trim().toUpperCase().replace(/^AU-/, "");
  if (!VALID_AU_STATES.has(normalized)) {
    throw new RangeError("state must be a valid Australian state/territory code (QLD, NSW, VIC, SA, WA, TAS, NT, ACT)");
  }
  return normalized as AuStateCode;
}

function parseBasinFilter(raw: string | null): string | null {
  if (raw === null) {
    return null;
  }
  const trimmed = raw.trim();
  if (!SAFE_FILTER_TOKEN_RE.test(trimmed)) {
    throw new RangeError("Invalid basin filter value");
  }
  return trimmed;
}

export function parseAuGeologyQuery(url: URL): AuGeologyQuery {
  return {
    bbox: parseStrictBbox(url.searchParams.get("bbox")),
    state: parseStateFilter(url.searchParams.get("state")),
    basin: parseBasinFilter(url.searchParams.get("basin")),
    format: parseOutputFormat(url.searchParams.get("format")),
  };
}

export function parseAuAquifersQuery(url: URL): AuAquifersQuery {
  return {
    bbox: parseStrictBbox(url.searchParams.get("bbox")),
    basin: parseBasinFilter(url.searchParams.get("basin")),
    format: parseOutputFormat(url.searchParams.get("format")),
  };
}

function signedArea2D(pts: readonly LonLat[]): number {
  let area2 = 0;
  for (let i = 0; i < pts.length; i += 1) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    area2 += a[0] * b[1] - b[0] * a[1];
  }
  return area2 * 0.5;
}

function cross2D(a: LonLat, b: LonLat, c: LonLat): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function pointInTriangle2D(p: LonLat, a: LonLat, b: LonLat, c: LonLat): boolean {
  const c1 = cross2D(a, b, p);
  const c2 = cross2D(b, c, p);
  const c3 = cross2D(c, a, p);
  return c1 >= -1e-12 && c2 >= -1e-12 && c3 >= -1e-12;
}

/**
 * Pure-TS ear-clipping triangulator turning a closed WGS84 polygon ring into an
 * indexed 3D geographic surface mesh at elevM (negative metres for subsurface horizons),
 * directly consumable by PACT Globe SDK setSurfaceMesh().
 */
export function triangulatePolygonToSurfaceMesh(
  id: string,
  ring: readonly LonLat[],
  elevM: number,
  properties: Readonly<Record<string, unknown>>,
): SubsurfaceMeshItem {
  // Strip closing duplicate vertex if present
  const open: LonLat[] = [];
  for (let i = 0; i < ring.length; i += 1) {
    const pt = ring[i]!;
    if (i === ring.length - 1 && open.length > 0 && pt[0] === open[0]![0] && pt[1] === open[0]![1]) {
      break;
    }
    const prev = open[open.length - 1];
    if (prev && prev[0] === pt[0] && prev[1] === pt[1]) {
      continue;
    }
    open.push(pt);
  }

  // Ensure CCW orientation for consistent upward-facing normals
  if (signedArea2D(open) < 0) {
    open.reverse();
  }

  const safeElev = Number.isFinite(elevM) ? elevM : -100;
  const vertices: LonLatElev[] = open.map(([lon, lat]) => [lon, lat, safeElev]);

  const indices: number[] = [];
  if (open.length < 3) {
    return { id, vertices, indices, properties };
  }

  const remaining = open.map((_, idx) => idx);
  let guard = open.length * open.length + 16;

  while (remaining.length > 3 && guard > 0) {
    guard -= 1;
    let clipped = false;
    const len = remaining.length;

    for (let i = 0; i < len; i += 1) {
      const iPrev = remaining[(i + len - 1) % len]!;
      const iCurr = remaining[i]!;
      const iNext = remaining[(i + 1) % len]!;
      const a = open[iPrev]!;
      const b = open[iCurr]!;
      const c = open[iNext]!;

      if (cross2D(a, b, c) <= 1e-12) {
        continue;
      }

      let containsOther = false;
      for (let j = 0; j < len; j += 1) {
        const candidateIdx = remaining[j]!;
        if (candidateIdx === iPrev || candidateIdx === iCurr || candidateIdx === iNext) {
          continue;
        }
        if (pointInTriangle2D(open[candidateIdx]!, a, b, c)) {
          containsOther = true;
          break;
        }
      }
      if (!containsOther) {
        indices.push(iPrev, iCurr, iNext);
        remaining.splice(i, 1);
        clipped = true;
        break;
      }
    }

    if (!clipped) {
      // Degenerate/collinear fallback fan from first remaining vertex
      const root = remaining[0]!;
      for (let k = 1; k < remaining.length - 1; k += 1) {
        indices.push(root, remaining[k]!, remaining[k + 1]!);
      }
      remaining.length = 0;
      break;
    }
  }

  if (remaining.length === 3) {
    indices.push(remaining[0]!, remaining[1]!, remaining[2]!);
  }

  return { id, vertices, indices, properties };
}

function cleanText(raw: unknown, maxLen: number): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const s = raw.replace(CONTROL_CHARS_RE, " ").replace(/\s+/g, " ").trim();
  return s.length > 0 ? s.slice(0, maxLen) : null;
}

function extractExteriorRing(geometry: unknown): readonly LonLat[] | null {
  if (!geometry || typeof geometry !== "object" || Array.isArray(geometry)) {
    return null;
  }
  const g = geometry as Record<string, unknown>;
  const type = g["type"];
  const coords = g["coordinates"];
  if (!Array.isArray(coords)) {
    return null;
  }
  let rawRing: unknown[] | null = null;
  if (type === "Polygon" && Array.isArray(coords[0])) {
    rawRing = coords[0] as unknown[];
  } else if (type === "MultiPolygon" && Array.isArray(coords[0]) && Array.isArray(coords[0][0])) {
    rawRing = coords[0][0] as unknown[];
  }
  if (!rawRing || rawRing.length < 4) {
    return null;
  }

  const out: LonLat[] = [];
  const step = Math.max(1, Math.floor(rawRing.length / 48));
  for (let i = 0; i < rawRing.length && out.length < 64; i += step) {
    const pt = rawRing[i];
    if (!Array.isArray(pt) || typeof pt[0] !== "number" || typeof pt[1] !== "number") {
      continue;
    }
    const lon = pt[0];
    const lat = pt[1];
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || lon < 105 || lon > 160 || lat < -46 || lat > -8) {
      continue;
    }
    out.push([Number(lon.toFixed(4)), Number(lat.toFixed(4))]);
  }
  if (out.length < 3) {
    return null;
  }
  const first = out[0]!;
  const last = out[out.length - 1]!;
  if (first[0] !== last[0] || first[1] !== last[1]) {
    out.push([first[0], first[1]]);
  }
  return out.length >= 4 ? out : null;
}

/**
 * Merges live Geoscience Australia GeoJSON geological province features onto the
 * curated baseline (preserving negative subsurface top/base elevations & metadata).
 */
export function mergeLiveGaGeologyGeoJson(
  payload: unknown,
  baseline: readonly AuGeologyUnit[] = CURATED_AU_GEOLOGY_BASINS,
): { readonly enriched: boolean; readonly units: readonly AuGeologyUnit[] } {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { enriched: false, units: baseline };
  }
  const root = payload as Record<string, unknown>;
  if ("error" in root && root["error"]) {
    throw new Error("Geoscience Australia geology service returned an error payload");
  }
  const features = root["features"];
  if (!Array.isArray(features) || features.length === 0) {
    return { enriched: false, units: baseline };
  }

  const byNormName = new Map<string, { readonly ring: readonly LonLat[]; readonly age: string | null }>();
  for (const feat of features) {
    if (!feat || typeof feat !== "object" || Array.isArray(feat)) {
      continue;
    }
    const rec = feat as Record<string, unknown>;
    const props = rec["properties"];
    if (!props || typeof props !== "object" || Array.isArray(props)) {
      continue;
    }
    const p = props as Record<string, unknown>;
    const rawName = cleanText(p["PROVINCE_NAME"] ?? p["NAME"] ?? p["name"], 120);
    const ring = extractExteriorRing(rec["geometry"]);
    if (!rawName || !ring) {
      continue;
    }
    const age = cleanText(p["AGE"] ?? p["age"], 80);
    byNormName.set(rawName.toLowerCase(), { ring, age });
  }

  if (byNormName.size === 0) {
    return { enriched: false, units: baseline };
  }

  const merged = baseline.map((unit) => {
    const lowerName = unit.name.toLowerCase();
    const lowerCode = unit.basinCode.toLowerCase();
    let hit: { readonly ring: readonly LonLat[]; readonly age: string | null } | undefined;
    for (const [k, v] of byNormName.entries()) {
      if (k.includes(lowerName) || lowerName.includes(k) || k.includes(lowerCode)) {
        hit = v;
        break;
      }
    }
    if (!hit) {
      return unit;
    }
    const { bbox, centroid } = computeRingBboxAndCentroid(hit.ring);
    return {
      ...unit,
      age: hit.age ?? unit.age,
      ring: hit.ring,
      bbox,
      centroid,
      source: "geoscience-australia-wfs-live",
    };
  });

  return { enriched: true, units: merged };
}

/**
 * Merges live GA/BOM hydrogeology GeoJSON features onto the curated aquifer baseline.
 */
export function mergeLiveGaAquifersGeoJson(
  payload: unknown,
  baseline: readonly AuAquiferUnit[] = CURATED_AU_AQUIFERS,
): { readonly enriched: boolean; readonly units: readonly AuAquiferUnit[] } {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { enriched: false, units: baseline };
  }
  const root = payload as Record<string, unknown>;
  if ("error" in root && root["error"]) {
    throw new Error("Geoscience Australia aquifers service returned an error payload");
  }
  const features = root["features"];
  if (!Array.isArray(features) || features.length === 0) {
    return { enriched: false, units: baseline };
  }

  const byNormName = new Map<string, readonly LonLat[]>();
  for (const feat of features) {
    if (!feat || typeof feat !== "object" || Array.isArray(feat)) {
      continue;
    }
    const rec = feat as Record<string, unknown>;
    const props = rec["properties"];
    if (!props || typeof props !== "object" || Array.isArray(props)) {
      continue;
    }
    const p = props as Record<string, unknown>;
    const rawName = cleanText(
      p["AQUIFER_NAME"] ?? p["HYDROSTRATIGRAPHIC_UNIT"] ?? p["UNIT_NAME"] ?? p["NAME"] ?? p["name"],
      120,
    );
    const ring = extractExteriorRing(rec["geometry"]);
    if (!rawName || !ring) {
      continue;
    }
    byNormName.set(rawName.toLowerCase(), ring);
  }

  if (byNormName.size === 0) {
    return { enriched: false, units: baseline };
  }

  const merged = baseline.map((unit) => {
    const lowerName = unit.name.toLowerCase();
    const shortToken = lowerName.split(" ")[0] ?? lowerName;
    let hitRing: readonly LonLat[] | undefined;
    for (const [k, v] of byNormName.entries()) {
      if (k.includes(lowerName) || lowerName.includes(k) || (shortToken.length >= 5 && k.includes(shortToken))) {
        hitRing = v;
        break;
      }
    }
    if (!hitRing) {
      return unit;
    }
    const { bbox, centroid } = computeRingBboxAndCentroid(hitRing);
    return {
      ...unit,
      ring: hitRing,
      bbox,
      centroid,
      source: "ga-bom-groundwater-live",
    };
  });

  return { enriched: true, units: merged };
}

export function filterAuGeologyUnits(
  units: readonly AuGeologyUnit[],
  query: Pick<AuGeologyQuery, "bbox" | "state" | "basin">,
): readonly AuGeologyUnit[] {
  const basinNeedle = query.basin ? query.basin.toLowerCase() : null;
  return units.filter((u) => {
    if (query.bbox && !bboxIntersects(u.bbox, query.bbox)) {
      return false;
    }
    if (query.state && !u.states.includes(query.state)) {
      return false;
    }
    if (basinNeedle) {
      const hay = `${u.id} ${u.basinCode} ${u.name}`.toLowerCase();
      if (!hay.includes(basinNeedle)) {
        return false;
      }
    }
    return true;
  });
}

export function filterAuAquiferUnits(
  units: readonly AuAquiferUnit[],
  query: Pick<AuAquifersQuery, "bbox" | "basin">,
): readonly AuAquiferUnit[] {
  const basinNeedle = query.basin ? query.basin.toLowerCase() : null;
  return units.filter((u) => {
    if (query.bbox && !bboxIntersects(u.bbox, query.bbox)) {
      return false;
    }
    if (basinNeedle) {
      const hay = `${u.id} ${u.basinCode} ${u.basinName} ${u.basinAliases.join(" ")} ${u.name}`.toLowerCase();
      if (!hay.includes(basinNeedle)) {
        return false;
      }
    }
    return true;
  });
}

function geologyUnitProperties(u: AuGeologyUnit): Readonly<Record<string, unknown>> {
  return {
    id: u.id,
    basinCode: u.basinCode,
    name: u.name,
    provinceType: u.provinceType,
    states: u.states,
    jurisdiction: u.jurisdiction,
    age: u.age,
    lithology: u.lithology,
    topElevM: u.topElevM,
    baseElevM: u.baseElevM,
    maxThicknessM: u.maxThicknessM,
    color: u.color,
    centroid: u.centroid,
    bbox: u.bbox,
    source: u.source,
  };
}

function aquiferUnitProperties(u: AuAquiferUnit): Readonly<Record<string, unknown>> {
  return {
    id: u.id,
    basinCode: u.basinCode,
    basinName: u.basinName,
    name: u.name,
    states: u.states,
    jurisdiction: u.jurisdiction,
    age: u.age,
    lithology: u.lithology,
    topElevM: u.topElevM,
    baseElevM: u.baseElevM,
    maxThicknessM: u.maxThicknessM,
    salinityClass: u.salinityClass,
    confinement: u.confinement,
    color: u.color,
    centroid: u.centroid,
    bbox: u.bbox,
    source: u.source,
  };
}

export function buildAuGeologyResponse(
  units: readonly AuGeologyUnit[],
  query: AuGeologyQuery,
  mode: "live" | "fallback",
  fetchedAt = new Date().toISOString(),
): AuGeologyResponse {
  const filtered = filterAuGeologyUnits(units, query);
  const source = mode === "live" ? "geoscience-australia-provinces-live" : "geoscience-australia-provinces-baseline";

  if (query.format === "mesh") {
    const meshes = filtered.map((u) =>
      triangulatePolygonToSurfaceMesh(u.id, u.ring, u.topElevM, geologyUnitProperties(u)),
    );
    return {
      format: "mesh",
      mode,
      source,
      fetchedAt,
      filters: {
        bbox: query.bbox,
        state: query.state,
        basin: query.basin,
        format: "mesh",
      },
      count: meshes.length,
      meshes,
      attribution: AU_GEOLOGY_ATTRIBUTION,
      license: AU_GEOLOGY_LICENSE,
    };
  }

  const features: SubsurfaceGeoJsonFeature[] = filtered.map((u) => ({
    type: "Feature",
    id: u.id,
    geometry: {
      type: "Polygon",
      coordinates: [u.ring],
    },
    properties: geologyUnitProperties(u),
  }));

  return {
    type: "FeatureCollection",
    mode,
    source,
    fetchedAt,
    filters: {
      bbox: query.bbox,
      state: query.state,
      basin: query.basin,
      format: "geojson",
    },
    count: features.length,
    features,
    attribution: AU_GEOLOGY_ATTRIBUTION,
    license: AU_GEOLOGY_LICENSE,
  };
}

export function buildAuAquifersResponse(
  units: readonly AuAquiferUnit[],
  query: AuAquifersQuery,
  mode: "live" | "fallback",
  fetchedAt = new Date().toISOString(),
): AuAquifersResponse {
  const filtered = filterAuAquiferUnits(units, query);
  const source = mode === "live" ? "ga-bom-groundwater-live" : "ga-bom-groundwater-baseline";

  if (query.format === "mesh") {
    const meshes = filtered.map((u) =>
      triangulatePolygonToSurfaceMesh(u.id, u.ring, u.topElevM, aquiferUnitProperties(u)),
    );
    return {
      format: "mesh",
      mode,
      source,
      fetchedAt,
      filters: {
        bbox: query.bbox,
        basin: query.basin,
        format: "mesh",
      },
      count: meshes.length,
      meshes,
      attribution: AU_AQUIFERS_ATTRIBUTION,
      license: AU_AQUIFERS_LICENSE,
    };
  }

  const features: SubsurfaceGeoJsonFeature[] = filtered.map((u) => ({
    type: "Feature",
    id: u.id,
    geometry: {
      type: "Polygon",
      coordinates: [u.ring],
    },
    properties: aquiferUnitProperties(u),
  }));

  return {
    type: "FeatureCollection",
    mode,
    source,
    fetchedAt,
    filters: {
      bbox: query.bbox,
      basin: query.basin,
      format: "geojson",
    },
    count: features.length,
    features,
    attribution: AU_AQUIFERS_ATTRIBUTION,
    license: AU_AQUIFERS_LICENSE,
  };
}
