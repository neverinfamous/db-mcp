import {
  formatCellValue,
  formatStatTable,
  buildStatWhereClause,
} from "./helpers.js";
import { assertGroupByDynamicNumericColumn } from "./basic-count-target.js";
import { resolveGroupByInputAndTarget } from "./group-by-resolution.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import type { ErrorResponse } from "../../../../utils/errors/index.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import {
  StatsGroupByOutputSchema,
  GroupByStatsSchema,
} from "../../schemas/stats.js";

/** Largest magnitude integer that round-trips through a JS number (2^53 - 1). */
const UNSAFE_INT_BOUND = "9007199254740991";

/**
 * Integers outside ±(2^53 - 1) are cast to TEXT so they survive the
 * JS number boundary without precision loss across both native and WASM SQLite.
 */
const exactIntExpr = (expr: string): string =>
  `CASE WHEN typeof(${expr}) = 'integer' AND (${expr} > ${UNSAFE_INT_BOUND} OR ${expr} < -${UNSAFE_INT_BOUND}) THEN CAST(${expr} AS TEXT) ELSE ${expr} END`;

function buildGroupBySql(
  statType: string,
  statFunc: string,
  table: string,
  valueColumn: string,
  groupByColumn: string,
  groupSqlAlias: string,
  aggSqlAlias: string,
  whereClauseSql: string,
  orderClause: string,
  limit: number,
  exactIntSum: boolean,
): string {
  const groupSelectExpr = exactIntExpr(groupByColumn);
  let sql = `SELECT ${groupSelectExpr} as ${groupSqlAlias}, `;
  if (statType === "avg") {
    const finiteExpr = `CASE WHEN typeof(${valueColumn}) IN ('integer', 'real') AND ${valueColumn} > -9e999 AND ${valueColumn} < 9e999 THEN ${valueColumn} END`;
    const scaledExpr = `CASE WHEN typeof(${valueColumn}) IN ('integer', 'real') AND ${valueColumn} > -9e999 AND ${valueColumn} < 9e999 THEN ${valueColumn} / 4294967296.0 END`;
    sql += `CASE WHEN ABS(AVG(${finiteExpr})) < 9e999 THEN AVG(${finiteExpr}) WHEN ABS(AVG(${scaledExpr}) * 4294967296.0) < 9e999 THEN AVG(${scaledExpr}) * 4294967296.0 ELSE NULL END as ${aggSqlAlias}`;
  } else if (statType === "sum") {
    const finiteRealExpr = `CASE WHEN typeof(${valueColumn}) IN ('integer', 'real') AND ${valueColumn} > -9e999 AND ${valueColumn} < 9e999 THEN CAST(${valueColumn} AS REAL) END`;
    const scaledExpr = `CASE WHEN typeof(${valueColumn}) IN ('integer', 'real') AND ${valueColumn} > -9e999 AND ${valueColumn} < 9e999 THEN ${valueColumn} / 4294967296.0 END`;
    const realSumExpr = `CASE WHEN ABS(SUM(${finiteRealExpr})) < 9e999 THEN SUM(${finiteRealExpr}) WHEN ABS(SUM(${scaledExpr}) * 4294967296.0) < 9e999 THEN SUM(${scaledExpr}) * 4294967296.0 ELSE NULL END`;
    const realCountExpr = `COUNT(CASE WHEN typeof(${valueColumn}) = 'real' AND ${valueColumn} > -9e999 AND ${valueColumn} < 9e999 THEN 1 END)`;
    if (exactIntSum) {
      sql += `CASE WHEN ${realCountExpr} = 0 THEN SUM(CASE WHEN typeof(${valueColumn}) = 'integer' THEN ${valueColumn} END) ELSE ${realSumExpr} END as ${aggSqlAlias}`;
    } else {
      const intCountExpr = `COUNT(CASE WHEN typeof(${valueColumn}) = 'integer' THEN 1 END)`;
      const hiSumExpr = exactIntExpr(
        `SUM(CASE WHEN typeof(${valueColumn}) = 'integer' THEN (${valueColumn} / 1000000000) END)`,
      );
      const loSumExpr = exactIntExpr(
        `SUM(CASE WHEN typeof(${valueColumn}) = 'integer' THEN (${valueColumn} % 1000000000) END)`,
      );
      sql += `${realSumExpr} as ${aggSqlAlias}, ${realCountExpr} as _mcp_real_cnt, ${intCountExpr} as _mcp_int_cnt, ${hiSumExpr} as _mcp_hi_sum, ${loSumExpr} as _mcp_lo_sum`;
    }
  } else if (statType !== "count") {
    sql += `${statFunc}(CASE WHEN typeof(${valueColumn}) IN ('integer', 'real') AND ${valueColumn} > -9e999 AND ${valueColumn} < 9e999 THEN ${valueColumn} END) as ${aggSqlAlias}`;
  } else {
    sql += `${statFunc}(${valueColumn}) as ${aggSqlAlias}`;
  }
  sql += `\n                  FROM ${table}`;
  if (whereClauseSql !== "") {
    sql += ` WHERE ${whereClauseSql}`;
  }
  sql += ` GROUP BY ${groupByColumn} ORDER BY ${orderClause} LIMIT ${limit}`;
  if ((statType === "sum" && exactIntSum) || statType === "min" || statType === "max") {
    return `SELECT ${groupSqlAlias}, ${exactIntExpr(aggSqlAlias)} as ${aggSqlAlias} FROM (${sql})`;
  }
  return sql;
}

