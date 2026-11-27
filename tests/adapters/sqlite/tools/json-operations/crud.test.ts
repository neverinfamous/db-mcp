/**
 * JSON CRUD Tool Tests (Mock-based)
 *
 * Tests: json_valid, json_extract, json_set, json_remove,
 *        json_type, json_array_length, json_array_append
 */

import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import { setJsonbSupported } from "../../../../../src/adapters/sqlite/json-utils.js";
import {
  createValidateJsonTool,
  createJsonExtractTool,
  createJsonSetTool,
  createJsonRemoveTool,
  createJsonTypeTool,
  createJsonArrayLengthTool,
  createJsonArrayAppendTool,
} from "../../../../../src/adapters/sqlite/tools/json-operations/crud.js";

const ctx = { timestamp: new Date(), requestId: "test" };

setJsonbSupported(true);

afterAll(() => {
  setJsonbSupported(false);
});

function createMockAdapter() {
  const executeReadQuery = vi.fn().mockImplementation((sql: string, params?: unknown[]) => {
    // Version check logic
    if (sql.includes("pragma_table_xinfo") || sql.includes("pragma_table_info")) {
      const colName = params?.[params.length - 1] as string | undefined;
      if (colName === "_version" || sql.toLowerCase().includes("_version")) {
        return Promise.resolve({ rows: [] }); // Simulate _version column missing
      }
      return Promise.resolve({ rows: [{ name: "data" }, { name: "c" }] });
    }
    if (sql.includes("pragma_table_list")) {
      return Promise.resolve({ rows: sql.includes("type = 'shadow'") ? [] : [{ name: "users", schema: "main" }] });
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
// sqlite_json_valid
// =============================================================================

describe("createValidateJsonTool", () => {
  it("should return metadata", () => {
    const tool = createValidateJsonTool(createMockAdapter());
    expect(tool.name).toBe("sqlite_json_valid");
  });

  it("should validate correct JSON", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValueOnce({ rows: [{ valid: 1 }] });
    const tool = createValidateJsonTool(adapter);
    const result = (await tool.handler({ json: '{"a":1}' }, ctx)) as any;
    if(!result.success) console.error(result.error); expect(result.success).toBe(true);
    expect(result.valid).toBe(true);
  });

  it("should detect invalid JSON", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValueOnce({ rows: [{ valid: 0 }] });
    const tool = createValidateJsonTool(adapter);
    const result = (await tool.handler({ json: "not json" }, ctx)) as any;
    if(!result.success) console.error(result.error); expect(result.success).toBe(true);
    expect(result.valid).toBe(false);
    expect(result.message).toBeDefined();
  });
});

// =============================================================================
// sqlite_json_extract
// =============================================================================

describe("createJsonExtractTool", () => {
  beforeEach(() => vi.clearAllMocks());

  it("should extract values from JSON column", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_table_list") || sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({ rows: [{ 1: 1 }] });
      }
      return Promise.resolve({
      rows: [{ value: "Alice" }, { value: "Bob" }],
    });
    });
    const tool = createJsonExtractTool(adapter);
    const result = (await tool.handler(
      { table: "users", column: "data", path: "$.name" },
      ctx,
    )) as any;
    if(!result.success) console.error(result.error); expect(result.success).toBe(true);
    expect(result.rowCount).toBe(2);
    expect(result.values).toEqual(["Alice", "Bob"]);
  });

  it("should reject invalid path", async () => {
    const tool = createJsonExtractTool(createMockAdapter());
    const result = (await tool.handler(
      { table: "users", column: "data", path: "name" },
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
      return Promise.resolve({ rows: [{ value: "x" }] });
    });
    const tool = createJsonExtractTool(adapter);
    const result = (await tool.handler(
      {
        table: "users",
        column: "data",
        path: "$.name",
        conditions: [{ column: "id", operator: "=", value: 1 }],
      },
      ctx,
    )) as any;
    if(!result.success) console.error(result.error); expect(result.success).toBe(true);
    expect(adapter.executeReadQuery).toHaveBeenCalledWith(
      expect.stringContaining('"id" = ?'),
      expect.anything(),
    );
  });

  it("should support object conditions", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_table_list") || sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({ rows: [{ 1: 1 }] });
      }
      return Promise.resolve({ rows: [{ value: "x" }] });
    });
    const tool = createJsonExtractTool(adapter);
    const result = (await tool.handler(
      {
        table: "users",
        column: "data",
        path: "$.name",
        conditions: { id: 1 },
      },
      ctx,
    )) as any;
    if (!result.success) console.error(result.error);
    expect(result.success).toBe(true);
    expect(adapter.executeReadQuery).toHaveBeenCalledWith(
      expect.stringContaining('"id" = ?'),
      expect.anything(),
    );
  });

  it("should handle query error", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockRejectedValue(new Error("fail"));
    const tool = createJsonExtractTool(adapter);
    const result = (await tool.handler(
      { table: "t", column: "c", path: "$.x" },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
  });
});

