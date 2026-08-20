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
    const name = row["name"] as string;
    const type = row["type"] as "table" | "view";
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
      name: c["name"] as string,
      type: c["type"] as string,
      nullable: c["notnull"] === 0,
      primaryKey: (c["pk"] as number) > 0,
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
  const indexes = db
    .prepare(
      `SELECT name, tbl_name, sql
       FROM sqlite_master
       WHERE type = 'index' AND sql IS NOT NULL
       ORDER BY tbl_name, name`,
    )
    .all() as { name: string; tbl_name: string; sql: string }[];

  return indexes.map((idx) => {
    const indexInfo = db
      .prepare(`PRAGMA index_info("${idx.name}")`)
      .all() as { seqno: number; cid: number; name: string }[];
    return {
      name: idx.name,
      tableName: idx.tbl_name,
      columns: indexInfo.map((col) => col.name),
      unique: idx.sql?.toUpperCase().includes("UNIQUE") ?? false,
    };
  });
}
