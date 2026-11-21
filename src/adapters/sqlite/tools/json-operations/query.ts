import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import { isJsonbSupported, parseJsonValue } from "../../json-utils.js";
/**
 * JSON Query and Aggregation Tools
 *
 * Array append, keys, each/tree, group-array, group-object.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
} from "../../../../utils/errors/index.js";
import { hasForbiddenCoreOwnKeys } from "../../schemas/core/queries-direct-preprocess.js";
import {
  INVALID_JSON_CORE_INPUT,
  JsonKeysOutputSchema,
  JsonEachOutputSchema,
  JsonKeysCodeModeValidationSchema,
  JsonKeysSchema,
  JsonKeysValidationSchema,
  JsonEachCodeModeValidationSchema,
  JsonEachSchema,
  JsonEachValidationSchema,
  preprocessJsonKeysInput,
  preprocessJsonEachInput,
  unwrapCleanJsonTupleOrMap,
} from "../../schemas/json.js";
import {
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "../core/convenience-schemas.js";
import {
  validateJsonKeysPath,
  validateJsonEachPath,
  unwrapJsonTupleOrMapParams,
  resolveAttachedSchemaPositionalShift,
  resolveDottedTableColumnParam,
  resolveValidatedColumnAndConditions,
} from "./helpers.js";

export function createJsonKeysTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_json_keys",
    description:
      "Get the distinct keys of JSON objects at the specified path (returns unique keys across all matching rows).",
    group: "json",
    inputSchema: JsonKeysSchema,
    outputSchema: JsonKeysOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("JSON Keys"),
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
            input = JsonKeysCodeModeValidationSchema.parse(
              INVALID_JSON_CORE_INPUT,
            );
          } else {
            const unwrapped = unwrapCleanJsonTupleOrMap(
              params,
              "keys",
              unwrapJsonTupleOrMapParams,
            );
            if (typeof unwrapped === "symbol") {
              input = JsonKeysCodeModeValidationSchema.parse(unwrapped);
            } else {
              const pre = preprocessJsonKeysInput(unwrapped, true);
              if (typeof pre === "symbol") {
                input = JsonKeysCodeModeValidationSchema.parse(pre);
              } else {
                let aliasedParams = await resolveAttachedSchemaPositionalShift(
                  adapter,
                  pre,
                  "path",
                );
                aliasedParams = await resolveDottedTableColumnParam(
                  adapter,
                  aliasedParams,
                );
                input = JsonKeysCodeModeValidationSchema.parse(aliasedParams);
              }
            }
          }
        } else {
          input = JsonKeysValidationSchema.parse(params);
        }
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        const path = input.path ?? "$";
        validateJsonKeysPath(path);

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
        const { safeColumn, normalizedConditions } =
          await resolveValidatedColumnAndConditions(
            adapter,
            input.table,
            resolvedTarget,
            input.column,
            input.conditions,
            isCodeMode,
          );

        const health =
          typeof adapter.getHealth === "function"
            ? await adapter.getHealth()
            : { version: "3.46.0" };
        const version = health.version || "0.0.0";
        let jsonValidCond = `COALESCE(json_valid(${safeColumn}), 0) = 1`;
        const match = /^(\d+)\.(\d+)/.exec(version);
        if (match && isJsonbSupported()) {
          const major = parseInt(match[1] || "0", 10);
          const minor = parseInt(match[2] || "0", 10);
          if (major > 3 || (major === 3 && minor >= 45)) {
            jsonValidCond = `COALESCE(json_valid(${safeColumn}, 9), 0) = 1`;
          }
        }

        // Use subquery to avoid ambiguous column when table has a 'key' or 'id' column
        // We gracefully filter out malformed JSON by adding jsonValidCond
        let sql: string;
        if (normalizedConditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(
            normalizedConditions,
            getWhereClause(input),
          );
          if (whereSql !== "") {
            sql = `SELECT DISTINCT json_each.key FROM (SELECT ${safeColumn} FROM ${safeTable} WHERE (${whereSql}) AND ${jsonValidCond} LIMIT -1 OFFSET 0) AS t CROSS JOIN json_each(t.${safeColumn}, ?) WHERE typeof(json_each.key) IN ('text', 'integer')`;
            queryParams.push(...whereParams, path);
          } else {
            sql = `SELECT DISTINCT json_each.key FROM (SELECT ${safeColumn} FROM ${safeTable} WHERE ${jsonValidCond} LIMIT -1 OFFSET 0) AS t CROSS JOIN json_each(t.${safeColumn}, ?) WHERE typeof(json_each.key) IN ('text', 'integer')`;
            queryParams.push(path);
          }
        } else {
          // Without WHERE, simpler query avoids 'key' column ambiguity
          sql = `SELECT DISTINCT json_each.key FROM (SELECT ${safeColumn} FROM ${safeTable} WHERE ${jsonValidCond} LIMIT -1 OFFSET 0) AS t CROSS JOIN json_each(t.${safeColumn}, ?) WHERE typeof(json_each.key) IN ('text', 'integer')`;
          queryParams.push(path);
        }

        sql += ` LIMIT ? OFFSET ?`;
        queryParams.push(input.limit, input.offset);

        const result = await adapter.executeReadQuery(sql, queryParams);

        const keys = result.rows?.map((r) => r["key"]) ?? [];

        return {
          success: true,
          rowCount: keys.length,
          keys: keys,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Expand JSON to rows
 */
