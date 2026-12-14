import PactPhysics.Foundation.CODATA

/-!
# Complete 118-Element IUPAC Periodic Table (`PactPhysics.Matter.Elements`)

Exact rational representation of all 118 IUPAC elements (`Z = 1..118`) with physical,
thermal, electrical, electrochemical (galvanic corrosion), and bonding properties:
- `atomicNumber` (`Z = 1..118`), `symbol`, `name`
- `atomicMass` (g/mol, IUPAC standard atomic weights / longest-lived isotope mass number)
- `density` (kg/m³ at standard conditions / condensed phase)
- `meltingPointK` (K)
- `resistivity20C` (`ρ_e(293 K)` in `Ω·m`)
- `tempCoeffAlpha` (`α` in `K⁻¹` for linear `ρ_e(T) = ρ_0 (1 + α (T - 293))`)
- `thermalCondK` (`k` in `W/(m·K)`)
- `specificHeatCp` (`c_p` in `J/(kg·K)`)
- `stdElectrodePotentialV` (`E°` in V vs SHE)
- `bondEnergyKjMol` (cohesive / homonuclear bond energy in kJ/mol)

Proves table cardinality (`= 118`), unique sequential `Z = 1..118`, positivity of all
118 atomic masses, galvanic cell potential ordering (`Cu–Al > 0.30 V` vs `Cu–Cu = 0`),
and temperature-dependent resistivity monotonicity for metals (`Cu`, `Al`, `Fe`).

Pure Lean 4.36 stdlib — zero `sorry`, zero `native_decide`, zero custom axioms.
-/

namespace PactPhysics.Matter

/-- Exact rational physical & electrochemical descriptor for an IUPAC chemical element. -/
structure Element where
  atomicNumber : Nat
  symbol : String
  name : String
  atomicMass : Rat
  density : Rat
  meltingPointK : Rat
  resistivity20C : Rat
  tempCoeffAlpha : Rat
  thermalCondK : Rat
  specificHeatCp : Rat
  stdElectrodePotentialV : Rat
  bondEnergyKjMol : Rat
  deriving DecidableEq, Repr

/-- Compact integer/natural-backed table entry mapped losslessly to exact `Rat` fields. -/
private structure RawElem where
  z : Nat
  sym : String
  nm : String
  massMilli : Nat       -- atomicMass = massMilli / 1000 (g/mol)
  densMilli : Nat       -- density = densMilli / 1000 (kg/m³)
  meltCenti : Nat       -- meltingPointK = meltCenti / 100 (K)
  rho : Rat             -- resistivity20C (Ω·m)
  alphaMicro : Int      -- tempCoeffAlpha = alphaMicro / 1_000_000 (K⁻¹)
  kMilli : Nat          -- thermalCondK = kMilli / 1000 (W/(m·K))
  cpDeci : Nat          -- specificHeatCp = cpDeci / 10 (J/(kg·K))
  e0Centi : Int         -- stdElectrodePotentialV = e0Centi / 100 (V vs SHE)
  bondDeci : Nat        -- bondEnergyKjMol = bondDeci / 10 (kJ/mol)
  deriving Inhabited

private def toElement (r : RawElem) : Element :=
  { atomicNumber := r.z
    symbol := r.sym
    name := r.nm
    atomicMass := (r.massMilli : Rat) / 1000
    density := (r.densMilli : Rat) / 1000
    meltingPointK := (r.meltCenti : Rat) / 100
    resistivity20C := r.rho
    tempCoeffAlpha := (r.alphaMicro : Rat) / 1000000
    thermalCondK := (r.kMilli : Rat) / 1000
    specificHeatCp := (r.cpDeci : Rat) / 10
    stdElectrodePotentialV := (r.e0Centi : Rat) / 100
    bondEnergyKjMol := (r.bondDeci : Rat) / 10 }

/-- Complete 118-element IUPAC periodic table (`Z = 1..118`) in exact rational form.
    Non-metallic / gas / synthetic superheavy elements use nominal condensed or reference
    estimates where standard bulk metallic constants are inapplicable. -/
