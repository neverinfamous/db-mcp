import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import { formatHandlerError } from "../../../../../utils/errors/index.js";

import { stripSqlComments } from "../../../../sqlite-helpers.js";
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
        const input = ListVirtualTablesSchema.parse(params);

        // Retrieve all databases (main, temp, attached)
        const dbsRes = await adapter.executeReadQuery("PRAGMA database_list");
        const databases = (dbsRes.rows?.map(r => r["name"] as string) ?? ["main"])
          .filter(name => name.toLowerCase() !== "temp");

        const virtualTables: { schema: string; name: string; module: string; sql: string }[] = [];

        for (const dbName of databases) {
          let sql = `SELECT name, sql FROM "${dbName.replace(/"/g, '""')}".sqlite_master WHERE type = 'table' AND sql LIKE '%VIRTUAL%'`;
          const queryParams: unknown[] = [];

          if (input.pattern !== undefined) {
            sql += ` AND name LIKE ?`;
            queryParams.push(input.pattern);
          }

          let rows: Record<string, unknown>[] = [];
          try {
            const result = await adapter.executeReadQuery(sql, queryParams);
            rows = result.rows ?? [];
          } catch {
            // Ignore errors for unreadable attached databases
            continue;
          }

          for (const row of rows) {
            if (row !== null && row !== undefined) {
              const sqlStr = typeof row["sql"] === "string" ? row["sql"] : "";
              
              // Clean up comments from the entire string to simplify parsing
              const cleanedSql = stripSqlComments(sqlStr).trim();
              
              // Ensure it is actually a virtual table, allowing for spaces/newlines
              if (!/^CREATE\s+VIRTUAL\s+TABLE/i.test(cleanedSql)) {
                continue;
              }
              
              const identifierPattern = `(?:"(?:[^"]|"")+"|'(?:[^']|'')+'|\`(?:[^\`]|\`\`)+\`|\\[[^\\]]+\\]|[^\\s."'\[\\](]+)`;
              const regexStr = `^CREATE\\s+VIRTUAL\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?(?:(?:${identifierPattern}\\s*\\.\\s*)?${identifierPattern})\\s+USING\\s+(${identifierPattern})`;
              const match = new RegExp(regexStr, "i").exec(cleanedSql);
              
              let moduleName = "unknown";
              if (match?.[1]) {
                moduleName = match[1].replace(/^["'\`\\[]|["'\`\\]]$/g, "");
              }
              
              virtualTables.push({
                schema: dbName,
                name: typeof row["name"] === "string" ? row["name"] : "",
                module: moduleName,
                sql: sqlStr,
              });
            }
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
