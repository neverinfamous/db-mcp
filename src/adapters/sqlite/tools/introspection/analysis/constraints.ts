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
import { stripSqlComments } from "../../../../sqlite-helpers.js";
import { extractVirtualTableModule } from "../../virtual/helpers.js";
import {
  mapStrictAliases,
  resolveGraphTargetTable,
} from "../graph/helpers.js";
import { quoteSingleIdentifier } from "../../../../../utils/identifiers.js";
import { rowString, rowStringOrNull } from "../../../../../utils/row-accessors.js";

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
        const input = ConstraintAnalysisSchema.parse(
          mapStrictAliases(params, {
            tableName: "table",
            name: "table",
            target: "table",
            check: "checks",
            excludeSystem: "excludeSystemTables",
          }),
        );

        if (input.table !== undefined) {
          const resolved = await resolveGraphTargetTable(
            adapter,
            input.table,
            "Constraint analysis",
          );
          if (!resolved.ok) return resolved.response;
          input.table = resolved.canonicalName;
        }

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
            const sql = rowStringOrNull(r, "sql");
            if (sql && /^\s*CREATE\s+VIRTUAL\s+TABLE\b/i.test(stripSqlComments(sql))) {
              const v = rowString(r, "name");
              virtualTableNames.add(v);
              const moduleName = extractVirtualTableModule(sql).toLowerCase();
              if (moduleName.startsWith("fts")) {
                shadowTables.add(`${v}_data`);
                shadowTables.add(`${v}_idx`);
                shadowTables.add(`${v}_content`);
                shadowTables.add(`${v}_docsize`);
                shadowTables.add(`${v}_config`);
                shadowTables.add(`${v}_segments`);
                shadowTables.add(`${v}_segdir`);
                shadowTables.add(`${v}_stat`);
              } else if (moduleName === "rtree" || moduleName === "rtree_i32") {
                shadowTables.add(`${v}_node`);
                shadowTables.add(`${v}_parent`);
                shadowTables.add(`${v}_rowid`);
              }
            }
          }
        } catch {
          // Ignore
        }

        let tables: string[] = [];
        for (const t of schema.tables) {
          if (t.type === 'view') continue;
          const name = t.name;
          const lowerName = name.toLowerCase();
          if (lowerName.startsWith("sqlite_") || lowerName.startsWith("_mcp_")) continue;
          if (input.excludeSystemTables !== false && isSpatialiteSystemTable(name)) continue;
          if (shadowTables.has(name) || virtualTableNames.has(name)) continue;
          tables.push(name);
        }

        if (input.table !== undefined) {
          const targetLower = input.table.toLowerCase();
          tables = tables.filter((t) => t.toLowerCase() === targetLower);
        }

        if (input.table !== undefined && tables.length === 0) {
          if (virtualTableNames.has(input.table)) {
            return {
              success: false,
              error: `Entity '${input.table}' is a virtual table. Constraint analysis only supports standard tables.`,
              code: "VALIDATION_ERROR",
              category: "validation",
              recoverable: false,
            };
          }
          return {
            success: false,
            error: `Table '${input.table}' is excluded from results (likely because it is a system or shadow table). SQLite internal/shadow tables are always excluded. For SpatiaLite tables, pass excludeSystemTables: false to include them.`,
            code: "VALIDATION_ERROR",
            category: "validation",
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
               SELECT t.name as tableName, f.id as fkId, f."table" as referencedTable, f."from" as fromCol, f.seq as seq 
               FROM user_tables t 
               JOIN pragma_foreign_key_list(t.name) f
               ORDER BY t.name, f.id, f.seq`
            );
            for (const row of allFksResult.rows ?? []) {
              const tName = rowString(row, "tableName");
              if (!fkMap.has(tName)) fkMap.set(tName, []);
              const arr = fkMap.get(tName);
              if (arr) {
                arr.push({
                  id: Number(row["fkId"] ?? 0),
                  table: row["referencedTable"],
                  from: row["fromCol"],
                  seq: Number(row["seq"] ?? 0),
                });
              }
            }
          } catch {
            for (const tName of tables) {
              try {
                const fkResult = await adapter.executeReadQuery(
                  `PRAGMA foreign_key_list(${quoteSingleIdentifier(tName)})`,
                );
                fkMap.set(tName, fkResult.rows ?? []);
              } catch {
                // Ignore individual table errors
              }
            }
          }
        }

        // Fetch all indexed column sequences (including auto-indexes for UNIQUE constraints)
        const tableIndexCols = new Map<string, string[][]>();
        if (checksToRun.includes("unindexed_fk")) {
          try {
            const idxColsResult = await adapter.executeReadQuery(
              `SELECT m.name as indexName, m.tbl_name as tableName, p.name as columnName, p.seqno as seqno
               FROM sqlite_master m
               JOIN pragma_index_info(m.name) p
               WHERE m.type = 'index' AND m.tbl_name NOT LIKE 'sqlite_%'
               ORDER BY m.name, p.seqno`
            );
            const byIndex = new Map<string, { table: string; cols: string[] }>();
            for (const row of idxColsResult.rows ?? []) {
              const idxName = rowString(row, "indexName");
              const tName = rowString(row, "tableName");
              const cName = rowStringOrNull(row, "columnName");
              let entry = byIndex.get(idxName);
              if (!entry) {
                entry = { table: tName, cols: [] };
                byIndex.set(idxName, entry);
              }
              entry.cols.push(cName ? cName.toLowerCase() : "<expression>");
            }
            for (const { table: tName, cols } of byIndex.values()) {
              let list = tableIndexCols.get(tName);
              if (!list) {
                list = [];
                tableIndexCols.set(tName, list);
              }
              list.push(cols);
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
            generated: c.generated === true,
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
              if (col.generated) continue;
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
              const indexColSeqs: string[][] = [
                ...(tableIndexCols.get(tableName) ?? []),
              ];

              // Also treat the primary key columns (ordered by pkIndex) as an index
              const pkCols = columns
                .filter((c) => c.pk !== 0)
                .sort((a, b) => a.pkIndex - b.pkIndex)
                .map((c) => c.name.toLowerCase());
              if (pkCols.length > 0) {
                indexColSeqs.push(pkCols);
              }

              const groupedFks = new Map<
                number,
                { table: string; cols: string[] }
              >();
              for (const fk of fks) {
                const fkId = Number(fk["id"] ?? 0);
                const fromCol = rowString(fk, "from");
                const refTable = String(fk["table"]);
                let group = groupedFks.get(fkId);
                if (!group) {
                  group = { table: refTable, cols: [] };
                  groupedFks.set(fkId, group);
                }
                group.cols.push(fromCol);
              }

              for (const [, group] of groupedFks) {
                const fkColsLower = group.cols.map((c) => c.toLowerCase());
                const isIndexed = indexColSeqs.some((idxCols) => {
                  if (idxCols.length < fkColsLower.length) return false;
                  const prefix = idxCols.slice(0, fkColsLower.length);
                  return fkColsLower.every((c) => prefix.includes(c));
                });

                if (!isIndexed) {
                  if (group.cols.length === 1) {
                    const fromCol = group.cols[0] ?? "";
                    findings.push({
                      type: "unindexed_fk",
                      severity: "warning",
                      table: tableName,
                      description: `Foreign key column '${fromCol}' in '${tableName}' → '${group.table}' is not indexed`,
                      suggestion: `CREATE INDEX ${quoteSingleIdentifier(`idx_${tableName}_${fromCol}`)} ON ${quoteSingleIdentifier(tableName)}(${quoteSingleIdentifier(fromCol)})`,
                    });
                  } else {
                    const colList = group.cols.join(", ");
                    const quotedCols = group.cols
                      .map((c) => quoteSingleIdentifier(c))
                      .join(", ");
                    const idxName = `idx_${tableName}_${group.cols.join("_")}`;
                    findings.push({
                      type: "unindexed_fk",
                      severity: "warning",
                      table: tableName,
                      description: `Composite foreign key (${colList}) in '${tableName}' → '${group.table}' is not indexed`,
                      suggestion: `CREATE INDEX ${quoteSingleIdentifier(idxName)} ON ${quoteSingleIdentifier(tableName)}(${quotedCols})`,
                    });
                  }
                }
              }
            }
          }

          // Check: Missing FK (columns named _id without FK declaration)
          if (checksToRun.includes("missing_fk")) {
            const fks = fkMap.get(tableName) ?? [];
            const fkColumns = new Set(
              fks.map((fk) => rowString(fk, "from").toLowerCase()),
            );

            for (const col of columns) {
              if (col.generated) continue;
              const colName = col.name;
              if (
                colName.toLowerCase().endsWith("_id") &&
                !fkColumns.has(colName.toLowerCase()) &&
                (col.pk) === 0
              ) {
                let inferredTable = colName
                  .replace(/_+id$/i, "")
                  .replace(/^_+/, "")
                  .trim();
                if (inferredTable === "") {
                  inferredTable = "parent_table";
                }
                findings.push({
                  type: "missing_fk",
                  severity: "info",
                  table: tableName,
                  description: `Column '${colName}' in '${tableName}' appears to be a reference but has no FOREIGN KEY constraint`,
                  suggestion: `Consider adding: REFERENCES ${quoteSingleIdentifier(inferredTable)}(id) if applicable`,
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
