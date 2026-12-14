/**
 * Exact BigInt Rational Interval Arithmetic & CODATA 2022 Certified Constants.
 *
 * Pure browser-safe module (zero Node-only imports, zero sibling-slice imports,
 * zero external dependencies). Mirrors `PactPhysics.Foundation.CODATA` and
 * `PactSolarPhysics.Foundation.Interval` in Lean 4.36 with outward-rounded
 * exact rational endpoints — zero uncertified floating-point drift.
 */

export type Rational = readonly [bigint, bigint];

export interface QInterval {
  readonly lo: Rational;
  readonly hi: Rational;
}

export type SerializedRational = readonly [string, string];

export interface SerializedQInterval {
  readonly lo: SerializedRational;
  readonly hi: SerializedRational;
  readonly loApprox: number;
  readonly hiApprox: number;
}

function absBigInt(x: bigint): bigint {
  return x < 0n ? -x : x;
}

export function gcdBigInt(a: bigint, b: bigint): bigint {
  let x = absBigInt(a);
  let y = absBigInt(b);
  while (y !== 0n) {
    const r = x % y;
    x = y;
    y = r;
  }
  return x === 0n ? 1n : x;
}

export function qFromRatio(num: bigint, den: bigint = 1n): Rational {
  if (den === 0n) {
    throw new RangeError("Rational denominator cannot be zero");
  }
  if (num === 0n) {
    return [0n, 1n];
  }
  const sign = den < 0n ? -1n : 1n;
  const n = num * sign;
  const d = den * sign;
  const g = gcdBigInt(n, d);
  return [n / g, d / g];
}

export function qFromInt(value: number | bigint): Rational {
  if (typeof value === "bigint") {
    return [value, 1n];
  }
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`Expected safe integer, received ${String(value)}`);
  }
  return [BigInt(value), 1n];
}

const DECIMAL_RE = /^([+-])?(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/;

/**
 * Parses an exact decimal string (including scientific notation) into a normalized
 * exact BigInt rational with zero floating-point rounding.
 */
export function qFromDecimalString(raw: string): Rational {
  const trimmed = raw.trim();
  const match = DECIMAL_RE.exec(trimmed);
  if (!match) {
    throw new RangeError(`Invalid decimal rational string: '${raw}'`);
  }
  const sign = match[1] === "-" ? -1n : 1n;
  const intPart = match[2] ?? "0";
  const fracPart = match[3] ?? match[4] ?? "";
  const expPart = match[5] ? Number.parseInt(match[5], 10) : 0;
  if (!Number.isSafeInteger(expPart) || Math.abs(expPart) > 200) {
    throw new RangeError(`Rational decimal exponent out of bounds: '${raw}'`);
  }
  const digits = BigInt(`${intPart}${fracPart}`);
  if (digits === 0n) {
    return [0n, 1n];
  }
  const netExp = expPart - fracPart.length;
  if (netExp >= 0) {
    return [sign * digits * 10n ** BigInt(netExp), 1n];
  }
  return qFromRatio(sign * digits, 10n ** BigInt(-netExp));
}

/**
 * Converts a finite JS number to its exact decimal rational representation.
 * Rejects NaN and ±Infinity fail-closed.
 */
export function qFromNumber(value: number): Rational {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new RangeError(`Expected finite number, received ${String(value)}`);
  }
  if (Object.is(value, -0) || value === 0) {
    return [0n, 1n];
  }
  return qFromDecimalString(value.toString());
}

export function qNeg(a: Rational): Rational {
  return a[0] === 0n ? [0n, 1n] : [-a[0], a[1]];
}

export function qAbs(a: Rational): Rational {
  return a[0] < 0n ? [-a[0], a[1]] : a;
}

export function qAdd(a: Rational, b: Rational): Rational {
  return qFromRatio(a[0] * b[1] + b[0] * a[1], a[1] * b[1]);
}

export function qSub(a: Rational, b: Rational): Rational {
  return qFromRatio(a[0] * b[1] - b[0] * a[1], a[1] * b[1]);
}

