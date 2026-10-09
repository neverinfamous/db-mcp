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
import { ValidationError } from "../../../../utils/errors/index.js";

function resolveDbPath(path: string): string {
  if (path.startsWith("file:")) {
    try {
      return fileURLToPath(new URL(path));
    } catch {
      const resolvedPath = path.startsWith("file://") ? path.substring(7) : path.substring(5);
      return decodeURIComponent(resolvedPath.split("?")[0] || "");
    }
  }
  return path;
}

async function validateDbExists(adapter: SqliteAdapter, targetDbName: string): Promise<void> {
  const dbListResult = await adapter.executeReadQuery("PRAGMA database_list");
  if (dbListResult.rows !== undefined) {
    const targetDbNameLower = targetDbName.toLowerCase();
    const targetDb = dbListResult.rows.find((r) => typeof r["name"] === "string" && r["name"].toLowerCase() === targetDbNameLower);
    if (!targetDb && targetDbNameLower !== "main" && targetDbNameLower !== "temp") {
      throw new ValidationError(`Database '${targetDbName}' is not attached.`);
    }
  }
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
        const parsed = WalSizeSchema.parse(_params);
        const targetDbName = parsed.database ?? "main";
        await validateDbExists(adapter, targetDbName);
        let walSizeBytes = 0;

        try {
          // Note: We used to run PRAGMA wal_checkpoint(PASSIVE) here to get checkpointed pages,
          // but that actively triggers a checkpoint, which is an unintended side effect for a read-only monitoring tool.
          // We now just report the WAL file size.
        } catch {
          // ignore
        }

        let dbPath: string | null = null;
        let dbFound = false;
        try {
          const dbListResult = await adapter.executeReadQuery("PRAGMA database_list");
          if (dbListResult.rows !== undefined && dbListResult.rows.length > 0) {
            const targetDbNameLower = targetDbName.toLowerCase();
            const targetDb = dbListResult.rows.find((r) => typeof r["name"] === "string" && r["name"].toLowerCase() === targetDbNameLower);
            if (targetDb) {
              dbFound = true;
              const fileVal = targetDb["file"];
              if (typeof fileVal === "string") {
                dbPath = fileVal;
              }
            }
          }
        } catch {
          // ignore
        }

        if (dbPath === null && (!dbFound && targetDbName.toLowerCase() === "main")) {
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
        const parsed = MemoryUsageSchema.parse(_params);
        const targetDbName = parsed.database ?? "main";
        await validateDbExists(adapter, targetDbName);

        // Query pragmas specifically for the target database
        // Need to escape targetDbName safely, though schema restricts to 100 chars
        const safeDbName = targetDbName.replace(/"/g, '""');

        const pageCountResult = await adapter.executeReadQuery(`PRAGMA "${safeDbName}".page_count`);
        const pageSizeResult = await adapter.executeReadQuery(`PRAGMA "${safeDbName}".page_size`);
        const cacheSizeResult = await adapter.executeReadQuery(`PRAGMA "${safeDbName}".cache_size`);

        const pageCountRow = pageCountResult.rows?.[0];
        const pageCountRaw = pageCountRow?.["page_count"] ?? (pageCountRow ? Object.values(pageCountRow)[0] : 0);
        const pageCount = Number(pageCountRaw) || 0;

        const pageSizeRow = pageSizeResult.rows?.[0];
        const pageSizeRaw = pageSizeRow?.["page_size"] ?? (pageSizeRow ? Object.values(pageSizeRow)[0] : 0);
        const pageSize = Number(pageSizeRaw) || 0;

        const cacheSizeRow = cacheSizeResult.rows?.[0];
        const cacheSizeRaw = cacheSizeRow?.["cache_size"] ?? (cacheSizeRow ? Object.values(cacheSizeRow)[0] : 0);
        const cacheSize = Number(cacheSizeRaw) || 0;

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
            const targetDbNameLower = targetDbName.toLowerCase();
            const mainDb = dbListResult.rows.find((r) => typeof r["name"] === "string" && r["name"].toLowerCase() === targetDbNameLower);
            if (mainDb) {
              const fileVal = mainDb["file"];
              if (fileVal === "" || fileVal === undefined) {
                isMemoryDb = true;
              }
            }
          }
        } catch {
          // ignore
        }

        if (!isMemoryDb && targetDbName.toLowerCase() === "main") {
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
        const parsed = DatabaseStatsSchema.parse(_params);
        const targetDbName = parsed.database ?? "main";
        await validateDbExists(adapter, targetDbName);
        const safeDbName = targetDbName.replace(/"/g, '""');

        let dbSizeBytes = 0;
        try {
          const pageCountResult = await adapter.executeReadQuery(`PRAGMA "${safeDbName}".page_count`);
          const pageSizeResult = await adapter.executeReadQuery(`PRAGMA "${safeDbName}".page_size`);
          const pageCountRow = pageCountResult.rows?.[0];
          const pageCountRaw = pageCountRow?.["page_count"] ?? (pageCountRow ? Object.values(pageCountRow)[0] : 0);
          const pageCount = Number(pageCountRaw) || 0;
          const pageSizeRow = pageSizeResult.rows?.[0];
          const pageSizeRaw = pageSizeRow?.["page_size"] ?? (pageSizeRow ? Object.values(pageSizeRow)[0] : 0);
          const pageSize = Number(pageSizeRaw) || 0;
          dbSizeBytes = pageCount * pageSize;
        } catch {
          // Ignore
        }

        const result = await adapter.executeReadQuery("SELECT sqlite_version() as version");
        const versionRow = result.rows?.[0];
        const versionRaw = versionRow?.["version"] ?? (versionRow ? Object.values(versionRow)[0] : undefined);
        const version = typeof versionRaw === "string" ? versionRaw : "unknown";

        const pragmaResult = await adapter.executeReadQuery(`PRAGMA "${safeDbName}".journal_mode`);
        const journalModeRow = pragmaResult.rows?.[0];
        const journalModeRaw = journalModeRow?.["journal_mode"] ?? (journalModeRow ? Object.values(journalModeRow)[0] : undefined);
        const journalMode = typeof journalModeRaw === "string" ? journalModeRaw : "unknown";

        let compileOptions: string[] = [];
        try {
          const compileOptionsResult = await adapter.executeReadQuery("PRAGMA compile_options");
          compileOptions = (compileOptionsResult.rows ?? [])
            .map(r => {
              const val = r["compile_option"] ?? r["compile_options"] ?? Object.values(r)[0];
              if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
                return String(val);
              }
              return "";
            })
            .filter(v => v !== "");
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
