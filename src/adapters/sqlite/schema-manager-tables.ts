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

export async function fetchTableListAndWarmCache(
  executor: QueryExecutor,
  setCache: (key: string, data: unknown) => void,
): Promise<TableInfo[]> {
  const rawTablesResult = await executor.executeReadQuery(
    `SELECT name, type, sql FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name`,
  );

  const tableMap = new Map<string, TableInfo>();
  const safeTables: string[] = [];
  const virtualTables: string[] = [];

  // First pass: identify FTS5 virtual tables to accurately find their shadow tables
  const ftsTables = new Set<string>();
  for (const row of rawTablesResult.rows ?? []) {
    const name = rowString(row, "name");
    const sql = rowString(row, "sql");
    const strippedSql = sql.replace(
      /^(?:\s*(?:--[^\r\n]*(?:\r?\n|$)|\/\*[\s\S]*?\*\/))*\s*/,
      "",
    );
    if (
      /^CREATE\s+VIRTUAL\s+TABLE\b/i.test(strippedSql) &&
      extractVirtualTableModule(sql).toLowerCase() === "fts5"
    ) {
      ftsTables.add(name);
    }
  }

  for (const row of rawTablesResult.rows ?? []) {
    const name = rowString(row, "name");
    const type = row["type"] === "view" ? "view" : "table";
    const sql = rowString(row, "sql");
    const strippedSql = sql.replace(
      /^(?:\s*(?:--[^\r\n]*(?:\r?\n|$)|\/\*[\s\S]*?\*\/))*\s*/,
      "",
    );

    const isVirtual = /^CREATE\s+VIRTUAL\s+TABLE\b/i.test(strippedSql);

    // Determine if this is a shadow table for an FTS5 table
    let isShadowTable = false;
    for (const suffix of ["_data", "_idx", "_content", "_docsize", "_config"]) {
      if (name.endsWith(suffix)) {
        const baseName = name.slice(0, -suffix.length);
        if (ftsTables.has(baseName)) {
          isShadowTable = true;
          break;
        }
      }
    }

    // Hide FTS tables and their shadow tables
    if (ftsTables.has(name) || isShadowTable) continue;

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

  if (safeTables.length > 0) {
    const S_BATCH_SIZE = 500;
    for (let i = 0; i < safeTables.length; i += S_BATCH_SIZE) {
      const sBatch = safeTables.slice(i, i + S_BATCH_SIZE);
      const placeholders = sBatch.map(() => "?").join(",");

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
          sBatch,
        );

        for (const row of batchedResult.rows ?? []) {
          const tableName = rowString(row, "tableName");
          const columnName = rowStringOrNull(row, "columnName");
          if (columnName) {
            const hidden = rowNumber(row, "hidden");
            if (hidden === 1) continue;
            const tableInfo = tableMap.get(tableName);
            if (tableInfo) {
              tableInfo.columns ??= [];
              tableInfo.columns.push({
                name: columnName,
                type: rowString(row, "dataType", "UNKNOWN"),
                nullable: row["notnull"] === 0,
                primaryKey: rowNumber(row, "pk") > 0,
                pkIndex: rowNumber(row, "pk"),
                defaultValue: row["dflt_value"],
                ...(hidden === 2 || hidden === 3 ? { generated: true } : {}),
              });
            }
          }
        }
      } catch {
        // Fallback to sequential queries if batched query fails (e.g., broken views)
        for (const table of sBatch) {
          try {
            const result = await executor.executeReadQuery(
              `PRAGMA main.table_xinfo(${quoteSingleIdentifier(table)})`,
            );
            const tableInfo = tableMap.get(table);
            if (tableInfo) {
              tableInfo.columns ??= [];
              for (const row of result.rows ?? []) {
                const hidden = rowNumber(row, "hidden");
                if (hidden === 1) continue;
                tableInfo.columns.push({
                  name: rowString(row, "name"),
                  type: rowString(row, "type", "UNKNOWN"),
                  nullable: row["notnull"] === 0,
                  primaryKey: rowNumber(row, "pk") > 0,
                  pkIndex: rowNumber(row, "pk"),
                  defaultValue: row["dflt_value"],
                  ...(hidden === 2 || hidden === 3 ? { generated: true } : {}),
                });
              }
            }
          } catch {
            // Ignore errors for individual broken tables/views
          }
        }
      }
    }
  }

  // Process virtual tables in small chunks to avoid N+1 queries, with fallback to individual
  const V_BATCH_SIZE = 10;
  for (let i = 0; i < virtualTables.length; i += V_BATCH_SIZE) {
    const vBatch = virtualTables.slice(i, i + V_BATCH_SIZE);
    const placeholders = vBatch.map(() => "?").join(",");

    try {
      const vBatchedResult = await executor.executeReadQuery(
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
        vBatch,
      );
      for (const row of vBatchedResult.rows ?? []) {
        const tableName = rowString(row, "tableName");
        const columnName = rowStringOrNull(row, "columnName");
        if (columnName) {
          if (rowNumber(row, "hidden") === 1) continue;
          const tableInfo = tableMap.get(tableName);
          if (tableInfo) {
            tableInfo.columns ??= [];
            tableInfo.columns.push({
              name: columnName,
              type: rowString(row, "dataType", "UNKNOWN"),
              nullable: row["notnull"] === 0,
              primaryKey: rowNumber(row, "pk") > 0,
              pkIndex: rowNumber(row, "pk"),
              defaultValue: row["dflt_value"],
            });
          }
        }
      }
    } catch {
      // Fallback to individual sequential queries
      for (const vTable of vBatch) {
        try {
          const vResult = await executor.executeReadQuery(
            `PRAGMA main.table_xinfo(${quoteSingleIdentifier(vTable)})`,
          );
          const tableInfo = tableMap.get(vTable);
          if (tableInfo) {
            tableInfo.columns ??= [];
            for (const row of vResult.rows ?? []) {
              if (rowNumber(row, "hidden") === 1) continue;
              tableInfo.columns.push({
                name: rowString(row, "name"),
                type: rowString(row, "type", "UNKNOWN"),
                nullable: row["notnull"] === 0,
                primaryKey: rowNumber(row, "pk") > 0,
                pkIndex: rowNumber(row, "pk"),
                defaultValue: row["dflt_value"],
              });
            }
          }
        } catch {
          // Ignore errors from missing virtual table modules (e.g. fts5 or spatialite in WASM)
        }
      }
    }
  }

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

  // Warm up individual table caches
  for (const table of tables) {
    if (!tempNamesLower.has(table.name.toLowerCase())) {
      setCache(`table_${table.name}`, table);
    }
  }

  return tables;
}
