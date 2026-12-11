import { describe, it, expect, vi, afterEach } from "vitest";
import { sanitizeContext } from "../../src/utils/logger/context-sanitizer.js";
import { formatHandlerError } from "../../src/utils/errors/format.js";
import { ValidationError } from "../../src/utils/errors/classes.js";
import { sanitizePromptInjection } from "../../src/utils/prompt-injection.js";
import { AuditLogger } from "../../src/audit/logger.js";
import { fallBackDescribeTable } from "../../src/adapters/sqlite/sqlite-adapter/schema.js";
import { createUpsertTool } from "../../src/adapters/sqlite/tools/core/upsert.js";
import { applyDirectLiteralTableScope } from "../../src/adapters/sqlite/schemas/vector/direct-strict-guards.js";
import { normalizeArrayParamMapping } from "../../src/codemode/normalization/array-mapping/index.js";
import { normalizeVacuumDumpObjectArg } from "../../src/codemode/normalization/groups/admin/csv-attach-helpers.js";
import { mergeDbstatOptionRecords } from "../../src/codemode/normalization/groups/admin/dbstat-conflict-helpers.js";
import { createTestAdapter } from "../utils/test-adapter.js";
import type { RequestContext } from "../../src/types/index.js";
import type { SqliteAdapter } from "../../src/adapters/sqlite/sqlite-adapter.js";

describe("Code Quality Pass 155 Regressions", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("M2/M3/M4: recursive sanitizers enforce bounded truncation on wide inputs", () => {
    const wideObj: Record<string, unknown> = {};
    const wideArr: unknown[] = [];
    for (let i = 0; i < 30_000; i += 1) {
      wideObj[`k${String(i)}`] = i;
      wideArr.push(i);
    }

    const ctxResult = sanitizeContext({ wideObj, wideArr });
    expect(ctxResult).toBeDefined();
    expect(JSON.stringify(ctxResult)).toContain("[MaxNodes]");
    expect(JSON.stringify(ctxResult).length).toBeLessThan(150_000);

    const err = new ValidationError("bad input", "VALIDATION_ERROR", {
      details: { wideObj, wideArr },
    });
    const formatted = formatHandlerError(err);
    expect(JSON.stringify(formatted.details)).toContain("[REDACTED_BUDGET]");
    expect(JSON.stringify(formatted.details).length).toBeLessThan(200_000);

    const injected = sanitizePromptInjection({ wideObj, wideArr }) as Record<
      string,
      unknown
    >;
    expect(JSON.stringify(injected)).toContain("[TRUNCATED_BUDGET]");
    expect(JSON.stringify(injected).length).toBeLessThan(700_000);
  });

  it("M5: AuditLogger sanitizes C0/newline control characters before stderr write", async () => {
    const stderrSpy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);
    const fakeDb = {
      getDb: () => {
        throw new Error("bad\n[AUDIT] forged\r\n\x1b[31mline");
      },
    };
    const auditLogger = new AuditLogger(
      { enabled: true, logPath: "/tmp/audit.db", includeArgs: false, maxArgsLength: 500, redact: true },
      fakeDb as never,
    );

    await expect(auditLogger.recent(5)).rejects.toThrow(/bad/);
    expect(stderrSpy).toHaveBeenCalledTimes(1);
    const written = String(stderrSpy.mock.calls[0]?.[0] ?? "");
    expect(written).toMatch(/^\[AUDIT\] Read failed: /);
    expect(written.slice(0, -1)).not.toMatch(/[\r\n\x1b]/);
  });

  it("M1/L6: handleUpsert propagates SAVEPOINT failure instead of disabling OCC", async () => {
    const adapter = createTestAdapter();
    await adapter.connect({ type: "sqlite", database: ":memory:" });
    try {
      await adapter.executeWriteQuery(
        "CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT, _version INTEGER DEFAULT 1)",
      );
      const origWrite = adapter.executeWriteQuery.bind(adapter);
      vi.spyOn(adapter, "executeWriteQuery").mockImplementation(
        async (sql: string, params?: unknown[]) => {
          if (sql.startsWith("SAVEPOINT ")) {
            throw new Error("database is locked");
          }
          return origWrite(sql, params);
        },
      );

      const tool = createUpsertTool(adapter);
      const ctx: RequestContext = {
        timestamp: new Date(),
        requestId: "req-m1",
        isCodeMode: false,
      };
      const res = (await tool.handler(
        {
          table: "items",
          data: { id: 1, name: "alpha" },
          conflictColumns: ["id"],
          expectedVersion: 1,
        },
        ctx,
      )) as Record<string, unknown>;

      expect(res["success"]).toBe(false);
      expect(String(res["error"])).toMatch(/locked/i);
    } finally {
      await adapter.disconnect();
    }
  });

  it("M9: fallBackDescribeTable quotes attached schema.table in COUNT(*) query", async () => {
    const queries: string[] = [];
    const mockAdapter = {
      executeReadQuery: async (sql: string) => {
        queries.push(sql);
        if (sql.startsWith("PRAGMA ")) {
          return {
            rows: [
              {
                cid: 0,
                name: "id",
                type: "INTEGER",
                notnull: 1,
                dflt_value: null,
                pk: 1,
              },
            ],
          };
        }
        if (sql.includes("sqlite_master")) {
          return { rows: [] };
        }
        return { rows: [{ count: 3 }] };
      },
    } as unknown as SqliteAdapter;

    const info = await fallBackDescribeTable(mockAdapter, "aux.widgets");
    expect(info.rowCount).toBe(3);
    expect(
      queries.some(
        (q) => q === 'SELECT COUNT(*) as count FROM "aux"."widgets"',
      ),
    ).toBe(true);
  });

  it("L3/L5: prototype-colliding keys and __proto__ are preserved as own properties", () => {
    const scoped = applyDirectLiteralTableScope(
      JSON.parse('{"table":"vecs","__proto__":{"polluted":true}}') as Record<
        string,
        unknown
      >,
      "table",
    );
    expect(Object.hasOwn(scoped, "__proto__")).toBe(true);

    const normalized = normalizeArrayParamMapping(
      "readQuery",
      ["SELECT 1", { to_string: "custom", value_of: 42 }],
      "core",
      undefined,
      ["sql"],
      false,
      false,
      false,
      false,
      false,
    ) as Record<string, unknown>;
    expect(Object.hasOwn(normalized, "toString")).toBe(true);
    expect(normalized["toString"]).toBe("custom");
    expect(Object.hasOwn(normalized, "valueOf")).toBe(true);
    expect(normalized["valueOf"]).toBe(42);

    const vacuumNormalized = normalizeVacuumDumpObjectArg({
      to_string: "custom-str",
    });
    expect(Object.hasOwn(vacuumNormalized, "toString")).toBe(true);
    expect(vacuumNormalized["toString"]).toBe("custom-str");

    const dbstatMerged = mergeDbstatOptionRecords([{ to_string: "a" }]);
    expect(Object.hasOwn(dbstatMerged, "toString")).toBe(true);
    expect(dbstatMerged["toString"]).toBe("a");
  });
});
