/**
 * SQL Query Validation
 *
 * Security utilities for SQL injection detection and read-only enforcement.
 * Extracted from DatabaseAdapter for modularity.
 */

import { ValidationError } from "../utils/errors/index.js";
import { getAuthContext } from "../auth/auth-context.js";
import sqliteParser from "sqlite-parser";
import {
  BLOCKED_PRAGMAS,
  PRAGMA_MATCH_PATTERN,
  MULTIPLE_STMT_PATTERN,
  SAFE_READ_PATTERN,
  WRITE_MATCH_PATTERN,
  DDL_PATTERN,
  UNSAFE_PATTERN,
  isSingleCreateTriggerStatement,
  extractMainStatementAfterWith,
} from "./query-validation-lexing.js";

export {
  BLOCKED_PRAGMAS,
  extractMainStatementAfterWith,
  hasBalancedParentheses,
  isReadOnlySqlStatement,
  validateReadOnlySpatialFunctions,
} from "./query-validation-lexing.js";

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

  // [INVARIANT]: `strippedAll` has already removed all string literals, quoted
  // identifiers, and SQL comments, and `rootStmt` stripped leading semicolons.
  // SQLite statements cannot be stacked without an internal `;` token, so skip
  // the expensive PEG `sqliteParser` pass when no internal semicolon exists.
  const hasInternalSemicolon = rootStmt.replace(/[;\s]+$/, "").includes(";");

  let ast: unknown = null;
  let parseError = false;
  if (hasInternalSemicolon) {
    try {
      ast = sqliteParser(rootStmt);
    } catch {
      parseError = true;
    }

    if (ast !== null && typeof ast === "object" && "statement" in ast) {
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
    const isReadOnlyPragmaFn =
      /^\s*PRAGMA\s+(?:(?:"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|[\w_]+)?\s*\.\s*)?["'`[]?(?:table_info|table_xinfo|table_list|index_list|index_info|index_xinfo|foreign_key_list|foreign_key_check|database_list|compile_options|function_list|module_list|pragma_list|collation_list|integrity_check|quick_check)["'`\]]?\s*\(/i.test(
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
