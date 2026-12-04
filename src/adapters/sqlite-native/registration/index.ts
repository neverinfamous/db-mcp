/**
 * Tool Registration for Native SQLite Adapter
 *
 * Extracts the lengthy tool registration array from the main adapter class.
 */

import type { ToolDefinition } from "../../../types/index.js";
import type { NativeSqliteAdapter } from "../native-sqlite-adapter.js";
import type { SqliteAdapter } from "../../sqlite/sqlite-adapter.js";
import { getToolGroupIcon } from "../../../utils/icons.js";

// Import shared tools from sql.js adapter
import { getCoreTools } from "../../sqlite/tools/core/index.js";
import { getJsonOperationTools } from "../../sqlite/tools/json-operations/index.js";
import { getJsonHelperTools } from "../../sqlite/tools/json-helpers/index.js";
import { getTextTools } from "../../sqlite/tools/text/index.js";
import { getFtsTools } from "../../sqlite/tools/fts.js";
import { getStatsTools } from "../../sqlite/tools/stats/index.js";
import { getPerformanceTools } from "../../sqlite/tools/performance/index.js";
import { getVirtualTools } from "../../sqlite/tools/virtual/index.js";
import { getSchemaTools } from "../../sqlite/tools/schema/index.js";
import { getVectorTools } from "../../sqlite/tools/vector/index.js";
import { getGeoTools } from "../../sqlite/tools/geo.js";
import { getAdminTools } from "../../sqlite/tools/admin/index.js";
import { getIntrospectionTools } from "../../sqlite/tools/introspection/index.js";
import { getMigrationTools } from "../../sqlite/tools/migration/index.js";
import { getCodeModeTools } from "../../sqlite/tools/codemode.js";
import { getMonitoringTools } from "../../sqlite/tools/monitoring/index.js";

// Import native-specific tools
import { getTransactionTools } from "../tools/transactions.js";
import { getWindowTools } from "../tools/window/index.js";
import { getSpatialiteTools } from "../tools/spatialite/index.js";

/**
 * Runtime typeguard to ensure structural compatibility with SqliteAdapter
 * without using structural 'as unknown as' assertions.
 */
function isSqliteAdapter(
  obj: unknown,
): obj is SqliteAdapter {
  return (
    typeof obj === "object" &&
    obj !== null &&
    "rawQuery" in obj &&
    "isNativeBackend" in obj
  );
}

/**
 * Build the full list of tool definitions for the native adapter.
 */
export function getNativeToolDefinitions(
  adapter: NativeSqliteAdapter,
): ToolDefinition[] {
  if (!isSqliteAdapter(adapter)) {
    throw new Error("Native adapter is not structurally compatible with SqliteAdapter");
  }
  const sharedAdapter = adapter;

  const tools = [
    ...getCoreTools(sharedAdapter),
    ...getJsonOperationTools(sharedAdapter),
    ...getJsonHelperTools(sharedAdapter),
    ...getTextTools(sharedAdapter),
    ...getFtsTools(sharedAdapter),
    ...getStatsTools(sharedAdapter, { includeWindowTools: false }),
    ...getPerformanceTools(sharedAdapter),
    ...getVirtualTools(sharedAdapter),
    ...getSchemaTools(sharedAdapter),
    ...getVectorTools(sharedAdapter),
    ...getGeoTools(sharedAdapter),
    ...getAdminTools(sharedAdapter),
    ...getIntrospectionTools(sharedAdapter),
    ...getMigrationTools(sharedAdapter),
    ...getCodeModeTools(sharedAdapter),
    ...getMonitoringTools(sharedAdapter),

    // Native-only tools
    ...getTransactionTools(adapter),
    ...getWindowTools(adapter),
    ...getSpatialiteTools(adapter),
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
