import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { admin } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import {
  buildProgressContext,
  sendProgress,
} from "../../../../utils/progress-utils.js";
import {
  formatHandlerError,
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";
import { OptimizeOutputSchema } from "../../schemas/admin.js";
import {
  OptimizeCodeModeValidationSchema,
  OptimizeSchema,
  OptimizeValidationSchema,
} from "../../schemas/admin.js";
import { rowString } from "../../../../utils/row-accessors.js";
import {
  buildAdminSchemaSearchOrder,
  checkAdminObjectExistsInDb,
  enrichAdminResourceError,
  getAttachedDatabaseNames,
  resolveAdminTarget,
  validateAdminSchemaIdentifier,
} from "./helpers.js";

/**
 * Optimize database
 */
export function createOptimizeTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_optimize",
    description: "Optimize database by reindexing and/or analyzing.",
    group: "admin",
    inputSchema: OptimizeSchema,
    outputSchema: OptimizeOutputSchema,
    requiredScopes: ["admin"],
    annotations: admin("Optimize Database"),
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      const operations: string[] = [];
      const start = Date.now();
      let resolvedTargetInput: string | undefined;

      try {
        // [INVARIANT] Gate Code Mode container/swapping/snake_case/coercion heuristics
        // behind context.isCodeMode === true so direct MCP calls validate literally.
        const input = isCodeMode
          ? OptimizeCodeModeValidationSchema.parse(params)
          : OptimizeValidationSchema.parse(params);
        let targetTable = input.table ?? input.tableName;
        const progress = buildProgressContext(context);

        const totalSteps =
          1 + (input.reindex ? 1 : 0) + (input.analyze ? 1 : 0) + 1;
        let step = 0;

        await sendProgress(
          progress,
          ++step,
          totalSteps,
          "Starting optimization...",
        );

        let targetSql = "";
        let displayTarget = targetTable;
        let resolvedSchemaOnly: string | undefined;

        if (targetTable) {
          const {
            targetSchema,
            actualTarget,
            displayTarget: resolvedDisplay,
            resolvedTargetInput: resolvedInput,
            dbNames,
          } = await resolveAdminTarget(
            adapter,
            targetTable,
            input.schema,
            isCodeMode,
          );
          displayTarget = resolvedDisplay;
          resolvedTargetInput = resolvedInput;
          if (targetSchema) {
            targetSql = ` ${quoteSingleIdentifier(targetSchema)}.${quoteSingleIdentifier(actualTarget)}`;
          } else {
            targetSql = ` ${quoteSingleIdentifier(actualTarget)}`;
          }

          if (targetSchema !== undefined) {
            const matchedDb = dbNames.find(
              (n) => n.toLowerCase() === targetSchema.toLowerCase(),
            );
            if (matchedDb === undefined) {
              throw new ResourceNotFoundError(
                `Unknown database "${targetSchema}"`,
                "DATABASE_NOT_FOUND",
                {
                  resourceType: "database",
                  resourceName: targetSchema,
                  suggestion:
                    "Database alias not found. Check if the database was attached or if the alias is correct.",
                },
              );
            }
            const exists = await checkAdminObjectExistsInDb(
              adapter,
              matchedDb,
              actualTarget,
            );
            if (!exists) {
              throw new ResourceNotFoundError(
                `Table '${displayTarget}' not found`,
                "TABLE_NOT_FOUND",
                {
                  resourceType: "table",
                  resourceName: displayTarget,
                  suggestion:
                    "Table not found. Run sqlite_list_tables to see available tables.",
                },
              );
            }
          } else {
            const searchOrder = buildAdminSchemaSearchOrder(dbNames);
            let exists = false;
            for (const schemaName of searchOrder) {
              if (
                await checkAdminObjectExistsInDb(
                  adapter,
                  schemaName,
                  actualTarget,
                )
              ) {
                exists = true;
                break;
              }
            }
            if (!exists) {
              const matchedAttachedDb =
                isCodeMode && input.schema === undefined
                  ? dbNames.find(
                      (n) =>
                        n.toLowerCase() === actualTarget.toLowerCase() &&
                        n.toLowerCase() !== "main" &&
                        n.toLowerCase() !== "temp",
                    )
                  : undefined;
              if (matchedAttachedDb !== undefined) {
                targetTable = undefined;
                resolvedSchemaOnly = matchedAttachedDb;
                displayTarget = actualTarget;
              } else {
                throw new ResourceNotFoundError(
                  `Table '${displayTarget}' not found`,
                  "TABLE_NOT_FOUND",
                  {
                    resourceType: "table",
                    resourceName: displayTarget,
                    suggestion:
                      "Table not found. Run sqlite_list_tables to see available tables.",
                  },
                );
              }
            }
          }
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
          resolvedSchemaOnly = matchedDb;
          displayTarget = requestedSchema;
        }

        if (input.reindex) {
          await sendProgress(progress, ++step, totalSteps, "Reindexing...");
          if (targetTable && displayTarget) {
            await adapter.executeQuery(`REINDEX${targetSql}`);
            operations.push(`reindexed ${displayTarget}`);
          } else if (resolvedSchemaOnly !== undefined && displayTarget) {
            const masterTable =
              resolvedSchemaOnly.toLowerCase() === "temp"
                ? "sqlite_temp_master"
                : resolvedSchemaOnly.toLowerCase() === "main"
                  ? "sqlite_master"
                  : `${quoteSingleIdentifier(resolvedSchemaOnly)}.sqlite_master`;
            const tblsRes = await adapter.executeQuery(
              `SELECT name FROM ${masterTable} WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'`,
            );
            const quotedSchema = quoteSingleIdentifier(resolvedSchemaOnly);
            for (const row of tblsRes.rows ?? []) {
              const tblName = rowString(row, "name");
              if (tblName) {
                await adapter.executeQuery(
                  `REINDEX ${quotedSchema}.${quoteSingleIdentifier(tblName)}`,
                );
              }
            }
            operations.push(`reindexed ${displayTarget}`);
          } else {
            await adapter.executeQuery("REINDEX");
            operations.push("reindexed all");
          }
        }

        if (input.analyze) {
          await sendProgress(progress, ++step, totalSteps, "Analyzing...");
          if (targetTable && displayTarget) {
            await adapter.executeQuery(`ANALYZE${targetSql}`);
            operations.push(`analyzed ${displayTarget}`);
          } else if (resolvedSchemaOnly !== undefined && displayTarget) {
            await adapter.executeQuery(
              `ANALYZE ${quoteSingleIdentifier(resolvedSchemaOnly)}`,
            );
            operations.push(`analyzed ${displayTarget}`);
          } else {
            await adapter.executeQuery("ANALYZE");
            operations.push("analyzed all");
          }
        }

        const duration = Date.now() - start;

        await sendProgress(
          progress,
          totalSteps,
          totalSteps,
          "Optimization complete",
        );

        return {
          success: true,
          message: `Optimization complete: ${operations.length > 0 ? operations.join(", ") : "no operations performed"}`,
          operations,
          durationMs: duration,
        };
      } catch (error: unknown) {
        const response = formatHandlerError(error);
        enrichAdminResourceError(response, params, resolvedTargetInput);

        return {
          ...response,
          operations,
          durationMs: Date.now() - start,
        };
      }
    },
  };
}
