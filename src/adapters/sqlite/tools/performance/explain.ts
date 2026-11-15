import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { formatHandlerError, ValidationError } from "../../../../utils/errors/index.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  PerformanceExplainQueryOutputSchema,
  PerformanceQueryCostOutputSchema,
  ExplainQuerySchema,
  ExplainQueryValidationSchema,
  QueryCostSchema,
  QueryCostValidationSchema,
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
import { mapStrictAliases } from "../introspection/graph/helpers.js";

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

function normalizeExplainParams(params: unknown): unknown {
  const mapped = mapStrictAliases(params === undefined ? {} : params, {
    q: "query",
    sqlQuery: "query",
    sql_query: "query",
    values: "parameters",
    args: "parameters",
    queryParams: "parameters",
    query_params: "parameters",
  });
  return resolveAliasesMoved(mapped, {
    sql: "query",
    statement: "query",
    params: "parameters",
  });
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
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = ExplainQueryValidationSchema.parse(
          normalizeExplainParams(params),
        );

        const cleanSql = cleanAndNormalizeExplainSql(input.query);
        if (cleanSql.length === 0) {
          return formatHandlerError(
            new ValidationError(
              "Query cannot be empty. Provide a valid SQL statement to explain.",
            ),
          );
        }

        if (!isExplainableQuery(cleanSql)) {
          return formatHandlerError(
            new ValidationError(
              `Only SELECT, WITH, UPDATE, DELETE, INSERT, REPLACE, and VALUES queries can be explained. Received: ${truncateQuerySurrogateSafe(cleanSql, 20)}`,
            ),
          );
        }

        // Use EXPLAIN QUERY PLAN
        const result = await adapter.executeReadQuery(
          `EXPLAIN QUERY PLAN ${cleanSql}`,
          input.parameters,
        );

        return {
          success: true,
          query: truncateQuerySurrogateSafe(input.query, 1000, "..."),
          plan: result.rows ?? [],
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
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = QueryCostValidationSchema.parse(
          normalizeExplainParams(params),
        );

        const cleanSql = cleanAndNormalizeExplainSql(input.query);
        if (cleanSql.length === 0) {
          return formatHandlerError(
            new ValidationError(
              "Query cannot be empty. Provide a valid SQL statement to estimate cost.",
            ),
          );
        }

        if (!isExplainableQuery(cleanSql)) {
          return formatHandlerError(
            new ValidationError(
              `Only SELECT, WITH, UPDATE, DELETE, INSERT, REPLACE, and VALUES queries can be analyzed for cost. Received: ${truncateQuerySurrogateSafe(cleanSql, 20)}`,
            ),
          );
        }

        // Use EXPLAIN QUERY PLAN
        const result = await adapter.executeReadQuery(
          `EXPLAIN QUERY PLAN ${cleanSql}`,
          input.parameters,
        );
        const planRows = result.rows ?? [];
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
          query: truncateQuerySurrogateSafe(input.query, 1000, "..."),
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
