/**
 * db-mcp - Code Mode API Method Binding Helpers
 *
 * Extracted from api.ts to keep file size under 500 lines while providing
 * scope-denial stubs, context builders, dirty container guards, and audit hooks.
 */

import type { ToolDefinition, RequestContext } from "../types/index.js";
import { type AuditInterceptor, executeWithToolMetrics } from "../audit/interceptor.js";
import type { ApiBindingFn, ApiBindings } from "./types.js";
import { scopesGrantToolAccess } from "../auth/scopes/enforcement.js";
import {
  formatHandlerError,
  AuthorizationError,
  ValidationError,
} from "../utils/errors/index.js";
import { hasAnyDirtyContainerInValue, hasForbiddenOwnKey } from "../utils/type-guards.js";
import { normalizeParams } from "./normalization/index.js";
import { verifiedCleanTrustedRpcArgs } from "./normalization/single-arg/helpers.js";
import {
  PreNormalizedInvocation,
  attachPreResolvedPragmaIntent,
} from "./pre-normalized.js";
import { runInReadonlyContext } from "./readonly-context.js";

let trustedRpcDepth = 0;

export function runWithTrustedRpcInvocation<T>(fn: () => T): T {
  trustedRpcDepth++;
  try {
    return fn();
  } finally {
    trustedRpcDepth--;
  }
}

export function isTrustedRpcInvocation(): boolean {
  return trustedRpcDepth > 0;
}

export function hasForbiddenKeyFast(
  val: unknown,
  seen?: Set<object>,
): boolean {
  if (val === null || typeof val !== "object") {
    return false;
  }
  if (hasForbiddenOwnKey(val)) {
    return true;
  }
  if (seen !== undefined) {
    if (seen.has(val)) return false;
    seen.add(val);
  }
  if (Array.isArray(val)) {
    let nextSeen = seen;
    for (const item of val) {
      if (item !== null && typeof item === "object") {
        nextSeen ??= new Set<object>([val]);
        if (hasForbiddenKeyFast(item, nextSeen)) return true;
      }
    }
    return false;
  }
  if (val instanceof Map) {
    let nextSeen = seen;
    for (const [k, v] of val) {
      if (
        typeof k === "string" &&
        (k === "__proto__" || k === "constructor" || k === "prototype")
      ) {
        return true;
      }
      if (k !== null && typeof k === "object") {
        nextSeen ??= new Set<object>([val]);
        if (hasForbiddenKeyFast(k, nextSeen)) return true;
      }
      if (v !== null && typeof v === "object") {
        nextSeen ??= new Set<object>([val]);
        if (hasForbiddenKeyFast(v, nextSeen)) return true;
      }
    }
    return false;
  }
  if (val instanceof Set) {
    let nextSeen = seen;
    for (const item of val) {
      if (item !== null && typeof item === "object") {
        nextSeen ??= new Set<object>([val]);
        if (hasForbiddenKeyFast(item, nextSeen)) return true;
      }
    }
    return false;
  }
  if (
    ArrayBuffer.isView(val) ||
    val instanceof ArrayBuffer ||
    val instanceof Date ||
    val instanceof RegExp
  ) {
    return false;
  }
  let nextSeen = seen;
  for (const key in val) {
    if (!Object.hasOwn(val, key)) continue;
    const v: unknown = Reflect.get(val, key);
    if (v !== null && typeof v === "object") {
      nextSeen ??= new Set<object>([val]);
      if (hasForbiddenKeyFast(v, nextSeen)) return true;
    }
  }
  return false;
}

// [INVARIANT] Exempt tools whose handlers intentionally inspect arbitrary JS values
// or preserve tool-specific validation failure envelopes (`{ statementsExecuted: 0, results: [] }`).
const PRE_HANDLER_DIRTY_GUARD_EXEMPT_TOOLS = new Set([
  "sqlite_transaction_execute",
  "sqlite_json_valid",
]);

function buildScopeDeniedError(
  toolName: string,
  includeSuggestion: boolean,
): AuthorizationError {
  return new AuthorizationError(
    `Forbidden: Required scope for tool '${toolName}' not granted.`,
    "INSUFFICIENT_SCOPE",
    includeSuggestion
      ? {
          suggestion:
            "Authenticate with a token granting the required scope (read < write < admin).",
        }
      : undefined,
  );
}

