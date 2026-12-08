/**
 * JSON Query & Aggregation Tool Tests (Mock-based)
 *
 * Tests: json_keys, json_each, json_group_array, json_group_object
 */

import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import { setJsonbSupported } from "../../../../../src/adapters/sqlite/json-utils.js";
import {
  createJsonKeysTool,
  createJsonEachTool,
  createJsonGroupArrayTool,
  createJsonGroupObjectTool,
} from "../../../../../src/adapters/sqlite/tools/json-operations/query.js";
import { createJsonArrayAppendTool } from "../../../../../src/adapters/sqlite/tools/json-operations/crud.js";

const ctx = { timestamp: new Date(), requestId: "test" };

setJsonbSupported(true);

afterAll(() => {
  setJsonbSupported(false);
});

function createMockAdapter() {
  const executeReadQuery = vi.fn().mockImplementation((sql: string) => {
      if (sql.includes("pragma_table_list") || sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({ rows: [{ 1: 1 }] });
      }
      return Promise.resolve({ rows: [] });
    });
  return {
    executeReadQuery,
    executeWriteQuery: vi.fn(),
    executeQuery: executeReadQuery,
  } as any;
}

// =============================================================================
// sqlite_json_keys
// =============================================================================

describe("createJsonKeysTool", () => {
  beforeEach(() => vi.clearAllMocks());

  it("should return metadata", () => {
    const tool = createJsonKeysTool(createMockAdapter());
    expect(tool.name).toBe("sqlite_json_keys");
    expect(tool.group).toBe("json");
  });

  it("should return keys from JSON column", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_table_list") || sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({ rows: [{ 1: 1 }] });
      }
      return Promise.resolve({
      rows: [{ key: "name" }, { key: "age" }, { key: "email" }],
    });
    });
    const tool = createJsonKeysTool(adapter);
    const result = (await tool.handler(
      { table: "users", column: "data" },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.rowCount).toBe(3);
    expect(result.keys).toEqual(["name", "age", "email"]);
  });

  it("should use custom path", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_table_list") || sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({ rows: [{ 1: 1 }] });
      }
      return Promise.resolve({ rows: [{ key: "x" }] });
    });
    const tool = createJsonKeysTool(adapter);
    const result = (await tool.handler(
      { table: "users", column: "data", path: "$.address" },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
  });

  it("should reject invalid path", async () => {
    const tool = createJsonKeysTool(createMockAdapter());
    const result = (await tool.handler(
      { table: "users", column: "data", path: "address" },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
    expect(result.error).toContain("$");
  });

  it("should support whereClause", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_table_list") || sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({ rows: [{ 1: 1 }] });
      }
      return Promise.resolve({ rows: [{ key: "k" }] });
    });
    const tool = createJsonKeysTool(adapter);
    const result = (await tool.handler(
      {
        table: "users",
        column: "data",
        conditions: [{ column: "id", operator: "=", value: 1 }],
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(adapter.executeReadQuery).toHaveBeenCalledWith(
      expect.stringContaining('"id" = ?'),
      expect.anything(),
    );
  });

  it("should handle empty result", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_table_list") || sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({ rows: [{ 1: 1 }] });
      }
      return Promise.resolve({ rows: [] });
    });
    const tool = createJsonKeysTool(adapter);
    const result = (await tool.handler(
      { table: "users", column: "data" },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.rowCount).toBe(0);
  });

  it("should handle query error", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockRejectedValue(new Error("no such table"));
    const tool = createJsonKeysTool(adapter);
    const result = (await tool.handler(
      { table: "missing", column: "data" },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
  });

  it("should reject wildcard, negative index, and [#] paths", async () => {
    const tool = createJsonKeysTool(createMockAdapter());
    for (const badPath of ["$.a[*]", "$.a[-1]", "$.a[#]", "$.a..b"]) {
      const result = (await tool.handler(
        { table: "users", column: "data", path: badPath },
        ctx,
      )) as any;
      expect(result.success).toBe(false);
      expect(result.code).toBe("INVALID_JSON_PATH");
    }
  });

  it("should use strict json_valid(..., 9) filter and reject hex limit/offset or empty conditions", async () => {
    const adapter = createMockAdapter();
    adapter.getHealth = vi.fn().mockResolvedValue({ version: "3.46.0" });
    const tool = createJsonKeysTool(adapter);
    const okRes = (await tool.handler(
      { table: "users", column: "data" },
      ctx,
    )) as any;
    expect(okRes.success).toBe(true);
    expect(adapter.executeReadQuery).toHaveBeenCalledWith(
      expect.stringContaining('COALESCE(json_valid("data", 9), 0) = 1'),
      expect.anything(),
    );

    // Reject hex limit/offset and empty conditions
    for (const badInput of [
      { table: "users", column: "data", limit: "0x10" },
      { table: "users", column: "data", offset: "0x0" },
      { table: "users", column: "data", conditions: [] },
      { table: "users", column: "data", whereClause: "   " },
    ]) {
      const badRes = (await tool.handler(badInput, ctx)) as any;
      expect(badRes.success).toBe(false);
      expect(badRes.code).toBe("VALIDATION_ERROR");
    }
  });

  it("should trim whitespace-padded paths and gate single-element Set paths/columns behind Code Mode", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (
        sql.includes("pragma_table_list") ||
        sql.includes("pragma_table_info") ||
        sql.includes("pragma_table_xinfo")
      ) {
        return Promise.resolve({ rows: [{ 1: 1 }] });
      }
      return Promise.resolve({ rows: [{ key: "k" }] });
    });
    const tool = createJsonKeysTool(adapter);

    // Direct MCP rejects Set containers while still trimming whitespace-padded string paths
    const directSetErr = (await tool.handler(
      {
        table: "users",
        column: new Set(["data"]),
        path: new Set(["  $.meta  "]),
        whereClause: null,
        conditions: [{ column: "id", operator: "=", value: 1 }],
      },
      ctx,
    )) as any;
    expect(directSetErr.success).toBe(false);
    expect(directSetErr.code).toBe("VALIDATION_ERROR");

    const directStrRes = (await tool.handler(
      {
        table: "users",
        column: "data",
        path: "  $.meta  ",
        whereClause: null,
        conditions: [{ column: "id", operator: "=", value: 1 }],
      },
      ctx,
    )) as any;
    expect(directStrRes.success).toBe(true);
    expect(directStrRes.keys).toEqual(["k"]);

    const res = (await tool.handler(
      {
        table: "users",
        column: new Set(["data"]),
        path: new Set(["  $.meta  "]),
        whereClause: null,
        conditions: [{ column: "id", operator: "=", value: 1 }],
      },
      { ...ctx, isCodeMode: true },
    )) as any;
    expect(res.success).toBe(true);
    expect(res.keys).toEqual(["k"]);
    expect(adapter.executeReadQuery).toHaveBeenCalledWith(
      expect.any(String),
      [1, "$.meta", 100, 0],
    );
  });

  it("should resolve swapped (table, schema, column) and reversed table.schema", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation(
      (sql: string, params?: unknown[]) => {
        if (sql.includes("pragma_database_list")) {
          return Promise.resolve({ rows: [{ name: "aux" }] });
        }
        if (sql.includes("pragma_table_list")) {
          const first = params?.[0];
          const second = params?.[1];
          if (first === "aux_docs" && second === "aux") {
            return Promise.resolve({ rows: [{ 1: 1, type: "table" }] });
          }
          return Promise.resolve({ rows: [] });
        }
        if (
          sql.includes("pragma_table_info") ||
          sql.includes("pragma_table_xinfo")
        ) {
          if (params?.[params.length - 1] === "_version") {
            return Promise.resolve({ rows: [] });
          }
          return Promise.resolve({ rows: [{ name: "data", type: "TEXT" }] });
        }
        return Promise.resolve({ rows: [{ key: "k1" }] });
      },
    );
    const tool = createJsonKeysTool(adapter);

    const directRes1 = (await tool.handler(
      { table: "aux_docs", column: "aux", path: "data" },
      ctx,
    )) as Record<string, unknown>;
    expect(directRes1["success"]).toBe(false);
    expect(directRes1["code"]).toBe("INVALID_JSON_PATH");

    const res1 = (await tool.handler(
      { table: "aux_docs", column: "aux", path: "data" },
      { ...ctx, isCodeMode: true },
    )) as Record<string, unknown>;
    expect(res1["success"]).toBe(true);
    expect(res1["keys"]).toEqual(["k1"]);

    const directRes2 = (await tool.handler(
      { table: "aux_docs.aux", column: "data", path: "$.nested" },
      ctx,
    )) as Record<string, unknown>;
    expect(directRes2["success"]).toBe(false);
    expect(directRes2["code"]).toBe("TABLE_NOT_FOUND");

    const res2 = (await tool.handler(
      { table: "aux_docs.aux", column: "data", path: "$.nested" },
      { ...ctx, isCodeMode: true },
    )) as Record<string, unknown>;
    expect(res2["success"]).toBe(true);
    expect(res2["keys"]).toEqual(["k1"]);

    adapter.executeWriteQuery.mockResolvedValue({ rowsAffected: 1 });
    const appendTool = createJsonArrayAppendTool(adapter);
    for (const input of [
      { table: "aux", column: "aux_docs.data", value: 100 },
      { table: "aux_docs.data", column: "aux", value: 101 },
      { table: "aux_docs", column: "aux", path: "data", value: 102 },
      {
        table: "aux.aux_docs",
        conditions: {
          column: "data",
          path: "$.items",
          value: "v1",
        },
      },
    ]) {
      const directAppendRes = (await appendTool.handler(input, ctx)) as Record<
        string,
        unknown
      >;
      expect(directAppendRes["success"]).toBe(false);

      const appendRes = (await appendTool.handler(input, {
        ...ctx,
        isCodeMode: true,
      })) as Record<string, unknown>;
      expect(appendRes["success"]).toBe(true);
    }
  });

  it("should unwrap single-arg Array, Set, and Map inputs for json_keys and json_array_append", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation(
      (sql: string, params?: unknown[]) => {
        if (
          sql.includes("pragma_table_list") ||
          sql.includes("pragma_table_info") ||
          sql.includes("pragma_table_xinfo")
        ) {
          if (params?.[params.length - 1] === "_version") {
            return Promise.resolve({ rows: [] });
          }
          return Promise.resolve({
            rows: [{ 1: 1, schema: "main", name: "data", type: "TEXT" }],
          });
        }
        return Promise.resolve({ rows: [{ key: "k1" }] });
      },
    );
    adapter.executeWriteQuery.mockResolvedValue({ rowsAffected: 1 });

    const keysTool = createJsonKeysTool(adapter);
    const appendTool = createJsonArrayAppendTool(adapter);

    for (const keysInput of [
      new Map([
        ["table", "users"],
        ["column", "data"],
        ["path", '$."a.b"'],
      ]),
      {
        table: new Map([
          ["table", "users"],
          ["column", "data"],
          ["path", '$."a.b"'],
        ]),
      },
      new Set([{ table: "users", column: "data" }]),
      { table: new Set([{ table: "users", column: "data" }]) },
      ["users", "data", "$.meta"],
      { table: new Set(["users", "data", "$.meta"]) },
    ]) {
      const directRes = (await keysTool.handler(keysInput, ctx)) as Record<
        string,
        unknown
      >;
      expect(directRes["success"]).toBe(false);
      expect(directRes["code"]).toBe("VALIDATION_ERROR");

      const res = (await keysTool.handler(keysInput, {
        ...ctx,
        isCodeMode: true,
      })) as Record<string, unknown>;
      expect(res["success"]).toBe(true);
      expect(res["keys"]).toEqual(["k1"]);
    }

    for (const appendInput of [
      new Set([
        new Map<string, unknown>([
          ["table", "users"],
          ["column", "data"],
          ["path", "$.tags"],
          ["value", "x"],
        ]),
      ]),
      {
        table: new Set([
          new Map<string, unknown>([
            ["table", "users"],
            ["column", "data"],
            ["path", '$."[*]"."[-1]"."[#]"'],
            ["value", "x"],
          ]),
        ]),
      },
      ["users", "data", "$.tags", "x", { id: 1 }],
      { table: ["users", "data", "x", { id: 1 }] },
    ]) {
      const directRes = (await appendTool.handler(appendInput, ctx)) as Record<
        string,
        unknown
      >;
      expect(directRes["success"]).toBe(false);
      expect(directRes["code"]).toBe("VALIDATION_ERROR");

      const res = (await appendTool.handler(appendInput, {
        ...ctx,
        isCodeMode: true,
      })) as Record<string, unknown>;
      expect(res["success"]).toBe(true);
      expect(res["rowsAffected"]).toBe(1);
    }
  });
});

