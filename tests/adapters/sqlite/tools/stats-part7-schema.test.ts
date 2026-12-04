/**
 * Stats Part 7 Schema & Preprocess Contract Tests
 *
 * Synchronous Zod schema and preprocessing tests for `sqlite_stats_hypothesis`,
 * `sqlite_window_row_number`, and `sqlite_stats_windowRowNumber`
 * (`HypothesisSchema` / `HypothesisValidationSchema` and
 * `WindowRowNumberSchema` / `RowNumberSchema` / `WindowRowNumberValidationSchema`):
 * - Top-level ZodObject JSON Schema exposure (`additionalProperties: false`, field descriptions,
 *   no required lock-in, and no field-level `default` clobbering)
 * - Pre-parse + validation idempotency across aliases, `null` fallbacks, snake_case, and tuples
 * - `Map`, `Set`, tuple, CSV/JSON `columns`, `direction` modifier, and omitted-`table` promotion
 * - Boundary rejection (`limit < 1` or `> 1000`, `offset < 0`, `selectColumns: []`, hex strings,
 *   invalid `testType`, invalid `columns` arity, unknown keys)
 * - Non-plain JS object (`Date`, `RegExp`, `Uint8Array`, `ArrayBuffer`) rejection
 */

import { describe, it, expect } from "vitest";
import { z } from "zod";
import {
  HypothesisCodeModeValidationSchema,
  HypothesisSchema,
  HypothesisValidationSchema,
} from "../../../../src/adapters/sqlite/schemas/stats.js";
import {
  WindowRowNumberCodeModeValidationSchema,
  WindowRowNumberSchema,
  WindowRowNumberValidationSchema,
} from "../../../../src/adapters/sqlite/schemas/stats/advanced.js";
import { WindowRankCodeModeValidationSchema } from "../../../../src/adapters/sqlite/schemas/stats/window-rank.js";
import {
  RowNumberCodeModeValidationSchema,
  RowNumberSchema,
  RowNumberValidationSchema,
} from "../../../../src/adapters/sqlite-native/tools/window/schemas.js";
import { isRecord } from "../../../../src/utils/type-guards.js";

function assertNoDefaultOrNullSchema(node: unknown, path = "root"): void {
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) {
      assertNoDefaultOrNullSchema(node[i], `${path}[${String(i)}]`);
    }
    return;
  }
  if (!isRecord(node)) {
    return;
  }
  expect(
    "default" in node,
    `Schema node at ${path} must not define a default`,
  ).toBe(false);
  expect(
    node["type"] === "null",
    `Schema node at ${path} must not allow null type`,
  ).toBe(false);
  if (Array.isArray(node["type"])) {
    expect(
      node["type"].includes("null"),
      `Schema node at ${path} must not include null type`,
    ).toBe(false);
  }
  for (const [key, value] of Object.entries(node)) {
    assertNoDefaultOrNullSchema(value, `${path}.${key}`);
  }
}

