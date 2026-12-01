/**
 * Introspection Diagnostics SQL Alias & Literal Helpers
 *
 * Linear-time sticky tokenization, literal masking, and bounded FIFO caches
 * so per-plan-row EXPLAIN lookups run in O(1) after a single O(N) SQL scan.
 */

import { stripSqlComments } from "../../../../sqlite-helpers.js";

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

const IDENT_STICKY_RE =
  /(?:"((?:[^"]|"")+)"|`((?:[^`]|``)+)`|\[([^\]]+)\]|([A-Za-z0-9_$\u0080-\uFFFF]+))/y;

const INDEXED_SUFFIX_STICKY_RE =
  /\s+(?:INDEXED\s+BY\s+(?:"[^"]+"|`[^`]+`|\[[^\]]+\]|[A-Za-z0-9_]+)|NOT\s+INDEXED)\b/iy;

const UPDATE_OR_STICKY_RE =
  /\s+OR\s+(?:ROLLBACK|ABORT|REPLACE|FAIL|IGNORE)\b/iy;

const MAX_CACHE_ENTRIES = 32;
const maskLiteralCache = new Map<string, string>();
const quotedIdentCache = new Map<string, Set<string>>();
const aliasIndexCache = new Map<string, Map<string, string>>();

function setBoundedCache<K, V>(cache: Map<K, V>, key: K, value: V): void {
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }
  cache.set(key, value);
}

/**
 * Strip SQL comments and mask single-quoted string literals (and optionally quoted identifiers).
 */
export function maskSqlLiterals(sql: string, maskIdentifiers: boolean): string {
  const cacheKey = `${maskIdentifiers ? "1" : "0"}:${sql}`;
  const cached = maskLiteralCache.get(cacheKey);
  if (cached !== undefined) return cached;

  const withoutComments = stripSqlComments(sql);
  const parts: string[] = [];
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
          parts.push(maskCurrent ? "  " : `${ch}${nextCh}`);
          i += 2;
          continue;
        }
        inQuote = false;
        parts.push(ch);
      } else {
        parts.push(maskCurrent ? " " : ch);
      }
      i++;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`" || ch === "[") {
      inQuote = true;
      quoteClose = ch === "[" ? "]" : ch;
      maskCurrent = ch === "'" || maskIdentifiers;
    }
    parts.push(ch);
    i++;
  }
  const out = parts.join("");
  setBoundedCache(maskLiteralCache, cacheKey, out);
  return out;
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

function getSqlQuotedIdentifierSet(sql: string): Set<string> {
  const cached = quotedIdentCache.get(sql);
  if (cached !== undefined) return cached;

  const idents = new Set<string>();
  const withoutComments = stripSqlComments(sql);
  let i = 0;
  while (i < withoutComments.length) {
    const ch = withoutComments[i] ?? "";
    if (ch === "'") {
      i = skipSingleQuotedLiteral(withoutComments, i);
      continue;
    }
    if (ch === '"' || ch === "`" || ch === "[") {
      IDENT_STICKY_RE.lastIndex = i;
      const m = IDENT_STICKY_RE.exec(withoutComments);
      if (m !== null) {
        const val =
          m[1] !== undefined
            ? m[1].replace(/""/g, '"')
            : m[2] !== undefined
              ? m[2].replace(/``/g, "`")
              : (m[3] ?? "");
        idents.add(val.trim().toLowerCase());
        i = IDENT_STICKY_RE.lastIndex;
        continue;
      }
    }
    i++;
  }
  setBoundedCache(quotedIdentCache, sql, idents);
  return idents;
}

export function hasQuotedIdentifierInSql(
  candidate: string,
  sql: string | undefined,
): boolean {
  if (sql === undefined || sql === "" || candidate === "") return false;
  return getSqlQuotedIdentifierSet(sql).has(candidate.trim().toLowerCase());
}

function skipWsAt(s: string, pos: number): number {
  let p = pos;
  while (p < s.length) {
    const cc = s.charCodeAt(p);
    if (cc === 32 || (cc >= 9 && cc <= 13)) p++;
    else if (cc > 127 && /\s/.test(s[p] ?? "")) p++;
    else break;
  }
  return p;
}

export function readIdentAt(
  s: string,
  pos: number,
): { value: string; quoted: boolean; end: number } | null {
  const start = skipWsAt(s, pos);
  if (start >= s.length) return null;
  IDENT_STICKY_RE.lastIndex = start;
  const m = IDENT_STICKY_RE.exec(s);
  if (m === null) return null;
  const value =
    m[1] !== undefined
      ? m[1].replace(/""/g, '"')
      : m[2] !== undefined
        ? m[2].replace(/``/g, "`")
        : (m[3] ?? m[4] ?? "");
  return { value, quoted: m[4] === undefined, end: IDENT_STICKY_RE.lastIndex };
}

