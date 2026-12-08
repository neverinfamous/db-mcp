/**
 * Hybrid Search Execution Helpers
 *
 * Extracted helpers for vector validation, FTS5 search resolution,
 * WHERE filtering, vector scoring, and Reciprocal Rank Fusion (RRF).
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { RequestContext } from "../../../../types/index.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import {
  type ErrorResponse,
  formatHandlerError,
  getErrorCode,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  cosineSimilarity,
  dotProduct,
  euclideanDistance,
  parseVector,
} from "../vector/helpers.js";
import { validateDimensions } from "../vector/storage.js";
import { isJsonbSupported } from "../../json-utils.js";
import {
  createFts5UnavailableError,
  handleFtsQueryError,
  isFts5UnavailableError,
  verifyFts5Table,
} from "./fts-utils.js";
import {
  buildRegexSelectSql,
  extractRowId,
  formatRegexTable,
  sanitizeFtsQuery,
  truncateSurrogateSafe,
  validateTableExists,
} from "./helpers.js";
import {
  type ResolvedHybridSearchContext,
  resolveHybridFtsTable,
  resolveHybridSearchContext,
} from "./hybrid-search-resolution.js";
import { mergeHybridRrfResults } from "./hybrid-search-rrf.js";

export interface FtsRankRow {
  id: number | string;
  rank: number;
}

export interface VectorScoreRow {
  id: number | string;
  rank: number;
  score: number;
}

interface HybridFtsSource {
  resolvedFts: { schema: string; table: string };
  ftsTableSql: string;
  ftsCreateSql: string;
  effectiveRawFtsTable: string | undefined;
}

async function validateHybridQueryVector(
  adapter: SqliteAdapter,
  ctx: ResolvedHybridSearchContext,
): Promise<void> {
  if (!ctx.hasVector || !ctx.input.queryVector) {
    return;
  }
  if (
    ctx.input.metric === "cosine" &&
    ctx.input.queryVector.every((v) => v === 0)
  ) {
    throw new ValidationError(
      "queryVector cannot be a zero vector when using cosine similarity",
    );
  }
  if (ctx.bareVecCol === undefined) {
    return;
  }
  let expectedDims: number | undefined;
  try {
    const dims = await validateDimensions(
      adapter,
      ctx.input.table,
      ctx.table,
      ctx.bareVecCol,
    );
    expectedDims = dims.expectedDims;
  } catch {
    // Table lacks dimensions column — skip validation
  }
  if (
    expectedDims !== undefined &&
    ctx.input.queryVector.length !== expectedDims
  ) {
    throw new ValidationError(
      `Dimension mismatch: queryVector has ${ctx.input.queryVector.length} dimensions but table expects ${expectedDims}`,
      "DIMENSION_MISMATCH",
    );
  }
}

async function resolveHybridFtsSource(
  adapter: SqliteAdapter,
  ctx: ResolvedHybridSearchContext,
): Promise<HybridFtsSource | undefined> {
  if (ctx.rawFtsTable !== undefined) {
    const { ftsTableCheck, resolvedFtsRef } = await resolveHybridFtsTable(
      adapter,
      ctx.rawFtsTable,
      ctx.tableCheck,
      ctx.input.table,
      ctx.input.schema,
    );
    const ftsCreateSql = await verifyFts5Table(
      adapter,
      resolvedFtsRef,
      ftsTableCheck,
    );
    return {
      resolvedFts: ftsTableCheck,
      ftsTableSql: formatRegexTable(resolvedFtsRef, ftsTableCheck),
      ftsCreateSql,
      effectiveRawFtsTable: resolvedFtsRef,
    };
  }
  if (!ctx.hasQuery) {
    return undefined;
  }
  try {
    const ftsCreateSql = await verifyFts5Table(
      adapter,
      ctx.input.table,
      ctx.tableCheck,
    );
    return {
      resolvedFts: ctx.tableCheck,
      ftsTableSql: ctx.table,
      ftsCreateSql,
      effectiveRawFtsTable: undefined,
    };
  } catch {
    const companionName = `${ctx.tableCheck.table}_fts`;
    const companionRef =
      ctx.tableCheck.schema !== ""
        ? `${quoteSingleIdentifier(ctx.tableCheck.schema)}.${quoteSingleIdentifier(companionName)}`
        : quoteSingleIdentifier(companionName);
    try {
      const companionCheck = await validateTableExists(adapter, companionRef);
      const ftsCreateSql = await verifyFts5Table(
        adapter,
        companionRef,
        companionCheck,
      );
      return {
        resolvedFts: companionCheck,
        ftsTableSql: formatRegexTable(companionRef, companionCheck),
        ftsCreateSql,
        effectiveRawFtsTable: undefined,
      };
    } catch {
      if (!ctx.hasVector || ctx.vectorWeight === 0) {
        throw new ValidationError(
          `Table '${ctx.input.table}' is not an FTS5 virtual table and no companion '${companionName}' table was found. Provide 'ftsTable' or 'queryVector'.`,
        );
      }
      return undefined;
    }
  }
}

async function runHybridFtsMatchQuery(
  adapter: SqliteAdapter,
  rawQuery: string,
  resolvedFts: { schema: string; table: string },
  ftsTableSql: string,
): Promise<FtsRankRow[]> {
  const ftsBaseName = quoteSingleIdentifier(resolvedFts.table);
  const pragmaSchema =
    resolvedFts.schema !== ""
      ? `${quoteSingleIdentifier(resolvedFts.schema)}.`
      : "";
  const colResultValidCols = await adapter.executeReadQuery(
    `PRAGMA ${pragmaSchema}table_info(${ftsBaseName})`,
    [],
  );
  const validColumnsSearch = (colResultValidCols.rows ?? []).map((r) =>
    String(r["name"]),
  );

  const sanitizedQuery = sanitizeFtsQuery(rawQuery, validColumnsSearch);
  if (!sanitizedQuery) {
    return [];
  }
  const queryEscaped = sanitizedQuery.replace(/'/g, "''");
  const ftsRowidExpr =
    "CASE WHEN typeof(rowid) = 'integer' AND (rowid > 9007199254740991 OR rowid < -9007199254740991) THEN CAST(rowid AS TEXT) ELSE rowid END";
  const ftsSql = `SELECT ${ftsRowidExpr} as id, rank as score FROM ${ftsTableSql} WHERE ${ftsBaseName} MATCH '${queryEscaped}' ORDER BY rank LIMIT 1000`;
  const result = await adapter.executeReadQuery(ftsSql, []);
  const rows = result.rows ?? [];
  const textResults: FtsRankRow[] = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r) {
      const rawId = r["id"] ?? r["rowid"];
      textResults.push({
        id: extractRowId({ __mcp_rowid__: rawId }, i + 1),
        rank: i + 1,
      });
    }
  }
  return textResults;
}

async function executeHybridFtsSearch(
  adapter: SqliteAdapter,
  ctx: ResolvedHybridSearchContext,
): Promise<FtsRankRow[]> {
  if (!ctx.hasQuery && ctx.rawFtsTable === undefined) {
    return [];
  }
  const source = await resolveHybridFtsSource(adapter, ctx);
  if (!ctx.hasQuery || source === undefined) {
    return [];
  }
  try {
    return await runHybridFtsMatchQuery(
      adapter,
      ctx.rawQuery,
      source.resolvedFts,
      source.ftsTableSql,
    );
  } catch (err: unknown) {
    if (isFts5UnavailableError(err)) {
      throw createFts5UnavailableError();
    }
    const handledErr = await handleFtsQueryError(
      err,
      adapter,
      source.resolvedFts.table,
      source.ftsCreateSql,
    );
    const errCode = getErrorCode(handledErr);
    if (
      source.effectiveRawFtsTable !== undefined ||
      !ctx.hasVector ||
      ctx.vectorWeight === 0 ||
      errCode === "FTS_SYNTAX_ERROR" ||
      errCode === "FTS_UNSUPPORTED_QUERY" ||
      errCode === "FTS_INVALID_FILTER"
    ) {
      throw handledErr;
    }
    return [];
  }
}

async function filterHybridFtsResultsByWhere(
  adapter: SqliteAdapter,
  ctx: ResolvedHybridSearchContext,
  textResults: FtsRankRow[],
): Promise<FtsRankRow[]> {
  if (ctx.whereSql === "" || (textResults.length === 0 && ctx.hasVector)) {
    return textResults;
  }
  const filterSelect = await buildRegexSelectSql(
    adapter,
    ctx.table,
    ctx.tableCheck,
    "1 AS __ok__",
  );
  if (textResults.length === 0) {
    await adapter.executeReadQuery(
      `${filterSelect} WHERE ${ctx.whereSql} LIMIT 1`,
      ctx.whereParams,
    );
    return textResults;
  }
  const BATCH_SIZE = 500;
  const batches: FtsRankRow[][] = [];
  for (let start = 0; start < textResults.length; start += BATCH_SIZE) {
    batches.push(textResults.slice(start, start + BATCH_SIZE));
  }
  const batchResults = await Promise.all(
    batches.map((batch) => {
      const placeholders = batch.map(() => "?").join(", ");
      const batchIds = batch.map((tr) => tr.id);
      return adapter.executeReadQuery(
        `${filterSelect} WHERE rowid IN (${placeholders}) AND (${ctx.whereSql})`,
        [...batchIds, ...ctx.whereParams],
      );
    }),
  );
  const allowedIds = new Set<number | string>();
  for (const filterRes of batchResults) {
    const filterRows = filterRes.rows ?? [];
    for (let i = 0; i < filterRows.length; i++) {
      const r = filterRows[i];
      if (r) {
        allowedIds.add(extractRowId(r, i + 1));
      }
    }
  }
  const filtered: FtsRankRow[] = [];
  for (const tr of textResults) {
    if (allowedIds.has(tr.id)) {
      filtered.push({ id: tr.id, rank: filtered.length + 1 });
    }
  }
  return filtered;
}

function computeVectorMetricScore(
  metric: string,
  queryVector: number[],
  storedVector: number[],
): number {
  switch (metric) {
    case "euclidean":
      return 1 / (1 + euclideanDistance(queryVector, storedVector));
    case "dot":
      return dotProduct(queryVector, storedVector);
    case "cosine":
    default:
      return cosineSimilarity(queryVector, storedVector);
  }
}

async function executeHybridVectorSearch(
  adapter: SqliteAdapter,
  ctx: ResolvedHybridSearchContext,
): Promise<{ vectorResults: VectorScoreRow[]; skipped: number }> {
  if (
    !ctx.hasVector ||
    !ctx.input.queryVector ||
    ctx.vectorColumn === undefined
  ) {
    return { vectorResults: [], skipped: 0 };
  }
  const queryVector = ctx.input.queryVector;
  const vectorColumn = ctx.vectorColumn;
  const vecExpr = isJsonbSupported()
    ? `CASE WHEN typeof(${vectorColumn}) = 'blob' AND COALESCE(json_valid(${vectorColumn}, 8), 0) = 1 THEN json(${vectorColumn}) ELSE ${vectorColumn} END`
    : vectorColumn;
  const baseVecSelect = await buildRegexSelectSql(
    adapter,
    ctx.table,
    ctx.tableCheck,
    `${vecExpr} AS vec`,
  );
  const whereFilter = ctx.whereSql !== "" ? ` AND (${ctx.whereSql})` : "";
  const vecSql = `${baseVecSelect} WHERE ${vectorColumn} IS NOT NULL${whereFilter} LIMIT 10000`;
  const vecResult = await adapter.executeReadQuery(vecSql, ctx.whereParams);

  const vecScored: { id: number | string; score: number }[] = [];
  let skipped = 0;
  const vecRows = vecResult.rows ?? [];
  for (let i = 0; i < vecRows.length; i++) {
    const row = vecRows[i];
    if (!row) continue;
    try {
      const storedVector = parseVector(row["vec"]);
      const score = computeVectorMetricScore(
        ctx.input.metric,
        queryVector,
        storedVector,
      );
      if (!Number.isFinite(score)) {
        throw new Error("Non-finite similarity score");
      }
      vecScored.push({ id: extractRowId(row, i + 1), score });
    } catch {
      skipped++;
    }
  }

  vecScored.sort((a, b) => b.score - a.score);
  return {
    vectorResults: vecScored.map((r, i) => ({
      id: r.id,
      rank: i + 1,
      score: r.score,
    })),
    skipped,
  };
}

export async function handleHybridSearch(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    const ctx = await resolveHybridSearchContext(
      adapter,
      params,
      context.isCodeMode === true,
    );
    await validateHybridQueryVector(adapter, ctx);
    const rawTextResults = await executeHybridFtsSearch(adapter, ctx);
    const textResults = await filterHybridFtsResultsByWhere(
      adapter,
      ctx,
      rawTextResults,
    );
    const { vectorResults, skipped } = await executeHybridVectorSearch(
      adapter,
      ctx,
    );
    const { matchCount, results } = mergeHybridRrfResults(
      textResults,
      vectorResults,
      ctx,
    );

    const response: Record<string, unknown> = {
      success: true,
      query:
        ctx.rawQuery.length > 100
          ? truncateSurrogateSafe(ctx.rawQuery, 100, "...")
          : ctx.rawQuery,
      matchCount,
      results,
    };

    if (skipped > 0) {
      response["skipped"] = skipped;
      response["warning"] =
        `${skipped} vector(s) skipped due to dimension mismatch or parse errors`;
    }

    return response;
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}
