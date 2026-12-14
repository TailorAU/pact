/**
 * Universal Matter & Chemistry Kernel — All 118 IUPAC Elements (Z = 1..118)
 * and Certified Engineering Material / Molecule Envelopes.
 *
 * Pure browser-safe module (zero Node-only imports, zero sibling-slice imports).
 * Every physical constant, atomic mass, stoichiometric mass fraction, and material
 * envelope uses exact BigInt rationals / intervals mirroring `PactPhysics.Matter.{Elements,Materials}`.
 */

import {
  Q_ONE,
  Q_ZERO,
  qAdd,
  qDiv,
  qEq,
  qFromDecimalString,
  qFromInt,
  qMul,
  qSub,
  qiAdd,
  qiFromNumbers,
  qiMul,
  qiPoint,
  qiSub,
  type QInterval,
  type Rational,
} from "./rational-interval.js";

export type ElementCategory =
  | "alkali_metal"
  | "alkaline_earth"
  | "transition_metal"
  | "post_transition_metal"
  | "metalloid"
  | "reactive_nonmetal"
  | "noble_gas"
  | "lanthanide"
  | "actinide";

export interface IupacElement {
  readonly atomicNumber: number;
  readonly symbol: string;
  readonly name: string;
  readonly category: ElementCategory;
  /** Standard atomic weight in g/mol (exact positive rational). */
  readonly atomicMassGmol: Rational;
  /** Standard density in kg/m^3 at STP (exact rational; gas density at 1 atm 273 K). */
  readonly densityKgM3: Rational;
  /** Melting point in K (exact rational). */
  readonly meltingPointK: Rational;
  /** Electrical resistivity at 293.15 K (20 C) in Ohm·m, or null for insulators/undetermined superheavies. */
  readonly resistivity20COhmM: Rational | null;
  /** Linear temperature coefficient of resistivity alpha in K^-1, or null. */
  readonly tempCoeffAlphaPerK: Rational | null;
  /** Thermal conductivity k in W/(m·K) at 300 K (exact rational, null if unmeasured). */
  readonly thermalCondWmK: Rational | null;
  /** Specific heat capacity c_p in J/(kg·K) (exact rational, null if unmeasured). */
  readonly specificHeatJKgK: Rational | null;
  /** Standard electrode potential E^0 in V vs SHE (null if not applicable). */
  readonly stdElectrodePotentialV: Rational | null;
  /** Representative homonuclear / cohesive bond energy in kJ/mol. */
  readonly bondEnergyKjMol: Rational;
}

type RawElementTuple = readonly [
  z: number,
  symbol: string,
  name: string,
  category: ElementCategory,
  atomicMass: string,
  density: string,
  meltingK: string,
  resistivity20C: string | null,
  alphaPerK: string | null,
  thermalK: string | null,
  cp: string | null,
  e0V: string | null,
  bondKjMol: string,
];

