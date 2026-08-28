import { buildWhereClause } from "../../../../utils/where-clause.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { sanitizeIdentifier } from "../../../../utils/index.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  StatsSampleOutputSchema,
  StatsSampleSchema,
} from "../../schemas/stats.js";

/** Hard cap for sample size to prevent excessive memory usage */
const MAX_SAMPLE_SIZE = 50;

/**
 * Random sample
 */
export function createSampleTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_sample",
    description:
      "Get a random sample of rows for exploratory analysis. Uses ORDER BY RANDOM() which is O(N) — may be slow on very large tables (>1M rows).",
    group: "stats",
    inputSchema: StatsSampleSchema,
    outputSchema: StatsSampleOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Random Sample"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = StatsSampleSchema.parse(params);
        const queryParams: unknown[] = [];
        const effectiveSize = Math.min(input.sampleSize, MAX_SAMPLE_SIZE);

        if (effectiveSize < 1) {
          throw new ValidationError(
            "sampleSize must be at least 1",
            "INVALID_INPUT",
          );
        }

        const table = sanitizeIdentifier(input.table);

        // Build column list
        let columns = "*";
        if (input.selectColumns && input.selectColumns.length > 0) {
          columns = input.selectColumns
            .map((c) => sanitizeIdentifier(c))
            .join(", ");
        }

        // Get total row count for context
        let countSql = `SELECT COUNT(*) as total FROM ${table}`;
        if (input.conditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(
            input.conditions,
            input.whereClause,
          );
          if (whereSql !== "") {
            countSql += ` WHERE ${whereSql}`;
            queryParams.push(...whereParams);
          }
        }
        const countResult = await adapter.executeReadQuery(
          countSql,
          queryParams,
        );
        const totalRows = (countResult.rows?.[0]?.["total"] as number) ?? 0;

        // Get random sample
        let sql = `SELECT ${columns} FROM ${table}`;
        const queryParams2: unknown[] = [];
        if (input.conditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(
            input.conditions,
            input.whereClause,
          );
          if (whereSql !== "") {
            sql += ` WHERE ${whereSql}`;
            queryParams2.push(...whereParams);
          }
        }
        sql += ` ORDER BY RANDOM() LIMIT ${effectiveSize}`;

        const result = await adapter.executeReadQuery(sql, queryParams2);

        return {
          success: true,
          table: input.table,
          sampleSize: result.rows?.length ?? 0,
          totalRows,
          rows: result.rows,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
