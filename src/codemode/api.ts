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
 * - Creates proxy methods that normalize positional args, enforce scopes/readonly,
 *   wire AuditInterceptor (for pre-mutation DDL snapshots & audit trails), and call handlers
 * - Exposes `help()` at top level and per-group for discoverability
 */

import type { ToolDefinition, RequestContext } from "../types/index.js";
import {
  type AuditInterceptor,
  executeWithToolMetrics,
} from "../audit/interceptor.js";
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
import { runInReadonlyContext } from "./readonly-context.js";
import { metrics } from "../observability/metrics.js";

export interface SqliteApiOptions {
  /** Whether execution is restricted to read-only operations */
  readonly?: boolean | undefined;
  /** Optional audit interceptor for per-tool audit logs and pre-mutation DDL snapshots */
  auditInterceptor?: AuditInterceptor | null | undefined;
  /** Unfiltered adapter tools used to attach structured scope-denial stubs on stripped methods/groups */
  allCandidateTools?: ToolDefinition[] | undefined;
}

/**
 * Convert tool name to camelCase method name.
 */
export function toolNameToMethodName(
  toolName: string,
  groupName: string,
): string {
  let name = toolName.replace(/^sqlite_/, "");

  if (groupName === "stats" && name.startsWith("stats_window")) {
    name = name.substring("stats_".length);
  }

  if (!KEEP_PREFIX_GROUPS.has(groupName)) {
    const groupPrefix = GROUP_PREFIX_MAP[groupName] ?? groupName + "_";
    if (name.startsWith(groupPrefix) && groupPrefix !== "") {
      name = name.substring(groupPrefix.length);
    }
  }

  return name.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
}

// =============================================================================
// Group API Factory
// =============================================================================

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

function createScopeDeniedStub(toolName: string): ApiBindingFn {
  return () => {
    metrics.recordToolCall(toolName, 0, false, 0, 0);
    return Promise.resolve(
      formatHandlerError(
        new AuthorizationError(
          `Forbidden: Required scope for tool '${toolName}' not granted.`,
          "INSUFFICIENT_SCOPE",
          {
            suggestion:
              "Authenticate with a token granting the required scope (read < write < admin).",
          },
        ),
      ),
    );
  };
}

/**
 * Create a group API from tool definitions.
 * Each tool becomes a method on the group object.
 */
