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
import { isTrustedRpcInvocation } from "../../../codemode/api-binding-helpers.js";
import { PreNormalizedInvocation } from "../../../codemode/pre-normalized.js";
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

const ALIASES_BY_GROUP_AND_CANONICAL = new Map<
  string,
  Map<string, readonly string[]>
>();
for (const [groupName, groupAliases] of Object.entries(METHOD_ALIASES)) {
  const byCanonical = new Map<string, string[]>();
  for (const [aliasName, canonicalName] of Object.entries(groupAliases)) {
    let list = byCanonical.get(canonicalName);
    if (list === undefined) {
      list = [];
      byCanonical.set(canonicalName, list);
    }
    list.push(aliasName);
  }
  ALIASES_BY_GROUP_AND_CANONICAL.set(groupName, byCanonical);
}

type AsyncMethodFn = (...args: unknown[]) => Promise<unknown>;

export type HybridReadonlyGuardKind =
  | "pragma_settings"
  | "pragma_optimize"
  | "wal"
  | "spatialite_index"
  | "migration_rollback";

export interface ReadonlyGuardDescriptor {
  readonly kind: HybridReadonlyGuardKind | "blocked";
  readonly invokedName: string;
  readonly groupName: string;
  readonly originalMethod?: AsyncMethodFn | undefined;
}

const wrappedReadonlyGuards = new WeakSet<AsyncMethodFn>();
const readonlyDescriptorByFn = new WeakMap<
  AsyncMethodFn,
  ReadonlyGuardDescriptor
>();

export function getReadonlyGuardDescriptor(
  fn: AsyncMethodFn,
): ReadonlyGuardDescriptor | undefined {
  return readonlyDescriptorByFn.get(fn);
}

function registerReadonlyGuard(
  guard: AsyncMethodFn,
  descriptor: ReadonlyGuardDescriptor,
): AsyncMethodFn {
  wrappedReadonlyGuards.add(guard);
  readonlyDescriptorByFn.set(guard, descriptor);
  return guard;
}

function isAsyncMethodFn(val: unknown): val is AsyncMethodFn {
  return typeof val === "function";
}

import { isRecord } from "../../../utils/type-guards.js";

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
    const isRpcTrusted = isTrustedRpcInvocation();
    let normalizedParams: unknown;
    try {
      normalizedParams = normalizeParams(invokedName, rawArgs, groupName) ?? {};
    } catch {
      return createReadonlyViolationResponse(invokedName);
    }

    let intent;
    try {
      intent = await resolvePragmaSettingsIntent(
        normalizedParams,
        adapter,
        true,
      );
    } catch {
      // Fail-closed when input fails validation or disambiguation in readonly mode
      return createReadonlyViolationResponse(invokedName);
    }

    if (intent.isMutating) {
      return createReadonlyViolationResponse(invokedName);
    }

    if (originalMethod !== undefined) {
      return originalMethod(
        new PreNormalizedInvocation(normalizedParams, isRpcTrusted, intent),
      );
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
    const isRpcTrusted = isTrustedRpcInvocation();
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
      return originalMethod(
        new PreNormalizedInvocation(normalizedParams, isRpcTrusted),
      );
    }
    return Promise.resolve(
      createReadonlyViolationResponse(
        invokedName,
        PRAGMA_OPTIMIZE_READONLY_SUGGESTION,
      ),
    );
  };
}

export function createHybridReadonlyGuardFromKind(
  kind: HybridReadonlyGuardKind,
  invokedName: string,
  groupName: string,
  originalMethod: AsyncMethodFn | undefined,
  adapter: SqliteAdapter | undefined,
  fallback: AsyncMethodFn,
): AsyncMethodFn {
  switch (kind) {
    case "pragma_settings":
      return createPragmaSettingsReadonlyGuard(
        invokedName,
        originalMethod,
        adapter,
        groupName,
      );
    case "pragma_optimize":
      return createPragmaOptimizeReadonlyGuard(
        invokedName,
        originalMethod,
        groupName,
      );
    case "wal":
      return createWalReadonlyGuard(
        invokedName,
        originalMethod,
        fallback,
        groupName,
      );
    case "spatialite_index":
      return createSpatialiteIndexReadonlyGuard(
        invokedName,
        originalMethod,
        fallback,
        groupName,
      );
    case "migration_rollback":
      return createMigrationRollbackReadonlyGuard(
        invokedName,
        originalMethod,
        fallback,
        groupName,
      );
  }
}

const HYBRID_READONLY_KIND_BY_TOOL: Readonly<Record<string, HybridReadonlyGuardKind>> = {
  sqlite_pragma_settings: "pragma_settings",
  sqlite_pragma_optimize: "pragma_optimize",
  sqlite_wal: "wal",
  sqlite_spatialite_index: "spatialite_index",
  sqlite_migration_rollback: "migration_rollback",
};

