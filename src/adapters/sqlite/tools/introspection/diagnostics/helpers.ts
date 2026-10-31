/**
 * Introspection Diagnostics Helpers
 *
 * Shared utilities for `sqlite_index_audit` and `sqlite_query_plan`:
 * - SQL comment / EXPLAIN prefix stripping and query explainability validation
 * - Index DDL classification (unique vs partial indexes)
 * - EXPLAIN QUERY PLAN detail parsing and table alias resolution
 * - Target table resolution and virtual/shadow table filtering
 */

import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import { stripSqlComments } from "../../../../sqlite-helpers.js";
import { extractMainStatementAfterWith } from "../../../../query-validation.js";
import { isSpatialiteSystemTable } from "../../schema/tables.js";
import { extractVirtualTableModule } from "../../virtual/helpers.js";
import {
  quoteSingleIdentifier,
  parseTableReference,
  unquoteIdentifier,
} from "../../../../../utils/index.js";
import { rowString, rowStringOrNull } from "../../../../../utils/row-accessors.js";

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

const IDENT_RE =
  /^(?:"((?:[^"]|"")+)"|`((?:[^`]|``)+)`|\[([^\]]+)\]|([A-Za-z0-9_$\u0080-\uFFFF]+))/;

function stripLeadingComments(sql: string): string {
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

export function isUniqueIndexSql(sqlDef: string | null): boolean {
  if (sqlDef === null || sqlDef === "") return true;
  return /^CREATE\s+UNIQUE\s+INDEX\b/i.test(stripSqlComments(sqlDef).trim());
}

export function isPartialIndexSql(sqlDef: string | null): boolean {
  if (sqlDef === null || sqlDef === "") return false;
  return /\)\s*WHERE\s+\S/i.test(maskSqlLiterals(sqlDef, true));
}

export function extractIndexColumnCollations(sqlDef: string | null, columnCount: number): string[] {
  const result = new Array<string>(columnCount).fill("binary");
  if (sqlDef === null || sqlDef === "" || columnCount === 0) return result;
  const masked = maskSqlLiterals(sqlDef, false);
  const maskedFull = maskSqlLiterals(sqlDef, true);
  const openIdx = maskedFull.indexOf("(");
  if (openIdx === -1) return result;
  const closeIdx = skipParensAt(masked, openIdx);
  const inner = masked.slice(openIdx + 1, Math.max(openIdx + 1, closeIdx - 1));
  const innerFull = maskedFull.slice(openIdx + 1, Math.max(openIdx + 1, closeIdx - 1));
  const parts: { raw: string; masked: string }[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < inner.length; i++) {
    const m = IDENT_RE.exec(inner.slice(i));
    if (m !== null && m[4] === undefined) {
      i += m[0].length - 1;
      continue;
    }
    if (inner[i] === "(") depth++;
    else if (inner[i] === ")" && depth > 0) depth--;
    else if (inner[i] === "," && depth === 0) {
      parts.push({ raw: inner.slice(start, i), masked: innerFull.slice(start, i) });
      start = i + 1;
    }
  }
  parts.push({ raw: inner.slice(start), masked: innerFull.slice(start) });
  for (let k = 0; k < Math.min(columnCount, parts.length); k++) {
    const part = parts[k];
    if (part === undefined) continue;
    const collKeywordMatch = /\bCOLLATE\s+/i.exec(part.masked);
    if (collKeywordMatch !== null) {
      const afterCollate = part.raw.slice(collKeywordMatch.index + collKeywordMatch[0].length);
      const collIdent = readIdentAt(afterCollate, 0);
      if (collIdent !== null && collIdent.value.trim() !== "") {
        result[k] = collIdent.value.trim().toLowerCase();
      }
    }
  }
  return result;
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
  if (dynamicSyntheticTables.has(targetUpper) || !SYNTHETIC_TABLES.has(targetUpper)) {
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
    const valuesMatch = /([0-9]+-ROW\s+VALUES\s+CLAUSE|[0-9]+\s+CONSTANT\s+ROWS?)/i.exec(detail);
    if (valuesMatch?.[1] !== undefined && valuesMatch[1] !== "") {
      localSyntheticTables.add(valuesMatch[1].toUpperCase());
    }
    const subqMatch = /(?:\bSUBQUERY\s+\d+\b|\(SUBQUERY-\d+\))/i.exec(detail);
    if (subqMatch?.[0] !== undefined && subqMatch[0] !== "") {
      localSyntheticTables.add(subqMatch[0].toUpperCase());
    }
  }
  return localSyntheticTables;
}

