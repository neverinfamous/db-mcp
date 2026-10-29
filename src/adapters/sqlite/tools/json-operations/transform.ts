import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import crypto from "crypto";
import {
  JsonNormalizeColumnOutputSchema,
  JsonbConvertOutputSchema,
} from "../../schemas/json.js";
/**
 * JSON Transform Tools
 *
 * Pretty print, JSONB conversion, storage analysis, column normalization.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly, write } from "../../../../utils/annotations.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import { validateColumnExists } from "../column-validation.js";
import {
  formatHandlerError,
  ValidationError,
  ConflictError,
} from "../../../../utils/errors/index.js";
import {
  normalizeJson,
  isJsonbSupported,
  detectJsonStorageFormat,
} from "../../json-utils.js";
import {
  JsonPrettyOutputSchema,
  JsonStorageInfoOutputSchema,
} from "../../schemas/json.js";
import {
  JsonPrettySchema,
  JsonbConvertSchema,
  JsonStorageInfoSchema,
  JsonNormalizeColumnSchema,
} from "../../schemas/json.js";
import { Buffer } from "node:buffer";
import { resolveAliases } from "../../types.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { isDateObject, serializeJson } from "../json-helpers/helpers.js";
import {
  toBinaryOrStringInput,
  findInvalidJsonJsValue,
  resolveConditionsPolymorphism,
  unwrapSingleStringFields,
  resolveAttachedSchemaPositionalShift,
  resolveDottedTableColumnParam,
  resolveValidatedColumnAndConditions,
} from "./helpers.js";
import {
  preprocessTableParams,
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "../core/convenience-schemas.js";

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

async function hasOccVersionColumn(
  adapter: SqliteAdapter,
  table: string,
  schema: string,
): Promise<boolean> {
  try {
    const res = await adapter.executeReadQuery(
      "SELECT name FROM pragma_table_xinfo(?, ?) WHERE LOWER(name) = '_version' LIMIT 1",
      [table, schema],
    );
    return (res.rows ?? []).some(
      (r) =>
        typeof r["name"] === "string" &&
        r["name"].toLowerCase() === "_version",
    );
  } catch {
    return false;
  }
}

function prettyPrintJsonString(jsonStr: string): string {
  const marker = `__BIGINT_${crypto.randomUUID().replace(/-/g, "")}_`;
  const parsed: unknown = JSON.parse(
    jsonStr,
    (_key: string, value: unknown, context?: { source?: string }) => {
      if (
        context?.source &&
        /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(context.source)
      ) {
        return `${marker}${context.source}__`;
      }
      return value;
    },
  );
  let pretty = JSON.stringify(parsed, null, 2);
  const regex = new RegExp(
    `"${marker}(-?\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?)__"`,
    "g",
  );
  pretty = pretty.replace(regex, "$1");
  return pretty;
}

export function createJsonPrettyTool(adapter?: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_json_pretty",
    description: "Format JSON string with indentation for readability.",
    group: "json",
    inputSchema: JsonPrettySchema,
    outputSchema: JsonPrettyOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("JSON Pretty"),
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
              suggestion: "Provide a JSON string, object, or buffer to format.",
            },
          );
        }
        input = JsonPrettySchema.parse(aliasedParams);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        const rawJson = input.json;
        let jsonStr: string;

        if (typeof rawJson === "string") {
          jsonStr = rawJson;
        } else {
          const binaryVal = toBinaryOrStringInput(rawJson);
          if (binaryVal !== undefined && typeof binaryVal !== "string") {
            const utf8Str = Buffer.from(binaryVal).toString("utf8");
            const looksLikeNonNumericJson =
              /^\s*(?:\{|\[|"|true\b|false\b|null\b)/.test(utf8Str);
            if (looksLikeNonNumericJson) {
              try {
                const formatted = prettyPrintJsonString(utf8Str);
                return {
                  success: true,
                  formatted,
                };
              } catch {
                // Fall through to SQLite JSONB validation
              }
            }
            if (adapter !== undefined) {
              try {
                const res = await adapter.executeReadQuery(
                  "SELECT CASE WHEN COALESCE(json_valid(?, 8), 0) = 1 THEN json(?) ELSE NULL END as text_json",
                  [binaryVal, binaryVal],
                );
                const textJson = res.rows?.[0]?.["text_json"];
                if (typeof textJson === "string") {
                  return {
                    success: true,
                    formatted: prettyPrintJsonString(textJson),
                  };
                }
              } catch {
                // Fall through to utf8Str parsing
              }
            }
            const formatted = prettyPrintJsonString(utf8Str);
            return {
              success: true,
              formatted,
            };
          } else if (
            Array.isArray(rawJson) ||
            rawJson instanceof Set ||
            rawJson instanceof Map ||
            Object.prototype.toString.call(rawJson) === "[object Set]" ||
            Object.prototype.toString.call(rawJson) === "[object Map]" ||
            (isRecord(rawJson) &&
              !isDateObject(rawJson) &&
              !(rawJson instanceof RegExp))
          ) {
            const invalidJsMsg = findInvalidJsonJsValue(rawJson);
            if (invalidJsMsg !== null) {
              return {
                success: false,
                error: invalidJsMsg,
                code: "MALFORMED_JSON",
                category: "validation",
                suggestion:
                  "The JSON data provided is malformed. Ensure the input string is valid JSON.",
                recoverable: false,
              };
            }
            jsonStr = serializeJson(rawJson);
          } else {
            throw new ValidationError(
              "Expected string, object, or buffer for parameter 'json'",
              "VALIDATION_ERROR",
            );
          }
        }

        const pretty = prettyPrintJsonString(jsonStr);
        return {
          success: true,
          formatted: pretty,
        };
      } catch (error: unknown) {
        if (error instanceof SyntaxError) {
          return {
            success: false,
            error: error.message,
            code: "MALFORMED_JSON",
            category: "validation",
            suggestion:
              "The JSON data provided is malformed. Ensure the input string is valid JSON.",
            recoverable: false,
          };
        }
        if (
          error instanceof Error &&
          error.message === "Maximum call stack size exceeded"
        ) {
          return {
            success: false,
            error:
              "JSON is too deeply nested and exceeded the parsing stack limits.",
            code: "MALFORMED_JSON",
            category: "validation",
            suggestion:
              "The JSON data provided is too deeply nested. Ensure the input string is not excessively deep.",
            recoverable: false,
          };
        }
        return formatHandlerError(error);
      }
    },
  };
}

// =============================================================================
// JSONB Tools
// =============================================================================

/**
 * Convert text JSON column to JSONB binary format
 */
