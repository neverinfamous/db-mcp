/**
 * Basic Statistics Tools
 *
 * Core statistical tools: basic stats, count, group-by, histogram, percentile, sample.
 */

import {
  validateColumnExists,
  validateTableExists,
  validateNumericColumn,
  formatStatTable,
  buildStatWhereClause,
  splitDottedTableColumn,
} from "./helpers.js";
import {
  assertDynamicNumericColumn,
  resolveDirectStatsCandidate,
  resolveExplicitStatsSchemaTarget,
} from "./basic-count-target.js";
import {
  prepareBasicStatsCodeModeCandidate,
  recoverBasicStatsCodeModeTableTarget,
} from "./basic-count-recovery.js";
export { splitDottedTableColumn };

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  quoteSingleIdentifier,
} from "../../../../utils/index.js";
import type { ErrorResponse } from "../../../../utils/errors/index.js";
import {
  formatHandlerError,
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  StatsBasicOutputSchema,
  BasicStatsSchema,
  BasicStatsValidationSchema,
  BasicStatsCodeModeValidationSchema,
} from "../../schemas/stats.js";

/** Largest magnitude integer that round-trips through a JS number (2^53 - 1). */
const UNSAFE_INT_BOUND = "9007199254740991";
const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);
const INTEGER_TEXT_RE = /^-?\d+$/;

/**
 * Integers outside ±(2^53 - 1) are cast to TEXT so they survive the
 * JS number boundary without precision loss across both native and WASM SQLite.
 */
const exactIntExpr = (expr: string): string =>
  `CASE WHEN typeof(${expr}) = 'integer' AND (${expr} > ${UNSAFE_INT_BOUND} OR ${expr} < -${UNSAFE_INT_BOUND}) THEN CAST(${expr} AS TEXT) ELSE ${expr} END`;

/** Convert a BigInt to a number when safe, otherwise its exact decimal string. */
function bigIntToExact(value: bigint): number | string {
  if (value > MAX_SAFE_BIG || value < -MAX_SAFE_BIG) return value.toString();
  const num = Number(value);
  return num === 0 ? 0 : num;
}

/**
 * Normalize an aggregate result to a finite number, or an exact decimal string
 * for integers outside the JS safe-integer range. Non-finite values map to null.
 */
function toExactNumericOrNull(val: unknown): number | string | null {
  if (val === null || val === undefined) return null;
  if (typeof val === "bigint") return bigIntToExact(val);
  if (typeof val === "string" && INTEGER_TEXT_RE.test(val.trim())) {
    return bigIntToExact(BigInt(val.trim()));
  }
  const num = typeof val === "number" ? val : Number(val);
  if (!Number.isFinite(num)) return null;
  return num === 0 ? 0 : num;
}

/**
 * Compute max - min. When every value is an integer the subtraction is exact
 * (BigInt), returning a string if the result exceeds the safe-integer range.
 */
function computeRange(
  min: number | string | null,
  max: number | string | null,
  allIntegers: boolean,
): number | string | null {
  if (min === null || max === null) return null;
  const isIntLike = (v: number | string): boolean =>
    typeof v === "string" || Number.isInteger(v);
  if (allIntegers && isIntLike(min) && isIntLike(max)) {
    return bigIntToExact(BigInt(max) - BigInt(min));
  }
  const raw = Number(max) - Number(min);
  if (!Number.isFinite(raw)) return null;
  return raw === 0 ? 0 : raw;
}

interface ResolvedBasicStatsTarget {
  effectiveTable: string;
  effectiveColumn: string;
  tableCheck: { schema: string; table: string };
  resolvedCol: string;
  input: ReturnType<typeof BasicStatsValidationSchema.parse>;
}

const toNumberOrNull = (val: unknown): number | null => {
  if (val === null || val === undefined) return null;
  if (typeof val === "number") {
    if (!Number.isFinite(val)) return null;
    return val === 0 ? 0 : val;
  }
  const num = Number(val);
  if (!Number.isFinite(num)) return null;
  return num === 0 ? 0 : num;
};

