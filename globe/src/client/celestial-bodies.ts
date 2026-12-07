/**
 * Pure ES2022 celestial planetary body definitions (Earth, Moon, Mars) for PACT Globe (4D).
 * Zero DOM globals, zero teleop imports, zero WS/storage so both browser bundles and
 * Node test suites import this module cleanly.
 *
 * All planetary raster endpoints are verified public WebMercator (EPSG:3857) XYZ services
 * returning HTTP 200 PNG tiles with Access-Control-Allow-Origin: * on a single explicit
 * HTTPS origin allow-listed in default PACT_IMAGERY_ORIGINS.
 */
import type { ProjectedNode4D } from "../ports/epistemic-graph.js";
import type { GlobeGraphApiResponse, GraphEdgeEntry, GraphMetaEntry } from "./map-helpers.js";

export type CelestialBodyId = "earth" | "moon" | "mars";

export const CELESTIAL_BODIES: readonly CelestialBodyId[] = ["earth", "moon", "mars"];

export const CELESTIAL_IMAGERY_ORIGIN = "https://cartocdn-gusc.global.ssl.fastly.net";
export const MOON_OPM_TILE_URL =
  "https://cartocdn-gusc.global.ssl.fastly.net/opmbuilder/api/v1/map/named/opm-moon-basemap-v0-1/all/{z}/{x}/{y}.png";
export const MARS_OPM_TILE_URL =
  "https://cartocdn-gusc.global.ssl.fastly.net/opmbuilder/api/v1/map/named/opm-mars-basemap-v0-2/all/{z}/{x}/{y}.png";

export const CELESTIAL_SURFACE_SOURCE_PREFIX = "pact-celestial-surface";
export const CELESTIAL_SURFACE_LAYER_PREFIX = "pact-celestial-surface-layer";

export function getCelestialSurfaceSourceId(body: Exclude<CelestialBodyId, "earth">): string {
  return `${CELESTIAL_SURFACE_SOURCE_PREFIX}-${body}`;
}

export function getCelestialSurfaceLayerId(body: Exclude<CelestialBodyId, "earth">): string {
  return `${CELESTIAL_SURFACE_LAYER_PREFIX}-${body}`;
}

export interface CelestialBodySpec {
  readonly id: CelestialBodyId;
  readonly label: string;
  readonly brandTitle: string;
  readonly badgeLabel: string;
  readonly tileUrl: string | null;
  readonly attribution: string;
  readonly maxzoom: number;
  readonly backgroundColor: string;
  readonly defaultCenter: readonly [number, number];
  readonly defaultZoom: number;
  readonly defaultPitch: number;
  readonly searchPlaceholder: string;
}

export const EARTH_BODY_SPEC: CelestialBodySpec = {
  id: "earth",
  label: "Earth",
  brandTitle: "PACT Globe · 4D",
  badgeLabel: "REFERENCE",
  tileUrl: null,
  attribution: "OpenFreeMap · NASA GIBS",
  maxzoom: 18,
  backgroundColor: "#050a14",
  defaultCenter: [135, -24],
  defaultZoom: 2.1,
  defaultPitch: 22,
  searchPlaceholder: "Search statutes, standards, axioms, jurisdictions...",
};

export const MOON_BODY_SPEC: CelestialBodySpec = {
  id: "moon",
  label: "Moon",
  brandTitle: "PACT Globe",
  badgeLabel: "MOON",
  tileUrl: MOON_OPM_TILE_URL,
  attribution: "OpenPlanetaryMap · NASA LRO WAC",
  maxzoom: 7,
  backgroundColor: "#02060f",
  defaultCenter: [8, 8],
  defaultZoom: 2.0,
  defaultPitch: 18,
  searchPlaceholder: "Search lunar craters, maria, cislunar PACT sites...",
};

export const MARS_BODY_SPEC: CelestialBodySpec = {
  id: "mars",
  label: "Mars",
  brandTitle: "PACT Globe",
  badgeLabel: "MARS",
  tileUrl: MARS_OPM_TILE_URL,
  attribution: "OpenPlanetaryMap · NASA Viking/MOLA",
  maxzoom: 7,
  backgroundColor: "#080406",
  defaultCenter: [72, -6],
  defaultZoom: 2.0,
  defaultPitch: 18,
  searchPlaceholder: "Search Martian craters, canyons, plains, PACT sites...",
};

