/**
 * JSON Diff Query & Batch Execution Helpers
 *
 * SQL construction, ROWID fallback query execution, and diff row processing
 * for sqlite_json_diff.
 */

import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { getErrorCode, ValidationError } from "../../../../utils/errors/index.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import { isJsonbSupported } from "../../json-utils.js";
import type { JsonDiffInput } from "../../schemas/json.js";
import { isDeepEqual, parseDiffSideValue, extractDiffRowId } from "./diff-helpers.js";

export interface DiffEntry {
  rowid?: number | string;
  path1Value: unknown;
  path2Value: unknown;
  identical: boolean;
}

export interface DiffKeyMetadata {
  pkColumns: string[];
  idSelect: string;
  rowidSelectExpr: string;
  unshadowedRowid: string | undefined;
  defaultOrderExpr: string;
  fallbackOrderExpr: string;
}

export interface DiffSqlPlan {
  baseSql: string;
  queryParams: unknown[];
  pkColumns: string[];
  rowidSelectExpr: string;
  unshadowedRowid: string | undefined;
  fallbackOrderExpr: string;
}

export interface DiffBatchState {
  baseSql: string;
  rowidSelectExpr: string;
  unshadowedRowid: string | undefined;
  fallbackOrderExpr: string;
  pkColumns: string[];
  diffs: DiffEntry[];
  lastRowid: number | null;
  offset: number;
  skippedDiffs: number;
  hasMore: boolean;
  iterations: number;
}

function safe64IntExpr(expr: string): string {
  return `CASE WHEN typeof(${expr}) = 'integer' AND (${expr} > 9007199254740991 OR ${expr} < -9007199254740991) THEN CAST(${expr} AS TEXT) ELSE ${expr} END`;
}

export async function resolveDiffKeyMetadata(
  adapter: SqliteAdapter,
  resolvedTarget: { table: string; schema: string },
): Promise<DiffKeyMetadata> {
  const pragmaQuery = resolvedTarget.schema
    ? `PRAGMA ${quoteSingleIdentifier(resolvedTarget.schema)}.table_xinfo(${quoteSingleIdentifier(resolvedTarget.table)})`
    : `PRAGMA table_xinfo(${quoteSingleIdentifier(resolvedTarget.table)})`;
  const pragmaResult = await adapter.executeReadQuery(pragmaQuery);
  const visibleRows = (pragmaResult.rows ?? []).filter(
    (r) => Number(r["hidden"] ?? 0) !== 1,
  );
  const columns = visibleRows.map((r) => String(r["name"]));
  const pkColumns = visibleRows
    .filter((r) => Number(r["pk"]) > 0)
    .sort((a, b) => Number(a["pk"]) - Number(b["pk"]))
    .map((r) => String(r["name"]));

  const idColumnName =
    columns.find((c) => c.toLowerCase() === "id") ??
    columns.find((c) => /^(?:rowid|_rowid_|oid)$/i.test(c));
  const hasIdColumn = pkColumns.length === 0 && idColumnName !== undefined;

  let idSelect = "";
  if (pkColumns.length > 0) {
    idSelect =
      pkColumns
        .map(
          (pk, idx) =>
            `${safe64IntExpr(quoteSingleIdentifier(pk))} as __mcp_pk_${idx}__`,
        )
        .join(", ") + ", ";
  } else if (hasIdColumn && idColumnName !== undefined) {
    idSelect = `${safe64IntExpr(quoteSingleIdentifier(idColumnName))} as __mcp_id__, `;
  }

  const allColNamesLower = new Set(columns.map((c) => c.toLowerCase()));
  const unshadowedRowid = (["rowid", "_rowid_", "oid"] as const).find(
    (alias) => !allColNamesLower.has(alias),
  );
  const outerFallbackOrderExpr =
    pkColumns.length > 0
      ? ` ORDER BY ${pkColumns.map((_, idx) => `__mcp_pk_${idx}__ ASC`).join(", ")}`
      : hasIdColumn && idColumnName !== undefined
        ? ` ORDER BY __mcp_id__ ASC`
        : "";
  const fallbackOrderExpr =
    pkColumns.length > 0
      ? ` ORDER BY ${pkColumns.map((pk) => quoteSingleIdentifier(pk) + " ASC").join(", ")}`
      : hasIdColumn && idColumnName !== undefined
        ? ` ORDER BY ${quoteSingleIdentifier(idColumnName)} ASC`
        : "";
  const rowidSelectExpr =
    unshadowedRowid !== undefined
      ? `${safe64IntExpr(unshadowedRowid)} as __mcp_rowid__`
      : "NULL as __mcp_rowid__";
  const defaultOrderExpr =
    unshadowedRowid !== undefined
      ? ` ORDER BY ${unshadowedRowid} ASC`
      : fallbackOrderExpr;

  return {
    pkColumns,
    idSelect,
    rowidSelectExpr,
    unshadowedRowid,
    defaultOrderExpr,
    fallbackOrderExpr: `${fallbackOrderExpr}\0${outerFallbackOrderExpr}`,
  };
}