function hasQuotedIdentifierInSql(
  candidate: string,
  sql: string | undefined,
): boolean {
  if (sql === undefined || sql === "" || candidate === "") return false;
  const targetLower = candidate.trim().toLowerCase();
  const withoutComments = stripSqlComments(sql);
  let i = 0;
  while (i < withoutComments.length) {
    const ch = withoutComments[i] ?? "";
    if (ch === "'") {
      i++;
      while (i < withoutComments.length) {
        if (withoutComments[i] === "'") {
          if (withoutComments[i + 1] === "'") {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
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
        if (val.trim().toLowerCase() === targetLower) {
          return true;
        }
        i += m[0].length;
        continue;
      }
    }
    i++;
  }
  return false;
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
    return {
      rawTable: undefined,
      indexName: undefined,
      usingClause: undefined,
      isVirtualTableScan: false,
    };
  }

  let body = trimmed.slice(verbMatch[0].length).trim();
  const tablePrefixMatch = /^(?:ON\s+TABLE|TABLE)\s+/i.exec(body);
  if (tablePrefixMatch !== null) {
    const bodyWithoutJoinCheck = body
      .replace(/\s+(?:LEFT-JOIN|RIGHT-JOIN|FULL-JOIN|EXISTS)$/i, "")
      .trim();
    const asInCheck = /^(.+?)\s+AS\s+(.+)$/i.exec(bodyWithoutJoinCheck);
    const keepTableWord =
      hasQuotedIdentifierInSql(bodyWithoutJoinCheck, sql) ||
      (asInCheck?.[1] !== undefined &&
        hasQuotedIdentifierInSql(asInCheck[1].trim(), sql)) ||
      !/^(?:ON\s+TABLE|TABLE)\s+/.test(body);
    if (!keepTableWord) {
      body = body.slice(tablePrefixMatch[0].length).trim();
    }
  }

  const bodyWithoutJoin = body
    .replace(/\s+(?:LEFT-JOIN|RIGHT-JOIN|FULL-JOIN|EXISTS)$/i, "")
    .trim();

  const asInBody = /^(.+?)\s+AS\s+(.+)$/i.exec(bodyWithoutJoin);
  const isWholeQuotedTarget =
    hasQuotedIdentifierInSql(bodyWithoutJoin, sql) ||
    (asInBody?.[1] !== undefined &&
      hasQuotedIdentifierInSql(asInBody[1].trim(), sql)) ||
    (asInBody?.[2] !== undefined &&
      hasQuotedIdentifierInSql(asInBody[2].trim(), sql));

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
      if (/^VIRTUAL\s+TABLE\s+INDEX\b/i.test(suffix)) {
        isVirtualTableScan = true;
      } else {
        usingClause = suffix;
      }
    } else {
      rawTable = bodyWithoutJoin;
    }
  }

  if (rawTable !== undefined && rawTable !== "") {
    rawTable = rawTable
      .replace(/\s+(?:LEFT-JOIN|RIGHT-JOIN|FULL-JOIN|EXISTS)$/i, "")
      .trim();
    const asSplit = /^(.+?)\s+AS\s+(.+)$/i.exec(rawTable);
    if (asSplit?.[1] !== undefined && asSplit[1].trim() !== "") {
      rawTable = asSplit[1].trim();
    }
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
  const indexName =
    rawIndex !== undefined && rawIndex !== "" ? rawIndex : rawTable;
  return { rawTable, indexName, usingClause, isVirtualTableScan };
}

function skipWsAt(s: string, pos: number): number {
  let p = pos;
  while (p < s.length && /\s/.test(s[p] ?? "")) p++;
  return p;
}

function readIdentAt(s: string, pos: number): { value: string; quoted: boolean; end: number } | null {
  const start = skipWsAt(s, pos);
  const m = IDENT_RE.exec(s.slice(start));
  if (m === null) return null;
  const value =
    m[1] !== undefined ? m[1].replace(/""/g, '"') : m[2] !== undefined ? m[2].replace(/``/g, "`") : (m[3] ?? m[4] ?? "");
  return { value, quoted: m[4] === undefined, end: start + m[0].length };
}

