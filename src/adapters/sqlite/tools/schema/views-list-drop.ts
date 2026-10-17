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

export function getMasterTableForSchema(schemaName: string): string {
  const lower = schemaName.toLowerCase();
  return lower === "temp"
    ? "sqlite_temp_master"
    : lower === "main"
      ? "sqlite_master"
      : `${quoteSingleIdentifier(schemaName)}.sqlite_master`;
}

export async function getAttachedDatabaseNames(
  adapter: SqliteAdapter,
): Promise<{ dbNames: string[]; dbNamesLower: string[] }> {
  const dbListRes = await adapter.executeQuery("PRAGMA database_list");
  const dbNames =
    dbListRes.rows?.map((r) => String(r["name"])) ?? ["main", "temp"];
  if (!dbNames.some((n) => n.toLowerCase() === "temp")) {
    dbNames.push("temp");
  }
  return { dbNames, dbNamesLower: dbNames.map((n) => n.toLowerCase()) };
}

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

export async function resolveViewTarget(
  adapter: SqliteAdapter,
  inputViewName: string,
  inputSchema: string | undefined,
  options: { checkLiteralOnConflict: boolean; viewOnly: boolean },
): Promise<{
  rawUnquotedView: string;
  normalizedExplicitSchema: string | undefined;
  parsed: { schema?: string; table: string };
  viewName: string;
  dbNames: string[];
  dbNamesLower: string[];
}> {
  const rawUnquotedView = unquoteIdentifier(inputViewName);
  let viewName = quoteIdentifier(inputViewName);
  const normalizedExplicitSchema =
    inputSchema !== undefined
      ? unquoteIdentifier(inputSchema.trim()).trim()
      : undefined;

  let parsed = parseTableReference(inputViewName);
  if (parsed.schema === "") {
    parsed = { table: rawUnquotedView };
    viewName = quoteSingleIdentifier(rawUnquotedView);
  }

  const { dbNames, dbNamesLower } = await getAttachedDatabaseNames(adapter);
  const typeClause = options.viewOnly
    ? "type='view'"
    : "type IN ('table', 'view')";

  if (normalizedExplicitSchema !== undefined && parsed.schema !== undefined) {
    if (
      normalizedExplicitSchema.toLowerCase() !== parsed.schema.toLowerCase()
    ) {
      if (dbNamesLower.includes(parsed.schema.toLowerCase())) {
        let literalExists = false;
        if (
          options.checkLiteralOnConflict &&
          dbNamesLower.includes(normalizedExplicitSchema.toLowerCase())
        ) {
          const explicitMaster = getMasterTableForSchema(
            normalizedExplicitSchema,
          );
          try {
            const litCheck = await adapter.executeQuery(
              `SELECT 1 FROM ${explicitMaster} WHERE ${typeClause} AND name=? COLLATE NOCASE`,
              [rawUnquotedView],
            );
            literalExists = (litCheck.rows?.length ?? 0) > 0;
          } catch {
            // ignore
          }
        }
        if (!literalExists) {
          throw new ValidationError(
            `Conflicting schema definitions: '${inputSchema}' vs '${parsed.schema}'`,
            "VALIDATION_ERROR",
          );
        }
      }
      parsed = { schema: normalizedExplicitSchema, table: rawUnquotedView };
      viewName = `${quoteSingleIdentifier(normalizedExplicitSchema)}.${quoteSingleIdentifier(rawUnquotedView)}`;
    } else {
      parsed = { schema: normalizedExplicitSchema, table: parsed.table };
      viewName = `${quoteSingleIdentifier(normalizedExplicitSchema)}.${quoteSingleIdentifier(parsed.table)}`;
    }
  } else if (
    normalizedExplicitSchema === undefined &&
    parsed.schema !== undefined &&
    !dbNamesLower.includes(parsed.schema.toLowerCase())
  ) {
    const resolvedLiteral = await resolveDottedViewInMaster(
      adapter,
      rawUnquotedView,
      dbNames,
      options.viewOnly,
    );
    if (resolvedLiteral) {
      parsed = resolvedLiteral;
      viewName = parsed.schema
        ? `${quoteSingleIdentifier(parsed.schema)}.${quoteSingleIdentifier(parsed.table)}`
        : quoteSingleIdentifier(parsed.table);
    }
  } else if (
    normalizedExplicitSchema !== undefined &&
    parsed.schema === undefined
  ) {
    parsed = { schema: normalizedExplicitSchema, table: parsed.table };
    viewName = `${quoteSingleIdentifier(normalizedExplicitSchema)}.${quoteSingleIdentifier(parsed.table)}`;
  }

  return {
    rawUnquotedView,
    normalizedExplicitSchema,
    parsed,
    viewName,
    dbNames,
    dbNamesLower,
  };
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

        let { dbNames } = await getAttachedDatabaseNames(adapter);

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
          const targetSchema = unquoteIdentifier(input.schema.trim()).trim();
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

        const unionParts = dbNames.map((dbName) => {
          const master = getMasterTableForSchema(dbName);
          const schemaLabel =
            dbName.toLowerCase() === "temp"
              ? "temp"
              : dbName.toLowerCase() === "main"
                ? "main"
                : dbName.replace(/'/g, "''");
          return `SELECT '${schemaLabel}' as schema_name, name, sql FROM ${master} WHERE type = 'view'`;
        });

        const sql = `SELECT schema_name, name, sql FROM (\n  ${unionParts.join("\n  UNION ALL\n  ")}\n) ORDER BY schema_name, name`;
        const result = await adapter.executeQuery(sql, []);
        const rows = result.rows ?? [];

        let views: {
          name: string;
          sql: string | null;
          _raw: string;
          _bareName: string;
          _schemaRaw: string;
          _schemaFormatted: string;
        }[] = [];
        for (const row of rows) {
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
          const rawPattern = input.pattern;
          const trimmedPattern = rawPattern.trim();
          const candidatePatterns = new Set<string>([rawPattern]);
          if (trimmedPattern.length > 0) {
            candidatePatterns.add(trimmedPattern);
            const unquotedPat = unquoteIdentifier(trimmedPattern);
            if (unquotedPat.length > 0) {
              candidatePatterns.add(unquotedPat);
            }
            try {
              const parsedPat = parseTableReference(trimmedPattern);
              if (
                parsedPat.schema !== undefined &&
                parsedPat.schema.length > 0 &&
                parsedPat.table.length > 0
              ) {
                candidatePatterns.add(`${parsedPat.schema}.${parsedPat.table}`);
              }
            } catch {
              // ignore unparseable pattern
            }
          }

          const matchers = Array.from(candidatePatterns).map((pat) => {
            if (pat.includes("%") || pat.includes("_") || pat.includes("*")) {
              const regexStr =
                "^" +
                pat
                  .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
                  .replace(/[%*]/g, "[\\s\\S]*")
                  .replace(/_/g, "[\\s\\S]") +
                "$";
              const regex = new RegExp(regexStr, "i");
              return (v: (typeof views)[number]) =>
                regex.test(v.name) ||
                regex.test(v._raw) ||
                regex.test(v._bareName) ||
                regex.test(v._schemaRaw) ||
                regex.test(v._schemaFormatted);
            }
            const term = pat.toLowerCase();
            return (v: (typeof views)[number]) =>
              v.name.toLowerCase() === term ||
              v._raw.toLowerCase() === term ||
              v._bareName.toLowerCase() === term ||
              v._schemaRaw.toLowerCase() === term ||
              v._schemaFormatted.toLowerCase() === term;
          });

          views = views.filter((v) => matchers.some((m) => m(v)));
        }

        const totalCount = views.length;
        const offset = input.offset ?? 0;
        const limit = input.limit ?? 100;
        views = views.slice(offset, offset + limit);

        return {
          success: true,
          count: totalCount,
          views: views.map(({ name, sql }) => ({ name, sql })),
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

        try {
          validateTargetIdentifier(input.viewName, "View");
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

        const target = await resolveViewTarget(
          adapter,
          input.viewName,
          input.schema,
          { checkLiteralOnConflict: true, viewOnly: true },
        );
        const {
          rawUnquotedView,
          normalizedExplicitSchema,
          dbNames,
          dbNamesLower,
        } = target;
        let { parsed, viewName } = target;

        const schemaPrefix = parsed.schema ?? null;
        let actualViewName = parsed.table;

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
          if (input.ifExists && normalizedExplicitSchema === undefined) {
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
          const targetMaster = getMasterTableForSchema(schemaPrefix);
          checkQuery = `SELECT '${schemaPrefix.replace(/'/g, "''")}' as schema_name, name FROM ${targetMaster} WHERE type='view' AND name=? COLLATE NOCASE`;
          queryParams = [actualViewName];
        } else {
          const unionParts = dbNames.map((dbName) => {
            const master = getMasterTableForSchema(dbName);
            const label =
              dbName.toLowerCase() === "temp"
                ? "temp"
                : dbName.toLowerCase() === "main"
                  ? "main"
                  : dbName.replace(/'/g, "''");
            queryParams.push(actualViewName);
            return `SELECT '${label}' as schema_name, name FROM ${master} WHERE type='view' AND name=? COLLATE NOCASE`;
          });
          checkQuery = unionParts.join(" UNION ALL ");
        }

        const existsResult = await adapter.executeQuery(
          checkQuery,
          queryParams,
        );
        const rows = existsResult.rows ?? [];
        let viewExists = rows.length > 0;
        const rowSchema = (r: Record<string, unknown>): string =>
          typeof r["schema_name"] === "string" ? r["schema_name"] : "";
        const selectedRow =
          rows.find((r) => rowSchema(r).toLowerCase() === "temp") ??
          rows.find((r) => rowSchema(r).toLowerCase() === "main") ??
          rows[0];
        let resolvedSchema: string | null =
          schemaPrefix ??
          (viewExists && selectedRow ? rowSchema(selectedRow) || "main" : null);

        if (!viewExists && parsed.schema !== undefined) {
          if (normalizedExplicitSchema !== undefined && schemaPrefix) {
            const targetMaster = getMasterTableForSchema(schemaPrefix);
            const litRes = await adapter.executeQuery(
              `SELECT name FROM ${targetMaster} WHERE type='view' AND name=? COLLATE NOCASE`,
              [rawUnquotedView],
            );
            if ((litRes.rows?.length ?? 0) > 0) {
              actualViewName = rawUnquotedView;
              resolvedSchema = schemaPrefix;
              viewName = `${quoteSingleIdentifier(schemaPrefix)}.${quoteSingleIdentifier(rawUnquotedView)}`;
              viewExists = true;
            }
          } else if (normalizedExplicitSchema === undefined) {
            const resolvedLiteral = await resolveDottedViewInMaster(
              adapter,
              rawUnquotedView,
              dbNames,
              true,
            );
            if (resolvedLiteral) {
              parsed = resolvedLiteral;
              actualViewName = parsed.table;
              resolvedSchema = parsed.schema ?? "main";
              viewName = `${quoteSingleIdentifier(resolvedSchema)}.${quoteSingleIdentifier(actualViewName)}`;
              viewExists = true;
            }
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

        const dropTarget = resolvedSchema
          ? `${quoteSingleIdentifier(resolvedSchema)}.${quoteSingleIdentifier(actualViewName)}`
          : viewName;
        const sql = `DROP VIEW ${input.ifExists ? "IF EXISTS " : ""}${dropTarget}`;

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
