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
import { startServerTransport } from "./transports.js";

import { logger } from "../utils/logger/index.js";

import { DbMcpError } from "../utils/errors/base.js";
import { ErrorCategory } from "../utils/errors/categories.js";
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
import {
  registerToolScopes,
  scopesGrantToolAccess,
} from "../auth/scopes/enforcement.js";
import { getAuthContext } from "../auth/auth-context.js";
import { SubscriptionManager } from "./subscription-manager.js";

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
      },
    );

    const originalCreateToolError: unknown = Reflect.get(this.server, "createToolError");
    const isCreateToolErrorFn = (fn: unknown): fn is (msg: string) => unknown => typeof fn === "function";

    if (isCreateToolErrorFn(originalCreateToolError)) {
      const typedOriginal = originalCreateToolError;
      const boundCreateToolError = typedOriginal.bind(this.server);
      Reflect.set(this.server, "createToolError", function (errorMessage: string) {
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
    );
    registerHelpResources(this.server, this.toolFilter);
    registerObservabilityResources(this.server);

    // Register admin tools if the admin group is enabled
    if (this.toolFilter.enabledGroups.has("admin")) {
      registerAdminTools(this.server);
    }

    // M-8: Monkey-patch tools/list at protocol layer to filter based on OAuth scopes
    // We must do this AFTER tools are registered, because the SDK lazily registers the 'tools/list' handler
    const internalServer: unknown = Reflect.get(this.server, "server");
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

    const originalListToolsHandler: unknown = handlers.get("tools/list");
    const isMcpHandler = (fn: unknown): fn is (req: unknown, extra: unknown) => Promise<unknown> => typeof fn === "function";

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
          if (authCtx && request !== null && typeof request === "object" && "params" in request && request.params !== null && typeof request.params === "object" && "uri" in request.params && typeof request.params.uri === "string") {
            const uri = request.params.uri;
            const hasAdmin = authCtx.scopes.includes("admin") || authCtx.scopes.includes("full");
            const hasRead = authCtx.scopes.includes("read") || authCtx.scopes.includes("write") || hasAdmin;
            const isAdminRes = uri === "sqlite://audit";
            if (isAdminRes && !hasAdmin) {
              throw new DbMcpError("Insufficient scope for resource. Requires 'admin' scope.", "INSUFFICIENT_SCOPE", ErrorCategory.AUTHORIZATION);
            }
            if (!isAdminRes && !hasRead) {
              throw new DbMcpError("Insufficient scope for resource. Requires 'read' scope.", "INSUFFICIENT_SCOPE", ErrorCategory.AUTHORIZATION);
            }
          }
          return await original(request, extra);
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
              throw new DbMcpError("Insufficient scope for prompt. Requires 'read' scope.", "INSUFFICIENT_SCOPE", ErrorCategory.AUTHORIZATION);
            }
          }
          return await original(request, extra);
        });
      }
    }

    // Initialize audit subsystem if configured
    if (config.audit?.enabled) {
      this.auditInitPromise = this.initializeAudit(config);
    }

    // Periodically push health updates if there are subscribers
    setInterval(() => {
      if (this.subscriptionManager.hasSubscribers("sqlite://health")) {
        void this.subscriptionManager.notifyResourceUpdated("sqlite://health");
      }
    }, 60_000).unref();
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

    // Wire up schema changed event to push resource updates
    adapter.on("schemaChanged", () => {
      void this.subscriptionManager.notifySchemaSubscribers();
    });

    // Register tool scopes dynamically for auth enforcement
    const toolDefs = adapter.getToolDefinitions();
    const scopesMap = new Map<string, string[]>();
    for (const tool of toolDefs) {
      if (tool.requiredScopes) {
        scopesMap.set(tool.name, tool.requiredScopes);
        scopesMap.set(`sqlite_${tool.name}`, tool.requiredScopes);
      }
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
    await startServerTransport(this.config, this.server);
  }

  /**
   * Gracefully shut down the server
   */
  async shutdown(): Promise<void> {
    logger.info("Shutting down db-mcp server...", { module: "SERVER" });

    // Disconnect all adapters
    for (const [id, adapter] of this.adapters) {
      try {
        await adapter.disconnect();
        logger.info(`Disconnected adapter: ${id}`, { module: "SERVER" });
      } catch (error: unknown) {
        logger.error(`Error disconnecting adapter ${id}`, {
          module: "SERVER",
          error: error instanceof Error ? error : undefined,
        });
      }
    }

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

    if (auditConfig.logPath !== "stderr") {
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
      registerAuditBackupTools(this.server, this.backupManager, this.adapters);
    }

    // Register sqlite_audit_search tool if admin group is enabled
    if (this.toolFilter.enabledGroups.has("admin")) {
      registerAuditSearchTool(this.server, this.auditLogger);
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
