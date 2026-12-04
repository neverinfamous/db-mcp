/**
 * Virtual Table Extension Tool Tests (Mock-based)
 *
 * Tests sqlite_create_rtree_table and sqlite_create_series_table
 * edge cases, aliases, identifier quoting, and schema resolution.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../../../../../src/adapters/sqlite/tools/virtual/analysis.js", () => ({
  isModuleAvailable: vi.fn(),
  isCsvModuleAvailable: vi.fn(),
}));

import {
  createRtreeTableTool,
  createSeriesTableTool,
} from "../../../../../src/adapters/sqlite/tools/virtual/extensions.js";
import { isModuleAvailable } from "../../../../../src/adapters/sqlite/tools/virtual/analysis.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import type { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";

const ctx = { timestamp: new Date(), requestId: "test" };

interface MockAdapter {
  executeReadQuery: ReturnType<typeof vi.fn>;
  executeWriteQuery: ReturnType<typeof vi.fn>;
  executeQuery: ReturnType<typeof vi.fn>;
}

function createMockAdapter(): MockAdapter & SqliteAdapter {
  return {
    executeReadQuery: vi.fn(),
    executeWriteQuery: vi.fn(),
    executeQuery: vi.fn(),
  } as unknown as MockAdapter & SqliteAdapter;
}

describe("createRtreeTableTool", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("should return tool metadata", () => {
    const tool = createRtreeTableTool(createMockAdapter());
    expect(tool.name).toBe("sqlite_create_rtree_table");
    expect(tool.group).toBe("admin");
  });

  it("should support table alias, schema parameter, unquoted dotted table names, and dotted idColumn", async () => {
    vi.mocked(isModuleAvailable).mockResolvedValue(true);
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValue({
      rows: [{ name: "main" }, { name: "temp" }],
    });
    adapter.executeWriteQuery.mockResolvedValue({ rows: [] });

    const tool = createRtreeTableTool(adapter);

    const dotRes = (await tool.handler(
      {
        table: "dot.rtree",
        dimensions: 2,
        idColumn: "my.id",
      },
      ctx,
    )) as {
      success: boolean;
      message?: string;
      columns?: string[];
      sql?: string;
    };

    expect(dotRes.success).toBe(true);
    expect(dotRes.message).toContain("Created R-Tree table 'dot.rtree'");
    expect(dotRes.columns).toEqual(["my.id", "minX", "maxX", "minY", "maxY"]);
    expect(dotRes.sql).toBe(
      'CREATE VIRTUAL TABLE "dot.rtree" USING rtree("my.id", minX, maxX, minY, maxY)',
    );

    const schemaRes = (await tool.handler(
      {
        tableName: "spatial_idx",
        schema: "temp",
      },
      ctx,
    )) as {
      success: boolean;
      message?: string;
      sql?: string;
    };

    expect(schemaRes.success).toBe(true);
    expect(schemaRes.message).toContain("Created R-Tree table 'temp.spatial_idx'");
    expect(schemaRes.sql).toBe(
      'CREATE VIRTUAL TABLE "temp"."spatial_idx" USING rtree("id", minX, maxX, minY, maxY)',
    );
  });

  it("should reject empty quoted identifiers and colliding idColumn names", async () => {
    vi.mocked(isModuleAvailable).mockResolvedValue(true);
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValue({
      rows: [{ name: "main" }],
    });

    const tool = createRtreeTableTool(adapter);

    const emptyTbl = (await tool.handler(
      { tableName: '""' },
      ctx,
    )) as {
      success: boolean;
      code?: string;
    };
    expect(emptyTbl.success).toBe(false);
    expect(emptyTbl.code).toBe("INVALID_IDENTIFIER");

    const trailingDot = (await tool.handler(
      { tableName: "main." },
      ctx,
    )) as {
      success: boolean;
      code?: string;
    };
    expect(trailingDot.success).toBe(false);
    expect(trailingDot.code).toBe("INVALID_IDENTIFIER");

    const emptyIdCol = (await tool.handler(
      { tableName: "valid_rt", idColumn: '""' },
      ctx,
    )) as {
      success: boolean;
      code?: string;
    };
    expect(emptyIdCol.success).toBe(false);
    expect(emptyIdCol.code).toBe("INVALID_IDENTIFIER");

    const dupCol = (await tool.handler(
      { tableName: "valid_rt", dimensions: 2, idColumn: "MAXY" },
      ctx,
    )) as {
      success: boolean;
      code?: string;
    };
    expect(dupCol.success).toBe(false);
    expect(dupCol.code).toBe("DUPLICATE_COLUMN");

    const dotSchema = (await tool.handler(
      { tableName: "valid_rt", schema: ".main" },
      ctx,
    )) as {
      success: boolean;
      code?: string;
    };
    expect(dotSchema.success).toBe(false);
    expect(dotSchema.code).toBe("INVALID_IDENTIFIER");

    const trailingDotSchema = (await tool.handler(
      { tableName: "valid_rt", schema: "main." },
      ctx,
    )) as {
      success: boolean;
      code?: string;
    };
    expect(trailingDotSchema.success).toBe(false);
    expect(trailingDotSchema.code).toBe("INVALID_IDENTIFIER");
  });

  it("should resolve temp schema even when omitted from PRAGMA database_list and normalize spaced/quoted schema.table references", async () => {
    vi.mocked(isModuleAvailable).mockResolvedValue(true);
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValue({
      rows: [{ name: "main" }],
    });
    adapter.executeWriteQuery.mockResolvedValue({ rows: [] });

    const tool = createRtreeTableTool(adapter);

    const spacedRes = (await tool.handler(
      { tableName: '"temp" . "spaced_rt"' },
      ctx,
    )) as {
      success: boolean;
      sql?: string;
    };
    expect(spacedRes.success).toBe(true);
    expect(spacedRes.sql).toBe(
      'CREATE VIRTUAL TABLE "temp"."spaced_rt" USING rtree("id", minX, maxX, minY, maxY)',
    );

    const dupPrefRes = (await tool.handler(
      { tableName: '"temp"."dup_rt"', schema: '"temp"' },
      ctx,
    )) as {
      success: boolean;
      message?: string;
      sql?: string;
    };
    expect(dupPrefRes.success).toBe(true);
    expect(dupPrefRes.message).toContain("Created R-Tree table 'temp.dup_rt'");
    expect(dupPrefRes.sql).toBe(
      'CREATE VIRTUAL TABLE "temp"."dup_rt" USING rtree("id", minX, maxX, minY, maxY)',
    );
  });

  it("should reject nonexistent schema and unavailable rtree module", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValue({
      rows: [{ name: "main" }],
    });

    const tool = createRtreeTableTool(adapter);

    const badSchema = (await tool.handler(
      { tableName: "rt_tbl", schema: "nonexistent" },
      ctx,
    )) as {
      success: boolean;
      code?: string;
    };
    expect(badSchema.success).toBe(false);
    expect(badSchema.code).toBe("DATABASE_NOT_FOUND");

    vi.mocked(isModuleAvailable).mockResolvedValue(false);
    const noMod = (await tool.handler(
      { tableName: "rt_tbl" },
      ctx,
    )) as {
      success: boolean;
      details?: { wasmLimitation?: boolean };
    };
    expect(noMod.success).toBe(false);
    expect(noMod.details?.wasmLimitation).toBe(true);
  });
});

describe("createSeriesTableTool", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("should return tool metadata", () => {
    const tool = createSeriesTableTool(createMockAdapter());
    expect(tool.name).toBe("sqlite_create_series_table");
    expect(tool.group).toBe("admin");
  });

  it("should support table/column aliases, schema, unquoted dotted table names, and dotted columnName", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("PRAGMA database_list")) {
        return Promise.resolve({
          rows: [{ name: "main" }, { name: "temp" }],
        });
      }
      if (sql.includes("SELECT COUNT(*)")) {
        return Promise.resolve({
          rows: [{ cnt: 3 }],
        });
      }
      return Promise.resolve({ rows: [] });
    });
    adapter.executeWriteQuery.mockResolvedValue({ rows: [] });

    const tool = createSeriesTableTool(adapter);

    const dotRes = (await tool.handler(
      {
        table: "dot.series",
        start: 1,
        stop: 5,
        step: 2,
        column: "my.val",
      },
      ctx,
    )) as {
      success: boolean;
      rowCount?: number;
      message?: string;
    };

    expect(dotRes.success).toBe(true);
    expect(dotRes.rowCount).toBe(3);
    expect(dotRes.message).toContain("Created series table 'dot.series'");
    expect(adapter.executeWriteQuery).toHaveBeenCalledWith(
      'CREATE TABLE "dot.series" ("my.val" INTEGER PRIMARY KEY) STRICT',
    );

    const genRes = (await tool.handler(
      {
        tableName: "seq_tbl",
        start: 10,
        stop: 2,
        step: -4,
        schema: "temp",
      },
      ctx,
    )) as {
      success: boolean;
      rowCount?: number;
      message?: string;
    };

    expect(genRes.success).toBe(true);
    expect(genRes.rowCount).toBe(3);
    expect(genRes.message).toContain("Created series table 'temp.seq_tbl'");
    expect(adapter.executeWriteQuery).toHaveBeenCalledWith(
      'CREATE TABLE "temp"."seq_tbl" ("value" INTEGER PRIMARY KEY) STRICT',
    );
  });

  it("should handle zero-row series, step=0, >100k limit, and empty quoted identifiers", async () => {
    vi.mocked(isModuleAvailable).mockResolvedValue(false);
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValue({
      rows: [{ name: "main" }],
    });
    adapter.executeWriteQuery.mockResolvedValue({ rows: [] });

    const tool = createSeriesTableTool(adapter);

    const zeroRows = (await tool.handler(
      { tableName: "empty_seq", start: 10, stop: 1, step: 1 },
      ctx,
    )) as {
      success: boolean;
      rowCount?: number;
    };
    expect(zeroRows.success).toBe(true);
    expect(zeroRows.rowCount).toBe(0);

    const zeroStep = (await tool.handler(
      { tableName: "bad_step", start: 1, stop: 5, step: 0 },
      ctx,
    )) as {
      success: boolean;
      code?: string;
    };
    expect(zeroStep.success).toBe(false);
    expect(zeroStep.code).toBe("VALIDATION_ERROR");

    const overMax = (await tool.handler(
      { tableName: "too_big", start: 1, stop: 100001, step: 1 },
      ctx,
    )) as {
      success: boolean;
      code?: string;
    };
    expect(overMax.success).toBe(false);
    expect(overMax.code).toBe("VALIDATION_ERROR");

    const emptyCol = (await tool.handler(
      { tableName: "valid_seq", start: 1, stop: 5, columnName: '""' },
      ctx,
    )) as {
      success: boolean;
      code?: string;
    };
    expect(emptyCol.success).toBe(false);
    expect(emptyCol.code).toBe("INVALID_IDENTIFIER");

    const wsCol = (await tool.handler(
      { tableName: "valid_seq", start: 1, stop: 5, columnName: '"   "' },
      ctx,
    )) as {
      success: boolean;
      code?: string;
    };
    expect(wsCol.success).toBe(false);
    expect(wsCol.code).toBe("INVALID_IDENTIFIER");

    const wsTable = (await tool.handler(
      { tableName: '"   "', start: 1, stop: 5 },
      ctx,
    )) as {
      success: boolean;
      code?: string;
    };
    expect(wsTable.success).toBe(false);
    expect(wsTable.code).toBe("INVALID_IDENTIFIER");

    const spaceQuotedPrefix = (await tool.handler(
      { tableName: '"" .foo', start: 1, stop: 5 },
      ctx,
    )) as {
      success: boolean;
      code?: string;
    };
    expect(spaceQuotedPrefix.success).toBe(false);
    expect(spaceQuotedPrefix.code).toBe("INVALID_IDENTIFIER");

    const wsSchema = (await tool.handler(
      { tableName: "valid_seq", schema: '"   "', start: 1, stop: 5 },
      ctx,
    )) as {
      success: boolean;
      code?: string;
    };
    expect(wsSchema.success).toBe(false);
    expect(wsSchema.code).toBe("INVALID_IDENTIFIER");
  });

  it("should support from/to/increment/col/database aliases and writer database_list", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("PRAGMA database_list")) {
        return Promise.resolve({ rows: [{ name: "main" }] });
      }
      if (sql.includes("SELECT COUNT(*)")) {
        return Promise.resolve({ rows: [{ cnt: 3 }] });
      }
      return Promise.resolve({ rows: [] });
    });
    adapter.executeWriteQuery.mockImplementation((sql: string) => {
      if (sql.includes("PRAGMA database_list")) {
        return Promise.resolve({
          rows: [{ name: "main" }, { name: "ext_db" }],
        });
      }
      return Promise.resolve({ rows: [] });
    });

    const seriesTool = createSeriesTableTool(adapter);
    const res = (await seriesTool.handler(
      {
        name: "alias_seq",
        database: "ext_db",
        from: 2,
        to: 6,
        increment: 2,
        col: "num",
      },
      ctx,
    )) as {
      success: boolean;
      rowCount?: number;
      message?: string;
    };

    expect(res.success).toBe(true);
    expect(res.rowCount).toBe(3);
    expect(res.message).toContain("Created series table 'ext_db.alias_seq'");

    vi.mocked(isModuleAvailable).mockResolvedValue(true);
    const rtreeTool = createRtreeTableTool(adapter);
    const rtRes = (await rtreeTool.handler(
      {
        vtable: "alias_rt",
        db: "ext_db",
        dims: 3,
        pk: "spatial_id",
      },
      ctx,
    )) as {
      success: boolean;
      columns?: string[];
      sql?: string;
    };
    expect(rtRes.success).toBe(true);
    expect(rtRes.columns?.[0]).toBe("spatial_id");
    expect(rtRes.columns?.length).toBe(7);
    expect(rtRes.sql).toContain('"ext_db"."alias_rt"');

    const rtNullRes = (await rtreeTool.handler(
      {
        tableName: "null_opt_rt",
        dimensions: null,
        idColumn: null,
        schema: null,
      },
      ctx,
    )) as { success: boolean; columns?: string[] };
    expect(rtNullRes.success).toBe(true);
    expect(rtNullRes.columns).toEqual(["id", "minX", "maxX", "minY", "maxY"]);

    const rtDirectSnakeErr = (await rtreeTool.handler(
      {
        table_name: "null_opt_rt_snake",
        dimensions: null,
        idColumn: null,
        schema: null,
      },
      ctx,
    )) as { success: boolean; code?: string };
    expect(rtDirectSnakeErr.success).toBe(false);
    expect(rtDirectSnakeErr.code).toBe("VALIDATION_ERROR");

    const rtCodeModeNullRes = (await rtreeTool.handler(
      {
        table_name: "null_opt_rt_cm",
        dimensions: null,
        idColumn: null,
        schema: null,
      },
      { ...ctx, isCodeMode: true },
    )) as { success: boolean; columns?: string[] };
    expect(rtCodeModeNullRes.success).toBe(true);
    expect(rtCodeModeNullRes.columns).toEqual([
      "id",
      "minX",
      "maxX",
      "minY",
      "maxY",
    ]);

    const serNullRes = (await seriesTool.handler(
      {
        tableName: "null_opt_ser",
        start: 1,
        stop: 5,
        step: null,
        columnName: null,
        schema: null,
      },
      ctx,
    )) as { success: boolean };
    expect(serNullRes.success).toBe(true);

    const serDirectSnakeErr = (await seriesTool.handler(
      {
        table_name: "null_opt_ser_snake",
        start: 1,
        stop: 5,
      },
      ctx,
    )) as { success: boolean; code?: string };
    expect(serDirectSnakeErr.success).toBe(false);
    expect(serDirectSnakeErr.code).toBe("VALIDATION_ERROR");

    const serCodeModeNullRes = (await seriesTool.handler(
      {
        table_name: "null_opt_ser_cm",
        start: 1,
        stop: 5,
        step: null,
        columnName: null,
        schema: null,
      },
      { ...ctx, isCodeMode: true },
    )) as { success: boolean };
    expect(serCodeModeNullRes.success).toBe(true);
  });

  it("should qualify INSERT, DROP, and SELECT COUNT(*) with main to prevent temp table shadowing", async () => {
    vi.mocked(isModuleAvailable).mockResolvedValue(true);
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("PRAGMA database_list")) {
        return Promise.resolve({
          rows: [{ name: "main" }, { name: "temp" }],
        });
      }
      if (sql.includes('SELECT COUNT(*) as cnt FROM "main"."shadow_tbl"')) {
        return Promise.resolve({
          rows: [{ cnt: 5 }],
        });
      }
      return Promise.resolve({ rows: [] });
    });
    adapter.executeWriteQuery.mockResolvedValue({ rows: [] });

    const seriesTool = createSeriesTableTool(adapter);
    const res = (await seriesTool.handler(
      {
        tableName: "shadow_tbl",
        start: 1,
        stop: 5,
      },
      ctx,
    )) as { success: boolean; rowCount?: number };

    expect(res.success).toBe(true);
    expect(res.rowCount).toBe(5);
    expect(adapter.executeWriteQuery).toHaveBeenCalledWith(
      expect.stringContaining('INSERT OR IGNORE INTO "main"."shadow_tbl"'),
    );

    // Also verify rollback DROP is schema-qualified when INSERT fails
    adapter.executeWriteQuery.mockImplementation((sql: string) => {
      if (sql.includes("INSERT OR IGNORE")) {
        return Promise.reject(new Error("INSERT failed"));
      }
      return Promise.resolve({ rows: [] });
    });
    const failRes = (await seriesTool.handler(
      {
        tableName: "shadow_fail",
        start: 1,
        stop: 5,
      },
      ctx,
    )) as { success: boolean };
    expect(failRes.success).toBe(false);
    expect(adapter.executeWriteQuery).toHaveBeenCalledWith(
      'DROP TABLE IF EXISTS "main"."shadow_fail"',
    );
  });

  it("should resolve outer-quoted schema.table, swapped (tableName, schema), attached DB positional args, and strip redundant table/schema prefixes from column names", async () => {
    vi.mocked(isModuleAvailable).mockResolvedValue(true);
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("PRAGMA database_list")) {
        return Promise.resolve({
          rows: [{ name: "main" }, { name: "temp" }, { name: "ext_mem" }],
        });
      }
      if (sql.includes("SELECT COUNT(*)")) {
        return Promise.resolve({ rows: [{ cnt: 3 }] });
      }
      return Promise.resolve({ rows: [] });
    });
    adapter.executeWriteQuery.mockResolvedValue({ rows: [] });

    const rtreeTool = createRtreeTableTool(adapter);
    const seriesTool = createSeriesTableTool(adapter);

    const codeModeCtx = { ...ctx, isCodeMode: true };

    // Direct MCP treats outer-quoted "temp.test_rt_oq" literally without splitting
    const directOqLiteralRes = (await rtreeTool.handler(
      { tableName: '"temp.test_rt_oq"' },
      ctx,
    )) as { success: boolean; sql?: string };
    expect(directOqLiteralRes.success).toBe(true);
    expect(directOqLiteralRes.sql).toBe(
      'CREATE VIRTUAL TABLE "temp.test_rt_oq" USING rtree("id", minX, maxX, minY, maxY)',
    );

    // Code Mode outer-quoted "temp.test_rt_oq" splits schema and rejects conflicting explicit schema
    const oqRes = (await rtreeTool.handler(
      { tableName: '"temp.test_rt_oq"' },
      codeModeCtx,
    )) as { success: boolean; sql?: string };
    expect(oqRes.success).toBe(true);
    expect(oqRes.sql).toContain('"temp"."test_rt_oq"');

    // Conflicting schema with outer-quoted "temp.test_rt_oq" (Code Mode)
    const conflictRes = (await rtreeTool.handler(
      { tableName: '"temp.test_rt_oq"', schema: "main" },
      codeModeCtx,
    )) as { success: boolean; code?: string };
    expect(conflictRes.success).toBe(false);
    expect(conflictRes.code).toBe("VALIDATION_ERROR");

    // Unquoted-dot schema
    const badDotSchema = (await rtreeTool.handler(
      { tableName: "valid_rt", schema: "a.b" },
      ctx,
    )) as { success: boolean; code?: string };
    expect(badDotSchema.success).toBe(false);
    expect(badDotSchema.code).toBe("INVALID_IDENTIFIER");

    // Direct MCP calls must validate literal parameters deterministically without swapping
    const directTempMissingDb = (await rtreeTool.handler(
      { tableName: "temp", schema: "nonexistent_db" },
      ctx,
    )) as { success: boolean; code?: string };
    expect(directTempMissingDb.success).toBe(false);
    expect(directTempMissingDb.code).toBe("DATABASE_NOT_FOUND");

    const directSerTempMissingDb = (await seriesTool.handler(
      { tableName: "temp", schema: "nonexistent_db", start: 1, stop: 3 },
      ctx,
    )) as { success: boolean; code?: string };
    expect(directSerTempMissingDb.success).toBe(false);
    expect(directSerTempMissingDb.code).toBe("DATABASE_NOT_FOUND");

    const directAttachedTableLiteral = (await rtreeTool.handler(
      { tableName: "ext_mem", idColumn: "literal_pk" },
      ctx,
    )) as { success: boolean; sql?: string; columns?: string[] };
    expect(directAttachedTableLiteral.success).toBe(true);
    expect(directAttachedTableLiteral.sql).toBe(
      'CREATE VIRTUAL TABLE "ext_mem" USING rtree("literal_pk", minX, maxX, minY, maxY)',
    );
    expect(directAttachedTableLiteral.columns?.[0]).toBe("literal_pk");

    const directAttachedColLiteral = (await seriesTool.handler(
      { tableName: "ser_lit_col", start: 1, stop: 3, columnName: "ext_mem" },
      ctx,
    )) as { success: boolean; message?: string };
    expect(directAttachedColLiteral.success).toBe(true);
    expect(directAttachedColLiteral.message).toContain("Created series table 'ser_lit_col'");
    expect(adapter.executeWriteQuery).toHaveBeenCalledWith(
      'CREATE TABLE "ser_lit_col" ("ext_mem" INTEGER PRIMARY KEY) STRICT',
    );

    // Code Mode swapped { tableName: "ext_mem", schema: "rt_ext_swapped" }
    const swapRes = (await rtreeTool.handler(
      { tableName: "ext_mem", schema: "rt_ext_swapped", dimensions: 2 },
      codeModeCtx,
    )) as { success: boolean; sql?: string };
    expect(swapRes.success).toBe(true);
    expect(swapRes.sql).toContain('"ext_mem"."rt_ext_swapped"');

    // Code Mode swapped conflicting schema { tableName: "ext_mem", schema: "main.rt_conflict" }
    const swapConflictRes = (await rtreeTool.handler(
      { tableName: "ext_mem", schema: "main.rt_conflict" },
      codeModeCtx,
    )) as { success: boolean; code?: string };
    expect(swapConflictRes.success).toBe(false);
    expect(swapConflictRes.code).toBe("VALIDATION_ERROR");

    // Code Mode attached-DB 2-arg/3-arg shift where tableName="ext_mem", idColumn="rt_ext_shift", schema="node_id"
    const shiftRes = (await rtreeTool.handler(
      { tableName: "ext_mem", idColumn: "rt_ext_shift", schema: "node_id" },
      codeModeCtx,
    )) as { success: boolean; sql?: string; columns?: string[] };
    expect(shiftRes.success).toBe(true);
    expect(shiftRes.sql).toContain('"ext_mem"."rt_ext_shift"');
    expect(shiftRes.columns?.[0]).toBe("node_id");

    // Code Mode swapped 4-arg attached DB where schema="rt_table_d", tableName="ext_mem", dimensions=3, idColumn="custom_id_d"
    const swap4Res = (await rtreeTool.handler(
      {
        schema: "rt_table_d",
        tableName: "ext_mem",
        dimensions: 3,
        idColumn: "custom_id_d",
      },
      codeModeCtx,
    )) as { success: boolean; sql?: string; columns?: string[] };
    expect(swap4Res.success).toBe(true);
    expect(swap4Res.sql).toContain('"ext_mem"."rt_table_d"');
    expect(swap4Res.columns?.[0]).toBe("custom_id_d");

    // Code Mode swapped 3-arg attached DB where tableName="rt_table_b", idColumn="ext_mem", schema="custom_id_b"
    const swap3ColDbRes = (await rtreeTool.handler(
      {
        tableName: "rt_table_b",
        idColumn: "ext_mem",
        schema: "custom_id_b",
      },
      codeModeCtx,
    )) as { success: boolean; sql?: string; columns?: string[] };
    expect(swap3ColDbRes.success).toBe(true);
    expect(swap3ColDbRes.sql).toContain('"ext_mem"."rt_table_b"');
    expect(swap3ColDbRes.columns?.[0]).toBe("custom_id_b");

    // Code Mode swapped 2-arg attached DB where tableName="rt_table_2arg", idColumn="ext_mem"
    const swap2ColDbRes = (await rtreeTool.handler(
      {
        tableName: "rt_table_2arg",
        idColumn: "ext_mem",
      },
      codeModeCtx,
    )) as { success: boolean; sql?: string; columns?: string[] };
    expect(swap2ColDbRes.success).toBe(true);
    expect(swap2ColDbRes.sql).toContain('"ext_mem"."rt_table_2arg"');
    expect(swap2ColDbRes.columns?.[0]).toBe("id");

    // Code Mode swapped 6-arg attached DB in createSeriesTable where tableName="s_tbl4", columnName="ext_mem", schema="val_col"
    const serSwapColDbRes = (await seriesTool.handler(
      {
        tableName: "s_tbl4",
        start: 1,
        stop: 5,
        step: 1,
        columnName: "ext_mem",
        schema: "val_col",
      },
      codeModeCtx,
    )) as { success: boolean; message?: string };
    expect(serSwapColDbRes.success).toBe(true);
    expect(serSwapColDbRes.message).toContain("Created series table 'ext_mem.s_tbl4'");
    expect(adapter.executeWriteQuery).toHaveBeenCalledWith(
      'CREATE TABLE "ext_mem"."s_tbl4" ("val_col" INTEGER PRIMARY KEY) STRICT',
    );

    // Code Mode swapped 5-arg attached DB in createSeriesTable where tableName="s_tbl5", columnName="ext_mem"
    const serSwap5ColDbRes = (await seriesTool.handler(
      {
        tableName: "s_tbl5",
        start: 1,
        stop: 5,
        step: 1,
        columnName: "ext_mem",
      },
      codeModeCtx,
    )) as { success: boolean; message?: string };
    expect(serSwap5ColDbRes.success).toBe(true);
    expect(serSwap5ColDbRes.message).toContain("Created series table 'ext_mem.s_tbl5'");
    expect(adapter.executeWriteQuery).toHaveBeenCalledWith(
      'CREATE TABLE "ext_mem"."s_tbl5" ("value" INTEGER PRIMARY KEY) STRICT',
    );

    // Direct MCP requires explicit tableName (no dotted idColumn derivation); Code Mode derives omitted tableName
    const directOmittedTableErr = (await rtreeTool.handler(
      { idColumn: '"temp"."derived_rt"."spatial_id"' },
      ctx,
    )) as { success: boolean; code?: string };
    expect(directOmittedTableErr.success).toBe(false);
    expect(directOmittedTableErr.code).toBe("VALIDATION_ERROR");

    // Redundant 2-part and 3-part column prefix stripping & omitted tableName derivation (Code Mode)
    const prefColRes = (await rtreeTool.handler(
      { idColumn: '"temp"."derived_rt"."spatial_id"' },
      codeModeCtx,
    )) as { success: boolean; sql?: string; columns?: string[] };
    expect(prefColRes.success).toBe(true);
    expect(prefColRes.sql).toContain('"temp"."derived_rt"');
    expect(prefColRes.columns?.[0]).toBe("spatial_id");

    const serPrefColRes = (await seriesTool.handler(
      {
        tableName: "ser_pref",
        start: 1,
        stop: 3,
        columnName: '"ser_pref"."seq_val"',
      },
      ctx,
    )) as { success: boolean };
    expect(serPrefColRes.success).toBe(true);
    expect(adapter.executeWriteQuery).toHaveBeenCalledWith(
      'CREATE TABLE "ser_pref" ("seq_val" INTEGER PRIMARY KEY) STRICT',
    );

    const dotPrefColRes = (await rtreeTool.handler(
      {
        tableName: "dot.rt",
        idColumn: "dot.rt.pk",
      },
      ctx,
    )) as { success: boolean; columns?: string[] };
    expect(dotPrefColRes.success).toBe(true);
    expect(dotPrefColRes.columns?.[0]).toBe("pk");

    const sameSchMismatch = (await rtreeTool.handler(
      {
        tableName: "rt_pref_chk",
        schema: "temp",
        idColumn: '"temp"."other_tbl"."pk"',
      },
      ctx,
    )) as { success: boolean; code?: string };
    expect(sameSchMismatch.success).toBe(false);
    expect(sameSchMismatch.code).toBe("VALIDATION_ERROR");

    const sameSchWsCol = (await rtreeTool.handler(
      {
        tableName: "rt_pref_chk",
        schema: "temp",
        idColumn: '"temp"."rt_pref_chk"."   "',
      },
      ctx,
    )) as { success: boolean; code?: string };
    expect(sameSchWsCol.success).toBe(false);
    expect(sameSchWsCol.code).toBe("INVALID_IDENTIFIER");
  });

  it("should normalize positional arguments in Code Mode for createRtreeTable and createSeriesTable", async () => {
    const rtreeHandler = vi.fn().mockResolvedValue({ success: true });
    const seriesHandler = vi.fn().mockResolvedValue({ success: true });

    const api = createSqliteApi([
      {
        name: "sqlite_create_rtree_table",
        description: "RTree",
        group: "admin",
        handler: rtreeHandler,
      },
      {
        name: "sqlite_create_series_table",
        description: "Series",
        group: "admin",
        handler: seriesHandler,
      },
    ]);

    const admin = api.admin as Record<string, (...args: unknown[]) => Promise<unknown>>;
    await admin["createRtreeTable"]?.("temp", "my_rtree");
    expect(rtreeHandler).toHaveBeenLastCalledWith(
      { schema: "temp", tableName: "my_rtree" },
      expect.anything(),
    );

    await admin["createRtreeTable"]?.("temp", "my_rtree", "custom_id");
    expect(rtreeHandler).toHaveBeenLastCalledWith(
      { schema: "temp", tableName: "my_rtree", idColumn: "custom_id" },
      expect.anything(),
    );

    await admin["createRtreeTable"]?.("ext_mem", "rt_ext_1", 3, "node_id");
    expect(rtreeHandler).toHaveBeenLastCalledWith(
      {
        schema: "ext_mem",
        tableName: "rt_ext_1",
        dimensions: 3,
        idColumn: "node_id",
      },
      expect.anything(),
    );

    await admin["createSeriesTable"]?.("ext_mem", "ser_ext_1", 1, 5);
    expect(seriesHandler).toHaveBeenLastCalledWith(
      {
        schema: "ext_mem",
        tableName: "ser_ext_1",
        start: 1,
        stop: 5,
      },
      expect.anything(),
    );

    await admin["createSeriesTable"]?.("temp", "test_ser_5arg", 1, 5, "custom_col");
    expect(seriesHandler).toHaveBeenLastCalledWith(
      {
        schema: "temp",
        tableName: "test_ser_5arg",
        start: 1,
        stop: 5,
        columnName: "custom_col",
      },
      expect.anything(),
    );
  });

  it("should enforce strict Direct MCP numeric and identifier validation on R-Tree and Series tools (D-H1, D-M1)", async () => {
    vi.mocked(isModuleAvailable).mockResolvedValue(true);
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValue({ rows: [{ name: "main" }] });
    const rtreeTool = createRtreeTableTool(adapter);
    const seriesTool = createSeriesTableTool(adapter);

    for (const badRtree of [
      { tableName: "rt", dimensions: "2" },
      { tableName: "rt", dimensions: 2.5 },
      { tableName: "rt", dimensions: 6 },
      { tableName: "rt", dimensions: BigInt(2) },
      { table_name: "rt", dimensions: 2 },
      { tableName: "", table: "rt", dimensions: 2 },
    ]) {
      const res = (await rtreeTool.handler(badRtree, ctx)) as {
        success: boolean;
        code?: string;
      };
      expect(res.success).toBe(false);
      expect(res.code).toBe("VALIDATION_ERROR");
    }

    for (const badSeries of [
      { tableName: "ser", start: "1", stop: 5 },
      { tableName: "ser", start: 1, stop: 5, step: 0 },
      { tableName: "ser", start: 1, stop: 5.5 },
      { tableName: "ser", start: 1, stop: BigInt(5) },
      { table_name: "ser", start: 1, stop: 5 },
      { tableName: "ser", start: 1e20, stop: 1e20 + 10 },
      { tableName: "ser", start: 1, stop: 1e20 },
      { tableName: "ser", start: 1, stop: 5, step: 1e20 },
    ]) {
      const res = (await seriesTool.handler(badSeries, ctx)) as {
        success: boolean;
        code?: string;
      };
      expect(res.success).toBe(false);
      expect(res.code).toBe("VALIDATION_ERROR");
    }

    expect(rtreeTool.requiredScopes).toEqual(["admin"]);
    expect(seriesTool.requiredScopes).toEqual(["admin"]);
  });
});