private def rawPeriodicTable : List RawElem := [
  -- Period 1
  ⟨1,   "H",  "Hydrogen",      1008,      89,    1401, 1000000000,         0,     180, 143040,    0, 4360⟩,
  ⟨2,   "He", "Helium",        4003,     179,      95, 1000000000,         0,     151,  51930,    0,    0⟩,
  -- Period 2
  ⟨3,   "Li", "Lithium",       6940,  534000,   45365, 928 / 10000000000, 4500,  84800,  35820, -304, 1590⟩,
  ⟨4,   "Be", "Beryllium",     9012, 1850000,  156000, 360 / 10000000000, 25000, 200000,  18250, -185, 3240⟩,
  ⟨5,   "B",  "Boron",        10810, 2340000,  234900, 10000,          -7000,  27400,  10260,  -87, 5650⟩,
  ⟨6,   "C",  "Carbon",       12011, 2267000,  382300, 1000 / 100000000, -500, 129000,   7090,   13, 3480⟩,
  ⟨7,   "N",  "Nitrogen",     14007,    1251,    6315, 1000000000,         0,      26,  10400,    0, 9450⟩,
  ⟨8,   "O",  "Oxygen",       15999,    1429,    5436, 1000000000,         0,      27,   9180,  123, 4980⟩,
  ⟨9,   "F",  "Fluorine",     18998,    1696,    5353, 1000000000,         0,      28,   8240,  287, 1590⟩,
  ⟨10,  "Ne", "Neon",         20180,     900,    2456, 1000000000,         0,      49,  10300,    0,    0⟩,
  -- Period 3
  ⟨11,  "Na", "Sodium",       22990,  968000,   37087, 477 / 10000000000, 4300, 142000,  12280, -271, 1070⟩,
  ⟨12,  "Mg", "Magnesium",    24305, 1738000,   92300, 439 / 10000000000, 4200, 156000,  10230, -237, 1470⟩,
  ⟨13,  "Al", "Aluminium",    26982, 2700000,   93347, 282 / 10000000000, 4300, 237000,   8970, -166, 3260⟩,
  ⟨14,  "Si", "Silicon",      28085, 2329000,  168700, 2300,          -75000, 149000,   7050,  -86, 4500⟩,
  ⟨15,  "P",  "Phosphorus",   30974, 1823000,   31730, 1000000000,         0,     236,   7690,   -6, 3160⟩,
  ⟨16,  "S",  "Sulfur",       32060, 2070000,   38836, 1000000000,         0,     205,   7100,  -48, 2770⟩,
  ⟨17,  "Cl", "Chlorine",     35450,    3214,   17160, 1000000000,         0,       9,   4790,  136, 2430⟩,
  ⟨18,  "Ar", "Argon",        39950,    1784,    8380, 1000000000,         0,      18,   5200,    0,    0⟩,
  -- Period 4
  ⟨19,  "K",  "Potassium",    39098,  862000,   33653, 720 / 10000000000, 5700, 102500,   7570, -293,  890⟩,
  ⟨20,  "Ca", "Calcium",      40078, 1550000,  111500, 336 / 10000000000, 4160, 201000,   6470, -287, 1780⟩,
  ⟨21,  "Sc", "Scandium",     44956, 2985000,  181400, 562 / 1000000000,  2820,  15800,   5680, -208, 3780⟩,
  ⟨22,  "Ti", "Titanium",     47867, 4506000,  194100, 420 / 1000000000,  3800,  21900,   5230, -163, 4730⟩,
  ⟨23,  "V",  "Vanadium",     50942, 6110000,  218300, 197 / 1000000000,  3900,  30700,   4890, -118, 5140⟩,
  ⟨24,  "Cr", "Chromium",     51996, 7190000,  218000, 125 / 1000000000,  3000,  93900,   4490,  -74, 3970⟩,
  ⟨25,  "Mn", "Manganese",    54938, 7210000,  151900, 144 / 100000000,   1000,   7810,   4790, -118, 2810⟩,
  ⟨26,  "Fe", "Iron",         55845, 7874000,  181100, 971 / 10000000000, 6510,  80400,   4490,  -44, 4160⟩,
  ⟨27,  "Co", "Cobalt",       58933, 8900000,  176800, 624 / 10000000000, 6040, 100000,   4210,  -28, 4250⟩,
  ⟨28,  "Ni", "Nickel",       58693, 8908000,  172800, 699 / 10000000000, 6000,  90900,   4440,  -25, 4300⟩,
  ⟨29,  "Cu", "Copper",       63546, 8960000,  135777, 168 / 10000000000, 3930, 401000,   3850,   34, 3380⟩,
  ⟨30,  "Zn", "Zinc",         65380, 7140000,   69268, 590 / 10000000000, 4190, 116000,   3880,  -76, 1300⟩,
  ⟨31,  "Ga", "Gallium",      69723, 5910000,   30291, 140 / 1000000000,  4000,  40600,   3710,  -53, 2720⟩,
  ⟨32,  "Ge", "Germanium",    72630, 5323000,  121140, 46 / 100,       -48000,  60200,   3200,   12, 3720⟩,
  ⟨33,  "As", "Arsenic",      74922, 5727000,  109000, 333 / 1000000000,  4200,  50200,   3290,   25, 3020⟩,
  ⟨34,  "Se", "Selenium",     78971, 4810000,   49400, 1000,               0,    519,   3210,  -92, 2270⟩,
  ⟨35,  "Br", "Bromine",      79904, 3102800,   26580, 1000000000,         0,    122,   4740,  107, 1930⟩,
  ⟨36,  "Kr", "Krypton",      83798,    3749,   11579, 1000000000,         0,      9,   2480,    0,    0⟩,
  -- Period 5
  ⟨37,  "Rb", "Rubidium",     85468, 1532000,   31246, 128 / 1000000000,  5200,  58200,   3630, -298,  810⟩,
  ⟨38,  "Sr", "Strontium",    87620, 2640000,  105000, 132 / 1000000000,  3830,  35400,   3010, -289, 1640⟩,
  ⟨39,  "Y",  "Yttrium",      88906, 4472000,  179900, 596 / 1000000000,  2710,  17200,   2980, -237, 4210⟩,
  ⟨40,  "Zr", "Zirconium",    91224, 6520000,  212800, 421 / 1000000000,  4400,  22600,   2780, -145, 6080⟩,
  ⟨41,  "Nb", "Niobium",      92906, 8570000,  275000, 152 / 1000000000,  3950,  53700,   2650, -110, 7260⟩,
  ⟨42,  "Mo", "Molybdenum",   95950, 10280000, 289600, 534 / 10000000000, 4710, 138000,   2510,  -20, 6580⟩,
  ⟨43,  "Tc", "Technetium",   98000, 11500000, 243000, 200 / 1000000000,  3000,  50600,   2400,   40, 6780⟩,
  ⟨44,  "Ru", "Ruthenium",   101070, 12450000, 260700, 710 / 10000000000, 4000, 117000,   2380,   45, 6430⟩,
  ⟨45,  "Rh", "Rhodium",     102906, 12410000, 223700, 433 / 10000000000, 4570, 150000,   2430,   76, 5560⟩,
  ⟨46,  "Pd", "Palladium",   106420, 12023000, 182805, 105 / 1000000000,  3770,  71800,   2440,   95, 3780⟩,
  ⟨47,  "Ag", "Silver",      107868, 10490000, 123493, 159 / 10000000000, 3800, 429000,   2350,   80, 2850⟩,
  ⟨48,  "Cd", "Cadmium",     112414, 8650000,   59422, 727 / 10000000000, 4200,  96600,   2320,  -40, 1120⟩,
  ⟨49,  "In", "Indium",      114818, 7310000,   42975, 837 / 10000000000, 4900,  81800,   2330,  -34, 2430⟩,
  ⟨50,  "Sn", "Tin",         118710, 7265000,   50508, 115 / 1000000000,  4500,  66800,   2280,  -14, 3020⟩,
  ⟨51,  "Sb", "Antimony",    121760, 6697000,   90378, 417 / 1000000000,  3600,  24400,   2070,   21, 2620⟩,
  ⟨52,  "Te", "Tellurium",   127600, 6240000,   72266, 20 / 10000,         0,   3000,   2020,  -57, 1970⟩,
  ⟨53,  "I",  "Iodine",      126904, 4933000,   38685, 10000000,           0,    449,   2140,   54, 1510⟩,
  ⟨54,  "Xe", "Xenon",       131293,    5894,   16140, 1000000000,         0,      6,   1580,    0,    0⟩,
  -- Period 6
  ⟨55,  "Cs", "Caesium",     132905, 1930000,   30159, 205 / 1000000000,  4400,  35900,   2420, -303,  760⟩,
  ⟨56,  "Ba", "Barium",      137327, 3510000,  100000, 332 / 1000000000,  6100,  18400,   2040, -291, 1800⟩,
  ⟨57,  "La", "Lanthanum",   138905, 6162000,  119300, 615 / 1000000000,  2180,  13400,   1950, -238, 4310⟩,
  ⟨58,  "Ce", "Cerium",      140116, 6770000,  106800, 828 / 1000000000,   870,  11300,   1920, -234, 4230⟩,
  ⟨59,  "Pr", "Praseodymium",140908, 6770000,  120800, 700 / 1000000000,  1710,  12500,   1930, -235, 3560⟩,
  ⟨60,  "Nd", "Neodymium",   144242, 7010000,  129700, 643 / 1000000000,  1640,  16500,   1900, -232, 3280⟩,
  ⟨61,  "Pm", "Promethium",  145000, 7260000,  131500, 750 / 1000000000,  1600,  15000,   1850, -229, 3480⟩,
  ⟨62,  "Sm", "Samarium",    150360, 7520000,  134500, 940 / 1000000000,  1480,  13300,   1970, -230, 2070⟩,
  ⟨63,  "Eu", "Europium",    151964, 5244000,  109900, 900 / 1000000000,  4800,  13900,   1820, -199, 1750⟩,
  ⟨64,  "Gd", "Gadolinium",  157250, 7900000,  158500, 131 / 100000000,   1760,  10600,   2360, -228, 3980⟩,
  ⟨65,  "Tb", "Terbium",     158925, 8230000,  162900, 115 / 100000000,   1400,  11100,   1820, -228, 3890⟩,
  ⟨66,  "Dy", "Dysprosium",  162500, 8540000,  168000, 926 / 1000000000,  1190,  10700,   1700, -229, 2900⟩,
  ⟨67,  "Ho", "Holmium",     164930, 8790000,  173400, 814 / 1000000000,  1710,  16200,   1650, -233, 3010⟩,
  ⟨68,  "Er", "Erbium",      167259, 9066000,  180200, 860 / 1000000000,  2010,  14500,   1680, -233, 3170⟩,
  ⟨69,  "Tm", "Thulium",     168934, 9320000,  181800, 676 / 1000000000,  1950,  16900,   1600, -232, 2320⟩,
  ⟨70,  "Yb", "Ytterbium",   173045, 6900000,  109700, 250 / 1000000000,  1300,  38500,   1550, -219, 1520⟩,
  ⟨71,  "Lu", "Lutetium",    174967, 9841000,  192500, 582 / 1000000000,  2400,  16400,   1540, -228, 4280⟩,
  ⟨72,  "Hf", "Hafnium",     178486, 13310000, 250600, 331 / 1000000000,  3800,  23000,   1440, -155, 6190⟩,
  ⟨73,  "Ta", "Tantalum",    180948, 16690000, 329000, 131 / 1000000000,  3830,  57500,   1400,  -60, 7820⟩,
  ⟨74,  "W",  "Tungsten",    183840, 19250000, 369500, 528 / 10000000000, 4500, 173000,   1320,  -12, 8490⟩,
  ⟨75,  "Re", "Rhenium",     186207, 21020000, 345900, 193 / 1000000000,  3950,  48000,   1370,   30, 7700⟩,
  ⟨76,  "Os", "Osmium",      190230, 22590000, 330600, 812 / 10000000000, 4200,  87600,   1300,   85, 7910⟩,
  ⟨77,  "Ir", "Iridium",     192217, 22560000, 271900, 471 / 10000000000, 3925, 147000,   1310,  116, 6650⟩,
  ⟨78,  "Pt", "Platinum",    195084, 21450000, 204140, 106 / 1000000000,  3927,  71600,   1330,  118, 5650⟩,
  ⟨79,  "Au", "Gold",        196967, 19300000, 133733, 244 / 10000000000, 3400, 318000,   1290,  150, 3660⟩,
  ⟨80,  "Hg", "Mercury",     200592, 13534000,  23432, 961 / 1000000000,   890,   8300,   1400,   85,  610⟩,
  ⟨81,  "Tl", "Thallium",    204380, 11850000,  57700, 180 / 1000000000,  4000,  46100,   1290,  -34, 1820⟩,
  ⟨82,  "Pb", "Lead",        207200, 11340000,  60061, 208 / 1000000000,  3900,  35300,   1290,  -13, 1950⟩,
  ⟨83,  "Bi", "Bismuth",     208980,  9780000,  54470, 129 / 100000000,   4200,   7970,   1220,   31, 2070⟩,
  ⟨84,  "Po", "Polonium",    209000,  9196000,  52700, 400 / 1000000000,  4600,  20000,   1250,   76, 1440⟩,
  ⟨85,  "At", "Astatine",    210000,  7000000,  57500, 1000000,            0,   1700,   1400,   30, 1160⟩,
  ⟨86,  "Rn", "Radon",       222000,     9730,  20200, 1000000000,         0,      4,    940,    0,    0⟩,
  -- Period 7
  ⟨87,  "Fr", "Francium",    223000,  2480000,  30000, 300 / 1000000000,  4000,  15000,   1400, -290,  730⟩,
  ⟨88,  "Ra", "Radium",      226000,  5500000,  97300, 100 / 100000000,   4000,  18600,    940, -291, 1590⟩,
  ⟨89,  "Ac", "Actinium",    227000, 10070000, 132300, 600 / 1000000000,  2000,  12000,   1200, -220, 4060⟩,
  ⟨90,  "Th", "Thorium",     232038, 11724000, 202300, 154 / 1000000000,  3800,  54000,   1130, -190, 5980⟩,
  ⟨91,  "Pa", "Protactinium",231036, 15370000, 184100, 177 / 1000000000,  3000,  47000,   1200, -147, 5700⟩,
  ⟨92,  "U",  "Uranium",     238029, 19100000, 140530, 280 / 1000000000,  3400,  27500,   1160, -166, 5330⟩,
  ⟨93,  "Np", "Neptunium",   237000, 20450000,  91700, 122 / 100000000,   2000,   6300,   1240, -179, 4650⟩,
  ⟨94,  "Pu", "Plutonium",   244000, 19816000,  91250, 146 / 100000000,   -210,   6740,   1300, -200, 3450⟩,
  ⟨95,  "Am", "Americium",   243000, 13690000, 144900, 690 / 1000000000,  1500,  10000,   1100, -207, 2840⟩,
  ⟨96,  "Cm", "Curium",      247000, 13510000, 161300, 125 / 100000000,   1500,  10000,   1100, -204, 3870⟩,
  ⟨97,  "Bk", "Berkelium",   247000, 14780000, 125900, 100 / 100000000,   1500,  10000,   1100, -201, 3100⟩,
  ⟨98,  "Cf", "Californium", 251000, 15100000, 117300, 100 / 100000000,   1500,  10000,   1100, -191, 1960⟩,
  ⟨99,  "Es", "Einsteinium", 252000,  8840000, 113300, 100 / 100000000,   1500,  10000,   1100, -198, 1330⟩,
  ⟨100, "Fm", "Fermium",     257000,  9700000, 180000, 100 / 100000000,   1500,  10000,   1100, -207, 1300⟩,
  ⟨101, "Md", "Mendelevium", 258000, 10300000, 110000, 100 / 100000000,   1500,  10000,   1100, -174, 1280⟩,
  ⟨102, "No", "Nobelium",    259000,  9900000, 110000, 100 / 100000000,   1500,  10000,   1100, -120, 1260⟩,
  ⟨103, "Lr", "Lawrencium",  266000, 15600000, 190000, 100 / 100000000,   1500,  10000,   1100, -210, 3410⟩,
  ⟨104, "Rf", "Rutherfordium",267000,23200000, 240000, 100 / 100000000,   1500,  23000,   1100, -167, 5000⟩,
  ⟨105, "Db", "Dubnium",     268000, 29300000, 250000, 100 / 100000000,   1500,  50000,   1100,  -80, 6000⟩,
  ⟨106, "Sg", "Seaborgium",  269000, 35000000, 260000, 100 / 100000000,   1500,  80000,   1100,  -50, 6500⟩,
  ⟨107, "Bh", "Bohrium",     270000, 37100000, 250000, 100 / 100000000,   1500,  40000,   1100,    0, 6000⟩,
  ⟨108, "Hs", "Hassium",     277000, 40700000, 250000, 100 / 100000000,   1500,  60000,   1100,   40, 6000⟩,
  ⟨109, "Mt", "Meitnerium",  278000, 37400000, 250000, 100 / 100000000,   1500,  80000,   1100,   80, 5500⟩,
  ⟨110, "Ds", "Darmstadtium",281000, 34800000, 250000, 100 / 100000000,   1500,  70000,   1100,  100, 5000⟩,
  ⟨111, "Rg", "Roentgenium", 282000, 28700000, 250000, 100 / 100000000,   1500, 100000,   1100,  190, 3500⟩,
  ⟨112, "Cn", "Copernicium", 285000, 14000000,  28300, 100 / 100000000,   1000,  10000,   1100,  210,  400⟩,
  ⟨113, "Nh", "Nihonium",    286000, 16000000,  70000, 100 / 100000000,   1500,  30000,   1100,   60, 1400⟩,
  ⟨114, "Fl", "Flerovium",   289000, 11400000,  20000, 100 / 100000000,   1000,  20000,   1100,   90,  500⟩,
  ⟨115, "Mc", "Moscovium",   290000, 13500000,  67000, 100 / 100000000,   1500,  10000,   1100, -150, 1400⟩,
  ⟨116, "Lv", "Livermorium", 293000, 12900000,  70000, 100 / 100000000,   1500,  10000,   1100,   10, 1300⟩,
  ⟨117, "Ts", "Tennessine",  294000,  7200000,  70000, 10000,              0,   2000,   1000,   20, 1000⟩,
  ⟨118, "Og", "Oganesson",   294000,  7200000,  32500, 1000000,            0,   1000,    900,    0,  200⟩
]

