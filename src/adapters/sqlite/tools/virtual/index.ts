/**
 * SQLite Virtual Table Tools â€” Barrel Index
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition } from "../../../../types/index.js";
import { createDbStatTool, createVacuumTool } from "./analysis.js";
import {
  createListVirtualTablesTool,
  createVirtualTableInfoTool,
  createDropVirtualTableTool,
  createCsvTableTool,
  createAnalyzeCsvSchemaTool,
} from "./vtable/index.js";
import { createRtreeTableTool, createSeriesTableTool } from "./extensions.js";

/**
 * Get all virtual table tools
 */
export function getVirtualTools(adapter: SqliteAdapter): ToolDefinition[] {
  return [
    createDbStatTool(adapter),
    createVacuumTool(adapter),
    createListVirtualTablesTool(adapter),
    createVirtualTableInfoTool(adapter),
    createDropVirtualTableTool(adapter),
    createCsvTableTool(adapter),
    createAnalyzeCsvSchemaTool(adapter),
    createRtreeTableTool(adapter),
    createSeriesTableTool(adapter),
  ];
}
