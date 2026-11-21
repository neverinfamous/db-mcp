/**
 * JSON Aggregation Implicit Rowid Helpers
 *
 * Shared helpers to project SQLite implicit rowid aliases (`rowid`, `_rowid_`,
 * `oid`) before `SELECT *` only when not already shadowed by declared columns.
 */

import { unquoteIdentifier } from "../../../../utils/index.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";

/** Collect implicit rowid alias names referenced in target columns/expressions. */
export function collectRowidCols(
  allowExpressions: boolean,
  cols: (string | undefined)[],
  existingColumns?: ReadonlySet<string>,
): string[] {
  const rowidCols = new Set<string>();
  for (const col of cols) {
    if (col === undefined) continue;
    if (allowExpressions) {
      const stripped = col
        .replace(/'(?:[^']|'')*'/g, "")
        .replace(/"((?:[^"]|"")*)"/g, (_full, inner: string) => {
          const unescaped = inner.replace(/""/g, '"').toLowerCase();
          return unescaped === "rowid" ||
            unescaped === "_rowid_" ||
            unescaped === "oid"
            ? ` ${unescaped} `
            : " ";
        });
      if (/\browid\b/i.test(stripped)) rowidCols.add("rowid");
      if (/\b_rowid_\b/i.test(stripped)) rowidCols.add("_rowid_");
      if (/\boid\b/i.test(stripped)) rowidCols.add("oid");
    } else {
      const unquoted = unquoteIdentifier(col).toLowerCase();
      if (
        unquoted === "rowid" ||
        unquoted === "_rowid_" ||
        unquoted === "oid"
      ) {
        rowidCols.add(unquoted);
      }
    }
  }
  if (existingColumns !== undefined) {
    for (const existing of existingColumns) {
      rowidCols.delete(existing.toLowerCase());
    }
  }
  return [...rowidCols];
}

/**
 * [INTENT] Only project SQLite implicit rowid aliases (`rowid`, `_rowid_`, `oid`)
 * before `SELECT *` when not already shadowed by visible table/view columns.
 */
export async function resolveUnshadowedImplicitRowidCols(
  adapter: SqliteAdapter,
  resolvedTarget: { table: string; schema: string },
  allowExpressions: boolean,
  cols: (string | undefined)[],
): Promise<string[]> {
  const candidates = collectRowidCols(allowExpressions, cols);
  if (candidates.length === 0) return candidates;
  try {
    const xinfoRes = await adapter.executeReadQuery(
      "SELECT name, hidden FROM pragma_table_xinfo(?, ?)",
      [resolvedTarget.table, resolvedTarget.schema || "main"],
    );
    const existingColumns = new Set<string>();
    for (const row of xinfoRes.rows ?? []) {
      if (Number(row["hidden"] ?? 0) !== 1 && typeof row["name"] === "string") {
        existingColumns.add(row["name"].toLowerCase());
      }
    }
    return collectRowidCols(allowExpressions, cols, existingColumns);
  } catch {
    return candidates;
  }
}