async function throwIfUnsplitBasicTableExists(
  adapter: SqliteAdapter,
  unsplitTableOrColumnInput: string | undefined,
  schema: string | undefined,
): Promise<void> {
  if (unsplitTableOrColumnInput === undefined) return;
  try {
    if (schema !== undefined) {
      await resolveExplicitStatsSchemaTarget(
        adapter,
        schema,
        unsplitTableOrColumnInput,
        "*",
        true,
      );
    } else {
      await validateTableExists(adapter, unsplitTableOrColumnInput, true);
    }
  } catch {
    return;
  }
  throw new ValidationError(
    "column: Invalid input: expected string, received undefined",
  );
}

async function resolveBasicTargetWithSchema(
  adapter: SqliteAdapter,
  schema: string,
  effectiveTable: string,
  effectiveColumn: string,
  isCodeMode: boolean,
  unsplitTableOrColumnInput: string | undefined,
): Promise<{
  effectiveTable: string;
  effectiveColumn: string;
  tableCheck: { schema: string; table: string };
}> {
  try {
    const explicitTarget = await resolveExplicitStatsSchemaTarget(
      adapter,
      schema,
      effectiveTable,
      effectiveColumn,
      isCodeMode,
    );
    return {
      effectiveTable: explicitTarget.effectiveTable,
      effectiveColumn: explicitTarget.effectiveColumn ?? effectiveColumn,
      tableCheck: explicitTarget.tableCheck,
    };
  } catch (schemaErr: unknown) {
    if (
      isCodeMode &&
      schemaErr instanceof ResourceNotFoundError &&
      schemaErr.code === "TABLE_NOT_FOUND"
    ) {
      await throwIfUnsplitBasicTableExists(
        adapter,
        unsplitTableOrColumnInput,
        schema,
      );
    }
    throw schemaErr;
  }
}

