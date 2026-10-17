/**
 * List and Drop View Tools
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly, destructive } from "../../../../utils/annotations.js";
import {
  quoteIdentifier,
  parseTableReference,
  quoteSingleIdentifier,
  needsQuoting,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import {
  formatHandlerError,
  ValidationError,
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";
import { resolveAliases } from "../../types.js";
import {
  DropTableOutputSchema,
  ListViewsOutputSchema,
  ListViewsSchema,
  DropViewSchema,
} from "../../schemas/schema.js";
import {
  isSpatialiteSystemView,
  validateTargetIdentifier,
} from "./system-filters.js";

export async function resolveDottedViewInMaster(
  adapter: SqliteAdapter,
  rawUnquotedView: string,
  dbNames?: string[],
  viewOnly = false,
): Promise<{ schema?: string; table: string } | null> {
  const typeClause = viewOnly ? "type = 'view'" : "type IN ('table', 'view')";
  try {
    const tempCheck = await adapter.executeQuery(
      `SELECT 1 FROM sqlite_temp_master WHERE ${typeClause} AND name = ? COLLATE NOCASE`,
      [rawUnquotedView],
    );
    if ((tempCheck.rows?.length ?? 0) > 0) {
      return { schema: "temp", table: rawUnquotedView };
    }
    const mainCheck = await adapter.executeQuery(
      `SELECT 1 FROM sqlite_master WHERE ${typeClause} AND name = ? COLLATE NOCASE`,
      [rawUnquotedView],
    );
    if ((mainCheck.rows?.length ?? 0) > 0) {
      return { table: rawUnquotedView };
    }
    if (dbNames) {
      for (const dbName of dbNames) {
        const lower = dbName.toLowerCase();
        if (lower === "main" || lower === "temp") continue;
        const auxCheck = await adapter.executeQuery(
          `SELECT 1 FROM ${quoteSingleIdentifier(dbName)}.sqlite_master WHERE ${typeClause} AND name = ? COLLATE NOCASE`,
          [rawUnquotedView],
        );
        if ((auxCheck.rows?.length ?? 0) > 0) {
          return { schema: dbName, table: rawUnquotedView };
        }
      }
    }
  } catch {
    // ignore
  }
  return null;
}

/**
 * List views
 */