/-- Complete 118-element IUPAC Periodic Table (`Z = 1..118`). -/
def periodicTable : List Element :=
  rawPeriodicTable.map toElement

/-- Lookup an element by atomic number `Z ∈ {1..118}`. -/
def elementByZ (z : Nat) : Option Element :=
  periodicTable.find? (fun el => el.atomicNumber == z)

/-- Direct indexed accessors for key engineering elements (`Z = 1..118`). -/
def elemH  : Element := toElement (rawPeriodicTable[0]!)
def elemLi : Element := toElement (rawPeriodicTable[2]!)
def elemC  : Element := toElement (rawPeriodicTable[5]!)
def elemN  : Element := toElement (rawPeriodicTable[6]!)
def elemO  : Element := toElement (rawPeriodicTable[7]!)
def elemAl : Element := toElement (rawPeriodicTable[12]!)
def elemSi : Element := toElement (rawPeriodicTable[13]!)
def elemP  : Element := toElement (rawPeriodicTable[14]!)
def elemTi : Element := toElement (rawPeriodicTable[21]!)
def elemCr : Element := toElement (rawPeriodicTable[23]!)
def elemFe : Element := toElement (rawPeriodicTable[25]!)
def elemNi : Element := toElement (rawPeriodicTable[27]!)
def elemCu : Element := toElement (rawPeriodicTable[28]!)
def elemZn : Element := toElement (rawPeriodicTable[29]!)
def elemAg : Element := toElement (rawPeriodicTable[46]!)
def elemAu : Element := toElement (rawPeriodicTable[78]!)

