import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { DbMcpError } from "../utils/errors/base.js";
import { ErrorCategory } from "../utils/errors/categories.js";
import { getAuthContext } from "../auth/auth-context.js";
import { scopesGrantToolAccess } from "../auth/scopes/enforcement.js";
import { InsufficientScopeError } from "../auth/errors.js";

/**
 * Patches the McpServer's createToolError method to enforce deterministic DbMcpError formatting
 * for input validation errors.
 */
export function applyErrorPatch(mcpServer: McpServer): void {
  const originalCreateToolError: unknown = Reflect.get(mcpServer, "createToolError");
  const isCreateToolErrorFn = (fn: unknown): fn is (msg: string) => unknown => typeof fn === "function";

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
              const rawError = textVal;
              if (rawError.includes("Input validation error")) {
                const cleanError = rawError.replace(
                  /^MCP error -32602: Input validation error: /,
                  "Validation error: "
                );
                const structured = {
                  success: false,
                  error: cleanError,
                  code: "VALIDATION_ERROR",
                  category: ErrorCategory.VALIDATION,
                };
                Reflect.set(firstContent, "text", JSON.stringify(structured, null, 2));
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
 * Patches the McpServer's internal request handlers for list endpoints to enforce OAuth scope filtering.
 * MUST be called AFTER all tools, resources, and prompts are registered.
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

  const isMcpHandler = (fn: unknown): fn is (req: unknown, extra: unknown) => Promise<unknown> => typeof fn === "function";

  // Monkey-patch tools/list
  const originalListToolsHandler: unknown = handlers.get("tools/list");
  if (isMcpHandler(originalListToolsHandler)) {
    const typedListHandler = originalListToolsHandler;
    handlers.set("tools/list", async (request: unknown, extra: unknown) => {
      const result: unknown = await typedListHandler(request, extra);
      const authCtx = getAuthContext();
      if (authCtx && result !== null && typeof result === "object" && "tools" in result && Array.isArray(result.tools)) {
        result.tools = result.tools.filter((t: { name: string }) =>
          scopesGrantToolAccess(authCtx.scopes, t.name),
        );
      }
      return result;
    });
  }

  // Monkey-patch resources/list
  if (handlers.has("resources/list")) {
    const original: unknown = handlers.get("resources/list");
    if (isMcpHandler(original)) {
      handlers.set("resources/list", async (request: unknown, extra: unknown) => {
        const result: unknown = await original(request, extra);
        const authCtx = getAuthContext();
        if (authCtx && result !== null && typeof result === "object" && "resources" in result && Array.isArray(result.resources)) {
          const hasAdmin = authCtx.scopes.includes("admin") || authCtx.scopes.includes("full");
          const hasRead = authCtx.scopes.includes("read") || authCtx.scopes.includes("write") || hasAdmin;
          result.resources = result.resources.filter((r: { uri?: string }) => {
            const isAdminRes = r.uri === "sqlite://audit";
            if (isAdminRes) return hasAdmin;
            return hasRead;
          });
        }
        return result;
      });
    }
  }

  // Monkey-patch resources/read
  if (handlers.has("resources/read")) {
    const original: unknown = handlers.get("resources/read");
    if (isMcpHandler(original)) {
      handlers.set("resources/read", async (request: unknown, extra: unknown) => {
        const authCtx = getAuthContext();
        if (authCtx && request !== null && typeof request === "object" && "params" in request && request.params !== null && typeof request.params === "object" && "uri" in request.params) {
          const uri = request.params.uri;
          if (typeof uri === "string") {
            const hasAdmin = authCtx.scopes.includes("admin") || authCtx.scopes.includes("full");
            const hasRead = authCtx.scopes.includes("read") || authCtx.scopes.includes("write") || hasAdmin;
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
    }
  }

  // Monkey-patch prompts/list
  if (handlers.has("prompts/list")) {
    const original: unknown = handlers.get("prompts/list");
    if (isMcpHandler(original)) {
      handlers.set("prompts/list", async (request: unknown, extra: unknown) => {
        const result: unknown = await original(request, extra);
        const authCtx = getAuthContext();
        if (authCtx && result !== null && typeof result === "object" && "prompts" in result && Array.isArray(result.prompts)) {
          const hasRead = authCtx.scopes.includes("read") || authCtx.scopes.includes("write") || authCtx.scopes.includes("admin") || authCtx.scopes.includes("full");
          if (!hasRead) {
            result.prompts = [];
          }
        }
        return result;
      });
    }
  }

  // Monkey-patch prompts/get
  if (handlers.has("prompts/get")) {
    const original: unknown = handlers.get("prompts/get");
    if (isMcpHandler(original)) {
      handlers.set("prompts/get", async (request: unknown, extra: unknown) => {
        const authCtx = getAuthContext();
        if (authCtx) {
          const hasRead = authCtx.scopes.includes("read") || authCtx.scopes.includes("write") || authCtx.scopes.includes("admin") || authCtx.scopes.includes("full");
          if (!hasRead) {
            throw new InsufficientScopeError(["read"], authCtx.scopes);
          }
        }
        return original(request, extra);
      });
    }
  }
}
