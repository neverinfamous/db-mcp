import type { IndexInfo, SchemaInfo, TableInfo } from "../../types/index.js";
import { DbMcpError, ErrorCategory } from "../../utils/errors/index.js";
import { quoteIdentifier } from "../../utils/index.js";
import type { NativeSqliteAdapter } from "./native-sqlite-adapter.js";
import { rowString, rowStringOrNull } from "../../utils/row-accessors.js";

/**
 * Get schema information
 */
export async function getSchema(
  adapter: NativeSqliteAdapter,
): Promise<SchemaInfo> {
  const schemaManager = adapter.getSchemaManager();
  if (schemaManager) {
    return schemaManager.getSchema();
  }
  // Fallback if SchemaManager not initialized
  const tables = await adapter.listTables();
  return { tables, indexes: [] };
}

/**
 * List all tables
 */
export async function listTables(
  adapter: NativeSqliteAdapter,
): Promise<TableInfo[]> {
  const schemaManager = adapter.getSchemaManager();
  if (schemaManager) {
    return schemaManager.listTables();
  }
  // Fallback: direct query without caching
  const result = await adapter.executeReadQuery(
    `SELECT name, type, sql FROM sqlite_master
     WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%'
     ORDER BY name`,
  );
  const safeTables: string[] = [];
  const virtualTables: string[] = [];
  const tableMap = new Map<string, TableInfo>();

  for (const row of result.rows ?? []) {
    const name = typeof row["name"] === "string" ? row["name"] : "";
    const type = typeof row["type"] === "string" && row["type"] === "view" ? "view" : "table";
    const sql = typeof row["sql"] === "string" ? row["sql"] : "";
    
    if (name.endsWith("_fts") || name.includes("_fts_")) continue;
    
    const isVirtual = sql.toUpperCase().includes("VIRTUAL TABLE");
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
    const placeholders = safeTables.map(() => "?").join(",");
    
    try {
      const batchedResult = await adapter.executeReadQuery(
        `SELECT 
           m.name as tableName, 
           p.name as columnName, 
           p.type as dataType, 
           p."notnull", 
           p.pk
         FROM sqlite_master m
         LEFT JOIN pragma_table_info(m.name) p
         WHERE m.type IN ('table', 'view') AND m.name IN (${placeholders})
         ORDER BY m.name, p.cid`,
         safeTables
      );

      for (const row of batchedResult.rows ?? []) {
        const tableName = typeof row["tableName"] === "string" ? row["tableName"] : "";
        const columnName = typeof row["columnName"] === "string" ? row["columnName"] : null;
        if (columnName) {
          const tableInfo = tableMap.get(tableName);
          if (tableInfo) {
            tableInfo.columns ??= [];
            tableInfo.columns.push({
              name: columnName,
              type: typeof row["dataType"] === "string" ? row["dataType"] : "UNKNOWN",
              nullable: row["notnull"] === 0,
              primaryKey: row["pk"] === 1,
            });
          }
        }
      }
    } catch {
      // Fallback to sequential queries if batched query fails (e.g., broken views)
      for (const table of safeTables) {
        try {
          const result = await adapter.executeReadQuery(
            `PRAGMA table_info(${quoteIdentifier(table)})`,
          );
          const tableInfo = tableMap.get(table);
          if (tableInfo) {
            tableInfo.columns ??= [];
            for (const row of result.rows ?? []) {
              tableInfo.columns.push({
                name: typeof row["name"] === "string" ? row["name"] : "",
                type: typeof row["type"] === "string" ? row["type"] : "UNKNOWN",
                nullable: row["notnull"] === 0,
                primaryKey: row["pk"] === 1,
              });
            }
          }
        } catch {
          // Ignore errors for individual broken tables/views
        }
      }
    }
  }

  const V_BATCH_SIZE = 10;
  for (let i = 0; i < virtualTables.length; i += V_BATCH_SIZE) {
    const vBatch = virtualTables.slice(i, i + V_BATCH_SIZE);
    const placeholders = vBatch.map(() => "?").join(",");
    
    try {
      const vBatchedResult = await adapter.executeReadQuery(
        `SELECT 
           m.name as tableName, 
           p.name as columnName, 
           p.type as dataType, 
           p."notnull", 
           p.pk
         FROM sqlite_master m
         LEFT JOIN pragma_table_info(m.name) p
         WHERE m.type IN ('table', 'view') AND m.name IN (${placeholders})
         ORDER BY m.name, p.cid`,
         vBatch
      );
      for (const row of vBatchedResult.rows ?? []) {
        const tableName = rowString(row, "tableName");
        const columnName = rowStringOrNull(row, "columnName");
        if (columnName) {
          const tableInfo = tableMap.get(tableName);
          if (tableInfo) {
            tableInfo.columns ??= [];
            tableInfo.columns.push({
              name: columnName,
              type: typeof row["dataType"] === "string" ? row["dataType"] : "UNKNOWN",
              nullable: row["notnull"] === 0,
              primaryKey: row["pk"] === 1,
            });
          }
        }
      }
    } catch {
      for (const vTable of vBatch) {
        try {
          const vResult = await adapter.executeReadQuery(`PRAGMA table_info(${quoteIdentifier(vTable)})`);
          const tableInfo = tableMap.get(vTable);
          if (tableInfo) {
            tableInfo.columns ??= [];
            for (const row of vResult.rows ?? []) {
              tableInfo.columns.push({
                name: typeof row["name"] === "string" ? row["name"] : "",
                type: typeof row["type"] === "string" ? row["type"] : "UNKNOWN",
                nullable: row["notnull"] === 0,
                primaryKey: row["pk"] === 1,
              });
            }
          }
        } catch {
          // Ignore errors from missing virtual table modules
        }
      }
    }
  }

  return Array.from(tableMap.values());
}

