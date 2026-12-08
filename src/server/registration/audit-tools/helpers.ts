import { isUint8Array } from "node:util/types";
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
export function formatAuditToolSuccess(
  payload: Record<string, unknown>,
  textOverride?: string,
): AuditToolJsonResponse {
  const finalText = injectSecurityWarning(
    textOverride ?? JSON.stringify(payload, null, 2),
  );
  const response: AuditToolJsonResponse = {
    content: [
      {
        type: "text",
        text: finalText,
      },
    ],
    structuredContent: payload,
  };
  recordPrecomputedTokenEstimate(response, estimateTokens(finalText, "json"));
  return response;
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

