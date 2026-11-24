/**
 * Advanced Search Tool
 *
 * Combines exact, fuzzy (Levenshtein), and phonetic (Soundex) matching.
 */

import {
  buildRegexSelectSql,
  buildRegexWhereClause,
} from "./helpers.js";

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
import {
  AdvancedSearchOutputSchema,
  AdvancedSearchSchema,
} from "../../schemas/text.js";
import { isJsonbSupported } from "../../json-utils.js";
import { resolveAdvancedSearchContext } from "./advanced-search-resolution.js";
import {
  formatSearchTermSummary,
  buildEmptySearchResult,
  evaluateAdvancedSearchRows,
} from "./advanced-search-helpers.js";

function buildAdvancedSearchMatchResult(
  rows: Record<string, unknown>[],
  techniques: string[],
  searchTerm: string,
  trimmedSearch: string,
  fuzzyThreshold: number,
  offset: number,
  limit: number,
  includeFacets: boolean,
): Record<string, unknown> {
  const allMatches = evaluateAdvancedSearchRows(
    rows,
    techniques,
    searchTerm,
    trimmedSearch,
    fuzzyThreshold,
  );
  allMatches.sort((a, b) => b.bestScore - a.bestScore);
  const limited = allMatches.slice(offset, offset + limit);

  const facets: Record<string, number> = {};
  if (includeFacets) {
    for (const technique of techniques) {
      facets[technique] = 0;
    }
    for (const match of allMatches) {
      for (const t of match.matchTypes) {
        facets[t] = (facets[t] ?? 0) + 1;
      }
    }
  }

  return {
    success: true,
    searchTerm: formatSearchTermSummary(searchTerm),
    techniques,
    matchCount: allMatches.length,
    matches: limited,
    ...(includeFacets ? { facets } : {}),
  };
}

async function handleAdvancedSearch(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    const { input, techniques, tableCheck, table, validColumns, column } =
      await resolveAdvancedSearchContext(
        adapter,
        params,
        context.isCodeMode === true,
      );

    // Validate conditions/whereClause even when searchTerm is whitespace-only
    const { whereSql, whereParams } = await buildRegexWhereClause(
      adapter,
      input.table,
      table,
      tableCheck.table,
      input,
      validColumns,
    );

    const trimmedSearch = input.searchTerm.replaceAll("\x00", "").trim();
    if (trimmedSearch.length === 0) {
      if (whereSql !== "") {
        const validateWhereSelect = await buildRegexSelectSql(
          adapter,
          table,
          tableCheck,
          "1 AS __ok__",
        );
        await adapter.executeReadQuery(
          `${validateWhereSelect} WHERE ${whereSql} LIMIT 1`,
          whereParams,
        );
      }
      return buildEmptySearchResult(
        input.searchTerm,
        techniques,
        input.includeFacets,
      );
    }

    const queryParams: unknown[] = [...whereParams];
    const conditions = whereSql !== "" ? ` AND (${whereSql})` : "";
    const valExpr = isJsonbSupported()
      ? `CASE WHEN typeof(${column}) = 'blob' AND COALESCE(json_valid(${column}, 8), 0) = 1 THEN json(${column}) WHEN typeof(${column}) = 'integer' AND (${column} > 9007199254740991 OR ${column} < -9007199254740991) THEN CAST(${column} AS TEXT) ELSE ${column} END`
      : `CASE WHEN typeof(${column}) = 'integer' AND (${column} > 9007199254740991 OR ${column} < -9007199254740991) THEN CAST(${column} AS TEXT) ELSE ${column} END`;
    const baseSelect = await buildRegexSelectSql(
      adapter,
      table,
      tableCheck,
      `${valExpr} AS value`,
    );
    const result = await adapter.executeReadQuery(
      `${baseSelect} WHERE ${column} IS NOT NULL${conditions} LIMIT 10000`,
      queryParams,
    );

    if (!result.rows || result.rows.length === 0) {
      return buildEmptySearchResult(
        input.searchTerm,
        techniques,
        input.includeFacets,
      );
    }

    return buildAdvancedSearchMatchResult(
      result.rows,
      techniques,
      input.searchTerm,
      trimmedSearch,
      input.fuzzyThreshold,
      input.offset ?? 0,
      input.limit,
      input.includeFacets,
    );
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

/**
 * Advanced search combining multiple text processing techniques
 */
export function createAdvancedSearchTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_advanced_search",
    description:
      "Advanced search combining exact, fuzzy (Levenshtein), and phonetic (Soundex) matching",
    group: "text",
    inputSchema: AdvancedSearchSchema,
    outputSchema: AdvancedSearchOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Advanced Search"),
    handler: (params: unknown, context: RequestContext) =>
      handleAdvancedSearch(adapter, params, context),
  };
}