export function qMul(a: Rational, b: Rational): Rational {
  return qFromRatio(a[0] * b[0], a[1] * b[1]);
}

export function qDiv(a: Rational, b: Rational): Rational {
  if (b[0] === 0n) {
    throw new RangeError("Division by zero rational");
  }
  return qFromRatio(a[0] * b[1], a[1] * b[0]);
}

export function qPowNat(a: Rational, exp: number): Rational {
  if (!Number.isInteger(exp) || exp < 0 || exp > 64) {
    throw new RangeError(`Exponent must be integer in [0, 64], received ${String(exp)}`);
  }
  if (exp === 0) {
    return [1n, 1n];
  }
  const e = BigInt(exp);
  return qFromRatio(a[0] ** e, a[1] ** e);
}

export function qCmp(a: Rational, b: Rational): -1 | 0 | 1 {
  const lhs = a[0] * b[1];
  const rhs = b[0] * a[1];
  if (lhs < rhs) return -1;
  if (lhs > rhs) return 1;
  return 0;
}

export function qEq(a: Rational, b: Rational): boolean {
  return a[0] * b[1] === b[0] * a[1];
}

export function qLt(a: Rational, b: Rational): boolean {
  return a[0] * b[1] < b[0] * a[1];
}

export function qLe(a: Rational, b: Rational): boolean {
  return a[0] * b[1] <= b[0] * a[1];
}

export function qGt(a: Rational, b: Rational): boolean {
  return a[0] * b[1] > b[0] * a[1];
}

export function qGe(a: Rational, b: Rational): boolean {
  return a[0] * b[1] >= b[0] * a[1];
}

export function qMin(a: Rational, b: Rational): Rational {
  return qLe(a, b) ? a : b;
}

export function qMax(a: Rational, b: Rational): Rational {
  return qGe(a, b) ? a : b;
}

/**
 * Converts a normalized rational to a display JS number without overflowing on large BigInts.
 */
export function qToNumber(a: Rational): number {
  if (a[0] === 0n) {
    return 0;
  }
  const sign = a[0] < 0n ? -1 : 1;
  const num = absBigInt(a[0]);
  const den = a[1];
  // Scale by 10^12 for safe precision regardless of numerator/denominator bit-length
  const scale = 1_000_000_000_000n;
  const scaled = (num * scale) / den;
  if (scaled <= BigInt(Number.MAX_SAFE_INTEGER)) {
    return (sign * Number(scaled)) / 1e12;
  }
  const numStr = num.toString();
  const denStr = den.toString();
  const expDiff = numStr.length - denStr.length;
  const numLead = Number(numStr.slice(0, 15));
  const denLead = Number(denStr.slice(0, 15));
  const leadScale = Math.pow(10, expDiff - (Math.min(numStr.length, 15) - Math.min(denStr.length, 15)));
  return sign * (numLead / denLead) * leadScale;
}

export function qFloorScale(a: Rational, scaleDen: bigint): Rational {
  // Largest k / scaleDen <= a[0] / a[1]
  const prod = a[0] * scaleDen;
  let k = prod / a[1];
  if (prod < 0n && prod % a[1] !== 0n) {
    k -= 1n;
  }
  return qFromRatio(k, scaleDen);
}

export function qCeilScale(a: Rational, scaleDen: bigint): Rational {
  // Smallest k / scaleDen >= a[0] / a[1]
  const prod = a[0] * scaleDen;
  let k = prod / a[1];
  if (prod > 0n && prod % a[1] !== 0n) {
    k += 1n;
  }
  return qFromRatio(k, scaleDen);
}

export const Q_ZERO: Rational = [0n, 1n];
export const Q_ONE: Rational = [1n, 1n];

// ── Certified Rational Interval Operations ──

export function qiFromBounds(lo: Rational, hi: Rational): QInterval {
  if (qGt(lo, hi)) {
    throw new RangeError(`Invalid interval: lo (${lo[0]}/${lo[1]}) > hi (${hi[0]}/${hi[1]})`);
  }
  return { lo, hi };
}

