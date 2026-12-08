/**
 * SQL Dump Helper Utilities
 *
 * Extracted from `restore-helpers.ts` and `dump.ts` to keep modules concise,
 * shallow, and free of `no-await-in-loop` warnings.
 */

import type fs from "node:fs";
import type { Database as BetterSqliteDb, Statement as BetterSqliteStatement } from "better-sqlite3";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import { getNativeDatabase } from "../../../native-db.js";
import { ValidationError } from "../../../../../utils/errors/index.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../../utils/index.js";
import { rowString } from "../../../../../utils/row-accessors.js";
import { runAsyncChunkLoop } from "../../../../sqlite-helpers.js";
import { isRecord } from "../../../../../utils/type-guards.js";
import {
  formatSqlValue,
  quoteColumnIdentifier,
  writeToStream,
  hasTrailingLineComment,
} from "./dump-format.js";

export {
  formatSqlValue,
  quoteColumnIdentifier,
  writeToStream,
  hasTrailingLineComment,
};

export interface DumpTableColumnMaps {
  pkColumnsByTable: Map<string, string[]>;
  allColumnsByTable: Map<string, string[]>;
  allColNamesLowerByTable: Map<string, Set<string>>;
}

function recordDumpTableColumns(
  tableName: string,
  rows: Record<string, unknown>[],
  filterHidden: boolean,
  maps: DumpTableColumnMaps,
): void {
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
  maps.allColumnsByTable.set(tableName, cols);
  maps.allColNamesLowerByTable.set(tableName, lowerCols);
  pks.sort((a, b) => a.pk - b.pk);
  maps.pkColumnsByTable.set(
    tableName,
    pks.map((c) => c.name),
  );
}

async function collectUncoveredDumpTableMetadata(
  runMeta: (sql: string, params?: unknown[]) => ReturnType<SqliteAdapter["executeQuery"]>,
  quotedSchema: string,
  uncovered: { name: string; isWithoutRowid: boolean }[],
  maps: DumpTableColumnMaps,
): Promise<void> {
  await uncovered.reduce<Promise<void>>(async (prev, t) => {
    await prev;
    try {
      const xinfo = await runMeta(
        `PRAGMA ${quotedSchema}.table_xinfo(${quoteSingleIdentifier(t.name)})`,
      );
      recordDumpTableColumns(t.name, xinfo.rows ?? [], true, maps);
    } catch {
      try {
        const ti = await runMeta(
          `PRAGMA ${quotedSchema}.table_info(${quoteSingleIdentifier(t.name)})`,
        );
        recordDumpTableColumns(t.name, ti.rows ?? [], false, maps);
      } catch {
        // Ignore if metadata query fails
      }
    }
  }, Promise.resolve());
}

