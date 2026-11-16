/**
 * FTS5 Match Info Tool
 *
 * Retrieves FTS5 match ranking information using BM25 or rank.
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
  FtsMatchInfoSchema,
  FtsMatchInfoValidationSchema,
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
  isPositionalFtsMatchOrHeadlineInput,
  resolveFtsTableOrQualifiedColumn,
  buildFtsSelectColumns,
} from "./fts-search-helpers.js";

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
      let resolvedTarget: { schema: string; table: string } | undefined;
      try {
        const isPositionalFts = isPositionalFtsMatchOrHeadlineInput(params);
        // Support attached-DB 3-arg positional call: ftsMatchInfo("attached_db", "fts_tbl", "query")
        // or swapped 3-arg positional call: ftsMatchInfo("fts_tbl", "main", "query")
        // where Code Mode mapped (schema, table, query) -> (table, query, format: query)
        let effectiveParams: unknown = params;
        if (
          isPositionalFts &&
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
              if (!isValidFormatKeyword && params["columns"] === undefined) {
                try {
                  const mainRes = await resolveFtsTableOrQualifiedColumn(
                    adapter,
                    params["table"],
                    undefined,
                    false,
                  );
                  const pragmaS = mainRes.resolved.schema
                    ? `${quoteSingleIdentifier(mainRes.resolved.schema)}.`
                    : "";
                  const colRows = await adapter.executeReadQuery(
                    `PRAGMA ${pragmaS}table_info(${quoteSingleIdentifier(mainRes.resolved.table)})`,
                    [],
                  );
                  const validCols = (colRows.rows ?? []).map((r) =>
                    String(r["name"]),
                  );
                  const effS = mainRes.resolved.schema || "main";
                  const rawFmtCol = params["format"];
                  if (
                    isFtsAllColumnsWildcard(
                      rawFmtCol,
                      validCols,
                      mainRes.resolved.table,
                      effS,
                    ) ||
                    resolveFtsColumn(
                      rawFmtCol,
                      validCols,
                      mainRes.resolved.table,
                      effS,
                    ).bareCol !== ""
                  ) {
                    const shiftedCol: Record<string, unknown> = {
                      ...params,
                      schema: mainRes.resolved.schema,
                      table: mainRes.resolved.table,
                      columns:
                        mainRes.derivedColumn !== undefined
                          ? [mainRes.derivedColumn, rawFmtCol]
                          : [rawFmtCol],
                    };
                    Reflect.deleteProperty(shiftedCol, "format");
                    effectiveParams = shiftedCol;
                  }
                } catch {
                  // Keep original params so normal format validation error is reported
                }
              }
            }
          }
        }

        let input = FtsMatchInfoValidationSchema.parse(effectiveParams);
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
          let unshiftedRes:
            | Awaited<ReturnType<typeof resolveFtsTableOrQualifiedColumn>>
            | undefined;
          if (
            isPositionalFts &&
            input.schema !== undefined &&
            isPlainRecord(effectiveParams)
          ) {
            try {
              unshiftedRes = await resolveFtsTableOrQualifiedColumn(
                adapter,
                input.schema,
                undefined,
                false,
              );
            } catch {
              unshiftedRes = undefined;
            }
          }
          if (
            isPositionalFts &&
            unshiftedRes !== undefined &&
            isPlainRecord(effectiveParams)
          ) {
            const thirdArgStr = input.query;
            const pragmaS = unshiftedRes.resolved.schema
              ? `${quoteSingleIdentifier(unshiftedRes.resolved.schema)}.`
              : "";
            const colRows = await adapter.executeReadQuery(
              `PRAGMA ${pragmaS}table_info(${quoteSingleIdentifier(unshiftedRes.resolved.table)})`,
              [],
            );
            const validCols = (colRows.rows ?? []).map((r) => String(r["name"]));
            const effS = unshiftedRes.resolved.schema || "main";
            let isThirdCol = false;
            if (input.columns === undefined) {
              try {
                isThirdCol =
                  isFtsAllColumnsWildcard(
                    thirdArgStr,
                    validCols,
                    unshiftedRes.resolved.table,
                    effS,
                  ) ||
                  resolveFtsColumn(
                    thirdArgStr,
                    validCols,
                    unshiftedRes.resolved.table,
                    effS,
                  ).bareCol !== "";
              } catch {
                isThirdCol = false;
              }
            }
            const shouldTreatThirdAsCol =
              isThirdCol ||
              (effectiveParams["format"] !== undefined &&
                input.columns === undefined &&
                !/^(?:bm25|rank|summary|raw)$/i.test(thirdArgStr.trim()));
            const unshiftedPayload: Record<string, unknown> = {
              ...effectiveParams,
              schema: unshiftedRes.resolved.schema,
              table: unshiftedRes.resolved.table,
              query: input.table,
              ...(shouldTreatThirdAsCol
                ? {
                    columns:
                      unshiftedRes.derivedColumn !== undefined
                        ? [unshiftedRes.derivedColumn, thirdArgStr]
                        : [thirdArgStr],
                  }
                : { format: thirdArgStr }),
            };
            if (
              shouldTreatThirdAsCol &&
              typeof unshiftedPayload["format"] === "string" &&
              !/^(?:bm25|rank)$/i.test(unshiftedPayload["format"].trim())
            ) {
              Reflect.deleteProperty(unshiftedPayload, "format");
            }
            input = FtsMatchInfoValidationSchema.parse(unshiftedPayload);
            resolved = unshiftedRes.resolved;
            createSql = unshiftedRes.createSql;
          } else if (
            isPositionalFts &&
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
        resolvedTarget = { schema: resolved.schema, table: resolved.table };
        const safeTableBaseName = quoteSingleIdentifier(resolved.table);
        const safeTable = resolved.schema ? `${quoteSingleIdentifier(resolved.schema)}.${safeTableBaseName}` : safeTableBaseName;

        // Fetch valid columns for sanitizeFtsQuery
        const pragmaSchemaValid = resolved.schema ? `${quoteSingleIdentifier(resolved.schema)}.` : "";
        const pragmaQueryValidCols = `PRAGMA ${pragmaSchemaValid}table_info(${safeTableBaseName})`;

        const colResultValidCols = await adapter.executeReadQuery(pragmaQueryValidCols, []);
        const validColumnsSearch = (colResultValidCols.rows ?? []).map((r) => String(r["name"]));

        // Validate and resolve columns if specified
        let canonicalColumns: string[] | undefined;
        if (input.columns && input.columns.length > 0) {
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

        if (input.columns?.length === 0) {
          return {
            success: true,
            rowCount: 0,
            results: [],
          };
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
            results: result.rows ?? [],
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
