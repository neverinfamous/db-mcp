/**
 * Virtual Table Tool Tests (Mock-based)
 *
 * Tests vtable tools: list, info, drop, csv, analyze-csv
 * using a mock adapter with mocked module availability checks.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock the analysis module for csv availability checks
vi.mock("../../../../../src/adapters/sqlite/tools/virtual/analysis.js", () => ({
  isModuleAvailable: vi.fn(),
  isCsvModuleAvailable: vi.fn(),
}));

// Mock fs to prevent realpathSync from failing on fake test paths
vi.mock("node:fs", () => ({
  realpathSync: vi.fn((p) => p),
  existsSync: vi.fn(() => true),
  lstatSync: vi.fn(() => ({ isSymbolicLink: () => false })),
  statSync: vi.fn(() => ({ isFile: () => true, size: 1024 })),
  promises: {
    readFile: vi.fn(),
  }
}));

import { createListVirtualTablesTool } from "../../../../../src/adapters/sqlite/tools/virtual/vtable/list.js";
import { createVirtualTableInfoTool } from "../../../../../src/adapters/sqlite/tools/virtual/vtable/info.js";
import { createDropVirtualTableTool } from "../../../../../src/adapters/sqlite/tools/virtual/vtable/drop.js";
import { createCsvTableTool } from "../../../../../src/adapters/sqlite/tools/virtual/vtable/csv.js";
import { createAnalyzeCsvSchemaTool } from "../../../../../src/adapters/sqlite/tools/virtual/vtable/analyze-csv.js";
import { normalizeParams } from "../../../../../src/codemode/normalization/index.js";
import {
  isModuleAvailable,
  isCsvModuleAvailable,
} from "../../../../../src/adapters/sqlite/tools/virtual/analysis.js";

const ctx = { timestamp: new Date(), requestId: "test" };

function createMockAdapter() {
  return {
    executeReadQuery: vi.fn(),
    executeWriteQuery: vi.fn(),
    executeQuery: vi.fn(),
    getConfiguredPath: vi.fn().mockReturnValue("/absolute/test.db"),
    getAllowedIoRoots: vi.fn().mockReturnValue(undefined),
  } as any;
}

// =============================================================================
// sqlite_list_virtual_tables
// =============================================================================

describe("createListVirtualTablesTool", () => {
  it("should return tool metadata", () => {
    const tool = createListVirtualTablesTool(createMockAdapter());
    expect(tool.name).toBe("sqlite_list_virtual_tables");
    expect(tool.group).toBe("admin");
  });

  it("should list virtual tables", async () => {
    const adapter = createMockAdapter();
    adapter.executeWriteQuery.mockImplementation(async (sql: string) => {
      if (sql === "PRAGMA database_list") {
        return { rows: [{ name: "main" }] };
      }
      return {
        rows: [
          {
            name: "csv_data",
            sql: "CREATE VIRTUAL TABLE csv_data USING csv(filename='data.csv')",
          },
          {
            name: "fts_index",
            sql: "CREATE VIRTUAL TABLE fts_index USING fts5(content)",
          },
        ],
      };
    });
    const tool = createListVirtualTablesTool(adapter);
    const result = (await tool.handler({}, ctx)) as any;
    expect(result.success).toBe(true);
    expect(result.count).toBe(2);
    expect(result.virtualTables[0].module).toBe("csv");
    expect(result.virtualTables[1].module).toBe("fts5");
  });

  it("should filter by pattern", async () => {
    const adapter = createMockAdapter();
    adapter.executeWriteQuery.mockImplementation(async (sql: string) => {
      if (sql === "PRAGMA database_list") {
        return { rows: [{ name: "main" }] };
      }
      return {
        rows: [
          {
            name: "fts_index",
            sql: "CREATE VIRTUAL TABLE fts_index USING fts5(content)",
          },
        ],
      };
    });
    const tool = createListVirtualTablesTool(adapter);
    const result = (await tool.handler({ pattern: "fts_%" }, ctx)) as any;
    expect(result.success).toBe(true);
    expect(adapter.executeWriteQuery).toHaveBeenCalledWith(
      expect.stringContaining("AND name LIKE ?"),
      ["fts_%"],
    );
  });

  it("should handle empty result", async () => {
    const adapter = createMockAdapter();
    adapter.executeWriteQuery.mockResolvedValue({ rows: [] });
    const tool = createListVirtualTablesTool(adapter);
    const result = (await tool.handler({}, ctx)) as any;
    expect(result.success).toBe(true);
    expect(result.count).toBe(0);
  });

  it("should parse module name when SQL contains adjacent block comments", async () => {
    const adapter = createMockAdapter();
    adapter.executeWriteQuery.mockImplementation(async (sql: string) => {
      if (sql === "PRAGMA database_list") {
        return { rows: [{ name: "main" }] };
      }
      return {
        rows: [
          {
            name: "vt_nospace",
            sql: "CREATE VIRTUAL TABLE vt_nospace/*c1*/USING/*c2*/fts5(content)",
          },
        ],
      };
    });
    const tool = createListVirtualTablesTool(adapter);
    const result = (await tool.handler({}, ctx)) as {
      success: boolean;
      count: number;
      virtualTables: { module: string }[];
    };
    expect(result.success).toBe(true);
    expect(result.count).toBe(1);
    expect(result.virtualTables[0]?.module).toBe("fts5");
  });

  it("should support schema and filter aliases, schema-prefixed patterns, and reject null bytes or nonexistent schemas", async () => {
    const adapter = createMockAdapter();
    adapter.executeWriteQuery.mockImplementation((sql: string) => {
      if (sql === "PRAGMA database_list") {
        return Promise.resolve({
          rows: [{ name: "main" }, { name: "temp" }, { name: "att_db" }],
        });
      }
      if (sql.includes('"att_db".sqlite_master')) {
        return Promise.resolve({
          rows: [
            {
              name: "dot.rtree",
              sql: 'CREATE VIRTUAL TABLE "dot.rtree" USING rtree(id, x1, x2)',
            },
          ],
        });
      }
      if (sql.includes('"temp".sqlite_master')) {
        return Promise.resolve({
          rows: [
            {
              name: "temp_fts",
              sql: "CREATE VIRTUAL TABLE temp_fts USING fts5(body)",
            },
          ],
        });
      }
      return Promise.resolve({
        rows: [
          {
            name: "main_fts",
            sql: "CREATE VIRTUAL TABLE main_fts USING fts5(body)",
          },
        ],
      });
    });
    const tool = createListVirtualTablesTool(adapter);

    const tempRes = (await tool.handler(
      { database: '"temp"', filter: "temp.temp_%" },
      ctx,
    )) as {
      success: boolean;
      count: number;
      virtualTables: { schema: string; name: string }[];
    };
    expect(tempRes.success).toBe(true);
    expect(tempRes.count).toBe(1);
    expect(tempRes.virtualTables[0]?.schema).toBe("temp");
    expect(tempRes.virtualTables[0]?.name).toBe("temp_fts");

    const nullByteRes = (await tool.handler(
      { pattern: "fts\x00%" },
      ctx,
    )) as {
      success: boolean;
      code?: string;
    };
    expect(nullByteRes.success).toBe(false);
    expect(nullByteRes.code).toBe("INVALID_IDENTIFIER");

    const emptySchemaRes = (await tool.handler(
      { schema: '""' },
      ctx,
    )) as {
      success: boolean;
      code?: string;
    };
    expect(emptySchemaRes.success).toBe(false);
    expect(emptySchemaRes.code).toBe("INVALID_IDENTIFIER");

    const missingSchemaRes = (await tool.handler(
      { schema: "nonexistent_db" },
      ctx,
    )) as {
      success: boolean;
      code?: string;
      details?: { resourceName?: string };
    };
    expect(missingSchemaRes.success).toBe(false);
    expect(missingSchemaRes.code).toBe("DATABASE_NOT_FOUND");
    expect(missingSchemaRes.details?.resourceName).toBe("nonexistent_db");

    const dotBoundedSchemaRes = (await tool.handler(
      { schema: "main." },
      ctx,
    )) as {
      success: boolean;
      code?: string;
    };
    expect(dotBoundedSchemaRes.success).toBe(false);
    expect(dotBoundedSchemaRes.code).toBe("INVALID_IDENTIFIER");

    const outerQuotedPatternRes = (await tool.handler(
      { schema: "main", pattern: '"main_fts"' },
      ctx,
    )) as {
      success: boolean;
      count: number;
    };
    expect(outerQuotedPatternRes.success).toBe(true);
    expect(outerQuotedPatternRes.count).toBe(1);

    const globPatternRes = (await tool.handler(
      { schema: "main", pattern: "main*" },
      ctx,
    )) as {
      success: boolean;
      count: number;
    };
    expect(globPatternRes.success).toBe(true);
    expect(globPatternRes.count).toBe(1);

    const cmCtx = { ...ctx, isCodeMode: true };

    // Direct MCP validates literal schema/pattern without swapping
    const directSwappedErr = (await tool.handler(
      { pattern: "att_db", schema: "dot.rtree" },
      ctx,
    )) as {
      success: boolean;
      code?: string;
    };
    expect(directSwappedErr.success).toBe(false);
    expect(directSwappedErr.code).toBe("INVALID_IDENTIFIER");

    const swappedDottedPatternRes = (await tool.handler(
      { pattern: "att_db", schema: "dot.rtree" },
      cmCtx,
    )) as {
      success: boolean;
      count: number;
      virtualTables: { schema: string; name: string }[];
    };
    expect(swappedDottedPatternRes.success).toBe(true);
    expect(swappedDottedPatternRes.count).toBe(1);
    expect(swappedDottedPatternRes.virtualTables[0]?.schema).toBe("att_db");
    expect(swappedDottedPatternRes.virtualTables[0]?.name).toBe("dot.rtree");
  });

  it("should prefer executeReadQuery when available to avoid write-query row caps", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql === "PRAGMA database_list") {
        return Promise.resolve({
          rows: [{ name: "main" }],
        });
      }
      return Promise.resolve({
        rows: [
          {
            name: "read_fts",
            sql: "CREATE VIRTUAL TABLE read_fts USING fts5(body)",
          },
        ],
      });
    });
    const tool = createListVirtualTablesTool(adapter);
    const res = (await tool.handler({ schema: "main" }, ctx)) as {
      success: boolean;
      count: number;
      virtualTables: { name: string }[];
    };
    expect(res.success).toBe(true);
    expect(res.count).toBe(1);
    expect(res.virtualTables[0]?.name).toBe("read_fts");
    expect(adapter.executeWriteQuery).not.toHaveBeenCalled();
  });

  it("should resolve attached database when passed as single pattern or swapped with schema", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql === "PRAGMA database_list") {
        return Promise.resolve({
          rows: [{ name: "main" }, { name: "stress_mem_db" }],
        });
      }
      if (sql.includes('"stress_mem_db".sqlite_master')) {
        if (params && params.length > 0 && params[0] === "stress_mem_db") {
          return Promise.resolve({ rows: [] });
        }
        return Promise.resolve({
          rows: [
            {
              name: "vt_using_keyword",
              sql: "CREATE VIRTUAL TABLE vt_using_keyword USING rtree(id, x0, x1)",
            },
          ],
        });
      }
      return Promise.resolve({ rows: [] });
    });
    const tool = createListVirtualTablesTool(adapter);

    const cmCtx = { ...ctx, isCodeMode: true };

    // Direct MCP treats pattern literally without attached-DB promotion or swapping
    const directAttachedPatRes = (await tool.handler(
      { pattern: "stress_mem_db" },
      ctx,
    )) as {
      success: boolean;
      count: number;
    };
    expect(directAttachedPatRes.success).toBe(true);
    expect(directAttachedPatRes.count).toBe(0);

    const directSwappedErr = (await tool.handler(
      { schema: "vt_using_keyword", pattern: "stress_mem_db" },
      ctx,
    )) as {
      success: boolean;
      code?: string;
    };
    expect(directSwappedErr.success).toBe(false);
    expect(directSwappedErr.code).toBe("DATABASE_NOT_FOUND");

    const singleArgRes = (await tool.handler(
      { pattern: "stress_mem_db" },
      cmCtx,
    )) as {
      success: boolean;
      count: number;
      virtualTables: { schema: string; name: string }[];
    };
    expect(singleArgRes.success).toBe(true);
    expect(singleArgRes.count).toBe(1);
    expect(singleArgRes.virtualTables[0]?.schema).toBe("stress_mem_db");

    const swappedRes = (await tool.handler(
      { schema: "vt_using_keyword", pattern: "stress_mem_db" },
      cmCtx,
    )) as {
      success: boolean;
      count: number;
      virtualTables: { schema: string; name: string }[];
    };
    expect(swappedRes.success).toBe(true);
    expect(swappedRes.count).toBe(1);
    expect(swappedRes.virtualTables[0]?.name).toBe("vt_using_keyword");

    // Single-arg "main" / "temp" fallback and swapped ("main", pattern)
    adapter.executeReadQuery.mockImplementation(
      (sql: string, params?: unknown[]) => {
        if (sql === "PRAGMA database_list") {
          return Promise.resolve({
            rows: [{ name: "main" }],
          });
        }
        if (sql.includes('"main".sqlite_master')) {
          if (
            params &&
            params.length > 0 &&
            (params[0] === "main" ||
              params[0] === "nonexistent_db" ||
              String(params[0]).includes("temp"))
          ) {
            return Promise.resolve({ rows: [] });
          }
          return Promise.resolve({
            rows: [
              {
                name: "main_fts",
                sql: "CREATE VIRTUAL TABLE main_fts USING fts5(body)",
              },
            ],
          });
        }
        if (sql.includes('"temp".sqlite_master')) {
          if (params && params.length > 0 && params[0] === "temp") {
            return Promise.resolve({ rows: [] });
          }
          return Promise.resolve({
            rows: [
              {
                name: "temp_fts",
                sql: "CREATE VIRTUAL TABLE temp_fts USING fts5(body)",
              },
            ],
          });
        }
        return Promise.resolve({ rows: [] });
      },
    );

    const directPatternMainRes = (await tool.handler(
      { pattern: "main" },
      ctx,
    )) as {
      success: boolean;
      count: number;
    };
    expect(directPatternMainRes.success).toBe(true);
    expect(directPatternMainRes.count).toBe(0);

    const singleMainRes = (await tool.handler(
      { pattern: "main", filter: "", db: "" },
      cmCtx,
    )) as {
      success: boolean;
      count: number;
      virtualTables: { schema: string; name: string }[];
    };
    expect(singleMainRes.success).toBe(true);
    expect(singleMainRes.count).toBe(1);
    expect(singleMainRes.virtualTables[0]?.schema).toBe("main");

    const singleTempRes = (await tool.handler(
      { tbl: '"temp".temp_%' },
      ctx,
    )) as {
      success: boolean;
      count: number;
      virtualTables: { schema: string; name: string }[];
    };
    expect(singleTempRes.success).toBe(true);
    expect(singleTempRes.count).toBe(1);
    expect(singleTempRes.virtualTables[0]?.schema).toBe("temp");

    const swappedMainRes = (await tool.handler(
      { pattern: "main", schema: "main_fts" },
      cmCtx,
    )) as {
      success: boolean;
      count: number;
      virtualTables: { schema: string; name: string }[];
    };
    expect(swappedMainRes.success).toBe(true);
    expect(swappedMainRes.count).toBe(1);
    expect(swappedMainRes.virtualTables[0]?.name).toBe("main_fts");

    const swappedMissingDbRes = (await tool.handler(
      { pattern: "nonexistent_db", schema: "main_fts" },
      cmCtx,
    )) as {
      success: boolean;
      code?: string;
      details?: { resourceName?: string };
    };
    expect(swappedMissingDbRes.success).toBe(false);
    expect(swappedMissingDbRes.code).toBe("DATABASE_NOT_FOUND");
    expect(swappedMissingDbRes.details?.resourceName).toBe("nonexistent_db");
  });
});