// =============================================================================
// sqlite_json_set
// =============================================================================

describe("createJsonSetTool", () => {
  beforeEach(() => vi.clearAllMocks());

  it("should set value in JSON column", async () => {
    const adapter = createMockAdapter();
    adapter.executeWriteQuery.mockResolvedValue({ rowsAffected: 1 });
    const tool = createJsonSetTool(adapter);
    const result = (await tool.handler(
      {
        table: "users",
        column: "data",
        path: "$.name",
        value: "New Name",
        conditions: [{ column: "id", operator: "=", value: 1 }],
      },
      ctx,
    )) as any;
    if(!result.success) console.error(result.error); expect(result.success).toBe(true);
    expect(result.rowsAffected).toBe(1);
  });

  it("should warn when no rows matched", async () => {
    const adapter = createMockAdapter();
    adapter.executeWriteQuery.mockResolvedValue({ rowsAffected: 0 });
    const tool = createJsonSetTool(adapter);
    const result = (await tool.handler(
      {
        table: "users",
        column: "data",
        path: "$.name",
        value: "x",
        conditions: [{ column: "id", operator: "=", value: 999 }],
      },
      ctx,
    )) as any;
    if(!result.success) console.error(result.error); expect(result.success).toBe(true);
    expect(result.rowsAffected).toBe(0);
    expect(result.warning).toContain("No rows matched");
  });

  it("should reject invalid path", async () => {
    const tool = createJsonSetTool(createMockAdapter());
    const result = (await tool.handler(
      {
        table: "users",
        column: "data",
        path: "name",
        value: "x",
        conditions: [{ column: "id", operator: "=", value: 1 }],
      },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
    expect(result.error).toContain("$");
  });

  it("should reject undefined value", async () => {
    const tool = createJsonSetTool(createMockAdapter());
    const result = (await tool.handler(
      {
        table: "users",
        column: "data",
        path: "$.name",
        conditions: [{ column: "id", operator: "=", value: 1 }],
      },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
    expect(result.error).toContain("value");
  });

  it("should handle query error", async () => {
    const adapter = createMockAdapter();
    adapter.executeWriteQuery.mockRejectedValue(new Error("fail"));
    const tool = createJsonSetTool(adapter);
    const result = (await tool.handler(
      {
        table: "t",
        column: "c",
        path: "$.x",
        value: 1,
        conditions: [{ column: "id", operator: "=", value: 1 }],
      },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
  });
});

// =============================================================================
// sqlite_json_remove
// =============================================================================

describe("createJsonRemoveTool", () => {
  beforeEach(() => vi.clearAllMocks());

  it("should remove value at JSON path", async () => {
    const adapter = createMockAdapter();
    adapter.executeWriteQuery.mockResolvedValue({ rowsAffected: 1 });
    const tool = createJsonRemoveTool(adapter);
    const result = (await tool.handler(
      {
        table: "users",
        column: "data",
        path: "$.temp",
        conditions: [{ column: "id", operator: "=", value: 1 }],
      },
      ctx,
    )) as any;
    if(!result.success) console.error(result.error); expect(result.success).toBe(true);
    expect(result.rowsAffected).toBe(1);
  });

  it("should warn when no rows matched", async () => {
    const adapter = createMockAdapter();
    adapter.executeWriteQuery.mockResolvedValue({ rowsAffected: 0 });
    const tool = createJsonRemoveTool(adapter);
    const result = (await tool.handler(
      {
        table: "users",
        column: "data",
        path: "$.temp",
        conditions: [{ column: "id", operator: "=", value: 999 }],
      },
      ctx,
    )) as any;
    if(!result.success) console.error(result.error); expect(result.success).toBe(true);
    expect(result.warning).toContain("No rows matched");
  });

  it("should reject invalid path", async () => {
    const tool = createJsonRemoveTool(createMockAdapter());
    const result = (await tool.handler(
      {
        table: "users",
        column: "data",
        path: "temp",
        conditions: [{ column: "1", operator: "=", value: 1 }],
      },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
  });
});

// =============================================================================
// sqlite_json_type
// =============================================================================

describe("createJsonTypeTool", () => {
  beforeEach(() => vi.clearAllMocks());

  it("should return JSON type", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_table_list") || sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({ rows: [{ 1: 1 }] });
      }
      return Promise.resolve({
      rows: [{ type: "object" }, { type: "array" }],
    });
    });
    const tool = createJsonTypeTool(adapter);
    const result = (await tool.handler(
      { table: "users", column: "data" },
      ctx,
    )) as any;
    if(!result.success) console.error(result.error); expect(result.success).toBe(true);
    expect(result.types).toEqual(["object", "array"]);
  });

  it("should reject invalid path", async () => {
    const tool = createJsonTypeTool(createMockAdapter());
    const result = (await tool.handler(
      { table: "users", column: "data", path: "invalid" },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
  });

  it("should support whereClause", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_table_list") || sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({ rows: [{ 1: 1 }] });
      }
      return Promise.resolve({ rows: [{ type: "text" }] });
    });
    const tool = createJsonTypeTool(adapter);
    const result = (await tool.handler(
      {
        table: "users",
        column: "data",
        conditions: [{ column: "id", operator: "=", value: 1 }],
      },
      ctx,
    )) as any;
    if(!result.success) console.error(result.error); expect(result.success).toBe(true);
    expect(adapter.executeReadQuery).toHaveBeenCalledWith(
      expect.stringContaining('"id" = ?'),
      expect.anything(),
    );
  });

  it("should support dotted table.column shorthand and Map conditions", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes("pragma_table_list")) {
        const tbl = params?.[0];
        if (tbl === "users") return Promise.resolve({ rows: [{ 1: 1, schema: "main", name: "users" }] });
        return Promise.resolve({ rows: [] });
      }
      if (sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({ rows: [{ name: "data" }, { name: "id" }] });
      }
      return Promise.resolve({ rows: [{ type: "array" }] });
    });
    const tool = createJsonTypeTool(adapter);
    const directRes = (await tool.handler(
      {
        table: "users.data",
        column: "$.tags",
        conditions: new Map([["id", 1]]),
      },
      ctx,
    )) as Record<string, unknown>;
    expect(directRes["success"]).toBe(false);
    expect(directRes["code"]).toBe("VALIDATION_ERROR");

    const result = (await tool.handler(
      {
        table: "users.data",
        column: "$.tags",
        conditions: new Map([["id", 1]]),
      },
      { ...ctx, isCodeMode: true },
    )) as Record<string, unknown>;
    expect(result["success"]).toBe(true);
    expect(result["types"]).toEqual(["array"]);
  });

  it("should shift dotted table.column 2nd-arg condition array into conditions", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes("pragma_table_list")) {
        const tbl = params?.[0];
        if (tbl === "users") return Promise.resolve({ rows: [{ 1: 1, schema: "main", name: "users" }] });
        return Promise.resolve({ rows: [] });
      }
      if (sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({ rows: [{ name: "data" }, { name: "id" }] });
      }
      return Promise.resolve({ rows: [{ value: '{"name":"Alice"}' }] });
    });
    const tool = createJsonExtractTool(adapter);
    const directRes = (await tool.handler(
      {
        table: "users.data",
        column: [{ column: "id", operator: "=", value: 1 }],
      },
      ctx,
    )) as Record<string, unknown>;
    expect(directRes["success"]).toBe(false);
    expect(directRes["code"]).toBe("VALIDATION_ERROR");

    const result = (await tool.handler(
      {
        table: "users.data",
        column: [{ column: "id", operator: "=", value: 1 }],
      },
      { ...ctx, isCodeMode: true },
    )) as Record<string, unknown>;
    expect(result["success"]).toBe(true);
    expect(adapter.executeReadQuery).toHaveBeenCalledWith(
      expect.stringContaining('"id" = ?'),
      expect.anything(),
    );
  });

  it("should shift attached schema 3-arg positional parameters", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_database_list")) {
        return Promise.resolve({ rows: [{ name: "aux" }] });
      }
      if (sql.includes("pragma_table_list") || sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({ rows: [{ 1: 1, name: "data" }] });
      }
      return Promise.resolve({ rows: [{ type: "object" }] });
    });
    const tool = createJsonTypeTool(adapter);
    const directRes = (await tool.handler(
      { table: "aux", column: "users", path: "data" },
      ctx,
    )) as Record<string, unknown>;
    expect(directRes["success"]).toBe(false);
    expect(directRes["code"]).toBe("INVALID_JSON_PATH");

    const result = (await tool.handler(
      { table: "aux", column: "users", path: "data" },
      { ...ctx, isCodeMode: true },
    )) as Record<string, unknown>;
    expect(result["success"]).toBe(true);
    expect(result["types"]).toEqual(["object"]);
  });
});

