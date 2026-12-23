/* eslint-disable no-loss-of-precision */
/**
 * Deterministic inferential and multivariate statistics.
 * Every function is pure and excludes missing values (pairwise for two-variable methods).
 */
import { describe, median } from "./descriptive";

export function mean(xs: number[]): number | null {
  let scale = 0;
  for (const x of xs) {
    if (Number.isFinite(x)) scale = Math.max(scale, Math.abs(x));
  }
  if (scale === 0) return xs.some(Number.isFinite) ? 0 : null;

  let normalizedMean = 0;
  let n = 0;
  for (const x of xs) {
    if (!Number.isFinite(x)) continue;
    n++;
    normalizedMean += (x / scale - normalizedMean) / n;
  }
  return normalizedMean * scale;
}

/** Linear-interpolated quantile (Hyndman & Fan type 7, the R/Excel default). */
export function quantile(sorted: number[], p: number): number | null {
  const values = sorted.filter(Number.isFinite);
  if (values.length === 0 || !Number.isFinite(p) || p < 0 || p > 1) return null;
  const h = (values.length - 1) * p;
  const lo = Math.floor(h);
  const hi = Math.ceil(h);
  if (lo === hi) return values[lo]!;
  const fraction = h - lo;
  return values[lo]! * (1 - fraction) + values[hi]! * fraction;
}

// ---------- special functions (Numerical Recipes style) ----------
function logGamma(x: number): number {
  const c = [
    76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155,
    0.1208650973866179e-2, -0.5395239384953e-5,
  ];
  let y = x;
  const tmp = x + 5.5 - (x + 0.5) * Math.log(x + 5.5);
  let ser = 1.000000000190015;
  for (const ci of c) ser += ci / ++y;
  return -tmp + Math.log((2.5066282746310005 * ser) / x);
}
function betacf(a: number, b: number, x: number): number {
  const MAXIT = 300,
    EPS = 3e-14,
    FPMIN = 1e-300;
  let c = 1,
    d = 1 - ((a + b) * x) / (a + 1);
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= MAXIT; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((a - 1 + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    h *= d * c;
    aa = (-(a + m) * (a + b + m) * x) / ((a + m2) * (a + 1 + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < EPS) break;
  }
  return h;
}
/** Regularised incomplete beta I_x(a, b). */
export function incBeta(x: number, a: number, b: number): number | null {
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(a) ||
    !Number.isFinite(b) ||
    a <= 0 ||
    b <= 0 ||
    x < 0 ||
    x > 1
  ) {
    return null;
  }
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(
    logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x),
  );
  const result =
    x < (a + 1) / (a + b + 2) ? (bt * betacf(a, b, x)) / a : 1 - (bt * betacf(b, a, 1 - x)) / b;
  return Number.isFinite(result) ? Number(Math.min(1, Math.max(0, result)).toFixed(12)) : null;
}
/** Two-sided p-value for Student's t with df degrees of freedom. */
export function tTwoSidedP(t: number, df: number): number | null {
  if (Number.isNaN(t) || !Number.isFinite(df) || df <= 0) return null;
  if (!Number.isFinite(t)) return 0;
  return incBeta(df / (df + t * t), df / 2, 0.5);
}
/** Upper-tail p-value of the F distribution. */
export function fUpperP(f: number, d1: number, d2: number): number | null {
  if (
    !Number.isFinite(d1) ||
    !Number.isFinite(d2) ||
    d1 <= 0 ||
    d2 <= 0 ||
    f < 0 ||
    Number.isNaN(f)
  ) {
    return null;
  }
  if (!Number.isFinite(f)) return 0;
  return incBeta(d2 / (d2 + d1 * f), d2 / 2, d1 / 2);
}
function gammaP(a: number, x: number): number {
  if (x <= 0) return 0;
  if (x < a + 1) {
    let sum = 1 / a,
      del = sum,
      ap = a;
    for (let n = 0; n < 500; n++) {
      ap++;
      del *= x / ap;
      sum += del;
      if (Math.abs(del) < Math.abs(sum) * 3e-14) break;
    }
    return sum * Math.exp(-x + a * Math.log(x) - logGamma(a));
  }
  let b = x + 1 - a,
    c = 1e300,
    d = 1 / b,
    h = d;
  for (let i = 1; i < 500; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < 1e-300) d = 1e-300;
    c = b + an / c;
    if (Math.abs(c) < 1e-300) c = 1e-300;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 3e-14) break;
  }
  return 1 - Math.exp(-x + a * Math.log(x) - logGamma(a)) * h;
}
/** Upper-tail p-value of the chi-square distribution. */
export function chiSqUpperP(x: number, df: number): number | null {
  if (!Number.isFinite(df) || df <= 0 || Number.isNaN(x) || x < 0) return null;
  if (!Number.isFinite(x)) return 0;
  return 1 - gammaP(df / 2, x / 2);
}

