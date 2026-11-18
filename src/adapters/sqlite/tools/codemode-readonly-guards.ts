/**
 * db-mcp - Code Mode Readonly Guards
 *
 * Wraps write tools and all shorthand/top-level aliases in the Code Mode API
 * with post-normalization readonly guard functions, followed by a fail-closed
 * function-reference sweep across every group object and top-level binding.
 */

import type { SqliteAdapter } from "../sqlite-adapter.js";
import type { ToolDefinition } from "../../../types/index.js";
import {
  toolNameToMethodName,
  type SqliteApi,
} from "../../../codemode/api.js";
import { METHOD_ALIASES } from "../../../codemode/api-constants.js";
import { normalizeParams } from "../../../codemode/normalization/index.js";
import { createReadonlyViolationResponse } from "../../../codemode/readonly-context.js";
import { logger } from "../../../utils/logger/index.js";
import { PragmaOptimizeCodeModeValidationSchema } from "../schemas/admin.js";
import { resolvePragmaSettingsIntent } from "./admin/pragma-settings.js";
import {
  createWalReadonlyGuard,
  createSpatialiteIndexReadonlyGuard,
  createMigrationRollbackReadonlyGuard,
} from "./codemode-readonly-action-guards.js";

const PRAGMA_OPTIMIZE_READONLY_SUGGESTION =
  "Remove readonly: true, set readonly: false, or pass a dry-run analysis mask with bit 0x01 set (e.g., mask: 1).";

type AsyncMethodFn = (...args: unknown[]) => Promise<unknown>;

function isAsyncMethodFn(val: unknown): val is AsyncMethodFn {
  return typeof val === "function";
}

function isObjectRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null;
}

/**
 * Check if a tool is a write tool (not read-safe).
 *
 * Fail-closed: tools are assumed to be write tools UNLESS explicitly
 * annotated with `readOnlyHint: true`. This prevents unannotated tools
 * from bypassing the readonly guard.
 */
export function isWriteTool(tool: ToolDefinition): boolean {
  if (tool.annotations?.readOnlyHint === true) return false;
  return true;
}

/**
 * Create a readonly guard stub that returns a structured error.
 */
export function createReadonlyGuard(methodName: string): AsyncMethodFn {
  return () => Promise.resolve(createReadonlyViolationResponse(methodName));
}

function createPragmaSettingsReadonlyGuard(
  invokedName: string,
  originalMethod: AsyncMethodFn | undefined,
  adapter: SqliteAdapter | undefined,
  groupName = "admin",
): AsyncMethodFn {
  return async (...rawArgs: unknown[]) => {
    let normalizedParams: unknown;
    try {
      normalizedParams = normalizeParams(invokedName, rawArgs, groupName) ?? {};
    } catch {
      return createReadonlyViolationResponse(invokedName);
    }

    let isMutating: boolean;
    try {
      const intent = await resolvePragmaSettingsIntent(
        normalizedParams,
        adapter,
        true,
      );
      isMutating = intent.isMutating;
    } catch {
      // Fail-closed when input fails validation or disambiguation in readonly mode
      isMutating = true;
    }

    if (isMutating) {
      return createReadonlyViolationResponse(invokedName);
    }

    if (originalMethod !== undefined) {
      return originalMethod(...rawArgs);
    }
    return createReadonlyViolationResponse(invokedName);
  };
}

function createPragmaOptimizeReadonlyGuard(
  invokedName: string,
  originalMethod: AsyncMethodFn | undefined,
  groupName = "admin",
): AsyncMethodFn {
  return (...rawArgs: unknown[]) => {
    let normalizedParams: unknown;
    try {
      normalizedParams = normalizeParams(invokedName, rawArgs, groupName) ?? {};
    } catch {
      return Promise.resolve(
        createReadonlyViolationResponse(
          invokedName,
          PRAGMA_OPTIMIZE_READONLY_SUGGESTION,
        ),
      );
    }

    const parsed =
      PragmaOptimizeCodeModeValidationSchema.safeParse(normalizedParams);
    const isDryRunAnalysis =
      parsed.success &&
      parsed.data.mask !== undefined &&
      parsed.data.mask >= 0 &&
      parsed.data.mask <= 2147483647 &&
      (Math.trunc(parsed.data.mask) & 0x01) !== 0;

    if (!isDryRunAnalysis) {
      return Promise.resolve(
        createReadonlyViolationResponse(
          invokedName,
          PRAGMA_OPTIMIZE_READONLY_SUGGESTION,
        ),
      );
    }

    if (originalMethod !== undefined) {
      return originalMethod(...rawArgs);
    }
    return Promise.resolve(
      createReadonlyViolationResponse(
        invokedName,
        PRAGMA_OPTIMIZE_READONLY_SUGGESTION,
      ),
    );
  };
}

