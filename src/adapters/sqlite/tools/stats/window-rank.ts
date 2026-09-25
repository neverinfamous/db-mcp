import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteIdentifier } from "../../../../utils/index.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import { WindowRankSchema, StatsWindowRankOutputSchema } from "../../schemas/stats.js";
import { formatCellValue } from "./helpers.js";
import { validateTableExists } from "../column-validation.js";

export function createWindowRankTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite.stats.windowRank",
    description: "Calculate rank over a window partition using rank, dense_rank, row_number, or percent_rank.",
    group: "stats",
    inputSchema: WindowRankSchema,
    outputSchema: StatsWindowRankOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Window Rank"),
    handler: async (args: unknown, _context?: RequestContext) => {
      try {
        const input = WindowRankSchema.parse(args);
        
        await validateTableExists(adapter, input.table);

        const quotedTable = quoteIdentifier(input.table);
        const rankFn = input.rankType?.toUpperCase() || "RANK";
        
        let partitionClause = "";
        if (input.partitionBy) {
          partitionClause = `PARTITION BY ${input.partitionBy}`;
        }
        
        const overClause = `${partitionClause} ORDER BY ${input.orderBy}`.trim();
        
        const query = `
          SELECT *, ${rankFn}() OVER (${overClause}) as _rank
          FROM ${quotedTable}
        `;

        const result = await adapter.executeReadQuery(query, []);

        const rows = result.rows ?? [];
        const formattedRows = rows.map((row: Record<string, unknown>) => {
          const formatted: Record<string, unknown> = {};
          for (const [key, val] of Object.entries(row)) {
            formatted[key] = formatCellValue(val);
          }
          return formatted;
        });

        return {
          success: true,
          rows: formattedRows,
          totalRows: formattedRows.length,
        };
      } catch (error) {
        return formatHandlerError(error);
      }
    },
  };
}