export async function collectDumpTableMetadata(
  adapter: SqliteAdapter,
  tables: { name: string; isWithoutRowid: boolean }[],
  schema = "main",
): Promise<DumpTableColumnMaps> {
  const maps: DumpTableColumnMaps = {
    pkColumnsByTable: new Map<string, string[]>(),
    allColumnsByTable: new Map<string, string[]>(),
    allColNamesLowerByTable: new Map<string, Set<string>>(),
  };
  if (tables.length === 0) return maps;
  const quotedSchema = quoteSingleIdentifier(schema);
  const isMain = schema.toLowerCase() === "main";
  const isTemp = schema.toLowerCase() === "temp";
  const runMeta = (
    sql: string,
    params?: unknown[],
  ): ReturnType<typeof adapter.executeQuery> =>
    isMain ? adapter.executeReadQuery(sql, params) : adapter.executeQuery(sql, params);

  const coveredTables = new Set<string>();
  const BATCH_SIZE = 200;
  const batches: { name: string; isWithoutRowid: boolean }[][] = [];
  for (let i = 0; i < tables.length; i += BATCH_SIZE) {
    batches.push(tables.slice(i, i + BATCH_SIZE));
  }

  const masterTable = isTemp ? "sqlite_temp_master" : `${quotedSchema}.sqlite_master`;
  await batches.reduce<Promise<void>>(async (prev, batch) => {
    await prev;
    const names = batch.map((t) => t.name);
    const placeholders = names.map(() => "?").join(", ");
    try {
      const res = await runMeta(
        `SELECT m.name AS tableName, p.name, p.hidden, p.pk
         FROM ${masterTable} m
         LEFT JOIN pragma_table_xinfo(m.name, ?) p
         WHERE m.type = 'table' AND m.name IN (${placeholders})
         ORDER BY m.name, p.cid`,
        [schema, ...names],
      );
      const grouped = new Map<string, Record<string, unknown>[]>();
      for (const r of res.rows ?? []) {
        const tblName = rowString(r, "tableName");
        if (tblName === "") continue;
        let list = grouped.get(tblName);
        if (list === undefined) {
          list = [];
          grouped.set(tblName, list);
        }
        if (r["name"] !== null && r["name"] !== undefined) {
          list.push(r);
        }
      }
      for (const [tblName, tRows] of grouped) {
        if (tRows.length > 0) {
          recordDumpTableColumns(tblName, tRows, true, maps);
          coveredTables.add(tblName);
        }
      }
    } catch {
      // Fallback per-table below for mocks or SQLite versions without pragma_table_xinfo table-valued function
    }
  }, Promise.resolve());

  const uncovered = tables.filter((t) => !coveredTables.has(t.name));
  if (uncovered.length > 0) {
    await collectUncoveredDumpTableMetadata(runMeta, quotedSchema, uncovered, maps);
  }
  return maps;
}

/**
 * Unquote and validate a user-supplied schema identifier for dump/vacuum tools.
 */
export function validateCleanSchemaIdentifier(
  rawSchema: string,
  suggestion: string,
): string {
  const rawTrimmed = rawSchema.trim();
  const cleanSchema = unquoteIdentifier(rawTrimmed).trim();
  if (cleanSchema === rawTrimmed && rawTrimmed.includes(".")) {
    throw new ValidationError(
      `Invalid schema identifier '${rawSchema}': unquoted dot is not allowed.`,
      "VALIDATION_ERROR",
      { suggestion },
    );
  }
  try {
    quoteSingleIdentifier(cleanSchema);
  } catch (e: unknown) {
    if (e instanceof ValidationError) throw e;
    throw new ValidationError(
      e instanceof Error ? e.message : String(e),
      "VALIDATION_ERROR",
      { suggestion },
    );
  }
  return cleanSchema;
}

export interface DumpTableDescriptor {
  name: string;
  isWithoutRowid: boolean;
  isVirtual?: boolean;
  isFts?: boolean;
}

interface TableDumpState {
  adapter: SqliteAdapter;
  stream: fs.WriteStream;
  getStreamError: () => Error | null;
  runSchemaQuery: (
    sql: string,
    qParams?: unknown[],
  ) => ReturnType<SqliteAdapter["executeQuery"]>;
  tableObj: DumpTableDescriptor;
  quotedTable: string;
  qualifiedMainTable: string;
  colsSelectStr: string;
  rowidCol: string | null;
  rowidAlias: string;
  pkCols: string[];
  useRowid: boolean;
  lastRowid: number | bigint | null;
  lastPkVals: unknown[] | null;
  offset: number;
}

