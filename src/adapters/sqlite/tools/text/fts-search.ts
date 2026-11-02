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
  FtsMatchInfoSchema,
  FtsSearchOutputSchema,
  FtsHeadlineOutputSchema,
} from "../../schemas/fts.js";
import { FtsHeadlineSchema } from "../../schemas/text.js";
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

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

function splitUnquotedDots(ref: string): string[] {
  const parts: string[] = [];
  let current = "";
  let inQuote: string | null = null;
  for (let i = 0; i < ref.length; i++) {
    const ch = ref[i] ?? "";
    if (inQuote !== null) {
      current += ch;
      if (inQuote === "[") {
        if (ch === "]") inQuote = null;
      } else if (ch === inQuote) {
        if (ref[i + 1] === inQuote) {
          current += ref[i + 1] ?? "";
          i++;
        } else {
          inQuote = null;
        }
      }
    } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
      inQuote = ch;
      current += ch;
    } else if (ch === ".") {
      parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  parts.push(current.trim());
  return parts;
}

function splitQualifiedTableColumn(
  rawTable: string,
): { candidateTable: string; candidateCol: string } | undefined {
  const trimmedTbl = rawTable.trim();
  let dotParts = splitUnquotedDots(trimmedTbl);
  if (
    dotParts.length === 1 &&
    trimmedTbl.replace(/^["'`[]|["'`\]]$/g, "").trim() !== trimmedTbl
  ) {
    dotParts = splitUnquotedDots(
      trimmedTbl.replace(/^["'`[]|["'`\]]$/g, "").trim(),
    );
  }
  const candidateTable =
    dotParts.length === 2 &&
    dotParts[0] !== undefined &&
    dotParts[0] !== "" &&
    dotParts[1] !== undefined &&
    dotParts[1] !== ""
      ? dotParts[0]
      : dotParts.length === 3 &&
          dotParts[0] !== undefined &&
          dotParts[0] !== "" &&
          dotParts[1] !== undefined &&
          dotParts[1] !== "" &&
          dotParts[2] !== undefined &&
          dotParts[2] !== ""
        ? `${dotParts[0]}.${dotParts[1]}`
        : undefined;
  const candidateCol =
    dotParts.length === 2
      ? dotParts[1]
      : dotParts.length === 3
        ? dotParts[2]
        : undefined;
  if (candidateTable !== undefined && candidateCol !== undefined) {
    return { candidateTable, candidateCol };
  }
  return undefined;
}

async function resolveFtsTableOrQualifiedColumn(
  adapter: SqliteAdapter,
  rawTable: string,
  rawSchema: string | undefined,
  allowSwappedPositional = false,
): Promise<{
  resolved: { schema: string; table: string; displayTable: string };
  createSql: string;
  derivedColumn?: string;
}> {
  try {
    const resolved = await resolveFtsTableTarget(
      adapter,
      rawTable,
      rawSchema,
      allowSwappedPositional,
    );
    const createSql = await verifyFts5Table(
      adapter,
      resolved.displayTable,
      resolved,
    );
    return { resolved, createSql };
  } catch (err: unknown) {
    if (err instanceof ResourceNotFoundError) {
      const splitTable = splitQualifiedTableColumn(rawTable);
      if (splitTable !== undefined) {
        const resolved = await resolveFtsTableTarget(
          adapter,
          splitTable.candidateTable,
          rawSchema,
          allowSwappedPositional,
        );
        const createSql = await verifyFts5Table(
          adapter,
          resolved.displayTable,
          resolved,
        );
        return {
          resolved,
          createSql,
          derivedColumn: splitTable.candidateCol,
        };
      }
      if (allowSwappedPositional && rawSchema !== undefined) {
        const splitSchemaAsTable = splitQualifiedTableColumn(rawSchema);
        if (splitSchemaAsTable !== undefined) {
          const resolved = await resolveFtsTableTarget(
            adapter,
            splitSchemaAsTable.candidateTable,
            rawTable,
            true,
          );
          const createSql = await verifyFts5Table(
            adapter,
            resolved.displayTable,
            resolved,
          );
          return {
            resolved,
            createSql,
            derivedColumn: splitSchemaAsTable.candidateCol,
          };
        }
      }
    }
    throw err;
  }
}

function buildFtsSelectColumns(
  includeRowData: boolean,
  validColumns: string[],
): string {
  const rowidSelect =
    "CASE WHEN typeof(rowid) = 'integer' AND (rowid > 9007199254740991 OR rowid < -9007199254740991) THEN CAST(rowid AS TEXT) ELSE rowid END AS rowid";
  if (!includeRowData) {
    return rowidSelect;
  }
  if (validColumns.length === 0) {
    return `${rowidSelect}, *`;
  }
  const colSelects = validColumns.map((col) => {
    const qCol = quoteSingleIdentifier(col);
    return `CASE WHEN typeof(${qCol}) = 'integer' AND (${qCol} > 9007199254740991 OR ${qCol} < -9007199254740991) THEN CAST(${qCol} AS TEXT) ELSE ${qCol} END AS ${qCol}`;
  });
  return `${rowidSelect}, ${colSelects.join(", ")}`;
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
    handler: async (params: unknown, _context: RequestContext) => {
      let rawTableName = "";
      let createSql = "";
      try {
        let input: ReturnType<typeof FtsSearchSchema.parse>;
        try {
          input = FtsSearchSchema.parse(params);
        } catch (parseErr: unknown) {
          if (
            isPlainRecord(params) &&
            params["schema"] === undefined &&
            typeof params["table"] === "string" &&
            typeof params["query"] === "string" &&
            typeof params["columns"] === "string"
          ) {
            try {
              await resolveFtsTableTarget(
                adapter,
                params["query"],
                params["table"],
                true,
              );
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
            input = FtsSearchSchema.parse(shifted);
          } else {
            throw parseErr;
          }
        }
        rawTableName = input.table;
        const queryParams: unknown[] = [];

        // Upfront FTS5 availability check
        if (!isFts5Available(adapter)) {
          throwFts5UnavailableError();
        }

        // Validate FTS table name and existence (with optional schema parameter)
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
          // Support attached-DB 3-arg positional call: ftsSearch("attached_db", "fts_tbl", "query")
          // where Code Mode mapped (schema, table, query) -> (table, query, columns: query)
          const rawColsParam =
            isPlainRecord(params) && typeof params["columns"] === "string"
              ? params["columns"]
              : input.columns?.length === 1 &&
                  typeof input.columns[0] === "string"
                ? input.columns[0]
                : undefined;
          if (
            input.schema === undefined &&
            rawColsParam !== undefined &&
            rawColsParam.trim() !== ""
          ) {
            try {
              const shiftedRes = await resolveFtsTableOrQualifiedColumn(
                adapter,
                input.query,
                input.table,
                true,
              );
              const shiftedInput = FtsSearchSchema.parse({
                ...input,
                schema: shiftedRes.resolved.schema,
                table: shiftedRes.resolved.table,
                query: rawColsParam,
                columns:
                  shiftedRes.derivedColumn !== undefined
                    ? [shiftedRes.derivedColumn]
                    : undefined,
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
            err instanceof ResourceNotFoundError &&
            input.columns === undefined &&
            (input.table.includes(".") || (input.schema?.includes(".") ?? false))
          ) {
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
        rawTableName = resolved.displayTable;
        let safeTableBaseName = quoteSingleIdentifier(resolved.table);
        let safeTable = resolved.schema
          ? `${quoteSingleIdentifier(resolved.schema)}.${safeTableBaseName}`
          : safeTableBaseName;

        // Fetch valid columns from FTS table schema once
        const pragmaSchemaValid = resolved.schema
          ? `${quoteSingleIdentifier(resolved.schema)}.`
          : "";
        const pragmaQueryValidCols = `PRAGMA ${pragmaSchemaValid}table_info(${safeTableBaseName})`;
        const colResultValidCols = await adapter.executeReadQuery(
          pragmaQueryValidCols,
          [],
        );
        let allCols = (colResultValidCols.rows ?? []).map((r, i) => ({
          name: String(r["name"]),
          index: i,
        }));
        let validColumnsSearch = allCols.map((c) => c.name);

        // Validate and resolve columns if specified
        let canonicalColumns: string[] | undefined;
        if (input.columns?.length === 1 && input.schema === undefined) {
          const dbList = await adapter.executeReadQuery("PRAGMA database_list");
          const cleanSecond = input.query
            .trim()
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
            .toLowerCase();
          const isSecondKnownSchema = (dbList.rows ?? []).some((r) => {
            const s =
              typeof r["name"] === "string" ? r["name"].toLowerCase() : "";
            return s !== "" && s === cleanSecond;
          });
          if (isSecondKnownSchema) {
            try {
              const swappedRes = await resolveFtsTableOrQualifiedColumn(
                adapter,
                input.table,
                input.query,
                true,
              );
              const swappedSafeBase = quoteSingleIdentifier(
                swappedRes.resolved.table,
              );
              const swappedPragmaSchema = swappedRes.resolved.schema
                ? `${quoteSingleIdentifier(swappedRes.resolved.schema)}.`
                : "";
              const swappedColRes = await adapter.executeReadQuery(
                `PRAGMA ${swappedPragmaSchema}table_info(${swappedSafeBase})`,
                [],
              );
              allCols = (swappedColRes.rows ?? []).map((r, i) => ({
                name: String(r["name"]),
                index: i,
              }));
              validColumnsSearch = allCols.map((c) => c.name);
              input.schema = swappedRes.resolved.schema;
              input.table = swappedRes.resolved.table;
              input.query = input.columns[0] ?? input.query;
              input.columns =
                swappedRes.derivedColumn !== undefined
                  ? [swappedRes.derivedColumn]
                  : undefined;
              resolved = swappedRes.resolved;
              rawTableName = resolved.displayTable;
              createSql = swappedRes.createSql;
              safeTableBaseName = swappedSafeBase;
              safeTable = resolved.schema
                ? `${quoteSingleIdentifier(resolved.schema)}.${safeTableBaseName}`
                : safeTableBaseName;
            } catch {
              // Keep original resolution if swapped schema does not have FTS5 table
            }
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
            if (
              isFtsAllColumnsWildcard(
                col,
                validColumnsSearch,
                resolved.table,
                effectiveTableSchema,
              )
            ) {
              hasWildcardAll = true;
            } else {
              try {
                resolvedCols.push(
                  resolveFtsColumn(
                    col,
                    validColumnsSearch,
                    resolved.table,
                    effectiveTableSchema,
                  ).bareCol,
                );
              } catch (colErr: unknown) {
                if (
                  colErr instanceof ResourceNotFoundError &&
                  input.schema === undefined &&
                  input.columns.length === 1
                ) {
                  let swappedResolved: {
                    schema: string;
                    table: string;
                    displayTable: string;
                  };
                  try {
                    swappedResolved = await resolveFtsTableTarget(
                      adapter,
                      input.table,
                      input.query,
                    );
                  } catch {
                    throw colErr;
                  }
                  const swappedCreateSql = await verifyFts5Table(
                    adapter,
                    swappedResolved.displayTable,
                    swappedResolved,
                  );
                  const swappedSafeBase = quoteSingleIdentifier(
                    swappedResolved.table,
                  );
                  const swappedPragmaSchema = swappedResolved.schema
                    ? `${quoteSingleIdentifier(swappedResolved.schema)}.`
                    : "";
                  const swappedColRes = await adapter.executeReadQuery(
                    `PRAGMA ${swappedPragmaSchema}table_info(${swappedSafeBase})`,
                    [],
                  );
                  allCols = (swappedColRes.rows ?? []).map((r, i) => ({
                    name: String(r["name"]),
                    index: i,
                  }));
                  validColumnsSearch = allCols.map((c) => c.name);
                  input.schema = swappedResolved.schema;
                  input.table = swappedResolved.table;
                  input.query = col;
                  input.columns = undefined;
                  resolved = swappedResolved;
                  rawTableName = resolved.displayTable;
                  createSql = swappedCreateSql;
                  safeTableBaseName = swappedSafeBase;
                  safeTable = resolved.schema
                    ? `${quoteSingleIdentifier(resolved.schema)}.${safeTableBaseName}`
                    : safeTableBaseName;
                  effectiveTableSchema = resolved.schema || "main";
                  break;
                }
                throw colErr;
              }
            }
          }
          if (!hasWildcardAll && input.columns !== undefined) {
            canonicalColumns = resolvedCols;
            if (
              input.query.trim() !== "*" &&
              /\bdetail\s*=\s*['"]?none['"]?(?:\s*,|\s*\))/i.test(createSql)
            ) {
              throw new ValidationError(
                `FTS5 column queries are not supported on table '${resolved.displayTable}' because it was created with detail=none`,
                "VALIDATION_ERROR",
                {
                  suggestion:
                    "Omit the 'columns' filter or recreate the FTS5 table with detail='full' or detail='column'.",
                },
              );
            }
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

        let selectClause = buildFtsSelectColumns(
          input.includeRowData,
          validColumnsSearch,
        );
        const isColumnSizeZero =
          /\bcolumnsize\s*=\s*['"]?0['"]?(?:\s*,|\s*\))/i.test(createSql);
        if (input.highlight) {
          selectClause += isColumnSizeZero
            ? `, NULL as snippet`
            : `, snippet(${safeTableBaseName}, -1, '<b>', '</b>', '...', 15) as snippet`;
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
          if (result.rows) {
            for (const row of result.rows) {
              sanitizeCleanRow(row);
            }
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
            selectClause += `, highlight(${safeTableBaseName}, ${col.index}, '\x02', '\x03') as __mcp_facet_${col.index}__`;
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
              const val = row[`__mcp_facet_${col.index}__`];
              if (typeof val === "string" && val.includes("\x02")) {
                facets[col.name] = (facets[col.name] ?? 0) + 1;
              }
              // Clean up the facet column from the final output
              Reflect.deleteProperty(row, `__mcp_facet_${col.index}__`);
            }
          }
        }

        if (result.rows) {
          for (const row of result.rows) {
            sanitizeCleanRow(row);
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
        return formatHandlerError(
          await handleFtsQueryError(error, adapter, rawTableName, createSql),
        );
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
      let rawTableName = "";
      let createSql = "";
      try {
        // Support attached-DB 3-arg positional call: ftsMatchInfo("attached_db", "fts_tbl", "query")
        // or swapped 3-arg positional call: ftsMatchInfo("fts_tbl", "main", "query")
        // where Code Mode mapped (schema, table, query) -> (table, query, format: query)
        let effectiveParams: unknown = params;
        if (
          isPlainRecord(params) &&
          params["schema"] === undefined &&
          typeof params["table"] === "string" &&
          typeof params["query"] === "string" &&
          typeof params["format"] === "string" &&
          params["format"].trim() !== ""
        ) {
          const isValidFormatKeyword = /^(?:bm25|rank|summary|raw)$/i.test(
            params["format"].trim().replace(/^["'`]|["'`]$/g, "").trim(),
          );
          let shouldAttemptShift = !isValidFormatKeyword;
          if (!shouldAttemptShift) {
            const dbList = await adapter.executeReadQuery("PRAGMA database_list");
            const cleanFirst = params["table"].trim().replace(/^["'`[]|["'`\]]$/g, "").trim().toLowerCase();
            const cleanSecond = params["query"].trim().replace(/^["'`[]|["'`\]]$/g, "").trim().toLowerCase();
            shouldAttemptShift = (dbList.rows ?? []).some((r) => {
              const s = typeof r["name"] === "string" ? r["name"].toLowerCase() : "";
              return s !== "" && (s === cleanFirst || s === cleanSecond);
            });
          }
          if (shouldAttemptShift) {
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
                query: params["format"],
                ...(shiftedRes.derivedColumn !== undefined
                  ? { columns: [shiftedRes.derivedColumn] }
                  : {}),
              };
              Reflect.deleteProperty(shifted, "format");
              effectiveParams = shifted;
            } catch {
              // Keep original params so normal validation error is reported
            }
          }
        }

        const input = FtsMatchInfoSchema.parse(effectiveParams);
        rawTableName = input.table;
        const queryParams: unknown[] = [];

        // Upfront FTS5 availability check
        if (!isFts5Available(adapter)) {
          throwFts5UnavailableError();
        }

        // Validate FTS table name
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
          if (
            input.schema === undefined &&
            isPlainRecord(effectiveParams) &&
            typeof effectiveParams["format"] === "string" &&
            effectiveParams["format"].trim() !== ""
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
              input.query = effectiveParams["format"];
              input.format = "bm25";
              if (shiftedRes.derivedColumn !== undefined) {
                input.columns = [shiftedRes.derivedColumn];
              }
              resolved = shiftedRes.resolved;
              createSql = shiftedRes.createSql;
            } catch {
              throw err;
            }
          } else if (
            err instanceof ResourceNotFoundError &&
            input.columns === undefined &&
            (input.table.includes(".") || (input.schema?.includes(".") ?? false))
          ) {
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
        rawTableName = resolved.displayTable;
        const safeTableBaseName = quoteSingleIdentifier(resolved.table);
        const safeTable = resolved.schema ? `${quoteSingleIdentifier(resolved.schema)}.${safeTableBaseName}` : safeTableBaseName;

        // Fetch valid columns for sanitizeFtsQuery
        const pragmaSchemaValid = resolved.schema ? `${quoteSingleIdentifier(resolved.schema)}.` : "";
        const pragmaQueryValidCols = `PRAGMA ${pragmaSchemaValid}table_info(${safeTableBaseName})`;

        const colResultValidCols = await adapter.executeReadQuery(pragmaQueryValidCols, []);
        const validColumnsSearch = (colResultValidCols.rows ?? []).map((r) => String(r["name"]));

        // Validate and resolve columns if specified
        let canonicalColumns: string[] | undefined;
        if (input.columns) {
          if (input.columns.length === 0) {
            return {
              success: true,
              rowCount: 0,
              results: [],
            };
          }
          const effectiveTableSchema = resolved.schema || "main";
          let hasWildcardAll = false;
          const resolvedCols: string[] = [];
          for (const col of input.columns) {
            if (
              isFtsAllColumnsWildcard(
                col,
                validColumnsSearch,
                resolved.table,
                effectiveTableSchema,
              )
            ) {
              hasWildcardAll = true;
            } else {
              resolvedCols.push(
                resolveFtsColumn(
                  col,
                  validColumnsSearch,
                  resolved.table,
                  effectiveTableSchema,
                ).bareCol,
              );
            }
          }
          if (!hasWildcardAll) {
            canonicalColumns = resolvedCols;
            if (
              input.query.trim() !== "*" &&
              /\bdetail\s*=\s*['"]?none['"]?(?:\s*,|\s*\))/i.test(createSql)
            ) {
              throw new ValidationError(
                `FTS5 column queries are not supported on table '${resolved.displayTable}' because it was created with detail=none`,
                "VALIDATION_ERROR",
                {
                  suggestion:
                    "Omit the 'columns' filter or recreate the FTS5 table with detail='full' or detail='column'.",
                },
              );
            }
          }
        }

        // Validate bm25Weights early (including empty array)
        if (input.bm25Weights !== undefined) {
          if (input.format !== "bm25") {
            throw new ValidationError(
              "bm25Weights can only be used when format is 'bm25'"
            );
          }
          if (input.bm25Weights.length !== validColumnsSearch.length) {
            throw new ValidationError(
              `bm25Weights length (${String(input.bm25Weights.length)}) does not match FTS table columns count (${String(validColumnsSearch.length)})`
            );
          }
        }

        const rankAlias = input.format === "bm25" ? "bm25" : "rank";
        const offset = input.offset ?? 0;
        const offsetClause = offset > 0 ? ` OFFSET ${String(offset)}` : "";
        const selectCols = buildFtsSelectColumns(
          input.includeRowData,
          validColumnsSearch,
        );

        // Handle wildcard/list-all query - skip MATCH and return all rows with 0 score
        if (input.query.trim() === "*") {
          const sql = `SELECT ${selectCols}, 0 as ${rankAlias} FROM ${safeTable} ORDER BY rowid LIMIT ${String(input.limit)}${offsetClause}`;
          const result = await adapter.executeReadQuery(sql, queryParams);
          if (result.rows) {
            for (const row of result.rows) {
              sanitizeCleanRow(row);
            }
          }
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
        let matchExpr = `${safeTableBaseName} MATCH '${queryEscaped}'`;
        if (canonicalColumns && canonicalColumns.length > 0) {
          const sanitizedColumns = canonicalColumns.map((c) =>
            quoteSingleIdentifier(c).replace(/'/g, "''"),
          );
          const colFilter = sanitizedColumns
            .map((c) => `${c}:(${queryEscaped})`)
            .join(" OR ");
          matchExpr = `${safeTableBaseName} MATCH '${colFilter}'`;
        }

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

        const sql = `SELECT ${selectCols}, ${rankExpr} as ${rankAlias} FROM ${safeTable} WHERE ${matchExpr} ORDER BY ${rankExpr} LIMIT ${String(input.limit)}${offsetClause}`;
        const result = await adapter.executeReadQuery(sql, queryParams);
        if (result.rows) {
          for (const row of result.rows) {
            sanitizeCleanRow(row);
          }
        }

        return {
          success: true,
          rowCount: result.rows?.length ?? 0,
          results: result.rows,
        };
      } catch (error: unknown) {
        if (isFts5UnavailableError(error)) {
          return formatHandlerError(createFts5UnavailableError());
        }
        return formatHandlerError(
          await handleFtsQueryError(error, adapter, rawTableName, createSql),
        );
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
      let rawTableName = "";
      let createSql = "";
      try {
        let input: ReturnType<typeof FtsHeadlineSchema.parse>;
        try {
          input = FtsHeadlineSchema.parse(params);
        } catch (parseErr: unknown) {
          if (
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
              input = FtsHeadlineSchema.parse(shifted);
            } catch {
              throw parseErr;
            }
          } else {
            throw parseErr;
          }
        }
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
            input.schema === undefined &&
            typeof input.column === "string" &&
            input.column.trim() !== ""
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
              input.query = input.column;
              if (
                isPlainRecord(params) &&
                typeof params["startSel"] === "string" &&
                params["stopSel"] === undefined
              ) {
                input.column = params["startSel"];
                input.startSel = "<b>";
              } else if (shiftedRes.derivedColumn !== undefined) {
                input.column = shiftedRes.derivedColumn;
              } else {
                input.column = undefined;
              }
              resolved = shiftedRes.resolved;
              createSql = shiftedRes.createSql;
            } catch {
              throw err;
            }
          } else if (
            err instanceof ResourceNotFoundError &&
            input.column === undefined &&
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
              input.column = derivedRes.derivedColumn;
              resolved = derivedRes.resolved;
              createSql = derivedRes.createSql;
            } catch {
              throw err;
            }
          } else {
            throw err;
          }
        }
        rawTableName = resolved.displayTable;
        let safeTableBaseName = quoteSingleIdentifier(resolved.table);
        let safeTable = resolved.schema
          ? `${quoteSingleIdentifier(resolved.schema)}.${safeTableBaseName}`
          : safeTableBaseName;

        // Fetch valid columns for sanitizeFtsQuery
        const pragmaSchemaValid = resolved.schema
          ? `${quoteSingleIdentifier(resolved.schema)}.`
          : "";
        const pragmaQueryValidCols = `PRAGMA ${pragmaSchemaValid}table_info(${safeTableBaseName})`;
        const colResultValidCols = await adapter.executeReadQuery(
          pragmaQueryValidCols,
          [],
        );
        let validColumnsSearch = (colResultValidCols.rows ?? []).map((r) =>
          String(r["name"]),
        );

        // Determine column index for highlight/snippet (default: 0, or '*' / 'table.*' for all-columns default)
        let columnIndex = 0;
        let snippetColumnIndex = -1;
        if (input.column !== undefined && input.schema === undefined) {
          const dbList = await adapter.executeReadQuery("PRAGMA database_list");
          const cleanSecond = input.query
            .trim()
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
            .toLowerCase();
          const isSecondKnownSchema = (dbList.rows ?? []).some((r) => {
            const s =
              typeof r["name"] === "string" ? r["name"].toLowerCase() : "";
            return s !== "" && s === cleanSecond;
          });
          if (isSecondKnownSchema) {
            try {
              const swappedRes = await resolveFtsTableOrQualifiedColumn(
                adapter,
                input.table,
                input.query,
                true,
              );
              const swappedSafeBase = quoteSingleIdentifier(
                swappedRes.resolved.table,
              );
              const swappedPragmaSchema = swappedRes.resolved.schema
                ? `${quoteSingleIdentifier(swappedRes.resolved.schema)}.`
                : "";
              const swappedColRes = await adapter.executeReadQuery(
                `PRAGMA ${swappedPragmaSchema}table_info(${swappedSafeBase})`,
                [],
              );
              validColumnsSearch = (swappedColRes.rows ?? []).map((r) =>
                String(r["name"]),
              );
              input.schema = swappedRes.resolved.schema;
              input.table = swappedRes.resolved.table;
              input.query = input.column;
              resolved = swappedRes.resolved;
              rawTableName = resolved.displayTable;
              createSql = swappedRes.createSql;
              safeTableBaseName = swappedSafeBase;
              safeTable = resolved.schema
                ? `${quoteSingleIdentifier(resolved.schema)}.${safeTableBaseName}`
                : safeTableBaseName;
              if (
                isPlainRecord(params) &&
                typeof params["startSel"] === "string" &&
                params["stopSel"] === undefined
              ) {
                input.column = params["startSel"];
                input.startSel = "<b>";
              } else if (swappedRes.derivedColumn !== undefined) {
                input.column = swappedRes.derivedColumn;
              } else {
                input.column = undefined;
              }
            } catch {
              // Keep original resolution if swapped schema does not have FTS5 table
            }
          }
        }
        if (
          input.column &&
          !isFtsAllColumnsWildcard(
            input.column,
            validColumnsSearch,
            resolved.table,
            resolved.schema || "main",
          )
        ) {
          try {
            const resolvedCol = resolveFtsColumn(
              input.column,
              validColumnsSearch,
              resolved.table,
              resolved.schema || "main",
            );
            columnIndex = resolvedCol.colIdx;
            snippetColumnIndex = resolvedCol.colIdx;
          } catch (colErr: unknown) {
            if (
              colErr instanceof ResourceNotFoundError &&
              input.schema === undefined
            ) {
              let swappedRes: Awaited<
                ReturnType<typeof resolveFtsTableOrQualifiedColumn>
              >;
              try {
                swappedRes = await resolveFtsTableOrQualifiedColumn(
                  adapter,
                  input.table,
                  input.query,
                  true,
                );
              } catch {
                throw colErr;
              }
              const swappedSafeBase = quoteSingleIdentifier(
                swappedRes.resolved.table,
              );
              const swappedPragmaSchema = swappedRes.resolved.schema
                ? `${quoteSingleIdentifier(swappedRes.resolved.schema)}.`
                : "";
              const swappedColRes = await adapter.executeReadQuery(
                `PRAGMA ${swappedPragmaSchema}table_info(${swappedSafeBase})`,
                [],
              );
              validColumnsSearch = (swappedColRes.rows ?? []).map((r) =>
                String(r["name"]),
              );
              input.schema = swappedRes.resolved.schema;
              input.table = swappedRes.resolved.table;
              input.query = input.column;
              resolved = swappedRes.resolved;
              rawTableName = resolved.displayTable;
              createSql = swappedRes.createSql;
              safeTableBaseName = swappedSafeBase;
              safeTable = resolved.schema
                ? `${quoteSingleIdentifier(resolved.schema)}.${safeTableBaseName}`
                : safeTableBaseName;
              if (
                isPlainRecord(params) &&
                typeof params["startSel"] === "string" &&
                params["stopSel"] === undefined
              ) {
                input.column = params["startSel"];
                input.startSel = "<b>";
                if (
                  !isFtsAllColumnsWildcard(
                    input.column,
                    validColumnsSearch,
                    resolved.table,
                    resolved.schema || "main",
                  )
                ) {
                  const resolvedCol = resolveFtsColumn(
                    input.column,
                    validColumnsSearch,
                    resolved.table,
                    resolved.schema || "main",
                  );
                  columnIndex = resolvedCol.colIdx;
                  snippetColumnIndex = resolvedCol.colIdx;
                }
              } else if (swappedRes.derivedColumn !== undefined) {
                input.column = swappedRes.derivedColumn;
                if (
                  !isFtsAllColumnsWildcard(
                    input.column,
                    validColumnsSearch,
                    resolved.table,
                    resolved.schema || "main",
                  )
                ) {
                  const resolvedCol = resolveFtsColumn(
                    input.column,
                    validColumnsSearch,
                    resolved.table,
                    resolved.schema || "main",
                  );
                  columnIndex = resolvedCol.colIdx;
                  snippetColumnIndex = resolvedCol.colIdx;
                }
              } else {
                input.column = undefined;
              }
            } else {
              throw colErr;
            }
          }
        }

        // Escape single quotes in query
        const sanitizedQuery = sanitizeFtsQuery(input.query, validColumnsSearch);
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
          validColumnsSearch,
        );

        // Build SELECT with highlight() and snippet()
        // When columnsize=0 (contentless FTS5 without docsize shadow table), SQLite's snippet()
        // throws SQLITE_CORRUPT_VTAB ('database disk image is malformed'); return NULL instead.
        const isColumnSizeZero =
          /\bcolumnsize\s*=\s*['"]?0['"]?(?:\s*,|\s*\))/i.test(createSql);
        const highlightExpr = `highlight(${safeTableBaseName}, ${String(columnIndex)}, '${startSel}', '${stopSel}')`;
        const snippetExpr = isColumnSizeZero
          ? "NULL"
          : `snippet(${safeTableBaseName}, ${String(snippetColumnIndex)}, '${startSel}', '${stopSel}', '...', ${String(input.snippetWords)})`;
        const selectCols = `${baseCols}, ${highlightExpr} as headline, ${snippetExpr} as snippet, rank`;

        // Handle wildcard query — return all rows without MATCH
        if (input.query.trim() === "*") {
          const wildcardSelect = `${baseCols}, NULL as headline, NULL as snippet, NULL as rank`;
          const sql = `SELECT ${wildcardSelect} FROM ${safeTable} ORDER BY rowid LIMIT ${String(input.limit)}${offsetClause}`;
          const result = await adapter.executeReadQuery(sql, queryParams);
          if (result.rows) {
            for (const row of result.rows) {
              sanitizeCleanRow(row);
            }
          }
          return {
            success: true,
            rowCount: result.rows?.length ?? 0,
            results: result.rows,
          };
        }

        const sql = `SELECT ${selectCols} FROM ${safeTable} WHERE ${safeTableBaseName} MATCH '${queryEscaped}' ORDER BY rank LIMIT ${String(input.limit)}${offsetClause}`;

        const result = await adapter.executeReadQuery(sql, queryParams);
        if (result.rows) {
          for (const row of result.rows) {
            sanitizeCleanRow(row);
          }
        }

        return {
          success: true,
          rowCount: result.rows?.length ?? 0,
          results: result.rows,
        };
      } catch (error: unknown) {
        if (isFts5UnavailableError(error)) {
          return formatHandlerError(createFts5UnavailableError());
        }
        return formatHandlerError(
          await handleFtsQueryError(error, adapter, rawTableName, createSql),
        );
      }
    },
  };
}
