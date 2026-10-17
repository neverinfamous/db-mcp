/**
 * View Management Tools
 *
 * Create, list, and drop views.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { idempotent } from "../../../../utils/annotations.js";
import {
  quoteIdentifier,
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import {
  formatHandlerError,
  ValidationError,
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";
import {
  extractMainStatementAfterWith,
  hasBalancedParentheses,
  validateQuery,
} from "../../../query-validation.js";
import {
  CreateTableOutputSchema,
  CreateViewSchema,
} from "../../schemas/schema.js";
import {
  isSpatialiteSystemView,
  validateTargetIdentifier,
} from "./system-filters.js";
import { resolveDottedViewInMaster } from "./views-list-drop.js";

export { createGenerateSeriesTool } from "./generate-series.js";
export {
  createListViewsTool,
  createDropViewTool,
} from "./views-list-drop.js";

function stripSqlComments(sql: string): string {
  let out = "";
  let inStr = false;
  let strClose = "";
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i] ?? "";
    const next = sql[i + 1] ?? "";
    if (inStr) {
      out += c;
      if (c === strClose) {
        if (strClose !== "]" && next === strClose) {
          out += next;
          i++;
        } else {
          inStr = false;
        }
      }
      continue;
    }
    if (c === "'" || c === '"' || c === "`" || c === "[") {
      inStr = true;
      strClose = c === "[" ? "]" : c;
      out += c;
      continue;
    }
    if (c === "-" && next === "-") {
      while (i < sql.length && sql[i] !== "\n") i++;
      out += "\n";
      continue;
    }
    if (c === "/" && next === "*") {
      i += 2;
      while (i < sql.length && !(sql[i] === "*" && sql[i + 1] === "/")) i++;
      if (i >= sql.length) {
        throw new ValidationError(
          "Unclosed block comment in view definition",
          "VALIDATION_ERROR",
        );
      }
      i++;
      out += " ";
      continue;
    }
    out += c;
  }
  return out.trim();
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
        const input = CreateViewSchema.parse(params);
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
              `Cannot create or replace system view '${input.viewName}'`,
              "SYSTEM_VIEW_PROTECTED",
            ),
          );
        }

        if (
          input.temporary &&
          schemaPrefix &&
          schemaPrefix.toLowerCase() !== "temp"
        ) {
          return formatHandlerError(
            new ValidationError(
              "Temporary views cannot have a schema prefix other than 'temp'",
              "VALIDATION_ERROR",
            ),
          );
        }

        if (input.selectQuery.includes("\0")) {
          return formatHandlerError(
            new ValidationError(
              "View definition cannot contain null bytes",
              "VALIDATION_ERROR",
            ),
          );
        }

        // Validate that selectQuery is a SELECT, WITH ... SELECT/VALUES, or VALUES query
        const cleanedQuery = stripSqlComments(input.selectQuery);
        if (!hasBalancedParentheses(cleanedQuery)) {
          return formatHandlerError(
            new ValidationError(
              "Unbalanced parentheses or quotes in view definition",
              "VALIDATION_ERROR",
            ),
          );
        }
        const effectiveStmt = /^WITH\b/i.test(cleanedQuery)
          ? extractMainStatementAfterWith(cleanedQuery)
          : cleanedQuery;
        const isValid =
          effectiveStmt !== null &&
          /^(?:SELECT(?:\s+\S|\s*[*('"[`])|VALUES\s*\()/i.test(effectiveStmt);
        if (!isValid) {
          return formatHandlerError(
            new ValidationError(
              "View definition must be a SELECT, WITH, or VALUES query",
              "VALIDATION_ERROR",
            ),
          );
        }

        if (input.replace && input.ifNotExists) {
          return formatHandlerError(
            new ValidationError(
              "Cannot use both 'replace' and 'ifNotExists' flags together",
              "VALIDATION_ERROR",
            ),
          );
        }

        if (
          schemaPrefix &&
          !dbNamesLower.includes(schemaPrefix.toLowerCase())
        ) {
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

        const targetDb = schemaPrefix
          ? schemaPrefix
          : input.temporary
            ? "temp"
            : "main";
        const targetDbLower = targetDb.toLowerCase();
        const targetMaster =
          targetDbLower === "temp"
            ? "sqlite_temp_master"
            : targetDbLower === "main"
              ? "sqlite_master"
              : `${quoteSingleIdentifier(targetDb)}.sqlite_master`;

        let viewExisted = false;
        try {
          const existsRes = await adapter.executeQuery(
            `SELECT type FROM ${targetMaster} WHERE type IN ('table', 'view') AND name = ? COLLATE NOCASE`,
            [actualViewName],
          );
          const existingType = existsRes.rows?.[0]?.["type"];
          if (existingType === "table") {
            return formatHandlerError(
              new ResourceNotFoundError(
                `table "${actualViewName}" already exists`,
                "TABLE_ALREADY_EXISTS",
                {
                  suggestion:
                    "Cannot create or replace a view because a table with that name already exists.",
                  resourceType: "table",
                  resourceName: actualViewName,
                },
              ),
            );
          }
          if (existingType === "view" && input.ifNotExists) {
            viewExisted = true;
          }
        } catch {
          // ignore
        }

        const tempKeyword = input.temporary ? "TEMP " : "";
        const sql = `CREATE ${tempKeyword}VIEW ${input.ifNotExists && !input.replace ? "IF NOT EXISTS " : ""}${viewName} AS ${input.selectQuery}`;

        // Validate the query to prevent stacked queries (SQL injection) BEFORE executing any side-effects like dropping views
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
          const checkQuery = `SELECT '${targetDb.replace(/'/g, "''")}' as db, sql FROM ${targetMaster} WHERE type='view' AND name=? COLLATE NOCASE`;
          const queryParams = [actualViewName];

          const res = await adapter.executeQuery(checkQuery, queryParams);
          if (
            res.rows &&
            res.rows.length > 0 &&
            typeof res.rows[0]?.["sql"] === "string"
          ) {
            const dbName = String(res.rows[0]["db"]);
            const dbNameLower = dbName.toLowerCase();
            let sqlToRestore = res.rows[0]["sql"];

            if (
              dbNameLower === "temp" &&
              !/CREATE\s+TEMP(?:ORARY)?\s+VIEW/i.test(sqlToRestore)
            ) {
              sqlToRestore = sqlToRestore.replace(
                /CREATE\s+VIEW/i,
                "CREATE TEMP VIEW",
              );
            } else if (dbNameLower !== "main" && dbNameLower !== "temp") {
              const escapedDb = dbName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
              const schemaPrefixPattern = new RegExp(
                `CREATE\\s+VIEW\\s+(?:["'\`\\[]?${escapedDb}["'\`\\]]?\\.)?`,
                "i",
              );
              sqlToRestore = sqlToRestore.replace(
                schemaPrefixPattern,
                () => `CREATE VIEW ${quoteSingleIdentifier(dbName)}.`,
              );
            }
            originalSql = sqlToRestore;

            // Backup triggers since DROP VIEW will cascade delete them
            const triggerQuery = `SELECT sql FROM ${targetMaster} WHERE type='trigger' AND tbl_name=? COLLATE NOCASE`;
            const triggerParams = [actualViewName];

            const triggerRes = await adapter.executeQuery(
              triggerQuery,
              triggerParams,
            );
            if (triggerRes.rows) {
              originalTriggers = triggerRes.rows
                .map((r) => r["sql"])
                .filter(
                  (s): s is string =>
                    typeof s === "string" && s.trim().length > 0,
                )
                .map((s) => {
                  if (dbNameLower !== "main" && dbNameLower !== "temp") {
                    const escapedDb = dbName.replace(
                      /[.*+?^${}()|[\]\\]/g,
                      "\\$&",
                    );
                    const triggerPrefixPattern = new RegExp(
                      `CREATE\\s+TRIGGER\\s+(?:["'\`\\[]?${escapedDb}["'\`\\]]?\\.)?`,
                      "i",
                    );
                    return s.replace(
                      triggerPrefixPattern,
                      () => `CREATE TRIGGER ${quoteSingleIdentifier(dbName)}.`,
                    );
                  }
                  return s;
                });
            }

            // If the target is not temp, we must also backup temp triggers that belong to this view
            if (targetDbLower !== "temp") {
              const tempTriggerQuery = `SELECT sql FROM sqlite_temp_master WHERE type='trigger' AND tbl_name=? COLLATE NOCASE`;
              const tempTriggerRes = await adapter.executeQuery(
                tempTriggerQuery,
                triggerParams,
              );
              if (tempTriggerRes.rows) {
                const tempTriggers = tempTriggerRes.rows
                  .map((r) => r["sql"])
                  .filter(
                    (s): s is string =>
                      typeof s === "string" && s.trim().length > 0,
                  )
                  .map((s) =>
                    !/CREATE\s+TEMP(?:ORARY)?\s+TRIGGER/i.test(s)
                      ? s.replace(/CREATE\s+TRIGGER/i, "CREATE TEMP TRIGGER")
                      : s,
                  );
                originalTriggers.push(...tempTriggers);
              }
            }

            const dropTarget = schemaPrefix
              ? viewName
              : input.temporary
                ? `"temp".${viewName}`
                : `"main".${viewName}`;
            await adapter.executeQuery(`DROP VIEW IF EXISTS ${dropTarget}`);
            didDrop = true;
          } else {
            const dropTarget = schemaPrefix
              ? viewName
              : input.temporary
                ? `"temp".${viewName}`
                : `"main".${viewName}`;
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
                try {
                  await adapter.executeQuery(triggerSql);
                } catch {
                  // Ignore individual trigger rollback failure
                }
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

