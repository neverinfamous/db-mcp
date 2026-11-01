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
import {
  createSqliteApi,
  toolNameToMethodName,
  type SqliteApi,
} from "../../../codemode/api.js";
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
  ExecuteCodeOutputSchema,
} from "../schemas/codemode.js";
import { hasWriteScope } from "../../../auth/scopes/validation.js";
import { getAccessibleTools } from "../../../auth/scopes/enforcement.js";
import {
  ALLOWED_WRITE_PRAGMAS,
  getAttachedDatabaseNames,
  validateAndFormatPragmaValue,
} from "./admin/helpers.js";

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
    requiredScopes: ["write"],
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
        const parsed = ExecuteCodeSchema.parse(params);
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

        // Check rate limit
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
            
        // Enforce user scope matching so write users can't execute admin tools via Code Mode
        const effectiveScopes = _context.auth !== undefined ? (_context.auth.scopes ?? []) : ["admin"];
        const accessibleToolNames = new Set(getAccessibleTools(effectiveScopes));
        
        const allTools = baseTools.filter(t => {
          const bareName = t.name.startsWith("sqlite_") ? t.name.slice(7) : t.name;
          return accessibleToolNames.has(bareName) || accessibleToolNames.has(t.name);
        });
        
        const api = createSqliteApi(allTools, _context);
        const bindings = api.createSandboxBindings();

        // If readonly, wrap write methods with guards that return
        // structured errors instead of executing
        if (isReadonly) {
          wrapReadonlyGuards(api, allTools, bindings, adapter);
        }
        // Execute in sandbox
        if (!pool) {
          throw new DbMcpError(
            "Sandbox pool not initialized",
            "CODEMODE_POOL_UNINITIALIZED",
            ErrorCategory.INTERNAL,
          );
        }

        const result = await pool.execute(code, bindings, timeoutMs);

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
          logger.warn("Code Mode leaked an active transaction. Automatically rolling back.", {
            module: "CODEMODE" as const,
            operation: "executeCode",
          });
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
          ...(result.success ? {} : {
            code: "CODEMODE_EXECUTION_ERROR",
            category: "execution",
            recoverable: false,
            suggestion: "Check your code for syntax errors, infinite loops, or invalid operations.",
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
            logger.warn("Code Mode leaked an active transaction on error. Automatically rolling back.", {
              module: "CODEMODE" as const,
              operation: "executeCode",
            });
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
// Readonly Guards
// =============================================================================

/**
 * Check if a tool is a write tool (not read-safe).
 *
 * Fail-closed: tools are assumed to be write tools UNLESS explicitly
 * annotated with `readOnlyHint: true`. This prevents unannotated tools
 * from bypassing the readonly guard.
 */
function isWriteTool(tool: ToolDefinition): boolean {
  // Only explicitly read-only tools are exempt
  if (tool.annotations?.readOnlyHint === true) return false;
  // Everything else (readOnlyHint: false, undefined, or missing annotations) is a write tool
  return true;
}

/**
 * Create a readonly guard stub that returns a structured error.
 */
function createReadonlyGuard(
  methodName: string,
): (...args: unknown[]) => Promise<unknown> {
  return () =>
    Promise.resolve({
      success: false,
      error: `Method '${methodName}' is not available in readonly mode. Set readonly: false to use write operations.`,
      code: "CODEMODE_READONLY_VIOLATION",
      category: "permission",
      suggestion:
        "Remove readonly: true or set readonly: false to access write operations.",
      recoverable: false,
    });
}

import { METHOD_ALIASES } from "../../../codemode/api-constants.js";

/**
 * Wrap write methods in the API with readonly guards.
 * Methods are kept in help() output for discoverability but return
 * structured errors when invoked in readonly mode.
 */
function wrapReadonlyGuards(
  api: SqliteApi,
  allTools: ToolDefinition[],
  bindings: Record<string, unknown>,
  adapter?: SqliteAdapter,
): void {
  const writeTools = allTools.filter(isWriteTool);

  for (const tool of writeTools) {
    // Defense-in-depth: warn about unannotated tools that are blocked
    if (!tool.annotations) {
      logger.warn(
        `Tool '${tool.name}' has no annotations — blocked in readonly mode (add annotations)`,
        {
          module: "CODEMODE" as const,
          operation: "readonlyGuard",
        },
      );
    }

    const methodName = toolNameToMethodName(tool.name, tool.group);

    // Replace on the group API object
    const groupApi = Reflect.get(api, tool.group) as
      | Record<string, unknown>
      | undefined;

    let guard: (...args: unknown[]) => Promise<unknown>;
    if (tool.name === "sqlite_pragma_settings" && groupApi !== undefined) {
      const originalMethod = groupApi[methodName] as
        | ((...args: unknown[]) => Promise<unknown>)
        | undefined;
      const mutatingReadlessPragmas = new Set([
        "wal_checkpoint",
        "incremental_vacuum",
        "optimize",
        "shrink_memory",
      ]);
      const hasWriteProp = (obj: object): boolean =>
        ("value" in obj && obj.value !== undefined && obj.value !== null) ||
        ("newValue" in obj &&
          obj.newValue !== undefined &&
          obj.newValue !== null) ||
        ("new_value" in obj &&
          obj.new_value !== undefined &&
          obj.new_value !== null) ||
        ("val" in obj && obj.val !== undefined && obj.val !== null);
      const extractObjPragma = (obj: object): string | undefined => {
        if ("pragma" in obj && typeof obj.pragma === "string") return obj.pragma;
        if ("name" in obj && typeof obj.name === "string") return obj.name;
        if ("setting" in obj && typeof obj.setting === "string") {
          return obj.setting;
        }
        return undefined;
      };
      const cleanPragmaToken = (s: string): string =>
        s
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim()
          .toLowerCase();
      const isMutatingPragmaStr = (s: string): boolean => {
        const parts = s.trim().split(".");
        const baseName = (parts.length === 2 ? parts[1] : parts[0]) ?? "";
        return mutatingReadlessPragmas.has(cleanPragmaToken(baseName));
      };
      guard = async (...args: unknown[]) => {
        let isWrite = false;
        for (const arg of args) {
          if (typeof arg === "string" && isMutatingPragmaStr(arg)) {
            isWrite = true;
            break;
          }
          if (typeof arg === "object" && arg !== null && !Array.isArray(arg)) {
            const p = extractObjPragma(arg);
            if (p !== undefined && isMutatingPragmaStr(p)) {
              isWrite = true;
              break;
            }
            if (hasWriteProp(arg)) {
              isWrite = true;
              break;
            }
          }
        }
        if (!isWrite && args.length >= 3) {
          const arg1 = args[1];
          const arg2 = args[2];
          if (
            typeof arg2 === "object" &&
            arg2 !== null &&
            !Array.isArray(arg2)
          ) {
            if (
              arg1 !== undefined &&
              arg1 !== null &&
              typeof arg1 !== "string"
            ) {
              isWrite = true;
            }
          } else if (
            arg1 !== undefined &&
            arg1 !== null &&
            arg2 !== undefined &&
            arg2 !== null
          ) {
            isWrite = true;
          }
        } else if (!isWrite && args.length === 2) {
          const arg0 = args[0];
          const arg1 = args[1];
          if (
            arg1 !== undefined &&
            arg1 !== null &&
            (typeof arg1 !== "object" || Array.isArray(arg1))
          ) {
            if (typeof arg0 === "string" && typeof arg1 === "string") {
              const c0 = cleanPragmaToken(arg0);
              const c1 = cleanPragmaToken(arg1);
              if (
                c0 !== "main" &&
                c0 !== "temp" &&
                c1 !== "main" &&
                c1 !== "temp"
              ) {
                let isValidWriteVal = false;
                if (ALLOWED_WRITE_PRAGMAS.has(c0)) {
                  try {
                    validateAndFormatPragmaValue(c0, c0, arg1);
                    isValidWriteVal = true;
                  } catch {
                    isValidWriteVal = false;
                  }
                }
                if (isValidWriteVal) {
                  isWrite = true;
                } else if (adapter !== undefined) {
                  const dbNames = await getAttachedDatabaseNames(adapter);
                  const isAttachedPair = dbNames.some(
                    (n) =>
                      n.toLowerCase() === c0 || n.toLowerCase() === c1,
                  );
                  if (!isAttachedPair) {
                    isWrite = true;
                  }
                } else {
                  isWrite = true;
                }
              }
            } else {
              isWrite = true;
            }
          }
        }
        if (isWrite) {
          return {
            success: false,
            error: `Method '${methodName}' is not available in readonly mode. Set readonly: false to use write operations.`,
            code: "CODEMODE_READONLY_VIOLATION",
            category: "permission",
            suggestion:
              "Remove readonly: true or set readonly: false to access write operations.",
            recoverable: false,
          };
        }
        if (originalMethod !== undefined) {
          return originalMethod(...args);
        }
        return createReadonlyGuard(methodName)(...args);
      };
    } else if (
      tool.name === "sqlite_pragma_optimize" &&
      groupApi !== undefined
    ) {
      const originalMethod = groupApi[methodName] as
        | ((...args: unknown[]) => Promise<unknown>)
        | undefined;
      const parseMask = (val: unknown): number | undefined => {
        if (typeof val === "number" && Number.isInteger(val)) return val;
        if (typeof val === "bigint") {
          const num = Number(val);
          return Number.isSafeInteger(num) ? num : undefined;
        }
        if (typeof val === "string" && /^\d+$/.test(val.trim())) {
          return Number(val.trim());
        }
        return undefined;
      };
      const extractMaskFromArg = (arg: unknown): number | undefined => {
        if (typeof arg === "object" && arg !== null && !Array.isArray(arg)) {
          if ("mask" in arg) {
            return parseMask(arg.mask);
          }
          return undefined;
        }
        return parseMask(arg);
      };
      guard = (...args: unknown[]) => {
        let maskVal: number | undefined;
        for (const arg of args) {
          maskVal = extractMaskFromArg(arg);
          if (maskVal !== undefined) break;
        }
        const isDryRunAnalysis =
          maskVal !== undefined &&
          maskVal >= 0 &&
          maskVal <= 2147483647 &&
          (maskVal & 0x01) !== 0;
        if (!isDryRunAnalysis) {
          return Promise.resolve({
            success: false,
            error: `Method '${methodName}' is not available in readonly mode. Set readonly: false to use write operations.`,
            code: "CODEMODE_READONLY_VIOLATION",
            category: "permission",
            suggestion:
              "Remove readonly: true, set readonly: false, or pass a dry-run analysis mask with bit 0x01 set (e.g., mask: 1).",
            recoverable: false,
          });
        }
        if (originalMethod !== undefined) {
          return originalMethod(...args);
        }
        return Promise.resolve(createReadonlyGuard(methodName)(...args));
      };
    } else if (tool.name === "sqlite_wal" && groupApi !== undefined) {
      const originalMethod = groupApi[methodName] as
        | ((...args: unknown[]) => Promise<unknown>)
        | undefined;
      const extractWalActionFromObj = (obj: object): unknown => {
        const rawAction = "action" in obj ? obj.action : undefined;
        const rawOp = "operation" in obj ? obj.operation : undefined;
        if (
          rawAction !== undefined &&
          rawAction !== null &&
          !(
            typeof rawAction === "string" &&
            rawAction.trim() === "" &&
            rawOp !== undefined &&
            rawOp !== null
          )
        ) {
          return rawAction;
        }
        if (rawOp !== undefined && rawOp !== null) {
          return rawOp;
        }
        return rawAction;
      };
      guard = (...args: unknown[]) => {
        let action: unknown = undefined;
        if (args.length > 0) {
          const arg0 = args[0];
          if (typeof arg0 === "string") {
            const norm0 = arg0
              .trim()
              .replace(/^["'`[]|["'`\]]$/g, "")
              .trim()
              .toLowerCase();
            if (
              !["status", "enable", "disable", "checkpoint"].includes(norm0) &&
              args.length >= 2
            ) {
              const arg1 = args[1];
              if (typeof arg1 === "string") {
                action = arg1;
              } else if (
                typeof arg1 === "object" &&
                arg1 !== null &&
                !Array.isArray(arg1)
              ) {
                action = extractWalActionFromObj(arg1) ?? arg0;
              } else {
                action = arg0;
              }
            } else {
              action = arg0;
            }
          } else if (
            typeof arg0 === "object" &&
            arg0 !== null &&
            !Array.isArray(arg0)
          ) {
            action = extractWalActionFromObj(arg0);
          }
        }
        const normalizedAction =
          typeof action === "string"
            ? action
                .trim()
                .replace(/^["'`[]|["'`\]]$/g, "")
                .trim()
                .toLowerCase()
            : "";
        const isWrite = normalizedAction !== "status";
        if (isWrite) {
          return Promise.resolve({
            success: false,
            error: `Method '${methodName}' is not available in readonly mode. Set readonly: false to use write operations.`,
            code: "CODEMODE_READONLY_VIOLATION",
            category: "permission",
            suggestion:
              "Remove readonly: true or set readonly: false to access write operations.",
            recoverable: false,
          });
        }
        if (originalMethod !== undefined) {
          return originalMethod(...args);
        }
        return Promise.resolve(createReadonlyGuard(methodName)(...args));
      };
    } else if (tool.name === "sqlite_spatialite_index" && groupApi !== undefined) {
      const originalMethod = groupApi[methodName] as
        | ((...args: unknown[]) => Promise<unknown>)
        | undefined;
      const extractActionProp = (obj: object): unknown => {
        const keys = [
          "action",
          "operation",
          "op",
          "act",
          "mode",
          "type",
        ] as const;
        let fallback: unknown = undefined;
        for (const k of keys) {
          if (k in obj) {
            const val: unknown = Reflect.get(obj, k);
            if (val !== undefined && val !== null) {
              if (typeof val !== "string" || val.trim() !== "") {
                return val;
              }
              if (fallback === undefined) fallback = val;
            }
          }
        }
        return fallback;
      };
      const normalizeActionStr = (val: unknown): string | undefined => {
        if (typeof val !== "string") return undefined;
        return val
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim()
          .toLowerCase();
      };
      const isRecognizedIndexAction = (val: unknown): boolean => {
        const norm = normalizeActionStr(val);
        return (
          norm !== undefined && ["create", "drop", "check"].includes(norm)
        );
      };
      guard = (...args: unknown[]) => {
        let action: unknown = undefined;
        if (args.length > 0) {
          const arg0 = args[0];
          const lastArg = args[args.length - 1];
          if (
            typeof arg0 === "object" &&
            arg0 !== null &&
            !Array.isArray(arg0)
          ) {
            action = extractActionProp(arg0);
          } else {
            if (
              args.length >= 2 &&
              typeof lastArg === "object" &&
              lastArg !== null &&
              !Array.isArray(lastArg)
            ) {
              action = extractActionProp(lastArg);
            }
            if (action === undefined) {
              const matchedPosAction = args.find((a) =>
                isRecognizedIndexAction(a),
              );
              if (matchedPosAction !== undefined) {
                action = matchedPosAction;
              } else if (args.length >= 3 && typeof args[2] === "string") {
                action = args[2];
              }
            }
          }
        }
        const isWrite = normalizeActionStr(action) !== "check";
        if (isWrite) {
          return Promise.resolve({
            success: false,
            error: `Method '${methodName}' is not available in readonly mode. Set readonly: false to use write operations.`,
            code: "CODEMODE_READONLY_VIOLATION",
            category: "permission",
            suggestion:
              "Remove readonly: true or set readonly: false to access write operations.",
            recoverable: false,
          });
        }
        if (originalMethod !== undefined) {
          return originalMethod(...args);
        }
        return Promise.resolve(createReadonlyGuard(methodName)(...args));
      };
    } else if (tool.name === "sqlite_migration_rollback" && groupApi !== undefined) {
      const originalMethod = groupApi[methodName];
      const isTruthyDryRun = (val: unknown): boolean =>
        val === true ||
        (typeof val === "string" &&
          val
            .trim()
            .replace(/^["'`]+|["'`]+$/g, "")
            .trim()
            .toLowerCase() === "true");
      const extractDryRunProp = (obj: object): unknown => {
        if ("dryRun" in obj && obj.dryRun !== undefined) return obj.dryRun;
        if ("dry_run" in obj && obj.dry_run !== undefined) return obj.dry_run;
        return undefined;
      };
      guard = (...args: unknown[]) => {
        let dryRun: unknown = undefined;
        if (args.length > 0) {
          const arg0 = args[0];
          const lastArg = args[args.length - 1];
          if (
            typeof arg0 === "object" &&
            arg0 !== null &&
            !Array.isArray(arg0)
          ) {
            dryRun = extractDryRunProp(arg0);
          } else if (args.length === 1 && isTruthyDryRun(arg0)) {
            dryRun = arg0;
          } else if (
            args.length >= 2 &&
            typeof lastArg === "object" &&
            lastArg !== null &&
            !Array.isArray(lastArg)
          ) {
            dryRun = extractDryRunProp(lastArg);
            if (dryRun === undefined) {
              dryRun = isTruthyDryRun(args[1])
                ? args[1]
                : isTruthyDryRun(arg0)
                  ? arg0
                  : undefined;
            }
          } else if (args.length === 2) {
            dryRun = isTruthyDryRun(args[1])
              ? args[1]
              : isTruthyDryRun(arg0)
                ? arg0
                : undefined;
          } else if (args.length >= 3) {
            dryRun = isTruthyDryRun(args[2])
              ? args[2]
              : isTruthyDryRun(args[1])
                ? args[1]
                : isTruthyDryRun(arg0)
                  ? arg0
                  : undefined;
          }
        }
        if (!isTruthyDryRun(dryRun)) {
          return Promise.resolve({
            success: false,
            error: `Method '${methodName}' is not available in readonly mode. Set readonly: false to use write operations.`,
            code: "CODEMODE_READONLY_VIOLATION",
            category: "permission",
            suggestion:
              "Remove readonly: true or set readonly: false to access write operations.",
            recoverable: false,
          });
        }
        if (typeof originalMethod === "function") {
          return (originalMethod as (...fnArgs: unknown[]) => Promise<unknown>)(
            ...args,
          );
        }
        return Promise.resolve(createReadonlyGuard(methodName)(...args));
      };
    } else {
      guard = createReadonlyGuard(methodName);
    }

    if (
      groupApi !== undefined &&
      typeof groupApi === "object"
    ) {
      if (methodName in groupApi) {
        groupApi[methodName] = guard;
      }
      
      // Protect aliases mapped to this canonical method
      const aliases = METHOD_ALIASES[tool.group];
      if (aliases) {
        for (const [aliasName, canonicalName] of Object.entries(aliases)) {
          if (canonicalName === methodName && aliasName in groupApi) {
            groupApi[aliasName] = guard;
          }
        }
      }
    }

    // Replace on top-level bindings if aliased there
    if (methodName in bindings) {
      bindings[methodName] = guard;
    }
  }
}

// =============================================================================
// Pool Management
// =============================================================================

/**
 * Initialize the sandbox pool.
 * Reads CODEMODE_ISOLATION env var to select sandbox mode.
 */
function initializePool(): void {
  // isolate mode provides true C++ V8 isolate separation where host prototypes
  // are inaccessible by design. It is vastly superior to worker mode for untrusted code.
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
