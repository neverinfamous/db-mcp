/**
 * db-mcp - Code Mode API Method Binding Helpers
 *
 * Extracted from api.ts to keep file size under 500 lines while providing
 * scope-denial stubs, context builders, dirty container guards, and audit hooks.
 */

import type { ToolDefinition, RequestContext } from "../types/index.js";
import { type AuditInterceptor, executeWithToolMetrics } from "../audit/interceptor.js";
import type { ApiBindingFn } from "./types.js";
import { scopesGrantToolAccess } from "../auth/scopes/enforcement.js";
import {
  formatHandlerError,
  AuthorizationError,
  ValidationError,
} from "../utils/errors/index.js";
import { hasAnyDirtyContainerInValue } from "../utils/type-guards.js";
import { normalizeParams } from "./normalization/index.js";
import { runInReadonlyContext } from "./readonly-context.js";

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

export function createScopeDeniedStub(
  toolName: string,
  baseContext: RequestContext | undefined,
  auditInterceptor: AuditInterceptor | null,
): ApiBindingFn {
  return (...args: unknown[]) =>
    executeScopeDeniedCall(toolName, args, baseContext, auditInterceptor, true);
}

function buildInvocationContext(
  baseContext: RequestContext | undefined,
  isReadonly: boolean,
): RequestContext {
  const context: RequestContext = {
    timestamp: baseContext?.timestamp ?? new Date(),
    requestId: baseContext?.requestId ?? crypto.randomUUID(),
    isCodeMode: true,
    ...(isReadonly ? { readonly: true } : {}),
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

export function createBoundMethod(
  groupName: string,
  invokedName: string,
  tool: ToolDefinition,
  baseContext: RequestContext | undefined,
  isReadonly: boolean,
  auditInterceptor: AuditInterceptor | null,
): ApiBindingFn {
  return async (...args: unknown[]) => {
    try {
      if (
        baseContext?.auth !== undefined &&
        !scopesGrantToolAccess(baseContext.auth.scopes ?? [], tool.name)
      ) {
        return await executeScopeDeniedCall(
          tool.name,
          args,
          baseContext,
          auditInterceptor,
          false,
        );
      }

      const normalizedParams =
        normalizeParams(invokedName, args, groupName) ?? {};
      // [INVARIANT] Exempt tools (e.g., `sqlite_json_valid` validating arbitrary JS objects like Error/RegExp,
      // and `sqlite_transaction_execute` emitting `{ statementsExecuted: 0, results: [] }`) handle inputs directly.
      if (!PRE_HANDLER_DIRTY_GUARD_EXEMPT_TOOLS.has(tool.name)) {
        const dirtySeen = new Set<object>();
        if (
          args.some((arg) => hasAnyDirtyContainerInValue(arg, dirtySeen)) ||
          hasAnyDirtyContainerInValue(normalizedParams, dirtySeen)
        ) {
          throw new ValidationError(
            "Invalid input: unsupported prototype, Symbol, or container properties detected",
          );
        }
      }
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
  };
}
