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
  TextCaseCodeModeValidationSchema,
  TextCaseDirectPostPreprocessSchema,
  TextCasePostPreprocessSchema,
  TextCaseSchema,
  TextCaseValidationSchema,
  TextSubstringCodeModeValidationSchema,
  TextSubstringDirectPostPreprocessSchema,
  TextSubstringPostPreprocessSchema,
  TextSubstringSchema,
  TextSubstringValidationSchema,
} from "../../../../src/adapters/sqlite/schemas/text/formatting.js";
import {
  INVALID_CASE_SUBSTRING_INPUT,
  preprocessCaseDirectParams,
  preprocessSubstringDirectParams,
} from "../../../../src/adapters/sqlite/schemas/text/case-substring-direct-preprocess.js";
import {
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
  "table_name",
  "name",
  "tbl",
  "column",
  "columnName",
  "column_name",
  "col",
  "field",
  "columns",
  "columnNames",
  "column_names",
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
  "where_clause",
  "where",
  "limit",
  "maxResults",
  "max_results",
  "maxRows",
  "max_rows",
  "topK",
  "top_k",
  "offset",
  "skip",
] as const;

describe("Text Part 4 Registration & Validation Schemas", () => {
  it("exports strict non-clobbering input JSON schemas for TextCaseSchema and TextSubstringSchema", () => {
    const caseJson = toJsonSchemaRecord(TextCaseSchema);
    const subJson = toJsonSchemaRecord(TextSubstringSchema);
    const caseInputJson = z.toJSONSchema(TextCaseSchema, { io: "input" });
    const subInputJson = z.toJSONSchema(TextSubstringSchema, { io: "input" });
    expect(isRecord(caseInputJson) && isRecord(subInputJson)).toBe(true);

    for (const [label, json] of [
      ["TextCaseSchema", caseJson],
      ["TextSubstringSchema", subJson],
      ...(isRecord(caseInputJson)
        ? ([["TextCaseSchema(input)", caseInputJson]] as const)
        : []),
      ...(isRecord(subInputJson)
        ? ([["TextSubstringSchema(input)", subInputJson]] as const)
        : []),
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
            expect(
              propSchema["default"],
              `${label}.${propName} should not set JSON Schema default`,
            ).toBeUndefined();
          }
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
        "case_mode",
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
        "start_index",
        "startPos",
        "start_pos",
        "position",
        "pos",
        "from",
        "index",
        "length",
        "len",
        "count",
        "size",
        "numChars",
        "num_chars",
      ]) {
        expect(subProps[key], `TextSubstringSchema.${key}`).toBeDefined();
      }
      expect(subProps["mode"]).toBeUndefined();
      expect(subProps["delimiter"]).toBeUndefined();
    }

    // Registration schemas must forward boundary/domain-invalid numbers, conditions variants,
    // and snake_case aliases to the handler rather than rejecting with raw MCP -32602 frames.
    for (const regCaseInput of [
      { table_name: "users", column_name: "name", case_mode: "upper" },
      { table: "users", column: "name", mode: "upper", limit: 0 },
      { table: "users", column: "name", mode: "upper", limit: 10001 },
      { table: "users", column: "name", mode: "upper", limit: 1.5 },
      { table: "users", column: "name", mode: "upper", offset: -1 },
      { table: "users", column: "name", mode: "upper", offset: 1.5 },
      { table: "users", column: "name", mode: "upper", conditions: [] },
      { table: "users", column: "name", mode: "upper", conditions: "" },
      { table: "users", column: "name", mode: "upper", conditions: "id = 1" },
      { table: "users", column: "name", mode: "upper", conditions: { id: 1 } },
      {
        table: "users",
        column: "name",
        mode: "upper",
        conditions: [{ column: "id", operator: "INVALID", value: 1 }],
      },
      {
        table: "users",
        column: "name",
        mode: "upper",
        conditions: [{ column: "", operator: "=", value: 1 }],
      },
    ]) {
      expect(
        TextCaseSchema.safeParse(regCaseInput).success,
        `TextCaseSchema ${JSON.stringify(regCaseInput)}`,
      ).toBe(true);
    }

    for (const regSubInput of [
      {
        table_name: "users",
        column_name: "name",
        start_index: 1,
        num_chars: 3,
      },
      { table: "users", column: "name", start: 1.5 },
      { table: "users", column: "name", start: Number.MAX_SAFE_INTEGER + 1 },
      { table: "users", column: "name", start: Number.MIN_SAFE_INTEGER - 1 },
      { table: "users", column: "name", start: 1, length: 2.5 },
      {
        table: "users",
        column: "name",
        start: 1,
        length: Number.MAX_SAFE_INTEGER + 1,
      },
      { table: "users", column: "name", start: 1, limit: 0 },
      { table: "users", column: "name", start: 1, limit: 10001 },
      { table: "users", column: "name", start: 1, offset: -1 },
      { table: "users", column: "name", start: 1, conditions: [] },
      { table: "users", column: "name", start: 1, conditions: "id = 1" },
      { table: "users", column: "name", start: 1, conditions: { id: 1 } },
      {
        table: "users",
        column: "name",
        start: 1,
        conditions: [{ column: "id", operator: "INVALID", value: 1 }],
      },
    ]) {
      expect(
        TextSubstringSchema.safeParse(regSubInput).success,
        `TextSubstringSchema ${JSON.stringify(regSubInput)}`,
      ).toBe(true);
    }

    // Registration schemas reject stringified numbers and Set/Map containers at Direct MCP boundary
    expect(
      TextCaseSchema.safeParse({
        table: "test_users",
        column: "username",
        mode: "upper",
        limit: "5",
      }).success,
    ).toBe(false);
    expect(
      TextCaseSchema.safeParse({
        table: "test_users",
        column: "username",
        mode: "upper",
        conditions: new Set([{ column: "id", operator: "=", value: 1 }]),
      }).success,
    ).toBe(false);
    expect(
      TextSubstringSchema.safeParse({
        table: "test_users",
        column: "username",
        start: "1",
      }).success,
    ).toBe(false);
    expect(
      TextSubstringSchema.safeParse({
        table: "test_users",
        column: "username",
        start: 1,
        conditions: new Set([{ column: "id", operator: "=", value: 1 }]),
      }).success,
    ).toBe(false);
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
      mode: null,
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

    // Blank canonical string overrides must NOT fall back to aliases in Direct MCP
    for (const blankMode of ["", "   "] as const) {
      const preservedBlankMode = TextCaseValidationSchema.parse({
        table: "test_users",
        column: "username",
        mode: blankMode,
        caseMode: "lower",
      });
      expect(preservedBlankMode.mode).toBe(blankMode);
    }
    for (const badBlankOverride of [
      { table: "", tableName: "test_users", column: "username", mode: "upper" },
      { table: "   ", tbl: "test_users", column: "username", mode: "upper" },
      { table: "test_users", column: "", col: "username", mode: "upper" },
      { table: "test_users", column: "   ", columnName: "username", mode: "upper" },
      {
        table: "test_users",
        column: "username",
        mode: "upper",
        whereClause: "   ",
        where: "id = 1",
      },
      {
        table: "test_users",
        column: "username",
        mode: "upper",
        conditions: "   ",
        filter: { id: 1 },
      },
    ]) {
      expect(
        TextCaseValidationSchema.safeParse(badBlankOverride).success,
        JSON.stringify(badBlankOverride),
      ).toBe(false);
    }
    const blankCaseSchema = TextCaseValidationSchema.parse({
      table: "test_users",
      column: "username",
      mode: "upper",
      schema: "",
      db: "main",
    });
    expect(blankCaseSchema.schema).toBe("");
    expect(blankCaseSchema.table).toBe("test_users");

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
    expect(TextCaseDirectPostPreprocessSchema.parse(first)).toEqual(first);
    expect(TextCasePostPreprocessSchema.parse(first)).toEqual(first);

    // Direct MCP supports omitted-table dotted column; rejects Code Mode tuples, containers, coercions, and table.column->mode shifts
    const directOmittedCase = TextCaseValidationSchema.parse({
      column: "test_users.username",
      mode: "upper",
    });
    expect(directOmittedCase.table).toBe("test_users");
    expect(directOmittedCase.column).toBe("username");

    for (const codeModeOnly of [
      { table: "test_users", column: "username", mode: "upper", limit: "5" },
      { table: "test_users", column: "username", mode: "upper", offset: BigInt(1) },
      { table: ["test_users", "username", "upper"] },
      ["test_users", "username", "upper"],
      new Map([
        ["table", "test_users"],
        ["column", "username"],
        ["mode", "upper"],
      ]),
      {
        table: "test_users",
        column: "username",
        mode: "upper",
        conditions: new Set([{ column: "id", operator: "=", value: 1 }]),
      },
      { table: "test_users.username", column: "upper" },
    ]) {
      expect(TextCaseValidationSchema.safeParse(codeModeOnly).success).toBe(
        false,
      );
    }

    const cmCaseTuple = TextCaseCodeModeValidationSchema.parse({
      table: ["test_users", "username", "upper", new Map([["id", 1]]), "5", "1"],
    });
    expect(cmCaseTuple).toEqual({
      table: "test_users",
      column: "username",
      mode: "upper",
      conditions: [{ column: "id", operator: "=", value: 1 }],
      limit: 5,
      offset: 1,
    });

    const cmCaseDottedShift = TextCaseCodeModeValidationSchema.parse({
      table: "test_users.username",
      column: "upper",
    });
    expect(cmCaseDottedShift).toEqual({
      table: "test_users",
      column: "username",
      mode: "upper",
      limit: 100,
    });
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
      startIndex: -5,
      numChars: 4,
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

    // Blank canonical string overrides must NOT fall back to aliases in Direct MCP
    for (const badBlankSub of [
      { table: "", tableName: "test_users", column: "username", start: 1 },
      { table: "   ", tbl: "test_users", column: "username", start: 1 },
      { table: "test_users", column: "", col: "username", start: 1 },
      { table: "test_users", column: "   ", field: "username", start: 1 },
      {
        table: "test_users",
        column: "username",
        start: 1,
        whereClause: "   ",
        where: "id = 1",
      },
      {
        table: "test_users",
        column: "username",
        start: 1,
        conditions: "   ",
        filter: { id: 1 },
      },
    ]) {
      expect(
        TextSubstringValidationSchema.safeParse(badBlankSub).success,
        JSON.stringify(badBlankSub),
      ).toBe(false);
    }
    const blankSubSchema = TextSubstringValidationSchema.parse({
      table: "test_users",
      column: "username",
      start: 1,
      schema: "   ",
      db: "main",
    });
    expect(blankSubSchema.schema).toBe("   ");
    expect(blankSubSchema.table).toBe("test_users");

    const first = TextSubstringValidationSchema.parse({
      schema: "temp",
      table: "my_tbl",
      column: "name",
      startPos: 1,
      size: 5,
    });
    const second = TextSubstringValidationSchema.parse(first);
    expect(second).toEqual(first);
    expect(TextSubstringDirectPostPreprocessSchema.parse(first)).toEqual(first);
    expect(TextSubstringPostPreprocessSchema.parse(first)).toEqual(first);

    // Direct MCP supports omitted-table dotted column; rejects Code Mode coercions, tuples, containers, and table.column->start shifts
    const directOmittedSub = TextSubstringValidationSchema.parse({
      column: "test_users.email",
      start: 1,
      length: 4,
    });
    expect(directOmittedSub.table).toBe("test_users");
    expect(directOmittedSub.column).toBe("email");

    for (const codeModeSubOnly of [
      { table: "test_users", column: "email", startIndex: "-5", numChars: "4" },
      { table: "test_users", column: "email", start: BigInt(1) },
      { table: ["test_users", "email", 1, 4] },
      ["test_users", "email", 1, 4],
      {
        table: "test_users",
        column: "email",
        start: 1,
        conditions: new Set([{ column: "id", operator: "=", value: 1 }]),
      },
      { table: "test_users.email", column: "2" },
    ]) {
      expect(
        TextSubstringValidationSchema.safeParse(codeModeSubOnly).success,
      ).toBe(false);
    }

    const cmSubParsed = TextSubstringCodeModeValidationSchema.parse({
      tbl: "test_users",
      field: "email",
      startIndex: "-5",
      numChars: "4",
      topK: "3",
      skip: "1",
      db: "temp",
      where: "id > 0",
    });
    expect(cmSubParsed).toEqual({
      table: "temp.test_users",
      schema: "temp",
      column: "email",
      start: -5,
      length: 4,
      limit: 3,
      offset: 1,
      whereClause: "id > 0",
    });

    const cmSubDottedShift = TextSubstringCodeModeValidationSchema.parse({
      table: "test_users.email",
      column: "2",
    });
    expect(cmSubDottedShift).toEqual({
      table: "test_users",
      column: "email",
      start: 2,
      limit: 100,
    });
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
      expect(preprocessCaseDirectParams(bad)).toBe(
        INVALID_CASE_SUBSTRING_INPUT,
      );
      expect(preprocessSubstringDirectParams(bad)).toBe(
        INVALID_CASE_SUBSTRING_INPUT,
      );
      expect(preprocessCaseToolInput(bad)).toBe(INVALID_CASE_SUBSTRING_INPUT);
      expect(preprocessSubstringToolInput(bad)).toBe(
        INVALID_CASE_SUBSTRING_INPUT,
      );
      expect(TextCaseValidationSchema.safeParse(bad).success).toBe(false);
      expect(TextCaseCodeModeValidationSchema.safeParse(bad).success).toBe(
        false,
      );
      expect(TextSubstringValidationSchema.safeParse(bad).success).toBe(false);
      expect(TextSubstringCodeModeValidationSchema.safeParse(bad).success).toBe(
        false,
      );
    }

    // Own __proto__ and Symbols rejected cleanly
    const protoPayload = Object.defineProperty(
      { table: "t", column: "c", mode: "upper" },
      "__proto__",
      { value: { admin: true }, enumerable: true, configurable: true },
    );
    expect(preprocessCaseDirectParams(protoPayload)).toBe(
      INVALID_CASE_SUBSTRING_INPUT,
    );
    expect(preprocessCaseToolInput(protoPayload)).toBe(
      INVALID_CASE_SUBSTRING_INPUT,
    );
    expect(
      preprocessSubstringDirectParams({
        table: "t",
        column: "c",
        start: 1,
        sym: Symbol("x"),
      }),
    ).toBe(INVALID_CASE_SUBSTRING_INPUT);
    expect(
      preprocessSubstringToolInput({
        table: "t",
        column: "c",
        start: 1,
        sym: Symbol("x"),
      }),
    ).toBe(INVALID_CASE_SUBSTRING_INPUT);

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
      {
        table: "test_users",
        column: "username",
        mode: "upper",
        conditions: null,
        where: "   ",
      },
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

  it("emits human-readable validation errors instead of leaking sentinel symbols on dirty inputs", () => {
    const universalDirtyInputs: unknown[] = [
      new Date(),
      new Error("boom"),
      new URL("https://example.com"),
      Symbol("bad"),
      null,
      undefined,
      { table: "test_users", column: Symbol("bad"), mode: "upper", start: 1 },
      { table: "test_users", column: "username", mode: "upper", start: 1, [Symbol("k")]: 1 },
      Object.defineProperty(
        { table: "test_users", column: "username", mode: "upper", start: 1 },
        "prototype",
        { value: { polluted: true }, enumerable: true, configurable: true },
      ),
    ];
    const cyclicDirty: Record<string, unknown> = {
      table: "test_users",
      column: "username",
      mode: "upper",
      start: 1,
    };
    cyclicDirty["conditions"] = cyclicDirty;
    universalDirtyInputs.push(cyclicDirty);
    const directOnlyDirtyInputs: unknown[] = [
      new Map([["table", "test_users"]]),
      new Set(["test_users"]),
      ["test_users", "username", "upper"],
    ];
    const allSchemas = [
      TextCaseValidationSchema,
      TextCaseCodeModeValidationSchema,
      TextSubstringValidationSchema,
      TextSubstringCodeModeValidationSchema,
    ];
    for (const schema of allSchemas) {
      for (const dirty of universalDirtyInputs) {
        const parsed = schema.safeParse(dirty);
        expect(parsed.success).toBe(false);
        if (!parsed.success) {
          const messages = parsed.error.issues.map((i) => i.message).join(" | ");
          expect(messages).not.toContain("received symbol");
          expect(messages).toContain("Invalid parameters");
        }
      }
    }
    for (const schema of [TextCaseValidationSchema, TextSubstringValidationSchema]) {
      for (const dirty of directOnlyDirtyInputs) {
        const parsed = schema.safeParse(dirty);
        expect(parsed.success).toBe(false);
        if (!parsed.success) {
          const messages = parsed.error.issues.map((i) => i.message).join(" | ");
          expect(messages).not.toContain("received symbol");
          expect(messages).toContain("Invalid parameters");
        }
      }
    }
  });
});
