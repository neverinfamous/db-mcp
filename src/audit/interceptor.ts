/**
 * db-mcp — Audit Interceptor
 *
 * Wraps tool execution to produce audit entries for all tool
 * invocations. Write/admin tools are always logged; read-scoped
 * tools are logged only when `--audit-reads` is enabled.
 *
 * Each entry includes a `tokenEstimate` (~4 bytes per token)
 * computed from the serialized result size.
 *
 * When a BackupManager is provided, captures pre-mutation
 * snapshots of target objects before destructive tool execution.
 *
 * The interceptor is injected into the registration layer
 * so that all tool handlers are audited without per-handler changes.
 *
 * OAuth identity (`user`/`scopes`) is read from AsyncLocalStorage
 * via `getAuthContext()`. When OAuth is configured, the HTTP
 * transport binds the validated auth context before MCP dispatch.
 * When OAuth is not configured (stdio, no auth), fields are `null`/`[]`.
 */

import { performance } from "node:perf_hooks";
import type { AuditLogger } from "./logger.js";
import type { BackupManager, SnapshotQueryAdapter } from "./backup-manager.js";
import type { AuditCategory } from "./types.js";
import { getAuthContext } from "../auth/auth-context.js";
import { getRequiredScope } from "../auth/scope-map.js";
import { hasWriteScope } from "../auth/scopes/validation.js";
import { sanitizeErrorMessage } from "../utils/errors/format.js";
import { metrics } from "../observability/metrics.js";
import { estimateTokens } from "../utils/index.js";
import { isRecord } from "../utils/type-guards.js";

/** Result of inspecting a tool return value for graceful/wrapped failures. */
export interface ToolFailureResult {
  failed: boolean;
  error?: string;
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

  // 2. MCP structuredContent `{ success: false, error? }`
  const structured = result["structuredContent"];
  if (isRecord(structured) && structured["success"] === false) {
    const msg =
      typeof structured["error"] === "string"
        ? sanitizeErrorMessage(structured["error"])
        : "Tool execution failed";
    return { failed: true, error: msg };
  }

  // 3. Wrapped text content (e.g. `<database_output>{"success":false}</database_output>` or raw JSON)
  const content = result["content"];
  let textMessage: string | undefined;
  if (Array.isArray(content)) {
    for (const item of content) {
      if (isRecord(item) && item["type"] === "text" && typeof item["text"] === "string") {
        const text = item["text"];
        if (textMessage === undefined && text.trim().length > 0) {
          textMessage = text;
        }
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
        if (jsonCandidate !== undefined) {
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
        }
      }
    }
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

/**
 * Keys that are always redacted from audit log args, regardless of the
 * global `redact` setting. Prevents credential echo (M-5 mitigation).
 */
const SENSITIVE_KEY_PATTERN =
  /^(password|passwd|token|secret|authorization|api_?key|credential|private_?key|access_?token|refresh_?token)$/i;

/**
 * Values that match this pattern are redacted from strings (like SQL queries).
 */
const SENSITIVE_VALUE_PATTERN =
  /(?:sk-|Bearer |token\s*[:=]\s*|password\s*[:=]\s*|secret\s*[:=]\s*|apikey\s*[:=]\s*|api_key\s*[:=]\s*|AWS_SECRET_ACCESS_KEY\s*[:=]\s*|GITHUB_TOKEN\s*[:=]\s*|ghp_|gho_|ghu_|ghs_|xoxb-|xoxp-|xoxs-|AZURE_[A-Z_]*\s*[:=]\s*|DATABASE_URL\s*[:=]\s*|AKIA|sk-ant-api[a-zA-Z0-9_-]+|sk_live_[a-zA-Z0-9_]+|rk_live_[a-zA-Z0-9_]+|SG\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+|npm_[a-zA-Z0-9]{30,}|dpl_[a-zA-Z0-9]{30,}|hvs\.[a-zA-Z0-9_-]+)[^\s'",;)}\]]{4,}/gi;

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

  if (isRecord(result)) {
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
        const textParts: string[] = [];
        for (const item of content) {
          if (isRecord(item) && typeof item["text"] === "string") {
            textParts.push(item["text"]);
          }
        }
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

  return undefined;
}

/** Estimate output tokens for a thrown exception matching the registration fallback payload. */
function estimateThrownErrorTokens(err: unknown): number {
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

/**
 * Recursively redact sensitive keys from args before logging.
 * Returns a new object with sensitive values replaced by '[REDACTED]'.
 * Handles nested objects and arrays up to a configurable depth limit.
 */
function redactSensitiveKeys(value: unknown, depth = 0): unknown {
  const MAX_DEPTH = 5;
  if (depth > MAX_DEPTH || value === null || value === undefined) {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveKeys(item, depth + 1));
  }

  if (typeof value === "string") {
    const isSql =
      /^\s*(?:SELECT|INSERT|UPDATE|DELETE|WITH|CREATE|ALTER|DROP|PRAGMA)\b/i.test(
        value,
      );
    const scrubbed = isSql ? value.replace(/'(?:''|[^'])*'/g, "'***'") : value;
    return scrubbed.replace(SENSITIVE_VALUE_PATTERN, "[REDACTED]");
  }

  if (typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(typeof value === "object" && value !== null ? value : {})) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        result[key] = "[REDACTED]";
      } else if (typeof val === "object" && val !== null) {
        result[key] = redactSensitiveKeys(val, depth + 1);
      } else if (typeof val === "string") {
        const isSql =
          key.toLowerCase() === "sql" ||
          key.toLowerCase() === "query" ||
          /^\s*(?:SELECT|INSERT|UPDATE|DELETE|WITH|CREATE|ALTER|DROP|PRAGMA)\b/i.test(
            val,
          );
        const scrubbed = isSql ? val.replace(/'(?:''|[^'])*'/g, "'***'") : val;
        result[key] = scrubbed.replace(SENSITIVE_VALUE_PATTERN, "[REDACTED]");
      } else {
        result[key] = val;
      }
    }
    return result;
  }

  return value;
}

