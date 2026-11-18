import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
  ResourceNotFoundError,
  ConfigurationError,
} from "../../../../utils/errors/index.js";
import { resolveConvenienceTableTarget } from "./convenience-schemas.js";
import { isSpatialiteSystemTable } from "../schema/system-filters.js";
import type { z } from "zod";
import {
  CheckVersionCodeModeValidationSchema,
  CheckVersionSchema,
  CheckVersionValidationSchema,
  CheckVersionOutputSchema,
  type CheckVersionDirectPostPreprocessSchema,
  type CheckVersionInput,
} from "../../schemas/core.js";
import {
  preprocessVersioningParams,
  resolveVersioningTableTargetInput,
  validateVersioningColumnMetadata,
  resolveVersioningRowTargetAndWhere,
} from "./versioning-helpers.js";

/**
 * Check current version of a row.
 */
export function createCheckVersionTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_check_version",
    description:
      "Read the current _version of a specific row for optimistic concurrency control.",
    group: "core",
    inputSchema: CheckVersionSchema,
    outputSchema: CheckVersionOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Check Version"),
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      let input:
        | CheckVersionInput
        | z.infer<typeof CheckVersionDirectPostPreprocessSchema>;
      try {
        // [INVARIANT] Gate Code Mode container/swapped-schema/omitted-table/JSON-whereClause
        // heuristics behind context.isCodeMode === true so Direct MCP validates literally.
        const candidateParams = isCodeMode
          ? await preprocessVersioningParams(adapter, params, true, true)
          : params;
        input = isCodeMode
          ? CheckVersionCodeModeValidationSchema.parse(candidateParams)
          : CheckVersionValidationSchema.parse(candidateParams);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        const targetRes = await resolveVersioningTableTargetInput(
          adapter,
          params,
          input,
          (combinedTable, rowIdStr) =>
            CheckVersionCodeModeValidationSchema.parse({
              table: combinedTable,
              conditions: rowIdStr,
            }),
          isCodeMode,
        );
        input = targetRes.input;
        if (targetRes.validationError) return targetRes.validationError;

        const target = await resolveConvenienceTableTarget(
          adapter,
          input.table,
          isCodeMode,
        );
        const { safeTable, schema, table } = target;

        if (/^sqlite_/i.test(table) || isSpatialiteSystemTable(table)) {
          return formatHandlerError(
            new ConfigurationError(
              `Cannot check version on a system table ('${input.table}'). Versioning is only supported on standard tables.`,
            ),
          );
        }

        const pragmaListQuery = `SELECT type FROM pragma_table_list(?) WHERE LOWER(schema) = LOWER(?) LIMIT 1`;
        const pragmaListParams = [table, schema];
        const tableCheck = await adapter.executeReadQuery(
          pragmaListQuery,
          pragmaListParams,
        );
        if (tableCheck.rows && tableCheck.rows.length > 0) {
          const tableType = tableCheck.rows[0]?.["type"];
          if (
            tableType === "view" ||
            tableType === "virtual" ||
            tableType === "shadow"
          ) {
            return formatHandlerError(
              new ConfigurationError(
                `Cannot check version on a ${tableType} ('${input.table}'). Versioning is only supported on standard tables.`,
              ),
            );
          }
        }

        const metaRes = await validateVersioningColumnMetadata(
          adapter,
          input.table,
          table,
          schema,
        );
        if (!metaRes.ok) return metaRes.errorResponse;
        const { pragmaRows } = metaRes;

        const whereRes = await resolveVersioningRowTargetAndWhere(
          adapter,
          input,
          target,
          pragmaRows,
          "check version on",
          isCodeMode,
        );
        if (!whereRes.ok) return whereRes.errorResponse;
        const { whereSql, whereParams } = whereRes;

        const sql = `SELECT * FROM ${safeTable} WHERE ${whereSql} LIMIT 1`;
        const result = await adapter.executeReadQuery(sql, whereParams);

        const missingResourceName =
          input.rowId !== undefined
            ? String(input.rowId)
            : input.conditions && input.conditions.length > 0
              ? input.conditions
                  .map((c) => `${c.column}${c.operator}${String(c.value)}`)
                  .join(" AND ")
              : input.whereClause ?? "unknown";

        const row = result.rows?.[0];
        if (!row) {
          return formatHandlerError(
            new ResourceNotFoundError(
              `Row not found in table '${input.table}' matching the provided conditions`,
              "RESOURCE_NOT_FOUND",
              {
                resourceType: "row",
                resourceName: missingResourceName,
              },
            ),
          );
        }
        const versionKey = Object.keys(row).find(
          (k) => k.toLowerCase() === "_version",
        );

        if (
          versionKey !== undefined &&
          typeof row[versionKey] === "number" &&
          Number.isSafeInteger(row[versionKey])
        ) {
          return { success: true, version: row[versionKey], row };
        }
        return formatHandlerError(
          new ConfigurationError(
            `Table '${input.table}' has a corrupted _version column (expected integer number).`,
          ),
        );
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
