/**
 * SQL Query Validation Lexing & Constants
 */

import { ValidationError } from "../utils/errors/index.js";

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
  /\bPRAGMA\s+(?:(?:"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|[a-zA-Z_0-9_]+)?\s*\.\s*)?["'`[]?([a-zA-Z_0-9_]+)["'`\]]?\s*(?:=|\()/gi;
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

  let i = 4; // skip "WITH"
  while (i < trimmed.length && /\s/.test(trimmed[i] ?? "")) i++;
  if (/^RECURSIVE\b/.test(upper.slice(i))) {
    i += 9;
  }

  const skipQuotedOrIdentifier = (): boolean => {
    while (i < trimmed.length && /\s/.test(trimmed[i] ?? "")) i++;
    if (i >= trimmed.length) return false;
    const ch = trimmed[i];
    if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
      const closeCh = ch === "[" ? "]" : ch;
      i++;
      while (i < trimmed.length) {
        if (trimmed[i] === closeCh) {
          if (closeCh !== "]" && trimmed[i + 1] === closeCh) {
            i += 2;
            continue;
          }
          i++;
          return true;
        }
        i++;
      }
      return false;
    }
    const start = i;
    while (
      i < trimmed.length &&
      /[A-Za-z0-9_$\u0080-\uFFFF]/.test(trimmed[i] ?? "")
    ) {
      i++;
    }
    return i > start;
  };

  const skipBalancedParens = (): boolean => {
    if (trimmed[i] !== "(") return false;
    let depth = 0;
    let inStr = false;
    let strClose = "";
    while (i < trimmed.length) {
      const c = trimmed[i];
      if (inStr) {
        if (c === strClose) {
          if (strClose !== "]" && trimmed[i + 1] === strClose) {
            i++;
          } else {
            inStr = false;
          }
        }
      } else if (c === "'" || c === '"' || c === "`" || c === "[") {
        inStr = true;
        strClose = c === "[" ? "]" : c;
      } else if (c === "(") {
        depth++;
      } else if (c === ")") {
        depth--;
        if (depth === 0) {
          i++;
          return true;
        }
      }
      i++;
    }
    return false;
  };

  while (i < trimmed.length) {
    if (!skipQuotedOrIdentifier()) return null;

    while (i < trimmed.length && /\s/.test(trimmed[i] ?? "")) i++;

    // Optional column list: (col1, col2, ...)
    if (trimmed[i] === "(") {
      if (!skipBalancedParens()) return null;
      while (i < trimmed.length && /\s/.test(trimmed[i] ?? "")) i++;
    }

    if (!/^AS\b/.test(upper.slice(i))) return null;
    i += 2;
    while (i < trimmed.length && /\s/.test(trimmed[i] ?? "")) i++;

    // Optional [NOT] MATERIALIZED (SQLite 3.35+)
    if (/^NOT\b/.test(upper.slice(i))) {
      i += 3;
      while (i < trimmed.length && /\s/.test(trimmed[i] ?? "")) i++;
    }
    if (/^MATERIALIZED\b/.test(upper.slice(i))) {
      i += 12;
      while (i < trimmed.length && /\s/.test(trimmed[i] ?? "")) i++;
    }

    if (!skipBalancedParens()) return null;

    while (i < trimmed.length && /\s/.test(trimmed[i] ?? "")) i++;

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