function createGroupApi(
  groupName: string,
  tools: ToolDefinition[],
  baseContext?: RequestContext,
  options?: SqliteApiOptions,
  deniedTools?: ToolDefinition[],
): { api: GroupApiRecord; discoverableMethods: Set<string> } {
  const api: GroupApiRecord = {};
  const discoverableMethods = new Set<string>();
  const toolByCanonicalName = new Map<string, ToolDefinition>();
  const isReadonly =
    options?.readonly === true || baseContext?.readonly === true;
  const auditInterceptor = options?.auditInterceptor ?? null;

  const createBoundMethod =
    (invokedName: string, tool: ToolDefinition): ApiBindingFn =>
    async (...args: unknown[]) => {
      try {
        if (baseContext?.auth !== undefined) {
          if (
            !scopesGrantToolAccess(baseContext.auth.scopes ?? [], tool.name)
          ) {
            metrics.recordToolCall(tool.name, 0, false, 0, 0);
            throw new AuthorizationError(
              `Forbidden: Required scope for tool '${tool.name}' not granted.`,
              "INSUFFICIENT_SCOPE",
            );
          }
        }

        const normalizedParams =
          normalizeParams(invokedName, args, groupName) ?? {};
        const context: RequestContext = {
          timestamp: baseContext?.timestamp ?? new Date(),
          requestId: baseContext?.requestId ?? crypto.randomUUID(),
          isCodeMode: true,
          ...(isReadonly ? { readonly: true } : {}),
        };
        if (baseContext?.server !== undefined)
          context.server = baseContext.server;
        if (baseContext?.progressToken !== undefined)
          context.progressToken = baseContext.progressToken;
        if (baseContext?.auth !== undefined) context.auth = baseContext.auth;
        if (baseContext?.clientIp !== undefined)
          context.clientIp = baseContext.clientIp;

        const invokeHandler = (): Promise<unknown> =>
          isReadonly
            ? runInReadonlyContext(() => tool.handler(normalizedParams, context))
            : tool.handler(normalizedParams, context);

        if (auditInterceptor !== null) {
          return await auditInterceptor.around(
            tool.name,
            normalizedParams,
            context.requestId,
            invokeHandler,
          );
        }

        return await executeWithToolMetrics(
          tool.name,
          normalizedParams,
          invokeHandler,
        );
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    };

  for (const tool of tools) {
    const methodName = toolNameToMethodName(tool.name, groupName);
    toolByCanonicalName.set(methodName, tool);
    api[methodName] = createBoundMethod(methodName, tool);
    discoverableMethods.add(methodName);
  }

  const aliases = METHOD_ALIASES[groupName];
  if (aliases) {
    for (const [aliasName, canonicalName] of Object.entries(aliases)) {
      if (api[canonicalName] !== undefined) {
        discoverableMethods.add(aliasName);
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

  // Attach structured scope-denial stubs for tools stripped by OAuth scopes
  // so calling e.g. sqlite.admin.vacuum() under `write` scope returns a
  // structured AuthorizationError instead of throwing TypeError on undefined.
  if (deniedTools !== undefined && deniedTools.length > 0) {
    for (const denied of deniedTools) {
      const deniedMethod = toolNameToMethodName(denied.name, groupName);
      api[deniedMethod] ??= createScopeDeniedStub(denied.name);
      if (aliases) {
        for (const [aliasName, canonicalName] of Object.entries(aliases)) {
          if (canonicalName === deniedMethod) {
            api[aliasName] ??= createScopeDeniedStub(denied.name);
          }
        }
      }
    }
  }

  api["help"] = (): Promise<{
    group: string;
    methods: string[];
    examples: string[];
  }> => {
    const methods = [...discoverableMethods].sort();
    return Promise.resolve({
      group: groupName,
      methods,
      examples: GROUP_EXAMPLES[groupName] ?? [],
    });
  };

  return { api, discoverableMethods };
}

// =============================================================================
// SqliteApi Class
// =============================================================================

const ALL_API_GROUPS = [
  "core",
  "json",
  "text",
  "stats",
  "vector",
  "admin",
  "transactions",
  "geo",
  "introspection",
  "migration",
  "schema",
  "performance",
  "monitoring",
] as const;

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
  private readonly deniedToolsByGroup: Map<string, ToolDefinition[]>;
  private readonly discoverableByGroup: Map<string, Set<string>>;
  private readonly baseContext: RequestContext | undefined;

  constructor(
    tools: ToolDefinition[],
    baseContext?: RequestContext,
    options?: SqliteApiOptions,
  ) {
    this.baseContext = baseContext;
    this.toolsByGroup = new Map();
    this.deniedToolsByGroup = new Map();
    this.discoverableByGroup = new Map();

    const accessibleNames = new Set(tools.map((t) => t.name));

    for (const tool of tools) {
      if (tool.group === "codemode") continue;
      const existing = this.toolsByGroup.get(tool.group) ?? [];
      existing.push(tool);
      this.toolsByGroup.set(tool.group, existing);
    }

    if (options?.allCandidateTools !== undefined) {
      for (const candidate of options.allCandidateTools) {
        if (candidate.group === "codemode") continue;
        if (accessibleNames.has(candidate.name)) continue;
        const existing = this.deniedToolsByGroup.get(candidate.group) ?? [];
        existing.push(candidate);
        this.deniedToolsByGroup.set(candidate.group, existing);
      }
    }

    const buildGroup = (groupName: string): GroupApiRecord => {
      const built = createGroupApi(
        groupName,
        this.toolsByGroup.get(groupName) ?? [],
        baseContext,
        options,
        this.deniedToolsByGroup.get(groupName),
      );
      this.discoverableByGroup.set(groupName, built.discoverableMethods);
      return built.api;
    };

    this.core = buildGroup("core");
    this.json = buildGroup("json");
    this.text = buildGroup("text");
    this.stats = buildGroup("stats");
    this.vector = buildGroup("vector");
    this.admin = buildGroup("admin");
    this.transactions = buildGroup("transactions");
    this.geo = buildGroup("geo");
    this.introspection = buildGroup("introspection");
    this.migration = buildGroup("migration");
    this.schema = buildGroup("schema");
    this.performance = buildGroup("performance");
    this.monitoring = buildGroup("monitoring");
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
    const discoverable = this.discoverableByGroup.get(group);
    if (discoverable !== undefined && discoverable.size > 0) {
      return [...discoverable].sort();
    }
    const rawGroup: unknown = Reflect.get(this, group);
    if (typeof rawGroup !== "object" || rawGroup === null) return [];
    const methods: string[] = [];
    for (const k of Object.keys(rawGroup)) {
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
    const activeGroups = this.getGroups();
    const exposedGroups = new Set<string>([
      ...activeGroups,
      ...this.deniedToolsByGroup.keys(),
    ]);

    for (const group of ALL_API_GROUPS) {
      if (!exposedGroups.has(group)) continue;
      const rawGroup: unknown = Reflect.get(this, group);
      if (typeof rawGroup === "object" && rawGroup !== null) {
        bindings[group] = rawGroup as GroupApiRecord;
      }
    }

    if (exposedGroups.has("core")) {
      const rq = this.core["readQuery"];
      if (rq) bindings["readQuery"] = rq;
      const wq = this.core["writeQuery"];
      if (wq) bindings["writeQuery"] = wq;
    }

    if (exposedGroups.has("schema")) {
      const lt = this.schema["listTables"];
      if (lt) bindings["listTables"] = lt;
      const dt = this.schema["describeTable"];
      if (dt) bindings["describeTable"] = dt;
    }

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

export function createSqliteApi(
  tools: ToolDefinition[],
  baseContext?: RequestContext,
  options?: SqliteApiOptions,
): SqliteApi {
  return new SqliteApi(tools, baseContext, options);
}
