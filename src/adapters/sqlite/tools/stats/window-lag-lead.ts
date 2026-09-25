import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteIdentifier } from "../../../../utils/index.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import { WindowLagLeadSchema, StatsWindowLagLeadOutputSchema } from "../../schemas/stats.js";
import { formatCellValue } from "./helpers.js";
import { validateTableExists, validateColumnExists } from "../column-validation.js";

export function createWindowLagLeadTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite.stats.windowLagLead",
    description: "Calculate LAG or LEAD over a window partition.",
    group: "stats",
    inputSchema: WindowLagLeadSchema,
    outputSchema: StatsWindowLagLeadOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Window Lag/Lead"),
    handler: async (args: unknown, _context?: RequestContext) => {
      try {
        const input = WindowLagLeadSchema.parse(args);
        
        await validateTableExists(adapter, input.table);
        await validateColumnExists(adapter, input.table, input.column);

        const quotedTable = quoteIdentifier(input.table);
        const quotedColumn = quoteIdentifier(input.column);
        const fn = input.direction?.toUpperCase() || "LAG";
        const offset = input.offset || 1;
        
        let partitionClause = "";
        if (input.partitionBy) {
          partitionClause = `PARTITION BY ${input.partitionBy}`;
        }
        
        const overClause = `${partitionClause} ORDER BY ${input.orderBy}`.trim();
        
        const queryArgs: unknown[] = [];
        let fnArgs = `${quotedColumn}, ${offset}`;
        if (input.defaultValue !== undefined) {
          fnArgs += `, ?`;
          queryArgs.push(input.defaultValue);
        }
        
        const query = `
          SELECT *, ${fn}(${fnArgs}) OVER (${overClause}) as _${input.direction}
          FROM ${quotedTable}
        `;

        const result = await adapter.executeReadQuery(query, queryArgs);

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
