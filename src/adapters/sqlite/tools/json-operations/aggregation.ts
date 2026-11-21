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
} from "../../../../utils/index.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { hasForbiddenCoreOwnKeys } from "../../schemas/core/queries-direct-preprocess.js";
import {
  INVALID_JSON_CORE_INPUT,
  JsonGroupArrayCodeModeValidationSchema,
  JsonGroupArrayOutputSchema,
  JsonGroupArraySchema,
  JsonGroupArrayValidationSchema,
  preprocessJsonGroupArrayInput,
  unwrapCleanJsonTupleOrMap,
} from "../../schemas/json.js";
import {
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "../core/convenience-schemas.js";
import {
  isRowidAlias,
  resolveNormalizedConditions,
  unwrapJsonTupleOrMapParams,
} from "./helpers.js";
import {
  resolveColumnOrExpression,
  resolveUnshadowedImplicitRowidCols,
  resolveGroupArrayTableAndColumns,
} from "./aggregation-helpers.js";

export { createJsonGroupObjectTool } from "./group-object.js";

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
            input = JsonGroupArrayCodeModeValidationSchema.parse(
              INVALID_JSON_CORE_INPUT,
            );
          } else {
            const unwrapped = unwrapCleanJsonTupleOrMap(
              params,
              "groupArray",
              unwrapJsonTupleOrMapParams,
            );
            if (typeof unwrapped === "symbol") {
              input = JsonGroupArrayCodeModeValidationSchema.parse(unwrapped);
            } else {
              const pre = preprocessJsonGroupArrayInput(unwrapped, true);
              if (typeof pre === "symbol") {
                input = JsonGroupArrayCodeModeValidationSchema.parse(pre);
              } else {
                const aliasedParams = await resolveGroupArrayTableAndColumns(
                  adapter,
                  pre,
                );
                input =
                  JsonGroupArrayCodeModeValidationSchema.parse(aliasedParams);
              }
            }
          }
        } else {
          input = JsonGroupArrayValidationSchema.parse(params);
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
        const safeTable = resolvedTarget.safeTable;
        const subqueryAlias = quoteSingleIdentifier(resolvedTarget.table);

        // Validate as identifier unless allowExpressions is true
        // Build inner query to apply limit BEFORE aggregation to prevent massive payloads/OOM
        const valCol = await resolveColumnOrExpression(
          adapter,
          input.table,
          resolvedTarget.table,
          input.valueColumn,
          safeTable,
          input.allowExpressions,
          "valueColumn",
          resolvedTarget.schema,
          isCodeMode,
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
            isCodeMode,
          );
          groupAlias =
            input.allowExpressions ||
            groupByCol === '"array_result"' ||
            groupByCol === '"object_result"'
              ? '"group_val"'
              : groupByCol;
        }

        const normalizedConditions = await resolveNormalizedConditions(
          adapter,
          input.table,
          resolvedTarget,
          input.conditions,
          isCodeMode,
        );

        const rowidCols = await resolveUnshadowedImplicitRowidCols(
          adapter,
          resolvedTarget,
          input.allowExpressions,
          [valCol, groupByCol],
        );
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

        const safeGroupSelectExpr =
          groupByCol !== undefined && groupAlias !== undefined
            ? `CASE WHEN typeof(${groupByCol}) = 'integer' AND (${groupByCol} > 9007199254740991 OR ${groupByCol} < -9007199254740991) THEN CAST(${groupByCol} AS TEXT) ELSE ${groupByCol} END AS ${groupAlias}`
            : undefined;
        let sql = `SELECT json_group_array(${valCol}) as array_result FROM (${innerSql}) AS ${subqueryAlias}`;
        if (groupByCol !== undefined && safeGroupSelectExpr !== undefined) {
          sql = `SELECT ${safeGroupSelectExpr}, json_group_array(${valCol}) as array_result FROM (${innerSql}) AS ${subqueryAlias} GROUP BY ${groupByCol}`;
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
            !isRowidAlias(
              input.valueColumn,
              resolvedTarget.table,
              resolvedTarget.schema,
            ) &&
            (input.groupByColumn === undefined ||
              !isRowidAlias(
                input.groupByColumn,
                resolvedTarget.table,
                resolvedTarget.schema,
              ))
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
            if (groupByCol !== undefined && safeGroupSelectExpr !== undefined) {
              fallbackSql = `SELECT ${safeGroupSelectExpr}, json_group_array(${valCol}) as array_result FROM (${fallbackInnerSql}) AS ${subqueryAlias} GROUP BY ${groupByCol}`;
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
