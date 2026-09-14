/**
 * db-mcp - Database Adapter Interface
 *
 * Abstract base class for SQLite database adapters.
 * Provides a consistent interface for SQLite database operations
 * across WASM and native backend variants.
 *
 * Includes concrete default implementations for MCP registration
 * (registerTool, registerResource, registerPrompt) that subclasses
 * inherit. Override only if the adapter needs custom behavior.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import type {
  DatabaseConfig,
  DatabaseType,
  HealthStatus,
  QueryResult,
  SchemaInfo,
  TableInfo,
  AdapterCapabilities,
  ToolDefinition,
  ResourceDefinition,
  PromptDefinition,
  RequestContext,
  ToolGroup,
  ToolFilterConfig,
} from "../types/index.js";
import { isToolEnabled } from "../filtering/tool-filter.js";
import { ConnectionError } from "../utils/errors/index.js";
import { validateQuery } from "./query-validation.js";
import type { AuditInterceptor } from "../audit/interceptor.js";
import type { BackupManager } from "../audit/backup-manager.js";

import {
  registerToolImpl,
  registerResourceImpl,
  registerPromptImpl,
} from "./registration/index.js";
import { getAuthContext } from "../auth/auth-context.js";

import { EventEmitter } from "node:events";

/**
 * Abstract base class for database adapters
 */
export abstract class DatabaseAdapter extends EventEmitter {
  /** Database type identifier */
  abstract readonly type: DatabaseType;

  /** Human-readable adapter name */
  abstract readonly name: string;

  /** Adapter version */
  abstract readonly version: string;

  /** Connection status */
  protected connected = false;

  /** Database configuration */
  protected config: DatabaseConfig | null = null;

  // ===========================================================================
  // Connection Management
  // ===========================================================================

  /**
   * Connect to the database
   * @param config - Database connection configuration
   */
  abstract connect(config: DatabaseConfig): Promise<void>;

  /**
   * Disconnect from the database
   */
  abstract disconnect(): Promise<void>;

  /**
   * Check if connected to the database
   */
  isConnected(): boolean {
    return this.connected;
  }

  /**
   * Get health status of the database connection
   */
  abstract getHealth(): Promise<HealthStatus>;

  // ===========================================================================
  // Query Execution
  // ===========================================================================

  /**
   * Execute a read-only query (SELECT)
   * @param sql - SQL query string
   * @param params - Query parameters for prepared statements
   */
  abstract executeReadQuery(
    sql: string,
    params?: unknown[] | Record<string, unknown>,
  ): Promise<QueryResult>;

  /**
   * Execute a write query (INSERT, UPDATE, DELETE)
   * @param sql - SQL query string
   * @param params - Query parameters for prepared statements
   * @param skipValidation - Skip security validation (for trusted internal operations)
   */
  abstract executeWriteQuery(
    sql: string,
    params?: unknown[] | Record<string, unknown>,
  ): Promise<QueryResult>;

  abstract executeQuery(sql: string, params?: unknown[] | Record<string, unknown>): Promise<QueryResult>;

  /**
   * Execute a SQL script containing multiple statements (for migrations).
   * Bypasses standard query validation as scripts are validated separately.
   * @param sql - SQL script string
   */
  abstract executeScript(sql: string): Promise<void>;

  // ===========================================================================
  // Schema Introspection
  // ===========================================================================

  /**
   * Get full database schema information
   */
  abstract getSchema(): Promise<SchemaInfo>;

  /**
   * List all tables in the database
   */
  abstract listTables(): Promise<TableInfo[]>;

  /**
   * Describe a specific table's structure
   * @param tableName - Name of the table
   */
  abstract describeTable(tableName: string): Promise<TableInfo>;

  /**
   * List available schemas/databases
   */
  abstract listSchemas(): Promise<string[]>;

  // ===========================================================================
  // Capabilities
  // ===========================================================================

  /**
   * Get adapter capabilities
   */
  abstract getCapabilities(): AdapterCapabilities;

  /**
   * Get supported tool groups for this adapter
   */
  abstract getSupportedToolGroups(): ToolGroup[];

  // ===========================================================================
  // Audit Subsystem
  // ===========================================================================

  protected auditInterceptor: AuditInterceptor | null = null;
  protected backupManager: BackupManager | null = null;

  /**
   * Inject the audit interceptor.
   */
  setAuditInterceptor(interceptor: AuditInterceptor): void {
    this.auditInterceptor = interceptor;
  }

  /**
   * Inject the backup manager for tools to use natively.
   */
  setBackupManager(manager: BackupManager): void {
    this.backupManager = manager;
  }

