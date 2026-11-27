/**
 * SpatiaLite Tools Tests
 *
 * Tests for SQLite SpatiaLite extension tools:
 * load, create table, query, analyze, index, transform, import.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { z } from "zod";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";
import {
  GeometryTransformSchema,
  SpatialImportSchema,
  SpatialIndexSchema,
} from "../../../../src/adapters/sqlite-native/tools/spatialite/schemas.js";

describe("SpatiaLite Tools", () => {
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

  describe("sqlite_spatialite_load", () => {
    it("should attempt to load SpatiaLite extension", async () => {
      const result = (await tools.get("sqlite_spatialite_load")?.({})) as {
        success: boolean;
        message?: string;
        loaded?: boolean;
      };

      // Whether load succeeds or fails depends on SpatiaLite availability,
      // but it should always return a structured response
      expect(typeof result.success).toBe("boolean");
      if (!result.success) {
        expect(typeof (result as { error?: string }).error).toBe("string");
      }
    });

    it("should enforce strict boolean fields in Direct MCP while supporting string coercion in Code Mode", async () => {
      const r1Direct = (await tools.get("sqlite_spatialite_load")?.({
        force: "FALSE",
      })) as { success: boolean; code?: string };
      expect(r1Direct.success).toBe(false);
      expect(r1Direct.code).toBe("VALIDATION_ERROR");

      const r2Direct = (await tools.get("sqlite_spatialite_load")?.({
        reload: " true ",
      })) as { success: boolean; code?: string };
      expect(r2Direct.success).toBe(false);
      expect(r2Direct.code).toBe("VALIDATION_ERROR");

      const r3Direct = (await tools.get("sqlite_spatialite_load")?.({
        forceReload: "",
      })) as { success: boolean; code?: string };
      expect(r3Direct.success).toBe(false);
      expect(r3Direct.code).toBe("VALIDATION_ERROR");

      const r4 = (await tools.get("sqlite_spatialite_load")?.({
        forceReload: null,
      })) as { success: boolean; code?: string; error?: string };
      expect(r4.code).not.toBe("VALIDATION_ERROR");
      if (!r4.success) expect(typeof r4.error).toBe("string");

      const loadDef = adapter
        .getToolDefinitions()
        .find((t) => t.name === "sqlite_spatialite_load");
      const codeModeCtx = {
        scopes: ["read", "write", "admin"],
        isCodeMode: true,
      };
      const r1Cm = (await loadDef?.handler(
        { force: "FALSE" },
        codeModeCtx as never,
      )) as { success: boolean; code?: string; error?: string };
      expect(r1Cm.code).not.toBe("VALIDATION_ERROR");
      if (!r1Cm.success) expect(typeof r1Cm.error).toBe("string");

      const r2Cm = (await loadDef?.handler(
        { reload: " true " },
        codeModeCtx as never,
      )) as { success: boolean; code?: string; error?: string };
      expect(r2Cm.code).not.toBe("VALIDATION_ERROR");
      if (!r2Cm.success) expect(typeof r2Cm.error).toBe("string");

      const r3Cm = (await loadDef?.handler(
        { forceReload: "" },
        codeModeCtx as never,
      )) as { success: boolean; code?: string; error?: string };
      expect(r3Cm.code).not.toBe("VALIDATION_ERROR");
      if (!r3Cm.success) expect(typeof r3Cm.error).toBe("string");
    });
  });

  describe("sqlite_spatialite_create_table", () => {
    it("should handle create table request", async () => {
      const result = (await tools.get("sqlite_spatialite_create_table")?.({
        tableName: "locations",
        geometryColumn: "geom",
        geometryType: "POINT",
        srid: 4326,
      })) as {
        success: boolean;
        message?: string;
        error?: string;
      };

      // Returns structured response whether SpatiaLite is loaded or not
      expect(typeof result.success).toBe("boolean");
      if (!result.success) {
        expect(typeof result.error).toBe("string");
      }
    });

    it("should return structured error for invalid table name", async () => {
      const result = (await tools.get("sqlite_spatialite_create_table")?.({
        tableName: "invalid-name!",
        geometryColumn: "geom",
        geometryType: "POINT",
        srid: 4326,
      })) as { success: boolean; error?: string };

      expect(result.success).toBe(false);
    });

    it("should reject hex string SRID at schema boundary", async () => {
      const result = (await tools.get("sqlite_spatialite_create_table")?.({
        tableName: "locations",
        srid: "0x10ee",
      })) as { success: boolean; code?: string };

      expect(result.success).toBe(false);
      expect(result.code).toBe("VALIDATION_ERROR");
    });

    it("should support parameter aliases, extended column types, rowid reservation, GEOMETRY conflicts, view collisions, and active transactions", async () => {
      const loadRes = (await tools.get("sqlite_spatialite_load")?.({})) as {
        success: boolean;
      };
      if (!loadRes.success) return;

      // 1. Reserved rowid column rejection for geometryColumn and additionalColumns
      const rowidGeom = (await tools.get("sqlite_spatialite_create_table")?.({
        tableName: "sp_rowid_geom",
        geometryColumn: "rowid",
      })) as { success: boolean; code?: string };
      expect(rowidGeom.success).toBe(false);
      expect(rowidGeom.code).toBe("VALIDATION_ERROR");

      const rowidAdd = (await tools.get("sqlite_spatialite_create_table")?.({
        tableName: "sp_rowid_add",
        additionalColumns: [{ name: "_rowid_", type: "INTEGER" }],
      })) as { success: boolean; code?: string };
      expect(rowidAdd.success).toBe(false);
      expect(rowidAdd.code).toBe("VALIDATION_ERROR");

      // 2. Parameter aliases & extended column types (INT, FLOAT, DOUBLE, DECIMAL, CHAR, JSON)
      const aliasedRes = (await tools.get("sqlite_spatialite_create_table")?.({
        table: "sp_aliased",
        geomColumn: "shape",
        type: "GEOMETRY",
        dims: "XY",
        columns: [
          { name: "c_int", type: "INT" },
          { name: "c_float", type: "FLOAT" },
          { name: "c_dec", type: "DECIMAL(10, 2)" },
          { name: "c_json", type: "JSON" },
        ],
      })) as {
        success: boolean;
        tableName?: string;
        geometryColumn?: string;
        geometryType?: string;
        dimension?: string;
      };
      expect(aliasedRes.success).toBe(true);
      expect(aliasedRes.tableName).toBe("sp_aliased");
      expect(aliasedRes.geometryColumn).toBe("shape");
      expect(aliasedRes.geometryType).toBe("GEOMETRY");
      expect(aliasedRes.dimension).toBe("XY");

      // 3. Conflict detection when existing table has GEOMETRY type or XY dimension
      const conflictType = (await tools.get("sqlite_spatialite_create_table")?.({
        tableName: "sp_aliased",
        geometryColumn: "shape",
        geometryType: "POINT",
        dimension: "XY",
      })) as { success: boolean; code?: string };
      expect(conflictType.success).toBe(false);
      expect(conflictType.code).toBe("TABLE_ALREADY_EXISTS");

      const conflictDim = (await tools.get("sqlite_spatialite_create_table")?.({
        tableName: "sp_aliased",
        geometryColumn: "shape",
        geometryType: "GEOMETRY",
        dimension: "XYZ",
      })) as { success: boolean; code?: string };
      expect(conflictDim.success).toBe(false);
      expect(conflictDim.code).toBe("TABLE_ALREADY_EXISTS");

      // 4. View collision detection
      await adapter.executeWriteQuery("CREATE VIEW sp_view_collision AS SELECT 1 AS x");
      const viewConflict = (await tools.get("sqlite_spatialite_create_table")?.({
        tableName: "sp_view_collision",
      })) as { success: boolean; code?: string };
      expect(viewConflict.success).toBe(false);
      expect(viewConflict.code).toBe("VIEW_ALREADY_EXISTS");

      // 5. Active transaction savepoint fallback
      await tools.get("sqlite_transaction_begin")?.({});
      const inTxRes = (await tools.get("sqlite_spatialite_create_table")?.({
        tableName: "sp_in_tx",
        geometryType: "POINT",
      })) as { success: boolean; tableName?: string };
      await tools.get("sqlite_transaction_commit")?.({});
      expect(inTxRes.success).toBe(true);
      expect(inTxRes.tableName).toBe("sp_in_tx");

      // 6. Identifier normalization (whitespace, outer quotes, main. prefix, table.column, additionalColumns aliases)
      const normCreate = (await tools.get("sqlite_spatialite_create_table")?.({
        tableName: '  "sp_normalized"  ',
        geometryColumn: 'sp_normalized."geom"',
        additionalColumns: [
          { column: ' "col_jsonb" ', dataType: "JSONB" },
          { col: "col_uuid", type: "UUID" },
          { name: "col_bool", type: "BOOL" },
        ],
      })) as {
        success: boolean;
        tableName?: string;
        geometryColumn?: string;
      };
      expect(normCreate.success).toBe(true);
      expect(normCreate.tableName).toBe("sp_normalized");
      expect(normCreate.geometryColumn).toBe("geom");

      const normIdempotent = (await tools.get("sqlite_spatialite_create_table")?.({
        tableName: "main.sp_normalized",
        geometryColumn: "  geom  ",
      })) as {
        success: boolean;
        alreadyExists?: boolean;
        tableName?: string;
      };
      expect(normIdempotent.success).toBe(true);
      expect(normIdempotent.alreadyExists).toBe(true);
      expect(normIdempotent.tableName).toBe("sp_normalized");

      // 7. Temp schema shadowing guard (temp table or view with same name)
      await adapter.executeWriteQuery("CREATE TEMP VIEW sp_temp_shadow AS SELECT 1 AS a");
      const tempViewShadow = (await tools.get("sqlite_spatialite_create_table")?.({
        tableName: "sp_temp_shadow",
      })) as { success: boolean; code?: string };
      expect(tempViewShadow.success).toBe(false);
      expect(tempViewShadow.code).toBe("VIEW_ALREADY_EXISTS");

      await adapter.executeWriteQuery("CREATE TEMP TABLE sp_temp_tbl_shadow (id INTEGER)");
      const tempTblShadow = (await tools.get("sqlite_spatialite_create_table")?.({
        tableName: "sp_temp_tbl_shadow",
      })) as { success: boolean; code?: string };
      expect(tempTblShadow.success).toBe(false);
      expect(tempTblShadow.code).toBe("TABLE_ALREADY_EXISTS");

      // 8. Unrecognized SRID not in spatial_ref_sys returns VALIDATION_ERROR
      const badSrid = (await tools.get("sqlite_spatialite_create_table")?.({
        tableName: "sp_bad_srid",
        srid: 999999,
      })) as { success: boolean; code?: string; category?: string };
      expect(badSrid.success).toBe(false);
      expect(badSrid.code).toBe("VALIDATION_ERROR");
      expect(badSrid.category).toBe("validation");

      // 9. Direct MCP rejects Code Mode quoted enums/types & string/map/undocumented additionalColumns, while Code Mode supports them
      for (const directGated of [
        {
          tableName: "sp_null_defaults",
          geometryType: '"POLYGON"',
        },
        {
          tableName: "sp_null_defaults",
          dimension: "'XYZ'",
        },
        {
          tableName: "sp_null_defaults",
          additionalColumns: ["label TEXT"],
        },
        {
          tableName: "sp_null_defaults",
          additionalColumns: { label: "TEXT" },
        },
        {
          tableName: "sp_null_defaults",
          additionalColumns: [{ field: "note", colType: null }],
        },
      ]) {
        const directGatedRes = (await tools.get(
          "sqlite_spatialite_create_table",
        )?.(directGated)) as { success: boolean; code?: string };
        expect(directGatedRes.success).toBe(false);
        expect(directGatedRes.code).toBe("VALIDATION_ERROR");
      }

      const createDef = adapter
        .getToolDefinitions()
        .find((t) => t.name === "sqlite_spatialite_create_table");
      const codeModeCtx = {
        scopes: ["read", "write", "admin"],
        isCodeMode: true,
      };
      const nullDefaults = (await createDef?.handler(
        {
          tableName: "main . sp_null_defaults",
          geometryColumn: null,
          geometryType: '"POLYGON"',
          srid: null,
          dimension: "'XYZ'",
          additionalColumns: [
            "label TEXT",
            "score DECIMAL(10, 2)",
            { field: "note", colType: null },
            { columnName: "val", columnType: "DOUBLE PRECISION" },
          ],
        },
        codeModeCtx as never,
      )) as {
        success: boolean;
        tableName?: string;
        geometryColumn?: string;
        geometryType?: string;
        dimension?: string;
      };
      expect(nullDefaults.success).toBe(true);
      expect(nullDefaults.tableName).toBe("sp_null_defaults");
      expect(nullDefaults.geometryColumn).toBe("geom");
      expect(nullDefaults.geometryType).toBe("POLYGON");
      expect(nullDefaults.dimension).toBe("XYZ");

      // 3-part main.table.column idempotency + matching additionalColumns in Code Mode
      const threePartIdemp = (await createDef?.handler(
        {
          tableName: "sp_null_defaults",
          geometryColumn: "main.sp_null_defaults.geom",
          geometryType: "POLYGON",
          dimension: "XYZ",
          additionalColumns: { label: "TEXT" },
        },
        codeModeCtx as never,
      )) as { success: boolean; alreadyExists?: boolean };
      expect(threePartIdemp.success).toBe(true);
      expect(threePartIdemp.alreadyExists).toBe(true);

      // Existing table conflict when requesting missing additionalColumns
      const missingAddColConflict = (await tools.get("sqlite_spatialite_create_table")?.({
        tableName: "sp_null_defaults",
        geometryColumn: "geom",
        geometryType: "POLYGON",
        dimension: "XYZ",
        additionalColumns: [{ name: "nonexistent_extra_col", type: "TEXT" }],
      })) as { success: boolean; code?: string };
      expect(missingAddColConflict.success).toBe(false);
      expect(missingAddColConflict.code).toBe("TABLE_ALREADY_EXISTS");
    });
  });

  describe("sqlite_spatialite_query", () => {
    it("should return structured error for nonexistent table", async () => {
      const result = (await tools.get("sqlite_spatialite_query")?.({
        query: "SELECT * FROM nonexistent_table",
      })) as { success: boolean; error?: string };

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });

    it("should strip leading semicolons and enforce limit on SELECT and PRAGMA queries", async () => {
      const loadRes = (await tools.get("sqlite_spatialite_load")?.({})) as {
        success: boolean;
      };
      if (!loadRes.success) return;

      const selectRes = (await tools.get("sqlite_spatialite_query")?.({
        query: " ; ; SELECT 1 AS a UNION ALL SELECT 2 AS a",
        limit: 1,
      })) as { success: boolean; rowCount?: number; rows?: unknown[] };
      expect(selectRes.success).toBe(true);
      expect(selectRes.rowCount).toBe(1);
      expect(selectRes.rows).toHaveLength(1);

      const pragmaRes = (await tools.get("sqlite_spatialite_query")?.({
        query: "PRAGMA table_info(spatial_ref_sys)",
        limit: 2,
      })) as { success: boolean; rowCount?: number; rows?: unknown[] };
      expect(pragmaRes.success).toBe(true);
      expect(pragmaRes.rowCount).toBe(2);
      expect(pragmaRes.rows).toHaveLength(2);

      // Direct MCP rejects BigInt limit and JSON-string params, while Code Mode preserves them
      const directBigIntLimit = (await tools.get("sqlite_spatialite_query")?.({
        query: "PRAGMA table_info(spatial_ref_sys)",
        limit: 2n,
      })) as { success: boolean; code?: string };
      expect(directBigIntLimit.success).toBe(false);
      expect(directBigIntLimit.code).toBe("VALIDATION_ERROR");

      const directJsonStrParams = (await tools.get("sqlite_spatialite_query")?.({
        query:
          "SELECT AsText(MakePoint(?, ?, ?)) AS wkt, SRID(MakePoint(?, ?, ?)) AS srid",
        queryParams: "[-0.1276, 51.5072, 4326, -0.1276, 51.5072, 4326]",
      })) as { success: boolean; code?: string };
      expect(directJsonStrParams.success).toBe(false);
      expect(directJsonStrParams.code).toBe("VALIDATION_ERROR");

      const bigIntRes = (await tools.get("sqlite_spatialite_query")?.({
        query:
          "SELECT 9007199254740993 AS pos_big, -9007199254740993 AS neg_big, 42 AS safe_int",
      })) as {
        success: boolean;
        rows?: Record<string, unknown>[];
      };
      expect(bigIntRes.success).toBe(true);
      expect(bigIntRes.rows?.[0]?.["pos_big"]).toBe("9007199254740993");
      expect(bigIntRes.rows?.[0]?.["neg_big"]).toBe("-9007199254740993");
      expect(bigIntRes.rows?.[0]?.["safe_int"]).toBe(42);

      // Safe-integer JS number binding for SpatiaLite C functions (MakePoint SRID) with documented aliases
      const sridBindRes = (await tools.get("sqlite_spatialite_query")?.({
        query:
          "SELECT AsText(MakePoint(?, ?, ?)) AS wkt, SRID(MakePoint(?, ?, ?)) AS srid",
        queryParams: [-0.1276, 51.5072, 4326, -0.1276, 51.5072, 4326],
        maxResults: 5,
      })) as {
        success: boolean;
        rows?: Record<string, unknown>[];
      };
      expect(sridBindRes.success).toBe(true);
      expect(sridBindRes.rows?.[0]?.["wkt"]).toBe("POINT(-0.1276 51.5072)");
      expect(sridBindRes.rows?.[0]?.["srid"]).toBe(4326);

      const queryDef = adapter
        .getToolDefinitions()
        .find((t) => t.name === "sqlite_spatialite_query");
      const codeModeCtx = {
        scopes: ["read", "write", "admin"],
        isCodeMode: true,
      };
      const cmPragmaRes = (await queryDef?.handler(
        { query: "PRAGMA table_info(spatial_ref_sys)", limit: 2n },
        codeModeCtx as never,
      )) as { success: boolean; rowCount?: number };
      expect(cmPragmaRes.success).toBe(true);
      expect(cmPragmaRes.rowCount).toBe(2);

      const cmJsonStrParams = (await queryDef?.handler(
        {
          query:
            "SELECT AsText(MakePoint(?, ?, ?)) AS wkt, SRID(MakePoint(?, ?, ?)) AS srid",
          queryParams: "[-0.1276, 51.5072, 4326, -0.1276, 51.5072, 4326]",
          maxResults: 5,
        },
        codeModeCtx as never,
      )) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(cmJsonStrParams.success).toBe(true);
      expect(cmJsonStrParams.rows?.[0]?.["srid"]).toBe(4326);
    });
  });

  describe("sqlite_spatialite_analyze", () => {
    it("should return structured error for nonexistent table", async () => {
      const result = (await tools.get("sqlite_spatialite_analyze")?.({
        analysisType: "spatial_extent",
        sourceTable: "nonexistent_table",
        geometryColumn: "geom",
      })) as { success: boolean; error?: string };

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });

    it("should return structured error for invalid table name", async () => {
      const result = (await tools.get("sqlite_spatialite_analyze")?.({
        analysisType: "spatial_extent",
        sourceTable: "invalid-name!",
        geometryColumn: "geom",
      })) as { success: boolean; error?: string };

      expect(result.success).toBe(false);
    });

    it("should strip raw dotted table qualifier from geometryColumn even when dotted table does not exist", async () => {
      const loadRes = (await tools.get("sqlite_spatialite_load")?.({})) as {
        success: boolean;
      };
      if (!loadRes.success) return;

      const resUnquoted = (await tools.get("sqlite_spatialite_analyze")?.({
        analysisType: "distance_matrix",
        sourceTable: "nonexistent.dotted",
        geometryColumn: "nonexistent.dotted.my.geom",
      })) as { success: boolean; code?: string };
      expect(resUnquoted.success).toBe(false);
      expect(resUnquoted.code).not.toBe("VALIDATION_ERROR");

      const resQuoted = (await tools.get("sqlite_spatialite_analyze")?.({
        analysisType: "distance_matrix",
        sourceTable: "nonexistent.dotted",
        geometryColumn: '"nonexistent.dotted"."my.geom"',
      })) as { success: boolean; code?: string };
      expect(resQuoted.success).toBe(false);
      expect(resQuoted.code).not.toBe("VALIDATION_ERROR");

      // Test virtual generated geometry column on WITHOUT ROWID table, geometry-only PK, shadowed rowid, and 64-bit PKs
      await adapter.executeWriteQuery(`
        CREATE TABLE sp_wor_virtual (
          pk INTEGER PRIMARY KEY,
          geom BLOB GENERATED ALWAYS AS (MakePoint(pk, pk, 4326)) VIRTUAL
        ) WITHOUT ROWID
      `);
      await adapter.executeWriteQuery(
        "INSERT INTO sp_wor_virtual (pk) VALUES (9007199254740993), (9007199254740995)",
      );
      const resWorVirt = (await tools.get("sqlite_spatialite_analyze")?.({
        analysisType: "nearest_neighbor",
        sourceTable: "sp_wor_virtual",
        schema: "main",
        limit: 5,
      })) as {
        success: boolean;
        analysisType?: string;
        results?: Record<string, unknown>[];
      };
      expect(resWorVirt.success).toBe(true);
      expect(resWorVirt.analysisType).toBe("nearest_neighbor");
      expect(resWorVirt.results?.[0]?.["source_id"]).toBe("9007199254740993");
      expect(resWorVirt.results?.[0]?.["target_id"]).toBe("9007199254740995");

      await adapter.executeWriteQuery(`
        CREATE TABLE sp_geom_pk (
          geom BLOB PRIMARY KEY
        ) WITHOUT ROWID
      `);
      await adapter.executeWriteQuery(
        "INSERT INTO sp_geom_pk (geom) VALUES (MakePoint(0, 0, 4326)), (MakePoint(3, 4, 4326))",
      );
      const resGeomPk = (await tools.get("sqlite_spatialite_analyze")?.({
        analysisType: "nearest_neighbor",
        sourceTable: "sp_geom_pk",
        geometryColumn: "geom",
      })) as {
        success: boolean;
        results?: Record<string, unknown>[];
      };
      expect(resGeomPk.success).toBe(true);
      expect(resGeomPk.results?.[0]?.["source_id"]).toBe("POINT(0 0)");

      await adapter.executeWriteQuery(`
        CREATE TABLE sp_shadow_rowid (
          id INTEGER PRIMARY KEY,
          rowid TEXT,
          geom BLOB
        )
      `);
      await adapter.executeWriteQuery(
        "INSERT INTO sp_shadow_rowid (id, rowid, geom) VALUES (10, NULL, MakePoint(0, 0, 4326)), (20, NULL, MakePoint(3, 4, 4326))",
      );
      const resShadow = (await tools.get("sqlite_spatialite_analyze")?.({
        analysisType: "nearest_neighbor",
        sourceTable: "sp_shadow_rowid",
        geometryColumn: "geom",
      })) as {
        success: boolean;
        rowCount?: number;
        results?: Record<string, unknown>[];
      };
      expect(resShadow.success).toBe(true);
      expect(resShadow.rowCount).toBe(2);
      expect(resShadow.results?.[0]?.["source_id"]).toBe(10);

      // Direct MCP rejects Code Mode quote/hyphen/space normalization, BigInt limit, and table.column/3-arg shorthands
      const directQuotedHyphen = (await tools.get("sqlite_spatialite_analyze")?.({
        analysisType: '"nearest-neighbor"',
        sourceTable: "sp_wor_virtual",
        schema: "main",
      })) as { success: boolean; code?: string };
      expect(directQuotedHyphen.success).toBe(false);
      expect(directQuotedHyphen.code).toBe("VALIDATION_ERROR");

      const directSpacedType = (await tools.get("sqlite_spatialite_analyze")?.({
        analysisType: "nearest neighbor",
        sourceTable: "sp_geom_pk",
        geometryColumn: "geom",
      })) as { success: boolean; code?: string };
      expect(directSpacedType.success).toBe(false);
      expect(directSpacedType.code).toBe("VALIDATION_ERROR");

      const directBigIntLimit = (await tools.get("sqlite_spatialite_analyze")?.({
        analysisType: "nearest_neighbor",
        sourceTable: "sp_wor_virtual",
        limit: 5n,
      })) as { success: boolean; code?: string };
      expect(directBigIntLimit.success).toBe(false);
      expect(directBigIntLimit.code).toBe("VALIDATION_ERROR");

      const directShorthand = (await tools.get("sqlite_spatialite_analyze")?.({
        analysisType: "spatial_extent",
        sourceTable: "main.sp_shadow_rowid.geom",
      })) as { success: boolean; code?: string };
      expect(directShorthand.success).toBe(false);
      expect(directShorthand.code).toBe("VALIDATION_ERROR");

      const directPositionalCol = (await tools.get("sqlite_spatialite_analyze")?.({
        analysisType: "nearest_neighbor",
        sourceTable: "sp_shadow_rowid",
        targetTable: "geom",
      })) as { success: boolean; code?: string };
      expect(directPositionalCol.success).toBe(false);
      expect(directPositionalCol.code).toBe("TABLE_NOT_FOUND");

      // Code Mode retains quote/hyphen/space coercions, BigInt limit, 3-part table.column shorthands, and 3-arg positional column fallback
      const analyzeDef = adapter
        .getToolDefinitions()
        .find((t) => t.name === "sqlite_spatialite_analyze");
      const codeModeCtx = {
        scopes: ["read", "write", "admin"],
        isCodeMode: true,
      };
      const cmWorVirt = (await analyzeDef?.handler(
        {
          analysisType: '"nearest-neighbor"',
          sourceTable: "sp_wor_virtual",
          schema: "main",
          limit: 5n,
        },
        codeModeCtx as never,
      )) as {
        success: boolean;
        analysisType?: string;
        results?: Record<string, unknown>[];
      };
      expect(cmWorVirt.success).toBe(true);
      expect(cmWorVirt.analysisType).toBe("nearest_neighbor");

      const cmGeomPk = (await analyzeDef?.handler(
        {
          analysisType: "nearest neighbor",
          sourceTable: "sp_geom_pk",
          geometryColumn: "geom",
        },
        codeModeCtx as never,
      )) as { success: boolean };
      expect(cmGeomPk.success).toBe(true);

      const resShorthand = (await analyzeDef?.handler(
        {
          analysisType: "spatial_extent",
          sourceTable: "main.sp_shadow_rowid.geom",
        },
        codeModeCtx as never,
      )) as {
        success: boolean;
        results?: Record<string, unknown>[];
      };
      expect(resShorthand.success).toBe(true);
      expect(resShorthand.results?.[0]?.["feature_count"]).toBe(2);

      const resPositionalCol = (await analyzeDef?.handler(
        {
          analysisType: "nearest_neighbor",
          sourceTable: "sp_shadow_rowid",
          targetTable: "geom",
        },
        codeModeCtx as never,
      )) as {
        success: boolean;
        rowCount?: number;
      };
      expect(resPositionalCol.success).toBe(true);
      expect(resPositionalCol.rowCount).toBe(2);
    });
  });

  describe("sqlite_spatialite_index", () => {
    it("should return structured error for nonexistent table", async () => {
      const result = (await tools.get("sqlite_spatialite_index")?.({
        tableName: "nonexistent_table",
        geometryColumn: "geom",
        action: "create",
      })) as { success: boolean; error?: string };

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });

    it("should return structured error for invalid table name", async () => {
      const result = (await tools.get("sqlite_spatialite_index")?.({
        tableName: "invalid-name!",
        geometryColumn: "geom",
        action: "create",
      })) as { success: boolean; error?: string };

      expect(result.success).toBe(false);
    });

    it("should support 3-part main.table.column and outer-quoted qualified identifiers", async () => {
      const loadRes = (await tools.get("sqlite_spatialite_load")?.({})) as {
        success: boolean;
      };
      if (!loadRes.success) return;

      await tools.get("sqlite_spatialite_create_table")?.({
        tableName: "idx_qual_tbl",
        geometryColumn: "geom",
        geometryType: "POINT",
      });

      const r1 = (await tools.get("sqlite_spatialite_index")?.({
        tableName: '"main.idx_qual_tbl"',
        geometryColumn: '"main.idx_qual_tbl.geom"',
        action: "create",
      })) as { success: boolean; indexed?: boolean };
      expect(r1.success).toBe(true);
      expect(r1.indexed).toBe(true);

      const r2 = (await tools.get("sqlite_spatialite_index")?.({
        tableName: '"main"."idx_qual_tbl"',
        geometryColumn: '"main"."idx_qual_tbl"."geom"',
        action: "check",
      })) as { success: boolean; indexed?: boolean };
      expect(r2.success).toBe(true);
      expect(r2.indexed).toBe(true);

      const r3 = (await tools.get("sqlite_spatialite_index")?.({
        tableName: "idx_qual_tbl",
        geometryColumn: '"idx_qual_tbl.geom"',
        action: "drop",
      })) as { success: boolean; indexed?: boolean };
      expect(r3.success).toBe(true);
      expect(r3.indexed).toBe(false);

      // Direct MCP rejects table.column shorthands inside tableName, while Code Mode preserves them
      const r4Direct = (await tools.get("sqlite_spatialite_index")?.({
        tableName: '"idx_qual_tbl.nonexistent_col"',
        action: "check",
      })) as { success: boolean; code?: string };
      expect(r4Direct.success).toBe(false);
      expect(r4Direct.code).toBe("VALIDATION_ERROR");

      const r5Direct = (await tools.get("sqlite_spatialite_index")?.({
        tableName: "nonexistent_idx_tbl.geom",
        action: "check",
      })) as { success: boolean; code?: string };
      expect(r5Direct.success).toBe(false);
      expect(r5Direct.code).toBe("VALIDATION_ERROR");

      const indexDef = adapter
        .getToolDefinitions()
        .find((t) => t.name === "sqlite_spatialite_index");
      const codeModeCtx = {
        scopes: ["read", "write", "admin"],
        isCodeMode: true,
      };

      // Code Mode outer-quoted shorthand with nonexistent column on existing table returns COLUMN_NOT_FOUND
      const r4 = (await indexDef?.handler(
        {
          tableName: '"idx_qual_tbl.nonexistent_col"',
          action: "check",
        },
        codeModeCtx as never,
      )) as { success: boolean; code?: string };
      expect(r4.success).toBe(false);
      expect(r4.code).toBe("COLUMN_NOT_FOUND");

      // Code Mode unregistered table.column shorthand on nonexistent table returns TABLE_NOT_FOUND
      const r5 = (await indexDef?.handler(
        {
          tableName: "nonexistent_idx_tbl.geom",
          action: "check",
        },
        codeModeCtx as never,
      )) as { success: boolean; code?: string };
      expect(r5.success).toBe(false);
      expect(r5.code).toBe("TABLE_NOT_FOUND");
    });

    it("should preserve omitted geometryColumn and strict alias schema fields across MCP SDK pre-parse", async () => {
      const jsonSchema = z.toJSONSchema(SpatialIndexSchema, { io: "input" });
      expect(jsonSchema.type).toBe("object");
      expect(jsonSchema.required).toBeUndefined();
      expect(jsonSchema.additionalProperties).toBe(false);

      const loadRes = (await tools.get("sqlite_spatialite_load")?.({})) as {
        success: boolean;
      };
      if (!loadRes.success) return;

      await tools.get("sqlite_spatialite_create_table")?.({
        tableName: "idx_custom_col",
        geometryColumn: "boundary",
        geometryType: "POLYGON",
      });

      const preParsedShorthand = SpatialIndexSchema.parse({
        tableName: "idx_custom_col.boundary",
        action: "check",
      });
      expect(preParsedShorthand.geometryColumn).toBeUndefined();

      // Direct MCP rejects table.column shorthand in tableName; Code Mode accepts it
      const directShorthandRes = (await tools.get("sqlite_spatialite_index")?.(
        preParsedShorthand,
      )) as { success: boolean; code?: string };
      expect(directShorthandRes.success).toBe(false);
      expect(directShorthandRes.code).toBe("VALIDATION_ERROR");

      const indexDef = adapter
        .getToolDefinitions()
        .find((t) => t.name === "sqlite_spatialite_index");
      const checkRes = (await indexDef?.handler(
        preParsedShorthand,
        { scopes: ["read", "write", "admin"], isCodeMode: true } as never,
      )) as { success: boolean; indexed?: boolean };
      expect(checkRes.success).toBe(true);
      expect(checkRes.indexed).toBe(false);

      // Direct MCP auto-detects omitted geometryColumn when tableName is clean
      const directAutoDetect = (await tools.get("sqlite_spatialite_index")?.({
        tableName: "idx_custom_col",
        action: "check",
      })) as { success: boolean; indexed?: boolean };
      expect(directAutoDetect.success).toBe(true);
      expect(directAutoDetect.indexed).toBe(false);

      const preParsedTempSchema = SpatialIndexSchema.parse({
        tableName: "idx_custom_col",
        geometryColumn: "boundary",
        schema: "temp",
      });
      const schemaErrRes = (await tools.get("sqlite_spatialite_index")?.(
        preParsedTempSchema,
      )) as { success: boolean; code?: string };
      expect(schemaErrRes.success).toBe(false);
      expect(schemaErrRes.code).toBe("VALIDATION_ERROR");
    });
  });

  describe("sqlite_spatialite_transform", () => {
    it("should return structured error for invalid geometry", async () => {
      const result = (await tools.get("sqlite_spatialite_transform")?.({
        operation: "centroid",
        geometry1: "INVALID_GEOMETRY",
      })) as { success: boolean; error?: string };

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });

    it("should support GeoJSON foreign members and implicit 3D/4D WKT and EWKT geometries", async () => {
      const loadRes = (await tools.get("sqlite_spatialite_load")?.({})) as {
        success: boolean;
      };
      if (!loadRes.success) return;

      const geojsonForeign = (await tools.get("sqlite_spatialite_transform")?.({
        operation: "buffer",
        geometry1: {
          type: "Point",
          coordinates: [-73.99, 40.75],
          id: "pt-1",
          title: "Midtown",
        },
        distance: 0.01,
      })) as { success: boolean; result?: string };
      expect(geojsonForeign.success).toBe(true);
      expect(geojsonForeign.result).toContain("POLYGON");

      const wkt3d = (await tools.get("sqlite_spatialite_transform")?.({
        operation: "envelope",
        geometry1: "POLYGON((0 0 10, 0 2 10, 2 2 10, 2 0 10, 0 0 10))",
      })) as { success: boolean; result?: string };
      expect(wkt3d.success).toBe(true);
      expect(wkt3d.result).toContain("POLYGON");

      const ewkt3d = (await tools.get("sqlite_spatialite_transform")?.({
        operation: "buffer",
        geometry1: "SRID=4326;POINT(1 2 3)",
        distance: 1,
      })) as { success: boolean; result?: string };
      expect(ewkt3d.success).toBe(true);
      expect(ewkt3d.result).toContain("POLYGON");
    });

    it("should emit full MCP JSON Schema properties and preserve EWKT SRID and simplifyTolerance across MCP SDK pre-parse", async () => {
      expect(GeometryTransformSchema._zod.def.type).toBe("object");
      const jsonSchema = z.toJSONSchema(GeometryTransformSchema, {
        io: "input",
      });
      expect(jsonSchema.type).toBe("object");
      expect(jsonSchema.required).toBeUndefined();
      expect(jsonSchema.additionalProperties).toBe(false);
      expect(
        jsonSchema.properties !== undefined &&
          "operation" in jsonSchema.properties &&
          "geometry1" in jsonSchema.properties &&
          "geometry2" in jsonSchema.properties &&
          "distance" in jsonSchema.properties &&
          "srid" in jsonSchema.properties &&
          "simplifyTolerance" in jsonSchema.properties,
      ).toBe(true);

      const loadRes = (await tools.get("sqlite_spatialite_load")?.({})) as {
        success: boolean;
      };
      if (!loadRes.success) return;

      const preParsedMismatch = GeometryTransformSchema.parse({
        operation: "intersection",
        geometry1: "SRID=3857;POLYGON((0 0, 0 10, 10 10, 10 0, 0 0))",
        geometry2: "SRID=27700;POLYGON((0 0, 0 10, 10 10, 10 0, 0 0))",
      });
      expect(preParsedMismatch.srid).toBeUndefined();
      const sridMismatch = (await tools.get("sqlite_spatialite_transform")?.(
        preParsedMismatch,
      )) as { success: boolean; code?: string; error?: string };
      expect(sridMismatch.success).toBe(false);
      expect(sridMismatch.code).toBe("VALIDATION_ERROR");
      expect(sridMismatch.error).toContain("SRID mismatch");

      const preParsedSimplify = GeometryTransformSchema.parse({
        operation: "simplify",
        geometry1: "LINESTRING(0 0, 1 0.1, 2 0)",
        simplifyTolerance: 0.5,
      });
      expect(preParsedSimplify.distance).toBeUndefined();
      const simplifyRes = (await tools.get("sqlite_spatialite_transform")?.(
        preParsedSimplify,
      )) as { success: boolean; result?: string };
      expect(simplifyRes.success).toBe(true);
      expect(simplifyRes.result).toBe("LINESTRING(0 0, 2 0)");

      const preParsedToleranceAlias = GeometryTransformSchema.parse({
        operation: "simplify",
        geometry1: "LINESTRING(0 0, 1 0.1, 2 0)",
        tolerance: 0.5,
      });
      const toleranceAliasRes = (await tools.get(
        "sqlite_spatialite_transform",
      )?.(preParsedToleranceAlias)) as { success: boolean; result?: string };
      expect(toleranceAliasRes.success).toBe(true);
      expect(toleranceAliasRes.result).toBe("LINESTRING(0 0, 2 0)");
    });
  });

  describe("sqlite_spatialite_import", () => {
    it("should return structured error for nonexistent table", async () => {
      const result = (await tools.get("sqlite_spatialite_import")?.({
        tableName: "nonexistent_spatial_table",
        format: "wkt",
        data: "POINT(0 0)",
      })) as { success: boolean; error?: string };

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });

    it("should return structured error for invalid WKT", async () => {
      // First need a table to import into — the WKT validation should fail
      // before reaching the insert, so the table doesn't need to exist
      // for this specific test path
      const result = (await tools.get("sqlite_spatialite_import")?.({
        tableName: "nonexistent_spatial_table",
        format: "wkt",
        data: "INVALID_WKT_DATA",
      })) as { success: boolean; error?: string };

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });

    it("should return TABLE_NOT_FOUND for empty FeatureCollection on nonexistent dotted table and support 3D/M GeometryCollection WKT/EWKT", async () => {
      const loadRes = (await tools.get("sqlite_spatialite_load")?.({})) as {
        success: boolean;
      };
      if (!loadRes.success) return;

      const emptyFcMissing = (await tools.get("sqlite_spatialite_import")?.({
        tableName: "dot.no_such_tbl",
        format: "geojson",
        data: { type: "FeatureCollection", features: [] },
      })) as { success: boolean; code?: string; error?: string };
      expect(emptyFcMissing.success).toBe(false);
      expect(emptyFcMissing.code).toBe("TABLE_NOT_FOUND");
      expect(emptyFcMissing.error).toContain("dot.no_such_tbl");

      await tools.get("sqlite_spatialite_create_table")?.({
        tableName: "imp_gc_3d",
        geometryColumn: "geom",
        geometryType: "GEOMETRY",
        srid: 4326,
        dimension: "XYZM",
      });

      const gc3d = (await tools.get("sqlite_spatialite_import")?.({
        tableName: "imp_gc_3d",
        format: "wkt",
        data: "GEOMETRYCOLLECTION(POINT(1 2 3), LINESTRING(0 0 1, 1 1 2))",
      })) as { success: boolean; rowsAffected?: number };
      expect(gc3d.success).toBe(true);
      expect(gc3d.rowsAffected).toBe(1);

      const gcM = (await tools.get("sqlite_spatialite_import")?.({
        tableName: "imp_gc_3d",
        format: "wkt",
        data: "SRID=4326;GEOMETRYCOLLECTION(POINT M(1 2 5))",
      })) as { success: boolean; rowsAffected?: number };
      expect(gcM.success).toBe(true);
      expect(gcM.rowsAffected).toBe(1);
    });

    it("should support blank geometryColumn, JSON-string additionalData, 1-element Array/Set data with omitted format, and dotted geometryColumn shorthands", async () => {
      const loadRes = (await tools.get("sqlite_spatialite_load")?.({})) as {
        success: boolean;
      };
      if (!loadRes.success) return;

      await tools.get("sqlite_spatialite_create_table")?.({
        tableName: "imp_coerce_tbl",
        geometryColumn: "geom",
        geometryType: "GEOMETRY",
        srid: 4326,
        additionalColumns: [
          { name: "label", type: "TEXT" },
          { name: "big_id", type: "INTEGER" },
        ],
      });

      const importDef = adapter
        .getToolDefinitions()
        .find((t) => t.name === "sqlite_spatialite_import");
      const codeModeCtx = { scopes: ["read", "write", "admin"], isCodeMode: true };

      // 1. Code Mode: blank geometryColumn defaults to "geom" & JSON-string additionalData with 64-bit BigInt
      const rBlankAndJson = (await importDef?.handler(
        {
          tableName: ["imp_coerce_tbl"],
          geometryColumn: "",
          format: ["wkt"],
          data: "POINT(1 2)",
          additionalData: '{"label": "from_json", "big_id": 9007199254740993}',
        },
        codeModeCtx as never,
      )) as { success: boolean; rowsAffected?: number };
      expect(rBlankAndJson.success).toBe(true);
      expect(rBlankAndJson.rowsAffected).toBe(1);

      // 2. Code Mode: 1-element Array/Set data with omitted format auto-infers WKT
      const rArrData = (await importDef?.handler(
        {
          tableName: new Set(["imp_coerce_tbl"]),
          data: ["POINT(3 4)"],
          additionalData: "",
        },
        codeModeCtx as never,
      )) as { success: boolean; rowsAffected?: number };
      expect(rArrData.success).toBe(true);
      expect(rArrData.rowsAffected).toBe(1);

      // 3. Code Mode: omitted tableName with quoted dotted table + dotted geometryColumn shorthand
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.imp_tbl" (id INTEGER PRIMARY KEY AUTOINCREMENT, "my.geom" BLOB, label TEXT)',
      );
      const rDotShorthand = (await importDef?.handler(
        {
          geometryColumn: '"dot.imp_tbl"."my.geom"',
          data: "POINT(5 6)",
          additionalData: { label: "dotted_shorthand" },
        },
        codeModeCtx as never,
      )) as { success: boolean; rowsAffected?: number };
      expect(rDotShorthand.success).toBe(true);
      expect(rDotShorthand.rowsAffected).toBe(1);

      // Direct MCP rejects Code Mode containers, blank geometryColumn/additionalData, and omitted tableName
      for (const directGated of [
        {
          tableName: ["imp_coerce_tbl"],
          format: "wkt",
          data: "POINT(1 2)",
        },
        {
          tableName: "imp_coerce_tbl",
          geometryColumn: "",
          format: "wkt",
          data: "POINT(1 2)",
        },
        {
          tableName: "imp_coerce_tbl",
          format: "wkt",
          data: "POINT(1 2)",
          additionalData: "",
        },
        {
          geometryColumn: '"dot.imp_tbl"."my.geom"',
          data: "POINT(5 6)",
        },
      ]) {
        const errRes = (await tools.get("sqlite_spatialite_import")?.(
          directGated,
        )) as { success: boolean; code?: string };
        expect(errRes.success).toBe(false);
        expect(errRes.code).toBe("VALIDATION_ERROR");
      }

      // 4. Code Mode positional normalization: leading options with tableName, 5-arg attached schema + custom_geom, and Set<Map>
      const mockImportHandler = vi.fn().mockResolvedValue({ success: true });
      const api = createSqliteApi([
        {
          name: "sqlite_spatialite_import",
          description: "Import geometry",
          group: "geo",
          handler: mockImportHandler,
        },
      ]);

      await api.geo.spatialiteImport(
        { tableName: "imp_coerce_tbl", srid: 4326 },
        "wkt",
        "POINT(7 8)",
      );
      expect(mockImportHandler).toHaveBeenLastCalledWith(
        {
          tableName: "imp_coerce_tbl",
          format: "wkt",
          data: "POINT(7 8)",
          srid: 4326,
        },
        expect.any(Object),
      );

      await api.geo.spatialiteImport(
        "att_geo6",
        "places_custom",
        "wkt",
        "POINT(1 2)",
        "custom_geom",
      );
      expect(mockImportHandler).toHaveBeenLastCalledWith(
        {
          tableName: "att_geo6.places_custom",
          format: "wkt",
          data: "POINT(1 2)",
          geometryColumn: "custom_geom",
        },
        expect.any(Object),
      );

      await api.geo.spatialiteImport(
        new Set([
          new Map<string, unknown>([
            ["tableName", "imp_coerce_tbl"],
            ["format", "wkt"],
            ["data", "POINT(9 10)"],
          ]),
        ]),
      );
      expect(mockImportHandler).toHaveBeenLastCalledWith(
        {
          tableName: "imp_coerce_tbl",
          format: "wkt",
          data: "POINT(9 10)",
        },
        expect.any(Object),
      );
    });

    it("should expose string|object GeoJSON data in MCP JSON Schema and preserve omitted geometryColumn and raw GeoJSON object properties across MCP SDK pre-parse", async () => {
      expect(SpatialImportSchema._zod.def.type).toBe("object");
      const jsonSchema = z.toJSONSchema(SpatialImportSchema, {
        io: "input",
      });
      expect(jsonSchema.type).toBe("object");
      expect(jsonSchema.required).toBeUndefined();
      expect(jsonSchema.additionalProperties).toBe(false);
      expect(
        jsonSchema.properties !== undefined &&
          "tableName" in jsonSchema.properties &&
          "format" in jsonSchema.properties &&
          "data" in jsonSchema.properties &&
          "geometryColumn" in jsonSchema.properties &&
          "srid" in jsonSchema.properties &&
          "additionalData" in jsonSchema.properties,
      ).toBe(true);
      const dataProp = jsonSchema.properties?.["data"];
      expect(
        typeof dataProp === "object" &&
          dataProp !== null &&
          "anyOf" in dataProp &&
          Array.isArray(dataProp.anyOf) &&
          dataProp.anyOf.length === 2,
      ).toBe(true);

      const loadRes = (await tools.get("sqlite_spatialite_load")?.({})) as {
        success: boolean;
      };
      if (!loadRes.success) return;

      // Create a table literally named `geom` in `main` to verify that calling
      // `tableName: "main"` with omitted `geometryColumn` does NOT shift into `main.geom`.
      await tools.get("sqlite_spatialite_create_table")?.({
        tableName: "geom",
        geometryColumn: "geom",
        geometryType: "POINT",
        srid: 4326,
      });

      const preParsedMain = SpatialImportSchema.parse({
        tableName: "main",
        format: "wkt",
        data: "POINT(-73.99 40.75)",
      });
      expect(preParsedMain.geometryColumn).toBeUndefined();
      expect(preParsedMain.srid).toBeUndefined();

      const mainErr = (await tools.get("sqlite_spatialite_import")?.(
        preParsedMain,
      )) as { success: boolean; code?: string; error?: string };
      expect(mainErr.success).toBe(false);
      expect(mainErr.code).toBe("TABLE_NOT_FOUND");
      expect(mainErr.error).toContain("Table 'main' not found");

      const geomCount = await adapter.executeReadQuery(
        'SELECT COUNT(*) AS cnt FROM "geom"',
      );
      expect(geomCount.rows?.[0]?.["cnt"]).toBe(0);

      const preParsedTempEmptyFc = SpatialImportSchema.parse({
        tableName: "temp",
        format: "geojson",
        data: '{"type":"FeatureCollection","features":[]}',
      });
      const tempErr = (await tools.get("sqlite_spatialite_import")?.(
        preParsedTempEmptyFc,
      )) as { success: boolean; code?: string; error?: string };
      expect(tempErr.success).toBe(false);
      expect(tempErr.code).toBe("TABLE_NOT_FOUND");
      expect(tempErr.error).toContain("Table 'temp' not found");

      // Custom geometryColumn table + `<table>.<column>` shorthand with omitted geometryColumn
      await tools.get("sqlite_spatialite_create_table")?.({
        tableName: "imp_sdk_zones",
        geometryColumn: "boundary",
        geometryType: "POINT",
        srid: 4326,
        additionalColumns: [
          { name: "raw_blob", type: "BLOB" },
          { name: "score", type: "REAL" },
        ],
      });

      const preParsedShorthand = SpatialImportSchema.parse({
        tableName: "imp_sdk_zones.boundary",
        format: "wkt",
        data: "POINT(-73.99 40.75)",
      });
      // Direct MCP does not split table.column shorthand in tableName; Code Mode does
      const directShorthandErr = (await tools.get("sqlite_spatialite_import")?.(
        preParsedShorthand,
      )) as { success: boolean; code?: string };
      expect(directShorthandErr.success).toBe(false);
      expect(directShorthandErr.code).toBe("TABLE_NOT_FOUND");

      const importDef = adapter
        .getToolDefinitions()
        .find((t) => t.name === "sqlite_spatialite_import");
      const shorthandRes = (await importDef?.handler(
        preParsedShorthand,
        { scopes: ["read", "write", "admin"], isCodeMode: true } as never,
      )) as { success: boolean; rowsAffected?: number };
      expect(shorthandRes.success).toBe(true);
      expect(shorthandRes.rowsAffected).toBe(1);

      // Parsed GeoJSON Feature object preserves Uint8Array and NaN validation across SDK pre-parse
      const preParsedFeature = SpatialImportSchema.parse({
        tableName: "imp_sdk_zones",
        geometryColumn: "boundary",
        format: "geojson",
        data: {
          type: "Feature",
          geometry: { type: "Point", coordinates: [-73.98, 40.76] },
          properties: {
            raw_blob: new Uint8Array([10, 20, 30]),
            score: 9.5,
          },
        },
      });
      const featRes = (await tools.get("sqlite_spatialite_import")?.(
        preParsedFeature,
      )) as { success: boolean; rowsAffected?: number };
      expect(featRes.success).toBe(true);
      expect(featRes.rowsAffected).toBe(1);

      const blobRow = await adapter.executeReadQuery(
        "SELECT typeof(raw_blob) AS t, length(raw_blob) AS len FROM imp_sdk_zones WHERE score = 9.5",
      );
      expect(blobRow.rows?.[0]?.["t"]).toBe("blob");
      expect(blobRow.rows?.[0]?.["len"]).toBe(3);

      const preParsedNanFeature = SpatialImportSchema.parse({
        tableName: "imp_sdk_zones",
        geometryColumn: "boundary",
        format: "geojson",
        data: {
          type: "Feature",
          geometry: { type: "Point", coordinates: [-73.98, 40.76] },
          properties: { score: Number.NaN },
        },
      });
      const nanRes = (await tools.get("sqlite_spatialite_import")?.(
        preParsedNanFeature,
      )) as { success: boolean; code?: string };
      expect(nanRes.success).toBe(false);
      expect(nanRes.code).toBe("VALIDATION_ERROR");
    });
  });
});

