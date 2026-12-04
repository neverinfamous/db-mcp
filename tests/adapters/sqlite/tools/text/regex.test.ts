/**
 * Text Processing Tools Tests - Regex
 *
 * Tests for SQLite regex tools:
 * regex_extract, regex_match
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../../utils/test-adapter.js";

describe("Text Regex Tools", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    // Create test table with text data
    await adapter.executeWriteQuery(`
      CREATE TABLE texts (
        id INTEGER PRIMARY KEY,
        name TEXT,
        email TEXT,
        description TEXT
      )
    `);

    // Insert test data
    await adapter.executeWriteQuery(`
      INSERT INTO texts (id, name, email, description) VALUES
      (1, 'Alice Smith', 'alice@example.com', 'Hello World'),
      (2, 'Bob Johnson', 'bob@test.org', 'Testing 123'),
      (3, 'Charlie Brown', 'charlie@demo.net', 'Sample Text Here'),
      (4, 'Allice Smyth', 'allice@example.com', 'Similar Name'),
      (5, 'Robert Jones', 'robert@example.com', '  Needs Trimming  ')
    `);

    // Get tools as a map for easy access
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

  describe("sqlite_regex_extract", () => {
    it("should extract email domains", async () => {
      const result = (await tools.get("sqlite_regex_extract")?.({
        table: "texts",
        column: "email",
        pattern: "@([a-z]+)",
      })) as {
        success: boolean;
        rowCount: number;
        matches: Record<string, unknown>[];
      };

      expect(result.success).toBe(true);
      expect(result.rowCount).toBeGreaterThan(0);
    });

    it("should return empty for no matches", async () => {
      const result = (await tools.get("sqlite_regex_extract")?.({
        table: "texts",
        column: "name",
        pattern: "\\d{10}",
      })) as {
        success: boolean;
        rowCount: number;
      };

      expect(result.success).toBe(true);
      expect(result.rowCount).toBe(0);
    });

    it("should preserve 64-bit integer precision outside safe JS number bounds in regex_extract and regex_match", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE bigint_regex (id INTEGER PRIMARY KEY, snowflake INTEGER)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO bigint_regex (id, snowflake) VALUES (1, 9007199254740999), (2, -9007199254740999)",
      );

      const extractRes = (await tools.get("sqlite_regex_extract")?.({
        table: "bigint_regex",
        column: "snowflake",
        pattern: "(\\d{4})$",
        groupIndex: 1,
        includeRowData: true,
      })) as {
        success: boolean;
        rowCount: number;
        matches: Record<string, unknown>[];
      };
      expect(extractRes.success).toBe(true);
      expect(extractRes.rowCount).toBe(2);
      expect(extractRes.matches[0]?.["extracted"]).toBe("0999");
      expect(extractRes.matches[0]?.["snowflake"]).toBe("9007199254740999");
      expect(extractRes.matches[1]?.["extracted"]).toBe("0999");
      expect(extractRes.matches[1]?.["snowflake"]).toBe("-9007199254740999");

      const matchRes = (await tools.get("sqlite_regex_match")?.({
        table: "bigint_regex",
        column: "snowflake",
        pattern: "0999$",
        includeRowData: false,
      })) as {
        success: boolean;
        rowCount: number;
        matches: Record<string, unknown>[];
      };
      expect(matchRes.success).toBe(true);
      expect(matchRes.rowCount).toBe(2);
    });
  });

  describe("sqlite_regex_match", () => {
    it("should find rows matching pattern", async () => {
      const result = (await tools.get("sqlite_regex_match")?.({
        table: "texts",
        column: "email",
        pattern: "@example\\.com$",
      })) as {
        success: boolean;
        rowCount: number;
        matches: Record<string, unknown>[];
      };

      expect(result.success).toBe(true);
      expect(result.rowCount).toBe(3); // alice, allice, robert
    });

    it("should respect limit", async () => {
      const result = (await tools.get("sqlite_regex_match")?.({
        table: "texts",
        column: "email",
        pattern: "@",
        limit: 2,
      })) as {
        success: boolean;
        rowCount: number;
      };

      expect(result.success).toBe(true);
      expect(result.rowCount).toBe(2);
    });
  });

  describe("Error path testing", () => {
    it("should return structured error for regex_match on nonexistent table", async () => {
      const result = (await tools.get("sqlite_regex_match")?.({
        table: "nonexistent_xyz",
        column: "x",
        pattern: ".",
      })) as { success: boolean; error?: string };

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });

    it("should return structured error for regex_extract on nonexistent table", async () => {
      const result = (await tools.get("sqlite_regex_extract")?.({
        table: "nonexistent_xyz",
        column: "x",
        pattern: ".",
      })) as { success: boolean; error?: string };

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });

    it("should return structured error for regex_match on nonexistent column", async () => {
      const result = (await tools.get("sqlite_regex_match")?.({
        table: "texts",
        column: "nonexistent_col",
        pattern: ".",
      })) as { success: boolean; error?: string; code?: string };

      expect(result.success).toBe(false);
      expect(result.error).toContain("not found");
      expect(result.code).toBe("COLUMN_NOT_FOUND");
    });

    it("should return structured error for regex_extract on nonexistent column", async () => {
      const result = (await tools.get("sqlite_regex_extract")?.({
        table: "texts",
        column: "nonexistent_col",
        pattern: ".",
      })) as { success: boolean; error?: string; code?: string };

      expect(result.success).toBe(false);
      expect(result.code).toBe("COLUMN_NOT_FOUND");
    });

    it("should return TimeoutError for regex_match on catastrophic backtracking", async () => {
      await adapter.executeWriteQuery(`INSERT INTO texts (id, name, email, description) VALUES (99, 'ReDoS', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa@example.com', 'Timeout')`);
      const result = (await tools.get("sqlite_regex_match")?.({
        table: "texts",
        column: "email",
        pattern: "(([a-zA-Z0-9]+)+)+!$",
      })) as { success: boolean; error?: string; code?: string; category?: string };

      expect(result.success).toBe(false);
      expect(result.code).toBe("REGEX_TIMEOUT");
      expect(result.category).toBe("timeout");
    });

    it("should return TimeoutError for regex_extract on catastrophic backtracking", async () => {
      await adapter.executeWriteQuery(`INSERT INTO texts (id, name, email, description) VALUES (99, 'ReDoS', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa@example.com', 'Timeout')`);
      const result = (await tools.get("sqlite_regex_extract")?.({
        table: "texts",
        column: "email",
        pattern: "(([a-zA-Z0-9]+)+)+!$",
      })) as { success: boolean; error?: string; code?: string; category?: string };

      expect(result.success).toBe(false);
      expect(result.code).toBe("REGEX_TIMEOUT");
      expect(result.category).toBe("timeout");
    });

    it("should reject out-of-bounds groupIndex with INVALID_GROUP_INDEX", async () => {
      const result = (await tools.get("sqlite_regex_extract")?.({
        table: "texts",
        column: "email",
        pattern: "@([a-z.]+)",
        groupIndex: 5,
      })) as { success: boolean; error?: string; code?: string };

      expect(result.success).toBe(false);
      expect(result.code).toBe("INVALID_GROUP_INDEX");
    });

    it("should allow optional capture groups that do not match on a row to return extracted: null", async () => {
      const result = (await tools.get("sqlite_regex_extract")?.({
        table: "texts",
        column: "email",
        pattern: "@([a-z]+)(\\.org)?",
        groupIndex: 2,
        limit: 2,
      })) as {
        success: boolean;
        rowCount: number;
        matches: Record<string, unknown>[];
      };

      expect(result.success).toBe(true);
      expect(result.rowCount).toBe(2);
      expect(result.matches[0]?.["extracted"]).toBeNull();
      expect(result.matches[1]?.["extracted"]).toBe(".org");
    });

    it("should support Unicode escape patterns with flags: 'u' and avoid <redacted_path> on invalid escapes", async () => {
      const validResult = (await tools.get("sqlite_regex_Extract".toLowerCase())?.({
        table: "texts",
        column: "email",
        pattern: "@([\\u{0061}-\\u{007A}.]+)",
        flags: "u",
        groupIndex: 1,
        limit: 1,
      })) as {
        success: boolean;
        rowCount: number;
        matches: Record<string, unknown>[];
      };

      expect(validResult.success).toBe(true);
      expect(validResult.matches[0]?.["extracted"]).toBe("example.com");

      const invalidResult = (await tools.get("sqlite_regex_match")?.({
        table: "texts",
        column: "email",
        pattern: "\\a",
        flags: "u",
      })) as { success: boolean; error?: string; code?: string };

      expect(invalidResult.success).toBe(false);
      expect(invalidResult.code).toBe("INVALID_REGEX_PATTERN");
      expect(invalidResult.error).not.toContain("<redacted_path>");
    });

    it("should handle TEMP table shadowing main table, WITHOUT ROWID composite PKs, and user-defined rowid column", async () => {
      await adapter.executeWriteQuery(
        "CREATE TEMP TABLE texts (id INTEGER PRIMARY KEY, email TEXT)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO temp.texts VALUES (1, 'temp@shadow.io')",
      );

      const mainRes = (await tools.get("sqlite_regex_extract")?.({
        table: "main.texts",
        column: "email",
        pattern: "@([a-z.]+)",
        groupIndex: 1,
        limit: 1,
      })) as {
        success: boolean;
        matches: Record<string, unknown>[];
      };
      expect(mainRes.success).toBe(true);
      expect(mainRes.matches[0]?.["extracted"]).toBe("example.com");

      const tempRes = (await tools.get("sqlite_regex_extract")?.({
        table: "temp.texts",
        column: "email",
        pattern: "@([a-z.]+)",
        groupIndex: 1,
      })) as {
        success: boolean;
        matches: Record<string, unknown>[];
      };
      expect(tempRes.success).toBe(true);
      expect(tempRes.matches[0]?.["extracted"]).toBe("shadow.io");

      await adapter.executeWriteQuery(
        "CREATE TABLE wr_comp (k1 TEXT, k2 INT, val TEXT, PRIMARY KEY (k1, k2)) WITHOUT ROWID",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO wr_comp VALUES ('a', 1, 'err:42')",
      );
      const wrRes = (await tools.get("sqlite_regex_extract")?.({
        table: "wr_comp",
        column: "val",
        pattern: "\\d+",
      })) as {
        success: boolean;
        matches: Record<string, unknown>[];
      };
      expect(wrRes.success).toBe(true);
      expect(wrRes.matches[0]?.["rowid"]).toBe('["a",1]');

      await adapter.executeWriteQuery(
        "CREATE TABLE custom_rowid (id INTEGER PRIMARY KEY, rowid TEXT, val TEXT)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO custom_rowid VALUES (10, 'custom_str', 'err:99')",
      );
      const customRes = (await tools.get("sqlite_regex_extract")?.({
        table: "custom_rowid",
        column: "val",
        pattern: "\\d+",
        includeRowData: false,
      })) as {
        success: boolean;
        matches: Record<string, unknown>[];
      };
      expect(customRes.success).toBe(true);
      expect(customRes.matches[0]?.["rowid"]).toBe(10);
    });

    it("should handle dotted tables, dotted condition columns, BLOB sanitization when includeRowData is false, and parameter aliases", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.tbl" (id INTEGER PRIMARY KEY, "my.email" TEXT, "tag.col" TEXT, raw_blob BLOB)',
      );
      await adapter.executeWriteQuery(
        `INSERT INTO "dot.tbl" VALUES (1, 'user@domain.dev', 'v1', CAST('ERROR: 500' AS BLOB))`,
      );

      const dotRes = (await tools.get("sqlite_regex_extract")?.({
        tableName: "dot.tbl",
        col: "dot.tbl.my.email",
        regex: "@([a-z.]+)",
        group: 1,
        conditions: [{ column: "tag.col", operator: "=", value: "v1" }],
      })) as {
        success: boolean;
        matches: Record<string, unknown>[];
      };
      expect(dotRes.success).toBe(true);
      expect(dotRes.matches[0]?.["extracted"]).toBe("domain.dev");

      const blobRes = (await tools.get("sqlite_regex_match")?.({
        table: "dot.tbl",
        column: "raw_blob",
        pattern: "ERROR:\\s*\\d+",
        includeRowData: false,
      })) as {
        success: boolean;
        matches: Record<string, unknown>[];
      };
      expect(blobRes.success).toBe(true);
      expect(blobRes.matches[0]?.["raw_blob"]).toBe("[Blob: 10 bytes]");

      const badCondCol = (await tools.get("sqlite_regex_match")?.({
        table: "dot.tbl",
        column: "my.email",
        pattern: "@",
        conditions: [{ column: "nonexistent_cond_col", operator: "=", value: "x" }],
      })) as { success: boolean; code?: string };
      expect(badCondCol.success).toBe(false);
      expect(badCondCol.code).toBe("COLUMN_NOT_FOUND");
    });

    it("should decode SQLite JSONB binary columns and support field/col/op/val condition aliases", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE jsonb_docs (id INTEGER PRIMARY KEY, doc BLOB)",
      );
      await adapter.executeWriteQuery(
        `INSERT INTO jsonb_docs VALUES (1, jsonb('{"type":"profile","name":"Alice"}')), (2, jsonb('{"type":"article","title":"SQLite Guide"}'))`,
      );

      const matchRes = (await tools.get("sqlite_regex_match")?.({
        table: "jsonb_docs",
        column: "doc",
        pattern: '"type"\\s*:\\s*"profile"',
        where: { field: "id", op: "<=", val: 2 },
      })) as {
        success: boolean;
        rowCount: number;
        matches: Record<string, unknown>[];
      };
      expect(matchRes.success).toBe(true);
      expect(matchRes.rowCount).toBe(1);
      expect(matchRes.matches[0]?.["doc"]).toContain('"Alice"');

      const extractRes = (await tools.get("sqlite_regex_extract")?.({
        table: "jsonb_docs",
        column: "doc",
        pattern: '"type"\\s*:\\s*"([^"]+)"',
        groupIndex: 1,
        includeRowData: false,
        where: [{ col: "id", op: "=", val: 2 }],
      })) as {
        success: boolean;
        rowCount: number;
        matches: Record<string, unknown>[];
      };
      expect(extractRes.success).toBe(true);
      expect(extractRes.rowCount).toBe(1);
      expect(extractRes.matches[0]?.["extracted"]).toBe("article");
    });

    it("should support tbl, regexFlags, maxResults, maxRows, topK, skip aliases, preserve oid/_rowid_ when includeRowData is true, and handle Code Mode positional conditions", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE cond_tbl (id INTEGER PRIMARY KEY, email TEXT, type TEXT, value TEXT, mode TEXT, \"group\" TEXT, rowid TEXT)",
      );
      await adapter.executeWriteQuery(
        `INSERT INTO cond_tbl (id, email, type, value, mode, "group", rowid) VALUES
          (1, 'VIP@EXAMPLE.COM', 'vip', 'alpha', 'fast', 'admins', 'shadow_1'),
          (2, 'std@example.com', 'standard', 'beta', 'slow', 'users', 'shadow_2')`,
      );

      // 1. Parameter aliases: tbl, regexFlags, maxResults, maxRows, topK, skip
      const aliasMatch = (await tools.get("sqlite_regex_match")?.({
        tbl: "cond_tbl",
        col: "email",
        regex: "^vip@",
        regexFlags: "i",
        maxResults: 1,
        skip: 0,
      })) as {
        success: boolean;
        rowCount: number;
      };
      expect(aliasMatch.success).toBe(true);
      expect(aliasMatch.rowCount).toBe(1);

      const aliasExtract = (await tools.get("sqlite_regex_extract")?.({
        tbl: "cond_tbl",
        field: "email",
        regexp: "@(.*)",
        regexFlags: "i",
        group: 1,
        maxRows: 1,
        skip: 1,
      })) as {
        success: boolean;
        rowCount: number;
        matches: Record<string, unknown>[];
      };
      expect(aliasExtract.success).toBe(true);
      expect(aliasExtract.rowCount).toBe(1);
      expect(aliasExtract.matches[0]?.["extracted"]).toBe("example.com");

      // 2. Implicit oid target column when includeRowData: true on table with shadowed rowid
      const oidMatch = (await tools.get("sqlite_regex_match")?.({
        table: "cond_tbl",
        column: "oid",
        pattern: "^1$",
        includeRowData: true,
      })) as {
        success: boolean;
        rowCount: number;
        matches: Record<string, unknown>[];
      };
      expect(oidMatch.success).toBe(true);
      expect(oidMatch.rowCount).toBe(1);
      expect(oidMatch.matches[0]?.["oid"]).toBe(1);
      expect(oidMatch.matches[0]?.["rowid"]).toBe("shadow_1");

      // 3. Code Mode positional condition maps (type, value, mode, group), JSON string conditions, post-condition limit/offset, and string booleans
      const api = createSqliteApi(adapter.getToolDefinitions(), {
        scopes: ["read", "write", "admin"],
      });
      const textApi = api.createSandboxBindings()["text"] as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      const cmMatchType = (await textApi["regexMatch"]?.(
        "cond_tbl",
        "email",
        "@example\\.com$",
        "i",
        false,
        { type: "vip" },
      )) as { success: boolean; rowCount: number };
      expect(cmMatchType.success).toBe(true);
      expect(cmMatchType.rowCount).toBe(1);

      const cmExtractVal = (await textApi["regexExtract"]?.(
        "cond_tbl",
        "email",
        "@(.*)",
        1,
        "i",
        { value: "alpha", mode: "fast", group: "admins" },
      )) as { success: boolean; rowCount: number };
      expect(cmExtractVal.success).toBe(true);
      expect(cmExtractVal.rowCount).toBe(1);

      const cmJsonCond = (await textApi["regexMatch"]?.(
        "cond_tbl",
        "email",
        "@",
        '{"id": 1}',
      )) as { success: boolean; rowCount: number };
      expect(cmJsonCond.success).toBe(true);
      expect(cmJsonCond.rowCount).toBe(1);

      const cmPostCondLimitOffset = (await textApi["regexExtract"]?.(
        "cond_tbl",
        "email",
        "@(.*)",
        { type: "vip" },
        5,
        0,
      )) as { success: boolean; rowCount: number };
      expect(cmPostCondLimitOffset.success).toBe(true);
      expect(cmPostCondLimitOffset.rowCount).toBe(1);

      const cmStrBool = (await textApi["regexMatch"]?.(
        "cond_tbl",
        "email",
        "^VIP@",
        "true",
      )) as {
        success: boolean;
        rowCount: number;
        matches: Record<string, unknown>[];
      };
      expect(cmStrBool.success).toBe(true);
      expect(cmStrBool.rowCount).toBe(1);
      expect(cmStrBool.matches[0]?.["id"]).toBe(2);

      // 4. Alphanumeric pattern with flags + trailing args, 2-part table.col with flags, and outer-quoted table.col derivation
      const cmAlphaPattern = (await textApi["regexMatch"]?.(
        "cond_tbl",
        "email",
        "vip",
        "i",
        false,
      )) as { success: boolean; rowCount: number };
      expect(cmAlphaPattern.success).toBe(true);
      expect(cmAlphaPattern.rowCount).toBe(1);

      const cmDottedFlags = (await textApi["regexMatch"]?.(
        "cond_tbl.email",
        "@example\\.com$",
        "i",
      )) as { success: boolean; rowCount: number };
      expect(cmDottedFlags.success).toBe(true);
      expect(cmDottedFlags.rowCount).toBe(2);

      const cmDottedAlphaFlags = (await textApi["regexExtract"]?.(
        "cond_tbl.email",
        "vip",
        "i",
      )) as {
        success: boolean;
        rowCount: number;
        matches: Record<string, unknown>[];
      };
      expect(cmDottedAlphaFlags.success).toBe(true);
      expect(cmDottedAlphaFlags.rowCount).toBe(1);
      expect(cmDottedAlphaFlags.matches[0]?.["extracted"]).toBe("VIP");

      const cmOuterQuoted = (await textApi["regexMatch"]?.(
        '"cond_tbl.email"',
        "^vip@",
        "i",
      )) as { success: boolean; rowCount: number };
      expect(cmOuterQuoted.success).toBe(true);
      expect(cmOuterQuoted.rowCount).toBe(1);

      const outerColRes = (await tools.get("sqlite_regex_match")?.({
        column: '"main.cond_tbl.email"',
        pattern: "^vip@",
        flags: "i",
      })) as { success: boolean; rowCount: number };
      expect(outerColRes.success).toBe(true);
      expect(outerColRes.rowCount).toBe(1);

      const outerTblRes = (await tools.get("sqlite_regex_extract")?.({
        table: '"cond_tbl.email"',
        pattern: "@([a-z.]+)",
        flags: "i",
        groupIndex: 1,
      })) as { success: boolean; code?: string };
      expect(outerTblRes.success).toBe(false);
      expect(outerTblRes.code).toBe("VALIDATION_ERROR");

      const cmOuterTblRes = (await textApi["regexExtract"]?.({
        table: '"cond_tbl.email"',
        pattern: "@([a-z.]+)",
        flags: "i",
        groupIndex: 1,
      })) as { success: boolean; rowCount: number };
      expect(cmOuterTblRes.success).toBe(true);
      expect(cmOuterTblRes.rowCount).toBe(2);

      // Direct MCP must not swap schema/table or shift args, while Code Mode supports both
      const directSwappedTbl = (await tools.get("sqlite_regex_match")?.({
        table: "cond_tbl.main",
        column: "email",
        pattern: "^vip@",
        flags: "i",
      })) as { success: boolean; code?: string };
      expect(directSwappedTbl.success).toBe(false);
      expect(directSwappedTbl.code).toBe("TABLE_NOT_FOUND");

      const directSwappedSchema = (await tools.get("sqlite_regex_match")?.({
        schema: "cond_tbl",
        table: "main",
        column: "email",
        pattern: "^vip@",
        flags: "i",
      })) as { success: boolean; code?: string };
      expect(directSwappedSchema.success).toBe(false);
      expect(directSwappedSchema.code).toBe("DATABASE_NOT_FOUND");

      const cmSwappedTbl = (await textApi["regexMatch"]?.({
        table: "cond_tbl.main",
        column: "email",
        pattern: "^vip@",
        flags: "i",
      })) as { success: boolean; rowCount: number };
      expect(cmSwappedTbl.success).toBe(true);
      expect(cmSwappedTbl.rowCount).toBe(1);

      const cmSwappedSchema = (await textApi["regexMatch"]?.({
        schema: "cond_tbl",
        table: "main",
        column: "email",
        pattern: "^vip@",
        flags: "i",
      })) as { success: boolean; rowCount: number };
      expect(cmSwappedSchema.success).toBe(true);
      expect(cmSwappedSchema.rowCount).toBe(1);

      // 5. Alphanumeric pattern with invalid flags in 4-arg and 3-arg (2-part table.col) Code Mode calls should return INVALID_REGEX_PATTERN instead of TABLE_NOT_FOUND
      const cmBadFlags4Arg = (await textApi["regexMatch"]?.(
        "cond_tbl",
        "email",
        "vip",
        "xyz",
      )) as { success: boolean; code?: string };
      expect(cmBadFlags4Arg.success).toBe(false);
      expect(cmBadFlags4Arg.code).toBe("INVALID_REGEX_PATTERN");

      const cmBadFlagsExtract4Arg = (await textApi["regexExtract"]?.(
        "cond_tbl",
        "email",
        "vip",
        "xyz",
      )) as { success: boolean; code?: string };
      expect(cmBadFlagsExtract4Arg.success).toBe(false);
      expect(cmBadFlagsExtract4Arg.code).toBe("INVALID_REGEX_PATTERN");

      const cmBadFlags2Part = (await textApi["regexMatch"]?.(
        "cond_tbl.email",
        "vip",
        "xyz",
      )) as { success: boolean; code?: string };
      expect(cmBadFlags2Part.success).toBe(false);
      expect(cmBadFlags2Part.code).toBe("INVALID_REGEX_PATTERN");
    });
  });
});

