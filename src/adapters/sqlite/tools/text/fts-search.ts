/**
 * FTS5 Search Tool
 *
 * Full-text query search on FTS5 virtual tables with faceting, highlighting,
 * and cursor pagination.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import {
  formatHandlerError,
  ResourceNotFoundError,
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
  resolveFtsTableTarget,
  verifyFts5Table,
  isFtsAllColumnsWildcard,
  resolveFtsColumn,
  handleFtsQueryError,
} from "./fts-utils.js";
import {
  isPlainRecord,
  isPositionalFtsSearchInput,
  resolveFtsTableOrQualifiedColumn,
  buildFtsSelectColumns,
  loadFtsTableTargetContext,
  trySwapSecondArgAsFtsSchema,
  resolveSwappedSchemaFallbackContext,
} from "./fts-search-helpers.js";

export { createFtsMatchInfoTool } from "./fts-match-info.js";
export { createFtsHeadlineTool } from "./fts-headline.js";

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
    handler: async (params: unknown, context: RequestContext) => {
      let rawTableName = "";
      let createSql = "";
      let resolvedTarget: { schema: string; table: string } | undefined;
      try {
        const isCodeMode = context.isCodeMode === true;
        const validationSchema = isCodeMode
          ? FtsSearchCodeModeValidationSchema
          : FtsSearchValidationSchema;
        const isPositionalFts = isCodeMode && isPositionalFtsSearchInput(params);
        let input: ReturnType<typeof FtsSearchValidationSchema.parse>;
        try {
          input = validationSchema.parse(params ?? {});
        } catch (parseErr: unknown) {
          if (
            isPositionalFts &&
            isPlainRecord(params) &&
            params["schema"] === undefined &&
            typeof params["table"] === "string" &&
            typeof params["query"] === "string" &&
            typeof params["columns"] === "string"
          ) {
            try {
              await resolveFtsTableTarget(adapter, params["query"], params["table"], true);
            } catch {
              throw parseErr;
            }
            const shifted: Record<string, unknown> = {
              ...params,
              schema: params["table"],
              table: params["query"],
              query: params["columns"],
            };
            Reflect.deleteProperty(shifted, "columns");
            input = validationSchema.parse(shifted);
          } else {
            throw parseErr;
          }
        }
        rawTableName = input.table;
        const queryParams: unknown[] = [];

        if (!isFts5Available(adapter)) {
          throwFts5UnavailableError();
        }

        // Validate FTS table name and existence (with optional schema parameter)
        let resolved: { schema: string; table: string; displayTable: string };
        try {
          resolved = await resolveFtsTableTarget(adapter, input.table, input.schema, isCodeMode);
          createSql = await verifyFts5Table(adapter, resolved.displayTable, resolved);
        } catch (err: unknown) {
          // Support attached-DB 3-arg positional call: ftsSearch("attached_db", "fts_tbl", "query")
          const rawColsParam =
            isPlainRecord(params) && typeof params["columns"] === "string"
              ? params["columns"]
              : input.columns?.length === 1 && typeof input.columns[0] === "string"
                ? input.columns[0]
                : undefined;
          if (isPositionalFts && input.schema === undefined && rawColsParam !== undefined && rawColsParam.trim() !== "") {
            try {
              const shiftedRes = await resolveFtsTableOrQualifiedColumn(adapter, input.query, input.table, true);
              const shiftedInput = validationSchema.parse({
                ...input,
                schema: shiftedRes.resolved.schema,
                table: shiftedRes.resolved.table,
                query: rawColsParam,
                columns: shiftedRes.derivedColumn !== undefined ? [shiftedRes.derivedColumn] : undefined,
              });
              input.schema = shiftedInput.schema;
              input.table = shiftedInput.table;
              input.query = shiftedInput.query;
              input.columns = shiftedInput.columns;
              resolved = shiftedRes.resolved;
              createSql = shiftedRes.createSql;
            } catch {
              throw err;
            }
          } else if (
            isCodeMode &&
            err instanceof ResourceNotFoundError &&
            input.columns === undefined &&
            (input.table.includes(".") || (input.schema?.includes(".") ?? false))
          ) {
            try {
              const derivedRes = await resolveFtsTableOrQualifiedColumn(adapter, input.table, input.schema, true);
              if (derivedRes.derivedColumn === undefined) throw err;
              input.schema = derivedRes.resolved.schema;
              input.table = derivedRes.resolved.table;
              input.columns = [derivedRes.derivedColumn];
              resolved = derivedRes.resolved;
              createSql = derivedRes.createSql;
            } catch {
              throw err;
            }
          } else {
            throw err;
          }
        }
        let targetCtx = await loadFtsTableTargetContext(adapter, resolved, createSql);
        rawTableName = targetCtx.resolved.displayTable;
        resolvedTarget = { schema: resolved.schema, table: resolved.table };

        // Validate and resolve columns if specified
        let canonicalColumns: string[] | undefined;
        if (isPositionalFts && input.columns?.length === 1 && input.schema === undefined) {
          const swappedCtx = await trySwapSecondArgAsFtsSchema(adapter, input.table, input.query);
          if (swappedCtx !== undefined) {
            targetCtx = swappedCtx;
            resolved = swappedCtx.resolved;
            resolvedTarget = { schema: resolved.schema, table: resolved.table };
            rawTableName = resolved.displayTable;
            createSql = swappedCtx.createSql;
            input.schema = resolved.schema;
            input.table = resolved.table;
            input.query = input.columns[0] ?? input.query;
            input.columns = swappedCtx.derivedColumn !== undefined ? [swappedCtx.derivedColumn] : undefined;
          }
        }
        if (input.columns) {
          if (input.columns.length === 0) {
            return {
              success: true,
              rowCount: 0,
              results: [],
              ...(input.includeFacets ? { facets: {} } : {}),
            };
          }
          let effectiveTableSchema = resolved.schema || "main";
          let hasWildcardAll = false;
          const resolvedCols: string[] = [];
          for (const col of input.columns) {
            if (isFtsAllColumnsWildcard(col, targetCtx.validColumnsSearch, resolved.table, effectiveTableSchema)) {
              hasWildcardAll = true;
            } else {
              try {
                resolvedCols.push(
                  resolveFtsColumn(col, targetCtx.validColumnsSearch, resolved.table, effectiveTableSchema).bareCol,
                );
              } catch (colErr: unknown) {
                if (isPositionalFts && colErr instanceof ResourceNotFoundError && input.schema === undefined && input.columns.length === 1) {
                  targetCtx = await resolveSwappedSchemaFallbackContext(adapter, input.table, input.query, false, colErr);
                  resolved = targetCtx.resolved;
                  resolvedTarget = { schema: resolved.schema, table: resolved.table };
                  rawTableName = resolved.displayTable;
                  createSql = targetCtx.createSql;
                  input.schema = resolved.schema;
                  input.table = resolved.table;
                  input.query = col;
                  input.columns = undefined;
                  effectiveTableSchema = resolved.schema || "main";
                  break;
                }
                throw colErr;
              }
            }
          }
          if (!hasWildcardAll && input.columns !== undefined) {
            canonicalColumns = resolvedCols;
            if (input.query.trim() !== "*" && /\bdetail\s*=\s*['"]?none['"]?(?:\s*,|\s*\))/i.test(createSql)) {
              throw new ValidationError(
                `FTS5 column queries are not supported on table '${resolved.displayTable}' because it was created with detail=none`,
                "VALIDATION_ERROR",
                { suggestion: "Omit the 'columns' filter or recreate the FTS5 table with detail='full' or detail='column'." },
              );
            }
          }
        }

        let offset = input.offset ?? 0;
        if (input.cursor !== undefined) {
          try {
            const trimmedCursor = input.cursor.trim();
            if (trimmedCursor === "" || !/^[A-Za-z0-9+/=_-]+$/.test(trimmedCursor)) {
              throw new Error("Invalid cursor encoding");
            }
            const parsed: unknown = JSON.parse(Buffer.from(trimmedCursor, "base64").toString("utf8"));
            const cursorData = typeof parsed === "object" && parsed !== null ? parsed : {};
            const cursorOffset = Reflect.get(cursorData, "offset") as unknown;
            if (typeof cursorOffset === "number" && Number.isSafeInteger(cursorOffset) && cursorOffset >= 0) {
              offset = cursorOffset;
            } else {
              throw new Error("Invalid offset in cursor");
            }
          } catch {
            throw new ValidationError("Invalid pagination cursor provided", "VALIDATION_ERROR", {
              suggestion: "Ensure cursor is properly passed from a previous search result.",
            });
          }
        }

        let selectClause = buildFtsSelectColumns(input.includeRowData, targetCtx.validColumnsSearch);
        const isColumnSizeZero = /\bcolumnsize\s*=\s*['"]?0['"]?(?:\s*,|\s*\))/i.test(createSql);
        if (input.highlight) {
          selectClause += isColumnSizeZero
            ? `, NULL as snippet`
            : `, snippet(${targetCtx.safeTableBaseName}, -1, '<b>', '</b>', '...', 15) as snippet`;
        }

        const buildEmptyFacets = (): Record<string, number> | undefined => {
          if (!input.includeFacets) return undefined;
          const empty: Record<string, number> = {};
          const lowerCols = canonicalColumns?.map((c) => c.toLowerCase()) ?? [];
          for (const col of targetCtx.validColumnsSearch) {
            if (col !== resolved.table && col !== "rank") {
              if (lowerCols.length === 0 || lowerCols.includes(col.toLowerCase())) {
                empty[col] = 0;
              }
            }
          }
          return empty;
        };

        // Handle wildcard/list-all query - skip MATCH and return all rows
        if (input.query.trim() === "*") {
          const sql = `SELECT ${selectClause}, NULL as rank FROM ${targetCtx.safeTable} ORDER BY rowid LIMIT ${input.limit} OFFSET ${offset}`;
          const result = await adapter.executeReadQuery(sql, queryParams);
          if (result.rows) {
            for (const row of result.rows) sanitizeCleanRow(row);
          }
          const nextCursor =
            input.limit > 0 && result.rows?.length === input.limit
              ? Buffer.from(JSON.stringify({ offset: offset + input.limit })).toString("base64")
              : undefined;
          const emptyFacets = buildEmptyFacets();
          return {
            success: true,
            rowCount: result.rows?.length ?? 0,
            results: result.rows,
            ...(nextCursor !== undefined ? { nextCursor } : {}),
            ...(emptyFacets ? { facets: emptyFacets } : {}),
          };
        }

        // Build query - use single quotes for FTS5 MATCH strings
        const sanitizedQuery = sanitizeFtsQuery(input.query, targetCtx.validColumnsSearch);
        if (!sanitizedQuery) {
          const emptyFacets = buildEmptyFacets();
          return {
            success: true,
            rowCount: 0,
            results: [],
            ...(emptyFacets ? { facets: emptyFacets } : {}),
          };
        }
        const queryEscaped = sanitizedQuery.replace(/'/g, "''");
        let matchExpr = `${targetCtx.safeTableBaseName} MATCH '${queryEscaped}'`;

        if (canonicalColumns && canonicalColumns.length > 0) {
          const sanitizedColumns = canonicalColumns.map((c) => quoteSingleIdentifier(c).replace(/'/g, "''"));
          const colFilter = sanitizedColumns.map((c) => `${c}:(${queryEscaped})`).join(" OR ");
          matchExpr = `${targetCtx.safeTableBaseName} MATCH '${colFilter}'`;
        }

        // Faceting logic
        let columnsToFacet: { name: string; index: number }[] = [];
        if (input.includeFacets) {
          if (canonicalColumns && canonicalColumns.length > 0) {
            const lowerInputCols = canonicalColumns.map((c) => c.toLowerCase());
            columnsToFacet = targetCtx.allCols.filter((c) => lowerInputCols.includes(c.name.toLowerCase()));
          } else {
            columnsToFacet = targetCtx.allCols.filter((c) => c.name !== resolved.table && c.name !== "rank");
          }

          for (const col of columnsToFacet) {
            selectClause += `, highlight(${targetCtx.safeTableBaseName}, ${col.index}, '\x02', '\x03') as __mcp_facet_${col.index}__`;
          }
        }

        const sql = `SELECT ${selectClause}, rank FROM ${targetCtx.safeTable} WHERE ${matchExpr} ORDER BY rank LIMIT ${input.limit} OFFSET ${offset}`;
        const result = await adapter.executeReadQuery(sql, queryParams);

        let nextCursor: string | undefined;
        if (input.limit > 0 && result.rows?.length === input.limit) {
          nextCursor = Buffer.from(JSON.stringify({ offset: offset + input.limit })).toString("base64");
        }

        const facets: Record<string, number> = {};
        if (input.includeFacets && result.rows) {
          for (const col of columnsToFacet) facets[col.name] = 0;
          for (const row of result.rows) {
            for (const col of columnsToFacet) {
              const val = row[`__mcp_facet_${col.index}__`];
              if (typeof val === "string" && val.includes("\x02")) {
                facets[col.name] = (facets[col.name] ?? 0) + 1;
              }
              Reflect.deleteProperty(row, `__mcp_facet_${col.index}__`);
            }
          }
        }

        if (result.rows) {
          for (const row of result.rows) sanitizeCleanRow(row);
        }

        return {
          success: true,
          rowCount: result.rows?.length ?? 0,
          results: result.rows,
          ...(nextCursor !== undefined ? { nextCursor } : {}),
          ...(input.includeFacets ? { facets } : {}),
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
