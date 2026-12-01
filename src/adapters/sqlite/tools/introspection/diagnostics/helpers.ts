/**
 * Introspection Diagnostics Helpers
 *
 * Shared utilities for `sqlite_index_audit` and `sqlite_query_plan`:
 * - SQL comment / EXPLAIN prefix stripping and query explainability validation
 * - Index DDL classification (unique vs partial indexes)
 * - EXPLAIN QUERY PLAN detail parsing and table alias resolution
 * - Target table resolution and virtual/shadow table filtering
 */

import { stripSqlComments } from "../../../../sqlite-helpers.js";
import { extractMainStatementAfterWith } from "../../../../query-validation.js";
import { unquoteIdentifier } from "../../../../../utils/index.js";
import {
  SYNTHETIC_TABLES,
  IDENT_RE,
  maskSqlLiterals,
  hasQuotedIdentifierInSql,
  readIdentAt,
  skipParensAt,
  resolveTableAliasFromSql,
} from "./sql-alias-helpers.js";

export * from "./target-helpers.js";
export {
  SYNTHETIC_TABLES,
  IDENT_RE,
  maskSqlLiterals,
  readIdentAt,
  skipParensAt,
  resolveTableAliasFromSql,
};

export function stripLeadingComments(sql: string): string {
  let s = sql.trim();
  while (true) {
    const prev = s;
    s = s
      .replace(/^[;\s]+/, "")
      .replace(/^\/\*[\s\S]*?\*\/\s*/, "")
      .replace(/^--[^\r\n]*(?:\r?\n|$)\s*/, "");
    if (s === prev) break;
  }
  return s.trim();
}

/**
 * Strip leading SQL comments and any `EXPLAIN [QUERY PLAN]` prefix (including comments between tokens).
 */
export function stripLeadingExplainAndComments(sql: string): string {
  let s = stripLeadingComments(sql);
  while (/^EXPLAIN\b/i.test(s)) {
    s = stripLeadingComments(s.replace(/^EXPLAIN\b/i, ""));
    if (/^QUERY\b/i.test(s)) {
      const afterQuery = stripLeadingComments(s.replace(/^QUERY\b/i, ""));
      if (/^PLAN\b/i.test(afterQuery)) {
        s = stripLeadingComments(afterQuery.replace(/^PLAN\b/i, ""));
      }
    }
  }
  return s;
}

/**
 * Verify that a query (with leading comments/EXPLAIN stripped) is a valid DML/query statement
 * for `EXPLAIN QUERY PLAN`, including validating the main statement following a `WITH` CTE.
 */
export function isExplainableQuery(safeQuery: string): boolean {
  if (!/^(?:SELECT|WITH|UPDATE|DELETE|INSERT|REPLACE|VALUES)\b/i.test(safeQuery)) {
    return false;
  }
  if (/^WITH\b/i.test(safeQuery)) {
    const afterWith = extractMainStatementAfterWith(stripSqlComments(safeQuery).trim());
    if (afterWith === null) return false;
    return /^(?:SELECT|UPDATE|DELETE|INSERT|REPLACE|VALUES)\b/i.test(afterWith);
  }
  return true;
}

export function isSyntheticPlanTarget(
  targetTable: string | undefined,
  sql: string,
  localSyntheticTables: Set<string>,
  dynamicSyntheticTables: Set<string>,
): boolean {
  if (targetTable === undefined || targetTable === "") return false;
  const targetUpper = targetTable.toUpperCase();
  if (!localSyntheticTables.has(targetUpper)) return false;
  if (dynamicSyntheticTables.has(targetUpper)) {
    return true;
  }
  const escaped = targetTable.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const maskedSql = maskSqlLiterals(sql, false);
  const isExplicitInSql = new RegExp(
    `\\b(?:FROM|JOIN|UPDATE|INTO)\\s+(?:["'\`[]?[A-Za-z0-9_]+["'\`\\]]?\\s*\\.\\s*)?["'\`[]?${escaped}["'\`\\]]?(?=[\\s,;)]|$)`,
    "i",
  ).test(maskedSql);
  return !isExplicitInSql;
}