export function qiPoint(value: Rational): QInterval {
  return { lo: value, hi: value };
}

export function qiFromNumbers(lo: number, hi: number): QInterval {
  return qiFromBounds(qFromNumber(lo), qFromNumber(hi));
}

export function qiFromDecimalStrings(lo: string, hi: string): QInterval {
  return qiFromBounds(qFromDecimalString(lo), qFromDecimalString(hi));
}

/**
 * Outward-rounded bounding to a compact decimal denominator so deep expressions
 * remain fast while strictly preserving soundness (`result.lo <= a.lo` and `a.hi <= result.hi`).
 */
export function qiOutwardBound(a: QInterval, scaleDen: bigint = 1_000_000_000n): QInterval {
  return {
    lo: qFloorScale(a.lo, scaleDen),
    hi: qCeilScale(a.hi, scaleDen),
  };
}

export function qiAdd(a: QInterval, b: QInterval): QInterval {
  return {
    lo: qAdd(a.lo, b.lo),
    hi: qAdd(a.hi, b.hi),
  };
}

export function qiNeg(a: QInterval): QInterval {
  return {
    lo: qNeg(a.hi),
    hi: qNeg(a.lo),
  };
}

export function qiSub(a: QInterval, b: QInterval): QInterval {
  return {
    lo: qSub(a.lo, b.hi),
    hi: qSub(a.hi, b.lo),
  };
}

export function qiMul(a: QInterval, b: QInterval): QInterval {
  const p1 = qMul(a.lo, b.lo);
  const p2 = qMul(a.lo, b.hi);
  const p3 = qMul(a.hi, b.lo);
  const p4 = qMul(a.hi, b.hi);
  return {
    lo: qMin(qMin(p1, p2), qMin(p3, p4)),
    hi: qMax(qMax(p1, p2), qMax(p3, p4)),
  };
}

export function qiScale(a: QInterval, k: Rational): QInterval {
  return qiMul(a, qiPoint(k));
}

export function qiDiv(a: QInterval, b: QInterval): QInterval {
  if (qLe(b.lo, Q_ZERO) && qGe(b.hi, Q_ZERO)) {
    throw new RangeError("Interval division by zero-straddling interval is forbidden");
  }
  const invB: QInterval = {
    lo: qDiv(Q_ONE, b.hi),
    hi: qDiv(Q_ONE, b.lo),
  };
  return qiMul(a, invB);
}

/**
 * Tight interval squaring exploiting x² >= 0 when 0 ∈ A (mirrors `mem_sq` in Lean 4).
 */
export function qiSq(a: QInterval): QInterval {
  const loSq = qMul(a.lo, a.lo);
  const hiSq = qMul(a.hi, a.hi);
  if (qLe(a.lo, Q_ZERO) && qGe(a.hi, Q_ZERO)) {
    return { lo: Q_ZERO, hi: qMax(loSq, hiSq) };
  }
  return { lo: qMin(loSq, hiSq), hi: qMax(loSq, hiSq) };
}

export function qiPowNat(a: QInterval, n: number): QInterval {
  if (!Number.isInteger(n) || n < 0 || n > 16) {
    throw new RangeError(`Interval integer power must be in [0, 16], received ${String(n)}`);
  }
  if (n === 0) return qiPoint(Q_ONE);
  if (n === 1) return a;
  if (n === 2) return qiSq(a);
  if (n % 2 === 0) {
    const half = qiPowNat(a, n / 2);
    return qiSq(half);
  }
  // Odd power is monotone increasing on all reals
  return {
    lo: qPowNat(a.lo, n),
    hi: qPowNat(a.hi, n),
  };
}

function isqrtBigInt(n: bigint): bigint {
  if (n < 0n) {
    throw new RangeError("Cannot take integer square root of negative BigInt");
  }
  if (n < 2n) {
    return n;
  }
  let x = n;
  let y = (x + 1n) >> 1n;
  while (y < x) {
    x = y;
    y = (x + n / x) >> 1n;
  }
  return x;
}

