/**
 * Stats Part 4 Schema & Preprocess Contract Tests
 *
 * Synchronous Zod schema and preprocessing tests for `sqlite_stats_top_n`
 * and `sqlite_stats_distinct` (`TopNSchema` / `TopNValidationSchema` and
 * `DistinctValuesSchema` / `DistinctValuesValidationSchema`):
 * - Top-level ZodObject JSON Schema exposure (`additionalProperties: false`, field descriptions,
 *   no required lock-in, and no field-level `default` clobbering)
 * - Pre-parse + validation idempotency across aliases, `null` fallbacks, snake_case, and tuples
 * - `Map`, `Set`, tuple, CSV/JSON `selectColumns`, and single-element wrapper coercion
 * - Boundary rejection (`n` / `limit` `<= 0` or `> 1000`, `selectColumns: []`, hex strings)
 * - Non-plain JS object (`Date`, `RegExp`, `Uint8Array`, `ArrayBuffer`) rejection
 */

import { describe, it, expect } from "vitest";
import { z } from "zod";
import {
  DistinctDirectPostPreprocessSchema,
  DistinctPostPreprocessSchema,
  DistinctValuesCodeModeValidationSchema,
  DistinctValuesSchema,
  DistinctValuesValidationSchema,
  TopNCodeModeValidationSchema,
  TopNDirectPostPreprocessSchema,
  TopNPostPreprocessSchema,
  TopNSchema,
  TopNValidationSchema,
} from "../../../../src/adapters/sqlite/schemas/stats.js";
import {
  extractDirectDistinctDottedContext,
  extractDirectTopNDottedContext,
} from "../../../../src/adapters/sqlite/schemas/stats/topn-distinct-direct-preprocess.js";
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

