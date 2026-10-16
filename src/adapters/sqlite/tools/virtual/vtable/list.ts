import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import {
  formatHandlerError,
  ResourceNotFoundError,
} from "../../../../../utils/errors/index.js";
import {
  InvalidIdentifierError,
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../../utils/index.js";
import { stripSqlComments } from "../../../../sqlite-helpers.js";
import {
  ListVirtualTablesSchema,
  ListVirtualTablesOutputSchema,
} from "../../../schemas/virtual.js";
import { rowString } from "../../../../../utils/row-accessors.js";
import { extractVirtualTableModule } from "../helpers.js";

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

        if (input.pattern?.includes("\x00")) {
          throw new InvalidIdentifierError(
            input.pattern,
            "Pattern contains invalid characters (null bytes).",
          );
        }

        let normalizedSchema: string | undefined;
        if (input.schema !== undefined) {
          normalizedSchema = unquoteIdentifier(input.schema).trim();
          quoteSingleIdentifier(normalizedSchema);
        }

        // Retrieve all databases (main, temp, attached)
        // Use executeWriteQuery (writer connection) because attached databases are connection-scoped to the writer
        // and adapter.executeQuery routes SELECT/PRAGMA to the reader pool
        const dbsRes = await adapter.executeWriteQuery("PRAGMA database_list");
        const databases =
          dbsRes.rows?.map((r) => rowString(r, "name")) ?? ["main"];

        let targetDatabases = databases;
        if (normalizedSchema !== undefined) {
          const lowerSchema = normalizedSchema.toLowerCase();
          const matchedDb = databases.find(
            (d) => d.toLowerCase() === lowerSchema,
          );
          if (matchedDb !== undefined) {
            targetDatabases = [matchedDb];
          } else if (lowerSchema === "main" || lowerSchema === "temp") {
            targetDatabases = [lowerSchema];
          } else {
            throw new ResourceNotFoundError(
              `Database schema '${normalizedSchema}' not found`,
              "DATABASE_NOT_FOUND",
              {
                resourceType: "database",
                resourceName: normalizedSchema,
                suggestion:
                  "Verify the attached database name exists using PRAGMA database_list.",
              },
            );
          }
        }

        const parsedPattern =
          input.pattern !== undefined
            ? parseTableReference(input.pattern)
            : undefined;

        const virtualTables: {
          schema: string;
          name: string;
          module: string;
          sql: string;
        }[] = [];

        for (const dbName of targetDatabases) {
          let sql = `SELECT name, sql FROM "${dbName.replace(/"/g, '""')}".sqlite_master WHERE type = 'table' AND sql LIKE '%VIRTUAL%'`;
          const queryParams: unknown[] = [];

          if (input.pattern !== undefined) {
            if (
              parsedPattern?.schema?.toLowerCase() === dbName.toLowerCase()
            ) {
              sql += ` AND (name LIKE ? OR name LIKE ?)`;
              queryParams.push(input.pattern, parsedPattern.table);
            } else {
              sql += ` AND name LIKE ?`;
              queryParams.push(input.pattern);
            }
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

              const moduleName = extractVirtualTableModule(cleanedSql);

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
