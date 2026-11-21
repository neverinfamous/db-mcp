/**
 * JSON Group Object Tool
 *
 * Aggregate key-value pairs into a JSON object using json_group_object().
 */

import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import { parseJsonValue } from "../../json-utils.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
  validateAggregateFunction,
} from "../../../../utils/index.js";
import {
  formatHandlerError,
  ValidationError,
  DbMcpError,
  ErrorCategory,
} from "../../../../utils/errors/index.js";
import {
  INVALID_JSON_CORE_INPUT,
  JsonGroupObjectCodeModeValidationSchema,
  JsonGroupObjectOutputSchema,
  JsonGroupObjectSchema,
  JsonGroupObjectValidationSchema,
  preprocessJsonGroupObjectInput,
  unwrapCleanJsonTupleOrMap,
} from "../../schemas/json.js";
import { hasForbiddenCoreOwnKeys } from "../../schemas/core/queries-direct-preprocess.js";
import {
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "../core/convenience-schemas.js";
import {
  isRowidAlias,
  unwrapJsonTupleOrMapParams,
  resolveNormalizedConditions,
  resolveAndValidateAggregateExpression,
} from "./helpers.js";
import {
  resolveColumnOrExpression,
  resolveUnshadowedImplicitRowidCols,
} from "./aggregation-helpers.js";
import { resolveGroupObjectTableAndColumns } from "./group-object-resolution.js";

function parseGroupObjectRows(
  rows: Record<string, unknown>[] | undefined,
  groupAlias: string | undefined,
): Record<string, unknown>[] {
  const groupAliasKey =
    groupAlias !== undefined ? unquoteIdentifier(groupAlias) : undefined;
  return (
    rows?.map((row) => {
      const parsedRow: Record<string, unknown> = { ...row };
      if (Object.prototype.hasOwnProperty.call(parsedRow, "object_result")) {
        parsedRow["object_result"] = parseJsonValue(parsedRow["object_result"]);
      }
      if (
        groupAliasKey !== undefined &&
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
    }) ?? []
  );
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
            input = JsonGroupObjectCodeModeValidationSchema.parse(
              INVALID_JSON_CORE_INPUT,
            );
          } else {
            const unwrapped = unwrapCleanJsonTupleOrMap(
              params,
              "groupObject",
              unwrapJsonTupleOrMapParams,
            );
            if (typeof unwrapped === "symbol") {
              input = JsonGroupObjectCodeModeValidationSchema.parse(unwrapped);
            } else {
              const pre = preprocessJsonGroupObjectInput(unwrapped, true);
              if (typeof pre === "symbol") {
                input = JsonGroupObjectCodeModeValidationSchema.parse(pre);
              } else {
                const aliasedParams = await resolveGroupObjectTableAndColumns(
                  adapter,
                  pre,
                );
                input =
                  JsonGroupObjectCodeModeValidationSchema.parse(aliasedParams);
              }
            }
          }
        } else {
          input = JsonGroupObjectValidationSchema.parse(params);
        }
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
          isCodeMode,
        );
        if (tableError) return tableError;

        const resolvedTarget = await resolveConvenienceTableTarget(
          adapter,
          input.table,
          isCodeMode,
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
          groupByCol = await resolveColumnOrExpression(
            adapter,
            input.table,
            resolvedTarget.table,
            input.groupByColumn,
            safeTable,
            input.allowExpressions,
            "groupByColumn",
            resolvedTarget.schema,
          );
          groupAlias =
            input.allowExpressions ||
            groupByCol === '"object_result"' ||
            groupByCol === '"array_result"'
              ? '"group_val"'
              : groupByCol;
        }

        if (input.aggregateFunction) {
          validateAggregateFunction(input.aggregateFunction);
          const safeAggExpr = await resolveAndValidateAggregateExpression(
            adapter,
            input.table,
            resolvedTarget.table,
            input.aggregateFunction,
            safeTable,
            resolvedTarget.schema,
          );

          const keyCol = input.keyColumn
            ? await resolveColumnOrExpression(
                adapter,
                input.table,
                resolvedTarget.table,
                input.keyColumn,
                safeTable,
                input.allowExpressions,
                "keyColumn",
                resolvedTarget.schema,
              )
            : "rowid";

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
          const limitSuffix =
            input.offset > 0
              ? ` LIMIT ${input.limit} OFFSET ${input.offset}`
              : ` LIMIT ${input.limit}`;

          let subquery: string;
          let outerSelect: string;
          let outerGroupBy = "";
          if (groupByCol !== undefined && groupAlias !== undefined) {
            subquery = `SELECT ${groupByCol} as group_key, ${keyCol} as agg_key, ${safeAggExpr} as agg_value FROM ${safeTable} WHERE ${whereConditions.join(" AND ")} GROUP BY ${groupByCol}, ${keyCol}${limitSuffix}`;
            outerSelect = `CASE WHEN typeof(_sub.group_key) = 'integer' AND (_sub.group_key > 9007199254740991 OR _sub.group_key < -9007199254740991) THEN CAST(_sub.group_key AS TEXT) ELSE _sub.group_key END AS ${groupAlias}, json_group_object(_sub.agg_key, _sub.agg_value) as object_result`;
            outerGroupBy = ` GROUP BY _sub.group_key`;
          } else {
            subquery = `SELECT ${keyCol} as agg_key, ${safeAggExpr} as agg_value FROM ${safeTable} WHERE ${whereConditions.join(" AND ")} GROUP BY ${keyCol}${limitSuffix}`;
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
              /\b(rowid|_rowid_|oid)\b/i.test(error.message) &&
              !input.keyColumn
            ) {
              throw new ValidationError(
                "keyColumn is required for views and WITHOUT ROWID tables",
                "VALIDATION_ERROR",
              );
            }
            throw error;
          }

          const parsedRows = parseGroupObjectRows(result.rows, groupAlias);
          return {
            success: true,
            rowCount: parsedRows.length,
            rows: parsedRows,
          };
        }

        const rawValueCol = input.valueColumn ?? "";
        const keyColumn = input.keyColumn
          ? await resolveColumnOrExpression(
              adapter,
              input.table,
              resolvedTarget.table,
              input.keyColumn,
              safeTable,
              input.allowExpressions,
              "keyColumn",
              resolvedTarget.schema,
            )
          : "rowid";

        const valueColumn = await resolveColumnOrExpression(
          adapter,
          input.table,
          resolvedTarget.table,
          rawValueCol,
          safeTable,
          input.allowExpressions,
          "valueColumn",
          resolvedTarget.schema,
        );

        const rowidCols = await resolveUnshadowedImplicitRowidCols(
          adapter,
          resolvedTarget,
          input.allowExpressions,
          [keyColumn, valueColumn, groupByCol],
        );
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

        const safeGroupObjSelectExpr =
          groupByCol !== undefined && groupAlias !== undefined
            ? `CASE WHEN typeof(${groupByCol}) = 'integer' AND (${groupByCol} > 9007199254740991 OR ${groupByCol} < -9007199254740991) THEN CAST(${groupByCol} AS TEXT) ELSE ${groupByCol} END AS ${groupAlias}`
            : undefined;
        let sql = `SELECT json_group_object(${keyColumn}, ${valueColumn}) as object_result FROM (${innerSql}) AS ${subqueryAlias}`;
        if (groupByCol !== undefined && safeGroupObjSelectExpr !== undefined) {
          sql = `SELECT ${safeGroupObjSelectExpr}, json_group_object(${keyColumn}, ${valueColumn}) as object_result FROM (${innerSql}) AS ${subqueryAlias} GROUP BY ${groupByCol}`;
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
              isRowidAlias(input.keyColumn, resolvedTarget.table, resolvedTarget.schema) ||
              isRowidAlias(rawValueCol, resolvedTarget.table, resolvedTarget.schema) ||
              (input.groupByColumn !== undefined &&
                isRowidAlias(
                  input.groupByColumn,
                  resolvedTarget.table,
                  resolvedTarget.schema,
                ))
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
            if (groupByCol !== undefined && safeGroupObjSelectExpr !== undefined) {
              fallbackSql = `SELECT ${safeGroupObjSelectExpr}, json_group_object(${keyColumn}, ${valueColumn}) as object_result FROM (${fallbackInnerSql}) AS ${subqueryAlias} GROUP BY ${groupByCol}`;
            }
            result = await adapter.executeReadQuery(fallbackSql, queryParams);
          } else {
            throw error;
          }
        }

        const parsedRows = parseGroupObjectRows(result.rows, groupAlias);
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
