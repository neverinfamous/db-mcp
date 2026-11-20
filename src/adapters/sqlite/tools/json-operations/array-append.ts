/**
 * JSON Array Append Tool
 *
 * Append a value to a JSON array using json_insert().
 */

import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import { hasForbiddenCoreOwnKeys } from "../../schemas/core/queries-direct-preprocess.js";
import {
  INVALID_JSON_CORE_INPUT,
  JsonSetOutputSchema,
  JsonArrayAppendCodeModeValidationSchema,
  JsonArrayAppendSchema,
  JsonArrayAppendValidationSchema,
  preprocessJsonArrayAppendInput,
  unwrapCleanJsonTupleOrMap,
} from "../../schemas/json.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { write } from "../../../../utils/annotations.js";
import {
  unquoteIdentifier,
  validateJsonPath,
} from "../../../../utils/index.js";
import { validateColumnExists } from "../column-validation.js";
import { isJsonbSupported } from "../../json-utils.js";
import {
  formatHandlerError,
  ValidationError,
  ConflictError,
} from "../../../../utils/errors/index.js";
import { serializeJson } from "../json-helpers/helpers.js";
import {
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "../core/convenience-schemas.js";
import { quoteTableColumn } from "../core/convenience.js";
import {
  findInvalidJsonJsValue,
  unwrapJsonTupleOrMapParams,
  unwrapSinglePathParam,
  resolveAttachedSchemaPositionalShift,
  resolveDottedTableColumnParam,
  resolveValidatedColumnAndConditions,
} from "./helpers.js";
import { validateNoNullByteKeys } from "./set.js";

export function validateJsonArrayAppendPath(path: string): string {
  validateJsonPath(path);
  const unquotedPath = path.replace(
    /\."(?:[^"\\]|\\.)*"|\.'(?:[^'\\]|\\.)*'|\["(?:[^"\\]|\\.)*"\]|\['(?:[^'\\]|\\.)*'\]/g,
    "",
  );
  if (unquotedPath.includes("[*]")) {
    throw new ValidationError(
      "SQLite json_array_append does not support wildcard '[*]' paths. Specify a concrete array path like $ or $.tags.",
      "INVALID_JSON_PATH",
    );
  }
  if (/\[-\d+\]/.test(unquotedPath)) {
    throw new ValidationError(
      "SQLite json_array_append does not support negative array indices like $[-1]. Use $[#-1] to index from the end of an array.",
      "INVALID_JSON_PATH",
    );
  }
  let cleanPath = path;
  if (path.endsWith("[#]")) {
    cleanPath = path.slice(0, -3);
    if (cleanPath === "") cleanPath = "$";
  }
  const unquotedClean = cleanPath.replace(
    /\."(?:[^"\\]|\\.)*"|\.'(?:[^'\\]|\\.)*'|\["(?:[^"\\]|\\.)*"\]|\['(?:[^'\\]|\\.)*'\]/g,
    "",
  );
  if (unquotedClean.includes("[#]")) {
    throw new ValidationError(
      "SQLite json_array_append does not support '[#]' in intermediate path segments. Specify a concrete array index like $[0] or $[#-1].",
      "INVALID_JSON_PATH",
    );
  }
  return cleanPath;
}

/**
 * Append to JSON array
 */
