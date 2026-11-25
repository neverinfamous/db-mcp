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

const FORBIDDEN_DDL_COMMAND_RE = /\b(?:ATTACH|DETACH|PRAGMA)\b/i;
const FORBIDDEN_LOAD_EXT_RE = /\bLOAD_EXTENSION\s*\(/i;
const FORBIDDEN_TRIGGER_TARGET_RE =
  /\bON\s+(?:["'`[]?(?:MAIN|TEMP)["'`\]]?\s*\.)/i;

/**
 * Validate DDL to prevent execution of unauthorized or destructive statements
 * during restore operations from tampered backups.
 */
export function validateDdl(sql: string): void {
  const cleanSql = stripSqlComments(sql);
  // Reject potentially destructive or unauthorized statements
  if (
    FORBIDDEN_DDL_COMMAND_RE.test(cleanSql) ||
    FORBIDDEN_LOAD_EXT_RE.test(cleanSql)
  ) {
    throw new ValidationError(
      `DDL validation failed: unauthorized command or function call`,
    );
  }

  // Ensure triggers do not attempt to target other databases explicitly
  if (FORBIDDEN_TRIGGER_TARGET_RE.test(cleanSql)) {
    throw new ValidationError(
      `DDL validation failed: trigger attempts to target a specific database`,
    );
  }
}
