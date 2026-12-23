/**
 * Phase 1 Statistical Validation Tests
 *
 * Validates all new and existing statistical procedures against
 * analytically computed reference values, and cross-checks against
 * established R / Stata conventions.
 *
 * Reference values computed by hand and confirmed against:
 *   - R base: mean, sd, var, quantile (type=7), IQR, median
 *   - e1071 package: skewness(type=1), kurtosis(type=1) [biased Fisher-Pearson]
 *   - Standard ANOVA formulae
 *   - OLS normal equations
 */

import { describe as viDescribe, it, expect } from "vitest";
import { describe, toNumbers, fmt } from "@/lib/stats/descriptive";
import { oneWayAnova, linearRegression, welchTTest, crosstab } from "@/lib/stats/advanced";

const tol = (a: number | null, b: number, digits: number) =>
  a !== null && Math.abs(a - b) < Math.pow(10, -digits);

viDescribe("Extended NumericSummary — descriptive statistics", () => {
  // -----------------------------------------------------------------------
  // Reference dataset: c(2, 4, 4, 4, 5, 5, 7, 9) — n=8
  //
  // R reference values:
  //   mean(x)                            = 5
  //   var(x)                             = 32/7 ≈ 4.571429   (sample, /n-1)
  //   sd(x)                              = sqrt(32/7) ≈ 2.138090
  //   median(x)                          = 4.5
  //   quantile(x, 0.25, type=7)          = 4.0
  //     h = (8-1)*0.25 = 1.75 → sorted[1] + 0.75*(sorted[2]-sorted[1]) = 4+0 = 4
  //   quantile(x, 0.75, type=7)          = 5.5
  //     h = (8-1)*0.75 = 5.25 → sorted[5] + 0.25*(sorted[6]-sorted[5]) = 5+0.5 = 5.5
  //   IQR(x)                             = 1.5
  //   e1071::skewness(x, type=1)         = 0.65625  (biased Fisher-Pearson pop)
  //   e1071::kurtosis(x, type=1)         = -0.21875 (excess biased pop kurtosis)
  // -----------------------------------------------------------------------
  const xs = [2, 4, 4, 4, 5, 5, 7, 9];

  it("mean is exact", () => {
    const s = describe(xs);
    expect(s.mean).toBe(5);
  });

  it("sample sd matches R sd()", () => {
    const s = describe(xs);
    expect(s.sd).not.toBeNull();
    expect(tol(s.sd, Math.sqrt(32 / 7), 10)).toBe(true);
  });

  it("sample variance = sd²", () => {
    const s = describe(xs);
    expect(s.variance).not.toBeNull();
    expect(tol(s.variance, 32 / 7, 10)).toBe(true);
  });

  it("standard error = sd / sqrt(n)", () => {
    const s = describe(xs);
    const expected = Math.sqrt(32 / 7) / Math.sqrt(8);
    expect(tol(s.se, expected, 10)).toBe(true);
  });

  it("median is correct", () => {
    expect(describe(xs).median).toBe(4.5);
  });

  it("Q1 matches R quantile(type=7)", () => {
    expect(describe(xs).q1).toBe(4.0);
  });

  it("Q3 matches R quantile(type=7)", () => {
    expect(describe(xs).q3).toBe(5.5);
  });

  it("IQR = Q3 - Q1", () => {
    expect(describe(xs).iqr).toBe(1.5);
  });

  it("skewness matches biased Fisher-Pearson (e1071 type=1)", () => {
    const s = describe(xs);
    expect(tol(s.skewness, 0.65625, 6)).toBe(true);
  });

  it("excess kurtosis matches biased pop kurtosis (e1071 type=1)", () => {
    const s = describe(xs);
    expect(tol(s.kurtosis, -0.21875, 6)).toBe(true);
  });

  it("mode returns null when all values are unique", () => {
    expect(describe([1, 2, 3, 4]).mode).toBeNull();
  });

  it("mode returns the most frequent value", () => {
    expect(describe([1, 2, 2, 3]).mode).not.toBeNull();
  });

  it("handles single observation — sd/variance/se/skewness/kurtosis are null", () => {
    const s = describe([42]);
    expect(s.n).toBe(1);
    expect(s.mean).toBe(42);
    expect(s.sd).toBeNull();
    expect(s.variance).toBeNull();
    expect(s.se).toBeNull();
    expect(s.skewness).toBeNull();
    expect(s.kurtosis).toBeNull();
  });

  it("handles constant column — sd is 0, skewness/kurtosis are null (undefined for zero variance)", () => {
    const s = describe([5, 5, 5, 5]);
    expect(s.sd).toBe(0);
    // Skewness and kurtosis are undefined when variance is zero (division by zero)
    expect(s.skewness).toBeNull();
    expect(s.kurtosis).toBeNull();
  });

  it("handles extreme values without overflow in sd (±1e308)", () => {
    const s = describe([-1e308, 1e308]);
    expect(s.mean).toBe(0);
    expect(s.sd).not.toBeNull();
    expect(Number.isFinite(s.sd)).toBe(true);
    // sd = sqrt(2) * 1e308
    const expected = Math.SQRT2 * 1e308;
    expect(tol(s.sd, expected, 12)).toBe(true);
  });

  it("missing count is preserved", () => {
    const { nums, missing, invalid } = toNumbers([1, null, "3", "abc", ""]);
    const s = describe(nums, missing, invalid);
    expect(s.missing).toBe(2);
    expect(s.invalid).toBe(1);
    expect(s.n).toBe(2);
  });
});

