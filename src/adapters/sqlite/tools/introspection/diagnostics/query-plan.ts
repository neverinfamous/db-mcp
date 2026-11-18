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
import { formatHandlerError } from "../../../../../utils/errors/index.js";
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
    handler: async (params: unknown, context: RequestContext) => {
      try {
        // [INVARIANT] Gate Code Mode alias/container/blank-quote coercions behind
        // context.isCodeMode === true so Direct MCP validates literal inputs strictly.
        const isCodeMode = context.isCodeMode === true;
        const rawParams = params === undefined ? {} : params;
        const input = isCodeMode
          ? QueryPlanCodeModeValidationSchema.parse(
              isMappableIntrospectionContainer(rawParams)
                ? mapStrictAliases(
                    preprocessPerformanceCodeModeContainer(rawParams),
                    {
                      statement: "sql",
                      q: "sql",
                      sqlQuery: "sql",
                      sql_query: "sql",
                      params: "parameters",
                      queryParams: "parameters",
                      query_params: "parameters",
                      values: "parameters",
                      args: "parameters",
                    },
                  )
                : rawParams,
            )
          : QueryPlanValidationSchema.parse(params);
        const isBlankOrQuotedEmpty = (s: string | undefined): boolean =>
          s === undefined ||
          s.trim().replace(/^([`"'])(.*)\1$/, "$2").trim() === "";
        const sqlVal = input.sql?.trim() ?? "";
        const queryVal = input.query?.trim() ?? "";
        const sql = isCodeMode
          ? !isBlankOrQuotedEmpty(sqlVal)
            ? sqlVal
            : !isBlankOrQuotedEmpty(queryVal)
              ? queryVal
              : sqlVal || queryVal
          : input.sql !== undefined && input.sql !== ""
            ? sqlVal
            : queryVal !== ""
              ? queryVal
              : sqlVal || queryVal;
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

        // Only allow data statements that can be planned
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

        // Parse plan rows
        const plan: {
          id: number;
          parent: number;
          detail: string;
          scanType?:
            | "full_scan"
            | "index_scan"
            | "covering_index"
            | "search"
            | "subquery"
            | "compound"
            | "other";
          table?: string;
        }[] = [];

        const fullScans: string[] = [];
        const indexScans: string[] = [];
        const coveringIndexes: string[] = [];
        const suggestions: string[] = [];

        const localSyntheticTables = collectLocalSyntheticTables(
          result.rows ?? [],
        );
        const dynamicSyntheticTables = collectLocalSyntheticTables(
          result.rows ?? [],
          false,
        );

        for (const row of result.rows ?? []) {
          const id = Number(row["id"] ?? row["selectid"] ?? 0);
          const parent = Number(row["parent"] ?? row["order"] ?? 0);
          const rawDetail = row["detail"] ?? "";
          const detail =
            typeof rawDetail === "string"
              ? rawDetail
              : typeof rawDetail === "number" || typeof rawDetail === "boolean"
                ? String(rawDetail)
                : "";

          // Classify scan type from detail string
          const detailTrimmed = detail.trim();
          const detailUpper = detailTrimmed.toUpperCase();
          let scanType:
            | "full_scan"
            | "index_scan"
            | "covering_index"
            | "search"
            | "subquery"
            | "compound"
            | "other" = "other";
          let table: string | undefined;

          if (/^SCAN\b/i.test(detailTrimmed)) {
            const {
              rawTable,
              indexName: rawIndexName,
              usingClause,
              isVirtualTableScan,
            } = extractExplainTargetAndIndex(detailTrimmed, safeQuery);
            table =
              rawTable !== undefined
                ? resolveTableAliasFromSql(
                    rawTable,
                    safeQuery,
                    localSyntheticTables,
                  )
                : undefined;
            const indexName =
              rawIndexName === rawTable ? table : rawIndexName;

            if (
              usingClause !== undefined &&
              /\bUSING\s+(?:AUTOMATIC\s+)?(?:PARTIAL\s+)?COVERING\s+INDEX\b/i.test(
                usingClause,
              )
            ) {
              scanType = "covering_index";
              if (
                indexName !== undefined &&
                indexName !== "" &&
                !isSyntheticPlanTarget(indexName, safeQuery, localSyntheticTables, dynamicSyntheticTables)
              ) {
                coveringIndexes.push(indexName);
              }
            } else if (
              usingClause !== undefined &&
              /\bUSING\s+(?:(?:INTEGER\s+)?PRIMARY\s+KEY\b|AUTOMATIC\s+(?:PARTIAL\s+)?INDEX\b|(?:PARTIAL\s+)?INDEX\s+\S+)/i.test(
                usingClause,
              )
            ) {
              scanType = "index_scan";
              if (
                indexName !== undefined &&
                indexName !== "" &&
                !isSyntheticPlanTarget(indexName, safeQuery, localSyntheticTables, dynamicSyntheticTables)
              ) {
                indexScans.push(indexName);
              }
            } else {
              scanType = "full_scan";
              if (
                table !== undefined &&
                table !== "" &&
                !isSyntheticPlanTarget(table, safeQuery, localSyntheticTables, dynamicSyntheticTables) &&
                !isVirtualTableScan &&
                !table.toUpperCase().includes("VIRTUAL TABLE")
              ) {
                fullScans.push(table);
              }
            }
          } else if (/^SEARCH\b/i.test(detailTrimmed)) {
            scanType = "search";
            const { rawTable, indexName: rawIndexName, usingClause } =
              extractExplainTargetAndIndex(detailTrimmed, safeQuery);
            table =
              rawTable !== undefined
                ? resolveTableAliasFromSql(
                    rawTable,
                    safeQuery,
                    localSyntheticTables,
                  )
                : undefined;
            const indexName =
              rawIndexName === rawTable ? table : rawIndexName;

            const isCoveringSearch =
              usingClause !== undefined &&
              /\bUSING\s+(?:AUTOMATIC\s+)?(?:PARTIAL\s+)?COVERING\s+INDEX\b/i.test(
                usingClause,
              );
            if (isCoveringSearch) {
              scanType = "covering_index";
            }

            if (
              indexName !== undefined &&
              indexName !== "" &&
              !isSyntheticPlanTarget(indexName, safeQuery, localSyntheticTables, dynamicSyntheticTables)
            ) {
              if (isCoveringSearch) {
                coveringIndexes.push(indexName);
              } else if (usingClause !== undefined) {
                indexScans.push(indexName);
              }
            }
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

        // Deduplicate scan lists
        const uniqueFullScans = [...new Set(fullScans)];
        const uniqueIndexScans = [...new Set(indexScans)];
        const uniqueCovering = [...new Set(coveringIndexes)];

        // Generate suggestions
        for (const tableName of uniqueFullScans) {
          suggestions.push(
            `Table '${tableName}' requires a full table scan. Consider adding an index on the columns used in WHERE/JOIN clauses.`,
          );
        }

        const hasRealSubquery = plan.some((p) => {
          if (p.scanType !== "subquery") return false;
          const d = p.detail.toUpperCase();
          return !d.includes("LEFT-MOST SUBQUERY") && !d.includes("RIGHT SUBQUERY") && !d.includes("UNION");
        });

        if (hasRealSubquery) {
          suggestions.push(
            "Query contains subqueries. Consider rewriting as JOINs for better performance.",
          );
        }

        // Determine efficiency
        let estimatedEfficiency: "good" | "moderate" | "poor" = "good";
        if (uniqueFullScans.length > 0) {
          estimatedEfficiency =
            uniqueFullScans.length > 1 ? "poor" : "moderate";
        }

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
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