const BODY_SPEC_MAP: Readonly<Record<CelestialBodyId, CelestialBodySpec>> = {
  earth: EARTH_BODY_SPEC,
  moon: MOON_BODY_SPEC,
  mars: MARS_BODY_SPEC,
};

const MOON_GROUND_NODES: readonly ProjectedNode4D[] = [
  {
    id: "urn:pact:moon:mare-tranquillitatis",
    x: 23.473,
    y: 0.674,
    z: 3,
    effectiveTimestampMs: Date.UTC(1969, 6, 20, 20, 17, 40),
    placeless: false,
    jurisdiction: "MOON",
    badge: "reference",
    shaderColorHex: "#38bdf8",
    dashedEdge: false,
    epistemicTier: "empirical",
    authorityHq: {
      body: "UN OOSA Outer Space Treaty Art. II Reference",
      city: "Statio Tranquillitatis (0.67°N, 23.47°E)",
      lon: 23.473,
      lat: 0.674,
    },
  },
  {
    id: "urn:pact:moon:shackleton-crater",
    x: 129.78,
    y: -83.5,
    z: 4,
    effectiveTimestampMs: Date.UTC(2020, 9, 13, 0, 0, 0),
    placeless: false,
    jurisdiction: "MOON",
    badge: "reference",
    shaderColorHex: "#10b981",
    dashedEdge: true,
    epistemicTier: "institutional",
    authorityHq: {
      body: "Cislunar South Pole Safety-Zone Reference",
      city: "Shackleton Rim (89.67°S, 129.78°E)",
      lon: 129.78,
      lat: -83.5,
    },
  },
  {
    id: "urn:pact:moon:tycho-crater",
    x: -11.22,
    y: -43.31,
    z: 2,
    effectiveTimestampMs: Date.UTC(1935, 0, 1, 0, 0, 0),
    placeless: false,
    jurisdiction: "MOON",
    badge: "reference",
    shaderColorHex: "#f59e0b",
    dashedEdge: false,
    epistemicTier: "empirical",
    authorityHq: {
      body: "IAU Planetary Nomenclature · Southern Highlands",
      city: "Tycho Crater (43.31°S, 11.22°W)",
      lon: -11.22,
      lat: -43.31,
    },
  },
  {
    id: "urn:pact:moon:copernicus-crater",
    x: -20.08,
    y: 9.62,
    z: 2,
    effectiveTimestampMs: Date.UTC(1935, 0, 1, 0, 0, 0),
    placeless: false,
    jurisdiction: "MOON",
    badge: "reference",
    shaderColorHex: "#38bdf8",
    dashedEdge: false,
    epistemicTier: "empirical",
    authorityHq: {
      body: "IAU Lunar Stratigraphy · Copernican Epoch",
      city: "Copernicus Crater (9.62°N, 20.08°W)",
      lon: -20.08,
      lat: 9.62,
    },
  },
  {
    id: "urn:pact:moon:mare-imbrium",
    x: -15.6,
    y: 32.8,
    z: 3,
    effectiveTimestampMs: Date.UTC(1935, 0, 1, 0, 0, 0),
    placeless: false,
    jurisdiction: "MOON",
    badge: "reference",
    shaderColorHex: "#a78bfa",
    dashedEdge: false,
    epistemicTier: "empirical",
    authorityHq: {
      body: "IAU Planetary Nomenclature · Imbrium Basin",
      city: "Mare Imbrium (32.80°N, 15.60°W)",
      lon: -15.6,
      lat: 32.8,
    },
  },
  {
    id: "urn:pact:moon:oceanus-procellarum",
    x: -57.4,
    y: 18.4,
    z: 2,
    effectiveTimestampMs: Date.UTC(1935, 0, 1, 0, 0, 0),
    placeless: false,
    jurisdiction: "MOON",
    badge: "reference",
    shaderColorHex: "#38bdf8",
    dashedEdge: false,
    epistemicTier: "empirical",
    authorityHq: {
      body: "IAU Planetary Nomenclature · Western Nearside",
      city: "Oceanus Procellarum (18.40°N, 57.40°W)",
      lon: -57.4,
      lat: 18.4,
    },
  },
];