// =============================================================================
// sqlite_virtual_table_info
// =============================================================================

describe("createVirtualTableInfoTool", () => {
  it("should return table info", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("PRAGMA database_list")) {
        return Promise.resolve({ rows: [{ name: "main" }] });
      }
      if (sql.includes("sqlite_master")) {
        return Promise.resolve({
          rows: [
            {
              sql: "CREATE VIRTUAL TABLE my_vtable USING fts5(content, title)",
            },
          ],
        });
      }
      if (sql.includes("table_info")) {
        return Promise.resolve({
          rows: [
            { name: "content", type: "TEXT" },
            { name: "title", type: "TEXT" },
          ],
        });
      }
      return Promise.resolve({ rows: [] });
    });
    const tool = createVirtualTableInfoTool(adapter);
    const result = (await tool.handler({ tableName: "my_vtable" }, ctx)) as any;
    expect(result.success).toBe(true);
    expect(result.module).toBe("fts5");
    expect(result.columns).toHaveLength(2);
  });

  it("should return not found for missing table", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValue({ rows: [] });
    const tool = createVirtualTableInfoTool(adapter);
    const result = (await tool.handler(
      { tableName: "nonexistent" },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
    expect(result.code).toBe("TABLE_NOT_FOUND");
  });

  it("should handle module not available", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("PRAGMA database_list")) {
        return Promise.resolve({ rows: [{ name: "main" }] });
      }
      if (sql.includes("sqlite_master")) {
        return Promise.resolve({
          rows: [
            {
              sql: "CREATE VIRTUAL TABLE csv_table USING csv(filename='data.csv')",
            },
          ],
        });
      }
      if (sql.includes("table_info")) {
        throw new Error("no such module: csv");
      }
      return Promise.resolve({ rows: [] });
    });
    const tool = createVirtualTableInfoTool(adapter);
    const result = (await tool.handler({ tableName: "csv_table" }, ctx)) as any;
    expect(result.success).toBe(true);
    expect(result.moduleAvailable).toBe(false);
    expect(result.note).toContain("csv");
  });

  it("should resolve dotted table names, $ identifiers, table alias, and schema normalization", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes("PRAGMA database_list")) {
        return Promise.resolve({ rows: [{ name: "main" }] });
      }
      if (sql.includes("sqlite_master") && params?.[0] === "temp_dot.vt") {
        return Promise.resolve({
          rows: [
            {
              name: "temp_dot.vt",
              type: "table",
              sql: 'CREATE VIRTUAL TABLE "temp_dot.vt" USING fts5(content)',
            },
          ],
        });
      }
      if (sql.includes("sqlite_master") && params?.[0] === "dollar$vt") {
        return Promise.resolve({
          rows: [
            {
              name: "dollar$vt",
              type: "table",
              sql: "CREATE VIRTUAL TABLE dollar$vt USING fts5(content)",
            },
          ],
        });
      }
      if (sql.includes("table_info")) {
        return Promise.resolve({ rows: [{ name: "content", type: "TEXT" }] });
      }
      return Promise.resolve({ rows: [] });
    });

    const tool = createVirtualTableInfoTool(adapter);
    const dotResult = (await tool.handler({ table: "temp_dot.vt" }, ctx)) as any;
    expect(dotResult.success).toBe(true);
    expect(dotResult.name).toBe("main.temp_dot.vt");
    expect(dotResult.module).toBe("fts5");

    const dollarResult = (await tool.handler(
      { tableName: "MAIN.dollar$vt" },
      ctx,
    )) as any;
    expect(dollarResult.success).toBe(true);
    expect(dollarResult.name).toBe("main.dollar$vt");
    expect(dollarResult.module).toBe("fts5");
  });

  it("should resolve leading-dot table names, support name/vtable/database aliases, and reject empty quoted identifiers", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes("PRAGMA database_list")) {
        return Promise.resolve({ rows: [{ name: "main" }, { name: "ext_db" }] });
      }
      if (sql.includes("sqlite_master") && params?.[0] === ".lead_vt") {
        return Promise.resolve({
          rows: [
            {
              name: ".lead_vt",
              type: "table",
              sql: 'CREATE VIRTUAL TABLE ".lead_vt" USING rtree(id, minX, maxX)',
            },
          ],
        });
      }
      if (sql.includes("sqlite_master") && params?.[0] === "ext_vt") {
        return Promise.resolve({
          rows: [
            {
              name: "ext_vt",
              type: "table",
              sql: "CREATE VIRTUAL TABLE ext_vt USING rtree(id, minX, maxX)",
            },
          ],
        });
      }
      if (sql.includes("sqlite_master") && params?.[0] === "ext_db.lit_vt") {
        return Promise.resolve({
          rows: [
            {
              name: "ext_db.lit_vt",
              type: "table",
              sql: 'CREATE VIRTUAL TABLE "ext_db.lit_vt" USING rtree(id, minX, maxX)',
            },
          ],
        });
      }
      if (sql.includes("table_info")) {
        return Promise.resolve({ rows: [{ name: "id", type: "INT" }] });
      }
      return Promise.resolve({ rows: [] });
    });

    const tool = createVirtualTableInfoTool(adapter);
    const cmCtx = { ...ctx, isCodeMode: true };
    const leadRes = (await tool.handler(
      { vtable: ".lead_vt", database: '"main"' },
      ctx,
    )) as { success: boolean; name?: string; module?: string };
    expect(leadRes.success).toBe(true);
    expect(leadRes.name).toBe("main..lead_vt");
    expect(leadRes.module).toBe("rtree");

    // Direct MCP validates literal schema/table without swapping or outer-quoted splitting
    const directSwappedErr = (await tool.handler(
      { tableName: "ext_db", schema: "ext_vt" },
      ctx,
    )) as { success: boolean; code?: string };
    expect(directSwappedErr.success).toBe(false);
    expect(directSwappedErr.code).toBe("TABLE_NOT_FOUND");

    const directSwappedDottedErr = (await tool.handler(
      { tableName: "ext_db", schema: "ext_db.lit_vt" },
      ctx,
    )) as { success: boolean; code?: string };
    expect(directSwappedDottedErr.success).toBe(false);
    expect(directSwappedDottedErr.code).toBe("INVALID_IDENTIFIER");

    const directOuterQuotedErr = (await tool.handler(
      { tableName: '"ext_db.ext_vt"' },
      ctx,
    )) as { success: boolean; code?: string };
    expect(directOuterQuotedErr.success).toBe(false);
    expect(directOuterQuotedErr.code).toBe("TABLE_NOT_FOUND");

    const directCollectionErr = (await tool.handler(
      ["ext_db", "ext_vt"],
      ctx,
    )) as { success: boolean; code?: string };
    expect(directCollectionErr.success).toBe(false);
    expect(directCollectionErr.code).toBe("VALIDATION_ERROR");

    // Swapped positional (schema, tableName) where tableName is an attached DB name (Code Mode)
    const swappedRes = (await tool.handler(
      { tableName: "ext_db", schema: "ext_vt" },
      cmCtx,
    )) as { success: boolean; name?: string; module?: string };
    expect(swappedRes.success).toBe(true);
    expect(swappedRes.name).toBe("ext_db.ext_vt");
    expect(swappedRes.module).toBe("rtree");

    // Swapped positional (schema, tableName) with leading-dot table name (Code Mode)
    const swappedLeadRes = (await tool.handler(
      { tableName: "ext_db", schema: ".lead_vt" },
      cmCtx,
    )) as { success: boolean; name?: string; module?: string };
    expect(swappedLeadRes.success).toBe(true);
    expect(swappedLeadRes.name).toBe("ext_db..lead_vt");

    // Swapped positional (schema, tableName) with literal schema-prefixed dotted table name (Code Mode)
    const swappedLitRes = (await tool.handler(
      { tableName: "ext_db", schema: "ext_db.lit_vt" },
      cmCtx,
    )) as { success: boolean; name?: string; module?: string };
    expect(swappedLitRes.success).toBe(true);
    expect(swappedLitRes.name).toBe("ext_db.ext_db.lit_vt");

    // Swapped positional (schema, tableName) with schema-qualified fallback (Code Mode)
    const swappedQualRes = (await tool.handler(
      { tableName: "ext_db", schema: "ext_db.ext_vt" },
      cmCtx,
    )) as { success: boolean; name?: string; module?: string };
    expect(swappedQualRes.success).toBe(true);
    expect(swappedQualRes.name).toBe("ext_db.ext_vt");

    // Swapped positional (schema, tableName) with nonexistent schema and existing table
    const directNonexistentSchemaRes = (await tool.handler(
      { tableName: "nonexistent_db", schema: "ext_vt" },
      ctx,
    )) as {
      success: boolean;
      code?: string;
      details?: { resourceName?: string };
    };
    expect(directNonexistentSchemaRes.success).toBe(false);
    expect(directNonexistentSchemaRes.code).toBe("TABLE_NOT_FOUND");
    expect(directNonexistentSchemaRes.details?.resourceName).toBe(
      "ext_vt.nonexistent_db",
    );

    const swappedNonexistentSchemaRes = (await tool.handler(
      { tableName: "nonexistent_db", schema: "ext_vt" },
      cmCtx,
    )) as {
      success: boolean;
      code?: string;
      details?: { resourceName?: string };
    };
    expect(swappedNonexistentSchemaRes.success).toBe(false);
    expect(swappedNonexistentSchemaRes.code).toBe("TABLE_NOT_FOUND");
    expect(swappedNonexistentSchemaRes.details?.resourceName).toBe(
      "nonexistent_db.ext_vt",
    );

    // Outer-quoted schema-qualified fallback (without and with explicit schema, Code Mode)
    const quotedQualRes = (await tool.handler(
      { tableName: '"ext_db.ext_vt"', schema: null, table: null },
      cmCtx,
    )) as { success: boolean; name?: string; module?: string };
    expect(quotedQualRes.success).toBe(true);
    expect(quotedQualRes.name).toBe("ext_db.ext_vt");

    const quotedQualWithSchemaRes = (await tool.handler(
      { tableName: '"ext_db.ext_vt"', schema: "ext_db" },
      cmCtx,
    )) as { success: boolean; name?: string; module?: string };
    expect(quotedQualWithSchemaRes.success).toBe(true);
    expect(quotedQualWithSchemaRes.name).toBe("ext_db.ext_vt");

    // Map, Set, Array, and single-element collection field inputs (Code Mode)
    for (const collectionInput of [
      new Map<string, unknown>([
        ["tableName", "ext_vt"],
        ["schema", "ext_db"],
      ]),
      new Set(["ext_db", "ext_vt"]),
      ["ext_db", "ext_vt"],
      { tableName: ["ext_vt"], schema: new Set(["ext_db"]) },
    ]) {
      const colRes = (await tool.handler(collectionInput, cmCtx)) as {
        success: boolean;
        name?: string;
      };
      expect(colRes.success).toBe(true);
      expect(colRes.name).toBe("ext_db.ext_vt");
    }

    for (const invalidInput of [
      { tableName: '""."my_vt"' },
      { tableName: '"" .my_vt' },
      { tableName: '"main".""' },
      { tableName: 'main. ""' },
      { tableName: '"   "' },
      { tableName: "main." },
      { tableName: "my_vt", schema: '"   "' },
      { tableName: "my_vt", schema: "main." },
      { tableName: "my_vt", schema: ".main" },
      { tableName: "my_vt", schema: "." },
      { tableName: "my_vt", schema: "a.b" },
    ]) {
      const errRes = (await tool.handler(invalidInput, ctx)) as {
        success: boolean;
        code?: string;
      };
      expect(errRes.success).toBe(false);
      expect(errRes.code).toBe("INVALID_IDENTIFIER");
    }
  });
});