/**
 * Audit interceptor interface — used by the registration layer.
 */
export interface AuditInterceptor {
  /**
   * Wrap a tool invocation with audit logging.
   * Returns the tool result unchanged; re-throws any errors.
   *
   * @param toolName  MCP tool name
   * @param args      Tool input arguments
   * @param requestId Request ID from RequestContext
   * @param fn        The actual tool handler to execute
   * @param options   Optional configuration, such as overriding the recorded tool name
   */
  around<T>(
    toolName: string,
    args: unknown,
    requestId: string,
    fn: () => Promise<T>,
    options?: { logAs?: string },
  ): Promise<T>;

  /**
   * Dynamically wire the query adapter used for DDL snapshot capture.
   */
  setQueryAdapter(adapter: SnapshotQueryAdapter): void;
}

/**
 * Write/admin scopes are always audited.
 * Read scope is audited only when `auditReads` is enabled, EXCEPT Code Mode
 * (`execute_code` / `sqlite_execute_code`) which is always audited because it
 * can invoke write/admin operations unless running in readonly mode.
 */
const ALWAYS_AUDITED_SCOPES = new Set(["write", "admin"]);
const ALWAYS_AUDITED_TOOLS = new Set(["execute_code", "sqlite_execute_code"]);

function isReadonlyCodeModeInvocation(
  args: unknown,
  scopes: string[] | undefined,
): boolean {
  if (scopes !== undefined && !hasWriteScope(scopes)) {
    return true;
  }
  if (isRecord(args)) {
    return (
      args["readonly"] === true ||
      args["readOnly"] === true ||
      args["read_only"] === true
    );
  }
  return false;
}

/**
 * Map a scope string to an AuditCategory.
 */
function scopeToCategory(scope: string): AuditCategory {
  if (scope === "admin") return "admin";
  if (scope === "read") return "read";
  return "write";
}

/**
 * Create an audit interceptor bound to the given logger.
 *
 * @param auditLogger  The JSONL audit logger
 * @param backupManager Optional backup manager for pre-mutation snapshots
 * @param queryAdapter  Optional query adapter for snapshot DDL capture
 */