async function shouldTryExactGroupByIntSum(
  adapter: SqliteAdapter,
  table: string,
  valueColumn: string,
  groupByColumn: string,
  whereClauseSql: string,
  queryParams: unknown[],
): Promise<boolean> {
  // Pre-check whether any group has integer values and whether any
  // group's integer sum exceeds the signed 64-bit range (±2^63). Skipping
  // the exact int64 SUM query when overflow is guaranteed avoids a
  // spurious DB_QUERY_FAILED error log from the query executor.
  let preCheckSql = `SELECT MAX(ABS(_mcp_rsum)) as max_abs_sum, COUNT(_mcp_rsum) as int_groups FROM (SELECT SUM(CASE WHEN typeof(${valueColumn}) = 'integer' THEN CAST(${valueColumn} AS REAL) END) as _mcp_rsum FROM ${table}`;
  if (whereClauseSql !== "") {
    preCheckSql += ` WHERE ${whereClauseSql}`;
  }
  preCheckSql += ` GROUP BY ${groupByColumn})`;
  const preCheckRes = await adapter.executeReadQuery(preCheckSql, queryParams);
  const preRow = preCheckRes.rows?.[0];
  const intGroups = Number(preRow?.["int_groups"] ?? 0);
  const rawMaxAbs = preRow?.["max_abs_sum"];
  const maxAbsSum =
    rawMaxAbs === null || rawMaxAbs === undefined ? 0 : Number(rawMaxAbs);
  return intGroups > 0 && Number.isFinite(maxAbsSum) && maxAbsSum <= 2 ** 63;
}

function formatGroupByRow(
  row: Record<string, unknown>,
  aggSqlAlias: string,
  groupSqlAlias: string,
  outputGroupKey: string,
  statType: string,
): Record<string, unknown> {
  let val = row[aggSqlAlias];
  if (
    statType === "sum" &&
    row["_mcp_hi_sum"] !== undefined &&
    Number(row["_mcp_real_cnt"] ?? 0) === 0 &&
    Number(row["_mcp_int_cnt"] ?? 0) > 0
  ) {
    try {
      const rawHi = row["_mcp_hi_sum"];
      const rawLo = row["_mcp_lo_sum"];
      const hi =
        typeof rawHi === "number" ||
        typeof rawHi === "bigint" ||
        typeof rawHi === "string"
          ? BigInt(rawHi)
          : 0n;
      const lo =
        typeof rawLo === "number" ||
        typeof rawLo === "bigint" ||
        typeof rawLo === "string"
          ? BigInt(rawLo)
          : 0n;
      const exactSum = hi * 1000000000n + lo;
      if (exactSum >= -9223372036854775808n && exactSum <= 9223372036854775807n) {
        val =
          exactSum > 9007199254740991n || exactSum < -9007199254740991n
            ? exactSum.toString()
            : Number(exactSum);
      }
    } catch {
      // Keep REAL approximation
    }
  }
  return {
    [outputGroupKey]: formatCellValue(row[groupSqlAlias]),
    _mcp_stat_value:
      typeof val === "number" && !Number.isFinite(val)
        ? null
        : formatCellValue(val),
  };
}

async function runGroupBySqlWithFallback(
  adapter: SqliteAdapter,
  buildSql: (exactIntSum: boolean) => string,
  tryExactIntSum: boolean,
  queryParams: unknown[],
): Promise<Awaited<ReturnType<typeof adapter.executeReadQuery>>> {
  try {
    return await adapter.executeReadQuery(
      buildSql(tryExactIntSum),
      queryParams,
    );
  } catch (queryError: unknown) {
    const msg =
      queryError instanceof Error ? queryError.message : String(queryError);
    if (!tryExactIntSum || !/integer overflow/i.test(msg)) throw queryError;
    return adapter.executeReadQuery(buildSql(false), queryParams);
  }
}

function pickSafeGroupByAliases(
  resolvedGroupByCol: string,
  resolvedValueCol: string,
): { aggSqlAlias: string; groupSqlAlias: string } {
  const usedColsLower = new Set([
    resolvedGroupByCol.toLowerCase(),
    resolvedValueCol.toLowerCase(),
  ]);
  const aggSqlAlias = !usedColsLower.has("_mcp_agg_val")
    ? "_mcp_agg_val"
    : !usedColsLower.has("_mcp_agg_val_2")
      ? "_mcp_agg_val_2"
      : "_mcp_agg_val_3";
  const groupSqlAlias = !usedColsLower.has("_mcp_group_key")
    ? "_mcp_group_key"
    : !usedColsLower.has("_mcp_group_key_2")
      ? "_mcp_group_key_2"
      : "_mcp_group_key_3";
  return { aggSqlAlias, groupSqlAlias };
}

