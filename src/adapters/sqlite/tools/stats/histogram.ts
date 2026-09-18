import { buildWhereClause } from "../../../../utils/where-clause.js";
import {
  validateColumnExists,
  validateNumericColumn,
} from "./helpers.js";

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteIdentifier } from "../../../../utils/index.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { resolveAliases } from "../../types.js";
import {
  StatsHistogramOutputSchema,
  HistogramSchema,
} from "../../schemas/stats.js";

/**
 * Histogram
 */
export function createHistogramTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_histogram",
    description: "Create a histogram with specified number of buckets.",
    group: "stats",
    inputSchema: HistogramSchema,
    outputSchema: StatsHistogramOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Histogram"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const aliasedParams = resolveAliases(params, {
          tableName: "table",
          columnName: "column",
        });
        const input = HistogramSchema.parse(aliasedParams);
        const queryParams1: unknown[] = [];
        if (input.buckets < 1 || input.buckets > 100) {
          throw new ValidationError(
            `'buckets' must be between 1 and 100 for column '${input.column}' in table '${input.table}'`,
            "INVALID_INPUT",
            {
              details: {
                resourceType: "column",
                resourceName: input.column,
                tableName: input.table,
              },
            },
          );
        }

        await validateColumnExists(adapter, input.table, input.column);
        await validateNumericColumn(adapter, input.table, input.column);

        const table = quoteIdentifier(input.table);
        const column = quoteIdentifier(input.column);

        let minMaxSql = `SELECT 
          MIN(CASE WHEN typeof(${column}) IN ('integer', 'real') AND ${column} > -9e999 AND ${column} < 9e999 THEN ${column} END) as min_val, 
          MAX(CASE WHEN typeof(${column}) IN ('integer', 'real') AND ${column} > -9e999 AND ${column} < 9e999 THEN ${column} END) as max_val, 
          COUNT(CASE WHEN typeof(${column}) IN ('integer', 'real') AND ${column} > -9e999 AND ${column} < 9e999 THEN ${column} END) as cnt 
        FROM ${table}`;
        if (input.conditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(input.conditions, ('whereClause' in input ? (input as {whereClause?: string}).whereClause : undefined));
          if (whereSql !== "") {
            minMaxSql += ` WHERE ${whereSql}`;
            queryParams1.push(...whereParams);
          }
        }

        const minMaxResult = await adapter.executeReadQuery(
          minMaxSql,
          queryParams1,
        );
        const rawMin = minMaxResult.rows?.[0]?.["min_val"];
        const rawMax = minMaxResult.rows?.[0]?.["max_val"];
        const rowCount = (minMaxResult.rows?.[0]?.["cnt"] as number) ?? 0;

        // Empty table or no non-null values: return empty buckets
        if (rowCount === 0 || rawMin === null || rawMin === undefined) {
          return {
            success: true,
            column: input.column,
            range: { min: 0, max: 0 },
            bucketSize: 0,
            buckets: [],
          };
        }

        const minVal = rawMin as number;
        const maxVal = (rawMax as number) ?? 0;
        const range = maxVal - minVal;
        
        if (!Number.isFinite(range)) {
          throw new ValidationError(
            `Data range is too large to calculate buckets for column '${input.column}' in table '${input.table}'`,
            "INVALID_INPUT",
            {
              details: {
                resourceType: "column",
                resourceName: input.column,
                tableName: input.table,
              },
            },
          );
        }

        const bucketSize = range / input.buckets;

        if (bucketSize === 0 || minVal + bucketSize === minVal) {
          // Uniform data: all values are the same — single bucket with actual count
          return {
            success: true,
            column: input.column,
            range: { min: minVal, max: maxVal },
            bucketSize: 0,
            buckets: [{ bucket: 0, min: minVal, max: maxVal, count: rowCount }],
          };
        }

        const bucketCases = [];
        for (let i = 0; i < input.buckets; i++) {
          const bucketMin = minVal + i * bucketSize;
          const bucketMax = minVal + (i + 1) * bucketSize;
          let caseSql: string;
          if (i === input.buckets - 1) {
            caseSql = `SUM(CASE WHEN typeof(${column}) IN ('integer', 'real') AND ${column} >= ${bucketMin} AND ${column} < 9e999 THEN 1 ELSE 0 END) as bucket_${i}`;
          } else {
            caseSql = `SUM(CASE WHEN typeof(${column}) IN ('integer', 'real') AND ${column} >= ${bucketMin} AND ${column} < ${bucketMax} THEN 1 ELSE 0 END) as bucket_${i}`;
          }
          bucketCases.push(caseSql);
        }

        let sql = `SELECT ${bucketCases.join(", ")} FROM ${table}`;
        const queryParams2: unknown[] = [];
        if (input.conditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(input.conditions, ('whereClause' in input ? (input as {whereClause?: string}).whereClause : undefined));
          if (whereSql !== "") {
            sql += ` WHERE ${whereSql}`;
            queryParams2.push(...whereParams);
          }
        }

        const result = await adapter.executeReadQuery(sql, queryParams2);

        const buckets = [];
        for (let i = 0; i < input.buckets; i++) {
          const bucketMin = minVal + i * bucketSize;
          const bucketMax = minVal + (i + 1) * bucketSize;
          buckets.push({
            bucket: i,
            min: bucketMin,
            max: bucketMax,
            count: result.rows?.[0]?.[`bucket_${i}`] ?? 0,
          });
        }

        return {
          success: true,
          column: input.column,
          range: { min: minVal, max: maxVal },
          bucketSize,
          buckets,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
