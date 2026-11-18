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
import { formatHandlerError } from "../../../../../utils/errors/index.js";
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
    handler: async (params: unknown, context: RequestContext) => {
      try {
        // [INVARIANT] Gate Code Mode alias/container/boolean/number coercions behind
        // context.isCodeMode === true so Direct MCP validates literal inputs strictly.
        const isCodeMode = context.isCodeMode === true;
        const rawParams = params === undefined ? {} : params;
        const input = isCodeMode
          ? StorageAnalysisCodeModeValidationSchema.parse(
              isMappableIntrospectionContainer(rawParams)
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
                : rawParams,
            )
          : StorageAnalysisValidationSchema.parse(params);

        const includeDetails = input.includeTableDetails !== false;
        const excludeSystem = input.excludeSystemTables !== false;
        const limit = input.limit ?? 50;
        // Gather database-level metrics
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

        // Per-table breakdown via dbstat (with fallback)
        interface TableEntry {
          name: string;
          sizeBytes: number;
          pctOfTotal: number;
          pageCount: number;
          rowCount: number;
          avgRowBytes: number;
        }

        let tables: TableEntry[] = [];
        if (includeDetails) {
          try {
            // Try dbstat for accurate per-table sizes
            // Note: limit is applied after system table filtering to avoid
            // returning fewer rows than requested when system tables are excluded
            const dbstatResult = await adapter.executeReadQuery(
              `SELECT m.tbl_name as name, SUM(d.pgsize) as size_bytes, COUNT(d.name) as page_count
               FROM main.dbstat d
               JOIN main.sqlite_master m ON d.name = m.name COLLATE NOCASE AND m.type IN ('table', 'index')
               WHERE m.tbl_name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND m.tbl_name NOT LIKE '\\_mcp\\_%' ESCAPE '\\'
               GROUP BY m.tbl_name COLLATE NOCASE
               ORDER BY size_bytes DESC`,
            );

            // Filter system tables and apply limit before expensive COUNT(*) queries
            let validRows = dbstatResult.rows ?? [];
            if (excludeSystem) {
              validRows = validRows.filter(r => !isSpatialiteSystemTable(rowString(r, "name")));
            }
            validRows = validRows.slice(0, limit);

            // Fetch row counts in batches to avoid N+1 queries
            const targetTables = validRows.map(r => rowString(r, "name"));
            const rowCounts = new Map<string, number>();
            const BATCH_SIZE = 50;
            for (let i = 0; i < targetTables.length; i += BATCH_SIZE) {
               const batch = targetTables.slice(i, i + BATCH_SIZE);
               const queryParts = batch.map(t => `SELECT '${t.replace(/'/g, "''")}' as tableName, COUNT(*) as cnt FROM "main".${quoteSingleIdentifier(t)}`);
               const query = queryParts.join(" UNION ALL ");
               try {
                 const batchResult = await adapter.executeReadQuery(query);
                 for (const r of batchResult.rows ?? []) {
                   rowCounts.set(rowString(r, "tableName"), Number(r["cnt"] ?? 0));
                 }
               } catch {
                 // fallback for old sqlite versions without union limit
                 for (const t of batch) {
                   try {
                     const res = await adapter.executeReadQuery(`SELECT COUNT(*) as cnt FROM "main".${quoteSingleIdentifier(t)}`);
                     rowCounts.set(t, Number(res.rows?.[0]?.["cnt"] ?? 0));
                   } catch {
                     rowCounts.set(t, 0);
                   }
                 }
               }
            }

            for (const row of validRows) {
              const tableName = rowString(row, "name");
              const sizeBytes = Number(row["size_bytes"] ?? 0);
              const pageCount = Number(row["page_count"] ?? 0);
              const rowCount = rowCounts.get(tableName) ?? 0;

              tables.push({
                name: tableName,
                sizeBytes,
                pctOfTotal:
                  totalSizeBytes > 0
                    ? Math.round((sizeBytes / totalSizeBytes) * 10000) / 100
                    : 0,
                pageCount,
                rowCount,
                avgRowBytes:
                  rowCount > 0 ? Math.round(sizeBytes / rowCount) : 0,
              });
            }

          } catch {
            // dbstat not available — fallback to basic table list
            const tablesResult = await adapter.executeReadQuery(
              `SELECT name, sql FROM main.sqlite_master
               WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_mcp\\_%' ESCAPE '\\'
               ORDER BY name`,
            );

            const safeTables: string[] = [];
            const virtualTables: string[] = [];
            
            for (const r of tablesResult.rows ?? []) {
              const name = rowString(r, "name");
              if (excludeSystem && isSpatialiteSystemTable(name)) continue;
              
              if (rowString(r, "sql").toUpperCase().includes("VIRTUAL TABLE")) {
                virtualTables.push(name);
              } else {
                safeTables.push(name);
              }
            }
            
            const fallbackTables = [...safeTables, ...virtualTables];
            const tablesToAnalyze = fallbackTables.length > 1000 ? fallbackTables.slice(0, 1000) : fallbackTables;
            
            const fallbackCounts = new Map<string, number>();
            const FALLBACK_BATCH = 50;
            
            // Process tables in batches
            for (let i = 0; i < tablesToAnalyze.length; i += FALLBACK_BATCH) {
               const batch = tablesToAnalyze.slice(i, i + FALLBACK_BATCH);
               const queryParts = batch.map(t => `SELECT '${t.replace(/'/g, "''")}' as tableName, COUNT(*) as cnt FROM "main".${quoteSingleIdentifier(t)}`);
               const query = queryParts.join(" UNION ALL ");
               try {
                 const countResult = await adapter.executeReadQuery(query);
                 for (const row of countResult.rows ?? []) {
                   fallbackCounts.set(rowString(row, "tableName"), Number(row["cnt"] ?? 0));
                 }
               } catch {
                 for (const t of batch) {
                   try {
                     const res = await adapter.executeReadQuery(`SELECT COUNT(*) as cnt FROM "main".${quoteSingleIdentifier(t)}`);
                     fallbackCounts.set(t, Number(res.rows?.[0]?.["cnt"] ?? 0));
                   } catch {
                     fallbackCounts.set(t, 0);
                   }
                 }
               }
            }

            for (const tableName of tablesToAnalyze) {
              const rowCount = fallbackCounts.get(tableName) ?? 0;

              // Rough estimate: ~100 bytes per row average
              const estSizeBytes = rowCount * 100;
              tables.push({
                name: tableName,
                sizeBytes: estSizeBytes,
                pctOfTotal: 0, // Cannot calculate without dbstat
                pageCount: Math.max(1, Math.ceil(estSizeBytes / (pageSize || 4096))),
                rowCount,
                avgRowBytes: rowCount > 0 ? 100 : 0,
              });
            }

            // Sort by estimated size descending, then apply limit
            tables.sort((a, b) => b.sizeBytes - a.sizeBytes);
            tables = tables.slice(0, limit);
          }
        }

        // Generate recommendations
        const recommendations: {
          type: string;
          severity: "info" | "warning" | "error";
          message: string;
        }[] = [];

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
    },
  };
}
