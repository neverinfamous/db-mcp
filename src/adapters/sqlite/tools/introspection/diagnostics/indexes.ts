/**
 * Index Audit Tool
 *
 * Audit index effectiveness: find redundant indexes, missing foreign key
 * indexes, and large tables without secondary indexes.
 */

import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import { formatHandlerError } from "../../../../../utils/errors/index.js";
import { quoteIdentifier, parseTableReference } from "../../../../../utils/index.js";
import { rowString, rowStringOrNull } from "../../../../../utils/row-accessors.js";
import {
  IndexAuditOutputSchema,
  IndexAuditSchema,
} from "../../../schemas/introspection.js";
import { isSpatialiteSystemTable } from "../../schema/tables.js";

// =============================================================================
// Schemas
// =============================================================================

// =============================================================================
// Tool Creator
// =============================================================================

export function createIndexAuditTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_index_audit",
    description:
      "Audit index effectiveness: find redundant indexes (prefix duplicates), missing foreign key indexes, and large tables without secondary indexes. Returns actionable suggestions.",
    group: "introspection",
    inputSchema: IndexAuditSchema,
    outputSchema: IndexAuditOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Index Audit"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = IndexAuditSchema.parse(params);

        const excludeSystem = input.excludeSystemTables !== false;
        
        let schemaPrefix = "";
        let schemaParam = "main";
        
        let targetTable: string | undefined;
        let indexQuery = `SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'index'`;
        if (input.table !== undefined) {
          const trimmedTable = input.table.trim();
          if (trimmedTable === "") {
            return {
              success: false,
              error: "table: Invalid input: cannot be empty string",
              code: "VALIDATION_ERROR",
              category: "validation",
              recoverable: false,
            };
          }

          let { schema = "main", table } = parseTableReference(trimmedTable);
          if (schema !== "main") {
            const mainCheck = await adapter.executeQuery(
              `SELECT type, name FROM sqlite_master WHERE type IN ('table', 'view') AND name = '${trimmedTable.replace(/'/g, "''")}'`,
            );
            if ((mainCheck.rows?.length ?? 0) > 0) {
              schema = "main";
              table = trimmedTable;
            }
          }
          targetTable = table;
          schemaParam = schema;
          schemaPrefix = schema === "main" ? "" : `${quoteIdentifier(schema)}.`;
          const escaped = table.replace(/'/g, "''");
          indexQuery = `SELECT name, tbl_name, sql FROM ${schemaPrefix}sqlite_master WHERE type = 'index' AND tbl_name = '${escaped}'`;

          // Verify table exists before proceeding
          const tableCheck = await adapter.executeQuery(
            `SELECT type, name FROM ${schemaPrefix}sqlite_master WHERE type IN ('table', 'view') AND name = '${escaped}'`,
          );
          if ((tableCheck.rows?.length ?? 0) === 0) {
            return {
              success: false,
              error: `Table '${trimmedTable}' does not exist`,
              code: "TABLE_NOT_FOUND",
              category: "resource",
              suggestion:
                "Table not found. Run sqlite_list_tables to see available tables.",
              recoverable: false,
            };
          }
          if (tableCheck.rows?.[0]?.["type"] === "view") {
            return {
              success: false,
              error: `Cannot audit indexes on '${trimmedTable}': '${trimmedTable}' is a view, not a table. Views cannot have indexes.`,
              code: "VALIDATION_ERROR",
              category: "validation",
              suggestion: "Views do not have indexes. Provide a table name instead.",
              recoverable: false,
            };
          }
        }

        // Build index info with column lists
        interface IndexEntry {
          name: string;
          table: string;
          columns: string[];
          unique: boolean;
          isImplicit: boolean;
          isPartial: boolean;
        }

        // Get columns via PRAGMA index_info - batched approach first
        const indexes: IndexEntry[] = [];
        try {
          const schemaParamEscaped = schemaParam.replace(/'/g, "''");
          const batchedIndexQuery = `
            WITH indexes AS (${indexQuery})
            SELECT idx.name as indexName, idx.tbl_name as tableName, idx.sql as sqlDef, i.name as colName
            FROM indexes idx
            JOIN pragma_index_info(idx.name, '${schemaParamEscaped}') i
            ORDER BY idx.name, i.seqno
          `;
          const batchedResult = await adapter.executeQuery(batchedIndexQuery);
          
          const grouped = new Map<string, IndexEntry>();
          for (const row of batchedResult.rows ?? []) {
            const indexName = rowString(row, "indexName");
            let currentIndex = grouped.get(indexName);
            if (currentIndex === undefined) {
              const sqlDef = rowStringOrNull(row, "sqlDef");
              currentIndex = {
                name: indexName,
                table: rowString(row, "tableName"),
                columns: [],
                unique: !sqlDef || sqlDef.toUpperCase().includes("UNIQUE"),
                isImplicit: !sqlDef,
                isPartial: !!sqlDef && /\bWHERE\b/i.test(sqlDef),
              };
              grouped.set(indexName, currentIndex);
            }
            if (typeof row["colName"] === "string") {
              currentIndex.columns.push(row["colName"]);
            } else {
              // Expression index columns show up as null in pragma_index_info
              // Assign a placeholder so it won't mistakenly be treated as a shorter prefix
              currentIndex.columns.push("<expression>");
            }
          }
          indexes.push(...grouped.values());
        } catch {
          // Fallback if table-valued function isn't supported
          const indexResult = await adapter.executeQuery(indexQuery);
          const fallbackIndexes = indexResult.rows ?? [];
          const BATCH_SIZE = 50;
          for (let i = 0; i < fallbackIndexes.length; i += BATCH_SIZE) {
            const batch = fallbackIndexes.slice(i, i + BATCH_SIZE);
            const queryParts = batch.map((row) => {
              const idxName = rowString(row, "name").replace(/'/g, "''");
              return `SELECT '${idxName}' as idxName, name as colName FROM pragma_index_info('${idxName}', '${schemaParam.replace(/'/g, "''")}')`;
            });
            const query = queryParts.join(" UNION ALL ");
            try {
              const colResult = await adapter.executeQuery(query);
              const colsByIdx = new Map<string, string[]>();
              for (const cRow of colResult.rows ?? []) {
                const idxName = rowString(cRow, "idxName");
                let cols = colsByIdx.get(idxName);
                if (!cols) {
                  cols = [];
                  colsByIdx.set(idxName, cols);
                }
                const colName = cRow["colName"];
                cols.push(typeof colName === "string" ? colName : "<expression>");
              }
              for (const row of batch) {
                const idxName = rowString(row, "name");
                const tableName = rowString(row, "tbl_name");
                const sqlDef = rowStringOrNull(row, "sql");
                indexes.push({
                  name: idxName,
                  table: tableName,
                  columns: colsByIdx.get(idxName) ?? [],
                  unique: !sqlDef || sqlDef.toUpperCase().includes("UNIQUE"),
                  isImplicit: !sqlDef,
                  isPartial: !!sqlDef && /\bWHERE\b/i.test(sqlDef),
                });
              }
            } catch {
              for (const row of batch) {
                const indexName = rowString(row, "name");
                const tableName = rowString(row, "tbl_name");
                const sqlDef = rowStringOrNull(row, "sql");

                try {
                  const colResult = await adapter.executeQuery(
                    `PRAGMA ${schemaPrefix}index_info(${quoteIdentifier(indexName)})`,
                  );
                  const columns = (colResult.rows ?? []).map(
                    (c) => (typeof c["name"] === "string" ? c["name"] : "<expression>"),
                  );

                  indexes.push({
                    name: indexName,
                    table: tableName,
                    columns,
                    unique: !sqlDef || sqlDef.toUpperCase().includes("UNIQUE"),
                    isImplicit: !sqlDef,
                    isPartial: !!sqlDef && /\bWHERE\b/i.test(sqlDef),
                  });
                } catch {
                  // Ignore
                }
              }
            }
          }
        }

        type FindingType =
          | "redundant"
          | "missing_fk_index"
          | "unindexed_large_table"
          | "missing_composite_index"
          | "invalid_query";
        const findings: {
          type: FindingType;
          severity: "info" | "warning" | "error";
          table?: string;
          index?: string;
          redundantOf?: string;
          column?: string;
          suggestion: string;
        }[] = [];

        // Check 1: Redundant indexes (prefix duplicates)
        // An index on (A) is redundant if an index on (A, B) exists on the same table
        const byTable = new Map<string, IndexEntry[]>();
        for (const idx of indexes) {
          const existing = byTable.get(idx.table) ?? [];
          existing.push(idx);
          byTable.set(idx.table, existing);
        }

        for (const [, tableIndexes] of byTable) {
          for (let i = 0; i < tableIndexes.length; i++) {
            const shorter = tableIndexes[i];
            if (!shorter || shorter.isImplicit) continue; // cannot drop implicit index
            for (let j = 0; j < tableIndexes.length; j++) {
              if (i === j) continue;
              const longer = tableIndexes[j];
              if (!longer) continue;

              // Check if shorter is a prefix of longer
              if (
                shorter.columns.length <= longer.columns.length &&
                shorter.columns.every((col, k) => col !== "<expression>" && col === longer.columns[k])
              ) {
                // Partial indexes are structurally different and cannot be safely dropped
                if (shorter.isPartial || longer.isPartial) continue;

                // For exact duplicates, ensure we only flag one of them
                if (shorter.columns.length === longer.columns.length && shorter.name <= longer.name) {
                  continue;
                }

                // If the shorter index enforces a UNIQUE constraint, we cannot safely drop it
                // unless the longer index is exactly the same columns AND also unique
                if (shorter.unique) {
                  if (shorter.columns.length < longer.columns.length || !longer.unique) {
                    continue;
                  }
                }

                findings.push({
                  type: "redundant",
                  severity: "warning",
                  table: shorter.table,
                  index: shorter.name,
                  redundantOf: longer.name,
                  suggestion: `DROP INDEX "${shorter.name}" — columns (${shorter.columns.join(", ")}) are a prefix of "${longer.name}" (${longer.columns.join(", ")})`,
                });
              }
            }
          }
        }

        // Check 2: Missing FK indexes
        let tableFilter = `SELECT name, sql FROM ${schemaPrefix}sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`;
        if (targetTable !== undefined) {
          const escaped = targetTable.replace(/'/g, "''");
          tableFilter += ` AND name = '${escaped}'`;
        }
        const tableList = await adapter.executeQuery(tableFilter);

        try {
          // Check for primary keys via table_info because INTEGER PRIMARY KEY
          // doesn't have an explicit index in sqlite_master.
          // Get all columns with pk > 0.
          const schemaParamEscaped = schemaParam.replace(/'/g, "''");
          const pkFilter = `WITH user_tables AS (${tableFilter})
            SELECT t.name as tableName, i.name as colName, i.pk as pkSeq
            FROM user_tables t
            JOIN pragma_table_info(t.name, '${schemaParamEscaped}') i
            WHERE i.pk > 0
            ORDER BY t.name, i.pk`;
          const pkResult = await adapter.executeQuery(pkFilter);
          const firstPkByTable = new Map<string, string>();
          for (const pkRow of pkResult.rows ?? []) {
            const tableName = rowString(pkRow, "tableName");
            const pkSeq = Number(pkRow["pkSeq"]);
            // pkSeq = 1 is the first column of the primary key
            if (pkSeq === 1 && !firstPkByTable.has(tableName)) {
              firstPkByTable.set(tableName, rowString(pkRow, "colName"));
            }
          }

          // FK filter still uses the same CTE approach, it ignores sql column
          const fkFilter = `WITH user_tables AS (${tableFilter})
            SELECT t.name as tableName, f.id as fkId, f.seq as seq, f."from" as fromCol 
            FROM user_tables t 
            JOIN pragma_foreign_key_list(t.name, '${schemaParamEscaped}') f
            ORDER BY t.name, f.id, f.seq`;
          
          const fkResult = await adapter.executeQuery(fkFilter);
          
          // Group FKs by table and fkId
          const fksByTableAndId = new Map<string, Map<number, string[]>>();
          
          for (const row of fkResult.rows ?? []) {
            const tableName = rowString(row, "tableName");
            const fkId = Number(row["fkId"]);
            const fromCol = rowString(row, "fromCol");
            
            if (excludeSystem && isSpatialiteSystemTable(tableName)) continue;
            
            let tableFks = fksByTableAndId.get(tableName);
            if (!tableFks) {
              tableFks = new Map();
              fksByTableAndId.set(tableName, tableFks);
            }
            
            let cols = tableFks.get(fkId);
            if (!cols) {
              cols = [];
              tableFks.set(fkId, cols);
            }
            cols.push(fromCol);
          }

          for (const [tableName, tableFks] of fksByTableAndId) {
            const tableIdxs = byTable.get(tableName) ?? [];
            const pkCol = firstPkByTable.get(tableName);
            
            for (const [fkId, cols] of tableFks) {
              // If it's a single-column FK and it's the primary key, it's inherently indexed
              if (cols.length === 1 && pkCol === cols[0]) {
                continue;
              }

              // Check if any index on this table has all these FK columns as its prefix (in any order)
              const hasIndex = tableIdxs.some((idx) => {
                if (idx.columns.length < cols.length) return false;
                const prefix = idx.columns.slice(0, cols.length);
                // Check if the prefix contains exactly the same columns as the FK
                return cols.every(c => prefix.includes(c));
              });

              if (!hasIndex) {
                const colStr = cols.join(", ");
                const quotedCols = cols.map((c) => `"${c.replace(/"/g, '""')}"`).join(", ");
                const idxName = cols.length === 1 ? `idx_${tableName}_${cols[0]}` : `idx_${tableName}_fk_${fkId}`;
                findings.push({
                  type: "missing_fk_index",
                  severity: "warning",
                  table: tableName,
                  column: cols.length === 1 ? (cols[0] ?? "") : colStr,
                  suggestion: `CREATE INDEX "${idxName}" ON "${tableName}"(${quotedCols})`,
                });
              }
            }
          }
        } catch {
          // Ignore if PRAGMA fails
        }


        // Check 3: Large tables without secondary indexes
        const unindexedTables: string[] = [];
        for (const row of tableList.rows ?? []) {
          const tableName = rowString(row, "name");
          const sql = rowStringOrNull(row, "sql");
          
          if (excludeSystem && isSpatialiteSystemTable(tableName)) continue;
          
          // Secondary indexes generally don't apply to virtual tables (like FTS5)
          // Skipping them prevents UNION ALL batch failures and N+1 query loops.
          if (sql?.toUpperCase().includes("VIRTUAL TABLE")) continue;
          
          const tableIdxs = byTable.get(tableName) ?? [];

          // Skip if already has explicit user indexes
          if (tableIdxs.some(idx => !idx.isImplicit)) continue;
          unindexedTables.push(tableName);
        }
        
        if (unindexedTables.length > 0) {
          const BATCH_SIZE = 50;
          for (let i = 0; i < unindexedTables.length; i += BATCH_SIZE) {
            const batch = unindexedTables.slice(i, i + BATCH_SIZE);
            const queryParts = batch.map(
              (t) => `SELECT '${t.replace(/'/g, "''")}' as tableName, COUNT(*) as cnt FROM ${schemaPrefix}${quoteIdentifier(t)}`
            );
            const query = queryParts.join(" UNION ALL ");
            try {
              const countResult = await adapter.executeQuery(query);
              for (const row of countResult.rows ?? []) {
                const tableName = rowString(row, "tableName");
                const rowCount = Number(row["cnt"] ?? 0);
                if (rowCount >= 1000) {
                  findings.push({
                    type: "unindexed_large_table",
                    severity: "info",
                    table: tableName,
                    suggestion: `Table "${tableName}" has ${rowCount} rows but no secondary indexes. Consider adding indexes on frequently queried columns.`,
                  });
                }
              }
            } catch {
              // fallback
              for (const tableName of batch) {
                try {
                  const res = await adapter.executeQuery(`SELECT COUNT(*) as cnt FROM ${schemaPrefix}${quoteIdentifier(tableName)}`);
                  const rowCount = Number(res.rows?.[0]?.["cnt"] ?? 0);
                  if (rowCount >= 1000) {
                     findings.push({
                      type: "unindexed_large_table",
                      severity: "info",
                      table: tableName,
                      suggestion: `Table "${tableName}" has ${rowCount} rows but no secondary indexes. Consider adding indexes on frequently queried columns.`,
                     });
                  }
                } catch {
                  // Ignore
                }
              }
            }
          }
        }

        // Check 4: Index Recommendations based on queries (Composite/Partial)
        const shouldAnalyzeQueries =
          (input.recommendComposite ||
            (input.queriesToAnalyze && input.queriesToAnalyze.length > 0)) &&
          input.queriesToAnalyze &&
          input.queriesToAnalyze.length > 0;

        if (shouldAnalyzeQueries) {
          for (const item of input.queriesToAnalyze ?? []) {
            const query = typeof item === "string" ? item : item.sql;
            const params = typeof item === "string" ? undefined : item.parameters;

            let safeQuery = query.trim();
            // Strip leading comments to ensure EXPLAIN matching and validation work correctly
            while (true) {
              const prev = safeQuery;
              safeQuery = safeQuery.replace(/^\/\*[\s\S]*?\*\/\s*/, "");
              safeQuery = safeQuery.replace(/^--[^\n]*\n?\s*/, "");
              if (safeQuery === prev) break;
            }
            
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

            // Don't run EXPLAIN QUERY PLAN on DDL. SQLite EXPLAIN is safe for DML (SELECT/WITH/UPDATE/DELETE/INSERT/REPLACE/VALUES)
            // Safe query check:
            if (/^(?:SELECT|WITH|UPDATE|DELETE|INSERT|REPLACE|VALUES)\b/i.test(safeQuery)) {
              try {
                const planResult = await adapter.executeQuery(
                  `EXPLAIN QUERY PLAN ${safeQuery}`,
                  params
                );
                const planRows = planResult.rows ?? [];
  
                const localSyntheticTables = new Set(["CONSTANT", "CONSTANT ROW", "SUBQUERY", "LIST", "MATERIALIZED"]);
                for (const row of planRows) {
                  const detail = typeof row["detail"] === "string" ? row["detail"] : "";
                  const synthMatch = /^(?:CO-ROUTINE|MATERIALIZE)\s+(.*)$/i.exec(detail);
                  if (synthMatch?.[1]) {
                    localSyntheticTables.add(synthMatch[1].toUpperCase());
                  }
                }
  
                // Simple heuristic: look for "SCAN TABLE" or "SEARCH TABLE" without a covering index.
                for (const row of planRows) {
                  const detailVal = row["detail"];
                  const detail = typeof detailVal === "string" ? detailVal : "";
                  const isScan = detail.startsWith("SCAN TABLE") || detail.startsWith("SCAN ");
                  const isSearchWithoutCovering = detail.startsWith("SEARCH TABLE") || detail.startsWith("SEARCH ");
                  const hasCovering = detail.toUpperCase().includes("COVERING INDEX");
                  
                  if (isScan || (isSearchWithoutCovering && !hasCovering)) {
                    const match = /(?:SCAN|SEARCH)\s+(?:TABLE\s+)?(.*?)(?:\s+USING\s+|$)/i.exec(detail);
                    let tableName = match?.[1] ?? "unknown";
                    
                    if (tableName.toUpperCase().startsWith("ON TABLE ")) {
                      tableName = tableName.substring(9).split(/\s+/)[0] ?? "unknown";
                    }

                    if (tableName && tableName !== "unknown" && !localSyntheticTables.has(tableName.toUpperCase())) {
                      const escapedTable = tableName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                      const aliasRegex = new RegExp(`(?:["'\`\\[]([^"'\`\\]]+)["'\`\\]]|\\b([a-zA-Z0-9_]+))\\s+(?:AS\\s+)?["'\`\\[]?${escapedTable}["'\`\\]]?(?:\\b|\\s|$)`, "gi");
                      let aliasMatch;
                      while ((aliasMatch = aliasRegex.exec(safeQuery)) !== null) {
                        const matchedTable = aliasMatch[1] || aliasMatch[2];
                        if (matchedTable && !["SELECT","FROM","WHERE","JOIN","AND","OR","ON","LEFT","RIGHT","INNER","OUTER","CROSS","NATURAL","UPDATE","DELETE","INSERT","INTO","WITH","AS"].includes(matchedTable.toUpperCase())) {
                          tableName = matchedTable;
                          break;
                        }
                      }
                    }

                    if (
                      tableName &&
                      tableName !== "unknown" &&
                      !localSyntheticTables.has(tableName.toUpperCase()) &&
                      !tableName.toUpperCase().includes("VIRTUAL TABLE")
                    ) {
                      if (excludeSystem && (tableName.toLowerCase().startsWith("sqlite_") || isSpatialiteSystemTable(tableName))) {
                        continue;
                      }

                      findings.push({
                        type: "missing_composite_index",
                        severity: "warning",
                        table: tableName,
                        suggestion: `Query resulted in ${isScan ? "SCAN" : "SEARCH"} TABLE "${tableName}". Consider analyzing WHERE/JOIN clauses to add a composite or covering index.`,
                      });
                    }
                  }
                }
              } catch (e: unknown) {
                const errorMessage = e instanceof Error ? e.message : String(e);
                findings.push({
                  type: "invalid_query",
                  severity: "error",
                  suggestion: `Failed to analyze query: ${errorMessage}`,
                });
              }
            } else {
              findings.push({
                type: "invalid_query",
                severity: "error",
                suggestion: `Query skipped: only SELECT, WITH, UPDATE, DELETE, INSERT, REPLACE, and VALUES queries can be analyzed.`,
              });
            }
          }
        }

        // Apply severity filter if specified
        const severityOrder = { info: 0, warning: 1, error: 2 };
        const minSev = input.minSeverity;
        const filteredFindings = minSev
          ? findings.filter(
              (f) => severityOrder[f.severity] >= severityOrder[minSev],
            )
          : findings;

        const redundantCount = filteredFindings.filter(
          (f) => f.type === "redundant",
        ).length;
        const missingFkCount = filteredFindings.filter(
          (f) => f.type === "missing_fk_index",
        ).length;
        const unindexedCount = filteredFindings.filter(
          (f) => f.type === "unindexed_large_table",
        ).length;

        const missingCompositeCount = filteredFindings.filter(
          (f) => f.type === "missing_composite_index",
        ).length;

        const invalidQueryCount = filteredFindings.filter(
          (f) => f.type === "invalid_query",
        ).length;

        const penalty =
          redundantCount * 10 + missingFkCount * 15 + unindexedCount * 20;
        const healthScore = Math.max(0, 100 - penalty);

        return {
          success: true,
          totalIndexes: indexes.length,
          findings: filteredFindings,
          summary: {
            redundant: redundantCount,
            missingFk: missingFkCount,
            unindexedLarge: unindexedCount,
            missingComposite: missingCompositeCount,
            invalidQuery: invalidQueryCount,
            total: filteredFindings.length,
            totalIndexes: indexes.length,
            redundantIndexes: redundantCount,
            missingFkIndexes: missingFkCount,
            unindexedLargeTables: unindexedCount,
            healthScore,
          },
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
