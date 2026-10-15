import { describe, it, expect } from "vitest";
import { sanitizeFtsQuery } from "../../../../../src/adapters/sqlite/tools/text/helpers.js";

describe("Text Helpers", () => {
  describe("sanitizeFtsQuery", () => {
    it("should return empty string for empty input", () => {
      expect(sanitizeFtsQuery("")).toBe("");
      expect(sanitizeFtsQuery("   ")).toBe("");
    });

    it("should strip unbalanced double quotes", () => {
      expect(sanitizeFtsQuery('"hello')).toBe("hello");
      expect(sanitizeFtsQuery('hello"')).toBe("hello");
      expect(sanitizeFtsQuery('"hello" world"')).toBe("hello world");
    });

    it("should preserve balanced double quotes", () => {
      expect(sanitizeFtsQuery('"hello world"')).toBe('"hello world"');
      expect(sanitizeFtsQuery('"hello" "world"')).toBe('"hello" "world"');
    });

    it("should normalize whitespace", () => {
      expect(sanitizeFtsQuery("hello   world")).toBe("hello world");
      expect(sanitizeFtsQuery("  hello \t world \n")).toBe("hello world");
    });

    it("should remove stray operators at start and end", () => {
      expect(sanitizeFtsQuery("AND hello")).toBe("hello");
      expect(sanitizeFtsQuery("OR hello")).toBe("hello");
      expect(sanitizeFtsQuery("NOT hello")).toBe("hello");
      expect(sanitizeFtsQuery("hello AND")).toBe("hello");
      expect(sanitizeFtsQuery("hello OR")).toBe("hello");
      expect(sanitizeFtsQuery("hello NOT")).toBe("hello");
      expect(sanitizeFtsQuery("AND hello OR")).toBe("hello");
    });

    it("should replace consecutive operators with AND", () => {
      expect(sanitizeFtsQuery("hello AND OR world")).toBe("hello AND world");
      expect(sanitizeFtsQuery("hello OR NOT world")).toBe("hello AND world");
      expect(sanitizeFtsQuery("hello AND NOT world")).toBe("hello NOT world");
      // The improved regex now correctly reduces 3+ consecutive operators down to a single AND.
      expect(sanitizeFtsQuery("hello NOT AND OR world")).toBe(
        "hello AND world",
      );
    });

    it("should combine all fixes correctly", () => {
      // Balanced quotes are kept. Stray AND / NOT are removed.
      expect(
        sanitizeFtsQuery('  AND "balanced   hello AND OR world"  NOT '),
      ).toBe('"balanced hello AND world"');
    });

    it("should preserve multi-word double-quoted phrases containing special characters", () => {
      expect(sanitizeFtsQuery('"hello c++ world"')).toBe('"hello c++ world"');
      expect(
        sanitizeFtsQuery('title:"hello c++ world"', ["title", "body"]),
      ).toBe('title:"hello c++ world"');
    });

    it("should properly quote special-character terms inside parentheses without capturing parens", () => {
      expect(sanitizeFtsQuery("(database OR foo-bar)")).toBe(
        '(database OR "foo-bar")',
      );
      expect(sanitizeFtsQuery("(foo-bar OR database)")).toBe(
        '("foo-bar" OR database)',
      );
      expect(sanitizeFtsQuery("NEAR(a b, -1)")).toBe('NEAR(a b "-1")');
    });

    it("should strip stray operators inside parentheses and collapse empty groups", () => {
      expect(sanitizeFtsQuery("(AND)")).toBe("");
      expect(sanitizeFtsQuery("(OR)")).toBe("");
      expect(sanitizeFtsQuery("(NOT)")).toBe("");
      expect(sanitizeFtsQuery("((AND))")).toBe("");
      expect(sanitizeFtsQuery("(database AND)")).toBe("(database)");
      expect(sanitizeFtsQuery("(AND database)")).toBe("(database)");
      expect(sanitizeFtsQuery("(database AND (OR))")).toBe("(database)");
      expect(sanitizeFtsQuery("database AND (NOT)")).toBe("database");
      expect(sanitizeFtsQuery("title:(AND)", ["title"])).toBe("title");
    });

    it("should strip invalid asterisks after parentheses while keeping valid prefix wildcards before closing parens", () => {
      expect(sanitizeFtsQuery("(database OR sqlite)*")).toBe(
        "(database OR sqlite)",
      );
      expect(sanitizeFtsQuery("(database)*")).toBe("(database)");
      expect(sanitizeFtsQuery("(data* OR sql*)")).toBe("(data* OR sql*)");
    });

    it("should strip null bytes and empty double quotes", () => {
      expect(sanitizeFtsQuery("database\0")).toBe("database");
      expect(sanitizeFtsQuery("\0")).toBe("");
      expect(sanitizeFtsQuery('""')).toBe("");
    });
  });
});
