/**
 * Schema, Alias Normalization, & Dual-Schema Tests for SQLite Text Part 2
 *
 * Audits `TextSplitSchema`, `TextConcatSchema`, `TextSplitValidationSchema`,
 * `TextConcatValidationSchema`, `TextSplitPostPreprocessSchema`,
 * `TextConcatPostPreprocessSchema`, `preprocessSplitToolInput`,
 * `preprocessConcatToolInput`, and exported `getTextTools` JSON schemas for
 * `sqlite_text_split` and `sqlite_text_concat`.
 */

import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  INVALID_SPLIT_CONCAT_INPUT,
  TextConcatCodeModeValidationSchema,
  TextConcatPostPreprocessSchema,
  TextConcatSchema,
  TextConcatValidationSchema,
  TextSplitCodeModeValidationSchema,
  TextSplitPostPreprocessSchema,
  TextSplitSchema,
  TextSplitValidationSchema,
  preprocessConcatDirectParams,
  preprocessConcatToolInput,
  preprocessSplitDirectParams,
  preprocessSplitToolInput,
} from "../../../../src/adapters/sqlite/schemas/text/formatting.js";
import { getTextTools } from "../../../../src/adapters/sqlite/tools/text/index.js";
import { isRecord } from "../../../../src/utils/type-guards.js";
import { createTestAdapter } from "../../../utils/test-adapter.js";

function toJsonSchemaRecord(schema: z.ZodType): Record<string, unknown> {
  const raw: unknown = z.toJSONSchema(schema, { io: "input" });
  if (!isRecord(raw)) {
    throw new Error("Expected JSON Schema object");
  }
  return raw;
}