async function executeScopeDeniedCall(
  toolName: string,
  args: unknown[],
  baseContext: RequestContext | undefined,
  auditInterceptor: AuditInterceptor | null,
  includeSuggestion: boolean,
): Promise<unknown> {
  const argsPayload =
    args.length === 1 ? args[0] : args.length > 1 ? args : {};
  const requestId = baseContext?.requestId ?? crypto.randomUUID();
  const denyFn = (): Promise<unknown> =>
    Promise.resolve(
      formatHandlerError(buildScopeDeniedError(toolName, includeSuggestion)),
    );

  if (auditInterceptor !== null) {
    return await auditInterceptor.around(
      toolName,
      argsPayload,
      requestId,
      denyFn,
      { skipSnapshot: true },
    );
  }

  return await executeWithToolMetrics(toolName, argsPayload, denyFn);
}

export interface CompiledSlotDescriptor {
  readonly kind: "bound" | "denied";
  readonly groupName: string;
  readonly invokedName: string;
  readonly tool: ToolDefinition;
  readonly isReadonly: boolean;
  readonly auditInterceptor: AuditInterceptor | null;
}

const slotDescriptorByFn = new WeakMap<ApiBindingFn, CompiledSlotDescriptor>();

export function getCompiledSlotDescriptor(
  fn: ApiBindingFn,
): CompiledSlotDescriptor | undefined {
  return slotDescriptorByFn.get(fn);
}

export function createScopeDeniedStub(
  toolName: string,
  baseContext: RequestContext | undefined,
  auditInterceptor: AuditInterceptor | null,
  tool?: ToolDefinition,
  groupName = "",
): ApiBindingFn {
  const fn: ApiBindingFn = (...args: unknown[]) =>
    executeScopeDeniedCall(toolName, args, baseContext, auditInterceptor, true);
  if (tool !== undefined) {
    slotDescriptorByFn.set(fn, {
      kind: "denied",
      groupName,
      invokedName: toolName,
      tool,
      isReadonly: false,
      auditInterceptor,
    });
  }
  return fn;
}

export function invokeScopeDeniedWithContext(
  toolName: string,
  args: unknown[],
  context: RequestContext,
  auditInterceptor: AuditInterceptor | null,
): Promise<unknown> {
  return executeScopeDeniedCall(
    toolName,
    args,
    context,
    auditInterceptor,
    true,
  );
}

function buildInvocationContext(
  baseContext: RequestContext | undefined,
  isReadonly: boolean,
): RequestContext {
  const effectiveReadonly = isReadonly || baseContext?.readonly === true;
  const context: RequestContext = {
    timestamp: baseContext?.timestamp ?? new Date(),
    requestId: baseContext?.requestId ?? crypto.randomUUID(),
    isCodeMode: true,
    ...(effectiveReadonly ? { readonly: true } : {}),
  };
  if (baseContext?.server !== undefined) context.server = baseContext.server;
  if (baseContext?.progressToken !== undefined) {
    context.progressToken = baseContext.progressToken;
  }
  if (baseContext?.auth !== undefined) context.auth = baseContext.auth;
  if (baseContext?.clientIp !== undefined) {
    context.clientIp = baseContext.clientIp;
  }
  return context;
}

