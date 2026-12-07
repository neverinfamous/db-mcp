import {
  ReadQuerySchema,
  ReadQueryValidationSchema,
  ReadQueryCodeModeValidationSchema,
  ReadQueryOutputSchema,
  type ReadQueryInput,
} from "../../schemas/core.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { getAuthContext } from "../../../../auth/auth-context.js";
import { readOnly } from "../../../../utils/annotations.js";
import { formatHandlerError, ValidationError } from "../../../../utils/errors/index.js";
import { buildProgressContext } from "../../../../utils/progress-utils.js";
import { streamResultRows } from "../../../../utils/stream-utils.js";
import { stripSqlComments } from "../../../sqlite-helpers.js";
import {
  extractMainStatementAfterWith,
  hasBalancedParentheses,
  validateQuery,
} from "../../../query-validation.js";
import { parseLeadingStatement } from "./sql-ast.js";

const READ_ONLY_PRAGMAS = new Set([
  "table_info",
  "table_xinfo",
  "table_list",
  "index_list",
  "index_info",
  "index_xinfo",
  "foreign_key_list",
  "foreign_key_check",
  "collation_list",
  "database_list",
  "compile_options",
  "function_list",
  "module_list",
  "pragma_list",
  "data_version",
  "integrity_check",
  "quick_check",
  "page_count",
  "page_size",
  "schema_version",
  "user_version",
  "freelist_count",
  "max_page_count",
  "journal_mode",
  "synchronous",
  "locking_mode",
  "encoding",
  "application_id",
  "auto_vacuum",
  "cache_size",
  "foreign_keys",
  "wal_autocheckpoint",
  "secure_delete",
  "busy_timeout",
  "mmap_size",
  "temp_store",
]);

const READ_ONLY_PRAGMA_FUNCTIONS = new Set([
  "table_info",
  "table_xinfo",
  "table_list",
  "index_list",
  "index_info",
  "index_xinfo",
  "foreign_key_list",
  "foreign_key_check",
  "collation_list",
  "database_list",
  "compile_options",
  "function_list",
  "module_list",
  "pragma_list",
  "integrity_check",
  "quick_check",
]);

const ALLOWED_READ_PREFIX_RES = [
  "SELECT",
  "PRAGMA",
  "EXPLAIN",
  "WITH",
  "VALUES",
].map((p) => new RegExp(`^${p}\\b`));

const REJECTED_READ_PREFIX_RES: readonly { prefix: string; re: RegExp }[] =
  [
    "INSERT",
    "UPDATE",
    "DELETE",
    "REPLACE",
    "CREATE",
    "ALTER",
    "DROP",
    "TRUNCATE",
    "VACUUM",
    "REINDEX",
    "ANALYZE",
    "ATTACH",
    "DETACH",
  ].map((prefix) => ({ prefix, re: new RegExp(`^${prefix}\\b`) }));

function readErrorResponse(error: unknown): Record<string, unknown> {
  return {
    ...formatHandlerError(error),
    rowCount: 0,
    rows: [],
  };
}

