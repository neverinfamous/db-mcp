/**
 * db-mcp — Audit Interceptor Helpers
 *
 * Pure helper functions for failure extraction, token estimation,
 * metrics wrapping, and argument redaction.
 */

import { performance } from "node:perf_hooks";
import { isUint8Array } from "node:util/types";
import { InsufficientScopeError } from "../auth/errors.js";
import { DbMcpError } from "../utils/errors/base.js";
import {
  formatHandlerError,
  sanitizeErrorMessage,
} from "../utils/errors/format.js";
import { metrics } from "../observability/metrics.js";
import {
  ErrorCategory,
  normalizeErrorCategory,
} from "../observability/types.js";
import {
  estimateJsonTokens,
  estimateTokens,
  getPrecomputedTokenEstimate,
} from "../utils/index.js";
import { isRecord } from "../utils/type-guards.js";
import {
  redactBytes,
  redactSqlLiterals,
  redactString,
  SENSITIVE_KEY_REGEX,
} from "../utils/redaction.js";
import { stripSqlComments } from "../utils/sql-comments.js";

/** Result of inspecting a tool return value for graceful/wrapped failures. */
export interface ToolFailureResult {
  failed: boolean;
  error?: string;
  category?: ErrorCategory;
}

/**
 * Classify a thrown exception into a bounded canonical `ErrorCategory`.
 * Checks `InsufficientScopeError` BEFORE `DbMcpError` because `OAuthError` sets
 * base `category = "authentication"` while scope denials are authorization errors.
 */
export function classifyThrownError(err: unknown): ErrorCategory {
  if (err instanceof InsufficientScopeError) {
    return ErrorCategory.AUTHORIZATION;
  }
  if (err instanceof DbMcpError) {
    return normalizeErrorCategory(err.category);
  }
  if (
    err instanceof Error &&
    (err.name === "TimeoutError" || /timed?\s*out/i.test(err.message))
  ) {
    return ErrorCategory.TIMEOUT;
  }
  return normalizeErrorCategory(formatHandlerError(err).category);
}

function parseJsonFailureFromText(text: string): ToolFailureResult | undefined {
  const openTag = "<database_output>";
  const closeTag = "</database_output>";
  const startIdx = text.indexOf(openTag);
  const endIdx = text.lastIndexOf(closeTag);
  let jsonCandidate: string | undefined;
  if (startIdx !== -1 && endIdx > startIdx + openTag.length) {
    jsonCandidate = text.slice(startIdx + openTag.length, endIdx).trim();
  } else {
    const trimmed = text.trim();
    if (trimmed.startsWith("{")) {
      jsonCandidate = trimmed;
    }
  }
  if (!jsonCandidate?.includes('"success"')) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(jsonCandidate);
    if (isRecord(parsed) && parsed["success"] === false) {
      const msg =
        typeof parsed["error"] === "string"
          ? sanitizeErrorMessage(parsed["error"])
          : "Tool execution failed";
      return {
        failed: true,
        error: msg,
        category: normalizeErrorCategory(parsed["category"]),
      };
    }
  } catch {
    // Non-JSON text content is valid; continue checking
  }
  return undefined;
}

function inspectContentItems(content: unknown[]): {
  failure?: ToolFailureResult;
  textMessage?: string;
} {
  let textMessage: string | undefined;
  for (const item of content) {
    if (!isRecord(item) || item["type"] !== "text" || typeof item["text"] !== "string") {
      continue;
    }
    const text = item["text"];
    if (textMessage === undefined && text.trim().length > 0) {
      textMessage = text;
    }
    const parsedFailure = parseJsonFailureFromText(text);
    if (parsedFailure !== undefined) {
      return textMessage !== undefined
        ? { failure: parsedFailure, textMessage }
        : { failure: parsedFailure };
    }
  }
  return textMessage !== undefined ? { textMessage } : {};
}

