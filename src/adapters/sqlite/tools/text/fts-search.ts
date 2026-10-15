import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import { formatHandlerError, ResourceNotFoundError, ValidationError } from "../../../../utils/errors/index.js";
import { validateTableExists, validateColumnsExist } from "../column-validation.js";
import {
  FtsSearchSchema,
  FtsMatchInfoSchema,
  FtsSearchOutputSchema,
  FtsHeadlineOutputSchema,
} from "../../schemas/fts.js";
import { FtsHeadlineSchema } from "../../schemas/text.js";
import { resolveBareColumnName, sanitizeFtsQuery } from "./helpers.js";
import {
  isFts5Available,
  isFts5UnavailableError,
  createFts5UnavailableError,
  throwFts5UnavailableError,
  verifyFts5Table,
} from "./fts-utils.js";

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
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = FtsSearchSchema.parse(params);
        const queryParams: unknown[] = [];

        // Upfront FTS5 availability check
        if (!isFts5Available(adapter)) {
          throwFts5UnavailableError();
        }

        // Validate FTS table name and existence
        const resolved = await validateTableExists(adapter, input.table);
        const createSql = await verifyFts5Table(adapter, input.table, resolved);
        const safeTableBaseName = quoteSingleIdentifier(resolved.table);
        const safeTable = resolved.schema ? `${quoteSingleIdentifier(resolved.schema)}.${safeTableBaseName}` : safeTableBaseName;

        // Fetch valid columns from FTS table schema once
        const pragmaSchemaValid = resolved.schema ? `${quoteSingleIdentifier(resolved.schema)}.` : "";
        const pragmaQueryValidCols = `PRAGMA ${pragmaSchemaValid}table_info(${safeTableBaseName})`;
        const colResultValidCols = await adapter.executeReadQuery(pragmaQueryValidCols, []);
        const allCols = (colResultValidCols.rows ?? []).map((r, i) => ({
          name: String(r["name"]),
          index: i,
        }));
        const validColumnsSearch = allCols.map((c) => c.name);
        const existingColumnSet = new Set(
          validColumnsSearch.map((c) => c.toLowerCase()),
        );

        // Validate and resolve columns if specified
        let canonicalColumns: string[] | undefined;
        if (input.columns) {
          if (input.columns.length === 0) {
            return {
              success: true,
              rowCount: 0,
              results: [],
              ...(input.includeFacets ? { facets: {} } : {}),
            };
          }
          await validateColumnsExist(adapter, input.table, input.columns);
          canonicalColumns = input.columns.map((col) => {
            const bare = resolveBareColumnName(
              col,
              resolved.table,
              existingColumnSet,
            );
            return (
              validColumnsSearch.find(
                (vc) => vc.toLowerCase() === bare.toLowerCase(),
              ) ?? bare
            );
          });
          if (
            input.query.trim() !== "*" &&
            /\bdetail\s*=\s*['"]?none['"]?(?:\s*,|\s*\))/i.test(createSql)
          ) {
            throw new ValidationError(
              `FTS5 column queries are not supported on table '${input.table}' because it was created with detail=none`,
              "VALIDATION_ERROR",
              {
                suggestion:
                  "Omit the 'columns' filter or recreate the FTS5 table with detail='full' or detail='column'.",
              },
            );
          }
        }

        let offset = input.offset ?? 0;
        if (input.cursor !== undefined) {
          try {
            const trimmedCursor = input.cursor.trim();
            if (
              trimmedCursor === "" ||
              !/^[A-Za-z0-9+/=_-]+$/.test(trimmedCursor)
            ) {
              throw new Error("Invalid cursor encoding");
            }
            const parsed: unknown = JSON.parse(
              Buffer.from(trimmedCursor, "base64").toString("utf8"),
            );
            const cursorData = typeof parsed === "object" && parsed !== null ? parsed : {};
            const cursorOffset = Reflect.get(cursorData, "offset") as unknown;
            if (typeof cursorOffset === "number" && Number.isSafeInteger(cursorOffset) && cursorOffset >= 0)
              offset = cursorOffset;
            else {
              throw new Error("Invalid offset in cursor");
            }
          } catch {
            throw new ValidationError("Invalid pagination cursor provided", "VALIDATION_ERROR", {
              suggestion: "Ensure cursor is properly passed from a previous search result."
            });
          }
        }

        let selectClause = input.includeRowData ? "rowid, *" : "rowid";
        if (input.highlight) {
          selectClause += `, snippet(${safeTableBaseName}, -1, '<b>', '</b>', '...', 15) as snippet`;
        }

        const buildEmptyFacets = (): Record<string, number> | undefined => {
          if (!input.includeFacets) return undefined;
          const empty: Record<string, number> = {};
          const lowerCols = canonicalColumns?.map((c) => c.toLowerCase()) ?? [];
          for (const col of validColumnsSearch) {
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
          const sql = `SELECT ${selectClause}, NULL as rank FROM ${safeTable} ORDER BY rowid LIMIT ${input.limit} OFFSET ${offset}`;
          const result = await adapter.executeReadQuery(sql, queryParams);
          const nextCursor =
            input.limit > 0 && result.rows?.length === input.limit
              ? Buffer.from(JSON.stringify({ offset: offset + input.limit })).toString("base64")
              : undefined;
          const emptyFacets = buildEmptyFacets();
          return {
            success: true,
            rowCount: result.rows?.length ?? 0,
            results: result.rows,
            nextCursor,
            ...(emptyFacets ? { facets: emptyFacets } : {}),
          };
        }

        // Build query - use single quotes for FTS5 MATCH strings
        const sanitizedQuery = sanitizeFtsQuery(input.query, validColumnsSearch);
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
        let matchExpr = `${safeTableBaseName} MATCH '${queryEscaped}'`;

        // If specific columns, use column filters
        if (canonicalColumns && canonicalColumns.length > 0) {
          const sanitizedColumns = canonicalColumns.map((c) =>
            quoteSingleIdentifier(c).replace(/'/g, "''"),
          );

          const colFilter = sanitizedColumns
            .map((c) => `${c}:(${queryEscaped})`)
            .join(" OR ");
          matchExpr = `${safeTableBaseName} MATCH '${colFilter}'`;
        }

        // Faceting logic
        let columnsToFacet: { name: string; index: number }[] = [];
        if (input.includeFacets) {
          if (canonicalColumns && canonicalColumns.length > 0) {
            const lowerInputCols = canonicalColumns.map((c) => c.toLowerCase());
            columnsToFacet = allCols.filter((c) =>
              lowerInputCols.includes(c.name.toLowerCase()),
            );
          } else {
            columnsToFacet = allCols.filter(
              (c) => c.name !== resolved.table && c.name !== "rank",
            );
          }

          for (const col of columnsToFacet) {
            selectClause += `, highlight(${safeTableBaseName}, ${col.index}, '\x02', '\x03') as _facet_${col.index}`;
          }
        }

        const sql = `SELECT ${selectClause}, rank FROM ${safeTable} WHERE ${matchExpr} ORDER BY rank LIMIT ${input.limit} OFFSET ${offset}`;

        const result = await adapter.executeReadQuery(sql, queryParams);

        let nextCursor: string | undefined;
        if (input.limit > 0 && result.rows?.length === input.limit) {
          nextCursor = Buffer.from(
            JSON.stringify({ offset: offset + input.limit }),
          ).toString("base64");
        }

        const facets: Record<string, number> = {};
        if (input.includeFacets && result.rows) {
          for (const col of columnsToFacet) {
            facets[col.name] = 0;
          }
          for (const row of result.rows) {
            for (const col of columnsToFacet) {
              const val = row[`_facet_${col.index}`];
              if (typeof val === "string" && val.includes("\x02")) {
                facets[col.name] = (facets[col.name] ?? 0) + 1;
              }
              // Clean up the facet column from the final output
              Reflect.deleteProperty(row, `_facet_${col.index}`);
            }
          }
        }

        return {
          success: true,
          rowCount: result.rows?.length ?? 0,
          results: result.rows,
          nextCursor,
          ...(input.includeFacets ? { facets } : {}),
        };
      } catch (error: unknown) {
        if (isFts5UnavailableError(error)) {
          return formatHandlerError(createFts5UnavailableError());
        }
        if (
          error instanceof Error &&
          error.message
            .toLowerCase()
            .includes("column queries are not supported (detail=none)")
        ) {
          return formatHandlerError(
            new ValidationError(
              "FTS5 column queries are not supported on tables created with detail=none",
              "VALIDATION_ERROR",
              {
                suggestion:
                  "Remove column filters from the query or recreate the FTS5 table with detail='full' or detail='column'.",
              },
            ),
          );
        }
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Get FTS match info/ranking
 */
export function createFtsMatchInfoTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_fts_match_info",
    description: "Get FTS5 match ranking information using bm25.",
    group: "text",
    inputSchema: FtsMatchInfoSchema,
    outputSchema: FtsSearchOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("FTS Match Info"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = FtsMatchInfoSchema.parse(params);
        const queryParams: unknown[] = [];

        // Upfront FTS5 availability check
        if (!isFts5Available(adapter)) {
          throwFts5UnavailableError();
        }

        // Validate FTS table name
        const resolved = await validateTableExists(adapter, input.table);
        await verifyFts5Table(adapter, input.table, resolved);
        const safeTableBaseName = quoteSingleIdentifier(resolved.table);
        const safeTable = resolved.schema ? `${quoteSingleIdentifier(resolved.schema)}.${safeTableBaseName}` : safeTableBaseName;

        // Fetch valid columns for sanitizeFtsQuery
        const pragmaSchemaValid = resolved.schema ? `${quoteSingleIdentifier(resolved.schema)}.` : "";
        const pragmaQueryValidCols = `PRAGMA ${pragmaSchemaValid}table_info(${safeTableBaseName})`;

        const colResultValidCols = await adapter.executeReadQuery(pragmaQueryValidCols, []);
        const validColumnsSearch = (colResultValidCols.rows ?? []).map((r) => String(r["name"]));

        // Validate bm25Weights early
        if (input.bm25Weights && input.bm25Weights.length > 0) {
          if (input.format !== "bm25") {
            throw new ValidationError(
              "bm25Weights can only be used when format is 'bm25'"
            );
          }
          if (input.bm25Weights.length !== validColumnsSearch.length) {
            throw new ValidationError(
              `bm25Weights length (${input.bm25Weights.length}) does not match FTS table columns count (${validColumnsSearch.length})`
            );
          }
        }

        const rankAlias = input.format === "bm25" ? "bm25" : "rank";

        // Handle wildcard/list-all query - skip MATCH and return all rows with 0 score
        if (input.query.trim() === "*") {
          const selectCols = input.includeRowData ? "rowid, *" : "rowid";
          const sql = `SELECT ${selectCols}, 0 as ${rankAlias} FROM ${safeTable} ORDER BY rowid LIMIT ${String(input.limit)}`;
          const result = await adapter.executeReadQuery(sql, queryParams);
          return {
            success: true,
            rowCount: result.rows?.length ?? 0,
            results: result.rows,
          };
        }

        // Use single quotes for FTS5 MATCH strings
        const sanitizedQuery = sanitizeFtsQuery(input.query, validColumnsSearch);
        if (!sanitizedQuery) {
          return {
            success: true,
            rowCount: 0,
            results: [],
          };
        }
        const queryEscaped = sanitizedQuery.replace(/'/g, "''");

        let rankExpr: string;
        if (input.format === "bm25") {
          if (input.bm25Weights && input.bm25Weights.length > 0) {
            rankExpr = `bm25(${safeTableBaseName}, ${input.bm25Weights.join(", ")})`;
          } else {
            rankExpr = `bm25(${safeTableBaseName})`;
          }
        } else {
          rankExpr = "rank";
        }

        const selectCols = input.includeRowData ? "rowid, *" : "rowid";
        const sql = `SELECT ${selectCols}, ${rankExpr} as ${rankAlias} FROM ${safeTable} WHERE ${safeTableBaseName} MATCH '${queryEscaped}' ORDER BY ${rankAlias} LIMIT ${String(input.limit)}`;
        const result = await adapter.executeReadQuery(sql, queryParams);

        return {
          success: true,
          rowCount: result.rows?.length ?? 0,
          results: result.rows,
        };
      } catch (error: unknown) {
        if (isFts5UnavailableError(error)) {
          return formatHandlerError(createFts5UnavailableError());
        }
        return formatHandlerError(error);
      }
    },
  };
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
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = FtsHeadlineSchema.parse(params);
        const queryParams: unknown[] = [];

        // Upfront FTS5 availability check
        if (!isFts5Available(adapter)) {
          throwFts5UnavailableError();
        }

        // Validate FTS table name and existence
        const resolved = await validateTableExists(adapter, input.table);
        await verifyFts5Table(adapter, input.table, resolved);
        const safeTableBaseName = quoteSingleIdentifier(resolved.table);
        const safeTable = resolved.schema ? `${quoteSingleIdentifier(resolved.schema)}.${safeTableBaseName}` : safeTableBaseName;

        // Fetch valid columns for sanitizeFtsQuery
        const pragmaSchemaValid = resolved.schema ? `${quoteSingleIdentifier(resolved.schema)}.` : "";
        const pragmaQueryValidCols = `PRAGMA ${pragmaSchemaValid}table_info(${safeTableBaseName})`;
        const colResultValidCols = await adapter.executeReadQuery(pragmaQueryValidCols, []);
        const validColumnsSearch = (colResultValidCols.rows ?? []).map((r) => String(r["name"]));

        // Escape single quotes in query
        const sanitizedQuery = sanitizeFtsQuery(input.query, validColumnsSearch);
        if (!sanitizedQuery && input.query.trim() !== "*") {
          return { success: true, rowCount: 0, results: [] };
        }
        const queryEscaped = sanitizedQuery.replace(/'/g, "''");

        // Determine column index for highlight/snippet (default: 0)
        let columnIndex = 0;
        let snippetColumnIndex = -1;
        if (input.column) {
          const existingCols = new Set(validColumnsSearch.map((c) => c.toLowerCase()));
          const bareCol = resolveBareColumnName(input.column, resolved.table, existingCols);
          const found = validColumnsSearch.findIndex(
            (name) => name.toLowerCase() === bareCol.toLowerCase(),
          );
          if (found >= 0) {
            columnIndex = found;
            snippetColumnIndex = found;
          } else {
            throw new ResourceNotFoundError(
              `Column '${input.column}' not found in FTS table '${input.table}'`,
              "COLUMN_NOT_FOUND",
              {
                suggestion: "Ensure the column exists in the FTS table schema.",
                resourceType: "column",
                resourceName: input.column,
              },
            );
          }
        }

        // Escape markers for SQL
        const startSel = input.startSel.replace(/'/g, "''");
        const stopSel = input.stopSel.replace(/'/g, "''");

        // Build SELECT with highlight() and snippet()
        const highlightExpr = `highlight(${safeTableBaseName}, ${String(columnIndex)}, '${startSel}', '${stopSel}')`;
        const snippetExpr = `snippet(${safeTableBaseName}, ${String(snippetColumnIndex)}, '${startSel}', '${stopSel}', '...', ${String(input.snippetWords)})`;
        const selectCols = input.includeRowData
          ? `rowid, *, ${highlightExpr} as headline, ${snippetExpr} as snippet, rank`
          : `rowid, ${highlightExpr} as headline, ${snippetExpr} as snippet, rank`;

        // Handle wildcard query — return all rows without MATCH
        if (input.query.trim() === "*") {
          const wildcardSelect = input.includeRowData
            ? `rowid, *, NULL as headline, NULL as snippet, NULL as rank`
            : "rowid, NULL as headline, NULL as snippet, NULL as rank";
          const sql = `SELECT ${wildcardSelect} FROM ${safeTable} ORDER BY rowid LIMIT ${String(input.limit)}`;
          const result = await adapter.executeReadQuery(sql, queryParams);
          return {
            success: true,
            rowCount: result.rows?.length ?? 0,
            results: result.rows,
          };
        }

        const sql = `SELECT ${selectCols} FROM ${safeTable} WHERE ${safeTableBaseName} MATCH '${queryEscaped}' ORDER BY rank LIMIT ${String(input.limit)}`;

        const result = await adapter.executeReadQuery(sql, queryParams);

        return {
          success: true,
          rowCount: result.rows?.length ?? 0,
          results: result.rows,
        };
      } catch (error: unknown) {
        if (isFts5UnavailableError(error)) {
          return formatHandlerError(createFts5UnavailableError());
        }
        return formatHandlerError(error);
      }
    },
  };
}
