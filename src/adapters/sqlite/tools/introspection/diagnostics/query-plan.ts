/**
 * Query Plan Tool
 *
 * Analyze a SQL query's execution plan with scan-type classification
 * and optimization suggestions.
 */

import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import {
  type ErrorResponse,
  formatHandlerError,
} from "../../../../../utils/errors/index.js";
import {
  QueryPlanCodeModeValidationSchema,
  QueryPlanOutputSchema,
  QueryPlanSchema,
  QueryPlanValidationSchema,
} from "../../../schemas/introspection.js";
import { isMappableIntrospectionContainer } from "../../../schemas/introspection/dependencies-preprocess.js";
import { preprocessPerformanceCodeModeContainer } from "../../../schemas/introspection/performance-preprocess.js";
import { mapStrictAliases } from "../graph/helpers.js";
import {
  stripLeadingExplainAndComments,
  isExplainableQuery,
  collectLocalSyntheticTables,
  isSyntheticPlanTarget,
  extractExplainTargetAndIndex,
  resolveTableAliasFromSql,
} from "./helpers.js";

// =============================================================================
// Tool Creator
// =============================================================================

function truncateQuerySurrogateSafe(str: string, maxLen: number): string {
  if (str.length <= maxLen) return str;
  let end = maxLen;
  if (end > 0) {
    const code = str.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) {
      end--;
    }
  }
  return str.slice(0, end);
}

type PlanScanType =
  | "full_scan"
  | "index_scan"
  | "covering_index"
  | "search"
  | "subquery"
  | "compound"
  | "other";

interface ParsedPlanEntry {
  id: number;
  parent: number;
  detail: string;
  scanType?: PlanScanType;
  table?: string;
}

interface ParsedQueryPlanInput {
  sql?: string | undefined;
  query?: string | undefined;
  parameters?: unknown[] | Record<string, unknown> | undefined;
}

function parseQueryPlanInput(
  params: unknown,
  context: RequestContext,
): ParsedQueryPlanInput {
  // [INVARIANT] Gate Code Mode alias/container/blank-quote coercions behind
  // context.isCodeMode === true so Direct MCP validates literal inputs strictly.
  const isCodeMode = context.isCodeMode === true;
  const rawParams = params === undefined ? {} : params;
  if (!isCodeMode) {
    return QueryPlanValidationSchema.parse(params);
  }
  const mapped = isMappableIntrospectionContainer(rawParams)
    ? mapStrictAliases(preprocessPerformanceCodeModeContainer(rawParams), {
        statement: "sql",
        q: "sql",
        sqlQuery: "sql",
        sql_query: "sql",
        params: "parameters",
        queryParams: "parameters",
        query_params: "parameters",
        values: "parameters",
        args: "parameters",
      })
    : rawParams;
  return QueryPlanCodeModeValidationSchema.parse(mapped);
}

