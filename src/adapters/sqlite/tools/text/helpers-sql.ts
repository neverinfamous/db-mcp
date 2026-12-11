/**
 * Text Tool SQL Builders & Row Sanitizers
 *
 * SELECT/WHERE query construction, UTF-16 surrogate-safe truncation,
 * and result row sanitization.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { setSafeOwnProp } from "../../../sqlite-helpers.js";
import { stringifyWithBigInt } from "../../../../utils/json-stringify.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import {
  buildWhereClause,
  getWhereClause,
  type WhereCondition,
} from "../../../../utils/where-clause.js";
import { isDbMcpError } from "../../../../utils/errors/index.js";
import { normalizeConvenienceConditions } from "../core/convenience.js";
import { isJsonbSupported } from "../../json-utils.js";
import {
  ROWID_ALIASES,
  validateColumnsExist,
} from "./helpers-columns.js";

/**
 * Build a SAFE SQL projection expression for reading a text/JSONB/64-bit integer
 * column without corrupting precision or running json_valid(col, 8) on < 3.45.
 */
export function formatTextColumnValueExpr(
  quotedCol: string,
  alias: string = quotedCol,
): string {
  return isJsonbSupported()
    ? `CASE WHEN typeof(${quotedCol}) = 'blob' AND COALESCE(json_valid(${quotedCol}, 8), 0) = 1 THEN json(${quotedCol}) WHEN typeof(${quotedCol}) = 'integer' AND (${quotedCol} > 9007199254740991 OR ${quotedCol} < -9007199254740991) THEN CAST(${quotedCol} AS TEXT) ELSE ${quotedCol} END AS ${alias}`
    : `CASE WHEN typeof(${quotedCol}) = 'integer' AND (${quotedCol} > 9007199254740991 OR ${quotedCol} < -9007199254740991) THEN CAST(${quotedCol} AS TEXT) ELSE ${quotedCol} END AS ${alias}`;
}

/**
 * Build a SAFE inline SQL value expression for text transforms (`case`, `substring`),
 * expanding JSONB blobs only on SQLite >= 3.45 and casting non-JSONB blobs to TEXT.
 */
export function buildTextTransformValueExpr(quotedCol: string): string {
  if (isJsonbSupported()) {
    return `CASE WHEN typeof(${quotedCol}) = 'blob' THEN CASE WHEN COALESCE(json_valid(${quotedCol}, 8), 0) = 1 THEN json(${quotedCol}) ELSE CAST(${quotedCol} AS TEXT) END ELSE ${quotedCol} END`;
  }
  return `CASE WHEN typeof(${quotedCol}) = 'blob' THEN CAST(${quotedCol} AS TEXT) ELSE ${quotedCol} END`;
}

async function fetchSelectTableRows(
  adapter: SqliteAdapter,
  tableCheck: { schema: string; table: string },
): Promise<Record<string, unknown>[]> {
  const lowerTable = tableCheck.table.toLowerCase();
  const isTempSystemTable =
    lowerTable === "sqlite_temp_master" || lowerTable === "sqlite_temp_schema";
  const pragmaQuery =
    tableCheck.schema && !isTempSystemTable
      ? `PRAGMA ${quoteSingleIdentifier(tableCheck.schema)}.table_xinfo(${quoteSingleIdentifier(tableCheck.table)})`
      : `PRAGMA table_xinfo(${quoteSingleIdentifier(tableCheck.table)})`;

  try {
    const tableInfo = await adapter.executeReadQuery(pragmaQuery);
    return (tableInfo.rows ?? []).filter((r) => Number(r["hidden"] ?? 0) !== 1);
  } catch {
    return [];
  }
}

function formatPrimaryKeyExpr(pkCols: Record<string, unknown>[]): string {
  const formatPkCol = (c: Record<string, unknown> | undefined): string => {
    const pkCol = quoteSingleIdentifier(
      typeof c?.["name"] === "string" ? c["name"] : "",
    );
    return `CASE WHEN typeof(${pkCol}) = 'blob' THEN quote(${pkCol}) WHEN typeof(${pkCol}) = 'integer' AND (${pkCol} > 9007199254740991 OR ${pkCol} < -9007199254740991) THEN CAST(${pkCol} AS TEXT) ELSE ${pkCol} END`;
  };
  return pkCols.length === 1
    ? formatPkCol(pkCols[0])
    : `json_array(${pkCols.map((c) => formatPkCol(c)).join(", ")})`;
}

function expandWildcardSelectCols(
  selectCols: string,
  tableRows: Record<string, unknown>[],
): string {
  if (!selectCols.startsWith("*, ") || tableRows.length === 0) {
    return selectCols;
  }
  const expandedCols = tableRows
    .filter(
      (r): r is Record<string, unknown> & { name: string } =>
        typeof r["name"] === "string",
    )
    .map((r) => formatTextColumnValueExpr(quoteSingleIdentifier(r.name)));
  return expandedCols.length > 0
    ? `${expandedCols.join(", ")}, ${selectCols.slice(3)}`
    : selectCols;
}

