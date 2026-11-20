/**
 * Schema, Alias Normalization, & Dual-Schema Tests for SQLite Text Part 1
 *
 * Audits `RegexExtractSchema`, `RegexMatchSchema`, `RegexExtractValidationSchema`,
 * `RegexMatchValidationSchema`, `RegexExtractPostPreprocessSchema`,
 * `RegexMatchPostPreprocessSchema`, `preprocessRegexToolInput`, and exported
 * `getTextTools` JSON schemas for `sqlite_regex_extract` and `sqlite_regex_match`.
 */

import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  INVALID_REGEX_INPUT,
  RegexExtractCodeModeValidationSchema,
  RegexExtractPostPreprocessSchema,
  RegexExtractSchema,
  RegexExtractValidationSchema,
  RegexMatchCodeModeValidationSchema,
  RegexMatchOutputSchema,
  RegexMatchPostPreprocessSchema,
  RegexMatchSchema,
  RegexMatchValidationSchema,
  RegexReplaceOutputSchema,
  preprocessRegexDirectParams,
  preprocessRegexToolInput,
} from "../../../../src/adapters/sqlite/schemas/text/regex.js";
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

describe("Text Part 1 — Regex JSON Schema & Dual-Schema Contract", () => {
  it("exports strict non-clobbering input JSON schemas for RegexExtractSchema and RegexMatchSchema", () => {
    const extractJson = toJsonSchemaRecord(RegexExtractSchema);
    const matchJson = toJsonSchemaRecord(RegexMatchSchema);

    for (const [label, jsonSchema] of [
      ["RegexExtractSchema", extractJson],
      ["RegexMatchSchema", matchJson],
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
      expect(entries.length, `${label} property count`).toBe(42);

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

      for (const defaultFreeKey of [
        "groupIndex",
        "includeRowData",
        "limit",
        "invertMatch",
      ]) {
        const propDef = props[defaultFreeKey];
        if (isRecord(propDef)) {
          expect(
            propDef["default"],
            `${label}.${defaultFreeKey} should not inject default in registration schema`,
          ).toBeUndefined();
        }
      }
    }

    const extractProps = extractJson["properties"];
    const matchProps = matchJson["properties"];
    expect(isRecord(extractProps) && isRecord(matchProps)).toBe(true);
    if (isRecord(extractProps) && isRecord(matchProps)) {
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
        "pattern",
        "regex",
        "regexp",
        "expr",
        "expression",
        "flags",
        "regexFlags",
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
        "includeRowData",
        "includeRow",
        "returnRowData",
        "fullRow",
      ]) {
        expect(extractProps[key]).toBeDefined();
        expect(matchProps[key]).toBeDefined();
      }
      for (const extractKey of ["groupIndex", "group", "captureGroup", "index"]) {
        expect(extractProps[extractKey]).toBeDefined();
        expect(matchProps[extractKey]).toBeUndefined();
      }
      for (const matchKey of ["invertMatch", "invert", "negate", "not"]) {
        expect(matchProps[matchKey]).toBeDefined();
        expect(extractProps[matchKey]).toBeUndefined();
      }
    }
  });

  it("registers sqlite_regex_extract and sqlite_regex_match tools with valid input/output schemas", () => {
    const adapter = createTestAdapter();
    const tools = getTextTools(adapter);
    const extractTool = tools.find((t) => t.name === "sqlite_regex_extract");
    const matchTool = tools.find((t) => t.name === "sqlite_regex_match");

    expect(extractTool).toBeDefined();
    expect(matchTool).toBeDefined();
    if (!extractTool || !matchTool) {
      return;
    }

    expect(extractTool.inputSchema).toBe(RegexExtractSchema);
    expect(matchTool.inputSchema).toBe(RegexMatchSchema);
    expect(extractTool.outputSchema).toBe(RegexMatchOutputSchema);
    expect(matchTool.outputSchema).toBe(RegexMatchOutputSchema);

    const matchOutJson = toJsonSchemaRecord(RegexMatchOutputSchema);
    const replaceOutJson = toJsonSchemaRecord(RegexReplaceOutputSchema);
    expect(matchOutJson["type"]).toBe("object");
    expect(replaceOutJson["type"]).toBe("object");
  });
});

