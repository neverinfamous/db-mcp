import {
  validateColumnExists,
  validateNumericColumn,
  validateTableExists,
  formatStatTable,
  buildStatWhereClause,
} from "./helpers.js";
import {
  assertDynamicNumericColumn,
  resolveDottedWithOptionalSchema,
  resolveExplicitStatsSchemaTarget,
} from "./basic-count-target.js";
import {
  prepareHistogramCodeModeCandidate,
  recoverHistogramCodeModeTableTarget,
} from "./histogram-recovery.js";

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import type { ErrorResponse } from "../../../../utils/errors/index.js";
import {
  formatHandlerError,
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  StatsHistogramOutputSchema,
  HistogramSchema,
  HistogramValidationSchema,
  HistogramCodeModeValidationSchema,
  preprocessHistogramDirectBase,
} from "../../schemas/stats.js";
import { rowNumber } from "../../../../utils/row-accessors.js";

interface ResolvedHistogramTarget {
  effectiveTable: string;
  effectiveColumn: string;
  tableCheck: { schema: string; table: string };
  resolvedCol: string;
  input: ReturnType<typeof HistogramValidationSchema.parse>;
}

async function resolveHistogramSchemaTarget(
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
      unsplitTableOrColumnInput !== undefined &&
      schemaErr instanceof ResourceNotFoundError &&
      schemaErr.code === "TABLE_NOT_FOUND"
    ) {
      let unsplitExists = false;
      try {
        await resolveExplicitStatsSchemaTarget(
          adapter,
          schema,
          unsplitTableOrColumnInput,
          "*",
          true,
        );
        unsplitExists = true;
      } catch {
        // ignore
      }
      if (unsplitExists) {
        throw new ValidationError(
          "column: Invalid input: expected string, received undefined",
        );
      }
    }
    throw schemaErr;
  }
}

