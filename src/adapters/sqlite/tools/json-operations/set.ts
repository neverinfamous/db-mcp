/**
 * JSON Set Tool
 *
 * Set a value at a JSON path using json_set().
 */

import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import {
  JsonSetCodeModeValidationSchema,
  JsonSetOutputSchema,
  JsonSetSchema,
  JsonSetValidationSchema,
  preprocessJsonSetInput,
} from "../../schemas/json.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { write } from "../../../../utils/annotations.js";
import { unquoteIdentifier, validateJsonPath } from "../../../../utils/index.js";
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
import { isRecord } from "../../../../utils/type-guards.js";
import {
  findInvalidJsonJsValue,
  resolveConditionsPolymorphism,
  unwrapSinglePathParam,
  unwrapSingleStringFields,
  resolveAttachedSchemaPositionalShift,
  resolveDottedTableColumnParam,
  resolveValidatedColumnAndConditions,
} from "./helpers.js";
import { validateNoNullByteKeys } from "../json-helpers/merge.js";

export { validateNoNullByteKeys };

export function validateJsonMutationPath(path: string, toolName: string): void {
  validateJsonPath(path);
  const unquotedPath = path.replace(
    /\."(?:[^"\\]|\\.)*"|\.'(?:[^'\\]|\\.)*'/g,
    "",
  );
  if (unquotedPath.includes("[*]")) {
    const indexExample =
      toolName === "json_remove" ? "$[0] or $[#-1]" : "$[0] or $[#]";
    throw new ValidationError(
      `SQLite ${toolName} does not support wildcard '[*]' paths. Specify a concrete array index like ${indexExample}.`,
      "INVALID_JSON_PATH",
    );
  }
  if (/\[-\d+\]/.test(unquotedPath)) {
    throw new ValidationError(
      `SQLite ${toolName} does not support negative array indices like $[-1]. Use $[#-1] to index from the end of an array.`,
      "INVALID_JSON_PATH",
    );
  }
  if (toolName === "json_remove" && unquotedPath.includes("[#]")) {
    throw new ValidationError(
      `SQLite ${toolName} does not support '[#]' append paths. Use $[#-1] to remove the last element of an array.`,
      "INVALID_JSON_PATH",
    );
  }
}

function coercePathFieldToSets(aliasedParams: unknown): unknown {
  if (!isRecord(aliasedParams)) return aliasedParams;
  let next: Record<string, unknown> = { ...aliasedParams };
  if (
    next["path"] instanceof Set ||
    Object.prototype.toString.call(next["path"]) === "[object Set]"
  ) {
    next = { ...next, path: Array.from(next["path"] as Iterable<unknown>) };
  } else if (
    next["path"] instanceof Map ||
    Object.prototype.toString.call(next["path"]) === "[object Map]"
  ) {
    next = {
      ...next,
      path: Object.fromEntries(next["path"] as Iterable<[string, unknown]>),
    };
  }
  if (Array.isArray(next["path"])) {
    const pathArr = next["path"];
    if (pathArr.length === 1 && typeof pathArr[0] === "string") {
      next = { ...next, path: pathArr[0] };
    } else if (
      next["sets"] === undefined &&
      pathArr.length > 0 &&
      pathArr.every(
        (item) =>
          isRecord(item) &&
          (typeof item["path"] === "string" || typeof item["jsonPath"] === "string"),
      )
    ) {
      const rest: Record<string, unknown> = { ...next, sets: pathArr };
      delete rest["path"];
      next = rest;
    }
  } else if (isRecord(next["path"]) && next["sets"] === undefined) {
    const rest: Record<string, unknown> = { ...next, sets: next["path"] };
    delete rest["path"];
    next = rest;
  } else if (
    typeof next["path"] === "string" &&
    next["sets"] === undefined &&
    next["value"] === undefined
  ) {
    const trimmedPath = next["path"].trim();
    if (
      (trimmedPath.startsWith("[") && trimmedPath.endsWith("]")) ||
      (trimmedPath.startsWith("{") && trimmedPath.endsWith("}"))
    ) {
      try {
        const parsed: unknown = JSON.parse(trimmedPath);
        if (Array.isArray(parsed) || isRecord(parsed)) {
          const rest: Record<string, unknown> = { ...next, sets: parsed };
          delete rest["path"];
          next = rest;
        }
      } catch {
        // Fall through to Zod validation
      }
    }
  }
  return unwrapSinglePathParam(next);
}

/**
 * Set value in JSON
 */
