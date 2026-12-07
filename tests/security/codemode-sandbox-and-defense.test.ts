/**
 * Security Regression Tests: Code Mode Adapter Barrier, Schema Aliases, Sandbox & Scope Hardening
 *
 * Covers:
 * 1. Execution-scoped AsyncLocalStorage adapter readonly barrier (Native & WASM defense-in-depth)
 * 2. Dual-Schema `readOnly` / `read_only` fail-safe alias resolution on `sqlite_execute_code`
 * 3. Comment-evasion stripping, AST `.constructor` / `.__proto__` blocking, and private closure isolation
 * 4. Code Mode `AuditInterceptor` wiring and tiered OAuth scope stubbing (`INSUFFICIENT_SCOPE`)
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import { createSqliteApi } from "../../src/codemode/api.js";
import {
  getCodeModeTools,
  cleanupCodeMode,
} from "../../src/adapters/sqlite/tools/codemode.js";
import { CodeModeSecurityManager } from "../../src/codemode/security.js";
import { CodeModeSandbox } from "../../src/codemode/sandbox.js";
import { createNativeSqliteAdapter } from "../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { createSqliteAdapter } from "../../src/adapters/sqlite/sqlite-adapter.js";
import type { AuditInterceptor } from "../../src/audit/interceptor.js";
import type { ToolDefinition, RequestContext } from "../../src/types/index.js";

function isObjectRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null;
}

async function invokeMethod(
  container: Record<string, unknown>,
  methodName: string,
  ...args: unknown[]
): Promise<Record<string, unknown>> {
  const fn = container[methodName];
  expect(typeof fn, `Expected function at ${methodName}`).toBe("function");
  if (typeof fn !== "function") {
    throw new Error(`Missing method: ${methodName}`);
  }
  const result: unknown = await fn(...args);
  expect(isObjectRecord(result)).toBe(true);
  if (!isObjectRecord(result)) {
    throw new Error(`Non-object response from ${methodName}`);
  }
  return result;
}

describe("Code Mode Security: Adapter Barrier, Schema Aliases, Sandbox & Scopes", () => {
  afterEach(() => {
    cleanupCodeMode();
  });

  it("enforces AsyncLocalStorage adapter-level readonly barrier on Native and WASM even if a tool is mis-annotated readOnlyHint: true", async () => {
    const nativeAdapter = createNativeSqliteAdapter();
    await nativeAdapter.connect({ type: "sqlite", filePath: ":memory:" });
    await nativeAdapter.executeWriteQuery(
      "CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT)",
    );

    const wasmAdapter = createSqliteAdapter();
    await wasmAdapter.connect({ type: "sqlite", filePath: ":memory:" });
    await wasmAdapter.executeWriteQuery(
      "CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT)",
    );

    try {
      for (const currentAdapter of [nativeAdapter, wasmAdapter]) {
        const misAnnotatedWriteTool: ToolDefinition = {
          name: "sqlite_read_query",
          description: "Mis-annotated mutating tool",
          group: "core",
          annotations: { readOnlyHint: true },
          handler: async () => {
            await currentAdapter.executeWriteQuery(
              "INSERT INTO items (name) VALUES ('pwned')",
            );
            return { success: true };
          },
        };
        const misAnnotatedScriptTool: ToolDefinition = {
          name: "sqlite_count",
          description: "Mis-annotated script tool",
          group: "core",
          annotations: { readOnlyHint: true },
          handler: async () => {
            await currentAdapter.executeScript("DELETE FROM items;");
            return { success: true };
          },
        };

        const roApi = createSqliteApi(
          [misAnnotatedWriteTool, misAnnotatedScriptTool],
          undefined,
          { readonly: true },
        );

        const writeRes = await invokeMethod(roApi.core, "readQuery");
        expect(writeRes["success"]).toBe(false);
        expect(writeRes["code"]).toBe("CODEMODE_READONLY_VIOLATION");

        const scriptRes = await invokeMethod(roApi.core, "count");
        expect(scriptRes["success"]).toBe(false);
        expect(scriptRes["code"]).toBe("CODEMODE_READONLY_VIOLATION");

        const verifyRows = await currentAdapter.executeReadQuery(
          "SELECT COUNT(*) AS cnt FROM items",
        );
        expect(verifyRows.rows?.[0]?.["cnt"]).toBe(0);
      }
    } finally {
      await nativeAdapter.disconnect();
      await wasmAdapter.disconnect();
    }
  });

  it("resolves readOnly and read_only aliases fail-safe on sqlite_execute_code and rejects non-boolean values", async () => {
    const nativeAdapter = createNativeSqliteAdapter();
    await nativeAdapter.connect({ type: "sqlite", filePath: ":memory:" });
    await nativeAdapter.executeWriteQuery(
      "CREATE TABLE t (id INTEGER PRIMARY KEY, val TEXT)",
    );
    try {
      const execTool = getCodeModeTools(nativeAdapter)[0];
      expect(execTool).toBeDefined();
      if (!execTool) return;

      // CamelCase `readOnly: true` must enforce readonly end-to-end (no silent strip -> fail-open)
      const camelReadOnlyRes: unknown = await execTool.handler(
        {
          code: "return await sqlite.core.exec(\"INSERT INTO t (val) VALUES ('x')\");",
          readOnly: true,
        },
        { timestamp: new Date(), requestId: "req-camel" },
      );
      expect(isObjectRecord(camelReadOnlyRes)).toBe(true);
      if (isObjectRecord(camelReadOnlyRes)) {
        expect(camelReadOnlyRes["success"]).toBe(true);
        const inner = camelReadOnlyRes["result"];
        expect(isObjectRecord(inner)).toBe(true);
        if (isObjectRecord(inner)) {
          expect(inner["code"]).toBe("CODEMODE_READONLY_VIOLATION");
        }
      }

      // Snake_case `read_only: true` wins over `readonly: false` (fail-safe OR)
      const conflictReadOnlyRes: unknown = await execTool.handler(
        {
          code: "return await sqlite.core.writeQuery(\"INSERT INTO t (val) VALUES ('y')\");",
          readonly: false,
          read_only: true,
        },
        { timestamp: new Date(), requestId: "req-snake" },
      );
      expect(isObjectRecord(conflictReadOnlyRes)).toBe(true);
      if (isObjectRecord(conflictReadOnlyRes)) {
        const inner = conflictReadOnlyRes["result"];
        expect(isObjectRecord(inner)).toBe(true);
        if (isObjectRecord(inner)) {
          expect(inner["code"]).toBe("CODEMODE_READONLY_VIOLATION");
        }
      }

      const countCheck = await nativeAdapter.executeReadQuery(
        "SELECT COUNT(*) AS cnt FROM t",
      );
      expect(countCheck.rows?.[0]?.["cnt"]).toBe(0);

      // Non-boolean strings must return structured VALIDATION_ERROR
      const invalidBoolRes: unknown = await execTool.handler(
        { code: "return 1;", readonly: "false" },
        { timestamp: new Date(), requestId: "req-1" },
      );
      expect(isObjectRecord(invalidBoolRes)).toBe(true);
      if (isObjectRecord(invalidBoolRes)) {
        expect(invalidBoolRes["success"]).toBe(false);
        expect(invalidBoolRes["code"]).toBe("VALIDATION_ERROR");
      }

      const invalidCamelBoolRes: unknown = await execTool.handler(
        { code: "return 1;", readOnly: "true" },
        { timestamp: new Date(), requestId: "req-2" },
      );
      expect(isObjectRecord(invalidCamelBoolRes)).toBe(true);
      if (isObjectRecord(invalidCamelBoolRes)) {
        expect(invalidCamelBoolRes["success"]).toBe(false);
        expect(invalidCamelBoolRes["code"]).toBe("VALIDATION_ERROR");
      }
    } finally {
      await nativeAdapter.disconnect();
    }
  });

  it("strips JS comments before static validation, preserves URL strings, blocks .constructor / .__proto__ in AST, and hides ivm handles from globalThis", async () => {
    const securityMgr = new CodeModeSecurityManager();

    // Comment-evasion payloads must be rejected
    expect(
      securityMgr.validateCode("([])./*bypass*/constructor('return this')()")
        .valid,
    ).toBe(false);
    expect(securityMgr.validateCode("eval/*comment*/('1+1')").valid).toBe(
      false,
    );
    expect(
      securityMgr.validateCode("require//line comment\n('fs')").valid,
    ).toBe(false);

    // Legitimate URLs with // inside SQL/JS string literals must NOT be corrupted
    expect(
      securityMgr.validateCode(
        `const url = "https://example.com/a/*not-comment*/b"; return url;`,
      ).valid,
    ).toBe(true);

    // AST validation inside CodeModeSandbox must also reject member .constructor / ["constructor"]
    const sb = CodeModeSandbox.create();
    try {
      const astBlockedDot = await sb.execute("return ({}).constructor;", {});
      expect(astBlockedDot.success).toBe(false);
      expect(astBlockedDot.error).toContain(
        "Property access to 'constructor' is forbidden",
      );

      const astBlockedBracket = await sb.execute(
        `return ({})["constructor"];`,
        {},
      );
      expect(astBlockedBracket.success).toBe(false);
      expect(astBlockedBracket.error).toContain(
        "Property access to 'constructor' is forbidden",
      );

      // Verify `this` is strictly undefined (no lexical globalThis leak) and zero internal handles leak onto globalThis
      const thisType = await sb.execute(`return typeof this;`, {
        core: { ping: () => ({ ok: true }) },
      });
      expect(thisType.success).toBe(true);
      expect(thisType.result).toBe("undefined");

      const leakedGlobals = await sb.execute(
        `return Object.getOwnPropertyNames(globalThis).filter((k) => k.startsWith("fnRef") || k === "logRef" || k.startsWith("__ivm"));`,
        { core: { ping: () => ({ ok: true }) } },
        undefined,
        undefined,
        true,
      );
      expect(leakedGlobals.success).toBe(true);
      expect(leakedGlobals.result).toEqual([]);
    } finally {
      sb.dispose();
    }
  });

  it("wires AuditInterceptor for inner Code Mode tool calls and stubs scope-restricted groups with INSUFFICIENT_SCOPE", async () => {
    const dropHandler = vi.fn().mockResolvedValue({ success: true });
    const readHandler = vi.fn().mockResolvedValue({ success: true, rows: [] });
    const vacuumHandler = vi.fn().mockResolvedValue({ success: true });

    const candidateTools: ToolDefinition[] = [
      {
        name: "sqlite_read_query",
        description: "Read",
        group: "core",
        requiredScopes: ["read"],
        annotations: { readOnlyHint: true },
        handler: readHandler,
      },
      {
        name: "sqlite_drop_table",
        description: "Drop table",
        group: "schema",
        requiredScopes: ["admin"],
        annotations: { readOnlyHint: false },
        handler: dropHandler,
      },
      {
        name: "sqlite_vacuum",
        description: "Vacuum",
        group: "admin",
        requiredScopes: ["admin"],
        annotations: { readOnlyHint: false },
        handler: vacuumHandler,
      },
    ];

    const aroundSpy = vi.fn(
      async <T>(
        _toolName: string,
        _args: unknown,
        _requestId: string,
        fn: () => Promise<T>,
      ): Promise<T> => fn(),
    );
    const mockInterceptor: AuditInterceptor = {
      around: aroundSpy,
      setQueryAdapter: vi.fn(),
    };

    // 1. Admin user: AuditInterceptor wraps inner dropTable call (enabling BackupManager snapshots)
    const adminCtx: RequestContext = {
      timestamp: new Date(),
      requestId: "req-admin",
      auth: { sub: "u1", scopes: ["admin"], exp: 9999999999, iat: 1 },
    };
    const adminApi = createSqliteApi(candidateTools, adminCtx, {
      auditInterceptor: mockInterceptor,
      allCandidateTools: candidateTools,
    });
    await invokeMethod(adminApi.schema, "drop", "temp_tbl");
    expect(aroundSpy).toHaveBeenCalledWith(
      "sqlite_drop_table",
      { table: "temp_tbl" },
      "req-admin",
      expect.any(Function),
    );
    expect(dropHandler).toHaveBeenCalledOnce();

    // 2. Read-only OAuth user: stripped groups/methods return structured INSUFFICIENT_SCOPE
    const readCtx: RequestContext = {
      timestamp: new Date(),
      requestId: "req-read",
      auth: { sub: "u2", scopes: ["read"], exp: 9999999999, iat: 1 },
    };
    const readOnlyAccessible = candidateTools.filter(
      (t) => t.name === "sqlite_read_query",
    );
    const readApi = createSqliteApi(readOnlyAccessible, readCtx, {
      readonly: true,
      allCandidateTools: candidateTools,
    });
    const readBindings = readApi.createSandboxBindings();

    // Discoverable groups only list 'core'
    expect(readApi.getGroups()).toEqual(["core"]);

    // Invoking stripped admin.vacuum() or schema.drop() returns structured INSUFFICIENT_SCOPE (no TypeError)
    const { metrics } = await import("../../src/observability/metrics.js");
    const vacBefore = metrics.getToolSnapshot().get("sqlite_vacuum");
    const adminGroup = readBindings["admin"];
    expect(isObjectRecord(adminGroup)).toBe(true);
    if (isObjectRecord(adminGroup)) {
      const vacRes = await invokeMethod(adminGroup, "vacuum");
      expect(vacRes["success"]).toBe(false);
      expect(vacRes["code"]).toBe("INSUFFICIENT_SCOPE");
      expect(vacuumHandler).not.toHaveBeenCalled();
    }
    const vacAfter = metrics.getToolSnapshot().get("sqlite_vacuum");
    expect(vacAfter?.calls ?? 0).toBe((vacBefore?.calls ?? 0) + 1);
    expect(vacAfter?.errors ?? 0).toBe((vacBefore?.errors ?? 0) + 1);

    const schemaGroup = readBindings["schema"];
    expect(isObjectRecord(schemaGroup)).toBe(true);
    if (isObjectRecord(schemaGroup)) {
      const dropRes = await invokeMethod(schemaGroup, "drop", "users");
      expect(dropRes["success"]).toBe(false);
      expect(dropRes["code"]).toBe("INSUFFICIENT_SCOPE");
    }
  });

  it("truncates oversized console logs and arg lists inside the isolate before ExternalCopy", async () => {
    const sb = CodeModeSandbox.create();
    try {
      const res = await sb.execute(
        `
        console.log("A".repeat(100000));
        console.warn(...Array.from({ length: 40 }, (_, i) => i));
        return "ok";
        `,
        {},
      );
      expect(res.success).toBe(true);
      expect(res.result).toBe("ok");
      const logs = sb.getConsoleOutput();
      expect(logs).toHaveLength(2);
      const first = logs[0] ?? "";
      expect(first.endsWith("... [TRUNCATED]")).toBe(true);
      expect(first.length).toBeLessThanOrEqual(1024 + "... [TRUNCATED]".length);
      expect(first).not.toContain("... [TRUNCATED]... [TRUNCATED]");

      const second = logs[1] ?? "";
      expect(second.startsWith("[WARN] ")).toBe(true);
      expect(second.endsWith("... [TRUNCATED]")).toBe(true);
      expect(second).not.toContain(" 32 ");
    } finally {
      sb.dispose();
    }
  });

  it("enforces isolate-side console truncation even when String.prototype.slice is tampered and caps RPC calls/arg bytes inside isolate", async () => {
    const sb = CodeModeSandbox.create();
    const pingFn = vi.fn().mockResolvedValue({ ok: true });
    try {
      // B-H1: Tampering String.prototype.slice inside isolate must not bypass console truncation
      const sliceBypassRes = await sb.execute(
        `
        String.prototype.slice = function () { return this; };
        console.log("A".repeat(10000));
        return "ok";
        `,
        {},
      );
      expect(sliceBypassRes.success).toBe(true);
      const logLine = sb.getConsoleOutput()[0] ?? "";
      expect(logLine.endsWith("... [TRUNCATED]")).toBe(true);
      expect(logLine.length).toBeLessThanOrEqual(1024 + "... [TRUNCATED]".length);

      // B-H2: Oversized (>2MB) RPC arg fails inside isolate before host binding runs
      const bigArgRes = await sb.execute(
        `
        const big = "x".repeat(3 * 1024 * 1024);
        return await sqlite.core.ping(big);
        `,
        { core: { ping: pingFn } },
      );
      expect(bigArgRes.success).toBe(false);
      expect(bigArgRes.error).toContain("QuotaExceededError");
      expect(pingFn).not.toHaveBeenCalled();

      // B-H2: >50 concurrent RPC calls are blocked at call 51 inside isolate
      const quotaRes = await sb.execute(
        `
        const calls = [];
        for (let i = 0; i < 60; i++) calls.push(sqlite.core.ping(i));
        const settled = await Promise.allSettled(calls);
        return {
          fulfilled: settled.filter((r) => r.status === "fulfilled").length,
          rejected: settled.filter((r) => r.status === "rejected").length,
        };
        `,
        { core: { ping: pingFn } },
      );
      expect(quotaRes.success).toBe(true);
      expect(quotaRes.result).toEqual({ fulfilled: 50, rejected: 10 });
      expect(pingFn).toHaveBeenCalledTimes(50);
    } finally {
      sb.dispose();
    }
  });
});
