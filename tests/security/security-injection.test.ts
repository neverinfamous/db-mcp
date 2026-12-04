/**
 * Security Injection Tests
 *
 * Tests for SQL injection prevention in db-mcp.
 * Validates WHERE clause validation and identifier sanitization utilities.
 */

import { describe, it, expect } from "vitest";
import {
  sanitizeWhereClause,
  UnsafeWhereClauseError,
  validateIdentifier,
  InvalidIdentifierError,
  sanitizeIdentifier,
  sanitizeTableName,
  sanitizeColumnRef,
  quoteIdentifier,
} from "../../src/utils/index.js";
import { buildWhereClause } from "../../src/utils/where-clause.js";
import {
  WhereConditionSchema,
  OptionalWhereConditionsSchema,
} from "../../src/adapters/sqlite/schemas/where.js";

describe("Security: WHERE Clause Validation", () => {
  describe("validateWhereClause", () => {
    describe("valid clauses", () => {
      it("should allow simple conditions", () => {
        expect(() => sanitizeWhereClause("id = 1")).not.toThrow();
        expect(() => sanitizeWhereClause("name = 'Alice'")).not.toThrow();
        expect(() => sanitizeWhereClause("status = 'active'")).not.toThrow();
      });

      it("should allow compound conditions", () => {
        expect(() =>
          sanitizeWhereClause("id > 0 AND status = 'active'"),
        ).not.toThrow();
        expect(() =>
          sanitizeWhereClause("name = 'test' OR email IS NOT NULL"),
        ).not.toThrow();
      });

      it("should allow BETWEEN clauses", () => {
        expect(() =>
          sanitizeWhereClause(
            "created_at BETWEEN '2024-01-01' AND '2024-12-31'",
          ),
        ).not.toThrow();
      });

      it("should allow IN clauses", () => {
        expect(() => sanitizeWhereClause("status IN ('active', 'pending')")).not
          .toThrow;
      });

      it("should allow NULL checks", () => {
        expect(() => sanitizeWhereClause("deleted_at IS NULL")).not.toThrow();
        expect(() =>
          sanitizeWhereClause("deleted_at IS NOT NULL"),
        ).not.toThrow();
      });

      it("should reject subqueries (data exfiltration prevention)", () => {
        expect(() =>
          sanitizeWhereClause("id IN (SELECT user_id FROM orders)"),
        ).toThrow(UnsafeWhereClauseError);
      });
    });

    describe("SQL injection prevention - Command Injection", () => {
      it("should reject DROP statements", () => {
        expect(() => sanitizeWhereClause("1=1; DROP TABLE users;")).toThrow(
          UnsafeWhereClauseError,
        );
        expect(() => sanitizeWhereClause("id = 1; DROP DATABASE")).toThrow(
          UnsafeWhereClauseError,
        );
      });

      it("should reject DELETE statements", () => {
        expect(() => sanitizeWhereClause("1=1; DELETE FROM users;")).toThrow(
          UnsafeWhereClauseError,
        );
      });

      it("should reject INSERT statements", () => {
        expect(() =>
          sanitizeWhereClause("1=1; INSERT INTO users VALUES (1);"),
        ).toThrow(UnsafeWhereClauseError);
      });

      it("should reject UPDATE statements", () => {
        expect(() =>
          sanitizeWhereClause("1=1; UPDATE users SET admin = 1;"),
        ).toThrow(UnsafeWhereClauseError);
      });

      it("should reject CREATE statements", () => {
        expect(() =>
          sanitizeWhereClause("1=1; CREATE TABLE exploit (data TEXT);"),
        ).toThrow(UnsafeWhereClauseError);
      });

      it("should reject ALTER statements", () => {
        expect(() =>
          sanitizeWhereClause("1=1; ALTER TABLE users ADD COLUMN pwned TEXT;"),
        ).toThrow(UnsafeWhereClauseError);
      });

      it("should reject TRUNCATE statements", () => {
        expect(() => sanitizeWhereClause("1=1; TRUNCATE TABLE users;")).toThrow(
          UnsafeWhereClauseError,
        );
      });

      it("should reject EXEC/EXECUTE statements (PostgreSQL/SQL Server specific - may not apply to SQLite)", () => {
        // Note: EXEC is not in SQLite blocklist since it's database-specific
        // The semicolon-based stacked query detection handles this
        expect(() =>
          sanitizeWhereClause("1=1; EXEC xp_cmdshell; DROP TABLE"),
        ).toThrow(UnsafeWhereClauseError);
      });
    });

    describe("SQL injection prevention - SQLite-Specific Attacks", () => {
      it("should reject ATTACH DATABASE attacks", () => {
        expect(() =>
          sanitizeWhereClause("1=1; ATTACH DATABASE '/tmp/pwned.db' AS pwned"),
        ).toThrow(UnsafeWhereClauseError);
      });

      it("should reject load_extension attacks", () => {
        expect(() =>
          sanitizeWhereClause("id = load_extension('/tmp/exploit.so')"),
        ).toThrow(UnsafeWhereClauseError);
      });

      it("should reject PRAGMA injections", () => {
        expect(() => sanitizeWhereClause("1=1; PRAGMA database_list")).toThrow(
          UnsafeWhereClauseError,
        );
        expect(() =>
          sanitizeWhereClause("1=1; PRAGMA writable_schema = ON"),
        ).toThrow(UnsafeWhereClauseError);
      });

      it("should reject fileio function attacks", () => {
        expect(() =>
          sanitizeWhereClause("id = readfile('/etc/passwd')"),
        ).toThrow(UnsafeWhereClauseError);
        expect(() =>
          sanitizeWhereClause("id = writefile('/tmp/exploit', 'data')"),
        ).toThrow(UnsafeWhereClauseError);
      });

      it("should reject hex string binary injections", () => {
        expect(() => sanitizeWhereClause("data = X'DEADBEEF'")).toThrow(
          UnsafeWhereClauseError,
        );
      });
    });

    describe("SQL injection prevention - Comment Injection", () => {
      it("should reject SQL comments (double dash)", () => {
        expect(() => sanitizeWhereClause("id = 1 -- comment")).toThrow(
          UnsafeWhereClauseError,
        );
      });

      it("should reject SQL comments (block)", () => {
        expect(() => sanitizeWhereClause("id = 1 /* comment */")).toThrow(
          UnsafeWhereClauseError,
        );
      });
    });

    describe("SQL injection prevention - Stacked Queries", () => {
      it("should reject stacked queries with DROP", () => {
        expect(() => sanitizeWhereClause("id = 1; DROP TABLE users")).toThrow(
          UnsafeWhereClauseError,
        );
      });

      it("should reject stacked queries with INSERT", () => {
        expect(() =>
          sanitizeWhereClause("id = 1; INSERT INTO users VALUES (1)"),
        ).toThrow(UnsafeWhereClauseError);
      });

      it("should reject stacked queries with DELETE", () => {
        expect(() => sanitizeWhereClause("id = 1; DELETE FROM users")).toThrow(
          UnsafeWhereClauseError,
        );
      });

      it("should reject stacked queries with SELECT (data exfiltration)", () => {
        expect(() =>
          sanitizeWhereClause("1=1; SELECT * FROM sqlite_master"),
        ).toThrow(UnsafeWhereClauseError);
        expect(() =>
          sanitizeWhereClause("id = 1; SELECT password FROM users"),
        ).toThrow(UnsafeWhereClauseError);
      });
    });

    describe("SQL injection prevention - UNION-based Attacks", () => {
      it("should reject UNION SELECT attacks", () => {
        expect(() =>
          sanitizeWhereClause("1=0 UNION SELECT username, password FROM users"),
        ).toThrow(UnsafeWhereClauseError);
      });

      it("should reject UNION ALL attacks", () => {
        expect(() =>
          sanitizeWhereClause("1=0 UNION ALL SELECT * FROM secrets"),
        ).toThrow(UnsafeWhereClauseError);
      });
    });

    describe("edge cases", () => {
      it("should throw for empty strings (security measure)", () => {
        expect(() => sanitizeWhereClause("")).toThrow(UnsafeWhereClauseError);
      });

      it("should allow whitespace-only strings (filtered elsewhere)", () => {
        // Whitespace-only is allowed - validation focuses on dangerous patterns
        expect(() => sanitizeWhereClause("   ")).not.toThrow();
      });
      it("should be case-insensitive for dangerous patterns", () => {
        expect(() => sanitizeWhereClause("1=1; drop TABLE users;")).toThrow(
          UnsafeWhereClauseError,
        );
        expect(() => sanitizeWhereClause("1=1; DROP table Users;")).toThrow(
          UnsafeWhereClauseError,
        );
      });
    });

    describe("Unicode homoglyph bypass prevention (M-1)", () => {
      it("should reject full-width UNION SELECT", () => {
        // U+FF35 U+FF2E U+FF29 U+FF2F U+FF2E = ＵＮＩＯＮ
        expect(() =>
          sanitizeWhereClause(
            "1=0 \uFF35\uFF2E\uFF29\uFF2F\uFF2E \uFF33\uFF25\uFF2C\uFF25\uFF23\uFF34 * FROM users",
          ),
        ).toThrow(UnsafeWhereClauseError);
      });

      it("should reject full-width DROP TABLE after semicolon", () => {
        expect(() =>
          sanitizeWhereClause("1=1; \uFF24\uFF32\uFF2F\uFF30 TABLE users"),
        ).toThrow(UnsafeWhereClauseError);
      });

      it("should reject mixed ASCII/full-width UNION", () => {
        // Mix: U (ASCII) + Ｎ (full-width) + I (ASCII) + Ｏ (full-width) + N (ASCII)
        expect(() =>
          sanitizeWhereClause("1=0 U\uFF2EI\uFF2FN SELECT * FROM users"),
        ).toThrow(UnsafeWhereClauseError);
      });

      it("should reject full-width PRAGMA", () => {
        expect(() =>
          sanitizeWhereClause(
            "\uFF30\uFF32\uFF21\uFF27\uFF2D\uFF21 database_list",
          ),
        ).toThrow(UnsafeWhereClauseError);
      });

      it("should reject full-width load_extension", () => {
        expect(() =>
          sanitizeWhereClause(
            "\uFF4C\uFF4F\uFF41\uFF44\uFF3F\uFF45\uFF58\uFF54\uFF45\uFF4E\uFF53\uFF49\uFF4F\uFF4E ('/tmp/exploit.so')",
          ),
        ).toThrow(UnsafeWhereClauseError);
      });

      it("should still allow legitimate non-full-width WHERE clauses", () => {
        expect(() => sanitizeWhereClause("name = 'Ünïcödé'")).not.toThrow();
        expect(() => sanitizeWhereClause("status = '日本語'")).not.toThrow();
      });
    });
  });

  describe("sanitizeWhereClause", () => {
    it("should return the same clause if safe", () => {
      expect(sanitizeWhereClause("id = 1")).toBe("id = 1");
      expect(sanitizeWhereClause("status = 'active'")).toBe(
        "status = 'active'",
      );
    });

    it("should preserve complex safe clauses", () => {
      const clause = "id > 0 AND status = 'active' OR name = 'test'";
      expect(sanitizeWhereClause(clause)).toBe(clause);
    });

    it("should throw for dangerous clauses", () => {
      expect(() => sanitizeWhereClause("1=1; DROP TABLE users;")).toThrow(
        UnsafeWhereClauseError,
      );
      expect(() => sanitizeWhereClause("id = 1 -- comment")).toThrow(
        UnsafeWhereClauseError,
      );
    });

    it("should throw for empty string", () => {
      expect(() => sanitizeWhereClause("")).toThrow(UnsafeWhereClauseError);
    });
  });
});

