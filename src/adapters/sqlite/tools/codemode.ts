/**
 * db-mcp - Code Mode Tool Handler
 *
 * Registers the `sqlite_execute_code` tool that enables agents to execute
 * JavaScript in a sandboxed environment with access to all SQLite tools
 * via the `sqlite.*` API.
 *
 * Provides 70-90% token reduction by replacing multiple tool calls with
 * a single code execution containing the equivalent logic.
 */
import type { SqliteAdapter } from "../sqlite-adapter.js";
import { getNativeDatabase, rollbackNativeTransaction } from "../native-db.js";
import type { ToolDefinition, RequestContext } from "../../../types/index.js";
import { createSqliteApi } from "../../../codemode/api.js";
import { runInReadonlyContext } from "../../../codemode/readonly-context.js";
import { CodeModeSecurityManager } from "../../../codemode/security.js";
import {
  createSandboxPool,
  setDefaultSandboxMode,
  type ISandboxPool,
  type SandboxMode,
} from "../../../codemode/sandbox-factory.js";
import type { SandboxResult } from "../../../codemode/types.js";
import { logger } from "../../../utils/logger/index.js";
import {
  formatHandlerError,
  DbMcpError,
  ErrorCategory,
  RateLimitError,
  TimeoutError,
} from "../../../utils/errors/index.js";
import {
  ExecuteCodeSchema,
  ExecuteCodeValidationSchema,
  ExecuteCodeOutputSchema,
} from "../schemas/codemode.js";
import { hasWriteScope } from "../../../auth/scopes/validation.js";
import { getAccessibleTools } from "../../../auth/scopes/enforcement.js";
import { redactString } from "../../../utils/redaction.js";
import { wrapReadonlyGuards } from "./codemode-readonly-guards.js";

// =============================================================================
// Module State
// =============================================================================

/** Shared sandbox pool (lazy-initialized) */
let pool: ISandboxPool | null = null;

/** Shared security manager (lazy-initialized) */
let security: CodeModeSecurityManager | null = null;

function getCodeModeRateLimit(): number {
  const raw = Number(process.env["MCP_CODEMODE_RATE_LIMIT"]);
  return Number.isFinite(raw) && raw >= 1
    ? Math.min(Math.floor(raw), 10_000)
    : 60;
}

function getCodeModeSecurity(): CodeModeSecurityManager {
  security ??= new CodeModeSecurityManager({
    maxExecutionsPerMinute: getCodeModeRateLimit(),
  });
  return security;
}

/** Stable process-level identifier for STDIO mode where each agent has its own process */
const processId = crypto.randomUUID();

// =============================================================================
// Tool Definition
// =============================================================================

/**
 * Get Code Mode tools for the SQLite adapter.
 * Uses the adapter's existing tool definitions to build the sandbox API.
 */
export function getCodeModeTools(adapter: SqliteAdapter): ToolDefinition[] {
  return [createExecuteCodeTool(adapter)];
}

function createCodeModeValidationResponse(
  error: string,
  suggestion: string,
): Record<string, unknown> {
  return {
    success: false,
    error,
    code: "CODEMODE_VALIDATION_FAILED",
    category: "validation",
    suggestion,
    recoverable: false,
    metrics: { wallTimeMs: 0, cpuTimeMs: 0, memoryUsedMb: 0 },
  };
}

function tryGetTransactionState(adapter: SqliteAdapter): boolean {
  try {
    return getNativeDatabase(adapter)?.inTransaction ?? false;
  } catch {
    return false;
  }
}

function rollbackLeakedTransaction(
  adapter: SqliteAdapter,
  wasInTransaction: boolean,
  warningMessage: string,
): void {
  try {
    const nativeDb = getNativeDatabase(adapter);
    if (nativeDb && !wasInTransaction && nativeDb.inTransaction) {
      logger.warn(warningMessage, {
        module: "CODEMODE" as const,
        operation: "executeCode",
      });
      rollbackNativeTransaction(adapter);
    }
  } catch (err: unknown) {
    logger.error("Failed to rollback leaked transaction", {
      module: "CODEMODE" as const,
      operation: "executeCode",
      error: new Error(redactString(err instanceof Error ? err.message : String(err))),
    });
  }
}

