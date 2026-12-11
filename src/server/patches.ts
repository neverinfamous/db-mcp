import { ProtocolError, type McpServer } from "@modelcontextprotocol/server";
import { DbMcpError } from "../utils/errors/base.js";
import { ErrorCategory } from "../utils/errors/categories.js";
import { getAuthContext } from "../auth/auth-context.js";
import {
  getRequiredScopeForTool,
  scopesGrantToolAccess,
} from "../auth/scopes/enforcement.js";
import { hasAdminScope, hasReadScope, isAuditResourceUri } from "../auth/scopes/validation.js";
import { InsufficientScopeError } from "../auth/errors.js";
import { redactString } from "../utils/redaction.js";
import { sanitizeErrorMessage } from "../utils/errors/format.js";
import { sanitizePromptInjection } from "../utils/index.js";

const patchedScopeHandlers = new WeakSet();

type McpRequestHandler = (req: unknown, extra: unknown) => Promise<unknown>;

function sanitizeToolErrorText(msg: string): string {
  const scrubbed = sanitizeErrorMessage(redactString(msg));
  const sanitized = sanitizePromptInjection(scrubbed);
  return typeof sanitized === "string" ? sanitized : scrubbed;
}

function sanitizeProtocolError(err: unknown): never {
  if (err instanceof ProtocolError) {
    throw new ProtocolError(err.code, sanitizeToolErrorText(err.message), err.data);
  }
  throw err;
}

function buildStructuredToolError(rawError: string): {
  success: false;
  error: string;
  code: string;
  category: ErrorCategory;
  suggestion: string;
  recoverable: false;
} | null {
  if (rawError.includes("Input validation error")) {
    const cleanError = sanitizeToolErrorText(
      rawError.replace(
        /^MCP error -32602: Input validation error: /,
        "Validation error: ",
      ),
    );
    return {
      success: false,
      error: cleanError,
      code: "VALIDATION_ERROR",
      category: ErrorCategory.VALIDATION,
      suggestion: "Provide valid parameters matching the tool input schema.",
      recoverable: false,
    };
  }
  if (rawError.includes("arguments contain more than the maximum")) {
    return {
      success: false,
      error: sanitizeToolErrorText(rawError.replace(/^MCP error -32602: /, "")),
      code: "VALIDATION_ERROR",
      category: ErrorCategory.VALIDATION,
      suggestion:
        "Reduce the number of nested array elements and object members in tool arguments.",
      recoverable: false,
    };
  }
  if (rawError.includes("Output validation error")) {
    return {
      success: false,
      error: sanitizeToolErrorText(rawError.replace(/^MCP error -32602: /, "")),
      code: "OUTPUT_VALIDATION_ERROR",
      category: ErrorCategory.VALIDATION,
      suggestion:
        "Verify the tool returned valid structuredContent matching outputSchema.",
      recoverable: false,
    };
  }
  if (/^(?:MCP error -32602: )?Tool [\s\S]+ (?:not found|disabled)$/.test(rawError)) {
    return {
      success: false,
      error: sanitizeToolErrorText(rawError.replace(/^MCP error -32602: /, "")),
      code: "TOOL_NOT_AVAILABLE",
      category: ErrorCategory.VALIDATION,
      suggestion:
        "Check available tools via tools/list or verify --tool-filter settings.",
      recoverable: false,
    };
  }
  return null;
}

function patchToolErrorResult(result: unknown): void {
  if (result === null || typeof result !== "object") return;
  const content: unknown = Reflect.get(result, "content");
  if (!Array.isArray(content) || content.length === 0) return;

  const firstContent: unknown = content[0];
  if (firstContent === null || typeof firstContent !== "object") return;

  const typeVal: unknown = Reflect.get(firstContent, "type");
  const textVal: unknown = Reflect.get(firstContent, "text");
  if (typeVal !== "text" || typeof textVal !== "string") return;

  const structured = buildStructuredToolError(textVal);
  if (structured === null) {
    Reflect.set(firstContent, "text", sanitizeToolErrorText(textVal));
    return;
  }

  Reflect.set(firstContent, "text", JSON.stringify(structured, null, 2));
  Reflect.set(result, "structuredContent", structured);
  if ("isError" in result) {
    Reflect.set(result, "isError", true);
  }
}

