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
import {
  getMasterTableForSchema,
  resolveViewTarget,
} from "./views-list-drop.js";
import {
  checkViewResolves,
  findStaleViewTriggerReference,
  stripSqlComments,
  toTriggerBackups,
  type TriggerBackup,
} from "./view-definition.js";

export { createGenerateSeriesTool } from "./generate-series.js";
export {
  createListViewsTool,
  createDropViewTool,
} from "./views-list-drop.js";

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

        const target = await resolveViewTarget(
          adapter,
          input.viewName,
          input.schema,
          {
            checkLiteralOnConflict: input.replace || input.ifNotExists,
            viewOnly: false,
          },
        );
        const {
          effectiveViewInput,
          rawUnquotedView,
          normalizedExplicitSchema,
          parsed,
          dbNamesLower,
        } = target;
        let { viewName } = target;

        if (effectiveViewInput !== input.viewName) {
          try {
            validateTargetIdentifier(effectiveViewInput, "View");
          } catch (err: unknown) {
            const truncatedName =
              effectiveViewInput.substring(0, 50) +
              (effectiveViewInput.length > 50 ? "..." : "");
            return formatHandlerError(
              new ValidationError(
                `Invalid view name '${truncatedName}': ${err instanceof Error ? err.message : String(err)}`,
              ),
            );
          }
        } else if (input.schema !== undefined) {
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

        let schemaPrefix = parsed.schema ?? null;
        let actualViewName = parsed.table;

        const unquotedRawTable = unquoteIdentifier(
          parseTableReference(rawUnquotedView).table.trim(),
        ).trim();

        // Check for SpatiaLite system views or SQLite internal views
        if (
          isSpatialiteSystemView(actualViewName) ||
          isSpatialiteSystemView(rawUnquotedView) ||
          actualViewName.toLowerCase().startsWith("sqlite_") ||
          rawUnquotedView.toLowerCase().startsWith("sqlite_") ||
          unquotedRawTable.toLowerCase().startsWith("sqlite_")
        ) {
          return formatHandlerError(
            new ValidationError(
              `Cannot create or replace system view '${effectiveViewInput}'`,
              "SYSTEM_VIEW_PROTECTED",
            ),
          );
        }

        if (
          input.temporary &&
          schemaPrefix &&
          schemaPrefix.toLowerCase() !== "temp"
        ) {
          if (
            normalizedExplicitSchema !== undefined ||
            dbNamesLower.includes(schemaPrefix.toLowerCase())
          ) {
            return formatHandlerError(
              new ValidationError(
                "Temporary views cannot have a schema prefix other than 'temp'",
                "VALIDATION_ERROR",
              ),
            );
          }
          schemaPrefix = null;
          actualViewName = rawUnquotedView;
          viewName = quoteSingleIdentifier(rawUnquotedView);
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
        const targetMaster = getMasterTableForSchema(targetDb);

        let viewExisted = false;
        try {
          let existsRes = await adapter.executeQuery(
            `SELECT type FROM ${targetMaster} WHERE type IN ('table', 'view') AND name = ? COLLATE NOCASE`,
            [actualViewName],
          );
          if (
            (existsRes.rows?.length ?? 0) === 0 &&
            parsed.schema !== undefined &&
            actualViewName !== rawUnquotedView &&
            (input.replace || input.ifNotExists)
          ) {
            const litRes = await adapter.executeQuery(
              `SELECT type FROM ${targetMaster} WHERE type IN ('table', 'view') AND name = ? COLLATE NOCASE`,
              [rawUnquotedView],
            );
            if ((litRes.rows?.length ?? 0) > 0) {
              existsRes = litRes;
              actualViewName = rawUnquotedView;
              viewName = `${quoteSingleIdentifier(targetDb)}.${quoteSingleIdentifier(rawUnquotedView)}`;
            }
          }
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
        let originalTriggers: TriggerBackup[] = [];
        let didDrop = false;
        const qualifiedTarget = schemaPrefix
          ? viewName
          : input.temporary
            ? `"temp".${viewName}`
            : `"main".${viewName}`;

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
            } else if (dbNameLower !== "temp") {
              const escapedDb = dbName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
              const schemaPrefixPattern = new RegExp(
                `CREATE\\s+VIEW\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?(?:(?:"${escapedDb}"|'${escapedDb}'|\`${escapedDb}\`|\\[${escapedDb}\\]|${escapedDb})\\.)?`,
                "i",
              );
              sqlToRestore = sqlToRestore.replace(
                schemaPrefixPattern,
                () => `CREATE VIEW ${quoteSingleIdentifier(dbName)}.`,
              );
            }
            originalSql = sqlToRestore;

            // Backup triggers since DROP VIEW will cascade delete them
            const triggerQuery = `SELECT name, sql FROM ${targetMaster} WHERE type='trigger' AND tbl_name=? COLLATE NOCASE`;
            const triggerParams = [actualViewName];

            const triggerRes = await adapter.executeQuery(
              triggerQuery,
              triggerParams,
            );
            if (triggerRes.rows) {
              originalTriggers = toTriggerBackups(triggerRes.rows).map((t) => {
                  if (dbNameLower !== "temp") {
                    const escapedDb = dbName.replace(
                      /[.*+?^${}()|[\]\\]/g,
                      "\\$&",
                    );
                    const triggerPrefixPattern = new RegExp(
                      `CREATE\\s+TRIGGER\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?(?:(?:"${escapedDb}"|'${escapedDb}'|\`${escapedDb}\`|\\[${escapedDb}\\]|${escapedDb})\\.)?`,
                      "i",
                    );
                    return {
                      name: t.name,
                      sql: t.sql.replace(
                        triggerPrefixPattern,
                        () => `CREATE TRIGGER ${quoteSingleIdentifier(dbName)}.`,
                      ),
                    };
                  }
                  return !/CREATE\s+TEMP(?:ORARY)?\s+TRIGGER/i.test(t.sql)
                    ? {
                        name: t.name,
                        sql: t.sql.replace(
                          /CREATE\s+TRIGGER/i,
                          "CREATE TEMP TRIGGER",
                        ),
                      }
                    : t;
                });
            }

            // If the target is not temp, we must also backup temp triggers that belong to this view
            // (unless temp has its own shadowing table/view with the same name)
            if (targetDbLower !== "temp") {
              const tempShadowCheck = await adapter.executeQuery(
                `SELECT 1 FROM sqlite_temp_master WHERE type IN ('table', 'view') AND name=? COLLATE NOCASE`,
                triggerParams,
              );
              if ((tempShadowCheck.rows?.length ?? 0) === 0) {
                const tempTriggerQuery = `SELECT name, sql FROM sqlite_temp_master WHERE type='trigger' AND tbl_name=? COLLATE NOCASE`;
                const tempTriggerRes = await adapter.executeQuery(
                  tempTriggerQuery,
                  triggerParams,
                );
                if (tempTriggerRes.rows) {
                  const tempTriggers = toTriggerBackups(tempTriggerRes.rows).map(
                    (t) =>
                      !/CREATE\s+TEMP(?:ORARY)?\s+TRIGGER/i.test(t.sql)
                        ? { name: t.name, sql: t.sql.replace(/CREATE\s+TRIGGER/i, "CREATE TEMP TRIGGER") }
                        : t,
                  );
                  originalTriggers.push(...tempTriggers);
                }
              }
            }

            await adapter.executeQuery(
              `DROP VIEW IF EXISTS ${qualifiedTarget}`,
            );
            didDrop = true;
          } else {
            await adapter.executeQuery(
              `DROP VIEW IF EXISTS ${qualifiedTarget}`,
            );
          }
        }
        try {
          await adapter.executeQuery(sql);

          // SQLite resolves view bodies lazily: force resolution now so a view
          // referencing missing tables/columns is never persisted.
          if (!viewExisted) {
            const resolveError = await checkViewResolves(
              adapter,
              qualifiedTarget,
            );
            if (resolveError !== null) {
              await adapter.executeQuery(
                `DROP VIEW IF EXISTS ${qualifiedTarget}`,
              );
              throw resolveError;
            }
          }

          // Restore triggers if we dropped them
          if (didDrop && originalTriggers.length > 0) {
            // INSTEAD OF triggers whose NEW/OLD references no longer exist on the
            // replacement view would be restored silently and fail on every later
            // write — reject the replacement and roll back instead.
            const staleError = await findStaleViewTriggerReference(
              adapter,
              targetDb,
              actualViewName,
              originalTriggers,
            );
            if (staleError !== null) {
              await adapter.executeQuery(
                `DROP VIEW IF EXISTS ${qualifiedTarget}`,
              );
              throw staleError;
            }
            for (const trigger of originalTriggers) {
              try {
                await adapter.executeQuery(trigger.sql);
              } catch {
                // Ignore trigger restoration errors in case schema changed incompatibly
              }
            }
          }
        } catch (error: unknown) {
          if (didDrop && originalSql) {
            try {
              await adapter.executeQuery(originalSql);
              for (const trigger of originalTriggers) {
                try {
                  await adapter.executeQuery(trigger.sql);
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
            ? `View '${effectiveViewInput}' already exists (no changes made)`
            : `View '${effectiveViewInput}' created`,
          sql,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

