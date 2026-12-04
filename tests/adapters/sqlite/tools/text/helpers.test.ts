import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { sanitizeFtsQuery } from "../../../../../src/adapters/sqlite/tools/text/helpers.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../../utils/test-adapter.js";

describe("Text Helpers", () => {
  describe("sanitizeFtsQuery", () => {
    it("should return empty string for empty input", () => {
      expect(sanitizeFtsQuery("")).toBe("");
      expect(sanitizeFtsQuery("   ")).toBe("");
    });

    it("should strip unbalanced double quotes", () => {
      expect(sanitizeFtsQuery('"hello')).toBe("hello");
      expect(sanitizeFtsQuery('hello"')).toBe("hello");
      expect(sanitizeFtsQuery('"hello" world"')).toBe("hello world");
    });

    it("should preserve balanced double quotes", () => {
      expect(sanitizeFtsQuery('"hello world"')).toBe('"hello world"');
      expect(sanitizeFtsQuery('"hello" "world"')).toBe('"hello" "world"');
    });

    it("should normalize whitespace", () => {
      expect(sanitizeFtsQuery("hello   world")).toBe("hello world");
      expect(sanitizeFtsQuery("  hello \t world \n")).toBe("hello world");
    });

    it("should remove stray operators at start and end", () => {
      expect(sanitizeFtsQuery("AND hello")).toBe("hello");
      expect(sanitizeFtsQuery("OR hello")).toBe("hello");
      expect(sanitizeFtsQuery("NOT hello")).toBe("hello");
      expect(sanitizeFtsQuery("hello AND")).toBe("hello");
      expect(sanitizeFtsQuery("hello OR")).toBe("hello");
      expect(sanitizeFtsQuery("hello NOT")).toBe("hello");
      expect(sanitizeFtsQuery("AND hello OR")).toBe("hello");
    });

    it("should replace consecutive operators with AND", () => {
      expect(sanitizeFtsQuery("hello AND OR world")).toBe("hello AND world");
      expect(sanitizeFtsQuery("hello OR NOT world")).toBe("hello AND world");
      expect(sanitizeFtsQuery("hello AND NOT world")).toBe("hello NOT world");
      // The improved regex now correctly reduces 3+ consecutive operators down to a single AND.
      expect(sanitizeFtsQuery("hello NOT AND OR world")).toBe(
        "hello AND world",
      );
    });

    it("should combine all fixes correctly", () => {
      // Balanced quotes are kept. Stray AND / NOT are removed.
      expect(
        sanitizeFtsQuery('  AND "balanced   hello AND OR world"  NOT '),
      ).toBe('"balanced hello AND world"');
    });

    it("should preserve multi-word double-quoted phrases containing special characters", () => {
      expect(sanitizeFtsQuery('"hello c++ world"')).toBe('"hello c++ world"');
      expect(
        sanitizeFtsQuery('title:"hello c++ world"', ["title", "body"]),
      ).toBe('title:"hello c++ world"');
    });

    it("should properly quote special-character terms inside parentheses without capturing parens", () => {
      expect(sanitizeFtsQuery("(database OR foo-bar)")).toBe(
        '(database OR "foo-bar")',
      );
      expect(sanitizeFtsQuery("(foo-bar OR database)")).toBe(
        '("foo-bar" OR database)',
      );
      expect(sanitizeFtsQuery("NEAR(a b, -1)")).toBe('NEAR(a b "-1")');
    });

    it("should strip stray operators inside parentheses and collapse empty groups", () => {
      expect(sanitizeFtsQuery("(AND)")).toBe("");
      expect(sanitizeFtsQuery("(OR)")).toBe("");
      expect(sanitizeFtsQuery("(NOT)")).toBe("");
      expect(sanitizeFtsQuery("((AND))")).toBe("");
      expect(sanitizeFtsQuery("(database AND)")).toBe("(database)");
      expect(sanitizeFtsQuery("(AND database)")).toBe("(database)");
      expect(sanitizeFtsQuery("(database AND (OR))")).toBe("(database)");
      expect(sanitizeFtsQuery("database AND (NOT)")).toBe("database");
      expect(sanitizeFtsQuery("title:(AND)", ["title"])).toBe("title");
    });

    it("should strip invalid asterisks after parentheses while keeping valid prefix wildcards before closing parens", () => {
      expect(sanitizeFtsQuery("(database OR sqlite)*")).toBe(
        "(database OR sqlite)",
      );
      expect(sanitizeFtsQuery("(database)*")).toBe("(database)");
      expect(sanitizeFtsQuery("(data* OR sql*)")).toBe("(data* OR sql*)");
    });

    it("should strip null bytes and empty double quotes", () => {
      expect(sanitizeFtsQuery("database\0")).toBe("database");
      expect(sanitizeFtsQuery("\0")).toBe("");
      expect(sanitizeFtsQuery('""')).toBe("");
    });

    it("should quote valid hyphenated/dotted FTS columns and escape non-column colon tokens", () => {
      expect(
        sanitizeFtsQuery("my-col:database", ["my-col", "my.col"]),
      ).toBe('"my-col":database');
      expect(
        sanitizeFtsQuery("my.col:sqlite", ["my-col", "my.col"]),
      ).toBe('"my.col":sqlite');
      expect(
        sanitizeFtsQuery("my-col:(database OR sqlite)", ["my-col", "my.col"]),
      ).toBe('"my-col":(database OR sqlite)');
      expect(
        sanitizeFtsQuery("bad-col:database", ["title", "body"]),
      ).toBe('"bad-col:database"');
      expect(
        sanitizeFtsQuery("my-site.com:8080", ["title", "body"]),
      ).toBe('"my-site.com:8080"');
      expect(
        sanitizeFtsQuery("127.0.0.1:8080", ["title", "body"]),
      ).toBe('"127.0.0.1:8080"');
      expect(
        sanitizeFtsQuery("title:12:34:56", ["title", "body"]),
      ).toBe('title:"12:34:56"');
      expect(sanitizeFtsQuery("my-site.com:8080")).toBe('"my-site.com:8080"');
      expect(sanitizeFtsQuery("bad-col:(a OR b)")).toBe(
        '"bad-col" AND (a OR b)',
      );
      expect(sanitizeFtsQuery("title:12:34:56")).toBe('"title:12:34:56"');
    });

    it("should insert implicit AND around parenthesized groups adjacent to terms or other groups", () => {
      expect(sanitizeFtsQuery("Model Context Protocol (MCP)")).toBe(
        "Model Context Protocol AND (MCP)",
      );
      expect(sanitizeFtsQuery("Full-text search (FTS) enables")).toBe(
        '"Full-text" search AND (FTS) AND enables',
      );
      expect(sanitizeFtsQuery("(SQLite) database")).toBe("(SQLite) AND database");
      expect(sanitizeFtsQuery("(SQLite) (database)")).toBe(
        "(SQLite) AND (database)",
      );
      expect(sanitizeFtsQuery("C++(SQL)")).toBe('"C++" AND (SQL)');
      expect(
        sanitizeFtsQuery("title:(SQLite OR Postgres) body:(FTS5 OR GIN)", [
          "title",
          "body",
        ]),
      ).toBe("title:(SQLite OR Postgres) AND body:(FTS5 OR GIN)");
    });
  });

  describe("buildRegexSelectSql, text_case, and text_substring edge cases", () => {
    let adapter: TestAdapter;
    let tools: Map<string, (params: unknown) => Promise<unknown>>;

    beforeEach(async () => {
      adapter = createTestAdapter();
      await adapter.connect({
        type: "sqlite",
        connectionString: ":memory:",
      });
      tools = new Map();
      const context = { scopes: ["read", "write", "admin"] };
      for (const tool of adapter.getToolDefinitions()) {
        tools.set(tool.name, (params) => tool.handler(params, context as never));
      }
    });

    afterEach(async () => {
      await adapter.disconnect();
    });

    it("should handle composite PK with first column rowid INTEGER on both rowid and WITHOUT ROWID tables, and when all 3 rowid aliases are shadowed", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE wr_comp (rowid INTEGER, k2 TEXT, val TEXT, PRIMARY KEY (rowid, k2)) WITHOUT ROWID",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO wr_comp VALUES (10, 'a', 'Hello'), (10, 'b', 'World')",
      );

      const wrCase = (await tools.get("sqlite_text_case")?.({
        table: "wr_comp",
        column: "val",
        mode: "upper",
      })) as {
        success: boolean;
        results: { rowid: number | string; transformed: string }[];
      };
      expect(wrCase.success).toBe(true);
      expect(wrCase.results).toEqual([
        { rowid: '[10,"a"]', transformed: "HELLO" },
        { rowid: '[10,"b"]', transformed: "WORLD" },
      ]);

      await adapter.executeWriteQuery(
        "CREATE TABLE reg_comp (rowid INTEGER, k2 TEXT, val TEXT, PRIMARY KEY (rowid, k2))",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO reg_comp VALUES (10, 'a', 'Hello'), (10, 'b', 'World')",
      );

      const regSub = (await tools.get("sqlite_text_substring")?.({
        table: "reg_comp",
        column: "val",
        start: 1,
        length: 2,
      })) as {
        success: boolean;
        results: { rowid: number | string; substring: string }[];
      };
      expect(regSub.success).toBe(true);
      expect(regSub.results).toEqual([
        { rowid: 1, substring: "He" },
        { rowid: 2, substring: "Wo" },
      ]);

      await adapter.executeWriteQuery(
        "CREATE TABLE shadow3 (rowid TEXT, _rowid_ TEXT, oid TEXT, k1 INT, k2 TEXT, val TEXT, PRIMARY KEY (k1, k2))",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO shadow3 VALUES ('r', 'r2', 'o', 7, 'k', 'TeSt')",
      );

      const shadowCase = (await tools.get("sqlite_text_case")?.({
        table: "shadow3",
        column: "val",
        mode: "lower",
      })) as {
        success: boolean;
        results: { rowid: number | string; transformed: string }[];
      };
      expect(shadowCase.success).toBe(true);
      expect(shadowCase.results).toEqual([
        { rowid: '[7,"k"]', transformed: "test" },
      ]);
    });

    it("should handle empty BLOB (X'') and multibyte UTF-8 BLOB values in text_case and text_substring, and columns named transformed/substring", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE blob_edge (id INTEGER PRIMARY KEY, raw BLOB, "transformed" TEXT, "substring" TEXT)',
      );
      await adapter.executeWriteQuery(
        "INSERT INTO blob_edge VALUES (1, X'', 'MiXeD', 'SubVal'), (2, CAST('Café 🚀' AS BLOB), 'UpPeR', 'MoreSub')",
      );

      const emptyBlobCase = (await tools.get("sqlite_text_case")?.({
        table: "blob_edge",
        column: "raw",
        mode: "upper",
        conditions: { id: 1 },
      })) as {
        success: boolean;
        results: { transformed: string | null }[];
      };
      expect(emptyBlobCase.success).toBe(true);
      expect(emptyBlobCase.results[0]).toEqual({
        rowid: 1,
        transformed: "",
      });

      const emptyBlobSub = (await tools.get("sqlite_text_substring")?.({
        table: "blob_edge",
        column: "raw",
        start: 1,
        length: 5,
        conditions: { id: 1 },
      })) as {
        success: boolean;
        results: { substring: string | null }[];
      };
      expect(emptyBlobSub.success).toBe(true);
      expect(emptyBlobSub.results[0]).toEqual({
        rowid: 1,
        substring: "",
      });

      const utf8BlobSub1 = (await tools.get("sqlite_text_substring")?.({
        table: "blob_edge",
        column: "raw",
        start: 1,
        length: 4,
        conditions: { id: 2 },
      })) as {
        success: boolean;
        results: { substring: string | null }[];
      };
      expect(utf8BlobSub1.success).toBe(true);
      expect(utf8BlobSub1.results[0]?.substring).toBe("Café");

      const utf8BlobSub2 = (await tools.get("sqlite_text_substring")?.({
        table: "blob_edge",
        column: "raw",
        start: 6,
        length: 1,
        conditions: { id: 2 },
      })) as {
        success: boolean;
        results: { substring: string | null }[];
      };
      expect(utf8BlobSub2.success).toBe(true);
      expect(utf8BlobSub2.results[0]?.substring).toBe("🚀");

      const colTransformed = (await tools.get("sqlite_text_case")?.({
        table: "blob_edge",
        column: "transformed",
        mode: "lower",
        conditions: { id: 1 },
      })) as {
        success: boolean;
        results: { transformed: string | null }[];
      };
      expect(colTransformed.success).toBe(true);
      expect(colTransformed.results[0]).toEqual({
        rowid: 1,
        transformed: "mixed",
      });

      const colSubstring = (await tools.get("sqlite_text_substring")?.({
        table: "blob_edge",
        column: "substring",
        start: 1,
        length: 3,
        conditions: { id: 1 },
      })) as {
        success: boolean;
        results: { substring: string | null }[];
      };
      expect(colSubstring.success).toBe(true);
      expect(colSubstring.results[0]).toEqual({
        rowid: 1,
        substring: "Sub",
      });

      // caseMode alias in sqlite_text_case
      const caseModeRes = (await tools.get("sqlite_text_case")?.({
        table: "blob_edge",
        column: "transformed",
        caseMode: "upper",
        conditions: { id: 1 },
      })) as {
        success: boolean;
        results: { rowid: number | string; transformed: string | null }[];
      };
      expect(caseModeRes.success).toBe(true);
      expect(caseModeRes.results[0]).toEqual({
        rowid: 1,
        transformed: "MIXED",
      });

      // Implicit ROWID column and surrogate-safe 10,000-unit truncation in sqlite_text_substring
      const implicitRowidSub = (await tools.get("sqlite_text_substring")?.({
        table: "blob_edge",
        column: "ROWID",
        start: 1,
        length: 1,
        conditions: { id: 2 },
      })) as {
        success: boolean;
        results: { rowid: number | string; substring: string | null }[];
      };
      expect(implicitRowidSub.success).toBe(true);
      expect(implicitRowidSub.results[0]).toEqual({
        rowid: 2,
        substring: "2",
      });

      await adapter.executeWriteQuery(
        "INSERT INTO blob_edge (id, raw, transformed, substring) VALUES (?, X'', ?, ?)",
        [3, "a".repeat(9999) + "😀", "a".repeat(9999) + "😀"],
      );
      const surrogateSub = (await tools.get("sqlite_text_substring")?.({
        table: "blob_edge",
        column: "substring",
        start: 1,
        length: 10000,
        conditions: { id: 3 },
      })) as {
        success: boolean;
        results: { rowid: number | string; substring: string }[];
      };
      expect(surrogateSub.success).toBe(true);
      expect(surrogateSub.results[0]?.substring.length).toBe(9999);
      expect(
        surrogateSub.results[0]?.substring.charCodeAt(
          surrogateSub.results[0].substring.length - 1,
        ),
      ).toBe(0x61);
    });

    it("should preserve surrogate pairs at index 199..200 on empty delimiter, 64-bit integer precision, 3-part column refs, quoted CSV columns, and pagination aliases in text_split and text_concat", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.split_tbl" ("pk.id" INTEGER PRIMARY KEY, "my.col" TEXT, "other.col" TEXT, "col,comma" TEXT, big_int INTEGER) STRICT',
      );
      const emojiBoundary = "a".repeat(199) + "😀" + "b".repeat(5);
      await adapter.executeWriteQuery(
        `INSERT INTO "dot.split_tbl" VALUES
         (1, 'alpha,beta,gamma', 'delta', 'val1', 9007199254740993),
         (2, '${emojiBoundary}', 'omega', 'val2', 42),
         (9007199254740993, 'x,y', 'z', 'val3', -9007199254740993)`,
      );

      // 1. Surrogate pair at index 199..200 with delimiter: ""
      const emojiRes = (await tools.get("sqlite_text_split")?.({
        tbl: "dot.split_tbl",
        column: "my.col",
        delimiter: "",
        maxSplits: 205,
        conditions: { "pk.id": 2 },
      })) as {
        success: boolean;
        rows: { rowid: number | string; parts: string[] }[];
      };
      expect(emojiRes.success).toBe(true);
      expect(emojiRes.rows[0]?.parts).toHaveLength(200);
      expect(emojiRes.rows[0]?.parts[199]).toBe("😀");

      // 2. 64-bit integer precision in column and rowid + tbl/maxResults/skip aliases
      const bigIntSplit = (await tools.get("sqlite_text_split")?.({
        tbl: "dot.split_tbl",
        col: "big_int",
        delim: "7",
        maxResults: 1,
        skip: 2,
      })) as {
        success: boolean;
        rows: { rowid: number | string; parts: string[] }[];
      };
      expect(bigIntSplit.success).toBe(true);
      expect(bigIntSplit.rows[0]).toEqual({
        rowid: "9007199254740993",
        parts: ["-900", "199254", "40993"],
      });

      const bigIntConcat = (await tools.get("sqlite_text_concat")?.({
        tbl: "dot.split_tbl",
        columns: ["big_int", "other.col"],
        separator: ":",
        maxRows: 1,
        conditions: { "pk.id": 1 },
      })) as {
        success: boolean;
        rows: { rowid: number | string; value: string }[];
      };
      expect(bigIntConcat.success).toBe(true);
      expect(bigIntConcat.rows[0]).toEqual({
        rowid: 1,
        value: "9007199254740993:delta",
      });

      // 3. Single quoted column containing a comma vs quoted CSV list (CSV gated to Code Mode)
      const singleCommaColConcat = (await tools.get("sqlite_text_concat")?.({
        table: "dot.split_tbl",
        columns: '"col,comma"',
        conditions: { "pk.id": 1 },
      })) as {
        success: boolean;
        rows: { rowid: number | string; value: string }[];
      };
      expect(singleCommaColConcat.success).toBe(true);
      expect(singleCommaColConcat.rows[0]?.value).toBe("val1");

      // 4. 3-part schema.table.column in column/columns and conditions
      await adapter.executeWriteQuery(
        "CREATE TABLE three_part (id INTEGER PRIMARY KEY, email TEXT, tag TEXT)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO three_part VALUES (1, 'u1@example.com', 'admin'), (2, 'u2@example.com', 'user')",
      );
      const threePartSplit = (await tools.get("sqlite_text_split")?.({
        table: "main.three_part",
        column: "main.three_part.email",
        delimiter: "@",
        conditions: { "main.three_part.id": 1 },
      })) as {
        success: boolean;
        rows: { rowid: number | string; parts: string[] }[];
      };
      expect(threePartSplit.success).toBe(true);
      expect(threePartSplit.rows[0]?.parts).toEqual(["u1", "example.com"]);

      const threePartConcat = (await tools.get("sqlite_text_concat")?.({
        table: "main.three_part",
        columns: ["main.three_part.email", "main.three_part.tag"],
        separator: " - ",
        conditions: { "main.three_part.id": 2 },
      })) as {
        success: boolean;
        rows: { rowid: number | string; value: string }[];
      };
      expect(threePartConcat.success).toBe(true);
      expect(threePartConcat.rows[0]?.value).toBe("u2@example.com - user");

      // 5. Direct MCP omitted-table 2-part/3-part column(s); Set/BigInt/variadic gated to Code Mode
      const derivedTableSplit = (await tools.get("sqlite_text_split")?.({
        column: "three_part.email",
        delimiter: "@",
        trim: true,
        conditions: '{"column":"id","value":1}',
      })) as {
        success: boolean;
        rows: { rowid: number | string; parts: string[] }[];
      };
      expect(derivedTableSplit.success).toBe(true);
      expect(derivedTableSplit.rows[0]?.parts).toEqual(["u1", "example.com"]);

      const derivedTableConcat = (await tools.get("sqlite_text_concat")?.({
        columns: ["main.three_part.email", "main.three_part.tag"],
        separator: "::",
        conditions: [{ column: "id", value: 2 }],
      })) as {
        success: boolean;
        rows: { rowid: number | string; value: string }[];
      };
      expect(derivedTableConcat.success).toBe(true);
      expect(derivedTableConcat.rows[0]?.value).toBe("u2@example.com::user");

      const directVariadicRejected = (await tools.get("sqlite_text_concat")?.({
        table: "main",
        columns: ["three_part", "email", "tag"],
        separator: "|",
        conditions: { id: 1 },
      })) as { success: boolean; code?: string };
      expect(directVariadicRejected.success).toBe(false);
      expect(directVariadicRejected.code).toBe("TABLE_NOT_FOUND");

      const api = createSqliteApi(adapter.getToolDefinitions(), {
        scopes: ["read", "write", "admin"],
      });
      const textApi = api.createSandboxBindings()["text"] as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      const cmCsvConcat = (await textApi["concat"]?.({
        tbl: "dot.split_tbl",
        columns: '"big_int", "other.col"',
        separator: ":",
        maxRows: 1,
        conditions: { "pk.id": 1 },
      })) as {
        success: boolean;
        rows: { rowid: number | string; value: string }[];
      };
      expect(cmCsvConcat.success).toBe(true);
      expect(cmCsvConcat.rows[0]).toEqual({
        rowid: 1,
        value: "9007199254740993:delta",
      });

      const cmBigIntTrimSplit = (await textApi["split"]?.({
        column: "three_part.email",
        delimiter: "@",
        trim: 1n,
        conditions: '{"column":"id","value":1}',
      })) as {
        success: boolean;
        rows: { rowid: number | string; parts: string[] }[];
      };
      expect(cmBigIntTrimSplit.success).toBe(true);
      expect(cmBigIntTrimSplit.rows[0]?.parts).toEqual(["u1", "example.com"]);

      const cmSetConcat = (await textApi["concat"]?.({
        columns: new Set(["main.three_part.email", "main.three_part.tag"]),
        separator: "::",
        conditions: new Set([{ column: "id", value: 2 }]),
      })) as {
        success: boolean;
        rows: { rowid: number | string; value: string }[];
      };
      expect(cmSetConcat.success).toBe(true);
      expect(cmSetConcat.rows[0]?.value).toBe("u2@example.com::user");

      const variadicMainConcat = (await textApi["concat"]?.({
        table: "main",
        columns: ["three_part", "email", "tag"],
        separator: "|",
        conditions: { id: 1 },
      })) as {
        success: boolean;
        rows: { rowid: number | string; value: string }[];
      };
      expect(variadicMainConcat.success).toBe(true);
      expect(variadicMainConcat.rows[0]?.value).toBe("u1@example.com|admin");
    });

    it("should handle derived table refs, single-element Set/Array columns, attached-DB trim fallbacks, and 5-arg string expectedVersion recovery in text_replace and text_trim", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE rep_trim_edge (id INTEGER PRIMARY KEY, txt TEXT, _version INTEGER NOT NULL DEFAULT 1)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO rep_trim_edge (id, txt, _version) VALUES (1, '  hello_old  ', 1)",
      );

      // Direct MCP rejects Code Mode container/BigInt/positional/schema-first heuristics
      const directSetTrimRejected = (await tools.get("sqlite_text_trim")?.({
        columns: new Set(["rep_trim_edge.txt"]),
        mode: "both",
        conditions: { id: 1 },
      })) as { success: boolean; code?: string };
      expect(directSetTrimRejected.success).toBe(false);

      const directDottedReplaceRejected = (await tools.get(
        "sqlite_text_replace",
      )?.({
        table: "rep_trim_edge.txt",
        column: "new",
        search: "final",
        replacement: "2",
      })) as { success: boolean; code?: string };
      expect(directDottedReplaceRejected.success).toBe(false);
      expect(directDottedReplaceRejected.code).toBe("TABLE_NOT_FOUND");

      const directAuxTrimRejected = (await tools.get("sqlite_text_trim")?.({
        table: "temp",
        column: "t_aux",
        mode: "txt",
      })) as { success: boolean; code?: string };
      expect(directAuxTrimRejected.success).toBe(false);
      expect(directAuxTrimRejected.code).toBe("VALIDATION_ERROR");

      const api = createSqliteApi(adapter.getToolDefinitions(), {
        scopes: ["read", "write", "admin"],
      });
      const textApi = api.createSandboxBindings()["text"] as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      // Derived table from 2-part column + Set column in text_trim (Code Mode)
      const derivedTrim = (await textApi["trim"]?.({
        columns: new Set(["rep_trim_edge.txt"]),
        mode: "both",
        conditions: { id: 1 },
      })) as {
        success: boolean;
        results: { rowid: number | string; trimmed: string }[];
      };
      expect(derivedTrim.success).toBe(true);
      expect(derivedTrim.results[0]?.trimmed).toBe("hello_old");

      // Derived table from 3-part column + single-element Array column in text_replace (Code Mode)
      const derivedReplace = (await textApi["replace"]?.({
        cols: ["main.rep_trim_edge.txt"],
        search: "old",
        replacement: "new",
        expectedVersion: 1n,
        conditions: { id: 1 },
      })) as {
        success: boolean;
        rowsAffected: number;
      };
      expect(derivedReplace.success).toBe(true);
      expect(derivedReplace.rowsAffected).toBe(1);

      // 5-arg positional string expectedVersion recovery when mis-mapped as (schema="rep_trim_edge", table="txt", column="new", search="final", replacement="2")
      const stringVerRecovery = (await textApi["replace"]?.({
        table: "rep_trim_edge.txt",
        column: "new",
        search: "final",
        replacement: "2",
      })) as {
        success: boolean;
        rowsAffected: number;
      };
      expect(stringVerRecovery.success).toBe(true);
      expect(stringVerRecovery.rowsAffected).toBe(1);

      // Attached-DB / schema-first 3-arg and 4-arg positional fallback in text.trim (Code Mode)
      await adapter.executeWriteQuery(
        "CREATE TEMP TABLE t_aux (id INTEGER PRIMARY KEY, txt TEXT, left TEXT)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO temp.t_aux VALUES (1, '  **padded**  ', '  **col_named_left**  ')",
      );

      const aux3ArgTrim = (await textApi["trim"]?.({
        table: "temp",
        column: "t_aux",
        mode: "txt",
      })) as {
        success: boolean;
        results: { trimmed: string }[];
      };
      expect(aux3ArgTrim.success).toBe(true);
      expect(aux3ArgTrim.results[0]?.trimmed).toBe("**padded**");

      const aux4ArgModeTrim = (await textApi["trim"]?.({
        table: "temp",
        column: "t_aux",
        mode: "txt",
        characters: "left",
      })) as {
        success: boolean;
        results: { trimmed: string }[];
      };
      expect(aux4ArgModeTrim.success).toBe(true);
      expect(aux4ArgModeTrim.results[0]?.trimmed).toBe("**padded**  ");

      const aux4ArgCharsTrim = (await textApi["trim"]?.({
        table: "temp",
        column: "t_aux",
        mode: "txt",
        characters: " *",
      })) as {
        success: boolean;
        results: { trimmed: string }[];
      };
      expect(aux4ArgCharsTrim.success).toBe(true);
      expect(aux4ArgCharsTrim.results[0]?.trimmed).toBe("padded");

      // Also when column is named after a valid trim mode ("left") on schema-first 3-arg call
      const auxColNamedLeftTrim = (await textApi["trim"]?.({
        table: "temp",
        column: "t_aux",
        mode: "left",
        characters: " *",
      })) as {
        success: boolean;
        results: { trimmed: string }[];
      };
      expect(auxColNamedLeftTrim.success).toBe(true);
      expect(auxColNamedLeftTrim.results[0]?.trimmed).toBe("col_named_left");

      // Dot-qualified table.column in table field for trim and replace (omitted column or shifted search/replacement)
      const qualifiedTblTrim = (await textApi["trim"]?.({
        table: "temp.t_aux.txt",
        characters: " *",
      })) as {
        success: boolean;
        results: { trimmed: string }[];
      };
      expect(qualifiedTblTrim.success).toBe(true);
      expect(qualifiedTblTrim.results[0]?.trimmed).toBe("padded");

      const qualifiedTblReplace1 = (await textApi["replace"]?.({
        table: "rep_trim_edge.txt",
        search: "final",
        replacement: "step1",
        expectedVersion: 3,
      })) as {
        success: boolean;
        rowsAffected: number;
      };
      expect(qualifiedTblReplace1.success).toBe(true);
      expect(qualifiedTblReplace1.rowsAffected).toBe(1);

      const qualifiedTblReplace2 = (await textApi["replace"]?.({
        table: "rep_trim_edge.txt",
        column: "step1",
        replacement: "step2",
        expectedVersion: 4,
      })) as {
        success: boolean;
        rowsAffected: number;
      };
      expect(qualifiedTblReplace2.success).toBe(true);
      expect(qualifiedTblReplace2.rowsAffected).toBe(1);

      const qualifiedTblReplace3 = (await textApi["replace"]?.({
        table: "main.rep_trim_edge.txt",
        column: "step2",
        search: "step3",
        expectedVersion: 5,
      })) as {
        success: boolean;
        rowsAffected: number;
      };
      expect(qualifiedTblReplace3.success).toBe(true);
      expect(qualifiedTblReplace3.rowsAffected).toBe(1);
    });
  });
});

