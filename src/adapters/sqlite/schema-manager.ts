/**
 * SQLite Schema Manager
 *
 * Provides TTL-based caching for schema metadata operations.
 * Ported from mysql-mcp's SchemaManager pattern.
 */

import type {
  QueryResult,
  TableInfo,
  SchemaInfo,
  IndexInfo,
} from "../../types/index.js";
import { parseTableReference, unquoteIdentifier } from "../../utils/index.js";
import { metrics } from "../../observability/metrics.js";
import { rowString, rowStringOrNull } from "../../utils/row-accessors.js";
import { isRecord } from "../../utils/type-guards.js";
import { fetchTableListAndWarmCache } from "./schema-manager-tables.js";
import { describeTableMetadata } from "./schema-manager-describe.js";

function isTableInfo(val: unknown): val is TableInfo {
  return (
    isRecord(val) &&
    typeof val["name"] === "string" &&
    (val["type"] === "table" ||
      val["type"] === "view" ||
      val["type"] === "materialized_view")
  );
}

function isTableInfoArray(val: unknown): val is TableInfo[] {
  return Array.isArray(val) && val.every(isTableInfo);
}

function isIndexInfo(val: unknown): val is IndexInfo {
  return (
    isRecord(val) &&
    typeof val["name"] === "string" &&
    typeof val["tableName"] === "string" &&
    Array.isArray(val["columns"]) &&
    typeof val["unique"] === "boolean"
  );
}

function isIndexInfoArray(val: unknown): val is IndexInfo[] {
  return Array.isArray(val) && val.every(isIndexInfo);
}

function isSchemaInfo(val: unknown): val is SchemaInfo {
  return isRecord(val) && isTableInfoArray(val["tables"]);
}

export interface QueryExecutor {
  executeReadQuery(sql: string, params?: unknown[]): Promise<QueryResult>;
}

/**
 * Default cache TTL in milliseconds (configurable via METADATA_CACHE_TTL_MS env var)
 * Aligns with mysql-mcp's 30s default metadata cache TTL.
 */
const DEFAULT_CACHE_TTL_MS = 30000;

/**
 * Parse cache TTL in milliseconds from `METADATA_CACHE_TTL_MS`, falling back
 * safely to 30000ms for unset, negative, or non-numeric values.
 */
export function parseCacheTtlMs(raw: string | undefined): number {
  if (raw === undefined) return DEFAULT_CACHE_TTL_MS;
  const trimmed = raw.trim();
  if (trimmed === "" || !/^\d+$/.test(trimmed)) return DEFAULT_CACHE_TTL_MS;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) ? parsed : DEFAULT_CACHE_TTL_MS;
}

interface CacheEntry<T> {
  data: T;
  timestamp: number;
}

/**
 * SchemaManager provides cached access to database schema metadata.
 * Reduces repeated schema queries during tool/resource invocations.
 */
export class SchemaManager {
  private metadataCache = new Map<string, CacheEntry<unknown>>();
  private cacheTtlMs: number;

  constructor(private executor: QueryExecutor) {
    this.cacheTtlMs = parseCacheTtlMs(process.env["METADATA_CACHE_TTL_MS"]);
  }

  /**
   * Get cached value if not expired
   */
  private getCached(key: string): unknown {
    const entry = this.metadataCache.get(key);
    if (!entry) {
      metrics.recordCacheMiss();
      return undefined;
    }
    if (
      this.cacheTtlMs === 0 ||
      Date.now() - entry.timestamp >= this.cacheTtlMs
    ) {
      this.metadataCache.delete(key);
      metrics.recordCacheEviction();
      metrics.recordCacheMiss();
      metrics.setCacheItems(this.metadataCache.size);
      return undefined;
    }
    metrics.recordCacheHit();
    return entry.data;
  }

  /**
   * Set cache value
   */
  private setCache(key: string, data: unknown): void {
    this.metadataCache.set(key, { data, timestamp: Date.now() });
    metrics.setCacheItems(this.metadataCache.size);
  }

  /**
   * Clear all cached metadata (useful after DDL operations)
   */
  clearCache(): void {
    const evicted = this.metadataCache.size;
    this.metadataCache.clear();
    if (evicted > 0) {
      for (let i = 0; i < evicted; i++) {
        metrics.recordCacheEviction();
      }
      metrics.setCacheItems(0);
    }
  }

