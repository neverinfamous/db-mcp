import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { admin } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import {
  buildProgressContext,
  sendProgress,
} from "../../../../utils/progress-utils.js";
import {
  formatHandlerError,
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";
import { OptimizeOutputSchema } from "../../schemas/admin.js";
import { OptimizeSchema } from "../../schemas/admin.js";
import {
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";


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
        const targetTable = input.table ?? input.tableName;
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
        if (targetTable) {
          let parsed = parseTableReference(targetTable);
          if (
            parsed.schema &&
            parsed.schema.toLowerCase() !== "main" &&
            parsed.schema.toLowerCase() !== "temp"
          ) {
            try {
              const unquoted = unquoteIdentifier(targetTable);
              const mainCheck = await adapter.executeReadQuery(
                "SELECT 1 FROM sqlite_master WHERE type IN ('table', 'index', 'view') AND name = ? COLLATE NOCASE",
                [unquoted],
              );
              if ((mainCheck.rows?.length ?? 0) > 0) {
                parsed = { table: unquoted };
              }
            } catch {
              // ignore
            }
          }
          const { schema, table } = parsed;
          if (schema) {
            targetSql = ` ${quoteSingleIdentifier(schema)}.${quoteSingleIdentifier(table)}`;
          } else {
            targetSql = ` ${quoteSingleIdentifier(table)}`;
          }

          if (!input.reindex && !input.analyze) {
            const masterTable =
              schema?.toLowerCase() === "temp"
                ? "sqlite_temp_master"
                : schema
                  ? `${quoteSingleIdentifier(schema)}.sqlite_master`
                  : "sqlite_master";
            const checkRes = await adapter.executeReadQuery(
              `SELECT 1 FROM ${masterTable} WHERE type IN ('table', 'index', 'view') AND name = ? COLLATE NOCASE`,
              [table],
            );
            if ((checkRes.rows?.length ?? 0) === 0) {
              throw new ResourceNotFoundError(
                `Table '${targetTable}' not found`,
                "TABLE_NOT_FOUND",
                {
                  resourceType: "table",
                  resourceName: targetTable,
                  suggestion:
                    "Table not found. Run sqlite_list_tables to see available tables.",
                },
              );
            }
          }
        }

        if (input.reindex) {
          await sendProgress(progress, ++step, totalSteps, "Reindexing...");
          if (targetTable) {
            await adapter.executeQuery(`REINDEX${targetSql}`);
            operations.push(`reindexed ${targetTable}`);
          } else {
            await adapter.executeQuery("REINDEX");
            operations.push("reindexed all");
          }
        }

        if (input.analyze) {
          await sendProgress(progress, ++step, totalSteps, "Analyzing...");
          if (targetTable) {
            await adapter.executeQuery(`ANALYZE${targetSql}`);
            operations.push(`analyzed ${targetTable}`);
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
        
        const target =
          typeof params === "object" && params !== null
            ? "table" in params && typeof params.table === "string"
              ? params.table
              : "tableName" in params && typeof params.tableName === "string"
                ? params.tableName
                : undefined
            : undefined;
          
        if (response.category === "resource" && target !== undefined) {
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
