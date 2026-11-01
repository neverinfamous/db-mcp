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
  ColumnInfo,
} from "../../types/index.js";
import { DbMcpError, ErrorCategory, suggestTableName } from "../../utils/errors/index.js";
import { quoteSingleIdentifier, parseTableReference, unquoteIdentifier } from "../../utils/index.js";
import { metrics } from "../../observability/metrics.js";
import { rowNumber, rowString, rowStringOrNull } from "../../utils/row-accessors.js";
import { extractVirtualTableModule } from "./tools/virtual/helpers.js";

export interface QueryExecutor {
  executeReadQuery(sql: string, params?: unknown[]): Promise<QueryResult>;
}

/**
 * Default cache TTL in milliseconds (configurable via METADATA_CACHE_TTL_MS env var)
 * SQLite is embedded/local, so 5s default (vs mysql-mcp's 30s for network latency)
 */
const DEFAULT_CACHE_TTL_MS = parseInt(
  process.env["METADATA_CACHE_TTL_MS"] ?? "30000",
  10,
);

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
  private cacheTtlMs = DEFAULT_CACHE_TTL_MS;

  constructor(private executor: QueryExecutor) {}

  /**
   * Get cached value if not expired
   */
  private getCached(key: string): unknown {
    const entry = this.metadataCache.get(key);
    if (!entry) {
      metrics.recordCacheMiss();
      return undefined;
    }
    if (Date.now() - entry.timestamp > this.cacheTtlMs) {
      this.metadataCache.delete(key);
      metrics.recordCacheEviction();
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
    const cached = this.getCached("schema") as SchemaInfo | undefined;
    if (cached) return cached;

    const tables = await this.listTables();
    const indexes = await this.getAllIndexes();

    const schema: SchemaInfo = { tables, indexes };
    this.setCache("schema", schema);
    return schema;
  }

  async listTables(): Promise<TableInfo[]> {
    const cached = this.getCached("tables") as TableInfo[] | undefined;
    if (cached) return cached;

    const rawTablesResult = await this.executor.executeReadQuery(
      `SELECT name, type, sql FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name`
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
        // Create a bindable string of ?, ?, ?
        const placeholders = sBatch.map(() => "?").join(",");
        
        try {
          const batchedResult = await this.executor.executeReadQuery(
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
             sBatch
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
              const result = await this.executor.executeReadQuery(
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
        const vBatchedResult = await this.executor.executeReadQuery(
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
           vBatch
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
            const vResult = await this.executor.executeReadQuery(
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
      const tempRes = await this.executor.executeReadQuery(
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
        this.setCache(`table_${table.name}`, table);
      }
    }

    this.setCache("tables", tables);
    return tables;
  }

  /**
   * Describe a table's structure (cached per table)
   */
  async describeTable(tableName: string): Promise<TableInfo> {
    const cacheKey = `table_${tableName}`;
    const cached = this.getCached(cacheKey) as TableInfo | undefined;
    if (cached) return cached;

    const unquoted = unquoteIdentifier(tableName);
    let parsed = parseTableReference(tableName);
    if (parsed.schema === "") {
      parsed = { table: unquoted };
    }

    const queryPragma = async (target: {
      schema?: string;
      table: string;
    }): Promise<QueryResult> => {
      const tbl = quoteSingleIdentifier(target.table);
      const xinfoSql = target.schema
        ? `PRAGMA ${quoteSingleIdentifier(target.schema)}.table_xinfo(${tbl})`
        : `PRAGMA table_xinfo(${tbl})`;
      let res = await this.executor.executeReadQuery(xinfoSql);
      if (!res.rows || res.rows.length === 0) {
        const infoSql = target.schema
          ? `PRAGMA ${quoteSingleIdentifier(target.schema)}.table_info(${tbl})`
          : `PRAGMA table_info(${tbl})`;
        res = await this.executor.executeReadQuery(infoSql);
      }
      return res;
    };

    let result: QueryResult;
    try {
      result = await queryPragma(parsed);
    } catch {
      result = { rows: [], columns: [] };
    }

    // If schema-qualified lookup returned 0 rows, check whether tableName is a literal dotted table/view name
    if ((!result.rows || result.rows.length === 0) && parsed.schema) {
      let resolvedLiteralSchema: string | undefined;
      let resolvedLiteral = false;
      try {
        const tempCheck = await this.executor.executeReadQuery(
          "SELECT 1 FROM sqlite_temp_master WHERE type IN ('table', 'view') AND name = ? COLLATE NOCASE",
          [unquoted],
        );
        if ((tempCheck.rows?.length ?? 0) > 0) {
          resolvedLiteralSchema = "temp";
          resolvedLiteral = true;
        }
      } catch {
        // ignore
      }
      if (!resolvedLiteral) {
        try {
          const mainCheck = await this.executor.executeReadQuery(
            "SELECT 1 FROM sqlite_master WHERE type IN ('table', 'view') AND name = ? COLLATE NOCASE",
            [unquoted],
          );
          if ((mainCheck.rows?.length ?? 0) > 0) {
            resolvedLiteralSchema = "main";
            resolvedLiteral = true;
          }
        } catch {
          // ignore
        }
      }
      if (!resolvedLiteral) {
        try {
          const dbList = await this.executor.executeReadQuery(
            "PRAGMA database_list",
          );
          for (const dbRow of dbList.rows ?? []) {
            const dbName = rowString(dbRow, "name");
            if (!dbName || dbName.toLowerCase() === "main" || dbName.toLowerCase() === "temp") {
              continue;
            }
            const auxCheck = await this.executor.executeReadQuery(
              `SELECT 1 FROM ${quoteSingleIdentifier(dbName)}.sqlite_master WHERE type IN ('table', 'view') AND name = ? COLLATE NOCASE`,
              [unquoted],
            );
            if ((auxCheck.rows?.length ?? 0) > 0) {
              resolvedLiteralSchema = dbName;
              resolvedLiteral = true;
              break;
            }
          }
        } catch {
          // ignore
        }
      }

      if (resolvedLiteral && resolvedLiteralSchema !== undefined) {
        parsed = { schema: resolvedLiteralSchema, table: unquoted };
        try {
          result = await queryPragma(parsed);
        } catch {
          result = { rows: [], columns: [] };
        }
      }
    } else if (!result.rows || result.rows.length === 0) {
      const innerParsed = parseTableReference(parsed.table);
      if (
        innerParsed.schema !== undefined &&
        innerParsed.schema.trim() !== "" &&
        innerParsed.table.trim() !== ""
      ) {
        try {
          const innerRes = await queryPragma(innerParsed);
          if (innerRes.rows && innerRes.rows.length > 0) {
            parsed = innerParsed;
            result = innerRes;
          }
        } catch {
          // ignore
        }
      }
    }

    const safeTable = quoteSingleIdentifier(parsed.table);

    if (!result.rows || result.rows.length === 0) {
      let tablesResult;
      if (parsed.schema) {
        try {
          const masterTbl =
            parsed.schema.toLowerCase() === "temp"
              ? "sqlite_temp_master"
              : `${quoteSingleIdentifier(parsed.schema)}.sqlite_master`;
          tablesResult = await this.executor.executeReadQuery(
            `SELECT name FROM ${masterTbl} WHERE type IN ('table', 'view')`,
          );
        } catch {
          tablesResult = await this.executor.executeReadQuery(
            "SELECT name FROM sqlite_master WHERE type IN ('table', 'view')",
          );
        }
      } else {
        try {
          tablesResult = await this.executor.executeReadQuery(
            "SELECT name FROM sqlite_master WHERE type IN ('table', 'view') UNION ALL SELECT name FROM sqlite_temp_master WHERE type IN ('table', 'view')",
          );
        } catch {
          tablesResult = await this.executor.executeReadQuery(
            "SELECT name FROM sqlite_master WHERE type IN ('table', 'view')",
          );
        }
      }
      const allTables = (tablesResult.rows ?? []).map((r) => rowString(r, "name"));

      const parsedTableName = parsed.table;

      if (!allTables.some((t) => t.toLowerCase() === parsedTableName.toLowerCase())) {
        const displayTableName =
          tableName.startsWith('"') && tableName.endsWith('"')
            ? parsedTableName
            : tableName;
        let suggestion = suggestTableName(parsedTableName, allTables);
        if (!suggestion.includes("Did you mean")) {
          const innerCheck = parseTableReference(parsedTableName);
          if (
            innerCheck.schema !== undefined &&
            innerCheck.schema.trim() !== "" &&
            innerCheck.table.trim() !== ""
          ) {
            const innerSuggestion = suggestTableName(
              innerCheck.table,
              allTables,
            );
            if (innerSuggestion.includes("Did you mean")) {
              suggestion = innerSuggestion;
            }
          }
        }
        throw new DbMcpError(
          `Table '${displayTableName}' does not exist`,
          "TABLE_NOT_FOUND",
          ErrorCategory.RESOURCE,
          {
            suggestion,
            details: { resourceType: "table", resourceName: displayTableName },
          },
        );
      }
    }

    const rows = result.rows ?? [];
    const n = rows.length;
    const columns: ColumnInfo[] = [];
    for (let i = 0; i < n; i++) {
      const row = rows[i];
      if (row) {
        if (rowNumber(row, "hidden") === 1) continue;
        columns.push({
          name: rowString(row, "name"),
          type: rowString(row, "type"),
          nullable: row["notnull"] === 0,
          primaryKey: rowNumber(row, "pk") > 0,
          pkIndex: rowNumber(row, "pk"),
          defaultValue: row["dflt_value"],
        });
      }
    }

    let strict = false;
    let withoutRowid = false;
    try {
      let listQuery = `PRAGMA table_list(${safeTable})`;
      if (parsed.schema) {
        listQuery = `PRAGMA ${quoteSingleIdentifier(parsed.schema)}.table_list(${safeTable})`;
      }
      const listResult = await this.executor.executeReadQuery(listQuery);
      if (listResult.rows && listResult.rows.length > 0) {
        const targetSchema = parsed.schema?.toLowerCase();
        const matchingRow = targetSchema
          ? (listResult.rows.find(
              (r) =>
                typeof r["schema"] === "string" &&
                r["schema"].toLowerCase() === targetSchema,
            ) ?? listResult.rows[0])
          : (listResult.rows.find(
              (r) =>
                typeof r["schema"] === "string" &&
                r["schema"].toLowerCase() === "temp",
            ) ?? listResult.rows[0]);
        strict = matchingRow?.["strict"] === 1;
        withoutRowid = matchingRow?.["wr"] === 1;
      }
    } catch {
      try {
        let masterQuery = "SELECT sql FROM sqlite_master WHERE type IN ('table', 'view') AND name = ?";
        let masterArgs = [parsed.table];
        if (parsed.schema) {
           masterQuery = `SELECT sql FROM ${quoteSingleIdentifier(parsed.schema)}.sqlite_master WHERE type IN ('table', 'view') AND name = ?`;
           masterArgs = [parsed.table];
        }
        const ddlResult = await this.executor.executeReadQuery(masterQuery, masterArgs);
        const ddl = rowString(ddlResult.rows?.[0], "sql");
        const unquotedNoComments = ddl.replace(
          /('(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|--[^\r\n]*|\/\*[\s\S]*?\*\/)/g,
          " ",
        );
        const lastParenIdx = unquotedNoComments.lastIndexOf(")");
        const tableOptionsSuffix =
          lastParenIdx !== -1 ? unquotedNoComments.slice(lastParenIdx + 1) : "";
        if (/\bSTRICT\b/i.test(tableOptionsSuffix)) {
          strict = true;
        }
        if (/\bWITHOUT\s+ROWID\b/i.test(tableOptionsSuffix)) {
          withoutRowid = true;
        }
      } catch {
        // ignore
      }
    }

    const tableInfo: TableInfo = {
      name: tableName,
      type: "table",
      strict,
      withoutRowid,
      columns,
    };

    this.setCache(cacheKey, tableInfo);
    return tableInfo;
  }

  async getAllIndexes(): Promise<IndexInfo[]> {
    const cached = this.getCached("all_indexes") as IndexInfo[] | undefined;
    if (cached) return cached;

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
       ORDER BY m.name, p.seqno`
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
