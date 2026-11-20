/**
 * JSON Update Tool
 *
 * Update a value at a specific JSON path using json_replace().
 */

import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import {
  JsonUpdateCodeModeValidationSchema,
  JsonUpdateOutputSchema,
  JsonUpdateSchema,
  JsonUpdateValidationSchema,
  preprocessJsonUpdateInput,
  type JsonUpdateInput,
} from "../../schemas/json.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { write } from "../../../../utils/annotations.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
  validateJsonPath,
} from "../../../../utils/index.js";
import { isJsonbSupported } from "../../json-utils.js";
import {
  formatHandlerError,
  ValidationError,
  ConflictError,
} from "../../../../utils/errors/index.js";
import { resolveAliases } from "../../types.js";
import {
  preprocessTableParams,
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "../core/convenience-schemas.js";
import {
  quoteTableColumn,
  normalizeConvenienceConditions,
} from "../core/convenience.js";
import { serializeJson } from "./helpers.js";
import {
  findInvalidJsonJsValue,
  isRowidAlias,
  resolveAttachedSchemaPositionalShift,
  resolveConditionsPolymorphism,
  resolveDottedTableColumnParam,
  unwrapSinglePathParam,
  unwrapSingleStringFields,
} from "../json-operations/helpers.js";
import { validateColumnExists } from "../column-validation.js";
import { validateNoNullByteKeys } from "./merge.js";

export function validateJsonUpdatePath(path: string): void {
  validateJsonPath(path);
  const unquotedPath = path.replace(
    /\."(?:[^"\\]|\\.)*"|\.'(?:[^'\\]|\\.)*'|\["(?:[^"\\]|\\.)*"\]|\['(?:[^'\\]|\\.)*'\]/g,
    "",
  );
  if (unquotedPath.includes("[*]")) {
    throw new ValidationError(
      "SQLite json_update does not support wildcard '[*]' paths. Specify a concrete array index like $[0] or $[#-1].",
      "INVALID_JSON_PATH",
    );
  }
  if (/\[-\d+\]/.test(unquotedPath)) {
    throw new ValidationError(
      "SQLite json_update does not support negative array indices like $[-1]. Use $[#-1] to index from the end of an array.",
      "INVALID_JSON_PATH",
    );
  }
  if (unquotedPath.includes("[#]")) {
    throw new ValidationError(
      "SQLite json_update only updates existing paths and does not support '[#]' append paths. Use $[#-1] to update the last element, or sqlite_json_array_append to append.",
      "INVALID_JSON_PATH",
    );
  }
}

/**
 * Update JSON value at a specific path
 */
