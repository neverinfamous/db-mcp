/**
 * Hypothesis Testing Tool Unit Tests
 *
 * Tests ttest_one, ttest_two, and chi_square test types via mock adapter.
 * Mocks must match the exact SQL patterns used by:
 *   - validateTableExists (queries sqlite_master)
 *   - validateColumnExists (queries pragma_table_info)
 *   - validateNumericColumn (calls adapter.describeTable)
 *   - the stats queries themselves (AVG, COUNT, GROUP BY)
 */

import { describe, it, expect, vi } from "vitest";
import { createHypothesisTool } from "../../../../../src/adapters/sqlite/tools/stats/inference/hypothesis.js";

// =============================================================================
// Helpers
// =============================================================================

function createMockAdapter(columns: Array<{ name: string; type: string }>) {
  const adapter = {
    executeReadQuery: vi.fn(),
    executeQuery: vi.fn(),
    describeTable: vi.fn().mockResolvedValue({
      name: "test",
      columns,
    }),
  } as any;
  adapter.executeQuery = adapter.executeReadQuery;

  adapter.executeReadQuery.mockImplementation(
    (sql: string, params?: unknown[]) => {
      // Table existence check (validateTableExists)
      if (sql.includes("pragma_table_list")) {
        return Promise.resolve({ rows: [{ schema: "main", name: "test" }] });
      }
      // Column existence check (validateColumnExists / validateColumnsExist → pragma_table_info)
      if (sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        // If query does not filter by name (e.g. validateColumnsExist), return all columns
        if (!sql.includes("WHERE") && !sql.includes("where")) {
          return Promise.resolve({ rows: columns.map((c) => ({ name: c.name })) });
        }
        // With param binding in WHERE LOWER(name) = LOWER(?), the column name is the last parameter
        const requestedCol =
          (params && params.length > 0 ? (params[params.length - 1] as string) : undefined) ??
          // Fallback: extract from SQL if not using params
          /name\s*=\s*'([^']+)'/i.exec(sql)?.[1];
        
        if (!requestedCol) {
          // Return all columns if no specific column is requested
          return Promise.resolve({ rows: columns.map((c) => ({ name: c.name })) });
        }
        
        const found = columns.find((c) => c.name === requestedCol);
        return Promise.resolve({ rows: found ? [{ name: found.name }] : [] });
      }
      return Promise.resolve({ rows: [] });
    },
  );

  return adapter;
}

const ctx = { timestamp: new Date(), requestId: "test" };

// =============================================================================
// Tool Metadata
// =============================================================================

describe("createHypothesisTool", () => {
  it("should return correct tool metadata", () => {
    const adapter = createMockAdapter([]);
    const tool = createHypothesisTool(adapter);

    expect(tool.name).toBe("sqlite_stats_hypothesis");
    expect(tool.group).toBe("stats");
    expect(tool.inputSchema).toBeDefined();
    expect(tool.outputSchema).toBeDefined();
  });
});

// =============================================================================
// Validation
// =============================================================================

describe("hypothesis handler - validation", () => {
  it("should reject invalid testType", async () => {
    const adapter = createMockAdapter([{ name: "value", type: "REAL" }]);
    const tool = createHypothesisTool(adapter);

    const result = (await tool.handler(
      { table: "test", column: "value", testType: "invalid_test" },
      ctx,
    )) as Record<string, unknown>;

    expect(result.success).toBe(false);
    expect(String(result.error)).toContain("testType");
  });
});

// =============================================================================
// One-sample t-test
// =============================================================================

