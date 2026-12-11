import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import { quoteSingleIdentifier } from "../../../../../utils/index.js";
import { logger } from "../../../../../utils/logger/index.js";
import { rowString } from "../../../../../utils/row-accessors.js";
import {
  copyContentlessFts5ShadowTables,
  extractVirtualTableModule,
  hasTrailingLineComment,
  isVirtualTableDdl,
  qualifyMainDdl,
  quoteColumnIdentifier,
  setNativeUnsafeMode,
  stripSqlCommentsAndLiterals,
  validateDdl,
} from "./restore-helpers.js";

const SHADOW_SUFFIXES = [
  "_data",
  "_idx",
  "_content",
  "_docsize",
  "_config",
  "_node",
  "_rowid",
  "_parent",
  "_segments",
  "_segdir",
  "_stat",
  "_matchinfo",
];

function classifyMainObjectPass(row: Record<string, unknown>): 0 | 1 | 2 {
  const type = rowString(row, "type");
  if (type !== "table") return 0;
  return isVirtualTableDdl(rowString(row, "sql")) ? 1 : 2;
}

/**
 * Drop all existing non-internal objects in `main` across 3 deterministic passes:
 * views/indexes/triggers -> virtual tables -> regular/shadow tables.
 */
export async function dropExistingMainObjects(
  adapter: SqliteAdapter,
): Promise<void> {
  const allMainObjects = await adapter.executeQuery(
    `SELECT type, name, sql FROM sqlite_master
     WHERE type IN ('table', 'view', 'index', 'trigger')
     AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'`,
  );

  // [INVARIANT] Drop views/indexes/triggers (pass 0), then virtual tables (pass 1)
  // BEFORE regular/shadow tables (pass 2) so xDestroy cleanly drops virtual tables
  // before their shadow tables when VACUUM INTO reorders sqlite_master.
  const pass0: Record<string, unknown>[] = [];
  const pass1: Record<string, unknown>[] = [];
  const pass2: Record<string, unknown>[] = [];

  for (const row of allMainObjects.rows ?? []) {
    const pass = classifyMainObjectPass(row);
    if (pass === 0) pass0.push(row);
    else if (pass === 1) pass1.push(row);
    else pass2.push(row);
  }

  const ordered = [...pass0, ...pass1, ...pass2];
  await ordered.reduce<Promise<void>>(async (chain, row) => {
    await chain;
    const type = rowString(row, "type");
    const name = rowString(row, "name");
    try {
      await adapter.rawQuery(
        `DROP ${type.toUpperCase()} IF EXISTS main.${quoteSingleIdentifier(name)}`,
        undefined,
      );
    } catch (dropErr: unknown) {
      logger.warning(
        `Failed dropping existing ${type} '${name}' during restore: ${dropErr instanceof Error ? dropErr.message : String(dropErr)}`,
        { module: "SQLITE", operation: "restore" },
      );
      throw dropErr;
    }
  }, Promise.resolve());
}

export interface PartitionedBackupTables {
  regularTables: Record<string, unknown>[];
  virtualTables: Record<string, unknown>[];
}

function isKnownShadowTable(
  name: string,
  shadowTableNames: Set<string>,
  virtualTableNames: Set<string>,
): boolean {
  if (shadowTableNames.has(name)) return true;
  for (const vt of virtualTableNames) {
    if (SHADOW_SUFFIXES.some((sfx) => name === `${vt}${sfx}`)) {
      return true;
    }
  }
  return false;
}

/**
 * Partition backup tables into regular tables and virtual tables while skipping shadow tables.
 */
export async function partitionBackupTables(
  adapter: SqliteAdapter,
  alias: string,
  backupRows: Record<string, unknown>[],
): Promise<PartitionedBackupTables> {
  const virtualTableNames = new Set<string>();
  for (const row of backupRows) {
    if (isVirtualTableDdl(rowString(row, "sql"))) {
      virtualTableNames.add(rowString(row, "name"));
    }
  }

  const shadowTableNames = new Set<string>();
  const tableListRes = await adapter
    .executeQuery(`PRAGMA ${alias}.table_list`)
    .catch(() => ({ rows: [] }));
  for (const r of tableListRes.rows ?? []) {
    if (rowString(r, "type") === "shadow") {
      shadowTableNames.add(rowString(r, "name"));
    }
  }

  const regularTables: Record<string, unknown>[] = [];
  const virtualTables: Record<string, unknown>[] = [];
  for (const row of backupRows) {
    const name = rowString(row, "name");
    if (virtualTableNames.has(name)) {
      virtualTables.push(row);
    } else if (!isKnownShadowTable(name, shadowTableNames, virtualTableNames)) {
      regularTables.push(row);
    }
  }

  return { regularTables, virtualTables };
}

