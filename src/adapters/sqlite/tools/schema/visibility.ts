import {
  isSpatialiteSystemTable,
  isSpatialiteSystemView,
} from "./system-filters.js";

/**
 * [INTENT] Single source of truth for filtering SQLite, SpatiaLite, `_mcp_*`,
 * and FTS5/virtual shadow objects across resources, prompts, and table listing.
 * [INVARIANT] Prefix checks (`sqlite_`, `_mcp_`) and shadow-table lookup are
 * case-insensitive because SQLite identifiers are case-insensitive.
 */
export function isVisibleUserObject(
  name: string,
  shadowTables: ReadonlySet<string>,
): boolean {
  const lower = name.toLowerCase();
  return (
    !lower.startsWith("sqlite_") &&
    !isSpatialiteSystemTable(name) &&
    !isSpatialiteSystemView(name) &&
    !lower.startsWith("_mcp_") &&
    !shadowTables.has(lower)
  );
}