async function resolveBasicStatsTarget(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<ResolvedBasicStatsTarget> {
  let unsplitTableOrColumnInput: string | undefined;
  let candidateParams: unknown;

  // [INVARIANT] Gate Code Mode positional, container, snake_case, and
  // table-splitting/argument-swapping heuristics behind context.isCodeMode === true.
  if (isCodeMode) {
    const prepared = await prepareBasicStatsCodeModeCandidate(adapter, params);
    candidateParams = prepared.candidateParams;
    unsplitTableOrColumnInput = prepared.unsplitTableOrColumnInput;
  } else {
    candidateParams = await resolveDirectStatsCandidate(adapter, params, false);
  }

  const input = isCodeMode
    ? BasicStatsCodeModeValidationSchema.parse(candidateParams)
    : BasicStatsValidationSchema.parse(candidateParams);

  let effectiveTable = input.table;
  let effectiveColumn = input.column;
  let tableCheck: { schema: string; table: string };

  if (input.schema !== undefined) {
    const resolved = await resolveBasicTargetWithSchema(
      adapter,
      input.schema,
      effectiveTable,
      effectiveColumn,
      isCodeMode,
      unsplitTableOrColumnInput,
    );
    effectiveTable = resolved.effectiveTable;
    effectiveColumn = resolved.effectiveColumn;
    tableCheck = resolved.tableCheck;
  } else {
    try {
      tableCheck = await validateTableExists(adapter, effectiveTable, isCodeMode);
    } catch (tableErr: unknown) {
      if (!isCodeMode) throw tableErr;
      await throwIfUnsplitBasicTableExists(
        adapter,
        unsplitTableOrColumnInput,
        undefined,
      );
      const recovered = await recoverBasicStatsCodeModeTableTarget(
        adapter,
        params,
        effectiveTable,
        effectiveColumn,
        tableErr,
      );
      effectiveTable = recovered.effectiveTable;
      effectiveColumn = recovered.effectiveColumn;
      tableCheck = recovered.tableCheck;
    }
  }

  const resolvedCol = await validateColumnExists(
    adapter,
    effectiveTable,
    effectiveColumn,
    isCodeMode,
  );
  await validateNumericColumn(
    adapter,
    effectiveTable,
    effectiveColumn,
    isCodeMode,
  );

  return {
    effectiveTable,
    effectiveColumn,
    tableCheck,
    resolvedCol,
    input,
  };
}

async function fetchExactIntegerSum(
  adapter: SqliteAdapter,
  table: string,
  column: string,
  whereClauseSql: string,
  queryParams: unknown[],
): Promise<number | string | null> {
  let exactSumSql = `SELECT ${exactIntExpr("_mcp_isum")} as isum FROM (SELECT SUM(CASE WHEN typeof(${column}) = 'integer' THEN ${column} END) as _mcp_isum FROM ${table}`;
  if (whereClauseSql !== "") {
    exactSumSql += ` WHERE ${whereClauseSql}`;
  }
  exactSumSql += ")";
  try {
    const exactRes = await adapter.executeReadQuery(exactSumSql, queryParams);
    return toExactNumericOrNull(exactRes.rows?.[0]?.["isum"]);
  } catch (sumError: unknown) {
    const msg = sumError instanceof Error ? sumError.message : String(sumError);
    if (!/integer overflow/i.test(msg)) throw sumError;
    return null;
  }
}

async function fetchFallbackAvgAndSum(
  adapter: SqliteAdapter,
  table: string,
  column: string,
  whereClauseSql: string,
  queryParams: unknown[],
  countVal: number,
  avgVal: number | null,
  sumVal: number | string | null,
): Promise<{ avgVal: number | null; sumVal: number | string | null }> {
  let avgFallbackSql = `SELECT SUM((CASE WHEN typeof(${column}) IN ('integer', 'real') AND ${column} > -9e999 AND ${column} < 9e999 THEN ${column} END) / ${String(countVal)}.0) as avg, SUM((CASE WHEN typeof(${column}) IN ('integer', 'real') AND ${column} > -9e999 AND ${column} < 9e999 THEN ${column} END) / 4294967296.0) * 4294967296.0 as sum FROM ${table}`;
  if (whereClauseSql !== "") {
    avgFallbackSql += ` WHERE ${whereClauseSql}`;
  }
  const fallbackRes = await adapter.executeReadQuery(
    avgFallbackSql,
    queryParams,
  );
  return {
    avgVal: avgVal ?? toNumberOrNull(fallbackRes.rows?.[0]?.["avg"]),
    sumVal: sumVal ?? toNumberOrNull(fallbackRes.rows?.[0]?.["sum"]),
  };
}

function buildBasicStatsSql(
  table: string,
  column: string,
  whereClauseSql: string,
): string {
  const finiteExpr = `CASE WHEN typeof(${column}) IN ('integer', 'real') AND ${column} > -9e999 AND ${column} < 9e999 THEN ${column} END`;
  let sql = `SELECT
                  COUNT(${finiteExpr}) as count,
                  COUNT(CASE WHEN typeof(${column}) = 'real' AND ${column} > -9e999 AND ${column} < 9e999 THEN 1 END) as real_count,
                  COUNT(CASE WHEN typeof(${column}) IN ('text', 'blob') THEN 1 END) as nonnum_count,
                  SUM(CASE WHEN typeof(${column}) IN ('integer', 'real') AND ${column} > -9e999 AND ${column} < 9e999 THEN CAST(${column} AS REAL) END) as sum,
                  AVG(${finiteExpr}) as avg,
                  ${exactIntExpr(`MIN(${finiteExpr})`)} as min,
                  ${exactIntExpr(`MAX(${finiteExpr})`)} as max
              FROM ${table}`;
  if (whereClauseSql !== "") {
    sql += ` WHERE ${whereClauseSql}`;
  }
  return sql;
}

async function resolveSumAndRange(
  adapter: SqliteAdapter,
  table: string,
  column: string,
  whereClauseSql: string,
  queryParams: unknown[],
  countVal: number,
  realCount: number,
  row: Record<string, unknown> | undefined,
): Promise<{
  sumVal: number | string | null;
  avgVal: number | null;
  minVal: number | string | null;
  maxVal: number | string | null;
  rangeVal: number | string | null;
}> {
  const minVal = toExactNumericOrNull(row?.["min"]);
  const maxVal = toExactNumericOrNull(row?.["max"]);
  let sumVal: number | string | null = toNumberOrNull(row?.["sum"]);
  let avgVal = toNumberOrNull(row?.["avg"]);
  if (countVal > 0 && (avgVal === null || sumVal === null) && minVal !== null) {
    const fallback = await fetchFallbackAvgAndSum(
      adapter,
      table,
      column,
      whereClauseSql,
      queryParams,
      countVal,
      avgVal,
      sumVal,
    );
    avgVal = fallback.avgVal;
    sumVal = fallback.sumVal;
  }

  // All-integer columns: attempt an exact 64-bit integer SUM so results
  // beyond ±2^53 are returned as exact strings instead of lossy REALs.
  if (
    countVal > 0 &&
    realCount === 0 &&
    (typeof sumVal !== "number" || Math.abs(sumVal) <= 2 ** 63)
  ) {
    const exactSum = await fetchExactIntegerSum(
      adapter,
      table,
      column,
      whereClauseSql,
      queryParams,
    );
    if (exactSum !== null) sumVal = exactSum;
  }

  return {
    sumVal,
    avgVal,
    minVal,
    maxVal,
    rangeVal: computeRange(minVal, maxVal, realCount === 0),
  };
}

async function executeBasicStatsQuery(
  adapter: SqliteAdapter,
  target: ResolvedBasicStatsTarget,
  isCodeMode: boolean,
): Promise<Record<string, unknown>> {
  const { effectiveTable, effectiveColumn, tableCheck, resolvedCol, input } =
    target;
  const table = formatStatTable(effectiveTable, tableCheck);
  const column = quoteSingleIdentifier(resolvedCol);

  const { whereSql: whereClauseSql, whereParams: queryParams } =
    await buildStatWhereClause(
      adapter,
      effectiveTable,
      tableCheck.table,
      input,
      isCodeMode,
    );
  const sql = buildBasicStatsSql(table, column, whereClauseSql);

  const result = await adapter.executeReadQuery(sql, queryParams);
  const row = result.rows?.[0];

  const countVal = Number(row?.["count"] ?? 0);
  const realCount = Number(row?.["real_count"] ?? 0);
  const nonnumCount = Number(row?.["nonnum_count"] ?? 0);
  if (countVal === 0) {
    await assertDynamicNumericColumn(
      adapter,
      effectiveTable,
      tableCheck,
      resolvedCol,
      effectiveColumn,
      table,
      column,
      whereClauseSql,
      nonnumCount,
    );
  }
  const metrics = await resolveSumAndRange(
    adapter,
    table,
    column,
    whereClauseSql,
    queryParams,
    countVal,
    realCount,
    row,
  );

  return {
    success: true,
    column: resolvedCol,
    stats: {
      count: countVal,
      sum: metrics.sumVal,
      avg: metrics.avgVal,
      min: metrics.minVal,
      max: metrics.maxVal,
      range: metrics.rangeVal,
    },
  };
}

async function handleBasicStats(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    const isCodeMode = context.isCodeMode === true;
    const target = await resolveBasicStatsTarget(adapter, params, isCodeMode);
    return await executeBasicStatsQuery(adapter, target, isCodeMode);
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

/**
 * Basic statistics (count, sum, avg, min, max, range)
 */
export function createBasicStatsTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_basic",
    description:
      "Get basic statistics (count, sum, avg, min, max) for a numeric column.",
    group: "stats",
    inputSchema: BasicStatsSchema,
    outputSchema: StatsBasicOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Basic Statistics"),
    handler: (params: unknown, context: RequestContext) =>
      handleBasicStats(adapter, params, context),
  };
}

export { createCountTool } from "./count.js";
export { createGroupByStatsTool } from "./group-by.js";
export { createHistogramTool } from "./histogram.js";
export { createPercentileTool } from "./percentile.js";
export { createSampleTool } from "./sample.js";
