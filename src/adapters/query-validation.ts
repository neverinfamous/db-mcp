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
]);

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
const PRAGMA_MATCH_PATTERN = /\bPRAGMA\s+(?:["'`[]?[a-zA-Z_0-9]+["'`\]]?\s*\.\s*)?["'`[]?([a-zA-Z_0-9]+)["'`\]]?\s*(?:=|\()/gi;
// Note: We intentionally allow SELECT and EXPLAIN inside the first statement, but block them 
// if they appear after a semicolon (stacked query)
const MULTIPLE_STMT_PATTERN =
  /;\s*(?:INSERT|UPDATE|DELETE|DROP|CREATE|ALTER|REPLACE|UPSERT|PRAGMA|TRUNCATE|WITH|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|ATTACH|DETACH|VACUUM|ANALYZE|REINDEX|SELECT|EXPLAIN|LIMIT)\b/i;
const SAFE_READ_PATTERN = /^\s*(?:WITH\s+[\s\S]+?)?(?:SELECT|EXPLAIN|PRAGMA|VALUES)\b/i;
const WRITE_MATCH_PATTERN = /^\s*(?:WITH\s+[\s\S]+?)?(INSERT|UPDATE|DELETE|REPLACE|DROP|CREATE|ALTER|VACUUM|ANALYZE|TRUNCATE)\b/i;
const DDL_PATTERN = /^\s*(?:BEGIN\s+)?(?:WITH\s+[\s\S]+?)?(CREATE|DROP|ALTER|VACUUM|ANALYZE)\b/i;
const UNSAFE_PATTERN = new RegExp(`\\b(${Array.from(UNSAFE_FUNCTIONS).join("|")})\\b`, "i");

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
        i++;
      }
      continue;
    }
    if (inLineComment) {
      if (c === "\n") {
        inLineComment = false;
      }
      continue;
    }
    if (inString) {
      if (c === stringChar) {
        if (next === stringChar) {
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

  let ast: unknown = null;
  let parseError = false;
  try {
    ast = sqliteParser(strippedAll);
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
    if (MULTIPLE_STMT_PATTERN.test(strippedAll)) {
      throw new ValidationError(
        "Multiple stacked statements are not allowed.",
        "DB_DANGEROUS_PATTERN",
      );
    }
  }

  const rootStmt = strippedAll.trim();

  if (isReadOnly) {
    const isSafeRead = SAFE_READ_PATTERN.test(rootStmt);
    const writeMatch = WRITE_MATCH_PATTERN.exec(rootStmt);
    const isExplain = /^\s*(?:WITH\s+[\s\S]+?)?EXPLAIN\b/i.test(rootStmt);

    if (writeMatch && !isExplain) {
      throw new ValidationError(
        `Read-only mode: ${writeMatch[1]?.toUpperCase() ?? "WRITE"} statements are not allowed`,
        "DB_READ_ONLY_VIOLATION",
      );
    }
    
    // Block any PRAGMA that assigns a value (contains '=') or calls a function (contains '(')
    const isMutatingPragma = /^\s*(?:WITH\s+[\s\S]+?)?PRAGMA\s+[^=]+\s*(?:=|\()/i.test(rootStmt);
    
    // Exception for read-only PRAGMAs that take arguments like PRAGMA schema.table_info('table')
    const isReadOnlyPragmaFn = /^\s*(?:WITH\s+[\s\S]+?)?PRAGMA\s+(?:(?:[\w_"]+)\.)?(?:table_info|table_xinfo|table_list|index_list|index_info|index_xinfo|foreign_key_list|integrity_check|quick_check)\s*\(/i.test(rootStmt);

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
    if (/^\s*(?:WITH\s+[\s\S]+?)?ATTACH\b/i.test(rootStmt)) {
      throw new ValidationError(
        "Direct ATTACH statements are not allowed. Use the appropriate admin tool.",
        "DB_DANGEROUS_PATTERN",
      );
    }
    if (/^\s*(?:WITH\s+[\s\S]+?)?DETACH\b/i.test(rootStmt)) {
      throw new ValidationError(
        "Direct DETACH statements are not allowed. Use the appropriate admin tool.",
        "DB_DANGEROUS_PATTERN",
      );
    }
    if (DDL_PATTERN.test(strippedAll)) {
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