export async function buildDiffSqlPlan(
  adapter: SqliteAdapter,
  input: JsonDiffInput,
  resolvedTarget: { table: string; safeTable: string; schema: string },
  column: string,
  normalizedConditions: JsonDiffInput["conditions"],
): Promise<DiffSqlPlan> {
  const isValidExpr = isJsonbSupported()
    ? `COALESCE(json_valid(${column}, 9), 0) != 0`
    : `COALESCE(json_valid(${column}), 0) = 1`;

  const safeExtract1 = `CASE WHEN (${isValidExpr} OR ${column} IS NULL) THEN json_extract(${column}, ?) ELSE NULL END`;
  const safeExtract2 = `CASE WHEN (${isValidExpr} OR ${column} IS NULL) THEN json_extract(${column}, ?) ELSE NULL END`;
  const safeType1 = `CASE WHEN ${column} IS NULL THEN NULL WHEN NOT (${isValidExpr}) THEN 'invalid' ELSE json_type(${column}, ?) END`;
  const safeType2 = `CASE WHEN ${column} IS NULL THEN NULL WHEN NOT (${isValidExpr}) THEN 'invalid' ELSE json_type(${column}, ?) END`;
  const safeIntText1 = `CASE WHEN (${isValidExpr} OR ${column} IS NULL) AND json_type(${column}, ?) IN ('integer', 'real') THEN (${column} -> ?) ELSE NULL END`;
  const safeIntText2 = `CASE WHEN (${isValidExpr} OR ${column} IS NULL) AND json_type(${column}, ?) IN ('integer', 'real') THEN (${column} -> ?) ELSE NULL END`;

  const keyMeta = await resolveDiffKeyMetadata(adapter, resolvedTarget);
  const [rawFallbackOrder, outerFallbackOrder] =
    keyMeta.fallbackOrderExpr.split("\0");
  const selectBody = `SELECT ${keyMeta.rowidSelectExpr}, ${keyMeta.idSelect}
    ${safeExtract1} as __mcp_path1_value__,
    ${safeType1} as __mcp_path1_type__,
    ${safeIntText1} as __mcp_path1_int_text__,
    ${safeExtract2} as __mcp_path2_value__,
    ${safeType2} as __mcp_path2_type__,
    ${safeIntText2} as __mcp_path2_int_text__
  FROM ${resolvedTarget.safeTable} WHERE 1=1`;

  const queryParams: unknown[] = [
    input.path1,
    input.path1,
    input.path1,
    input.path1,
    input.path2,
    input.path2,
    input.path2,
    input.path2,
  ];

  let userWherePart = "";
  if (normalizedConditions || input.whereClause) {
    const { sql: whereSql, params: whereParams } = buildWhereClause(
      normalizedConditions,
      getWhereClause(input),
    );
    if (whereSql !== "") {
      userWherePart = ` AND (${whereSql})`;
      queryParams.push(...whereParams);
    }
  }

  let baseSql: string;
  let fallbackOrderExpr: string;
  if (input.onlyDifferences) {
    const outerOrder =
      keyMeta.unshadowedRowid !== undefined
        ? " ORDER BY __mcp_rowid__ ASC"
        : (outerFallbackOrder ?? "");
    fallbackOrderExpr = outerFallbackOrder ?? "";
    baseSql = `SELECT * FROM (${selectBody}${userWherePart}__MCP_KEYSET__) WHERE (__mcp_path1_value__ IS NOT __mcp_path2_value__ OR __mcp_path1_int_text__ IS NOT __mcp_path2_int_text__ OR __mcp_path1_type__ IS NOT __mcp_path2_type__ OR __mcp_path1_type__ = 'invalid' OR __mcp_path2_type__ = 'invalid')${outerOrder}`;
  } else {
    fallbackOrderExpr = rawFallbackOrder ?? "";
    baseSql = `${selectBody}${userWherePart}__MCP_KEYSET__${keyMeta.defaultOrderExpr}`;
  }

  return {
    baseSql,
    queryParams,
    pkColumns: keyMeta.pkColumns,
    rowidSelectExpr: keyMeta.rowidSelectExpr,
    unshadowedRowid: keyMeta.unshadowedRowid,
    fallbackOrderExpr,
  };
}