describe("hypothesis handler - ttest_one", () => {
  it("should perform one-sample t-test", async () => {
    const adapter = createMockAdapter([{ name: "value", type: "REAL" }]);

    // Override to also handle the stats query
    const originalImpl = adapter.executeReadQuery.getMockImplementation()!;
    adapter.executeReadQuery.mockImplementation(
      (sql: string, params?: unknown[]) => {
        if (sql.includes("AVG") && sql.includes("COUNT")) {
          return Promise.resolve({
            rows: [{ n: 30, mean: 5.2, sum_sq_diff: 72.5 }],
          });
        }
        return originalImpl(sql, params);
      },
    );

    const tool = createHypothesisTool(adapter);
    const result = (await tool.handler(
      {
        table: "test",
        column: "value",
        testType: "ttest_one",
        expectedMean: 5.0,
      },
      ctx,
    )) as Record<string, unknown>;

    if (!result.success) console.error("ttest_one fail:", result.error);
    expect(result.success).toBe(true);
    expect(result.testType).toBe("ttest_one");
    expect(result.statistic).toBeDefined();
    expect(result.pValue).toBeDefined();
    expect(result.degreesOfFreedom).toBe(29);
    expect(typeof result.significant).toBe("boolean");
    expect(result.details).toBeDefined();
  });

  it("should reject insufficient sample size", async () => {
    const adapter = createMockAdapter([{ name: "value", type: "REAL" }]);
    const originalImpl = adapter.executeReadQuery.getMockImplementation()!;
    adapter.executeReadQuery.mockImplementation(
      (sql: string, params?: unknown[]) => {
        if (sql.includes("AVG")) {
          return Promise.resolve({ rows: [{ n: 1, mean: 5, variance: 0 }] });
        }
        return originalImpl(sql, params);
      },
    );

    const tool = createHypothesisTool(adapter);
    const result = (await tool.handler(
      { table: "test", column: "value", testType: "ttest_one" },
      ctx,
    )) as Record<string, unknown>;

    expect(result.success).toBe(false);
    expect(String(result.error)).toContain("Insufficient");
  });

  it("should handle empty conditions array without SQL syntax error", async () => {
    const adapter = createMockAdapter([{ name: "value", type: "REAL" }]);
    const originalImpl = adapter.executeReadQuery.getMockImplementation()!;
    adapter.executeReadQuery.mockImplementation(
      (sql: string, params?: unknown[]) => {
        if (sql.includes("AVG") && sql.includes("COUNT")) {
          // Verify no dangling 'AND ' before closing paren or end of query
          expect(sql).not.toMatch(/AND\s*\)/);
          expect(sql).not.toMatch(/AND\s*$/);
          return Promise.resolve({
            rows: [{ n: 30, mean: 5.2, sum_sq_diff: 72.5 }],
          });
        }
        return originalImpl(sql, params);
      },
    );

    const tool = createHypothesisTool(adapter);
    const result = (await tool.handler(
      {
        table: "test",
        column: "value",
        testType: "ttest_one",
        expectedMean: 5.0,
        conditions: [],
      },
      ctx,
    )) as Record<string, unknown>;

    expect(result.success).toBe(true);
  });
});

// =============================================================================
// Two-sample t-test
// =============================================================================

