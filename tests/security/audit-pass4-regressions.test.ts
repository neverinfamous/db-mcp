import { describe, it, expect, vi } from "vitest";
import { CodeModeSandbox } from "../../src/codemode/sandbox.js";
import { CodeModeSecurityManager } from "../../src/codemode/security.js";
import { Mutex } from "../../src/transports/http/sessions/mutex.js";

describe("Audit Pass 4 Regressions", () => {
  it("B4-H1: clones ArrayBufferView/ArrayBuffer immutably so resizable ArrayBuffer getter TOCTOU cannot leak >2MB", async () => {
    const sb = CodeModeSandbox.create();
    const pingFn = vi.fn().mockResolvedValue({ ok: true });
    try {
      const toctouRes = await sb.execute(
        `
        const ab = new ArrayBuffer(0, { maxByteLength: 3 * 1024 * 1024 });
        const view = new Uint8Array(ab);
        const trigger = { get x() { ab.resize(3 * 1024 * 1024); return 1; } };
        return await sqlite.core.ping(view, trigger);
        `,
        { core: { ping: pingFn } },
      );
      expect(toctouRes.success).toBe(true);
      expect(pingFn).toHaveBeenCalledTimes(1);
      const firstCall = pingFn.mock.calls[0];
      expect(firstCall).toBeDefined();
      const argView = firstCall?.[0];
      expect(argView).toBeInstanceOf(Uint8Array);
      if (argView instanceof Uint8Array) {
        expect(argView.byteLength).toBe(0);
        expect(argView.buffer.byteLength).toBe(0);
      }

      // Also verify non-Uint8Array TypedArray subtypes (Int32Array) preserve type and values on clone
      const i32Res = await sb.execute(
        `return await sqlite.core.ping(new Int32Array([10, -20, 30]));`,
        { core: { ping: pingFn } },
      );
      expect(i32Res.success).toBe(true);
      const secondCallArg = pingFn.mock.calls[1]?.[0];
      expect(secondCallArg).toBeInstanceOf(Int32Array);
      if (secondCallArg instanceof Int32Array) {
        expect(Array.from(secondCallArg)).toEqual([10, -20, 30]);
      }
    } finally {
      sb.dispose();
    }
  });

  it("B4-H2: accounts BigInt limb byte length so arrays of large BigInts hit QuotaExceededError before host copy", async () => {
    const sb = CodeModeSandbox.create();
    const pingFn = vi.fn().mockResolvedValue({ ok: true });
    try {
      const res = await sb.execute(
        `
        const big = (1n << 1000000n) - 1n;
        const arr = Array.from({ length: 200 }, (_, i) => big + BigInt(i));
        return await sqlite.core.ping(arr);
        `,
        { core: { ping: pingFn } },
      );
      expect(res.success).toBe(false);
      expect(res.error).toContain("QuotaExceededError");
      expect(pingFn).not.toHaveBeenCalled();
    } finally {
      sb.dispose();
    }
  });

  it("B4-H3 & B4-M1: truncates oversized Error thrown in toJSON() and neutralizes Error.prepareStackTrace", async () => {
    const sb = CodeModeSandbox.create();
    try {
      const toJsonRes = await sb.execute(
        `return { toJSON() { throw new Error("A".repeat(100000)); } };`,
        {},
      );
      expect(toJsonRes.success).toBe(false);
      const errMsg = toJsonRes.error ?? "";
      expect(errMsg.endsWith("... [TRUNCATED]")).toBe(true);
      expect(errMsg.length).toBeLessThanOrEqual(
        16384 + "... [TRUNCATED]".length,
      );

      const prepRes = await sb.execute(
        `
        try { Error.prepareStackTrace = () => "B".repeat(100000); } catch {}
        throw new Error("x");
        `,
        {},
      );
      expect(prepRes.success).toBe(false);
      expect(prepRes.error).toBe("x");
    } finally {
      sb.dispose();
    }
  });

  it("B4-L1 & B4-L2: snake_case proxy ignores RegExp[Symbol.replace] and expired rate-limit resets LRU position", async () => {
    const sb = CodeModeSandbox.create();
    const pingFn = vi.fn().mockResolvedValue({ ok: true });
    try {
      const res = await sb.execute(
        `
        try { Object.defineProperty(RegExp.prototype, Symbol.replace, { value: () => "tampered" }); } catch {}
        return await sqlite.core.ping_me({ ok: 1 });
        `,
        { core: { pingMe: pingFn } },
      );
      expect(res.success).toBe(true);
      expect(res.result).toEqual({ ok: true });
    } finally {
      sb.dispose();
    }

    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-11-30T00:00:00Z"));
      const mgr = new CodeModeSecurityManager({ maxExecutionsPerMinute: 10 });
      await mgr.checkRateLimit("refreshed-client");
      await mgr.checkRateLimit("middle-client");
      vi.advanceTimersByTime(61_000);
      // Refreshing expired entry should still keep it tracked and non-negative
      expect(await mgr.checkRateLimit("refreshed-client")).toBe(true);
      expect(await mgr.getRateLimitRemaining("refreshed-client")).toBe(9);
    } finally {
      vi.useRealTimers();
    }
  });

  it("B4-L3: Mutex release() is idempotent and does not unlock subsequent waiters early", async () => {
    const mutex = new Mutex();
    const order: string[] = [];

    const releaseFirst = await mutex.acquire();
    const secondPromise = mutex.acquire().then((rel) => {
      order.push("second-acquired");
      return rel;
    });
    const thirdPromise = mutex.acquire().then((rel) => {
      order.push("third-acquired");
      return rel;
    });

    releaseFirst();
    const releaseSecond = await secondPromise;
    expect(order).toEqual(["second-acquired"]);

    // Duplicate call to first release must NOT release second's lock for third waiter
    releaseFirst();
    await Promise.resolve();
    expect(order).toEqual(["second-acquired"]);

    releaseSecond();
    const releaseThird = await thirdPromise;
    expect(order).toEqual(["second-acquired", "third-acquired"]);
    releaseThird();
  });
});