theorem elemH_mass  : elemH.atomicMass  = 1008 / 1000 := by
  unfold elemH toElement rawPeriodicTable; simp
theorem elemLi_mass : elemLi.atomicMass = 6940 / 1000 := by
  unfold elemLi toElement rawPeriodicTable; simp
theorem elemC_mass  : elemC.atomicMass  = 12011 / 1000 := by
  unfold elemC toElement rawPeriodicTable; simp
theorem elemN_mass  : elemN.atomicMass  = 14007 / 1000 := by
  unfold elemN toElement rawPeriodicTable; simp
theorem elemO_mass  : elemO.atomicMass  = 15999 / 1000 := by
  unfold elemO toElement rawPeriodicTable; simp
theorem elemSi_mass : elemSi.atomicMass = 28085 / 1000 := by
  unfold elemSi toElement rawPeriodicTable; simp
theorem elemP_mass  : elemP.atomicMass  = 30974 / 1000 := by
  unfold elemP toElement rawPeriodicTable; simp
theorem elemFe_mass : elemFe.atomicMass = 55845 / 1000 := by
  unfold elemFe toElement rawPeriodicTable; simp

/-- Galvanic cell standard electrode potential difference `ΔE° = |E°_a - E°_b|` (V). -/
def galvanicPotentialDiff (a b : Element) : Rat :=
  if a.stdElectrodePotentialV ≤ b.stdElectrodePotentialV then
    b.stdElectrodePotentialV - a.stdElectrodePotentialV
  else
    a.stdElectrodePotentialV - b.stdElectrodePotentialV

