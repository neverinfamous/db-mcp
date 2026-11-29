import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { createSpatialImportTool } from "../../../../../src/adapters/sqlite-native/tools/spatialite/import.js";
import {
  isSpatialiteLoaded,
  tryLoadSpatialite,
} from "../../../../../src/adapters/sqlite-native/tools/spatialite/loader.js";
import { createSpatialQueryTool } from "../../../../../src/adapters/sqlite-native/tools/spatialite/query.js";
import { createSpatialAnalysisTool } from "../../../../../src/adapters/sqlite-native/tools/spatialite/analysis.js";
import { createGeometryTransformTool } from "../../../../../src/adapters/sqlite-native/tools/spatialite/transform.js";

describe("SpatiaLite Loader", () => {
  const originalEnv = process.env;
  const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');

  beforeEach(() => {
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = originalEnv;
    if (originalPlatform) {
      Object.defineProperty(process, 'platform', originalPlatform);
    }
  });

  it("should fail if database is not connected", () => {
    const mockAdapter = {
      getDatabase: () => null,
    } as any;

    const result = tryLoadSpatialite(mockAdapter);
    expect(result.success).toBe(false);
    expect(result.error).toBe("Database not connected");
  });

  it("should handle win32 dll load path correctly when SPATIALITE_PATH is set", () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    process.env["SPATIALITE_PATH"] = "C:/test/path/mod_spatialite.dll";

    const mockDb = {
      loadExtension: vi.fn().mockImplementation(() => { throw new Error("Mock fail"); }),
      exec: vi.fn(),
    };
    const mockAdapter = {
      getDatabase: () => mockDb,
    } as any;

    const result = tryLoadSpatialite(mockAdapter);
    
    // It should catch the require error for win32_dll.node, fail to loadExtension, and ultimately return false
    expect(result.success).toBe(false);
    expect(result.error).toContain("SpatiaLite extension not found");
  });

  it("blocks sqlite_spatialite_import on virtual-table shadow and SpatiaLite system tables", async () => {
    const adapter = new NativeSqliteAdapter();
    await adapter.connect({ type: "sqlite", filePath: ":memory:" });
    try {
      const db = adapter.getDatabase();
      if (db === null) {
        throw new Error("Expected connected native database");
      }
      db.function("spatialite_version", () => "5.1.0");
      await adapter.executeWriteQuery("CREATE TABLE geometry_columns (f_table_name TEXT)");
      await adapter.executeWriteQuery("CREATE TABLE spatial_ref_sys (srid INTEGER PRIMARY KEY, auth_name TEXT)");
      await adapter.executeWriteQuery("CREATE VIRTUAL TABLE spt_fts USING fts5(body)");

      const tool = createSpatialImportTool(adapter);
      const ctx = { scopes: ["read", "write", "admin"] } as never;

      const shadowRes = (await tool.handler(
        {
          tableName: "spt_fts_data",
          format: "wkt",
          data: "POINT(0 0)",
          geometryColumn: "block",
        },
        ctx,
      )) as { success: boolean; code?: string };
      expect(shadowRes.success).toBe(false);
      expect(shadowRes.code).toBe("SHADOW_TABLE_PROTECTED");

      const systemRes = (await tool.handler(
        {
          tableName: "spatial_ref_sys",
          format: "wkt",
          data: "POINT(0 0)",
          geometryColumn: "auth_name",
        },
        ctx,
      )) as { success: boolean; code?: string };
      expect(systemRes.success).toBe(false);
      expect(systemRes.code).toBe("SYSTEM_TABLE_PROTECTED");
    } finally {
      await adapter.disconnect();
    }
  });

  it("keeps isSpatialiteLoaded read-only and fails closed on unloaded read-scoped SpatiaLite tools (H2)", async () => {
    const execCalls: string[] = [];
    const loadExtensionSpy = vi.fn();
    const pragmaSpy = vi.fn();
    const mockDb = {
      exec: vi.fn((sql: string) => {
        execCalls.push(sql);
      }),
      loadExtension: loadExtensionSpy,
      pragma: pragmaSpy,
      prepare: vi.fn().mockReturnValue({ get: () => undefined }),
    };
    const mockLoadedAdapter = {
      getDatabase: () => mockDb,
      isNativeBackend: () => true,
    } as never;

    expect(isSpatialiteLoaded(mockLoadedAdapter)).toBe(true);
    expect(execCalls).toEqual(["SELECT spatialite_version()"]);
    expect(pragmaSpy).not.toHaveBeenCalled();

    const unloadedDb = {
      exec: vi.fn(() => {
        throw new Error("no such function: spatialite_version");
      }),
      loadExtension: loadExtensionSpy,
      pragma: pragmaSpy,
    };
    const unloadedAdapter = {
      getDatabase: () => unloadedDb,
      isNativeBackend: () => true,
    } as never;

    const ctx = { timestamp: new Date(), requestId: "h2-test" };
    for (const [tool, params] of [
      [createSpatialQueryTool(unloadedAdapter), { query: "SELECT 1" }],
      [
        createSpatialAnalysisTool(unloadedAdapter),
        { analysisType: "spatial_extent", sourceTable: "pts" },
      ],
      [
        createGeometryTransformTool(unloadedAdapter),
        { operation: "centroid", geometry1: "POINT(0 0)" },
      ],
    ] as const) {
      const res = (await tool.handler(params, ctx)) as Record<string, unknown>;
      expect(res["success"]).toBe(false);
      expect(res["code"]).toBe("EXTENSION_MISSING");
    }
    expect(loadExtensionSpy).not.toHaveBeenCalled();
    expect(pragmaSpy).not.toHaveBeenCalled();
  });
});
