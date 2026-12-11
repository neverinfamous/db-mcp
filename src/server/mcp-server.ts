/**
 * db-mcp - Main MCP Server
 *
 * SQLite MCP server with OAuth 2.1 authentication,
 * HTTP/SSE transport, and dynamic tool filtering.
 */

import type { McpServer } from "@modelcontextprotocol/server";
import type { SkillCatalog } from "@modelcontextprotocol/server/ext/skills";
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
import {
  startServerTransport,
  type ServerTransportHandle,
} from "./transports.js";

import { logger } from "../utils/logger/index.js";
import { ConfigurationError } from "../utils/errors/classes.js";

import { AuditLogger } from "../audit/logger.js";
import { SystemDb } from "../observability/system-db.js";
import { BackupManager } from "../audit/backup-manager.js";
import { metrics } from "../observability/metrics.js";
import { createAuditInterceptor } from "../audit/interceptor.js";
import type { AuditInterceptor } from "../audit/interceptor.js";
import type { SubscriptionManager } from "./subscription-manager.js";
import { applyScopePatches } from "./patches.js";
import {
  buildMcpServerInstance,
  registerAdapterToolScopes,
  registerAuditCapabilitiesOnServer,
  wireAdapterRuntimeIntegrations,
  type McpServerInstanceDeps,
} from "./mcp-server-setup.js";
import { loadBundledSkillCatalog } from "./bundled-skills.js";
import { getCodeModeShutdownHooks } from "../codemode/shutdown-registry.js";
import {
  closeAuditAndStorage,
  closeSessionServers,
  disconnectAllAdapters,
  type ShutdownResources,
} from "./mcp-server-shutdown.js";

function hasNativeBackendProbe(
  adapter: object,
): adapter is { isNativeBackend: () => boolean } {
  return (
    "isNativeBackend" in adapter &&
    typeof adapter.isNativeBackend === "function"
  );
}

