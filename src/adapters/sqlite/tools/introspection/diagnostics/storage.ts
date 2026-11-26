/**
 * Storage Analysis Tool
 *
 * Analyze database storage health: fragmentation, size breakdown per table,
 * and optimization recommendations.
 */

import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import {
  type ErrorResponse,
  formatHandlerError,
} from "../../../../../utils/errors/index.js";
import { quoteSingleIdentifier } from "../../../../../utils/index.js";
import { rowString } from "../../../../../utils/row-accessors.js";
import {
  StorageAnalysisCodeModeValidationSchema,
  StorageAnalysisOutputSchema,
  StorageAnalysisSchema,
  StorageAnalysisValidationSchema,
} from "../../../schemas/introspection.js";
import { isMappableIntrospectionContainer } from "../../../schemas/introspection/dependencies-preprocess.js";
import { isSpatialiteSystemTable } from "../../schema/tables.js";
import { collectVirtualAndShadowTables } from "./helpers.js";
import { mapStrictAliases } from "../graph/helpers.js";

// =============================================================================
// Schemas
// =============================================================================

// =============================================================================
// Helper: get pragma value as string
// =============================================================================

async function getPragmaValue(
  adapter: SqliteAdapter,
  pragma: string,
): Promise<string> {
  const result = await adapter.executeReadQuery(`PRAGMA main.${pragma}`);
  const row = result.rows?.[0];
  if (!row) return "unknown";
  // PRAGMA results come back as { pragma_name: value } or { 0: value }
  const firstValue = Object.values(row)[0];
  if (typeof firstValue === "string") return firstValue;
  if (typeof firstValue === "number" || typeof firstValue === "boolean")
    return String(firstValue);
  return "unknown";
}

async function getPragmaNumber(
  adapter: SqliteAdapter,
  pragma: string,
): Promise<number> {
  const val = await getPragmaValue(adapter, pragma);
  const num = Number(val);
  return isNaN(num) ? 0 : num;
}

interface StorageTableEntry {
  name: string;
  sizeBytes: number;
  pctOfTotal: number;
  pageCount: number;
  rowCount: number;
  avgRowBytes: number;
}

interface StorageRecommendation {
  type: string;
  severity: "info" | "warning" | "error";
  message: string;
}

function parseStorageAnalysisInput(
  params: unknown,
  context: RequestContext,
): {
  includeTableDetails?: boolean | undefined;
  excludeSystemTables?: boolean | undefined;
  limit?: number | undefined;
} {
  // [INVARIANT] Gate Code Mode alias/container/boolean/number coercions behind
  // context.isCodeMode === true so Direct MCP validates literal inputs strictly.
  const isCodeMode = context.isCodeMode === true;
  const rawParams = params === undefined ? {} : params;
  if (!isCodeMode) {
    return StorageAnalysisValidationSchema.parse(params);
  }
  const mapped = isMappableIntrospectionContainer(rawParams)
    ? mapStrictAliases(rawParams, {
        includeDetails: "includeTableDetails",
        tableDetails: "includeTableDetails",
        details: "includeTableDetails",
        include_table_details: "includeTableDetails",
        include_details: "includeTableDetails",
        table_details: "includeTableDetails",
        excludeSystem: "excludeSystemTables",
        exclude_system_tables: "excludeSystemTables",
        exclude_system: "excludeSystemTables",
        maxTables: "limit",
        maxResults: "limit",
        maxRows: "limit",
        max_tables: "limit",
        max_results: "limit",
        max_rows: "limit",
      })
    : rawParams;
  return StorageAnalysisCodeModeValidationSchema.parse(mapped);
}

async function fetchBatchedMainRowCounts(
  adapter: SqliteAdapter,
  targetTables: string[],
): Promise<Map<string, number>> {
  const rowCounts = new Map<string, number>();
  const batches: string[][] = [];
  for (let i = 0; i < targetTables.length; i += 50) {
    batches.push(targetTables.slice(i, i + 50));
  }
  await batches.reduce<Promise<void>>(async (prev, batch) => {
    await prev;
    const queryParts = batch.map(
      (t) =>
        `SELECT '${t.replace(/'/g, "''")}' as tableName, COUNT(*) as cnt FROM "main".${quoteSingleIdentifier(t)}`,
    );
    try {
      const batchResult = await adapter.executeReadQuery(
        queryParts.join(" UNION ALL "),
      );
      for (const r of batchResult.rows ?? []) {
        rowCounts.set(rowString(r, "tableName"), Number(r["cnt"] ?? 0));
      }
    } catch {
      await Promise.all(
        batch.map(async (t) => {
          try {
            const res = await adapter.executeReadQuery(
              `SELECT COUNT(*) as cnt FROM "main".${quoteSingleIdentifier(t)}`,
            );
            rowCounts.set(t, Number(res.rows?.[0]?.["cnt"] ?? 0));
          } catch {
            rowCounts.set(t, 0);
          }
        }),
      );
    }
  }, Promise.resolve());
  return rowCounts;
}

