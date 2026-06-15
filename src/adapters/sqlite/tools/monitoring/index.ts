import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition } from "../../../../types/index.js";
import { createActiveLocksTool } from "./locks.js";
import {
  createWalSizeTool,
  createMemoryUsageTool,
  createDatabaseStatsTool,
} from "./metrics.js";
import { createPragmaCompileOptionsTool } from "./compile-options.js";

/**
 * Get all monitoring tools
 */
export function getMonitoringTools(adapter: SqliteAdapter): ToolDefinition[] {
  return [
    createActiveLocksTool(adapter),
    createWalSizeTool(adapter),
    createMemoryUsageTool(adapter),
    createDatabaseStatsTool(adapter),
    createPragmaCompileOptionsTool(adapter),
  ];
}
