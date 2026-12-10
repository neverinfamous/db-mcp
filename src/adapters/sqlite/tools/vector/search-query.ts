/**
 * Vector Search Query Tool Implementation
 *
 * Similarity search (`sqlite_vector_search`) and vector column filtering helper.
 */

import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import { runAsyncChunkLoop, setSafeOwnProp } from "../../../sqlite-helpers.js";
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
  buildVectorScoreFn, resolveSearchReturnColumns, scoreVectorSearchRows,
  resolveSearchTargetAndDims, resolveUnshadowedVectorRowid, type ScoredSearchEntry,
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
  const out: Record<string, unknown> = {};
  let omittedExpectedVectorCol = false;
  for (const k in row) {
    if (!Object.hasOwn(row, k) || k === vectorAlias) continue;
    if (!omittedExpectedVectorCol && k.toLowerCase() === expectedVectorCol) {
      omittedExpectedVectorCol = true;
      continue;
    }
    setSafeOwnProp(out, k, row[k]);
  }
  return out;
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

interface VectorSearchChunkAcc {
  topScored: ScoredSearchEntry[];
  skipped: number;
}

function compareScoredEntries(a: ScoredSearchEntry, b: ScoredSearchEntry): number {
  if (b.rawSimilarity !== a.rawSimilarity) {
    return b.rawSimilarity - a.rawSimilarity;
  }
  if (a.rawDistance !== b.rawDistance) {
    return a.rawDistance - b.rawDistance;
  }
  return b.similarity - a.similarity;
}

interface VectorSearchScanPlan {
  table: string;
  baseSelectClause: string;
  scanSelectClause: string;
  whereClausePart: string;
  baseSql: string;
  queryParams: unknown[];
  vectorAlias: string;
  input: ReturnType<typeof VectorSearchValidationSchema.parse>;
  ridCol: string | undefined;
}

interface VectorScanCursor {
  useKeyset: boolean;
  lastRowid: number | bigint | string | undefined;
  scannedSoFar: number;
}

function buildVectorChunkSql(
  plan: VectorSearchScanPlan,
  keysetBaseSql: string,
  cursor: VectorScanCursor,
): { chunkSql: string; chunkParams: unknown[] } {
  const { whereClausePart, baseSql, queryParams, ridCol } = plan;
  if (!cursor.useKeyset || ridCol === undefined) {
    return {
      chunkSql: `${baseSql} LIMIT ${String(VECTOR_SEARCH_CHUNK_SIZE)} OFFSET ${String(cursor.scannedSoFar)}`,
      chunkParams: queryParams,
    };
  }
  if (cursor.lastRowid !== undefined) {
    const connector = whereClausePart !== "" ? " AND" : " WHERE";
    const isStrOrBig =
      typeof cursor.lastRowid === "bigint" || typeof cursor.lastRowid === "string";
    const cmp = isStrOrBig ? `${ridCol} > CAST(? AS INTEGER)` : `${ridCol} > ?`;
    return {
      chunkSql: `${keysetBaseSql}${connector} ${cmp} ORDER BY ${ridCol} ASC LIMIT ${String(VECTOR_SEARCH_CHUNK_SIZE)}`,
      chunkParams: [...queryParams, isStrOrBig ? String(cursor.lastRowid) : cursor.lastRowid],
    };
  }
  return {
    chunkSql: `${keysetBaseSql} ORDER BY ${ridCol} ASC LIMIT ${String(VECTOR_SEARCH_CHUNK_SIZE)}`,
    chunkParams: queryParams,
  };
}

async function fetchVectorChunkRows(
  adapter: SqliteAdapter,
  plan: VectorSearchScanPlan,
  keysetBaseSql: string,
  cursor: VectorScanCursor,
): Promise<Record<string, unknown>[]> {
  const { chunkSql, chunkParams } = buildVectorChunkSql(
    plan,
    keysetBaseSql,
    cursor,
  );
  try {
    const result = await adapter.executeReadQuery(chunkSql, chunkParams);
    return result.rows ?? [];
  } catch (err: unknown) {
    if (cursor.useKeyset && cursor.lastRowid === undefined) {
      const msg = err instanceof Error ? err.message.toLowerCase() : "";
      if (
        (msg.includes("no such column") || msg.includes("not found")) &&
        (msg.includes("rowid") || msg.includes("oid"))
      ) {
        cursor.useKeyset = false;
        return fetchVectorChunkRows(adapter, plan, keysetBaseSql, cursor);
      }
    }
    throw err;
  }
}

