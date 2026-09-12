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
            // We use a robust regex to ensure it is actually a virtual table
            if (!/^CREATE\s+(?:(?:--[^\n]*\n|\/\*[\s\S]*?\*\/)\s*)*VIRTUAL\s+(?:(?:--[^\n]*\n|\/\*[\s\S]*?\*\/)\s*)*TABLE/i.test(sqlStr.trim())) {
              continue;
            }
            
            // Clean up comments from the entire string before extracting module name
            const cleanedSql = sqlStr.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--.*$/gm, ' ');
            const match = /USING\s+("[^"]+"|'[^']+'|`[^`]+`|\[[^\]]+\]|[^\s(;]+)/i.exec(cleanedSql);
            let moduleName = "unknown";
            if (match?.[1]) {
              moduleName = match[1].replace(/^["'`[]|["'`\]]$/g, "");
            }
            
            virtualTables.push({
              name: typeof row["name"] === "string" ? row["name"] : "",
              module: moduleName,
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
