/**
 * Stats Part 7 Symbol-Input Shielding Regression Tests
 *
 * Ensures raw `Symbol` values (direct, array elements, Set/Array singletons,
 * condition fields, and top-level payloads) never leak `"received symbol"` across
 * any registration, post-preprocess, or validation schema for:
 * - `sqlite_stats_hypothesis`
 * - `sqlite_window_row_number` / `sqlite_stats_windowRowNumber`
 */

import { describe, it, expect } from "vitest";
import {
  HypothesisCodeModePostPreprocessSchema,
  HypothesisCodeModeValidationSchema,
  HypothesisDirectPostPreprocessSchema,
  HypothesisSchema,
  HypothesisValidationSchema,
} from "../../../../src/adapters/sqlite/schemas/stats.js";
import {
  WindowRowNumberCodeModePostPreprocessSchema,
  WindowRowNumberCodeModeValidationSchema,
  WindowRowNumberDirectPostPreprocessSchema,
  WindowRowNumberSchema,
  WindowRowNumberValidationSchema,
} from "../../../../src/adapters/sqlite/schemas/stats/advanced.js";
import {
  RowNumberCodeModePostPreprocessSchema,
  RowNumberDirectPostPreprocessSchema,
  RowNumberSchema,
} from "../../../../src/adapters/sqlite-native/tools/window/schemas.js";

function expectRejectedWithoutSymbolLeak(
  label: string,
  res: { success: boolean; error?: { issues: readonly { message: string }[] } },
): void {
  expect(res.success, `Expected ${label} to reject`).toBe(false);
  if (!res.success && res.error !== undefined) {
    const msg = res.error.issues.map((i) => i.message).join("; ");
    expect(msg, `${label} leaked 'received symbol'`).not.toMatch(
      /received symbol/i,
    );
  }
}