function buildTableDumpBatchQuery(state: TableDumpState, limit: number): {
  query: string;
  queryParams: unknown[];
} {
  const queryParams: unknown[] = [];
  if (state.useRowid && state.rowidCol !== null) {
    let query = `SELECT ${state.rowidCol} as ${state.rowidAlias}, ${state.colsSelectStr} FROM ${state.qualifiedMainTable}`;
    if (state.lastRowid !== null) {
      query += ` WHERE ${state.rowidCol} > ?`;
      queryParams.push(state.lastRowid);
    }
    return {
      query: `${query} ORDER BY ${state.rowidCol} ASC LIMIT ${limit}`,
      queryParams,
    };
  }
  if (
    state.tableObj.isWithoutRowid &&
    state.pkCols.length > 0 &&
    (state.lastPkVals === null ||
      state.lastPkVals.every((v) => v !== null && v !== undefined))
  ) {
    let query = `SELECT ${state.colsSelectStr} FROM ${state.qualifiedMainTable}`;
    if (state.lastPkVals?.length === state.pkCols.length) {
      const cols = state.pkCols.map((c) => quoteColumnIdentifier(c)).join(", ");
      const qs = state.pkCols.map(() => "?").join(", ");
      query += ` WHERE (${cols}) > (${qs})`;
      queryParams.push(...state.lastPkVals);
    }
    const order = state.pkCols
      .map((c) => `${quoteColumnIdentifier(c)} ASC`)
      .join(", ");
    return { query: `${query} ORDER BY ${order} LIMIT ${limit}`, queryParams };
  }
  if (state.pkCols.length > 0) {
    const order = state.pkCols
      .map((c) => `${quoteColumnIdentifier(c)} ASC`)
      .join(", ");
    return {
      query: `SELECT ${state.colsSelectStr} FROM ${state.qualifiedMainTable} ORDER BY ${order} LIMIT ${limit} OFFSET ${state.offset}`,
      queryParams,
    };
  }
  return {
    query: `SELECT ${state.colsSelectStr} FROM ${state.qualifiedMainTable} LIMIT ${limit} OFFSET ${state.offset}`,
    queryParams,
  };
}

function formatInsertRowValues(
  row: Record<string, unknown>,
  keys: string[],
  includeFtsRowid: boolean,
  rowidAlias: string,
): string {
  let valStr = "(";
  let valIdx = 0;
  if (includeFtsRowid) {
    valStr += formatSqlValue(row[rowidAlias]);
    valIdx++;
  }
  for (const k of keys) {
    if (valIdx > 0) valStr += ", ";
    valStr += formatSqlValue(row[k]);
    valIdx++;
  }
  return `${valStr})`;
}

const DUMP_WRITE_BUFFER_CHARS = 65_536;

async function writeBatchInserts(
  state: TableDumpState,
  tableRows: Record<string, unknown>[],
  includeFtsRowid: boolean,
): Promise<void> {
  let insertKeys: string | null = null;
  let valuesInBatch = 0;
  let cachedKeys: string[] | null = null;
  const chunks: string[] = [];
  let bufferedChars = 0;
  const payloads: string[] = [];

  const stageChunk = (str: string): void => {
    chunks.push(str);
    bufferedChars += str.length;
    if (bufferedChars >= DUMP_WRITE_BUFFER_CHARS) {
      payloads.push(chunks.join(""));
      chunks.length = 0;
      bufferedChars = 0;
    }
  };

  for (const row of tableRows) {
    cachedKeys ??= Object.keys(row).filter((k) => k !== state.rowidAlias);
    const keys = cachedKeys;
    if (keys.length === 0 && !includeFtsRowid) continue;

    insertKeys ??= [
      ...(includeFtsRowid ? [quoteColumnIdentifier("rowid")] : []),
      ...keys.map((k) => quoteColumnIdentifier(k)),
    ].join(", ");

    if (valuesInBatch === 0) {
      stageChunk(`INSERT INTO ${state.quotedTable} (${insertKeys}) VALUES `);
    } else {
      stageChunk(", ");
    }

    stageChunk(
      formatInsertRowValues(row, keys, includeFtsRowid, state.rowidAlias),
    );
    valuesInBatch++;

    if (valuesInBatch >= 500) {
      stageChunk(";\n");
      valuesInBatch = 0;
    }
  }

  if (valuesInBatch > 0) {
    chunks.push(";\n");
  }
  if (chunks.length > 0) {
    payloads.push(chunks.join(""));
  }
  await payloads.reduce<Promise<void>>(
    async (prev, payload) => {
      await prev;
      await writeToStream(state.stream, payload, state.getStreamError);
    },
    Promise.resolve(),
  );
}

interface NativeStmtCache {
  nativeDb: BetterSqliteDb | null;
  sql: string | undefined;
  stmt: BetterSqliteStatement | undefined;
}

