/**
 * db-mcp — Backup Manager
 *
 * Pre-mutation snapshot capture for the audit trail.
 * Creates DDL snapshots (+ optional data) of database objects
 * before write/admin tools modify them. Snapshots are stored
 * as gzip-compressed JSON files in a `snapshots/` directory
 * alongside the audit log.
 *
 * DDL is captured from sqlite_master (`SELECT sql FROM sqlite_master`).
 * Volume metadata uses `COUNT(*)` and page-count pragmas.
 *
 * Non-throwing by design: snapshot failures log to stderr
 * but never block tool execution.
 */

import {
  chmod,
  writeFile,
  rename,
  mkdtemp,
  rm,
} from "node:fs/promises";

import { randomBytes } from "node:crypto";
import { join, dirname, basename, sep } from "node:path";
import { gzip as gzipCb } from "node:zlib";
import { promisify } from "node:util";

const gzipAsync = promisify(gzipCb);
import type {
  BackupConfig,
  SnapshotMetadata,
  SnapshotContent,
} from "./types.js";
import {
  buildDdl,
  captureVolumeMetadata,
  captureTableData,
  type SnapshotObjectType,
} from "./backup-capture.js";
import { ConfigurationError } from "../utils/errors/classes.js";
import { redactString } from "../utils/redaction.js";
import { sanitizeMessage } from "../utils/logger/context-sanitizer.js";
import { ensureDirectory, readSnapshotFile, getSnapshotStats, cleanupSnapshots, listSnapshotFiles } from "./backup-storage.js";

/**
 * Tools that should receive pre-mutation snapshots, mapped to the
 * argument key that identifies the target object.
 *
 * Tools not in this map are audited but don't trigger snapshots.
 */
const SNAPSHOT_TOOL_ARGS: Record<
  string,
  {
    readonly targetKeys: readonly string[];
    readonly expectedType?: SnapshotObjectType;
  }
> = {
  sqlite_drop_table: {
    targetKeys: ["table", "tableName", "table_name", "name", "tbl"],
    expectedType: "table",
  },
  sqlite_drop_index: {
    targetKeys: ["indexName", "index_name", "index", "name"],
    expectedType: "index",
  },
  sqlite_drop_view: {
    targetKeys: [
      "viewName",
      "view_name",
      "view",
      "name",
      "tableName",
      "table_name",
      "table",
      "tbl",
    ],
    expectedType: "view",
  },
  sqlite_create_csv_table: {
    targetKeys: [
      "tableName",
      "table_name",
      "table",
      "tbl",
      "name",
      "vtable",
      "virtualTable",
      "virtual_table",
      "target",
    ],
    expectedType: "table",
  },
  sqlite_backup: {
    targetKeys: [
      "targetPath",
      "target_path",
      "backupPath",
      "backup_path",
      "outputPath",
      "output_path",
      "filePath",
      "file_path",
      "filepath",
      "path",
      "file",
      "destination",
      "dest",
    ],
  },
};

function resolveSnapshotTarget(
  mapping: { readonly targetKeys: readonly string[] },
  args: Record<string, unknown>,
): string {
  for (const key of mapping.targetKeys) {
    const val = args[key];
    if (typeof val === "string" && val.trim().length > 0) {
      return val;
    }
  }
  return "unknown";
}

/** File extension for compressed snapshot files */
const SNAPSHOT_EXT = ".snapshot.json.gz";




/**
 * Interface for database queries needed by the backup manager.
 * Avoids circular imports from the full adapter.
 */
export interface SnapshotQueryAdapter {
  executeQuery(
    sql: string,
    params?: unknown[],
  ): Promise<{
    rows?: Record<string, unknown>[];
  }>;
}

export class BackupManager {
  readonly config: BackupConfig;
  private readonly snapshotDir: string;
  private readonly pendingWrites = new Set<Promise<void>>();