const MOON_AXIOMS: readonly ProjectedNode4D[] = [
  {
    id: "urn:pact:space:outer-space-treaty-1967",
    x: null,
    y: null,
    z: 4,
    effectiveTimestampMs: Date.UTC(1967, 9, 10, 0, 0, 0),
    placeless: true,
    jurisdiction: "UNIVERSAL",
    badge: "axiom",
    shaderColorHex: "#10b981",
    dashedEdge: false,
    epistemicTier: "institutional",
    authorityHq: null,
  },
  {
    id: "urn:pact:space:iau-lunar-coordinate-frame",
    x: null,
    y: null,
    z: 3,
    effectiveTimestampMs: Date.UTC(2009, 0, 1, 0, 0, 0),
    placeless: true,
    jurisdiction: "UNIVERSAL",
    badge: "axiom",
    shaderColorHex: "#38bdf8",
    dashedEdge: false,
    epistemicTier: "empirical",
    authorityHq: null,
  },
];

const MOON_EDGES: readonly GraphEdgeEntry[] = [
  { from: "urn:pact:moon:mare-tranquillitatis", to: "urn:pact:moon:shackleton-crater", dashed: true },
  { from: "urn:pact:moon:mare-tranquillitatis", to: "urn:pact:moon:copernicus-crater", dashed: false },
  { from: "urn:pact:moon:copernicus-crater", to: "urn:pact:moon:mare-imbrium", dashed: false },
  { from: "urn:pact:moon:copernicus-crater", to: "urn:pact:moon:oceanus-procellarum", dashed: false },
  { from: "urn:pact:moon:tycho-crater", to: "urn:pact:moon:shackleton-crater", dashed: true },
  { from: "urn:pact:moon:tycho-crater", to: "urn:pact:moon:copernicus-crater", dashed: false },
];