async function formatAndValidateGroupByResults(
  adapter: SqliteAdapter,
  rows: Record<string, unknown>[] | undefined,
  statType: string,
  effectiveTable: string,
  tableCheck: { schema: string; table: string },
  resolvedGroupByCol: string,
  resolvedValueCol: string,
  requestedValueCol: string,
  table: string,
  valueColumn: string,
  aggSqlAlias: string,
  groupSqlAlias: string,
  whereClauseSql: string,
  queryParams: unknown[],
): Promise<Record<string, unknown>> {
  const outputGroupKey =
    resolvedGroupByCol === "_mcp_stat_value"
      ? "_mcp_group_key"
      : resolvedGroupByCol;
  const formattedResults =
    rows?.map((row) =>
      formatGroupByRow(row, aggSqlAlias, groupSqlAlias, outputGroupKey, statType),
    ) ?? [];

  if (
    statType !== "count" &&
    valueColumn !== "*" &&
    valueColumn !== "1" &&
    formattedResults.every((r) => r["_mcp_stat_value"] === null)
  ) {
    await assertGroupByDynamicNumericColumn(
      adapter,
      effectiveTable,
      tableCheck,
      resolvedValueCol,
      requestedValueCol,
      table,
      valueColumn,
      whereClauseSql,
      queryParams,
    );
  }

  return {
    success: true,
    statistic: statType,
    rowCount: rows?.length ?? 0,
    results: formattedResults,
  };
}

async function executeResolvedGroupByQuery(
  adapter: SqliteAdapter,
  statType: string,
  table: string,
  valueColumn: string,
  groupByColumn: string,
  groupSqlAlias: string,
  aggSqlAlias: string,
  whereClauseSql: string,
  orderClause: string,
  limit: number,
  queryParams: unknown[],
): Promise<Awaited<ReturnType<typeof adapter.executeReadQuery>>> {
  const tryExactIntSum =
    statType === "sum" &&
    (await shouldTryExactGroupByIntSum(
      adapter,
      table,
      valueColumn,
      groupByColumn,
      whereClauseSql,
      queryParams,
    ));
  return runGroupBySqlWithFallback(
    adapter,
    (exactIntSum) =>
      buildGroupBySql(
        statType,
        statType.toUpperCase(),
        table,
        valueColumn,
        groupByColumn,
        groupSqlAlias,
        aggSqlAlias,
        whereClauseSql,
        orderClause,
        limit,
        exactIntSum,
      ),
    tryExactIntSum,
    queryParams,
  );
}

async function executeGroupByStatsQuery(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<Record<string, unknown>> {
  const resolved = await resolveGroupByInputAndTarget(
    adapter,
    params,
    isCodeMode,
  );
  const { input, statType, effectiveTable, tableCheck, resolvedGroupByCol, resolvedValueCol } =
    resolved;
  const table = formatStatTable(effectiveTable, tableCheck);
  const valueColumn =
    resolvedValueCol === "*" || resolvedValueCol === "1"
      ? resolvedValueCol
      : quoteSingleIdentifier(resolvedValueCol);
  const groupByColumn = quoteSingleIdentifier(resolvedGroupByCol);
  const { aggSqlAlias, groupSqlAlias } = pickSafeGroupByAliases(
    resolvedGroupByCol,
    resolvedValueCol,
  );
  const { whereSql: whereClauseSql, whereParams: queryParams } =
    await buildStatWhereClause(
      adapter,
      effectiveTable,
      tableCheck.table,
      input,
      isCodeMode,
    );
  const orderDirection =
    resolved.effectiveOrderDirection === "asc" ? "ASC" : "DESC";
  const orderClause =
    resolved.effectiveOrderBy === "value"
      ? `${aggSqlAlias} ${orderDirection} NULLS LAST`
      : `${groupByColumn} ${orderDirection}`;

  const result = await executeResolvedGroupByQuery(
    adapter,
    statType,
    table,
    valueColumn,
    groupByColumn,
    groupSqlAlias,
    aggSqlAlias,
    whereClauseSql,
    orderClause,
    input.limit,
    queryParams,
  );

  return formatAndValidateGroupByResults(
    adapter,
    result.rows,
    statType,
    effectiveTable,
    tableCheck,
    resolvedGroupByCol,
    resolvedValueCol,
    resolved.requestedValueCol,
    table,
    valueColumn,
    aggSqlAlias,
    groupSqlAlias,
    whereClauseSql,
    queryParams,
  );
}

async function handleGroupByStats(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    return await executeGroupByStatsQuery(
      adapter,
      params,
      context.isCodeMode === true,
    );
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

/**
 * Group by with aggregation
 */
export function createGroupByStatsTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_group_by",
    description: "Aggregate statistics grouped by a column.",
    group: "stats",
    inputSchema: GroupByStatsSchema,
    outputSchema: StatsGroupByOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Group By Stats"),
    handler: (params: unknown, context: RequestContext) =>
      handleGroupByStats(adapter, params, context),
  };
}
