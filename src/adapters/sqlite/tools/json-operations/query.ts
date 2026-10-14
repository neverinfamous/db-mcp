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
  sanitizeIdentifier,
  quoteIdentifier,
  quoteSingleIdentifier,
  unquoteIdentifier,
  validateAggregateFunction,
  validateSafeExpression,
} from "../../../../utils/index.js";
import { validateColumnExists } from "../column-validation.js";
import {
  formatHandlerError,
  ValidationError,
  DbMcpError,
  ErrorCategory,
} from "../../../../utils/errors/index.js";
import {
  JsonKeysOutputSchema,
  JsonEachOutputSchema,
  JsonGroupArrayOutputSchema,
  JsonGroupObjectOutputSchema,
} from "../../schemas/json.js";
import {
  JsonKeysSchema,
  JsonEachSchema,
  JsonGroupArraySchema,
  JsonGroupObjectSchema,
} from "../../schemas/json.js";
import { resolveAliases } from "../../types.js";
import {
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "../core/convenience-schemas.js";
import {
  quoteTableColumn,
  normalizeConvenienceConditions,
} from "../core/convenience.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  resolveConditionsPolymorphism,
  validateJsonKeysPath,
  validateJsonEachPath,
  isRowidAlias,
  resolveAndValidateGroupColumn,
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
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      let input;

      try {
        let aliasedParams = resolveConditionsPolymorphism(
          resolveAliases(params, {
            tableName: "table",
            name: "table",
            columnName: "column",
            col: "column",
            jsonPath: "path",
            objectPath: "path",
            targetPath: "path",
            selectPath: "path",
            selectPaths: "path",
            paths: "path",
            expr: "path",
            expression: "path",
            condition: "conditions",
            filter: "conditions",
            where: "whereClause",
          }),
        );
        if (
          isRecord(aliasedParams) &&
          Array.isArray(aliasedParams["path"]) &&
          aliasedParams["path"].length === 1 &&
          typeof aliasedParams["path"][0] === "string"
        ) {
          aliasedParams = {
            ...aliasedParams,
            path: aliasedParams["path"][0],
          };
        }
        input = JsonKeysSchema.parse(aliasedParams);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        const path = input.path ?? "$";
        validateJsonKeysPath(path);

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
        const safeColumn = quoteTableColumn(input.column, resolvedTarget.table);
        await validateColumnExists(adapter, input.table, input.column);

        if (input.conditions) {
          for (const cond of input.conditions) {
            if (!cond.isExpression) {
              quoteTableColumn(cond.column, resolvedTarget.table);
              if (!isRowidAlias(cond.column, resolvedTarget.table)) {
                await validateColumnExists(adapter, input.table, cond.column);
              }
            }
          }
        }
        const normalizedConditions = input.conditions
          ? normalizeConvenienceConditions(
              input.conditions,
              resolvedTarget.table,
            )
          : undefined;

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
            sql = `SELECT DISTINCT json_each.key FROM (SELECT * FROM ${safeTable} WHERE (${whereSql}) AND ${jsonValidCond} LIMIT -1 OFFSET 0) AS t CROSS JOIN json_each(t.${safeColumn}, ?) WHERE typeof(json_each.key) IN ('text', 'integer')`;
            queryParams.push(...whereParams, path);
          } else {
            sql = `SELECT DISTINCT json_each.key FROM (SELECT * FROM ${safeTable} WHERE ${jsonValidCond} LIMIT -1 OFFSET 0) AS t CROSS JOIN json_each(t.${safeColumn}, ?) WHERE typeof(json_each.key) IN ('text', 'integer')`;
            queryParams.push(path);
          }
        } else {
          // Without WHERE, simpler query avoids 'key' column ambiguity
          sql = `SELECT DISTINCT json_each.key FROM (SELECT * FROM ${safeTable} WHERE ${jsonValidCond} LIMIT -1 OFFSET 0) AS t CROSS JOIN json_each(t.${safeColumn}, ?) WHERE typeof(json_each.key) IN ('text', 'integer')`;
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
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      let input;
      try {
        let aliasedParams = resolveConditionsPolymorphism(
          resolveAliases(params, {
            tableName: "table",
            name: "table",
            columnName: "column",
            col: "column",
            jsonPath: "path",
            arrayPath: "path",
            objectPath: "path",
            targetPath: "path",
            selectPath: "path",
            selectPaths: "path",
            paths: "path",
            expr: "path",
            expression: "path",
            condition: "conditions",
            filter: "conditions",
            where: "whereClause",
          }),
        );
        if (
          isRecord(aliasedParams) &&
          Array.isArray(aliasedParams["path"]) &&
          aliasedParams["path"].length === 1 &&
          typeof aliasedParams["path"][0] === "string"
        ) {
          aliasedParams = {
            ...aliasedParams,
            path: aliasedParams["path"][0],
          };
        }
        input = JsonEachSchema.parse(aliasedParams);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        const path = input.path ?? "$";
        validateJsonEachPath(path);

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
        const safeColumn = quoteTableColumn(input.column, resolvedTarget.table);
        await validateColumnExists(adapter, input.table, input.column);

        if (input.conditions) {
          for (const cond of input.conditions) {
            if (!cond.isExpression) {
              quoteTableColumn(cond.column, resolvedTarget.table);
              if (!isRowidAlias(cond.column, resolvedTarget.table)) {
                await validateColumnExists(adapter, input.table, cond.column);
              }
            }
          }
        }
        const normalizedConditions = input.conditions
          ? normalizeConvenienceConditions(
              input.conditions,
              resolvedTarget.table,
            )
          : undefined;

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
            sql = `SELECT t.rowid as row_id, je.key, je.value, je.type FROM (SELECT rowid, * FROM ${safeTable} WHERE (${whereSql}) AND ${jsonValidCond} LIMIT -1 OFFSET 0) AS t CROSS JOIN json_each(t.${safeColumn}, ?) AS je`;
            queryParams.push(...whereParams, path);
          } else {
            sql = `SELECT t.rowid as row_id, je.key, je.value, je.type FROM (SELECT rowid, * FROM ${safeTable} WHERE ${jsonValidCond} LIMIT -1 OFFSET 0) AS t CROSS JOIN json_each(t.${safeColumn}, ?) AS je`;
            queryParams.push(path);
          }
        } else {
          sql = `SELECT t.rowid as row_id, je.key, je.value, je.type FROM (SELECT rowid, * FROM ${safeTable} WHERE ${jsonValidCond} LIMIT -1 OFFSET 0) AS t CROSS JOIN json_each(t.${safeColumn}, ?) AS je`;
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
            error.message.includes("rowid")
          ) {
            // Fallback for views or WITHOUT ROWID tables
            let fallbackSql: string;
            if (normalizedConditions || input.whereClause) {
              const { sql: whereSql } = buildWhereClause(
                normalizedConditions,
                getWhereClause(input),
              );
              if (whereSql !== "") {
                fallbackSql = `SELECT null as row_id, je.key, je.value, je.type FROM (SELECT * FROM ${safeTable} WHERE (${whereSql}) AND ${jsonValidCond} LIMIT -1 OFFSET 0) AS t CROSS JOIN json_each(t.${safeColumn}, ?) AS je${limitClause}`;
              } else {
                fallbackSql = `SELECT null as row_id, je.key, je.value, je.type FROM (SELECT * FROM ${safeTable} WHERE ${jsonValidCond} LIMIT -1 OFFSET 0) AS t CROSS JOIN json_each(t.${safeColumn}, ?) AS je${limitClause}`;
              }
            } else {
              fallbackSql = `SELECT null as row_id, je.key, je.value, je.type FROM (SELECT * FROM ${safeTable} WHERE ${jsonValidCond} LIMIT -1 OFFSET 0) AS t CROSS JOIN json_each(t.${safeColumn}, ?) AS je${limitClause}`;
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
              try {
                val = JSON.parse(val);
              } catch {
                // Keep original if parsing fails
              }
            }
            // text, integer, real, null remain as is (except text is not double-parsed)

            const parsedRow: Record<string, unknown> = {
              ...row,
              value: val,
            };
            if (typeof parsedRow["row_id"] !== "number") {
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

/**
 * Aggregate values into JSON array
 */
export function createJsonGroupArrayTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_json_group_array",
    description:
      "Aggregate column values into a JSON array using json_group_array().",
    group: "json",
    inputSchema: JsonGroupArraySchema,
    outputSchema: JsonGroupArrayOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Group Array"),
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      let input;
      try {
        const aliasedParams = resolveConditionsPolymorphism(
          resolveAliases(params, {
            tableName: "table",
            name: "table",
            column: "valueColumn",
            columnName: "valueColumn",
            col: "valueColumn",
            valColumn: "valueColumn",
            value: "valueColumn",
            groupBy: "groupByColumn",
            groupColumn: "groupByColumn",
            group: "groupByColumn",
            allowExpression: "allowExpressions",
            expressions: "allowExpressions",
            condition: "conditions",
            filter: "conditions",
            where: "whereClause",
          }),
        );
        input = JsonGroupArraySchema.parse(aliasedParams);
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
        const safeTable = resolvedTarget.safeTable;
        const subqueryAlias = quoteSingleIdentifier(resolvedTarget.table);

        // Validate as identifier unless allowExpressions is true
        // Build inner query to apply limit BEFORE aggregation to prevent massive payloads/OOM
        let valCol: string;
        if (input.allowExpressions) {
          validateSafeExpression(input.valueColumn, "valueColumn");
          valCol = input.valueColumn;
        } else {
          valCol = await resolveAndValidateGroupColumn(
            adapter,
            input.table,
            resolvedTarget.table,
            input.valueColumn,
          );
        }

        let groupByCol: string | undefined;
        let groupAlias: string | undefined;
        if (input.groupByColumn) {
          if (input.allowExpressions) {
            validateSafeExpression(input.groupByColumn, "groupByColumn");
            groupByCol = input.groupByColumn;
            groupAlias = '"group_val"';
          } else {
            const sanitizedAlias = await resolveAndValidateGroupColumn(
              adapter,
              input.table,
              resolvedTarget.table,
              input.groupByColumn,
            );
            groupByCol = sanitizedAlias;
            groupAlias =
              sanitizedAlias === '"array_result"' ||
              sanitizedAlias === '"object_result"'
                ? '"group_val"'
                : sanitizedAlias;
          }
        }

        if (input.conditions) {
          for (const cond of input.conditions) {
            if (!cond.isExpression) {
              quoteTableColumn(cond.column, resolvedTarget.table);
              if (!isRowidAlias(cond.column, resolvedTarget.table)) {
                await validateColumnExists(adapter, input.table, cond.column);
              }
            }
          }
        }
        const normalizedConditions = input.conditions
          ? normalizeConvenienceConditions(
              input.conditions,
              resolvedTarget.table,
            )
          : undefined;

        const combinedCols = `${input.valueColumn} ${input.groupByColumn ?? ""}`;
        const rowidCols: string[] = [];
        if (/\browid\b/i.test(combinedCols)) rowidCols.push("rowid");
        if (/\b_rowid_\b/i.test(combinedCols)) rowidCols.push("_rowid_");
        if (/\boid\b/i.test(combinedCols)) rowidCols.push("oid");
        let innerSql =
          rowidCols.length > 0
            ? `SELECT ${rowidCols.join(", ")}, * FROM ${safeTable}`
            : `SELECT * FROM ${safeTable}`;
        if (normalizedConditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(
            normalizedConditions,
            getWhereClause(input),
          );
          if (whereSql !== "") {
            innerSql += ` WHERE ${whereSql}`;
            queryParams.push(...whereParams);
          }
        }

        innerSql +=
          input.offset > 0
            ? ` LIMIT ${input.limit} OFFSET ${input.offset}`
            : ` LIMIT ${input.limit}`;

        let sql = `SELECT json_group_array(${valCol}) as array_result FROM (${innerSql}) AS ${subqueryAlias}`;
        if (groupByCol !== undefined && groupAlias !== undefined) {
          sql = `SELECT ${groupByCol} AS ${groupAlias}, json_group_array(${valCol}) as array_result FROM (${innerSql}) AS ${subqueryAlias} GROUP BY ${groupAlias}`;
        }

        const result = await adapter.executeReadQuery(sql, queryParams);

        const groupAliasKey =
          groupAlias !== undefined ? unquoteIdentifier(groupAlias) : undefined;
        const parsedRows =
          result.rows?.map((row) => {
            const parsedRow: Record<string, unknown> = { ...row };
            if (Object.prototype.hasOwnProperty.call(parsedRow, "array_result")) {
              parsedRow["array_result"] = parseJsonValue(parsedRow["array_result"]);
            }
            if (groupAliasKey && Object.prototype.hasOwnProperty.call(parsedRow, groupAliasKey)) {
              const gv = parsedRow[groupAliasKey];
              if (gv instanceof Buffer || gv instanceof Uint8Array) {
                throw new ValidationError(
                  "JSONB blob cannot be parsed directly. Use json() in SQL query.",
                  "JSON_PARSE_ERROR"
                );
              }
            }
            return parsedRow;
          }) ?? [];

        return {
          success: true,
          rowCount: parsedRows.length,
          rows: parsedRows,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Aggregate key-value pairs into JSON object
 */
export function createJsonGroupObjectTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_json_group_object",
    description:
      "Aggregate key-value pairs into a JSON object using json_group_object().",
    group: "json",
    inputSchema: JsonGroupObjectSchema,
    outputSchema: JsonGroupObjectOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Group Object"),
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      let input;
      try {
        input = JsonGroupObjectSchema.parse(params);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        // Validate table name (always required)
        const table = quoteIdentifier(input.table);

        // Handle aggregate function mode - uses subquery pattern
        // This enables COUNT(*), SUM(x), AVG(x), etc. as values
        if (input.aggregateFunction) {
          if (input.valueColumn) {
            throw new ValidationError(
              "Cannot specify both valueColumn and aggregateFunction. Use aggregateFunction for aggregates or valueColumn for standard grouping.",
              "VALIDATION_ERROR"
            );
          }

          // Validate aggregate function against whitelist (C-2 mitigation)
          validateAggregateFunction(input.aggregateFunction);

          // Build the key column expression
          const keyCol = input.keyColumn
              ? (input.allowExpressions ? (validateSafeExpression(input.keyColumn, "keyColumn"), input.keyColumn) : sanitizeIdentifier(input.keyColumn))
              : "rowid";

          let subquery = "";
          let outerSelect = "";
          let outerGroupBy = "";

          if (input.groupByColumn) {
            const groupByCol = input.allowExpressions
              ? (validateSafeExpression(input.groupByColumn, "groupByColumn"), input.groupByColumn)
              : sanitizeIdentifier(input.groupByColumn);
            
            let groupAlias: string;
            if (input.allowExpressions) {
              groupAlias = '"group_val"';
            } else {
              const sanitizedAlias = sanitizeIdentifier(input.groupByColumn);
              groupAlias = sanitizedAlias === '"object_result"' ? '"group_val"' : sanitizedAlias;
            }

            subquery = `SELECT ${groupByCol} as group_key, ${keyCol} as agg_key, ${input.aggregateFunction} as agg_value FROM ${table}`;
            const whereConditions = [`${keyCol} IS NOT NULL`];
            if (input.conditions || input.whereClause) {
              const { sql: whereSql, params: whereParams } = buildWhereClause(input.conditions, getWhereClause(input));
              if (whereSql !== "") {
                whereConditions.push(`(${whereSql})`);
                queryParams.push(...whereParams);
              }
            }
            subquery += ` WHERE ${whereConditions.join(" AND ")}`;
            subquery += ` GROUP BY ${groupByCol}, ${keyCol}`;
            subquery += ` LIMIT ${input.limit}`;

            outerSelect = `group_key AS ${groupAlias}, json_group_object(agg_key, agg_value) as object_result`;
            outerGroupBy = ` GROUP BY group_key`;
          } else {
            subquery = `SELECT ${keyCol} as agg_key, ${input.aggregateFunction} as agg_value FROM ${table}`;
            const whereConditions = [`${keyCol} IS NOT NULL`];
            if (input.conditions || input.whereClause) {
              const { sql: whereSql, params: whereParams } = buildWhereClause(input.conditions, getWhereClause(input));
              if (whereSql !== "") {
                whereConditions.push(`(${whereSql})`);
                queryParams.push(...whereParams);
              }
            }
            subquery += ` WHERE ${whereConditions.join(" AND ")}`;
            subquery += ` GROUP BY ${keyCol}`;
            subquery += ` LIMIT ${input.limit}`;

            outerSelect = `json_group_object(agg_key, agg_value) as object_result`;
          }

          const sql = `SELECT ${outerSelect} FROM (${subquery})${outerGroupBy}`;
          let result;
          try {
            result = await adapter.executeReadQuery(sql, queryParams);
          } catch (error: unknown) {
            if (error !== null && typeof error === "object" && "code" in error && error.code === "COLUMN_NOT_FOUND" && ("message" in error && typeof error.message === "string" && error.message.includes("rowid"))) {
              if (!input.keyColumn) {
                throw new ValidationError(
                  "keyColumn is required for views and WITHOUT ROWID tables",
                  "VALIDATION_ERROR"
                );
              }
            }
            throw error;
          }

          const computeGroupAliasKey = (): string | undefined => {
          if (!input.groupByColumn) return undefined;
          if (input.allowExpressions) return "group_val";
          const sanitized = sanitizeIdentifier(input.groupByColumn);
          const alias = sanitized === '"object_result"' || sanitized === '"array_result"' ? '"group_val"' : sanitized;
          return alias.replace(/^"|"$/g, '');
        };
        const groupAliasKey = computeGroupAliasKey();
        const parsedRows =
            result.rows?.map((row) => {
              const parsedRow: Record<string, unknown> = { ...row };
              if (Object.prototype.hasOwnProperty.call(parsedRow, "object_result")) {
                parsedRow["object_result"] = parseJsonValue(parsedRow["object_result"]);
              }
              if (groupAliasKey && Object.prototype.hasOwnProperty.call(parsedRow, groupAliasKey)) {
                const gv = parsedRow[groupAliasKey];
                if (gv instanceof Buffer || gv instanceof Uint8Array) {
                  throw new DbMcpError(
                    "JSONB blob cannot be parsed directly. Use json() in SQL query.",
                    "JSON_PARSE_ERROR",
                    ErrorCategory.VALIDATION,
                  );
                }
              }
              return parsedRow;
            }) ?? [];

          return {
            success: true,
            rowCount: parsedRows.length,
            rows: parsedRows,
          };
        }

        // Standard mode: valueColumn is required when not using aggregateFunction
        if (!input.valueColumn) {
          throw new ValidationError(
            "valueColumn is required unless using aggregateFunction parameter",
            "VALIDATION_ERROR",
          );
        }

        // Validate as identifiers unless allowExpressions is true
        const keyColumn = input.keyColumn
            ? (input.allowExpressions ? (validateSafeExpression(input.keyColumn, "keyColumn"), input.keyColumn) : sanitizeIdentifier(input.keyColumn))
            : "rowid";
        const valueColumn = input.allowExpressions
          ? (validateSafeExpression(input.valueColumn, "valueColumn"), input.valueColumn)
          : sanitizeIdentifier(input.valueColumn);

        const usesRowid = /\b(rowid|oid|_rowid_)\b/i.test(keyColumn) || /\b(rowid|oid|_rowid_)\b/i.test(valueColumn) || (input.groupByColumn !== undefined && /\b(rowid|oid|_rowid_)\b/i.test(input.groupByColumn));
        let innerSql = usesRowid ? `SELECT rowid, * FROM ${table}` : `SELECT * FROM ${table}`;
        const whereConditions = [`${keyColumn} IS NOT NULL`];
        if (input.conditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(input.conditions, getWhereClause(input));
          if (whereSql !== "") {
            whereConditions.push(`(${whereSql})`);
            queryParams.push(...whereParams);
          }
        }
        
        innerSql += ` WHERE ${whereConditions.join(" AND ")}`;
        
        innerSql += ` LIMIT ${input.limit}`;

        let sql = `SELECT json_group_object(${keyColumn}, ${valueColumn}) as object_result FROM (${innerSql}) AS ${table}`;
        if (input.groupByColumn) {
          const groupByCol = input.allowExpressions
            ? (validateSafeExpression(input.groupByColumn, "groupByColumn"), input.groupByColumn)
            : sanitizeIdentifier(input.groupByColumn);
          let groupAlias: string;
          if (input.allowExpressions) {
            groupAlias = '"group_val"';
          } else {
            const sanitizedAlias = sanitizeIdentifier(input.groupByColumn);
            groupAlias = sanitizedAlias === '"object_result"' ? '"group_val"' : sanitizedAlias;
          }
          sql = `SELECT ${groupByCol} AS ${groupAlias}, json_group_object(${keyColumn}, ${valueColumn}) as object_result FROM (${innerSql}) AS ${table} GROUP BY ${groupAlias}`;
        }

        let result;
        try {
          result = await adapter.executeReadQuery(sql, queryParams);
        } catch (error: unknown) {
          if (error !== null && typeof error === "object" && "code" in error && error.code === "COLUMN_NOT_FOUND" && ("message" in error && typeof error.message === "string" && error.message.includes("rowid"))) {
            if (!input.keyColumn) {
              throw new ValidationError(
                "keyColumn is required for views and WITHOUT ROWID tables",
                "VALIDATION_ERROR"
              );
            }
            let fallbackInnerSql = `SELECT * FROM ${table}`;
            const fbWhereConditions = [`${keyColumn} IS NOT NULL`];
            if (input.conditions || input.whereClause) {
              const { sql: whereSql } = buildWhereClause(input.conditions, getWhereClause(input));
              if (whereSql !== "") fbWhereConditions.push(`(${whereSql})`);
            }
            fallbackInnerSql += ` WHERE ${fbWhereConditions.join(" AND ")}`;
            fallbackInnerSql += ` LIMIT ${input.limit}`;
            let fallbackSql = `SELECT json_group_object(${keyColumn}, ${valueColumn}) as object_result FROM (${fallbackInnerSql}) AS ${table}`;
            if (input.groupByColumn) {
              const groupByCol = input.allowExpressions ? input.groupByColumn : sanitizeIdentifier(input.groupByColumn);
              let groupAlias: string;
              if (input.allowExpressions) {
                groupAlias = '"group_val"';
              } else {
                const sanitizedAlias = sanitizeIdentifier(input.groupByColumn);
                groupAlias = sanitizedAlias === '"object_result"' ? '"group_val"' : sanitizedAlias;
              }
              fallbackSql = `SELECT ${groupByCol} AS ${groupAlias}, json_group_object(${keyColumn}, ${valueColumn}) as object_result FROM (${fallbackInnerSql}) AS ${table} GROUP BY ${groupAlias}`;
            }
            result = await adapter.executeReadQuery(fallbackSql, queryParams);
          } else {
            throw error;
          }
        }

        const computeGroupAliasKey = (): string | undefined => {
          if (!input.groupByColumn) return undefined;
          if (input.allowExpressions) return "group_val";
          const sanitized = sanitizeIdentifier(input.groupByColumn);
          const alias = sanitized === '"object_result"' || sanitized === '"array_result"' ? '"group_val"' : sanitized;
          return alias.replace(/^"|"$/g, '');
        };
        const groupAliasKey = computeGroupAliasKey();
        const parsedRows =
          result.rows?.map((row) => {
            const parsedRow: Record<string, unknown> = { ...row };
            if (Object.prototype.hasOwnProperty.call(parsedRow, "object_result")) {
              parsedRow["object_result"] = parseJsonValue(parsedRow["object_result"]);
            }
            if (groupAliasKey && Object.prototype.hasOwnProperty.call(parsedRow, groupAliasKey)) {
              const gv = parsedRow[groupAliasKey];
              if (gv instanceof Buffer || gv instanceof Uint8Array) {
                throw new DbMcpError(
                  "JSONB blob cannot be parsed directly. Use json() in SQL query.",
                  "JSON_PARSE_ERROR",
                  ErrorCategory.VALIDATION,
                );
              }
            }
            return parsedRow;
          }) ?? [];

        return {
          success: true,
          rowCount: parsedRows.length,
          rows: parsedRows,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Pretty print and compact JSON
 */