const MOON_METADATA: Readonly<Record<string, GraphMetaEntry>> = {
  "urn:pact:moon:mare-tranquillitatis": {
    id: "urn:pact:moon:mare-tranquillitatis",
    title: "Mare Tranquillitatis (Apollo 11)",
    kind: "cislunar_landmark",
    summary:
      "First crewed lunar landing site (Statio Tranquillitatis, July 1969; 0.674°N, 23.473°E). Reference lunar heritage-protection datum and cislunar coordinate benchmark under international space-law norms.",
    sourceUrl: "https://www.unoosa.org/oosa/en/ourwork/spacelaw/treaties/introouterspacetreaty.html",
    effectiveAt: "1969-07-20T20:17:40Z",
    dependsOn: ["urn:pact:space:outer-space-treaty-1967"],
  },
  "urn:pact:moon:shackleton-crater": {
    id: "urn:pact:moon:shackleton-crater",
    title: "Shackleton Crater (Lunar South Pole)",
    kind: "cislunar_coordination",
    summary:
      "Permanently shadowed south polar crater (89.67°S, 129.78°E; plotted at WebMercator polar rim) with near-continuous rim illumination and water-ice cold traps. Priority cislunar deconfliction and safety-zone coordination node.",
    sourceUrl: "https://www.nasa.gov/artemis-accords/",
    effectiveAt: "2020-10-13T00:00:00Z",
    dependsOn: ["urn:pact:space:outer-space-treaty-1967"],
  },
  "urn:pact:moon:tycho-crater": {
    id: "urn:pact:moon:tycho-crater",
    title: "Tycho Crater",
    kind: "lunar_landmark",
    summary:
      "Prominent 85 km ray crater in the southern lunar highlands (43.31°S, 11.22°W) with bright ejecta rays spanning over 1,500 km. Key optical navigation and selenodetic tie-point.",
    sourceUrl: "https://planetarynames.wr.usgs.gov/Feature/6175",
    effectiveAt: "1935-01-01T00:00:00Z",
    dependsOn: ["urn:pact:space:iau-lunar-coordinate-frame"],
  },
  "urn:pact:moon:copernicus-crater": {
    id: "urn:pact:moon:copernicus-crater",
    title: "Copernicus Crater",
    kind: "lunar_landmark",
    summary:
      "93 km terraced impact crater (9.62°N, 20.08°W) defining the Copernican geologic period. Primary equatorial landmark for cislunar optical terrain-relative navigation.",
    sourceUrl: "https://planetarynames.wr.usgs.gov/Feature/1297",
    effectiveAt: "1935-01-01T00:00:00Z",
    dependsOn: ["urn:pact:space:iau-lunar-coordinate-frame"],
  },
  "urn:pact:moon:mare-imbrium": {
    id: "urn:pact:moon:mare-imbrium",
    title: "Mare Imbrium",
    kind: "lunar_landmark",
    summary:
      "1,145 km lava-flooded multi-ring impact basin (32.80°N, 15.60°W) bordered by Montes Apenninus and Sinus Iridum. Historical site of Lunokhod 1 and Chang'e 3 surface traverses.",
    sourceUrl: "https://planetarynames.wr.usgs.gov/Feature/3670",
    effectiveAt: "1935-01-01T00:00:00Z",
    dependsOn: ["urn:pact:space:iau-lunar-coordinate-frame"],
  },
  "urn:pact:moon:oceanus-procellarum": {
    id: "urn:pact:moon:oceanus-procellarum",
    title: "Oceanus Procellarum",
    kind: "lunar_landmark",
    summary:
      "Largest lunar mare spanning over 2,500 km across the western nearside (18.40°N, 57.40°W). Reference basaltic plain for Surveyor, Apollo 12, and Chang'e 5 sample-return chronology.",
    sourceUrl: "https://planetarynames.wr.usgs.gov/Feature/4399",
    effectiveAt: "1935-01-01T00:00:00Z",
    dependsOn: ["urn:pact:space:iau-lunar-coordinate-frame"],
  },
  "urn:pact:space:outer-space-treaty-1967": {
    id: "urn:pact:space:outer-space-treaty-1967",
    title: "Outer Space Treaty (1967) — Non-Appropriation & Due Regard",
    kind: "universal_axiom",
    summary:
      "Foundational multilateral treaty establishing that outer space, the Moon, and other celestial bodies are not subject to national appropriation and require due regard and non-interference.",
    sourceUrl: "https://www.unoosa.org/oosa/en/ourwork/spacelaw/treaties/introouterspacetreaty.html",
    effectiveAt: "1967-10-10T00:00:00Z",
    dependsOn: [],
  },
  "urn:pact:space:iau-lunar-coordinate-frame": {
    id: "urn:pact:space:iau-lunar-coordinate-frame",
    title: "IAU Mean Earth / Polar Axis (ME) Lunar Reference Frame",
    kind: "universal_axiom",
    summary:
      "Standard selenodetic reference frame aligning lunar cartography, LRO orbital altimetry, and cislunar PACT spatial coordinates.",
    sourceUrl: "https://planetarynames.wr.usgs.gov/Page/MOON/target",
    effectiveAt: "2009-01-01T00:00:00Z",
    dependsOn: [],
  },
};

