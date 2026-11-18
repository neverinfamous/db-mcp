import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { write } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
  ValidationError,
  ConflictError,
  ResourceNotFoundError,
  ConfigurationError,
} from "../../../../utils/errors/index.js";
import { resolveConvenienceTableTarget } from "./convenience-schemas.js";
import { isSpatialiteSystemTable } from "../schema/system-filters.js";
import {
  quoteTableColumn,
  resolveConvenienceColumn,
} from "./convenience.js";
import { normalizeBindValue as normalizeValue } from "./bind-values.js";
import type { z } from "zod";
import {
  ConditionalUpdateCodeModeValidationSchema,
  ConditionalUpdateSchema,
  ConditionalUpdateValidationSchema,
  ConditionalUpdateOutputSchema,
  type ConditionalUpdateDirectPostPreprocessSchema,
  type ConditionalUpdateInput,
} from "../../schemas/core.js";
import {
  preprocessVersioningParams,
  resolveVersioningTableTargetInput,
  validateVersioningColumnMetadata,
  resolveVersioningRowTargetAndWhere,
} from "./versioning-helpers.js";

/**
 * Conditionally update a row if the version matches.
 */
export function createConditionalUpdateTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_conditional_update",
    description:
      "Update a row only if its _version matches expectedVersion. Prevents lost updates in multi-agent environments.",
    group: "core",
    inputSchema: ConditionalUpdateSchema,
    outputSchema: ConditionalUpdateOutputSchema,
    requiredScopes: ["write"],
    annotations: write("Conditional Update"),
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      let input:
        | ConditionalUpdateInput
        | z.infer<typeof ConditionalUpdateDirectPostPreprocessSchema>;
      try {
        // [INVARIANT] Gate Code Mode container/swapped-schema/omitted-table/JSON-whereClause/inline-version
        // heuristics behind context.isCodeMode === true so Direct MCP validates literally.
        const candidateParams = isCodeMode
          ? await preprocessVersioningParams(adapter, params, true, true)
          : params;
        input = isCodeMode
          ? ConditionalUpdateCodeModeValidationSchema.parse(candidateParams)
          : ConditionalUpdateValidationSchema.parse(candidateParams);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        const targetRes = await resolveVersioningTableTargetInput(
          adapter,
          params,
          input,
          (combinedTable, rowIdStr) =>
            ConditionalUpdateCodeModeValidationSchema.parse({
              table: combinedTable,
              data: input.data,
              conditions: rowIdStr,
              expectedVersion: input.expectedVersion,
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
              `Cannot conditionally update a system table ('${input.table}'). Versioning is only supported on standard tables.`,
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
                `Cannot conditionally update a ${tableType} ('${input.table}'). Versioning is only supported on standard tables.`,
              ),
            );
          }
        }

        const rawColumns = Object.keys(input.data);
        const hasVersionKey = rawColumns.some(
          (k) => k.toLowerCase() === "_version",
        );
        if (hasVersionKey) {
          return formatHandlerError(
            new ValidationError(
              "Cannot manually update _version column. It is managed automatically by OCC triggers.",
            ),
          );
        }

        const definedEntries = Object.entries(input.data).filter(
          ([, v]) => v !== undefined,
        );
        if (definedEntries.length === 0) {
          return formatHandlerError(
            new ValidationError("Update data cannot be empty"),
          );
        }
        const columns = definedEntries.map(([k]) => k);
        const definedValues = definedEntries.map(([, v]) => v);

        const hasWhereClause =
          input.whereClause !== undefined &&
          input.whereClause.trim().length > 0;
        const hasConditions =
          input.conditions !== undefined && input.conditions.length > 0;
        const hasRowId = input.rowId !== undefined;

        if (!hasConditions && !hasWhereClause && !hasRowId) {
          return formatHandlerError(
            new ValidationError("Conditions are required to identify the row"),
          );
        }

        const metaRes = await validateVersioningColumnMetadata(
          adapter,
          input.table,
          table,
          schema,
        );
        if (!metaRes.ok) return metaRes.errorResponse;
        const { pragmaRows, safeVersionCol } = metaRes;

        const rawQuotedColumns = rawColumns.map((c) =>
          quoteTableColumn(c, table, schema),
        );
        if (
          rawQuotedColumns.some(
            (qc) => qc.toLowerCase() === safeVersionCol.toLowerCase(),
          )
        ) {
          return formatHandlerError(
            new ValidationError(
              "Cannot manually update _version column. It is managed automatically by OCC triggers.",
            ),
          );
        }

        const quotedColumns: string[] = [];
        for (const c of columns) {
          const resolvedCol = await resolveConvenienceColumn(
            adapter,
            input.table,
            target,
            c,
          );
          quotedColumns.push(resolvedCol.sqlExpr);
        }
        const seenColumns = new Set<string>();
        for (const qc of quotedColumns) {
          const lower = qc.toLowerCase();
          if (seenColumns.has(lower)) {
            return formatHandlerError(
              new ValidationError(`Duplicate column ${qc} in update data.`),
            );
          }
          seenColumns.add(lower);
        }

        const queryParams: unknown[] = [];
        const setClauses =
          quotedColumns.map((qc) => `${qc} = ?`).join(", ") +
          `, ${safeVersionCol} = ?`;
        queryParams.push(...definedValues.map(normalizeValue));
        queryParams.push(input.expectedVersion + 1);

        const whereRes = await resolveVersioningRowTargetAndWhere(
          adapter,
          input,
          target,
          pragmaRows,
          "conditionally update",
          isCodeMode,
        );
        if (!whereRes.ok) return whereRes.errorResponse;
        const { whereSql, whereParams: normalizedWhereParams } = whereRes;

        queryParams.push(...normalizedWhereParams);
        queryParams.push(input.expectedVersion);
        queryParams.push(...normalizedWhereParams);
        queryParams.push(input.expectedVersion);

        const updateSql = `UPDATE ${safeTable} SET ${setClauses} WHERE (${whereSql}) AND ${safeVersionCol} = ? AND typeof(${safeVersionCol}) = 'integer' AND ${safeVersionCol} <= 9007199254740991 AND ${safeVersionCol} >= -9007199254740991 AND NOT EXISTS (SELECT 1 FROM ${safeTable} WHERE (${whereSql}) AND (${safeVersionCol} IS NULL OR ${safeVersionCol} != ? OR typeof(${safeVersionCol}) != 'integer' OR ${safeVersionCol} > 9007199254740991 OR ${safeVersionCol} < -9007199254740991)) RETURNING *`;
        const result = await adapter.executeWriteQuery(updateSql, queryParams);

        if (result.rowsAffected === 0) {
          const checkSql = `SELECT ${safeVersionCol} FROM ${safeTable} WHERE ${whereSql}`;
          const checkResult = await adapter.executeReadQuery(
            checkSql,
            normalizedWhereParams,
          );

          const missingResourceName =
            input.rowId !== undefined
              ? String(input.rowId)
              : input.conditions && input.conditions.length > 0
                ? input.conditions
                    .map((c) => `${c.column}${c.operator}${String(c.value)}`)
                    .join(" AND ")
                : input.whereClause ?? "unknown";

          if (!checkResult.rows || checkResult.rows.length === 0) {
            return formatHandlerError(
              new ResourceNotFoundError(
                `Row not found in table '${input.table}' matching the provided conditions`,
                "ROW_NOT_FOUND",
                {
                  resourceType: "row",
                  resourceName: missingResourceName,
                },
              ),
            );
          }

          for (const r of checkResult.rows) {
            const vk = Object.keys(r).find(
              (k) => k.toLowerCase() === "_version",
            );
            const rawVer = vk !== undefined ? r[vk] : undefined;
            if (rawVer === undefined) {
              return formatHandlerError(
                new ConfigurationError(
                  `Table '${input.table}' does not appear to have versioning enabled (missing _version column).`,
                ),
              );
            }
            if (rawVer === null) {
              return formatHandlerError(
                new ConfigurationError(
                  `Table '${input.table}' has a corrupted _version column (value is NULL).`,
                ),
              );
            }
            if (typeof rawVer !== "number" || !Number.isSafeInteger(rawVer)) {
              return formatHandlerError(
                new ConfigurationError(
                  `Table '${input.table}' has a corrupted _version column (expected integer number).`,
                ),
              );
            }
          }

          let checkRow = checkResult.rows[0];
          if (checkResult.rows.length > 1) {
            const conflictingRow = checkResult.rows.find(
              (r: Record<string, unknown>) => {
                const vk = Object.keys(r).find(
                  (k) => k.toLowerCase() === "_version",
                );
                return (
                  vk !== undefined && Number(r[vk]) !== input.expectedVersion
                );
              },
            );
            if (conflictingRow) {
              checkRow = conflictingRow;
            }
          }

          const checkVersionKey = checkRow
            ? Object.keys(checkRow).find((k) => k.toLowerCase() === "_version")
            : undefined;
          const currentVersionRaw =
            checkVersionKey !== undefined && checkRow
              ? checkRow[checkVersionKey]
              : undefined;
          const currentVersion = Number(currentVersionRaw);
          return formatHandlerError(
            new ConflictError(
              `Version conflict: expected version ${input.expectedVersion} but row has version ${currentVersion}. Re-read the row and retry.`,
              "CONFLICT_ERROR",
              {
                conflictType: "version_mismatch",
                suggestion:
                  "Re-read the row to get the current version, then retry the update.",
                details: {
                  table: input.table,
                  expectedVersion: input.expectedVersion,
                  currentVersion,
                },
              },
            ),
          );
        }

        const updatedRows = result.rows ?? [];

        let currentVersion: number | undefined;
        if (updatedRows.length > 0) {
          const firstRow = updatedRows[0];
          const versionKey = firstRow
            ? Object.keys(firstRow).find((k) => k.toLowerCase() === "_version")
            : undefined;
          if (versionKey !== undefined && firstRow) {
            currentVersion = Number(firstRow[versionKey]);
          }
        }

        return {
          success: true,
          rowsAffected: result.rowsAffected,
          currentVersion,
          newVersion: currentVersion,
          rows: updatedRows,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
