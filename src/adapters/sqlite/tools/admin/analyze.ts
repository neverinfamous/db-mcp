import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { admin } from "../../../../utils/annotations.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import { AnalyzeOutputSchema } from "../../schemas/admin.js";
import { AnalyzeSchema } from "../../schemas/admin.js";
import {
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";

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
          let parsed = parseTableReference(input.table);
          if (
            parsed.schema &&
            parsed.schema.toLowerCase() !== "main" &&
            parsed.schema.toLowerCase() !== "temp"
          ) {
            try {
              const unquoted = unquoteIdentifier(input.table);
              const mainCheck = await adapter.executeReadQuery(
                "SELECT 1 FROM sqlite_master WHERE type IN ('table', 'index') AND name = ? COLLATE NOCASE",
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
        const response = formatHandlerError(error);

        const target =
          typeof params === "object" &&
          params !== null &&
          "table" in params &&
          typeof params.table === "string"
            ? params.table
            : undefined;

        if (response.category === "resource" && target !== undefined) {
          response.details = {
            ...response.details,
            resourceName: target,
          };
        }

        return response;
      }
    },
  };
}
