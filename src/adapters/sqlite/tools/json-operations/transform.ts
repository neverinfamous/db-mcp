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
import { quoteIdentifier, parseTableReference } from "../../../../utils/identifiers.js";
import { validateColumnExists } from "../column-validation.js";
import {
  formatHandlerError,
  ValidationError,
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
} from "./helpers.js";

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
        const aliasedParams = resolveAliases(params, {
          data: "json",
          value: "json",
          text: "json",
          str: "json",
          input: "json",
          doc: "json",
          document: "json",
        });
        input = JsonPrettySchema.parse(aliasedParams);
        if (input.json === undefined) {
          throw new ValidationError(
            "Missing required parameter: json",
            "VALIDATION_ERROR",
            {
              suggestion: "Provide a JSON string, object, or buffer to format.",
            },
          );
        }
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
            try {
              const formatted = prettyPrintJsonString(utf8Str);
              return {
                success: true,
                formatted,
              };
            } catch (utf8Err: unknown) {
              if (adapter !== undefined) {
                try {
                  const res = await adapter.executeReadQuery(
                    "SELECT json(?) as text_json",
                    [binaryVal],
                  );
                  const textJson = res.rows?.[0]?.["text_json"];
                  if (typeof textJson === "string") {
                    return {
                      success: true,
                      formatted: prettyPrintJsonString(textJson),
                    };
                  }
                } catch {
                  // Fall through to utf8Err handling
                }
              }
              throw utf8Err;
            }
          } else if (
            Array.isArray(rawJson) ||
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
        input = JsonbConvertSchema.parse(params);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        // Validate and quote identifiers
        const table = quoteIdentifier(input.table);
        const column = quoteIdentifier(input.column);
        await validateColumnExists(adapter, input.table, input.column);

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

        // Check if the table is a view
        const parsed = parseTableReference(input.table);
        const schema = parsed.schema;
        const tableName = parsed.table;
        
        let pragmaQuery = "SELECT type, schema FROM pragma_table_list WHERE LOWER(name) = LOWER(?)";
        const pragmaParams: unknown[] = [tableName];
        if (schema) {
          pragmaQuery += " AND LOWER(schema) = LOWER(?)";
          pragmaParams.push(schema);
        }
        const tableTypeInfo = await adapter.executeReadQuery(pragmaQuery, pragmaParams);
        if (tableName.toLowerCase().startsWith("sqlite_")) {
          throw new ValidationError(
            `Cannot modify system tables`,
            "VALIDATION_ERROR"
          );
        }
        
        let resolvedRow = tableTypeInfo.rows?.[0];
        if (tableTypeInfo.rows && tableTypeInfo.rows.length > 1) {
          const tempRow = tableTypeInfo.rows.find((r) => String(r["schema"]).toLowerCase() === "temp");
          const mainRow = tableTypeInfo.rows.find((r) => String(r["schema"]).toLowerCase() === "main");
          resolvedRow = tempRow ?? mainRow ?? tableTypeInfo.rows[0];
        }
        
        const isView = resolvedRow?.["type"] === "view";
        if (isView) {
          throw new ValidationError(
            `Cannot convert columns in a view`,
            "VALIDATION_ERROR"
          );
        }

        const health = typeof adapter.getHealth === 'function' ? await adapter.getHealth() : { version: '3.46.0' };
        const version = health.version || '0.0.0';
        let isValidExpr = `json_error_position(${column}) = 0`;
        let textJsonCheck = `json_valid(${column}) = 1`;
        const match = /^(\d+)\.(\d+)/.exec(version);
        if (match) {
          const major = parseInt(match[1] || '0', 10);
          const minor = parseInt(match[2] || '0', 10);
          if (major > 3 || (major === 3 && minor >= 46)) {
            isValidExpr = `json_valid(${column}, 15) != 0`;
            textJsonCheck = `json_valid(${column}, 3) != 0`;
          }
        }

        // First, check for invalid JSON to provide a better hint
        let countSql = `SELECT count(*) as total, sum(CASE WHEN NOT (${isValidExpr}) THEN 1 ELSE 0 END) as invalidCount FROM ${table}`;
        const countParams: unknown[] = [];
        let baseWhere = "";
        
        if (input.conditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(input.conditions, getWhereClause(input));
          if (whereSql !== "") {
            baseWhere = whereSql;
            countSql += ` WHERE ${whereSql}`;
            countParams.push(...whereParams);
          }
        }

        let invalidCount = 0;
        try {
          const countResult = await adapter.executeReadQuery(countSql, countParams);
          const rawInvalid = countResult.rows?.[0]?.["invalidCount"];
          invalidCount = rawInvalid != null ? Number(rawInvalid) : 0;
        } catch {
          // Ignore count errors, e.g., if column doesn't exist, the update will throw
        }

        let sql = `UPDATE ${table} SET ${column} = jsonb(${column}) WHERE ${textJsonCheck}`;
        if (baseWhere !== "") {
          sql += ` AND (${baseWhere})`;
        }

        const result = await adapter.executeWriteQuery(sql, countParams);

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
        input = JsonStorageInfoSchema.parse(params);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        // Validate identifiers
        const table = quoteIdentifier(input.table);

        // Sample rows to detect format
        const col = quoteIdentifier(input.column);
        await validateColumnExists(adapter, input.table, input.column);
        const health = typeof adapter.getHealth === 'function' ? await adapter.getHealth() : { version: '3.46.0' };
        const version = health.version || '0.0.0';
        let isValidExpr = `json_valid(${col})`;
        let jsonbCheck = `0`;
        let blobTextCheck = `${isValidExpr} != 0`;
        const match = /^(\d+)\.(\d+)/.exec(version);
        if (match) {
          const major = parseInt(match[1] || '0', 10);
          const minor = parseInt(match[2] || '0', 10);
          if (major > 3 || (major === 3 && minor >= 46)) {
            isValidExpr = `json_valid(${col}, 15)`;
            jsonbCheck = `json_valid(${col}, 12) != 0`;
            blobTextCheck = `json_valid(${col}, 3) != 0`;
          } else if (major === 3 && minor === 45) {
            isValidExpr = `json_error_position(${col}) = 0`;
            jsonbCheck = `typeof(${col}) = 'blob'`;
            blobTextCheck = `json_valid(${col}) = 1`;
          }
        }
        
        let baseWhere = "";
        if ("conditions" in input || "whereClause" in input) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(
            input.conditions,
            input.whereClause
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
            SUM(CASE WHEN typeof(${col}) = 'text' AND ${isValidExpr} != 0 THEN 1 
                     WHEN typeof(${col}) = 'blob' AND ${blobTextCheck} THEN 1 ELSE 0 END) as textCount,
            SUM(CASE WHEN typeof(${col}) = 'blob' AND ${jsonbCheck} THEN 1 ELSE 0 END) as jsonbCount,
            SUM(CASE WHEN ${col} IS NULL THEN 1 ELSE 0 END) as nullCount,
            SUM(CASE WHEN typeof(${col}) NOT IN ('text', 'blob', 'null') THEN 1 ELSE 0 END) as unknownCount,
            SUM(CASE WHEN ${isValidExpr} = 0 AND ${col} IS NOT NULL THEN 1 ELSE 0 END) as invalidCount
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

        let recommendation = "";
        if (textCount > 0 && jsonbCount > 0) {
          recommendation = `Column has mixed formats (${textCount} text, ${jsonbCount} JSONB). Run sqlite_jsonb_convert to unify.`;
        } else if (jsonbCount === 0 && textCount > 0) {
          recommendation = isJsonbSupported() 
            ? "Column uses text JSON. Consider converting to JSONB for better performance."
            : "Column uses text JSON. (JSONB requires SQLite 3.45+)";
        } else if (jsonbCount > 0) {
          recommendation = "Column already uses JSONB format.";
        } else if (invalidCount > 0) {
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
        input = JsonNormalizeColumnSchema.parse(params);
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

        // Validate and quote identifiers
        const table = quoteIdentifier(input.table);
        const column = quoteIdentifier(input.column);
        await validateColumnExists(adapter, input.table, input.column);

        // Check if the table is a view
        const parsed = parseTableReference(input.table);
        const schema = parsed.schema;
        const tableName = parsed.table;
        
        let pragmaQuery = "SELECT type, schema FROM pragma_table_list WHERE LOWER(name) = LOWER(?)";
        const pragmaParams: unknown[] = [tableName];
        if (schema) {
          pragmaQuery += " AND LOWER(schema) = LOWER(?)";
          pragmaParams.push(schema);
        }
        const tableTypeInfo = await adapter.executeReadQuery(pragmaQuery, pragmaParams);
        if (tableName.toLowerCase().startsWith("sqlite_")) {
          throw new ValidationError(
            `Cannot modify system tables`,
            "VALIDATION_ERROR"
          );
        }
        
        let resolvedRow = tableTypeInfo.rows?.[0];
        if (tableTypeInfo.rows && tableTypeInfo.rows.length > 1) {
          const tempRow = tableTypeInfo.rows.find((r) => String(r["schema"]).toLowerCase() === "temp");
          const mainRow = tableTypeInfo.rows.find((r) => String(r["schema"]).toLowerCase() === "main");
          resolvedRow = tempRow ?? mainRow ?? tableTypeInfo.rows[0];
        }

        const isView = resolvedRow?.["type"] === "view";
        if (isView) {
          throw new ValidationError(
            `Cannot normalize columns in a view`,
            "VALIDATION_ERROR"
          );
        }

        // Select both the raw column value (to detect JSONB format) and the text
        // representation via json(). This allows us to:
        // 1. Detect if original storage is JSONB (binary blob)
        // 2. Get text JSON for normalization processing
        const health = typeof adapter.getHealth === 'function' ? await adapter.getHealth() : { version: '3.46.0' };
        const version = health.version || '0.0.0';
        let isValidExpr = `json_valid(${column})`;
        const match = /^(\d+)\.(\d+)/.exec(version);
        if (match) {
          const major = parseInt(match[1] || '0', 10);
          const minor = parseInt(match[2] || '0', 10);
          if (major > 3 || (major === 3 && minor >= 46)) {
            isValidExpr = `json_valid(${column}, 15)`;
          } else if (major === 3 && minor === 45) {
            isValidExpr = `json_error_position(${column}) = 0`;
          }
        }
        
        // Fetch table info to check for primary keys
        let tableInfoSql = "SELECT * FROM pragma_table_info(?)";
        const tableInfoParams: unknown[] = [tableName];
        if (schema) {
          tableInfoSql = "SELECT * FROM pragma_table_info(?, ?)";
          tableInfoParams.push(schema);
        }
        const tableInfo = await adapter.executeReadQuery(tableInfoSql, tableInfoParams);
        const pkColumns = (tableInfo.rows ?? [])
          .filter((r) => Number(r["pk"]) > 0)
          .sort((a, b) => Number(a["pk"]) - Number(b["pk"]))
          .map((r) => String(r["name"]));
          
        const useRowId = pkColumns.length === 0;
        const idColumns = useRowId ? ["_rowid_"] : pkColumns.map(c => quoteIdentifier(c));
        const selectCols = idColumns.map((c, i) => `${c} AS _id_${i}_`).join(", ");

        let selectSql = `SELECT ${selectCols}, ${column} as raw_data, CASE WHEN ${isValidExpr} != 0 THEN json(${column}) ELSE NULL END as json_data, CASE WHEN ${isValidExpr} != 0 THEN 1 ELSE 0 END as is_valid FROM ${table}`;
        if (input.conditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(input.conditions, getWhereClause(input));
          if (whereSql !== "") {
            selectSql += ` WHERE ${whereSql}`;
            queryParams.push(...whereParams);
          }
        }

        const selectResult = await adapter.executeReadQuery(
          selectSql,
          queryParams,
        );
        let normalizedCount = 0;
        let unchangedCount = 0;
        let errorCount = 0;
        let firstError: string | undefined;

        const updatesJsonb: { idValues: unknown[]; normalized: string }[] = [];
        const updatesText: { idValues: unknown[]; normalized: string }[] = [];

        // Normalize each row
        for (const row of selectResult.rows ?? []) {
          const idValues = idColumns.map((_, i) => row[`_id_${i}_`]);
          const rawData = row["raw_data"];
          const jsonData = row["json_data"];

          const is_valid = row["is_valid"];

          if (jsonData === null || jsonData === undefined) {
            if (is_valid === 0 && rawData !== null && rawData !== undefined) {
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

            // Detect if original was stored as JSONB (binary blob)
            // If rawData is not a string, it's likely JSONB binary data
            // better-sqlite3 returns JSONB blobs as Buffer objects
            const format = detectJsonStorageFormat(rawData);
            const wasJsonb = format === "jsonb";

            // Determine target format based on outputFormat parameter
            const targetFormat = input.outputFormat ?? "preserve";
            const shouldOutputJsonb =
              targetFormat === "jsonb" ||
              (targetFormat === "preserve" && wasJsonb);

            // Determine if update is needed:
            // - Content was modified (keys reordered, normalized)
            // - Converting from JSONB to text (when outputFormat is 'text')
            // - Converting from text to JSONB (when outputFormat is 'jsonb')
            const needsFormatChange =
              (wasJsonb && targetFormat === "text") ||
              (!wasJsonb && targetFormat === "jsonb");
            
            // If it's stored as text, we must also check if the raw text differs from normalized text
            // (e.g. if the raw text had extra spaces but SQLite's json() already stripped them)
            const isTextButMismatched = !wasJsonb && typeof rawData === "string" && rawData !== normalized;

            if (wasModified || needsFormatChange || isTextButMismatched) {
              if (shouldOutputJsonb) {
                updatesJsonb.push({ idValues, normalized });
              } else {
                updatesText.push({ idValues, normalized });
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

        const executeBatch = async (
          batchUpdates: { idValues: unknown[]; normalized: string }[],
          isJsonb: boolean,
        ): Promise<void> => {
          const BATCH_SIZE = 50;
          for (let i = 0; i < batchUpdates.length; i += BATCH_SIZE) {
            const batch = batchUpdates.slice(i, i + BATCH_SIZE);
            
            if (idColumns.length === 1) {
              const pkCol = idColumns[0];
              const params: unknown[] = [];
              let sql = `UPDATE ${table} SET ${column} = CASE ${pkCol} `;
              for (const u of batch) {
                sql += `WHEN ? THEN ${isJsonb ? "jsonb(?)" : "?"} `;
                params.push(u.idValues[0], u.normalized);
              }
              sql += `ELSE ${column} END WHERE ${pkCol} IN (`;
              sql += "?,".repeat(batch.length).slice(0, -1) + `)`;
              for (const u of batch) params.push(u.idValues[0]);
              
              try {
                await adapter.executeWriteQuery(sql, params);
                normalizedCount += batch.length;
                continue;
              } catch {
                // Fallback to sequential to isolate the error
              }
            }
            
            // Sequential fallback (also used natively for composite PKs)
            for (const u of batch) {
              try {
                const whereClauseStr = idColumns.map(c => `${c} = ?`).join(" AND ");
                const updateSql = isJsonb
                  ? `UPDATE ${table} SET ${column} = jsonb(?) WHERE ${whereClauseStr}`
                  : `UPDATE ${table} SET ${column} = ? WHERE ${whereClauseStr}`;
                await adapter.executeWriteQuery(updateSql, [u.normalized, ...u.idValues]);
                normalizedCount++;
              } catch (rowError) {
                errorCount++;
                if (errorCount === 1) {
                  firstError = rowError instanceof Error ? rowError.message : String(rowError);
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
