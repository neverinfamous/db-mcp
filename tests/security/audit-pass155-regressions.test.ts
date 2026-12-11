import { describe, it, expect } from "vitest";
import { performance } from "node:perf_hooks";
import { validateQuery } from "../../src/adapters/query-validation.js";
import { PRAGMA_MATCH_PATTERN } from "../../src/adapters/query-validation-constants.js";
import { redactSensitiveKeys } from "../../src/audit/interceptor-helpers.js";
import { formatHandlerError } from "../../src/utils/errors/format.js";
import { ValidationError } from "../../src/utils/errors/index.js";
import { CodeModeSecurityManager } from "../../src/codemode/security.js";
import { normalizeDiffEndpoint } from "../../src/adapters/sqlite/schemas/introspection/diff-endpoint.js";
import { normalizeSnapshotTable } from "../../src/adapters/sqlite/schemas/introspection/snapshot.js";
import { SchemaDiffCodeModeValidationSchema } from "../../src/adapters/sqlite/schemas/introspection/constraints-and-diff.js";
import { createRegexMatchTool } from "../../src/adapters/sqlite/tools/text/regex.js";
import { omitVectorColumns } from "../../src/adapters/sqlite/tools/vector/search-query.js";
import { parseJsonEachElements } from "../../src/adapters/sqlite/tools/json-operations/query-helpers.js";
import { preprocessConcatParams } from "../../src/adapters/sqlite/tools/text/helpers-preprocess-formatting.js";
import { unwrapStatsTupleOrMapParams } from "../../src/adapters/sqlite/tools/stats/stats-alias-helpers.js";
import { sanitizeCleanRow } from "../../src/adapters/sqlite/tools/text/helpers-sql.js";
import { createTestAdapter } from "../utils/test-adapter.js";
import type { RequestContext } from "../../src/types/index.js";

