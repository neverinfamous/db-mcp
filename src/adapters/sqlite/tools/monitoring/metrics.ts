import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { defineTool } from "../../../registration/define-tool.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  WalSizeSchema,
  WalSizeValidationSchema,
  WalSizeCodeModeValidationSchema,
  WalSizeOutputSchema,
  MemoryUsageSchema,
  MemoryUsageValidationSchema,
  MemoryUsageCodeModeValidationSchema,
  MemoryUsageOutputSchema,
  DatabaseStatsSchema,
  DatabaseStatsValidationSchema,
  DatabaseStatsCodeModeValidationSchema,
  DatabaseStatsOutputSchema,
} from "../../schemas/monitoring.js";
import * as fs from "node:fs";
import { fileURLToPath } from "node:url";

function resolveDbPath(path: string): string {
  if (path.startsWith("file:")) {
    try {
      return fileURLToPath(new URL(path));
    } catch {
      const resolvedPath = path.startsWith("file://") ? path.substring(7) : path.substring(5);
      const stripped = resolvedPath.split("?")[0] || "";
      try {
        return decodeURIComponent(stripped);
      } catch {
        return stripped;
      }
    }
  }
  return path;
}

interface ResolvedMonitoringDb {
  name: string;
  file: string | null;
  found: boolean;
}

