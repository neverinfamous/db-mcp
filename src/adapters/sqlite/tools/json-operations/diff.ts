/**
 * JSON Diff Tool
 *
 * Compares two JSON paths within the same row to identify differences.
 * Useful for before/after comparisons, schema change tracking, and
 * data validation across nested JSON structures.
 */

import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
  getErrorCode,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import { isJsonbSupported } from "../../json-utils.js";
import {
  resolveDottedTableColumnParam,
  resolveValidatedColumnAndConditions,
  unwrapJsonTupleOrMapParams,
} from "./helpers.js";
import {
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "../core/convenience-schemas.js";
import {
  INVALID_JSON_CORE_INPUT,
  JsonDiffSchema,
  JsonDiffValidationSchema,
  JsonDiffCodeModeValidationSchema,
  JsonDiffOutputSchema,
  prepareJsonDiffForShift,
  unwrapCleanJsonTupleOrMap,
  type JsonDiffInput,
} from "../../schemas/json.js";
import { hasForbiddenCoreOwnKeys } from "../../schemas/core/queries-direct-preprocess.js";
import {
  validateJsonDiffPath,
  isDeepEqual,
  parseDiffSideValue,
  extractDiffRowId,
} from "./diff-helpers.js";

export {
  validateJsonDiffPath,
  parseNumericTokenForDiff,
  parseJsonForDiff,
  isDeepEqual,
  splitTopLevelCommaPaths,
  parseDiffSideValue,
  extractDiffRowId,
} from "./diff-helpers.js";

/** Hard cap to prevent OOM on large tables */
export const MAX_LIMIT = 100;

export function createJsonDiffTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_json_diff",
    description:
      "Compare two JSON paths within the same row to find differences. Returns each row's values at both paths and whether they are identical. Useful for before/after comparisons in JSON columns.",
    group: "json",
    inputSchema: JsonDiffSchema,
    outputSchema: JsonDiffOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("JSON Diff"),
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      try {
        let input: JsonDiffInput;
        if (isCodeMode) {
          if (
            typeof params === "object" &&
            params !== null &&
            hasForbiddenCoreOwnKeys(params)
          ) {
            input = JsonDiffCodeModeValidationSchema.parse(
              INVALID_JSON_CORE_INPUT,
            );
          } else {
            const unwrapped = unwrapCleanJsonTupleOrMap(
              params,
              "diff",
              unwrapJsonTupleOrMapParams,
            );
            if (typeof unwrapped === "symbol") {
              input = JsonDiffCodeModeValidationSchema.parse(unwrapped);
            } else {
              const pre = prepareJsonDiffForShift(unwrapped, true);
              if (typeof pre === "symbol") {
                input = JsonDiffCodeModeValidationSchema.parse(pre);
              } else {
                const aliasedParams = await resolveDottedTableColumnParam(
                  adapter,
                  pre,
                );
                input = JsonDiffCodeModeValidationSchema.parse(aliasedParams);
              }
            }
          }
        } else {
          input = JsonDiffValidationSchema.parse(params);
        }

        const effectiveLimit = Math.min(input.limit, MAX_LIMIT);
        if (effectiveLimit < 1) {
          throw new ValidationError("limit must be at least 1");
        }

        validateJsonDiffPath(input.path1, "path1");
        validateJsonDiffPath(input.path2, "path2");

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
        const { safeColumn: column, normalizedConditions } =
          await resolveValidatedColumnAndConditions(
            adapter,
            input.table,
            resolvedTarget,
            input.column,
            input.conditions,
            isCodeMode,
          );

        const isValidExpr = isJsonbSupported()
          ? `COALESCE(json_valid(${column}, 9), 0) != 0`
          : `COALESCE(json_valid(${column}), 0) = 1`;

        const safeExtract1 = `CASE WHEN (${isValidExpr} OR ${column} IS NULL) THEN json_extract(${column}, ?) ELSE NULL END`;
        const safeExtract2 = `CASE WHEN (${isValidExpr} OR ${column} IS NULL) THEN json_extract(${column}, ?) ELSE NULL END`;
        const safeType1 = `CASE WHEN ${column} IS NULL THEN NULL WHEN NOT (${isValidExpr}) THEN 'invalid' ELSE json_type(${column}, ?) END`;
        const safeType2 = `CASE WHEN ${column} IS NULL THEN NULL WHEN NOT (${isValidExpr}) THEN 'invalid' ELSE json_type(${column}, ?) END`;
        const safeIntText1 = `CASE WHEN (${isValidExpr} OR ${column} IS NULL) AND json_type(${column}, ?) IN ('integer', 'real') THEN (${column} -> ?) ELSE NULL END`;
        const safeIntText2 = `CASE WHEN (${isValidExpr} OR ${column} IS NULL) AND json_type(${column}, ?) IN ('integer', 'real') THEN (${column} -> ?) ELSE NULL END`;

        const pragmaQuery = resolvedTarget.schema
          ? `PRAGMA ${quoteSingleIdentifier(resolvedTarget.schema)}.table_xinfo(${quoteSingleIdentifier(resolvedTarget.table)})`
          : `PRAGMA table_xinfo(${quoteSingleIdentifier(resolvedTarget.table)})`;
        const pragmaResult = await adapter.executeReadQuery(pragmaQuery);
        const visibleRows = (pragmaResult.rows ?? []).filter(
          (r) => Number(r["hidden"] ?? 0) !== 1,
        );
        const columns = visibleRows.map((r) => String(r["name"]));
        const pkColumns = visibleRows
          .filter((r) => Number(r["pk"]) > 0)
          .sort((a, b) => Number(a["pk"]) - Number(b["pk"]))
          .map((r) => String(r["name"]));

        const safe64IntExpr = (expr: string): string =>
          `CASE WHEN typeof(${expr}) = 'integer' AND (${expr} > 9007199254740991 OR ${expr} < -9007199254740991) THEN CAST(${expr} AS TEXT) ELSE ${expr} END`;

        let idSelect = "";
        const idColumnName =
          columns.find((c) => c.toLowerCase() === "id") ??
          columns.find((c) => /^(?:rowid|_rowid_|oid)$/i.test(c));
        const hasIdColumn = pkColumns.length === 0 && idColumnName !== undefined;
        if (pkColumns.length > 0) {
          idSelect =
            pkColumns
              .map(
                (pk, idx) =>
                  `${safe64IntExpr(quoteSingleIdentifier(pk))} as __mcp_pk_${idx}__`,
              )
              .join(", ") + ", ";
        } else if (hasIdColumn && idColumnName !== undefined) {
          idSelect = `${safe64IntExpr(quoteSingleIdentifier(idColumnName))} as __mcp_id__, `;
        }

        const allColNamesLower = new Set(columns.map((c) => c.toLowerCase()));
        const unshadowedRowid = (["rowid", "_rowid_", "oid"] as const).find(
          (alias) => !allColNamesLower.has(alias),
        );
        const fallbackOrderExpr =
          pkColumns.length > 0
            ? ` ORDER BY ${pkColumns.map((pk) => quoteSingleIdentifier(pk) + " ASC").join(", ")}`
            : hasIdColumn && idColumnName !== undefined
              ? ` ORDER BY ${quoteSingleIdentifier(idColumnName)} ASC`
              : "";
        const rowidSelectExpr =
          unshadowedRowid !== undefined
            ? `${safe64IntExpr(unshadowedRowid)} as __mcp_rowid__`
            : "NULL as __mcp_rowid__";
        const defaultOrderExpr =
          unshadowedRowid !== undefined
            ? ` ORDER BY ${unshadowedRowid} ASC`
            : fallbackOrderExpr;

        let baseSql = `SELECT ${rowidSelectExpr}, ${idSelect}
          ${safeExtract1} as __mcp_path1_value__,
          ${safeType1} as __mcp_path1_type__,
          ${safeIntText1} as __mcp_path1_int_text__,
          ${safeExtract2} as __mcp_path2_value__,
          ${safeType2} as __mcp_path2_type__,
          ${safeIntText2} as __mcp_path2_int_text__
        FROM ${table} WHERE 1=1`;

        const queryParams: unknown[] = [
          input.path1,
          input.path1,
          input.path1,
          input.path1,
          input.path2,
          input.path2,
          input.path2,
          input.path2,
        ];

        if (normalizedConditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(
            normalizedConditions,
            getWhereClause(input),
          );
          if (whereSql !== "") {
            baseSql += ` AND (${whereSql})`;
            queryParams.push(...whereParams);
          }
        }

        if (input.onlyDifferences) {
          baseSql += ` AND (${safeExtract1} IS NOT ${safeExtract2} OR ${safeIntText1} IS NOT ${safeIntText2} OR ${safeType1} IS NOT ${safeType2} OR ${safeType1} = 'invalid' OR ${safeType2} = 'invalid')`;
          queryParams.push(
            input.path1,
            input.path2,
            input.path1,
            input.path1,
            input.path2,
            input.path2,
            input.path1,
            input.path2,
            input.path1,
            input.path2,
          );
        }

        baseSql += defaultOrderExpr;

        const diffs: {
          rowid?: number | string;
          path1Value: unknown;
          path2Value: unknown;
          identical: boolean;
        }[] = [];
        let offset = input.onlyDifferences ? 0 : input.offset;
        let skippedDiffs = 0;
        const batchSize = input.onlyDifferences
          ? Math.min(
              Number.MAX_SAFE_INTEGER,
              Math.max(50, (effectiveLimit + input.offset) * 2),
            )
          : Math.max(50, effectiveLimit);
        let hasMore = true;
        let iterations = 0;
        const MAX_ITERATIONS = 50;

        while (
          diffs.length < effectiveLimit &&
          hasMore &&
          iterations < MAX_ITERATIONS
        ) {
          iterations++;
          const sql = baseSql + ` LIMIT ${batchSize} OFFSET ${offset}`;

          let result;
          try {
            result = await adapter.executeReadQuery(sql, queryParams);
          } catch (error: unknown) {
            const msg = error instanceof Error ? error.message : String(error);
            const errCode = getErrorCode(error);
            if (
              (errCode === "COLUMN_NOT_FOUND" || msg.includes("no such column")) &&
              (msg.toLowerCase().includes("rowid") || msg.toLowerCase().includes("oid"))
            ) {
              baseSql = baseSql.replace(
                `SELECT ${rowidSelectExpr},`,
                "SELECT NULL as __mcp_rowid__,",
              );
              baseSql = baseSql.replace(
                /\s+ORDER BY (?:rowid|_rowid_|oid) ASC$/i,
                fallbackOrderExpr,
              );
              result = await adapter.executeReadQuery(
                baseSql + ` LIMIT ${batchSize} OFFSET ${offset}`,
                queryParams,
              );
            } else {
              throw error;
            }
          }

          const rows = result.rows ?? [];
          if (rows.length < batchSize) {
            hasMore = false;
          }
          offset += rows.length;

          for (const row of rows) {
            if (diffs.length >= effectiveLimit) break;
            if (row !== null && row !== undefined) {
              const p1Type = row["__mcp_path1_type__"];
              const p2Type = row["__mcp_path2_type__"];

              if (p1Type === "invalid" || p2Type === "invalid") {
                throw new ValidationError(
                  "Malformed JSON detected in column",
                  "MALFORMED_JSON",
                  {
                    suggestion:
                      "Ensure all rows matching the conditions contain valid JSON data",
                  },
                );
              }

              const side1 = parseDiffSideValue(
                p1Type,
                row["__mcp_path1_value__"],
                row["__mcp_path1_int_text__"],
              );
              const side2 = parseDiffSideValue(
                p2Type,
                row["__mcp_path2_value__"],
                row["__mcp_path2_int_text__"],
              );

              const typesCompatible =
                p1Type === p2Type ||
                ((p1Type === "integer" || p1Type === "real") &&
                  (p2Type === "integer" || p2Type === "real"));
              const identical =
                typesCompatible && isDeepEqual(side1.compareVal, side2.compareVal);

              if (input.onlyDifferences) {
                if (identical) continue;
                if (skippedDiffs < input.offset) {
                  skippedDiffs++;
                  continue;
                }
              }

              const obj: {
                rowid?: number | string;
                path1Value: unknown;
                path2Value: unknown;
                identical: boolean;
              } = {
                path1Value: side1.parsed,
                path2Value: side2.parsed,
                identical,
              };
              const extractedRowId = extractDiffRowId(row, pkColumns);
              if (extractedRowId !== undefined) {
                obj.rowid = extractedRowId;
              }
              diffs.push(obj);
            }
          }
        }

        return {
          success: true,
          rowCount: diffs.length,
          diffs,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
