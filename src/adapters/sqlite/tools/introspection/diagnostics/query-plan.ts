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
  QueryPlanOutputSchema,
  QueryPlanSchema,
} from "../../../schemas/introspection.js";

// Synthetic EXPLAIN table names that are not real tables
const SYNTHETIC_TABLES = new Set([
  "CONSTANT",
  "SUBQUERY",
  "LIST",
  "MATERIALIZED",
]);

// =============================================================================
// Input Schema
// =============================================================================

// =============================================================================
// Tool Creator
// =============================================================================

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
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = QueryPlanSchema.parse(params);
        const sql = (input.sql || input.query || "").trim();

        if (!sql) {
          return {
            success: false,
            error:
              "Validation error: Parameter 'sql' (or 'query') is required and must be a non-empty string",
            code: "VALIDATION_ERROR",
            category: "validation",
            recoverable: false,
          };
        }

        // Strip leading comments to ensure EXPLAIN matching and validation work correctly
        let safeQuery = sql.trim();
        while (true) {
          const prev = safeQuery;
          safeQuery = safeQuery.replace(/^\/\*[\s\S]*?\*\/\s*/, "");
          safeQuery = safeQuery.replace(/^--[^\n]*\n?\s*/, "");
          if (safeQuery === prev) break;
        }

        // Strip EXPLAIN [QUERY PLAN] prefix if user accidentally included it
        const explainMatch = /^EXPLAIN\s+(?:QUERY\s+PLAN\s+)?/i.exec(safeQuery);
        if (explainMatch) {
          safeQuery = safeQuery.substring(explainMatch[0].length).trim();
          while (true) {
            const prev = safeQuery;
            safeQuery = safeQuery.replace(/^\/\*[\s\S]*?\*\/\s*/, "");
            safeQuery = safeQuery.replace(/^--[^\n]*\n?\s*/, "");
            if (safeQuery === prev) break;
          }
        }

        // Only allow data statements that can be planned
        if (!/^(?:SELECT|WITH|UPDATE|DELETE|INSERT|REPLACE|VALUES)\b/i.test(safeQuery)) {
          return {
            success: false,
            error:
              "Only SELECT, WITH, UPDATE, DELETE, INSERT, REPLACE, and VALUES queries can be analyzed. Received: " +
              safeQuery.substring(0, 20),
            code: "VALIDATION_ERROR",
            category: "validation",
            recoverable: false,
          };
        }

        const result = await adapter.executeQuery(
          `EXPLAIN QUERY PLAN ${safeQuery}`,
          input.parameters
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

        const localSyntheticTables = new Set(SYNTHETIC_TABLES);
        localSyntheticTables.add("CONSTANT ROW");
        for (const row of result.rows ?? []) {
          const rawDetail = row["detail"];
          const detail =
            typeof rawDetail === "string"
              ? rawDetail
              : typeof rawDetail === "number" || typeof rawDetail === "boolean"
                ? String(rawDetail)
                : "";
          const synthMatch = /^(?:CO-ROUTINE|MATERIALIZE)\s+(.*)$/i.exec(detail);
          if (synthMatch?.[1]) {
            localSyntheticTables.add(synthMatch[1].toUpperCase());
          }
          const valuesMatch = /([0-9]+-ROW\s+VALUES\s+CLAUSE)/i.exec(detail);
          if (valuesMatch?.[1]) {
            localSyntheticTables.add(valuesMatch[1].toUpperCase());
          }
        }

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
          const detailUpper = detail.toUpperCase();
          let scanType:
            | "full_scan"
            | "index_scan"
            | "covering_index"
            | "search"
            | "subquery"
            | "compound"
            | "other" = "other";
          let table: string | undefined;

          if (detailUpper.includes("SCAN")) {
            // Extract table name: "SCAN table_name" or "SCAN TABLE table_name"
            const scanMatch = /SCAN\s+(?:TABLE\s+)?(.*?)(?:\s+USING\s+|$)/i.exec(detail);
            table = scanMatch?.[1];

            if (table && !localSyntheticTables.has(table.toUpperCase())) {
              const escapedTable = table.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
              const aliasRegex = new RegExp(`(?:["'\`\\[]([^"'\`\\]]+)["'\`\\]]|\\b([a-zA-Z0-9_]+))\\s+(?:AS\\s+)?["'\`\\[]?${escapedTable}["'\`\\]]?(?:\\b|\\s|$)`, "gi");
              let aliasMatch;
              while ((aliasMatch = aliasRegex.exec(safeQuery)) !== null) {
                const matchedTable = aliasMatch[1] || aliasMatch[2];
                if (matchedTable && !["SELECT","FROM","WHERE","JOIN","AND","OR","ON","UPDATE","DELETE","INSERT","INTO","WITH","AS"].includes(matchedTable.toUpperCase())) {
                  table = matchedTable;
                  break;
                }
              }
            }

            const indexMatch =
              /USING\s+(?:COVERING\s+)?INDEX\s+(.*?)(?:\s*\(|$)/i.exec(detail);
            const indexName = indexMatch?.[1] ?? table;

            if (detailUpper.includes("COVERING INDEX")) {
              scanType = "covering_index";
              if (indexName && !localSyntheticTables.has(indexName.toUpperCase()))
                coveringIndexes.push(indexName);
            } else if (detailUpper.includes("USING INDEX")) {
              scanType = "index_scan";
              if (indexName && !localSyntheticTables.has(indexName.toUpperCase()))
                indexScans.push(indexName);
            } else {
              scanType = "full_scan";
              if (
                table &&
                !localSyntheticTables.has(table.toUpperCase()) &&
                !table.toUpperCase().includes("VIRTUAL TABLE")
              ) {
                fullScans.push(table);
              }
            }
          } else if (detailUpper.includes("SEARCH")) {
            scanType = "search";
            const searchMatch = /SEARCH\s+(?:TABLE\s+)?(.*?)(?:\s+USING\s+|$)/i.exec(detail);
            table = searchMatch?.[1];
            
            if (table?.toUpperCase().startsWith("ON TABLE ")) {
              table = table.substring(9).split(/\s+/)[0];
            }

            if (table && !localSyntheticTables.has(table.toUpperCase())) {
              const escapedTable = table.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
              const aliasRegex = new RegExp(`(?:["'\`\\[]([^"'\`\\]]+)["'\`\\]]|\\b([a-zA-Z0-9_]+))\\s+(?:AS\\s+)?["'\`\\[]?${escapedTable}["'\`\\]]?(?:\\b|\\s|$)`, "gi");
              let aliasMatch;
              while ((aliasMatch = aliasRegex.exec(safeQuery)) !== null) {
                const matchedTable = aliasMatch[1] || aliasMatch[2];
                if (matchedTable && !["SELECT","FROM","WHERE","JOIN","AND","OR","ON","UPDATE","DELETE","INSERT","INTO","WITH","AS"].includes(matchedTable.toUpperCase())) {
                  table = matchedTable;
                  break;
                }
              }
            }

            const indexMatch =
              /USING\s+(?:COVERING\s+)?INDEX\s+(.*?)(?:\s*\(|$)/i.exec(detail);
            const indexName = indexMatch?.[1] ?? table;
            if (indexName && !localSyntheticTables.has(indexName.toUpperCase())) {
              if (detailUpper.includes("COVERING INDEX")) {
                scanType = "covering_index";
                coveringIndexes.push(indexName);
              } else {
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
            detailUpper.includes("UNION")
          ) {
            scanType = "compound";
          }

          plan.push({
            id,
            parent,
            detail,
            scanType,
            ...(table ? { table } : {}),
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
