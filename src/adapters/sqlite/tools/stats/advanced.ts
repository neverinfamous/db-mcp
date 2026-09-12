import { buildWhereClause } from "../../../../utils/where-clause.js";
import {
  validateColumnExists,
  NUMERIC_TYPES,
} from "./helpers.js";
/**
 * Advanced Statistics Tools
 *
 * Analytical tools: correlation, top-N, distinct values, summary stats, frequency.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteIdentifier } from "../../../../utils/index.js";
import {
  formatHandlerError,
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";
import {
  StatsDistinctOutputSchema,
  StatsSummaryOutputSchema,
  StatsFrequencyOutputSchema,
} from "../../schemas/stats.js";
import {
  DistinctValuesSchema,
  SummaryStatsSchema,
  FrequencySchema,
} from "../../schemas/stats.js";

export { createCorrelationTool } from "./correlation.js";
export { createTopNTool } from "./top-n.js";

/**
 * Distinct values
 */
export function createDistinctValuesTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_stats_distinct",
    description: "Get distinct values from a column.",
    group: "stats",
    inputSchema: DistinctValuesSchema,
    outputSchema: StatsDistinctOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Distinct Values"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = DistinctValuesSchema.parse(params);
        const queryParams: unknown[] = [];

        await validateColumnExists(adapter, input.table, input.column);

        const table = quoteIdentifier(input.table);
        const column = quoteIdentifier(input.column);

        let sql = `SELECT DISTINCT ${column} as value FROM ${table}`;
        let whereSqlStr = "";
        if (input.conditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(input.conditions, ('whereClause' in input ? (input as {whereClause?: string}).whereClause : undefined));
          if (whereSql !== "") {
            whereSqlStr = ` WHERE ${whereSql}`;
            sql += whereSqlStr;
            queryParams.push(...whereParams);
          }
        }
        sql += ` ORDER BY ${column} ASC LIMIT ${input.limit}`;

        const result = await adapter.executeReadQuery(sql, queryParams);

        const distinctSql = `SELECT COUNT(*) as cnt FROM (SELECT DISTINCT ${column} FROM ${table}${whereSqlStr})`;
        const distinctResult = await adapter.executeReadQuery(distinctSql, queryParams);
        const distinctCount = Number(distinctResult.rows?.[0]?.["cnt"] ?? 0);

        const rawValues = result.rows?.map((r) => {
          const val = r["value"];
          if (val instanceof Uint8Array || Buffer.isBuffer(val)) {
            return `<Binary Data: ${val.byteLength ?? val.length} bytes>`;
          }
          if (typeof val === 'string' && val.length > 256) {
            return val.substring(0, 256) + '... (truncated)';
          }
          if (typeof val === 'object' && val !== null) {
            try {
              const str = JSON.stringify(val);
              if (str.length > 256) return str.substring(0, 256) + '... (truncated)';
              return str;
            } catch {
              /* ignore */
            }
          }
          return val;
        }) ?? [];

        return {
          success: true,
          column: input.column,
          distinctCount: distinctCount,
          values: rawValues,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Summary statistics for all numeric columns
 */
export function createSummaryStatsTool(adapter: SqliteAdapter): ToolDefinition {
  const numericTypes = new Set([...NUMERIC_TYPES]);

  return {
    name: "sqlite_stats_summary",
    description: "Get summary statistics for multiple columns at once.",
    group: "stats",
    inputSchema: SummaryStatsSchema,
    outputSchema: StatsSummaryOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Summary Stats"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = SummaryStatsSchema.parse(params);
        const queryParams: unknown[] = [];

        const table = quoteIdentifier(input.table);

        const tableCheck = await adapter.executeReadQuery(
          `SELECT 1 FROM sqlite_master WHERE type IN ('table', 'view') AND name='${input.table.replace(/'/g, "''")}'`,
        );
        if (!tableCheck.rows || tableCheck.rows.length === 0) {
          throw new ResourceNotFoundError(
            `Table '${input.table}' does not exist`,
            "TABLE_NOT_FOUND",
            {
              suggestion:
                "Table not found. Run sqlite_list_tables to see available tables.",
              resourceType: "table",
              resourceName: input.table,
            },
          );
        }

        const tableInfo = await adapter.describeTable(input.table);
        const columnTypeMap = new Map(
          (tableInfo.columns ?? []).map((c) => [
            c.name.toLowerCase(),
            (c.type ?? "").toLowerCase(),
          ]),
        );

        let columns: string[];
        if (input.columns && input.columns.length > 0) {
          for (const col of input.columns) {
            quoteIdentifier(col);
            if (!columnTypeMap.has(col.toLowerCase())) {
              throw new ResourceNotFoundError(
                `Column '${col}' not found in table '${input.table}'`,
                "COLUMN_NOT_FOUND",
                {
                  suggestion:
                    "Column not found. Use sqlite_describe_table to see available columns.",
                  resourceType: "column",
                  resourceName: col,
                },
              );
            }
          }
          columns = input.columns;
        } else {
          columns = (tableInfo.columns ?? [])
            .filter((c) => {
              const typeLower = (c.type ?? "").toLowerCase();
              return [...numericTypes].some(
                (nt) => typeLower === nt || typeLower.startsWith(nt),
              );
            })
            .map((c) => c.name);
        }

        if (columns.length === 0) {
          return {
            success: true,
            table: input.table,
            summaries: [],
          };
        }

        const summaries: {
          column: string;
          count?: number;
          avg?: number | null;
          min?: number | null;
          max?: number | null;
          error?: string;
        }[] = [];

        const validColumns: string[] = [];
        for (const col of columns) {
          const colType = columnTypeMap.get(col.toLowerCase()) ?? "";
          const isExplicit = input.columns && input.columns.some(c => c.toLowerCase() === col.toLowerCase());
          const isNumeric = isExplicit || [...numericTypes].some(
            (nt) => colType === nt || colType.startsWith(nt),
          );
          if (!isNumeric) {
            summaries.push({ column: col, error: "Not numeric" });
          } else {
            validColumns.push(col);
          }
        }

        if (validColumns.length > 0) {
          const selectParts = validColumns.map((col, i) => {
            const qc = quoteIdentifier(col);
            const numCheck = `typeof(${qc}) IN ('integer', 'real') AND ${qc} > -9e999 AND ${qc} < 9e999`;
            return `COUNT(CASE WHEN ${numCheck} THEN 1 END) as cnt_${i}, AVG(CASE WHEN ${numCheck} THEN ${qc} END) as avg_${i}, MIN(CASE WHEN ${numCheck} THEN ${qc} END) as min_${i}, MAX(CASE WHEN ${numCheck} THEN ${qc} END) as max_${i}`;
          });

          let sql = `SELECT ${selectParts.join(", ")} FROM ${table}`;
          if (input.conditions || input.whereClause) {
            const { sql: whereSql, params: whereParams } = buildWhereClause(input.conditions, ('whereClause' in input ? (input as {whereClause?: string}).whereClause : undefined));
            if (whereSql !== "") {
              sql += ` WHERE ${whereSql}`;
              queryParams.push(...whereParams);
            }
          }

            const result = await adapter.executeReadQuery(sql, queryParams);
            const row = result.rows?.[0] ?? {};

            for (const [i, col] of validColumns.entries()) {
              const count = Number(row[`cnt_${i}`] ?? 0);
              const avg = row[`avg_${i}`];
              const min = row[`min_${i}`];
              const max = row[`max_${i}`];

              // Insert at correct position to maintain order (though simple push works too)
              // Since non-numeric are already pushed, order will be slightly grouped, which is fine.
              summaries.push({
                column: col,
                count,
                avg:
                  typeof avg === "number"
                    ? avg
                    : avg === null
                      ? null
                      : (Number.isNaN(Number(avg)) ? null : Number(avg)),
                min:
                  typeof min === "number"
                    ? min
                    : min === null
                      ? null
                      : (Number.isNaN(Number(min)) ? null : Number(min)),
                max:
                  typeof max === "number"
                    ? max
                    : max === null
                      ? null
                      : (Number.isNaN(Number(max)) ? null : Number(max)),
              });
            }
        }

        return {
          success: true,
          table: input.table,
          summaries,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Value frequency distribution
 */
export function createFrequencyTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_frequency",
    description: "Get frequency distribution of values in a column.",
    group: "stats",
    inputSchema: FrequencySchema,
    outputSchema: StatsFrequencyOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Frequency"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = FrequencySchema.parse(params);
        const queryParams: unknown[] = [];

        await validateColumnExists(adapter, input.table, input.column);

        const table = quoteIdentifier(input.table);
        const column = quoteIdentifier(input.column);

        let sql = `SELECT ${column} as value, COUNT(*) as frequency
                  FROM ${table}`;
        let whereSqlStr = "";
        if (input.conditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(input.conditions, ('whereClause' in input ? (input as {whereClause?: string}).whereClause : undefined));
          if (whereSql !== "") {
            whereSqlStr = ` WHERE ${whereSql}`;
            sql += whereSqlStr;
            queryParams.push(...whereParams);
          }
        }
        sql += ` GROUP BY ${column} ORDER BY frequency DESC LIMIT ${input.limit}`;

        const result = await adapter.executeReadQuery(sql, queryParams);

        const distinctSql = `SELECT COUNT(*) as cnt FROM (SELECT DISTINCT ${column} FROM ${table}${whereSqlStr})`;
        const distinctResult = await adapter.executeReadQuery(distinctSql, queryParams);
        const distinctValues = Number(distinctResult.rows?.[0]?.["cnt"] ?? 0);

        return {
          success: true,
          column: input.column,
          distinctValues: distinctValues,
          distribution: result.rows?.map((r) => {
            let val = r["value"];
            if (val instanceof Uint8Array || Buffer.isBuffer(val)) {
              val = `<Binary Data: ${val.byteLength ?? val.length} bytes>`;
            } else if (typeof val === 'string' && val.length > 256) {
              val = val.substring(0, 256) + '... (truncated)';
            } else if (typeof val === 'object' && val !== null) {
              try {
                const str = JSON.stringify(val);
                if (str.length > 256) val = str.substring(0, 256) + '... (truncated)';
                else val = str;
              } catch {
                /* ignore */
              }
            }
            return {
              value: val,
              frequency: r["frequency"]
            };
          }),
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

