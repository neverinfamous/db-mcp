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
import { trimSpacesAndSemicolons } from "../../../../utils/sql-comments.js";
import {
  SpatialQueryCodeModeValidationSchema,
  SpatialQuerySchema,
  SpatialQueryValidationSchema,
} from "./schemas.js";
import {
  requireSpatialiteLoaded,
} from "./loader.js";
import {
  SpatialiteQueryOutputSchema,
} from "../../../sqlite/schemas/index.js";
import { stripSqlComments } from "../../../sqlite-helpers.js";
import {
  hasBalancedParentheses,
  redactDatabaseListRows,
  validateQuery,
} from "../../../query-validation.js";

function coerceSpatialBindParam(value: unknown): unknown {
  if (typeof value === "number" && Number.isSafeInteger(value)) {
    return BigInt(Object.is(value, -0) ? 0 : value);
  }
  return value;
}

function buildSpatialBindParams(
  params: unknown[] | Record<string, unknown> | undefined,
): unknown[] | Record<string, unknown> | undefined {
  if (Array.isArray(params)) {
    return params.map(coerceSpatialBindParam);
  }
  if (params === undefined) {
    return undefined;
  }
  return Object.fromEntries(
    Object.entries(params).map(([k, v]) => [k, coerceSpatialBindParam(v)]),
  );
}

function formatSpatialQueryCatchError(error: unknown): Record<string, unknown> {
  const msg = error instanceof Error ? error.message : String(error);
  const errCode =
    typeof error === "object" && error !== null && "code" in error
      ? error.code
      : undefined;
  if (
    msg.includes("does not return data") ||
    errCode === "DB_READ_ONLY_VIOLATION" ||
    msg.includes("Read-only mode")
  ) {
    return {
      success: false,
      error:
        "This tool only supports SELECT queries. Use sqlite_write_query for INSERT/UPDATE/DELETE statements.",
      code: "QUERY_NOT_SELECT",
      category: "validation" as const,
      recoverable: false,
    };
  }
  return { ...formatHandlerError(error) };
}

function prepareSpatialReadSql(rawQuery: string, limit: number): {
  finalQuery: string;
  isLimitable: boolean;
} {
  let finalQuery = trimSpacesAndSemicolons(stripSqlComments(rawQuery));
  if (finalQuery.length === 0) {
    throw new ValidationError(
      "Query cannot be empty. Provide a valid SELECT query.",
      "VALIDATION_ERROR",
    );
  }

  // Pre-validate unwrapped query so CTE writes (WITH ... DELETE/INSERT/UPDATE),
  // stacked statements, mutating PRAGMAs, and mutating SpatiaLite functions are caught before subquery wrapping.
  // validateQuery(finalQuery, true) enforces validateReadOnlySpatialFunctions in the same scan.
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
    finalQuery = `SELECT * FROM (\n${finalQuery}\n) LIMIT ${limit}`;
  }
  return { finalQuery, isLimitable };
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
        const isCodeMode = _context.isCodeMode === true;
        const input = isCodeMode
          ? SpatialQueryCodeModeValidationSchema.parse(params)
          : SpatialQueryValidationSchema.parse(params);

        requireSpatialiteLoaded(adapter);
        const { finalQuery, isLimitable } = prepareSpatialReadSql(
          input.query,
          input.limit,
        );
        const spatialParams = buildSpatialBindParams(input.params);
        const result = await adapter.executeReadQuery(
          finalQuery,
          spatialParams,
        );
        const rows = redactDatabaseListRows(
          !isLimitable && Array.isArray(result.rows)
            ? result.rows.slice(0, input.limit)
            : result.rows,
          finalQuery,
        );

        return {
          success: true,
          rowCount: rows?.length ?? 0,
          rows,
        };
      } catch (error: unknown) {
        return formatSpatialQueryCatchError(error);
      }
    },
  };
}
