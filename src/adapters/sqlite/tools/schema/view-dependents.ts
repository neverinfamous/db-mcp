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

interface ViewMentionMatcher {
  readonly variants: readonly string[];
  readonly tokenRegex: RegExp | null;
}

function buildViewMentionMatcher(needle: string): ViewMentionMatcher {
  const variants = Array.from(
    new Set<string>([
      needle,
      needle.replace(/"/g, '""'),
      needle.replace(/'/g, "''"),
      needle.replace(/`/g, "``"),
    ]),
  );
  const tokenRegex = /^[a-z0-9_]+$/i.test(needle)
    ? new RegExp(
        `(?<![a-z0-9_])${needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z0-9_])`,
        "i",
      )
    : null;
  return { variants, tokenRegex };
}

function mentionsViewInSelectBody(
  sql: string,
  matcher: ViewMentionMatcher,
): boolean {
  const selectBody = extractViewSelectBody(sql).toLowerCase();
  let found = false;
  for (const v of matcher.variants) {
    if (selectBody.includes(v)) {
      found = true;
      break;
    }
  }
  if (!found) return false;
  return matcher.tokenRegex !== null ? matcher.tokenRegex.test(selectBody) : true;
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
  const needle = viewName.toLowerCase();
  const matcher = buildViewMentionMatcher(needle);
  const perDbMatches = await Promise.all(
    dbNames.map(async (dbName): Promise<{ schema: string; name: string }[]> => {
      try {
        const res = await adapter.executeQuery(
          `SELECT name, sql FROM ${getMasterTableForSchema(dbName)} WHERE type = 'view'`,
          [],
        );
        const matches: { schema: string; name: string }[] = [];
        for (const row of res.rows ?? []) {
          const name = typeof row["name"] === "string" ? row["name"] : "";
          const sql = typeof row["sql"] === "string" ? row["sql"] : "";
          if (name.length === 0 || !mentionsViewInSelectBody(sql, matcher)) {
            continue;
          }
          const isSelf =
            name.toLowerCase() === needle &&
            (droppedSchema === null ||
              dbName.toLowerCase() === droppedSchema.toLowerCase());
          if (!isSelf) {
            matches.push({ schema: dbName, name });
          }
        }
        return matches;
      } catch {
        // Unreadable schema (e.g. detached mid-flight) — skip silently.
        return [];
      }
    }),
  );

  const potential = perDbMatches.flat();
  const checked = await Promise.all(
    potential.map(async (cand) => {
      try {
        await adapter.executeQuery(
          `SELECT * FROM ${quoteSingleIdentifier(cand.schema)}.${quoteSingleIdentifier(cand.name)} LIMIT 0`,
          [],
        );
        return cand;
      } catch {
        // Already broken before this drop — not broken by this drop.
        return null;
      }
    }),
  );
  return checked.filter((c): c is { schema: string; name: string } => c !== null);
}

/**
 * Probe candidate views after the drop; return qualified names of the ones
 * that no longer resolve.
 */
export async function probeBrokenViews(
  adapter: SqliteAdapter,
  candidates: readonly { schema: string; name: string }[],
): Promise<string[]> {
  const results = await Promise.all(
    candidates.map(async (c): Promise<string | null> => {
      try {
        await adapter.executeQuery(
          `SELECT * FROM ${quoteSingleIdentifier(c.schema)}.${quoteSingleIdentifier(c.name)} LIMIT 0`,
          [],
        );
        return null;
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
        return c.schema.toLowerCase() === "main"
          ? formattedName
          : `${formattedSchema}.${formattedName}`;
      }
    }),
  );
  return results.filter((name): name is string => name !== null);
}
