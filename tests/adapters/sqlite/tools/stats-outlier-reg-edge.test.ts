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
});
