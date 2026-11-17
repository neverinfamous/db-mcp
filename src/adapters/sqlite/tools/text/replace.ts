import {
  validateTableExists,
  resolveTextTableTarget,
  getTableColumnSet,
  formatRegexTable,
  resolveBareColumnName,
  buildRegexWhereClause,
} from "./helpers.js";
import { isJsonbSupported } from "../../json-utils.js";
import { validateColumnExists } from "../column-validation.js";

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { write } from "../../../../utils/annotations.js";
import {
  quoteSingleIdentifier,
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import {
  formatHandlerError,
  ValidationError,
  ConflictError,
} from "../../../../utils/errors/index.js";
import {
  RegexReplaceOutputSchema,
  TextReplaceCodeModeValidationSchema,
  TextReplaceSchema,
  TextReplaceValidationSchema,
  extractDirectReplaceTrimDottedContext,
} from "../../schemas/text.js";
import { resolveDirectSingleColumnTarget } from "./regex-target.js";

/**
 * Replace text in column
 */
export function createTextReplaceTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_text_replace",
    description: "Replace text in a column using SQLite replace() function.",
    group: "text",
    inputSchema: TextReplaceSchema,
    outputSchema: RegexReplaceOutputSchema,
    requiredScopes: ["write"],
    annotations: write("Text Replace"),
    handler: async (params: unknown, context: RequestContext) => {
      try {
        const isCodeMode = context.isCodeMode === true;
        const input = isCodeMode
          ? TextReplaceCodeModeValidationSchema.parse(params)
          : TextReplaceValidationSchema.parse(params);
        const queryParams: unknown[] = [];

        let tableStr = input.table;
        let columnStr = input.column;
        let searchStr = input.search;
        let replaceStr = input.replacement;
        let expectedVersion = input.expectedVersion;

        let tableCheck: Awaited<ReturnType<typeof validateTableExists>>;
        let resolvedCol: string;

        if (!isCodeMode) {
          const resolved = await resolveDirectSingleColumnTarget(
            adapter,
            params,
            {
              table: tableStr,
              column: columnStr,
              schema: input.schema,
            },
            extractDirectReplaceTrimDottedContext,
            false,
          );
          tableStr = resolved.table;
          columnStr = resolved.column;
          tableCheck = resolved.tableCheck;
          resolvedCol = resolved.resolvedCol;
        } else {
          // Validate and quote identifiers, then verify target column exists in table schema
          const resolvedTarget = {
            table: tableStr,
            column: columnStr,
            schema: input.schema,
          };
          try {
            tableCheck = await resolveTextTableTarget(adapter, resolvedTarget);
            tableStr = resolvedTarget.table;
            columnStr = resolvedTarget.column;
          } catch (err: unknown) {
            // [INVARIANT] Explicit `schema` forbids 5-arg positional fallback so
            // unknown schemas surface DATABASE_NOT_FOUND rather than TABLE_NOT_FOUND.
            if (input.schema !== undefined) {
              throw err;
            }
            let parsedTbl: ReturnType<typeof parseTableReference> | undefined;
            try {
              parsedTbl = parseTableReference(tableStr);
              if (
                parsedTbl.schema === undefined &&
                unquoteIdentifier(tableStr.trim()) !== tableStr.trim()
              ) {
                const innerTbl = parseTableReference(
                  unquoteIdentifier(tableStr.trim()),
                );
                if (innerTbl.schema !== undefined && innerTbl.schema !== "") {
                  parsedTbl = innerTbl;
                }
              }
            } catch {
              // Ignore parse error and rethrow original validation error
            }
            const cleanedVer = replaceStr
              .trim()
              .replace(/^["'`]+|["'`]+$/g, "")
              .trim();
            if (
              parsedTbl?.schema !== undefined &&
              expectedVersion === undefined &&
              /^[+-]?\d+$/.test(cleanedVer) &&
              Number.isSafeInteger(Number(cleanedVer))
            ) {
              try {
                const fallbackCheck = await validateTableExists(
                  adapter,
                  parsedTbl.schema,
                );
                expectedVersion = Number(cleanedVer);
                replaceStr = searchStr;
                searchStr = columnStr;
                columnStr = parsedTbl.table;
                tableStr = parsedTbl.schema;
                tableCheck = fallbackCheck;
              } catch {
                const innerCol = parseTableReference(parsedTbl.table);
                if (
                  innerCol.schema !== undefined &&
                  innerCol.schema !== "" &&
                  innerCol.table !== ""
                ) {
                  try {
                    const threePartTbl = `${quoteSingleIdentifier(parsedTbl.schema)}.${quoteSingleIdentifier(innerCol.schema)}`;
                    const fallback3Check = await validateTableExists(
                      adapter,
                      threePartTbl,
                    );
                    expectedVersion = Number(cleanedVer);
                    replaceStr = searchStr;
                    searchStr = columnStr;
                    columnStr = innerCol.table;
                    tableStr = threePartTbl;
                    tableCheck = fallback3Check;
                  } catch {
                    throw err;
                  }
                } else {
                  throw err;
                }
              }
            } else {
              throw err;
            }
          }
          resolvedCol = await validateColumnExists(
            adapter,
            tableStr,
            columnStr,
          );
        }

        if (tableCheck.table.toLowerCase().startsWith("sqlite_")) {
          throw new ValidationError("Cannot modify system tables");
        }

        const table = formatRegexTable(tableStr, tableCheck);
        const existingColumns = await getTableColumnSet(adapter, tableCheck);
        const colName = resolveBareColumnName(
          resolvedCol,
          tableCheck.table,
          existingColumns,
          tableCheck.schema,
        );

        if (colName.toLowerCase() === "_version") {
          throw new ValidationError(
            "Cannot directly modify the '_version' column. It is managed automatically by optimistic concurrency control.",
          );
        }

        const hasVersionCol = existingColumns.has("_version");
        if (hasVersionCol && expectedVersion === undefined) {
          throw new ConflictError(
            `expectedVersion is required when updating versioned table '${tableStr}'`,
            "CONFLICT_ERROR",
            {
              conflictType: "missing_expected_version",
              suggestion:
                "Use sqlite_check_version to get the current version, then include expectedVersion in your request.",
            },
          );
        }
        if (!hasVersionCol && expectedVersion !== undefined) {
          throw new ValidationError(
            `expectedVersion was provided, but table '${tableStr}' is not versioned (missing _version column)`,
          );
        }

        const column = quoteSingleIdentifier(colName);
        const { whereSql, whereParams } = await buildRegexWhereClause(
          adapter,
          tableStr,
          table,
          tableCheck.table,
          input,
          existingColumns,
        );

        const jsonbSupported = isJsonbSupported();
        const isJsonbBlobExpr = `typeof(${column}) = 'blob' AND COALESCE(json_valid(${column}, 8), 0) = 1`;
        const valExpr = jsonbSupported
          ? `CASE WHEN ${isJsonbBlobExpr} THEN json(${column}) ELSE ${column} END`
          : column;
        const setExpr = jsonbSupported
          ? `CASE WHEN ${isJsonbBlobExpr} THEN CASE WHEN COALESCE(json_valid(replace(json(${column}), ?, ?), 1), 0) = 1 THEN jsonb(replace(json(${column}), ?, ?)) ELSE replace(json(${column}), ?, ?) END ELSE replace(${column}, ?, ?) END`
          : `replace(${column}, ?, ?)`;
        const versionUpdate =
          expectedVersion !== undefined ? ", _version = _version + 1" : "";

        let sql = `UPDATE ${table} SET ${column} = ${setExpr}${versionUpdate}`;
        if (jsonbSupported) {
          queryParams.push(
            searchStr,
            replaceStr,
            searchStr,
            replaceStr,
            searchStr,
            replaceStr,
            searchStr,
            replaceStr,
          );
        } else {
          queryParams.push(searchStr, replaceStr);
        }

        const whereParts: string[] = [];
        if (whereSql !== "") {
          whereParts.push(`(${whereSql})`);
          queryParams.push(...whereParams);
        }
        if (expectedVersion !== undefined) {
          whereParts.push(`typeof(_version) = 'integer' AND _version = ?`);
          queryParams.push(expectedVersion);
          const notExistsWhere =
            whereSql !== ""
              ? `(${whereSql}) AND (_version IS NULL OR typeof(_version) != 'integer' OR _version != ?)`
              : `(_version IS NULL OR typeof(_version) != 'integer' OR _version != ?)`;
          whereParts.push(
            `NOT EXISTS (SELECT 1 FROM ${table} WHERE ${notExistsWhere})`,
          );
          if (whereSql !== "") {
            queryParams.push(...whereParams);
          }
          queryParams.push(expectedVersion);
        }
        whereParts.push(`instr(${valExpr}, ?) > 0`);
        queryParams.push(searchStr);

        sql += ` WHERE ${whereParts.join(" AND ")}`;

        const result = await adapter.executeWriteQuery(sql, queryParams);

        if (result.rowsAffected === 0 && expectedVersion !== undefined) {
          const checkSql =
            whereSql !== ""
              ? `SELECT _version, typeof(_version) AS vtype FROM ${table} WHERE ${whereSql}`
              : `SELECT _version, typeof(_version) AS vtype FROM ${table}`;
          const checkRes = await adapter.executeReadQuery(
            checkSql,
            whereSql !== "" ? whereParams : [],
          );
          const matchedRows = checkRes.rows ?? [];
          const hasConflictOrNotFound =
            matchedRows.length === 0 ||
            matchedRows.some(
              (r) =>
                r["vtype"] !== "integer" ||
                Number(r["_version"]) !== expectedVersion,
            );
          if (hasConflictOrNotFound) {
            throw new ConflictError(
              `Version conflict or row not found. expectedVersion ${String(expectedVersion)} was provided but no matching row with that version exists.`,
              "CONFLICT_ERROR",
              {
                conflictType: "version_mismatch_or_not_found",
                suggestion: "Verify the row exists and the version matches.",
              },
            );
          }
        }

        return {
          success: true,
          rowsAffected: result.rowsAffected,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
