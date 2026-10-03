/**
 * Constraint Analysis Tool
 *
 * Analyze database schema for constraint health issues: missing primary keys,
 * nullable reference columns, unindexed foreign keys, and missing FK declarations.
 */

import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import { formatHandlerError } from "../../../../../utils/errors/index.js";
import {
  ConstraintAnalysisOutputSchema,
  ConstraintAnalysisSchema,
} from "../../../schemas/introspection.js";
import { isSpatialiteSystemTable } from "../../schema/tables.js";
import { quoteIdentifier } from "../../../../../utils/identifiers.js";

// =============================================================================
// Enum Coercers (prevent raw MCP -32602 from z.enum validation)
// =============================================================================

// =============================================================================
// Tool Creator
// =============================================================================

export function createConstraintAnalysisTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_constraint_analysis",
    description:
      "Analyze database schema for constraint health issues: missing primary keys, columns that should be NOT NULL, foreign keys without indexes, and tables that could benefit from FK relationships.",
    group: "introspection",
    inputSchema: ConstraintAnalysisSchema,
    outputSchema: ConstraintAnalysisOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Constraint Analysis"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = ConstraintAnalysisSchema.parse(params);
        const checksToRun = input.checks ?? [
          "missing_pk",
          "missing_not_null",
          "unindexed_fk",
          "missing_fk",
        ];
        // Get schema (tables and indexes) to avoid N+1 queries
        const schema = await adapter.getSchema();
        
        const shadowTables = new Set<string>();
        const virtualTableNames = new Set<string>();
        try {
          const sqlQuery = `SELECT name, sql FROM sqlite_master WHERE type='table'`;
          const sqlResult = await adapter.executeReadQuery(sqlQuery);
          for (const r of sqlResult.rows ?? []) {
            const sql = r["sql"] as string;
            if (sql && /^\s*CREATE\s+VIRTUAL\s+TABLE/i.test(sql)) {
              const v = r["name"] as string;
              virtualTableNames.add(v);
              shadowTables.add(`${v}_data`);
              shadowTables.add(`${v}_idx`);
              shadowTables.add(`${v}_content`);
              shadowTables.add(`${v}_docsize`);
              shadowTables.add(`${v}_config`);
              shadowTables.add(`${v}_segments`);
              shadowTables.add(`${v}_segdir`);
              shadowTables.add(`${v}_stat`);
              shadowTables.add(`${v}_node`);
              shadowTables.add(`${v}_parent`);
              shadowTables.add(`${v}_rowid`);
            }
          }
        } catch {
          // Ignore
        }

        let tables: string[] = [];
        for (const t of schema.tables) {
          if (t.type === 'view') continue;
          const name = t.name;
          if (name.includes('_mcp_')) continue;
          if (input.excludeSystemTables !== false && isSpatialiteSystemTable(name)) continue;
          if (shadowTables.has(name) || virtualTableNames.has(name)) continue;
          tables.push(name);
        }

        if (input.table !== undefined) {
          tables = tables.filter((t) => t === input.table);
        }

        if (input.table !== undefined && tables.length === 0) {
          return {
            success: false,
            error: `Table '${input.table}' does not exist`,
            code: "TABLE_NOT_FOUND",
            category: "resource",
            suggestion:
              "Table not found. Run sqlite_list_tables to see available tables.",
            recoverable: false,
          };
        }

        interface Finding {
          type: string;
          severity: "info" | "warning" | "error";
          table: string;
          description: string;
          suggestion?: string;
        }

        const findings: Finding[] = [];
        
        // Fetch all foreign keys in one query to avoid N+1
        const fkMap = new Map<string, Record<string, unknown>[]>();
        if (checksToRun.includes("unindexed_fk") || checksToRun.includes("missing_fk")) {
          try {
            const allFksResult = await adapter.executeReadQuery(
              `WITH user_tables AS (
                 SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
               )
               SELECT t.name as tableName, f."table" as referencedTable, f."from" as fromCol, f.seq as seq 
               FROM user_tables t 
               JOIN pragma_foreign_key_list(t.name) f`
            );
            for (const row of allFksResult.rows ?? []) {
              const tName = row["tableName"] as string;
              if (!fkMap.has(tName)) fkMap.set(tName, []);
              const arr = fkMap.get(tName);
              if (arr) {
                arr.push({ table: row["referencedTable"], from: row["fromCol"], seq: row["seq"] });
              }
            }
          } catch {
            // Ignore if PRAGMA fails
          }
        }

        // Fetch all indexed columns (including auto-indexes for UNIQUE constraints)
        const leadingIndexedCols = new Map<string, Set<string>>();
        if (checksToRun.includes("unindexed_fk")) {
          try {
            const idxColsResult = await adapter.executeReadQuery(
              `SELECT m.tbl_name as tableName, p.name as columnName 
               FROM sqlite_master m
               JOIN pragma_index_info(m.name) p
               WHERE m.type = 'index' AND m.tbl_name NOT LIKE 'sqlite_%' AND p.seqno = 0`
            );
            for (const row of idxColsResult.rows ?? []) {
              const tName = row["tableName"] as string;
              const cName = row["columnName"] as string | null;
              if (cName) {
                let cols = leadingIndexedCols.get(tName);
                if (!cols) {
                  cols = new Set();
                  leadingIndexedCols.set(tName, cols);
                }
                cols.add(cName.toLowerCase());
              }
            }
          } catch {
            // Ignore
          }
        }

        for (const tableName of tables) {
          const tableInfo = schema.tables.find((t) => t.name === tableName);
          if (!tableInfo?.columns || tableInfo.columns.length === 0) continue;
          
          const columns = tableInfo.columns.map((c) => ({
            name: c.name,
            type: c.type,
            notnull: c.nullable ? 0 : 1,
            pk: c.primaryKey ? 1 : 0,
            pkIndex: c.pkIndex ?? 0,
          }));

          // Check: Implicit/missing primary keys
          if (checksToRun.includes("missing_pk")) {
            const hasPk = columns.some((col) => col.pk !== 0);
            if (!hasPk) {
              // Special case: check if it's a WITHOUT ROWID table (which requires a PK)
              // But we can just warn generally
              findings.push({
                type: "missing_pk",
                severity: "warning",
                table: tableName,
                description: `Table '${tableName}' has no primary key`,
                suggestion: `Add an explicitly declared integer primary key or use WITHOUT ROWID`,
              });
            }
          }

          // Check: Missing NOT NULL constraints
          if (checksToRun.includes("missing_not_null")) {
            for (const col of columns) {
              const notNull = col.notnull === 1;
              const pk = col.pk !== 0;
              const colName = col.name;

              // PKs are implicitly NOT NULL, but check other columns that look like IDs
              if (!notNull && !pk) {
                if (colName.toLowerCase().endsWith("_id")) {
                  findings.push({
                    type: "missing_not_null",
                    severity: "info",
                    table: tableName,
                    description: `Column '${colName}' in '${tableName}' is nullable but appears to be a reference (ends with _id)`,
                    suggestion: `Consider adding NOT NULL if this column should always have a value`,
                  });
                }
              }
            }
          }

          // Check: Unindexed foreign keys
          if (checksToRun.includes("unindexed_fk")) {
            const fks = fkMap.get(tableName) ?? [];

            if (fks.length > 0) {
              const indexedColumns = new Set<string>();
              
              const tableIdxCols = leadingIndexedCols.get(tableName);
              if (tableIdxCols) {
                for (const col of tableIdxCols) {
                  indexedColumns.add(col);
                }
              }

              // Also treat the leading primary key column as indexed (SQLite auto-indexes the PK)
              for (const col of columns) {
                if (col.pkIndex === 1) {
                  indexedColumns.add(col.name.toLowerCase());
                }
              }

              for (const fk of fks) {
                if (fk["seq"] !== 0) continue; // Only the first column of a composite FK needs to be the leading column of an index
                
                const fromCol = fk["from"] as string;
                if (!indexedColumns.has(fromCol.toLowerCase())) {
                  findings.push({
                    type: "unindexed_fk",
                    severity: "warning",
                    table: tableName,
                    description: `Foreign key column '${fromCol}' in '${tableName}' → '${String(fk["table"])}' is not indexed`,
                    suggestion: `CREATE INDEX ${quoteIdentifier(`idx_${tableName}_${fromCol}`)} ON ${quoteIdentifier(tableName)}(${quoteIdentifier(fromCol)})`,
                  });
                }
              }
            }
          }

          // Check: Missing FK (columns named _id without FK declaration)
          if (checksToRun.includes("missing_fk")) {
            const fks = fkMap.get(tableName) ?? [];
            const fkColumns = new Set(
              fks.map((fk) => (fk["from"] as string).toLowerCase()),
            );

            for (const col of columns) {
              const colName = col.name;
              if (
                colName.toLowerCase().endsWith("_id") &&
                !fkColumns.has(colName.toLowerCase()) &&
                (col.pk) === 0
              ) {
                let inferredTable = colName.replace(/_id$/i, "").trim();
                if (inferredTable === "") {
                  inferredTable = "parent_table";
                }
                findings.push({
                  type: "missing_fk",
                  severity: "info",
                  table: tableName,
                  description: `Column '${colName}' in '${tableName}' appears to be a reference but has no FOREIGN KEY constraint`,
                  suggestion: `Consider adding: REFERENCES ${quoteIdentifier(inferredTable)}(id) if applicable`,
                });
              }
            }
          }
        }

        // Summary
        const byType: Record<string, number> = {};
        const bySeverity: Record<string, number> = {};
        for (const f of findings) {
          byType[f.type] = (byType[f.type] ?? 0) + 1;
          bySeverity[f.severity] = (bySeverity[f.severity] ?? 0) + 1;
        }

        return {
          success: true,
          findings,
          summary: {
            totalFindings: findings.length,
            byType,
            bySeverity,
          },
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
