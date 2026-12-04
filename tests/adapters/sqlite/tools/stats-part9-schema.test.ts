/**
 * Stats Part 9 Schema & Preprocess Contract Tests
 *
 * Synchronous Zod schema and preprocessing tests for `sqlite_window_running_total`,
 * `sqlite_stats_windowRunningTotal`, `sqlite_window_moving_avg`, and `sqlite_stats_windowMovingAvg`
 * (`WindowRunningTotalSchema` / `RunningTotalSchema` / `WindowRunningTotalValidationSchema` and
 * `WindowMovingAvgSchema` / `MovingAverageSchema` / `WindowMovingAvgValidationSchema`):
 * - Top-level ZodObject JSON Schema exposure (`additionalProperties: false`, field descriptions,
 *   no required lock-in, and no field-level `default` clobbering)
 * - Pre-parse + validation idempotency across aliases, `null` fallbacks, snake_case, and tuples
 * - Boundary rejection (`windowSize < 1`, float `windowSize`, `preceding < 0`, `following < 0`,
 *   `limit < 1` or `> 1000`, `offset < 0`, `selectColumns: []`, hex strings, `NaN`, unknown keys)
 * - Non-plain JS object (`Date`, `RegExp`, `Uint8Array`, `ArrayBuffer`) rejection
 */

import { describe, it, expect, afterEach } from "vitest";
import { z } from "zod";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import {
  WindowRunningTotalSchema,
  WindowRunningTotalValidationSchema,
  WindowRunningTotalCodeModeValidationSchema,
  WindowMovingAvgSchema,
  WindowMovingAvgValidationSchema,
  WindowMovingAvgCodeModeValidationSchema,
  preprocessWindowRunningTotalDirectBase,
  preprocessWindowMovingAvgDirectBase,
} from "../../../../src/adapters/sqlite/schemas/stats/advanced.js";
import {
  RunningTotalSchema,
  RunningTotalValidationSchema,
  RunningTotalCodeModeValidationSchema,
  MovingAverageSchema,
  MovingAverageValidationSchema,
  MovingAverageCodeModeValidationSchema,
} from "../../../../src/adapters/sqlite-native/tools/window/schemas.js";
import { isRecord } from "../../../../src/utils/type-guards.js";

