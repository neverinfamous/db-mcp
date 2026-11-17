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
  FtsMatchInfoCodeModeValidationSchema,
  FtsSearchOutputSchema,
} from "../../schemas/fts.js";
import { unwrapFtsMatchInfoCodeModeContainer } from "../../schemas/fts/match-info-unwrap.js";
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
import {
  recoverPositionalFtsMatchInfoFailure,
  shiftPositionalFtsMatchInfoParams,
} from "./fts-match-headline-helpers.js";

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
    handler: async (params: unknown, context: RequestContext) => {
      let rawTableName = "";
      let createSql = "";
      let resolvedTarget: { schema: string; table: string } | undefined;
      try {
        const isCodeMode = context.isCodeMode === true;
        const validationSchema = isCodeMode
          ? FtsMatchInfoCodeModeValidationSchema
          : FtsMatchInfoValidationSchema;
        const isPositionalFts =
          isCodeMode && isPositionalFtsMatchOrHeadlineInput(params);

        let effectiveParams: unknown = params ?? {};
        if (isPositionalFts) {
          if (!isPlainRecord(effectiveParams)) {
            effectiveParams = unwrapFtsMatchInfoCodeModeContainer(effectiveParams);
          }
          effectiveParams = await shiftPositionalFtsMatchInfoParams(
            adapter,
            effectiveParams,
          );
        }

        let input = validationSchema.parse(effectiveParams);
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
            isCodeMode,
          );
          createSql = await verifyFts5Table(
            adapter,
            resolved.displayTable,
            resolved,
          );
        } catch (err: unknown) {
          if (isPositionalFts) {
            const recovered = await recoverPositionalFtsMatchInfoFailure(
              adapter,
              effectiveParams,
              input,
              (val) => validationSchema.parse(val),
              err,
            );
            input = recovered.input;
            resolved = recovered.resolved;
            createSql = recovered.createSql;
          } else if (
            isCodeMode &&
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
        const safeTable = resolved.schema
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
        const validColumnsSearch = (colResultValidCols.rows ?? []).map((r) =>
          String(r["name"]),
        );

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
              "bm25Weights can only be used when format is 'bm25'",
            );
          }
          if (input.bm25Weights.length !== validColumnsSearch.length) {
            throw new ValidationError(
              `bm25Weights length (${String(input.bm25Weights.length)}) does not match FTS table columns count (${String(validColumnsSearch.length)})`,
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
