/**
 * Deterministic descriptive statistics.
 * Standard deviation uses the SAMPLE convention (divisor n − 1), computed with
 * Welford's online algorithm for numerical stability. It is undefined (null) for n < 2.
 */

export interface NumericSummary {
  n: number;
  missing: number;
  invalid: number;
  mean: number | null;
  median: number | null;
  min: number | null;
  max: number | null;
  sd: number | null;
}

export function toNumbers(values: (number | string | null | undefined)[]): {
  nums: number[];
  missing: number;
  invalid: number;
} {
  const nums: number[] = [];
  let missing = 0;
  let invalid = 0;
  for (const v of values) {
    if (v == null) {
      missing++;
      continue;
    }
    if (typeof v === "string" && v.trim() === "") {
      missing++;
      continue;
    }
    const text = String(v).trim();
    if (!/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(text)) {
      invalid++;
      continue;
    }
    const n = Number(text);
    if (Number.isFinite(n)) nums.push(n);
    else invalid++;
  }
  return { nums, missing, invalid };
}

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

export function median(sorted: number[]): number | null {
  const values = sorted.filter(Number.isFinite);
  const n = values.length;
  if (n === 0) return null;
  const mid = Math.floor(n / 2);
  return n % 2 === 1 ? values[mid]! : values[mid - 1]! / 2 + values[mid]! / 2;
}

export function describe(nums: number[], missing = 0, invalid = 0): NumericSummary {
  const values = nums.filter(Number.isFinite);
  const invalidCount = invalid + nums.length - values.length;
  const n = values.length;
  if (n === 0)
    return {
      n: 0,
      missing,
      invalid: invalidCount,
      mean: null,
      median: null,
      min: null,
      max: null,
      sd: null,
    };
  let scale = 0;
  for (const x of values) scale = Math.max(scale, Math.abs(x));
  let normalizedMean = 0;
  let m2 = 0;
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = scale === 0 ? 0 : values[i]! / scale;
    const delta = x - normalizedMean;
    normalizedMean += delta / (i + 1);
    m2 += delta * (x - normalizedMean);
    if (x < min) min = x;
    if (x > max) max = x;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const sd = n < 2 ? null : Math.sqrt(m2 / (n - 1)) * scale;
  return {
    n,
    missing,
    invalid: invalidCount,
    mean: normalizedMean * scale,
    median: median(sorted),
    min: values.length === 0 ? null : Math.min(min * scale, max * scale),
    max: values.length === 0 ? null : Math.max(min * scale, max * scale),
    sd: sd !== null && Number.isFinite(sd) ? sd : null,
  };
}

export interface FrequencyRow {
  value: string;
  count: number;
  pct: number; // of non-missing
}

export function frequencies(values: (string | null)[]): {
  rows: FrequencyRow[];
  missing: number;
  n: number;
} {
  const counts = new Map<string, number>();
  let missing = 0;
  for (const v of values) {
    if (v === null) missing++;
    else counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  const n = values.length - missing;
  const rows = [...counts.entries()]
    .map(([value, count]) => ({ value, count, pct: n === 0 ? 0 : (count / n) * 100 }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
  return { rows, missing, n };
}

export interface HistogramBin {
  lower: number;
  upper: number;
  count: number;
  label: string;
}

export const MAX_DISCRETE_BINS = 30;

/**
 * Histogram.
 * - Whole-number data spanning at most MAX_DISCRETE_BINS distinct integers gets one bar per
 *   integer (e.g. a 1–5 rating scale), so no artificial empty bins appear between values.
 * - Otherwise equal-width bins, count by Sturges' rule. Bins are [lower, upper), the last is [lower, upper].
 */
export function histogram(nums: number[], binCount?: number): HistogramBin[] {
  const values = nums.filter(Number.isFinite);
  if (values.length === 0) return [];
  let min = Infinity;
  let max = -Infinity;
  for (const x of values) {
    if (x < min) min = x;
    if (x > max) max = x;
  }
  if (min === max) return [{ lower: min, upper: max, count: nums.length, label: fmt(min) }];
  if (
    binCount === undefined &&
    values.every(Number.isInteger) &&
    max - min + 1 <= MAX_DISCRETE_BINS
  ) {
    const bins: HistogramBin[] = [];
    for (let v = min; v <= max; v++) bins.push({ lower: v, upper: v, count: 0, label: fmt(v) });
    for (const x of values) bins[x - min]!.count++;
    return bins;
  }
  const k = binCount ?? Math.max(1, Math.ceil(Math.log2(values.length)) + 1);
  const width = (max - min) / k;
  const bins: HistogramBin[] = Array.from({ length: k }, (_, i) => {
    const lower = min + i * width;
    const upper = i === k - 1 ? max : min + (i + 1) * width;
    return { lower, upper, count: 0, label: `${fmt(lower)}–${fmt(upper)}` };
  });
  for (const x of values) {
    let i = Math.floor((x - min) / width);
    if (i >= k) i = k - 1;
    bins[i]!.count++;
  }
  return bins;
}

export function fmt(x: number | null | undefined, digits = 2): string {
  if (x == null || !Number.isFinite(x)) return "—";
  if (Number.isInteger(x) && Math.abs(x) < 1e15) return x.toLocaleString("en-US");
  const abs = Math.abs(x);
  if (abs !== 0 && (abs >= 1e9 || abs < 1e-3)) return x.toExponential(digits);
  return x.toLocaleString("en-US", { maximumFractionDigits: digits, minimumFractionDigits: 0 });
}
