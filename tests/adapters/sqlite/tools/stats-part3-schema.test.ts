/**
 * Stats Part 3 Schema & Preprocess Contract Tests
 *
 * Synchronous Zod schema and preprocessing tests for `sqlite_stats_percentile`
 * and `sqlite_stats_correlation` (`PercentileSchema` / `PercentileValidationSchema` /
 * `PercentileCodeModeValidationSchema` and `CorrelationSchema` /
 * `CorrelationValidationSchema` / `CorrelationCodeModeValidationSchema`):
 * - Top-level ZodObject JSON Schema exposure (`additionalProperties: false`, field descriptions, zero defaults/nulls)
 * - Pre-parse + direct validation idempotency across documented aliases and `null` fallbacks
 * - Strict gating of Code Mode coercions (`snake_case`, `Map`, `Set`, `TypedArray`, tuples, string/scalar coercions, dotted `table` splitting)
 * - Out-of-range/empty percentiles, invalid `columns` lengths, non-plain JS object, dirty container, Symbol, and own `__proto__` rejection
 */

import { describe, it, expect } from "vitest";
import { z } from "zod";
import {
  CorrelationSchema,
  CorrelationDirectPostPreprocessSchema,
  CorrelationValidationSchema,
  CorrelationCodeModePostPreprocessSchema,
  CorrelationCodeModeValidationSchema,
  PercentileSchema,
  PercentileDirectPostPreprocessSchema,
  PercentileValidationSchema,
  PercentileCodeModePostPreprocessSchema,
  PercentileCodeModeValidationSchema,
} from "../../../../src/adapters/sqlite/schemas/stats.js";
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
  expect("default" in node, `Unexpected "default" property at ${path}`).toBe(
    false,
  );
  expect(node["type"] === "null", `Unexpected "null" type at ${path}`).toBe(
    false,
  );
  if (Array.isArray(node["type"])) {
    expect(
      node["type"].includes("null"),
      `Unexpected nullable type array at ${path}`,
    ).toBe(false);
  }
  for (const [key, value] of Object.entries(node)) {
    assertNoDefaultOrNullSchema(value, `${path}.${key}`);
  }
}

