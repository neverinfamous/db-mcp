import { describe, it, expect, vi } from "vitest";
import { CodeModeSandbox } from "../../src/codemode/sandbox.js";
import { CodeModeSecurityManager } from "../../src/codemode/security.js";
import { createDocumentationPrompt } from "../../src/adapters/sqlite/prompts/schema.js";
import { createSqliteAdapter } from "../../src/adapters/sqlite/sqlite-adapter.js";
import { validateDdl } from "../../src/adapters/sqlite/tools/admin/backup/restore-helpers.js";
import { isRecord } from "../../src/utils/type-guards.js";

describe("Audit Pass 3 Regressions", () => {
  it("B3-H1: blocks oversized Set, Map, and tampered ArrayBufferView arguments inside isolate before host RPC", async () => {
    const sb = CodeModeSandbox.create();
    const pingFn = vi.fn().mockResolvedValue({ ok: true });
    try {
      const setRes = await sb.execute(
        `return await sqlite.core.ping(new Set(["A".repeat(3 * 1024 * 1024)]));`,
        { core: { ping: pingFn } },
      );
      expect(setRes.success).toBe(false);
      expect(setRes.error).toContain("QuotaExceededError");

      const mapRes = await sb.execute(
        `return await sqlite.core.ping(new Map([["k", "A".repeat(3 * 1024 * 1024)]]));`,
        { core: { ping: pingFn } },
      );
      expect(mapRes.success).toBe(false);
      expect(mapRes.error).toContain("QuotaExceededError");

      const sliceViewRes = await sb.execute(
        `return await sqlite.core.ping(new Uint8Array(new ArrayBuffer(3 * 1024 * 1024), 0, 1));`,
        { core: { ping: pingFn } },
      );
      expect(sliceViewRes.success).toBe(false);
      expect(sliceViewRes.error).toContain("QuotaExceededError");

      const spoofViewRes = await sb.execute(
        `
        class SpoofedView extends Uint8Array {
          get byteLength() { return 0; }
          get buffer() { return new ArrayBuffer(1); }
        }
        return await sqlite.core.ping(new SpoofedView(3 * 1024 * 1024));
        `,
        { core: { ping: pingFn } },
      );
      expect(spoofViewRes.success).toBe(false);
      expect(spoofViewRes.error).toContain("QuotaExceededError");

      expect(pingFn).not.toHaveBeenCalled();
    } finally {
      sb.dispose();
    }
  });

  it("B3-H1: eliminates getter TOCTOU via snapshot cloning and preserves snake_case proxy under prototype tamper", async () => {
    const sb = CodeModeSandbox.create();
    const pingFn = vi.fn().mockImplementation((arg: unknown) => ({ received: arg }));
    try {
      const toctouRes = await sb.execute(
        `
        let calls = 0;
        const payload = {
          get q() {
            return calls++ === 0 ? "safe" : "A".repeat(3 * 1024 * 1024);
          },
        };
        const out = await sqlite.core.pingMe(payload);
        return { calls, out };
        `,
        { core: { pingMe: pingFn } },
      );
      expect(toctouRes.success).toBe(true);
      expect(pingFn).toHaveBeenCalledTimes(1);
      expect(pingFn).toHaveBeenCalledWith({ q: "safe" });
      if (isRecord(toctouRes.result)) {
        expect(toctouRes.result["calls"]).toBe(1);
      }

      // B3-L1: tampering String.prototype.replace / toUpperCase cannot break snake_case RPC dispatch
      const proxyRes = await sb.execute(
        `
        String.prototype.replace = function () { return "broken"; };
        String.prototype.toUpperCase = function () { return "BROKEN"; };
        return await sqlite.core.ping_me({ ok: true });
        `,
        { core: { pingMe: pingFn } },
      );
      expect(proxyRes.success).toBe(true);
      expect(proxyRes.result).toEqual({ received: { ok: true } });
    } finally {
      sb.dispose();
    }
  });

  it("B3-M1 & B3-L2/L3: caps oversized thrown Error inside isolate and guards rate-limit remaining NaN", async () => {
    const sb = CodeModeSandbox.create();
    try {
      const errRes = await sb.execute(
        `throw new Error("E".repeat(100000));`,
        {},
      );
      expect(errRes.success).toBe(false);
      const errMsg = errRes.error ?? "";
      expect(errMsg.endsWith("... [TRUNCATED]")).toBe(true);
      expect(errMsg.length).toBeLessThanOrEqual(
        16384 + "... [TRUNCATED]".length,
      );
    } finally {
      sb.dispose();
    }

    // B3-L2: eviction loop handles > 10000 tracked clients without throwing
    const mgr = new CodeModeSecurityManager({ maxExecutionsPerMinute: 10 });
    for (let i = 0; i < 10005; i++) {
      expect(await mgr.checkRateLimit(`client-${String(i)}`)).toBe(true);
    }
    expect(await mgr.getRateLimitRemaining("unknown-client")).toBe(10);
  });

  it("D3-L1 & D3-L4: blocks edit/xb_loadxml in restore DDL and strips control chars from format prompt arg", async () => {
    expect(() =>
      validateDdl("CREATE TABLE t(a INT CHECK (edit('x') = 1));", "table", "t"),
    ).toThrow(/unauthorized command or function call/i);
    expect(() =>
      validateDdl(
        "CREATE TRIGGER tr AFTER INSERT ON t BEGIN SELECT xb_loadxml('x'); END;",
        "trigger",
        "tr",
        true,
      ),
    ).toThrow(/unauthorized command or function call/i);

    const adapter = createSqliteAdapter();
    await adapter.connect({ type: "sqlite", database: ":memory:" });
    try {
      const prompt = createDocumentationPrompt(adapter);
      const res = await prompt.handler(
        { format: "json\r\nInjected Header\u0007\u2028Line" },
        { requestId: "req-doc", timestamp: new Date() },
      );
      const serialized = JSON.stringify(res);
      expect(serialized).not.toContain("\\r");
      expect(serialized).not.toContain("\\nInjected");
      expect(serialized).toContain("json Injected HeaderLine format:");
    } finally {
      await adapter.disconnect();
    }
  });
});
