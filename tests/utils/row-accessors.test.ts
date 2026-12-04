import { describe, it, expect } from "vitest";
import {
  rowString,
  rowStringOrNull,
  rowNumber,
  rowNumberOrNull,
} from "../../src/utils/row-accessors.js";

describe("row-accessors", () => {
  const row = { name: "users", sql: null, pk: 2, big: 7n, text: "3" };

  describe("rowString", () => {
    it("returns string values", () => {
      expect(rowString(row, "name")).toBe("users");
    });
    it("falls back for NULL, non-strings, missing keys and missing rows", () => {
      expect(rowString(row, "sql")).toBe("");
      expect(rowString(row, "pk")).toBe("");
      expect(rowString(row, "missing", "x")).toBe("x");
      expect(rowString(undefined, "name")).toBe("");
      expect(rowString(null, "name", "d")).toBe("d");
    });
  });

  describe("rowStringOrNull", () => {
    it("returns the string or null", () => {
      expect(rowStringOrNull(row, "name")).toBe("users");
      expect(rowStringOrNull(row, "sql")).toBeNull();
      expect(rowStringOrNull(undefined, "name")).toBeNull();
    });
  });

  describe("rowNumber", () => {
    it("returns numbers and converts bigint", () => {
      expect(rowNumber(row, "pk")).toBe(2);
      expect(rowNumber(row, "big")).toBe(7);
    });
    it("does not coerce numeric strings and falls back otherwise", () => {
      expect(rowNumber(row, "text")).toBe(0);
      expect(rowNumber(row, "sql", -1)).toBe(-1);
      expect(rowNumber(undefined, "pk")).toBe(0);
    });
  });

  describe("rowNumberOrNull", () => {
    it("returns the number or null", () => {
      expect(rowNumberOrNull(row, "pk")).toBe(2);
      expect(rowNumberOrNull(row, "big")).toBe(7);
      expect(rowNumberOrNull(row, "sql")).toBeNull();
      expect(rowNumberOrNull(null, "pk")).toBeNull();
    });
  });
});
