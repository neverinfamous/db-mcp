import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { admin } from "../../../../../utils/annotations.js";
import { formatHandlerError } from "../../../../../utils/errors/index.js";
import { quoteSingleIdentifier } from "../../../../../utils/index.js";
import { AnalyzeOutputSchema } from "../../../schemas/admin.js";
import { AnalyzeSchema } from "../../../schemas/admin.js";
import { parseTableReference } from "../../../../../utils/identifiers.js";

/**
 * Analyze tables for query optimization
 */
export function createAnalyzeTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_analyze",
    description: "Analyze table statistics to improve query performance.",
    group: "admin",
    inputSchema: AnalyzeSchema,
    outputSchema: AnalyzeOutputSchema,
    requiredScopes: ["admin"],
    annotations: admin("Analyze Tables"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = AnalyzeSchema.parse(params);

        let sql: string;
        if (input.table) {
          const { schema, table } = parseTableReference(input.table);
          const sanitized = schema
            ? `${quoteSingleIdentifier(schema)}.${quoteSingleIdentifier(table)}`
            : quoteSingleIdentifier(table);
          sql = `ANALYZE ${sanitized}`;
        } else {
          sql = "ANALYZE";
        }

        const start = Date.now();
        await adapter.executeQuery(sql);
        const duration = Date.now() - start;

        return {
          success: true,
          message: input.table
            ? `Table '${input.table}' analyzed`
            : "All tables analyzed",
          durationMs: duration,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
