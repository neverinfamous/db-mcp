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
import {
  collectVirtualAndShadowTables,
  isExcludedSystemOrShadowTable,
} from "../introspection/diagnostics/helpers.js";

const BASE_TABLES_WHERE = `type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_mcp\\_%' ESCAPE '\\'`;

const isNonEmptyParam = (val: unknown): boolean => {
  if (val === undefined || val === null) return false;
  if (typeof val === "string") {
    return (
      val
        .trim()
        .replace(/^([`"'])(.*)\1$/, "$2")
        .trim() !== ""
    );
  }
  return true;
};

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
        const input = DetectSchemaRisksSchema.parse(params ?? undefined);
        const rec =
          typeof params === "object" && params !== null
            ? (params as Record<string, unknown>)
            : {};
        const limit = isNonEmptyParam(rec["limit"])
          ? input.limit
          : (input.maxTables ??
            input.maxResults ??
            input.maxRows ??
            input.limit);
        const rawIncludeSys = input.includeSystemTables ?? input.includeSystem;
        const excludeSystem =
          input.excludeSystemTables ??
          input.excludeSystem ??
          (rawIncludeSys !== undefined ? !rawIncludeSys : true);
        const includeZeroRisk = isNonEmptyParam(rec["includeZeroRisk"])
          ? input.includeZeroRisk
          : (input.includeZero ?? input.includeZeroRisk);

        // Get all user tables in main schema (excluding sqlite_* and internal _mcp_* metadata tables)
        const tablesResult = await adapter.executeReadQuery(
          `SELECT name FROM main.sqlite_master WHERE ${BASE_TABLES_WHERE} ORDER BY name`,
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

        const { virtualTables, shadowTables } =
          await collectVirtualAndShadowTables(adapter, "main.");

        const tablesToAnalyze: string[] = [];
        for (const row of tablesResult.rows ?? []) {
          const name = rowString(row, "name");
          if (
            isExcludedSystemOrShadowTable(
              name,
              excludeSystem,
              virtualTables,
              shadowTables,
            )
          ) {
            continue;
          }
          tablesToAnalyze.push(name);
        }

        const excludedVtables = [...virtualTables, ...shadowTables];
        const excludeVtableSql =
          excludedVtables.length > 0
            ? ` AND name NOT IN (${excludedVtables.map((n) => `'${n.replace(/'/g, "''")}'`).join(", ")})`
            : "";
        const userTablesCte = `WITH user_tables AS (
  SELECT name FROM main.sqlite_master
  WHERE ${BASE_TABLES_WHERE}${excludeVtableSql}
)`;

        const fkMap = new Map<string, { fkId: number; fkSeq: number; from: string }[]>();
        const pushFk = (tName: string, fkId: number, fkSeq: number, from: string): void => {
          const arr = fkMap.get(tName) ?? [];
          arr.push({ fkId, fkSeq, from });
          fkMap.set(tName, arr);
        };
        try {
          const allFksResult = await adapter.executeReadQuery(
            `${userTablesCte}
             SELECT t.name as tableName, f."id" as fkId, f."seq" as fkSeq, f."from" as fromCol
             FROM user_tables t
             JOIN pragma_foreign_key_list(t.name, 'main') f
             ORDER BY t.name, f."id", f."seq"`,
          );
          for (const row of allFksResult.rows ?? []) {
            const fromCol = rowStringOrNull(row, "fromCol");
            if (fromCol !== null && fromCol !== "") {
              pushFk(rowString(row, "tableName"), rowNumber(row, "fkId"), rowNumber(row, "fkSeq"), fromCol);
            }
          }
        } catch {
          for (const tName of tablesToAnalyze) {
            try {
              const fkRes = await adapter.executeReadQuery(
                `PRAGMA main.foreign_key_list(${quoteSingleIdentifier(tName)})`,
              );
              for (const row of fkRes.rows ?? []) {
                const fromCol = rowStringOrNull(row, "from");
                if (fromCol !== null && fromCol !== "") {
                  pushFk(tName, rowNumber(row, "id"), rowNumber(row, "seq"), fromCol);
                }
              }
            } catch {
              // Ignore
            }
          }
        }

        // Batch row counts in main schema to avoid N+1 queries and temp table shadowing
        const rowCounts = new Map<string, number>();
        const BATCH_SIZE = 50;

        for (let i = 0; i < tablesToAnalyze.length; i += BATCH_SIZE) {
          const batch = tablesToAnalyze.slice(i, i + BATCH_SIZE);
          const queryParts = batch.map(
            (t) =>
              `SELECT '${t.replace(/'/g, "''")}' as tableName, COUNT(*) as cnt FROM "main".${quoteSingleIdentifier(t)}`,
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
                  `SELECT COUNT(*) as cnt FROM "main".${quoteSingleIdentifier(t)}`,
                );
                rowCounts.set(t, toNum(res.rows?.[0]?.["cnt"]));
              } catch {
                rowCounts.set(t, 0);
              }
            }
          }
        }

        const liveColCountByTable = new Map<string, number>();
        const pkColsByTable = new Map<string, string[]>(); // tableName -> ordered lowercase PK columns
        try {
          const colQuery = await adapter.executeReadQuery(
            `${userTablesCte}
             SELECT t.name as tableName, p.name as columnName, p.pk as pkSeq, p.hidden as hidden
             FROM user_tables t
             JOIN pragma_table_xinfo(t.name, 'main') p
             WHERE p.hidden != 1
             ORDER BY t.name, p.cid`,
          );
          const rawPkEntries = new Map<string, { pkSeq: number; col: string }[]>();
          for (const row of colQuery.rows ?? []) {
            const tName = rowString(row, "tableName");
            const cName = rowStringOrNull(row, "columnName");
            if (cName === null || cName === "") continue;
            liveColCountByTable.set(tName, (liveColCountByTable.get(tName) ?? 0) + 1);
            const pkSeq = rowNumber(row, "pkSeq");
            if (pkSeq > 0) {
              const entries = rawPkEntries.get(tName) ?? [];
              entries.push({ pkSeq, col: cName.toLowerCase() });
              rawPkEntries.set(tName, entries);
            }
          }
          for (const [tName, entries] of rawPkEntries.entries()) {
            entries.sort((a, b) => a.pkSeq - b.pkSeq);
            pkColsByTable.set(tName, entries.map((e) => e.col));
          }
        } catch {
          // Fallback handled per table below
        }

        const nonPartialIndexColsByTable = new Map<string, string[][]>();
        const explicitIndexCountByTable = new Map<string, number>();
        const isExplicitIdx = (origin: string | null, idxName: string): boolean =>
          origin === "c" || (origin === null && !idxName.startsWith("sqlite_autoindex_"));
        try {
          const idxQuery = await adapter.executeReadQuery(
            `${userTablesCte},
             all_indexes AS (
               SELECT t.name as tableName, i.name as indexName, i.origin as origin, i.partial as isPartial
               FROM user_tables t
               JOIN pragma_index_list(t.name, 'main') i
             )
             SELECT a.tableName, a.indexName, a.origin, a.isPartial, p.name as columnName, p.seqno as seqno
             FROM all_indexes a
             LEFT JOIN pragma_index_info(a.indexName, 'main') p
             ORDER BY a.tableName, a.indexName, p.seqno`,
          );
          const explicitSeenByTable = new Map<string, Set<string>>();
          const indexColsMap = new Map<string, Map<string, string[]>>();
          for (const row of idxQuery.rows ?? []) {
            const tName = rowString(row, "tableName");
            const idxName = rowString(row, "indexName");
            const origin = rowStringOrNull(row, "origin");
            const isPartial = toNum(row["isPartial"]) !== 0;

            if (isExplicitIdx(origin, idxName)) {
              const seen = explicitSeenByTable.get(tName) ?? new Set<string>();
              seen.add(idxName);
              explicitSeenByTable.set(tName, seen);
            }

            if (!isPartial && row["seqno"] !== null && row["seqno"] !== undefined) {
              const cName = rowStringOrNull(row, "columnName");
              const byIdx = indexColsMap.get(tName) ?? new Map<string, string[]>();
              const cols = byIdx.get(idxName) ?? [];
              cols.push(cName !== null && cName !== "" ? cName.toLowerCase() : "");
              byIdx.set(idxName, cols);
              indexColsMap.set(tName, byIdx);
            }
          }
          for (const [tName, seen] of explicitSeenByTable.entries()) {
            explicitIndexCountByTable.set(tName, seen.size);
          }
          for (const [tName, byIdx] of indexColsMap.entries()) {
            nonPartialIndexColsByTable.set(tName, Array.from(byIdx.values()));
          }
        } catch {
          for (const tName of tablesToAnalyze) {
            try {
              const idxListRes = await adapter.executeReadQuery(
                `PRAGMA main.index_list(${quoteSingleIdentifier(tName)})`,
              );
              let explicitCount = 0;
              const idxColsList: string[][] = [];
              for (const idxRow of idxListRes.rows ?? []) {
                const idxName = rowString(idxRow, "name");
                if (isExplicitIdx(rowStringOrNull(idxRow, "origin"), idxName)) {
                  explicitCount++;
                }
                if (toNum(idxRow["partial"]) === 0 && idxName !== "") {
                  try {
                    const infoRes = await adapter.executeReadQuery(
                      `PRAGMA main.index_info(${quoteSingleIdentifier(idxName)})`,
                    );
                    const cols = (infoRes.rows ?? []).map((r) => {
                      const cName = rowStringOrNull(r, "name");
                      return cName !== null && cName !== "" ? cName.toLowerCase() : "";
                    });
                    if (cols.length > 0) idxColsList.push(cols);
                  } catch {
                    // Ignore per-index info error
                  }
                }
              }
              explicitIndexCountByTable.set(tName, explicitCount);
              if (idxColsList.length > 0) nonPartialIndexColsByTable.set(tName, idxColsList);
            } catch {
              // Ignore per-table index_list error
            }
          }
        }

        let tables: TableRisk[] = [];

        for (const tableName of tablesToAnalyze) {
          let columnCount = liveColCountByTable.get(tableName) ?? 0;
          let pkCols = pkColsByTable.get(tableName) ?? [];

          if (columnCount === 0) {
            try {
              let pragmaRes = await adapter.executeReadQuery(
                `PRAGMA main.table_xinfo(${quoteSingleIdentifier(tableName)})`,
              );
              if (!pragmaRes.rows || pragmaRes.rows.length === 0) {
                pragmaRes = await adapter.executeReadQuery(
                  `PRAGMA main.table_info(${quoteSingleIdentifier(tableName)})`,
                );
              }
              if (pragmaRes.rows && pragmaRes.rows.length > 0) {
                const visibleRows = pragmaRes.rows.filter(
                  (r: Record<string, unknown>) => Number(r["hidden"] ?? 0) !== 1,
                );
                columnCount = visibleRows.length;
                const pkEntries = visibleRows
                  .filter((r: Record<string, unknown>) => Number(r["pk"] ?? 0) > 0)
                  .sort(
                    (a: Record<string, unknown>, b: Record<string, unknown>) =>
                      Number(a["pk"] ?? 0) - Number(b["pk"] ?? 0),
                  );
                pkCols = pkEntries.map((r: Record<string, unknown>) =>
                  typeof r["name"] === "string" ? r["name"].toLowerCase() : "",
                );
                if (pkCols.length > 0) {
                  pkColsByTable.set(tableName, pkCols);
                }
              }
            } catch {
              // Ignore fallback failure
            }
          }

          // Skip if we couldn't get column info (e.g., some virtual tables)
          if (columnCount === 0) {
            continue;
          }

          const hasPrimaryKey = pkCols.length > 0;
          const rowCount = rowCounts.get(tableName) ?? 0;
          const indexCount = explicitIndexCountByTable.get(tableName) ?? 0;

          // Group foreign keys by fkId (ordered by fkSeq) and check composite prefix coverage
          const foreignKeys = fkMap.get(tableName) ?? [];
          const fkGroups = new Map<number, { fkSeq: number; from: string }[]>();
          for (const fk of foreignKeys) {
            let group = fkGroups.get(fk.fkId);
            if (!group) {
              group = [];
              fkGroups.set(fk.fkId, group);
            }
            group.push({ fkSeq: fk.fkSeq, from: fk.from });
          }
          const foreignKeyCount = fkGroups.size;
          const unindexedFkMap = new Map<string, string>();
          const tableIdxSeqs = nonPartialIndexColsByTable.get(tableName) ?? [];

          for (const group of fkGroups.values()) {
            group.sort((a, b) => a.fkSeq - b.fkSeq);
            const fkColsLower = group.map((g) => g.from.toLowerCase());
            const fkColSet = new Set(fkColsLower);
            const isCoveredBySeq = (idxCols: string[]): boolean => {
              if (idxCols.length < fkColsLower.length) return false;
              const prefix = idxCols.slice(0, fkColsLower.length);
              return (
                prefix.every((p) => p !== "" && fkColSet.has(p)) &&
                fkColsLower.every((c) => c !== "" && prefix.includes(c))
              );
            };
            const isIndexed =
              isCoveredBySeq(pkCols) ||
              tableIdxSeqs.some((seq) => isCoveredBySeq(seq));
            if (!isIndexed) {
              for (const g of group) {
                const lowerKey = g.from.toLowerCase();
                if (!unindexedFkMap.has(lowerKey)) {
                  unindexedFkMap.set(lowerKey, g.from);
                }
              }
            }
          }
          const unindexedForeignKeys = Array.from(unindexedFkMap.values());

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
          if (largeUnindexedScore > 0) {
            recommendations.push(
              indexCount === 0
                ? `Table has ${String(rowCount)} rows but no indexes. Add indexes on frequently queried columns.`
                : `Table has ${String(rowCount)} rows and only ${String(indexCount)} index. Consider adding indexes on frequently queried columns.`,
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
        if (!includeZeroRisk) {
          tables = tables.filter((t) => t.riskScore > 0);
        }

        tables.sort(
          (a, b) =>
            b.riskScore - a.riskScore || a.name.localeCompare(b.name),
        );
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
