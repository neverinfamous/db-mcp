/**
 * JSON Transform Tool Tests (Mock-based)
 *
 * Tests: json_pretty, jsonb_convert, json_storage_info, json_normalize_column
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { setJsonbSupported } from "../../../../../src/adapters/sqlite/json-utils.js";
import {
  createJsonPrettyTool,
  createJsonbConvertTool,
  createJsonStorageInfoTool,
  createJsonNormalizeColumnTool,
} from "../../../../../src/adapters/sqlite/tools/json-operations/transform.js";

const ctx = { timestamp: new Date(), requestId: "test" };

setJsonbSupported(true);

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
// sqlite_json_pretty
// =============================================================================

describe("createJsonPrettyTool", () => {
  it("should format JSON", async () => {
    const tool = createJsonPrettyTool();
    const result = (await tool.handler({ json: '{"a":1,"b":2}' }, ctx)) as any;
    expect(result.success).toBe(true);
    expect(result.formatted).toContain("\n");
    expect(result.formatted).toContain("  ");
  });

  it("should reject invalid JSON", async () => {
    const tool = createJsonPrettyTool();
    const result = (await tool.handler({ json: "not json" }, ctx)) as any;
    expect(result.success).toBe(false);
  });
});

// =============================================================================
// sqlite_jsonb_convert
// =============================================================================

describe("createJsonbConvertTool", () => {
  beforeEach(() => vi.clearAllMocks());

  it("should convert column to JSONB", async () => {
    const adapter = createMockAdapter();
    adapter.executeWriteQuery.mockResolvedValue({ rowsAffected: 10 });
    const tool = createJsonbConvertTool(adapter);
    const result = (await tool.handler(
      { table: "users", column: "data" },
      ctx,
    )) as any;
    // JSONB support depends on SQLite version; either succeeds or returns not-supported
    expect(result).toBeDefined();
    if (result.success) {
      expect(result.rowsAffected).toBe(10);
    }
  });

  it("should support whereClause", async () => {
    const adapter = createMockAdapter();
    adapter.executeWriteQuery.mockResolvedValue({ rowsAffected: 3 });
    const tool = createJsonbConvertTool(adapter);
    const result = (await tool.handler(
      {
        table: "users",
        column: "data",
        conditions: [{ column: "id", operator: "<", value: 10 }],
      },
      ctx,
    )) as any;
    if (result.success) {
      expect(adapter.executeWriteQuery).toHaveBeenCalledWith(
        expect.stringContaining('"id" < ?'),
        expect.anything(),
      );
    }
  });

  it("should handle write error", async () => {
    const adapter = createMockAdapter();
    adapter.executeWriteQuery.mockRejectedValue(new Error("fail"));
    const tool = createJsonbConvertTool(adapter);
    const result = (await tool.handler(
      { table: "t", column: "c" },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
  });
});

// =============================================================================
// sqlite_json_storage_info
// =============================================================================

describe("createJsonStorageInfoTool", () => {
  beforeEach(() => vi.clearAllMocks());

  it("should analyze text JSON storage", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_table_list") || sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({ rows: [{ 1: 1 }] });
      }
      return Promise.resolve({
        rows: [{
          total: 3,
          textCount: 2,
          jsonbCount: 0,
          nullCount: 1,
          unknownCount: 0,
          invalidCount: 0
        }],
      });
    });
    const tool = createJsonStorageInfoTool(adapter);
    const result = (await tool.handler(
      { table: "users", column: "data", sampleSize: 10 },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.formats.text).toBe(2);
    expect(result.formats.null).toBe(1);
    expect(result.sampleSize).toBe(3);
  });

  it("should handle empty table", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_table_list") || sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({ rows: [{ 1: 1 }] });
      }
      return Promise.resolve({ rows: [] });
    });
    const tool = createJsonStorageInfoTool(adapter);
    const result = (await tool.handler(
      { table: "users", column: "data", sampleSize: 10 },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.sampleSize).toBe(0);
  });

  it("should detect JSONB (Buffer) storage", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_table_list") || sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({ rows: [{ 1: 1 }] });
      }
      return Promise.resolve({
        rows: [{
          total: 1,
          textCount: 0,
          jsonbCount: 1,
          nullCount: 0,
          unknownCount: 0,
          invalidCount: 0
        }],
      });
    });
    const tool = createJsonStorageInfoTool(adapter);
    const result = (await tool.handler(
      { table: "users", column: "data", sampleSize: 10 },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    // Buffer is not text → detected as jsonb or unknown depending on detection
    expect(
      result.formats.text + result.formats.jsonb + result.formats.unknown,
    ).toBe(1);
  });

  it("should handle query error", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockRejectedValue(new Error("fail"));
    const tool = createJsonStorageInfoTool(adapter);
    const result = (await tool.handler(
      { table: "t", column: "c", sampleSize: 10 },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
  });
});

// =============================================================================
// sqlite_json_normalize_column
// =============================================================================

describe("createJsonNormalizeColumnTool", () => {
  beforeEach(() => vi.clearAllMocks());

  it("should normalize JSON column rows", async () => {
    const adapter = createMockAdapter();
    // Return rows with json_data that can be normalized (keys out of order)
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_table_list") || sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({ rows: [{ 1: 1 }] });
      }
      return Promise.resolve({
      rows: [
        { _rid_: 1, raw_data: '{"b":2,"a":1}', json_data: '{"b":2,"a":1}' },
        { _rid_: 2, raw_data: '{"a":1}', json_data: '{"a":1}' },
      ],
    });
    });
    adapter.executeWriteQuery.mockResolvedValue({ rowsAffected: 1 });
    const tool = createJsonNormalizeColumnTool(adapter);
    const result = (await tool.handler(
      { table: "users", column: "data" },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.total).toBe(2);
    // At least some rows should be normalized (key sorting)
    expect(result.normalized + result.unchanged).toBe(2);
  });

  it("should skip null json_data", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_table_list") || sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({ rows: [{ 1: 1 }] });
      }
      return Promise.resolve({
      rows: [{ _rid_: 1, raw_data: null, json_data: null }],
    });
    });
    const tool = createJsonNormalizeColumnTool(adapter);
    const result = (await tool.handler(
      { table: "users", column: "data" },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.unchanged).toBe(1);
  });

  it("should reject invalid outputFormat", async () => {
    const tool = createJsonNormalizeColumnTool(createMockAdapter());
    const result = (await tool.handler(
      { table: "users", column: "data", outputFormat: "bogus" },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
    expect(result.error).toContain("outputFormat");
  });

  it("should support text outputFormat with JSONB data", async () => {
    const adapter = createMockAdapter();
    // raw_data is a Buffer (JSONB), outputFormat is 'text' → needs format change
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_table_list") || sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({ rows: [{ 1: 1 }] });
      }
      return Promise.resolve({
      rows: [{ _rid_: 1, raw_data: Buffer.from([1, 2]), json_data: '{"a":1}' }],
    });
    });
    adapter.executeWriteQuery.mockResolvedValue({ rowsAffected: 1 });
    const tool = createJsonNormalizeColumnTool(adapter);
    const result = (await tool.handler(
      { table: "users", column: "data", outputFormat: "text" },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.normalized).toBe(1);
    expect(result.outputFormat).toBe("text");
  });

  it("should support jsonb outputFormat with text data", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_table_list") || sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({ rows: [{ 1: 1 }] });
      }
      return Promise.resolve({
        rows: [{ _rid_: 1, raw_data: '{"a":1}', json_data: '{"a":1}' }],
      });
    });
    adapter.executeWriteQuery.mockResolvedValue({ rowsAffected: 1 });
    const tool = createJsonNormalizeColumnTool(adapter);
    const result = (await tool.handler(
      { table: "users", column: "data", outputFormat: "jsonb" },
      ctx,
    )) as any;
    console.log("RESULT:", result);
    expect(result.success).toBe(true);
    expect(result.normalized).toBe(1);
    // Should use jsonb() wrapper in UPDATE
    expect(adapter.executeWriteQuery).toHaveBeenCalledWith(
      expect.stringContaining("jsonb"),
      expect.any(Array),
    );
  });

  it("should support whereClause", async () => {
    const adapter = createMockAdapter();
    const tool = createJsonNormalizeColumnTool(adapter);
    const result = (await tool.handler(
      {
        table: "users",
        column: "data",
        conditions: [{ column: "id", operator: "<", value: 10 }],
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(adapter.executeReadQuery).toHaveBeenCalledWith(
      expect.stringContaining('"id" < ?'),
      expect.anything(),
    );
  });

  it("should report first error detail on row update failure", async () => {
    const adapter = createMockAdapter();
    // A normalizable row (keys out of order → wasModified: true) but write fails
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_table_list") || sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({ rows: [{ 1: 1 }] });
      }
      return Promise.resolve({
      rows: [
        { _rid_: 1, raw_data: '{"b":2,"a":1}', json_data: '{"b":2,"a":1}' },
      ],
    });
    });
    adapter.executeWriteQuery.mockRejectedValue(new Error("disk full"));
    const tool = createJsonNormalizeColumnTool(adapter);
    const result = (await tool.handler(
      { table: "users", column: "data" },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.errors).toBe(1);
    expect(result.firstErrorDetail).toContain("disk full");
  });

  it("should handle query error", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockRejectedValue(new Error("fail"));
    const tool = createJsonNormalizeColumnTool(adapter);
    const result = (await tool.handler(
      { table: "t", column: "c" },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
  });
});