const RAW_IUPAC_118: readonly RawElementTuple[] = [
  [1, "H", "Hydrogen", "reactive_nonmetal", "1.008", "0.08988", "14.01", null, null, "0.1805", "14304", "0", "436"],
  [2, "He", "Helium", "noble_gas", "4.002602", "0.1786", "0.95", null, null, "0.1513", "5193", null, "0"],
  [3, "Li", "Lithium", "alkali_metal", "6.94", "534", "453.65", "9.28e-8", "0.006", "84.8", "3582", "-3.040", "105"],
  [4, "Be", "Beryllium", "alkaline_earth", "9.0121831", "1850", "1560", "3.56e-8", "0.0025", "200", "1825", "-1.847", "324"],
  [5, "B", "Boron", "metalloid", "10.81", "2340", "2349", "1.5e4", null, "27.4", "1026", "-0.87", "297"],
  [6, "C", "Carbon", "reactive_nonmetal", "12.011", "2267", "3823", "1.375e-5", "-0.0005", "140", "709", "0.13", "348"],
  [7, "N", "Nitrogen", "reactive_nonmetal", "14.007", "1.2506", "63.15", null, null, "0.02583", "1040", "0.27", "945"],
  [8, "O", "Oxygen", "reactive_nonmetal", "15.999", "1.429", "54.36", null, null, "0.02658", "918", "1.229", "498"],
  [9, "F", "Fluorine", "reactive_nonmetal", "18.998403163", "1.696", "53.53", null, null, "0.0277", "824", "2.866", "159"],
  [10, "Ne", "Neon", "noble_gas", "20.1797", "0.9002", "24.56", null, null, "0.0491", "1030", null, "0"],
  [11, "Na", "Sodium", "alkali_metal", "22.98976928", "968", "370.87", "4.77e-8", "0.0043", "142", "1228", "-2.71", "73"],
  [12, "Mg", "Magnesium", "alkaline_earth", "24.305", "1738", "923", "4.39e-8", "0.0040", "156", "1023", "-2.372", "147"],
  [13, "Al", "Aluminium", "post_transition_metal", "26.9815385", "2700", "933.47", "2.65e-8", "0.00429", "237", "897", "-1.662", "327"],
  [14, "Si", "Silicon", "metalloid", "28.085", "2329", "1687", "2.3e3", "-0.075", "149", "705", "-0.857", "226"],
  [15, "P", "Phosphorus", "reactive_nonmetal", "30.973761998", "1823", "317.3", "1e9", null, "0.236", "769", "-0.063", "201"],
  [16, "S", "Sulfur", "reactive_nonmetal", "32.06", "2070", "388.36", "2e15", null, "0.205", "710", "0.142", "266"],
  [17, "Cl", "Chlorine", "reactive_nonmetal", "35.45", "3.214", "171.6", null, null, "0.0089", "479", "1.358", "243"],
  [18, "Ar", "Argon", "noble_gas", "39.948", "1.784", "83.80", null, null, "0.01772", "520", null, "0"],
  [19, "K", "Potassium", "alkali_metal", "39.0983", "862", "336.53", "7.2e-8", "0.0052", "102.5", "757", "-2.931", "54"],
  [20, "Ca", "Calcium", "alkaline_earth", "40.078", "1550", "1115", "3.36e-8", "0.0041", "201", "647", "-2.868", "178"],
  [21, "Sc", "Scandium", "transition_metal", "44.955908", "2985", "1814", "5.62e-7", "0.0028", "15.8", "568", "-2.077", "378"],
  [22, "Ti", "Titanium", "transition_metal", "47.867", "4506", "1941", "4.20e-7", "0.0038", "21.9", "523", "-1.63", "473"],
  [23, "V", "Vanadium", "transition_metal", "50.9415", "6110", "2183", "1.97e-7", "0.0039", "30.7", "489", "-1.175", "514"],
  [24, "Cr", "Chromium", "transition_metal", "51.9961", "7190", "2180", "1.25e-7", "0.0030", "93.9", "449", "-0.744", "397"],
  [25, "Mn", "Manganese", "transition_metal", "54.938044", "7210", "1519", "1.44e-6", "0.0002", "7.81", "479", "-1.185", "281"],
  [26, "Fe", "Iron", "transition_metal", "55.845", "7874", "1811", "9.61e-8", "0.00651", "80.4", "449", "-0.447", "416"],
  [27, "Co", "Cobalt", "transition_metal", "58.933194", "8900", "1768", "6.24e-8", "0.0060", "100", "421", "-0.28", "425"],
  [28, "Ni", "Nickel", "transition_metal", "58.6934", "8908", "1728", "6.93e-8", "0.0067", "90.9", "444", "-0.257", "430"],
  [29, "Cu", "Copper", "transition_metal", "63.546", "8960", "1357.77", "1.678e-8", "0.00393", "401", "385", "0.3419", "338"],
  [30, "Zn", "Zinc", "transition_metal", "65.38", "7140", "692.68", "5.90e-8", "0.00417", "116", "388", "-0.7618", "131"],
  [31, "Ga", "Gallium", "post_transition_metal", "69.723", "5910", "302.9146", "1.4e-7", "0.0040", "40.6", "371", "-0.549", "277"],
  [32, "Ge", "Germanium", "metalloid", "72.630", "5323", "1211.4", "0.46", "-0.048", "60.2", "320", "0.124", "377"],
  [33, "As", "Arsenic", "metalloid", "74.921595", "5727", "1090", "3.33e-7", "0.0042", "50.2", "329", "0.24", "302"],
  [34, "Se", "Selenium", "reactive_nonmetal", "78.971", "4819", "494", "1e-1", null, "0.519", "321", "-0.924", "227"],
  [35, "Br", "Bromine", "reactive_nonmetal", "79.904", "3102.8", "265.8", "7.8e10", null, "0.122", "474", "1.066", "193"],
  [36, "Kr", "Krypton", "noble_gas", "83.798", "3.749", "115.79", null, null, "0.00943", "248", null, "0"],
  [37, "Rb", "Rubidium", "alkali_metal", "85.4678", "1532", "312.46", "1.28e-7", "0.0052", "58.2", "363", "-2.98", "81"],
  [38, "Sr", "Strontium", "alkaline_earth", "87.62", "2640", "1050", "1.32e-7", "0.0038", "35.4", "301", "-2.899", "164"],
  [39, "Y", "Yttrium", "transition_metal", "88.90584", "4472", "1799", "5.96e-7", "0.0027", "17.2", "298", "-2.372", "421"],
  [40, "Zr", "Zirconium", "transition_metal", "91.224", "6520", "2128", "4.21e-7", "0.0044", "22.6", "278", "-1.45", "609"],
  [41, "Nb", "Niobium", "transition_metal", "92.90637", "8570", "2750", "1.52e-7", "0.00395", "53.7", "265", "-1.099", "726"],
  [42, "Mo", "Molybdenum", "transition_metal", "95.95", "10280", "2896", "5.34e-8", "0.00435", "138", "251", "-0.20", "658"],
  [43, "Tc", "Technetium", "transition_metal", "98", "11500", "2430", "2.0e-7", "0.0025", "50.6", "243", "0.40", "678"],
  [44, "Ru", "Ruthenium", "transition_metal", "101.07", "12370", "2607", "7.1e-8", "0.0042", "117", "238", "0.455", "643"],
  [45, "Rh", "Rhodium", "transition_metal", "102.90550", "12410", "2237", "4.33e-8", "0.0046", "150", "243", "0.758", "556"],
  [46, "Pd", "Palladium", "transition_metal", "106.42", "12023", "1828.05", "1.054e-7", "0.0038", "71.8", "244", "0.951", "378"],
  [47, "Ag", "Silver", "transition_metal", "107.8682", "10490", "1234.93", "1.587e-8", "0.0038", "429", "235", "0.7996", "285"],
  [48, "Cd", "Cadmium", "transition_metal", "112.414", "8650", "594.22", "7.27e-8", "0.0042", "96.6", "232", "-0.403", "112"],
  [49, "In", "Indium", "post_transition_metal", "114.818", "7310", "429.75", "8.37e-8", "0.0049", "81.8", "233", "-0.338", "243"],
  [50, "Sn", "Tin", "post_transition_metal", "118.710", "7310", "505.08", "1.15e-7", "0.0045", "66.8", "228", "-0.1375", "302"],
  [51, "Sb", "Antimony", "metalloid", "121.760", "6697", "903.78", "4.17e-7", "0.0051", "24.4", "207", "0.152", "262"],
  [52, "Te", "Tellurium", "metalloid", "127.60", "6240", "722.66", "1e-3", null, "3.38", "202", "-1.143", "197"],
  [53, "I", "Iodine", "reactive_nonmetal", "126.90447", "4933", "386.85", "1.3e7", null, "0.449", "214", "0.5355", "151"],
  [54, "Xe", "Xenon", "noble_gas", "131.293", "5.894", "161.4", null, null, "0.00565", "158", null, "0"],
  [55, "Cs", "Cesium", "alkali_metal", "132.90545196", "1930", "301.59", "2.05e-7", "0.0050", "35.9", "242", "-3.026", "76"],
  [56, "Ba", "Barium", "alkaline_earth", "137.327", "3510", "1000", "3.32e-7", "0.0036", "18.4", "204", "-2.912", "180"],
  [57, "La", "Lanthanum", "lanthanide", "138.90547", "6162", "1193", "6.15e-7", "0.0021", "13.4", "195", "-2.379", "431"],
  [58, "Ce", "Cerium", "lanthanide", "140.116", "6770", "1068", "8.28e-7", "0.0009", "11.3", "192", "-2.336", "423"],
  [59, "Pr", "Praseodymium", "lanthanide", "140.90766", "6773", "1208", "7.00e-7", "0.0017", "12.5", "193", "-2.353", "356"],
  [60, "Nd", "Neodymium", "lanthanide", "144.242", "7010", "1297", "6.43e-7", "0.0016", "16.5", "190", "-2.323", "328"],
  [61, "Pm", "Promethium", "lanthanide", "145", "7260", "1315", "7.5e-7", "0.0020", "15", "185", "-2.423", "348"],
  [62, "Sm", "Samarium", "lanthanide", "150.36", "7520", "1345", "9.40e-7", "0.0015", "13.3", "197", "-2.304", "207"],
  [63, "Eu", "Europium", "lanthanide", "151.964", "5244", "1099", "9.00e-7", "0.0048", "13.9", "182", "-1.991", "175"],
  [64, "Gd", "Gadolinium", "lanthanide", "157.25", "7900", "1585", "1.31e-6", "0.0017", "10.6", "236", "-2.279", "398"],
  [65, "Tb", "Terbium", "lanthanide", "158.92535", "8230", "1629", "1.15e-6", "0.0016", "11.1", "182", "-2.28", "389"],
  [66, "Dy", "Dysprosium", "lanthanide", "162.500", "8540", "1680", "9.26e-7", "0.0012", "10.7", "170", "-2.295", "290"],
  [67, "Ho", "Holmium", "lanthanide", "164.93033", "8790", "1734", "8.14e-7", "0.0017", "16.2", "165", "-2.33", "301"],
  [68, "Er", "Erbium", "lanthanide", "167.259", "9066", "1802", "8.60e-7", "0.0020", "14.5", "168", "-2.331", "317"],
  [69, "Tm", "Thulium", "lanthanide", "168.93422", "9320", "1818", "6.76e-7", "0.0019", "16.9", "160", "-2.319", "232"],
  [70, "Yb", "Ytterbium", "lanthanide", "173.045", "6900", "1097", "2.50e-7", "0.0013", "38.5", "155", "-2.19", "152"],
  [71, "Lu", "Lutetium", "lanthanide", "174.9668", "9841", "1925", "5.82e-7", "0.0024", "16.4", "154", "-2.28", "428"],
  [72, "Hf", "Hafnium", "transition_metal", "178.49", "13310", "2506", "3.31e-7", "0.0038", "23.0", "144", "-1.55", "619"],
  [73, "Ta", "Tantalum", "transition_metal", "180.94788", "16690", "3290", "1.31e-7", "0.0038", "57.5", "140", "-0.60", "782"],
  [74, "W", "Tungsten", "transition_metal", "183.84", "19250", "3695", "5.28e-8", "0.0045", "173", "132", "-0.09", "849"],
  [75, "Re", "Rhenium", "transition_metal", "186.207", "21020", "3459", "1.93e-7", "0.00395", "48.0", "137", "0.30", "770"],
  [76, "Os", "Osmium", "transition_metal", "190.23", "22590", "3306", "8.12e-8", "0.0042", "87.6", "130", "0.85", "791"],
  [77, "Ir", "Iridium", "transition_metal", "192.217", "22560", "2719", "4.71e-8", "0.00427", "147", "131", "1.156", "665"],
  [78, "Pt", "Platinum", "transition_metal", "195.084", "21450", "2041.4", "1.05e-7", "0.00392", "71.6", "133", "1.188", "565"],
  [79, "Au", "Gold", "transition_metal", "196.966569", "19300", "1337.33", "2.214e-8", "0.0034", "318", "129", "1.498", "366"],
  [80, "Hg", "Mercury", "transition_metal", "200.592", "13534", "234.32", "9.61e-7", "0.00089", "8.30", "140", "0.851", "61"],
  [81, "Tl", "Thallium", "post_transition_metal", "204.38", "11850", "577", "1.8e-7", "0.0040", "46.1", "129", "-0.336", "182"],
  [82, "Pb", "Lead", "post_transition_metal", "207.2", "11340", "600.61", "2.08e-7", "0.0039", "35.3", "129", "-0.1262", "195"],
  [83, "Bi", "Bismuth", "post_transition_metal", "208.98040", "9780", "544.7", "1.29e-6", "0.0042", "7.97", "122", "0.308", "207"],
  [84, "Po", "Polonium", "post_transition_metal", "209", "9196", "527", "4.0e-7", "0.0046", "20", "125", "0.76", "144"],
  [85, "At", "Astatine", "metalloid", "210", "6350", "575", null, null, "1.7", "140", "0.3", "116"],
  [86, "Rn", "Radon", "noble_gas", "222", "9.73", "202", null, null, "0.00361", "94", null, "0"],
  [87, "Fr", "Francium", "alkali_metal", "223", "2480", "300", null, null, "15", "140", "-2.9", "73"],
  [88, "Ra", "Radium", "alkaline_earth", "226", "5500", "973", "1.0e-6", null, "18.6", "94", "-2.8", "159"],
  [89, "Ac", "Actinium", "actinide", "227", "10070", "1323", null, null, "12", "120", "-2.20", "406"],
  [90, "Th", "Thorium", "actinide", "232.0377", "11724", "2023", "1.57e-7", "0.0038", "54.0", "113", "-1.899", "602"],
  [91, "Pa", "Protactinium", "actinide", "231.03588", "15370", "1841", "1.77e-7", null, "47", "120", "-1.47", "607"],
  [92, "U", "Uranium", "actinide", "238.02891", "19100", "1405.3", "2.80e-7", "0.0034", "27.5", "116", "-1.798", "533"],
  [93, "Np", "Neptunium", "actinide", "237", "20450", "917", "1.22e-6", null, "6.3", "124", "-1.856", "465"],
  [94, "Pu", "Plutonium", "actinide", "244", "19816", "912.5", "1.46e-6", null, "6.74", "130", "-2.031", "345"],
  [95, "Am", "Americium", "actinide", "243", "13670", "1449", "6.9e-7", null, "10", "106", "-2.048", "284"],
  [96, "Cm", "Curium", "actinide", "247", "13510", "1613", "1.25e-6", null, "10", "112", "-2.04", "387"],
  [97, "Bk", "Berkelium", "actinide", "247", "14780", "1259", null, null, "10", "110", "-2.01", "310"],
  [98, "Cf", "Californium", "actinide", "251", "15100", "1173", null, null, "10", "110", "-1.91", "196"],
  [99, "Es", "Einsteinium", "actinide", "252", "8840", "1133", null, null, "10", "110", "-1.98", "133"],
  [100, "Fm", "Fermium", "actinide", "257", "9700", "1800", null, null, "10", "110", "-2.07", "142"],
  [101, "Md", "Mendelevium", "actinide", "258", "10300", "1100", null, null, "10", "110", "-1.65", "128"],
  [102, "No", "Nobelium", "actinide", "259", "9900", "1100", null, null, "10", "110", "-1.20", "126"],
  [103, "Lr", "Lawrencium", "actinide", "266", "14400", "1900", null, null, "10", "110", "-2.10", "341"],
  [104, "Rf", "Rutherfordium", "transition_metal", "267", "17000", "2400", null, null, null, null, null, "550"],
  [105, "Db", "Dubnium", "transition_metal", "268", "21600", "2500", null, null, null, null, null, "600"],
  [106, "Sg", "Seaborgium", "transition_metal", "269", "23000", "2700", null, null, null, null, null, "600"],
  [107, "Bh", "Bohrium", "transition_metal", "270", "26000", "2600", null, null, null, null, null, "580"],
  [108, "Hs", "Hassium", "transition_metal", "277", "27000", "2500", null, null, null, null, null, "580"],
  [109, "Mt", "Meitnerium", "transition_metal", "278", "27000", "2400", null, null, null, null, null, "550"],
  [110, "Ds", "Darmstadtium", "transition_metal", "281", "26000", "2200", null, null, null, null, null, "500"],
  [111, "Rg", "Roentgenium", "transition_metal", "282", "22000", "1800", null, null, null, null, null, "400"],
  [112, "Cn", "Copernicium", "transition_metal", "285", "14000", "283", null, null, null, null, null, "60"],
  [113, "Nh", "Nihonium", "post_transition_metal", "286", "16000", "700", null, null, null, null, null, "150"],
  [114, "Fl", "Flerovium", "post_transition_metal", "289", "11400", "284", null, null, null, null, null, "80"],
  [115, "Mc", "Moscovium", "post_transition_metal", "290", "13500", "670", null, null, null, null, null, "160"],
  [116, "Lv", "Livermorium", "post_transition_metal", "293", "12900", "709", null, null, null, null, null, "170"],
  [117, "Ts", "Tennessine", "metalloid", "294", "7200", "723", null, null, null, null, null, "140"],
  [118, "Og", "Oganesson", "noble_gas", "294", "7200", "325", null, null, null, null, null, "10"],
] as const;

