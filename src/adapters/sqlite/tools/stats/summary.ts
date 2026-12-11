/**
 * Summary Statistics Tool
 *
 * Get summary statistics (count, avg, min, max) for multiple columns at once.
 */

import {
  isNumericType,
  buildStatWhereClause,
} from "./helpers.js";
import { resolveSummaryTargetAndColumns } from "./summary-resolution.js";

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import type { ErrorResponse } from "../../../../utils/errors/index.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import type { ResolvedSummaryColumn } from "./summary-resolution.js";
import {
  StatsSummaryOutputSchema,
  SummaryStatsSchema,
} from "../../schemas/stats.js";

const UNSAFE_INT_BOUND = "9007199254740991";
const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);

const exactIntExpr = (expr: string): string =>
  `CASE WHEN typeof(${expr}) = 'integer' AND (${expr} > ${UNSAFE_INT_BOUND} OR ${expr} < -${UNSAFE_INT_BOUND}) THEN CAST(${expr} AS TEXT) ELSE ${expr} END`;

const toNumberOrNull = (val: unknown): number | null => {
  if (val === null || val === undefined) return null;
  const num = typeof val === "number" ? val : Number(val);
  return Number.isFinite(num) ? (num === 0 ? 0 : num) : null;
};

const toExactNumericOrNull = (val: unknown): number | string | null => {
  if (val === null || val === undefined) return null;
  const big =
    typeof val === "bigint"
      ? val
      : typeof val === "string" && /^-?\d+$/.test(val.trim())
        ? BigInt(val.trim())
        : null;
  if (big !== null) {
    return big > MAX_SAFE_BIG || big < -MAX_SAFE_BIG
      ? big.toString()
      : Number(big) === 0
        ? 0
        : Number(big);
  }
  return toNumberOrNull(val);
};

interface IndexedSummaryCol extends ResolvedSummaryColumn {
  index: number;
}

interface NumericSummaryEntry {
  count: number;
  avg: number | null;
  min: number | string | null;
  max: number | string | null;
}

async function fetchUnfilteredSummaryDynamicRow(
  adapter: SqliteAdapter,
  table: string,
  validColumns: IndexedSummaryCol[],
  row: Record<string, unknown>,
  whereSql: string,
): Promise<Record<string, unknown>> {
  if (whereSql === "") return {};
  const zeroDynamicIndices: number[] = [];
  for (const [i, col] of validColumns.entries()) {
    if (
      (col.type === "" || col.type === "any") &&
      Number(row[`cnt_${i}`] ?? 0) === 0 &&
      Number(row[`nonnum_${i}`] ?? 0) === 0
    ) {
      zeroDynamicIndices.push(i);
    }
  }
  if (zeroDynamicIndices.length === 0) return {};

  const unfilteredParts = zeroDynamicIndices.map((i) => {
    const qc = quoteSingleIdentifier(validColumns[i]?.sqlCol ?? "");
    const numCheck = `typeof(${qc}) IN ('integer', 'real') AND ${qc} > -9e999 AND ${qc} < 9e999`;
    return `COUNT(CASE WHEN ${numCheck} THEN 1 END) as ucnt_${i}, COUNT(CASE WHEN typeof(${qc}) IN ('text', 'blob') THEN 1 END) as unonnum_${i}`;
  });
  try {
    const uRes = await adapter.executeReadQuery(
      `SELECT ${unfilteredParts.join(", ")} FROM ${table}`,
    );
    return uRes.rows?.[0] ?? {};
  } catch {
    return {};
  }
}

function shouldSkipDynamicSummaryColumn(
  col: IndexedSummaryCol,
  i: number,
  count: number,
  nonnumCount: number,
  whereSql: string,
  unfilteredRow: Record<string, unknown>,
  isFtsTable: boolean,
): boolean {
  const isDynamicType = col.type === "" || col.type === "any";
  if (!isDynamicType || count !== 0) return false;
  if (nonnumCount > 0) return true;
  if (whereSql !== "") {
    const uCnt = Number(unfilteredRow[`ucnt_${i}`] ?? 0);
    const uNonnum = Number(unfilteredRow[`unonnum_${i}`] ?? 0);
    return uCnt === 0 && (uNonnum > 0 || (isFtsTable && col.type === ""));
  }
  return isFtsTable && col.type === "";
}

