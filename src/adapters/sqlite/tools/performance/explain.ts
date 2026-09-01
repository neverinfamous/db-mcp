import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import {
  PerformanceExplainQueryOutputSchema,
  PerformanceQueryCostOutputSchema,
  ExplainQuerySchema,
  QueryCostSchema,
} from "../../schemas/performance.js";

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
        const input = ExplainQuerySchema.parse(params);
        
        let sql = input.query.trim();
        if (/^EXPLAIN\s+QUERY\s+PLAN\s+/i.test(sql)) {
          sql = sql.replace(/^EXPLAIN\s+QUERY\s+PLAN\s+/i, "");
        } else if (/^EXPLAIN\s+/i.test(sql)) {
          sql = sql.replace(/^EXPLAIN\s+/i, "");
        }
        
        // Use EXPLAIN QUERY PLAN
        const result = await adapter.executeReadQuery(`EXPLAIN QUERY PLAN ${sql}`, input.parameters);
        
        return {
          success: true,
          query: input.query,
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
        const input = QueryCostSchema.parse(params);
        
        let sql = input.query.trim();
        if (/^EXPLAIN\s+QUERY\s+PLAN\s+/i.test(sql)) {
          sql = sql.replace(/^EXPLAIN\s+QUERY\s+PLAN\s+/i, "");
        } else if (/^EXPLAIN\s+/i.test(sql)) {
          sql = sql.replace(/^EXPLAIN\s+/i, "");
        }
        
        // Use EXPLAIN QUERY PLAN
        const result = await adapter.executeReadQuery(`EXPLAIN QUERY PLAN ${sql}`, input.parameters);
        
        // Very basic heuristic for cost based on operations:
        // Table scans are expensive, index lookups are cheaper.
        let cost = 0;
        for (const row of result.rows ?? []) {
          const detailValue = row["detail"];
          const detail = (typeof detailValue === "string" ? detailValue : "").toLowerCase();
          if (detail.includes("scan ")) {
            if (detail.includes("constant row")) {
              cost += 1;
            } else {
              cost += 1000;
            }
          } else if (detail.includes("search ")) {
            if (detail.includes("using index")) {
              cost += 10;
            } else if (detail.includes("using covering index")) {
              cost += 5;
            } else if (detail.includes("using integer primary key")) {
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
          query: input.query,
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