export function createJsonUpdateTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_json_update",
    description:
      "Update a value at a specific JSON path using json_replace(). Only updates if the key already exists.",
    group: "json",
    inputSchema: JsonUpdateSchema,
    outputSchema: JsonUpdateOutputSchema,
    requiredScopes: ["write"],
    annotations: write("JSON Update"),
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      const queryParams: unknown[] = [];
      let input: JsonUpdateInput;
      try {
        if (isCodeMode) {
          const pre = preprocessJsonUpdateInput(params, true);
          if (typeof pre === "symbol") {
            input = JsonUpdateCodeModeValidationSchema.parse(pre);
          } else {
            let aliasedParams = unwrapSingleStringFields(
              preprocessTableParams(
                resolveConditionsPolymorphism(
                  resolveAliases(pre, {
                    tableName: "table",
                    name: "table",
                    tbl: "table",
                    columnName: "column",
                    col: "column",
                    field: "column",
                    jsonColumn: "column",
                    dataColumn: "column",
                    jsonPath: "path",
                    paths: "path",
                    targetPath: "path",
                    objectPath: "path",
                    arrayPath: "path",
                    newValue: "value",
                    data: "value",
                    condition: "conditions",
                    filter: "conditions",
                    where: "whereClause",
                    version: "expectedVersion",
                  }),
                ),
              ),
              ["table", "column"],
            );
            aliasedParams = unwrapSinglePathParam(aliasedParams);
            aliasedParams = await resolveAttachedSchemaPositionalShift(
              adapter,
              aliasedParams,
              "path",
            );
            aliasedParams = await resolveDottedTableColumnParam(
              adapter,
              aliasedParams,
            );
            aliasedParams = resolveConditionsPolymorphism(aliasedParams);
            input = JsonUpdateCodeModeValidationSchema.parse(aliasedParams);
          }
        } else {
          input = JsonUpdateValidationSchema.parse(params);
        }
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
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
        const rawSafeMainCol = quoteTableColumn(
          input.column,
          resolvedTarget.table,
          resolvedTarget.schema,
        );
        if (unquoteIdentifier(rawSafeMainCol).toLowerCase() === "_version") {
          throw new ValidationError(
            "Cannot manually update _version column. It is managed automatically by OCC triggers.",
            "VALIDATION_ERROR",
          );
        }
        const resolvedMainCol = await validateColumnExists(
          adapter,
          input.table,
          input.column,
        );
        const safeColumn = quoteSingleIdentifier(resolvedMainCol);

        if (resolvedMainCol.toLowerCase() === "_version") {
          throw new ValidationError(
            "Cannot manually update _version column. It is managed automatically by OCC triggers.",
            "VALIDATION_ERROR",
          );
        }

        try {
          const tableTypeInfo = await adapter.executeReadQuery(
            "SELECT type, strict FROM pragma_table_list WHERE LOWER(name) = LOWER(?) AND LOWER(schema) = LOWER(?)",
            [resolvedTarget.table, resolvedTarget.schema],
          );
          const resolvedTableRow = tableTypeInfo.rows?.[0];
          const tableType = resolvedTableRow?.["type"];
          if (tableType === "virtual" || tableType === "shadow") {
            throw new ValidationError(
              `Cannot update JSON in a ${tableType} table`,
              "VALIDATION_ERROR",
            );
          }
          const isStrict = Number(resolvedTableRow?.["strict"] ?? 0) === 1;
          const colXInfo = await adapter.executeReadQuery(
            "SELECT type, hidden FROM pragma_table_xinfo(?, ?) WHERE LOWER(name) = LOWER(?)",
            [resolvedTarget.table, resolvedTarget.schema, resolvedMainCol],
          );
          const colInfoRow = colXInfo.rows?.[0];
          const colHidden = Number(colInfoRow?.["hidden"] ?? 0);
          if (colHidden === 2 || colHidden === 3) {
            throw new ValidationError(
              `Cannot update generated column '${resolvedMainCol}'`,
              "GENERATED_COLUMN_MODIFICATION",
            );
          }
          const colDeclaredType =
            isStrict && typeof colInfoRow?.["type"] === "string"
              ? colInfoRow["type"].trim().toUpperCase()
              : "";
          if (
            isStrict &&
            (colDeclaredType === "INT" ||
              colDeclaredType === "INTEGER" ||
              colDeclaredType === "REAL")
          ) {
            throw new ValidationError(
              `Cannot update JSON in '${resolvedMainCol}' (${colDeclaredType}) in STRICT table '${resolvedTarget.table}'. STRICT numeric columns cannot store TEXT or BLOB JSON values.`,
              "DATATYPE_MISMATCH",
            );
          }
        } catch (metaErr: unknown) {
          if (metaErr instanceof ValidationError) {
            throw metaErr;
          }
        }

        // Validate JSON path format
        validateJsonUpdatePath(input.path);

        if (input.value === undefined) {
          throw new ValidationError(
            "Missing required parameter: value",
            "VALIDATION_ERROR",
            {
              suggestion: "Provide a value to update.",
            },
          );
        }

        const invalidJsMsg = findInvalidJsonJsValue(input.value);
        if (invalidJsMsg !== null) {
          throw new ValidationError(invalidJsMsg, "VALIDATION_ERROR");
        }
        validateNoNullByteKeys(input.value);
        const valueJson = serializeJson(input.value);

        const resolvedColMap = new Map<string, string>();
        if (input.conditions) {
          for (const cond of input.conditions) {
            if (!cond.isExpression) {
              quoteTableColumn(
                cond.column,
                resolvedTarget.table,
                resolvedTarget.schema,
              );
              try {
                const resolvedCondCol = await validateColumnExists(
                  adapter,
                  input.table,
                  cond.column,
                );
                resolvedColMap.set(cond.column, resolvedCondCol);
              } catch (colErr: unknown) {
                if (
                  isRowidAlias(
                    cond.column,
                    resolvedTarget.table,
                    resolvedTarget.schema,
                  )
                ) {
                  try {
                    const safeRowidCol = quoteTableColumn(
                      cond.column,
                      resolvedTarget.table,
                      resolvedTarget.schema,
                    );
                    await adapter.executeReadQuery(
                      `SELECT ${safeRowidCol} FROM ${safeTable} LIMIT 0`,
                    );
                  } catch {
                    throw colErr;
                  }
                } else {
                  throw colErr;
                }
              }
            }
          }
        }
        const normalizedConditions = input.conditions
          ? normalizeConvenienceConditions(
              input.conditions,
              resolvedTarget.table,
              resolvedColMap,
              resolvedTarget.schema,
            )
          : undefined;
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

        const health =
          typeof adapter.getHealth === "function"
            ? await adapter.getHealth()
            : { version: "3.46.0" };
        const version = health.version || "0.0.0";
        let jsonValidCheck = `COALESCE(json_valid(${safeColumn}), 0) = 1`;
        const match = /^(\d+)\.(\d+)/.exec(version);
        if (match && isJsonbSupported()) {
          const major = parseInt(match[1] || "0", 10);
          const minor = parseInt(match[2] || "0", 10);
          if (major > 3 || (major === 3 && minor >= 45)) {
            jsonValidCheck = `COALESCE(json_valid(${safeColumn}, 9), 0) = 1`;
          }
        }

        const pathExistsExpr = `(CASE WHEN ${jsonValidCheck} THEN json_type(${safeColumn}, ?) ELSE NULL END IS NOT NULL)`;
        const fullWhere = whereSql
          ? `(${whereSql}) AND ${pathExistsExpr}`
          : pathExistsExpr;
        let sql: string;
        const versionUpdate =
          input.expectedVersion !== undefined ? ", _version = _version + 1" : "";

        if (isJsonbSupported()) {
          sql = `UPDATE ${safeTable} SET ${safeColumn} = CASE WHEN typeof(${safeColumn}) = 'blob' AND length(${safeColumn}) > 0 THEN jsonb_replace(${safeColumn}, ?, json(?)) ELSE json_replace(${safeColumn}, ?, json(?)) END${versionUpdate}`;
          sql += ` WHERE ${fullWhere}`;
          queryParams.push(
            input.path,
            valueJson,
            input.path,
            valueJson,
            ...whereParams,
            input.path,
          );
        } else {
          sql = `UPDATE ${safeTable} SET ${safeColumn} = json_replace(${safeColumn}, ?, json(?))${versionUpdate}`;
          sql += ` WHERE ${fullWhere}`;
          queryParams.push(input.path, valueJson, ...whereParams, input.path);
        }

        const result = await adapter.executeWriteQuery(sql, queryParams);

        if (result.rowsAffected === 0 && input.expectedVersion !== undefined) {
          return formatHandlerError(
            new ConflictError(
              `Version conflict, row not found, or JSON path '${input.path}' does not exist. expectedVersion ${input.expectedVersion} was provided but 0 rows were affected.`,
              "CONFLICT_ERROR",
              {
                conflictType: "version_mismatch_or_not_found_or_path_missing",
                suggestion:
                  "Verify the row exists, the version matches, and the JSON path exists.",
              },
            ),
          );
        }

        const response: Record<string, unknown> = {
          success: true,
          message: `Updated ${input.path} in ${input.table}.${input.column}`,
          rowsAffected: result.rowsAffected,
        };

        if (result.rowsAffected === 0) {
          response["warning"] =
            "No rows matched the WHERE clause — nothing was updated";
        }

        return response;
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