function assertCleanToolInput(
  toolName: string,
  args: unknown[],
  normalizedParams: unknown,
  hasPreNormalized: boolean,
  isRpcTrusted: boolean,
): void {
  // [INVARIANT] Exempt tools (e.g., `sqlite_json_valid` validating arbitrary JS objects like Error/RegExp,
  // and `sqlite_transaction_execute` emitting `{ statementsExecuted: 0, results: [] }`) handle inputs directly.
  if (PRE_HANDLER_DIRTY_GUARD_EXEMPT_TOOLS.has(toolName)) {
    return;
  }
  if (isRpcTrusted) {
    if (
      (hasPreNormalized || args.length === 1) &&
      typeof normalizedParams === "object" &&
      normalizedParams !== null &&
      verifiedCleanTrustedRpcArgs.has(normalizedParams)
    ) {
      return;
    }
    const isForbidden = hasPreNormalized
      ? hasForbiddenKeyFast(normalizedParams)
      : args.some((arg) => hasForbiddenKeyFast(arg));
    if (isForbidden) {
      throw new ValidationError(
        "Invalid input: unsupported prototype, Symbol, or container properties detected",
      );
    }
    return;
  }
  const dirtySeen = new Set<object>();
  const hasDirty = hasPreNormalized
    ? hasAnyDirtyContainerInValue(normalizedParams, dirtySeen)
    : args.some((arg) => hasAnyDirtyContainerInValue(arg, dirtySeen)) ||
      hasAnyDirtyContainerInValue(normalizedParams, dirtySeen);
  if (hasDirty) {
    throw new ValidationError(
      "Invalid input: unsupported prototype, Symbol, or container properties detected",
    );
  }
}

export async function invokeBoundSlot(
  groupName: string,
  invokedName: string,
  tool: ToolDefinition,
  baseContext: RequestContext | undefined,
  isReadonly: boolean,
  auditInterceptor: AuditInterceptor | null,
  args: unknown[],
): Promise<unknown> {
  try {
    const firstArg: unknown = args.length === 1 ? args[0] : undefined;
    const preNormalized =
      firstArg instanceof PreNormalizedInvocation ? firstArg : undefined;
    const hasPreNormalized = preNormalized !== undefined;
    const isRpcTrusted =
      preNormalized !== undefined
        ? preNormalized.isRpcTrusted
        : isTrustedRpcInvocation();

    if (
      baseContext?.auth !== undefined &&
      !scopesGrantToolAccess(baseContext.auth.scopes ?? [], tool.name)
    ) {
      return await executeScopeDeniedCall(
        tool.name,
        preNormalized !== undefined ? [preNormalized.normalizedParams] : args,
        baseContext,
        auditInterceptor,
        false,
      );
    }

    const normalizedParams =
      preNormalized !== undefined
        ? preNormalized.normalizedParams
        : (normalizeParams(invokedName, args, groupName) ?? {});
    if (preNormalized?.pragmaIntent !== undefined) {
      attachPreResolvedPragmaIntent(
        normalizedParams,
        preNormalized.pragmaIntent,
      );
    }

    assertCleanToolInput(
      tool.name,
      args,
      normalizedParams,
      hasPreNormalized,
      isRpcTrusted,
    );

    const context = buildInvocationContext(baseContext, isReadonly);
    const invokeHandler = (): Promise<unknown> =>
      isReadonly
        ? runInReadonlyContext(() => tool.handler(normalizedParams, context))
        : tool.handler(normalizedParams, context);

    if (auditInterceptor !== null) {
      return await auditInterceptor.around(
        tool.name,
        normalizedParams,
        context.requestId,
        invokeHandler,
      );
    }

    return await executeWithToolMetrics(
      tool.name,
      normalizedParams,
      invokeHandler,
    );
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

export function createBoundMethod(
  groupName: string,
  invokedName: string,
  tool: ToolDefinition,
  baseContext: RequestContext | undefined,
  isReadonly: boolean,
  auditInterceptor: AuditInterceptor | null,
): ApiBindingFn {
  const fn: ApiBindingFn = (...args: unknown[]) =>
    invokeBoundSlot(
      groupName,
      invokedName,
      tool,
      baseContext,
      isReadonly,
      auditInterceptor,
      args,
    );
  slotDescriptorByFn.set(fn, {
    kind: "bound",
    groupName,
    invokedName,
    tool,
    isReadonly,
    auditInterceptor,
  });
  return fn;
}

const validatedBindingsCache = new WeakSet<ApiBindings>();

/**
 * Mark an ApiBindings proxy as already validated by CachedBindingsTemplate
 * so validateGroupNames() skips Object.keys() and preserves lazy group instantiation.
 */
export function markBindingsValidated(apiBindings: ApiBindings): void {
  validatedBindingsCache.add(apiBindings);
}

/** Check whether an ApiBindings proxy was pre-validated by CachedBindingsTemplate. */
export function isBindingsValidated(apiBindings: ApiBindings): boolean {
  return validatedBindingsCache.has(apiBindings);
}