// ---------- methods ----------
export interface CorrelationResult {
  method: "pearson" | "spearman";
  n: number;
  r: number | null;
  pValue: number | null;
  note?: string;
}

function ranks(xs: number[]): number[] {
  const idx = xs.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0]);
  const r = new Array<number>(xs.length);
  let i = 0;
  while (i < idx.length) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1]![0] === idx[i]![0]) j++;
    const avg = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) r[idx[k]![1]] = avg;
    i = j + 1;
  }
  return r;
}

function maxAbsolute(xs: number[]): number {
  let max = 0;
  for (const x of xs) max = Math.max(max, Math.abs(x));
  return max;
}

function scaleRatio(value: number, numerator: number, denominator: number): number {
  if (value === 0 || numerator === 0) return 0;
  const direct = (value * numerator) / denominator;
  if (Number.isFinite(direct) && direct !== 0) return direct;

  const exponent = Math.log2(Math.abs(value)) + Math.log2(numerator) - Math.log2(denominator);
  const sign = Math.sign(value);
  if (exponent > 1023) return sign * Number.POSITIVE_INFINITY;
  if (exponent < -1074) return sign * 0;
  return sign * 2 ** exponent;
}

function pearsonRaw(x: number[], y: number[]): number | null {
  const scaleX = maxAbsolute(x);
  const scaleY = maxAbsolute(y);
  if (scaleX === 0 || scaleY === 0) return null;
  const normalizedX = x.map((value) => value / scaleX);
  const normalizedY = y.map((value) => value / scaleY);
  const mx = mean(normalizedX);
  const my = mean(normalizedY);
  if (mx === null || my === null) return null;
  let sxy = 0,
    sxx = 0,
    syy = 0;
  for (let i = 0; i < x.length; i++) {
    const dx = normalizedX[i]! - mx;
    const dy = normalizedY[i]! - my;
    sxy += dx * dy;
    sxx += dx * dx;
    syy += dy * dy;
  }
  const r = sxx === 0 || syy === 0 ? null : sxy / Math.sqrt(sxx * syy);
  return r !== null && Number.isFinite(r) ? r : null;
}

export interface PairedPoint {
  x: number;
  y: number;
  rowIndex: number;
}

/** Extract paired numeric points retaining the original row index. */
export function extractPairedPoints(a: (number | null)[], b: (number | null)[]): PairedPoint[] {
  const points: PairedPoint[] = [];
  const limit = Math.min(a.length, b.length);
  for (let i = 0; i < limit; i++) {
    const u = a[i];
    const v = b[i];
    if (u != null && v != null && Number.isFinite(u) && Number.isFinite(v)) {
      points.push({ x: u, y: v, rowIndex: i });
    }
  }
  return points;
}

/** Pairs where both values are present. */
export function pairs(a: (number | null)[], b: (number | null)[]): [number[], number[]] {
  const x: number[] = [],
    y: number[] = [];
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const u = a[i],
      v = b[i];
    if (u != null && v != null && Number.isFinite(u) && Number.isFinite(v)) {
      x.push(u);
      y.push(v);
    }
  }
  return [x, y];
}