async function fetchDbstatStorageTables(
  adapter: SqliteAdapter,
  excludeSystem: boolean,
  limit: number,
  totalSizeBytes: number,
): Promise<StorageTableEntry[]> {
  const dbstatResult = await adapter.executeReadQuery(
    `SELECT m.tbl_name as name, SUM(d.pgsize) as size_bytes, COUNT(d.name) as page_count
     FROM main.dbstat d
     JOIN main.sqlite_master m ON d.name = m.name COLLATE NOCASE AND m.type IN ('table', 'index')
     WHERE m.tbl_name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND m.tbl_name NOT LIKE '\\_mcp\\_%' ESCAPE '\\'
     GROUP BY m.tbl_name COLLATE NOCASE
     ORDER BY size_bytes DESC`,
  );

  let validRows = dbstatResult.rows ?? [];
  if (excludeSystem) {
    const { shadowTables } = await collectVirtualAndShadowTables(adapter, "main.");
    const shadowTablesLower = new Set(
      [...shadowTables].map((s) => s.toLowerCase()),
    );
    validRows = validRows.filter((r) => {
      const name = rowString(r, "name");
      return (
        !isSpatialiteSystemTable(name) &&
        !shadowTablesLower.has(name.toLowerCase())
      );
    });
  }
  validRows = validRows.slice(0, limit);

  const rowCounts = await fetchBatchedMainRowCounts(
    adapter,
    validRows.map((r) => rowString(r, "name")),
  );

  return validRows.map((row) => {
    const tableName = rowString(row, "name");
    const sizeBytes = Number(row["size_bytes"] ?? 0);
    const pageCount = Number(row["page_count"] ?? 0);
    const rowCount = rowCounts.get(tableName) ?? 0;
    return {
      name: tableName,
      sizeBytes,
      pctOfTotal:
        totalSizeBytes > 0
          ? Math.round((sizeBytes / totalSizeBytes) * 10000) / 100
          : 0,
      pageCount,
      rowCount,
      avgRowBytes: rowCount > 0 ? Math.round(sizeBytes / rowCount) : 0,
    };
  });
}

async function fetchFallbackStorageTables(
  adapter: SqliteAdapter,
  excludeSystem: boolean,
  limit: number,
  pageSize: number,
): Promise<StorageTableEntry[]> {
  const tablesResult = await adapter.executeReadQuery(
    `SELECT name, sql FROM main.sqlite_master
     WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_mcp\\_%' ESCAPE '\\'
     ORDER BY name`,
  );

  const shadowTablesLower = excludeSystem
    ? new Set(
        [...(await collectVirtualAndShadowTables(adapter, "main.")).shadowTables].map(
          (s) => s.toLowerCase(),
        ),
      )
    : new Set<string>();
  const safeTables: string[] = [];
  const virtualTables: string[] = [];
  for (const r of tablesResult.rows ?? []) {
    const name = rowString(r, "name");
    if (
      excludeSystem &&
      (isSpatialiteSystemTable(name) || shadowTablesLower.has(name.toLowerCase()))
    ) {
      continue;
    }
    if (rowString(r, "sql").toUpperCase().includes("VIRTUAL TABLE")) {
      virtualTables.push(name);
    } else {
      safeTables.push(name);
    }
  }

  const fallbackTables = [...safeTables, ...virtualTables];
  const tablesToAnalyze =
    fallbackTables.length > 1000
      ? fallbackTables.slice(0, 1000)
      : fallbackTables;
  const fallbackCounts = await fetchBatchedMainRowCounts(
    adapter,
    tablesToAnalyze,
  );

  const tables: StorageTableEntry[] = tablesToAnalyze.map((tableName) => {
    const rowCount = fallbackCounts.get(tableName) ?? 0;
    const estSizeBytes = rowCount * 100;
    return {
      name: tableName,
      sizeBytes: estSizeBytes,
      pctOfTotal: 0,
      pageCount: Math.max(1, Math.ceil(estSizeBytes / (pageSize || 4096))),
      rowCount,
      avgRowBytes: rowCount > 0 ? 100 : 0,
    };
  });

  tables.sort((a, b) => b.sizeBytes - a.sizeBytes);
  return tables.slice(0, limit);
}

