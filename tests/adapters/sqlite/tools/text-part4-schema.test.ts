/**
 * Schema & Preprocessing Unit Tests for `sqlite_text_case` and `sqlite_text_substring`
 *
 * Audits `TextCaseSchema`, `TextSubstringSchema`, `TextCaseValidationSchema`,
 * `TextSubstringValidationSchema`, and `preprocessCaseToolInput` /
 * `preprocessSubstringToolInput` invariants.
 */

import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  TextCasePostPreprocessSchema,
  TextCaseSchema,
  TextCaseValidationSchema,
  TextSubstringPostPreprocessSchema,
  TextSubstringSchema,
  TextSubstringValidationSchema,
} from "../../../../src/adapters/sqlite/schemas/text/formatting.js";
import {
  INVALID_CASE_SUBSTRING_INPUT,
  preprocessCaseToolInput,
  preprocessSubstringToolInput,
} from "../../../../src/adapters/sqlite/schemas/text/case-substring-preprocess.js";
import { getTextTools } from "../../../../src/adapters/sqlite/tools/text/index.js";
import { isRecord } from "../../../../src/utils/type-guards.js";
import { createTestAdapter } from "../../../utils/test-adapter.js";

function toJsonSchemaRecord(schema: z.ZodType): Record<string, unknown> {
  const converted = z.toJSONSchema(schema);
  if (!isRecord(converted)) {
    throw new Error("Expected z.toJSONSchema() to return an object");
  }
  return converted;
}

const COMMON_REGISTRATION_KEYS = [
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
] as const;

