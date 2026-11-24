import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import { DbMcpError, ErrorCategory } from "../../../../../utils/errors/index.js";
import { chiSquarePValue } from "../math-helpers.js";

function aggregateChiSquareTable(rows: Record<string, unknown>[]): {
  rowTotals: Map<string, number>;
  colTotals: Map<string, number>;
  observedMap: Map<string, number>;
  grandTotal: number;
} {
  const rowTotals = new Map<string, number>();
  const colTotals = new Map<string, number>();
  const observedMap = new Map<string, number>();
  let grandTotal = 0;

  for (const row of rows) {
    const t1 = typeof row["t1"] === "string" ? `${row["t1"]}:` : "";
    const t2 = typeof row["t2"] === "string" ? `${row["t2"]}:` : "";
    const col1 = `${t1}${String(row["col1"])}`;
    const col2 = `${t2}${String(row["col2"])}`;
    const observed = Number(row["observed"]);

    rowTotals.set(col1, (rowTotals.get(col1) ?? 0) + observed);
    colTotals.set(col2, (colTotals.get(col2) ?? 0) + observed);
    const cellKey = JSON.stringify([col1, col2]);
    observedMap.set(cellKey, (observedMap.get(cellKey) ?? 0) + observed);
    grandTotal += observed;
  }
  return { rowTotals, colTotals, observedMap, grandTotal };
}

function computeChiSquareStat(
  rowTotals: Map<string, number>,
  colTotals: Map<string, number>,
  observedMap: Map<string, number>,
  grandTotal: number,
): number {
  let chiSquare = 0;
  for (const col1 of rowTotals.keys()) {
    for (const col2 of colTotals.keys()) {
      const observed = observedMap.get(JSON.stringify([col1, col2])) ?? 0;
      const expected =
        ((rowTotals.get(col1) ?? 0) * (colTotals.get(col2) ?? 0)) / grandTotal;
      if (expected > 0) {
        chiSquare += Math.pow(observed - expected, 2) / expected;
      }
    }
  }
  return chiSquare;
}

export async function runChiSquareTest(
  adapter: SqliteAdapter,
  safeTable: string,
  safeColumn: string,
  safeGroupColumn: string,
  rawColumnName: string,
  rawGroupColumn: string | undefined,
  conditions: string,
  whereParams: unknown[],
): Promise<Record<string, unknown>> {
  if (!rawGroupColumn) {
    throw new DbMcpError(
      "groupColumn is required for chi-square test",
      "STATS_MISSING_COLUMN",
      ErrorCategory.VALIDATION,
    );
  }

  const freqResult = await adapter.executeReadQuery(
    `SELECT typeof(${safeColumn}) as t1,
            CASE WHEN typeof(${safeColumn}) = 'blob' THEN hex(${safeColumn}) ELSE CAST(${safeColumn} AS TEXT) END as col1,
            typeof(${safeGroupColumn}) as t2,
            CASE WHEN typeof(${safeGroupColumn}) = 'blob' THEN hex(${safeGroupColumn}) ELSE CAST(${safeGroupColumn} AS TEXT) END as col2,
            COUNT(*) as observed
     FROM ${safeTable}
     WHERE ${safeColumn} IS NOT NULL AND ${safeGroupColumn} IS NOT NULL${conditions}
     GROUP BY typeof(${safeColumn}), ${safeColumn}, typeof(${safeGroupColumn}), ${safeGroupColumn}`,
    [...whereParams],
  );

  const { rowTotals, colTotals, observedMap, grandTotal } =
    aggregateChiSquareTable(freqResult.rows ?? []);
  const chiSquare = computeChiSquareStat(
    rowTotals,
    colTotals,
    observedMap,
    grandTotal,
  );
  const df = (rowTotals.size - 1) * (colTotals.size - 1);

  if (rowTotals.size < 2 || colTotals.size < 2) {
    throw new DbMcpError(
      `Insufficient categories for chi-square test: "${rawColumnName}" has ${rowTotals.size} category(s), "${rawGroupColumn}" has ${colTotals.size} category(s). Both columns must have at least 2 distinct values.`,
      "STATS_INSUFFICIENT_CATEGORIES",
      ErrorCategory.VALIDATION,
    );
  }

  if (!Number.isFinite(chiSquare)) {
    throw new DbMcpError(
      "Cannot compute chi-square statistic: calculation resulted in a non-finite value.",
      "STATS_COMPUTATION_FAILED",
      ErrorCategory.VALIDATION,
    );
  }

  const pValue = chiSquarePValue(chiSquare, df);

  return {
    success: true,
    testType: "chi_square",
    statistic: chiSquare,
    pValue,
    degreesOfFreedom: df,
    significant: pValue < 0.05,
    details: {
      grandTotal,
      rowCategories: rowTotals.size,
      colCategories: colTotals.size,
    },
  };
}
