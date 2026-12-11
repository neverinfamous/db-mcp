/**
 * JSON Query Tool Helpers
 *
 * Parameter parsing, inner ROWID resolution, ROWID fallback query execution,
 * and element mapping for sqlite_json_keys and sqlite_json_each.
 */

import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import { parseJsonValue } from "../../json-utils.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { setSafeOwnProp } from "../../../sqlite-helpers.js";
import { hasForbiddenCoreOwnKeys } from "../../schemas/core/queries-direct-preprocess.js";
import {
  INVALID_JSON_CORE_INPUT,
  JsonKeysCodeModeValidationSchema,
  JsonKeysValidationSchema,
  JsonEachCodeModeValidationSchema,
  JsonEachValidationSchema,
  preprocessJsonKeysInput,
  preprocessJsonEachInput,
  unwrapCleanJsonTupleOrMap,
  type JsonKeysInput,
  type JsonEachInput,
} from "../../schemas/json.js";
import {
  unwrapJsonTupleOrMapParams,
  resolveAttachedSchemaPositionalShift,
  resolveDottedTableColumnParam,
} from "./helpers.js";
import { supportsJsonValidMode9 } from "./mutation-helpers.js";

export async function parseJsonKeysParams(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<JsonKeysInput> {
  if (!isCodeMode) {
    return JsonKeysValidationSchema.parse(params);
  }
  if (
    typeof params === "object" &&
    params !== null &&
    hasForbiddenCoreOwnKeys(params)
  ) {
    return JsonKeysCodeModeValidationSchema.parse(INVALID_JSON_CORE_INPUT);
  }
  const unwrapped = unwrapCleanJsonTupleOrMap(
    params,
    "keys",
    unwrapJsonTupleOrMapParams,
  );
  if (typeof unwrapped === "symbol") {
    return JsonKeysCodeModeValidationSchema.parse(unwrapped);
  }
  const pre = preprocessJsonKeysInput(unwrapped, true);
  if (typeof pre === "symbol") {
    return JsonKeysCodeModeValidationSchema.parse(pre);
  }
  const shifted = await resolveAttachedSchemaPositionalShift(
    adapter,
    pre,
    "path",
  );
  const aliasedParams = await resolveDottedTableColumnParam(adapter, shifted);
  return JsonKeysCodeModeValidationSchema.parse(aliasedParams);
}

export async function parseJsonEachParams(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<JsonEachInput> {
  if (!isCodeMode) {
    return JsonEachValidationSchema.parse(params);
  }
  if (
    typeof params === "object" &&
    params !== null &&
    hasForbiddenCoreOwnKeys(params)
  ) {
    return JsonEachCodeModeValidationSchema.parse(INVALID_JSON_CORE_INPUT);
  }
  const unwrapped = unwrapCleanJsonTupleOrMap(
    params,
    "each",
    unwrapJsonTupleOrMapParams,
  );
  if (typeof unwrapped === "symbol") {
    return JsonEachCodeModeValidationSchema.parse(unwrapped);
  }
  const pre = preprocessJsonEachInput(unwrapped, true);
  if (typeof pre === "symbol") {
    return JsonEachCodeModeValidationSchema.parse(pre);
  }
  const shifted = await resolveAttachedSchemaPositionalShift(
    adapter,
    pre,
    "path",
  );
  const aliasedParams = await resolveDottedTableColumnParam(adapter, shifted);
  return JsonEachCodeModeValidationSchema.parse(aliasedParams);
}

export async function resolveQueryJsonValidCond(
  adapter: SqliteAdapter,
  safeColumn: string,
): Promise<string> {
  const useMode9 = await supportsJsonValidMode9(adapter);
  return useMode9
    ? `COALESCE(json_valid(${safeColumn}, 9), 0) = 1`
    : `COALESCE(json_valid(${safeColumn}), 0) = 1`;
}

export async function resolveEachInnerRowidSelect(
  adapter: SqliteAdapter,
  resolvedTarget: { table: string; schema: string },
): Promise<string> {
  const defaultExpr = `CASE WHEN typeof(rowid) = 'integer' THEN rowid WHEN typeof(_rowid_) = 'integer' THEN _rowid_ WHEN typeof(oid) = 'integer' THEN oid ELSE null END as __mcp_rowid__`;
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
      return "null as __mcp_rowid__";
    }
    if (tblType !== "table") {
      return defaultExpr;
    }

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
    const unshadowedAlias = (["_rowid_", "rowid", "oid"] as const).find(
      (alias) => !colNamesLower.has(alias),
    );
    if (unshadowedAlias !== undefined) {
      return `CASE WHEN typeof(${unshadowedAlias}) = 'integer' THEN ${unshadowedAlias} ELSE null END as __mcp_rowid__`;
    }

    const pkCols = visibleCols.filter((r) => Number(r["pk"] ?? 0) > 0);
    const singleIntPk =
      pkCols.length === 1 &&
      typeof pkCols[0]?.["type"] === "string" &&
      pkCols[0]["type"].trim().toUpperCase() === "INTEGER"
        ? String(pkCols[0]["name"])
        : undefined;
    if (singleIntPk === undefined) {
      return "null as __mcp_rowid__";
    }
    const quotedPk = `"${singleIntPk.replace(/"/g, '""')}"`;
    return `CASE WHEN typeof(${quotedPk}) = 'integer' THEN ${quotedPk} ELSE null END as __mcp_rowid__`;
  } catch {
    return defaultExpr;
  }
}

