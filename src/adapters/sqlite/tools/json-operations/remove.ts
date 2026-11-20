/**
 * JSON Remove Tool
 *
 * Remove a value at a JSON path using json_remove().
 */

import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import {
  JsonRemoveCodeModeValidationSchema,
  JsonRemoveOutputSchema,
  JsonRemoveSchema,
  JsonRemoveValidationSchema,
  preprocessJsonRemoveInput,
  splitTopLevelCommaPaths,
} from "../../schemas/json.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { write } from "../../../../utils/annotations.js";
import { unquoteIdentifier } from "../../../../utils/index.js";
import { validateColumnExists } from "../column-validation.js";
import { isJsonbSupported } from "../../json-utils.js";
import {
  formatHandlerError,
  ValidationError,
  ConflictError,
} from "../../../../utils/errors/index.js";
import {
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "../core/convenience-schemas.js";
import { quoteTableColumn } from "../core/convenience.js";
import {
  resolveConditionsPolymorphism,
  unwrapSingleStringFields,
  resolveAttachedSchemaPositionalShift,
  resolveDottedTableColumnParam,
  resolveValidatedColumnAndConditions,
} from "./helpers.js";
import { validateJsonMutationPath } from "./set.js";

/**
 * Remove value from JSON
 */
export function createJsonRemoveTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_json_remove",
    description: "Remove a value at a JSON path using json_remove().",
    group: "json",
    inputSchema: JsonRemoveSchema,
    outputSchema: JsonRemoveOutputSchema,
    requiredScopes: ["write"],
    annotations: write("JSON Remove"),
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      const queryParams: unknown[] = [];
      let input;
      try {
        if (isCodeMode) {
          const pre = preprocessJsonRemoveInput(params, true);
          if (typeof pre === "symbol") {
            input = JsonRemoveCodeModeValidationSchema.parse(pre);
          } else {
            let aliasedParams = await resolveAttachedSchemaPositionalShift(
              adapter,
              resolveConditionsPolymorphism(pre),
              "path",
            );
            aliasedParams = await resolveDottedTableColumnParam(
              adapter,
              aliasedParams,
              "paths",
            );
            aliasedParams = unwrapSingleStringFields(aliasedParams, [
              "table",
              "column",
            ]);
            aliasedParams = resolveConditionsPolymorphism(aliasedParams);
            input = JsonRemoveCodeModeValidationSchema.parse(aliasedParams);
          }
        } else {
          input = JsonRemoveValidationSchema.parse(params);
        }
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        const paths: string[] = [];
        if (input.path !== undefined) {
          const trimmedPath = input.path.trim();
          let expanded = false;
          if (isCodeMode && trimmedPath.startsWith("[") && trimmedPath.endsWith("]")) {
            try {
              const parsed: unknown = JSON.parse(trimmedPath);
              if (
                Array.isArray(parsed) &&
                parsed.length > 0 &&
                parsed.every((p) => typeof p === "string")
              ) {
                paths.push(
                  ...parsed.map((p: string) =>
                    p.trim().startsWith("$") ? p.trim() : p,
                  ),
                );
                expanded = true;
              }
            } catch {
              // Fall through to single path string
            }
          } else if (isCodeMode && trimmedPath.includes(",")) {
            const parts = splitTopLevelCommaPaths(trimmedPath);
            if (parts.length > 1 && parts.every((p) => p.startsWith("$"))) {
              paths.push(...parts);
              expanded = true;
            }
          }
          if (!expanded) {
            paths.push(trimmedPath.startsWith("$") ? trimmedPath : input.path);
          }
        }
        if (input.paths && input.paths.length > 0) {
          paths.push(...input.paths);
        }
        if (paths.length === 0) {
          throw new ValidationError(
            "Must provide path or paths array",
            "VALIDATION_ERROR",
          );
        }
        paths.forEach((p) => validateJsonMutationPath(p, "json_remove"));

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
            quoteTableColumn(input.column, resolvedTarget.table, resolvedTarget.schema),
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
            `Cannot remove JSON from a ${tableType} table`,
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

        const safeCol = `nullif(nullif(${safeColumn}, ''), X'')`;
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

        const versionUpdate =
          input.expectedVersion !== undefined
            ? ", _version = _version + 1"
            : "";
        let sql: string;

        let removeExpr = safeCol;
        let removeExprBlob = safeCol;
        const removeParams: unknown[] = [];
        for (let i = 0; i < paths.length; i += 100) {
          const chunk = paths.slice(i, i + 100);
          const placeholders = chunk.map(() => "?").join(", ");
          removeExpr = `json_remove(${removeExpr}, ${placeholders})`;
          removeExprBlob = `jsonb_remove(${removeExprBlob}, ${placeholders})`;
          removeParams.push(...chunk);
        }

        if (isJsonbSupported()) {
          sql = isStrictBlobColumn
            ? `UPDATE ${safeTable} SET ${safeColumn} = CASE WHEN COALESCE(${jsonValidCheck}, 0) = 0 THEN ${safeColumn} ELSE ${removeExprBlob} END${versionUpdate}${whereSql ? " WHERE " + whereSql : ""}`
            : `UPDATE ${safeTable} SET ${safeColumn} = CASE WHEN COALESCE(${jsonValidCheck}, 0) = 0 THEN ${safeColumn} WHEN typeof(${safeColumn}) = 'blob' THEN ${removeExprBlob} ELSE ${removeExpr} END${versionUpdate}${whereSql ? " WHERE " + whereSql : ""}`;
          queryParams.push(
            ...removeParams,
            ...(isStrictBlobColumn ? [] : removeParams),
            ...whereParams,
          );
        } else {
          sql = `UPDATE ${safeTable} SET ${safeColumn} = CASE WHEN COALESCE(${jsonValidCheck}, 0) = 0 THEN ${safeColumn} ELSE ${removeExpr} END${versionUpdate}${whereSql ? " WHERE " + whereSql : ""}`;
          queryParams.push(...removeParams, ...whereParams);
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
          message: `Removed value(s) at ${paths.join(", ")} from ${safeTable}.${safeColumn}`,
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
