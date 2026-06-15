/**
 * SQLite Core Database Tools — Public Exports
 *
 * Fundamental database operations: read, write, table management, indexes,
 * triggers, and schema alteration.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition } from "../../../../types/index.js";
import { createReadQueryTool, createWriteQueryTool } from "./queries.js";
import {
  createUpsertTool,
  createBatchInsertTool,
  createCountTool,
  createExistsTool,
  createTruncateTool,
} from "./convenience.js";
import { createDateAddTool, createDateDiffTool } from "./datetime.js";
import {
  createEnableVersioningTool,
  createDisableVersioningTool,
  createCheckVersionTool,
  createConditionalUpdateTool,
} from "./versioning.js";

// Re-export SpatiaLite system filters for external use
export {
  isSpatialiteSystemTable,
  isSpatialiteSystemIndex,
  isSpatialiteSystemView,
} from "../schema/tables.js";

/**
 * Get all core database tools
 */
export function getCoreTools(adapter: SqliteAdapter): ToolDefinition[] {
  return [
    createReadQueryTool(adapter),
    createWriteQueryTool(adapter),
    createUpsertTool(adapter),
    createBatchInsertTool(adapter),
    createCountTool(adapter),
    createExistsTool(adapter),
    createTruncateTool(adapter),
    createDateAddTool(adapter),
    createDateDiffTool(adapter),
    createEnableVersioningTool(adapter),
    createDisableVersioningTool(adapter),
    createCheckVersionTool(adapter),
    createConditionalUpdateTool(adapter),
  ];
}
