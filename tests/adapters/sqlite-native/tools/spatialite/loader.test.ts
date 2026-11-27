import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { createSpatialImportTool } from "../../../../../src/adapters/sqlite-native/tools/spatialite/import.js";
import { tryLoadSpatialite } from "../../../../../src/adapters/sqlite-native/tools/spatialite/loader.js";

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
});
