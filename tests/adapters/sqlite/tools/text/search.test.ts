/**
 * Text Processing Tools Tests - Search
 *
 * Tests for SQLite text search tools:
 * fuzzy_match, phonetic_match, text_normalize, text_validate, advanced_search
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../../utils/test-adapter.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";

describe("Text Search Tools", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;
  let codeModeTools: Map<string, (params: unknown) => Promise<unknown>>;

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
    codeModeTools = new Map();
    const toolDefs = adapter.getToolDefinitions();
    const context = { scopes: ["read", "write", "admin"] };
    const codeModeContext = {
      scopes: ["read", "write", "admin"],
      isCodeMode: true,
    };

    for (const tool of toolDefs) {
      tools.set(tool.name, (params) => tool.handler(params, context as never));
      codeModeTools.set(tool.name, (params) =>
        tool.handler(params, codeModeContext as never),
      );
    }
  });

  afterEach(async () => {
    await adapter.disconnect();
  });

  describe("sqlite_fuzzy_match", () => {
    it("should find similar names with tokenize", async () => {
      const result = (await tools.get("sqlite_fuzzy_match")?.({
        table: "texts",
        column: "name",
        search: "Alice",
        maxDistance: 2,
        tokenize: true,
      })) as {
        success: boolean;
        matchCount: number;
        tokenized: boolean;
        matches: { value: string; distance: number }[];
      };

      expect(result.success).toBe(true);
      expect(result.tokenized).toBe(true);
      expect(result.matchCount).toBeGreaterThan(0);
    });

    it("should work without tokenize", async () => {
      const result = (await tools.get("sqlite_fuzzy_match")?.({
        table: "texts",
        column: "name",
        search: "Alice Smith",
        maxDistance: 3,
        tokenize: false,
      })) as {
        success: boolean;
        matchCount: number;
      };

      expect(result.success).toBe(true);
    });

    it("should populate matchedToken for single-word values and return 0 matches for whitespace search", async () => {
      await adapter.executeWriteQuery(
        `INSERT INTO texts (id, name, email, description) VALUES (10, 'Laptop', 'l@test.com', '   {"a":   "Laptop"}   ')`,
      );

      const singleWord = (await tools.get("sqlite_fuzzy_match")?.({
        table: "texts",
        column: "name",
        search: "laptop",
        maxDistance: 1,
        tokenize: true,
      })) as {
        success: boolean;
        matchCount: number;
        matches: { value: string; matchedToken?: string; distance: number }[];
      };

      expect(singleWord.success).toBe(true);
      expect(singleWord.matchCount).toBe(1);
      expect(singleWord.matches[0]?.matchedToken).toBe("Laptop");

      // Preserve raw whitespace in TEXT columns containing JSON literals
      const jsonText = (await tools.get("sqlite_fuzzy_match")?.({
        table: "texts",
        column: "description",
        search: "Laptop",
        maxDistance: 1,
        tokenize: true,
      })) as {
        success: boolean;
        matches: { value: string }[];
      };
      expect(jsonText.success).toBe(true);
      expect(jsonText.matches[0]?.value).toBe('   {"a":   "Laptop"}   ');

      // Whitespace-only search with tokenize:true should return 0 matches
      const wsSearch = (await tools.get("sqlite_fuzzy_match")?.({
        table: "texts",
        column: "name",
        search: "   ",
        maxDistance: 3,
        tokenize: true,
      })) as {
        success: boolean;
        matchCount: number;
        matches: unknown[];
      };
      expect(wsSearch.success).toBe(true);
      expect(wsSearch.matchCount).toBe(0);
      expect(wsSearch.matches).toHaveLength(0);
    });

    it("should validate table and column even when search is empty, and support conditions and offset", async () => {
      const badTable = (await tools.get("sqlite_fuzzy_match")?.({
        table: "nonexistent_table_xyz",
        column: "name",
        search: "",
      })) as { success: boolean; code?: string };
      expect(badTable.success).toBe(false);
      expect(badTable.code).toBe("TABLE_NOT_FOUND");

      const filtered = (await tools.get("sqlite_fuzzy_match")?.({
        table: "texts",
        column: "name",
        query: "Alice",
        max_distance: 2,
        conditions: { id: 4 },
      })) as {
        success: boolean;
        matchCount: number;
        matches: { rowid: number; value: string }[];
      };
      expect(filtered.success).toBe(true);
      expect(filtered.matchCount).toBe(1);
      expect(filtered.matches[0]?.rowid).toBe(4);
    });

    it("should support implicit rowid column and Code Mode positional condition disambiguation", async () => {
      await adapter.executeWriteQuery(
        `CREATE TABLE fuzzy_conds (id INTEGER PRIMARY KEY, name TEXT, type TEXT, mode TEXT, value TEXT)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO fuzzy_conds VALUES (1, 'Alice Smith', 'vip', 'fast', 'val1'), (2, 'Allice Smyth', 'regular', 'slow', 'val2')`,
      );

      // Implicit rowid column
      const rowidRes = (await tools.get("sqlite_fuzzy_match")?.({
        table: "fuzzy_conds",
        column: "rowid",
        search: "1",
        maxDistance: 0,
      })) as {
        success: boolean;
        matchCount: number;
        matches: { rowid: number; value: string }[];
      };
      expect(rowidRes.success).toBe(true);
      expect(rowidRes.matchCount).toBe(1);
      expect(rowidRes.matches[0]?.rowid).toBe(1);
      expect(rowidRes.matches[0]?.value).toBe("1");

      // Code Mode positional disambiguation
      const api = createSqliteApi(adapter.getToolDefinitions());
      const fuzzyFn = api.text["fuzzyMatch"];
      expect(fuzzyFn).toBeDefined();

      const byType = (await fuzzyFn?.("fuzzy_conds", "name", "Alice", {
        type: "vip",
      })) as { matchCount: number; matches: { rowid: number }[] };
      expect(byType.matchCount).toBe(1);
      expect(byType.matches[0]?.rowid).toBe(1);

      const byMode = (await fuzzyFn?.(
        "fuzzy_conds",
        "name",
        "Alice",
        2,
        true,
        { mode: "slow" },
      )) as { matchCount: number; matches: { rowid: number }[] };
      expect(byMode.matchCount).toBe(1);
      expect(byMode.matches[0]?.rowid).toBe(2);

      const byUndefSlot = (await fuzzyFn?.(
        "fuzzy_conds",
        "name",
        "Alice",
        undefined,
        "true",
        { value: "val2" },
      )) as {
        tokenized: boolean;
        matchCount: number;
        matches: { rowid: number }[];
      };
      expect(byUndefSlot.tokenized).toBe(true);
      expect(byUndefSlot.matchCount).toBe(1);
      expect(byUndefSlot.matches[0]?.rowid).toBe(2);

      const byLimitAfterCond = (await fuzzyFn?.(
        "fuzzy_conds",
        "name",
        "Alice",
        { id: 1 },
        5,
        0,
      )) as { matchCount: number; matches: { rowid: number }[] };
      expect(byLimitAfterCond.matchCount).toBe(1);
      expect(byLimitAfterCond.matches[0]?.rowid).toBe(1);

      const byWhereAndFullNumeric = (await fuzzyFn?.(
        "fuzzy_conds",
        "name",
        "Alice",
        "id = 1",
        2,
        true,
        5,
        0,
      )) as { matchCount: number; matches: { rowid: number }[] };
      expect(byWhereAndFullNumeric.matchCount).toBe(1);
      expect(byWhereAndFullNumeric.matches).toHaveLength(1);
      expect(byWhereAndFullNumeric.matches[0]?.rowid).toBe(1);
    });

    it("should preserve 64-bit integer precision and avoid splitting surrogate pairs at 252-char truncation boundary", async () => {
      await adapter.executeWriteQuery(
        `CREATE TABLE fuzzy_edge (id INTEGER PRIMARY KEY, big_num INTEGER, emoji_text TEXT)`,
      );
      const boundaryEmoji = `${"A".repeat(251)}😀${"B".repeat(20)}`;
      await adapter.executeWriteQuery(
        `INSERT INTO fuzzy_edge VALUES (1, 9007199254740993, ?)`,
        [boundaryEmoji],
      );

      const bigIntRes = (await tools.get("sqlite_fuzzy_match")?.({
        tbl: "fuzzy_edge",
        col: "big_num",
        query: "9007199254740993",
        distance: 0,
        tokenized: false,
      })) as {
        success: boolean;
        matchCount: number;
        matches: { rowid: number; value: string; distance: number }[];
      };
      expect(bigIntRes.success).toBe(true);
      expect(bigIntRes.matchCount).toBe(1);
      expect(bigIntRes.matches[0]?.value).toBe("9007199254740993");
      expect(bigIntRes.matches[0]?.distance).toBe(0);

      const emojiRes = (await tools.get("sqlite_fuzzy_match")?.({
        table: "fuzzy_edge",
        column: "emoji_text",
        search: "A".repeat(251),
        maxDistance: 25,
        tokenize: false,
      })) as {
        success: boolean;
        matchCount: number;
        matches: { value: string }[];
      };
      expect(emojiRes.success).toBe(true);
      expect(emojiRes.matchCount).toBe(1);
      expect(emojiRes.matches[0]?.value).toBe(`${"A".repeat(251)}...`);

      // >255-char Levenshtein tail penalty prevents false positive when prefix has edits + tail length diff > maxDistance
      const long258WithSub = `${"A".repeat(254)}BXYZ`;
      await adapter.executeWriteQuery(
        `INSERT INTO fuzzy_edge VALUES (2, 42, ?)`,
        [long258WithSub],
      );
      const directBigIntLimitRejected = (await tools.get("sqlite_fuzzy_match")?.({
        schema: "main",
        name: "fuzzy_edge",
        column: "emoji_text",
        search: "A".repeat(255),
        maxDistance: 3,
        tokenize: false,
        limit: 10n,
      })) as { success: boolean; code?: string };
      expect(directBigIntLimitRejected.success).toBe(false);
      expect(directBigIntLimitRejected.code).toBe("VALIDATION_ERROR");

      const noFalsePositive = (await codeModeTools.get("sqlite_fuzzy_match")?.({
        schema: "main",
        name: "fuzzy_edge",
        column: "emoji_text",
        search: "A".repeat(255),
        maxDistance: 3,
        tokenize: false,
        limit: 10n,
        offset: -0,
        whereClause: null,
      })) as {
        success: boolean;
        matchCount: number;
      };
      expect(noFalsePositive.success).toBe(true);
      expect(noFalsePositive.matchCount).toBe(0);

      const exactDist4 = (await codeModeTools.get("sqlite_fuzzy_match")?.({
        schema: "main",
        name: "fuzzy_edge",
        column: "emoji_text",
        search: "A".repeat(255),
        maxDistance: 4n,
        tokenize: "",
        splitWords: false,
      })) as {
        success: boolean;
        matchCount: number;
        matches: { rowid: number; distance: number }[];
      };
      expect(exactDist4.success).toBe(true);
      expect(exactDist4.matchCount).toBe(1);
      expect(exactDist4.matches[0]?.rowid).toBe(2);
      expect(exactDist4.matches[0]?.distance).toBe(4);

      // Schema-first Code Mode positional call with BigInt maxDistance
      const api = createSqliteApi(adapter.getToolDefinitions());
      const schemaPosRes = (await api.text["fuzzyMatch"]?.(
        "main",
        "texts",
        "name",
        "Alice",
        2n,
        true,
      )) as {
        success: boolean;
        matchCount: number;
      };
      expect(schemaPosRes.success).toBe(true);
      expect(schemaPosRes.matchCount).toBeGreaterThan(0);
    });
  });

  describe("sqlite_phonetic_match", () => {
    it("should find phonetically similar names with soundex", async () => {
      const result = (await tools.get("sqlite_phonetic_match")?.({
        table: "texts",
        column: "name",
        search: "Jon",
        algorithm: "soundex",
      })) as {
        success: boolean;
        matchCount: number;
        matches: Record<string, unknown>[];
      };

      expect(result.success).toBe(true);
      // Should find Johnson, Jones
    });

    it("should use metaphone algorithm", async () => {
      const result = (await tools.get("sqlite_phonetic_match")?.({
        table: "texts",
        column: "name",
        search: "Alyce",
        algorithm: "metaphone",
      })) as {
        success: boolean;
        matches: Record<string, unknown>[];
      };

      expect(result.success).toBe(true);

      await adapter.executeWriteQuery(
        `INSERT INTO texts (id, name, email, description) VALUES (20, 'Eric Phonetic Mathew', 'e@test.com', 'Trailing consonant test')`,
      );
      const trailingRes = (await tools.get("sqlite_phonetic_match")?.({
        table: "texts",
        column: "name",
        search: "Erik",
        algorithm: "metaphone",
      })) as {
        success: boolean;
        searchCode: string;
        matchCount: number;
      };
      expect(trailingRes.success).toBe(true);
      expect(trailingRes.searchCode).toBe("ERK");
      expect(trailingRes.matchCount).toBe(1);
    });

    it("should reject empty algorithm and sanitize BLOB columns when includeRowData is true", async () => {
      const emptyAlgo = (await tools.get("sqlite_phonetic_match")?.({
        table: "texts",
        column: "name",
        search: "Alice",
        algorithm: "",
      })) as { success: boolean; error?: string };
      expect(emptyAlgo.success).toBe(false);
      expect(emptyAlgo.error).toMatch(/Invalid algorithm/i);

      await adapter.executeWriteQuery(
        `CREATE TABLE phonetic_blobs (id BLOB PRIMARY KEY, rowid TEXT, name TEXT, big_num INTEGER, json_col BLOB, raw_blob BLOB) WITHOUT ROWID`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO phonetic_blobs VALUES (X'CAFE', 'user_shadow', 'Stephen', 9007199254740993, jsonb('{"role":"admin"}'), X'DEADBEEF')`,
      );

      const blobRes = (await tools.get("sqlite_phonetic_match")?.({
        table: "phonetic_blobs",
        column: "name",
        query: "Steven",
        algo: "metaphone",
        include_row_data: true,
      })) as {
        success: boolean;
        matchCount: number;
        matches: {
          rowid: string;
          value: string;
          row?: Record<string, unknown>;
        }[];
      };
      expect(blobRes.success).toBe(true);
      expect(blobRes.matchCount).toBe(1);
      expect(blobRes.matches[0]?.rowid).toBe("X'CAFE'");
      expect(blobRes.matches[0]?.row?.["big_num"]).toBe("9007199254740993");
      expect(blobRes.matches[0]?.row?.["json_col"]).toBe('{"role":"admin"}');
      expect(blobRes.matches[0]?.row?.["raw_blob"]).toBe("[Blob: 4 bytes]");

      // Surrogate-safe truncation at 252 chars
      await adapter.executeWriteQuery(
        `INSERT INTO phonetic_blobs VALUES (X'BEEF', 'shadow2', ?, 1, NULL, NULL)`,
        [`${"A".repeat(251)}😀${"B".repeat(20)}`],
      );
      const emojiPhonetic = (await tools.get("sqlite_phonetic_match")?.({
        table: "phonetic_blobs",
        column: "name",
        search: "AB",
        algorithm: "soundex",
      })) as {
        success: boolean;
        matchCount: number;
        matches: { value: string }[];
      };
      expect(emojiPhonetic.success).toBe(true);
      expect(emojiPhonetic.matchCount).toBe(1);
      expect(emojiPhonetic.matches[0]?.value).toBe(`${"A".repeat(251)}...`);
    });

    it("should support implicit rowid column and Code Mode positional condition disambiguation", async () => {
      await adapter.executeWriteQuery(
        `CREATE TABLE phonetic_conds (id INTEGER PRIMARY KEY, name TEXT, type TEXT, mode TEXT)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO phonetic_conds VALUES (1, 'Stephen', 'vip', 'fast'), (2, 'Steven', 'regular', 'slow')`,
      );

      const rowidRes = (await tools.get("sqlite_phonetic_match")?.({
        table: "phonetic_conds",
        column: "rowid",
        search: "Stephen",
        algorithm: "soundex",
      })) as {
        success: boolean;
        matchCount: number;
        matches: { rowid: number; value: string }[];
      };
      expect(rowidRes.success).toBe(true);
      expect(rowidRes.matchCount).toBe(0);

      const api = createSqliteApi(adapter.getToolDefinitions());
      const phoneticFn = api.text["phoneticMatch"];
      expect(phoneticFn).toBeDefined();

      // { type: 'vip' } should be treated as conditions, not { algorithm: 'vip' }
      const byType = (await phoneticFn?.("phonetic_conds", "name", "Stephen", {
        type: "vip",
      })) as {
        success: boolean;
        matchCount: number;
        matches: { rowid: number }[];
      };
      expect(byType.success).toBe(true);
      expect(byType.matchCount).toBe(1);
      expect(byType.matches[0]?.rowid).toBe(1);

      // JSON condition string and string boolean positional args
      const byJsonStr = (await phoneticFn?.(
        "phonetic_conds",
        "name",
        "Stephen",
        '{"mode":"slow"}',
        "true",
      )) as {
        success: boolean;
        matchCount: number;
        matches: { rowid: number; row?: Record<string, unknown> }[];
      };
      expect(byJsonStr.success).toBe(true);
      expect(byJsonStr.matchCount).toBe(1);
      expect(byJsonStr.matches[0]?.rowid).toBe(2);
      expect(byJsonStr.matches[0]?.row).toBeDefined();

      // undefined placeholder before conditions
      const byUndef = (await phoneticFn?.(
        "phonetic_conds",
        "name",
        "Stephen",
        undefined,
        { id: 1 },
        5,
        0,
        true,
      )) as {
        success: boolean;
        matchCount: number;
        matches: { rowid: number; row?: Record<string, unknown> }[];
      };
      expect(byUndef.success).toBe(true);
      expect(byUndef.matchCount).toBe(1);
      expect(byUndef.matches[0]?.rowid).toBe(1);
      expect(byUndef.matches[0]?.row).toBeDefined();

      // Schema-first positional call, quoted algorithm, and null/BigInt/empty-string coercion
      const schemaPosPhonetic = (await phoneticFn?.(
        "main",
        "phonetic_conds",
        "name",
        "Stephen",
        '"metaphone"',
        5n,
      )) as {
        success: boolean;
        matchCount: number;
      };
      expect(schemaPosPhonetic.success).toBe(true);
      expect(schemaPosPhonetic.matchCount).toBe(2);

      const aliasFallbackPhonetic = (await codeModeTools.get("sqlite_phonetic_match")?.({
        schema: "main",
        name: "phonetic_conds",
        column: "name",
        pattern: "Stephen",
        algorithm: "",
        method: "'metaphone'",
        limit: "",
        offset: null,
        includeRowData: "",
        includeRow: true,
      })) as {
        success: boolean;
        matchCount: number;
        matches: { row?: Record<string, unknown> }[];
      };
      expect(aliasFallbackPhonetic.success).toBe(true);
      expect(aliasFallbackPhonetic.matchCount).toBe(2);
      expect(aliasFallbackPhonetic.matches[0]?.row).toBeDefined();
    });

    it("should preserve VIRTUAL/STORED generated columns in includeRowData, unshadow generated rowid, and support attached-DB positional/trailing schema options", async () => {
      await adapter.executeWriteQuery(
        `CREATE TABLE phonetic_gen_rowid (
          id INTEGER PRIMARY KEY,
          first_name TEXT,
          full_name TEXT GENERATED ALWAYS AS (first_name || ' Smith') VIRTUAL,
          rowid TEXT GENERATED ALWAYS AS ('shadow_' || id) VIRTUAL
        )`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO phonetic_gen_rowid (id, first_name) VALUES (1, 'Stephen')`,
      );

      const fmGen = (await codeModeTools.get("sqlite_fuzzy_match")?.({
        table: "phonetic_gen_rowid",
        column: "first_name",
        search: "Steven X",
        maxDistance: "",
        distance: 2,
        tokenize: "",
        splitWords: false,
      })) as {
        success: boolean;
        tokenized: boolean;
        matchCount: number;
      };
      expect(fmGen.success).toBe(true);
      expect(fmGen.tokenized).toBe(false);
      expect(fmGen.matchCount).toBe(0);

      const fmGenHit = (await tools.get("sqlite_fuzzy_match")?.({
        table: "phonetic_gen_rowid",
        column: "first_name",
        search: "Steven",
        maxDistance: 2,
      })) as {
        success: boolean;
        matches: { rowid: number }[];
      };
      expect(fmGenHit.success).toBe(true);
      expect(fmGenHit.matches[0]?.rowid).toBe(1);

      const pmGen = (await tools.get("sqlite_phonetic_match")?.({
        table: "phonetic_gen_rowid",
        column: "full_name",
        search: "Steven",
        algorithm: "metaphone",
        includeRowData: true,
      })) as {
        success: boolean;
        matchCount: number;
        matches: { rowid: number; row?: Record<string, unknown> }[];
      };
      expect(pmGen.success).toBe(true);
      expect(pmGen.matchCount).toBe(1);
      expect(pmGen.matches[0]?.rowid).toBe(1);
      expect(pmGen.matches[0]?.row?.["full_name"]).toBe("Stephen Smith");
      expect(pmGen.matches[0]?.row?.["rowid"]).toBe("shadow_1");

      await tools.get("sqlite_attach_database")?.({
        path: ":memory:",
        alias: "text_att",
      });
      try {
        await adapter.executeWriteQuery(
          `CREATE TABLE text_att.att_items (id INTEGER PRIMARY KEY, title TEXT)`,
        );
        await adapter.executeWriteQuery(
          `INSERT INTO text_att.att_items VALUES (1, 'strawberry'), (2, 'Stephens')`,
        );

        const api = createSqliteApi(adapter.getToolDefinitions());
        const fuzzyFn = api.text["fuzzyMatch"];
        const phoneticFn = api.text["phoneticMatch"];

        const fAttPos = (await fuzzyFn?.(
          "text_att",
          "att_items",
          "title",
          "strawbery",
          2,
        )) as { success: boolean; matchCount: number };
        expect(fAttPos.success).toBe(true);
        expect(fAttPos.matchCount).toBe(1);

        const fAttTrailing = (await fuzzyFn?.(
          "att_items",
          "title",
          "strawbery",
          { schema: "text_att", maxDistance: 2 },
        )) as { success: boolean; matchCount: number };
        expect(fAttTrailing.success).toBe(true);
        expect(fAttTrailing.matchCount).toBe(1);

        const pAttPos = (await phoneticFn?.(
          "text_att",
          "att_items",
          "title",
          "Stevens",
          "metaphone",
        )) as { success: boolean; matchCount: number };
        expect(pAttPos.success).toBe(true);
        expect(pAttPos.matchCount).toBe(1);

        const pAttTrailing = (await phoneticFn?.(
          "att_items",
          "title",
          "Stevens",
          { schema: "text_att", algorithm: "metaphone" },
        )) as { success: boolean; matchCount: number };
        expect(pAttTrailing.success).toBe(true);
        expect(pAttTrailing.matchCount).toBe(1);

        // 3-arg attached-DB positional with 2-part column ("text_att", "att_items.title", search)
        const fAtt3Arg = (await fuzzyFn?.(
          "text_att",
          "att_items.title",
          "strawbery",
        )) as { success: boolean; matchCount: number };
        expect(fAtt3Arg.success).toBe(true);
        expect(fAtt3Arg.matchCount).toBe(1);

        const pAtt3Arg = (await phoneticFn?.(
          "text_att",
          "att_items.title",
          "Stevens",
        )) as { success: boolean; matchCount: number };
        expect(pAtt3Arg.success).toBe(true);
        expect(pAtt3Arg.matchCount).toBe(1);

        // 4-arg attached-DB positional without explicit maxDistance/algorithm ("text_att", "att_items", "title", search)
        const fAtt4Arg = (await fuzzyFn?.(
          "text_att",
          "att_items",
          "title",
          "strawbery",
        )) as { success: boolean; matchCount: number };
        expect(fAtt4Arg.success).toBe(true);
        expect(fAtt4Arg.matchCount).toBe(1);

        const pAtt4Arg = (await phoneticFn?.(
          "text_att",
          "att_items",
          "title",
          "Stevens",
        )) as { success: boolean; matchCount: number };
        expect(pAtt4Arg.success).toBe(true);
        expect(pAtt4Arg.matchCount).toBe(1);

        // Swapped (table, schema) 4-arg, 3-arg qualified, and 3-arg options positional calls
        const fSwapped4Arg = (await fuzzyFn?.(
          "att_items",
          "text_att",
          "title",
          "strawbery",
        )) as { success: boolean; matchCount: number };
        expect(fSwapped4Arg.success).toBe(true);
        expect(fSwapped4Arg.matchCount).toBe(1);

        const pSwapped4Arg = (await phoneticFn?.(
          "att_items",
          "text_att",
          "title",
          "Stevens",
        )) as { success: boolean; matchCount: number };
        expect(pSwapped4Arg.success).toBe(true);
        expect(pSwapped4Arg.matchCount).toBe(1);

        const fSwappedQual = (await fuzzyFn?.(
          "att_items.title",
          "text_att",
          "strawbery",
        )) as { success: boolean; matchCount: number };
        expect(fSwappedQual.success).toBe(true);
        expect(fSwappedQual.matchCount).toBe(1);

        const pSwappedQual = (await phoneticFn?.(
          "att_items.title",
          "text_att",
          "Stevens",
        )) as { success: boolean; matchCount: number };
        expect(pSwappedQual.success).toBe(true);
        expect(pSwappedQual.matchCount).toBe(1);

        const fSwappedOpts = (await fuzzyFn?.("att_items", "text_att", {
          column: "title",
          search: "strawbery",
        })) as { success: boolean; matchCount: number };
        expect(fSwappedOpts.success).toBe(true);
        expect(fSwappedOpts.matchCount).toBe(1);

        const pSwappedOpts = (await phoneticFn?.("att_items", "text_att", {
          column: "title",
          search: "Stevens",
        })) as { success: boolean; matchCount: number };
        expect(pSwappedOpts.success).toBe(true);
        expect(pSwappedOpts.matchCount).toBe(1);

        // Direct MCP rejects Code Mode table-splitting, Set/string-coercion, and shifted-search heuristics
        for (const [toolName, args] of [
          [
            "sqlite_fuzzy_match",
            { schema: "text_att", table: "att_items.title", search: "strawbery" },
          ],
          [
            "sqlite_phonetic_match",
            { table: "text_att.att_items.title", column: "Stevens" },
          ],
          [
            "sqlite_fuzzy_match",
            {
              columns: new Set(["text_att.att_items.title"]),
              search: "strawbery",
              maxDistance: "'2'",
              tokenize: 1n,
            },
          ],
          [
            "sqlite_phonetic_match",
            {
              cols: ["texts.name"],
              search: "Smyth",
              algorithm: "soundex",
              includeRowData: "'true'",
              limit: '"5"',
            },
          ],
          [
            "sqlite_fuzzy_match",
            { table: '"texts.name"', search: "Alice" },
          ],
          [
            "sqlite_phonetic_match",
            {
              table: '"main.texts.name"',
              column: "Smyth",
              search: "soundex",
            },
          ],
        ] as const) {
          const directRes = (await tools.get(toolName)?.(args)) as {
            success: boolean;
          };
          expect(directRes.success).toBe(false);
        }

        // 2-part table with omitted column or shifted search in Code Mode object calls
        const fQualTable = (await codeModeTools.get("sqlite_fuzzy_match")?.({
          schema: "text_att",
          table: "att_items.title",
          search: "strawbery",
        })) as { success: boolean; matchCount: number };
        expect(fQualTable.success).toBe(true);
        expect(fQualTable.matchCount).toBe(1);

        const pShiftedCol = (await codeModeTools.get("sqlite_phonetic_match")?.({
          table: "text_att.att_items.title",
          column: "Stevens",
        })) as { success: boolean; matchCount: number };
        expect(pShiftedCol.success).toBe(true);
        expect(pShiftedCol.matchCount).toBe(1);

        // Omitted table with 3-part attached-DB column + Set/Array column + BigInt/quoted boolean/numeric coercion
        const fDerived3Part = (await codeModeTools.get("sqlite_fuzzy_match")?.({
          columns: new Set(["text_att.att_items.title"]),
          search: "strawbery",
          maxDistance: "'2'",
          tokenize: 1n,
        })) as { success: boolean; matchCount: number; tokenized: boolean };
        expect(fDerived3Part.success).toBe(true);
        expect(fDerived3Part.tokenized).toBe(true);
        expect(fDerived3Part.matchCount).toBe(1);

        const pDerived2Part = (await codeModeTools.get("sqlite_phonetic_match")?.({
          cols: ["texts.name"],
          search: "Smyth",
          algorithm: "soundex",
          includeRowData: "'true'",
          limit: '"5"',
        })) as {
          success: boolean;
          matchCount: number;
          matches: { row?: Record<string, unknown> }[];
        };
        expect(pDerived2Part.success).toBe(true);
        expect(pDerived2Part.matchCount).toBeGreaterThan(0);
        expect(pDerived2Part.matches[0]?.row).toBeDefined();

        // Outer-quoted 2-part and 3-part qualified column & table positional/object calls
        for (const call of [
          () => fuzzyFn?.('"texts.name"', "Alice"),
          () => fuzzyFn?.('"texts.name"', "Alice", 2),
          () => fuzzyFn?.('"main.texts.name"', "Alice", 2),
          () => fuzzyFn?.('"texts.name"', { search: "Alice", maxDistance: 2 }),
          () => fuzzyFn?.("main", "texts", { column: "name", value: "Alice" }),
          () => fuzzyFn?.("texts", { column: "name", value: "Alice" }),
          () =>
            tools.get("sqlite_fuzzy_match")?.({
              column: '"texts.name"',
              search: "Alice",
            }),
          () =>
            codeModeTools.get("sqlite_fuzzy_match")?.({
              table: '"texts.name"',
              search: "Alice",
            }),
          () =>
            codeModeTools.get("sqlite_fuzzy_match")?.({
              table: '"main.texts.name"',
              column: "Alice",
              search: 2,
            }),
        ]) {
          const res = (await call()) as {
            success: boolean;
            matchCount: number;
          };
          expect(res.success).toBe(true);
          expect(res.matchCount).toBeGreaterThan(0);
        }

        for (const call of [
          () => phoneticFn?.('"texts.name"', "Smyth"),
          () => phoneticFn?.('"texts.name"', "Smyth", "soundex"),
          () => phoneticFn?.('"main.texts.name"', "Smyth", "soundex"),
          () =>
            phoneticFn?.('"texts.name"', {
              search: "Smyth",
              algorithm: "soundex",
            }),
          () =>
            phoneticFn?.("main", "texts", { column: "name", value: "Smyth" }),
          () => phoneticFn?.("texts", { column: "name", value: "Smyth" }),
          () =>
            tools.get("sqlite_phonetic_match")?.({
              column: '"texts.name"',
              search: "Smyth",
            }),
          () =>
            codeModeTools.get("sqlite_phonetic_match")?.({
              table: '"texts.name"',
              search: "Smyth",
            }),
          () =>
            codeModeTools.get("sqlite_phonetic_match")?.({
              table: '"main.texts.name"',
              column: "Smyth",
              search: "soundex",
            }),
        ]) {
          const res = (await call()) as {
            success: boolean;
            matchCount: number;
          };
          expect(res.success).toBe(true);
          expect(res.matchCount).toBeGreaterThan(0);
        }

        // Built-in 2-part schema-qualified table with numeric/algorithm search strings
        await adapter.executeWriteQuery(
          `CREATE TEMP TABLE temp_num_p5 (id INTEGER PRIMARY KEY, big_num INTEGER, label TEXT)`,
        );
        await adapter.executeWriteQuery(
          `INSERT INTO temp.temp_num_p5 VALUES (1, 9007199254740993, 'soundex'), (2, 123, '15')`,
        );
        const fTempBig = (await fuzzyFn?.(
          "temp.temp_num_p5",
          "big_num",
          "9007199254740994",
          1,
        )) as { success: boolean; matchCount: number };
        expect(fTempBig.success).toBe(true);
        expect(fTempBig.matchCount).toBe(1);

        const pTempAlgo = (await phoneticFn?.(
          "temp.temp_num_p5",
          "label",
          "soundex",
        )) as { success: boolean; matchCount: number };
        expect(pTempAlgo.success).toBe(true);
        expect(pTempAlgo.matchCount).toBe(1);

        // Attached-DB 4-arg and 5+-arg positional calls with numeric/algorithm/or-phrase search strings and conditions
        await adapter.executeWriteQuery(
          `INSERT INTO text_att.att_items VALUES (3, '50000'), (4, '15'), (5, 'soundex')`,
        );
        for (const [fnCall, expectedCount] of [
          [() => fuzzyFn?.("text_att", "att_items", "title", "50000"), 1],
          [
            () =>
              fuzzyFn?.("text_att", "att_items", "title", "15", 1, true, {
                id: 4,
              }),
            1,
          ],
          [
            () =>
              fuzzyFn?.(
                "text_att",
                "att_items",
                "title",
                "strawberry or berry",
                2,
                { id: 1 },
              ),
            1,
          ],
          [() => phoneticFn?.("text_att", "att_items", "title", "5000"), 0],
          [
            () =>
              phoneticFn?.("text_att", "att_items", "title", "soundex", {
                id: 5,
              }),
            1,
          ],
        ] as const) {
          const res = (await fnCall()) as {
            success: boolean;
            matchCount: number;
          };
          expect(res.success).toBe(true);
          expect(res.matchCount).toBe(expectedCount);
        }
      } finally {
        await tools.get("sqlite_detach_database")?.({ alias: "text_att" });
      }
    });
  });

  describe("sqlite_text_normalize", () => {
    it("should normalize with NFC", async () => {
      const result = (await tools.get("sqlite_text_normalize")?.({
        table: "texts",
        column: "description",
        mode: "nfc",
        conditions: [{ column: "id", operator: "=", value: 1 }],
      })) as { success: boolean; rowCount: number };

      expect(result.success).toBe(true);
      expect(result.rowCount).toBe(1);
    });

    it("should strip accents, preserve JSON text whitespace, and handle WITHOUT ROWID BLOB PKs", async () => {
      await adapter.executeWriteQuery(
        `CREATE TABLE norm_edge (id BLOB PRIMARY KEY, rowid TEXT, val TEXT) WITHOUT ROWID`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO norm_edge VALUES (X'CAFE', 'shadow_id', '   {"Café":   123}   '), (X'BEEF', 'hangul', '한글')`,
      );

      const result = (await tools.get("sqlite_text_normalize")?.({
        tableName: "norm_edge",
        columnName: "val",
        form: "  strip-accents  ",
        conditions: { rowid: "shadow_id" },
        limit: 5,
        offset: 0,
      })) as {
        success: boolean;
        rows: { rowid: string; original: string; normalized: string }[];
      };

      expect(result.success).toBe(true);
      expect(result.rows[0]?.rowid).toBe("X'CAFE'");
      expect(result.rows[0]?.original).toBe('   {"Café":   123}   ');
      expect(result.rows[0]?.normalized).toBe('   {"Cafe":   123}   ');

      const hangulRes = (await tools.get("sqlite_text_normalize")?.({
        table: "norm_edge",
        column: "val",
        mode: "strip_accents",
        conditions: { rowid: "hangul" },
      })) as {
        success: boolean;
        rows: { rowid: string; original?: string; normalized: string; matches: boolean }[];
      };
      expect(hangulRes.success).toBe(true);
      expect(hangulRes.rows[0]?.normalized).toBe("한글");
      expect(hangulRes.rows[0]?.matches).toBe(true);
      expect(hangulRes.rows[0]?.original).toBeUndefined();

      const api = createSqliteApi(adapter.getToolDefinitions());
      const normalizeFn = api.text["normalize"];
      const posOptsNorm = (await normalizeFn?.(
        "norm_edge",
        "val",
        "nfc",
        { form: "strip_accents", limit: 1 },
      )) as { success: boolean; rowCount: number };
      expect(posOptsNorm.success).toBe(true);
      expect(posOptsNorm.rowCount).toBe(1);

      const badLimit = (await tools.get("sqlite_text_normalize")?.({
        table: "texts",
        column: "name",
        mode: "nfc",
        limit: "0x10",
      })) as { success: boolean; code?: string };
      expect(badLimit.success).toBe(false);

      // 64-bit integer precision, surrogate-safe 100-char truncation, 3-part column, and condition disambiguation
      const boundaryEmoji = "a".repeat(99) + "🚀" + "end";
      await adapter.executeWriteQuery(
        `CREATE TABLE norm_precision (id INTEGER PRIMARY KEY, num INTEGER, txt TEXT, mode TEXT)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO norm_precision VALUES (1, 9007199254740993, '${boundaryEmoji}', 'fast'), (2, -9007199254740993, 'cafe\u0301', 'slow')`,
      );

      const bigIntNorm = (await tools.get("sqlite_text_normalize")?.({
        tbl: "norm_precision",
        column: "main.norm_precision.num",
        mode: '"nfc"',
      })) as {
        success: boolean;
        rows: { rowid: number; normalized: string }[];
      };
      expect(bigIntNorm.success).toBe(true);
      expect(bigIntNorm.rows[0]?.normalized).toBe("9007199254740993");
      expect(bigIntNorm.rows[1]?.normalized).toBe("-9007199254740993");

      const emojiNorm = (await tools.get("sqlite_text_normalize")?.({
        table: "norm_precision",
        column: "txt",
        mode: "remove_accents",
        maxResults: 2,
      })) as {
        success: boolean;
        rows: { rowid: number; normalized: string; original?: string }[];
      };
      expect(emojiNorm.success).toBe(true);
      expect(emojiNorm.rows[0]?.normalized).toBe("a".repeat(99) + "...");
      expect(emojiNorm.rows[1]?.normalized).toBe("cafe");

      const posCondNorm = (await normalizeFn?.(
        "norm_precision",
        "txt",
        "nfc",
        { mode: "slow" },
      )) as {
        success: boolean;
        rowCount: number;
        rows: { rowid: number; normalized: string }[];
      };
      expect(posCondNorm.success).toBe(true);
      expect(posCondNorm.rowCount).toBe(1);
      expect(posCondNorm.rows[0]?.rowid).toBe(2);
      expect(posCondNorm.rows[0]?.normalized).toBe("café");

      const posMainOpts4 = (await normalizeFn?.(
        "main",
        "norm_precision",
        "txt",
        { mode: "nfc", whereClause: "id = 2" },
      )) as {
        success: boolean;
        rowCount: number;
        rows: { rowid: number; normalized: string }[];
      };
      expect(posMainOpts4.success).toBe(true);
      expect(posMainOpts4.rowCount).toBe(1);
      expect(posMainOpts4.rows[0]?.normalized).toBe("café");

      const posMainOpts3 = (await normalizeFn?.(
        "main",
        "norm_precision",
        { column: "txt", mode: "nfc", whereClause: "id = 2" },
      )) as {
        success: boolean;
        rowCount: number;
        rows: { rowid: number; normalized: string }[];
      };
      expect(posMainOpts3.success).toBe(true);
      expect(posMainOpts3.rowCount).toBe(1);
      expect(posMainOpts3.rows[0]?.normalized).toBe("café");

      await tools.get("sqlite_attach_database")?.({
        path: ":memory:",
        alias: "norm_att",
      });
      try {
        await adapter.executeWriteQuery(
          `CREATE TABLE norm_att.att_items (id INTEGER PRIMARY KEY, val TEXT)`,
        );
        await adapter.executeWriteQuery(
          `INSERT INTO norm_att.att_items VALUES (1, 'Café')`,
        );
        const attPosNorm = (await normalizeFn?.(
          "norm_att",
          "att_items",
          "val",
          "strip_accents",
        )) as {
          success: boolean;
          rows: { normalized: string }[];
        };
        expect(attPosNorm.success).toBe(true);
        expect(attPosNorm.rows[0]?.normalized).toBe("Cafe");

        const attPosOpts4 = (await normalizeFn?.(
          "norm_att",
          "att_items",
          "val",
          { mode: "strip_accents" },
        )) as {
          success: boolean;
          rows: { normalized: string }[];
        };
        expect(attPosOpts4.success).toBe(true);
        expect(attPosOpts4.rows[0]?.normalized).toBe("Cafe");

        const attPosOpts3 = (await normalizeFn?.(
          "norm_att",
          "att_items",
          { column: "val", mode: "strip_accents" },
        )) as {
          success: boolean;
          rows: { normalized: string }[];
        };
        expect(attPosOpts3.success).toBe(true);
        expect(attPosOpts3.rows[0]?.normalized).toBe("Cafe");

        const attPos3Arg = (await normalizeFn?.(
          "norm_att",
          "att_items.val",
          "strip_accents",
        )) as {
          success: boolean;
          rows: { normalized: string }[];
        };
        expect(attPos3Arg.success).toBe(true);
        expect(attPos3Arg.rows[0]?.normalized).toBe("Cafe");

        const attQualified2Arg = (await normalizeFn?.(
          "norm_att.att_items.val",
          "strip_accents",
          "'1'",
        )) as {
          success: boolean;
          rows: { normalized: string }[];
        };
        expect(attQualified2Arg.success).toBe(true);
        expect(attQualified2Arg.rows[0]?.normalized).toBe("Cafe");

        const normSetColsDirect = (await tools.get("sqlite_text_normalize")?.({
          columns: new Set(["norm_att.att_items.val"]),
          mode: "strip_accents",
          limit: '"5"',
        })) as { success: boolean };
        expect(normSetColsDirect.success).toBe(false);

        const normSetCols = (await codeModeTools.get("sqlite_text_normalize")?.({
          columns: new Set(["norm_att.att_items.val"]),
          mode: "strip_accents",
          limit: '"5"',
        })) as {
          success: boolean;
          rows: { normalized: string }[];
        };
        expect(normSetCols.success).toBe(true);
        expect(normSetCols.rows[0]?.normalized).toBe("Cafe");

        const normSwappedMain = (await normalizeFn?.(
          "norm_precision",
          "main",
          "txt",
          "nfc",
          "id = 2",
        )) as {
          success: boolean;
          rowCount: number;
          rows: { normalized: string }[];
        };
        expect(normSwappedMain.success).toBe(true);
        expect(normSwappedMain.rowCount).toBe(1);
        expect(normSwappedMain.rows[0]?.normalized).toBe("café");

        const normSwappedMainOpts3 = (await normalizeFn?.(
          "norm_precision",
          "main",
          { column: "txt", mode: "nfc", whereClause: "id = 2" },
        )) as {
          success: boolean;
          rowCount: number;
          rows: { normalized: string }[];
        };
        expect(normSwappedMainOpts3.success).toBe(true);
        expect(normSwappedMainOpts3.rowCount).toBe(1);
        expect(normSwappedMainOpts3.rows[0]?.normalized).toBe("café");

        const normMainTableCol = (await normalizeFn?.(
          "main",
          "norm_precision.txt",
          "nfc",
          "id = 2",
        )) as {
          success: boolean;
          rowCount: number;
          rows: { normalized: string }[];
        };
        expect(normMainTableCol.success).toBe(true);
        expect(normMainTableCol.rowCount).toBe(1);
        expect(normMainTableCol.rows[0]?.normalized).toBe("café");

        const normArrayAliasDirect = (await tools.get(
          "sqlite_text_normalize",
        )?.({
          tableName: ["norm_precision"],
          columnName: new Set(["txt"]),
          mode: "nfc",
          whereClause: new Map([["id", 2]]),
        })) as { success: boolean };
        expect(normArrayAliasDirect.success).toBe(false);

        const normArrayAliasAndMapWhere = (await codeModeTools.get(
          "sqlite_text_normalize",
        )?.({
          tableName: ["norm_precision"],
          columnName: new Set(["txt"]),
          mode: "nfc",
          whereClause: new Map([["id", 2]]),
        })) as {
          success: boolean;
          rowCount: number;
          rows: { normalized: string }[];
        };
        expect(normArrayAliasAndMapWhere.success).toBe(true);
        expect(normArrayAliasAndMapWhere.rowCount).toBe(1);
        expect(normArrayAliasAndMapWhere.rows[0]?.normalized).toBe("café");

        const normShiftedDirect = (await tools.get("sqlite_text_normalize")?.({
          table: '"main.norm_precision.txt"',
          column: "nfc",
          mode: 2,
        })) as { success: boolean };
        expect(normShiftedDirect.success).toBe(false);

        for (const call of [
          () => normalizeFn?.('"norm_precision.txt"', "nfc", 2),
          () => normalizeFn?.('"main.norm_precision.txt"', "nfc", 2),
          () =>
            normalizeFn?.(
              "norm_precision.txt",
              "nfc",
              new Set([{ id: 2 }]),
              1,
            ),
          () =>
            normalizeFn?.(
              "norm_precision.txt",
              "nfc",
              new Map([["id", 2]]),
              1,
            ),
          () =>
            codeModeTools.get("sqlite_text_normalize")?.({
              table: '"main.norm_precision.txt"',
              column: "nfc",
              mode: 2,
            }),
        ]) {
          const res = (await call()) as {
            success: boolean;
            rowCount: number;
          };
          expect(res.success).toBe(true);
          expect(res.rowCount).toBeGreaterThan(0);
        }
      } finally {
        await tools.get("sqlite_detach_database")?.({ alias: "norm_att" });
      }
    });
  });

  describe("sqlite_text_validate", () => {
    it("should validate email pattern", async () => {
      const result = (await tools.get("sqlite_text_validate")?.({
        table: "texts",
        column: "email",
        pattern: "email",
      })) as { success: boolean; totalRows: number; validCount: number };

      expect(result.success).toBe(true);
      expect(result.validCount).toBe(result.totalRows);
    });

    it("should validate custom pattern with flags, reject whitespace URLs and padded numeric JSON literals, and support Code Mode positional options", async () => {
      await adapter.executeWriteQuery(
        `CREATE TABLE val_edge (k1 TEXT, k2 BLOB, rowid TEXT, val TEXT, url_col TEXT, phone_col TEXT, PRIMARY KEY (k1, k2)) WITHOUT ROWID`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO val_edge VALUES ('p1', X'ABCD', 'shadow', '   123   ', 'http://a ', '+1 (555) 123-4567')`,
      );

      const numRes = (await tools.get("sqlite_text_validate")?.({
        table: "val_edge",
        column: "val",
        pattern: "custom",
        customPattern: "^\\d+$",
      })) as {
        success: boolean;
        validCount: number;
        invalidCount: number;
        invalidRows: { rowid: string; value: string }[];
      };
      expect(numRes.success).toBe(true);
      expect(numRes.validCount).toBe(0);
      expect(numRes.invalidCount).toBe(1);
      expect(numRes.invalidRows[0]?.rowid).toBe(`["p1","X'ABCD'"]`);
      expect(numRes.invalidRows[0]?.value).toBe("   123   ");

      const phoneRes = (await tools.get("sqlite_text_validate")?.({
        table: "val_edge",
        column: "phone_col",
        pattern: "phone",
      })) as { success: boolean; validCount: number; invalidCount: number };
      expect(phoneRes.success).toBe(true);
      expect(phoneRes.validCount).toBe(1);
      expect(phoneRes.invalidCount).toBe(0);

      const urlRes = (await tools.get("sqlite_text_validate")?.({
        table: "val_edge",
        column: "url_col",
        pattern: "url",
      })) as { success: boolean; validCount: number; invalidCount: number };
      expect(urlRes.success).toBe(true);
      expect(urlRes.validCount).toBe(0);
      expect(urlRes.invalidCount).toBe(1);

      const customRes = (await tools.get("sqlite_text_validate")?.({
        table: "texts",
        column: "email",
        type: "custom",
        regex: "^[A-Z]+@",
        flags: "i",
        conditions: [{ column: "id", operator: "<=", value: 2 }],
        offset: 1,
      })) as { success: boolean; totalRows: number; validCount: number };
      expect(customRes.success).toBe(true);
      expect(customRes.totalRows).toBe(1);
      expect(customRes.validCount).toBe(1);

      const api = createSqliteApi(adapter.getToolDefinitions());
      const validateFn = api.text["validate"];
      const posOptsVal = (await validateFn?.(
        "texts",
        "email",
        "email",
        { maxInvalid: 5, limit: 2 },
      )) as { success: boolean; totalRows: number; validCount: number };
      expect(posOptsVal.success).toBe(true);
      expect(posOptsVal.totalRows).toBe(2);
      expect(posOptsVal.validCount).toBe(2);

      const posCustomOptsVal = (await validateFn?.(
        "texts",
        "email",
        "custom",
        { customPattern: "^[a-z]+@", customFlags: "i", maxInvalid: 5 },
      )) as { success: boolean; validCount: number };
      expect(posCustomOptsVal.success).toBe(true);
      expect(posCustomOptsVal.validCount).toBeGreaterThan(0);

      const posUndefFlagsVal = (await validateFn?.(
        "texts",
        "email",
        "custom",
        "^[a-z]+@",
        undefined,
        [{ column: "id", operator: "=", value: 1 }],
      )) as { success: boolean; totalRows: number; validCount: number };
      expect(posUndefFlagsVal.success).toBe(true);
      expect(posUndefFlagsVal.totalRows).toBe(1);
      expect(posUndefFlagsVal.validCount).toBe(1);

      // 64-bit integer precision, surrogate-safe 100-char truncation, auto-inferred custom pattern, and condition disambiguation
      const boundaryEmoji = "a".repeat(99) + "🚀" + "end";
      await adapter.executeWriteQuery(
        `CREATE TABLE val_precision (id INTEGER PRIMARY KEY, num INTEGER, txt TEXT, mode TEXT, flags TEXT)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO val_precision VALUES (1, 9007199254740993, '${boundaryEmoji}', 'fast', 'flagged'), (2, -9007199254740993, 'alice@example.com', 'slow', 'normal')`,
      );

      const bigIntVal = (await tools.get("sqlite_text_validate")?.({
        tbl: "val_precision",
        column: "main.val_precision.num",
        customPattern: "^9007199254740993$",
      })) as {
        success: boolean;
        validCount: number;
        invalidCount: number;
        invalidRows: { rowid: number; value: string }[];
      };
      expect(bigIntVal.success).toBe(true);
      expect(bigIntVal.validCount).toBe(1);
      expect(bigIntVal.invalidCount).toBe(1);
      expect(bigIntVal.invalidRows[0]?.value).toBe("-9007199254740993");

      const emojiVal = (await tools.get("sqlite_text_validate")?.({
        table: "val_precision",
        column: "txt",
        pattern: "e-mail",
        maxErrors: 1,
      })) as {
        success: boolean;
        validCount: number;
        invalidCount: number;
        invalidRows: { rowid: number; value: string }[];
      };
      expect(emojiVal.success).toBe(true);
      expect(emojiVal.validCount).toBe(1);
      expect(emojiVal.invalidCount).toBe(1);
      expect(emojiVal.invalidRows[0]?.value).toBe("a".repeat(99) + "...");

      const posCondVal = (await validateFn?.(
        "val_precision",
        "txt",
        "email",
        { mode: "slow", flags: "normal" },
      )) as {
        success: boolean;
        totalRows: number;
        validCount: number;
      };
      expect(posCondVal.success).toBe(true);
      expect(posCondVal.totalRows).toBe(1);
      expect(posCondVal.validCount).toBe(1);

      const posMainVal4 = (await validateFn?.(
        "main",
        "texts",
        "email",
        { pattern: "email", limit: 2 },
      )) as { success: boolean; totalRows: number; validCount: number };
      expect(posMainVal4.success).toBe(true);
      expect(posMainVal4.totalRows).toBe(2);
      expect(posMainVal4.validCount).toBe(2);

      const posMainVal3 = (await validateFn?.(
        "main",
        "texts",
        { column: "email", pattern: "email", limit: 2 },
      )) as { success: boolean; totalRows: number; validCount: number };
      expect(posMainVal3.success).toBe(true);
      expect(posMainVal3.totalRows).toBe(2);
      expect(posMainVal3.validCount).toBe(2);

      const posUndefPatternVal = (await validateFn?.(
        "texts",
        "email",
        undefined,
        "^[A-Z]+@",
        "i",
      )) as { success: boolean; totalRows: number; validCount: number };
      expect(posUndefPatternVal.success).toBe(true);
      expect(posUndefPatternVal.validCount).toBe(posUndefPatternVal.totalRows);

      const posNullPatternVal = (await validateFn?.(
        "texts",
        "email",
        null,
        "^[A-Z]+@",
        "i",
      )) as { success: boolean; totalRows: number; validCount: number };
      expect(posNullPatternVal.success).toBe(true);
      expect(posNullPatternVal.validCount).toBe(posNullPatternVal.totalRows);

      const emptyAliasDirect = (await tools.get("sqlite_text_validate")?.({
        table: "val_precision",
        column: "txt",
        pattern: null,
        customPattern: "^[A-Z]+@",
        customFlags: "",
        flags: "i",
        maxInvalid: "",
        maxErrors: 1,
      })) as { success: boolean };
      expect(emptyAliasDirect.success).toBe(false);

      const emptyAliasFallbackVal = (await codeModeTools.get("sqlite_text_validate")?.({
        table: "val_precision",
        column: "txt",
        pattern: null,
        customPattern: "^[A-Z]+@",
        customFlags: "",
        flags: "i",
        maxInvalid: "",
        maxErrors: 1,
      })) as {
        success: boolean;
        validCount: number;
        invalidCount: number;
        invalidRows: { rowid: number }[];
      };
      expect(emptyAliasFallbackVal.success).toBe(true);
      expect(emptyAliasFallbackVal.validCount).toBe(1);
      expect(emptyAliasFallbackVal.invalidCount).toBe(1);
      expect(emptyAliasFallbackVal.invalidRows.length).toBe(1);

      const rxDirect = (await tools.get("sqlite_text_validate")?.({
        table: "val_precision",
        column: "txt",
        pattern: /^[A-Z]+@/i,
        customFlags: "",
      })) as { success: boolean };
      expect(rxDirect.success).toBe(false);

      const rxEmptyFlagsVal = (await codeModeTools.get("sqlite_text_validate")?.({
        table: "val_precision",
        column: "txt",
        pattern: /^[A-Z]+@/i,
        customFlags: "",
      })) as {
        success: boolean;
        validCount: number;
        invalidCount: number;
      };
      expect(rxEmptyFlagsVal.success).toBe(true);
      expect(rxEmptyFlagsVal.validCount).toBe(1);
      expect(rxEmptyFlagsVal.invalidCount).toBe(1);

      await tools.get("sqlite_attach_database")?.({
        path: ":memory:",
        alias: "val_att",
      });
      try {
        await adapter.executeWriteQuery(
          `CREATE TABLE val_att.att_items (id INTEGER PRIMARY KEY, email TEXT)`,
        );
        await adapter.executeWriteQuery(
          `INSERT INTO val_att.att_items VALUES (1, 'user@example.com'), (2, 'bad')`,
        );
        const attPosVal = (await validateFn?.(
          "val_att",
          "att_items",
          "email",
          "email",
        )) as { success: boolean; validCount: number; invalidCount: number };
        expect(attPosVal.success).toBe(true);
        expect(attPosVal.validCount).toBe(1);
        expect(attPosVal.invalidCount).toBe(1);

        const attPosValOpts4 = (await validateFn?.(
          "val_att",
          "att_items",
          "email",
          { pattern: "email" },
        )) as { success: boolean; validCount: number; invalidCount: number };
        expect(attPosValOpts4.success).toBe(true);
        expect(attPosValOpts4.validCount).toBe(1);
        expect(attPosValOpts4.invalidCount).toBe(1);

        const attPosValOpts3 = (await validateFn?.(
          "val_att",
          "att_items",
          { column: "email", pattern: "email" },
        )) as { success: boolean; validCount: number; invalidCount: number };
        expect(attPosValOpts3.success).toBe(true);
        expect(attPosValOpts3.validCount).toBe(1);
        expect(attPosValOpts3.invalidCount).toBe(1);

        const attPosVal3Arg = (await validateFn?.(
          "val_att",
          "att_items.email",
          "email",
        )) as { success: boolean; validCount: number; invalidCount: number };
        expect(attPosVal3Arg.success).toBe(true);
        expect(attPosVal3Arg.validCount).toBe(1);
        expect(attPosVal3Arg.invalidCount).toBe(1);

        const attQualifiedVal2Arg = (await validateFn?.(
          "val_att.att_items.email",
          "email",
          { maxInvalid: "'1'" },
        )) as { success: boolean; validCount: number; invalidCount: number };
        expect(attQualifiedVal2Arg.success).toBe(true);
        expect(attQualifiedVal2Arg.validCount).toBe(1);
        expect(attQualifiedVal2Arg.invalidCount).toBe(1);

        const valQualifiedRx = (await validateFn?.(
          "texts.email",
          /^[a-z]+@/i,
        )) as { success: boolean; validCount: number };
        expect(valQualifiedRx.success).toBe(true);
        expect(valQualifiedRx.validCount).toBeGreaterThan(0);

        const valTrailingRx = (await validateFn?.(
          "texts",
          "email",
          "email",
          { pattern: /^[a-z]+@/i },
        )) as { success: boolean; validCount: number };
        expect(valTrailingRx.success).toBe(true);
        expect(valTrailingRx.validCount).toBeGreaterThan(0);

        const valSetColsDirect = (await tools.get("sqlite_text_validate")?.({
          cols: ["val_att.att_items.email"],
          pattern: "email",
          maxInvalid: '"2"',
        })) as { success: boolean };
        expect(valSetColsDirect.success).toBe(false);

        const valSetCols = (await codeModeTools.get("sqlite_text_validate")?.({
          cols: ["val_att.att_items.email"],
          pattern: "email",
          maxInvalid: '"2"',
        })) as { success: boolean; validCount: number; invalidCount: number };
        expect(valSetCols.success).toBe(true);
        expect(valSetCols.validCount).toBe(1);
        expect(valSetCols.invalidCount).toBe(1);

        const valSwappedMain = (await validateFn?.(
          "texts",
          "main",
          "email",
          "email",
          "id = 1",
        )) as { success: boolean; totalRows: number; validCount: number };
        expect(valSwappedMain.success).toBe(true);
        expect(valSwappedMain.totalRows).toBe(1);
        expect(valSwappedMain.validCount).toBe(1);

        const valSwappedMainOpts3 = (await validateFn?.(
          "texts",
          "main",
          { column: "email", pattern: "email", limit: 2 },
        )) as { success: boolean; totalRows: number; validCount: number };
        expect(valSwappedMainOpts3.success).toBe(true);
        expect(valSwappedMainOpts3.totalRows).toBe(2);
        expect(valSwappedMainOpts3.validCount).toBe(2);

        const valMainTableColCustom = (await validateFn?.(
          "main",
          "texts.email",
          "custom",
          "^[A-Z]+@",
          "'i'",
          "id = 1",
        )) as { success: boolean; totalRows: number; validCount: number };
        expect(valMainTableColCustom.success).toBe(true);
        expect(valMainTableColCustom.totalRows).toBe(1);
        expect(valMainTableColCustom.validCount).toBe(1);

        const valArrayAliasDirect = (await tools.get(
          "sqlite_text_validate",
        )?.({
          table: new Set(["texts"]),
          columnName: ["email"],
          pattern: "custom",
          customPattern: "^[A-Z]+@",
          customFlags: " 'i' ",
          whereClause: new Set([{ column: "id", operator: "=", value: 1 }]),
        })) as { success: boolean };
        expect(valArrayAliasDirect.success).toBe(false);

        const valArrayAliasAndQuotedFlags = (await codeModeTools.get(
          "sqlite_text_validate",
        )?.({
          table: new Set(["texts"]),
          columnName: ["email"],
          pattern: "custom",
          customPattern: "^[A-Z]+@",
          customFlags: " 'i' ",
          whereClause: new Set([{ column: "id", operator: "=", value: 1 }]),
        })) as { success: boolean; totalRows: number; validCount: number };
        expect(valArrayAliasAndQuotedFlags.success).toBe(true);
        expect(valArrayAliasAndQuotedFlags.totalRows).toBe(1);
        expect(valArrayAliasAndQuotedFlags.validCount).toBe(1);

        const valShiftedDirect = (await tools.get("sqlite_text_validate")?.({
          table: '"main.texts.email"',
          column: "email",
          pattern: 2,
        })) as { success: boolean };
        expect(valShiftedDirect.success).toBe(false);

        for (const call of [
          () => validateFn?.('"texts.email"', "email", 2),
          () => validateFn?.('"main.texts.email"', "email", 2),
          () =>
            validateFn?.(
              "texts",
              "email",
              "email",
              undefined,
              new Set([{ id: 1 }]),
            ),
          () =>
            validateFn?.(
              "texts",
              "email",
              "email",
              undefined,
              new Map([["id", 1]]),
            ),
          () =>
            codeModeTools.get("sqlite_text_validate")?.({
              table: '"main.texts.email"',
              column: "email",
              pattern: 2,
            }),
        ]) {
          const res = (await call()) as {
            success: boolean;
            totalRows: number;
            validCount: number;
          };
          expect(res.success).toBe(true);
          expect(res.validCount).toBe(res.totalRows);
        }
      } finally {
        await tools.get("sqlite_detach_database")?.({ alias: "val_att" });
      }
    });
  });

  describe("sqlite_advanced_search", () => {
    it("should perform multi-technique search", async () => {
      const result = (await tools.get("sqlite_advanced_search")?.({
        table: "texts",
        column: "name",
        searchTerm: "Alice",
        techniques: ["exact", "fuzzy"],
      })) as { success: boolean; matchCount: number };

      expect(result.success).toBe(true);
      expect(result.matchCount).toBeGreaterThan(0);
    });

    it("should include facets when requested", async () => {
      const result = (await tools.get("sqlite_advanced_search")?.({
        table: "texts",
        column: "name",
        searchTerm: "Alice",
        techniques: ["exact", "fuzzy", "phonetic"],
        includeFacets: true,
      })) as {
        success: boolean;
        facets?: { exact: number };
        matches: { bestType: string; matchTypes: string[] }[];
      };

      expect(result.success).toBe(true);
      expect(result.facets).toBeDefined();
      expect(typeof result.facets?.exact).toBe("number");
      // Exact match should win tie over fuzzy (both 1.0)
      const exactRow = result.matches.find((m) =>
        m.matchTypes.includes("exact"),
      );
      expect(exactRow?.bestType).toBe("exact");
    });

    it("should prevent >255 char truncation false positives, strip punctuation in word matching, and support WITHOUT ROWID BLOB PKs", async () => {
      await adapter.executeWriteQuery(
        `CREATE TABLE adv_edge (id BLOB PRIMARY KEY, rowid TEXT, val TEXT) WITHOUT ROWID`,
      );
      const longPrefix = "A".repeat(260);
      const longDiff = "A".repeat(260) + "B".repeat(200);
      await adapter.executeWriteQuery(
        `INSERT INTO adv_edge VALUES (X'CAFE', 'shadow', 'Hello, world!'), (X'BEEF', 'shadow2', '${longDiff}')`,
      );

      const punctDirectRejected = (await tools.get("sqlite_advanced_search")?.({
        tableName: "adv_edge",
        columnName: "val",
        query: "  world  ",
        techniques: "fuzzy, phonetic",
        minSimilarity: 0.9,
        conditions: { rowid: "shadow" },
      })) as { success: boolean; code?: string };
      expect(punctDirectRejected.success).toBe(false);
      expect(punctDirectRejected.code).toBe("VALIDATION_ERROR");

      const punctRes = (await tools.get("sqlite_advanced_search")?.({
        tableName: "adv_edge",
        columnName: "val",
        query: "  world  ",
        techniques: ["fuzzy", "phonetic"],
        minSimilarity: 0.9,
        conditions: { rowid: "shadow" },
      })) as {
        success: boolean;
        matchCount: number;
        matches: { rowid: string; bestScore: number; matchTypes: string[] }[];
      };
      expect(punctRes.success).toBe(true);
      expect(punctRes.matchCount).toBe(1);
      expect(punctRes.matches[0]?.rowid).toBe("X'CAFE'");
      expect(punctRes.matches[0]?.bestScore).toBe(1);
      expect(punctRes.matches[0]?.matchTypes).toContain("phonetic");

      const punctCodeModeRes = (await codeModeTools.get("sqlite_advanced_search")?.({
        tableName: "adv_edge",
        columnName: "val",
        query: "  world  ",
        techniques: "fuzzy, phonetic",
        minSimilarity: 0.9,
        conditions: { rowid: "shadow" },
      })) as {
        success: boolean;
        matchCount: number;
        matches: { rowid: string; bestScore: number; matchTypes: string[] }[];
      };
      expect(punctCodeModeRes.success).toBe(true);
      expect(punctCodeModeRes.matchCount).toBe(1);
      expect(punctCodeModeRes.matches[0]?.rowid).toBe("X'CAFE'");

      const longRes = (await tools.get("sqlite_advanced_search")?.({
        table: "adv_edge",
        column: "val",
        searchTerm: longPrefix,
        techniques: ["fuzzy"],
        fuzzyThreshold: 0.9,
      })) as { success: boolean; matchCount: number };
      expect(longRes.success).toBe(true);
      expect(longRes.matchCount).toBe(0);

      // >255 char strings that share the first 255 chars and are within threshold should match
      const longNearMatch = "A".repeat(260) + "B".repeat(10);
      await adapter.executeWriteQuery(
        `INSERT INTO adv_edge VALUES (X'FACE', 'shadow3', '${longNearMatch}')`,
      );
      const longMatchRes = (await codeModeTools.get("sqlite_advanced_search")?.({
        table: "",
        tableName: "adv_edge",
        column: "   ",
        columnName: "val",
        searchTerm: "",
        query: longPrefix + "\x00",
        techniques: ["fuzzy"],
        fuzzyThreshold: 0.9,
      })) as { success: boolean; matchCount: number };
      expect(longMatchRes.success).toBe(true);
      expect(longMatchRes.matchCount).toBe(1);

      // Implicit rowid column and multi-word punctuation-stripped fuzzy phrase matching
      const rowidRes = (await tools.get("sqlite_advanced_search")?.({
        table: "texts",
        column: "rowid",
        searchTerm: "1",
        techniques: ["exact"],
      })) as { success: boolean; matchCount: number };
      expect(rowidRes.success).toBe(true);
      expect(rowidRes.matchCount).toBe(1);

      const multiPhraseRes = (await tools.get("sqlite_advanced_search")?.({
        table: "adv_edge",
        column: "val",
        searchTerm: "Hello world",
        techniques: ["fuzzy"],
        fuzzyThreshold: 0.9,
      })) as { success: boolean; matchCount: number };
      expect(multiPhraseRes.success).toBe(true);
      expect(multiPhraseRes.matchCount).toBe(1);
    });

    it("should preserve 64-bit integer precision, avoid surrogate splitting at 100-char boundary, and disambiguate Code Mode positional conditions", async () => {
      const boundaryEmoji = "A".repeat(99) + "😀" + "B".repeat(20);
      await adapter.executeWriteQuery(
        `CREATE TABLE adv_precision (id INTEGER PRIMARY KEY, big_num INTEGER, emoji_text TEXT, type TEXT, mode TEXT, method TEXT)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO adv_precision VALUES (1, 9007199254740993, ?, 'vip', 'fast', 'POST'), (2, -9007199254740995, 'Alice Smith', 'regular', 'slow', 'GET')`,
        [boundaryEmoji],
      );

      // 64-bit integer precision
      const bigIntRes = (await tools.get("sqlite_advanced_search")?.({
        tbl: "adv_precision",
        col: "big_num",
        q: "9007199254740993",
        technique: "exact",
        maxRows: 5,
      })) as {
        success: boolean;
        matchCount: number;
        matches: { rowid: number; text: string }[];
      };
      expect(bigIntRes.success).toBe(true);
      expect(bigIntRes.matchCount).toBe(1);
      expect(bigIntRes.matches[0]?.rowid).toBe(1);
      expect(bigIntRes.matches[0]?.text).toBe("9007199254740993");

      // Surrogate-safe truncation at 100-char boundary for text and searchTerm
      const emojiRes = (await tools.get("sqlite_advanced_search")?.({
        table: "adv_precision",
        column: "emoji_text",
        searchTerm: boundaryEmoji,
        techniques: ["exact"],
      })) as {
        success: boolean;
        searchTerm: string;
        matchCount: number;
        matches: { text: string }[];
      };
      expect(emojiRes.success).toBe(true);
      expect(emojiRes.matchCount).toBe(1);
      expect(emojiRes.searchTerm).toBe("A".repeat(99) + "...");
      expect(emojiRes.matches[0]?.text).toBe("A".repeat(99) + "...");

      // Code Mode positional condition disambiguation
      const api = createSqliteApi(adapter.getToolDefinitions());
      const advFn = api.text["advancedSearch"];
      expect(advFn).toBeDefined();

      const byType = (await advFn?.("adv_precision", "emoji_text", "Alice", {
        type: "regular",
      })) as {
        success: boolean;
        matchCount: number;
        matches: { rowid: number }[];
      };
      expect(byType.success).toBe(true);
      expect(byType.matchCount).toBe(1);
      expect(byType.matches[0]?.rowid).toBe(2);

      const byMethodCond = (await advFn?.(
        "adv_precision",
        "emoji_text",
        "Alice",
        undefined,
        "0.5",
        { method: "GET" },
        "5",
        "0",
        "true",
      )) as {
        success: boolean;
        matchCount: number;
        facets?: Record<string, number>;
        matches: { rowid: number }[];
      };
      expect(byMethodCond.success).toBe(true);
      expect(byMethodCond.matchCount).toBe(1);
      expect(byMethodCond.facets).toBeDefined();
      expect(byMethodCond.matches[0]?.rowid).toBe(2);

      const byJsonWhere = (await advFn?.(
        "adv_precision",
        "emoji_text",
        "Alice",
        '{"mode":"fast"}',
      )) as {
        success: boolean;
        matchCount: number;
      };
      expect(byJsonWhere.success).toBe(true);
      expect(byJsonWhere.matchCount).toBe(0);
    });
  });

  describe("sqlite_hybrid_search", () => {
    beforeEach(async () => {
      // Create a test table with vectors
      await adapter.executeWriteQuery(`
        CREATE TABLE vector_docs (
          id INTEGER PRIMARY KEY,
          title TEXT,
          embedding TEXT
        )
      `);

      await adapter.executeWriteQuery(`
        INSERT INTO vector_docs (id, title, embedding) VALUES
        (1, 'Database Systems', '[0.9, 0.1, 0.0]'),
        (2, 'Machine Learning', '[0.1, 0.9, 0.0]'),
        (3, 'Vector Search', '[0.5, 0.5, 0.0]')
      `);
    });

    it("should combine text and vector scores using RRF", async () => {
      const result = (await tools.get("sqlite_hybrid_search")?.({
        table: "vector_docs",
        query: "Database",
        vectorColumn: "embedding",
        queryVector: [1.0, 0.0, 0.0],
        limit: 10,
        rrfK: 60,
      })) as {
        success: boolean;
        matchCount: number;
        results: {
          rowid: number;
          rrfScore: number;
          vectorSimilarity?: number;
        }[];
      };

      expect(result.success).toBe(true);
      expect(result.matchCount).toBe(3);
      expect(result.results[0]?.rowid).toBeDefined();
      expect(result.results[0]?.rrfScore).toBeGreaterThan(0);
      expect(result.results[0]?.vectorSimilarity).toBeDefined();
    });

    it("should support FTS-only, vector-only, conditions, and reject non-FTS ftsTable or zero weights", async () => {
      await adapter.executeWriteQuery(
        `CREATE VIRTUAL TABLE vector_docs_fts USING fts5(title, content='vector_docs', content_rowid='id')`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO vector_docs_fts(rowid, title) SELECT id, title FROM vector_docs`,
      );

      // FTS-only (no queryVector) with auto-discovered vector_docs_fts
      const ftsOnly = (await tools.get("sqlite_hybrid_search")?.({
        table: "vector_docs",
        query: "Database",
        conditions: { id: 1 },
      })) as {
        success: boolean;
        matchCount: number;
        results: { rowid: number }[];
      };
      expect(ftsOnly.success).toBe(true);
      expect(ftsOnly.matchCount).toBe(1);
      expect(ftsOnly.results[0]?.rowid).toBe(1);

      // Non-FTS ftsTable rejected with VALIDATION_ERROR
      const badFts = (await tools.get("sqlite_hybrid_search")?.({
        table: "vector_docs",
        query: "Database",
        ftsTable: "vector_docs",
      })) as { success: boolean; code?: string };
      expect(badFts.success).toBe(false);
      expect(badFts.code).toBe("VALIDATION_ERROR");

      // Both weights 0 rejected
      const zeroWeights = (await tools.get("sqlite_hybrid_search")?.({
        table: "vector_docs",
        query: "Database",
        ftsWeight: 0,
        vectorWeight: 0,
      })) as { success: boolean; code?: string };
      expect(zeroWeights.success).toBe(false);
      expect(zeroWeights.code).toBe("VALIDATION_ERROR");
    });

    it("should handle binary queryVector buffers, detail=none FTS5 errors, dot overflow skipping, and Code Mode positional args", async () => {
      await adapter.executeWriteQuery(
        `CREATE VIRTUAL TABLE vector_docs_fts USING fts5(title, content='vector_docs', content_rowid='id')`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO vector_docs_fts(rowid, title) SELECT id, title FROM vector_docs`,
      );

      // Direct rejects Uint8Array / CSV queryVector while Code Mode coerces them
      const f32 = new Float32Array([1.0, 0.0, 0.0]);
      const rawBytes = new Uint8Array(
        f32.buffer,
        f32.byteOffset,
        f32.byteLength,
      );
      const binDirectRejected = (await tools.get("sqlite_hybrid_search")?.({
        table: "",
        tableName: "vector_docs",
        vectorCol: "embedding",
        vector: rawBytes,
        limit: 2,
      })) as { success: boolean; code?: string };
      expect(binDirectRejected.success).toBe(false);
      expect(binDirectRejected.code).toBe("VALIDATION_ERROR");

      const binRes = (await codeModeTools.get("sqlite_hybrid_search")?.({
        table: "",
        tableName: "vector_docs",
        vectorCol: "embedding",
        vector: rawBytes,
        limit: 2,
      })) as { success: boolean; matchCount: number };
      expect(binRes.success).toBe(true);
      expect(binRes.matchCount).toBe(3);

      const trailingCommaDirectRejected = (await tools.get("sqlite_hybrid_search")?.({
        table: "vector_docs",
        vectorColumn: "embedding",
        queryVector: "[1.0, 0.0, 0.0,]",
      })) as { success: boolean; code?: string };
      expect(trailingCommaDirectRejected.success).toBe(false);
      expect(trailingCommaDirectRejected.code).toBe("VALIDATION_ERROR");

      const trailingCommaRes = (await codeModeTools.get("sqlite_hybrid_search")?.({
        table: "vector_docs",
        vectorColumn: "embedding",
        queryVector: "[1.0, 0.0, 0.0,]",
      })) as { success: boolean; matchCount: number };
      expect(trailingCommaRes.success).toBe(true);
      expect(trailingCommaRes.matchCount).toBe(3);

      const unclosedBracketRes = (await tools.get("sqlite_hybrid_search")?.({
        table: "vector_docs",
        vectorColumn: "embedding",
        queryVector: "[1.0, 0.0, 0.0",
      })) as { success: boolean; code?: string };
      expect(unclosedBracketRes.success).toBe(false);
      expect(unclosedBracketRes.code).toBe("VALIDATION_ERROR");

      // detail=none FTS5 phrase query error translation
      await adapter.executeWriteQuery(
        `CREATE VIRTUAL TABLE fts_none USING fts5(title, detail=none)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO fts_none(rowid, title) VALUES (1, 'Database Systems')`,
      );
      const detailNoneErr = (await tools.get("sqlite_hybrid_search")?.({
        table: "vector_docs",
        ftsTable: "fts_none",
        query: '"Database Systems"',
        vectorColumn: "embedding",
        queryVector: [1.0, 0.0, 0.0],
      })) as { success: boolean; code?: string };
      expect(detailNoneErr.success).toBe(false);
      expect(detailNoneErr.code).toBe("FTS_UNSUPPORTED_QUERY");

      // Dot product float overflow (NaN / Infinity) should be skipped, not ranked #1
      await adapter.executeWriteQuery(
        `INSERT INTO vector_docs (id, title, embedding) VALUES (4, 'Overflow Row', '[1e200, -1e200, 1e200]')`,
      );
      const dotOverflowRes = (await tools.get("sqlite_hybrid_search")?.({
        table: "vector_docs",
        vectorColumn: "embedding",
        queryVector: [1e200, 1e200, 1e200],
        metric: "dot",
      })) as {
        success: boolean;
        skipped?: number;
        results: { rowid: number; vectorSimilarity: number | null }[];
      };
      expect(dotOverflowRes.success).toBe(true);
      expect(dotOverflowRes.skipped).toBe(1);
      expect(
        dotOverflowRes.results.every(
          (r) =>
            r.vectorSimilarity === null || Number.isFinite(r.vectorSimilarity),
        ),
      ).toBe(true);

      // Code Mode positional disambiguation
      const api = createSqliteApi(adapter.getToolDefinitions());
      const hybridFn = api.text["hybridSearch"];

      const posMetricRes = (await hybridFn?.(
        "vector_docs",
        "embedding",
        [1.0, 0.0, 0.0],
        "euclidean",
        2,
      )) as { success: boolean; results: unknown[] };
      expect(posMetricRes.success).toBe(true);
      expect(posMetricRes.results.length).toBe(2);

      const posWhereRes = (await hybridFn?.(
        "vector_docs",
        "Database",
        "id = 1",
      )) as { success: boolean; matchCount: number };
      expect(posWhereRes.success).toBe(true);
      expect(posWhereRes.matchCount).toBe(1);

      const posFtsTableRes = (await hybridFn?.(
        "vector_docs",
        "Database",
        "vector_docs_fts",
      )) as { success: boolean; matchCount: number };
      expect(posFtsTableRes.success).toBe(true);
      expect(posFtsTableRes.matchCount).toBe(1);
    });

    it("should preserve 64-bit rowids in RRF fusion and whereSql filtering, truncate query surrogate-safely, and disambiguate Code Mode positional conditions", async () => {
      const longEmojiQuery = "Database " + "a".repeat(90) + "😀" + "b".repeat(10);
      await adapter.executeWriteQuery(
        `CREATE TABLE hyb_big (id INTEGER PRIMARY KEY, title TEXT, embedding TEXT, type TEXT, mode TEXT)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO hyb_big VALUES (9007199254740993, ?, '[1.0, 0.0, 0.0]', 'vip', 'fast'), (2, 'Database Backup', '[0.8, 0.2, 0.0]', 'regular', 'slow')`,
        [longEmojiQuery],
      );
      await adapter.executeWriteQuery(
        `CREATE VIRTUAL TABLE hyb_big_fts USING fts5(title, content='hyb_big', content_rowid='id')`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO hyb_big_fts(rowid, title) SELECT id, title FROM hyb_big`,
      );

      // 64-bit rowid RRF fusion + whereSql filtering + surrogate-safe query truncation
      const fusedRes = (await tools.get("sqlite_hybrid_search")?.({
        table: "hyb_big",
        ftsTable: "hyb_big_fts",
        query: longEmojiQuery,
        vectorColumn: "embedding",
        queryVector: [1.0, 0.0, 0.0],
        conditions: { type: "vip" },
        maxRows: 5,
      })) as {
        success: boolean;
        query: string;
        matchCount: number;
        results: {
          rowid: string | number;
          ftsRank: number | null;
          vectorSimilarity: number | null;
        }[];
      };
      expect(fusedRes.success).toBe(true);
      expect(fusedRes.query).toBe("Database " + "a".repeat(90) + "...");
      expect(fusedRes.matchCount).toBe(1);
      expect(fusedRes.results[0]?.rowid).toBe("9007199254740993");
      expect(fusedRes.results[0]?.ftsRank).toBe(1);
      expect(fusedRes.results[0]?.vectorSimilarity).toBeCloseTo(1.0);

      // Code Mode positional condition disambiguation
      const api = createSqliteApi(adapter.getToolDefinitions());
      const hybridFn = api.text["hybridSearch"];

      const byTypeObj = (await hybridFn?.(
        "hyb_big",
        "embedding",
        "Database",
        [1.0, 0.0, 0.0],
        { type: "vip" },
      )) as {
        success: boolean;
        matchCount: number;
        results: { rowid: string | number }[];
      };
      expect(byTypeObj.success).toBe(true);
      expect(byTypeObj.matchCount).toBe(1);
      expect(byTypeObj.results[0]?.rowid).toBe("9007199254740993");

      const byJsonCondAndOffsetZero = (await hybridFn?.(
        "hyb_big",
        "embedding",
        "Database",
        [1.0, 0.0, 0.0],
        undefined,
        "cosine",
        5,
        0,
        60,
        '{"mode":"slow"}',
      )) as {
        success: boolean;
        matchCount: number;
        results: { rowid: string | number }[];
      };
      expect(byJsonCondAndOffsetZero.success).toBe(true);
      expect(byJsonCondAndOffsetZero.matchCount).toBe(1);
      expect(byJsonCondAndOffsetZero.results[0]?.rowid).toBe(2);
    });

    it("should handle edge case rrfK values", async () => {
      const result = (await tools.get("sqlite_hybrid_search")?.({
        table: "vector_docs",
        query: "Database",
        vectorColumn: "embedding",
        queryVector: [1.0, 0.0, 0.0],
        rrfK: 0,
      })) as { success: boolean; error?: string };

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/rrfK|Validation error/i);
    });
  });

  describe("Error path testing", () => {
    it("should return structured error for fuzzy_match on nonexistent table", async () => {
      const result = (await tools.get("sqlite_fuzzy_match")?.({
        table: "nonexistent_xyz",
        column: "x",
        search: "test",
      })) as { success: boolean; error?: string };

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });

    it("should return structured error for phonetic_match on nonexistent table", async () => {
      const result = (await tools.get("sqlite_phonetic_match")?.({
        table: "nonexistent_xyz",
        column: "x",
        search: "test",
      })) as { success: boolean; error?: string };

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });

    it("should return structured error for text_normalize on nonexistent table", async () => {
      const result = (await tools.get("sqlite_text_normalize")?.({
        table: "nonexistent_xyz",
        column: "x",
        mode: "nfc",
      })) as { success: boolean; error?: string };

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });

    it("should return structured error for text_validate on nonexistent table", async () => {
      const result = (await tools.get("sqlite_text_validate")?.({
        table: "nonexistent_xyz",
        column: "x",
        pattern: "email",
      })) as { success: boolean; error?: string };

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });

    it("should return structured error for advanced_search on nonexistent table", async () => {
      const result = (await tools.get("sqlite_advanced_search")?.({
        table: "nonexistent_xyz",
        column: "x",
        searchTerm: "test",
      })) as { success: boolean; error?: string };

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });

    it("should return structured error for fuzzy_match on nonexistent column", async () => {
      const result = (await tools.get("sqlite_fuzzy_match")?.({
        table: "texts",
        column: "nonexistent_col",
        search: "test",
      })) as { success: boolean; error?: string; code?: string };

      expect(result.success).toBe(false);
      expect(result.code).toBe("COLUMN_NOT_FOUND");
    });

    it("should return structured error for phonetic_match on nonexistent column", async () => {
      const result = (await tools.get("sqlite_phonetic_match")?.({
        table: "texts",
        column: "nonexistent_col",
        search: "test",
      })) as { success: boolean; error?: string; code?: string };

      expect(result.success).toBe(false);
      expect(result.code).toBe("COLUMN_NOT_FOUND");
    });

    it("should return structured error for text_normalize on nonexistent column", async () => {
      const result = (await tools.get("sqlite_text_normalize")?.({
        table: "texts",
        column: "nonexistent_col",
        mode: "nfc",
      })) as { success: boolean; error?: string; code?: string };

      expect(result.success).toBe(false);
      expect(result.code).toBe("COLUMN_NOT_FOUND");
    });

    it("should return structured error for text_validate on nonexistent column", async () => {
      const result = (await tools.get("sqlite_text_validate")?.({
        table: "texts",
        column: "nonexistent_col",
        pattern: "email",
      })) as { success: boolean; error?: string; code?: string };

      expect(result.success).toBe(false);
      expect(result.code).toBe("COLUMN_NOT_FOUND");
    });

    it("should return structured error for advanced_search on nonexistent column", async () => {
      const result = (await tools.get("sqlite_advanced_search")?.({
        table: "texts",
        column: "nonexistent_col",
        searchTerm: "test",
      })) as { success: boolean; error?: string; code?: string };

      expect(result.success).toBe(false);
      expect(result.code).toBe("COLUMN_NOT_FOUND");
    });

    it("should compute accurate fuzzy similarity for >255-char strings sharing a 255-char prefix", async () => {
      await adapter.executeWriteQuery(`
        CREATE TEMP TABLE temp_long_fuzzy (id INTEGER PRIMARY KEY, val TEXT);
      `);
      const prefix = "a".repeat(255);
      await adapter.executeWriteQuery(
        `INSERT INTO temp.temp_long_fuzzy (id, val) VALUES (1, '${prefix}${"x".repeat(45)}'), (2, '${prefix}${"y".repeat(45)}')`,
      );
      const result = (await tools.get("sqlite_advanced_search")?.({
        table: "temp.temp_long_fuzzy",
        column: "val",
        searchTerm: `${prefix}${"x".repeat(45)}`,
        techniques: ["fuzzy"],
        fuzzyThreshold: 0.8,
      })) as {
        success: boolean;
        matches: { rowid: number; bestScore: number }[];
      };

      expect(result.success).toBe(true);
      expect(result.matches).toHaveLength(2);
      const row1 = result.matches.find((m) => m.rowid === 1);
      const row2 = result.matches.find((m) => m.rowid === 2);
      expect(row1?.bestScore).toBe(1);
      expect(row2?.bestScore).toBe(0.85);
    });

    it("should support multiSearch, rrfSearch, schema-first positional args, 3-arg hybridSearch, and null/quoted coercions", async () => {
      const api = createSqliteApi(adapter.getToolDefinitions());
      await adapter.executeWriteQuery(
        `CREATE TEMP TABLE texts (id INTEGER PRIMARY KEY, name TEXT)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO temp.texts VALUES (1, 'TempOnlyRow')`,
      );
      await adapter.executeWriteQuery(`
        CREATE TABLE emb_items (
          id INTEGER PRIMARY KEY,
          title TEXT,
          embedding TEXT
        )
      `);
      await adapter.executeWriteQuery(`
        INSERT INTO emb_items VALUES
          (1, 'Machine learning guide', '[1.0, 0.0, 0.0]'),
          (2, 'Database indexing guide', '[0.0, 1.0, 0.0]')
      `);

      const advObj = (await api.text["multiSearch"]?.({
        schema: "main",
        table: "texts",
        column: "name",
        searchTerm: "Alice",
        techniques: '"exact"',
        whereClause: null,
        includeFacets: null,
      })) as { success: boolean; matchCount: number };
      expect(advObj.success).toBe(true);
      expect(advObj.matchCount).toBe(1);

      const advPos = (await api.text["advancedSearch"]?.(
        "main",
        "texts",
        "name",
        "Alice",
        ["exact"],
      )) as { success: boolean; matchCount: number };
      expect(advPos.success).toBe(true);
      expect(advPos.matchCount).toBe(1);

      const hyb3Arg = (await api.text["rrfSearch"]?.("emb_items", "Machine", [
        1.0, 0.0, 0.0,
      ])) as { success: boolean; matchCount: number };
      expect(hyb3Arg.success).toBe(true);
      expect(hyb3Arg.matchCount).toBeGreaterThan(0);

      const hybCsv = (await api.text["hybridSearch"]?.(
        "main",
        "emb_items",
        "embedding",
        "Machine",
        "1.0, 0.0, 0.0",
        '"euclidean"',
      )) as { success: boolean; matchCount: number };
      expect(hybCsv.success).toBe(true);
      expect(hybCsv.matchCount).toBeGreaterThan(0);

      const hybCosineSimAlias = (await api.text["hybridSearch"]?.({
        table_name: "emb_items",
        vector_column: "embedding",
        search_term: "Machine",
        query_vector: [1.0, 0.0, 0.0],
        distance_metric: "cosine_similarity",
      })) as { success: boolean; matchCount: number };
      expect(hybCosineSimAlias.success).toBe(true);
      expect(hybCosineSimAlias.matchCount).toBeGreaterThan(0);

      const hybBadVecCol = (await api.text["hybridSearch"]?.({
        table: "emb_items",
        vectorColumn: "no_such_vec_col",
        queryVector: [1.0, 0.0, 0.0],
      })) as { success: boolean; code?: string };
      expect(hybBadVecCol.success).toBe(false);
      expect(hybBadVecCol.code).toBe("COLUMN_NOT_FOUND");

      // Trailing { schema } options object in advancedSearch / multiSearch / hybridSearch / rrfSearch
      const advTrailingSchema = (await api.text["advancedSearch"]?.(
        "texts",
        "name",
        "Alice",
        { schema: "main", includeFacets: true },
      )) as {
        success: boolean;
        matchCount: number;
        facets?: Record<string, number>;
      };
      expect(advTrailingSchema.success).toBe(true);
      expect(advTrailingSchema.matchCount).toBe(2);
      expect(advTrailingSchema.facets).toBeDefined();

      const adv3ArgSchemaOpts = (await api.text["multiSearch"]?.(
        "main",
        "texts",
        {
          column: "name",
          searchTerm: "Alice",
          fuzzyThreshold: "",
          threshold: 0.5,
          limit: "",
          maxResults: 5,
        },
      )) as { success: boolean; matchCount: number };
      expect(adv3ArgSchemaOpts.success).toBe(true);
      expect(adv3ArgSchemaOpts.matchCount).toBe(2);

      const hybTrailingSchema = (await api.text["hybridSearch"]?.(
        "emb_items",
        "Machine",
        [1.0, 0.0, 0.0],
        { schema: "main", limit: 1 },
      )) as { success: boolean; matchCount: number; results: unknown[] };
      expect(hybTrailingSchema.success).toBe(true);
      expect(hybTrailingSchema.matchCount).toBe(2);
      expect(hybTrailingSchema.results).toHaveLength(1);

      const rrfTrailingSchema = (await api.text["rrfSearch"]?.(
        "emb_items",
        "Machine",
        {
          schema: "main",
          queryVector: [1.0, 0.0, 0.0],
          limit: "",
          maxResults: 1,
        },
      )) as { success: boolean; matchCount: number; results: unknown[] };
      expect(rrfTrailingSchema.success).toBe(true);
      expect(rrfTrailingSchema.matchCount).toBe(2);
      expect(rrfTrailingSchema.results).toHaveLength(1);

      // Schema qualification with dotted/spaced table names
      await adapter.executeWriteQuery(
        `CREATE TABLE "dot.table" (id INTEGER PRIMARY KEY, name TEXT)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO "dot.table" VALUES (1, 'DottedAlice')`,
      );
      const advDottedSchema = (await api.text["advancedSearch"]?.({
        schema: "main",
        table: '"dot.table"',
        column: "name",
        searchTerm: "DottedAlice",
      })) as { success: boolean; matchCount: number };
      expect(advDottedSchema.success).toBe(true);
      expect(advDottedSchema.matchCount).toBe(1);

      // Dotted table 3-arg & 4-arg positional calls with numeric, boolean, where-like, and algorithm search terms
      await adapter.executeWriteQuery(
        `INSERT INTO "dot.table" VALUES (2, '1'), (3, 'true'), (4, 'a = 1'), (5, 'soundex')`,
      );
      const fzDotNum = (await api.text["fuzzyMatch"]?.(
        "dot.table",
        "name",
        "1",
      )) as { success: boolean; matchCount: number };
      expect(fzDotNum.success).toBe(true);
      expect(fzDotNum.matchCount).toBeGreaterThanOrEqual(1);

      const fzDotRowid = (await api.text["fuzzyMatch"]?.(
        "dot.table",
        "rowid",
        "1",
      )) as { success: boolean; matchCount: number };
      expect(fzDotRowid.success).toBe(true);
      expect(fzDotRowid.matchCount).toBeGreaterThanOrEqual(1);

      const fzDotBool = (await api.text["fuzzyMatch"]?.(
        "dot.table",
        "name",
        "true",
      )) as { success: boolean; matchCount: number };
      expect(fzDotBool.success).toBe(true);
      expect(fzDotBool.matchCount).toBeGreaterThanOrEqual(1);

      const fzDotWhere = (await api.text["fuzzyMatch"]?.(
        "dot.table",
        "name",
        "a = 1",
      )) as { success: boolean; matchCount: number };
      expect(fzDotWhere.success).toBe(true);
      expect(fzDotWhere.matchCount).toBeGreaterThanOrEqual(1);

      const phDotAlgo = (await api.text["phoneticMatch"]?.(
        "dot.table",
        "name",
        "soundex",
      )) as { success: boolean; matchCount: number; searchCode: string };
      expect(phDotAlgo.success).toBe(true);
      expect(phDotAlgo.matchCount).toBe(1);
      expect(phDotAlgo.searchCode).toBe("S532");

      const phDotAlgo4 = (await api.text["phoneticMatch"]?.(
        "dot.table",
        "name",
        "soundex",
        "metaphone",
      )) as { success: boolean; matchCount: number; searchCode: string };
      expect(phDotAlgo4.success).toBe(true);
      expect(phDotAlgo4.matchCount).toBe(1);
      expect(phDotAlgo4.searchCode).toBe("SNTKS");

      // Multi-dot (2+ dots) table positional calls
      await adapter.executeWriteQuery(
        `CREATE TABLE "adv.t5.dot" (id INTEGER PRIMARY KEY, "adv.t5.dot.name" TEXT, "col.sub" TEXT)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO "adv.t5.dot" VALUES (1, 'Cinnamon', 'Cardamom'), (2, '1', 'soundex')`,
      );
      const fzMultiDot4 = (await api.text["fuzzyMatch"]?.(
        '"adv.t5.dot"',
        '"adv.t5.dot.name"',
        "Cinnemon",
        2,
      )) as { success: boolean; matchCount: number };
      expect(fzMultiDot4.success).toBe(true);
      expect(fzMultiDot4.matchCount).toBe(1);

      const fzMultiDotNum = (await api.text["fuzzyMatch"]?.(
        '"adv.t5.dot"',
        '"adv.t5.dot.name"',
        "1",
      )) as { success: boolean; matchCount: number };
      expect(fzMultiDotNum.success).toBe(true);
      expect(fzMultiDotNum.matchCount).toBeGreaterThanOrEqual(1);

      const phMultiDot4 = (await api.text["phoneticMatch"]?.(
        '"adv.t5.dot"',
        '"col.sub"',
        "Kardamom",
        "metaphone",
      )) as { success: boolean; matchCount: number; searchCode: string };
      expect(phMultiDot4.success).toBe(true);
      expect(phMultiDot4.matchCount).toBe(1);
      expect(phMultiDot4.searchCode).toBe("KRTM");

      const phMultiDotAlgo = (await api.text["phoneticMatch"]?.(
        '"adv.t5.dot"',
        '"col.sub"',
        "soundex",
      )) as { success: boolean; matchCount: number; searchCode: string };
      expect(phMultiDotAlgo.success).toBe(true);
      expect(phMultiDotAlgo.matchCount).toBe(1);
      expect(phMultiDotAlgo.searchCode).toBe("S532");

      // Attached DB 5-arg & 6-arg positional calls with numeric and boolean search terms
      await tools.get("sqlite_attach_database")?.({
        path: ":memory:",
        alias: "text_att5",
      });
      try {
        await adapter.executeWriteQuery(
          `CREATE TABLE text_att5.att_docs (id INTEGER PRIMARY KEY, payload TEXT)`,
        );
        await adapter.executeWriteQuery(
          `INSERT INTO text_att5.att_docs VALUES (1, '100'), (2, 'true'), (3, 'soundex')`,
        );

        const fzAtt5Num = (await api.text["fuzzyMatch"]?.(
          "text_att5",
          "att_docs",
          "payload",
          "100",
          1,
          false,
        )) as { success: boolean; matchCount: number; tokenized: boolean };
        expect(fzAtt5Num.success).toBe(true);
        expect(fzAtt5Num.matchCount).toBe(1);
        expect(fzAtt5Num.tokenized).toBe(false);

        const fzAtt5Bool = (await api.text["fuzzyMatch"]?.(
          "text_att5",
          "att_docs",
          "payload",
          "true",
          1,
        )) as { success: boolean; matchCount: number };
        expect(fzAtt5Bool.success).toBe(true);
        expect(fzAtt5Bool.matchCount).toBe(1);

        const phAtt5Bool = (await api.text["phoneticMatch"]?.(
          "text_att5",
          "att_docs",
          "payload",
          "true",
          true,
        )) as {
          success: boolean;
          matchCount: number;
          matches: { row?: Record<string, unknown> }[];
        };
        expect(phAtt5Bool.success).toBe(true);
        expect(phAtt5Bool.matchCount).toBe(1);
        expect(phAtt5Bool.matches[0]?.row).toBeDefined();

        const phAtt5NumAlgo = (await api.text["phoneticMatch"]?.(
          "text_att5",
          "att_docs",
          "payload",
          "100",
          "metaphone",
        )) as { success: boolean; matchCount: number; searchCode: string };
        expect(phAtt5NumAlgo.success).toBe(true);
        expect(phAtt5NumAlgo.matchCount).toBe(0);
        expect(phAtt5NumAlgo.searchCode).toBe("");
      } finally {
        await tools.get("sqlite_detach_database")?.({ alias: "text_att5" });
      }
    });
  });
});
