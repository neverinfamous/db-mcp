/**
 * SpatiaLite Tool Tests (Mock-based)
 *
 * Tests all 7 SpatiaLite tool creators from tools.ts and analysis.ts
 * using a mock adapter. Instead of mocking the loader module (fragile with ESM),
 * we mock getDatabase() to return a mock DB whose exec() succeeds,
 * which naturally satisfies isSpatialiteLoaded() and ensureSpatialite().
 */

import { describe, it, expect, vi } from "vitest";

import {
  createLoadSpatialiteTool,
  createSpatialTableTool,
  createSpatialQueryTool,
  createSpatialIndexTool,
} from "../../../src/adapters/sqlite-native/tools/spatialite/tools.js";
import { createSpatialAnalysisTool } from "../../../src/adapters/sqlite-native/tools/spatialite/analysis.js";
import { createGeometryTransformTool } from "../../../src/adapters/sqlite-native/tools/spatialite/transform.js";
import { createSpatialImportTool } from "../../../src/adapters/sqlite-native/tools/spatialite/import.js";
import { normalizeParams } from "../../../src/codemode/normalization/index.js";

const ctx = { timestamp: new Date(), requestId: "test" };
const codeModeCtx = { ...ctx, isCodeMode: true };

/**
 * Create a mock adapter with a mock DB object that satisfies spatialite checks.
 * The key: db.exec() doesn't throw → isSpatialiteLoaded() returns true
 * → ensureSpatialite() is effectively a no-op.
 */
function createMockAdapter() {
  const mockDb = {
    exec: vi.fn(), // doesn't throw = spatialite "loaded"
    loadExtension: vi.fn(), // for tryLoadSpatialite
    pragma: vi.fn(),
    prepare: vi.fn().mockReturnValue({
      get: vi.fn().mockReturnValue({ cnt: 2 }),
    }),
  };
  const executeReadQuery = vi.fn().mockResolvedValue({ rows: [] });
  return {
    executeReadQuery,
    executeWriteQuery: vi.fn().mockResolvedValue({ rowsAffected: 0 }),
    rawQuery: vi.fn((sql: string, params?: unknown[]) =>
      executeReadQuery(sql, params),
    ),
    getDatabase: vi.fn().mockReturnValue(mockDb),
    isNativeBackend: vi.fn().mockReturnValue(true),
    beginTransaction: vi.fn(),
    commitTransaction: vi.fn(),
    rollbackTransaction: vi.fn(),
    clearSchemaCache: vi.fn(),
    emit: vi.fn(),
    _mockDb: mockDb,
  } as any;
}

/**
 * Create a mock adapter where spatialite is NOT loaded.
 */
function createUnloadedAdapter() {
  const mockDb = {
    exec: vi.fn().mockImplementation(() => {
      throw new Error("no such function: spatialite_version");
    }),
    loadExtension: vi.fn().mockImplementation(() => {
      throw new Error("extension not found");
    }),
    pragma: vi.fn(),
  };
  const executeReadQuery = vi.fn().mockResolvedValue({ rows: [] });
  return {
    executeReadQuery,
    executeWriteQuery: vi.fn().mockResolvedValue({ rowsAffected: 0 }),
    rawQuery: vi.fn((sql: string, params?: unknown[]) =>
      executeReadQuery(sql, params),
    ),
    getDatabase: vi.fn().mockReturnValue(mockDb),
    isNativeBackend: vi.fn().mockReturnValue(true),
    beginTransaction: vi.fn(),
    commitTransaction: vi.fn(),
    rollbackTransaction: vi.fn(),
    clearSchemaCache: vi.fn(),
    emit: vi.fn(),
    _mockDb: mockDb,
  } as any;
}

// =============================================================================
// sqlite_spatialite_load
// =============================================================================

describe("createLoadSpatialiteTool", () => {
  it("should return correct metadata", () => {
    const tool = createLoadSpatialiteTool(createMockAdapter());
    expect(tool.name).toBe("sqlite_spatialite_load");
    expect(tool.group).toBe("geo");
  });

  it("should return already-loaded when loaded (forceReload=false)", async () => {
    const adapter = createMockAdapter();
    const tool = createLoadSpatialiteTool(adapter);
    // With mock DB where exec() doesn't throw, spatialite appears loaded
    const result = (await tool.handler({}, ctx)) as any;
    expect(result.success).toBe(true);
    expect(result.alreadyLoaded).toBe(true);
  });

  it("should force reload even when already loaded", async () => {
    const adapter = createMockAdapter();
    const tool = createLoadSpatialiteTool(adapter);
    const result = (await tool.handler({ forceReload: true }, ctx)) as any;
    expect(result.success).toBe(true);
    // Should have called loadExtension
    expect(result.alreadyLoaded).toBeUndefined();
  });

  it("should return error when load fails", async () => {
    const adapter = createUnloadedAdapter();
    const tool = createLoadSpatialiteTool(adapter);
    const result = (await tool.handler({ forceReload: true }, ctx)) as any;
    expect(result.success).toBe(false);
    expect(result.code).toBe("SPATIALITE_LOAD_FAILED");
  });

  it("should coerce Set, Array, yes/no/on/off strings in Code Mode and reject them in Direct MCP", async () => {
    const adapter = createMockAdapter();
    const tool = createLoadSpatialiteTool(adapter);

    const resYes = (await tool.handler(
      normalizeParams("spatialiteLoad", ["yes"]),
      codeModeCtx,
    )) as any;
    expect(resYes.success).toBe(true);
    expect(resYes.alreadyLoaded).toBeUndefined();

    const directYesErr = (await tool.handler(
      normalizeParams("spatialiteLoad", ["yes"]),
      ctx,
    )) as any;
    expect(directYesErr.success).toBe(false);
    expect(directYesErr.code).toBe("VALIDATION_ERROR");

    const resSetNo = (await tool.handler(
      normalizeParams("spatialiteLoad", [new Set(["no"])]),
      codeModeCtx,
    )) as any;
    expect(resSetNo.success).toBe(true);
    expect(resSetNo.alreadyLoaded).toBe(true);

    const resArrOff = (await tool.handler(
      normalizeParams("spatialiteLoad", [["off"]]),
      codeModeCtx,
    )) as any;
    expect(resArrOff.success).toBe(true);
    expect(resArrOff.alreadyLoaded).toBe(true);

    const resMultiNull = (await tool.handler(
      normalizeParams("spatialiteLoad", [null, "on"]),
      codeModeCtx,
    )) as any;
    expect(resMultiNull.success).toBe(true);
    expect(resMultiNull.alreadyLoaded).toBeUndefined();

    const resMultiObj = (await tool.handler(
      normalizeParams("spatialiteLoad", [{ reloadExtension: false }, null]),
      ctx,
    )) as any;
    expect(resMultiObj.success).toBe(true);
    expect(resMultiObj.alreadyLoaded).toBe(true);
  });

  it("should normalise swapped positional args and omitted tableName from additionalColumns in createSpatialTableTool", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("sqlite_master")) return Promise.resolve({ rows: [] });
      if (sql.includes("AddGeometryColumn"))
        return Promise.resolve({ rows: [{ res: 1 }] });
      if (sql.includes("pragma_table_info"))
        return Promise.resolve({ rows: [{ name: "geom" }] });
      return Promise.resolve({ rows: [] });
    });
    adapter.executeWriteQuery.mockResolvedValue({ rows: [] });

    const tool = createSpatialTableTool(adapter);
    const codeModeCtx = { ...ctx, isCodeMode: true };

    const resSwappedType = (await tool.handler(
      normalizeParams("spatialiteCreateTable", ["POINT", "places_swap", 4326]),
      codeModeCtx,
    )) as any;
    expect(resSwappedType.success).toBe(true);
    expect(resSwappedType.tableName).toBe("places_swap");
    expect(resSwappedType.geometryType).toBe("POINT");
    expect(resSwappedType.srid).toBe(4326);

    const resSwappedSrid = (await tool.handler(
      normalizeParams("spatialiteCreateTable", [3857, "places_srid", "POLYGON"]),
      codeModeCtx,
    )) as any;
    expect(resSwappedSrid.success).toBe(true);
    expect(resSwappedSrid.tableName).toBe("places_srid");
    expect(resSwappedSrid.geometryType).toBe("POLYGON");
    expect(resSwappedSrid.srid).toBe(3857);

    const resLeadOpt = (await tool.handler(
      normalizeParams("spatialiteCreateTable", [
        { srid: new Set([4326]), dimension: ["3D"] },
        new Set(["places_opt"]),
        "LINESTRING",
      ]),
      codeModeCtx,
    )) as any;
    expect(resLeadOpt.success).toBe(true);
    expect(resLeadOpt.tableName).toBe("places_opt");
    expect(resLeadOpt.geometryType).toBe("LINESTRING");

    const resDerivedFromCols = (await tool.handler(
      {
        geometryType: "POINT",
        additionalColumns: ["main.places_from_col.label TEXT"],
      },
      codeModeCtx,
    )) as any;
    expect(resDerivedFromCols.success).toBe(true);
    expect(resDerivedFromCols.tableName).toBe("places_from_col");

    // Non-Code-Mode handler calls must reject omitted tableName deterministically
    const nonCodeModeDerivedErr = (await tool.handler(
      {
        geometryType: "POINT",
        additionalColumns: ["main.places_from_col.label TEXT"],
      },
      ctx,
    )) as any;
    expect(nonCodeModeDerivedErr.success).toBe(false);
    expect(nonCodeModeDerivedErr.code).toBe("VALIDATION_ERROR");
  });
});

// =============================================================================
// sqlite_spatialite_create_table
// =============================================================================