function resolveRowidAlias(lowerColNames: Set<string>): string | null {
  if (!lowerColNames.has("rowid")) return "rowid";
  if (!lowerColNames.has("_rowid_")) return "_rowid_";
  if (!lowerColNames.has("oid")) return "oid";
  return null;
}

async function buildRegularTableRestoreSql(
  adapter: SqliteAdapter,
  alias: string,
  row: Record<string, unknown>,
  skippedTables: string[],
): Promise<string> {
  const tableName = rowString(row, "name");
  const createSql = rowString(row, "sql");
  if (!createSql) return "";

  try {
    validateDdl(createSql, "table", tableName);
  } catch (error: unknown) {
    skippedTables.push(
      `${tableName} (DDL Validation: ${error instanceof Error ? error.message : String(error)})`,
    );
    return "";
  }

  const quotedName = quoteSingleIdentifier(tableName);
  const tableTerm = hasTrailingLineComment(createSql) ? "\n;" : ";";
  let sqlChunk = `DROP TABLE IF EXISTS main.${quotedName};\n${createSql}${tableTerm}\n`;

  const escapedTableName = tableName.replace(/'/g, "''");
  const xinfoResult = await adapter.executeQuery(
    `PRAGMA ${alias}.table_xinfo('${escapedTableName}')`,
  );
  const allXinfoRows = xinfoResult.rows ?? [];
  const validColumns = allXinfoRows
    .filter((col) => col["hidden"] === 0)
    .map((col) => quoteColumnIdentifier(rowString(col, "name")));

  if (validColumns.length === 0) {
    return `${sqlChunk}INSERT INTO main.${quotedName} SELECT * FROM ${alias}.${quotedName};\n`;
  }

  const cleanSql = stripSqlCommentsAndLiterals(createSql, false);
  const hasWithoutRowid = /\bWITHOUT\s+ROWID\b/i.test(cleanSql);
  const lowerColNames = new Set(
    allXinfoRows.map((col) => rowString(col, "name").toLowerCase()),
  );
  const rowidAlias = resolveRowidAlias(lowerColNames);
  const cols = validColumns.join(", ");

  if (hasWithoutRowid || rowidAlias === null) {
    sqlChunk += `INSERT INTO main.${quotedName} (${cols}) SELECT ${cols} FROM ${alias}.${quotedName};\n`;
  } else {
    sqlChunk += `INSERT INTO main.${quotedName} (${rowidAlias}, ${cols}) SELECT ${rowidAlias}, ${cols} FROM ${alias}.${quotedName};\n`;
  }
  return sqlChunk;
}

/**
 * Recreate regular tables and copy rows from the attached backup database.
 */
export async function restoreRegularTables(
  adapter: SqliteAdapter,
  alias: string,
  rows: Record<string, unknown>[],
  skippedTables: string[],
): Promise<void> {
  const tablesScript = await rows.reduce<Promise<string>>(
    async (chain, row) => {
      const acc = await chain;
      const chunk = await buildRegularTableRestoreSql(
        adapter,
        alias,
        row,
        skippedTables,
      );
      return acc + chunk;
    },
    Promise.resolve(""),
  );

  if (tablesScript.trim() !== "") {
    await adapter.executeScript(tablesScript);
  }
}

async function copyStandardVirtualTableData(
  adapter: SqliteAdapter,
  alias: string,
  tableName: string,
  quotedName: string,
): Promise<void> {
  const escapedTableName = tableName.replace(/'/g, "''");
  const xinfoResult = await adapter.executeQuery(
    `PRAGMA ${alias}.table_xinfo('${escapedTableName}')`,
  );
  const validColumns = (xinfoResult.rows ?? [])
    .filter((col) => col["hidden"] === 0)
    .map((col) => quoteColumnIdentifier(rowString(col, "name")));

  if (validColumns.length > 0) {
    const cols = validColumns.join(", ");
    await adapter.rawQuery(
      `INSERT INTO main.${quotedName} (rowid, ${cols}) SELECT rowid, ${cols} FROM ${alias}.${quotedName}`,
    );
    return;
  }
  await adapter.rawQuery(
    `INSERT INTO main.${quotedName} SELECT * FROM ${alias}.${quotedName}`,
  );
}

async function restoreSingleVirtualTable(
  adapter: SqliteAdapter,
  alias: string,
  row: Record<string, unknown>,
  skippedTables: string[],
): Promise<void> {
  const tableName = rowString(row, "name");
  const createSql = rowString(row, "sql");
  const quotedName = quoteSingleIdentifier(tableName);
  const cleanVtSql = stripSqlCommentsAndLiterals(createSql, false);
  const moduleName = extractVirtualTableModule(createSql) ?? "unknown";

  try {
    validateDdl(createSql, "table", tableName);
    await adapter
      .rawQuery(`DROP TABLE IF EXISTS main.${quotedName}`, undefined)
      .catch(() => {
        /* ignore */
      });

    await adapter.rawQuery(createSql, undefined);

    const isContentFts =
      (moduleName === "fts5" || moduleName === "fts4") &&
      /\bcontent\s*=/i.test(cleanVtSql);

    if (isContentFts) {
      await copyContentlessFts5ShadowTables(
        adapter,
        alias,
        tableName,
        moduleName,
      );
      return;
    }
    await copyStandardVirtualTableData(adapter, alias, tableName, quotedName);
  } catch (error: unknown) {
    const errMsg = error instanceof Error ? error.message : String(error);
    skippedTables.push(
      `${tableName} (${moduleName}: ${errMsg.substring(0, 50)})`,
    );
  }
}

/**
 * Recreate virtual tables and populate their contents or FTS shadow tables.
 */
export async function restoreVirtualTables(
  adapter: SqliteAdapter,
  alias: string,
  rows: Record<string, unknown>[],
  skippedTables: string[],
): Promise<void> {
  await rows.reduce<Promise<void>>(async (chain, row) => {
    await chain;
    await restoreSingleVirtualTable(adapter, alias, row, skippedTables);
  }, Promise.resolve());
}

const DDL_RESTORE_CONFIG = {
  index: {
    dropKeyword: "INDEX",
    errorLabel: "Index error",
    requireSqlNotNull: true,
  },
  view: {
    dropKeyword: "VIEW",
    errorLabel: "View error",
    requireSqlNotNull: false,
  },
  trigger: {
    dropKeyword: "TRIGGER",
    errorLabel: "Trigger error",
    requireSqlNotNull: false,
  },
} as const;

/**
 * Restore indexes, views, or triggers sequentially from the attached backup database.
 */
export async function restoreDdlObjects(
  adapter: SqliteAdapter,
  alias: string,
  kind: "index" | "view" | "trigger",
  allowTriggers: boolean,
  skippedTables: string[],
): Promise<void> {
  const cfg = DDL_RESTORE_CONFIG[kind];
  const sqlFilter = cfg.requireSqlNotNull ? "\n       AND sql IS NOT NULL" : "";
  const result = await adapter.executeQuery(
    `SELECT name, sql FROM ${alias}.sqlite_master
     WHERE type='${kind}'${sqlFilter}
     AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'
     ORDER BY name`,
  );

  await (result.rows ?? []).reduce<Promise<void>>(async (chain, row) => {
    await chain;
    const createSql = rowString(row, "sql");
    const name = rowString(row, "name");
    if (!createSql) return;

    try {
      if (kind === "trigger") {
        validateDdl(createSql, kind, name, allowTriggers);
      } else {
        validateDdl(createSql, kind, name);
      }
      const quotedName = quoteSingleIdentifier(name);
      const term = hasTrailingLineComment(createSql) ? "\n;" : ";";
      await adapter.executeScript(
        `DROP ${cfg.dropKeyword} IF EXISTS main.${quotedName};\n${qualifyMainDdl(createSql)}${term}`,
      );
    } catch (e: unknown) {
      skippedTables.push(
        `${name} (${cfg.errorLabel}: ${e instanceof Error ? e.message : String(e).substring(0, 50)})`,
      );
    }
  }, Promise.resolve());
}

/**
 * Reset safety PRAGMAs and detach the temporary backup alias.
 */
export async function cleanupRestoreConnection(
  adapter: SqliteAdapter,
  alias: string,
): Promise<void> {
  // [INVARIANT]: Reset writable_schema/defensive before disabling native unsafeMode, then re-enable foreign_keys and DETACH DATABASE.
  await ["PRAGMA writable_schema = OFF", "PRAGMA defensive = ON"].reduce<
    Promise<void>
  >(async (chain, stmt) => {
    await chain;
    await adapter.rawQuery(stmt, undefined).catch((err: unknown) => {
      logger.warning(`Restore cleanup PRAGMA failed (${stmt})`, {
        module: "SQLITE",
        error: err instanceof Error ? err : new Error(String(err)),
      });
    });
  }, Promise.resolve());

  setNativeUnsafeMode(adapter, false);

  await ["PRAGMA foreign_keys = ON", `DETACH DATABASE ${alias}`].reduce<
    Promise<void>
  >(async (chain, stmt) => {
    await chain;
    await adapter.rawQuery(stmt, undefined).catch((err: unknown) => {
      logger.warning(`Restore cleanup statement failed (${stmt})`, {
        module: "SQLITE",
        error: err instanceof Error ? err : new Error(String(err)),
      });
    });
  }, Promise.resolve());
}
