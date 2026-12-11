import { isUint8Array } from "node:util/types";
import type { SnapshotQueryAdapter } from "./backup-manager.js";
import type { BackupConfig } from "./types.js";
import { quoteSingleIdentifier } from "../utils/identifiers.js";
import { redactString } from "../utils/redaction.js";
import { sanitizeMessage } from "../utils/logger/context-sanitizer.js";

function sanitizeStderrLabel(name: string): string {
  return sanitizeMessage(redactString(name));
}

function formatSqlValue(v: unknown): string {
  if (v === null || v === undefined) return "NULL";
  if (isUint8Array(v)) {
    return `X'${Buffer.from(v).toString("hex")}'`;
  }
  if (typeof v === "string") {
    return `'${v.replace(/'/g, "''")}'`;
  }
  if (typeof v === "bigint") {
    return v.toString();
  }
  if (typeof v === "number") {
    return Number.isFinite(v) ? String(v) : "NULL";
  }
  if (typeof v === "boolean") {
    return String(v);
  }
  const serialized = JSON.stringify(v);
  return typeof serialized === "string"
    ? `'${serialized.replace(/'/g, "''")}'`
    : "NULL";
}

export interface CapturedDdl {
  ddl: string;
  objectType?: string | undefined;
}

export type SnapshotObjectType = "table" | "view" | "index";

export async function buildDdl(
  objectName: string,
  adapter: SnapshotQueryAdapter,
  expectedType?: SnapshotObjectType,
): Promise<CapturedDdl> {
  try {
    const result = expectedType
      ? await adapter.executeQuery(
          "SELECT type, sql FROM sqlite_master WHERE name = ? AND type = ? LIMIT 1",
          [objectName, expectedType],
        )
      : await adapter.executeQuery(
          "SELECT type, sql FROM sqlite_master WHERE name = ? AND type IN ('table', 'view', 'index') ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'view' THEN 1 ELSE 2 END LIMIT 1",
          [objectName],
        );
    if (result.rows && result.rows.length > 0) {
      const row = result.rows[0];
      const objectType =
        typeof row?.["type"] === "string" ? row["type"] : undefined;
      if (row?.["sql"] != null) {
        const val = row["sql"];
        return {
          ddl: typeof val === "string" ? val : "",
          objectType,
        };
      }
      if (objectType !== undefined) {
        return { ddl: "", objectType };
      }
    }
  } catch (e) {
    const msg = sanitizeMessage(
      redactString(e instanceof Error ? e.message : String(e)),
    );
    process.stderr.write(
      `[AUDIT-BACKUP] DDL capture failed for ${sanitizeStderrLabel(objectName)}: ${msg}\n`,
    );
  }
  const safeName = sanitizeStderrLabel(objectName);
  return {
    ddl: `-- Object "${safeName}" does not exist or cannot be described`,
  };
}

export async function captureVolumeMetadata(
  tableName: string,
  adapter: SnapshotQueryAdapter,
  knownObjectType?: string,
): Promise<{ rowCount?: number }> {
  try {
    let objType: unknown = knownObjectType;
    if (objType === undefined) {
      // Only attempt COUNT for tables (not indexes/views/triggers)
      const typeResult = await adapter.executeQuery(
        "SELECT type FROM sqlite_master WHERE name = ? AND type = 'table' LIMIT 1",
        [tableName],
      );
      objType = typeResult.rows?.[0]?.["type"];
    }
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

export async function captureTableData(
  tableName: string,
  adapter: SnapshotQueryAdapter,
  config: BackupConfig,
  knownObjectType?: string,
): Promise<{
  data?: string;
  dataSkipped: boolean;
  dataSkippedReason?: string;
}> {
  if (!config.includeData) {
    return { dataSkipped: false };
  }

  const maxDataSize = config.maxDataSizeBytes || 50 * 1024 * 1024;

  // Check table type first — only capture data from tables
  if (knownObjectType !== undefined) {
    if (knownObjectType !== "table") return { dataSkipped: false };
  } else {
    try {
      const typeResult = await adapter.executeQuery(
        "SELECT type FROM sqlite_master WHERE name = ? AND type = 'table' LIMIT 1",
        [tableName],
      );
      const objType = typeResult.rows?.[0]?.["type"];
      if (objType !== "table") return { dataSkipped: false };
    } catch {
      return { dataSkipped: false };
    }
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
        const colKeys = Object.keys(firstRow);
        const cols = colKeys.map((c) => quoteSingleIdentifier(c)).join(", ");
        const data = result.rows
          .map((row) => {
            const vals = colKeys
              .map((col) => formatSqlValue(row[col]))
              .join(", ");
            return `INSERT INTO ${quotedTable} (${cols}) VALUES (${vals});`;
          })
          .join("\n");
        return { data, dataSkipped: false };
      }
    }
  } catch (err: unknown) {
    const msg = sanitizeMessage(
      redactString(err instanceof Error ? err.message : String(err)),
    );
    process.stderr.write(
      `[AUDIT-BACKUP] Data capture failed for ${sanitizeStderrLabel(tableName)}: ${msg}\n`,
    );
    return {
      dataSkipped: true,
      dataSkippedReason: `Data capture failed: ${msg}`,
    };
  }

  return { dataSkipped: false };
}