export function collectLocalSyntheticTables(
  planRows: Record<string, unknown>[],
  includeStatic = true,
): Set<string> {
  const localSyntheticTables = new Set(includeStatic ? SYNTHETIC_TABLES : []);
  for (const row of planRows) {
    const rawDetail = row["detail"];
    const detail =
      typeof rawDetail === "string"
        ? rawDetail
        : typeof rawDetail === "number" || typeof rawDetail === "boolean"
          ? String(rawDetail)
          : "";
    const synthMatch = /^(?:CO-ROUTINE|MATERIALIZE)\s+(.*)$/i.exec(detail);
    if (synthMatch?.[1] !== undefined && synthMatch[1] !== "") {
      localSyntheticTables.add(synthMatch[1].trim().toUpperCase());
    }
    if (includeStatic) {
      const valuesMatch = /([0-9]+-ROW\s+VALUES\s+CLAUSE|[0-9]+\s+CONSTANT\s+ROWS?)/i.exec(detail);
      if (valuesMatch?.[1] !== undefined && valuesMatch[1] !== "") {
        localSyntheticTables.add(valuesMatch[1].toUpperCase());
      }
      const subqMatch = /(?:\bSUBQUERY\s+\d+\b|\(SUBQUERY-\d+\))/i.exec(detail);
      if (subqMatch?.[0] !== undefined && subqMatch[0] !== "") {
        localSyntheticTables.add(subqMatch[0].toUpperCase());
      }
    }
  }
  return localSyntheticTables;
}

function stripExplainTablePrefix(body: string, sql: string | undefined): string {
  const tablePrefixMatch = /^(?:ON\s+TABLE|TABLE)\s+/i.exec(body);
  if (tablePrefixMatch === null) return body;

  const afterTablePrefix = body.slice(tablePrefixMatch[0].length).trim();
  const bodyWithoutJoinCheck = body
    .replace(/\s+(?:LEFT-JOIN|RIGHT-JOIN|FULL-JOIN|EXISTS)$/i, "")
    .trim();
  const targetBeforeUsing = bodyWithoutJoinCheck
    .replace(
      /\s+(?:USING\s+(?:(?:INTEGER\s+)?PRIMARY\s+KEY\b|AUTOMATIC\s+(?:PARTIAL\s+)?(?:COVERING\s+)?INDEX\b|(?:PARTIAL\s+)?(?:COVERING\s+)?INDEX\s+\S)|VIRTUAL\s+TABLE\s+INDEX\b)[\s\S]*$/i,
      "",
    )
    .trim();
  const asInCheck = /^(.+?)\s+AS\s+(.+)$/i.exec(targetBeforeUsing);
  const keepTableWord =
    /^(?:USING|AS)\b/i.test(afterTablePrefix) ||
    hasQuotedIdentifierInSql(bodyWithoutJoinCheck, sql) ||
    hasQuotedIdentifierInSql(targetBeforeUsing, sql) ||
    (asInCheck?.[1] !== undefined &&
      hasQuotedIdentifierInSql(asInCheck[1].trim(), sql)) ||
    !/^(?:ON\s+TABLE|TABLE)\s+/.test(body);
  return keepTableWord ? body : afterTablePrefix;
}

