/**
 * SQL Query Validation Lexing & Constants
 */

import { ValidationError } from "../utils/errors/index.js";
import {
  scanSqlCommentsAndLiterals,
  type ScannedSqlStrings,
} from "./query-validation-scanner.js";

/**
 * Functions that are generally dangerous in untrusted queries
 * (e.g., loading extensions, writing files, or data exfiltration oracles).
 */
import {
  UNSAFE_FUNCTIONS,
  MUTATING_SPATIALITE_FUNCTIONS,
  MUTATING_SPATIALITE_FN_PATTERN,
  findMutatingSpatialiteFunction,
  UNSAFE_PREFIX_PATTERN,
  BLOCKED_PRAGMAS,
  QUOTED_OR_UNQUOTED_SCHEMA,
  PRAGMA_MATCH_PATTERN,
  MULTIPLE_STMT_PATTERN,
  SAFE_READ_PATTERN,
  WRITE_MATCH_PATTERN,
  DDL_PATTERN,
  UNSAFE_PATTERN,
  findUnsafeFunctionName,
} from "./query-validation-constants.js";

export {
  UNSAFE_FUNCTIONS,
  MUTATING_SPATIALITE_FUNCTIONS,
  MUTATING_SPATIALITE_FN_PATTERN,
  findMutatingSpatialiteFunction,
  UNSAFE_PREFIX_PATTERN,
  BLOCKED_PRAGMAS,
  PRAGMA_MATCH_PATTERN,
  MULTIPLE_STMT_PATTERN,
  SAFE_READ_PATTERN,
  WRITE_MATCH_PATTERN,
  DDL_PATTERN,
  UNSAFE_PATTERN,
};

const COLUMN_END_PREDECESSOR_WORDS = new Set([
  "CASE", "WHEN", "THEN", "ELSE", "AND", "OR", "NOT", "IS", "IN", "LIKE", "GLOB", "BETWEEN",
]);

function isTriggerIdentChar(cc: number): boolean {
  return (cc >= 65 && cc <= 90) || (cc >= 97 && cc <= 122) || (cc >= 48 && cc <= 57) || cc === 95;
}

function hasSingleBalancedTriggerBody(rootStmt: string): boolean {
  let parenDepth = 0;
  let inTriggerBody = false;
  let caseDepth = 0;
  let sawTriggerEnd = false;
  let sawSemiOrBeginBeforeEnd = false;
  let prevAllowsColumnEnd = false;
  const len = rootStmt.length;
  for (let i = 0; i < len; ) {
    const cc = rootStmt.charCodeAt(i);
    if (cc === 32 || (cc >= 9 && cc <= 13)) { i++; continue; }
    const ch = rootStmt[i] ?? "";
    if (sawTriggerEnd) { if (ch !== ";") return false; i++; continue; }
    if (isTriggerIdentChar(cc)) {
      let end = i + 1;
      while (end < len && isTriggerIdentChar(rootStmt.charCodeAt(end))) end++;
      const word = rootStmt.slice(i, end).toUpperCase();
      if (!inTriggerBody && parenDepth === 0 && word === "BEGIN") {
        inTriggerBody = true;
        sawSemiOrBeginBeforeEnd = true;
      } else if (inTriggerBody && word === "CASE") {
        caseDepth++;
        sawSemiOrBeginBeforeEnd = false;
      } else if (inTriggerBody && word === "END" && !prevAllowsColumnEnd && caseDepth > 0) {
        caseDepth--;
        sawSemiOrBeginBeforeEnd = false;
      } else if (inTriggerBody && word === "END" && !prevAllowsColumnEnd) {
        if (!sawSemiOrBeginBeforeEnd) return false;
        inTriggerBody = false;
        sawTriggerEnd = true;
        sawSemiOrBeginBeforeEnd = false;
      } else if (inTriggerBody) {
        sawSemiOrBeginBeforeEnd = false;
      }
      prevAllowsColumnEnd = COLUMN_END_PREDECESSOR_WORDS.has(word);
      i = end;
      continue;
    }
    if (caseDepth > 0 && ch === ";") return false;
    if (ch === "(") parenDepth++;
    else if (ch === ")" && parenDepth > 0) parenDepth--;
    if (inTriggerBody) sawSemiOrBeginBeforeEnd = ch === ";" && caseDepth === 0;
    prevAllowsColumnEnd = ".(,=<>!+-*/|%&~".includes(ch);
    i++;
  }
  return sawTriggerEnd && caseDepth === 0;
}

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
  return hasSingleBalancedTriggerBody(rootStmt);
}

