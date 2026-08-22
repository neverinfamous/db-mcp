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
import { ValidationError } from "../../../../../utils/errors/classes.js";
import {
  StorageAnalysisOutputSchema,
  StorageAnalysisSchema,
} from "../../../schemas/introspection.js";
import { isSpatialiteSystemTable } from "../../schema/tables.js";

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
  const result = await adapter.executeReadQuery(`PRAGMA ${pragma}`);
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
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = StorageAnalysisSchema.parse(params);

        const includeDetails = input.includeTableDetails !== false;
        const excludeSystem = input.excludeSystemTables !== false;
        const limit = input.limit ?? 50;
        if (limit < 1 || limit > 500) {
          throw new ValidationError("limit must be between 1 and 500");
        }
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
              `SELECT name, SUM(pgsize) as size_bytes, COUNT(*) as page_count
               FROM dbstat
               WHERE name NOT LIKE 'sqlite_%'
               GROUP BY name
               ORDER BY size_bytes DESC`,
            );

            // Fetch row counts in batches to avoid N+1 queries
            const targetTables = (dbstatResult.rows ?? []).map(r => r["name"] as string);
            const rowCounts = new Map<string, number>();
            const BATCH_SIZE = 50;
            for (let i = 0; i < targetTables.length; i += BATCH_SIZE) {
               const batch = targetTables.slice(i, i + BATCH_SIZE);
               const queryParts = batch.map(t => `SELECT '${t.replace(/'/g, "''")}' as tableName, COUNT(*) as cnt FROM "${t.replace(/"/g, '""')}"`);
               const query = queryParts.join(" UNION ALL ");
               try {
                 const countResult = await adapter.executeReadQuery(query);
                 for (const row of countResult.rows ?? []) {
                   rowCounts.set(row["tableName"] as string, Number(row["cnt"] ?? 0));
                 }
               } catch {
                 await Promise.allSettled(
                   batch.map(async (t) => {
                     try {
                       const res = await adapter.executeReadQuery(`SELECT COUNT(*) as cnt FROM "${t.replace(/"/g, '""')}"`);
                       rowCounts.set(t, Number(res.rows?.[0]?.["cnt"] ?? 0));
                     } catch {
                       rowCounts.set(t, 0);
                     }
                   })
                 );
               }
            }

            for (const row of dbstatResult.rows ?? []) {
              const tableName = row["name"] as string;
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

            // Filter SpatiaLite system tables, then apply limit
            if (excludeSystem) {
              tables = tables.filter((t) => !isSpatialiteSystemTable(t.name));
            }
            tables = tables.slice(0, limit);
          } catch {
            // dbstat not available — fallback to basic table list
            const tablesResult = await adapter.executeReadQuery(
              `SELECT name, sql FROM sqlite_master
               WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
               ORDER BY name`,
            );

            // Segregate safe tables from virtual tables to prevent UNION ALL batches from failing
            const filteredRows = (tablesResult.rows ?? [])
              .filter(r => !excludeSystem || !isSpatialiteSystemTable(r["name"] as string));
              
            const safeTables = filteredRows
              .filter(r => !(r["sql"] as string)?.toUpperCase().includes("VIRTUAL TABLE"))
              .map(r => r["name"] as string);
              
            const virtualTables = filteredRows
              .filter(r => (r["sql"] as string)?.toUpperCase().includes("VIRTUAL TABLE"))
              .map(r => r["name"] as string);
            
            const fallbackCounts = new Map<string, number>();
            const FALLBACK_BATCH = 50;
            
            // Process safe tables in batches
            for (let i = 0; i < safeTables.length; i += FALLBACK_BATCH) {
               const batch = safeTables.slice(i, i + FALLBACK_BATCH);
               const queryParts = batch.map(t => `SELECT '${t.replace(/'/g, "''")}' as tableName, COUNT(*) as cnt FROM "${t.replace(/"/g, '""')}"`);
               const query = queryParts.join(" UNION ALL ");
               try {
                 const countResult = await adapter.executeReadQuery(query);
                 for (const row of countResult.rows ?? []) {
                   fallbackCounts.set(row["tableName"] as string, Number(row["cnt"] ?? 0));
                 }
               } catch {
                 await Promise.allSettled(
                   batch.map(async (t) => {
                     try {
                       const res = await adapter.executeReadQuery(`SELECT COUNT(*) as cnt FROM "${t.replace(/"/g, '""')}"`);
                       fallbackCounts.set(t, Number(res.rows?.[0]?.["cnt"] ?? 0));
                     } catch {
                       fallbackCounts.set(t, 0);
                     }
                   })
                 );
               }
            }
            
            // Process virtual tables in small batches
            const V_BATCH_SIZE = 10;
            for (let i = 0; i < virtualTables.length; i += V_BATCH_SIZE) {
               const batch = virtualTables.slice(i, i + V_BATCH_SIZE);
               const queryParts = batch.map(t => `SELECT '${t.replace(/'/g, "''")}' as tableName, COUNT(*) as cnt FROM "${t.replace(/"/g, '""')}"`);
               const query = queryParts.join(" UNION ALL ");
               try {
                 const countResult = await adapter.executeReadQuery(query);
                 for (const row of countResult.rows ?? []) {
                   fallbackCounts.set(row["tableName"] as string, Number(row["cnt"] ?? 0));
                 }
               } catch {
                 await Promise.allSettled(
                   batch.map(async (t) => {
                     try {
                       const res = await adapter.executeReadQuery(`SELECT COUNT(*) as cnt FROM "${t.replace(/"/g, '""')}"`);
                       fallbackCounts.set(t, Number(res.rows?.[0]?.["cnt"] ?? 0));
                     } catch {
                       fallbackCounts.set(t, 0);
                     }
                   })
                 );
               }
            }

            const fallbackTables = [...safeTables, ...virtualTables];
            for (const tableName of fallbackTables) {
              const rowCount = fallbackCounts.get(tableName) ?? 0;

              // Rough estimate: ~100 bytes per row average
              const estSizeBytes = rowCount * 100;
              tables.push({
                name: tableName,
                sizeBytes: estSizeBytes,
                pctOfTotal: 0, // Cannot calculate without dbstat
                pageCount: Math.max(1, Math.ceil(estSizeBytes / pageSize)),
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

        if (journalMode !== "wal") {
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
          tables: includeDetails ? tables : undefined,
          recommendations,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
