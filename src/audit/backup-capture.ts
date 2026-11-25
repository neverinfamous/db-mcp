import type { SnapshotQueryAdapter } from "./backup-manager.js";
import type { BackupConfig } from "./types.js";
import { quoteSingleIdentifier } from "../utils/identifiers.js";

export async function buildDdl(objectName: string, adapter: SnapshotQueryAdapter): Promise<string> {
    {
        try {
          const result = await adapter.executeQuery(
            "SELECT sql FROM sqlite_master WHERE name = ?",
            [objectName],
          );
          if (result.rows && result.rows.length > 0) {
            const row = result.rows[0];
            if (row?.["sql"] != null) {
              const val = row["sql"];
              return typeof val === "string" ? val : "";
            }
          }
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          process.stderr.write(
            `[AUDIT-BACKUP] DDL capture failed for ${objectName}: ${msg}\n`,
          );
        }
        return `-- Object "${objectName}" does not exist or cannot be described`;
      }
}

export async function captureVolumeMetadata(tableName: string, adapter: SnapshotQueryAdapter): Promise<{ rowCount?: number; }> {
    {
        try {
          // Only attempt COUNT for tables (not indexes/views)
          const typeResult = await adapter.executeQuery(
            "SELECT type FROM sqlite_master WHERE name = ?",
            [tableName],
          );
          const objType = typeResult.rows?.[0]?.["type"];
          if (objType !== "table") return {};

          const quotedTable = quoteSingleIdentifier(tableName);
          const countResult = await adapter.executeQuery(
            `SELECT COUNT(*) as row_count FROM ${quotedTable}`,
          );
          const rawCount = countResult.rows?.[0]?.["row_count"];
          if (typeof rawCount === "number") {
            return { rowCount: rawCount };
          }
        } catch {
          // Volume metadata is best-effort — don't fail the snapshot
        }
        return {};
      }
}

export async function captureTableData(tableName: string, adapter: SnapshotQueryAdapter, config: BackupConfig): Promise<{
    data?: string;
    dataSkipped: boolean;
    dataSkippedReason?: string;
}> {
    {
        if (!config.includeData) {
          return { dataSkipped: false };
        }

        const maxDataSize =
          config.maxDataSizeBytes || 50 * 1024 * 1024;

        // Check table type first — only capture data from tables
        try {
          const typeResult = await adapter.executeQuery(
            "SELECT type FROM sqlite_master WHERE name = ?",
            [tableName],
          );
          const objType = typeResult.rows?.[0]?.["type"];
          if (objType !== "table") return { dataSkipped: false };
        } catch {
          return { dataSkipped: false };
        }

        // Estimate table size via page_count * page_size
        try {
          const pageResult = await adapter.executeQuery(
            "SELECT (SELECT page_count FROM pragma_page_count()) * (SELECT page_size FROM pragma_page_size()) as total_size",
          );
          const rawSize = pageResult.rows?.[0]?.["total_size"];
          const totalSizeBytes = typeof rawSize === "number" ? rawSize : 0;

          if (totalSizeBytes > maxDataSize) {
            const sizeMB = Math.round(totalSizeBytes / (1024 * 1024));
            const thresholdMB = Math.round(maxDataSize / (1024 * 1024));
            return {
              dataSkipped: true,
              dataSkippedReason: `Database size ~${String(sizeMB)}MB exceeds ${String(thresholdMB)}MB threshold`,
            };
          }
        } catch {
          // Size estimation failure — proceed with data capture
        }

        try {
          const quotedTable = quoteSingleIdentifier(tableName);
          const result = await adapter.executeQuery(
            `SELECT * FROM ${quotedTable} LIMIT ${String(100)}`,
          );
          if (result.rows && result.rows.length > 0) {
            const firstRow = result.rows[0];
            if (firstRow) {
              const cols = Object.keys(firstRow)
                .map((c) => quoteSingleIdentifier(c))
                .join(", ");
              const data = result.rows
                .map((row) => {
                  const vals = Object.values(row)
                    .map((v) => {
                      if (v === null) return "NULL";
                      if (typeof v === "string")
                        return `'${v.replace(/'/g, "''")}'`;
                      if (typeof v === "number" || typeof v === "boolean")
                        return String(v);
                      return `'${JSON.stringify(v).replace(/'/g, "''")}'`;
                })
                .join(", ");
                  return `INSERT INTO ${quotedTable} (${cols}) VALUES (${vals});`;
                })
                .join("\n");
              return { data, dataSkipped: false };
            }
          }
        } catch {
          // Data capture is best-effort
        }

        return { dataSkipped: false };
      }
}
