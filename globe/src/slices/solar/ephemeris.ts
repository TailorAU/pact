/**
 * Pure browser-safe NASA JPL Standish J2000 Keplerian ephemeris engine for PACT System (4D).
 * Zero third-party dependencies, zero Node-only imports (safe for esbuild browser bundles).
 *
 * Coordinate frame: Heliocentric J2000 Ecliptic Cartesian (AU)
 *   +X: J2000 Vernal Equinox
 *   +Y: +90 deg ecliptic longitude (prograde CCW viewed from +Z)
 *   +Z: J2000 Ecliptic North Pole
 */

export const AU_KM = 149_597_870.7;
export const SPEED_OF_LIGHT_KMS = 299_792.458;
export const AU_LIGHT_SECONDS = AU_KM / SPEED_OF_LIGHT_KMS;
export const J2000_OBLIQUITY_DEG = 23.43928;

const DEG2RAD = Math.PI / 180;
const TWO_PI = Math.PI * 2;
const J2000_JD = 2451545.0;
const UNIX_EPOCH_JD = 2440587.5;
const MS_PER_DAY = 86_400_000;
const DAYS_PER_CENTURY = 36_525.0;
const GM_SUN_KM3_S2 = 1.32712440018e11;
const GM_EARTH_KM3_S2 = 398_600.4418;
const GM_MARS_KM3_S2 = 42_828.375214;
const GM_JUPITER_KM3_S2 = 126_686_534.0;
const GM_SATURN_KM3_S2 = 37_931_187.0;

export type SolarBodyKind = "star" | "planet" | "dwarf" | "moon" | "spacecraft";
export type PactAutonomyTier = "earth-local" | "cislunar" | "inner-solar" | "deep-space";

export interface SolarRingMetadata {
  readonly innerRadiusMultiplier: number;
  readonly outerRadiusMultiplier: number;
  readonly tiltDeg: number;
  readonly color: string;
  readonly opacity: number;
}

export interface SolarBodyMetadata {
  readonly id: string;
  readonly name: string;
  readonly kind: SolarBodyKind;
  readonly parentId: string | null;
  readonly color: string;
  readonly accentColor: string;
  readonly radiusKm: number;
  readonly hasSurfaceGlobe: boolean;
  readonly hasRings?: boolean;
  readonly rings?: SolarRingMetadata;
  readonly knownMoonCount?: number;
  readonly orbitalPeriodDays: number;
  readonly axialTiltDeg: number;
  readonly summary: string;
}

export interface SolarBodyState {
  readonly id: string;
  readonly name: string;
  readonly kind: SolarBodyKind;
  readonly parentId: string | null;
  readonly xAu: number;
  readonly yAu: number;
  readonly zAu: number;
  readonly parentRelXAu: number | null;
  readonly parentRelYAu: number | null;
  readonly parentRelZAu: number | null;
  readonly parentDistanceKm: number | null;
  readonly heliocentricAu: number;
  readonly earthDistanceAu: number;
  readonly earthDistanceKm: number;
  readonly oneWayLightSeconds: number;
  readonly orbitalSpeedKms: number;
  readonly pactAutonomyTier: PactAutonomyTier;
  readonly hasSurfaceGlobe: boolean;
  readonly phaseFraction?: number;
}

export interface OrbitPathPoint {
  readonly xAu: number;
  readonly yAu: number;
  readonly zAu: number;
}