function buildReadonlyGuardForTool(
  tool: ToolDefinition,
  invokedName: string,
  originalMethod: AsyncMethodFn | undefined,
  adapter: SqliteAdapter | undefined,
): AsyncMethodFn {
  if (originalMethod !== undefined && wrappedReadonlyGuards.has(originalMethod)) {
    return originalMethod;
  }
  const fallback = createReadonlyGuard(invokedName);
  const kind = HYBRID_READONLY_KIND_BY_TOOL[tool.name];
  if (kind !== undefined) {
    return registerReadonlyGuard(
      createHybridReadonlyGuardFromKind(
        kind,
        invokedName,
        tool.group,
        originalMethod,
        adapter,
        fallback,
      ),
      {
        kind,
        invokedName,
        groupName: tool.group,
        originalMethod,
      },
    );
  }
  return registerReadonlyGuard(fallback, {
    kind: "blocked",
    invokedName,
    groupName: tool.group,
  });
}

function wrapGroupAliases(
  groupApi: Record<string, unknown>,
  tool: ToolDefinition,
  methodName: string,
  originalCanonical: AsyncMethodFn | undefined,
  adapter: SqliteAdapter | undefined,
  unguardedFnRegistry: Map<AsyncMethodFn, ToolDefinition>,
): void {
  const aliasNames = ALIASES_BY_GROUP_AND_CANONICAL.get(tool.group)?.get(methodName);
  if (aliasNames === undefined) {
    return;
  }
  for (const aliasName of aliasNames) {
    if (!(aliasName in groupApi)) {
      continue;
    }
    const aliasVal = groupApi[aliasName];
    const originalAlias = isAsyncMethodFn(aliasVal)
      ? aliasVal
      : originalCanonical;
    if (originalAlias !== undefined && !wrappedReadonlyGuards.has(originalAlias)) {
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

function wrapSingleToolReadonly(
  api: SqliteApi,
  tool: ToolDefinition,
  bindings: Record<string, unknown>,
  adapter: SqliteAdapter | undefined,
  unguardedFnRegistry: Map<AsyncMethodFn, ToolDefinition>,
): void {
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
  const groupApi = isRecord(rawGroup) ? rawGroup : undefined;

  const canonicalVal = groupApi?.[methodName];
  const originalCanonical = isAsyncMethodFn(canonicalVal)
    ? canonicalVal
    : undefined;
  if (
    originalCanonical !== undefined &&
    !wrappedReadonlyGuards.has(originalCanonical)
  ) {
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
    wrapGroupAliases(
      groupApi,
      tool,
      methodName,
      originalCanonical,
      adapter,
      unguardedFnRegistry,
    );
  }

  if (methodName in bindings) {
    bindings[methodName] = canonicalGuard;
  }
}

function sweepRecordMethods(
  target: Record<string, unknown>,
  excludedKeys: ReadonlySet<string>,
  unguardedFnRegistry: Map<AsyncMethodFn, ToolDefinition>,
  adapter: SqliteAdapter | undefined,
): void {
  for (const [key, val] of Object.entries(target)) {
    if (excludedKeys.has(key) || !isAsyncMethodFn(val)) {
      continue;
    }
    const matchedTool = unguardedFnRegistry.get(val);
    if (matchedTool !== undefined) {
      target[key] = buildReadonlyGuardForTool(matchedTool, key, val, adapter);
    }
  }
}

const HELP_ONLY_EXCLUDED = new Set(["help"]);
const BINDINGS_EXCLUDED = new Set(["help", "reportProgress"]);

function sweepUnguardedFunctions(
  api: SqliteApi,
  bindings: Record<string, unknown>,
  adapter: SqliteAdapter | undefined,
  unguardedFnRegistry: Map<AsyncMethodFn, ToolDefinition>,
): void {
  if (unguardedFnRegistry.size === 0) {
    return;
  }
  const visitedRecords = new Set<Record<string, unknown>>();
  for (const group of api.getGroups()) {
    const rawGroup: unknown = Reflect.get(api, group);
    if (isRecord(rawGroup) && !visitedRecords.has(rawGroup)) {
      visitedRecords.add(rawGroup);
      sweepRecordMethods(rawGroup, HELP_ONLY_EXCLUDED, unguardedFnRegistry, adapter);
    }
  }
  if (!visitedRecords.has(bindings)) {
    visitedRecords.add(bindings);
    sweepRecordMethods(bindings, BINDINGS_EXCLUDED, unguardedFnRegistry, adapter);
  }
  for (const val of Object.values(bindings)) {
    if (isRecord(val) && !visitedRecords.has(val)) {
      visitedRecords.add(val);
      sweepRecordMethods(val, HELP_ONLY_EXCLUDED, unguardedFnRegistry, adapter);
    }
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
    wrapSingleToolReadonly(api, tool, bindings, adapter, unguardedFnRegistry);
  }

  // [INVARIANT] Fail-closed reference sweep: guarantee zero unguarded write function
  // references survive under any top-level or group alias on `api` or `bindings`.
  sweepUnguardedFunctions(api, bindings, adapter, unguardedFnRegistry);
}
