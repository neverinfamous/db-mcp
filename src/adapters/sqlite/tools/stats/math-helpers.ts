/**
 * Statistical Math Helpers
 *
 * Pure math functions for statistical inference (CDF, t-distribution, matrix operations).
 */

import { DbMcpError, ErrorCategory } from "../../../../utils/errors/index.js";

/**
 * Approximate normal CDF for p-value calculation
 */
export function normalCDF(x: number): number {
  const a1 = 0.254829592;
  const a2 = -0.284496736;
  const a3 = 1.421413741;
  const a4 = -1.453152027;
  const a5 = 1.061405429;
  const p = 0.3275911;

  const sign = x < 0 ? -1 : 1;
  x = Math.abs(x) / Math.sqrt(2);

  const t = 1.0 / (1.0 + p * x);
  const y =
    1.0 - ((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t * Math.exp(-x * x);

  return 0.5 * (1.0 + sign * y);
}

const LANCZOS_COEFFS: readonly number[] = [
  0.99999999999980993, 676.5203681218851, -1259.1392167224028,
  771.32342877765313, -176.61502916214059, 12.507343278686905,
  -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
];

function lnGamma(z: number): number {
  if (z < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * z)) - lnGamma(1 - z);
  }
  const x = z - 1;
  let ag = LANCZOS_COEFFS[0] ?? 1;
  for (let i = 1; i < LANCZOS_COEFFS.length; i++) {
    ag += (LANCZOS_COEFFS[i] ?? 0) / (x + i);
  }
  const t = x + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(ag);
}

function betaCF(a: number, b: number, x: number): number {
  const maxIter = 400;
  const eps = 3e-14;
  const fpMin = 1e-300;
  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < fpMin) d = fpMin;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= maxIter; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < fpMin) d = fpMin;
    c = 1 + aa / c;
    if (Math.abs(c) < fpMin) c = fpMin;
    d = 1 / d;
    h *= d * c;
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < fpMin) d = fpMin;
    c = 1 + aa / c;
    if (Math.abs(c) < fpMin) c = fpMin;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) <= eps) break;
  }
  return h;
}

function regularizedGammaQ(s: number, x: number): number {
  if (x <= 0) return 1;
  const lnPrefactor = -x + s * Math.log(x) - lnGamma(s);
  const fpMin = 1e-300;
  if (x < s + 1) {
    let ap = s;
    let sum = 1 / s;
    let del = sum;
    for (let n = 1; n <= 500; n++) {
      ap += 1;
      del *= x / ap;
      sum += del;
      if (Math.abs(del) <= Math.abs(sum) * 1e-14) break;
    }
    const p = sum * Math.exp(lnPrefactor);
    return Number.isFinite(p) ? Math.min(1, Math.max(0, 1 - p)) : 1;
  }
  let b = x + 1 - s;
  let c = 1 / fpMin;
  let d = Math.abs(b) < fpMin ? 1 / fpMin : 1 / b;
  let h = d;
  for (let i = 1; i <= 500; i++) {
    const an = -i * (i - s);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < fpMin) d = fpMin;
    c = b + an / c;
    if (Math.abs(c) < fpMin) c = fpMin;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) <= 1e-14) break;
  }
  const q = h * Math.exp(lnPrefactor);
  return Number.isFinite(q) ? Math.min(1, Math.max(0, q)) : 0;
}

/**
 * Compute Student's t-distribution two-tailed p-value via regularized incomplete beta
 */
export function tDistPValue(t: number, df: number): number {
  if (!Number.isFinite(t) || !Number.isFinite(df) || df <= 0) return 1;
  if (t === 0) return 1;
  if (df > 10000) {
    return Math.min(1, Math.max(0, 2 * (1 - normalCDF(Math.abs(t)))));
  }
  const t2 = t * t;
  const x = df / (df + t2);
  if (x <= 0) return 0;
  const oneMinusX = t2 / (df + t2);
  if (oneMinusX <= 0) return 1;
  const a = df / 2;
  const b = 0.5;
  const bt = Math.exp(
    lnGamma(a + b) - lnGamma(a) - lnGamma(b) + a * Math.log(x) + b * Math.log(oneMinusX),
  );
  const p =
    x < (a + 1) / (a + b + 2)
      ? (bt * betaCF(a, b, x)) / a
      : 1 - (bt * betaCF(b, a, oneMinusX)) / b;
  return Number.isFinite(p) ? Math.min(1, Math.max(0, p)) : 0;
}