/** Extract failure status and message from raw, ToolResponse, or wrapped `<database_output>` payloads. */
export function extractToolFailure(result: unknown): ToolFailureResult {
  if (!isRecord(result)) {
    return { failed: false };
  }

  // 1. Direct `{ success: false, error? }` payload
  if (result["success"] === false) {
    const msg =
      typeof result["error"] === "string"
        ? sanitizeErrorMessage(result["error"])
        : "Tool execution failed";
    return {
      failed: true,
      error: msg,
      category: normalizeErrorCategory(result["category"]),
    };
  }

  // 2. MCP structuredContent `{ success: true | false, error? }`
  const structured = result["structuredContent"];
  if (isRecord(structured)) {
    if (structured["success"] === false) {
      const msg =
        typeof structured["error"] === "string"
          ? sanitizeErrorMessage(structured["error"])
          : "Tool execution failed";
      return {
        failed: true,
        error: msg,
        category: normalizeErrorCategory(structured["category"]),
      };
    }
    if (structured["success"] === true && result["isError"] !== true) {
      return { failed: false };
    }
  }

  // 3. Wrapped text content (e.g. `<database_output>{"success":false}</database_output>` or raw JSON)
  const content = result["content"];
  let textMessage: string | undefined;
  if (Array.isArray(content)) {
    const inspected = inspectContentItems(content);
    if (inspected.failure !== undefined) {
      return inspected.failure;
    }
    textMessage = inspected.textMessage;
  }

  // 4. Explicit MCP `isError: true` response without JSON `success: false`
  if (result["isError"] === true) {
    const structuredError =
      isRecord(structured) && typeof structured["error"] === "string"
        ? structured["error"]
        : undefined;
    const rawMsg = structuredError ?? textMessage ?? "Tool execution failed";
    return {
      failed: true,
      error: sanitizeErrorMessage(rawMsg),
      category: isRecord(structured)
        ? normalizeErrorCategory(structured["category"])
        : ErrorCategory.INTERNAL,
    };
  }

  return { failed: false };
}

function extractContentTextParts(content: unknown[]): string[] {
  const textParts: string[] = [];
  for (const item of content) {
    if (isRecord(item) && typeof item["text"] === "string") {
      textParts.push(item["text"]);
    }
  }
  return textParts;
}

/**
 * Estimate output tokens for a tool result without double-serializing MCP
 * ToolResponse envelopes containing both `content` and `structuredContent`.
 */
export function estimateToolOutputTokens(result: unknown): number | undefined {
  if (typeof result === "string") {
    const isSql =
      /^\s*(?:SELECT|INSERT|UPDATE|DELETE|WITH|CREATE|ALTER|DROP|PRAGMA)\b/i.test(
        result,
      );
    return estimateTokens(result, isSql ? "sql" : "text");
  }

  if (!isRecord(result)) {
    return undefined;
  }

  const cached = getPrecomputedTokenEstimate(result);
  if (cached !== undefined) {
    return cached;
  }

  try {
    const structuredContent = result["structuredContent"];
    if (structuredContent !== undefined) {
      // +22 bytes accounts for `,"_meta":{"tokenEstimate":0}`
      return isRecord(structuredContent)
        ? estimateJsonTokens(structuredContent) + 8
        : estimateJsonTokens({ structuredContent, _meta: { tokenEstimate: 0 } });
    }

    const content = result["content"];
    if (Array.isArray(content)) {
      const textParts = extractContentTextParts(content);
      if (textParts.length > 0) {
        return estimateTokens(textParts.join("\n"), "text");
      }
    }

    return estimateJsonTokens(result) + 8;
  } catch {
    // Serialization failure must not block tool execution
    return undefined;
  }
}

/** Estimate output tokens for a thrown exception matching the registration fallback payload. */
export function estimateThrownErrorTokens(err: unknown): number {
  const error = sanitizeErrorMessage(err instanceof Error ? err.message : String(err));
  return estimateTokens(
    JSON.stringify({
      success: false,
      error,
      code: "INTERNAL_ERROR",
      category: "internal",
      recoverable: false,
      _meta: { tokenEstimate: 0 },
    }),
    "json",
  );
}