/-- Linear temperature-dependent electrical resistivity `ρ_e(T) = ρ_0 · (1 + α · (T - 293))` (Ω·m). -/
def resistivityAtTemp (el : Element) (T_K : Rat) : Rat :=
  el.resistivity20C * (1 + el.tempCoeffAlpha * (T_K - 293))

/-! ## Structural & Physical Theorems -/

/-- The IUPAC periodic table contains exactly 118 elements. -/
theorem periodicTable_length : periodicTable.length = 118 := by
  rfl

/-- Atomic numbers across `periodicTable` are strictly sequential `1, 2, ..., 118`. -/
theorem periodicTable_sequential_Z :
    periodicTable.map Element.atomicNumber = List.range' 1 118 := by
  rfl

/-- Every atomic number in `periodicTable` is unique (no duplicate `Z`). -/
theorem periodicTable_unique_Z :
    (periodicTable.map Element.atomicNumber).Nodup := by
  rw [periodicTable_sequential_Z]
  exact List.nodup_range'

private theorem rat_div_1000_pos {n : Nat} (hn : 0 < n) : (0 : Rat) < (n : Rat) / 1000 := by
  have h1 : (1 : Rat) ≤ (n : Rat) := by
    have hnat : 1 ≤ n := hn
    have hcast : ((1 : Nat) : Rat) ≤ (n : Rat) := Rat.natCast_le_natCast.mpr hnat
    simpa using hcast
  grind

