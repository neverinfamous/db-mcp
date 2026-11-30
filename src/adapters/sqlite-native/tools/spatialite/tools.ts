/**
 * SpatiaLite Core Tool Implementations
 *
 * Core SpatiaLite tool creator functions:
 * - sqlite_spatialite_load
 * - sqlite_spatialite_create_table
 * - sqlite_spatialite_query
 * - sqlite_spatialite_index
 *
 * Analysis, transform, and import tools are in analysis.ts.
 */

import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import { admin } from "../../../../utils/annotations.js";
import {
  LoadSpatialiteCodeModeValidationSchema,
  LoadSpatialiteSchema,
  LoadSpatialiteValidationSchema,
} from "./schemas.js";
import {
  tryLoadSpatialite,
  isSpatialiteLoaded,
  hasSpatialiteMetadata,
  getSpatialitePaths,
} from "./loader.js";
import { rowStringOrNull } from "../../../../utils/row-accessors.js";
import { SpatialiteLoadOutputSchema } from "../../../sqlite/schemas/index.js";

/**
 * Load SpatiaLite extension
 */
export function createLoadSpatialiteTool(
  adapter: NativeSqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_spatialite_load",
    description:
      "Load SpatiaLite extension for geospatial capabilities. Required before using other spatial tools.",
    group: "geo",
    inputSchema: LoadSpatialiteSchema,
    outputSchema: SpatialiteLoadOutputSchema,
    requiredScopes: ["admin"],
    annotations: admin("SpatiaLite Load"),
    handler: async (_params: unknown, _context: RequestContext) => {
      try {
        const isCodeMode = _context.isCodeMode === true;
        const input = isCodeMode
          ? LoadSpatialiteCodeModeValidationSchema.parse(_params)
          : LoadSpatialiteValidationSchema.parse(_params);

        if (
          !input.forceReload &&
          isSpatialiteLoaded(adapter) &&
          hasSpatialiteMetadata(adapter)
        ) {
          const versionResult = await adapter.executeReadQuery(
            "SELECT spatialite_version() as v",
          );
          const version = rowStringOrNull(versionResult.rows?.[0], "v");
          return {
            success: true,
            message: "SpatiaLite already loaded",
            alreadyLoaded: true,
            ...(version !== null ? { version } : {}),
          };
        }

        const result = tryLoadSpatialite(adapter);

        if (result.success) {
          const versionResult = await adapter.executeReadQuery(
            "SELECT spatialite_version() as v",
          );
          const version = rowStringOrNull(versionResult.rows?.[0], "v");
          return {
            success: true,
            message: "SpatiaLite loaded successfully",
            extensionPath: result.path,
            ...(version !== null ? { version } : {}),
          };
        }

        return {
          success: false,
          error: result.error,
          code: "SPATIALITE_LOAD_FAILED",
          category: "internal" as const,
          recoverable: false,
          searchedPaths: getSpatialitePaths(),
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

export { createSpatialTableTool } from "./table.js";
export { createSpatialQueryTool } from "./query.js";
export { createSpatialIndexTool } from "./index-tool.js";
