import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { DatabaseAdapter } from "../../adapters/database-adapter.js";
import type { McpServerConfig, ToolFilterConfig } from "../../types/index.js";
import { SERVER_ICONS } from "../../utils/icons.js";
import { READ_ONLY } from "../../utils/annotations.js";
import {
  registerToolScopes,
  scopesGrantToolAccess,
} from "../../auth/scopes/enforcement.js";
import { registerToolScope } from "../../auth/scope-map.js";
import { getAuthContext } from "../../auth/auth-context.js";
import { InsufficientScopeError } from "../../auth/errors.js";
import type { AuditInterceptor } from "../../audit/interceptor.js";
import { redactString } from "../../utils/redaction.js";
import { sanitizeErrorMessage } from "../../utils/errors/format.js";
import { sanitizePromptInjection } from "../../utils/index.js";
import { withToolMetrics } from "./metrics-wrapper.js";

function getPublicAdapterEntries(
  adaptersMap: Map<string, DatabaseAdapter>,
): readonly [string, DatabaseAdapter][] {
  const counts = new Map<string, number>();
  return [...adaptersMap.values()].map((adapter) => {
    const next = (counts.get(adapter.type) ?? 0) + 1;
    counts.set(adapter.type, next);
    const publicId =
      next === 1
        ? `${adapter.type}:default`
        : `${adapter.type}:${String(next)}`;
    return [publicId, adapter] as const;
  });
}

function registerServerInfoTool(
  server: McpServer,
  adaptersMap: Map<string, DatabaseAdapter>,
  config: McpServerConfig,
  toolFilter: ToolFilterConfig,
  getAuditInterceptor?: () => AuditInterceptor | null,
): void {
  const serverInfoOpts: Record<string, unknown> = {
    title: "Server Info",
    description:
      "Get information about the db-mcp server and registered adapters",
    icons: SERVER_ICONS,
    annotations: READ_ONLY,
  };

  server.registerTool(
    "server_info",
    serverInfoOpts,
    withToolMetrics(
      "server_info",
      () => {
        const authCtx = getAuthContext();
        if (authCtx && !scopesGrantToolAccess(authCtx.scopes, "server_info")) {
          throw new InsufficientScopeError(["read"], authCtx.scopes);
        }

        const adapterInfo = getPublicAdapterEntries(adaptersMap).map(
          ([id, adapter]) => ({
            id,
            ...adapter.getInfo(),
          }),
        );

        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(
                {
                  name: config.name,
                  version: config.version,
                  transport: config.transport,
                  adapters: adapterInfo,
                  toolFilter: {
                    raw: toolFilter.raw,
                    enabledGroups: [...toolFilter.enabledGroups],
                  },
                },
                null,
                2,
              ),
            },
          ],
        };
      },
      getAuditInterceptor,
    ),
  );
}

function registerServerHealthTool(
  server: McpServer,
  adaptersMap: Map<string, DatabaseAdapter>,
  getAuditInterceptor?: () => AuditInterceptor | null,
): void {
  const healthOpts: Record<string, unknown> = {
    title: "Server Health",
    description: "Check health status of all database connections",
    icons: SERVER_ICONS,
    annotations: READ_ONLY,
  };

  server.registerTool(
    "server_health",
    healthOpts,
    withToolMetrics(
      "server_health",
      async () => {
        const authCtx = getAuthContext();
        if (
          authCtx &&
          !scopesGrantToolAccess(authCtx.scopes, "server_health")
        ) {
          throw new InsufficientScopeError(["read"], authCtx.scopes);
        }

        const entries = await Promise.all(
          getPublicAdapterEntries(adaptersMap).map(async ([id, adapter]) => {
            try {
              const health = await adapter.getHealth();
              if (typeof health.error === "string") {
                const cleaned = sanitizeErrorMessage(
                  redactString(health.error.replace(/(:[^:@/]+@)/g, ":***@")),
                );
                const safeErr = sanitizePromptInjection(cleaned);
                return [
                  id,
                  {
                    ...health,
                    error: typeof safeErr === "string" ? safeErr : cleaned,
                  },
                ] as const;
              }
              return [id, health] as const;
            } catch (error: unknown) {
                const rawMsg =
                  error instanceof Error ? error.message : "Unknown error";
                const cleaned = sanitizeErrorMessage(
                  redactString(rawMsg.replace(/(:[^:@/]+@)/g, ":***@")),
                );
                const safeErr = sanitizePromptInjection(cleaned);
                return [
                  id,
                  {
                    connected: false,
                    error: typeof safeErr === "string" ? safeErr : cleaned,
                  },
                ] as const;
            }
          }),
        );

        const health: Record<string, unknown> = {
          server: "healthy",
          timestamp: new Date().toISOString(),
          adapters: Object.fromEntries(entries),
        };

        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(health, null, 2),
            },
          ],
        };
      },
      getAuditInterceptor,
    ),
  );
}

function registerListAdaptersTool(
  server: McpServer,
  adaptersMap: Map<string, DatabaseAdapter>,
  getAuditInterceptor?: () => AuditInterceptor | null,
): void {
  const listAdaptersOpts: Record<string, unknown> = {
    title: "List Adapters",
    description: "List all registered database adapters",
    icons: SERVER_ICONS,
    annotations: READ_ONLY,
  };

  server.registerTool(
    "list_adapters",
    listAdaptersOpts,
    withToolMetrics(
      "list_adapters",
      () => {
        const authCtx = getAuthContext();
        if (
          authCtx &&
          !scopesGrantToolAccess(authCtx.scopes, "list_adapters")
        ) {
          throw new InsufficientScopeError(["read"], authCtx.scopes);
        }

        const adapters = getPublicAdapterEntries(adaptersMap).map(
          ([id, adapter]) => ({
            id,
            type: adapter.type,
            name: adapter.name,
            version: adapter.version,
            connected: adapter.isConnected(),
          }),
        );

        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(adapters, null, 2),
            },
          ],
        };
      },
      getAuditInterceptor,
    ),
  );
}

/**
 * Register built-in server tools (health, info, etc.)
 */
export function registerBuiltInTools(
  server: McpServer,
  adaptersMap: Map<string, DatabaseAdapter>,
  config: McpServerConfig,
  toolFilter: ToolFilterConfig,
  getAuditInterceptor?: () => AuditInterceptor | null,
): void {
  registerServerInfoTool(
    server,
    adaptersMap,
    config,
    toolFilter,
    getAuditInterceptor,
  );
  registerServerHealthTool(server, adaptersMap, getAuditInterceptor);
  registerListAdaptersTool(server, adaptersMap, getAuditInterceptor);

  // Map scopes so these tools don't fail closed in enforcement or audit logging
  registerToolScopes(
    new Map([
      ["server_info", ["read"]],
      ["server_health", ["read"]],
      ["list_adapters", ["read"]],
    ]),
  );
  registerToolScope("server_info", "read");
  registerToolScope("server_health", "read");
  registerToolScope("list_adapters", "read");
}
