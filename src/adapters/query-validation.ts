/**
 * SQL Query Validation
 *
 * Security utilities for SQL injection detection and read-only enforcement.
 * Extracted from DatabaseAdapter for modularity.
 */

import { ValidationError } from "../utils/errors/index.js";
import { getAuthContext } from "../auth/auth-context.js";
import {
  stripSqlComments,
  trimSpacesAndSemicolons,
} from "../utils/sql-comments.js";
import sqliteParser from "sqlite-parser";
import {
  findMutatingSpatialiteFunction,
  findUnsafeFunctionName,
} from "./query-validation-constants.js";
import {
  scanSqlCommentsAndLiterals,
  type ScannedSqlStrings,
} from "./query-validation-scanner.js";
import {
  BLOCKED_PRAGMAS,
  PRAGMA_MATCH_PATTERN,
  MULTIPLE_STMT_PATTERN,
  SAFE_READ_PATTERN,
  WRITE_MATCH_PATTERN,
  DDL_PATTERN,
  READ_ONLY_PRAGMA_CALL_PATTERN,
  MUTATING_ARG_LESS_PRAGMA_CALL_PATTERN,
  UNSAFE_PREFIX_PATTERN,
  isSingleCreateTriggerStatement,
  extractMainStatementAfterWith,
  isReadOnlyFromScan,
  validateReadOnlySpatialFunctionsOnStripped,
} from "./query-validation-lexing.js";

export {
  BLOCKED_PRAGMAS,
  extractMainStatementAfterWith,
  hasBalancedParentheses,
  isReadOnlySqlStatement,
  validateReadOnlySpatialFunctions,
} from "./query-validation-lexing.js";

function assertNoBlockedPragmas(strippedCommentsOnly: string): void {
  if (!/pragma/i.test(strippedCommentsOnly)) {
    return;
  }
  for (const match of strippedCommentsOnly.matchAll(PRAGMA_MATCH_PATTERN)) {
    if (match[1] && BLOCKED_PRAGMAS.has(match[1].toLowerCase())) {
      throw new ValidationError(
        `Mutating PRAGMA '${match[1]}' is blocked for security`,
        "DB_DANGEROUS_PATTERN",
      );
    }
  }
}

const MAX_STACKED_PEG_LEN = 2048;

function checkStackedStatements(rootStmt: string): boolean {
  // [INVARIANT]: `strippedAll` has already removed all string literals, quoted
  // identifiers, and SQL comments, and `rootStmt` stripped leading semicolons.
  // SQLite statements cannot be stacked without an internal `;` token, so skip
  // stacked checks when no internal semicolon exists.
  const hasInternalSemicolon = trimSpacesAndSemicolons(rootStmt).includes(";");
  if (!hasInternalSemicolon) {
    return false;
  }

  if (isSingleCreateTriggerStatement(rootStmt)) {
    return false;
  }

  if (MULTIPLE_STMT_PATTERN.test(rootStmt)) {
    throw new ValidationError(
      "Multiple stacked statements are not allowed.",
      "DB_DANGEROUS_PATTERN",
    );
  }

  if (rootStmt.length > MAX_STACKED_PEG_LEN) {
    return true;
  }

  let ast: unknown = null;
  let parseError = false;
  try {
    ast = sqliteParser(rootStmt);
  } catch {
    parseError = true;
  }

  if (ast !== null && typeof ast === "object" && "statement" in ast) {
    if (Array.isArray(ast.statement) && ast.statement.length > 1) {
      throw new ValidationError(
        "Multiple stacked statements are not allowed.",
        "DB_DANGEROUS_PATTERN",
      );
    }
    return false;
  }

  return parseError;
}

