import {
  CreateTableOutputSchema,
  DropTableOutputSchema,
} from "../../schemas/schema.js";
/**
 * View Management Tools
 *
 * Create, list, and drop views; generate series.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import {
  readOnly,
  idempotent,
  destructive,
} from "../../../../utils/annotations.js";
import { quoteIdentifier, parseTableReference } from "../../../../utils/index.js";
import { formatHandlerError, ValidationError, ResourceNotFoundError } from "../../../../utils/errors/index.js";
import { resolveAliases } from "../../types.js";
import {
  GenerateSeriesOutputSchema,
  ListViewsOutputSchema,
} from "../../schemas/schema.js";
import { isSpatialiteSystemView } from "./system-filters.js";
import {
  GenerateSeriesSchema,
  CreateViewSchema,
  ListViewsSchema,
  DropViewSchema,
} from "../../schemas/schema.js";

export function createGenerateSeriesTool(
  _adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_generate_series",
    description:
      "Generate a series of numbers using generate_series() virtual table.",
    group: "schema",
    inputSchema: GenerateSeriesSchema,
    outputSchema: GenerateSeriesOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Generate Series"),
    handler: (params: unknown, _context: RequestContext) => {
      let input;

      try {
        input = GenerateSeriesSchema.parse(params);
      } catch (error: unknown) {
        return Promise.resolve({
          ...formatHandlerError(error),
          count: 0,
          values: [],
        });
      }

      // Generate in JS - better-sqlite3 doesn't include SQLITE_ENABLE_SERIES
      const values: number[] = [];
      const limit = Math.min(input.limit ?? 100, 1000);
      const isFloat = !Number.isInteger(input.start) || !Number.isInteger(input.stop) || !Number.isInteger(input.step);
      const epsilon = isFloat ? Math.abs(input.step) * 1e-9 : 0;
      
      // Precision check to prevent infinite loops
      if (isFloat && (input.start + input.step === input.start)) {
        return Promise.resolve({
          ...formatHandlerError(new ValidationError("Step is too small for float precision at start value", "VALIDATION_ERROR")),
          count: 0,
          values: [],
        });
      }

      for (
        let i = input.start;
        input.step > 0 ? i <= input.stop + epsilon : i >= input.stop - epsilon;
        i += input.step
      ) {
        values.push(isFloat ? parseFloat(i.toPrecision(12)) : i);
        if (values.length >= limit) break; // Safety limit
        
        // Dynamic precision check
        if (isFloat && i + input.step === i) {
          break; // Avoid infinite loop if precision limits are reached mid-series
        }
      }

      return Promise.resolve({
        success: true,
        count: values.length,
        values,
      });
    },
  };
}

/**
 * Create a view
 */