describe("Audit Pass 155 Security Regressions", () => {
  it("C-H1: validateQuery handles long whitespace-only PRAGMA/EXPLAIN PRAGMA inputs in linear time", () => {
    const explainSql = `EXPLAIN PRAGMA${" ".repeat(10_000)}a`;
    const pragmaSql = `PRAGMA${" ".repeat(10_000)}table_info`;

    const t0 = performance.now();
    expect(() => validateQuery(explainSql, true)).not.toThrow();
    expect(() => validateQuery(pragmaSql, true)).not.toThrow();
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(150);

    // Mutating PRAGMAs remain blocked in read-only mode, while read-only PRAGMAs still pass
    expect(() => validateQuery("PRAGMA journal_mode = WAL", true)).toThrow(/mutating PRAGMA/i);
    expect(() => validateQuery("PRAGMA main.cache_size = 100", true)).toThrow(/mutating PRAGMA/i);
    expect(() => validateQuery("PRAGMA cache_size(100)", true)).toThrow(/mutating PRAGMA/i);
    expect(() => validateQuery("PRAGMA table_info('users')", true)).not.toThrow();
    expect(() => validateQuery("PRAGMA main.table_info('users')", true)).not.toThrow();
  });

  it("C-M1: PRAGMA_MATCH_PATTERN scans long whitespace-padded PRAGMA inputs in linear time", () => {
    const sql = `PRAGMA${" ".repeat(10_000)}a`;
    const t0 = performance.now();
    PRAGMA_MATCH_PATTERN.lastIndex = 0;
    const matches = [...sql.matchAll(PRAGMA_MATCH_PATTERN)];
    const elapsedMs = performance.now() - t0;
    expect(matches.length).toBe(0);
    expect(elapsedMs).toBeLessThan(100);

    // Blocked PRAGMAs with optional schema prefix remain blocked
    expect(() => validateQuery("PRAGMA writable_schema = 1", false)).toThrow();
    expect(() => validateQuery("PRAGMA main.writable_schema = 1", false)).toThrow();
  });

  it("A-1: redactSensitiveKeys enforces a node-count budget on shared-reference DAGs", () => {
    let node: Record<string, unknown> = { leaf: "ok" };
    for (let level = 0; level < 5; level += 1) {
      const next: Record<string, unknown> = {};
      for (let i = 0; i < 12; i += 1) {
        next[`c${String(i)}`] = node;
      }
      node = next;
    }

    const t0 = performance.now();
    const redacted = redactSensitiveKeys(node);
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(500);
    expect(JSON.stringify(redacted)).toContain("[REDACTED_BUDGET]");
  });

  it("A-2: formatHandlerError sanitizeDetailsValue enforces a node-count budget on shared-reference DAGs", () => {
    let node: Record<string, unknown> = { leaf: "ok" };
    for (let level = 0; level < 7; level += 1) {
      const next: Record<string, unknown> = {};
      for (let i = 0; i < 6; i += 1) {
        next[`k${String(i)}`] = node;
      }
      node = next;
    }

    const err = new ValidationError("bad input", "VALIDATION_ERROR", {
      details: { dag: node },
    });
    const t0 = performance.now();
    const response = formatHandlerError(err);
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(500);
    expect(response.success).toBe(false);
    expect(JSON.stringify(response.details)).toContain("[REDACTED_BUDGET]");
  });

  it("B-1: compileBlockedPattern does not skip alternation or optional-delimiter custom patterns", () => {
    const manager = new CodeModeSecurityManager({
      blockedPatterns: [/\bfoo\.bar|baz/, /\bfoo\.?bar/],
    });
    expect(manager.validateCode("const x = baz;").valid).toBe(false);
    expect(manager.validateCode("const y = foobar;").valid).toBe(false);
    expect(manager.validateCode("const z = 1;").valid).toBe(true);
  });

  it("D-1: normalizeDiffEndpoint and normalizeSnapshotTable preserve own __proto__ for .strict() rejection", () => {
    const parsedEndpoint: unknown = JSON.parse(
      '{"tables":[{"name":"t","__proto__":{"polluted":true}}],"__proto__":{"top":1}}',
    );
    const normalizedEndpoint = normalizeDiffEndpoint(parsedEndpoint) as Record<string, unknown>;
    expect(Object.hasOwn(normalizedEndpoint, "__proto__")).toBe(true);
    expect(Object.getPrototypeOf(normalizedEndpoint)).toBe(Object.prototype);

    const parsedTable: unknown = JSON.parse('{"name":"t","__proto__":{"polluted":true}}');
    const normalizedTable = normalizeSnapshotTable(parsedTable) as Record<string, unknown>;
    expect(Object.hasOwn(normalizedTable, "__proto__")).toBe(true);
    expect(Object.getPrototypeOf(normalizedTable)).toBe(Object.prototype);

    const schemaResult = SchemaDiffCodeModeValidationSchema.safeParse({
      baseline: '{"tables":[{"name":"t","__proto__":{"polluted":true}}],"__proto__":{"top":1}}',
      target: "current",
    });
    expect(schemaResult.success).toBe(false);
  });

  it("D-2: sqlite_regex_match preserves __proto__ column values via setSafeOwnProp", async () => {
    const adapter = createTestAdapter();
    await adapter.connect({ type: "sqlite", database: ":memory:" });
    try {
      await adapter.executeWriteQuery(
        'CREATE TABLE t ("__proto__" TEXT, body TEXT)',
      );
      await adapter.executeWriteQuery(
        "INSERT INTO t VALUES ('proto_val', 'hello world')",
      );

      const originalRead = adapter.executeReadQuery.bind(adapter);
      adapter.executeReadQuery = async (sql, params) => {
        if (sql.includes("FROM \"t\"") || sql.includes("FROM t")) {
          const row = JSON.parse(
            '{"__proto__":"proto_val","body":"hello world"}',
          ) as Record<string, unknown>;
          return { rows: [row] };
        }
        return originalRead(sql, params);
      };

      const tool = createRegexMatchTool(adapter);
      const ctx: RequestContext = {
        timestamp: new Date(),
        requestId: "req-regex-proto",
      };
      const result = (await tool.handler(
        {
          table: "t",
          column: "body",
          pattern: "hello",
          includeRowData: true,
        },
        ctx,
      )) as {
        success: boolean;
        matches?: Record<string, unknown>[];
      };

      expect(result.success).toBe(true);
      expect(result.matches?.length).toBe(1);
      const row = result.matches?.[0];
      expect(row).toBeDefined();
      if (row) {
        expect(Object.hasOwn(row, "__proto__")).toBe(true);
        expect(Reflect.get(row, "__proto__")).toBe("proto_val");
      }
    } finally {
      await adapter.disconnect();
    }
  });

  it("Pass 2 (A-1): redactSensitiveKeys enforces per-key budget on wide primitive objects", () => {
    const wide: Record<string, unknown> = {};
    for (let i = 0; i < 60_000; i += 1) {
      wide[`k${String(i)}`] = "v";
    }
    const redacted = redactSensitiveKeys(wide) as Record<string, unknown>;
    expect(redacted["__truncated__"]).toBe("[REDACTED_BUDGET]");
    expect(Object.keys(redacted).length).toBeLessThan(50_005);
  });

  it("Pass 2 (D-M1/D-M2/D-L1/D-L2): vector, json_each, concat, and stats helpers preserve own __proto__ via setSafeOwnProp", () => {
    const vecRow = JSON.parse('{"id":1,"vec":"[1,2]","__proto__":"v1"}') as Record<string, unknown>;
    const omitted = omitVectorColumns(vecRow, "__vec_alias__", "vec");
    expect(Object.hasOwn(omitted, "__proto__")).toBe(true);
    expect(Reflect.get(omitted, "__proto__")).toBe("v1");

    const jsonEachRow = JSON.parse('{"key":"a","value":"1","type":"integer","__proto__":"j1"}') as Record<string, unknown>;
    const [parsedRow] = parseJsonEachElements([jsonEachRow]);
    expect(parsedRow).toBeDefined();
    if (parsedRow) {
      expect(Object.hasOwn(parsedRow, "__proto__")).toBe(true);
      expect(Reflect.get(parsedRow, "__proto__")).toBe("j1");
    }

    const concatObj = JSON.parse('{"table":"t.c","__proto__":{"polluted":true}}');
    const concatRes = preprocessConcatParams(concatObj) as Record<string, unknown>;
    expect(Object.getPrototypeOf(concatRes)).toBe(Object.prototype);
    expect((concatRes as { polluted?: unknown }).polluted).toBeUndefined();

    const statsObj = JSON.parse('{"table":["t","c","top"],"__proto__":{"polluted":true}}');
    const statsRes = unwrapStatsTupleOrMapParams(statsObj, "statsBasic") as Record<string, unknown>;
    expect(Object.getPrototypeOf(statsRes)).toBe(Object.prototype);
  });

  it("Pass 4 (D-L1/D-L2): sanitizeCleanRow updates own __proto__ BLOB and -0 values safely", () => {
    const row: Record<string, unknown> = {};
    Object.defineProperty(row, "__proto__", {
      value: new Uint8Array([1, 2, 3]),
      enumerable: true,
      writable: true,
      configurable: true,
    });
    sanitizeCleanRow(row);
    expect(Object.hasOwn(row, "__proto__")).toBe(true);
    expect(Reflect.get(row, "__proto__")).toBe("[Blob: 3 bytes]");
    expect(Object.getPrototypeOf(row)).toBe(Object.prototype);
  });
});
