/**
 * SQL Query Validation Lexing & Constants
 */

import { ValidationError } from "../utils/errors/index.js";
import { stripSqlComments } from "./sqlite-helpers.js";

/**
 * Functions that are generally dangerous in untrusted queries
 * (e.g., loading extensions, writing files, or data exfiltration oracles).
 */
export const UNSAFE_FUNCTIONS = new Set([
  "LOAD_EXTENSION",
  "WRITEFILE",
  "READFILE",
  "BLOBFROMFILE",
  "BLOBTOFILE",
  "IMPORTSHP",
  "EXPORTSHP",
  "EXPORTGEOJSON",
  "EXPORTGEOJSON2",
  "EXPORTKML",
  "EXPORTGML",
  "EXPORTDXF",
  "IMPORTDXF",
  "IMPORTDBF",
  "EXPORTDBF",
  "IMPORTWFS",
  "IMPORTZIPSHP",
  "IMPORTXLS",
]);

/**
 * SpatiaLite SQL functions that mutate schema or table data despite being invoked via SELECT.
 */
export const MUTATING_SPATIALITE_FUNCTIONS = [
  "DropTable",
  "DropGeoTable",
  "CloneTable",
  "AddGeometryColumn",
  "DiscardGeometryColumn",
  "RecoverGeometryColumn",
  "CreateSpatialIndex",
  "DisableSpatialIndex",
  "RebuildGeometryTriggers",
  "UpgradeGeometryTriggers",
  "InitSpatialMetaData",
  "InitSpatialMetaDataFull",
  "InsertEpsgSrid",
  "UpdateLayerStatistics",
  "InvalidateLayerStatistics",
] as const;

export const MUTATING_SPATIALITE_FN_PATTERN = new RegExp(
  `\\b(${MUTATING_SPATIALITE_FUNCTIONS.join("|")})\\s*\\(`,
  "i",
);

/**
 * Security-sensitive PRAGMAs that must be blocked globally.
 */
export const BLOCKED_PRAGMAS = new Set([
  "writable_schema",
  "trusted_schema",
  "defensive",
  "cell_size_check",
  "temp_store_directory",
  "journal_mode",
  "synchronous",
  "page_size",
  "temp_store",
  "wal_autocheckpoint",
  "locking_mode",
  "mmap_size",
  "busy_timeout",
  "cache_size",
]);