// =============================================================================
// sqlite_json_array_length
// =============================================================================

describe("createJsonArrayLengthTool", () => {
  beforeEach(() => vi.clearAllMocks());

  it("should return array lengths", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_table_list") || sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({ rows: [{ 1: 1 }] });
      }
      return Promise.resolve({
      rows: [{ length: 3 }, { length: 5 }],
    });
    });
    const tool = createJsonArrayLengthTool(adapter);
    const result = (await tool.handler(
      { table: "users", column: "tags" },
      ctx,
    )) as any;
    if(!result.success) console.error(result.error); expect(result.success).toBe(true);
    expect(result.lengths).toEqual([3, 5]);
  });

  it("should reject invalid path", async () => {
    const tool = createJsonArrayLengthTool(createMockAdapter());
    const result = (await tool.handler(
      { table: "users", column: "tags", path: "nope" },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
  });

  it("should support whereClause", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_table_list") || sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({ rows: [{ 1: 1 }] });
      }
      return Promise.resolve({ rows: [{ length: 1 }] });
    });
    const tool = createJsonArrayLengthTool(adapter);
    const result = (await tool.handler(
      {
        table: "users",
        column: "tags",
        conditions: [{ column: "id", operator: "=", value: 1 }],
      },
      ctx,
    )) as any;
    if(!result.success) console.error(result.error); expect(result.success).toBe(true);
  });

  it("should support dotted table.column shorthand and Map conditions", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes("pragma_table_list")) {
        const tbl = params?.[0];
        if (tbl === "users") return Promise.resolve({ rows: [{ 1: 1, schema: "main", name: "users" }] });
        return Promise.resolve({ rows: [] });
      }
      if (sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({ rows: [{ name: "tags" }, { name: "id" }] });
      }
      return Promise.resolve({ rows: [{ length: 4 }] });
    });
    const tool = createJsonArrayLengthTool(adapter);
    const directRes = (await tool.handler(
      {
        table: "users.tags",
        column: "$.items",
        conditions: new Map([["id", 1]]),
      },
      ctx,
    )) as Record<string, unknown>;
    expect(directRes["success"]).toBe(false);
    expect(directRes["code"]).toBe("VALIDATION_ERROR");

    const result = (await tool.handler(
      {
        table: "users.tags",
        column: "$.items",
        conditions: new Map([["id", 1]]),
      },
      { ...ctx, isCodeMode: true },
    )) as Record<string, unknown>;
    expect(result["success"]).toBe(true);
    expect(result["lengths"]).toEqual([4]);
  });

  it("should support single-arg Array and Set tuple inputs for json_type and json_array_length", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (
        sql.includes("pragma_table_list") ||
        sql.includes("pragma_table_info") ||
        sql.includes("pragma_table_xinfo")
      ) {
        return Promise.resolve({ rows: [{ 1: 1, schema: "main", name: "doc" }] });
      }
      if (sql.includes("json_type")) {
        return Promise.resolve({ rows: [{ type: "integer" }] });
      }
      return Promise.resolve({ rows: [{ length: 3 }] });
    });
    const typeTool = createJsonTypeTool(adapter);
    const lenTool = createJsonArrayLengthTool(adapter);

    const r1Direct = (await typeTool.handler(
      ["test_jsonb_docs", "doc", "$.views"],
      ctx,
    )) as Record<string, unknown>;
    expect(r1Direct["success"]).toBe(false);
    expect(r1Direct["code"]).toBe("VALIDATION_ERROR");

    const r1 = (await typeTool.handler(
      ["test_jsonb_docs", "doc", "$.views"],
      { ...ctx, isCodeMode: true },
    )) as Record<string, unknown>;
    expect(r1["success"]).toBe(true);
    expect(r1["types"]).toEqual(["integer"]);

    const r2Direct = (await lenTool.handler(
      { table: new Set(["test_jsonb_docs", "doc", "$"]) },
      ctx,
    )) as Record<string, unknown>;
    expect(r2Direct["success"]).toBe(false);
    expect(r2Direct["code"]).toBe("VALIDATION_ERROR");

    const r2 = (await lenTool.handler(
      { table: new Set(["test_jsonb_docs", "doc", "$"]) },
      { ...ctx, isCodeMode: true },
    )) as Record<string, unknown>;
    expect(r2["success"]).toBe(true);
    expect(r2["lengths"]).toEqual([3]);
  });

  it("should prefer exact literal table-prefixed column on dotted table when both literal and stripped columns exist", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes("pragma_table_list")) {
        return Promise.resolve({ rows: [{ 1: 1, schema: "main", name: "main.tbl" }] });
      }
      if (sql.includes("pragma_table_xinfo")) {
        const colCheck = params?.[params.length - 1];
        if (colCheck === "main.tbl.col") {
          return Promise.resolve({ rows: [{ name: "main.tbl.col" }] });
        }
        if (colCheck === "col") {
          return Promise.resolve({ rows: [{ name: "col" }] });
        }
        return Promise.resolve({ rows: [] });
      }
      return Promise.resolve({ rows: [{ type: "array" }] });
    });
    const typeTool = createJsonTypeTool(adapter);
    const res = (await typeTool.handler(
      { table: '"main.tbl"', column: "main.tbl.col" },
      ctx,
    )) as Record<string, unknown>;
    expect(res["success"]).toBe(true);
    expect(adapter.executeReadQuery).toHaveBeenCalledWith(
      expect.stringContaining('json_type("main.tbl.col", ?)'),
      expect.anything(),
    );
  });
});

