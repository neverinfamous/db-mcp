/**
 * db-mcp - Main MCP Server
 *
 * SQLite MCP server with OAuth 2.1 authentication,
 * HTTP/SSE transport, and dynamic tool filtering.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type {
  McpServerConfig,
  DatabaseConfig,
  ToolFilterConfig,
} from "../types/index.js";
import { VERSION, NAME } from "../version.js";
import type { DatabaseAdapter } from "../adapters/database-adapter.js";
import {
  parseToolFilter,
  getFilterSummary,
  getToolFilterFromEnv,
  isToolEnabled,
} from "../filtering/tool-filter.js";
import { INSTRUCTIONS } from "../constants/server-instructions/index.js";
import {
  startServerTransport,
  type ServerTransportHandle,
} from "./transports.js";

import { logger } from "../utils/logger/index.js";


import { AuditLogger } from "../audit/logger.js";
import { SystemDb } from "../observability/system-db.js";
import { BackupManager } from "../audit/backup-manager.js";
import { metrics } from "../observability/metrics.js";
import { createAuditInterceptor } from "../audit/interceptor.js";
import type { AuditInterceptor } from "../audit/interceptor.js";
import {
  registerAuditResource,
  registerAuditBackupTools,
  registerAuditSearchTool,
} from "./registration/audit-tools/index.js";
import {
  registerBuiltInTools,
  registerHelpResources,
  registerObservabilityResources,
  registerAdminTools,
} from "./registration/index.js";
import { registerToolScopes } from "../auth/scopes/enforcement.js";
import { registerToolScope } from "../auth/scope-map.js";
import { SubscriptionManager } from "./subscription-manager.js";
import { applyErrorPatch, applyScopePatches } from "./patches.js";
import {
  cleanupCodeMode,
  closeCodeModeSecurity,
} from "../adapters/sqlite/tools/codemode.js";

/**
 * Main db-mcp server class
 *
 * Manages database adapters, tool registration, and MCP protocol handling.
 */
export class DbMcpServer {
  private server: McpServer;
  private adapters = new Map<string, DatabaseAdapter>();
  private toolFilter: ToolFilterConfig;
  private config: McpServerConfig;
  private auditLogger: AuditLogger | null = null;
  private backupManager: BackupManager | null = null;
  private systemDb: SystemDb | null = null;
  private auditInterceptor: AuditInterceptor | null = null;
  private auditInitPromise: Promise<void> | null = null;
  private transportHandle: ServerTransportHandle | undefined;
  private healthInterval: ReturnType<typeof setInterval> | undefined;
  public readonly subscriptionManager: SubscriptionManager;

  constructor(config: McpServerConfig) {
    this.config = config;

    // Resolve dynamic roots for explicit isolation if not explicitly provided
    let allowedIoRoots = config.allowedIoRoots;
    if (!allowedIoRoots) {
      if (config.transport === "http") {
        const errorMsg = `FATAL: Refusing to bind HTTP transport without explicit ALLOWED_IO_ROOTS. You MUST specify --allowed-io-roots (or ALLOWED_IO_ROOTS env var) to prevent ambient filesystem authority.`;
        logger.error(errorMsg, { module: "SERVER" });
        process.exit(1);
      }
      allowedIoRoots = []; // Empty array means NO filesystem access
      logger.warning(
        "⚠️ SECURITY WARNING: ALLOWED_IO_ROOTS not explicitly provided. Defaulting to empty array (NO filesystem access). You MUST specify --allowed-io-roots (or ALLOWED_IO_ROOTS env var) to enable filesystem tools.",
        { module: "SERVER" },
      );
    } else {
      logger.info("IO sandbox configured", {
        module: "SERVER",
        allowedRoots: allowedIoRoots,
      });
    }

    // Ensure the resolved roots are saved back to config so adapters get them
    this.config.allowedIoRoots = allowedIoRoots;

    // Initialize tool filter from config or environment (needed for help resources)
    this.toolFilter = config.toolFilter
      ? parseToolFilter(config.toolFilter)
      : getToolFilterFromEnv();

    // Initialize MCP server with slim instructions (~600 chars)
    this.server = new McpServer(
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
      },
    );

    applyErrorPatch(this.server);

    this.subscriptionManager = new SubscriptionManager(this.server);
    Object.assign(this.server, {
      subscriptionManager: this.subscriptionManager,
    });

    // Register subscription capability
    this.server.server.registerCapabilities({
      resources: {
        subscribe: true,
      },
    });

    // Register subscription handlers
    this.subscriptionManager.registerHandlers(this.config);

    // Log filter summary
    logger.info(getFilterSummary(this.toolFilter), { module: "FILTER" });

    // Log server initialization with capabilities
    logger.info("MCP Server initialized", {
      module: "SERVER",
      name: config.name,
      version: config.version,
      toolFilter: config.toolFilter ?? "none",
      capabilities: ["logging"],
    });

