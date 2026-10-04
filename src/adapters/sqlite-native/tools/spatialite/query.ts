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
import { readOnly } from "../../../../utils/annotations.js";
import {
  SpatialQuerySchema,
} from "./schemas.js";
import {
  ensureSpatialite,
} from "./loader.js";
import {
  SpatialiteQueryOutputSchema,
} from "../../../sqlite/schemas/index.js";
import { stripSqlComments } from "../../../sqlite-helpers.js";

/**
 * Execute spatial query
 */
export function createSpatialQueryTool(
  adapter: NativeSqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_spatialite_query",
    description:
      "Execute spatial SQL queries using SpatiaLite functions (ST_Distance, ST_Within, etc.).",
    group: "geo",
    inputSchema: SpatialQuerySchema,
    outputSchema: SpatialiteQueryOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("SpatiaLite Query"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = SpatialQuerySchema.parse(params);

        ensureSpatialite(adapter);

        let finalQuery = stripSqlComments(input.query).trim();
        while (finalQuery.endsWith(";") || finalQuery.endsWith(" ") || finalQuery.endsWith("\n") || finalQuery.endsWith("\r") || finalQuery.endsWith("\t")) {
            finalQuery = finalQuery.replace(/[\s;]+$/, "");
        }

        const cleanUpper = finalQuery.toUpperCase();
          
        const isLimitable =
          cleanUpper.startsWith("SELECT") ||
          cleanUpper.startsWith("WITH") ||
          cleanUpper.startsWith("VALUES");

        if (isLimitable) {
          finalQuery = `SELECT * FROM (\n${finalQuery}\n) LIMIT ${input.limit}`;
        }

        const result = await adapter.executeReadQuery(finalQuery, input.params);

        return {
          success: true,
          rowCount: result.rows?.length ?? 0,
          rows: result.rows,
        };
      } catch (error: unknown) {
        const msg = error instanceof Error ? error.message : String(error);
        const errCode = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
        if (msg.includes("does not return data") || errCode === "DB_READ_ONLY_VIOLATION" || msg.includes("Read-only mode")) {
          return {
            success: false,
            error:
              "This tool only supports SELECT queries. Use sqlite_write_query for INSERT/UPDATE/DELETE statements.",
            code: "QUERY_NOT_SELECT",
            category: "validation" as const,
            recoverable: false,
          };
        }
        return formatHandlerError(error);
      }
    },
  };
}
