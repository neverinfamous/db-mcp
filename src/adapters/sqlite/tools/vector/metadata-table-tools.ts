/**
 * Vector Count and Stats Tool Implementations
 *
 * Table-scanning vector metadata tools (`sqlite_vector_count` and `sqlite_vector_stats`).
 */

import { getVectorSelectExpression } from "./helpers.js";
import { resolveVectorDatabaseNotFound } from "./storage.js";
import { resolveVectorMetadataTarget } from "./metadata-target.js";
import {
  buildCountDimensionFilter,
  buildStatsVectorCondition,
  computeVectorSampleStats,
  countExcludedBlobVectors,
  resolveStatsExpectedDimensions,
  resolveVectorUserWhereFilter,
  verifyUsedVectorColumns,
} from "./metadata-table-helpers.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import type { ErrorResponse } from "../../../../utils/errors/index.js";
import {
  VECTOR_COUNT_ALIASES,
  VECTOR_STATS_ALIASES,
  VectorCountSchema,
  VectorCountValidationSchema,
  VectorCountDirectValidationSchema,
  VectorCountOutputSchema,
  VectorStatsSchema,
  VectorStatsValidationSchema,
  VectorStatsDirectValidationSchema,
  VectorStatsOutputSchema,
  extractDirectExplicitVectorSchema,
  extractExplicitVectorSchema,
  unwrapVectorTupleOrMapParams,
} from "../../schemas/vector.js";

async function executeVectorCountQuery(
  adapter: SqliteAdapter,
  input: ReturnType<typeof VectorCountValidationSchema.parse>,
  isCodeMode: boolean,
): Promise<Record<string, unknown>> {
  const queryParams: unknown[] = [];
  const { resolvedTable, vectorColumn, rawVectorCol, pragmaRows } =
    await resolveVectorMetadataTarget(
      adapter,
      input.table,
      input.vectorColumn,
      undefined,
      isCodeMode,
    );
  const table = resolvedTable.safeTable;
  const { vc, blobCond, conditionPart } = await buildCountDimensionFilter(
    adapter,
    resolvedTable,
    rawVectorCol,
    vectorColumn,
    input.dimensions,
  );
  const { userWhereSql, wherePart, whereParams, normalizedConditions } =
    await resolveVectorUserWhereFilter(
      adapter,
      resolvedTable,
      input.conditions,
      input,
      input.conditions !== undefined ||
        (input.whereClause !== undefined && input.whereClause !== ""),
    );
  const whereParts: string[] = [];
  if (conditionPart !== undefined) {
    whereParts.push(conditionPart);
  }
  if (wherePart !== undefined) {
    whereParts.push(wherePart);
    queryParams.push(...whereParams);
  }

  const selectClause =
    blobCond !== undefined
      ? `SELECT COUNT(*) as count, COALESCE(SUM(CASE WHEN ${blobCond} THEN 1 ELSE 0 END), 0) as _blob_count FROM ${table}`
      : `SELECT COUNT(*) as count FROM ${table}`;
  const sql =
    whereParts.length > 0
      ? `${selectClause} WHERE ${whereParts.join(" AND ")}`
      : selectClause;

  const result = await adapter.executeReadQuery(sql, queryParams);
  let count = Number(result.rows?.[0]?.["count"] ?? 0);
  const blobCount = Number(result.rows?.[0]?.["_blob_count"] ?? 0);

  await verifyUsedVectorColumns(
    adapter,
    resolvedTable,
    rawVectorCol,
    normalizedConditions,
    pragmaRows,
  );

  if (vc !== undefined && blobCond !== undefined && blobCount > 0) {
    const excluded = await countExcludedBlobVectors(
      adapter,
      table,
      vc,
      blobCond,
      userWhereSql,
      queryParams,
      input.dimensions,
    );
    count -= excluded;
  }

  return { success: true, count };
}

async function handleVectorCount(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  let explicitSchema: string | undefined;
  try {
    const isCodeMode = context.isCodeMode === true;
    explicitSchema = isCodeMode
      ? extractExplicitVectorSchema(
          params,
          (p) => unwrapVectorTupleOrMapParams(p, "count", "table"),
          VECTOR_COUNT_ALIASES,
          true,
        )
      : extractDirectExplicitVectorSchema(params);
    const input = (
      isCodeMode
        ? VectorCountValidationSchema
        : VectorCountDirectValidationSchema
    ).parse(params);
    return await executeVectorCountQuery(adapter, input, isCodeMode);
  } catch (error: unknown) {
    return await resolveVectorDatabaseNotFound(adapter, explicitSchema, error);
  }
}

/**
 * Count vectors
 */
