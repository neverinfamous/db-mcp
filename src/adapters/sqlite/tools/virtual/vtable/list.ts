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
import { rowString } from "../../../../../utils/row-accessors.js";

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
        // Retrieve all databases (main, temp, attached)
        // Use executeWriteQuery (writer connection) because attached databases are connection-scoped to the writer
        // and adapter.executeQuery routes SELECT/PRAGMA to the reader pool
        const dbsRes = await adapter.executeWriteQuery("PRAGMA database_list");
        const databases = dbsRes.rows?.map(r => rowString(r, "name")) ?? ["main"];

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
            const result = await adapter.executeWriteQuery(sql, queryParams);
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
              
              // Find the 'USING' keyword outside of string literals, brackets, and ensuring it comes after the table name.
              // To do this reliably, we match from the start: CREATE VIRTUAL TABLE [IF NOT EXISTS] [schema.]table USING module
              const normalizeQuotes = (str: string): string => str.replace(/^["'`[]|["'`\]]$/g, "");
              
              let inString = false;
              let stringChar = '';
              let inBrackets = false;
              
              const tokens: { text: string; start: number }[] = [];
              let currentToken = "";
              
              for (let i = 0; i < cleanedSql.length; i++) {
                const c = cleanedSql[i] ?? "";
                if (!inString && !inBrackets) {
                  if (c === "'" || c === '"' || c === "`") {
                    if (currentToken.length > 0) {
                      tokens.push({ text: currentToken, start: i - currentToken.length });
                      currentToken = "";
                    }
                    inString = true;
                    stringChar = c;
                    currentToken += c;
                  } else if (c === '[') {
                    if (currentToken.length > 0) {
                      tokens.push({ text: currentToken, start: i - currentToken.length });
                      currentToken = "";
                    }
                    inBrackets = true;
                    currentToken += c;
                  } else if (/\s/.test(c)) {
                    if (currentToken.length > 0) {
                      tokens.push({ text: currentToken, start: i - currentToken.length });
                      currentToken = "";
                    }
                  } else if (c === '(' || c === ')' || c === ',' || c === '.' || c === ';') {
                    if (currentToken.length > 0) {
                      tokens.push({ text: currentToken, start: i - currentToken.length });
                      currentToken = "";
                    }
                    tokens.push({ text: c, start: i });
                  } else {
                    currentToken += c;
                  }
                } else if (inString) {
                  currentToken += c;
                  if (c === stringChar) {
                    if (i + 1 < cleanedSql.length && cleanedSql[i + 1] === stringChar) {
                      currentToken += stringChar;
                      i++; // Skip escaped quote
                    } else {
                      inString = false;
                      tokens.push({ text: currentToken, start: i - currentToken.length + 1 });
                      currentToken = "";
                    }
                  }
                } else if (inBrackets) {
                  currentToken += c;
                  if (c === ']') {
                    inBrackets = false;
                    tokens.push({ text: currentToken, start: i - currentToken.length + 1 });
                    currentToken = "";
                  }
                }
              }
              if (currentToken.length > 0) {
                tokens.push({ text: currentToken, start: cleanedSql.length - currentToken.length });
              }
              
              // Find the USING token. We look for the LAST 'USING' before the first '('
              // In CREATE VIRTUAL TABLE, arguments come after '('
              let usingIdx = -1;
              const parenIdx = tokens.findIndex(t => t.text === '(');
              const limit = parenIdx !== -1 ? parenIdx : tokens.length;
              
              for (let i = 0; i < limit; i++) {
                if (tokens[i]?.text.toUpperCase() === 'USING') {
                  usingIdx = i;
                }
              }
              
              if (usingIdx !== -1 && usingIdx + 1 < tokens.length) {
                moduleName = normalizeQuotes(tokens[usingIdx + 1]?.text ?? "");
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
