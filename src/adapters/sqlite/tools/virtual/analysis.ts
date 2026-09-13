import { VacuumOutputSchema, VacuumSchema } from "../../schemas/admin.js";
/**
 * Database Analysis Tools
 *
 * Database statistics and maintenance: dbstat, vacuum.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly, admin } from "../../../../utils/annotations.js";
import { quoteIdentifier } from "../../../../utils/index.js";
import { formatHandlerError, ResourceNotFoundError } from "../../../../utils/errors/index.js";
import { DbstatOutputSchema } from "../../schemas/virtual.js";
import {
  buildProgressContext,
  sendProgress,
} from "../../../../utils/progress-utils.js";
import {
  isSpatialiteSystemTable,
  isSpatialiteSystemIndex,
} from "../core/index.js";
import { DbStatSchema } from "../../schemas/virtual.js";

export function createDbStatTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_dbstat",
    description: "Get database storage statistics using dbstat virtual table.",
    group: "admin",
    inputSchema: DbStatSchema,
    outputSchema: DbstatOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Database Stats"),
    handler: async (params: unknown, _context: RequestContext) => {
      let input;

      try {
        input = DbStatSchema.parse(params);
        if (input.table) quoteIdentifier(input.table);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        // Summarize mode: aggregate per-table stats
        if (input.summarize) {
          let sql = `SELECT
              name,
              COUNT(*) as page_count,
              SUM(payload) as total_payload,
              SUM(unused) as total_unused,
              SUM(ncell) as total_cells,
              MAX(mx_payload) as max_payload
            FROM dbstat`;

          if (input.table) {
            sql += ` WHERE name = '${input.table.replace(/'/g, "''")}'`;
          }

          sql += ` GROUP BY name ORDER BY name`;

          if (input.table || !input.excludeSystemTables) {
            sql += ` LIMIT ${input.limit}`;
          }

          const result = await adapter.executeReadQuery(sql);

          const rows = result.rows ?? [];
          const n = rows.length;
          const tables: { name: string; pageCount: number; totalPayload: number; totalUnused: number; totalCells: number; maxPayload: number }[] = [];
          for (let i = 0; i < n; i++) {
            const row = rows[i];
            if (row) {
              const name = row["name"] as string;
              if (!input.table && input.excludeSystemTables) {
                if (
                  isSpatialiteSystemTable(name) || 
                  isSpatialiteSystemIndex(name) || 
                  name.includes("_fts_") || 
                  name.startsWith("sqlite_")
                ) {
                  continue;
                }
              }
              tables.push({
                name,
                pageCount: row["page_count"] as number,
                totalPayload: row["total_payload"] as number,
                totalUnused: row["total_unused"] as number,
                totalCells: row["total_cells"] as number,
                maxPayload: row["max_payload"] as number,
              });
              if (tables.length >= input.limit) {
                break;
              }
            }
          }

          if (input.table && tables.length === 0) {
            const tableCheck = await adapter.executeReadQuery(
              `SELECT name FROM sqlite_master WHERE type IN ('table', 'index') AND name='${input.table.replace(/'/g, "''")}'`
            );
            if (!tableCheck.rows || tableCheck.rows.length === 0) {
              throw new ResourceNotFoundError(
                `Table '${input.table}' not found`,
                "TABLE_NOT_FOUND",
                {
                  suggestion: "Run sqlite_list_tables to see available tables",
                  resourceType: "table",
                  resourceName: input.table,
                }
              );
            }
          }

          return {
            success: true,
            summarized: true,
            objectCount: tables.length,
            objects: tables,
          };
        }

        // Default mode: raw page-level stats
        let sql = `SELECT name, path, pageno, pagetype, ncell, payload, unused, mx_payload
                    FROM dbstat`;

        if (input.table) {
          // For WHERE clause, we need raw table name without quotes for string comparison
          sql += ` WHERE name = '${input.table.replace(/'/g, "''")}'`;
          sql += ` LIMIT ${input.limit}`;
        } else if (!input.excludeSystemTables) {
          sql += ` LIMIT ${input.limit}`;
        }

        const result = await adapter.executeReadQuery(sql);

        // Filter out SpatiaLite system tables/indexes if requested
        let stats = result.rows ?? [];
        if (!input.table && input.excludeSystemTables) {
          stats = stats.filter(
            (row) =>
              !isSpatialiteSystemTable(row["name"] as string) &&
              !isSpatialiteSystemIndex(row["name"] as string) &&
              // Also filter FTS5 shadow tables (e.g., articles_fts_config, articles_fts_data)
              !(row["name"] as string).includes("_fts_") &&
              // Filter SQLite system tables
              !(row["name"] as string).startsWith("sqlite_")
          );
          if (stats.length > input.limit) {
            stats = stats.slice(0, input.limit);
          }
        }

        if (input.table && stats.length === 0) {
          const tableCheck = await adapter.executeReadQuery(
            `SELECT name FROM sqlite_master WHERE type IN ('table', 'index') AND name='${input.table.replace(/'/g, "''")}'`
          );
          if (!tableCheck.rows || tableCheck.rows.length === 0) {
            throw new ResourceNotFoundError(
              `Table '${input.table}' not found`,
              "TABLE_NOT_FOUND",
              {
                suggestion: "Run sqlite_list_tables to see available tables",
                resourceType: "table",
                resourceName: input.table,
              }
            );
          }
        }

        return {
          success: true,
          rowCount: stats.length,
          stats,
        };
      } catch {
        // dbstat may not be available
        // Fallback to basic stats with optional table-specific estimates
        const pageCountResult =
          await adapter.executeReadQuery("PRAGMA page_count");
        const totalPageCount =
          pageCountResult.rows?.[0]?.["page_count"] ??
          pageCountResult.rows?.[0]?.[0];
        const totalPages =
          typeof totalPageCount === "number"
            ? totalPageCount
            : Number(totalPageCount);

        // If a specific table is requested, provide table-specific estimate
        if (input.table) {
          const escapedTable = input.table.replace(/'/g, "''");

          // Check if table exists
          const tableCheck = await adapter.executeReadQuery(
            `SELECT name, type FROM sqlite_master WHERE type IN ('table', 'index') AND name='${escapedTable}'`,
          );
          if (!tableCheck.rows || tableCheck.rows.length === 0) {
            throw new ResourceNotFoundError(
              `Table '${input.table}' not found`,
              "TABLE_NOT_FOUND",
              {
                suggestion: "Run sqlite_list_tables to see available tables",
                resourceType: "table",
                resourceName: input.table,
              }
            );
          }

          const objType = (tableCheck.rows[0]?.["type"] as string) ?? "table";
          let rowCount = 0;
          if (objType === "table") {
            // Get row count for the specific table
            const countResult = await adapter.executeReadQuery(
              `SELECT COUNT(*) as count FROM ${quoteIdentifier(input.table)}`,
            );
            rowCount = Number(countResult.rows?.[0]?.["count"] ?? 0);
          }

          // Estimate pages: ~100 rows per page for typical data
          const estimatedPages = Math.max(1, Math.ceil(rowCount / 100));

          return {
            success: true,
            table: input.table,
            rowCount,
            estimatedPages,
            totalDatabasePages: totalPages,
            note: "dbstat virtual table not available; page count is estimated from row count (~100 rows/page)",
          };
        }

        // Get table count for additional context
        const tableCountResult = await adapter.executeReadQuery(
          `SELECT COUNT(*) as cnt FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`,
        );
        const tableCount = Number(tableCountResult.rows?.[0]?.["cnt"] ?? 0);

        return {
          success: true,
          pageCount: totalPages,
          tableCount,
          note: "dbstat virtual table not available, showing basic stats",
        };
      }
    },
  };
}

/**
 * Vacuum database
 */