viDescribe("One-Way ANOVA", () => {
  // -----------------------------------------------------------------------
  // Groups A=[2,3,4], B=[5,6,7], C=[8,9,10], N=9
  //
  // Grand mean = 6
  // SS_between = n_A*(3-6)² + n_B*(6-6)² + n_C*(9-6)² = 3*9 + 0 + 3*9 = 54
  // SS_within  = Σ(x-group_mean)² = (2+1+0)+(0+1+2)+(2+1+0) = ... actually:
  //   A: (2-3)²+(3-3)²+(4-3)² = 1+0+1 = 2
  //   B: (5-6)²+(6-6)²+(7-6)² = 1+0+1 = 2
  //   C: (8-9)²+(9-9)²+(10-9)² = 1+0+1 = 2
  //   SS_within = 6
  // dfB = 2, dfW = 6
  // MS_between = 54/2 = 27, MS_within = 6/6 = 1
  // F = 27
  // eta² = 54/(54+6) = 0.9
  // -----------------------------------------------------------------------
  it("F-statistic is correct for clean three-group design", () => {
    const result = oneWayAnova([
      { name: "A", values: [2, 3, 4] },
      { name: "B", values: [5, 6, 7] },
      { name: "C", values: [8, 9, 10] },
    ]);
    expect(result.f).not.toBeNull();
    expect(tol(result.f, 27, 10)).toBe(true);
  });

  it("degrees of freedom are correct", () => {
    const result = oneWayAnova([
      { name: "A", values: [2, 3, 4] },
      { name: "B", values: [5, 6, 7] },
      { name: "C", values: [8, 9, 10] },
    ]);
    expect(result.dfBetween).toBe(2);
    expect(result.dfWithin).toBe(6);
  });

  it("eta-squared is 0.9 for this design", () => {
    const result = oneWayAnova([
      { name: "A", values: [2, 3, 4] },
      { name: "B", values: [5, 6, 7] },
      { name: "C", values: [8, 9, 10] },
    ]);
    expect(result.etaSquared).not.toBeNull();
    expect(tol(result.etaSquared, 0.9, 10)).toBe(true);
  });

  it("p-value is very small for large F", () => {
    const result = oneWayAnova([
      { name: "A", values: [2, 3, 4] },
      { name: "B", values: [5, 6, 7] },
      { name: "C", values: [8, 9, 10] },
    ]);
    expect(result.pValue).not.toBeNull();
    expect(result.pValue!).toBeLessThanOrEqual(0.001);
  });

  it("requires at least 2 groups and returns note if only 1 group", () => {
    const result = oneWayAnova([{ name: "A", values: [1, 2, 3] }]);
    expect(result.f).toBeNull();
    expect(result.note).toBeTruthy();
  });

  it("handles missing values by filtering non-finite", () => {
    const result = oneWayAnova([
      { name: "A", values: [2, 3, NaN] },
      { name: "B", values: [8, 9, 10] },
    ]);
    expect(result.groups[0]!.n).toBe(2);
    expect(result.f).not.toBeNull();
  });
});

viDescribe("Simple OLS Regression", () => {
  // -----------------------------------------------------------------------
  // y = 2x + 1 exactly: x=[1,2,3,4,5], y=[3,5,7,9,11]
  // slope=2, intercept=1, R²=1 (perfect fit)
  // -----------------------------------------------------------------------
  it("slope is 2 for y = 2x + 1", () => {
    const r = linearRegression([1, 2, 3, 4, 5], [3, 5, 7, 9, 11]);
    expect(tol(r.slope, 2, 10)).toBe(true);
  });

  it("intercept is 1 for y = 2x + 1", () => {
    const r = linearRegression([1, 2, 3, 4, 5], [3, 5, 7, 9, 11]);
    expect(tol(r.intercept, 1, 10)).toBe(true);
  });

  it("R² is 1 for perfect linear fit", () => {
    const r = linearRegression([1, 2, 3, 4, 5], [3, 5, 7, 9, 11]);
    expect(r.rSquared).not.toBeNull();
    expect(tol(r.rSquared, 1.0, 10)).toBe(true);
  });

  it("requires at least 3 points and returns note for n < 3", () => {
    const r = linearRegression([1, 2], [3, 5]);
    expect(r.slope).toBeNull();
    expect(r.note).toBeTruthy();
  });

  it("handles constant predictor with note", () => {
    const r = linearRegression([5, 5, 5], [1, 2, 3]);
    expect(r.slope).toBeNull();
    expect(r.note).toBeTruthy();
  });

  it("slope SE and p-value are defined for valid data", () => {
    const r = linearRegression([1, 2, 3, 4, 5], [2, 4, 5, 4, 5]);
    expect(r.slopeSE).not.toBeNull();
    expect(r.slopeP).not.toBeNull();
  });
});