const MARS_GROUND_NODES: readonly ProjectedNode4D[] = [
  {
    id: "urn:pact:mars:jezero-crater",
    x: 77.58,
    y: 18.38,
    z: 4,
    effectiveTimestampMs: Date.UTC(2021, 1, 18, 20, 55, 0),
    placeless: false,
    jurisdiction: "MARS",
    badge: "reference",
    shaderColorHex: "#38bdf8",
    dashedEdge: false,
    epistemicTier: "empirical",
    authorityHq: {
      body: "COSPAR Planetary Protection Category IV",
      city: "Jezero Crater Delta (18.38°N, 77.58°E)",
      lon: 77.58,
      lat: 18.38,
    },
  },
  {
    id: "urn:pact:mars:gale-crater",
    x: 137.44,
    y: -4.59,
    z: 3,
    effectiveTimestampMs: Date.UTC(2012, 7, 6, 5, 17, 57),
    placeless: false,
    jurisdiction: "MARS",
    badge: "reference",
    shaderColorHex: "#10b981",
    dashedEdge: false,
    epistemicTier: "empirical",
    authorityHq: {
      body: "COSPAR Planetary Protection Category IV",
      city: "Gale Crater / Aeolis Mons (4.59°S, 137.44°E)",
      lon: 137.44,
      lat: -4.59,
    },
  },
  {
    id: "urn:pact:mars:olympus-mons",
    x: -133.8,
    y: 18.65,
    z: 4,
    effectiveTimestampMs: Date.UTC(1973, 0, 1, 0, 0, 0),
    placeless: false,
    jurisdiction: "MARS",
    badge: "reference",
    shaderColorHex: "#f97316",
    dashedEdge: false,
    epistemicTier: "empirical",
    authorityHq: {
      body: "IAU Planetary Nomenclature · Tharsis Province",
      city: "Olympus Mons Caldera (18.65°N, 133.80°W)",
      lon: -133.8,
      lat: 18.65,
    },
  },
  {
    id: "urn:pact:mars:valles-marineris",
    x: -59.2,
    y: -13.9,
    z: 3,
    effectiveTimestampMs: Date.UTC(1973, 0, 1, 0, 0, 0),
    placeless: false,
    jurisdiction: "MARS",
    badge: "reference",
    shaderColorHex: "#f59e0b",
    dashedEdge: true,
    epistemicTier: "empirical",
    authorityHq: {
      body: "IAU Planetary Nomenclature · Coprates Chasma",
      city: "Valles Marineris (13.90°S, 59.20°W)",
      lon: -59.2,
      lat: -13.9,
    },
  },
  {
    id: "urn:pact:mars:hellas-planitia",
    x: 70.0,
    y: -42.4,
    z: 2,
    effectiveTimestampMs: Date.UTC(1973, 0, 1, 0, 0, 0),
    placeless: false,
    jurisdiction: "MARS",
    badge: "reference",
    shaderColorHex: "#a78bfa",
    dashedEdge: false,
    epistemicTier: "empirical",
    authorityHq: {
      body: "IAU Planetary Nomenclature · Southern Highlands",
      city: "Hellas Impact Basin (42.40°S, 70.00°E)",
      lon: 70.0,
      lat: -42.4,
    },
  },
  {
    id: "urn:pact:mars:arcadia-planitia",
    x: -172.0,
    y: 46.7,
    z: 3,
    effectiveTimestampMs: Date.UTC(1973, 0, 1, 0, 0, 0),
    placeless: false,
    jurisdiction: "MARS",
    badge: "reference",
    shaderColorHex: "#38bdf8",
    dashedEdge: true,
    epistemicTier: "institutional",
    authorityHq: {
      body: "COSPAR Planetary Protection & ISRU Reference",
      city: "Arcadia Planitia (46.70°N, 172.00°W)",
      lon: -172.0,
      lat: 46.7,
    },
  },
];

const MARS_AXIOMS: readonly ProjectedNode4D[] = [
  {
    id: "urn:pact:space:outer-space-treaty-1967",
    x: null,
    y: null,
    z: 4,
    effectiveTimestampMs: Date.UTC(1967, 9, 10, 0, 0, 0),
    placeless: true,
    jurisdiction: "UNIVERSAL",
    badge: "axiom",
    shaderColorHex: "#10b981",
    dashedEdge: false,
    epistemicTier: "institutional",
    authorityHq: null,
  },
  {
    id: "urn:pact:space:cospar-planetary-protection",
    x: null,
    y: null,
    z: 4,
    effectiveTimestampMs: Date.UTC(2021, 5, 1, 0, 0, 0),
    placeless: true,
    jurisdiction: "UNIVERSAL",
    badge: "axiom",
    shaderColorHex: "#f59e0b",
    dashedEdge: false,
    epistemicTier: "institutional",
    authorityHq: null,
  },
];

const MARS_EDGES: readonly GraphEdgeEntry[] = [
  { from: "urn:pact:mars:jezero-crater", to: "urn:pact:mars:gale-crater", dashed: false },
  { from: "urn:pact:mars:jezero-crater", to: "urn:pact:mars:hellas-planitia", dashed: false },
  { from: "urn:pact:mars:gale-crater", to: "urn:pact:mars:arcadia-planitia", dashed: true },
  { from: "urn:pact:mars:arcadia-planitia", to: "urn:pact:mars:olympus-mons", dashed: true },
  { from: "urn:pact:mars:olympus-mons", to: "urn:pact:mars:valles-marineris", dashed: false },
];