export function createAuditInterceptor(
  auditLogger: AuditLogger,
  backupManager?: BackupManager,
): AuditInterceptor {
  const auditReads = auditLogger.config.auditReads;
  let currentQueryAdapter: SnapshotQueryAdapter | undefined;

  return {
    setQueryAdapter(adapter: SnapshotQueryAdapter) {
      currentQueryAdapter = adapter;
    },

    async around<T>(
      toolName: string,
      args: unknown,
      requestId: string,
      fn: () => Promise<T>,
      options?: { logAs?: string },
    ): Promise<T> {
      const scope = getRequiredScope(toolName);
      const authCtx = getAuthContext();
      const isCodeModeTool = ALWAYS_AUDITED_TOOLS.has(toolName);
      // Read-scoped tools are only audit-logged when --audit-reads is enabled (except Code Mode),
      // while Prometheus metrics ALWAYS record every tool invocation.
      const shouldAudit =
        ALWAYS_AUDITED_SCOPES.has(scope) || isCodeModeTool || auditReads;

      const effectiveScope =
        isCodeModeTool && !isReadonlyCodeModeInvocation(args, authCtx?.scopes)
          ? "write"
          : scope;
      const isReadScope = effectiveScope === "read";
      const start = performance.now();
      let success = true;
      let error: string | undefined;
      let backupRef: string | undefined;
      let tokenEstimate: number | undefined;
      let inputTokenEstimate: number | undefined;

      // Estimate input tokens from serialized args (~4 bytes per token)
      if (args !== null && args !== undefined) {
        try {
          const argsJson = JSON.stringify(args);
          inputTokenEstimate = estimateTokens(argsJson, "json");
        } catch {
          // Serialization failure must not block tool execution
        }
      }

      // Pre-mutation snapshot (before tool executes)
      if (
        shouldAudit &&
        backupManager !== undefined &&
        currentQueryAdapter !== undefined &&
        backupManager.shouldSnapshot(toolName)
      ) {
        try {
          backupRef = await backupManager.createSnapshot(
            toolName,
            isRecord(args) ? args : {},
            requestId,
            currentQueryAdapter,
            options?.logAs,
          );
        } catch {
          // Snapshot failure must not block tool execution
        }
      }

      try {
        const result = await fn();

        // Detect graceful `{ success: false }`, MCP `isError`, `structuredContent`,
        // and `<database_output>` wrapped failure payloads.
        const failure = extractToolFailure(result);
        if (failure.failed) {
          success = false;
          error = failure.error ?? "Tool execution failed";
        }

        // Compute token estimate from result (~4 bytes per token) without 2x
        // serializing MCP ToolResponse content + structuredContent.
        tokenEstimate = estimateToolOutputTokens(result);

        return result;
      } catch (err) {
        success = false;
        error = sanitizeErrorMessage(
          err instanceof Error ? err.message : String(err),
        );
        tokenEstimate = estimateThrownErrorTokens(err);

        throw err; // Re-throw — don't swallow
      } finally {
        const durationMs = Math.round(performance.now() - start);

        // Record metrics
        metrics.recordToolCall(
          options?.logAs ?? toolName,
          durationMs,
          success,
          inputTokenEstimate ?? 0,
          tokenEstimate ?? 0,
        );

        if (shouldAudit) {
          // Mark local requestId BEFORE writing to SQLite so syncFromDb skips double-counting
          metrics.trackLocalRequestId(requestId, options?.logAs ?? toolName);

          if (isReadScope) {
            // Compact read entries — omit args, user, scopes for ~100 byte entries
            auditLogger.log({
              timestamp: new Date().toISOString(),
              requestId,
              tool: options?.logAs ?? toolName,
              category: "read",
              scope: effectiveScope,
              durationMs,
              success,
              error,
              tokenEstimate,
            });
          } else {
            auditLogger.log({
              timestamp: new Date().toISOString(),
              requestId,
              tool: options?.logAs ?? toolName,
              category: scopeToCategory(effectiveScope),
              scope: effectiveScope,
              user: authCtx?.claims?.sub ?? null,
              scopes: authCtx?.scopes ?? [],
              durationMs,
              success,
              error,
              args: auditLogger.config.redact
                ? undefined
                : ({ ...(redactSensitiveKeys(args) ?? {}) }),
              backup: backupRef,
              tokenEstimate,
            });
          }
        }
      }
    },
  };
}