// =============================================================================
// sqlite_json_array_append
// =============================================================================

describe("createJsonArrayAppendTool", () => {
  beforeEach(() => vi.clearAllMocks());

  it("should append value to JSON array", async () => {
    const adapter = createMockAdapter();
    adapter.executeWriteQuery.mockResolvedValue({ rowsAffected: 1 });
    const tool = createJsonArrayAppendTool(adapter);
    const result = (await tool.handler(
      {
        table: "users",
        column: "tags",
        path: "$",
        value: "new-tag",
        conditions: [{ column: "id", operator: "=", value: 1 }],
      },
      ctx,
    )) as any;
    if(!result.success) console.error(result.error); expect(result.success).toBe(true);
    expect(result.rowsAffected).toBe(1);
  });

  it("should handle path ending with ]", async () => {
    const adapter = createMockAdapter();
    adapter.executeWriteQuery.mockResolvedValue({ rowsAffected: 1 });
    const tool = createJsonArrayAppendTool(adapter);
    const result = (await tool.handler(
      {
        table: "users",
        column: "data",
        path: "$.items[0]",
        value: "x",
        conditions: [{ column: "id", operator: "=", value: 1 }],
      },
      ctx,
    )) as any;
    if(!result.success) console.error(result.error); expect(result.success).toBe(true);
  });

  it("should reject invalid path", async () => {
    const tool = createJsonArrayAppendTool(createMockAdapter());
    const result = (await tool.handler(
      {
        table: "users",
        column: "tags",
        path: "tags",
        value: "x",
        conditions: [{ column: "1", operator: "=", value: 1 }],
      },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
  });

  it("should reject undefined value", async () => {
    const tool = createJsonArrayAppendTool(createMockAdapter());
    const result = (await tool.handler(
      {
        table: "users",
        column: "tags",
        path: "$",
        conditions: [{ column: "1", operator: "=", value: 1 }],
      },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
    expect(result.error).toContain("value");
  });

  it("should handle write error", async () => {
    const adapter = createMockAdapter();
    adapter.executeWriteQuery.mockRejectedValue(new Error("fail"));
    const tool = createJsonArrayAppendTool(adapter);
    const result = (await tool.handler(
      {
        table: "t",
        column: "c",
        path: "$",
        value: 1,
        conditions: [{ column: "1", operator: "=", value: 1 }],
      },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
  });
});
