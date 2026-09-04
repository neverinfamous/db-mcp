import { buildWhereClause } from "../../../../utils/where-clause.js";
/**
 * JSON Diff Tool
 *
 * Compares two JSON paths within the same row to identify differences.
 * Useful for before/after comparisons, schema change tracking, and
 * data validation across nested JSON structures.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { sanitizeIdentifier } from "../../../../utils/index.js";

import { JsonDiffSchema, JsonDiffOutputSchema } from "../../schemas/json.js";

/** Hard cap to prevent OOM on large tables */
const MAX_LIMIT = 100;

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
        const input = JsonDiffSchema.parse(params);

        // Enforce hard cap on limit
        const effectiveLimit = Math.min(input.limit, MAX_LIMIT);
        if (effectiveLimit < 1) {
          throw new ValidationError(
            "limit must be at least 1",
            "INVALID_INPUT",
          );
        }

        const table = sanitizeIdentifier(input.table);
        const column = sanitizeIdentifier(input.column);

        if (!input.path1.startsWith("$")) {
          throw new ValidationError(
            "JSON path1 must start with $",
            "INVALID_JSON_PATH"
          );
        }
        if (!input.path2.startsWith("$")) {
          throw new ValidationError(
            "JSON path2 must start with $",
            "INVALID_JSON_PATH"
          );
        }


        // Build query comparing two JSON paths within each row
        // Filter out malformed JSON to prevent the query from throwing MALFORMED_JSON errors
        let sql = `SELECT rowid,
          json_extract(${column}, ?) as path1_value,
          json_extract(${column}, ?) as path2_value,
          json_extract(${column}, ?) IS json_extract(${column}, ?) as identical
        FROM ${table}
        WHERE json_error_position(${column}) = 0`;

        const queryParams: unknown[] = [
          input.path1,
          input.path2,
          input.path1,
          input.path2,
        ];

        if (input.conditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(input.conditions, ('whereClause' in input ? (input as {whereClause?: string}).whereClause : undefined));
          if (whereSql !== "") {
            sql += ` AND (${whereSql})`;
            queryParams.push(...whereParams);
          }
        }

        if (input.onlyDifferences) {
          sql += ` AND json_extract(${column}, ?) IS NOT json_extract(${column}, ?)`;
          queryParams.push(input.path1, input.path2);
        }

        sql += ` LIMIT ${effectiveLimit}`;

        let result;
        try {
          result = await adapter.executeReadQuery(sql, queryParams);
        } catch (error: unknown) {
          const msg = error instanceof Error ? error.message : String(error);
          const errCode =
            error !== null && typeof error === "object" && "code" in error
              ? (error as { code?: unknown }).code
              : undefined;
          if (
            (errCode === "COLUMN_NOT_FOUND" || msg.includes("no such column")) &&
            msg.toLowerCase().includes("rowid")
          ) {
            const fallbackSql = sql.replace(/^SELECT\s+rowid,/i, "SELECT NULL as rowid,");
            result = await adapter.executeReadQuery(fallbackSql, queryParams);
          } else {
            throw error;
          }
        }

        const rows = result.rows ?? [];
        const n = rows.length;
        const diffs: { rowid?: number; path1Value: unknown; path2Value: unknown; identical: boolean }[] = [];
        for (let i = 0; i < n; i++) {
          const row = rows[i];
          if (row) {
            const obj: { rowid?: number; path1Value: unknown; path2Value: unknown; identical: boolean } = {
              path1Value: row["path1_value"],
              path2Value: row["path2_value"],
              identical: Boolean(row["identical"]),
            };
            if (row["rowid"] !== undefined && row["rowid"] !== null) {
              obj.rowid = row["rowid"] as number;
            }
            diffs.push(obj);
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