export function createVectorCountTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_vector_count",
    description: "Count vectors in a table.",
    group: "vector",
    inputSchema: VectorCountSchema,
    outputSchema: VectorCountOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Count Vectors"),
    handler: async (
      params: unknown,
      context: RequestContext,
    ): Promise<Record<string, unknown> | ErrorResponse> =>
      handleVectorCount(adapter, params, context),
  };
}

function formatVectorStatsResponse(
  stats: Awaited<ReturnType<typeof computeVectorSampleStats>>,
  expectedDims: number | undefined,
): Record<string, unknown> {
  if (stats.validCount === 0) {
    return {
      success: true,
      sampleSize: 0,
      ...(expectedDims !== undefined ? { dimensions: expectedDims } : {}),
      message: "No valid vectors found with finite magnitudes",
    };
  }

  const resolvedDimensions =
    expectedDims ??
    (stats.uniformDims && stats.inferredDims !== null
      ? stats.inferredDims
      : undefined);
  return {
    success: true,
    sampleSize: stats.validCount,
    ...(resolvedDimensions !== undefined
      ? { dimensions: resolvedDimensions }
      : {}),
    magnitudeStats: {
      min: stats.minMag,
      max: stats.maxMag,
      avg: Math.min(stats.maxMag, Math.max(stats.minMag, stats.avgMag)),
    },
  };
}

async function executeVectorStatsQuery(
  adapter: SqliteAdapter,
  input: ReturnType<typeof VectorStatsValidationSchema.parse>,
  isCodeMode: boolean,
): Promise<Record<string, unknown>> {
  const {
    resolvedTable,
    vectorColumn: resolvedVecCol,
    rawVectorCol: resolvedRawCol,
    pragmaRows,
  } = await resolveVectorMetadataTarget(
    adapter,
    input.table,
    input.vectorColumn,
    "vector",
    isCodeMode,
  );
  const table = resolvedTable.safeTable;
  const vectorColumn =
    resolvedVecCol ?? quoteSingleIdentifier(input.vectorColumn);
  const rawVectorCol = resolvedRawCol ?? unquoteIdentifier(vectorColumn);

  const expectedDims = await resolveStatsExpectedDimensions(
    adapter,
    resolvedTable.table,
    table,
    rawVectorCol,
  );
  const whereParts = [buildStatsVectorCondition(vectorColumn, expectedDims)];
  const { wherePart, whereParams, normalizedConditions } =
    await resolveVectorUserWhereFilter(
      adapter,
      resolvedTable,
      input.conditions,
      input,
      input.conditions !== undefined ||
        (input.whereClause !== undefined && input.whereClause !== ""),
    );
  const queryParams: unknown[] = [];
  if (wherePart !== undefined) {
    whereParts.push(wherePart);
    queryParams.push(...whereParams);
  }

  const fetchLimit = Math.min(Math.max(input.sampleSize * 2, 50), 100000);
  const sql = `SELECT ${getVectorSelectExpression(vectorColumn)} as _vec FROM ${table} WHERE ${whereParts.join(" AND ")} LIMIT ${fetchLimit}`;
  const result = await adapter.executeReadQuery(sql, queryParams);

  await verifyUsedVectorColumns(
    adapter,
    resolvedTable,
    rawVectorCol,
    normalizedConditions,
    pragmaRows,
  );

  const stats = await computeVectorSampleStats(
    result.rows ?? [],
    input.sampleSize,
    expectedDims,
  );
  return formatVectorStatsResponse(stats, expectedDims);
}

async function handleVectorStats(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  let explicitSchema: string | undefined;
  try {
    const isCodeMode = context.isCodeMode === true;
    explicitSchema = isCodeMode
      ? extractExplicitVectorSchema(
          params,
          (p) => unwrapVectorTupleOrMapParams(p, "stats", "table"),
          VECTOR_STATS_ALIASES,
          true,
        )
      : extractDirectExplicitVectorSchema(params);
    const input = (
      isCodeMode
        ? VectorStatsValidationSchema
        : VectorStatsDirectValidationSchema
    ).parse(params);
    return await executeVectorStatsQuery(adapter, input, isCodeMode);
  } catch (error: unknown) {
    return await resolveVectorDatabaseNotFound(adapter, explicitSchema, error);
  }
}

/**
 * Vector statistics
 */
export function createVectorStatsTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_vector_stats",
    description: "Get statistics about vectors in a table.",
    group: "vector",
    inputSchema: VectorStatsSchema,
    outputSchema: VectorStatsOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Vector Stats"),
    handler: async (
      params: unknown,
      context: RequestContext,
    ): Promise<Record<string, unknown> | ErrorResponse> =>
      handleVectorStats(adapter, params, context),
  };
}