const MARS_METADATA: Readonly<Record<string, GraphMetaEntry>> = {
  "urn:pact:mars:jezero-crater": {
    id: "urn:pact:mars:jezero-crater",
    title: "Jezero Crater",
    kind: "martian_landmark",
    summary:
      "45 km ancient river-delta crater (18.38°N, 77.58°E) explored by Perseverance and Ingenuity. Active astrobiology sample-caching and autonomous surface-aerial coordination reference site.",
    sourceUrl: "https://planetarynames.wr.usgs.gov/Feature/14318",
    effectiveAt: "2021-02-18T20:55:00Z",
    dependsOn: ["urn:pact:space:cospar-planetary-protection"],
  },
  "urn:pact:mars:gale-crater": {
    id: "urn:pact:mars:gale-crater",
    title: "Gale Crater (Mount Sharp)",
    kind: "martian_landmark",
    summary:
      "154 km impact crater with 5.5 km layered central peak Aeolis Mons (4.59°S, 137.44°E). Continuous Curiosity rover stratigraphy and Martian meteorological baseline since 2012.",
    sourceUrl: "https://planetarynames.wr.usgs.gov/Feature/2071",
    effectiveAt: "2012-08-06T05:17:57Z",
    dependsOn: ["urn:pact:space:cospar-planetary-protection"],
  },
  "urn:pact:mars:olympus-mons": {
    id: "urn:pact:mars:olympus-mons",
    title: "Olympus Mons",
    kind: "martian_landmark",
    summary:
      "Largest shield volcano in the Solar System (~21.9 km above Mars datum, 600 km wide; 18.65°N, 133.80°W). Primary areodetic elevation extreme and atmospheric-entry reference landmark.",
    sourceUrl: "https://planetarynames.wr.usgs.gov/Feature/4453",
    effectiveAt: "1973-01-01T00:00:00Z",
    dependsOn: ["urn:pact:space:outer-space-treaty-1967"],
  },
  "urn:pact:mars:valles-marineris": {
    id: "urn:pact:mars:valles-marineris",
    title: "Valles Marineris",
    kind: "martian_landmark",
    summary:
      "4,000+ km equatorial tectonic canyon system up to 7 km deep (13.90°S, 59.20°W). Key orbital communications line-of-sight and deep-canyon meteorological reference corridor.",
    sourceUrl: "https://planetarynames.wr.usgs.gov/Feature/6294",
    effectiveAt: "1973-01-01T00:00:00Z",
    dependsOn: ["urn:pact:space:outer-space-treaty-1967"],
  },
  "urn:pact:mars:hellas-planitia": {
    id: "urn:pact:mars:hellas-planitia",
    title: "Hellas Planitia",
    kind: "martian_landmark",
    summary:
      "2,300 km southern impact basin reaching 7.1 km below Mars datum (42.40°S, 70.00°E). Highest surface atmospheric pressure basin on Mars (~11.5 mbar) and global dust-storm nucleation zone.",
    sourceUrl: "https://planetarynames.wr.usgs.gov/Feature/2437",
    effectiveAt: "1973-01-01T00:00:00Z",
    dependsOn: ["urn:pact:space:outer-space-treaty-1967"],
  },
  "urn:pact:mars:arcadia-planitia": {
    id: "urn:pact:mars:arcadia-planitia",
    title: "Arcadia Planitia",
    kind: "martian_coordination",
    summary:
      "Smooth northern volcanic lowland plain (46.70°N, 172.00°W) with radar-detected shallow subsurface water ice sheets. Candidate mid-latitude landing and ISRU coordination zone.",
    sourceUrl: "https://planetarynames.wr.usgs.gov/Feature/349",
    effectiveAt: "1973-01-01T00:00:00Z",
    dependsOn: ["urn:pact:space:cospar-planetary-protection"],
  },
  "urn:pact:space:outer-space-treaty-1967": {
    id: "urn:pact:space:outer-space-treaty-1967",
    title: "Outer Space Treaty (1967) — Non-Appropriation & Due Regard",
    kind: "universal_axiom",
    summary:
      "Foundational multilateral treaty establishing that outer space, the Moon, and other celestial bodies are not subject to national appropriation and require due regard and non-interference.",
    sourceUrl: "https://www.unoosa.org/oosa/en/ourwork/spacelaw/treaties/introouterspacetreaty.html",
    effectiveAt: "1967-10-10T00:00:00Z",
    dependsOn: [],
  },
  "urn:pact:space:cospar-planetary-protection": {
    id: "urn:pact:space:cospar-planetary-protection",
    title: "COSPAR Planetary Protection Policy (Mars Category IV)",
    kind: "universal_axiom",
    summary:
      "International biological contamination control standard governing robotic landers, rovers, Special Regions, and sample-return missions on Mars.",
    sourceUrl: "https://cosparhq.cnes.fr/scientific-structure/panels/panel-on-planetary-protection-ppp/",
    effectiveAt: "2021-06-01T00:00:00Z",
    dependsOn: ["urn:pact:space:outer-space-treaty-1967"],
  },
};

