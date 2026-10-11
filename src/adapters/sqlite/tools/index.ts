/**
 * SQLite Tools Index
 *
 * Aggregates and exports all tool definitions from category modules.
 */

import type { SqliteAdapter } from "../sqlite-adapter.js";
import type { ToolDefinition, ToolGroup } from "../../../types/index.js";
import { getToolGroupIcon } from "../../../utils/icons.js";
import { getCoreTools } from "./core/index.js";
import { getJsonHelperTools } from "./json-helpers/index.js";
import { getJsonOperationTools } from "./json-operations/index.js";
import { getTextTools } from "./text/index.js";

import { getStatsTools } from "./stats/index.js";
import { getPerformanceTools } from "./performance/index.js";
import { getVirtualTools } from "./virtual/index.js";
import { getSchemaTools } from "./schema/index.js";
import { getVectorTools } from "./vector/index.js";
import { getGeoTools } from "./geo.js";
import { getAdminTools } from "./admin/index.js";
import { getIntrospectionTools } from "./introspection/index.js";
import { getMigrationTools } from "./migration/index.js";
import { getCodeModeTools } from "./codemode.js";
import { getMonitoringTools } from "./monitoring/index.js";

/**
 * Get all tool definitions for the SQLite adapter.
 * Attaches group-level icons to each tool.
 */
export function getAllToolDefinitions(
  adapter: SqliteAdapter,
): ToolDefinition[] {
  const tools = [
    ...getCoreTools(adapter),
    ...getJsonHelperTools(adapter),
    ...getJsonOperationTools(adapter),
    ...getTextTools(adapter),

    ...getStatsTools(adapter),
    ...getPerformanceTools(adapter),
    ...getVirtualTools(adapter),
    ...getSchemaTools(adapter),
    ...getVectorTools(adapter),
    ...getGeoTools(adapter),
    ...getAdminTools(adapter),
    ...getIntrospectionTools(adapter),
    ...getMigrationTools(adapter),
    ...getCodeModeTools(adapter),
    ...getMonitoringTools(adapter),
  ];

  // Attach group-level icons to each tool definition
  for (const tool of tools) {
    if (!tool.icons) {
      const icons = getToolGroupIcon(tool.group);
      if (icons) {
        tool.icons = icons;
      }
    }
  }

  return tools;
}

/**
 * Get tools filtered by group
 */
export function getToolsByGroup(
  adapter: SqliteAdapter,
  group: ToolGroup,
): ToolDefinition[] {
  return getAllToolDefinitions(adapter).filter((tool) => tool.group === group);
}

/**
 * Get tool count by group
 */
export function getToolCountByGroup(
  adapter: SqliteAdapter,
): Record<ToolGroup, number> {
  const tools = getAllToolDefinitions(adapter);
  const counts: Record<ToolGroup, number> = {
    core: 0,
    json: 0,
    text: 0,
    stats: 0,
    vector: 0,
    admin: 0,
    transactions: 0,
    geo: 0,
    introspection: 0,
    migration: 0,
    codemode: 0,
    performance: 0,
    schema: 0,
    monitoring: 0,
  };

  for (const tool of tools) {
    counts[tool.group] += 1;
  }

  return counts;
}

// Re-export individual tool modules
export { getCoreTools } from "./core/index.js";
export { getJsonHelperTools } from "./json-helpers/index.js";
export { getJsonOperationTools } from "./json-operations/index.js";
export { getTextTools } from "./text/index.js";

export { getStatsTools } from "./stats/index.js";
export { getPerformanceTools } from "./performance/index.js";
export { getVirtualTools } from "./virtual/index.js";
export { getSchemaTools } from "./schema/index.js";
export { getVectorTools } from "./vector/index.js";
export { getGeoTools } from "./geo.js";
export { getAdminTools } from "./admin/index.js";
export { getIntrospectionTools } from "./introspection/index.js";
export { getMigrationTools } from "./migration/index.js";
export { getCodeModeTools } from "./codemode.js";
export { getMonitoringTools } from "./monitoring/index.js";