async function dumpNextTableBatch(
  state: TableDumpState,
  limit: number,
  cache: NativeStmtCache = { nativeDb: getNativeDatabase(state.adapter), sql: undefined, stmt: undefined },
): Promise<void> {
  await runAsyncChunkLoop(async () => {
    const { query, queryParams } = buildTableDumpBatchQuery(state, limit);
    let tableRows: Record<string, unknown>[];
    try {
      if (cache.nativeDb) {
        if (cache.sql !== query || cache.stmt === undefined) {
          cache.sql = query;
          cache.stmt = cache.nativeDb.prepare(query);
          cache.stmt.safeIntegers(true);
        }
        const raw = queryParams.length > 0 ? cache.stmt.all(...queryParams) : cache.stmt.all();
        tableRows = Array.isArray(raw) ? raw.filter(isRecord) : [];
      } else {
        const tableResult = await state.runSchemaQuery(query, queryParams);
        tableRows = tableResult.rows ?? [];
      }
    } catch (queryErr) {
      if (state.tableObj.isVirtual) return false;
      throw queryErr;
    }

    if (tableRows.length === 0) return false;
    const lastRow = tableRows[tableRows.length - 1];
    if (lastRow) {
      const lastRowidValue = lastRow[state.rowidAlias];
      if (
        state.useRowid &&
        (typeof lastRowidValue === "number" || typeof lastRowidValue === "bigint")
      ) {
        state.lastRowid = lastRowidValue;
      } else if (state.useRowid) {
        state.useRowid = false;
      } else if (state.tableObj.isWithoutRowid && state.pkCols.length > 0) {
        state.lastPkVals = state.pkCols.map((c) => lastRow[c]);
      }
    }

    const includeFtsRowid = Boolean(
      state.tableObj.isFts && state.useRowid && state.rowidCol === "rowid",
    );
    await writeBatchInserts(state, tableRows, includeFtsRowid);
    if (tableRows.length < limit) return false;
    state.offset += limit;
    return true;
  });
}

export async function dumpSingleTableData(
  adapter: SqliteAdapter,
  stream: fs.WriteStream,
  getStreamError: () => Error | null,
  runSchemaQuery: (
    sql: string,
    qParams?: unknown[],
  ) => ReturnType<SqliteAdapter["executeQuery"]>,
  tableObj: DumpTableDescriptor,
  quotedTargetSchema: string,
  metadata: DumpTableColumnMaps,
): Promise<void> {
  const table = tableObj.name;
  const quotedTable = quoteSingleIdentifier(table);
  const qualifiedMainTable = `${quotedTargetSchema}.${quotedTable}`;

  if (table === "sqlite_sequence" || table.startsWith("sqlite_stat")) {
    const prefix = table.startsWith("sqlite_stat")
      ? "ANALYZE sqlite_master;\n"
      : "";
    await writeToStream(
      stream,
      `${prefix}DELETE FROM ${quotedTable};\n`,
      getStreamError,
    );
  }

  const lowerCols = metadata.allColNamesLowerByTable.get(table) ?? new Set();
  const rowidCol = tableObj.isWithoutRowid
    ? null
    : (["rowid", "_rowid_", "oid"].find((c) => !lowerCols.has(c)) ?? null);
  const tableCols = metadata.allColumnsByTable.get(table);
  const colsSelectStr =
    tableCols && tableCols.length > 0
      ? tableCols.map((c) => quoteColumnIdentifier(c)).join(", ")
      : "*";

  await dumpNextTableBatch(
    {
      adapter,
      stream,
      getStreamError,
      runSchemaQuery,
      tableObj,
      quotedTable,
      qualifiedMainTable,
      colsSelectStr,
      rowidCol,
      rowidAlias: `__sys_rowid_${Math.floor(Math.random() * 100000000)}`,
      pkCols: metadata.pkColumnsByTable.get(table) ?? [],
      useRowid: rowidCol !== null,
      lastRowid: null,
      lastPkVals: null,
      offset: 0,
    },
    5000,
  );
}