async function prepareHistogramCandidate(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<{
  input: ReturnType<typeof HistogramValidationSchema.parse>;
  unsplitTableOrColumnInput: string | undefined;
}> {
  let unsplitTableOrColumnInput: string | undefined;
  let candidateParams: unknown = params;

  // [INVARIANT] Gate Code Mode positional, container, snake_case, and
  // table-splitting/argument-swapping heuristics behind context.isCodeMode === true.
  if (isCodeMode) {
    const prepared = await prepareHistogramCodeModeCandidate(adapter, params);
    candidateParams = prepared.candidateParams;
    unsplitTableOrColumnInput = prepared.unsplitTableOrColumnInput;
  } else {
    const directPre = preprocessHistogramDirectBase(params);
    if (
      isRecord(directPre) &&
      directPre["table"] === undefined &&
      typeof directPre["column"] === "string" &&
      directPre["column"].includes(".")
    ) {
      const split = await resolveDottedWithOptionalSchema(
        adapter,
        directPre["column"],
        directPre["schema"],
        false,
      );
      if (split !== null) {
        candidateParams = {
          ...directPre,
          table: split.table,
          column: split.column,
        };
      }
    }
  }

  const input = isCodeMode
    ? HistogramCodeModeValidationSchema.parse(candidateParams)
    : HistogramValidationSchema.parse(candidateParams);
  return { input, unsplitTableOrColumnInput };
}

async function resolveHistogramTarget(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<ResolvedHistogramTarget> {
  const { input, unsplitTableOrColumnInput } =
    await prepareHistogramCandidate(adapter, params, isCodeMode);

  let effectiveTable = input.table;
  let effectiveColumn = input.column;
  let tableCheck: { schema: string; table: string };
  if (input.schema !== undefined) {
    const resolved = await resolveHistogramSchemaTarget(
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
      const recovered = await recoverHistogramCodeModeTableTarget(
        adapter,
        effectiveTable,
        effectiveColumn,
        unsplitTableOrColumnInput,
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

const normZero = (n: number): number => (n === 0 ? 0 : n);

function buildHistogramBucketCases(
  column: string,
  bucketCount: number,
  getBucketBoundary: (k: number) => number,
): string[] {
  const bucketCases: string[] = [];
  for (let i = 0; i < bucketCount; i++) {
    const bucketMin = getBucketBoundary(i);
    const bucketMax = getBucketBoundary(i + 1);
    let caseSql: string;
    if (bucketCount === 1) {
      caseSql = `SUM(CASE WHEN typeof(${column}) IN ('integer', 'real') AND ${column} > -9e999 AND ${column} < 9e999 THEN 1 ELSE 0 END) as bucket_${i}`;
    } else if (i === 0) {
      caseSql = `SUM(CASE WHEN typeof(${column}) IN ('integer', 'real') AND ${column} > -9e999 AND ${column} < ${bucketMax} THEN 1 ELSE 0 END) as bucket_${i}`;
    } else if (i === bucketCount - 1) {
      caseSql = `SUM(CASE WHEN typeof(${column}) IN ('integer', 'real') AND ${column} >= ${bucketMin} AND ${column} < 9e999 THEN 1 ELSE 0 END) as bucket_${i}`;
    } else {
      caseSql = `SUM(CASE WHEN typeof(${column}) IN ('integer', 'real') AND ${column} >= ${bucketMin} AND ${column} < ${bucketMax} THEN 1 ELSE 0 END) as bucket_${i}`;
    }
    bucketCases.push(caseSql);
  }
  return bucketCases;
}

async function computeHistogramBuckets(
  adapter: SqliteAdapter,
  table: string,
  column: string,
  resolvedCol: string,
  effectiveTable: string,
  effectiveColumn: string,
  bucketCount: number,
  rowCount: number,
  minVal: number,
  maxVal: number,
  whereClauseSql: string,
  whereParams: unknown[],
): Promise<Record<string, unknown>> {
  const rawRange = maxVal - minVal;
  const rawBucketSize = Number.isFinite(rawRange)
    ? rawRange / bucketCount
    : maxVal / bucketCount - minVal / bucketCount;
  const bucketSize = normZero(rawBucketSize);

  if (!Number.isFinite(bucketSize)) {
    throw new ValidationError(
      `Data range is too large to calculate buckets for column '${effectiveColumn}' in table '${effectiveTable}'`,
      "VALIDATION_ERROR",
      {
        details: {
          resourceType: "column",
          resourceName: effectiveColumn,
          tableName: effectiveTable,
        },
      },
    );
  }

  if (bucketSize === 0 || minVal + bucketSize === minVal) {
    return {
      success: true,
      column: resolvedCol,
      range: { min: minVal, max: maxVal },
      bucketSize: 0,
      buckets: [{ bucket: 0, min: minVal, max: maxVal, count: rowCount }],
    };
  }

  const getBucketBoundary = (k: number): number => {
    if (k <= 0) return minVal;
    if (k >= bucketCount) return maxVal;
    const direct = minVal + k * bucketSize;
    const interpolated = Number.isFinite(direct)
      ? direct
      : ((bucketCount - k) / bucketCount) * minVal + (k / bucketCount) * maxVal;
    return normZero(Math.min(maxVal, Math.max(minVal, interpolated)));
  };

  const bucketCases = buildHistogramBucketCases(
    column,
    bucketCount,
    getBucketBoundary,
  );
  let sql = `SELECT ${bucketCases.join(", ")} FROM ${table}`;
  if (whereClauseSql !== "") {
    sql += ` WHERE ${whereClauseSql}`;
  }

  const result = await adapter.executeReadQuery(sql, whereParams);
  const buckets = Array.from({ length: bucketCount }, (_, i) => ({
    bucket: i,
    min: getBucketBoundary(i),
    max: getBucketBoundary(i + 1),
    count: Number(result.rows?.[0]?.[`bucket_${i}`] ?? 0),
  }));

  return {
    success: true,
    column: resolvedCol,
    range: { min: minVal, max: maxVal },
    bucketSize,
    buckets,
  };
}

async function executeHistogramQuery(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<Record<string, unknown>> {
  const {
    effectiveTable,
    effectiveColumn,
    tableCheck,
    resolvedCol,
    input,
  } = await resolveHistogramTarget(adapter, params, isCodeMode);

  const table = formatStatTable(effectiveTable, tableCheck);
  const column = quoteSingleIdentifier(resolvedCol);
  const { whereSql: whereClauseSql, whereParams } = await buildStatWhereClause(
    adapter,
    effectiveTable,
    tableCheck.table,
    input,
    isCodeMode,
  );

  let minMaxSql = `SELECT 
          CAST(MIN(CASE WHEN typeof(${column}) IN ('integer', 'real') AND ${column} > -9e999 AND ${column} < 9e999 THEN ${column} END) AS REAL) as min_val, 
          CAST(MAX(CASE WHEN typeof(${column}) IN ('integer', 'real') AND ${column} > -9e999 AND ${column} < 9e999 THEN ${column} END) AS REAL) as max_val, 
          COUNT(CASE WHEN typeof(${column}) IN ('integer', 'real') AND ${column} > -9e999 AND ${column} < 9e999 THEN ${column} END) as cnt,
          COUNT(CASE WHEN typeof(${column}) IN ('text', 'blob') THEN 1 END) as nonnum_count
        FROM ${table}`;
  if (whereClauseSql !== "") {
    minMaxSql += ` WHERE ${whereClauseSql}`;
  }

  const minMaxResult = await adapter.executeReadQuery(minMaxSql, whereParams);
  const rawMin = minMaxResult.rows?.[0]?.["min_val"];
  const rowCount = rowNumber(minMaxResult.rows?.[0], "cnt", 0);
  const nonnumCount = rowNumber(minMaxResult.rows?.[0], "nonnum_count", 0);

  if (rowCount === 0 || rawMin === null || rawMin === undefined) {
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
    return {
      success: true,
      column: resolvedCol,
      range: { min: 0, max: 0 },
      bucketSize: 0,
      buckets: [],
    };
  }

  return computeHistogramBuckets(
    adapter,
    table,
    column,
    resolvedCol,
    effectiveTable,
    effectiveColumn,
    input.buckets,
    rowCount,
    normZero(rowNumber(minMaxResult.rows?.[0], "min_val")),
    normZero(rowNumber(minMaxResult.rows?.[0], "max_val")),
    whereClauseSql,
    whereParams,
  );
}

async function handleHistogramTool(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    return await executeHistogramQuery(
      adapter,
      params,
      context.isCodeMode === true,
    );
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

/**
 * Histogram
 */
export function createHistogramTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_histogram",
    description: "Create a histogram with specified number of buckets.",
    group: "stats",
    inputSchema: HistogramSchema,
    outputSchema: StatsHistogramOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Histogram"),
    handler: (params: unknown, context: RequestContext) =>
      handleHistogramTool(adapter, params, context),
  };
}