// Pre-compiled regular expressions for validation performance
export const PRAGMA_MATCH_PATTERN =
  /\bPRAGMA(?:\s+|(?=["'`[]))(?:(?:"(?:[^"]|"")*"|'(?:[^']|'')*'|`(?:[^`]|``)*`|\[[^\]]*\]|[a-zA-Z_0-9_]+)?\s*\.\s*)?["'`[]?([a-zA-Z_0-9_]+)["'`\]]?\s*(?:=|\()|'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]/gi;
// Note: We intentionally allow SELECT and EXPLAIN inside the first statement, but block them
// if they appear after a semicolon (stacked query)
export const MULTIPLE_STMT_PATTERN =
  /;\s*(?:INSERT|UPDATE|DELETE|DROP|CREATE|ALTER|REPLACE|UPSERT|PRAGMA|TRUNCATE|WITH|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|ATTACH|DETACH|VACUUM|ANALYZE|REINDEX|SELECT|EXPLAIN|VALUES|LIMIT)\b/i;

export function isSingleCreateTriggerStatement(rootStmt: string): boolean {
  if (!/^\s*CREATE\s+(?:TEMP(?:ORARY)?\s+)?TRIGGER\b/i.test(rootStmt)) {
    return false;
  }
  if (
    /;\s*(?:DROP|CREATE|ALTER|PRAGMA|TRUNCATE|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|ATTACH|DETACH|VACUUM|ANALYZE|REINDEX|EXPLAIN)\b/i.test(
      rootStmt,
    )
  ) {
    return false;
  }
  let sqlWithoutCase = rootStmt.toUpperCase();
  let previous = "";
  while (sqlWithoutCase !== previous) {
    previous = sqlWithoutCase;
    sqlWithoutCase = sqlWithoutCase.replace(
      /\bCASE\b(?:(?!\bCASE\b|(?<!(?:\b(?:CASE|WHEN|THEN|ELSE|AND|OR|NOT|IS|IN|LIKE|GLOB|BETWEEN)|[.(,=<>!+\-*/|%&~])\s*)\bEND\b)[^;])*?(?<!(?:\b(?:CASE|WHEN|THEN|ELSE|AND|OR|NOT|IS|IN|LIKE|GLOB|BETWEEN)|[.(,=<>!+\-*/|%&~])\s*)\bEND\b/g,
      " __MCP_CASE__ ",
    );
  }
  const strippedTrigger = sqlWithoutCase.replace(
    /^\s*CREATE\s+(?:TEMP(?:ORARY)?\s+)?TRIGGER\b[\s\S]+?\bBEGIN\b[\s\S]+?(?:;|\bBEGIN)\s*END\b/,
    "",
  );
  return strippedTrigger !== sqlWithoutCase && /^[;\s]*$/.test(strippedTrigger);
}

export const SAFE_READ_PATTERN = /^\s*(?:SELECT|EXPLAIN|PRAGMA|VALUES)\b/i;
export const WRITE_MATCH_PATTERN =
  /^\s*(INSERT|UPDATE|DELETE|REPLACE|DROP|CREATE|ALTER|VACUUM|ANALYZE|TRUNCATE)\b/i;
export const DDL_PATTERN =
  /^\s*(?:BEGIN\s+)?(CREATE|DROP|ALTER|VACUUM|ANALYZE)\b/i;
export const UNSAFE_PATTERN = new RegExp(
  `\\b(${Array.from(UNSAFE_FUNCTIONS).join("|")})\\b`,
  "i",
);

function skipSqlWhitespace(sql: string, idx: number): number {
  let i = idx;
  while (i < sql.length && /\s/.test(sql[i] ?? "")) i++;
  return i;
}

function skipQuotedOrIdentifierAt(sql: string, startIdx: number): number | null {
  let i = skipSqlWhitespace(sql, startIdx);
  if (i >= sql.length) return null;
  const ch = sql[i];
  if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
    const closeCh = ch === "[" ? "]" : ch;
    i++;
    while (i < sql.length) {
      if (sql[i] === closeCh) {
        if (closeCh !== "]" && sql[i + 1] === closeCh) {
          i += 2;
          continue;
        }
        return i + 1;
      }
      i++;
    }
    return null;
  }
  const identStart = i;
  while (
    i < sql.length &&
    /[A-Za-z0-9_$\u0080-\uFFFF]/.test(sql[i] ?? "")
  ) {
    i++;
  }
  return i > identStart ? i : null;
}

function skipBalancedParensAt(sql: string, startIdx: number): number | null {
  if (sql[startIdx] !== "(") return null;
  let i = startIdx;
  let depth = 0;
  let inStr = false;
  let strClose = "";
  while (i < sql.length) {
    const c = sql[i];
    if (inStr) {
      if (c === strClose) {
        if (strClose !== "]" && sql[i + 1] === strClose) {
          i++;
        } else {
          inStr = false;
        }
      }
      i++;
      continue;
    }
    if (c === "'" || c === '"' || c === "`" || c === "[") {
      inStr = true;
      strClose = c === "[" ? "]" : c;
    } else if (c === "(") {
      depth++;
    } else if (c === ")") {
      depth--;
      if (depth === 0) return i + 1;
    }
    i++;
  }
  return null;
}

function advanceCteClause(
  trimmed: string,
  upper: string,
  startIdx: number,
): number | null {
  let i: number | null = skipQuotedOrIdentifierAt(trimmed, startIdx);
  if (i === null) return null;

  i = skipSqlWhitespace(trimmed, i);

  // Optional column list: (col1, col2, ...)
  if (trimmed[i] === "(") {
    i = skipBalancedParensAt(trimmed, i);
    if (i === null) return null;
    i = skipSqlWhitespace(trimmed, i);
  }

  if (!/^AS\b/.test(upper.slice(i))) return null;
  i = skipSqlWhitespace(trimmed, i + 2);

  // Optional [NOT] MATERIALIZED (SQLite 3.35+)
  if (/^NOT\b/.test(upper.slice(i))) {
    i = skipSqlWhitespace(trimmed, i + 3);
  }
  if (/^MATERIALIZED\b/.test(upper.slice(i))) {
    i = skipSqlWhitespace(trimmed, i + 12);
  }

  return skipBalancedParensAt(trimmed, i);
}

/**
 * Extract the main SQL statement that follows a leading `WITH [RECURSIVE]` CTE clause.
 * Expects comments to already be stripped from `sql`.
 * Returns `null` if `sql` does not start with `WITH` or if the CTE header is malformed.
 */
export function extractMainStatementAfterWith(sql: string): string | null {
  const trimmed = sql.trim();
  const upper = trimmed.toUpperCase();
  if (!/^WITH\b/.test(upper)) {
    return null;
  }

  let i = skipSqlWhitespace(trimmed, 4); // skip "WITH"
  if (/^RECURSIVE\b/.test(upper.slice(i))) {
    i += 9;
  }

  while (i < trimmed.length) {
    const nextIdx = advanceCteClause(trimmed, upper, i);
    if (nextIdx === null) return null;

    i = skipSqlWhitespace(trimmed, nextIdx);
    if (trimmed[i] === ",") {
      i++;
      continue;
    }

    const mainStmt = trimmed.slice(i).trim();
    return mainStmt.length > 0 ? mainStmt : null;
  }

  return null;
}

/**
 * Verify that parentheses and quoted literals are balanced in a comment-stripped SQL query
 * so subquery wrapping (`SELECT * FROM (...) LIMIT n`) cannot be broken out of.
 */
export function hasBalancedParentheses(sql: string): boolean {
  let depth = 0;
  let inQuote = false;
  let quoteClose = "";

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (inQuote) {
      if (ch === quoteClose) {
        if (quoteClose !== "]" && sql[i + 1] === quoteClose) {
          i++;
        } else {
          inQuote = false;
        }
      }
      continue;
    }

    if (ch === "'" || ch === '"' || ch === "`" || ch === "[") {
      inQuote = true;
      quoteClose = ch === "[" ? "]" : ch;
      continue;
    }

    if (ch === "(") {
      depth++;
    } else if (ch === ")") {
      depth--;
      if (depth < 0) {
        return false;
      }
    }
  }

  return depth === 0 && !inQuote;
}

/**
 * Reject SpatiaLite functions that mutate schema or table data when called via SELECT
 * in user-facing read-only query tools (sqlite_spatialite_query, sqlite_read_query).
 */
export function validateReadOnlySpatialFunctions(sql: string): void {
  if (!sql || sql.trim() === "") {
    return;
  }

  let stripped = "";
  let inSingleQuote = false;
  let inBlockComment = false;
  let inLineComment = false;

  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    const next = sql[i + 1] ?? "";

    if (inBlockComment) {
      if (c === "*" && next === "/") {
        inBlockComment = false;
        stripped += " ";
        i++;
      }
      continue;
    }
    if (inLineComment) {
      if (c === "\n") {
        inLineComment = false;
        stripped += "\n";
      }
      continue;
    }
    if (inSingleQuote) {
      if (c === "'") {
        if (next === "'") {
          i++;
        } else {
          inSingleQuote = false;
        }
      }
      continue;
    }
    if (c === "'") {
      inSingleQuote = true;
      continue;
    }
    if (c === "-" && next === "-") {
      inLineComment = true;
      i++;
      continue;
    }
    if (c === "/" && next === "*") {
      inBlockComment = true;
      i++;
      continue;
    }
    if (c !== '"' && c !== "`" && c !== "[" && c !== "]") {
      stripped += c;
    }
  }

  const fnMatch = MUTATING_SPATIALITE_FN_PATTERN.exec(stripped);
  if (fnMatch?.[1] !== undefined) {
    throw new ValidationError(
      `Read-only mode: mutating SpatiaLite function '${fnMatch[1]}' is not allowed in read-only queries`,
      "DB_READ_ONLY_VIOLATION",
    );
  }
}

const READ_ONLY_PRAGMA_CALL_PATTERN =
  /^\s*PRAGMA\s+(?:(?:"(?:[^"]|"")*"|'(?:[^']|'')*'|`(?:[^`]|``)*`|\[[^\]]*\]|[\w_]+)\s*\.\s*)?["'`[]?(?:table_info|table_xinfo|table_list|index_list|index_info|index_xinfo|foreign_key_list|foreign_key_check|integrity_check|quick_check|database_list|compile_options|function_list|module_list|pragma_list|collation_list)["'`\]]?\s*\(/i;

const DRY_RUN_PRAGMA_OPTIMIZE_PATTERN =
  /^\s*PRAGMA\s+(?:(?:"(?:[^"]|"")*"|'(?:[^']|'')*'|`(?:[^`]|``)*`|\[[^\]]*\]|[\w_]+)\s*\.\s*)?["'`[]?optimize["'`\]]?\s*\(\s*(\d+)\s*\)(?:\s*;|\s*$)/i;

const MUTATING_ARG_LESS_PRAGMA_CALL_PATTERN =
  /^\s*PRAGMA\s+(?:(?:"(?:[^"]|"")*"|'(?:[^`']|'')*'|`(?:[^`]|``)*`|\[[^\]]*\]|[\w_]+)\s*\.\s*)?["'`[]?(?:wal_checkpoint|optimize|incremental_vacuum|shrink_memory)["'`\]]?(?:\s*;|\s*$)/i;

/**
 * Determine whether a SQL statement is strictly read-only (`SELECT`, `EXPLAIN`,
 * `VALUES`, `WITH ... SELECT/EXPLAIN/VALUES`, read-only `PRAGMA`, or optionally
 * dry-run `PRAGMA optimize(mask)` with bit `0x01` set) and contains no mutating
 * SpatiaLite calls.
 */
export function isReadOnlySqlStatement(
  sql: string,
  options?: { allowDryRunOptimize?: boolean },
): boolean {
  const cleanSql = stripSqlComments(sql).replace(/^[;\s]+/, "").trim();
  if (cleanSql === "") {
    return true;
  }

  try {
    validateReadOnlySpatialFunctions(cleanSql);
  } catch {
    return false;
  }

  const cleanUpper = cleanSql.toUpperCase();

  if (cleanUpper.startsWith("PRAGMA")) {
    if (cleanSql.includes("=") || cleanSql.includes("(")) {
      if (READ_ONLY_PRAGMA_CALL_PATTERN.test(cleanSql)) {
        return true;
      }
      if (options?.allowDryRunOptimize === true) {
        const optMatch = DRY_RUN_PRAGMA_OPTIMIZE_PATTERN.exec(cleanSql);
        if (optMatch?.[1] !== undefined) {
          const mask = Number(optMatch[1]);
          return (
            Number.isSafeInteger(mask) &&
            mask >= 0 &&
            mask <= 2147483647 &&
            (mask & 0x01) !== 0
          );
        }
      }
      return false;
    }
    return !MUTATING_ARG_LESS_PRAGMA_CALL_PATTERN.test(cleanSql);
  }

  if (
    cleanUpper.startsWith("SELECT") ||
    cleanUpper.startsWith("EXPLAIN") ||
    cleanUpper.startsWith("VALUES")
  ) {
    return true;
  }

  if (cleanUpper.startsWith("WITH")) {
    const mainStmt = extractMainStatementAfterWith(cleanSql);
    return (
      mainStmt !== null && /^\s*(?:SELECT|EXPLAIN|VALUES)\b/i.test(mainStmt)
    );
  }

  return false;
}
