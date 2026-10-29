/**
 * Edge-Case & Code Mode Positional Tests for statsOutliers and statsRegression
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";
import { StatsOutliersOutputSchema } from "../../../../src/adapters/sqlite/schemas/stats.js";

describe("Statistics Outliers & Regression Edge Cases", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    await adapter.executeWriteQuery(`
      CREATE TABLE measurements (
        id INTEGER PRIMARY KEY,
        temperature REAL,
        humidity REAL,
        pressure REAL
      )
    `);

    await adapter.executeWriteQuery(`
      INSERT INTO measurements (id, temperature, humidity, pressure) VALUES
      (1, 10.0, 20.0, 1000.0),
      (2, 12.0, 24.0, 1001.0),
      (3, 14.0, 28.0, 1002.0),
      (4, 16.0, 32.0, 1003.0),
      (5, 18.0, 36.0, 1004.0),
      (6, 20.0, 40.0, 1005.0),
      (7, 22.0, 44.0, 1006.0),
      (8, 24.0, 48.0, 1007.0),
      (9, 26.0, 52.0, 1008.0),
      (10, 28.0, 56.0, 5000.0)
    `);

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

  it("preserves 64-bit integer rowid outside MAX_SAFE_INTEGER as string in statsOutliers", async () => {
    await adapter.executeWriteQuery(
      "CREATE TABLE big_rowid (id INTEGER PRIMARY KEY, val REAL)",
    );
    await adapter.executeWriteQuery(`
      INSERT INTO big_rowid (id, val) VALUES
      (1, 10), (2, 11), (3, 10), (4, 12), (5, 11),
      (6, 10), (7, 11), (8, 10), (9, 12),
      (9007199254740999, 1000)
    `);

    const res = (await tools.get("sqlite_stats_outliers")?.({
      table: "big_rowid",
      column: "val",
      method: "iqr",
    })) as {
      success: boolean;
      outlierCount: number;
      outliers: { value: number; rowid?: number | string }[];
    };

    expect(res.success).toBe(true);
    expect(res.outlierCount).toBe(1);
    expect(res.outliers).toEqual([
      { value: 1000, rowid: "9007199254740999" },
    ]);
    expect(StatsOutliersOutputSchema.safeParse(res).success).toBe(true);
  });

  it("validates outer-quoted literal table-prefixed numeric columns in statsRegression", async () => {
    await adapter.executeWriteQuery(
      'CREATE TABLE "t" ("c" TEXT, "t.c" REAL, "y" REAL)',
    );
    await adapter.executeWriteQuery(`
      INSERT INTO "t" ("c", "t.c", "y") VALUES
      ('a', 1.0, 2.0),
      ('b', 2.0, 4.0),
      ('c', 3.0, 6.0),
      ('d', 4.0, 8.0)
    `);

    const res = (await tools.get("sqlite_stats_regression")?.({
      table: "t",
      xColumn: '"t.c"',
      yColumn: "y",
    })) as {
      success: boolean;
      rSquared: number;
      coefficients: { intercept: number; linear?: number };
    };

    expect(res.success).toBe(true);
    expect(res.rSquared).toBeCloseTo(1, 4);
    expect(res.coefficients.linear).toBeCloseTo(2, 4);
  });

  it("supports Set and quoted CSV columns in statsRegression handler and Code Mode API", async () => {
    const api = createSqliteApi(adapter.getToolDefinitions(), {
      timestamp: new Date(),
      requestId: "test-req",
    });
    const bindings = api.createSandboxBindings();
    const statsApi = bindings["stats"] as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;

    const setObjRes = (await statsApi["statsRegression"]?.({
      table: "measurements",
      columns: new Set(["temperature", "humidity"]),
    })) as { success: boolean; rSquared: number };
    expect(setObjRes.success).toBe(true);
    expect(setObjRes.rSquared).toBeCloseTo(1, 4);

    const setPosRes = (await statsApi["statsRegression"]?.(
      "measurements",
      new Set(["temperature", "humidity"]),
      2,
    )) as { success: boolean; type: string; rSquared: number };
    expect(setPosRes.success).toBe(true);
    expect(setPosRes.type).toBe("polynomial_2");
    expect(setPosRes.rSquared).toBeCloseTo(1, 4);

    const quotedCsvObjRes = (await statsApi["statsRegression"]?.({
      table: "measurements",
      columns: '"temperature", "humidity"',
    })) as { success: boolean; rSquared: number };
    expect(quotedCsvObjRes.success).toBe(true);
    expect(quotedCsvObjRes.rSquared).toBeCloseTo(1, 4);

    const quotedCsvPosRes = (await statsApi["statsRegression"]?.(
      "measurements",
      '"temperature", "humidity"',
      2,
    )) as { success: boolean; type: string; rSquared: number };
    expect(quotedCsvPosRes.success).toBe(true);
    expect(quotedCsvPosRes.type).toBe("polynomial_2");
    expect(quotedCsvPosRes.rSquared).toBeCloseTo(1, 4);
  });

  it("supports string degree with 2-column tuple/CSV in Code Mode positional statsRegression", async () => {
    const api = createSqliteApi(adapter.getToolDefinitions(), {
      timestamp: new Date(),
      requestId: "test-req",
    });
    const bindings = api.createSandboxBindings();
    const statsApi = bindings["stats"] as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;

    const cubicCsvRes = (await statsApi["regress"]?.(
      "measurements",
      "temperature, humidity",
      "cubic",
      "temperature > 12",
    )) as { success: boolean; type: string; sampleSize: number };
    expect(cubicCsvRes.success).toBe(true);
    expect(cubicCsvRes.type).toBe("polynomial_3");
    expect(cubicCsvRes.sampleSize).toBe(8);

    const quadArrRes = (await statsApi["regression"]?.(
      "measurements",
      ["temperature", "humidity"],
      "quadratic",
    )) as { success: boolean; type: string };
    expect(quadArrRes.success).toBe(true);
    expect(quadArrRes.type).toBe("polynomial_2");
  });

  it("handles trailing option objects and custom schema prefixes in Code Mode positional statsOutliers and statsRegression", async () => {
    const api = createSqliteApi(adapter.getToolDefinitions(), {
      timestamp: new Date(),
      requestId: "test-req",
    });
    const bindings = api.createSandboxBindings();
    const statsApi = bindings["stats"] as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;

    const orderOptRes = (await statsApi["statsRegression"]?.(
      "measurements",
      "temperature",
      "humidity",
      { order: 2 },
    )) as { success: boolean; type: string };
    expect(orderOptRes.success).toBe(true);
    expect(orderOptRes.type).toBe("polynomial_2");

    const polyDegOptRes = (await statsApi["statsRegression"]?.(
      "measurements",
      "temperature",
      "humidity",
      { polynomialDegree: 3 },
    )) as { success: boolean; type: string };
    expect(polyDegOptRes.success).toBe(true);
    expect(polyDegOptRes.type).toBe("polynomial_3");

    const typeOptRes = (await statsApi["statsRegression"]?.(
      "measurements",
      "temperature",
      "humidity",
      { type: "quadratic" },
    )) as { success: boolean; type: string };
    expect(typeOptRes.success).toBe(true);
    expect(typeOptRes.type).toBe("polynomial_2");

    const limitOptRes = (await statsApi["statsOutliers"]?.(
      "measurements",
      "pressure",
      "iqr",
      1.5,
      5,
      { limit: 10 },
    )) as { success: boolean; outlierCount: number };
    expect(limitOptRes.success).toBe(true);
    expect(limitOptRes.outlierCount).toBe(1);

    await adapter.executeWriteQuery(
      "CREATE TEMP TABLE temp_meas AS SELECT * FROM measurements",
    );
    const tempOutliersRes = (await statsApi["statsOutliers"]?.(
      "temp",
      "temp_meas",
      "pressure",
    )) as { success: boolean; outlierCount: number };
    expect(tempOutliersRes.success).toBe(true);
    expect(tempOutliersRes.outlierCount).toBe(1);
  });

  it("supports compound views with SQLite NUM column type in statsOutliers and statsRegression", async () => {
    await adapter.executeWriteQuery(`
      CREATE VIEW v_compound_num AS
      SELECT 1 AS id, 10.0 AS x, 20 AS y
      UNION ALL SELECT 2, 11, 22.0
      UNION ALL SELECT 3, 12.0, 24
      UNION ALL SELECT 4, 13, 26.0
      UNION ALL SELECT 5, 14.0, 28
      UNION ALL SELECT 6, 15, 30.0
      UNION ALL SELECT 7, 16.0, 32
      UNION ALL SELECT 8, 17, 34.0
      UNION ALL SELECT 9, 18.0, 36
      UNION ALL SELECT 10, 100.0, 200
    `);

    const outRes = (await tools.get("sqlite_stats_outliers")?.({
      table: "v_compound_num",
      column: "x",
      method: "iqr",
    })) as { success: boolean; outlierCount: number };
    expect(outRes.success).toBe(true);
    expect(outRes.outlierCount).toBe(1);

    const regRes = (await tools.get("sqlite_stats_regression")?.({
      table: "v_compound_num",
      xColumn: "x",
      yColumn: "y",
    })) as {
      success: boolean;
      rSquared: number;
      coefficients: { linear?: number };
    };
    expect(regRes.success).toBe(true);
    expect(regRes.rSquared).toBeCloseTo(1, 4);
    expect(regRes.coefficients.linear).toBeCloseTo(2, 4);
  });

  it("handles mixed REAL and 64-bit INTEGER values near 2^53 without false constant or singular errors", async () => {
    await adapter.executeWriteQuery(
      "CREATE TABLE mix_int64_real (id INTEGER PRIMARY KEY, x NUMERIC, y NUMERIC)",
    );
    await adapter.executeWriteQuery(`
      INSERT INTO mix_int64_real (id, x, y) VALUES
      (1, 9007199254740992.0, 10.0),
      (2, 9007199254740992.0, 10.0),
      (3, 9007199254740992.0, 10.0),
      (4, 9007199254740992.0, 10.0),
      (5, 9007199254740992.0, 10.0),
      (6, 9007199254740992.0, 10.0),
      (7, 9007199254740992.0, 10.0),
      (8, 9007199254740992.0, 10.0),
      (9, 9007199254740992.0, 10.0),
      (10, 9007199254740993, 20.0)
    `);

    const outRes = (await tools.get("sqlite_stats_outliers")?.({
      table: "mix_int64_real",
      column: "x",
      method: "iqr",
    })) as {
      success: boolean;
      outlierCount: number;
      stats: { stdDev?: number };
    };
    expect(outRes.success).toBe(true);
    expect(outRes.outlierCount).toBe(1);
    const outResZ = (await tools.get("sqlite_stats_outliers")?.({
      table: "mix_int64_real",
      column: "x",
      method: "zscore",
      threshold: 2.0,
    })) as {
      success: boolean;
      outlierCount: number;
      stats: { stdDev?: number };
    };
    expect(outResZ.success).toBe(true);
    expect(outResZ.outlierCount).toBe(1);
    expect(outResZ.stats.stdDev).toBeGreaterThan(0);

    const regRes = (await tools.get("sqlite_stats_regression")?.({
      table: "mix_int64_real",
      xColumn: "x",
      yColumn: "y",
    })) as {
      success: boolean;
      rSquared: number;
      coefficients: { linear?: number };
    };
    expect(regRes.success).toBe(true);
    expect(regRes.rSquared).toBeCloseTo(1, 4);
    expect(regRes.coefficients.linear).toBeCloseTo(10, 4);
  });

  it("supports quoted method/degree, dotted table.column, and swapped (table, schema) in Code Mode", async () => {
    const api = createSqliteApi(adapter.getToolDefinitions(), {
      timestamp: new Date(),
      requestId: "test-req",
    });
    const bindings = api.createSandboxBindings();
    const statsApi = bindings["stats"] as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;

    const outDotted1 = (await statsApi["statsOutliers"]?.(
      "measurements.pressure",
    )) as { success: boolean; outlierCount: number };
    expect(outDotted1.success).toBe(true);
    expect(outDotted1.outlierCount).toBe(1);

    const outDotted2 = (await statsApi["statsOutliers"]?.(
      "measurements.pressure",
      '"zscore"',
      2.0,
    )) as { success: boolean; method: string; outlierCount: number };
    expect(outDotted2.success).toBe(true);
    expect(outDotted2.method).toBe("zscore");
    expect(outDotted2.outlierCount).toBe(1);

    const outSchemaDotted = (await statsApi["statsOutliers"]?.(
      "main",
      "measurements.pressure",
    )) as { success: boolean; outlierCount: number };
    expect(outSchemaDotted.success).toBe(true);
    expect(outSchemaDotted.outlierCount).toBe(1);

    const outSwappedSchema = (await statsApi["statsOutliers"]?.(
      "measurements",
      "main",
      "pressure",
    )) as { success: boolean; outlierCount: number };
    expect(outSwappedSchema.success).toBe(true);
    expect(outSwappedSchema.outlierCount).toBe(1);

    const regDotted = (await statsApi["statsRegression"]?.(
      "measurements.temperature",
      "humidity",
      '"quadratic"',
    )) as {
      success: boolean;
      type: string;
      rSquared: number;
      equation: string;
    };
    expect(regDotted.success).toBe(true);
    expect(regDotted.type).toBe("polynomial_2");
    expect(regDotted.rSquared).toBeCloseTo(1, 4);
    expect(regDotted.equation).not.toContain("- 0.0000");
    expect(regDotted.equation).not.toContain("-0.0000");

    const regSwappedSchema = (await statsApi["statsRegression"]?.(
      "measurements",
      "main",
      "temperature",
      "humidity",
    )) as { success: boolean; rSquared: number };
    expect(regSwappedSchema.success).toBe(true);
    expect(regSwappedSchema.rSquared).toBeCloseTo(1, 4);
  });

  it("falls back to unshadowed INTEGER PRIMARY KEY when rowid, _rowid_, and oid are shadowed", async () => {
    await adapter.executeWriteQuery(`
      CREATE TABLE all_rowid_shadowed (
        pk INTEGER PRIMARY KEY,
        rowid TEXT,
        _rowid_ TEXT,
        oid TEXT,
        val REAL
      )
    `);
    await adapter.executeWriteQuery(`
      INSERT INTO all_rowid_shadowed (pk, rowid, _rowid_, oid, val) VALUES
      (101, 'a', 'b', 'c', 10),
      (102, 'a', 'b', 'c', 11),
      (103, 'a', 'b', 'c', 10),
      (104, 'a', 'b', 'c', 12),
      (105, 'a', 'b', 'c', 11),
      (106, 'a', 'b', 'c', 10),
      (107, 'a', 'b', 'c', 11),
      (108, 'a', 'b', 'c', 10),
      (109, 'a', 'b', 'c', 12),
      (999, 'x', 'y', 'z', 1000)
    `);

    const res = (await tools.get("sqlite_stats_outliers")?.({
      table: "all_rowid_shadowed",
      column: "val",
      method: "iqr",
    })) as {
      success: boolean;
      outlierCount: number;
      outliers: { value: number; rowid?: number | string }[];
    };
    expect(res.success).toBe(true);
    expect(res.outlierCount).toBe(1);
    expect(res.outliers).toEqual([{ value: 1000, rowid: 999 }]);
  });
});