export function createVacuumTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_vacuum",
    description:
      "Rebuild the database to reclaim space and optimize structure.",
    group: "admin",
    inputSchema: VacuumSchema,
    outputSchema: VacuumOutputSchema,
    requiredScopes: ["admin"],
    annotations: admin("Vacuum Database"),
    handler: async (params: unknown, context: RequestContext) => {
      let input;
      try {
        input = VacuumSchema.parse(params);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
      const progress = buildProgressContext(context);

      // Phase 1: Starting vacuum
      await sendProgress(progress, 1, 2, "Starting vacuum operation...");

      const sql = "VACUUM";

      try {
        const start = Date.now();
        
        let before: number | undefined;
        let after: number | undefined;
        let saved: number | undefined;
        
        try {
          const pageCountRes1 = await adapter.executeReadQuery("PRAGMA page_count");
          const pageSizeRes = await adapter.executeReadQuery("PRAGMA page_size");
          const pc1 = Number(pageCountRes1.rows?.[0]?.["page_count"]);
          const ps = Number(pageSizeRes.rows?.[0]?.["page_size"]);
          if (!isNaN(pc1) && !isNaN(ps)) {
            before = pc1 * ps;
          }
        } catch {
          // Ignore
        }

        await adapter.executeQuery(sql);
        
        if (input.analyze) {
          await adapter.executeQuery("ANALYZE");
        }
        
        const duration = Date.now() - start;

        try {
          if (before !== undefined) {
            const pageCountRes2 = await adapter.executeReadQuery("PRAGMA page_count");
            const pageSizeRes2 = await adapter.executeReadQuery("PRAGMA page_size");
            const pc2 = Number(pageCountRes2.rows?.[0]?.["page_count"]);
            const ps2 = Number(pageSizeRes2.rows?.[0]?.["page_size"]);
            if (!isNaN(pc2) && !isNaN(ps2)) {
              after = pc2 * ps2;
              saved = before - after;
            }
          }
        } catch {
          // Ignore
        }

        // Phase 2: Complete
        await sendProgress(progress, 2, 2, "Vacuum complete");

        return {
          success: true,
          message: input.analyze ? "Database vacuumed and analyzed" : "Database vacuumed",
          durationMs: duration,
          sizeChange: (before !== undefined && after !== undefined && saved !== undefined) ? {
            before,
            after,
            saved,
          } : undefined,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

// =============================================================================
// New Virtual Table Tools
// =============================================================================

/**
 * Check if a module is available
 */
export async function isModuleAvailable(
  adapter: SqliteAdapter,
  moduleName: string,
): Promise<boolean> {
  try {
    const result = await adapter.executeReadQuery(
      `SELECT name FROM pragma_module_list WHERE name = '${moduleName}'`,
    );
    return (result.rows?.length ?? 0) > 0;
  } catch {
    return false;
  }
}

/**
 * Check if any CSV module is available (standard csv or sqlite-xsv variant)
 */
export async function isCsvModuleAvailable(
  adapter: SqliteAdapter,
): Promise<{ available: boolean; variant: "csv" | "xsv" | null }> {
  // Check for standard csv module
  if (await isModuleAvailable(adapter, "csv")) {
    return { available: true, variant: "csv" };
  }
  // Check for sqlite-xsv module (registers as xsv_reader)
  if (await isModuleAvailable(adapter, "xsv_reader")) {
    return { available: true, variant: "xsv" };
  }
  // Check for xsv (alternative name)
  if (await isModuleAvailable(adapter, "xsv")) {
    return { available: true, variant: "xsv" };
  }
  return { available: false, variant: null };
}
