/**
 * db-mcp - Tool Constants
 *
 * Defines the tool groups and meta-groups used for filtering.
 *
 * GROUP TOOLS (adapter-registered, accessible via Code Mode sqlite.help()):
 *   core: 13 tools (core/queries.ts, core/datetime.ts, core/versioning.ts)
 *   schema: 16 tools (core/tables.ts, core/indexes.ts, core/triggers.ts, core/constraints.ts, core/alter-table.ts, virtual/views.ts, virtual/extensions.ts)
 *   performance: 6 tools (performance/explain.ts, stats/anomaly-detection.ts, stats/schema-risks.ts)
 *   monitoring: 5 tools (monitoring/locks.ts, monitoring/stats.ts)
 *   json: 25 tools (json-operations/crud+query+transform+security+diff.ts, json-helpers/read+write.ts)
 *   text: 15 WASM / 20 Native (text/regex+formatting+search+validate+sentiment.ts, fts.ts)
 *   stats: 20 tools (14 core stats + 6 Native window_* / 6 WASM stats_window*)
 *   vector: 11 tools (vector/storage+search+metadata.ts)
 *   admin: 26 tools (admin/backup+verify+pragma+reindex+wal.ts, virtual/vtable+extensions+analysis.ts)
 *   transactions: 8 Native (native: transactions.ts)
 *   geo: 4 WASM / 11 Native (geo.ts, native: spatialite/tools+analysis.ts)
 *   introspection: 10 tools (introspection/graph/tools.ts, analysis/constraints+risks+snapshot+diff.ts, diagnostics/storage+indexes+query-plan.ts)
 *   migration: 6 tools (migration/tracking.ts) — opt-in
 *   codemode: 1 tool (codemode.ts)
 *   Subtotal: 157 WASM / 177 Native (excluding Code Mode)
 *
 * AUDIT & ADMIN TOOLS (server-level, MCP-only — NOT exposed in Code Mode):
 *   7 tools (server/registration/audit-tools/*, admin-tools.ts)
 *
 * TOOL COUNT TAXONOMY:
 *   Group tools:     177 Native / 157 WASM  (13 domain groups excluding Code Mode)
 *   Code Mode:         1 Native /   1 WASM  (sqlite_execute_code)
 *   Audit & Admin:     7 Native /   7 WASM  (MCP-only)
 *   Server Built-in:   3 Native /   3 WASM  (server_info, server_health, list_adapters)
 *   MCP total:       188 Native / 168 WASM  (tools/list response)
 */

import type { ToolGroup, MetaGroup } from "../types/index.js";

/**
 * All valid tool groups
 */
export const ALL_TOOL_GROUPS: ToolGroup[] = [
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
  "codemode",
  "performance",
  "schema",
  "monitoring",
];

/**
 * Tool groups - kept for backwards compatibility with auth/scopes/mapping.ts
 * The actual filtering uses the tool's 'group' property, not these lists.
 */
