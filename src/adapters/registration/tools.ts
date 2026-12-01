import type { McpServer } from "@modelcontextprotocol/server";
import type { ToolDefinition, RequestContext } from "../../types/index.js";
import { formatHandlerError } from "../../utils/errors/index.js";
import {
  executeWithToolMetrics,
  type AuditInterceptor,
} from "../../audit/interceptor.js";
import { registerToolScope } from "../../auth/scope-map.js";
import {
  registerToolScopes,
  scopesGrantToolAccess,
} from "../../auth/scopes/enforcement.js";
import { getAuthContext } from "../../auth/auth-context.js";
import { InsufficientScopeError } from "../../auth/errors.js";
import {
  estimateTokens,
  recordPrecomputedTokenEstimate,
  replaceTrailingTokenEstimate,
  sanitizePromptInjection,
} from "../../utils/index.js";
import { redactString } from "../../utils/redaction.js";
import { injectSecurityWarning } from "../../utils/security-warning.js";

export { injectSecurityWarning };

// Interface for the adapter methods needed by tool registration
export interface ToolRegistrationAdapter {
  createContext(
    requestId?: string,
    server?: unknown,
    progressToken?: string | number,
  ): RequestContext;
  getAuditInterceptor?(): AuditInterceptor | null;
}

/** MCP tool handler response shape */
interface ToolResponse {
  [x: string]: unknown;
  content: { type: "text"; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

function buildToolOptions(tool: ToolDefinition): Record<string, unknown> {
  const safeDescription =
    tool.description && tool.description.length > 2000
      ? tool.description.substring(0, 2000) + "... (truncated)"
      : tool.description;

  const toolOptions: Record<string, unknown> = {
    description: safeDescription,
    ...(tool.annotations?.title
      ? { title: tool.annotations.title.substring(0, 256) }
      : {}),
  };

  if (tool.inputSchema !== undefined) {
    toolOptions["inputSchema"] = tool.inputSchema;
  }
  if (tool.outputSchema !== undefined) {
    toolOptions["outputSchema"] = tool.outputSchema;
  }
  if (tool.annotations) {
    toolOptions["annotations"] = tool.annotations;
  }
  if (tool.icons) {
    toolOptions["icons"] = tool.icons;
  }
  return toolOptions;
}

function extractProgressToken(extra: unknown): string | number | undefined {
  if (typeof extra !== "object" || extra === null) {
    return undefined;
  }
  const meta: unknown =
    "mcpReq" in extra &&
    typeof extra.mcpReq === "object" &&
    extra.mcpReq !== null &&
    "_meta" in extra.mcpReq
      ? extra.mcpReq._meta
      : "_meta" in extra
        ? extra._meta
        : undefined;
  if (
    typeof meta === "object" &&
    meta !== null &&
    "progressToken" in meta &&
    (typeof meta.progressToken === "string" ||
      typeof meta.progressToken === "number")
  ) {
    return meta.progressToken;
  }
  return undefined;
}

function formatSuccessToolResponse(
  result: unknown,
  hasOutputSchema: boolean,
): ToolResponse {
  if (hasOutputSchema) {
    const resultObj =
      typeof result === "object" && result !== null ? result : {};
    const enriched = JSON.stringify({
      ...resultObj,
      _meta: { tokenEstimate: 0 },
    });
    const tokenEstimate = estimateTokens(enriched, "json");
    const finalText = replaceTrailingTokenEstimate(
      enriched,
      '"tokenEstimate":0',
      `"tokenEstimate":${String(tokenEstimate)}`,
    );
    const response: ToolResponse = {
      content: [
        { type: "text" as const, text: injectSecurityWarning(finalText) },
      ],
      structuredContent:
        typeof result === "object" && result !== null ? { ...result } : {},
    };
    recordPrecomputedTokenEstimate(response, tokenEstimate);
    return response;
  }

  if (typeof result === "object" && result !== null) {
    const withMeta = JSON.stringify(
      { ...result, _meta: { tokenEstimate: 0 } },
      null,
      2,
    );
    const tokenEstimate = estimateTokens(withMeta, "json");
    const finalText = replaceTrailingTokenEstimate(
      withMeta,
      '"tokenEstimate": 0',
      `"tokenEstimate": ${String(tokenEstimate)}`,
    );
    const response: ToolResponse = {
      content: [
        { type: "text" as const, text: injectSecurityWarning(finalText) },
      ],
    };
    recordPrecomputedTokenEstimate(response, tokenEstimate);
    return response;
  }

  const fallbackText =
    typeof result === "string" ? result : JSON.stringify(result);
  return {
    content: [
      { type: "text" as const, text: injectSecurityWarning(fallbackText) },
    ],
  };
}

function formatErrorToolResponse(
  error: unknown,
  hasOutputSchema: boolean,
): ToolResponse {
  const rawStructured = formatHandlerError(error);
  const redacted = {
    ...rawStructured,
    error: redactString(rawStructured.error),
    ...(rawStructured.suggestion !== undefined
      ? { suggestion: redactString(rawStructured.suggestion) }
      : {}),
  };
  const sanitized = sanitizePromptInjection(redacted);
  const structured =
    typeof sanitized === "object" && sanitized !== null
      ? { ...sanitized }
      : { ...redacted };
  if (hasOutputSchema) {
    const enriched = JSON.stringify({
      ...structured,
      _meta: { tokenEstimate: 0 },
    });
    const tokenEstimate = estimateTokens(enriched, "json");
    const finalText = replaceTrailingTokenEstimate(
      enriched,
      '"tokenEstimate":0',
      `"tokenEstimate":${String(tokenEstimate)}`,
    );
    const response: ToolResponse = {
      content: [
        { type: "text" as const, text: injectSecurityWarning(finalText) },
      ],
      structuredContent: { ...structured },
      isError: true,
    };
    recordPrecomputedTokenEstimate(response, tokenEstimate);
    return response;
  }

  const withMeta = JSON.stringify(
    { ...structured, _meta: { tokenEstimate: 0 } },
    null,
    2,
  );
  const tokenEstimate = estimateTokens(withMeta, "json");
  const finalText = replaceTrailingTokenEstimate(
    withMeta,
    '"tokenEstimate": 0',
    `"tokenEstimate": ${String(tokenEstimate)}`,
  );
  const response: ToolResponse = {
    content: [
      { type: "text" as const, text: injectSecurityWarning(finalText) },
    ],
    isError: true,
  };
  recordPrecomputedTokenEstimate(response, tokenEstimate);
  return response;
}

export function registerToolImpl(
  adapter: ToolRegistrationAdapter,
  server: McpServer,
  tool: ToolDefinition,
): void {
  const toolOptions = buildToolOptions(tool);

  const requiredScope = tool.requiredScopes?.[0] ?? "admin";
  registerToolScope(tool.name, requiredScope);
  registerToolScopes(new Map([[tool.name, tool.requiredScopes ?? ["admin"]]]));

  const hasOutputSchema = Boolean(tool.outputSchema);

  server.registerTool(
    tool.name,
    toolOptions,
    async (
      argsOrExtra: unknown,
      possibleExtra?: unknown,
    ): Promise<ToolResponse> => {
      try {
        const extra = possibleExtra !== undefined ? possibleExtra : argsOrExtra;
        const args = possibleExtra !== undefined ? argsOrExtra : {};
        const progressToken = extractProgressToken(extra);
        const context = adapter.createContext(
          undefined,
          server.server,
          progressToken,
        );

        const authCtx = getAuthContext();
        const requiredScopes = tool.requiredScopes ?? ["admin"];
        const userScopes = authCtx?.scopes ?? [];
        const scopeDenied = Boolean(
          authCtx && !scopesGrantToolAccess(userScopes, tool.name),
        );

        const execFn = async (): Promise<ToolResponse> => {
          if (scopeDenied) {
            throw new InsufficientScopeError(requiredScopes, userScopes);
          }

          const rawResult = await tool.handler(args, context);
          const sanitizedResult = sanitizePromptInjection(rawResult);
          return formatSuccessToolResponse(sanitizedResult, hasOutputSchema);
        };

        const auditInterceptor = adapter.getAuditInterceptor?.();
        if (auditInterceptor) {
          return await auditInterceptor.around(
            tool.name,
            args,
            context.requestId,
            execFn,
            scopeDenied ? { skipSnapshot: true } : undefined,
          );
        }

        return await executeWithToolMetrics(tool.name, args, execFn);
      } catch (error: unknown) {
        return formatErrorToolResponse(error, hasOutputSchema);
      }
    },
  );
}
