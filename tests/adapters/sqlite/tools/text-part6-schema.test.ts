/**
 * Schema & Preprocessing Unit Tests for `sqlite_text_normalize` and `sqlite_text_validate`
 *
 * Audits `TextNormalizeSchema`, `TextValidateSchema`, `TextNormalizeValidationSchema`,
 * `TextValidateValidationSchema`, and `preprocessNormalizeToolInput` /
 * `preprocessValidateToolInput` invariants.
 */

import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  TextNormalizePostPreprocessSchema,
  TextNormalizeSchema,
  TextNormalizeValidationSchema,
} from "../../../../src/adapters/sqlite/schemas/text/formatting.js";
import {
  TextValidatePostPreprocessSchema,
  TextValidateSchema,
  TextValidateValidationSchema,
} from "../../../../src/adapters/sqlite/schemas/text/validation.js";
import {
  INVALID_NORMALIZE_VALIDATE_INPUT,
  preprocessNormalizeToolInput,
  preprocessValidateToolInput,
} from "../../../../src/adapters/sqlite/schemas/text/normalize-validate-preprocess.js";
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

const NORMALIZE_EXTRA_KEYS = [
  "mode",
  "form",
  "normalization",
  "type",
  "operation",
  "action",
  "format",
] as const;

const VALIDATE_EXTRA_KEYS = [
  "pattern",
  "type",
  "validationType",
  "format",
  "mode",
  "rule",
  "validator",
  "customPattern",
  "regex",
  "regexp",
  "customRegex",
  "expr",
  "expression",
  "customFlags",
  "flags",
  "regexFlags",
  "maxInvalid",
  "maxInvalidRows",
  "maxErrors",
] as const;