function validateMonitoringDbName(rawDatabase: string | undefined): {
  trimmed: string;
  unquoted: string;
} {
  const inputDb = rawDatabase ?? "main";
  const trimmed = inputDb.trim();
  quoteSingleIdentifier(trimmed);

  const isQuoted =
    trimmed.length >= 2 && unquoteIdentifier(trimmed) !== trimmed;
  const suggestion =
    "Provide a valid database name (e.g., 'main', 'temp', or an attached database alias).";

  if (!isQuoted && trimmed.includes(".")) {
    throw new ValidationError(
      `Invalid database identifier "${inputDb}": Database name cannot contain an unquoted dot.`,
      "INVALID_IDENTIFIER",
      { suggestion },
    );
  }
  if (
    !isQuoted &&
    (/["'`[\];\s]/.test(trimmed) ||
      trimmed.includes("--") ||
      trimmed.includes("/*"))
  ) {
    throw new ValidationError(
      `Invalid database identifier "${inputDb}": Database name contains invalid characters or unbalanced quotes.`,
      "INVALID_IDENTIFIER",
      { suggestion },
    );
  }

  const unquoted = unquoteIdentifier(trimmed).trim();
  if (unquoted === "") {
    throw new ValidationError(
      `Invalid database identifier "${inputDb}": Database name cannot be empty.`,
      "INVALID_IDENTIFIER",
      { suggestion },
    );
  }
  if (
    /[;\r\n]/.test(unquoted) ||
    /["'`[\]\s.]/.test(unquoted) ||
    unquoted.includes("--") ||
    unquoted.includes("/*")
  ) {
    throw new ValidationError(
      `Invalid database identifier "${inputDb}": Database name contains invalid characters.`,
      "INVALID_IDENTIFIER",
      { suggestion },
    );
  }
  quoteSingleIdentifier(unquoted);
  return { trimmed, unquoted };
}

async function resolveMonitoringDatabase(
  adapter: SqliteAdapter,
  rawDatabase: string | undefined,
): Promise<ResolvedMonitoringDb> {
  const { trimmed, unquoted } = validateMonitoringDbName(rawDatabase);

  const dbListResult = await adapter.executeReadQuery("PRAGMA database_list");
  const unquotedLower = unquoted.toLowerCase();
  const trimmedLower = trimmed.toLowerCase();

  if (dbListResult.rows !== undefined) {
    const targetDb = dbListResult.rows.find(
      (r) =>
        typeof r["name"] === "string" &&
        (r["name"].toLowerCase() === unquotedLower ||
          r["name"].toLowerCase() === trimmedLower),
    );
    if (targetDb) {
      const matchedName =
        typeof targetDb["name"] === "string" ? targetDb["name"] : unquoted;
      const fileVal =
        typeof targetDb["file"] === "string" ? targetDb["file"] : null;
      return {
        name: matchedName,
        file: fileVal,
        found: true,
      };
    }
    if (unquotedLower !== "main" && unquotedLower !== "temp") {
      throw new ResourceNotFoundError(
        `Database '${unquoted}' is not attached.`,
        "DATABASE_NOT_FOUND",
        {
          suggestion:
            "Database alias not found. Check if the database was attached or if the alias is correct.",
          resourceType: "database",
          resourceName: unquoted,
        },
      );
    }
  }

  return {
    name: unquotedLower,
    file: null,
    found: false,
  };
}

/**
 * Check WAL file size
 */
export function createWalSizeTool(adapter: SqliteAdapter): ToolDefinition {
  return defineTool({
    name: "sqlite_wal_size",
    description: "Check the size of the Write-Ahead Log (WAL) file.",
    group: "monitoring",
    inputSchema: WalSizeSchema,
    outputSchema: WalSizeOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("WAL Size"),
    handler: async (_params: unknown, _context: RequestContext) => {
      try {
        const isCodeMode = _context.isCodeMode === true;
        // [INVARIANT]: Gate Map/Set/Array/alias/null coercions behind
        // context.isCodeMode === true so direct MCP calls validate literal inputs deterministically.
        const parsed = isCodeMode
          ? WalSizeCodeModeValidationSchema.parse(_params)
          : WalSizeValidationSchema.parse(_params);
        const resolvedDb = await resolveMonitoringDatabase(
          adapter,
          parsed.database,
        );
        let walSizeBytes = 0;

        let dbPath: string | null = resolvedDb.file;
        const dbFound = resolvedDb.found;

        if (
          dbPath === null &&
          !dbFound &&
          resolvedDb.name.toLowerCase() === "main"
        ) {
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
  });
}

function extractSinglePragmaNumber(
  rows: Record<string, unknown>[] | undefined,
  key: string,
): number {
  const row = rows?.[0];
  const raw = row?.[key] ?? (row ? Object.values(row)[0] : 0);
  return Number(raw) || 0;
}

async function queryDatabasePageMetrics(
  adapter: SqliteAdapter,
  quotedDbName: string,
): Promise<{ pageCount: number; pageSize: number }> {
  const pageCountResult = await adapter.executeReadQuery(
    `PRAGMA ${quotedDbName}.page_count`,
  );
  const pageSizeResult = await adapter.executeReadQuery(
    `PRAGMA ${quotedDbName}.page_size`,
  );
  return {
    pageCount: extractSinglePragmaNumber(pageCountResult.rows, "page_count"),
    pageSize: extractSinglePragmaNumber(pageSizeResult.rows, "page_size"),
  };
}

/**
 * Check estimated memory usage
 */
export function createMemoryUsageTool(adapter: SqliteAdapter): ToolDefinition {
  return defineTool({
    name: "sqlite_memory_usage",
    description: "Get estimated memory usage based on page size and cache size.",
    group: "monitoring",
    inputSchema: MemoryUsageSchema,
    outputSchema: MemoryUsageOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Memory Usage"),
    handler: async (_params: unknown, _context: RequestContext) => {
      try {
        const isCodeMode = _context.isCodeMode === true;
        // [INVARIANT]: Gate Map/Set/Array/alias/null coercions behind
        // context.isCodeMode === true so direct MCP calls validate literal inputs deterministically.
        const parsed = isCodeMode
          ? MemoryUsageCodeModeValidationSchema.parse(_params)
          : MemoryUsageValidationSchema.parse(_params);
        const resolvedDb = await resolveMonitoringDatabase(
          adapter,
          parsed.database,
        );
        const quotedDbName = quoteSingleIdentifier(resolvedDb.name);

        const { pageCount, pageSize } = await queryDatabasePageMetrics(
          adapter,
          quotedDbName,
        );
        const cacheSizeResult = await adapter.executeReadQuery(
          `PRAGMA ${quotedDbName}.cache_size`,
        );
        const cacheSize = extractSinglePragmaNumber(
          cacheSizeResult.rows,
          "cache_size",
        );

        // If cache_size is negative, it represents kilobytes.
        // If positive, it represents pages.
        let cacheSizeBytes = 0;
        if (cacheSize < 0) {
          cacheSizeBytes = Math.abs(cacheSize) * 1024;
        } else {
          cacheSizeBytes = cacheSize * pageSize;
        }

        let isMemoryDb = false;
        if (resolvedDb.found) {
          if (resolvedDb.file === "" || resolvedDb.file === null) {
            isMemoryDb = true;
          }
        } else if (resolvedDb.name.toLowerCase() === "temp") {
          isMemoryDb = true;
        }

        if (!isMemoryDb && resolvedDb.name.toLowerCase() === "main") {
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
  });
}

/**
 * Get general database stats
 */
export function createDatabaseStatsTool(adapter: SqliteAdapter): ToolDefinition {
  return defineTool({
    name: "sqlite_database_stats",
    description: "Get general database statistics and compilation info.",
    group: "monitoring",
    inputSchema: DatabaseStatsSchema,
    outputSchema: DatabaseStatsOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Database Stats"),
    handler: async (_params: unknown, _context: RequestContext) => {
      try {
        const isCodeMode = _context.isCodeMode === true;
        // [INVARIANT]: Gate Map/Set/Array/alias/null coercions behind
        // context.isCodeMode === true so direct MCP calls validate literal inputs deterministically.
        const parsed = isCodeMode
          ? DatabaseStatsCodeModeValidationSchema.parse(_params)
          : DatabaseStatsValidationSchema.parse(_params);
        const resolvedDb = await resolveMonitoringDatabase(
          adapter,
          parsed.database,
        );
        const quotedDbName = quoteSingleIdentifier(resolvedDb.name);

        let dbSizeBytes = 0;
        try {
          const { pageCount, pageSize } = await queryDatabasePageMetrics(
            adapter,
            quotedDbName,
          );
          dbSizeBytes = pageCount * pageSize;
        } catch {
          // Ignore
        }

        const result = await adapter.executeReadQuery("SELECT sqlite_version() as version");
        const versionRow = result.rows?.[0];
        const versionRaw = versionRow?.["version"] ?? (versionRow ? Object.values(versionRow)[0] : undefined);
        const version = typeof versionRaw === "string" ? versionRaw : "unknown";

        const pragmaResult = await adapter.executeReadQuery(
          `PRAGMA ${quotedDbName}.journal_mode`,
        );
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
  });
}