export function correlation(
  x: number[],
  y: number[],
  method: "pearson" | "spearman" = "pearson",
): CorrelationResult {
  const [pairedX, pairedY] = pairs(x, y);
  const n = pairedX.length;
  if (n < 3)
    return { method, n, r: null, pValue: null, note: "At least 3 complete pairs are needed." };
  const r =
    method === "pearson"
      ? pearsonRaw(pairedX, pairedY)
      : pearsonRaw(ranks(pairedX), ranks(pairedY));
  if (r === null)
    return {
      method,
      n,
      r: null,
      pValue: null,
      note: "One variable is constant, so correlation is undefined.",
    };
  const rc = Math.max(-1, Math.min(1, r));
  const p = Math.abs(rc) === 1 ? 0 : tTwoSidedP(rc * Math.sqrt((n - 2) / (1 - rc * rc)), n - 2);
  return {
    method,
    n,
    r: rc,
    pValue: p,
    ...(method === "spearman" ? { note: "p-value uses the t approximation." } : {}),
  };
}

export interface RegressionResult {
  n: number;
  slope: number | null;
  intercept: number | null;
  rSquared: number | null;
  slopeSE: number | null;
  slopeP: number | null;
  note?: string;
}

/** Simple ordinary least squares y = a + b·x. */
export function linearRegression(x: number[], y: number[]): RegressionResult {
  const [pairedX, pairedY] = pairs(x, y);
  const n = pairedX.length;
  const empty = { n, slope: null, intercept: null, rSquared: null, slopeSE: null, slopeP: null };
  if (n < 3) return { ...empty, note: "At least 3 complete pairs are needed." };
  const scaleX = maxAbsolute(pairedX);
  const scaleY = maxAbsolute(pairedY);
  const normalizedX = scaleX === 0 ? pairedX.map(() => 0) : pairedX.map((v) => v / scaleX);
  const normalizedY = scaleY === 0 ? pairedY.map(() => 0) : pairedY.map((v) => v / scaleY);
  const mx = mean(normalizedX);
  const my = mean(normalizedY);
  if (mx === null || my === null) {
    return { ...empty, note: "Regression could not be computed from finite observations." };
  }
  let sxx = 0,
    sxy = 0,
    syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = normalizedX[i]! - mx;
    const dy = normalizedY[i]! - my;
    sxx += dx * dx;
    sxy += dx * dy;
    syy += dy * dy;
  }
  if (sxx === 0) return { ...empty, note: "The predictor is constant." };
  const normalizedSlope = sxy / sxx;
  const slope = scaleRatio(normalizedSlope, scaleY, scaleX);
  const intercept = scaleRatio(my - normalizedSlope * mx, scaleY, 1);
  const sse = Math.max(0, syy - normalizedSlope * sxy);
  const rSquared = syy === 0 ? null : Math.max(0, Math.min(1, 1 - sse / syy));
  const se = scaleRatio(Math.sqrt(sse / (n - 2) / sxx), scaleY, scaleX);
  const slopeP =
    syy === 0 ? null : se === 0 ? (slope === 0 ? null : 0) : tTwoSidedP(slope / se, n - 2);
  if (![slope, intercept, se].every(Number.isFinite)) {
    return { ...empty, note: "Regression coefficients exceed the finite numeric range." };
  }
  return {
    n,
    slope,
    intercept,
    rSquared,
    slopeSE: se,
    slopeP,
    ...(syy === 0 ? { note: "The response is constant; inferential results are undefined." } : {}),
  };
}

export interface WelchResult {
  groups: { name: string; n: number; mean: number | null; sd: number | null }[];
  difference: number | null;
  t: number | null;
  df: number | null;
  pValue: number | null;
  note?: string;
}