export function isMissingRowidError(err: unknown, rowidAlias: string): boolean {
  if (
    err instanceof Error &&
    (err.message.includes(`no such column: ${rowidAlias}`) ||
      err.message.includes(`Column '${rowidAlias}' not found`) ||
      err.message.includes("no such column: rowid") ||
      err.message.includes("Column 'rowid' not found"))
  ) {
    return true;
  }
  return (
    isDbMcpError(err) &&
    err.code === "COLUMN_NOT_FOUND" &&
    err.details !== undefined &&
    err.details !== null &&
    "resourceName" in err.details &&
    (err.details["resourceName"] === rowidAlias ||
      err.details["resourceName"] === "rowid")
  );
}

/**
 * Build SELECT SQL with an unshadowed rowid or WITHOUT ROWID primary key fallback.
 */
export async function buildRegexSelectSql(
  adapter: SqliteAdapter,
  tableSql: string,
  tableCheck: { schema: string; table: string },
  selectCols: string,
): Promise<string> {
  const tableRows = await fetchSelectTableRows(adapter, tableCheck);
  const pkCols = tableRows
    .filter((r) => "pk" in r && Number(r["pk"]) > 0)
    .sort((a, b) => Number(a["pk"]) - Number(b["pk"]));
  const isSingleIntPk =
    pkCols.length === 1 &&
    typeof pkCols[0]?.["type"] === "string" &&
    pkCols[0]["type"].trim().toUpperCase() === "INTEGER";

  const userNonPkCols = new Set<string>();
  let hasUserMcpRowidCol = false;
  for (const r of tableRows) {
    if (typeof r["name"] === "string") {
      if (r["name"].toLowerCase() === "__mcp_rowid__") {
        hasUserMcpRowidCol = true;
      }
      const isIntPk = isSingleIntPk && Number(r["pk"]) === 1;
      if (!isIntPk) {
        userNonPkCols.add(r["name"].toLowerCase());
      }
    }
  }
  const outRowidAlias = hasUserMcpRowidCol
    ? "__mcp_internal_rowid_99__"
    : "__mcp_rowid__";
  const effectiveSelectCols = expandWildcardSelectCols(selectCols, tableRows);
  const unshadowedAlias = ROWID_ALIASES.find(
    (alias) => !userNonPkCols.has(alias),
  );
  if (unshadowedAlias === undefined) {
    return pkCols.length > 0
      ? `SELECT ${formatPrimaryKeyExpr(pkCols)} as ${outRowidAlias}, ${effectiveSelectCols} FROM ${tableSql}`
      : `SELECT ${effectiveSelectCols} FROM ${tableSql}`;
  }

  const rowidExpr = `CASE WHEN typeof(${unshadowedAlias}) = 'integer' AND (${unshadowedAlias} > 9007199254740991 OR ${unshadowedAlias} < -9007199254740991) THEN CAST(${unshadowedAlias} AS TEXT) ELSE ${unshadowedAlias} END`;
  try {
    await adapter.executeReadQuery(
      `SELECT ${unshadowedAlias} FROM ${tableSql} LIMIT 1`,
    );
    return `SELECT ${rowidExpr} as ${outRowidAlias}, ${effectiveSelectCols} FROM ${tableSql}`;
  } catch (err: unknown) {
    if (!isMissingRowidError(err, unshadowedAlias)) {
      throw err;
    }
    return pkCols.length > 0
      ? `SELECT ${formatPrimaryKeyExpr(pkCols)} as ${outRowidAlias}, ${effectiveSelectCols} FROM ${tableSql}`
      : `SELECT ${effectiveSelectCols} FROM ${tableSql}`;
  }
}

/**
 * Validate condition columns and build a combined WHERE clause for regex/text tools.
 */
