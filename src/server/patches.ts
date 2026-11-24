import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { DbMcpError } from "../utils/errors/base.js";
import { ErrorCategory } from "../utils/errors/categories.js";
import { getAuthContext } from "../auth/auth-context.js";
import {
  getRequiredScopeForTool,
  scopesGrantToolAccess,
} from "../auth/scopes/enforcement.js";
import { InsufficientScopeError } from "../auth/errors.js";

const patchedScopeHandlers = new WeakSet();

function buildStructuredToolError(rawError: string): {
  success: false;
  error: string;
  code: string;
  category: ErrorCategory;
  suggestion: string;
  recoverable: false;
} | null {
  if (rawError.includes("Input validation error")) {
    const cleanError = rawError.replace(
      /^MCP error -32602: Input validation error: /,
      "Validation error: ",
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
      error: rawError.replace(/^MCP error -32602: /, ""),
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
      error: rawError.replace(/^MCP error -32602: /, ""),
      code: "OUTPUT_VALIDATION_ERROR",
      category: ErrorCategory.VALIDATION,
      suggestion: "Verify the tool returned valid structuredContent matching outputSchema.",
      recoverable: false,
    };
  }
  if (/^(?:MCP error -32602: )?Tool .+ (?:not found|disabled)$/.test(rawError)) {
    return {
      success: false,
      error: rawError.replace(/^MCP error -32602: /, ""),
      code: "TOOL_NOT_AVAILABLE",
      category: ErrorCategory.VALIDATION,
      suggestion:
        "Check available tools via tools/list or verify --tool-filter settings.",
      recoverable: false,
    };
  }
  return null;
}

/**
 * Patches the McpServer's createToolError method to enforce deterministic DbMcpError formatting
 * for SDK-boundary validation and dispatch errors.
 */
