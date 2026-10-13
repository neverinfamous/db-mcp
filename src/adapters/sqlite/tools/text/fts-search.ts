import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteIdentifier, quoteSingleIdentifier, parseTableReference } from "../../../../utils/index.js";
import { formatHandlerError, ResourceNotFoundError, ValidationError } from "../../../../utils/errors/index.js";
import { validateTableExists, validateColumnsExist } from "../column-validation.js";
import {
  FtsSearchSchema,
  FtsMatchInfoSchema,
  FtsSearchOutputSchema,
  FtsHeadlineOutputSchema,
} from "../../schemas/fts.js";
import { FtsHeadlineSchema } from "../../schemas/text.js";
import { sanitizeFtsQuery } from "./helpers.js";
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
        const safeTable = quoteIdentifier(input.table);
        const safeTableBaseName = quoteSingleIdentifier(parseTableReference(input.table).table);
        await validateTableExists(adapter, input.table);
        await verifyFts5Table(adapter, input.table);

        // Validate columns if specified
        if (input.columns) {
          if (input.columns.length === 0) {
            return {
              success: true,
              rowCount: 0,
              results: [],
              ...(input.includeFacets ? { facets: {} } : {}),
            };
          }
          for (const col of input.columns) {
            quoteIdentifier(col);
          }
          await validateColumnsExist(adapter, input.table, input.columns);
        }

        let offset = 0;
        if (input.cursor) {
          try {
            const parsed: unknown = JSON.parse(
              Buffer.from(input.cursor, "base64").toString("utf8"),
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

        // Handle wildcard/list-all query - skip MATCH and return all rows
        if (input.query.trim() === "*") {
          const sql = `SELECT ${selectClause}, NULL as rank FROM ${safeTable} ORDER BY rowid LIMIT ${input.limit} OFFSET ${offset}`;
          const result = await adapter.executeReadQuery(sql, queryParams);

          let nextCursor: string | undefined;
          if (input.limit > 0 && result.rows?.length === input.limit) {
            nextCursor = Buffer.from(
              JSON.stringify({ offset: offset + input.limit }),
            ).toString("base64");
          }

          let emptyFacets: Record<string, number> | undefined;
          if (input.includeFacets) {
            emptyFacets = {};
            let pragmaQuery = `PRAGMA table_info(${safeTableBaseName})`;
            const parsed = parseTableReference(input.table);
            if (parsed.schema) pragmaQuery = `PRAGMA ${quoteIdentifier(parsed.schema)}.table_info(${safeTableBaseName})`;
            const colResult = await adapter.executeReadQuery(pragmaQuery, []);
            const lowerInputCols = input.columns ? input.columns.map(c => c.toLowerCase()) : [];
            for (const r of colResult.rows ?? []) {
              const name = String(r["name"]);
              if (name !== parseTableReference(input.table).table && name !== "rank") {
                if (!input.columns || input.columns.length === 0 || lowerInputCols.includes(name.toLowerCase())) {
                  emptyFacets[name] = 0;
                }
              }
            }
          }

          return {
            success: true,
            rowCount: result.rows?.length ?? 0,
            results: result.rows,
            nextCursor,
            ...(emptyFacets ? { facets: emptyFacets } : {}),
          };
        }

        // Fetch valid columns for sanitizeFtsQuery
        let pragmaQueryValidCols = `PRAGMA table_info(${safeTableBaseName})`;
        const parsedValidCols = parseTableReference(input.table);
        if (parsedValidCols.schema) pragmaQueryValidCols = `PRAGMA ${quoteIdentifier(parsedValidCols.schema)}.table_info(${safeTableBaseName})`;
        const colResultValidCols = await adapter.executeReadQuery(pragmaQueryValidCols, []);
        const validColumnsSearch = (colResultValidCols.rows ?? []).map((r) => String(r["name"]));

        // Build query - use single quotes for FTS5 MATCH strings
        const sanitizedQuery = sanitizeFtsQuery(input.query, validColumnsSearch);
        if (!sanitizedQuery) {
          let emptyFacets: Record<string, number> | undefined;
          if (input.includeFacets) {
            emptyFacets = {};
            const lowerInputCols = input.columns ? input.columns.map(c => c.toLowerCase()) : [];
            for (const col of validColumnsSearch) {
              if (col !== parseTableReference(input.table).table && col !== "rank") {
                if (!input.columns || input.columns.length === 0 || lowerInputCols.includes(col.toLowerCase())) {
                  emptyFacets[col] = 0;
                }
              }
            }
          }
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
        if (input.columns && input.columns.length > 0) {
          const sanitizedColumns = input.columns.map((c) =>
            quoteIdentifier(c),
          );
          await validateColumnsExist(adapter, input.table, input.columns);

          const colFilter = sanitizedColumns
            .map((c) => `${c}:(${queryEscaped})`)
            .join(" OR ");
          matchExpr = `${safeTableBaseName} MATCH '${colFilter}'`;
        }

        // Faceting logic
        let columnsToFacet: { name: string; index: number }[] = [];
        if (input.includeFacets) {
          let pragmaQuery = `PRAGMA table_info(${safeTableBaseName})`;
          const parsed = parseTableReference(input.table);
          if (parsed.schema) pragmaQuery = `PRAGMA ${quoteIdentifier(parsed.schema)}.table_info(${safeTableBaseName})`;
          const colResult = await adapter.executeReadQuery(pragmaQuery, []);
          const allCols = (colResult.rows ?? []).map((r, i) => ({
            name: String(r["name"]),
            index: i,
          }));

          if (input.columns && input.columns.length > 0) {
            const lowerInputCols = input.columns.map(c => c.toLowerCase());
            columnsToFacet = allCols.filter((c) =>
              lowerInputCols.includes(c.name.toLowerCase()),
            );
          } else {
            columnsToFacet = allCols.filter(
              (c) => c.name !== parseTableReference(input.table).table && c.name !== "rank",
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
        const safeTable = quoteIdentifier(input.table);
        const safeTableBaseName = quoteSingleIdentifier(parseTableReference(input.table).table);
        await validateTableExists(adapter, input.table);
        await verifyFts5Table(adapter, input.table);

        // Fetch valid columns for sanitizeFtsQuery
        let pragmaQueryValidCols = `PRAGMA table_info(${safeTableBaseName})`;
        const parsedValidCols = parseTableReference(input.table);
        if (parsedValidCols.schema) pragmaQueryValidCols = `PRAGMA ${quoteIdentifier(parsedValidCols.schema)}.table_info(${safeTableBaseName})`;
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
        const safeTable = quoteIdentifier(input.table);
        const safeTableBaseName = quoteSingleIdentifier(parseTableReference(input.table).table);
        await validateTableExists(adapter, input.table);
        await verifyFts5Table(adapter, input.table);

        // Fetch valid columns for sanitizeFtsQuery
        let pragmaQueryValidCols = `PRAGMA table_info(${safeTableBaseName})`;
        const parsedValidCols = parseTableReference(input.table);
        if (parsedValidCols.schema) pragmaQueryValidCols = `PRAGMA ${quoteIdentifier(parsedValidCols.schema)}.table_info(${safeTableBaseName})`;
        const colResultValidCols = await adapter.executeReadQuery(pragmaQueryValidCols, []);
        const validColumnsSearch = (colResultValidCols.rows ?? []).map((r) => String(r["name"]));

        // Escape single quotes in query
        const sanitizedQuery = sanitizeFtsQuery(input.query, validColumnsSearch);
        if (
          !sanitizedQuery &&
          input.query.trim() !== "*"
        ) {
          return {
            success: true,
            rowCount: 0,
            results: [],
          };
        }
        const queryEscaped = sanitizedQuery.replace(/'/g, "''");

        // Determine column index for highlight/snippet (default: 0)
        let columnIndex = 0;
        let snippetColumnIndex = -1;
        if (input.column) {
          // Look up column index from FTS table structure
          let pragmaQuery = `PRAGMA table_info(${safeTableBaseName})`;
          const parsed = parseTableReference(input.table);
          if (parsed.schema) pragmaQuery = `PRAGMA ${quoteIdentifier(parsed.schema)}.table_info(${safeTableBaseName})`;
          const colResult = await adapter.executeReadQuery(pragmaQuery, queryParams);
          const colRows = colResult.rows ?? [];
          const found = colRows.findIndex(
            (r) => String(r["name"]).toLowerCase() === input.column?.toLowerCase(),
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