function buildReadonlyGuardForTool(
  tool: ToolDefinition,
  invokedName: string,
  originalMethod: AsyncMethodFn | undefined,
  adapter: SqliteAdapter | undefined,
): AsyncMethodFn {
  const fallback = createReadonlyGuard(invokedName);
  switch (tool.name) {
    case "sqlite_pragma_settings":
      return createPragmaSettingsReadonlyGuard(
        invokedName,
        originalMethod,
        adapter,
        tool.group,
      );
    case "sqlite_pragma_optimize":
      return createPragmaOptimizeReadonlyGuard(
        invokedName,
        originalMethod,
        tool.group,
      );
    case "sqlite_wal":
      return createWalReadonlyGuard(
        invokedName,
        originalMethod,
        fallback,
        tool.group,
      );
    case "sqlite_spatialite_index":
      return createSpatialiteIndexReadonlyGuard(
        invokedName,
        originalMethod,
        fallback,
        tool.group,
      );
    case "sqlite_migration_rollback":
      return createMigrationRollbackReadonlyGuard(
        invokedName,
        originalMethod,
        fallback,
        tool.group,
      );
    default:
      return fallback;
  }
}

/**
 * Wrap write methods and all shorthand/top-level aliases in the API with readonly guards.
 * Methods are kept in help() output for discoverability but return structured errors
 * when invoked in readonly mode.
 */
export function wrapReadonlyGuards(
  api: SqliteApi,
  allTools: ToolDefinition[],
  bindings: Record<string, unknown>,
  adapter?: SqliteAdapter,
): void {
  const writeTools = allTools.filter(isWriteTool);
  const unguardedFnRegistry = new Map<AsyncMethodFn, ToolDefinition>();

  for (const tool of writeTools) {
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
    const rawGroup: unknown = Reflect.get(api, tool.group);
    const groupApi = isObjectRecord(rawGroup) ? rawGroup : undefined;

    const originalCanonical =
      groupApi !== undefined && isAsyncMethodFn(groupApi[methodName])
        ? groupApi[methodName]
        : undefined;
    if (originalCanonical !== undefined) {
      unguardedFnRegistry.set(originalCanonical, tool);
    }

    const canonicalGuard = buildReadonlyGuardForTool(
      tool,
      methodName,
      originalCanonical,
      adapter,
    );

    if (groupApi !== undefined) {
      if (methodName in groupApi) {
        groupApi[methodName] = canonicalGuard;
      }

      const aliases = METHOD_ALIASES[tool.group];
      if (aliases !== undefined) {
        for (const [aliasName, canonicalName] of Object.entries(aliases)) {
          if (canonicalName === methodName && aliasName in groupApi) {
            const originalAlias = isAsyncMethodFn(groupApi[aliasName])
              ? groupApi[aliasName]
              : originalCanonical;
            if (originalAlias !== undefined) {
              unguardedFnRegistry.set(originalAlias, tool);
            }
            groupApi[aliasName] = buildReadonlyGuardForTool(
              tool,
              aliasName,
              originalAlias,
              adapter,
            );
          }
        }
      }
    }

    if (methodName in bindings) {
      bindings[methodName] = canonicalGuard;
    }
  }

  // [INVARIANT] Fail-closed reference sweep: guarantee zero unguarded write function
  // references survive under any top-level or group alias on `api` or `bindings`.
  if (unguardedFnRegistry.size > 0) {
    for (const group of api.getGroups()) {
      const rawGroup: unknown = Reflect.get(api, group);
      if (isObjectRecord(rawGroup)) {
        for (const [key, val] of Object.entries(rawGroup)) {
          if (key !== "help" && isAsyncMethodFn(val)) {
            const matchedTool = unguardedFnRegistry.get(val);
            if (matchedTool !== undefined) {
              rawGroup[key] = buildReadonlyGuardForTool(
                matchedTool,
                key,
                val,
                adapter,
              );
            }
          }
        }
      }
    }

    for (const [key, val] of Object.entries(bindings)) {
      if (key !== "help" && key !== "reportProgress" && isAsyncMethodFn(val)) {
        const matchedTool = unguardedFnRegistry.get(val);
        if (matchedTool !== undefined) {
          bindings[key] = buildReadonlyGuardForTool(
            matchedTool,
            key,
            val,
            adapter,
          );
        }
      } else if (isObjectRecord(val)) {
        for (const [subKey, subVal] of Object.entries(val)) {
          if (subKey !== "help" && isAsyncMethodFn(subVal)) {
            const matchedTool = unguardedFnRegistry.get(subVal);
            if (matchedTool !== undefined) {
              val[subKey] = buildReadonlyGuardForTool(
                matchedTool,
                subKey,
                subVal,
                adapter,
              );
            }
          }
        }
      }
    }
  }
}
