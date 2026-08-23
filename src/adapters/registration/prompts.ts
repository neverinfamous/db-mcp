import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { PromptDefinition, RequestContext } from "../../types/index.js";
import { getAuthContext } from "../../auth/auth-context.js";
import { InsufficientScopeError } from "../../auth/errors.js";
import { sanitizePromptInjection } from "../../utils/index.js";

// Interface for adapter methods needed by prompt registration
export interface PromptRegistrationAdapter {
  createContext(
    requestId?: string,
    server?: unknown,
    progressToken?: string | number,
  ): RequestContext;
}

/**
 * Build argsSchema from prompt argument definitions.
 *
 * Per mcp-builder §1.4 — omit argsSchema when all arguments are optional
 * (SDK parses `undefined` as failure for Zod objects). Only set argsSchema
 * when at least one argument has `required: true`.
 */
function buildArgsSchema(
  args: PromptDefinition["arguments"],
): Record<string, z.ZodType> | undefined {
  if (!args || args.length === 0) return undefined;

  const hasRequired = args.some((a) => a.required === true);
  if (!hasRequired) return undefined;

  const schema: Record<string, z.ZodType> = {};
  for (const arg of args) {
    const field = z
      .string()
      .max(200, "Argument too long")
      .describe(arg.description);
    schema[arg.name] = arg.required ? field : field.optional();
  }
  return schema;
}

export function registerPromptImpl(
  adapter: PromptRegistrationAdapter,
  server: McpServer,
  prompt: PromptDefinition,
): void {
  const argsSchema = buildArgsSchema(prompt.arguments);
  const iconOpts = prompt.icons ? { icons: prompt.icons } : {};

  // Handler logic shared by both overload branches
  const handleResult = async (
    args?: Record<string, string>,
  ): Promise<{
    messages: {
      role: "user" | "assistant";
      content: { type: "text"; text: string };
    }[];
  }> => {
    const authCtx = getAuthContext();
    if (authCtx) {
      const scopes = authCtx.scopes;
      const hasRead = scopes.includes("read") || scopes.includes("write") || scopes.includes("admin") || scopes.includes("full");
      if (!hasRead) {
        throw new InsufficientScopeError("read", scopes);
      }
    }

    const context = adapter.createContext();
    const safeArgs: Record<string, string> = args ?? {};
    const result = await prompt.handler(safeArgs, context);
    const sanitizedResult = sanitizePromptInjection(result);

    interface MessageShape { role: "user" | "assistant"; content: { type: "text"; text: string } }
    const rawMessages = Array.isArray(sanitizedResult)
      ? sanitizedResult
      : sanitizedResult !== null &&
          typeof sanitizedResult === "object" &&
          "messages" in sanitizedResult &&
          Array.isArray(sanitizedResult.messages)
        ? sanitizedResult.messages
        : null;
        
    const messages: MessageShape[] = rawMessages ? rawMessages.map((rawM: unknown) => {
      const m = rawM;
      if (m !== null && typeof m === "object" && "role" in m && "content" in m) {
        const role = m.role;
        const content = m.content;
        if (
          (role === "user" || role === "assistant") &&
          content !== null &&
          typeof content === "object" &&
          "type" in content &&
          "text" in content &&
          content.type === "text" &&
          typeof content.text === "string"
        ) {
          return { role, content: { type: "text", text: content.text } };
        }
      }
      return { role: "assistant", content: { type: "text", text: String(rawM) } };
    }) : [
            {
              role: "assistant" as const,
              content: {
                type: "text" as const,
                text:
                  typeof sanitizedResult === "string" ? sanitizedResult : JSON.stringify(sanitizedResult),
              },
            },
          ];
    return { messages };
  };

  // SDK overloads require separate call paths for typed vs untyped args
  if (argsSchema) {
    server.registerPrompt(
      prompt.name,
      { description: prompt.description, argsSchema, ...iconOpts },
      async (args) => {
        const safeArgs: Record<string, string> = {};
        if (args !== undefined && args !== null) {
          for (const [key, value] of Object.entries(args)) {
            safeArgs[key] = String(value);
          }
        }
        return handleResult(safeArgs);
      },
    );
  } else {
    server.registerPrompt(
      prompt.name,
      { description: prompt.description, ...iconOpts },
      async (args) => {
        const safeArgs: Record<string, string> = {};
        if (args !== undefined && args !== null) {
          for (const [key, value] of Object.entries(args)) {
            safeArgs[key] = String(value);
          }
        }
        return handleResult(safeArgs);
      },
    );
  }
}
