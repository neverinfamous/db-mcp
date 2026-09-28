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
import { fileURLToPath } from "node:url";

function resolveDbPath(path: string): string {
  if (path.startsWith("file:")) {
    try {
      return fileURLToPath(new URL(path));
    } catch {
      let rawPath = "";
      if (path.startsWith("file://")) {
        rawPath = path.substring(7);
      } else {
        rawPath = path.substring(5);
      }
      return rawPath.split("?")[0] || "";
    }
  }
  return path.split("?")[0] || path;
}

/**
 * Check WAL file size
 */
export function createWalSizeTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_wal_size",
    description: "Check the size of the Write-Ahead Log (WAL) file.",
    group: "monitoring",
    inputSchema: WalSizeSchema,
    outputSchema: WalSizeOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("WAL Size"),
    handler: async (_params: unknown, _context: RequestContext) => {
      try {
        WalSizeSchema.parse(_params);
        let walSizeBytes = 0;

        try {
          // Note: We used to run PRAGMA wal_checkpoint(PASSIVE) here to get checkpointed pages,
          // but that actively triggers a checkpoint, which is an unintended side effect for a read-only monitoring tool.
          // We now just report the WAL file size.
        } catch {
          // ignore
        }

        let dbPath: string | null = null;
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

        if (dbPath === null) {
          const configuredPath = adapter.getConfiguredPath();
          if (configuredPath !== ":memory:") {
            if (configuredPath.startsWith("file:")) {
              dbPath = configuredPath.split("?")[0] || "";
            } else {
              dbPath = configuredPath;
            }
          }
        }

        if (dbPath !== null && dbPath !== ":memory:" && dbPath !== "") {
          const resolvedPath = resolveDbPath(dbPath);
          const walPath = `${resolvedPath}-wal`;
          try {
            const stats = await fs.promises.stat(walPath);
            walSizeBytes = stats.size;
          } catch {
            // file might not exist if no WAL
          }
        }

        return {
          success: true,
          walSizeBytes,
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

        const pageCount = Number(pageCountResult.rows?.[0]?.["page_count"]) || 0;
        const pageSize = Number(pageSizeResult.rows?.[0]?.["page_size"]) || 0;
        const cacheSize = Number(cacheSizeResult.rows?.[0]?.["cache_size"]) || 0;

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
          if (
            configuredPath === ":memory:" ||
            configuredPath === "" ||
            configuredPath.includes("mode=memory") ||
            (configuredPath.startsWith("file:") && configuredPath.includes(":memory:"))
          ) {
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
        let dbPath: string | null = null;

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

        if (dbPath === null) {
          const configuredPath = adapter.getConfiguredPath();
          if (configuredPath !== ":memory:") {
            if (configuredPath.startsWith("file:")) {
              dbPath = configuredPath.split("?")[0] || "";
            } else {
              dbPath = configuredPath;
            }
          }
        }

        if (dbPath !== null && dbPath !== ":memory:" && dbPath !== "") {
          try {
            const resolvedPath = resolveDbPath(dbPath);
            const stats = await fs.promises.stat(resolvedPath);
            dbSizeBytes = stats.size;
          } catch {
            // Ignore
          }
        }

        if (dbSizeBytes === 0) {
          try {
            const pageCountResult = await adapter.executeReadQuery("PRAGMA page_count");
            const pageSizeResult = await adapter.executeReadQuery("PRAGMA page_size");
            const pageCount = Number(pageCountResult.rows?.[0]?.["page_count"]) || 0;
            const pageSize = Number(pageSizeResult.rows?.[0]?.["page_size"]) || 0;
            dbSizeBytes = pageCount * pageSize;
          } catch {
            // Ignore
          }
        }

        const result = await adapter.executeReadQuery("SELECT sqlite_version() as version");
        const versionRaw = result.rows?.[0]?.["version"];
        const version = typeof versionRaw === "string" ? versionRaw : "unknown";

        const pragmaResult = await adapter.executeReadQuery("PRAGMA journal_mode");
        const journalModeRaw = pragmaResult.rows?.[0]?.["journal_mode"];
        const journalMode = typeof journalModeRaw === "string" ? journalModeRaw : "unknown";

        let compileOptions: string[] = [];
        try {
          const compileOptionsResult = await adapter.executeReadQuery("PRAGMA compile_options");
          compileOptions = (compileOptionsResult.rows ?? []).map(r => {
            const val = r["compile_option"] ?? r["compile_options"] ?? Object.values(r)[0];
            return String(val);
          });
        } catch {
          // Ignore
        }

        return {
          success: true,
          stats: {
            version,
            dbSizeBytes,
            journalMode,
            compileOptions,
          },
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
