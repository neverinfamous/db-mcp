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
import { type AuditInterceptor, executeWithToolMetrics } from "../audit/interceptor.js";
import type { ApiBindings, ApiBindingFn } from "./types.js";
import { buildProgressContext, sendProgress } from "../utils/progress-utils.js";
import { METHOD_ALIASES, GROUP_EXAMPLES, GROUP_PREFIX_MAP, KEEP_PREFIX_GROUPS } from "./api-constants.js";
import { scopesGrantToolAccess } from "../auth/scopes/enforcement.js";
import { formatHandlerError, AuthorizationError } from "../utils/errors/index.js";
import { normalizeParams } from "./normalization/index.js";
import { runInReadonlyContext } from "./readonly-context.js";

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
  "lag", "windowLag", "lead", "windowLead",
  "denseRank", "windowDenseRank", "percentRank", "windowPercentRank",
  "cumeDist", "windowCumeDist",
  "upper", "uppercase", "toUpper", "toUpperCase", "lower", "lowercase", "toLower", "toLowerCase",
]);

function buildScopeDeniedError(
  toolName: string,
  includeSuggestion: boolean,
): AuthorizationError {
  return new AuthorizationError(
    `Forbidden: Required scope for tool '${toolName}' not granted.`,
    "INSUFFICIENT_SCOPE",
    includeSuggestion
      ? {
          suggestion:
            "Authenticate with a token granting the required scope (read < write < admin).",
        }
      : undefined,
  );
}

async function executeScopeDeniedCall(
  toolName: string,
  args: unknown[],
  baseContext: RequestContext | undefined,
  auditInterceptor: AuditInterceptor | null,
  includeSuggestion: boolean,
): Promise<unknown> {
  const argsPayload =
    args.length === 1 ? args[0] : args.length > 1 ? args : {};
  const requestId = baseContext?.requestId ?? crypto.randomUUID();
  const denyFn = (): Promise<unknown> =>
    Promise.resolve(
      formatHandlerError(buildScopeDeniedError(toolName, includeSuggestion)),
    );

  if (auditInterceptor !== null) {
    return await auditInterceptor.around(
      toolName,
      argsPayload,
      requestId,
      denyFn,
      { skipSnapshot: true },
    );
  }

  return await executeWithToolMetrics(toolName, argsPayload, denyFn);
}

function createScopeDeniedStub(
  toolName: string,
  baseContext: RequestContext | undefined,
  auditInterceptor: AuditInterceptor | null,
): ApiBindingFn {
  return (...args: unknown[]) =>
    executeScopeDeniedCall(toolName, args, baseContext, auditInterceptor, true);
}

function buildInvocationContext(
  baseContext: RequestContext | undefined,
  isReadonly: boolean,
): RequestContext {
  const context: RequestContext = {
    timestamp: baseContext?.timestamp ?? new Date(),
    requestId: baseContext?.requestId ?? crypto.randomUUID(),
    isCodeMode: true,
    ...(isReadonly ? { readonly: true } : {}),
  };
  if (baseContext?.server !== undefined) context.server = baseContext.server;
  if (baseContext?.progressToken !== undefined) {
    context.progressToken = baseContext.progressToken;
  }
  if (baseContext?.auth !== undefined) context.auth = baseContext.auth;
  if (baseContext?.clientIp !== undefined) {
    context.clientIp = baseContext.clientIp;
  }
  return context;
}