describe("Text Part 1 — Alias Normalization & Validation Idempotency", () => {
  it("applies expected defaults on RegexExtractValidationSchema and RegexMatchValidationSchema", () => {
    const extractParsed = RegexExtractValidationSchema.parse({
      table: "test_users",
      column: "email",
      pattern: "^([^@]+)@",
    });
    expect(extractParsed).toEqual({
      table: "test_users",
      column: "email",
      pattern: "^([^@]+)@",
      groupIndex: 0,
      includeRowData: true,
      limit: 100,
    });

    const matchParsed = RegexMatchValidationSchema.parse({
      table: "test_users",
      column: "email",
      pattern: "example\\.com$",
    });
    expect(matchParsed).toEqual({
      table: "test_users",
      column: "email",
      pattern: "example\\.com$",
      invertMatch: false,
      includeRowData: true,
      limit: 100,
    });
  });

  it("resolves all camelCase and snake_case aliases without primary keys", () => {
    const extractAliased = RegexExtractValidationSchema.parse({
      tableName: "test_users",
      columnName: "email",
      db: "temp",
      regex: "^([^@]+)@",
      regexFlags: "i",
      group: 1,
      includeRow: false,
      maxResults: 25,
      skip: 5,
      where: "id = 1",
    });
    expect(extractAliased).toEqual({
      table: "temp.test_users",
      column: "email",
      schema: "temp",
      pattern: "^([^@]+)@",
      flags: "i",
      groupIndex: 1,
      includeRowData: false,
      limit: 25,
      offset: 5,
      whereClause: "id = 1",
    });

    const extractAltAliases = RegexExtractValidationSchema.parse({
      tbl: "test_orders",
      col: "status",
      database: "main",
      regexp: "(pending)",
      captureGroup: 1,
      returnRowData: false,
      maxRows: 10,
      filter: "total = 100",
    });
    expect(extractAltAliases).toEqual({
      table: "main.test_orders",
      column: "status",
      schema: "main",
      pattern: "(pending)",
      groupIndex: 1,
      includeRowData: false,
      limit: 10,
      whereClause: "total = 100",
    });

    const matchAliased = RegexMatchValidationSchema.parse({
      name: "test_articles",
      field: "body",
      alias: "main",
      expr: "sqlite",
      invert: true,
      fullRow: false,
      topK: 15,
      condition: "id = 2",
    });
    expect(matchAliased).toEqual({
      table: "main.test_articles",
      column: "body",
      schema: "main",
      pattern: "sqlite",
      invertMatch: true,
      includeRowData: false,
      limit: 15,
      whereClause: "id = 2",
    });

    const extractCodeModeCoerced = RegexExtractCodeModeValidationSchema.parse({
      tbl: "test_orders",
      col: "status",
      database: "main",
      regexp: "(pending)",
      captureGroup: "1",
      returnRowData: "false",
      maxRows: "10",
      filter: "total = 100",
    });
    expect(extractCodeModeCoerced).toEqual(extractAltAliases);

    const matchSnakeCase = RegexMatchCodeModeValidationSchema.parse({
      table_name: "test_users",
      column_name: "email",
      expression: "test",
      regex_flags: "m",
      invert_match: "true",
      include_row_data: "0",
      max_results: 12,
      where_clause: "id = 3",
      group_index: undefined,
    });
    expect(matchSnakeCase).toEqual({
      table: "test_users",
      column: "email",
      pattern: "test",
      flags: "m",
      invertMatch: true,
      includeRowData: false,
      limit: 12,
      whereClause: "id = 3",
    });

    expect(() =>
      RegexMatchValidationSchema.parse({
        table_name: "test_users",
        column_name: "email",
        expression: "test",
      }),
    ).toThrow();

    expect(() =>
      RegexExtractValidationSchema.parse({
        tbl: "test_orders",
        col: "status",
        regexp: "(pending)",
        captureGroup: "1",
        returnRowData: "false",
        maxRows: "10",
      }),
    ).toThrow();

    const columnArrayDirect = RegexMatchValidationSchema.parse({
      table: "test_users",
      columns: ["email"],
      pattern: ".*",
      negate: true,
    });
    expect(columnArrayDirect.column).toBe("email");
    expect(columnArrayDirect.invertMatch).toBe(true);

    const columnArrayCodeMode = RegexMatchCodeModeValidationSchema.parse({
      table: "test_users",
      columns: ["email"],
      pattern: ".*",
      negate: 1,
    });
    expect(columnArrayCodeMode.column).toBe("email");
    expect(columnArrayCodeMode.invertMatch).toBe(true);

    const indexAlias = RegexExtractValidationSchema.parse({
      table: "test_users",
      cols: ["email"],
      pattern: "(.*)",
      index: 0,
    });
    expect(indexAlias.column).toBe("email");
    expect(indexAlias.groupIndex).toBe(0);

    const notAlias = RegexMatchValidationSchema.parse({
      table: "test_users",
      fields: ["email"],
      pattern: ".*",
      not: true,
    });
    expect(notAlias.column).toBe("email");
    expect(notAlias.invertMatch).toBe(true);
  });

  it("gives primary canonical keys precedence over aliases and falls back when primary is null/undefined", () => {
    const primaryWins = RegexExtractValidationSchema.parse({
      table: "primary_tbl",
      tableName: "alias_tbl",
      column: "primary_col",
      columnName: "alias_col",
      pattern: "^(primary)",
      regex: "^(alias)",
      groupIndex: 0,
      group: 2,
    });
    expect(primaryWins.table).toBe("primary_tbl");
    expect(primaryWins.column).toBe("primary_col");
    expect(primaryWins.pattern).toBe("^(primary)");
    expect(primaryWins.groupIndex).toBe(0);

    const nullFallsBack = RegexMatchValidationSchema.parse({
      table: null,
      tableName: "test_users",
      column: null,
      columnName: "email",
      pattern: null,
      regex: "^a",
      invertMatch: null,
      invert: true,
      limit: null,
      maxRows: 40,
      includeRowData: null,
      includeRow: false,
    });
    expect(nullFallsBack).toEqual({
      table: "test_users",
      column: "email",
      pattern: "^a",
      invertMatch: true,
      limit: 40,
      includeRowData: false,
    });
  });

  it("normalizes numbers, BigInt, -0, string booleans, blank flags, JSON conditions, and dotted column gating", () => {
    const directStrict = RegexExtractValidationSchema.parse({
      table: "test_users",
      column: "email",
      pattern: "^(a)",
      flags: "   ",
      groupIndex: 0,
      limit: 30,
      offset: 0,
      includeRowData: false,
      conditions: [
        { column: "id", operator: ">", value: 1 },
        { column: "id", operator: "<", value: 10 },
      ],
    });
    expect(directStrict.flags).toBeUndefined();
    expect(directStrict.groupIndex).toBe(0);
    expect(directStrict.limit).toBe(30);
    expect(directStrict.offset).toBe(0);
    expect(directStrict.includeRowData).toBe(false);
    expect(directStrict.conditions).toEqual([
      { column: "id", operator: ">", value: 1 },
      { column: "id", operator: "<", value: 10 },
    ]);

    const directOmittedTableCol = RegexExtractValidationSchema.parse({
      column: "test_users.email",
      pattern: "^(a)",
    });
    expect(directOmittedTableCol.table).toBe("test_users");
    expect(directOmittedTableCol.column).toBe("email");

    expect(
      preprocessRegexDirectParams(
        { table: new Set(["test_users"]), column: "email", pattern: "a" },
        "regexMatch",
      ),
    ).toBe(INVALID_REGEX_INPUT);

    expect(() =>
      RegexExtractValidationSchema.parse({
        table: "test_users",
        column: "email",
        pattern: "^(a)",
        limit: BigInt(30),
        includeRowData: "FALSE",
      }),
    ).toThrow();

    const coerced = RegexExtractCodeModeValidationSchema.parse({
      table: "test_users",
      column: "email",
      pattern: "^(a)",
      flags: "   ",
      groupIndex: -0,
      limit: BigInt(30),
      offset: 0,
      includeRowData: "FALSE",
      conditions:
        '[{"column":"id","operator":">","value":1},{"column":"id","operator":"<","value":10}]',
    });
    expect(coerced.flags).toBeUndefined();
    expect(Object.is(coerced.groupIndex, 0)).toBe(true);
    expect(coerced.limit).toBe(30);
    expect(coerced.offset).toBe(0);
    expect(coerced.includeRowData).toBe(false);
    expect(coerced.conditions).toEqual([
      { column: "id", operator: ">", value: 1 },
      { column: "id", operator: "<", value: 10 },
    ]);

    const singleSetCol = RegexMatchCodeModeValidationSchema.parse({
      table: new Set(["test_users"]),
      columns: new Set(["email"]),
      pattern: "a",
      columnNames: undefined,
    });
    expect(singleSetCol.table).toBe("test_users");
    expect(singleSetCol.column).toBe("email");
  });

  it("preserves idempotency under double preprocessRegexToolInput application", () => {
    const raw = {
      tableName: "test_users",
      col: "email",
      regex: "^([^@]+)@",
      regexFlags: "i",
      group: "1",
      maxRows: 50,
      skip: 10,
      includeRow: "false",
      where: "id > 0",
    };

    const once = preprocessRegexToolInput(raw, "sqlite_regex_extract");
    const twice = preprocessRegexToolInput(once, "sqlite_regex_extract");
    expect(twice).toEqual(once);
    expect(RegexExtractPostPreprocessSchema.parse(once)).toEqual(
      RegexExtractPostPreprocessSchema.parse(twice),
    );

    const matchOnce = preprocessRegexToolInput(
      { tableName: "test_users", col: "email", regex: "a", invert: "true" },
      "sqlite_regex_match",
    );
    const matchTwice = preprocessRegexToolInput(matchOnce, "sqlite_regex_match");
    expect(matchTwice).toEqual(matchOnce);
    expect(RegexMatchPostPreprocessSchema.parse(matchOnce)).toEqual(
      RegexMatchPostPreprocessSchema.parse(matchTwice),
    );
  });

  it("allows invalid regex patterns and flags through Zod so handlers return INVALID_REGEX_PATTERN", () => {
    const inlineFlag = RegexExtractValidationSchema.parse({
      table: "test_users",
      column: "email",
      pattern: "(?i)example",
    });
    expect(inlineFlag.pattern).toBe("(?i)example");

    const invalidGroup = RegexMatchValidationSchema.parse({
      table: "test_users",
      column: "email",
      pattern: "[unclosed",
      flags: "xyz",
    });
    expect(invalidGroup.pattern).toBe("[unclosed");
    expect(invalidGroup.flags).toBe("xyz");
  });
});

