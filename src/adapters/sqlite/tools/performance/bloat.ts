import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";

import {
  PerformanceDetectBloatOutputSchema,
  DetectBloatSchema,
} from "../../schemas/performance.js";
import { isSpatialiteSystemTable } from "../schema/tables.js";
import { toNum, riskFromScore, type RiskLevel } from "./anomaly-detection.js";
import { rowString, rowStringOrNull } from "../../../../utils/row-accessors.js";

// =============================================================================
// Helper: get PRAGMA value
// =============================================================================

async function getPragmaNumber(
  adapter: SqliteAdapter,
  pragma: string,
): Promise<number> {
  const result = await adapter.executeReadQuery(`PRAGMA ${pragma}`);
  const row = result.rows?.[0];
  if (!row) return 0;
  const firstValue = Object.values(row)[0];
  const num = Number(firstValue);
  return isNaN(num) ? 0 : num;
}

async function getPragmaValue(
  adapter: SqliteAdapter,
  pragma: string,
): Promise<string> {
  const result = await adapter.executeReadQuery(`PRAGMA ${pragma}`);
  const row = result.rows?.[0];
  if (!row) return "unknown";
  const firstValue = Object.values(row)[0];
  if (typeof firstValue === "string") return firstValue;
  if (typeof firstValue === "number" || typeof firstValue === "boolean")
    return String(firstValue);
  return "unknown";
}

// =============================================================================
// sqlite_stats_detect_bloat
// =============================================================================

