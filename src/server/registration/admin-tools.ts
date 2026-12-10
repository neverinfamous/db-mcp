import type {
  McpServer,
  ToolCallback,
  ToolErrorResult,
  ToolResultFor,
  ToolStructuredContent,
} from "@modelcontextprotocol/server";
import {
  ServerConfigOutputSchema,
  ServerConfigSchema,
  ServerConfigValidationSchema,
} from "../schemas/audit-admin.js";
import { logger } from "../../utils/logger/index.js";
import type { LogLevel } from "../../utils/logger/types.js";
import {
  registerToolScopes,
  scopesGrantToolAccess,
} from "../../auth/scopes/enforcement.js";
import { registerToolScope } from "../../auth/scope-map.js";
import { getAuthContext } from "../../auth/auth-context.js";
import { InsufficientScopeError } from "../../auth/errors.js";
import { formatHandlerError } from "../../utils/errors/index.js";
import { toSDK } from "../../utils/annotations.js";
import { sanitizePromptInjection } from "../../utils/index.js";
import type { AuditInterceptor } from "../../audit/interceptor.js";
import { withToolMetrics } from "./metrics-wrapper.js";

const VALID_LOG_LEVEL_MAP = new Map<string, LogLevel>([
  ["debug", "debug"],
  ["info", "info"],
  ["notice", "notice"],
  ["warning", "warning"],
  ["error", "error"],
  ["critical", "critical"],
  ["alert", "alert"],
  ["emergency", "emergency"],
]);

type ServerConfigOutput = ToolStructuredContent<typeof ServerConfigOutputSchema>;
type ServerConfigResponse = ToolResultFor<typeof ServerConfigOutputSchema>;

function formatSuccessResponse(
  payload: ServerConfigOutput,
): ServerConfigResponse {
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
  };
}

function formatErrorResponse(
  payload: Record<string, unknown>,
): ToolErrorResult {
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    isError: true,
    structuredContent: { ...payload },
  };
}

function handleSetServerConfig(
  setting: "logLevel" | undefined,
  value: string | undefined,
): ServerConfigResponse {
  if (setting !== "logLevel" || !value) {
    return formatErrorResponse({
      success: false,
      error: "Missing setting or value for set action",
      code: "INVALID_CONFIG",
      category: "validation",
      suggestion:
        'Provide setting: "logLevel" and a valid level value (e.g., "info", "debug", "warning", "error").',
      recoverable: false,
    });
  }

  const resolvedLevel = VALID_LOG_LEVEL_MAP.get(value.toLowerCase());
  if (resolvedLevel === undefined) {
    const sanitized = sanitizePromptInjection(value);
    const safeValue = typeof sanitized === "string" ? sanitized : "";
    return formatErrorResponse({
      success: false,
      error: `Invalid log level: ${safeValue}. Must be one of: ${[...VALID_LOG_LEVEL_MAP.keys()].join(", ")}`,
      code: "INVALID_CONFIG",
      category: "validation",
      suggestion: `Provide a valid logLevel value: ${[...VALID_LOG_LEVEL_MAP.keys()].join(", ")}.`,
      recoverable: false,
    });
  }

  logger.setLevel(resolvedLevel);
  logger.info(
    `Log level dynamically changed to ${resolvedLevel} via sqlite_server_config tool`,
    { module: "SERVER" },
  );

  return formatSuccessResponse({
    success: true,
    message: `Log level successfully updated to ${resolvedLevel}`,
  });
}

function handleServerConfigArgs(args: unknown): ServerConfigResponse {
  const authCtx = getAuthContext();
  if (
    authCtx &&
    !scopesGrantToolAccess(authCtx.scopes, "sqlite_server_config")
  ) {
    throw new InsufficientScopeError(["admin"], authCtx.scopes);
  }
  try {
    const parsed = ServerConfigValidationSchema.parse(args ?? {});

    if (parsed.action === "get") {
      return formatSuccessResponse({
        success: true,
        config: { logLevel: logger.getLevel() },
      });
    }
    return handleSetServerConfig(parsed.setting, parsed.value);
  } catch (error) {
    const structured = formatHandlerError(error);
    const sanitized = sanitizePromptInjection(structured);
    const safeStructured =
      typeof sanitized === "object" && sanitized !== null
        ? { ...sanitized }
        : { ...structured };
    return formatErrorResponse(safeStructured);
  }
}

/**
 * Register administrative tools
 */
export function registerAdminTools(
  server: McpServer,
  getAuditInterceptor?: () => AuditInterceptor | null,
): void {
  const handler: ToolCallback<
    typeof ServerConfigSchema,
    typeof ServerConfigOutputSchema
  > = (args) => handleServerConfigArgs(args);

  server.registerTool(
    "sqlite_server_config",
    {
      title: "Server Configuration",
      description:
        "Get or update runtime configuration values for the server. Currently supports updating the log level.",
      inputSchema: ServerConfigSchema,
      outputSchema: ServerConfigOutputSchema,
      annotations: toSDK({
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
        sensitiveHint: true,
      }),
    },
    withToolMetrics("sqlite_server_config", handler, getAuditInterceptor),
  );

  registerToolScopes(new Map([["sqlite_server_config", ["admin"]]]));
  registerToolScope("sqlite_server_config", "admin");
}