function buildGuardedSandboxBindings(
  adapter: SqliteAdapter,
  context: RequestContext,
  isReadonly: boolean,
): Record<string, unknown> {
  // Use capability-filtered tools if available to accurately reflect runtime
  const baseTools =
    "getAvailableToolDefinitions" in adapter &&
    typeof adapter.getAvailableToolDefinitions === "function"
      ? adapter.getAvailableToolDefinitions()
      : adapter.getToolDefinitions();

  // Enforce user scope matching so write/read users can't execute higher-scoped tools via Code Mode
  const effectiveScopes =
    context.auth !== undefined ? (context.auth.scopes ?? []) : ["admin"];
  const accessibleToolNames = new Set(getAccessibleTools(effectiveScopes));

  const allTools = baseTools.filter((t) => {
    const bareName = t.name.startsWith("sqlite_") ? t.name.slice(7) : t.name;
    return accessibleToolNames.has(bareName) || accessibleToolNames.has(t.name);
  });

  const auditInterceptor =
    "getAuditInterceptor" in adapter &&
    typeof adapter.getAuditInterceptor === "function"
      ? adapter.getAuditInterceptor()
      : null;

  const apiContext: RequestContext = isReadonly
    ? { ...context, readonly: true }
    : context;
  const api = createSqliteApi(allTools, apiContext, {
    readonly: isReadonly,
    auditInterceptor,
    allCandidateTools: context.auth !== undefined ? baseTools : undefined,
  });

  // Guard write methods & aliases on `api` FIRST, then create sandbox bindings
  // and re-verify bindings via wrapReadonlyGuards' fail-closed reference sweep.
  if (isReadonly) {
    wrapReadonlyGuards(api, allTools, {}, adapter);
  }
  const bindings = api.createSandboxBindings();
  if (isReadonly) {
    wrapReadonlyGuards(api, allTools, bindings, adapter);
  }
  return bindings;
}

function estimateResultTokens(sanitizedResult: unknown): number {
  if (sanitizedResult === undefined) {
    return 0;
  }
  try {
    const json = JSON.stringify(sanitizedResult);
    return Math.ceil(Buffer.byteLength(json, "utf8") / 4);
  } catch {
    return 0;
  }
}

function formatExecuteCodeOutcome(
  result: SandboxResult,
  sanitizedResult: unknown,
  tokenEstimate: number,
): Record<string, unknown> {
  const sec = getCodeModeSecurity();
  return {
    success: result.success,
    result: sanitizedResult,
    error: result.error
      ? (() => {
          const s = sec.sanitizeResult(result.error);
          return typeof s === "string" ? s : JSON.stringify(s);
        })()
      : undefined,
    ...(result.success
      ? {}
      : {
          code: "CODEMODE_EXECUTION_ERROR",
          category: ErrorCategory.INTERNAL,
          recoverable: false,
          suggestion:
            "Check your code for syntax errors, infinite loops, or invalid operations.",
        }),
    consoleOutput: result.logs
      ? (() => {
          const s = sec.sanitizeResult(result.logs);
          return Array.isArray(s) ? s.map(String) : [JSON.stringify(s)];
        })()
      : undefined,
    metrics: {
      ...result.metrics,
      tokenEstimate,
    },
  };
}

function handleExecuteCodeFailure(
  adapter: SqliteAdapter,
  wasInTransaction: boolean,
  error: unknown,
): ReturnType<typeof formatHandlerError> {
  rollbackLeakedTransaction(
    adapter,
    wasInTransaction,
    "Code Mode leaked an active transaction on error. Automatically rolling back.",
  );

  const errorMsg = redactString(
    error instanceof Error ? error.message : String(error),
  );
  const safeError =
    error instanceof Error
      ? (() => {
          const e = new Error(errorMsg);
          e.name = error.name;
          if (error.stack !== undefined) {
            e.stack = redactString(error.stack);
          }
          return e;
        })()
      : undefined;
  logger.error(`Code execution error: ${errorMsg}`, {
    module: "CODEMODE" as const,
    operation: "executeCode",
    ...(safeError !== undefined ? { error: safeError } : {}),
  });

  if (
    error instanceof Error &&
    /script execution timed out/i.test(error.message)
  ) {
    return formatHandlerError(
      new TimeoutError("Code execution timed out", "CODEMODE_TIMEOUT", {
        suggestion:
          "Reduce code complexity or increase the timeout parameter (max 30000ms). Break complex logic into smaller execute_code calls.",
        cause: error,
      }),
    );
  }

  return formatHandlerError(error);
}

type CodeModePreparedRequest =
  | {
      ok: true;
      code: string;
      timeoutMs: number;
      isReadonly: boolean;
      clientId: string;
    }
  | { ok: false; response: Record<string, unknown> };

async function prepareValidatedCodeModeRequest(
  params: unknown,
  context: RequestContext,
): Promise<CodeModePreparedRequest> {
  const parsed = ExecuteCodeValidationSchema.parse(params);
  const { code, timeout: timeoutMs, readonly: requestedReadonly } = parsed;

  // Force readonly if client is authenticated but lacks write scope
  const clientScopes = context.auth?.scopes ?? [];
  const canWrite = !context.auth || hasWriteScope(clientScopes);
  const isReadonly = requestedReadonly || !canWrite;

  if (timeoutMs < 500 || timeoutMs > 30000) {
    return {
      ok: false,
      response: createCodeModeValidationResponse(
        `Timeout must be between 500 and 30000 ms, got ${timeoutMs}`,
        "Provide a timeout value between 500 and 30000 milliseconds.",
      ),
    };
  }

  const sec = getCodeModeSecurity();
  const rateLimit = getCodeModeRateLimit();
  const clientId = context.auth?.sub ?? context.clientIp ?? processId;
  if (!(await sec.checkRateLimit(clientId))) {
    throw new RateLimitError(
      `Rate limit exceeded. Maximum ${String(rateLimit)} executions per minute.`,
      "CODEMODE_RATE_LIMITED",
      {
        suggestion:
          "Wait before retrying. Combine multiple operations into fewer execute_code calls.",
        limit: rateLimit,
      },
    );
  }

  const validation = sec.validateCode(code);
  if (!validation.valid) {
    return {
      ok: false,
      response: createCodeModeValidationResponse(
        `Code validation failed: ${validation.errors.join("; ")}`,
        "Review blocked patterns: require(), process., eval(), Function(), import(). Use sqlite.* API instead.",
      ),
    };
  }

  return { ok: true, code, timeoutMs, isReadonly, clientId };
}