/** Welch's two-sample t-test (unequal variances). */
export function welchTTest(
  a: number[],
  b: number[],
  names: [string, string] = ["A", "B"],
): WelchResult {
  const da = describe(a.filter(Number.isFinite));
  const db = describe(b.filter(Number.isFinite));
  const groups = [
    { name: names[0], n: da.n, mean: da.mean, sd: da.sd },
    { name: names[1], n: db.n, mean: db.mean, sd: db.sd },
  ];
  if (da.n < 2 || db.n < 2 || da.sd === null || db.sd === null) {
    return {
      groups,
      difference: null,
      t: null,
      df: null,
      pValue: null,
      note: "Each group needs at least 2 values, all finite, and a finite variance.",
    };
  }
  const meanA = da.mean;
  const meanB = db.mean;
  if (meanA === null || meanB === null) {
    return {
      groups,
      difference: null,
      t: null,
      df: null,
      pValue: null,
      note: "Group means are undefined.",
    };
  }
  const difference = meanA - meanB;
  const seA = da.sd / Math.sqrt(da.n);
  const seB = db.sd / Math.sqrt(db.n);
  const scale = Math.max(seA, seB);
  if (scale === 0)
    return {
      groups,
      difference,
      t: null,
      df: null,
      pValue: null,
      note: "Both groups have zero variance.",
    };
  const scaledA = seA / scale;
  const scaledB = seB / scale;
  const scaledDifference = meanA / scale - meanB / scale;
  const t = scaledDifference / Math.hypot(scaledA, scaledB);
  const varianceSum = scaledA ** 2 + scaledB ** 2;
  const df = varianceSum ** 2 / (scaledA ** 4 / (da.n - 1) + scaledB ** 4 / (db.n - 1));
  if (!Number.isFinite(difference) || Number.isNaN(t) || !Number.isFinite(df)) {
    return {
      groups,
      difference: Number.isFinite(difference) ? difference : null,
      t: Number.isFinite(t) ? t : null,
      df: Number.isFinite(df) ? df : null,
      pValue: null,
      note: "The test result exceeds the finite numeric range.",
    };
  }
  return { groups, difference, t, df, pValue: tTwoSidedP(t, df) };
}

export interface AnovaResult {
  groups: { name: string; n: number; mean: number }[];
  f: number | null;
  dfBetween: number;
  dfWithin: number;
  pValue: number | null;
  etaSquared: number | null;
  note?: string;
}

/** One-way ANOVA across groups. */
export function oneWayAnova(groups: { name: string; values: number[] }[]): AnovaResult {
  const g = groups
    .map((group) => ({ ...group, values: group.values.filter(Number.isFinite) }))
    .filter((x) => x.values.length > 0);
  const all = g.flatMap((x) => x.values);
  const k = g.length,
    N = all.length;
  const summary = g.map((x) => ({ name: x.name, n: x.values.length, mean: mean(x.values)! }));
  if (k < 2 || N - k < 1)
    return {
      groups: summary,
      f: null,
      dfBetween: k - 1,
      dfWithin: N - k,
      pValue: null,
      etaSquared: null,
      note: "Need at least 2 groups and more values than groups.",
    };
  const scale = maxAbsolute(all);
  const normalizedGroups = g.map((group) => ({
    ...group,
    values: scale === 0 ? group.values.map(() => 0) : group.values.map((value) => value / scale),
  }));
  const normalizedAll = normalizedGroups.flatMap((group) => group.values);
  const gm = mean(normalizedAll);
  if (gm === null) {
    return {
      groups: summary,
      f: null,
      dfBetween: k - 1,
      dfWithin: N - k,
      pValue: null,
      etaSquared: null,
      note: "Group means are undefined.",
    };
  }
  let ssb = 0,
    ssw = 0;
  normalizedGroups.forEach((x) => {
    const m = mean(x.values);
    if (m === null) return;
    ssb += x.values.length * (m - gm) ** 2;
    for (const v of x.values) ssw += (v - m) ** 2;
  });
  const dfb = k - 1,
    dfw = N - k;
  if (ssw === 0)
    return {
      groups: summary,
      f: null,
      dfBetween: dfb,
      dfWithin: dfw,
      pValue: null,
      etaSquared: null,
      note: "No variation within groups.",
    };
  const f = ssb / dfb / (ssw / dfw);
  return {
    groups: summary,
    f,
    dfBetween: dfb,
    dfWithin: dfw,
    pValue: fUpperP(f, dfb, dfw),
    etaSquared: ssb / (ssb + ssw),
  };
}

