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
import { readOnly, idempotent, destructive } from "../../../../utils/annotations.js";
import { quoteIdentifier, parseTableReference, quoteSingleIdentifier, needsQuoting } from "../../../../utils/identifiers.js";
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
      if (input.start + input.step === input.start) {
        return Promise.resolve({
          ...formatHandlerError(new ValidationError("Step is too small for precision at start value", "VALIDATION_ERROR")),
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
        if (i + input.step === i) {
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
    requiredScopes: ["admin"],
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
            temp: "temporary",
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
          return formatHandlerError(
              new ValidationError(
                `Invalid view name '${truncatedName}': ${err instanceof Error ? err.message : String(err)}`,
              ),
            );
        }

        const parsed = parseTableReference(input.viewName);
        const schemaPrefix = parsed.schema ?? null;
        const actualViewName = parsed.table;

        // Check for SpatiaLite system views or SQLite internal views
        if (
          isSpatialiteSystemView(actualViewName) ||
          actualViewName.toLowerCase().startsWith("sqlite_")
        ) {
          return formatHandlerError(
              new ValidationError(
                `Cannot create or replace system view '${input.viewName}'`,
                "SYSTEM_VIEW_PROTECTED",
              ),
            );
        }

        if (input.temporary && schemaPrefix && schemaPrefix.toLowerCase() !== "temp") {
          return formatHandlerError(
              new ValidationError(
                "Temporary views cannot have a schema prefix other than 'temp'",
                "VALIDATION_ERROR"
              )
            );
        }

        // Basic validation that it's a SELECT, WITH, or VALUES, ignoring leading comments
        const isValid = /^\s*(?:(?:--[^\n]*\n|\/\*[\s\S]*?\*\/)\s*)*(?:SELECT|WITH|VALUES)\b/i.test(input.selectQuery);
        if (!isValid) {
          return formatHandlerError(
              new ValidationError(
                "View definition must be a SELECT, WITH, or VALUES query",
                "VALIDATION_ERROR"
              )
            );
        }

        if (input.replace && input.ifNotExists) {
          return formatHandlerError(
              new ValidationError(
                "Cannot use both 'replace' and 'ifNotExists' flags together",
                "VALIDATION_ERROR"
              )
            );
        }

        if (schemaPrefix) {
          const dbListRes = await adapter.executeQuery("PRAGMA database_list");
          const dbNames = dbListRes.rows?.map((r) => String(r["name"]).toLowerCase()) ?? ["main", "temp"];
          if (!dbNames.includes(schemaPrefix.toLowerCase())) {
            return formatHandlerError(
                new ResourceNotFoundError(
                  `unknown database "${schemaPrefix}"`,
                  "DATABASE_NOT_FOUND",
                  {
                    resourceType: "database",
                    resourceName: schemaPrefix,
                    suggestion: "Database alias not found. Check if the database was attached.",
                  }
                )
              );
          }
        }

        let viewExisted = false;
        if (input.ifNotExists) {
          const targetDb = schemaPrefix ? schemaPrefix : (input.temporary ? "temp" : "main");
          const targetMaster = targetDb.toLowerCase() === "temp" ? "sqlite_temp_master" : (targetDb.toLowerCase() === "main" ? "sqlite_master" : `${quoteIdentifier(targetDb)}.sqlite_master`);
          try {
            const existsRes = await adapter.executeQuery(
              `SELECT 1 FROM ${targetMaster} WHERE type='view' AND name=? COLLATE NOCASE`,
              [actualViewName],
            );
            if ((existsRes.rows?.length ?? 0) > 0) {
              viewExisted = true;
            }
          } catch {
            // ignore
          }
        }

        const tempKeyword = input.temporary ? "TEMP " : "";
        const sql = `CREATE ${tempKeyword}VIEW ${input.ifNotExists && !input.replace ? "IF NOT EXISTS " : ""}${viewName} AS ${input.selectQuery}`;

        // Validate the query to prevent stacked queries (SQL injection) BEFORE executing any side-effects like dropping views
        const { validateQuery } = await import("../../../query-validation.js");
        try {
          validateQuery(sql, false);
        } catch (error: unknown) {
          return formatHandlerError(error);
        }

        let originalSql: string | null = null;
        let originalTriggers: string[] = [];
        let didDrop = false;

        // SQLite doesn't support CREATE OR REPLACE VIEW
        // Use DROP IF EXISTS + CREATE VIEW pattern instead
        if (input.replace) {
          const targetDb = schemaPrefix ? schemaPrefix : (input.temporary ? "temp" : "main");
          const targetMaster = targetDb === "temp" ? "sqlite_temp_master" : (targetDb === "main" ? "sqlite_master" : `${quoteIdentifier(targetDb)}.sqlite_master`);
          
          const checkQuery = `SELECT '${targetDb.replace(/'/g, "''")}' as db, sql FROM ${targetMaster} WHERE type='view' AND name=? COLLATE NOCASE`;
          const queryParams = [actualViewName];

          const res = await adapter.executeQuery(checkQuery, queryParams);
          if (res.rows && res.rows.length > 0 && typeof res.rows[0]?.["sql"] === "string") {
            const dbName = String(res.rows[0]["db"]);
            let sqlToRestore = res.rows[0]["sql"];
            
            if (dbName === 'temp' && !/CREATE\s+TEMP(?:ORARY)?\s+VIEW/i.test(sqlToRestore)) {
              sqlToRestore = sqlToRestore.replace(/CREATE\s+VIEW/i, 'CREATE TEMP VIEW');
            } else if (dbName !== 'main' && dbName !== 'temp') {
              const schemaPrefixPattern = new RegExp(`CREATE\\s+VIEW\\s+(?:["'\`\\[]?${dbName}["'\`\\]]?\\.)?`, 'i');
              sqlToRestore = sqlToRestore.replace(schemaPrefixPattern, `CREATE VIEW ${quoteIdentifier(dbName)}.`);
            }
            originalSql = sqlToRestore;

            // Backup triggers since DROP VIEW will cascade delete them
            // Triggers can be in the target database
            const triggerQuery = `SELECT sql FROM ${targetMaster} WHERE type='trigger' AND tbl_name=? COLLATE NOCASE`;
            const triggerParams = [actualViewName];

            const triggerRes = await adapter.executeQuery(triggerQuery, triggerParams);
            if (triggerRes.rows) {
              originalTriggers = triggerRes.rows
                .map((r) => r["sql"])
                .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
                .map((s) => {
                  if (dbName !== 'main' && dbName !== 'temp') {
                    const triggerPrefixPattern = new RegExp(`CREATE\\s+TRIGGER\\s+(?:["'\`\\[]?${dbName}["'\`\\]]?\\.)?`, 'i');
                    return s.replace(triggerPrefixPattern, `CREATE TRIGGER ${quoteIdentifier(dbName)}.`);
                  }
                  return s;
                });
            }

            // If the target is not temp, we must also backup temp triggers that belong to this view
            if (targetDb !== "temp") {
              const tempTriggerQuery = `SELECT sql FROM sqlite_temp_master WHERE type='trigger' AND tbl_name=? COLLATE NOCASE`;
              const tempTriggerRes = await adapter.executeQuery(tempTriggerQuery, triggerParams);
              if (tempTriggerRes.rows) {
                const tempTriggers = tempTriggerRes.rows
                  .map((r) => r["sql"])
                  .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
                  .map((s) => !/CREATE\s+TEMP(?:ORARY)?\s+TRIGGER/i.test(s) ? s.replace(/CREATE\s+TRIGGER/i, `CREATE TEMP TRIGGER`) : s);
                originalTriggers.push(...tempTriggers);
              }
            }

            const dropTarget = schemaPrefix ? viewName : (input.temporary ? `"temp".${viewName}` : `"main".${viewName}`);
            await adapter.executeQuery(`DROP VIEW IF EXISTS ${dropTarget}`);
            didDrop = true;
          } else {
            // Even if we couldn't fetch it, try to drop it just in case from the target schema
            const dropTarget = schemaPrefix ? viewName : (input.temporary ? `"temp".${viewName}` : `"main".${viewName}`);
            await adapter.executeQuery(`DROP VIEW IF EXISTS ${dropTarget}`);
          }
        }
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
          message: viewExisted
            ? `View '${input.viewName}' already exists (no changes made)`
            : `View '${input.viewName}' created`,
          sql,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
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

        const dbListRes = await adapter.executeQuery("PRAGMA database_list");
        const dbNames = dbListRes.rows?.map(r => String(r["name"])) ?? ["main", "temp"];
        if (!dbNames.includes("temp")) {
          dbNames.push("temp");
        }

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

        const sql = `SELECT schema_name, name, sql FROM (\n  ${unionParts.join("\n  UNION ALL\n  ")}\n) ORDER BY schema_name, name`;
        
        const result = await adapter.executeQuery(sql, queryParams);

        const rows = result.rows ?? [];
        const n = rows.length;
        let views: { name: string; sql: string | null; _raw: string; _bareName: string }[] = [];
        for (let i = 0; i < n; i++) {
          const row = rows[i];
          if (row) {
            const schemaName = typeof row["schema_name"] === "string" ? row["schema_name"] : "main";
            const rawName = typeof row["name"] === "string" ? row["name"] : "";
            
            const formattedSchema = (schemaName.includes('.') || needsQuoting(schemaName)) ? quoteSingleIdentifier(schemaName) : schemaName;
            const formattedName = (rawName.includes('.') || needsQuoting(rawName)) ? quoteSingleIdentifier(rawName) : rawName;

            views.push({
              name: schemaName === "main" ? formattedName : `${formattedSchema}.${formattedName}`,
              sql: typeof row["sql"] === "string" ? row["sql"] : null,
              _raw: schemaName === "main" ? rawName : `${schemaName}.${rawName}`,
              _bareName: rawName,
            });
          }
        }

        // Filter out system views if requested (default: true)
        if (input.excludeSystemViews) {
          views = views.filter(
            (v) =>
              !v._bareName.toLowerCase().startsWith("sqlite_") &&
              !isSpatialiteSystemView(v.name),
          );
        }

        if (input.pattern) {
          if (input.pattern.includes("%") || input.pattern.includes("_")) {
            const regexStr = "^" + input.pattern
              .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
              .replace(/%/g, '[\\s\\S]*')
              .replace(/_/g, '[\\s\\S]') + "$";
            const regex = new RegExp(regexStr, "i");
            views = views.filter((v) => regex.test(v.name) || regex.test(v._raw) || regex.test(v._bareName));
          } else {
            const term = input.pattern.toLowerCase();
            views = views.filter((v) => v.name.toLowerCase() === term || v._raw.toLowerCase() === term || v._bareName.toLowerCase() === term);
          }
        }

        const totalCount = views.length;
        const offset = input.offset ?? 0;
        const limit = input.limit ?? 100;
        views = views.slice(offset, offset + limit);

        return {
          success: true,
          count: totalCount,
          views: views.map(({ _raw, _bareName, ...rest }) => rest),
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
        const schemaPrefix = parsed.schema ?? null;
        const actualViewName = parsed.table;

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

        const dbListRes = await adapter.executeQuery("PRAGMA database_list");
        const dbNames = dbListRes.rows?.map(r => String(r["name"])) ?? ["main", "temp"];
        if (!dbNames.includes("temp")) {
          dbNames.push("temp");
        }
        const dbNamesLower = dbNames.map(n => n.toLowerCase());

        if (schemaPrefix && !dbNamesLower.includes(schemaPrefix.toLowerCase())) {
          return formatHandlerError(
            new ResourceNotFoundError(
              `unknown database "${schemaPrefix}"`,
              "DATABASE_NOT_FOUND",
              {
                resourceType: "database",
                resourceName: schemaPrefix,
                suggestion: "Database alias not found. Check if the database was attached.",
              }
            )
          );
        }

        if (schemaPrefix) {
          checkQuery = `SELECT name FROM ${quoteIdentifier(schemaPrefix)}.sqlite_master WHERE type='view' AND name=? COLLATE NOCASE`;
          queryParams = [actualViewName];
        } else {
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

        const existsResult = await adapter.executeQuery(checkQuery, queryParams);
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
