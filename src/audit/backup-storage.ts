import { readFile, readdir, mkdir, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import type { BackupConfig, SnapshotMetadata, SnapshotContent } from "./types.js";

const SNAPSHOT_EXT = ".snapshot.json.gz";
const SNAPSHOT_EXT_LEGACY = ".snapshot.json";

export async function ensureDirectory(snapshotDir: string): Promise<void> {

        try {
          await mkdir(snapshotDir, { recursive: true });
        } catch {
          // Intentional
        }
      
}

export async function readSnapshotFile(snapshotDir: string, filename: string): Promise<SnapshotContent | null> {
    {
        const filePath = join(snapshotDir, filename);
        const raw = await readFile(filePath);

        // Gzip files start with 0x1f 0x8b magic bytes
        if (raw[0] === 0x1f && raw[1] === 0x8b) {
          const decompressed = gunzipSync(raw);
          return JSON.parse(decompressed.toString("utf-8")) as SnapshotContent;
        }

        // Legacy uncompressed JSON
        return JSON.parse(raw.toString("utf-8")) as SnapshotContent;
      }
}

export async function getSnapshotStats(snapshotDir: string): Promise<{ count: number; oldestAge?: string; totalSizeKB: number; }> {
    {
        try {
          const files = await readdir(snapshotDir);
          const snapshotFiles = files.filter(
            (f) => f.endsWith(SNAPSHOT_EXT) || f.endsWith(SNAPSHOT_EXT_LEGACY),
          );
          let totalSize = 0;
          let oldestMtime: Date | undefined;

          for (const file of snapshotFiles) {
            try {
              const stats = await stat(join(snapshotDir, file));
              totalSize += stats.size;
              if (!oldestMtime || stats.mtime < oldestMtime) {
                oldestMtime = stats.mtime;
              }
            } catch {
              // Skip
            }
          }

          return {
            count: snapshotFiles.length,
            ...(oldestMtime && { oldestAge: oldestMtime.toISOString() }),
            totalSizeKB: Math.round(totalSize / 1024),
          };
        } catch {
          // Intentional: stats gathering is best-effort — return zero counts
          return { count: 0, totalSizeKB: 0 };
        }
      }
}

export async function cleanupSnapshots(snapshotDir: string, config: BackupConfig): Promise<number> {
    {
        if (!config.enabled) return 0;

        try {
          const files = await readdir(snapshotDir);
          const snapshotFiles = files.filter(
            (f) => f.endsWith(SNAPSHOT_EXT) || f.endsWith(SNAPSHOT_EXT_LEGACY),
          );

          if (snapshotFiles.length === 0) return 0;

          // Gather file info
          const fileInfos: { name: string; mtime: Date; path: string }[] = [];
          for (const file of snapshotFiles) {
            const filePath = join(snapshotDir, file);
            try {
              const stats = await stat(filePath);
              fileInfos.push({ name: file, mtime: stats.mtime, path: filePath });
            } catch {
              // Skip inaccessible files
            }
          }

          // Sort oldest first
          fileInfos.sort((a, b) => a.mtime.getTime() - b.mtime.getTime());

          let deleted = 0;
          const now = Date.now();
          const maxAgeMs = config.maxAgeDays * 24 * 60 * 60 * 1000;

          for (const info of fileInfos) {
            const age = now - info.mtime.getTime();
            const overAge = age > maxAgeMs;
            const overCount = fileInfos.length - deleted > config.maxCount;

            if (overAge || overCount) {
              try {
                await unlink(info.path);
                deleted++;
              } catch {
                // Skip undeletable files
              }
            }
          }

          if (deleted > 0) {
            process.stderr.write(
              `[AUDIT-BACKUP] Cleaned up ${String(deleted)} snapshot(s)\n`,
            );
          }

          return deleted;
        } catch {
          // Intentional: cleanup is best-effort — don't fail on inaccessible directory
          return 0;
        }
      }
}

export async function listSnapshotFiles(snapshotDir: string, limit = 10, offset = 0): Promise<{ snapshots: SnapshotMetadata[]; total: number; }> {
    {
        try {
          await ensureDirectory(snapshotDir);
          const files = await readdir(snapshotDir);

          const snapshotFiles = files.filter(
            (f) => f.endsWith(SNAPSHOT_EXT) || f.endsWith(SNAPSHOT_EXT_LEGACY),
          );
          // Sort newest first by parsing timestamp from filename, but lexicographical works for ISO timestamps
          snapshotFiles.sort((a, b) => b.localeCompare(a));

          const total = snapshotFiles.length;
          const targetFiles = snapshotFiles.slice(offset, offset + limit);

          const snapshots: SnapshotMetadata[] = [];

          for (const file of targetFiles) {
            try {
              const parsed = await readSnapshotFile(snapshotDir, file);
              if (parsed) {
                snapshots.push({ ...parsed.metadata, filename: file });
              }
            } catch {
              // Skip corrupt snapshot files
            }
          }

          return { snapshots, total };
        } catch {
          // Intentional: listSnapshots is best-effort — return empty on error
          return { snapshots: [], total: 0 };
        }
      }
}