export function createListViewsTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_list_views",
    description: "List all views in the database.",
    group: "schema",
    inputSchema: ListViewsSchema,
    outputSchema: ListViewsOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("List Views"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = ListViewsSchema.parse(
          resolveAliases(params, {
            filter: "pattern",
            like: "pattern",
            query: "pattern",
            search: "pattern",
            name: "pattern",
            where: "pattern",
            whereClause: "pattern",
            excludeSystem: "excludeSystemViews",
            database: "schema",
            db: "schema",
            alias: "schema",
          }),
        );
        if (input.pattern?.includes("\x00")) {
          return {
            ...formatHandlerError(
              new ValidationError(
                "Invalid pattern: pattern cannot contain null bytes",
                "VALIDATION_ERROR",
              ),
            ),
            count: 0,
            views: [],
          };
        }
        const queryParams: unknown[] = [];

        const dbListRes = await adapter.executeQuery("PRAGMA database_list");
        let dbNames =
          dbListRes.rows?.map((r) => String(r["name"])) ?? ["main", "temp"];
        if (!dbNames.some((n) => n.toLowerCase() === "temp")) {
          dbNames.push("temp");
        }

        if (input.schema !== undefined) {
          try {
            validateTargetIdentifier(input.schema, "Schema");
          } catch (err: unknown) {
            return {
              ...formatHandlerError(
                new ValidationError(
                  `Invalid schema name '${input.schema}': ${err instanceof Error ? err.message : String(err)}`,
                  "VALIDATION_ERROR",
                ),
              ),
              count: 0,
              views: [],
            };
          }
          const targetSchema = unquoteIdentifier(input.schema);
          const matchingDbs = dbNames.filter(
            (n) => n.toLowerCase() === targetSchema.toLowerCase(),
          );
          if (matchingDbs.length === 0) {
            return {
              ...formatHandlerError(
                new ResourceNotFoundError(
                  `unknown database "${targetSchema}"`,
                  "DATABASE_NOT_FOUND",
                  {
                    resourceType: "database",
                    resourceName: targetSchema,
                    suggestion:
                      "Database alias not found. Check if the database was attached.",
                  },
                ),
              ),
              count: 0,
              views: [],
            };
          }
          dbNames = matchingDbs;
        }

        const unionParts = [];
        for (const dbName of dbNames) {
          if (dbName.toLowerCase() === "temp") {
            unionParts.push(
              `SELECT 'temp' as schema_name, name, sql FROM sqlite_temp_master WHERE type = 'view'`,
            );
          } else if (dbName.toLowerCase() === "main") {
            unionParts.push(
              `SELECT 'main' as schema_name, name, sql FROM sqlite_master WHERE type = 'view'`,
            );
          } else {
            unionParts.push(
              `SELECT '${dbName.replace(/'/g, "''")}' as schema_name, name, sql FROM ${quoteIdentifier(dbName)}.sqlite_master WHERE type = 'view'`,
            );
          }
        }

        const sql = `SELECT schema_name, name, sql FROM (\n  ${unionParts.join("\n  UNION ALL\n  ")}\n) ORDER BY schema_name, name`;

        const result = await adapter.executeQuery(sql, queryParams);

        const rows = result.rows ?? [];
        const n = rows.length;
        let views: {
          name: string;
          sql: string | null;
          _raw: string;
          _bareName: string;
          _schemaRaw: string;
          _schemaFormatted: string;
        }[] = [];
        for (let i = 0; i < n; i++) {
          const row = rows[i];
          if (row) {
            const schemaName =
              typeof row["schema_name"] === "string"
                ? row["schema_name"]
                : "main";
            const rawName = typeof row["name"] === "string" ? row["name"] : "";

            const formattedSchema =
              schemaName.length > 0 &&
              schemaName.toLowerCase() !== "temp" &&
              (schemaName.includes(".") || needsQuoting(schemaName))
                ? quoteSingleIdentifier(schemaName)
                : schemaName;
            const formattedName =
              rawName.length === 0
                ? '""'
                : rawName.includes(".") || needsQuoting(rawName)
                  ? quoteSingleIdentifier(rawName)
                  : rawName;

            views.push({
              name:
                schemaName === "main"
                  ? formattedName
                  : `${formattedSchema}.${formattedName}`,
              sql: typeof row["sql"] === "string" ? row["sql"] : null,
              _raw:
                schemaName === "main" ? rawName : `${schemaName}.${rawName}`,
              _bareName: rawName,
              _schemaRaw: `${schemaName}.${rawName}`,
              _schemaFormatted: `${formattedSchema}.${formattedName}`,
            });
          }
        }

        // Filter out system views if requested (default: true)
        if (input.excludeSystemViews) {
          views = views.filter(
            (v) =>
              !v._bareName.toLowerCase().startsWith("sqlite_") &&
              !v._bareName.toLowerCase().startsWith("_mcp_") &&
              !isSpatialiteSystemView(v._bareName) &&
              !isSpatialiteSystemView(v.name),
          );
        }

        if (input.pattern) {
          if (input.pattern.includes("%") || input.pattern.includes("_")) {
            const regexStr =
              "^" +
              input.pattern
                .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
                .replace(/%/g, "[\\s\\S]*")
                .replace(/_/g, "[\\s\\S]") +
              "$";
            const regex = new RegExp(regexStr, "i");
            views = views.filter(
              (v) =>
                regex.test(v.name) ||
                regex.test(v._raw) ||
                regex.test(v._bareName) ||
                regex.test(v._schemaRaw) ||
                regex.test(v._schemaFormatted),
            );
          } else {
            const term = input.pattern.toLowerCase();
            views = views.filter(
              (v) =>
                v.name.toLowerCase() === term ||
                v._raw.toLowerCase() === term ||
                v._bareName.toLowerCase() === term ||
                v._schemaRaw.toLowerCase() === term ||
                v._schemaFormatted.toLowerCase() === term,
            );
          }
        }

        const totalCount = views.length;
        const offset = input.offset ?? 0;
        const limit = input.limit ?? 100;
        views = views.slice(offset, offset + limit);

        return {
          success: true,
          count: totalCount,
          views: views.map(
            ({
              _raw,
              _bareName,
              _schemaRaw,
              _schemaFormatted,
              ...rest
            }) => rest,
          ),
        };
      } catch (error: unknown) {
        return {
          ...formatHandlerError(error),
          count: 0,
          views: [],
        };
      }
    },
  };
}

