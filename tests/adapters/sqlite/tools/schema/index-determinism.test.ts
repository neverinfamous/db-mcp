/**
 * Index Determinism Guard Tests
 *
 * Verifies detection of time-dependent functions that SQLite only rejects at
 * evaluation time (so CREATE INDEX on an empty table would otherwise succeed
 * and break every subsequent write).
 */

import { describe, it, expect } from "vitest";
import {
  findTimeDependentUsage,
  assertDeterministicIndexExpression,
} from "../../../../../src/adapters/sqlite/tools/schema/index-determinism.js";
import { formatIndexColumn } from "../../../../../src/adapters/sqlite/tools/schema/system-filters.js";

describe("findTimeDependentUsage", () => {
  it.each([
    ["a > date('now')", "date('now')"],
    ["v > datetime('NOW', '-1 day')", "datetime('now')"],
    ["julianday()", "julianday()"],
    ["strftime('%Y', 'now')", "strftime('now')"],
    ["unixepoch( )", "unixepoch()"],
    ["v < CURRENT_TIMESTAMP", "CURRENT_TIMESTAMP"],
    ["x = current_date", "CURRENT_DATE"],
    ["date(date('now'))", "date('now')"],
    ["strftime(strftime('%Y'))", "strftime('%Y')"],
    ["strftime(strftime('%Y', '2025-01-01'))", "strftime(strftime('%Y', '2025-01-01'))"],
  ])("detects %s", (expr, expected) => {
    expect(findTimeDependentUsage(expr)).toBe(expected);
  });

  it.each([
    "a IS NOT NULL",
    "v > date('2025-01-01')",
    "v <> 'now'",
    "lower(a)",
    "json_extract(data, '$.now')",
    '"current_date" > 1',
    "[date] > 5",
    "strftime('%Y', created_at)",
    'date("created_at")',
    "date([created_at])",
    "datetime(`ts`)",
    "x = 'date(''now'')'",
  ])("allows %s", (expr) => {
    expect(findTimeDependentUsage(expr)).toBeNull();
  });
});

describe("assertDeterministicIndexExpression", () => {
  it("throws NON_DETERMINISTIC_FUNCTION", () => {
    expect(() =>
      assertDeterministicIndexExpression(
        "a > date('now')",
        "partial index WHERE clause",
      ),
    ).toThrowError(expect.objectContaining({ code: "NON_DETERMINISTIC_FUNCTION" }));
  });

  it("does not throw for deterministic expressions", () => {
    expect(() =>
      assertDeterministicIndexExpression("lower(a)", "index expression"),
    ).not.toThrow();
  });

  it("rejects bare CURRENT_TIMESTAMP/CURRENT_DATE/CURRENT_TIME in formatIndexColumn when not a table column", () => {
    const tableCols = new Set(["id", "name"]);
    for (const rawCol of ["CURRENT_TIMESTAMP", "CURRENT_DATE DESC", "CURRENT_TIME"]) {
      const formatted = formatIndexColumn(rawCol, tableCols, "users", "main");
      expect(formatted.columnName).toBeUndefined();
      expect(() =>
        assertDeterministicIndexExpression(formatted.exprSql, "index expression"),
      ).toThrowError(expect.objectContaining({ code: "NON_DETERMINISTIC_FUNCTION" }));
    }

    const colsWithCurrentTs = new Set(["id", "current_timestamp"]);
    const colFormatted = formatIndexColumn("CURRENT_TIMESTAMP", colsWithCurrentTs, "users", "main");
    expect(colFormatted.columnName).toBe("CURRENT_TIMESTAMP");
    expect(() =>
      assertDeterministicIndexExpression(colFormatted.exprSql, "index expression"),
    ).not.toThrow();
  });
});
