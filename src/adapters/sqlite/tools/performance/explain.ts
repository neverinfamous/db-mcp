import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
  ValidationError,
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
import {
  PerformanceExplainQueryOutputSchema,
  PerformanceQueryCostOutputSchema,
  ExplainQuerySchema,
  ExplainQueryValidationSchema,
  ExplainQueryCodeModeValidationSchema,
  type ExplainQueryInput,
  QueryCostSchema,
  QueryCostValidationSchema,
  QueryCostCodeModeValidationSchema,
} from "../../schemas/performance.js";
import {
  stripLeadingExplainAndComments,
  isExplainableQuery,
  maskSqlLiterals,
  collectLocalSyntheticTables,
  isSyntheticPlanTarget,
  extractExplainTargetAndIndex,
  resolveTableAliasFromSql,
} from "../introspection/diagnostics/helpers.js";

function truncateQuerySurrogateSafe(
  str: string,
  maxLen: number,
  suffix = "",
): string {
  if (str.length <= maxLen) return str;
  let end = maxLen;
  if (end > 0) {
    const code = str.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) {
      end--;
    }
  }
  return str.slice(0, end) + suffix;
}

function cleanAndNormalizeExplainSql(rawSql: string): string {
  const stripped = stripLeadingExplainAndComments(rawSql);
  if (stripped.replace(/^[;\s]+$/, "").length === 0) {
    return "";
  }
  return stripped;
}

type PreparedExplainResult =
  | {
      ok: true;
      displayQuery: string;
      cleanSql: string;
      planRows: Record<string, unknown>[];
    }
  | {
      ok: false;
      errorResponse: ReturnType<typeof formatHandlerError>;
    };

async function executeExplainPlan(
  adapter: SqliteAdapter,
  input: ExplainQueryInput,
  isCodeMode: boolean,
  emptyMessage: string,
  nonExplainableVerb: string,
): Promise<PreparedExplainResult> {
  const rawQuery = isCodeMode
    ? (input.query ?? "")
    : input.query !== undefined && input.query !== ""
      ? input.query
      : input.sql !== undefined && input.sql !== ""
        ? input.sql
        : input.statement !== undefined && input.statement !== ""
          ? input.statement
          : "";
  const rawParameters = isCodeMode
    ? input.parameters
    : (input.parameters ?? input.params);

  const cleanSql = cleanAndNormalizeExplainSql(rawQuery);
  if (cleanSql.length === 0) {
    return {
      ok: false,
      errorResponse: formatHandlerError(new ValidationError(emptyMessage)),
    };
  }

  if (!isExplainableQuery(cleanSql)) {
    return {
      ok: false,
      errorResponse: formatHandlerError(
        new ValidationError(
          `Only SELECT, WITH, UPDATE, DELETE, INSERT, REPLACE, and VALUES queries can be ${nonExplainableVerb}. Received: ${truncateQuerySurrogateSafe(cleanSql, 20)}`,
        ),
      ),
    };
  }

  const result = await adapter.executeReadQuery(
    `EXPLAIN QUERY PLAN ${cleanSql}`,
    rawParameters,
  );
  return {
    ok: true,
    displayQuery: truncateQuerySurrogateSafe(rawQuery, 1000, "..."),
    cleanSql,
    planRows: result.rows ?? [],
  };
}