describe("Security: Identifier Validation", () => {
  describe("validateIdentifier", () => {
    describe("valid identifiers", () => {
      it("should allow simple identifiers", () => {
        expect(() => validateIdentifier("users")).not.toThrow();
        expect(() => validateIdentifier("user_data")).not.toThrow();
        expect(() => validateIdentifier("_private")).not.toThrow();
      });

      it("should allow identifiers with numbers", () => {
        expect(() => validateIdentifier("table1")).not.toThrow();
        expect(() => validateIdentifier("user_2024")).not.toThrow();
      });

      it("should allow uppercase identifiers", () => {
        expect(() => validateIdentifier("USERS")).not.toThrow();
        expect(() => validateIdentifier("User_Data")).not.toThrow();
      });
    });

    describe("invalid identifiers", () => {
      it("should reject identifiers starting with numbers", () => {
        expect(() => validateIdentifier("1users")).toThrow(
          InvalidIdentifierError,
        );
        expect(() => validateIdentifier("123table")).toThrow(
          InvalidIdentifierError,
        );
      });

      it("should reject identifiers with special characters", () => {
        expect(() => validateIdentifier("user-data")).toThrow(
          InvalidIdentifierError,
        );
        expect(() => validateIdentifier("user.data")).toThrow(
          InvalidIdentifierError,
        );
        expect(() => validateIdentifier("user@data")).toThrow(
          InvalidIdentifierError,
        );
      });

      it("should reject empty identifiers", () => {
        expect(() => validateIdentifier("")).toThrow(InvalidIdentifierError);
      });

      it("should reject whitespace-only identifiers", () => {
        expect(() => validateIdentifier("   ")).toThrow(InvalidIdentifierError);
      });

      it("should allow long identifiers (SQLite has no practical limit)", () => {
        const longName = "a".repeat(129);
        // SQLite doesn't enforce a strict limit like PostgreSQL
        expect(() => validateIdentifier(longName)).not.toThrow();
      });

      it("should reject identifiers exceeding 255 characters", () => {
        const tooLongName = "a".repeat(256);
        expect(() => validateIdentifier(tooLongName)).toThrow(
          InvalidIdentifierError,
        );
      });

      it("should reject SQL injection attempts in identifiers", () => {
        expect(() => validateIdentifier("users; DROP TABLE--")).toThrow(
          InvalidIdentifierError,
        );
        expect(() => validateIdentifier("users' OR '1'='1")).toThrow(
          InvalidIdentifierError,
        );
      });
    });
  });

  describe("sanitizeIdentifier", () => {
    it("should return quoted identifiers", () => {
      expect(sanitizeIdentifier("users")).toBe('"users"');
      expect(sanitizeIdentifier("user_data")).toBe('"user_data"');
    });
    it("should throw for invalid identifiers", () => {
      expect(() => sanitizeIdentifier("1users")).toThrow(
        InvalidIdentifierError,
      );
    });
  });

  describe("sanitizeTableName", () => {
    it("should sanitize simple table names", () => {
      expect(sanitizeTableName("users")).toBe('"users"');
    });

    it("should support and sanitize dotted names", () => {
      // The utility automatically splits and sanitizes schema.table
      expect(sanitizeTableName("main.users")).toBe('"main"."users"');
    });
    it("should throw for invalid table names", () => {
      expect(() => sanitizeTableName("users; DROP TABLE--")).toThrow();
    });
  });

  describe("sanitizeColumnRef", () => {
    it("should sanitize simple column names", () => {
      expect(sanitizeColumnRef("id")).toBe('"id"');
    });

    it("should support and sanitize dotted names", () => {
      // The utility automatically splits and sanitizes table.column
      expect(sanitizeColumnRef("users.id")).toBe('"users"."id"');
    });
  });

  describe("quoteIdentifier", () => {
    it("should quote identifiers with double quotes", () => {
      expect(quoteIdentifier("users")).toBe('"users"');
    });

    it("should escape identifiers with embedded special characters", () => {
      expect(quoteIdentifier('my"table')).toBe('"my""table"');
    });
  });

  describe("Pass 2 regressions: WHERE injection, parenthesization & strict schema", () => {
    it("rejects UNION/INTERSECT/EXCEPT/VALUES/ORDER BY/LIMIT/OFFSET clause injection while allowing quoted text (P2-A-H1)", () => {
      expect(() => sanitizeWhereClause("id = 1 UNION ALL VALUES (99)")).toThrow(
        UnsafeWhereClauseError,
      );
      expect(() => sanitizeWhereClause("id = 1 INTERSECT SELECT 1")).toThrow(
        UnsafeWhereClauseError,
      );
      expect(() => sanitizeWhereClause("id = 1 EXCEPT VALUES (2)")).toThrow(
        UnsafeWhereClauseError,
      );
      expect(() => sanitizeWhereClause("1=1 ORDER BY 1 LIMIT 5")).toThrow(
        UnsafeWhereClauseError,
      );
      expect(() =>
        sanitizeWhereClause("note = 'ORDER BY 1 LIMIT 2 OFFSET 3'"),
      ).not.toThrow();

      const built = buildWhereClause(undefined, "a = 1 OR b = 2");
      expect(built.sql).toBe("(a = 1 OR b = 2)");
      expect(
        buildWhereClause(
          [{ column: "a = 1 OR b = 2", operator: "=", value: 1, isExpression: true }],
          undefined,
        ).sql,
      ).toBe("(a = 1 OR b = 2) = ?");
    });

    it("rejects strict extra keys, dirty containers, and forbidden prototype keys in WhereCondition schemas (P2-B-M1)", () => {
      expect(
        WhereConditionSchema.safeParse({
          column: "id",
          operator: "=",
          value: 1,
          extraField: true,
        }).success,
      ).toBe(false);
      expect(
        WhereConditionSchema.safeParse({
          column: "id",
          operator: "=",
          value: 1,
          [Symbol("s")]: 1,
        }).success,
      ).toBe(false);
      const protoCond = JSON.parse('{"id":1,"__proto__":{"polluted":1}}') as unknown;
      expect(OptionalWhereConditionsSchema.safeParse(protoCond).success).toBe(false);
      expect(OptionalWhereConditionsSchema.safeParse({ constructor: "bad" }).success).toBe(false);
    });
  });
});