async function handleExecuteCode(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<unknown> {
  let wasInTransaction = false;
  try {
    const prepared = await prepareValidatedCodeModeRequest(params, context);
    if (!prepared.ok) {
      return prepared.response;
    }
    const { code, timeoutMs, isReadonly, clientId } = prepared;

    if (!pool) {
      initializePool();
    }
    wasInTransaction = tryGetTransactionState(adapter);
    const bindings = buildGuardedSandboxBindings(adapter, context, isReadonly);
    if (!pool) {
      throw new DbMcpError(
        "Sandbox pool not initialized",
        "CODEMODE_POOL_UNINITIALIZED",
        ErrorCategory.INTERNAL,
      );
    }

    const activePool = pool;
    const result = isReadonly
      ? await runInReadonlyContext(() =>
          activePool.execute(code, bindings, timeoutMs),
        )
      : await activePool.execute(code, bindings, timeoutMs);

    const sec = getCodeModeSecurity();
    const sanitizedResult = result.success
      ? sec.sanitizeResult(result.result)
      : undefined;
    sec.auditLog(
      sec.createExecutionRecord(code, result, isReadonly, clientId),
    );
    const tokenEstimate = estimateResultTokens(sanitizedResult);

    rollbackLeakedTransaction(
      adapter,
      wasInTransaction,
      "Code Mode leaked an active transaction. Automatically rolling back.",
    );

    if (
      !result.success &&
      typeof result.error === "string" &&
      /script execution timed out/i.test(result.error)
    ) {
      return formatHandlerError(
        new TimeoutError("Code execution timed out", "CODEMODE_TIMEOUT", {
          suggestion:
            "Reduce code complexity or increase the timeout parameter (max 30000ms). Break complex logic into smaller execute_code calls.",
        }),
      );
    }

    return formatExecuteCodeOutcome(result, sanitizedResult, tokenEstimate);
  } catch (error: unknown) {
    return handleExecuteCodeFailure(adapter, wasInTransaction, error);
  }
}

/**
 * Create the sqlite_execute_code tool definition
 */
function createExecuteCodeTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_execute_code",
    description:
      "Execute JS in a sandbox using the sqlite.* API (e.g. sqlite.schema.listTables()). " +
      "Use sqlite.help() for docs. WARNING: Code can modify the DB unless readonly: true is passed.",
    group: "codemode",
    inputSchema: ExecuteCodeSchema,
    outputSchema: ExecuteCodeOutputSchema,
    requiredScopes: ["read"],
    annotations: {
      title: "Execute Code (Sandbox)",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
      sensitiveHint: true,
    },
    handler: (params: unknown, context: RequestContext): Promise<unknown> =>
      handleExecuteCode(adapter, params, context),
  };
}

// =============================================================================
// Pool Management
// =============================================================================

function initializePool(): void {
  const mode: SandboxMode = "isolate";

  logger.info("Code Mode isolation using 'isolate' (true V8 separation).", {
    module: "CODEMODE" as const,
    operation: "initialize",
  });

  setDefaultSandboxMode(mode);
  pool = createSandboxPool(mode, undefined, { timeoutMs: 30000 });
  void Promise.resolve(pool.initialize()).catch((err: unknown) => {
    logger.warn("Code Mode sandbox pool pre-warm failed", {
      module: "CODEMODE" as const,
      operation: "initialize",
      error: new Error(redactString(err instanceof Error ? err.message : String(err))),
    });
  });

  logger.info(`Code Mode initialized with ${mode} sandbox`, {
    module: "CODEMODE" as const,
    operation: "initialize",
  });
}

/**
 * Cleanup Code Mode resources (for graceful shutdown).
 */
export function cleanupCodeMode(): void {
  if (pool) {
    pool.dispose();
    pool = null;
    logger.info("Code Mode sandbox pool disposed", {
      module: "CODEMODE" as const,
      operation: "cleanup",
    });
  }
}

/**
 * Close the shared CodeModeSecurityManager (timer + optional Redis client).
 */
export async function closeCodeModeSecurity(): Promise<void> {
  const current = security;
  security = null;
  if (current) {
    await current.close();
  }
}
