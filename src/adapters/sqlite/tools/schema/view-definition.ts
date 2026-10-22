/**
 * View Definition Helpers
 *
 * SQL comment stripping and eager validation of freshly created views.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { ValidationError } from "../../../../utils/errors/index.js";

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