async function hydrateVectorTopRows(
  adapter: SqliteAdapter,
  plan: VectorSearchScanPlan,
  topScored: ScoredSearchEntry[],
): Promise<void> {
  const { table, baseSelectClause, ridCol } = plan;
  if (ridCol === undefined || topScored.length === 0) return;

  const targets: { entry: ScoredSearchEntry; rid: number | bigint | string }[] = [];
  for (const entry of topScored) {
    if (!Object.hasOwn(entry.row, "__mcp_scan_rowid__")) continue;
    const rid = entry.row["__mcp_scan_rowid__"] ?? entry.rowid;
    if (
      typeof rid === "number" ||
      typeof rid === "bigint" ||
      (typeof rid === "string" && /^-?\d+$/.test(rid))
    ) {
      targets.push({ entry, rid });
    }
  }
  if (targets.length === 0) return;

  const batches: (number | bigint | string)[][] = [];
  for (let start = 0; start < targets.length; start += 500) {
    batches.push(targets.slice(start, start + 500).map((t) => t.rid));
  }
  const batchResponses = await Promise.all(
    batches.map((batch) => {
      const placeholders = batch
        .map((r) =>
          typeof r === "bigint" || typeof r === "string" ? "CAST(? AS INTEGER)" : "?",
        )
        .join(", ");
      const params = batch.map((r) =>
        typeof r === "bigint" || typeof r === "string" ? String(r) : r,
      );
      const sql = `SELECT CASE WHEN typeof(${ridCol}) != 'integer' THEN NULL WHEN ${ridCol} > 9007199254740991 OR ${ridCol} < -9007199254740991 THEN CAST(${ridCol} AS TEXT) ELSE ${ridCol} END AS __mcp_scan_rowid__, ${baseSelectClause} FROM ${table} WHERE ${ridCol} IN (${placeholders})`;
      return adapter.executeReadQuery(sql, params);
    }),
  );
  const byRowid = new Map<string, Record<string, unknown>>();
  for (const res of batchResponses) {
    for (const row of res.rows ?? []) {
      const k = row["__mcp_scan_rowid__"];
      if (typeof k === "number" || typeof k === "bigint" || typeof k === "string") {
        byRowid.set(String(k), row);
      }
    }
  }

  for (const { entry, rid } of targets) {
    const hydrated = byRowid.get(String(rid));
    if (hydrated !== undefined) {
      entry.row = hydrated;
    }
  }
}

async function executeChunkedVectorScan(
  adapter: SqliteAdapter,
  plan: VectorSearchScanPlan,
): Promise<VectorSearchChunkAcc> {
  const { table, scanSelectClause, whereClausePart, input, ridCol } = plan;
  const acc: VectorSearchChunkAcc = { topScored: [], skipped: 0 };
  const scoreFn = buildVectorScoreFn(input.metric);
  const keysetBaseSql =
    ridCol !== undefined
      ? `SELECT CASE WHEN typeof(${ridCol}) != 'integer' THEN NULL WHEN ${ridCol} > 9007199254740991 OR ${ridCol} < -9007199254740991 THEN CAST(${ridCol} AS TEXT) ELSE ${ridCol} END AS __mcp_scan_rowid__, ${scanSelectClause} FROM ${table}${whereClausePart}`
      : "";
  const cursor: VectorScanCursor = {
    useKeyset: ridCol !== undefined,
    lastRowid: undefined,
    scannedSoFar: 0,
  };
  let usedKeyset = false;

  await runAsyncChunkLoop(async (): Promise<boolean> => {
    if (cursor.useKeyset) usedKeyset = true;
    const rawRows = await fetchVectorChunkRows(adapter, plan, keysetBaseSql, cursor);
    if (rawRows.length === 0) return false;

    const lastRow = rawRows[rawRows.length - 1];
    const nextRowid = lastRow?.["__mcp_scan_rowid__"];
    const kthBest =
      acc.topScored.length >= input.limit
        ? acc.topScored[input.limit - 1]
        : undefined;
    const effectiveMinSim =
      kthBest !== undefined
        ? Math.max(input.minSimilarity ?? -Infinity, kthBest.similarity)
        : input.minSimilarity;

    const chunkResult = await scoreVectorSearchRows(
      rawRows,
      plan.vectorAlias,
      input.queryVector,
      scoreFn,
      effectiveMinSim,
      input.maxDistance,
    );
    acc.skipped += chunkResult.skipped;
    for (const item of chunkResult.scored) {
      item.index = cursor.scannedSoFar + item.index;
      acc.topScored.push(item);
    }
    acc.topScored.sort(compareScoredEntries);
    if (acc.topScored.length > input.limit) {
      acc.topScored.length = input.limit;
    }

    cursor.scannedSoFar += rawRows.length;
    if (rawRows.length < VECTOR_SEARCH_CHUNK_SIZE) return false;
    if (
      cursor.useKeyset &&
      (typeof nextRowid === "number" ||
        typeof nextRowid === "bigint" ||
        (typeof nextRowid === "string" && /^-?\d+$/.test(nextRowid)))
    ) {
      cursor.lastRowid = nextRowid;
    } else {
      cursor.useKeyset = false;
    }
    return true;
  });

  if (usedKeyset) {
    await hydrateVectorTopRows(adapter, plan, acc.topScored);
  }
  return acc;
}

