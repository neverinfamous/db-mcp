/**
 * Schema, Alias Normalization, & Dual-Schema Tests for SQLite Text Part 3
 *
 * Audits `TextReplaceSchema`, `TextTrimSchema`, `TextReplaceValidationSchema`,
 * `TextTrimValidationSchema`, `TextReplaceCodeModeValidationSchema`,
 * `TextTrimCodeModeValidationSchema`, `TextReplaceDirectPostPreprocessSchema`,
 * `TextTrimDirectPostPreprocessSchema`, cycle-free Direct/CodeMode preprocessors,
 * and `getTextTools` schema registration for `sqlite_text_replace` and `sqlite_text_trim`.
 */

import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  INVALID_REPLACE_TRIM_INPUT,
  RegexReplaceOutputSchema,
  TextReplaceCodeModeValidationSchema,
  TextReplaceDirectPostPreprocessSchema,
  TextReplacePostPreprocessSchema,
  TextReplaceSchema,
  TextReplaceValidationSchema,
  TextTrimCodeModeValidationSchema,
  TextTrimDirectPostPreprocessSchema,
  TextTrimOutputSchema,
  TextTrimPostPreprocessSchema,
  TextTrimSchema,
  TextTrimValidationSchema,
  preprocessReplaceDirectParams,
  preprocessReplaceToolInput,
  preprocessTrimDirectParams,
  preprocessTrimToolInput,
} from "../../../../src/adapters/sqlite/schemas/text.js";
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