describe("Stats Part 7 Symbol-Input Shielding", () => {
  const sym = Symbol("bad");

  it("shields Symbol inputs across all Hypothesis schemas without leaking 'received symbol'", () => {
    const schemas = [
      ["HypothesisSchema", HypothesisSchema],
      [
        "HypothesisDirectPostPreprocessSchema",
        HypothesisDirectPostPreprocessSchema,
      ],
      ["HypothesisValidationSchema", HypothesisValidationSchema],
      [
        "HypothesisCodeModePostPreprocessSchema",
        HypothesisCodeModePostPreprocessSchema,
      ],
      [
        "HypothesisCodeModeValidationSchema",
        HypothesisCodeModeValidationSchema,
      ],
    ] as const;

    const payloads: readonly Record<string, unknown>[] = [
      { table: sym, column: "price", testType: "ttest_one" },
      { tableName: sym, column: "price", testType: "ttest_one" },
      { table: "sales", column: sym, testType: "ttest_one" },
      { table: "sales", columnName: sym, testType: "ttest_one" },
      { table: "sales", column: "price", column2: sym, testType: "ttest_two" },
      {
        table: "sales",
        column: "price",
        groupColumn: sym,
        testType: "chi_square",
      },
      { table: "sales", column: "price", testType: sym },
      { table: "sales", column: "price", test: sym, testType: "ttest_one" },
      { table: "sales", columns: sym, testType: "ttest_two" },
      { table: "sales", columns: [sym], testType: "ttest_two" },
      { table: "sales", cols: [sym], testType: "ttest_two" },
      {
        table: "sales",
        column: "price",
        testType: "ttest_one",
        expectedMean: sym,
      },
      {
        table: "sales",
        column: "price",
        testType: "ttest_one",
        mu: sym,
      },
      {
        table: "sales",
        column: "price",
        testType: "ttest_one",
        schema: sym,
      },
      {
        table: "sales",
        column: "price",
        testType: "ttest_one",
        whereClause: sym,
      },
      {
        table: "sales",
        column: "price",
        testType: "ttest_one",
        conditions: sym,
      },
      {
        table: "sales",
        column: "price",
        testType: "ttest_one",
        conditions: [sym],
      },
      {
        table: "sales",
        column: "price",
        testType: "ttest_one",
        conditions: [{ column: sym, operator: "=", value: 1 }],
      },
      {
        table: "sales",
        column: "price",
        testType: "ttest_one",
        conditions: [{ column: "id", operator: "=", value: 1, isExpression: sym }],
      },
    ];

    for (const [name, schema] of schemas) {
      for (const payload of payloads) {
        expectRejectedWithoutSymbolLeak(name, schema.safeParse(payload));
      }
    }

    const codeModePostPayloads: readonly Record<string, unknown>[] = [
      { table: [sym], column: "price", testType: "ttest_one" },
      { table: new Set([sym]), column: "price", testType: "ttest_one" },
      { table: "sales", column: new Set([sym]), testType: "ttest_one" },
      { table: "sales", column2: new Set([sym]), testType: "ttest_two" },
      { table: "sales", groupColumn: new Set([sym]), testType: "chi_square" },
      { table: "sales", columns: new Set([sym]), testType: "ttest_two" },
      {
        table: "sales",
        column: "price",
        testType: "ttest_one",
        expectedMean: [sym],
      },
      {
        table: "sales",
        column: "price",
        testType: "ttest_one",
        conditions: new Set([sym]),
      },
    ];
    for (const payload of codeModePostPayloads) {
      expectRejectedWithoutSymbolLeak(
        "HypothesisCodeModePostPreprocessSchema(container)",
        HypothesisCodeModePostPreprocessSchema.safeParse(payload),
      );
    }

    for (const topSym of [sym, [sym]] as const) {
      expectRejectedWithoutSymbolLeak(
        "HypothesisValidationSchema(top)",
        HypothesisValidationSchema.safeParse(topSym),
      );
      expectRejectedWithoutSymbolLeak(
        "HypothesisCodeModeValidationSchema(top)",
        HypothesisCodeModeValidationSchema.safeParse(topSym),
      );
    }

    expectRejectedWithoutSymbolLeak(
      "HypothesisSchema.shape.columns",
      HypothesisSchema.shape.columns.safeParse([sym]),
    );
    expectRejectedWithoutSymbolLeak(
      "HypothesisSchema.shape.expectedMean",
      HypothesisSchema.shape.expectedMean.safeParse(sym),
    );
    expectRejectedWithoutSymbolLeak(
      "HypothesisSchema.shape.testType",
      HypothesisSchema.shape.testType.safeParse(sym),
    );
  });

  it("shields Symbol inputs across all WindowRowNumber schemas without leaking 'received symbol'", () => {
    expect(RowNumberSchema).toBe(WindowRowNumberSchema);
    expect(RowNumberDirectPostPreprocessSchema).toBe(
      WindowRowNumberDirectPostPreprocessSchema,
    );
    expect(RowNumberCodeModePostPreprocessSchema).toBe(
      WindowRowNumberCodeModePostPreprocessSchema,
    );

    const schemas = [
      ["WindowRowNumberSchema", WindowRowNumberSchema],
      [
        "WindowRowNumberDirectPostPreprocessSchema",
        WindowRowNumberDirectPostPreprocessSchema,
      ],
      ["WindowRowNumberValidationSchema", WindowRowNumberValidationSchema],
      [
        "WindowRowNumberCodeModePostPreprocessSchema",
        WindowRowNumberCodeModePostPreprocessSchema,
      ],
      [
        "WindowRowNumberCodeModeValidationSchema",
        WindowRowNumberCodeModeValidationSchema,
      ],
    ] as const;

    const payloads: readonly Record<string, unknown>[] = [
      { table: sym, orderBy: "price" },
      { tableName: sym, orderBy: "price" },
      { table: "sales", orderBy: sym },
      { table: "sales", orderColumn: sym },
      { table: "sales", orderBy: "price", direction: sym },
      { table: "sales", orderBy: "price", dir: sym },
      { table: "sales", orderBy: "price", partitionBy: sym },
      { table: "sales", orderBy: "price", groupBy: sym },
      { table: "sales", orderBy: "price", selectColumns: sym },
      { table: "sales", orderBy: "price", selectColumns: [sym] },
      { table: "sales", orderBy: "price", cols: [sym] },
      { table: "sales", orderBy: "price", limit: sym },
      { table: "sales", orderBy: "price", n: sym },
      { table: "sales", orderBy: "price", offset: sym },
      { table: "sales", orderBy: "price", skip: sym },
      { table: "sales", orderBy: "price", schema: sym },
      { table: "sales", orderBy: "price", whereClause: sym },
      { table: "sales", orderBy: "price", conditions: sym },
      { table: "sales", orderBy: "price", conditions: [sym] },
      {
        table: "sales",
        orderBy: "price",
        conditions: [{ column: sym, operator: "=", value: 1 }],
      },
      {
        table: "sales",
        orderBy: "price",
        conditions: [{ column: "id", operator: "=", value: 1, isExpression: sym }],
      },
    ];

    for (const [name, schema] of schemas) {
      for (const payload of payloads) {
        expectRejectedWithoutSymbolLeak(name, schema.safeParse(payload));
      }
    }

    const codeModePostPayloads: readonly Record<string, unknown>[] = [
      { table: [sym], orderBy: "price" },
      { table: new Set([sym]), orderBy: "price" },
      { table: "sales", orderBy: [sym] },
      { table: "sales", orderBy: new Set([sym]) },
      { table: "sales", orderBy: "price", partitionBy: new Set([sym]) },
      { table: "sales", orderBy: "price", selectColumns: new Set([sym]) },
      { table: "sales", orderBy: "price", limit: [sym] },
      { table: "sales", orderBy: "price", offset: [sym] },
      { table: "sales", orderBy: "price", conditions: new Set([sym]) },
    ];
    for (const payload of codeModePostPayloads) {
      expectRejectedWithoutSymbolLeak(
        "WindowRowNumberCodeModePostPreprocessSchema(container)",
        WindowRowNumberCodeModePostPreprocessSchema.safeParse(payload),
      );
    }

    for (const topSym of [sym, [sym]] as const) {
      expectRejectedWithoutSymbolLeak(
        "WindowRowNumberValidationSchema(top)",
        WindowRowNumberValidationSchema.safeParse(topSym),
      );
      expectRejectedWithoutSymbolLeak(
        "WindowRowNumberCodeModeValidationSchema(top)",
        WindowRowNumberCodeModeValidationSchema.safeParse(topSym),
      );
    }

    expectRejectedWithoutSymbolLeak(
      "WindowRowNumberDirectPostPreprocessSchema.shape.selectColumns",
      WindowRowNumberDirectPostPreprocessSchema.shape.selectColumns.safeParse([
        sym,
      ]),
    );
    expectRejectedWithoutSymbolLeak(
      "WindowRowNumberCodeModePostPreprocessSchema.shape.selectColumns",
      WindowRowNumberCodeModePostPreprocessSchema.shape.selectColumns.safeParse([
        sym,
      ]),
    );
  });
});
