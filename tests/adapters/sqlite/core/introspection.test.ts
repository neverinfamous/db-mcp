/**
 * Core Tools Tests - Introspection
 *
 * Tests for SQLite core tools related to database introspection:
 * list_tables, describe_table, get_indexes, and SpatiaLite helpers.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";
import {
  isSpatialiteSystemIndex,
  isSpatialiteSystemTable,
  isSpatialiteSystemView,
} from "../../../../src/adapters/sqlite/tools/core/index.js";

describe("Core Tools - Introspection", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    // Get tools as a map for easy access
    tools = new Map();
    const toolDefs = adapter.getToolDefinitions();
    const context = { scopes: ["read", "write", "admin"] };

    for (const tool of toolDefs) {
      tools.set(tool.name, (params) => tool.handler(params, context as never));
    }
  });

  afterEach(async () => {
    await adapter.disconnect();
  });

  describe("sqlite_list_tables", () => {
    it("should list tables", async () => {
      await adapter.executeWriteQuery("CREATE TABLE products (id INTEGER)");
      await adapter.executeWriteQuery("CREATE TABLE orders (id INTEGER)");

      const result = (await tools.get("sqlite_list_tables")?.({})) as {
        tables: { name: string }[];
      };

      expect(result.tables.map((t) => t.name)).toContain("products");
      expect(result.tables.map((t) => t.name)).toContain("orders");
    });

    it("should filter SpatiaLite system tables when excludeSystemTables is true", async () => {
      // Create a user table and simulate SpatiaLite metadata tables
      await adapter.executeWriteQuery("CREATE TABLE my_data (id INTEGER)");
      await adapter.executeWriteQuery(
        "CREATE TABLE geometry_columns (id INTEGER)",
      );
      await adapter.executeWriteQuery(
        "CREATE TABLE spatial_ref_sys (id INTEGER)",
      );

      // Without filter: should include all tables
      const allResult = (await tools.get("sqlite_list_tables")?.({
        excludeSystemTables: false,
      })) as {
        tables: { name: string }[];
      };
      expect(allResult.tables.map((t) => t.name)).toContain("geometry_columns");
      expect(allResult.tables.map((t) => t.name)).toContain("spatial_ref_sys");

      // With filter: should exclude SpatiaLite tables
      const filteredResult = (await tools.get("sqlite_list_tables")?.({
        excludeSystemTables: true,
      })) as {
        tables: { name: string }[];
      };
      expect(filteredResult.tables.map((t) => t.name)).toContain("my_data");
      expect(filteredResult.tables.map((t) => t.name)).not.toContain(
        "geometry_columns",
      );
      expect(filteredResult.tables.map((t) => t.name)).not.toContain(
        "spatial_ref_sys",
      );
    });

    it("should not hide normal user tables ending with _config, _data, _idx, or _node when base user table exists", async () => {
      await adapter.executeWriteQuery("CREATE TABLE users (id INTEGER)");
      await adapter.executeWriteQuery("CREATE TABLE users_config (id INTEGER)");
      await adapter.executeWriteQuery("CREATE TABLE users_data (id INTEGER)");

      const result = (await tools.get("sqlite_list_tables")?.({
        excludeSystemTables: true,
      })) as {
        tables: { name: string }[];
      };
      const names = result.tables.map((t) => t.name);
      expect(names).toContain("users");
      expect(names).toContain("users_config");
      expect(names).toContain("users_data");
    });

    it("should support pattern, filter, like, query, and name aliases for search", async () => {
      await adapter.executeWriteQuery("CREATE TABLE alpha_tbl (id INTEGER)");
      await adapter.executeWriteQuery("CREATE TABLE beta_tbl (id INTEGER)");

      for (const aliasKey of ["pattern", "filter", "like", "query", "name"]) {
        const res = (await tools.get("sqlite_list_tables")?.({
          [aliasKey]: "alpha",
        })) as {
          count: number;
          tables: { name: string }[];
        };
        expect(res.count).toBe(1);
        expect(res.tables[0]?.name).toBe("alpha_tbl");
      }
    });
  });

  describe("sqlite_describe_table", () => {
    it("should describe table columns", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT)",
      );

      const result = (await tools.get("sqlite_describe_table")?.({
        table: "items",
      })) as { columns: { name: string }[] };

      expect(result.columns.map((c) => c.name)).toContain("id");
      expect(result.columns.map((c) => c.name)).toContain("name");
    });

    it("should return TABLE_NOT_FOUND code for nonexistent table", async () => {
      const result = (await tools.get("sqlite_describe_table")?.({
        table: "nonexistent_table_xyz",
      })) as {
        success: boolean;
        error?: string;
        code?: string;
        suggestion?: string;
        columns: unknown[];
      };

      expect(result.success).toBe(false);
      expect(result.error).toContain("does not exist");
      expect(result.code).toBe("TABLE_NOT_FOUND");
      expect(result.suggestion).toBeDefined();
      expect(result.columns).toEqual([]);
    });

    it("should describe generated columns correctly", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE gen_tbl (id INTEGER PRIMARY KEY, a INTEGER, b INTEGER GENERATED ALWAYS AS (a * 2) VIRTUAL, c TEXT GENERATED ALWAYS AS (a || 'x') STORED)",
      );

      const result = (await tools.get("sqlite_describe_table")?.({
        table: "gen_tbl",
      })) as { columns: any[] };

      const bCol = result.columns.find((c) => c.name === "b");
      expect(bCol).toBeDefined();
      expect(bCol.isGenerated).toBe(true);
      expect(bCol.generatedType).toBe("VIRTUAL");
      expect(bCol.generatedExpression).toBe("a * 2");

      const cCol = result.columns.find((c) => c.name === "c");
      expect(cCol).toBeDefined();
      expect(cCol.isGenerated).toBe(true);
      expect(cCol.generatedType).toBe("STORED");
      expect(cCol.generatedExpression).toBe("a || 'x'");
    });

    it("should support name and tableName aliases and reject invalid identifiers", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE alias_items (id INTEGER PRIMARY KEY, label TEXT)",
      );

      for (const params of [
        { name: "alias_items" },
        { tableName: "alias_items" },
      ]) {
        const res = (await tools.get("sqlite_describe_table")?.(params)) as {
          success: boolean;
          columns: { name: string }[];
        };
        expect(res.success).toBe(true);
        expect(res.columns.map((c) => c.name)).toEqual(["id", "label"]);
      }

      for (const badTable of ["", "   ", ".", '""', "[]", "main."]) {
        const res = (await tools.get("sqlite_describe_table")?.({
          table: badTable,
        })) as {
          success: boolean;
          code?: string;
        };
        expect(res.success).toBe(false);
        expect(res.code).toBe("VALIDATION_ERROR");
      }
    });

    it("should extract generated expressions for leading-dot tables, TEMP tables, and nested CHECK constraints", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE ".lead_gen" (id INTEGER PRIMARY KEY, val INTEGER, calc INTEGER CHECK ((val > 0)) GENERATED ALWAYS AS (val + 10) STORED)',
      );
      await adapter.executeWriteQuery(
        "CREATE TEMP TABLE temp_gen_tbl (id INTEGER PRIMARY KEY, x INTEGER, y INTEGER GENERATED ALWAYS AS (x * 3) VIRTUAL)",
      );

      const leadRes = (await tools.get("sqlite_describe_table")?.({
        table: ".lead_gen",
      })) as {
        success: boolean;
        columns: {
          name: string;
          isGenerated?: boolean;
          generatedType?: string;
          generatedExpression?: string;
        }[];
      };
      expect(leadRes.success).toBe(true);
      const calcCol = leadRes.columns.find((c) => c.name === "calc");
      expect(calcCol?.isGenerated).toBe(true);
      expect(calcCol?.generatedType).toBe("STORED");
      expect(calcCol?.generatedExpression).toBe("val + 10");

      const tempRes = (await tools.get("sqlite_describe_table")?.({
        table: "temp_gen_tbl",
      })) as {
        success: boolean;
        columns: {
          name: string;
          isGenerated?: boolean;
          generatedType?: string;
          generatedExpression?: string;
        }[];
      };
      expect(tempRes.success).toBe(true);
      const yCol = tempRes.columns.find((c) => c.name === "y");
      expect(yCol?.isGenerated).toBe(true);
      expect(yCol?.generatedType).toBe("VIRTUAL");
      expect(yCol?.generatedExpression).toBe("x * 3");
    });

    it("should resolve strict and withoutRowid flags from TEMP table when shadowing main table", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE shadow_tbl (id INTEGER PRIMARY KEY, name TEXT)",
      );
      await adapter.executeWriteQuery(
        "CREATE TEMP TABLE shadow_tbl (id INTEGER PRIMARY KEY, code TEXT) STRICT, WITHOUT ROWID",
      );

      const unqualified = (await tools.get("sqlite_describe_table")?.({
        table: "shadow_tbl",
      })) as {
        success: boolean;
        strict?: boolean;
        withoutRowid?: boolean;
        columns: { name: string }[];
      };
      expect(unqualified.success).toBe(true);
      expect(unqualified.columns.map((c) => c.name)).toEqual(["id", "code"]);
      expect(unqualified.strict).toBe(true);
      expect(unqualified.withoutRowid).toBe(true);

      const mainQualified = (await tools.get("sqlite_describe_table")?.({
        table: "main.shadow_tbl",
      })) as {
        success: boolean;
        strict?: boolean;
        withoutRowid?: boolean;
        columns: { name: string }[];
      };
      expect(mainQualified.success).toBe(true);
      expect(mainQualified.columns.map((c) => c.name)).toEqual(["id", "name"]);
      expect(mainQualified.strict).toBe(false);
      expect(mainQualified.withoutRowid).toBe(false);
    });
  });

  describe("sqlite_get_indexes", () => {
    it("should list indexes", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE indexed (id INTEGER, name TEXT)",
      );
      await adapter.executeWriteQuery("CREATE INDEX idx_test ON indexed(name)");

      const result = (await tools.get("sqlite_get_indexes")?.({
        table: "indexed",
      })) as { indexes: { name: string }[] };

      expect(result.indexes.length).toBeGreaterThan(0);
    });

    it("should filter system indexes when excludeSystemIndexes is true", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE test_tbl (id INTEGER, name TEXT)",
      );
      await adapter.executeWriteQuery(
        "CREATE INDEX idx_user ON test_tbl(name)",
      );
      // Simulate SpatiaLite system index
      await adapter.executeWriteQuery(
        "CREATE INDEX idx_spatial_ref_sys_test ON test_tbl(id)",
      );

      // Without filter
      const allResult = (await tools.get("sqlite_get_indexes")?.({
        table: "test_tbl",
        excludeSystemIndexes: false,
      })) as { indexes: { name: string }[] };
      const allNames = allResult.indexes.map((i) => i.name);
      expect(allNames).toContain("idx_user");
      expect(allNames).toContain("idx_spatial_ref_sys_test");

      // With filter
      const filteredResult = (await tools.get("sqlite_get_indexes")?.({
        table: "test_tbl",
        excludeSystemIndexes: true,
      })) as { indexes: { name: string }[] };
      const filteredNames = filteredResult.indexes.map((i) => i.name);
      expect(filteredNames).toContain("idx_user");
      expect(filteredNames).not.toContain("idx_spatial_ref_sys_test");
    });

    it("should return TABLE_NOT_FOUND for nonexistent table", async () => {
      const result = (await tools.get("sqlite_get_indexes")?.({
        table: "nonexistent_table_xyz",
      })) as {
        success: boolean;
        error?: string;
        code?: string;
        indexes: unknown[];
      };

      expect(result.success).toBe(false);
      expect(result.error).toContain("does not exist");
      expect(result.code).toBe("TABLE_NOT_FOUND");
    });
  });
});

describe("SpatiaLite System Helpers", () => {
  describe("isSpatialiteSystemIndex", () => {
    it("should identify SpatiaLite system indexes", () => {
      expect(isSpatialiteSystemIndex("idx_spatial_ref_sys")).toBe(true);
      expect(isSpatialiteSystemIndex("idx_srid_geocols")).toBe(true);
      expect(isSpatialiteSystemIndex("idx_viewsjoin")).toBe(true);
      expect(isSpatialiteSystemIndex("idx_virtssrid")).toBe(true);
      expect(isSpatialiteSystemIndex("sqlite_autoindex_users_1")).toBe(false);
    });

    it("should identify indexes starting with system prefixes", () => {
      expect(isSpatialiteSystemIndex("idx_spatial_ref_sys_test")).toBe(true);
      expect(isSpatialiteSystemIndex("sqlite_autoindex_test")).toBe(false);
    });

    it("should not flag user indexes", () => {
      expect(isSpatialiteSystemIndex("idx_users_name")).toBe(false);
      expect(isSpatialiteSystemIndex("my_index")).toBe(false);
      expect(isSpatialiteSystemIndex("idx_custom")).toBe(false);
    });
  });

  describe("isSpatialiteSystemTable", () => {
    it("should identify SpatiaLite system tables", () => {
      expect(isSpatialiteSystemTable("geometry_columns")).toBe(true);
      expect(isSpatialiteSystemTable("spatial_ref_sys")).toBe(true);
      expect(isSpatialiteSystemTable("spatialite_history")).toBe(true);
    });

    it("should not flag user tables", () => {
      expect(isSpatialiteSystemTable("users")).toBe(false);
      expect(isSpatialiteSystemTable("my_geometry")).toBe(false);
    });
  });

  describe("isSpatialiteSystemView", () => {
    it("should identify SpatiaLite system views", () => {
      expect(isSpatialiteSystemView("geom_cols_ref_sys")).toBe(true);
      expect(isSpatialiteSystemView("spatial_ref_sys_all")).toBe(true);
      expect(isSpatialiteSystemView("vector_layers")).toBe(true);
      expect(isSpatialiteSystemView("vector_layers_auth")).toBe(true);
      expect(isSpatialiteSystemView("vector_layers_field_infos")).toBe(true);
      expect(isSpatialiteSystemView("vector_layers_statistics")).toBe(true);
    });

    it("should not flag user views", () => {
      expect(isSpatialiteSystemView("my_view")).toBe(false);
      expect(isSpatialiteSystemView("user_layers")).toBe(false);
    });
  });
});
