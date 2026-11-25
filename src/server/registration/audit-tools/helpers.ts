import { ValidationError } from "../../../utils/errors/classes.js";
import { stripSqlComments } from "../../../adapters/sqlite-helpers.js";
import { getAuthContext } from "../../../auth/auth-context.js";
import { scopesGrantToolAccess } from "../../../auth/scopes/enforcement.js";
import { InsufficientScopeError } from "../../../auth/errors.js";

/** Standard MCP JSON tool response shape for audit backup tools. */
export interface AuditToolJsonResponse {
  [key: string]: unknown;
  content: { type: "text"; text: string }[];
  isError?: boolean;
  structuredContent: Record<string, unknown>;
}

/** Enforce admin/full scope for audit backup tools. */
export function assertAuditToolScope(toolName: string): void {
  const authCtx = getAuthContext();
  if (authCtx && !scopesGrantToolAccess(authCtx.scopes, toolName)) {
    throw new InsufficientScopeError(["admin", "full"], authCtx.scopes);
  }
}

/** Build a structured MCP error response for audit tools. */
export function formatAuditToolError(
  errRes: Record<string, unknown>,
): AuditToolJsonResponse {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(errRes, null, 2),
      },
    ],
    isError: true,
    structuredContent: { ...errRes },
  };
}

/** Build a structured MCP success response for audit tools. */
export function formatAuditToolSuccess(
  payload: Record<string, unknown>,
  textOverride?: string,
): AuditToolJsonResponse {
  return {
    content: [
      {
        type: "text",
        text: textOverride ?? JSON.stringify(payload, null, 2),
      },
    ],
    structuredContent: payload,
  };
}

/**
 * Force redaction of SQL string literals to prevent secret exposure
 * in audit logs and backups, regardless of operator configuration.
 */
export function redactSqlLiterals(text: string): string {
  return text.replace(/'(?:''|[^'])*'/g, "'***'");
}

const ALLOWED_DDL_START_RE =
  /^CREATE\s+(?:(?:TEMP(?:ORARY)?\s+)?(?:TABLE|VIEW|TRIGGER)|(?:UNIQUE\s+)?INDEX|VIRTUAL\s+TABLE)\b/i;
const FORBIDDEN_DDL_COMMAND_RE = /\b(?:ATTACH|DETACH|PRAGMA)\b/i;
const FORBIDDEN_LOAD_EXT_RE = /\bLOAD_EXTENSION\s*\(/i;
const TRIGGER_STATEMENT_RE = /^CREATE\s+(?:TEMP(?:ORARY)?\s+)?TRIGGER\b/i;
const SCHEMA_QUALIFIED_OBJECT_RE =
  /^CREATE\s+(?:(?:TEMP(?:ORARY)?\s+)?(?:TABLE|VIEW|TRIGGER)|(?:UNIQUE\s+)?INDEX|VIRTUAL\s+TABLE)\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|[A-Za-z_][A-Za-z0-9_]*)\s*\./i;
const TRIGGER_QUALIFIED_TARGET_RE =
  /\bON\s+(?:"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|[A-Za-z_][A-Za-z0-9_]*)\s*\./i;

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

/**
 * Split SQLite DDL into individual statements while respecting quoted literals,
 * quoted identifiers, SQL comments, and `CREATE TRIGGER ... BEGIN ... END;`
 * (including nested `CASE ... END` blocks).
 */
export function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let start = 0;
  let blockDepth = 0;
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
      const word = sql.slice(i, j).toUpperCase();
      if (word === "BEGIN" || word === "CASE") {
        blockDepth++;
      } else if (word === "END" && blockDepth > 0) {
        blockDepth--;
      }
      i = j;
      continue;
    }

    if (ch === ";" && blockDepth === 0) {
      const stmt = sql.slice(start, i).trim();
      if (stmt.length > 0) statements.push(stmt);
      start = i + 1;
    }
    i++;
  }

  const tail = sql.slice(start).trim();
  if (tail.length > 0) statements.push(tail);
  return statements;
}

/**
 * Validate DDL to prevent execution of unauthorized or destructive statements
 * during restore operations from tampered backups.
 */
export function validateDdl(sql: string): void {
  const cleanSql = stripSqlComments(sql).trim();
  const maskedSql = redactSqlLiterals(cleanSql);

  // Strict allowlist: only CREATE TABLE/INDEX/VIEW/TRIGGER statements may run
  if (
    !ALLOWED_DDL_START_RE.test(maskedSql) ||
    FORBIDDEN_DDL_COMMAND_RE.test(maskedSql) ||
    FORBIDDEN_LOAD_EXT_RE.test(maskedSql)
  ) {
    throw new ValidationError(
      `DDL validation failed: unauthorized command or function call`,
    );
  }

  // Reject explicit cross-schema object creation (e.g. CREATE TABLE other.t)
  if (SCHEMA_QUALIFIED_OBJECT_RE.test(maskedSql)) {
    throw new ValidationError(
      `DDL validation failed: statement attempts to target a specific database`,
    );
  }

  // Ensure triggers do not attempt to target another database explicitly
  if (TRIGGER_STATEMENT_RE.test(maskedSql)) {
    const beginIdx = maskedSql.search(/\bBEGIN\b/i);
    const triggerHeader =
      beginIdx === -1 ? maskedSql : maskedSql.slice(0, beginIdx);
    if (TRIGGER_QUALIFIED_TARGET_RE.test(triggerHeader)) {
      throw new ValidationError(
        `DDL validation failed: trigger attempts to target a specific database`,
      );
    }
  }
}
