/**
 * db-mcp - MCP Server Instance Builder
 *
 * Factors per-instance McpServer creation and capability registration so both
 * the primary server and isolated stateful HTTP session servers share identical
 * tools, resources, prompts, subscriptions, and scope/error patches.
 */

import { McpServer } from "@modelcontextprotocol/server";
import type { SkillCatalog } from "@modelcontextprotocol/server/ext/skills";
import type {
  McpServerConfig,
  ToolFilterConfig,
} from "../types/index.js";
import type { DatabaseAdapter } from "../adapters/database-adapter.js";
import type { AuditLogger } from "../audit/logger.js";
import type { BackupManager } from "../audit/backup-manager.js";
import type { AuditInterceptor } from "../audit/interceptor.js";
import { INSTRUCTIONS } from "../constants/server-instructions/index.js";
import { createSdkLoggerAdapter } from "../utils/logger/index.js";
import { isToolEnabled } from "../filtering/tool-filter.js";
import { SubscriptionManager } from "./subscription-manager.js";
import { applyErrorPatch, applyScopePatches } from "./patches.js";
import { registerToolScopes } from "../auth/scopes/enforcement.js";
import { registerToolScope } from "../auth/scope-map.js";
import {
  registerBuiltInTools,
  registerHelpResources,
  registerObservabilityResources,
  registerAdminTools,
} from "./registration/index.js";
import {
  registerAuditResource,
  registerAuditBackupTools,
  registerAuditSearchTool,
} from "./registration/audit-tools/index.js";

export function registerAdapterToolScopes(
  adapter: DatabaseAdapter,
): ReturnType<DatabaseAdapter["getToolDefinitions"]> {
  const toolDefs = adapter.getToolDefinitions();
  const scopesMap = new Map<string, string[]>();
  for (const tool of toolDefs) {
    if (tool.requiredScopes) {
      const bareName = tool.name.replace(/^sqlite_/, "");
      scopesMap.set(tool.name, tool.requiredScopes);
      if (bareName !== tool.name) {
        scopesMap.set(bareName, tool.requiredScopes);
      }
    }
    registerToolScope(tool.name, tool.requiredScopes?.[0] ?? "admin");
  }
  registerToolScopes(scopesMap);
  return toolDefs;
}

export function wireAdapterRuntimeIntegrations(
  adapter: DatabaseAdapter,
  allowedIoRoots: string[] | undefined,
  auditInterceptor: AuditInterceptor | null,
  backupManager: BackupManager | null,
): void {
  if (
    "setAllowedIoRoots" in adapter &&
    typeof adapter.setAllowedIoRoots === "function"
  ) {
    adapter.setAllowedIoRoots(allowedIoRoots);
  }
  if (
    auditInterceptor &&
    "setAuditInterceptor" in adapter &&
    typeof adapter.setAuditInterceptor === "function"
  ) {
    adapter.setAuditInterceptor(auditInterceptor);
    auditInterceptor.setQueryAdapter({
      executeQuery: (sql: string, params: unknown[]) =>
        adapter.executeReadQuery(sql, params),
    });
  }
  if (
    backupManager &&
    "setBackupManager" in adapter &&
    typeof adapter.setBackupManager === "function"
  ) {
    adapter.setBackupManager(backupManager);
  }
}

export interface McpServerInstanceDeps {
  config: McpServerConfig;
  toolFilter: ToolFilterConfig;
  adapters: Map<string, DatabaseAdapter>;
  getAuditInterceptor: () => AuditInterceptor | null;
  auditLogger: AuditLogger | null;
  backupManager: BackupManager | null;
  includeAdapters?: boolean;
  skillCatalog?: SkillCatalog | null;
}

export interface BuiltMcpServerInstance {
  server: McpServer;
  subscriptionManager: SubscriptionManager;
}

/**
 * Construct and wire an McpServer instance with built-in tools, help/observability
 * resources, optional audit/admin tools, optional registered adapters, and scope/error patches.
 */
export function buildMcpServerInstance(
  deps: McpServerInstanceDeps,
): BuiltMcpServerInstance {
  const { config, toolFilter, adapters, getAuditInterceptor } = deps;

  const server = new McpServer(
    {
      name: config.name,
      version: config.version,
    },
    {
      capabilities: {
        logging: {},
      },
      instructions: INSTRUCTIONS,
      maxToolInputElements: 25_000,
      logger: createSdkLoggerAdapter("SERVER"),
    },
  );

  applyErrorPatch(server);

  const subscriptionManager = new SubscriptionManager(server);
  Object.assign(server, { subscriptionManager });

  if (config.statelessHttp !== true) {
    server.server.registerCapabilities({
      resources: {
        subscribe: true,
      },
    });
  }
  subscriptionManager.registerHandlers(config);

  registerBuiltInTools(
    server,
    adapters,
    config,
    toolFilter,
    getAuditInterceptor,
  );
  registerHelpResources(server, toolFilter);
  registerObservabilityResources(server);

  if (isToolEnabled({ name: "sqlite_server_config", group: "admin" }, toolFilter)) {
    registerAdminTools(server, getAuditInterceptor);
  }

  registerAuditCapabilitiesOnServer(server, deps);

  if (deps.includeAdapters) {
    for (const adapter of adapters.values()) {
      adapter.registerTools(server, toolFilter);
      adapter.registerResources(server);
      adapter.registerPrompts(server);
    }
  }

  deps.skillCatalog?.attach(server);

  applyScopePatches(server);

  return { server, subscriptionManager };
}

/**
 * Register audit resource, audit backup tools, and audit search tool on an McpServer.
 */
export function registerAuditCapabilitiesOnServer(
  server: McpServer,
  deps: McpServerInstanceDeps,
): void {
  const interceptor = deps.getAuditInterceptor();
  if (deps.auditLogger) {
    registerAuditResource(server, deps.auditLogger, deps.backupManager);
  }
  if (deps.backupManager) {
    registerAuditBackupTools(
      server,
      deps.backupManager,
      deps.adapters,
      interceptor,
      deps.toolFilter,
    );
  }
  if (
    deps.auditLogger &&
    isToolEnabled({ name: "sqlite_audit_search", group: "admin" }, deps.toolFilter)
  ) {
    registerAuditSearchTool(server, deps.auditLogger, interceptor);
  }
}
