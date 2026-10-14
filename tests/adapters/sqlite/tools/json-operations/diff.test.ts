import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { setJsonbSupported } from "../../../../../src/adapters/sqlite/json-utils.js";
import { createJsonDiffTool } from "../../../../../src/adapters/sqlite/tools/json-operations/diff.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../../utils/test-adapter.js";
import type { RequestContext } from "../../../../../src/types/index.js";
import type { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";

describe("createJsonDiffTool", () => {
  let adapter: TestAdapter;
  let context: RequestContext;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({ type: "sqlite", connectionString: ":memory:" });

    // Create test table and data
    await adapter.executeWriteQuery(`
      CREATE TABLE test_json (id INTEGER PRIMARY KEY, data TEXT);
    `);

    await adapter.executeWriteQuery(`
      INSERT INTO test_json (id, data) VALUES 
      (1, '{"a": 1, "b": 2}'),
      (2, '{"a": 1, "b": 1}'),
      (3, '{"a": 3, "b": 4}'),
      (4, '{"a": {"nested": {"deep": [1,2,3]}}, "b": {"nested": {"deep": [1,2,3]}}}'),
      (5, '{"a": {"nested": {"deep": [1,2,3]}}, "b": {"nested": {"deep": [1,2,4]}}}'),
      (7, NULL),
      (8, '{"a": null, "b": null}'),
      (9, '{"a": 1, "b": "1"}');
    `);

    context = {} as RequestContext;
  });

  afterEach(async () => {
    await adapter.disconnect();
  });

  it("should diff two json paths", async () => {
    // Cast TestAdapter to SqliteAdapter for the tool
    const tool = createJsonDiffTool(adapter as unknown as SqliteAdapter);
    const result = (await tool.handler(
      {
        table: "test_json",
        column: "data",
        path1: "$.a",
        path2: "$.b",
        limit: 10,
      },
      context,
    )) as any;

    expect(result.success).toBe(true);
    expect(result.rowCount).toBe(8);

    // row 1: a=1, b=2
    expect(result.diffs[0].identical).toBe(false);
    expect(result.diffs[0].path1Value).toBe(1);
    expect(result.diffs[0].path2Value).toBe(2);

    // row 2: a=1, b=1
    expect(result.diffs[1].identical).toBe(true);
  });

  it("should filter to only differences if requested", async () => {
    const tool = createJsonDiffTool(adapter as unknown as SqliteAdapter);
    const result = (await tool.handler(
      {
        table: "test_json",
        column: "data",
        path1: "$.a",
        path2: "$.b",
        onlyDifferences: true,
        limit: 10,
      },
      context,
    )) as any;

    expect(result.success).toBe(true);
    expect(result.rowCount).toBe(4); // Rows 1, 3, 5, 9
    // Rows 1 and 3 are different
    expect(result.diffs[0].identical).toBe(false);
    expect(result.diffs[1].identical).toBe(false);
  });

  it("should enforce limit constraints", async () => {
    const tool = createJsonDiffTool(adapter as unknown as SqliteAdapter);

    // Test limit < 1
    const result = (await tool.handler(
      {
        table: "test_json",
        column: "data",
        path1: "$.a",
        path2: "$.b",
        limit: 0,
      },
      context,
    )) as any;

    expect(result.success).toBe(false);
    expect(result.error).toBeDefined();

    // Test MAX_LIMIT cap
    const resultMax = (await tool.handler(
      {
        table: "test_json",
        column: "data",
        path1: "$.a",
        path2: "$.b",
        limit: 1000,
      },
      context,
    )) as any;
    expect(resultMax.success).toBe(true);
  });

  it("should apply where clauses", async () => {
    const tool = createJsonDiffTool(adapter as unknown as SqliteAdapter);
    const result = (await tool.handler(
      {
        table: "test_json",
        column: "data",
        path1: "$.a",
        path2: "$.b",
        conditions: [{ column: "id", operator: "=", value: 1 }],
        limit: 10,
      },
      context,
    )) as any;

    expect(result.success).toBe(true);
    expect(result.rowCount).toBe(1);
    expect(result.diffs[0].path1Value).toBe(1);
  });

  it("should apply both where clauses and onlyDifferences", async () => {
    const tool = createJsonDiffTool(adapter as unknown as SqliteAdapter);
    const result = (await tool.handler(
      {
        table: "test_json",
        column: "data",
        path1: "$.a",
        path2: "$.b",
        conditions: [{ column: "id", operator: ">", value: 0 }],
        onlyDifferences: true,
        limit: 10,
      },
      context,
    )) as any;

    expect(result.success).toBe(true);
    expect(result.rowCount).toBe(4);
  });

  it("should support views and tables without rowid", async () => {
    await adapter.executeWriteQuery(`
      CREATE VIEW test_json_view AS SELECT id, data FROM test_json;
    `);

    const tool = createJsonDiffTool(adapter as unknown as SqliteAdapter);
    const result = (await tool.handler(
      {
        table: "test_json_view",
        column: "data",
        path1: "$.a",
        path2: "$.b",
        limit: 10,
      },
      context,
    )) as any;

    expect(result.success).toBe(true);
    expect(result.rowCount).toBe(8); // row 6 and 7 skipped if malformed or null? Wait, malformed might be skipped or included!
  });

  it("should gracefully handle deeply nested json and type mismatches", async () => {
    const tool = createJsonDiffTool(adapter as unknown as SqliteAdapter);
    const result = (await tool.handler(
      {
        table: "test_json",
        column: "data",
        path1: "$.a",
        path2: "$.b",
        limit: 20,
      },
      context,
    )) as any;

    expect(result.success).toBe(true);
    const r4 = result.diffs.find((d: any) => d.rowid === 4);
    expect(r4.identical).toBe(true);
    
    const r5 = result.diffs.find((d: any) => d.rowid === 5);
    expect(r5.identical).toBe(false);

    const r9 = result.diffs.find((d: any) => d.rowid === 9);
    expect(r9.identical).toBe(false); // 1 vs "1"
    
    // Check that NULL rows are handled
    const r7 = result.diffs.find((d: any) => d.rowid === 7);
    expect(r7).toBeDefined(); // NULL data is included
    expect(r7.identical).toBe(true);
    expect(r7.path1Value).toBeUndefined();
  });

  it("should fail gracefully on malformed JSON", async () => {
    await adapter.executeWriteQuery(`
      INSERT INTO test_json (id, data) VALUES (10, 'malformed_json_here');
    `);
    const tool = createJsonDiffTool(adapter as unknown as SqliteAdapter);
    const result = (await tool.handler(
      {
        table: "test_json",
        column: "data",
        path1: "$.a",
        path2: "$.b",
        limit: 10,
      },
      context,
    )) as any;

    expect(result.success).toBe(false);
    expect(result.code).toBe("MALFORMED_JSON");
  });

  it("should validate JSON path syntax and reject wildcards, negative indices, and [#]", async () => {
    const tool = createJsonDiffTool(adapter as unknown as SqliteAdapter);
    for (const badPath of [
      "no_dollar",
      "$.a[unclosed",
      "$..double",
      "$[*]",
      "$[-1]",
      "$[#]",
      "$.a\x00",
    ]) {
      const res1 = (await tool.handler(
        {
          table: "test_json",
          column: "data",
          path1: badPath,
          path2: "$.b",
        },
        context,
      )) as any;
      expect(res1.success).toBe(false);
      expect(res1.code).toBe("INVALID_JSON_PATH");
    }
  });

  it("should support parameter aliases, dotted/leading-dot tables, WITHOUT ROWID dotted PKs, and 64-bit integer precision", async () => {
    await adapter.executeWriteQuery(`
      CREATE TABLE "dot.diff_tbl" ("pk.a" TEXT, "pk.b" INTEGER, "my.doc" TEXT, PRIMARY KEY ("pk.a", "pk.b")) WITHOUT ROWID;
    `);
    await adapter.executeWriteQuery(`
      INSERT INTO "dot.diff_tbl" VALUES ('k1', 42, '{"a": 9007199254740992, "b": 9007199254740993}');
    `);
    await adapter.executeWriteQuery(`
      CREATE TABLE ".lead_diff" (path1_value TEXT PRIMARY KEY, doc TEXT) WITHOUT ROWID;
    `);
    await adapter.executeWriteQuery(`
      INSERT INTO ".lead_diff" VALUES ('pk_row_1', '{"x": 100, "y": 200}');
    `);

    const tool = createJsonDiffTool(adapter as unknown as SqliteAdapter);

    const dotRes = (await tool.handler(
      {
        tableName: "dot.diff_tbl",
        columnName: "my.doc",
        firstPath: "$.a",
        secondPath: "$.b",
        filter: { "pk.b": 42 },
        diffOnly: true,
      },
      context,
    )) as any;
    expect(dotRes.success).toBe(true);
    expect(dotRes.rowCount).toBe(1);
    expect(dotRes.diffs[0].rowid).toBe("k1-42");
    expect(dotRes.diffs[0].identical).toBe(false);
    expect(dotRes.diffs[0].path1Value).toBe("9007199254740992");
    expect(dotRes.diffs[0].path2Value).toBe("9007199254740993");

    const leadRes = (await tool.handler(
      {
        table: ".lead_diff",
        column: "doc",
        paths: ["$.x", "$.y"],
      },
      context,
    )) as any;
    expect(leadRes.success).toBe(true);
    expect(leadRes.rowCount).toBe(1);
    expect(leadRes.diffs[0].rowid).toBe("pk_row_1");
    expect(leadRes.diffs[0].path1Value).toBe(100);
    expect(leadRes.diffs[0].path2Value).toBe(200);
  });
});
