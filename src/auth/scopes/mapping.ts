import type { ToolGroup } from "../../types/index.js";
import { SCOPES, type StandardScope } from "./constants.js";
import { ALL_TOOL_GROUPS, TOOL_GROUPS } from "../../filtering/tool-constants.js";

/**
 * Declarative mapping from tool group to required minimum scope.
 * Single source of truth — all other scope-group arrays derive from this.
 */
export const TOOL_GROUP_SCOPES: Record<ToolGroup, StandardScope> = {
  core: SCOPES.READ,
  json: SCOPES.READ,
  text: SCOPES.READ,
  stats: SCOPES.READ,
  vector: SCOPES.READ,
  geo: SCOPES.READ,
  introspection: SCOPES.READ,
  migration: SCOPES.WRITE,
  transactions: SCOPES.WRITE,
  admin: SCOPES.ADMIN,
  codemode: SCOPES.READ,
  performance: SCOPES.READ,
  schema: SCOPES.WRITE,
  monitoring: SCOPES.READ,
};

/**
 * Get the required scope for a tool group.
 */
export function getScopeForToolGroup(group: ToolGroup): StandardScope {
  return TOOL_GROUP_SCOPES[group] ?? SCOPES.READ;
}

// Derived arrays for backward compatibility
const groupsForScope = (maxScope: StandardScope): ToolGroup[] => {
  const hierarchy: Record<StandardScope, number> = {
    read: 0,
    write: 1,
    admin: 2,
    full: 3,
  };
  const maxLevel = hierarchy[maxScope];
  return ALL_TOOL_GROUPS.filter(
    (group) => hierarchy[TOOL_GROUP_SCOPES[group]] <= maxLevel,
  );
};

/**
 * Tool groups accessible with read scope (read-only operations)
 */
export const READ_SCOPE_GROUPS: ToolGroup[] = groupsForScope(SCOPES.READ);

/**
 * Tool groups accessible with write scope (read + write operations)
 */
export const WRITE_SCOPE_GROUPS: ToolGroup[] = groupsForScope(SCOPES.WRITE);

/**
 * Tool groups accessible with admin scope (all operations)
 */
export const ADMIN_SCOPE_GROUPS: ToolGroup[] = groupsForScope(SCOPES.ADMIN);

// =============================================================================
// Per-Tool Scope Sets
// =============================================================================

/**
 * Create a set containing both bare and sqlite_-prefixed tool names.
 * MCP runtime registers tools with the `sqlite_` prefix, but internal
 * references use bare names. Both must match for scope enforcement.
 */
function withSqlitePrefix(names: Iterable<string>): ReadonlySet<string> {
  const set = new Set<string>();
  for (const name of names) {
    set.add(name);
    set.add(`sqlite_${name}`);
  }
  return set;
}

/**
 * Admin tools: derived from all tools in groups that require admin scope.
 * Automatically includes new tools added to admin/codemode groups.
 *
 * [INVARIANT]: Static ADMIN_TOOLS intentionally fails closed for all `TOOL_GROUPS.admin`
 * and DDL tools until `DbMcpServer.registerAdapter()` populates per-tool
 * `ToolDefinition.requiredScopes` via `registerToolScopes()`.
 *
 * Includes both bare (`execute_code`) and prefixed (`sqlite_execute_code`)
 * names so that the live HTTP scope enforcement middleware matches regardless
 * of how the JSON-RPC `tools/call` body names the tool.
 */
const adminToolNames: string[] = [];
for (const group of ALL_TOOL_GROUPS) {
  if (TOOL_GROUP_SCOPES[group] === SCOPES.ADMIN) {
    adminToolNames.push(...TOOL_GROUPS[group]);
  }
}
// Audit and config tools require admin scope.
// Passing bare names lets withSqlitePrefix generate both bare and sqlite_-prefixed entries
// without double-prefixing `sqlite_sqlite_audit_*`.
adminToolNames.push(
  "audit_list_backups",
  "audit_get_backup",
  "audit_cleanup",
  "audit_diff_backup",
  "audit_restore_backup",
  "audit_search",
  "server_config",
  "drop_table", // explicitly admin since it is destructive, despite being in core
  "enable_versioning", // admin scope needed for DDL
  "disable_versioning", // admin scope needed for DDL
  "create_table", // admin scope needed for DDL
  "alter_table", // admin scope needed for DDL
  "create_index", // admin scope needed for DDL
  "drop_index", // admin scope needed for DDL
  "create_trigger", // admin scope needed for DDL
  "drop_trigger", // admin scope needed for DDL
  "create_view", // admin scope needed for DDL
  "drop_view", // admin scope needed for DDL
  "spatialite_load",
  "migration_apply",
  "migration_rollback",
  "fts_rebuild",
);
export const ADMIN_TOOLS: ReadonlySet<string> =
  withSqlitePrefix(adminToolNames);

