/**
 * SQLite Schema Risk Detection Tool
 *
 * Detects schema health risks — missing indexes on FK columns,
 * tables without primary keys, wide tables, and large unindexed tables.
 * Replaces the connection spike tool from postgres-mcp/mysql-mcp with
 * a more useful analysis for embedded databases.
 *
 * Tools:
 *   - sqlite_stats_detect_schema_risks: multi-factor schema health scoring
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";

import {
  PerformanceDetectSchemaRisksOutputSchema,
  DetectSchemaRisksSchema,
} from "../../schemas/performance.js";
import { rowString, rowStringOrNull, rowNumber } from "../../../../utils/row-accessors.js";
import { toNum, riskFromScore } from "./anomaly-detection.js";
import type { RiskLevel } from "./anomaly-detection.js";
import { isSpatialiteSystemTable } from "../schema/tables.js";

// =============================================================================
// Schema
// =============================================================================

// =============================================================================
// Tool Creator
// =============================================================================

export function createDetectSchemaRisksTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_detect_schema_risks",
    description:
      "Scores tables by schema health risk using multiple factors: " +
      "missing indexes on foreign key columns, tables without primary keys, " +
      "wide tables (>20 columns), and large unindexed tables. Returns " +
      "per-table risk scores (0-100) with actionable recommendations.",
    group: "performance",
    inputSchema: DetectSchemaRisksSchema,
    outputSchema: PerformanceDetectSchemaRisksOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Detect Schema Risks"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = DetectSchemaRisksSchema.parse(params);
        const limit = input.limit;
        const excludeSystem = input.excludeSystemTables !== false;

        // Get all user tables
        const tablesResult = await adapter.executeReadQuery(
          `SELECT name FROM sqlite_master
           WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
           ORDER BY name`,
        );

        interface TableRisk {
          name: string;
          rowCount: number;
          columnCount: number;
          indexCount: number;
          hasPrimaryKey: boolean;
          foreignKeyCount: number;
          unindexedForeignKeys: string[];
          riskScore: number;
          riskLevel: RiskLevel;
          factors: {
            missingFkIndexes: number;
            wideTable: number;
            noPrimaryKey: number;
            largeUnindexed: number;
          };
          recommendations: string[];
        }

        const fkMap = new Map<string, Record<string, unknown>[]>();
        try {
          const allFksResult = await adapter.executeReadQuery(
            `WITH user_tables AS (
               SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
             )
             SELECT t.name as tableName, f."id" as fkId, f."seq" as fkSeq, f."table" as referencedTable, f."from" as fromCol 
             FROM user_tables t 
             JOIN pragma_foreign_key_list(t.name) f`
          );
          for (const row of allFksResult.rows ?? []) {
            const tName = rowString(row, "tableName");
            if (!fkMap.has(tName)) fkMap.set(tName, []);
            const arr = fkMap.get(tName);
            if (arr) {
              arr.push({ fkId: row["fkId"], fkSeq: row["fkSeq"], table: row["referencedTable"], from: row["fromCol"] });
            }
          }
        } catch {
          // Ignore
        }

        const schema = await adapter.getSchema();

        // Determine virtual tables to prevent UNION ALL count failures
        const virtualTableNames = new Set<string>();
        try {
          const sqlResult = await adapter.executeReadQuery(`SELECT name, sql FROM sqlite_master WHERE type='table'`);
          for (const row of sqlResult.rows ?? []) {
            if (/^\s*CREATE\s+VIRTUAL\s+TABLE/i.test(rowString(row, "sql"))) {
              const baseName = rowString(row, "name");
              virtualTableNames.add(baseName);
              // Exclude SQLite FTS shadow tables
              virtualTableNames.add(`${baseName}_data`);
              virtualTableNames.add(`${baseName}_idx`);
              virtualTableNames.add(`${baseName}_docsize`);
              virtualTableNames.add(`${baseName}_config`);
              virtualTableNames.add(`${baseName}_content`);
              virtualTableNames.add(`${baseName}_stat`);
              virtualTableNames.add(`${baseName}_segments`);
              virtualTableNames.add(`${baseName}_segdir`);
              virtualTableNames.add(`${baseName}_node`);
              virtualTableNames.add(`${baseName}_parent`);
              virtualTableNames.add(`${baseName}_rowid`);
            }
          }
        } catch {
          // Ignore
        }
        
        const tablesToAnalyze: string[] = [];
        const safeTables: string[] = [];
        const virtualTables: string[] = [];
        
        for (const row of tablesResult.rows ?? []) {
          const name = rowString(row, "name");
          if (excludeSystem && isSpatialiteSystemTable(name)) continue;
          if (virtualTableNames.has(name)) {
            virtualTables.push(name);
            continue; // Virtual tables manage their own schema, do not analyze them for schema risks
          }
          tablesToAnalyze.push(name);
          safeTables.push(name);
        }
        
        // Batch row counts to avoid N+1 queries
        const rowCounts = new Map<string, number>();
        const BATCH_SIZE = 50;
        
        for (let i = 0; i < safeTables.length; i += BATCH_SIZE) {
          const batch = safeTables.slice(i, i + BATCH_SIZE);
          const queryParts = batch.map(
            (t) =>
              `SELECT '${t.replace(/'/g, "''")}' as tableName, COUNT(*) as cnt FROM ${quoteSingleIdentifier(t)}`,
          );
          const query = queryParts.join(" UNION ALL ");
          try {
            const countResult = await adapter.executeReadQuery(query);
            for (const row of countResult.rows ?? []) {
              rowCounts.set(rowString(row, "tableName"), toNum(row["cnt"]));
            }
          } catch {
            for (const t of batch) {
              try {
                const res = await adapter.executeReadQuery(
                  `SELECT COUNT(*) as cnt FROM ${quoteSingleIdentifier(t)}`,
                );
                rowCounts.set(t, toNum(res.rows?.[0]?.["cnt"]));
              } catch {
                rowCounts.set(t, 0);
              }
            }
          }
        }
        
        // Removed virtualTables row counting as they are excluded from analysis
        const tableInfoByName = new Map<string, NonNullable<typeof schema.tables>[0]>();
        for (const t of schema.tables ?? []) {
          tableInfoByName.set(t.name, t);
        }

        const indexesByTable = new Map<string, NonNullable<typeof schema.indexes>[0][]>();
        for (const idx of schema.indexes ?? []) {
          let arr = indexesByTable.get(idx.tableName);
          if (!arr) {
            arr = [];
            indexesByTable.set(idx.tableName, arr);
          }
          arr.push(idx);
        }

        const pkFirstCols = new Map<string, string>(); // tableName -> first pk column
        try {
          const pkQuery = await adapter.executeReadQuery(
            `WITH user_tables AS (
               SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
             )
             SELECT t.name as tableName, p.name as columnName
             FROM user_tables t
             JOIN pragma_table_info(t.name) p
             WHERE p.pk = 1`
          );
          for (const row of pkQuery.rows ?? []) {
             pkFirstCols.set(rowString(row, "tableName"), rowString(row, "columnName").toLowerCase());
          }
        } catch {
          // Ignore
        }

        const indexedFirstCols = new Map<string, Set<string>>(); // tableName -> Set of lowercase column names
        try {
          const idxQuery = await adapter.executeReadQuery(
            `WITH user_tables AS (
               SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
             ),
             all_indexes AS (
               SELECT t.name as tableName, i.name as indexName
               FROM user_tables t
               JOIN pragma_index_list(t.name) i
             )
             SELECT a.tableName, p.name as columnName
             FROM all_indexes a
             JOIN pragma_index_info(a.indexName) p
             WHERE p.seqno = 0`
          );
          for (const row of idxQuery.rows ?? []) {
             const tName = rowString(row, "tableName");
             const cName = rowStringOrNull(row, "columnName");
             if (cName) {
               let set = indexedFirstCols.get(tName);
               if (!set) {
                 set = new Set();
                 indexedFirstCols.set(tName, set);
               }
               set.add(cName.toLowerCase());
             }
          }
        } catch {
          // Ignore
        }

        let tables: TableRisk[] = [];

        for (const tableName of tablesToAnalyze) {
          let tableInfo = tableInfoByName.get(tableName);
          
          if (!tableInfo?.columns || tableInfo.columns.length === 0) {
            // Attempt to dynamically fetch if missing from cached schema (e.g., newly created table in same transaction)
            try {
              const pragmaRes = await adapter.executeReadQuery(`PRAGMA table_info(${quoteSingleIdentifier(tableName)})`);
              if (pragmaRes.rows && pragmaRes.rows.length > 0) {
                const cols = pragmaRes.rows.map((r: Record<string, unknown>) => ({
                  name: typeof r["name"] === "string" ? r["name"] : "",
                  type: typeof r["type"] === "string" ? r["type"] : "",
                  notNull: r["notnull"] === 1,
                  primaryKey: Number(r["pk"] ?? 0) > 0,
                  defaultValue: r["dflt_value"] === null ? null : (typeof r["dflt_value"] === "string" ? r["dflt_value"] : String(Number(r["dflt_value"])))
                }));
                tableInfo = { name: tableName, type: "table", columns: cols };
              }
            } catch {
              // Ignore fallback failure
            }
          }
          
          // Skip if we couldn't get column info (e.g., some virtual tables)
          if (!tableInfo?.columns || tableInfo.columns.length === 0) {
            continue;
          }

          const columnCount = tableInfo.columns.length;
          let hasPrimaryKey = false;
          for (const c of tableInfo.columns) {
            if (c.primaryKey) {
              hasPrimaryKey = true;
            }
          }
          const rowCount = rowCounts.get(tableName) ?? 0;

          const tableIndexes = indexesByTable.get(tableName) ?? [];
          const indexCount = tableIndexes.length;
          
          // Get foreign keys and check if their columns are indexed
          const foreignKeys = fkMap.get(tableName) ?? [];
          let foreignKeyCount = 0;
          const seenFkIds = new Set<number>();
          for (const fk of foreignKeys) {
            const fkId = rowNumber(fk, "fkId");
            if (!seenFkIds.has(fkId)) {
              seenFkIds.add(fkId);
              foreignKeyCount++;
            }
          }
          const unindexedFkSet = new Set<string>();

          for (const fk of foreignKeys) {
            const fkCol = fk["from"];
            const fkSeq = rowNumber(fk, "fkSeq");
            if (fkSeq !== 0) continue; // Only check the leading column of the foreign key constraint
            if (typeof fkCol === "string") {
              const colLower = fkCol.toLowerCase();
              if (
                !indexedFirstCols.get(tableName)?.has(colLower) &&
                pkFirstCols.get(tableName) !== colLower
              ) {
                unindexedFkSet.add(fkCol);
              }
            }
          }
          const unindexedForeignKeys = Array.from(unindexedFkSet);

          // Risk scoring
          // Factor 1: Missing indexes on FK columns (30%)
          let fkIndexScore = 0;
          if (unindexedForeignKeys.length >= 3) fkIndexScore = 100;
          else if (unindexedForeignKeys.length === 2) fkIndexScore = 70;
          else if (unindexedForeignKeys.length === 1) fkIndexScore = 40;

          // Factor 2: Wide table (20%)
          let wideScore = 0;
          if (columnCount >= 40) wideScore = 100;
          else if (columnCount >= 30) wideScore = 70;
          else if (columnCount >= 20) wideScore = 40;

          // Factor 3: No primary key (25%)
          let noPkScore = 0;
          if (!hasPrimaryKey) {
            noPkScore = rowCount >= 1000 ? 100 : rowCount >= 100 ? 70 : 40;
          }

          // Factor 4: Large unindexed table (25%)
          let largeUnindexedScore = 0;
          if (indexCount === 0 && !hasPrimaryKey && rowCount >= 10000) largeUnindexedScore = 100;
          else if (indexCount === 0 && !hasPrimaryKey && rowCount >= 1000)
            largeUnindexedScore = 60;
          else if ((indexCount === 0 || indexCount <= 1) && rowCount >= 50000)
            largeUnindexedScore = 50;

          const riskScore = Math.round(
            fkIndexScore * 0.3 +
              wideScore * 0.2 +
              noPkScore * 0.25 +
              largeUnindexedScore * 0.25,
          );

          const recommendations: string[] = [];
          if (unindexedForeignKeys.length > 0) {
            recommendations.push(
              `Create indexes on foreign key columns: ${unindexedForeignKeys.join(", ")}. Without indexes, JOINs on these columns cause full table scans.`,
            );
          }
          if (!hasPrimaryKey) {
            recommendations.push(
              "Table has no explicit PRIMARY KEY. Add one for efficient lookups and to avoid implicit rowid-based addressing.",
            );
          }
          if (columnCount >= 20) {
            recommendations.push(
              `Table has ${String(columnCount)} columns. Consider normalizing into related tables to reduce row width.`,
            );
          }
          if (indexCount === 0 && rowCount >= 1000) {
            recommendations.push(
              `Table has ${String(rowCount)} rows but no indexes. Add indexes on frequently queried columns.`,
            );
          }

          tables.push({
            name: tableName,
            rowCount,
            columnCount,
            indexCount,
            hasPrimaryKey,
            foreignKeyCount,
            unindexedForeignKeys,
            riskScore,
            riskLevel: riskFromScore(riskScore),
            factors: {
              missingFkIndexes: Math.round(fkIndexScore * 0.3),
              wideTable: Math.round(wideScore * 0.2),
              noPrimaryKey: Math.round(noPkScore * 0.25),
              largeUnindexed: Math.round(largeUnindexedScore * 0.25),
            },
            recommendations,
          });
        }

        const totalAnalyzed = tables.length;

        const highRiskCount = tables.filter((t) => t.riskScore >= 60).length;

        // Sort by risk score descending, then limit
        if (!input.includeZeroRisk) {
          tables = tables.filter((t) => t.riskScore > 0);
        }

        tables.sort((a, b) => b.riskScore - a.riskScore);
        tables = tables.slice(0, limit);

        const summary =
          highRiskCount === 0
            ? `No high-risk schema issues detected across ${String(totalAnalyzed)} tables`
            : `${String(highRiskCount)} table(s) with schema health risks out of ${String(totalAnalyzed)} analyzed`;

        return {
          success: true,
          tables,
          highRiskCount,
          totalAnalyzed,
          summary,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