function skipParensAt(s: string, pos: number): number {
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
  if (
    tableOrAlias === "" ||
    tableOrAlias === "unknown" ||
    (localSyntheticTables.has(upper) && !SYNTHETIC_TABLES.has(upper))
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
        cursor = skipParensAt(cleaned, cursor);
        const maybeAs = readIdentAt(cleaned, cursor);
        if (maybeAs !== null) {
          if (!maybeAs.quoted && maybeAs.value.toUpperCase() === "AS") {
            const subAlias = readIdentAt(cleaned, maybeAs.end);
            cursor = subAlias !== null ? subAlias.end : maybeAs.end;
          } else if (maybeAs.quoted || !CLAUSE_STOP_KEYWORDS.has(maybeAs.value.toUpperCase())) {
            cursor = maybeAs.end;
          }
        }
        cursor = skipWsAt(cleaned, cursor);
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

      const indexedSuffixRe = /^\s+(?:INDEXED\s+BY\s+(?:"[^"]+"|`[^`]+`|\[[^\]]+\]|[A-Za-z0-9_]+)|NOT\s+INDEXED)\b/i;
      const indexedMatchBefore = indexedSuffixRe.exec(cleaned.slice(cursor));
      if (indexedMatchBefore !== null) cursor += indexedMatchBefore[0].length;
      const afterTableWs = skipWsAt(cleaned, cursor);
      if (cleaned[afterTableWs] === "(") cursor = skipParensAt(cleaned, afterTableWs);

      let aliasToken: { value: string; quoted: boolean; end: number } | null = null;
      const nextIdent = readIdentAt(cleaned, cursor);
      if (nextIdent !== null) {
        if (!nextIdent.quoted && nextIdent.value.toUpperCase() === "AS") {
          aliasToken = readIdentAt(cleaned, nextIdent.end);
          if (aliasToken !== null) cursor = aliasToken.end;
        } else if (nextIdent.quoted || !CLAUSE_STOP_KEYWORDS.has(nextIdent.value.toUpperCase())) {
          aliasToken = nextIdent;
          cursor = nextIdent.end;
        }
      }
      const indexedMatchAfter = indexedSuffixRe.exec(cleaned.slice(cursor));
      if (indexedMatchAfter !== null) cursor += indexedMatchAfter[0].length;
      if (aliasToken !== null && aliasToken.value.toLowerCase() === tableOrAlias.toLowerCase()) return tableName;
      if (
        aliasToken === null &&
        schemaQualifiedName?.toLowerCase() === tableOrAlias.toLowerCase()
      ) {
        return tableName;
      }
      cursor = skipWsAt(cleaned, cursor);
      if (kw === "FROM" && cleaned[cursor] === ",") { cursor++; continue; }
      break;
    }
  }
  return tableOrAlias;
}

/**
 * Identify virtual tables and FTS/R-Tree shadow tables in a schema.
 */
export async function collectVirtualAndShadowTables(
  adapter: SqliteAdapter,
  schemaPrefix = "",
): Promise<{ virtualTables: Set<string>; shadowTables: Set<string> }> {
  const virtualTables = new Set<string>();
  const shadowTables = new Set<string>();
  try {
    const sqlResult = await adapter.executeReadQuery(
      `SELECT name, sql FROM ${schemaPrefix}sqlite_master WHERE type = 'table'`,
    );
    for (const row of sqlResult.rows ?? []) {
      const sql = rowStringOrNull(row, "sql");
      if (sql !== null && /^CREATE\s+VIRTUAL\s+TABLE\b/i.test(stripLeadingComments(sql))) {
        const v = rowString(row, "name");
        virtualTables.add(v);
        const moduleName = extractVirtualTableModule(sql).toLowerCase();
        if (moduleName.startsWith("fts")) {
          for (const s of ["_data", "_idx", "_content", "_docsize", "_config", "_segments", "_segdir", "_stat"]) {
            shadowTables.add(`${v}${s}`);
          }
        } else if (moduleName === "rtree" || moduleName === "rtree_i32") {
          for (const s of ["_node", "_parent", "_rowid"]) shadowTables.add(`${v}${s}`);
        }
      }
    }
  } catch {
    // Ignore errors
  }
  return { virtualTables, shadowTables };
}

export type IndexAuditTargetResolution =
  | { ok: true; targetTable: string; schemaParam: string; schemaPrefix: string }
  | { ok: false; response: Record<string, unknown> };

function makeValidationError(error: string, suggestion?: string): IndexAuditTargetResolution {
  return {
    ok: false,
    response: {
      success: false, error, code: "VALIDATION_ERROR", category: "validation",
      ...(suggestion !== undefined ? { suggestion } : {}), recoverable: false,
    },
  };
}