describe("Stats Tools Part 7 (Dual Schema & Preprocess Contract)", () => {
  it("should expose full MCP JSON Schema properties, descriptions, additionalProperties: false, and no default clobbering", () => {
    expect(HypothesisSchema._zod.def.type).toBe("object");
    expect(WindowRowNumberSchema._zod.def.type).toBe("object");
    expect(RowNumberSchema).toBe(WindowRowNumberSchema);
    expect(RowNumberValidationSchema).toBe(WindowRowNumberValidationSchema);
    expect(RowNumberCodeModeValidationSchema).toBe(
      WindowRowNumberCodeModeValidationSchema,
    );

    const hypJson = z.toJSONSchema(HypothesisSchema, { io: "input" });
    assertNoDefaultOrNullSchema(hypJson);
    expect(hypJson.type).toBe("object");
    expect(hypJson.additionalProperties).toBe(false);
    expect(hypJson.required).toBeUndefined();
    expect(Object.keys(hypJson.properties ?? {}).length).toBe(43);

    for (const noDefaultKey of ["testType", "expectedMean", "mu"]) {
      const prop = isRecord(hypJson.properties)
        ? hypJson.properties[noDefaultKey]
        : undefined;
      expect(
        isRecord(prop) && "default" in prop,
        `HypothesisSchema '${noDefaultKey}' must not define a pre-parse default`,
      ).toBe(false);
    }

    for (const [propName, propDef] of Object.entries(
      hypJson.properties ?? {},
    )) {
      expect(
        isRecord(propDef) &&
          typeof propDef["description"] === "string" &&
          propDef["description"].trim().length > 0,
        `HypothesisSchema property '${propName}' must have a description`,
      ).toBe(true);
    }

    const rnJson = z.toJSONSchema(WindowRowNumberSchema, { io: "input" });
    assertNoDefaultOrNullSchema(rnJson);
    expect(rnJson.type).toBe("object");
    expect(rnJson.additionalProperties).toBe(false);
    expect(rnJson.required).toBeUndefined();
    expect(Object.keys(rnJson.properties ?? {}).length).toBe(52);

    for (const noDefaultKey of ["limit", "n", "top", "offset"]) {
      const prop = isRecord(rnJson.properties)
        ? rnJson.properties[noDefaultKey]
        : undefined;
      expect(
        isRecord(prop) && "default" in prop,
        `WindowRowNumberSchema '${noDefaultKey}' must not define a pre-parse default`,
      ).toBe(false);
    }

    for (const [propName, propDef] of Object.entries(
      rnJson.properties ?? {},
    )) {
      expect(
        isRecord(propDef) &&
          typeof propDef["description"] === "string" &&
          propDef["description"].trim().length > 0,
        `WindowRowNumberSchema property '${propName}' must have a description`,
      ).toBe(true);
    }
  });

  it("should preserve Direct MCP idempotency while gating Code Mode coercions and containers", () => {
    for (const directHyp of [
      {
        tableName: "sales",
        col: "price",
        test: "ttest_one",
        mu: 25,
      },
      {
        tbl: "sales",
        col1: "price",
        col2: "quantity",
        type: "ttest_two",
        db: "main",
        where: "price >= 10",
      },
      {
        name: "sales",
        valueColumn: "price",
        groupBy: "category",
        testType: "ttest_two",
        database: "main",
        condition: { category: "office" },
      },
      {
        table: "sales",
        columns: ["category", "status"],
        test: "chi_square",
      },
      {
        table: null,
        tableName: "sales",
        column: null,
        targetColumn: "price",
        expectedMean: null,
        hypothesizedMean: 12.5,
        testType: null,
        type: "ttest_one",
        schema: null,
        alias: "main",
        whereClause: null,
      },
      { column: "sales.price", testType: "ttest_one", targetMean: 0 },
    ]) {
      const preParsed = HypothesisSchema.parse(directHyp);
      expect(HypothesisValidationSchema.parse(preParsed)).toEqual(
        HypothesisValidationSchema.parse(directHyp),
      );
    }

    // Direct MCP rejects Code Mode synonyms, string numbers, BigInts, snake_case, containers, and dotted table splitting
    for (const codeModeOnlyHyp of [
      { tableName: "sales", col: "price", test: "one_sample_ttest", mu: 25 },
      { table: "sales", column: "price", testType: "ttest_one", mean: "15" },
      { table: "sales", column: "price", testType: "ttest_one", mean: 15n },
      { table: "sales.price", testType: "ttest_one" },
      {
        table_name: "sales",
        target_column: "price",
        group_by_column: "category",
        test_type: "two_sample_t",
      },
      new Map<string, unknown>([
        ["table", ["main", "sales"]],
        ["column", new Set(["price"])],
        ["test_type", "ttest_one"],
      ]),
    ]) {
      expect(
        HypothesisValidationSchema.safeParse(codeModeOnlyHyp).success,
      ).toBe(false);
    }

    // Code Mode schemas retain full synonym/container/snake_case/dotted-table parity
    expect(
      HypothesisCodeModeValidationSchema.parse({
        tableName: "sales",
        col: "price",
        test: "one_sample_ttest",
        mu: "15",
      }),
    ).toEqual({
      table: "sales",
      column: "price",
      testType: "ttest_one",
      expectedMean: 15,
    });

    expect(
      HypothesisCodeModeValidationSchema.parse({
        table_name: "sales",
        target_column: "price",
        group_by_column: "category",
        test_type: "two_sample_t",
        where_clause: "id > 0",
      }),
    ).toEqual({
      table: "sales",
      column: "price",
      groupColumn: "category",
      testType: "ttest_two",
      whereClause: "id > 0",
    });

    expect(
      HypothesisCodeModeValidationSchema.parse(
        new Map<string, unknown>([
          ["table", ["main", "sales"]],
          ["column", new Set(["price"])],
          ["test_type", "ttest_one"],
          ["hypothesized_mean", 50],
        ]),
      ),
    ).toEqual({
      schema: "main",
      table: "sales",
      column: "price",
      testType: "ttest_one",
      expectedMean: 50,
    });

    for (const directRn of [
      { tableName: "sales", sortBy: "price DESC", n: 5 },
      {
        tbl: "sales",
        orderColumn: "price",
        direction: "DESC",
        partitionColumn: "category",
        includeColumns: ["id", "price"],
        maxRows: 35,
        skip: 2,
        db: "main",
        where: "price >= 10",
      },
      {
        table: null,
        tableName: "sales",
        orderBy: null,
        column: "price ASC",
        partitionBy: null,
        groupBy: "category",
        selectColumns: null,
        cols: ["id", "category"],
        limit: null,
        top: 12,
        offset: null,
        pageOffset: 4,
        schema: null,
        alias: "main",
        whereClause: null,
      },
      { orderBy: "sales.price DESC", max: 6 },
    ]) {
      const preParsed = WindowRowNumberSchema.parse(directRn);
      expect(WindowRowNumberValidationSchema.parse(preParsed)).toEqual(
        WindowRowNumberValidationSchema.parse(directRn),
      );
    }

    // Direct MCP rejects Code Mode containers, CSV lists, string ints, snake_case, and dotted table splitting
    for (const codeModeOnlyRn of [
      { table: "sales.price DESC", count: 8 },
      { table: "sales", orderBy: ["price DESC", "id ASC"] },
      { table: "sales", orderBy: "price", partitionBy: ["category", "region"] },
      { table: "sales", orderBy: "price", includeColumns: "id, price" },
      { table: "sales", orderBy: "price", limit: "40" },
      { table: "sales", orderBy: "price", offset: 5n },
      { table: "sales", orderBy: "price", dir: "'asc'" },
      { table_name: "sales", order_by: "price" },
    ]) {
      expect(
        WindowRowNumberValidationSchema.safeParse(codeModeOnlyRn).success,
      ).toBe(false);
    }

    expect(
      WindowRowNumberCodeModeValidationSchema.parse({
        table: "sales.price DESC",
        count: 8,
      }),
    ).toEqual({
      table: "sales",
      orderBy: "price DESC",
      limit: 8,
    });

    expect(
      WindowRowNumberCodeModeValidationSchema.parse({
        table_name: "sales",
        order_column: "price",
        order_direction: "DESC NULLS LAST",
        partition_by: ["category", "region"],
        include_columns: "id, price",
        max_rows: 40,
        page_offset: 5,
        where_clause: "id > 0",
      }),
    ).toEqual({
      table: "sales",
      orderBy: "price DESC NULLS LAST",
      partitionBy: "category, region",
      selectColumns: ["id", "price"],
      limit: 40,
      offset: 5,
      whereClause: "id > 0",
    });
  });

  it("should reject boundary violations, unknown keys, and non-plain JS objects", () => {
    for (const badHyp of [
      {},
      { table: "sales", column: "price" },
      { table: "sales", column: "price", testType: "anova" },
      { table: "sales", column: "price", testType: "ttest_one", expectedMean: "0x10" },
      { table: "sales", columns: ["a", "b"], testType: "ttest_one" },
      { table: "sales", columns: ["a", "b", "c", "d"], testType: "ttest_two" },
      { table: "sales", column: "price", testType: "ttest_one", unknownKey: 1 },
      new Date(),
      /regex/,
      new Uint8Array([1, 2]),
      new ArrayBuffer(8),
      { table: new Date(), column: "price", testType: "ttest_one" },
      { table: "sales", column: "price", testType: "ttest_one", expectedMean: new Date() },
    ]) {
      expect(
        () => HypothesisValidationSchema.parse(badHyp),
        `Expected HypothesisValidationSchema to reject ${String(badHyp)}`,
      ).toThrow();
    }

    expect(() =>
      HypothesisSchema.parse({
        table: "sales",
        column: "price",
        testType: "ttest_one",
        unexpectedParam: true,
      }),
    ).toThrow();

    for (const badRn of [
      {},
      { table: "sales" },
      { orderBy: "price" },
      { table: "sales", orderBy: "price", limit: 0 },
      { table: "sales", orderBy: "price", limit: 1001 },
      { table: "sales", orderBy: "price", limit: "0x10" },
      { table: "sales", orderBy: "price", offset: -1 },
      { table: "sales", orderBy: "price", selectColumns: [] },
      { table: "sales", orderBy: "price", selectColumns: "   " },
      { table: "sales", orderBy: "price", unknownKey: 1 },
      new Date(),
      /regex/,
      new Uint8Array([1, 2]),
      new ArrayBuffer(8),
      { table: "sales", orderBy: new Date() },
      { table: "sales", orderBy: "price", direction: new Date() },
    ]) {
      expect(
        () => WindowRowNumberValidationSchema.parse(badRn),
        `Expected WindowRowNumberValidationSchema to reject ${String(badRn)}`,
      ).toThrow();
    }

    expect(() =>
      WindowRowNumberSchema.parse({
        table: "sales",
        orderBy: "price",
        unexpectedParam: true,
      }),
    ).toThrow();

    // Symbol-leak regressions: invalid `columns` and `direction` emit field errors without `received symbol`
    for (const [schemaName, schema, badInput] of [
      [
        "HypothesisValidationSchema (ttest_one columns)",
        HypothesisValidationSchema,
        { table: "sales", columns: ["a", "b"], testType: "ttest_one" },
      ],
      [
        "HypothesisValidationSchema (empty columns)",
        HypothesisValidationSchema,
        { table: "sales", columns: [], testType: "ttest_one" },
      ],
      [
        "HypothesisValidationSchema (3 columns)",
        HypothesisValidationSchema,
        { table: "sales", columns: ["a", "b", "c"], testType: "ttest_two" },
      ],
      [
        "HypothesisCodeModeValidationSchema (ttest_one columns)",
        HypothesisCodeModeValidationSchema,
        { table: "sales", columns: ["a", "b"], testType: "ttest_one" },
      ],
      [
        "WindowRowNumberValidationSchema (SIDEWAYS direction)",
        WindowRowNumberValidationSchema,
        { table: "sales", orderBy: "price", direction: "SIDEWAYS" },
      ],
      [
        "WindowRowNumberCodeModeValidationSchema (SIDEWAYS direction)",
        WindowRowNumberCodeModeValidationSchema,
        { table: "sales", orderBy: "price", direction: "SIDEWAYS" },
      ],
      [
        "HypothesisValidationSchema (non-plain Date)",
        HypothesisValidationSchema,
        new Date(),
      ],
      [
        "HypothesisCodeModeValidationSchema (dirty Symbol)",
        HypothesisCodeModeValidationSchema,
        { table: "sales", column: Symbol("bad"), testType: "ttest_one" },
      ],
      [
        "WindowRowNumberValidationSchema (non-plain Date)",
        WindowRowNumberValidationSchema,
        new Date(),
      ],
      [
        "WindowRowNumberCodeModeValidationSchema (dirty Symbol)",
        WindowRowNumberCodeModeValidationSchema,
        { table: "sales", orderBy: Symbol("bad") },
      ],
      [
        "HypothesisValidationSchema (blank canonical override)",
        HypothesisValidationSchema,
        { table: "sales", column: "", col: "price", testType: "ttest_one" },
      ],
      [
        "WindowRowNumberValidationSchema (blank canonical override)",
        WindowRowNumberValidationSchema,
        { table: "sales", orderBy: "   ", column: "price" },
      ],
    ] as const) {
      const parsed = schema.safeParse(badInput);
      expect(parsed.success, `Expected ${schemaName} to reject`).toBe(false);
      if (!parsed.success) {
        const msg = parsed.error.issues.map((i) => i.message).join("; ");
        expect(msg, `${schemaName} must not leak symbol`).not.toContain(
          "received symbol",
        );
      }
    }
  });

  it("should reject blank canonical/alias overrides, dirty containers, prototype pollution keys, cycles, and top-level primitives in both modes", () => {
    for (const blankHyp of [
      { table: "   ", tableName: "sales", column: "price", testType: "ttest_one" },
      { table: "sales", column: "   ", col: "price", testType: "ttest_one" },
      { column: "   ", col: "sales.price", testType: "ttest_one" },
      {
        column: "   ",
        columns: ["sales.price", "sales.quantity"],
        testType: "ttest_two",
      },
      {
        column2: "   ",
        col2: "sales.quantity",
        column: "price",
        table: "sales",
        testType: "ttest_two",
      },
      {
        groupColumn: "   ",
        groupBy: "sales.category",
        column: "price",
        table: "sales",
        testType: "chi_square",
      },
      { table: "sales", column: "price", testType: "   ", test: "ttest_one" },
      { table: "sales", column: '""', testType: "ttest_one" },
      { table: "sales", columns: ['""', "price"], testType: "ttest_two" },
      {
        table: "sales",
        column: "price",
        column2: "quantity",
        cols: ['""', "quantity"],
        testType: "ttest_two",
      },
      { table: '""', column: "price", testType: "ttest_one" },
    ]) {
      expect(
        HypothesisValidationSchema.safeParse(blankHyp).success,
        `Expected HypothesisValidationSchema to reject ${JSON.stringify(blankHyp)}`,
      ).toBe(false);
    }

    expect(
      HypothesisValidationSchema.parse({
        table: "sales",
        column: "price",
        testType: "ttest_one",
        schema: "   ",
        db: "main",
      }).schema,
    ).toBe("   ");

    for (const blankRn of [
      { table: "   ", tableName: "sales", orderBy: "price" },
      { table: "sales", orderBy: "   ", col: "price" },
      { orderBy: "   ", col: "sales.price" },
      { orderBy: "   ", orderColumn: "sales.price", direction: "DESC" },
      {
        table: "sales",
        orderBy: "price",
        partitionBy: "   ",
        groupBy: "category",
      },
      { table: "sales", orderBy: '""' },
      { table: '""', orderBy: "price" },
      { table: "sales", orderBy: "price", partitionBy: '""' },
      { table: "sales", orderBy: "price", selectColumns: ['""'] },
      {
        table: "sales",
        orderBy: "price",
        selectColumns: ["id"],
        cols: ['""'],
      },
    ]) {
      expect(
        WindowRowNumberValidationSchema.safeParse(blankRn).success,
        `Expected WindowRowNumberValidationSchema to reject ${JSON.stringify(blankRn)}`,
      ).toBe(false);
    }

    expect(
      WindowRowNumberValidationSchema.parse({
        table: "sales",
        orderBy: "price",
        schema: "   ",
        db: "main",
      }).schema,
    ).toBe("   ");

    const symKeyObj = {
      table: "sales",
      column: "price",
      testType: "ttest_one",
      orderBy: "price",
      [Symbol("k")]: 1,
    };
    const ownProtoObj: Record<string, unknown> = {
      table: "sales",
      column: "price",
      testType: "ttest_one",
      orderBy: "price",
    };
    Object.defineProperty(ownProtoObj, "__proto__", {
      value: { polluted: true },
      enumerable: true,
      configurable: true,
    });
    class CustomBox {
      table = "sales";
      column = "price";
      orderBy = "price";
    }
    const dirtyArr = Object.assign(["sales", "price"], { extra: true });
    const dirtySet = Object.assign(new Set(["sales", "price"]), { extra: true });
    const dirtyMap = Object.assign(
      new Map<string, unknown>([
        ["table", "sales"],
        ["column", "price"],
      ]),
      { extra: true },
    );
    const sparseConds: unknown[] = [];
    sparseConds[1] = { column: "id", operator: "=", value: 1 };
    const sparseCols: unknown[] = [];
    sparseCols[1] = "price";
    const cyclicObj: Record<string, unknown> = {
      table: "sales",
      column: "price",
      testType: "ttest_one",
      orderBy: "price",
    };
    cyclicObj["conditions"] = cyclicObj;

    const dirtyPayloads: unknown[] = [
      null,
      undefined,
      123,
      "sales",
      new Error("boom"),
      new URL("https://example.com"),
      new CustomBox(),
      Object.create({ table: "sales", column: "price", orderBy: "price" }),
      dirtyArr,
      dirtySet,
      dirtyMap,
      symKeyObj,
      ownProtoObj,
      {
        table: "sales",
        column: "price",
        testType: "ttest_one",
        orderBy: "price",
        constructor: "polluted",
      },
      {
        table: "sales",
        column: "price",
        testType: "ttest_one",
        orderBy: "price",
        prototype: "polluted",
      },
      {
        table: "sales",
        column: "price",
        testType: "ttest_one",
        orderBy: "price",
        conditions: sparseConds,
      },
      {
        table: "sales",
        columns: sparseCols,
        testType: "ttest_two",
        orderBy: "price",
        selectColumns: sparseCols,
      },
      cyclicObj,
    ];

    for (const bad of dirtyPayloads) {
      for (const [label, schema] of [
        ["HypothesisValidationSchema", HypothesisValidationSchema],
        [
          "HypothesisCodeModeValidationSchema",
          HypothesisCodeModeValidationSchema,
        ],
        ["WindowRowNumberValidationSchema", WindowRowNumberValidationSchema],
        [
          "WindowRowNumberCodeModeValidationSchema",
          WindowRowNumberCodeModeValidationSchema,
        ],
      ] as const) {
        const res = schema.safeParse(bad);
        expect(res.success, `${label} should reject dirty input`).toBe(false);
        if (!res.success) {
          const msg = res.error.issues.map((i) => i.message).join("; ");
          expect(msg, `${label} must not leak symbol`).not.toContain(
            "received symbol",
          );
        }
      }
    }

    // Shared non-cyclic DAG conditions remain valid
    const sharedCond = { column: "id", operator: "=", value: 1 };
    expect(
      HypothesisValidationSchema.safeParse({
        table: "sales",
        column: "price",
        testType: "ttest_one",
        conditions: [sharedCond, sharedCond],
      }).success,
    ).toBe(true);
    expect(
      WindowRowNumberValidationSchema.safeParse({
        table: "sales",
        orderBy: "price",
        conditions: [sharedCond, sharedCond],
      }).success,
    ).toBe(true);

    expect(Object.getOwnPropertyDescriptor(Object.prototype, "polluted")).toBe(
      undefined,
    );
  });

  it("promotes positional orderBy and partitionBy when trailing Code Mode options carry explicit undefined keys", () => {
    const rn3 = WindowRowNumberCodeModeValidationSchema.parse([
      "orders",
      "amount",
      { orderBy: undefined, limit: 5 },
    ]);
    expect(rn3.table).toBe("orders");
    expect(rn3.orderBy).toBe("amount");
    expect(rn3.limit).toBe(5);

    const rn4 = WindowRowNumberCodeModeValidationSchema.parse([
      "orders",
      "amount",
      "region",
      { orderBy: undefined, partitionBy: undefined, limit: 5 },
    ]);
    expect(rn4.orderBy).toBe("amount");
    expect(rn4.partitionBy).toBe("region");

    const rk4 = WindowRankCodeModeValidationSchema.parse([
      "orders",
      "amount",
      "region",
      { orderBy: undefined, partitionBy: undefined, limit: 5 },
    ]);
    expect(rk4.orderBy).toBe("amount");
    expect(rk4.partitionBy).toBe("region");
  });
});