export function applyErrorPatch(mcpServer: McpServer): void {
  const originalCreateToolError: unknown = Reflect.get(mcpServer, "createToolError");
  const isCreateToolErrorFn = (fn: unknown): fn is (msg: string) => unknown =>
    typeof fn === "function";

  if (isCreateToolErrorFn(originalCreateToolError)) {
    const typedOriginal = originalCreateToolError;
    const boundCreateToolError = typedOriginal.bind(mcpServer);
    Reflect.set(mcpServer, "createToolError", function (errorMessage: string) {
      const result: unknown = boundCreateToolError(errorMessage);
      if (result !== null && typeof result === "object") {
        const content: unknown = Reflect.get(result, "content");
        if (Array.isArray(content) && content.length > 0) {
          const firstContent: unknown = content[0];
          if (firstContent !== null && typeof firstContent === "object") {
            const typeVal: unknown = Reflect.get(firstContent, "type");
            const textVal: unknown = Reflect.get(firstContent, "text");
            if (typeVal === "text" && typeof textVal === "string") {
              const structured = buildStructuredToolError(textVal);
              if (structured !== null) {
                Reflect.set(
                  firstContent,
                  "text",
                  JSON.stringify(structured, null, 2),
                );
                Reflect.set(result, "structuredContent", structured);
                if ("isError" in result) {
                  Reflect.set(result, "isError", true);
                }
              }
            }
          }
        }
      }
      return result;
    });
  }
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

  const isMcpHandler = (
    fn: unknown,
  ): fn is (req: unknown, extra: unknown) => Promise<unknown> =>
    typeof fn === "function";

  const patchHandler = (
    method: string,
    wrap: (
      original: (req: unknown, extra: unknown) => Promise<unknown>,
    ) => (req: unknown, extra: unknown) => Promise<unknown>,
  ): void => {
    const current: unknown = handlers.get(method);
    if (!isMcpHandler(current) || patchedScopeHandlers.has(current)) {
      return;
    }
    const wrapped = wrap(current);
    patchedScopeHandlers.add(wrapped);
    handlers.set(method, wrapped);
  };

  // Monkey-patch tools/list
  patchHandler("tools/list", (original) => async (request, extra) => {
    const result: unknown = await original(request, extra);
    const authCtx = getAuthContext();
    if (
      authCtx &&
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
  });

  // Monkey-patch tools/call ahead of SDK validateToolInput()
  patchHandler("tools/call", (original) => async (request, extra) => {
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
  });

  // Monkey-patch resources/list
  patchHandler("resources/list", (original) => async (request, extra) => {
    const result: unknown = await original(request, extra);
    const authCtx = getAuthContext();
    if (
      authCtx &&
      result !== null &&
      typeof result === "object" &&
      "resources" in result &&
      Array.isArray(result.resources)
    ) {
      const hasAdmin =
        authCtx.scopes.includes("admin") || authCtx.scopes.includes("full");
      const hasRead =
        authCtx.scopes.includes("read") ||
        authCtx.scopes.includes("write") ||
        hasAdmin;
      result.resources = result.resources.filter((r: { uri?: string }) => {
        const isAdminRes = r.uri === "sqlite://audit";
        if (isAdminRes) return hasAdmin;
        return hasRead;
      });
    }
    return result;
  });

  // Monkey-patch resources/templates/list
  patchHandler(
    "resources/templates/list",
    (original) => async (request, extra) => {
      const result: unknown = await original(request, extra);
      const authCtx = getAuthContext();
      if (
        authCtx &&
        result !== null &&
        typeof result === "object" &&
        "resourceTemplates" in result &&
        Array.isArray(result.resourceTemplates)
      ) {
        const hasRead =
          authCtx.scopes.includes("read") ||
          authCtx.scopes.includes("write") ||
          authCtx.scopes.includes("admin") ||
          authCtx.scopes.includes("full");
        if (!hasRead) {
          result.resourceTemplates = [];
        }
      }
      return result;
    },
  );

  // Monkey-patch resources/read
  patchHandler("resources/read", (original) => async (request, extra) => {
    const authCtx = getAuthContext();
    if (
      authCtx &&
      request !== null &&
      typeof request === "object" &&
      "params" in request &&
      request.params !== null &&
      typeof request.params === "object" &&
      "uri" in request.params
    ) {
      const uri = request.params.uri;
      if (typeof uri === "string") {
        const hasAdmin =
          authCtx.scopes.includes("admin") || authCtx.scopes.includes("full");
        const hasRead =
          authCtx.scopes.includes("read") ||
          authCtx.scopes.includes("write") ||
          hasAdmin;
        const isAdminRes = uri === "sqlite://audit";

        if (isAdminRes && !hasAdmin) {
          throw new InsufficientScopeError(["admin", "full"], authCtx.scopes);
        } else if (!hasRead) {
          throw new InsufficientScopeError(["read"], authCtx.scopes);
        }
      }
    }
    return original(request, extra);
  });

  // Monkey-patch prompts/list
  patchHandler("prompts/list", (original) => async (request, extra) => {
    const result: unknown = await original(request, extra);
    const authCtx = getAuthContext();
    if (
      authCtx &&
      result !== null &&
      typeof result === "object" &&
      "prompts" in result &&
      Array.isArray(result.prompts)
    ) {
      const hasRead =
        authCtx.scopes.includes("read") ||
        authCtx.scopes.includes("write") ||
        authCtx.scopes.includes("admin") ||
        authCtx.scopes.includes("full");
      if (!hasRead) {
        result.prompts = [];
      }
    }
    return result;
  });

  // Monkey-patch prompts/get
  patchHandler("prompts/get", (original) => async (request, extra) => {
    const authCtx = getAuthContext();
    if (authCtx) {
      const hasRead =
        authCtx.scopes.includes("read") ||
        authCtx.scopes.includes("write") ||
        authCtx.scopes.includes("admin") ||
        authCtx.scopes.includes("full");
      if (!hasRead) {
        throw new InsufficientScopeError(["read"], authCtx.scopes);
      }
    }
    return original(request, extra);
  });
}
