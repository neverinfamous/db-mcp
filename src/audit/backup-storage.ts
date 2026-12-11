import { constants as fsConstants, type Dirent } from "node:fs";
import { lstat, open, readdir, mkdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { getErrnoCode, isRecord } from "../utils/type-guards.js";
import { redactString } from "../utils/redaction.js";
import { logger } from "../utils/logger/index.js";
import type { BackupConfig, SnapshotMetadata, SnapshotContent } from "./types.js";

const gunzipAsync = promisify(gunzip);
const MAX_SNAPSHOT_DECOMPRESSED_BYTES = 100 * 1024 * 1024;
const SNAPSHOT_EXT = ".snapshot.json.gz";
const SNAPSHOT_EXT_LEGACY = ".snapshot.json";

function parseSnapshotMetadata(raw: Record<string, unknown>): SnapshotMetadata {
  const rawType = raw["type"];
  return {
    timestamp: typeof raw["timestamp"] === "string" ? raw["timestamp"] : "",
    tool: typeof raw["tool"] === "string" ? raw["tool"] : "",
    target: typeof raw["target"] === "string" ? raw["target"] : "",
    type: rawType === "ddl+data" ? "ddl+data" : "ddl",
    requestId: typeof raw["requestId"] === "string" ? raw["requestId"] : "",
    sizeBytes: typeof raw["sizeBytes"] === "number" ? raw["sizeBytes"] : 0,
    ...(typeof raw["filename"] === "string" && { filename: raw["filename"] }),
    ...(typeof raw["rowCount"] === "number" && { rowCount: raw["rowCount"] }),
    ...(typeof raw["dataSkipped"] === "boolean" && {
      dataSkipped: raw["dataSkipped"],
    }),
    ...(typeof raw["dataSkippedReason"] === "string" && {
      dataSkippedReason: raw["dataSkippedReason"],
    }),
  };
}

function parseSnapshotJson(jsonText: string): SnapshotContent | null {
  const parsed: unknown = JSON.parse(jsonText);
  if (!isRecord(parsed) || !isRecord(parsed["metadata"])) {
    return null;
  }
  return {
    metadata: parseSnapshotMetadata(parsed["metadata"]),
    ddl: typeof parsed["ddl"] === "string" ? parsed["ddl"] : "",
    ...(typeof parsed["data"] === "string" && { data: parsed["data"] }),
  };
}

export async function ensureDirectory(snapshotDir: string): Promise<void> {
  try {
    await mkdir(snapshotDir, { recursive: true, mode: 0o700 });
  } catch (err: unknown) {
    if (getErrnoCode(err) !== "EEXIST") {
      logger.warning("Failed to ensure backup snapshot directory", {
        module: "AUDIT",
        snapshotDir,
        error: err instanceof Error ? err : new Error(String(err)),
      });
    }
  }
}

export async function readSnapshotFile(
  snapshotDir: string,
  filename: string,
): Promise<SnapshotContent | null> {
  const filePath = join(snapshotDir, filename);
  const openFlags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);

  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(filePath, openFlags);
  } catch (err: unknown) {
    if (getErrnoCode(err) === "ELOOP") {
      return null;
    }
    throw err;
  }

  let raw: Buffer;
  try {
    const st = await handle.stat();
    if (st.isSymbolicLink() || !st.isFile()) {
      return null;
    }
    if (
      typeof st.size === "number" &&
      st.size > MAX_SNAPSHOT_DECOMPRESSED_BYTES
    ) {
      return null;
    }
    // Windows lacks O_NOFOLLOW; verify post-open via lstat that the path is not a symlink
    // and still refers to the same inode/device before reading from the open handle.
    if (fsConstants.O_NOFOLLOW === undefined) {
      const linkStat = await lstat(filePath);
      if (
        linkStat.isSymbolicLink() ||
        !linkStat.isFile() ||
        (typeof st.ino === "number" &&
          typeof linkStat.ino === "number" &&
          (st.dev !== linkStat.dev || st.ino !== linkStat.ino))
      ) {
        return null;
      }
    }
    raw = await handle.readFile();
  } finally {
    await handle.close();
  }

  // Gzip files start with 0x1f 0x8b magic bytes
  if (raw[0] === 0x1f && raw[1] === 0x8b) {
    const decompressed = await gunzipAsync(raw, {
      maxOutputLength: MAX_SNAPSHOT_DECOMPRESSED_BYTES,
    });
    return parseSnapshotJson(decompressed.toString("utf-8"));
  }

  // Legacy uncompressed JSON
  return parseSnapshotJson(raw.toString("utf-8"));
}