export function createCreateViewTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_create_view",
    description: "Create a view based on a SELECT query.",
    group: "schema",
    inputSchema: CreateViewSchema,
    outputSchema: CreateTableOutputSchema,
    requiredScopes: ["write"],
    annotations: idempotent("Create View"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = CreateViewSchema.parse(
          resolveAliases(params, {
            view: "viewName",
            name: "viewName",
            tableName: "viewName",
            query: "selectQuery",
            sql: "selectQuery",
            select: "selectQuery",
          }),
        );
        //       const queryParams: unknown[] = [];

        // Validate and quote view name
        let viewName: string;
        try {
          viewName = quoteIdentifier(input.viewName);
        } catch (err: unknown) {
          const truncatedName =
            input.viewName.substring(0, 50) +
            (input.viewName.length > 50 ? "..." : "");
          return {
            ...formatHandlerError(
              new ValidationError(
                `Invalid view name '${truncatedName}': ${err instanceof Error ? err.message : String(err)}`,
              ),
            ),
            message: "",
            sql: "",
          };
        }

        const parsed = parseTableReference(input.viewName);
        let schemaPrefix = parsed.schema ?? null;
        let actualViewName = parsed.table;

        const unquote = (name: string): string => {
          if (
            (name.startsWith('"') && name.endsWith('"')) ||
            (name.startsWith('[') && name.endsWith(']')) ||
            (name.startsWith('`') && name.endsWith('`')) ||
            (name.startsWith("'") && name.endsWith("'"))
          ) {
            return name.slice(1, -1).replace(/""/g, '"').replace(/\]\]/g, ']').replace(/``/g, '`').replace(/''/g, "'");
          }
          return name;
        };

        actualViewName = unquote(actualViewName);
        if (schemaPrefix) {
          schemaPrefix = unquote(schemaPrefix);
        }

        // Check for SpatiaLite system views
        if (isSpatialiteSystemView(actualViewName)) {
          return {
            ...formatHandlerError(
              new ValidationError(
                `Cannot create or replace SpatiaLite system view '${input.viewName}'`,
                "SYSTEM_VIEW_PROTECTED",
              ),
            ),
            message: "",
            sql: "",
          };
        }

        // Basic validation that it's a SELECT, WITH, or VALUES, ignoring leading comments
        const isValid = /^\s*(?:(?:--[^\n]*\n|\/\*[\s\S]*?\*\/)\s*)*(?:SELECT|WITH|VALUES)\b/i.test(input.selectQuery);
        if (!isValid) {
          return {
            ...formatHandlerError(
              new ValidationError(
                "View definition must be a SELECT, WITH, or VALUES query",
                "VALIDATION_ERROR"
              )
            ),
            message: "",
            sql: "",
          };
        }

        let originalSql: string | null = null;
        let originalTriggers: string[] = [];
        let didDrop = false;

        // SQLite doesn't support CREATE OR REPLACE VIEW
        // Use DROP IF EXISTS + CREATE VIEW pattern instead
        if (input.replace) {
          let checkQuery = "";
          let queryParams: unknown[] = [];

          if (schemaPrefix) {
            checkQuery = `SELECT '${schemaPrefix}' as db, sql FROM ${quoteIdentifier(schemaPrefix)}.sqlite_master WHERE type='view' AND name=? COLLATE NOCASE`;
            queryParams = [actualViewName];
          } else {
            const dbListRes = await adapter.executeReadQuery("PRAGMA database_list");
            const dbNames = dbListRes.rows?.map(r => String(r["name"])) ?? ["main", "temp"];
            
            const unionParts = [];
              for (const dbName of dbNames) {
                if (dbName === "temp") {
                  unionParts.push(`SELECT 'temp' as db, sql FROM sqlite_temp_master WHERE type='view' AND name=? COLLATE NOCASE`);
                } else if (dbName === "main") {
                  unionParts.push(`SELECT 'main' as db, sql FROM sqlite_master WHERE type='view' AND name=? COLLATE NOCASE`);
                } else {
                  unionParts.push(`SELECT '${dbName.replace(/'/g, "''")}' as db, sql FROM ${quoteIdentifier(dbName)}.sqlite_master WHERE type='view' AND name=? COLLATE NOCASE`);
                }
                queryParams.push(actualViewName);
              }
            checkQuery = unionParts.join(" UNION ALL ");
          }

          const res = await adapter.executeReadQuery(checkQuery, queryParams);
          if (res.rows && res.rows.length > 0 && typeof res.rows[0]?.["sql"] === "string") {
            const dbName = res.rows[0]["db"];
            let sqlToRestore = res.rows[0]["sql"];
            
            if (dbName === 'temp' && !/CREATE\s+TEMP(?:ORARY)?\s+VIEW/i.test(sqlToRestore)) {
              sqlToRestore = sqlToRestore.replace(/CREATE\s+VIEW/i, 'CREATE TEMP VIEW');
            }
            originalSql = sqlToRestore;

            // Backup triggers since DROP VIEW will cascade delete them
            let triggerQuery = "";
            let triggerParams: unknown[] = [];

            if (schemaPrefix) {
              triggerQuery = `SELECT sql FROM ${quoteIdentifier(schemaPrefix)}.sqlite_master WHERE type='trigger' AND tbl_name=? COLLATE NOCASE`;
              triggerParams = [actualViewName];
            } else {
              const dbListRes = await adapter.executeReadQuery("PRAGMA database_list");
              const dbNames = dbListRes.rows?.map(r => String(r["name"])) ?? ["main", "temp"];
              
              const unionParts = [];
              for (const dbName of dbNames) {
                if (dbName === "temp") {
                  unionParts.push(`SELECT sql FROM sqlite_temp_master WHERE type='trigger' AND tbl_name=? COLLATE NOCASE`);
                } else if (dbName === "main") {
                  unionParts.push(`SELECT sql FROM sqlite_master WHERE type='trigger' AND tbl_name=? COLLATE NOCASE`);
                } else {
                  unionParts.push(`SELECT sql FROM ${quoteIdentifier(dbName)}.sqlite_master WHERE type='trigger' AND tbl_name=? COLLATE NOCASE`);
                }
                triggerParams.push(actualViewName);
              }
              triggerQuery = unionParts.join(" UNION ALL ");
            }

            const triggerRes = await adapter.executeReadQuery(triggerQuery, triggerParams);
            if (triggerRes.rows) {
              originalTriggers = triggerRes.rows
                .map((r) => r["sql"])
                .filter((s): s is string => typeof s === "string" && s.trim().length > 0);
            }

            await adapter.executeQuery(`DROP VIEW IF EXISTS ${viewName}`);
            didDrop = true;
          } else {
            // Even if we couldn't fetch it, try to drop it just in case
            await adapter.executeQuery(`DROP VIEW IF EXISTS ${viewName}`);
          }
        }
        const tempKeyword = input.temporary ? "TEMP " : "";
        const sql = `CREATE ${tempKeyword}VIEW ${input.ifNotExists && !input.replace ? "IF NOT EXISTS " : ""}${viewName} AS ${input.selectQuery}`;

        try {
          await adapter.executeQuery(sql);
          
          // Restore triggers if we dropped them
          if (didDrop && originalTriggers.length > 0) {
            for (const triggerSql of originalTriggers) {
              try {
                await adapter.executeQuery(triggerSql);
              } catch {
                // Ignore trigger restoration errors in case schema changed incompatibly
              }
            }
          }
        } catch (error: unknown) {
          if (didDrop && originalSql) {
            try {
              await adapter.executeQuery(originalSql);
              for (const triggerSql of originalTriggers) {
                await adapter.executeQuery(triggerSql);
              }
            } catch {
              // Ignore rollback errors, we want to throw the original error
            }
          }
          throw error;
        }

        return {
          success: true,
          message: `View '${input.viewName}' created`,
          sql,
        };
      } catch (error: unknown) {
        return {
          ...formatHandlerError(error),
          message: "",
          sql: "",
        };
      }
    },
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
          }),
        );
        const queryParams: unknown[] = [];

        const dbListRes = await adapter.executeReadQuery("PRAGMA database_list");
        const dbNames = dbListRes.rows?.map(r => String(r["name"])) ?? ["main", "temp"];

        const unionParts = [];
        for (const dbName of dbNames) {
          if (dbName === "temp") {
            unionParts.push(`SELECT 'temp' as schema_name, name, sql FROM sqlite_temp_master WHERE type = 'view'`);
          } else if (dbName === "main") {
            unionParts.push(`SELECT 'main' as schema_name, name, sql FROM sqlite_master WHERE type = 'view'`);
          } else {
            unionParts.push(`SELECT '${dbName.replace(/'/g, "''")}' as schema_name, name, sql FROM ${quoteIdentifier(dbName)}.sqlite_master WHERE type = 'view'`);
          }
        }

        let sql = `SELECT schema_name, name, sql FROM (\n  ${unionParts.join("\n  UNION ALL\n  ")}\n)`;
        
        if (input.pattern !== undefined) {
          sql += ` WHERE (CASE WHEN schema_name = 'main' THEN name ELSE schema_name || '.' || name END) LIKE ?`;
          queryParams.push(input.pattern);
        }
        sql += ` ORDER BY schema_name, name`;

        const result = await adapter.executeReadQuery(sql, queryParams);

        const rows = result.rows ?? [];
        const n = rows.length;
        let views: { name: string; sql: string | null }[] = [];
        for (let i = 0; i < n; i++) {
          const row = rows[i];
          if (row) {
            const schemaName = typeof row["schema_name"] === "string" ? row["schema_name"] : "main";
            const rawName = typeof row["name"] === "string" ? row["name"] : "";
            views.push({
              name: schemaName === "main" ? rawName : `${schemaName}.${rawName}`,
              sql: typeof row["sql"] === "string" ? row["sql"] : null,
            });
          }
        }

        // Filter out SpatiaLite system views if requested (default: true)
        if (input.excludeSystemViews) {
          views = views.filter((v) => !isSpatialiteSystemView(v.name));
        }

        return {
          success: true,
          count: views.length,
          views,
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
        const input = DropViewSchema.parse(
          resolveAliases(params, {
            view: "viewName",
            name: "viewName",
            tableName: "viewName",
          }),
        );

        // Validate and quote view name
        let viewName: string;
        try {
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

        const parsed = parseTableReference(input.viewName);
        let schemaPrefix = parsed.schema ?? null;
        let actualViewName = parsed.table;

        const unquote = (name: string): string => {
          if (
            (name.startsWith('"') && name.endsWith('"')) ||
            (name.startsWith('[') && name.endsWith(']')) ||
            (name.startsWith('`') && name.endsWith('`')) ||
            (name.startsWith("'") && name.endsWith("'"))
          ) {
            return name.slice(1, -1).replace(/""/g, '"').replace(/\]\]/g, ']').replace(/``/g, '`').replace(/''/g, "'");
          }
          return name;
        };

        actualViewName = unquote(actualViewName);
        if (schemaPrefix) {
          schemaPrefix = unquote(schemaPrefix);
        }

        // Check for SpatiaLite system views or SQLite internal views
        if (
          isSpatialiteSystemView(actualViewName) ||
          actualViewName.toLowerCase().startsWith("sqlite_")
        ) {
          return formatHandlerError(
            new ValidationError(
              `Cannot drop system view '${input.viewName}'`,
              "SYSTEM_VIEW_PROTECTED",
            ),
          );
        }

        // Check if the view exists before dropping (including temporary views)
        let checkQuery = "";
        let queryParams: unknown[] = [];

        if (schemaPrefix) {
          checkQuery = `SELECT name FROM ${quoteIdentifier(schemaPrefix)}.sqlite_master WHERE type='view' AND name=? COLLATE NOCASE`;
          queryParams = [actualViewName];
        } else {
          const dbListRes = await adapter.executeReadQuery("PRAGMA database_list");
          const dbNames = dbListRes.rows?.map(r => String(r["name"])) ?? ["main", "temp"];
          
          const unionParts = [];
          for (const dbName of dbNames) {
            if (dbName === "temp") {
              unionParts.push(`SELECT name FROM sqlite_temp_master WHERE type='view' AND name=? COLLATE NOCASE`);
            } else if (dbName === "main") {
              unionParts.push(`SELECT name FROM sqlite_master WHERE type='view' AND name=? COLLATE NOCASE`);
            } else {
              unionParts.push(`SELECT name FROM ${quoteIdentifier(dbName)}.sqlite_master WHERE type='view' AND name=? COLLATE NOCASE`);
            }
            queryParams.push(actualViewName);
          }
          checkQuery = unionParts.join(" UNION ALL ");
        }

        const existsResult = await adapter.executeReadQuery(checkQuery, queryParams);
        const viewExists = (existsResult.rows?.length ?? 0) > 0;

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

        const sql = `DROP VIEW ${viewName}`;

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
