/**
 * db-mcp — Audit Interceptor Helpers
 *
 * Pure helper functions for failure extraction, token estimation,
 * metrics wrapping, and argument redaction.
 */

import { performance } from "node:perf_hooks";
import { sanitizeErrorMessage } from "../utils/errors/format.js";
import { metrics } from "../observability/metrics.js";
import { estimateTokens } from "../utils/index.js";
import { isRecord } from "../utils/type-guards.js";

/** Result of inspecting a tool return value for graceful/wrapped failures. */
export interface ToolFailureResult {
  failed: boolean;
  error?: string;
}

function parseJsonFailureFromText(text: string): ToolFailureResult | undefined {
  const openTag = "<database_output>";
  const closeTag = "</database_output>";
  const startIdx = text.indexOf(openTag);
  const endIdx = text.lastIndexOf(closeTag);
  const jsonCandidate =
    startIdx !== -1 && endIdx > startIdx + openTag.length
      ? text.slice(startIdx + openTag.length, endIdx).trim()
      : text.trim().startsWith("{")
        ? text.trim()
        : undefined;
  if (jsonCandidate === undefined) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(jsonCandidate);
    if (isRecord(parsed) && parsed["success"] === false) {
      const msg =
        typeof parsed["error"] === "string"
          ? sanitizeErrorMessage(parsed["error"])
          : "Tool execution failed";
      return { failed: true, error: msg };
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
    return { failed: true, error: msg };
  }

  // 2. MCP structuredContent `{ success: true | false, error? }`
  const structured = result["structuredContent"];
  if (isRecord(structured)) {
    if (structured["success"] === false) {
      const msg =
        typeof structured["error"] === "string"
          ? sanitizeErrorMessage(structured["error"])
          : "Tool execution failed";
      return { failed: true, error: msg };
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
    return { failed: true, error: sanitizeErrorMessage(rawMsg) };
  }

  return { failed: false };
}

/** Keys always redacted from audit log args, regardless of `redact` setting. */
const SENSITIVE_KEY_PATTERN =
  /^(?:token|authorization)$|(?:password|passwd|secret|credential|(?:api|private|encryption|auth)_?key|(?:access|refresh|auth|bearer|api)_?token)/i;

/** Values matching this pattern are redacted from strings (like SQL queries). */
const SENSITIVE_VALUE_PATTERN =
  /(?:sk-|Bearer |token\s*[:=]\s*|password\s*[:=]\s*|secret\s*[:=]\s*|apikey\s*[:=]\s*|api_key\s*[:=]\s*|AWS_SECRET_ACCESS_KEY\s*[:=]\s*|GITHUB_TOKEN\s*[:=]\s*|ghp_|gho_|ghu_|ghs_|xoxb-|xoxp-|xoxs-|AZURE_[A-Z_]*\s*[:=]\s*|DATABASE_URL\s*[:=]\s*|AKIA|sk-ant-api[a-zA-Z0-9_-]+|sk_live_[a-zA-Z0-9_]+|rk_live_[a-zA-Z0-9_]+|SG\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+|npm_[a-zA-Z0-9]{30,}|dpl_[a-zA-Z0-9]{30,}|hvs\.[a-zA-Z0-9_-]+)[^\s'",;)}\]]{4,}/gi;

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

  try {
    const structuredContent = result["structuredContent"];
    if (structuredContent !== undefined) {
      const payload = isRecord(structuredContent)
        ? { ...structuredContent, _meta: { tokenEstimate: 0 } }
        : { structuredContent, _meta: { tokenEstimate: 0 } };
      return estimateTokens(JSON.stringify(payload), "json");
    }

    const content = result["content"];
    if (Array.isArray(content)) {
      const textParts = extractContentTextParts(content);
      if (textParts.length > 0) {
        return estimateTokens(textParts.join("\n"), "text");
      }
    }

    return estimateTokens(
      JSON.stringify({ ...result, _meta: { tokenEstimate: 0 } }),
      "json",
    );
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
      inputTokens = estimateTokens(JSON.stringify(args), "json");
    } catch {
      // Serialization failure must not block execution
    }
  }
  let outputTokens = 0;
  let success = true;
  try {
    const result = await fn();
    if (extractToolFailure(result).failed) {
      success = false;
    }
    outputTokens = estimateToolOutputTokens(result) ?? 0;
    return result;
  } catch (err) {
    success = false;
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
    );
  }
}

function scrubStringValue(value: string, forceSql: boolean): string {
  const isSql =
    forceSql ||
    /^\s*(?:SELECT|INSERT|UPDATE|DELETE|WITH|CREATE|ALTER|DROP|PRAGMA)\b/i.test(
      value,
    );
  const scrubbed = isSql ? value.replace(/'(?:''|[^'])*'/g, "'***'") : value;
  return scrubbed.replace(SENSITIVE_VALUE_PATTERN, "[REDACTED]");
}

/**
 * Recursively redact sensitive keys from args before logging.
 * Returns a new object with sensitive values replaced by '[REDACTED]'.
 * Handles nested objects and arrays up to a configurable depth limit.
 */
export function redactSensitiveKeys(value: unknown, depth = 0): unknown {
  const MAX_DEPTH = 5;
  if (value === null || value === undefined) {
    return value;
  }
  if (depth > MAX_DEPTH) {
    if (typeof value === "string") {
      return scrubStringValue(value, false);
    }
    return typeof value === "object" ? "[REDACTED_DEPTH]" : value;
  }

  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveKeys(item, depth + 1));
  }

  if (typeof value === "string") {
    return scrubStringValue(value, false);
  }

  if (typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        result[key] = "[REDACTED]";
      } else if (typeof val === "object" && val !== null) {
        result[key] = redactSensitiveKeys(val, depth + 1);
      } else if (typeof val === "string") {
        const lowerKey = key.toLowerCase();
        result[key] = scrubStringValue(
          val,
          lowerKey === "sql" || lowerKey === "query",
        );
      } else {
        result[key] = val;
      }
    }
    return result;
  }

  return value;
}