describe("createSpatialTableTool", () => {
  it("should create spatial table", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("sqlite_master")) return Promise.resolve({ rows: [] });
      if (sql.includes("AddGeometryColumn"))
        return Promise.resolve({ rows: [{ res: 1 }] });
      if (sql.includes("pragma_table_info"))
        return Promise.resolve({ rows: [{ name: "geom" }] });
      return Promise.resolve({ rows: [] });
    });
    adapter.executeWriteQuery.mockResolvedValue({ rows: [] });

    const tool = createSpatialTableTool(adapter);
    const result = (await tool.handler(
      {
        tableName: "locations",
        geometryColumn: "geom",
        geometryType: "POINT",
        srid: 4326,
        additionalColumns: [{ name: "label", type: "TEXT" }],
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.tableName).toBe("locations");
  });

  it("should return already-exists", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation(async (query: string) => {
      if (query.includes("sqlite_master")) {
        return { rows: [{ name: "locations" }] };
      }
      if (query.includes("geometry_columns")) {
        return {
          rows: [
            {
              f_table_name: "locations",
              f_geometry_column: "geom",
              geometry_type: 1, // POINT
              srid: 4326,
            },
          ],
        };
      }
      if (query.toLowerCase().includes("pragma_table_info")) {
        return {
          rows: [
            {
              name: "geom",
              type: "POINT"
            }
          ]
        };
      }
      return { rows: [] };
    });
    const tool = createSpatialTableTool(adapter);
    const result = (await tool.handler(
      {
        tableName: "locations",
        geometryColumn: "geom",
        geometryType: "POINT",
        srid: 4326,
        additionalColumns: [],
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.alreadyExists).toBe(true);
  });

  it("should reject invalid table name", async () => {
    const tool = createSpatialTableTool(createMockAdapter());
    const result = (await tool.handler(
      {
        tableName: "bad table!",
        geometryColumn: "geom",
        geometryType: "POINT",
        srid: 4326,
        additionalColumns: [],
      },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
    expect(result.code).toBe("VALIDATION_ERROR");
  });

  it("should reject invalid column name", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValue({ rows: [] });
    const tool = createSpatialTableTool(adapter);
    const result = (await tool.handler(
      {
        tableName: "mytable",
        geometryColumn: "geom",
        geometryType: "POINT",
        srid: 4326,
        additionalColumns: [{ name: "bad col!", type: "TEXT" }],
      },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
  });

  it("should handle failed geometry column creation", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("sqlite_master")) return Promise.resolve({ rows: [] });
      if (sql.includes("pragma_table_info"))
        return Promise.resolve({ rows: [] }); // column NOT found
      return Promise.resolve({ rows: [] });
    });
    adapter.rawQuery.mockImplementation((sql: string) => {
      if (sql.includes("AddGeometryColumn"))
        return Promise.resolve({ rows: [{ res: 0 }] });
      return Promise.resolve({ rows: [] });
    });

    const tool = createSpatialTableTool(adapter);
    const result = (await tool.handler(
      {
        tableName: "mytable",
        geometryColumn: "geom",
        geometryType: "POINT",
        srid: 4326,
        additionalColumns: [],
      },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
    expect(result.code).toBe("SPATIALITE_CREATE_FAILED");
  });

  it("should support Set, Map, tuples, kind/sqlType aliases in Code Mode, reject them in Direct MCP, and reject non-main schema or non-plain additionalColumns", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("sqlite_master")) return Promise.resolve({ rows: [] });
      if (sql.includes("AddGeometryColumn"))
        return Promise.resolve({ rows: [{ res: 1 }] });
      if (sql.includes("pragma_table_info"))
        return Promise.resolve({ rows: [{ name: "geom" }] });
      return Promise.resolve({ rows: [] });
    });
    adapter.executeWriteQuery.mockResolvedValue({ rows: [] });

    const tool = createSpatialTableTool(adapter);
    const cmCtx = { ...ctx, isCodeMode: true };

    // 1. Set of column definition strings + outer-quoted main.table and table.column (Code Mode)
    const setRes = (await tool.handler(
      {
        tableName: '"main.places_set"',
        geometryColumn: '"places_set.geom"',
        schema: "main",
        additionalColumns: new Set(["label TEXT", "score REAL"]),
      },
      cmCtx,
    )) as any;
    expect(setRes.success).toBe(true);
    expect(setRes.tableName).toBe("places_set");
    expect(setRes.geometryColumn).toBe("geom");
    expect(adapter.executeWriteQuery).toHaveBeenCalledWith(
      expect.stringContaining(
        'CREATE TABLE "places_set" (id INTEGER PRIMARY KEY AUTOINCREMENT, "label" TEXT, "score" REAL)',
      ),
    );

    // 2. Map of column definitions (Code Mode)
    const mapRes = (await tool.handler(
      {
        tableName: "places_map",
        additionalColumns: new Map([
          ["title", "VARCHAR(50)"],
          ["count", "INTEGER"],
        ]),
      },
      cmCtx,
    )) as any;
    expect(mapRes.success).toBe(true);
    expect(adapter.executeWriteQuery).toHaveBeenCalledWith(
      expect.stringContaining(
        'CREATE TABLE "places_map" (id INTEGER PRIMARY KEY AUTOINCREMENT, "title" VARCHAR(50), "count" INTEGER)',
      ),
    );

    // 3. Tuples and kind/sqlType aliases with null canonical fallback (Code Mode)
    const tupleRes = (await tool.handler(
      {
        tableName: "places_tuple",
        additionalColumns: [
          ["city", "TEXT"],
          { name: null, field: "active", type: null, kind: "BOOLEAN" },
          { col: "amount", sqlType: "NUMERIC(10, 2)" },
        ],
      },
      cmCtx,
    )) as any;
    expect(tupleRes.success).toBe(true);
    expect(adapter.executeWriteQuery).toHaveBeenCalledWith(
      expect.stringContaining(
        'CREATE TABLE "places_tuple" (id INTEGER PRIMARY KEY AUTOINCREMENT, "city" TEXT, "active" BOOLEAN, "amount" NUMERIC(10, 2))',
      ),
    );

    // Direct MCP rejects Set, Map, tuples, and undocumented item aliases (field/kind/sqlType)
    for (const directGated of [
      {
        tableName: "places_set",
        additionalColumns: new Set(["label TEXT"]),
      },
      {
        tableName: "places_map",
        additionalColumns: new Map([["title", "TEXT"]]),
      },
      {
        tableName: "places_tuple",
        additionalColumns: [["city", "TEXT"]],
      },
      {
        tableName: "places_undoc",
        additionalColumns: [{ field: "active", kind: "BOOLEAN" }],
      },
    ]) {
      const directErr = (await tool.handler(directGated, ctx)) as any;
      expect(directErr.success).toBe(false);
      expect(directErr.code).toBe("VALIDATION_ERROR");
    }

    // 4. Reject non-plain object (e.g. Date) passed as additionalColumns
    const dateColsRes = (await tool.handler(
      {
        tableName: "places_date",
        additionalColumns: new Date(),
      },
      ctx,
    )) as any;
    expect(dateColsRes.success).toBe(false);
    expect(dateColsRes.code).toBe("VALIDATION_ERROR");

    // 5. Reject non-main schema parameter and non-main schema table prefix
    const tempSchemaParamRes = (await tool.handler(
      {
        tableName: "places_temp",
        schema: "temp",
      },
      ctx,
    )) as any;
    expect(tempSchemaParamRes.success).toBe(false);
    expect(tempSchemaParamRes.code).toBe("VALIDATION_ERROR");
    expect(tempSchemaParamRes.error).toContain("only supported in the 'main' schema");

    const emptySchemaParamRes = (await tool.handler(
      {
        tableName: "places_empty_schema",
        schema: "   ",
      },
      ctx,
    )) as any;
    expect(emptySchemaParamRes.success).toBe(false);
    expect(emptySchemaParamRes.code).toBe("VALIDATION_ERROR");

    const tempPrefixRes = (await tool.handler(
      {
        tableName: "temp.places_temp",
      },
      ctx,
    )) as any;
    expect(tempPrefixRes.success).toBe(false);
    expect(tempPrefixRes.code).toBe("VALIDATION_ERROR");
    expect(tempPrefixRes.error).toContain("only supported in the 'main' schema");

    // 6. Code Mode 2-part/3-part table.geometryColumn shorthand & omitted-tableName derivation
    const codeModeCtx = { ...ctx, isCodeMode: true };
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("sqlite_master")) return Promise.resolve({ rows: [] });
      if (sql.includes("AddGeometryColumn"))
        return Promise.resolve({ rows: [{ res: 1 }] });
      if (sql.includes("pragma_table_info"))
        return Promise.resolve({ rows: [{ name: "pt_geom" }] });
      return Promise.resolve({ rows: [] });
    });

    const short2pRes = (await tool.handler(
      {
        tableName: "places_short2p.pt_geom",
        geometryType: "POLYGON",
      },
      codeModeCtx,
    )) as any;
    expect(short2pRes.success).toBe(true);
    expect(short2pRes.tableName).toBe("places_short2p");
    expect(short2pRes.geometryColumn).toBe("pt_geom");

    const short3pRes = (await tool.handler(
      {
        tableName: "main.places_short3p.pt_geom",
        geometryType: "POLYGON",
      },
      codeModeCtx,
    )) as any;
    expect(short3pRes.success).toBe(true);
    expect(short3pRes.tableName).toBe("places_short3p");
    expect(short3pRes.geometryColumn).toBe("pt_geom");

    const omitTblRes = (await tool.handler(
      {
        geometryColumn: "main.places_omit.pt_geom",
        geometryType: "POINT",
      },
      codeModeCtx,
    )) as any;
    expect(omitTblRes.success).toBe(true);
    expect(omitTblRes.tableName).toBe("places_omit");
    expect(omitTblRes.geometryColumn).toBe("pt_geom");

    // Non-Code-Mode handler calls reject 2-part/3-part shorthands deterministically
    for (const directShorthand of [
      { tableName: "places_short2p.pt_geom", geometryType: "POLYGON" },
      { tableName: "main.places_short3p.pt_geom", geometryType: "POLYGON" },
      { geometryColumn: "main.places_omit.pt_geom", geometryType: "POINT" },
    ]) {
      const directErr = (await tool.handler(directShorthand, ctx)) as any;
      expect(directErr.success).toBe(false);
      expect(directErr.code).toBe("VALIDATION_ERROR");
    }

    // 7. Idempotent check recognizes VIRTUAL/STORED generated additionalColumns via pragma_table_xinfo
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("sqlite_master")) {
        return Promise.resolve({ rows: [{ name: "places_gen", type: "table" }] });
      }
      if (sql.includes("geometry_columns")) {
        return Promise.resolve({
          rows: [
            {
              f_table_name: "places_gen",
              f_geometry_column: "geom",
              geometry_type: 1,
              srid: 4326,
            },
          ],
        });
      }
      if (sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({
          rows: [
            { name: "id", hidden: 0 },
            { name: "label", hidden: 0 },
            { name: "gen_upper", hidden: 2 },
            { name: "geom", hidden: 0 },
          ],
        });
      }
      if (sql.includes("pragma_table_info")) {
        return Promise.resolve({
          rows: [{ name: "id" }, { name: "label" }, { name: "geom" }],
        });
      }
      return Promise.resolve({ rows: [] });
    });

    const idempGenRes = (await tool.handler(
      {
        tableName: "places_gen",
        additionalColumns: [
          { name: "label", type: "TEXT" },
          { name: "gen_upper", type: "TEXT" },
        ],
      },
      ctx,
    )) as any;
    expect(idempGenRes.success).toBe(true);
    expect(idempGenRes.alreadyExists).toBe(true);
  });
});

// =============================================================================
// sqlite_spatialite_query
// =============================================================================

