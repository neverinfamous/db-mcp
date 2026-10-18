/**
 * JSON Aggregation Tools
 *
 * Group-array and group-object tools using json_group_array() and json_group_object().
 */

import {
  buildWhereClause,
  getWhereClause,
} from "../../../../utils/where-clause.js";
import { parseJsonValue } from "../../json-utils.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
  validateAggregateFunction,
  validateSafeExpression,
} from "../../../../utils/index.js";
import {
  formatHandlerError,
  ValidationError,
  DbMcpError,
  ErrorCategory,
} from "../../../../utils/errors/index.js";
import {
  JsonGroupArrayOutputSchema,
  JsonGroupObjectOutputSchema,
  JsonGroupArraySchema,
  JsonGroupObjectSchema,
} from "../../schemas/json.js";
import { resolveAliases } from "../../types.js";
import {
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "../core/convenience-schemas.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  resolveConditionsPolymorphism,
  isRowidAlias,
  unwrapSingleStringFields,
  resolveNormalizedConditions,
  resolveAndValidateGroupColumn,
  resolveAndValidateAggregateExpression,
} from "./helpers.js";

function collectRowidCols(
  allowExpressions: boolean,
  cols: (string | undefined)[],
): string[] {
  const rowidCols = new Set<string>();
  for (const col of cols) {
    if (col === undefined) continue;
    if (allowExpressions) {
      const stripped = col.replace(/'(?:[^']|'')*'/g, "");
      if (/\browid\b/i.test(stripped)) rowidCols.add("rowid");
      if (/\b_rowid_\b/i.test(stripped)) rowidCols.add("_rowid_");
      if (/\boid\b/i.test(stripped)) rowidCols.add("oid");
    } else {
      const unquoted = unquoteIdentifier(col).toLowerCase();
      if (
        unquoted === "rowid" ||
        unquoted === "_rowid_" ||
        unquoted === "oid"
      ) {
        rowidCols.add(unquoted);
      }
    }
  }
  return [...rowidCols];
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
        const aliasedParams = unwrapSingleStringFields(
          resolveConditionsPolymorphism(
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
          ),
          ["valueColumn", "groupByColumn"],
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
            safeTable,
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
              safeTable,
            );
            groupByCol = sanitizedAlias;
            groupAlias =
              sanitizedAlias === '"array_result"' ||
              sanitizedAlias === '"object_result"'
                ? '"group_val"'
                : sanitizedAlias;
          }
        }

        const normalizedConditions = await resolveNormalizedConditions(
          adapter,
          input.table,
          resolvedTarget,
          input.conditions,
        );

        const rowidCols = collectRowidCols(input.allowExpressions, [
          valCol,
          groupByCol,
        ]);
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
          sql = `SELECT ${groupByCol} AS ${groupAlias}, json_group_array(${valCol}) as array_result FROM (${innerSql}) AS ${subqueryAlias} GROUP BY ${groupByCol}`;
        }

        let result;
        try {
          result = await adapter.executeReadQuery(sql, queryParams);
        } catch (error: unknown) {
          if (
            rowidCols.length > 0 &&
            error !== null &&
            typeof error === "object" &&
            "code" in error &&
            error.code === "COLUMN_NOT_FOUND" &&
            "message" in error &&
            typeof error.message === "string" &&
            /\b(rowid|_rowid_|oid)\b/i.test(error.message) &&
            !isRowidAlias(input.valueColumn, resolvedTarget.table) &&
            (input.groupByColumn === undefined ||
              !isRowidAlias(input.groupByColumn, resolvedTarget.table))
          ) {
            let fallbackInnerSql = `SELECT * FROM ${safeTable}`;
            if (normalizedConditions || input.whereClause) {
              const { sql: whereSql } = buildWhereClause(
                normalizedConditions,
                getWhereClause(input),
              );
              if (whereSql !== "") {
                fallbackInnerSql += ` WHERE ${whereSql}`;
              }
            }
            fallbackInnerSql +=
              input.offset > 0
                ? ` LIMIT ${input.limit} OFFSET ${input.offset}`
                : ` LIMIT ${input.limit}`;
            let fallbackSql = `SELECT json_group_array(${valCol}) as array_result FROM (${fallbackInnerSql}) AS ${subqueryAlias}`;
            if (groupByCol !== undefined && groupAlias !== undefined) {
              fallbackSql = `SELECT ${groupByCol} AS ${groupAlias}, json_group_array(${valCol}) as array_result FROM (${fallbackInnerSql}) AS ${subqueryAlias} GROUP BY ${groupByCol}`;
            }
            result = await adapter.executeReadQuery(fallbackSql, queryParams);
          } else {
            throw error;
          }
        }

        const groupAliasKey =
          groupAlias !== undefined ? unquoteIdentifier(groupAlias) : undefined;
        const parsedRows =
          result.rows?.map((row) => {
            const parsedRow: Record<string, unknown> = { ...row };
            if (
              Object.prototype.hasOwnProperty.call(parsedRow, "array_result")
            ) {
              parsedRow["array_result"] = parseJsonValue(
                parsedRow["array_result"],
              );
            }
            if (
              groupAliasKey &&
              Object.prototype.hasOwnProperty.call(parsedRow, groupAliasKey)
            ) {
              const gv = parsedRow[groupAliasKey];
              if (gv instanceof Buffer || gv instanceof Uint8Array) {
                throw new ValidationError(
                  "JSONB blob cannot be parsed directly. Use json() in SQL query.",
                  "JSON_PARSE_ERROR",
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
        const hasKeyCol =
          isRecord(params) &&
          (params["keyColumn"] !== undefined ||
            params["key"] !== undefined ||
            params["keyCol"] !== undefined ||
            params["keyColumnName"] !== undefined);
        const hasValueOrAgg =
          isRecord(params) &&
          (params["valueColumn"] !== undefined ||
            params["value"] !== undefined ||
            params["valColumn"] !== undefined ||
            params["valueCol"] !== undefined ||
            params["valueColumnName"] !== undefined ||
            params["aggregateFunction"] !== undefined ||
            params["aggregate"] !== undefined ||
            params["agg"] !== undefined ||
            params["aggFunction"] !== undefined);
        const columnTarget =
          !hasKeyCol && hasValueOrAgg ? "keyColumn" : "valueColumn";

        const aliasedParams = unwrapSingleStringFields(
          resolveConditionsPolymorphism(
            resolveAliases(params, {
              tableName: "table",
              name: "table",
              key: "keyColumn",
              keyCol: "keyColumn",
              keyColumnName: "keyColumn",
              value: "valueColumn",
              valColumn: "valueColumn",
              valueCol: "valueColumn",
              valueColumnName: "valueColumn",
              column: columnTarget,
              columnName: columnTarget,
              col: columnTarget,
              groupBy: "groupByColumn",
              groupColumn: "groupByColumn",
              group: "groupByColumn",
              aggregate: "aggregateFunction",
              agg: "aggregateFunction",
              aggFunction: "aggregateFunction",
              allowExpression: "allowExpressions",
              expressions: "allowExpressions",
              condition: "conditions",
              filter: "conditions",
              where: "whereClause",
            }),
          ),
          ["keyColumn", "valueColumn", "groupByColumn"],
        );
        input = JsonGroupObjectSchema.parse(aliasedParams);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        if (input.aggregateFunction && input.valueColumn) {
          throw new ValidationError(
            "Cannot specify both valueColumn and aggregateFunction. Use aggregateFunction for aggregates or valueColumn for standard grouping.",
            "VALIDATION_ERROR",
          );
        }
        if (!input.aggregateFunction && !input.valueColumn) {
          throw new ValidationError(
            "valueColumn is required unless using aggregateFunction parameter",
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
        const safeTable = resolvedTarget.safeTable;
        const subqueryAlias = quoteSingleIdentifier(resolvedTarget.table);

        const normalizedConditions = await resolveNormalizedConditions(
          adapter,
          input.table,
          resolvedTarget,
          input.conditions,
        );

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
              safeTable,
            );
            groupByCol = sanitizedAlias;
            groupAlias =
              sanitizedAlias === '"object_result"' ||
              sanitizedAlias === '"array_result"'
                ? '"group_val"'
                : sanitizedAlias;
          }
        }

        // Handle aggregate function mode - uses subquery pattern
        if (input.aggregateFunction) {
          validateAggregateFunction(input.aggregateFunction);
          const safeAggExpr = await resolveAndValidateAggregateExpression(
            adapter,
            input.table,
            resolvedTarget.table,
            input.aggregateFunction,
            safeTable,
          );

          let keyCol: string;
          if (input.keyColumn) {
            if (input.allowExpressions) {
              validateSafeExpression(input.keyColumn, "keyColumn");
              keyCol = input.keyColumn;
            } else {
              keyCol = await resolveAndValidateGroupColumn(
                adapter,
                input.table,
                resolvedTarget.table,
                input.keyColumn,
                safeTable,
              );
            }
          } else {
            keyCol = "rowid";
          }

          let subquery = "";
          let outerSelect = "";
          let outerGroupBy = "";

          if (groupByCol !== undefined && groupAlias !== undefined) {
            subquery = `SELECT ${groupByCol} as group_key, ${keyCol} as agg_key, ${safeAggExpr} as agg_value FROM ${safeTable}`;
            const whereConditions = [`${keyCol} IS NOT NULL`];
            if (normalizedConditions || input.whereClause) {
              const { sql: whereSql, params: whereParams } = buildWhereClause(
                normalizedConditions,
                getWhereClause(input),
              );
              if (whereSql !== "") {
                whereConditions.push(`(${whereSql})`);
                queryParams.push(...whereParams);
              }
            }
            subquery += ` WHERE ${whereConditions.join(" AND ")}`;
            subquery += ` GROUP BY ${groupByCol}, ${keyCol}`;
            subquery +=
              input.offset > 0
                ? ` LIMIT ${input.limit} OFFSET ${input.offset}`
                : ` LIMIT ${input.limit}`;

            outerSelect = `_sub.group_key AS ${groupAlias}, json_group_object(_sub.agg_key, _sub.agg_value) as object_result`;
            outerGroupBy = ` GROUP BY _sub.group_key`;
          } else {
            subquery = `SELECT ${keyCol} as agg_key, ${safeAggExpr} as agg_value FROM ${safeTable}`;
            const whereConditions = [`${keyCol} IS NOT NULL`];
            if (normalizedConditions || input.whereClause) {
              const { sql: whereSql, params: whereParams } = buildWhereClause(
                normalizedConditions,
                getWhereClause(input),
              );
              if (whereSql !== "") {
                whereConditions.push(`(${whereSql})`);
                queryParams.push(...whereParams);
              }
            }
            subquery += ` WHERE ${whereConditions.join(" AND ")}`;
            subquery += ` GROUP BY ${keyCol}`;
            subquery +=
              input.offset > 0
                ? ` LIMIT ${input.limit} OFFSET ${input.offset}`
                : ` LIMIT ${input.limit}`;

            outerSelect = `json_group_object(_sub.agg_key, _sub.agg_value) as object_result`;
          }

          const sql = `SELECT ${outerSelect} FROM (${subquery}) AS _sub${outerGroupBy}`;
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
              if (!input.keyColumn) {
                throw new ValidationError(
                  "keyColumn is required for views and WITHOUT ROWID tables",
                  "VALIDATION_ERROR",
                );
              }
            }
            throw error;
          }

          const groupAliasKey =
            groupAlias !== undefined ? unquoteIdentifier(groupAlias) : undefined;
          const parsedRows =
            result.rows?.map((row) => {
              const parsedRow: Record<string, unknown> = { ...row };
              if (
                Object.prototype.hasOwnProperty.call(parsedRow, "object_result")
              ) {
                parsedRow["object_result"] = parseJsonValue(
                  parsedRow["object_result"],
                );
              }
              if (
                groupAliasKey &&
                Object.prototype.hasOwnProperty.call(parsedRow, groupAliasKey)
              ) {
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

        // Standard mode: valueColumn is guaranteed present here
        const rawValueCol = input.valueColumn ?? "";
        let keyColumn: string;
        if (input.keyColumn) {
          if (input.allowExpressions) {
            validateSafeExpression(input.keyColumn, "keyColumn");
            keyColumn = input.keyColumn;
          } else {
            keyColumn = await resolveAndValidateGroupColumn(
              adapter,
              input.table,
              resolvedTarget.table,
              input.keyColumn,
              safeTable,
            );
          }
        } else {
          keyColumn = "rowid";
        }

        let valueColumn: string;
        if (input.allowExpressions) {
          validateSafeExpression(rawValueCol, "valueColumn");
          valueColumn = rawValueCol;
        } else {
          valueColumn = await resolveAndValidateGroupColumn(
            adapter,
            input.table,
            resolvedTarget.table,
            rawValueCol,
            safeTable,
          );
        }

        const rowidCols = collectRowidCols(input.allowExpressions, [
          keyColumn,
          valueColumn,
          groupByCol,
        ]);
        let innerSql =
          rowidCols.length > 0
            ? `SELECT ${rowidCols.join(", ")}, * FROM ${safeTable}`
            : `SELECT * FROM ${safeTable}`;
        const whereConditions = [`${keyColumn} IS NOT NULL`];
        if (normalizedConditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(
            normalizedConditions,
            getWhereClause(input),
          );
          if (whereSql !== "") {
            whereConditions.push(`(${whereSql})`);
            queryParams.push(...whereParams);
          }
        }

        innerSql += ` WHERE ${whereConditions.join(" AND ")}`;
        innerSql +=
          input.offset > 0
            ? ` LIMIT ${input.limit} OFFSET ${input.offset}`
            : ` LIMIT ${input.limit}`;

        let sql = `SELECT json_group_object(${keyColumn}, ${valueColumn}) as object_result FROM (${innerSql}) AS ${subqueryAlias}`;
        if (groupByCol !== undefined && groupAlias !== undefined) {
          sql = `SELECT ${groupByCol} AS ${groupAlias}, json_group_object(${keyColumn}, ${valueColumn}) as object_result FROM (${innerSql}) AS ${subqueryAlias} GROUP BY ${groupByCol}`;
        }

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
            if (!input.keyColumn) {
              throw new ValidationError(
                "keyColumn is required for views and WITHOUT ROWID tables",
                "VALIDATION_ERROR",
              );
            }
            if (
              isRowidAlias(input.keyColumn, resolvedTarget.table) ||
              isRowidAlias(rawValueCol, resolvedTarget.table) ||
              (input.groupByColumn !== undefined &&
                isRowidAlias(input.groupByColumn, resolvedTarget.table))
            ) {
              throw error;
            }
            let fallbackInnerSql = `SELECT * FROM ${safeTable}`;
            const fbWhereConditions = [`${keyColumn} IS NOT NULL`];
            if (normalizedConditions || input.whereClause) {
              const { sql: whereSql } = buildWhereClause(
                normalizedConditions,
                getWhereClause(input),
              );
              if (whereSql !== "") fbWhereConditions.push(`(${whereSql})`);
            }
            fallbackInnerSql += ` WHERE ${fbWhereConditions.join(" AND ")}`;
            fallbackInnerSql +=
              input.offset > 0
                ? ` LIMIT ${input.limit} OFFSET ${input.offset}`
                : ` LIMIT ${input.limit}`;
            let fallbackSql = `SELECT json_group_object(${keyColumn}, ${valueColumn}) as object_result FROM (${fallbackInnerSql}) AS ${subqueryAlias}`;
            if (groupByCol !== undefined && groupAlias !== undefined) {
              fallbackSql = `SELECT ${groupByCol} AS ${groupAlias}, json_group_object(${keyColumn}, ${valueColumn}) as object_result FROM (${fallbackInnerSql}) AS ${subqueryAlias} GROUP BY ${groupByCol}`;
            }
            result = await adapter.executeReadQuery(fallbackSql, queryParams);
          } else {
            throw error;
          }
        }

        const groupAliasKey =
          groupAlias !== undefined ? unquoteIdentifier(groupAlias) : undefined;
        const parsedRows =
          result.rows?.map((row) => {
            const parsedRow: Record<string, unknown> = { ...row };
            if (
              Object.prototype.hasOwnProperty.call(parsedRow, "object_result")
            ) {
              parsedRow["object_result"] = parseJsonValue(
                parsedRow["object_result"],
              );
            }
            if (
              groupAliasKey &&
              Object.prototype.hasOwnProperty.call(parsedRow, groupAliasKey)
            ) {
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