  constructor(config: BackupConfig, auditLogPath: string) {
    if (auditLogPath.trim().toLowerCase() === "stderr") {
      throw new ConfigurationError(
        "Audit backup snapshots require a file-backed audit logPath and cannot be used with 'stderr'.",
        "AUDIT_BACKUP_INVALID_LOG_PATH",
      );
    }
    this.config = config;
    // Snapshots live alongside the audit log file
    const logDir = dirname(auditLogPath);
    this.snapshotDir = join(logDir, "snapshots");
  }

  /**
   * Check if a tool should receive a pre-mutation snapshot.
   */
  shouldSnapshot(toolName: string): boolean {
    return this.config.enabled && Object.hasOwn(SNAPSHOT_TOOL_ARGS, toolName);
  }

  /**
   * Create a pre-mutation snapshot of the target object.
   *
   * @returns Relative path to the snapshot file, or undefined if skipped/failed
   */
  async createSnapshot(
    toolName: string,
    args: Record<string, unknown>,
    requestId: string,
    adapter: SnapshotQueryAdapter,
    logAs?: string,
  ): Promise<string | undefined> {
    if (!this.shouldSnapshot(toolName)) return undefined;

    try {
      const mapping = Object.hasOwn(SNAPSHOT_TOOL_ARGS, toolName)
        ? SNAPSHOT_TOOL_ARGS[toolName]
        : undefined;
      if (!mapping) return undefined;

      const target = resolveSnapshotTarget(mapping, args);

      return await this.captureObjectSnapshot(
        logAs ?? toolName,
        target,
        requestId,
        adapter,
        mapping.expectedType,
      );
    } catch (err) {
      const message = sanitizeMessage(
        redactString(err instanceof Error ? err.message : String(err)),
      );
      process.stderr.write(
        `[AUDIT-BACKUP] Snapshot failed for ${toolName}: ${message}\n`,
      );
      return undefined;
    }
  }

  /**
   * List available snapshots with metadata.
   */
  async listSnapshots(
    limit = 10,
    offset = 0,
  ): Promise<{ snapshots: SnapshotMetadata[]; total: number }> {
    await this.flush();
    return listSnapshotFiles(this.snapshotDir, limit, offset);
  }

  /**
   * Read a specific snapshot by filename.
   */
  async getSnapshot(filename: string): Promise<SnapshotContent | null> {
    try {
      await this.flush();
      const safe = basename(filename);
      if (
        !safe.endsWith(SNAPSHOT_EXT) &&
        !safe.endsWith(".snapshot.json")
      ) {
        return null;
      }
      return await readSnapshotFile(this.snapshotDir, safe);
    } catch (err: unknown) {
      const code =
        typeof err === "object" && err !== null && "code" in err
          ? (err as { code?: unknown }).code
          : undefined;
      if (code === "ENOENT" || code === "ELOOP") {
        return null;
      }
      throw err;
    }
  }

  /**
   * Apply retention policy — delete oldest snapshots that exceed limits.
   */
  async cleanup(): Promise<number> {
    if (!this.config.enabled) return 0;
    await this.flush();
    return cleanupSnapshots(this.snapshotDir, this.config);
  }

  /**
   * Flush all pending async snapshot writes.
   * Call during graceful shutdown to ensure all snapshots are persisted.
   */
  async flush(): Promise<void> {
    if (this.pendingWrites.size > 0) {
      await Promise.allSettled(this.pendingWrites);
    }
  }

  async getStats(): Promise<{
    count: number;
    oldestAge?: string;
    totalSizeKB: number;
  }> {
    await this.flush();
    return getSnapshotStats(this.snapshotDir);
  }

  // =========================================================================
  // Private snapshot capture methods
  // =========================================================================