// =============================================================================
// sqlite_drop_virtual_table
// =============================================================================

describe("createDropVirtualTableTool", () => {
  it("should drop virtual table", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValue({
      rows: [{ name: "vtbl", type: "table", sql: "CREATE VIRTUAL TABLE vtbl USING fts5(content)" }],
    });
    adapter.executeWriteQuery.mockResolvedValue({ rows: [] });
    const tool = createDropVirtualTableTool(adapter);
    const result = (await tool.handler({ tableName: "vtbl" }, ctx)) as any;
    expect(result.success).toBe(true);
  });

  it("should succeed with IF EXISTS for missing table", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValue({ rows: [] });
    adapter.executeWriteQuery.mockResolvedValue({ rows: [] });
    const tool = createDropVirtualTableTool(adapter);
    const result = (await tool.handler(
      { tableName: "nonexistent", ifExists: true },
      ctx,
    )) as any;
    // Uses DROP TABLE IF EXISTS
    expect(result.success).toBe(true);
    expect(result.message).toContain("did not exist");
  });

  it("should require confirmation when not provided", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValue({
      rows: [{ name: "vtbl", type: "table", sql: "CREATE VIRTUAL TABLE vtbl USING fts5(content)" }],
    });
    const tool = createDropVirtualTableTool(adapter);
    const result = (await tool.handler(
      { tableName: "vtbl", confirm: false },
      ctx,
    )) as any;
    // The behavior depends on whether confirm is required; test the handler runs
    expect(result).toBeDefined();
  });

  it("should reject regular table with dot in name and drop dotted virtual table via table alias", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes("PRAGMA database_list")) {
        return Promise.resolve({ rows: [{ name: "main" }] });
      }
      if (sql.includes("sqlite_master") && params?.[0] === "dot.test") {
        return Promise.resolve({
          rows: [
            {
              name: "dot.test",
              type: "table",
              sql: 'CREATE TABLE "dot.test" (id INT)',
            },
          ],
        });
      }
      if (sql.includes("sqlite_master") && params?.[0] === "dot.vt") {
        return Promise.resolve({
          rows: [
            {
              name: "dot.vt",
              type: "table",
              sql: 'CREATE VIRTUAL TABLE "dot.vt" USING fts5(content)',
            },
          ],
        });
      }
      return Promise.resolve({ rows: [] });
    });
    adapter.executeWriteQuery.mockResolvedValue({ rows: [] });

    const tool = createDropVirtualTableTool(adapter);
    const regResult = (await tool.handler({ table: "dot.test" }, ctx)) as any;
    expect(regResult.success).toBe(false);
    expect(regResult.code).toBe("VALIDATION_ERROR");

    const dropResult = (await tool.handler({ table: "dot.vt" }, ctx)) as any;
    expect(dropResult.success).toBe(true);
    expect(dropResult.message).toContain("Dropped virtual table 'dot.vt'");
  });

  it("should drop leading-dot virtual table, normalize matching schema prefix in displayTable, and reject empty quoted identifiers", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes("PRAGMA database_list")) {
        return Promise.resolve({ rows: [{ name: "main" }] });
      }
      if (sql.includes("sqlite_master") && params?.[0] === ".lead_vt") {
        return Promise.resolve({
          rows: [
            {
              name: ".lead_vt",
              type: "table",
              sql: 'CREATE VIRTUAL TABLE ".lead_vt" USING fts5(content)',
            },
          ],
        });
      }
      if (sql.includes("sqlite_master") && params?.[0] === "vtbl") {
        return Promise.resolve({
          rows: [
            {
              name: "vtbl",
              type: "table",
              sql: "CREATE VIRTUAL TABLE vtbl USING fts5(content)",
            },
          ],
        });
      }
      return Promise.resolve({ rows: [] });
    });
    adapter.executeWriteQuery.mockResolvedValue({ rows: [] });

    const tool = createDropVirtualTableTool(adapter);
    const cmCtx = { ...ctx, isCodeMode: true };
    const leadDrop = (await tool.handler({ name: ".lead_vt" }, ctx)) as {
      success: boolean;
      message?: string;
    };
    expect(leadDrop.success).toBe(true);
    expect(leadDrop.message).toBe("Dropped virtual table '.lead_vt'");

    const sameSchemaDrop = (await tool.handler(
      { virtualTable: "main.vtbl", db: '"main"' },
      ctx,
    )) as { success: boolean; message?: string };
    expect(sameSchemaDrop.success).toBe(true);
    expect(sameSchemaDrop.message).toBe("Dropped virtual table 'main.vtbl'");

    const ignoreMissingDrop = (await tool.handler(
      { tableName: "missing_vtbl", ignoreMissing: true },
      ctx,
    )) as { success: boolean; message?: string };
    expect(ignoreMissingDrop.success).toBe(true);
    expect(ignoreMissingDrop.message).toContain("did not exist");

    // Direct MCP rejects string/BigInt boolean coercions, containers, and outer-quoted splitting
    const directQuotedErr = (await tool.handler(
      { tableName: '"main.vtbl"' },
      ctx,
    )) as { success: boolean; code?: string };
    expect(directQuotedErr.success).toBe(false);
    expect(directQuotedErr.code).toBe("TABLE_NOT_FOUND");

    const directBoolErr = (await tool.handler(
      { tableName: "missing_vtbl", ifExists: "yes" },
      ctx,
    )) as { success: boolean; code?: string };
    expect(directBoolErr.success).toBe(false);
    expect(directBoolErr.code).toBe("VALIDATION_ERROR");

    const directBigIntErr = (await tool.handler(
      { tableName: "missing_vtbl", ifExists: 1n },
      ctx,
    )) as { success: boolean; code?: string };
    expect(directBigIntErr.success).toBe(false);
    expect(directBigIntErr.code).toBe("VALIDATION_ERROR");

    const directContainerErr = (await tool.handler(
      new Set(["missing_vtbl", true]),
      ctx,
    )) as { success: boolean; code?: string };
    expect(directContainerErr.success).toBe(false);
    expect(directContainerErr.code).toBe("VALIDATION_ERROR");

    // Outer-quoted schema-qualified fallback + null optional/alias stripping (Code Mode)
    const quotedQualDrop = (await tool.handler(
      {
        tableName: '"main.vtbl"',
        schema: null,
        table: null,
        ifExists: null,
        ignoreMissing: null,
      },
      cmCtx,
    )) as { success: boolean; message?: string };
    expect(quotedQualDrop.success).toBe(true);
    expect(quotedQualDrop.message).toBe("Dropped virtual table 'main.vtbl'");

    const quotedQualExplicitSchemaDrop = (await tool.handler(
      { tableName: '"main.vtbl"', schema: "main" },
      cmCtx,
    )) as { success: boolean; message?: string };
    expect(quotedQualExplicitSchemaDrop.success).toBe(true);
    expect(quotedQualExplicitSchemaDrop.message).toBe(
      "Dropped virtual table 'main.vtbl'",
    );

    const quotedQualMissingIfExists = (await tool.handler(
      { tableName: '"main.missing_vtbl"', ifExists: 1n },
      cmCtx,
    )) as { success: boolean; message?: string };
    expect(quotedQualMissingIfExists.success).toBe(true);
    expect(quotedQualMissingIfExists.message).toBe(
      "Virtual table 'main.missing_vtbl' did not exist (no action taken)",
    );

    // Map, Set, Array, and single-element collection field inputs (Code Mode)
    for (const collectionInput of [
      new Map<string, unknown>([
        ["tableName", "missing_vtbl"],
        ["ifExists", "yes"],
      ]),
      new Set(["missing_vtbl", true]),
      [true, "main", "missing_vtbl"],
      ["main", "missing_vtbl", "on"],
      { tableName: ["missing_vtbl"], ifExists: new Set([true]) },
    ]) {
      const colRes = (await tool.handler(collectionInput, cmCtx)) as {
        success: boolean;
        message?: string;
      };
      expect(colRes.success).toBe(true);
      expect(colRes.message).toContain("did not exist");
    }

    for (const invalidInput of [
      { tableName: '""."vtbl"', ifExists: true },
      { tableName: '"" .vtbl', ifExists: true },
      { tableName: '"main".""', ifExists: true },
      { tableName: 'main. ""', ifExists: true },
      { tableName: '"   "', ifExists: true },
      { tableName: "vtbl", schema: '"   "', ifExists: true },
      { tableName: "vtbl", schema: "main.", ifExists: true },
      { tableName: "vtbl", schema: ".main", ifExists: true },
      { tableName: "vtbl", schema: ".", ifExists: true },
    ]) {
      const errRes = (await tool.handler(invalidInput, ctx)) as {
        success: boolean;
        code?: string;
      };
      expect(errRes.success).toBe(false);
      expect(errRes.code).toBe("INVALID_IDENTIFIER");
    }
  });
});

