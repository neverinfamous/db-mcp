import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";

import {
  PerformanceDetectBloatOutputSchema,
  DetectBloatSchema,
  DetectBloatValidationSchema,
  DetectBloatCodeModeValidationSchema,
} from "../../schemas/performance.js";
import {
  collectVirtualAndShadowTables,
  isExcludedSystemOrShadowTable,
} from "../introspection/diagnostics/helpers.js";
import { toNum, riskFromScore, type RiskLevel } from "./anomaly-detection.js";
import { rowString } from "../../../../utils/row-accessors.js";

// =============================================================================
// Helper: get PRAGMA value
// =============================================================================

async function getPragmaNumber(
  adapter: SqliteAdapter,
  pragma: string,
): Promise<number> {
  const result = await adapter.executeReadQuery(`PRAGMA main.${pragma}`);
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
  const result = await adapter.executeReadQuery(`PRAGMA main.${pragma}`);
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

async function handleDetectBloatRisk(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    // [INVARIANT] Gate Map/Set/Array/JSON-string/snake_case/blank-override heuristics
    // behind context.isCodeMode === true so Direct MCP validates literal inputs strictly.
    const isCodeMode = context.isCodeMode === true;
    const input = isCodeMode
      ? DetectBloatCodeModeValidationSchema.parse(params)
      : DetectBloatValidationSchema.parse(params);
    const { limit, includeZeroRisk } = input;
    const rawIncludeSys = input.includeSystemTables ?? input.includeSystem;
    const excludeSystem =
      input.excludeSystemTables ??
      input.excludeSystem ??
      (rawIncludeSys !== undefined ? !rawIncludeSys : true);

    const [pageSize, totalPages, freePages, journalMode, avRaw] =
      await Promise.all([
        getPragmaNumber(adapter, "page_size"),
        getPragmaNumber(adapter, "page_count"),
        getPragmaNumber(adapter, "freelist_count"),
        getPragmaValue(adapter, "journal_mode"),
        getPragmaNumber(adapter, "auto_vacuum"),
      ]);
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

    if (!includeZeroRisk) {
      tables = tables.filter((t) => t.riskScore > 0);
    }
    tables.sort(
      (a, b) =>
        b.riskScore - a.riskScore ||
        b.sizeBytes - a.sizeBytes ||
        a.name.localeCompare(b.name),
    );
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
}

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
    handler: (params: unknown, context: RequestContext) =>
      handleDetectBloatRisk(adapter, params, context),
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

function extractIncludedTableNames(
  rows: Record<string, unknown>[],
  excludeSystem: boolean,
  virtualTables: Set<string>,
  shadowTables: Set<string>,
): string[] {
  const names: string[] = [];
  for (const r of rows) {
    const name = rowString(r, "name");
    if (
      !isExcludedSystemOrShadowTable(
        name,
        excludeSystem,
        virtualTables,
        shadowTables,
      )
    ) {
      names.push(name);
    }
  }
  return names;
}

async function gatherFallbackTableBloat(
  adapter: SqliteAdapter,
  pageSize: number,
  totalSizeBytes: number,
  dbFragPct: number,
  autoVacuum: string,
  journalMode: string,
  excludeSystem: boolean,
  virtualTables: Set<string>,
  shadowTables: Set<string>,
): Promise<TableBloatEntry[]> {
  const result = await adapter.executeReadQuery(
    `SELECT name FROM main.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_mcp\\_%' ESCAPE '\\' ORDER BY name`,
  );
  const fallbackTables = extractIncludedTableNames(
    result.rows ?? [],
    excludeSystem,
    virtualTables,
    shadowTables,
  );
  const rowCounts = await batchSafeRowCounts(adapter, fallbackTables);
  const effectivePageSize = pageSize > 0 ? pageSize : 4096;

  return fallbackTables.map((name) => {
    const rc = rowCounts.get(name) ?? 0;
    const est = rc * 100;
    return scoreBloat(
      name,
      est,
      Math.max(1, Math.ceil(est / effectivePageSize)),
      rc,
      totalSizeBytes,
      dbFragPct,
      autoVacuum,
      journalMode,
    );
  });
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
  const { virtualTables, shadowTables } =
    await collectVirtualAndShadowTables(adapter, "main.");

  const dbstatQuery = `WITH tree_sizes AS (
       SELECT name, SUM(pgsize) as bytes, COUNT(pgsize) as pages FROM main.dbstat GROUP BY name COLLATE NOCASE
     )
     SELECT m.name,
            COALESCE(MAX(t.bytes), 0) + COALESCE(SUM(i_s.bytes), 0) as size_bytes,
            COALESCE(MAX(t.pages), 0) + COALESCE(SUM(i_s.pages), 0) as page_count
     FROM main.sqlite_master m
     LEFT JOIN tree_sizes t ON t.name = m.name COLLATE NOCASE
     LEFT JOIN main.sqlite_master i ON i.type = 'index' AND i.tbl_name = m.name COLLATE NOCASE
     LEFT JOIN tree_sizes i_s ON i_s.name = i.name COLLATE NOCASE
     WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND m.name NOT LIKE '\\_mcp\\_%' ESCAPE '\\'
     GROUP BY m.name ORDER BY size_bytes DESC`;

  try {
    const dbstatResult = await adapter.executeReadQuery(dbstatQuery);
    const dbstatRows = dbstatResult.rows ?? [];
    const targetTables = extractIncludedTableNames(
      dbstatRows,
      excludeSystem,
      virtualTables,
      shadowTables,
    );
    const rowCounts = await batchSafeRowCounts(adapter, targetTables);
    const tables: TableBloatEntry[] = [];

    for (const row of dbstatRows) {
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
      tables.push(
        scoreBloat(
          name,
          toNum(row["size_bytes"]),
          toNum(row["page_count"]),
          rowCounts.get(name) ?? 0,
          totalSizeBytes,
          dbFragPct,
          autoVacuum,
          journalMode,
        ),
      );
    }
    return tables;
  } catch {
    return await gatherFallbackTableBloat(
      adapter,
      pageSize,
      totalSizeBytes,
      dbFragPct,
      autoVacuum,
      journalMode,
      excludeSystem,
      virtualTables,
      shadowTables,
    );
  }
}

async function fetchBatchRowCounts(
  adapter: SqliteAdapter,
  batch: string[],
  rowCounts: Map<string, number>,
): Promise<void> {
  const queryParts = batch.map(
    (t) =>
      `SELECT '${t.replace(/'/g, "''")}' as tableName, COUNT(*) as cnt FROM "main".${quoteSingleIdentifier(t)}`,
  );
  try {
    const countResult = await adapter.executeReadQuery(
      queryParts.join(" UNION ALL "),
    );
    for (const row of countResult.rows ?? []) {
      rowCounts.set(rowString(row, "tableName"), toNum(row["cnt"]));
    }
  } catch {
    const entries = await Promise.all(
      batch.map(async (t) => [t, await safeRowCount(adapter, t)] as const),
    );
    for (const [t, cnt] of entries) {
      rowCounts.set(t, cnt);
    }
  }
}

async function batchSafeRowCounts(
  adapter: SqliteAdapter,
  tables: string[],
): Promise<Map<string, number>> {
  const rowCounts = new Map<string, number>();
  const BATCH_SIZE = 50;
  const batches: string[][] = [];
  for (let i = 0; i < tables.length; i += BATCH_SIZE) {
    batches.push(tables.slice(i, i + BATCH_SIZE));
  }
  await batches.reduce<Promise<void>>(
    (chain, batch) =>
      chain.then(() => fetchBatchRowCounts(adapter, batch, rowCounts)),
    Promise.resolve(),
  );
  return rowCounts;
}

async function safeRowCount(
  adapter: SqliteAdapter,
  table: string,
): Promise<number> {
  try {
    const r = await adapter.executeReadQuery(
      `SELECT COUNT(*) as cnt FROM "main".${quoteSingleIdentifier(table)}`,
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
      ? Math.min(100, Math.round((sizeBytes / totalSizeBytes) * 10000) / 100)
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
  if (journalMode.toLowerCase() !== "wal" && sizeMB >= 10) jmScore = 50;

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
  if (journalMode.toLowerCase() !== "wal" && sizeMB >= 10)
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
