import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { logger } from "../../utils/logger/index.js";
import type { LogLevel } from "../../utils/logger/types.js";
import {
  registerToolScopes,
  scopesGrantToolAccess,
} from "../../auth/scopes/enforcement.js";
import { getAuthContext } from "../../auth/auth-context.js";
import { InsufficientScopeError } from "../../auth/errors.js";
import { formatHandlerError } from "../../utils/errors/index.js";
import { toSDK } from "../../utils/annotations.js";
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

interface AdminTextResponse {
  [key: string]: unknown;
  content: { type: "text"; text: string }[];
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
}

function formatTextResponse(
  payload: Record<string, unknown>,
  isError = false,
): AdminTextResponse {
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    ...(isError ? { isError: true } : {}),
  };
}

function handleSetServerConfig(
  setting: "logLevel" | undefined,
  value: string | undefined,
): AdminTextResponse {
  if (setting !== "logLevel" || !value) {
    return formatTextResponse(
      {
        success: false,
        error: "Missing setting or value for set action",
        code: "INVALID_CONFIG",
        category: "validation",
      },
      true,
    );
  }

  const resolvedLevel = VALID_LOG_LEVEL_MAP.get(value.toLowerCase());
  if (resolvedLevel === undefined) {
    return formatTextResponse(
      {
        success: false,
        error: `Invalid log level: ${value}. Must be one of: ${[...VALID_LOG_LEVEL_MAP.keys()].join(", ")}`,
        code: "INVALID_CONFIG",
        category: "validation",
      },
      true,
    );
  }

  logger.setLevel(resolvedLevel);
  logger.info(
    `Log level dynamically changed to ${value} via sqlite_server_config tool`,
    { module: "SERVER" },
  );

  return formatTextResponse({
    success: true,
    message: `Log level successfully updated to ${value}`,
  });
}

function handleServerConfigArgs(args: unknown): AdminTextResponse {
  const authCtx = getAuthContext();
  if (
    authCtx &&
    !scopesGrantToolAccess(authCtx.scopes, "sqlite_server_config")
  ) {
    throw new InsufficientScopeError(["admin"], authCtx.scopes);
  }
  try {
    const parsed = z
      .object({
        action: z.enum(["get", "set"]),
        setting: z.enum(["logLevel"]).optional(),
        value: z.string().optional(),
      })
      .parse(args ?? {});

    if (parsed.action === "get") {
      return formatTextResponse({
        success: true,
        config: { logLevel: logger.getLevel() },
      });
    }
    return handleSetServerConfig(parsed.setting, parsed.value);
  } catch (error) {
    const structured = formatHandlerError(error);
    return {
      content: [{ type: "text", text: JSON.stringify(structured, null, 2) }],
      isError: true,
      structuredContent: { ...structured },
    };
  }
}

/**
 * Register administrative tools
 */
export function registerAdminTools(
  server: McpServer,
  getAuditInterceptor?: () => AuditInterceptor | null,
): void {
  server.registerTool(
    "sqlite_server_config",
    {
      title: "Server Configuration",
      description:
        "Get or update runtime configuration values for the server. Currently supports updating the log level.",
      inputSchema: z.object({
        action: z
          .enum(["get", "set"])
          .describe("Whether to get or set the configuration value"),
        setting: z
          .enum(["logLevel"])
          .optional()
          .describe("The setting to modify"),
        value: z
          .string()
          .optional()
          .describe(
            "The new value for the setting (e.g., 'debug', 'info', 'warning')",
          ),
      }),
      annotations: toSDK({
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
        sensitiveHint: true,
      }),
    },
    withToolMetrics(
      "sqlite_server_config",
      handleServerConfigArgs,
      getAuditInterceptor,
    ),
  );

  registerToolScopes(new Map([["sqlite_server_config", ["admin"]]]));
}
