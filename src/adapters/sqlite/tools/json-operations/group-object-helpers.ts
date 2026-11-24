/**
 * JSON Group Object Query & Parsing Helpers
 */

import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import { parseJsonValue } from "../../json-utils.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { unquoteIdentifier } from "../../../../utils/index.js";
import { DbMcpError, ErrorCategory } from "../../../../utils/errors/index.js";
import {
  INVALID_JSON_CORE_INPUT,
  JsonGroupObjectCodeModeValidationSchema,
  JsonGroupObjectValidationSchema,
  preprocessJsonGroupObjectInput,
  unwrapCleanJsonTupleOrMap,
  type JsonGroupObjectInput,
} from "../../schemas/json.js";
import { hasForbiddenCoreOwnKeys } from "../../schemas/core/queries-direct-preprocess.js";
import { unwrapJsonTupleOrMapParams } from "./helpers.js";
import { resolveGroupObjectTableAndColumns } from "./group-object-resolution.js";

export function parseGroupObjectRows(
  rows: Record<string, unknown>[] | undefined,
  groupAlias: string | undefined,
): Record<string, unknown>[] {
  const groupAliasKey =
    groupAlias !== undefined ? unquoteIdentifier(groupAlias) : undefined;
  return (
    rows?.map((row) => {
      const parsedRow: Record<string, unknown> = { ...row };
      if (Object.hasOwn(parsedRow, "object_result")) {
        parsedRow["object_result"] = parseJsonValue(parsedRow["object_result"]);
      }
      if (
        groupAliasKey !== undefined &&
        Object.hasOwn(parsedRow, groupAliasKey)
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

export function isGroupObjectRowidNotFoundError(error: unknown): boolean {
  return (
    error !== null &&
    typeof error === "object" &&
    "code" in error &&
    error.code === "COLUMN_NOT_FOUND" &&
    "message" in error &&
    typeof error.message === "string" &&
    /\b(rowid|_rowid_|oid)\b/i.test(error.message)
  );
}

export async function parseGroupObjectParams(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<JsonGroupObjectInput> {
  if (!isCodeMode) {
    return JsonGroupObjectValidationSchema.parse(params);
  }
  if (
    typeof params === "object" &&
    params !== null &&
    hasForbiddenCoreOwnKeys(params)
  ) {
    return JsonGroupObjectCodeModeValidationSchema.parse(
      INVALID_JSON_CORE_INPUT,
    );
  }
  const unwrapped = unwrapCleanJsonTupleOrMap(
    params,
    "groupObject",
    unwrapJsonTupleOrMapParams,
  );
  if (typeof unwrapped === "symbol") {
    return JsonGroupObjectCodeModeValidationSchema.parse(unwrapped);
  }
  const pre = preprocessJsonGroupObjectInput(unwrapped, true);
  if (typeof pre === "symbol") {
    return JsonGroupObjectCodeModeValidationSchema.parse(pre);
  }
  const aliasedParams = await resolveGroupObjectTableAndColumns(adapter, pre);
  return JsonGroupObjectCodeModeValidationSchema.parse(aliasedParams);
}

export function buildStandardGroupObjectSql(
  safeTable: string,
  subqueryAlias: string,
  rowidCols: string[],
  keyColumn: string,
  valueColumn: string,
  normalizedConditions: JsonGroupObjectInput["conditions"],
  input: JsonGroupObjectInput,
  groupByCol: string | undefined,
  safeGroupObjSelectExpr: string | undefined,
  collectParams: boolean,
): { sql: string; queryParams: unknown[] } {
  const queryParams: unknown[] = [];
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
      if (collectParams) queryParams.push(...whereParams);
    }
  }
  innerSql += ` WHERE ${whereConditions.join(" AND ")}`;
  innerSql +=
    input.offset > 0
      ? ` LIMIT ${input.limit} OFFSET ${input.offset}`
      : ` LIMIT ${input.limit}`;

  const sql =
    groupByCol !== undefined && safeGroupObjSelectExpr !== undefined
      ? `SELECT ${safeGroupObjSelectExpr}, json_group_object(${keyColumn}, ${valueColumn}) as object_result FROM (${innerSql}) AS ${subqueryAlias} GROUP BY ${groupByCol}`
      : `SELECT json_group_object(${keyColumn}, ${valueColumn}) as object_result FROM (${innerSql}) AS ${subqueryAlias}`;
  return { sql, queryParams };
}