export function createJsonArrayAppendTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_json_array_append",
    description: "Append a value to a JSON array using json_insert().",
    group: "json",
    inputSchema: JsonArrayAppendSchema,
    outputSchema: JsonSetOutputSchema,
    requiredScopes: ["write"],
    annotations: write("Array Append"),
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      const queryParams: unknown[] = [];
      let input;
      try {
        if (isCodeMode) {
          if (
            typeof params === "object" &&
            params !== null &&
            hasForbiddenCoreOwnKeys(params)
          ) {
            input = JsonArrayAppendCodeModeValidationSchema.parse(
              INVALID_JSON_CORE_INPUT,
            );
          } else {
            const unwrapped = unwrapCleanJsonTupleOrMap(
              params,
              "arrayAppend",
              unwrapJsonTupleOrMapParams,
            );
            if (typeof unwrapped === "symbol") {
              input = JsonArrayAppendCodeModeValidationSchema.parse(unwrapped);
            } else {
              const pre = preprocessJsonArrayAppendInput(unwrapped, true);
              if (typeof pre === "symbol") {
                input = JsonArrayAppendCodeModeValidationSchema.parse(pre);
              } else {
                let aliasedParams = await resolveAttachedSchemaPositionalShift(
                  adapter,
                  pre,
                  "path",
                );
                aliasedParams = await resolveDottedTableColumnParam(
                  adapter,
                  aliasedParams,
                  "value",
                );
                aliasedParams = unwrapSinglePathParam(aliasedParams);
                input =
                  JsonArrayAppendCodeModeValidationSchema.parse(aliasedParams);
              }
            }
          }
        } else {
          input = JsonArrayAppendValidationSchema.parse(params);
        }
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        const path = input.path ?? "$";
        const cleanPath = validateJsonArrayAppendPath(path);

        if (input.value === undefined) {
          throw new ValidationError(
            "Missing required parameter: value",
            "VALIDATION_ERROR",
            {
              suggestion: "Provide a value to append.",
            },
          );
        }

        const invalidJsMsg = findInvalidJsonJsValue(input.value);
        if (invalidJsMsg !== null) {
          throw new ValidationError(invalidJsMsg, "VALIDATION_ERROR");
        }
        validateNoNullByteKeys(input.value);

        const valueJson = serializeJson(input.value);

        const tableError = await validateConvenienceTableExists(
          adapter,
          input.table,
          isCodeMode,
        );
        if (tableError) return tableError;

        const resolvedTarget = await resolveConvenienceTableTarget(
          adapter,
          input.table,
          isCodeMode,
        );
        const safeTable = resolvedTarget.safeTable;
        if (
          unquoteIdentifier(
            quoteTableColumn(
              input.column,
              resolvedTarget.table,
              resolvedTarget.schema,
            ),
          ).toLowerCase() === "_version"
        ) {
          throw new ValidationError(
            "Cannot manually update _version column. It is managed automatically by OCC triggers.",
            "VALIDATION_ERROR",
          );
        }
        const { safeColumn, normalizedConditions } =
          await resolveValidatedColumnAndConditions(
            adapter,
            input.table,
            resolvedTarget,
            input.column,
            input.conditions,
          );
        if (unquoteIdentifier(safeColumn).toLowerCase() === "_version") {
          throw new ValidationError(
            "Cannot manually update _version column. It is managed automatically by OCC triggers.",
            "VALIDATION_ERROR",
          );
        }

        let isStrictBlobColumn = false;
        const tableTypeInfo = await adapter.executeReadQuery(
          "SELECT type, strict FROM pragma_table_list WHERE LOWER(name) = LOWER(?) AND LOWER(schema) = LOWER(?)",
          [resolvedTarget.table, resolvedTarget.schema],
        );
        const resolvedTableRow = tableTypeInfo.rows?.[0];
        const tableType = resolvedTableRow?.["type"];
        if (tableType === "virtual" || tableType === "shadow") {
          throw new ValidationError(
            `Cannot modify JSON in a ${tableType} table`,
            "VALIDATION_ERROR",
          );
        }
        const isStrict = Number(resolvedTableRow?.["strict"] ?? 0) === 1;
        const colXInfo = await adapter.executeReadQuery(
          "SELECT type, hidden FROM pragma_table_xinfo(?, ?) WHERE LOWER(name) = LOWER(?)",
          [
            resolvedTarget.table,
            resolvedTarget.schema,
            unquoteIdentifier(safeColumn),
          ],
        );
        const colInfoRow = colXInfo.rows?.[0];
        const colHidden = Number(colInfoRow?.["hidden"] ?? 0);
        if (colHidden === 2 || colHidden === 3) {
          throw new ValidationError(
            `Cannot update generated column '${unquoteIdentifier(safeColumn)}'`,
            "VALIDATION_ERROR",
          );
        }
        const colDeclaredType =
          isStrict && typeof colInfoRow?.["type"] === "string"
            ? colInfoRow["type"].trim().toUpperCase()
            : "";
        if (isStrict && colDeclaredType !== "") {
          if (
            colDeclaredType === "INT" ||
            colDeclaredType === "INTEGER" ||
            colDeclaredType === "REAL"
          ) {
            throw new ValidationError(
              `Cannot modify JSON in '${unquoteIdentifier(safeColumn)}' (${colDeclaredType}) in STRICT table '${resolvedTarget.table}'. STRICT numeric columns cannot store TEXT or BLOB JSON values.`,
              "VALIDATION_ERROR",
            );
          }
          if (colDeclaredType === "BLOB") {
            isStrictBlobColumn = true;
          }
        }

        const { sql: whereSqlBuilder, params: whereParams } = buildWhereClause(
          normalizedConditions,
          getWhereClause(input),
        );
        let whereSql = whereSqlBuilder;

        if (input.expectedVersion === undefined) {
          try {
            await validateColumnExists(adapter, input.table, "_version");
            return formatHandlerError(
              new ConflictError(
                `expectedVersion is required when updating versioned table '${input.table}'`,
                "CONFLICT_ERROR",
                {
                  conflictType: "missing_expected_version",
                  suggestion:
                    "Use sqlite_check_version to get the current version, then include expectedVersion in your request.",
                },
              ),
            );
          } catch {
            // ignore if _version does not exist
          }
        } else {
          try {
            await validateColumnExists(adapter, input.table, "_version");
          } catch {
            throw new ValidationError(
              `expectedVersion was provided, but table '${input.table}' is not versioned (missing _version column)`,
              "VALIDATION_ERROR",
              {
                suggestion:
                  "Remove expectedVersion from your request, or add a _version column to the table.",
              },
            );
          }
          whereSql = whereSql
            ? `(${whereSql}) AND typeof(_version) = 'integer' AND _version = ?`
            : `typeof(_version) = 'integer' AND _version = ?`;
          whereParams.push(input.expectedVersion);
        }

        const isArrayPath = cleanPath.startsWith("$[") || cleanPath === "$";
        const defaultObj = isArrayPath ? "[]" : "{}";
        const safeCol = `ifnull(nullif(nullif(${safeColumn}, ''), X''), '${defaultObj}')`;
        const health =
          typeof adapter.getHealth === "function"
            ? await adapter.getHealth()
            : { version: "3.46.0" };
        const version = health.version || "0.0.0";
        let jsonValidCheck = `(json_valid(${safeCol}) = 1)`;
        const match = /^(\d+)\.(\d+)/.exec(version);
        if (match && isJsonbSupported()) {
          const major = parseInt(match[1] || "0", 10);
          const minor = parseInt(match[2] || "0", 10);
          if (major > 3 || (major === 3 && minor >= 45)) {
            jsonValidCheck = `(json_valid(${safeCol}, 9) = 1)`;
          }
        }

        const arrayPath = cleanPath === "$" ? "$[#]" : `${cleanPath}[#]`;

        const checkSql = `SELECT count(*) as count FROM (SELECT ${safeColumn} FROM ${safeTable}${whereSql ? " WHERE " + whereSql : ""} LIMIT -1 OFFSET 0) WHERE COALESCE(${jsonValidCheck}, 0) = 1 AND COALESCE(json_type(json_insert(${safeCol}, ?, json('null')), ?), '') != 'array'`;
        const checkParams = [...whereParams, arrayPath, cleanPath];
        const checkResult = await adapter.executeReadQuery(
          checkSql,
          checkParams,
        );
        const row = checkResult.rows?.[0];
        const mismatchCount = row?.["count"];

        if (typeof mismatchCount === "number" && mismatchCount > 0) {
          throw new ValidationError(
            `Target path ${cleanPath} is not an array in one or more matching rows`,
            "VALIDATION_ERROR",
            {
              suggestion:
                "Ensure the path points to a JSON array or does not exist.",
            },
          );
        }

        const versionUpdate =
          input.expectedVersion !== undefined
            ? ", _version = _version + 1"
            : "";
        const finalWhere = whereSql ? ` WHERE (${whereSql})` : ``;

        let sql: string;
        if (isJsonbSupported()) {
          sql = isStrictBlobColumn
            ? `UPDATE ${safeTable} SET ${safeColumn} = CASE WHEN COALESCE(${jsonValidCheck}, 0) = 0 THEN ${safeColumn} ELSE jsonb_insert(${safeCol}, ?, json(?)) END${versionUpdate}${finalWhere}`
            : `UPDATE ${safeTable} SET ${safeColumn} = CASE WHEN COALESCE(${jsonValidCheck}, 0) = 0 THEN ${safeColumn} WHEN typeof(${safeColumn}) = 'blob' AND length(${safeColumn}) > 0 THEN jsonb_insert(${safeCol}, ?, json(?)) ELSE json_insert(${safeCol}, ?, json(?)) END${versionUpdate}${finalWhere}`;
          queryParams.push(
            arrayPath,
            valueJson,
            ...(isStrictBlobColumn ? [] : [arrayPath, valueJson]),
            ...whereParams,
          );
        } else {
          sql = `UPDATE ${safeTable} SET ${safeColumn} = CASE WHEN COALESCE(${jsonValidCheck}, 0) = 0 THEN ${safeColumn} ELSE json_insert(${safeCol}, ?, json(?)) END${versionUpdate}${finalWhere}`;
          queryParams.push(arrayPath, valueJson, ...whereParams);
        }

        const result = await adapter.executeWriteQuery(sql, queryParams);

        if (result.rowsAffected === 0 && input.expectedVersion !== undefined) {
          return formatHandlerError(
            new ConflictError(
              `Version conflict or row not found. expectedVersion ${input.expectedVersion} was provided but 0 rows were affected.`,
              "CONFLICT_ERROR",
              {
                conflictType: "version_mismatch_or_not_found",
                suggestion: "Verify the row exists and the version matches.",
              },
            ),
          );
        }

        return {
          success: true,
          message: `Appended to ${path} in ${safeTable}.${safeColumn}`,
          rowsAffected: result.rowsAffected,
          ...(result.rowsAffected === 0
            ? {
                warning:
                  "No rows matched the WHERE clause — no changes were made",
              }
            : {}),
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