    // Register built-in tools and help resources
    registerBuiltInTools(
      this.server,
      this.adapters,
      this.config,
      this.toolFilter,
      () => this.auditInterceptor,
    );
    registerHelpResources(this.server, this.toolFilter);
    registerObservabilityResources(this.server);

    // Register admin tools if the admin group is enabled
    if (this.toolFilter.enabledGroups.has("admin")) {
      registerAdminTools(this.server, () => this.auditInterceptor);
    }

    // M-8: Monkey-patch list endpoints at protocol layer to filter based on OAuth scopes
    // We must do this AFTER tools are registered, because the SDK lazily registers the 'tools/list' handler
    applyScopePatches(this.server);

    // Initialize audit subsystem if configured
    if (config.audit?.enabled) {
      this.auditInitPromise = this.initializeAudit(config);
      void this.auditInitPromise.catch(() => undefined);
    }

    // Periodically push health updates if there are subscribers
    this.healthInterval = setInterval(() => {
      if (this.subscriptionManager.hasSubscribers("sqlite://health")) {
        void this.subscriptionManager.notifyResourceUpdated("sqlite://health");
      }
    }, 60_000);
    this.healthInterval.unref();
  }

  /**
   * Register a database adapter
   */
  async registerAdapter(
    adapter: DatabaseAdapter,
    config: DatabaseConfig,
  ): Promise<void> {
    const adapterId = `${adapter.type}:${config.connectionString ?? "default"}`;

    // Wait for audit subsystem to initialize before registering adapters
    if (this.auditInitPromise) {
      await this.auditInitPromise;
    }

    // Connect to database
    await adapter.connect(config);

    // Store adapter
    this.adapters.set(adapterId, adapter);

    // Inject allowed IO roots if supported
    if (
      "setAllowedIoRoots" in adapter &&
      typeof adapter.setAllowedIoRoots === "function"
    ) {
      adapter.setAllowedIoRoots(this.config.allowedIoRoots);
    }

    // Inject audit interceptor if available (narrowed for type-only import)
    if (
      this.auditInterceptor &&
      "setAuditInterceptor" in adapter &&
      typeof adapter.setAuditInterceptor === "function"
    ) {
      adapter.setAuditInterceptor(this.auditInterceptor);

      this.auditInterceptor.setQueryAdapter({
        executeQuery: (sql: string, params: unknown[]) => adapter.executeReadQuery(sql, params),
      });
    }
    if (
      this.backupManager &&
      "setBackupManager" in adapter &&
      typeof adapter.setBackupManager === "function"
    ) {
      adapter.setBackupManager(this.backupManager);
    }

    // Register adapter's tools with filtering
    adapter.registerTools(this.server, this.toolFilter);
    adapter.registerResources(this.server);
    adapter.registerPrompts(this.server);
    // Re-apply idempotently so lazily initialized prompt/template handlers are scope-patched
    applyScopePatches(this.server);

    // Wire up schema changed event to push resource updates
    adapter.on("schemaChanged", () => {
      void this.subscriptionManager.notifySchemaSubscribers();
    });

    // Register tool scopes dynamically for auth enforcement and audit categorization
    const toolDefs = adapter.getToolDefinitions();
    const scopesMap = new Map<string, string[]>();
    for (const tool of toolDefs) {
      if (tool.requiredScopes) {
        scopesMap.set(tool.name, tool.requiredScopes);
        scopesMap.set(`sqlite_${tool.name}`, tool.requiredScopes);
      }
      registerToolScope(tool.name, tool.requiredScopes?.[0] ?? "admin");
    }
    registerToolScopes(scopesMap);

    const enabledToolCount = toolDefs.filter((t) =>
      isToolEnabled(t, this.toolFilter),
    ).length;

    if (!this.config.toolFilter && enabledToolCount > 50) {
      logger.warning(
        `CONTEXT BLOAT WARNING: ${enabledToolCount} tools are being registered without a tool filter.\n` +
          `  This may consume excessive context window in the LLM. Consider using '--tool-filter codemode' or '--tool-filter starter' to save tokens.`,
        { module: "SERVER" },
      );
    }

    logger.info(`Registered adapter: ${adapter.name} (${adapterId})`, {
      module: "SERVER",
    });

    // Pre-register all enabled tools and resources for metrics (Datadog monotonic_diff).
    // When Code Mode is active, pre-register all inner adapter tools too so first-call deltas
    // are captured on fresh DBs without losing the initial monotonic_diff sample.
    const preRegisterToolNames = this.toolFilter.enabledGroups.has("codemode")
      ? toolDefs.map((t) => t.name)
      : toolDefs
          .filter((t) => isToolEnabled(t, this.toolFilter))
          .map((t) => t.name);
    metrics.preRegisterTools(preRegisterToolNames);

    const resourceDefs = adapter.getResourceDefinitions?.() ?? [];
    const resourceUris = resourceDefs.map(
      (r: { uri: string }) => r.uri,
    );
    metrics.preRegisterResources(resourceUris);
  }

  /**
   * Get an adapter by ID
   */
  getAdapter(adapterId: string): DatabaseAdapter | undefined {
    return this.adapters.get(adapterId);
  }

  /**
   * Get all registered adapters
   */
  getAdapters(): Map<string, DatabaseAdapter> {
    return this.adapters;
  }

  /**
   * Start the server with the configured transport
   */
  async start(): Promise<void> {
    if (this.auditInitPromise) {
      await this.auditInitPromise;
    }
    this.transportHandle = await startServerTransport(this.config, this.server);
  }

  /**
   * Gracefully shut down the server
   */
  async shutdown(): Promise<void> {
    logger.info("Shutting down db-mcp server...", { module: "SERVER" });

    if (this.auditInitPromise) {
      await this.auditInitPromise.catch(() => undefined);
    }

    if (this.healthInterval !== undefined) {
      clearInterval(this.healthInterval);
      this.healthInterval = undefined;
    }

    if (this.transportHandle) {
      await this.transportHandle.close();
      this.transportHandle = undefined;
    }

    // Disconnect all adapters
    await Promise.allSettled(
      [...this.adapters.entries()].map(async ([id, adapter]) => {
        try {
          await adapter.disconnect();
          logger.info(`Disconnected adapter: ${id}`, { module: "SERVER" });
        } catch (error: unknown) {
          logger.error(`Error disconnecting adapter ${id}`, {
            module: "SERVER",
            error: error instanceof Error ? error : undefined,
          });
        }
      }),
    );

    // Close audit logger
    if (this.auditLogger) {
      await this.auditLogger.close();
      logger.info("Audit logger closed", { module: "AUDIT" });
    }

    // Close metrics and SystemDb
    metrics.close();
    if (this.systemDb) {
      this.systemDb.close();
      logger.info("System database closed", { module: "SYSTEM_DB" });
    }

    // Flush backup manager
    if (this.backupManager) {
      await this.backupManager.flush();
      logger.info("Backup manager flushed", { module: "AUDIT" });
    }

    // Dispose Code Mode sandbox pool and close security manager (timer + optional Redis client)
    cleanupCodeMode();
    await closeCodeModeSecurity();

    // Close MCP server
    await this.server.close();
    logger.info("Server shutdown complete", { module: "SERVER" });
  }

  /**
   * Initialize the audit subsystem: logger, interceptor, backup manager,
   * sqlite://audit resource, and audit backup tools.
   */
  private async initializeAudit(config: McpServerConfig): Promise<void> {
    const auditConfig = config.audit;
    if (!auditConfig?.enabled) return;

    if (auditConfig.logPath.toLowerCase() !== "stderr") {
      this.systemDb = new SystemDb({ dbPath: auditConfig.logPath });
      await this.systemDb.init();
      metrics.setSystemDb(this.systemDb);
    }

    // Create audit logger and eagerly touch the log file
    this.auditLogger = new AuditLogger(auditConfig, this.systemDb);
    await this.auditLogger.init();

    // Create backup manager if configured
    if (auditConfig.backup?.enabled) {
      this.backupManager = new BackupManager(
        auditConfig.backup,
        auditConfig.logPath,
      );
    }

    // Create interceptor (backup + query adapter wired after first adapter registers)
    this.auditInterceptor = createAuditInterceptor(
      this.auditLogger,
      this.backupManager ?? undefined,
    );

    // Register sqlite://audit resource
    registerAuditResource(this.server, this.auditLogger, this.backupManager);

    // Register audit backup tools only if admin group is enabled in the tool filter
    if (this.backupManager && this.toolFilter.enabledGroups.has("admin")) {
      registerAuditBackupTools(
        this.server,
        this.backupManager,
        this.adapters,
        this.auditInterceptor,
      );
    }

    // Register sqlite_audit_search tool if admin group is enabled
    if (this.toolFilter.enabledGroups.has("admin")) {
      registerAuditSearchTool(
        this.server,
        this.auditLogger,
        this.auditInterceptor,
      );
    }

    logger.info(
      `Audit logging enabled (${auditConfig.logPath}, redact=${String(auditConfig.redact)}, reads=${String(auditConfig.auditReads)}, backup=${String(!!auditConfig.backup?.enabled)})`,
      { module: "AUDIT" },
    );
  }
}

/**
 * Create and configure a db-mcp server instance
 */
export function createServer(config: McpServerConfig): DbMcpServer {
  return new DbMcpServer(config);
}

/**
 * Default server configuration
 */
export const DEFAULT_CONFIG: Partial<McpServerConfig> = {
  name: NAME,
  version: VERSION,
  transport: "stdio",
  databases: [],
};