describe("Text Part 1 — Strict Boundaries & Non-Plain Object Rejections", () => {
  it("rejects non-plain JS objects top-level and inside nested fields", () => {
    for (const nonPlain of [
      new Date(),
      /abc/i,
      new Uint8Array([1, 2]),
      new ArrayBuffer(8),
    ]) {
      expect(preprocessRegexToolInput(nonPlain, "sqlite_regex_extract")).toBe(
        INVALID_REGEX_INPUT,
      );
      expect(() => RegexExtractValidationSchema.parse(nonPlain)).toThrow();
      expect(() =>
        RegexExtractValidationSchema.parse({
          table: nonPlain,
          column: "email",
          pattern: "a",
        }),
      ).toThrow();
      expect(() =>
        RegexMatchValidationSchema.parse({
          table: "test_users",
          column: "email",
          pattern: "a",
          conditions: [nonPlain],
        }),
      ).toThrow();
    }
  });

  it("rejects unknown keys and cross-tool parameters via .strict()", () => {
    expect(() =>
      RegexExtractValidationSchema.parse({
        table: "test_users",
        column: "email",
        pattern: "a",
        bogus: 1,
      }),
    ).toThrow();

    expect(() =>
      RegexExtractValidationSchema.parse({
        table: "test_users",
        column: "email",
        pattern: "a",
        invertMatch: true,
      }),
    ).toThrow();

    expect(() =>
      RegexMatchValidationSchema.parse({
        table: "test_users",
        column: "email",
        pattern: "a",
        groupIndex: 1,
      }),
    ).toThrow();

    expect(() =>
      RegexMatchValidationSchema.parse({
        table: "test_users",
        column: "email",
        pattern: "a",
        group: 1,
      }),
    ).toThrow();
  });

  it("rejects empty/whitespace strings, out-of-range bounds, oversized BigInt, and empty conditions", () => {
    const invalidExtractInputs: unknown[] = [
      { table: "", column: "email", pattern: "a" },
      { table: "   ", column: "email", pattern: "a" },
      { table: "test_users", column: "", pattern: "a" },
      { table: "test_users", column: "email", pattern: "" },
      { table: "test_users", column: "email", pattern: "a".repeat(201) },
      { table: "test_users", column: "email", pattern: "a", flags: "gimsuymore1" },
      { table: "test_users", column: "email", pattern: "a", whereClause: "   " },
      { table: "test_users", column: "email", pattern: "a", where: "" },
      { table: "test_users", column: "email", pattern: "a", limit: 0 },
      { table: "test_users", column: "email", pattern: "a", limit: 1001 },
      { table: "test_users", column: "email", pattern: "a", limit: 5.5 },
      {
        table: "test_users",
        column: "email",
        pattern: "a",
        limit: Number.POSITIVE_INFINITY,
      },
      { table: "test_users", column: "email", pattern: "a", offset: -1 },
      { table: "test_users", column: "email", pattern: "a", groupIndex: -1 },
      {
        table: "test_users",
        column: "email",
        pattern: "a",
        limit: 9007199254740993n,
      },
      { table: "test_users", column: "email", pattern: "a", conditions: [] },
      { table: "main.test_users", column: "email", pattern: "" },
      { schema: "main", table: "test_users", column: "email", pattern: "" },
      { table: "main.test_users", column: "email" },
      { table: "dot.test", column: "my.col", pattern: "" },
      { table: "dot.test", column: "my.col", regex: "" },
      { table: "dot.test", column: "my.col" },
    ];

    for (const invalid of invalidExtractInputs) {
      expect(
        () => RegexExtractValidationSchema.parse(invalid),
        JSON.stringify(invalid, (_k, v) =>
          typeof v === "bigint" ? `${v.toString()}n` : v,
        ),
      ).toThrow();
    }

    for (const invalidMatch of [
      { table: "main.test_users", column: "email", pattern: "" },
      { schema: "main", table: "test_users", column: "email", pattern: "" },
      { table: "main.test_users", column: "email" },
      { table: "dot.test", column: "my.col", pattern: "" },
      { table: "dot.test", column: "my.col", regex: "" },
      { table: "dot.test", column: "my.col" },
    ]) {
      expect(() => RegexMatchValidationSchema.parse(invalidMatch)).toThrow();
    }

    // Registration schemas must forward domain boundaries to handler validation
    for (const boundaryPayload of [
      { table: "test_users", column: "email", pattern: "a", limit: 0 },
      { table: "test_users", column: "email", pattern: "a", limit: 1001 },
      { table: "test_users", column: "email", pattern: "a", limit: 1.5 },
      { table: "test_users", column: "email", pattern: "a", offset: -1 },
      {
        table: "test_users",
        column: "email",
        pattern: "a",
        flags: "gimsuygimsu",
      },
      { table: "test_users", column: "email", pattern: "a", conditions: [] },
      {
        table: "test_users",
        column: "email",
        pattern: "a",
        conditions: [{ column: "id", operator: "BOGUS", value: 1 }],
      },
    ]) {
      expect(RegexMatchSchema.safeParse(boundaryPayload).success).toBe(true);
      expect(RegexExtractSchema.safeParse(boundaryPayload).success).toBe(true);
    }
    expect(
      RegexExtractSchema.safeParse({
        table: "test_users",
        column: "email",
        pattern: "a",
        groupIndex: -1,
      }).success,
    ).toBe(true);
  });

  it("never leaks 'received symbol' on sentinel rejections and rejects cycles, sparse arrays, and own constructor/prototype keys", () => {
    const schemas = [
      RegexExtractValidationSchema,
      RegexMatchValidationSchema,
      RegexExtractCodeModeValidationSchema,
      RegexMatchCodeModeValidationSchema,
    ] as const;

    const cyclic: Record<string, unknown> = {
      table: "test_users",
      column: "email",
      pattern: "a",
    };
    cyclic["conditions"] = cyclic;

    const sparseConditions: unknown[] = [];
    sparseConditions[1] = { column: "id", operator: "=", value: 1 };

    const ownConstructor = Object.defineProperty(
      { table: "test_users", column: "email", pattern: "a" },
      "constructor",
      { value: {}, enumerable: true, configurable: true },
    );
    const ownPrototype = Object.defineProperty(
      { table: "test_users", column: "email", pattern: "a" },
      "prototype",
      { value: {}, enumerable: true, configurable: true },
    );

    for (const schema of schemas) {
      for (const dirty of [
        new Date(),
        cyclic,
        {
          table: "test_users",
          column: "email",
          pattern: "a",
          conditions: sparseConditions,
        },
        ownConstructor,
        ownPrototype,
      ]) {
        const res = schema.safeParse(dirty);
        expect(res.success).toBe(false);
        if (!res.success) {
          const msg = res.error.issues.map((i) => i.message).join("; ");
          expect(msg).not.toMatch(/received symbol/i);
        }
      }

      // Shared acyclic references remain valid
      const sharedCond = { column: "id", operator: "=", value: 1 };
      const sharedRes = schema.safeParse({
        table: "test_users",
        column: "email",
        pattern: "a",
        conditions: [sharedCond, sharedCond],
      });
      expect(sharedRes.success).toBe(true);
    }
  });
});
