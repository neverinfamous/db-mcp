/**
 * SpatiaLite Geospatial Tools — Public Exports
 *
 * Provides true GIS capabilities via SpatiaLite extension.
 * These tools gracefully fail if SpatiaLite is not installed.
 * 7 tools total (Native-only).
 */

import type { ToolDefinition } from "../../../../types/index.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import {
  createLoadSpatialiteTool,
  createSpatialTableTool,
  createSpatialQueryTool,
  createSpatialIndexTool,
} from "./tools.js";
import { createSpatialAnalysisTool } from "./analysis.js";
import { createGeometryTransformTool } from "./transform.js";
import { createSpatialImportTool } from "./import.js";

export { isSpatialiteLoaded } from "./loader.js";

/**
 * Get all SpatiaLite tools
 */
export function getSpatialiteTools(
  adapter: NativeSqliteAdapter,
): ToolDefinition[] {
  return [
    createLoadSpatialiteTool(adapter),
    createSpatialTableTool(adapter),
    createSpatialQueryTool(adapter),
    createSpatialAnalysisTool(adapter),
    createSpatialIndexTool(adapter),
    createGeometryTransformTool(adapter),
    createSpatialImportTool(adapter),
  ];
}
