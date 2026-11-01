import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import {
  JsonSetOutputSchema,
  JsonRemoveOutputSchema,
  ValidateJsonSchema,
  JsonExtractSchema,
  JsonSetSchema,
  JsonRemoveSchema,
  splitTopLevelCommaPaths,
} from "../../schemas/json.js";
/**
 * JSON CRUD Tools
 *
 * Basic JSON operations: validate, extract, set, remove, type, array-length.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly, write } from "../../../../utils/annotations.js";
import {
  unquoteIdentifier,
  validateJsonPath,
} from "../../../../utils/index.js";
import { validateColumnExists } from "../column-validation.js";
import { isJsonbSupported, parseJsonValue } from "../../json-utils.js";
import {
  formatHandlerError,
  ValidationError,
  ConflictError,
} from "../../../../utils/errors/index.js";
import {
  JsonValidOutputSchema,
  JsonExtractOutputSchema,
  JsonTypeOutputSchema,
  JsonArrayLengthOutputSchema,
} from "../../schemas/json.js";
import {
  JsonTypeSchema,
  JsonArrayLengthSchema,
  JsonArrayAppendSchema,
} from "../../schemas/json.js";

import { serializeJson } from "../json-helpers/helpers.js";
import { resolveAliases } from "../../types.js";
import {
  preprocessTableParams,
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "../core/convenience-schemas.js";
import { quoteTableColumn } from "../core/convenience.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  toBinaryOrStringInput,
  findInvalidJsonJsValue,
  resolveConditionsPolymorphism,
  unwrapSinglePathParam,
  unwrapSingleStringFields,
  resolveAttachedSchemaPositionalShift,
  resolveDottedTableColumnParam,
  resolveValidatedColumnAndConditions,
} from "./helpers.js";

import { Buffer } from "node:buffer";

const JSON_INPUT_OPTION_KEYS = new Set([
  "json",
  "data",
  "value",
  "text",
  "str",
  "input",
  "doc",
  "document",
]);

function normalizeSingleJsonInputParam(params: unknown): unknown {
  if (
    typeof params === "object" &&
    params !== null &&
    Object.prototype.toString.call(params) !== "[object Object]"
  ) {
    return { json: params };
  }
  if (
    isRecord(params) &&
    toBinaryOrStringInput(params) === undefined &&
    Object.keys(params).length > 1
  ) {
    return { json: params };
  }
  if (
    isRecord(params) &&
    toBinaryOrStringInput(params) === undefined &&
    Object.keys(params).length === 1 &&
    !Object.keys(params).some((k) => JSON_INPUT_OPTION_KEYS.has(k))
  ) {
    return { json: params };
  }
  return params;
}

/**
 * Validate JSON string
 */