export function createJsonSetTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_json_set",
    description:
      "Set a value at a JSON path using json_set(). Creates path if it does not exist.",
    group: "json",
    inputSchema: JsonSetSchema,
    outputSchema: JsonSetOutputSchema,
    requiredScopes: ["write"],
    annotations: write("JSON Set"),
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      const queryParams: unknown[] = [];
      let input;
      try {
        if (isCodeMode) {
          const pre = preprocessJsonSetInput(params, true);
          if (typeof pre === "symbol") {
            input = JsonSetCodeModeValidationSchema.parse(pre);
          } else {
            let aliasedParams = await resolveAttachedSchemaPositionalShift(
              adapter,
              resolveConditionsPolymorphism(pre),
              "path",
            );
            aliasedParams = await resolveDottedTableColumnParam(
              adapter,
              aliasedParams,
              "sets",
            );
            aliasedParams = unwrapSingleStringFields(aliasedParams, [
              "table",
              "column",
            ]);
            aliasedParams = coercePathFieldToSets(aliasedParams);
            aliasedParams = resolveConditionsPolymorphism(aliasedParams);
            input = JsonSetCodeModeValidationSchema.parse(aliasedParams);
          }
        } else {
          input = JsonSetValidationSchema.parse(params);
        }
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        const sets: { path: string; value: unknown }[] = [];
        if (input.path !== undefined && input.value !== undefined) {
          sets.push({ path: input.path, value: input.value });
        }
        if (input.sets && input.sets.length > 0) {
          sets.push(...input.sets);
        }
        if (sets.length === 0) {
          throw new ValidationError(
            "Must provide path/value or sets array",
            "VALIDATION_ERROR",
          );
        }

        const serializedSets = sets.map((s) => {
          validateJsonMutationPath(s.path, "json_set");
          const invalidJsMsg = findInvalidJsonJsValue(s.value);
          if (invalidJsMsg !== null) {
            throw new ValidationError(invalidJsMsg, "VALIDATION_ERROR");
          }
          validateNoNullByteKeys(s.value);
          return { path: s.path, jsonValue: serializeJson(s.value) };
        });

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
            `Cannot modify JSON in a ${tableType} table`,
            "VALIDATION_ERROR",
          );
        }
        const isStrict = Number(resolvedTableRow?.["strict"] ?? 0) === 1;
        const colXInfo = await adapter.executeReadQuery(
          "SELECT type, hidden FROM pragma_table_xinfo(?, ?) WHERE LOWER(name) = LOWER(?)",
          [resolvedTarget.table, resolvedTarget.schema, unquoteIdentifier(safeColumn)],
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

        const firstPath = serializedSets[0]?.path ?? "$";
        const defaultJson = firstPath.startsWith("$[") ? "[]" : "{}";
        const safeCol = `ifnull(nullif(nullif(${safeColumn}, ''), X''), '${defaultJson}')`;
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
          input.expectedVersion !== undefined ? ", _version = _version + 1" : "";
        let sql: string;

        let setExpr = safeCol;
        let setExprBlob = safeCol;
        const setParams: unknown[] = [];
        for (let i = 0; i < serializedSets.length; i += 60) {
          const chunk = serializedSets.slice(i, i + 60);
          const placeholders = chunk.map(() => "?, json(?)").join(", ");
          setExpr = `json_set(${setExpr}, ${placeholders})`;
          setExprBlob = `jsonb_set(${setExprBlob}, ${placeholders})`;
          for (const s of chunk) {
            setParams.push(s.path, s.jsonValue);
          }
        }

        if (isJsonbSupported()) {
          sql = isStrictBlobColumn
            ? `UPDATE ${safeTable} SET ${safeColumn} = CASE WHEN COALESCE(${jsonValidCheck}, 0) = 0 THEN ${safeColumn} ELSE ${setExprBlob} END${versionUpdate}${whereSql ? " WHERE " + whereSql : ""}`
            : `UPDATE ${safeTable} SET ${safeColumn} = CASE WHEN COALESCE(${jsonValidCheck}, 0) = 0 THEN ${safeColumn} WHEN typeof(${safeColumn}) = 'blob' AND length(${safeColumn}) > 0 THEN ${setExprBlob} ELSE ${setExpr} END${versionUpdate}${whereSql ? " WHERE " + whereSql : ""}`;

          queryParams.push(
            ...setParams,
            ...(isStrictBlobColumn ? [] : setParams),
            ...whereParams,
          );
        } else {
          sql = `UPDATE ${safeTable} SET ${safeColumn} = CASE WHEN COALESCE(${jsonValidCheck}, 0) = 0 THEN ${safeColumn} ELSE ${setExpr} END${versionUpdate}${whereSql ? " WHERE " + whereSql : ""}`;
          queryParams.push(...setParams, ...whereParams);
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
          message: `Set value(s) at ${serializedSets.map((s) => s.path).join(", ")} in ${safeTable}.${safeColumn}`,
          rowsAffected: result.rowsAffected,
          ...(result.rowsAffected === 0
            ? { warning: "No rows matched the WHERE clause — no changes were made" }
            : {}),
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