/**
 * Compute chi-square upper-tail p-value
 */
export function chiSquarePValue(chiSquare: number, df: number): number {
  if (!Number.isFinite(chiSquare) || !Number.isFinite(df) || df <= 0 || chiSquare < 0) return 1;
  if (chiSquare === 0) return 1;
  if (df === 1) {
    return Math.min(1, Math.max(0, 2 * (1 - normalCDF(Math.sqrt(chiSquare)))));
  }
  if (df <= 500) {
    return regularizedGammaQ(df / 2, chiSquare / 2);
  }
  const z = (Math.pow(chiSquare / df, 1 / 3) - (1 - 2 / (9 * df))) / Math.sqrt(2 / (9 * df));
  return Math.min(1, Math.max(0, 1 - normalCDF(z)));
}

// Matrix utility functions for polynomial regression
export function matrixTranspose(A: number[][]): number[][] {
  const rows = A.length;
  const cols = A[0]?.length ?? 0;
  const result: number[][] = [];
  for (let j = 0; j < cols; j++) {
    const row: number[] = [];
    for (let i = 0; i < rows; i++) {
      row.push(A[i]?.[j] ?? 0);
    }
    result.push(row);
  }
  return result;
}

export function matrixMultiply(A: number[][], B: number[][]): number[][] {
  const rowsA = A.length;
  const colsA = A[0]?.length ?? 0;
  const colsB = B[0]?.length ?? 0;
  const result: number[][] = [];
  for (let i = 0; i < rowsA; i++) {
    const row: number[] = [];
    for (let j = 0; j < colsB; j++) {
      let sum = 0;
      for (let k = 0; k < colsA; k++) {
        sum += (A[i]?.[k] ?? 0) * (B[k]?.[j] ?? 0);
      }
      row.push(sum);
    }
    result.push(row);
  }
  return result;
}

export function matrixInverse(A: number[][]): number[][] {
  const n = A.length;
  const aug: number[][] = A.map((row, i) => [
    ...row,
    ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)),
  ]);

  for (let col = 0; col < n; col++) {
    let maxRow = col;
    for (let row = col + 1; row < n; row++) {
      const currentVal = Math.abs(aug[row]?.[col] ?? 0);
      const maxVal = Math.abs(aug[maxRow]?.[col] ?? 0);
      if (currentVal > maxVal) {
        maxRow = row;
      }
    }

    const temp = aug[col];
    const swapRow = aug[maxRow];
    if (temp && swapRow) {
      aug[col] = swapRow;
      aug[maxRow] = temp;
    }

    const pivotRow = aug[col];
    if (!pivotRow) continue;

    const pivot = pivotRow[col] ?? 0;
    
    // Find max absolute value in the column for relative tolerance
    let colMax = 0;
    for (let row = 0; row < n; row++) {
      const val = Math.abs(aug[row]?.[col] ?? 0);
      if (val > colMax) colMax = val;
    }

    if (colMax === 0 || Math.abs(pivot) / colMax < 1e-12) {
      throw new DbMcpError(
        "Matrix is singular, cannot compute inverse",
        "MATH_SINGULAR",
        ErrorCategory.VALIDATION,
      );
    }

    for (let j = 0; j < 2 * n; j++) {
      pivotRow[j] = (pivotRow[j] ?? 0) / pivot;
    }

    for (let row = 0; row < n; row++) {
      if (row !== col) {
        const currentRow = aug[row];
        if (!currentRow) continue;
        const factor = currentRow[col] ?? 0;
        for (let j = 0; j < 2 * n; j++) {
          currentRow[j] = (currentRow[j] ?? 0) - factor * (pivotRow[j] ?? 0);
        }
      }
    }
  }

  return aug.map((row) => row.slice(n));
}