export const IUPAC_ELEMENTS: readonly IupacElement[] = RAW_IUPAC_118.map((row) => ({
  atomicNumber: row[0],
  symbol: row[1],
  name: row[2],
  category: row[3],
  atomicMassGmol: qFromDecimalString(row[4]),
  densityKgM3: qFromDecimalString(row[5]),
  meltingPointK: qFromDecimalString(row[6]),
  resistivity20COhmM: row[7] !== null ? qFromDecimalString(row[7]) : null,
  tempCoeffAlphaPerK: row[8] !== null ? qFromDecimalString(row[8]) : null,
  thermalCondWmK: row[9] !== null ? qFromDecimalString(row[9]) : null,
  specificHeatJKgK: row[10] !== null ? qFromDecimalString(row[10]) : null,
  stdElectrodePotentialV: row[11] !== null ? qFromDecimalString(row[11]) : null,
  bondEnergyKjMol: qFromDecimalString(row[12]),
}));

const ELEMENT_BY_Z = new Map<number, IupacElement>(IUPAC_ELEMENTS.map((e) => [e.atomicNumber, e]));
const ELEMENT_BY_SYMBOL = new Map<string, IupacElement>(
  IUPAC_ELEMENTS.map((e) => [e.symbol.toLowerCase(), e]),
);