describe("Text Part 6 Registration & Validation Schemas", () => {
  it("exports strict non-clobbering JSON schemas for TextNormalizeSchema and TextValidateSchema", () => {
    const normJson = toJsonSchemaRecord(TextNormalizeSchema);
    const valJson = toJsonSchemaRecord(TextValidateSchema);

    const checks: readonly [string, Record<string, unknown>, readonly string[]][] = [
      [
        "TextNormalizeSchema",
        normJson,
        [...COMMON_REGISTRATION_KEYS, ...NORMALIZE_EXTRA_KEYS],
      ],
      [
        "TextValidateSchema",
        valJson,
        [...COMMON_REGISTRATION_KEYS, ...VALIDATE_EXTRA_KEYS],
      ],
    ];

    for (const [label, json, expectedKeys] of checks) {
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
      if (!isRecord(props)) {
        continue;
      }

      for (const key of expectedKeys) {
        const prop = props[key];
        expect(isRecord(prop), `${label}.properties.${key}`).toBe(true);
        if (isRecord(prop)) {
          expect(prop["default"], `${label}.properties.${key}.default`).toBeUndefined();
          expect(
            typeof prop["description"] === "string" &&
              prop["description"].length > 0,
            `${label}.properties.${key}.description`,
          ).toBe(true);
        }
      }
    }
  });

  it("applies strict post-preprocess defaults only in PostPreprocess schemas", () => {
    const normRegParsed = TextNormalizeSchema.parse({
      tableName: "t",
      columnName: "c",
      form: "nfc",
      maxResults: 5,
    });
    expect(normRegParsed["limit"]).toBeUndefined();
    expect(normRegParsed["maxResults"]).toBe(5);

    const normPostParsed = TextNormalizePostPreprocessSchema.parse({
      table: "t",
      column: "c",
      mode: "nfc",
    });
    expect(normPostParsed.limit).toBe(100);

    const valRegParsed = TextValidateSchema.parse({
      tbl: "t",
      col: "c",
      validationType: "email",
      maxErrors: 3,
    });
    expect(valRegParsed["limit"]).toBeUndefined();
    expect(valRegParsed["maxInvalid"]).toBeUndefined();
    expect(valRegParsed["maxErrors"]).toBe(3);

    const valPostParsed = TextValidatePostPreprocessSchema.parse({
      table: "t",
      column: "c",
      pattern: "email",
    });
    expect(valPostParsed.limit).toBe(100);
    expect(valPostParsed.maxInvalid).toBe(20);
  });

  it("normalizes all TextNormalize aliases, enforces precedence, preserves empty schema/where, and rejects unknown keys", () => {
    const aliased = TextNormalizeValidationSchema.parse({
      tbl: "products",
      col: "title",
      db: "main",
      normalization: "strip_accents",
      maxRows: "15",
      skip: "2",
      filter: "id > 0",
    });
    expect(aliased).toEqual({
      table: "main.products",
      schema: "main",
      column: "title",
      mode: "strip_accents",
      limit: 15,
      offset: 2,
      whereClause: "id > 0",
    });

    const snakeAliased = TextNormalizeValidationSchema.parse({
      table_name: "products",
      column_name: "title",
      mode: "nfkc",
      where_clause: "id = 1",
      max_results: 4,
    });
    expect(snakeAliased).toEqual({
      table: "products",
      column: "title",
      mode: "nfkc",
      whereClause: "id = 1",
      limit: 4,
    });

    const precedence = TextNormalizeValidationSchema.parse({
      table: "canonical_t",
      tableName: "alias_t",
      column: "canonical_c",
      columnName: "alias_c",
      mode: "nfc",
      form: "nfd",
      limit: 7,
      maxResults: 99,
      offset: 1,
      skip: 50,
    });
    expect(precedence.table).toBe("canonical_t");
    expect(precedence.column).toBe("canonical_c");
    expect(precedence.mode).toBe("nfc");
    expect(precedence.limit).toBe(7);
    expect(precedence.offset).toBe(1);

    const nullFallback = TextNormalizeValidationSchema.parse({
      table: "products",
      column: "title",
      mode: null,
      form: "accents",
      schema: null,
      database: "temp",
      limit: null,
      offset: null,
    });
    expect(nullFallback.mode).toBe("accents");
    expect(nullFallback.schema).toBe("temp");
    expect(nullFallback.table).toBe("temp.products");
    expect(nullFallback.limit).toBe(100);
    expect(nullFallback.offset).toBeUndefined();

    expect(() =>
      TextNormalizeValidationSchema.parse({
        table: "products",
        column: "title",
        mode: "nfc",
        database: "   ",
      }),
    ).not.toThrow();

    expect(() =>
      TextNormalizeValidationSchema.parse({
        table: "products",
        column: "title",
        mode: "nfc",
        where: "   ",
      }),
    ).toThrow();

    expect(() =>
      TextNormalizeValidationSchema.parse({
        table: "products",
        column: "title",
        mode: "nfc",
        unknownProp: true,
      }),
    ).toThrow();
  });

  it("normalizes all TextValidate aliases, supports regex slots, and prevents default clobbering", () => {
    const aliased = TextValidateValidationSchema.parse({
      tbl: "users",
      cols: ["email"],
      alias: "main",
      validationType: "custom",
      customRegex: "^[a-z]+@",
      regexFlags: "i",
      maxErrors: 3,
      topK: 25,
      skip: 1,
      where: "id >= 1",
    });
    expect(aliased).toEqual({
      table: "main.users",
      schema: "main",
      column: "email",
      pattern: "custom",
      customPattern: "^[a-z]+@",
      customFlags: "i",
      maxInvalid: 3,
      limit: 25,
      offset: 1,
      whereClause: "id >= 1",
    });

    const inferredCustom = TextValidateValidationSchema.parse({
      table: "users",
      column: "email",
      regexp: /^[a-z]+@/i,
    });
    expect(inferredCustom.pattern).toBe("custom");
    expect(inferredCustom.customPattern).toBe("^[a-z]+@");
    expect(inferredCustom.customFlags).toBe("i");

    const nullEmptyFallback = TextValidateValidationSchema.parse({
      table: "users",
      column: "email",
      pattern: null,
      customPattern: "^[a-z]+@",
      customFlags: "",
      flags: "i",
      maxInvalid: "",
      maxInvalidRows: 5,
    });
    expect(nullEmptyFallback.pattern).toBe("custom");
    expect(nullEmptyFallback.customFlags).toBe("i");
    expect(nullEmptyFallback.maxInvalid).toBe(5);

    expect(() =>
      TextValidateValidationSchema.parse({
        table: "users",
        column: "email",
        pattern: "email",
        extraBad: 1,
      }),
    ).toThrow();
  });

  it("rejects disallowed non-plain JS objects (Date, RegExp in non-regex slots, TypedArrays, ArrayBuffer) and stays idempotent", () => {
    expect(preprocessNormalizeToolInput(new Date())).toBe(
      INVALID_NORMALIZE_VALIDATE_INPUT,
    );
    expect(
      preprocessNormalizeToolInput({
        table: "t",
        column: "c",
        mode: "nfc",
        conditions: [{ column: "d", operator: "=", value: new Date() }],
      }),
    ).toBe(INVALID_NORMALIZE_VALIDATE_INPUT);
    expect(
      preprocessNormalizeToolInput({
        table: "t",
        column: "c",
        mode: /nfc/,
      }),
    ).toBe(INVALID_NORMALIZE_VALIDATE_INPUT);
    expect(
      preprocessNormalizeToolInput({
        table: "t",
        column: "c",
        mode: "nfc",
        whereClause: new Uint8Array([1, 2]),
      }),
    ).toBe(INVALID_NORMALIZE_VALIDATE_INPUT);
    expect(
      preprocessNormalizeToolInput({
        table: "t",
        column: "c",
        mode: "nfc",
        schema: new ArrayBuffer(4),
      }),
    ).toBe(INVALID_NORMALIZE_VALIDATE_INPUT);

    expect(preprocessValidateToolInput(new Date())).toBe(
      INVALID_NORMALIZE_VALIDATE_INPUT,
    );
    expect(
      preprocessValidateToolInput({
        table: /users/,
        column: "c",
        pattern: "email",
      }),
    ).toBe(INVALID_NORMALIZE_VALIDATE_INPUT);
    expect(
      preprocessValidateToolInput({
        table: "users",
        column: "c",
        pattern: "email",
        conditions: [{ column: "id", operator: "=", value: new Uint8Array([1]) }],
      }),
    ).toBe(INVALID_NORMALIZE_VALIDATE_INPUT);

    // Idempotency across normalize and validate payloads
    const normInputs: unknown[] = [
      {
        tableName: "norm_tbl",
        columnName: "txt",
        db: "main",
        form: "nfc",
        condition: [{ column: "id", operator: ">", value: 0 }],
        maxResults: 10,
        skip: 1,
      },
      {
        table: new Set(["norm_tbl"]),
        cols: ["txt"],
        mode: "accents",
        whereClause: new Map([["id", 2]]),
      },
    ];
    for (const raw of normInputs) {
      const first = preprocessNormalizeToolInput(raw);
      const second = preprocessNormalizeToolInput(first);
      expect(second).toEqual(first);
    }

    const valInputs: unknown[] = [
      {
        tbl: "val_tbl",
        col: "email",
        alias: "main",
        pattern: /^[a-z]+@/i,
        maxErrors: 4,
        maxRows: 12,
        where: "id < 50",
      },
      {
        table: "val_tbl",
        columnName: ["email"],
        validationType: "custom",
        expr: "^abc$",
        flags: "m",
        conditions: [{ column: "id", operator: "=", value: 1 }],
      },
    ];
    for (const raw of valInputs) {
      const first = preprocessValidateToolInput(raw);
      const second = preprocessValidateToolInput(first);
      expect(second).toEqual(first);
    }
  });

  it("returns structured VALIDATION_ERROR from tool handlers on invalid objects or missing required inputs", async () => {
    const adapter = createTestAdapter();
    await adapter.connect({ type: "sqlite", database: ":memory:" });
    try {
      await adapter.executeWriteQuery(
        "CREATE TABLE s_users (id INTEGER PRIMARY KEY, email TEXT)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO s_users VALUES (1, 'a@b.com')",
      );

      const tools = new Map(
        getTextTools(adapter).map((tool) => [tool.name, tool.handler]),
      );
      const normHandler = tools.get("sqlite_text_normalize");
      const valHandler = tools.get("sqlite_text_validate");
      expect(normHandler).toBeDefined();
      expect(valHandler).toBeDefined();

      const ctx = { timestamp: new Date(), requestId: "schema-test" };

      const badNormDate = (await normHandler?.(
        { table: "s_users", column: "email", mode: new Date() },
        ctx,
      )) as { success: boolean; code?: string };
      expect(badNormDate.success).toBe(false);
      expect(badNormDate.code).toBe("VALIDATION_ERROR");

      const badValDate = (await valHandler?.(
        {
          table: "s_users",
          column: "email",
          pattern: "email",
          conditions: [{ column: "id", operator: "=", value: new ArrayBuffer(2) }],
        },
        ctx,
      )) as { success: boolean; code?: string };
      expect(badValDate.success).toBe(false);
      expect(badValDate.code).toBe("VALIDATION_ERROR");

      const badValFlags = (await valHandler?.(
        {
          table: "s_users",
          column: "email",
          pattern: "custom",
          customPattern: "^a",
          customFlags: "invalid",
        },
        ctx,
      )) as { success: boolean; code?: string };
      expect(badValFlags.success).toBe(false);
      expect(badValFlags.code).toBe("VALIDATION_ERROR");
    } finally {
      await adapter.disconnect();
    }
  });
});
