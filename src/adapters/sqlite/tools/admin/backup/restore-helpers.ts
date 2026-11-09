import fs from "node:fs";
import nodePath from "node:path";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import {
  ValidationError,
  PermissionError,
  TransactionError,
} from "../../../../../utils/errors/index.js";
import {
  validateSameDirPath,
  assertSafeIoPath,
  quoteIdentifier,
  quoteSingleIdentifier,
} from "../../../../../utils/index.js";
import { rowString } from "../../../../../utils/row-accessors.js";

const SQL_TOKEN_REGEX =
  /'(?:[^']|'')*'|"(?:[^"]|"")*"|\[[^\]]*\]|`(?:[^`]|``)*`|--[^\r\n]*|\/\*[\s\S]*?\*\//g;

/**
 * Strip SQL comments while replacing string literals and optionally quoted
 * identifiers with inert placeholders in a single lexical pass.
 * Prevents '--' or '/*' inside string literals or identifiers from being
 * misinterpreted as comments.
 */
export function stripSqlCommentsAndLiterals(
  sql: string,
  preserveQuotedIdentifiers = false,
): string {
  return sql.replace(SQL_TOKEN_REGEX, (match) => {
    if (match.startsWith("--") || match.startsWith("/*")) {
      return " ";
    }
    if (match.startsWith("'")) {
      return "''";
    }
    if (preserveQuotedIdentifiers) {
      return match;
    }
    return '"_id_"';
  });
}

/**
 * Validate DDL to prevent execution of unauthorized or destructive statements
 * during restore operations.
 */