private theorem rawPeriodicTable_massMilli_pos :
    rawPeriodicTable.all (fun r => decide (0 < r.massMilli)) = true := by
  rfl

/-- All 118 IUPAC elements have strictly positive atomic mass (`m > 0 g/mol`). -/
theorem periodicTable_all_positive_mass :
    ∀ el ∈ periodicTable, (0 : Rat) < el.atomicMass := by
  intro el hel
  unfold periodicTable at hel
  rw [List.mem_map] at hel
  rcases hel with ⟨r, hr, rfl⟩
  have hall := List.all_eq_true.mp rawPeriodicTable_massMilli_pos r hr
  have hpos : 0 < r.massMilli := of_decide_eq_true hall
  exact rat_div_1000_pos hpos

/-- Identical metals have zero galvanic potential difference (`ΔE° = 0 V`). -/
theorem galvanic_diff_self_zero (el : Element) :
    galvanicPotentialDiff el el = 0 := by
  unfold galvanicPotentialDiff
  split <;> grind

/-- Galvanic potential difference is symmetric (`ΔE°(a, b) = ΔE°(b, a)`). -/
theorem galvanic_diff_symm (a b : Element) :
    galvanicPotentialDiff a b = galvanicPotentialDiff b a := by
  unfold galvanicPotentialDiff
  split <;> split <;> grind

