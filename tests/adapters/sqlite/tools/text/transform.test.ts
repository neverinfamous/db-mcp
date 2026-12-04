/**
 * Text Processing Tools Tests - Transform
 *
 * Tests for SQLite transform tools:
 * text_split, text_concat, text_replace, text_trim, text_case, text_substring
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../../utils/test-adapter.js";

describe("Text Transform Tools", () => {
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

  describe("sqlite_text_split", () => {
    it("should split text by delimiter", async () => {
      const result = (await tools.get("sqlite_text_split")?.({
        table: "texts",
        column: "email",
        delimiter: "@",
        conditions: [{ column: "id", operator: "=", value: 1 }],
      })) as {
        success: boolean;
        rowCount: number;
        rows: { parts: string[] }[];
      };

      expect(result.success).toBe(true);
      expect(result.rowCount).toBe(1);
      expect(result.rows[0]?.parts).toContain("alice");
      expect(result.rows[0]?.parts).toContain("example.com");
    });

    it("should support object conditions in sqlite_text_split", async () => {
      const result = (await tools.get("sqlite_text_split")?.({
        table: "texts",
        column: "email",
        delimiter: "@",
        conditions: { id: 1 },
      })) as {
        success: boolean;
        rowCount: number;
        rows: { parts: string[] }[];
      };

      expect(result.success).toBe(true);
      expect(result.rowCount).toBe(1);
      expect(result.rows[0]?.parts).toContain("alice");
    });

    it("should handle aliases, trim, maxSplits, empty delimiter Unicode splitting, dotted columns, and shadowed rowid / WITHOUT ROWID PKs", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.tbl" (id INTEGER PRIMARY KEY, rowid TEXT, "dot.tbl.col" TEXT, "other.col" TEXT)',
      );
      await adapter.executeWriteQuery(
        `INSERT INTO "dot.tbl" VALUES (10, NULL, '  a , b , c  ', 'filter_val')`,
      );

      const aliasRes = (await tools.get("sqlite_text_split")?.({
        tableName: "dot.tbl",
        col: "dot.tbl.col",
        delim: ",",
        maxParts: 2,
        trimParts: true,
        conditions: [{ column: "other.col", operator: "=", value: "filter_val" }],
      })) as {
        success: boolean;
        rowCount: number;
        rows: { rowid: number | string; parts: string[] }[];
      };

      expect(aliasRes.success).toBe(true);
      expect(aliasRes.rowCount).toBe(1);
      expect(aliasRes.rows[0]?.rowid).toBe(10);
      expect(aliasRes.rows[0]?.parts).toEqual(["a", "b"]);

      // Direct MCP rejects undocumented snake_case / string-coerced boolean aliases
      const directSnakeRejected = (await tools.get("sqlite_text_split")?.({
        tableName: "dot.tbl",
        col: "dot.tbl.col",
        delim: ",",
        maxParts: 2,
        trim_parts: "1",
      })) as { success: boolean; code?: string };
      expect(directSnakeRejected.success).toBe(false);
      expect(directSnakeRejected.code).toBe("VALIDATION_ERROR");

      await adapter.executeWriteQuery(
        "CREATE TABLE wr_blob (k BLOB PRIMARY KEY, v TEXT) WITHOUT ROWID",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO wr_blob VALUES (X'CAFE', '😀🎉')",
      );
      const wrRes = (await tools.get("sqlite_text_split")?.({
        table: "wr_blob",
        column: "v",
        delimiter: "",
      })) as {
        success: boolean;
        rows: { rowid: number | string; parts: string[] }[];
      };
      expect(wrRes.success).toBe(true);
      expect(wrRes.rows[0]?.rowid).toBe("X'CAFE'");
      expect(wrRes.rows[0]?.parts).toEqual(["😀", "🎉"]);

      // Implicit rowid column support on rowid tables, rejected on WITHOUT ROWID
      const rowidSplit = (await tools.get("sqlite_text_split")?.({
        table: "texts",
        column: "rowid",
        delimiter: "",
        conditions: { id: 1 },
      })) as {
        success: boolean;
        rows: { rowid: number | string; parts: string[] }[];
      };
      expect(rowidSplit.success).toBe(true);
      expect(rowidSplit.rows[0]?.parts).toEqual(["1"]);

      const wrRowidSplit = (await tools.get("sqlite_text_split")?.({
        table: "wr_blob",
        column: "rowid",
        delimiter: "",
      })) as { success: boolean; code?: string };
      expect(wrRowidSplit.success).toBe(false);
      expect(wrRowidSplit.code).toBe("COLUMN_NOT_FOUND");

      // Array-valued condition object map (IN operator) & surrogate-safe 1000-char part truncation
      await adapter.executeWriteQuery(
        "INSERT INTO texts (id, name, email, description) VALUES (?, 'EmojiBoundary', ?, 'test')",
        [99, "a".repeat(999) + "🚀"],
      );
      const inCondSplit = (await tools.get("sqlite_text_split")?.({
        table: "texts",
        column: "email",
        delimiter: ",",
        filter: { id: [1, 99] },
      })) as {
        success: boolean;
        rowCount: number;
        rows: { rowid: number | string; parts: string[] }[];
      };
      expect(inCondSplit.success).toBe(true);
      expect(inCondSplit.rowCount).toBe(2);
      const boundaryPart = inCondSplit.rows.find((r) => r.rowid === 99)?.parts[0] ?? "";
      expect(boundaryPart.length).toBe(999);
      expect(boundaryPart.charCodeAt(boundaryPart.length - 1)).toBe("a".charCodeAt(0));

      // Direct MCP rejects dotted table.column shorthands in table field; Code Mode handles them
      const directQualTableSplit1 = (await tools.get("sqlite_text_split")?.({
        table: "texts.email",
        delimiter: "@",
        conditions: { id: 1 },
      })) as { success: boolean; code?: string };
      expect(directQualTableSplit1.success).toBe(false);
      expect(directQualTableSplit1.code).toBe("VALIDATION_ERROR");

      const directQualTableSplit2 = (await tools.get("sqlite_text_split")?.({
        table: "texts.email",
        column: "@",
        conditions: { id: 1 },
      })) as { success: boolean; code?: string };
      expect(directQualTableSplit2.success).toBe(false);
      expect(directQualTableSplit2.code).toBe("VALIDATION_ERROR");

      const directQualTableSplit3 = (await tools.get("sqlite_text_split")?.({
        table: "texts.email",
        column: "email",
        delimiter: "@",
      })) as { success: boolean; code?: string };
      expect(directQualTableSplit3.success).toBe(false);
      expect(directQualTableSplit3.code).toBe("TABLE_NOT_FOUND");

      const splitApi = createSqliteApi(adapter.getToolDefinitions(), {
        scopes: ["read", "write", "admin"],
      });
      const splitTextApi = splitApi.createSandboxBindings()["text"] as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;
      const qualTableSplit1 = (await splitTextApi["split"]?.({
        table: "texts.email",
        delimiter: "@",
        conditions: { id: 1 },
      })) as {
        success: boolean;
        rows: { rowid: number | string; parts: string[] }[];
      };
      expect(qualTableSplit1.success).toBe(true);
      expect(qualTableSplit1.rows[0]?.parts).toEqual(["alice", "example.com"]);

      const qualTableSplit2 = (await splitTextApi["split"]?.({
        table: "texts.email",
        column: "@",
        conditions: { id: 1 },
      })) as {
        success: boolean;
        rows: { rowid: number | string; parts: string[] }[];
      };
      expect(qualTableSplit2.success).toBe(true);
      expect(qualTableSplit2.rows[0]?.parts).toEqual(["alice", "example.com"]);

      const cmSnakeTrimSplit = (await splitTextApi["split"]?.({
        tableName: "dot.tbl",
        col: "dot.tbl.col",
        delim: ",",
        maxParts: 2,
        trim_parts: "1",
        conditions: [{ column: "other.col", operator: "=", value: "filter_val" }],
      })) as {
        success: boolean;
        rowCount: number;
        rows: { rowid: number | string; parts: string[] }[];
      };
      expect(cmSnakeTrimSplit.success).toBe(true);
      expect(cmSnakeTrimSplit.rowCount).toBe(1);
      expect(cmSnakeTrimSplit.rows[0]?.parts).toEqual(["a", "b"]);
    });
  });

  describe("sqlite_text_concat", () => {
    it("should concatenate columns", async () => {
      const result = (await tools.get("sqlite_text_concat")?.({
        table: "texts",
        columns: ["name", "email"],
        separator: " - ",
        conditions: [{ column: "id", operator: "=", value: 1 }],
      })) as {
        success: boolean;
        rowCount: number;
        rows: { rowid: number; value: string }[];
      };

      expect(result.success).toBe(true);
      expect(result.rowCount).toBe(1);
      expect(result.rows[0].value).toContain("Alice Smith");
      expect(result.rows[0].value).toContain("alice@example.com");
    });

    it("should support object conditions in sqlite_text_concat", async () => {
      const result = (await tools.get("sqlite_text_concat")?.({
        table: "texts",
        columns: ["name", "email"],
        separator: " - ",
        conditions: { id: 1 },
      })) as {
        success: boolean;
        rowCount: number;
        rows: { rowid: number; value: string }[];
      };

      expect(result.success).toBe(true);
      expect(result.rowCount).toBe(1);
      expect(result.rows[0]?.value).toContain("Alice Smith");

      // Array-valued JSON whereClause map & surrogate-safe 10000-char truncation
      await adapter.executeWriteQuery(
        "INSERT INTO texts (id, name, email, description) VALUES (?, ?, 'e@x.com', 'd')",
        [100, "b".repeat(9999) + "🚀"],
      );
      const inWhereConcat = (await tools.get("sqlite_text_concat")?.({
        table: "texts",
        columns: ["name"],
        separator: "",
        conditions: '{"id":[1,100]}',
      })) as {
        success: boolean;
        rowCount: number;
        rows: { rowid: number | string; value: string }[];
      };
      expect(inWhereConcat.success).toBe(true);
      expect(inWhereConcat.rowCount).toBe(2);
      const boundaryVal = inWhereConcat.rows.find((r) => r.rowid === 100)?.value ?? "";
      expect(boundaryVal.length).toBe(9999);
      expect(boundaryVal.charCodeAt(boundaryVal.length - 1)).toBe("b".charCodeAt(0));

      const concatApi = createSqliteApi(adapter.getToolDefinitions(), {
        scopes: ["read", "write", "admin"],
      });
      const concatTextApi = concatApi.createSandboxBindings()["text"] as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;
      const cmWhereJsonConcat = (await concatTextApi["concat"]?.({
        table: "texts",
        columns: ["name"],
        separator: "",
        whereClause: '{"id":[1,100]}',
      })) as {
        success: boolean;
        rowCount: number;
      };
      expect(cmWhereJsonConcat.success).toBe(true);
      expect(cmWhereJsonConcat.rowCount).toBe(2);
    });

    it("should preserve exact whitespace in TEXT columns that look like JSON literals and support aliases, TEMP table shadowing, and WITHOUT ROWID", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "json_like" (k1 TEXT, k2 INT, "json_like.a" TEXT, b TEXT, PRIMARY KEY (k1, k2)) WITHOUT ROWID',
      );
      await adapter.executeWriteQuery(
        `INSERT INTO "json_like" VALUES ('p1', 1, '   123   ', '{"a":   1}')`,
      );

      const concatRes = (await tools.get("sqlite_text_concat")?.({
        tableName: "json_like",
        cols: ["json_like.a", "b"],
        sep: "|",
        where: { k1: "p1" },
      })) as {
        success: boolean;
        rows: { rowid: number | string; value: string }[];
      };

      expect(concatRes.success).toBe(true);
      expect(concatRes.rows[0]?.rowid).toBe('["p1",1]');
      expect(concatRes.rows[0]?.value).toBe('   123   |{"a":   1}');

      // Implicit rowid array & single-column alias in Direct MCP; CSV/JSON strings gated to Code Mode
      const directArrayRowidConcat = (await tools.get("sqlite_text_concat")?.({
        table: "texts",
        columns: ["rowid", "name"],
        separator: ":",
        conditions: { id: 1 },
      })) as {
        success: boolean;
        rows: { rowid: number | string; value: string }[];
      };
      expect(directArrayRowidConcat.success).toBe(true);
      expect(directArrayRowidConcat.rows[0]?.value).toBe("1:Alice Smith");

      const directSingleColAlias = (await tools.get("sqlite_text_concat")?.({
        table: "texts",
        col: "rowid",
        conditions: { id: 1 },
      })) as {
        success: boolean;
        rows: { rowid: number | string; value: string }[];
      };
      expect(directSingleColAlias.success).toBe(true);
      expect(directSingleColAlias.rows[0]?.value).toBe("1");

      const directCsvRejected = (await tools.get("sqlite_text_concat")?.({
        table: "texts",
        col: "rowid, name",
        separator: ":",
        conditions: { id: 1 },
      })) as { success: boolean; code?: string };
      expect(directCsvRejected.success).toBe(false);
      expect(directCsvRejected.code).toBe("COLUMN_NOT_FOUND");

      const directJsonStrRejected = (await tools.get("sqlite_text_concat")?.({
        table: "texts",
        columns: '["name","email"]',
        separator: " | ",
        conditions: { id: 1 },
      })) as { success: boolean; code?: string };
      expect(directJsonStrRejected.success).toBe(false);
      expect(directJsonStrRejected.code).toBe("COLUMN_NOT_FOUND");

      const wrRowidConcat = (await tools.get("sqlite_text_concat")?.({
        table: "json_like",
        columns: ["rowid", "b"],
      })) as { success: boolean; code?: string };
      expect(wrRowidConcat.success).toBe(false);
      expect(wrRowidConcat.code).toBe("COLUMN_NOT_FOUND");

      await adapter.executeWriteQuery(
        "CREATE TEMP TABLE texts (id INTEGER PRIMARY KEY, name TEXT, email TEXT)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO temp.texts VALUES (1, 'Temp User', 'temp@x.io')",
      );

      const mainRes = (await tools.get("sqlite_text_concat")?.({
        table: "main.texts",
        columns: ["name", "email"],
        separator: ":",
        limit: 1,
      })) as {
        success: boolean;
        rows: { rowid: number | string; value: string }[];
      };
      expect(mainRes.success).toBe(true);
      expect(mainRes.rows[0]?.value).toBe("Alice Smith:alice@example.com");

      // Direct MCP rejects swapped table.schema, qualified column in table field, and 1-arg table=columnList forms
      const directSwappedTemp = (await tools.get("sqlite_text_concat")?.({
        table: "texts.temp",
        columns: ["name", "email"],
        separator: ":",
      })) as { success: boolean; code?: string };
      expect(directSwappedTemp.success).toBe(false);
      expect(directSwappedTemp.code).toBe("TABLE_NOT_FOUND");

      const directQualFirstCol = (await tools.get("sqlite_text_concat")?.({
        table: "main.texts.name",
        columns: ["email"],
        separator: " - ",
      })) as { success: boolean; code?: string };
      expect(directQualFirstCol.success).toBe(false);
      expect(directQualFirstCol.code).toBe("TABLE_NOT_FOUND");

      const directTblCommaList = (await tools.get("sqlite_text_concat")?.({
        table: "main.texts.name, main.texts.email",
        separator: " / ",
      })) as { success: boolean; code?: string };
      expect(directTblCommaList.success).toBe(false);
      expect(directTblCommaList.code).toBe("VALIDATION_ERROR");

      // Code Mode positional & shorthand edge cases for split and concat
      const api = createSqliteApi(adapter.getToolDefinitions(), {
        scopes: ["read", "write", "admin"],
      });
      const textApi = api.createSandboxBindings()["text"] as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      const csvConcat = (await textApi["concat"]?.({
        table: "main.texts",
        col: "rowid, name",
        separator: ":",
        conditions: { id: 1 },
      })) as {
        success: boolean;
        rows: { rowid: number | string; value: string }[];
      };
      expect(csvConcat.success).toBe(true);
      expect(csvConcat.rows[0]?.value).toBe("1:Alice Smith");

      const jsonStrConcat = (await textApi["concat"]?.({
        table: "main.texts",
        columns: '["name","email"]',
        separator: " | ",
        conditions: { id: 1 },
      })) as {
        success: boolean;
        rows: { rowid: number | string; value: string }[];
      };
      expect(jsonStrConcat.success).toBe(true);
      expect(jsonStrConcat.rows[0]?.value).toBe("Alice Smith | alice@example.com");

      const swappedTempRes = (await textApi["concat"]?.({
        table: "texts.temp",
        columns: ["name", "email"],
        separator: ":",
      })) as {
        success: boolean;
        rows: { rowid: number | string; value: string }[];
      };
      expect(swappedTempRes.success).toBe(true);
      expect(swappedTempRes.rows[0]?.value).toBe("Temp User:temp@x.io");

      const qualFirstColRes = (await textApi["concat"]?.({
        table: "main.texts.name",
        columns: ["email"],
        separator: " - ",
        conditions: { id: 1 },
      })) as {
        success: boolean;
        rows: { rowid: number | string; value: string }[];
      };
      expect(qualFirstColRes.success).toBe(true);
      expect(qualFirstColRes.rows[0]?.value).toBe("Alice Smith - alice@example.com");

      const tblCommaListRes = (await textApi["concat"]?.({
        table: "main.texts.name, main.texts.email",
        separator: " / ",
        conditions: { id: 1 },
      })) as {
        success: boolean;
        rows: { rowid: number | string; value: string }[];
      };
      expect(tblCommaListRes.success).toBe(true);
      expect(tblCommaListRes.rows[0]?.value).toBe("Alice Smith / alice@example.com");

      const cmSplitOuterQuoted3Part = (await textApi["split"]?.(
        '"temp.texts.email"',
        "@",
        1,
      )) as {
        success: boolean;
        rowCount: number;
        rows: { parts: string[] }[];
      };
      expect(cmSplitOuterQuoted3Part.success).toBe(true);
      expect(cmSplitOuterQuoted3Part.rowCount).toBe(1);
      expect(cmSplitOuterQuoted3Part.rows[0]?.parts).toEqual(["temp", "x.io"]);

      const cmConcatSwappedVariadic = (await textApi["concat"]?.(
        "texts",
        "temp",
        "name",
        "email",
        ":",
        1,
      )) as {
        success: boolean;
        rows: { value: string }[];
      };
      expect(cmConcatSwappedVariadic.success).toBe(true);
      expect(cmConcatSwappedVariadic.rows[0]?.value).toBe("Temp User:temp@x.io");

      const cmConcatSchemaDottedCols = (await textApi["concat"]?.(
        "temp",
        ["texts.name", "texts.email"],
        "|",
      )) as {
        success: boolean;
        rows: { value: string }[];
      };
      expect(cmConcatSchemaDottedCols.success).toBe(true);
      expect(cmConcatSchemaDottedCols.rows[0]?.value).toBe("Temp User|temp@x.io");

      const cmConcatDottedColsSchema = (await textApi["concat"]?.(
        ["texts.name", "texts.email"],
        "temp",
        "|",
        1,
      )) as {
        success: boolean;
        rows: { value: string }[];
      };
      expect(cmConcatDottedColsSchema.success).toBe(true);
      expect(cmConcatDottedColsSchema.rows[0]?.value).toBe("Temp User|temp@x.io");

      const cmConcatOuterQuotedDottedCols = (await textApi["concat"]?.(
        ['"temp.texts.name"', '"temp.texts.email"'],
        "|",
      )) as {
        success: boolean;
        rows: { value: string }[];
      };
      expect(cmConcatOuterQuotedDottedCols.success).toBe(true);
      expect(cmConcatOuterQuotedDottedCols.rows[0]?.value).toBe("Temp User|temp@x.io");

      const cmConcatCsvLeading = (await textApi["concat"]?.(
        "temp.texts.name, temp.texts.email",
        "|",
      )) as {
        success: boolean;
        rows: { value: string }[];
      };
      expect(cmConcatCsvLeading.success).toBe(true);
      expect(cmConcatCsvLeading.rows[0]?.value).toBe("Temp User|temp@x.io");

      const cmConcatJsonLeading = (await textApi["concat"]?.(
        '["temp.texts.name", "temp.texts.email"]',
        "|",
      )) as {
        success: boolean;
        rows: { value: string }[];
      };
      expect(cmConcatJsonLeading.success).toBe(true);
      expect(cmConcatJsonLeading.rows[0]?.value).toBe("Temp User|temp@x.io");

      // Swapped (table, "main") when temp.texts shadows main.texts
      const cmSplitSwappedMain = (await textApi["split"]?.(
        "texts",
        "main",
        "email",
        "@",
        1,
      )) as {
        success: boolean;
        rows: { parts: string[] }[];
      };
      expect(cmSplitSwappedMain.success).toBe(true);
      expect(cmSplitSwappedMain.rows[0]?.parts).toEqual([
        "alice",
        "example.com",
      ]);

      const cmConcatSwappedMain = (await textApi["concat"]?.(
        "texts",
        "main",
        ["name", "email"],
        ":",
        1,
      )) as {
        success: boolean;
        rows: { value: string }[];
      };
      expect(cmConcatSwappedMain.success).toBe(true);
      expect(cmConcatSwappedMain.rows[0]?.value).toBe(
        "Alice Smith:alice@example.com",
      );

      // Operator-like / SQL-keyword separators (" = ", " in ", " and ") and numeric string separator ("1")
      const cmConcatEqSep = (await textApi["concat"]?.(
        ["texts.name", "email"],
        "main",
        " = ",
        1,
      )) as {
        success: boolean;
        rows: { value: string }[];
      };
      expect(cmConcatEqSep.success).toBe(true);
      expect(cmConcatEqSep.rows[0]?.value).toBe(
        "Alice Smith = alice@example.com",
      );

      const cmConcatVariadicInSep = (await textApi["concat"]?.(
        "main",
        "texts",
        "name",
        "email",
        " in ",
        1,
      )) as {
        success: boolean;
        rows: { value: string }[];
      };
      expect(cmConcatVariadicInSep.success).toBe(true);
      expect(cmConcatVariadicInSep.rows[0]?.value).toBe(
        "Alice Smith in alice@example.com",
      );

      // Attached DB 4-arg split with boolean/numeric/operator string delimiters and [cols]+schema+numeric separator
      await tools.get("sqlite_attach_database")?.({
        path: ":memory:",
        alias: "aux_db",
      });
      await adapter.executeWriteQuery(
        "CREATE TABLE aux_db.aux_texts (id INTEGER PRIMARY KEY, name TEXT, email TEXT)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO aux_db.aux_texts VALUES (1, 'Aux', 'a = btrue1c')",
      );

      const cmSplitAuxTrue = (await textApi["split"]?.(
        "aux_db",
        "aux_texts",
        "email",
        "true",
      )) as {
        success: boolean;
        rows: { parts: string[] }[];
      };
      expect(cmSplitAuxTrue.success).toBe(true);
      expect(cmSplitAuxTrue.rows[0]?.parts).toEqual(["a = b", "1c"]);

      const cmSplitAuxNum = (await textApi["split"]?.(
        "aux_db",
        "aux_texts",
        "email",
        "1",
      )) as {
        success: boolean;
        rows: { parts: string[] }[];
      };
      expect(cmSplitAuxNum.success).toBe(true);
      expect(cmSplitAuxNum.rows[0]?.parts).toEqual(["a = btrue", "c"]);

      const cmSplitAuxEq = (await textApi["split"]?.(
        "aux_db",
        "aux_texts",
        "email",
        " = ",
      )) as {
        success: boolean;
        rows: { parts: string[] }[];
      };
      expect(cmSplitAuxEq.success).toBe(true);
      expect(cmSplitAuxEq.rows[0]?.parts).toEqual(["a", "btrue1c"]);

      const cmConcatAuxNumSep = (await textApi["concat"]?.(
        ["aux_texts.name", "email"],
        "aux_db",
        "1",
        1,
      )) as {
        success: boolean;
        rows: { value: string }[];
      };
      expect(cmConcatAuxNumSep.success).toBe(true);
      expect(cmConcatAuxNumSep.rows[0]?.value).toBe("Aux1a = btrue1c");

      // Dotted table on attached DB with swapped ("dot.aux", "aux_db", ...), numeric/boolean string delimiters ("0", "100", "false"), "yes" trimParts, and tuple/Set/Map unwrapping
      await adapter.executeWriteQuery(
        'CREATE TABLE aux_db."dot.aux" (id INTEGER PRIMARY KEY, name TEXT, val TEXT)',
      );
      await adapter.executeWriteQuery(
        `INSERT INTO aux_db."dot.aux" VALUES (1, '  PartA  ', 'a0b100cfalseend')`,
      );

      const cmSplitSwappedDotAux = (await textApi["split"]?.(
        '"dot.aux"',
        "aux_db",
        "val",
        "0",
      )) as {
        success: boolean;
        rows: { parts: string[] }[];
      };
      expect(cmSplitSwappedDotAux.success).toBe(true);
      expect(cmSplitSwappedDotAux.rows[0]?.parts).toEqual([
        "a",
        "b1",
        "",
        "cfalseend",
      ]);

      const cmSplitDotAux100 = (await textApi["split"]?.(
        '"dot.aux"',
        "val",
        "100",
      )) as {
        success: boolean;
        rows: { parts: string[] }[];
      };
      expect(cmSplitDotAux100.success).toBe(true);
      expect(cmSplitDotAux100.rows[0]?.parts).toEqual(["a0b", "cfalseend"]);

      const cmSplitDotAuxFalse = (await textApi["split"]?.(
        '"dot.aux"',
        "val",
        "false",
      )) as {
        success: boolean;
        rows: { parts: string[] }[];
      };
      expect(cmSplitDotAuxFalse.success).toBe(true);
      expect(cmSplitDotAuxFalse.rows[0]?.parts).toEqual(["a0b100c", "end"]);

      const cmSplitPosYesTrim = (await textApi["split"]?.(
        '"dot.aux"',
        "aux_db",
        "name",
        "t",
        "yes",
      )) as {
        success: boolean;
        rows: { parts: string[] }[];
      };
      expect(cmSplitPosYesTrim.success).toBe(true);
      expect(cmSplitPosYesTrim.rows[0]?.parts).toEqual(["Par", "A"]);

      const cmSplitTupleInTable = (await textApi["split"]?.({
        table: ['"dot.aux"', "val", "100"],
      })) as {
        success: boolean;
        rows: { parts: string[] }[];
      };
      expect(cmSplitTupleInTable.success).toBe(true);
      expect(cmSplitTupleInTable.rows[0]?.parts).toEqual(["a0b", "cfalseend"]);

      const cmSplitObjYesTrimParts = (await textApi["split"]?.({
        table: '"dot.aux"',
        column: "name",
        delimiter: "t",
        trimParts: "yes",
      })) as {
        success: boolean;
        rows: { parts: string[] }[];
      };
      expect(cmSplitObjYesTrimParts.success).toBe(true);
      expect(cmSplitObjYesTrimParts.rows[0]?.parts).toEqual(["Par", "A"]);

      const cmConcatSwappedDotAux = (await textApi["concat"]?.(
        '"dot.aux"',
        "aux_db",
        ["name", "val"],
        "|",
      )) as {
        success: boolean;
        rows: { value: string }[];
      };
      expect(cmConcatSwappedDotAux.success).toBe(true);
      expect(cmConcatSwappedDotAux.rows[0]?.value).toBe(
        "  PartA  |a0b100cfalseend",
      );

      const cmConcatSingleTupleStrings = (await textApi["concat"]?.([
        '"dot.aux"',
        "name",
        "val",
      ])) as {
        success: boolean;
        rows: { value: string }[];
      };
      expect(cmConcatSingleTupleStrings.success).toBe(true);
      expect(cmConcatSingleTupleStrings.rows[0]?.value).toBe(
        "  PartA  a0b100cfalseend",
      );

      const cmConcatTupleInTable = (await textApi["concat"]?.({
        table: ['"dot.aux"', ["name", "val"], ":"],
      })) as {
        success: boolean;
        rows: { value: string }[];
      };
      expect(cmConcatTupleInTable.success).toBe(true);
      expect(cmConcatTupleInTable.rows[0]?.value).toBe(
        "  PartA  :a0b100cfalseend",
      );
    });
  });

  describe("sqlite_text_replace", () => {
    it("should replace text", async () => {
      const result = (await tools.get("sqlite_text_replace")?.({
        table: "texts",
        column: "description",
        search: "World",
        replacement: "Universe",
        conditions: [{ column: "id", operator: "=", value: 1 }],
      })) as {
        success: boolean;
        rowsAffected: number;
      };

      expect(result.success).toBe(true);
      expect(result.rowsAffected).toBe(1);

      // Verify replacement
      const after = await adapter.executeReadQuery(
        "SELECT description FROM texts WHERE id = 1",
      );
      expect(after.rows?.[0]?.description).toBe("Hello Universe");
    });

    it("should handle aliases, dotted columns, JSONB blobs without corruption, OCC expectedVersion, and require replacement", async () => {
      // JSONB blob replacement
      await adapter.executeWriteQuery(
        "CREATE TABLE jb_rep (id INTEGER PRIMARY KEY, doc BLOB)",
      );
      await adapter.executeWriteQuery(
        `INSERT INTO jb_rep VALUES (1, jsonb('{"msg":"hello world"}'))`,
      );
      const jbRes = (await tools.get("sqlite_text_replace")?.({
        tableName: "jb_rep",
        col: "doc",
        searchPattern: "hello",
        replaceWith: "hi",
        conditions: { id: 1 },
      })) as { success: boolean; rowsAffected: number };
      expect(jbRes.success).toBe(true);
      expect(jbRes.rowsAffected).toBe(1);

      const jbAfter = await adapter.executeReadQuery(
        "SELECT typeof(doc) AS t, json_valid(doc, 8) AS v8, json(doc) AS j FROM jb_rep WHERE id = 1",
      );
      expect(jbAfter.rows?.[0]?.t).toBe("blob");
      expect(jbAfter.rows?.[0]?.v8).toBe(1);
      expect(jbAfter.rows?.[0]?.j).toBe('{"msg":"hi world"}');

      // Missing replacement should fail validation, while empty string replacement succeeds
      const missingRep = (await tools.get("sqlite_text_replace")?.({
        table: "texts",
        column: "description",
        search: "Testing",
      })) as { success: boolean; code?: string };
      expect(missingRep.success).toBe(false);
      expect(missingRep.code).toBe("VALIDATION_ERROR");

      // OCC _version protection & expectedVersion enforcement
      await adapter.executeWriteQuery(
        "CREATE TABLE occ_rep (id INTEGER PRIMARY KEY, val TEXT, _version INTEGER NOT NULL DEFAULT 1)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO occ_rep (id, val, _version) VALUES (1, 'draft v1', 1)",
      );

      const modVersion = (await tools.get("sqlite_text_replace")?.({
        table: "occ_rep",
        column: "_version",
        search: "1",
        replacement: "9",
        expectedVersion: 1,
      })) as { success: boolean; code?: string };
      expect(modVersion.success).toBe(false);
      expect(modVersion.code).toBe("VALIDATION_ERROR");

      const noExpectedVer = (await tools.get("sqlite_text_replace")?.({
        table: "occ_rep",
        column: "val",
        search: "draft",
        replacement: "final",
        conditions: { id: 1 },
      })) as { success: boolean; code?: string };
      expect(noExpectedVer.success).toBe(false);
      expect(noExpectedVer.code).toBe("CONFLICT_ERROR");

      const wrongExpectedVer = (await tools.get("sqlite_text_replace")?.({
        table: "occ_rep",
        column: "val",
        search: "draft",
        replacement: "final",
        conditions: { id: 1 },
        expectedVersion: 99,
      })) as { success: boolean; code?: string };
      expect(wrongExpectedVer.success).toBe(false);
      expect(wrongExpectedVer.code).toBe("CONFLICT_ERROR");

      const validExpectedVer = (await tools.get("sqlite_text_replace")?.({
        table: "occ_rep",
        column: "val",
        search: "draft",
        replacement: "final",
        conditions: { id: 1 },
        expectedVersion: 1,
      })) as { success: boolean; rowsAffected: number };
      expect(validExpectedVer.success).toBe(true);
      expect(validExpectedVer.rowsAffected).toBe(1);

      const occRow = await adapter.executeReadQuery(
        "SELECT val, _version FROM occ_rep WHERE id = 1",
      );
      expect(occRow.rows?.[0]?.val).toBe("final v1");
      expect(occRow.rows?.[0]?._version).toBe(2);

      // Multi-row OCC conflict must reject without partial updates
      await adapter.executeWriteQuery(
        "INSERT INTO occ_rep VALUES (2, 'final v1', 1)",
      );
      const multiConflict = (await tools.get("sqlite_text_replace")?.({
        table: "occ_rep",
        column: "val",
        search: "final",
        replacement: "published",
        expectedVersion: 2,
      })) as { success: boolean; code?: string };
      expect(multiConflict.success).toBe(false);
      expect(multiConflict.code).toBe("CONFLICT_ERROR");

      const afterConflict = await adapter.executeReadQuery(
        "SELECT id, val, _version FROM occ_rep ORDER BY id",
      );
      expect(afterConflict.rows?.[0]?.val).toBe("final v1");
      expect(afterConflict.rows?.[0]?._version).toBe(2);
      expect(afterConflict.rows?.[1]?.val).toBe("final v1");
      expect(afterConflict.rows?.[1]?._version).toBe(1);

      // Implicit rowid as target column must be rejected
      const implicitRowidTarget = (await tools.get("sqlite_text_replace")?.({
        table: "occ_rep",
        column: "rowid",
        search: "1",
        replacement: "99",
      })) as { success: boolean; code?: string };
      expect(implicitRowidTarget.success).toBe(false);
      expect(implicitRowidTarget.code).toBe("COLUMN_NOT_FOUND");

      // expectedVersion >= MAX_SAFE_INTEGER must be rejected
      const unsafeVersion = (await tools.get("sqlite_text_replace")?.({
        table: "occ_rep",
        column: "val",
        search: "final",
        replacement: "x",
        expectedVersion: Number.MAX_SAFE_INTEGER,
      })) as { success: boolean; code?: string };
      expect(unsafeVersion.success).toBe(false);
      expect(unsafeVersion.code).toBe("VALIDATION_ERROR");

      // Unquoted table.column vs quoted "table.column" disambiguation when both exist
      await adapter.executeWriteQuery(
        'CREATE TABLE rep_ambig (id INTEGER PRIMARY KEY, val TEXT, "rep_ambig.val" TEXT)',
      );
      await adapter.executeWriteQuery(
        "INSERT INTO rep_ambig VALUES (1, 'bare_old', 'dotted_old')",
      );
      const unquotedRep = (await tools.get("sqlite_text_replace")?.({
        tbl: "rep_ambig",
        column: "rep_ambig.val",
        search: "old",
        replacement: "new",
        conditions: { id: 1 },
      })) as { success: boolean; rowsAffected: number };
      expect(unquotedRep.success).toBe(true);
      expect(unquotedRep.rowsAffected).toBe(1);
      const afterUnquoted = await adapter.executeReadQuery(
        'SELECT val, "rep_ambig.val" AS dotted FROM rep_ambig WHERE id = 1',
      );
      expect(afterUnquoted.rows?.[0]?.val).toBe("bare_new");
      expect(afterUnquoted.rows?.[0]?.dotted).toBe("dotted_old");

      // Attached schema and temp schema 2-part table.col and swapped (table, schema) resolution
      await tools.get("sqlite_attach_database")?.({
        path: ":memory:",
        alias: "aux_rep",
      });
      await adapter.executeWriteQuery(
        "CREATE TABLE aux_rep.items (id INTEGER PRIMARY KEY, name TEXT)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO aux_rep.items VALUES (1, 'old_val')",
      );

      // Direct MCP rejects Code Mode schema-first/swapped-schema/tuple heuristics; Code Mode handles them
      const directRepSchemaTableCol = (await tools.get("sqlite_text_replace")?.({
        table: "aux_rep",
        column: "items.name",
        search: "old",
        replacement: "mid",
      })) as { success: boolean; code?: string };
      expect(directRepSchemaTableCol.success).toBe(false);
      expect(directRepSchemaTableCol.code).toBe("TABLE_NOT_FOUND");

      const directRepSwappedSchema = (await tools.get("sqlite_text_replace")?.({
        table: "aux_rep",
        schema: "items",
        column: "name",
        search: "mid",
        replacement: "final",
      })) as { success: boolean; code?: string };
      expect(directRepSwappedSchema.success).toBe(false);
      expect(directRepSwappedSchema.code).toBe("DATABASE_NOT_FOUND");

      const directRepTupleInTable = (await tools.get("sqlite_text_replace")?.({
        table: ["aux_rep.items", "name", "final", "tuple"],
      })) as { success: boolean; code?: string };
      expect(directRepTupleInTable.success).toBe(false);
      expect(directRepTupleInTable.code).toBe("VALIDATION_ERROR");

      const api = createSqliteApi(adapter.getToolDefinitions(), {
        scopes: ["read", "write", "admin"],
      });
      const textApi = api.createSandboxBindings()["text"] as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      const repSchemaTableCol = (await textApi["replace"]?.({
        table: "aux_rep",
        column: "items.name",
        search: "old",
        replacement: "mid",
      })) as { success: boolean; rowsAffected: number };
      expect(repSchemaTableCol.success).toBe(true);
      expect(repSchemaTableCol.rowsAffected).toBe(1);

      const repSwappedSchema = (await textApi["replace"]?.({
        table: "aux_rep",
        schema: "items",
        column: "name",
        search: "mid",
        replacement: "final",
      })) as { success: boolean; rowsAffected: number };
      expect(repSwappedSchema.success).toBe(true);
      expect(repSwappedSchema.rowsAffected).toBe(1);

      const verifyAuxRep = await adapter.executeReadQuery(
        "SELECT name FROM aux_rep.items WHERE id = 1",
      );
      expect(verifyAuxRep.rows?.[0]?.name).toBe("final_val");

      // Tuple unwrapping in { table: [...] } and outer-quoted 3-part OCC string version
      const repTupleInTable = (await textApi["replace"]?.({
        table: ["aux_rep.items", "name", "final", "tuple"],
      })) as { success: boolean; rowsAffected: number };
      expect(repTupleInTable.success).toBe(true);
      expect(repTupleInTable.rowsAffected).toBe(1);

      const cmRepOuterQuoted3PartVer = (await textApi["replace"]?.(
        '"main.occ_rep.val"',
        "final",
        "quoted3",
        "2",
        { id: 1 },
      )) as { success: boolean; rowsAffected: number };
      expect(cmRepOuterQuoted3PartVer.success).toBe(true);
      expect(cmRepOuterQuoted3PartVer.rowsAffected).toBe(1);
    });
  });

  describe("sqlite_text_trim", () => {
    it("should trim whitespace from both sides", async () => {
      const result = (await tools.get("sqlite_text_trim")?.({
        table: "texts",
        column: "description",
        mode: "both",
        conditions: [{ column: "id", operator: "=", value: 5 }],
      })) as {
        success: boolean;
        rowCount: number;
        results: { trimmed: string }[];
      };

      expect(result.success).toBe(true);
      expect(result.results[0]?.trimmed).toBe("Needs Trimming");
    });

    it("should trim left only", async () => {
      const result = (await tools.get("sqlite_text_trim")?.({
        table: "texts",
        column: "description",
        mode: "left",
        conditions: [{ column: "id", operator: "=", value: 5 }],
      })) as {
        success: boolean;
        results: { trimmed: string }[];
      };

      expect(result.success).toBe(true);
      expect(result.results[0]?.trimmed).toBe("Needs Trimming  ");
    });

    it("should preserve whitespace in TEXT columns containing JSON literals while decoding binary JSONB, and handle shadowed rowid and WITHOUT ROWID BLOB PKs", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "trim.tbl" (id INTEGER PRIMARY KEY, rowid TEXT, "trim.tbl.val" TEXT, jb BLOB)',
      );
      await adapter.executeWriteQuery(
        `INSERT INTO "trim.tbl" VALUES (7, 'custom_rowid', '   123   ', jsonb('"  padded  "')), (8, 'r2', '  {"a":   1}  ', NULL), (9, 'r3', '\t\n\r\u00A0padded_ws\u00A0\r\n\t', NULL)`,
      );

      const defaultUnicodeWs = (await tools.get("sqlite_text_trim")?.({
        table: "trim.tbl",
        column: "trim.tbl.val",
        mode: "both",
        conditions: { id: 9 },
      })) as {
        success: boolean;
        results: { rowid: number | string; trimmed: string }[];
      };
      expect(defaultUnicodeWs.success).toBe(true);
      expect(defaultUnicodeWs.results[0]?.trimmed).toBe("padded_ws");

      const leftJsonLiteral = (await tools.get("sqlite_text_trim")?.({
        tableName: "trim.tbl",
        col: "trim.tbl.val",
        side: "left",
        conditions: { id: 7 },
      })) as {
        success: boolean;
        results: { rowid: number | string; trimmed: string }[];
      };
      expect(leftJsonLiteral.success).toBe(true);
      expect(leftJsonLiteral.results[0]?.rowid).toBe(7);
      expect(leftJsonLiteral.results[0]?.trimmed).toBe("123   ");

      const bothJsonObjLiteral = (await tools.get("sqlite_text_trim")?.({
        table: "trim.tbl",
        column: "trim.tbl.val",
        mode: "both",
        conditions: { id: 8 },
      })) as {
        success: boolean;
        results: { rowid: number | string; trimmed: string }[];
      };
      expect(bothJsonObjLiteral.success).toBe(true);
      expect(bothJsonObjLiteral.results[0]?.trimmed).toBe('{"a":   1}');

      const jbTrim = (await tools.get("sqlite_text_trim")?.({
        table: "trim.tbl",
        column: "jb",
        chars: '" ',
        conditions: { id: 7 },
      })) as {
        success: boolean;
        results: { rowid: number | string; trimmed: string }[];
      };
      expect(jbTrim.success).toBe(true);
      expect(jbTrim.results[0]?.trimmed).toBe("padded");

      await adapter.executeWriteQuery(
        "CREATE TABLE wr_trim (k BLOB PRIMARY KEY, v TEXT) WITHOUT ROWID",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO wr_trim VALUES (X'DEAD', '***hello***')",
      );
      const wrTrim = (await tools.get("sqlite_text_trim")?.({
        table: "wr_trim",
        column: "v",
        characters: "*",
      })) as {
        success: boolean;
        results: { rowid: number | string; trimmed: string }[];
      };
      expect(wrTrim.success).toBe(true);
      expect(wrTrim.results[0]?.rowid).toBe("X'DEAD'");
      expect(wrTrim.results[0]?.trimmed).toBe("hello");

      // Surrogate-safe 10,000-character truncation & tbl/maxResults/skip aliases + implicit rowid target
      await adapter.executeWriteQuery(
        "INSERT INTO texts (id, name, email, description) VALUES (?, 'SurrogateTrim', 's@x.io', ?)",
        [105, `  ${"x".repeat(9999)}🚀  `],
      );
      const surrogateTrim = (await tools.get("sqlite_text_trim")?.({
        tbl: "texts",
        column: "description",
        conditions: { id: 105 },
        maxResults: 1,
        skip: 0,
      })) as {
        success: boolean;
        results: { original: string; trimmed: string }[];
      };
      expect(surrogateTrim.success).toBe(true);
      expect(surrogateTrim.results[0]?.trimmed.length).toBe(9999);
      expect(
        surrogateTrim.results[0]?.trimmed.charCodeAt(
          surrogateTrim.results[0].trimmed.length - 1,
        ),
      ).toBe("x".charCodeAt(0));

      const implicitRowidTrim = (await tools.get("sqlite_text_trim")?.({
        tbl: "texts",
        column: "rowid",
        conditions: { id: 1 },
      })) as {
        success: boolean;
        results: { rowid: number | string; trimmed: string }[];
      };
      expect(implicitRowidTrim.success).toBe(true);
      expect(implicitRowidTrim.results[0]?.trimmed).toBe("1");

      // Attached schema 2-part table.col, swapped (table, schema), and 3-part table.col with mode shift
      await tools.get("sqlite_attach_database")?.({
        path: ":memory:",
        alias: "aux_trim",
      });
      await adapter.executeWriteQuery(
        "CREATE TABLE aux_trim.items (id INTEGER PRIMARY KEY, name TEXT, left TEXT)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO aux_trim.items VALUES (1, '  aux_val  ', '  left_col_val  ')",
      );

      // Direct MCP rejects Code Mode schema-first/swapped-schema/table.column->mode/tuple heuristics
      const directTrimSchemaTableCol = (await tools.get("sqlite_text_trim")?.({
        table: "aux_trim",
        column: "items.name",
        mode: "left",
      })) as { success: boolean; code?: string };
      expect(directTrimSchemaTableCol.success).toBe(false);
      expect(directTrimSchemaTableCol.code).toBe("TABLE_NOT_FOUND");

      const directTrimSwappedSchema = (await tools.get("sqlite_text_trim")?.({
        table: "aux_trim",
        schema: "items",
        column: "name",
      })) as { success: boolean; code?: string };
      expect(directTrimSwappedSchema.success).toBe(false);
      expect(directTrimSwappedSchema.code).toBe("DATABASE_NOT_FOUND");

      const directTrimSwapped3Arg = (await tools.get("sqlite_text_trim")?.({
        table: "items",
        column: "aux_trim",
        mode: "name",
        characters: "right",
      })) as { success: boolean; code?: string };
      expect(directTrimSwapped3Arg.success).toBe(false);
      expect(directTrimSwapped3Arg.code).toBe("VALIDATION_ERROR");

      const directTrim2PartModeShift = (await tools.get("sqlite_text_trim")?.({
        table: "texts.description",
        column: "left",
        conditions: { id: 5 },
      })) as { success: boolean; code?: string };
      expect(directTrim2PartModeShift.success).toBe(false);
      expect(directTrim2PartModeShift.code).toBe("TABLE_NOT_FOUND");

      const directTrimTupleInTable = (await tools.get("sqlite_text_trim")?.({
        table: ["texts", "description", "left", " ", { id: 5 }],
      })) as { success: boolean; code?: string };
      expect(directTrimTupleInTable.success).toBe(false);
      expect(directTrimTupleInTable.code).toBe("VALIDATION_ERROR");

      const trimApi = createSqliteApi(adapter.getToolDefinitions(), {
        scopes: ["read", "write", "admin"],
      });
      const trimTextApi = trimApi.createSandboxBindings()["text"] as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      const trimSchemaTableCol = (await trimTextApi["trim"]?.({
        table: "aux_trim",
        column: "items.name",
        mode: "left",
      })) as {
        success: boolean;
        results: { rowid: number | string; trimmed: string }[];
      };
      expect(trimSchemaTableCol.success).toBe(true);
      expect(trimSchemaTableCol.results[0]?.trimmed).toBe("aux_val  ");

      const trimSwappedSchema = (await trimTextApi["trim"]?.({
        table: "aux_trim",
        schema: "items",
        column: "name",
      })) as {
        success: boolean;
        results: { rowid: number | string; trimmed: string }[];
      };
      expect(trimSwappedSchema.success).toBe(true);
      expect(trimSwappedSchema.results[0]?.trimmed).toBe("aux_val");

      const trimSwapped3Arg = (await trimTextApi["trim"]?.({
        table: "items",
        column: "aux_trim",
        mode: "name",
        characters: "right",
      })) as {
        success: boolean;
        results: { rowid: number | string; trimmed: string }[];
      };
      expect(trimSwapped3Arg.success).toBe(true);
      expect(trimSwapped3Arg.results[0]?.trimmed).toBe("  aux_val");

      const trimSwappedColNamedLeft = (await trimTextApi["trim"]?.({
        table: "items",
        column: "aux_trim",
        mode: "left",
      })) as {
        success: boolean;
        results: { rowid: number | string; trimmed: string }[];
      };
      expect(trimSwappedColNamedLeft.success).toBe(true);
      expect(trimSwappedColNamedLeft.results[0]?.trimmed).toBe("left_col_val");

      const trim3PartModeShift = (await trimTextApi["trim"]?.({
        table: "aux_trim.items.name",
        column: "right",
      })) as {
        success: boolean;
        results: { rowid: number | string; trimmed: string }[];
      };
      expect(trim3PartModeShift.success).toBe(true);
      expect(trim3PartModeShift.results[0]?.trimmed).toBe("  aux_val");

      const trim2PartTableColModeShift = (await trimTextApi["trim"]?.({
        table: "texts.description",
        column: "left",
        conditions: { id: 5 },
      })) as {
        success: boolean;
        results: { rowid: number | string; trimmed: string }[];
      };
      expect(trim2PartTableColModeShift.success).toBe(true);
      expect(trim2PartTableColModeShift.results[0]?.trimmed).toBe(
        "Needs Trimming  ",
      );

      const trim2PartTableColModeAndCharsShift = (await trimTextApi["trim"]?.({
        table: "texts.name",
        column: "left",
        mode: "A",
        conditions: { id: 1 },
      })) as {
        success: boolean;
        results: { rowid: number | string; trimmed: string }[];
      };
      expect(trim2PartTableColModeAndCharsShift.success).toBe(true);
      expect(trim2PartTableColModeAndCharsShift.results[0]?.trimmed).toBe(
        "lice Smith",
      );

      const trim3PartTableColModeAndCharsShift = (await trimTextApi["trim"]?.({
        table: '"main.texts.name"',
        column: "left",
        mode: "A",
        conditions: { id: 1 },
      })) as {
        success: boolean;
        results: { rowid: number | string; trimmed: string }[];
      };
      expect(trim3PartTableColModeAndCharsShift.success).toBe(true);
      expect(trim3PartTableColModeAndCharsShift.results[0]?.trimmed).toBe(
        "lice Smith",
      );

      const trimTupleInTable = (await trimTextApi["trim"]?.({
        table: ["texts", "description", "left", " ", { id: 5 }],
      })) as {
        success: boolean;
        results: { rowid: number | string; trimmed: string }[];
      };
      expect(trimTupleInTable.success).toBe(true);
      expect(trimTupleInTable.results[0]?.trimmed).toBe("Needs Trimming  ");
    });
  });

  describe("sqlite_text_case", () => {
    it("should convert to uppercase", async () => {
      const result = (await tools.get("sqlite_text_case")?.({
        table: "texts",
        column: "name",
        mode: "upper",
        conditions: [{ column: "id", operator: "=", value: 1 }],
      })) as {
        success: boolean;
        results: { transformed: string }[];
      };

      expect(result.success).toBe(true);
      expect(result.results[0]?.transformed).toBe("ALICE SMITH");
    });

    it("should convert to lowercase", async () => {
      const result = (await tools.get("sqlite_text_case")?.({
        table: "texts",
        column: "name",
        mode: "lower",
        conditions: [{ column: "id", operator: "=", value: 1 }],
      })) as {
        success: boolean;
        results: { transformed: string }[];
      };

      expect(result.success).toBe(true);
      expect(result.results[0]?.transformed).toBe("alice smith");
    });

    it("should support object conditions in sqlite_text_case", async () => {
      const result = (await tools.get("sqlite_text_case")?.({
        table: "texts",
        column: "name",
        mode: "upper",
        conditions: { id: 1 },
      })) as {
        success: boolean;
        results: { transformed: string }[];
      };

      expect(result.success).toBe(true);
      expect(result.results[0]?.transformed).toBe("ALICE SMITH");
    });

    it("should preserve whitespace in TEXT columns containing JSON literals, decode binary JSONB, and handle aliases, dotted columns, shadowed rowid, and WITHOUT ROWID PKs", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "case.tbl" (id INTEGER PRIMARY KEY, rowid TEXT, "case.tbl.val" TEXT, jb BLOB)',
      );
      await adapter.executeWriteQuery(
        `INSERT INTO "case.tbl" VALUES (11, 'custom_r1', '  {"a":   "hello"}  ', jsonb('{"k":"val"}'))`,
      );

      const jsonTextUpper = (await tools.get("sqlite_text_case")?.({
        tableName: "case.tbl",
        col: "case.tbl.val",
        case: "uppercase",
        conditions: { id: 11 },
      })) as {
        success: boolean;
        results: { rowid: number | string; transformed: string }[];
      };
      expect(jsonTextUpper.success).toBe(true);
      expect(jsonTextUpper.results[0]?.rowid).toBe(11);
      expect(jsonTextUpper.results[0]?.transformed).toBe('  {"A":   "HELLO"}  ');

      const jbUpper = (await tools.get("sqlite_text_case")?.({
        table: "case.tbl",
        column: "jb",
        mode: "upper",
        conditions: { id: 11 },
      })) as {
        success: boolean;
        results: { rowid: number | string; transformed: string }[];
      };
      expect(jbUpper.success).toBe(true);
      expect(jbUpper.results[0]?.transformed).toBe('{"K":"VAL"}');

      await adapter.executeWriteQuery(
        "CREATE TABLE wr_case (k BLOB PRIMARY KEY, v TEXT) WITHOUT ROWID",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO wr_case VALUES (X'CAFE', 'HeLLo')",
      );
      const wrCase = (await tools.get("sqlite_text_case")?.({
        table: "wr_case",
        column: "v",
        mode: "lowercase",
      })) as {
        success: boolean;
        results: { rowid: number | string; transformed: string }[];
      };
      expect(wrCase.success).toBe(true);
      expect(wrCase.results[0]?.rowid).toBe("X'CAFE'");
      expect(wrCase.results[0]?.transformed).toBe("hello");

      // Attached schema fallback when table is schema and column is table.col
      await tools.get("sqlite_attach_database")?.({
        path: ":memory:",
        alias: "aux_case",
      });
      await adapter.executeWriteQuery(
        "CREATE TABLE aux_case.items (id INTEGER PRIMARY KEY, label TEXT)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO aux_case.items VALUES (1, 'AuX_CaSe')",
      );
      // Direct MCP rejects Code Mode schema-first/swapped-schema/table.column->mode/tuple heuristics; Code Mode handles them
      const directAuxCaseFallback = (await tools.get("sqlite_text_case")?.({
        table: "aux_case",
        column: "items.label",
        mode: "upper",
      })) as { success: boolean; code?: string };
      expect(directAuxCaseFallback.success).toBe(false);
      expect(directAuxCaseFallback.code).toBe("TABLE_NOT_FOUND");

      const directAuxCaseSwapped = (await tools.get("sqlite_text_case")?.({
        table: "items.label",
        column: "aux_case",
        mode: "lower",
      })) as { success: boolean; code?: string };
      expect(directAuxCaseSwapped.success).toBe(false);
      expect(directAuxCaseSwapped.code).toBe("TABLE_NOT_FOUND");

      const directCaseModeShift = (await tools.get("sqlite_text_case")?.({
        table: "texts.name",
        column: "upper",
      })) as { success: boolean; code?: string };
      expect(directCaseModeShift.success).toBe(false);
      expect(directCaseModeShift.code).toBe("VALIDATION_ERROR");

      const directCaseTupleInTable = (await tools.get("sqlite_text_case")?.({
        table: ["texts", "name", "upper"],
      })) as { success: boolean; code?: string };
      expect(directCaseTupleInTable.success).toBe(false);
      expect(directCaseTupleInTable.code).toBe("VALIDATION_ERROR");

      const api = createSqliteApi(adapter.getToolDefinitions());
      const textApi = api.createSandboxBindings()["text"] as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      const auxCaseFallback = (await textApi["case"]?.({
        table: "aux_case",
        column: "items.label",
        mode: "upper",
      })) as {
        success: boolean;
        results: { rowid: number | string; transformed: string }[];
      };
      expect(auxCaseFallback.success).toBe(true);
      expect(auxCaseFallback.results[0]?.transformed).toBe("AUX_CASE");

      const auxCaseSwapped = (await textApi["case"]?.({
        table: "items.label",
        column: "aux_case",
        mode: "lower",
      })) as {
        success: boolean;
        results: { rowid: number | string; transformed: string }[];
      };
      expect(auxCaseSwapped.success).toBe(true);
      expect(auxCaseSwapped.results[0]?.transformed).toBe("aux_case");

      const auxCaseOuterQuotedCol = (await textApi["case"]?.({
        table: "aux_case",
        column: '"items.label"',
        mode: "upper",
      })) as {
        success: boolean;
        results: { rowid: number | string; transformed: string }[];
      };
      expect(auxCaseOuterQuotedCol.success).toBe(true);
      expect(auxCaseOuterQuotedCol.results[0]?.transformed).toBe("AUX_CASE");

      const auxCaseOuterQuotedSwapped = (await textApi["case"]?.({
        table: '"items.label"',
        column: "aux_case",
        mode: "lower",
      })) as {
        success: boolean;
        results: { rowid: number | string; transformed: string }[];
      };
      expect(auxCaseOuterQuotedSwapped.success).toBe(true);
      expect(auxCaseOuterQuotedSwapped.results[0]?.transformed).toBe("aux_case");
      const cmUpper1ArgQuoted = (await textApi["upper"]?.(
        '"texts.name"',
      )) as {
        success: boolean;
        rowCount: number;
        results: { transformed: string }[];
      };
      expect(cmUpper1ArgQuoted.success).toBe(true);
      expect(cmUpper1ArgQuoted.results[0]?.transformed).toBe("ALICE SMITH");

      const cmCase2PartQuoted = (await textApi["case"]?.(
        '"texts.name"',
        "upper",
        2,
      )) as {
        success: boolean;
        rowCount: number;
        results: { transformed: string }[];
      };
      expect(cmCase2PartQuoted.success).toBe(true);
      expect(cmCase2PartQuoted.rowCount).toBe(2);
      expect(cmCase2PartQuoted.results[0]?.transformed).toBe("ALICE SMITH");

      const cmCase3PartQuoted = (await textApi["case"]?.(
        '"main.texts.name"',
        "lower",
        1,
      )) as {
        success: boolean;
        rowCount: number;
        results: { transformed: string }[];
      };
      expect(cmCase3PartQuoted.success).toBe(true);
      expect(cmCase3PartQuoted.rowCount).toBe(1);
      expect(cmCase3PartQuoted.results[0]?.transformed).toBe("alice smith");

      const cmCaseSetBeforeMode = (await textApi["case"]?.(
        "texts",
        "name",
        new Set([{ column: "id", operator: "=", value: 1 }]),
        "upper",
      )) as {
        success: boolean;
        rowCount: number;
        results: { transformed: string }[];
      };
      expect(cmCaseSetBeforeMode.success).toBe(true);
      expect(cmCaseSetBeforeMode.rowCount).toBe(1);
      expect(cmCaseSetBeforeMode.results[0]?.transformed).toBe("ALICE SMITH");

      const cmCaseMapBeforeMode = (await textApi["case"]?.(
        "texts",
        "name",
        new Map([["id", 1]]),
        "lower",
      )) as {
        success: boolean;
        rowCount: number;
        results: { transformed: string }[];
      };
      expect(cmCaseMapBeforeMode.success).toBe(true);
      expect(cmCaseMapBeforeMode.rowCount).toBe(1);
      expect(cmCaseMapBeforeMode.results[0]?.transformed).toBe("alice smith");

      await tools.get("sqlite_detach_database")?.({ alias: "aux_case" });
    });
  });

  describe("sqlite_text_substring", () => {
    it("should extract substring", async () => {
      const result = (await tools.get("sqlite_text_substring")?.({
        table: "texts",
        column: "email",
        start: 1,
        length: 5,
        conditions: [{ column: "id", operator: "=", value: 1 }],
      })) as {
        success: boolean;
        results: { substring: string }[];
      };

      expect(result.success).toBe(true);
      expect(result.results[0]?.substring).toBe("alice");
    });

    it("should support object conditions in sqlite_text_substring", async () => {
      const result = (await tools.get("sqlite_text_substring")?.({
        table: "texts",
        column: "email",
        start: 1,
        length: 5,
        conditions: { id: 1 },
      })) as {
        success: boolean;
        results: { substring: string }[];
      };

      expect(result.success).toBe(true);
      expect(result.results[0]?.substring).toBe("alice");
    });

    it("should preserve SQLite substr semantics for start <= 0 without length, preserve JSON literal whitespace, decode binary JSONB, and handle WITHOUT ROWID BLOB PKs", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "sub.tbl" (id INTEGER PRIMARY KEY, rowid TEXT, "sub.tbl.val" TEXT, jb BLOB)',
      );
      await adapter.executeWriteQuery(
        `INSERT INTO "sub.tbl" VALUES (1, 'r1', 'abcdef', jsonb('{"k":"val"}')), (2, 'r2', '  {"a":   123}  ', NULL)`,
      );

      const negNoLen = (await tools.get("sqlite_text_substring")?.({
        tableName: "sub.tbl",
        col: "sub.tbl.val",
        startIndex: -10,
        conditions: { id: 1 },
      })) as {
        success: boolean;
        results: { rowid: number | string; substring: string }[];
      };
      expect(negNoLen.success).toBe(true);
      expect(negNoLen.results[0]?.rowid).toBe(1);
      expect(negNoLen.results[0]?.substring).toBe("abcdef");

      const negWithLen = (await tools.get("sqlite_text_substring")?.({
        table: "sub.tbl",
        column: "sub.tbl.val",
        start: -4,
        len: 2,
        conditions: { id: 1 },
      })) as {
        success: boolean;
        results: { substring: string }[];
      };
      expect(negWithLen.success).toBe(true);
      expect(negWithLen.results[0]?.substring).toBe("cd");

      const jsonTextSub = (await tools.get("sqlite_text_substring")?.({
        table: "sub.tbl",
        column: "sub.tbl.val",
        start: 1,
        length: 10,
        conditions: { id: 2 },
      })) as {
        success: boolean;
        results: { substring: string }[];
      };
      expect(jsonTextSub.success).toBe(true);
      expect(jsonTextSub.results[0]?.substring).toBe('  {"a":   ');

      const jbSub = (await tools.get("sqlite_text_substring")?.({
        table: "sub.tbl",
        column: "jb",
        start: 2,
        length: 5,
        conditions: { id: 1 },
      })) as {
        success: boolean;
        results: { substring: string }[];
      };
      expect(jbSub.success).toBe(true);
      expect(jbSub.results[0]?.substring).toBe('"k":"');

      // Unsafe integer rejection on start and length
      const unsafeStart = (await tools.get("sqlite_text_substring")?.({
        table: "sub.tbl",
        column: "sub.tbl.val",
        start: Number.MAX_SAFE_INTEGER + 1,
      })) as { success: boolean; code?: string };
      expect(unsafeStart.success).toBe(false);
      expect(unsafeStart.code).toBe("VALIDATION_ERROR");

      const unsafeLen = (await tools.get("sqlite_text_substring")?.({
        table: "sub.tbl",
        column: "sub.tbl.val",
        start: 1,
        length: Number.MIN_SAFE_INTEGER - 1,
      })) as { success: boolean; code?: string };
      expect(unsafeLen.success).toBe(false);
      expect(unsafeLen.code).toBe("VALIDATION_ERROR");

      // Attached schema fallback when table is schema and column is table.col
      await tools.get("sqlite_attach_database")?.({
        path: ":memory:",
        alias: "aux_sub",
      });
      await adapter.executeWriteQuery(
        "CREATE TABLE aux_sub.items (id INTEGER PRIMARY KEY, label TEXT)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO aux_sub.items VALUES (1, 'AuX_SuB')",
      );
      // Direct MCP rejects Code Mode schema-first/swapped-schema/table.column->start/tuple heuristics; Code Mode handles them
      const directAuxSubFallback = (await tools.get("sqlite_text_substring")?.({
        table: "aux_sub",
        column: "items.label",
        start: 5,
        length: 3,
      })) as { success: boolean; code?: string };
      expect(directAuxSubFallback.success).toBe(false);
      expect(directAuxSubFallback.code).toBe("TABLE_NOT_FOUND");

      const directAuxSubSwapped = (await tools.get("sqlite_text_substring")?.({
        table: "items.label",
        column: "aux_sub",
        start: 1,
        length: 3,
      })) as { success: boolean; code?: string };
      expect(directAuxSubSwapped.success).toBe(false);
      expect(directAuxSubSwapped.code).toBe("TABLE_NOT_FOUND");

      const directSubStartShift = (await tools.get("sqlite_text_substring")?.({
        table: "texts.email",
        column: "1",
      })) as { success: boolean; code?: string };
      expect(directSubStartShift.success).toBe(false);
      expect(directSubStartShift.code).toBe("VALIDATION_ERROR");

      const directSubTupleInTable = (await tools.get(
        "sqlite_text_substring",
      )?.({
        table: ["texts", "email", 1, 5],
      })) as { success: boolean; code?: string };
      expect(directSubTupleInTable.success).toBe(false);
      expect(directSubTupleInTable.code).toBe("VALIDATION_ERROR");

      const api = createSqliteApi(adapter.getToolDefinitions());
      const textApi = api.createSandboxBindings()["text"] as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      const auxSubFallback = (await textApi["substring"]?.({
        table: "aux_sub",
        column: "items.label",
        start: 5,
        length: 3,
      })) as {
        success: boolean;
        results: { rowid: number | string; substring: string }[];
      };
      expect(auxSubFallback.success).toBe(true);
      expect(auxSubFallback.results[0]?.substring).toBe("SuB");

      const auxSubSwapped = (await textApi["substring"]?.({
        table: "items.label",
        column: "aux_sub",
        start: 1,
        length: 3,
      })) as {
        success: boolean;
        results: { rowid: number | string; substring: string }[];
      };
      expect(auxSubSwapped.success).toBe(true);
      expect(auxSubSwapped.results[0]?.substring).toBe("AuX");

      const auxSubOuterQuotedCol = (await textApi["substring"]?.({
        table: "aux_sub",
        column: '"items.label"',
        start: 5,
        length: 3,
      })) as {
        success: boolean;
        results: { rowid: number | string; substring: string }[];
      };
      expect(auxSubOuterQuotedCol.success).toBe(true);
      expect(auxSubOuterQuotedCol.results[0]?.substring).toBe("SuB");

      const auxSubOuterQuotedSwapped = (await textApi["substring"]?.({
        table: '"items.label"',
        column: "aux_sub",
        start: 1,
        length: 3,
      })) as {
        success: boolean;
        results: { rowid: number | string; substring: string }[];
      };
      expect(auxSubOuterQuotedSwapped.success).toBe(true);
      expect(auxSubOuterQuotedSwapped.results[0]?.substring).toBe("AuX");
      const cmSub2PartQuoted = (await textApi["substring"]?.(
        '"texts.email"',
        1,
        5,
        2,
      )) as {
        success: boolean;
        rowCount: number;
        results: { substring: string }[];
      };
      expect(cmSub2PartQuoted.success).toBe(true);
      expect(cmSub2PartQuoted.rowCount).toBe(2);
      expect(cmSub2PartQuoted.results[0]?.substring).toBe("alice");

      const cmSub3PartQuoted = (await textApi["substring"]?.(
        '"main.texts.email"',
        1,
        5,
        1,
      )) as {
        success: boolean;
        rowCount: number;
        results: { substring: string }[];
      };
      expect(cmSub3PartQuoted.success).toBe(true);
      expect(cmSub3PartQuoted.rowCount).toBe(1);
      expect(cmSub3PartQuoted.results[0]?.substring).toBe("alice");

      const cmSubSetCond = (await textApi["substring"]?.(
        "texts",
        "email",
        1,
        5,
        new Set([{ column: "id", operator: "=", value: 1 }]),
        1,
      )) as {
        success: boolean;
        rowCount: number;
        results: { substring: string }[];
      };
      expect(cmSubSetCond.success).toBe(true);
      expect(cmSubSetCond.rowCount).toBe(1);
      expect(cmSubSetCond.results[0]?.substring).toBe("alice");

      await tools.get("sqlite_detach_database")?.({ alias: "aux_sub" });
    });
  });

  describe("Error path testing", () => {
    it("should return structured error for text_split on nonexistent table", async () => {
      const result = (await tools.get("sqlite_text_split")?.({
        table: "nonexistent_xyz",
        column: "x",
        delimiter: ",",
      })) as { success: boolean; error?: string };

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });

    it("should return structured error for text_concat on nonexistent table", async () => {
      const result = (await tools.get("sqlite_text_concat")?.({
        table: "nonexistent_xyz",
        columns: ["x", "y"],
      })) as { success: boolean; error?: string };

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });

    it("should return structured error for text_replace on nonexistent table", async () => {
      const result = (await tools.get("sqlite_text_replace")?.({
        table: "nonexistent_xyz",
        column: "x",
        search: "a",
        replacement: "b",
        conditions: [{ column: "id", operator: "=", value: 1 }],
      })) as { success: boolean; error?: string };

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });

    it("should return structured error for text_trim on nonexistent table", async () => {
      const result = (await tools.get("sqlite_text_trim")?.({
        table: "nonexistent_xyz",
        column: "x",
      })) as { success: boolean; error?: string };

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });

    it("should return structured error for text_case on nonexistent table", async () => {
      const result = (await tools.get("sqlite_text_case")?.({
        table: "nonexistent_xyz",
        column: "x",
        mode: "upper",
      })) as { success: boolean; error?: string };

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });

    it("should return structured error for text_substring on nonexistent table", async () => {
      const result = (await tools.get("sqlite_text_substring")?.({
        table: "nonexistent_xyz",
        column: "x",
        start: 1,
      })) as { success: boolean; error?: string };

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });

    it("should return structured error for text_split on nonexistent column", async () => {
      const result = (await tools.get("sqlite_text_split")?.({
        table: "texts",
        column: "nonexistent_col",
        delimiter: ",",
      })) as { success: boolean; error?: string; code?: string };

      expect(result.success).toBe(false);
      expect(result.code).toBe("COLUMN_NOT_FOUND");
    });

    it("should return structured error for text_concat on nonexistent column", async () => {
      const result = (await tools.get("sqlite_text_concat")?.({
        table: "texts",
        columns: ["name", "nonexistent_col"],
      })) as { success: boolean; error?: string; code?: string };

      expect(result.success).toBe(false);
      expect(result.code).toBe("COLUMN_NOT_FOUND");
    });

    it("should return structured error for text_trim on nonexistent column", async () => {
      const result = (await tools.get("sqlite_text_trim")?.({
        table: "texts",
        column: "nonexistent_col",
      })) as { success: boolean; error?: string; code?: string };

      expect(result.success).toBe(false);
      expect(result.code).toBe("COLUMN_NOT_FOUND");
    });

    it("should return structured error for text_case on nonexistent column", async () => {
      const result = (await tools.get("sqlite_text_case")?.({
        table: "texts",
        column: "nonexistent_col",
        mode: "upper",
      })) as { success: boolean; error?: string; code?: string };

      expect(result.success).toBe(false);
      expect(result.code).toBe("COLUMN_NOT_FOUND");
    });

    it("should return structured error for text_substring on nonexistent column", async () => {
      const result = (await tools.get("sqlite_text_substring")?.({
        table: "texts",
        column: "nonexistent_col",
        start: 1,
      })) as { success: boolean; error?: string; code?: string };

      expect(result.success).toBe(false);
      expect(result.code).toBe("COLUMN_NOT_FOUND");
    });

    it("should reject nonexistent condition columns, empty conditions arrays, whitespace identifiers, and hex numeric strings in text_split and text_concat", async () => {
      const badCondSplit = (await tools.get("sqlite_text_split")?.({
        table: "texts",
        column: "email",
        delimiter: "@",
        conditions: [{ column: "no_such_col", operator: "=", value: "x" }],
      })) as { success: boolean; code?: string };
      expect(badCondSplit.success).toBe(false);
      expect(badCondSplit.code).toBe("COLUMN_NOT_FOUND");

      const badCondConcat = (await tools.get("sqlite_text_concat")?.({
        table: "texts",
        columns: ["name", "email"],
        conditions: [{ column: "no_such_col", operator: "=", value: "x" }],
      })) as { success: boolean; code?: string };
      expect(badCondConcat.success).toBe(false);
      expect(badCondConcat.code).toBe("COLUMN_NOT_FOUND");

      const hexLimitSplit = (await tools.get("sqlite_text_split")?.({
        table: "texts",
        column: "email",
        delimiter: "@",
        limit: "0x10",
      })) as { success: boolean; code?: string };
      expect(hexLimitSplit.success).toBe(false);
      expect(hexLimitSplit.code).toBe("VALIDATION_ERROR");

      const emptyCondConcat = (await tools.get("sqlite_text_concat")?.({
        table: "texts",
        columns: ["name", "email"],
        conditions: [],
      })) as { success: boolean; code?: string };
      expect(emptyCondConcat.success).toBe(false);
      expect(emptyCondConcat.code).toBe("VALIDATION_ERROR");

      const wsColConcat = (await tools.get("sqlite_text_concat")?.({
        table: "texts",
        columns: ["name", "   "],
      })) as { success: boolean; code?: string };
      expect(wsColConcat.success).toBe(false);
      expect(wsColConcat.code).toBe("VALIDATION_ERROR");
    });
  });
});
