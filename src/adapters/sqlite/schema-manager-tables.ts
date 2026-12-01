/**
 * SQLite Schema Manager - Table List & Cache Warming
 */

import type { TableInfo } from "../../types/index.js";
import type { QueryExecutor } from "./schema-manager.js";
import { quoteSingleIdentifier } from "../../utils/index.js";
import {
  rowNumber,
  rowString,
  rowStringOrNull,
} from "../../utils/row-accessors.js";
import { extractVirtualTableModule } from "./tools/virtual/helpers.js";

const FTS_SHADOW_SUFFIXES = [
  "_data",
  "_idx",
  "_content",
  "_docsize",
  "_config",
  "_segments",
  "_segdir",
  "_stat",
];
const RTREE_SHADOW_SUFFIXES = ["_node", "_parent", "_rowid"];

/** Identify FTS5 virtual tables and all FTS/R-Tree/Geopoly shadow table names from sqlite_master rows. */
export function collectShadowTablesFromMasterRows(
  rows: Record<string, unknown>[],
): { fts5Tables: Set<string>; shadowTablesLower: Set<string> } {
  const fts5Tables = new Set<string>();
  const shadowTablesLower = new Set<string>();
  for (const row of rows) {
    const name = rowString(row, "name");
    const sql = rowString(row, "sql");
    const strippedSql = sql.replace(
      /^(?:\s*(?:--[^\r\n]*(?:\r?\n|$)|\/\*[^*]*(?:\*(?!\/)[^*]*)*\*\/))*\s*/,
      "",
    );
    if (!/^CREATE\s+VIRTUAL\s+TABLE\b/i.test(strippedSql)) continue;
    const baseLower = name.toLowerCase();
    const moduleName = extractVirtualTableModule(sql).toLowerCase();
    if (moduleName.startsWith("fts")) {
      if (moduleName === "fts5") {
        fts5Tables.add(name);
      }
      for (const suffix of FTS_SHADOW_SUFFIXES) {
        shadowTablesLower.add(`${baseLower}${suffix}`);
      }
    } else if (
      moduleName === "rtree" ||
      moduleName === "rtree_i32" ||
      moduleName === "geopoly"
    ) {
      for (const suffix of RTREE_SHADOW_SUFFIXES) {
        shadowTablesLower.add(`${baseLower}${suffix}`);
      }
    }
  }
  return { fts5Tables, shadowTablesLower };
}