export function createJsonbConvertTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_jsonb_convert",
    description:
      "Convert a text JSON column to JSONB binary format for faster processing. Requires SQLite 3.45+.",
    group: "json",
    inputSchema: JsonbConvertSchema,
    outputSchema: JsonbConvertOutputSchema,
    requiredScopes: ["write"],
    annotations: write("JSONB Convert"),
    handler: async (params: unknown, _context: RequestContext) => {
      let input;
      try {
        const aliasedParams = await resolveDottedTableColumnParam(
          adapter,
          await resolveAttachedSchemaPositionalShift(
            adapter,
            unwrapSingleStringFields(
              preprocessTableParams(
                resolveConditionsPolymorphism(
                  resolveAliases(params, {
                    tableName: "table",
                    name: "table",
                    tbl: "table",
                    collection: "table",
                    collectionName: "table",
                    columnName: "column",
                    col: "column",
                    jsonColumn: "column",
                    field: "column",
                    dataColumn: "column",
                    condition: "conditions",
                    filter: "conditions",
                    where: "whereClause",
                    version: "expectedVersion",
                  }),
                ),
              ),
              ["table", "column"],
            ),
            "whereClause",
          ),
          "expectedVersion",
        );
        input = JsonbConvertSchema.parse(aliasedParams);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        const tableError = await validateConvenienceTableExists(
          adapter,
          input.table,
        );
        if (tableError) return tableError;

        const resolvedTarget = await resolveConvenienceTableTarget(
          adapter,
          input.table,
        );
        const table = resolvedTarget.safeTable;
        const tableName = resolvedTarget.table;
        if (tableName.toLowerCase().startsWith("sqlite_")) {
          throw new ValidationError(
            "Cannot modify system tables",
            "VALIDATION_ERROR",
          );
        }

        if (unquoteIdentifier(input.column).toLowerCase() === "_version") {
          throw new ValidationError(
            "Cannot convert _version column to JSONB. It is managed automatically by OCC triggers.",
            "VALIDATION_ERROR",
          );
        }

        const tableTypeInfo = await adapter.executeReadQuery(
          "SELECT type, schema, strict FROM pragma_table_list WHERE LOWER(name) = LOWER(?) AND LOWER(schema) = LOWER(?)",
          [tableName, resolvedTarget.schema],
        );
        const resolvedRow = tableTypeInfo.rows?.[0];
        const tableType = resolvedRow?.["type"];
        const isStrict = Number(resolvedRow?.["strict"] ?? 0) === 1;
        if (tableType === "view") {
          throw new ValidationError(
            "Cannot convert columns in a view",
            "VALIDATION_ERROR",
          );
        }
        if (tableType === "virtual" || tableType === "shadow") {
          throw new ValidationError(
            `Cannot convert columns in a ${tableType} table`,
            "VALIDATION_ERROR",
          );
        }

        const { safeColumn: column, normalizedConditions } =
          await resolveValidatedColumnAndConditions(
            adapter,
            input.table,
            resolvedTarget,
            input.column,
            input.conditions,
          );

        if (unquoteIdentifier(column).toLowerCase() === "_version") {
          throw new ValidationError(
            "Cannot convert _version column to JSONB. It is managed automatically by OCC triggers.",
            "VALIDATION_ERROR",
          );
        }

        const colXInfo = await adapter.executeReadQuery(
          "SELECT type, hidden FROM pragma_table_xinfo(?, ?) WHERE LOWER(name) = LOWER(?)",
          [tableName, resolvedTarget.schema, unquoteIdentifier(column)],
        );
        const colInfoRow = colXInfo.rows?.[0];
        const colHidden = Number(colInfoRow?.["hidden"] ?? 0);
        if (colHidden === 2 || colHidden === 3) {
          throw new ValidationError(
            `Cannot convert generated column '${unquoteIdentifier(column)}' to JSONB`,
            "VALIDATION_ERROR",
          );
        }
        if (isStrict && typeof colInfoRow?.["type"] === "string") {
          const colDeclaredType = colInfoRow["type"].trim().toUpperCase();
          if (
            colDeclaredType !== "" &&
            colDeclaredType !== "BLOB" &&
            colDeclaredType !== "ANY"
          ) {
            throw new ValidationError(
              `Cannot convert '${unquoteIdentifier(column)}' (${colDeclaredType}) to binary JSONB in STRICT table '${tableName}'. STRICT tables only allow binary JSONB in BLOB or ANY columns.`,
              "VALIDATION_ERROR",
            );
          }
        }

        // Check JSONB support
        if (!isJsonbSupported()) {
          throw new ValidationError(
            "JSONB not supported (requires SQLite 3.45+)",
            "FEATURE_UNAVAILABLE",
            {
              suggestion:
                "Current SQLite version does not support JSONB. Data remains as text JSON.",
            },
          );
        }

        const health =
          typeof adapter.getHealth === "function"
            ? await adapter.getHealth()
            : { version: "3.46.0" };
        const version = health.version || "0.0.0";
        let isValidExpr = `json_error_position(${column}) = 0`;
        let textJsonCheck = `typeof(${column}) IN ('text', 'blob') AND json_valid(${column}) = 1`;
        const match = /^(\d+)\.(\d+)/.exec(version);
        if (match) {
          const major = parseInt(match[1] || "0", 10);
          const minor = parseInt(match[2] || "0", 10);
          if (major > 3 || (major === 3 && minor >= 45)) {
            isValidExpr = `COALESCE(json_valid(${column}, 9), 0) != 0`;
            textJsonCheck = `typeof(${column}) IN ('text', 'blob') AND COALESCE(json_valid(${column}, 1), 0) != 0 AND COALESCE(json_valid(${column}, 8), 0) = 0`;
          }
        }

        // First, check matching rows and invalid JSON to provide a better hint and accurate OCC detection
        let countSql = `SELECT count(*) as total, sum(CASE WHEN typeof(${column}) IN ('text', 'blob') AND NOT (${isValidExpr}) THEN 1 ELSE 0 END) as invalidCount FROM ${table}`;
        const whereParamsList: unknown[] = [];
        let baseWhere = "";

        if (normalizedConditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(
            normalizedConditions,
            getWhereClause(input),
          );
          if (whereSql !== "") {
            baseWhere = whereSql;
            whereParamsList.push(...whereParams);
          }
        }

        if (input.expectedVersion === undefined) {
          const isVersioned = await hasOccVersionColumn(
            adapter,
            resolvedTarget.table,
            resolvedTarget.schema,
          );
          if (isVersioned) {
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
        }

        const countWhereParts: string[] = [];
        const countParams: unknown[] = [...whereParamsList];
        if (baseWhere !== "") {
          countWhereParts.push(`(${baseWhere})`);
        }
        if (input.expectedVersion !== undefined) {
          countWhereParts.push(`typeof(_version) = 'integer' AND _version = ?`);
          countParams.push(input.expectedVersion);
        }
        if (countWhereParts.length > 0) {
          countSql += ` WHERE ${countWhereParts.join(" AND ")}`;
        }

        let invalidCount = 0;
        let matchedTotal: number | undefined;
        try {
          const countResult = await adapter.executeReadQuery(
            countSql,
            countParams,
          );
          const firstRow = countResult.rows?.[0];
          if (firstRow !== undefined) {
            const rawTotal = firstRow["total"];
            if (rawTotal != null) {
              matchedTotal = Number(rawTotal);
            }
            const rawInvalid = firstRow["invalidCount"];
            invalidCount = rawInvalid != null ? Number(rawInvalid) : 0;
          }
        } catch {
          // Ignore count errors, e.g., if column doesn't exist, the update will throw
        }

        const versionUpdate =
          input.expectedVersion !== undefined ? ", _version = _version + 1" : "";
        let sql = `UPDATE ${table} SET ${column} = jsonb(${column})${versionUpdate} WHERE ${textJsonCheck}`;
        const writeParams: unknown[] = [...whereParamsList];
        if (baseWhere !== "") {
          sql += ` AND (${baseWhere})`;
        }
        if (input.expectedVersion !== undefined) {
          sql += ` AND typeof(_version) = 'integer' AND _version = ?`;
          writeParams.push(input.expectedVersion);
        }

        const result = await adapter.executeWriteQuery(sql, writeParams);

        if (
          result.rowsAffected === 0 &&
          input.expectedVersion !== undefined &&
          (matchedTotal === 0 || matchedTotal === undefined)
        ) {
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

        let hint = undefined;
        if (invalidCount > 0) {
          hint = `Skipped ${invalidCount} rows with malformed JSON.`;
        }

        return {
          success: true,
          message: `Converted ${result.rowsAffected} rows to JSONB format`,
          rowsAffected: result.rowsAffected,
          hint,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Get storage format info for a JSON column
 */
export function createJsonStorageInfoTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_json_storage_info",
    description:
      "Analyze storage format of a JSON column (text vs JSONB) and report statistics.",
    group: "json",
    inputSchema: JsonStorageInfoSchema,
    outputSchema: JsonStorageInfoOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("JSON Storage Info"),
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      let input;
      try {
        const aliasedParams = await resolveDottedTableColumnParam(
          adapter,
          await resolveAttachedSchemaPositionalShift(
            adapter,
            unwrapSingleStringFields(
              preprocessTableParams(
                resolveConditionsPolymorphism(
                  resolveAliases(params, {
                    tableName: "table",
                    name: "table",
                    tbl: "table",
                    collection: "table",
                    collectionName: "table",
                    columnName: "column",
                    col: "column",
                    jsonColumn: "column",
                    field: "column",
                    dataColumn: "column",
                    sample: "sampleSize",
                    limit: "sampleSize",
                    maxRows: "sampleSize",
                    maxResults: "sampleSize",
                    topK: "sampleSize",
                    condition: "conditions",
                    filter: "conditions",
                    where: "whereClause",
                  }),
                ),
              ),
              ["table", "column"],
            ),
            "sampleSize",
          ),
          "sampleSize",
        );
        input = JsonStorageInfoSchema.parse(aliasedParams);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        const tableError = await validateConvenienceTableExists(
          adapter,
          input.table,
        );
        if (tableError) return tableError;

        const resolvedTarget = await resolveConvenienceTableTarget(
          adapter,
          input.table,
        );
        const table = resolvedTarget.safeTable;
        const { safeColumn: col, normalizedConditions } =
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
        let isValidExpr = `json_valid(${col})`;
        let textCheck = `json_valid(${col}) != 0`;
        let jsonbCheck = `0`;
        let blobTextCheck = `${isValidExpr} != 0`;
        const match = /^(\d+)\.(\d+)/.exec(version);
        if (match) {
          const major = parseInt(match[1] || "0", 10);
          const minor = parseInt(match[2] || "0", 10);
          if (major > 3 || (major === 3 && minor >= 45)) {
            isValidExpr = `json_valid(${col}, 9)`;
            textCheck = `json_valid(${col}, 1) != 0`;
            jsonbCheck = `json_valid(${col}, 8) != 0`;
            blobTextCheck = `json_valid(${col}, 1) != 0 AND json_valid(${col}, 8) = 0`;
          }
        }

        let baseWhere = "";
        if (normalizedConditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(
            normalizedConditions,
            getWhereClause(input),
          );
          if (whereSql !== "") {
            baseWhere = `WHERE ${whereSql}`;
            queryParams.push(...whereParams);
          }
        }

        // Push aggregation into SQLite to avoid OOM on large JSON payloads
        const sql = `
          SELECT 
            COUNT(*) as total,
            SUM(CASE WHEN typeof(${col}) = 'text' AND COALESCE(${textCheck}, 0) THEN 1 
                     WHEN typeof(${col}) = 'blob' AND COALESCE(${blobTextCheck}, 0) THEN 1 ELSE 0 END) as textCount,
            SUM(CASE WHEN typeof(${col}) = 'blob' AND COALESCE(${jsonbCheck}, 0) THEN 1 ELSE 0 END) as jsonbCount,
            SUM(CASE WHEN ${col} IS NULL THEN 1 ELSE 0 END) as nullCount,
            SUM(CASE WHEN typeof(${col}) NOT IN ('text', 'blob', 'null') THEN 1 ELSE 0 END) as unknownCount,
            SUM(CASE WHEN typeof(${col}) IN ('text', 'blob') AND COALESCE(${isValidExpr}, 0) = 0 THEN 1 ELSE 0 END) as invalidCount
          FROM (SELECT ${col} FROM ${table} ${baseWhere} LIMIT ${input.sampleSize})
        `;
        const result = await adapter.executeReadQuery(sql, queryParams);

        const row = result.rows?.[0] ?? {};
        const textCount = Number(row["textCount"] ?? 0);
        const jsonbCount = Number(row["jsonbCount"] ?? 0);
        const nullCount = Number(row["nullCount"] ?? 0);
        const unknownCount = Number(row["unknownCount"] ?? 0);
        const invalidCount = Number(row["invalidCount"] ?? 0);
        const total = Number(row["total"] ?? 0);

        let isStrictNonBlobCol = false;
        try {
          const tableTypeInfo = await adapter.executeReadQuery(
            "SELECT strict FROM pragma_table_list WHERE LOWER(name) = LOWER(?) AND LOWER(schema) = LOWER(?)",
            [resolvedTarget.table, resolvedTarget.schema],
          );
          if (Number(tableTypeInfo.rows?.[0]?.["strict"] ?? 0) === 1) {
            const colXInfo = await adapter.executeReadQuery(
              "SELECT type FROM pragma_table_xinfo(?, ?) WHERE LOWER(name) = LOWER(?)",
              [
                resolvedTarget.table,
                resolvedTarget.schema,
                unquoteIdentifier(col),
              ],
            );
            const colTypeVal = colXInfo.rows?.[0]?.["type"];
            if (typeof colTypeVal === "string") {
              const colDeclaredType = colTypeVal.trim().toUpperCase();
              if (
                colDeclaredType !== "" &&
                colDeclaredType !== "BLOB" &&
                colDeclaredType !== "ANY"
              ) {
                isStrictNonBlobCol = true;
              }
            }
          }
        } catch {
          // Best-effort STRICT metadata check
        }

        let recommendation = "";
        if (textCount > 0 && jsonbCount > 0) {
          recommendation = `Column has mixed formats (${textCount} text, ${jsonbCount} JSONB). Run sqlite_jsonb_convert to unify.`;
        } else if (jsonbCount === 0 && textCount > 0) {
          recommendation = !isJsonbSupported()
            ? "Column uses text JSON. (JSONB requires SQLite 3.45+)"
            : isStrictNonBlobCol
              ? "Column uses text JSON in a STRICT table column that does not allow BLOB values (use ANY or BLOB column type for JSONB)."
              : "Column uses text JSON. Consider converting to JSONB for better performance.";
        } else if (jsonbCount > 0) {
          recommendation = "Column already uses JSONB format.";
        } else if (invalidCount > 0 || unknownCount > 0) {
          recommendation = "Column contains only malformed JSON or non-JSON data.";
        } else {
          recommendation = "No JSON data found in sample.";
        }

        if (invalidCount > 0 && (textCount > 0 || jsonbCount > 0)) {
          recommendation += ` Warning: found ${invalidCount} rows with malformed JSON.`;
        }

        return {
          success: true,
          jsonbSupported: isJsonbSupported(),
          sampleSize: total,
          formats: {
            text: textCount,
            jsonb: jsonbCount,
            null: nullCount,
            unknown: unknownCount,
            invalid: invalidCount,
          },
          recommendation,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Normalize JSON data in a column for consistent storage
 *
 * Handles both text JSON and JSONB binary format by using SQL's json()
 * function to read the data as text before JavaScript processing.
 */
export function createJsonNormalizeColumnTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_json_normalize_column",
    description:
      "Normalize JSON data in a column (sort keys, compact format) for consistent storage and comparison.",
    group: "json",
    inputSchema: JsonNormalizeColumnSchema,
    outputSchema: JsonNormalizeColumnOutputSchema,
    requiredScopes: ["write"],
    annotations: write("Normalize JSON Column"),
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      let input;
      try {
        const aliasedParams = await resolveDottedTableColumnParam(
          adapter,
          await resolveAttachedSchemaPositionalShift(
            adapter,
            unwrapSingleStringFields(
              preprocessTableParams(
                resolveConditionsPolymorphism(
                  resolveAliases(params, {
                    tableName: "table",
                    name: "table",
                    tbl: "table",
                    collection: "table",
                    collectionName: "table",
                    columnName: "column",
                    col: "column",
                    jsonColumn: "column",
                    field: "column",
                    dataColumn: "column",
                    format: "outputFormat",
                    targetFormat: "outputFormat",
                    mode: "outputFormat",
                    condition: "conditions",
                    filter: "conditions",
                    where: "whereClause",
                    version: "expectedVersion",
                  }),
                ),
              ),
              ["table", "column", "outputFormat"],
            ),
            "outputFormat",
          ),
          "outputFormat",
        );
        input = JsonNormalizeColumnSchema.parse(aliasedParams);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        if (input.outputFormat === "jsonb" && !isJsonbSupported()) {
          throw new ValidationError(
            "JSONB format requires SQLite 3.45.0 or newer",
            "VALIDATION_ERROR",
          );
        }

        const tableError = await validateConvenienceTableExists(
          adapter,
          input.table,
        );
        if (tableError) return tableError;

        const resolvedTarget = await resolveConvenienceTableTarget(
          adapter,
          input.table,
        );
        const table = resolvedTarget.safeTable;
        const tableName = resolvedTarget.table;
        const schema = resolvedTarget.schema;
        if (tableName.toLowerCase().startsWith("sqlite_")) {
          throw new ValidationError(
            "Cannot modify system tables",
            "VALIDATION_ERROR",
          );
        }

        if (unquoteIdentifier(input.column).toLowerCase() === "_version") {
          throw new ValidationError(
            "Cannot normalize _version column. It is managed automatically by OCC triggers.",
            "VALIDATION_ERROR",
          );
        }

        const tableTypeInfo = await adapter.executeReadQuery(
          "SELECT type, schema, wr, strict FROM pragma_table_list WHERE LOWER(name) = LOWER(?) AND LOWER(schema) = LOWER(?)",
          [tableName, schema],
        );
        const resolvedRow = tableTypeInfo.rows?.[0];
        const tableType = resolvedRow?.["type"];
        const isWithoutRowid = Number(resolvedRow?.["wr"] ?? 0) === 1;
        const isStrict = Number(resolvedRow?.["strict"] ?? 0) === 1;
        if (tableType === "view") {
          throw new ValidationError(
            "Cannot normalize columns in a view",
            "VALIDATION_ERROR",
          );
        }
        if (tableType === "virtual" || tableType === "shadow") {
          throw new ValidationError(
            `Cannot normalize columns in a ${tableType} table`,
            "VALIDATION_ERROR",
          );
        }

        const { safeColumn: column, normalizedConditions } =
          await resolveValidatedColumnAndConditions(
            adapter,
            input.table,
            resolvedTarget,
            input.column,
            input.conditions,
          );

        if (unquoteIdentifier(column).toLowerCase() === "_version") {
          throw new ValidationError(
            "Cannot normalize _version column. It is managed automatically by OCC triggers.",
            "VALIDATION_ERROR",
          );
        }

        const colXInfo = await adapter.executeReadQuery(
          "SELECT type, hidden FROM pragma_table_xinfo(?, ?) WHERE LOWER(name) = LOWER(?)",
          [tableName, schema, unquoteIdentifier(column)],
        );
        const colInfoRow = colXInfo.rows?.[0];
        const colHidden = Number(colInfoRow?.["hidden"] ?? 0);
        if (colHidden === 2 || colHidden === 3) {
          throw new ValidationError(
            `Cannot normalize generated column '${unquoteIdentifier(column)}'`,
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
              `Cannot normalize '${unquoteIdentifier(column)}' (${colDeclaredType}) in STRICT table '${tableName}'. STRICT numeric columns cannot store TEXT or BLOB JSON values.`,
              "VALIDATION_ERROR",
            );
          }
          if (
            input.outputFormat === "jsonb" &&
            colDeclaredType !== "BLOB" &&
            colDeclaredType !== "ANY"
          ) {
            throw new ValidationError(
              `Cannot normalize '${unquoteIdentifier(column)}' (${colDeclaredType}) to binary JSONB in STRICT table '${tableName}'. STRICT tables only allow binary JSONB in BLOB or ANY columns.`,
              "VALIDATION_ERROR",
            );
          }
          if (input.outputFormat === "text" && colDeclaredType === "BLOB") {
            throw new ValidationError(
              `Cannot normalize '${unquoteIdentifier(column)}' (BLOB) to text JSON in STRICT table '${tableName}'. STRICT tables do not allow TEXT values in BLOB columns.`,
              "VALIDATION_ERROR",
            );
          }
        }

        if (input.expectedVersion === undefined) {
          const isVersioned = await hasOccVersionColumn(
            adapter,
            resolvedTarget.table,
            resolvedTarget.schema,
          );
          if (isVersioned) {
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
        }

        // Select both the raw column value (to detect JSONB format) and the text
        // representation via json(). Use strict json_valid(..., 9) so corrupt JSONB
        // blobs (X'CC04FFFFFFFF') and JSON5 do not crash json().
        const health =
          typeof adapter.getHealth === "function"
            ? await adapter.getHealth()
            : { version: "3.46.0" };
        const version = health.version || "0.0.0";
        let isValidExpr = `typeof(${column}) IN ('text', 'blob') AND json_valid(${column}) != 0`;
        let isJsonbExpr = `0`;
        const match = /^(\d+)\.(\d+)/.exec(version);
        if (match) {
          const major = parseInt(match[1] || "0", 10);
          const minor = parseInt(match[2] || "0", 10);
          if (major > 3 || (major === 3 && minor >= 45)) {
            isValidExpr = `typeof(${column}) IN ('text', 'blob') AND COALESCE(json_valid(${column}, 9), 0) != 0`;
            isJsonbExpr = `typeof(${column}) = 'blob' AND COALESCE(json_valid(${column}, 8), 0) != 0`;
          }
        }

        // Fetch table info to check for primary keys and unshadowed rowid aliases
        const tableInfo = await adapter.executeReadQuery(
          "SELECT * FROM pragma_table_info(?, ?)",
          [tableName, schema],
        );
        const allColNamesLower = new Set(
          (tableInfo.rows ?? [])
            .filter((r) => typeof r["name"] === "string")
            .map((r) => String(r["name"]).toLowerCase()),
        );
        const unshadowedRowid = !isWithoutRowid
          ? (["_rowid_", "rowid", "oid"] as const).find(
              (alias) => !allColNamesLower.has(alias),
            )
          : undefined;
        const pkColumns = (tableInfo.rows ?? [])
          .filter((r) => Number(r["pk"]) > 0)
          .sort((a, b) => Number(a["pk"]) - Number(b["pk"]))
          .map((r) => String(r["name"]));

        const useRowId = pkColumns.length === 0;
        if (useRowId && unshadowedRowid === undefined) {
          throw new ValidationError(
            `Cannot normalize keyless table '${input.table}' because all SQLite rowid aliases (rowid, _rowid_, oid) are shadowed by user columns`,
            "VALIDATION_ERROR",
          );
        }
        const idColumns = useRowId
          ? [unshadowedRowid ?? "_rowid_"]
          : pkColumns.map((c) => quoteSingleIdentifier(c));
        const selectCols = idColumns
          .map(
            (c, i) =>
              `CASE WHEN typeof(${c}) = 'integer' AND (${c} > 9007199254740991 OR ${c} < -9007199254740991) THEN CAST(${c} AS TEXT) ELSE ${c} END AS _id_${i}_, CASE WHEN typeof(${c}) = 'integer' AND (${c} > 9007199254740991 OR ${c} < -9007199254740991) THEN 1 ELSE 0 END AS _id_bigint_${i}_`,
          )
          .join(", ");
        const rowidFallbackSelect =
          !useRowId && unshadowedRowid !== undefined
            ? `, CASE WHEN typeof(${unshadowedRowid}) = 'integer' AND (${unshadowedRowid} > 9007199254740991 OR ${unshadowedRowid} < -9007199254740991) THEN CAST(${unshadowedRowid} AS TEXT) ELSE ${unshadowedRowid} END AS _mcp_rowid_, CASE WHEN typeof(${unshadowedRowid}) = 'integer' AND (${unshadowedRowid} > 9007199254740991 OR ${unshadowedRowid} < -9007199254740991) THEN 1 ELSE 0 END AS _mcp_rowid_bigint_`
            : "";

        let selectSql = `SELECT ${selectCols}${rowidFallbackSelect}, ${column} as raw_data, typeof(${column}) as raw_type, CASE WHEN ${isValidExpr} THEN json(${column}) ELSE NULL END as json_data, CASE WHEN ${isValidExpr} THEN 1 ELSE 0 END as is_valid, CASE WHEN ${isJsonbExpr} THEN 1 ELSE 0 END as is_jsonb FROM ${table}`;
        const whereClauses: string[] = [];
        if (normalizedConditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(
            normalizedConditions,
            getWhereClause(input),
          );
          if (whereSql !== "") {
            whereClauses.push(`(${whereSql})`);
            queryParams.push(...whereParams);
          }
        }
        if (input.expectedVersion !== undefined) {
          whereClauses.push(`typeof(_version) = 'integer' AND _version = ?`);
          queryParams.push(input.expectedVersion);
        }
        if (whereClauses.length > 0) {
          selectSql += ` WHERE ${whereClauses.join(" AND ")}`;
        }

        const selectResult = await adapter.executeReadQuery(
          selectSql,
          queryParams,
        );
        if (
          (selectResult.rows?.length ?? 0) === 0 &&
          input.expectedVersion !== undefined
        ) {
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

        let normalizedCount = 0;
        let unchangedCount = 0;
        let errorCount = 0;
        let firstError: string | undefined;

        interface RowUpdateItem {
          idValues: unknown[];
          idIsBigint: boolean[];
          rowidFallback: unknown;
          rowidFallbackIsBigint: boolean;
          normalized: string;
        }
        const updatesJsonb: RowUpdateItem[] = [];
        const updatesText: RowUpdateItem[] = [];

        // Normalize each row
        for (const row of selectResult.rows ?? []) {
          const idValues = idColumns.map((_, i) => row[`_id_${i}_`]);
          const idIsBigint = idColumns.map(
            (_, i) => Number(row[`_id_bigint_${i}_`]) === 1,
          );
          const rowidFallback = row["_mcp_rowid_"];
          const rowidFallbackIsBigint =
            Number(row["_mcp_rowid_bigint_"]) === 1;
          const rawData = row["raw_data"];
          const rawType = row["raw_type"];
          const jsonData = row["json_data"];
          const isValid = row["is_valid"];
          const isJsonbCol = row["is_jsonb"];

          if (jsonData === null || jsonData === undefined) {
            if (
              isValid === 0 &&
              rawData !== null &&
              rawData !== undefined &&
              (rawType === undefined ||
                rawType === "text" ||
                rawType === "blob")
            ) {
              errorCount++;
              if (errorCount === 1) {
                firstError = "Malformed JSON data in column";
              }
            } else {
              unchangedCount++;
            }
            continue;
          }

          try {
            const { normalized, wasModified } = normalizeJson(jsonData);

            const wasJsonb =
              isJsonbCol !== undefined
                ? Number(isJsonbCol) === 1
                : detectJsonStorageFormat(rawData) === "jsonb";

            // Determine target format based on outputFormat parameter
            const targetFormat = input.outputFormat ?? "preserve";
            const shouldOutputJsonb =
              targetFormat === "jsonb" ||
              (targetFormat === "preserve" && wasJsonb);

            const needsFormatChange =
              (wasJsonb && targetFormat === "text") ||
              (!wasJsonb && targetFormat === "jsonb");

            const rawTextStr =
              !wasJsonb &&
              (rawData instanceof Buffer || rawData instanceof Uint8Array)
                ? Buffer.from(rawData).toString("utf8")
                : typeof rawData === "string"
                  ? rawData
                  : undefined;
            const isStrictBlob = isStrict && colDeclaredType === "BLOB";
            const isTextButMismatched =
              !wasJsonb &&
              ((rawTextStr !== undefined && rawTextStr !== normalized) ||
                (!isStrictBlob &&
                  (rawData instanceof Buffer || rawData instanceof Uint8Array)));

            if (wasModified || needsFormatChange || isTextButMismatched) {
              const updateItem: RowUpdateItem = {
                idValues,
                idIsBigint,
                rowidFallback,
                rowidFallbackIsBigint,
                normalized,
              };
              if (shouldOutputJsonb) {
                updatesJsonb.push(updateItem);
              } else {
                updatesText.push(updateItem);
              }
            } else {
              unchangedCount++;
            }
          } catch (rowError) {
            errorCount++;
            if (errorCount === 1) {
              firstError =
                rowError instanceof Error ? rowError.message : String(rowError);
            }
          }
        }

        const versionUpdate =
          input.expectedVersion !== undefined ? ", _version = _version + 1" : "";

        const isStrictBlob = isStrict && colDeclaredType === "BLOB";
        const executeBatch = async (
          batchUpdates: RowUpdateItem[],
          isJsonb: boolean,
        ): Promise<void> => {
          const valExpr = isJsonb
            ? "jsonb(?)"
            : isStrictBlob
              ? "CAST(? AS BLOB)"
              : "?";
          const BATCH_SIZE = 50;
          for (let i = 0; i < batchUpdates.length; i += BATCH_SIZE) {
            const batch = batchUpdates.slice(i, i + BATCH_SIZE);
            const hasNullId = batch.some((u) =>
              u.idValues.some((v) => v === null),
            );

            if (idColumns.length === 1 && !hasNullId) {
              const pkCol = idColumns[0];
              const params: unknown[] = [];
              let sql = `UPDATE ${table} SET ${column} = CASE ${pkCol} `;
              for (const u of batch) {
                const idPlaceholder = u.idIsBigint[0]
                  ? "CAST(? AS INTEGER)"
                  : "?";
                sql += `WHEN ${idPlaceholder} THEN ${valExpr} `;
                params.push(u.idValues[0], u.normalized);
              }
              sql += `ELSE ${column} END${versionUpdate} WHERE ${pkCol} IN (`;
              sql +=
                batch
                  .map((u) => (u.idIsBigint[0] ? "CAST(? AS INTEGER)" : "?"))
                  .join(",") + `)`;
              for (const u of batch) params.push(u.idValues[0]);
              if (input.expectedVersion !== undefined) {
                sql += ` AND typeof(_version) = 'integer' AND _version = ?`;
                params.push(input.expectedVersion);
              }

              try {
                await adapter.executeWriteQuery(sql, params);
                normalizedCount += batch.length;
                continue;
              } catch {
                // Fallback to sequential to isolate the error
              }
            }

            // Sequential fallback (also used natively for composite PKs and NULL PKs)
            for (const u of batch) {
              try {
                const whereParts: string[] = [];
                const whereBindParams: unknown[] = [];
                const rowHasNullId = u.idValues.some((v) => v === null);
                if (
                  rowHasNullId &&
                  unshadowedRowid !== undefined &&
                  u.rowidFallback !== undefined &&
                  u.rowidFallback !== null
                ) {
                  const rowidPlaceholder = u.rowidFallbackIsBigint
                    ? "CAST(? AS INTEGER)"
                    : "?";
                  whereParts.push(`${unshadowedRowid} = ${rowidPlaceholder}`);
                  whereBindParams.push(u.rowidFallback);
                } else {
                  idColumns.forEach((c, idx) => {
                    const val = u.idValues[idx];
                    if (val === null) {
                      whereParts.push(`${c} IS NULL`);
                    } else {
                      const valPlaceholder = u.idIsBigint[idx]
                        ? "CAST(? AS INTEGER)"
                        : "?";
                      whereParts.push(`${c} = ${valPlaceholder}`);
                      whereBindParams.push(val);
                    }
                  });
                }
                if (input.expectedVersion !== undefined) {
                  whereParts.push(`typeof(_version) = 'integer' AND _version = ?`);
                  whereBindParams.push(input.expectedVersion);
                }
                const whereClauseStr = whereParts.join(" AND ");
                const updateSql = `UPDATE ${table} SET ${column} = ${valExpr}${versionUpdate} WHERE ${whereClauseStr}`;
                await adapter.executeWriteQuery(updateSql, [
                  u.normalized,
                  ...whereBindParams,
                ]);
                normalizedCount++;
              } catch (rowError) {
                errorCount++;
                if (errorCount === 1) {
                  firstError =
                    rowError instanceof Error
                      ? rowError.message
                      : String(rowError);
                }
              }
            }
          }
        };

        await executeBatch(updatesJsonb, true);
        await executeBatch(updatesText, false);

        const result: Record<string, unknown> = {
          success: true,
          message: `Normalized ${normalizedCount} rows`,
          normalized: normalizedCount,
          unchanged: unchangedCount,
          errors: errorCount,
          total: selectResult.rows?.length ?? 0,
          outputFormat: input.outputFormat ?? "preserve",
        };
        if (firstError) {
          result["firstErrorDetail"] = firstError;
        }
        return result;
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