/**
 * Read-only tools: tools that only read data (SELECT, metadata, pure functions).
 * Used by `read` scope to allowlist tool access. Fail-closed: unlisted = denied.
 *
 * Sourced from actual tool names in TOOL_GROUPS (tool-constants.ts).
 */
export const READ_ONLY_TOOLS: ReadonlySet<string> = withSqlitePrefix([
  // Built-in server tools
  "server_info",
  "server_health",
  "list_adapters",
  // Core read operations
  "read_query",
  "list_tables",
  "describe_table",
  "get_indexes",
  "count",
  "exists",
  "list_triggers",
  "list_constraints",
  "list_views",
  "generate_series",
  "date_add",
  "date_diff",
  "check_version",
  // JSON read operations
  "json_valid",
  "json_extract",
  "json_type",
  "json_array_length",
  "json_keys",
  "json_each",
  "json_group_array",
  "json_group_object",
  "json_pretty",
  "json_query",
  "json_select",
  "json_validate_path",
  "json_analyze_schema",
  "json_storage_info",
  "json_diff",
  "json_security_scan",
  // Text read operations
  "regex_extract",
  "regex_match",
  "text_split",
  "text_concat",
  "text_trim",
  "text_case",
  "text_substring",
  "fuzzy_match",
  "phonetic_match",
  "text_normalize",
  "text_validate",
  "advanced_search",
  "text_sentiment",
  "fts_search",
  "fts_match_info",
  "fts_headline",
  "hybrid_search",
  // Stats (all read-only)
  "stats_basic",
  "stats_count",
  "stats_group_by",
  "stats_histogram",
  "stats_percentile",
  "stats_correlation",
  "stats_top_n",
  "stats_distinct",
  "stats_summary",
  "stats_frequency",
  "stats_outliers",
  "stats_regression",
  "stats_hypothesis",
  "stats_sample",
  "window_row_number",
  "window_rank",
  "window_lag_lead",
  "window_running_total",
  "window_moving_avg",
  "window_ntile",
  "stats_windowRowNumber",
  "stats_windowRank",
  "stats_windowLagLead",
  "stats_windowRunningTotal",
  "stats_windowMovingAvg",
  "stats_windowNtile",
  // Vector read operations
  "vector_search",
  "vector_get",
  "vector_count",
  "vector_stats",
  "vector_dimensions",
  "vector_normalize",
  "vector_distance",
  // Geo read operations
  "geo_distance",
  "geo_nearby",
  "geo_bounding_box",
  "geo_cluster",
  "spatialite_query",
  "spatialite_analyze",
  "spatialite_transform",
  // Introspection (all read-only)
  "dependency_graph",
  "topological_sort",
  "cascade_simulator",
  "schema_snapshot",
  "schema_diff",
  "constraint_analysis",
  "migration_risks",
  "storage_analysis",
  "index_audit",
  "query_plan",
  // Migration (read-only status/history)
  "migration_history",
  "migration_status",
  // Performance (all read-only)
  "explain_query",
  "query_cost",
  "index_hit_rate",
  "detect_query_anomalies",
  "detect_bloat_risk",
  "detect_schema_risks",
  // Monitoring (all read-only)
  "active_locks",
  "wal_size",
  "memory_usage",
  "database_stats",
  "pragma_compile_options",
  // Transactions (read-only status check)
  "transaction_status",
  // Codemode
  "execute_code",
]);

/**
 * Write tools: tools that modify data but don't require admin scope.
 * Used by `getRequiredScopeForTool()` for per-tool scope reporting.
 *
 * Sourced from actual tool names in TOOL_GROUPS (tool-constants.ts).
 */
export const WRITE_TOOLS: ReadonlySet<string> = withSqlitePrefix([
  // Core write operations
  "write_query",
  "upsert",
  "batch_insert",
  "truncate",
  "conditional_update",
  // JSON write operations
  "json_insert",
  "json_update",
  "json_set",
  "json_remove",
  "json_array_append",
  "json_merge",
  "create_json_collection",
  "jsonb_convert",
  "json_normalize_column",
  // Text write operations
  "text_replace",
  "fts_create",
  // Vector write operations
  "vector_create_table",
  "vector_store",
  "vector_batch_store",
  "vector_delete",
  // Geo write operations
  "spatialite_create_table",
  "spatialite_index",
  "spatialite_import",
  // Migration (write scope group)
  "migration_init",
  "migration_record",
  // Transactions (write scope group)
  "transaction_begin",
  "transaction_commit",
  "transaction_rollback",
  "transaction_savepoint",
  "transaction_release",
  "transaction_rollback_to",
  "transaction_execute",
]);
