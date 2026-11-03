/**
 * db-mcp - Code Mode Readonly Guards
 *
 * Wraps write tools in the Code Mode API with readonly guard functions,
 * including specialized pragma and action-aware readonly guards.
 */

import type { SqliteAdapter } from "../sqlite-adapter.js";
import type { ToolDefinition } from "../../../types/index.js";
import {
  toolNameToMethodName,
  type SqliteApi,
} from "../../../codemode/api.js";
import { METHOD_ALIASES } from "../../../codemode/api-constants.js";
import { logger } from "../../../utils/logger/index.js";
import {
  ALLOWED_WRITE_PRAGMAS,
  getAttachedDatabaseNames,
  validateAndFormatPragmaValue,
} from "./admin/helpers.js";
import {
  createWalReadonlyGuard,
  createSpatialiteIndexReadonlyGuard,
  createMigrationRollbackReadonlyGuard,
} from "./codemode-readonly-action-guards.js";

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
export function createReadonlyGuard(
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

function createPragmaSettingsReadonlyGuard(
  methodName: string,
  originalMethod: ((...args: unknown[]) => Promise<unknown>) | undefined,
  adapter: SqliteAdapter | undefined,
): (...args: unknown[]) => Promise<unknown> {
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

  return async (...args: unknown[]) => {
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
      if (typeof arg2 === "object" && arg2 !== null && !Array.isArray(arg2)) {
        if (arg1 !== undefined && arg1 !== null && typeof arg1 !== "string") {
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
                (n) => n.toLowerCase() === c0 || n.toLowerCase() === c1,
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
}

function createPragmaOptimizeReadonlyGuard(
  methodName: string,
  originalMethod: ((...args: unknown[]) => Promise<unknown>) | undefined,
): (...args: unknown[]) => Promise<unknown> {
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

  return (...args: unknown[]) => {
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
}

/**
 * Wrap write methods in the API with readonly guards.
 * Methods are kept in help() output for discoverability but return
 * structured errors when invoked in readonly mode.
 */
export function wrapReadonlyGuards(
  api: SqliteApi,
  allTools: ToolDefinition[],
  bindings: Record<string, unknown>,
  adapter?: SqliteAdapter,
): void {
  const writeTools = allTools.filter(isWriteTool);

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
    const groupApi = Reflect.get(api, tool.group) as
      | Record<string, unknown>
      | undefined;

    let guard: (...args: unknown[]) => Promise<unknown>;
    if (tool.name === "sqlite_pragma_settings" && groupApi !== undefined) {
      const originalMethod = groupApi[methodName] as
        | ((...args: unknown[]) => Promise<unknown>)
        | undefined;
      guard = createPragmaSettingsReadonlyGuard(
        methodName,
        originalMethod,
        adapter,
      );
    } else if (
      tool.name === "sqlite_pragma_optimize" &&
      groupApi !== undefined
    ) {
      const originalMethod = groupApi[methodName] as
        | ((...args: unknown[]) => Promise<unknown>)
        | undefined;
      guard = createPragmaOptimizeReadonlyGuard(methodName, originalMethod);
    } else if (tool.name === "sqlite_wal" && groupApi !== undefined) {
      const originalMethod = groupApi[methodName] as
        | ((...args: unknown[]) => Promise<unknown>)
        | undefined;
      guard = createWalReadonlyGuard(
        methodName,
        originalMethod,
        createReadonlyGuard(methodName),
      );
    } else if (
      tool.name === "sqlite_spatialite_index" &&
      groupApi !== undefined
    ) {
      const originalMethod = groupApi[methodName] as
        | ((...args: unknown[]) => Promise<unknown>)
        | undefined;
      guard = createSpatialiteIndexReadonlyGuard(
        methodName,
        originalMethod,
        createReadonlyGuard(methodName),
      );
    } else if (
      tool.name === "sqlite_migration_rollback" &&
      groupApi !== undefined
    ) {
      guard = createMigrationRollbackReadonlyGuard(
        methodName,
        groupApi[methodName],
        createReadonlyGuard(methodName),
      );
    } else {
      guard = createReadonlyGuard(methodName);
    }

    if (groupApi !== undefined && typeof groupApi === "object") {
      if (methodName in groupApi) {
        groupApi[methodName] = guard;
      }

      const aliases = METHOD_ALIASES[tool.group];
      if (aliases) {
        for (const [aliasName, canonicalName] of Object.entries(aliases)) {
          if (canonicalName === methodName && aliasName in groupApi) {
            groupApi[aliasName] = guard;
          }
        }
      }
    }

    if (methodName in bindings) {
      bindings[methodName] = guard;
    }
  }
}
