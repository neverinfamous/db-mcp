import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteIdentifier } from "../../../../utils/index.js";
import { formatHandlerError, ValidationError } from "../../../../utils/errors/index.js";
import { WindowLagLeadSchema, StatsWindowLagLeadOutputSchema } from "../../schemas/stats.js";
import { formatCellValue } from "./helpers.js";
import { validateTableExists, validateColumnExists, validateColumnsExist } from "../column-validation.js";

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

        if (input.selectColumns && input.selectColumns.length > 0) {
          const colsToValidate = input.selectColumns.filter(c => c !== "*");
          if (colsToValidate.length > 0) {
            await validateColumnsExist(adapter, input.table, colsToValidate);
          }
        }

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

        let columnList: string;
        let hint: string | undefined;

        if (input.selectColumns && input.selectColumns.length > 0) {
          columnList = input.selectColumns
            .map((col) => (col === "*" ? "*" : quoteIdentifier(col)))
            .join(", ");
        } else {
          const tableInfo = await adapter.describeTable(input.table);
          const TEXT_TYPES = new Set(["text", "blob", "clob", "varchar", "nvarchar", "char", "json", "jsonb"]);
          const LONG_CONTENT_PATTERNS = ["description", "body", "content", "summary", "payload"];

          const cols = tableInfo.columns ?? [];
          const included: string[] = [];
          const excluded: string[] = [];

          for (const c of cols) {
            const typeLower = (c.type ?? "").toLowerCase();
            const nameLower = c.name.toLowerCase();
            const isText = [...TEXT_TYPES].some((t) => typeLower === t || typeLower.startsWith(t));
            const isLongContent = LONG_CONTENT_PATTERNS.some((p) =>
              nameLower === p || nameLower.endsWith(`_${p}`) || nameLower.startsWith(`${p}_`)
            ) || typeLower === "blob" || typeLower === "clob";

            if (isText && isLongContent) {
              excluded.push(c.name);
            } else {
              included.push(c.name);
            }
          }

          if (included.length > 10) {
            throw new ValidationError(
              `Table '${input.table}' has too many columns (${included.length} remaining after text filtering). You must explicitly provide 'selectColumns' to prevent context window bloat.`,
              "INVALID_INPUT"
            );
          }

          if (excluded.length > 0) {
            if (included.length === 0) {
              throw new ValidationError(
                `All columns in table '${input.table}' were filtered out as long-content text/blob. You must explicitly provide 'selectColumns' to retrieve data.`,
                "INVALID_INPUT"
              );
            }
            columnList = included.map((col) => quoteIdentifier(col)).join(", ");
            hint = `Excluded ${excluded.length} long-content column(s) (${excluded.join(", ")}) to reduce payload. Use selectColumns to override.`;
          } else {
            columnList = "*";
          }
        }
        
        const query = `
          SELECT ${columnList}, ${fn}(${fnArgs}) OVER (${overClause}) as _${input.direction}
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
          ...(hint ? { truncated: true } : {})
        };
      } catch (error) {
        return formatHandlerError(error);
      }
    },
  };
}
