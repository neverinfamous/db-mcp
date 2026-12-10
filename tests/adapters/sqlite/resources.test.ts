/**
 * SQLite Resource Integration Tests
 *
 * Tests for MCP resource handlers.
 * Priority 4 of db-mcp Test Coverage Improvement Plan
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import yaml from "yaml";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../utils/test-adapter.js";
import type { RequestContext } from "../../../src/types/index.js";

// Create a mock request context for testing
function createMockContext(): RequestContext {
  return {
    timestamp: new Date(),
    requestId: "test-request-id",
  };
}

describe("SQLite Resources", () => {
  let adapter: TestAdapter;
  let ctx: RequestContext;

  beforeEach(async () => {
    adapter = createTestAdapter();
    ctx = createMockContext();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    // Create test data
    await adapter.executeWriteQuery(`
      CREATE TABLE users (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT UNIQUE
      )
    `);
    await adapter.executeWriteQuery(`
      CREATE TABLE orders (
        id INTEGER PRIMARY KEY,
        user_id INTEGER REFERENCES users(id),
        total REAL
      )
    `);
    await adapter.executeWriteQuery(`
      CREATE INDEX idx_users_email ON users(email)
    `);
    await adapter.executeWriteQuery(`
      CREATE VIEW active_users AS SELECT * FROM users WHERE id > 0
    `);
  });

  afterEach(async () => {
    await adapter.disconnect();
  });

  describe("getResourceDefinitions", () => {
    it("should return 9 resource definitions", () => {
      const resources = adapter.getResourceDefinitions();
      expect(resources.length).toBe(9);
    });

    it("should include all expected resources", () => {
      const resources = adapter.getResourceDefinitions();
      const names = resources.map((r) => r.name);

      expect(names).toContain("sqlite_schema");
      expect(names).toContain("sqlite_tables");
      expect(names).toContain("sqlite_table_schema");
      expect(names).toContain("sqlite_indexes");
      expect(names).toContain("sqlite_views");
      expect(names).toContain("sqlite_health");
      expect(names).toContain("sqlite_meta");
    });
  });

  describe("sqlite_schema resource", () => {
    it("should return full database schema", async () => {
      const resources = adapter.getResourceDefinitions();
      const schemaResource = resources.find((r) => r.name === "sqlite_schema");
      expect(schemaResource).toBeDefined();

      const result = (await schemaResource!.handler(
        "sqlite://schema",
        ctx,
      )) as string;
      expect(typeof result).toBe("string");

      const schema = yaml.parse(result);
      expect(schema.tables).toBeDefined();
    });
  });

  describe("sqlite_tables resource", () => {
    it("should return list of all tables", async () => {
      const resources = adapter.getResourceDefinitions();
      const tablesResource = resources.find((r) => r.name === "sqlite_tables");
      expect(tablesResource).toBeDefined();

      const result = (await tablesResource!.handler(
        "sqlite://tables",
        ctx,
      )) as string;
      expect(typeof result).toBe("string");

      const tables = yaml.parse(result).tables;
      expect(tables.length).toBeGreaterThanOrEqual(2);
      expect(tables.some((t: { name: string }) => t.name === "users")).toBe(
        true,
      );
    });
  });

  describe("sqlite_table_schema resource", () => {
    it("should return schema for specific table", async () => {
      const resources = adapter.getResourceDefinitions();
      const tableSchemaResource = resources.find(
        (r) => r.name === "sqlite_table_schema",
      );
      expect(tableSchemaResource).toBeDefined();

      const result = (await tableSchemaResource!.handler(
        "sqlite://table/users/schema",
        ctx,
      )) as string;
      expect(typeof result).toBe("string");

      const tableInfo = yaml.parse(result);
      expect(tableInfo.name).toBe("users");
      expect(tableInfo.columns).toBeDefined();
    });

    it("should throw for invalid URI format", async () => {
      const resources = adapter.getResourceDefinitions();
      const tableSchemaResource = resources.find(
        (r) => r.name === "sqlite_table_schema",
      );
      expect(tableSchemaResource).toBeDefined();

      await expect(
        tableSchemaResource!.handler("invalid://uri", ctx),
      ).rejects.toThrow(/Invalid table URI format/);
    });

    it("should handle error when describeTable throws", async () => {
      const resources = adapter.getResourceDefinitions();
      const tableSchemaResource = resources.find(
        (r) => r.name === "sqlite_table_schema",
      );

      vi.spyOn(adapter, "describeTable").mockRejectedValueOnce(
        new Error("Table not found"),
      );

      await expect(tableSchemaResource!.handler("sqlite://table/missing/schema", ctx)).rejects.toMatchObject({
        code: -32002,
        message: expect.stringContaining("Table not found"),
      });

      await expect(tableSchemaResource!.handler("sqlite://table/nonexistent_missing/schema", ctx)).rejects.toMatchObject({
        code: -32002,
        message: expect.stringContaining("does not exist"),
      });
      vi.restoreAllMocks();
    });
  });

  describe("sqlite_indexes resource", () => {
    it("should return all indexes grouped by table", async () => {
      const resources = adapter.getResourceDefinitions();
      const indexesResource = resources.find(
        (r) => r.name === "sqlite_indexes",
      );
      expect(indexesResource).toBeDefined();

      const result = (await indexesResource!.handler(
        "sqlite://indexes",
        ctx,
      )) as string;
      expect(typeof result).toBe("string");

      const indexes = yaml.parse(result);
      // Should have indexes grouped by table
      expect(typeof indexes).toBe("object");
      expect(indexes.users).toBeDefined();
    });

    it("should handle tables named after Object.prototype properties without throwing", async () => {
      await adapter.executeWriteQuery('CREATE TABLE "constructor" (id INTEGER PRIMARY KEY, val TEXT)');
      await adapter.executeWriteQuery('CREATE INDEX idx_ctor_val ON "constructor"(val)');
      const resources = adapter.getResourceDefinitions();
      const indexesResource = resources.find((r) => r.name === "sqlite_indexes");
      const result = (await indexesResource!.handler("sqlite://indexes", ctx)) as string;
      const indexes = yaml.parse(result) as Record<string, unknown[]>;
      expect(Array.isArray(indexes["constructor"])).toBe(true);
    });
  });

  describe("sqlite_views resource", () => {
    it("should return all views", async () => {
      const resources = adapter.getResourceDefinitions();
      const viewsResource = resources.find((r) => r.name === "sqlite_views");
      expect(viewsResource).toBeDefined();

      const result = (await viewsResource!.handler("sqlite://views", ctx)) as string;
      expect(typeof result).toBe("string");

      const views = yaml.parse(result).views;
      expect(
        views.some((v: { name: string }) => v.name === "active_users"),
      ).toBe(true);
    });
  });

  describe("sqlite_health resource", () => {
    it("should return health status", async () => {
      const resources = adapter.getResourceDefinitions();
      const healthResource = resources.find((r) => r.name === "sqlite_health");
      expect(healthResource).toBeDefined();

      const result = (await healthResource!.handler(
        "sqlite://health",
        ctx,
      )) as string;
      expect(typeof result).toBe("string");

      const health = yaml.parse(result);
      expect(health.connected).toBe(true);
    });
  });

  describe("sqlite_meta resource", () => {
    it("should return database metadata", async () => {
      const resources = adapter.getResourceDefinitions();
      const metaResource = resources.find((r) => r.name === "sqlite_meta");
      expect(metaResource).toBeDefined();

      const result = (await metaResource!.handler("sqlite://meta", ctx)) as string;
      expect(typeof result).toBe("string");

      const meta = yaml.parse(result);
      expect(meta.adapter).toBeDefined();
      expect(meta.database_list).toBeDefined();
      expect(meta.journal_mode).toBeDefined();
      expect(meta.page_size).toBeUndefined();
      expect(meta.page_count).toBeUndefined();
      expect(meta.wal_autocheckpoint).toBeUndefined();
    });

    it("should handle errors when querying pragmas", async () => {
      const resources = adapter.getResourceDefinitions();
      const metaResource = resources.find((r) => r.name === "sqlite_meta");

      vi.spyOn(adapter, "executeReadQuery").mockRejectedValueOnce(
        new Error("Query failed"),
      );

      const result = (await metaResource!.handler("sqlite://meta", ctx)) as string;

      const meta = yaml.parse(result);
      expect(meta.database_list).toBeNull();
    });

    it("should redact non-empty file paths in sqlite_meta database_list", async () => {
      const resources = adapter.getResourceDefinitions();
      const metaResource = resources.find((r) => r.name === "sqlite_meta");

      vi.spyOn(adapter, "executeReadQuery").mockResolvedValueOnce({
        rows: [{ seq: 0, name: "main", file: "/secret/prod.sqlite" }],
      });

      const result = (await metaResource!.handler("sqlite://meta", ctx)) as string;
      const meta = yaml.parse(result);
      expect(meta.database_list).toEqual([
        { seq: 0, name: "main", file: "<redacted>" },
      ]);
    });
  });

  describe("sqlite_compile_options resource", () => {
    it("should return compile options with highlights", async () => {
      const resources = adapter.getResourceDefinitions();
      const compileOptionsResource = resources.find(
        (r) => r.name === "sqlite_compile_options",
      );
      expect(compileOptionsResource).toBeDefined();

      const result = (await compileOptionsResource!.handler(
        "sqlite://compile_options",
        ctx,
      )) as string;

      const data = yaml.parse(result);
      expect(data.options).toBeDefined();
      expect(data.count).toBeDefined();
      expect(data.highlights).toBeDefined();
    });
  });

  describe("sqlite_pragma resource", () => {
    it("should return curated pragma snapshot", async () => {
      const resources = adapter.getResourceDefinitions();
      const pragmaResource = resources.find((r) => r.name === "sqlite_pragma");
      expect(pragmaResource).toBeDefined();

      const result = (await pragmaResource!.handler(
        "sqlite://pragma",
        ctx,
      )) as string;

      const data = yaml.parse(result);
      expect(data.settings).toBeDefined();
      expect(data.settingsCount).toBeGreaterThan(0);
      expect(typeof data.settings.busy_timeout.value).toBe("number");
    });

    it("should handle pragma query failures", async () => {
      const resources = adapter.getResourceDefinitions();
      const pragmaResource = resources.find((r) => r.name === "sqlite_pragma");

      vi.spyOn(adapter, "executeReadQuery").mockRejectedValueOnce(
        new Error("Pragma failed"),
      );

      const result = (await pragmaResource!.handler(
        "sqlite://pragma",
        ctx,
      )) as string;

      const data = yaml.parse(result);
      expect(data.settings.page_size.value).toBeNull(); // Falls back to null on error
    });

    it("should reject sqlite://table/{tableName}/schema for sqlite_* and temp.* tables (D-M4)", async () => {
      const resources = adapter.getResourceDefinitions();
      const schemaResource = resources.find((r) => r.name === "sqlite_table_schema");
      expect(schemaResource).toBeDefined();

      await expect(
        schemaResource!.handler("sqlite://table/sqlite_master/schema", ctx),
      ).rejects.toThrow();
      await expect(
        schemaResource!.handler("sqlite://table/temp.users/schema", ctx),
      ).rejects.toThrow();
      await expect(
        schemaResource!.handler("sqlite://table/%22temp%22.%22users%22/schema", ctx),
      ).rejects.toThrow();
      await expect(
        schemaResource!.handler("sqlite://table/%22sqlite_master%22/schema", ctx),
      ).rejects.toThrow();
      await expect(
        schemaResource!.handler(
          "sqlite://table/%22main.sqlite_master%22/schema",
          ctx,
        ),
      ).rejects.toThrow(/Table not found or internal system table/i);
      await expect(
        schemaResource!.handler("sqlite://table/%22temp.users%22/schema", ctx),
      ).rejects.toThrow(/Table not found or internal system table/i);
      await expect(
        schemaResource!.handler(
          "sqlite://table/%22main._mcp_audit%22/schema",
          ctx,
        ),
      ).rejects.toThrow(/Table not found or internal system table/i);
      await expect(
        schemaResource!.handler("sqlite://table/_MCP_migrations/schema", ctx),
      ).rejects.toThrow(/Table not found or internal system table/i);
      await expect(
        schemaResource!.handler(
          "sqlite://table/%22main._MCP_audit%22/schema",
          ctx,
        ),
      ).rejects.toThrow(/Table not found or internal system table/i);
    });

    it("should exclude mixed-case _MCP_* internal tables and views from listing resources", async () => {
      await adapter.executeWriteQuery("CREATE TABLE _MCP_internal_table (id INTEGER PRIMARY KEY)");
      await adapter.executeWriteQuery("CREATE VIEW _MCP_internal_view AS SELECT 1 AS ok");
      try {
        const resources = adapter.getResourceDefinitions();
        const tablesResource = resources.find((r) => r.name === "sqlite_tables");
        const schemaResource = resources.find((r) => r.name === "sqlite_schema");
        const viewsResource = resources.find((r) => r.name === "sqlite_views");

        const tablesYaml = yaml.parse((await tablesResource!.handler("sqlite://tables", ctx)) as string) as {
          tables: Array<{ name: string }>;
        };
        const schemaYaml = yaml.parse((await schemaResource!.handler("sqlite://schema", ctx)) as string) as {
          tables: Array<{ name: string }>;
        };
        const viewsYaml = yaml.parse((await viewsResource!.handler("sqlite://views", ctx)) as string) as {
          views: Array<{ name: string }>;
        };

        expect(tablesYaml.tables.some((t) => t.name === "_MCP_internal_table")).toBe(false);
        expect(schemaYaml.tables.some((t) => t.name === "_MCP_internal_table")).toBe(false);
        expect(viewsYaml.views.some((v) => v.name === "_MCP_internal_view")).toBe(false);
      } finally {
        await adapter.executeWriteQuery("DROP VIEW IF EXISTS _MCP_internal_view");
        await adapter.executeWriteQuery("DROP TABLE IF EXISTS _MCP_internal_table");
      }
    });
  });
});
