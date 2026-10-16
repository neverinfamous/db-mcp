import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { admin } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import { rowString } from "../../../../utils/row-accessors.js";
import { AnalyzeOutputSchema, AnalyzeSchema } from "../../schemas/admin.js";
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

        if (input.schema !== undefined) {
          try {
            const requestedSchema = unquoteIdentifier(input.schema).trim();
            quoteSingleIdentifier(requestedSchema);
          } catch (e: unknown) {
            if (e instanceof ValidationError) throw e;
            throw new ValidationError(
              e instanceof Error ? e.message : String(e),
              "INVALID_IDENTIFIER",
              { suggestion: "Specify a valid schema name" },
            );
          }
        }

        let sql: string;
        let displayTarget = input.table;
        if (input.table) {
          const rawUnquotedTarget = unquoteIdentifier(input.table);
          quoteSingleIdentifier(rawUnquotedTarget);
          const parsed = parseTableReference(input.table);
          if (parsed.schema !== undefined) {
            quoteSingleIdentifier(parsed.table);
            if (parsed.schema !== "") {
              quoteSingleIdentifier(parsed.schema);
            }
          }

          let dbNames: string[] = ["main", "temp"];
          try {
            const dbsResult = await adapter.executeReadQuery(
              "PRAGMA database_list",
            );
            const names = dbsResult.rows
              ? dbsResult.rows
                  .map((r: Record<string, unknown>) => rowString(r, "name"))
                  .filter(Boolean)
              : [];
            if (names.length > 0) {
              if (!names.some((n) => n.toLowerCase() === "temp")) {
                names.push("temp");
              }
              dbNames = names;
            }
          } catch {
            // fallback to ["main", "temp"]
          }

          let targetSchema: string | undefined;
          let actualTarget: string;

          if (input.schema !== undefined) {
            const requestedSchema = unquoteIdentifier(input.schema).trim();
            const matchedDb = dbNames.find(
              (n) => n.toLowerCase() === requestedSchema.toLowerCase(),
            );
            targetSchema = matchedDb ?? requestedSchema;
            if (
              parsed.schema?.toLowerCase() === requestedSchema.toLowerCase()
            ) {
              let literalExists = false;
              if (matchedDb !== undefined) {
                try {
                  const masterTable =
                    matchedDb.toLowerCase() === "temp"
                      ? "sqlite_temp_master"
                      : matchedDb.toLowerCase() === "main"
                        ? "sqlite_master"
                        : `${quoteSingleIdentifier(matchedDb)}.sqlite_master`;
                  const check = await adapter.executeReadQuery(
                    `SELECT 1 FROM ${masterTable} WHERE type IN ('table', 'index') AND name = ? COLLATE NOCASE`,
                    [rawUnquotedTarget],
                  );
                  literalExists = (check.rows?.length ?? 0) > 0;
                } catch {
                  // ignore
                }
              }
              actualTarget = literalExists ? rawUnquotedTarget : parsed.table;
            } else {
              actualTarget = rawUnquotedTarget;
              displayTarget = `${requestedSchema}.${input.table}`;
            }
          } else if (parsed.schema !== undefined && parsed.schema !== "") {
            const matchedDb = dbNames.find(
              (n) => n.toLowerCase() === parsed.schema?.toLowerCase(),
            );
            if (matchedDb !== undefined) {
              targetSchema = matchedDb;
              actualTarget = parsed.table;
            } else {
              const searchOrder: string[] = [];
              if (dbNames.some((n) => n.toLowerCase() === "temp")) {
                searchOrder.push("temp");
              }
              if (dbNames.some((n) => n.toLowerCase() === "main")) {
                searchOrder.push("main");
              }
              for (const name of dbNames) {
                if (
                  name.toLowerCase() !== "temp" &&
                  name.toLowerCase() !== "main"
                ) {
                  searchOrder.push(name);
                }
              }

              let foundSchema: string | undefined;
              for (const schemaName of searchOrder) {
                try {
                  const masterTable =
                    schemaName.toLowerCase() === "temp"
                      ? "sqlite_temp_master"
                      : schemaName.toLowerCase() === "main"
                        ? "sqlite_master"
                        : `${quoteSingleIdentifier(schemaName)}.sqlite_master`;
                  const check = await adapter.executeReadQuery(
                    `SELECT 1 FROM ${masterTable} WHERE type IN ('table', 'index') AND name = ? COLLATE NOCASE`,
                    [rawUnquotedTarget],
                  );
                  if ((check.rows?.length ?? 0) > 0) {
                    foundSchema = schemaName;
                    break;
                  }
                } catch {
                  // ignore
                }
              }

              if (foundSchema !== undefined) {
                targetSchema =
                  foundSchema.toLowerCase() === "main"
                    ? undefined
                    : foundSchema;
                actualTarget = rawUnquotedTarget;
              } else {
                targetSchema = parsed.schema;
                actualTarget = parsed.table;
              }
            }
          } else {
            targetSchema = undefined;
            actualTarget =
              parsed.schema === "" ? rawUnquotedTarget : parsed.table;
          }

          const sanitized = targetSchema
            ? `${quoteSingleIdentifier(targetSchema)}.${quoteSingleIdentifier(actualTarget)}`
            : quoteSingleIdentifier(actualTarget);
          sql = `ANALYZE ${sanitized}`;
        } else if (input.schema !== undefined) {
          const requestedSchema = unquoteIdentifier(input.schema).trim();
          displayTarget = requestedSchema;
          sql = `ANALYZE ${quoteSingleIdentifier(requestedSchema)}`;
        } else {
          sql = "ANALYZE";
        }

        const start = Date.now();
        await adapter.executeQuery(sql);
        const duration = Date.now() - start;

        return {
          success: true,
          message: displayTarget
            ? `Table '${displayTarget}' analyzed`
            : "All tables analyzed",
          durationMs: duration,
        };
      } catch (error: unknown) {
        const response = formatHandlerError(error);

        const target =
          typeof params === "object" && params !== null
            ? "table" in params && typeof params.table === "string"
              ? params.table
              : "tableName" in params && typeof params.tableName === "string"
                ? params.tableName
                : "target" in params && typeof params.target === "string"
                  ? params.target
                  : "index" in params && typeof params.index === "string"
                    ? params.index
                    : "indexName" in params &&
                        typeof params.indexName === "string"
                      ? params.indexName
                      : "name" in params && typeof params.name === "string"
                        ? params.name
                        : undefined
            : undefined;

        const schemaParam =
          typeof params === "object" && params !== null
            ? "schema" in params && typeof params.schema === "string"
              ? params.schema
              : "database" in params && typeof params.database === "string"
                ? params.database
                : undefined
            : undefined;

        if (response.category === "resource") {
          if (
            response.code === "DATABASE_NOT_FOUND" &&
            schemaParam !== undefined
          ) {
            const dbResource = unquoteIdentifier(schemaParam).trim();
            if (dbResource !== "") {
              response.details = {
                ...response.details,
                resourceName: dbResource,
              };
            }
          } else if (target !== undefined) {
            response.details = {
              ...response.details,
              resourceName: target,
            };
          }
        }

        return response;
      }
    },
  };
}