function resolveExplainSql(
  input: ParsedQueryPlanInput,
  isCodeMode: boolean,
): string {
  const isBlankOrQuotedEmpty = (s: string | undefined): boolean =>
    s === undefined ||
    s.trim().replace(/^([`"'])(.*)\1$/, "$2").trim() === "";
  const sqlVal = input.sql?.trim() ?? "";
  const queryVal = input.query?.trim() ?? "";
  if (isCodeMode) {
    if (!isBlankOrQuotedEmpty(sqlVal)) return sqlVal;
    if (!isBlankOrQuotedEmpty(queryVal)) return queryVal;
    return sqlVal || queryVal;
  }
  if (input.sql !== undefined && input.sql !== "") return sqlVal;
  if (queryVal !== "") return queryVal;
  return sqlVal || queryVal;
}

function classifyScanDetail(
  detailTrimmed: string,
  safeQuery: string,
  localSyntheticTables: Set<string>,
  dynamicSyntheticTables: Set<string>,
  fullScans: string[],
  indexScans: string[],
  coveringIndexes: string[],
): { scanType: PlanScanType; table: string | undefined } {
  const {
    rawTable,
    indexName: rawIndexName,
    usingClause,
    isVirtualTableScan,
  } = extractExplainTargetAndIndex(detailTrimmed, safeQuery);
  const table =
    rawTable !== undefined
      ? resolveTableAliasFromSql(rawTable, safeQuery, localSyntheticTables)
      : undefined;
  const indexName = rawIndexName === rawTable ? table : rawIndexName;

  if (
    usingClause !== undefined &&
    /\bUSING\s+(?:AUTOMATIC\s+)?(?:PARTIAL\s+)?COVERING\s+INDEX\b/i.test(
      usingClause,
    )
  ) {
    if (
      indexName !== undefined &&
      indexName !== "" &&
      !isSyntheticPlanTarget(indexName, safeQuery, localSyntheticTables, dynamicSyntheticTables)
    ) {
      coveringIndexes.push(indexName);
    }
    return { scanType: "covering_index", table };
  }

  if (
    usingClause !== undefined &&
    /\bUSING\s+(?:(?:INTEGER\s+)?PRIMARY\s+KEY\b|AUTOMATIC\s+(?:PARTIAL\s+)?INDEX\b|(?:PARTIAL\s+)?INDEX\s+\S+)/i.test(
      usingClause,
    )
  ) {
    if (
      indexName !== undefined &&
      indexName !== "" &&
      !isSyntheticPlanTarget(indexName, safeQuery, localSyntheticTables, dynamicSyntheticTables)
    ) {
      indexScans.push(indexName);
    }
    return { scanType: "index_scan", table };
  }

  if (
    table !== undefined &&
    table !== "" &&
    !isSyntheticPlanTarget(table, safeQuery, localSyntheticTables, dynamicSyntheticTables) &&
    !isVirtualTableScan &&
    !table.toUpperCase().includes("VIRTUAL TABLE")
  ) {
    fullScans.push(table);
  }
  return { scanType: "full_scan", table };
}

function classifySearchDetail(
  detailTrimmed: string,
  safeQuery: string,
  localSyntheticTables: Set<string>,
  dynamicSyntheticTables: Set<string>,
  indexScans: string[],
  coveringIndexes: string[],
): { scanType: PlanScanType; table: string | undefined } {
  const { rawTable, indexName: rawIndexName, usingClause } =
    extractExplainTargetAndIndex(detailTrimmed, safeQuery);
  const table =
    rawTable !== undefined
      ? resolveTableAliasFromSql(rawTable, safeQuery, localSyntheticTables)
      : undefined;
  const indexName = rawIndexName === rawTable ? table : rawIndexName;
  const isCoveringSearch =
    usingClause !== undefined &&
    /\bUSING\s+(?:AUTOMATIC\s+)?(?:PARTIAL\s+)?COVERING\s+INDEX\b/i.test(
      usingClause,
    );

  if (
    indexName !== undefined &&
    indexName !== "" &&
    !isSyntheticPlanTarget(indexName, safeQuery, localSyntheticTables, dynamicSyntheticTables)
  ) {
    if (isCoveringSearch) coveringIndexes.push(indexName);
    else if (usingClause !== undefined) indexScans.push(indexName);
  }

  return {
    scanType: isCoveringSearch ? "covering_index" : "search",
    table,
  };
}

function parsePlanRows(
  rows: Record<string, unknown>[],
  safeQuery: string,
): {
  plan: ParsedPlanEntry[];
  fullScans: string[];
  indexScans: string[];
  coveringIndexes: string[];
} {
  const plan: ParsedPlanEntry[] = [];
  const fullScans: string[] = [];
  const indexScans: string[] = [];
  const coveringIndexes: string[] = [];

  const localSyntheticTables = collectLocalSyntheticTables(rows);
  const dynamicSyntheticTables = collectLocalSyntheticTables(rows, false);

  for (const row of rows) {
    const id = Number(row["id"] ?? row["selectid"] ?? 0);
    const parent = Number(row["parent"] ?? row["order"] ?? 0);
    const rawDetail = row["detail"] ?? "";
    const detail =
      typeof rawDetail === "string"
        ? rawDetail
        : typeof rawDetail === "number" || typeof rawDetail === "boolean"
          ? String(rawDetail)
          : "";

    const detailTrimmed = detail.trim();
    const detailUpper = detailTrimmed.toUpperCase();
    let scanType: PlanScanType = "other";
    let table: string | undefined;

    if (/^SCAN\b/i.test(detailTrimmed)) {
      ({ scanType, table } = classifyScanDetail(
        detailTrimmed,
        safeQuery,
        localSyntheticTables,
        dynamicSyntheticTables,
        fullScans,
        indexScans,
        coveringIndexes,
      ));
    } else if (/^SEARCH\b/i.test(detailTrimmed)) {
      ({ scanType, table } = classifySearchDetail(
        detailTrimmed,
        safeQuery,
        localSyntheticTables,
        dynamicSyntheticTables,
        indexScans,
        coveringIndexes,
      ));
    } else if (
      detailUpper.includes("SUBQUERY") ||
      detailUpper.includes("CORRELATED")
    ) {
      scanType = "subquery";
    } else if (
      detailUpper.includes("COMPOUND") ||
      detailUpper.includes("UNION") ||
      detailUpper.includes("INTERSECT") ||
      detailUpper.includes("EXCEPT")
    ) {
      scanType = "compound";
    }

    plan.push({
      id,
      parent,
      detail,
      scanType,
      ...(table !== undefined && table !== "" ? { table } : {}),
    });
  }

  return { plan, fullScans, indexScans, coveringIndexes };
}

function buildQueryPlanResponse(
  sql: string,
  plan: ParsedPlanEntry[],
  fullScans: string[],
  indexScans: string[],
  coveringIndexes: string[],
): Record<string, unknown> {
  const uniqueFullScans = [...new Set(fullScans)];
  const uniqueIndexScans = [...new Set(indexScans)];
  const uniqueCovering = [...new Set(coveringIndexes)];
  const suggestions: string[] = uniqueFullScans.map(
    (tableName) =>
      `Table '${tableName}' requires a full table scan. Consider adding an index on the columns used in WHERE/JOIN clauses.`,
  );

  const hasRealSubquery = plan.some((p) => {
    if (p.scanType !== "subquery") return false;
    const d = p.detail.toUpperCase();
    return (
      !d.includes("LEFT-MOST SUBQUERY") &&
      !d.includes("RIGHT SUBQUERY") &&
      !d.includes("UNION")
    );
  });
  if (hasRealSubquery) {
    suggestions.push(
      "Query contains subqueries. Consider rewriting as JOINs for better performance.",
    );
  }

  const estimatedEfficiency: "good" | "moderate" | "poor" =
    uniqueFullScans.length === 0
      ? "good"
      : uniqueFullScans.length > 1
        ? "poor"
        : "moderate";

  return {
    success: true,
    sql,
    plan,
    analysis: {
      fullScans: uniqueFullScans,
      indexScans: uniqueIndexScans,
      coveringIndexes: uniqueCovering,
      estimatedEfficiency,
    },
    suggestions:
      suggestions.length > 0 ? [...new Set(suggestions)] : undefined,
  };
}

async function handleQueryPlan(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    const isCodeMode = context.isCodeMode === true;
    const input = parseQueryPlanInput(params, context);
    const sql = resolveExplainSql(input, isCodeMode);
    const safeQuery = stripLeadingExplainAndComments(sql);

    if (!sql || !safeQuery) {
      return {
        success: false,
        error:
          "Validation error: Parameter 'sql' (or 'query') is required and must be a non-empty string",
        code: "VALIDATION_ERROR",
        category: "validation",
        recoverable: false,
      };
    }

    if (!isExplainableQuery(safeQuery)) {
      return {
        success: false,
        error:
          "Only SELECT, WITH, UPDATE, DELETE, INSERT, REPLACE, and VALUES queries can be analyzed. Received: " +
          truncateQuerySurrogateSafe(safeQuery, 20),
        code: "VALIDATION_ERROR",
        category: "validation",
        recoverable: false,
      };
    }

    const result = await adapter.executeReadQuery(
      `EXPLAIN QUERY PLAN ${safeQuery}`,
      input.parameters,
    );
    const { plan, fullScans, indexScans, coveringIndexes } = parsePlanRows(
      result.rows ?? [],
      safeQuery,
    );

    return buildQueryPlanResponse(
      sql,
      plan,
      fullScans,
      indexScans,
      coveringIndexes,
    );
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

export function createQueryPlanTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_query_plan",
    description:
      "Analyze a SQL query's execution plan. Returns structured EXPLAIN QUERY PLAN output with scan-type classification (full scan, index scan, covering index) and optimization suggestions.",
    group: "introspection",
    inputSchema: QueryPlanSchema,
    outputSchema: QueryPlanOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Query Plan"),
    handler: (params: unknown, context: RequestContext) =>
      handleQueryPlan(adapter, params, context),
  };
}