export function isCelestialBodyId(value: unknown): value is CelestialBodyId {
  return value === "earth" || value === "moon" || value === "mars";
}

export function getCelestialBodySpec(body: CelestialBodyId): CelestialBodySpec {
  return BODY_SPEC_MAP[body];
}

/**
 * Earth-only telemetry feeds (aviation ADS-B, Australian NEM energy dispatch, EONET Earth events,
 * and Earth-orbit satellite tracks) are strictly suppressed on non-Earth planetary bodies.
 */
export function isEarthOnlyTelemetryAllowed(body: CelestialBodyId): boolean {
  return body === "earth";
}

/**
 * Builds a self-contained MapLibre v8 style specification for Moon or Mars using verified
 * public WebMercator XYZ tiles over a deep-space backdrop with zero external font/sprite requests.
 */
export function buildCelestialMapStyle(
  body: Exclude<CelestialBodyId, "earth">,
  projection: "globe" | "mercator" = "globe",
): Record<string, unknown> {
  const spec = BODY_SPEC_MAP[body];
  const sourceId = getCelestialSurfaceSourceId(body);
  const layerId = getCelestialSurfaceLayerId(body);
  return {
    version: 8,
    name: `PACT Globe · ${spec.label}`,
    projection: { type: projection },
    sources: {
      [sourceId]: {
        type: "raster",
        tiles: [spec.tileUrl],
        tileSize: 256,
        maxzoom: spec.maxzoom,
        attribution: spec.attribution,
      },
    },
    layers: [
      {
        id: "pact-celestial-space-bg",
        type: "background",
        paint: { "background-color": spec.backgroundColor },
      },
      {
        id: layerId,
        type: "raster",
        source: sourceId,
        paint: { "raster-fade-duration": 200 },
      },
    ],
  };
}

/**
 * Returns the curated public-MIT planetary landmark pins, reference corridors, and universal
 * space-law axioms for Moon or Mars in the same schema as /api/globe/graph.
 */
export function buildCelestialGraphData(
  body: Exclude<CelestialBodyId, "earth">,
): GlobeGraphApiResponse {
  const isMoon = body === "moon";
  const groundNodes = isMoon ? MOON_GROUND_NODES : MARS_GROUND_NODES;
  const universalAxioms = isMoon ? MOON_AXIOMS : MARS_AXIOMS;
  const edges = isMoon ? MOON_EDGES : MARS_EDGES;
  const metadata = isMoon ? MOON_METADATA : MARS_METADATA;
  return {
    mode: "reference",
    fetchedAt: "2026-12-01T00:00:00.000Z",
    terminology: {
      surfaceName: `PACT Globe · ${isMoon ? "Moon" : "Mars"}`,
      layers: ["PACT Globe (4D)", "Loom (3D)", "Fabric (2D)", "Thread (1D)", "Strand (0D)", "Seam"],
    },
    snapshot: {
      groundNodes,
      universalAxioms,
      visibleNodeCount: groundNodes.length + universalAxioms.length,
      visibleEdgeCount: edges.length,
    },
    edges,
    metadata,
  };
}
