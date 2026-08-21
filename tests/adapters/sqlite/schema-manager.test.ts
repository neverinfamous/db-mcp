/**
 * SchemaManager Tests
 *
 * Tests for SQLite SchemaManager with TTL-based caching for schema metadata.
 */

import { describe, it, expect, beforeEach, vi, type Mock } from "vitest";
import { SchemaManager } from "../../../src/adapters/sqlite/schema-manager.js";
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
      mockExecuteReadQuery.mockResolvedValue({
        rows: [{ tableName: "users", tableType: "table" }],
      } as QueryResult);

      await schemaManager.listTables();
      expect(mockExecuteReadQuery).toHaveBeenCalled();

      // Clear the cache
      schemaManager.clearCache();

      // Reset mock to verify it's called again
      mockExecuteReadQuery.mockClear();
      mockExecuteReadQuery.mockResolvedValue({
        rows: [{ tableName: "users", tableType: "table" }],
      } as QueryResult);

      await schemaManager.listTables();
      expect(mockExecuteReadQuery).toHaveBeenCalled();
    });
  });

  describe("listTables", () => {
    it("should list tables from sqlite_master", async () => {
      mockExecuteReadQuery.mockImplementation(async (sql: string) => {
        if (sql.includes("FROM sqlite_master m") && sql.includes("pragma_table_info")) {
          return {
            rows: [
              {
                tableName: "users",
                tableType: "table",
                sql: "",
                columnName: "id",
                dataType: "INTEGER",
                notnull: 1,
                pk: 1,
                dflt_value: null,
              },
              {
                tableName: "users",
                tableType: "table",
                sql: "",
                columnName: "name",
                dataType: "TEXT",
                notnull: 0,
                pk: 0,
                dflt_value: null,
              },
              {
                tableName: "products",
                tableType: "table",
                sql: "",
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

      const tables = await schemaManager.listTables();

      expect(tables.length).toBe(2);
      expect(tables[0]?.name).toBe("users");
      expect(tables[1]?.name).toBe("products");
    });

    it("should skip FTS5 virtual tables", async () => {
      mockExecuteReadQuery.mockResolvedValueOnce({
        rows: [
          {
            tableName: "articles",
            tableType: "table",
            sql: "",
            columnName: "id",
            dataType: "INTEGER",
            notnull: 1,
            pk: 1,
            dflt_value: null,
          },
          { tableName: "articles_fts", tableType: "table" }, // FTS5 virtual
          { tableName: "articles_fts_config", tableType: "table" }, // FTS5 shadow
        ],
      } as QueryResult);

      const tables = await schemaManager.listTables();

      expect(tables.length).toBe(1);
      expect(tables[0]?.name).toBe("articles");
    });

    it("should use cache on subsequent calls", async () => {
      mockExecuteReadQuery
        .mockResolvedValueOnce({
          rows: [
            {
              tableName: "users",
              tableType: "table",
              sql: "",
              columnName: "id",
              dataType: "INTEGER",
              notnull: 1,
              pk: 1,
              dflt_value: null,
            },
          ],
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

    it("should throw for invalid table name", async () => {
      await expect(
        schemaManager.describeTable("invalid-name!"),
      ).rejects.toThrowError("Invalid table name");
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
      mockExecuteReadQuery
        // listTables query
        .mockResolvedValueOnce({
          rows: [
            {
              tableName: "users",
              tableType: "table",
              sql: "",
              columnName: "id",
              dataType: "INTEGER",
              notnull: 1,
              pk: 1,
              dflt_value: null,
            },
          ],
        })
        // getAllIndexes query
        .mockResolvedValueOnce({
          rows: [{ indexName: "idx_users", tableName: "users", sql: "CREATE INDEX", columnName: "id" }],
        });

      const schema = await schemaManager.getSchema();

      expect(schema.tables?.length).toBe(1);
      expect(schema.indexes?.length).toBe(1);
    });
  });

  describe("cache expiration", () => {
    it("should expire and re-fetch cache after TTL", async () => {
      const originalDateNow = Date.now;
      let currentTime = 1000000;

      // Mock Date.now
      vi.spyOn(Date, "now").mockImplementation(() => currentTime);

      mockExecuteReadQuery.mockImplementation(async (sql: string) => {
        if (sql.includes("FROM sqlite_master m") && sql.includes("pragma_table_info")) {
          return {
            rows: [
              {
                tableName: "users",
                tableType: "table",
                sql: "",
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

      // Third call after TTL - re-fetches
      const callCount2 = mockExecuteReadQuery.mock.calls.length;
      await schemaManager.listTables();
      expect(mockExecuteReadQuery.mock.calls.length).toBeGreaterThan(
        callCount2,
      );

      // Restore
      Date.now = originalDateNow;
      vi.restoreAllMocks();
    });
  });

  describe("error handling", () => {
    it("should list tables successfully", async () => {
      mockExecuteReadQuery
        .mockResolvedValueOnce({
          rows: [
            {
              tableName: "good_table",
              tableType: "table",
              sql: "",
              columnName: "id",
              dataType: "INTEGER",
              notnull: 1,
              pk: 1,
              dflt_value: null,
            },
          ],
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