/**
 * Certified outward-rounded rational interval square root using pure BigInt Newton-Raphson.
 * Guarantees `out.lo² <= a.lo` and `a.hi <= out.hi²`.
 */
export function qiSqrt(a: QInterval, precisionDigits: number = 10): QInterval {
  if (qLt(a.lo, Q_ZERO)) {
    throw new RangeError("Interval sqrt requires non-negative lower bound");
  }
  const scale = 10n ** BigInt(precisionDigits);
  const scaleSq = scale * scale;

  // Floor sqrt of a.lo = p / q
  const loScaledFloor = (a.lo[0] * scaleSq) / a.lo[1];
  const rLo = isqrtBigInt(loScaledFloor);

  // Ceil sqrt of a.hi = p / q
  const hiScaledCeil = (a.hi[0] * scaleSq + a.hi[1] - 1n) / a.hi[1];
  let rHi = isqrtBigInt(hiScaledCeil);
  if (rHi * rHi < hiScaledCeil) {
    rHi += 1n;
  }
  return qiFromBounds(qFromRatio(rLo, scale), qFromRatio(rHi, scale));
}

const LN_2_INTERVAL: QInterval = qiFromBounds(
  qFromRatio(693_147_180_559n, 1_000_000_000_000n),
  qFromRatio(693_147_180_560n, 1_000_000_000_000n),
);

const LN_10_INTERVAL: QInterval = qiFromBounds(
  qFromRatio(2_302_585_092_994n, 1_000_000_000_000n),
  qFromRatio(2_302_585_092_995n, 1_000_000_000_000n),
);

/**
 * Certified outward-rounded rational enclosure of ln(x) for positive rational x.
 * Reduces x -> z ∈ [1, 2) via powers of 2, then applies exact positive Taylor series
 * ln(z) = 2 * sum_{m=0}^{N-1} t^(2m+1)/(2m+1) + R_N with t = (z-1)/(z+1) ∈ [0, 1/3).
 */
function lnPositiveRationalInterval(x: Rational): QInterval {
  if (qLe(x, Q_ZERO)) {
    throw new RangeError("ln requires strictly positive argument");
  }
  let z = x;
  let k2 = 0n;
  const Q_TWO: Rational = [2n, 1n];
  while (qGe(z, Q_TWO)) {
    z = qDiv(z, Q_TWO);
    k2 += 1n;
  }
  while (qLt(z, Q_ONE)) {
    z = qMul(z, Q_TWO);
    k2 -= 1n;
  }
  // Now z ∈ [1, 2), so t = (z - 1) / (z + 1) ∈ [0, 1/3)
  const t = qDiv(qSub(z, Q_ONE), qAdd(z, Q_ONE));
  const tSq = qMul(t, t);
  let term = t;
  let sumLo: Rational = Q_ZERO;
  const TERMS = 9;
  for (let m = 0; m < TERMS; m += 1) {
    const denom = BigInt(2 * m + 1);
    sumLo = qAdd(sumLo, qDiv(term, [denom, 1n]));
    term = qMul(term, tSq);
  }
  // Exact remainder upper bound: term / ((2*TERMS + 1) * (1 - t^2))
  const oneMinusTSq = qSub(Q_ONE, tSq);
  const remUpper = qDiv(term, qMul([BigInt(2 * TERMS + 1), 1n], oneMinusTSq));
  const lnZ: QInterval = qiOutwardBound(
    qiFromBounds(qMul(Q_TWO, sumLo), qMul(Q_TWO, qAdd(sumLo, remUpper))),
    1_000_000_000n,
  );
  if (k2 === 0n) {
    return lnZ;
  }
  const shift = qiScale(LN_2_INTERVAL, [k2, 1n]);
  return qiOutwardBound(qiAdd(lnZ, shift), 1_000_000_000n);
}

/**
 * Certified outward-rounded rational enclosure of log10(A) for strictly positive interval A.
 * Uses exact power-of-10 reduction + certified rational ln bounds — zero floating-point math.
 */