function buildDiffBatchSqlAndParams(
  state: DiffBatchState,
  queryParams: unknown[],
  batchSize: number,
): { sql: string; params: unknown[] } {
  const useKeyset =
    state.unshadowedRowid !== undefined && state.lastRowid !== null;
  if (useKeyset && state.unshadowedRowid !== undefined) {
    const sql =
      state.baseSql.replace("__MCP_KEYSET__", ` AND ${state.unshadowedRowid} > ?`) +
      ` LIMIT ${batchSize}`;
    return { sql, params: [...queryParams, state.lastRowid] };
  }
  const useOffset =
    state.unshadowedRowid === undefined || state.offset > 0;
  const sql =
    state.baseSql.replace("__MCP_KEYSET__", "") +
    (useOffset ? ` LIMIT ${batchSize} OFFSET ${state.offset}` : ` LIMIT ${batchSize}`);
  return { sql, params: queryParams };
}

export async function executeDiffBatchWithFallback(
  adapter: SqliteAdapter,
  state: DiffBatchState,
  queryParams: unknown[],
  batchSize: number,
): Promise<Record<string, unknown>[]> {
  const { sql, params } = buildDiffBatchSqlAndParams(state, queryParams, batchSize);
  try {
    const result = await adapter.executeReadQuery(sql, params);
    return result.rows ?? [];
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    const errCode = getErrorCode(error);
    const lowerMsg = msg.toLowerCase();
    if (
      (errCode === "COLUMN_NOT_FOUND" || msg.includes("no such column")) &&
      (lowerMsg.includes("rowid") || lowerMsg.includes("oid"))
    ) {
      state.unshadowedRowid = undefined;
      state.lastRowid = null;
      state.baseSql = state.baseSql.replace(
        `SELECT ${state.rowidSelectExpr},`,
        "SELECT NULL as __mcp_rowid__,",
      );
      state.baseSql = state.baseSql.replace(
        /\s+ORDER BY (?:rowid|_rowid_|oid|__mcp_rowid__) ASC$/i,
        state.fallbackOrderExpr,
      );
      const retrySql =
        state.baseSql.replace("__MCP_KEYSET__", "") +
        ` LIMIT ${batchSize} OFFSET ${state.offset}`;
      const retry = await adapter.executeReadQuery(retrySql, queryParams);
      return retry.rows ?? [];
    }
    throw error;
  }
}

export function appendDiffBatchRows(
  rows: Record<string, unknown>[],
  state: DiffBatchState,
  input: JsonDiffInput,
  effectiveLimit: number,
): void {
  for (const row of rows) {
    if (state.diffs.length >= effectiveLimit) break;
    const p1Type = row["__mcp_path1_type__"];
    const p2Type = row["__mcp_path2_type__"];

    if (p1Type === "invalid" || p2Type === "invalid") {
      throw new ValidationError(
        "Malformed JSON detected in column",
        "MALFORMED_JSON",
        {
          suggestion:
            "Ensure all rows matching the conditions contain valid JSON data",
        },
      );
    }

    const side1 = parseDiffSideValue(
      p1Type,
      row["__mcp_path1_value__"],
      row["__mcp_path1_int_text__"],
    );
    const side2 = parseDiffSideValue(
      p2Type,
      row["__mcp_path2_value__"],
      row["__mcp_path2_int_text__"],
    );

    const typesCompatible =
      p1Type === p2Type ||
      ((p1Type === "integer" || p1Type === "real") &&
        (p2Type === "integer" || p2Type === "real"));
    const identical =
      typesCompatible && isDeepEqual(side1.compareVal, side2.compareVal);

    if (input.onlyDifferences) {
      if (identical) continue;
      if (state.skippedDiffs < input.offset) {
        state.skippedDiffs++;
        continue;
      }
    }

    const obj: DiffEntry = {
      path1Value: side1.parsed,
      path2Value: side2.parsed,
      identical,
    };
    const extractedRowId = extractDiffRowId(row, state.pkColumns);
    if (extractedRowId !== undefined) {
      obj.rowid = extractedRowId;
    }
    state.diffs.push(obj);
  }
}
