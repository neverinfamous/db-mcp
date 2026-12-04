import {
  WriteQuerySchema,
  WriteQueryValidationSchema,
  WriteQueryCodeModeValidationSchema,
  WriteQueryOutputSchema,
  type WriteQueryInput,
} from "../../schemas/core.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { write } from "../../../../utils/annotations.js";
import { ValidationError, ConflictError } from "../../../../utils/errors/index.js";
import { assertWriteAllowedInContext } from "../../../../codemode/readonly-context.js";
import { stripSqlComments } from "../../../sqlite-helpers.js";
import { extractMainStatementAfterWith, validateQuery } from "../../../query-validation.js";
import { parseLeadingStatement } from "./sql-ast.js";
import {
  stripSqlLiteralsForOcc,
  validateMissingExpectedVersion,
  validatePresentExpectedVersion,
  writeErrorResponse,
} from "./write-query-occ.js";

const ALLOWED_WRITE_PREFIXES = ["INSERT", "UPDATE", "DELETE", "REPLACE"];

const REJECTED_WRITE_PREFIXES = [
  "SELECT",
  "PRAGMA",
  "EXPLAIN",
  "VALUES",
  "CREATE",
  "ALTER",
  "DROP",
  "TRUNCATE",
  "ATTACH",
  "DETACH",
  "VACUUM",
  "REINDEX",
  "ANALYZE",
];

function extractWriteLeadingKeyword(cleanQuery: string): string {
  // Attempt to parse the AST to deterministically identify the primary statement type.
  // This correctly handles complex CTEs, string literals, and nested parentheses
  // without false positives.
  try {
    const stmt = cleanQuery.length > 0 ? parseLeadingStatement(cleanQuery) : undefined;
    if (stmt?.variant !== undefined) {
      const firstWord = stmt.variant.split(" ")[0]?.toUpperCase() ?? "";
      return firstWord === "INSERT" && stmt.action === "replace" ? "REPLACE" : firstWord;
    }
  } catch {
    // Fallback to deterministic CTE-aware extraction if parser fails (e.g., MATERIALIZED or modern SQLite syntax)
  }

  const cleanUpper = cleanQuery.toUpperCase();
  const leading = /^([A-Z]+)/.exec(cleanUpper)?.[1] ?? "";
  if (leading !== "WITH") return leading;

  const mainStmt = extractMainStatementAfterWith(cleanQuery);
  return mainStmt ? (/^([A-Z]+)/.exec(mainStmt.toUpperCase())?.[1] ?? "") : "";
}

function validateWriteStatementType(leadingKeyword: string): Record<string, unknown> | null {
  if (ALLOWED_WRITE_PREFIXES.includes(leadingKeyword)) return null;

  const rejectedPrefix = REJECTED_WRITE_PREFIXES.find((p) => p === leadingKeyword);
  if (rejectedPrefix) {
    return writeErrorResponse(
      new ValidationError(
        `Statement type not allowed: ${rejectedPrefix} is not a DML statement. Use sqlite_read_query for SELECT, or appropriate admin tools for DDL.`,
        "VALIDATION_ERROR",
        {
          suggestion: "Use the appropriate tool for this operation.",
          details: {},
        },
      ),
    );
  }
  return writeErrorResponse(
    new ValidationError(
      "Unrecognized statement type. sqlite_write_query only accepts INSERT, UPDATE, DELETE, or REPLACE statements.",
      "VALIDATION_ERROR",
      {
        suggestion: "Check your query syntax. For SELECT, use sqlite_read_query.",
        details: {},
      },
    ),
  );
}

async function handleWriteQuery(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<unknown> {
  const isCodeMode = context.isCodeMode === true;
  let input: WriteQueryInput;
  try {
    input = isCodeMode
      ? WriteQueryCodeModeValidationSchema.parse(params)
      : WriteQueryValidationSchema.parse(params);
    assertWriteAllowedInContext("sqlite_write_query", context.readonly);
  } catch (error: unknown) {
    return writeErrorResponse(error);
  }

  const cleanQuery =
    input.query.trim().length > 0
      ? stripSqlComments(input.query).replace(/^[;\s]+/, "").trim()
      : "";
  if (cleanQuery.length === 0) {
    return writeErrorResponse(
      new ValidationError(
        "Query cannot be empty. Provide a valid INSERT, UPDATE, DELETE, or REPLACE statement.",
      ),
    );
  }

  const leadingKeyword = extractWriteLeadingKeyword(cleanQuery);
  const typeError = validateWriteStatementType(leadingKeyword);
  if (typeError !== null) return typeError;

  // Pre-validate query safety (stacked statements, unsafe functions, blocked PRAGMAs)
  // before running OCC metadata lookups or WHERE _version checks.
  try {
    validateQuery(input.query, false);
  } catch (error: unknown) {
    return writeErrorResponse(error);
  }

  const { queryForStructure, queryWithoutStringLiterals } =
    stripSqlLiteralsForOcc(cleanQuery);

  const occError =
    input.expectedVersion === undefined
      ? await validateMissingExpectedVersion(
          adapter,
          queryWithoutStringLiterals,
          queryForStructure,
        )
      : validatePresentExpectedVersion(
          leadingKeyword,
          queryForStructure,
          queryWithoutStringLiterals,
        );
  if (occError !== null) return occError;

  try {
    const result = await adapter.executeWriteQuery(cleanQuery, input.params);
    if (result.rowsAffected === 0 && input.expectedVersion !== undefined) {
      return writeErrorResponse(
        new ConflictError(
          `Version conflict or row not found. expectedVersion ${input.expectedVersion} was provided but 0 rows were affected.`,
          "CONFLICT_ERROR",
          {
            conflictType: "version_mismatch_or_not_found",
            suggestion: "Verify the row exists and the version matches.",
          },
        ),
      );
    }

    return {
      success: true,
      rowsAffected: result.rowsAffected,
      rows: result.rows,
      executionTimeMs: result.executionTimeMs,
    };
  } catch (error: unknown) {
    return writeErrorResponse(error);
  }
}

/**
 * Execute a write SQL query (INSERT, UPDATE, DELETE)
 */
export function createWriteQueryTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_write_query",
    description:
      "Execute an INSERT, UPDATE, or DELETE query. Returns affected row count. Use parameter binding for safety.",
    group: "core",
    inputSchema: WriteQuerySchema,
    outputSchema: WriteQueryOutputSchema,
    requiredScopes: ["write"],
    annotations: write("Write Query"),
    handler: (params: unknown, context: RequestContext) =>
      handleWriteQuery(adapter, params, context),
  };
}