describe("Stats Tools Part 4 (Dual Schema & Preprocess Contract)", () => {
  it("should expose full MCP JSON Schema properties, descriptions, additionalProperties: false, and no default clobbering", () => {
    expect(TopNSchema._zod.def.type).toBe("object");
    expect(DistinctValuesSchema._zod.def.type).toBe("object");

    const topNJson = z.toJSONSchema(TopNSchema, { io: "input" });
    assertNoDefaultOrNullSchema(topNJson);
    expect(topNJson.type).toBe("object");
    expect(topNJson.additionalProperties).toBe(false);
    expect(topNJson.required).toBeUndefined();
    expect(Object.keys(topNJson.properties ?? {}).length).toBe(42);
    for (const defKey of ["n", "orderDirection", "selectColumns"]) {
      const prop = isRecord(topNJson.properties)
        ? topNJson.properties[defKey]
        : undefined;
      expect(
        isRecord(prop) && "default" in prop,
        `TopNSchema '${defKey}' must not define a pre-parse default`,
      ).toBe(false);
    }
    for (const [propName, propDef] of Object.entries(
      topNJson.properties ?? {},
    )) {
      expect(
        isRecord(propDef) &&
          typeof propDef["description"] === "string" &&
          propDef["description"].trim().length > 0,
        `TopNSchema property '${propName}' must have a description`,
      ).toBe(true);
    }

    const distinctJson = z.toJSONSchema(DistinctValuesSchema, { io: "input" });
    assertNoDefaultOrNullSchema(distinctJson);
    expect(distinctJson.type).toBe("object");
    expect(distinctJson.additionalProperties).toBe(false);
    expect(distinctJson.required).toBeUndefined();
    expect(Object.keys(distinctJson.properties ?? {}).length).toBe(26);
    const limitProp = isRecord(distinctJson.properties)
      ? distinctJson.properties["limit"]
      : undefined;
    expect(
      isRecord(limitProp) && "default" in limitProp,
      "DistinctValuesSchema 'limit' must not define a pre-parse default",
    ).toBe(false);
    for (const [propName, propDef] of Object.entries(
      distinctJson.properties ?? {},
    )) {
      expect(
        isRecord(propDef) &&
          typeof propDef["description"] === "string" &&
          propDef["description"].trim().length > 0,
        `DistinctValuesSchema property '${propName}' must have a description`,
      ).toBe(true);
    }
  });

  it("should preserve Direct MCP pre-parse + validation idempotency and gate Code Mode coercions", () => {
    // Direct MCP: strictly typed literal inputs, null stripping, camelCase aliases, omitted-table dotted column
    for (const raw of [
      { tableName: "sales", columnName: "price" },
      {
        tbl: "sales",
        field: "price",
        limit: 3,
        direction: "asc",
        columns: ["id", "price"],
        db: "main",
        where: "price >= 10",
      },
      {
        name: "sales",
        valueColumn: "price",
        top: 5,
        sortDirection: "desc",
        includeColumns: ["id", "product", "price"],
        database: "main",
        condition: { category: "office" },
      },
      {
        table: null,
        tableName: "sales",
        column: null,
        targetColumn: "price",
        n: null,
        count: 4,
        orderDirection: null,
        order: "desc",
        selectColumns: null,
        returnColumns: ["id", "price"],
        schema: null,
        alias: "main",
        whereClause: null,
      },
      { column: "sales.price", maxResults: 3, sortOrder: "desc" },
    ]) {
      const preParsed = TopNSchema.parse(raw);
      expect(TopNValidationSchema.parse(preParsed)).toEqual(
        TopNValidationSchema.parse(raw),
      );
    }

    // Direct MCP rejects Code Mode scalar/direction/CSV/snake_case/container coercions
    for (const codeModeOnly of [
      { table: "sales", column: "price", top: "5" },
      { table: "sales", column: "price", sortDirection: "ascending" },
      { table: "sales", column: "price", order: "descending" },
      { table: "sales", column: "price", includeColumns: "id, product" },
      { table: "sales", column: "price", returnColumns: '["id", "price"]' },
      { table: "sales", column: "price", count: 4n },
      { table: "sales.price", maxRows: 2 },
      { table: ["main", "sales"], column: "price" },
      { table_name: "sales", value_column: "price", max_results: 4 },
      new Map<string, unknown>([
        ["table", "sales"],
        ["column", "price"],
      ]),
    ]) {
      expect(TopNValidationSchema.safeParse(codeModeOnly).success).toBe(false);
      expect(
        TopNCodeModeValidationSchema.safeParse(codeModeOnly).success,
        `Expected TopNCodeModeValidationSchema to accept`,
      ).toBe(true);
    }
    for (const strictSchemaRejected of [
      { table: "sales", column: "price", top: "5" },
      { table: "sales", column: "price", sortDirection: "ascending" },
      { table: "sales", column: "price", includeColumns: "id, product" },
      { table: "sales", column: "price", count: 4n },
      { table: ["main", "sales"], column: "price" },
      { table_name: "sales", value_column: "price", max_results: 4 },
    ]) {
      expect(TopNSchema.safeParse(strictSchemaRejected).success).toBe(false);
    }

    expect(
      TopNCodeModeValidationSchema.parse({
        table_name: "sales",
        value_column: "price",
        max_results: 4,
        sort_direction: "ascending",
        include_columns: "id, price",
        where_clause: "id = 1",
      }),
    ).toEqual({
      table: "sales",
      column: "price",
      n: 4,
      orderDirection: "asc",
      selectColumns: ["id", "price"],
      whereClause: "id = 1",
    });

    expect(
      TopNCodeModeValidationSchema.parse(
        new Map<string, unknown>([
          ["table", ["sales", "price"]],
          ["n", new Set([2])],
          ["direction", ["ascending"]],
          ["selectColumns", new Set(["id, category"])],
        ]),
      ),
    ).toEqual({
      table: "sales",
      column: "price",
      n: 2,
      orderDirection: "asc",
      selectColumns: ["id", "category"],
    });

    expect(
      TopNCodeModeValidationSchema.parse({
        table: ["main", "sales"],
        column: "price",
      }),
    ).toEqual({
      schema: "main",
      table: "sales",
      column: "price",
      n: 10,
      orderDirection: "desc",
    });

    // Direct MCP DistinctValuesSchema + DistinctValuesValidationSchema idempotency
    for (const raw of [
      { tableName: "sales", columnName: "category" },
      {
        tbl: "sales",
        field: "category",
        n: 5,
        db: "main",
        where: "price >= 10",
      },
      {
        name: "sales",
        valueColumn: "category",
        top: 10,
        database: "main",
        filter: [{ column: "id", operator: "=", value: 1 }],
      },
      {
        table: null,
        tableName: "sales",
        column: null,
        targetColumn: "category",
        limit: null,
        maxResults: 8,
        schema: null,
        alias: "main",
        whereClause: null,
      },
      { column: "sales.category", maxRows: 4 },
    ]) {
      const preParsed = DistinctValuesSchema.parse(raw);
      expect(DistinctValuesValidationSchema.parse(preParsed)).toEqual(
        DistinctValuesValidationSchema.parse(raw),
      );
    }

    // Direct MCP rejects Code Mode Distinct inputs while Code Mode preserves them
    for (const codeModeOnly of [
      { table: "sales", column: "category", top: "10" },
      { table: "sales", column: "category", maxResults: 8n },
      { table: "sales.category", count: 3 },
      { table: ["main", "sales"], column: "category" },
      { table_name: "sales", target_column: "category", max_rows: 15 },
      new Map<string, unknown>([
        ["table", "sales"],
        ["column", "category"],
      ]),
    ]) {
      expect(
        DistinctValuesValidationSchema.safeParse(codeModeOnly).success,
      ).toBe(false);
      expect(
        DistinctValuesCodeModeValidationSchema.safeParse(codeModeOnly).success,
      ).toBe(true);
    }
    for (const strictDistinctRejected of [
      { table: "sales", column: "category", top: "10" },
      { table: "sales", column: "category", maxResults: 8n },
      { table: ["main", "sales"], column: "category" },
      { table_name: "sales", target_column: "category", max_rows: 15 },
    ]) {
      expect(
        DistinctValuesSchema.safeParse(strictDistinctRejected).success,
      ).toBe(false);
    }

    expect(
      DistinctValuesCodeModeValidationSchema.parse({
        table_name: "sales",
        target_column: "category",
        max_rows: 15,
        where_clause: "price > 0",
      }),
    ).toEqual({
      table: "sales",
      column: "category",
      limit: 15,
      whereClause: "price > 0",
    });

    // Blank canonical fields are not overridden by aliases in Direct MCP
    for (const blankOverrideTopN of [
      { table: "   ", tableName: "sales", column: "price" },
      { table: "sales", column: "   ", col: "price" },
      { table: "sales", column: "price", orderDirection: "   ", direction: "asc" },
    ]) {
      expect(TopNValidationSchema.safeParse(blankOverrideTopN).success).toBe(
        false,
      );
    }
    for (const blankOverrideDistinct of [
      { table: "   ", tableName: "sales", column: "category" },
      { table: "sales", column: "   ", col: "category" },
    ]) {
      expect(
        DistinctValuesValidationSchema.safeParse(blankOverrideDistinct).success,
      ).toBe(false);
    }
    expect(
      TopNValidationSchema.parse({
        table: "sales",
        column: "price",
        schema: "   ",
        db: "main",
      }).schema,
    ).toBe("   ");
    expect(
      DistinctValuesValidationSchema.parse({
        table: "sales",
        column: "category",
        schema: "   ",
        db: "main",
      }).schema,
    ).toBe("   ");
    expect(
      extractDirectTopNDottedContext({
        column: "   ",
        columnName: "sales.price",
        schema: "   ",
        db: "main",
      }),
    ).toEqual({
      hasTable: false,
      schemaHint: undefined,
      dottedCol: undefined,
    });
    expect(
      extractDirectDistinctDottedContext({
        column: "   ",
        columnName: "sales.category",
        schema: "   ",
        db: "main",
      }),
    ).toEqual({
      hasTable: false,
      schemaHint: undefined,
      dottedCol: undefined,
    });

    // Registration schemas reject Map/Set conditions directly
    expect(
      TopNSchema.safeParse({
        table: "sales",
        column: "price",
        conditions: new Map([["id", 1]]),
      }).success,
    ).toBe(false);
    expect(
      DistinctValuesSchema.safeParse({
        table: "sales",
        column: "category",
        conditions: new Set([{ column: "id", operator: "=", value: 1 }]),
      }).success,
    ).toBe(false);
  });

  it("should reject boundary violations, unknown keys, dirty containers, prototype keys, Symbols, and non-plain JS objects in both modes", () => {
    const symKeyObj = { table: "sales", column: "price", [Symbol("s")]: 1 };
    const ownProtoObj: Record<string, unknown> = {
      table: "sales",
      column: "price",
    };
    Object.defineProperty(ownProtoObj, "__proto__", {
      value: { polluted: true },
      enumerable: true,
      configurable: true,
    });
    class CustomBox {
      table = "sales";
      column = "price";
    }
    const dirtyArr = Object.assign(["id"], { extra: true });
    const dirtySet = Object.assign(new Set(["sales", "price"]), { extra: true });
    const dirtyMap = Object.assign(
      new Map<string, unknown>([
        ["table", "sales"],
        ["column", "price"],
      ]),
      { extra: true },
    );
    const sparseCols: unknown[] = [];
    sparseCols[1] = "id";
    const sparseConds: unknown[] = [];
    sparseConds[1] = { column: "id", operator: "=", value: 1 };
    const cyclicObj: Record<string, unknown> = {
      table: "sales",
      column: "price",
    };
    cyclicObj["conditions"] = cyclicObj;
    const ctorObj = {
      table: "sales",
      column: "price",
      constructor: "polluted",
    };
    const prototypeObj = {
      table: "sales",
      column: "price",
      prototype: "polluted",
    };

    for (const badTopN of [
      {},
      { table: "sales" },
      { column: "price" },
      { table: "sales", column: "price", n: 0 },
      { table: "sales", column: "price", n: -5 },
      { table: "sales", column: "price", n: 1001 },
      { table: "sales", column: "price", n: 1.5 },
      { table: "sales", column: "price", n: "0x10" },
      { table: "sales", column: "price", orderDirection: "sideways" },
      { table: "sales", column: "price", selectColumns: [] },
      { table: "sales", column: "price", selectColumns: "   " },
      { table: "sales", column: "price", unexpectedKey: true },
      new Date(),
      /regex/,
      new Uint8Array([1, 2, 3]),
      new ArrayBuffer(8),
      [new Date()],
      { table: "sales", column: "price", conditions: new Date() },
      { table: "sales", column: "price", where: /x/ },
      { table: "sales", column: "price", selectColumns: new Date() },
      { table: "sales", column: "price", selectColumns: [new Date()] },
      symKeyObj,
      ownProtoObj,
      ctorObj,
      prototypeObj,
      cyclicObj,
      new CustomBox(),
      Object.create({ table: "sales", column: "price" }),
      new Error("boom"),
      new URL("https://example.com"),
      { table: "sales", column: "price", selectColumns: dirtyArr },
      { table: "sales", column: "price", selectColumns: sparseCols },
      { table: "sales", column: "price", conditions: sparseConds },
      dirtySet,
      dirtyMap,
      [Symbol("bad")],
    ]) {
      const label = Array.isArray(badTopN) ? "[array]" : String(badTopN);
      const directRes = TopNValidationSchema.safeParse(badTopN);
      expect(
        directRes.success,
        `Expected TopNValidationSchema to reject ${label}`,
      ).toBe(false);
      if (!directRes.success) {
        const msg = directRes.error.issues.map((i) => i.message).join("; ");
        expect(msg).not.toContain("received symbol");
      }
      const cmRes = TopNCodeModeValidationSchema.safeParse(badTopN);
      expect(
        cmRes.success,
        `Expected TopNCodeModeValidationSchema to reject ${label}`,
      ).toBe(false);
      if (!cmRes.success) {
        const msg = cmRes.error.issues.map((i) => i.message).join("; ");
        expect(msg).not.toContain("received symbol");
      }
    }

    expect(
      TopNSchema.safeParse({
        table: "sales",
        column: "price",
        unexpectedKey: 1,
      }).success,
    ).toBe(false);
    const setSelectRegRes = TopNSchema.safeParse({
      table: "sales",
      column: "price",
      selectColumns: new Set(["id"]),
    });
    expect(setSelectRegRes.success).toBe(false);
    if (!setSelectRegRes.success) {
      expect(
        setSelectRegRes.error.issues.map((i) => i.message).join("; "),
      ).not.toContain("received symbol");
    }
    expect(
      TopNPostPreprocessSchema.safeParse({
        table: "sales",
        column: "price",
        selectColumns: new Set(["id"]),
      }).success,
    ).toBe(true);

    for (const badSelect of [
      dirtyArr,
      sparseCols,
      new Date(),
      [Symbol("bad")],
    ]) {
      const regRes = TopNSchema.safeParse({
        table: "sales",
        column: "price",
        selectColumns: badSelect,
      });
      expect(regRes.success).toBe(false);
      if (!regRes.success) {
        const msg = regRes.error.issues.map((i) => i.message).join("; ");
        expect(msg).not.toContain("received symbol");
      }
      const postRes = TopNPostPreprocessSchema.safeParse({
        table: "sales",
        column: "price",
        selectColumns: badSelect,
      });
      expect(postRes.success).toBe(false);
      if (!postRes.success) {
        const msg = postRes.error.issues.map((i) => i.message).join("; ");
        expect(msg).not.toContain("received symbol");
      }
    }
    const postDirErr = TopNPostPreprocessSchema.safeParse({
      table: "sales",
      column: "price",
      orderDirection: new Date(),
    });
    expect(postDirErr.success).toBe(false);
    if (!postDirErr.success) {
      expect(postDirErr.error.issues.map((i) => i.message).join("; ")).not.toContain(
        "received symbol",
      );
    }
    for (const topPrimitive of [null, undefined, 123, "sales"]) {
      const topDirectNull = TopNValidationSchema.safeParse(topPrimitive);
      expect(topDirectNull.success).toBe(false);
      if (!topDirectNull.success) {
        expect(
          topDirectNull.error.issues.map((i) => i.message).join("; "),
        ).not.toContain("received symbol");
      }
      const distDirectNull =
        DistinctValuesValidationSchema.safeParse(topPrimitive);
      expect(distDirectNull.success).toBe(false);
      if (!distDirectNull.success) {
        expect(
          distDirectNull.error.issues.map((i) => i.message).join("; "),
        ).not.toContain("received symbol");
      }
    }

    const distinctSym = {
      table: "sales",
      column: "category",
      [Symbol("d")]: 1,
    };
    const distinctProto: Record<string, unknown> = {
      table: "sales",
      column: "category",
    };
    Object.defineProperty(distinctProto, "__proto__", {
      value: { polluted: true },
      enumerable: true,
      configurable: true,
    });

    for (const badDistinct of [
      {},
      { table: "sales" },
      { column: "category" },
      { table: "sales", column: "category", limit: 0 },
      { table: "sales", column: "category", limit: -1 },
      { table: "sales", column: "category", limit: 1001 },
      { table: "sales", column: "category", limit: 2.5 },
      { table: "sales", column: "category", limit: "0b10" },
      { table: "sales", column: "category", unexpectedKey: true },
      new Date(),
      /regex/,
      new Uint8Array([1, 2, 3]),
      new ArrayBuffer(8),
      [new Date()],
      { table: "sales", column: "category", conditions: new Date() },
      { table: "sales", column: "category", filter: new Uint8Array([1]) },
      { table: "sales", column: "category", conditions: sparseConds },
      distinctSym,
      distinctProto,
      ctorObj,
      prototypeObj,
      cyclicObj,
      new CustomBox(),
      Object.create({ table: "sales", column: "category" }),
      new Error("boom"),
      new URL("https://example.com"),
      dirtySet,
      dirtyMap,
    ]) {
      const directRes = DistinctValuesValidationSchema.safeParse(badDistinct);
      expect(
        directRes.success,
        `Expected DistinctValuesValidationSchema to reject ${String(badDistinct)}`,
      ).toBe(false);
      if (!directRes.success) {
        const msg = directRes.error.issues.map((i) => i.message).join("; ");
        expect(msg).not.toContain("received symbol");
      }
      const cmRes =
        DistinctValuesCodeModeValidationSchema.safeParse(badDistinct);
      expect(
        cmRes.success,
        `Expected DistinctValuesCodeModeValidationSchema to reject ${String(badDistinct)}`,
      ).toBe(false);
      if (!cmRes.success) {
        const msg = cmRes.error.issues.map((i) => i.message).join("; ");
        expect(msg).not.toContain("received symbol");
      }
    }

    expect(
      DistinctValuesSchema.safeParse({
        table: "sales",
        column: "category",
        unexpectedKey: 1,
      }).success,
    ).toBe(false);

    // Shared (non-cyclic) DAG condition references remain valid
    const sharedCond = { column: "id", operator: "=", value: 1 };
    expect(
      TopNValidationSchema.safeParse({
        table: "sales",
        column: "price",
        conditions: [sharedCond, sharedCond],
      }).success,
    ).toBe(true);
    expect(
      DistinctValuesValidationSchema.safeParse({
        table: "sales",
        column: "category",
        conditions: [sharedCond, sharedCond],
      }).success,
    ).toBe(true);
    expect(Object.getOwnPropertyDescriptor(Object.prototype, "polluted")).toBe(
      undefined,
    );
  });

  it("shields Symbol inputs across registration, post-preprocess, and validation schemas without leaking 'received symbol'", () => {
    const sym = Symbol("bad");
    const topNSchemas = [
      TopNSchema,
      TopNDirectPostPreprocessSchema,
      TopNValidationSchema,
      TopNPostPreprocessSchema,
      TopNCodeModeValidationSchema,
    ] as const;
    const topNPayloads: readonly Record<string, unknown>[] = [
      { table: sym, column: "price" },
      { tableName: sym, column: "price" },
      { table: "sales", column: sym },
      { table: "sales", columnName: sym },
      { table: "sales", column: "price", schema: sym },
      { table: "sales", column: "price", db: sym },
      { table: "sales", column: "price", whereClause: sym },
      { table: "sales", column: "price", n: sym },
      { table: "sales", column: "price", top: sym },
      { table: "sales", column: "price", orderDirection: sym },
      { table: "sales", column: "price", direction: sym },
      { table: "sales", column: "price", selectColumns: sym },
      { table: "sales", column: "price", selectColumns: [sym] },
      { table: "sales", column: "price", includeColumns: [sym] },
      { table: "sales", column: "price", conditions: sym },
      {
        table: "sales",
        column: "price",
        conditions: [{ column: sym, operator: "=", value: 1 }],
      },
      {
        table: "sales",
        column: "price",
        conditions: [
          { column: "id", operator: "=", value: 1, isExpression: sym },
        ],
      },
    ];
    for (const schema of topNSchemas) {
      for (const payload of topNPayloads) {
        const res = schema.safeParse(payload);
        expect(res.success).toBe(false);
        if (!res.success) {
          expect(
            res.error.issues.map((i) => i.message).join("; "),
          ).not.toMatch(/received symbol/i);
        }
      }
    }

    const distinctSchemas = [
      DistinctValuesSchema,
      DistinctDirectPostPreprocessSchema,
      DistinctValuesValidationSchema,
      DistinctPostPreprocessSchema,
      DistinctValuesCodeModeValidationSchema,
    ] as const;
    const distinctPayloads: readonly Record<string, unknown>[] = [
      { table: sym, column: "category" },
      { tableName: sym, column: "category" },
      { table: "sales", column: sym },
      { table: "sales", columnName: sym },
      { table: "sales", column: "category", schema: sym },
      { table: "sales", column: "category", db: sym },
      { table: "sales", column: "category", whereClause: sym },
      { table: "sales", column: "category", limit: sym },
      { table: "sales", column: "category", maxResults: sym },
      { table: "sales", column: "category", conditions: sym },
      {
        table: "sales",
        column: "category",
        conditions: [{ column: sym, operator: "=", value: 1 }],
      },
      {
        table: "sales",
        column: "category",
        conditions: [
          { column: "id", operator: "=", value: 1, isExpression: sym },
        ],
      },
    ];
    for (const schema of distinctSchemas) {
      for (const payload of distinctPayloads) {
        const res = schema.safeParse(payload);
        expect(res.success).toBe(false);
        if (!res.success) {
          expect(
            res.error.issues.map((i) => i.message).join("; "),
          ).not.toMatch(/received symbol/i);
        }
      }
    }

    const cmSetRes = TopNPostPreprocessSchema.safeParse({
      table: "sales",
      column: "price",
      selectColumns: new Set([sym]),
    });
    expect(cmSetRes.success).toBe(false);
    if (!cmSetRes.success) {
      expect(
        cmSetRes.error.issues.map((i) => i.message).join("; "),
      ).not.toMatch(/received symbol/i);
    }

    for (const topSchema of [
      TopNValidationSchema,
      TopNCodeModeValidationSchema,
      DistinctValuesValidationSchema,
      DistinctValuesCodeModeValidationSchema,
    ] as const) {
      const res = topSchema.safeParse(sym);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(
          res.error.issues.map((i) => i.message).join("; "),
        ).not.toMatch(/received symbol/i);
      }
    }
  });
});