export function qiLog10(a: QInterval): QInterval {
  if (qLe(a.lo, Q_ZERO)) {
    throw new RangeError("Interval log10 requires strictly positive lower bound");
  }
  const lnLo = lnPositiveRationalInterval(a.lo);
  const lnHi = lnPositiveRationalInterval(a.hi);
  const logLo = qiDiv(lnLo, LN_10_INTERVAL);
  const logHi = qiDiv(lnHi, LN_10_INTERVAL);
  return qiOutwardBound(qiFromBounds(logLo.lo, logHi.hi), 1_000_000_000n);
}

export function qiContains(a: QInterval, x: Rational): boolean {
  return qLe(a.lo, x) && qLe(x, a.hi);
}

/**
 * Certified proof that EVERY x ∈ A satisfies x <= y for EVERY y ∈ B.
 */
export function qiIsLessOrEqual(a: QInterval, b: QInterval): boolean {
  return qLe(a.hi, b.lo);
}

/**
 * Certified proof that EVERY x ∈ A satisfies x < y for EVERY y ∈ B.
 */
export function qiIsStrictlyLess(a: QInterval, b: QInterval): boolean {
  return qLt(a.hi, b.lo);
}

/**
 * Certified disjointness of two closed intervals (true iff A ∩ B = ∅).
 */
export function qiDisjoint(a: QInterval, b: QInterval): boolean {
  return qLt(a.hi, b.lo) || qLt(b.hi, a.lo);
}

/**
 * Certified margin `limit - actual`: positive lower bound proves `actual < limit` for all points in both intervals.
 */
export function qiMargin(limit: QInterval, actual: QInterval): QInterval {
  return qiSub(limit, actual);
}

export function serializeQInterval(iv: QInterval): SerializedQInterval {
  return {
    lo: [iv.lo[0].toString(), iv.lo[1].toString()],
    hi: [iv.hi[0].toString(), iv.hi[1].toString()],
    loApprox: Number(qToNumber(iv.lo).toPrecision(10)),
    hiApprox: Number(qToNumber(iv.hi).toPrecision(10)),
  };
}

// ── CODATA 2022 Certified Physical Constants (SI 2019 Exact Definitions & Certified Bounds) ──

export interface CodataConstantEntry {
  readonly symbol: string;
  readonly name: string;
  readonly unit: string;
  readonly exact: boolean;
  readonly interval: QInterval;
  readonly theoremId: string;
}

export const CODATA_2022 = {
  /** Speed of light in vacuum c = 299,792,458 m/s (exact SI 2019). */
  c: qiPoint([299_792_458n, 1n]),
  /** Planck constant h = 6.62607015e-34 J·s (exact SI 2019). */
  h: qiPoint(qFromRatio(662_607_015n, 10n ** 42n)),
  /** Elementary charge e = 1.602176634e-19 C (exact SI 2019). */
  e: qiPoint(qFromRatio(1_602_176_634n, 10n ** 28n)),
  /** Boltzmann constant k_B = 1.380649e-23 J/K (exact SI 2019). */
  kB: qiPoint(qFromRatio(1_380_649n, 10n ** 29n)),
  /** Avogadro constant N_A = 6.02214076e23 mol^-1 (exact SI 2019). */
  NA: qiPoint([602_214_076n * 10n ** 15n, 1n]),
  /** Molar gas constant R = N_A * k_B = 8.31446261815324 J/(mol·K) (exact). */
  R: qiPoint(qMul([602_214_076n * 10n ** 15n, 1n], qFromRatio(1_380_649n, 10n ** 29n))),
  /** Faraday constant F = N_A * e = 96485.3321233100184 C/mol (exact). */
  F: qiPoint(qMul([602_214_076n * 10n ** 15n, 1n], qFromRatio(1_602_176_634n, 10n ** 28n))),
  /** Standard gravity g_0 = 9.80665 m/s^2 (exact BIPM). */
  g: qiPoint(qFromRatio(980_665n, 100_000n)),
  /** Stefan-Boltzmann constant sigma_SB in W/(m^2·K^4) (certified CODATA 2022 interval). */
  sigmaSB: qiFromBounds(
    qFromRatio(5_670_374_419n, 10n ** 17n),
    qFromRatio(5_670_374_420n, 10n ** 17n),
  ),
  /** Vacuum electric permittivity epsilon_0 = 8.8541878188(14)e-12 F/m (certified CODATA 2022 interval). */
  epsilon0: qiFromBounds(
    qFromRatio(88_541_878_174n, 10n ** 22n),
    qFromRatio(88_541_878_202n, 10n ** 22n),
  ),
  /** Vacuum magnetic permeability mu_0 = 1.25663706127(20)e-6 H/m (certified CODATA 2022 interval). */
  mu0: qiFromBounds(
    qFromRatio(125_663_706_107n, 10n ** 17n),
    qFromRatio(125_663_706_147n, 10n ** 17n),
  ),
  /** Mathematical constant pi (certified rational enclosure). */
  pi: qiFromBounds(
    qFromRatio(3_141_592_653_589_793n, 10n ** 15n),
    qFromRatio(3_141_592_653_589_794n, 10n ** 15n),
  ),
  /** Celsius-to-Kelvin offset 273.15 K (exact). */
  kelvinOffset: qiPoint(qFromRatio(27_315n, 100n)),
} as const;