export function createExplainQueryTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_explain_query",
    description: "Explains the execution plan of a SQLite query using EXPLAIN QUERY PLAN.",
    group: "performance",
    inputSchema: ExplainQuerySchema,
    outputSchema: PerformanceExplainQueryOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Explain Query"),
    handler: async (params: unknown, context: RequestContext) => {
      try {
        // [INVARIANT] Gate Code Mode alias/container/JSON-string/blank-override heuristics
        // behind context.isCodeMode === true so Direct MCP validates literal inputs strictly.
        const isCodeMode = context.isCodeMode === true;
        const input = isCodeMode
          ? ExplainQueryCodeModeValidationSchema.parse(params)
          : ExplainQueryValidationSchema.parse(params);

        const prepared = await executeExplainPlan(
          adapter,
          input,
          isCodeMode,
          "Query cannot be empty. Provide a valid SQL statement to explain.",
          "explained",
        );
        if (!prepared.ok) {
          return prepared.errorResponse;
        }

        return {
          success: true,
          query: prepared.displayQuery,
          plan: prepared.planRows,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

function scoreScanPlanRow(
  rawDetail: string,
  detail: string,
  cleanSql: string,
  localSyntheticTables: Set<string>,
  dynamicSyntheticTables: Set<string>,
  hasConstantRowTableInSql: boolean,
): number {
  const valuesMatch =
    /\b(\d+)(?:-row\s+values\s+clause|\s+constant\s+rows?)\b/.exec(detail);
  const { rawTable, usingClause, isVirtualTableScan } =
    extractExplainTargetAndIndex(rawDetail, cleanSql);
  const usingLower = usingClause?.toLowerCase() ?? "";
  const resolvedTable =
    rawTable !== undefined
      ? resolveTableAliasFromSql(rawTable, cleanSql, localSyntheticTables)
      : undefined;
  const targetTable = resolvedTable ?? rawTable;
  const isSyntheticTarget = isSyntheticPlanTarget(
    targetTable,
    cleanSql,
    localSyntheticTables,
    dynamicSyntheticTables,
  );

  if (valuesMatch?.[1] !== undefined && isSyntheticTarget) {
    return Math.min(50, Math.max(1, Number(valuesMatch[1])));
  }
  if (
    isSyntheticTarget &&
    /^scan\s+constant\s+row$/i.test(detail) &&
    !hasConstantRowTableInSql
  ) {
    return 1;
  }
  if (isVirtualTableScan || detail.includes("virtual table index")) {
    return 20; // Virtual table index scans (e.g. FTS) are relatively fast
  }
  if (
    isSyntheticTarget &&
    !(rawTable?.toUpperCase() === "CONSTANT ROW" && hasConstantRowTableInSql)
  ) {
    return 25; // Scanning materialized CTE, co-routine, or subquery
  }
  if (
    /\busing\s+(?:automatic\s+)?(?:partial\s+)?covering\s+index\b/.test(
      usingLower,
    )
  ) {
    return 100;
  }
  if (
    /\busing\s+(?:(?:integer\s+)?primary\s+key\b|automatic\s+(?:partial\s+)?index\b|(?:partial\s+)?index\s+\S+)/.test(
      usingLower,
    )
  ) {
    return 250;
  }
  return 1000;
}

function scoreSearchPlanRow(
  rawDetail: string,
  detail: string,
  cleanSql: string,
): number {
  const { usingClause } = extractExplainTargetAndIndex(rawDetail, cleanSql);
  const usingLower = usingClause?.toLowerCase() ?? "";
  if (
    /\busing\s+(?:integer\s+)?primary\s+key\b/.test(usingLower) ||
    detail.includes("rowid search")
  ) {
    return 1;
  }
  if (
    /\busing\s+automatic\s+(?:partial\s+)?(?:covering\s+)?index\b/.test(
      usingLower,
    )
  ) {
    return 300; // Transient index built on the fly
  }
  if (/\busing\s+(?:partial\s+)?covering\s+index\s+\S+/.test(usingLower)) {
    return 5;
  }
  if (/\busing\s+(?:partial\s+)?index\s+\S+/.test(usingLower)) {
    return 10;
  }
  return 50;
}

function estimateExplainPlanCost(
  cleanSql: string,
  planRows: Record<string, unknown>[],
): number {
  const localSyntheticTables = collectLocalSyntheticTables(planRows);
  const dynamicSyntheticTables = collectLocalSyntheticTables(planRows, false);
  const maskedSql = maskSqlLiterals(cleanSql, false);
  const hasConstantRowTableInSql =
    /\b(?:FROM|JOIN|UPDATE|INTO)\s+(?:["'`[]?[A-Za-z0-9_]+["'`\]]?\s*\.\s*)?["'`[]?constant\s+row["'`\]]?/i.test(
      maskedSql,
    );

  let cost = 0;
  for (const row of planRows) {
    const detailValue = row["detail"];
    const rawDetail = typeof detailValue === "string" ? detailValue.trim() : "";
    const detail = rawDetail.toLowerCase();

    if (/^scan\b/.test(detail)) {
      cost += scoreScanPlanRow(
        rawDetail,
        detail,
        cleanSql,
        localSyntheticTables,
        dynamicSyntheticTables,
        hasConstantRowTableInSql,
      );
    } else if (/^search\b/.test(detail)) {
      cost += scoreSearchPlanRow(rawDetail, detail, cleanSql);
    } else if (detail.includes("use temp b-tree")) {
      cost += 500;
    } else {
      cost += 10;
    }
  }
  return cost === 0 ? 1 : cost;
}

async function handleQueryCost(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    // [INVARIANT] Gate Code Mode alias/container/JSON-string/blank-override heuristics
    // behind context.isCodeMode === true so Direct MCP validates literal inputs strictly.
    const isCodeMode = context.isCodeMode === true;
    const input = isCodeMode
      ? QueryCostCodeModeValidationSchema.parse(params)
      : QueryCostValidationSchema.parse(params);

    const prepared = await executeExplainPlan(
      adapter,
      input,
      isCodeMode,
      "Query cannot be empty. Provide a valid SQL statement to estimate cost.",
      "analyzed for cost",
    );
    if (!prepared.ok) {
      return prepared.errorResponse;
    }

    const cost = estimateExplainPlanCost(prepared.cleanSql, prepared.planRows);
    return {
      success: true,
      query: prepared.displayQuery,
      estimatedRows: 0, // SQLite explain doesn't return estimated rows by default
      cost,
      plan: prepared.planRows,
    };
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

export function createQueryCostTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_query_cost",
    description:
      "Estimates the cost of a SQLite query. Note: SQLite does not provide exact numeric cost like PostgreSQL, so this approximates based on EXPLAIN QUERY PLAN.",
    group: "performance",
    inputSchema: QueryCostSchema,
    outputSchema: PerformanceQueryCostOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Query Cost"),
    handler: (params: unknown, context: RequestContext) =>
      handleQueryCost(adapter, params, context),
  };
}
