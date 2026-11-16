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
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";
import { FtsHeadlineOutputSchema } from "../../schemas/fts.js";
import {
  FtsHeadlineSchema,
  FtsHeadlineValidationSchema,
} from "../../schemas/text.js";
import { sanitizeCleanRow, sanitizeFtsQuery } from "./helpers.js";
import {
  isFts5Available,
  isFts5UnavailableError,
  createFts5UnavailableError,
  throwFts5UnavailableError,
  resolveFtsTableTarget,
  verifyFts5Table,
  isFtsAllColumnsWildcard,
  resolveFtsColumn,
  handleFtsQueryError,
} from "./fts-utils.js";
import {
  isPlainRecord,
  isPositionalFtsMatchOrHeadlineInput,
  resolveFtsTableOrQualifiedColumn,
  buildFtsSelectColumns,
  loadFtsTableTargetContext,
  trySwapSecondArgAsFtsSchema,
  resolveSwappedSchemaFallbackContext,
} from "./fts-search-helpers.js";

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
    handler: async (params: unknown, _context: RequestContext) => {
      let rawTableName = "";
      let createSql = "";
      let resolvedTarget: { schema: string; table: string } | undefined;
      try {
        const isPositionalFts = isPositionalFtsMatchOrHeadlineInput(params);
        let input: ReturnType<typeof FtsHeadlineValidationSchema.parse>;
        try {
          input = FtsHeadlineValidationSchema.parse(params);
        } catch (parseErr: unknown) {
          if (
            isPositionalFts &&
            isPlainRecord(params) &&
            params["schema"] === undefined &&
            typeof params["table"] === "string" &&
            typeof params["query"] === "string" &&
            typeof params["column"] === "string"
          ) {
            try {
              const shiftedRes = await resolveFtsTableOrQualifiedColumn(
                adapter,
                params["query"],
                params["table"],
                true,
              );
              const shifted: Record<string, unknown> = {
                ...params,
                schema: shiftedRes.resolved.schema,
                table: shiftedRes.resolved.table,
                query: params["column"],
              };
              if (
                typeof params["startSel"] === "string" &&
                params["stopSel"] === undefined
              ) {
                shifted["column"] = params["startSel"];
                Reflect.deleteProperty(shifted, "startSel");
              } else if (shiftedRes.derivedColumn !== undefined) {
                shifted["column"] = shiftedRes.derivedColumn;
              } else {
                Reflect.deleteProperty(shifted, "column");
              }
              input = FtsHeadlineValidationSchema.parse(shifted);
            } catch {
              throw parseErr;
            }
          } else {
            throw parseErr;
          }
        }
        let effectiveColumn: string | undefined = input.column;
        rawTableName = input.table;
        const queryParams: unknown[] = [];

        // Upfront FTS5 availability check
        if (!isFts5Available(adapter)) {
          throwFts5UnavailableError();
        }

        // Validate FTS table name and existence
        let resolved: { schema: string; table: string; displayTable: string };
        try {
          resolved = await resolveFtsTableTarget(
            adapter,
            input.table,
            input.schema,
            true,
          );
          createSql = await verifyFts5Table(
            adapter,
            resolved.displayTable,
            resolved,
          );
        } catch (err: unknown) {
          // Support attached-DB 3/4-arg positional call:
          // ftsHeadline("attached_db", "fts_tbl", "query", ["col"])
          if (
            isPositionalFts &&
            input.schema === undefined &&
            typeof effectiveColumn === "string" &&
            effectiveColumn.trim() !== ""
          ) {
            try {
              const shiftedRes = await resolveFtsTableOrQualifiedColumn(
                adapter,
                input.query,
                input.table,
                true,
              );
              input.schema = shiftedRes.resolved.schema;
              input.table = shiftedRes.resolved.table;
              input.query = effectiveColumn;
              if (
                isPlainRecord(params) &&
                typeof params["startSel"] === "string" &&
                params["stopSel"] === undefined
              ) {
                effectiveColumn = params["startSel"];
                input.startSel = "<b>";
              } else if (shiftedRes.derivedColumn !== undefined) {
                effectiveColumn = shiftedRes.derivedColumn;
              } else {
                effectiveColumn = undefined;
              }
              resolved = shiftedRes.resolved;
              createSql = shiftedRes.createSql;
            } catch {
              throw err;
            }
          } else if (
            err instanceof ResourceNotFoundError &&
            effectiveColumn === undefined &&
            (input.table.includes(".") || (input.schema?.includes(".") ?? false))
          ) {
            // Support 2-arg/3-arg qualified table.column call:
            // ftsHeadline("fts_tbl.col", "query") or ftsHeadline("fts_tbl.col", "schema", { query })
            try {
              const derivedRes = await resolveFtsTableOrQualifiedColumn(
                adapter,
                input.table,
                input.schema,
                true,
              );
              if (derivedRes.derivedColumn === undefined) {
                throw err;
              }
              input.schema = derivedRes.resolved.schema;
              input.table = derivedRes.resolved.table;
              effectiveColumn = derivedRes.derivedColumn;
              resolved = derivedRes.resolved;
              createSql = derivedRes.createSql;
            } catch {
              throw err;
            }
          } else {
            throw err;
          }
        }
        let targetCtx = await loadFtsTableTargetContext(
          adapter,
          resolved,
          createSql,
        );
        rawTableName = targetCtx.resolved.displayTable;
        resolvedTarget = { schema: resolved.schema, table: resolved.table };

        // Determine column index for highlight/snippet (default: 0, or '*' / 'table.*' for all-columns default)
        let columnIndex = 0;
        let snippetColumnIndex = -1;
        if (
          isPositionalFts &&
          effectiveColumn !== undefined &&
          input.schema === undefined
        ) {
          const swappedCtx = await trySwapSecondArgAsFtsSchema(
            adapter,
            input.table,
            input.query,
          );
          if (swappedCtx !== undefined) {
            targetCtx = swappedCtx;
            resolved = swappedCtx.resolved;
            resolvedTarget = { schema: resolved.schema, table: resolved.table };
            rawTableName = resolved.displayTable;
            createSql = swappedCtx.createSql;
            input.schema = resolved.schema;
            input.table = resolved.table;
            input.query = effectiveColumn;
            if (
              isPlainRecord(params) &&
              typeof params["startSel"] === "string" &&
              params["stopSel"] === undefined
            ) {
              effectiveColumn = params["startSel"];
              input.startSel = "<b>";
            } else if (swappedCtx.derivedColumn !== undefined) {
              effectiveColumn = swappedCtx.derivedColumn;
            } else {
              effectiveColumn = undefined;
            }
          }
        }
        if (
          effectiveColumn &&
          !isFtsAllColumnsWildcard(
            effectiveColumn,
            targetCtx.validColumnsSearch,
            resolved.table,
            resolved.schema || "main",
          )
        ) {
          try {
            const resolvedCol = resolveFtsColumn(
              effectiveColumn,
              targetCtx.validColumnsSearch,
              resolved.table,
              resolved.schema || "main",
            );
            columnIndex = resolvedCol.colIdx;
            snippetColumnIndex = resolvedCol.colIdx;
          } catch (colErr: unknown) {
            if (
              isPositionalFts &&
              colErr instanceof ResourceNotFoundError &&
              input.schema === undefined &&
              effectiveColumn !== undefined
            ) {
              targetCtx = await resolveSwappedSchemaFallbackContext(
                adapter,
                input.table,
                input.query,
                true,
                colErr,
              );
              resolved = targetCtx.resolved;
              resolvedTarget = { schema: resolved.schema, table: resolved.table };
              rawTableName = resolved.displayTable;
              createSql = targetCtx.createSql;
              input.schema = resolved.schema;
              input.table = resolved.table;
              input.query = effectiveColumn;
              if (
                isPlainRecord(params) &&
                typeof params["startSel"] === "string" &&
                params["stopSel"] === undefined
              ) {
                effectiveColumn = params["startSel"];
                input.startSel = "<b>";
              } else if (targetCtx.derivedColumn !== undefined) {
                effectiveColumn = targetCtx.derivedColumn;
              } else {
                effectiveColumn = undefined;
              }
              if (
                effectiveColumn !== undefined &&
                !isFtsAllColumnsWildcard(
                  effectiveColumn,
                  targetCtx.validColumnsSearch,
                  resolved.table,
                  resolved.schema || "main",
                )
              ) {
                const resolvedCol = resolveFtsColumn(
                  effectiveColumn,
                  targetCtx.validColumnsSearch,
                  resolved.table,
                  resolved.schema || "main",
                );
                columnIndex = resolvedCol.colIdx;
                snippetColumnIndex = resolvedCol.colIdx;
              }
            } else {
              throw colErr;
            }
          }
        }

        // Escape single quotes in query
        const sanitizedQuery = sanitizeFtsQuery(
          input.query,
          targetCtx.validColumnsSearch,
        );
        if (!sanitizedQuery && input.query.trim() !== "*") {
          return { success: true, rowCount: 0, results: [] };
        }
        const queryEscaped = sanitizedQuery.replace(/'/g, "''");

        // Escape markers for SQL
        const startSel = input.startSel.replace(/'/g, "''");
        const stopSel = input.stopSel.replace(/'/g, "''");
        const offset = input.offset ?? 0;
        const offsetClause = offset > 0 ? ` OFFSET ${String(offset)}` : "";
        const baseCols = buildFtsSelectColumns(
          input.includeRowData,
          targetCtx.validColumnsSearch,
        );

        // Build SELECT with highlight() and snippet()
        // When columnsize=0 (contentless FTS5 without docsize shadow table), SQLite's snippet()
        // throws SQLITE_CORRUPT_VTAB ('database disk image is malformed'); return NULL instead.
        const isColumnSizeZero =
          /\bcolumnsize\s*=\s*['"]?0['"]?(?:\s*,|\s*\))/i.test(createSql);
        const highlightExpr = `highlight(${targetCtx.safeTableBaseName}, ${String(columnIndex)}, '${startSel}', '${stopSel}')`;
        const snippetExpr = isColumnSizeZero
          ? "NULL"
          : `snippet(${targetCtx.safeTableBaseName}, ${String(snippetColumnIndex)}, '${startSel}', '${stopSel}', '...', ${String(input.snippetWords)})`;
        const selectCols = `${baseCols}, ${highlightExpr} as headline, ${snippetExpr} as snippet, rank`;

        // Handle wildcard query — return all rows without MATCH
        if (input.query.trim() === "*") {
          const wildcardSelect = `${baseCols}, NULL as headline, NULL as snippet, NULL as rank`;
          const sql = `SELECT ${wildcardSelect} FROM ${targetCtx.safeTable} ORDER BY rowid LIMIT ${String(input.limit)}${offsetClause}`;
          const result = await adapter.executeReadQuery(sql, queryParams);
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

        const sql = `SELECT ${selectCols} FROM ${targetCtx.safeTable} WHERE ${targetCtx.safeTableBaseName} MATCH '${queryEscaped}' ORDER BY rank LIMIT ${String(input.limit)}${offsetClause}`;

        const result = await adapter.executeReadQuery(sql, queryParams);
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
      } catch (error: unknown) {
        if (isFts5UnavailableError(error)) {
          return formatHandlerError(createFts5UnavailableError());
        }
        return formatHandlerError(
          await handleFtsQueryError(
            error,
            adapter,
            rawTableName,
            createSql,
            resolvedTarget,
          ),
        );
      }
    },
  };
}
