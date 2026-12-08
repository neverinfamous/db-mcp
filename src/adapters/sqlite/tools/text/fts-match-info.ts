/**
 * FTS5 Match Info Tool
 *
 * Retrieves FTS5 match ranking information using BM25 or rank.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import {
  formatHandlerError,
  type ErrorResponse,
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  FtsMatchInfoSchema,
  FtsMatchInfoValidationSchema,
  FtsMatchInfoCodeModeValidationSchema,
  FtsSearchOutputSchema,
} from "../../schemas/fts.js";
import { unwrapFtsMatchInfoCodeModeContainer } from "../../schemas/fts/match-info-unwrap.js";
import { sanitizeCleanRow, sanitizeFtsQuery } from "./helpers.js";
import {
  isFts5Available,
  isFts5UnavailableError,
  createFts5UnavailableError,
  throwFts5UnavailableError,
  resolveFtsTableTarget,
  verifyFts5Table,
  isFtsAllColumnsWildcard,
  resolveFtsColumn,
  handleFtsQueryError,
} from "./fts-utils.js";
import {
  isPlainRecord,
  isPositionalFtsMatchOrHeadlineInput,
  resolveFtsTableOrQualifiedColumn,
  buildFtsSelectColumns,
} from "./fts-search-helpers.js";
import {
  recoverPositionalFtsMatchInfoFailure,
  shiftPositionalFtsMatchInfoParams,
} from "./fts-match-headline-helpers.js";

type MatchInfoParsed = ReturnType<typeof FtsMatchInfoValidationSchema.parse>;

interface MatchInfoErrorState {
  rawTableName: string;
  createSql: string;
  resolvedTarget?: { schema: string; table: string };
}

interface MatchInfoResolvedTarget {
  input: MatchInfoParsed;
  resolved: { schema: string; table: string; displayTable: string };
  createSql: string;
}

async function resolveMatchInfoTargetWithFallback(
  adapter: SqliteAdapter,
  effectiveParams: unknown,
  initialInput: MatchInfoParsed,
  isCodeMode: boolean,
  isPositionalFts: boolean,
  validationParse: (val: unknown) => MatchInfoParsed,
): Promise<MatchInfoResolvedTarget> {
  try {
    const resolved = await resolveFtsTableTarget(
      adapter,
      initialInput.table,
      initialInput.schema,
      isCodeMode,
    );
    const createSql = await verifyFts5Table(
      adapter,
      resolved.displayTable,
      resolved,
    );
    return { input: initialInput, resolved, createSql };
  } catch (err: unknown) {
    if (isPositionalFts) {
      return await recoverPositionalFtsMatchInfoFailure(
        adapter,
        effectiveParams,
        initialInput,
        validationParse,
        err,
      );
    }
    const canDeriveQualified =
      isCodeMode &&
      err instanceof ResourceNotFoundError &&
      initialInput.columns === undefined &&
      (initialInput.table.includes(".") ||
        (initialInput.schema?.includes(".") ?? false));
    if (!canDeriveQualified) {
      throw err;
    }
    try {
      const derivedRes = await resolveFtsTableOrQualifiedColumn(
        adapter,
        initialInput.table,
        initialInput.schema,
        true,
      );
      if (derivedRes.derivedColumn === undefined) {
        throw err;
      }
      const nextInput: MatchInfoParsed = {
        ...initialInput,
        schema: derivedRes.resolved.schema,
        table: derivedRes.resolved.table,
        columns: [derivedRes.derivedColumn],
      };
      return {
        input: nextInput,
        resolved: derivedRes.resolved,
        createSql: derivedRes.createSql,
      };
    } catch {
      throw err;
    }
  }
}

function resolveMatchInfoCanonicalColumns(
  input: MatchInfoParsed,
  resolved: { schema: string; table: string; displayTable: string },
  validColumnsSearch: string[],
  createSql: string,
): string[] | undefined {
  if (!input.columns || input.columns.length === 0) {
    return undefined;
  }
  const effectiveTableSchema = resolved.schema || "main";
  let hasWildcardAll = false;
  const resolvedCols: string[] = [];
  for (const col of input.columns) {
    if (
      isFtsAllColumnsWildcard(
        col,
        validColumnsSearch,
        resolved.table,
        effectiveTableSchema,
      )
    ) {
      hasWildcardAll = true;
    } else {
      resolvedCols.push(
        resolveFtsColumn(
          col,
          validColumnsSearch,
          resolved.table,
          effectiveTableSchema,
        ).bareCol,
      );
    }
  }
  if (hasWildcardAll) {
    return undefined;
  }
  if (
    input.query.trim() !== "*" &&
    /\bdetail\s*=\s*['"]?none['"]?(?:\s*,|\s*\))/i.test(createSql)
  ) {
    throw new ValidationError(
      `FTS5 column queries are not supported on table '${resolved.displayTable}' because it was created with detail=none`,
      "VALIDATION_ERROR",
      {
        suggestion:
          "Omit the 'columns' filter or recreate the FTS5 table with detail='full' or detail='column'.",
      },
    );
  }
  return resolvedCols;
}

function validateMatchInfoBm25Weights(
  input: MatchInfoParsed,
  validColumnCount: number,
): void {
  if (input.bm25Weights === undefined) {
    return;
  }
  if (input.format !== "bm25") {
    throw new ValidationError(
      "bm25Weights can only be used when format is 'bm25'",
    );
  }
  if (input.bm25Weights.length !== validColumnCount) {
    throw new ValidationError(
      `bm25Weights length (${String(input.bm25Weights.length)}) does not match FTS table columns count (${String(validColumnCount)})`,
    );
  }
}

async function runMatchInfoQuery(
  adapter: SqliteAdapter,
  input: MatchInfoParsed,
  resolved: { schema: string; table: string },
  safeTable: string,
  safeTableBaseName: string,
  validColumnsSearch: string[],
  canonicalColumns: string[] | undefined,
): Promise<Record<string, unknown>> {
  const rankAlias = input.format === "bm25" ? "bm25" : "rank";
  const offset = input.offset ?? 0;
  const offsetClause = offset > 0 ? ` OFFSET ${String(offset)}` : "";
  const selectCols = buildFtsSelectColumns(
    input.includeRowData,
    validColumnsSearch,
  );

  // Handle wildcard/list-all query - skip MATCH and return all rows with 0 score
  if (input.query.trim() === "*") {
    const sql = `SELECT ${selectCols}, 0 as ${rankAlias} FROM ${safeTable} ORDER BY rowid LIMIT ${String(input.limit)}${offsetClause}`;
    const result = await adapter.executeReadQuery(sql, []);
    if (result.rows) {
      for (const row of result.rows) {
        sanitizeCleanRow(row);
      }
    }
    return {
      success: true,
      rowCount: result.rows?.length ?? 0,
      results: result.rows ?? [],
    };
  }

  const sanitizedQuery = sanitizeFtsQuery(input.query, validColumnsSearch);
  if (!sanitizedQuery) {
    return { success: true, rowCount: 0, results: [] };
  }
  const queryEscaped = sanitizedQuery.replace(/'/g, "''");
  let matchExpr = `${safeTableBaseName} MATCH '${queryEscaped}'`;
  if (canonicalColumns && canonicalColumns.length > 0) {
    const sanitizedColumns = canonicalColumns.map((c) =>
      quoteSingleIdentifier(c).replace(/'/g, "''"),
    );
    const colFilter = sanitizedColumns
      .map((c) => `${c}:(${queryEscaped})`)
      .join(" OR ");
    matchExpr = `${safeTableBaseName} MATCH '${colFilter}'`;
  }

  let rankExpr = "rank";
  if (input.format === "bm25") {
    rankExpr =
      input.bm25Weights && input.bm25Weights.length > 0
        ? `bm25(${safeTableBaseName}, ${input.bm25Weights.join(", ")})`
        : `bm25(${safeTableBaseName})`;
  }

  const qualifiedSelectCols = buildFtsSelectColumns(
    input.includeRowData,
    validColumnsSearch,
    safeTableBaseName,
  );
  const sql = `WITH top_ids AS MATERIALIZED (SELECT rowid AS __mcp_fts_rid__, ${rankExpr} AS __mcp_fts_score__ FROM ${safeTable} WHERE ${matchExpr} ORDER BY __mcp_fts_score__ LIMIT ${String(input.limit)}${offsetClause}) SELECT ${qualifiedSelectCols}, top_ids.__mcp_fts_score__ as ${rankAlias} FROM top_ids CROSS JOIN ${safeTable} WHERE ${safeTableBaseName}.rowid = top_ids.__mcp_fts_rid__ AND ${matchExpr} ORDER BY top_ids.__mcp_fts_score__`;
  const result = await adapter.executeReadQuery(sql, []);
  if (result.rows) {
    for (const row of result.rows) {
      sanitizeCleanRow(row);
    }
  }
  return {
    success: true,
    rowCount: result.rows?.length ?? 0,
    results: result.rows ?? [],
    schema: resolved.schema,
  };
}

async function executeFtsMatchInfo(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
  errState: MatchInfoErrorState,
): Promise<Record<string, unknown>> {
  const validationSchema = isCodeMode
    ? FtsMatchInfoCodeModeValidationSchema
    : FtsMatchInfoValidationSchema;
  const isPositionalFts =
    isCodeMode && isPositionalFtsMatchOrHeadlineInput(params);

  let effectiveParams: unknown = params;
  if (isPositionalFts) {
    if (!isPlainRecord(effectiveParams)) {
      effectiveParams = unwrapFtsMatchInfoCodeModeContainer(effectiveParams);
    }
    effectiveParams = await shiftPositionalFtsMatchInfoParams(
      adapter,
      effectiveParams,
    );
  }

  const initialInput = validationSchema.parse(effectiveParams);
  errState.rawTableName = initialInput.table;

  if (!isFts5Available(adapter)) {
    throwFts5UnavailableError();
  }

  const target = await resolveMatchInfoTargetWithFallback(
    adapter,
    effectiveParams,
    initialInput,
    isCodeMode,
    isPositionalFts,
    (val) => validationSchema.parse(val),
  );
  const { input, resolved, createSql } = target;
  errState.createSql = createSql;
  errState.rawTableName = resolved.displayTable;
  errState.resolvedTarget = { schema: resolved.schema, table: resolved.table };

  const safeTableBaseName = quoteSingleIdentifier(resolved.table);
  const safeTable = resolved.schema
    ? `${quoteSingleIdentifier(resolved.schema)}.${safeTableBaseName}`
    : safeTableBaseName;

  const pragmaSchemaValid = resolved.schema
    ? `${quoteSingleIdentifier(resolved.schema)}.`
    : "";
  const colResultValidCols = await adapter.executeReadQuery(
    `PRAGMA ${pragmaSchemaValid}table_info(${safeTableBaseName})`,
    [],
  );
  const validColumnsSearch = (colResultValidCols.rows ?? []).map((r) =>
    String(r["name"]),
  );

  const canonicalColumns = resolveMatchInfoCanonicalColumns(
    input,
    resolved,
    validColumnsSearch,
    createSql,
  );
  validateMatchInfoBm25Weights(input, validColumnsSearch.length);

  if (input.columns?.length === 0) {
    return { success: true, rowCount: 0, results: [] };
  }

  const queryRes = await runMatchInfoQuery(
    adapter,
    input,
    resolved,
    safeTable,
    safeTableBaseName,
    validColumnsSearch,
    canonicalColumns,
  );
  const out: Record<string, unknown> = {};
  for (const k in queryRes) {
    if (Object.hasOwn(queryRes, k) && k !== "schema") {
      out[k] = queryRes[k];
    }
  }
  return out;
}

async function handleFtsMatchInfo(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  const errState: MatchInfoErrorState = {
    rawTableName: "",
    createSql: "",
  };
  try {
    return await executeFtsMatchInfo(
      adapter,
      params,
      context.isCodeMode === true,
      errState,
    );
  } catch (error: unknown) {
    if (isFts5UnavailableError(error)) {
      return formatHandlerError(createFts5UnavailableError());
    }
    return formatHandlerError(
      await handleFtsQueryError(
        error,
        adapter,
        errState.rawTableName,
        errState.createSql,
        errState.resolvedTarget,
      ),
    );
  }
}

/**
 * Get FTS match info/ranking
 */
export function createFtsMatchInfoTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_fts_match_info",
    description: "Get FTS5 match ranking information using bm25.",
    group: "text",
    inputSchema: FtsMatchInfoSchema,
    outputSchema: FtsSearchOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("FTS Match Info"),
    handler: (params: unknown, context: RequestContext) =>
      handleFtsMatchInfo(adapter, params, context),
  };
}