export function getElementByZ(atomicNumber: number): IupacElement | undefined {
  return ELEMENT_BY_Z.get(atomicNumber);
}

export function getElementBySymbol(symbol: string): IupacElement | undefined {
  return ELEMENT_BY_SYMBOL.get(symbol.trim().toLowerCase());
}

/**
 * Computes exact certified electrical resistivity interval rho_e(T) = rho_0 * (1 + alpha * (T - 293.15 K)).
 */
export function computeResistivityAtTempK(element: IupacElement, tempK: QInterval): QInterval | null {
  if (!element.resistivity20COhmM || !element.tempCoeffAlphaPerK) {
    return null;
  }
  const t0 = qiPoint(qFromDecimalString("293.15"));
  const deltaT = qiSub(tempK, t0);
  const factor = qiAdd(qiPoint(Q_ONE), qiMul(qiPoint(element.tempCoeffAlphaPerK), deltaT));
  return qiMul(qiPoint(element.resistivity20COhmM), factor);
}

/**
 * Exact galvanic potential difference |E^0_A - E^0_B| in Volts between two metals.
 */
export function computeGalvanicPotentialDeltaV(elA: IupacElement, elB: IupacElement): Rational | null {
  if (!elA.stdElectrodePotentialV || !elB.stdElectrodePotentialV) {
    return null;
  }
  const diff = qSub(elA.stdElectrodePotentialV, elB.stdElectrodePotentialV);
  return diff[0] < 0n ? [-diff[0], diff[1]] : diff;
}

// ── Certified Engineering Materials, Molecules, Alloys & Soil/Rock Classes ──

export type HoldPointTag =
  | "HP-SOIL-RHO"
  | "HP-GEOTECH-PGA"
  | "HP-COAST-CORR"
  | "HP-MATERIAL-CERT"
  | "HP-EMPIRICAL-MACROSCOPIC";

export type MaterialKind = "molecule" | "alloy" | "concrete" | "soil_rock";

export interface StoichiometricComponent {
  readonly symbol: string;
  readonly atomicNumber: number;
  readonly atomsPerFormula: number | null;
  /** Exact mass fraction w_i in [0, 1] such that sum(w_i) === 1. */
  readonly massFraction: Rational;
}

