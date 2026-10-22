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
});
