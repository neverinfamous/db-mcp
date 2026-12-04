import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition } from "../../../../types/index.js";
import { createExplainQueryTool, createQueryCostTool } from "./explain.js";
import { createIndexHitRateTool } from "./indexes.js";
import {
  createDetectQueryAnomaliesTool,
  createDetectBloatRiskTool,
} from "./anomaly-detection.js";
import { createDetectSchemaRisksTool } from "./schema-risks.js";

/**
 * Get all performance tools
 */
export function getPerformanceTools(adapter: SqliteAdapter): ToolDefinition[] {
  return [
    createExplainQueryTool(adapter),
    createQueryCostTool(adapter),
    createIndexHitRateTool(adapter),
    createDetectQueryAnomaliesTool(adapter),
    createDetectBloatRiskTool(adapter),
    createDetectSchemaRisksTool(adapter),
  ];
}
