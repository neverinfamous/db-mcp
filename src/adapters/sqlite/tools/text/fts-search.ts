/**
 * FTS5 Search Tool
 *
 * Full-text query search on FTS5 virtual tables with faceting, highlighting,
 * and cursor pagination.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { setSafeOwnProp } from "../../../sqlite-helpers.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  formatHandlerError,
  type ErrorResponse,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  FtsSearchSchema,
  FtsSearchValidationSchema,
  FtsSearchCodeModeValidationSchema,
  FtsSearchOutputSchema,
} from "../../schemas/fts.js";
import { sanitizeCleanRow, sanitizeFtsQuery } from "./helpers.js";
import {
  isFts5Available,
  isFts5UnavailableError,
  createFts5UnavailableError,
  throwFts5UnavailableError,
  handleFtsQueryError,
} from "./fts-utils.js";
import {
  buildFtsSelectColumns,
  loadFtsTableTargetContext,
} from "./fts-search-helpers.js";
import {
  parseFtsSearchInput,
  resolveFtsSearchColumns,
  resolveFtsSearchTargetWithFallback,
  type FtsSearchParsed,
  type SearchErrorState,
} from "./fts-search-query-helpers.js";

export { createFtsMatchInfoTool } from "./fts-match-info.js";
export { createFtsHeadlineTool } from "./fts-headline.js";

function parseFtsSearchCursorOffset(
  cursor: string | undefined,
  defaultOffset: number | undefined,
): number {
  if (cursor === undefined) {
    return defaultOffset ?? 0;
  }
  try {
    const trimmedCursor = cursor.trim();
    if (trimmedCursor === "" || !/^[A-Za-z0-9+/=_-]+$/.test(trimmedCursor)) {
      throw new Error("Invalid cursor encoding");
    }
    const parsed: unknown = JSON.parse(
      Buffer.from(trimmedCursor, "base64").toString("utf8"),
    );
    const cursorOffset = isRecord(parsed) ? parsed["offset"] : undefined;
    if (
      typeof cursorOffset === "number" &&
      Number.isSafeInteger(cursorOffset) &&
      cursorOffset >= 0
    ) {
      return cursorOffset;
    }
    throw new Error("Invalid offset in cursor");
  } catch {
    throw new ValidationError(
      "Invalid pagination cursor provided",
      "VALIDATION_ERROR",
      {
        suggestion:
          "Ensure cursor is properly passed from a previous search result.",
      },
    );
  }
}

function buildFtsEmptyFacets(
  includeFacets: boolean | undefined,
  validColumnsSearch: string[],
  tableName: string,
  canonicalColumns: string[] | undefined,
): Record<string, number> | undefined {
  if (!includeFacets) return undefined;
  const empty: Record<string, number> = {};
  const lowerCols = canonicalColumns?.map((c) => c.toLowerCase()) ?? [];
  for (const col of validColumnsSearch) {
    if (col !== tableName && col !== "rank") {
      if (lowerCols.length === 0 || lowerCols.includes(col.toLowerCase())) {
        setSafeOwnProp(empty, col, 0);
      }
    }
  }
  return empty;
}

function collectAndStripFacets(
  rows: Record<string, unknown>[],
  columnsToFacet: { name: string; index: number }[],
): Record<string, number> {
  const counts = new Map<string, number>();
  for (const col of columnsToFacet) {
    counts.set(col.name, 0);
  }
  const facetKeySet = new Set<string>();
  for (const col of columnsToFacet) {
    facetKeySet.add(`__mcp_facet_${col.index}__`);
  }
  for (let rIdx = 0; rIdx < rows.length; rIdx++) {
    const row = rows[rIdx];
    if (!row) continue;
    for (const col of columnsToFacet) {
      const key = `__mcp_facet_${col.index}__`;
      const val = Object.hasOwn(row, key) ? row[key] : undefined;
      if (typeof val === "string" && val.includes("\x02")) {
        counts.set(col.name, (counts.get(col.name) ?? 0) + 1);
      }
    }
    const cleanRow: Record<string, unknown> = {};
    for (const k in row) {
      if (Object.hasOwn(row, k) && !facetKeySet.has(k)) {
        setSafeOwnProp(cleanRow, k, row[k]);
      }
    }
    rows[rIdx] = cleanRow;
  }
  const facets: Record<string, number> = {};
  for (const [name, count] of counts) {
    setSafeOwnProp(facets, name, count);
  }
  return facets;
}

function buildFtsSearchSelectClause(
  input: FtsSearchParsed,
  targetCtx: Awaited<ReturnType<typeof loadFtsTableTargetContext>>,
  createSql: string,
  tableQualifier?: string,
): string {
  let selectClause = buildFtsSelectColumns(
    input.includeRowData,
    targetCtx.validColumnsSearch,
    tableQualifier,
  );
  const isColumnSizeZero =
    /\bcolumnsize\s*=\s*['"]?0['"]?(?:\s*,|\s*\))/i.test(createSql);
  if (input.highlight) {
    selectClause += isColumnSizeZero
      ? `, NULL as snippet`
      : `, snippet(${targetCtx.safeTableBaseName}, -1, '<b>', '</b>', '...', 15) as snippet`;
  }
  return selectClause;
}

function buildFtsMatchExpr(
  safeTableBaseName: string,
  sanitizedQuery: string,
  canonicalColumns: string[] | undefined,
): string {
  const queryEscaped = sanitizedQuery.replace(/'/g, "''");
  if (!canonicalColumns || canonicalColumns.length === 0) {
    return `${safeTableBaseName} MATCH '${queryEscaped}'`;
  }
  const colFilter = canonicalColumns
    .map((c) => `${quoteSingleIdentifier(c).replace(/'/g, "''")}:(${queryEscaped})`)
    .join(" OR ");
  return `${safeTableBaseName} MATCH '${colFilter}'`;
}

function resolveFtsFacetColumns(
  targetCtx: Awaited<ReturnType<typeof loadFtsTableTargetContext>>,
  canonicalColumns: string[] | undefined,
): { name: string; index: number }[] {
  if (canonicalColumns && canonicalColumns.length > 0) {
    const lowerInputCols = new Set(canonicalColumns.map((c) => c.toLowerCase()));
    return targetCtx.allCols.filter((c) => lowerInputCols.has(c.name.toLowerCase()));
  }
  return targetCtx.allCols.filter(
    (c) => c.name !== targetCtx.resolved.table && c.name !== "rank",
  );
}

async function runFtsMatchSearchQuery(
  adapter: SqliteAdapter,
  input: FtsSearchParsed,
  targetCtx: Awaited<ReturnType<typeof loadFtsTableTargetContext>>,
  selectClause: string,
  canonicalColumns: string[] | undefined,
  offset: number,
  deferredSelectClause?: string,
): Promise<Record<string, unknown>> {
  const sanitizedQuery = sanitizeFtsQuery(
    input.query,
    targetCtx.validColumnsSearch,
  );
  if (!sanitizedQuery) {
    const emptyFacets = buildFtsEmptyFacets(
      input.includeFacets,
      targetCtx.validColumnsSearch,
      targetCtx.resolved.table,
      canonicalColumns,
    );
    return {
      success: true,
      rowCount: 0,
      results: [],
      ...(emptyFacets ? { facets: emptyFacets } : {}),
    };
  }
  const matchExpr = buildFtsMatchExpr(
    targetCtx.safeTableBaseName,
    sanitizedQuery,
    canonicalColumns,
  );

  const deferAuxiliary =
    (input.highlight || input.includeFacets) &&
    deferredSelectClause !== undefined;
  let effectiveSelect = deferAuxiliary ? deferredSelectClause : selectClause;
  const columnsToFacet = input.includeFacets
    ? resolveFtsFacetColumns(targetCtx, canonicalColumns)
    : [];
  for (const col of columnsToFacet) {
    effectiveSelect += `, highlight(${targetCtx.safeTableBaseName}, ${col.index}, '\x02', '\x03') as __mcp_facet_${col.index}__`;
  }

  const sql = deferAuxiliary
    ? `WITH top_ids AS MATERIALIZED (SELECT rowid AS __mcp_fts_rid__, rank AS __mcp_fts_rank__ FROM ${targetCtx.safeTable} WHERE ${matchExpr} ORDER BY rank LIMIT ${input.limit} OFFSET ${offset}) SELECT ${effectiveSelect}, top_ids.__mcp_fts_rank__ AS rank FROM top_ids CROSS JOIN ${targetCtx.safeTable} WHERE ${targetCtx.safeTableBaseName}.rowid = top_ids.__mcp_fts_rid__ AND ${matchExpr} ORDER BY top_ids.__mcp_fts_rank__`
    : `SELECT ${effectiveSelect}, rank FROM ${targetCtx.safeTable} WHERE ${matchExpr} ORDER BY rank LIMIT ${input.limit} OFFSET ${offset}`;
  const result = await adapter.executeReadQuery(sql, []);
  const nextCursor =
    input.limit > 0 && result.rows?.length === input.limit
      ? Buffer.from(JSON.stringify({ offset: offset + input.limit })).toString(
          "base64",
        )
      : undefined;

  const facets =
    input.includeFacets && result.rows
      ? collectAndStripFacets(result.rows, columnsToFacet)
      : undefined;
  if (result.rows) {
    for (const row of result.rows) sanitizeCleanRow(row);
  }

  return {
    success: true,
    rowCount: result.rows?.length ?? 0,
    results: result.rows,
    ...(nextCursor !== undefined ? { nextCursor } : {}),
    ...(facets ? { facets } : {}),
  };
}

async function runFtsWildcardSearchQuery(
  adapter: SqliteAdapter,
  input: FtsSearchParsed,
  targetCtx: Awaited<ReturnType<typeof loadFtsTableTargetContext>>,
  selectClause: string,
  canonicalColumns: string[] | undefined,
  offset: number,
): Promise<Record<string, unknown>> {
  const sql = `SELECT ${selectClause}, NULL as rank FROM ${targetCtx.safeTable} ORDER BY rowid LIMIT ${input.limit} OFFSET ${offset}`;
  const result = await adapter.executeReadQuery(sql, []);
  if (result.rows) {
    for (const row of result.rows) sanitizeCleanRow(row);
  }
  const nextCursor =
    input.limit > 0 && result.rows?.length === input.limit
      ? Buffer.from(JSON.stringify({ offset: offset + input.limit })).toString(
          "base64",
        )
      : undefined;
  const emptyFacets = buildFtsEmptyFacets(
    input.includeFacets,
    targetCtx.validColumnsSearch,
    targetCtx.resolved.table,
    canonicalColumns,
  );
  return {
    success: true,
    rowCount: result.rows?.length ?? 0,
    results: result.rows,
    ...(nextCursor !== undefined ? { nextCursor } : {}),
    ...(emptyFacets ? { facets: emptyFacets } : {}),
  };
}

async function dispatchFtsSearchQuery(
  adapter: SqliteAdapter,
  input: FtsSearchParsed,
  targetCtx: Awaited<ReturnType<typeof loadFtsTableTargetContext>>,
  canonicalColumns: string[] | undefined,
  createSql: string,
): Promise<Record<string, unknown>> {
  const offset = parseFtsSearchCursorOffset(input.cursor, input.offset);
  const selectClause = buildFtsSearchSelectClause(input, targetCtx, createSql);
  if (input.query.trim() === "*") {
    return await runFtsWildcardSearchQuery(
      adapter,
      input,
      targetCtx,
      selectClause,
      canonicalColumns,
      offset,
    );
  }
  const deferredSelectClause =
    input.highlight || input.includeFacets
      ? buildFtsSearchSelectClause(
          input,
          targetCtx,
          createSql,
          targetCtx.safeTableBaseName,
        )
      : undefined;
  return await runFtsMatchSearchQuery(
    adapter,
    input,
    targetCtx,
    selectClause,
    canonicalColumns,
    offset,
    deferredSelectClause,
  );
}

async function executeFtsSearch(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
  errState: SearchErrorState,
): Promise<Record<string, unknown>> {
  const { input, isPositionalFts } = await parseFtsSearchInput(
    adapter,
    params,
    isCodeMode,
  );
  errState.rawTableName = input.table;

  if (!isFts5Available(adapter)) {
    throwFts5UnavailableError();
  }

  const validationSchema = isCodeMode
    ? FtsSearchCodeModeValidationSchema
    : FtsSearchValidationSchema;
  const { resolved, createSql } = await resolveFtsSearchTargetWithFallback(
    adapter,
    params,
    input,
    isCodeMode,
    isPositionalFts,
    (val) => validationSchema.parse(val),
  );
  errState.createSql = createSql;

  const initialCtx = await loadFtsTableTargetContext(
    adapter,
    resolved,
    createSql,
  );
  errState.rawTableName = initialCtx.resolved.displayTable;
  errState.resolvedTarget = { schema: resolved.schema, table: resolved.table };

  const { targetCtx, canonicalColumns, emptyEarly } =
    await resolveFtsSearchColumns(
      adapter,
      input,
      initialCtx,
      isPositionalFts,
      errState,
    );
  if (emptyEarly) {
    return {
      success: true,
      rowCount: 0,
      results: [],
      ...(input.includeFacets ? { facets: {} } : {}),
    };
  }

  return await dispatchFtsSearchQuery(
    adapter,
    input,
    targetCtx,
    canonicalColumns,
    errState.createSql,
  );
}

async function handleFtsSearch(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  const errState: SearchErrorState = {
    rawTableName: "",
    createSql: "",
  };
  try {
    return await executeFtsSearch(
      adapter,
      params,
      context.isCodeMode === true,
      errState,
    );
  } catch (error: unknown) {
    if (isFts5UnavailableError(error)) {
      return formatHandlerError(createFts5UnavailableError());
    }
    return formatHandlerError(
      await handleFtsQueryError(
        error,
        adapter,
        errState.rawTableName,
        errState.createSql,
        errState.resolvedTarget,
      ),
    );
  }
}

/**
 * Search FTS table
 */
export function createFtsSearchTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_fts_search",
    description: "Search an FTS5 table using full-text query syntax.",
    group: "text",
    inputSchema: FtsSearchSchema,
    outputSchema: FtsSearchOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("FTS Search"),
    handler: (params: unknown, context: RequestContext) =>
      handleFtsSearch(adapter, params, context),
  };
}