function isAsciiOrUnicodeIdentCode(c: number): boolean {
  return (
    (c >= 65 && c <= 90) ||
    (c >= 97 && c <= 122) ||
    (c >= 48 && c <= 57) ||
    c === 95 ||
    c === 36 ||
    c >= 128
  );
}

function skipSqlWhitespace(sql: string, idx: number): number {
  let i = idx;
  while (i < sql.length) {
    const c = sql.charCodeAt(i);
    if (c === 32 || (c >= 9 && c <= 13) || c === 160) {
      i++;
    } else {
      break;
    }
  }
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
  while (i < sql.length && isAsciiOrUnicodeIdentCode(sql.charCodeAt(i))) {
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

  if (!/^AS\b/.test(upper.slice(i, i + 3))) return null;
  i = skipSqlWhitespace(trimmed, i + 2);

  // Optional [NOT] MATERIALIZED (SQLite 3.35+)
  if (/^NOT\b/.test(upper.slice(i, i + 4))) {
    i = skipSqlWhitespace(trimmed, i + 3);
  }
  if (/^MATERIALIZED\b/.test(upper.slice(i, i + 13))) {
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
  if (/^RECURSIVE\b/.test(upper.slice(i, i + 10))) {
    const afterRec = skipSqlWhitespace(trimmed, i + 9);
    // Treat RECURSIVE as the CTE keyword only when not naming a CTE (`WITH recursive AS ...` / `WITH recursive(...) AS ...`)
    if (!/^AS\b/.test(upper.slice(afterRec, afterRec + 3)) && trimmed[afterRec] !== "(") {
      i = afterRec;
    }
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
 * Validate already-stripped SQL (`strippedStringsOnly`) for mutating SpatiaLite functions.
 */
export function validateReadOnlySpatialFunctionsOnStripped(
  strippedStringsOnly: string,
): void {
  if (!strippedStringsOnly.includes("(")) {
    return;
  }
  const fnName = findMutatingSpatialiteFunction(strippedStringsOnly);
  if (fnName !== null) {
    throw new ValidationError(
      `Read-only mode: mutating SpatiaLite function '${fnName}' is not allowed in read-only queries`,
      "DB_READ_ONLY_VIOLATION",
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
  const { strippedStringsOnly } = scanSqlCommentsAndLiterals(sql);
  validateReadOnlySpatialFunctionsOnStripped(strippedStringsOnly);
}

const PRAGMA_PREFIX_WITH_OPT_SCHEMA = `^\\s*PRAGMA(?:\\s+|(?=["'\`[]))${QUOTED_OR_UNQUOTED_SCHEMA}?`;

export const READ_ONLY_PRAGMA_CALL_PATTERN = new RegExp(
  `${PRAGMA_PREFIX_WITH_OPT_SCHEMA}["'\`[]?(?:table_info|table_xinfo|table_list|index_list|index_info|index_xinfo|foreign_key_list|foreign_key_check|integrity_check|quick_check|database_list|compile_options|function_list|module_list|pragma_list|collation_list)["'\`\\]]?\\s*\\(`,
  "i",
);

const DRY_RUN_PRAGMA_OPTIMIZE_PATTERN = new RegExp(
  `${PRAGMA_PREFIX_WITH_OPT_SCHEMA}["'\`[]?optimize["'\`\\]]?\\s*\\(\\s*(\\d+)\\s*\\)(?:\\s*;+)*\\s*$`,
  "i",
);

export const MUTATING_ARG_LESS_PRAGMA_CALL_PATTERN = new RegExp(
  `${PRAGMA_PREFIX_WITH_OPT_SCHEMA}["'\`[]?(?:wal_checkpoint|optimize|incremental_vacuum|shrink_memory)["'\`\\]]?(?:\\s*;+)*\\s*$`,
  "i",
);

function hasUnsafeOrBlockedSyntax(
  cleanSql: string,
  strippedStringsOnly: string,
): boolean {
  if (/pragma/i.test(cleanSql)) {
    PRAGMA_MATCH_PATTERN.lastIndex = 0;
    let pragmaMatch: RegExpExecArray | null;
    while ((pragmaMatch = PRAGMA_MATCH_PATTERN.exec(cleanSql)) !== null) {
      if (
        pragmaMatch[1] !== undefined &&
        BLOCKED_PRAGMAS.has(pragmaMatch[1].toLowerCase())
      ) {
        return true;
      }
    }
  }
  return (
    findUnsafeFunctionName(strippedStringsOnly) !== null ||
    UNSAFE_PREFIX_PATTERN.test(strippedStringsOnly)
  );
}

function isReadOnlyPragmaStatement(
  pragmaSql: string,
  options?: { allowDryRunOptimize?: boolean },
): boolean {
  if (pragmaSql.includes("=") || pragmaSql.includes("(")) {
    if (READ_ONLY_PRAGMA_CALL_PATTERN.test(pragmaSql)) {
      return true;
    }
    if (options?.allowDryRunOptimize === true) {
      const optMatch = DRY_RUN_PRAGMA_OPTIMIZE_PATTERN.exec(pragmaSql);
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
  return !MUTATING_ARG_LESS_PRAGMA_CALL_PATTERN.test(pragmaSql);
}

/**
 * Determine whether a pre-scanned SQL statement is strictly read-only.
 */
export function isReadOnlyFromScan(
  scan: ScannedSqlStrings,
  options?: { allowDryRunOptimize?: boolean },
): boolean {
  const cleanSql = scan.strippedCommentsOnly.replace(/^[;\s]+/, "").trim();
  if (cleanSql === "") {
    return true;
  }
  const strippedSemis = scan.strippedAll.replace(/^[;\s]+/, "").trim();
  const semiIdx = strippedSemis.indexOf(";");
  if (semiIdx !== -1 && !/^[;\s]*$/.test(strippedSemis.slice(semiIdx + 1))) {
    return false;
  }

  try {
    validateReadOnlySpatialFunctionsOnStripped(scan.strippedStringsOnly);
  } catch {
    return false;
  }

  if (hasUnsafeOrBlockedSyntax(cleanSql, scan.strippedStringsOnly)) {
    return false;
  }

  if (/^PRAGMA(?:\b|(?=["'`[]))/i.test(cleanSql)) {
    return isReadOnlyPragmaStatement(cleanSql, options);
  }

  if (/^(?:SELECT|VALUES)\b/i.test(cleanSql)) {
    return true;
  }

  if (/^EXPLAIN\b/i.test(cleanSql)) {
    const explainBody = cleanSql
      .replace(/^EXPLAIN(?:\s+QUERY\s+PLAN)?\b/i, "")
      .replace(/^[;\s]+/, "")
      .trim();
    if (explainBody === "") {
      return false;
    }
    if (/^PRAGMA(?:\b|(?=["'`[]))/i.test(explainBody)) {
      return isReadOnlyPragmaStatement(explainBody, options);
    }
    if (/^WITH\b/i.test(explainBody)) {
      const mainStmt = extractMainStatementAfterWith(explainBody);
      return (
        mainStmt !== null && /^\s*(?:SELECT|EXPLAIN|VALUES)\b/i.test(mainStmt)
      );
    }
    return /^(?:SELECT|VALUES|CREATE)\b/i.test(explainBody);
  }

  if (/^WITH\b/i.test(cleanSql)) {
    const mainStmt = extractMainStatementAfterWith(cleanSql);
    return (
      mainStmt !== null && /^\s*(?:SELECT|EXPLAIN|VALUES)\b/i.test(mainStmt)
    );
  }

  return false;
}

/**
 * Determine whether a SQL statement is strictly read-only (`SELECT`, `EXPLAIN`,
 * `VALUES`, `WITH ... SELECT/EXPLAIN/VALUES`, read-only `PRAGMA`, or optionally
 * dry-run `PRAGMA optimize(mask)` with bit `0x01` set) and contains no mutating
 * SpatiaLite calls, unsafe functions, blocked pragmas, or stacked statements.
 */
export function isReadOnlySqlStatement(
  sql: string,
  options?: { allowDryRunOptimize?: boolean },
): boolean {
  return isReadOnlyFromScan(scanSqlCommentsAndLiterals(sql), options);
}
