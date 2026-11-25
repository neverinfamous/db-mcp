import { ValidationError } from "../../../utils/errors/classes.js";
import { stripSqlComments } from "../../../adapters/sqlite-helpers.js";
import { getAuthContext } from "../../../auth/auth-context.js";
import { scopesGrantToolAccess } from "../../../auth/scopes/enforcement.js";
import { InsufficientScopeError } from "../../../auth/errors.js";
import { isRecord } from "../../../utils/type-guards.js";
import { redactString } from "../../../utils/redaction.js";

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

function findClosingDoubledQuote(
  text: string,
  start: number,
  quote: string,
): number {
  let j = start + 1;
  while (j < text.length) {
    if (text[j] === quote) {
      if (text[j + 1] === quote) {
        j += 2;
        continue;
      }
      return j;
    }
    j++;
  }
  return -1;
}

function scanSqlStringLiterals(text: string): {
  masked: string;
  hasUnterminatedQuote: boolean;
} {
  let out = "";
  let i = 0;
  let hasUnterminatedQuote = false;

  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];

    if (ch === "-" && next === "-") {
      const nl = text.indexOf("\n", i + 2);
      const end = nl === -1 ? text.length : nl + 1;
      out += text.slice(i, end);
      i = end;
      continue;
    }

    if (ch === "/" && next === "*") {
      const close = text.indexOf("*/", i + 2);
      if (close === -1) {
        hasUnterminatedQuote = true;
        out += text.slice(i);
        break;
      }
      out += text.slice(i, close + 2);
      i = close + 2;
      continue;
    }

    if (ch === '"' || ch === "`" || ch === "'") {
      const closeIdx = findClosingDoubledQuote(text, i, ch);
      if (closeIdx === -1) {
        hasUnterminatedQuote = true;
        out += text.slice(i);
        break;
      }
      out += ch === "'" ? "'***'" : text.slice(i, closeIdx + 1);
      i = closeIdx + 1;
      continue;
    }

    if (ch === "[") {
      const close = text.indexOf("]", i + 1);
      if (close === -1) {
        hasUnterminatedQuote = true;
        out += text.slice(i);
        break;
      }
      out += text.slice(i, close + 1);
      i = close + 1;
      continue;
    }

    out += ch ?? "";
    i++;
  }

  return { masked: out, hasUnterminatedQuote };
}

/**
 * Force redaction of SQL string literals to prevent secret exposure
 * in audit logs and backups, regardless of operator configuration.
 */
export function redactSqlLiterals(text: string): string {
  return scanSqlStringLiterals(text).masked;
}

/**
 * Recursively redact SQL string literals and credentials in nested payload
 * records/arrays prior to YAML or JSON serialization.
 */
export function redactPayloadStrings(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (depth > 8) {
    if (typeof value === "string") return redactString(redactSqlLiterals(value));
    return typeof value === "object" ? "[REDACTED_DEPTH]" : value;
  }
  if (typeof value === "string") return redactString(redactSqlLiterals(value));
  if (Array.isArray(value)) {
    return value.map((item) => redactPayloadStrings(item, depth + 1));
  }
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      Object.defineProperty(out, k, {
        value: redactPayloadStrings(v, depth + 1),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out;
  }
  return value;
}

const ALLOWED_DDL_START_RE =
  /^CREATE\s+(?:(?:TEMP(?:ORARY)?\s+)?(?:TABLE|VIEW|TRIGGER)|(?:UNIQUE\s+)?INDEX|VIRTUAL\s+TABLE)\b/i;
const FORBIDDEN_DDL_COMMAND_RE = /\b(?:ATTACH|DETACH|PRAGMA)\b/i;
const FORBIDDEN_LOAD_EXT_RE = /(?:\b|["`[])LOAD_EXTENSION["`\]]?\s*\(/i;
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

function isTriggerHeaderWords(words: readonly string[]): boolean {
  return (
    words[0] === "CREATE" &&
    (words[1] === "TRIGGER" ||
      ((words[1] === "TEMP" || words[1] === "TEMPORARY") &&
        words[2] === "TRIGGER"))
  );
}

interface StatementScanState {
  parenDepth: number;
  blockDepth: number;
  headerWords: string[];
  sawTriggerBegin: boolean;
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
    sawTriggerEnd: false,
    hasTrailingTokensAfterEnd: false,
    hasOuterSemicolon: false,
  };
}

function handleScannedWord(state: StatementScanState, word: string): void {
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
 * quoted identifiers, SQL comments, and `CREATE [TEMP] TRIGGER ... BEGIN ... END;`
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
      handleScannedWord(state, sql.slice(i, j).toUpperCase());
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
      handleScannedWord(state, stmt.slice(i, j).toUpperCase());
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
  const cleanSql = stripSqlComments(singleStmt).trim();
  const { masked: maskedSql, hasUnterminatedQuote } =
    scanSqlStringLiterals(cleanSql);
  if (hasUnterminatedQuote) {
    throw new ValidationError(
      "DDL validation failed: unterminated quote or identifier",
    );
  }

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

  const structure = scanSingleStatementStructure(cleanSql);
  if (structure.hasOuterSemicolon) {
    throw new ValidationError(
      "DDL validation failed: multiple statements are not allowed",
    );
  }

  // Reject explicit cross-schema object creation (e.g. CREATE TABLE other.t)
  if (SCHEMA_QUALIFIED_OBJECT_RE.test(maskedSql)) {
    throw new ValidationError(
      `DDL validation failed: statement attempts to target a specific database`,
    );
  }

  // Ensure triggers have balanced BEGIN..END blocks and do not target another database
  if (TRIGGER_STATEMENT_RE.test(maskedSql)) {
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
