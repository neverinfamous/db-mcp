/**
 * JSON Normalize Column Tool
 *
 * Normalize JSON data in a column (sort keys, compact format) for consistent
 * storage and comparison.
 */

import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import {
  INVALID_JSON_CORE_INPUT,
  JsonNormalizeColumnCodeModeValidationSchema,
  JsonNormalizeColumnOutputSchema,
  JsonNormalizeColumnSchema,
  JsonNormalizeColumnValidationSchema,
  prepareJsonNormalizeForShift,
  unwrapCleanJsonTupleOrMap,
  type JsonNormalizeColumnInput,
} from "../../schemas/json.js";
import { hasForbiddenCoreOwnKeys } from "../../schemas/core/queries-direct-preprocess.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { write } from "../../../../utils/annotations.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import { validateColumnExists } from "../column-validation.js";
import {
  formatHandlerError,
  ValidationError,
  ConflictError,
} from "../../../../utils/errors/index.js";
import { isJsonbSupported } from "../../json-utils.js";
import {
  resolveAttachedSchemaPositionalShift,
  resolveDottedTableColumnParam,
  resolveValidatedColumnAndConditions,
  unwrapJsonTupleOrMapParams,
} from "./helpers.js";
import {
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "../core/convenience-schemas.js";
import { hasOccVersionColumn } from "./transform.js";
import {
  collectNormalizedRowUpdates,
  executeNormalizedColumnBatch,
} from "./normalize-column-batch.js";

/**
 * Normalize JSON data in a column for consistent storage
 *
 * Handles both text JSON and JSONB binary format by using SQL's json()
 * function to read the data as text before JavaScript processing.
 */
export function createJsonNormalizeColumnTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_json_normalize_column",
    description:
      "Normalize JSON data in a column (sort keys, compact format) for consistent storage and comparison.",
    group: "json",
    inputSchema: JsonNormalizeColumnSchema,
    outputSchema: JsonNormalizeColumnOutputSchema,
    requiredScopes: ["write"],
    annotations: write("Normalize JSON Column"),
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      const queryParams: unknown[] = [];
      let input: JsonNormalizeColumnInput;
      try {
        if (isCodeMode) {
          if (
            typeof params === "object" &&
            params !== null &&
            hasForbiddenCoreOwnKeys(params)
          ) {
            input = JsonNormalizeColumnCodeModeValidationSchema.parse(
              INVALID_JSON_CORE_INPUT,
            );
          } else {
            const unwrapped = unwrapCleanJsonTupleOrMap(
              params,
              "normalizeColumn",
              unwrapJsonTupleOrMapParams,
            );
            if (typeof unwrapped === "symbol") {
              input = JsonNormalizeColumnCodeModeValidationSchema.parse(unwrapped);
            } else {
              const pre = prepareJsonNormalizeForShift(unwrapped, true);
              if (typeof pre === "symbol") {
                input = JsonNormalizeColumnCodeModeValidationSchema.parse(pre);
              } else {
                const shifted = await resolveAttachedSchemaPositionalShift(
                  adapter,
                  pre,
                  "outputFormat",
                );
                const dotted = await resolveDottedTableColumnParam(
                  adapter,
                  shifted,
                  "outputFormat",
                );
                input =
                  JsonNormalizeColumnCodeModeValidationSchema.parse(dotted);
              }
            }
          }
        } else {
          input = JsonNormalizeColumnValidationSchema.parse(params);
        }
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        if (input.outputFormat === "jsonb" && !isJsonbSupported()) {
          throw new ValidationError(
            "JSONB format requires SQLite 3.45.0 or newer",
            "VALIDATION_ERROR",
          );
        }

        const tableError = await validateConvenienceTableExists(
          adapter,
          input.table,
          isCodeMode,
        );
        if (tableError) return tableError;

        const resolvedTarget = await resolveConvenienceTableTarget(
          adapter,
          input.table,
          isCodeMode,
        );
        const table = resolvedTarget.safeTable;
        const tableName = resolvedTarget.table;
        const schema = resolvedTarget.schema;
        if (tableName.toLowerCase().startsWith("sqlite_")) {
          throw new ValidationError(
            "Cannot modify system tables",
            "VALIDATION_ERROR",
          );
        }

        if (unquoteIdentifier(input.column).toLowerCase() === "_version") {
          throw new ValidationError(
            "Cannot normalize _version column. It is managed automatically by OCC triggers.",
            "VALIDATION_ERROR",
          );
        }

        const tableTypeInfo = await adapter.executeReadQuery(
          "SELECT type, schema, wr, strict FROM pragma_table_list WHERE LOWER(name) = LOWER(?) AND LOWER(schema) = LOWER(?)",
          [tableName, schema],
        );
        const resolvedRow = tableTypeInfo.rows?.[0];
        const tableType = resolvedRow?.["type"];
        const isWithoutRowid = Number(resolvedRow?.["wr"] ?? 0) === 1;
        const isStrict = Number(resolvedRow?.["strict"] ?? 0) === 1;
        if (tableType === "view") {
          throw new ValidationError(
            "Cannot normalize columns in a view",
            "VALIDATION_ERROR",
          );
        }
        if (tableType === "virtual" || tableType === "shadow") {
          throw new ValidationError(
            `Cannot normalize columns in a ${tableType} table`,
            "VALIDATION_ERROR",
          );
        }

        const { safeColumn: column, normalizedConditions } =
          await resolveValidatedColumnAndConditions(
            adapter,
            input.table,
            resolvedTarget,
            input.column,
            input.conditions,
          );

        if (unquoteIdentifier(column).toLowerCase() === "_version") {
          throw new ValidationError(
            "Cannot normalize _version column. It is managed automatically by OCC triggers.",
            "VALIDATION_ERROR",
          );
        }

        const colXInfo = await adapter.executeReadQuery(
          "SELECT type, hidden FROM pragma_table_xinfo(?, ?) WHERE LOWER(name) = LOWER(?)",
          [tableName, schema, unquoteIdentifier(column)],
        );
        const colInfoRow = colXInfo.rows?.[0];
        const colHidden = Number(colInfoRow?.["hidden"] ?? 0);
        if (colHidden === 2 || colHidden === 3) {
          throw new ValidationError(
            `Cannot normalize generated column '${unquoteIdentifier(column)}'`,
            "VALIDATION_ERROR",
          );
        }
        const colDeclaredType =
          isStrict && typeof colInfoRow?.["type"] === "string"
            ? colInfoRow["type"].trim().toUpperCase()
            : "";
        if (isStrict && colDeclaredType !== "") {
          if (
            colDeclaredType === "INT" ||
            colDeclaredType === "INTEGER" ||
            colDeclaredType === "REAL"
          ) {
            throw new ValidationError(
              `Cannot normalize '${unquoteIdentifier(column)}' (${colDeclaredType}) in STRICT table '${tableName}'. STRICT numeric columns cannot store TEXT or BLOB JSON values.`,
              "VALIDATION_ERROR",
            );
          }
          if (
            input.outputFormat === "jsonb" &&
            colDeclaredType !== "BLOB" &&
            colDeclaredType !== "ANY"
          ) {
            throw new ValidationError(
              `Cannot normalize '${unquoteIdentifier(column)}' (${colDeclaredType}) to binary JSONB in STRICT table '${tableName}'. STRICT tables only allow binary JSONB in BLOB or ANY columns.`,
              "VALIDATION_ERROR",
            );
          }
          if (input.outputFormat === "text" && colDeclaredType === "BLOB") {
            throw new ValidationError(
              `Cannot normalize '${unquoteIdentifier(column)}' (BLOB) to text JSON in STRICT table '${tableName}'. STRICT tables do not allow TEXT values in BLOB columns.`,
              "VALIDATION_ERROR",
            );
          }
        }

        if (input.expectedVersion === undefined) {
          const isVersioned = await hasOccVersionColumn(
            adapter,
            resolvedTarget.table,
            resolvedTarget.schema,
          );
          if (isVersioned) {
            return formatHandlerError(
              new ConflictError(
                `expectedVersion is required when updating versioned table '${input.table}'`,
                "CONFLICT_ERROR",
                {
                  conflictType: "missing_expected_version",
                  suggestion:
                    "Use sqlite_check_version to get the current version, then include expectedVersion in your request.",
                },
              ),
            );
          }
        } else {
          try {
            await validateColumnExists(adapter, input.table, "_version");
          } catch {
            throw new ValidationError(
              `expectedVersion was provided, but table '${input.table}' is not versioned (missing _version column)`,
              "VALIDATION_ERROR",
              {
                suggestion:
                  "Remove expectedVersion from your request, or add a _version column to the table.",
              },
            );
          }
        }

        // Select both the raw column value (to detect JSONB format) and the text
        // representation via json(). Use strict json_valid(..., 9) so corrupt JSONB
        // blobs (X'CC04FFFFFFFF') and JSON5 do not crash json().
        const health =
          typeof adapter.getHealth === "function"
            ? await adapter.getHealth()
            : { version: "3.46.0" };
        const version = health.version || "0.0.0";
        let isValidExpr = `typeof(${column}) IN ('text', 'blob') AND json_valid(${column}) != 0`;
        let isJsonbExpr = `0`;
        const match = /^(\d+)\.(\d+)/.exec(version);
        if (match) {
          const major = parseInt(match[1] || "0", 10);
          const minor = parseInt(match[2] || "0", 10);
          if (major > 3 || (major === 3 && minor >= 45)) {
            isValidExpr = `typeof(${column}) IN ('text', 'blob') AND COALESCE(json_valid(${column}, 9), 0) != 0`;
            isJsonbExpr = `typeof(${column}) = 'blob' AND COALESCE(json_valid(${column}, 8), 0) != 0`;
          }
        }

        // Fetch table info to check for primary keys and unshadowed rowid aliases
        const tableInfo = await adapter.executeReadQuery(
          "SELECT * FROM pragma_table_info(?, ?)",
          [tableName, schema],
        );
        const allColNamesLower = new Set(
          (tableInfo.rows ?? [])
            .filter((r) => typeof r["name"] === "string")
            .map((r) => String(r["name"]).toLowerCase()),
        );
        const unshadowedRowid = !isWithoutRowid
          ? (["_rowid_", "rowid", "oid"] as const).find(
              (alias) => !allColNamesLower.has(alias),
            )
          : undefined;
        const pkColumns = (tableInfo.rows ?? [])
          .filter((r) => Number(r["pk"]) > 0)
          .sort((a, b) => Number(a["pk"]) - Number(b["pk"]))
          .map((r) => String(r["name"]));

        const useRowId = pkColumns.length === 0;
        if (useRowId && unshadowedRowid === undefined) {
          throw new ValidationError(
            `Cannot normalize keyless table '${input.table}' because all SQLite rowid aliases (rowid, _rowid_, oid) are shadowed by user columns`,
            "VALIDATION_ERROR",
          );
        }
        const idColumns = useRowId
          ? [unshadowedRowid ?? "_rowid_"]
          : pkColumns.map((c) => quoteSingleIdentifier(c));
        const selectCols = idColumns
          .map(
            (c, i) =>
              `CASE WHEN typeof(${c}) = 'integer' AND (${c} > 9007199254740991 OR ${c} < -9007199254740991) THEN CAST(${c} AS TEXT) ELSE ${c} END AS _id_${i}_, CASE WHEN typeof(${c}) = 'integer' AND (${c} > 9007199254740991 OR ${c} < -9007199254740991) THEN 1 ELSE 0 END AS _id_bigint_${i}_`,
          )
          .join(", ");
        const rowidFallbackSelect =
          !useRowId && unshadowedRowid !== undefined
            ? `, CASE WHEN typeof(${unshadowedRowid}) = 'integer' AND (${unshadowedRowid} > 9007199254740991 OR ${unshadowedRowid} < -9007199254740991) THEN CAST(${unshadowedRowid} AS TEXT) ELSE ${unshadowedRowid} END AS _mcp_rowid_, CASE WHEN typeof(${unshadowedRowid}) = 'integer' AND (${unshadowedRowid} > 9007199254740991 OR ${unshadowedRowid} < -9007199254740991) THEN 1 ELSE 0 END AS _mcp_rowid_bigint_`
            : "";

        let selectSql = `SELECT ${selectCols}${rowidFallbackSelect}, ${column} as raw_data, typeof(${column}) as raw_type, CASE WHEN ${isValidExpr} THEN json(${column}) ELSE NULL END as json_data, CASE WHEN ${isValidExpr} THEN 1 ELSE 0 END as is_valid, CASE WHEN ${isJsonbExpr} THEN 1 ELSE 0 END as is_jsonb FROM ${table}`;
        const whereClauses: string[] = [];
        if (normalizedConditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(
            normalizedConditions,
            getWhereClause(input),
          );
          if (whereSql !== "") {
            whereClauses.push(`(${whereSql})`);
            queryParams.push(...whereParams);
          }
        }
        if (input.expectedVersion !== undefined) {
          whereClauses.push(`typeof(_version) = 'integer' AND _version = ?`);
          queryParams.push(input.expectedVersion);
        }
        if (whereClauses.length > 0) {
          selectSql += ` WHERE ${whereClauses.join(" AND ")}`;
        }

        const selectResult = await adapter.executeReadQuery(
          selectSql,
          queryParams,
        );
        if (
          (selectResult.rows?.length ?? 0) === 0 &&
          input.expectedVersion !== undefined
        ) {
          return formatHandlerError(
            new ConflictError(
              `Version conflict or row not found. expectedVersion ${input.expectedVersion} was provided but 0 rows were affected.`,
              "CONFLICT_ERROR",
              {
                conflictType: "version_mismatch_or_not_found",
                suggestion: "Verify the row exists and the version matches.",
              },
            ),
          );
        }

        const isStrictBlob = isStrict && colDeclaredType === "BLOB";
        const collected = collectNormalizedRowUpdates({
          rows: selectResult.rows ?? [],
          idColumns,
          outputFormat: input.outputFormat,
          isStrictBlob,
        });

        let normalizedCount = 0;
        const unchangedCount = collected.unchangedCount;
        let errorCount = collected.errorCount;
        let firstError = collected.firstError;

        const jsonbBatchRes = await executeNormalizedColumnBatch({
          adapter,
          table,
          column,
          idColumns,
          unshadowedRowid,
          expectedVersion: input.expectedVersion,
          isStrictBlob,
          batchUpdates: collected.updatesJsonb,
          isJsonb: true,
        });
        normalizedCount += jsonbBatchRes.normalizedDelta;
        errorCount += jsonbBatchRes.errorDelta;
        firstError ??= jsonbBatchRes.firstBatchError;

        const textBatchRes = await executeNormalizedColumnBatch({
          adapter,
          table,
          column,
          idColumns,
          unshadowedRowid,
          expectedVersion: input.expectedVersion,
          isStrictBlob,
          batchUpdates: collected.updatesText,
          isJsonb: false,
        });
        normalizedCount += textBatchRes.normalizedDelta;
        errorCount += textBatchRes.errorDelta;
        firstError ??= textBatchRes.firstBatchError;

        const result: Record<string, unknown> = {
          success: true,
          message: `Normalized ${normalizedCount} rows`,
          normalized: normalizedCount,
          unchanged: unchangedCount,
          errors: errorCount,
          total: selectResult.rows?.length ?? 0,
          outputFormat: input.outputFormat ?? "preserve",
        };
        if (firstError !== undefined) {
          result["firstErrorDetail"] = firstError;
        }
        return result;
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
