/**
 * Stats Part 6 Schema & Preprocess Contract Tests
 *
 * Synchronous Zod schema and preprocessing tests for `sqlite_stats_outliers`
 * and `sqlite_stats_regression` (`OutlierSchema` / `OutlierValidationSchema` /
 * `OutlierCodeModeValidationSchema` and `RegressionSchema` /
 * `RegressionValidationSchema` / `RegressionCodeModeValidationSchema`):
 * - Top-level ZodObject JSON Schema exposure (`additionalProperties: false`, field descriptions,
 *   no required lock-in, zero defaults/nulls, and no field-level `default` clobbering)
 * - Direct MCP pre-parse + validation idempotency and strict Code Mode gating
 * - Code Mode `Map`, `Set`, tuple, CSV/JSON `columns`, omitted-`table` promotion, and wrapper coercion
 * - Boundary rejection (`threshold <= 0`, `maxOutliers` `< 1` or `> 500`, `limit` `< 1` or `> 1000`,
 *   `degree` `< 1` or `> 3`, hex strings, invalid `columns` arity)
 * - Dirty containers, Symbols, own `__proto__`, and non-plain JS object rejection in both modes
 */

import { describe, it, expect } from "vitest";
import { z } from "zod";
import {
  OutlierCodeModeValidationSchema,
  OutlierSchema,
  OutlierValidationSchema,
  RegressionCodeModeValidationSchema,
  RegressionSchema,
  RegressionValidationSchema,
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

describe("Stats Tools Part 6 (Dual Schema & Preprocess Contract)", () => {
  it("should expose full MCP JSON Schema properties, descriptions, additionalProperties: false, and no default clobbering", () => {
    expect(OutlierSchema._zod.def.type).toBe("object");
    expect(RegressionSchema._zod.def.type).toBe("object");

    const outlierJson = z.toJSONSchema(OutlierSchema, { io: "input" });
    assertNoDefaultOrNullSchema(outlierJson);
    expect(outlierJson.type).toBe("object");
    expect(outlierJson.additionalProperties).toBe(false);
    expect(outlierJson.required).toBeUndefined();
    expect(Object.keys(outlierJson.properties ?? {}).length).toBe(32);

    for (const noDefaultKey of [
      "method",
      "threshold",
      "limit",
      "maxOutliers",
    ]) {
      const prop = isRecord(outlierJson.properties)
        ? outlierJson.properties[noDefaultKey]
        : undefined;
      expect(
        isRecord(prop) && "default" in prop,
        `OutlierSchema '${noDefaultKey}' must not define a pre-parse default`,
      ).toBe(false);
    }

    const maxOutliersProp = isRecord(outlierJson.properties)
      ? outlierJson.properties["maxOutliers"]
      : undefined;
    expect(isRecord(maxOutliersProp) ? maxOutliersProp["maximum"] : 0).toBe(
      500,
    );

    for (const [propName, propDef] of Object.entries(
      outlierJson.properties ?? {},
    )) {
      expect(
        isRecord(propDef) &&
          typeof propDef["description"] === "string" &&
          propDef["description"].trim().length > 0,
        `OutlierSchema property '${propName}' must have a description`,
      ).toBe(true);
    }

    const regJson = z.toJSONSchema(RegressionSchema, { io: "input" });
    assertNoDefaultOrNullSchema(regJson);
    expect(regJson.type).toBe("object");
    expect(regJson.additionalProperties).toBe(false);
    expect(regJson.required).toBeUndefined();
    expect(Object.keys(regJson.properties ?? {}).length).toBe(44);

    const degreeProp = isRecord(regJson.properties)
      ? regJson.properties["degree"]
      : undefined;
    expect(
      isRecord(degreeProp) && "default" in degreeProp,
      "RegressionSchema 'degree' must not define a pre-parse default",
    ).toBe(false);

    for (const [propName, propDef] of Object.entries(
      regJson.properties ?? {},
    )) {
      expect(
        isRecord(propDef) &&
          typeof propDef["description"] === "string" &&
          propDef["description"].trim().length > 0,
        `RegressionSchema property '${propName}' must have a description`,
      ).toBe(true);
    }
  });

  it("should preserve Direct MCP pre-parse + validation idempotency and gate Code Mode coercions", () => {
    for (const raw of [
      { tableName: "sales", columnName: "price" },
      {
        tbl: "sales",
        col: "price",
        method: "zscore",
        zThreshold: 2.5,
        max: 15,
        db: "main",
        where: "price >= 10",
      },
      {
        name: "sales",
        field: "price",
        iqrMultiplier: 1.8,
        maxResults: 200,
        database: "main",
        condition: { category: "office" },
      },
      {
        table: null,
        tableName: "sales",
        column: null,
        valueColumn: "price",
        method: null,
        threshold: null,
        multiplier: 2,
        limit: null,
        maxOutliers: null,
        n: 25,
        schema: null,
        alias: "main",
        whereClause: null,
      },
      { column: "sales.price", count: 8 },
    ]) {
      const preParsed = OutlierSchema.parse(raw);
      expect(OutlierValidationSchema.parse(preParsed)).toEqual(
        OutlierValidationSchema.parse(raw),
      );
    }

    for (const raw of [
      { tableName: "sales", x: "quantity", y: "price" },
      {
        tbl: "sales",
        independent: "quantity",
        dependent: "price",
        order: 2,
        db: "main",
        where: "price >= 10",
      },
      {
        name: "sales",
        col1: "quantity",
        col2: "price",
        polyDegree: 3,
        database: "main",
        filter: [{ column: "id", operator: "=", value: 1 }],
      },
      {
        table: "sales",
        columns: ["quantity", "price"],
        type: 2,
      },
      {
        table: "sales",
        cols: ["quantity", "price"],
      },
      {
        table: null,
        tableName: "sales",
        xColumn: null,
        column1: "quantity",
        yColumn: null,
        column2: "price",
        degree: null,
        polynomialDegree: 3,
        schema: null,
        alias: "main",
        whereClause: null,
      },
      { xColumn: "sales.quantity", yColumn: "price" },
      { columns: ["sales.quantity", "price"] },
    ]) {
      const preParsed = RegressionSchema.parse(raw);
      expect(RegressionValidationSchema.parse(preParsed)).toEqual(
        RegressionValidationSchema.parse(raw),
      );
    }

    // Registration schemas & Direct MCP validation reject Code Mode coercions, snake_case, and containers
    for (const codeModeOnlyOutlier of [
      { table: "sales.price", top: 10 },
      { table: "sales", column: "price", method: "z-score" },
      { table: "sales", column: "price", threshold: "1.5" },
      { table: "sales", column: "price", maxOutliers: "20" },
      { table: "sales", column: "price", limit: 10n },
      { table: ["sales"], column: "price" },
      { table: "sales", column: new Set(["price"]) },
      {
        table_name: "sales",
        target_column: "price",
        z_threshold: 2.2,
        max_outliers: 120,
        where_clause: "id > 0",
      },
      ["sales", "price", "zscore", 2.0],
      new Set(["sales", "price"]),
      new Map<string, unknown>([
        ["table", ["main", "sales"]],
        ["column", new Set(["price"])],
        ["iqr_multiplier", 1.5],
      ]),
    ]) {
      expect(OutlierValidationSchema.safeParse(codeModeOnlyOutlier).success).toBe(
        false,
      );
      expect(
        OutlierCodeModeValidationSchema.safeParse(codeModeOnlyOutlier).success,
      ).toBe(true);
    }
    for (const strictOutlierRejected of [
      { table: "sales", column: "price", method: "z-score" },
      { table: "sales", column: "price", threshold: "1.5" },
      { table: "sales", column: "price", maxOutliers: "20" },
      { table: "sales", column: "price", limit: 10n },
      { table: ["sales"], column: "price" },
      { table_name: "sales", target_column: "price" },
      { table: "sales", column: "price", conditions: new Map([["id", 1]]) },
      {
        table: "sales",
        column: "price",
        conditions: new Set([{ column: "id", operator: "=", value: 1 }]),
      },
    ]) {
      expect(OutlierSchema.safeParse(strictOutlierRejected).success).toBe(
        false,
      );
    }

    for (const blankOverrideOutlier of [
      { table: "   ", tableName: "sales", column: "price" },
      { table: "sales", column: "   ", col: "price" },
      { column: "   ", col: "sales.price" },
      {
        table: "sales",
        column: "price",
        conditions: new Map([["id", 1]]),
      },
    ]) {
      expect(
        OutlierValidationSchema.safeParse(blankOverrideOutlier).success,
      ).toBe(false);
    }
    expect(
      OutlierValidationSchema.parse({
        table: "sales",
        column: "price",
        schema: "   ",
        db: "main",
      }).schema,
    ).toBe("   ");

    for (const codeModeOnlyReg of [
      { table: "sales.quantity", yColumn: "price" },
      { table: "sales", xColumn: "quantity", yColumn: "price", degree: "2" },
      {
        table: "sales",
        xColumn: "quantity",
        yColumn: "price",
        type: "quadratic",
      },
      { table: "sales", columns: "quantity, price" },
      { table: "sales", cols: '["quantity", "price"]' },
      { table: "sales", columns: new Set(["quantity", "price"]) },
      { columns: ["sales", "quantity", "price"], polynomial_degree: "cubic" },
      { table: ["sales"], xColumn: "quantity", yColumn: "price" },
      {
        table_name: "sales",
        independent_column: "quantity",
        dependent_column: "price",
        poly_degree: 2,
        where_clause: "price > 0",
      },
      ["sales", "quantity", "price", 2],
      new Set(["sales", "quantity", "price"]),
      new Map<string, unknown>([
        ["table", ["main", "sales"]],
        ["x_column", "quantity"],
        ["y_column", "price"],
      ]),
    ]) {
      expect(RegressionValidationSchema.safeParse(codeModeOnlyReg).success).toBe(
        false,
      );
      expect(
        RegressionCodeModeValidationSchema.safeParse(codeModeOnlyReg).success,
      ).toBe(true);
    }
    for (const strictRegRejected of [
      { table: "sales", xColumn: "quantity", yColumn: "price", degree: "2" },
      {
        table: "sales",
        xColumn: "quantity",
        yColumn: "price",
        type: "quadratic",
      },
      { table: "sales", columns: "quantity, price" },
      { table: "sales", columns: new Set(["quantity", "price"]) },
      { table: ["sales"], xColumn: "quantity", yColumn: "price" },
      { table_name: "sales", x_column: "quantity", y_column: "price" },
      {
        table: "sales",
        xColumn: "quantity",
        yColumn: "price",
        conditions: new Map([["id", 1]]),
      },
      {
        table: "sales",
        xColumn: "quantity",
        yColumn: "price",
        conditions: new Set([{ column: "id", operator: "=", value: 1 }]),
      },
    ]) {
      expect(RegressionSchema.safeParse(strictRegRejected).success).toBe(false);
    }

    for (const blankOverrideReg of [
      {
        table: "   ",
        tableName: "sales",
        xColumn: "quantity",
        yColumn: "price",
      },
      {
        table: "sales",
        xColumn: "   ",
        col1: "quantity",
        yColumn: "price",
      },
      {
        table: "sales",
        xColumn: "quantity",
        yColumn: "   ",
        col2: "price",
      },
      {
        table: "sales",
        xColumn: "   ",
        columns: ["quantity", "price"],
      },
      {
        table: "sales",
        yColumn: "   ",
        columns: ["quantity", "price"],
      },
      {
        xColumn: "   ",
        col1: "sales.quantity",
        yColumn: "price",
      },
      {
        xColumn: "   ",
        columns: ["sales.quantity", "price"],
      },
      {
        yColumn: "   ",
        col2: "sales.price",
        xColumn: "quantity",
      },
      {
        yColumn: "   ",
        columns: ["quantity", "sales.price"],
      },
      {
        table: "sales",
        xColumn: "quantity",
        yColumn: "price",
        columns: ['""', '""'],
      },
      {
        table: "sales",
        xColumn: "quantity",
        yColumn: "price",
        cols: ['""', "price"],
      },
      {
        table: "sales",
        xColumn: "quantity",
        yColumn: "price",
        conditions: new Map([["id", 1]]),
      },
    ]) {
      expect(
        RegressionValidationSchema.safeParse(blankOverrideReg).success,
      ).toBe(false);
    }
    expect(
      RegressionValidationSchema.parse({
        table: "sales",
        xColumn: "quantity",
        yColumn: "price",
        schema: "   ",
        db: "main",
      }).schema,
    ).toBe("   ");

    // Code Mode retains snake_case, Map/Set/tuples, and scalar/enum coercions
    expect(
      OutlierCodeModeValidationSchema.parse({
        table_name: "sales",
        target_column: "price",
        z_threshold: 2.2,
        max_outliers: 120,
        where_clause: "id > 0",
      }),
    ).toEqual({
      table: "sales",
      column: "price",
      method: "iqr",
      threshold: 2.2,
      limit: 100,
      maxOutliers: 120,
      whereClause: "id > 0",
    });

    expect(
      OutlierCodeModeValidationSchema.parse(
        new Map<string, unknown>([
          ["table", ["main", "sales"]],
          ["column", new Set(["price"])],
          ["iqr_multiplier", 1.5],
        ]),
      ),
    ).toEqual({
      schema: "main",
      table: "sales",
      column: "price",
      method: "iqr",
      threshold: 1.5,
      limit: 100,
      maxOutliers: 50,
    });

    expect(
      OutlierCodeModeValidationSchema.parse([
        "sales",
        "price",
        "z-score",
        "2.5",
        10,
      ]),
    ).toEqual({
      table: "sales",
      column: "price",
      method: "zscore",
      threshold: 2.5,
      limit: 100,
      maxOutliers: 10,
    });

    expect(
      RegressionCodeModeValidationSchema.parse({
        table_name: "sales",
        independent_column: "quantity",
        dependent_column: "price",
        poly_degree: 2,
        where_clause: "price > 0",
      }),
    ).toEqual({
      table: "sales",
      xColumn: "quantity",
      yColumn: "price",
      degree: 2,
      whereClause: "price > 0",
    });

    expect(
      RegressionCodeModeValidationSchema.parse({
        columns: ["sales", "quantity", "price"],
        polynomial_degree: "cubic",
      }),
    ).toEqual({
      table: "sales",
      xColumn: "quantity",
      yColumn: "price",
      degree: 3,
    });
  });

  it("should reject boundary violations, unknown keys, dirty containers, Symbols, own __proto__, and non-plain JS objects in both modes", () => {
    const symKeyObj = {
      table: "sales",
      column: "price",
      xColumn: "quantity",
      yColumn: "price",
      [Symbol("k")]: 1,
    };
    const ownProtoObj: Record<string, unknown> = {
      table: "sales",
      column: "price",
      xColumn: "quantity",
      yColumn: "price",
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
      xColumn: "quantity",
      yColumn: "price",
    };
    cyclicObj["conditions"] = cyclicObj;
    const ctorObj = {
      table: "sales",
      column: "price",
      xColumn: "quantity",
      yColumn: "price",
      constructor: "polluted",
    };
    const prototypeObj = {
      table: "sales",
      column: "price",
      xColumn: "quantity",
      yColumn: "price",
      prototype: "polluted",
    };

    const sharedBadObjects = [
      new Date(),
      /regex/,
      new Uint8Array([1, 2, 3]),
      new ArrayBuffer(8),
      [new Date()],
      Object.create({ table: "sales", column: "price" }),
      new Error("boom"),
      new URL("https://example.com"),
      new CustomBox(),
      dirtyArr,
      dirtySet,
      dirtyMap,
      {
        table: "sales",
        column: "price",
        xColumn: "quantity",
        yColumn: "price",
        conditions: sparseConds,
      },
      cyclicObj,
      symKeyObj,
      ownProtoObj,
      ctorObj,
      prototypeObj,
    ];

    for (const badOutlier of [
      {},
      { table: "sales" },
      { column: "price" },
      { table: "sales", column: "price", method: "bogus" },
      { table: "sales", column: "price", threshold: 0 },
      { table: "sales", column: "price", threshold: -1.5 },
      { table: "sales", column: "price", threshold: "0x02" },
      { table: "sales", column: "price", maxOutliers: 0 },
      { table: "sales", column: "price", maxOutliers: 501 },
      { table: "sales", column: "price", maxOutliers: 2.5 },
      { table: "sales", column: "price", limit: 0 },
      { table: "sales", column: "price", limit: 1001 },
      { table: "sales", column: "price", unexpectedKey: true },
      { table: "sales", column: "price", conditions: new Date() },
      { table: "sales", column: "price", threshold: new Date() },
      ...sharedBadObjects,
    ]) {
      const directRes = OutlierValidationSchema.safeParse(badOutlier);
      expect(
        directRes.success,
        `Expected OutlierValidationSchema to reject ${String(badOutlier)}`,
      ).toBe(false);
      if (!directRes.success) {
        const msg = directRes.error.issues.map((i) => i.message).join("; ");
        expect(msg).not.toContain("received symbol");
      }
      const cmRes = OutlierCodeModeValidationSchema.safeParse(badOutlier);
      expect(
        cmRes.success,
        `Expected OutlierCodeModeValidationSchema to reject ${String(badOutlier)}`,
      ).toBe(false);
      if (!cmRes.success) {
        const msg = cmRes.error.issues.map((i) => i.message).join("; ");
        expect(msg).not.toContain("received symbol");
      }
    }

    expect(
      OutlierSchema.safeParse({
        table: "sales",
        column: "price",
        unexpectedKey: 1,
      }).success,
    ).toBe(false);

    for (const badReg of [
      {},
      { table: "sales" },
      { table: "sales", xColumn: "quantity" },
      { table: "sales", yColumn: "price" },
      { table: "sales", columns: [] },
      { table: "sales", columns: ["only_one"] },
      { table: "sales", columns: ["a", "b", "c", "d"] },
      { table: "sales", columns: sparseCols },
      { table: "sales", xColumn: "quantity", yColumn: "price", degree: 0 },
      { table: "sales", xColumn: "quantity", yColumn: "price", degree: 4 },
      { table: "sales", xColumn: "quantity", yColumn: "price", degree: 1.5 },
      { table: "sales", xColumn: "quantity", yColumn: "price", degree: "0x02" },
      {
        table: "sales",
        xColumn: "quantity",
        yColumn: "price",
        unexpectedKey: true,
      },
      {
        table: "sales",
        xColumn: "quantity",
        yColumn: "price",
        conditions: new Date(),
      },
      { table: "sales", columns: new Date() },
      ...sharedBadObjects,
    ]) {
      const directRes = RegressionValidationSchema.safeParse(badReg);
      expect(
        directRes.success,
        `Expected RegressionValidationSchema to reject ${String(badReg)}`,
      ).toBe(false);
      if (!directRes.success) {
        const msg = directRes.error.issues.map((i) => i.message).join("; ");
        expect(msg).not.toContain("received symbol");
      }
      const cmRes = RegressionCodeModeValidationSchema.safeParse(badReg);
      expect(
        cmRes.success,
        `Expected RegressionCodeModeValidationSchema to reject ${String(badReg)}`,
      ).toBe(false);
      if (!cmRes.success) {
        const msg = cmRes.error.issues.map((i) => i.message).join("; ");
        expect(msg).not.toContain("received symbol");
      }
    }

    // Shared (non-cyclic) DAG condition references remain valid
    const sharedCond = { column: "id", operator: "=", value: 1 };
    expect(
      OutlierValidationSchema.safeParse({
        table: "sales",
        column: "price",
        conditions: [sharedCond, sharedCond],
      }).success,
    ).toBe(true);
    expect(
      RegressionValidationSchema.safeParse({
        table: "sales",
        xColumn: "quantity",
        yColumn: "price",
        conditions: [sharedCond, sharedCond],
      }).success,
    ).toBe(true);

    expect(
      RegressionSchema.safeParse({
        table: "sales",
        xColumn: "quantity",
        yColumn: "price",
        unexpectedKey: 1,
      }).success,
    ).toBe(false);

    for (const topPrimitive of [null, undefined, 123, "sales"]) {
      for (const schema of [
        OutlierValidationSchema,
        OutlierCodeModeValidationSchema,
        RegressionValidationSchema,
        RegressionCodeModeValidationSchema,
      ]) {
        const res = schema.safeParse(topPrimitive);
        expect(res.success).toBe(false);
        if (!res.success) {
          const msg = res.error.issues.map((i) => i.message).join("; ");
          expect(msg).not.toContain("received symbol");
        }
      }
    }

    expect(Object.getOwnPropertyDescriptor(Object.prototype, "polluted")).toBe(
      undefined,
    );
  });

  it("derives omitted table from dotted yColumn even when xColumn is non-dotted in Direct MCP", () => {
    const parsed = RegressionValidationSchema.safeParse({
      xColumn: "x",
      yColumn: "sales.y",
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.table).toBe("sales");
      expect(parsed.data.xColumn).toBe("x");
      expect(parsed.data.yColumn).toBe("y");
    }
  });
});