describe("hypothesis handler - ttest_two", () => {
  it("should perform two-sample t-test", async () => {
    const adapter = createMockAdapter([
      { name: "value", type: "REAL" },
      { name: "value2", type: "REAL" },
    ]);
    const originalImpl = adapter.executeReadQuery.getMockImplementation()!;
    adapter.executeReadQuery.mockImplementation(
      (sql: string, params?: unknown[]) => {
        if (sql.includes("n1")) {
          return Promise.resolve({
            rows: [
              { n1: 30, mean1: 5.2, sum_sq_diff1: 72.5, n2: 30, mean2: 4.8, sum_sq_diff2: 89.9 },
            ],
          });
        }
        return originalImpl(sql, params);
      },
    );

    const tool = createHypothesisTool(adapter);
    const result = (await tool.handler(
      {
        table: "test",
        column: "value",
        column2: "value2",
        testType: "ttest_two",
      },
      ctx,
    )) as Record<string, unknown>;

    expect(result.success).toBe(true);
    expect(result.testType).toBe("ttest_two");
    expect(result.statistic).toBeDefined();
    expect(result.pValue).toBeDefined();
    expect(result.details).toBeDefined();
  });

  it("should reject missing column2", async () => {
    const adapter = createMockAdapter([{ name: "value", type: "REAL" }]);
    const tool = createHypothesisTool(adapter);

    const result = (await tool.handler(
      { table: "test", column: "value", testType: "ttest_two" },
      ctx,
    )) as Record<string, unknown>;

    expect(result.success).toBe(false);
    expect(String(result.error)).toContain("column2");
  });

  it("should reject insufficient sample for ttest_two", async () => {
    const adapter = createMockAdapter([
      { name: "value", type: "REAL" },
      { name: "value2", type: "REAL" },
    ]);
    const originalImpl = adapter.executeReadQuery.getMockImplementation()!;
    adapter.executeReadQuery.mockImplementation(
      (sql: string, params?: unknown[]) => {
        if (sql.includes("n1")) {
          return Promise.resolve({
            rows: [{ n1: 1, mean1: 5, var1: 0, n2: 1, mean2: 4, var2: 0 }],
          });
        }
        return originalImpl(sql, params);
      },
    );

    const tool = createHypothesisTool(adapter);
    const result = (await tool.handler(
      {
        table: "test",
        column: "value",
        column2: "value2",
        testType: "ttest_two",
      },
      ctx,
    )) as Record<string, unknown>;

    expect(result.success).toBe(false);
    expect(String(result.error)).toContain("Insufficient");
  });

  it("should reject non-numeric column2", async () => {
    const adapter = createMockAdapter([
      { name: "value", type: "REAL" },
      { name: "textCol", type: "TEXT" },
    ]);
    const tool = createHypothesisTool(adapter);

    const result = (await tool.handler(
      {
        table: "test",
        column: "value",
        column2: "textCol",
        testType: "ttest_two",
      },
      ctx,
    )) as Record<string, unknown>;

    expect(result.success).toBe(false);
    expect(String(result.error)).toContain("not numeric");
  });
});

// =============================================================================
// Chi-square test
// =============================================================================

