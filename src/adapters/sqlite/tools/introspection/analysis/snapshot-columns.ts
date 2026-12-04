/**
 * Schema Snapshot Virtual-Table & Column Loading Helpers
 */

import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import { stripSqlComments } from "../../../../sqlite-helpers.js";
import { extractVirtualTableModule } from "../../virtual/helpers.js";
import { quoteSingleIdentifier } from "../../../../../utils/index.js";
import { rowNumber, rowString } from "../../../../../utils/row-accessors.js";

function chunkItems<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

export async function loadSnapshotVirtualAndShadowTables(
  adapter: SqliteAdapter,
): Promise<{ virtualTableNames: Set<string>; shadowTables: Set<string> }> {
  const shadowTables = new Set<string>();
  const virtualTableNames = new Set<string>();
  try {
    const sqlResult = await adapter.executeReadQuery(
      `SELECT name, sql FROM sqlite_master WHERE type='table' AND sql LIKE '%VIRTUAL%'`,
    );
    for (const r of sqlResult.rows ?? []) {
      const sql = rowString(r, "sql");
      const cleanedSql = sql ? stripSqlComments(sql) : "";
      if (!cleanedSql || !/^\s*CREATE\s+VIRTUAL\s+TABLE\b/i.test(cleanedSql)) {
        continue;
      }
      const v = rowString(r, "name");
      virtualTableNames.add(v);
      const moduleName = extractVirtualTableModule(cleanedSql).toLowerCase();
      if (moduleName.startsWith("fts")) {
        for (const s of [
          "_data",
          "_idx",
          "_content",
          "_docsize",
          "_config",
          "_segments",
          "_segdir",
          "_stat",
        ]) {
          shadowTables.add(`${v}${s}`);
        }
      } else if (
        moduleName === "rtree" ||
        moduleName === "rtree_i32" ||
        moduleName === "geopoly"
      ) {
        for (const s of ["_node", "_parent", "_rowid"]) {
          shadowTables.add(`${v}${s}`);
        }
      }
    }
  } catch {
    // Ignore
  }
  return { virtualTableNames, shadowTables };
}

export async function fetchSafeTableColumns(
  adapter: SqliteAdapter,
  safeTables: string[],
  columnsByTable: Map<string, Record<string, unknown>[]>,
): Promise<void> {
  try {
    const batches = chunkItems(safeTables, 50);
    await batches.reduce<Promise<void>>(async (prev, batch) => {
      await prev;
      const placeholders = batch.map(() => "?").join(",");
      const query = `
        SELECT m.name as tableName, p.* 
        FROM sqlite_master m
        LEFT JOIN pragma_table_xinfo(m.name, 'main') p ON p.hidden != 1
        WHERE m.type = 'table' AND m.name IN (${placeholders})
        ORDER BY m.name, p.cid
      `;
      const batchResult = await adapter.executeReadQuery(query, batch);
      for (const t of batch) columnsByTable.set(t, []);
      for (const row of batchResult.rows ?? []) {
        const tName = rowString(row, "tableName");
        if (
          row["name"] !== null &&
          row["name"] !== undefined &&
          rowNumber(row, "hidden") !== 1
        ) {
          const existing = columnsByTable.get(tName) ?? [];
          existing.push(row);
          columnsByTable.set(tName, existing);
        }
      }
    }, Promise.resolve());
  } catch {
    // If batch fails, individual fallback will handle remaining tables
  }
}

async function fetchFallbackBatchColumns(
  adapter: SqliteAdapter,
  batch: string[],
  virtualTableNames: Set<string>,
  columnsByTable: Map<string, Record<string, unknown>[]>,
): Promise<void> {
  await Promise.all(
    batch.map(async (tableName) => {
      try {
        const isVirt = virtualTableNames.has(tableName);
        const pragmaName = isVirt ? "table_info" : "table_xinfo";
        const colResult = await adapter.executeReadQuery(
          `PRAGMA main.${pragmaName}(${quoteSingleIdentifier(tableName)})`,
        );
        const rows = isVirt
          ? (colResult.rows ?? [])
          : (colResult.rows ?? []).filter((r) => rowNumber(r, "hidden") !== 1);
        columnsByTable.set(tableName, rows);
      } catch {
        columnsByTable.set(tableName, []);
      }
    }),
  );
}

export async function fetchMissingTableColumns(
  adapter: SqliteAdapter,
  missingTables: string[],
  virtualTableNames: Set<string>,
  columnsByTable: Map<string, Record<string, unknown>[]>,
): Promise<void> {
  const batches = chunkItems(missingTables, 10);
  await batches.reduce<Promise<void>>(async (prev, batch) => {
    await prev;
    const placeholders = batch.map(() => "?").join(",");
    try {
      const vBatchedResult = await adapter.executeReadQuery(
        `SELECT 
           m.name as tableName, 
           p.*
         FROM sqlite_master m
         JOIN pragma_table_info(m.name, 'main') p
         WHERE m.type = 'table' AND m.name IN (${placeholders})
         ORDER BY m.name, p.cid`,
        batch,
      );
      for (const row of vBatchedResult.rows ?? []) {
        const tName = rowString(row, "tableName");
        let existing = columnsByTable.get(tName);
        if (!existing) {
          existing = [];
          columnsByTable.set(tName, existing);
        }
        existing.push(row);
      }
      for (const tName of batch) {
        if (!columnsByTable.has(tName)) columnsByTable.set(tName, []);
      }
    } catch {
      await fetchFallbackBatchColumns(
        adapter,
        batch,
        virtualTableNames,
        columnsByTable,
      );
    }
  }, Promise.resolve());
}
