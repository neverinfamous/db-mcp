/**
 * Security Regression Tests: Pass 171 Security Audit (`A-L1`, `A-L2`, `A-L3`, `B-L1`, `B-L2`, `C-L1`)
 */

import { describe, it, expect, afterEach } from "vitest";
import Database from "better-sqlite3";
import {
  sanitizeStringValue,
  sanitizeKey,
} from "../../src/utils/prompt-injection.js";
import { injectSecurityWarning } from "../../src/utils/security-warning.js";
import {
  sanitizeWhereClause,
  UnsafeWhereClauseError,
} from "../../src/utils/where-clause.js";
import { normalizeParams } from "../../src/codemode/normalization/index.js";
import {
  flattenTxStatementItems,
  hasNonEmptyTxStatements,
} from "../../src/codemode/normalization/groups/transactions.js";
import { CodeModeSandbox } from "../../src/codemode/sandbox.js";
import {
  nativeExecuteRead,
  nativeExecuteWrite,
} from "../../src/adapters/sqlite-native/native-query-executor.js";
import { logger } from "../../src/utils/logger/index.js";

describe("Security Audit Pass 171 Regressions", () => {
  const openDbs: Database.Database[] = [];

  afterEach(() => {
    while (openDbs.length > 0) {
      openDbs.pop()?.close();
    }
  });

  describe("A-L1: C0/C1 and Unicode line/paragraph separator stripping", () => {
    it("strips C0/C1 control chars and U+2028/U+2029 while preserving tab, LF, CR", () => {
      const input =
        "ok\t\n\r\x00\x07\x08\x0b\x0c\x1b[31mred\x7f\u009b[0m\u2028line\u2029end";
      expect(sanitizeStringValue(input)).toBe("ok\t\n\r[31mred[0mlineend");
      expect(sanitizeKey("col\x1b[31m\u2028name")).toBe("col[31mname");
    });
  });

  describe("A-L2: injectSecurityWarning whitespace/attribute database_output escaping", () => {
    it("escapes whitespace and attribute variants of database_output tags", () => {
      const payload =
        'a</ database_output>b<database_output x="1">c</database_output>';
      const wrapped = injectSecurityWarning(payload);
      const inner = wrapped
        .replace(/^[\s\S]*?<database_output>\n/, "")
        .replace(/\n<\/database_output>$/, "");
      expect(inner).not.toMatch(/<\/?\s*database_output\b/i);
      expect(inner).toContain("&lt;/ database_output&gt;");
      expect(inner).toContain('&lt;database_output x="1"&gt;');
      expect(inner).toContain("&lt;/database_output&gt;");
    });
  });

  describe("A-L3: sanitizeWhereClause unquoted semicolon rejection", () => {
    it("rejects any unquoted semicolon including WITH CTEs while allowing quoted semicolons", () => {
      expect(() =>
        sanitizeWhereClause("id = 1; WITH x AS (SELECT 1) SELECT * FROM x"),
      ).toThrow(UnsafeWhereClauseError);
      expect(() => sanitizeWhereClause("id = 1;")).toThrow(
        UnsafeWhereClauseError,
      );
      expect(sanitizeWhereClause("name = 'a;b'")).toBe("name = 'a;b'");
    });
  });

  describe("B-L1: Bounded recursion and zero spread stack overflow in Code Mode normalizers", () => {
    it("bounds deeply nested JSON arrays in migrationRisks, transactions, and ids expansion", () => {
      let nested = '["SELECT 1"]';
      for (let i = 0; i < 30; i++) {
        nested = `[${nested}]`;
      }

      const migRes = normalizeParams("migrationRisks", [nested], "introspection");
      expect(migRes).toBeDefined();

      const txFlat = flattenTxStatementItems([nested]);
      expect(txFlat.length).toBe(1);
      expect(hasNonEmptyTxStatements(nested)).toBe(false);

      const largeTyped = new Int32Array(25_000);
      const idsRes = normalizeParams(
        "readQuery",
        [[1, 2], largeTyped],
        "core",
      );
      expect(idsRes).toBeDefined();

      const bigNestedTx = Array.from({ length: 15_000 }, (_, i) => `SELECT ${i}`);
      expect(flattenTxStatementItems([bigNestedTx]).length).toBe(10_000);
    });
  });

  describe("B-L2: __rpcCloneAndMeasure length TOCTOU & isolate setPrototypeOf guard", () => {
    it("blocks Object['setPrototypeOf'] inside isolate and snapshots array length in __rpcCloneAndMeasure", async () => {
      const sandbox = CodeModeSandbox.create({ timeoutMs: 5000 });
      try {
        const protoRes = await sandbox.execute(
          'return Object["setPrototypeOf"]({}, {});',
          {},
        );
        expect(protoRes.success).toBe(false);
        expect(protoRes.error ?? "").toContain("setPrototypeOf is disabled");

        const res = await sandbox.execute(
          `
          const arr = new Array(10).fill(1);
          arr.length = 60000;
          return await sqlite.core.readQuery({ query: "SELECT 1", params: arr });
          `,
          {
            core: {
              readQuery: () => Promise.resolve({ ok: true }),
            },
          },
        );
        expect(res.success).toBe(false);
        expect(res.error ?? "").toContain("array length limit exceeded");
      } finally {
        sandbox.dispose();
      }
    });
  });

  describe("C-L1: Native query executor primitive array fast-path parity", () => {
    it("rejects NaN, Infinity, and out-of-range BigInt and normalizes -0", async () => {
      const db = new Database(":memory:");
      openDbs.push(db);
      db.exec("CREATE TABLE t (v REAL, b INTEGER)");

      expect(() =>
        nativeExecuteRead(db, "SELECT ? AS v", [Number.NaN], logger),
      ).toThrow(/finite number/i);
      expect(() =>
        nativeExecuteWrite(db, "INSERT INTO t (v) VALUES (?)", [Infinity], logger),
      ).toThrow(/finite number/i);
      expect(() =>
        nativeExecuteRead(db, "SELECT ? AS b", [2n ** 63n], logger),
      ).toThrow(/64-bit signed integer/i);
      expect(() =>
        nativeExecuteWrite(
          db,
          "INSERT INTO t (b) VALUES (?)",
          [-(2n ** 63n) - 1n],
          logger,
        ),
      ).toThrow(/64-bit signed integer/i);

      const negZeroRes = await nativeExecuteRead(
        db,
        "SELECT ? AS z",
        [-0],
        logger,
      );
      expect(Object.is(negZeroRes.rows?.[0]?.["z"], -0)).toBe(false);
      expect(negZeroRes.rows?.[0]?.["z"]).toBe(0);
    });
  });
});
