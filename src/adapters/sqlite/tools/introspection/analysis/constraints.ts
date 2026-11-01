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
import { isPartialIndexSql } from "../diagnostics/helpers.js";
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
            table_name: "table",
            tbl: "table",
            name: "table",
            target: "table",
            check: "checks",
            checksToRun: "checks",
            checks_to_run: "checks",
            excludeSystem: "excludeSystemTables",
            exclude_system: "excludeSystemTables",
            exclude_system_tables: "excludeSystemTables",
          }),
        );

        if (input.table !== undefined) {
          const resolved = await resolveGraphTargetTable(
            adapter,
            input.table,
            "Constraint analysis",
          );
          if (!resolved.ok) {
            const validChecks = new Set([
              "missing_pk",
              "missing_not_null",
              "unindexed_fk",
              "missing_fk",
            ]);
            const unquoteCheckItem = (s: string): string =>
              s
                .trim()
                .replace(/^["'`]|["'`]$/g, "")
                .trim()
                .toLowerCase();
            let candidateParts: string[] = [];
            const rawTrimmed = input.table.trim();
            if (rawTrimmed.startsWith("[") && rawTrimmed.endsWith("]")) {
              try {
                const parsed: unknown = JSON.parse(rawTrimmed);
                if (Array.isArray(parsed)) {
                  candidateParts = parsed
                    .filter((item): item is string => typeof item === "string")
                    .map(unquoteCheckItem)
                    .filter((s) => s.length > 0);
                }
              } catch {
                // Fall through to comma-split
              }
            }
            if (candidateParts.length === 0) {
              candidateParts = rawTrimmed
                .split(",")
                .map(unquoteCheckItem)
                .filter((s) => s.length > 0);
            }
            if (
              candidateParts.length > 0 &&
              candidateParts.every(
                (p) => validChecks.has(p) || p === "all" || p === "*",
              )
            ) {
              const nonWildcardParts = candidateParts.filter(
                (p) => p !== "all" && p !== "*",
              );
              if (input.checks === undefined && nonWildcardParts.length > 0) {
                input.checks = nonWildcardParts as (
                  | "missing_pk"
                  | "missing_not_null"
                  | "unindexed_fk"
                  | "missing_fk"
                )[];
              }
              input.table = undefined;
            } else {
              return resolved.response;
            }
          } else {
            input.table = resolved.canonicalName;
          }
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
                 SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_mcp\\_%' ESCAPE '\\'
               )
               SELECT t.name as tableName, f.id as fkId, f."table" as referencedTable, f."from" as fromCol, f.seq as seq 
               FROM user_tables t 
               JOIN pragma_foreign_key_list(t.name, 'main') f
               ORDER BY t.name, f.id, f.seq`
            );
            for (const row of allFksResult.rows ?? []) {
              const tKey = rowString(row, "tableName").toLowerCase();
              if (!fkMap.has(tKey)) fkMap.set(tKey, []);
              const arr = fkMap.get(tKey);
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
                  `PRAGMA main.foreign_key_list(${quoteSingleIdentifier(tName)})`,
                );
                fkMap.set(tName.toLowerCase(), fkResult.rows ?? []);
              } catch {
                // Ignore individual table errors
              }
            }
          }
        }

        // Fetch all indexed column sequences (including auto-indexes for UNIQUE constraints, excluding partial indexes)
        const tableIndexCols = new Map<string, (string | null)[][]>();
        if (checksToRun.includes("unindexed_fk")) {
          try {
            const idxColsResult = await adapter.executeReadQuery(
              `SELECT m.name as indexName, m.tbl_name as tableName, m.sql as indexSql, p.name as columnName, p.seqno as seqno
               FROM sqlite_master m
               JOIN pragma_index_info(m.name, 'main') p
               WHERE m.type = 'index' AND m.tbl_name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND m.tbl_name NOT LIKE '\\_mcp\\_%' ESCAPE '\\'
               ORDER BY m.name, p.seqno`
            );
            const byIndex = new Map<string, { tableKey: string; cols: (string | null)[] }>();
            for (const row of idxColsResult.rows ?? []) {
              const indexSql = rowStringOrNull(row, "indexSql");
              if (isPartialIndexSql(indexSql)) continue;
              const idxName = rowString(row, "indexName");
              const tKey = rowString(row, "tableName").toLowerCase();
              const cName = rowStringOrNull(row, "columnName");
              let entry = byIndex.get(idxName);
              if (!entry) {
                entry = { tableKey: tKey, cols: [] };
                byIndex.set(idxName, entry);
              }
              entry.cols.push(cName ? cName.toLowerCase() : null);
            }
            for (const { tableKey, cols } of byIndex.values()) {
              let list = tableIndexCols.get(tableKey);
              if (!list) {
                list = [];
                tableIndexCols.set(tableKey, list);
              }
              list.push(cols);
            }
          } catch {
            try {
              const idxListResult = await adapter.executeReadQuery(
                `SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND tbl_name NOT LIKE '\\_mcp\\_%' ESCAPE '\\'`,
              );
              for (const idxRow of idxListResult.rows ?? []) {
                if (isPartialIndexSql(rowStringOrNull(idxRow, "sql"))) continue;
                const idxName = rowString(idxRow, "name");
                const tKey = rowString(idxRow, "tbl_name").toLowerCase();
                try {
                  const infoRes = await adapter.executeReadQuery(
                    `PRAGMA main.index_info(${quoteSingleIdentifier(idxName)})`,
                  );
                  const cols = (infoRes.rows ?? []).map((r) => {
                    const c = rowStringOrNull(r, "name");
                    return c ? c.toLowerCase() : null;
                  });
                  let list = tableIndexCols.get(tKey);
                  if (!list) {
                    list = [];
                    tableIndexCols.set(tKey, list);
                  }
                  list.push(cols);
                } catch {
                  // Ignore individual index errors
                }
              }
            } catch {
              // Ignore
            }
          }
        }

        for (const tableName of tables) {
          const tableKey = tableName.toLowerCase();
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
            const fks = fkMap.get(tableKey) ?? [];

            if (fks.length > 0) {
              const indexColSeqs: (string | null)[][] = [
                ...(tableIndexCols.get(tableKey) ?? []),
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
            const fks = fkMap.get(tableKey) ?? [];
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
