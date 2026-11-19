import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { formatHandlerError, ValidationError } from "../../../../utils/errors/index.js";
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
    handler: async (params: unknown, context: RequestContext) => {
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

        const { displayQuery, cleanSql, planRows } = prepared;
        const localSyntheticTables = collectLocalSyntheticTables(planRows);
        const dynamicSyntheticTables = collectLocalSyntheticTables(
          planRows,
          false,
        );
        const maskedSql = maskSqlLiterals(cleanSql, false);
        const hasConstantRowTableInSql =
          /\b(?:FROM|JOIN|UPDATE|INTO)\s+(?:["'`[]?[A-Za-z0-9_]+["'`\]]?\s*\.\s*)?["'`[]?constant\s+row["'`\]]?/i.test(
            maskedSql,
          );

        // Heuristic for cost based on operations:
        // Table scans are expensive, index lookups are cheaper.
        let cost = 0;
        for (const row of planRows) {
          const detailValue = row["detail"];
          const rawDetail = typeof detailValue === "string" ? detailValue.trim() : "";
          const detail = rawDetail.toLowerCase();

          if (/^scan\b/.test(detail)) {
            const valuesMatch =
              /\b(\d+)(?:-row\s+values\s+clause|\s+constant\s+rows?)\b/.exec(
                detail,
              );
            const { rawTable, usingClause, isVirtualTableScan } =
              extractExplainTargetAndIndex(rawDetail, cleanSql);
            const usingLower = usingClause?.toLowerCase() ?? "";
            const resolvedTable =
              rawTable !== undefined
                ? resolveTableAliasFromSql(
                    rawTable,
                    cleanSql,
                    localSyntheticTables,
                  )
                : undefined;
            const targetTable = resolvedTable ?? rawTable;
            const isSyntheticTarget = isSyntheticPlanTarget(
              targetTable,
              cleanSql,
              localSyntheticTables,
              dynamicSyntheticTables,
            );

            if (valuesMatch?.[1] !== undefined && isSyntheticTarget) {
              cost += Math.min(50, Math.max(1, Number(valuesMatch[1])));
            } else if (
              isSyntheticTarget &&
              /^scan\s+constant\s+row$/i.test(detail) &&
              !hasConstantRowTableInSql
            ) {
              cost += 1;
            } else if (
              isVirtualTableScan ||
              detail.includes("virtual table index")
            ) {
              cost += 20; // Virtual table index scans (e.g. FTS) are relatively fast
            } else if (
              isSyntheticTarget &&
              !(
                rawTable?.toUpperCase() === "CONSTANT ROW" &&
                hasConstantRowTableInSql
              )
            ) {
              cost += 25; // Scanning materialized CTE, co-routine, or subquery
            } else if (
              /\busing\s+(?:automatic\s+)?(?:partial\s+)?covering\s+index\b/.test(
                usingLower,
              )
            ) {
              cost += 100;
            } else if (
              /\busing\s+(?:(?:integer\s+)?primary\s+key\b|automatic\s+(?:partial\s+)?index\b|(?:partial\s+)?index\s+\S+)/.test(
                usingLower,
              )
            ) {
              cost += 250;
            } else {
              cost += 1000;
            }
          } else if (/^search\b/.test(detail)) {
            const { usingClause } = extractExplainTargetAndIndex(
              rawDetail,
              cleanSql,
            );
            const usingLower = usingClause?.toLowerCase() ?? "";
            if (
              /\busing\s+(?:integer\s+)?primary\s+key\b/.test(usingLower) ||
              detail.includes("rowid search")
            ) {
              cost += 1;
            } else if (
              /\busing\s+automatic\s+(?:partial\s+)?(?:covering\s+)?index\b/.test(
                usingLower,
              )
            ) {
              cost += 300; // Transient index built on the fly
            } else if (
              /\busing\s+(?:partial\s+)?covering\s+index\s+\S+/.test(usingLower)
            ) {
              cost += 5;
            } else if (
              /\busing\s+(?:partial\s+)?index\s+\S+/.test(usingLower)
            ) {
              cost += 10;
            } else {
              cost += 50;
            }
          } else if (detail.includes("use temp b-tree")) {
            cost += 500;
          } else {
            cost += 10;
          }
        }

        // Ensure minimum cost of 1 for any valid query
        if (cost === 0) cost = 1;

        return {
          success: true,
          query: displayQuery,
          estimatedRows: 0, // SQLite explain doesn't return estimated rows by default
          cost,
          plan: planRows,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
