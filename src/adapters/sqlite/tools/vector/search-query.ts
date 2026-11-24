/**
 * Vector Search Query Tool Implementation
 *
 * Similarity search (`sqlite_vector_search`) and vector column filtering helper.
 */

import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import { getVectorSelectExpression } from "./helpers.js";
import {
  resolveVectorConditions,
  resolveVectorDatabaseNotFound,
  verifyVectorColumnsExist,
} from "./storage.js";
import {
  recoverUnsafeIntTextColumns,
  projectSearchResultRow,
} from "./get-helpers.js";
import {
  buildVectorScoreFn,
  resolveSearchReturnColumns,
  scoreVectorSearchRows,
  resolveSearchTargetAndDims,
} from "./search-query-helpers.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  type ErrorResponse,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  extractDirectExplicitVectorSchema,
  extractExplicitVectorSchema,
  unwrapVectorTupleOrMapParams,
  VECTOR_SEARCH_ALIASES,
  VectorSearchSchema,
  VectorSearchValidationSchema,
  VectorSearchDirectValidationSchema,
  VectorSearchOutputSchema,
} from "../../schemas/vector.js";

/**
 * Return a copy of `row` without the internal vector alias column and the
 * user-facing vector column (matched case-insensitively, first match only).
 */
export function omitVectorColumns(
  row: Record<string, unknown>,
  vectorAlias: string,
  vectorColumn: string,
): Record<string, unknown> {
  const expectedVectorCol = unquoteIdentifier(vectorColumn).toLowerCase();
  const vectorKey = Object.keys(row).find(
    (k) => k !== vectorAlias && k.toLowerCase() === expectedVectorCol,
  );
  return Object.fromEntries(
    Object.entries(row).filter(([k]) => k !== vectorAlias && k !== vectorKey),
  );
}

async function buildVectorSearchWhereClause(
  adapter: SqliteAdapter,
  resolvedTable: { safeTable: string; schema?: string; table: string },
  tableExists: boolean,
  input: ReturnType<typeof VectorSearchValidationSchema.parse>,
  queryParams: unknown[],
): Promise<string> {
  if (!input.conditions && !input.whereClause) {
    return "";
  }
  const normalizedConditions = input.conditions
    ? await resolveVectorConditions(adapter, resolvedTable, input.conditions)
    : undefined;
  if (tableExists && normalizedConditions && normalizedConditions.length > 0) {
    const condColsToVerify = normalizedConditions
      .filter((cond) => !cond.isExpression)
      .map((cond) => ({
        rawCol: unquoteIdentifier(cond.column),
        allowRowid: true,
      }));
    if (condColsToVerify.length > 0) {
      await verifyVectorColumnsExist(adapter, resolvedTable, condColsToVerify);
    }
  }
  const { sql: whereSql, params: whereParams } = buildWhereClause(
    normalizedConditions,
    getWhereClause(input),
  );
  if (whereSql === "") {
    return "";
  }
  queryParams.push(...whereParams);
  return ` WHERE ${whereSql}`;
}

function formatVectorSearchResponse(
  metric: string,
  limited: (Record<string, unknown> & {
    _similarity: number;
    _distance?: number;
  })[],
  resolvedReturnCols: string[] | undefined,
  includeVector: boolean,
  explicitVectorInWildcard: boolean,
  vectorAlias: string,
  rawVectorCol: string,
  skipped: number,
): Record<string, unknown> {
  const results = limited.map((row) =>
    projectSearchResultRow(
      row,
      resolvedReturnCols,
      includeVector,
      explicitVectorInWildcard,
      vectorAlias,
      rawVectorCol,
    ),
  );

  const response: Record<string, unknown> = {
    success: true,
    metric,
    count: results.length,
    rows: results,
  };
  if (skipped > 0) {
    response["skipped"] = skipped;
    response["warning"] =
      `${skipped} vector(s) skipped due to dimension mismatch or parse errors`;
  }
  return response;
}

async function executeVectorSearchQuery(
  adapter: SqliteAdapter,
  input: ReturnType<typeof VectorSearchValidationSchema.parse>,
  isCodeMode: boolean,
): Promise<Record<string, unknown>> {
  const queryParams: unknown[] = [];
  const { resolvedTable, table, vectorColumn, rawVectorCol, tableExists } =
    await resolveSearchTargetAndDims(
      adapter,
      input.table,
      input.vectorColumn,
      input.queryVector,
      input.metric,
      isCodeMode,
    );

  const { selectCols, resolvedReturnCols, explicitVectorInWildcard } =
    await resolveSearchReturnColumns(
      adapter,
      resolvedTable,
      input.returnColumns,
      tableExists,
      rawVectorCol,
    );

  const vectorAlias = `__mcp_vec_${Math.random().toString(36).slice(2)}`;
  const baseSelectClause = `${selectCols}, ${getVectorSelectExpression(vectorColumn)} as ${vectorAlias}`;
  const whereClausePart = await buildVectorSearchWhereClause(
    adapter,
    resolvedTable,
    tableExists,
    input,
    queryParams,
  );
  const sql = `SELECT ${baseSelectClause} FROM ${table}${whereClausePart}`;

  const result = await adapter.executeReadQuery(sql, queryParams);
  const scoreFn = buildVectorScoreFn(input.metric);
  const { scored, scoredRowIndices, scoredRawMetrics, skipped } =
    await scoreVectorSearchRows(
      result.rows ?? [],
      vectorAlias,
      input.queryVector,
      scoreFn,
      input.minSimilarity,
      input.maxDistance,
    );

  scored.sort((a, b) => {
    const roundedDiff =
      b._similarity - a._similarity || (a._distance ?? 0) - (b._distance ?? 0);
    if (roundedDiff !== 0) return roundedDiff;
    const rawA = scoredRawMetrics.get(a);
    const rawB = scoredRawMetrics.get(b);
    return rawA && rawB
      ? rawB.similarity - rawA.similarity || rawA.distance - rawB.distance
      : 0;
  });
  const limited = scored.slice(0, input.limit);

  await recoverUnsafeIntTextColumns(
    adapter,
    table,
    whereClausePart,
    queryParams,
    limited,
    scoredRowIndices,
    vectorAlias,
    rawVectorCol.toLowerCase(),
    baseSelectClause,
  );

  return formatVectorSearchResponse(
    input.metric,
    limited,
    resolvedReturnCols,
    input.includeVector,
    explicitVectorInWildcard,
    vectorAlias,
    rawVectorCol,
    skipped,
  );
}

async function handleVectorSearch(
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
          (p) => unwrapVectorTupleOrMapParams(p, "search", "table"),
          VECTOR_SEARCH_ALIASES,
          true,
        )
      : extractDirectExplicitVectorSchema(params);
    const input = (
      isCodeMode ? VectorSearchValidationSchema : VectorSearchDirectValidationSchema
    ).parse(params);
    if (input.queryVector.length === 0) {
      throw new ValidationError(
        "queryVector is required and must be a non-empty array of numbers",
      );
    }
    return await executeVectorSearchQuery(adapter, input, isCodeMode);
  } catch (error: unknown) {
    return await resolveVectorDatabaseNotFound(
      adapter,
      explicitSchema,
      error,
    );
  }
}

/**
 * Vector similarity search
 */
export function createVectorSearchTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_vector_search",
    description:
      "Find similar vectors using cosine, euclidean, or dot product similarity.",
    group: "vector",
    inputSchema: VectorSearchSchema,
    outputSchema: VectorSearchOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Vector Search"),
    handler: (params: unknown, context: RequestContext) =>
      handleVectorSearch(adapter, params, context),
  };
}
