/**
 * Error Response Type and Formatting Utilities
 *
 * Converts errors (typed or untyped) into structured ErrorResponse objects.
 * Harmonized standard: combines rich ErrorResponse (db-mcp), Zod path
 * extraction (memory-journal-mcp), and ErrorContext (postgres-mcp).
 */

import { isUint8Array } from "node:util/types";
import { ErrorCategory, type ErrorResponse } from "./categories.js";
export type { ErrorResponse };
import { DbMcpError } from "./base.js";
import { findSuggestion } from "./suggestions.js";
import { getErrnoCode, isRecord } from "../type-guards.js";
import { SENSITIVE_KEY_REGEX } from "../redaction.js";

const URL_CREDENTIAL_RE =
  /(?<![a-zA-Z0-9+.-])([a-zA-Z0-9+.-]{1,32}:\/\/[^:\s/@]*:)[^@\s]+(@)/g;
const UNC_PATH_RE = /\\\\[a-zA-Z0-9._-]+\\[^\s\r\n:*?"<>|',;)}\]]+/g;
const WIN_PATH_RE =
  /[a-zA-Z]:\\(?:[^\r\n:*?"<>|\\]+\\)*[^\s\r\n:*?"<>|',;)}\]]*/g;
const URI_OR_POSIX_PATH_RE =
  /(?<![a-zA-Z0-9_])(?:(?:file|sqlite):[^:\s]*|\/(?![\s'"])[^/\s:'"]+\/[^:\s'",;)}\]]*)/g;
const QUERY_PARAM_SECRET_RE = /([?&](?:password|secret|key|token)=)[^&\s]+/gi;
const TOKEN_CREDENTIAL_RE =
  /(?:Bearer\s+[^\s'",;)}\]]+|(?:ghp|gho|ghu|ghs)_[A-Za-z0-9_]{6,}|xox[bps]-[^\s'",;)}\]]+|sk-(?:ant-api[A-Za-z0-9_-]+|[A-Za-z0-9_-]{8,})|(?:sk|rk)_live_[A-Za-z0-9_]{6,}|SG\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|npm_[A-Za-z0-9]{30,}|dpl_[A-Za-z0-9]{30,}|hvs\.[A-Za-z0-9_-]+|AKIA[0-9A-Z]{8,}|AWS_SECRET_ACCESS_KEY=[^\s'",;)}\]]+)/gi;