function isNativeDatabaseAdapter(adapter: DatabaseAdapter): boolean {
  if (hasNativeBackendProbe(adapter)) {
    return adapter.isNativeBackend();
  }
  return adapter.name.toLowerCase().includes("native");
}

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
  private shutdownPromise: Promise<void> | undefined;
  private transportHandle: ServerTransportHandle | undefined;
  private healthInterval: ReturnType<typeof setInterval> | undefined;
  private skillCatalog: SkillCatalog | null = null;
  private skillsAttached = false;
  private sessionServers = new Set<McpServer>();
  private subscriptionManagers = new Set<SubscriptionManager>();
  public readonly subscriptionManager: SubscriptionManager;

  constructor(config: McpServerConfig) {
    this.config = config;

    // Resolve dynamic roots for explicit isolation if not explicitly provided
    let allowedIoRoots = config.allowedIoRoots;
    if (!allowedIoRoots) {
      if (config.transport === "http") {
        const errorMsg = `FATAL: Refusing to bind HTTP transport without explicit ALLOWED_IO_ROOTS. You MUST specify --allowed-io-roots (or ALLOWED_IO_ROOTS env var) to prevent ambient filesystem authority.`;
        logger.error(errorMsg, { module: "SERVER" });
        throw new ConfigurationError(errorMsg);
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

    const built = buildMcpServerInstance(this.buildServerDeps(false));
    this.server = built.server;
    this.subscriptionManager = built.subscriptionManager;
    this.subscriptionManagers.add(this.subscriptionManager);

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

    // Initialize audit subsystem if configured
    if (config.audit?.enabled) {
      this.auditInitPromise = this.initializeAudit(config);
      void this.auditInitPromise.catch(() => undefined);
    }

    // Periodically push health updates if there are subscribers
    this.healthInterval = setInterval(() => {
      for (const subMgr of this.subscriptionManagers) {
        if (subMgr.hasSubscribers("sqlite://health")) {
          void subMgr.notifyResourceUpdated("sqlite://health");
        }
      }
    }, 60_000);
    this.healthInterval.unref();
  }

  private buildServerDeps(includeAdapters: boolean): McpServerInstanceDeps {
    return {
      config: this.config,
      toolFilter: this.toolFilter,
      adapters: this.adapters,
      getAuditInterceptor: () => this.auditInterceptor,
      auditLogger: this.auditLogger,
      backupManager: this.backupManager,
      includeAdapters,
      skillCatalog: this.skillCatalog,
    };
  }

  /** Create an isolated McpServer instance for a single stateful HTTP session. */
  createSessionServer(): McpServer {
    const { server, subscriptionManager } = buildMcpServerInstance(
      this.buildServerDeps(true),
    );
    this.sessionServers.add(server);
    this.subscriptionManagers.add(subscriptionManager);

    const originalClose = server.close.bind(server);
    server.close = async (): Promise<void> => {
      this.subscriptionManagers.delete(subscriptionManager);
      this.sessionServers.delete(server);
      await originalClose();
    };

    return server;
  }

  /**
   * Register a database adapter
   */
  async registerAdapter(
    adapter: DatabaseAdapter,
    config: DatabaseConfig,
  ): Promise<void> {
    const adapterId = `${adapter.type}:${config.connectionString ?? "default"}`;
    if (this.adapters.size > 0) {
      throw new ConfigurationError(
        `Cannot register adapter '${adapterId}': db-mcp supports at most one database adapter per server instance (already registered: ${Array.from(this.adapters.keys()).join(", ")}).`,
      );
    }

    // Wait for audit subsystem to initialize before registering adapters
    if (this.auditInitPromise) {
      await this.auditInitPromise;
    }

    await adapter.connect(config);
    this.adapters.set(adapterId, adapter);
    metrics.setServerInfo(isNativeDatabaseAdapter(adapter) ? "native" : "wasm");
    wireAdapterRuntimeIntegrations(
      adapter,
      this.config.allowedIoRoots,
      this.auditInterceptor,
      this.backupManager,
    );

    // Register adapter's tools with filtering
    adapter.registerTools(this.server, this.toolFilter);
    adapter.registerResources(this.server);
    adapter.registerPrompts(this.server);
    // Re-apply idempotently so lazily initialized prompt/template handlers are scope-patched
    applyScopePatches(this.server);

    // Wire up schema changed event to push resource updates across active sessions
    adapter.on("schemaChanged", () => {
      for (const subMgr of this.subscriptionManagers) {
        void subMgr.notifySchemaSubscribers();
      }
    });

    // Register tool scopes dynamically for auth enforcement and audit categorization
    const toolDefs = registerAdapterToolScopes(adapter);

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

    const preRegisterToolNames = isToolEnabled(
      { name: "sqlite_execute_code", group: "codemode" },
      this.toolFilter,
    )
      ? toolDefs.map((t) => t.name)
      : toolDefs.filter((t) => isToolEnabled(t, this.toolFilter)).map((t) => t.name);
    metrics.preRegisterTools(preRegisterToolNames);

    const resourceDefs = adapter.getResourceDefinitions?.() ?? [];
    metrics.preRegisterResources(resourceDefs.map((r: { uri: string }) => r.uri));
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
    // [INTENT] Serve bundled skills (SEP-2640) before any transport connects.
    if (!this.skillsAttached) {
      this.skillCatalog ??= (await loadBundledSkillCatalog()) ?? null;
      this.skillCatalog?.attach(this.server);
      this.skillsAttached = true;
      applyScopePatches(this.server);
    }
    this.transportHandle = await startServerTransport(
      this.config,
      this.server,
      this.config.statelessHttp ? undefined : () => this.createSessionServer(),
    );
  }

  /**
   * Gracefully shut down the server (idempotent for overlapping signals)
   */
  async shutdown(): Promise<void> {
    this.shutdownPromise ??= this.performShutdown();
    return this.shutdownPromise;
  }

  private async performShutdown(): Promise<void> {
    logger.info("Shutting down db-mcp server...", { module: "SERVER" });

    let firstError: Error | undefined;
    const recordError = (stepName: string, error: unknown): void => {
      const normalized =
        error instanceof Error
          ? error
          : new Error(typeof error === "string" ? error : "Unknown shutdown error");
      firstError ??= normalized;
      logger.error(`Error during server shutdown step (${stepName})`, {
        module: "SERVER",
        error: normalized,
      });
    };
    const runCleanupStep = async (
      stepName: string,
      fn: () => Promise<void> | void,
    ): Promise<void> => {
      try {
        await fn();
      } catch (error: unknown) {
        recordError(stepName, error);
      }
    };

    if (this.auditInitPromise) {
      await this.auditInitPromise.catch(() => undefined);
    }
    if (this.healthInterval !== undefined) {
      clearInterval(this.healthInterval);
      this.healthInterval = undefined;
    }
    if (this.transportHandle) {
      const handle = this.transportHandle;
      this.transportHandle = undefined;
      await runCleanupStep("transportHandle.close", () => handle.close());
    }
    await runCleanupStep("sessionServers.close", () =>
      closeSessionServers(this.sessionServers),
    );
    await disconnectAllAdapters(this.adapters, recordError);
    const shutdownResources: ShutdownResources = {
      sessionServers: this.sessionServers,
      adapters: this.adapters,
      auditLogger: this.auditLogger,
      systemDb: this.systemDb,
      backupManager: this.backupManager,
    };
    await closeAuditAndStorage(shutdownResources, runCleanupStep);
    this.auditLogger = shutdownResources.auditLogger;
    this.systemDb = shutdownResources.systemDb;
    this.backupManager = shutdownResources.backupManager;
    await getCodeModeShutdownHooks().reduce<Promise<void>>(
      async (chain, hook) => {
        await chain;
        await runCleanupStep(hook.name, hook.run);
      },
      Promise.resolve(),
    );
    await runCleanupStep("server.close", () => this.server.close());

    if (firstError !== undefined) {
      throw firstError;
    }
    logger.info("Server shutdown complete", { module: "SERVER" });
  }

  /**
   * Initialize the audit subsystem: logger, interceptor, backup manager,
   * sqlite://audit resource, and audit backup tools.
   */
  private async initializeAudit(config: McpServerConfig): Promise<void> {
    const auditConfig = config.audit;
    if (!auditConfig?.enabled) return;

    if (auditConfig.logPath.trim().toLowerCase() !== "stderr") {
      this.systemDb = new SystemDb({ dbPath: auditConfig.logPath });
      await this.systemDb.init();
      metrics.setSystemDb(this.systemDb);
    }

    // Create audit logger (storage initialization is handled by SystemDb above)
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

    registerAuditCapabilitiesOnServer(this.server, this.buildServerDeps(false));
    applyScopePatches(this.server);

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
