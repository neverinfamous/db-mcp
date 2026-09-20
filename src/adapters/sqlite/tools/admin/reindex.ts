/**
 * REINDEX Tool
 *
 * Rebuild indexes to fix corruption or update after collation changes.
 * Supports targeting specific indexes, tables, or the entire database.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { admin } from "../../../../utils/annotations.js";
import { formatHandlerError, ValidationError } from "../../../../utils/errors/index.js";
import { quoteIdentifier } from "../../../../utils/index.js";
import { ReindexSchema, ReindexOutputSchema } from "../../schemas/admin.js";

export function createReindexTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_reindex",
    description:
      "Rebuild indexes to fix corruption or update after collation changes. Targets a specific index, all indexes on a table, or all indexes in the database. Use after sqlite_integrity_check reports index issues.",
    group: "admin",
    inputSchema: ReindexSchema,
    outputSchema: ReindexOutputSchema,
    requiredScopes: ["admin"],
    annotations: admin("Reindex"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = ReindexSchema.parse(params);
        const start = Date.now();

        let sql: string;
        if (input.target) {
          try {
            let quotedTarget: string;
            const parts = input.target.split(".");
            if (parts.length > 2) {
              throw new ValidationError(
                `Invalid target '${input.target}': too many parts`,
                "VALIDATION_ERROR",
                { suggestion: "Specify a table or index name, optionally prefixed with a schema name (e.g. 'main.my_table')" }
              );
            } else if (parts.length === 2 && parts[0] && parts[1]) {
              quotedTarget = `${quoteIdentifier(parts[0])}.${quoteIdentifier(parts[1])}`;
            } else {
              quotedTarget = quoteIdentifier(input.target);
            }
            sql = `REINDEX ${quotedTarget}`;
          } catch (e: unknown) {
            if (e instanceof ValidationError) throw e;
            throw new ValidationError(
              e instanceof Error ? e.message : String(e),
              "VALIDATION_ERROR",
              { suggestion: "Specify a valid table or index name" }
            );
          }
        } else {
          sql = "REINDEX";
        }

        await adapter.executeQuery(sql);
        const durationMs = Date.now() - start;

        return {
          success: true,
          message: input.target
            ? `Reindexed '${input.target}' successfully`
            : "Reindexed entire database successfully",
          sql,
          durationMs,
        };
      } catch (error: unknown) {
        const response = formatHandlerError(error);
        
        // Extract target from params if available for better error reporting
        const target = typeof params === 'object' && params !== null && 'target' in params && typeof (params as Record<string, unknown>)["target"] === 'string' 
          ? (params as Record<string, unknown>)["target"] 
          : undefined;
          
        if (response.code === "OBJECT_NOT_FOUND" && target !== undefined) {
          response.details = {
            ...response.details,
            resourceName: target
          };
        }
        return { ...response, sql: "" };
      }
    },
  };
}
