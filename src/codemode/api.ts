/**
 * db-mcp - Code Mode API
 *
 * Generates the `sqlite.*` API object that is injected into the sandbox.
 * Each tool group becomes a namespace (e.g., `sqlite.core.readQuery()`).
 *
 * Architecture:
 * - Reads tool definitions from the adapter
 * - Groups tools by their `group` property
 * - Converts tool names to camelCase method names
 * - Creates proxy methods that normalize positional args and call handlers
 * - Exposes `help()` at top level and per-group for discoverability
 */

import type { ToolDefinition, RequestContext } from "../types/index.js";
import type { ApiBindings, ApiBindingFn } from "./types.js";
import { buildProgressContext, sendProgress } from "../utils/progress-utils.js";
import {
  METHOD_ALIASES,
  GROUP_EXAMPLES,
  GROUP_PREFIX_MAP,
  KEEP_PREFIX_GROUPS,
} from "./api-constants.js";
import { scopesGrantToolAccess } from "../auth/scopes/enforcement.js";
import {
  formatHandlerError,
  AuthorizationError,
} from "../utils/errors/index.js";
import { normalizeParams } from "./normalization/index.js";

/**
 * Convert tool name to camelCase method name.
 *
 * Examples:
 *   sqlite_read_query (core) → readQuery
 *   sqlite_json_extract (json) → extract
 *   sqlite_stats_basic (stats) → statsBasic
 *   sqlite_vector_search (vector) → search
 *   sqlite_geo_distance (geo) → distance
 *   sqlite_backup (admin) → backup
 *   sqlite_transaction_begin (admin) → transactionBegin
 *   sqlite_transaction_begin (transactions) → begin
 */
export function toolNameToMethodName(
  toolName: string,
  groupName: string,
): string {
  // Remove sqlite_ prefix
  let name = toolName.replace(/^sqlite_/, "");

  // Normalize WASM stats_window* tool names (e.g., sqlite_stats_windowRank → windowRank)
  if (groupName === "stats" && name.startsWith("stats_window")) {
    name = name.substring("stats_".length);
  }

  // For groups not in KEEP_PREFIX_GROUPS, strip the group prefix
  if (!KEEP_PREFIX_GROUPS.has(groupName)) {
    const groupPrefix = GROUP_PREFIX_MAP[groupName] ?? groupName + "_";
    if (name.startsWith(groupPrefix) && groupPrefix !== "") {
      name = name.substring(groupPrefix.length);
    }
  }

  // Convert snake_case to camelCase
  return name.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
}

// =============================================================================
// Group API Factory
// =============================================================================

/** Type alias for group API record */
type GroupApiRecord = Record<string, ApiBindingFn>;

const ALIASES_WITH_CUSTOM_NORMALIZATION = new Set([
  "lag",
  "windowLag",
  "lead",
  "windowLead",
  "denseRank",
  "windowDenseRank",
  "percentRank",
  "windowPercentRank",
  "cumeDist",
  "windowCumeDist",
  "upper",
  "uppercase",
  "toUpperCase",
  "lower",
  "lowercase",
  "toLowerCase",
]);

/**
 * Create a group API from tool definitions.
 * Each tool becomes a method on the group object.
 */