/** Execute a tool callback directly while recording latency, failure, and tokens. */
export async function executeWithToolMetrics<T>(
  toolName: string,
  args: unknown,
  fn: () => Promise<T>,
): Promise<T> {
  const start = performance.now();
  let inputTokens = 0;
  if (args !== null && args !== undefined) {
    try {
      inputTokens = estimateJsonTokens(args);
    } catch {
      // Serialization failure must not block execution
    }
  }
  let outputTokens = 0;
  let success = true;
  let errorCategory: ErrorCategory | undefined;
  try {
    const result = await fn();
    const failure = extractToolFailure(result);
    if (failure.failed) {
      success = false;
      errorCategory = failure.category ?? ErrorCategory.INTERNAL;
    }
    outputTokens = estimateToolOutputTokens(result) ?? 0;
    return result;
  } catch (err) {
    success = false;
    errorCategory = classifyThrownError(err);
    outputTokens = estimateThrownErrorTokens(err);
    throw err;
  } finally {
    const durationMs = Math.round(performance.now() - start);
    metrics.recordToolCall(
      toolName,
      durationMs,
      success,
      inputTokens,
      outputTokens,
      errorCategory,
    );
  }
}

function scrubStringValue(value: string, forceSql: boolean): string {
  const isSql =
    forceSql ||
    /^\s*(?:SELECT|INSERT|UPDATE|DELETE|WITH|CREATE|ALTER|DROP|PRAGMA|EXPLAIN)\b/i.test(
      stripSqlComments(value),
    );
  const scrubbed = isSql ? redactSqlLiterals(value) : value;
  return redactString(scrubbed);
}

function redactSensitiveRecord(
  value: object,
  depth: number,
  seen: WeakSet<object>,
  budget: { remaining: number },
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const key in value) {
    if (!Object.hasOwn(value, key)) continue;
    if (budget.remaining <= 0) {
      result["__truncated__"] = "[REDACTED_BUDGET]";
      break;
    }
    budget.remaining -= 1;
    const val: unknown = Reflect.get(value, key);
    let safeValue: unknown;
    if (SENSITIVE_KEY_REGEX.test(key)) {
      safeValue = "[REDACTED]";
    } else if (typeof val === "object" && val !== null) {
      safeValue = redactSensitiveKeys(val, depth + 1, seen, budget);
    } else if (typeof val === "bigint") {
      safeValue = val.toString();
    } else if (typeof val === "string") {
      const lowerKey = key.toLowerCase();
      safeValue = scrubStringValue(
        val,
        lowerKey === "sql" || lowerKey === "query",
      );
    } else {
      safeValue = val;
    }
    if (key === "__proto__") {
      Object.defineProperty(result, key, {
        value: safeValue,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    } else {
      result[key] = safeValue;
    }
  }
  return result;
}

/**
 * Recursively redact sensitive keys from args before logging.
 * Returns a new object with sensitive values replaced by '[REDACTED]'.
 * Handles nested objects and arrays up to a configurable depth limit.
 */
export function redactSensitiveKeys(
  value: unknown,
  depth = 0,
  seen = new WeakSet(),
  budget: { remaining: number } = { remaining: 50_000 },
): unknown {
  const MAX_DEPTH = 5;
  if (budget.remaining <= 0) return "[REDACTED_BUDGET]";
  budget.remaining -= 1;
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return scrubStringValue(value, false);
  if (typeof value === "bigint") return value.toString();
  if (typeof value !== "object") return value;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? "Invalid Date" : value.toISOString();
  }
  if (value instanceof RegExp) {
    return redactString(String(value));
  }
  if (isUint8Array(value)) {
    return redactBytes(value);
  }
  if (seen.has(value)) {
    return "[Circular]";
  }
  if (depth > MAX_DEPTH) {
    return "[REDACTED_DEPTH]";
  }

  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const out: unknown[] = [];
      for (const item of value) {
        if (budget.remaining <= 0) {
          out.push("[REDACTED_BUDGET]");
          break;
        }
        out.push(redactSensitiveKeys(item, depth + 1, seen, budget));
      }
      return out;
    }

    return redactSensitiveRecord(value, depth, seen, budget);
  } finally {
    seen.delete(value);
  }
}