function isCreateToolErrorFn(fn: unknown): fn is (msg: string) => unknown {
  return typeof fn === "function";
}

function isMcpRequestHandler(fn: unknown): fn is McpRequestHandler {
  return typeof fn === "function";
}

/**
 * Patches the McpServer's createToolError method to enforce deterministic DbMcpError formatting
 * for SDK-boundary validation and dispatch errors.
 */
export function applyErrorPatch(mcpServer: McpServer): void {
  const originalCreateToolError: unknown = Reflect.get(
    mcpServer,
    "createToolError",
  );
  if (!isCreateToolErrorFn(originalCreateToolError)) return;

  const boundCreateToolError = originalCreateToolError.bind(mcpServer);
  Reflect.set(mcpServer, "createToolError", function (errorMessage: string) {
    const result: unknown = boundCreateToolError(errorMessage);
    patchToolErrorResult(result);
    return result;
  });
}

function wrapToolsListHandler(original: McpRequestHandler): McpRequestHandler {
  return async (request, extra) => {
    const result: unknown = await original(request, extra);
    const authCtx = getAuthContext();
    if (
      authCtx &&
      !hasAdminScope(authCtx.scopes) &&
      result !== null &&
      typeof result === "object" &&
      "tools" in result &&
      Array.isArray(result.tools)
    ) {
      result.tools = result.tools.filter((t: { name: string }) =>
        scopesGrantToolAccess(authCtx.scopes, t.name),
      );
    }
    return result;
  };
}

function wrapToolsCallHandler(original: McpRequestHandler): McpRequestHandler {
  return async (request, extra) => {
    const authCtx = getAuthContext();
    if (
      authCtx &&
      request !== null &&
      typeof request === "object" &&
      "params" in request &&
      request.params !== null &&
      typeof request.params === "object" &&
      "name" in request.params &&
      typeof request.params.name === "string"
    ) {
      const toolName = request.params.name;
      if (!scopesGrantToolAccess(authCtx.scopes, toolName)) {
        const requiredScope = getRequiredScopeForTool(toolName);
        throw new InsufficientScopeError([requiredScope], authCtx.scopes);
      }
    }
    return original(request, extra);
  };
}

function wrapResourcesListHandler(
  original: McpRequestHandler,
): McpRequestHandler {
  return async (request, extra) => {
    const result: unknown = await original(request, extra);
    const authCtx = getAuthContext();
    if (
      authCtx &&
      result !== null &&
      typeof result === "object" &&
      "resources" in result &&
      Array.isArray(result.resources)
    ) {
      const admin = hasAdminScope(authCtx.scopes);
      const read = hasReadScope(authCtx.scopes);
      result.resources = result.resources.filter((r: { uri?: string }) =>
        typeof r.uri === "string" && isAuditResourceUri(r.uri)
          ? admin
          : read,
      );
    }
    return result;
  };
}

function wrapResourceTemplatesListHandler(
  original: McpRequestHandler,
): McpRequestHandler {
  return async (request, extra) => {
    const result: unknown = await original(request, extra);
    const authCtx = getAuthContext();
    if (
      authCtx &&
      result !== null &&
      typeof result === "object" &&
      "resourceTemplates" in result &&
      Array.isArray(result.resourceTemplates) &&
      !hasReadScope(authCtx.scopes)
    ) {
      result.resourceTemplates = [];
    }
    return result;
  };
}

function wrapResourcesReadHandler(
  original: McpRequestHandler,
): McpRequestHandler {
  return async (request, extra) => {
    const authCtx = getAuthContext();
    if (
      authCtx &&
      request !== null &&
      typeof request === "object" &&
      "params" in request &&
      request.params !== null &&
      typeof request.params === "object" &&
      "uri" in request.params &&
      typeof request.params.uri === "string"
    ) {
      const isAdminRes = isAuditResourceUri(request.params.uri);
      if (isAdminRes && !hasAdminScope(authCtx.scopes)) {
        throw new InsufficientScopeError(["admin", "full"], authCtx.scopes);
      }
      if (!hasReadScope(authCtx.scopes)) {
        throw new InsufficientScopeError(["read"], authCtx.scopes);
      }
    }
    try {
      return await original(request, extra);
    } catch (err: unknown) {
      sanitizeProtocolError(err);
    }
  };
}

