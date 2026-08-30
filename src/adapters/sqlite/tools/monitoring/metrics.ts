import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import {
  WalSizeSchema,
  WalSizeOutputSchema,
  MemoryUsageSchema,
  MemoryUsageOutputSchema,
  DatabaseStatsSchema,
  DatabaseStatsOutputSchema,
} from "../../schemas/monitoring.js";
import * as fs from "node:fs";

/**
 * Check WAL file size
 */
export function createWalSizeTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_wal_size",
    description: "Check the size of the Write-Ahead Log (WAL) file and checkpoint status.",
    group: "monitoring",
    inputSchema: WalSizeSchema,
    outputSchema: WalSizeOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("WAL Size"),
    handler: async (_params: unknown, _context: RequestContext) => {
      try {
        WalSizeSchema.parse(_params);
        let walSizeBytes = 0;
        let checkpointedPages = 0;

        try {
          const result = await adapter.executeReadQuery("PRAGMA wal_checkpoint(PASSIVE)");
          if (result.rows && result.rows.length > 0) {
            const row = result.rows[0];
            if (row) {
              // Returns [busy, log, checkpointed]
              checkpointedPages = row["checkpointed"] as number;
            }
          }
        } catch {
          // ignore error if wal_checkpoint fails
        }

        let dbPath = "";
        try {
          const dbListResult = await adapter.executeReadQuery("PRAGMA database_list");
          if (dbListResult.rows !== undefined && dbListResult.rows.length > 0) {
            const mainDb = dbListResult.rows.find((r) => r["name"] === "main");
            const fileVal = mainDb?.["file"];
            if (typeof fileVal === "string") {
              dbPath = fileVal;
            }
          }
        } catch {
          // ignore
        }

        if (!dbPath) {
          const configuredPath = adapter.getConfiguredPath();
          if (configuredPath !== ":memory:") {
            dbPath = configuredPath.split("?")[0] || "";
          }
        }

        if (dbPath && dbPath !== ":memory:" && dbPath !== "") {
          const walPath = `${dbPath}-wal`;
          try {
            const stats = fs.statSync(walPath);
            walSizeBytes = stats.size;
          } catch {
            // file might not exist if no WAL
          }
        }

        return {
          success: true,
          walSizeBytes,
          checkpointedPages,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Check estimated memory usage
 */
export function createMemoryUsageTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_memory_usage",
    description: "Get estimated memory usage based on page size and cache size.",
    group: "monitoring",
    inputSchema: MemoryUsageSchema,
    outputSchema: MemoryUsageOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Memory Usage"),
    handler: async (_params: unknown, _context: RequestContext) => {
      try {
        MemoryUsageSchema.parse(_params);
        const pageCountResult = await adapter.executeReadQuery("PRAGMA page_count");
        const pageSizeResult = await adapter.executeReadQuery("PRAGMA page_size");
        const cacheSizeResult = await adapter.executeReadQuery("PRAGMA cache_size");

        const pageCount = (pageCountResult.rows?.[0]?.["page_count"] as number) || 0;
        const pageSize = (pageSizeResult.rows?.[0]?.["page_size"] as number) || 0;
        const cacheSize = (cacheSizeResult.rows?.[0]?.["cache_size"] as number) || 0;

        // If cache_size is negative, it represents kilobytes.
        // If positive, it represents pages.
        let cacheSizeBytes = 0;
        if (cacheSize < 0) {
          cacheSizeBytes = Math.abs(cacheSize) * 1024;
        } else {
          cacheSizeBytes = cacheSize * pageSize;
        }

        let isMemoryDb = false;
        try {
          const dbListResult = await adapter.executeReadQuery("PRAGMA database_list");
          if (dbListResult.rows !== undefined && dbListResult.rows.length > 0) {
            const mainDb = dbListResult.rows.find((r) => r["name"] === "main");
            const fileVal = mainDb?.["file"];
            if (fileVal === "" || fileVal === undefined) {
              isMemoryDb = true;
            }
          }
        } catch {
          // ignore
        }

        if (!isMemoryDb) {
          const configuredPath = adapter.getConfiguredPath();
          if (configuredPath === ":memory:" || configuredPath === "") {
            isMemoryDb = true;
          }
        }

        const dbSizeBytes = pageCount * pageSize;
        const estimatedMemoryBytes = isMemoryDb ? dbSizeBytes : Math.min(dbSizeBytes, cacheSizeBytes);

        return {
          success: true,
          estimatedMemoryBytes,
          cacheSizeBytes,
          pageCount,
          pageSize,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Get general database stats
 */
export function createDatabaseStatsTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_database_stats",
    description: "Get general database statistics and compilation info.",
    group: "monitoring",
    inputSchema: DatabaseStatsSchema,
    outputSchema: DatabaseStatsOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Database Stats"),
    handler: async (_params: unknown, _context: RequestContext) => {
      try {
        DatabaseStatsSchema.parse(_params);
        let dbSizeBytes = 0;
        let dbPath = "";

        try {
          const dbListResult = await adapter.executeReadQuery("PRAGMA database_list");
          if (dbListResult.rows !== undefined && dbListResult.rows.length > 0) {
            const mainDb = dbListResult.rows.find((r) => r["name"] === "main");
            const fileVal = mainDb?.["file"];
            if (typeof fileVal === "string") {
              dbPath = fileVal;
            }
          }
        } catch {
          // ignore
        }

        if (!dbPath) {
          const configuredPath = adapter.getConfiguredPath();
          if (configuredPath !== ":memory:") {
            dbPath = configuredPath.split("?")[0] || "";
          }
        }

        if (dbPath && dbPath !== ":memory:" && dbPath !== "") {
          try {
            const stats = fs.statSync(dbPath);
            dbSizeBytes = stats.size;
          } catch {
            // Ignore
          }
        }

        if (dbSizeBytes === 0) {
          try {
            const pageCountResult = await adapter.executeReadQuery("PRAGMA page_count");
            const pageSizeResult = await adapter.executeReadQuery("PRAGMA page_size");
            const pageCount = (pageCountResult.rows?.[0]?.["page_count"] as number) || 0;
            const pageSize = (pageSizeResult.rows?.[0]?.["page_size"] as number) || 0;
            dbSizeBytes = pageCount * pageSize;
          } catch {
            // Ignore
          }
        }

        const result = await adapter.executeReadQuery("SELECT sqlite_version() as version");
        const version = result.rows?.[0]?.["version"] as string;

        const pragmaResult = await adapter.executeReadQuery("PRAGMA journal_mode");
        const journalMode = pragmaResult.rows?.[0]?.["journal_mode"] as string;

        return {
          success: true,
          stats: {
            version,
            dbSizeBytes,
            journalMode,
          },
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
