/**
 * List and Drop View Tools
 *
 * `createListViewsTool` lives in `views-list.ts` and is re-exported here
 * for backwards-compatible imports.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { destructive } from "../../../../utils/annotations.js";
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
  DropViewOutputSchema,
  DropViewSchema,
  DropViewValidationSchema,
  DropViewCodeModeValidationSchema,
} from "../../schemas/schema.js";
import {
  isEntirelyQuotedIdentifier,
  isSpatialiteSystemView,
  validateTargetIdentifier,
} from "./system-filters.js";
import {
  getMasterTableForSchema,
  getAttachedDatabaseNames,
  resolveDottedViewInMaster,
  resolveViewTarget,
} from "./view-helpers.js";
import {
  findDependentViewCandidates,
  probeBrokenViews,
} from "./view-dependents.js";

export { createListViewsTool } from "./views-list.js";
export {
  getMasterTableForSchema,
  getAttachedDatabaseNames,
  resolveDottedViewInMaster,
  resolveViewTarget,
};

function tableCollisionError(
  effectiveViewInput: string,
): ReturnType<typeof formatHandlerError> {
  return formatHandlerError(
    new ResourceNotFoundError(
      `use DROP TABLE to delete table '${effectiveViewInput}'`,
      "TABLE_ALREADY_EXISTS",
      {
        suggestion:
          "Cannot drop a table with sqlite_drop_view. Use sqlite_drop_table instead.",
        resourceType: "table",
        resourceName: effectiveViewInput,
      },
    ),
  );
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
    outputSchema: DropViewOutputSchema,
    requiredScopes: ["admin"],
    annotations: destructive("Drop View"),
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      try {
        // [INVARIANT] Gate Code Mode positional/container/swapping/snake_case/coercion
        // heuristics behind context.isCodeMode === true so direct MCP calls validate literally.
        const input = isCodeMode
          ? DropViewCodeModeValidationSchema.parse(params)
          : DropViewValidationSchema.parse(params);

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
          { checkLiteralOnConflict: true, viewOnly: true, isCodeMode },
        );
        const {
          effectiveViewInput,
          rawUnquotedView,
          normalizedExplicitSchema,
          dbNames,
          dbNamesLower,
        } = target;
        let { parsed, viewName } = target;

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

        const schemaPrefix = parsed.schema ?? null;
        let actualViewName = parsed.table;

        const unquotedRawTable = unquoteIdentifier(
          parseTableReference(rawUnquotedView).table.trim(),
        ).trim();

        if (
          normalizedExplicitSchema !== undefined &&
          !dbNamesLower.includes(normalizedExplicitSchema.toLowerCase())
        ) {
          return formatHandlerError(
            new ResourceNotFoundError(
              `unknown database "${normalizedExplicitSchema}"`,
              "DATABASE_NOT_FOUND",
              {
                resourceType: "database",
                resourceName: normalizedExplicitSchema,
                suggestion:
                  "Database alias not found. Check if the database was attached.",
              },
            ),
          );
        }

        if (
          schemaPrefix &&
          !dbNamesLower.includes(schemaPrefix.toLowerCase())
        ) {
          if (normalizedExplicitSchema === undefined) {
            const literalTable = await resolveDottedViewInMaster(
              adapter,
              rawUnquotedView,
              dbNames,
              false,
            );
            if (literalTable !== null) {
              return tableCollisionError(effectiveViewInput);
            }
          }
          // ifExists only suppresses a missing view, never a missing
          // database: an unknown/unattached alias is always DATABASE_NOT_FOUND
          // (literal dotted names were already resolved by resolveViewTarget).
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

        if (
          isSpatialiteSystemView(actualViewName) ||
          isSpatialiteSystemView(rawUnquotedView) ||
          actualViewName.toLowerCase().startsWith("sqlite_") ||
          rawUnquotedView.toLowerCase().startsWith("sqlite_") ||
          unquotedRawTable.toLowerCase().startsWith("sqlite_")
        ) {
          return formatHandlerError(
            new ValidationError(
              `Cannot drop system view '${effectiveViewInput}'`,
              "SYSTEM_VIEW_PROTECTED",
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

        let outerQuotedSchemaTarget: {
          matchedDb: string;
          unquotedTable: string;
        } | null = null;

        if (
          !viewExists &&
          isEntirelyQuotedIdentifier(effectiveViewInput.trim())
        ) {
          const parsedUnquoted = parseTableReference(rawUnquotedView);
          if (
            parsedUnquoted.schema !== undefined &&
            parsedUnquoted.schema !== "" &&
            parsedUnquoted.table.trim() !== ""
          ) {
            const unquotedSchema = unquoteIdentifier(
              parsedUnquoted.schema.trim(),
            ).trim();
            const unquotedTable = unquoteIdentifier(
              parsedUnquoted.table.trim(),
            ).trim();
            const matchedDb = dbNames.find(
              (d) => d.toLowerCase() === unquotedSchema.toLowerCase(),
            );
            if (matchedDb !== undefined) {
              if (
                normalizedExplicitSchema !== undefined &&
                matchedDb.toLowerCase() !==
                  normalizedExplicitSchema.toLowerCase()
              ) {
                const explicitMaster = getMasterTableForSchema(
                  normalizedExplicitSchema,
                );
                const litTblRes = await adapter.executeQuery(
                  `SELECT 1 FROM ${explicitMaster} WHERE type='table' AND name=? COLLATE NOCASE`,
                  [rawUnquotedView],
                );
                if ((litTblRes.rows?.length ?? 0) > 0) {
                  return tableCollisionError(effectiveViewInput);
                }
                return formatHandlerError(
                  new ValidationError(
                    `Conflicting schema definitions: '${input.schema}' vs '${unquotedSchema}'`,
                    "VALIDATION_ERROR",
                  ),
                );
              }
              if (
                isSpatialiteSystemView(unquotedTable) ||
                unquotedTable.toLowerCase().startsWith("sqlite_")
              ) {
                return formatHandlerError(
                  new ValidationError(
                    `Cannot drop system view '${effectiveViewInput}'`,
                    "SYSTEM_VIEW_PROTECTED",
                  ),
                );
              }
              const targetMaster = getMasterTableForSchema(matchedDb);
              const schemaRes = await adapter.executeQuery(
                `SELECT name FROM ${targetMaster} WHERE type='view' AND name=? COLLATE NOCASE`,
                [unquotedTable],
              );
              if ((schemaRes.rows?.length ?? 0) > 0) {
                actualViewName = unquotedTable;
                resolvedSchema = matchedDb;
                viewName = `${quoteSingleIdentifier(matchedDb)}.${quoteSingleIdentifier(unquotedTable)}`;
                viewExists = true;
              } else {
                outerQuotedSchemaTarget = { matchedDb, unquotedTable };
              }
            }
          }
        }

        if (!viewExists) {
          let tableExists = false;
          if (schemaPrefix) {
            const targetMaster = getMasterTableForSchema(schemaPrefix);
            const tblRes = await adapter.executeQuery(
              `SELECT 1 FROM ${targetMaster} WHERE type='table' AND name=? COLLATE NOCASE`,
              [actualViewName],
            );
            tableExists = (tblRes.rows?.length ?? 0) > 0;
            if (!tableExists && parsed.schema !== undefined) {
              if (normalizedExplicitSchema !== undefined) {
                const litTblRes = await adapter.executeQuery(
                  `SELECT 1 FROM ${targetMaster} WHERE type='table' AND name=? COLLATE NOCASE`,
                  [rawUnquotedView],
                );
                tableExists = (litTblRes.rows?.length ?? 0) > 0;
              } else {
                const litTbl = await resolveDottedViewInMaster(
                  adapter,
                  rawUnquotedView,
                  dbNames,
                  false,
                );
                tableExists = litTbl !== null;
              }
            }
          } else {
            const tblParams: unknown[] = [];
            const tblUnion = dbNames
              .map((dbName) => {
                tblParams.push(actualViewName);
                return `SELECT 1 FROM ${getMasterTableForSchema(dbName)} WHERE type='table' AND name=? COLLATE NOCASE`;
              })
              .join(" UNION ALL ");
            const tblRes = await adapter.executeQuery(tblUnion, tblParams);
            tableExists = (tblRes.rows?.length ?? 0) > 0;
          }

          if (!tableExists && outerQuotedSchemaTarget !== null) {
            const targetMaster = getMasterTableForSchema(
              outerQuotedSchemaTarget.matchedDb,
            );
            const qTblRes = await adapter.executeQuery(
              `SELECT 1 FROM ${targetMaster} WHERE type='table' AND name=? COLLATE NOCASE`,
              [outerQuotedSchemaTarget.unquotedTable],
            );
            tableExists = (qTblRes.rows?.length ?? 0) > 0;
          }

          if (tableExists) {
            return tableCollisionError(effectiveViewInput);
          }

          if (input.ifExists) {
            return {
              success: true,
              message: `View '${effectiveViewInput}' did not exist (no action taken)`,
            };
          }
          return formatHandlerError(
            new ResourceNotFoundError(
              `View '${effectiveViewInput}' does not exist`,
              "VIEW_NOT_FOUND",
              {
                suggestion:
                  "View not found. Run sqlite_list_views to see available views.",
                resourceType: "view",
                resourceName: effectiveViewInput,
              },
            ),
          );
        }

        const dropTarget = resolvedSchema
          ? `${quoteSingleIdentifier(resolvedSchema)}.${quoteSingleIdentifier(actualViewName)}`
          : viewName;
        const sql = `DROP VIEW ${input.ifExists ? "IF EXISTS " : ""}${dropTarget}`;
        const candidates = await findDependentViewCandidates(
          adapter,
          dbNames,
          resolvedSchema,
          actualViewName,
        );

        await adapter.executeQuery(sql);

        const brokenDependents = await probeBrokenViews(adapter, candidates);
        return {
          success: true,
          message: `View '${effectiveViewInput}' dropped`,
          ...(brokenDependents.length > 0 && {
            warning: `Dependent view(s) now broken: ${brokenDependents.join(", ")}. Drop or recreate them; broken views make later ALTER TABLE fail.`,
            brokenDependents,
          }),
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