const BACKUP_IO_CONCURRENCY = 16;

async function mapSettledBounded<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = [];
  const offsets = Array.from(
    { length: Math.ceil(items.length / concurrency) },
    (_, idx) => idx * concurrency,
  );
  await offsets.reduce<Promise<void>>(async (prev, offset) => {
    await prev;
    const batch = items.slice(offset, offset + concurrency);
    const settled = await Promise.allSettled(batch.map(fn));
    results.push(...settled);
  }, Promise.resolve());
  return results;
}

export async function getSnapshotStats(
  snapshotDir: string,
): Promise<{ count: number; oldestAge?: string; totalSizeKB: number }> {
  try {
    const files = await readdir(snapshotDir);
    const snapshotFiles = files.filter(
      (f) => f.endsWith(SNAPSHOT_EXT) || f.endsWith(SNAPSHOT_EXT_LEGACY),
    );
    const statResults = await mapSettledBounded(
      snapshotFiles,
      BACKUP_IO_CONCURRENCY,
      (file) => lstat(join(snapshotDir, file)),
    );

    let validCount = 0;
    let totalSize = 0;
    let oldestMtime: Date | undefined;

    for (const res of statResults) {
      if (res.status !== "fulfilled") continue;
      if (res.value.isSymbolicLink() || !res.value.isFile()) continue;
      validCount++;
      totalSize += res.value.size;
      if (!oldestMtime || res.value.mtime < oldestMtime) {
        oldestMtime = res.value.mtime;
      }
    }

    return {
      count: validCount,
      ...(oldestMtime && { oldestAge: oldestMtime.toISOString() }),
      totalSizeKB: Math.round(totalSize / 1024),
    };
  } catch {
    // Intentional: stats gathering is best-effort — return zero counts
    return { count: 0, totalSizeKB: 0 };
  }
}

function collectExpiredOrExcessSnapshots<T extends { mtime: Date }>(
  fileInfos: readonly T[],
  maxAgeDays: number,
  maxCount: number,
): T[] {
  const now = Date.now();
  const maxAgeMs = maxAgeDays * 24 * 60 * 60 * 1000;
  const toDelete: T[] = [];
  for (const info of fileInfos) {
    const age = now - info.mtime.getTime();
    const remainingCount = fileInfos.length - toDelete.length;
    if (age > maxAgeMs || remainingCount > maxCount) {
      toDelete.push(info);
    }
  }
  return toDelete;
}

