/**
 * Stats Part 5 Schema & Preprocess Contract Tests
 *
 * Synchronous Zod schema and preprocessing tests for `sqlite_stats_summary`
 * and `sqlite_stats_frequency` (`SummaryStatsSchema` / `SummaryStatsValidationSchema` /
 * `SummaryStatsCodeModeValidationSchema` and `FrequencySchema` /
 * `FrequencyValidationSchema` / `FrequencyCodeModeValidationSchema`):
 * - Top-level ZodObject JSON Schema exposure (`additionalProperties: false`, field descriptions,
 *   no required lock-in, zero defaults/nulls, and no field-level `default` clobbering)
 * - Direct MCP pre-parse + validation idempotency and strict Code Mode gating
 * - Code Mode `Map`, `Set`, tuple, CSV/JSON `columns`, omitted-`table` promotion, and wrapper coercion
 * - Boundary rejection (`limit` `<= 0` or `> 1000`, `columns: []`, hex strings)
 * - Dirty containers, Symbols, own `__proto__`, and non-plain JS object rejection in both modes
 */

import { describe, it, expect } from "vitest";
import { z } from "zod";
import {
  FrequencyCodeModeValidationSchema,
  FrequencySchema,
  FrequencyValidationSchema,
  SummaryStatsCodeModeValidationSchema,
  SummaryStatsSchema,
  SummaryStatsValidationSchema,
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

describe("Stats Tools Part 5 (Dual Schema & Preprocess Contract)", () => {
  it("should expose full MCP JSON Schema properties, descriptions, additionalProperties: false, and no default clobbering", () => {
    expect(SummaryStatsSchema._zod.def.type).toBe("object");
    expect(FrequencySchema._zod.def.type).toBe("object");

    const summaryJson = z.toJSONSchema(SummaryStatsSchema, { io: "input" });
    assertNoDefaultOrNullSchema(summaryJson);
    expect(summaryJson.type).toBe("object");
    expect(summaryJson.additionalProperties).toBe(false);
    expect(summaryJson.required).toBeUndefined();
    expect(Object.keys(summaryJson.properties ?? {}).length).toBe(26);
    const colsProp = isRecord(summaryJson.properties)
      ? summaryJson.properties["columns"]
      : undefined;
    expect(
      isRecord(colsProp) && "default" in colsProp,
      "SummaryStatsSchema 'columns' must not define a pre-parse default",
    ).toBe(false);
    for (const [propName, propDef] of Object.entries(
      summaryJson.properties ?? {},
    )) {
      expect(
        isRecord(propDef) &&
          typeof propDef["description"] === "string" &&
          propDef["description"].trim().length > 0,
        `SummaryStatsSchema property '${propName}' must have a description`,
      ).toBe(true);
    }

    const freqJson = z.toJSONSchema(FrequencySchema, { io: "input" });
    assertNoDefaultOrNullSchema(freqJson);
    expect(freqJson.type).toBe("object");
    expect(freqJson.additionalProperties).toBe(false);
    expect(freqJson.required).toBeUndefined();
    expect(Object.keys(freqJson.properties ?? {}).length).toBe(26);
    const limitProp = isRecord(freqJson.properties)
      ? freqJson.properties["limit"]
      : undefined;
    expect(
      isRecord(limitProp) && "default" in limitProp,
      "FrequencySchema 'limit' must not define a pre-parse default",
    ).toBe(false);
    for (const [propName, propDef] of Object.entries(
      freqJson.properties ?? {},
    )) {
      expect(
        isRecord(propDef) &&
          typeof propDef["description"] === "string" &&
          propDef["description"].trim().length > 0,
        `FrequencySchema property '${propName}' must have a description`,
      ).toBe(true);
    }
  });

  it("should preserve Direct MCP pre-parse + validation idempotency and gate Code Mode coercions", () => {
    for (const raw of [
      { tableName: "sales" },
      {
        tbl: "sales",
        cols: ["price", "quantity"],
        db: "main",
        where: "price >= 10",
      },
      {
        name: "sales",
        fields: ["price", "quantity"],
        database: "main",
        condition: { category: "office" },
      },
      {
        table: null,
        tableName: "sales",
        columns: null,
        columnNames: ["price", "quantity"],
        schema: null,
        alias: "main",
        whereClause: null,
      },
      { columns: ["sales.price"] },
      { columns: ["sales.price"], schema: "temp" },
    ]) {
      const preParsed = SummaryStatsSchema.parse(raw);
      expect(SummaryStatsValidationSchema.parse(preParsed)).toEqual(
        SummaryStatsValidationSchema.parse(raw),
      );
    }

    for (const codeModeOnlySummary of [
      { table: "sales", fields: "price, quantity" },
      { table: "sales", columnNames: '["price", "quantity"]' },
      { column: "sales.price", schema: "temp" },
      { columns: ["sales", "price"] },
      { table: ["main", "sales"] },
      { table: "   ", tableName: "sales" },
      {
        table_name: "sales",
        column_names: ["price", "quantity"],
        where_clause: "id = 1",
      },
      new Map<string, unknown>([
        ["table", ["main", "sales"]],
        ["columns", new Set(["price, quantity"])],
      ]),
    ]) {
      expect(
        SummaryStatsValidationSchema.safeParse(codeModeOnlySummary).success,
      ).toBe(false);
      expect(
        SummaryStatsCodeModeValidationSchema.safeParse(codeModeOnlySummary)
          .success,
      ).toBe(true);
    }
    for (const strictSummaryRejected of [
      { table: "sales", fields: "price, quantity" },
      { table: "sales", columnNames: '["price", "quantity"]' },
      { column: "sales.price", schema: "temp" },
      { table: ["main", "sales"] },
      { table_name: "sales", column_names: ["price", "quantity"] },
    ]) {
      expect(
        SummaryStatsSchema.safeParse(strictSummaryRejected).success,
      ).toBe(false);
    }

    expect(
      SummaryStatsCodeModeValidationSchema.parse({
        table_name: "sales",
        column_names: ["price", "quantity"],
        where_clause: "id = 1",
      }),
    ).toEqual({
      table: "sales",
      columns: ["price", "quantity"],
      whereClause: "id = 1",
    });

    expect(
      SummaryStatsCodeModeValidationSchema.parse(
        new Map<string, unknown>([
          ["table", ["main", "sales"]],
          ["columns", new Set(["price, quantity"])],
        ]),
      ),
    ).toEqual({
      schema: "main",
      table: "sales",
      columns: ["price", "quantity"],
    });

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
      const preParsed = FrequencySchema.parse(raw);
      expect(FrequencyValidationSchema.parse(preParsed)).toEqual(
        FrequencyValidationSchema.parse(raw),
      );
    }

    for (const codeModeOnlyFreq of [
      { table: "sales", column: "category", top: "10" },
      { table: "sales", column: "category", maxResults: 8n },
      { table: "sales.category", count: 3 },
      { table: ["main", "sales"], column: "category" },
      { table: "   ", tableName: "sales", column: "category" },
      { table: "sales", column: "   ", col: "category" },
      {
        table_name: "sales",
        target_column: "category",
        max_rows: 15,
        where_clause: "price > 0",
      },
      new Map<string, unknown>([
        ["table", "sales"],
        ["column", "category"],
      ]),
    ]) {
      expect(
        FrequencyValidationSchema.safeParse(codeModeOnlyFreq).success,
      ).toBe(false);
      expect(
        FrequencyCodeModeValidationSchema.safeParse(codeModeOnlyFreq).success,
      ).toBe(true);
    }
    for (const strictFreqRejected of [
      { table: "sales", column: "category", top: "10" },
      { table: "sales", column: "category", maxResults: 8n },
      { table: ["main", "sales"], column: "category" },
      { table_name: "sales", target_column: "category", max_rows: 15 },
    ]) {
      expect(FrequencySchema.safeParse(strictFreqRejected).success).toBe(false);
    }

    expect(
      FrequencyCodeModeValidationSchema.parse({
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

    expect(
      FrequencyCodeModeValidationSchema.parse({
        table: ["main", "sales"],
        column: "category",
      }),
    ).toEqual({
      schema: "main",
      table: "sales",
      column: "category",
      limit: 20,
    });
  });

  it("should reject boundary violations, unknown keys, dirty containers, prototype keys, Symbols, and non-plain JS objects in both modes", () => {
    const symKeyObj = { table: "sales", column: "category", [Symbol("s")]: 1 };
    const ownProtoObj: Record<string, unknown> = {
      table: "sales",
      column: "category",
    };
    Object.defineProperty(ownProtoObj, "__proto__", {
      value: { polluted: true },
      enumerable: true,
      configurable: true,
    });
    class CustomBox {
      table = "sales";
      column = "category";
    }
    const dirtyArr = Object.assign(["price"], { extra: true });
    const sparseCols: unknown[] = [];
    sparseCols[1] = "price";
    const sparseConds: unknown[] = [];
    sparseConds[1] = { column: "id", operator: "=", value: 1 };
    const cyclicObj: Record<string, unknown> = {
      table: "sales",
      columns: ["price"],
    };
    cyclicObj["conditions"] = cyclicObj;
    const ctorObj = {
      table: "sales",
      column: "category",
      constructor: "polluted",
    };
    const prototypeObj = {
      table: "sales",
      column: "category",
      prototype: "polluted",
    };
    const dirtySet = Object.assign(new Set(["sales"]), { extra: true });
    const dirtyMap = Object.assign(
      new Map<string, unknown>([
        ["table", "sales"],
        ["column", "category"],
      ]),
      { extra: true },
    );

    for (const badSummary of [
      {},
      { table: "   " },
      { table: "sales", columns: [] },
      { table: "sales", columns: "   " },
      {
        table: "sales",
        columns: Array.from({ length: 101 }, (_, i) => `c${String(i)}`),
      },
      { table: "sales", unexpectedKey: true },
      new Date(),
      /regex/,
      new Uint8Array([1, 2, 3]),
      new ArrayBuffer(8),
      [new Date()],
      { table: "sales", conditions: new Date() },
      { table: "sales", where: /x/ },
      { table: "sales", columns: new Date() },
      { table: "sales", columns: [new Date()] },
      { table: "sales", conditions: sparseConds },
      { table: "sales", [Symbol("k")]: 1 },
      Object.defineProperty(
        { table: "sales" },
        "__proto__",
        { value: { polluted: true }, enumerable: true, configurable: true },
      ),
      { table: "sales", constructor: "polluted" },
      { table: "sales", prototype: "polluted" },
      cyclicObj,
      new CustomBox(),
      Object.create({ table: "sales" }),
      new Error("boom"),
      new URL("https://example.com"),
      { table: "sales", columns: dirtyArr },
      dirtySet,
      dirtyMap,
      [Symbol("bad")],
    ]) {
      const label = Array.isArray(badSummary) ? "[array]" : String(badSummary);
      const directParsed = SummaryStatsValidationSchema.safeParse(badSummary);
      expect(
        directParsed.success,
        `Expected SummaryStatsValidationSchema to reject ${label}`,
      ).toBe(false);
      expect(
        directParsed.success ? "" : directParsed.error.message,
      ).not.toContain("received symbol");
      const cmParsed =
        SummaryStatsCodeModeValidationSchema.safeParse(badSummary);
      expect(
        cmParsed.success,
        `Expected SummaryStatsCodeModeValidationSchema to reject ${label}`,
      ).toBe(false);
      expect(cmParsed.success ? "" : cmParsed.error.message).not.toContain(
        "received symbol",
      );
    }

    expect(
      SummaryStatsSchema.safeParse({
        table: "sales",
        unexpectedKey: 1,
      }).success,
    ).toBe(false);
    for (const badCols of [
      dirtyArr,
      sparseCols,
      new Date(),
      new Set(["price"]),
      [Symbol("bad")],
    ]) {
      const regRes = SummaryStatsSchema.safeParse({
        table: "sales",
        columns: badCols,
      });
      expect(regRes.success).toBe(false);
      if (!regRes.success) {
        expect(regRes.error.issues.map((i) => i.message).join("; ")).not.toContain(
          "received symbol",
        );
      }
    }
    for (const topPrimitive of [null, undefined, 123, "sales"]) {
      const sumDirectPrim =
        SummaryStatsValidationSchema.safeParse(topPrimitive);
      expect(sumDirectPrim.success).toBe(false);
      if (!sumDirectPrim.success) {
        expect(
          sumDirectPrim.error.issues.map((i) => i.message).join("; "),
        ).not.toContain("received symbol");
      }
      const freqDirectPrim = FrequencyValidationSchema.safeParse(topPrimitive);
      expect(freqDirectPrim.success).toBe(false);
      if (!freqDirectPrim.success) {
        expect(
          freqDirectPrim.error.issues.map((i) => i.message).join("; "),
        ).not.toContain("received symbol");
      }
    }

    for (const badFreq of [
      {},
      { table: "sales" },
      { column: "category" },
      { table: "sales", column: "category", limit: 0 },
      { table: "sales", column: "category", limit: -1 },
      { table: "sales", column: "category", limit: 1001 },
      { table: "sales", column: "category", limit: 2.5 },
      { table: "sales", column: "category", limit: "0x10" },
      { table: "sales", column: "category", unexpectedKey: true },
      new Date(),
      /regex/,
      new Uint8Array([1, 2, 3]),
      new ArrayBuffer(8),
      [new Date()],
      { table: "sales", column: "category", conditions: new Date() },
      { table: "sales", column: "category", filter: new Uint8Array([1]) },
      { table: "sales", column: "category", conditions: sparseConds },
      symKeyObj,
      ownProtoObj,
      ctorObj,
      prototypeObj,
      {
        table: "sales",
        column: "category",
        conditions: cyclicObj,
      },
      new CustomBox(),
      Object.create({ table: "sales", column: "category" }),
      new Error("boom"),
      new URL("https://example.com"),
      dirtySet,
      dirtyMap,
      [Symbol("bad")],
    ]) {
      const label = Array.isArray(badFreq) ? "[array]" : String(badFreq);
      const directParsed = FrequencyValidationSchema.safeParse(badFreq);
      expect(
        directParsed.success,
        `Expected FrequencyValidationSchema to reject ${label}`,
      ).toBe(false);
      expect(
        directParsed.success ? "" : directParsed.error.message,
      ).not.toContain("received symbol");
      const cmParsed = FrequencyCodeModeValidationSchema.safeParse(badFreq);
      expect(
        cmParsed.success,
        `Expected FrequencyCodeModeValidationSchema to reject ${label}`,
      ).toBe(false);
      expect(cmParsed.success ? "" : cmParsed.error.message).not.toContain(
        "received symbol",
      );
    }

    expect(
      FrequencySchema.safeParse({
        table: "sales",
        column: "category",
        unexpectedKey: 1,
      }).success,
    ).toBe(false);

    // Shared (non-cyclic) DAG condition references remain valid
    const sharedCond = { column: "id", operator: "=", value: 1 };
    expect(
      SummaryStatsValidationSchema.safeParse({
        table: "sales",
        columns: ["price"],
        conditions: [sharedCond, sharedCond],
      }).success,
    ).toBe(true);
    expect(
      FrequencyValidationSchema.safeParse({
        table: "sales",
        column: "category",
        conditions: [sharedCond, sharedCond],
      }).success,
    ).toBe(true);
  });
});