export function skipParensAt(s: string, pos: number): number {
  let p = skipWsAt(s, pos);
  if (s[p] !== "(") return p;
  let depth = 0;
  while (p < s.length) {
    const ch = s[p];
    if (ch === '"' || ch === "`" || ch === "[" || ch === "'") {
      if (ch === "'") {
        p = skipSingleQuotedLiteral(s, p);
        continue;
      }
      IDENT_STICKY_RE.lastIndex = p;
      const m = IDENT_STICKY_RE.exec(s);
      if (m !== null) {
        p = IDENT_STICKY_RE.lastIndex;
        continue;
      }
    }
    if (ch === "(") depth++;
    else if (ch === ")" && --depth === 0) return p + 1;
    p++;
  }
  return p;
}

function buildParenCloseMap(s: string): Map<number, number> {
  const map = new Map<number, number>();
  const stack: number[] = [];
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === "'" || ch === '"' || ch === "`" || ch === "[") {
      if (ch === "'") {
        i = skipSingleQuotedLiteral(s, i);
        continue;
      }
      IDENT_STICKY_RE.lastIndex = i;
      const m = IDENT_STICKY_RE.exec(s);
      if (m !== null) {
        i = IDENT_STICKY_RE.lastIndex;
        continue;
      }
    }
    if (ch === "(") {
      stack.push(i);
    } else if (ch === ")" && stack.length > 0) {
      const openIdx = stack.pop();
      if (openIdx !== undefined) map.set(openIdx, i + 1);
    }
    i++;
  }
  return map;
}

function skipParenthesizedSubqueryMapped(
  cleaned: string,
  pos: number,
  parenCloseMap: Map<number, number>,
): number {
  const cursor = parenCloseMap.get(pos) ?? cleaned.length;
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

function execStickyAt(re: RegExp, str: string, pos: number): number | null {
  re.lastIndex = pos;
  return re.exec(str) !== null ? re.lastIndex : null;
}

function buildSqlTableAliasIndex(sql: string): Map<string, string> {
  const cached = aliasIndexCache.get(sql);
  if (cached !== undefined) return cached;

  const cleaned = maskSqlLiterals(sql, false);
  const parenCloseMap = buildParenCloseMap(cleaned);
  const resolvedAliases = new Map<string, string>();
  const len = cleaned.length;
  const clauseRegex = /\b(FROM|JOIN|UPDATE|INTO)\b/gi;
  let clauseMatch: RegExpExecArray | null;

  while ((clauseMatch = clauseRegex.exec(cleaned)) !== null) {
    const kw = (clauseMatch[1] ?? "").toUpperCase();
    let cursor = clauseMatch.index + (clauseMatch[0]?.length ?? 0);
    if (kw === "UPDATE") {
      cursor = execStickyAt(UPDATE_OR_STICKY_RE, cleaned, cursor) ?? cursor;
    }

    while (cursor < len) {
      cursor = skipWsAt(cleaned, cursor);
      if (cursor >= len) break;
      if (cleaned[cursor] === "(") {
        cursor = skipWsAt(cleaned, skipParenthesizedSubqueryMapped(cleaned, cursor, parenCloseMap));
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

      cursor = execStickyAt(INDEXED_SUFFIX_STICKY_RE, cleaned, cursor) ?? cursor;
      const afterTableWs = skipWsAt(cleaned, cursor);
      if (cleaned[afterTableWs] === "(") {
        cursor = parenCloseMap.get(afterTableWs) ?? cleaned.length;
      }

      const { aliasToken, cursor: afterAliasCursor } = readOptionalTableAlias(cleaned, cursor);
      cursor = execStickyAt(INDEXED_SUFFIX_STICKY_RE, cleaned, afterAliasCursor) ?? afterAliasCursor;
      const lookupKey = aliasToken !== null
        ? aliasToken.value.toLowerCase()
        : schemaQualifiedName?.toLowerCase();
      if (lookupKey !== undefined && !resolvedAliases.has(lookupKey)) {
        resolvedAliases.set(lookupKey, tableName);
      }
      cursor = skipWsAt(cleaned, cursor);
      if (kw === "FROM" && cleaned[cursor] === ",") { cursor++; continue; }
      break;
    }
  }

  setBoundedCache(aliasIndexCache, sql, resolvedAliases);
  return resolvedAliases;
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
  return buildSqlTableAliasIndex(sql).get(tableOrAlias.toLowerCase()) ?? tableOrAlias;
}