export async function buildRegexWhereClause(
  adapter: SqliteAdapter,
  rawTableInput: string,
  _tableSql: string,
  resolvedTableName: string,
  input: {
    conditions?: WhereCondition[] | undefined;
    whereClause?: string | undefined;
  },
  existingColumns?: ReadonlySet<string>,
): Promise<{ whereSql: string; whereParams: unknown[] }> {
  const clauses: string[] = [];
  const whereParams: unknown[] = [];

  if (input.conditions && input.conditions.length > 0) {
    const nonExprCols = input.conditions
      .filter((c) => !c.isExpression)
      .map((c) => c.column);
    const resolvedColMap = new Map<string, string>();
    if (nonExprCols.length > 0) {
      const resolvedCols = await validateColumnsExist(
        adapter,
        rawTableInput,
        nonExprCols,
      );
      for (let i = 0; i < nonExprCols.length; i++) {
        const rawCol = nonExprCols[i];
        const resCol = resolvedCols[i];
        if (rawCol !== undefined && resCol !== undefined) {
          resolvedColMap.set(rawCol, resCol);
        }
      }
    }

    const preResolvedConditions = input.conditions.map((cond) => {
      if (cond.isExpression !== undefined && cond.isExpression) return cond;
      const resolvedCol = resolvedColMap.get(cond.column);
      if (
        resolvedCol !== undefined &&
        existingColumns?.has(resolvedCol.toLowerCase()) === true
      ) {
        return {
          ...cond,
          column: quoteSingleIdentifier(resolvedCol),
        };
      }
      const rawUnquoted = unquoteIdentifier(cond.column);
      if (existingColumns?.has(rawUnquoted.toLowerCase()) === true) {
        return {
          ...cond,
          column: quoteSingleIdentifier(rawUnquoted),
        };
      }
      return cond;
    });

    const normalizedConditions = normalizeConvenienceConditions(
      preResolvedConditions,
      resolvedTableName,
      resolvedColMap,
    );
    const { sql: condSql, params: condParams } =
      buildWhereClause(normalizedConditions);
    if (condSql !== "") {
      clauses.push(condSql);
      whereParams.push(...condParams);
    }
  }

  const rawWhere = getWhereClause(input);
  if (rawWhere && rawWhere.trim() !== "") {
    const { sql: rawSql } = buildWhereClause(undefined, rawWhere);
    if (rawSql !== "") {
      clauses.push(rawSql);
    }
  }

  const whereSql =
    clauses.length > 1
      ? clauses.map((c) => `(${c})`).join(" AND ")
      : (clauses[0] ?? "");
  return { whereSql, whereParams };
}

/**
 * Truncate a string without splitting a UTF-16 surrogate pair at the boundary.
 */
export function truncateSurrogateSafe(
  str: string,
  maxLen: number,
  suffix = "",
): string {
  if (str.length <= maxLen) return str;
  const lastCode = str.charCodeAt(maxLen - 1);
  const end =
    lastCode >= 0xd800 && lastCode <= 0xdbff ? maxLen - 1 : maxLen;
  return str.slice(0, end) + suffix;
}

export function sanitizeCleanRow(cleanRow: Record<string, unknown>): void {
  for (const k of Object.keys(cleanRow)) {
    const val = cleanRow[k];
    if (typeof val === "number" && Object.is(val, -0)) {
      setSafeOwnProp(cleanRow, k, 0);
    } else if (typeof val === "string" && val.length > 500000) {
      setSafeOwnProp(cleanRow, k, truncateSurrogateSafe(val, 500000));
    } else if (
      val instanceof Uint8Array ||
      (typeof Buffer !== "undefined" && Buffer.isBuffer(val))
    ) {
      setSafeOwnProp(cleanRow, k, `[Blob: ${String(val.length)} bytes]`);
    }
  }
}

const UTF8_DECODER = new TextDecoder();

function resolveCaseInsensitiveColKey(
  row: Record<string, unknown>,
  regexColAlias: string,
  colName: string,
  colNameLower: string,
): string {
  for (const k in row) {
    if (
      Object.hasOwn(row, k) &&
      k !== regexColAlias &&
      k.toLowerCase() === colNameLower
    ) {
      return k;
    }
  }
  return colName;
}

export function extractCellStringValues(
  rawRows: Record<string, unknown>[],
  colName: string,
  regexColAlias = "__mcp_regex_col__",
): (string | null)[] {
  const colNameLower = colName.toLowerCase();
  let resolvedColKey: string | undefined;
  return rawRows.map((row) => {
    let rawValue = row[regexColAlias];
    if (rawValue === undefined) {
      if (resolvedColKey === undefined || !Object.hasOwn(row, resolvedColKey)) {
        resolvedColKey = resolveCaseInsensitiveColKey(
          row,
          regexColAlias,
          colName,
          colNameLower,
        );
      }
      rawValue = row[resolvedColKey];
    }
    if (rawValue === null || rawValue === undefined) {
      return null;
    }
    if (typeof rawValue === "string") {
      return truncateSurrogateSafe(rawValue, 500000);
    }
    if (rawValue instanceof Uint8Array) {
      const slice =
        rawValue.length > 30000 ? rawValue.subarray(0, 30000) : rawValue;
      return UTF8_DECODER.decode(slice);
    }
    if (typeof rawValue === "object") {
      try {
        return stringifyWithBigInt(rawValue, 2);
      } catch {
        return "[unserializable]";
      }
    }
    return typeof rawValue === "number" || typeof rawValue === "boolean"
      ? String(rawValue)
      : typeof rawValue === "bigint"
        ? rawValue.toString()
        : "";
  });
}
