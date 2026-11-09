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
import { coerceSingleString } from "./schema-coercers.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  ensureSpatialite,
} from "./loader.js";
import {
  SpatialiteQueryOutputSchema,
} from "../../../sqlite/schemas/index.js";
import { stripSqlComments } from "../../../sqlite-helpers.js";
import {
  hasBalancedParentheses,
  validateQuery,
  validateReadOnlySpatialFunctions,
} from "../../../query-validation.js";
import { resolveAliases } from "../../../sqlite/types.js";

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
          statement: "query",
          q: "query",
          sqlQuery: "query",
          sql_query: "query",
          parameters: "params",
          values: "params",
          args: "params",
          queryParams: "params",
          query_params: "params",
          maxRows: "limit",
          max_rows: "limit",
          maxResults: "limit",
          max_results: "limit",
        });
        if (isRecord(aliased) && aliased["query"] !== undefined) {
          const unwrappedQuery = coerceSingleString(aliased["query"]);
          if (typeof unwrappedQuery === "string") {
            aliased["query"] = unwrappedQuery;
          }
        }
        const input = SpatialQuerySchema.parse(aliased);

        ensureSpatialite(adapter);

        let finalQuery = stripSqlComments(input.query).replace(
          /^[\s;]+|[\s;]+$/g,
          "",
        );

        if (finalQuery.length === 0) {
          return formatHandlerError(
            new ValidationError(
              "Query cannot be empty. Provide a valid SELECT query.",
              "VALIDATION_ERROR",
            ),
          );
        }

        // Pre-validate unwrapped query so CTE writes (WITH ... DELETE/INSERT/UPDATE),
        // stacked statements, mutating PRAGMAs, and mutating SpatiaLite functions are caught before subquery wrapping.
        validateQuery(finalQuery, true);
        validateReadOnlySpatialFunctions(finalQuery);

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

        // better-sqlite3 binds JS `number` via sqlite3_bind_double (SQLITE_FLOAT),
        // which causes SpatiaLite C functions (MakePoint, GeomFromText, SetSRID, ST_PointN)
        // that strictly check sqlite3_value_type == SQLITE_INTEGER for SRID/index args to return NULL.
        // Coercing safe integer JS numbers to BigInt binds them as SQLITE_INTEGER while
        // nativeExecuteRead's normalizeSafeIntegerRow converts safe integer outputs back to Number.
        const coerceSpatialParam = (v: unknown): unknown =>
          typeof v === "number" && Number.isSafeInteger(v)
            ? BigInt(Object.is(v, -0) ? 0 : v)
            : v;
        const spatialParams = Array.isArray(input.params)
          ? input.params.map(coerceSpatialParam)
          : input.params !== undefined
            ? Object.fromEntries(
                Object.entries(input.params).map(([k, v]) => [
                  k,
                  coerceSpatialParam(v),
                ]),
              )
            : undefined;

        const result = await adapter.executeReadQuery(finalQuery, spatialParams);
        const rows =
          !isLimitable && Array.isArray(result.rows)
            ? result.rows.slice(0, input.limit)
            : result.rows;

        return {
          success: true,
          rowCount: rows?.length ?? 0,
          rows,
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