// =============================================================================
// sqlite_json_each
// =============================================================================

describe("createJsonEachTool", () => {
  beforeEach(() => vi.clearAllMocks());

  it("should expand JSON array to rows", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_table_list") || sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({ rows: [{ 1: 1 }] });
      }
      return Promise.resolve({
      rows: [
        { row_id: 1, key: 0, value: '"a"', type: "text" },
        { row_id: 1, key: 1, value: '"b"', type: "text" },
      ],
    });
    });
    const tool = createJsonEachTool(adapter);
    const result = (await tool.handler(
      { table: "users", column: "tags", limit: 100 },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.rowCount).toBe(2);
  });

  it("should reject invalid path", async () => {
    const tool = createJsonEachTool(createMockAdapter());
    const result = (await tool.handler(
      { table: "users", column: "data", path: "invalid", limit: 10 },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
    expect(result.error).toContain("$");
  });

  it("should support whereClause with id qualification", async () => {
    const adapter = createMockAdapter();
    const tool = createJsonEachTool(adapter);
    const result = (await tool.handler(
      {
        table: "users",
        column: "data",
        conditions: [{ column: "id", operator: "=", value: 1 }],
        limit: 10,
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    // Should use a base table subquery to isolate the WHERE clause and avoid ambiguity with json_each output columns
    expect(adapter.executeReadQuery).toHaveBeenCalledWith(
      expect.stringContaining(
        'FROM (SELECT CASE WHEN typeof(rowid) = \'integer\' THEN rowid WHEN typeof(_rowid_) = \'integer\' THEN _rowid_ WHEN typeof(oid) = \'integer\' THEN oid ELSE null END as __mcp_rowid__, "data" FROM "users" WHERE ("id" = ?) AND COALESCE(json_valid("data", 9), 0) = 1 LIMIT -1 OFFSET 0) AS t CROSS JOIN json_each(t."data", ?) AS je LIMIT 10',
      ),
      [1, "$"],
    );
  });

  it("should handle query error", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockRejectedValue(new Error("fail"));
    const tool = createJsonEachTool(adapter);
    const result = (await tool.handler(
      { table: "t", column: "c", limit: 10 },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
  });
});

// =============================================================================
// sqlite_json_group_array
// =============================================================================

describe("createJsonGroupArrayTool", () => {
  beforeEach(() => vi.clearAllMocks());

  it("should aggregate values into JSON array", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_table_list") || sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({ rows: [{ 1: 1 }] });
      }
      return Promise.resolve({
      rows: [{ array_result: '["a","b","c"]' }],
    });
    });
    const tool = createJsonGroupArrayTool(adapter);
    const result = (await tool.handler(
      { table: "users", valueColumn: "name" },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.rowCount).toBe(1);
  });

  it("should support groupByColumn", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_table_list") || sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({ rows: [{ 1: 1 }] });
      }
      return Promise.resolve({
      rows: [
        { category: "A", array_result: '["x"]' },
        { category: "B", array_result: '["y"]' },
      ],
    });
    });
    const tool = createJsonGroupArrayTool(adapter);
    const result = (await tool.handler(
      { table: "items", valueColumn: "name", groupByColumn: "category" },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.rowCount).toBe(2);
  });



  it("should support whereClause", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_table_list") || sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({ rows: [{ 1: 1 }] });
      }
      return Promise.resolve({ rows: [] });
    });
    const tool = createJsonGroupArrayTool(adapter);
    const result = (await tool.handler(
      {
        table: "users",
        valueColumn: "name",
        conditions: [{ column: "active", operator: "=", value: 1 }],
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(adapter.executeReadQuery).toHaveBeenCalledWith(
      expect.stringContaining('"active" = ?'),
      expect.anything(),
    );
  });

  it("should handle query error", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockRejectedValue(new Error("fail"));
    const tool = createJsonGroupArrayTool(adapter);
    const result = (await tool.handler(
      { table: "t", valueColumn: "c" },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
  });
});

