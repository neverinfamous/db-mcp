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
        table_name: "null_opt_rt",
        dimensions: null,
        idColumn: null,
        schema: null,
      },
      ctx,
    )) as { success: boolean; columns?: string[] };
    expect(rtNullRes.success).toBe(true);
    expect(rtNullRes.columns).toEqual(["id", "minX", "maxX", "minY", "maxY"]);

    const serNullRes = (await seriesTool.handler(
      {
        table_name: "null_opt_ser",
        start: 1,
        stop: 5,
        step: null,
        columnName: null,
        schema: null,
      },
      ctx,
    )) as { success: boolean };
    expect(serNullRes.success).toBe(true);
  });
});
