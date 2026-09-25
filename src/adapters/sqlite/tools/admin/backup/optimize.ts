import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { admin } from "../../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../../utils/index.js";
import {
  buildProgressContext,
  sendProgress,
} from "../../../../../utils/progress-utils.js";
import { formatHandlerError } from "../../../../../utils/errors/index.js";
import { OptimizeOutputSchema } from "../../../schemas/admin.js";
import { OptimizeSchema } from "../../../schemas/admin.js";
import { parseTableReference } from "../../../../../utils/identifiers.js";


/**
 * Optimize database
 */
export function createOptimizeTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_optimize",
    description: "Optimize database by reindexing and/or analyzing.",
    group: "admin",
    inputSchema: OptimizeSchema,
    outputSchema: OptimizeOutputSchema,
    requiredScopes: ["admin"],
    annotations: admin("Optimize Database"),
    handler: async (params: unknown, context: RequestContext) => {
      const operations: string[] = [];
      const start = Date.now();
      
      try {
        const input = OptimizeSchema.parse(params);
        const progress = buildProgressContext(context);

        const totalSteps =
          1 + (input.reindex ? 1 : 0) + (input.analyze ? 1 : 0) + 1;
        let step = 0;

        await sendProgress(
          progress,
          ++step,
          totalSteps,
          "Starting optimization...",
        );

        let targetSql = "";
        if (input.table) {
          const { schema, table } = parseTableReference(input.table);
          if (schema) {
            targetSql = ` ${quoteSingleIdentifier(schema)}.${quoteSingleIdentifier(table)}`;
          } else {
            targetSql = ` ${quoteSingleIdentifier(table)}`;
          }
        }

        if (input.reindex) {
          await sendProgress(progress, ++step, totalSteps, "Reindexing...");
          if (input.table) {
            await adapter.executeQuery(`REINDEX${targetSql}`);
            operations.push(`reindexed ${input.table}`);
          } else {
            await adapter.executeQuery("REINDEX");
            operations.push("reindexed all");
          }
        }

        if (input.analyze) {
          await sendProgress(progress, ++step, totalSteps, "Analyzing...");
          if (input.table) {
            await adapter.executeQuery(`ANALYZE${targetSql}`);
            operations.push(`analyzed ${input.table}`);
          } else {
            await adapter.executeQuery("ANALYZE");
            operations.push("analyzed all");
          }
        }

        const duration = Date.now() - start;

        await sendProgress(
          progress,
          totalSteps,
          totalSteps,
          "Optimization complete",
        );

        return {
          success: true,
          message: `Optimization complete: ${operations.length > 0 ? operations.join(", ") : "no operations performed"}`,
          operations,
          durationMs: duration,
        };
      } catch (error: unknown) {
        const response = formatHandlerError(error);
        
        const target = typeof params === 'object' && params !== null && 'table' in params && typeof (params as Record<string, unknown>)["table"] === 'string' 
          ? (params as Record<string, unknown>)["table"] 
          : undefined;
          
        if (response.code === "OBJECT_NOT_FOUND" && target !== undefined) {
          response.details = {
            ...response.details,
            resourceName: target
          };
        }

        return {
          ...response,
          operations,
          durationMs: Date.now() - start,
        };
      }
    },
  };
}
