import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { admin } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import { AnalyzeOutputSchema, AnalyzeSchema } from "../../schemas/admin.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import {
  getAttachedDatabaseNames,
  resolveAdminTarget,
  validateAdminSchemaIdentifier,
} from "./helpers.js";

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
        let displayTarget = input.table;
        if (input.table) {
          const resolved = await resolveAdminTarget(
            adapter,
            input.table,
            input.schema,
          );
          const { targetSchema, actualTarget } = resolved;
          displayTarget = resolved.displayTarget;

          const sanitized = targetSchema
            ? `${quoteSingleIdentifier(targetSchema)}.${quoteSingleIdentifier(actualTarget)}`
            : quoteSingleIdentifier(actualTarget);
          sql = `ANALYZE ${sanitized}`;
        } else if (input.schema !== undefined) {
          const requestedSchema = validateAdminSchemaIdentifier(input.schema);
          const dbNames = await getAttachedDatabaseNames(adapter);
          const matchedDb = dbNames.find(
            (n) => n.toLowerCase() === requestedSchema.toLowerCase(),
          );
          if (matchedDb === undefined) {
            throw new ResourceNotFoundError(
              `Unknown database "${requestedSchema}"`,
              "DATABASE_NOT_FOUND",
              {
                resourceType: "database",
                resourceName: requestedSchema,
                suggestion:
                  "Database alias not found. Check if the database was attached or if the alias is correct.",
              },
            );
          }
          displayTarget = requestedSchema;
          sql = `ANALYZE ${quoteSingleIdentifier(matchedDb)}`;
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
                : "db" in params && typeof params.db === "string"
                  ? params.db
                  : "alias" in params && typeof params.alias === "string"
                    ? params.alias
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
