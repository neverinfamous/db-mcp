/**
 * Constraint Analysis Helpers
 *
 * Input coercion (swapped `table`-as-`checks`), virtual/shadow table filtering,
 * and batched foreign key / index column metadata loaders for `sqlite_constraint_analysis`.
 */

import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import { stripSqlComments } from "../../../../sqlite-helpers.js";
import { extractVirtualTableModule } from "../../virtual/helpers.js";
import { isPartialIndexSql } from "../diagnostics/helpers.js";
import { quoteSingleIdentifier } from "../../../../../utils/identifiers.js";
import { rowString, rowStringOrNull } from "../../../../../utils/row-accessors.js";

export type ConstraintCheckType =
  | "missing_pk"
  | "missing_not_null"
  | "unindexed_fk"
  | "missing_fk";

const VALID_CHECKS = new Set<string>([
  "missing_pk",
  "missing_not_null",
  "unindexed_fk",
  "missing_fk",
]);

function unquoteCheckItem(s: string): string {
  const raw = s
    .trim()
    .replace(/^["'`]|["'`]$/g, "")
    .trim()
    .toLowerCase();
  const underscored = raw.replace(/-/g, "_");
  return VALID_CHECKS.has(underscored) ? underscored : raw;
}

/**
 * Coerce a `table` argument that actually contains constraint check names
 * (e.g., `"missing_pk,unindexed_fk"` or `'["missing_pk"]'`) into `checks`.
 */
export function coerceSwappedTableChecks(
  rawTable: string,
  existingChecks: ConstraintCheckType[] | undefined,
): { coerced: true; checks: ConstraintCheckType[] | undefined } | { coerced: false } {
  let candidateParts: string[] = [];
  const rawTrimmed = rawTable.trim();
  if (rawTrimmed.startsWith("[") && rawTrimmed.endsWith("]")) {
    try {
      const parsed: unknown = JSON.parse(rawTrimmed);
      if (Array.isArray(parsed)) {
        candidateParts = parsed
          .filter((item): item is string => typeof item === "string")
          .map(unquoteCheckItem)
          .filter((s) => s.length > 0);
      }
    } catch {
      // Fall through to comma-split
    }
  }
  if (candidateParts.length === 0) {
    candidateParts = rawTrimmed
      .split(",")
      .map(unquoteCheckItem)
      .filter((s) => s.length > 0);
  }
  if (
    candidateParts.length > 0 &&
    candidateParts.every((p) => VALID_CHECKS.has(p) || p === "all" || p === "*")
  ) {
    const nonWildcardParts = candidateParts.filter(
      (p): p is ConstraintCheckType =>
        p !== "all" && p !== "*" && VALID_CHECKS.has(p),
    );
    return {
      coerced: true,
      checks:
        existingChecks === undefined && nonWildcardParts.length > 0
          ? nonWildcardParts
          : existingChecks,
    };
  }
  return { coerced: false };
}

/**
 * Collect virtual table names and FTS/R-Tree shadow table names in the main schema.
 */
export async function loadConstraintVirtualAndShadowTables(
  adapter: SqliteAdapter,
): Promise<{ virtualTableNames: Set<string>; shadowTables: Set<string> }> {
  const shadowTables = new Set<string>();
  const virtualTableNames = new Set<string>();
  try {
    const sqlQuery = `SELECT name, sql FROM sqlite_master WHERE type='table'`;
    const sqlResult = await adapter.executeReadQuery(sqlQuery);
    for (const r of sqlResult.rows ?? []) {
      const sql = rowStringOrNull(r, "sql");
      if (sql && /^\s*CREATE\s+VIRTUAL\s+TABLE\b/i.test(stripSqlComments(sql))) {
        const v = rowString(r, "name");
        virtualTableNames.add(v);
        const moduleName = extractVirtualTableModule(sql).toLowerCase();
        if (moduleName.startsWith("fts")) {
          shadowTables.add(`${v}_data`);
          shadowTables.add(`${v}_idx`);
          shadowTables.add(`${v}_content`);
          shadowTables.add(`${v}_docsize`);
          shadowTables.add(`${v}_config`);
          shadowTables.add(`${v}_segments`);
          shadowTables.add(`${v}_segdir`);
          shadowTables.add(`${v}_stat`);
        } else if (
          moduleName === "rtree" ||
          moduleName === "rtree_i32" ||
          moduleName === "geopoly"
        ) {
          shadowTables.add(`${v}_node`);
          shadowTables.add(`${v}_parent`);
          shadowTables.add(`${v}_rowid`);
        }
      }
    }
  } catch {
    // Ignore
  }
  return { virtualTableNames, shadowTables };
}

/**
 * Fetch foreign key lists for all user tables in a single batched query (with per-table fallback).
 */
export async function loadBatchedForeignKeys(
  adapter: SqliteAdapter,
  tables: string[],
): Promise<Map<string, Record<string, unknown>[]>> {
  const fkMap = new Map<string, Record<string, unknown>[]>();
  try {
    const allFksResult = await adapter.executeReadQuery(
      `WITH user_tables AS (
         SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_mcp\\_%' ESCAPE '\\'
       )
       SELECT t.name as tableName, f.id as fkId, f."table" as referencedTable, f."from" as fromCol, f.seq as seq, f.on_delete as onDelete, f.on_update as onUpdate 
       FROM user_tables t 
       JOIN pragma_foreign_key_list(t.name, 'main') f
       ORDER BY t.name, f.id, f.seq`,
    );
    for (const row of allFksResult.rows ?? []) {
      const tKey = rowString(row, "tableName").toLowerCase();
      if (!fkMap.has(tKey)) fkMap.set(tKey, []);
      const arr = fkMap.get(tKey);
      if (arr) {
        arr.push({
          id: Number(row["fkId"] ?? 0),
          table: row["referencedTable"],
          from: row["fromCol"],
          seq: Number(row["seq"] ?? 0),
          on_delete: row["onDelete"],
          on_update: row["onUpdate"],
        });
      }
    }
  } catch {
    await Promise.all(
      tables.map(async (tName) => {
        try {
          const fkResult = await adapter.executeReadQuery(
            `PRAGMA main.foreign_key_list(${quoteSingleIdentifier(tName)})`,
          );
          fkMap.set(tName.toLowerCase(), fkResult.rows ?? []);
        } catch {
          // Ignore individual table errors
        }
      }),
    );
  }
  return fkMap;
}

async function loadFallbackTableIndexColumns(
  adapter: SqliteAdapter,
  tableIndexCols: Map<string, (string | null)[][]>,
): Promise<void> {
  try {
    const idxListResult = await adapter.executeReadQuery(
      `SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND tbl_name NOT LIKE '\\_mcp\\_%' ESCAPE '\\'`,
    );
    const nonPartialRows = (idxListResult.rows ?? []).filter(
      (idxRow) => !isPartialIndexSql(rowStringOrNull(idxRow, "sql")),
    );
    const loadedEntries = await Promise.all(
      nonPartialRows.map(async (idxRow) => {
        const idxName = rowString(idxRow, "name");
        const tKey = rowString(idxRow, "tbl_name").toLowerCase();
        try {
          const infoRes = await adapter.executeReadQuery(
            `PRAGMA main.index_info(${quoteSingleIdentifier(idxName)})`,
          );
          const cols = (infoRes.rows ?? []).map((r) => {
            const c = rowStringOrNull(r, "name");
            return c ? c.toLowerCase() : null;
          });
          return { tKey, cols };
        } catch {
          return null;
        }
      }),
    );
    for (const entry of loadedEntries) {
      if (entry === null) continue;
      let list = tableIndexCols.get(entry.tKey);
      if (!list) {
        list = [];
        tableIndexCols.set(entry.tKey, list);
      }
      list.push(entry.cols);
    }
  } catch {
    // Ignore
  }
}

/**
 * Fetch all indexed column sequences (including auto-indexes for UNIQUE constraints, excluding partial indexes).
 */
export async function loadBatchedTableIndexColumns(
  adapter: SqliteAdapter,
): Promise<Map<string, (string | null)[][]>> {
  const tableIndexCols = new Map<string, (string | null)[][]>();
  try {
    const idxColsResult = await adapter.executeReadQuery(
      `SELECT m.name as indexName, m.tbl_name as tableName, m.sql as indexSql, p.name as columnName, p.seqno as seqno
       FROM sqlite_master m
       JOIN pragma_index_info(m.name, 'main') p
       WHERE m.type = 'index' AND m.tbl_name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND m.tbl_name NOT LIKE '\\_mcp\\_%' ESCAPE '\\'
       ORDER BY m.name, p.seqno`,
    );
    const byIndex = new Map<
      string,
      { tableKey: string; cols: (string | null)[] }
    >();
    for (const row of idxColsResult.rows ?? []) {
      const indexSql = rowStringOrNull(row, "indexSql");
      if (isPartialIndexSql(indexSql)) continue;
      const idxName = rowString(row, "indexName");
      const tKey = rowString(row, "tableName").toLowerCase();
      const cName = rowStringOrNull(row, "columnName");
      let entry = byIndex.get(idxName);
      if (!entry) {
        entry = { tableKey: tKey, cols: [] };
        byIndex.set(idxName, entry);
      }
      entry.cols.push(cName ? cName.toLowerCase() : null);
    }
    for (const { tableKey, cols } of byIndex.values()) {
      let list = tableIndexCols.get(tableKey);
      if (!list) {
        list = [];
        tableIndexCols.set(tableKey, list);
      }
      list.push(cols);
    }
  } catch {
    await loadFallbackTableIndexColumns(adapter, tableIndexCols);
  }
  return tableIndexCols;
}