describe("Stats Tools Part 3 (Dual Schema & Preprocess Contract)", () => {
  it("should expose full MCP JSON Schema properties, descriptions, zero defaults/nulls, and additionalProperties: false", () => {
    expect(PercentileSchema._zod.def.type).toBe("object");
    expect(CorrelationSchema._zod.def.type).toBe("object");

    const pctJson = z.toJSONSchema(PercentileSchema, { io: "input" });
    assertNoDefaultOrNullSchema(pctJson);
    expect(pctJson.type).toBe("object");
    expect(pctJson.additionalProperties).toBe(false);
    expect(pctJson.required).toBeUndefined();
    expect(Object.keys(pctJson.properties ?? {}).length).toBe(28);
    for (const [propName, propDef] of Object.entries(
      pctJson.properties ?? {},
    )) {
      expect(
        isRecord(propDef) &&
          typeof propDef["description"] === "string" &&
          propDef["description"].trim().length > 0,
        `PercentileSchema property '${propName}' must have a description`,
      ).toBe(true);
    }

    const corrJson = z.toJSONSchema(CorrelationSchema, { io: "input" });
    assertNoDefaultOrNullSchema(corrJson);
    expect(corrJson.type).toBe("object");
    expect(corrJson.additionalProperties).toBe(false);
    expect(corrJson.required).toBeUndefined();
    expect(Object.keys(corrJson.properties ?? {}).length).toBe(37);
    for (const [propName, propDef] of Object.entries(
      corrJson.properties ?? {},
    )) {
      expect(
        isRecord(propDef) &&
          typeof propDef["description"] === "string" &&
          propDef["description"].trim().length > 0,
        `CorrelationSchema property '${propName}' must have a description`,
      ).toBe(true);
    }
  });

  it("should preserve pre-parse + direct validation idempotency and gate Code Mode coercions", () => {
    for (const raw of [
      { tableName: "sales", columnName: "price" },
      {
        tbl: "sales",
        field: "price",
        p: [0, 25, 50, 75, 99.9, 100],
        db: "main",
        where: "price >= 10",
      },
      {
        name: "sales",
        valueColumn: "price",
        quantiles: [10, 50, 90],
        database: "main",
        condition: { category: "office" },
      },
      {
        table: null,
        tableName: "sales",
        column: null,
        targetColumn: "price",
        percentiles: null,
        pct: [25, 75],
        schema: null,
        alias: "main",
        whereClause: null,
      },
      { column: "sales.price", quantile: [50] },
    ]) {
      const preParsed = PercentileSchema.parse(raw);
      expect(PercentileValidationSchema.parse(preParsed)).toEqual(
        PercentileValidationSchema.parse(raw),
      );
    }

    for (const raw of [
      { tableName: "sales", col1: "price", col2: "quantity" },
      {
        tbl: "sales",
        xColumn: "price",
        yColumn: "quantity",
        db: "main",
        where: "price >= 10",
      },
      {
        name: "sales",
        field1: "price",
        field2: "quantity",
        database: "main",
        filter: [{ column: "id", operator: "=", value: 1 }],
      },
      {
        table: null,
        tableName: "sales",
        column1: null,
        columnX: "price",
        column2: null,
        columnY: "quantity",
        schema: null,
        alias: "main",
        whereClause: null,
      },
      { table: "sales", columns: ["price", "quantity"] },
      { tableName: "sales", cols: ["price", "quantity"] },
      { column1: "sales.price", column2: "quantity" },
      { columns: ["sales.price", "quantity"] },
    ]) {
      const preParsed = CorrelationSchema.parse(raw);
      expect(CorrelationValidationSchema.parse(preParsed)).toEqual(
        CorrelationValidationSchema.parse(raw),
      );
    }

    // Registration schemas and Direct validation reject Code Mode coercions & containers
    expect(
      PercentileSchema.safeParse({ table: ["sales"], column: "price" }).success,
    ).toBe(false);
    expect(
      PercentileSchema.safeParse({
        table: "sales",
        column: "price",
        percentiles: 50,
      }).success,
    ).toBe(false);
    expect(
      PercentileSchema.safeParse({
        table: "sales",
        column: "price",
        pct: "25, 75",
      }).success,
    ).toBe(false);
    expect(
      PercentileSchema.safeParse({
        table: "sales",
        column: "price",
        quantiles: new Float64Array([10, 50, 90]),
      }).success,
    ).toBe(false);
    expect(
      CorrelationSchema.safeParse({
        table: ["sales"],
        column1: "price",
        column2: "quantity",
      }).success,
    ).toBe(false);
    expect(
      CorrelationSchema.safeParse({
        table: "sales",
        cols: "price, quantity",
      }).success,
    ).toBe(false);

    for (const badDirectPct of [
      { table: "sales.price" },
      { table_name: "sales", value_column: "price" },
      { table: ["sales"], column: "price" },
      { table: "   ", tableName: "sales", column: "price" },
      { table: "sales", column: "   ", col: "price" },
      { table: "sales", column: "price", percentiles: 50 },
      { table: "sales", column: "price", pct: "25, 75" },
      { table: "sales", column: "price", percentiles: ["50"] },
      {
        table: "sales",
        column: "price",
        quantiles: new Float64Array([10, 50, 90]),
      },
      ["sales", "price", [50]],
      new Set(["sales", "price"]),
      new Map<string, unknown>([
        ["table", "sales"],
        ["column", "price"],
      ]),
      { table: "sales", column: "price", conditions: new Map([["id", 1]]) },
    ]) {
      expect(PercentileValidationSchema.safeParse(badDirectPct).success).toBe(
        false,
      );
    }

    for (const badDirectCorr of [
      { table: "sales.price", column1: "quantity" },
      { table_name: "sales", x_column: "price", y_column: "quantity" },
      { table: ["sales"], column1: "price", column2: "quantity" },
      { table: "   ", tableName: "sales", column1: "price", column2: "quantity" },
      { table: "sales", column1: "   ", xColumn: "price", column2: "quantity" },
      { table: "sales", column1: "price", column2: "   ", yColumn: "quantity" },
      { table: "sales", column1: "   ", columns: ["price", "quantity"] },
      { table: "sales", columns: "price, quantity" },
      { table: "sales", cols: '["price", "quantity"]' },
      { table: "sales", columns: new Set(["price", "quantity"]) },
      ["sales", "price", "quantity"],
      new Set(["sales", "price", "quantity"]),
      new Map<string, unknown>([
        ["tableName", "sales"],
        ["x", "price"],
        ["y", "quantity"],
      ]),
      {
        table: "sales",
        column1: "price",
        column2: "quantity",
        where: new Set(["id = 1"]),
      },
    ]) {
      expect(CorrelationValidationSchema.safeParse(badDirectCorr).success).toBe(
        false,
      );
    }

    // Blank canonical schema is preserved (not overridden by db/database alias)
    expect(
      PercentileValidationSchema.parse({
        table: "sales",
        column: "price",
        schema: "   ",
        db: "main",
      }).schema,
    ).toBe("   ");
    expect(
      CorrelationValidationSchema.parse({
        table: "sales",
        column1: "price",
        column2: "quantity",
        schema: "   ",
        db: "main",
      }).schema,
    ).toBe("   ");

    // Registration schemas also reject Map/Set conditions directly
    expect(
      PercentileSchema.safeParse({
        table: "sales",
        column: "price",
        conditions: new Map([["id", 1]]),
      }).success,
    ).toBe(false);
    expect(
      CorrelationSchema.safeParse({
        table: "sales",
        column1: "price",
        column2: "quantity",
        conditions: new Set([{ column: "id", operator: "=", value: 1 }]),
      }).success,
    ).toBe(false);

    // Code Mode schemas retain snake_case, dotted table splitting, Map/Set/TypedArray/tuples, and coercions
    expect(
      PercentileCodeModeValidationSchema.parse({
        table_name: "sales",
        value_column: "price",
        where_clause: "id = 1",
      }),
    ).toEqual({
      table: "sales",
      column: "price",
      percentiles: [25, 50, 75],
      whereClause: "id = 1",
    });

    expect(
      PercentileCodeModeValidationSchema.parse({
        table: "sales.price",
        pct: "25, 75",
      }),
    ).toEqual({
      table: "sales",
      column: "price",
      percentiles: [25, 75],
    });

    expect(
      PercentileCodeModeValidationSchema.parse([
        "sales",
        "price",
        new Float64Array([-0, 50, 100]),
      ]),
    ).toEqual({
      table: "sales",
      column: "price",
      percentiles: [0, 50, 100],
    });

    expect(
      PercentileCodeModeValidationSchema.parse({
        name: "sales",
        valueColumn: "price",
        quantiles: new Float64Array([10, 50, 90]),
        database: "main",
        condition: { category: "office" },
      }),
    ).toEqual({
      table: "sales",
      column: "price",
      percentiles: [10, 50, 90],
      schema: "main",
      conditions: [{ column: "category", operator: "=", value: "office" }],
    });

    expect(
      CorrelationCodeModeValidationSchema.parse({
        table_name: "sales",
        x_column: "price",
        y_column: "quantity",
        where_clause: "id > 0",
      }),
    ).toEqual({
      table: "sales",
      column1: "price",
      column2: "quantity",
      whereClause: "id > 0",
    });

    expect(
      CorrelationCodeModeValidationSchema.parse({
        table: "sales.price",
        column1: "quantity",
      }),
    ).toEqual({
      table: "sales",
      column1: "price",
      column2: "quantity",
    });

    expect(
      CorrelationCodeModeValidationSchema.parse({
        tableName: "sales",
        cols: "price, quantity",
      }),
    ).toEqual({
      table: "sales",
      column1: "price",
      column2: "quantity",
    });

    expect(
      CorrelationCodeModeValidationSchema.parse(
        new Map<string, unknown>([
          ["tableName", "sales"],
          ["x", "price"],
          ["y", "quantity"],
        ]),
      ),
    ).toEqual({
      table: "sales",
      column1: "price",
      column2: "quantity",
    });
  });

  it("should reject out-of-range/empty percentiles, invalid columns lengths, non-plain JS objects, dirty containers, Symbols, and own __proto__ in both Direct and Code Mode", () => {
    for (const badPct of [
      {},
      { table: "sales", column: "price", percentiles: [] },
      { table: "sales", column: "price", percentiles: [-0.1] },
      { table: "sales", column: "price", percentiles: [100.1] },
      { table: "sales", column: "price", percentiles: ["0x10"] },
      { table: "sales", column: "price", percentiles: "abc" },
      { table: "sales", column: "price", percentiles: [null] },
    ]) {
      expect(PercentileValidationSchema.safeParse(badPct).success).toBe(false);
      expect(PercentileCodeModeValidationSchema.safeParse(badPct).success).toBe(
        false,
      );
    }

    for (const badCorr of [
      {},
      { table: "sales", columns: [] },
      { table: "sales", columns: ["price"] },
      { table: "sales", columns: ["id", "price", "quantity"] },
    ]) {
      expect(CorrelationValidationSchema.safeParse(badCorr).success).toBe(
        false,
      );
      expect(
        CorrelationCodeModeValidationSchema.safeParse(badCorr).success,
      ).toBe(false);
    }

    const dirtyArr = Object.assign(["sales", "price"], { extra: 1 });
    const dirtySet = Object.assign(new Set(["sales", "price"]), { extra: 1 });
    const dirtyMap = Object.assign(new Map([["table", "sales"]]), { extra: 1 });
    const sparseArr: unknown[] = [];
    sparseArr[1] = { column: "id", operator: "=", value: 1 };
    const sparsePct: unknown[] = [];
    sparsePct[1] = 50;
    const cyclicObj: Record<string, unknown> = {
      table: "sales",
      column: "price",
      column1: "price",
      column2: "quantity",
    };
    cyclicObj["conditions"] = cyclicObj;
    const symObj: Record<string | symbol, unknown> = {
      table: "sales",
      column: "price",
      [Symbol("k")]: 1,
    };
    const protoObj = JSON.parse(
      '{"table":"sales","column":"price","column1":"price","column2":"quantity","__proto__":{"polluted":true}}',
    ) as unknown;
    const ctorObj = {
      table: "sales",
      column: "price",
      column1: "price",
      column2: "quantity",
      constructor: "polluted",
    };
    const prototypeObj = {
      table: "sales",
      column: "price",
      column1: "price",
      column2: "quantity",
      prototype: "polluted",
    };

    for (const nonPlain of [
      new Date(),
      /regex/,
      new Uint8Array([1, 2, 3]),
      new ArrayBuffer(8),
      [new Date()],
      Object.create({ table: "sales", column: "price" }),
      new Error("boom"),
      new URL("https://example.com"),
      dirtyArr,
      dirtySet,
      dirtyMap,
      { table: "sales", column: "price", percentiles: sparsePct },
      {
        table: "sales",
        column: "price",
        column1: "price",
        column2: "quantity",
        conditions: sparseArr,
      },
      cyclicObj,
      symObj,
      protoObj,
      ctorObj,
      prototypeObj,
      { table: "sales", column: "price", conditions: new Date() },
      {
        table: "sales",
        column1: "price",
        column2: "quantity",
        where: new RegExp("x"),
      },
    ]) {
      for (const schema of [
        PercentileValidationSchema,
        PercentileCodeModeValidationSchema,
        CorrelationValidationSchema,
        CorrelationCodeModeValidationSchema,
      ]) {
        const res = schema.safeParse(nonPlain);
        expect(res.success).toBe(false);
        if (!res.success) {
          const msg = res.error.issues.map((i) => i.message).join("; ");
          expect(msg).not.toContain("received symbol");
        }
      }
    }

    // Shared (non-cyclic) DAG condition references remain valid
    const sharedCond = { column: "id", operator: "=", value: 1 };
    expect(
      PercentileValidationSchema.safeParse({
        table: "sales",
        column: "price",
        conditions: [sharedCond, sharedCond],
      }).success,
    ).toBe(true);
    expect(
      CorrelationValidationSchema.safeParse({
        table: "sales",
        column1: "price",
        column2: "quantity",
        conditions: [sharedCond, sharedCond],
      }).success,
    ).toBe(true);

    expect(Object.getOwnPropertyDescriptor(Object.prototype, "polluted")).toBe(
      undefined,
    );
  });

  it("derives omitted table from dotted column2 even when column1 is non-dotted in Direct MCP", () => {
    const parsed = CorrelationValidationSchema.safeParse({
      column1: "price",
      column2: "sales.quantity",
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.table).toBe("sales");
      expect(parsed.data.column1).toBe("price");
      expect(parsed.data.column2).toBe("quantity");
    }
  });

  it("shields Symbol inputs across registration, post-preprocess, and validation schemas without leaking 'received symbol'", () => {
    const sym = Symbol("bad");
    const pctSchemas = [
      PercentileSchema,
      PercentileDirectPostPreprocessSchema,
      PercentileValidationSchema,
      PercentileCodeModePostPreprocessSchema,
      PercentileCodeModeValidationSchema,
    ] as const;
    const pctPayloads: readonly Record<string, unknown>[] = [
      { table: sym, column: "price" },
      { tableName: sym, column: "price" },
      { table: "sales", column: sym },
      { table: "sales", columnName: sym },
      { table: "sales", column: "price", schema: sym },
      { table: "sales", column: "price", whereClause: sym },
      { table: "sales", column: "price", percentiles: sym },
      { table: "sales", column: "price", percentiles: [sym] },
      { table: "sales", column: "price", p: [sym] },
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
    for (const schema of pctSchemas) {
      for (const payload of pctPayloads) {
        const res = schema.safeParse(payload);
        expect(res.success).toBe(false);
        if (!res.success) {
          expect(
            res.error.issues.map((i) => i.message).join("; "),
          ).not.toMatch(/received symbol/i);
        }
      }
    }

    const corrSchemas = [
      CorrelationSchema,
      CorrelationDirectPostPreprocessSchema,
      CorrelationValidationSchema,
      CorrelationCodeModePostPreprocessSchema,
      CorrelationCodeModeValidationSchema,
    ] as const;
    const corrPayloads: readonly Record<string, unknown>[] = [
      { table: sym, column1: "price", column2: "quantity" },
      { table: "sales", column1: sym, column2: "quantity" },
      { table: "sales", xColumn: sym, yColumn: "quantity" },
      { table: "sales", column1: "price", column2: sym },
      { table: "sales", column1: "price", column2: "quantity", schema: sym },
      { table: "sales", column1: "price", column2: "quantity", whereClause: sym },
      { table: "sales", columns: sym },
      { table: "sales", columns: [sym, "quantity"] },
      { table: "sales", cols: [sym, "quantity"] },
      {
        table: "sales",
        column1: "price",
        column2: "quantity",
        conditions: sym,
      },
      {
        table: "sales",
        column1: "price",
        column2: "quantity",
        conditions: [{ column: sym, operator: "=", value: 1 }],
      },
    ];
    for (const schema of corrSchemas) {
      for (const payload of corrPayloads) {
        const res = schema.safeParse(payload);
        expect(res.success).toBe(false);
        if (!res.success) {
          expect(
            res.error.issues.map((i) => i.message).join("; "),
          ).not.toMatch(/received symbol/i);
        }
      }
    }

    for (const cmPost of [
      {
        schema: PercentileCodeModePostPreprocessSchema,
        payload: { table: "sales", column: "price", percentiles: new Set([sym]) },
      },
      {
        schema: CorrelationCodeModePostPreprocessSchema,
        payload: { table: "sales", columns: new Set([sym, "quantity"]) },
      },
    ] as const) {
      const res = cmPost.schema.safeParse(cmPost.payload);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(
          res.error.issues.map((i) => i.message).join("; "),
        ).not.toMatch(/received symbol/i);
      }
    }

    for (const topSchema of [
      PercentileValidationSchema,
      PercentileCodeModeValidationSchema,
      CorrelationValidationSchema,
      CorrelationCodeModeValidationSchema,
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
