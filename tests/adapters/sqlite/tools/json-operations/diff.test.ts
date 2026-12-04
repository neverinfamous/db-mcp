import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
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
    clearToolScopes();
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
    )) as Record<string, unknown>;
    expect(leadRes.success).toBe(true);
    expect(leadRes.rowCount).toBe(1);
    const leadDiffs = leadRes.diffs as Array<Record<string, unknown>>;
    expect(leadDiffs[0]?.rowid).toBe("pk_row_1");
    expect(leadDiffs[0]?.path1Value).toBe(100);
    expect(leadDiffs[0]?.path2Value).toBe(200);
  });

  it("should handle literal table-prefixed columns, 3-part column targets, nested 64-bit integers, integer-vs-real at 2^53, and shadowed rowid columns", async () => {
    await adapter.executeWriteQuery(`CREATE TABLE "t" ("t.doc" TEXT);`);
    await adapter.executeWriteQuery(`
      INSERT INTO "t" VALUES (
        '{"nested1": {"big": 9007199254740993}, "nested2": {"big": "__BIGINT_9007199254740993__"}, "int53": 9007199254740992, "real53": 9007199254740992.0}'
      );
    `);
    await adapter.executeWriteQuery(
      `CREATE TABLE "shadow_rowid_tbl" (rowid BLOB, doc TEXT);`,
    );
    await adapter.executeWriteQuery(
      `INSERT INTO "shadow_rowid_tbl" VALUES (X'CAFE', '{"a": 1, "b": 2, "int53": 9007199254740992, "real53": 9007199254740992.0}');`,
    );

    const tool = createJsonDiffTool(adapter as unknown as SqliteAdapter);

    // 1. Literal table-prefixed column + nested 64-bit integer vs sentinel string
    const nestedRes = (await tool.handler(
      {
        table: "t",
        column: "t.doc",
        path1: "$.nested1",
        path2: "$.nested2",
      },
      context,
    )) as Record<string, unknown>;
    expect(nestedRes.success).toBe(true);
    const nestedDiffs = nestedRes.diffs as Array<Record<string, unknown>>;
    expect(nestedDiffs[0]?.identical).toBe(false);
    expect(nestedDiffs[0]?.path1Value).toEqual({ big: "9007199254740993" });
    expect(nestedDiffs[0]?.path2Value).toEqual({
      big: "__BIGINT_9007199254740993__",
    });

    // 2. 3-part column target + integer vs real at 2^53 (9007199254740992 vs 9007199254740992.0)
    const intRealRes = (await tool.handler(
      {
        table: "shadow_rowid_tbl",
        column: "main.shadow_rowid_tbl.doc",
        path1: "$.int53",
        path2: "$.real53",
      },
      context,
    )) as Record<string, unknown>;
    expect(intRealRes.success).toBe(true);
    const intRealDiffs = intRealRes.diffs as Array<Record<string, unknown>>;
    expect(intRealDiffs[0]?.identical).toBe(true);

    // 3. Keyless table with shadowed BLOB rowid column falls back to _rowid_
    const shadowRes = (await tool.handler(
      {
        table: "shadow_rowid_tbl",
        column: "doc",
        path1: "$.a",
        path2: "$.b",
      },
      context,
    )) as Record<string, unknown>;
    expect(shadowRes.success).toBe(true);
    const shadowDiffs = shadowRes.diffs as Array<Record<string, unknown>>;
    expect(shadowDiffs[0]?.rowid).toBe(1);
    expect(shadowDiffs[0]?.identical).toBe(false);
  });

  it("should pre-validate rowid conditions on WITHOUT ROWID tables and views", async () => {
    await adapter.executeWriteQuery(
      `CREATE TABLE "no_rowid_diff" (k TEXT PRIMARY KEY, doc TEXT) WITHOUT ROWID;`,
    );
    await adapter.executeWriteQuery(
      `INSERT INTO "no_rowid_diff" VALUES ('r1', '{"a": 1, "b": 2}');`,
    );

    const tool = createJsonDiffTool(adapter as unknown as SqliteAdapter);
    const badRowidCond = (await tool.handler(
      {
        table: "no_rowid_diff",
        column: "doc",
        path1: "$.a",
        path2: "$.b",
        conditions: [{ column: "rowid", operator: "=", value: 1 }],
      },
      context,
    )) as Record<string, unknown>;
    expect(badRowidCond.success).toBe(false);
    expect(badRowidCond.code).toBe("COLUMN_NOT_FOUND");
  });

  it("should preserve >64-bit JSON integers, 64-bit rowid/PK/id values, view rowid columns, and quote-aware CSV paths", async () => {
    const { createSqliteApi } = await import(
      "../../../../../src/codemode/api.js"
    );
    await adapter.executeWriteQuery(`
      INSERT INTO test_json (id, data) VALUES
      (9007199254740993, '{"a": 100000000000000000000, "b": 100000000000000000001, "a,b": 10, "c,d": 20}');
    `);
    await adapter.executeWriteQuery(`
      CREATE VIEW view_with_rowid_col AS SELECT id AS rowid, data FROM test_json WHERE id = 9007199254740993;
    `);

    const tool = createJsonDiffTool(adapter as unknown as SqliteAdapter);

    // 1. >64-bit integers at top level with onlyDifferences: true and 64-bit rowid preservation
    const bigIntDiff = (await tool.handler(
      {
        table: "test_json",
        column: "data",
        path1: "$.a",
        path2: "$.b",
        conditions: { id: "9007199254740993" },
        onlyDifferences: true,
      },
      context,
    )) as Record<string, unknown>;
    expect(bigIntDiff.success).toBe(true);
    const bigDiffs = bigIntDiff.diffs as Array<Record<string, unknown>>;
    expect(bigDiffs).toHaveLength(1);
    expect(bigDiffs[0]?.rowid).toBe("9007199254740993");
    expect(bigDiffs[0]?.identical).toBe(false);
    expect(bigDiffs[0]?.path1Value).toBe("100000000000000000000");
    expect(bigDiffs[0]?.path2Value).toBe("100000000000000000001");

    // 2. View with explicit 'rowid' column preserves 64-bit rowid fallback
    const viewDiff = (await tool.handler(
      {
        table: "view_with_rowid_col",
        column: "data",
        paths: '$."a,b", $."c,d"',
      },
      context,
    )) as Record<string, unknown>;
    expect(viewDiff.success).toBe(true);
    const viewDiffs = viewDiff.diffs as Array<Record<string, unknown>>;
    expect(viewDiffs).toHaveLength(1);
    expect(viewDiffs[0]?.rowid).toBe("9007199254740993");
    expect(viewDiffs[0]?.path1Value).toBe(10);
    expect(viewDiffs[0]?.path2Value).toBe(20);
    expect(viewDiffs[0]?.identical).toBe(false);

    // 3. Code Mode positional CSV paths (with and without quoted commas)
    const api = createSqliteApi([tool], context);
    const jsonApi = api.createSandboxBindings()["json"] as Record<
      string,
      (...args: unknown[]) => Promise<Record<string, unknown>>
    >;
    const diffFn = jsonApi["diff"];
    expect(diffFn).toBeDefined();
    if (!diffFn) return;
    const cmQuotedCsv = await diffFn(
      "test_json",
      "data",
      '$."a,b", $."c,d"',
      { id: "9007199254740993" },
    );
    expect(cmQuotedCsv.success).toBe(true);
    const cmDiffs = cmQuotedCsv.diffs as Array<Record<string, unknown>>;
    expect(cmDiffs[0]?.path1Value).toBe(10);
    expect(cmDiffs[0]?.path2Value).toBe(20);

    // 4. Code Mode schema-first 3-arg call with options object containing column
    const cmSchema3Arg = await diffFn("main", "test_json", {
      column: "data",
      path1: '$."a,b"',
      path2: '$."c,d"',
      conditions: { id: "9007199254740993" },
    });
    expect(cmSchema3Arg.success).toBe(true);
    const cmSchemaDiffs = cmSchema3Arg.diffs as Array<Record<string, unknown>>;
    expect(cmSchemaDiffs[0]?.path1Value).toBe(10);
    expect(cmSchemaDiffs[0]?.path2Value).toBe(20);
  });

  it("should preserve precision for >53-bit reals, fractional unsafe reals, and overflowing floats", async () => {
    await adapter.executeWriteQuery(`
      INSERT INTO test_json (id, data) VALUES
      (101, '{"p1": 9007199254740992, "p2": 9007199254740993.0}'),
      (102, '{"p1": 9007199254740992, "p2": 9007199254740992.0}'),
      (103, '{"p1": 9007199254740992, "p2": 9007199254740992.5}'),
      (104, '{"p1": 1e400, "p2": 1e309}'),
      (105, '{"p1": 1e400, "p2": 1.0e+400}'),
      (106, '{"p1": {"n": 9007199254740992}, "p2": {"n": 9007199254740993.0}}'),
      (107, '{"p1": {"n": {"__mcp_raw_num__": "1e400"}}, "p2": {"n": 1e400}}');
    `);

    const tool = createJsonDiffTool(adapter as unknown as SqliteAdapter);
    const res = (await tool.handler(
      {
        table: "test_json",
        column: "data",
        path1: "$.p1",
        path2: "$.p2",
        whereClause: "id >= 101 AND id <= 107",
      },
      context,
    )) as Record<string, unknown>;
    expect(res.success).toBe(true);
    const diffs = res.diffs as Array<Record<string, unknown>>;
    expect(diffs).toHaveLength(7);

    // 101: 9007199254740992 vs 9007199254740993.0 -> not identical
    expect(diffs[0]?.identical).toBe(false);
    expect(diffs[0]?.path1Value).toBe("9007199254740992");
    expect(diffs[0]?.path2Value).toBe("9007199254740993.0");

    // 102: 9007199254740992 vs 9007199254740992.0 -> identical
    expect(diffs[1]?.identical).toBe(true);

    // 103: 9007199254740992 vs 9007199254740992.5 -> not identical
    expect(diffs[2]?.identical).toBe(false);
    expect(diffs[2]?.path2Value).toBe("9007199254740992.5");

    // 104: 1e400 vs 1e309 -> not identical
    expect(diffs[3]?.identical).toBe(false);
    expect(diffs[3]?.path1Value).toBe("1e400");
    expect(diffs[3]?.path2Value).toBe("1e309");

    // 105: 1e400 vs 1.0e+400 -> identical
    expect(diffs[4]?.identical).toBe(true);

    // 106: nested object {"n": 9007199254740992} vs {"n": 9007199254740993.0} -> not identical
    expect(diffs[5]?.identical).toBe(false);

    // 107: user object containing {"__mcp_raw_num__": "1e400"} vs overflowing float 1e400 -> not identical
    expect(diffs[6]?.identical).toBe(false);

    // Verify onlyDifferences: true includes rows 101, 103, 104, 106, 107 and excludes 102, 105
    const diffOnlyRes = (await tool.handler(
      {
        table: "test_json",
        column: "data",
        path1: "$.p1",
        path2: "$.p2",
        whereClause: "id >= 101 AND id <= 107",
        onlyDifferences: true,
      },
      context,
    )) as Record<string, unknown>;
    expect(diffOnlyRes.success).toBe(true);
    const diffOnlyRows = diffOnlyRes.diffs as Array<Record<string, unknown>>;
    expect(diffOnlyRows.map((d) => d.rowid)).toEqual([101, 103, 104, 106, 107]);
  });

  it("should support scientific notation integers/decimals >= 2^53, Set paths, 2-arg schema-first calls, BigInt limit/offset, and numeric/BigInt onlyDifferences", async () => {
    const { createSqliteApi } = await import(
      "../../../../../src/codemode/api.js"
    );
    await adapter.executeWriteQuery(`
      INSERT INTO test_json (id, data) VALUES
      (201, '{"p1": 9.007199254740993e15, "p2": 9007199254740992}'),
      (202, '{"p1": 9.007199254740993e15, "p2": 9007199254740993}'),
      (203, '{"p1": 0.1234567890123456789, "p2": 0.1234567890123456788}'),
      (204, '{"p1": 0.1234567890123456789, "p2": 1.234567890123456789e-1}');
    `);

    const tool = createJsonDiffTool(adapter as unknown as SqliteAdapter);
    const directSetReject = (await tool.handler(
      {
        table: '"main.test_json"',
        column: "data",
        paths: new Set(["  $.p1  ", "  $.p2  "]),
        whereClause: "id >= 201 AND id <= 204",
        onlyDifferences: 0,
      },
      context,
    )) as Record<string, unknown>;
    expect(directSetReject.success).toBe(false);
    expect(directSetReject.code).toBe("VALIDATION_ERROR");

    const sciRes = (await tool.handler(
      {
        table: '"main.test_json"',
        column: "data",
        paths: new Set(["  $.p1  ", "  $.p2  "]),
        whereClause: "id >= 201 AND id <= 204",
        onlyDifferences: 0,
      },
      { ...context, isCodeMode: true },
    )) as Record<string, unknown>;
    expect(sciRes.success).toBe(true);
    const sciDiffs = sciRes.diffs as Array<Record<string, unknown>>;
    expect(sciDiffs).toHaveLength(4);
    expect(sciDiffs[0]?.identical).toBe(false);
    expect(sciDiffs[1]?.identical).toBe(true);
    expect(sciDiffs[2]?.identical).toBe(false);
    expect(sciDiffs[3]?.identical).toBe(true);

    const api = createSqliteApi([tool], context);
    const jsonApi = api.createSandboxBindings()["json"] as Record<
      string,
      (...args: unknown[]) => Promise<Record<string, unknown>>
    >;
    const diffFn = jsonApi["diff"];
    expect(diffFn).toBeDefined();
    if (!diffFn) return;

    // Code Mode Set paths + BigInt limit/offset + 1n onlyDifferences
    const cmSetRes = await diffFn(
      "test_json",
      "data",
      new Set(["$.a", "$.b"]),
      2n,
      true,
      1n,
    );
    expect(cmSetRes.success).toBe(true);
    expect(cmSetRes.rowCount).toBe(2);

    // Code Mode 2-arg schema-first call with numeric/BigInt onlyDifferences
    const cmSchema2Arg = await diffFn("main", {
      table: "test_json",
      column: "data",
      paths: new Set(["$.p1", "$.p2"]),
      whereClause: "id >= 201 AND id <= 204",
      onlyDifferences: 1n,
    });
    expect(cmSchema2Arg.success).toBe(true);
    const cmSchema2Diffs = cmSchema2Arg.diffs as Array<Record<string, unknown>>;
    expect(cmSchema2Diffs.map((d) => d.rowid)).toEqual([201, 203]);

    // Code Mode single-arg Map, tuple array, Set tuple, trailing Map options, and swapped dotted-table attached schema
    const cmMapSingle = await diffFn(
      new Map<string, unknown>([
        ["table", "test_json"],
        ["column", "data"],
        ["path1", "$.p1"],
        ["path2", "$.p2"],
        ["whereClause", "id >= 201 AND id <= 204"],
        ["onlyDifferences", true],
      ]),
    );
    expect(cmMapSingle.success).toBe(true);
    expect(
      (cmMapSingle.diffs as Array<Record<string, unknown>>).map((d) => d.rowid),
    ).toEqual([201, 203]);

    const cmTupleSingle = await diffFn([
      "test_json",
      "data",
      "$.p1",
      "$.p2",
      new Map<string, unknown>([
        ["whereClause", "id >= 201 AND id <= 204"],
        ["limit", 2n],
        ["onlyDifferences", "true"],
      ]),
    ]);
    expect(cmTupleSingle.success).toBe(true);
    expect(
      (cmTupleSingle.diffs as Array<Record<string, unknown>>).map(
        (d) => d.rowid,
      ),
    ).toEqual([201, 203]);

    const cmTrailingPath2Opts = await diffFn("test_json", "data", "$.p1", {
      path2: "$.p2",
      whereClause: "id = 201",
    });
    expect(cmTrailingPath2Opts.success).toBe(true);
    expect(cmTrailingPath2Opts.rowCount).toBe(1);

    adapter.getDatabase().exec("ATTACH DATABASE ':memory:' AS aux_diff");
    await adapter.executeQuery(
      'CREATE TABLE aux_diff."dot.tbl" (id INTEGER PRIMARY KEY, "my.col" TEXT)',
    );
    await adapter.executeWriteQuery(
      'INSERT INTO aux_diff."dot.tbl" VALUES (1, \'{"a": 10, "b": 20}\')',
    );
    const cmSwappedAttachedDotted = await diffFn(
      "dot.tbl",
      "aux_diff",
      "my.col",
      "$.a",
      "$.b",
    );
    expect(cmSwappedAttachedDotted.success).toBe(true);
    expect(cmSwappedAttachedDotted.rowCount).toBe(1);
    adapter.getDatabase().exec("DETACH DATABASE aux_diff");
  });
});


