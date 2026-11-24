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

export * from "./target-helpers.js";

export const SYNTHETIC_TABLES = new Set([
  "CONSTANT", "CONSTANT ROW", "SUBQUERY", "LIST", "MATERIALIZED",
]);

const CLAUSE_STOP_KEYWORDS = new Set([
  "SELECT", "FROM", "WHERE", "JOIN", "LEFT", "RIGHT", "FULL", "INNER",
  "OUTER", "CROSS", "NATURAL", "ON", "USING", "SET", "VALUES", "GROUP",
  "HAVING", "ORDER", "LIMIT", "UNION", "INTERSECT", "EXCEPT", "WINDOW",
  "AS", "INDEXED", "NOT", "AND", "OR", "UPDATE", "DELETE", "INSERT",
  "INTO", "WITH",
]);

export const IDENT_RE =
  /^(?:"((?:[^"]|"")+)"|`((?:[^`]|``)+)`|\[([^\]]+)\]|([A-Za-z0-9_$\u0080-\uFFFF]+))/;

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

/**
 * Strip SQL comments and mask single-quoted string literals (and optionally quoted identifiers).
 */
export function maskSqlLiterals(sql: string, maskIdentifiers: boolean): string {
  const withoutComments = stripSqlComments(sql);
  let out = "";
  let i = 0;
  let inQuote = false;
  let quoteClose = "";
  let maskCurrent = false;

  while (i < withoutComments.length) {
    const ch = withoutComments[i] ?? "";
    const nextCh = withoutComments[i + 1] ?? "";
    if (inQuote) {
      if (ch === quoteClose) {
        if (quoteClose !== "]" && nextCh === quoteClose) {
          out += maskCurrent ? "  " : `${ch}${nextCh}`;
          i += 2;
          continue;
        }
        inQuote = false;
        out += ch;
      } else {
        out += maskCurrent ? " " : ch;
      }
      i++;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`" || ch === "[") {
      inQuote = true;
      quoteClose = ch === "[" ? "]" : ch;
      maskCurrent = ch === "'" || maskIdentifiers;
    }
    out += ch;
    i++;
  }
  return out;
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

function skipSingleQuotedLiteral(sql: string, start: number): number {
  let i = start + 1;
  while (i < sql.length) {
    if (sql[i] !== "'") {
      i++;
      continue;
    }
    if (sql[i + 1] === "'") {
      i += 2;
      continue;
    }
    return i + 1;
  }
  return i;
}

function hasQuotedIdentifierInSql(candidate: string, sql: string | undefined): boolean {
  if (sql === undefined || sql === "" || candidate === "") return false;
  const targetLower = candidate.trim().toLowerCase();
  const withoutComments = stripSqlComments(sql);
  let i = 0;
  while (i < withoutComments.length) {
    const ch = withoutComments[i] ?? "";
    if (ch === "'") {
      i = skipSingleQuotedLiteral(withoutComments, i);
      continue;
    }
    if (ch === '"' || ch === "`" || ch === "[") {
      const m = IDENT_RE.exec(withoutComments.slice(i));
      if (m !== null) {
        const val =
          m[1] !== undefined
            ? m[1].replace(/""/g, '"')
            : m[2] !== undefined
              ? m[2].replace(/``/g, "`")
              : (m[3] ?? "");
        if (val.trim().toLowerCase() === targetLower) return true;
        i += m[0].length;
        continue;
      }
    }
    i++;
  }
  return false;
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

function skipWsAt(s: string, pos: number): number {
  let p = pos;
  while (p < s.length && /\s/.test(s[p] ?? "")) p++;
  return p;
}

export function readIdentAt(s: string, pos: number): { value: string; quoted: boolean; end: number } | null {
  const start = skipWsAt(s, pos);
  const m = IDENT_RE.exec(s.slice(start));
  if (m === null) return null;
  const value =
    m[1] !== undefined ? m[1].replace(/""/g, '"') : m[2] !== undefined ? m[2].replace(/``/g, "`") : (m[3] ?? m[4] ?? "");
  return { value, quoted: m[4] === undefined, end: start + m[0].length };
}

export function skipParensAt(s: string, pos: number): number {
  let p = skipWsAt(s, pos);
  if (s[p] !== "(") return p;
  let depth = 0;
  while (p < s.length) {
    const m = IDENT_RE.exec(s.slice(p));
    if (m !== null) {
      p += m[0].length;
      continue;
    }
    if (s[p] === "(") depth++;
    else if (s[p] === ")" && --depth === 0) return p + 1;
    p++;
  }
  return p;
}

const INDEXED_SUFFIX_RE =
  /^\s+(?:INDEXED\s+BY\s+(?:"[^"]+"|`[^`]+`|\[[^\]]+\]|[A-Za-z0-9_]+)|NOT\s+INDEXED)\b/i;

function skipParenthesizedSubquery(cleaned: string, pos: number): number {
  const cursor = skipParensAt(cleaned, pos);
  const maybeAs = readIdentAt(cleaned, cursor);
  if (maybeAs === null) return cursor;
  if (!maybeAs.quoted && maybeAs.value.toUpperCase() === "AS") {
    const subAlias = readIdentAt(cleaned, maybeAs.end);
    return subAlias !== null ? subAlias.end : maybeAs.end;
  }
  if (maybeAs.quoted || !CLAUSE_STOP_KEYWORDS.has(maybeAs.value.toUpperCase())) {
    return maybeAs.end;
  }
  return cursor;
}

function readOptionalTableAlias(
  cleaned: string,
  pos: number,
): { aliasToken: { value: string; quoted: boolean; end: number } | null; cursor: number } {
  const nextIdent = readIdentAt(cleaned, pos);
  if (nextIdent === null) return { aliasToken: null, cursor: pos };
  if (!nextIdent.quoted && nextIdent.value.toUpperCase() === "AS") {
    const aliasToken = readIdentAt(cleaned, nextIdent.end);
    return { aliasToken, cursor: aliasToken !== null ? aliasToken.end : pos };
  }
  if (nextIdent.quoted || !CLAUSE_STOP_KEYWORDS.has(nextIdent.value.toUpperCase())) {
    return { aliasToken: nextIdent, cursor: nextIdent.end };
  }
  return { aliasToken: null, cursor: pos };
}

/**
 * Resolve a table alias from `FROM`, `JOIN`, `UPDATE`, or `INTO` clauses (including comma-joins)
 * without matching column aliases in `SELECT` lists or tokens inside string literals.
 */
export function resolveTableAliasFromSql(
  tableOrAlias: string,
  sql: string,
  localSyntheticTables: Set<string>,
): string {
  const upper = tableOrAlias.toUpperCase();
  const isValuesOrSubqPattern =
    /^(?:[0-9]+-ROW\s+VALUES\s+CLAUSE|[0-9]+\s+CONSTANT\s+ROWS?|SUBQUERY\s+\d+|\(SUBQUERY-\d+\))$/i.test(
      upper,
    );
  if (
    tableOrAlias === "" ||
    tableOrAlias === "unknown" ||
    (localSyntheticTables.has(upper) &&
      !SYNTHETIC_TABLES.has(upper) &&
      !isValuesOrSubqPattern)
  ) {
    return tableOrAlias;
  }
  const cleaned = maskSqlLiterals(sql, false);
  const len = cleaned.length;
  const clauseRegex = /\b(FROM|JOIN|UPDATE|INTO)\b/gi;
  let clauseMatch: RegExpExecArray | null;

  while ((clauseMatch = clauseRegex.exec(cleaned)) !== null) {
    const kw = (clauseMatch[1] ?? "").toUpperCase();
    let cursor = clauseMatch.index + (clauseMatch[0]?.length ?? 0);
    if (kw === "UPDATE") {
      const orMatch = /^\s+OR\s+(?:ROLLBACK|ABORT|REPLACE|FAIL|IGNORE)\b/i.exec(cleaned.slice(cursor));
      if (orMatch !== null) cursor += orMatch[0].length;
    }

    while (cursor < len) {
      cursor = skipWsAt(cleaned, cursor);
      if (cursor >= len) break;
      if (cleaned[cursor] === "(") {
        cursor = skipWsAt(cleaned, skipParenthesizedSubquery(cleaned, cursor));
        if (kw === "FROM" && cleaned[cursor] === ",") { cursor++; continue; }
        break;
      }

      const firstIdent = readIdentAt(cleaned, cursor);
      if (firstIdent === null || (!firstIdent.quoted && CLAUSE_STOP_KEYWORDS.has(firstIdent.value.toUpperCase()))) break;
      let tableName = firstIdent.value;
      let schemaQualifiedName: string | undefined;
      cursor = firstIdent.end;
      const dotCheck = skipWsAt(cleaned, cursor);
      if (cleaned[dotCheck] === ".") {
        const secondIdent = readIdentAt(cleaned, dotCheck + 1);
        if (secondIdent !== null) {
          schemaQualifiedName = `${firstIdent.value}.${secondIdent.value}`;
          tableName = secondIdent.value;
          cursor = secondIdent.end;
        }
      }

      const indexedMatchBefore = INDEXED_SUFFIX_RE.exec(cleaned.slice(cursor));
      if (indexedMatchBefore !== null) cursor += indexedMatchBefore[0].length;
      const afterTableWs = skipWsAt(cleaned, cursor);
      if (cleaned[afterTableWs] === "(") cursor = skipParensAt(cleaned, afterTableWs);

      const { aliasToken, cursor: afterAliasCursor } = readOptionalTableAlias(cleaned, cursor);
      cursor = afterAliasCursor;
      const indexedMatchAfter = INDEXED_SUFFIX_RE.exec(cleaned.slice(cursor));
      if (indexedMatchAfter !== null) cursor += indexedMatchAfter[0].length;
      if (aliasToken !== null && aliasToken.value.toLowerCase() === tableOrAlias.toLowerCase()) return tableName;
      if (aliasToken === null && schemaQualifiedName?.toLowerCase() === tableOrAlias.toLowerCase()) return tableName;
      cursor = skipWsAt(cleaned, cursor);
      if (kw === "FROM" && cleaned[cursor] === ",") { cursor++; continue; }
      break;
    }
  }
  return tableOrAlias;
}