describe("Text Part 3 — Replace & Trim JSON Schema & Dual-Schema Contract", () => {
  it("exports strict non-clobbering input JSON schemas for TextReplaceSchema and TextTrimSchema", () => {
    const replaceJson = toJsonSchemaRecord(TextReplaceSchema);
    const trimJson = toJsonSchemaRecord(TextTrimSchema);

    for (const [label, jsonSchema, expectedPropCount, defaultFreeKeys] of [
      [
        "TextReplaceSchema",
        replaceJson,
        44,
        ["search", "replacement", "expectedVersion"],
      ],
      [
        "TextTrimSchema",
        trimJson,
        45,
        ["mode", "characters", "limit", "offset"],
      ],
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

    // Registration schemas reject non-number / non-plain / container coercions at Direct MCP boundary
    expect(
      TextTrimSchema.safeParse({
        table: "test_users",
        column: "username",
        limit: "5",
      }).success,
    ).toBe(false);
    expect(
      TextTrimSchema.safeParse({
        table: "test_users",
        column: "username",
        conditions: new Set([{ column: "id", operator: "=", value: 1 }]),
      }).success,
    ).toBe(false);
    expect(
      TextReplaceSchema.safeParse({
        table: "test_users",
        column: "bio",
        search: "a",
        replacement: "b",
        expectedVersion: "1",
      }).success,
    ).toBe(false);
  });

  it("registers TextReplaceSchema and TextTrimSchema on getTextTools", () => {
    const tools = getTextTools(createTestAdapter());
    const replaceTool = tools.find((t) => t.name === "sqlite_text_replace");
    const trimTool = tools.find((t) => t.name === "sqlite_text_trim");

    expect(replaceTool?.inputSchema).toBe(TextReplaceSchema);
    expect(trimTool?.inputSchema).toBe(TextTrimSchema);
    expect(replaceTool?.outputSchema).toBe(RegexReplaceOutputSchema);
    expect(trimTool?.outputSchema).toBe(TextTrimOutputSchema);
  });

  it("enforces strict Direct MCP validation while allowing Code Mode tuples, containers, and coercions", () => {
    const directReplace = TextReplaceValidationSchema.parse({
      tableName: "test_users",
      column_name: "bio",
      database: "main",
      search_pattern: "old",
      replace_with: "",
      filter: { id: 1 },
      expected_version: 2,
    });
    expect(directReplace).toEqual({
      table: "main.test_users",
      schema: "main",
      column: "bio",
      search: "old",
      replacement: "",
      conditions: [{ column: "id", operator: "=", value: 1 }],
      expectedVersion: 2,
    });
    expect(TextReplaceValidationSchema.parse(directReplace)).toEqual(
      directReplace,
    );

    const directTrim = TextTrimValidationSchema.parse({
      table_name: "test_users",
      column_names: ["username"],
      trim_mode: "left",
      trim_chars: " ",
      max_results: 15,
      skip: 3,
      where: "id > 0",
    });
    expect(directTrim).toEqual({
      table: "test_users",
      column: "username",
      mode: "left",
      characters: " ",
      limit: 15,
      offset: 3,
      whereClause: "id > 0",
    });
    expect(TextTrimValidationSchema.parse(directTrim)).toEqual(directTrim);

    // Direct MCP supports omitted-table dotted column
    const directOmittedTrim = TextTrimValidationSchema.parse({
      column: "test_users.username",
    });
    expect(directOmittedTrim.table).toBe("test_users");
    expect(directOmittedTrim.column).toBe("username");

    const directOmittedReplace = TextReplaceValidationSchema.parse({
      column: "test_users.bio",
      search: "a",
      replacement: "b",
    });
    expect(directOmittedReplace.table).toBe("test_users");
    expect(directOmittedReplace.column).toBe("bio");

    // Direct MCP rejects Code Mode coercions, containers, tuples, and table.column->search/mode shifts
    for (const codeModeOnly of [
      {
        table: "test_users",
        column: "bio",
        search: "a",
        replacement: "b",
        expectedVersion: "2",
      },
      {
        table: "test_users",
        column: "bio",
        search: "a",
        replacement: "b",
        expectedVersion: BigInt(2),
      },
      {
        table: ["test_users", "bio", "a", "b"],
      },
      new Map([
        ["table", "test_users"],
        ["column", "bio"],
        ["search", "a"],
        ["replacement", "b"],
      ]),
      {
        table: "test_users.bio",
        column: "a",
        search: "b",
      },
    ]) {
      expect(
        TextReplaceValidationSchema.safeParse(codeModeOnly).success,
      ).toBe(false);
    }

    for (const codeModeTrimOnly of [
      {
        table: "test_users",
        column: "username",
        limit: "10",
      },
      {
        table: "test_users",
        column: "username",
        offset: BigInt(2),
      },
      {
        table: ["test_users", "username", "left"],
      },
      {
        table: "test_users",
        column: "username",
        conditions: new Set([{ column: "id", operator: "=", value: 1 }]),
      },
    ]) {
      expect(
        TextTrimValidationSchema.safeParse(codeModeTrimOnly).success,
      ).toBe(false);
    }

    // Code Mode validation handles all positional tuples, Sets, Maps, coercions, and dotted shorthands
    const cmReplaceTuple = TextReplaceCodeModeValidationSchema.parse({
      table: ["test_users", "bio", "old", "new", { id: 1 }, "3"],
    });
    expect(cmReplaceTuple).toEqual({
      table: "test_users",
      column: "bio",
      search: "old",
      replacement: "new",
      conditions: [{ column: "id", operator: "=", value: 1 }],
      expectedVersion: 3,
    });

    const cmReplaceDottedShift = TextReplaceCodeModeValidationSchema.parse({
      table: "test_users.bio",
      column: "old",
      search: "new",
    });
    expect(cmReplaceDottedShift).toEqual({
      table: "test_users",
      column: "bio",
      search: "old",
      replacement: "new",
    });

    const cmTrimTuple = TextTrimCodeModeValidationSchema.parse([
      "test_users",
      "username",
      "left",
      " ",
      new Map([["id", 1]]),
      "5",
      "1",
    ]);
    expect(cmTrimTuple).toEqual({
      table: "test_users",
      column: "username",
      mode: "left",
      characters: " ",
      conditions: [{ column: "id", operator: "=", value: 1 }],
      limit: 5,
      offset: 1,
    });

    const cmTrim3PartShift = TextTrimCodeModeValidationSchema.parse({
      table: "aux.items.name",
      column: "right",
    });
    expect(cmTrim3PartShift).toEqual({
      table: "aux.items",
      column: "name",
      mode: "right",
      limit: 100,
    });
  });

  it("rejects non-plain JS objects, Symbols, and own __proto__ in Direct and Code Mode preprocessors", () => {
    const protoPayload = Object.defineProperty(
      { table: "t", column: "c", search: "a", replacement: "b" },
      "__proto__",
      { value: { admin: true }, enumerable: true, configurable: true },
    );

    for (const bad of [
      { table: new Date(), column: "c", search: "a", replacement: "b" },
      { table: "t", column: "c", search: /a/, replacement: "b" },
      { table: "t", column: "c", search: "a", replacement: new Uint8Array([1]) },
      { table: "t", column: "c", search: "a", replacement: "b", extra: new ArrayBuffer(2) },
      { table: "t", column: "c", search: "a", replacement: "b", sym: Symbol("x") },
      protoPayload,
    ]) {
      expect(preprocessReplaceDirectParams(bad)).toBe(INVALID_REPLACE_TRIM_INPUT);
      expect(preprocessReplaceToolInput(bad)).toBe(INVALID_REPLACE_TRIM_INPUT);
      const directRes = TextReplaceValidationSchema.safeParse(bad);
      expect(directRes.success).toBe(false);
      if (!directRes.success) {
        expect(directRes.error.message).not.toMatch(/received symbol/i);
      }
      const cmRes = TextReplaceCodeModeValidationSchema.safeParse(bad);
      expect(cmRes.success).toBe(false);
      if (!cmRes.success) {
        expect(cmRes.error.message).not.toMatch(/received symbol/i);
      }
    }

    const cyclic: Record<string, unknown> = {
      table: "t",
      column: "c",
      search: "a",
      replacement: "b",
    };
    cyclic["self"] = cyclic;
    const sparseArr: unknown[] = [];
    sparseArr[1] = "username";
    const ownCtor = Object.defineProperty(
      { table: "t", column: "c" },
      "constructor",
      { value: "evil", enumerable: true, configurable: true },
    );

    for (const badTrim of [
      { table: new Date(), column: "c" },
      { table: "t", column: new Uint8Array([1]) },
      { table: "t", column: "c", characters: /x/ },
      cyclic,
      { table: "t", columns: sparseArr },
      ownCtor,
    ]) {
      expect(preprocessTrimDirectParams(badTrim)).toBe(
        INVALID_REPLACE_TRIM_INPUT,
      );
      expect(preprocessTrimToolInput(badTrim)).toBe(INVALID_REPLACE_TRIM_INPUT);
      const directRes = TextTrimValidationSchema.safeParse(badTrim);
      expect(directRes.success).toBe(false);
      if (!directRes.success) {
        expect(directRes.error.message).not.toMatch(/received symbol/i);
      }
      const cmRes = TextTrimCodeModeValidationSchema.safeParse(badTrim);
      expect(cmRes.success).toBe(false);
      if (!cmRes.success) {
        expect(cmRes.error.message).not.toMatch(/received symbol/i);
      }
    }

    // Direct MCP does not fall back to aliases when canonical field is blank ("" or "   ")
    expect(
      TextReplaceValidationSchema.safeParse({
        table: "",
        tableName: "test_users",
        column: "bio",
        search: "a",
        replacement: "b",
      }).success,
    ).toBe(false);
    expect(
      TextReplaceValidationSchema.safeParse({
        table: "test_users",
        column: "   ",
        col: "bio",
        search: "a",
        replacement: "b",
      }).success,
    ).toBe(false);
    expect(
      TextTrimValidationSchema.safeParse({
        table: "",
        tableName: "test_users",
        column: "username",
      }).success,
    ).toBe(false);
    expect(
      TextTrimValidationSchema.safeParse({
        table: "test_users",
        column: "   ",
        columnName: "username",
      }).success,
    ).toBe(false);
    const blankTrimSchema = TextTrimValidationSchema.parse({
      table: "test_users",
      column: "username",
      schema: "",
      db: "main",
    });
    expect(blankTrimSchema.schema).toBe("");
    const blankTrimMode = TextTrimValidationSchema.parse({
      table: "test_users",
      column: "username",
      mode: "   ",
      trimMode: "left",
    });
    expect(blankTrimMode.mode).toBe("   ");

    // Post-preprocess schemas stay strict against leftover aliases
    expect(
      TextReplaceDirectPostPreprocessSchema.safeParse({
        table: "t",
        column: "c",
        search: "a",
        replacement: "b",
        replaceWith: "x",
      }).success,
    ).toBe(false);
    expect(
      TextReplacePostPreprocessSchema.safeParse({
        table: "t",
        column: "c",
        search: "a",
        replacement: "b",
        search_pattern: "x",
      }).success,
    ).toBe(false);
    expect(
      TextTrimDirectPostPreprocessSchema.safeParse({
        table: "t",
        column: "c",
        trimMode: "left",
      }).success,
    ).toBe(false);
    expect(
      TextTrimPostPreprocessSchema.safeParse({
        table: "t",
        column: "c",
        trim_chars: " ",
      }).success,
    ).toBe(false);
  });
});