export function extractExplainTargetAndIndex(
  detail: string,
  sql?: string,
): {
  rawTable: string | undefined;
  indexName: string | undefined;
  usingClause: string | undefined;
  isVirtualTableScan: boolean;
} {
  const trimmed = detail.trim();
  const verbMatch = /^(?:SCAN|SEARCH)\s+/i.exec(trimmed);
  if (verbMatch === null) {
    return { rawTable: undefined, indexName: undefined, usingClause: undefined, isVirtualTableScan: false };
  }

  const body = stripExplainTablePrefix(
    trimmed.slice(verbMatch[0].length).trim(),
    sql,
  );
  const bodyWithoutJoin = body.replace(/\s+(?:LEFT-JOIN|RIGHT-JOIN|FULL-JOIN|EXISTS)$/i, "").trim();
  const asInBody = /^(.+?)\s+AS\s+(.+)$/i.exec(bodyWithoutJoin);
  const isWholeQuotedTarget =
    hasQuotedIdentifierInSql(bodyWithoutJoin, sql) ||
    (asInBody?.[1] !== undefined && hasQuotedIdentifierInSql(asInBody[1].trim(), sql)) ||
    (asInBody?.[2] !== undefined && hasQuotedIdentifierInSql(asInBody[2].trim(), sql));

  let rawTable: string | undefined;
  let usingClause: string | undefined;
  let isVirtualTableScan = false;

  if (isWholeQuotedTarget) {
    rawTable = bodyWithoutJoin;
  } else {
    const usingSplit =
      /^(.+?)\s+(USING\s+(?:(?:INTEGER\s+)?PRIMARY\s+KEY\b|AUTOMATIC\s+(?:PARTIAL\s+)?(?:COVERING\s+)?INDEX(?:\s+[^\s(]+(?:\s+(?!USING\b|LEFT-JOIN\b|RIGHT-JOIN\b|FULL-JOIN\b|EXISTS\b)[^\s(]+)*)?|(?:PARTIAL\s+)?(?:COVERING\s+)?INDEX\s+[^\s(]+(?:\s+(?!USING\b|LEFT-JOIN\b|RIGHT-JOIN\b|FULL-JOIN\b|EXISTS\b)[^\s(]+)*)(?:\s*\([^)]*\))?(?:\s+(?:LEFT-JOIN|RIGHT-JOIN|FULL-JOIN|EXISTS))?|VIRTUAL\s+TABLE\s+INDEX\b[\s\S]*)$/i.exec(
        body,
      );
    if (usingSplit !== null) {
      rawTable = usingSplit[1]?.trim();
      const suffix = usingSplit[2]?.trim() ?? "";
      if (/^VIRTUAL\s+TABLE\s+INDEX\b/i.test(suffix)) isVirtualTableScan = true;
      else usingClause = suffix;
    } else {
      rawTable = bodyWithoutJoin;
    }
  }

  if (rawTable !== undefined && rawTable !== "") {
    rawTable = rawTable.replace(/\s+(?:LEFT-JOIN|RIGHT-JOIN|FULL-JOIN|EXISTS)$/i, "").trim();
    const asSplit = /^(.+?)\s+AS\s+(.+)$/i.exec(rawTable);
    if (asSplit?.[1] !== undefined && asSplit[1].trim() !== "") rawTable = asSplit[1].trim();
    if (
      (rawTable.startsWith('"') && rawTable.endsWith('"')) ||
      (rawTable.startsWith("`") && rawTable.endsWith("`")) ||
      (rawTable.startsWith("[") && rawTable.endsWith("]"))
    ) {
      rawTable = unquoteIdentifier(rawTable);
    }
  }

  const indexMatch =
    usingClause !== undefined
      ? /^USING\s+(?:AUTOMATIC\s+)?(?:PARTIAL\s+)?(?:COVERING\s+)?INDEX\s+(.*?)(?:\s*\(|\s+(?:LEFT-JOIN|RIGHT-JOIN|FULL-JOIN|EXISTS)$|$)/i.exec(
          usingClause,
        )
      : null;
  const rawIndex = indexMatch?.[1]?.trim();
  const indexName = rawIndex !== undefined && rawIndex !== "" ? rawIndex : rawTable;
  return { rawTable, indexName, usingClause, isVirtualTableScan };
}