export function validateDdl(
  sql: string,
  type: string,
  name: string,
  allowTriggers = false,
): void {
  const cleanSql = stripSqlCommentsAndLiterals(sql, false);
  const cleanSqlWithIds = stripSqlCommentsAndLiterals(sql, true);

  if (type === "trigger") {
    if (!allowTriggers) {
      throw new ValidationError(
        `DDL validation failed: trigger restoration is disabled for security reasons. Pass allowTriggers=true if you trust the backup file.`,
      );
    }
    // Ensure triggers do not attempt to target other databases explicitly
    if (
      /\bON\s+(?:(?:MAIN|TEMP)|"(?:MAIN|TEMP)"|'(?:MAIN|TEMP)'|\[(?:MAIN|TEMP)\]|`(?:MAIN|TEMP)`)\s*\./i.test(
        cleanSqlWithIds,
      )
    ) {
      throw new ValidationError(
        `DDL validation failed: trigger '${name}' attempts to target a specific database`,
      );
    }
  }

  // Reject potentially destructive or unauthorized statements
  if (
    /\bLOAD_EXTENSION\s*\(/i.test(cleanSql) ||
    /(?:^|;|\bBEGIN\s+)\s*ATTACH\b/i.test(cleanSql) ||
    /(?:^|;|\bBEGIN\s+)\s*DETACH\b/i.test(cleanSql) ||
    /(?:^|;)\s*PRAGMA\b/i.test(cleanSql) ||
    /\b(?:writefile|readfile)\s*\(/i.test(cleanSql) ||
    /\bsqlite_exec\s*\(/i.test(cleanSql) ||
    (type !== "trigger" &&
      /(?:^|;)\s*(?:BEGIN|COMMIT|ROLLBACK)\b/i.test(cleanSql)) ||
    (type === "trigger" &&
      /\b(?:BEGIN|ROLLBACK)\s+TRANSACTION\b/i.test(cleanSql)) ||
    (type === "trigger" && /(?:^|;|\bBEGIN)\s*COMMIT\b/i.test(cleanSql))
  ) {
    throw new ValidationError(
      `DDL validation failed: unauthorized command or function call in ${type} '${name}'`,
    );
  }
}

/**
 * Qualify unqualified CREATE INDEX / VIEW / TRIGGER DDL with `main.` so
 * temporary tables in `temp` do not shadow `main` tables during restore.
 */
export function qualifyMainDdl(sql: string): string {
  return sql.replace(
    /^(\s*(?:(?:--[^\r\n]*|\/\*[\s\S]*?\*\/)\s*)*CREATE\s+(?:UNIQUE\s+)?(?:INDEX|VIEW|TRIGGER)\s+(?:IF\s+NOT\s+EXISTS\s+)?)(?!(?:main|"main"|'main'|\[main\]|`main`)\s*\.)/i,
    "$1main.",
  );
}

/**
 * Ensure no user transaction is currently active on the native SQLite connection.
 * Attaching and querying a backup inside an active transaction locks the attached
 * alias into the transaction and prevents DETACH DATABASE in finally.
 */
export function assertNoActiveTransaction(
  adapter: SqliteAdapter,
  operation: "restore" | "verify",
): void {
  if ("getDatabase" in adapter && typeof adapter.getDatabase === "function") {
    const db: unknown = adapter.getDatabase();
    if (
      typeof db === "object" &&
      db !== null &&
      "inTransaction" in db &&
      db.inTransaction === true
    ) {
      const msg =
        operation === "restore"
          ? "Cannot restore database while a transaction is active. Commit or rollback the transaction first."
          : "Cannot verify backup while a transaction is active. Commit or rollback the transaction first.";
      throw new TransactionError(msg, "TRANSACTION_CONFLICT");
    }
  }
}

/**
 * Toggle better-sqlite3 unsafeMode if available on the native database instance.
 */
export function setNativeUnsafeMode(
  adapter: SqliteAdapter,
  enabled: boolean,
): void {
  try {
    if ("getDatabase" in adapter && typeof adapter.getDatabase === "function") {
      const db: unknown = adapter.getDatabase();
      if (
        typeof db === "object" &&
        db !== null &&
        "unsafeMode" in db &&
        typeof db.unsafeMode === "function"
      ) {
        (db.unsafeMode as (unsafe?: boolean) => unknown).call(db, enabled);
      }
    }
  } catch {
    // Ignore if unsupported by mock or backend
  }
}

/**
 * Validate and resolve the restore source path, returning the SQL-escaped path.
 */
export function resolveRestoreSourcePath(
  sourcePath: string,
  adapter: SqliteAdapter,
): string {
  const allowedIoRoots = adapter.getAllowedIoRoots();
  const configuredPath = nodePath.resolve(adapter.getConfiguredPath());
  let resolvedPath = nodePath.resolve(sourcePath);

  if (allowedIoRoots !== undefined) {
    try {
      assertSafeIoPath(sourcePath, allowedIoRoots);
    } catch (error: unknown) {
      throw new PermissionError(
        error instanceof Error ? error.message : "Security error",
        "SECURITY_ERROR",
      );
    }
  }

  const isSamePath =
    process.platform === "win32"
      ? resolvedPath.toLowerCase() === configuredPath.toLowerCase()
      : resolvedPath === configuredPath;
  if (isSamePath) {
    throw new ValidationError(
      "Source path cannot be the same as the active database.",
      "INVALID_SOURCE",
    );
  }

  if (allowedIoRoots === undefined) {
    const pathCheck = validateSameDirPath(
      sourcePath,
      adapter.getConfiguredPath(),
    );
    if (!pathCheck.valid) {
      throw new ValidationError(pathCheck.error);
    }
    resolvedPath = pathCheck.resolvedPath;
  }

  if (!fs.existsSync(resolvedPath)) {
    throw new ValidationError(
      `Source file not found: ${sourcePath}`,
      "FILE_NOT_FOUND",
    );
  }
  const stat = fs.statSync(resolvedPath, { throwIfNoEntry: false });
  if (stat?.isDirectory()) {
    throw new ValidationError(
      `Source path must be a file, not a directory: ${sourcePath}`,
      "FILE_NOT_FOUND",
    );
  }
  if (stat?.size === 0) {
    throw new ValidationError(
      `Backup database file is empty (0 bytes): ${sourcePath}`,
      "CORRUPT_BACKUP",
    );
  }

  return resolvedPath.replace(/'/g, "''");
}

/**
 * Restore system tables (sqlite_sequence, sqlite_stat1, sqlite_stat4) after
 * tables and indexes have been recreated.
 */
export async function restoreSystemTables(
  adapter: SqliteAdapter,
  alias: string,
): Promise<void> {
  for (const sysTable of ["sqlite_sequence", "sqlite_stat1", "sqlite_stat4"]) {
    await adapter
      .executeScript(`DELETE FROM main.${sysTable};`)
      .catch(() => {
        /* ignore if table does not exist in main */
      });
  }

  const systemTablesResult = await adapter.executeQuery(
    `SELECT name, sql FROM ${alias}.sqlite_master 
     WHERE type='table' 
     AND name IN ('sqlite_sequence', 'sqlite_stat1', 'sqlite_stat4')`,
  );

  const sysRows = systemTablesResult.rows ?? [];
  const hasStatTable = sysRows.some((r) => {
    const name = rowString(r, "name");
    return name === "sqlite_stat1" || name === "sqlite_stat4";
  });
  if (hasStatTable) {
    await adapter
      .rawQuery("ANALYZE main", undefined)
      .catch(() => {
        /* ignore */
      });
  }

  for (const row of sysRows) {
    const sysTable = rowString(row, "name");
    try {
      await adapter.executeScript(
        `DELETE FROM main.${sysTable};\nINSERT INTO main.${sysTable} SELECT * FROM ${alias}.${sysTable};`,
      );
    } catch {
      // Ignore errors if system table doesn't exist in main or lacks columns
    }
  }
}

/**
 * Run PRAGMA integrity_check on an attached backup schema, falling back to
 * PRAGMA quick_check if FTS4 contentless/external-content inverted index
 * validation throws "unable to validate the inverted index for FTS4 table".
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
    return {
      isOk: messages.length === 1 && messages[0] === "ok",
      messages,
    };
  } catch (e: unknown) {
    const errMsg = e instanceof Error ? e.message : String(e);
    if (/unable to validate the inverted index for FTS4 table/i.test(errMsg)) {
      try {
        const quickResult = await adapter.executeQuery(
          `PRAGMA ${alias}.quick_check(${String(maxErrors)})`,
        );
        const quickMessages = (quickResult.rows ?? []).map((r) =>
          rowString(r, "quick_check"),
        );
        return {
          isOk: quickMessages.length === 1 && quickMessages[0] === "ok",
          messages: quickMessages,
        };
      } catch (qe: unknown) {
        return {
          isOk: false,
          messages: [qe instanceof Error ? qe.message : String(qe)],
        };
      }
    }
    return { isOk: false, messages: [errMsg] };
  }
}

/**
 * Copy shadow tables directly for contentless or external-content FTS4/FTS5 virtual tables.
 */
export async function copyContentlessFts5ShadowTables(
  adapter: SqliteAdapter,
  alias: string,
  tableName: string,
  moduleName = "fts5",
): Promise<void> {
  const suffixes =
    moduleName === "fts4"
      ? ["segdir", "segments", "stat", "docsize", "matchinfo"]
      : ["data", "idx", "docsize", "config"];
  const optionalSuffixes = new Set(["docsize", "matchinfo", "stat"]);
  for (const suffix of suffixes) {
    const shadow = quoteSingleIdentifier(`${tableName}_${suffix}`);
    if (optionalSuffixes.has(suffix)) {
      try {
        await adapter.rawQuery(`DELETE FROM main.${shadow}`, undefined);
        await adapter.rawQuery(
          `INSERT INTO main.${shadow} SELECT * FROM ${alias}.${shadow}`,
          undefined,
        );
      } catch {
        // Optional shadow tables (e.g. _docsize when columnsize=0, _matchinfo) may not exist
      }
    } else {
      await adapter.rawQuery(`DELETE FROM main.${shadow}`, undefined);
      await adapter.rawQuery(
        `INSERT INTO main.${shadow} SELECT * FROM ${alias}.${shadow}`,
        undefined,
      );
    }
  }
}

export function quoteColumnIdentifier(name: string): string {
  if (name === "") return '""';
  return quoteSingleIdentifier(name);
}

function escapeSqlString(str: string): string {
  if (!str.includes("\0")) {
    return "'" + str.replace(/'/g, "''") + "'";
  }
  const parts = str.split("\0");
  const tokens: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    if (i > 0) {
      tokens.push("char(0)");
    }
    const part = parts[i];
    if (part !== undefined && part.length > 0) {
      tokens.push("'" + part.replace(/'/g, "''") + "'");
    }
  }
  return tokens.join(" || ");
}

export function formatSqlValue(val: unknown): string {
  if (val === null || val === undefined) return "NULL";
  if (typeof val === "number") {
    if (Number.isNaN(val)) return "NULL";
    if (val === Infinity) return "1e999";
    if (val === -Infinity) return "-1e999";
    return val.toString();
  }
  if (typeof val === "bigint") return val.toString();
  if (typeof val === "boolean") return val ? "1" : "0";
  if (typeof val === "string") return escapeSqlString(val);
  if (typeof val === "object") {
    if (val instanceof Uint8Array || Buffer.isBuffer(val)) {
      return `x'${Buffer.from(val).toString("hex")}'`;
    }
    if (ArrayBuffer.isView(val)) {
      return `x'${Buffer.from(val.buffer, val.byteOffset, val.byteLength).toString("hex")}'`;
    }
    if (val instanceof ArrayBuffer) {
      return `x'${Buffer.from(val).toString("hex")}'`;
    }
    return escapeSqlString(JSON.stringify(val));
  }
  return escapeSqlString("");
}

export async function writeToStream(
  stream: fs.WriteStream,
  chunk: string,
  getStreamError: () => Error | null,
): Promise<void> {
  if (stream.write(chunk)) return;
  await new Promise<void>((resolve, reject): void => {
    const err = getStreamError();
    if (err) {
      reject(err);
      return;
    }
    const cleanup = (): void => {
      stream.removeListener("drain", onDrain);
      stream.removeListener("error", onError);
    };
    const onDrain = (): void => {
      cleanup();
      resolve();
    };
    const onError = (e: Error): void => {
      cleanup();
      reject(e);
    };
    stream.once("drain", onDrain);
    stream.once("error", onError);
  });
}

export function hasTrailingLineComment(sql: string): boolean {
  const withoutLiteralsAndBlocks = sql.replace(
    /'(?:[^']|'')*'|"(?:[^"]|"")*"|\[[^\]]*\]|`(?:[^`]|``)*`|\/\*[\s\S]*?\*\//g,
    "",
  );
  return /--[^\r\n]*$/.test(withoutLiteralsAndBlocks);
}

export interface DumpTableColumnMaps {
  pkColumnsByTable: Map<string, string[]>;
  allColumnsByTable: Map<string, string[]>;
  allColNamesLowerByTable: Map<string, Set<string>>;
}

export async function collectDumpTableMetadata(
  adapter: SqliteAdapter,
  tables: { name: string; isWithoutRowid: boolean }[],
  schema = "main",
): Promise<DumpTableColumnMaps> {
  const pkColumnsByTable = new Map<string, string[]>();
  const allColumnsByTable = new Map<string, string[]>();
  const allColNamesLowerByTable = new Map<string, Set<string>>();
  const quotedSchema = quoteSingleIdentifier(schema);
  const isMain = schema.toLowerCase() === "main";
  const runMeta = (sql: string): ReturnType<typeof adapter.executeQuery> =>
    isMain ? adapter.executeReadQuery(sql) : adapter.executeQuery(sql);

  const recordTableCols = (
    tableName: string,
    rows: Record<string, unknown>[],
    filterHidden: boolean,
  ): void => {
    const cols: string[] = [];
    const lowerCols = new Set<string>();
    const pks: { name: string; pk: number }[] = [];
    for (const r of rows) {
      const colName = rowString(r, "name");
      lowerCols.add(colName.toLowerCase());
      if (!filterHidden || Number(r["hidden"] ?? 0) === 0) cols.push(colName);
      const pk = Number(r["pk"] ?? 0);
      if (pk > 0) pks.push({ name: colName, pk });
    }
    allColumnsByTable.set(tableName, cols);
    allColNamesLowerByTable.set(tableName, lowerCols);
    pks.sort((a, b) => a.pk - b.pk);
    pkColumnsByTable.set(tableName, pks.map((c) => c.name));
  };

  for (const t of tables) {
    try {
      const xinfo = await runMeta(
        `PRAGMA ${quotedSchema}.table_xinfo(${quoteSingleIdentifier(t.name)})`,
      );
      recordTableCols(t.name, xinfo.rows ?? [], true);
    } catch {
      try {
        const ti = await runMeta(
          `PRAGMA ${quotedSchema}.table_info(${quoteIdentifier(t.name)})`,
        );
        recordTableCols(t.name, ti.rows ?? [], false);
      } catch {
        // Ignore if metadata query fails
      }
    }
  }

  return { pkColumnsByTable, allColumnsByTable, allColNamesLowerByTable };
}