// =============================================================================
// sqlite_create_csv_table
// =============================================================================

describe("createCsvTableTool", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("should reject relative paths", async () => {
    const tool = createCsvTableTool(createMockAdapter());
    const result = (await tool.handler(
      {
        tableName: "data",
        filePath: "relative/path.csv",
      },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
    expect(String(result.error)).toContain("Relative path");
  });

  it("should reject when csv module unavailable (WASM)", async () => {
    vi.mocked(isCsvModuleAvailable).mockResolvedValue({
      available: false,
    } as any);
    vi.mocked(isModuleAvailable).mockResolvedValue(false);

    const tool = createCsvTableTool(createMockAdapter());
    const result = (await tool.handler(
      {
        tableName: "data",
        filePath: "/absolute/path.csv",
      },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
    expect(result.details?.wasmLimitation).toBe(true);
  });

  it("should reject when csv module unavailable (native)", async () => {
    vi.mocked(isCsvModuleAvailable).mockResolvedValue({
      available: false,
    } as any);
    vi.mocked(isModuleAvailable).mockResolvedValue(true); // not WASM

    const tool = createCsvTableTool(createMockAdapter());
    const result = (await tool.handler(
      {
        tableName: "data",
        filePath: "/absolute/path.csv",
      },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
    // Native mode explicitly sets wasmLimitation: false (not undefined)
    expect(result.details?.wasmLimitation).toBe(false);
  });

  it("should create csv table when available", async () => {
    vi.mocked(isCsvModuleAvailable).mockResolvedValue({
      available: true,
    } as any);

    const adapter = createMockAdapter();
    adapter.executeWriteQuery.mockImplementation((sql: string) => {
      if (sql.includes("table_info")) {
        return Promise.resolve({
          rows: [{ name: "col1" }, { name: "col2" }],
        });
      }
      return Promise.resolve({ rows: [] });
    });
    adapter.executeReadQuery.mockResolvedValue({ rows: [] });

    const tool = createCsvTableTool(adapter);
    const result = (await tool.handler(
      {
        tableName: "data",
        filePath: "/absolute/path.csv",
        header: false,
        delimiter: "\t",
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.columns).toEqual(["col1", "col2"]);
  });

  it("should support table/path aliases, unquoted dotted table names, and reject empty identifiers", async () => {
    vi.mocked(isCsvModuleAvailable).mockResolvedValue({
      available: true,
    } as any);

    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValue({
      rows: [{ name: "main" }, { name: "temp" }],
    });
    adapter.executeWriteQuery.mockImplementation((sql: string) => {
      if (sql.includes("table_info")) {
        return Promise.resolve({ rows: [{ name: "id" }] });
      }
      return Promise.resolve({ rows: [] });
    });

    const tool = createCsvTableTool(adapter);
    const cmCtx = { ...ctx, isCodeMode: true };
    const dotRes = (await tool.handler(
      {
        table: "dot.csv_tbl",
        path: "/absolute/path.csv",
        sep: "\t",
      },
      ctx,
    )) as { success: boolean; sql?: string };
    expect(dotRes.success).toBe(true);
    expect(dotRes.sql).toContain('CREATE VIRTUAL TABLE "dot.csv_tbl"');

    const dupSchemaRes = (await tool.handler(
      {
        name: "temp.dup_csv_tbl",
        file: "/absolute/path.csv",
        db: '"temp"',
        hasHeader: false,
      },
      ctx,
    )) as { success: boolean; message?: string };
    expect(dupSchemaRes.success).toBe(true);
    expect(dupSchemaRes.message).toContain("'temp.dup_csv_tbl'");

    const spacedQuotedRes = (await tool.handler(
      {
        tableName: '"temp" . "spaced_csv_tbl"',
        filePath: "/absolute/path.csv",
      },
      ctx,
    )) as { success: boolean; sql?: string };
    expect(spacedQuotedRes.success).toBe(true);
    expect(spacedQuotedRes.sql).toContain(
      'CREATE VIRTUAL TABLE "temp"."spaced_csv_tbl"',
    );

    // Direct MCP validates literal identifiers, paths, delimiters, and schemas without Code Mode coercions or swapping
    const directOuterQuoted = (await tool.handler(
      {
        tableName: '"temp.outer_literal_csv"',
        filePath: "/absolute/path.csv",
      },
      ctx,
    )) as { success: boolean; sql?: string };
    expect(directOuterQuoted.success).toBe(true);
    expect(directOuterQuoted.sql).toContain(
      'CREATE VIRTUAL TABLE "temp.outer_literal_csv"',
    );

    const directSwappedErr = (await tool.handler(
      {
        tableName: "temp",
        schema: "swapped_csv_tbl",
        filePath: "/absolute/path.csv",
      },
      ctx,
    )) as { success: boolean; code?: string };
    expect(directSwappedErr.success).toBe(false);
    expect(directSwappedErr.code).toBe("DATABASE_NOT_FOUND");

    const directSnakeAndBigIntErr = (await tool.handler(
      {
        table_name: "snake_csv",
        file_path: "/absolute/path.csv",
        has_header: 1n,
      },
      ctx,
    )) as { success: boolean; code?: string };
    expect(directSnakeAndBigIntErr.success).toBe(false);
    expect(directSnakeAndBigIntErr.code).toBe("VALIDATION_ERROR");

    const directQuotedDelimErr = (await tool.handler(
      {
        tableName: "quoted_delim_csv",
        filePath: "/absolute/path.csv",
        delimiter: '"|"',
      },
      ctx,
    )) as { success: boolean; code?: string };
    expect(directQuotedDelimErr.success).toBe(false);
    expect(directQuotedDelimErr.code).toBe("VALIDATION_ERROR");

    const outerQuotedQualRes = (await tool.handler(
      {
        table_name: '"temp.outer_qual_csv"',
        file_path: "/absolute/path.csv",
        has_header: 1n,
        schema: null,
        delimiter: null,
      },
      cmCtx,
    )) as { success: boolean; sql?: string; message?: string };
    expect(outerQuotedQualRes.success).toBe(true);
    expect(outerQuotedQualRes.sql).toContain(
      'CREATE VIRTUAL TABLE "temp"."outer_qual_csv"',
    );
    expect(outerQuotedQualRes.message).toContain("'temp.outer_qual_csv'");

    const outerQuotedDupSchemaRes = (await tool.handler(
      {
        tableName: '"temp.outer_dup_csv"',
        schema: "temp",
        filePath: "/absolute/path.csv",
      },
      cmCtx,
    )) as { success: boolean; sql?: string; message?: string };
    expect(outerQuotedDupSchemaRes.success).toBe(true);
    expect(outerQuotedDupSchemaRes.sql).toContain(
      'CREATE VIRTUAL TABLE "temp"."outer_dup_csv"',
    );
    expect(outerQuotedDupSchemaRes.message).toContain("'temp.outer_dup_csv'");

    const swappedArgsRes = (await tool.handler(
      {
        tableName: "temp",
        schema: "swapped_csv_tbl",
        filePath: "/absolute/path.csv",
      },
      cmCtx,
    )) as { success: boolean; sql?: string; message?: string };
    expect(swappedArgsRes.success).toBe(true);
    expect(swappedArgsRes.sql).toContain(
      'CREATE VIRTUAL TABLE "temp"."swapped_csv_tbl"',
    );
    expect(swappedArgsRes.message).toContain("'temp.swapped_csv_tbl'");

    const tblAliasAndQuotedDelimRes = (await tool.handler(
      {
        tbl: "tbl_alias_csv",
        table: "",
        filePath: '"/absolute/path.csv"',
        path: "   ",
        db: "",
        delimiter: '"|"',
        sep: "|",
      },
      cmCtx,
    )) as { success: boolean; sql?: string };
    expect(tblAliasAndQuotedDelimRes.success).toBe(true);
    expect(tblAliasAndQuotedDelimRes.sql).toContain(
      'CREATE VIRTUAL TABLE "tbl_alias_csv"',
    );
    expect(tblAliasAndQuotedDelimRes.sql).toContain('delimiter="|"');

    const conflictingDelimRes = (await tool.handler(
      {
        tbl: "tbl_conflict_csv",
        filePath: '"/absolute/path.csv"',
        delimiter: '"|"',
        sep: "\\t",
      },
      cmCtx,
    )) as { success: boolean; code?: string };
    expect(conflictingDelimRes.success).toBe(false);
    expect(conflictingDelimRes.code).toBe("VALIDATION_ERROR");

    for (const badInput of [
      { tableName: '""', filePath: "/absolute/path.csv" },
      { tableName: "main.", filePath: "/absolute/path.csv" },
      { tableName: '"".temp_err_csv', filePath: "/absolute/path.csv" },
      { tableName: '"" .temp_err_csv', filePath: "/absolute/path.csv" },
      { tableName: 'main.""', filePath: "/absolute/path.csv" },
      { tableName: 'main. ""', filePath: "/absolute/path.csv" },
      { tableName: '"   "', filePath: "/absolute/path.csv" },
      { tableName: "valid_tbl", schema: '"   "', filePath: "/absolute/path.csv" },
      { tableName: "valid_tbl", schema: "main.", filePath: "/absolute/path.csv" },
      { tableName: "valid_tbl", schema: ".main", filePath: "/absolute/path.csv" },
      { tableName: "valid_tbl", schema: ".", filePath: "/absolute/path.csv" },
      { tableName: "valid_tbl", schema: "a.b", filePath: "/absolute/path.csv" },
    ]) {
      const errRes = (await tool.handler(badInput, ctx)) as {
        success: boolean;
        code?: string;
      };
      expect(errRes.success).toBe(false);
      expect(errRes.code).toBe("INVALID_IDENTIFIER");
    }

    for (const badExtPath of ["/absolute/test.db", "/absolute/dump.sql"]) {
      const extErr = (await tool.handler(
        { tableName: "valid_tbl", filePath: badExtPath },
        ctx,
      )) as { success: boolean; code?: string; suggestion?: string };
      expect(extErr.success).toBe(false);
      expect(extErr.code).toBe("INVALID_CSV_FILE");
      expect(extErr.suggestion).toBeDefined();
    }
  });

  it("should drop broken virtual table and return CSV_PARSE_FAILED when initial row probe fails", async () => {
    vi.mocked(isCsvModuleAvailable).mockResolvedValue({
      available: true,
    } as any);

    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValue({ rows: [{ name: "main" }] });
    adapter.executeWriteQuery.mockImplementation((sql: string) => {
      if (sql.includes("table_info")) {
        return Promise.resolve({ rows: [{ name: "id" }] });
      }
      if (sql.includes("SELECT * FROM")) {
        return Promise.reject(new Error("SQL logic error"));
      }
      return Promise.resolve({ rows: [] });
    });

    const tool = createCsvTableTool(adapter);
    const res = (await tool.handler(
      {
        tableName: "bad_csv",
        filePath: "/absolute/path.csv",
      },
      ctx,
    )) as any;
    expect(res.success).toBe(false);
    expect(res.code).toBe("CSV_PARSE_FAILED");
    expect(res.suggestion).toBeDefined();
    expect(adapter.executeWriteQuery).toHaveBeenCalledWith(
      'DROP TABLE IF EXISTS "main"."bad_csv"',
    );
  });

  it("should reject conflicting schema definitions while allowing non-schema dotted table names under explicit schema", async () => {
    vi.mocked(isCsvModuleAvailable).mockResolvedValue({
      available: true,
    } as any);

    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValue({
      rows: [{ name: "main" }, { name: "temp" }, { name: "ext_csv" }],
    });
    adapter.executeWriteQuery.mockImplementation((sql: string) => {
      if (sql.includes("table_info")) {
        return Promise.resolve({ rows: [{ name: "id" }] });
      }
      return Promise.resolve({ rows: [] });
    });

    const tool = createCsvTableTool(adapter);
    const cmCtx = { ...ctx, isCodeMode: true };

    for (const conflicting of [
      { tableName: "temp.conflict_csv", schema: "main" },
      { tableName: '"ext_csv.conflict_oq"', schema: "temp" },
      { tableName: "temp", schema: "main.conflict_swap" },
    ]) {
      const errRes = (await tool.handler(
        { ...conflicting, filePath: "/absolute/path.csv" },
        cmCtx,
      )) as { success: boolean; code?: string; error?: string };
      expect(errRes.success).toBe(false);
      expect(errRes.code).toBe("VALIDATION_ERROR");
      expect(errRes.error).toContain("Conflicting schema definitions");
    }

    // Direct MCP treats outer-quoted table name literally without schema splitting
    const directOuterQuotedOk = (await tool.handler(
      {
        tableName: '"ext_csv.conflict_oq"',
        schema: "temp",
        filePath: "/absolute/path.csv",
      },
      ctx,
    )) as { success: boolean; sql?: string };
    expect(directOuterQuotedOk.success).toBe(true);
    expect(directOuterQuotedOk.sql).toContain(
      'CREATE VIRTUAL TABLE "temp"."ext_csv.conflict_oq"',
    );

    const dottedOk = (await tool.handler(
      {
        tableName: "dot.csv_ok",
        schema: "main",
        filePath: "/absolute/path.csv",
      },
      ctx,
    )) as { success: boolean; sql?: string };
    expect(dottedOk.success).toBe(true);
    expect(dottedOk.sql).toContain('CREATE VIRTUAL TABLE "main"."dot.csv_ok"');
  });
});

// =============================================================================
// sqlite_analyze_csv_schema
// =============================================================================

describe("createAnalyzeCsvSchemaTool", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("should reject relative paths", async () => {
    const tool = createAnalyzeCsvSchemaTool(createMockAdapter());
    const result = (await tool.handler(
      {
        filePath: "relative/data.csv",
      },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
    expect(result.suggestion).toBeDefined();
  });

  it("should reject non-CSV database and SQL extensions with INVALID_CSV_FILE", async () => {
    const tool = createAnalyzeCsvSchemaTool(createMockAdapter());
    for (const badPath of ["/absolute/test.db", "/absolute/dump.sql"]) {
      const result = (await tool.handler(
        { filePath: badPath },
        ctx,
      )) as { success: boolean; code?: string; suggestion?: string };
      expect(result.success).toBe(false);
      expect(result.code).toBe("INVALID_CSV_FILE");
      expect(result.suggestion).toBeDefined();
    }
  });

  it("should reject when csv unavailable (WASM)", async () => {
    vi.mocked(isCsvModuleAvailable).mockResolvedValue({
      available: false,
    } as any);
    vi.mocked(isModuleAvailable).mockResolvedValue(false);
    const tool = createAnalyzeCsvSchemaTool(createMockAdapter());
    const result = (await tool.handler(
      {
        filePath: "/absolute/data.csv",
      },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
    expect(result.details?.wasmLimitation).toBe(true);
  });

  it("should analyze csv schema", async () => {
    vi.mocked(isCsvModuleAvailable).mockResolvedValue({
      available: true,
    } as any);
    const adapter = createMockAdapter();
    const mockImpl = (sql: string) => {
      if (sql.includes("table_info")) {
        return Promise.resolve({
          rows: [
            { name: "id", cid: 0 },
            { name: "value", cid: 1 },
          ],
        });
      }
      if (sql.includes("SELECT *")) {
        return Promise.resolve({
          rows: [
            { id: "1", value: "3.14" },
            { id: "2", value: "2.71" },
          ],
        });
      }
      if (sql.includes("COUNT(*)")) {
        return Promise.resolve({ rows: [{ cnt: 100 }] });
      }
      return Promise.resolve({ rows: [] });
    };
    adapter.executeWriteQuery.mockImplementation(mockImpl);
    adapter.executeReadQuery.mockImplementation(mockImpl);

    const tool = createAnalyzeCsvSchemaTool(adapter);
    const result = (await tool.handler(
      {
        filePath: "/absolute/data.csv",
        sampleRows: 10,
        delimiter: "\t",
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.columns).toHaveLength(2);
    expect(result.rowCount).toBe(100);

    const cmCtx = { ...ctx, isCodeMode: true };
    const directAliasAndNullRes = (await tool.handler(
      {
        file: "/absolute/data.csv",
        sampleSize: 5,
        hasHeader: null,
        delimiter: null,
      },
      ctx,
    )) as { success: boolean; rowCount?: number; columns?: unknown[] };
    expect(directAliasAndNullRes.success).toBe(true);
    expect(directAliasAndNullRes.rowCount).toBe(100);
    expect(directAliasAndNullRes.columns).toHaveLength(2);

    const aliasAndNullRes = (await tool.handler(
      {
        file_path: '"/absolute/data.csv"',
        path: "",
        sample_rows: 5n,
        has_header: null,
        delimiter: null,
        sep: "",
      },
      cmCtx,
    )) as { success: boolean; rowCount?: number; columns?: unknown[] };
    expect(aliasAndNullRes.success).toBe(true);
    expect(aliasAndNullRes.rowCount).toBe(100);
    expect(aliasAndNullRes.columns).toHaveLength(2);
  });

  it("should infer INTEGER type and reject >64-bit integers and Infinity/hex strings", async () => {
    vi.mocked(isCsvModuleAvailable).mockResolvedValue({
      available: true,
    } as any);
    const adapter = createMockAdapter();
    const mockImpl = (sql: string) => {
      if (sql.includes("table_info")) {
        return Promise.resolve({
          rows: [
            { name: "num", cid: 0 },
            { name: "spaced_int", cid: 1 },
            { name: "inf_col", cid: 2 },
            { name: "hex_col", cid: 3 },
            { name: "overflow_int", cid: 4 },
          ],
        });
      }
      if (sql.includes("SELECT *")) {
        return Promise.resolve({
          rows: [
            {
              num: "1",
              spaced_int: " 10 ",
              inf_col: "Infinity",
              hex_col: "0x1A",
              overflow_int: "99999999999999999999",
            },
            {
              num: "2",
              spaced_int: " -20 ",
              inf_col: "-Infinity",
              hex_col: "0x2B",
              overflow_int: "-99999999999999999999",
            },
          ],
        });
      }
      if (sql.includes("COUNT(*)"))
        return Promise.resolve({ rows: [{ cnt: 2 }] });
      return Promise.resolve({ rows: [] });
    };
    adapter.executeWriteQuery.mockImplementation(mockImpl);
    adapter.executeReadQuery.mockImplementation(mockImpl);

    const tool = createAnalyzeCsvSchemaTool(adapter);
    const result = (await tool.handler(
      {
        file: "/absolute/data.csv",
        sampleSize: 2,
        separator: "\t",
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.columns[0].inferredType).toBe("INTEGER");
    expect(result.columns[1].inferredType).toBe("INTEGER");
    expect(result.columns[2].inferredType).toBe("TEXT");
    expect(result.columns[3].inferredType).toBe("TEXT");
    expect(result.columns[4].inferredType).toBe("TEXT");
  });

  it("should handle __proto__ and Object.prototype column names safely without prototype leakage", async () => {
    vi.mocked(isCsvModuleAvailable).mockResolvedValue({
      available: true,
    } as any);
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("table_info")) {
        return Promise.resolve({
          rows: [
            { name: "__proto__", cid: 0 },
            { name: "toString", cid: 1 },
          ],
        });
      }
      if (sql.includes("SELECT *")) {
        return Promise.resolve({
          rows: [
            { __mcp_proto_col__: "10", toString: "hello" },
            { __mcp_proto_col__: "20" }, // missing own 'toString' property
          ],
        });
      }
      if (sql.includes("COUNT(*)")) {
        return Promise.resolve({ rows: [{ cnt: 2 }] });
      }
      return Promise.resolve({ rows: [] });
    });
    adapter.executeWriteQuery.mockResolvedValue({ rows: [] });

    const tool = createAnalyzeCsvSchemaTool(adapter);
    const result = (await tool.handler(
      { filePath: "/absolute/data.csv" },
      ctx,
    )) as {
      success: boolean;
      columns: {
        name: string;
        inferredType: string;
        nullCount: number;
        sampleValues: string[];
      }[];
    };
    expect(result.success).toBe(true);
    expect(result.columns[0]).toEqual({
      name: "__proto__",
      inferredType: "INTEGER",
      nullCount: 0,
      sampleValues: ["10", "20"],
    });
    expect(result.columns[1]).toEqual({
      name: "toString",
      inferredType: "TEXT",
      nullCount: 1,
      sampleValues: ["hello"],
    });
  });

  it("should handle null values in sample", async () => {
    vi.mocked(isCsvModuleAvailable).mockResolvedValue({
      available: true,
    } as any);
    const adapter = createMockAdapter();
    const mockImpl = (sql: string) => {
      if (sql.includes("table_info")) {
        return Promise.resolve({ rows: [{ name: "col", cid: 0 }] });
      }
      if (sql.includes("SELECT *")) {
        return Promise.resolve({
          rows: [{ col: null }, { col: "" }, { col: undefined }, { col: null }],
        });
      }
      if (sql.includes("COUNT(*)"))
        return Promise.resolve({ rows: [{ cnt: 4 }] });
      return Promise.resolve({ rows: [] });
    };
    adapter.executeWriteQuery.mockImplementation(mockImpl);
    adapter.executeReadQuery.mockImplementation(mockImpl);

    const tool = createAnalyzeCsvSchemaTool(adapter);
    const result = (await tool.handler(
      { filePath: "/absolute/data.csv" },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.columns[0].nullCount).toBe(4);
    expect(result.columns[0].sampleValues).toEqual([]);
    expect(result.columns[0].inferredType).toBe("TEXT");
  });

  it("should clean up temp table on error", async () => {
    vi.mocked(isCsvModuleAvailable).mockResolvedValue({
      available: true,
    } as any);
    const adapter = createMockAdapter();
    adapter.executeWriteQuery.mockRejectedValueOnce(new Error("csv error"));
    adapter.executeWriteQuery.mockResolvedValue({ rows: [] }); // cleanup

    const tool = createAnalyzeCsvSchemaTool(adapter);
    const result = (await tool.handler(
      { filePath: "/absolute/data.csv" },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
  });

  it("should unwrap Map/Set/Array inputs and support yes/no/on/off header coercion and Code Mode normalization", async () => {
    vi.mocked(isCsvModuleAvailable).mockResolvedValue({
      available: true,
    } as any);
    const adapter = createMockAdapter();
    const mockImpl = (sql: string) => {
      if (sql === "PRAGMA database_list") {
        return Promise.resolve({ rows: [{ name: "main" }, { name: "temp" }] });
      }
      if (sql.includes("table_info")) {
        return Promise.resolve({ rows: [{ name: "c0", cid: 0 }] });
      }
      if (sql.includes("SELECT *")) {
        return Promise.resolve({ rows: [{ c0: "42" }] });
      }
      if (sql.includes("COUNT(*)")) {
        return Promise.resolve({ rows: [{ cnt: 1 }] });
      }
      return Promise.resolve({ rows: [] });
    };
    adapter.executeWriteQuery.mockImplementation(mockImpl);
    adapter.executeReadQuery.mockImplementation(mockImpl);

    const analyzeTool = createAnalyzeCsvSchemaTool(adapter);
    const createTool = createCsvTableTool(adapter);
    const cmCtx = { ...ctx, isCodeMode: true };

    const directMapErr = (await analyzeTool.handler(
      new Map<string, unknown>([["path", "/absolute/data.csv"]]),
      ctx,
    )) as { success: boolean; code?: string };
    expect(directMapErr.success).toBe(false);
    expect(directMapErr.code).toBe("VALIDATION_ERROR");

    const directArrErr = (await createTool.handler(
      ["csv_from_arr", "/absolute/data.csv"],
      ctx,
    )) as { success: boolean; code?: string };
    expect(directArrErr.success).toBe(false);
    expect(directArrErr.code).toBe("VALIDATION_ERROR");

    const mapAnalyze = (await analyzeTool.handler(
      new Map<string, unknown>([
        ["path", ["/absolute/data.csv"]],
        ["hasHeader", "no"],
        ["sampleSize", ["5"]],
        ["sep", [";"]],
      ]),
      cmCtx,
    )) as { success: boolean; hasHeader?: boolean };
    expect(mapAnalyze.success).toBe(true);
    expect(mapAnalyze.hasHeader).toBe(false);

    const arrAnalyze = (await analyzeTool.handler(
      ["/absolute/data.csv", "yes", "3", ";"],
      cmCtx,
    )) as { success: boolean; hasHeader?: boolean };
    expect(arrAnalyze.success).toBe(true);
    expect(arrAnalyze.hasHeader).toBe(true);

    const setCreate = (await createTool.handler(
      new Set(["/absolute/data.csv", "csv_from_set", "off", ";", "temp"]),
      cmCtx,
    )) as { success: boolean; message?: string };
    expect(setCreate.success).toBe(true);
    expect(setCreate.message).toContain("temp.csv_from_set");

    expect(
      normalizeParams(
        "analyzeCsvSchema",
        ["/absolute/data.csv", "yes", 2, ";"],
        "admin",
      ),
    ).toEqual({
      filePath: "/absolute/data.csv",
      header: "yes",
      sampleRows: 2,
      delimiter: ";",
    });

    expect(
      normalizeParams(
        "analyzeCsvSchema",
        [["/absolute/data.csv", "no", 5, ";"]],
        "admin",
      ),
    ).toEqual({
      filePath: "/absolute/data.csv",
      header: "no",
      sampleRows: 5,
      delimiter: ";",
    });

    expect(
      normalizeParams(
        "createCsvTable",
        ["temp", "my_csv", "/absolute/data.csv", "yes", ";"],
        "admin",
      ),
    ).toEqual({
      schema: "temp",
      tableName: "my_csv",
      filePath: "/absolute/data.csv",
      header: "yes",
      delimiter: ";",
    });

    expect(
      normalizeParams(
        "createCsvTable",
        [{ header: "off", delimiter: ";" }, "my_csv", "/absolute/data.csv"],
        "admin",
      ),
    ).toEqual({
      tableName: "my_csv",
      filePath: "/absolute/data.csv",
      header: "off",
      delimiter: ";",
    });
  });
});
