import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { z } from "zod";
import {
  StorageAnalysisSchema,
  StorageAnalysisValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/introspection.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../../utils/test-adapter.js";

describe("Storage Analysis Tool", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;
  let codeModeTools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    // Get tools as a map for easy access
    tools = new Map();
    codeModeTools = new Map();
    const toolDefs = adapter.getToolDefinitions();
    const context = { scopes: ["read"] };
    const codeModeContext = { ...context, isCodeMode: true };

    for (const tool of toolDefs) {
      if (tool.group === "introspection") {
        tools.set(tool.name, (params) => tool.handler(params, context as never));
        codeModeTools.set(tool.name, (params) =>
          tool.handler(params, codeModeContext as never),
        );
      }
    }
  });

  afterEach(async () => {
    await adapter.disconnect();
  });

  describe("sqlite_storage_analysis", () => {
    it("should return basic storage analysis", async () => {
      // Create some data
      await adapter.executeWriteQuery("CREATE TABLE storage_test (id INTEGER PRIMARY KEY, data TEXT)");
      await adapter.executeWriteQuery("INSERT INTO storage_test (data) VALUES ('test1'), ('test2')");

      const result = (await tools.get("sqlite_storage_analysis")?.({})) as {
        success: boolean;
        database: {
          totalSizeBytes: number;
          pageSize: number;
          totalPages: number;
          freePages: number;
          fragmentationPct: number;
          journalMode: string;
          autoVacuum: string;
        };
        tables: { name: string }[];
        recommendations: unknown[];
      };

      expect(result.success).toBe(true);
      expect(result.database.pageSize).toBeGreaterThan(0);
      expect(result.database.totalPages).toBeGreaterThan(0);
      expect(result.database.journalMode).toBeDefined();
      expect(Array.isArray(result.tables)).toBe(true);
      expect(Array.isArray(result.recommendations)).toBe(true);

      const tableNames = result.tables.map(t => t.name);
      expect(tableNames).toContain("storage_test");
    });

    it("should handle error when limit is invalid", async () => {
      const result = (await tools.get("sqlite_storage_analysis")?.({
        limit: 1000
      })) as { success: boolean; error: string };

      expect(result.success).toBe(false);
      expect(result.error).toContain("limit: Too big");
    });

    it("should respect excludeSystemTables false", async () => {
      const result = (await tools.get("sqlite_storage_analysis")?.({
        excludeSystemTables: false
      })) as {
        success: boolean;
        tables: { name: string }[];
      };

      expect(result.success).toBe(true);
    });

    it("should omit tables array if includeTableDetails is false", async () => {
      const result = (await tools.get("sqlite_storage_analysis")?.({
        includeTableDetails: false
      })) as Record<string, unknown>;

      expect(result["success"]).toBe(true);
      expect(result["tables"]).toBeUndefined();
      expect("tables" in result).toBe(false);
    });

    it("should accurately count rows for tables with literal dots and exclude _mcp_ internal tables by default", async () => {
      await adapter.executeWriteQuery('CREATE TABLE "dot.storage" (id INTEGER PRIMARY KEY, val TEXT)');
      await adapter.executeWriteQuery('INSERT INTO "dot.storage" (val) VALUES (\'a\'), (\'b\'), (\'c\')');
      await adapter.executeWriteQuery("CREATE TABLE _mcp_metadata (id INTEGER PRIMARY KEY)");

      const result = (await tools.get("sqlite_storage_analysis")?.({
        limit: 10,
      })) as {
        success: boolean;
        tables: { name: string; rowCount: number; avgRowBytes: number }[];
      };

      expect(result.success).toBe(true);
      const dotted = result.tables.find((t) => t.name === "dot.storage");
      expect(dotted).toBeDefined();
      expect(dotted?.rowCount).toBe(3);
      expect(dotted?.avgRowBytes).toBeGreaterThan(0);
      expect(result.tables.some((t) => t.name === "_mcp_metadata")).toBe(false);

      const cmResult = (await codeModeTools.get("sqlite_storage_analysis")?.({
        maxTables: 10,
      })) as {
        success: boolean;
        tables: { name: string; rowCount: number }[];
      };
      expect(cmResult.success).toBe(true);
      expect(
        cmResult.tables.some((t) => t.name === "dot.storage" && t.rowCount === 3),
      ).toBe(true);
    });

    it("should reject non-decimal or fractional limit values and enforce strict Direct MCP literal types", async () => {
      for (const badLimit of ["0x10", "Infinity", 2.5, "2.5", "5", "'5'", -0, 0]) {
        const res = (await tools.get("sqlite_storage_analysis")?.({
          limit: badLimit,
        })) as { success: boolean; code?: string };
        expect(res.success).toBe(false);
        expect(res.code).toBe("VALIDATION_ERROR");
      }

      for (const badCodeModeLimit of ["0x10", "Infinity", 2.5, "2.5"]) {
        const res = (await codeModeTools.get("sqlite_storage_analysis")?.({
          limit: badCodeModeLimit,
        })) as { success: boolean; code?: string };
        expect(res.success).toBe(false);
        expect(res.code).toBe("VALIDATION_ERROR");
      }
    });

    it("should not let TEMP tables shadow main table row counts", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE shadow_target (id INTEGER PRIMARY KEY, val TEXT)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO shadow_target (val) VALUES ('one'), ('two'), ('three')",
      );
      // Create an empty TEMP table with the exact same name
      await adapter.executeWriteQuery(
        "CREATE TEMP TABLE shadow_target (id INTEGER PRIMARY KEY)",
      );

      const result = (await tools.get("sqlite_storage_analysis")?.({})) as {
        success: boolean;
        tables: { name: string; rowCount: number; avgRowBytes: number }[];
      };

      expect(result.success).toBe(true);
      const tbl = result.tables.find((t) => t.name === "shadow_target");
      expect(tbl).toBeDefined();
      expect(tbl?.rowCount).toBe(3);
      expect(tbl?.avgRowBytes).toBeGreaterThan(0);
    });

    it("should coerce null optional parameters and always exclude internal sqlite_ and _mcp_ tables even when excludeSystemTables is false", async () => {
      await adapter.executeWriteQuery("CREATE TABLE _mcp_internal_test (id INTEGER PRIMARY KEY)");
      await adapter.executeWriteQuery("CREATE TABLE user_storage_tbl (id INTEGER PRIMARY KEY, name TEXT)");
      await adapter.executeWriteQuery("INSERT INTO user_storage_tbl (name) VALUES ('a')");

      const nullRes = (await tools.get("sqlite_storage_analysis")?.({
        includeTableDetails: null,
        excludeSystemTables: null,
        limit: null,
      })) as {
        success: boolean;
        tables: { name: string }[];
      };
      expect(nullRes.success).toBe(true);
      expect(nullRes.tables.some((t) => t.name === "user_storage_tbl")).toBe(true);

      const directIncludeSysRes = (await tools.get("sqlite_storage_analysis")?.({
        excludeSystemTables: false,
        includeTableDetails: true,
        limit: 20,
      })) as {
        success: boolean;
        tables: { name: string }[];
      };
      expect(directIncludeSysRes.success).toBe(true);
      expect(
        directIncludeSysRes.tables.some(
          (t) => t.name.startsWith("sqlite_") || t.name.startsWith("_mcp_"),
        ),
      ).toBe(false);

      const includeSysRes = (await codeModeTools.get("sqlite_storage_analysis")?.({
        includeSystemTables: true,
        tableDetails: true,
        maxResults: 20,
      })) as {
        success: boolean;
        tables: { name: string }[];
      };
      expect(includeSysRes.success).toBe(true);
      expect(
        includeSysRes.tables.some(
          (t) => t.name.startsWith("sqlite_") || t.name.startsWith("_mcp_"),
        ),
      ).toBe(false);
    });

    it("should not exclude user tables matching unescaped LIKE wildcards (sqliteX*, AmcpB*) and should support Code Mode aliases/coercions", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE sqliteXtest (id INTEGER PRIMARY KEY, val TEXT)",
      );
      await adapter.executeWriteQuery(
        "CREATE TABLE AmcpBtest (id INTEGER PRIMARY KEY, val TEXT)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO sqliteXtest (val) VALUES ('a'), ('b')",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO AmcpBtest (val) VALUES ('c')",
      );

      const directRes = (await tools.get("sqlite_storage_analysis")?.({
        includeTableDetails: true,
        excludeSystemTables: true,
        limit: 5,
      })) as {
        success: boolean;
        tables: { name: string; rowCount: number }[];
      };
      expect(directRes.success).toBe(true);
      expect(
        directRes.tables.some((t) => t.name === "sqliteXtest" && t.rowCount === 2),
      ).toBe(true);
      expect(
        directRes.tables.some((t) => t.name === "AmcpBtest" && t.rowCount === 1),
      ).toBe(true);

      const res = (await codeModeTools.get("sqlite_storage_analysis")?.({
        include_table_details: "'true'",
        exclude_system_tables: true,
        max_rows: "'5'",
      })) as {
        success: boolean;
        tables: { name: string; rowCount: number }[];
      };
      expect(res.success).toBe(true);
      expect(res.tables.some((t) => t.name === "sqliteXtest" && t.rowCount === 2)).toBe(true);
      expect(res.tables.some((t) => t.name === "AmcpBtest" && t.rowCount === 1)).toBe(true);

      const maxRowsRes = (await codeModeTools.get("sqlite_storage_analysis")?.({
        limit: "",
        maxRows: 1,
      })) as {
        success: boolean;
        tables: { name: string }[];
      };
      expect(maxRowsRes.success).toBe(true);
      expect(maxRowsRes.tables).toHaveLength(1);
    });

    it("should expose MCP JSON Schema properties, handle undefined params, and remain idempotent after SDK pre-parse", async () => {
      expect(StorageAnalysisSchema._zod.def.type).toBe("object");
      const jsonSchema = z.toJSONSchema(StorageAnalysisSchema, { io: "input" });
      expect(jsonSchema.type).toBe("object");
      expect(jsonSchema.required).toBeUndefined();
      expect(jsonSchema.additionalProperties).toBe(false);
      expect(
        jsonSchema.properties !== undefined &&
          "includeTableDetails" in jsonSchema.properties &&
          "excludeSystemTables" in jsonSchema.properties &&
          "limit" in jsonSchema.properties,
      ).toBe(true);

      expect(StorageAnalysisValidationSchema.parse(undefined)).toEqual({});
      expect(() =>
        StorageAnalysisValidationSchema.parse({ maxTables: 5 }),
      ).toThrow();

      const undefRes = (await tools.get("sqlite_storage_analysis")?.(
        undefined,
      )) as {
        success: boolean;
        database?: { pageSize: number };
      };
      expect(undefRes.success).toBe(true);
      expect(undefRes.database?.pageSize).toBeGreaterThan(0);

      const preParsed = StorageAnalysisSchema.parse({
        includeTableDetails: false,
        excludeSystemTables: true,
        limit: 5,
      });
      const preParsedRes = (await tools.get("sqlite_storage_analysis")?.(
        preParsed,
      )) as Record<string, unknown>;
      expect(preParsedRes["success"]).toBe(true);
      expect("tables" in preParsedRes).toBe(false);
    });

    it("excludes FTS5 and R-Tree shadow tables from sqlite_storage_analysis when excludeSystemTables defaults to true", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE user_docs (id INTEGER PRIMARY KEY, body TEXT)",
      );
      await adapter.executeWriteQuery(
        "CREATE VIRTUAL TABLE docs_fts USING fts5(body)",
      );
      await adapter.executeWriteQuery(
        "CREATE VIRTUAL TABLE geo_rtree USING rtree(id, minX, maxX, minY, maxY)",
      );

      const res = (await tools.get("sqlite_storage_analysis")?.({
        includeTableDetails: true,
      })) as {
        success: boolean;
        tables: { name: string }[];
      };

      expect(res.success).toBe(true);
      const tableNames = res.tables.map((t) => t.name);
      expect(tableNames).toContain("user_docs");
      for (const name of tableNames) {
        expect(name).not.toMatch(/^docs_fts_(data|idx|content|docsize|config)$/);
        expect(name).not.toMatch(/^geo_rtree_(node|parent|rowid)$/);
      }
    });

    it("excludes mixed/uppercase virtual-table shadow tables from sqlite_storage_analysis", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE MixedCase_Users (id INTEGER PRIMARY KEY, body TEXT)",
      );
      await adapter.executeWriteQuery(
        "CREATE VIRTUAL TABLE Docs_FTS USING fts5(body)",
      );
      await adapter.executeWriteQuery(
        "CREATE VIRTUAL TABLE Places_RTree USING rtree(id, minX, maxX, minY, maxY)",
      );

      const res = (await tools.get("sqlite_storage_analysis")?.({
        includeTableDetails: true,
      })) as {
        success: boolean;
        tables: { name: string }[];
      };

      expect(res.success).toBe(true);
      const tableNames = res.tables.map((t) => t.name);
      expect(tableNames).toContain("MixedCase_Users");
      for (const name of tableNames) {
        expect(name).not.toMatch(/^Docs_FTS_/);
        expect(name).not.toMatch(/^Places_RTree_/);
      }
    });
  });
});
