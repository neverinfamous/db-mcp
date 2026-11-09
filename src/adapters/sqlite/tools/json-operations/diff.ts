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
import { resolveAliases } from "../../types.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  unwrapJsonTupleOrMapParams,
  resolveConditionsPolymorphism,
  unwrapSingleStringFields,
  resolveDottedTableColumnParam,
  resolveValidatedColumnAndConditions,
} from "./helpers.js";
import {
  preprocessTableParams,
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "../core/convenience-schemas.js";
import { JsonDiffSchema, JsonDiffOutputSchema } from "../../schemas/json.js";
import {
  validateJsonDiffPath,
  isDeepEqual,
  splitTopLevelCommaPaths,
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

const DIFF_ALIAS_MAP = {
  tableName: "table",
  name: "table",
  tbl: "table",
  columnName: "column",
  col: "column",
  jsonColumn: "column",
  dataColumn: "column",
  field: "column",
  firstPath: "path1",
  leftPath: "path1",
  sourcePath: "path1",
  fromPath: "path1",
  pathA: "path1",
  p1: "path1",
  secondPath: "path2",
  rightPath: "path2",
  targetPath: "path2",
  toPath: "path2",
  pathB: "path2",
  p2: "path2",
  path: "paths",
  jsonPath: "paths",
  jsonPaths: "paths",
  comparePaths: "paths",
  condition: "conditions",
  filter: "conditions",
  where: "whereClause",
  diffOnly: "onlyDifferences",
  differencesOnly: "onlyDifferences",
  maxRows: "limit",
  maxResults: "limit",
  topK: "limit",
  skip: "offset",
  pageOffset: "offset",
} as const;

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
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        let aliasedParams = preprocessTableParams(
          resolveConditionsPolymorphism(
            resolveAliases(
              unwrapJsonTupleOrMapParams(params, "diff"),
              DIFF_ALIAS_MAP,
            ),
          ),
        );
        aliasedParams = await resolveDottedTableColumnParam(
          adapter,
          unwrapSingleStringFields(aliasedParams, ["table", "column", "path1", "path2"]),
        );
        if (isRecord(aliasedParams)) {
          const nextParams: Record<string, unknown> = { ...aliasedParams };
          if (
            nextParams["path1"] === undefined &&
            nextParams["path2"] === undefined &&
            nextParams["paths"] !== undefined
          ) {
            let pathsVal: unknown = nextParams["paths"];
            if (
              pathsVal instanceof Set ||
              Object.prototype.toString.call(pathsVal) === "[object Set]"
            ) {
              pathsVal = Array.from(pathsVal as Iterable<unknown>);
            }
            if (typeof pathsVal === "string") {
              const trimmed = pathsVal.trim();
              if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
                try {
                  pathsVal = JSON.parse(trimmed) as unknown;
                } catch {
                  // fall through
                }
              } else if (trimmed.includes(",")) {
                pathsVal = splitTopLevelCommaPaths(trimmed).filter((s) => s.length > 0);
              }
            }
            if (Array.isArray(pathsVal) && pathsVal.length === 2) {
              nextParams["path1"] = pathsVal[0];
              nextParams["path2"] = pathsVal[1];
            }
          }
          aliasedParams = preprocessTableParams(
            unwrapSingleStringFields(nextParams, ["table", "column", "path1", "path2"]),
          );
        }

        const input = JsonDiffSchema.parse(aliasedParams);

        const effectiveLimit = Math.min(input.limit, MAX_LIMIT);
        if (effectiveLimit < 1) {
          throw new ValidationError("limit must be at least 1");
        }

        validateJsonDiffPath(input.path1, "path1");
        validateJsonDiffPath(input.path2, "path2");

        const tableError = await validateConvenienceTableExists(adapter, input.table);
        if (tableError) return tableError;

        const resolvedTarget = await resolveConvenienceTableTarget(adapter, input.table);
        const table = resolvedTarget.safeTable;
        const { safeColumn: column, normalizedConditions } =
          await resolveValidatedColumnAndConditions(
            adapter,
            input.table,
            resolvedTarget,
            input.column,
            input.conditions,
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
        const batchSize = Math.max(50, (effectiveLimit + input.offset) * 2);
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
