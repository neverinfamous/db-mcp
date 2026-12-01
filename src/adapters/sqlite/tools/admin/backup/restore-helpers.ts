import fs from "node:fs";
import nodePath from "node:path";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import {
  ValidationError,
  PermissionError,
} from "../../../../../utils/errors/index.js";
import {
  validateSameDirPath,
  assertSafeIoPath,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../../utils/index.js";
import { rowString } from "../../../../../utils/row-accessors.js";
import { validateDdl as validateBaseDdl } from "../../../../../server/registration/audit-tools/helpers.js";

export {
  quoteColumnIdentifier,
  formatSqlValue,
  writeToStream,
  hasTrailingLineComment,
  collectDumpTableMetadata,
  validateCleanSchemaIdentifier,
  type DumpTableColumnMaps,
} from "./dump-helpers.js";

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
 * Determine whether a `sqlite_master.sql` DDL string defines a virtual table.
 */
export function isVirtualTableDdl(sql: string): boolean {
  if (!sql) return false;
  const cleanSql = stripSqlCommentsAndLiterals(sql, true).trim();
  return /^CREATE\s+VIRTUAL\s+TABLE\b/i.test(cleanSql);
}

const DDL_TYPE_HEADER_RE: Record<string, RegExp> = {
  table: /^CREATE\s+(?:VIRTUAL\s+)?TABLE\b/i,
  index: /^CREATE\s+(?:UNIQUE\s+)?INDEX\b/i,
  view: /^CREATE\s+VIEW\b/i,
  trigger: /^CREATE\s+TRIGGER\b/i,
};

const ALLOWED_RESTORE_VTABLE_MODULES = new Set([
  "fts3",
  "fts4",
  "fts5",
  "rtree",
  "rtree_i32",
  "geopoly",
]);

const VTABLE_MODULE_RE =
  /^CREATE\s+VIRTUAL\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:(?:"[^"]*(?:""[^"]*)*"|\[[^\]]*\]|`[^`]*(?:``[^`]*)*`|[A-Za-z_][A-Za-z0-9_$]*)\s*\.\s*)?(?:"[^"]*(?:""[^"]*)*"|\[[^\]]*\]|`[^`]*(?:``[^`]*)*`|[A-Za-z_][A-Za-z0-9_$]*)\s+USING\s+("[^"]*(?:""[^"]*)*"|\[[^\]]*\]|`[^`]*(?:``[^`]*)*`|[A-Za-z_][A-Za-z0-9_$]*)/i;

/**
 * Extract and lowercase the USING module name from a CREATE VIRTUAL TABLE statement.
 * Returns null if the DDL does not match expected virtual table syntax.
 */
export function extractVirtualTableModule(sql: string): string | null {
  const cleanVtSql = stripSqlCommentsAndLiterals(sql, true).trim();
  const match = VTABLE_MODULE_RE.exec(cleanVtSql);
  if (!match?.[1]) {
    return null;
  }
  return unquoteIdentifier(match[1]).toLowerCase();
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
  if (type === "trigger" && !allowTriggers) {
    throw new ValidationError(
      `DDL validation failed: trigger restoration is disabled for security reasons. Pass allowTriggers=true if you trust the backup file.`,
    );
  }

  validateBaseDdl(sql);

  const cleanSql = stripSqlCommentsAndLiterals(sql, false);
  const cleanSqlTrimmed = cleanSql.trim();
  if (/^CREATE\s+TEMP(?:ORARY)?\b/i.test(cleanSqlTrimmed)) {
    throw new ValidationError(
      `DDL validation failed: temporary ${type} '${name}' is not permitted`,
    );
  }
  const expectedHeaderRe = DDL_TYPE_HEADER_RE[type];
  if (expectedHeaderRe && !expectedHeaderRe.test(cleanSqlTrimmed)) {
    throw new ValidationError(
      `DDL validation failed: ${type} '${name}' DDL header does not match expected type`,
    );
  }

  if (type === "table" && isVirtualTableDdl(sql)) {
    const vtableModule = extractVirtualTableModule(sql);
    if (vtableModule === null || !ALLOWED_RESTORE_VTABLE_MODULES.has(vtableModule)) {
      throw new ValidationError(
        `DDL validation failed: virtual table module '${vtableModule ?? "unknown"}' is not permitted during restore`,
      );
    }
  }

  // Reject potentially destructive or unauthorized function/transaction calls
  // Check quoted identifiers too so "writefile"(...), [readfile](...), `sqlite_exec`(...) cannot bypass.
  const sqlWithQuotedIds = stripSqlCommentsAndLiterals(sql, true);
  const unsafeRestoreFnRe =
    /(?:\b|["`[])(?:load_extension|writefile|readfile|blobfromfile|blobtofile|sqlite_exec|fts3_tokenizer|eval|edit|xb_create|xb_getpayload|xb_loadxml|xb_storexml|(?:import|export)(?:shp|dbf|dxf|geojson2?|kml|gml|wfs|zipshp|xls)|(?:sqlproc|storedproc|storedvar)_[a-z0-9_]+)["`\]]?\s*\(/i;
  if (
    unsafeRestoreFnRe.test(cleanSql) ||
    unsafeRestoreFnRe.test(sqlWithQuotedIds) ||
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
    /^(\s*(?:(?:--[^\r\n]*(?:\r?\n|$)|\/\*[^*]*(?:\*(?!\/)[^*]*)*\*\/)\s*)*CREATE\s+(?:UNIQUE\s+)?(?:INDEX|VIEW|TRIGGER)\s+(?:IF\s+NOT\s+EXISTS\s+)?)(?!(?:main|"main"|'main'|\[main\]|`main`)\s*\.)/i,
    "$1main.",
  );
}

interface UnsafeModeDb {
  unsafeMode: (unsafe?: boolean) => unknown;
}

function hasUnsafeMode(db: unknown): db is UnsafeModeDb {
  return (
    typeof db === "object" &&
    db !== null &&
    "unsafeMode" in db &&
    typeof db.unsafeMode === "function"
  );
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
      if (hasUnsafeMode(db)) {
        db.unsafeMode(enabled);
      }
    }
  } catch {
    // Ignore if unsupported by mock or backend
  }
}

function normalizeComparePath(filePath: string): string {
  return process.platform === "win32" ? filePath.toLowerCase() : filePath;
}

function resolveCanonicalPathForCompare(targetPath: string): string {
  try {
    return fs.realpathSync(targetPath);
  } catch {
    try {
      const parentReal = fs.realpathSync(nodePath.dirname(targetPath));
      return nodePath.join(parentReal, nodePath.basename(targetPath));
    } catch {
      return nodePath.resolve(targetPath);
    }
  }
}

/**
 * Compare two paths by resolved path, realpath, and inode/device equivalence across symlinks & hardlinks.
 */
export function isSameFileOrRealpath(pathA: string, pathB: string): boolean {
  const resolvedA = nodePath.resolve(pathA);
  const resolvedB = nodePath.resolve(pathB);
  if (normalizeComparePath(resolvedA) === normalizeComparePath(resolvedB)) {
    return true;
  }
  const canonicalA = resolveCanonicalPathForCompare(resolvedA);
  const canonicalB = resolveCanonicalPathForCompare(resolvedB);
  if (normalizeComparePath(canonicalA) === normalizeComparePath(canonicalB)) {
    return true;
  }
  const statA = fs.statSync(resolvedA, { throwIfNoEntry: false });
  const statB = fs.statSync(resolvedB, { throwIfNoEntry: false });
  return (
    statA !== undefined &&
    statB !== undefined &&
    statA.isFile() &&
    statB.isFile() &&
    typeof statA.dev === "number" &&
    typeof statB.dev === "number" &&
    typeof statA.ino === "number" &&
    typeof statB.ino === "number" &&
    statA.ino !== 0 &&
    statA.dev === statB.dev &&
    statA.ino === statB.ino
  );
}

/**
 * Reject paths matching any currently attached file-backed database (including hardlinks/symlinks).
 */
export async function assertPathNotSameAsAttachedDbs(
  adapter: SqliteAdapter,
  resolvedTargetPath: string,
  errorMessage: string,
): Promise<void> {
  if (typeof adapter.executeReadQuery !== "function") {
    return;
  }
  const listResult = await adapter.executeReadQuery("PRAGMA database_list");
  for (const row of listResult?.rows ?? []) {
    const dbFile = rowString(row, "file");
    if (dbFile === "" || dbFile === ":memory:") {
      continue;
    }
    if (isSameFileOrRealpath(resolvedTargetPath, nodePath.resolve(dbFile))) {
      throw new ValidationError(errorMessage, "INVALID_SOURCE");
    }
  }
}

/**
 * Validate and resolve the restore source path, returning the SQL-escaped and resolved paths.
 */
export function resolveRestoreSourcePath(
  sourcePath: string,
  adapter: SqliteAdapter,
): { escapedPath: string; resolvedPath: string } {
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
  } else {
    const pathCheck = validateSameDirPath(
      sourcePath,
      adapter.getConfiguredPath(),
    );
    if (!pathCheck.valid) {
      throw new PermissionError(pathCheck.error, "SECURITY_ERROR");
    }
    const rawLstats = fs.lstatSync(resolvedPath, { throwIfNoEntry: false });
    const realLstats = fs.lstatSync(pathCheck.resolvedPath, {
      throwIfNoEntry: false,
    });
    if (rawLstats?.isSymbolicLink() || realLstats?.isSymbolicLink()) {
      throw new PermissionError(
        "Security error: Symbolic links are not permitted as source paths.",
        "SECURITY_ERROR",
      );
    }
    resolvedPath = pathCheck.resolvedPath;
  }

  if (isSameFileOrRealpath(resolvedPath, configuredPath)) {
    throw new ValidationError(
      "Source path cannot be the same as the active database.",
      "INVALID_SOURCE",
    );
  }

  const stat = fs.statSync(resolvedPath, { throwIfNoEntry: false });
  if (stat === undefined) {
    throw new ValidationError(
      `Source file not found: ${sourcePath}`,
      "FILE_NOT_FOUND",
    );
  }
  if (stat.isDirectory()) {
    throw new ValidationError(
      `Source path must be a file, not a directory: ${sourcePath}`,
      "FILE_NOT_FOUND",
    );
  }
  if (!stat.isFile()) {
    throw new ValidationError(
      `Source path must be a regular file: ${sourcePath}`,
      "VALIDATION_ERROR",
    );
  }
  if (stat?.size === 0) {
    throw new ValidationError(
      `Backup database file is empty (0 bytes): ${sourcePath}`,
      "CORRUPT_BACKUP",
    );
  }

  return {
    escapedPath: resolvedPath.replace(/'/g, "''"),
    resolvedPath,
  };
}

/**
 * Restore system tables (sqlite_sequence, sqlite_stat1, sqlite_stat4) after
 * tables and indexes have been recreated.
 */
export async function restoreSystemTables(
  adapter: SqliteAdapter,
  alias: string,
): Promise<void> {
  await ["sqlite_sequence", "sqlite_stat1", "sqlite_stat4"].reduce<
    Promise<void>
  >(async (chain, sysTable) => {
    await chain;
    await adapter
      .executeScript(`DELETE FROM main.${sysTable};`)
      .catch(() => {
        /* ignore if table does not exist in main */
      });
  }, Promise.resolve());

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

  await sysRows.reduce<Promise<void>>(async (chain, row) => {
    await chain;
    const sysTable = rowString(row, "name");
    try {
      await adapter.executeScript(
        `DELETE FROM main.${sysTable};\nINSERT INTO main.${sysTable} SELECT * FROM ${alias}.${sysTable};`,
      );
    } catch {
      // Ignore errors if system table doesn't exist in main or lacks columns
    }
  }, Promise.resolve());
}

async function copySingleFtsShadowTable(
  adapter: SqliteAdapter,
  alias: string,
  tableName: string,
  suffix: string,
  isOptional: boolean,
): Promise<void> {
  const shadow = quoteSingleIdentifier(`${tableName}_${suffix}`);
  if (isOptional) {
    try {
      await adapter.rawQuery(`DELETE FROM main.${shadow}`, undefined);
      await adapter.rawQuery(
        `INSERT INTO main.${shadow} SELECT * FROM ${alias}.${shadow}`,
        undefined,
      );
    } catch {
      // Optional shadow tables (e.g. _docsize when columnsize=0, _matchinfo) may not exist
    }
    return;
  }
  await adapter.rawQuery(`DELETE FROM main.${shadow}`, undefined);
  await adapter.rawQuery(
    `INSERT INTO main.${shadow} SELECT * FROM ${alias}.${shadow}`,
    undefined,
  );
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
  await suffixes.reduce<Promise<void>>(async (chain, suffix) => {
    await chain;
    await copySingleFtsShadowTable(
      adapter,
      alias,
      tableName,
      suffix,
      optionalSuffixes.has(suffix),
    );
  }, Promise.resolve());
}

