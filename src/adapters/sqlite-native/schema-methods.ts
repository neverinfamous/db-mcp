import type { IndexInfo, SchemaInfo, TableInfo } from "../../types/index.js";
import { DbMcpError, ErrorCategory } from "../../utils/errors/index.js";
import type { NativeSqliteAdapter } from "./native-sqlite-adapter.js";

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
    `SELECT name, type FROM sqlite_master
     WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%'
     ORDER BY name`,
  );
  const tables: TableInfo[] = [];
  for (const row of result.rows ?? []) {
    const name = typeof row["name"] === "string" ? row["name"] : "";
    const type = typeof row["type"] === "string" && row["type"] === "view" ? "view" : "table";
    const tableInfo = await adapter.describeTable(name);
    tables.push({ ...tableInfo, type });
  }
  return tables;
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
      `SELECT name, tbl_name, sql
       FROM sqlite_master
       WHERE type = 'index' AND sql IS NOT NULL
       ORDER BY tbl_name, name`,
    )
    .all();
    
  const indexes = Array.isArray(rawIndexes) ? rawIndexes : [];

  return indexes.flatMap((idx: unknown) => {
    if (idx === null || typeof idx !== "object" || !("name" in idx)) return [];
    
    const name = typeof idx.name === "string" ? idx.name : "";
    const tbl_name = "tbl_name" in idx && typeof idx.tbl_name === "string" ? idx.tbl_name : "";
    const sql = "sql" in idx && typeof idx.sql === "string" ? idx.sql : "";

    const rawIndexInfo = db
      .prepare(`PRAGMA index_info("${name}")`)
      .all();
    
    const indexInfo = Array.isArray(rawIndexInfo) ? rawIndexInfo : [];
      
    return [{
      name,
      tableName: tbl_name,
      columns: indexInfo
        .map((col: unknown) => 
          col !== null && typeof col === "object" && "name" in col && typeof col.name === "string" ? col.name : ""
        )
        .filter((n) => n !== ""),
      unique: sql.toUpperCase().includes("UNIQUE"),
    }];
  });
}
