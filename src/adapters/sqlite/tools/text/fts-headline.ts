/**
 * FTS5 Headline Tool
 *
 * Generates highlighted snippets and context windows from FTS5 search results.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
import { FtsHeadlineOutputSchema } from "../../schemas/fts.js";
import { FtsHeadlineSchema } from "../../schemas/text.js";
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
  parseHeadlineInput,
  resolveHeadlineTargetWithFallback,
  resolveHeadlineColumnIndices,
  type HeadlineErrorState,
  type HeadlineParsed,
} from "./fts-headline-helpers.js";

async function runHeadlineQuery(
  adapter: SqliteAdapter,
  input: HeadlineParsed,
  targetCtx: Awaited<ReturnType<typeof loadFtsTableTargetContext>>,
  createSql: string,
  columnIndex: number,
  snippetColumnIndex: number,
): Promise<Record<string, unknown>> {
  const sanitizedQuery = sanitizeFtsQuery(
    input.query,
    targetCtx.validColumnsSearch,
  );
  if (!sanitizedQuery && input.query.trim() !== "*") {
    return { success: true, rowCount: 0, results: [] };
  }
  const queryEscaped = sanitizedQuery.replace(/'/g, "''");
  const startSel = input.startSel.replace(/'/g, "''");
  const stopSel = input.stopSel.replace(/'/g, "''");
  const offset = input.offset ?? 0;
  const offsetClause = offset > 0 ? ` OFFSET ${String(offset)}` : "";
  const baseCols = buildFtsSelectColumns(
    input.includeRowData,
    targetCtx.validColumnsSearch,
  );

  // When columnsize=0 (contentless FTS5 without docsize shadow table), return NULL for snippet()
  const isColumnSizeZero =
    /\bcolumnsize\s*=\s*['"]?0['"]?(?:\s*,|\s*\))/i.test(createSql);
  const highlightExpr = `highlight(${targetCtx.safeTableBaseName}, ${String(columnIndex)}, '${startSel}', '${stopSel}')`;
  const snippetExpr = isColumnSizeZero
    ? "NULL"
    : `snippet(${targetCtx.safeTableBaseName}, ${String(snippetColumnIndex)}, '${startSel}', '${stopSel}', '...', ${String(input.snippetWords)})`;

  let sql: string;
  if (input.query.trim() === "*") {
    sql = `SELECT ${baseCols}, NULL as headline, NULL as snippet, NULL as rank FROM ${targetCtx.safeTable} ORDER BY rowid LIMIT ${String(input.limit)}${offsetClause}`;
  } else {
    const qualifiedCols = buildFtsSelectColumns(
      input.includeRowData,
      targetCtx.validColumnsSearch,
      targetCtx.safeTableBaseName,
    );
    const matchExpr = `${targetCtx.safeTableBaseName} MATCH '${queryEscaped}'`;
    sql = `WITH top_ids AS MATERIALIZED (SELECT rowid AS __mcp_fts_rid__, rank AS __mcp_fts_rank__ FROM ${targetCtx.safeTable} WHERE ${matchExpr} ORDER BY rank LIMIT ${String(input.limit)}${offsetClause}) SELECT ${qualifiedCols}, ${highlightExpr} as headline, ${snippetExpr} as snippet, top_ids.__mcp_fts_rank__ as rank FROM top_ids CROSS JOIN ${targetCtx.safeTable} WHERE ${targetCtx.safeTableBaseName}.rowid = top_ids.__mcp_fts_rid__ AND ${matchExpr} ORDER BY top_ids.__mcp_fts_rank__`;
  }

  const result = await adapter.executeReadQuery(sql, []);
  if (result.rows) {
    for (const row of result.rows) {
      sanitizeCleanRow(row);
    }
  }
  return {
    success: true,
    rowCount: result.rows?.length ?? 0,
    results: result.rows ?? [],
  };
}

async function executeFtsHeadline(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
  errState: HeadlineErrorState,
): Promise<Record<string, unknown>> {
  const { input, normalizedRaw, isPositionalFts } = await parseHeadlineInput(
    adapter,
    params,
    isCodeMode,
  );
  errState.rawTableName = input.table;

  if (!isFts5Available(adapter)) {
    throwFts5UnavailableError();
  }

  const resolvedState = await resolveHeadlineTargetWithFallback(
    adapter,
    input,
    normalizedRaw,
    isCodeMode,
    isPositionalFts,
  );
  errState.createSql = resolvedState.createSql;

  const initialCtx = await loadFtsTableTargetContext(
    adapter,
    resolvedState.resolved,
    resolvedState.createSql,
  );
  errState.rawTableName = initialCtx.resolved.displayTable;
  errState.resolvedTarget = {
    schema: resolvedState.resolved.schema,
    table: resolvedState.resolved.table,
  };

  const { targetCtx, columnIndex, snippetColumnIndex } =
    await resolveHeadlineColumnIndices(
      adapter,
      input,
      normalizedRaw,
      initialCtx,
      resolvedState.effectiveColumn,
      isPositionalFts,
      errState,
    );

  return await runHeadlineQuery(
    adapter,
    input,
    targetCtx,
    errState.createSql,
    columnIndex,
    snippetColumnIndex,
  );
}

async function handleFtsHeadline(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  const errState: HeadlineErrorState = {
    rawTableName: "",
    createSql: "",
  };
  try {
    return await executeFtsHeadline(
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
 * FTS5 headline/snippet — highlighted search result excerpts
 */
export function createFtsHeadlineTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_fts_headline",
    description:
      "Generate highlighted snippets from FTS5 full-text search results. Returns headline (highlight) and snippet (context window) for each match.",
    group: "text",
    inputSchema: FtsHeadlineSchema,
    outputSchema: FtsHeadlineOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("FTS Headline"),
    handler: (params: unknown, context: RequestContext) =>
      handleFtsHeadline(adapter, params, context),
  };
}