/-- Galvanic potential difference is always non-negative (`ΔE° ≥ 0`). -/
theorem galvanic_diff_nonneg (a b : Element) :
    0 ≤ galvanicPotentialDiff a b := by
  unfold galvanicPotentialDiff
  split <;> grind

/-- Galvanic corrosion risk ordering:
    `Cu–Al` (`ΔE° = 2.00 V`) strictly exceeds the `0.30 V` harsh-environment galvanic
    corrosion limit and strictly exceeds `Cu–Ni` (`ΔE° = 0.59 V`), while `Cu–Cu = 0 V`. -/
theorem galvanic_corrosion_ordering :
    (3 / 10 : Rat) < galvanicPotentialDiff elemCu elemAl ∧
    galvanicPotentialDiff elemCu elemNi < galvanicPotentialDiff elemCu elemAl ∧
    galvanicPotentialDiff elemCu elemCu = 0 := by
  refine ⟨?_, ?_, galvanic_diff_self_zero elemCu⟩
  · unfold galvanicPotentialDiff elemCu elemAl toElement rawPeriodicTable
    simp only [List.getElem!_eq_getElem?_getD, List.getElem?_cons_succ, List.getElem?_cons_zero,
      Option.getD_some]
    split <;> grind
  · unfold galvanicPotentialDiff elemCu elemNi elemAl toElement rawPeriodicTable
    simp only [List.getElem!_eq_getElem?_getD, List.getElem?_cons_succ, List.getElem?_cons_zero,
      Option.getD_some]
    split <;> split <;> grind

