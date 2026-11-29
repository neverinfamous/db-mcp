/**
 * Transaction Tools Tests
 *
 * Tests for SQLite transaction control tools in native adapter.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { getTransactionTools } from "../../../../src/adapters/sqlite-native/tools/transactions.js";
import { NativeSqliteAdapter } from "../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";
import type {
  RequestContext,
  ToolDefinition,
} from "../../../../src/types/index.js";

describe("Transaction Tools", () => {
  let adapter: NativeSqliteAdapter;
  let tools: ToolDefinition[];
  let mockContext: RequestContext;

  beforeEach(async () => {
    adapter = new NativeSqliteAdapter();
    await adapter.connect({ type: "sqlite", connectionString: ":memory:" });

    // Create test table
    await adapter.executeWriteQuery(
      "CREATE TABLE test_txn (id INTEGER PRIMARY KEY, value TEXT)",
    );

    tools = getTransactionTools(adapter);
    mockContext = {
      requestId: "test-req-1",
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

  describe("getTransactionTools", () => {
    it("should return 8 transaction tools", () => {
      expect(tools).toHaveLength(8);
    });

    it("should include all expected tools", () => {
      const names = tools.map((t) => t.name);
      expect(names).toContain("sqlite_transaction_begin");
      expect(names).toContain("sqlite_transaction_status");
      expect(names).toContain("sqlite_transaction_commit");
      expect(names).toContain("sqlite_transaction_rollback");
      expect(names).toContain("sqlite_transaction_savepoint");
      expect(names).toContain("sqlite_transaction_release");
      expect(names).toContain("sqlite_transaction_rollback_to");
      expect(names).toContain("sqlite_transaction_execute");
    });

    it("should assign all tools to transactions group", () => {
      for (const tool of tools) {
        expect(tool.group).toBe("transactions");
      }
    });

    it("should require write scope for mutating tools and read scope for status", () => {
      for (const tool of tools) {
        if (tool.name === "sqlite_transaction_status") {
          expect(tool.requiredScopes).toContain("read");
        } else {
          expect(tool.requiredScopes).toContain("write");
        }
      }
    });
  });

  describe("sqlite_transaction_begin", () => {
    const getTool = () =>
      tools.find((t) => t.name === "sqlite_transaction_begin")!;

    it("should begin a deferred transaction by default", async () => {
      const result = (await getTool().handler({}, mockContext)) as {
        success: boolean;
        mode: string;
        message: string;
      };
      expect(result).toMatchObject({
        success: true,
        mode: "deferred",
      });
      expect(result.message).toContain("deferred");
    });

    it("should begin an immediate transaction", async () => {
      const result = await getTool().handler(
        { mode: "immediate" },
        mockContext,
      );
      expect(result).toMatchObject({
        success: true,
        mode: "immediate",
      });
    });

    it("should begin an exclusive transaction and support mode aliases, null, and quotes", async () => {
      const result = await getTool().handler(
        { mode: "exclusive" },
        mockContext,
      );
      expect(result).toMatchObject({ success: true, mode: "exclusive" });
      adapter.rollbackTransaction();

      const nullMode = await getTool().handler({ mode: null }, mockContext);
      expect(nullMode).toMatchObject({ success: true, mode: "deferred" });
      adapter.rollbackTransaction();

      const aliasMode = await getTool().handler({ type: ' "IMMEDIATE" ' }, mockContext);
      expect(aliasMode).toMatchObject({ success: true, mode: "immediate" });
      adapter.rollbackTransaction();

      const emptyQuotedWithAlias = await getTool().handler(
        { mode: '""', type: "exclusive" },
        mockContext,
      );
      expect(emptyQuotedWithAlias).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
      });

      const nullModeBadAlias = await getTool().handler(
        { mode: null, type: 123 },
        mockContext,
      );
      expect(nullModeBadAlias).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
      });

      const api = createSqliteApi(tools);
      const tx = api.createSandboxBindings()["transactions"] as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;
      for (const [call, expectedMode] of [
        [() => tx["begin"]?.({ mode: '""', type: "exclusive" }), "exclusive"],
        [() => tx["begin"]?.(new Map([["mode", "immediate"]])), "immediate"],
        [() => tx["begin"]?.(new Set(["exclusive"])), "exclusive"],
        [() => tx["begin"]?.(["immediate"]), "immediate"],
        [() => tx["begin"]?.(["", "exclusive"]), "exclusive"],
        [() => tx["begin"]?.([null, "immediate"]), "immediate"],
        [() => tx["begin"]?.([]), "deferred"],
        [() => tx["begin"]?.(new Set()), "deferred"],
        [() => tx["begin"]?.({ mode: ["immediate"] }), "immediate"],
        [() => tx["begin"]?.({ type: new Set(["exclusive"]) }), "exclusive"],
        [() => tx["begin"]?.({ mode: { lockMode: "immediate" } }), "immediate"],
        [() => tx["begin"]?.(null, "immediate"), "immediate"],
        [() => tx["begin"]?.("", "exclusive"), "exclusive"],
        [() => tx["begin"]?.({ mode: "" }, "immediate"), "immediate"],
        [() => tx["start"]?.({ mode: "exclusive" }, { mode: "" }), "exclusive"],
      ] as const) {
        const res = await call();
        expect(res).toMatchObject({ success: true, mode: expectedMode });
        adapter.rollbackTransaction();
      }
    });
  });

  describe("sqlite_transaction_status", () => {
    const getBeginTool = () =>
      tools.find((t) => t.name === "sqlite_transaction_begin")!;
    const getStatusTool = () =>
      tools.find((t) => t.name === "sqlite_transaction_status")!;
    const getRollbackTool = () =>
      tools.find((t) => t.name === "sqlite_transaction_rollback")!;

    it("should report status none when inactive and active when inside a transaction", async () => {
      const s0 = await getStatusTool().handler(undefined, mockContext);
      expect(s0).toMatchObject({
        success: true,
        status: "none",
        active: false,
      });

      await getBeginTool().handler({ mode: "immediate" }, mockContext);
      const s1 = await getStatusTool().handler({}, mockContext);
      expect(s1).toMatchObject({
        success: true,
        status: "active",
        active: true,
      });

      await getRollbackTool().handler({}, mockContext);

      const api = createSqliteApi(tools);
      const tx = api.createSandboxBindings()["transactions"] as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;
      for (const call of [
        () => tx["status"]?.(),
        () => tx["status"]?.(null),
        () => tx["status"]?.({}),
        () => tx["status"]?.(new Map()),
        () => tx["status"]?.(new Set()),
        () => tx["status"]?.([]),
        () => tx["status"]?.([{}]),
        () => tx["status"]?.(null, {}),
        () => tx["state"]?.(null),
        () => tx["transactionStatus"]?.([]),
      ]) {
        const res = await call();
        expect(res).toMatchObject({
          success: true,
          status: "none",
          active: false,
        });
      }
    });

    it("should reject null or unexpected keys", async () => {
      const nullRes = await getStatusTool().handler(null, mockContext);
      expect(nullRes).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
      });

      const extraRes = await getStatusTool().handler(
        { active: true },
        mockContext,
      );
      expect(extraRes).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
      });
    });
  });

  describe("sqlite_transaction_commit", () => {
    const getBeginTool = () =>
      tools.find((t) => t.name === "sqlite_transaction_begin")!;
    const getCommitTool = () =>
      tools.find((t) => t.name === "sqlite_transaction_commit")!;
    const getRollbackTool = () =>
      tools.find((t) => t.name === "sqlite_transaction_rollback")!;

    it("should commit a transaction", async () => {
      await getBeginTool().handler({}, mockContext);
      await adapter.executeWriteQuery(
        "INSERT INTO test_txn (value) VALUES ('test')",
      );

      const result = await getCommitTool().handler({}, mockContext);
      expect(result).toMatchObject({
        success: true,
        message: "Transaction committed",
      });
    });

    it("should accept undefined parameters and reject null or unexpected keys", async () => {
      await getBeginTool().handler(undefined, mockContext);
      const okRes = await getCommitTool().handler(undefined, mockContext);
      expect(okRes).toMatchObject({
        success: true,
        message: "Transaction committed",
      });

      const api = createSqliteApi(tools);
      const tx = api.createSandboxBindings()["transactions"] as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;
      for (const call of [
        () => tx["commit"]?.(),
        () => tx["commit"]?.(null),
        () => tx["commit"]?.({}),
        () => tx["commit"]?.(new Map()),
        () => tx["commit"]?.(new Set()),
        () => tx["commit"]?.([]),
        () => tx["commit"]?.([{}]),
        () => tx["commit"]?.([null, {}]),
        () => tx["commit"]?.(null, {}),
        () => tx["transactionCommit"]?.([]),
      ]) {
        await getBeginTool().handler({}, mockContext);
        const res = await call();
        expect(res).toMatchObject({
          success: true,
          message: "Transaction committed",
        });
      }

      const nullRes = await getCommitTool().handler(null, mockContext);
      expect(nullRes).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
      });

      const extraKeyRes = await getCommitTool().handler(
        { extra: true },
        mockContext,
      );
      expect(extraKeyRes).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
      });
    });

    it("should return TRANSACTION_NOT_ACTIVE when committing without an active transaction", async () => {
      const result = await getCommitTool().handler({}, mockContext);
      expect(result).toMatchObject({
        success: false,
        code: "TRANSACTION_NOT_ACTIVE",
        category: "query",
      });
    });

    it("should return CONSTRAINT_VIOLATION and keep transaction active when deferred FK fails at commit", async () => {
      await adapter.executeWriteQuery("PRAGMA foreign_keys = ON");
      await adapter.executeWriteQuery(
        "CREATE TABLE test_fk_parent (id INTEGER PRIMARY KEY) STRICT",
      );
      await adapter.executeWriteQuery(
        "CREATE TABLE test_fk_child (id INTEGER PRIMARY KEY, pid INTEGER NOT NULL REFERENCES test_fk_parent(id) DEFERRABLE INITIALLY DEFERRED) STRICT",
      );

      await getBeginTool().handler({}, mockContext);
      await adapter.executeWriteQuery(
        "INSERT INTO test_fk_child (id, pid) VALUES (1, 999)",
      );

      const commitRes = await getCommitTool().handler({}, mockContext);
      expect(commitRes).toMatchObject({
        success: false,
        code: "CONSTRAINT_VIOLATION",
        category: "query",
      });
      expect(adapter.getDatabase().inTransaction).toBe(true);

      const rbRes = await getRollbackTool().handler({}, mockContext);
      expect(rbRes).toMatchObject({
        success: true,
        message: "Transaction rolled back",
      });
    });
  });

  describe("sqlite_transaction_rollback", () => {
    const getBeginTool = () =>
      tools.find((t) => t.name === "sqlite_transaction_begin")!;
    const getRollbackTool = () =>
      tools.find((t) => t.name === "sqlite_transaction_rollback")!;

    it("should rollback a transaction", async () => {
      await getBeginTool().handler({}, mockContext);
      await adapter.executeWriteQuery(
        "INSERT INTO test_txn (value) VALUES ('rollback_me')",
      );

      const result = await getRollbackTool().handler({}, mockContext);
      expect(result).toMatchObject({
        success: true,
        message: "Transaction rolled back",
      });

      // Verify data was rolled back
      const check = await adapter.executeReadQuery(
        "SELECT COUNT(*) as cnt FROM test_txn",
      );
      expect(check.rows?.[0]?.cnt).toBe(0);
    });

    it("should accept undefined parameters and reject null or unexpected keys", async () => {
      await getBeginTool().handler(undefined, mockContext);
      const okRes = await getRollbackTool().handler(undefined, mockContext);
      expect(okRes).toMatchObject({
        success: true,
        message: "Transaction rolled back",
      });

      const api = createSqliteApi(tools);
      const tx = api.createSandboxBindings()["transactions"] as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;
      for (const call of [
        () => tx["rollback"]?.(),
        () => tx["rollback"]?.(null),
        () => tx["rollback"]?.({}),
        () => tx["rollback"]?.(new Map()),
        () => tx["rollback"]?.(new Set()),
        () => tx["rollback"]?.([]),
        () => tx["rollback"]?.([{}]),
        () => tx["rollback"]?.([null, {}]),
        () => tx["rollback"]?.(null, {}),
        () => tx["abort"]?.(null),
        () => tx["transactionRollback"]?.([]),
      ]) {
        await getBeginTool().handler({}, mockContext);
        const res = await call();
        expect(res).toMatchObject({
          success: true,
          message: "Transaction rolled back",
        });
      }

      const nullRes = await getRollbackTool().handler(null, mockContext);
      expect(nullRes).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
      });

      const extraKeyRes = await getRollbackTool().handler(
        { force: true },
        mockContext,
      );
      expect(extraKeyRes).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
      });
    });

    it("should return TRANSACTION_NOT_ACTIVE when rolling back without an active transaction", async () => {
      const result = await getRollbackTool().handler({}, mockContext);
      expect(result).toMatchObject({
        success: false,
        code: "TRANSACTION_NOT_ACTIVE",
        category: "query",
      });
    });
  });

  describe("sqlite_transaction_savepoint", () => {
    const getSavepointTool = () =>
      tools.find((t) => t.name === "sqlite_transaction_savepoint")!;

    it("should create a savepoint with valid name", async () => {
      adapter.beginTransaction();

      const result = (await getSavepointTool().handler(
        { name: "sp1" },
        mockContext,
      )) as { success: boolean; savepoint: string; message: string };
      expect(result).toMatchObject({
        success: true,
        savepoint: "sp1",
      });
      expect(result.message).toContain("sp1");

      adapter.rollbackTransaction();
    });

    it("should accept underscored names", async () => {
      adapter.beginTransaction();

      const result = (await getSavepointTool().handler(
        { name: "my_savepoint_2" },
        mockContext,
      )) as { success: boolean; savepoint: string };
      expect(result.success).toBe(true);
      expect(result.savepoint).toBe("my_savepoint_2");

      adapter.rollbackTransaction();
    });

    it("should successfully accept previously invalid savepoint names", async () => {
      adapter.beginTransaction();
      const result = (await getSavepointTool().handler(
        { name: "123invalid" },
        mockContext,
      )) as { success: boolean; error?: string };
      expect(result.success).toBe(true);
      adapter.rollbackTransaction();
    });

    it("should accept names with special characters", async () => {
      adapter.beginTransaction();
      const result = (await getSavepointTool().handler(
        { name: "save-point" },
        mockContext,
      )) as { success: boolean; error?: string };
      expect(result.success).toBe(true);
      adapter.rollbackTransaction();
    });

    it("should accept savepoint, savepointName, and savepoint_name aliases", async () => {
      adapter.beginTransaction();

      const res1 = (await getSavepointTool().handler(
        { savepoint: "sp_alias_1" },
        mockContext,
      )) as { success: boolean; savepoint: string };
      expect(res1.success).toBe(true);
      expect(res1.savepoint).toBe("sp_alias_1");

      const res2 = (await getSavepointTool().handler(
        { savepointName: "sp_alias_2" },
        mockContext,
      )) as { success: boolean; savepoint: string };
      expect(res2.success).toBe(true);
      expect(res2.savepoint).toBe("sp_alias_2");

      const res3 = (await getSavepointTool().handler(
        { savepoint_name: "sp_alias_3" },
        mockContext,
      )) as { success: boolean; savepoint: string };
      expect(res3.success).toBe(true);
      expect(res3.savepoint).toBe("sp_alias_3");

      const api = createSqliteApi(tools);
      const tx = api.createSandboxBindings()["transactions"] as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;
      for (const [saveCall, relCall, expectedName] of [
        [
          () => tx["savepoint"]?.(new Map([["name", "sp_map"]])),
          () => tx["release"]?.(new Map([["savepoint", "sp_map"]])),
          "sp_map",
        ],
        [
          () => tx["savepoint"]?.(new Set(["sp_set"])),
          () => tx["release"]?.(new Set(["sp_set"])),
          "sp_set",
        ],
        [
          () => tx["savepoint"]?.(["sp_arr"]),
          () => tx["release"]?.(["sp_arr"]),
          "sp_arr",
        ],
        [
          () => tx["savepoint"]?.(["", "sp_arr_fallback"]),
          () => tx["release"]?.([null, "sp_arr_fallback"]),
          "sp_arr_fallback",
        ],
        [
          () => tx["savepoint"]?.({ name: ["sp_field_arr"] }),
          () => tx["release"]?.({ savepoint: new Set(["sp_field_arr"]) }),
          "sp_field_arr",
        ],
        [
          () => tx["savepoint"]?.({ name: { savepointName: "sp_nested" } }),
          () => tx["release"]?.({ name: { to: "sp_nested" } }),
          "sp_nested",
        ],
        [
          () => tx["savepoint"]?.(null, "sp_multi_null"),
          () => tx["release"]?.(undefined, "sp_multi_null"),
          "sp_multi_null",
        ],
        [
          () => tx["savepoint"]?.("", "sp_multi_blank"),
          () => tx["release"]?.('""', "sp_multi_blank"),
          "sp_multi_blank",
        ],
        [
          () => tx["savepoint"]?.({ name: "" }, "sp_obj_blank"),
          () => tx["release"]?.({ savepoint: "sp_obj_blank" }, { name: "" }),
          "sp_obj_blank",
        ],
        [
          () => tx["save"]?.({ name: "sp_alias_fn" }, null),
          () => tx["releaseSavepoint"]?.("", { target: "sp_alias_fn" }),
          "sp_alias_fn",
        ],
      ] as const) {
        const cRes = await saveCall();
        expect(cRes).toMatchObject({ success: true, savepoint: expectedName });
        const rRes = await relCall();
        expect(rRes).toMatchObject({ success: true, savepoint: expectedName });
      }

      adapter.rollbackTransaction();
    });

    it("should reject whitespace-only and empty-quoted savepoint names", async () => {
      adapter.beginTransaction();

      const wsResult = (await getSavepointTool().handler(
        { name: "   " },
        mockContext,
      )) as { success: boolean; code?: string };
      expect(wsResult.success).toBe(false);
      expect(wsResult.code).toBe("VALIDATION_ERROR");

      const emptyQuotedResult = (await getSavepointTool().handler(
        { name: '""' },
        mockContext,
      )) as { success: boolean; code?: string };
      expect(emptyQuotedResult.success).toBe(false);
      expect(emptyQuotedResult.code).toBe("VALIDATION_ERROR");

      adapter.rollbackTransaction();
    });
  });

  describe("sqlite_transaction_release", () => {
    const getSavepointTool = () =>
      tools.find((t) => t.name === "sqlite_transaction_savepoint")!;
    const getReleaseTool = () =>
      tools.find((t) => t.name === "sqlite_transaction_release")!;

    it("should release a savepoint", async () => {
      adapter.beginTransaction();
      await getSavepointTool().handler({ name: "sp_release" }, mockContext);

      const result = await getReleaseTool().handler(
        { name: "sp_release" },
        mockContext,
      );
      expect(result).toMatchObject({
        success: true,
        savepoint: "sp_release",
      });

      adapter.commitTransaction();
    });

    it("should unquote outer quotes and support savepointName alias on release", async () => {
      const clearSpy = vi.spyOn(adapter, "clearSchemaCache");
      adapter.beginTransaction();
      await getSavepointTool().handler(
        { name: '"sp_outer_quoted"' },
        mockContext,
      );

      const result = (await getReleaseTool().handler(
        { savepointName: "sp_outer_quoted" },
        mockContext,
      )) as { success: boolean; savepoint: string };
      expect(result.success).toBe(true);
      expect(result.savepoint).toBe("sp_outer_quoted");
      expect(clearSpy).toHaveBeenCalled();

      adapter.commitTransaction();
    });

    it("should fail gracefully for non-existent savepoints instead of failing validation", async () => {
      const result = (await getReleaseTool().handler(
        { name: "bad name" },
        mockContext,
      )) as { success: boolean; code?: string };
      expect(result.success).toBe(false);
      expect(result.code).toBe("SAVEPOINT_NOT_FOUND");
    });
  });

  describe("sqlite_transaction_rollback_to", () => {
    const getSavepointTool = () =>
      tools.find((t) => t.name === "sqlite_transaction_savepoint")!;
    const getRollbackToTool = () =>
      tools.find((t) => t.name === "sqlite_transaction_rollback_to")!;

    it("should rollback to a savepoint", async () => {
      adapter.beginTransaction();
      await adapter.executeWriteQuery(
        "INSERT INTO test_txn (value) VALUES ('before')",
      );
      await getSavepointTool().handler({ name: "sp_rollback" }, mockContext);
      await adapter.executeWriteQuery(
        "INSERT INTO test_txn (value) VALUES ('after')",
      );

      const result = await getRollbackToTool().handler(
        { name: "sp_rollback" },
        mockContext,
      );
      expect(result).toMatchObject({
        success: true,
        savepoint: "sp_rollback",
      });

      // Only 'before' should remain
      const check = await adapter.executeReadQuery("SELECT * FROM test_txn");
      expect(check.rows).toHaveLength(1);
      expect(check.rows?.[0]?.value).toBe("before");

      adapter.rollbackTransaction();
    });

    it("should fail gracefully for non-existent savepoints instead of failing validation", async () => {
      const result = (await getRollbackToTool().handler(
        { name: "DROP TABLE" },
        mockContext,
      )) as { success: boolean; code?: string };
      expect(result.success).toBe(false);
      expect(result.code).toBe("SAVEPOINT_NOT_FOUND");
    });

    it("should accept target and to aliases and fallback when name is whitespace", async () => {
      adapter.beginTransaction();
      await getSavepointTool().handler({ name: "sp_target" }, mockContext);

      const res1 = (await getRollbackToTool().handler(
        { target: "sp_target" },
        mockContext,
      )) as { success: boolean; savepoint: string };
      expect(res1.success).toBe(true);
      expect(res1.savepoint).toBe("sp_target");

      const res2 = (await getRollbackToTool().handler(
        { to: '"sp_target"' },
        mockContext,
      )) as { success: boolean; savepoint: string };
      expect(res2.success).toBe(true);
      expect(res2.savepoint).toBe("sp_target");

      const res3 = await getRollbackToTool().handler(
        { name: "   ", savepoint: "sp_target" },
        mockContext,
      );
      expect(res3).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
      });

      const res4 = await getRollbackToTool().handler(
        { name: '""', savepoint: "sp_target" },
        mockContext,
      );
      expect(res4).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
      });

      const api = createSqliteApi(tools);
      const tx = api.createSandboxBindings()["transactions"] as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;
      for (const call of [
        () => tx["rollbackTo"]?.({ name: "   ", savepoint: "sp_target" }),
        () => tx["rollbackTo"]?.({ name: '""', savepoint: "sp_target" }),
        () => tx["rollbackTo"]?.(new Map([["to", "sp_target"]])),
        () => tx["rollbackTo"]?.(new Set(["sp_target"])),
        () => tx["rollbackTo"]?.(["sp_target"]),
        () => tx["rollbackTo"]?.([null, "sp_target"]),
        () => tx["rollbackTo"]?.(["", "sp_target"]),
        () => tx["rollbackTo"]?.({ to: ["sp_target"] }),
        () => tx["rollbackTo"]?.({ target: new Set(["sp_target"]) }),
        () => tx["rollbackTo"]?.(null, "sp_target"),
        () => tx["rollbackTo"]?.("", { to: "sp_target" }),
        () => tx["rollbackToSavepoint"]?.({ name: "" }, "sp_target"),
      ]) {
        const rbRes = await call();
        expect(rbRes).toMatchObject({ success: true, savepoint: "sp_target" });
      }

      adapter.rollbackTransaction();
    });

    it("should reject invalid transaction mode inside beginTransaction allowlist (L7)", async () => {
      const { beginTransaction } = await import(
        "../../../../src/adapters/sqlite-native/transaction-methods.js"
      );
      const db = adapter.getDatabase();
      if (db === null) throw new Error("Expected connected native db");
      expect(() => beginTransaction(db, "IMMEDIATE; DROP TABLE test_txn")).toThrow(
        /Invalid transaction mode/i,
      );
    });
  });
});

