/**
 * db-mcp — Audit Interceptor
 *
 * Wraps tool execution to produce audit entries for all tool
 * invocations. Write/admin tools are always logged; read-scoped
 * tools are logged only when `--audit-reads` is enabled.
 *
 * Each entry includes a `tokenEstimate` (~3 bytes per token)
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
import { estimateJsonTokens } from "../utils/tokens.js";
import { logger } from "../utils/logger/index.js";
import { metrics } from "../observability/metrics.js";
import { ErrorCategory } from "../observability/types.js";
import { isRecord } from "../utils/type-guards.js";
import {
  classifyThrownError,
  extractToolFailure,
  estimateToolOutputTokens,
  estimateThrownErrorTokens,
  executeWithToolMetrics,
  redactSensitiveKeys,
  type ToolFailureResult,
} from "./interceptor-helpers.js";

export {
  classifyThrownError,
  extractToolFailure,
  estimateToolOutputTokens,
  executeWithToolMetrics,
  type ToolFailureResult,
};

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
    options?: { logAs?: string; skipSnapshot?: boolean },
  ): Promise<T>;

  /**
   * Dynamically wire the query adapter used for DDL snapshot capture.
   */
  setQueryAdapter(adapter: SnapshotQueryAdapter): void;
}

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

function scopeToCategory(scope: string): AuditCategory {
  if (scope === "admin") return "admin";
  if (scope === "read") return "read";
  return "write";
}

function estimateInputTokens(args: unknown): number | undefined {
  if (args === null || args === undefined) return undefined;
  try {
    return estimateJsonTokens(args);
  } catch {
    return undefined;
  }
}

async function tryCapturePreMutationSnapshot(
  shouldAudit: boolean,
  backupManager: BackupManager | undefined,
  queryAdapter: SnapshotQueryAdapter | undefined,
  toolName: string,
  args: unknown,
  requestId: string,
  logAs: string | undefined,
): Promise<string | undefined> {
  if (
    !shouldAudit ||
    backupManager === undefined ||
    queryAdapter === undefined ||
    !backupManager.shouldSnapshot(toolName)
  ) {
    return undefined;
  }
  try {
    return await backupManager.createSnapshot(
      toolName,
      isRecord(args) ? args : {},
      requestId,
      queryAdapter,
      logAs,
    );
  } catch (err: unknown) {
    logger.warning(`Unexpected error capturing pre-mutation snapshot for ${toolName}`, {
      module: "AUDIT",
      error: err instanceof Error ? err : new Error(String(err)),
    });
    return undefined;
  }
}

interface AuditLogPayload {
  auditLogger: AuditLogger;
  requestId: string;
  loggedToolName: string;
  effectiveScope: string;
  preserveIdentity: boolean;
  durationMs: number;
  success: boolean;
  error: string | undefined;
  tokenEstimate: number | undefined;
  args: unknown;
  backupRef: string | undefined;
  authCtx: ReturnType<typeof getAuthContext>;
}

function emitAuditLogEntry(payload: AuditLogPayload): void {
  const {
    auditLogger,
    requestId,
    loggedToolName,
    effectiveScope,
    preserveIdentity,
    durationMs,
    success,
    error,
    tokenEstimate,
    args,
    backupRef,
    authCtx,
  } = payload;

  // Mark local requestId BEFORE writing to SQLite so syncFromDb skips double-counting
  if (auditLogger.config.enabled && !auditLogger.isStderrMode) {
    metrics.trackLocalRequestId(requestId, loggedToolName);
  }

  if (effectiveScope === "read" && !preserveIdentity) {
    auditLogger.log(
      {
        timestamp: new Date().toISOString(),
        requestId,
        tool: loggedToolName,
        category: "read",
        scope: effectiveScope,
        durationMs,
        success,
        error,
        tokenEstimate,
      },
      { preRedacted: true },
    );
    return;
  }

  const redactedArgs =
    auditLogger.config.redact || !isRecord(args)
      ? undefined
      : redactSensitiveKeys(args);

  auditLogger.log(
    {
      timestamp: new Date().toISOString(),
      requestId,
      tool: loggedToolName,
      category: scopeToCategory(effectiveScope),
      scope: effectiveScope,
      user: authCtx?.claims?.sub ?? null,
      scopes: authCtx?.scopes ?? [],
      durationMs,
      success,
      error,
      args: isRecord(redactedArgs) ? redactedArgs : undefined,
      backup: backupRef,
      tokenEstimate,
    },
    { preRedacted: true },
  );
}

