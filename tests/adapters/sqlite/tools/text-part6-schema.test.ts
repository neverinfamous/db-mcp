/**
 * Schema & Preprocessing Unit Tests for `sqlite_text_normalize` and `sqlite_text_validate`
 *
 * Audits `TextNormalizeSchema`, `TextValidateSchema`, Direct MCP
 * `*ValidationSchema` / `*DirectPostPreprocessSchema`, Code Mode
 * `*CodeModeValidationSchema` / `*PostPreprocessSchema`, and
 * `preprocessNormalizeDirectParams` / `preprocessValidateDirectParams` /
 * `preprocessNormalizeToolInput` / `preprocessValidateToolInput` invariants.
 */

import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  TextNormalizeCodeModeValidationSchema,
  TextNormalizeDirectPostPreprocessSchema,
  TextNormalizePostPreprocessSchema,
  TextNormalizeSchema,
  TextNormalizeValidationSchema,
  preprocessNormalizeDirectParams,
} from "../../../../src/adapters/sqlite/schemas/text/formatting.js";
import {
  TextValidateCodeModeValidationSchema,
  TextValidateDirectPostPreprocessSchema,
  TextValidatePostPreprocessSchema,
  TextValidateSchema,
  TextValidateValidationSchema,
  preprocessValidateDirectParams,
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
  const converted = z.toJSONSchema(schema, { io: "input" });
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
  "validation_type",
  "format",
  "mode",
  "rule",
  "validator",
  "customPattern",
  "custom_pattern",
  "regex",
  "regexp",
  "customRegex",
  "custom_regex",
  "expr",
  "expression",
  "customFlags",
  "custom_flags",
  "flags",
  "regexFlags",
  "regex_flags",
  "maxInvalid",
  "max_invalid",
  "maxInvalidRows",
  "max_invalid_rows",
  "maxErrors",
  "max_errors",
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

    // Registration schemas must forward domain-invalid bounds & conditions so handlers emit structured errors
    for (const normReg of [
      { table_name: "t", column_name: "c", mode: "nfc", limit: 0 },
      { table: "t", column: "c", mode: "nfc", limit: 10001 },
      { table: "t", column: "c", mode: "nfc", offset: -1 },
      { table: "t", column: "c", mode: "nfc", conditions: [] },
      {
        table: "t",
        column: "c",
        mode: "nfc",
        conditions: [{ column: "id", operator: "INVALID", value: 1 }],
      },
    ]) {
      expect(
        TextNormalizeSchema.safeParse(normReg).success,
        `TextNormalizeSchema ${JSON.stringify(normReg)}`,
      ).toBe(true);
    }

    for (const valReg of [
      {
        table_name: "t",
        column_name: "c",
        validation_type: "custom",
        custom_pattern: "^a",
        custom_flags: "z",
        max_invalid: -1,
        max_results: 0,
        where_clause: "id = 1",
      },
      {
        table: "t",
        column: "c",
        pattern: "custom",
        customPattern: "x".repeat(201),
      },
      { table: "t", column: "c", pattern: "email", conditions: [] },
      {
        table: "t",
        column: "c",
        pattern: "email",
        conditions: [{ column: "id", operator: "INVALID", value: 1 }],
      },
    ]) {
      expect(
        TextValidateSchema.safeParse(valReg).success,
        `TextValidateSchema ${JSON.stringify(valReg)}`,
      ).toBe(true);
    }

    // Registration schemas reject Code Mode stringified numbers and Set/Map/dirty containers without leaking 'received symbol'
    for (const badReg of [
      { table: "t", column: "c", mode: "nfc", limit: "5" },
      {
        table: "t",
        column: "c",
        mode: "nfc",
        conditions: new Set([{ column: "id", operator: "=", value: 1 }]),
      },
      { table: "t", column: "c", mode: "nfc", conditions: [new Date()] },
      {
        table: "t",
        column: "c",
        mode: "nfc",
        conditions: [{ column: "id", operator: "=", value: new Date() }],
      },
    ]) {
      const parsed = TextNormalizeSchema.safeParse(badReg);
      expect(parsed.success).toBe(false);
      if (!parsed.success) {
        const msg = parsed.error.issues.map((i) => i.message).join("; ");
        expect(msg).not.toMatch(/received symbol/i);
      }
    }
    for (const badValReg of [
      { table: "t", column: "c", pattern: "email", maxInvalid: "5" },
      { table: "t", column: "c", pattern: "email", limit: "5" },
      {
        table: "t",
        column: "c",
        pattern: "email",
        conditions: new Map([["id", 1]]),
      },
      { table: "t", column: "c", pattern: "email", conditions: [new Date()] },
      {
        table: "t",
        column: "c",
        pattern: "email",
        conditions: new Set([{ column: "id", operator: "=", value: 1 }]),
      },
    ]) {
      const parsed = TextValidateSchema.safeParse(badValReg);
      expect(parsed.success).toBe(false);
      if (!parsed.success) {
        const msg = parsed.error.issues.map((i) => i.message).join("; ");
        expect(msg).not.toMatch(/received symbol/i);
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

    const normDirectPost = TextNormalizeDirectPostPreprocessSchema.parse({
      table: "t",
      column: "c",
      mode: "nfc",
    });
    expect(normDirectPost.limit).toBe(100);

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

    const valDirectPost = TextValidateDirectPostPreprocessSchema.parse({
      table: "t",
      column: "c",
      pattern: "email",
    });
    expect(valDirectPost.limit).toBe(100);
    expect(valDirectPost.maxInvalid).toBe(20);

    const valPostParsed = TextValidatePostPreprocessSchema.parse({
      table: "t",
      column: "c",
      pattern: "email",
    });
    expect(valPostParsed.limit).toBe(100);
    expect(valPostParsed.maxInvalid).toBe(20);
  });

  it("normalizes Direct MCP TextNormalize aliases literally while gating Code Mode coercions and tuples", () => {
    const aliased = TextNormalizeValidationSchema.parse({
      tbl: "products",
      col: "title",
      db: "main",
      normalization: "strip_accents",
      maxRows: 15,
      skip: 2,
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
    expect(TextNormalizeValidationSchema.parse(aliased)).toEqual(aliased);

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

    const omittedDotted = TextNormalizeValidationSchema.parse({
      column: "products.title",
      mode: "nfc",
    });
    expect(omittedDotted.table).toBe("products");
    expect(omittedDotted.column).toBe("title");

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

    // Direct MCP rejects Code Mode coercions, containers, tuples, and table.column->mode shifts
    for (const codeModeOnly of [
      { table: "products", column: "title", mode: "nfc", limit: "15" },
      { table: "products", column: "title", mode: "nfc", offset: BigInt(2) },
      { table: ["products", "title", "nfc"] },
      new Set(["products", "title", "nfc"]),
      new Map([
        ["table", "products"],
        ["column", "title"],
        ["mode", "nfc"],
      ]),
      { table: "products.title", column: "nfc" },
      {
        table: "products",
        column: "title",
        mode: "nfc",
        conditions: new Set([{ column: "id", operator: "=", value: 1 }]),
      },
    ]) {
      expect(TextNormalizeValidationSchema.safeParse(codeModeOnly).success).toBe(
        false,
      );
    }
  });

  it("normalizes Direct MCP TextValidate aliases literally while gating Code Mode RegExps and coercions", () => {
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
    expect(TextValidateValidationSchema.parse(aliased)).toEqual(aliased);

    const snakeAliased = TextValidateValidationSchema.parse({
      table_name: "users",
      column_name: "email",
      validation_type: "custom",
      custom_pattern: "^[a-z]+@",
      custom_flags: "i",
      max_invalid: 4,
      max_rows: 10,
    });
    expect(snakeAliased).toEqual({
      table: "users",
      column: "email",
      pattern: "custom",
      customPattern: "^[a-z]+@",
      customFlags: "i",
      maxInvalid: 4,
      limit: 10,
    });

    const nullFallback = TextValidateValidationSchema.parse({
      table: "users",
      column: "email",
      pattern: null,
      customPattern: "^[a-z]+@",
      customFlags: null,
      flags: "i",
      maxInvalid: null,
      maxInvalidRows: 5,
    });
    expect(nullFallback.pattern).toBe("custom");
    expect(nullFallback.customFlags).toBe("i");
    expect(nullFallback.maxInvalid).toBe(5);

    // Direct MCP must NOT fall back to aliases when canonical field is explicit blank string
    const blankCanonicalFlags = TextValidateValidationSchema.parse({
      table: "users",
      column: "email",
      pattern: "custom",
      customPattern: "^[a-z]+@",
      customFlags: "",
      flags: "i",
    });
    expect(blankCanonicalFlags.customFlags).toBe("");

    const blankCanonicalPattern = TextValidateValidationSchema.parse({
      table: "users",
      column: "email",
      pattern: "   ",
      type: "email",
      customPattern: "^[a-z]+@",
    });
    expect(blankCanonicalPattern.pattern).toBe("   ");

    expect(
      TextNormalizeValidationSchema.safeParse({
        table: "",
        tableName: "products",
        column: "title",
        mode: "nfc",
      }).success,
    ).toBe(false);
    expect(
      TextNormalizeValidationSchema.safeParse({
        table: "products",
        column: "   ",
        col: "title",
        mode: "nfc",
      }).success,
    ).toBe(false);
    const blankCanonicalNorm = TextNormalizeValidationSchema.parse({
      table: "products",
      column: "title",
      schema: "",
      db: "main",
      mode: "",
      form: "nfc",
    });
    expect(blankCanonicalNorm.table).toBe("products");
    expect(blankCanonicalNorm.schema).toBe("");
    expect(blankCanonicalNorm.mode).toBe("");

    expect(() =>
      TextValidateValidationSchema.parse({
        table: "users",
        column: "email",
        pattern: "email",
        extraBad: 1,
      }),
    ).toThrow();

    // Direct MCP rejects JS RegExp, stringified numbers, containers, tuples, and table.column->pattern shifts
    for (const codeModeOnly of [
      { table: "users", column: "email", regexp: /^[a-z]+@/i },
      { table: "users", column: "email", pattern: "email", maxInvalid: "" },
      { table: "users", column: "email", pattern: "email", limit: "5" },
      {
        table: "users",
        column: "email",
        pattern: "custom",
        customPattern: "^a",
        customFlags: "'i'",
      },
      { table: "users.email", column: "email" },
      { table: ["users", "email", "email"] },
    ]) {
      expect(TextValidateValidationSchema.safeParse(codeModeOnly).success).toBe(
        false,
      );
    }
  });

  it("supports Code Mode coercions, RegExp slots, containers, and idempotency in CodeMode schemas", () => {
    const cmNorm = TextNormalizeCodeModeValidationSchema.parse({
      tbl: "products",
      col: "title",
      db: "main",
      normalization: "strip_accents",
      maxRows: "15",
      skip: "2",
      filter: "id > 0",
    });
    expect(cmNorm).toEqual({
      table: "main.products",
      schema: "main",
      column: "title",
      mode: "strip_accents",
      limit: 15,
      offset: 2,
      whereClause: "id > 0",
    });

    const cmValRegex = TextValidateCodeModeValidationSchema.parse({
      table: "users",
      column: "email",
      regexp: /^[a-z]+@/i,
      maxInvalid: "",
      maxInvalidRows: 5,
    });
    expect(cmValRegex.pattern).toBe("custom");
    expect(cmValRegex.customPattern).toBe("^[a-z]+@");
    expect(cmValRegex.customFlags).toBe("i");
    expect(cmValRegex.maxInvalid).toBe(5);

    // Rejects disallowed non-plain JS objects in both Direct and Code Mode preprocessors
    expect(preprocessNormalizeDirectParams(new Date())).toBe(
      INVALID_NORMALIZE_VALIDATE_INPUT,
    );
    expect(preprocessValidateDirectParams(/users/)).toBe(
      INVALID_NORMALIZE_VALIDATE_INPUT,
    );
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

    // Idempotency across Direct and Code Mode preprocessors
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
      )) as { success: boolean; code?: string; error?: string };
      expect(badNormDate.success).toBe(false);
      expect(badNormDate.code).toBe("VALIDATION_ERROR");
      expect(badNormDate.error).not.toMatch(/received symbol/i);

      const badValDate = (await valHandler?.(
        {
          table: "s_users",
          column: "email",
          pattern: "email",
          conditions: [{ column: "id", operator: "=", value: new ArrayBuffer(2) }],
        },
        ctx,
      )) as { success: boolean; code?: string; error?: string };
      expect(badValDate.success).toBe(false);
      expect(badValDate.code).toBe("VALIDATION_ERROR");
      expect(badValDate.error).not.toMatch(/received symbol/i);

      // Sentinel symbol never leaks in Direct or Code Mode validation schemas
      for (const schema of [
        TextNormalizeValidationSchema,
        TextNormalizeCodeModeValidationSchema,
        TextValidateValidationSchema,
        TextValidateCodeModeValidationSchema,
      ]) {
        const res = schema.safeParse(new Date());
        expect(res.success).toBe(false);
        if (!res.success) {
          const msg = res.error.issues.map((i) => i.message).join("; ");
          expect(msg).not.toMatch(/received symbol/i);
        }
      }

      // Code Mode preprocessors reject cycles, sparse arrays, and forbidden own keys
      const cyclicNorm: Record<string, unknown> = {
        table: "s_users",
        column: "email",
        mode: "nfc",
      };
      cyclicNorm["self"] = cyclicNorm;
      expect(preprocessNormalizeToolInput(cyclicNorm)).toBe(
        INVALID_NORMALIZE_VALIDATE_INPUT,
      );
      expect(preprocessValidateToolInput(cyclicNorm)).toBe(
        INVALID_NORMALIZE_VALIDATE_INPUT,
      );

      const sparseArr: unknown[] = [];
      sparseArr[2] = "email";
      expect(
        preprocessNormalizeToolInput({
          table: "s_users",
          column: sparseArr,
          mode: "nfc",
        }),
      ).toBe(INVALID_NORMALIZE_VALIDATE_INPUT);
      expect(
        preprocessValidateToolInput({
          table: "s_users",
          column: sparseArr,
          pattern: "email",
        }),
      ).toBe(INVALID_NORMALIZE_VALIDATE_INPUT);

      const ownConstructorObj = Object.defineProperty(
        { table: "s_users", column: "email", mode: "nfc" },
        "constructor",
        { value: "evil", enumerable: true },
      );
      expect(preprocessNormalizeToolInput(ownConstructorObj)).toBe(
        INVALID_NORMALIZE_VALIDATE_INPUT,
      );
      expect(
        preprocessValidateToolInput(
          new Map<unknown, unknown>([
            ["table", "s_users"],
            ["column", "email"],
            ["pattern", "email"],
            ["prototype", "evil"],
          ]),
        ),
      ).toBe(INVALID_NORMALIZE_VALIDATE_INPUT);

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
