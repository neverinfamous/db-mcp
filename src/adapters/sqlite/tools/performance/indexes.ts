import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import {
  PerformanceIndexHitRateOutputSchema,
  IndexHitRateSchema,
} from "../../schemas/performance.js";

export function createIndexHitRateTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_index_hit_rate",
    description: "Retrieves index usage statistics (hit rates). Note: Requires SQLITE_ENABLE_STMT_SCANSTATUS or sqlite_stat1 table. If unsupported, returns a message.",
    group: "performance",
    inputSchema: IndexHitRateSchema,
    outputSchema: PerformanceIndexHitRateOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Index Hit Rate"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = IndexHitRateSchema.parse(params);
        
        let extraWhere = "";
        const queryParams: unknown[] = [];
        if (input.table !== undefined) {
          extraWhere = ` WHERE tbl = ?`;
          queryParams.push(input.table);
        }
        
        let hitRates: Record<string, unknown>[] = [];
        let message = "";
        
        try {
          // Attempt to read from sqlite_stat1 if ANALYZE has been run
          const result = await adapter.executeReadQuery(`SELECT tbl as table_name, idx as index_name, stat FROM sqlite_stat1${extraWhere}`, queryParams);
          if (result.rows && result.rows.length > 0) {
            hitRates = result.rows.map((r: Record<string, unknown>) => ({
              table: r["table_name"],
              index: r["index_name"],
              stat: r["stat"],
            }));
            message = "Index statistics retrieved from sqlite_stat1.";
          } else {
            if (input.table !== undefined) {
              message = `No statistics found for table '${input.table}'. Try running ANALYZE.`;
            } else {
              message = "No data in sqlite_stat1. Try running ANALYZE.";
            }
          }
        } catch (err: unknown) {
          if (err instanceof Error && !err.message.includes("no such table")) {
            throw err;
          }
          // If sqlite_stat1 doesn't exist
          message = "sqlite_stat1 table not found. Analytics not available.";
        }
        
        return {
          success: true,
          hitRates,
          message,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
