import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import { formatHandlerError } from "../../../../../utils/errors/index.js";
import { ListVirtualTablesSchema } from "../../../schemas/virtual.js";
import { ListVirtualTablesOutputSchema } from "../../../schemas/virtual.js";

export function createListVirtualTablesTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_list_virtual_tables",
    description: "List all virtual tables in the database.",
    group: "admin",
    inputSchema: ListVirtualTablesSchema,
    outputSchema: ListVirtualTablesOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("List Virtual Tables"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const queryParams: unknown[] = [];
        const input = ListVirtualTablesSchema.parse(params);

        let sql = `SELECT name, sql FROM sqlite_master WHERE type = 'table' AND sql LIKE '%VIRTUAL%'`;

        if (input.pattern !== undefined) {
          sql += ` AND name LIKE ?`;
          queryParams.push(input.pattern);
        }

        const result = await adapter.executeReadQuery(sql, queryParams);

        const rows = result.rows ?? [];
        const n = rows.length;
        const virtualTables: { name: string; module: string; sql: string }[] = [];
        for (let i = 0; i < n; i++) {
          const row = rows[i];
          if (row) {
            const sqlStr = typeof row["sql"] === "string" ? row["sql"] : "";
            // Remove C-style and SQL-style comments from the beginning
            const cleanedSql = sqlStr.replace(/^(?:\s+|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*/, "");
            if (!/^CREATE\s+VIRTUAL\s+TABLE/i.test(cleanedSql)) {
              continue;
            }
            const match = /USING\s+(?:["'`[])?([^"'`\]\s(]+)/i.exec(cleanedSql);
            virtualTables.push({
              name: typeof row["name"] === "string" ? row["name"] : "",
              module: match?.[1] ?? "unknown",
              sql: sqlStr,
            });
          }
        }

        return {
          success: true,
          count: virtualTables.length,
          virtualTables,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