/**
 * Describe a table
 */
export async function describeTable(
  adapter: NativeSqliteAdapter,
  tableName: string,
): Promise<TableInfo> {
  const schemaManager = adapter.getSchemaManager();
  if (schemaManager) {
    return schemaManager.describeTable(tableName);
  }
  // Fallback: direct query without caching
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(tableName)) {
    throw new DbMcpError(
      "Invalid table name",
      "SQLITE_INVALID_TABLE",
      ErrorCategory.VALIDATION,
    );
  }
  const result = await adapter.executeReadQuery(
    `PRAGMA table_info("${tableName}")`,
  );
  if (!result.rows || result.rows.length === 0) {
    throw new DbMcpError(
      `Table '${tableName}' does not exist`,
      "SQLITE_TABLE_NOT_FOUND",
      ErrorCategory.RESOURCE,
    );
  }
  return {
    name: tableName,
    type: "table",
    columns: (result.rows ?? []).map((c) => ({
      name: typeof c["name"] === "string" ? c["name"] : "",
      type: typeof c["type"] === "string" ? c["type"] : "",
      nullable: c["notnull"] === 0,
      primaryKey: Number(c["pk"]) > 0,
    })),
  };
}

/**
 * Get indexes, optionally for a specific table
 */
export async function getIndexes(
  adapter: NativeSqliteAdapter,
  table?: string,
): Promise<IndexInfo[]> {
  const schemaManager = adapter.getSchemaManager();
  if (schemaManager) {
    if (table) {
      return schemaManager.getTableIndexes(table);
    }
    return schemaManager.getAllIndexes();
  }
  // Fallback if no schema manager
  const all = await adapter.getAllIndexes();
  if (table) {
    return all.filter((i) => i.tableName === table);
  }
  return all;
}

/**
 * Get all indexes in the database
 */
export async function getAllIndexes(
  adapter: NativeSqliteAdapter,
): Promise<IndexInfo[]> {
  const schemaManager = adapter.getSchemaManager();
  if (schemaManager) {
    return schemaManager.getAllIndexes();
  }
  // Fallback: direct query without caching
  const db = adapter.getDatabase();
  const rawIndexes = db
    .prepare(
      `WITH filtered_indexes AS (
         SELECT name, tbl_name, sql
         FROM sqlite_master
         WHERE type = 'index' 
           AND sql IS NOT NULL
           AND tbl_name NOT GLOB '*_fts'
           AND tbl_name NOT GLOB '*_fts_*'
       )
       SELECT 
         m.name as indexName, 
         m.tbl_name as tableName, 
         m.sql,
         p.name as columnName
       FROM filtered_indexes m
       LEFT JOIN pragma_index_info(m.name) p
       ORDER BY m.name, p.seqno`
    )
    .all();
    
  const rows = Array.isArray(rawIndexes) ? rawIndexes : [];
  const indexMap = new Map<string, IndexInfo>();

  for (const row of rows) {
    if (row === null || typeof row !== "object") continue;
    
    const indexName = "indexName" in row && typeof row.indexName === "string" ? row.indexName : "";
    const tableName = "tableName" in row && typeof row.tableName === "string" ? row.tableName : "";
    const sql = "sql" in row && typeof row.sql === "string" ? row.sql : "";
    const columnName = "columnName" in row && typeof row.columnName === "string" ? row.columnName : null;

    if (!indexName) continue;

    if (!indexMap.has(indexName)) {
      indexMap.set(indexName, {
        name: indexName,
        tableName,
        columns: [],
        unique: sql.toUpperCase().includes("UNIQUE"),
      });
    }

    if (columnName) {
      const idx = indexMap.get(indexName);
      if (idx) {
        idx.columns.push(columnName);
      }
    }
  }

  return Array.from(indexMap.values());
}
