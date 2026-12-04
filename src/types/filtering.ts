/**
 * db-mcp — Tool Filtering Types
 *
 * Tool groups, meta-groups, and filter configuration types.
 */

// =============================================================================
// Tool Filtering Types
// =============================================================================

/**
 * Tool group identifiers
 */
export type ToolGroup =
  | "core" // Basic CRUD, table utilities, versioning (13 tools)
  | "json" // JSON/JSONB operations (25 tools)
  | "text" // Text processing + FTS5 (15 WASM / 20 Native)
  | "stats" // Statistical analysis & window functions (20 WASM / 20 Native)
  | "vector" // Vector/semantic search (11 tools)
  | "admin" // Administration & virtual tables (26 WASM / 26 Native)
  | "transactions" // Transaction control (8 tools, Native only)
  | "geo" // Geospatial + SpatiaLite (4 WASM / 11 Native)
  | "introspection" // Schema analysis, dependency graphs (10 tools)
  | "migration" // Migration tracking (6 tools)
  | "codemode" // Sandboxed code execution (1 tool)
  | "performance" // Performance profiling and optimization tools (6 tools)
  | "schema" // Schema definition and DDL operations (16 tools)
  | "monitoring"; // Monitoring operations (5 tools)

/**
 * Meta-group identifiers for common multi-group selections.
 * These are shortcuts that expand to multiple ToolGroups.
 */
export type MetaGroup =
  | "starter" // Core + Schema + JSON + Code Mode (55 tools)
  | "analytics" // Core + Stats + Code Mode (34 tools)
  | "search" // Core + Text + Vector + Code Mode (40 WASM / 45 Native)
  | "spatial" // Core + Geo + Vector + Code Mode (29 WASM / 36 Native)
  | "dev-schema" // Core + Schema + Introspection + Migration + Code Mode (46 tools)
  | "minimal" // Core + Code Mode (14 tools)
  | "full"; // All group tools (158 WASM / 178 Native)

/**
 * Tool filter rule
 */
export interface ToolFilterRule {
  /** Rule type: include or exclude */
  type: "include" | "exclude";

  /** Target: group name or tool name */
  target: string;

  /** Whether target is a group (true) or individual tool (false) */
  isGroup: boolean;
}

/**
 * Parsed tool filter configuration
 */
export interface ToolFilterConfig {
  /** Original filter string */
  raw: string;

  /** Parsed rules in order */
  rules: ToolFilterRule[];

  /** Set of enabled tool groups after applying rules */
  enabledGroups: Set<ToolGroup>;

  /** Set of explicitly excluded tool names (base names without prefix) */
  excludedTools: Set<string>;

  /** Set of explicitly included tool names (base names without prefix) */
  includedTools: Set<string>;
}
