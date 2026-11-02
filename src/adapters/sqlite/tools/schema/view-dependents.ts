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
import {
  needsQuoting,
  quoteSingleIdentifier,
} from "../../../../utils/identifiers.js";
import { getMasterTableForSchema } from "./view-helpers.js";

function extractViewSelectBody(sql: string): string {
  let quote: string | null = null;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i] ?? "";
    const nextCh = sql[i + 1] ?? "";
    if (quote !== null) {
      if ((quote === "[" && ch === "]") || (quote !== "[" && ch === quote)) {
        if (quote !== "[" && nextCh === quote) {
          i++;
        } else {
          quote = null;
        }
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
      quote = ch;
      continue;
    }
    if (ch === "-" && nextCh === "-") {
      while (i < sql.length && sql[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && nextCh === "*") {
      i += 2;
      while (i < sql.length && !(sql[i] === "*" && sql[i + 1] === "/")) i++;
      i++;
      continue;
    }
    if ((ch === "a" || ch === "A") && (nextCh === "s" || nextCh === "S")) {
      const prev = i > 0 ? (sql[i - 1] ?? "") : " ";
      const next = sql[i + 2] ?? " ";
      if (!/[a-z0-9_]/i.test(prev) && !/[a-z0-9_]/i.test(next)) {
        return sql.slice(i + 2);
      }
    }
  }
  return sql;
}

function mentionsViewInSelectBody(sql: string, needle: string): boolean {
  const selectBody = extractViewSelectBody(sql).toLowerCase();
  const variants = new Set<string>([
    needle,
    needle.replace(/"/g, '""'),
    needle.replace(/'/g, "''"),
    needle.replace(/`/g, "``"),
  ]);
  let found = false;
  for (const v of variants) {
    if (selectBody.includes(v)) {
      found = true;
      break;
    }
  }
  if (!found) return false;
  if (/^[a-z0-9_]+$/i.test(needle)) {
    const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const tokenRegex = new RegExp(`(?<![a-z0-9_])${escaped}(?![a-z0-9_])`, "i");
    return tokenRegex.test(selectBody);
  }
  return true;
}

/**
 * Snapshot candidate dependents (views whose SQL mentions `viewName` and
 * that currently resolve before the drop).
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
        if (name.length === 0 || !mentionsViewInSelectBody(sql, needle)) {
          continue;
        }
        const isSelf =
          name.toLowerCase() === needle &&
          (droppedSchema === null ||
            dbName.toLowerCase() === droppedSchema.toLowerCase());
        if (isSelf) continue;
        try {
          await adapter.executeQuery(
            `SELECT * FROM ${quoteSingleIdentifier(dbName)}.${quoteSingleIdentifier(name)} LIMIT 0`,
            [],
          );
          candidates.push({ schema: dbName, name });
        } catch {
          // Already broken before this drop — not broken by this drop.
        }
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
      const formattedSchema =
        c.schema.length > 0 &&
        c.schema.toLowerCase() !== "temp" &&
        (c.schema.includes(".") || needsQuoting(c.schema))
          ? quoteSingleIdentifier(c.schema)
          : c.schema;
      const formattedName =
        c.name.includes(".") || needsQuoting(c.name)
          ? quoteSingleIdentifier(c.name)
          : c.name;
      broken.push(
        c.schema.toLowerCase() === "main"
          ? formattedName
          : `${formattedSchema}.${formattedName}`,
      );
    }
  }
  return broken;
}
