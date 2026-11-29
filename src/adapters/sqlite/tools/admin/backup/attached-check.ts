/**
 * Attached Backup Verification & Transaction Guard Helpers
 *
 * Extracted from `restore-helpers.ts` to keep modules cohesive and <= 500 lines.
 */

import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import { TransactionError } from "../../../../../utils/errors/index.js";
import { rowString } from "../../../../../utils/row-accessors.js";
import { stripSqlCommentsAndLiterals } from "./restore-helpers.js";

const FTS4_INVERTED_INDEX_RE =
  /unable to validate the inverted index for FTS4 table/i;

function isContentFts34Table(sql: string): boolean {
  if (!sql) return false;
  const cleanSql = stripSqlCommentsAndLiterals(sql, false);
  return (
    /^\s*CREATE\s+VIRTUAL\s+TABLE\b/i.test(cleanSql) &&
    /\bUSING\s+FTS[34]\b/i.test(cleanSql) &&
    /\bcontent\s*=/i.test(cleanSql)
  );
}

async function checkSingleAttachedTable(
  adapter: SqliteAdapter,
  alias: string,
  tableName: string,
): Promise<string[]> {
  const escaped = tableName.replace(/'/g, "''");
  try {
    const res = await adapter.executeQuery(
      `PRAGMA ${alias}.integrity_check('${escaped}')`,
    );
    const msgs = (res.rows ?? []).map((r) => rowString(r, "integrity_check"));
    if (msgs.length === 1 && msgs[0] === "ok") {
      return [];
    }
    return msgs.filter((m) => m !== "ok");
  } catch (e: unknown) {
    return [e instanceof Error ? e.message : String(e)];
  }
}

async function runPerTableFts4Fallback(
  adapter: SqliteAdapter,
  alias: string,
  maxErrors: number,
  fallbackMessages: string[],
): Promise<{ isOk: boolean; messages: string[] }> {
  let masterRows: Record<string, unknown>[];
  try {
    const masterRes = await adapter.executeQuery(
      `SELECT name, sql FROM ${alias}.sqlite_master WHERE type = 'table' ORDER BY name`,
    );
    masterRows = masterRes.rows ?? [];
  } catch (e: unknown) {
    return {
      isOk: false,
      messages: [e instanceof Error ? e.message : String(e)],
    };
  }

  if (masterRows.length === 0) {
    return { isOk: false, messages: fallbackMessages };
  }

  const initialErrors = await checkSingleAttachedTable(
    adapter,
    alias,
    "sqlite_master",
  );
  const errors = await masterRows.reduce<Promise<string[]>>(
    async (accPromise, row) => {
      const acc = await accPromise;
      if (acc.length >= maxErrors) {
        return acc;
      }
      const tableName = rowString(row, "name");
      const sql = rowString(row, "sql");
      // Skip contentless/external-content FTS3/FTS4 virtual tables whose inverted
      // index cannot be verified by xIntegrity; their shadow tables are still checked.
      if (isContentFts34Table(sql)) {
        return acc;
      }
      acc.push(...(await checkSingleAttachedTable(adapter, alias, tableName)));
      return acc;
    },
    Promise.resolve(initialErrors),
  );

  if (errors.length > 0) {
    return { isOk: false, messages: errors.slice(0, maxErrors) };
  }
  return { isOk: true, messages: ["ok"] };
}

async function runQuickCheckFallback(
  adapter: SqliteAdapter,
  alias: string,
  maxErrors: number,
  initialMessages: string[],
): Promise<{ isOk: boolean; messages: string[] }> {
  try {
    const quickResult = await adapter.executeQuery(
      `PRAGMA ${alias}.quick_check(${String(maxErrors)})`,
    );
    const quickMessages = (quickResult.rows ?? []).map((r) =>
      rowString(r, "quick_check"),
    );
    if (quickMessages.length === 1 && quickMessages[0] === "ok") {
      return { isOk: true, messages: quickMessages };
    }
    const nonFts4 = quickMessages.filter(
      (m) => !FTS4_INVERTED_INDEX_RE.test(m),
    );
    if (nonFts4.length > 0 || quickMessages.length === 0) {
      return {
        isOk: false,
        messages:
          nonFts4.length > 0 ? nonFts4 : ["quick_check returned no rows"],
      };
    }
    return await runPerTableFts4Fallback(
      adapter,
      alias,
      maxErrors,
      quickMessages,
    );
  } catch (qe: unknown) {
    const qMsg = qe instanceof Error ? qe.message : String(qe);
    if (FTS4_INVERTED_INDEX_RE.test(qMsg)) {
      return runPerTableFts4Fallback(adapter, alias, maxErrors, [qMsg]);
    }
    return {
      isOk: false,
      messages: qMsg ? [qMsg] : initialMessages,
    };
  }
}

/**
 * Ensure no user transaction is currently active on the native SQLite connection.
 * Attaching and querying a backup inside an active transaction locks the attached
 * alias into the transaction and prevents DETACH DATABASE in finally.
 */
const ACTIVE_TX_MESSAGES = new Map<string, string>([
  [
    "restore",
    "Cannot restore database while a transaction is active. Commit or rollback the transaction first.",
  ],
  [
    "verify",
    "Cannot verify backup while a transaction is active. Commit or rollback the transaction first.",
  ],
  [
    "backup",
    "Cannot backup database while a transaction is active. Commit or rollback the transaction first.",
  ],
  [
    "vacuum",
    "Cannot run VACUUM INTO while a transaction is active. Commit or rollback the transaction first.",
  ],
]);

export function assertNoActiveTransaction(
  adapter: SqliteAdapter,
  operation: "restore" | "verify" | "backup" | "vacuum",
): void {
  if ("getDatabase" in adapter && typeof adapter.getDatabase === "function") {
    const db: unknown = adapter.getDatabase();
    if (
      typeof db === "object" &&
      db !== null &&
      "inTransaction" in db &&
      db.inTransaction === true
    ) {
      throw new TransactionError(
        ACTIVE_TX_MESSAGES.get(operation) ??
          "Cannot perform operation while a transaction is active.",
        "TRANSACTION_CONFLICT",
      );
    }
  }
}

/**
 * Run PRAGMA integrity_check on an attached backup schema, falling back to
 * PRAGMA quick_check and per-table integrity_check (skipping only contentless/
 * external-content FTS4 virtual tables while still verifying their shadow tables)
 * when SQLite emits "unable to validate the inverted index for FTS4 table".
 */
export async function runAttachedIntegrityCheck(
  adapter: SqliteAdapter,
  alias: string,
  maxErrors: number,
): Promise<{ isOk: boolean; messages: string[] }> {
  try {
    const integrityResult = await adapter.executeQuery(
      `PRAGMA ${alias}.integrity_check(${String(maxErrors)})`,
    );
    const messages = (integrityResult.rows ?? []).map((r) =>
      rowString(r, "integrity_check"),
    );
    if (messages.length === 1 && messages[0] === "ok") {
      return { isOk: true, messages };
    }
    const nonFts4 = messages.filter(
      (m) => !FTS4_INVERTED_INDEX_RE.test(m),
    );
    if (nonFts4.length > 0 || messages.length === 0) {
      return { isOk: false, messages: nonFts4 };
    }
    return await runQuickCheckFallback(adapter, alias, maxErrors, messages);
  } catch (e: unknown) {
    const errMsg = e instanceof Error ? e.message : String(e);
    if (FTS4_INVERTED_INDEX_RE.test(errMsg)) {
      return runQuickCheckFallback(adapter, alias, maxErrors, [errMsg]);
    }
    return { isOk: false, messages: [errMsg] };
  }
}

/**
 * Run PRAGMA foreign_key_check on an attached schema and return formatted
 * violation messages (up to maxErrors).
 */
export async function runAttachedForeignKeyCheck(
  adapter: SqliteAdapter,
  alias: string,
  maxErrors = 10,
): Promise<string[]> {
  try {
    const fkResult = await adapter.executeQuery(
      `PRAGMA ${alias}.foreign_key_check`,
    );
    const rows = (fkResult.rows ?? []).filter(
      (r) => typeof r["table"] === "string" || typeof r["fkid"] === "number",
    );
    if (rows.length === 0) {
      return [];
    }
    return rows.slice(0, maxErrors).map((r) => {
      const table = rowString(r, "table") || "unknown";
      const rawRowId = r["rowid"];
      const rowid =
        typeof rawRowId === "number" ||
        typeof rawRowId === "bigint" ||
        typeof rawRowId === "string"
          ? String(rawRowId)
          : "unknown";
      const parent = rowString(r, "parent") || "unknown";
      const rawFkid = r["fkid"];
      const fkid =
        typeof rawFkid === "number" ||
        typeof rawFkid === "bigint" ||
        typeof rawFkid === "string"
          ? String(rawFkid)
          : "unknown";
      return `Foreign key violation in table '${table}' (rowid ${rowid}) referencing '${parent}' (fkid ${fkid})`;
    });
  } catch (e: unknown) {
    return [
      `foreign_key_check failed: ${e instanceof Error ? e.message : String(e)}`,
    ];
  }
}