describe("createSpatialQueryTool", () => {
  it("should execute spatial query", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValue({
      rows: [{ distance: 1.23 }, { distance: 4.56 }],
    });
    const tool = createSpatialQueryTool(adapter);
    const result = (await tool.handler(
      {
        query:
          "SELECT ST_Distance(a.geom, b.geom) as distance FROM places a, places b",
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.rowCount).toBe(2);
  });

  it("should reject non-SELECT queries", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockRejectedValue(
      new Error("does not return data"),
    );
    const tool = createSpatialQueryTool(adapter);
    const result = (await tool.handler(
      { query: "INSERT INTO places VALUES (1, 'test')" },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
    expect(result.code).toBe("QUERY_NOT_SELECT");
  });

  it("should reject empty queries, CTE writes, stacked queries, and unbalanced parentheses", async () => {
    const adapter = createMockAdapter();
    const tool = createSpatialQueryTool(adapter);

    const emptyRes = (await tool.handler({ query: "/* comment only */" }, ctx)) as any;
    expect(emptyRes.success).toBe(false);
    expect(emptyRes.code).toBe("VALIDATION_ERROR");

    const cteWriteRes = (await tool.handler(
      { query: "WITH cte AS (SELECT 1) DELETE FROM places" },
      ctx,
    )) as any;
    expect(cteWriteRes.success).toBe(false);
    expect(cteWriteRes.code).toBe("QUERY_NOT_SELECT");

    const stackedRes = (await tool.handler(
      { query: "SELECT 1; DROP TABLE places;" },
      ctx,
    )) as any;
    expect(stackedRes.success).toBe(false);
    expect(stackedRes.code).toBe("DB_DANGEROUS_PATTERN");

    const breakoutRes = (await tool.handler(
      { query: "SELECT 1 AS a) UNION ALL SELECT * FROM (SELECT 2 AS a" },
      ctx,
    )) as any;
    expect(breakoutRes.success).toBe(false);
    expect(breakoutRes.code).toBe("VALIDATION_ERROR");
  });

  it("should support sql, parameters, and maxRows aliases, null params, and reject argument-less mutating PRAGMAs", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValue({
      rows: [{ id: 1 }],
    });
    const tool = createSpatialQueryTool(adapter);
    const result = (await tool.handler(
      {
        sql: "SELECT ? AS id",
        parameters: [1],
        maxRows: 5,
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.rowCount).toBe(1);
    expect(adapter.executeReadQuery).toHaveBeenCalledWith(
      expect.stringContaining("LIMIT 5"),
      [1n],
    );

    const nullParamsRes = (await tool.handler(
      {
        query: "SELECT 1 AS id",
        params: null,
        limit: 2,
      },
      ctx,
    )) as any;
    expect(nullParamsRes.success).toBe(true);

    for (const pragmaSql of [
      "PRAGMA optimize",
      "PRAGMA wal_checkpoint",
      "PRAGMA incremental_vacuum",
      "PRAGMA shrink_memory",
    ]) {
      const pragmaRes = (await tool.handler({ query: pragmaSql }, ctx)) as any;
      expect(pragmaRes.success).toBe(false);
      expect(pragmaRes.code).toBe("QUERY_NOT_SELECT");
    }

    // Support statement, q, sqlQuery, sql_query, and args aliases and allow function names inside string literals
    const stmtAliasRes = (await tool.handler(
      {
        statement: "SELECT 'DropTable(1)' AS note WHERE ? = 1",
        args: [1],
      },
      ctx,
    )) as any;
    expect(stmtAliasRes.success).toBe(true);

    for (const qAliasObj of [
      { q: "SELECT 1 AS id" },
      { sqlQuery: "SELECT 1 AS id" },
      { sql_query: "SELECT 1 AS id" },
    ]) {
      const qAliasRes = (await tool.handler(qAliasObj, ctx)) as any;
      expect(qAliasRes.success).toBe(true);
    }

    // Reject mutating SpatiaLite SQL functions in read-only queries
    for (const mutatingFnSql of [
      "SELECT DropTable(NULL, 'places')",
      "SELECT DropGeoTable('places')",
      "SELECT AddGeometryColumn('places', 'g2', 4326, 'POINT', 'XY')",
      "SELECT DiscardGeometryColumn('places', 'geom')",
      "SELECT CreateSpatialIndex('places', 'geom')",
      "SELECT DisableSpatialIndex('places', 'geom')",
      "SELECT InitSpatialMetaData(1)",
    ]) {
      const fnRes = (await tool.handler({ query: mutatingFnSql }, ctx)) as any;
      expect(fnRes.success).toBe(false);
      expect(fnRes.code).toBe("QUERY_NOT_SELECT");
    }

    // Reject SpatiaLite file-I/O functions
    for (const unsafeIoSql of [
      "SELECT BlobFromFile('/tmp/secret')",
      "SELECT BlobToFile('/tmp/out', X'00')",
      "SELECT ExportGeoJSON('places', 'geom', '/tmp/out.geojson')",
    ]) {
      const ioRes = (await tool.handler({ query: unsafeIoSql }, ctx)) as any;
      expect(ioRes.success).toBe(false);
      expect(ioRes.code).toBe("DB_DANGEROUS_PATTERN");
    }
  });
});

// =============================================================================
// sqlite_spatialite_index
// =============================================================================

describe("createSpatialIndexTool", () => {
  it("should create spatial index", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("geometry_columns"))
        return Promise.resolve({ rows: [{ spatial_index_enabled: 0 }] }); // Index doesn't exist
      if (sql.includes("sqlite_master"))
        return Promise.resolve({ rows: [{ name: "places" }] }); // Table exists
      if (sql.includes("CreateSpatialIndex"))
        return Promise.resolve({ rows: [{ res: 1 }] });
      return Promise.resolve({ rows: [] });
    });
    const tool = createSpatialIndexTool(adapter);
    const result = (await tool.handler(
      { tableName: "places", geometryColumn: "geom", action: "create" },
      ctx,
    )) as any;
    if (!result.success) console.log(result);
    expect(result.success).toBe(true);
    expect(result.action).toBe("create");
  });

  it("should return already-exists for create", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("geometry_columns"))
        return Promise.resolve({ rows: [{ spatial_index_enabled: 1 }] });
      if (sql.includes("sqlite_master"))
        return Promise.resolve({ rows: [{ name: "places" }] }); // Table exists
      return Promise.resolve({ rows: [] });
    });
    const tool = createSpatialIndexTool(adapter);
    const result = (await tool.handler(
      { tableName: "places", geometryColumn: "geom", action: "create" },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.alreadyExists).toBe(true);
  });

  it("should drop spatial index", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("geometry_columns"))
        return Promise.resolve({ rows: [{ spatial_index_enabled: 1 }] });
      if (sql.includes("sqlite_master"))
        return Promise.resolve({ rows: [{ name: "places" }] });
      if (sql.includes("DisableSpatialIndex"))
        return Promise.resolve({ rows: [{ res: 1 }] });
      return Promise.resolve({ rows: [] });
    });
    const tool = createSpatialIndexTool(adapter);
    const result = (await tool.handler(
      { tableName: "places", geometryColumn: "geom", action: "drop" },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.action).toBe("drop");
  });

  it("should return already-dropped for drop", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("geometry_columns"))
        return Promise.resolve({ rows: [{ spatial_index_enabled: 0 }] }); // No index
      if (sql.includes("sqlite_master"))
        return Promise.resolve({ rows: [{ name: "places" }] });
      return Promise.resolve({ rows: [] });
    });
    const tool = createSpatialIndexTool(adapter);
    const result = (await tool.handler(
      { tableName: "places", geometryColumn: "geom", action: "drop" },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.alreadyDropped).toBe(true);
  });

  it("should check valid index (returns 1)", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("geometry_columns"))
        return Promise.resolve({ rows: [{ spatial_index_enabled: 1 }] });
      if (sql.includes("sqlite_master"))
        return Promise.resolve({ rows: [{ name: "places" }] });
      if (sql.includes("CheckSpatialIndex"))
        return Promise.resolve({ rows: [{ CheckSpatialIndex: 1 }] });
      return Promise.resolve({ rows: [] });
    });
    const tool = createSpatialIndexTool(adapter);
    const result = (await tool.handler(
      { tableName: "places", geometryColumn: "geom", action: "check" },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.indexed).toBe(true);
    expect(result.valid).toBe(true);
  });

  it("should check invalid index (returns 0)", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("geometry_columns"))
        return Promise.resolve({ rows: [{ spatial_index_enabled: 1 }] });
      if (sql.includes("sqlite_master"))
        return Promise.resolve({ rows: [{ name: "places" }] });
      if (sql.includes("CheckSpatialIndex"))
        return Promise.resolve({ rows: [{ CheckSpatialIndex: 0 }] });
      return Promise.resolve({ rows: [] });
    });
    const tool = createSpatialIndexTool(adapter);
    const result = (await tool.handler(
      { tableName: "places", geometryColumn: "geom", action: "check" },
      ctx,
    )) as any;
    expect(result.indexed).toBe(true);
    expect(result.valid).toBe(false);
  });

  it("should check inconclusive index (returns null)", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("geometry_columns"))
        return Promise.resolve({ rows: [{ spatial_index_enabled: 1 }] });
      if (sql.includes("sqlite_master"))
        return Promise.resolve({ rows: [{ name: "places" }] });
      if (sql.includes("CheckSpatialIndex"))
        return Promise.resolve({ rows: [{ CheckSpatialIndex: null }] });
      return Promise.resolve({ rows: [] });
    });
    const tool = createSpatialIndexTool(adapter);
    const result = (await tool.handler(
      { tableName: "places", geometryColumn: "geom", action: "check" },
      ctx,
    )) as any;
    expect(result.indexed).toBe(true);
    expect(result.valid).toBeNull();
  });

  it("should check no-index case", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("geometry_columns"))
        return Promise.resolve({ rows: [{ spatial_index_enabled: 0 }] });
      if (sql.includes("sqlite_master"))
        return Promise.resolve({ rows: [{ name: "places" }] });
      return Promise.resolve({ rows: [] });
    });
    const tool = createSpatialIndexTool(adapter);
    const result = (await tool.handler(
      { tableName: "places", geometryColumn: "geom", action: "check" },
      ctx,
    )) as any;
    expect(result.indexed).toBe(false);
  });

  it("should reject invalid table name", async () => {
    const tool = createSpatialIndexTool(createMockAdapter());
    const result = (await tool.handler(
      { tableName: "bad table!", geometryColumn: "geom", action: "create" },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
  });

  it("should reject invalid action", async () => {
    const tool = createSpatialIndexTool(createMockAdapter());
    const result = (await tool.handler(
      { tableName: "places", geometryColumn: "geom", action: "invalid" },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
    expect(String(result.error)).toContain("Invalid action");
  });

  it("should reject when table not found", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValue({ rows: [] });
    const tool = createSpatialIndexTool(adapter);
    const result = (await tool.handler(
      { tableName: "nonexistent", geometryColumn: "geom", action: "create" },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
    expect(result.code).toBe("TABLE_NOT_FOUND");
    expect(result.details?.resourceName).toBe("nonexistent");
  });

  it("should support parameter aliases, quoted/main-qualified names, and detect/recover missing R-Tree table", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes("geometry_columns")) {
        return Promise.resolve({ rows: [{ spatial_index_enabled: 1 }] });
      }
      if (sql.includes("sqlite_master")) {
        if (Array.isArray(params) && String(params[0]).startsWith("idx_")) {
          return Promise.resolve({ rows: [] }); // R-Tree virtual table is missing
        }
        return Promise.resolve({ rows: [{ name: "places" }] });
      }
      if (sql.includes("CheckSpatialIndex")) {
        return Promise.resolve({ rows: [{ CheckSpatialIndex: null }] });
      }
      if (sql.includes("DisableSpatialIndex")) {
        return Promise.resolve({ rows: [{ res: 1 }] });
      }
      if (sql.includes("CreateSpatialIndex")) {
        return Promise.resolve({ rows: [{ res: 1 }] });
      }
      return Promise.resolve({ rows: [] });
    });

    const tool = createSpatialIndexTool(adapter);
    // 1. Check when idx_ table is missing -> valid: false
    const checkRes = (await tool.handler(
      { table: '"places"', column: '"geom"', mode: "CHECK" },
      ctx,
    )) as any;
    expect(checkRes.success).toBe(true);
    expect(checkRes.indexed).toBe(true);
    expect(checkRes.valid).toBe(false);

    // 2. Create when idx_ table is missing -> resets and recreates instead of alreadyExists
    const createRes = (await tool.handler(
      { name: "main.places", geomColumn: "places.geom", operation: "create" },
      ctx,
    )) as any;
    expect(createRes.success).toBe(true);
    expect(createRes.alreadyExists).toBeUndefined();
    expect(createRes.indexed).toBe(true);

    // 3. Reject when temp table shadows main table during create
    const tempShadowAdapter = createMockAdapter();
    tempShadowAdapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("geometry_columns")) {
        return Promise.resolve({ rows: [{ spatial_index_enabled: 0 }] });
      }
      if (sql.includes("sqlite_temp_master")) {
        return Promise.resolve({ rows: [{ name: "places", type: "table" }] });
      }
      if (sql.includes("sqlite_master")) {
        return Promise.resolve({ rows: [{ name: "places" }] });
      }
      return Promise.resolve({ rows: [] });
    });
    const tempShadowRes = (await createSpatialIndexTool(tempShadowAdapter).handler(
      { tableName: "places", geometryColumn: null, action: null },
      ctx,
    )) as any;
    expect(tempShadowRes.success).toBe(false);
    expect(tempShadowRes.code).toBe("VALIDATION_ERROR");

    // 4. Reject when physical geometry column is missing (orphaned geometry_columns metadata)
    const orphanColAdapter = createMockAdapter();
    orphanColAdapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("geometry_columns")) {
        return Promise.resolve({ rows: [{ spatial_index_enabled: 0 }] });
      }
      if (sql.includes("pragma_table_info")) {
        return Promise.resolve({ rows: [{ name: "id" }, { name: "label" }] });
      }
      if (sql.includes("sqlite_master")) {
        return Promise.resolve({ rows: [{ name: "places" }] });
      }
      return Promise.resolve({ rows: [] });
    });
    const directQuotedActionRes = (await createSpatialIndexTool(
      orphanColAdapter,
    ).handler(
      { tableName: "places", geometryColumn: "geom", action: '"check"' },
      ctx,
    )) as any;
    expect(directQuotedActionRes.success).toBe(false);
    expect(directQuotedActionRes.code).toBe("VALIDATION_ERROR");

    const orphanColRes = (await createSpatialIndexTool(orphanColAdapter).handler(
      { tableName: "places", geometryColumn: "geom", action: '"check"' },
      codeModeCtx,
    )) as any;
    expect(orphanColRes.success).toBe(false);
    expect(orphanColRes.code).toBe("COLUMN_NOT_FOUND");

    // 5. Extended parameter aliases (tbl, col, geom, op, act), empty-string defaults, and non-main schema guard
    const aliasAdapter = createMockAdapter();
    aliasAdapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("geometry_columns")) {
        return Promise.resolve({ rows: [{ spatial_index_enabled: 1 }] });
      }
      if (sql.includes("sqlite_master")) {
        return Promise.resolve({ rows: [{ name: "places" }] });
      }
      if (sql.includes("CheckSpatialIndex")) {
        return Promise.resolve({ rows: [{ CheckSpatialIndex: 1 }] });
      }
      return Promise.resolve({ rows: [] });
    });
    const aliasIdxTool = createSpatialIndexTool(aliasAdapter);
    const tblColAliasRes = (await aliasIdxTool.handler(
      { tbl: "places", col: "location_pt", op: "check", schema: "main" },
      ctx,
    )) as any;
    expect(tblColAliasRes.success).toBe(true);
    expect(tblColAliasRes.action).toBe("check");
    expect(aliasAdapter.executeReadQuery).toHaveBeenCalledWith(
      expect.stringContaining("CheckSpatialIndex"),
      ["places", "location_pt"],
    );

    const directEmptyDefaultsRejected = (await aliasIdxTool.handler(
      { tableName: "places", geometryColumn: "   ", action: "" },
      ctx,
    )) as any;
    expect(directEmptyDefaultsRejected.success).toBe(false);
    expect(directEmptyDefaultsRejected.code).toBe("VALIDATION_ERROR");

    const emptyDefaultsRes = (await aliasIdxTool.handler(
      { tableName: "places", geometryColumn: "   ", action: "" },
      codeModeCtx,
    )) as any;
    expect(emptyDefaultsRes.success).toBe(true);
    expect(emptyDefaultsRes.action).toBe("create");
    expect(emptyDefaultsRes.alreadyExists).toBe(true);

    const tempSchemaOptRes = (await aliasIdxTool.handler(
      { tableName: "places", schema: "temp", act: "check" },
      ctx,
    )) as any;
    expect(tempSchemaOptRes.success).toBe(false);
    expect(tempSchemaOptRes.code).toBe("VALIDATION_ERROR");

    const tempPrefixRes = (await aliasIdxTool.handler(
      { tableName: "temp.places", action: "check" },
      ctx,
    )) as any;
    expect(tempPrefixRes.success).toBe(false);
    expect(tempPrefixRes.code).toBe("VALIDATION_ERROR");

    const emptySchemaOptRes = (await aliasIdxTool.handler(
      { tableName: "places", schema: "   ", action: "check" },
      ctx,
    )) as any;
    expect(emptySchemaOptRes.success).toBe(false);
    expect(emptySchemaOptRes.code).toBe("VALIDATION_ERROR");

    // 6. Temp shadowing of idx_ virtual table on check & qualified main."idx_..." drop
    const shadowVtAdapter = createMockAdapter();
    shadowVtAdapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("geometry_columns")) {
        return Promise.resolve({ rows: [{ spatial_index_enabled: 1 }] });
      }
      if (sql.includes("sqlite_master")) {
        return Promise.resolve({ rows: [{ name: "places" }] });
      }
      if (sql.includes("CheckSpatialIndex")) {
        return Promise.resolve({ rows: [{ CheckSpatialIndex: 0 }] });
      }
      if (sql.includes("sqlite_temp_master")) {
        return Promise.resolve({ rows: [{ name: "idx_places_geom" }] });
      }
      if (sql.includes('FROM "main"."places"')) {
        return Promise.resolve({ rows: [{ cnt: 3 }] });
      }
      if (sql.includes('FROM "main"."idx_places_geom"')) {
        return Promise.resolve({ rows: [{ cnt: 3 }] });
      }
      if (sql.includes("DisableSpatialIndex")) {
        return Promise.resolve({ rows: [{ res: 1 }] });
      }
      return Promise.resolve({ rows: [] });
    });
    const shadowVtTool = createSpatialIndexTool(shadowVtAdapter);
    const shadowVtCheckRes = (await shadowVtTool.handler(
      { tableName: "places", geometryColumn: "geom", action: "check" },
      ctx,
    )) as any;
    expect(shadowVtCheckRes.success).toBe(true);
    expect(shadowVtCheckRes.valid).toBe(true);

    const shadowVtDropRes = (await shadowVtTool.handler(
      { tableName: "places", geometryColumn: "geom", action: "drop" },
      ctx,
    )) as any;
    expect(shadowVtDropRes.success).toBe(true);
    expect(shadowVtAdapter.executeWriteQuery).toHaveBeenCalledWith(
      'DROP TABLE IF EXISTS "main"."idx_places_geom"',
    );

    // 7. Omitted tableName derivation from 2-part/3-part geometryColumn shorthand (Code Mode only)
    const directOmitTblRejected = (await aliasIdxTool.handler(
      { geometryColumn: "main.places.location_pt", action: "check" },
      ctx,
    )) as any;
    expect(directOmitTblRejected.success).toBe(false);
    expect(directOmitTblRejected.code).toBe("VALIDATION_ERROR");

    const omitTblIdxRes = (await aliasIdxTool.handler(
      { geometryColumn: "main.places.location_pt", action: "check" },
      codeModeCtx,
    )) as any;
    expect(omitTblIdxRes.success).toBe(true);
    expect(omitTblIdxRes.action).toBe("check");
    expect(aliasAdapter.executeReadQuery).toHaveBeenLastCalledWith(
      expect.stringContaining("CheckSpatialIndex"),
      ["places", "location_pt"],
    );

    // 8. 1-element Set/Array unwrapping, empty collection defaults, and Code Mode leading options/placeholder normalization
    const directSetIdxRejected = (await aliasIdxTool.handler(
      new Set([
        {
          tableName: new Set(["places"]),
          geometryColumn: [],
          action: new Set(["check"]),
          schema: ["main"],
        },
      ]),
      ctx,
    )) as any;
    expect(directSetIdxRejected.success).toBe(false);
    expect(directSetIdxRejected.code).toBe("VALIDATION_ERROR");

    const setIdxRes = (await aliasIdxTool.handler(
      new Set([
        {
          tableName: new Set(["places"]),
          geometryColumn: [],
          action: new Set(["check"]),
          schema: ["main"],
        },
      ]),
      codeModeCtx,
    )) as any;
    expect(setIdxRes.success).toBe(true);
    expect(setIdxRes.action).toBe("check");
    expect(aliasAdapter.executeReadQuery).toHaveBeenLastCalledWith(
      expect.stringContaining("CheckSpatialIndex"),
      ["places", "geom"],
    );

    expect(
      normalizeParams(
        "spatialiteIndex",
        [{ tableName: "places", geometryColumn: "geom" }, "check"],
        "geo",
      ),
    ).toEqual({
      action: "check",
      tableName: "places",
      geometryColumn: "geom",
    });
    expect(
      normalizeParams(
        "spatialiteIndex",
        [undefined, "places", "geom", "check"],
        "geo",
      ),
    ).toEqual({
      tableName: "places",
      geometryColumn: "geom",
      action: "check",
    });
    expect(
      normalizeParams(
        "spatialiteIndex",
        ["places", "geom", "check", "main"],
        "geo",
      ),
    ).toEqual({
      tableName: "places",
      geometryColumn: "geom",
      action: "check",
      schema: "main",
    });
  });
});

