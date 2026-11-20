/**
 * JSON Storage Info Tool
 *
 * Analyze storage format of a JSON column (text vs JSONB) and report statistics.
 */

import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import {
  INVALID_JSON_CORE_INPUT,
  JsonStorageInfoCodeModeValidationSchema,
  JsonStorageInfoOutputSchema,
  JsonStorageInfoSchema,
  JsonStorageInfoValidationSchema,
  prepareJsonStorageInfoForShift,
  unwrapCleanJsonTupleOrMap,
  type JsonStorageInfoInput,
} from "../../schemas/json.js";
import { hasForbiddenCoreOwnKeys } from "../../schemas/core/queries-direct-preprocess.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import { isJsonbSupported } from "../../json-utils.js";
import {
  resolveAttachedSchemaPositionalShift,
  resolveDottedTableColumnParam,
  resolveValidatedColumnAndConditions,
  unwrapJsonTupleOrMapParams,
} from "./helpers.js";
import {
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "../core/convenience-schemas.js";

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
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      const queryParams: unknown[] = [];
      let input: JsonStorageInfoInput;
      try {
        if (isCodeMode) {
          if (
            typeof params === "object" &&
            params !== null &&
            hasForbiddenCoreOwnKeys(params)
          ) {
            input = JsonStorageInfoCodeModeValidationSchema.parse(
              INVALID_JSON_CORE_INPUT,
            );
          } else {
            const unwrapped = unwrapCleanJsonTupleOrMap(
              params,
              "storageInfo",
              unwrapJsonTupleOrMapParams,
            );
            if (typeof unwrapped === "symbol") {
              input = JsonStorageInfoCodeModeValidationSchema.parse(unwrapped);
            } else {
              const pre = prepareJsonStorageInfoForShift(unwrapped, true);
              if (typeof pre === "symbol") {
                input = JsonStorageInfoCodeModeValidationSchema.parse(pre);
              } else {
                const shifted = await resolveAttachedSchemaPositionalShift(
                  adapter,
                  pre,
                  "sampleSize",
                );
                const aliasedParams = await resolveDottedTableColumnParam(
                  adapter,
                  shifted,
                  "sampleSize",
                );
                input =
                  JsonStorageInfoCodeModeValidationSchema.parse(aliasedParams);
              }
            }
          }
        } else {
          input = JsonStorageInfoValidationSchema.parse(params);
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