export function createJsonEachTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_json_each",
    description: "Expand a JSON array or object into rows using json_each().",
    group: "json",
    inputSchema: JsonEachSchema,
    outputSchema: JsonEachOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("JSON Each"),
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
            input = JsonEachCodeModeValidationSchema.parse(
              INVALID_JSON_CORE_INPUT,
            );
          } else {
            const unwrapped = unwrapCleanJsonTupleOrMap(
              params,
              "each",
              unwrapJsonTupleOrMapParams,
            );
            if (typeof unwrapped === "symbol") {
              input = JsonEachCodeModeValidationSchema.parse(unwrapped);
            } else {
              const pre = preprocessJsonEachInput(unwrapped, true);
              if (typeof pre === "symbol") {
                input = JsonEachCodeModeValidationSchema.parse(pre);
              } else {
                let aliasedParams = await resolveAttachedSchemaPositionalShift(
                  adapter,
                  pre,
                  "path",
                );
                aliasedParams = await resolveDottedTableColumnParam(
                  adapter,
                  aliasedParams,
                );
                input = JsonEachCodeModeValidationSchema.parse(aliasedParams);
              }
            }
          }
        } else {
          input = JsonEachValidationSchema.parse(params);
        }
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        const path = input.path ?? "$";
        validateJsonEachPath(path);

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
        const { safeColumn, normalizedConditions } =
          await resolveValidatedColumnAndConditions(
            adapter,
            input.table,
            resolvedTarget,
            input.column,
            input.conditions,
            isCodeMode,
          );

        const health =
          typeof adapter.getHealth === "function"
            ? await adapter.getHealth()
            : { version: "3.46.0" };
        const version = health.version || "0.0.0";
        let jsonValidCond = `COALESCE(json_valid(${safeColumn}), 0) = 1`;
        const match = /^(\d+)\.(\d+)/.exec(version);
        if (match && isJsonbSupported()) {
          const major = parseInt(match[1] || "0", 10);
          const minor = parseInt(match[2] || "0", 10);
          if (major > 3 || (major === 3 && minor >= 45)) {
            jsonValidCond = `COALESCE(json_valid(${safeColumn}, 9), 0) = 1`;
          }
        }

        const limitClause =
          input.offset > 0
            ? ` LIMIT ${input.limit} OFFSET ${input.offset}`
            : ` LIMIT ${input.limit}`;

        const safeEachValueExpr = `CASE WHEN je.type = 'integer' AND (je.value > 9007199254740991 OR je.value < -9007199254740991) THEN COALESCE(t.${safeColumn} -> je.fullkey, CAST(je.value AS TEXT)) ELSE je.value END as value`;
        let innerRowidSelectExpr = `CASE WHEN typeof(rowid) = 'integer' THEN rowid WHEN typeof(_rowid_) = 'integer' THEN _rowid_ WHEN typeof(oid) = 'integer' THEN oid ELSE null END as __mcp_rowid__`;
        try {
          const tableSchema = resolvedTarget.schema || "main";
          const tblMetaRes = await adapter.executeReadQuery(
            "SELECT type, wr FROM pragma_table_list WHERE LOWER(name) = LOWER(?) AND LOWER(schema) = LOWER(?) LIMIT 1",
            [resolvedTarget.table, tableSchema],
          );
          const tblMeta = tblMetaRes.rows?.[0];
          const tblType = tblMeta?.["type"];
          const isWithoutRowid = Number(tblMeta?.["wr"] ?? 0) === 1;
          if (tblType === "view" || isWithoutRowid) {
            innerRowidSelectExpr = `null as __mcp_rowid__`;
          } else if (tblType === "table") {
            const xinfoRes = await adapter.executeReadQuery(
              "SELECT name, type, pk, hidden FROM pragma_table_xinfo(?, ?)",
              [resolvedTarget.table, tableSchema],
            );
            const visibleCols = (xinfoRes.rows ?? []).filter(
              (r) => Number(r["hidden"] ?? 0) !== 1 && typeof r["name"] === "string",
            );
            const colNamesLower = new Set(
              visibleCols.map((r) => String(r["name"]).toLowerCase()),
            );
            const unshadowedAlias = (
              ["_rowid_", "rowid", "oid"] as const
            ).find((alias) => !colNamesLower.has(alias));
            if (unshadowedAlias !== undefined) {
              innerRowidSelectExpr = `CASE WHEN typeof(${unshadowedAlias}) = 'integer' THEN ${unshadowedAlias} ELSE null END as __mcp_rowid__`;
            } else {
              const pkCols = visibleCols.filter((r) => Number(r["pk"] ?? 0) > 0);
              const singleIntPk =
                pkCols.length === 1 &&
                typeof pkCols[0]?.["type"] === "string" &&
                pkCols[0]["type"].trim().toUpperCase() === "INTEGER"
                  ? String(pkCols[0]["name"])
                  : undefined;
              innerRowidSelectExpr =
                singleIntPk !== undefined
                  ? `CASE WHEN typeof("${singleIntPk.replace(/"/g, '""')}") = 'integer' THEN "${singleIntPk.replace(/"/g, '""')}" ELSE null END as __mcp_rowid__`
                  : `null as __mcp_rowid__`;
            }
          }
        } catch {
          // Fall back to default innerRowidSelectExpr
        }
        const outerRowidSelectExpr = `CASE WHEN typeof(t.__mcp_rowid__) = 'integer' AND (t.__mcp_rowid__ > 9007199254740991 OR t.__mcp_rowid__ < -9007199254740991) THEN CAST(t.__mcp_rowid__ AS TEXT) ELSE t.__mcp_rowid__ END as row_id`;

        // Use table alias and CROSS JOIN to avoid ambiguity with json_each() output columns
        // json_each() returns: key, value, type, atom, id, parent, fullkey, path
        // If the source table has any of these columns (e.g., 'id'), they must be qualified
        let sql: string;
        if (normalizedConditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(
            normalizedConditions,
            getWhereClause(input),
          );
          if (whereSql !== "") {
            // Apply the WHERE clause in a subquery on the base table to completely avoid
            // column ambiguity when joining against json_each
            sql = `SELECT ${outerRowidSelectExpr}, je.key, ${safeEachValueExpr}, je.type FROM (SELECT ${innerRowidSelectExpr}, * FROM ${safeTable} WHERE (${whereSql}) AND ${jsonValidCond} LIMIT -1 OFFSET 0) AS t CROSS JOIN json_each(t.${safeColumn}, ?) AS je`;
            queryParams.push(...whereParams, path);
          } else {
            sql = `SELECT ${outerRowidSelectExpr}, je.key, ${safeEachValueExpr}, je.type FROM (SELECT ${innerRowidSelectExpr}, * FROM ${safeTable} WHERE ${jsonValidCond} LIMIT -1 OFFSET 0) AS t CROSS JOIN json_each(t.${safeColumn}, ?) AS je`;
            queryParams.push(path);
          }
        } else {
          sql = `SELECT ${outerRowidSelectExpr}, je.key, ${safeEachValueExpr}, je.type FROM (SELECT ${innerRowidSelectExpr}, * FROM ${safeTable} WHERE ${jsonValidCond} LIMIT -1 OFFSET 0) AS t CROSS JOIN json_each(t.${safeColumn}, ?) AS je`;
          queryParams.push(path);
        }
        sql += limitClause;

        let result;
        try {
          result = await adapter.executeReadQuery(sql, queryParams);
        } catch (error: unknown) {
          if (
            error !== null &&
            typeof error === "object" &&
            "code" in error &&
            error.code === "COLUMN_NOT_FOUND" &&
            "message" in error &&
            typeof error.message === "string" &&
            /\b(rowid|_rowid_|oid)\b/i.test(error.message)
          ) {
            // Fallback for views or WITHOUT ROWID tables
            let fallbackSql: string;
            if (normalizedConditions || input.whereClause) {
              const { sql: whereSql } = buildWhereClause(
                normalizedConditions,
                getWhereClause(input),
              );
              if (whereSql !== "") {
                fallbackSql = `SELECT null as row_id, je.key, ${safeEachValueExpr}, je.type FROM (SELECT * FROM ${safeTable} WHERE (${whereSql}) AND ${jsonValidCond} LIMIT -1 OFFSET 0) AS t CROSS JOIN json_each(t.${safeColumn}, ?) AS je${limitClause}`;
              } else {
                fallbackSql = `SELECT null as row_id, je.key, ${safeEachValueExpr}, je.type FROM (SELECT * FROM ${safeTable} WHERE ${jsonValidCond} LIMIT -1 OFFSET 0) AS t CROSS JOIN json_each(t.${safeColumn}, ?) AS je${limitClause}`;
              }
            } else {
              fallbackSql = `SELECT null as row_id, je.key, ${safeEachValueExpr}, je.type FROM (SELECT * FROM ${safeTable} WHERE ${jsonValidCond} LIMIT -1 OFFSET 0) AS t CROSS JOIN json_each(t.${safeColumn}, ?) AS je${limitClause}`;
            }
            result = await adapter.executeReadQuery(fallbackSql, queryParams);
          } else {
            throw error;
          }
        }

        const parsedElements =
          result.rows?.map((row) => {
            let val = row["value"];
            const t = row["type"];

            if (t === "true") val = true;
            else if (t === "false") val = false;
            else if (
              (t === "object" || t === "array") &&
              typeof val === "string"
            ) {
              val = parseJsonValue(val);
            }
            // text, integer, real, null remain as is (except text is not double-parsed)

            const parsedRow: Record<string, unknown> = {
              ...row,
              value: val,
            };
            if (
              typeof parsedRow["row_id"] !== "number" &&
              typeof parsedRow["row_id"] !== "string"
            ) {
              delete parsedRow["row_id"];
            }
            return parsedRow;
          }) ?? [];

        return {
          success: true,
          rowCount: parsedElements.length,
          elements: parsedElements,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

export {
  createJsonGroupArrayTool,
  createJsonGroupObjectTool,
} from "./aggregation.js";
