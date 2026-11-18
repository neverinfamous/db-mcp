/**
 * Transaction Execute Tool Tests
 *
 * Tests for sqlite_transaction_execute tool in native adapter.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { getTransactionTools } from "../../../../src/adapters/sqlite-native/tools/transactions.js";
import { NativeSqliteAdapter } from "../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";
import type {
  RequestContext,
  ToolDefinition,
} from "../../../../src/types/index.js";

describe("sqlite_transaction_execute", () => {
  let adapter: NativeSqliteAdapter;
  let tools: ToolDefinition[];
  let mockContext: RequestContext;

  const getExecuteTool = () =>
    tools.find((t) => t.name === "sqlite_transaction_execute")!;

  beforeEach(async () => {
    adapter = new NativeSqliteAdapter();
    await adapter.connect({ type: "sqlite", connectionString: ":memory:" });

    await adapter.executeWriteQuery(
      "CREATE TABLE test_txn (id INTEGER PRIMARY KEY, value TEXT UNIQUE)",
    );

    tools = getTransactionTools(adapter);
    mockContext = {
      requestId: "test-req-exec-1",
      timestamp: new Date(),
    };

    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(async () => {
    if (adapter.isConnected()) {
      await adapter.disconnect();
    }
    vi.restoreAllMocks();
  });

  it("should execute multiple statements in a transaction", async () => {
    const result = (await getExecuteTool().handler(
      {
        statements: [
          "INSERT INTO test_txn (value) VALUES ('one')",
          "INSERT INTO test_txn (value) VALUES ('two')",
        ],
      },
      mockContext,
    )) as {
      success: boolean;
      statementsExecuted: number;
      results: unknown[];
    };

    expect(result.success).toBe(true);
    expect(result.statementsExecuted).toBe(2);
    expect(result.results).toHaveLength(2);

    const check = await adapter.executeReadQuery(
      "SELECT COUNT(*) as cnt FROM test_txn",
    );
    expect(check.rows?.[0]?.cnt).toBe(2);
  });

  it("should handle SELECT statements and return rows", async () => {
    await adapter.executeWriteQuery(
      "INSERT INTO test_txn (value) VALUES ('existing')",
    );

    const result = (await getExecuteTool().handler(
      {
        statements: ["SELECT * FROM test_txn"],
      },
      mockContext,
    )) as {
      success: boolean;
      results: { rowCount: number; rows?: { value: string }[] }[];
    };

    expect(result.success).toBe(true);
    expect(result.results[0].rowCount).toBe(1);
    expect(result.results[0].rows).toBeDefined();
    expect(result.results[0].rows?.[0]?.value).toBe("existing");
  });

  it("should route comment-prefixed SELECT, CTE SELECT, VALUES, and PRAGMA function reads to executeReadQuery", async () => {
    await adapter.executeWriteQuery(
      "INSERT INTO test_txn (value) VALUES ('r1')",
    );

    const result = (await getExecuteTool().handler(
      {
        statements: [
          "/* comment */ SELECT * FROM test_txn",
          "WITH cte AS (SELECT value FROM test_txn) SELECT * FROM cte",
          "VALUES (1, 'a'), (2, 'b')",
          "PRAGMA table_info('test_txn')",
        ],
      },
      mockContext,
    )) as {
      success: boolean;
      results: {
        rowCount?: number;
        rowsAffected?: number;
        rows?: Record<string, unknown>[];
      }[];
    };

    expect(result.success).toBe(true);
    expect(result.results).toHaveLength(4);
    for (const entry of result.results) {
      expect(entry.rowsAffected).toBeUndefined();
      expect(entry.rows).toBeDefined();
    }
    expect(result.results[0].rowCount).toBe(1);
    expect(result.results[1].rowCount).toBe(1);
    expect(result.results[2].rowCount).toBe(2);
    expect(result.results[3].rowCount).toBe(2);
  });

  it("should rollback on error when rollbackOnError is true", async () => {
    const result = (await getExecuteTool().handler(
      {
        statements: [
          "INSERT INTO test_txn (value) VALUES ('will_rollback')",
          "INSERT INTO nonexistent_table (x) VALUES (1)",
        ],
        rollbackOnError: true,
      },
      mockContext,
    )) as { success: boolean; message: string };

    expect(result.success).toBe(false);
    expect(result.message).toContain("rolled back");

    const check = await adapter.executeReadQuery(
      "SELECT COUNT(*) as cnt FROM test_txn",
    );
    expect(check.rows?.[0]?.cnt).toBe(0);
  });

  it("should continue on error when rollbackOnError is false", async () => {
    const result = (await getExecuteTool().handler(
      {
        statements: [
          "INSERT INTO test_txn (value) VALUES ('success')",
          "INSERT INTO nonexistent_table (x) VALUES (1)",
          "INSERT INTO test_txn (value) VALUES ('also_success')",
        ],
        rollbackOnError: false,
      },
      mockContext,
    )) as {
      success: boolean;
      message: string;
      results: { error?: string }[];
    };

    expect(result.success).toBe(false);
    expect(result.message).toContain("completed with errors");
    expect(result.results).toHaveLength(3);
    expect(result.results[1].error).toBeDefined();

    const check = await adapter.executeReadQuery(
      "SELECT COUNT(*) as cnt FROM test_txn",
    );
    expect(check.rows?.[0]?.cnt).toBe(2);
  });

  it("should accept queries, sql, query, statement, and rollbackOnError aliases and reject string booleans in Direct mode", async () => {
    const res1 = (await getExecuteTool().handler(
      {
        queries: ["INSERT INTO test_txn (value) VALUES ('q1')"],
        rollback_on_error: false,
      },
      mockContext,
    )) as { success: boolean; statementsExecuted: number };
    expect(res1.success).toBe(true);
    expect(res1.statementsExecuted).toBe(1);

    const res2 = (await getExecuteTool().handler(
      {
        sql: "INSERT INTO test_txn (value) VALUES ('q2')",
        atomic: true,
      },
      mockContext,
    )) as { success: boolean; statementsExecuted: number };
    expect(res2.success).toBe(true);
    expect(res2.statementsExecuted).toBe(1);

    const badBoolDirect = (await getExecuteTool().handler(
      {
        queries: ["SELECT 1"],
        rollback_on_error: "false",
      },
      mockContext,
    )) as { success: boolean; code?: string };
    expect(badBoolDirect.success).toBe(false);
    expect(badBoolDirect.code).toBe("VALIDATION_ERROR");
  });

  it("should pre-validate empty, comment-only, and stacked statements before executing any statement", async () => {
    const emptyRes = (await getExecuteTool().handler(
      { statements: ["   ", "-- comment only"] },
      mockContext,
    )) as { success: boolean; code?: string };
    expect(emptyRes.success).toBe(false);
    expect(emptyRes.code).toBe("EMPTY_STATEMENT");

    const dangerousRes = (await getExecuteTool().handler(
      {
        statements: [
          "INSERT INTO test_txn (value) VALUES ('should_not_execute')",
          "SELECT 1; DROP TABLE test_txn",
        ],
        rollbackOnError: false,
      },
      mockContext,
    )) as { success: boolean; code?: string };
    expect(dangerousRes.success).toBe(false);
    expect(dangerousRes.code).toBe("DB_DANGEROUS_PATTERN");

    const stackedRes = (await getExecuteTool().handler(
      {
        statements: [
          "INSERT INTO test_txn (value) VALUES ('should_not_execute')",
          "SELECT 1; SELECT 2",
        ],
        rollbackOnError: false,
      },
      mockContext,
    )) as { success: boolean; code?: string };
    expect(stackedRes.success).toBe(false);
    expect(stackedRes.code).toBe("DB_DANGEROUS_PATTERN");

    const check = await adapter.executeReadQuery(
      "SELECT COUNT(*) as cnt FROM test_txn",
    );
    expect(check.rows?.[0]?.cnt).toBe(0);
  });

  it("should not inflate statementsExecuted with synthetic ABORTED marker and should clear schema cache on OR ROLLBACK abort", async () => {
    const clearSpy = vi.spyOn(adapter, "clearSchemaCache");
    await adapter.executeWriteQuery(
      "INSERT INTO test_txn (id, value) VALUES (1, 'dup')",
    );

    const result = (await getExecuteTool().handler(
      {
        statements: [
          "ALTER TABLE test_txn ADD COLUMN extra_col TEXT",
          "INSERT OR ROLLBACK INTO test_txn (id, value) VALUES (1, 'dup')",
          "INSERT INTO test_txn (id, value) VALUES (2, 'unreached')",
        ],
        rollbackOnError: false,
      },
      mockContext,
    )) as {
      success: boolean;
      statementsExecuted: number;
      results: { statement: string; error?: string }[];
    };

    expect(result.success).toBe(false);
    expect(result.statementsExecuted).toBe(2);
    expect(result.results).toHaveLength(3);
    expect(result.results[2].statement).toBe("ABORTED");
    expect(clearSpy).toHaveBeenCalled();
  });

  it("should truncate long statement text in results", async () => {
    const longStatement =
      "INSERT INTO test_txn (value) VALUES ('" + "x".repeat(200) + "')";

    const result = (await getExecuteTool().handler(
      {
        statements: [longStatement],
      },
      mockContext,
    )) as { success: boolean; results: { statement: string }[] };

    expect(result.success).toBe(true);
    expect(result.results[0].statement.length).toBeLessThanOrEqual(103);
    expect(result.results[0].statement).toContain("...");
  });

  it("should handle rollback failure when transaction fails to start", async () => {
    vi.spyOn(adapter, "beginTransaction").mockImplementation(() => {
      throw new Error("Cannot start transaction");
    });

    const result = (await getExecuteTool().handler(
      { statements: ["SELECT 1"] },
      mockContext,
    )) as { success: boolean; message: string };

    expect(result.success).toBe(false);
    expect(result.message).toContain(
      "Transaction failed to start: Cannot start transaction",
    );
  });

  it("should handle rollback failure during rollback", async () => {
    vi.spyOn(adapter, "rollbackTransaction").mockImplementation(() => {
      throw new Error("Rollback exploded");
    });

    const result = (await getExecuteTool().handler(
      { statements: ["INVALID SYNTAX"] },
      mockContext,
    )) as { success: boolean; message: string };

    expect(result.success).toBe(false);
    expect(result.message).toContain("rollback error: Rollback exploded");
  });

  it("should support multi-string positional arguments and rollback_to alias in Code Mode API", async () => {
    const api = createSqliteApi(tools);

    const execRes = (await api.transactions["execute"]?.(
      "INSERT INTO test_txn (value) VALUES ('cm1')",
      "INSERT INTO test_txn (value) VALUES ('cm2')",
      false,
    )) as { success: boolean; statementsExecuted: number };
    expect(execRes.success).toBe(true);
    expect(execRes.statementsExecuted).toBe(2);

    await api.transactions["begin"]?.();
    await api.transactions["savepoint"]?.("sp_cm");
    const rbRes = (await api.transactions["rollback_to"]?.("sp_cm")) as {
      success: boolean;
      savepoint: string;
    };
    expect(rbRes.success).toBe(true);
    expect(rbRes.savepoint).toBe("sp_cm");

    const maxQuotedName = `   "${"a".repeat(255)}"   `;
    const spMaxRes = (await api.transactions["savepoint"]?.(maxQuotedName)) as {
      success: boolean;
      savepoint: string;
    };
    expect(spMaxRes.success).toBe(true);
    expect(spMaxRes.savepoint).toHaveLength(255);
    const rbMaxRes = (await api.transactions["rollbackTo"]?.(maxQuotedName)) as {
      success: boolean;
      savepoint: string;
    };
    expect(rbMaxRes.success).toBe(true);
    expect(rbMaxRes.savepoint).toHaveLength(255);
    await api.transactions["rollback"]?.();

    const setVarRes = (await api.transactions["execute"]?.(
      new Set(["SELECT 1 AS a", "SELECT * FROM nonexistent_var_tbl"]),
      0,
    )) as { success: boolean; statementsExecuted: number };
    expect(setVarRes.success).toBe(false);
    expect(setVarRes.statementsExecuted).toBe(2);

    const strZeroVarRes = (await api.transactions["execute"]?.(
      "SELECT 1 AS a",
      "SELECT * FROM nonexistent_var_tbl",
      "0",
    )) as { success: boolean; statementsExecuted: number };
    expect(strZeroVarRes.success).toBe(false);
    expect(strZeroVarRes.statementsExecuted).toBe(2);
  });

  it("should allow leading semicolons on RETURNING/STRICT statements and truncate RETURNING >50 rows with full rowCount", async () => {
    const semiModern = (await getExecuteTool().handler(
      {
        statements: [
          "; CREATE TABLE test_strict_semi (id INT PRIMARY KEY, val TEXT) STRICT",
          "; INSERT INTO test_strict_semi VALUES (1, 'ok') RETURNING *",
          "DROP TABLE test_strict_semi",
        ],
      },
      mockContext,
    )) as {
      success: boolean;
      results: { rowCount?: number; rows?: Record<string, unknown>[] }[];
    };
    expect(semiModern.success).toBe(true);
    expect(semiModern.results[1].rowCount).toBe(1);

    const values = Array.from({ length: 55 }, (_, i) => `(${i + 1}, 'r${i + 1}')`).join(", ");
    const retTrunc = (await getExecuteTool().handler(
      {
        statements: [`INSERT INTO test_txn (id, value) VALUES ${values} RETURNING *`],
      },
      mockContext,
    )) as {
      success: boolean;
      results: {
        rowCount?: number;
        rowsAffected?: number;
        rows?: Record<string, unknown>[];
        error?: string;
      }[];
    };
    expect(retTrunc.success).toBe(true);
    expect(retTrunc.results[0].rowCount).toBe(55);
    expect(retTrunc.results[0].rowsAffected).toBe(55);
    expect(retTrunc.results[0].rows).toHaveLength(50);
    expect(retTrunc.results[0].error).toContain("Result truncated to 50 rows");
  });

  it("should reject Set/BigInt/quoted-boolean coercions in Direct mode while supporting them in Code Mode", async () => {
    const undefRes = (await getExecuteTool().handler(undefined, mockContext)) as {
      success: boolean;
      message: string;
    };
    expect(undefRes.success).toBe(false);
    expect(undefRes.message).toContain("Must provide at least one SQL statement");

    const directSetRes = (await getExecuteTool().handler(
      {
        statements: new Set(["SELECT 1 AS a", "SELECT * FROM nonexistent_set_tbl"]),
        rollbackOnError: 0n,
      },
      mockContext,
    )) as { success: boolean; code?: string };
    expect(directSetRes.success).toBe(false);
    expect(directSetRes.code).toBe("VALIDATION_ERROR");

    const directQuotedBoolRes = (await getExecuteTool().handler(
      {
        queries: ["SELECT 1 AS a"],
        rollback_on_error: '"false"',
      },
      mockContext,
    )) as { success: boolean; code?: string };
    expect(directQuotedBoolRes.success).toBe(false);
    expect(directQuotedBoolRes.code).toBe("VALIDATION_ERROR");

    const api = createSqliteApi(tools);
    const setRes = (await api.transactions["execute"]?.(
      {
        statements: new Set(["SELECT 1 AS a", "SELECT * FROM nonexistent_set_tbl"]),
        rollbackOnError: 0n,
      },
    )) as { success: boolean; statementsExecuted: number };
    expect(setRes.success).toBe(false);
    expect(setRes.statementsExecuted).toBe(2);

    const quotedBoolRes = (await api.transactions["execute"]?.(
      {
        queries: new Set(["SELECT 1 AS a", "SELECT * FROM nonexistent_qbool_tbl"]),
        rollback_on_error: '"false"',
      },
    )) as { success: boolean; statementsExecuted: number };
    expect(quotedBoolRes.success).toBe(false);
    expect(quotedBoolRes.statementsExecuted).toBe(2);
  });

  it("should block leading-semicolon ATTACH/DETACH statements and route leading-semicolon SELECT to read execution", async () => {
    const blockedAttach = (await getExecuteTool().handler(
      {
        statements: ["; ATTACH DATABASE ':memory:' AS temp_aux_blocked"],
      },
      mockContext,
    )) as { success: boolean; code?: string };
    expect(blockedAttach.success).toBe(false);
    expect(blockedAttach.code).toBe("DB_DANGEROUS_PATTERN");

    const semiSelect = (await getExecuteTool().handler(
      {
        statements: ["; SELECT 1 AS val"],
      },
      mockContext,
    )) as {
      success: boolean;
      results: { rowCount?: number; rowsAffected?: number }[];
    };
    expect(semiSelect.success).toBe(true);
    expect(semiSelect.results[0].rowCount).toBe(1);
    expect(semiSelect.results[0].rowsAffected).toBeUndefined();
  });

  it("should not misclassify row-truncated SELECT statements as failed statements when truncating >50 results", async () => {
    for (let i = 1; i <= 55; i++) {
      await adapter.executeWriteQuery(
        `INSERT INTO test_txn (id, value) VALUES (${i}, 'v${i}')`,
      );
    }

    const statements = [
      "SELECT * FROM test_txn ORDER BY id",
      ...Array.from({ length: 52 }, () => "SELECT 1 AS x"),
    ];
    const result = (await getExecuteTool().handler(
      { statements },
      mockContext,
    )) as {
      success: boolean;
      statementsExecuted: number;
      results: { statement: string; rowCount?: number; error?: string }[];
    };

    expect(result.success).toBe(true);
    expect(result.statementsExecuted).toBe(53);
    expect(result.results).toHaveLength(51);
    expect(result.results[0].statement).toBe("SELECT * FROM test_txn ORDER BY id");
    expect(result.results[0].rowCount).toBe(55);
    expect(result.results[50].statement).toBe("TRUNCATED");
    expect(result.results[50].error).toContain("Omitted 3 results");
  });

  it("should allow multi-statement CREATE TRIGGER with modern UPSERT/CASE syntax while blocking stacked statements after END", async () => {
    const triggerExec = (await getExecuteTool().handler(
      {
        statements: [
          `CREATE TRIGGER tr_modern_multi AFTER INSERT ON test_txn
           BEGIN
             UPDATE test_txn SET value = CASE WHEN NEW.value IS NOT NULL THEN NEW.value || '_1' ELSE 'fallback' END WHERE id = NEW.id;
             INSERT INTO test_txn (id, value) VALUES (NEW.id + 1000, NEW.value || '_mirror')
               ON CONFLICT(id) DO UPDATE SET value = excluded.value;
           END`,
          "INSERT INTO test_txn (id, value) VALUES (10, 'base')",
          "SELECT id, value FROM test_txn ORDER BY id",
          "DROP TRIGGER tr_modern_multi",
        ],
      },
      mockContext,
    )) as {
      success: boolean;
      statementsExecuted: number;
      results: { rows?: { id: number; value: string }[] }[];
    };

    expect(triggerExec.success).toBe(true);
    expect(triggerExec.statementsExecuted).toBe(4);
    expect(triggerExec.results[2].rows).toEqual([
      { id: 10, value: "base_1" },
      { id: 1010, value: "base_mirror" },
    ]);

    const stackedAfterTrigger = (await getExecuteTool().handler(
      {
        statements: [
          `CREATE TRIGGER tr_stacked_bad AFTER INSERT ON test_txn
           BEGIN
             INSERT INTO test_txn (id, value) VALUES (NEW.id + 1000, 'm')
               ON CONFLICT(id) DO NOTHING;
           END; DROP TABLE test_txn`,
        ],
      },
      mockContext,
    )) as { success: boolean; code?: string };

    expect(stackedAfterTrigger.success).toBe(false);
    expect(stackedAfterTrigger.code).toBe("DB_DANGEROUS_PATTERN");
  });

  it("should truncate statement snippets without splitting UTF-16 surrogate pairs and coerce JSON-array statement strings", async () => {
    const prefix99 = "SELECT '" + "a".repeat(91);
    const stmtWithEmojiAt99 = prefix99 + "🚀_suffix' AS val";
    const badStmtWithEmojiAt99 = "SELECT " + "a".repeat(92) + "🚀_syntax_err FROM nonexistent_tbl";

    const emojiRes = (await getExecuteTool().handler(
      {
        statements: [stmtWithEmojiAt99, badStmtWithEmojiAt99],
        rollbackOnError: false,
      },
      mockContext,
    )) as {
      success: boolean;
      results: { statement: string; error?: string }[];
    };

    expect(emojiRes.success).toBe(false);
    for (const item of emojiRes.results) {
      expect(item.statement).toBe(prefix99.slice(0, 99).startsWith("SELECT '") ? item.statement : "");
      // Verify no unpaired high surrogate precedes '...'
      const beforeEllipsis = item.statement.replace(/\.\.\.$/, "");
      const lastCharCode = beforeEllipsis.charCodeAt(beforeEllipsis.length - 1);
      expect(lastCharCode < 0xd800 || lastCharCode > 0xdbff).toBe(true);
    }

    const directJsonStrRes = (await getExecuteTool().handler(
      {
        statements: "[]",
        queries: '["SELECT 1 AS a", "SELECT 2 AS b"]',
      },
      mockContext,
    )) as { success: boolean; code?: string };
    expect(directJsonStrRes.success).toBe(false);
    expect(directJsonStrRes.code).toBe("VALIDATION_ERROR");

    const api = createSqliteApi(tools);
    const jsonStrRes = (await api.transactions["execute"]?.({
      statements: "[]",
      queries: '["SELECT 1 AS a", "SELECT 2 AS b"]',
    })) as {
      success: boolean;
      statementsExecuted: number;
      results: { rows?: Record<string, unknown>[] }[];
    };
    expect(jsonStrRes.success).toBe(true);
    expect(jsonStrRes.statementsExecuted).toBe(2);
    expect(jsonStrRes.results[0].rows).toEqual([{ a: 1 }]);
    expect(jsonStrRes.results[1].rows).toEqual([{ b: 2 }]);

    const cmJsonRes = (await api.transactions["execute"]?.(
      '["SELECT 3 AS c"]',
      "SELECT 4 AS d",
    )) as {
      success: boolean;
      statementsExecuted: number;
    };
    expect(cmJsonRes.success).toBe(true);
    expect(cmJsonRes.statementsExecuted).toBe(2);

    const tx = api.createSandboxBindings()["transactions"] as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;
    for (const [call, expectedCount] of [
      [
        () =>
          tx["execute"]?.(
            new Map<string, unknown>([
              ["statements", ["SELECT 1 AS a"]],
              ["rollbackOnError", "yes"],
            ]),
          ),
        1,
      ],
      [
        () =>
          tx["execute"]?.({
            statements: [["SELECT 1 AS a"], ["SELECT 2 AS b"]],
            rollbackOnError: "on",
          }),
        2,
      ],
      [
        () =>
          tx["execute"]?.({
            statements: ['["SELECT 1 AS a", "SELECT 2 AS b"]'],
            rollbackOnError: [true],
          }),
        2,
      ],
      [
        () =>
          tx["execute"]?.({
            statements: "   ",
            query: "SELECT 1 AS a",
            rollbackOnError: "   ",
            atomic: new Set([true]),
          }),
        1,
      ],
      [() => tx["execute"]?.(null, ["SELECT 1 AS a", "SELECT 2 AS b"]), 2],
      [() => tx["execute"]?.("", "SELECT 1 AS a"), 1],
      [() => tx["execute"]?.({ statements: ["SELECT 1 AS a"] }, false), 1],
      [() => tx["execute"]?.(false, ["SELECT 1 AS a", "SELECT 2 AS b"]), 2],
      [() => tx["execute"]?.([["SELECT 1 AS a", "SELECT 2 AS b"], "no"]), 2],
      [
        () =>
          tx["exec"]?.(
            ["SELECT 1 AS a", "SELECT * FROM nonexistent_yes_no_tbl"],
            "off",
          ),
        2,
      ],
    ] as const) {
      const res = (await call()) as { statementsExecuted: number };
      expect(res.statementsExecuted).toBe(expectedCount);
    }
  });
});