  private async captureObjectSnapshot(
    toolName: string,
    target: string,
    requestId: string,
    adapter: SnapshotQueryAdapter,
    expectedType?: SnapshotObjectType,
  ): Promise<string | undefined> {
    if (toolName === "sqlite_backup") {
      const safeTarget = sanitizeMessage(redactString(target));
      return this.writeSnapshot(
        toolName,
        target,
        requestId,
        `-- File backup target: "${safeTarget}"`,
      );
    }

    const resolvedExpectedType =
      expectedType ?? SNAPSHOT_TOOL_ARGS[toolName]?.expectedType;
    const { ddl, objectType } = await buildDdl(
      target,
      adapter,
      resolvedExpectedType,
    );
    const [{ rowCount }, { data, dataSkipped, dataSkippedReason }] =
      await Promise.all([
        captureVolumeMetadata(target, adapter, objectType),
        captureTableData(target, adapter, this.config, objectType),
      ]);

    return this.writeSnapshot(toolName, target, requestId, ddl, data, {
      ...(rowCount !== undefined && { rowCount }),
      ...(dataSkipped && { dataSkipped }),
      ...(dataSkippedReason !== undefined && { dataSkippedReason }),
    });
  }

  private async persistCompressedSnapshot(
    filePath: string,
    filename: string,
    compressed: Buffer,
  ): Promise<boolean> {
    // Atomic write (secure temp dir -> rename); await persistence so callers never log phantom paths
    let writeFailed = false;
    const writePromise = mkdtemp(`${this.snapshotDir}${sep}.tmp-`)
      .then(async (tempDir) => {
        const tmpPath = join(tempDir, filename);
        try {
          await writeFile(tmpPath, compressed, { flag: "wx", mode: 0o600 });
          await chmod(tmpPath, 0o600).catch(() => undefined);
          await rename(tmpPath, filePath);
        } finally {
          await rm(tempDir, { recursive: true, force: true }).catch(() => null);
        }
      })
      .catch((err: unknown) => {
        writeFailed = true;
        const msg = sanitizeMessage(
          redactString(err instanceof Error ? err.message : String(err)),
        );
        process.stderr.write(
          `[AUDIT-BACKUP] Snapshot write failed for ${filename}: ${msg}\n`,
        );
      });
    this.pendingWrites.add(writePromise);
    try {
      await writePromise;
    } finally {
      this.pendingWrites.delete(writePromise);
    }
    return !writeFailed;
  }

  private async writeSnapshot(
    tool: string,
    target: string,
    requestId: string,
    ddl: string,
    data?: string,
    volumeMeta?: {
      rowCount?: number;
      dataSkipped?: boolean;
      dataSkippedReason?: string;
    },
  ): Promise<string | undefined> {
    await ensureDirectory(this.snapshotDir);

    const timestamp = new Date().toISOString();
    const safeTarget = target.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
    const safeTool = tool.replace(/[^a-zA-Z0-9_-]/g, "_");
    const safeReqSuffix =
      requestId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 8) ||
      randomBytes(4).toString("hex");
    const filename = `${timestamp.replace(/[:.]/g, "-")}_${safeTool}_${safeTarget}_${safeReqSuffix}${SNAPSHOT_EXT}`;

    const content: SnapshotContent = {
      metadata: {
        timestamp,
        tool,
        target,
        type: data ? "ddl+data" : "ddl",
        requestId,
        sizeBytes: 0, // Updated after serialization
        ...(volumeMeta?.rowCount !== undefined && {
          rowCount: volumeMeta.rowCount,
        }),
        ...(volumeMeta?.dataSkipped && { dataSkipped: true }),
        ...(volumeMeta?.dataSkippedReason && {
          dataSkippedReason: volumeMeta.dataSkippedReason,
        }),
      },
      ddl,
      data,
    };

    // Serialize once, compute byte length, then patch sizeBytes inline
    const json = JSON.stringify(content, null, 2);
    const sizeBytes = Buffer.byteLength(json, "utf-8");
    const finalJson = json.replace(
      '"sizeBytes": 0',
      `"sizeBytes": ${String(sizeBytes)}`,
    );

    const compressed = await gzipAsync(Buffer.from(finalJson, "utf-8"));
    const filePath = join(this.snapshotDir, filename);
    const persisted = await this.persistCompressedSnapshot(
      filePath,
      filename,
      compressed,
    );
    return persisted ? filename : undefined;
  }
}