function createBoundMethod(
  groupName: string,
  invokedName: string,
  tool: ToolDefinition,
  baseContext: RequestContext | undefined,
  isReadonly: boolean,
  auditInterceptor: AuditInterceptor | null,
): ApiBindingFn {
  return async (...args: unknown[]) => {
    try {
      if (
        baseContext?.auth !== undefined &&
        !scopesGrantToolAccess(baseContext.auth.scopes ?? [], tool.name)
      ) {
        return await executeScopeDeniedCall(
          tool.name,
          args,
          baseContext,
          auditInterceptor,
          false,
        );
      }

      const normalizedParams =
        normalizeParams(invokedName, args, groupName) ?? {};
      const context = buildInvocationContext(baseContext, isReadonly);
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
}

function attachGroupAliases(
  api: GroupApiRecord,
  discoverableMethods: Set<string>,
  toolByCanonicalName: Map<string, ToolDefinition>,
  aliases: Record<string, string> | undefined,
  bindMethod: (invokedName: string, tool: ToolDefinition) => ApiBindingFn,
): void {
  if (!aliases) return;
  for (const [aliasName, canonicalName] of Object.entries(aliases)) {
    if (toolByCanonicalName.has(aliasName)) continue;
    const canonicalFn = api[canonicalName];
    if (canonicalFn === undefined) continue;
    discoverableMethods.add(aliasName);
    const targetTool = toolByCanonicalName.get(canonicalName);
    api[aliasName] =
      targetTool !== undefined && ALIASES_WITH_CUSTOM_NORMALIZATION.has(aliasName)
        ? bindMethod(aliasName, targetTool)
        : canonicalFn;
  }
}

function attachDeniedToolStubs(
  api: GroupApiRecord,
  groupName: string,
  deniedTools: ToolDefinition[] | undefined,
  aliases: Record<string, string> | undefined,
  baseContext: RequestContext | undefined,
  auditInterceptor: AuditInterceptor | null,
): void {
  if (deniedTools === undefined || deniedTools.length === 0) return;
  const aliasEntries = aliases ? Object.entries(aliases) : [];
  for (const denied of deniedTools) {
    const deniedMethod = toolNameToMethodName(denied.name, groupName);
    api[deniedMethod] ??= createScopeDeniedStub(
      denied.name,
      baseContext,
      auditInterceptor,
    );
    for (const [aliasName, canonicalName] of aliasEntries) {
      if (canonicalName === deniedMethod) {
        api[aliasName] ??= createScopeDeniedStub(
          denied.name,
          baseContext,
          auditInterceptor,
        );
      }
    }
  }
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

  const bindMethod = (invokedName: string, tool: ToolDefinition): ApiBindingFn =>
    createBoundMethod(
      groupName,
      invokedName,
      tool,
      baseContext,
      isReadonly,
      auditInterceptor,
    );

  for (const tool of tools) {
    const methodName = toolNameToMethodName(tool.name, groupName);
    toolByCanonicalName.set(methodName, tool);
    api[methodName] = bindMethod(methodName, tool);
    discoverableMethods.add(methodName);
  }

  const aliases = METHOD_ALIASES[groupName];
  attachGroupAliases(api, discoverableMethods, toolByCanonicalName, aliases, bindMethod);
  attachDeniedToolStubs(
    api,
    groupName,
    deniedTools,
    aliases,
    baseContext,
    auditInterceptor,
  );

  api["help"] = (): Promise<{
    group: string;
    methods: string[];
    examples: string[];
  }> =>
    Promise.resolve({
      group: groupName,
      methods: [...discoverableMethods].sort(),
      examples: GROUP_EXAMPLES[groupName] ?? [],
    });

  return { api, discoverableMethods };
}

// =============================================================================
// SqliteApi Class
// =============================================================================

const ALL_API_GROUPS = [
  "core", "json", "text", "stats", "vector", "admin",
  "transactions", "geo", "introspection", "migration",
  "schema", "performance", "monitoring",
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
  private readonly groupApis: Map<string, GroupApiRecord>;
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
    this.groupApis = new Map();

    const accessibleNames = new Set(tools.map((t) => t.name));

    for (const tool of tools) {
      if (tool.group === "codemode") continue;
      const existing = this.toolsByGroup.get(tool.group) ?? [];
      existing.push(tool);
      this.toolsByGroup.set(tool.group, existing);
    }

    if (options?.allCandidateTools !== undefined) {
      for (const candidate of options.allCandidateTools) {
        if (candidate.group === "codemode" || accessibleNames.has(candidate.name)) {
          continue;
        }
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
      this.groupApis.set(groupName, built.api);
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

  /** Get all available groups */
  getGroups(): string[] {
    return [...this.toolsByGroup.keys()].sort();
  }

  /** Get method names for a group */
  getGroupMethods(group: string): string[] {
    const discoverable = this.discoverableByGroup.get(group);
    if (discoverable !== undefined && discoverable.size > 0) {
      return [...discoverable].sort();
    }
    const groupApi = this.groupApis.get(group);
    if (groupApi === undefined) return [];
    return Object.keys(groupApi)
      .filter((k) => k !== "help")
      .sort();
  }

  /** Create the sandbox bindings object injected as `sqlite` in the sandbox. */
  createSandboxBindings(): ApiBindings {
    const bindings: ApiBindings = {};
    const exposedGroups = new Set<string>([
      ...this.getGroups(),
      ...this.deniedToolsByGroup.keys(),
    ]);

    for (const group of ALL_API_GROUPS) {
      if (!exposedGroups.has(group)) continue;
      const groupApi = this.groupApis.get(group);
      if (groupApi !== undefined) bindings[group] = groupApi;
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
      if (!this.baseContext) return;
      const progressCtx = buildProgressContext(this.baseContext);
      if (!progressCtx) return;
      await sendProgress(
        progressCtx,
        typeof progress === "number" ? progress : 0,
        typeof total === "number" ? total : undefined,
        typeof message === "string" ? message : undefined,
      );
    };

    bindings["help"] = (): Promise<{
      groups: string[];
      totalMethods: number;
      usage: string;
    }> => {
      const groups = this.getGroups();
      const totalMethods = groups.reduce(
        (sum, group) => sum + this.getGroupMethods(group).length,
        0,
      );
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
