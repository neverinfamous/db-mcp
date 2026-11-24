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
import { wrapReadonlyGuards } from "./codemode-readonly-guards.js";

// =============================================================================
// Module State
// =============================================================================

/** Shared sandbox pool (lazy-initialized) */
let pool: ISandboxPool | null = null;

/** Shared security manager — honor MCP_CODEMODE_RATE_LIMIT env var for tests */
const codemodeRateLimit = Number(process.env["MCP_CODEMODE_RATE_LIMIT"]) || 60;
const security = new CodeModeSecurityManager({
  maxExecutionsPerMinute: codemodeRateLimit,
});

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
    handler: async (
      params: unknown,
      _context: RequestContext,
    ): Promise<unknown> => {
      let wasInTransaction = false;
      try {
        const parsed = ExecuteCodeValidationSchema.parse(params);
        const { code, timeout: timeoutMs, readonly: requestedReadonly } = parsed;

        // Force readonly if client is authenticated but lacks write scope
        const clientScopes = _context.auth?.scopes ?? [];
        const canWrite = !_context.auth || hasWriteScope(clientScopes);
        const isReadonly = requestedReadonly || !canWrite;

        // Validate timeout range (handler-level since schema refinements leak)
        if (timeoutMs < 500 || timeoutMs > 30000) {
          return {
            success: false,
            error: `Timeout must be between 500 and 30000 ms, got ${timeoutMs}`,
            code: "CODEMODE_VALIDATION_FAILED",
            category: "validation",
            suggestion:
              "Provide a timeout value between 500 and 30000 milliseconds.",
            recoverable: false,
            metrics: { wallTimeMs: 0, cpuTimeMs: 0, memoryUsedMb: 0 },
          };
        }

        // Check rate limit ahead of AST/regex validation
        const clientId = _context.auth?.sub ?? _context.clientIp ?? processId;
        if (!(await security.checkRateLimit(clientId))) {
          throw new RateLimitError(
            `Rate limit exceeded. Maximum ${String(codemodeRateLimit)} executions per minute.`,
            "CODEMODE_RATE_LIMITED",
            {
              suggestion:
                "Wait before retrying. Combine multiple operations into fewer execute_code calls.",
              limit: codemodeRateLimit,
            },
          );
        }

        // Validate code
        const validation = security.validateCode(code);
        if (!validation.valid) {
          return {
            success: false,
            error: `Code validation failed: ${validation.errors.join("; ")}`,
            code: "CODEMODE_VALIDATION_FAILED",
            category: "validation",
            suggestion:
              "Review blocked patterns: require(), process., eval(), Function(), import(). Use sqlite.* API instead.",
            recoverable: false,
            metrics: { wallTimeMs: 0, cpuTimeMs: 0, memoryUsedMb: 0 },
          };
        }

        // Initialize pool lazily
        if (!pool) {
          initializePool();
        }

        // Track if a transaction was already active before executing
        try {
          wasInTransaction = getNativeDatabase(adapter)?.inTransaction ?? false;
        } catch {
          // ignore
        }

        // Build API bindings from adapter's tool definitions
        // Use capability-filtered tools if available to accurately reflect runtime
        const baseTools =
          "getAvailableToolDefinitions" in adapter &&
          typeof adapter.getAvailableToolDefinitions === "function"
            ? adapter.getAvailableToolDefinitions()
            : adapter.getToolDefinitions();

        // Enforce user scope matching so write/read users can't execute higher-scoped tools via Code Mode
        const effectiveScopes =
          _context.auth !== undefined ? (_context.auth.scopes ?? []) : ["admin"];
        const accessibleToolNames = new Set(getAccessibleTools(effectiveScopes));

        const allTools = baseTools.filter((t) => {
          const bareName = t.name.startsWith("sqlite_")
            ? t.name.slice(7)
            : t.name;
          return (
            accessibleToolNames.has(bareName) || accessibleToolNames.has(t.name)
          );
        });

        const auditInterceptor =
          "getAuditInterceptor" in adapter &&
          typeof adapter.getAuditInterceptor === "function"
            ? adapter.getAuditInterceptor()
            : null;

        const apiContext: RequestContext = isReadonly
          ? { ..._context, readonly: true }
          : _context;
        const api = createSqliteApi(allTools, apiContext, {
          readonly: isReadonly,
          auditInterceptor,
          allCandidateTools: _context.auth !== undefined ? baseTools : undefined,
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

        // Sanitize result
        const sanitizedResult = result.success
          ? security.sanitizeResult(result.result)
          : undefined;

        // Audit log
        const record = security.createExecutionRecord(
          code,
          result,
          isReadonly,
          clientId,
        );
        security.auditLog(record);

        // Compute token estimate from result (~4 bytes per token)
        let tokenEstimate = 0;
        if (sanitizedResult !== undefined) {
          try {
            const json = JSON.stringify(sanitizedResult);
            tokenEstimate = Math.ceil(Buffer.byteLength(json, "utf8") / 4);
          } catch {
            // Serialization failure — leave at 0
          }
        }

        // Check for sandbox timeout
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

        // Cleanup leaked transactions if any
        const nativeDb = getNativeDatabase(adapter);
        if (nativeDb && !wasInTransaction && nativeDb.inTransaction) {
          logger.warn(
            "Code Mode leaked an active transaction. Automatically rolling back.",
            {
              module: "CODEMODE" as const,
              operation: "executeCode",
            },
          );
          try {
            rollbackNativeTransaction(adapter);
          } catch {
            // ignore
          }
        }

        return {
          success: result.success,
          result: sanitizedResult,
          error: result.error
            ? (() => {
                const s = security.sanitizeResult(result.error);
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
                const s = security.sanitizeResult(result.logs);
                return Array.isArray(s) ? s.map(String) : [JSON.stringify(s)];
              })()
            : undefined,
          metrics: {
            ...result.metrics,
            tokenEstimate,
          },
        };
      } catch (error: unknown) {
        // Cleanup leaked transactions if any
        try {
          const nativeDb = getNativeDatabase(adapter);
          if (nativeDb && !wasInTransaction && nativeDb.inTransaction) {
            logger.warn(
              "Code Mode leaked an active transaction on error. Automatically rolling back.",
              {
                module: "CODEMODE" as const,
                operation: "executeCode",
              },
            );
            rollbackNativeTransaction(adapter);
          }
        } catch {
          // ignore
        }

        const errorMsg = error instanceof Error ? error.message : String(error);
        logger.error(`Code execution error: ${errorMsg}`, {
          module: "CODEMODE" as const,
          operation: "executeCode",
          error: error instanceof Error ? error : undefined,
        });

        // Detect sandbox timeout errors and wrap as TimeoutError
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
    },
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
  pool.initialize();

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