export function createDetectBloatRiskTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_detect_bloat_risk",
    description:
      "Scores database and tables by fragmentation/bloat risk using " +
      "multiple factors: free page ratio, per-table size, auto_vacuum status, " +
      "and journal mode. Returns per-table risk scores (0-100), database-level " +
      "metrics, and actionable recommendations.",
    group: "performance",
    inputSchema: DetectBloatSchema,
    outputSchema: PerformanceDetectBloatOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Detect Bloat Risk"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = DetectBloatSchema.parse(params);
        //       const queryParams: unknown[] = [];
        const limit = input.limit;
        const excludeSystem = input.excludeSystemTables !== false;

        // Database-level metrics
        const pageSize = await getPragmaNumber(adapter, "page_size");
        const totalPages = await getPragmaNumber(adapter, "page_count");
        const freePages = await getPragmaNumber(adapter, "freelist_count");
        const journalMode = await getPragmaValue(adapter, "journal_mode");
        const avRaw = await getPragmaNumber(adapter, "auto_vacuum");
        const autoVacuum =
          (["none", "full", "incremental"] as const)[avRaw] ?? "none";

        const totalSizeBytes = totalPages * pageSize;
        const dbFragPct =
          totalPages > 0
            ? Math.round((freePages / totalPages) * 10000) / 100
            : 0;

        let tables = await gatherTableBloat(
          adapter,
          pageSize,
          totalSizeBytes,
          dbFragPct,
          autoVacuum,
          journalMode,
          excludeSystem,
        );

        const totalAnalyzed = tables.length;

        const highRiskCount = tables.filter((t) => t.riskScore >= 60).length;

        if (!input.includeZeroRisk) {
          tables = tables.filter((t) => t.riskScore > 0);
        }

        tables.sort((a, b) => b.riskScore - a.riskScore);
        tables = tables.slice(0, limit);

        const summary =
          highRiskCount === 0
            ? `No high-risk bloat detected across ${String(totalAnalyzed)} tables (db fragmentation: ${String(dbFragPct)}%)`
            : `${String(highRiskCount)} table(s) at elevated bloat risk out of ${String(totalAnalyzed)} analyzed (db fragmentation: ${String(dbFragPct)}%)`;

        return {
          success: true,
          database: {
            totalSizeBytes,
            pageSize,
            totalPages,
            freePages,
            fragmentationPct: dbFragPct,
            journalMode,
            autoVacuum,
          },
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

interface TableBloatEntry {
  name: string;
  sizeBytes: number;
  pageCount: number;
  rowCount: number;
  pctOfTotal: number;
  riskScore: number;
  riskLevel: RiskLevel;
  factors: {
    fragmentation: number;
    tableSizeImpact: number;
    autoVacuumStatus: number;
    journalMode: number;
  };
  recommendations: string[];
}

async function gatherTableBloat(
  adapter: SqliteAdapter,
  pageSize: number,
  totalSizeBytes: number,
  dbFragPct: number,
  autoVacuum: string,
  journalMode: string,
  excludeSystem: boolean,
): Promise<TableBloatEntry[]> {
  const tables: TableBloatEntry[] = [];

  try {
    const dbstatResult = await adapter.executeReadQuery(
      `WITH tree_sizes AS (
         SELECT name, SUM(pgsize) as bytes, COUNT(pgsize) as pages FROM dbstat GROUP BY name
       )
       SELECT m.name, 
              COALESCE(t.bytes, 0) + COALESCE(SUM(i_s.bytes), 0) as size_bytes,
              COALESCE(t.pages, 0) + COALESCE(SUM(i_s.pages), 0) as page_count
       FROM sqlite_master m
       LEFT JOIN tree_sizes t ON t.name = m.name
       LEFT JOIN sqlite_master i ON i.type = 'index' AND i.tbl_name = m.name
       LEFT JOIN tree_sizes i_s ON i_s.name = i.name
       WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite_%'
       GROUP BY m.name ORDER BY size_bytes DESC`,
    );

    const virtualTableNames = new Set<string>();
    try {
      const sqlResult = await adapter.executeReadQuery(`SELECT name, sql FROM sqlite_master WHERE type='table'`);
      for (const row of sqlResult.rows ?? []) {
        if (/^\s*CREATE\s+VIRTUAL\s+TABLE/i.test(rowStringOrNull(row, "sql") || "")) {
          const baseName = rowString(row, "name");
          virtualTableNames.add(baseName);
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

    const targetTables: string[] = [];
    for (const r of dbstatResult.rows ?? []) {
      const name = rowString(r, "name");
      if (virtualTableNames.has(name)) continue;
      if (!(excludeSystem && isSpatialiteSystemTable(name))) {
        targetTables.push(name);
      }
    }
    
    const rowCounts = await batchSafeRowCounts(adapter, targetTables);

    for (const row of dbstatResult.rows ?? []) {
      const name = rowString(row, "name");
      if (virtualTableNames.has(name)) continue;
      if (excludeSystem && isSpatialiteSystemTable(name)) continue;
      const sizeBytes = toNum(row["size_bytes"]);
      const pc = toNum(row["page_count"]);
      const rc = rowCounts.get(name) ?? 0;
      tables.push(
        scoreBloat(
          name,
          sizeBytes,
          pc,
          rc,
          totalSizeBytes,
          dbFragPct,
          autoVacuum,
          journalMode,
        ),
      );
    }
  } catch {
    // Fallback when dbstat is unavailable
    const result = await adapter.executeReadQuery(
      `SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`,
    );
    
    const virtualTableNames = new Set<string>();
    for (const r of result.rows ?? []) {
      const sql = rowStringOrNull(r, "sql") || "";
      if (/^\s*CREATE\s+VIRTUAL\s+TABLE/i.test(sql)) {
        const baseName = rowString(r, "name");
        virtualTableNames.add(baseName);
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
    
    const fallbackTables: string[] = [];
    for (const r of result.rows ?? []) {
      const name = rowString(r, "name");
      if (virtualTableNames.has(name)) continue;
      if (!(excludeSystem && isSpatialiteSystemTable(name))) {
        fallbackTables.push(name);
      }
    }

    const rowCounts = await batchSafeRowCounts(adapter, fallbackTables);

    const effectivePageSize = pageSize > 0 ? pageSize : 4096;

    for (const name of fallbackTables) {
      const rc = rowCounts.get(name) ?? 0;
      const est = rc * 100;
      tables.push(
        scoreBloat(
          name,
          est,
          Math.max(1, Math.ceil(est / effectivePageSize)),
          rc,
          totalSizeBytes,
          dbFragPct,
          autoVacuum,
          journalMode,
        ),
      );
    }
  }

  return tables;
}

async function batchSafeRowCounts(
  adapter: SqliteAdapter,
  tables: string[],
): Promise<Map<string, number>> {
  const rowCounts = new Map<string, number>();
  
  const virtualTableNames = new Set<string>();
  try {
    const sqlResult = await adapter.executeReadQuery(`SELECT name, sql FROM sqlite_master WHERE type='table'`);
    for (const row of sqlResult.rows ?? []) {
      if (/^\s*CREATE\s+VIRTUAL\s+TABLE/i.test(rowStringOrNull(row, "sql") || "")) {
        virtualTableNames.add(rowString(row, "name"));
      }
    }
  } catch {
    // Ignore
  }

  const safeTables: string[] = [];
  const virtualTables: string[] = [];
  for (const t of tables) {
    if (virtualTableNames.has(t)) {
      virtualTables.push(t);
    } else {
      safeTables.push(t);
    }
  }
  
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
        rowCounts.set(t, await safeRowCount(adapter, t));
      }
    }
  }
  
  for (const t of virtualTables) {
    rowCounts.set(t, await safeRowCount(adapter, t));
  }
  
  return rowCounts;
}

async function safeRowCount(
  adapter: SqliteAdapter,
  table: string,
): Promise<number> {
  try {
    const r = await adapter.executeReadQuery(
      `SELECT COUNT(*) as cnt FROM ${quoteSingleIdentifier(table)}`,
    );
    return toNum(r.rows?.[0]?.["cnt"]);
  } catch {
    return 0;
  }
}

function scoreBloat(
  name: string,
  sizeBytes: number,
  pageCount: number,
  rowCount: number,
  totalSizeBytes: number,
  dbFragPct: number,
  autoVacuum: string,
  journalMode: string,
): TableBloatEntry {
  const pctOfTotal =
    totalSizeBytes > 0
      ? Math.round((sizeBytes / totalSizeBytes) * 10000) / 100
      : 0;
  const sizeMB = sizeBytes / (1024 * 1024);

  // Factor 1: Fragmentation (40%)
  let fragScore = 0;
  if (dbFragPct >= 30) fragScore = 100;
  else if (dbFragPct >= 20) fragScore = 80;
  else if (dbFragPct >= 10) fragScore = 50;
  else if (dbFragPct >= 5) fragScore = 25;

  // Factor 2: Table size (25%)
  let sizeScore = 0;
  if (sizeMB >= 1000) sizeScore = 100;
  else if (sizeMB >= 100) sizeScore = 70;
  else if (sizeMB >= 10) sizeScore = 40;

  // Factor 3: Auto-vacuum (20%)
  let avScore = 0;
  if (autoVacuum === "none" && dbFragPct > 5) avScore = 90;
  else if (autoVacuum === "none") avScore = 30;

  // Factor 4: Journal mode (15%)
  let jmScore = 0;
  if (journalMode !== "wal" && sizeMB >= 10) jmScore = 50;

  const riskScore = Math.round(
    fragScore * 0.4 + sizeScore * 0.25 + avScore * 0.2 + jmScore * 0.15,
  );

  const recommendations: string[] = [];
  if (dbFragPct >= 10)
    recommendations.push(
      `Database has ${String(dbFragPct)}% fragmentation. Run VACUUM to reclaim space.`,
    );
  if (autoVacuum === "none" && dbFragPct > 5)
    recommendations.push(
      "auto_vacuum is disabled. Enable with PRAGMA auto_vacuum = INCREMENTAL or run periodic VACUUM.",
    );
  if (journalMode !== "wal" && sizeMB >= 10)
    recommendations.push(
      "Consider switching to WAL mode (PRAGMA journal_mode = WAL) for better concurrent performance.",
    );

  return {
    name,
    sizeBytes,
    pageCount,
    rowCount,
    pctOfTotal,
    riskScore,
    riskLevel: riskFromScore(riskScore),
    factors: {
      fragmentation: Math.round(fragScore * 0.4),
      tableSizeImpact: Math.round(sizeScore * 0.25),
      autoVacuumStatus: Math.round(avScore * 0.2),
      journalMode: Math.round(jmScore * 0.15),
    },
    recommendations,
  };
}