function finalizeTargetRow(
  row: Record<string, unknown>, rawInput: string, schemaParam: string, schemaPrefix: string,
): IndexAuditTargetResolution {
  const entityType = rowString(row, "type");
  const canonicalName = rowString(row, "name");
  const sql = rowStringOrNull(row, "sql");
  if (entityType === "view") {
    return makeValidationError(
      `Cannot audit indexes on '${rawInput}': '${canonicalName}' is a view, not a table. Views cannot have indexes.`,
      "Views do not have indexes. Provide a table name instead.",
    );
  }
  if (sql !== null && /^CREATE\s+VIRTUAL\s+TABLE\b/i.test(stripLeadingComments(sql))) {
    return makeValidationError(
      `Cannot audit indexes on '${rawInput}': '${canonicalName}' is a virtual table. Standard B-tree index auditing does not apply to virtual tables.`,
      "Virtual tables manage their own internal storage. Provide a standard B-tree table name instead.",
    );
  }
  return { ok: true, targetTable: canonicalName, schemaParam, schemaPrefix };
}

export async function resolveIndexAuditTargetTable(
  adapter: SqliteAdapter, rawTable: string, explicitSchema?: string,
): Promise<IndexAuditTargetResolution> {
  const trimmed = rawTable.trim();
  if (trimmed === "") return makeValidationError("table: Invalid input: cannot be empty string");
  const truncated = trimmed.length > 50 ? `${trimmed.substring(0, 50)}...` : trimmed;
  const rawUnquoted = unquoteIdentifier(trimmed);
  let parsed: { table: string; schema?: string };
  try {
    parsed = parseTableReference(trimmed);
  } catch {
    return makeValidationError(`Invalid table name '${truncated}'`);
  }

  let innerParsed: { table: string; schema?: string } | undefined;
  if (parsed.schema === undefined && rawUnquoted.includes(".") && !rawUnquoted.startsWith(".")) {
    try { innerParsed = parseTableReference(rawUnquoted); } catch { /* Ignore */ }
  }
  const effectiveSchema = parsed.schema ?? innerParsed?.schema;
  const effectiveTable = parsed.schema !== undefined ? parsed.table : (innerParsed?.table ?? parsed.table);

  const hasEmptySchemaPrefix = parsed.schema?.trim() === "" && !trimmed.startsWith(".");
  if (
    trimmed.includes("\x00") || rawUnquoted.trim() === "" || rawUnquoted.length > 255 ||
    /^\.+$/.test(rawUnquoted.trim()) || parsed.table.trim() === "" ||
    /^\.+$/.test(parsed.table.trim()) || hasEmptySchemaPrefix
  ) {
    return makeValidationError(`Invalid table name '${truncated}'`);
  }

  const catalogTables = new Set(["sqlite_master", "sqlite_schema", "sqlite_temp_master", "sqlite_temp_schema"]);
  if (
    catalogTables.has(rawUnquoted.toLowerCase()) ||
    (effectiveSchema !== undefined && ["main", "temp"].includes(effectiveSchema.toLowerCase()) && catalogTables.has(effectiveTable.toLowerCase()))
  ) {
    return makeValidationError(`Cannot audit indexes on internal SQLite catalog table '${rawUnquoted}'.`);
  }

  if (explicitSchema !== undefined) {
    const explicitPrefix = explicitSchema.toLowerCase() === "main" ? "main." : `${quoteSingleIdentifier(explicitSchema)}.`;
    const literalCheck = await adapter.executeReadQuery(
      `SELECT type, name, sql FROM ${explicitPrefix}sqlite_master WHERE type IN ('table', 'view') AND name = ? COLLATE NOCASE`,
      [rawUnquoted],
    );
    if ((literalCheck.rows?.length ?? 0) > 0 && literalCheck.rows?.[0]) {
      return finalizeTargetRow(literalCheck.rows[0], trimmed, explicitSchema, explicitPrefix);
    }

    if (effectiveSchema !== undefined && !trimmed.startsWith(".") && effectiveTable.trim() !== "") {
      if (effectiveSchema.toLowerCase() === explicitSchema.toLowerCase()) {
        const qualCheck = await adapter.executeReadQuery(
          `SELECT type, name, sql FROM ${explicitPrefix}sqlite_master WHERE type IN ('table', 'view') AND name = ? COLLATE NOCASE`,
          [effectiveTable],
        );
        if ((qualCheck.rows?.length ?? 0) > 0 && qualCheck.rows?.[0]) {
          return finalizeTargetRow(qualCheck.rows[0], trimmed, explicitSchema, explicitPrefix);
        }
      } else {
        const attachedSchemas = new Map<string, string>([["main", "main"], ["temp", "temp"]]);
        try {
          const dbList = await adapter.executeReadQuery(`PRAGMA database_list`);
          for (const dbRow of dbList.rows ?? []) {
            const dbName = rowString(dbRow, "name");
            if (dbName !== "") attachedSchemas.set(dbName.toLowerCase(), dbName);
          }
        } catch { /* Ignore */ }
        if (attachedSchemas.has(effectiveSchema.toLowerCase())) {
          return makeValidationError(
            `Schema mismatch: table schema '${effectiveSchema}' does not match schema '${explicitSchema}'`,
          );
        }
      }
    }

    const tableNameStr = trimmed.length > 100 ? `${trimmed.substring(0, 97)}...` : trimmed;
    return {
      ok: false,
      response: {
        success: false, error: `Table '${tableNameStr}' does not exist`, code: "TABLE_NOT_FOUND",
        category: "resource", suggestion: "Table not found. Run sqlite_list_tables to see available tables.", recoverable: false,
      },
    };
  }

  const mainLiteralCheck = await adapter.executeReadQuery(
    `SELECT type, name, sql FROM main.sqlite_master WHERE type IN ('table', 'view') AND name = ? COLLATE NOCASE`,
    [rawUnquoted],
  );
  if ((mainLiteralCheck.rows?.length ?? 0) > 0 && mainLiteralCheck.rows?.[0]) {
    return finalizeTargetRow(mainLiteralCheck.rows[0], trimmed, "main", "main.");
  }

  if (parsed.schema === undefined || trimmed.startsWith(".")) {
    try {
      const tempCheck = await adapter.executeReadQuery(
        `SELECT type, name, sql FROM "temp".sqlite_master WHERE type IN ('table', 'view') AND name = ? COLLATE NOCASE`,
        [rawUnquoted],
      );
      if ((tempCheck.rows?.length ?? 0) > 0 && tempCheck.rows?.[0]) {
        return finalizeTargetRow(tempCheck.rows[0], trimmed, "temp", '"temp".');
      }
    } catch { /* Ignore */ }
  }

  if (effectiveSchema !== undefined && !trimmed.startsWith(".") && effectiveTable.trim() !== "") {
    const attachedSchemas = new Map<string, string>([["main", "main"], ["temp", "temp"]]);
    try {
      const dbList = await adapter.executeReadQuery(`PRAGMA database_list`);
      for (const dbRow of dbList.rows ?? []) {
        const dbName = rowString(dbRow, "name");
        if (dbName !== "") attachedSchemas.set(dbName.toLowerCase(), dbName);
      }
    } catch { /* Ignore */ }

    const canonicalSchema = attachedSchemas.get(effectiveSchema.toLowerCase());
    if (canonicalSchema !== undefined) {
      const prefix = canonicalSchema.toLowerCase() === "main" ? "main." : `${quoteSingleIdentifier(canonicalSchema)}.`;
      const schemaCheck = await adapter.executeReadQuery(
        `SELECT type, name, sql FROM ${prefix}sqlite_master WHERE type IN ('table', 'view') AND name = ? COLLATE NOCASE`,
        [effectiveTable],
      );
      if ((schemaCheck.rows?.length ?? 0) > 0 && schemaCheck.rows?.[0]) {
        return finalizeTargetRow(schemaCheck.rows[0], trimmed, canonicalSchema, prefix);
      }
    }
  }

  const tableNameStr = trimmed.length > 100 ? `${trimmed.substring(0, 97)}...` : trimmed;
  return {
    ok: false,
    response: {
      success: false, error: `Table '${tableNameStr}' does not exist`, code: "TABLE_NOT_FOUND",
      category: "resource", suggestion: "Table not found. Run sqlite_list_tables to see available tables.", recoverable: false,
    },
  };
}

export function isExcludedSystemOrShadowTable(
  tableName: string, excludeSystem: boolean, virtualTables: Set<string>, shadowTables: Set<string>,
): boolean {
  const lower = tableName.toLowerCase();
  if (lower.startsWith("sqlite_") || lower.startsWith("_mcp_")) return true;
  if (virtualTables.has(tableName) || shadowTables.has(tableName)) return true;
  return excludeSystem && isSpatialiteSystemTable(tableName);
}