export const CODATA_2022_CATALOG: readonly CodataConstantEntry[] = [
  {
    symbol: "c",
    name: "Speed of light in vacuum",
    unit: "m/s",
    exact: true,
    interval: CODATA_2022.c,
    theoremId: "lean4:physics:codata:constants_positive",
  },
  {
    symbol: "h",
    name: "Planck constant",
    unit: "J·s",
    exact: true,
    interval: CODATA_2022.h,
    theoremId: "lean4:physics:codata:constants_positive",
  },
  {
    symbol: "e",
    name: "Elementary charge",
    unit: "C",
    exact: true,
    interval: CODATA_2022.e,
    theoremId: "lean4:physics:codata:constants_positive",
  },
  {
    symbol: "k_B",
    name: "Boltzmann constant",
    unit: "J/K",
    exact: true,
    interval: CODATA_2022.kB,
    theoremId: "lean4:physics:codata:constants_positive",
  },
  {
    symbol: "N_A",
    name: "Avogadro constant",
    unit: "mol^-1",
    exact: true,
    interval: CODATA_2022.NA,
    theoremId: "lean4:physics:codata:constants_positive",
  },
  {
    symbol: "R",
    name: "Molar gas constant (N_A · k_B)",
    unit: "J/(mol·K)",
    exact: true,
    interval: CODATA_2022.R,
    theoremId: "lean4:physics:codata:molar_gas_identity",
  },
  {
    symbol: "F",
    name: "Faraday constant (N_A · e)",
    unit: "C/mol",
    exact: true,
    interval: CODATA_2022.F,
    theoremId: "lean4:physics:codata:faraday_identity",
  },
  {
    symbol: "sigma_SB",
    name: "Stefan-Boltzmann constant",
    unit: "W/(m^2·K^4)",
    exact: false,
    interval: CODATA_2022.sigmaSB,
    theoremId: "lean4:physics:codata:stefan_boltzmann_certified",
  },
  {
    symbol: "epsilon_0",
    name: "Vacuum electric permittivity",
    unit: "F/m",
    exact: false,
    interval: CODATA_2022.epsilon0,
    theoremId: "lean4:physics:codata:maxwell_c2_mu0_eps0",
  },
  {
    symbol: "mu_0",
    name: "Vacuum magnetic permeability",
    unit: "H/m",
    exact: false,
    interval: CODATA_2022.mu0,
    theoremId: "lean4:physics:codata:maxwell_c2_mu0_eps0",
  },
  {
    symbol: "g",
    name: "Standard acceleration of gravity",
    unit: "m/s^2",
    exact: true,
    interval: CODATA_2022.g,
    theoremId: "lean4:physics:codata:constants_positive",
  },
] as const;