/-- General monotonicity of linear metallic resistivity `ρ_e(T)` whenever `ρ_0 > 0` and `α > 0`. -/
theorem resistivity_mono_of_pos_alpha (el : Element)
    (hrho : 0 < el.resistivity20C) (halpha : 0 < el.tempCoeffAlpha) :
    ∀ T1 T2 : Rat, T1 < T2 → resistivityAtTemp el T1 < resistivityAtTemp el T2 := by
  intro T1 T2 hlt
  unfold resistivityAtTemp
  have hdiff : 0 < T2 - T1 := by grind
  have hprod1 : 0 < el.tempCoeffAlpha * (T2 - T1) := Rat.mul_pos halpha hdiff
  have hprod2 : 0 < el.resistivity20C * (el.tempCoeffAlpha * (T2 - T1)) :=
    Rat.mul_pos hrho hprod1
  grind

/-- Certified temperature-dependent resistivity monotonicity for engineering conductors
    Copper (`Cu`), Aluminium (`Al`), and Iron (`Fe`). -/
theorem resistivity_mono_cu_al_fe :
    (∀ T1 T2 : Rat, T1 < T2 → resistivityAtTemp elemCu T1 < resistivityAtTemp elemCu T2) ∧
    (∀ T1 T2 : Rat, T1 < T2 → resistivityAtTemp elemAl T1 < resistivityAtTemp elemAl T2) ∧
    (∀ T1 T2 : Rat, T1 < T2 → resistivityAtTemp elemFe T1 < resistivityAtTemp elemFe T2) := by
  refine ⟨?_, ?_, ?_⟩
  · apply resistivity_mono_of_pos_alpha
    · unfold elemCu toElement rawPeriodicTable
      simp only [List.getElem!_eq_getElem?_getD, List.getElem?_cons_succ, List.getElem?_cons_zero,
        Option.getD_some]; grind
    · unfold elemCu toElement rawPeriodicTable
      simp only [List.getElem!_eq_getElem?_getD, List.getElem?_cons_succ, List.getElem?_cons_zero,
        Option.getD_some]; grind
  · apply resistivity_mono_of_pos_alpha
    · unfold elemAl toElement rawPeriodicTable
      simp only [List.getElem!_eq_getElem?_getD, List.getElem?_cons_succ, List.getElem?_cons_zero,
        Option.getD_some]; grind
    · unfold elemAl toElement rawPeriodicTable
      simp only [List.getElem!_eq_getElem?_getD, List.getElem?_cons_succ, List.getElem?_cons_zero,
        Option.getD_some]; grind
  · apply resistivity_mono_of_pos_alpha
    · unfold elemFe toElement rawPeriodicTable
      simp only [List.getElem!_eq_getElem?_getD, List.getElem?_cons_succ, List.getElem?_cons_zero,
        Option.getD_some]; grind
    · unfold elemFe toElement rawPeriodicTable
      simp only [List.getElem!_eq_getElem?_getD, List.getElem?_cons_succ, List.getElem?_cons_zero,
        Option.getD_some]; grind

end PactPhysics.Matter