export interface EclipticUnitVector {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface DeepSkyTarget {
  readonly id: string;
  readonly name: string;
  readonly raDeg: number;
  readonly decDeg: number;
  readonly unitDirEcliptic: EclipticUnitVector;
  readonly constellation: string;
  readonly distanceLabel: string;
  readonly releaseDate: "2026-12-07";
  readonly summary: string;
  readonly nasaGalleryUrl: string;
}

export interface SolarSpaceWeatherSummary {
  readonly kind: "space-weather";
  readonly id: "noaa-swpc";
  readonly mode: "live" | "degraded" | "reference";
  readonly kpIndex: number;
  readonly solarWindKms: number;
  readonly protonDensity: number;
  readonly xrayFluxWm2: number | null;
  readonly xrayClass: string;
  readonly stormScale: string;
  readonly rScale: string;
  readonly fetchedAt: string;
  readonly source: string;
}

interface KeplerianElements {
  readonly a: number;
  readonly aDot: number;
  readonly e: number;
  readonly eDot: number;
  readonly iDeg: number;
  readonly iDot: number;
  readonly lDeg: number;
  readonly lDot: number;
  readonly wBarDeg: number;
  readonly wBarDot: number;
  readonly omegaDeg: number;
  readonly omegaDot: number;
  readonly b?: number;
  readonly c?: number;
  readonly s?: number;
  readonly f?: number;
}

interface PlanetMoonOrbitSpec {
  readonly id: string;
  readonly parentId: "mars" | "jupiter" | "saturn";
  readonly aKm: number;
  readonly e: number;
  readonly periodDays: number;
  readonly l0Deg: number;
  readonly wBarDeg: number;
  readonly localInclinationDeg: number;
  readonly localNodeDeg: number;
  readonly parentGmKm3S2: number;
  readonly planeTiltDeg: number;
  readonly planeNodeDeg: number;
}

interface EscapeSpacecraftSpec {
  readonly id: string;
  readonly epochJd: number;
  readonly r0Au: number;
  readonly vAuPerDay: number;
  readonly speedKms: number;
  readonly eclLonDeg: number;
  readonly eclLatDeg: number;
  readonly trailStartAu: number;
}

interface Vec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export const SOLAR_SYSTEM_BODIES: readonly SolarBodyMetadata[] = [
  {
    id: "sun",
    name: "Sun",
    kind: "star",
    parentId: null,
    color: "#ffbe42",
    accentColor: "#fff2b2",
    radiusKm: 696_340,
    hasSurfaceGlobe: false,
    orbitalPeriodDays: 0,
    axialTiltDeg: 7.25,
    summary: "G2V main-sequence star anchoring the Solar System gravitational frame and heliospheric space weather.",
  },
  {
    id: "mercury",
    name: "Mercury",
    kind: "planet",
    parentId: null,
    color: "#b7b2a8",
    accentColor: "#e2ddd2",
    radiusKm: 2_439.7,
    hasSurfaceGlobe: false,
    knownMoonCount: 0,
    orbitalPeriodDays: 87.969,
    axialTiltDeg: 0.034,
    summary: "Innermost terrestrial planet on a 7 deg inclined, high-eccentricity 88-day orbit.",
  },
  {
    id: "venus",
    name: "Venus",
    kind: "planet",
    parentId: null,
    color: "#e6c387",
    accentColor: "#fff0c8",
    radiusKm: 6_051.8,
    hasSurfaceGlobe: false,
    knownMoonCount: 0,
    orbitalPeriodDays: 224.701,
    axialTiltDeg: 177.36,
    summary: "Super-rotating CO2 cloud-shrouded terrestrial world orbiting near 0.72 AU.",
  },
  {
    id: "earth",
    name: "Earth",
    kind: "planet",
    parentId: null,
    color: "#3b9eff",
    accentColor: "#78e0c8",
    radiusKm: 6_371.0,
    hasSurfaceGlobe: true,
    knownMoonCount: 1,
    orbitalPeriodDays: 365.256,
    axialTiltDeg: 23.439,
    summary: "Home reference frame (1.00 AU) with live 4D epistemic graph, telemetry, and PACT §25 Earth-local teleop.",
  },
  {
    id: "moon",
    name: "Moon",
    kind: "moon",
    parentId: "earth",
    color: "#cfd4dc",
    accentColor: "#f1f5f9",
    radiusKm: 1_737.4,
    hasSurfaceGlobe: true,
    orbitalPeriodDays: 27.32166,
    axialTiltDeg: 6.687,
    summary: "Earth's natural satellite at ~384,400 km (~1.28 s one-way light-time — cislunar PACT autonomy boundary).",
  },
  {
    id: "mars",
    name: "Mars",
    kind: "planet",
    parentId: null,
    color: "#d96b43",
    accentColor: "#f3a37e",
    radiusKm: 3_389.5,
    hasSurfaceGlobe: true,
    knownMoonCount: 2,
    orbitalPeriodDays: 686.98,
    axialTiltDeg: 25.19,
    summary: "Terrestrial world at 1.52 AU with Phobos & Deimos; 3–22 min one-way light-time requires autonomous PACT mandates.",
  },
  {
    id: "phobos",
    name: "Phobos",
    kind: "moon",
    parentId: "mars",
    color: "#a8988d",
    accentColor: "#d3c6bc",
    radiusKm: 11.27,
    hasSurfaceGlobe: false,
    orbitalPeriodDays: 0.31891,
    axialTiltDeg: 0,
    summary: "Innermost Martian moon skimming 6,000 km above Mars every 7h 39m.",
  },
  {
    id: "deimos",
    name: "Deimos",
    kind: "moon",
    parentId: "mars",
    color: "#b9ab9e",
    accentColor: "#dfd4ca",
    radiusKm: 6.2,
    hasSurfaceGlobe: false,
    orbitalPeriodDays: 1.263,
    axialTiltDeg: 0,
    summary: "Outer Martian moon on a near-circular 30.3-hour equatorial orbit.",
  },
  {
    id: "ceres",
    name: "Ceres",
    kind: "dwarf",
    parentId: null,
    color: "#9a968f",
    accentColor: "#cbc6bd",
    radiusKm: 469.7,
    hasSurfaceGlobe: false,
    knownMoonCount: 0,
    orbitalPeriodDays: 1_681.63,
    axialTiltDeg: 4.0,
    summary: "Largest body and dwarf planet in the Main Asteroid Belt at 2.77 AU.",
  },
  {
    id: "jupiter",
    name: "Jupiter",
    kind: "planet",
    parentId: null,
    color: "#d8a878",
    accentColor: "#f2d6b3",
    radiusKm: 69_911,
    hasSurfaceGlobe: false,
    knownMoonCount: 95,
    orbitalPeriodDays: 4_332.59,
    axialTiltDeg: 3.13,
    summary: "Gas giant at 5.20 AU with 95 known moons including the four resonant Galilean worlds (Io, Europa, Ganymede, Callisto).",
  },
  {
    id: "io",
    name: "Io",
    kind: "moon",
    parentId: "jupiter",
    color: "#e8d25a",
    accentColor: "#fff29a",
    radiusKm: 1_821.6,
    hasSurfaceGlobe: false,
    orbitalPeriodDays: 1.76914,
    axialTiltDeg: 0.05,
    summary: "Tidally heated volcanic Galilean moon locked in 1:2:4 Laplace resonance with Europa and Ganymede.",
  },
  {
    id: "europa",
    name: "Europa",
    kind: "moon",
    parentId: "jupiter",
    color: "#d8ceb8",
    accentColor: "#f6efe0",
    radiusKm: 1_560.8,
    hasSurfaceGlobe: false,
    orbitalPeriodDays: 3.55118,
    axialTiltDeg: 0.1,
    summary: "Ice-crusted Galilean moon harbouring a global subsurface saltwater ocean.",
  },
  {
    id: "ganymede",
    name: "Ganymede",
    kind: "moon",
    parentId: "jupiter",
    color: "#afa596",
    accentColor: "#d9d1c5",
    radiusKm: 2_634.1,
    hasSurfaceGlobe: false,
    orbitalPeriodDays: 7.15455,
    axialTiltDeg: 0.2,
    summary: "Largest moon in the Solar System and the only moon with an intrinsic magnetosphere.",
  },
  {
    id: "callisto",
    name: "Callisto",
    kind: "moon",
    parentId: "jupiter",
    color: "#857c73",
    accentColor: "#b5aca2",
    radiusKm: 2_410.3,
    hasSurfaceGlobe: false,
    orbitalPeriodDays: 16.68902,
    axialTiltDeg: 0.2,
    summary: "Outermost Galilean moon with an ancient heavily cratered ice-rock surface outside Jupiter's main radiation belt.",
  },
  {
    id: "saturn",
    name: "Saturn",
    kind: "planet",
    parentId: null,
    color: "#e2c88b",
    accentColor: "#f8e8be",
    radiusKm: 58_232,
    hasSurfaceGlobe: false,
    hasRings: true,
    rings: {
      innerRadiusMultiplier: 1.24,
      outerRadiusMultiplier: 2.33,
      tiltDeg: 26.73,
      color: "#d9c28f",
      opacity: 0.72,
    },
    knownMoonCount: 146,
    orbitalPeriodDays: 10_759.22,
    axialTiltDeg: 26.73,
    summary: "Ringed gas giant at 9.54 AU with 26.7 deg tilted icy rings, 146 known moons, Titan, and cryovolcanic Enceladus.",
  },
  {
    id: "enceladus",
    name: "Enceladus",
    kind: "moon",
    parentId: "saturn",
    color: "#e6f2ff",
    accentColor: "#ffffff",
    radiusKm: 252.1,
    hasSurfaceGlobe: false,
    orbitalPeriodDays: 1.37022,
    axialTiltDeg: 0.02,
    summary: "High-albedo icy Saturnian moon venting south-polar water plumes into Saturn's E ring.",
  },
  {
    id: "titan",
    name: "Titan",
    kind: "moon",
    parentId: "saturn",
    color: "#dca14d",
    accentColor: "#f6c97c",
    radiusKm: 2_574.7,
    hasSurfaceGlobe: false,
    orbitalPeriodDays: 15.94542,
    axialTiltDeg: 0.3,
    summary: "Saturn's largest moon with a dense nitrogen-methane atmosphere and liquid hydrocarbon seas.",
  },
  {
    id: "uranus",
    name: "Uranus",
    kind: "planet",
    parentId: null,
    color: "#7ad7e4",
    accentColor: "#b8f2f9",
    radiusKm: 25_362,
    hasSurfaceGlobe: false,
    hasRings: true,
    rings: {
      innerRadiusMultiplier: 1.55,
      outerRadiusMultiplier: 2.0,
      tiltDeg: 97.77,
      color: "#8edbe6",
      opacity: 0.28,
    },
    knownMoonCount: 28,
    orbitalPeriodDays: 30_688.5,
    axialTiltDeg: 97.77,
    summary: "Sideways-rotating ice giant at 19.19 AU with faint dark rings and 97.8 deg axial obliquity.",
  },
  {
    id: "neptune",
    name: "Neptune",
    kind: "planet",
    parentId: null,
    color: "#3f6df5",
    accentColor: "#89a8ff",
    radiusKm: 24_622,
    hasSurfaceGlobe: false,
    knownMoonCount: 16,
    orbitalPeriodDays: 60_182.0,
    axialTiltDeg: 28.32,
    summary: "Outermost major planet at 30.07 AU (~4.1 hr one-way light-time) driving Kuiper Belt resonances.",
  },
  {
    id: "pluto",
    name: "Pluto",
    kind: "dwarf",
    parentId: null,
    color: "#cdb8a4",
    accentColor: "#ebe0d4",
    radiusKm: 1_188.3,
    hasSurfaceGlobe: false,
    knownMoonCount: 5,
    orbitalPeriodDays: 90_560.0,
    axialTiltDeg: 122.53,
    summary: "Kuiper Belt dwarf planet on an inclined (17.1 deg), eccentric 248-year 2:3 resonance with Neptune.",
  },
  {
    id: "jwst",
    name: "JWST",
    kind: "spacecraft",
    parentId: null,
    color: "#f6c945",
    accentColor: "#fff1a8",
    radiusKm: 0.02,
    hasSurfaceGlobe: false,
    orbitalPeriodDays: 365.256,
    axialTiltDeg: 0,
    summary: "James Webb Space Telescope in halo orbit around Sun-Earth L2 (~1.01 AU, ~1.5 Mkm / 5 s light-time from Earth).",
  },
  {
    id: "roman",
    name: "Roman Space Telescope",
    kind: "spacecraft",
    parentId: null,
    color: "#38d9f5",
    accentColor: "#baf2ff",
    radiusKm: 0.013,
    hasSurfaceGlobe: false,
    orbitalPeriodDays: 365.256,
    axialTiltDeg: 0,
    summary: "Nancy Grace Roman Space Telescope (launched 2026; AGU Dec 7, 2026 first light) in halo orbit around Sun-Earth L2 (~1.01 AU, ~1.5 Mkm / 5 s light-time from Earth), surveying dark energy, exoplanets, and wide-field infrared astrophysics.",
  },
  {
    id: "parker",
    name: "Parker Solar Probe",
    kind: "spacecraft",
    parentId: null,
    color: "#ff7e47",
    accentColor: "#ffd0b5",
    radiusKm: 0.005,
    hasSurfaceGlobe: false,
    orbitalPeriodDays: 88.0,
    axialTiltDeg: 0,
    summary: "Heliophysics spacecraft diving inside the solar corona to 0.046 AU at up to ~192 km/s.",
  },
  {
    id: "new-horizons",
    name: "New Horizons",
    kind: "spacecraft",
    parentId: null,
    color: "#57d9ff",
    accentColor: "#b8f1ff",
    radiusKm: 0.003,
    hasSurfaceGlobe: false,
    orbitalPeriodDays: 0,
    axialTiltDeg: 0,
    summary: "Pluto/Arrokoth flyby spacecraft cruising outward through the Kuiper Belt beyond 60 AU.",
  },
  {
    id: "voyager-2",
    name: "Voyager 2",
    kind: "spacecraft",
    parentId: null,
    color: "#7dd3fc",
    accentColor: "#dbeafe",
    radiusKm: 0.004,
    hasSurfaceGlobe: false,
    orbitalPeriodDays: 0,
    axialTiltDeg: 0,
    summary: "Interstellar probe southbound of the ecliptic past 140 AU (~20 hr one-way light-time).",
  },
  {
    id: "voyager-1",
    name: "Voyager 1",
    kind: "spacecraft",
    parentId: null,
    color: "#a78bfa",
    accentColor: "#e9d5ff",
    radiusKm: 0.004,
    hasSurfaceGlobe: false,
    orbitalPeriodDays: 0,
    axialTiltDeg: 0,
    summary: "Farthest human-made object in interstellar space beyond 165 AU (~23+ hr one-way light-time).",
  },
];

const BODY_METADATA_BY_ID: ReadonlyMap<string, SolarBodyMetadata> = new Map(
  SOLAR_SYSTEM_BODIES.map((b) => [b.id, b]),
);

// NASA JPL Standish Approximate Positions of the Planets (J2000.0 + century rates, plus Ceres & Parker Solar Probe)
const HELIOCENTRIC_KEPLER_ELEMENTS: Readonly<Record<string, KeplerianElements>> = {
  mercury: {
    a: 0.38709927,
    aDot: 0.00000037,
    e: 0.20563593,
    eDot: 0.00001906,
    iDeg: 7.00497902,
    iDot: -0.00594749,
    lDeg: 252.2503235,
    lDot: 149472.67411175,
    wBarDeg: 77.45779628,
    wBarDot: 0.16047689,
    omegaDeg: 48.33076593,
    omegaDot: -0.12534081,
  },
  venus: {
    a: 0.72333566,
    aDot: 0.0000039,
    e: 0.00677672,
    eDot: -0.00004107,
    iDeg: 3.39467605,
    iDot: -0.0007889,
    lDeg: 181.9790995,
    lDot: 58517.81538729,
    wBarDeg: 131.60246718,
    wBarDot: 0.00268329,
    omegaDeg: 76.67984255,
    omegaDot: -0.27769418,
  },
  earth: {
    a: 1.00000261,
    aDot: 0.00000562,
    e: 0.01671123,
    eDot: -0.00004392,
    iDeg: -0.00001531,
    iDot: -0.01294668,
    lDeg: 100.46457166,
    lDot: 35999.37244981,
    wBarDeg: 102.93768193,
    wBarDot: 0.32327364,
    omegaDeg: 0.0,
    omegaDot: 0.0,
  },
  mars: {
    a: 1.52371034,
    aDot: 0.00001847,
    e: 0.0933941,
    eDot: 0.00007882,
    iDeg: 1.84969142,
    iDot: -0.00813131,
    lDeg: -4.55343205,
    lDot: 19140.30268499,
    wBarDeg: -23.94362959,
    wBarDot: 0.44441088,
    omegaDeg: 49.55953891,
    omegaDot: -0.29257343,
  },
  ceres: {
    a: 2.76750591,
    aDot: 0,
    e: 0.07582277,
    eDot: 0,
    iDeg: 10.59338616,
    iDot: 0,
    lDeg: 169.3941,
    lDot: 7819.199,
    wBarDeg: 153.90322,
    wBarDot: 0,
    omegaDeg: 80.30553,
    omegaDot: 0,
  },
  jupiter: {
    a: 5.202887,
    aDot: -0.00011607,
    e: 0.04838624,
    eDot: -0.00013253,
    iDeg: 1.30439695,
    iDot: -0.00183714,
    lDeg: 34.39644051,
    lDot: 3034.74612775,
    wBarDeg: 14.72847983,
    wBarDot: 0.21252668,
    omegaDeg: 100.47390909,
    omegaDot: 0.20469106,
    b: -0.00012452,
    c: 0.0606406,
    s: -0.35635438,
    f: 38.35125,
  },
  saturn: {
    a: 9.53667594,
    aDot: -0.0012506,
    e: 0.05386179,
    eDot: -0.00050991,
    iDeg: 2.48599187,
    iDot: 0.00193609,
    lDeg: 49.95424423,
    lDot: 1222.49362201,
    wBarDeg: 92.59887831,
    wBarDot: -0.41897216,
    omegaDeg: 113.66242448,
    omegaDot: -0.28867794,
    b: 0.00025899,
    c: -0.13434469,
    s: 0.87320147,
    f: 38.35125,
  },
  uranus: {
    a: 19.18916464,
    aDot: -0.00196176,
    e: 0.04725744,
    eDot: -0.00004397,
    iDeg: 0.77263783,
    iDot: -0.00242939,
    lDeg: 313.23810451,
    lDot: 428.48202785,
    wBarDeg: 170.9542763,
    wBarDot: 0.40805281,
    omegaDeg: 74.01692503,
    omegaDot: 0.04240589,
    b: 0.00058331,
    c: -0.97731848,
    s: 0.17689245,
    f: 7.67025,
  },
  neptune: {
    a: 30.06992276,
    aDot: 0.00026291,
    e: 0.00859048,
    eDot: 0.00005105,
    iDeg: 1.77004347,
    iDot: 0.00035372,
    lDeg: -55.12002969,
    lDot: 218.45945325,
    wBarDeg: 44.96476227,
    wBarDot: -0.32241464,
    omegaDeg: 131.78422574,
    omegaDot: -0.00508664,
    b: -0.00041348,
    c: 0.68346318,
    s: -0.10162547,
    f: 7.67025,
  },
  pluto: {
    a: 39.48211675,
    aDot: -0.00031596,
    e: 0.2488273,
    eDot: 0.0000517,
    iDeg: 17.14001206,
    iDot: 0.00004818,
    lDeg: 238.92903833,
    lDot: 145.20780515,
    wBarDeg: 224.06891629,
    wBarDot: -0.04062942,
    omegaDeg: 110.30393684,
    omegaDot: -0.01183482,
    b: -0.01262724,
    c: 0,
    s: 0,
    f: 0,
  },
  // Calibrated post-Venus-7 (Dec 2024+) solar-diving orbit (perihelion 0.0459 AU, aphelion 0.730 AU, period 88.0 d)
  parker: {
    a: 0.388,
    aDot: 0,
    e: 0.8817,
    eDot: 0,
    iDeg: 3.4,
    iDot: 0,
    lDeg: 196.4,
    lDot: 149420.4545,
    wBarDeg: 184.0,
    wBarDot: 0,
    omegaDeg: 108.0,
    omegaDot: 0,
  },
};

// Planet-centric moon orbital elements (rotated by parent planet equatorial tilt into J2000 ecliptic)
const PLANET_MOON_ORBITS: Readonly<Record<string, PlanetMoonOrbitSpec>> = {
  phobos: {
    id: "phobos",
    parentId: "mars",
    aKm: 9_376,
    e: 0.0151,
    periodDays: 0.31891023,
    l0Deg: 92.5,
    wBarDeg: 150.1,
    localInclinationDeg: 1.093,
    localNodeDeg: 47.0,
    parentGmKm3S2: GM_MARS_KM3_S2,
    planeTiltDeg: 26.7,
    planeNodeDeg: 82.9,
  },
  deimos: {
    id: "deimos",
    parentId: "mars",
    aKm: 23_463.2,
    e: 0.00033,
    periodDays: 1.263,
    l0Deg: 218.0,
    wBarDeg: 260.7,
    localInclinationDeg: 0.93,
    localNodeDeg: 79.4,
    parentGmKm3S2: GM_MARS_KM3_S2,
    planeTiltDeg: 26.7,
    planeNodeDeg: 82.9,
  },
  io: {
    id: "io",
    parentId: "jupiter",
    aKm: 421_700,
    e: 0.0041,
    periodDays: 1.769137786,
    l0Deg: 106.077,
    wBarDeg: 84.129,
    localInclinationDeg: 0.05,
    localNodeDeg: 43.977,
    parentGmKm3S2: GM_JUPITER_KM3_S2,
    planeTiltDeg: 2.22,
    planeNodeDeg: 337.9,
  },
  europa: {
    id: "europa",
    parentId: "jupiter",
    aKm: 671_034,
    e: 0.009,
    periodDays: 3.551181,
    l0Deg: 175.732,
    wBarDeg: 88.97,
    localInclinationDeg: 0.47,
    localNodeDeg: 219.106,
    parentGmKm3S2: GM_JUPITER_KM3_S2,
    planeTiltDeg: 2.22,
    planeNodeDeg: 337.9,
  },
  ganymede: {
    id: "ganymede",
    parentId: "jupiter",
    aKm: 1_070_412,
    e: 0.0013,
    periodDays: 7.15455296,
    l0Deg: 120.558,
    wBarDeg: 192.417,
    localInclinationDeg: 0.2,
    localNodeDeg: 63.552,
    parentGmKm3S2: GM_JUPITER_KM3_S2,
    planeTiltDeg: 2.22,
    planeNodeDeg: 337.9,
  },
  callisto: {
    id: "callisto",
    parentId: "jupiter",
    aKm: 1_882_709,
    e: 0.0074,
    periodDays: 16.6890184,
    l0Deg: 84.445,
    wBarDeg: 52.643,
    localInclinationDeg: 0.192,
    localNodeDeg: 298.848,
    parentGmKm3S2: GM_JUPITER_KM3_S2,
    planeTiltDeg: 2.22,
    planeNodeDeg: 337.9,
  },
  enceladus: {
    id: "enceladus",
    parentId: "saturn",
    aKm: 237_948,
    e: 0.0047,
    periodDays: 1.370218,
    l0Deg: 199.1,
    wBarDeg: 12.0,
    localInclinationDeg: 0.02,
    localNodeDeg: 40.0,
    parentGmKm3S2: GM_SATURN_KM3_S2,
    planeTiltDeg: 28.05,
    planeNodeDeg: 169.5,
  },
  titan: {
    id: "titan",
    parentId: "saturn",
    aKm: 1_221_870,
    e: 0.0288,
    periodDays: 15.945421,
    l0Deg: 15.6,
    wBarDeg: 180.5,
    localInclinationDeg: 0.3485,
    localNodeDeg: 28.06,
    parentGmKm3S2: GM_SATURN_KM3_S2,
    planeTiltDeg: 28.05,
    planeNodeDeg: 169.5,
  },
};

// Calibrated JPL Horizons J2000 asymptotic interstellar / Kuiper escape trajectories (epoch 2026-01-01T00:00:00Z = JD 2461041.5)
const ESCAPE_SPACECRAFT: Readonly<Record<string, EscapeSpacecraftSpec>> = {
  "voyager-1": {
    id: "voyager-1",
    epochJd: 2461041.5,
    r0Au: 169.3,
    vAuPerDay: 0.009812,
    speedKms: 16.99,
    eclLonDeg: 255.8,
    eclLatDeg: 35.0,
    trailStartAu: 5.2,
  },
  "voyager-2": {
    id: "voyager-2",
    epochJd: 2461041.5,
    r0Au: 141.7,
    vAuPerDay: 0.008876,
    speedKms: 15.37,
    eclLonDeg: 290.4,
    eclLatDeg: -34.2,
    trailStartAu: 5.2,
  },
  "new-horizons": {
    id: "new-horizons",
    epochJd: 2461041.5,
    r0Au: 63.7,
    vAuPerDay: 0.007888,
    speedKms: 13.66,
    eclLonDeg: 290.8,
    eclLatDeg: 1.7,
    trailStartAu: 5.2,
  },
};

function dateToJd(atUtc: Date): number {
  const ms = atUtc instanceof Date && Number.isFinite(atUtc.getTime()) ? atUtc.getTime() : Date.now();
  return ms / MS_PER_DAY + UNIX_EPOCH_JD;
}

function wrapDegreesSigned(deg: number): number {
  const wrapped = ((((deg + 180) % 360) + 360) % 360) - 180;
  return wrapped;
}

function solveKeplerEquation(meanAnomalyRad: number, eccentricity: number): number {
  const e = Math.max(0, Math.min(0.99, eccentricity));
  let eccentricAnomaly = e > 0.8 ? Math.PI : meanAnomalyRad + e * Math.sin(meanAnomalyRad);
  for (let iter = 0; iter < 24; iter += 1) {
    const f = eccentricAnomaly - e * Math.sin(eccentricAnomaly) - meanAnomalyRad;
    const fPrime = 1 - e * Math.cos(eccentricAnomaly);
    const delta = f / fPrime;
    eccentricAnomaly -= delta;
    if (Math.abs(delta) < 1e-12) {
      break;
    }
  }
  return eccentricAnomaly;
}

function rotateOrbitalPlaneToEcliptic(
  xPrime: number,
  yPrime: number,
  argPeriRad: number,
  omegaRad: number,
  incRad: number,
): Vec3 {
  const cosO = Math.cos(omegaRad);
  const sinO = Math.sin(omegaRad);
  const cosW = Math.cos(argPeriRad);
  const sinW = Math.sin(argPeriRad);
  const cosI = Math.cos(incRad);
  const sinI = Math.sin(incRad);

  const px = cosW * cosO - sinW * sinO * cosI;
  const qx = -sinW * cosO - cosW * sinO * cosI;
  const py = cosW * sinO + sinW * cosO * cosI;
  const qy = -sinW * sinO + cosW * cosO * cosI;
  const pz = sinW * sinI;
  const qz = cosW * sinI;

  return {
    x: px * xPrime + qx * yPrime,
    y: py * xPrime + qy * yPrime,
    z: pz * xPrime + qz * yPrime,
  };
}

function rotateVectorByPlaneTilt(v: Vec3, tiltDeg: number, nodeDeg: number): Vec3 {
  const tilt = tiltDeg * DEG2RAD;
  const node = nodeDeg * DEG2RAD;
  // Rotate around Z by -node, around X by tilt, then around Z by +node
  const cn = Math.cos(node);
  const sn = Math.sin(node);
  const ct = Math.cos(tilt);
  const st = Math.sin(tilt);

  const x1 = v.x * cn + v.y * sn;
  const y1 = -v.x * sn + v.y * cn;
  const z1 = v.z;

  const y2 = y1 * ct - z1 * st;
  const z2 = y1 * st + z1 * ct;

  return {
    x: x1 * cn - y2 * sn,
    y: x1 * sn + y2 * cn,
    z: z2,
  };
}

function evalKeplerianHeliocentric(
  el: KeplerianElements,
  tCenturies: number,
): { readonly pos: Vec3; readonly speedKms: number } {
  const a = Math.max(0.01, el.a + el.aDot * tCenturies);
  const e = Math.max(0, Math.min(0.99, el.e + el.eDot * tCenturies));
  const incRad = (el.iDeg + el.iDot * tCenturies) * DEG2RAD;
  const lDeg = el.lDeg + el.lDot * tCenturies;
  const wBarDeg = el.wBarDeg + el.wBarDot * tCenturies;
  const omegaDeg = el.omegaDeg + el.omegaDot * tCenturies;
  const argPeriRad = (wBarDeg - omegaDeg) * DEG2RAD;
  const omegaRad = omegaDeg * DEG2RAD;

  let mDeg = lDeg - wBarDeg;
  if (el.b !== undefined) {
    mDeg += el.b * tCenturies * tCenturies;
  }
  if (el.c !== undefined && el.s !== undefined && el.f !== undefined && el.f !== 0) {
    const fTRad = el.f * tCenturies * DEG2RAD;
    mDeg += el.c * Math.cos(fTRad) + el.s * Math.sin(fTRad);
  }

  const mRad = wrapDegreesSigned(mDeg) * DEG2RAD;
  const E = solveKeplerEquation(mRad, e);
  const xPrime = a * (Math.cos(E) - e);
  const yPrime = a * Math.sqrt(1 - e * e) * Math.sin(E);
  const pos = rotateOrbitalPlaneToEcliptic(xPrime, yPrime, argPeriRad, omegaRad, incRad);
  const rAu = Math.hypot(pos.x, pos.y, pos.z);
  const visViva = Math.max(0, GM_SUN_KM3_S2 * (2 / (rAu * AU_KM) - 1 / (a * AU_KM)));
  return { pos, speedKms: Math.sqrt(visViva) };
}

function evalEarthMoonGeocentric(dDays: number): {
  readonly rel: Vec3;
  readonly distKm: number;
  readonly speedKms: number;
  readonly phaseFraction: number;
} {
  // Astronomical Almanac / Meeus truncated lunar ecliptic ephemeris (~0.3 deg lon, ~0.003 distance)
  const l0 = (218.316 + 13.176396 * dDays) * DEG2RAD;
  const mMoon = (134.963 + 13.064993 * dDays) * DEG2RAD;
  const fArg = (93.272 + 13.22935 * dDays) * DEG2RAD;
  const dElong = (297.85 + 12.190749 * dDays) * DEG2RAD;

  const lonRad =
    l0 +
    (6.289 * Math.sin(mMoon) +
      1.274 * Math.sin(2 * dElong - mMoon) +
      0.658 * Math.sin(2 * dElong)) *
      DEG2RAD;
  const latRad = 5.128 * Math.sin(fArg) * DEG2RAD;
  const distKm =
    385_001 -
    20_905 * Math.cos(mMoon) -
    3_699 * Math.cos(2 * dElong - mMoon) -
    2_956 * Math.cos(2 * dElong);
  const distAu = distKm / AU_KM;

  const cosLat = Math.cos(latRad);
  const rel: Vec3 = {
    x: distAu * cosLat * Math.cos(lonRad),
    y: distAu * cosLat * Math.sin(lonRad),
    z: distAu * Math.sin(latRad),
  };

  const visViva = Math.max(0, GM_EARTH_KM3_S2 * (2 / distKm - 1 / 384_400));
  const phaseFraction = (1 - Math.cos(dElong)) / 2;

  return {
    rel,
    distKm,
    speedKms: Math.sqrt(visViva),
    phaseFraction: Number(phaseFraction.toFixed(4)),
  };
}

function evalPlanetMoonRelative(
  spec: PlanetMoonOrbitSpec,
  dDays: number,
): { readonly rel: Vec3; readonly distKm: number; readonly speedKms: number } {
  const meanMotionDegPerDay = 360 / spec.periodDays;
  const lDeg = spec.l0Deg + meanMotionDegPerDay * dDays;
  const mRad = wrapDegreesSigned(lDeg - spec.wBarDeg) * DEG2RAD;
  const E = solveKeplerEquation(mRad, spec.e);

  const aAu = spec.aKm / AU_KM;
  const xPrime = aAu * (Math.cos(E) - spec.e);
  const yPrime = aAu * Math.sqrt(1 - spec.e * spec.e) * Math.sin(E);

  const argPeriRad = (spec.wBarDeg - spec.localNodeDeg) * DEG2RAD;
  const localPos = rotateOrbitalPlaneToEcliptic(
    xPrime,
    yPrime,
    argPeriRad,
    spec.localNodeDeg * DEG2RAD,
    spec.localInclinationDeg * DEG2RAD,
  );
  const rel = rotateVectorByPlaneTilt(localPos, spec.planeTiltDeg, spec.planeNodeDeg);
  const distKm = Math.hypot(rel.x, rel.y, rel.z) * AU_KM;
  const visViva = Math.max(0, spec.parentGmKm3S2 * (2 / distKm - 1 / spec.aKm));
  return { rel, distKm, speedKms: Math.sqrt(visViva) };
}

function evalJwstHeliocentric(earthPos: Vec3, earthSpeedKms: number, dDays: number): {
  readonly pos: Vec3;
  readonly speedKms: number;
} {
  const rEarth = Math.hypot(earthPos.x, earthPos.y, earthPos.z);
  const ux = rEarth > 0 ? earthPos.x / rEarth : 1;
  const uy = rEarth > 0 ? earthPos.y / rEarth : 0;
  const uz = rEarth > 0 ? earthPos.z / rEarth : 0;

  // Sun-Earth L2 lies ~1.50 million km (~0.01003 AU) anti-sunward of Earth + 180-day halo loop
  const l2OffsetAu = 0.01003;
  const haloPhase = ((dDays % 180) / 180) * TWO_PI;
  const haloTangentialAu = 0.0025 * Math.cos(haloPhase);
  const haloZAu = 0.0018 * Math.sin(haloPhase);

  // Tangent unit vector in ecliptic plane perpendicular to radial outward vector
  const horiz = Math.hypot(ux, uy) || 1;
  const tx = -uy / horiz;
  const ty = ux / horiz;

  return {
    pos: {
      x: earthPos.x + ux * l2OffsetAu + tx * haloTangentialAu,
      y: earthPos.y + uy * l2OffsetAu + ty * haloTangentialAu,
      z: earthPos.z + uz * l2OffsetAu + haloZAu,
    },
    speedKms: earthSpeedKms,
  };
}

function evalRomanHeliocentric(earthPos: Vec3, earthSpeedKms: number, dDays: number): {
  readonly pos: Vec3;
  readonly speedKms: number;
} {
  const rEarth = Math.hypot(earthPos.x, earthPos.y, earthPos.z);
  const ux = rEarth > 0 ? earthPos.x / rEarth : 1;
  const uy = rEarth > 0 ? earthPos.y / rEarth : 0;
  const uz = rEarth > 0 ? earthPos.z / rEarth : 0;

  // Sun-Earth L2 halo orbit (~1.514 million km / 0.01012 AU anti-sunward), 120 deg phase-separated from JWST
  const l2OffsetAu = 0.01012;
  const haloPhase = ((dDays % 180) / 180) * TWO_PI + (2 * Math.PI) / 3;
  const haloTangentialAu = 0.0029 * Math.cos(haloPhase);
  const haloZAu = -0.0021 * Math.sin(haloPhase);

  const horiz = Math.hypot(ux, uy) || 1;
  const tx = -uy / horiz;
  const ty = ux / horiz;

  return {
    pos: {
      x: earthPos.x + ux * l2OffsetAu + tx * haloTangentialAu,
      y: earthPos.y + uy * l2OffsetAu + ty * haloTangentialAu,
      z: earthPos.z + uz * l2OffsetAu + haloZAu,
    },
    speedKms: earthSpeedKms,
  };
}

/**
 * Converts J2000 Equatorial Right Ascension & Declination (degrees) into a J2000 Ecliptic
 * Cartesian unit vector using the exact J2000 mean obliquity (23.43928 deg).
 */
export function equatorialJ2000ToEclipticUnit(raDeg: number, decDeg: number): EclipticUnitVector {
  const raRad = raDeg * DEG2RAD;
  const decRad = decDeg * DEG2RAD;
  const epsRad = J2000_OBLIQUITY_DEG * DEG2RAD;

  const cosDec = Math.cos(decRad);
  const xEq = cosDec * Math.cos(raRad);
  const yEq = cosDec * Math.sin(raRad);
  const zEq = Math.sin(decRad);

  const cosEps = Math.cos(epsRad);
  const sinEps = Math.sin(epsRad);
  const xEcl = xEq;
  const yEcl = yEq * cosEps + zEq * sinEps;
  const zEcl = -yEq * sinEps + zEq * cosEps;
  const norm = Math.hypot(xEcl, yEcl, zEcl) || 1;

  return {
    x: Number((xEcl / norm).toFixed(8)),
    y: Number((yEcl / norm).toFixed(8)),
    z: Number((zEcl / norm).toFixed(8)),
  };
}

/**
 * Historic AGU Dec 7, 2026 Nancy Grace Roman Space Telescope First-Light Deep-Sky Targets
 * projected at exact J2000 (RA, Dec) equatorial coordinates and J2000 ecliptic unit vectors.
 */
export const ROMAN_FIRST_LIGHT_TARGETS: readonly DeepSkyTarget[] = [
  {
    id: "carina-nebula",
    name: "Carina Nebula",
    raDeg: 161.265,
    decDeg: -59.867,
    unitDirEcliptic: equatorialJ2000ToEclipticUnit(161.265, -59.867),
    constellation: "Carina",
    distanceLabel: "~8,500 light-years",
    releaseDate: "2026-12-07",
    summary:
      "1-billion-pixel wide-field infrared mosaic of the Carina Nebula's cosmic cliffs and star-forming pillars captured by Roman's Wide Field Instrument.",
    nasaGalleryUrl: "https://science.nasa.gov/mission/roman-space-telescope/",
  },
  {
    id: "galactic-center",
    name: "Milky Way Galactic Center (Sgr A*)",
    raDeg: 266.417,
    decDeg: -29.008,
    unitDirEcliptic: equatorialJ2000ToEclipticUnit(266.417, -29.008),
    constellation: "Sagittarius",
    distanceLabel: "~26,670 light-years",
    releaseDate: "2026-12-07",
    summary:
      "Deep wide-field infrared survey resolving ~300 million stars across the Milky Way's central bulge surrounding supermassive black hole Sagittarius A*.",
    nasaGalleryUrl: "https://science.nasa.gov/mission/roman-space-telescope/",
  },
  {
    id: "lmc-core",
    name: "Large Magellanic Cloud Core",
    raDeg: 80.894,
    decDeg: -69.756,
    unitDirEcliptic: equatorialJ2000ToEclipticUnit(80.894, -69.756),
    constellation: "Dorado / Mensa",
    distanceLabel: "~163,000 light-years",
    releaseDate: "2026-12-07",
    summary:
      "Dense wide-field stellar survey of our galactic neighbor near Roman's South Ecliptic Pole continuous viewing zone.",
    nasaGalleryUrl: "https://science.nasa.gov/mission/roman-space-telescope/",
  },
  {
    id: "abell-3128",
    name: "Galaxy Cluster Abell 3128",
    raDeg: 52.46,
    decDeg: -52.548,
    unitDirEcliptic: equatorialJ2000ToEclipticUnit(52.46, -52.548),
    constellation: "Horologium",
    distanceLabel: "~820 million light-years",
    releaseDate: "2026-12-07",
    summary:
      "Deep-field infrared view revealing hundreds of thousands of galaxies, dark matter distribution, and gravitational lensing arcs in Abell 3128.",
    nasaGalleryUrl: "https://science.nasa.gov/mission/roman-space-telescope/",
  },
];

function evalEscapeSpacecraft(spec: EscapeSpacecraftSpec, jd: number): {
  readonly pos: Vec3;
  readonly speedKms: number;
} {
  const dtDays = jd - spec.epochJd;
  const rAu = Math.max(1.0, spec.r0Au + spec.vAuPerDay * dtDays);
  const lonRad = spec.eclLonDeg * DEG2RAD;
  const latRad = spec.eclLatDeg * DEG2RAD;
  const cosLat = Math.cos(latRad);
  return {
    pos: {
      x: rAu * cosLat * Math.cos(lonRad),
      y: rAu * cosLat * Math.sin(lonRad),
      z: rAu * Math.sin(latRad),
    },
    speedKms: spec.speedKms,
  };
}

export function getSolarBodyMetadata(bodyId: string): SolarBodyMetadata | null {
  return BODY_METADATA_BY_ID.get(bodyId) ?? null;
}

export function classifyPactAutonomyTier(bodyId: string, oneWayLightSeconds: number): PactAutonomyTier {
  if (bodyId === "earth" || oneWayLightSeconds < 0.1) {
    return "earth-local";
  }
  if (oneWayLightSeconds < 30) {
    return "cislunar";
  }
  if (oneWayLightSeconds < 1800) {
    return "inner-solar";
  }
  return "deep-space";
}

export function formatLightTime(oneWayLightSeconds: number): string {
  if (!Number.isFinite(oneWayLightSeconds) || oneWayLightSeconds <= 0) {
    return "0 ms";
  }
  if (oneWayLightSeconds < 0.1) {
    return `${Math.max(1, Math.round(oneWayLightSeconds * 1000))} ms`;
  }
  if (oneWayLightSeconds < 60) {
    return `${oneWayLightSeconds.toFixed(2)} s`;
  }
  if (oneWayLightSeconds < 3600) {
    const mins = Math.floor(oneWayLightSeconds / 60);
    const secs = Math.round(oneWayLightSeconds % 60);
    return secs === 60 ? `${mins + 1}m 0s` : `${mins}m ${secs}s`;
  }
  const hrs = Math.floor(oneWayLightSeconds / 3600);
  const mins = Math.round((oneWayLightSeconds % 3600) / 60);
  return mins === 60 ? `${hrs + 1}h 0m` : `${hrs}h ${mins}m`;
}

/**
 * Computes Earth's J2000 heliocentric ecliptic Cartesian coordinates (AU) at the supplied UTC instant.
 * Lightweight single-body Keplerian evaluation for high-frequency subsolar astronomy & annual sweeps.
 */
export function computeEarthHeliocentricAu(atUtc: Date = new Date()): OrbitPathPoint {
  const jd = dateToJd(atUtc);
  const tCenturies = (jd - J2000_JD) / DAYS_PER_CENTURY;
  const earthElements = HELIOCENTRIC_KEPLER_ELEMENTS["earth"];
  if (!earthElements) {
    return { xAu: 1, yAu: 0, zAu: 0 };
  }
  const { pos } = evalKeplerianHeliocentric(earthElements, tCenturies);
  return { xAu: pos.x, yAu: pos.y, zAu: pos.z };
}

/**
 * Computes live 3D J2000 heliocentric + parent-relative ephemeris states for all 26 Solar System bodies
 * (Sun, 8 planets, Ceres, Pluto, 9 moons, and 6 deep-space spacecraft including JWST & Roman at L2) at the supplied UTC instant.
 */
export function computeSolarSystemSnapshot(atUtc: Date = new Date()): readonly SolarBodyState[] {
  const jd = dateToJd(atUtc);
  const dDays = jd - J2000_JD;
  const tCenturies = dDays / DAYS_PER_CENTURY;

  const computedPos = new Map<string, Vec3>();
  const computedSpeed = new Map<string, number>();
  const computedRel = new Map<string, { readonly rel: Vec3; readonly distKm: number; readonly phaseFraction?: number }>();

  // 1. Sun at origin
  computedPos.set("sun", { x: 0, y: 0, z: 0 });
  computedSpeed.set("sun", 0);

  // 2. Heliocentric Keplerian bodies (planets, dwarfs, Parker Solar Probe)
  for (const [id, elements] of Object.entries(HELIOCENTRIC_KEPLER_ELEMENTS)) {
    const { pos, speedKms } = evalKeplerianHeliocentric(elements, tCenturies);
    computedPos.set(id, pos);
    computedSpeed.set(id, speedKms);
  }

  const earthPos = computedPos.get("earth") ?? { x: 1, y: 0, z: 0 };
  const earthSpeed = computedSpeed.get("earth") ?? 29.78;

  // 3. Earth's Moon (geocentric + heliocentric)
  const lunar = evalEarthMoonGeocentric(dDays);
  computedRel.set("moon", { rel: lunar.rel, distKm: lunar.distKm, phaseFraction: lunar.phaseFraction });
  computedPos.set("moon", {
    x: earthPos.x + lunar.rel.x,
    y: earthPos.y + lunar.rel.y,
    z: earthPos.z + lunar.rel.z,
  });
  computedSpeed.set("moon", lunar.speedKms);

  // 4. Planetary moons (Mars, Jupiter Galilean, Saturn Titan & Enceladus)
  for (const spec of Object.values(PLANET_MOON_ORBITS)) {
    const parentPos = computedPos.get(spec.parentId) ?? { x: 0, y: 0, z: 0 };
    const moonEval = evalPlanetMoonRelative(spec, dDays);
    computedRel.set(spec.id, { rel: moonEval.rel, distKm: moonEval.distKm });
    computedPos.set(spec.id, {
      x: parentPos.x + moonEval.rel.x,
      y: parentPos.y + moonEval.rel.y,
      z: parentPos.z + moonEval.rel.z,
    });
    computedSpeed.set(spec.id, moonEval.speedKms);
  }

  // 5. JWST & Nancy Grace Roman Space Telescope at Sun-Earth L2
  const jwst = evalJwstHeliocentric(earthPos, earthSpeed, dDays);
  computedPos.set("jwst", jwst.pos);
  computedSpeed.set("jwst", jwst.speedKms);

  const roman = evalRomanHeliocentric(earthPos, earthSpeed, dDays);
  computedPos.set("roman", roman.pos);
  computedSpeed.set("roman", roman.speedKms);

  // 6. Hyperbolic escape spacecraft (Voyager 1, Voyager 2, New Horizons)
  for (const spec of Object.values(ESCAPE_SPACECRAFT)) {
    const sc = evalEscapeSpacecraft(spec, jd);
    computedPos.set(spec.id, sc.pos);
    computedSpeed.set(spec.id, sc.speedKms);
  }

  return SOLAR_SYSTEM_BODIES.map((meta): SolarBodyState => {
    const pos = computedPos.get(meta.id) ?? { x: 0, y: 0, z: 0 };
    const speedKms = computedSpeed.get(meta.id) ?? 0;
    const relInfo = computedRel.get(meta.id);

    const heliocentricAu = Math.hypot(pos.x, pos.y, pos.z);
    const earthDistanceAu =
      meta.id === "earth"
        ? 0
        : Math.hypot(pos.x - earthPos.x, pos.y - earthPos.y, pos.z - earthPos.z);
    const earthDistanceKm = earthDistanceAu * AU_KM;
    const oneWayLightSeconds = earthDistanceAu * AU_LIGHT_SECONDS;
    const pactAutonomyTier = classifyPactAutonomyTier(meta.id, oneWayLightSeconds);

    return {
      id: meta.id,
      name: meta.name,
      kind: meta.kind,
      parentId: meta.parentId,
      xAu: pos.x,
      yAu: pos.y,
      zAu: pos.z,
      parentRelXAu: relInfo ? relInfo.rel.x : null,
      parentRelYAu: relInfo ? relInfo.rel.y : null,
      parentRelZAu: relInfo ? relInfo.rel.z : null,
      parentDistanceKm: relInfo ? relInfo.distKm : null,
      heliocentricAu,
      earthDistanceAu,
      earthDistanceKm,
      oneWayLightSeconds,
      orbitalSpeedKms: speedKms,
      pactAutonomyTier,
      hasSurfaceGlobe: meta.hasSurfaceGlobe,
      ...(relInfo?.phaseFraction !== undefined ? { phaseFraction: relInfo.phaseFraction } : {}),
    };
  });
}

function clampSegments(segments: number | undefined): number {
  if (typeof segments !== "number" || !Number.isFinite(segments)) {
    return 128;
  }
  return Math.max(16, Math.min(360, Math.floor(segments)));
}

/**
 * Samples a closed 3D parent-relative AU orbit ring for any moon (`moon`, `phobos`, `deimos`,
 * `io`, `europa`, `ganymede`, `callisto`, `enceladus`, `titan`). Returns [] for non-moons.
 */
export function sampleMoonLocalOrbitPath(
  bodyId: string,
  atUtc: Date = new Date(),
  segments?: number,
): readonly OrbitPathPoint[] {
  const segCount = clampSegments(segments);
  const jd = dateToJd(atUtc);
  const dDays = jd - J2000_JD;

  if (bodyId === "moon") {
    const period = 27.32166;
    const points: OrbitPathPoint[] = [];
    for (let i = 0; i <= segCount; i += 1) {
      const tOffset = (i / segCount) * period;
      const sample = evalEarthMoonGeocentric(dDays + tOffset);
      points.push({ xAu: sample.rel.x, yAu: sample.rel.y, zAu: sample.rel.z });
    }
    // Guarantee exact closure
    if (points.length > 1) {
      points[points.length - 1] = points[0]!;
    }
    return points;
  }

  const spec = PLANET_MOON_ORBITS[bodyId];
  if (!spec) {
    return [];
  }

  const aAu = spec.aKm / AU_KM;
  const bFactor = Math.sqrt(1 - spec.e * spec.e);
  const argPeriRad = (spec.wBarDeg - spec.localNodeDeg) * DEG2RAD;
  const omegaRad = spec.localNodeDeg * DEG2RAD;
  const incRad = spec.localInclinationDeg * DEG2RAD;

  const points: OrbitPathPoint[] = [];
  for (let i = 0; i <= segCount; i += 1) {
    const E = (i / segCount) * TWO_PI;
    const xPrime = aAu * (Math.cos(E) - spec.e);
    const yPrime = aAu * bFactor * Math.sin(E);
    const localPos = rotateOrbitalPlaneToEcliptic(xPrime, yPrime, argPeriRad, omegaRad, incRad);
    const tilted = rotateVectorByPlaneTilt(localPos, spec.planeTiltDeg, spec.planeNodeDeg);
    points.push({ xAu: tilted.x, yAu: tilted.y, zAu: tilted.z });
  }
  if (points.length > 1) {
    points[points.length - 1] = points[0]!;
  }
  return points;
}

/**
 * Samples a 3D heliocentric J2000 orbit path in AU for rendering true inclined orbits:
 * - Planets, dwarf planets, Parker Solar Probe: closed inclined Keplerian ellipse
 * - JWST: closed Sun-Earth L2 heliocentric ring (~1.01 AU)
 * - Moons: closed 3D moon orbit ring shifted to parent planet's heliocentric position at `atUtc`
 * - Escape spacecraft (Voyager 1, Voyager 2, New Horizons): open trajectory from outer planets through current position
 */
export function sampleBodyOrbitPath(
  bodyId: string,
  atUtc: Date = new Date(),
  segments?: number,
): readonly OrbitPathPoint[] {
  const segCount = clampSegments(segments);
  const jd = dateToJd(atUtc);
  const tCenturies = (jd - J2000_JD) / DAYS_PER_CENTURY;

  const kepler = HELIOCENTRIC_KEPLER_ELEMENTS[bodyId];
  if (kepler) {
    const a = Math.max(0.01, kepler.a + kepler.aDot * tCenturies);
    const e = Math.max(0, Math.min(0.99, kepler.e + kepler.eDot * tCenturies));
    const incRad = (kepler.iDeg + kepler.iDot * tCenturies) * DEG2RAD;
    const wBarDeg = kepler.wBarDeg + kepler.wBarDot * tCenturies;
    const omegaDeg = kepler.omegaDeg + kepler.omegaDot * tCenturies;
    const argPeriRad = (wBarDeg - omegaDeg) * DEG2RAD;
    const omegaRad = omegaDeg * DEG2RAD;
    const bFactor = Math.sqrt(1 - e * e);

    const points: OrbitPathPoint[] = [];
    for (let i = 0; i <= segCount; i += 1) {
      const E = (i / segCount) * TWO_PI;
      const xPrime = a * (Math.cos(E) - e);
      const yPrime = a * bFactor * Math.sin(E);
      const p = rotateOrbitalPlaneToEcliptic(xPrime, yPrime, argPeriRad, omegaRad, incRad);
      points.push({ xAu: p.x, yAu: p.y, zAu: p.z });
    }
    if (points.length > 1) {
      points[points.length - 1] = points[0]!;
    }
    return points;
  }

  if (bodyId === "jwst" || bodyId === "roman") {
    const l2OffsetAu = bodyId === "roman" ? 0.01012 : 0.01003;
    const earthPath = sampleBodyOrbitPath("earth", atUtc, segCount);
    return earthPath.map((pt) => {
      const r = Math.hypot(pt.xAu, pt.yAu, pt.zAu);
      const scale = r > 0 ? (r + l2OffsetAu) / r : 1 + l2OffsetAu;
      return { xAu: pt.xAu * scale, yAu: pt.yAu * scale, zAu: pt.zAu * scale };
    });
  }

  const meta = BODY_METADATA_BY_ID.get(bodyId);
  if (meta?.kind === "moon" && meta.parentId) {
    const parentEl = HELIOCENTRIC_KEPLER_ELEMENTS[meta.parentId];
    if (!parentEl) {
      return [];
    }
    const parentPos = evalKeplerianHeliocentric(parentEl, tCenturies).pos;
    const localPath = sampleMoonLocalOrbitPath(bodyId, atUtc, segCount);
    return localPath.map((pt) => ({
      xAu: parentPos.x + pt.xAu,
      yAu: parentPos.y + pt.yAu,
      zAu: parentPos.z + pt.zAu,
    }));
  }

  const escapeSpec = ESCAPE_SPACECRAFT[bodyId];
  if (escapeSpec) {
    const current = evalEscapeSpacecraft(escapeSpec, jd).pos;
    const rCurrent = Math.hypot(current.x, current.y, current.z);
    const rStart = Math.min(escapeSpec.trailStartAu, rCurrent);
    const steps = Math.min(32, segCount);
    const lonRad = escapeSpec.eclLonDeg * DEG2RAD;
    const latRad = escapeSpec.eclLatDeg * DEG2RAD;
    const cosLat = Math.cos(latRad);
    const points: OrbitPathPoint[] = [];
    for (let i = 0; i <= steps; i += 1) {
      const r = rStart + ((rCurrent - rStart) * i) / steps;
      points.push({
        xAu: r * cosLat * Math.cos(lonRad),
        yAu: r * cosLat * Math.sin(lonRad),
        zAu: r * Math.sin(latRad),
      });
    }
    return points;
  }

  return [];
}