const KV_CREDENTIAL_RE =
  /(?<!unrecognized\s)["']?(password|passwd|secret|passphrase|credential|authorization|cipher[_-]?key|hexkey|(?:hex)?rekey|(?:api|private|encryption|auth)[_-]?key|database[_-]?url|AZURE_[A-Z_]*|key|token)["']?\s*[=:]\s*(?:"[^"\r\n]*(?:"|(?=[\r\n])|$)|'[^'\r\n]*(?:'|(?=[\r\n])|$)|[^"'\s,;}\]]+)/gi;

/**
 * Sanitize error messages to prevent leaking physical paths or credentials
 */
export function sanitizeErrorMessage(msg: string): string {
  if (!msg || typeof msg !== "string") return msg;

  let out = msg;
  if (out.includes("://")) {
    out = out.replace(URL_CREDENTIAL_RE, "$1<redacted_credential>$2");
  }
  if (out.includes("\\\\")) {
    out = out.replace(UNC_PATH_RE, "<redacted_path>");
  }
  if (out.includes(":\\")) {
    out = out.replace(WIN_PATH_RE, "<redacted_path>");
  }
  if (out.includes("/") || out.includes("file:") || out.includes("sqlite:")) {
    out = out.replace(URI_OR_POSIX_PATH_RE, "<redacted_path>");
  }
  if (out.includes("=") && (out.includes("?") || out.includes("&"))) {
    out = out.replace(QUERY_PARAM_SECRET_RE, "$1<redacted_credential>");
  }
  if (out.length >= 7) {
    out = out.replace(TOKEN_CREDENTIAL_RE, "<redacted_credential>");
  }
  if (out.includes("=") || out.includes(":")) {
    out = out.replace(KV_CREDENTIAL_RE, "$1=<redacted_credential>");
  }
  return out;
}

function sanitizeDetailsValue(
  value: unknown,
  seen: WeakSet<object>,
  depth = 0,
  budget: { remaining: number } = { remaining: 10_000 },
): unknown {
  if (budget.remaining <= 0) {
    return "[REDACTED_BUDGET]";
  }
  budget.remaining -= 1;
  if (typeof value === "string") {
    return sanitizeErrorMessage(value);
  }
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (isUint8Array(value)) {
    return `[Uint8Array(${String(value.byteLength)} bytes)]`;
  }
  if (depth >= 8) {
    return "[REDACTED_DEPTH]";
  }
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const outArr: unknown[] = [];
      for (const item of value) {
        if (budget.remaining <= 0) {
          outArr.push("[REDACTED_BUDGET]");
          break;
        }
        outArr.push(sanitizeDetailsValue(item, seen, depth + 1, budget));
      }
      return outArr;
    }
    const out: Record<string, unknown> = {};
    for (const k in value) {
      if (!Object.hasOwn(value, k)) continue;
      if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
      const v: unknown = Reflect.get(value, k);
      if (budget.remaining <= 0) {
        out["__truncated__"] = "[REDACTED_BUDGET]";
        break;
      }
      if (SENSITIVE_KEY_REGEX.test(k) && v !== undefined && v !== null) {
        budget.remaining--;
        out[k] = "<redacted_credential>";
      } else {
        out[k] = sanitizeDetailsValue(v, seen, depth + 1, budget);
      }
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

// =============================================================================
// ErrorContext — optional tool context for richer error messages
// =============================================================================

/**
 * Context about the operation that triggered the error.
 * Adapted from postgres-mcp's ErrorContext pattern for contextual
 * error intelligence.
 */
export interface ErrorContext {
  /** Tool name that triggered the error */
  tool?: string;
  /** SQL statement that was being executed */
  sql?: string;
  /** Target table name */
  table?: string;
  /** Target index name */
  index?: string;
  /** Target database/schema */
  database?: string;
  /** Generic target identifier */
  target?: string;
}

// =============================================================================
// Default category → code mapping
// =============================================================================

/**
 * Default error codes by category (used when error is not a DbMcpError)
 */
const CATEGORY_DEFAULT_CODES: Record<ErrorCategory, string> = {
  [ErrorCategory.VALIDATION]: "VALIDATION_ERROR",
  [ErrorCategory.CONNECTION]: "CONNECTION_ERROR",
  [ErrorCategory.QUERY]: "QUERY_ERROR",
  [ErrorCategory.PERMISSION]: "PERMISSION_ERROR",
  [ErrorCategory.CONFIGURATION]: "CONFIG_ERROR",
  [ErrorCategory.RESOURCE]: "RESOURCE_ERROR",
  [ErrorCategory.AUTHENTICATION]: "AUTHENTICATION_ERROR",
  [ErrorCategory.AUTHORIZATION]: "AUTHORIZATION_ERROR",
  [ErrorCategory.INTERNAL]: "UNKNOWN_ERROR",
  [ErrorCategory.TIMEOUT]: "TIMEOUT_ERROR",
  [ErrorCategory.RATE_LIMIT]: "RATE_LIMIT_ERROR",
  [ErrorCategory.CONFLICT]: "CONFLICT_ERROR",
};

// =============================================================================
// Zod Error Formatting
// =============================================================================

/**
 * Extract human-readable messages from a ZodError with path information.
 * Adapted from memory-journal-mcp pattern for clear validation feedback.
 *
 * Duck-typed to avoid importing zod in this shared module —
 * detects ZodError via `.issues` array presence.
 */
function formatZodError(error: Error): string | null {
  if (!("issues" in error) || !Array.isArray(error.issues)) {
    return null;
  }

  const issues: unknown[] = error.issues;

  const maxIssues = 3;
  const formatted = issues
    .slice(0, maxIssues)
    .map((issue) => {
      const path = isRecord(issue) ? issue["path"] : undefined;
      const message = isRecord(issue) ? issue["message"] : undefined;
      const pathStr =
        Array.isArray(path) && path.length > 0
          ? `${path.join(".")}: `
          : "";
      return `${pathStr}${typeof message === "string" ? message : "Unknown validation error"}`;
    })
    .join("; ");
    
  if (issues.length > maxIssues) {
    return `${formatted}; ...and ${issues.length - maxIssues} more issues`;
  }
  
  return formatted;
}

// =============================================================================
// Primary Formatter
// =============================================================================

function mapErrnoToCategoryCode(
  errnoCode: string | undefined,
  defaultCategory: ErrorCategory,
  defaultCode: string,
): { category: ErrorCategory; code: string } {
  if (errnoCode === "EACCES" || errnoCode === "EPERM") {
    return { category: ErrorCategory.PERMISSION, code: "PERMISSION_DENIED" };
  }
  if (errnoCode === "ENOENT") {
    return { category: ErrorCategory.VALIDATION, code: "NOT_FOUND" };
  }
  if (errnoCode === "EISDIR") {
    return { category: ErrorCategory.VALIDATION, code: "IS_DIRECTORY" };
  }
  if (errnoCode === "EBUSY") {
    return { category: ErrorCategory.CONFLICT, code: "RESOURCE_BUSY" };
  }
  return { category: defaultCategory, code: defaultCode };
}

function formatStandardError(error: Error): ErrorResponse {
  const zodMessage = formatZodError(error);
  if (zodMessage !== null) {
    return {
      success: false,
      error: sanitizeErrorMessage(zodMessage),
      code: "VALIDATION_ERROR",
      category: ErrorCategory.VALIDATION,
      suggestion:
        findSuggestion(zodMessage)?.suggestion ??
        "Check parameter names, types, and required fields against the tool schema.",
      recoverable: false,
      details: undefined,
    };
  }
  const match = findSuggestion(error.message);
  const defaultCategory = match?.category ?? ErrorCategory.INTERNAL;
  const defaultCode = match?.code ?? CATEGORY_DEFAULT_CODES[defaultCategory];
  const resolved = match
    ? { category: defaultCategory, code: defaultCode }
    : mapErrnoToCategoryCode(getErrnoCode(error), defaultCategory, defaultCode);
  return {
    success: false,
    error: sanitizeErrorMessage(error.message),
    code: resolved.code,
    category: resolved.category,
    suggestion: match?.suggestion,
    recoverable: false,
    details: undefined,
  };
}

/**
 * Format any caught error into a structured handler error response.
 *
 * Handles:
 * 1. `DbMcpError` — converts via `.toResponse()`
 * 2. `ZodError` — extracts path + message for clear validation feedback
 * 3. `Error` — maps message to suggestion via regex patterns
 * 4. Non-Error values — stringified with INTERNAL category
 *
 * Use as the single catch block for all tool handlers:
 *
 * ```typescript
 * handler: async (params: unknown, _context: RequestContext) => {
 *   try {
 *     const parsed = Schema.parse(params);
 *     // ... domain logic ...
 *     return { success: true, ... };
 *   } catch (err) {
 *     return formatHandlerError(err);
 *   }
 * }
 * ```
 *
 * @param error - The caught error value
 */
export function formatHandlerError(error: unknown): ErrorResponse {
  if (error instanceof DbMcpError) {
    const res = error.toResponse();
    res.error = sanitizeErrorMessage(res.error);
    if (res.suggestion !== undefined) {
      res.suggestion = sanitizeErrorMessage(res.suggestion);
    }
    if (res.details !== undefined) {
      const sanitized = sanitizeDetailsValue(res.details, new WeakSet());
      res.details = isRecord(sanitized) ? sanitized : undefined;
    }
    return res;
  }

  if (error instanceof Error) {
    return formatStandardError(error);
  }

  return {
    success: false,
    error: sanitizeErrorMessage(String(error)),
    code: "UNKNOWN_ERROR",
    category: ErrorCategory.INTERNAL,
    suggestion: undefined,
    recoverable: false,
    details: undefined,
  };
}

/**
 * @deprecated Use `formatHandlerError` instead.
 * Kept for backward compatibility during migration.
 */
export const formatHandlerErrorResponse = formatHandlerError;

// =============================================================================
// Utilities
// =============================================================================

/**
 * Wrap an error with enhanced diagnostics
 */
export function wrapError(
  error: unknown,
  defaultCode = "UNKNOWN_ERROR",
  defaultCategory = ErrorCategory.INTERNAL,
): DbMcpError {
  if (error instanceof DbMcpError) {
    return error;
  }

  const message = error instanceof Error ? error.message : String(error);
  const match = findSuggestion(message);

  return new DbMcpError(
    message,
    defaultCode,
    match?.category ?? defaultCategory,
    {
      suggestion: match?.suggestion,
      cause: error instanceof Error ? error : undefined,
      recoverable: false,
    },
  );
}

/**
 * Check if an error is a DbMcpError
 */
export function isDbMcpError(error: unknown): error is DbMcpError {
  return error instanceof DbMcpError;
}