export interface CertifiedMaterialSpec {
  readonly id: string;
  readonly formula: string;
  readonly name: string;
  readonly kind: MaterialKind;
  readonly ledgerBucket: "copper" | "steel" | "aluminium" | "concrete" | "other";
  readonly stoichiometry: readonly StoichiometricComponent[];
  readonly molarMassGmol: Rational | null;
  readonly densityKgM3: QInterval;
  readonly specificHeatJKgK: QInterval;
  readonly thermalCondWmK: QInterval;
  readonly yieldStrengthMpa: QInterval | null;
  readonly youngsModulusGpa: QInterval | null;
  readonly resistivityOhmM: QInterval | null;
  /** Cradle-to-gate embodied carbon envelope in kg CO2e / kg material. */
  readonly embodiedCo2eKgPerKg: QInterval;
  readonly holdPoints: readonly HoldPointTag[];
  readonly theoremId: string;
}

function buildStoichiometricMolecule(
  formulaAtoms: readonly (readonly [string, number])[],
): { readonly components: readonly StoichiometricComponent[]; readonly molarMass: Rational } {
  let totalMass: Rational = Q_ZERO;
  const rawTerms: { readonly el: IupacElement; readonly count: number; readonly mass: Rational }[] = [];
  for (const [sym, count] of formulaAtoms) {
    const el = getElementBySymbol(sym);
    if (!el) {
      throw new Error(`Unknown element symbol '${sym}'`);
    }
    const mass = qMul(qFromInt(count), el.atomicMassGmol);
    totalMass = qAdd(totalMass, mass);
    rawTerms.push({ el, count, mass });
  }
  const components: StoichiometricComponent[] = rawTerms.map(({ el, count, mass }) => ({
    symbol: el.symbol,
    atomicNumber: el.atomicNumber,
    atomsPerFormula: count,
    massFraction: qDiv(mass, totalMass),
  }));
  return { components, molarMass: totalMass };
}

function buildMassFractionComposition(
  parts: readonly (readonly [string, string])[],
): readonly StoichiometricComponent[] {
  return parts.map(([sym, fracStr]) => {
    const el = getElementBySymbol(sym);
    if (!el) {
      throw new Error(`Unknown element symbol '${sym}'`);
    }
    return {
      symbol: el.symbol,
      atomicNumber: el.atomicNumber,
      atomsPerFormula: null,
      massFraction: qFromDecimalString(fracStr),
    };
  });
}

export interface StoichiometricCheckResult {
  readonly conserved: boolean;
  readonly sum: Rational;
  readonly residual: Rational;
}

/**
 * Exact BigInt rational verification of stoichiometric mass-fraction closure: sum(w_i) === 1.
 */
export function verifyStoichiometricClosure(fractions: readonly Rational[]): StoichiometricCheckResult {
  let sum: Rational = Q_ZERO;
  for (const w of fractions) {
    sum = qAdd(sum, w);
  }
  const residual = qSub(sum, Q_ONE);
  return {
    conserved: qEq(sum, Q_ONE),
    sum,
    residual,
  };
}

const H2O_STOICH = buildStoichiometricMolecule([
  ["H", 2],
  ["O", 1],
]);
const CO2_STOICH = buildStoichiometricMolecule([
  ["C", 1],
  ["O", 2],
]);
const H2_STOICH = buildStoichiometricMolecule([["H", 2]]);
const CH4_STOICH = buildStoichiometricMolecule([
  ["C", 1],
  ["H", 4],
]);
const NH3_STOICH = buildStoichiometricMolecule([
  ["N", 1],
  ["H", 3],
]);
const LIFEPO4_STOICH = buildStoichiometricMolecule([
  ["Li", 1],
  ["Fe", 1],
  ["P", 1],
  ["O", 4],
]);
const SIC_STOICH = buildStoichiometricMolecule([
  ["Si", 1],
  ["C", 1],
]);
const SIO2_STOICH = buildStoichiometricMolecule([
  ["Si", 1],
  ["O", 2],
]);