const PRAGMA_STMT_START_RE = /^\s*PRAGMA(?:\s+|(?=["'`[]))/i;

function assertReadOnlyQuerySafe(
  effectiveStmt: string,
  effectiveCommentsOnly: string,
): void {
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
  const pragmaTargetCommentsOnly = effectiveCommentsOnly.replace(
    /^\s*EXPLAIN(?:\s+QUERY\s+PLAN)?\b/i,
    "",
  );
  const isMutatingPragma =
    (PRAGMA_STMT_START_RE.test(pragmaTargetCommentsOnly) &&
      (pragmaTargetCommentsOnly.includes("=") ||
        pragmaTargetCommentsOnly.includes("("))) ||
    MUTATING_ARG_LESS_PRAGMA_CALL_PATTERN.test(pragmaTargetCommentsOnly);

  // Exception for read-only PRAGMAs that take arguments like PRAGMA schema.table_info('table')
  const isReadOnlyPragmaFn = READ_ONLY_PRAGMA_CALL_PATTERN.test(
    pragmaTargetCommentsOnly,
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
}

function assertWriteQueryAllowed(
  effectiveStmt: string,
  strippedStringsOnly: string,
): void {
  const normalizedStmt = effectiveStmt.replace(
    /^\s*EXPLAIN(?:\s+QUERY\s+PLAN)?\b/i,
    "",
  );
  if (/^\s*ATTACH\b/i.test(normalizedStmt)) {
    throw new ValidationError(
      "Direct ATTACH statements are not allowed. Use the appropriate admin tool.",
      "DB_DANGEROUS_PATTERN",
    );
  }
  if (/^\s*DETACH\b/i.test(normalizedStmt)) {
    throw new ValidationError(
      "Direct DETACH statements are not allowed. Use the appropriate admin tool.",
      "DB_DANGEROUS_PATTERN",
    );
  }
  if (/^\s*VACUUM\b[^;]*\bINTO\b/i.test(normalizedStmt)) {
    throw new ValidationError(
      "Direct VACUUM INTO statements are not allowed. Use sqlite_vacuum_into instead.",
      "DB_DANGEROUS_PATTERN",
    );
  }
  const authCtx = getAuthContext();
  if (
    !authCtx ||
    !authCtx.authenticated ||
    authCtx.scopes.includes("admin") ||
    authCtx.scopes.includes("full")
  ) {
    return;
  }
  const isPragmaStmt = /^\s*PRAGMA(?:\s+|(?=["'`[]))/i.test(normalizedStmt);
  const isDdlStmt = DDL_PATTERN.test(normalizedStmt);
  const hasMutatingSpatialiteFn =
    strippedStringsOnly.includes("(") &&
    findMutatingSpatialiteFunction(strippedStringsOnly) !== null;
  if (!isDdlStmt && !isPragmaStmt && !hasMutatingSpatialiteFn) {
    return;
  }
  throw new ValidationError(
    isPragmaStmt
      ? "PRAGMA operations require 'admin' or 'full' scope"
      : hasMutatingSpatialiteFn && !isDdlStmt
        ? "Mutating SpatiaLite functions require 'admin' or 'full' scope"
        : "DDL operations (CREATE, DROP, ALTER, REINDEX) require 'admin' or 'full' scope",
    "DB_ADMIN_REQUIRED",
  );
}

export function redactDatabaseListRows(
  rows: Record<string, unknown>[] | undefined,
  finalQuery: string,
): Record<string, unknown>[] | undefined {
  if (!Array.isArray(rows) || rows.length === 0) {
    return rows;
  }
  const authCtx = getAuthContext();
  if (
    !authCtx ||
    !authCtx.authenticated ||
    authCtx.scopes.includes("admin") ||
    authCtx.scopes.includes("full") ||
    !/database_list/i.test(finalQuery)
  ) {
    return rows;
  }
  const isDatabaseListPragma =
    /^\s*PRAGMA(?:\s+|(?=["'`[]))(?:(?:"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]|[A-Za-z_][A-Za-z0-9_$]*)\s*\.\s*)?["'`[]?database_list["'`\]]?(?:\s*\(|\s*;?\s*$)/i.test(
      stripSqlComments(finalQuery),
    );
  if (!isDatabaseListPragma) {
    return rows;
  }
  return rows.map((row) => {
    let updated: Record<string, unknown> | undefined;
    for (const key of Object.keys(row)) {
      if (key.toLowerCase() !== "file") continue;
      const fileVal = row[key];
      if (typeof fileVal === "string" && fileVal !== "" && fileVal !== ":memory:") {
        updated ??= { ...row };
        updated[key] = "<redacted>";
      }
    }
    return updated ?? row;
  });
}

export function validateQueryFromScan(
  scan: ScannedSqlStrings,
  isReadOnly: boolean,
  skipPreValidatedReadOnly = false,
): void {
  const { strippedCommentsOnly, strippedStringsOnly, strippedAll } = scan;
  if (!skipPreValidatedReadOnly) {
    assertNoBlockedPragmas(strippedCommentsOnly);
  }

  const rootStmt = strippedAll.replace(/^[;\s]+/, "").trim();
  const parseError = checkStackedStatements(rootStmt);

  const effectiveStmt = /^WITH\b/i.test(rootStmt)
    ? (extractMainStatementAfterWith(rootStmt) ?? "")
    : rootStmt;
  const rootCommentsOnly =
    strippedCommentsOnly === strippedAll
      ? rootStmt
      : strippedCommentsOnly.replace(/^[;\s]+/, "").trim();
  const effectiveCommentsOnly =
    rootCommentsOnly === rootStmt
      ? effectiveStmt
      : /^WITH\b/i.test(rootCommentsOnly)
        ? (extractMainStatementAfterWith(rootCommentsOnly) ?? "")
        : rootCommentsOnly;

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
    assertReadOnlyQuerySafe(effectiveStmt, effectiveCommentsOnly);
    if (!skipPreValidatedReadOnly) {
      validateReadOnlySpatialFunctionsOnStripped(strippedStringsOnly);
    }
  } else {
    assertWriteQueryAllowed(effectiveStmt, strippedStringsOnly);
  }

  const authCtx = getAuthContext();
  if (
    authCtx &&
    authCtx.authenticated &&
    !authCtx.scopes.includes("admin") &&
    !authCtx.scopes.includes("full") &&
    (/(?:\b|["`[])pragma_database_list["`\]]?\b/i.test(strippedStringsOnly) ||
      /(?:\bFROM|\bJOIN|,|\.)(?:\s*\()*\s*'pragma_database_list'/i.test(
        strippedCommentsOnly,
      ))
  ) {
    throw new ValidationError(
      "pragma_database_list requires 'admin' or 'full' scope",
      "DB_ADMIN_REQUIRED",
    );
  }

  if (!skipPreValidatedReadOnly) {
    const unsafeFn = findUnsafeFunctionName(strippedStringsOnly);
    const match =
      unsafeFn ?? UNSAFE_PREFIX_PATTERN.exec(strippedStringsOnly)?.[0];
    if (match !== undefined && match !== null) {
      throw new ValidationError(
        `Unsafe function call detected: ${match.toUpperCase()}`,
        "DB_DANGEROUS_PATTERN",
      );
    }
  }
}

/**
 * Single-scan SQL inspection and validation for adapter read/write/general entrypoints.
 * Eliminates duplicate lexing across `isReadOnlySqlStatement` and `validateQuery`.
 */
export function validateAdapterQuery(
  sql: string,
  mode: "read" | "write" | "general" | "native_general",
  options: {
    readonlyContextActive: boolean;
    onWriteBlocked: () => void;
    allowDryRunOptimize?: boolean;
  },
): boolean {
  const scan = scanSqlCommentsAndLiterals(sql);
  if (mode === "read") {
    let preValidatedReadOnly = false;
    if (options.readonlyContextActive) {
      if (!isReadOnlyFromScan(scan)) {
        options.onWriteBlocked();
      } else {
        preValidatedReadOnly = true;
      }
    }
    if (sql && sql.trim() !== "") {
      validateQueryFromScan(scan, true, preValidatedReadOnly);
    }
    return true;
  }
  if (mode === "write") {
    let isRead = false;
    if (options.readonlyContextActive) {
      isRead = isReadOnlyFromScan(scan, {
        ...(options.allowDryRunOptimize !== undefined
          ? { allowDryRunOptimize: options.allowDryRunOptimize }
          : {}),
      });
      if (!isRead) {
        options.onWriteBlocked();
      }
    }
    if (sql && sql.trim() !== "") {
      validateQueryFromScan(scan, false, isRead);
    }
    return isRead;
  }
  if (mode === "native_general") {
    const isRead = isReadOnlyFromScan(scan);
    if (isRead) {
      if (sql && sql.trim() !== "") {
        validateQueryFromScan(scan, true, true);
      }
      return true;
    }
    if (
      !options.allowDryRunOptimize ||
      !isReadOnlyFromScan(scan, { allowDryRunOptimize: true })
    ) {
      options.onWriteBlocked();
    }
    if (sql && sql.trim() !== "") {
      validateQueryFromScan(scan, false);
    }
    return false;
  }
  // mode === "general" (SqliteAdapter.executeQuery)
  const isRead = isReadOnlyFromScan(scan, {
    ...(options.allowDryRunOptimize !== undefined
      ? { allowDryRunOptimize: options.allowDryRunOptimize }
      : {}),
  });
  if (!isRead) {
    options.onWriteBlocked();
  }
  if (sql && sql.trim() !== "") {
    validateQueryFromScan(scan, false, isRead);
  }
  return isRead;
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
  validateQueryFromScan(scanSqlCommentsAndLiterals(sql), isReadOnly);
}
