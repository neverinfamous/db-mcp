import { isUint8Array } from "node:util/types";
import type { z } from "zod";
import { stripSqlComments } from "../../../utils/sql-comments.js";
import { getAuthContext } from "../../../auth/auth-context.js";
import { scopesGrantToolAccess } from "../../../auth/scopes/enforcement.js";
import { InsufficientScopeError } from "../../../auth/errors.js";
import { isRecord } from "../../../utils/type-guards.js";
import {
  redactBytes,
  redactSqlLiterals,
  redactString,
  SENSITIVE_KEY_REGEX,
} from "../../../utils/redaction.js";
import { sanitizePromptInjection } from "../../../utils/index.js";
import {
  estimateTokens,
  recordPrecomputedTokenEstimate,
} from "../../../utils/tokens.js";
import { injectSecurityWarning } from "../../../utils/security-warning.js";

export { redactSqlLiterals };
export { splitSqlStatements, validateDdl } from "./ddl-validation.js";

/** Standard MCP JSON success response shape for audit backup tools. */
export interface AuditToolSuccessResponse<
  T extends Record<string, unknown> = Record<string, unknown>,
> {
  [key: string]: unknown;
  content: { type: "text"; text: string }[];
  structuredContent: T;
}

/** Standard MCP JSON error response shape for audit backup tools. */
export interface AuditToolErrorResponse {
  [key: string]: unknown;
  content: { type: "text"; text: string }[];
  isError: true;
  structuredContent: Record<string, unknown>;
}

/** Standard MCP JSON tool response shape for audit backup tools. */
export type AuditToolJsonResponse<
  T extends Record<string, unknown> = Record<string, unknown>,
> = AuditToolSuccessResponse<T> | AuditToolErrorResponse;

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
): AuditToolErrorResponse {
  const redacted = redactPayloadStrings(errRes);
  const sanitized = sanitizePromptInjection(redacted);
  const structured =
    typeof sanitized === "object" && sanitized !== null
      ? { ...sanitized }
      : { ...errRes };
  return {
    content: [
      {
        type: "text",
        text: injectSecurityWarning(JSON.stringify(structured, null, 2)),
      },
    ],
    isError: true,
    structuredContent: structured,
  };
}

/** Build a structured MCP success response for audit tools. */
export function formatAuditToolSuccess<T extends Record<string, unknown>>(
  payload: T,
  textOverride?: string,
  precomputedTokens?: number,
): AuditToolSuccessResponse<T> {
  const finalText = injectSecurityWarning(
    textOverride ?? JSON.stringify(payload, null, 2),
  );
  const response: AuditToolSuccessResponse<T> = {
    content: [
      {
        type: "text",
        text: finalText,
      },
    ],
    structuredContent: payload,
  };
  recordPrecomputedTokenEstimate(
    response,
    precomputedTokens ?? estimateTokens(finalText, "json"),
  );
  return response;
}

/**
 * Redact and prompt-sanitize an audit payload, then validate it against its
 * declared Zod output schema so callers receive a soundly typed result.
 */
export function parseSanitizedAuditOutput<T extends Record<string, unknown>>(
  schema: z.ZodType<T>,
  rawPayload: Record<string, unknown>,
): { ok: true; data: T } | { ok: false; error: AuditToolErrorResponse } {
  const redacted = redactPayloadStrings(rawPayload);
  const sanitized = sanitizePromptInjection(redacted);
  const parsed = schema.safeParse(sanitized);
  if (!parsed.success) {
    return {
      ok: false,
      error: formatAuditToolError({
        success: false,
        error: "Sanitized audit output failed schema validation",
        code: "OUTPUT_VALIDATION_ERROR",
        category: "internal",
      }),
    };
  }
  return { ok: true, data: parsed.data };
}

const SQL_PAYLOAD_KEYS = new Set([
  "ddl",
  "data",
  "sql",
  "query",
  "livedefinition",
  "snapshotdefinition",
]);

function scrubPayloadString(value: string, parentKey?: string): string {
  const lowerKey = parentKey?.toLowerCase();
  const isSql =
    (lowerKey !== undefined && SQL_PAYLOAD_KEYS.has(lowerKey)) ||
    /^\s*(?:SELECT|INSERT|UPDATE|DELETE|WITH|CREATE|ALTER|DROP|PRAGMA|EXPLAIN)\b/i.test(
      stripSqlComments(value),
    );
  return redactString(redactSqlLiterals(value, isSql));
}

/**
 * Recursively redact SQL string literals, sensitive key values, and credentials
 * in nested payload records/arrays prior to YAML or JSON serialization.
 */
export function redactPayloadStrings(
  value: unknown,
  depth = 0,
  parentKey?: string,
  seen = new WeakSet(),
  budget: { remaining: number } = { remaining: 50_000 },
): unknown {
  if (budget.remaining <= 0) return "[REDACTED_BUDGET]";
  budget.remaining -= 1;
  if (value === null || value === undefined) return value;
  if (depth > 8) {
    if (typeof value === "string") return scrubPayloadString(value, parentKey);
    if (typeof value === "bigint") return value.toString();
    return typeof value === "object" ? "[REDACTED_DEPTH]" : value;
  }
  if (typeof value === "string") return scrubPayloadString(value, parentKey);
  if (typeof value === "bigint") return value.toString();
  if (isUint8Array(value)) return redactBytes(value);
  if (typeof value !== "object") return value;
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const out: unknown[] = [];
      for (const item of value) {
        if (budget.remaining <= 0) {
          out.push("[REDACTED_BUDGET]");
          break;
        }
        out.push(
          redactPayloadStrings(item, depth + 1, parentKey, seen, budget),
        );
      }
      return out;
    }
    if (isRecord(value)) {
      const out: Record<string, unknown> = {};
      for (const k in value) {
        if (!Object.hasOwn(value, k)) continue;
        if (budget.remaining <= 0) {
          out["__truncated__"] = "[REDACTED_BUDGET]";
          break;
        }
        budget.remaining -= 1;
        const v = value[k];
        const safeVal = SENSITIVE_KEY_REGEX.test(k)
          ? "[REDACTED]"
          : redactPayloadStrings(v, depth + 1, k, seen, budget);
        if (k === "__proto__") {
          Object.defineProperty(out, k, {
            value: safeVal,
            enumerable: true,
            writable: true,
            configurable: true,
          });
        } else {
          out[k] = safeVal;
        }
      }
      return out;
    }
    return value;
  } finally {
    seen.delete(value);
  }
}

