import type { McpServer } from "@modelcontextprotocol/server";
import { ProtocolError, ProtocolErrorCode } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { PromptDefinition, RequestContext } from "../../types/index.js";
import { getAuthContext } from "../../auth/auth-context.js";
import { InsufficientScopeError } from "../../auth/errors.js";
import { hasReadScope } from "../../auth/scopes/index.js";
import {
  InvalidIdentifierError,
  sanitizePromptInjection,
} from "../../utils/index.js";
import { sanitizeErrorMessage } from "../../utils/errors/format.js";
import { redactString } from "../../utils/redaction.js";
import { ValidationError } from "../../utils/errors/classes.js";
import {
  FORBIDDEN_PROTOTYPE_KEYS,
  createNullProtoRecord,
} from "../../utils/type-guards.js";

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
 * Always register argsSchema when `arguments` is non-empty so all-optional
 * prompts (e.g., `sqlite_documentation`) still receive `(args)` instead of `(extra)`.
 */
function buildArgsSchema(
  args: PromptDefinition["arguments"],
): Record<string, z.ZodType> | undefined {
  if (!args || args.length === 0) return undefined;

  const schema: Record<string, z.ZodType> = createNullProtoRecord();
  for (const arg of args) {
    if (FORBIDDEN_PROTOTYPE_KEYS.has(arg.name)) continue;
    const field = z
      .string()
      .max(10_000, "Argument too long")
      .describe(arg.description);
    Object.defineProperty(schema, arg.name, {
      value: arg.required ? field : field.optional(),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return schema;
}

interface PromptMessageShape {
  role: "user" | "assistant";
  content: { type: "text"; text: string };
}

function enforcePromptReadScope(): void {
  const authCtx = getAuthContext();
  if (authCtx && !hasReadScope(authCtx.scopes)) {
    throw new InsufficientScopeError("read", authCtx.scopes);
  }
}

function normalizeSinglePromptMessage(rawM: unknown): PromptMessageShape {
  if (rawM !== null && typeof rawM === "object" && "role" in rawM && "content" in rawM) {
    const role = rawM.role;
    const content = rawM.content;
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
}

function normalizePromptMessages(sanitizedResult: unknown): PromptMessageShape[] {
  const rawMessages = Array.isArray(sanitizedResult)
    ? sanitizedResult
    : sanitizedResult !== null &&
        typeof sanitizedResult === "object" &&
        "messages" in sanitizedResult &&
        Array.isArray(sanitizedResult.messages)
      ? sanitizedResult.messages
      : null;

  if (rawMessages) {
    return rawMessages.map(normalizeSinglePromptMessage);
  }
  return [
    {
      role: "assistant" as const,
      content: {
        type: "text" as const,
        text:
          typeof sanitizedResult === "string"
            ? sanitizedResult
            : JSON.stringify(sanitizedResult),
      },
    },
  ];
}

function coercePromptArgs(
  args: Record<string, unknown> | undefined,
): Record<string, string> {
  const safeArgs: Record<string, string> = createNullProtoRecord();
  if (args === undefined || args === null) {
    return safeArgs;
  }
  for (const [key, value] of Object.entries(args)) {
    if (value === undefined || FORBIDDEN_PROTOTYPE_KEYS.has(key)) continue;
    const strVal =
      typeof value === "string"
        ? value
        : typeof value === "number" ||
            typeof value === "boolean" ||
            typeof value === "bigint"
          ? String(value)
          : JSON.stringify(value);
    Object.defineProperty(safeArgs, key, {
      value: strVal,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return safeArgs;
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
  ): Promise<{ messages: PromptMessageShape[] }> => {
    enforcePromptReadScope();

    const context = adapter.createContext();
    const safeArgs: Record<string, string> = args ?? {};
    let result: unknown;
    try {
      result = await prompt.handler(safeArgs, context);
    } catch (error: unknown) {
      if (
        error instanceof ValidationError ||
        error instanceof InvalidIdentifierError
      ) {
        const cleaned = sanitizeErrorMessage(redactString(error.message));
        const injected = sanitizePromptInjection(cleaned);
        throw new ProtocolError(
          ProtocolErrorCode.InvalidParams,
          typeof injected === "string" ? injected : cleaned,
        );
      }
      if (error instanceof ProtocolError || error instanceof InsufficientScopeError) {
        throw error;
      }
      const rawMsg = error instanceof Error ? error.message : String(error);
      const cleaned = sanitizeErrorMessage(redactString(rawMsg));
      const injected = sanitizePromptInjection(cleaned);
      throw new ProtocolError(
        ProtocolErrorCode.InternalError,
        typeof injected === "string" ? injected : cleaned,
      );
    }
    const sanitizedResult = sanitizePromptInjection(result);
    return { messages: normalizePromptMessages(sanitizedResult) };
  };

  // SDK overloads require separate call paths for typed vs untyped args
  if (argsSchema) {
    server.registerPrompt(
      prompt.name,
      { description: prompt.description, argsSchema, ...iconOpts },
      async (args) => handleResult(coercePromptArgs(args)),
    );
  } else {
    server.registerPrompt(
      prompt.name,
      { description: prompt.description, ...iconOpts },
      async () => handleResult({}),
    );
  }
}
