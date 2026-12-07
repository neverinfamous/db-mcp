import { ValidationError } from "../../../utils/errors/classes.js";
import { stripSqlComments } from "../../../utils/sql-comments.js";
import { scanSqlStringLiterals } from "../../../utils/redaction.js";
import { unquoteIdentifier } from "../../../utils/index.js";
import {
  FORBIDDEN_DDL_FUNCTION_RE,
  MUTATING_SPATIALITE_FN_PATTERN,
} from "../../../adapters/query-validation-constants.js";

const ALLOWED_DDL_START_RE =
  /^CREATE\s+(?:TABLE|VIEW|TRIGGER|(?:UNIQUE\s+)?INDEX|VIRTUAL\s+TABLE)\b/i;
const FORBIDDEN_DDL_COMMAND_RE = /\b(?:ATTACH|DETACH|PRAGMA)\b/i;
const TRIGGER_STATEMENT_RE = /^CREATE\s+TRIGGER\b/i;
const TABLE_STATEMENT_RE = /^CREATE\s+TABLE\b/i;
const INDEX_STATEMENT_RE = /^CREATE\s+(?:UNIQUE\s+)?INDEX\b/i;
const SCHEMA_QUALIFIED_OBJECT_RE =
  /^CREATE\s+(?:TABLE|VIEW|TRIGGER|(?:UNIQUE\s+)?INDEX|VIRTUAL\s+TABLE)(?:\s+IF\s+NOT\s+EXISTS)?(?:\s+|(?=["'`[]))(?:"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]|[A-Za-z_][A-Za-z0-9_$]*)\s*\./i;
const TRIGGER_QUALIFIED_TARGET_RE =
  /\bON(?:\s+|(?=["'`[]))(?:"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]|[A-Za-z_][A-Za-z0-9_$]*)\s*\./i;
const GENERATED_COLUMN_RE = /\bGENERATED\s+ALWAYS\s+AS\b/i;
const COLUMN_AS_EXPR_RE = /\bAS\s*\(/i;
const SUBQUERY_SELECT_RE = /\(\s*(?:SELECT|VALUES|WITH)\b/i;
const CTAS_TABLE_RE =
  /^CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?(?:\s+|(?=["'`[]))(?:"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]|[^\s(]+)(?:\s+|(?<=["'`\]]))AS\b/i;
const QUOTED_OR_UNQUOTED_FN_CALL_RE =
  /(?:\b|["`[])[A-Za-z_][A-Za-z0-9_$]*["`\]]?\s*\(/;
const FORBIDDEN_CONSTRAINT_KEYWORD_RE = /\b(?:SELECT|VALUES|WITH)\b/i;
const SAFE_DEFAULT_KEYWORDS = new Set([
  "CURRENT_TIMESTAMP",
  "CURRENT_DATE",
  "CURRENT_TIME",
  "NULL",
  "TRUE",
  "FALSE",
]);

function isWordChar(ch: string | undefined): boolean {
  if (ch === undefined) return false;
  const c = ch.charCodeAt(0);
  return (
    (c >= 65 && c <= 90) ||
    (c >= 97 && c <= 122) ||
    (c >= 48 && c <= 57) ||
    c === 95
  );
}

function advanceQuotedOrComment(sql: string, i: number): number | undefined {
  const ch = sql[i];
  const next = sql[i + 1];
  if (ch === "-" && next === "-") {
    const nl = sql.indexOf("\n", i + 2);
    return nl === -1 ? sql.length : nl + 1;
  }
  if (ch === "/" && next === "*") {
    const close = sql.indexOf("*/", i + 2);
    return close === -1 ? sql.length : close + 2;
  }
  if (ch === "'" || ch === '"' || ch === "`") {
    let j = i + 1;
    while (j < sql.length) {
      if (sql[j] === ch) {
        if (sql[j + 1] === ch) {
          j += 2;
          continue;
        }
        return j + 1;
      }
      j++;
    }
    return sql.length;
  }
  if (ch === "[") {
    const close = sql.indexOf("]", i + 1);
    return close === -1 ? sql.length : close + 1;
  }
  return undefined;
}

function isTriggerHeaderWords(words: readonly string[]): boolean {
  return words[0] === "CREATE" && words[1] === "TRIGGER";
}

interface StatementScanState {
  parenDepth: number;
  blockDepth: number;
  headerWords: string[];
  sawTriggerBegin: boolean;
  triggerBeginIndex: number;
  sawTriggerEnd: boolean;
  hasTrailingTokensAfterEnd: boolean;
  hasOuterSemicolon: boolean;
}

function createScanState(): StatementScanState {
  return {
    parenDepth: 0,
    blockDepth: 0,
    headerWords: [],
    sawTriggerBegin: false,
    triggerBeginIndex: -1,
    sawTriggerEnd: false,
    hasTrailingTokensAfterEnd: false,
    hasOuterSemicolon: false,
  };
}

function handleScannedWord(
  state: StatementScanState,
  word: string,
  wordIndex: number,
): void {
  if (state.sawTriggerEnd) {
    state.hasTrailingTokensAfterEnd = true;
    return;
  }
  if (state.headerWords.length < 3 && state.parenDepth === 0) {
    state.headerWords.push(word);
  }
  if (!isTriggerHeaderWords(state.headerWords) || state.parenDepth > 0) {
    return;
  }
  if (word === "BEGIN") {
    if (!state.sawTriggerBegin) {
      state.triggerBeginIndex = wordIndex;
    }
    state.sawTriggerBegin = true;
    state.blockDepth++;
  } else if (word === "CASE" && state.blockDepth > 0) {
    state.blockDepth++;
  } else if (word === "END" && state.blockDepth > 0) {
    state.blockDepth--;
    if (state.blockDepth === 0) {
      state.sawTriggerEnd = true;
    }
  }
}

/**
 * Split SQLite DDL into individual statements while respecting quoted literals,
 * quoted identifiers, SQL comments, and `CREATE TRIGGER ... BEGIN ... END;`
 * (only tracking `BEGIN`/`CASE`/`END` at top-level trigger scope so unquoted
 * column names like `begin` inside `CREATE TABLE (...)` never swallow `;`).
 */
export function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let start = 0;
  let state = createScanState();
  let i = 0;

  while (i < sql.length) {
    const skipped = advanceQuotedOrComment(sql, i);
    if (skipped !== undefined) {
      i = skipped;
      continue;
    }

    const ch = sql[i];
    if (isWordChar(ch)) {
      let j = i + 1;
      while (j < sql.length && isWordChar(sql[j])) j++;
      handleScannedWord(state, sql.slice(i, j).toUpperCase(), i);
      i = j;
      continue;
    }

    if (ch === "(") {
      state.parenDepth++;
    } else if (ch === ")" && state.parenDepth > 0) {
      state.parenDepth--;
    } else if (ch === ";" && state.blockDepth === 0) {
      const stmt = sql.slice(start, i).trim();
      if (stmt.length > 0) statements.push(stmt);
      start = i + 1;
      state = createScanState();
    }
    i++;
  }

  const tail = sql.slice(start).trim();
  if (tail.length > 0) statements.push(tail);
  return statements;
}

function scanSingleStatementStructure(stmt: string): StatementScanState {
  const state = createScanState();
  let i = 0;
  while (i < stmt.length) {
    const skipped = advanceQuotedOrComment(stmt, i);
    if (skipped !== undefined) {
      i = skipped;
      continue;
    }
    const ch = stmt[i];
    if (isWordChar(ch)) {
      let j = i + 1;
      while (j < stmt.length && isWordChar(stmt[j])) j++;
      handleScannedWord(state, stmt.slice(i, j).toUpperCase(), i);
      i = j;
      continue;
    }
    if (ch === "(") {
      if (state.sawTriggerEnd) state.hasTrailingTokensAfterEnd = true;
      state.parenDepth++;
    } else if (ch === ")" && state.parenDepth > 0) {
      state.parenDepth--;
    } else if (ch === ";" && state.blockDepth === 0) {
      state.hasOuterSemicolon = true;
    } else if (state.sawTriggerEnd && ch !== undefined && ch.trim() !== "") {
      state.hasTrailingTokensAfterEnd = true;
    }
    i++;
  }
  return state;
}

const ALLOWED_AUDIT_VTABLE_MODULES = new Set([
  "fts3",
  "fts4",
  "fts5",
  "rtree",
  "rtree_i32",
  "geopoly",
]);

const AUDIT_VTABLE_MODULE_RE =
  /^CREATE\s+VIRTUAL\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:(?:"[^"]*(?:""[^"]*)*"|\[[^\]]*\]|`[^`]*(?:``[^`]*)*`|[A-Za-z_][A-Za-z0-9_$]*)\s*\.\s*)?(?:"[^"]*(?:""[^"]*)*"|\[[^\]]*\]|`[^`]*(?:``[^`]*)*`|[A-Za-z_][A-Za-z0-9_$]*)\s+USING\s+("[^"]*(?:""[^"]*)*"|\[[^\]]*\]|`[^`]*(?:``[^`]*)*`|[A-Za-z_][A-Za-z0-9_$]*)/i;

function validateVirtualTableDdlModule(
  maskedSql: string,
  cleanSql: string,
): void {
  if (!/^CREATE\s+VIRTUAL\s+TABLE\b/i.test(maskedSql)) {
    return;
  }
  const vtMatch = AUDIT_VTABLE_MODULE_RE.exec(cleanSql);
  const modName = vtMatch?.[1]
    ? unquoteIdentifier(vtMatch[1]).toLowerCase()
    : null;
  if (modName === null || !ALLOWED_AUDIT_VTABLE_MODULES.has(modName)) {
    throw new ValidationError(
      `DDL validation failed: virtual table module '${modName ?? "unknown"}' is not permitted during restore`,
    );
  }
}

function validateTriggerBlockStructure(
  cleanSql: string,
  structure: ReturnType<typeof scanSingleStatementStructure>,
): void {
  if (!TRIGGER_STATEMENT_RE.test(cleanSql)) {
    return;
  }
  if (
    !structure.sawTriggerBegin ||
    !structure.sawTriggerEnd ||
    structure.blockDepth !== 0 ||
    structure.hasTrailingTokensAfterEnd
  ) {
    throw new ValidationError(
      "DDL validation failed: malformed trigger BEGIN...END block",
    );
  }
  const triggerHeader =
    structure.triggerBeginIndex === -1
      ? cleanSql
      : cleanSql.slice(0, structure.triggerBeginIndex);
  if (TRIGGER_QUALIFIED_TARGET_RE.test(triggerHeader)) {
    throw new ValidationError(
      "DDL validation failed: trigger attempts to target a specific database",
    );
  }
}

function extractParenGroup(sql: string, openIdx: number): { inner: string; endIdx: number } | null {
  if (sql[openIdx] !== "(") return null;
  let depth = 0;
  for (let i = openIdx; i < sql.length; i++) {
    const skipped = advanceQuotedOrComment(sql, i);
    if (skipped !== undefined) {
      i = skipped - 1;
      continue;
    }
    if (sql[i] === "(") depth++;
    else if (sql[i] === ")") {
      depth--;
      if (depth === 0) {
        return { inner: sql.slice(openIdx + 1, i), endIdx: i };
      }
    }
  }
  return null;
}

function validateCheckAndDefaultExpressions(maskedSql: string): void {
  const kwRe = /\b(CHECK|DEFAULT)\s*\(/gi;
  let match: RegExpExecArray | null;
  while ((match = kwRe.exec(maskedSql)) !== null) {
    const openIdx = match.index + match[0].length - 1;
    const group = extractParenGroup(maskedSql, openIdx);
    if (!group) {
      throw new ValidationError("DDL validation failed: unbalanced parentheses in constraint");
    }
    const innerTrimmed = group.inner.trim();
    if (match[1]?.toUpperCase() === "DEFAULT") {
      const upper = innerTrimmed.toUpperCase();
      if (SAFE_DEFAULT_KEYWORDS.has(upper) || /^[+-]?\d+(?:\.\d+)?$/.test(innerTrimmed)) {
        continue;
      }
      if (
        QUOTED_OR_UNQUOTED_FN_CALL_RE.test(innerTrimmed) ||
        FORBIDDEN_CONSTRAINT_KEYWORD_RE.test(innerTrimmed)
      ) {
        throw new ValidationError(
          "DDL validation failed: function calls or subqueries are not allowed in DEFAULT",
        );
      }
    } else if (
      QUOTED_OR_UNQUOTED_FN_CALL_RE.test(innerTrimmed) ||
      FORBIDDEN_CONSTRAINT_KEYWORD_RE.test(innerTrimmed)
    ) {
      throw new ValidationError(
        "DDL validation failed: function calls or subqueries are not allowed in CHECK",
      );
    }
  }
}

function validateCreateIndexColumns(maskedSql: string): void {
  if (!INDEX_STATEMENT_RE.test(maskedSql)) return;
  const onMatch =
    /\bON(?:\s+|(?=["`[]))(?:"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|[^\s(]+)\s*\(/i.exec(
      maskedSql,
    );
  if (onMatch === null) {
    throw new ValidationError("DDL validation failed: malformed CREATE INDEX target");
  }
  const openIdx = onMatch.index + onMatch[0].length - 1;
  const group = extractParenGroup(maskedSql, openIdx);
  if (!group) {
    throw new ValidationError("DDL validation failed: malformed index column list");
  }
  const trailing = maskedSql.slice(group.endIdx + 1).trim();
  if (trailing.length > 0) {
    if (!/^WHERE\b/i.test(trailing)) {
      throw new ValidationError("DDL validation failed: unexpected trailing tokens in CREATE INDEX");
    }
    if (
      QUOTED_OR_UNQUOTED_FN_CALL_RE.test(trailing) ||
      FORBIDDEN_CONSTRAINT_KEYWORD_RE.test(trailing)
    ) {
      throw new ValidationError("DDL validation failed: unsafe expression in partial index WHERE");
    }
  }
  const items = group.inner.split(",");
  const colSpecRe =
    /^\s*(?:"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|[A-Za-z_][A-Za-z0-9_$]*)(?:\s+COLLATE\s+[A-Za-z_][A-Za-z0-9_$]*)?(?:\s+(?:ASC|DESC))?\s*$/i;
  for (const item of items) {
    if (!colSpecRe.test(item)) {
      throw new ValidationError("DDL validation failed: expression indexes are not permitted");
    }
  }
}

function validateCreateTableGuards(maskedSql: string): void {
  if (!TABLE_STATEMENT_RE.test(maskedSql)) return;
  if (CTAS_TABLE_RE.test(maskedSql) || SUBQUERY_SELECT_RE.test(maskedSql)) {
    throw new ValidationError("DDL validation failed: CTAS and subqueries are not permitted");
  }
  if (GENERATED_COLUMN_RE.test(maskedSql) || COLUMN_AS_EXPR_RE.test(maskedSql)) {
    throw new ValidationError("DDL validation failed: generated columns are not permitted");
  }
  validateCheckAndDefaultExpressions(maskedSql);
}

/**
 * Validate DDL to prevent execution of unauthorized or destructive statements
 * during restore operations from tampered backups.
 */
export function validateDdl(sql: string): void {
  const parts = splitSqlStatements(sql).filter(
    (s) => stripSqlComments(s).trim().length > 0,
  );
  if (parts.length !== 1) {
    throw new ValidationError(
      "DDL validation failed: multiple statements are not allowed",
    );
  }

  const singleStmt = parts[0] ?? "";
  const rawScan = scanSqlStringLiterals(singleStmt);
  if (rawScan.hasUnterminatedQuote) {
    throw new ValidationError(
      "DDL validation failed: unterminated quote or identifier",
    );
  }
  const cleanSql = stripSqlComments(singleStmt).trim();
  const { masked: maskedSql, hasUnterminatedQuote } =
    scanSqlStringLiterals(cleanSql);
  if (hasUnterminatedQuote) {
    throw new ValidationError(
      "DDL validation failed: unterminated quote or identifier",
    );
  }

  // Strict allowlist: only CREATE TABLE/INDEX/VIEW/TRIGGER statements may run (no TEMP/TEMPORARY)
  const unquotedFnSql = maskedSql
    .replace(/"((?:""|[^"])*)"/g, (_m, inner: string) => ` ${inner.replace(/""/g, '"')} `)
    .replace(/`((?:``|[^`])*)`/g, (_m, inner: string) => ` ${inner.replace(/``/g, "`")} `)
    .replace(/\[([^\]]*)\]/g, (_m, inner: string) => ` ${inner} `);
  const isUnauthorized =
    !ALLOWED_DDL_START_RE.test(maskedSql) ||
    FORBIDDEN_DDL_COMMAND_RE.test(maskedSql) ||
    FORBIDDEN_DDL_FUNCTION_RE.test(maskedSql) ||
    FORBIDDEN_DDL_FUNCTION_RE.test(unquotedFnSql) ||
    MUTATING_SPATIALITE_FN_PATTERN.test(maskedSql) ||
    MUTATING_SPATIALITE_FN_PATTERN.test(unquotedFnSql);
  if (isUnauthorized) {
    throw new ValidationError("DDL validation failed: unauthorized command or function call");
  }

  validateVirtualTableDdlModule(maskedSql, cleanSql);
  validateCreateTableGuards(maskedSql);
  validateCreateIndexColumns(maskedSql);

  const structure = scanSingleStatementStructure(cleanSql);
  if (structure.hasOuterSemicolon) {
    throw new ValidationError(
      "DDL validation failed: multiple statements are not allowed",
    );
  }

  // Reject explicit cross-schema object creation (e.g. CREATE TABLE other.t)
  if (SCHEMA_QUALIFIED_OBJECT_RE.test(cleanSql)) {
    throw new ValidationError(
      `DDL validation failed: statement attempts to target a specific database`,
    );
  }

  validateTriggerBlockStructure(cleanSql, structure);
}
