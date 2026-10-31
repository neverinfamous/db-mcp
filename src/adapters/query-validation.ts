/**
 * SQL Query Validation
 *
 * Security utilities for SQL injection detection and read-only enforcement.
 * Extracted from DatabaseAdapter for modularity.
 */

import { ValidationError } from "../utils/errors/index.js";
import { getAuthContext } from "../auth/auth-context.js";
import sqliteParser from "sqlite-parser";

/**
 * Functions that are generally dangerous in untrusted queries
 * (e.g., loading extensions, writing files, or data exfiltration oracles).
 */
const UNSAFE_FUNCTIONS = new Set([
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
const MUTATING_SPATIALITE_FUNCTIONS = [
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

const MUTATING_SPATIALITE_FN_PATTERN = new RegExp(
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
const PRAGMA_MATCH_PATTERN =
  /\bPRAGMA\s+(?:(?:"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|[a-zA-Z_0-9_]+)?\s*\.\s*)?["'`[]?([a-zA-Z_0-9_]+)["'`\]]?\s*(?:=|\()/gi;
// Note: We intentionally allow SELECT and EXPLAIN inside the first statement, but block them 
// if they appear after a semicolon (stacked query)
const MULTIPLE_STMT_PATTERN =
  /;\s*(?:INSERT|UPDATE|DELETE|DROP|CREATE|ALTER|REPLACE|UPSERT|PRAGMA|TRUNCATE|WITH|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|ATTACH|DETACH|VACUUM|ANALYZE|REINDEX|SELECT|EXPLAIN|VALUES|LIMIT)\b/i;

function isSingleCreateTriggerStatement(rootStmt: string): boolean {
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
const SAFE_READ_PATTERN = /^\s*(?:SELECT|EXPLAIN|PRAGMA|VALUES)\b/i;
const WRITE_MATCH_PATTERN = /^\s*(INSERT|UPDATE|DELETE|REPLACE|DROP|CREATE|ALTER|VACUUM|ANALYZE|TRUNCATE)\b/i;
const DDL_PATTERN = /^\s*(?:BEGIN\s+)?(CREATE|DROP|ALTER|VACUUM|ANALYZE)\b/i;
const UNSAFE_PATTERN = new RegExp(`\\b(${Array.from(UNSAFE_FUNCTIONS).join("|")})\\b`, "i");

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
 * Validate query for safety (SQL injection prevention) using strict structural validation.
 * Strips comments and strings to reliably detect stacked queries and disallowed keywords.
 *
 * @param sql - SQL query to validate
 * @param isReadOnly - Whether to enforce read-only restrictions
 * @throws ValidationError if query violates safety rules
 */
export function validateQuery(sql: string, isReadOnly: boolean): void {
  if (!sql || sql.trim() === "") {
    return; // Empty queries are validated elsewhere
  }

  let strippedStringsOnly = "";
  let strippedAll = "";
  let inString = false;
  let stringChar = "";
  let inBlockComment = false;
  let inLineComment = false;

  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    const next = sql[i + 1] || "";

    if (inBlockComment) {
      if (c === "*" && next === "/") {
        inBlockComment = false;
        strippedStringsOnly += " ";
        strippedAll += " ";
        i++;
      }
      continue;
    }
    if (inLineComment) {
      if (c === "\n") {
        inLineComment = false;
        strippedStringsOnly += "\n";
        strippedAll += "\n";
      }
      continue;
    }
    if (inString) {
      if (c === stringChar) {
        if (stringChar !== "]" && next === stringChar) {
          if (stringChar !== "'") {
            strippedStringsOnly += c;
            strippedStringsOnly += next;
          }
          i++; // escape
        } else {
          inString = false;
          if (stringChar !== "'") {
            strippedStringsOnly += c;
          }
          strippedAll += c;
        }
      } else {
        if (stringChar !== "'") {
          strippedStringsOnly += c;
        }
      }
      continue;
    }

    if (c === "'" || c === '"' || c === "`" || c === "[") {
      inString = true;
      stringChar = c === "[" ? "]" : c;
      if (stringChar !== "'") {
        strippedStringsOnly += c;
      }
      strippedAll += c;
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

    strippedStringsOnly += c;
    strippedAll += c;
  }

  // Security check for blocked pragmas that mutate state (after comment stripping)
  const pragmaMatches = strippedStringsOnly.matchAll(PRAGMA_MATCH_PATTERN);
  for (const match of pragmaMatches) {
    if (match[1] && BLOCKED_PRAGMAS.has(match[1].toLowerCase())) {
      throw new ValidationError(
        `Mutating PRAGMA '${match[1]}' is blocked for security`,
        "DB_DANGEROUS_PATTERN",
      );
    }
  }

  const rootStmt = strippedAll.replace(/^[;\s]+/, "").trim();

  let ast: unknown = null;
  let parseError = false;
  try {
    ast = sqliteParser(rootStmt);
  } catch {
    parseError = true;
  }

  if (
    ast !== null &&
    typeof ast === "object" &&
    "statement" in ast
  ) {
    const stmt = ast.statement;
    if (Array.isArray(stmt) && stmt.length > 1) {
      throw new ValidationError(
        "Multiple stacked statements are not allowed.",
        "DB_DANGEROUS_PATTERN",
      );
    }
  } else if (parseError) {
    if (
      !isSingleCreateTriggerStatement(rootStmt) &&
      MULTIPLE_STMT_PATTERN.test(rootStmt)
    ) {
      throw new ValidationError(
        "Multiple stacked statements are not allowed.",
        "DB_DANGEROUS_PATTERN",
      );
    }
  }

  const effectiveStmt = /^WITH\b/i.test(rootStmt)
    ? (extractMainStatementAfterWith(rootStmt) ?? "")
    : rootStmt;
  const rootStringsOnly = strippedStringsOnly.replace(/^[;\s]+/, "").trim();
  const effectiveStringsOnly = /^WITH\b/i.test(rootStringsOnly)
    ? (extractMainStatementAfterWith(rootStringsOnly) ?? "")
    : rootStringsOnly;

  if (
    parseError &&
    !/^\s*CREATE\s+(?:TEMP(?:ORARY)?\s+)?TRIGGER\b/i.test(effectiveStmt) &&
    /;\s*END\b/i.test(strippedAll)
  ) {
    throw new ValidationError(
      "Multiple stacked statements are not allowed.",
      "DB_DANGEROUS_PATTERN",
    );
  }

  if (isReadOnly) {
    const isSafeRead = SAFE_READ_PATTERN.test(effectiveStmt);
    const writeMatch = WRITE_MATCH_PATTERN.exec(effectiveStmt);
    const isExplain = /^\s*EXPLAIN\b/i.test(effectiveStmt);

    if (writeMatch && !isExplain) {
      throw new ValidationError(
        `Read-only mode: ${writeMatch[1]?.toUpperCase() ?? "WRITE"} statements are not allowed`,
        "DB_READ_ONLY_VIOLATION",
      );
    }
    
    // Block any PRAGMA that assigns a value (contains '=') or calls a function (contains '('),
    // as well as argument-less mutating PRAGMAs (wal_checkpoint, optimize, incremental_vacuum, shrink_memory)
    const pragmaTargetStringsOnly = effectiveStringsOnly.replace(
      /^\s*EXPLAIN(?:\s+QUERY\s+PLAN)?\b/i,
      "",
    );
    const isMutatingPragma =
      /^\s*PRAGMA\s+[^=]+\s*(?:=|\()/i.test(pragmaTargetStringsOnly) ||
      /^\s*PRAGMA\s+(?:(?:"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|[\w_]+)?\s*\.\s*)?["'`[]?(?:wal_checkpoint|optimize|incremental_vacuum|shrink_memory)["'`\]]?(?:\s*;|\s*$)/i.test(
        pragmaTargetStringsOnly,
      );

    // Exception for read-only PRAGMAs that take arguments like PRAGMA schema.table_info('table')
    const isReadOnlyPragmaFn = /^\s*PRAGMA\s+(?:(?:"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|[\w_]+)?\s*\.\s*)?["'`[]?(?:table_info|table_xinfo|table_list|index_list|index_info|index_xinfo|foreign_key_list|foreign_key_check|database_list|compile_options|function_list|module_list|pragma_list|collation_list|integrity_check|quick_check)["'`\]]?\s*\(/i.test(
      pragmaTargetStringsOnly,
    );

    if (isMutatingPragma && !isReadOnlyPragmaFn) {
      throw new ValidationError(
        `Read-only mode: mutating PRAGMA statements are not allowed`,
        "DB_READ_ONLY_VIOLATION",
      );
    }

    if (!isSafeRead) {
      throw new ValidationError(
        `Read-only mode violation: statement contains disallowed keywords`,
        "DB_READ_ONLY_VIOLATION",
      );
    }
  } else {
    if (/^\s*ATTACH\b/i.test(effectiveStmt)) {
      throw new ValidationError(
        "Direct ATTACH statements are not allowed. Use the appropriate admin tool.",
        "DB_DANGEROUS_PATTERN",
      );
    }
    if (/^\s*DETACH\b/i.test(effectiveStmt)) {
      throw new ValidationError(
        "Direct DETACH statements are not allowed. Use the appropriate admin tool.",
        "DB_DANGEROUS_PATTERN",
      );
    }
    if (DDL_PATTERN.test(effectiveStmt)) {
      const authCtx = getAuthContext();
      if (
        authCtx &&
        authCtx.authenticated &&
        !authCtx.scopes.includes("admin") &&
        !authCtx.scopes.includes("full")
      ) {
        throw new ValidationError(
          "DDL operations (CREATE, DROP, ALTER) require 'admin' or 'full' scope",
          "DB_ADMIN_REQUIRED",
        );
      }
    }
  }

  const match = UNSAFE_PATTERN.exec(strippedStringsOnly);
  if (match) {
    throw new ValidationError(
      `Unsafe function call detected: ${match[0].toUpperCase()}`,
      "DB_DANGEROUS_PATTERN",
    );
  }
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