export async function cleanupSnapshots(
  snapshotDir: string,
  config: BackupConfig,
): Promise<number> {
  if (!config.enabled) return 0;

  try {
    const files = await readdir(snapshotDir);
    const snapshotFiles = files.filter(
      (f) => f.endsWith(SNAPSHOT_EXT) || f.endsWith(SNAPSHOT_EXT_LEGACY),
    );

    if (snapshotFiles.length === 0) return 0;

    const statResults = await mapSettledBounded(
      snapshotFiles,
      BACKUP_IO_CONCURRENCY,
      async (file) => {
        const filePath = join(snapshotDir, file);
        const stats = await lstat(filePath);
        if (stats.isSymbolicLink() || !stats.isFile()) {
          return null;
        }
        return { name: file, mtime: stats.mtime, path: filePath };
      },
    );

    const fileInfos: { name: string; mtime: Date; path: string }[] = [];
    for (const res of statResults) {
      if (res.status === "fulfilled" && res.value !== null) {
        fileInfos.push(res.value);
      }
    }

    // Sort oldest first with deterministic filename tie-breaker
    fileInfos.sort(
      (a, b) =>
        a.mtime.getTime() - b.mtime.getTime() || a.name.localeCompare(b.name),
    );

    const toDelete = collectExpiredOrExcessSnapshots(
      fileInfos,
      config.maxAgeDays,
      config.maxCount,
    );
    const settled = await mapSettledBounded(
      toDelete,
      BACKUP_IO_CONCURRENCY,
      (info) => unlink(info.path),
    );
    let deleted = 0;
    for (const outcome of settled) {
      if (outcome.status === "fulfilled") {
        deleted++;
      } else {
        const msg = redactString(
          outcome.reason instanceof Error
            ? outcome.reason.message
            : String(outcome.reason),
        );
        logger.warning(`Failed to delete expired snapshot: ${msg}`, {
          module: "AUDIT",
        });
      }
    }

    if (deleted > 0) {
      process.stderr.write(
        `[AUDIT-BACKUP] Cleaned up ${String(deleted)} snapshot(s)\n`,
      );
    }

    return deleted;
  } catch (err: unknown) {
    if (getErrnoCode(err) === "ENOENT") {
      return 0;
    }
    const msg = redactString(err instanceof Error ? err.message : String(err));
    logger.warning(`Failed to clean up backup snapshots: ${msg}`, {
      module: "AUDIT",
    });
    throw err;
  }
}

export async function listSnapshotFiles(
  snapshotDir: string,
  limit = 10,
  offset = 0,
): Promise<{ snapshots: SnapshotMetadata[]; total: number }> {
  try {
    const entries: readonly (Dirent | string)[] = await readdir(snapshotDir, {
      withFileTypes: true,
    });
    const regularFiles: string[] = [];
    const fallbackStringNames: string[] = [];

    for (const entry of entries) {
      if (typeof entry === "string") {
        if (entry.endsWith(SNAPSHOT_EXT) || entry.endsWith(SNAPSHOT_EXT_LEGACY)) {
          fallbackStringNames.push(entry);
        }
        continue;
      }
      if (
        !entry.isSymbolicLink() &&
        entry.isFile() &&
        (entry.name.endsWith(SNAPSHOT_EXT) || entry.name.endsWith(SNAPSHOT_EXT_LEGACY))
      ) {
        regularFiles.push(entry.name);
      }
    }

    if (fallbackStringNames.length > 0) {
      const statResults = await Promise.allSettled(
        fallbackStringNames.map(async (file) => {
          const st = await lstat(join(snapshotDir, file));
          return !st.isSymbolicLink() && st.isFile() ? file : null;
        }),
      );
      for (const res of statResults) {
        if (res.status === "fulfilled" && res.value !== null) {
          regularFiles.push(res.value);
        }
      }
    }

    // Sort newest first; lexicographical works for ISO timestamps in filename
    regularFiles.sort((a, b) => b.localeCompare(a));

    const total = regularFiles.length;
    const targetFiles = regularFiles.slice(offset, offset + limit);

    const readResults = await mapSettledBounded(
      targetFiles,
      BACKUP_IO_CONCURRENCY,
      async (file) => ({
        file,
        parsed: await readSnapshotFile(snapshotDir, file),
      }),
    );

    const snapshots: SnapshotMetadata[] = [];
    for (const res of readResults) {
      if (res.status === "fulfilled" && res.value.parsed) {
        snapshots.push({
          ...res.value.parsed.metadata,
          filename: res.value.file,
        });
      }
    }

    return { snapshots, total };
  } catch (err: unknown) {
    if (getErrnoCode(err) === "ENOENT") {
      return { snapshots: [], total: 0 };
    }
    const msg = redactString(err instanceof Error ? err.message : String(err));
    logger.warning(`Failed to list backup snapshots: ${msg}`, {
      module: "AUDIT",
    });
    throw err;
  }
}