export interface CrosstabResult {
  rows: string[];
  cols: string[];
  counts: number[][];
  n: number;
  chiSquare: number | null;
  df: number;
  pValue: number | null;
  cramersV: number | null;
  note?: string;
}

/** Contingency table with Pearson chi-square test of independence. */
export function crosstab(a: (string | null)[], b: (string | null)[]): CrosstabResult {
  const pairsAB: [string, string][] = [];
  for (let i = 0; i < Math.min(a.length, b.length); i++)
    if (a[i] != null && b[i] != null) pairsAB.push([a[i]!, b[i]!]);
  const rows = [...new Set(pairsAB.map((p) => p[0]))].sort();
  const cols = [...new Set(pairsAB.map((p) => p[1]))].sort();
  const counts = rows.map(() => cols.map(() => 0));
  for (const [r, c] of pairsAB) counts[rows.indexOf(r)]![cols.indexOf(c)]!++;
  const n = pairsAB.length;
  const df = (rows.length - 1) * (cols.length - 1);
  if (df < 1 || n === 0)
    return {
      rows,
      cols,
      counts,
      n,
      chiSquare: null,
      df,
      pValue: null,
      cramersV: null,
      note: "Each variable needs at least 2 categories.",
    };
  const rt = counts.map((r) => r.reduce((s, v) => s + v, 0));
  const ct = cols.map((_, j) => counts.reduce((s, r) => s + r[j]!, 0));
  let chi = 0,
    lowExpected = 0;
  for (let i = 0; i < rows.length; i++)
    for (let j = 0; j < cols.length; j++) {
      const e = (rt[i]! * ct[j]!) / n;
      if (e < 5) lowExpected++;
      chi += (counts[i]![j]! - e) ** 2 / e;
    }
  const v = Math.sqrt(chi / (n * Math.min(rows.length - 1, cols.length - 1)));
  const cells = rows.length * cols.length;
  return {
    rows,
    cols,
    counts,
    n,
    chiSquare: chi,
    df,
    pValue: chiSqUpperP(chi, df),
    cramersV: v,
    ...(lowExpected / cells > 0.2
      ? {
          note: `${lowExpected} of ${cells} cells have expected counts below 5; the chi-square approximation may be unreliable.`,
        }
      : {}),
  };
}

export type Agg = "count" | "mean" | "median" | "sum" | "min" | "max" | "sd";

export function aggregate(values: number[], agg: Agg): number | null {
  if (agg === "count") return values.length;
  if (values.length === 0) return null;
  const s = describe(values);
  switch (agg) {
    case "mean":
      return s.mean;
    case "median":
      return median([...values].sort((a, b) => a - b));
    case "sum":
      return values.reduce((a, b) => a + b, 0);
    case "min":
      return s.min;
    case "max":
      return s.max;
    case "sd":
      return s.sd;
  }
}

export function percentiles(values: number[], ps: number[]): { p: number; value: number | null }[] {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  return ps.map((p) => ({ p, value: quantile(sorted, p) }));
}

/** Tukey fences: values beyond Q1 − k·IQR or Q3 + k·IQR. */
export function outliersIQR(values: number[], k = 1.5) {
  const valid = values.filter(Number.isFinite);
  if (!Number.isFinite(k) || k < 0)
    return { q1: null, q3: null, lower: null, upper: null, count: 0, examples: [] as number[] };
  const sorted = [...valid].sort((a, b) => a - b);
  const q1 = quantile(sorted, 0.25),
    q3 = quantile(sorted, 0.75);
  if (q1 === null || q3 === null)
    return { q1, q3, lower: null, upper: null, count: 0, examples: [] as number[] };
  const iqr = q3 - q1;
  const lower = q1 - k * iqr,
    upper = q3 + k * iqr;
  const out = valid.filter((v) => v < lower || v > upper);
  return { q1, q3, lower, upper, count: out.length, examples: out.slice(0, 10) };
}
