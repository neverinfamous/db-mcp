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
  DistinctValuesCodeModeValidationSchema,
  DistinctValuesSchema,
  DistinctValuesValidationSchema,
  TopNCodeModeValidationSchema,
  TopNSchema,
  TopNValidationSchema,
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
    const dirtyMap = Object.assign(
      new Map<string, unknown>([
        ["table", "sales"],
        ["column", "price"],
      ]),
      { extra: true },
    );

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
      new CustomBox(),
      { table: "sales", column: "price", selectColumns: dirtyArr },
      dirtyMap,
      [Symbol("bad")],
    ]) {
      const label = Array.isArray(badTopN) ? "[array]" : String(badTopN);
      expect(
        TopNValidationSchema.safeParse(badTopN).success,
        `Expected TopNValidationSchema to reject ${label}`,
      ).toBe(false);
      expect(
        TopNCodeModeValidationSchema.safeParse(badTopN).success,
        `Expected TopNCodeModeValidationSchema to reject ${label}`,
      ).toBe(false);
    }

    expect(
      TopNSchema.safeParse({
        table: "sales",
        column: "price",
        unexpectedKey: 1,
      }).success,
    ).toBe(false);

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
      distinctSym,
      distinctProto,
      new CustomBox(),
      dirtyMap,
    ]) {
      expect(
        DistinctValuesValidationSchema.safeParse(badDistinct).success,
        `Expected DistinctValuesValidationSchema to reject ${String(badDistinct)}`,
      ).toBe(false);
      expect(
        DistinctValuesCodeModeValidationSchema.safeParse(badDistinct).success,
        `Expected DistinctValuesCodeModeValidationSchema to reject ${String(badDistinct)}`,
      ).toBe(false);
    }

    expect(
      DistinctValuesSchema.safeParse({
        table: "sales",
        column: "category",
        unexpectedKey: 1,
      }).success,
    ).toBe(false);
  });
});
