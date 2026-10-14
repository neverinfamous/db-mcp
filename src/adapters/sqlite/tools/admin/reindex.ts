/**
 * REINDEX Tool
 *
 * Rebuild indexes to fix corruption or update after collation changes.
 * Supports targeting specific indexes, tables, or the entire database.
 */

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
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
  parseTableReference,
} from "../../../../utils/index.js";
import { rowString } from "../../../../utils/row-accessors.js";
import { ReindexSchema, ReindexOutputSchema } from "../../schemas/admin.js";

export function createReindexTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_reindex",
    description:
      "Rebuild indexes to fix corruption or update after collation changes. Targets a specific index, all indexes on a table, or all indexes in the database. Use after sqlite_integrity_check reports index issues.",
    group: "admin",
    inputSchema: ReindexSchema,
    outputSchema: ReindexOutputSchema,
    requiredScopes: ["admin"],
    annotations: admin("Reindex"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = ReindexSchema.parse(params);
        const start = Date.now();

        if (input.schema !== undefined) {
          try {
            const requestedSchema = unquoteIdentifier(input.schema).trim();
            quoteSingleIdentifier(requestedSchema);
          } catch (e: unknown) {
            if (e instanceof ValidationError) throw e;
            throw new ValidationError(
              e instanceof Error ? e.message : String(e),
              "VALIDATION_ERROR",
              { suggestion: "Specify a valid schema name" },
            );
          }
          if (!input.target) {
            throw new ValidationError(
              "Target table or index name is required when 'schema' is specified. Omit both 'target' and 'schema' to reindex all databases.",
              "VALIDATION_ERROR",
              {
                suggestion:
                  "Specify a target table or index name, or call sqlite_reindex({}) to reindex everything.",
              },
            );
          }
        }

        let sql: string;
        let displayTarget = input.target;
        if (input.target) {
          let rawUnquotedTarget: string;
          let parsed: { schema?: string; table: string };
          try {
            rawUnquotedTarget = unquoteIdentifier(input.target);
            quoteSingleIdentifier(rawUnquotedTarget);
            parsed = parseTableReference(input.target);
            if (parsed.schema !== undefined) {
              quoteSingleIdentifier(parsed.table);
              if (parsed.schema !== "") {
                quoteSingleIdentifier(parsed.schema);
              }
            }
          } catch (e: unknown) {
            if (e instanceof ValidationError) throw e;
            throw new ValidationError(
              e instanceof Error ? e.message : String(e),
              "VALIDATION_ERROR",
              { suggestion: "Specify a valid table or index name" },
            );
          }

          let dbNames: string[] = ["main", "temp"];
          try {
            const dbsResult = await adapter.executeQuery("PRAGMA database_list");
            const names = dbsResult.rows
              ? dbsResult.rows
                  .map((r: Record<string, unknown>) => rowString(r, "name"))
                  .filter(Boolean)
              : [];
            if (names.length > 0) {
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
                  const prefix = `${quoteSingleIdentifier(matchedDb)}.`;
                  const check = await adapter.executeReadQuery(
                    `SELECT 1 FROM ${prefix}sqlite_master WHERE type IN ('table', 'index', 'view') AND name = ? COLLATE NOCASE`,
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
              displayTarget = `${requestedSchema}.${input.target}`;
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
              if (dbNames.includes("temp")) searchOrder.push("temp");
              if (dbNames.includes("main")) searchOrder.push("main");
              for (const name of dbNames) {
                if (name !== "temp" && name !== "main") {
                  searchOrder.push(name);
                }
              }

              let foundSchema: string | undefined;
              for (const schemaName of searchOrder) {
                try {
                  const prefix = `${quoteSingleIdentifier(schemaName)}.`;
                  const check = await adapter.executeReadQuery(
                    `SELECT 1 FROM ${prefix}sqlite_master WHERE type IN ('table', 'index', 'view') AND name = ? COLLATE NOCASE`,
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

          const quotedTarget = targetSchema
            ? `${quoteSingleIdentifier(targetSchema)}.${quoteSingleIdentifier(actualTarget)}`
            : quoteSingleIdentifier(actualTarget);
          sql = `REINDEX ${quotedTarget}`;
        } else {
          sql = "REINDEX";
        }

        await adapter.executeQuery(sql);
        const durationMs = Date.now() - start;

        return {
          success: true,
          message: displayTarget
            ? `Reindexed '${displayTarget}' successfully`
            : "Reindexed entire database successfully",
          sql,
          durationMs,
        };
      } catch (error: unknown) {
        const response = formatHandlerError(error);

        const target =
          typeof params === "object" && params !== null
            ? "target" in params && typeof params.target === "string"
              ? params.target
              : "table" in params && typeof params.table === "string"
                ? params.table
                : "tableName" in params && typeof params.tableName === "string"
                  ? params.tableName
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
          if (response.code === "DATABASE_NOT_FOUND") {
            const dbResource =
              schemaParam !== undefined
                ? unquoteIdentifier(schemaParam).trim()
                : target !== undefined
                  ? parseTableReference(target).schema
                  : undefined;
            if (dbResource !== undefined && dbResource !== "") {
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
        return { ...response, sql: "" };
      }
    },
  };
}
