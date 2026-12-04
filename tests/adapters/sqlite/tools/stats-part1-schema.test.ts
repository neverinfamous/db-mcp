/**
 * Stats Part 1 Schema & Preprocess Contract Tests
 *
 * Synchronous Zod schema and preprocessing tests for `sqlite_stats_basic` and
 * `sqlite_stats_count` (`BasicStatsSchema` / `BasicStatsValidationSchema` /
 * `BasicStatsCodeModeValidationSchema` and `StatsCountSchema` /
 * `StatsCountValidationSchema` / `StatsCountCodeModeValidationSchema`):
 * - Top-level ZodObject JSON Schema exposure (`additionalProperties: false`, field descriptions, zero defaults/nulls)
 * - Pre-parse + direct validation idempotency across documented aliases and `null` fallbacks
 * - Strict gating of Code Mode coercions (`snake_case`, `Map`, `Set`, tuples, numeric/string coercions, dotted `table` splitting)
 * - Non-plain JS object (`Date`, `RegExp`, `Uint8Array`, `ArrayBuffer`), dirty container, Symbol, and own `__proto__` rejection
 */

import { describe, it, expect } from "vitest";
import { z } from "zod";
import {
  BasicStatsSchema,
  BasicStatsValidationSchema,
  BasicStatsCodeModeValidationSchema,
  StatsCountSchema,
  StatsCountValidationSchema,
  StatsCountCodeModeValidationSchema,
  preprocessStatsDirectBase,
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

describe("Stats Tools Part 1 (Dual Schema & Preprocess Contract)", () => {
  it("should expose full MCP JSON Schema properties, descriptions, zero defaults/nulls, and additionalProperties: false", () => {
    expect(BasicStatsSchema._zod.def.type).toBe("object");
    expect(StatsCountSchema._zod.def.type).toBe("object");

    const expectedBasicProps = [
      "alias",
      "col",
      "column",
      "columnName",
      "condition",
      "conditions",
      "database",
      "db",
      "field",
      "filter",
      "name",
      "schema",
      "table",
      "tableName",
      "targetColumn",
      "tbl",
      "valueColumn",
      "where",
      "whereClause",
    ];
    const expectedCountProps = [...expectedBasicProps, "distinct"].sort();

    const basicJson = z.toJSONSchema(BasicStatsSchema, { io: "input" });
    assertNoDefaultOrNullSchema(basicJson);
    expect(basicJson.type).toBe("object");
    expect(basicJson.additionalProperties).toBe(false);
    expect(basicJson.required).toBeUndefined();
    expect(Object.keys(basicJson.properties ?? {}).sort()).toEqual(
      expectedBasicProps,
    );
    for (const [propName, propDef] of Object.entries(
      basicJson.properties ?? {},
    )) {
      expect(
        isRecord(propDef) &&
          typeof propDef["description"] === "string" &&
          propDef["description"].trim().length > 0,
        `BasicStatsSchema property '${propName}' must have a description`,
      ).toBe(true);
    }

    const countJson = z.toJSONSchema(StatsCountSchema, { io: "input" });
    assertNoDefaultOrNullSchema(countJson);
    expect(countJson.type).toBe("object");
    expect(countJson.additionalProperties).toBe(false);
    expect(countJson.required).toBeUndefined();
    expect(Object.keys(countJson.properties ?? {}).sort()).toEqual(
      expectedCountProps,
    );
    for (const [propName, propDef] of Object.entries(
      countJson.properties ?? {},
    )) {
      expect(
        isRecord(propDef) &&
          typeof propDef["description"] === "string" &&
          propDef["description"].trim().length > 0,
        `StatsCountSchema property '${propName}' must have a description`,
      ).toBe(true);
    }
  });

  it("should preserve pre-parse + direct validation idempotency and gate Code Mode coercions", () => {
    for (const raw of [
      { tableName: "sales", columnName: "price" },
      {
        tbl: "sales",
        field: "price",
        db: "main",
        where: "price >= 25",
      },
      {
        name: "sales",
        valueColumn: "price",
        database: "main",
        filter: [{ column: "id", operator: "=", value: 1 }],
      },
      {
        table: null,
        tableName: "sales",
        column: null,
        targetColumn: "price",
        schema: null,
        alias: "main",
        whereClause: null,
      },
      { column: "sales.price" },
    ]) {
      const preParsed = BasicStatsSchema.parse(raw);
      expect(BasicStatsValidationSchema.parse(preParsed)).toEqual(
        BasicStatsValidationSchema.parse(raw),
      );
    }

    expect(
      preprocessStatsDirectBase({
        col: "dot.stats.my.val",
        db: "main",
        where: { "my.cat": "a" },
      }),
    ).toEqual({
      column: "dot.stats.my.val",
      schema: "main",
      conditions: { "my.cat": "a" },
    });

    for (const raw of [
      { tableName: "sales" },
      {
        tbl: "sales",
        col: "category",
        distinct: null,
        db: "main",
        where: "id >= 1",
      },
      {
        name: "sales",
        targetColumn: "category",
        distinct: true,
        condition: { category: "office" },
      },
    ]) {
      const preParsed = StatsCountSchema.parse(raw);
      expect(StatsCountValidationSchema.parse(preParsed)).toEqual(
        StatsCountValidationSchema.parse(raw),
      );
    }

    // Registration schemas and Direct validation reject Code Mode coercions & containers
    expect(
      BasicStatsSchema.safeParse({ table: ["sales"], column: "price" }).success,
    ).toBe(false);
    expect(
      StatsCountSchema.safeParse({ table: "sales", column: 1 }).success,
    ).toBe(false);
    expect(
      StatsCountSchema.safeParse({
        table: "sales",
        column: "category",
        distinct: "yes",
      }).success,
    ).toBe(false);

    for (const badDirectBasic of [
      { table: "sales.price" },
      { table_name: "sales", column_name: "price" },
      { table: ["sales"], column: "price" },
      { table: "   ", tableName: "sales", column: "price" },
      { table: "sales", column: "   ", col: "price" },
      new Map<string, unknown>([
        ["tableName", "sales"],
        ["valueColumn", "price"],
      ]),
      new Set(["sales", "price"]),
      { table: "sales", column: "price", conditions: new Map([["id", 1]]) },
      { table: "sales", column: "price", conditions: new Set([{ column: "id", operator: "=", value: 1 }]) },
    ]) {
      expect(BasicStatsValidationSchema.safeParse(badDirectBasic).success).toBe(
        false,
      );
    }

    for (const badDirectCount of [
      { table_name: "sales", target_column: "category" },
      { table: "sales", column: 1 },
      { table: "sales", column: "category", distinct: 1 },
      { table: "sales", column: "category", distinct: "yes" },
      { table: "   ", tableName: "sales", column: "category" },
      { table: "sales", column: "   ", col: "category" },
      new Set(["sales", "category"]),
      { table: "sales", where: new Set(["id = 1"]) },
      { table: "sales", conditions: new Map([["id", 1]]) },
    ]) {
      expect(StatsCountValidationSchema.safeParse(badDirectCount).success).toBe(
        false,
      );
    }

    // Blank canonical schema is preserved (not overridden by db/database alias)
    expect(
      BasicStatsValidationSchema.parse({
        table: "sales",
        column: "price",
        schema: "   ",
        db: "main",
      }).schema,
    ).toBe("   ");
    expect(
      StatsCountValidationSchema.parse({
        table: "sales",
        schema: "   ",
        db: "main",
      }).schema,
    ).toBe("   ");

    // Registration schemas reject dirty/invalid conditions without leaking "received symbol"
    for (const badCond of [
      new Map([["id", 1]]),
      new Set([{ column: "id", operator: "=", value: 1 }]),
      new Date(),
      Symbol("badCond"),
      ["bad"],
      [null],
      [{ column: "id", operator: "=", value: new Date("invalid") }],
      [{ column: "id", operator: "=", value: /regex/ }],
      JSON.parse('[{"column":"id","operator":"=","value":1,"__proto__":{"polluted":true}}]'),
      JSON.parse('{"__proto__":{"polluted":true}}'),
      '["bad"]',
    ]) {
      const basicRegRes = BasicStatsSchema.safeParse({
        table: "sales",
        column: "price",
        conditions: badCond,
      });
      expect(basicRegRes.success).toBe(false);
      if (!basicRegRes.success) {
        expect(basicRegRes.error.issues.map((i) => i.message).join("; ")).not.toContain(
          "received symbol",
        );
      }

      const countRegRes = StatsCountSchema.safeParse({
        table: "sales",
        conditions: badCond,
      });
      expect(countRegRes.success).toBe(false);
      if (!countRegRes.success) {
        expect(countRegRes.error.issues.map((i) => i.message).join("; ")).not.toContain(
          "received symbol",
        );
      }
    }

    // BasicStats rejects distinct (including distinct: null) consistently across registration and direct validation
    expect(
      BasicStatsSchema.safeParse({
        table: "sales",
        column: "price",
        distinct: null,
      }).success,
    ).toBe(false);
    expect(
      BasicStatsValidationSchema.safeParse({
        table: "sales",
        column: "price",
        distinct: null,
      }).success,
    ).toBe(false);
    expect(
      BasicStatsValidationSchema.safeParse({
        table: "sales",
        column: "price",
        conditions: [{ column: "id", operator: "=", value: new Date() }],
      }).success,
    ).toBe(false);

    // Code Mode schemas retain snake_case, dotted table splitting, Map/Set/tuples, and scalar coercions
    expect(
      BasicStatsCodeModeValidationSchema.parse({ table: "sales.price" }),
    ).toEqual({
      table: "sales",
      column: "price",
    });

    expect(
      BasicStatsCodeModeValidationSchema.parse({
        table_name: "sales",
        column_name: "price",
        where_clause: "id = 1",
      }),
    ).toEqual({
      table: "sales",
      column: "price",
      whereClause: "id = 1",
    });

    expect(
      BasicStatsCodeModeValidationSchema.parse(
        new Map<string, unknown>([
          ["tableName", "sales"],
          ["valueColumn", "price"],
        ]),
      ),
    ).toEqual({ table: "sales", column: "price" });

    expect(
      StatsCountCodeModeValidationSchema.parse({
        table_name: "sales",
        target_column: "category",
        distinct: "yes",
        where_clause: "id > 0",
      }),
    ).toEqual({
      table: "sales",
      column: "category",
      distinct: true,
      whereClause: "id > 0",
    });

    expect(
      StatsCountCodeModeValidationSchema.parse({
        table: "sales",
        column: 1,
        distinct: 0n,
      }),
    ).toEqual({
      table: "sales",
      column: "1",
      distinct: false,
    });

    expect(
      StatsCountCodeModeValidationSchema.parse(new Set(["sales", "category"])),
    ).toEqual({
      table: "sales",
      column: "category",
      distinct: false,
    });
  });

  it("should reject non-plain JS objects, dirty containers, Symbols, cycles, own __proto__/constructor/prototype without leaking symbol errors", () => {
    const dirtyArr = Object.assign(["sales", "price"], { extra: 1 });
    const dirtySet = Object.assign(new Set(["sales", "price"]), { extra: 1 });
    const dirtyMap = Object.assign(new Map([["table", "sales"]]), { extra: 1 });
    const sparseArr: unknown[] = [];
    sparseArr[1] = { column: "id", operator: "=", value: 1 };
    const cyclicObj: Record<string, unknown> = {
      table: "sales",
      column: "price",
    };
    cyclicObj["conditions"] = cyclicObj;
    const symObj: Record<string | symbol, unknown> = {
      table: "sales",
      column: "price",
      [Symbol("k")]: 1,
    };
    const protoObj = JSON.parse(
      '{"table":"sales","column":"price","__proto__":{"polluted":true}}',
    ) as unknown;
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

    for (const badInput of [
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
      { table: "sales", column: "price", conditions: sparseArr },
      cyclicObj,
      symObj,
      protoObj,
      ctorObj,
      prototypeObj,
      { table: "sales", column: "price", conditions: new Date() },
      { table: "sales", where: new RegExp("x") },
      { table: "sales", column: "price", conditions: ["bad"] },
      { table: "sales", column: "price", condition: ["bad"] },
      { table: "sales", column: "price", where: [null] },
      { table: "sales", column: "price", filter: '["bad"]' },
      { table: "sales", column: "price", conditions: Symbol("sym") },
    ]) {
      for (const schema of [
        BasicStatsValidationSchema,
        BasicStatsCodeModeValidationSchema,
        StatsCountValidationSchema,
        StatsCountCodeModeValidationSchema,
      ]) {
        const res = schema.safeParse(badInput);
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
      BasicStatsValidationSchema.safeParse({
        table: "sales",
        column: "price",
        conditions: [sharedCond, sharedCond],
      }).success,
    ).toBe(true);

    expect(Object.getOwnPropertyDescriptor(Object.prototype, "polluted")).toBe(
      undefined,
    );
  });
});
