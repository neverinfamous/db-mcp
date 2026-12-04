/**
 * Text Search and Analysis Tools
 *
 * Fuzzy matching, phonetic search, and advanced combined search.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import {
  formatHandlerError,
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
import {
  FuzzySearchOutputSchema,
  SoundexOutputSchema,
  FuzzyMatchSchema,
  PhoneticMatchSchema,
} from "../../schemas/text.js";
import { metaphone, soundex } from "./formatting.js";
import { isJsonbSupported } from "../../json-utils.js";
import {
  getTableColumnSet,
  formatRegexTable,
  resolveBareColumnName,
  buildRegexSelectSql,
  buildRegexWhereClause,
} from "./helpers.js";
import {
  resolveFuzzyMatchRequest,
  resolvePhoneticMatchRequest,
} from "./search-query.js";
import {
  validateZeroMatchWhereClause,
  collectFuzzyMatches,
  collectPhoneticMatches,
} from "./search-helpers.js";

interface SearchColumnContext {
  table: string;
  existingColumns: Set<string>;
  colName: string;
  column: string;
  extraWhereSql: string;
  whereParams: unknown[];
}

async function prepareTextSearchColumnContext(
  adapter: SqliteAdapter,
  rawTable: string,
  tableCheck: { schema: string; table: string },
  resolvedCol: string,
  filterInput: Parameters<typeof buildRegexWhereClause>[4],
): Promise<SearchColumnContext> {
  const table = formatRegexTable(rawTable, tableCheck);
  const existingColumns = await getTableColumnSet(adapter, tableCheck);
  const colName = resolveBareColumnName(
    resolvedCol,
    tableCheck.table,
    existingColumns,
    tableCheck.schema,
  );
  const column =
    !existingColumns.has(colName.toLowerCase()) &&
    ["rowid", "_rowid_", "oid"].includes(colName.toLowerCase())
      ? colName.toLowerCase()
      : quoteSingleIdentifier(colName);

  const { whereSql: extraWhereSql, whereParams } = await buildRegexWhereClause(
    adapter,
    rawTable,
    table,
    tableCheck.table,
    filterInput,
    existingColumns,
  );
  return {
    table,
    existingColumns,
    colName,
    column,
    extraWhereSql,
    whereParams,
  };
}

function formatTextSearchColExpr(column: string): string {
  return isJsonbSupported()
    ? `CASE WHEN typeof(${column}) = 'blob' AND COALESCE(json_valid(${column}, 8), 0) = 1 THEN json(${column}) WHEN typeof(${column}) = 'integer' AND (${column} > 9007199254740991 OR ${column} < -9007199254740991) THEN CAST(${column} AS TEXT) ELSE ${column} END`
    : `CASE WHEN typeof(${column}) = 'integer' AND (${column} > 9007199254740991 OR ${column} < -9007199254740991) THEN CAST(${column} AS TEXT) ELSE ${column} END`;
}

async function executeTextSearchColumnQuery(
  adapter: SqliteAdapter,
  table: string,
  tableCheck: { schema: string; table: string },
  column: string,
  selectExpr: string,
  extraWhereSql: string,
  whereParams: unknown[],
): Promise<Record<string, unknown>[]> {
  const queryParams: unknown[] = [];
  const baseSql = await buildRegexSelectSql(
    adapter,
    table,
    tableCheck,
    selectExpr,
  );
  const whereParts = [`${column} IS NOT NULL`];
  if (extraWhereSql !== "") {
    whereParts.push(`(${extraWhereSql})`);
    queryParams.push(...whereParams);
  }
  const result = await adapter.executeReadQuery(
    `${baseSql} WHERE ${whereParts.join(" AND ")} LIMIT 10000`,
    queryParams,
  );
  return result.rows ?? [];
}

async function runFuzzyQueryAndFormatResponse(
  adapter: SqliteAdapter,
  input: Awaited<ReturnType<typeof resolveFuzzyMatchRequest>>["input"],
  tableCheck: { schema: string; table: string },
  ctx: SearchColumnContext,
  searchTokens: string[],
): Promise<Record<string, unknown>> {
  const colExpr = formatTextSearchColExpr(ctx.column);
  const fuzzyValAlias = ctx.existingColumns.has("__mcp_fuzzy_value__")
    ? "__mcp_internal_fuzzy_val_99__"
    : "__mcp_fuzzy_value__";
  const rows = await executeTextSearchColumnQuery(
    adapter,
    ctx.table,
    tableCheck,
    ctx.column,
    `${colExpr} AS ${fuzzyValAlias}`,
    ctx.extraWhereSql,
    ctx.whereParams,
  );

  const matches = collectFuzzyMatches(
    rows,
    fuzzyValAlias,
    ctx.colName,
    input.search,
    searchTokens,
    input.tokenize,
    input.maxDistance,
  );
  matches.sort((a, b) => a.distance - b.distance);
  const startIdx = input.offset ?? 0;

  return {
    success: true,
    matchCount: matches.length,
    tokenized: input.tokenize,
    matches: matches.slice(startIdx, startIdx + input.limit),
  };
}

async function handleFuzzyMatch(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    const { input, tableCheck, resolvedCol } = await resolveFuzzyMatchRequest(
      adapter,
      params,
      context.isCodeMode === true,
    );

    const colCtx = await prepareTextSearchColumnContext(
      adapter,
      input.table,
      tableCheck,
      resolvedCol,
      input,
    );

    const searchTokens = input.tokenize
      ? input.search
          .split(/[\s\p{P}]+/u)
          .filter((t) => t.length > 0)
          .slice(0, 50)
      : [];

    if (
      input.search.length === 0 ||
      (input.tokenize && searchTokens.length === 0)
    ) {
      await validateZeroMatchWhereClause(
        adapter,
        colCtx.table,
        tableCheck,
        colCtx.extraWhereSql,
        colCtx.whereParams,
      );
      return {
        success: true,
        matchCount: 0,
        tokenized: input.tokenize,
        matches: [],
      };
    }

    return await runFuzzyQueryAndFormatResponse(
      adapter,
      input,
      tableCheck,
      colCtx,
      searchTokens,
    );
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

export function createFuzzyMatchTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_fuzzy_match",
    description:
      "Find fuzzy matches using Levenshtein distance. By default, splits values into tokens and matches against each word (use tokenize:false to match entire value). Use maxDistance 1-3 for similar-length strings.",
    group: "text",
    inputSchema: FuzzyMatchSchema,
    outputSchema: FuzzySearchOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Fuzzy Match"),
    handler: (params: unknown, context: RequestContext) =>
      handleFuzzyMatch(adapter, params, context),
  };
}

async function runPhoneticQueryAndFormatResponse(
  adapter: SqliteAdapter,
  input: Awaited<ReturnType<typeof resolvePhoneticMatchRequest>>["input"],
  tableCheck: { schema: string; table: string },
  ctx: SearchColumnContext,
  algorithm: "soundex" | "metaphone",
  searchCodes: string[],
  computeCode: (word: string) => string,
): Promise<Record<string, unknown>> {
  const primarySearchCode =
    searchCodes[0] ?? (algorithm === "soundex" ? "0000" : "");
  const colExpr = formatTextSearchColExpr(ctx.column);
  const phoneticValAlias = ctx.existingColumns.has("__mcp_phonetic_value__")
    ? "__mcp_internal_phonetic_val_99__"
    : "__mcp_phonetic_value__";
  const selectCols = input.includeRowData
    ? `*, ${colExpr} AS ${phoneticValAlias}`
    : `${colExpr} AS ${phoneticValAlias}`;
  const rows = await executeTextSearchColumnQuery(
    adapter,
    ctx.table,
    tableCheck,
    ctx.column,
    selectCols,
    ctx.extraWhereSql,
    ctx.whereParams,
  );

  const matches = collectPhoneticMatches(
    rows,
    phoneticValAlias,
    ctx.colName,
    searchCodes,
    computeCode,
    input.includeRowData,
    ctx.existingColumns,
  );

  const startIdx = input.offset ?? 0;
  return {
    success: true,
    searchCode: primarySearchCode,
    matchCount: matches.length,
    matches: matches.slice(startIdx, startIdx + input.limit),
  };
}

async function handlePhoneticMatch(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    const { input, tableCheck, resolvedCol, algorithm } =
      await resolvePhoneticMatchRequest(
        adapter,
        params,
        context.isCodeMode === true,
      );

    const colCtx = await prepareTextSearchColumnContext(
      adapter,
      input.table,
      tableCheck,
      resolvedCol,
      input,
    );

    const computeCode = algorithm === "metaphone" ? metaphone : soundex;
    const searchWords = input.search
      .split(/[\s\p{P}]+/u)
      .filter((w) => w.length > 0);
    const searchCodes = Array.from(
      new Set(searchWords.map((w) => computeCode(w))),
    ).filter((code) => code !== "0000" && code !== "");

    if (searchCodes.length === 0) {
      await validateZeroMatchWhereClause(
        adapter,
        colCtx.table,
        tableCheck,
        colCtx.extraWhereSql,
        colCtx.whereParams,
      );
      return {
        success: true,
        searchCode: algorithm === "soundex" ? "0000" : "",
        matchCount: 0,
        matches: [],
      };
    }

    return await runPhoneticQueryAndFormatResponse(
      adapter,
      input,
      tableCheck,
      colCtx,
      algorithm,
      searchCodes,
      computeCode,
    );
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

/**
 * Phonetic match using Soundex or Metaphone
 */
export function createPhoneticMatchTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_phonetic_match",
    description:
      "Find phonetically similar values using Soundex (SQLite native) or Metaphone algorithm.",
    group: "text",
    inputSchema: PhoneticMatchSchema,
    outputSchema: SoundexOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Phonetic Match"),
    handler: (params: unknown, context: RequestContext) =>
      handlePhoneticMatch(adapter, params, context),
  };
}

export { createAdvancedSearchTool } from "./advanced-search.js";
export { createHybridSearchTool } from "./hybrid-search.js";
