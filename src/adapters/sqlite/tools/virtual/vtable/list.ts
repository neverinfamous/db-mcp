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
        // Use executeQuery (writer connection) because attached databases are connection-scoped to the writer
        const dbsRes = await adapter.executeQuery("PRAGMA database_list");
        const databases = dbsRes.rows?.map(r => r["name"] as string) ?? ["main"];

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
            const result = await adapter.executeQuery(sql, queryParams);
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
              
              let moduleName = "unknown";
              
              // Find the first 'USING' outside of string literals and brackets
              let inString = false;
              let stringChar = '';
              let inBrackets = false;
              let usingIndex = -1;
              
              for (let i = 0; i < cleanedSql.length; i++) {
                const c = cleanedSql[i] ?? "";
                if (!inString && !inBrackets) {
                  if (c === "'" || c === '"' || c === "`") {
                    inString = true;
                    stringChar = c;
                  } else if (c === '[') {
                    inBrackets = true;
                  } else {
                    // Check for " USING " (case-insensitive)
                    if (
                      (c === 'u' || c === 'U') &&
                      cleanedSql.substring(i, i + 5).toUpperCase() === 'USING' &&
                      i > 0 && /\s/.test(cleanedSql[i - 1] ?? "") &&
                      (i + 5 === cleanedSql.length || /[\s"'`[]/.test(cleanedSql[i + 5] ?? ""))
                    ) {
                      usingIndex = i;
                      break;
                    }
                  }
                } else if (inString) {
                  if (c === stringChar) {
                    if (i + 1 < cleanedSql.length && cleanedSql[i + 1] === stringChar) {
                      i++; // Skip escaped quote
                    } else {
                      inString = false;
                    }
                  }
                } else if (inBrackets) {
                  if (c === ']') {
                    inBrackets = false;
                  }
                }
              }

              if (usingIndex !== -1) {
                const afterUsing = cleanedSql.substring(usingIndex + 5).trim();
                const match = /^("[^"]+"|'[^']+'|`[^`]+`|\[[^\]]+\]|[^\s(;]+)/.exec(afterUsing);
                if (match?.[1]) {
                  moduleName = match[1].replace(/^["'`[]|["'`\]]$/g, "");
                }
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
