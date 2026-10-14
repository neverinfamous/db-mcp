/**
 * SpatiaLite Core Tool Implementations
 *
 * Core SpatiaLite tool creator functions:
 * - sqlite_spatialite_load
 * - sqlite_spatialite_create_table
 * - sqlite_spatialite_query
 * - sqlite_spatialite_index
 *
 * Analysis, transform, and import tools are in analysis.ts.
 */

import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  SpatialQuerySchema,
} from "./schemas.js";
import {
  ensureSpatialite,
} from "./loader.js";
import {
  SpatialiteQueryOutputSchema,
} from "../../../sqlite/schemas/index.js";
import { stripSqlComments } from "../../../sqlite-helpers.js";
import { validateQuery } from "../../../query-validation.js";
import { resolveAliases } from "../../../sqlite/types.js";

/**
 * Verify that parentheses and quoted literals are balanced in a comment-stripped SQL query
 * so subquery wrapping (`SELECT * FROM (...) LIMIT n`) cannot be broken out of.
 */
function hasBalancedParentheses(sql: string): boolean {
  let depth = 0;
  let inQuote = false;
  let quoteClose = "";

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (inQuote) {
      if (ch === quoteClose) {
        if (quoteClose !== "]" && sql[i + 1] === quoteClose) {
          i++;
        } else {
          inQuote = false;
        }
      }
      continue;
    }

    if (ch === "'" || ch === '"' || ch === "`" || ch === "[") {
      inQuote = true;
      quoteClose = ch === "[" ? "]" : ch;
      continue;
    }

    if (ch === "(") {
      depth++;
    } else if (ch === ")") {
      depth--;
      if (depth < 0) {
        return false;
      }
    }
  }

  return depth === 0 && !inQuote;
}

/**
 * Execute spatial query
 */
export function createSpatialQueryTool(
  adapter: NativeSqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_spatialite_query",
    description:
      "Execute spatial SQL queries using SpatiaLite functions (ST_Distance, ST_Within, etc.).",
    group: "geo",
    inputSchema: SpatialQuerySchema,
    outputSchema: SpatialiteQueryOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("SpatiaLite Query"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const aliased = resolveAliases(params, {
          sql: "query",
          parameters: "params",
          values: "params",
          maxRows: "limit",
        });
        const input = SpatialQuerySchema.parse(aliased);

        ensureSpatialite(adapter);

        let finalQuery = stripSqlComments(input.query).trim();
        while (/[\s;]$/.test(finalQuery)) {
          finalQuery = finalQuery.replace(/[\s;]+$/, "");
        }

        if (finalQuery.length === 0) {
          return formatHandlerError(
            new ValidationError(
              "Query cannot be empty. Provide a valid SELECT query.",
              "VALIDATION_ERROR",
            ),
          );
        }

        // Pre-validate unwrapped query so CTE writes (WITH ... DELETE/INSERT/UPDATE),
        // stacked statements, and mutating PRAGMAs are caught before subquery wrapping.
        validateQuery(finalQuery, true);

        if (!hasBalancedParentheses(finalQuery)) {
          throw new ValidationError(
            "Invalid query: unbalanced parentheses or unclosed literal in SQL query",
            "VALIDATION_ERROR",
            { details: { sql: finalQuery } },
          );
        }

        const cleanUpper = finalQuery.toUpperCase();
          
        const isLimitable =
          cleanUpper.startsWith("SELECT") ||
          cleanUpper.startsWith("WITH") ||
          cleanUpper.startsWith("VALUES");

        if (isLimitable) {
          finalQuery = `SELECT * FROM (\n${finalQuery}\n) LIMIT ${input.limit}`;
        }

        const result = await adapter.executeReadQuery(finalQuery, input.params);

        return {
          success: true,
          rowCount: result.rows?.length ?? 0,
          rows: result.rows,
        };
      } catch (error: unknown) {
        const msg = error instanceof Error ? error.message : String(error);
        const errCode = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
        if (msg.includes("does not return data") || errCode === "DB_READ_ONLY_VIOLATION" || msg.includes("Read-only mode")) {
          return {
            success: false,
            error:
              "This tool only supports SELECT queries. Use sqlite_write_query for INSERT/UPDATE/DELETE statements.",
            code: "QUERY_NOT_SELECT",
            category: "validation" as const,
            recoverable: false,
          };
        }
        return formatHandlerError(error);
      }
    },
  };
}