describe("Text Part 4 Registration & Validation Schemas", () => {
  it("exports strict non-clobbering input JSON schemas for TextCaseSchema and TextSubstringSchema", () => {
    const caseJson = toJsonSchemaRecord(TextCaseSchema);
    const subJson = toJsonSchemaRecord(TextSubstringSchema);

    for (const [label, json] of [
      ["TextCaseSchema", caseJson],
      ["TextSubstringSchema", subJson],
    ] as const) {
      expect(json["type"], label).toBe("object");
      expect(json["additionalProperties"], label).toBe(false);
      const required = json["required"];
      expect(
        required === undefined ||
          (Array.isArray(required) && required.length === 0),
        `${label}.required should be empty/absent`,
      ).toBe(true);

      const props = json["properties"];
      expect(isRecord(props), `${label}.properties`).toBe(true);
      if (isRecord(props)) {
        for (const [propName, propSchema] of Object.entries(props)) {
          expect(isRecord(propSchema), `${label}.${propName}`).toBe(true);
          if (isRecord(propSchema)) {
            expect(
              typeof propSchema["description"] === "string" &&
                propSchema["description"].trim().length > 0,
              `${label}.${propName} missing description`,
            ).toBe(true);
          }
        }
        const limitProp = props["limit"];
        expect(isRecord(limitProp)).toBe(true);
        if (isRecord(limitProp)) {
          expect(
            limitProp["default"],
            `${label}.limit should not set JSON Schema default`,
          ).toBeUndefined();
        }
      }
    }

    const caseProps = caseJson["properties"];
    expect(isRecord(caseProps)).toBe(true);
    if (isRecord(caseProps)) {
      for (const key of [
        ...COMMON_REGISTRATION_KEYS,
        "mode",
        "caseMode",
        "case",
        "type",
        "operation",
        "action",
        "format",
        "to",
        "direction",
      ]) {
        expect(caseProps[key], `TextCaseSchema.${key}`).toBeDefined();
      }
      expect(caseProps["start"]).toBeUndefined();
      expect(caseProps["length"]).toBeUndefined();
      expect(caseProps["delimiter"]).toBeUndefined();
    }

    const subProps = subJson["properties"];
    expect(isRecord(subProps)).toBe(true);
    if (isRecord(subProps)) {
      for (const key of [
        ...COMMON_REGISTRATION_KEYS,
        "start",
        "startIndex",
        "startPos",
        "position",
        "pos",
        "from",
        "index",
        "length",
        "len",
        "count",
        "size",
        "numChars",
      ]) {
        expect(subProps[key], `TextSubstringSchema.${key}`).toBeDefined();
      }
      expect(subProps["mode"]).toBeUndefined();
      expect(subProps["delimiter"]).toBeUndefined();
    }
  });

  it("registers TextCaseSchema and TextSubstringSchema on getTextTools", () => {
    const adapter = createTestAdapter();
    const tools = getTextTools(adapter);
    const caseTool = tools.find((t) => t.name === "sqlite_text_case");
    const subTool = tools.find((t) => t.name === "sqlite_text_substring");

    expect(caseTool?.inputSchema).toBe(TextCaseSchema);
    expect(subTool?.inputSchema).toBe(TextSubstringSchema);
  });

  it("normalizes aliases, null fallbacks, precedence, and schema context for TextCaseValidationSchema", () => {
    const defaultsParsed = TextCaseValidationSchema.parse({
      table: "test_users",
      column: "username",
      mode: "upper",
    });
    expect(defaultsParsed).toEqual({
      table: "test_users",
      column: "username",
      mode: "upper",
      limit: 100,
    });

    const camelAliasParsed = TextCaseValidationSchema.parse({
      tableName: "test_users",
      columnName: "username",
      caseMode: "upper",
      database: "temp",
      maxResults: 5,
      skip: 2,
      condition: [{ column: "id", operator: ">", value: 0 }],
      where: "id < 10",
    });
    expect(camelAliasParsed).toEqual({
      table: "temp.test_users",
      schema: "temp",
      column: "username",
      mode: "upper",
      limit: 5,
      offset: 2,
      conditions: [{ column: "id", operator: ">", value: 0 }],
      whereClause: "id < 10",
    });
    for (const removed of [
      "tableName",
      "columnName",
      "caseMode",
      "database",
      "maxResults",
      "skip",
      "condition",
      "where",
    ]) {
      expect(removed in camelAliasParsed).toBe(false);
    }

    const snakeParsed = TextCaseValidationSchema.parse({
      table_name: "test_orders",
      column_name: "status",
      case_mode: "lower",
      where_clause: "quantity > 1",
      max_results: 4,
      skip: 1,
    });
    expect(snakeParsed).toEqual({
      table: "test_orders",
      column: "status",
      mode: "lower",
      whereClause: "quantity > 1",
      limit: 4,
      offset: 1,
    });

    const nullFallback = TextCaseValidationSchema.parse({
      table: "test_users",
      column: "username",
      mode: "",
      caseMode: "lower",
      limit: null,
      maxRows: 3,
      offset: null,
      skip: 1,
      schema: null,
      conditions: null,
      filter: { status: "active" },
    });
    expect(nullFallback).toEqual({
      table: "test_users",
      column: "username",
      mode: "lower",
      limit: 3,
      offset: 1,
      conditions: [{ column: "status", operator: "=", value: "active" }],
    });

    const precedenceParsed = TextCaseValidationSchema.parse({
      table: "test_users",
      tableName: "ignored_table",
      column: "username",
      columnName: "ignored_col",
      mode: "upper",
      caseMode: "lower",
      limit: 2,
      maxResults: 99,
      whereClause: "id = 1",
      where: "id = 2",
    });
    expect(precedenceParsed).toEqual({
      table: "test_users",
      column: "username",
      mode: "upper",
      limit: 2,
      whereClause: "id = 1",
    });

    // Idempotent under double preprocessing (including explicit schema)
    const first = TextCaseValidationSchema.parse({
      schema: "temp",
      table: "my_tbl",
      column: "name",
      mode: "upper",
      maxResults: 10,
    });
    const second = TextCaseValidationSchema.parse(first);
    expect(second).toEqual(first);
    expect(TextCasePostPreprocessSchema.parse(first)).toEqual(first);
  });

  it("normalizes aliases, boundaries, and precedence for TextSubstringValidationSchema", () => {
    const defaultsParsed = TextSubstringValidationSchema.parse({
      table: "test_users",
      column: "email",
      start: 0,
    });
    expect(defaultsParsed).toEqual({
      table: "test_users",
      column: "email",
      start: 0,
      limit: 100,
    });
    expect(defaultsParsed.length).toBeUndefined();

    const aliasParsed = TextSubstringValidationSchema.parse({
      tbl: "test_users",
      field: "email",
      startIndex: "-5",
      numChars: "4",
      topK: 3,
      skip: 1,
      db: "temp",
      where: "id > 0",
    });
    expect(aliasParsed).toEqual({
      table: "temp.test_users",
      schema: "temp",
      column: "email",
      start: -5,
      length: 4,
      limit: 3,
      offset: 1,
      whereClause: "id > 0",
    });
    for (const removed of [
      "tbl",
      "field",
      "startIndex",
      "numChars",
      "topK",
      "skip",
      "db",
      "where",
    ]) {
      expect(removed in aliasParsed).toBe(false);
    }

    const snakeParsed = TextSubstringValidationSchema.parse({
      table_name: "test_users",
      column_name: "username",
      start_index: 2,
      len: 0,
      max_rows: 5,
      where_clause: "id < 10",
    });
    expect(snakeParsed).toEqual({
      table: "test_users",
      column: "username",
      start: 2,
      length: 0,
      limit: 5,
      whereClause: "id < 10",
    });

    // Ensure `offset` / `skip` never aliases `start`
    expect(
      TextSubstringValidationSchema.safeParse({
        table: "test_users",
        column: "username",
        offset: 2,
      }).success,
    ).toBe(false);

    const negLengthParsed = TextSubstringValidationSchema.parse({
      table: "test_users",
      column: "username",
      start: 6,
      length: -2,
    });
    expect(negLengthParsed.length).toBe(-2);

    const first = TextSubstringValidationSchema.parse({
      schema: "temp",
      table: "my_tbl",
      column: "name",
      startPos: 1,
      size: 5,
    });
    const second = TextSubstringValidationSchema.parse(first);
    expect(second).toEqual(first);
    expect(TextSubstringPostPreprocessSchema.parse(first)).toEqual(first);
  });

  it("prevents false table.column shifting when explicit schema is provided and rejects invalid inputs", () => {
    // Explicit schema + missing mode / start must fail validation rather than shifting column
    expect(
      TextCaseValidationSchema.safeParse({
        schema: "aux_db",
        table: "users",
        column: "upper",
      }).success,
    ).toBe(false);
    expect(
      TextSubstringValidationSchema.safeParse({
        schema: "aux_db",
        table: "users",
        column: "2",
      }).success,
    ).toBe(false);

    // Non-plain objects rejected
    const nonPlainInputs: unknown[] = [
      { table: new Date(), column: "username", mode: "upper" },
      { table: "test_users", column: /abc/, mode: "upper" },
      {
        table: "test_users",
        column: "username",
        mode: "upper",
        conditions: [{ column: "id", operator: "=", value: new Uint8Array([1]) }],
      },
      {
        table: "test_users",
        column: "username",
        mode: "upper",
        conditions: [{ column: "id", operator: "=", value: new ArrayBuffer(4) }],
      },
    ];
    for (const bad of nonPlainInputs) {
      expect(preprocessCaseToolInput(bad)).toBe(INVALID_CASE_SUBSTRING_INPUT);
      expect(preprocessSubstringToolInput(bad)).toBe(
        INVALID_CASE_SUBSTRING_INPUT,
      );
      expect(TextCaseValidationSchema.safeParse(bad).success).toBe(false);
      expect(TextSubstringValidationSchema.safeParse(bad).success).toBe(false);
    }

    // Strict rejection on registration and validation schemas (unknown & cross-tool keys)
    expect(
      TextCaseSchema.safeParse({
        table: "test_users",
        column: "username",
        mode: "upper",
        start: 1,
      }).success,
    ).toBe(false);
    expect(
      TextSubstringSchema.safeParse({
        table: "test_users",
        column: "username",
        start: 1,
        mode: "upper",
      }).success,
    ).toBe(false);
    expect(
      TextCaseValidationSchema.safeParse({
        table: "test_users",
        column: "username",
        mode: "upper",
        unknownKey: "nope",
      }).success,
    ).toBe(false);
    expect(
      TextSubstringValidationSchema.safeParse({
        table: "test_users",
        column: "username",
        start: 1,
        unknownKey: "nope",
      }).success,
    ).toBe(false);

    // Invalid bounds / blank strings / empty conditions
    const badCases: unknown[] = [
      {},
      { table: "   ", column: "username", mode: "upper" },
      { table: "test_users", column: " ", mode: "upper" },
      { table: "test_users", column: "username", mode: "upper", whereClause: "   " },
      { table: "test_users", column: "username", mode: "upper", conditions: [] },
      { table: "test_users", column: "username", mode: "upper", limit: 0 },
      { table: "test_users", column: "username", mode: "upper", limit: 10001 },
      { table: "test_users", column: "username", mode: "upper", offset: -1 },
    ];
    for (const bad of badCases) {
      expect(TextCaseValidationSchema.safeParse(bad).success).toBe(false);
    }

    const badSubstrings: unknown[] = [
      {},
      { table: "test_users", column: "username" },
      { table: "test_users", column: "username", start: "abc" },
      { table: "test_users", column: "username", start: 1.5 },
      {
        table: "test_users",
        column: "username",
        start: Number.MAX_SAFE_INTEGER + 1,
      },
      { table: "test_users", column: "username", start: 1, length: "abc" },
      { table: "test_users", column: "username", start: 1, length: 2.5 },
      { table: "   ", column: "username", start: 1 },
      { table: "test_users", column: " ", start: 1 },
      { table: "test_users", column: "username", start: 1, whereClause: "   " },
      { table: "test_users", column: "username", start: 1, conditions: [] },
      { table: "test_users", column: "username", start: 1, limit: 0 },
      { table: "test_users", column: "username", start: 1, limit: 10001 },
      { table: "test_users", column: "username", start: 1, offset: -1 },
    ];
    for (const bad of badSubstrings) {
      expect(TextSubstringValidationSchema.safeParse(bad).success).toBe(false);
    }
  });
});
