/**
 * JSON Security Scan Tool Tests (Mock-based)
 *
 * Tests: sqlite_json_security_scan
 */

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { setJsonbSupported } from "../../../../../src/adapters/sqlite/json-utils.js";
import { createJsonSecurityScanTool } from "../../../../../src/adapters/sqlite/tools/json-operations/security.js";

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
    executeQuery: executeReadQuery,
  } as any;
}

// =============================================================================
// sqlite_json_security_scan
// =============================================================================

describe("createJsonSecurityScanTool", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => clearToolScopes());

  it("should return low risk for clean data", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_table_list") || sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({ rows: [{ 1: 1 }] });
      }
      return Promise.resolve({
      rows: [
        { json_data: '{"name": "Alice", "age": 30}' },
        { json_data: '{"name": "Bob", "age": 25}' },
      ],
    });
    });
    const tool = createJsonSecurityScanTool(adapter);
    const result = (await tool.handler(
      { table: "users", column: "data" },
      ctx,
    )) as any;
    if (!result.success) console.error(result.error); expect(result.success).toBe(true);
    expect(result.riskLevel).toBe("low");
    expect(result.scannedRows).toBe(2);
    expect(result.issues).toBeUndefined();
  });

  it("should detect sensitive key names", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_table_list") || sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({ rows: [{ 1: 1 }] });
      }
      return Promise.resolve({
      rows: [
        { json_data: '{"password": "secret123", "name": "Alice"}' },
        { json_data: '{"password": "pass456", "token": "abc"}' },
      ],
    });
    });
    const tool = createJsonSecurityScanTool(adapter);
    const result = (await tool.handler(
      { table: "users", column: "data" },
      ctx,
    )) as any;
    if (!result.success) console.error(result.error); expect(result.success).toBe(true);
    expect(result.riskLevel).not.toBe("low");
    expect(result.issues).toBeDefined();

    const passwordIssue = result.issues.find(
      (i: any) => i.type === "sensitive_key" && i.key === "$.password",
    );
    expect(passwordIssue).toBeDefined();
    expect(passwordIssue.count).toBe(2);

    const tokenIssue = result.issues.find(
      (i: any) => i.type === "sensitive_key" && i.key === "$.token",
    );
    expect(tokenIssue).toBeDefined();
    expect(tokenIssue.count).toBe(1);
  });

  it("should detect sensitive keys case-insensitively", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_table_list") || sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({ rows: [{ 1: 1 }] });
      }
      return Promise.resolve({
      rows: [{ json_data: '{"API_KEY": "abc123", "SSN": "111-22-3333"}' }],
    });
    });
    const tool = createJsonSecurityScanTool(adapter);
    const result = (await tool.handler(
      { table: "users", column: "data" },
      ctx,
    )) as any;
    if (!result.success) console.error(result.error); expect(result.success).toBe(true);
    expect(result.issues).toBeDefined();
    expect(result.issues.length).toBeGreaterThanOrEqual(2);

    const apiKeyIssue = result.issues.find(
      (i: any) => i.type === "sensitive_key" && i.key === "$.API_KEY",
    );
    expect(apiKeyIssue).toBeDefined();

    const ssnIssue = result.issues.find(
      (i: any) => i.type === "sensitive_key" && i.key === "$.SSN",
    );
    expect(ssnIssue).toBeDefined();
  });

  it("should detect SQL injection patterns in values", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_table_list") || sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({ rows: [{ 1: 1 }] });
      }
      return Promise.resolve({
      rows: [
        {
          json_data:
            '{"query": "SELECT * FROM users WHERE id = 1; DROP TABLE users"}',
        },
      ],
    });
    });
    const tool = createJsonSecurityScanTool(adapter);
    const result = (await tool.handler(
      { table: "data", column: "payload" },
      ctx,
    )) as any;
    if (!result.success) console.error(result.error); expect(result.success).toBe(true);
    expect(result.issues).toBeDefined();

    const sqlIssue = result.issues.find(
      (i: any) => i.type === "sql_injection_pattern",
    );
    expect(sqlIssue).toBeDefined();
    expect(sqlIssue.key).toBe("$.query");
  });

  it("should detect XSS patterns in values", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_table_list") || sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({ rows: [{ 1: 1 }] });
      }
      return Promise.resolve({
      rows: [
        {
          json_data: '{"bio": "<script>alert(\\"xss\\")</script>"}',
        },
      ],
    });
    });
    const tool = createJsonSecurityScanTool(adapter);
    const result = (await tool.handler(
      { table: "profiles", column: "data" },
      ctx,
    )) as any;
    if (!result.success) console.error(result.error); expect(result.success).toBe(true);
    expect(result.issues).toBeDefined();

    const xssIssue = result.issues.find((i: any) => i.type === "xss_pattern");
    expect(xssIssue).toBeDefined();
    expect(xssIssue.key).toBe("$.bio");
  });

  it("should calculate risk levels correctly", async () => {
    const adapter = createMockAdapter();
    // 3+ issues → "high"
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_table_list") || sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({ rows: [{ 1: 1 }] });
      }
      return Promise.resolve({
      rows: [
        {
          json_data: JSON.stringify({
            password: "secret",
            token: "abc",
            ssn: "111-22-3333",
            query: "SELECT * FROM users",
          }),
        },
      ],
    });
    });
    const tool = createJsonSecurityScanTool(adapter);
    const result = (await tool.handler(
      { table: "data", column: "doc" },
      ctx,
    )) as any;
    if (!result.success) console.error(result.error); expect(result.success).toBe(true);
    expect(result.riskLevel).toBe("high");
    expect(result.issues.length).toBeGreaterThanOrEqual(3);
  });

  it("should return medium risk for 1-2 issues", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_table_list") || sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({ rows: [{ 1: 1 }] });
      }
      return Promise.resolve({
      rows: [{ json_data: '{"password": "secret", "name": "Alice"}' }],
    });
    });
    const tool = createJsonSecurityScanTool(adapter);
    const result = (await tool.handler(
      { table: "users", column: "data" },
      ctx,
    )) as any;
    if (!result.success) console.error(result.error); expect(result.success).toBe(true);
    expect(result.riskLevel).toBe("medium");
  });

  it("should handle empty table gracefully", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_table_list") || sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({ rows: [{ 1: 1 }] });
      }
      return Promise.resolve({ rows: [] });
    });
    const tool = createJsonSecurityScanTool(adapter);
    const result = (await tool.handler(
      { table: "empty_table", column: "data" },
      ctx,
    )) as any;
    if (!result.success) console.error(result.error); expect(result.success).toBe(true);
    expect(result.scannedRows).toBe(0);
    expect(result.riskLevel).toBe("low");
    expect(result.issues).toBeUndefined();
  });

  it("should skip NULL json_data rows", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_table_list") || sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({ rows: [{ 1: 1 }] });
      }
      return Promise.resolve({
      rows: [{ json_data: null }, { json_data: '{"name": "clean"}' }],
    });
    });
    const tool = createJsonSecurityScanTool(adapter);
    const result = (await tool.handler(
      { table: "data", column: "doc" },
      ctx,
    )) as any;
    if (!result.success) console.error(result.error); expect(result.success).toBe(true);
    expect(result.scannedRows).toBe(2);
    expect(result.riskLevel).toBe("low");
  });

  it("should skip invalid JSON without crashing", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_table_list") || sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({ rows: [{ 1: 1 }] });
      }
      return Promise.resolve({
      rows: [
        { json_data: "not valid json" },
        { json_data: '{"name": "valid"}' },
      ],
    });
    });
    const tool = createJsonSecurityScanTool(adapter);
    const result = (await tool.handler(
      { table: "data", column: "doc" },
      ctx,
    )) as any;
    if (!result.success) console.error(result.error); expect(result.success).toBe(true);
    // Should not crash — unparseable rows are logged as malformed_json issues
    expect(result.riskLevel).toBe("medium");
    expect(result.issues).toBeDefined();
    expect(result.issues[0].type).toBe("malformed_json");
  });

  it("should skip non-object JSON (arrays)", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_table_list") || sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({ rows: [{ 1: 1 }] });
      }
      return Promise.resolve({
      rows: [
        { json_data: '["password", "token"]' },
        { json_data: "42" },
        { json_data: '"just a string"' },
      ],
    });
    });
    const tool = createJsonSecurityScanTool(adapter);
    const result = (await tool.handler(
      { table: "data", column: "doc" },
      ctx,
    )) as any;
    if (!result.success) console.error(result.error); expect(result.success).toBe(true);
    // Arrays/primitives have no key-value pairs to scan
    expect(result.riskLevel).toBe("low");
  });

  it("should pass whereClause to the SQL query", async () => {
    const adapter = createMockAdapter();
    const tool = createJsonSecurityScanTool(adapter);
    await tool.handler(
      {
        table: "users",
        column: "data",
        conditions: [{ column: "active", operator: "=", value: 1 }],
      },
      ctx,
    );
    expect(adapter.executeReadQuery).toHaveBeenCalledWith(
      expect.stringContaining('"active" = ?'),
      expect.anything(),
    );
  });

  it("should respect sampleSize parameter", async () => {
    const adapter = createMockAdapter();
    const tool = createJsonSecurityScanTool(adapter);
    await tool.handler({ table: "users", column: "data", sampleSize: 50 }, ctx);
    expect(adapter.executeReadQuery).toHaveBeenCalledWith(
      expect.stringContaining("LIMIT 50"),
      expect.anything(),
    );
  });

  it("should return success: false on query error", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockRejectedValue(new Error("table not found"));
    const tool = createJsonSecurityScanTool(adapter);
    const result = (await tool.handler(
      { table: "missing", column: "data" },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
  });

  it("should return success: false on missing required params", async () => {
    const adapter = createMockAdapter();
    const tool = createJsonSecurityScanTool(adapter);
    const result = (await tool.handler({}, ctx)) as any;
    expect(result.success).toBe(false);
  });

  it("should only scan string values for injection/XSS", async () => {
    const adapter = createMockAdapter();
    // Numeric and boolean values should not be scanned for patterns
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_table_list") || sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({ rows: [{ 1: 1 }] });
      }
      return Promise.resolve({
      rows: [
        {
          json_data: JSON.stringify({
            count: 42,
            active: true,
            tags: ["safe"],
            nested: { key: "value" },
          }),
        },
      ],
    });
    });
    const tool = createJsonSecurityScanTool(adapter);
    const result = (await tool.handler(
      { table: "data", column: "doc" },
      ctx,
    )) as any;
    if (!result.success) console.error(result.error); expect(result.success).toBe(true);
    expect(result.riskLevel).toBe("low");
  });

  it("should detect multiple issue types in the same row", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_table_list") || sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        return Promise.resolve({ rows: [{ 1: 1 }] });
      }
      return Promise.resolve({
      rows: [
        {
          json_data: JSON.stringify({
            password: "secret",
            bio: '<script>alert("xss")</script>',
            input: "SELECT * FROM admin WHERE 1=1",
          }),
        },
      ],
    });
    });
    const tool = createJsonSecurityScanTool(adapter);
    const result = (await tool.handler(
      { table: "data", column: "doc" },
      ctx,
    )) as any;
    if (!result.success) console.error(result.error); expect(result.success).toBe(true);
    expect(result.riskLevel).toBe("high");

    const types = result.issues.map((i: any) => i.type);
    expect(types).toContain("sensitive_key");
    expect(types).toContain("xss_pattern");
    expect(types).toContain("sql_injection_pattern");
  });

  it("should detect multiline SQL and command injection and handle ReDoS-like inputs rapidly", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (
        sql.includes("pragma_table_list") ||
        sql.includes("pragma_table_info") ||
        sql.includes("pragma_table_xinfo")
      ) {
        return Promise.resolve({
          rows: [{ name: "dot.scan_tbl", cid: 0 }],
        });
      }
      return Promise.resolve({
        rows: [
          {
            json_data: JSON.stringify({
              sqlMulti: "SELECT *\nFROM users",
              cmdMulti: ";\ncat /etc/passwd",
              longUnion: `UNION ${"A".repeat(5000)}`,
              longSelect: `SELECT ${"B".repeat(5000)}`,
            }),
          },
        ],
      });
    });
    const tool = createJsonSecurityScanTool(adapter);
    const start = Date.now();
    const result = (await tool.handler(
      {
        tableName: "dot.scan_tbl",
        col: "dot.scan_tbl.my_doc",
        limit: 25,
        filter: { id: 1 },
      },
      ctx,
    )) as any;
    const elapsed = Date.now() - start;
    expect(result.success).toBe(true);
    expect(elapsed).toBeLessThan(500);
    const types = result.issues.map((i: any) => i.type);
    expect(types).toContain("sql_injection_pattern");
    expect(types).toContain("cmd_injection_pattern");
  });

  it("should allow rowid/_rowid_/oid conditions without failing column validation and validate Code Mode positional sampleSize", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string, params?: unknown[]) => {
      if (sql.includes("pragma_table_list")) {
        if (params?.includes("dot.scan_tbl")) {
          return Promise.resolve({
            rows: [{ schema: "main", name: "dot.scan_tbl" }],
          });
        }
        return Promise.resolve({ rows: [] });
      }
      if (sql.includes("pragma_table_info") || sql.includes("pragma_table_xinfo")) {
        // Only return "my_doc" column, NOT "rowid" or "_rowid_"
        if (params?.includes("my_doc")) {
          return Promise.resolve({ rows: [{ 1: 1, name: "my_doc", cid: 0 }] });
        }
        return Promise.resolve({ rows: [] });
      }
      return Promise.resolve({
        rows: [{ json_data: '{"name": "Alice"}' }],
      });
    });

    const tool = createJsonSecurityScanTool(adapter);
    const rowidRes = (await tool.handler(
      {
        table: "dot.scan_tbl",
        column: "my_doc",
        conditions: [
          { column: "rowid", operator: "=", value: 1 },
          { column: "dot.scan_tbl._rowid_", operator: "=", value: 1 },
        ],
      },
      ctx,
    )) as any;
    expect(rowidRes.success).toBe(true);
    expect(rowidRes.scannedRows).toBe(1);

    const { SqliteApi } = await import("../../../../../src/codemode/api.js");
    const api = new SqliteApi([tool]);
    const invalidSampleRes = (await api.json["securityScan"]?.(
      "dot.scan_tbl",
      "my_doc",
      "abc",
    )) as any;
    expect(invalidSampleRes.success).toBe(false);
    expect(invalidSampleRes.code).toBe("VALIDATION_ERROR");

    const nanSampleRes = (await api.json["securityScan"]?.(
      "dot.scan_tbl",
      "my_doc",
      "NaN",
    )) as any;
    expect(nanSampleRes.success).toBe(false);
    expect(nanSampleRes.code).toBe("VALIDATION_ERROR");

    const simpleTblInvalidSampleRes = (await api.json["securityScan"]?.(
      "users",
      "my_doc",
      "abc",
    )) as any;
    expect(simpleTblInvalidSampleRes.success).toBe(false);
    expect(simpleTblInvalidSampleRes.code).toBe("VALIDATION_ERROR");

    const directArrFail = (await tool.handler(
      {
        table: ["dot.scan_tbl"],
        field: ["my_doc"],
      },
      ctx,
    )) as any;
    expect(directArrFail.success).toBe(false);
    expect(directArrFail.code).toBe("VALIDATION_ERROR");

    const literalPrefixedRes = (await tool.handler(
      {
        table: ["dot.scan_tbl"],
        field: ["my_doc"],
      },
      { ...ctx, isCodeMode: true },
    )) as any;
    expect(literalPrefixedRes.success).toBe(true);
    expect(literalPrefixedRes.scannedRows).toBe(1);
  });

  it("should detect injection patterns in JSON object keys and unclosed-quote SQLi tautologies", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (
        sql.includes("pragma_table_list") ||
        sql.includes("pragma_table_info") ||
        sql.includes("pragma_table_xinfo")
      ) {
        return Promise.resolve({ rows: [{ 1: 1 }] });
      }
      return Promise.resolve({
        rows: [
          {
            json_data: JSON.stringify({
              "<script>alert(1)</script>": 1,
              "x'; DROP TABLE y--": 2,
              "; cat /etc/passwd": 3,
              login: "admin' OR '1'='1",
              "<iframe src=x>": "<iframe src=y>",
            }),
          },
        ],
      });
    });

    const tool = createJsonSecurityScanTool(adapter);
    const result = (await tool.handler(
      { table: "users", column: "data" },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.riskLevel).toBe("high");
    expect(result.issues).toEqual(
      expect.arrayContaining([
        { type: "xss_pattern", key: "$.<script>alert(1)</script>", count: 1 },
        {
          type: "sql_injection_pattern",
          key: "$.x'; DROP TABLE y--",
          count: 1,
        },
        {
          type: "cmd_injection_pattern",
          key: "$.; cat /etc/passwd",
          count: 1,
        },
        { type: "sql_injection_pattern", key: "$.login", count: 1 },
        { type: "xss_pattern", key: "$.<iframe src=x>", count: 1 },
      ]),
    );
  });
});