function buildStorageRecommendations(
  fragmentationPct: number,
  freePages: number,
  totalPages: number,
  autoVacuum: string,
  journalMode: string,
): StorageRecommendation[] {
  const recommendations: StorageRecommendation[] = [];

  if (fragmentationPct > 25) {
    recommendations.push({
      type: "fragmentation",
      severity: "error",
      message: `High fragmentation: ${fragmentationPct}% free pages (${freePages} of ${totalPages}). Run VACUUM to reclaim space.`,
    });
  } else if (fragmentationPct > 10) {
    recommendations.push({
      type: "fragmentation",
      severity: "warning",
      message: `Moderate fragmentation: ${fragmentationPct}% free pages. Consider running VACUUM.`,
    });
  } else if (fragmentationPct > 0) {
    recommendations.push({
      type: "fragmentation",
      severity: "info",
      message: `Low fragmentation: ${fragmentationPct}% free pages.`,
    });
  }

  if (autoVacuum === "none" && freePages > 100) {
    recommendations.push({
      type: "auto_vacuum",
      severity: "warning",
      message: `auto_vacuum is disabled and ${freePages} free pages exist. Enable auto_vacuum or run periodic VACUUM.`,
    });
  }

  if (journalMode.toLowerCase() !== "wal") {
    recommendations.push({
      type: "journal_mode",
      severity: "info",
      message: `Journal mode is '${journalMode}'. WAL mode generally offers better concurrent read performance.`,
    });
  }

  return recommendations;
}

async function handleStorageAnalysis(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    const input = parseStorageAnalysisInput(params, context);
    const includeDetails = input.includeTableDetails !== false;
    const excludeSystem = input.excludeSystemTables !== false;
    const limit = input.limit ?? 50;

    const pageSize = await getPragmaNumber(adapter, "page_size");
    const totalPages = await getPragmaNumber(adapter, "page_count");
    const freePages = await getPragmaNumber(adapter, "freelist_count");
    const journalMode = await getPragmaValue(adapter, "journal_mode");
    const autoVacuumRaw = await getPragmaNumber(adapter, "auto_vacuum");
    const autoVacuum =
      ["none", "full", "incremental"][autoVacuumRaw] ?? "unknown";

    const totalSizeBytes = totalPages * pageSize;
    const fragmentationPct =
      totalPages > 0
        ? Math.round((freePages / totalPages) * 10000) / 100
        : 0;

    let tables: StorageTableEntry[] = [];
    if (includeDetails) {
      try {
        tables = await fetchDbstatStorageTables(
          adapter,
          excludeSystem,
          limit,
          totalSizeBytes,
        );
      } catch {
        tables = await fetchFallbackStorageTables(
          adapter,
          excludeSystem,
          limit,
          pageSize,
        );
      }
    }

    const recommendations = buildStorageRecommendations(
      fragmentationPct,
      freePages,
      totalPages,
      autoVacuum,
      journalMode,
    );

    return {
      success: true,
      database: {
        totalSizeBytes,
        pageSize,
        totalPages,
        freePages,
        fragmentationPct,
        journalMode,
        autoVacuum,
      },
      ...(includeDetails ? { tables } : {}),
      recommendations,
    };
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

// =============================================================================
// Tool Creator
// =============================================================================

export function createStorageAnalysisTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_storage_analysis",
    description:
      "Analyze database storage health: fragmentation, size breakdown per table, and optimization recommendations. Aggregates PRAGMA + dbstat data into an actionable report.",
    group: "introspection",
    inputSchema: StorageAnalysisSchema,
    outputSchema: StorageAnalysisOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Storage Analysis"),
    handler: (params: unknown, context: RequestContext) =>
      handleStorageAnalysis(adapter, params, context),
  };
}