export const CERTIFIED_MATERIALS: readonly CertifiedMaterialSpec[] = [
  // ── Molecules & Energy Carriers ──
  {
    id: "H2O",
    formula: "H2O",
    name: "Water (Liquid, Standard)",
    kind: "molecule",
    ledgerBucket: "other",
    stoichiometry: H2O_STOICH.components,
    molarMassGmol: H2O_STOICH.molarMass,
    densityKgM3: qiFromNumbers(997, 1000),
    specificHeatJKgK: qiFromNumbers(4180, 4190),
    thermalCondWmK: qiFromNumbers(0.59, 0.61),
    yieldStrengthMpa: null,
    youngsModulusGpa: null,
    resistivityOhmM: qiFromNumbers(10, 180000),
    embodiedCo2eKgPerKg: qiFromNumbers(0.0003, 0.001),
    holdPoints: [],
    theoremId: "lean4:physics:materials:all_compounds_stoichiometric_closure",
  },
  {
    id: "CO2",
    formula: "CO2",
    name: "Carbon Dioxide",
    kind: "molecule",
    ledgerBucket: "other",
    stoichiometry: CO2_STOICH.components,
    molarMassGmol: CO2_STOICH.molarMass,
    densityKgM3: qiFromNumbers(1.84, 1.98),
    specificHeatJKgK: qiFromNumbers(840, 850),
    thermalCondWmK: qiFromNumbers(0.016, 0.017),
    yieldStrengthMpa: null,
    youngsModulusGpa: null,
    resistivityOhmM: null,
    embodiedCo2eKgPerKg: qiFromNumbers(1, 1),
    holdPoints: [],
    theoremId: "lean4:physics:materials:all_compounds_stoichiometric_closure",
  },
  {
    id: "H2",
    formula: "H2",
    name: "Molecular Hydrogen",
    kind: "molecule",
    ledgerBucket: "other",
    stoichiometry: H2_STOICH.components,
    molarMassGmol: H2_STOICH.molarMass,
    densityKgM3: qiFromNumbers(0.083, 0.090),
    specificHeatJKgK: qiFromNumbers(14250, 14350),
    thermalCondWmK: qiFromNumbers(0.18, 0.19),
    yieldStrengthMpa: null,
    youngsModulusGpa: null,
    resistivityOhmM: null,
    embodiedCo2eKgPerKg: qiFromNumbers(0.5, 11.0),
    holdPoints: ["HP-MATERIAL-CERT"],
    theoremId: "lean4:physics:materials:fire_flammability_enthalpy_bounds",
  },
  {
    id: "CH4",
    formula: "CH4",
    name: "Methane (Natural Gas Reference)",
    kind: "molecule",
    ledgerBucket: "other",
    stoichiometry: CH4_STOICH.components,
    molarMassGmol: CH4_STOICH.molarMass,
    densityKgM3: qiFromNumbers(0.656, 0.717),
    specificHeatJKgK: qiFromNumbers(2200, 2240),
    thermalCondWmK: qiFromNumbers(0.033, 0.035),
    yieldStrengthMpa: null,
    youngsModulusGpa: null,
    resistivityOhmM: null,
    embodiedCo2eKgPerKg: qiFromNumbers(2.75, 3.2),
    holdPoints: ["HP-MATERIAL-CERT"],
    theoremId: "lean4:physics:materials:fire_flammability_enthalpy_bounds",
  },
  {
    id: "NH3",
    formula: "NH3",
    name: "Anhydrous Ammonia",
    kind: "molecule",
    ledgerBucket: "other",
    stoichiometry: NH3_STOICH.components,
    molarMassGmol: NH3_STOICH.molarMass,
    densityKgM3: qiFromNumbers(0.73, 682),
    specificHeatJKgK: qiFromNumbers(2150, 4700),
    thermalCondWmK: qiFromNumbers(0.024, 0.50),
    yieldStrengthMpa: null,
    youngsModulusGpa: null,
    resistivityOhmM: null,
    embodiedCo2eKgPerKg: qiFromNumbers(0.4, 2.4),
    holdPoints: ["HP-MATERIAL-CERT"],
    theoremId: "lean4:physics:materials:all_compounds_stoichiometric_closure",
  },
  {
    id: "LiFePO4",
    formula: "LiFePO4",
    name: "Lithium Iron Phosphate (LFP Cathode)",
    kind: "molecule",
    ledgerBucket: "other",
    stoichiometry: LIFEPO4_STOICH.components,
    molarMassGmol: LIFEPO4_STOICH.molarMass,
    densityKgM3: qiFromNumbers(3550, 3650),
    specificHeatJKgK: qiFromNumbers(780, 860),
    thermalCondWmK: qiFromNumbers(1.2, 1.8),
    yieldStrengthMpa: null,
    youngsModulusGpa: null,
    resistivityOhmM: qiFromNumbers(1e5, 1e9),
    embodiedCo2eKgPerKg: qiFromNumbers(6.0, 10.0),
    holdPoints: ["HP-MATERIAL-CERT"],
    theoremId: "lean4:physics:materials:lifepo4_faraday_capacity_certified",
  },
  {
    id: "SiC",
    formula: "SiC",
    name: "Silicon Carbide (Wide-Bandgap Power Semiconductor)",
    kind: "molecule",
    ledgerBucket: "other",
    stoichiometry: SIC_STOICH.components,
    molarMassGmol: SIC_STOICH.molarMass,
    densityKgM3: qiFromNumbers(3200, 3220),
    specificHeatJKgK: qiFromNumbers(670, 750),
    thermalCondWmK: qiFromNumbers(350, 490),
    yieldStrengthMpa: qiFromNumbers(350, 600),
    youngsModulusGpa: qiFromNumbers(410, 450),
    resistivityOhmM: qiFromNumbers(0.01, 100),
    embodiedCo2eKgPerKg: qiFromNumbers(12, 20),
    holdPoints: [],
    theoremId: "lean4:physics:materials:all_compounds_stoichiometric_closure",
  },
  {
    id: "SiO2",
    formula: "SiO2",
    name: "Fused Silica (Optical Fiber Core)",
    kind: "molecule",
    ledgerBucket: "other",
    stoichiometry: SIO2_STOICH.components,
    molarMassGmol: SIO2_STOICH.molarMass,
    densityKgM3: qiFromNumbers(2190, 2210),
    specificHeatJKgK: qiFromNumbers(700, 740),
    thermalCondWmK: qiFromNumbers(1.3, 1.5),
    yieldStrengthMpa: qiFromNumbers(45, 70),
    youngsModulusGpa: qiFromNumbers(70, 75),
    resistivityOhmM: qiFromNumbers(1e14, 1e18),
    embodiedCo2eKgPerKg: qiFromNumbers(0.6, 1.2),
    holdPoints: [],
    theoremId: "lean4:physics:materials:all_compounds_stoichiometric_closure",
  },

  // ── Structural & Electrical Alloys / Metals ──
  {
    id: "CarbonSteel",
    formula: "Fe-C-Mn (AS/NZS 3678 Gr300)",
    name: "Structural Carbon Steel (Grade 300)",
    kind: "alloy",
    ledgerBucket: "steel",
    stoichiometry: buildMassFractionComposition([
      ["Fe", "0.985"],
      ["Mn", "0.012"],
      ["C", "0.002"],
      ["Si", "0.001"],
    ]),
    molarMassGmol: null,
    densityKgM3: qiFromNumbers(7830, 7870),
    specificHeatJKgK: qiFromNumbers(460, 490),
    thermalCondWmK: qiFromNumbers(45, 55),
    yieldStrengthMpa: qiFromNumbers(280, 320),
    youngsModulusGpa: qiFromNumbers(200, 210),
    resistivityOhmM: qiFromNumbers(1.4e-7, 1.8e-7),
    embodiedCo2eKgPerKg: qiFromNumbers(1.5, 2.3),
    holdPoints: ["HP-EMPIRICAL-MACROSCOPIC", "HP-COAST-CORR"],
    theoremId: "lean4:physics:materials:all_compounds_stoichiometric_closure",
  },
  {
    id: "Stainless316L",
    formula: "Fe-17Cr-12Ni-2.5Mo",
    name: "Austenitic Stainless Steel 316L (Marine Grade)",
    kind: "alloy",
    ledgerBucket: "steel",
    stoichiometry: buildMassFractionComposition([
      ["Fe", "0.665"],
      ["Cr", "0.170"],
      ["Ni", "0.120"],
      ["Mo", "0.025"],
      ["Mn", "0.015"],
      ["Si", "0.005"],
    ]),
    molarMassGmol: null,
    densityKgM3: qiFromNumbers(7950, 8030),
    specificHeatJKgK: qiFromNumbers(490, 510),
    thermalCondWmK: qiFromNumbers(14, 17),
    yieldStrengthMpa: qiFromNumbers(170, 240),
    youngsModulusGpa: qiFromNumbers(190, 200),
    resistivityOhmM: qiFromNumbers(7.2e-7, 7.6e-7),
    embodiedCo2eKgPerKg: qiFromNumbers(4.2, 6.2),
    holdPoints: ["HP-EMPIRICAL-MACROSCOPIC"],
    theoremId: "lean4:physics:materials:all_compounds_stoichiometric_closure",
  },
  {
    id: "CopperETP",
    formula: "Cu (C11000 ETP 99.9%)",
    name: "Electrolytic Tough Pitch Copper (Busbar / Earthing)",
    kind: "alloy",
    ledgerBucket: "copper",
    stoichiometry: buildMassFractionComposition([
      ["Cu", "0.999"],
      ["O", "0.001"],
    ]),
    molarMassGmol: null,
    densityKgM3: qiFromNumbers(8920, 8960),
    specificHeatJKgK: qiFromNumbers(380, 390),
    thermalCondWmK: qiFromNumbers(385, 401),
    yieldStrengthMpa: qiFromNumbers(60, 250),
    youngsModulusGpa: qiFromNumbers(115, 128),
    resistivityOhmM: qiFromNumbers(1.678e-8, 1.724e-8),
    embodiedCo2eKgPerKg: qiFromNumbers(3.2, 4.8),
    holdPoints: [],
    theoremId: "lean4:physics:materials:all_compounds_stoichiometric_closure",
  },
  {
    id: "Aluminium6061",
    formula: "Al-Mg-Si (6061-T6)",
    name: "Structural Aluminium Alloy 6061-T6",
    kind: "alloy",
    ledgerBucket: "aluminium",
    stoichiometry: buildMassFractionComposition([
      ["Al", "0.975"],
      ["Mg", "0.010"],
      ["Si", "0.006"],
      ["Fe", "0.005"],
      ["Cu", "0.004"],
    ]),
    molarMassGmol: null,
    densityKgM3: qiFromNumbers(2690, 2710),
    specificHeatJKgK: qiFromNumbers(890, 905),
    thermalCondWmK: qiFromNumbers(160, 175),
    yieldStrengthMpa: qiFromNumbers(240, 280),
    youngsModulusGpa: qiFromNumbers(68, 70),
    resistivityOhmM: qiFromNumbers(3.8e-8, 4.3e-8),
    embodiedCo2eKgPerKg: qiFromNumbers(6.5, 12.5),
    holdPoints: ["HP-COAST-CORR"],
    theoremId: "lean4:physics:materials:all_compounds_stoichiometric_closure",
  },
  {
    id: "CuNi9010",
    formula: "Cu-10Ni-1.5Fe (C70600)",
    name: "Copper-Nickel 90/10 (Seawater Heat Exchanger Alloy)",
    kind: "alloy",
    ledgerBucket: "copper",
    stoichiometry: buildMassFractionComposition([
      ["Cu", "0.880"],
      ["Ni", "0.100"],
      ["Fe", "0.015"],
      ["Mn", "0.005"],
    ]),
    molarMassGmol: null,
    densityKgM3: qiFromNumbers(8900, 8950),
    specificHeatJKgK: qiFromNumbers(375, 385),
    thermalCondWmK: qiFromNumbers(40, 50),
    yieldStrengthMpa: qiFromNumbers(105, 170),
    youngsModulusGpa: qiFromNumbers(130, 140),
    resistivityOhmM: qiFromNumbers(1.8e-7, 2.0e-7),
    embodiedCo2eKgPerKg: qiFromNumbers(4.5, 6.5),
    holdPoints: ["HP-EMPIRICAL-MACROSCOPIC"],
    theoremId: "lean4:physics:materials:all_compounds_stoichiometric_closure",
  },

  // ── Structural Concretes ──
  {
    id: "ConcreteN40",
    formula: "Ca-Si-O-Al-Fe-H (AS 3600 N40)",
    name: "Structural Normal-Class Concrete N40 (40 MPa)",
    kind: "concrete",
    ledgerBucket: "concrete",
    stoichiometry: buildMassFractionComposition([
      ["O", "0.520"],
      ["Si", "0.310"],
      ["Ca", "0.110"],
      ["Al", "0.030"],
      ["Fe", "0.015"],
      ["H", "0.015"],
    ]),
    molarMassGmol: null,
    densityKgM3: qiFromNumbers(2350, 2450),
    specificHeatJKgK: qiFromNumbers(840, 920),
    thermalCondWmK: qiFromNumbers(1.4, 1.9),
    yieldStrengthMpa: qiFromNumbers(40, 48),
    youngsModulusGpa: qiFromNumbers(31, 35),
    resistivityOhmM: qiFromNumbers(50, 500),
    embodiedCo2eKgPerKg: qiFromNumbers(0.13, 0.19),
    holdPoints: ["HP-EMPIRICAL-MACROSCOPIC", "HP-COAST-CORR"],
    theoremId: "lean4:physics:materials:all_compounds_stoichiometric_closure",
  },
  {
    id: "ConcreteN50",
    formula: "Ca-Si-O-Al-Fe-H (AS 3600 N50 Marine)",
    name: "High-Strength Structural Concrete N50 (50 MPa)",
    kind: "concrete",
    ledgerBucket: "concrete",
    stoichiometry: buildMassFractionComposition([
      ["O", "0.515"],
      ["Si", "0.305"],
      ["Ca", "0.120"],
      ["Al", "0.030"],
      ["Fe", "0.015"],
      ["H", "0.015"],
    ]),
    molarMassGmol: null,
    densityKgM3: qiFromNumbers(2400, 2500),
    specificHeatJKgK: qiFromNumbers(840, 920),
    thermalCondWmK: qiFromNumbers(1.5, 2.0),
    yieldStrengthMpa: qiFromNumbers(50, 60),
    youngsModulusGpa: qiFromNumbers(34, 38),
    resistivityOhmM: qiFromNumbers(100, 1000),
    embodiedCo2eKgPerKg: qiFromNumbers(0.15, 0.22),
    holdPoints: ["HP-EMPIRICAL-MACROSCOPIC"],
    theoremId: "lean4:physics:materials:all_compounds_stoichiometric_closure",
  },

  // ── Soil & Rock Classes (Explicitly Tagged with Open Geotechnical Hold Points!) ──
  {
    id: "RockGranite",
    formula: "SiO2-Al2O3-K2O-FeO (Crystalline Prior)",
    name: "Crystalline Granite Bedrock (Geotechnical Prior)",
    kind: "soil_rock",
    ledgerBucket: "other",
    stoichiometry: buildMassFractionComposition([
      ["O", "0.480"],
      ["Si", "0.340"],
      ["Al", "0.080"],
      ["K", "0.040"],
      ["Na", "0.030"],
      ["Fe", "0.020"],
      ["Ca", "0.010"],
    ]),
    molarMassGmol: null,
    densityKgM3: qiFromNumbers(2600, 2750),
    specificHeatJKgK: qiFromNumbers(780, 840),
    thermalCondWmK: qiFromNumbers(2.4, 3.6),
    yieldStrengthMpa: qiFromNumbers(100, 220),
    youngsModulusGpa: qiFromNumbers(45, 70),
    resistivityOhmM: qiFromNumbers(300, 5000),
    embodiedCo2eKgPerKg: qiFromNumbers(0.01, 0.03),
    holdPoints: ["HP-SOIL-RHO", "HP-GEOTECH-PGA", "HP-EMPIRICAL-MACROSCOPIC"],
    theoremId: "lean4:physics:materials:soil_geotech_hold_points_and_ordering",
  },
  {
    id: "ClayCoastal",
    formula: "Al-Si-O-H-Na-Cl (Saline Coastal Clay Prior)",
    name: "Coastal Saline Clay (Geotechnical Prior)",
    kind: "soil_rock",
    ledgerBucket: "other",
    stoichiometry: buildMassFractionComposition([
      ["O", "0.520"],
      ["Si", "0.260"],
      ["Al", "0.130"],
      ["Fe", "0.040"],
      ["H", "0.020"],
      ["Na", "0.015"],
      ["Cl", "0.015"],
    ]),
    molarMassGmol: null,
    densityKgM3: qiFromNumbers(1600, 2000),
    specificHeatJKgK: qiFromNumbers(1100, 1600),
    thermalCondWmK: qiFromNumbers(0.9, 1.7),
    yieldStrengthMpa: null,
    youngsModulusGpa: qiFromNumbers(0.01, 0.08),
    resistivityOhmM: qiFromNumbers(5, 60),
    embodiedCo2eKgPerKg: qiFromNumbers(0.005, 0.02),
    holdPoints: ["HP-SOIL-RHO", "HP-GEOTECH-PGA", "HP-COAST-CORR", "HP-EMPIRICAL-MACROSCOPIC"],
    theoremId: "lean4:physics:materials:soil_geotech_hold_points_and_ordering",
  },
  {
    id: "SandDry",
    formula: "SiO2-Fe2O3 (Dry Quartz Sand Prior)",
    name: "Dry Siliceous Sand (Geotechnical Prior)",
    kind: "soil_rock",
    ledgerBucket: "other",
    stoichiometry: buildMassFractionComposition([
      ["O", "0.530"],
      ["Si", "0.450"],
      ["Fe", "0.015"],
      ["Al", "0.005"],
    ]),
    molarMassGmol: null,
    densityKgM3: qiFromNumbers(1450, 1700),
    specificHeatJKgK: qiFromNumbers(780, 860),
    thermalCondWmK: qiFromNumbers(0.25, 0.6),
    yieldStrengthMpa: null,
    youngsModulusGpa: qiFromNumbers(0.02, 0.1),
    resistivityOhmM: qiFromNumbers(200, 3000),
    embodiedCo2eKgPerKg: qiFromNumbers(0.005, 0.015),
    holdPoints: ["HP-SOIL-RHO", "HP-GEOTECH-PGA", "HP-EMPIRICAL-MACROSCOPIC"],
    theoremId: "lean4:physics:materials:soil_geotech_hold_points_and_ordering",
  },
  {
    id: "AlluvialSilt",
    formula: "Si-O-Al-Fe-Ca-H (Alluvial Sedimentary Prior)",
    name: "Alluvial Sedimentary Silt / Loam (Geotechnical Prior)",
    kind: "soil_rock",
    ledgerBucket: "other",
    stoichiometry: buildMassFractionComposition([
      ["O", "0.510"],
      ["Si", "0.330"],
      ["Al", "0.090"],
      ["Fe", "0.035"],
      ["Ca", "0.020"],
      ["H", "0.015"],
    ]),
    molarMassGmol: null,
    densityKgM3: qiFromNumbers(1700, 2100),
    specificHeatJKgK: qiFromNumbers(950, 1400),
    thermalCondWmK: qiFromNumbers(1.0, 1.9),
    yieldStrengthMpa: null,
    youngsModulusGpa: qiFromNumbers(0.015, 0.12),
    resistivityOhmM: qiFromNumbers(30, 300),
    embodiedCo2eKgPerKg: qiFromNumbers(0.005, 0.02),
    holdPoints: ["HP-SOIL-RHO", "HP-GEOTECH-PGA", "HP-EMPIRICAL-MACROSCOPIC"],
    theoremId: "lean4:physics:materials:soil_geotech_hold_points_and_ordering",
  },
] as const;

const MATERIAL_BY_ID = new Map<string, CertifiedMaterialSpec>(
  CERTIFIED_MATERIALS.map((m) => [m.id.toLowerCase(), m]),
);

export function getCertifiedMaterial(idOrSymbol: string): CertifiedMaterialSpec | undefined {
  const key = idOrSymbol.trim().toLowerCase();
  const direct = MATERIAL_BY_ID.get(key);
  if (direct) return direct;
  // Common engineering aliases
  if (key === "cu" || key === "copper") return MATERIAL_BY_ID.get("copperetp");
  if (key === "al" || key === "aluminum" || key === "aluminium") return MATERIAL_BY_ID.get("aluminium6061");
  if (key === "steel" || key === "structuralsteel") return MATERIAL_BY_ID.get("carbonsteel");
  if (key === "stainless" || key === "316l") return MATERIAL_BY_ID.get("stainless316l");
  if (key === "cuni") return MATERIAL_BY_ID.get("cuni9010");
  if (key === "concrete") return MATERIAL_BY_ID.get("concreten40");
  return undefined;
}
