/**
 * View Definition Helpers
 *
 * SQL comment stripping and eager validation of freshly created views.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { extractPseudoRowReferences } from "./trigger-reference-validation.js";

/**
 * Strip `--` and `/* *\/` comments from a view definition while preserving
 * string literals and quoted identifiers.
 */
export function stripSqlComments(sql: string): string {
  let out = "";
  let inStr = false;
  let strClose = "";
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i] ?? "";
    const next = sql[i + 1] ?? "";
    if (inStr) {
      out += c;
      if (c === strClose) {
        if (strClose !== "]" && next === strClose) {
          out += next;
          i++;
        } else {
          inStr = false;
        }
      }
      continue;
    }
    if (c === "'" || c === '"' || c === "`" || c === "[") {
      inStr = true;
      strClose = c === "[" ? "]" : c;
      out += c;
      continue;
    }
    if (c === "-" && next === "-") {
      while (i < sql.length && sql[i] !== "\n") i++;
      out += "\n";
      continue;
    }
    if (c === "/" && next === "*") {
      i += 2;
      while (i < sql.length && !(sql[i] === "*" && sql[i + 1] === "/")) i++;
      if (i >= sql.length) {
        throw new ValidationError(
          "Unclosed block comment in view definition",
          "VALIDATION_ERROR",
        );
      }
      i++;
      out += " ";
      continue;
    }
    out += c;
  }
  return out.trim();
}

/**
 * SQLite resolves view bodies lazily, so `CREATE VIEW` succeeds even when the
 * SELECT references missing tables, columns, or functions. Such a broken view
 * later poisons unrelated DDL (e.g. ALTER TABLE fails with schema errors).
 *
 * Prepare a zero-row read of the freshly created view to force resolution.
 * Returns a structured `INVALID_VIEW_DEFINITION` error when it fails, or
 * `null` when the view resolves cleanly.
 */
export async function checkViewResolves(
  adapter: SqliteAdapter,
  qualifiedView: string,
): Promise<ValidationError | null> {
  try {
    await adapter.executeQuery(`SELECT * FROM ${qualifiedView} LIMIT 0`);
    return null;
  } catch (error: unknown) {
    const raw = error instanceof Error ? error.message : String(error);
    const detail = raw.replace(/^(?:(?:read|write)\s+)?query failed:\s*/i, "");
    return new ValidationError(
      `Invalid view definition: ${detail}`,
      "INVALID_VIEW_DEFINITION",
      {
        suggestion:
          "The SELECT references a table, column, or function that does not exist. Fix the query and retry; no view was created and any replaced view was restored.",
        details: { sqliteError: detail },
      },
    );
  }
}

/** A trigger captured before `DROP VIEW` so it can be restored on the replacement view. */
export interface TriggerBackup {
  name: string;
  sql: string;
}

/** Map `SELECT name, sql FROM sqlite_master` rows to trigger backups, skipping empty SQL. */
export function toTriggerBackups(
  rows: readonly Record<string, unknown>[],
): TriggerBackup[] {
  const backups: TriggerBackup[] = [];
  for (const row of rows) {
    const sql = row["sql"];
    if (typeof sql !== "string" || sql.trim() === "") continue;
    const name = row["name"];
    backups.push({ name: typeof name === "string" ? name : "", sql });
  }
  return backups;
}

/** Implicit rowid aliases are not checked (SQLite reports them on its own). */
const ROWID_ALIASES = new Set(["rowid", "oid", "_rowid_"]);

/**
 * Validate the NEW/OLD column references of triggers that are about to be
 * restored onto a replaced view. Returns an `INVALID_TRIGGER_REFERENCE`
 * ValidationError naming the first trigger that references a column missing
 * from the new view, or `null` when all references resolve. Fails open
 * (returns `null`) if the view's columns cannot be read.
 */
export async function findStaleViewTriggerReference(
  adapter: SqliteAdapter,
  viewSchema: string,
  viewName: string,
  triggers: readonly TriggerBackup[],
): Promise<ValidationError | null> {
  let columns: Set<string>;
  try {
    const result = await adapter.executeReadQuery(
      "SELECT name FROM pragma_table_xinfo(?, ?)",
      [viewName, viewSchema],
    );
    columns = new Set(
      (result.rows ?? [])
        .map((r) => r["name"])
        .filter((n): n is string => typeof n === "string")
        .map((n) => n.toLowerCase()),
    );
  } catch {
    return null;
  }
  if (columns.size === 0) return null;

  for (const trigger of triggers) {
    for (const ref of extractPseudoRowReferences(trigger.sql)) {
      const lower = ref.column.toLowerCase();
      if (columns.has(lower) || ROWID_ALIASES.has(lower)) continue;
      const triggerLabel = trigger.name !== "" ? trigger.name : "<unnamed>";
      return new ValidationError(
        `Cannot replace view '${viewName}': trigger '${triggerLabel}' references ${ref.pseudo}.${ref.column}, which does not exist on the new view definition`,
        "INVALID_TRIGGER_REFERENCE",
        {
          suggestion: `Include column '${ref.column}' in the new SELECT, or drop/recreate trigger '${triggerLabel}' (sqlite_drop_trigger) before replacing the view. The original view and its triggers were restored.`,
          details: {
            trigger: triggerLabel,
            column: ref.column,
            pseudoRow: ref.pseudo,
          },
        },
      );
    }
  }
  return null;
}