describe("hypothesis handler - chi_square", () => {
  it("should perform chi-square test", async () => {
    const adapter = createMockAdapter([
      { name: "category", type: "TEXT" },
      { name: "group", type: "TEXT" },
    ]);
    const originalImpl = adapter.executeReadQuery.getMockImplementation()!;
    adapter.executeReadQuery.mockImplementation(
      (sql: string, params?: unknown[]) => {
        if (sql.includes("GROUP BY")) {
          return Promise.resolve({
            rows: [
              { col1: "A", col2: "X", observed: 10 },
              { col1: "A", col2: "Y", observed: 20 },
              { col1: "B", col2: "X", observed: 15 },
              { col1: "B", col2: "Y", observed: 5 },
            ],
          });
        }
        return originalImpl(sql, params);
      },
    );

    const tool = createHypothesisTool(adapter);
    const result = (await tool.handler(
      {
        table: "test",
        column: "category",
        groupColumn: "group",
        testType: "chi_square",
      },
      ctx,
    )) as Record<string, unknown>;

    expect(result.success).toBe(true);
    expect(result.testType).toBe("chi_square");
    expect(result.statistic).toBeDefined();
    expect(result.degreesOfFreedom).toBe(1); // (2-1) * (2-1)
    expect(result.details).toBeDefined();
  });

  it("should reject missing groupColumn", async () => {
    const adapter = createMockAdapter([{ name: "category", type: "TEXT" }]);
    const tool = createHypothesisTool(adapter);

    const result = (await tool.handler(
      { table: "test", column: "category", testType: "chi_square" },
      ctx,
    )) as Record<string, unknown>;

    expect(result.success).toBe(false);
    expect(String(result.error)).toContain("groupColumn");
  });

  it("should reject insufficient categories", async () => {
    const adapter = createMockAdapter([
      { name: "category", type: "TEXT" },
      { name: "group", type: "TEXT" },
    ]);
    const originalImpl = adapter.executeReadQuery.getMockImplementation()!;
    adapter.executeReadQuery.mockImplementation(
      (sql: string, params?: unknown[]) => {
        if (sql.includes("GROUP BY")) {
          return Promise.resolve({
            rows: [{ col1: "A", col2: "X", observed: 10 }],
          });
        }
        return originalImpl(sql, params);
      },
    );

    const tool = createHypothesisTool(adapter);
    const result = (await tool.handler(
      {
        table: "test",
        column: "category",
        groupColumn: "group",
        testType: "chi_square",
      },
      ctx,
    )) as Record<string, unknown>;

    expect(result.success).toBe(false);
    expect(String(result.error)).toContain("Insufficient categories");
  });

  it("should reject empty results (zero categories)", async () => {
    const adapter = createMockAdapter([
      { name: "category", type: "TEXT" },
      { name: "group", type: "TEXT" },
    ]);
    const originalImpl = adapter.executeReadQuery.getMockImplementation()!;
    adapter.executeReadQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes("GROUP BY")) return Promise.resolve({ rows: [] });
      return originalImpl(sql, params);
    });

    const tool = createHypothesisTool(adapter);
    const result = (await tool.handler(
      { table: "test", column: "category", groupColumn: "group", testType: "chi_square" },
      ctx,
    )) as Record<string, unknown>;

    expect(result.success).toBe(false);
    expect(String(result.error)).toContain("Insufficient categories");
  });

  it("should accumulate counts when mixed-type categories coerce to the same key", async () => {
    const adapter = createMockAdapter([
      { name: "category", type: "TEXT" },
      { name: "group", type: "TEXT" },
    ]);
    const originalImpl = adapter.executeReadQuery.getMockImplementation()!;
    adapter.executeReadQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes("GROUP BY")) {
        return Promise.resolve({
          rows: [
            { col1: 1, col2: "X", observed: 10 },
            { col1: "1", col2: "X", observed: 5 },
            { col1: "1", col2: "Y", observed: 15 },
            { col1: "2", col2: "X", observed: 20 },
            { col1: "2", col2: "Y", observed: 10 },
          ],
        });
      }
      return originalImpl(sql, params);
    });

    const tool = createHypothesisTool(adapter);
    const directResult = (await tool.handler(
      { table: "test", test: "chi_square", columns: ["category", "group"] },
      ctx,
    )) as Record<string, unknown>;
    expect(directResult.success).toBe(true);
    expect(directResult.testType).toBe("chi_square");

    const result = (await tool.handler(
      { table: "test", test: "chi-square", columns: ["category", "group"] },
      { ...ctx, isCodeMode: true },
    )) as Record<string, unknown>;

    expect(result.success).toBe(true);
    expect(result.testType).toBe("chi_square");
    expect((result.details as Record<string, unknown>).grandTotal).toBe(60);
  });

  it("should use power-of-2 scaling fallback for subnormal/extreme magnitudes in ttest_one", async () => {
    const adapter = createMockAdapter([{ name: "value", type: "REAL" }]);
    const originalImpl = adapter.executeReadQuery.getMockImplementation()!;
    adapter.executeReadQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes("AVG") && sql.includes("COUNT")) {
        return Promise.resolve({ rows: [{ n: 3, mean: 2e-200, max_abs: 2e-200, sum_sq_diff: 0 }] });
      }
      if (sql.includes("scaled_ss")) return Promise.resolve({ rows: [{ scaled_ss: 2.0 }] });
      return originalImpl(sql, params);
    });

    const tool = createHypothesisTool(adapter);
    const directResult = (await tool.handler(
      { table: "test", column: "value", testType: "ttest_one", mu: 1e-200 },
      ctx,
    )) as Record<string, unknown>;
    expect(directResult.success).toBe(true);
    expect(directResult.testType).toBe("ttest_one");

    const result = (await tool.handler(
      { table: "test", column: "value", testType: "ttest", mu: 1e-200 },
      { ...ctx, isCodeMode: true },
    )) as Record<string, unknown>;

    expect(result.success).toBe(true);
    expect(result.testType).toBe("ttest_one");
    expect(Number.isFinite(result.statistic)).toBe(true);
  });

  it("should reject constant-column ULP drift in ttest_one and ttest_two", async () => {
    const adapter = createMockAdapter([
      { name: "value", type: "REAL" },
      { name: "value2", type: "REAL" },
    ]);
    const originalImpl = adapter.executeReadQuery.getMockImplementation()!;
    adapter.executeReadQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes("n1") && sql.includes("min1")) {
        return Promise.resolve({
          rows: [{
            n1: 6, mean1: 0.10000000000000002, max_abs1: 0.1, min1: 0.1, max1: 0.1, int_min1: null, int_max1: null, sum_sq_diff1: 1.15e-33,
            n2: 6, mean2: 0.20000000000000004, max_abs2: 0.2, min2: 0.2, max2: 0.2, int_min2: null, int_max2: null, sum_sq_diff2: 4.6e-33,
          }],
        });
      }
      if (sql.includes("AVG") && sql.includes("min_val")) {
        return Promise.resolve({
          rows: [{ n: 6, mean: 0.10000000000000002, max_abs: 0.1, min_val: 0.1, max_val: 0.1, int_min: null, int_max: null, sum_sq_diff: 1.15e-33 }],
        });
      }
      return originalImpl(sql, params);
    });

    const tool = createHypothesisTool(adapter);
    const res1 = (await tool.handler(
      { tbl: "test", field: "value", testType: "ttest_one", expectedMean: 0.1 },
      ctx,
    )) as Record<string, unknown>;
    expect(res1.success).toBe(false);
    expect(res1.code).toBe("STATS_COMPUTATION_FAILED");

    const res2 = (await tool.handler(
      { tbl: "test", columns: ["value", "value2"], testType: "ttest_two" },
      ctx,
    )) as Record<string, unknown>;
    expect(res2.success).toBe(false);
    expect(res2.code).toBe("STATS_COMPUTATION_FAILED");

    const res2CodeMode = (await tool.handler(
      { tbl: "test", columns: "value, value2", testType: "ttest_two" },
      { ...ctx, isCodeMode: true },
    )) as Record<string, unknown>;
    expect(res2CodeMode.success).toBe(false);
    expect(res2CodeMode.code).toBe("STATS_COMPUTATION_FAILED");
  });

  it("should apply 64-bit integer baseline shifting in ttest_one for integers >= 2^52", async () => {
    const adapter = createMockAdapter([{ name: "big_id", type: "INTEGER" }]);
    const originalImpl = adapter.executeReadQuery.getMockImplementation()!;
    adapter.executeReadQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes("shifted_mean")) {
        return Promise.resolve({ rows: [{ shifted_mean: 2, shifted_max_abs: 4 }] });
      }
      if (sql.includes("scaled_ss")) {
        return Promise.resolve({ rows: [{ scaled_ss: 8 }] });
      }
      if (sql.includes("AVG") && sql.includes("int_min")) {
        return Promise.resolve({
          rows: [{ n: 3, mean: 4503599627370498, max_abs: 4503599627370500, min_val: 4503599627370496, max_val: 4503599627370500, int_min: "4503599627370496", int_max: "4503599627370500", sum_sq_diff: 8 }],
        });
      }
      return originalImpl(sql, params);
    });

    const tool = createHypothesisTool(adapter);
    const result = (await tool.handler(
      { table: "test", column: "big_id", testType: "ttest_one", expectedMean: 4503599627370498 },
      ctx,
    )) as Record<string, unknown>;

    expect(result.success).toBe(true);
    expect(result.statistic).toBe(0);
    expect(result.pValue).toBe(1);
  });
});