// =============================================================================
// sqlite_spatialite_analyze
// =============================================================================

describe("createSpatialAnalysisTool", () => {
  it("should perform spatial_extent analysis", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValue({
      rows: [{ min_x: 0, min_y: 0, max_x: 10, max_y: 10, feature_count: 5 }],
    });
    const tool = createSpatialAnalysisTool(adapter);
    const result = (await tool.handler(
      {
        analysisType: "spatial_extent",
        sourceTable: "places",
        geometryColumn: "geom",
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.analysisType).toBe("spatial_extent");
  });

  it("should perform nearest_neighbor analysis", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValue({
      rows: [{ source_id: 1, target_id: 2, distance: 1.5 }],
    });
    const tool = createSpatialAnalysisTool(adapter);
    const result = (await tool.handler(
      {
        analysisType: "nearest_neighbor",
        sourceTable: "places",
        targetTable: "shops",
        geometryColumn: "geom",
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.rowCount).toBe(1);
  });

  it("should handle nearest_neighbor self-exclusion with geometry", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValue({ rows: [] });
    const tool = createSpatialAnalysisTool(adapter);
    const result = (await tool.handler(
      {
        analysisType: "nearest_neighbor",
        sourceTable: "places",
        targetTable: "places",
        geometryColumn: "geom",
        excludeSelf: true,
        includeGeometry: true,
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
  });

  it("should perform nearest_neighbor without targetTable (self-match)", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValue({
      rows: [{ source_id: 1, target_id: 2, distance: 10 }],
    });
    const tool = createSpatialAnalysisTool(adapter);
    const result = (await tool.handler(
      {
        analysisType: "nearest_neighbor",
        sourceTable: "places",
        geometryColumn: "geom",
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
  });

  it("should perform point_in_polygon with geometry", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValue({
      rows: [{ source_id: 1, target_id: 2 }],
    });
    const tool = createSpatialAnalysisTool(adapter);
    const result = (await tool.handler(
      {
        analysisType: "point_in_polygon",
        sourceTable: "points",
        targetTable: "polygons",
        geometryColumn: "geom",
        includeGeometry: true,
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
  });

  it("should reject point_in_polygon without targetTable", async () => {
    const tool = createSpatialAnalysisTool(createMockAdapter());
    const result = (await tool.handler(
      {
        analysisType: "point_in_polygon",
        sourceTable: "points",
        geometryColumn: "geom",
      },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
  });

  it("should perform distance_matrix analysis", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValue({
      rows: [{ id1: 1, id2: 2, distance: 3.14 }],
    });
    const tool = createSpatialAnalysisTool(adapter);
    const result = (await tool.handler(
      {
        analysisType: "distance_matrix",
        sourceTable: "places",
        geometryColumn: "geom",
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
  });

  it("should reject invalid analysisType", async () => {
    const tool = createSpatialAnalysisTool(createMockAdapter());
    const result = (await tool.handler(
      {
        analysisType: "bogus",
        sourceTable: "places",
        geometryColumn: "geom",
      },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
  });

  it("should reject invalid source table name", async () => {
    const tool = createSpatialAnalysisTool(createMockAdapter());
    const result = (await tool.handler(
      {
        analysisType: "spatial_extent",
        sourceTable: "bad table!",
        geometryColumn: "geom",
      },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
  });

  it("should reject invalid target table name", async () => {
    const tool = createSpatialAnalysisTool(createMockAdapter());
    const result = (await tool.handler(
      {
        analysisType: "nearest_neighbor",
        sourceTable: "good",
        targetTable: "bad table!",
        geometryColumn: "geom",
      },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
  });

  it("should support parameter aliases, case-insensitive analysisType, and canonical same-table detection", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValue({
      rows: [{ source_id: 1, target_id: 2, distance: 1.0 }],
    });
    const tool = createSpatialAnalysisTool(adapter);
    const result = (await tool.handler(
      {
        type: "NEAREST_NEIGHBOR",
        table: "main.places",
        target: '"places"',
        geomColumn: "geom",
        targetGeomColumn: "geom",
        maxRows: 3,
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.analysisType).toBe("nearest_neighbor");
    expect(adapter.executeReadQuery).toHaveBeenCalledWith(
      expect.stringContaining("s.rowid != t.rowid"),
      [],
    );
  });

  it("should fall back to primary key for WITHOUT ROWID tables and strip internal alias prefixes on column errors", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("s.rowid")) {
        return Promise.reject(new Error("no such column: s.rowid"));
      }
      if (sql.includes("pragma_table_info")) {
        return Promise.resolve({
          rows: [
            { name: "code", pk: 1 },
            { name: "geom", pk: 0 },
          ],
        });
      }
      return Promise.resolve({
        rows: [{ source_id: "A", target_id: "B", distance: 2.5 }],
      });
    });
    const tool = createSpatialAnalysisTool(adapter);
    const result = (await tool.handler(
      {
        analysisType: "nearest_neighbor",
        sourceTable: "no_rowid_tbl",
        geometryColumn: "geom",
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.results[0].source_id).toBe("A");

    // Verify internal alias prefix stripping when geometry column is missing
    const adapterColErr = createMockAdapter();
    adapterColErr.executeReadQuery.mockRejectedValue(
      new Error("no such column: s.missing_geom"),
    );
    const toolColErr = createSpatialAnalysisTool(adapterColErr);
    const colErrRes = (await toolColErr.handler(
      {
        analysisType: "nearest_neighbor",
        sourceTable: "places",
        geometryColumn: "missing_geom",
      },
      ctx,
    )) as any;
    expect(colErrRes.success).toBe(false);
    expect(colErrRes.code).toBe("COLUMN_NOT_FOUND");
    expect(colErrRes.error).not.toContain("s.missing_geom");
    expect(colErrRes.details?.resourceName).toBe("missing_geom");

    // Verify unqualified TEMP WITHOUT ROWID table falls back to pragma_table_info(?, 'temp')
    const adapterTempWr = createMockAdapter();
    adapterTempWr.executeReadQuery.mockImplementation(
      (sql: string, params?: unknown[]) => {
        if (sql.includes("sqlite_temp_master")) {
          return Promise.resolve({ rows: [{ name: "temp_wr" }] });
        }
        if (sql.includes("s.rowid")) {
          return Promise.reject(new Error("no such column: s.rowid"));
        }
        if (sql.includes("pragma_table_info")) {
          if (Array.isArray(params) && params[1] === "main") {
            return Promise.resolve({ rows: [] });
          }
          return Promise.resolve({
            rows: [
              { name: "id", pk: 1 },
              { name: "geom", pk: 0 },
            ],
          });
        }
        return Promise.resolve({
          rows: [{ source_id: "T1", target_id: "T2", distance: 1.0 }],
        });
      },
    );
    const toolTempWr = createSpatialAnalysisTool(adapterTempWr);
    const tempWrRes = (await toolTempWr.handler(
      {
        analysisType: "nearest_neighbor",
        sourceTable: "temp_wr",
        targetTable: null,
        geometryColumn: null,
        targetGeometryColumn: null,
      },
      ctx,
    )) as any;
    expect(tempWrRes.success).toBe(true);
    expect(tempWrRes.results[0].source_id).toBe("T1");
    expect(adapterTempWr.executeReadQuery).toHaveBeenCalledWith(
      expect.stringContaining('s."id" != t."id"'),
      [],
    );

    // Verify cross-table analysis preserves s.rowid on normal table without explicit PK when target is a view with a single non-geometry column
    const adapterCrossView = createMockAdapter();
    adapterCrossView.executeReadQuery.mockImplementation(
      (sql: string, params?: unknown[]) => {
        if (sql.includes("t.rowid")) {
          return Promise.reject(new Error("no such column: t.rowid"));
        }
        if (sql.includes("pragma_table_info")) {
          if (Array.isArray(params) && params[0] === "pts_no_pk") {
            return Promise.resolve({
              rows: [
                { name: "label", pk: 0 },
                { name: "geom", pk: 0 },
              ],
            });
          }
          return Promise.resolve({
            rows: [
              { name: "zone_label", pk: 0 },
              { name: "geom", pk: 0 },
            ],
          });
        }
        if (sql.includes('SELECT rowid FROM "pts_no_pk" LIMIT 0')) {
          return Promise.resolve({ rows: [] });
        }
        return Promise.resolve({
          rows: [{ source_id: 1, target_id: "Z1", distance: 0 }],
        });
      },
    );
    const toolCrossView = createSpatialAnalysisTool(adapterCrossView);
    const crossViewRes = (await toolCrossView.handler(
      {
        analysisType: "nearest_neighbor",
        sourceTable: "pts_no_pk",
        targetTable: "view_zones",
        geometryColumn: "geom",
      },
      ctx,
    )) as any;
    expect(crossViewRes.success).toBe(true);
    expect(adapterCrossView.executeReadQuery).toHaveBeenCalledWith(
      expect.stringContaining('s.rowid as source_id, t."zone_label" as target_id'),
      [],
    );

    // Verify shadowed rowid/_rowid_/oid with NULL fallback IDs retries with COALESCE(..., AsText(geom))
    const adapterAllShadow = createMockAdapter();
    adapterAllShadow.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_table_xinfo") || sql.includes("pragma_table_info")) {
        return Promise.resolve({
          rows: [
            { name: "rowid", pk: 0, hidden: 0 },
            { name: "_rowid_", pk: 0, hidden: 0 },
            { name: "oid", pk: 0, hidden: 0 },
            { name: "id", pk: 0, hidden: 0 },
            { name: "geom", pk: 0, hidden: 0 },
          ],
        });
      }
      if (sql.includes("COALESCE(")) {
        return Promise.resolve({
          rows: [
            {
              source_id: "POINT(0 0)",
              target_id: "POINT(3 4)",
              distance: 5,
            },
          ],
        });
      }
      return Promise.resolve({ rows: [] });
    });
    const toolAllShadow = createSpatialAnalysisTool(adapterAllShadow);
    const allShadowRes = (await toolAllShadow.handler(
      {
        analysisType: "nearest_neighbor",
        sourceTable: "all_shadow_tbl",
      },
      ctx,
    )) as any;
    expect(allShadowRes.success).toBe(true);
    expect(allShadowRes.rowCount).toBe(1);
    expect(allShadowRes.results[0].source_id).toBe("POINT(0 0)");

    // Verify Code Mode positional normalization for spatialiteAnalyze trailing options and 0/1 boolean literals
    expect(
      normalizeParams(
        "spatialiteAnalyze",
        ["main", { analysisType: "spatial_extent", sourceTable: "pts" }],
        "geo",
      ),
    ).toEqual({
      schema: "main",
      analysisType: "spatial_extent",
      sourceTable: "pts",
    });
    expect(
      normalizeParams(
        "spatialiteAnalyze",
        ["pts", { analysisType: "spatial_extent", geometryColumn: "alt_geom" }],
        "geo",
      ),
    ).toEqual({
      sourceTable: "pts",
      analysisType: "spatial_extent",
      geometryColumn: "alt_geom",
    });
    expect(
      normalizeParams(
        "spatialiteAnalyze",
        ["spatial_extent", "main", { sourceTable: "pts" }],
        "geo",
      ),
    ).toEqual({
      analysisType: "spatial_extent",
      schema: "main",
      sourceTable: "pts",
    });
    expect(
      normalizeParams(
        "spatialiteAnalyze",
        ["nearest_neighbor", "pts", "'2'", "0", "1"],
        "geo",
      ),
    ).toEqual({
      analysisType: "nearest_neighbor",
      sourceTable: "pts",
      limit: "'2'",
      excludeSelf: "0",
      includeGeometry: "1",
    });
    expect(
      normalizeParams(
        "spatialiteAnalyze",
        ["nearest_neighbor", "pts", 2, 0n, 1n],
        "geo",
      ),
    ).toEqual({
      analysisType: "nearest_neighbor",
      sourceTable: "pts",
      limit: 2,
      excludeSelf: 0n,
      includeGeometry: 1n,
    });
  });

  it("should handle views with all-NULL or duplicate non-PK columns, temp table shadowing when main table exists, omitted sourceTable/targetTable shorthands, 1-element Set/Array coercion, and 6-arg/leading-options positional normalization", async () => {
    // 1. View with multiple all-NULL non-PK columns uses CASE WHEN COALESCE(...) IS NOT NULL and falls back to AsText(geom)
    const adapterNullView = createMockAdapter();
    adapterNullView.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("s.rowid")) {
        return Promise.reject(new Error("no such column: s.rowid"));
      }
      if (sql.includes("pragma_table_info")) {
        return Promise.resolve({
          rows: [
            { name: "category", pk: 0 },
            { name: "tag", pk: 0 },
            { name: "geom", pk: 0 },
          ],
        });
      }
      if (sql.includes("COALESCE(CASE WHEN COALESCE(")) {
        return Promise.resolve({
          rows: [
            {
              source_id: "POINT(0 0)",
              target_id: "POINT(1 1)",
              distance: 1.41,
            },
          ],
        });
      }
      return Promise.resolve({ rows: [] });
    });
    const toolNullView = createSpatialAnalysisTool(adapterNullView);
    const directNullViewRejected = (await toolNullView.handler(
      {
        analysisType: new Set(["nearest_neighbor"]),
        sourceTable: ["view_null_cols"],
        geometryColumn: "",
        targetTable: "   ",
        targetGeometryColumn: "",
      },
      ctx,
    )) as any;
    expect(directNullViewRejected.success).toBe(false);
    expect(directNullViewRejected.code).toBe("VALIDATION_ERROR");

    const nullViewRes = (await toolNullView.handler(
      {
        analysisType: new Set(["nearest_neighbor"]),
        sourceTable: ["view_null_cols"],
        geometryColumn: "",
        targetTable: "   ",
        targetGeometryColumn: "",
      },
      codeModeCtx,
    )) as any;
    expect(nullViewRes.success).toBe(true);
    expect(nullViewRes.rowCount).toBe(1);
    expect(nullViewRes.results[0].source_id).toBe("POINT(0 0)");

    // 2. View with single duplicate non-PK column falls back to AsText(geom) when COALESCE retry returns 0 rows
    const adapterDupView = createMockAdapter();
    adapterDupView.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("s.rowid")) {
        return Promise.reject(new Error("no such column: s.rowid"));
      }
      if (sql.includes("pragma_table_info")) {
        return Promise.resolve({
          rows: [
            { name: "category", pk: 0 },
            { name: "geom", pk: 0 },
          ],
        });
      }
      if (sql.includes('WHERE AsText(s."geom") != AsText(t."geom")')) {
        return Promise.resolve({
          rows: [
            {
              source_id: "POINT(0 0)",
              target_id: "POINT(3 4)",
              distance: 5,
            },
          ],
        });
      }
      return Promise.resolve({ rows: [] });
    });
    const toolDupView = createSpatialAnalysisTool(adapterDupView);
    const dupViewRes = (await toolDupView.handler(
      {
        analysisType: "nearest_neighbor",
        sourceTable: "view_dup_col",
      },
      ctx,
    )) as any;
    expect(dupViewRes.success).toBe(true);
    expect(dupViewRes.rowCount).toBe(1);
    expect(dupViewRes.results[0].source_id).toBe("POINT(0 0)");

    // 3. Unqualified table shadowed by temp WITHOUT ROWID table when main also has a table with the same name
    const adapterTempShadow = createMockAdapter();
    adapterTempShadow.executeReadQuery.mockImplementation(
      (sql: string, params?: unknown[]) => {
        if (sql.includes("s.rowid")) {
          return Promise.reject(new Error("no such column: s.rowid"));
        }
        if (
          sql.includes("pragma_table_xinfo") ||
          sql.includes("pragma_table_info")
        ) {
          if (Array.isArray(params) && params[0] === "temp_geom") {
            return Promise.resolve({ rows: [] });
          }
          if (Array.isArray(params) && params[1] === "main") {
            return Promise.resolve({
              rows: [
                { name: "id", pk: 1, hidden: 0 },
                { name: "geom", pk: 0, hidden: 0 },
              ],
            });
          }
          return Promise.resolve({
            rows: [
              { name: "temp_code", pk: 1, hidden: 0 },
              { name: "temp_geom", pk: 0, hidden: 0 },
            ],
          });
        }
        return Promise.resolve({
          rows: [{ source_id: "TC1", target_id: "TC2", distance: 5 }],
        });
      },
    );
    const toolTempShadow = createSpatialAnalysisTool(adapterTempShadow);
    const tempShadowRes = (await toolTempShadow.handler(
      normalizeParams(
        "spatialiteAnalyze",
        ["nearest_neighbor", "pts_shadowed", "temp_geom"],
        "geo",
      ),
      codeModeCtx,
    )) as any;
    expect(tempShadowRes.success).toBe(true);
    expect(tempShadowRes.results[0].source_id).toBe("TC1");

    // 4. Derive omitted sourceTable and targetTable from qualified geometryColumn and targetGeometryColumn (Code Mode only)
    const adapterOmit = createMockAdapter();
    adapterOmit.executeReadQuery.mockResolvedValue({
      rows: [{ source_id: 1, target_id: 10 }],
    });
    const toolOmit = createSpatialAnalysisTool(adapterOmit);
    const directOmitRejected = (await toolOmit.handler(
      {
        analysisType: "point_in_polygon",
        geometryColumn: "pts.pt_geom",
        targetGeometryColumn: "polys.poly_geom",
      },
      ctx,
    )) as any;
    expect(directOmitRejected.success).toBe(false);
    expect(directOmitRejected.code).toBe("VALIDATION_ERROR");

    const omitBothRes = (await toolOmit.handler(
      {
        analysisType: "point_in_polygon",
        geometryColumn: "pts.pt_geom",
        targetGeometryColumn: "polys.poly_geom",
      },
      codeModeCtx,
    )) as any;
    expect(omitBothRes.success).toBe(true);
    expect(adapterOmit.executeReadQuery).toHaveBeenLastCalledWith(
      expect.stringContaining('FROM "pts" s, "polys" t'),
      [],
    );

    // 5. spatialiteQuery 1-element Set query, empty string params coercion, variadic scalar bind params, and leading options (Code Mode only)
    const adapterQuery = createMockAdapter();
    adapterQuery.executeReadQuery.mockResolvedValue({ rows: [{ pt: "POINT(1 2)" }] });
    const toolQuery = createSpatialQueryTool(adapterQuery);
    const directSetRejected = (await toolQuery.handler(
      {
        query: new Set(["SELECT 1 AS pt"]),
        params: "   ",
      },
      ctx,
    )) as any;
    expect(directSetRejected.success).toBe(false);
    expect(directSetRejected.code).toBe("VALIDATION_ERROR");

    const qSetRes = (await toolQuery.handler(
      {
        query: new Set(["SELECT 1 AS pt"]),
        params: "   ",
      },
      codeModeCtx,
    )) as any;
    expect(qSetRes.success).toBe(true);

    expect(
      normalizeParams(
        "spatialiteQuery",
        ["SELECT AsText(MakePoint(?, ?, ?)) AS pt", -73.99, 40.75, 4326],
        "geo",
      ),
    ).toEqual({
      query: "SELECT AsText(MakePoint(?, ?, ?)) AS pt",
      params: [-73.99, 40.75, 4326],
    });
    expect(
      normalizeParams(
        "spatialiteQuery",
        [{ limit: 1 }, "SELECT 1 UNION ALL SELECT 2"],
        "geo",
      ),
    ).toEqual({
      query: "SELECT 1 UNION ALL SELECT 2",
      limit: 1,
    });
    expect(
      normalizeParams(
        "spatialiteAnalyze",
        [{ sourceTable: "pts" }, "spatial_extent"],
        "geo",
      ),
    ).toEqual({
      analysisType: "spatial_extent",
      sourceTable: "pts",
    });
    expect(
      normalizeParams(
        "spatialiteAnalyze",
        [
          "point_in_polygon",
          "aux_geo4",
          "aux_pts",
          "aux_polys",
          "geom",
          "poly_geom",
        ],
        "geo",
      ),
    ).toEqual({
      analysisType: "point_in_polygon",
      schema: "aux_geo4",
      sourceTable: "aux_pts",
      targetTable: "aux_polys",
      geometryColumn: "geom",
      targetGeometryColumn: "poly_geom",
    });
  });
});

// =============================================================================
// sqlite_spatialite_transform
// =============================================================================

describe("createGeometryTransformTool", () => {
  it("should perform buffer operation", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValue({
      rows: [{ result: "POLYGON((...))" }],
    });
    const tool = createGeometryTransformTool(adapter);
    const result = (await tool.handler(
      {
        operation: "buffer",
        geometry1: "POINT(0 0)",
        distance: 10,
        srid: 4326,
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.operation).toBe("buffer");
  });

  it("should perform centroid operation", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValue({
      rows: [{ result: "POINT(5 5)" }],
    });
    const tool = createGeometryTransformTool(adapter);
    const result = (await tool.handler(
      {
        operation: "centroid",
        geometry1: "POLYGON((0 0, 10 0, 10 10, 0 10, 0 0))",
        srid: 4326,
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.result).toBe("POINT(5 5)");
  });

  it("should perform envelope operation", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValue({
      rows: [{ result: "POLYGON((0 0, 10 0, 10 10, 0 10, 0 0))" }],
    });
    const tool = createGeometryTransformTool(adapter);
    const result = (await tool.handler(
      {
        operation: "envelope",
        geometry1: "LINESTRING(0 0, 10 10)",
        srid: 4326,
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
  });

  it("should perform simplify operation", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValue({
      rows: [{ result: "POLYGON((0 0, 10 0, 10 10, 0 0))" }],
    });
    const tool = createGeometryTransformTool(adapter);
    const result = (await tool.handler(
      {
        operation: "simplify",
        geometry1: "POLYGON((0 0, 5 1, 10 0, 10 10, 5 9, 0 10, 0 0))",
        distance: 2,
        srid: 4326,
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
  });

  it("should perform intersection operation", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValue({
      rows: [{ result: "POLYGON((5 0, 10 0, 10 10, 5 10, 5 0))" }],
    });
    const tool = createGeometryTransformTool(adapter);
    const result = (await tool.handler(
      {
        operation: "intersection",
        geometry1: "POLYGON((0 0, 10 0, 10 10, 0 10, 0 0))",
        geometry2: "POLYGON((5 0, 15 0, 15 10, 5 10, 5 0))",
        srid: 4326,
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
  });

  it("should reject intersection without geometry2", async () => {
    const tool = createGeometryTransformTool(createMockAdapter());
    const result = (await tool.handler(
      { operation: "intersection", geometry1: "POINT(0 0)", srid: 4326 },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
  });

  it("should perform union operation", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValue({
      rows: [{ result: "POLYGON((0 0, 15 0, 15 10, 0 10, 0 0))" }],
    });
    const tool = createGeometryTransformTool(adapter);
    const result = (await tool.handler(
      {
        operation: "union",
        geometry1: "POLYGON((0 0, 10 0, 10 10, 0 10, 0 0))",
        geometry2: "POLYGON((5 0, 15 0, 15 10, 5 10, 5 0))",
        srid: 4326,
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
  });

  it("should reject union without geometry2", async () => {
    const tool = createGeometryTransformTool(createMockAdapter());
    const result = (await tool.handler(
      { operation: "union", geometry1: "POINT(0 0)", srid: 4326 },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
  });

  it("should perform difference operation", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValue({
      rows: [{ result: "POLYGON((0 0, 5 0, 5 10, 0 10, 0 0))" }],
    });
    const tool = createGeometryTransformTool(adapter);
    const result = (await tool.handler(
      {
        operation: "difference",
        geometry1: "POLYGON((0 0, 10 0, 10 10, 0 10, 0 0))",
        geometry2: "POLYGON((5 0, 15 0, 15 10, 5 10, 5 0))",
        srid: 4326,
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
  });

  it("should reject difference without geometry2", async () => {
    const tool = createGeometryTransformTool(createMockAdapter());
    const result = (await tool.handler(
      { operation: "difference", geometry1: "POINT(0 0)", srid: 4326 },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
  });

  it("should reject invalid operation", async () => {
    const tool = createGeometryTransformTool(createMockAdapter());
    const result = (await tool.handler(
      { operation: "bogus", geometry1: "POINT(0 0)", srid: 4326 },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
  });

  it("should handle null result (invalid geometry)", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery
      .mockResolvedValueOnce({ rows: [{ result: null }] })
      .mockResolvedValueOnce({ rows: [{ g1_invalid: 1 }] });
    const tool = createGeometryTransformTool(adapter);
    const result = (await tool.handler(
      { operation: "centroid", geometry1: "NOT_WKT", srid: 4326 },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
    expect(String(result.error)).toContain("Invalid geometry");
  });

  it("should report topological errors, support EWKT/GeoJSON/aliases/ST_ prefixes, and fall back to SimplifyPreserveTopology", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery
      .mockResolvedValueOnce({ rows: [{ result: null }] })
      .mockResolvedValueOnce({
        rows: [
          {
            g1_invalid: 0,
            g2_invalid: 0,
            g1_topo_invalid: 1,
            g2_topo_invalid: 0,
            g1_reason: "Self-intersection[1 1]",
            g2_reason: "Valid Geometry",
          },
        ],
      });
    const tool = createGeometryTransformTool(adapter);
    const topoErr = (await tool.handler(
      {
        op: "ST_Union",
        geom1: "POLYGON((0 0, 2 2, 2 0, 0 2, 0 0))",
        geom2: "POLYGON((1 1, 1 3, 3 3, 3 1, 1 1))",
      },
      ctx,
    )) as any;
    expect(topoErr.success).toBe(false);
    expect(topoErr.code).toBe("VALIDATION_ERROR");
    expect(String(topoErr.error)).toContain("Self-intersection[1 1]");

    // SimplifyPreserveTopology fallback when Simplify collapses polygon to null
    adapter.executeReadQuery
      .mockResolvedValueOnce({ rows: [{ result: null }] })
      .mockResolvedValueOnce({
        rows: [{ g1_invalid: 0, g1_topo_invalid: 0, g1_reason: "Valid Geometry" }],
      })
      .mockResolvedValueOnce({ rows: [{ result: "POLYGON((0 0, 1 1, 1 0, 0 0))" }] });
    const simpFallback = (await tool.handler(
      {
        operation: "SIMPLIFY",
        wkt: "SRID=3857;POLYGON((0 0, 0 1, 1 1, 1 0, 0 0))",
        tolerance: 5,
      },
      ctx,
    )) as any;
    expect(simpFallback.success).toBe(true);
    expect(simpFallback.operation).toBe("simplify");
    expect(simpFallback.result).toBe("POLYGON((0 0, 1 1, 1 0, 0 0))");

    // Direct MCP rejects string-coerced radius/simplify, while Code Mode preserves them
    const directStrNumRejected = (await tool.handler(
      {
        type: "BUFFER",
        geometry: {
          type: "Feature",
          geometry: { type: "Point", coordinates: [0, 0] },
          properties: {},
        },
        radius: "1",
        simplify: "0.1",
      },
      ctx,
    )) as any;
    expect(directStrNumRejected.success).toBe(false);
    expect(directStrNumRejected.code).toBe("VALIDATION_ERROR");

    // GeoJSON Feature object input with radius alias (Code Mode string-coerced numbers)
    adapter.executeReadQuery.mockResolvedValueOnce({
      rows: [{ result: "POLYGON((1 0, 0 -1, -1 0, 0 1, 1 0))" }],
    });
    const geojsonRes = (await tool.handler(
      {
        type: "BUFFER",
        geometry: {
          type: "Feature",
          geometry: { type: "Point", coordinates: [0, 0] },
          properties: {},
        },
        radius: "1",
        simplify: "0.1",
      },
      codeModeCtx,
    )) as any;
    expect(geojsonRes.success).toBe(true);
    expect(geojsonRes.operation).toBe("buffer");
    expect(geojsonRes.result).toContain("POLYGON");

    // Simplify operation using simplifyTolerance when distance is omitted, plus FeatureCollection unwrapping
    adapter.executeReadQuery.mockResolvedValueOnce({
      rows: [{ result: "LINESTRING(0 0, 3 0)" }],
    });
    const simpTolRes = (await tool.handler(
      {
        operation: "simplify",
        geometry1: {
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              geometry: {
                type: "LineString",
                coordinates: [[0, 0], [1, 0.1], [2, -0.1], [3, 0]],
              },
              properties: {},
            },
          ],
        },
        simplifyTolerance: 0.5,
        geometry2: null,
        srid: null,
      },
      ctx,
    )) as any;
    expect(simpTolRes.success).toBe(true);
    expect(simpTolRes.result).toBe("LINESTRING(0 0, 3 0)");
    expect(adapter.executeReadQuery).toHaveBeenLastCalledWith(
      expect.stringContaining("Simplify("),
      ['{"type":"LineString","coordinates":[[0,0],[1,0.1],[2,-0.1],[3,0]]}', 4326, 0.5],
    );

    // Extended aliases (mode, other, target, width, epsg, tolerance alongside distance) and EWKT SRID mismatch guard
    adapter.executeReadQuery.mockResolvedValueOnce({
      rows: [{ result: "POLYGON((0 0, 2 0, 2 2, 0 2, 0 0))" }],
    });
    const modeOtherRes = (await tool.handler(
      {
        mode: "difference",
        geometry: "POLYGON((0 0, 4 0, 4 4, 0 4, 0 0))",
        other: "POLYGON((2 0, 4 0, 4 4, 2 4, 2 0))",
        epsg: 3857,
      },
      ctx,
    )) as any;
    expect(modeOtherRes.success).toBe(true);
    expect(modeOtherRes.operation).toBe("difference");

    adapter.executeReadQuery.mockResolvedValueOnce({
      rows: [{ result: "POLYGON((1 0, 0 -1, -1 0, 0 1, 1 0))" }],
    });
    const bufTolAliasRes = (await tool.handler(
      {
        operation: "buffer",
        geometry1: "POINT(0 0)",
        width: 1.5,
        tolerance: 0.05,
      },
      ctx,
    )) as any;
    expect(bufTolAliasRes.success).toBe(true);
    expect(adapter.executeReadQuery).toHaveBeenLastCalledWith(
      expect.stringContaining("Simplify(Buffer("),
      ["POINT(0 0)", 4326, 1.5, 0.05],
    );

    const sridMismatchRes = (await tool.handler(
      {
        operation: "intersection",
        geometry1: "SRID=4326;POLYGON((0 0, 0 4, 4 4, 4 0, 0 0))",
        target: "SRID=3857;POLYGON((2 2, 2 6, 6 6, 6 2, 2 2))",
      },
      ctx,
    )) as any;
    expect(sridMismatchRes.success).toBe(false);
    expect(sridMismatchRes.code).toBe("VALIDATION_ERROR");
    expect(String(sridMismatchRes.error)).toContain("SRID mismatch");

    // Inherit embedded EWKT SRID when paired with plain WKT without explicit srid
    adapter.executeReadQuery.mockResolvedValueOnce({
      rows: [{ result: "POLYGON((0 0, 2 0, 2 2, 0 2, 0 0))" }],
    });
    const ewktInheritRes = (await tool.handler(
      {
        operation: "intersection",
        geometry1: "SRID=3857;POLYGON((0 0, 0 4, 4 4, 4 0, 0 0))",
        geometry2: "POLYGON((0 0, 0 2, 2 2, 2 0, 0 0))",
      },
      ctx,
    )) as any;
    expect(ewktInheritRes.success).toBe(true);
    expect(adapter.executeReadQuery).toHaveBeenLastCalledWith(
      expect.stringContaining("Intersection("),
      [
        "POLYGON((0 0, 0 4, 4 4, 4 0, 0 0))",
        3857,
        "POLYGON((0 0, 0 2, 2 2, 2 0, 0 0))",
        3857,
      ],
    );

    // Reject out-of-range EWKT SRID
    const invalidEwktSridRes = (await tool.handler(
      {
        operation: "centroid",
        geometry1: "SRID=-999;POINT(0 0)",
      },
      ctx,
    )) as any;
    expect(invalidEwktSridRes.success).toBe(false);
    expect(invalidEwktSridRes.code).toBe("VALIDATION_ERROR");
    expect(String(invalidEwktSridRes.error)).toContain("Invalid EWKT SRID");

    // Coerce BigInt, numeric-string, and -0 coordinates in GeoJSON geometry objects (Code Mode only)
    const directBigIntCoordsRejected = (await tool.handler(
      {
        operation: "centroid",
        geometry1: {
          type: "Point",
          coordinates: [10n, "-20", -0],
        },
      },
      ctx,
    )) as any;
    expect(directBigIntCoordsRejected.success).toBe(false);
    expect(directBigIntCoordsRejected.code).toBe("VALIDATION_ERROR");

    adapter.executeReadQuery.mockResolvedValueOnce({
      rows: [{ result: "POINT(10 20)" }],
    });
    const bigIntCoordsRes = (await tool.handler(
      {
        operation: "centroid",
        geometry1: {
          type: "Point",
          coordinates: [10n, "-20", -0],
        },
      },
      codeModeCtx,
    )) as any;
    expect(bigIntCoordsRes.success).toBe(true);
    expect(adapter.executeReadQuery).toHaveBeenLastCalledWith(
      expect.stringContaining("Centroid("),
      ['{"type":"Point","coordinates":[10,-20,0]}', 4326],
    );

    // 1-element Set/Array unwrapping, blank/empty-collection geometry2 coercion, case-insensitive GeoJSON type, and Code Mode leading options/placeholder
    const directSetTransRejected = (await tool.handler(
      new Set([
        {
          operation: new Set(["centroid"]),
          geometry1: [{ type: "point", coordinates: [1, 2] }],
          geometry2: "   ",
          distance: null,
          srid: new Set([4326]),
        },
      ]),
      ctx,
    )) as any;
    expect(directSetTransRejected.success).toBe(false);
    expect(directSetTransRejected.code).toBe("VALIDATION_ERROR");

    adapter.executeReadQuery.mockResolvedValueOnce({
      rows: [{ result: "POINT(1 2)" }],
    });
    const setTransRes = (await tool.handler(
      new Set([
        {
          operation: new Set(["centroid"]),
          geometry1: [{ type: "point", coordinates: [1, 2] }],
          geometry2: "   ",
          distance: null,
          srid: new Set([4326]),
        },
      ]),
      codeModeCtx,
    )) as any;
    expect(setTransRes.success).toBe(true);
    expect(setTransRes.operation).toBe("centroid");
    expect(adapter.executeReadQuery).toHaveBeenLastCalledWith(
      expect.stringContaining("Centroid("),
      ['{"type":"Point","coordinates":[1,2]}', 4326],
    );

    const blankG2BinRes = (await tool.handler(
      {
        operation: ["intersection"],
        geometry1: ["POINT(0 0)"],
        geometry2: [],
      },
      codeModeCtx,
    )) as any;
    expect(blankG2BinRes.success).toBe(false);
    expect(blankG2BinRes.code).toBe("VALIDATION_ERROR");
    expect(String(blankG2BinRes.error)).toContain("requires 'geometry2'");

    expect(
      normalizeParams(
        "spatialiteTransform",
        [{ geometry1: "POINT(1 2)" }, "centroid"],
        "geo",
      ),
    ).toEqual({
      operation: "centroid",
      geometry1: "POINT(1 2)",
    });
    expect(
      normalizeParams(
        "spatialiteTransform",
        [undefined, "centroid", "POINT(1 2)"],
        "geo",
      ),
    ).toEqual({
      operation: "centroid",
      geometry1: "POINT(1 2)",
    });
  });
});

// =============================================================================
// sqlite_spatialite_import
// =============================================================================

describe("createSpatialImportTool", () => {
  it("should import WKT geometry", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValue({
      rows: [{ valid: 1 }],
    });
    adapter.executeWriteQuery.mockResolvedValue({ rowsAffected: 1 });

    const tool = createSpatialImportTool(adapter);
    const result = (await tool.handler(
      { tableName: "places", data: "POINT(0 0)", format: "wkt", srid: 4326 },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.rowsAffected).toBe(1);
  });

  it("should import WKT with additional data", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValue({
      rows: [{ valid: 1 }],
    });
    adapter.executeWriteQuery.mockResolvedValue({ rowsAffected: 1 });

    const tool = createSpatialImportTool(adapter);
    const result = (await tool.handler(
      {
        tableName: "places",
        data: "POINT(0 0)",
        format: "wkt",
        srid: 4326,
        additionalData: { name: "Test Place", value: 42 },
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
  });

  it("should reject invalid WKT", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValue({ rows: [{ valid: null }] });
    const tool = createSpatialImportTool(adapter);
    const result = (await tool.handler(
      { tableName: "places", data: "NOT_WKT", format: "wkt", srid: 4326 },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
    expect(String(result.error)).toContain("Invalid WKT");
  });

  it("should import GeoJSON geometry", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValue({ rows: [{ valid: 1 }] });
    adapter.executeWriteQuery.mockResolvedValue({ rowsAffected: 1 });
    const tool = createSpatialImportTool(adapter);
    const result = (await tool.handler(
      {
        tableName: "places",
        data: '{"type":"Point","coordinates":[0,0]}',
        format: "geojson",
        srid: 4326,
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.rowsAffected).toBe(1);
  });

  it("should import GeoJSON with additional data", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValue({ rows: [{ valid: 1 }] });
    adapter.executeWriteQuery.mockResolvedValue({ rowsAffected: 1 });
    const tool = createSpatialImportTool(adapter);
    const result = (await tool.handler(
      {
        tableName: "places",
        data: '{"type":"Point","coordinates":[0,0]}',
        format: "geojson",
        srid: 4326,
        additionalData: { label: "Test" },
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
  });

  it("should import parsed GeoJSON objects (Point, Polygon, Feature, FeatureCollection)", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValue({ rows: [{ valid: 1 }] });
    adapter.executeWriteQuery.mockResolvedValue({ rowsAffected: 1 });
    const tool = createSpatialImportTool(adapter);

    // 1. Parsed Point object
    const ptResult = (await tool.handler(
      {
        tableName: "places",
        data: { type: "Point", coordinates: [-73.99, 40.75] },
        format: "geojson",
        srid: 4326,
      },
      ctx,
    )) as any;
    expect(ptResult.success).toBe(true);
    expect(ptResult.rowsAffected).toBe(1);

    // 2. Parsed Polygon object
    const polyResult = (await tool.handler(
      {
        tableName: "places",
        data: {
          type: "Polygon",
          coordinates: [[[-73.99, 40.75], [-73.98, 40.75], [-73.98, 40.76], [-73.99, 40.76], [-73.99, 40.75]]],
        },
        format: "geojson",
        srid: 4326,
      },
      ctx,
    )) as any;
    expect(polyResult.success).toBe(true);
    expect(polyResult.rowsAffected).toBe(1);

    // 3. Parsed Feature object
    const featResult = (await tool.handler(
      {
        tableName: "places",
        data: {
          type: "Feature",
          geometry: { type: "Point", coordinates: [-73.99, 40.75] },
          properties: { name: "Parsed Feature" },
        },
        format: "geojson",
        srid: 4326,
      },
      ctx,
    )) as any;
    expect(featResult.success).toBe(true);
    expect(featResult.rowsAffected).toBe(1);

    // 4. Parsed FeatureCollection object
    const fcResult = (await tool.handler(
      {
        tableName: "places",
        data: {
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              geometry: { type: "Point", coordinates: [-73.99, 40.75] },
              properties: { name: "Feature 1" },
            },
            {
              type: "Feature",
              geometry: { type: "Point", coordinates: [-73.98, 40.76] },
              properties: { name: "Feature 2" },
            },
          ],
        },
        format: "geojson",
        srid: 4326,
      },
      ctx,
    )) as any;
    expect(fcResult.success).toBe(true);
    expect(fcResult.rowsAffected).toBe(2);
  });

  it("should reject invalid GeoJSON", async () => {
    const tool = createSpatialImportTool(createMockAdapter());
    const result = (await tool.handler(
      { tableName: "places", data: "not json", format: "geojson", srid: 4326 },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
    expect(String(result.error)).toContain("Invalid GeoJSON");
  });

  it("should reject invalid format", async () => {
    const tool = createSpatialImportTool(createMockAdapter());
    const result = (await tool.handler(
      {
        tableName: "places",
        data: "POINT(0 0)",
        format: "invalid",
        srid: 4326,
      },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
    expect(String(result.error)).toContain("Invalid format");
  });

  it("should reject invalid table name", async () => {
    const tool = createSpatialImportTool(createMockAdapter());
    const result = (await tool.handler(
      {
        tableName: "bad table!",
        data: "POINT(0 0)",
        format: "wkt",
        srid: 4326,
      },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
  });

  it("should reject invalid column names in additionalData (GeoJSON)", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValue({ rows: [{ valid: 1 }] });
    adapter.executeWriteQuery.mockResolvedValue({ rowsAffected: 1 });
    const tool = createSpatialImportTool(adapter);
    const result = (await tool.handler(
      {
        tableName: "places",
        data: '{"type":"Point","coordinates":[0,0]}',
        format: "geojson",
        srid: 4326,
        additionalData: { "bad col!": "x" },
      },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
  });

  it("should reject invalid column names in additionalData (WKT)", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValue({ rows: [{ valid: 1 }] });
    const tool = createSpatialImportTool(adapter);
    const result = (await tool.handler(
      {
        tableName: "places",
        data: "POINT(0 0)",
        format: "wkt",
        srid: 4326,
        additionalData: { "bad col!": "x" },
      },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
  });

  it("should support parameter aliases, EWKT whitespace, case-insensitive property merge, and validate non-finite numbers and RFC 7946 Feature properties", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValue({ rows: [{ valid: 1 }] });
    adapter.executeWriteQuery.mockResolvedValue({ rowsAffected: 1 });
    const tool = createSpatialImportTool(adapter);

    // 1. Aliases + EWKT with whitespace
    const ewktRes = (await tool.handler(
      {
        table: "main.places",
        wkt: "SRID = 4326 ; POINT(1 2)",
        geomColumn: "places.geom",
        properties: { name: "Alias EWKT" },
      },
      ctx,
    )) as any;
    expect(ewktRes.success).toBe(true);
    expect(ewktRes.rowsAffected).toBe(1);

    // 2. Feature properties merged case-insensitively with additionalData
    const mergeRes = (await tool.handler(
      {
        name: '"places"',
        geojson: {
          type: "Feature",
          geometry: { type: "Point", coordinates: [1, 2] },
          properties: { name: "Override" },
        },
        additionalData: { NAME: "Base" },
      },
      ctx,
    )) as any;
    expect(mergeRes.success).toBe(true);
    expect(adapter.executeWriteQuery).toHaveBeenLastCalledWith(
      expect.stringContaining('INSERT INTO "places" ("geom", "name")'),
      ['{"type":"Point","coordinates":[1,2]}', 4326, "Override"],
    );

    // 3. Reject non-finite numbers (NaN / Infinity)
    const nanRes = (await tool.handler(
      {
        tableName: "places",
        format: "wkt",
        data: "POINT(0 0)",
        additionalData: { score: Number.NaN },
      },
      ctx,
    )) as any;
    expect(nanRes.success).toBe(false);
    expect(nanRes.code).toBe("VALIDATION_ERROR");

    // 4. Reject non-object Feature properties (array/primitive)
    const badPropsRes = (await tool.handler(
      {
        tableName: "places",
        format: "geojson",
        data: JSON.stringify({
          type: "Feature",
          geometry: { type: "Point", coordinates: [0, 0] },
          properties: [1, 2, 3],
        }),
      },
      ctx,
    )) as any;
    expect(badPropsRes.success).toBe(false);
    expect(badPropsRes.code).toBe("VALIDATION_ERROR");

    // 5. Empty FeatureCollection validates table existence
    adapter.executeReadQuery
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });
    const emptyFcMissing = (await tool.handler(
      {
        tableName: "nonexistent_tbl",
        format: "geojson",
        data: '{"type":"FeatureCollection","features":[]}',
      },
      ctx,
    )) as any;
    expect(emptyFcMissing.success).toBe(false);
    expect(emptyFcMissing.code).toBe("TABLE_NOT_FOUND");
  });

  it("should normalize 3D/4D WKT and EWKT, strip RFC 7946 foreign members, resolve dotted/leading-dot identifiers, auto-detect format, enforce BigInt bounds, and support empty FeatureCollection on temp tables", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValue({ rows: [{ valid: 1 }] });
    adapter.executeWriteQuery.mockResolvedValue({ rowsAffected: 1 });
    const tool = createSpatialImportTool(adapter);

    // 1. 3D EWKT with ISO SQL/MM Z keyword normalized for GeomFromEWKT
    const ewkt3dRes = (await tool.handler(
      {
        tableName: 'main."dot.geo_p6"',
        geometryColumn: "dot.geo_p6.my.geom",
        data: "SRID=4326;POINT Z(40 50 60)",
        additionalData: { "dot.geo_p6.label": "EWKT 3D" },
      },
      ctx,
    )) as any;
    expect(ewkt3dRes.success).toBe(true);
    expect(ewkt3dRes.rowsAffected).toBe(1);
    expect(adapter.executeWriteQuery).toHaveBeenLastCalledWith(
      expect.stringContaining('INSERT INTO "main"."dot.geo_p6" ("my.geom", "label")'),
      ["SRID=4326;POINT(40 50 60)", "EWKT 3D"],
    );

    // 2. Implicit 3D plain WKT normalized with Z keyword for GeomFromText + leading-dot table prefix stripping
    const wkt3dRes = (await tool.handler(
      {
        tableName: ".lead_geo_p6",
        geometryColumn: ".lead_geo_p6.geom",
        data: "POINT(40 50 60)",
        format: null,
        additionalData: { ".lead_geo_p6.name": "Implicit 3D" },
      },
      ctx,
    )) as any;
    expect(wkt3dRes.success).toBe(true);
    expect(adapter.executeWriteQuery).toHaveBeenLastCalledWith(
      expect.stringContaining('INSERT INTO ".lead_geo_p6" ("geom", "name")'),
      ["POINT Z(40 50 60)", 4326, "Implicit 3D"],
    );

    // 3. RFC 7946 §6.1 foreign members stripped from Geometry and nested GeometryCollection
    const foreignGeoJsonRes = (await tool.handler(
      {
        tableName: "places",
        geometryColumn: null,
        additionalData: null,
        data: JSON.stringify({
          type: "GeometryCollection",
          id: "gc-1",
          custom: "foreign",
          geometries: [
            {
              type: "Point",
              coordinates: [1, 2],
              extra: true,
            },
          ],
        }),
      },
      ctx,
    )) as any;
    expect(foreignGeoJsonRes.success).toBe(true);
    expect(adapter.executeWriteQuery).toHaveBeenLastCalledWith(
      expect.stringContaining("GeomFromGeoJSON(?)"),
      [
        JSON.stringify({
          type: "GeometryCollection",
          geometries: [{ type: "Point", coordinates: [1, 2] }],
        }),
        4326,
      ],
    );

    // 4. Out-of-range 64-bit BigInt in additionalData returns VALIDATION_ERROR
    const bigIntErrRes = (await tool.handler(
      {
        tableName: "places",
        format: "wkt",
        data: "POINT(0 0)",
        additionalData: { big: BigInt("9223372036854775808") },
      },
      ctx,
    )) as any;
    expect(bigIntErrRes.success).toBe(false);
    expect(bigIntErrRes.code).toBe("VALIDATION_ERROR");

    // 5. Empty FeatureCollection on unqualified TEMP table falls back to pragma_table_info(?, 'temp')
    adapter.executeReadQuery
      .mockResolvedValueOnce({ rows: [] }) // assertMutableTableTarget pragma_table_list(shadow)
      .mockResolvedValueOnce({ rows: [] }) // assertMutableTableTarget sqlite_master
      .mockResolvedValueOnce({ rows: [] }) // main
      .mockResolvedValueOnce({ rows: [{ name: "geom" }] }); // temp
    const emptyTempFcRes = (await tool.handler(
      {
        tableName: "temp_places",
        format: "geojson",
        data: { type: "FeatureCollection", features: [] },
      },
      ctx,
    )) as any;
    expect(emptyTempFcRes.success).toBe(true);
    expect(emptyTempFcRes.rowsAffected).toBe(0);
  });

  it("should preserve BigInt, binary views, and validate NaN/Invalid Date in parsed GeoJSON Feature properties and JSON strings", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValue({ rows: [{ valid: 1 }] });
    adapter.executeWriteQuery.mockResolvedValue({ rowsAffected: 1 });
    const tool = createSpatialImportTool(adapter);

    // 1. Parsed GeoJSON Feature with BigInt, Uint8Array, and Date in properties
    const featRes = (await tool.handler(
      {
        schema: "main",
        tableName: "places",
        col: "geom",
        epsg: 4326,
        format: "geojson",
        data: {
          type: "Feature",
          geometry: { type: "Point", coordinates: [10, 20] },
          properties: {
            big_id: BigInt("9007199254740993"),
            raw_blob: new Uint8Array([1, 2, 3]),
            created_at: new Date("2026-01-15T12:00:00.000Z"),
          },
        },
      },
      ctx,
    )) as any;
    expect(featRes.success).toBe(true);

    // Code Mode supports geo_json/geo-json/ewkt/quoted formats; Direct MCP rejects them
    const cmGeoJsonFmtRes = (await tool.handler(
      {
        tableName: "places",
        format: "geo_json",
        data: { type: "Point", coordinates: [1, 2] },
      },
      codeModeCtx,
    )) as any;
    expect(cmGeoJsonFmtRes.success).toBe(true);
    for (const gatedFmt of ['"wkt"', "ewkt", "geo_json", "geo-json"]) {
      const directFmtErr = (await tool.handler(
        {
          tableName: "places",
          format: gatedFmt,
          data: "POINT(1 2)",
        },
        ctx,
      )) as any;
      expect(directFmtErr.success).toBe(false);
      expect(directFmtErr.code).toBe("VALIDATION_ERROR");
    }

    // Re-run featRes write to verify exact bind values from line 2816
    await tool.handler(
      {
        schema: "main",
        tableName: "places",
        col: "geom",
        epsg: 4326,
        format: "geojson",
        data: {
          type: "Feature",
          geometry: { type: "Point", coordinates: [10, 20] },
          properties: {
            big_id: BigInt("9007199254740993"),
            raw_blob: new Uint8Array([1, 2, 3]),
            created_at: new Date("2026-01-15T12:00:00.000Z"),
          },
        },
      },
      ctx,
    );
    expect(adapter.executeWriteQuery).toHaveBeenLastCalledWith(
      expect.stringContaining(
        'INSERT INTO "main"."places" ("geom", "big_id", "raw_blob", "created_at")',
      ),
      [
        '{"type":"Point","coordinates":[10,20]}',
        4326,
        BigInt("9007199254740993"),
        Buffer.from([1, 2, 3]),
        "2026-01-15T12:00:00.000Z",
      ],
    );

    // 2. GeoJSON string with 64-bit integer beyond MAX_SAFE_INTEGER preserves BigInt
    const jsonBigIntRes = (await tool.handler(
      {
        tableName: "places",
        format: "geojson",
        data: '{"type":"Feature","geometry":{"type":"Point","coordinates":[1,2]},"properties":{"big_id":9007199254740993}}',
      },
      ctx,
    )) as any;
    expect(jsonBigIntRes.success).toBe(true);
    expect(adapter.executeWriteQuery).toHaveBeenLastCalledWith(
      expect.stringContaining('INSERT INTO "places" ("geom", "big_id")'),
      [
        '{"type":"Point","coordinates":[1,2]}',
        4326,
        BigInt("9007199254740993"),
      ],
    );

    // 3. Reject NaN in parsed GeoJSON Feature properties
    const nanPropRes = (await tool.handler(
      {
        tableName: "places",
        format: "geojson",
        data: {
          type: "Feature",
          geometry: { type: "Point", coordinates: [1, 2] },
          properties: { score: Number.NaN },
        },
      },
      ctx,
    )) as any;
    expect(nanPropRes.success).toBe(false);
    expect(nanPropRes.code).toBe("VALIDATION_ERROR");

    // 4. Reject Invalid Date in parsed GeoJSON Feature properties
    const badDatePropRes = (await tool.handler(
      {
        tableName: "places",
        format: "geojson",
        data: {
          type: "Feature",
          geometry: { type: "Point", coordinates: [1, 2] },
          properties: { created_at: new Date("invalid") },
        },
      },
      ctx,
    )) as any;
    expect(badDatePropRes.success).toBe(false);
    expect(badDatePropRes.code).toBe("VALIDATION_ERROR");

    // 5. Reject non-plain object (e.g. Date) passed as `data`
    const nonPlainDataRes = (await tool.handler(
      {
        tableName: "places",
        format: "geojson",
        data: new Date("2026-01-01T00:00:00Z"),
      },
      ctx,
    )) as any;
    expect(nonPlainDataRes.success).toBe(false);
    expect(nonPlainDataRes.code).toBe("VALIDATION_ERROR");
  });

  it("should handle redundant/conflicting schema+tableName qualification, nested >53-bit JSON integers, empty FeatureCollection generated columns, Map additionalData, and shifted schema/table fallback", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValue({ rows: [{ valid: 1 }] });
    adapter.executeWriteQuery.mockResolvedValue({ rowsAffected: 1 });
    const tool = createSpatialImportTool(adapter);

    // 1. Redundant schema + tableName qualification ({ schema: "aux_imp", tableName: "aux_imp.places" })
    const redundantSchemaRes = (await tool.handler(
      {
        schema: "aux_imp",
        tableName: "aux_imp.places",
        format: "wkt",
        data: "POINT(1 2)",
        additionalData: {
          name: "Redundant",
          score: -0,
        },
      },
      ctx,
    )) as any;
    expect(redundantSchemaRes.success).toBe(true);
    expect(adapter.executeWriteQuery).toHaveBeenLastCalledWith(
      expect.stringContaining('INSERT INTO "aux_imp"."places" ("geom", "name", "score")'),
      ["POINT(1 2)", 4326, "Redundant", 0],
    );

    const cmMapAdditionalRes = (await tool.handler(
      {
        schema: "aux_imp",
        tableName: "aux_imp.places",
        format: "wkt",
        data: "POINT(1 2)",
        additionalData: new Map<string, unknown>([
          ["name", "Redundant"],
          ["score", -0],
        ]),
      },
      codeModeCtx,
    )) as any;
    expect(cmMapAdditionalRes.success).toBe(true);
    const directMapErr = (await tool.handler(
      {
        schema: "aux_imp",
        tableName: "aux_imp.places",
        format: "wkt",
        data: "POINT(1 2)",
        additionalData: new Map<string, unknown>([["name", "Redundant"]]),
      },
      ctx,
    )) as any;
    expect(directMapErr.success).toBe(false);
    expect(directMapErr.code).toBe("VALIDATION_ERROR");

    // 2. Conflicting schema + tableName ({ schema: "temp", tableName: "main.places" }) wraps unquoted table under temp
    const conflictSchemaRes = (await tool.handler(
      {
        schema: "temp",
        tableName: "main.places",
        format: "wkt",
        data: "POINT(3 4)",
      },
      ctx,
    )) as any;
    expect(conflictSchemaRes.success).toBe(true);
    expect(adapter.executeWriteQuery).toHaveBeenLastCalledWith(
      expect.stringContaining('INSERT INTO "temp"."main.places" ("geom")'),
      ["POINT(3 4)", 4326],
    );

    // 3. Nested >53-bit integer in GeoJSON Feature properties serializes cleanly
    const nestedBigIntRes = (await tool.handler(
      {
        tableName: "places",
        format: "geojson",
        data: '{"type":"Feature","geometry":{"type":"Point","coordinates":[1,2]},"properties":{"meta":{"bigId":9007199254740993}}}',
      },
      ctx,
    )) as any;
    expect(nestedBigIntRes.success).toBe(true);
    expect(adapter.executeWriteQuery).toHaveBeenLastCalledWith(
      expect.stringContaining('INSERT INTO "places" ("geom", "meta")'),
      [
        '{"type":"Point","coordinates":[1,2]}',
        4326,
        '{"bigId":"9007199254740993"}',
      ],
    );

    // 4. Empty FeatureCollection with VIRTUAL/STORED generated column in additionalData throws GENERATED_COLUMN_MODIFICATION
    adapter.executeReadQuery
      .mockResolvedValueOnce({ rows: [] }) // assertMutableTableTarget pragma_table_list(shadow)
      .mockResolvedValueOnce({ rows: [] }) // assertMutableTableTarget sqlite_master
      .mockResolvedValueOnce({ rows: [{ name: "geom" }] }) // pragma_table_info
      .mockResolvedValueOnce({
        rows: [
          { name: "geom", hidden: 0 },
          { name: "gen_val", hidden: 2 },
        ],
      }); // pragma_table_xinfo
    const emptyFcGenRes = (await tool.handler(
      {
        tableName: "places",
        format: "geojson",
        data: '{"type":"FeatureCollection","features":[]}',
        additionalData: { gen_val: 10 },
      },
      ctx,
    )) as any;
    expect(emptyFcGenRes.success).toBe(false);
    expect(emptyFcGenRes.code).toBe("GENERATED_COLUMN_MODIFICATION");
    expect(emptyFcGenRes.category).toBe("validation");

    // 5. Shifted (schema, tableName) recovery gated behind Code Mode
    adapter.executeReadQuery
      .mockResolvedValueOnce({ rows: [] }) // assertMutableTableTarget pragma_table_list(shadow)
      .mockResolvedValueOnce({ rows: [] }) // assertMutableTableTarget sqlite_master
      .mockResolvedValueOnce({ rows: [{ valid: 1 }] }) // ST_IsValid
      .mockResolvedValueOnce({
        rows: [{ name: "main" }, { name: "aux_imp" }],
      }) // pragma_database_list
      .mockResolvedValueOnce({ rows: [{ name: "geom" }] }) // pragma_table_info('places', 'aux_imp')
      .mockResolvedValueOnce({ rows: [] }) // sqlite_temp_master in resolveSpatialTable
      .mockResolvedValueOnce({ rows: [] }); // sqlite_master in resolveSpatialTable
    adapter.executeWriteQuery
      .mockRejectedValueOnce(new Error("SqliteError: no such table: aux_imp"))
      .mockResolvedValueOnce({ rowsAffected: 1 });

    const shiftedRes = (await tool.handler(
      {
        tableName: "aux_imp",
        geometryColumn: "places",
        format: "wkt",
        data: "POINT(5 6)",
      },
      codeModeCtx,
    )) as any;
    expect(shiftedRes.success).toBe(true);
    expect(adapter.executeWriteQuery).toHaveBeenLastCalledWith(
      expect.stringContaining('INSERT INTO "aux_imp"."places" ("geom")'),
      ["POINT(5 6)", 4326],
    );

    // Direct MCP does not shift (schema, tableName)
    adapter.executeReadQuery
      .mockResolvedValueOnce({ rows: [] }) // assertMutableTableTarget pragma_table_list(shadow)
      .mockResolvedValueOnce({ rows: [] }) // assertMutableTableTarget sqlite_master
      .mockResolvedValueOnce({ rows: [{ valid: 1 }] });
    adapter.executeWriteQuery.mockRejectedValueOnce(
      new Error("SqliteError: no such table: aux_imp"),
    );
    const directShiftedErr = (await tool.handler(
      {
        tableName: "aux_imp",
        geometryColumn: "places",
        format: "wkt",
        data: "POINT(5 6)",
      },
      ctx,
    )) as any;
    expect(directShiftedErr.success).toBe(false);
    expect(directShiftedErr.code).toBe("TABLE_NOT_FOUND");

    // 6. Derive omitted tableName from table-qualified geometryColumn (Code Mode only) and support swapped/leading-options Code Mode positional args
    adapter.executeReadQuery.mockResolvedValue({ rows: [{ valid: 1 }] });
    adapter.executeWriteQuery.mockResolvedValue({ rowsAffected: 1 });

    const omitTblRes = (await tool.handler(
      {
        geometryColumn: "places.custom_geom",
        wkt: "POINT(7 8)",
      },
      codeModeCtx,
    )) as any;
    expect(omitTblRes.success).toBe(true);
    expect(adapter.executeWriteQuery).toHaveBeenLastCalledWith(
      expect.stringContaining('INSERT INTO "places" ("custom_geom")'),
      ["POINT(7 8)", 4326],
    );

    const directOmitTblErr = (await tool.handler(
      {
        geometryColumn: "places.custom_geom",
        wkt: "POINT(7 8)",
      },
      ctx,
    )) as any;
    expect(directOmitTblErr.success).toBe(false);
    expect(directOmitTblErr.code).toBe("VALIDATION_ERROR");

    const omitTempTblRes = (await tool.handler(
      {
        schema: "temp",
        column: "places.custom_geom",
        wkt: "POINT(9 10)",
      },
      codeModeCtx,
    )) as any;
    expect(omitTempTblRes.success).toBe(true);
    expect(adapter.executeWriteQuery).toHaveBeenLastCalledWith(
      expect.stringContaining('INSERT INTO "temp"."places" ("custom_geom")'),
      ["POINT(9 10)", 4326],
    );

    expect(
      normalizeParams(
        "spatialiteImport",
        ["wkt", "places", "POINT(1 2)", { label: "fmt_first" }],
        "geo",
      ),
    ).toEqual({
      tableName: "places",
      format: "wkt",
      data: "POINT(1 2)",
      additionalData: { label: "fmt_first" },
    });

    expect(
      normalizeParams(
        "spatialiteImport",
        ["POINT(1 2)", "places", { label: "data_first" }],
        "geo",
      ),
    ).toEqual({
      tableName: "places",
      data: "POINT(1 2)",
      additionalData: { label: "data_first" },
    });

    expect(
      normalizeParams(
        "spatialiteImport",
        [{ type: "Point", coordinates: [1, 2] }, "places", { label: "gj_first" }],
        "geo",
      ),
    ).toEqual({
      tableName: "places",
      data: { type: "Point", coordinates: [1, 2] },
      additionalData: { label: "gj_first" },
    });

    expect(
      normalizeParams(
        "spatialiteImport",
        [{ srid: 3857 }, "places", "POINT(1 2)"],
        "geo",
      ),
    ).toEqual({
      tableName: "places",
      data: "POINT(1 2)",
      srid: 3857,
    });
  });
});