function buildInitialTableMap(rows: Record<string, unknown>[]): {
  tableMap: Map<string, TableInfo>;
  safeTables: string[];
  virtualTables: string[];
} {
  const tableMap = new Map<string, TableInfo>();
  const safeTables: string[] = [];
  const virtualTables: string[] = [];

  const { fts5Tables, shadowTablesLower } =
    collectShadowTablesFromMasterRows(rows);

  for (const row of rows) {
    const name = rowString(row, "name");
    const type = row["type"] === "view" ? "view" : "table";
    const sql = rowString(row, "sql");
    const strippedSql = sql.replace(
      /^(?:\s*(?:--[^\r\n]*(?:\r?\n|$)|\/\*[^*]*(?:\*(?!\/)[^*]*)*\*\/))*\s*/,
      "",
    );
    const isVirtual = /^CREATE\s+VIRTUAL\s+TABLE\b/i.test(strippedSql);

    if (fts5Tables.has(name) || shadowTablesLower.has(name.toLowerCase())) {
      continue;
    }

    const unquotedNoComments =
      type === "table" && !isVirtual
        ? sql.replace(
            /('(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|--[^\r\n]*|\/\*[\s\S]*?\*\/)/g,
            " ",
          )
        : "";
    const lastParenIdx = unquotedNoComments.lastIndexOf(")");
    const tableOptionsSuffix =
      lastParenIdx !== -1 ? unquotedNoComments.slice(lastParenIdx + 1) : "";
    const strict = /\bSTRICT\b/i.test(tableOptionsSuffix);
    const withoutRowid = /\bWITHOUT\s+ROWID\b/i.test(tableOptionsSuffix);

    tableMap.set(name, { name, type, strict, withoutRowid, columns: [] });
    if (isVirtual) {
      virtualTables.push(name);
    } else {
      safeTables.push(name);
    }
  }

  return { tableMap, safeTables, virtualTables };
}

function appendColumnFromRow(
  tableMap: Map<string, TableInfo>,
  tableName: string,
  columnName: string | null,
  row: Record<string, unknown>,
  typeField: string,
  includeGenerated: boolean,
): void {
  if (!columnName) return;
  const hidden = rowNumber(row, "hidden");
  if (hidden === 1) return;
  const tableInfo = tableMap.get(tableName);
  if (!tableInfo) return;
  tableInfo.columns ??= [];
  tableInfo.columns.push({
    name: columnName,
    type: rowString(row, typeField, "UNKNOWN"),
    nullable: row["notnull"] === 0,
    primaryKey: rowNumber(row, "pk") > 0,
    pkIndex: rowNumber(row, "pk"),
    defaultValue: row["dflt_value"],
    ...(includeGenerated && (hidden === 2 || hidden === 3)
      ? { generated: true }
      : {}),
  });
}

async function populateBatchSequentially(
  executor: QueryExecutor,
  tableMap: Map<string, TableInfo>,
  batch: string[],
  includeGenerated: boolean,
): Promise<void> {
  await batch.reduce<Promise<void>>(async (prev, table) => {
    await prev;
    try {
      const result = await executor.executeReadQuery(
        `PRAGMA main.table_xinfo(${quoteSingleIdentifier(table)})`,
      );
      for (const row of result.rows ?? []) {
        appendColumnFromRow(
          tableMap,
          table,
          rowStringOrNull(row, "name"),
          row,
          "type",
          includeGenerated,
        );
      }
    } catch {
      // Ignore errors for individual broken tables/views or missing virtual table modules
    }
  }, Promise.resolve());
}

async function populateBatchColumns(
  executor: QueryExecutor,
  tableMap: Map<string, TableInfo>,
  batch: string[],
  includeGenerated: boolean,
): Promise<void> {
  const placeholders = batch.map(() => "?").join(",");
  try {
    const batchedResult = await executor.executeReadQuery(
      `SELECT 
         m.name as tableName, 
         p.name as columnName, 
         p.type as dataType, 
         p."notnull", 
         p.pk, 
         p.dflt_value,
         p.hidden
       FROM sqlite_master m
       LEFT JOIN pragma_table_xinfo(m.name, 'main') p
       WHERE m.type IN ('table', 'view') AND m.name IN (${placeholders})
       ORDER BY m.name, p.cid`,
      batch,
    );
    for (const row of batchedResult.rows ?? []) {
      appendColumnFromRow(
        tableMap,
        rowString(row, "tableName"),
        rowStringOrNull(row, "columnName"),
        row,
        "dataType",
        includeGenerated,
      );
    }
  } catch {
    await populateBatchSequentially(executor, tableMap, batch, includeGenerated);
  }
}

async function populateTableColumnsInBatches(
  executor: QueryExecutor,
  tableMap: Map<string, TableInfo>,
  tables: string[],
  batchSize: number,
  includeGenerated: boolean,
): Promise<void> {
  const batches: string[][] = [];
  for (let i = 0; i < tables.length; i += batchSize) {
    batches.push(tables.slice(i, i + batchSize));
  }
  await batches.reduce<Promise<void>>(async (prev, batch) => {
    await prev;
    await populateBatchColumns(executor, tableMap, batch, includeGenerated);
  }, Promise.resolve());
}

export async function fetchTableListAndWarmCache(
  executor: QueryExecutor,
  setCache: (key: string, data: TableInfo) => void,
): Promise<TableInfo[]> {
  const rawTablesResult = await executor.executeReadQuery(
    `SELECT name, type, sql FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name`,
  );

  const { tableMap, safeTables, virtualTables } = buildInitialTableMap(
    rawTablesResult.rows ?? [],
  );

  await populateTableColumnsInBatches(executor, tableMap, safeTables, 500, true);
  await populateTableColumnsInBatches(
    executor,
    tableMap,
    virtualTables,
    10,
    false,
  );

  const tables = Array.from(tableMap.values());

  // Check temp tables/views so we don't warm unqualified cache keys for shadowed main tables
  const tempNamesLower = new Set<string>();
  try {
    const tempRes = await executor.executeReadQuery(
      "SELECT name FROM sqlite_temp_master WHERE type IN ('table', 'view')",
    );
    for (const r of tempRes.rows ?? []) {
      const tempName = rowString(r, "name");
      if (tempName !== "") {
        tempNamesLower.add(tempName.toLowerCase());
      }
    }
  } catch {
    // Ignore if sqlite_temp_master is unavailable
  }

  for (const table of tables) {
    if (!tempNamesLower.has(table.name.toLowerCase())) {
      setCache(`table_${table.name}`, table);
    }
  }

  return tables;
}