  /**
   * Get the audit interceptor (used by registration layer and Code Mode).
   */
  getAuditInterceptor(): AuditInterceptor | null {
    return this.auditInterceptor;
  }

  protected allowedIoRoots?: string[] | undefined;

  /**
   * Inject the allowed IO roots for filesystem boundary enforcement.
   */
  setAllowedIoRoots(roots: string[] | undefined): void {
    this.allowedIoRoots = roots;
  }

  /**
   * Get the allowed IO roots for filesystem boundary enforcement.
   */
  getAllowedIoRoots(): string[] | undefined {
    return this.allowedIoRoots;
  }

  // ===========================================================================
  // Tool Registration
  // ===========================================================================

  /**
   * Get all tool definitions for this adapter
   */
  abstract getToolDefinitions(): ToolDefinition[];

  /**
   * Get all resource definitions for this adapter
   */
  abstract getResourceDefinitions(): ResourceDefinition[];

  /**
   * Get all prompt definitions for this adapter
   */
  abstract getPromptDefinitions(): PromptDefinition[];

  /**
   * Register tools with the MCP server
   * @param server - MCP server instance
   * @param filterConfig - Tool filter configuration
   */
  registerTools(server: McpServer, filterConfig: ToolFilterConfig): void {
    const tools = this.getToolDefinitions();

    for (const tool of tools) {
      if (!isToolEnabled(tool, filterConfig)) {
        continue;
      }

      this.registerTool(server, tool);
    }
  }

  /**
   * Register a single tool with the MCP server.
   * Uses modern registerTool() API for MCP 2025-11-25 compliance.
   * Subclasses may override for custom behavior.
   */
  protected registerTool(server: McpServer, tool: ToolDefinition): void {
    registerToolImpl(this, server, tool);
  }

  /**
   * Register resources with the MCP server
   */
  registerResources(server: McpServer): void {
    const resources = this.getResourceDefinitions();

    for (const resource of resources) {
      this.registerResource(server, resource);
    }
  }

  /**
   * Register a single resource with the MCP server.
   * Handles both static resources and URI templates.
   * Subclasses may override for custom behavior.
   */
  protected registerResource(
    server: McpServer,
    resource: ResourceDefinition,
  ): void {
    registerResourceImpl(this, server, resource);
  }

  /**
   * Register prompts with the MCP server
   */
  registerPrompts(server: McpServer): void {
    const prompts = this.getPromptDefinitions();

    for (const prompt of prompts) {
      this.registerPrompt(server, prompt);
    }
  }

  /**
   * Register a single prompt with the MCP server.
   * Subclasses may override for custom behavior.
   */
  protected registerPrompt(server: McpServer, prompt: PromptDefinition): void {
    registerPromptImpl(this, server, prompt);
  }

  // ===========================================================================
  // Utility Methods
  // ===========================================================================

  /**
   * Validate query for safety (SQL injection prevention)
   * @param sql - SQL query to validate
   * @param isReadOnly - Whether to enforce read-only restrictions
   */
  protected validateQuery(sql: string, isReadOnly: boolean): void {
    validateQuery(sql, isReadOnly);
  }

  /**
   * Create a request context for tool execution
   * @param requestId Optional request ID for tracing
   * @param server Optional MCP Server instance for progress notifications
   * @param progressToken Optional progress token from client request _meta
   */
  public createContext(
    requestId?: string,
    server?: unknown,
    progressToken?: string | number,
  ): RequestContext {
    const authContext = getAuthContext();
    const context: RequestContext = {
      timestamp: new Date(),
      requestId: requestId ?? crypto.randomUUID(),
      auth: authContext?.claims,
      clientIp: authContext?.clientIp,
    };
    if (server !== undefined) {
      context.server = server;
    }
    if (progressToken !== undefined) {
      context.progressToken = progressToken;
    }
    return context;
  }

  /**
   * Ensure the adapter is connected to the database.
   * Throws ConnectionError if not connected.
   * Subclasses may override to add additional checks (e.g., db instance null).
   */
  protected ensureConnected(): void {
    if (!this.connected) {
      throw new ConnectionError(
        "Not connected to database",
        "DB_NOT_CONNECTED",
      );
    }
  }

  /**
   * Get adapter info for logging/debugging
   */
  getInfo(): Record<string, unknown> {
    return {
      type: this.type,
      name: this.name,
      version: this.version,
      connected: this.connected,
      capabilities: this.getCapabilities(),
      toolGroups: this.getSupportedToolGroups(),
    };
  }
}
