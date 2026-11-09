/**
 * View Definition Helpers
 *
 * SQL comment stripping and eager validation of freshly created views.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { quoteSingleIdentifier } from "../../../../utils/identifiers.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import {
  extractPseudoRowReferences,
  extractTriggerUpdateOfColumns,
} from "./trigger-reference-validation.js";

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

/**
 * Backup an existing view and its triggers before dropping it for `replace: true`.
 */
export async function backupAndDropExistingView(
  adapter: SqliteAdapter,
  targetDb: string,
  targetMaster: string,
  actualViewName: string,
  qualifiedTarget: string,
): Promise<{
  originalSql: string | null;
  originalTriggers: TriggerBackup[];
  didDrop: boolean;
}> {
  let originalSql: string | null = null;
  let originalTriggers: TriggerBackup[] = [];
  let didDrop = false;
  const targetDbLower = targetDb.toLowerCase();

  const checkQuery = `SELECT '${targetDb.replace(/'/g, "''")}' as db, sql FROM ${targetMaster} WHERE type='view' AND name=? COLLATE NOCASE`;
  const queryParams = [actualViewName];

  const res = await adapter.executeQuery(checkQuery, queryParams);
  if (
    res.rows &&
    res.rows.length > 0 &&
    typeof res.rows[0]?.["sql"] === "string"
  ) {
    const dbName = String(res.rows[0]["db"]);
    const dbNameLower = dbName.toLowerCase();
    let sqlToRestore = res.rows[0]["sql"];

    if (
      dbNameLower === "temp" &&
      !/CREATE\s+TEMP(?:ORARY)?\s+VIEW/i.test(sqlToRestore)
    ) {
      sqlToRestore = sqlToRestore.replace(
        /CREATE\s+VIEW/i,
        "CREATE TEMP VIEW",
      );
    } else if (dbNameLower !== "temp") {
      const escapedDb = dbName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const schemaPrefixPattern = new RegExp(
        `CREATE\\s+VIEW\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?(?:(?:"${escapedDb}"|'${escapedDb}'|\`${escapedDb}\`|\\[${escapedDb}\\]|${escapedDb})\\.)?`,
        "i",
      );
      sqlToRestore = sqlToRestore.replace(
        schemaPrefixPattern,
        () => `CREATE VIEW ${quoteSingleIdentifier(dbName)}.`,
      );
    }
    originalSql = sqlToRestore;

    const triggerQuery = `SELECT name, sql FROM ${targetMaster} WHERE type='trigger' AND tbl_name=? COLLATE NOCASE`;
    const triggerParams = [actualViewName];

    const triggerRes = await adapter.executeQuery(triggerQuery, triggerParams);
    if (triggerRes.rows) {
      originalTriggers = toTriggerBackups(triggerRes.rows).map((t) => {
        if (dbNameLower !== "temp") {
          const escapedDb = dbName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          const triggerPrefixPattern = new RegExp(
            `CREATE\\s+TRIGGER\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?(?:(?:"${escapedDb}"|'${escapedDb}'|\`${escapedDb}\`|\\[${escapedDb}\\]|${escapedDb})\\.)?`,
            "i",
          );
          return {
            name: t.name,
            sql: t.sql.replace(
              triggerPrefixPattern,
              () => `CREATE TRIGGER ${quoteSingleIdentifier(dbName)}.`,
            ),
          };
        }
        return !/CREATE\s+TEMP(?:ORARY)?\s+TRIGGER/i.test(t.sql)
          ? {
              name: t.name,
              sql: t.sql.replace(/CREATE\s+TRIGGER/i, "CREATE TEMP TRIGGER"),
            }
          : t;
      });
    }

    if (targetDbLower !== "temp") {
      const tempShadowCheck = await adapter.executeQuery(
        `SELECT 1 FROM sqlite_temp_master WHERE type IN ('table', 'view') AND name=? COLLATE NOCASE`,
        triggerParams,
      );
      if ((tempShadowCheck.rows?.length ?? 0) === 0) {
        const tempTriggerQuery = `SELECT name, sql FROM sqlite_temp_master WHERE type='trigger' AND tbl_name=? COLLATE NOCASE`;
        const tempTriggerRes = await adapter.executeQuery(
          tempTriggerQuery,
          triggerParams,
        );
        if (tempTriggerRes.rows) {
          const tempTriggers = toTriggerBackups(tempTriggerRes.rows).map((t) =>
            !/CREATE\s+TEMP(?:ORARY)?\s+TRIGGER/i.test(t.sql)
              ? {
                  name: t.name,
                  sql: t.sql.replace(
                    /CREATE\s+TRIGGER/i,
                    "CREATE TEMP TRIGGER",
                  ),
                }
              : t,
          );
          originalTriggers.push(...tempTriggers);
        }
      }
    }

    await adapter.executeQuery(`DROP VIEW IF EXISTS ${qualifiedTarget}`);
    didDrop = true;
  } else {
    await adapter.executeQuery(`DROP VIEW IF EXISTS ${qualifiedTarget}`);
  }

  return { originalSql, originalTriggers, didDrop };
}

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
    for (const col of extractTriggerUpdateOfColumns(trigger.sql)) {
      if (columns.has(col.toLowerCase())) continue;
      const triggerLabel = trigger.name !== "" ? trigger.name : "<unnamed>";
      return new ValidationError(
        `Cannot replace view '${viewName}': trigger '${triggerLabel}' references UPDATE OF column '${col}', which does not exist on the new view definition`,
        "INVALID_TRIGGER_REFERENCE",
        {
          suggestion: `Include column '${col}' in the new SELECT, or drop/recreate trigger '${triggerLabel}' (sqlite_drop_trigger) before replacing the view. The original view and its triggers were restored.`,
          details: {
            trigger: triggerLabel,
            column: col,
          },
        },
      );
    }
    for (const ref of extractPseudoRowReferences(trigger.sql)) {
      const lower = ref.column.toLowerCase();
      if (columns.has(lower)) continue;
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