// =============================================================================
// sqlite_json_group_object
// =============================================================================

describe("createJsonGroupObjectTool", () => {
  beforeEach(() => vi.clearAllMocks());

  it("should aggregate pairs into JSON object", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_table_list") || sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({ rows: [{ 1: 1 }] });
      }
      return Promise.resolve({
      rows: [{ object_result: '{"a":1,"b":2}' }],
    });
    });
    const tool = createJsonGroupObjectTool(adapter);
    const result = (await tool.handler(
      { table: "kv", keyColumn: "key", valueColumn: "value" },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.rowCount).toBe(1);
  });

  it("should support aggregateFunction", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_table_list") || sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({ rows: [{ 1: 1 }] });
      }
      return Promise.resolve({
      rows: [{ object_result: '{"A":10,"B":20}' }],
    });
    });
    const tool = createJsonGroupObjectTool(adapter);
    const result = (await tool.handler(
      {
        table: "orders",
        keyColumn: "category",
        aggregateFunction: "COUNT(*)",
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
  });

  it("should support aggregateFunction with groupByColumn", async () => {
    const tool = createJsonGroupObjectTool(createMockAdapter());
    const result = (await tool.handler(
      {
        table: "orders",
        keyColumn: "category",
        aggregateFunction: "COUNT(*)",
        groupByColumn: "region",
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.rows).toBeDefined();
  });

  it("should reject missing valueColumn when no aggregateFunction", async () => {
    const tool = createJsonGroupObjectTool(createMockAdapter());
    const result = (await tool.handler(
      { table: "kv", keyColumn: "key" },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
    expect(result.error).toContain("valueColumn");
  });



  it("should support whereClause with aggregateFunction", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_table_list") || sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({ rows: [{ 1: 1 }] });
      }
      return Promise.resolve({
      rows: [{ object_result: '{"A":5}' }],
    });
    });
    const tool = createJsonGroupObjectTool(adapter);
    const result = (await tool.handler(
      {
        table: "orders",
        keyColumn: "category",
        aggregateFunction: "SUM(amount)",
        conditions: [{ column: "status", operator: "=", value: "active" }],
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(adapter.executeReadQuery).toHaveBeenCalledWith(
      expect.stringContaining('"status" = ?'),
      expect.anything(),
    );
  });

  it("should support whereClause and groupByColumn", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_table_list") || sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({ rows: [{ 1: 1 }] });
      }
      return Promise.resolve({ rows: [] });
    });
    const tool = createJsonGroupObjectTool(adapter);
    const result = (await tool.handler(
      {
        table: "kv",
        keyColumn: "key",
        valueColumn: "value",
        groupByColumn: "region",
        conditions: [{ column: "active", operator: "=", value: 1 }],
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
  });

  it("should handle query error", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockRejectedValue(new Error("fail"));
    const tool = createJsonGroupObjectTool(adapter);
    const result = (await tool.handler(
      { table: "t", keyColumn: "k", valueColumn: "v" },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
  });
});