  /**
   * Clear cache for a specific table
   */
  clearTableCache(tableName: string): void {
    const sizeBefore = this.metadataCache.size;
    const unquoted = unquoteIdentifier(tableName).toLowerCase();
    const parsed = parseTableReference(tableName);
    const baseLower = parsed.table.toLowerCase();
    this.metadataCache.delete(`table_${tableName}`);
    for (const key of this.metadataCache.keys()) {
      if (key.startsWith("table_")) {
        const cachedRaw = key.slice(6);
        const cachedName = unquoteIdentifier(cachedRaw).toLowerCase();
        const cachedParsed = parseTableReference(cachedRaw);
        const cachedBaseLower = cachedParsed.table.toLowerCase();
        if (
          cachedName === unquoted ||
          cachedName === baseLower ||
          cachedBaseLower === baseLower ||
          cachedName.endsWith(`.${unquoted}`) ||
          cachedName.endsWith(`.${baseLower}`)
        ) {
          this.metadataCache.delete(key);
        }
      }
    }
    this.metadataCache.delete("tables");
    this.metadataCache.delete("schema");
    this.metadataCache.delete("raw_tables");
    this.metadataCache.delete("all_indexes");

    const evicted = sizeBefore - this.metadataCache.size;
    if (evicted > 0) {
      for (let i = 0; i < evicted; i++) {
        metrics.recordCacheEviction();
      }
      metrics.setCacheItems(this.metadataCache.size);
    }
  }

  /**
   * Get the current cache TTL in milliseconds
   */
  getCacheTtl(): number {
    return this.cacheTtlMs;
  }

  /**
   * Get all raw user table names (cached, skips sqlite_master metadata)
   */
  async getRawTableNames(): Promise<string[]> {
    const cached: unknown = this.getCached("raw_tables");
    if (Array.isArray(cached)) {
      const cachedNames: unknown[] = cached;
      if (cachedNames.every((t): t is string => typeof t === "string")) {
        return cachedNames;
      }
    }

    const result = await this.executor.executeReadQuery(
      `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_mcp\\_%' ESCAPE '\\' ORDER BY name`,
    );

    const rows = result.rows ?? [];
    const n = rows.length;
    const tables: string[] = [];
    for (let i = 0; i < n; i++) {
      const row = rows[i];
      if (row) tables.push(rowString(row, "name"));
    }
    this.setCache("raw_tables", tables);
    return tables;
  }

  /**
   * Get full database schema (cached)
   */
  async getSchema(): Promise<SchemaInfo> {
    const cached: unknown = this.getCached("schema");
    if (isSchemaInfo(cached)) return cached;

    const tables = await this.listTables();
    const indexes = await this.getAllIndexes();

    const schema: SchemaInfo = { tables, indexes };
    this.setCache("schema", schema);
    return schema;
  }

  async listTables(): Promise<TableInfo[]> {
    const cached: unknown = this.getCached("tables");
    if (isTableInfoArray(cached)) return cached;

    const tables = await fetchTableListAndWarmCache(
      this.executor,
      (key, data) => {
        this.setCache(key, data);
      },
    );

    this.setCache("tables", tables);
    return tables;
  }

  /**
   * Describe a table's structure (cached per table)
   */
  async describeTable(tableName: string): Promise<TableInfo> {
    const cacheKey = `table_${tableName}`;
    const cached: unknown = this.getCached(cacheKey);
    if (isTableInfo(cached)) return cached;

    const tableInfo = await describeTableMetadata(this.executor, tableName);
    this.setCache(cacheKey, tableInfo);
    return tableInfo;
  }

  async getAllIndexes(): Promise<IndexInfo[]> {
    const cached: unknown = this.getCached("all_indexes");
    if (isIndexInfoArray(cached)) return cached;

    // Single query to get all index metadata and columns, avoiding N+1
    const result = await this.executor.executeReadQuery(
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
       LEFT JOIN pragma_index_info(m.name, 'main') p
       ORDER BY m.name, p.seqno`,
    );

    const rows = result.rows ?? [];
    const indexMap = new Map<string, IndexInfo>();

    for (const row of rows) {
      const indexName = rowString(row, "indexName");
      const tableName = rowString(row, "tableName");
      const sql = rowString(row, "sql");
      const columnName = rowStringOrNull(row, "columnName");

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

    const indexes = Array.from(indexMap.values());
    this.setCache("all_indexes", indexes);
    return indexes;
  }

  /**
   * Get indexes for a specific table (uses cached all_indexes)
   */
  async getTableIndexes(tableName: string): Promise<IndexInfo[]> {
    const allIndexes = await this.getAllIndexes();
    return allIndexes.filter((idx) => idx.tableName === tableName);
  }
}