export function createValidateJsonTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_json_valid",
    description: "Check if a string is valid JSON.",
    group: "json",
    inputSchema: ValidateJsonSchema,
    outputSchema: JsonValidOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Validate JSON"),
    handler: async (params: unknown, _context: RequestContext) => {
      let input;

      try {
        const aliasedParams = resolveAliases(
          normalizeSingleJsonInputParam(params),
          {
            data: "json",
            value: "json",
            text: "json",
            str: "json",
            input: "json",
            doc: "json",
            document: "json",
          },
        );
        if (!isRecord(aliasedParams) || aliasedParams["json"] === undefined) {
          throw new ValidationError(
            "Missing required parameter: json",
            "VALIDATION_ERROR",
            {
              suggestion: "Provide a JSON string, object, or buffer to validate.",
            },
          );
        }
        input = ValidateJsonSchema.parse(aliasedParams);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        const invalidJsMsg = findInvalidJsonJsValue(input.json);
        if (invalidJsMsg !== null) {
          return {
            success: true,
            valid: false,
            message: invalidJsMsg,
          };
        }

        const directVal = toBinaryOrStringInput(input.json);
        const valueToTest = directVal ?? serializeJson(input.json);

        const useJsonb = isJsonbSupported();
        const sql = useJsonb
          ? `SELECT json_valid(?, 9) as valid, json_error_position(?) as pos`
          : `SELECT json_valid(?) as valid`;
        const queryParams = useJsonb ? [valueToTest, valueToTest] : [valueToTest];
        const result = await adapter.executeReadQuery(sql, queryParams);
        const validVal = result.rows?.[0]?.["valid"];
        const isValid = typeof validVal === "number" && validVal !== 0;

        let message = isValid ? "Valid JSON" : "Invalid JSON";
        if (!isValid) {
          const pos = useJsonb ? result.rows?.[0]?.["pos"] : undefined;
          if (typeof pos === "number" && pos > 0) {
            message = `Invalid JSON at character ${pos}`;
          } else if (typeof valueToTest === "string" && valueToTest.length > 0) {
            try {
              JSON.parse(valueToTest);
            } catch (parseErr: unknown) {
              if (parseErr instanceof Error) {
                const posMatch = /at position (\d+)/i.exec(parseErr.message);
                if (posMatch?.[1] !== undefined) {
                  const charPos = Number(posMatch[1]) + 1;
                  if (Number.isFinite(charPos) && charPos > 0) {
                    message = `Invalid JSON at character ${charPos}`;
                  }
                } else if (/unexpected end of json input/i.test(parseErr.message)) {
                  message = `Invalid JSON at character ${valueToTest.length + 1}`;
                } else {
                  const tokenMatch = /^Unexpected token '(.)'/.exec(
                    parseErr.message,
                  );
                  if (tokenMatch?.[1] !== undefined) {
                    const idx = valueToTest.indexOf(tokenMatch[1]);
                    if (idx >= 0) {
                      message = `Invalid JSON at character ${idx + 1}`;
                    }
                  }
                }
              }
            }
          }
        }

        return {
          success: true,
          valid: isValid,
          message,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Extract value from JSON
 */
export function createJsonExtractTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_json_extract",
    description:
      "Extract a value from a JSON column at the specified path using json_extract().",
    group: "json",
    inputSchema: JsonExtractSchema,
    outputSchema: JsonExtractOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("JSON Extract"),
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      let input;
      try {
        let aliasedParams = unwrapSingleStringFields(
          preprocessTableParams(
            resolveConditionsPolymorphism(
              resolveAliases(params, {
                tableName: "table",
                name: "table",
                tbl: "table",
                columnName: "column",
                col: "column",
                field: "column",
                jsonColumn: "column",
                dataColumn: "column",
                jsonPath: "path",
                selectPath: "path",
                selectPaths: "path",
                paths: "path",
                expr: "path",
                expression: "path",
                targetPath: "path",
                objectPath: "path",
                arrayPath: "path",
                condition: "conditions",
                filter: "conditions",
                where: "whereClause",
                maxResults: "limit",
                maxRows: "limit",
                topK: "limit",
                skip: "offset",
                pageOffset: "offset",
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
        input = JsonExtractSchema.parse(aliasedParams);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        const extractPath = input.path ?? "$";
        validateJsonReadPath(extractPath, "json_extract");

        const tableError = await validateConvenienceTableExists(
          adapter,
          input.table,
        );
        if (tableError) return tableError;

        const resolvedTarget = await resolveConvenienceTableTarget(
          adapter,
          input.table,
        );
        const safeTable = resolvedTarget.safeTable;
        const { safeColumn, normalizedConditions } =
          await resolveValidatedColumnAndConditions(
            adapter,
            input.table,
            resolvedTarget,
            input.column,
            input.conditions,
          );

        const health =
          typeof adapter.getHealth === "function"
            ? await adapter.getHealth()
            : { version: "3.46.0" };
        const version = health.version || "0.0.0";
        let jsonValidCheck = `json_valid(${safeColumn})`;
        const match = /^(\d+)\.(\d+)/.exec(version);
        if (match && isJsonbSupported()) {
          const major = parseInt(match[1] || "0", 10);
          const minor = parseInt(match[2] || "0", 10);
          if (major > 3 || (major === 3 && minor >= 45)) {
            jsonValidCheck = `json_valid(${safeColumn}, 9)`;
          }
        }

        let sql = `SELECT CASE WHEN COALESCE(${jsonValidCheck}, 0) = 0 THEN NULL WHEN typeof(json_extract(${safeColumn}, ?)) = 'blob' THEN json(json_extract(${safeColumn}, ?)) WHEN json_type(${safeColumn}, ?) = 'integer' AND (json_extract(${safeColumn}, ?) > 9007199254740991 OR json_extract(${safeColumn}, ?) < -9007199254740991) THEN (${safeColumn} -> ?) ELSE json_extract(${safeColumn}, ?) END as value, CASE WHEN ${safeColumn} IS NULL THEN NULL WHEN COALESCE(${jsonValidCheck}, 0) = 0 THEN 'invalid' ELSE json_type(${safeColumn}, ?) END as type FROM ${safeTable}`;
        queryParams.push(
          extractPath,
          extractPath,
          extractPath,
          extractPath,
          extractPath,
          extractPath,
          extractPath,
          extractPath,
        );
        if (normalizedConditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(
            normalizedConditions,
            getWhereClause(input),
          );
          if (whereSql !== "") {
            sql += ` WHERE ${whereSql}`;
            queryParams.push(...whereParams);
          }
        }

        sql += ` LIMIT ? OFFSET ?`;
        queryParams.push(input.limit, input.offset);

        const result = await adapter.executeReadQuery(sql, queryParams);

        return {
          success: true,
          rowCount: result.rows?.length ?? 0,
          values: result.rows?.map((r) => {
            const type = r["type"];
            let val = r["value"];

            if (Buffer.isBuffer(val) || val instanceof Uint8Array) {
              val = Buffer.isBuffer(val)
                ? val.toString("utf8")
                : Buffer.from(val).toString("utf8");
            }

            if (type === null) return null;
            if (type === "null") return null;
            if (type === "true") return true;
            if (type === "false") return false;
            if (type === "invalid") return null;
            if (type === "text") return val;
            if (type === "object" || type === "array") {
              return parseJsonValue(val);
            }
            return val;
          }),
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

function validateJsonMutationPath(path: string, toolName: string): void {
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

function validateNoNullByteKeys(
  val: unknown,
  seen = new WeakSet(),
): void {
  if (val === null || typeof val !== "object" || ArrayBuffer.isView(val)) {
    return;
  }
  if (seen.has(val)) return;
  seen.add(val);
  if (Array.isArray(val)) {
    for (const item of val) {
      validateNoNullByteKeys(item, seen);
    }
    return;
  }
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    for (const item of val as Iterable<unknown>) {
      validateNoNullByteKeys(item, seen);
    }
    return;
  }
  if (
    val instanceof Map ||
    Object.prototype.toString.call(val) === "[object Map]"
  ) {
    for (const [k, v] of val as Iterable<[unknown, unknown]>) {
      if (typeof k === "string" && k.includes("\x00")) {
        throw new ValidationError(
          "JSON object keys cannot contain null bytes",
          "INVALID_JSON_PATH",
          {
            suggestion: "Remove null bytes (\\x00) from JSON object keys.",
          },
        );
      }
      validateNoNullByteKeys(v, seen);
    }
    return;
  }
  for (const [k, v] of Object.entries(val)) {
    if (k.includes("\x00")) {
      throw new ValidationError(
        "JSON object keys cannot contain null bytes",
        "INVALID_JSON_PATH",
        {
          suggestion: "Remove null bytes (\\x00) from JSON object keys.",
        },
      );
    }
    validateNoNullByteKeys(v, seen);
  }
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
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      let input;
      try {
        let aliasedParams = unwrapSingleStringFields(
          preprocessTableParams(
            resolveConditionsPolymorphism(
              resolveAliases(params, {
                tableName: "table",
                name: "table",
                tbl: "table",
                columnName: "column",
                col: "column",
                field: "column",
                jsonColumn: "column",
                dataColumn: "column",
                jsonPath: "path",
                targetPath: "path",
                objectPath: "path",
                arrayPath: "path",
                newValue: "value",
                data: "value",
                set: "sets",
                updates: "sets",
                entries: "sets",
                condition: "conditions",
                filter: "conditions",
                where: "whereClause",
                version: "expectedVersion",
              }),
            ),
          ),
          ["table", "column"],
        );
        aliasedParams = await resolveAttachedSchemaPositionalShift(
          adapter,
          aliasedParams,
          "path",
        );
        aliasedParams = await resolveDottedTableColumnParam(
          adapter,
          aliasedParams,
          "sets",
        );
        if (isRecord(aliasedParams)) {
          if (
            aliasedParams["path"] instanceof Set ||
            Object.prototype.toString.call(aliasedParams["path"]) ===
              "[object Set]"
          ) {
            aliasedParams = {
              ...aliasedParams,
              path: Array.from(aliasedParams["path"] as Iterable<unknown>),
            };
          } else if (
            aliasedParams["path"] instanceof Map ||
            Object.prototype.toString.call(aliasedParams["path"]) ===
              "[object Map]"
          ) {
            aliasedParams = {
              ...aliasedParams,
              path: Object.fromEntries(
                aliasedParams["path"] as Iterable<[string, unknown]>,
              ),
            };
          }
        }
        if (isRecord(aliasedParams) && Array.isArray(aliasedParams["path"])) {
          const pathArr = aliasedParams["path"];
          if (pathArr.length === 1 && typeof pathArr[0] === "string") {
            aliasedParams = {
              ...aliasedParams,
              path: pathArr[0],
            };
          } else if (
            aliasedParams["sets"] === undefined &&
            pathArr.length > 0 &&
            pathArr.every(
              (item) =>
                isRecord(item) &&
                (typeof item["path"] === "string" ||
                  typeof item["jsonPath"] === "string"),
            )
          ) {
            const rest: Record<string, unknown> = {
              ...aliasedParams,
              sets: pathArr,
            };
            delete rest["path"];
            aliasedParams = rest;
          }
        } else if (
          isRecord(aliasedParams) &&
          isRecord(aliasedParams["path"]) &&
          aliasedParams["sets"] === undefined
        ) {
          const rest: Record<string, unknown> = {
            ...aliasedParams,
            sets: aliasedParams["path"],
          };
          delete rest["path"];
          aliasedParams = rest;
        } else if (
          isRecord(aliasedParams) &&
          typeof aliasedParams["path"] === "string" &&
          aliasedParams["sets"] === undefined &&
          aliasedParams["value"] === undefined
        ) {
          const trimmedPath = aliasedParams["path"].trim();
          if (
            (trimmedPath.startsWith("[") && trimmedPath.endsWith("]")) ||
            (trimmedPath.startsWith("{") && trimmedPath.endsWith("}"))
          ) {
            try {
              const parsed: unknown = JSON.parse(trimmedPath);
              if (Array.isArray(parsed) || isRecord(parsed)) {
                const rest: Record<string, unknown> = {
                  ...aliasedParams,
                  sets: parsed,
                };
                delete rest["path"];
                aliasedParams = rest;
              }
            } catch {
              // Fall through to Zod validation
            }
          }
        }
        aliasedParams = unwrapSinglePathParam(aliasedParams);
        input = JsonSetSchema.parse(aliasedParams);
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
        );
        if (tableError) return tableError;

        const resolvedTarget = await resolveConvenienceTableTarget(
          adapter,
          input.table,
        );
        const safeTable = resolvedTarget.safeTable;
        if (
          unquoteIdentifier(
            quoteTableColumn(input.column, resolvedTarget.table),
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

        // We only use the first path to decide the default object type if column is null
        const firstPath = serializedSets[0]?.path ?? "$";
        const isArrayPath = firstPath.startsWith("$[");
        const defaultJson = isArrayPath ? "[]" : "{}";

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
          input.expectedVersion !== undefined
            ? ", _version = _version + 1"
            : "";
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
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      let input;
      try {
        let aliasedParams = unwrapSingleStringFields(
          preprocessTableParams(
            resolveConditionsPolymorphism(
              resolveAliases(params, {
                tableName: "table",
                name: "table",
                tbl: "table",
                columnName: "column",
                col: "column",
                field: "column",
                jsonColumn: "column",
                dataColumn: "column",
                jsonPath: "path",
                targetPath: "path",
                objectPath: "path",
                arrayPath: "path",
                jsonPaths: "paths",
                keys: "paths",
                condition: "conditions",
                filter: "conditions",
                where: "whereClause",
                version: "expectedVersion",
              }),
            ),
          ),
          ["table", "column"],
        );
        aliasedParams = await resolveAttachedSchemaPositionalShift(
          adapter,
          aliasedParams,
          "path",
        );
        aliasedParams = await resolveDottedTableColumnParam(
          adapter,
          aliasedParams,
          "paths",
        );
        if (
          isRecord(aliasedParams) &&
          (aliasedParams["path"] instanceof Set ||
            Object.prototype.toString.call(aliasedParams["path"]) ===
              "[object Set]")
        ) {
          aliasedParams = {
            ...aliasedParams,
            path: Array.from(aliasedParams["path"] as Iterable<unknown>),
          };
        }
        if (isRecord(aliasedParams) && Array.isArray(aliasedParams["path"])) {
          const pathArr = aliasedParams["path"];
          if (pathArr.length === 1 && typeof pathArr[0] === "string") {
            aliasedParams = {
              ...aliasedParams,
              path: pathArr[0],
            };
          } else if (aliasedParams["paths"] === undefined) {
            const rest: Record<string, unknown> = {
              ...aliasedParams,
              paths: pathArr,
            };
            delete rest["path"];
            aliasedParams = rest;
          }
        }
        input = JsonRemoveSchema.parse(aliasedParams);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        const paths: string[] = [];
        if (input.path !== undefined) {
          const trimmedPath = input.path.trim();
          let expanded = false;
          if (trimmedPath.startsWith("[") && trimmedPath.endsWith("]")) {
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
          } else if (trimmedPath.includes(",")) {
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
        );
        if (tableError) return tableError;

        const resolvedTarget = await resolveConvenienceTableTarget(
          adapter,
          input.table,
        );
        const safeTable = resolvedTarget.safeTable;
        if (
          unquoteIdentifier(
            quoteTableColumn(input.column, resolvedTarget.table),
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

function validateJsonReadPath(path: string, toolName: string): void {
  validateJsonPath(path);
  const unquotedPath = path.replace(
    /\."(?:[^"\\]|\\.)*"|\.'(?:[^'\\]|\\.)*'|\["(?:[^"\\]|\\.)*"\]|\['(?:[^'\\]|\\.)*'\]/g,
    "",
  );
  if (unquotedPath.includes("[*]")) {
    throw new ValidationError(
      `SQLite ${toolName} does not support wildcard '[*]' paths. Use sqlite_json_each or specify an array index like $[0].`,
      "INVALID_JSON_PATH",
    );
  }
  if (/\[-\d+\]/.test(unquotedPath)) {
    throw new ValidationError(
      `SQLite ${toolName} does not support negative array indices like $[-1]. Use $[#-1] to index from the end of an array.`,
      "INVALID_JSON_PATH",
    );
  }
  if (unquotedPath.includes("[#]")) {
    throw new ValidationError(
      `SQLite ${toolName} does not support '[#]' append paths. Use $[#-1] to reference the last element of an array.`,
      "INVALID_JSON_PATH",
    );
  }
}

/**
 * Get JSON value type
 */
export function createJsonTypeTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_json_type",
    description:
      "Get the JSON type (null, true, false, integer, real, text, array, object) at a path.",
    group: "json",
    inputSchema: JsonTypeSchema,
    outputSchema: JsonTypeOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("JSON Type"),
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      let input;
      try {
        let aliasedParams = unwrapSingleStringFields(
          preprocessTableParams(
            resolveConditionsPolymorphism(
              resolveAliases(params, {
                tableName: "table",
                name: "table",
                tbl: "table",
                columnName: "column",
                col: "column",
                field: "column",
                jsonColumn: "column",
                dataColumn: "column",
                jsonPath: "path",
                arrayPath: "path",
                targetPath: "path",
                objectPath: "path",
                selectPath: "path",
                selectPaths: "path",
                paths: "path",
                expr: "path",
                expression: "path",
                condition: "conditions",
                filter: "conditions",
                where: "whereClause",
                maxResults: "limit",
                maxRows: "limit",
                topK: "limit",
                skip: "offset",
                pageOffset: "offset",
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
        input = JsonTypeSchema.parse(aliasedParams);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        const path = input.path ?? "$";
        validateJsonReadPath(path, "json_type");

        const tableError = await validateConvenienceTableExists(
          adapter,
          input.table,
        );
        if (tableError) return tableError;

        const resolvedTarget = await resolveConvenienceTableTarget(
          adapter,
          input.table,
        );
        const safeTable = resolvedTarget.safeTable;
        const { safeColumn, normalizedConditions } =
          await resolveValidatedColumnAndConditions(
            adapter,
            input.table,
            resolvedTarget,
            input.column,
            input.conditions,
          );

        const health =
          typeof adapter.getHealth === "function"
            ? await adapter.getHealth()
            : { version: "3.46.0" };
        const version = health.version || "0.0.0";
        let jsonValidCheck = `json_valid(${safeColumn})`;
        const match = /^(\d+)\.(\d+)/.exec(version);
        if (match && isJsonbSupported()) {
          const major = parseInt(match[1] || "0", 10);
          const minor = parseInt(match[2] || "0", 10);
          if (major > 3 || (major === 3 && minor >= 45)) {
            jsonValidCheck = `json_valid(${safeColumn}, 9)`;
          }
        }

        let sql = `SELECT CASE WHEN ${safeColumn} IS NULL THEN NULL WHEN COALESCE(${jsonValidCheck}, 0) = 0 THEN 'invalid' ELSE json_type(${safeColumn}, ?) END as type FROM ${safeTable}`;
        queryParams.push(path);
        if (normalizedConditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(
            normalizedConditions,
            getWhereClause(input),
          );
          if (whereSql !== "") {
            sql += ` WHERE ${whereSql}`;
            queryParams.push(...whereParams);
          }
        }

        sql += ` LIMIT ? OFFSET ?`;
        queryParams.push(input.limit, input.offset);

        const result = await adapter.executeReadQuery(sql, queryParams);

        return {
          success: true,
          rowCount: result.rows?.length ?? 0,
          types: result.rows?.map((r) => r["type"]),
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Get JSON array length
 */
export function createJsonArrayLengthTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_json_array_length",
    description: "Get the length of a JSON array at the specified path.",
    group: "json",
    inputSchema: JsonArrayLengthSchema,
    outputSchema: JsonArrayLengthOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Array Length"),
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      let input;
      try {
        let aliasedParams = unwrapSingleStringFields(
          preprocessTableParams(
            resolveConditionsPolymorphism(
              resolveAliases(params, {
                tableName: "table",
                name: "table",
                tbl: "table",
                columnName: "column",
                col: "column",
                field: "column",
                jsonColumn: "column",
                dataColumn: "column",
                jsonPath: "path",
                arrayPath: "path",
                targetPath: "path",
                objectPath: "path",
                selectPath: "path",
                selectPaths: "path",
                paths: "path",
                expr: "path",
                expression: "path",
                condition: "conditions",
                filter: "conditions",
                where: "whereClause",
                maxResults: "limit",
                maxRows: "limit",
                topK: "limit",
                skip: "offset",
                pageOffset: "offset",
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
        input = JsonArrayLengthSchema.parse(aliasedParams);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        const path = input.path ?? "$";
        validateJsonReadPath(path, "json_array_length");

        const tableError = await validateConvenienceTableExists(
          adapter,
          input.table,
        );
        if (tableError) return tableError;

        const resolvedTarget = await resolveConvenienceTableTarget(
          adapter,
          input.table,
        );
        const safeTable = resolvedTarget.safeTable;
        const { safeColumn, normalizedConditions } =
          await resolveValidatedColumnAndConditions(
            adapter,
            input.table,
            resolvedTarget,
            input.column,
            input.conditions,
          );

        const health =
          typeof adapter.getHealth === "function"
            ? await adapter.getHealth()
            : { version: "3.46.0" };
        const version = health.version || "0.0.0";
        let jsonValidCheck = `json_valid(${safeColumn})`;
        const match = /^(\d+)\.(\d+)/.exec(version);
        if (match && isJsonbSupported()) {
          const major = parseInt(match[1] || "0", 10);
          const minor = parseInt(match[2] || "0", 10);
          if (major > 3 || (major === 3 && minor >= 45)) {
            jsonValidCheck = `json_valid(${safeColumn}, 9)`;
          }
        }

        let sql = `SELECT CASE WHEN ${safeColumn} IS NULL OR COALESCE(${jsonValidCheck}, 0) = 0 THEN NULL ELSE json_array_length(${safeColumn}, ?) END as length FROM ${safeTable}`;
        queryParams.push(path);
        if (normalizedConditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(
            normalizedConditions,
            getWhereClause(input),
          );
          if (whereSql !== "") {
            sql += ` WHERE ${whereSql}`;
            queryParams.push(...whereParams);
          }
        }

        sql += ` LIMIT ? OFFSET ?`;
        queryParams.push(input.limit, input.offset);

        const result = await adapter.executeReadQuery(sql, queryParams);

        return {
          success: true,
          rowCount: result.rows?.length ?? 0,
          lengths: result.rows?.map((r) => r["length"]),
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

function validateJsonArrayAppendPath(path: string): string {
  validateJsonPath(path);
  const unquotedPath = path.replace(
    /\."(?:[^"\\]|\\.)*"|\.'(?:[^'\\]|\\.)*'/g,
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
    /\."(?:[^"\\]|\\.)*"|\.'(?:[^'\\]|\\.)*'/g,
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
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      let input;
      try {
        let aliasedParams = unwrapSingleStringFields(
          preprocessTableParams(
            resolveConditionsPolymorphism(
              resolveAliases(params, {
                tableName: "table",
                name: "table",
                tbl: "table",
                columnName: "column",
                col: "column",
                field: "column",
                jsonColumn: "column",
                dataColumn: "column",
                jsonPath: "path",
                arrayPath: "path",
                targetPath: "path",
                objectPath: "path",
                paths: "path",
                newValue: "value",
                data: "value",
                item: "value",
                element: "value",
                condition: "conditions",
                filter: "conditions",
                where: "whereClause",
                version: "expectedVersion",
              }),
            ),
          ),
          ["table", "column"],
        );
        aliasedParams = await resolveAttachedSchemaPositionalShift(
          adapter,
          aliasedParams,
          "path",
        );
        aliasedParams = await resolveDottedTableColumnParam(
          adapter,
          aliasedParams,
          "value",
        );
        aliasedParams = unwrapSinglePathParam(aliasedParams);
        input = JsonArrayAppendSchema.parse(aliasedParams);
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
        );
        if (tableError) return tableError;

        const resolvedTarget = await resolveConvenienceTableTarget(
          adapter,
          input.table,
        );
        const safeTable = resolvedTarget.safeTable;
        if (
          unquoteIdentifier(
            quoteTableColumn(input.column, resolvedTarget.table),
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

