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

const VECTOR_SEARCH_CHUNK_SIZE = 1000;

type ScoredSearchRow = Record<string, unknown> & {
  _similarity: number;
  _distance?: number;
};

interface VectorSearchChunkAcc {
  topScored: ScoredSearchRow[];
  scoredRowIndices: WeakMap<Record<string, unknown>, number>;
  scoredRawMetrics: WeakMap<
    Record<string, unknown>,
    { similarity: number; distance: number }
  >;
  skipped: number;
}

function compareScoredRows(
  a: ScoredSearchRow,
  b: ScoredSearchRow,
  rawMetrics: WeakMap<
    Record<string, unknown>,
    { similarity: number; distance: number }
  >,
): number {
  const simA = rawMetrics.get(a)?.similarity ?? a._similarity;
  const simB = rawMetrics.get(b)?.similarity ?? b._similarity;
  if (simB !== simA) {
    return simB - simA;
  }
  const distA = rawMetrics.get(a)?.distance ?? a._distance ?? 0;
  const distB = rawMetrics.get(b)?.distance ?? b._distance ?? 0;
  if (distA !== distB) {
    return distA - distB;
  }
  return b._similarity - a._similarity;
}

interface VectorSearchScanPlan {
  table: string;
  baseSelectClause: string;
  whereClausePart: string;
  baseSql: string;
  queryParams: unknown[];
  vectorAlias: string;
  input: ReturnType<typeof VectorSearchValidationSchema.parse>;
}

async function executeChunkedVectorScan(
  adapter: SqliteAdapter,
  plan: VectorSearchScanPlan,
): Promise<VectorSearchChunkAcc> {
  const { table, baseSelectClause, whereClausePart, baseSql, queryParams, vectorAlias, input } = plan;
  const acc: VectorSearchChunkAcc = {
    topScored: [],
    scoredRowIndices: new WeakMap(),
    scoredRawMetrics: new WeakMap(),
    skipped: 0,
  };
  const scoreFn = buildVectorScoreFn(input.metric);
  const keysetBaseSql = `SELECT rowid AS __mcp_scan_rowid__, ${baseSelectClause} FROM ${table}${whereClausePart}`;
  const hasWhere = whereClausePart !== "";

  let useKeyset = true;
  let lastRowid: number | bigint | undefined;
  let scannedSoFar = 0;

  while (true) {
    let chunkSql: string;
    let chunkParams: unknown[];
    if (useKeyset) {
      if (lastRowid !== undefined) {
        const connector = hasWhere ? " AND" : " WHERE";
        chunkSql = `${keysetBaseSql}${connector} rowid > ? ORDER BY rowid ASC LIMIT ${String(VECTOR_SEARCH_CHUNK_SIZE)}`;
        chunkParams = [...queryParams, lastRowid];
      } else {
        chunkSql = `${keysetBaseSql} ORDER BY rowid ASC LIMIT ${String(VECTOR_SEARCH_CHUNK_SIZE)}`;
        chunkParams = queryParams;
      }
    } else {
      chunkSql = `${baseSql} LIMIT ${String(VECTOR_SEARCH_CHUNK_SIZE)} OFFSET ${String(scannedSoFar)}`;
      chunkParams = queryParams;
    }

    let rawRows: Record<string, unknown>[];
    try {
      const result = await adapter.executeReadQuery(chunkSql, chunkParams);
      rawRows = result.rows ?? [];
    } catch (err: unknown) {
      if (useKeyset && lastRowid === undefined) {
        const msg = err instanceof Error ? err.message.toLowerCase() : "";
        if (
          (msg.includes("no such column") || msg.includes("not found")) &&
          (msg.includes("rowid") || msg.includes("oid"))
        ) {
          useKeyset = false;
          continue;
        }
      }
      throw err;
    }

    if (rawRows.length === 0) {
      break;
    }

    const lastRow = rawRows[rawRows.length - 1];
    const nextRowid = lastRow?.["__mcp_scan_rowid__"];
    if (useKeyset) {
      for (const row of rawRows) {
        if ("__mcp_scan_rowid__" in row) {
          Reflect.deleteProperty(row, "__mcp_scan_rowid__");
        }
      }
    }

    const kthBest =
      acc.topScored.length >= input.limit
        ? acc.topScored[input.limit - 1]
        : undefined;
    const effectiveMinSim =
      kthBest !== undefined
        ? Math.max(input.minSimilarity ?? -Infinity, kthBest._similarity)
        : input.minSimilarity;

    const chunkResult = await scoreVectorSearchRows(
      rawRows,
      vectorAlias,
      input.queryVector,
      scoreFn,
      effectiveMinSim,
      input.maxDistance,
    );
    acc.skipped += chunkResult.skipped;
    for (const item of chunkResult.scored) {
      const localIdx = chunkResult.scoredRowIndices.get(item);
      if (localIdx !== undefined) {
        acc.scoredRowIndices.set(item, scannedSoFar + localIdx);
      }
      const rawMetrics = chunkResult.scoredRawMetrics.get(item);
      if (rawMetrics !== undefined) {
        acc.scoredRawMetrics.set(item, rawMetrics);
      }
      acc.topScored.push(item);
    }
    acc.topScored.sort((a, b) => compareScoredRows(a, b, acc.scoredRawMetrics));
    if (acc.topScored.length > input.limit) {
      const dropped = acc.topScored.splice(input.limit);
      for (const d of dropped) {
        acc.scoredRowIndices.delete(d);
        acc.scoredRawMetrics.delete(d);
      }
    }

    scannedSoFar += rawRows.length;
    if (rawRows.length < VECTOR_SEARCH_CHUNK_SIZE) {
      break;
    }
    if (useKeyset && (typeof nextRowid === "number" || typeof nextRowid === "bigint")) {
      lastRowid = nextRowid;
    } else {
      useKeyset = false;
    }
  }

  return acc;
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
  const baseSql = `SELECT ${baseSelectClause} FROM ${table}${whereClausePart}`;
  const acc = await executeChunkedVectorScan(adapter, {
    table,
    baseSelectClause,
    whereClausePart,
    baseSql,
    queryParams,
    vectorAlias,
    input,
  });
  const limited = acc.topScored;

  await recoverUnsafeIntTextColumns(
    adapter,
    table,
    whereClausePart,
    queryParams,
    limited,
    acc.scoredRowIndices,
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
    acc.skipped,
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
