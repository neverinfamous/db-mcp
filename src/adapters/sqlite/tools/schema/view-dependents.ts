/**
 * Dependent-view detection for sqlite_drop_view.
 *
 * SQLite happily drops a view that other views still SELECT from, leaving
 * those dependents broken. A broken view later makes unrelated DDL such as
 * `ALTER TABLE ... RENAME` fail with SCHEMA_CORRUPTION, so after a drop we
 * probe every view whose definition mentions the dropped name and report
 * the ones that no longer resolve.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { quoteSingleIdentifier } from "../../../../utils/identifiers.js";
import { getMasterTableForSchema } from "./view-helpers.js";

/**
 * Snapshot candidate dependents (views whose SQL mentions `viewName`).
 * Must be called BEFORE the drop so the lookup is cheap and exact-scoped.
 */
export async function findDependentViewCandidates(
  adapter: SqliteAdapter,
  dbNames: readonly string[],
  droppedSchema: string | null,
  viewName: string,
): Promise<{ schema: string; name: string }[]> {
  const candidates: { schema: string; name: string }[] = [];
  const needle = viewName.toLowerCase();
  for (const dbName of dbNames) {
    try {
      const res = await adapter.executeQuery(
        `SELECT name, sql FROM ${getMasterTableForSchema(dbName)} WHERE type = 'view'`,
        [],
      );
      for (const row of res.rows ?? []) {
        const name = typeof row["name"] === "string" ? row["name"] : "";
        const sql = typeof row["sql"] === "string" ? row["sql"] : "";
        if (name.length === 0 || !sql.toLowerCase().includes(needle)) continue;
        const isSelf =
          name.toLowerCase() === needle &&
          (droppedSchema === null ||
            dbName.toLowerCase() === droppedSchema.toLowerCase());
        if (!isSelf) candidates.push({ schema: dbName, name });
      }
    } catch {
      // Unreadable schema (e.g. detached mid-flight) — skip silently.
    }
  }
  return candidates;
}

/**
 * Probe candidate views after the drop; return qualified names of the ones
 * that no longer resolve.
 */
export async function probeBrokenViews(
  adapter: SqliteAdapter,
  candidates: readonly { schema: string; name: string }[],
): Promise<string[]> {
  const broken: string[] = [];
  for (const c of candidates) {
    try {
      await adapter.executeQuery(
        `SELECT * FROM ${quoteSingleIdentifier(c.schema)}.${quoteSingleIdentifier(c.name)} LIMIT 0`,
        [],
      );
    } catch {
      broken.push(
        c.schema.toLowerCase() === "main" ? c.name : `${c.schema}.${c.name}`,
      );
    }
  }
  return broken;
}
