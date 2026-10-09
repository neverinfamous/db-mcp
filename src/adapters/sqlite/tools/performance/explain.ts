import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { formatHandlerError, ValidationError } from "../../../../utils/errors/index.js";
import { resolveAliases } from "../../types.js";
import {
  PerformanceExplainQueryOutputSchema,
  PerformanceQueryCostOutputSchema,
  ExplainQuerySchema,
  QueryCostSchema,
} from "../../schemas/performance.js";

function cleanAndNormalizeExplainSql(rawSql: string): string {
  let sql = rawSql.trim();

  while (true) {
    const prev = sql;
    // Strip leading single-line comments
    sql = sql.replace(/^\s*--[^\r\n]*/, "").trim();
    // Strip leading multi-line comments
    sql = sql.replace(/^\s*\/\*[\s\S]*?\*\//, "").trim();
    // Strip EXPLAIN
    if (/^EXPLAIN\b/i.test(sql)) {
      sql = sql.replace(/^EXPLAIN\b/i, "").trim();
    }
    // Strip QUERY PLAN
    if (/^QUERY\s+PLAN\b/i.test(sql)) {
      sql = sql.replace(/^QUERY\s+PLAN\b/i, "").trim();
    }
    if (sql === prev) break;
  }

  return sql;
}

export function createExplainQueryTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_explain_query",
    description: "Explains the execution plan of a SQLite query using EXPLAIN QUERY PLAN.",
    group: "performance",
    inputSchema: ExplainQuerySchema,
    outputSchema: PerformanceExplainQueryOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Explain Query"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = ExplainQuerySchema.parse(
          resolveAliases(params, { sql: "query", params: "parameters" }),
        );
        
        const cleanSql = cleanAndNormalizeExplainSql(input.query);
        if (cleanSql.length === 0) {
          return formatHandlerError(
            new ValidationError(
              "Query cannot be empty. Provide a valid SQL statement to explain.",
            ),
          );
        }
        
        // Use EXPLAIN QUERY PLAN
        const result = await adapter.executeReadQuery(`EXPLAIN QUERY PLAN ${cleanSql}`, input.parameters);
        
        return {
          success: true,
          query: input.query.length > 1000 ? input.query.slice(0, 1000) + "..." : input.query,
          plan: result.rows ?? [],
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

export function createQueryCostTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_query_cost",
    description: "Estimates the cost of a SQLite query. Note: SQLite does not provide exact numeric cost like PostgreSQL, so this approximates based on EXPLAIN QUERY PLAN.",
    group: "performance",
    inputSchema: QueryCostSchema,
    outputSchema: PerformanceQueryCostOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Query Cost"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = QueryCostSchema.parse(
          resolveAliases(params, { sql: "query", params: "parameters" }),
        );
        
        const cleanSql = cleanAndNormalizeExplainSql(input.query);
        if (cleanSql.length === 0) {
          return formatHandlerError(
            new ValidationError(
              "Query cannot be empty. Provide a valid SQL statement to estimate cost.",
            ),
          );
        }
        
        // Use EXPLAIN QUERY PLAN
        const result = await adapter.executeReadQuery(`EXPLAIN QUERY PLAN ${cleanSql}`, input.parameters);
        
        // Very basic heuristic for cost based on operations:
        // Table scans are expensive, index lookups are cheaper.
        let cost = 0;
        for (const row of result.rows ?? []) {
          const detailValue = row["detail"];
          const detail = (typeof detailValue === "string" ? detailValue : "").toLowerCase();
          if (detail.includes("scan ")) {
            if (detail.includes("constant row")) {
              cost += 1;
            } else if (detail.includes("virtual table index")) {
              cost += 20; // Virtual table index scans (e.g. FTS) are relatively fast
            } else if (detail.includes("using covering index")) {
              cost += 100;
            } else if (detail.includes("using index")) {
              cost += 250;
            } else {
              cost += 1000;
            }
          } else if (detail.includes("search ")) {
            if (detail.includes("using covering index")) {
              cost += 5;
            } else if (detail.includes("using index")) {
              cost += 10;
            } else if (detail.includes("using integer primary key") || detail.includes("rowid search")) {
              cost += 1;
            } else {
              cost += 50;
            }
          } else if (detail.includes("use temp b-tree")) {
            cost += 500;
          } else {
            cost += 10;
          }
        }
        
        // Ensure minimum cost of 1 for any valid query
        if (cost === 0) cost = 1;
        
        return {
          success: true,
          query: input.query.length > 1000 ? input.query.slice(0, 1000) + "..." : input.query,
          estimatedRows: 0, // SQLite explain doesn't return estimated rows by default
          cost,
          plan: result.rows ?? [],
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