function createGroupApi(
  groupName: string,
  tools: ToolDefinition[],
  baseContext?: RequestContext,
): GroupApiRecord {
  const api: GroupApiRecord = {};
  const toolByCanonicalName = new Map<string, ToolDefinition>();

  const createBoundMethod =
    (invokedName: string, tool: ToolDefinition): ApiBindingFn =>
    async (...args: unknown[]) => {
      try {
        if (baseContext?.auth !== undefined) {
          if (
            !scopesGrantToolAccess(baseContext.auth.scopes ?? [], tool.name)
          ) {
            throw new AuthorizationError(
              `Forbidden: Required scope for tool '${tool.name}' not granted.`,
            );
          }
        }

        const normalizedParams =
          normalizeParams(invokedName, args, groupName) ?? {};
        const context: RequestContext = {
          timestamp: baseContext?.timestamp ?? new Date(),
          requestId: baseContext?.requestId ?? crypto.randomUUID(),
          isCodeMode: true,
        };
        if (baseContext?.server !== undefined)
          context.server = baseContext.server;
        if (baseContext?.progressToken !== undefined)
          context.progressToken = baseContext.progressToken;
        if (baseContext?.auth !== undefined) context.auth = baseContext.auth;
        if (baseContext?.clientIp !== undefined)
          context.clientIp = baseContext.clientIp;

        const result = await tool.handler(normalizedParams, context);

        return result;
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    };

  for (const tool of tools) {
    const methodName = toolNameToMethodName(tool.name, groupName);
    toolByCanonicalName.set(methodName, tool);
    api[methodName] = createBoundMethod(methodName, tool);
  }

  // Add method aliases
  const aliases = METHOD_ALIASES[groupName];
  if (aliases) {
    for (const [aliasName, canonicalName] of Object.entries(aliases)) {
      if (api[canonicalName] !== undefined) {
        const targetTool = toolByCanonicalName.get(canonicalName);
        if (
          targetTool !== undefined &&
          ALIASES_WITH_CUSTOM_NORMALIZATION.has(aliasName)
        ) {
          api[aliasName] = createBoundMethod(aliasName, targetTool);
        } else {
          api[aliasName] = api[canonicalName];
        }
      }
    }
  }

  // Add help() for discoverability
  api["help"] = (): Promise<{
    group: string;
    methods: string[];
    examples: string[];
  }> => {
    const methods: string[] = [];
    for (const k in api) {
      if (k !== "help") methods.push(k);
    }
    methods.sort();

    return Promise.resolve({
      group: groupName,
      methods,
      examples: GROUP_EXAMPLES[groupName] ?? [],
    });
  };

  return api;
}

// =============================================================================
// SqliteApi Class
// =============================================================================

/**
 * Main API class exposing all SQLite tool groups.
 * This is the object injected as `sqlite` in the sandbox.
 */
export class SqliteApi {
  readonly core: GroupApiRecord;
  readonly json: GroupApiRecord;
  readonly text: GroupApiRecord;
  readonly stats: GroupApiRecord;
  readonly vector: GroupApiRecord;
  readonly admin: GroupApiRecord;
  readonly transactions: GroupApiRecord;
  readonly geo: GroupApiRecord;
  readonly introspection: GroupApiRecord;
  readonly migration: GroupApiRecord;
  readonly schema: GroupApiRecord;
  readonly performance: GroupApiRecord;
  readonly monitoring: GroupApiRecord;

  private readonly toolsByGroup: Map<string, ToolDefinition[]>;
  private readonly baseContext: RequestContext | undefined;

  constructor(tools: ToolDefinition[], baseContext?: RequestContext) {
    this.baseContext = baseContext;
    // Group tools by their group property
    this.toolsByGroup = new Map();
    for (const tool of tools) {
      // Skip codemode tools (no recursion)
      if (tool.group === "codemode") continue;

      const existing = this.toolsByGroup.get(tool.group) ?? [];
      existing.push(tool);
      this.toolsByGroup.set(tool.group, existing);
    }

    // Create group-specific APIs for all groups
    this.core = createGroupApi(
      "core",
      this.toolsByGroup.get("core") ?? [],
      baseContext,
    );
    this.json = createGroupApi(
      "json",
      this.toolsByGroup.get("json") ?? [],
      baseContext,
    );
    this.text = createGroupApi(
      "text",
      this.toolsByGroup.get("text") ?? [],
      baseContext,
    );
    this.stats = createGroupApi(
      "stats",
      this.toolsByGroup.get("stats") ?? [],
      baseContext,
    );
    this.vector = createGroupApi(
      "vector",
      this.toolsByGroup.get("vector") ?? [],
      baseContext,
    );
    this.admin = createGroupApi(
      "admin",
      this.toolsByGroup.get("admin") ?? [],
      baseContext,
    );
    this.transactions = createGroupApi(
      "transactions",
      this.toolsByGroup.get("transactions") ?? [],
      baseContext,
    );
    this.geo = createGroupApi(
      "geo",
      this.toolsByGroup.get("geo") ?? [],
      baseContext,
    );
    this.introspection = createGroupApi(
      "introspection",
      this.toolsByGroup.get("introspection") ?? [],
      baseContext,
    );
    this.migration = createGroupApi(
      "migration",
      this.toolsByGroup.get("migration") ?? [],
      baseContext,
    );
    this.schema = createGroupApi(
      "schema",
      this.toolsByGroup.get("schema") ?? [],
      baseContext,
    );
    this.performance = createGroupApi(
      "performance",
      this.toolsByGroup.get("performance") ?? [],
      baseContext,
    );
    this.monitoring = createGroupApi(
      "monitoring",
      this.toolsByGroup.get("monitoring") ?? [],
      baseContext,
    );
  }

  /**
   * Get all available groups
   */
  getGroups(): string[] {
    return [...this.toolsByGroup.keys()].sort();
  }

  /**
   * Get method names for a group
   */
  getGroupMethods(group: string): string[] {
    const groupApi = Reflect.get(this, group) as GroupApiRecord | undefined;
    if (!groupApi || typeof groupApi !== "object") return [];
    const methods: string[] = [];
    for (const k in groupApi) {
      if (k !== "help") methods.push(k);
    }
    methods.sort();
    return methods;
  }

  /**
   * Create the sandbox bindings object.
   * This is the object injected as `sqlite` in the sandbox.
   * Includes group namespaces + top-level aliases for common operations.
   */
  createSandboxBindings(): ApiBindings {
    const bindings: ApiBindings = {};

    // Only expose groups that actually have tools in the current environment
    const activeGroups = this.getGroups();
    for (const group of activeGroups) {
      const groupApi = Reflect.get(this, group) as GroupApiRecord | undefined;
      if (groupApi !== undefined) {
        bindings[group] = groupApi;
      }
    }

    // Top-level convenience aliases (if core group is active)
    if (activeGroups.includes("core")) {
      const rq = this.core["readQuery"];
      if (rq) bindings["readQuery"] = rq;
      const wq = this.core["writeQuery"];
      if (wq) bindings["writeQuery"] = wq;
    }

    if (activeGroups.includes("schema")) {
      const lt = this.schema["listTables"];
      if (lt) bindings["listTables"] = lt;
      const dt = this.schema["describeTable"];
      if (dt) bindings["describeTable"] = dt;
    }

    // Progress notification reporting
    bindings["reportProgress"] = async (
      progress: unknown,
      total?: unknown,
      message?: unknown,
    ): Promise<void> => {
      const p = typeof progress === "number" ? progress : 0;
      const t = typeof total === "number" ? total : undefined;
      const m = typeof message === "string" ? message : undefined;
      if (this.baseContext) {
        const progressCtx = buildProgressContext(this.baseContext);
        if (progressCtx) {
          await sendProgress(progressCtx, p, t, m);
        }
      }
    };

    // Top-level help
    bindings["help"] = (): Promise<{
      groups: string[];
      totalMethods: number;
      usage: string;
    }> => {
      const groups = this.getGroups();
      let totalMethods = 0;
      for (const group of groups) {
        totalMethods += this.getGroupMethods(group).length;
      }
      return Promise.resolve({
        groups,
        totalMethods,
        usage:
          "Use sqlite.<group>.help() for group details. Example: sqlite.core.help()",
      });
    };

    return bindings;
  }
}

// =============================================================================
// Factory Function
// =============================================================================

/**
 * Create a SqliteApi instance from tool definitions.
 * Convenience factory for use in tool handler setup.
 */
export function createSqliteApi(
  tools: ToolDefinition[],
  baseContext?: RequestContext,
): SqliteApi {
  return new SqliteApi(tools, baseContext);
}
