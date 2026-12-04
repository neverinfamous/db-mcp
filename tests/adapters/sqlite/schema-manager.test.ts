/**
 * SchemaManager Tests
 *
 * Tests for SQLite SchemaManager with TTL-based caching for schema metadata.
 */

import { describe, it, expect, beforeEach, vi, type Mock } from "vitest";
import {
  parseCacheTtlMs,
  SchemaManager,
} from "../../../src/adapters/sqlite/schema-manager.js";
import { metrics } from "../../../src/observability/metrics.js";
import type { QueryResult } from "../../../src/types/index.js";

describe("SchemaManager", () => {
  let mockExecuteReadQuery: Mock;
  let schemaManager: SchemaManager;

  beforeEach(() => {
    mockExecuteReadQuery = vi.fn();
    schemaManager = new SchemaManager({
      executeReadQuery: mockExecuteReadQuery,
    });
  });

  describe("getCacheTtl", () => {
    it("should return the default cache TTL", () => {
      const ttl = schemaManager.getCacheTtl();
      expect(typeof ttl).toBe("number");
      expect(ttl).toBeGreaterThan(0);
    });
  });

  describe("clearCache", () => {
    it("should clear cached metadata", async () => {
      // First, populate cache by listing tables
      const mockListTables = async (sql: string) => {
        if (sql.includes("WHERE type IN ('table', 'view')")) {
          return { rows: [{ name: "users", type: "table", sql: "" }] };
        }
        if (sql.includes("pragma_table_info")) {
          return { rows: [{ tableName: "users", columnName: "id", dataType: "INTEGER", notnull: 1, pk: 1, dflt_value: null }] };
        }
        return { rows: [] };
      };

      mockExecuteReadQuery.mockImplementation(mockListTables);

      await schemaManager.listTables();
      expect(mockExecuteReadQuery).toHaveBeenCalled();

      // Clear the cache
      schemaManager.clearCache();

      // Reset mock to verify it's called again
      mockExecuteReadQuery.mockClear();
      mockExecuteReadQuery.mockImplementation(mockListTables);

      await schemaManager.listTables();
      expect(mockExecuteReadQuery).toHaveBeenCalled();
    });
  });

  describe("listTables", () => {
    it("should list tables from sqlite_master", async () => {
      mockExecuteReadQuery.mockImplementation(async (sql: string) => {
        if (sql.includes("WHERE type IN ('table', 'view')")) {
          return {
            rows: [
              { name: "users", type: "table", sql: "" },
              { name: "products", type: "table", sql: "" }
            ]
          };
        }
        if (sql.includes("pragma_table_info")) {
          return {
            rows: [
              { tableName: "users", columnName: "id", dataType: "INTEGER", notnull: 1, pk: 1, dflt_value: null },
              { tableName: "users", columnName: "name", dataType: "TEXT", notnull: 0, pk: 0, dflt_value: null },
              { tableName: "products", columnName: "id", dataType: "INTEGER", notnull: 1, pk: 1, dflt_value: null }
            ]
          };
        }
        return { rows: [] };
      });

      const tables = await schemaManager.listTables();

      expect(tables.length).toBe(2);
      expect(tables[0]?.name).toBe("users");
      expect(tables[1]?.name).toBe("products");
    });

    it("should skip FTS5 virtual tables", async () => {
      mockExecuteReadQuery.mockImplementation(async (sql: string) => {
        if (sql.includes("WHERE type IN ('table', 'view')")) {
          return {
            rows: [
              { name: "articles", type: "table", sql: "" },
              { name: "articles_fts", type: "table", sql: "CREATE VIRTUAL TABLE articles_fts USING fts5" },
              { name: "articles_fts_config", type: "table", sql: "" }
            ]
          };
        }
        if (sql.includes("pragma_table_info")) {
          return {
            rows: [
              { tableName: "articles", columnName: "id", dataType: "INTEGER", notnull: 1, pk: 1, dflt_value: null }
            ]
          };
        }
        return { rows: [] };
      });

      const tables = await schemaManager.listTables();

      expect(tables.length).toBe(1);
      expect(tables[0]?.name).toBe("articles");
    });

    it("should use cache on subsequent calls", async () => {
      mockExecuteReadQuery.mockImplementation(async (sql: string) => {
        if (sql.includes("WHERE type IN ('table', 'view')")) {
          return { rows: [{ name: "users", type: "table", sql: "" }] };
        }
        if (sql.includes("pragma_table_info")) {
          return { rows: [{ tableName: "users", columnName: "id", dataType: "INTEGER", notnull: 1, pk: 1, dflt_value: null }] };
        }
        return { rows: [] };
      });

      await schemaManager.listTables();
      const callCount = mockExecuteReadQuery.mock.calls.length;

      // Second call should use cache
      await schemaManager.listTables();
      expect(mockExecuteReadQuery.mock.calls.length).toBe(callCount);
    });
  });

  describe("describeTable", () => {
    it("should describe a table structure", async () => {
      mockExecuteReadQuery.mockResolvedValueOnce({
        rows: [
          {
            name: "id",
            type: "INTEGER",
            notnull: 1,
            pk: 1,
            dflt_value: null,
          },
          {
            name: "email",
            type: "TEXT",
            notnull: 0,
            pk: 0,
            dflt_value: null,
          },
        ],
      } as QueryResult);

      const tableInfo = await schemaManager.describeTable("users");

      expect(tableInfo.name).toBe("users");
      expect(tableInfo.columns?.length).toBe(2);
      expect(tableInfo.columns?.[0]?.name).toBe("id");
      expect(tableInfo.columns?.[0]?.primaryKey).toBe(true);
      expect(tableInfo.rowCount).toBeUndefined();
    });

    it("should throw for non-existent table", async () => {
      mockExecuteReadQuery.mockResolvedValue({
        rows: [],
      } as QueryResult);

      await expect(
        schemaManager.describeTable("nonexistent"),
      ).rejects.toThrowError("Table 'nonexistent' does not exist");
    });

    it("should throw for non-existent table with special characters", async () => {
      mockExecuteReadQuery.mockResolvedValue({
        rows: [],
      } as QueryResult);

      await expect(
        schemaManager.describeTable("invalid-name!"),
      ).rejects.toThrowError("Table 'invalid-name!' does not exist");
    });

    it("should filter out hidden === 1 internal columns while keeping generated columns", async () => {
      mockExecuteReadQuery.mockResolvedValueOnce({
        rows: [
          {
            name: "title",
            type: "",
            notnull: 0,
            pk: 0,
            dflt_value: null,
            hidden: 0,
          },
          {
            name: "fts_tbl",
            type: "",
            notnull: 0,
            pk: 0,
            dflt_value: null,
            hidden: 1,
          },
          {
            name: "rank",
            type: "",
            notnull: 0,
            pk: 0,
            dflt_value: null,
            hidden: 1,
          },
          {
            name: "gen_col",
            type: "TEXT",
            notnull: 0,
            pk: 0,
            dflt_value: null,
            hidden: 2,
          },
        ],
      } as QueryResult);

      const tableInfo = await schemaManager.describeTable("fts_tbl");
      expect(tableInfo.columns?.map((c) => c.name)).toEqual(["title", "gen_col"]);
    });

    it("should clear schema-qualified cache entries when clearTableCache is called", async () => {
      mockExecuteReadQuery.mockResolvedValue({
        rows: [
          {
            name: "id",
            type: "INTEGER",
            notnull: 1,
            pk: 1,
            dflt_value: null,
            hidden: 0,
          },
        ],
      } as QueryResult);

      await schemaManager.describeTable('"temp"."test_users"');
      const initialCalls = mockExecuteReadQuery.mock.calls.length;
      expect(initialCalls).toBeGreaterThan(0);

      // Cached call should not invoke executeReadQuery
      await schemaManager.describeTable('"temp"."test_users"');
      expect(mockExecuteReadQuery).toHaveBeenCalledTimes(initialCalls);

      // After clearTableCache, should re-query
      schemaManager.clearTableCache('"temp"."test_users"');
      await schemaManager.describeTable('"temp"."test_users"');
      expect(mockExecuteReadQuery.mock.calls.length).toBeGreaterThan(initialCalls);
    });
  });

  describe("getAllIndexes", () => {
    it("should get all indexes", async () => {
      mockExecuteReadQuery
        .mockResolvedValueOnce({
          rows: [
            {
              indexName: "idx_users_email",
              tableName: "users",
              sql: "CREATE INDEX idx_users_email ON users(email)",
              columnName: "email",
            },
            {
              indexName: "idx_products_sku",
              tableName: "products",
              sql: "CREATE UNIQUE INDEX idx_products_sku ON products(sku)",
              columnName: "sku",
            },
          ],
        } as QueryResult);

      const indexes = await schemaManager.getAllIndexes();

      expect(indexes.length).toBe(2);
      expect(indexes[0]?.name).toBe("idx_users_email");
      expect(indexes[0]?.unique).toBe(false);
      expect(indexes[1]?.name).toBe("idx_products_sku");
      expect(indexes[1]?.unique).toBe(true);
    });

    it("should use cache on subsequent calls", async () => {
      mockExecuteReadQuery.mockResolvedValue({
        rows: [{ indexName: "idx_test", tableName: "test", sql: "CREATE INDEX...", columnName: "col" }],
      });

      await schemaManager.getAllIndexes();
      const callCount = mockExecuteReadQuery.mock.calls.length;

      await schemaManager.getAllIndexes();
      expect(mockExecuteReadQuery.mock.calls.length).toBe(callCount);
    });
  });

  describe("getTableIndexes", () => {
    it("should filter indexes by table name", async () => {
      mockExecuteReadQuery
        .mockResolvedValueOnce({
          rows: [
            { indexName: "idx_users_email", tableName: "users", sql: "CREATE INDEX", columnName: "email" },
            {
              indexName: "idx_products_sku",
              tableName: "products",
              sql: "CREATE INDEX",
              columnName: "sku",
            },
          ],
        });

      const indexes = await schemaManager.getTableIndexes("users");

      expect(indexes.length).toBe(1);
      expect(indexes[0]?.name).toBe("idx_users_email");
    });
  });

  describe("getSchema", () => {
    it("should return full schema with tables and indexes", async () => {
      mockExecuteReadQuery.mockImplementation(async (sql: string) => {
        if (sql.includes("WHERE type IN ('table', 'view')")) {
          return { rows: [{ name: "users", type: "table", sql: "" }] };
        }
        if (sql.includes("pragma_table_info")) {
          return { rows: [{ tableName: "users", columnName: "id", dataType: "INTEGER", notnull: 1, pk: 1, dflt_value: null }] };
        }
        if (sql.includes("pragma_index_info")) {
          return { rows: [{ indexName: "idx_users", tableName: "users", sql: "CREATE INDEX", columnName: "id" }] };
        }
        return { rows: [] };
      });

      const schema = await schemaManager.getSchema();

      expect(schema.tables?.length).toBe(1);
      expect(schema.indexes?.length).toBe(1);
    });
  });

  describe("cache expiration", () => {
    it("should expire and re-fetch cache after TTL", async () => {
      let currentTime = 1000000;

      // Mock Date.now
      vi.spyOn(Date, "now").mockImplementation(() => currentTime);
      try {
        mockExecuteReadQuery.mockImplementation(async (sql: string) => {
          if (sql.includes("WHERE type IN ('table', 'view')")) {
            return { rows: [{ name: "users", type: "table", sql: "" }] };
          }
          if (sql.includes("pragma_table_info")) {
            return { rows: [{ tableName: "users", columnName: "id", dataType: "INTEGER", notnull: 1, pk: 1, dflt_value: null }] };
          }
          return { rows: [] };
        });

        // First call - populates cache
        await schemaManager.listTables();
        const callCount1 = mockExecuteReadQuery.mock.calls.length;
        expect(callCount1).toBeGreaterThan(0);

        // Second call within TTL - uses cache
        mockExecuteReadQuery.mockClear();
        await schemaManager.listTables();
        expect(mockExecuteReadQuery).not.toHaveBeenCalled();

        // Advance time past TTL (default is 30000ms)
        currentTime += 31000;

        const cacheBefore = metrics.getCacheSnapshot();
        // Third call after TTL - re-fetches and records both eviction and miss
        const callCount2 = mockExecuteReadQuery.mock.calls.length;
        await schemaManager.listTables();
        expect(mockExecuteReadQuery.mock.calls.length).toBeGreaterThan(
          callCount2,
        );
        const cacheAfter = metrics.getCacheSnapshot();
        expect(cacheAfter.evictions).toBeGreaterThanOrEqual(cacheBefore.evictions + 1);
        expect(cacheAfter.misses).toBeGreaterThanOrEqual(cacheBefore.misses + 1);
      } finally {
        vi.restoreAllMocks();
      }
    });

    it("guards METADATA_CACHE_TTL_MS parsing and expires immediately when TTL is 0", async () => {
      expect(parseCacheTtlMs(undefined)).toBe(30000);
      expect(parseCacheTtlMs("abc")).toBe(30000);
      expect(parseCacheTtlMs("-5")).toBe(30000);
      expect(parseCacheTtlMs("0")).toBe(0);

      const prevTtl = process.env["METADATA_CACHE_TTL_MS"];
      process.env["METADATA_CACHE_TTL_MS"] = "0";
      try {
        const zeroTtlManager = new SchemaManager({
          executeReadQuery: mockExecuteReadQuery,
        });
        mockExecuteReadQuery.mockImplementation(async (sql: string) => {
          if (sql.includes("WHERE type IN ('table', 'view')")) {
            return { rows: [{ name: "users", type: "table", sql: "" }] };
          }
          if (sql.includes("pragma_table_info")) {
            return {
              rows: [
                {
                  tableName: "users",
                  columnName: "id",
                  dataType: "INTEGER",
                  notnull: 1,
                  pk: 1,
                  dflt_value: null,
                },
              ],
            };
          }
          return { rows: [] };
        });

        await zeroTtlManager.listTables();
        const firstCalls = mockExecuteReadQuery.mock.calls.length;
        const cacheBefore = metrics.getCacheSnapshot();
        await zeroTtlManager.listTables();
        expect(mockExecuteReadQuery.mock.calls.length).toBeGreaterThan(firstCalls);
        const cacheAfter = metrics.getCacheSnapshot();
        expect(cacheAfter.evictions).toBeGreaterThanOrEqual(cacheBefore.evictions + 1);
        expect(cacheAfter.misses).toBeGreaterThanOrEqual(cacheBefore.misses + 1);
      } finally {
        if (prevTtl === undefined) {
          delete process.env["METADATA_CACHE_TTL_MS"];
        } else {
          process.env["METADATA_CACHE_TTL_MS"] = prevTtl;
        }
      }
    });
  });

  describe("error handling", () => {
    it("should list tables successfully", async () => {
      mockExecuteReadQuery.mockImplementation(async (sql: string) => {
        if (sql.includes("WHERE type IN ('table', 'view')")) {
          return { rows: [{ name: "good_table", type: "table", sql: "" }] };
        }
        if (sql.includes("pragma_table_info")) {
          return { rows: [{ tableName: "good_table", columnName: "id", dataType: "INTEGER", notnull: 1, pk: 1, dflt_value: null }] };
        }
        return { rows: [] };
      });

      const tables = await schemaManager.listTables();
      expect(tables.length).toBe(1);
      expect(tables[0]?.name).toBe("good_table");
    });

    it("should return undefined rowCount", async () => {
      mockExecuteReadQuery.mockResolvedValueOnce({
        rows: [
          {
            name: "id",
            type: "INTEGER",
            notnull: 1,
            pk: 1,
            dflt_value: null,
          },
        ],
      });

      const tableInfo = await schemaManager.describeTable("test_table");
      expect(tableInfo.rowCount).toBeUndefined();
    });

    it("should handle missing columns (empty columns) from sqlite query", async () => {
      mockExecuteReadQuery
        // getAllIndexes query
        .mockResolvedValueOnce({
          rows: [
            { indexName: "idx_test", tableName: "test", sql: "CREATE UNIQUE INDEX", columnName: null },
          ],
        });

      const indexes = await schemaManager.getAllIndexes();
      expect(indexes.length).toBe(1);
      expect(indexes[0]?.columns).toEqual([]);
      expect(indexes[0]?.unique).toBe(true);
    });
  });
});