interface AroundInvocationParams<T> {
  auditLogger: AuditLogger;
  backupManager: BackupManager | undefined;
  queryAdapter: SnapshotQueryAdapter | undefined;
  toolName: string;
  args: unknown;
  requestId: string;
  fn: () => Promise<T>;
  options: { logAs?: string; skipSnapshot?: boolean } | undefined;
}

function finalizeInvocationTelemetry(
  payload: AuditLogPayload,
  startTime: number,
  inputTokenEstimate: number | undefined,
  tokenEstimate: number | undefined,
  errorCategory: ErrorCategory | undefined,
  shouldAudit: boolean,
): void {
  const durationMs = Math.round(performance.now() - startTime);
  metrics.recordToolCall(
    payload.loggedToolName,
    durationMs,
    payload.success,
    inputTokenEstimate ?? 0,
    tokenEstimate ?? 0,
    errorCategory,
  );
  if (shouldAudit) {
    emitAuditLogEntry({
      ...payload,
      durationMs,
    });
  }
}

async function runAroundInvocation<T>(
  params: AroundInvocationParams<T>,
): Promise<T> {
  const {
    auditLogger,
    backupManager,
    queryAdapter,
    toolName,
    args,
    requestId,
    fn,
    options,
  } = params;
  const scope = getRequiredScope(toolName);
  const authCtx = getAuthContext();
  const isCodeModeTool = ALWAYS_AUDITED_TOOLS.has(toolName);
  const shouldAudit =
    ALWAYS_AUDITED_SCOPES.has(scope) || isCodeModeTool || auditLogger.config.auditReads;
  const effectiveScope =
    isCodeModeTool && !isReadonlyCodeModeInvocation(args, authCtx?.scopes)
      ? "write"
      : scope;

  const start = performance.now();
  let success = true;
  let error: string | undefined;
  let errorCategory: ErrorCategory | undefined;
  let tokenEstimate: number | undefined;

  const inputTokenEstimate = estimateInputTokens(args);
  const backupRef = await tryCapturePreMutationSnapshot(
    shouldAudit && options?.skipSnapshot !== true,
    backupManager,
    queryAdapter,
    toolName,
    args,
    requestId,
    options?.logAs,
  );

  try {
    const result = await fn();
    const failure = extractToolFailure(result);
    if (failure.failed) {
      success = false;
      error = failure.error ?? "Tool execution failed";
      errorCategory = failure.category ?? ErrorCategory.INTERNAL;
    }
    tokenEstimate = estimateToolOutputTokens(result);
    return result;
  } catch (err) {
    success = false;
    error = sanitizeErrorMessage(
      err instanceof Error ? err.message : String(err),
    );
    errorCategory = classifyThrownError(err);
    tokenEstimate = estimateThrownErrorTokens(err);
    throw err;
  } finally {
    finalizeInvocationTelemetry(
      {
        auditLogger,
        requestId,
        loggedToolName: options?.logAs ?? toolName,
        effectiveScope,
        preserveIdentity: isCodeModeTool,
        durationMs: 0,
        success,
        error,
        tokenEstimate,
        args,
        backupRef,
        authCtx,
      },
      start,
      inputTokenEstimate,
      tokenEstimate,
      errorCategory,
      shouldAudit,
    );
  }
}

/**
 * Create an audit interceptor bound to the given logger.
 *
 * @param auditLogger  The SQLite/stderr audit logger
 * @param backupManager Optional backup manager for pre-mutation snapshots
 */
export function createAuditInterceptor(
  auditLogger: AuditLogger,
  backupManager?: BackupManager,
): AuditInterceptor {
  let currentQueryAdapter: SnapshotQueryAdapter | undefined;

  return {
    setQueryAdapter(adapter: SnapshotQueryAdapter): void {
      currentQueryAdapter = adapter;
    },

    around<T>(
      toolName: string,
      args: unknown,
      requestId: string,
      fn: () => Promise<T>,
      options?: { logAs?: string; skipSnapshot?: boolean },
    ): Promise<T> {
      return runAroundInvocation({
        auditLogger,
        backupManager,
        queryAdapter: currentQueryAdapter,
        toolName,
        args,
        requestId,
        fn,
        options,
      });
    },
  };
}