describe("Text Part 2 — Split & Concat JSON Schema & Dual-Schema Contract", () => {
  it("exports strict non-clobbering input JSON schemas for TextSplitSchema and TextConcatSchema", () => {
    const splitJson = toJsonSchemaRecord(TextSplitSchema);
    const concatJson = toJsonSchemaRecord(TextConcatSchema);

    for (const [label, jsonSchema, expectedPropCount, defaultFreeKeys] of [
      [
        "TextSplitSchema",
        splitJson,
        36,
        ["limit", "trim", "trimParts", "maxSplits", "delimiter"],
      ],
      ["TextConcatSchema", concatJson, 31, ["limit", "separator"]],
    ] as const) {
      expect(jsonSchema["type"], label).toBe("object");
      expect(jsonSchema["additionalProperties"], label).toBe(false);
      expect(jsonSchema["required"], label).toBeUndefined();

      const props = jsonSchema["properties"];
      expect(isRecord(props), `${label} properties`).toBe(true);
      if (!isRecord(props)) {
        continue;
      }

      const entries = Object.entries(props);
      expect(entries.length, `${label} property count`).toBe(expectedPropCount);

      for (const [propName, propDef] of entries) {
        expect(isRecord(propDef), `${label}.${propName}`).toBe(true);
        if (!isRecord(propDef)) {
          continue;
        }
        const desc = propDef["description"];
        expect(
          typeof desc === "string" && desc.trim().length > 0,
          `${label}.${propName} missing description`,
        ).toBe(true);
      }

      for (const key of defaultFreeKeys) {
        const propDef = props[key];
        if (isRecord(propDef)) {
          expect(
            propDef["default"],
            `${label}.${key} should not inject default in registration schema`,
          ).toBeUndefined();
        }
      }
    }

    const splitProps = splitJson["properties"];
    const concatProps = concatJson["properties"];
    expect(isRecord(splitProps) && isRecord(concatProps)).toBe(true);
    if (isRecord(splitProps) && isRecord(concatProps)) {
      for (const key of [
        "table",
        "tableName",
        "name",
        "tbl",
        "column",
        "columnName",
        "col",
        "field",
        "columns",
        "columnNames",
        "cols",
        "fields",
        "schema",
        "database",
        "db",
        "alias",
        "delimiter",
        "delim",
        "sep",
        "separator",
        "splitBy",
        "maxSplits",
        "maxParts",
        "trim",
        "trimParts",
        "conditions",
        "condition",
        "filter",
        "whereClause",
        "where",
        "limit",
        "maxResults",
        "maxRows",
        "topK",
        "offset",
        "skip",
      ]) {
        expect(splitProps[key], `TextSplitSchema.${key}`).toBeDefined();
      }

      for (const key of [
        "table",
        "tableName",
        "name",
        "tbl",
        "columns",
        "columnNames",
        "cols",
        "fields",
        "column",
        "columnName",
        "col",
        "field",
        "schema",
        "database",
        "db",
        "alias",
        "separator",
        "sep",
        "delim",
        "delimiter",
        "conditions",
        "condition",
        "filter",
        "whereClause",
        "where",
        "limit",
        "maxResults",
        "maxRows",
        "topK",
        "offset",
        "skip",
      ]) {
        expect(concatProps[key], `TextConcatSchema.${key}`).toBeDefined();
      }
    }
  });

  it("registers TextSplitSchema and TextConcatSchema on getTextTools", () => {
    const tools = getTextTools(createTestAdapter());
    const splitTool = tools.find((t) => t.name === "sqlite_text_split");
    const concatTool = tools.find((t) => t.name === "sqlite_text_concat");

    expect(splitTool?.inputSchema).toBe(TextSplitSchema);
    expect(concatTool?.inputSchema).toBe(TextConcatSchema);
  });

  it("normalizes Direct MCP and Code Mode split aliases, snake_case keys, empty delimiter, and null fallbacks", () => {
    const defaultsParsed = TextSplitValidationSchema.parse({
      table: "test_users",
      column: "email",
      delimiter: "@",
    });
    expect(defaultsParsed).toEqual({
      table: "test_users",
      column: "email",
      delimiter: "@",
      limit: 100,
      trim: false,
    });

    const directAliasParsed = TextSplitValidationSchema.parse({
      tableName: "test_users",
      col: "email",
      splitBy: ", ",
      maxParts: 3,
      trimParts: true,
      database: "temp",
      maxResults: 25,
      skip: 5,
      where: "id > 0",
    });
    expect(directAliasParsed).toEqual({
      table: "temp.test_users",
      column: "email",
      delimiter: ", ",
      schema: "temp",
      maxSplits: 3,
      trim: true,
      limit: 25,
      offset: 5,
      whereClause: "id > 0",
    });

    // Direct MCP supports omitted-table dotted column & 1-element column arrays
    const directOmittedTable = TextSplitValidationSchema.parse({
      column: "test_users.email",
      delimiter: "@",
    });
    expect(directOmittedTable.table).toBe("test_users");
    expect(directOmittedTable.column).toBe("email");

    const directArrayCol = TextSplitValidationSchema.parse({
      table: "test_users",
      columns: ["email"],
      delimiter: "@",
    });
    expect(directArrayCol.column).toBe("email");

    // Direct MCP rejects snake_case, string coercions, containers, and table.column->delimiter shift
    for (const codeModeOnly of [
      {
        table_name: "test_users",
        column_name: "email",
        split_by: "@",
      },
      {
        tableName: "test_users",
        col: "email",
        splitBy: ", ",
        maxParts: "3",
        trimParts: "yes",
        maxResults: "25",
        skip: "5",
      },
      {
        table: "test_users",
        column: "email",
        delimiter: "@",
        limit: BigInt(10),
      },
      {
        table: "test_users",
        column: "email",
        delimiter: "@",
        trimParts: ["yes"],
        limit: new Set(["7"]),
      },
      {
        table: "test_users.email",
        column: "@",
      },
    ]) {
      expect(
        TextSplitValidationSchema.safeParse(codeModeOnly).success,
        JSON.stringify(codeModeOnly, (_k, v) =>
          typeof v === "bigint" ? `${v.toString()}n` : v,
        ),
      ).toBe(false);
    }

    const aliasParsed = TextSplitCodeModeValidationSchema.parse({
      tableName: "test_users",
      col: "email",
      splitBy: ", ",
      maxParts: "3",
      trimParts: "yes",
      database: "temp",
      maxResults: "25",
      skip: "5",
      where: "id > 0",
    });
    expect(aliasParsed).toEqual({
      table: "temp.test_users",
      column: "email",
      delimiter: ", ",
      schema: "temp",
      maxSplits: 3,
      trim: true,
      limit: 25,
      offset: 5,
      whereClause: "id > 0",
    });

    const snakeParsed = TextSplitCodeModeValidationSchema.parse({
      table_name: "test_users",
      column_name: "email",
      split_by: "",
      max_parts: 4,
      trim_parts: true,
      max_rows: 10,
      where_clause: "id != 0",
    });
    expect(snakeParsed).toEqual({
      table: "test_users",
      column: "email",
      delimiter: "",
      maxSplits: 4,
      trim: true,
      limit: 10,
      whereClause: "id != 0",
    });

    // Empty delimiter via null canonical + empty alias
    const emptyDelimFallback = TextSplitValidationSchema.parse({
      table: "test_users",
      column: "username",
      delimiter: null,
      splitBy: "",
    });
    expect(emptyDelimFallback.delimiter).toBe("");

    // Precedence: canonical wins over aliases; null canonical falls back to alias
    const precedenceParsed = TextSplitValidationSchema.parse({
      table: "test_users",
      column: "email",
      delimiter: "@",
      splitBy: "|",
      trim: false,
      trimParts: true,
      limit: null,
      maxResults: 12,
      offset: null,
      conditions: null,
      whereClause: null,
      schema: null,
      maxSplits: null,
    });
    expect(precedenceParsed).toEqual({
      table: "test_users",
      column: "email",
      delimiter: "@",
      trim: false,
      limit: 12,
    });

    // Code Mode single-element tuple / Set unwrapping + table.column shorthand
    const unwrappedParsed = TextSplitCodeModeValidationSchema.parse({
      table: "test_users.email",
      column: "@",
      trimParts: ["yes"],
      limit: new Set(["7"]),
    });
    expect(unwrappedParsed).toEqual({
      table: "test_users",
      column: "email",
      delimiter: "@",
      trim: true,
      limit: 7,
    });
  });

  it("normalizes Direct MCP and Code Mode concat aliases, columns formats, empty separator, and null fallbacks", () => {
    const defaultsParsed = TextConcatValidationSchema.parse({
      table: "test_users",
      columns: ["username", "email"],
    });
    expect(defaultsParsed).toEqual({
      table: "test_users",
      columns: ["username", "email"],
      separator: "",
      limit: 100,
    });

    const directAliasParsed = TextConcatValidationSchema.parse({
      tbl: "test_users",
      cols: ["username", "email"],
      sep: " | ",
      alias: "main",
      topK: 15,
      skip: 2,
      condition: { id: 1 },
    });
    expect(directAliasParsed).toEqual({
      table: "main.test_users",
      columns: ["username", "email"],
      separator: " | ",
      schema: "main",
      limit: 15,
      offset: 2,
      conditions: [{ column: "id", operator: "=", value: 1 }],
    });

    // Direct MCP treats comma-containing columns literally without CSV/JSON splitting or Set unwrapping
    const literalCommaCol = TextConcatValidationSchema.parse({
      table: "dot.split_tbl",
      columns: "col,comma",
    });
    expect(literalCommaCol.columns).toEqual(["col,comma"]);

    expect(
      TextConcatValidationSchema.safeParse({
        columns: new Set(["test_users.username", "test_users.email"]),
        delim: "-",
      }).success,
    ).toBe(false);
    expect(
      TextConcatValidationSchema.safeParse({
        table: "test_users",
        columns: [],
        cols: '["username","email"]',
      }).success,
    ).toBe(false);

    const aliasParsed = TextConcatCodeModeValidationSchema.parse({
      tbl: "test_users",
      cols: "username, email",
      sep: " | ",
      alias: "main",
      topK: 15,
      skip: 2,
      condition: { id: 1 },
    });
    expect(aliasParsed).toEqual({
      table: "main.test_users",
      columns: ["username", "email"],
      separator: " | ",
      schema: "main",
      limit: 15,
      offset: 2,
      conditions: [{ column: "id", operator: "=", value: 1 }],
    });

    // Single-column alias, Set columns, and dotted column table inference
    const inferredTable = TextConcatCodeModeValidationSchema.parse({
      columns: new Set(["test_users.username", "test_users.email"]),
      delim: "-",
    });
    expect(inferredTable).toEqual({
      table: "test_users",
      columns: ["test_users.username", "test_users.email"],
      separator: "-",
      limit: 100,
    });

    const singleCol = TextConcatValidationSchema.parse({
      name: "test_users",
      col: "username",
      delimiter: ",",
    });
    expect(singleCol.columns).toEqual(["username"]);
    expect(singleCol.separator).toBe(",");

    // Empty separator alias fallback & null optional field stripping
    const nullFallback = TextConcatCodeModeValidationSchema.parse({
      table: "test_users",
      columns: [],
      cols: '["username","email"]',
      separator: null,
      sep: "",
      limit: null,
      maxRows: 8,
      offset: null,
      schema: null,
      conditions: null,
      whereClause: null,
    });
    expect(nullFallback).toEqual({
      table: "test_users",
      columns: ["username", "email"],
      separator: "",
      limit: 8,
    });
  });

  it("preserves empty explicit schema and where aliases so handler validation rejects them", () => {
    const emptySchemaSplitDirect = preprocessSplitDirectParams({
      table: "test_users",
      column: "email",
      delimiter: "@",
      database: "",
    });
    expect(
      isRecord(emptySchemaSplitDirect) && emptySchemaSplitDirect["schema"],
    ).toBe("");

    const emptySchemaConcatDirect = preprocessConcatDirectParams({
      table: "test_users",
      columns: ["username"],
      database: "",
    });
    expect(
      isRecord(emptySchemaConcatDirect) && emptySchemaConcatDirect["schema"],
    ).toBe("");

    const emptySchemaSplit = preprocessSplitToolInput({
      table: "test_users",
      column: "email",
      delimiter: "@",
      database: "",
    });
    expect(isRecord(emptySchemaSplit) && emptySchemaSplit["schema"]).toBe("");

    const blankWhereSplit = TextSplitValidationSchema.safeParse({
      table: "test_users",
      column: "email",
      delimiter: "@",
      whereClause: null,
      where: "   ",
    });
    expect(blankWhereSplit.success).toBe(false);

    const blankWhereConcat = TextConcatValidationSchema.safeParse({
      table: "test_users",
      columns: ["username"],
      where: "",
    });
    expect(blankWhereConcat.success).toBe(false);
  });

  it("is idempotent under double preprocessing across split and concat inputs", () => {
    const splitRaw = {
      tableName: "test_users",
      col: "email",
      splitBy: "",
      trimParts: "yes",
      maxParts: "5",
      database: "temp",
      where: "id > 0",
      maxResults: 20,
      skip: 2,
    };
    const splitOnce = preprocessSplitToolInput(splitRaw);
    const splitTwice = preprocessSplitToolInput(splitOnce);
    expect(splitTwice).toEqual(splitOnce);
    expect(TextSplitPostPreprocessSchema.parse(splitOnce)).toEqual(
      TextSplitPostPreprocessSchema.parse(splitTwice),
    );

    const splitEmptySchemaOnce = preprocessSplitToolInput({
      schema: "",
      table: "test_users",
      column: "email",
      delimiter: "@",
    });
    expect(preprocessSplitToolInput(splitEmptySchemaOnce)).toEqual(
      splitEmptySchemaOnce,
    );

    const concatRaw = {
      table: "test_users.username, test_users.email",
      sep: " | ",
      database: "main",
      maxResults: 10,
      skip: 1,
      condition: { id: 1 },
    };
    const concatOnce = preprocessConcatToolInput(concatRaw);
    const concatTwice = preprocessConcatToolInput(concatOnce);
    expect(concatTwice).toEqual(concatOnce);
    expect(TextConcatPostPreprocessSchema.parse(concatOnce)).toEqual(
      TextConcatPostPreprocessSchema.parse(concatTwice),
    );
  });

  it("rejects non-plain objects, unknown keys, missing required fields, and out-of-range bounds", () => {
    for (const nonPlain of [
      new Date(),
      /abc/i,
      new Uint8Array([1, 2]),
      new ArrayBuffer(4),
      {
        table: "test_users",
        column: "email",
        delimiter: "@",
        conditions: [{ column: "id", operator: "=", value: new Date() }],
      },
      {
        table: "test_users",
        columns: ["username"],
        where: new RegExp("x"),
      },
    ]) {
      expect(preprocessSplitToolInput(nonPlain)).toBe(
        INVALID_SPLIT_CONCAT_INPUT,
      );
      expect(preprocessConcatToolInput(nonPlain)).toBe(
        INVALID_SPLIT_CONCAT_INPUT,
      );
      const directSplitRes = TextSplitValidationSchema.safeParse(nonPlain);
      expect(directSplitRes.success).toBe(false);
      if (!directSplitRes.success) {
        expect(directSplitRes.error.message).not.toMatch(/received symbol/i);
      }
      const directConcatRes = TextConcatValidationSchema.safeParse(nonPlain);
      expect(directConcatRes.success).toBe(false);
      if (!directConcatRes.success) {
        expect(directConcatRes.error.message).not.toMatch(/received symbol/i);
      }
      const cmSplitRes = TextSplitCodeModeValidationSchema.safeParse(nonPlain);
      expect(cmSplitRes.success).toBe(false);
      if (!cmSplitRes.success) {
        expect(cmSplitRes.error.message).not.toMatch(/received symbol/i);
      }
      const cmConcatRes =
        TextConcatCodeModeValidationSchema.safeParse(nonPlain);
      expect(cmConcatRes.success).toBe(false);
      if (!cmConcatRes.success) {
        expect(cmConcatRes.error.message).not.toMatch(/received symbol/i);
      }
    }

    // Registration schemas enforce .strict()
    expect(
      TextSplitSchema.safeParse({
        table: "test_users",
        column: "email",
        delimiter: "@",
        unknownProp: true,
      }).success,
    ).toBe(false);
    expect(
      TextConcatSchema.safeParse({
        table: "test_users",
        columns: ["username"],
        unknownProp: true,
      }).success,
    ).toBe(false);

    // PostPreprocess schemas enforce .strict()
    expect(
      TextSplitValidationSchema.safeParse({
        table: "test_users",
        column: "email",
        delimiter: "@",
        unknownProp: true,
      }).success,
    ).toBe(false);
    expect(
      TextConcatValidationSchema.safeParse({
        table: "test_users",
        columns: ["username"],
        unknownProp: true,
      }).success,
    ).toBe(false);

    // Invalid required fields, nulls, and out-of-range bounds
    for (const badSplit of [
      {},
      { table: "  ", column: "email", delimiter: "@" },
      { table: "test_users", column: " ", delimiter: "@" },
      { table: "test_users", column: "email", delimiter: null },
      { table: "test_users", column: "email", delimiter: "x".repeat(1001) },
      { table: "test_users", column: "email", delimiter: "@", limit: 0 },
      { table: "test_users", column: "email", delimiter: "@", limit: 10001 },
      { table: "test_users", column: "email", delimiter: "@", offset: -1 },
      { table: "test_users", column: "email", delimiter: "@", maxSplits: 0 },
      { table: "test_users", column: "email", delimiter: "@", maxSplits: 1001 },
      { table: "test_users", column: "email", delimiter: "@", conditions: [] },
    ]) {
      expect(
        TextSplitValidationSchema.safeParse(badSplit).success,
        JSON.stringify(badSplit),
      ).toBe(false);
    }

    for (const badConcat of [
      {},
      { table: "  ", columns: ["username"] },
      { table: "test_users", columns: [] },
      { table: "test_users", columns: ["  "] },
      { table: "test_users", columns: null },
      {
        table: "test_users",
        columns: Array.from({ length: 101 }, (_, i) => `c${String(i)}`),
      },
      { table: "test_users", columns: ["username"], separator: "x".repeat(1001) },
      { table: "test_users", columns: ["username"], limit: 0 },
      { table: "test_users", columns: ["username"], limit: 10001 },
      { table: "test_users", columns: ["username"], offset: -1 },
      { table: "test_users", columns: ["username"], conditions: [] },
    ]) {
      expect(
        TextConcatValidationSchema.safeParse(badConcat).success,
        JSON.stringify(badConcat),
      ).toBe(false);
    }

    // Registration schemas must forward domain boundaries to handler validation
    for (const splitBoundary of [
      { table: "test_users", column: "email", delimiter: "@", limit: 0 },
      { table: "test_users", column: "email", delimiter: "@", limit: 10001 },
      { table: "test_users", column: "email", delimiter: "@", limit: 1.5 },
      { table: "test_users", column: "email", delimiter: "@", offset: -1 },
      { table: "test_users", column: "email", delimiter: "@", maxSplits: 0 },
      { table: "test_users", column: "email", delimiter: "@", maxSplits: 1001 },
      { table: "test_users", column: "email", delimiter: "@", conditions: [] },
      {
        table: "test_users",
        column: "email",
        delimiter: "@",
        conditions: [{ column: "id", operator: "BOGUS", value: 1 }],
      },
    ]) {
      expect(TextSplitSchema.safeParse(splitBoundary).success).toBe(true);
    }
    for (const concatBoundary of [
      { table: "test_users", columns: ["username"], limit: 0 },
      { table: "test_users", columns: ["username"], limit: 10001 },
      { table: "test_users", columns: ["username"], limit: 1.5 },
      { table: "test_users", columns: ["username"], offset: -1 },
      { table: "test_users", columns: ["username"], conditions: [] },
      {
        table: "test_users",
        columns: ["username"],
        conditions: [{ column: "id", operator: "BOGUS", value: 1 }],
      },
    ]) {
      expect(TextConcatSchema.safeParse(concatBoundary).success).toBe(true);
    }
  });
});