/**
 * Drop a view
 */
export function createDropViewTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_drop_view",
    description: "Drop (delete) a view from the database.",
    group: "schema",
    inputSchema: DropViewSchema,
    outputSchema: DropTableOutputSchema,
    requiredScopes: ["admin"],
    annotations: destructive("Drop View"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = DropViewSchema.parse(params);
        const rawUnquotedView = unquoteIdentifier(input.viewName);

        // Validate and quote view name
        let viewName: string;
        try {
          validateTargetIdentifier(input.viewName, "View");
          viewName = quoteIdentifier(input.viewName);
        } catch (err: unknown) {
          const truncatedName =
            input.viewName.substring(0, 50) +
            (input.viewName.length > 50 ? "..." : "");
          return formatHandlerError(
            new ValidationError(
              `Invalid view name '${truncatedName}': ${err instanceof Error ? err.message : String(err)}`,
            ),
          );
        }

        if (input.schema !== undefined) {
          try {
            validateTargetIdentifier(input.schema, "Schema");
          } catch (err: unknown) {
            const truncatedSchema =
              input.schema.substring(0, 50) +
              (input.schema.length > 50 ? "..." : "");
            return formatHandlerError(
              new ValidationError(
                `Invalid schema name '${truncatedSchema}': ${err instanceof Error ? err.message : String(err)}`,
              ),
            );
          }
        }

        let parsed = parseTableReference(input.viewName);
        if (parsed.schema === "") {
          parsed = { table: rawUnquotedView };
          viewName = quoteSingleIdentifier(rawUnquotedView);
        }

        const dbListRes = await adapter.executeQuery("PRAGMA database_list");
        const dbNames =
          dbListRes.rows?.map((r) => String(r["name"])) ?? ["main", "temp"];
        if (!dbNames.some((n) => n.toLowerCase() === "temp")) {
          dbNames.push("temp");
        }
        const dbNamesLower = dbNames.map((n) => n.toLowerCase());

        if (input.schema !== undefined && parsed.schema !== undefined) {
          if (
            unquoteIdentifier(input.schema).toLowerCase() !==
            parsed.schema.toLowerCase()
          ) {
            if (dbNamesLower.includes(parsed.schema.toLowerCase())) {
              return formatHandlerError(
                new ValidationError(
                  `Conflicting schema definitions: '${input.schema}' vs '${parsed.schema}'`,
                  "VALIDATION_ERROR",
                ),
              );
            }
            const explicitSchema = unquoteIdentifier(input.schema);
            parsed = { schema: explicitSchema, table: rawUnquotedView };
            viewName = `${quoteSingleIdentifier(explicitSchema)}.${quoteSingleIdentifier(rawUnquotedView)}`;
          }
        }

        if (
          input.schema === undefined &&
          parsed.schema !== undefined &&
          !dbNamesLower.includes(parsed.schema.toLowerCase())
        ) {
          const resolvedLiteral = await resolveDottedViewInMaster(
            adapter,
            rawUnquotedView,
            dbNames,
          );
          if (resolvedLiteral) {
            parsed = resolvedLiteral;
            viewName = parsed.schema
              ? `${quoteSingleIdentifier(parsed.schema)}.${quoteSingleIdentifier(parsed.table)}`
              : quoteSingleIdentifier(parsed.table);
          }
        }

        if (input.schema !== undefined && parsed.schema === undefined) {
          const explicitSchema = unquoteIdentifier(input.schema);
          parsed = { schema: explicitSchema, table: parsed.table };
          viewName = `${quoteSingleIdentifier(explicitSchema)}.${quoteSingleIdentifier(parsed.table)}`;
        }

        const schemaPrefix = parsed.schema ?? null;
        const actualViewName = parsed.table;

        // Check for SpatiaLite system views or SQLite internal views
        if (
          isSpatialiteSystemView(actualViewName) ||
          isSpatialiteSystemView(rawUnquotedView) ||
          actualViewName.toLowerCase().startsWith("sqlite_") ||
          rawUnquotedView.toLowerCase().startsWith("sqlite_")
        ) {
          return formatHandlerError(
            new ValidationError(
              `Cannot drop system view '${input.viewName}'`,
              "SYSTEM_VIEW_PROTECTED",
            ),
          );
        }

        if (
          schemaPrefix &&
          !dbNamesLower.includes(schemaPrefix.toLowerCase())
        ) {
          if (input.ifExists && input.schema === undefined) {
            return {
              success: true,
              message: `View '${input.viewName}' did not exist (no action taken)`,
            };
          }
          return formatHandlerError(
            new ResourceNotFoundError(
              `unknown database "${schemaPrefix}"`,
              "DATABASE_NOT_FOUND",
              {
                resourceType: "database",
                resourceName: schemaPrefix,
                suggestion:
                  "Database alias not found. Check if the database was attached.",
              },
            ),
          );
        }

        let checkQuery = "";
        let queryParams: unknown[] = [];

        if (schemaPrefix) {
          const schemaLower = schemaPrefix.toLowerCase();
          const targetMaster =
            schemaLower === "temp"
              ? "sqlite_temp_master"
              : schemaLower === "main"
                ? "sqlite_master"
                : `${quoteIdentifier(schemaPrefix)}.sqlite_master`;
          checkQuery = `SELECT name FROM ${targetMaster} WHERE type='view' AND name=? COLLATE NOCASE`;
          queryParams = [actualViewName];
        } else {
          const unionParts = [];
          for (const dbName of dbNames) {
            if (dbName.toLowerCase() === "temp") {
              unionParts.push(
                `SELECT name FROM sqlite_temp_master WHERE type='view' AND name=? COLLATE NOCASE`,
              );
            } else if (dbName.toLowerCase() === "main") {
              unionParts.push(
                `SELECT name FROM sqlite_master WHERE type='view' AND name=? COLLATE NOCASE`,
              );
            } else {
              unionParts.push(
                `SELECT name FROM ${quoteIdentifier(dbName)}.sqlite_master WHERE type='view' AND name=? COLLATE NOCASE`,
              );
            }
            queryParams.push(actualViewName);
          }
          checkQuery = unionParts.join(" UNION ALL ");
        }

        const existsResult = await adapter.executeQuery(
          checkQuery,
          queryParams,
        );
        let viewExists = (existsResult.rows?.length ?? 0) > 0;

        if (
          !viewExists &&
          input.schema === undefined &&
          parsed.schema !== undefined
        ) {
          const resolvedLiteral = await resolveDottedViewInMaster(
            adapter,
            rawUnquotedView,
            dbNames,
            true,
          );
          if (resolvedLiteral) {
            parsed = resolvedLiteral;
            viewName = parsed.schema
              ? `${quoteSingleIdentifier(parsed.schema)}.${quoteSingleIdentifier(parsed.table)}`
              : quoteSingleIdentifier(parsed.table);
            viewExists = true;
          }
        }

        if (!viewExists) {
          if (input.ifExists) {
            return {
              success: true,
              message: `View '${input.viewName}' did not exist (no action taken)`,
            };
          }
          return formatHandlerError(
            new ResourceNotFoundError(
              `View '${input.viewName}' does not exist`,
              "VIEW_NOT_FOUND",
              {
                suggestion:
                  "View not found. Run sqlite_list_views to see available views.",
                resourceType: "view",
                resourceName: input.viewName,
              },
            ),
          );
        }

        const sql = `DROP VIEW ${input.ifExists ? "IF EXISTS " : ""}${viewName}`;

        await adapter.executeQuery(sql);

        return {
          success: true,
          message: `View '${input.viewName}' dropped`,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