export async function executeJsonEachWithRowidFallback(
  adapter: SqliteAdapter,
  options: {
    safeTable: string;
    safeColumn: string;
    normalizedConditions: JsonEachInput["conditions"];
    input: JsonEachInput;
    path: string;
    jsonValidCond: string;
    innerRowidSelectExpr: string;
    outerRowidSelectExpr: string;
    safeEachValueExpr: string;
    limitClause: string;
  },
): Promise<Record<string, unknown>[]> {
  const {
    safeTable,
    safeColumn,
    normalizedConditions,
    input,
    path,
    jsonValidCond,
    innerRowidSelectExpr,
    outerRowidSelectExpr,
    safeEachValueExpr,
    limitClause,
  } = options;

  let whereFilter = jsonValidCond;
  const queryParams: unknown[] = [];
  if (normalizedConditions || input.whereClause) {
    const { sql: whereSql, params: whereParams } = buildWhereClause(
      normalizedConditions,
      getWhereClause(input),
    );
    if (whereSql !== "") {
      whereFilter = `(${whereSql}) AND ${jsonValidCond}`;
      queryParams.push(...whereParams);
    }
  }
  queryParams.push(path);

  const sql = `SELECT ${outerRowidSelectExpr}, je.key, ${safeEachValueExpr}, je.type FROM (SELECT ${innerRowidSelectExpr}, ${safeColumn} FROM ${safeTable} WHERE ${whereFilter} LIMIT -1 OFFSET 0) AS t CROSS JOIN json_each(t.${safeColumn}, ?) AS je${limitClause}`;

  try {
    const result = await adapter.executeReadQuery(sql, queryParams);
    return result.rows ?? [];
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
      const fallbackSql = `SELECT null as row_id, je.key, ${safeEachValueExpr}, je.type FROM (SELECT ${safeColumn} FROM ${safeTable} WHERE ${whereFilter} LIMIT -1 OFFSET 0) AS t CROSS JOIN json_each(t.${safeColumn}, ?) AS je${limitClause}`;
      const fallbackRes = await adapter.executeReadQuery(
        fallbackSql,
        queryParams,
      );
      return fallbackRes.rows ?? [];
    }
    throw error;
  }
}

export function parseJsonEachElements(
  rows: Record<string, unknown>[],
): Record<string, unknown>[] {
  return rows.map((row) => {
    let val = row["value"];
    const t = row["type"];
    if (t === "true") val = true;
    else if (t === "false") val = false;
    else if ((t === "object" || t === "array") && typeof val === "string") {
      val = parseJsonValue(val);
    }

    const keepRowId =
      typeof row["row_id"] === "number" || typeof row["row_id"] === "string";
    const parsedRow: Record<string, unknown> = {};
    for (const k in row) {
      if (!Object.hasOwn(row, k)) continue;
      if (!keepRowId && k === "row_id") continue;
      setSafeOwnProp(parsedRow, k, k === "value" ? val : row[k]);
    }
    if (!Object.hasOwn(parsedRow, "value")) {
      parsedRow["value"] = val;
    }
    return parsedRow;
  });
}