function buildScoredLimitedRows(topScored: ScoredSearchEntry[]): {
  limited: (Record<string, unknown> & { _similarity: number; _distance?: number })[];
  scoredRowIndices: WeakMap<Record<string, unknown>, number>;
  scoredRowIds: WeakMap<Record<string, unknown>, number | bigint | string>;
} {
  const scoredRowIndices = new WeakMap<Record<string, unknown>, number>();
  const scoredRowIds = new WeakMap<Record<string, unknown>, number | bigint | string>();
  const limited = topScored.map((entry) => {
    const scoredRow: Record<string, unknown> & {
      _similarity: number;
      _distance?: number;
    } = {
      _similarity: entry.similarity,
      _distance: entry.distance,
    };
    for (const k in entry.row) {
      if (Object.hasOwn(entry.row, k) && k !== "__mcp_scan_rowid__") {
        setSafeOwnProp(scoredRow, k, entry.row[k]);
      }
    }
    scoredRowIndices.set(scoredRow, entry.index);
    if (entry.rowid !== undefined) {
      scoredRowIds.set(scoredRow, entry.rowid);
    }
    return scoredRow;
  });
  return { limited, scoredRowIndices, scoredRowIds };
}

async function executeVectorSearchQuery(
  adapter: SqliteAdapter,
  input: ReturnType<typeof VectorSearchValidationSchema.parse>,
  isCodeMode: boolean,
): Promise<Record<string, unknown>> {
  const queryParams: unknown[] = [];
  const { resolvedTable, table, vectorColumn, rawVectorCol, tableExists } =
    await resolveSearchTargetAndDims(
      adapter, input.table, input.vectorColumn, input.queryVector, input.metric, isCodeMode,
    );
  const { selectCols, resolvedReturnCols, explicitVectorInWildcard } =
    await resolveSearchReturnColumns(adapter, resolvedTable, input.returnColumns, tableExists, rawVectorCol);
  const ridCol = await resolveUnshadowedVectorRowid(adapter, resolvedTable);

  const vectorAlias = `__mcp_vec_${Math.random().toString(36).slice(2)}`;
  const vecExpr = `${getVectorSelectExpression(vectorColumn)} as ${vectorAlias}`;
  const baseSelectClause = `${selectCols}, ${vecExpr}`;
  const scanSelectClause = vecExpr;
  const whereClausePart = await buildVectorSearchWhereClause(
    adapter, resolvedTable, tableExists, input, queryParams,
  );
  const baseSql = `SELECT ${baseSelectClause} FROM ${table}${whereClausePart}`;
  const acc = await executeChunkedVectorScan(adapter, {
    table, baseSelectClause, scanSelectClause, whereClausePart, baseSql, queryParams, vectorAlias, input, ridCol,
  });
  const { limited, scoredRowIndices, scoredRowIds } = buildScoredLimitedRows(acc.topScored);

  await recoverUnsafeIntTextColumns(
    adapter, table, whereClausePart, queryParams, limited, scoredRowIndices,
    vectorAlias, rawVectorCol.toLowerCase(), baseSelectClause, scoredRowIds, ridCol,
  );

  return formatVectorSearchResponse(
    input.metric, limited, resolvedReturnCols, input.includeVector,
    explicitVectorInWildcard, vectorAlias, rawVectorCol, acc.skipped,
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
