import { ValidationError } from "../../../utils/errors/classes.js";
import { stripSqlComments } from "../../../utils/sql-comments.js";
import { scanSqlStringLiterals } from "../../../utils/redaction.js";
import { unquoteIdentifier } from "../../../utils/index.js";
import {
  FORBIDDEN_DDL_FUNCTION_RE,
  MUTATING_SPATIALITE_FN_PATTERN,
} from "../../../adapters/query-validation-constants.js";
import {
  extractParenGroup,
  readDdlToken,
  scanSingleStatementStructure,
  splitSqlStatements,
  splitTopLevelComma,
  type StatementScanState,
} from "./ddl-scanner.js";

export { splitSqlStatements };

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

const SAFE_DEFAULT_DATETIME_FNS = new Set([
  "STRFTIME",
  "DATETIME",
  "DATE",
  "TIME",
  "UNIXEPOCH",
  "JULIANDAY",
]);

function isSafeDefaultDateTimeCall(expr: string): boolean {
  const fnToken = readDdlToken(expr, 0);
  if (!fnToken || !SAFE_DEFAULT_DATETIME_FNS.has(fnToken.upper)) {
    return false;
  }
  let pos = fnToken.nextPos;
  while (pos < expr.length && /\s/.test(expr[pos] ?? "")) pos++;
  if (expr[pos] !== "(") return false;
  const group = extractParenGroup(expr, pos);
  if (!group || expr.slice(group.endIdx + 1).trim() !== "") {
    return false;
  }
  const inner = group.inner.trim();
  if (inner === "") return true;
  return splitTopLevelComma(inner).every((arg) => {
    const trimmed = arg.trim();
    return (
      trimmed === "'***'" ||
      /^[+-]?\d+(?:\.\d+)?$/.test(trimmed) ||
      SAFE_DEFAULT_KEYWORDS.has(trimmed.toUpperCase())
    );
  });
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
  structure: StatementScanState,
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

function findCreateIndexParenPos(maskedSql: string): number {
  let tok = readDdlToken(maskedSql, 0);
  if (tok?.upper !== "CREATE") {
    throw new ValidationError("DDL validation failed: malformed CREATE INDEX target");
  }
  tok = readDdlToken(maskedSql, tok.nextPos);
  if (tok?.upper === "UNIQUE") tok = readDdlToken(maskedSql, tok.nextPos);
  if (tok?.upper !== "INDEX") {
    throw new ValidationError("DDL validation failed: malformed CREATE INDEX target");
  }
  tok = readDdlToken(maskedSql, tok.nextPos);
  if (tok?.upper === "IF") {
    const tNot = readDdlToken(maskedSql, tok.nextPos);
    const tExists = tNot ? readDdlToken(maskedSql, tNot.nextPos) : null;
    if (tNot?.upper !== "NOT" || tExists?.upper !== "EXISTS") {
      throw new ValidationError("DDL validation failed: malformed CREATE INDEX target");
    }
    tok = readDdlToken(maskedSql, tExists.nextPos);
  }
  if (!tok) throw new ValidationError("DDL validation failed: malformed CREATE INDEX target");
  let next = readDdlToken(maskedSql, tok.nextPos);
  if (next?.text === ".") {
    const obj = readDdlToken(maskedSql, next.nextPos);
    if (!obj) throw new ValidationError("DDL validation failed: malformed CREATE INDEX target");
    next = readDdlToken(maskedSql, obj.nextPos);
  }
  if (next?.upper !== "ON") {
    throw new ValidationError("DDL validation failed: malformed CREATE INDEX target");
  }
  const tbl = readDdlToken(maskedSql, next.nextPos);
  if (!tbl) throw new ValidationError("DDL validation failed: malformed CREATE INDEX target");
  let pos = tbl.nextPos;
  while (pos < maskedSql.length && /\s/.test(maskedSql[pos] ?? "")) pos++;
  if (maskedSql[pos] !== "(") {
    throw new ValidationError("DDL validation failed: malformed CREATE INDEX target");
  }
  return pos;
}

function validateCreateIndexColumns(maskedSql: string): void {
  if (!INDEX_STATEMENT_RE.test(maskedSql)) return;
  const openIdx = findCreateIndexParenPos(maskedSql);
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
  const items = splitTopLevelComma(group.inner);
  const colSpecRe =
    /^\s*(?:"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|[A-Za-z_][A-Za-z0-9_$]*)(?:\s+COLLATE\s+[A-Za-z_][A-Za-z0-9_$]*)?(?:\s+(?:ASC|DESC))?\s*$/i;
  for (const item of items) {
    if (!colSpecRe.test(item)) {
      throw new ValidationError("DDL validation failed: expression indexes are not permitted");
    }
  }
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
      if (
        SAFE_DEFAULT_KEYWORDS.has(upper) ||
        /^[+-]?\d+(?:\.\d+)?$/.test(innerTrimmed) ||
        isSafeDefaultDateTimeCall(innerTrimmed)
      ) {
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