function validateReadOnlyPragma(sqlWithoutComments: string): Record<string, unknown> | null {
  // Assignment form (PRAGMA [schema.]name = ...) is always mutating
  if (
    /^PRAGMA\s+(?:(?:[a-zA-Z0-9_]+|["'`[][^"'`\]]+["'`\]])\s*\.\s*)?(?:[a-zA-Z0-9_]+|["'`[][^"'`\]]+["'`\]])\s*=/i.test(
      sqlWithoutComments,
    )
  ) {
    return readErrorResponse(
      new ValidationError(
        "Mutating PRAGMA not allowed in sqlite_read_query. Use admin tools to change database settings.",
      ),
    );
  }

  const match =
    /^PRAGMA\s+(?:(?:[a-zA-Z0-9_]+|["'`[][^"'`\]]+["'`\]])\s*\.\s*)?(?:([a-zA-Z0-9_]+)|["'`[]([^"'`\]]+)["'`\]])(\s*\()?/i.exec(
      sqlWithoutComments,
    );
  if (!match) {
    return readErrorResponse(
      new ValidationError("Invalid PRAGMA format in sqlite_read_query."),
    );
  }

  const pragmaName = (match[1] ?? match[2] ?? "").toLowerCase();
  const hasParenCall = Boolean(match[3]);
  if (!READ_ONLY_PRAGMAS.has(pragmaName)) {
    return readErrorResponse(
      new ValidationError(
        `PRAGMA ${pragmaName} is not allowed in sqlite_read_query. Only read-only PRAGMAs are permitted. Use admin tools to change database settings.`,
      ),
    );
  }
  if (hasParenCall && !READ_ONLY_PRAGMA_FUNCTIONS.has(pragmaName)) {
    return readErrorResponse(
      new ValidationError(
        `Mutating PRAGMA '${pragmaName}' is blocked in sqlite_read_query. Use admin tools to change database settings.`,
      ),
    );
  }
  return null;
}

function isAllowedReadStatement(
  sqlWithoutComments: string,
  cleanUpper: string,
  mainStmtAfterWith: string | null,
): boolean {
  // Attempt to parse the AST to deterministically identify SELECT/PRAGMA/EXPLAIN/WITH statements
  try {
    const stmt = parseLeadingStatement(sqlWithoutComments);
    const variant = stmt?.variant?.toLowerCase();
    if (variant === "select" || variant === "pragma" || variant === "values") {
      return true;
    }
  } catch {
    // Fallback to string-walking heuristic if parser fails (e.g., modern SQLite syntax)
  }

  const hasAllowedPrefix = ALLOWED_READ_PREFIX_RES.some((re) =>
    re.test(cleanUpper),
  );
  if (!hasAllowedPrefix) return false;

  // CTE safety: WITH can prefix writes (WITH ... INSERT/UPDATE/DELETE).
  // Only allow WITH when the main statement after CTEs is SELECT, EXPLAIN, or VALUES.
  if (/^WITH\b/.test(cleanUpper)) {
    if (
      mainStmtAfterWith === null ||
      (!/^SELECT\b/.test(mainStmtAfterWith) &&
        !/^EXPLAIN\b/.test(mainStmtAfterWith) &&
        !/^VALUES\b/.test(mainStmtAfterWith))
    ) {
      return false;
    }
  }
  return true;
}

function buildDisallowedReadStatementError(
  cleanUpper: string,
  mainStmtAfterWith: string | null,
): Record<string, unknown> {
  const checkTarget = mainStmtAfterWith ?? cleanUpper;
  const rejectedEntry = REJECTED_READ_PREFIX_RES.find(({ re }) =>
    re.test(checkTarget),
  );
  const message = rejectedEntry
    ? `Statement type not allowed: ${rejectedEntry.prefix} is not a SELECT query. Use sqlite_write_query for INSERT, UPDATE, or DELETE, or appropriate admin tools for DDL.`
    : "Statement type not allowed in sqlite_read_query. Only SELECT, PRAGMA, EXPLAIN, or WITH statements are permitted.";
  return readErrorResponse(
    new ValidationError(message, "VALIDATION_ERROR", {
      suggestion:
        "Check your query syntax. For DML or DDL operations, use sqlite_write_query or appropriate admin tools.",
      details: {},
    }),
  );
}

function parseReadQueryCursor(cursor: string): number {
  try {
    const cursorData: unknown = JSON.parse(
      Buffer.from(cursor, "base64").toString("utf8"),
    );
    if (
      typeof cursorData === "object" &&
      cursorData !== null &&
      "offset" in cursorData &&
      typeof cursorData.offset === "number" &&
      Number.isSafeInteger(cursorData.offset) &&
      cursorData.offset >= 0
    ) {
      return cursorData.offset;
    }
  } catch {
    // Fall through to structured cursor validation error
  }
  throw new ValidationError("Invalid cursor format", "VALIDATION_ERROR", {
    suggestion: "Use the nextCursor value returned from a previous query.",
    details: {},
  });
}

function trimTrailingSemicolons(sql: string): string {
  let end = sql.length;
  while (end > 0) {
    const ch = sql[end - 1];
    if (ch === ";" || (ch !== undefined && /\s/.test(ch))) {
      end--;
    } else {
      break;
    }
  }
  return end === sql.length ? sql : sql.slice(0, end);
}

function prepareValidatedReadQuery(sqlWithoutComments: string): string {
  // Normalize: trailing whitespace and semicolons (comments & leading ';' already stripped)
  const finalQuery = trimTrailingSemicolons(sqlWithoutComments);

  // Pre-validate the unwrapped query so stacked statements (e.g., SELECT 1; VALUES (2))
  // and mutating SpatiaLite functions are caught before subquery wrapping.
  // validateQuery(finalQuery, true) enforces validateReadOnlySpatialFunctions in the same scan.
  validateQuery(finalQuery, true);

  if (!hasBalancedParentheses(finalQuery)) {
    throw new ValidationError(
      "Invalid query: unbalanced parentheses or unclosed literal in SQL query",
      "VALIDATION_ERROR",
      { details: { sql: finalQuery } },
    );
  }
  return finalQuery;
}

function redactDatabaseListRows(
  rows: Record<string, unknown>[] | undefined,
  finalQuery: string,
): Record<string, unknown>[] | undefined {
  const authCtx = getAuthContext();
  const isDatabaseListPragma =
    /^\s*PRAGMA(?:\s+|(?=["'`[]))(?:(?:"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]|[A-Za-z_][A-Za-z0-9_$]*)\s*\.\s*)?["'`[]?database_list["'`\]]?(?:\s*\(|\s*;?\s*$)/i.test(
      stripSqlComments(finalQuery),
    );
  if (
    !authCtx ||
    !authCtx.authenticated ||
    authCtx.scopes.includes("admin") ||
    authCtx.scopes.includes("full") ||
    !isDatabaseListPragma ||
    !Array.isArray(rows)
  ) {
    return rows;
  }
  return rows.map((row) => {
    let updated: Record<string, unknown> | undefined;
    for (const key of Object.keys(row)) {
      if (key.toLowerCase() !== "file") continue;
      const fileVal = row[key];
      if (typeof fileVal === "string" && fileVal !== "" && fileVal !== ":memory:") {
        updated ??= { ...row };
        updated[key] = "<redacted>";
      }
    }
    return updated ?? row;
  });
}

async function executeValidatedReadQuery(
  adapter: SqliteAdapter,
  input: ReadQueryInput,
  sqlWithoutComments: string,
  isCodeMode: boolean,
  cleanUpper: string,
  context: RequestContext,
): Promise<unknown> {
  let finalQuery = prepareValidatedReadQuery(sqlWithoutComments);

  const offset = input.cursor ? parseReadQueryCursor(input.cursor) : 0;

  // Inject a safety limit to prevent OOM or event loop blocking
  // on massive tables, especially critical for the WASM backend.
  // Only apply to SELECT/WITH/VALUES — PRAGMA and EXPLAIN don't support LIMIT.
  const isLimitable =
    cleanUpper.startsWith("SELECT") ||
    cleanUpper.startsWith("WITH") ||
    cleanUpper.startsWith("VALUES");

  const limit = input.limit ?? 50;
  if (isLimitable) {
    // Wrap in a subquery to strictly enforce the limit (+1 lookahead for accurate nextCursor).
    // This safely allows the inner query to have its own LIMIT, ORDER BY, or comments.
    // Modern SQLite (3.8.3+) natively supports CTEs inside subqueries.
    finalQuery = `SELECT * FROM (\n${finalQuery}\n) LIMIT ${limit + 1}`;
    if (offset > 0) {
      finalQuery = `${finalQuery} OFFSET ${offset}`;
    }
  }

  const result = await adapter.executeReadQuery(finalQuery, input.params);

  let nextCursor: string | undefined;
  let rows = redactDatabaseListRows(result.rows, finalQuery);
  if (isLimitable && rows !== undefined && rows.length > limit) {
    rows = rows.slice(0, limit);
    nextCursor = Buffer.from(
      JSON.stringify({ offset: offset + limit }),
    ).toString("base64");
  }

  // Handle streaming if requested and a progressToken is available
  // Note: Code Mode explicitly degrades gracefully to full buffering.
  if (input.stream && !isCodeMode) {
    const progressCtx = buildProgressContext(context);
    if (progressCtx) {
      const chunksEmitted = await streamResultRows(
        progressCtx,
        rows ?? [],
        input.chunkSize,
      );
      return {
        success: true,
        rowCount: rows?.length ?? 0,
        nextCursor,
        executionTimeMs: result.executionTimeMs,
        streamed: true,
        chunksEmitted,
      };
    }
  }

  return {
    success: true,
    rowCount: rows?.length ?? 0,
    rows,
    nextCursor,
    executionTimeMs: result.executionTimeMs,
  };
}

async function handleReadQuery(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<unknown> {
  const isCodeMode = context.isCodeMode === true;
  let input: ReadQueryInput;
  try {
    input = isCodeMode
      ? ReadQueryCodeModeValidationSchema.parse(params)
      : ReadQueryValidationSchema.parse(params);
  } catch (error: unknown) {
    return readErrorResponse(error);
  }

  const trimmedQuery = input.query.trim();
  const sqlWithoutComments =
    trimmedQuery.length > 0
      ? stripSqlComments(trimmedQuery).replace(/^[;\s]+/, "").trim()
      : "";
  if (sqlWithoutComments.length === 0) {
    return readErrorResponse(
      new ValidationError(
        "Query cannot be empty. Provide a valid SELECT, PRAGMA, EXPLAIN, or WITH statement.",
      ),
    );
  }

  if (/^PRAGMA\b/i.test(sqlWithoutComments)) {
    const pragmaError = validateReadOnlyPragma(sqlWithoutComments);
    if (pragmaError !== null) return pragmaError;
  }

  const cleanUpper = sqlWithoutComments.toUpperCase();
  const mainStmtAfterWith = /^WITH\b/.test(cleanUpper)
    ? (extractMainStatementAfterWith(sqlWithoutComments)?.toUpperCase() ?? null)
    : null;

  if (!isAllowedReadStatement(sqlWithoutComments, cleanUpper, mainStmtAfterWith)) {
    return buildDisallowedReadStatementError(cleanUpper, mainStmtAfterWith);
  }

  try {
    return await executeValidatedReadQuery(
      adapter,
      input,
      sqlWithoutComments,
      isCodeMode,
      cleanUpper,
      context,
    );
  } catch (error: unknown) {
    return readErrorResponse(error);
  }
}

/**
 * Execute a read-only SQL query
 */
export function createReadQueryTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_read_query",
    description:
      "Execute a SELECT query on the SQLite database. Returns rows as JSON. Use parameter binding for safety.",
    group: "core",
    inputSchema: ReadQuerySchema,
    outputSchema: ReadQueryOutputSchema,
    requiredScopes: ["read"],
    annotations: { ...readOnly("Read Query"), idempotentHint: true },
    handler: (params: unknown, context: RequestContext) =>
      handleReadQuery(adapter, params, context),
  };
}