export const TOOL_GROUPS: Record<ToolGroup, string[]> = {
  core: [
    "read_query",
    "write_query",
    "upsert",
    "batch_insert",
    "count",
    "exists",
    "truncate",
    "date_add",
    "date_diff",
    "enable_versioning",
    "disable_versioning",
    "check_version",
    "conditional_update",
  ],
  json: [
    // CRUD + Query + Collection (8: crud.ts, query.ts, write.ts)
    "json_insert",
    "json_update",
    "json_select",
    "json_query",
    "json_validate_path",
    "json_merge",
    "json_analyze_schema",
    "create_json_collection",
    // Transform + Read (12: transform.ts, read.ts)
    "json_valid",
    "json_extract",
    "json_set",
    "json_remove",
    "json_type",
    "json_array_length",
    "json_array_append",
    "json_keys",
    "json_each",
    "json_group_array",
    "json_group_object",
    "json_pretty",
    // JSONB + Storage (3: write.ts, read.ts)
    "jsonb_convert",
    "json_storage_info",
    "json_normalize_column",
    // Security (1: security.ts)
    "json_security_scan",
    // Diff (1: diff.ts)
    "json_diff",
  ],
  text: [
    // Text Tools (15 WASM)
    "regex_extract",
    "regex_match",
    "text_split",
    "text_concat",
    "text_replace",
    "text_trim",
    "text_case",
    "text_substring",
    "fuzzy_match",
    "phonetic_match",
    "text_normalize",
    "text_validate",
    "advanced_search",
    "hybrid_search",
    "text_sentiment",
    // FTS5 Tools (5 Native-only)
    "fts_create",
    "fts_search",
    "fts_rebuild",
    "fts_match_info",
    "fts_headline",
  ],
  stats: [
    // Stats Tools (13 WASM)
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
    // Window Tools (6 Native window_*; 6 WASM stats_window* in WASM_WINDOW_TOOLS)
    "window_row_number",
    "window_rank",
    "window_lag_lead",
    "window_running_total",
    "window_moving_avg",
    "window_ntile",
    // Sampling (1 WASM)
    "stats_sample",
  ],
  vector: [
    "vector_create_table",
    "vector_store",
    "vector_batch_store",
    "vector_search",
    "vector_get",
    "vector_delete",
    "vector_count",
    "vector_stats",
    "vector_dimensions",
    "vector_normalize",
    "vector_distance",
  ],
  admin: [
    // Admin Tools (11: backup.ts, verify.ts, pragma.ts)
    "backup",
    "analyze",
    "integrity_check",
    "optimize",
    "restore",
    "verify_backup",
    "index_stats",
    "pragma_database_list",
    "pragma_optimize",
    "pragma_settings",
    "pragma_table_info",
    // Virtual Table & Extension Tools (9: vtable.ts, extensions.ts, analysis.ts)
    "dbstat",
    "vacuum",
    "list_virtual_tables",
    "virtual_table_info",
    "drop_virtual_table",
    "create_csv_table",
    "analyze_csv_schema",
    "create_rtree_table",
    "create_series_table",
    // Database management (6: pragma.ts, backup/create.ts, dump.ts, reindex.ts, wal.ts)
    "attach_database",
    "detach_database",
    "vacuum_into",
    "dump",
    "reindex",
    "wal",
  ],
  transactions: [
    // Transaction Tools (8 Native-only)
    "transaction_begin",
    "transaction_status",
    "transaction_commit",
    "transaction_rollback",
    "transaction_savepoint",
    "transaction_release",
    "transaction_rollback_to",
    "transaction_execute",
  ],
  geo: [
    "geo_distance",
    "geo_nearby",
    "geo_bounding_box",
    "geo_cluster",
    "spatialite_load",
    "spatialite_create_table",
    "spatialite_query",
    "spatialite_analyze",
    "spatialite_index",
    "spatialite_transform",
    "spatialite_import",
  ],
  introspection: [
    // Graph Analysis (3 from introspection/graph.ts)
    "dependency_graph",
    "topological_sort",
    "cascade_simulator",
    // Schema Analysis (4 from introspection/analysis.ts)
    "schema_snapshot",
    "schema_diff",
    "constraint_analysis",
    "migration_risks",
    // Diagnostics (3 from introspection/diagnostics.ts)
    "storage_analysis",
    "index_audit",
    "query_plan",
  ],
  migration: [
    // Migration Tracking (6 from migration/tracking.ts) — opt-in
    "migration_init",
    "migration_record",
    "migration_apply",
    "migration_rollback",
    "migration_history",
    "migration_status",
  ],
  codemode: ["execute_code"],
  performance: [
    "explain_query",
    "query_cost",
    "index_hit_rate",
    "detect_query_anomalies",
    "detect_bloat_risk",
    "detect_schema_risks",
  ],
  schema: [
    "create_table",
    "list_tables",
    "describe_table",
    "drop_table",
    "get_indexes",
    "create_index",
    "drop_index",
    "list_triggers",
    "create_trigger",
    "drop_trigger",
    "list_constraints",
    "alter_table",
    "generate_series",
    "create_view",
    "list_views",
    "drop_view",
  ],
  monitoring: [
    "active_locks",
    "wal_size",
    "memory_usage",
    "database_stats",
    "pragma_compile_options",
  ],
};

/**
 * WASM SQLite `OVER (...)` window tools exposed on WASM (`SqliteAdapter`) under the `stats` group.
 * Kept separate from `TOOL_GROUPS.stats` so `TOOL_GROUPS` remains the 178-tool Native superset.
 */
export const WASM_WINDOW_TOOLS = [
  "stats_windowRowNumber",
  "stats_windowRank",
  "stats_windowLagLead",
  "stats_windowRunningTotal",
  "stats_windowMovingAvg",
  "stats_windowNtile",
] as const;

/**
 * Meta-groups that expand to multiple tool groups.
 * These provide shortcuts for common use cases.
 */
export const META_GROUPS: Record<MetaGroup, ToolGroup[]> = {
  // General development - Core + Schema + JSON (+ Code Mode = 55)
  starter: ["core", "schema", "json", "codemode"],

  // Data analysis - Core + Stats (+ Code Mode = 34)
  analytics: ["core", "stats", "codemode"],

  // Search workloads - Core + Text + Vector (+ Code Mode = 40 WASM / 45 Native)
  search: ["core", "text", "vector", "codemode"],

  // Geospatial workloads - Core + Geo + Vector (+ Code Mode = 29 WASM / 36 Native)
  spatial: ["core", "geo", "vector", "codemode"],

  // Schema development - Core + Schema + Introspection + Migration (+ Code Mode = 46)
  "dev-schema": ["core", "schema", "introspection", "migration", "codemode"],

  // Bare minimum - Core (+ Code Mode = 14)
  minimal: ["core", "codemode"],

  // All group tools enabled (178 Native / 158 WASM — see TOOL COUNT TAXONOMY above)
  full: [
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
    "codemode",
    "performance",
    "schema",
    "monitoring",
  ],
};