describe("Stats Tools Part 9 (Dual Schema & Preprocess Contract)", () => {
  afterEach(() => {
    clearToolScopes();
  });
  it("should expose full MCP JSON Schema properties, descriptions, additionalProperties: false, and no default clobbering", () => {
    expect(WindowRunningTotalSchema._zod.def.type).toBe("object");
    expect(WindowMovingAvgSchema._zod.def.type).toBe("object");
    expect(RunningTotalSchema).toBe(WindowRunningTotalSchema);
    expect(RunningTotalValidationSchema).toBe(
      WindowRunningTotalValidationSchema,
    );
    expect(RunningTotalCodeModeValidationSchema).toBe(
      WindowRunningTotalCodeModeValidationSchema,
    );
    expect(MovingAverageSchema).toBe(WindowMovingAvgSchema);
    expect(MovingAverageValidationSchema).toBe(
      WindowMovingAvgValidationSchema,
    );
    expect(MovingAverageCodeModeValidationSchema).toBe(
      WindowMovingAvgCodeModeValidationSchema,
    );

    const rtJson = z.toJSONSchema(WindowRunningTotalSchema, { io: "input" });
    expect(rtJson.type).toBe("object");
    expect(rtJson.additionalProperties).toBe(false);
    expect(rtJson.required).toBeUndefined();
    expect(Object.keys(rtJson.properties ?? {}).length).toBe(58);

    for (const noDefaultKey of ["limit", "maxRows", "offset", "pageOffset"]) {
      const prop = isRecord(rtJson.properties)
        ? rtJson.properties[noDefaultKey]
        : undefined;
      expect(
        isRecord(prop) && "default" in prop,
        `WindowRunningTotalSchema '${noDefaultKey}' must not define a pre-parse default`,
      ).toBe(false);
    }

    for (const [propName, propDef] of Object.entries(rtJson.properties ?? {})) {
      expect(
        isRecord(propDef) &&
          typeof propDef["description"] === "string" &&
          propDef["description"].trim().length > 0,
        `WindowRunningTotalSchema property '${propName}' must have a description`,
      ).toBe(true);
    }

    const maJson = z.toJSONSchema(WindowMovingAvgSchema, { io: "input" });
    expect(maJson.type).toBe("object");
    expect(maJson.additionalProperties).toBe(false);
    expect(maJson.required).toBeUndefined();
    expect(Object.keys(maJson.properties ?? {}).length).toBe(74);

    for (const noDefaultKey of [
      "windowSize",
      "window",
      "size",
      "period",
      "preceding",
      "following",
      "limit",
      "maxRows",
      "offset",
      "pageOffset",
    ]) {
      const prop = isRecord(maJson.properties)
        ? maJson.properties[noDefaultKey]
        : undefined;
      expect(
        isRecord(prop) && "default" in prop,
        `WindowMovingAvgSchema '${noDefaultKey}' must not define a pre-parse default`,
      ).toBe(false);
    }

    for (const [propName, propDef] of Object.entries(maJson.properties ?? {})) {
      expect(
        isRecord(propDef) &&
          typeof propDef["description"] === "string" &&
          propDef["description"].trim().length > 0,
        `WindowMovingAvgSchema property '${propName}' must have a description`,
      ).toBe(true);
    }
  });

  it("should preserve pre-parse + validation idempotency for WindowRunningTotal across aliases, null fallbacks, snake_case, and containers", () => {
    for (const raw of [
      {
        tableName: "sales",
        sumColumn: "amount",
        orderColumn: "id",
        direction: "DESC",
        maxRows: 35,
      },
      {
        tbl: "sales",
        totalColumn: "amount",
        sortBy: "created_at",
        orderDirection: "ASC",
        partitionColumn: "dept",
        includeColumns: ["id", "amount"],
        top: 15,
        skip: 3,
        db: "main",
        where: "amount >= 10",
      },
      {
        table: null,
        tableName: "sales",
        column: null,
        valueColumn: "amount",
        orderBy: null,
        sort: "id ASC",
        partitionBy: null,
        groupBy: "dept",
        selectColumns: null,
        cols: ["id", "dept"],
        limit: null,
        maxResults: 25,
        offset: null,
        pageOffset: 4,
        schema: null,
        alias: "main",
        whereClause: null,
      },
    ]) {
      const preParsed = WindowRunningTotalSchema.parse(raw);
      expect(WindowRunningTotalValidationSchema.parse(preParsed)).toEqual(
        WindowRunningTotalValidationSchema.parse(raw),
      );
    }

    // Direct MCP schema strictly rejects Code Mode coercions, containers, snake_case, and table.column splits
    for (const codeModeOnlyRt of [
      { table: "sales.amount", orderBy: "id", dir: "DESC", count: 8 },
      { table: ["sales", "amount"], orderBy: "id" },
      { table: "sales", column: "amount", orderBy: "id", limit: "5" },
      {
        table: "sales",
        column: "amount",
        orderBy: "id",
        selectColumns: "id, amount",
      },
      {
        table_name: "sales",
        sum_column: "amount",
        order_by: "id",
      },
      new Map<string, unknown>([
        ["table", ["main", "sales"]],
        ["valueColumn", "amount"],
        ["orderBy", ["id", "created_at"]],
      ]),
    ]) {
      expect(
        WindowRunningTotalValidationSchema.safeParse(codeModeOnlyRt).success,
      ).toBe(false);
    }

    // Code Mode validation preserves dotted splitting, snake_case, containers, and CSV lists
    for (const raw of [
      { table: "sales.amount", orderBy: "id", dir: "DESC", count: 8 },
      { column: "sales.amount", orderBy: "id ASC" },
      { column: "amount", orderBy: "sales.id DESC" },
    ]) {
      expect(
        WindowRunningTotalCodeModeValidationSchema.parse(raw),
      ).toMatchObject({ table: "sales" });
    }

    expect(
      WindowRunningTotalCodeModeValidationSchema.parse({
        table_name: "sales",
        sum_column: "amount",
        order_by: "id",
        order_direction: "DESC",
        partition_by: "dept",
        select_columns: "id, amount",
        max_rows: 30,
        page_offset: 2,
        where_clause: "id >= 1",
      }),
    ).toMatchObject({
      table: "sales",
      column: "amount",
      orderBy: "id DESC",
      partitionBy: "dept",
      selectColumns: ["id", "amount"],
      limit: 30,
      offset: 2,
      whereClause: "id >= 1",
    });

    expect(
      WindowRunningTotalCodeModeValidationSchema.parse(
        new Map<string, unknown>([
          ["table", ["main", "sales"]],
          ["valueColumn", "amount"],
          ["orderBy", ["id", "created_at"]],
        ]),
      ),
    ).toMatchObject({
      schema: "main",
      table: "sales",
      column: "amount",
      orderBy: "id, created_at",
      limit: 20,
    });

    expect(
      WindowRunningTotalCodeModeValidationSchema.parse({
        table: ["sales", "amount"],
        orderBy: "id",
      }),
    ).toMatchObject({
      table: "sales",
      column: "amount",
      orderBy: "id",
      limit: 20,
    });
  });

  it("should preserve pre-parse + validation idempotency for WindowMovingAvg across frame aliases, maxRows > 20, snake_case, and containers", () => {
    for (const raw of [
      {
        tableName: "sales",
        avgColumn: "amount",
        orderBy: "id ASC",
        window: 4,
        maxRows: 30,
      },
      {
        tbl: "sales",
        averageColumn: "amount",
        orderColumn: "id",
        direction: "DESC",
        period: 5,
        before: 3,
        after: 1,
        groupBy: "dept",
        returnColumns: ["id", "amount"],
        max: 28,
        skip: 2,
        database: "main",
      },
      {
        table: null,
        name: "sales",
        column: null,
        targetColumn: "amount",
        orderBy: null,
        order: "id",
        windowSize: null,
        span: 3,
        preceding: null,
        lookback: 2,
        following: null,
        lookahead: 0,
        limit: null,
        n: 22,
        offset: null,
      },
    ]) {
      const preParsed = WindowMovingAvgSchema.parse(raw);
      expect(WindowMovingAvgValidationSchema.parse(preParsed)).toEqual(
        WindowMovingAvgValidationSchema.parse(raw),
      );
    }

    for (const codeModeOnlyMa of [
      { table: "sales.amount", orderBy: "id", size: 6 },
      { table: "sales", column: "amount", orderBy: "id", windowSize: "3" },
      {
        table_name: "sales",
        avg_column: "amount",
        order_by: "id",
        window_size: 4,
      },
      new Map<string, unknown>([
        ["table", "sales"],
        ["column", "amount"],
        ["orderBy", "id"],
      ]),
    ]) {
      expect(
        WindowMovingAvgValidationSchema.safeParse(codeModeOnlyMa).success,
      ).toBe(false);
    }

    expect(
      WindowMovingAvgCodeModeValidationSchema.parse({
        table: "sales.amount",
        orderBy: "id",
        size: 6,
      }),
    ).toMatchObject({
      table: "sales",
      column: "amount",
      orderBy: "id",
      windowSize: 6,
    });

    expect(
      WindowMovingAvgCodeModeValidationSchema.parse({
        table_name: "sales",
        avg_column: "amount",
        order_by: "id",
        window_size: 4,
        preceding_rows: 2,
        following_rows: 1,
        max_rows: 26,
      }),
    ).toMatchObject({
      table: "sales",
      column: "amount",
      orderBy: "id",
      windowSize: 4,
      preceding: 2,
      following: 1,
      limit: 26,
    });

    expect(
      WindowMovingAvgValidationSchema.parse({
        table: "sales",
        column: "amount",
        orderBy: "id",
      }),
    ).toMatchObject({
      table: "sales",
      column: "amount",
      orderBy: "id",
      windowSize: 7,
      limit: 20,
    });
  });

  it("should reject boundary violations, unknown strict keys, hex strings, out-of-range BigInts, and non-plain JS objects", () => {
    const outOfInt64 = 1n << 64n;

    for (const invalidRt of [
      { table: "sales", column: "amount" }, // missing orderBy
      { table: "sales", orderBy: "id" }, // missing column
      { column: "amount", orderBy: "id" }, // missing table
      { table: "sales", column: "amount", orderBy: "id", limit: 0 },
      { table: "sales", column: "amount", orderBy: "id", limit: 1001 },
      { table: "sales", column: "amount", orderBy: "id", limit: "0x10" },
      { table: "sales", column: "amount", orderBy: "id", limit: Number.NaN },
      { table: "sales", column: "amount", orderBy: "id", limit: outOfInt64 },
      { table: "sales", column: "amount", orderBy: "id", offset: -1 },
      { table: "sales", column: "amount", orderBy: "id", selectColumns: [] },
      { table: "sales", column: "amount", orderBy: "id", extraUnknown: 1 },
      { table: "sales", column: "amount", orderBy: "id", direction: "INVALID" },
      {
        table: "sales",
        column: "amount",
        orderBy: "id",
        orderDirection: "ASC; DROP TABLE sales",
      },
      {
        table: "sales",
        column: "amount",
        orderBy: "id",
        sortOrder: "ASC NULLS",
      },
      { table: "sales", column: "amount", orderBy: "id", dir: "SIDEWAYS" },
      { table: "sales", column: "amount", orderBy: "id", dir: '""' },
      { table: "sales", column: "amount", direction: "INVALID" },
    ]) {
      const rtRes = WindowRunningTotalValidationSchema.safeParse(invalidRt);
      expect(rtRes.success).toBe(false);
      if (!rtRes.success) {
        expect(rtRes.error.issues.map((i) => i.message).join("; ")).not.toMatch(
          /received symbol/i,
        );
      }
      const rtCodeRes =
        WindowRunningTotalCodeModeValidationSchema.safeParse(invalidRt);
      expect(rtCodeRes.success).toBe(false);
      if (!rtCodeRes.success) {
        expect(
          rtCodeRes.error.issues.map((i) => i.message).join("; "),
        ).not.toMatch(/received symbol/i);
      }
    }

    expect(
      WindowRunningTotalValidationSchema.safeParse({
        table: "sales",
        column: "amount",
        orderBy: "id",
        dir: "'asc'",
      }).success,
    ).toBe(false);

    expect(
      WindowRunningTotalCodeModeValidationSchema.parse({
        table: "sales.amount",
        orderBy: "id",
        dir: "'asc'",
      }).orderBy,
    ).toBe("id ASC");

    expect(
      WindowMovingAvgCodeModeValidationSchema.parse({
        table: "sales.amount",
        orderBy: "id",
        dir: "'asc'",
      }).orderBy,
    ).toBe("id ASC");

    for (const [validDirInput, expectedOrderBy] of [
      [
        {
          table: "sales",
          column: "amount",
          orderBy: "id",
          direction: "DESC NULLS LAST",
        },
        "id DESC NULLS LAST",
      ],
      [
        {
          table: "sales",
          column: "amount",
          orderBy: "id",
          orderDirection: "NULLS FIRST",
        },
        "id NULLS FIRST",
      ],
    ] as const) {
      expect(
        WindowRunningTotalValidationSchema.parse(validDirInput).orderBy,
      ).toBe(expectedOrderBy);
      expect(
        WindowMovingAvgValidationSchema.parse(validDirInput).orderBy,
      ).toBe(expectedOrderBy);
    }

    for (const invalidMa of [
      { table: "sales", column: "amount", orderBy: "id", windowSize: 0 },
      { table: "sales", column: "amount", orderBy: "id", window: -3 },
      { table: "sales", column: "amount", orderBy: "id", windowSize: 2.5 },
      { table: "sales", column: "amount", orderBy: "id", windowSize: "0x4" },
      { table: "sales", column: "amount", orderBy: "id", preceding: -1 },
      { table: "sales", column: "amount", orderBy: "id", following: -1 },
      { table: "sales", column: "amount", orderBy: "id", limit: 0 },
      { table: "sales", column: "amount", orderBy: "id", limit: 1001 },
      { table: "sales", column: "amount", orderBy: "id", offset: -2 },
      { table: "sales", column: "amount", orderBy: "id", selectColumns: [] },
      { table: "sales", column: "amount", orderBy: "id", direction: "INVALID" },
      {
        table: "sales",
        column: "amount",
        orderBy: "id",
        orderDirection: "SIDEWAYS",
      },
      { table: "sales", column: "amount", orderBy: "id", dir: '""' },
      { table: "sales", column: "amount", orderBy: "id", bogusProp: true },
    ]) {
      const maRes = WindowMovingAvgValidationSchema.safeParse(invalidMa);
      expect(maRes.success).toBe(false);
      if (!maRes.success) {
        expect(maRes.error.issues.map((i) => i.message).join("; ")).not.toMatch(
          /received symbol/i,
        );
      }
      const maCodeRes =
        WindowMovingAvgCodeModeValidationSchema.safeParse(invalidMa);
      expect(maCodeRes.success).toBe(false);
      if (!maCodeRes.success) {
        expect(
          maCodeRes.error.issues.map((i) => i.message).join("; "),
        ).not.toMatch(/received symbol/i);
      }
    }

    expect(
      WindowRunningTotalSchema.safeParse({
        table: "sales",
        column: "amount",
        orderBy: "id",
        bogusKey: 1,
      }).success,
    ).toBe(false);

    expect(
      WindowMovingAvgSchema.safeParse({
        table: "sales",
        column: "amount",
        orderBy: "id",
        bogusKey: 1,
      }).success,
    ).toBe(false);

    expect(
      WindowRunningTotalSchema.safeParse({
        table: "sales",
        column: "amount",
        orderBy: "id",
        conditions: new Set([{ column: "amount", operator: ">", value: 10 }]),
      }).success,
    ).toBe(false);

    expect(
      WindowMovingAvgSchema.safeParse({
        table: "sales",
        column: "amount",
        orderBy: "id",
        conditions: new Set([{ column: "amount", operator: ">", value: 10 }]),
      }).success,
    ).toBe(false);

    const circularObj: Record<string, unknown> = {
      table: "sales",
      column: "amount",
      orderBy: "id",
    };
    circularObj["self"] = circularObj;

    // Symbol-leak and blank canonical override regressions across Direct MCP and Code Mode schemas
    for (const [schemaName, schema, badInput] of [
      [
        "WindowRunningTotalValidationSchema (non-plain Date)",
        WindowRunningTotalValidationSchema,
        new Date(),
      ],
      [
        "WindowRunningTotalCodeModeValidationSchema (non-plain Date)",
        WindowRunningTotalCodeModeValidationSchema,
        new Date(),
      ],
      [
        "WindowMovingAvgValidationSchema (non-plain RegExp)",
        WindowMovingAvgValidationSchema,
        /pattern/,
      ],
      [
        "WindowMovingAvgCodeModeValidationSchema (non-plain Uint8Array)",
        WindowMovingAvgCodeModeValidationSchema,
        new Uint8Array([1, 2, 3]),
      ],
      [
        "WindowRunningTotalValidationSchema (dirty Symbol)",
        WindowRunningTotalValidationSchema,
        { table: "sales", column: Symbol("bad"), orderBy: "id" },
      ],
      [
        "WindowRunningTotalCodeModeValidationSchema (dirty Symbol)",
        WindowRunningTotalCodeModeValidationSchema,
        { table: "sales", column: Symbol("bad"), orderBy: "id" },
      ],
      [
        "WindowMovingAvgValidationSchema (dirty Symbol)",
        WindowMovingAvgValidationSchema,
        { table: "sales", column: "amount", orderBy: Symbol("bad") },
      ],
      [
        "WindowMovingAvgCodeModeValidationSchema (dirty Symbol)",
        WindowMovingAvgCodeModeValidationSchema,
        { table: "sales", column: "amount", orderBy: Symbol("bad") },
      ],
      [
        "WindowRunningTotalValidationSchema (circular object)",
        WindowRunningTotalValidationSchema,
        circularObj,
      ],
      [
        "WindowMovingAvgCodeModeValidationSchema (circular object)",
        WindowMovingAvgCodeModeValidationSchema,
        circularObj,
      ],
      [
        "WindowRunningTotalValidationSchema (blank canonical table override)",
        WindowRunningTotalValidationSchema,
        { table: "", tableName: "sales", column: "amount", orderBy: "id" },
      ],
      [
        "WindowRunningTotalValidationSchema (blank canonical column override)",
        WindowRunningTotalValidationSchema,
        { table: "sales", column: "   ", col: "amount", orderBy: "id" },
      ],
      [
        "WindowRunningTotalValidationSchema (blank canonical orderBy override)",
        WindowRunningTotalValidationSchema,
        { table: "sales", column: "amount", orderBy: "", sortBy: "id" },
      ],
      [
        "WindowRunningTotalValidationSchema (blank canonical partitionBy override)",
        WindowRunningTotalValidationSchema,
        {
          table: "sales",
          column: "amount",
          orderBy: "id",
          partitionBy: "   ",
          groupBy: "dept",
        },
      ],
      [
        "WindowMovingAvgValidationSchema (blank canonical table override)",
        WindowMovingAvgValidationSchema,
        { table: "   ", tableName: "sales", column: "amount", orderBy: "id" },
      ],
      [
        "WindowMovingAvgValidationSchema (blank canonical column override)",
        WindowMovingAvgValidationSchema,
        { table: "sales", column: "", avgColumn: "amount", orderBy: "id" },
      ],
      [
        "WindowMovingAvgValidationSchema (blank canonical orderBy override)",
        WindowMovingAvgValidationSchema,
        { table: "sales", column: "amount", orderBy: "   ", order: "id" },
      ],
      [
        "WindowMovingAvgValidationSchema (blank canonical partitionBy override)",
        WindowMovingAvgValidationSchema,
        {
          table: "sales",
          column: "amount",
          orderBy: "id",
          partitionBy: "",
          groupBy: "dept",
        },
      ],
      [
        "WindowRunningTotalValidationSchema (blank canonical column with dotted col alias)",
        WindowRunningTotalValidationSchema,
        { column: "", col: "sales.amount", orderBy: "id" },
      ],
      [
        "WindowMovingAvgValidationSchema (blank canonical orderBy with dotted sortBy alias)",
        WindowMovingAvgValidationSchema,
        { column: "amount", orderBy: "   ", sortBy: "sales.id" },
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

    for (const nonPlain of [
      new Date(),
      /pattern/,
      new Uint8Array([1, 2, 3]),
      new ArrayBuffer(8),
      { table: new Date(), column: "amount", orderBy: "id" },
      { table: "sales", column: /x/, orderBy: "id" },
      { table: "sales", column: "amount", orderBy: new Uint8Array([1]) },
    ]) {
      const rtDirect = WindowRunningTotalValidationSchema.safeParse(nonPlain);
      expect(rtDirect.success).toBe(false);
      if (!rtDirect.success) {
        expect(
          rtDirect.error.issues.map((i) => i.message).join("; "),
        ).not.toContain("received symbol");
      }
      const maDirect = WindowMovingAvgValidationSchema.safeParse(nonPlain);
      expect(maDirect.success).toBe(false);
      if (!maDirect.success) {
        expect(
          maDirect.error.issues.map((i) => i.message).join("; "),
        ).not.toContain("received symbol");
      }
    }
  });

  it("should reject quoted-empty identifiers, blank selectColumns aliases, invalid direction aliases, and dirty prototypes without symbol leaks", () => {
    const blankRtDir = WindowRunningTotalValidationSchema.parse({
      table: "sales",
      column: "amount",
      orderBy: "id",
      direction: "   ",
    });
    expect(blankRtDir.orderBy).toBe("id");

    const blankMaOrderDir = WindowMovingAvgValidationSchema.parse({
      table: "sales",
      column: "amount",
      orderBy: "id",
      orderDirection: "   ",
      sortOrder: "  ",
    });
    expect(blankMaOrderDir.orderBy).toBe("id");

    // Post-alias Direct base preprocessors preserve blank canonical overrides without premature dot splitting
    expect(
      preprocessWindowRunningTotalDirectBase({
        column: "   ",
        col: "sales.amount",
        orderBy: "id",
        direction: "DESC",
      }),
    ).toEqual({
      column: "   ",
      col: "sales.amount",
      orderBy: "id DESC",
    });

    expect(
      preprocessWindowMovingAvgDirectBase({
        orderBy: "   ",
        sortBy: "sales.id",
        column: "amount",
        direction: "DESC",
      }),
    ).toEqual({
      orderBy: "   ",
      sortBy: "sales.id",
      column: "amount",
      direction: "DESC",
    });

    for (const [label, schema, badInput] of [
      [
        "WindowRunningTotalValidationSchema (quoted-empty table)",
        WindowRunningTotalValidationSchema,
        { table: '""', column: "amount", orderBy: "id" },
      ],
      [
        "WindowRunningTotalValidationSchema (quoted-empty column)",
        WindowRunningTotalValidationSchema,
        { table: "sales", column: "``", orderBy: "id" },
      ],
      [
        "WindowRunningTotalValidationSchema (quoted-empty orderBy)",
        WindowRunningTotalValidationSchema,
        { table: "sales", column: "amount", orderBy: "[]" },
      ],
      [
        "WindowRunningTotalValidationSchema (quoted-empty partitionBy)",
        WindowRunningTotalValidationSchema,
        { table: "sales", column: "amount", orderBy: "id", partitionBy: '""' },
      ],
      [
        "WindowRunningTotalValidationSchema (quoted-empty selectColumns)",
        WindowRunningTotalValidationSchema,
        {
          table: "sales",
          column: "amount",
          orderBy: "id",
          selectColumns: ["id", '""'],
        },
      ],
      [
        "WindowRunningTotalValidationSchema (quoted-empty cols alias alongside selectColumns)",
        WindowRunningTotalValidationSchema,
        {
          table: "sales",
          column: "amount",
          orderBy: "id",
          selectColumns: ["id"],
          cols: ['""'],
        },
      ],
      [
        "WindowRunningTotalValidationSchema (invalid dir alias alongside canonical direction)",
        WindowRunningTotalValidationSchema,
        {
          table: "sales",
          column: "amount",
          orderBy: "id",
          direction: "ASC",
          dir: "SIDEWAYS",
        },
      ],
      [
        "WindowMovingAvgValidationSchema (quoted-empty table)",
        WindowMovingAvgValidationSchema,
        { table: '""', column: "amount", orderBy: "id" },
      ],
      [
        "WindowMovingAvgValidationSchema (quoted-empty column)",
        WindowMovingAvgValidationSchema,
        { table: "sales", column: "``", orderBy: "id" },
      ],
      [
        "WindowMovingAvgValidationSchema (quoted-empty orderBy)",
        WindowMovingAvgValidationSchema,
        { table: "sales", column: "amount", orderBy: "[]" },
      ],
      [
        "WindowMovingAvgValidationSchema (quoted-empty partitionBy)",
        WindowMovingAvgValidationSchema,
        { table: "sales", column: "amount", orderBy: "id", partitionBy: "[]" },
      ],
      [
        "WindowMovingAvgValidationSchema (quoted-empty selectColumns)",
        WindowMovingAvgValidationSchema,
        {
          table: "sales",
          column: "amount",
          orderBy: "id",
          selectColumns: ['""'],
        },
      ],
      [
        "WindowMovingAvgValidationSchema (quoted-empty returnColumns alias alongside selectColumns)",
        WindowMovingAvgValidationSchema,
        {
          table: "sales",
          column: "amount",
          orderBy: "id",
          selectColumns: ["id"],
          returnColumns: ["``"],
        },
      ],
      [
        "WindowMovingAvgValidationSchema (invalid orderDirection alongside canonical direction)",
        WindowMovingAvgValidationSchema,
        {
          table: "sales",
          column: "amount",
          orderBy: "id",
          direction: "DESC",
          orderDirection: '""',
        },
      ],
    ] as const) {
      const res = schema.safeParse(badInput);
      expect(res.success, `Expected ${label} to reject`).toBe(false);
      if (!res.success) {
        const msg = res.error.issues.map((i) => i.message).join("; ");
        expect(msg, `${label} must not leak symbol`).not.toContain(
          "received symbol",
        );
      }
    }

    class CustomBox {
      table = "sales";
    }
    const symKeyObj: Record<string | symbol, unknown> = {
      table: "sales",
      column: "amount",
      orderBy: "id",
      [Symbol("dirty")]: 1,
    };
    const ownProtoObj = Object.create(Object.prototype) as Record<
      string,
      unknown
    >;
    ownProtoObj["table"] = "sales";
    ownProtoObj["column"] = "amount";
    ownProtoObj["orderBy"] = "id";
    Object.defineProperty(ownProtoObj, "__proto__", {
      value: { polluted: true },
      enumerable: true,
      configurable: true,
    });
    const sparseCols: unknown[] = [];
    sparseCols[1] = "amount";

    for (const dirty of [
      null,
      undefined,
      123,
      "sales",
      new Error("boom"),
      new URL("https://example.com"),
      new CustomBox(),
      Object.create({ table: "sales", column: "amount", orderBy: "id" }),
      symKeyObj,
      ownProtoObj,
      {
        table: "sales",
        column: "amount",
        orderBy: "id",
        constructor: "polluted",
      },
      {
        table: "sales",
        column: "amount",
        orderBy: "id",
        prototype: "polluted",
      },
      {
        table: "sales",
        column: "amount",
        orderBy: "id",
        selectColumns: sparseCols,
      },
    ]) {
      for (const [label, schema] of [
        ["WindowRunningTotalValidationSchema", WindowRunningTotalValidationSchema],
        [
          "WindowRunningTotalCodeModeValidationSchema",
          WindowRunningTotalCodeModeValidationSchema,
        ],
        ["WindowMovingAvgValidationSchema", WindowMovingAvgValidationSchema],
        [
          "WindowMovingAvgCodeModeValidationSchema",
          WindowMovingAvgCodeModeValidationSchema,
        ],
      ] as const) {
        const res = schema.safeParse(dirty);
        expect(res.success, `${label} should reject dirty input`).toBe(false);
        if (!res.success) {
          expect(
            res.error.issues.map((i) => i.message).join("; "),
            `${label} must not leak symbol`,
          ).not.toContain("received symbol");
        }
      }
    }
  });
});
