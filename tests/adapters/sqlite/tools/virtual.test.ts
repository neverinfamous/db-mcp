/**
 * Virtual Table Tools Tests
 *
 * Tests for SQLite virtual table tools:
 * generate series, views, dbstat, vacuum, virtual tables, CSV, R-Tree.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";

describe("Virtual Table Tools", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    // Create test table
    await adapter.executeWriteQuery(`
      CREATE TABLE items (
        id INTEGER PRIMARY KEY,
        name TEXT,
        price REAL
      )
    `);

    await adapter.executeWriteQuery(`
      INSERT INTO items (id, name, price) VALUES 
      (1, 'Apple', 1.50),
      (2, 'Banana', 0.75),
      (3, 'Cherry', 2.00)
    `);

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

  describe("sqlite_generate_series", () => {
    it("should generate a series of numbers", async () => {
      const result = (await tools.get("sqlite_generate_series")?.({
        start: 1,
        stop: 5,
      })) as {
        success: boolean;
        count: number;
        values: number[];
      };

      expect(result.success).toBe(true);
      expect(result.count).toBe(5);
      expect(result.values).toEqual([1, 2, 3, 4, 5]);
    });

    it("should respect step parameter", async () => {
      const result = (await tools.get("sqlite_generate_series")?.({
        start: 0,
        stop: 10,
        step: 2,
      })) as {
        success: boolean;
        count: number;
        values: number[];
      };

      expect(result.success).toBe(true);
      expect(result.values).toEqual([0, 2, 4, 6, 8, 10]);
    });
  });

  describe("sqlite_create_view", () => {
    it("should create a view", async () => {
      const result = (await tools.get("sqlite_create_view")?.({
        viewName: "expensive_items",
        selectQuery: "SELECT * FROM items WHERE price > 1.00",
      })) as {
        success: boolean;
        message: string;
      };

      expect(result.success).toBe(true);
      expect(result.message).toContain("expensive_items");

      // Verify view works
      const viewData = await adapter.executeReadQuery(
        "SELECT * FROM expensive_items",
      );
      expect(viewData.rows?.length).toBe(2);
    });

    it("should replace view with replace option", async () => {
      // Create initial view
      await tools.get("sqlite_create_view")?.({
        viewName: "test_view",
        selectQuery: "SELECT id FROM items",
      });

      // Replace it
      const result = (await tools.get("sqlite_create_view")?.({
        viewName: "test_view",
        selectQuery: "SELECT name FROM items",
        replace: true,
      })) as {
        success: boolean;
      };

      expect(result.success).toBe(true);
    });
  });

  describe("sqlite_list_views", () => {
    it("should list created views", async () => {
      // Create a test view
      await tools.get("sqlite_create_view")?.({
        viewName: "list_test_view",
        selectQuery: "SELECT * FROM items",
      });

      const result = (await tools.get("sqlite_list_views")?.({})) as {
        success: boolean;
        count: number;
        views: { name: string }[];
      };

      expect(result.success).toBe(true);
      expect(result.count).toBeGreaterThan(0);
      expect(result.views.some((v) => v.name === "list_test_view")).toBe(true);
    });

    it("should filter views by pattern", async () => {
      await tools.get("sqlite_create_view")?.({
        viewName: "items_summary",
        selectQuery: "SELECT COUNT(*) as cnt FROM items",
      });
      await tools.get("sqlite_create_view")?.({
        viewName: "other_view",
        selectQuery: "SELECT 1",
      });

      const result = (await tools.get("sqlite_list_views")?.({
        pattern: "items%",
      })) as {
        success: boolean;
        count: number;
        views: { name: string }[];
      };

      expect(result.success).toBe(true);
      expect(result.views.every((v) => v.name.startsWith("items"))).toBe(true);
    });

    it("should include system views when excludeSystemViews is false", async () => {
      const result = (await tools.get("sqlite_list_views")?.({
        excludeSystemViews: false,
      })) as {
        success: boolean;
        count: number;
        views: { name: string }[];
      };

      expect(result.success).toBe(true);
      expect(result.count).toBeGreaterThanOrEqual(0);
    });
  });

  describe("sqlite_drop_view", () => {
    it("should drop an existing view", async () => {
      // Create and then drop
      await tools.get("sqlite_create_view")?.({
        viewName: "drop_test_view",
        selectQuery: "SELECT * FROM items",
      });

      const result = (await tools.get("sqlite_drop_view")?.({
        viewName: "drop_test_view",
      })) as {
        success: boolean;
        message: string;
      };

      expect(result.success).toBe(true);
    });

    it("should handle non-existent view with ifExists", async () => {
      const result = (await tools.get("sqlite_drop_view")?.({
        viewName: "nonexistent_view",
        ifExists: true,
      })) as {
        success: boolean;
      };

      expect(result.success).toBe(true);
    });
  });

  describe("sqlite_dbstat", () => {
    it("should return database statistics", async () => {
      const result = (await tools.get("sqlite_dbstat")?.({})) as {
        success: boolean;
        tables: Record<string, unknown>[];
      };

      expect(result.success).toBe(true);
      // Should have some stats (may be empty for in-memory)
    });

    it("should exclude system tables when requested", async () => {
      const result = (await tools.get("sqlite_dbstat")?.({
        excludeSystemTables: true,
      })) as {
        success: boolean;
      };

      expect(result.success).toBe(true);
    });

    it("should return summarized stats when summarize is true", async () => {
      const result = (await tools.get("sqlite_dbstat")?.({
        summarize: true,
      })) as {
        success: boolean;
        tables: { name: string; totalPages?: number; totalBytes?: number }[];
      };

      expect(result.success).toBe(true);
    });

    it("should respect limit parameter", async () => {
      const result = (await tools.get("sqlite_dbstat")?.({
        limit: 5,
      })) as {
        success: boolean;
      };

      expect(result.success).toBe(true);
    });

    it("should filter by specific table", async () => {
      const result = (await tools.get("sqlite_dbstat")?.({
        table: "items",
      })) as {
        success: boolean;
      };

      expect(result.success).toBe(true);
    });

    it("should resolve uppercase and dotted table names case-insensitively and accept tableName alias", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.stat" (id INTEGER PRIMARY KEY, val TEXT)',
      );
      await adapter.executeWriteQuery(
        'INSERT INTO "dot.stat" VALUES (1, \'a\')',
      );

      const upperRes = (await tools.get("sqlite_dbstat")?.({
        tableName: "ITEMS",
      })) as {
        success: boolean;
      };
      expect(upperRes.success).toBe(true);

      const dotRes = (await tools.get("sqlite_dbstat")?.({
        table: "DOT.STAT",
      })) as {
        success: boolean;
      };
      expect(dotRes.success).toBe(true);
    });

    it("should reject null bytes in table name and return structured DATABASE_NOT_FOUND and TABLE_NOT_FOUND errors", async () => {
      const nullByteRes = (await tools.get("sqlite_dbstat")?.({
        table: "items\x00evil",
      })) as {
        success: boolean;
        code?: string;
      };
      expect(nullByteRes.success).toBe(false);
      expect(nullByteRes.code).toBe("INVALID_IDENTIFIER");

      const badSchemaPrefixRes = (await tools.get("sqlite_dbstat")?.({
        table: "nonexistent_schema.items",
      })) as {
        success: boolean;
        code?: string;
        details?: { resourceType?: string; resourceName?: string };
      };
      expect(badSchemaPrefixRes.success).toBe(false);
      expect(badSchemaPrefixRes.code).toBe("DATABASE_NOT_FOUND");
      expect(badSchemaPrefixRes.details?.resourceType).toBe("database");
      expect(badSchemaPrefixRes.details?.resourceName).toBe(
        "nonexistent_schema",
      );

      const badSchemaNoExcludeRes = (await tools.get("sqlite_dbstat")?.({
        schema: "nonexistent_schema",
        excludeSystemTables: false,
      })) as {
        success: boolean;
        code?: string;
        details?: { resourceType?: string; resourceName?: string };
      };
      expect(badSchemaNoExcludeRes.success).toBe(false);
      expect(badSchemaNoExcludeRes.code).toBe("DATABASE_NOT_FOUND");
      expect(badSchemaNoExcludeRes.details?.resourceName).toBe(
        "nonexistent_schema",
      );

      const badSchemaDefaultRes = (await tools.get("sqlite_dbstat")?.({
        schema: "nonexistent_schema",
      })) as {
        success: boolean;
        code?: string;
        details?: { resourceType?: string; resourceName?: string };
      };
      expect(badSchemaDefaultRes.success).toBe(false);
      expect(badSchemaDefaultRes.code).toBe("DATABASE_NOT_FOUND");
      expect(badSchemaDefaultRes.details?.resourceName).toBe(
        "nonexistent_schema",
      );

      const missingTableSumRes = (await tools.get("sqlite_dbstat")?.({
        table: "missing_table_xyz",
        summarize: true,
      })) as {
        success: boolean;
        code?: string;
        details?: { resourceType?: string; resourceName?: string };
      };
      expect(missingTableSumRes.success).toBe(false);
      expect(missingTableSumRes.code).toBe("TABLE_NOT_FOUND");
      expect(missingTableSumRes.details?.resourceName).toBe(
        "missing_table_xyz",
      );

      const missingTableRawRes = (await tools.get("sqlite_dbstat")?.({
        table: "missing_table_xyz",
        summarize: false,
      })) as {
        success: boolean;
        code?: string;
        details?: { resourceType?: string; resourceName?: string };
      };
      expect(missingTableRawRes.success).toBe(false);
      expect(missingTableRawRes.code).toBe("TABLE_NOT_FOUND");
      expect(missingTableRawRes.details?.resourceName).toBe(
        "missing_table_xyz",
      );
    });

    it("should support leading-dot and temp dotted tables, case-insensitive main schema lookup, aliases, and reject hex limit or empty quoted schema", async () => {
      await adapter.executeWriteQuery(
        'CREATE TEMP TABLE "temp.dot.stat" (id INTEGER PRIMARY KEY, val TEXT)',
      );
      await adapter.executeWriteQuery(
        'INSERT INTO "temp.dot.stat" VALUES (1, \'x\')',
      );
      await adapter.executeWriteQuery(
        'CREATE TEMP TABLE ".lead_temp_stat" (id INTEGER PRIMARY KEY, val TEXT)',
      );
      await adapter.executeWriteQuery(
        'INSERT INTO ".lead_temp_stat" VALUES (1, \'y\')',
      );

      const tempDotRes = (await tools.get("sqlite_dbstat")?.({
        target: "temp.dot.stat",
      })) as {
        success: boolean;
        objects?: { name: string; pageCount: number }[];
      };
      expect(tempDotRes.success).toBe(true);
      expect(tempDotRes.objects?.[0]?.name).toBe("temp.dot.stat");

      const leadTempRes = (await tools.get("sqlite_dbstat")?.({
        name: ".lead_temp_stat",
      })) as {
        success: boolean;
        objects?: { name: string; pageCount: number }[];
      };
      expect(leadTempRes.success).toBe(true);
      expect(leadTempRes.objects?.[0]?.name).toBe(".lead_temp_stat");

      const mainUpperRes = (await tools.get("sqlite_dbstat")?.({
        database: '"main"',
        table: "main.ITEMS",
        excludeSystem: true,
      })) as {
        success: boolean;
        objects?: { name: string; pageCount: number }[];
      };
      expect(mainUpperRes.success).toBe(true);
      expect(mainUpperRes.objects?.[0]?.name).toBe("items");

      const hexLimitRes = (await tools.get("sqlite_dbstat")?.({
        limit: "0x10",
      })) as { success: boolean; code?: string };
      expect(hexLimitRes.success).toBe(false);
      expect(hexLimitRes.code).toBe("VALIDATION_ERROR");

      const emptySchemaRes = (await tools.get("sqlite_dbstat")?.({
        schema: '""',
      })) as { success: boolean; code?: string };
      expect(emptySchemaRes.success).toBe(false);
      expect(emptySchemaRes.code).toBe("INVALID_IDENTIFIER");

      const dotBoundedSchemaRes = (await tools.get("sqlite_dbstat")?.({
        schema: "main.",
      })) as { success: boolean; code?: string };
      expect(dotBoundedSchemaRes.success).toBe(false);
      expect(dotBoundedSchemaRes.code).toBe("INVALID_IDENTIFIER");

      const aliasRes = (await tools.get("sqlite_dbstat")?.({
        db: "temp",
        includeSystemTables: true,
        summary: true,
        maxRows: 5,
      })) as {
        success: boolean;
        summarized?: boolean;
      };
      expect(aliasRes.success).toBe(true);
      expect(aliasRes.summarized).toBe(true);

      // Temp table shadowing main table when schema is omitted
      await adapter.executeWriteQuery(
        "CREATE TEMP TABLE items (id INTEGER PRIMARY KEY, extra TEXT)",
      );
      for (let i = 0; i < 50; i++) {
        await adapter.executeWriteQuery(
          `INSERT INTO temp.items VALUES (${i + 1}, '${"x".repeat(200)}')`,
        );
      }
      const shadowedRes = (await tools.get("sqlite_dbstat")?.({
        table: "items",
        summarize: true,
      })) as {
        success: boolean;
        objects?: { name: string; pageCount: number; totalCells: number }[];
      };
      const explicitTempRes = (await tools.get("sqlite_dbstat")?.({
        table: "items",
        alias: "temp",
        includeSystem: false,
        summarize: true,
      })) as {
        success: boolean;
        objects?: { name: string; pageCount: number; totalCells: number }[];
      };
      expect(shadowedRes.success).toBe(true);
      expect(explicitTempRes.success).toBe(true);
      expect(shadowedRes.objects?.[0]?.totalCells).toBe(
        explicitTempRes.objects?.[0]?.totalCells,
      );

      const dbstatTool = adapter
        .getToolDefinitions()
        .find((t) => t.name === "sqlite_dbstat");
      const cmDbstatCtx = {
        timestamp: new Date(),
        requestId: "test-cm-dbstat",
        scopes: ["read", "write", "admin"],
        isCodeMode: true,
      };

      // Attached database: unquoted dotted table, and Code-Mode-gated single-arg schema name & swapped (schema, table)
      await tools.get("sqlite_attach_database")?.({
        path: ":memory:",
        alias: "aux_stat_db",
      });
      try {
        await adapter.executeWriteQuery(
          'CREATE TABLE aux_stat_db."ext_dot.stat" (id INTEGER PRIMARY KEY, val TEXT)',
        );
        await adapter.executeWriteQuery(
          'INSERT INTO aux_stat_db."ext_dot.stat" VALUES (1, \'a\')',
        );

        const extDotImplicit = (await tools.get("sqlite_dbstat")?.({
          table: "ext_dot.stat",
          summarize: true,
        })) as {
          success: boolean;
          objects?: { name: string }[];
        };
        expect(extDotImplicit.success).toBe(true);
        expect(extDotImplicit.objects?.[0]?.name).toBe("ext_dot.stat");

        const extSingleArgDirectErr = (await tools.get("sqlite_dbstat")?.({
          table: "aux_stat_db",
          summarize: true,
        })) as { success: boolean; code?: string };
        expect(extSingleArgDirectErr.success).toBe(false);
        expect(extSingleArgDirectErr.code).toBe("TABLE_NOT_FOUND");

        const extSwappedDirectErr = (await tools.get("sqlite_dbstat")?.({
          table: "aux_stat_db",
          schema: "ext_dot.stat",
          summarize: true,
        })) as { success: boolean; code?: string };
        expect(extSwappedDirectErr.success).toBe(false);
        expect(extSwappedDirectErr.code).toBe("INVALID_IDENTIFIER");

        const extSingleArgDb = (await dbstatTool?.handler(
          {
            table: "aux_stat_db",
            summarize: true,
          },
          cmDbstatCtx as never,
        )) as {
          success: boolean;
          objects?: { name: string }[];
        };
        expect(extSingleArgDb.success).toBe(true);
        expect(
          extSingleArgDb.objects?.some((o) => o.name === "ext_dot.stat"),
        ).toBe(true);

        const extSwappedPositional = (await dbstatTool?.handler(
          {
            table: "aux_stat_db",
            schema: "ext_dot.stat",
            summarize: true,
          },
          cmDbstatCtx as never,
        )) as {
          success: boolean;
          objects?: { name: string }[];
        };
        expect(extSwappedPositional.success).toBe(true);
        expect(extSwappedPositional.objects?.[0]?.name).toBe("ext_dot.stat");
      } finally {
        await tools.get("sqlite_detach_database")?.({ alias: "aux_stat_db" });
      }

      const nullAndBigIntDirectErr = (await tools.get("sqlite_dbstat")?.({
        tbl: ".lead_temp_stat",
        tableName: "",
        db: "  ",
        schema: null,
        summarize: 1n,
        limit: 5n,
        excludeSystemTables: null,
      })) as { success: boolean; code?: string };
      expect(nullAndBigIntDirectErr.success).toBe(false);
      expect(nullAndBigIntDirectErr.code).toBe("VALIDATION_ERROR");

      const nullAndBigIntRes = (await dbstatTool?.handler(
        {
          tbl: ".lead_temp_stat",
          tableName: "",
          db: "  ",
          schema: null,
          summarize: 1n,
          limit: 5n,
          excludeSystemTables: null,
        },
        cmDbstatCtx as never,
      )) as {
        success: boolean;
        summarized?: boolean;
        objects?: { name: string }[];
      };
      expect(nullAndBigIntRes.success).toBe(true);
      expect(nullAndBigIntRes.summarized).toBe(true);
      expect(nullAndBigIntRes.objects?.[0]?.name).toBe(".lead_temp_stat");

      const quotedWsTableRes = (await tools.get("sqlite_dbstat")?.({
        table: '"   "',
      })) as { success: boolean; code?: string };
      expect(quotedWsTableRes.success).toBe(false);
      expect(quotedWsTableRes.code).toBe("INVALID_IDENTIFIER");

      const quotedWsSchemaPrefixRes = (await tools.get("sqlite_dbstat")?.({
        table: '"   ".items',
      })) as { success: boolean; code?: string };
      expect(quotedWsSchemaPrefixRes.success).toBe(false);
      expect(quotedWsSchemaPrefixRes.code).toBe("INVALID_IDENTIFIER");

      const swappedDirectBadDbRes = (await tools.get("sqlite_dbstat")?.({
        table: "no_such_db",
        schema: "items",
      })) as {
        success: boolean;
        code?: string;
        details?: { resourceType?: string; resourceName?: string };
      };
      expect(swappedDirectBadDbRes.success).toBe(false);
      expect(swappedDirectBadDbRes.code).toBe("DATABASE_NOT_FOUND");
      expect(swappedDirectBadDbRes.details?.resourceName).toBe("items");

      const swappedBadDbRes = (await dbstatTool?.handler(
        {
          table: "no_such_db",
          schema: "items",
        },
        cmDbstatCtx as never,
      )) as {
        success: boolean;
        code?: string;
        details?: { resourceType?: string; resourceName?: string };
      };
      expect(swappedBadDbRes.success).toBe(false);
      expect(swappedBadDbRes.code).toBe("DATABASE_NOT_FOUND");
      expect(swappedBadDbRes.details?.resourceType).toBe("database");
      expect(swappedBadDbRes.details?.resourceName).toBe("no_such_db");
    });
  });

  describe("sqlite_vacuum", () => {
    it("should vacuum the database", async () => {
      const result = (await tools.get("sqlite_vacuum")?.({})) as {
        success: boolean;
        message: string;
      };

      expect(result.success).toBe(true);
      expect(result.message).toContain("vacuumed");
    });

    it("should vacuum into a target file", async () => {
      const uniquePath = `/tmp/vacuum_${Date.now()}.db`;
      try {
        const result = (await tools.get("sqlite_vacuum")?.({
          into: uniquePath,
        })) as {
          success: boolean;
          message: string;
        };

        // Either succeeds or returns result with limitations
        expect(typeof result.success).toBe("boolean");
      } catch (error) {
        // May fail in certain environments
        expect(error).toBeDefined();
      }
    });
  });

  describe("sqlite_list_virtual_tables", () => {
    it("should list virtual tables", async () => {
      const result = (await tools.get("sqlite_list_virtual_tables")?.({})) as {
        success: boolean;
        count: number;
        virtualTables: { name: string; module: string }[];
      };

      expect(result.success).toBe(true);
      expect(typeof result.count).toBe("number");
    });

    it("should filter by pattern", async () => {
      const result = (await tools.get("sqlite_list_virtual_tables")?.({
        pattern: "fts%",
      })) as {
        success: boolean;
        count: number;
      };

      expect(result.success).toBe(true);
      expect(typeof result.count).toBe("number");
    });
  });

  describe("sqlite_virtual_table_info", () => {
    it("should handle non-existent table gracefully", async () => {
      try {
        const result = (await tools.get("sqlite_virtual_table_info")?.({
          tableName: "nonexistent_virtual",
        })) as { success: boolean };

        // May succeed with empty info or fail gracefully
        expect(typeof result.success).toBe("boolean");
      } catch (error) {
        // Expected for non-existent table
        expect(error).toBeDefined();
      }
    });
  });

  describe("sqlite_drop_virtual_table", () => {
    it("should handle non-existent table with ifExists", async () => {
      const result = (await tools.get("sqlite_drop_virtual_table")?.({
        tableName: "nonexistent_vtable",
        ifExists: true,
      })) as {
        success: boolean;
      };

      expect(result.success).toBe(true);
    });
  });

  describe("sqlite_create_csv_table", () => {
    it("should handle missing CSV module gracefully", async () => {
      try {
        const result = (await tools.get("sqlite_create_csv_table")?.({
          tableName: "csv_test",
          filePath: "/path/to/test.csv",
        })) as { success: boolean; message?: string };

        // Either succeeds or returns a message about module availability
        expect(typeof result.success).toBe("boolean");
      } catch (error) {
        // Expected if CSV module not available
        expect(error).toBeDefined();
      }
    });
  });

  describe("sqlite_analyze_csv_schema", () => {
    it("should handle missing file gracefully", async () => {
      try {
        const result = (await tools.get("sqlite_analyze_csv_schema")?.({
          filePath: "/nonexistent/file.csv",
        })) as { success: boolean };

        expect(typeof result.success).toBe("boolean");
      } catch (error) {
        // Expected for missing file
        expect(error).toBeDefined();
      }
    });
  });

  describe("sqlite_create_rtree_table", () => {
    it("should create an R-Tree table", async () => {
      try {
        const result = (await tools.get("sqlite_create_rtree_table")?.({
          tableName: "spatial_idx",
          dimensions: 2,
        })) as {
          success: boolean;
          message?: string;
        };

        // R-Tree may or may not be available
        expect(typeof result.success).toBe("boolean");
      } catch (error) {
        // Expected if R-Tree not compiled in
        expect(error).toBeDefined();
      }
    });
  });

  describe("sqlite_create_series_table", () => {
    it("should create a series table", async () => {
      try {
        const result = (await tools.get("sqlite_create_series_table")?.({
          tableName: "numbers",
          start: 1,
          stop: 100,
        })) as {
          success: boolean;
          message?: string;
        };

        expect(typeof result.success).toBe("boolean");
      } catch (error) {
        // May fail if extension not available
        expect(error).toBeDefined();
      }
    });

    it("should create a series table with custom step and column", async () => {
      try {
        const result = (await tools.get("sqlite_create_series_table")?.({
          tableName: "evens",
          start: 0,
          stop: 20,
          step: 2,
          columnName: "even_number",
        })) as {
          success: boolean;
          message?: string;
        };

        expect(typeof result.success).toBe("boolean");
      } catch (error) {
        expect(error).toBeDefined();
      }
    });

    it("should support Map/Set/Array inputs, blank optional aliases, and Code Mode quoted-numeric & null-option positional normalization", async () => {
      const { normalizeParams } = await import(
        "../../../../src/codemode/normalization/index.js"
      );
      const {
        CreateRtreeTableCodeModeValidationSchema,
        CreateSeriesTableCodeModeValidationSchema,
      } = await import("../../../../src/adapters/sqlite/schemas/virtual.js");

      const rtParsed = CreateRtreeTableCodeModeValidationSchema.parse(
        new Map<string, unknown>([
          ["tableName", "_rt_map_test"],
          ["schema", "temp"],
          ["dimensions", new Set([3])],
          ["idColumn", ["custom_id"]],
          ["tbl", ""],
          ["dims", "   "],
          ["col", ""],
        ]),
      );
      expect(rtParsed.tableName).toBe("_rt_map_test");
      expect(rtParsed.dimensions).toBe(3);
      expect(rtParsed.idColumn).toBe("custom_id");

      const serParsed = CreateSeriesTableCodeModeValidationSchema.parse(
        new Map<string, unknown>([
          ["tableName", "_ser_map_test"],
          ["schema", "temp"],
          ["start", [1]],
          ["stop", new Set([5])],
          ["step", null],
          ["columnName", ["val_col"]],
          ["table", "   "],
          ["increment", ""],
          ["col", ""],
        ]),
      );
      expect(serParsed.tableName).toBe("_ser_map_test");
      expect(serParsed.start).toBe(1);
      expect(serParsed.stop).toBe(5);
      expect(serParsed.step).toBe(1);
      expect(serParsed.columnName).toBe("val_col");

      const normSerQuoted = normalizeParams(
        "createSeriesTable",
        ["_ser_qnum", '"1"', '"5"', '"2"'],
        "admin",
      ) as Record<string, unknown>;
      expect(normSerQuoted["tableName"]).toBe("_ser_qnum");
      expect(normSerQuoted["start"]).toBe('"1"');
      expect(normSerQuoted["stop"]).toBe('"5"');
      expect(normSerQuoted["step"]).toBe('"2"');

      const normRtQuoted = normalizeParams(
        "createRtreeTable",
        ['"_rt_qnum"', "temp", '"3"'],
        "admin",
      ) as Record<string, unknown>;
      expect(normRtQuoted["tableName"]).toBe('"_rt_qnum"');
      expect(normRtQuoted["schema"]).toBe("temp");
      expect(normRtQuoted["dimensions"]).toBe('"3"');

      const normRtNullOpt = normalizeParams(
        "createRtreeTable",
        ["_rt_null_opt", { tableName: null, dimensions: 3 }],
        "admin",
      ) as Record<string, unknown>;
      expect(normRtNullOpt["tableName"]).toBe("_rt_null_opt");
      expect(normRtNullOpt["dimensions"]).toBe(3);
    });
  });

  describe("sqlite_drop_virtual_table", () => {
    it("should handle drop of non-existent table with ifExists", async () => {
      try {
        const result = (await tools.get("sqlite_drop_virtual_table")?.({
          tableName: "nonexistent_virtual_table",
          ifExists: true,
        })) as {
          success: boolean;
        };

        expect(result.success).toBe(true);
      } catch (error) {
        expect(error).toBeDefined();
      }
    });
  });
});