function wrapPromptsListHandler(
  original: McpRequestHandler,
): McpRequestHandler {
  return async (request, extra) => {
    const result: unknown = await original(request, extra);
    const authCtx = getAuthContext();
    if (
      authCtx &&
      result !== null &&
      typeof result === "object" &&
      "prompts" in result &&
      Array.isArray(result.prompts) &&
      !hasReadScope(authCtx.scopes)
    ) {
      result.prompts = [];
    }
    return result;
  };
}

function wrapPromptsGetHandler(original: McpRequestHandler): McpRequestHandler {
  return async (request, extra) => {
    const authCtx = getAuthContext();
    if (authCtx && !hasReadScope(authCtx.scopes)) {
      throw new InsufficientScopeError(["read"], authCtx.scopes);
    }
    try {
      return await original(request, extra);
    } catch (err: unknown) {
      sanitizeProtocolError(err);
    }
  };
}

function wrapResourcesSubscribeHandler(
  original: McpRequestHandler,
): McpRequestHandler {
  return async (request, extra) => {
    const authCtx = getAuthContext();
    if (
      authCtx &&
      request !== null &&
      typeof request === "object" &&
      "params" in request &&
      request.params !== null &&
      typeof request.params === "object" &&
      "uri" in request.params &&
      typeof request.params.uri === "string"
    ) {
      const isAdminRes = isAuditResourceUri(request.params.uri);
      if (isAdminRes && !hasAdminScope(authCtx.scopes)) {
        throw new InsufficientScopeError(["admin", "full"], authCtx.scopes);
      }
      if (!hasReadScope(authCtx.scopes)) {
        throw new InsufficientScopeError(["read"], authCtx.scopes);
      }
    } else if (authCtx && !hasReadScope(authCtx.scopes)) {
      throw new InsufficientScopeError(["read"], authCtx.scopes);
    }
    return original(request, extra);
  };
}

/**
 * Patches the McpServer's internal request handlers for list/call endpoints to enforce OAuth scope filtering.
 * Safe to invoke multiple times (idempotent) — call again after registering adapters/prompts.
 */
export function applyScopePatches(mcpServer: McpServer): void {
  const internalServer: unknown = Reflect.get(mcpServer, "server");
  const handlers: unknown =
    internalServer !== null && typeof internalServer === "object"
      ? Reflect.get(internalServer, "_requestHandlers")
      : undefined;

  if (!(handlers instanceof Map) || !handlers.has("tools/list")) {
    throw new DbMcpError(
      "Security: SDK _requestHandlers monkey-patch failed. Scope filtering is disabled.",
      "SERVER_START_FAILED",
      ErrorCategory.INTERNAL,
    );
  }

  const patchHandler = (
    method: string,
    wrap: (original: McpRequestHandler) => McpRequestHandler,
  ): void => {
    const current: unknown = handlers.get(method);
    if (!isMcpRequestHandler(current) || patchedScopeHandlers.has(current)) {
      return;
    }
    const wrapped = wrap(current);
    patchedScopeHandlers.add(wrapped);
    handlers.set(method, wrapped);
  };

  patchHandler("tools/list", wrapToolsListHandler);
  patchHandler("tools/call", wrapToolsCallHandler);
  patchHandler("resources/list", wrapResourcesListHandler);
  patchHandler("resources/templates/list", wrapResourceTemplatesListHandler);
  patchHandler("resources/read", wrapResourcesReadHandler);
  patchHandler("resources/directory/read", wrapResourcesReadHandler);
  patchHandler("resources/subscribe", wrapResourcesSubscribeHandler);
  patchHandler("resources/unsubscribe", wrapResourcesSubscribeHandler);
  patchHandler("prompts/list", wrapPromptsListHandler);
  patchHandler("prompts/get", wrapPromptsGetHandler);
  patchHandler("skills/list", wrapPromptsGetHandler);
  patchHandler("skills/get", wrapPromptsGetHandler);
}