async function computeNumericColumnSummaries(
  adapter: SqliteAdapter,
  table: string,
  validColumns: IndexedSummaryCol[],
  whereSql: string,
  queryParams: unknown[],
  isFtsTable: boolean,
): Promise<Map<number, NumericSummaryEntry>> {
  const numericResults = new Map<number, NumericSummaryEntry>();
  if (validColumns.length === 0) return numericResults;

  const selectParts = validColumns.map((col, i) => {
    const qc = quoteSingleIdentifier(col.sqlCol);
    const numCheck = `typeof(${qc}) IN ('integer', 'real') AND ${qc} > -9e999 AND ${qc} < 9e999`;
    const finiteExpr = `CASE WHEN ${numCheck} THEN ${qc} END`;
    const scaledExpr = `CASE WHEN ${numCheck} THEN ${qc} / 4294967296.0 END`;
    return `COUNT(CASE WHEN ${numCheck} THEN 1 END) as cnt_${i}, COUNT(CASE WHEN typeof(${qc}) IN ('text', 'blob') THEN 1 END) as nonnum_${i}, CASE WHEN ABS(AVG(${finiteExpr})) < 9e999 THEN AVG(${finiteExpr}) ELSE AVG(${scaledExpr}) * 4294967296.0 END as avg_${i}, ${exactIntExpr(`MIN(${finiteExpr})`)} as min_${i}, ${exactIntExpr(`MAX(${finiteExpr})`)} as max_${i}`;
  });

  const sql = `SELECT ${selectParts.join(", ")} FROM ${table}${whereSql !== "" ? ` WHERE ${whereSql}` : ""}`;
  const result = await adapter.executeReadQuery(sql, queryParams);
  const row = result.rows?.[0] ?? {};
  const unfilteredRow = await fetchUnfilteredSummaryDynamicRow(
    adapter,
    table,
    validColumns,
    row,
    whereSql,
  );

  for (const [i, col] of validColumns.entries()) {
    const count = Number(row[`cnt_${i}`] ?? 0);
    const nonnumCount = Number(row[`nonnum_${i}`] ?? 0);
    if (
      shouldSkipDynamicSummaryColumn(
        col,
        i,
        count,
        nonnumCount,
        whereSql,
        unfilteredRow,
        isFtsTable,
      )
    ) {
      continue;
    }
    numericResults.set(col.index, {
      count,
      avg: toNumberOrNull(row[`avg_${i}`]),
      min: toExactNumericOrNull(row[`min_${i}`]),
      max: toExactNumericOrNull(row[`max_${i}`]),
    });
  }
  return numericResults;
}

async function executeSummaryToolQuery(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<Record<string, unknown>> {
  const resolvedTarget = await resolveSummaryTargetAndColumns(
    adapter,
    params,
    isCodeMode,
  );
  const { input, tableName, outputTableName, table, tableCheck, isFtsTable } =
    resolvedTarget;
  let { resolvedCols } = resolvedTarget;

  const { whereSql, whereParams: queryParams } = await buildStatWhereClause(
    adapter,
    tableName,
    tableCheck.table,
    input,
    isCodeMode,
  );
  if (resolvedCols.length === 0) {
    return { success: true, table: outputTableName, summaries: [] };
  }
  if (resolvedCols.length > 100) {
    resolvedCols = resolvedCols.slice(0, 100);
  }

  const validColumns = resolvedCols
    .map((col, index) => ({ ...col, index }))
    .filter(
      (col) => isNumericType(col.type) && !(isFtsTable && col.hidden === 1),
    );
  const numericResults = await computeNumericColumnSummaries(
    adapter,
    table,
    validColumns,
    whereSql,
    queryParams,
    isFtsTable,
  );

  const summaries: {
    column: string;
    count?: number;
    avg?: number | null;
    min?: number | string | null;
    max?: number | string | null;
    error?: string;
  }[] = [];
  for (const [index, col] of resolvedCols.entries()) {
    const numRes = numericResults.get(index);
    if (numRes !== undefined) {
      summaries.push({ column: col.outputName, ...numRes });
    } else if (col.isExplicit) {
      summaries.push({ column: col.outputName, error: "Not numeric" });
    }
  }

  return { success: true, table: outputTableName, summaries };
}

async function handleSummaryTool(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    return await executeSummaryToolQuery(
      adapter,
      params,
      context.isCodeMode === true,
    );
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

/**
 * Summary statistics for all numeric columns
 */
export function createSummaryStatsTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_summary",
    description: "Get summary statistics for multiple columns at once.",
    group: "stats",
    inputSchema: SummaryStatsSchema,
    outputSchema: StatsSummaryOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Summary Stats"),
    handler: (params: unknown, context: RequestContext) =>
      handleSummaryTool(adapter, params, context),
  };
}
