import {
  formatStatTable,
  buildStatWhereClause,
} from "./helpers.js";
import { assertGroupByDynamicNumericColumn } from "./basic-count-target.js";
import { resolveCorrelationInputAndColumns } from "./correlation-resolution.js";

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
  StatsCorrelationOutputSchema,
  CorrelationSchema,
} from "../../schemas/stats.js";

import {
  buildCorrelationResponse,
  computeCorrelationVarRow,
  hasConstantCorrelationColumn,
} from "./correlation-helpers.js";

function buildCorrelationAvgSql(
  table: string,
  col1: string,
  col2: string,
  baseWhere: string,
): string {
  return `SELECT 
          COUNT(*) as n,
          AVG(CAST(${col1} AS REAL)) as avgX,
          AVG(CAST(${col2} AS REAL)) as avgY,
          MAX(ABS(CAST(${col1} AS REAL))) as maxAbsX,
          MAX(ABS(CAST(${col2} AS REAL))) as maxAbsY,
          MIN(CAST(${col1} AS REAL)) as minX,
          MAX(CAST(${col1} AS REAL)) as maxX,
          CAST(MIN(CASE WHEN typeof(${col1}) = 'integer' THEN ${col1} END) AS TEXT) as intMinX,
          CAST(MAX(CASE WHEN typeof(${col1}) = 'integer' THEN ${col1} END) AS TEXT) as intMaxX,
          COUNT(CASE WHEN typeof(${col1}) = 'real' THEN 1 END) as realCountX,
          MIN(CAST(${col2} AS REAL)) as minY,
          MAX(CAST(${col2} AS REAL)) as maxY,
          CAST(MIN(CASE WHEN typeof(${col2}) = 'integer' THEN ${col2} END) AS TEXT) as intMinY,
          CAST(MAX(CASE WHEN typeof(${col2}) = 'integer' THEN ${col2} END) AS TEXT) as intMaxY,
          COUNT(CASE WHEN typeof(${col2}) = 'real' THEN 1 END) as realCountY
          FROM ${table}
          ${baseWhere}`;
}

async function handleSmallCorrelationSample(
  adapter: SqliteAdapter,
  effectiveTable: string,
  tableCheck: { schema: string; table: string },
  bareCol1: string,
  bareCol2: string,
  rawCol1: string,
  rawCol2: string,
  table: string,
  col1: string,
  col2: string,
  whereSql: string,
  queryParams: unknown[],
  sampleCount: number,
): Promise<Record<string, unknown>> {
  if (sampleCount === 0) {
    await assertGroupByDynamicNumericColumn(
      adapter,
      effectiveTable,
      tableCheck,
      bareCol1,
      rawCol1,
      table,
      col1,
      whereSql,
      queryParams,
    );
    await assertGroupByDynamicNumericColumn(
      adapter,
      effectiveTable,
      tableCheck,
      bareCol2,
      rawCol2,
      table,
      col2,
      whereSql,
      queryParams,
    );
  }
  return {
    success: true,
    column1: bareCol1,
    column2: bareCol2,
    n: sampleCount,
    sampleSize: sampleCount,
    correlation: null,
    message: "Need at least 2 data points",
  };
}

async function executeCorrelationToolQuery(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<Record<string, unknown>> {
  const { input, effectiveTable, tableCheck, bareCol1, bareCol2 } =
    await resolveCorrelationInputAndColumns(adapter, params, isCodeMode);

  const table = formatStatTable(effectiveTable, tableCheck);
  const col1 = quoteSingleIdentifier(bareCol1);
  const col2 = quoteSingleIdentifier(bareCol2);

  let baseWhere = `WHERE ${col1} IS NOT NULL AND typeof(${col1}) IN ('integer', 'real') AND ${col1} > -9e999 AND ${col1} < 9e999 
            AND ${col2} IS NOT NULL AND typeof(${col2}) IN ('integer', 'real') AND ${col2} > -9e999 AND ${col2} < 9e999`;
  const { whereSql, whereParams: queryParams } = await buildStatWhereClause(
    adapter,
    effectiveTable,
    tableCheck.table,
    input,
    isCodeMode,
  );
  if (whereSql !== "") {
    baseWhere += ` AND (${whereSql})`;
  }

  const avgResult = await adapter.executeReadQuery(
    buildCorrelationAvgSql(table, col1, col2, baseWhere),
    queryParams,
  );
  const avgRow = avgResult.rows?.[0];

  if (!avgRow || Number(avgRow["n"]) < 2) {
    return handleSmallCorrelationSample(
      adapter,
      effectiveTable,
      tableCheck,
      bareCol1,
      bareCol2,
      input.column1,
      input.column2,
      table,
      col1,
      col2,
      whereSql,
      queryParams,
      avgRow ? Number(avgRow["n"]) : 0,
    );
  }

  const n = Number(avgRow["n"]);
  if (hasConstantCorrelationColumn(avgRow)) {
    return {
      success: true,
      column1: bareCol1,
      column2: bareCol2,
      n,
      sampleSize: n,
      correlation: null,
    };
  }

  const varRow = await computeCorrelationVarRow(
    adapter,
    table,
    baseWhere,
    col1,
    col2,
    avgRow,
    queryParams,
  );
  return buildCorrelationResponse(bareCol1, bareCol2, n, varRow);
}

async function handleCorrelationTool(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    return await executeCorrelationToolQuery(
      adapter,
      params,
      context.isCodeMode === true,
    );
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

/**
 * Correlation between two columns
 */
export function createCorrelationTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_correlation",
    description:
      "Calculate Pearson correlation coefficient between two numeric columns.",
    group: "stats",
    inputSchema: CorrelationSchema,
    outputSchema: StatsCorrelationOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Correlation"),
    handler: (params: unknown, context: RequestContext) =>
      handleCorrelationTool(adapter, params, context),
  };
}
