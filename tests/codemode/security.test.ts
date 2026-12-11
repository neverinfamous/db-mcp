/**
 * CodeModeSecurityManager Unit Tests
 *
 * Tests code validation, rate limiting, result sanitization, and audit logging.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { CodeModeSecurityManager } from "../../src/codemode/security.js";
import { logger } from "../../src/utils/logger/index.js";

describe("CodeModeSecurityManager", () => {
  let security: CodeModeSecurityManager;

  beforeEach(() => {
    security = new CodeModeSecurityManager();
  });

  afterEach(async () => {
    await security.close();
  });

  // ===========================================================================
  // validateCode
  // ===========================================================================

  describe("validateCode", () => {
    it("should accept valid code", () => {
      const result = security.validateCode("return 42;");
      expect(result.valid).toBe(true);
      expect(result.errors).toHaveLength(0);
    });

    it("should reject empty string", () => {
      const result = security.validateCode("");
      expect(result.valid).toBe(false);
      expect(result.errors).toContain("Code must be a non-empty string");
    });

    it("should reject non-string input", () => {
      const result = security.validateCode(null as unknown as string);
      expect(result.valid).toBe(false);
      expect(result.errors).toContain("Code must be a non-empty string");
    });

    it("should reject code exceeding max length", () => {
      const longCode = "x".repeat(60 * 1024); // > 50KB default
      const result = security.validateCode(longCode);
      expect(result.valid).toBe(false);
      expect(result.errors[0]).toContain("exceeds maximum length");
    });

    it("should respect custom max code length", () => {
      const customSecurity = new CodeModeSecurityManager({
        maxCodeLength: 10,
      });
      const result = customSecurity.validateCode("x".repeat(11));
      expect(result.valid).toBe(false);
    });

    it("should block require()", () => {
      const result = security.validateCode('const fs = require("fs");');
      expect(result.valid).toBe(false);
      console.log('ERRORS:', result.errors);
      expect(result.errors.some((e) => e.includes("Blocked pattern"))).toBe(
        true,
      );
    });

    it("should block dynamic import()", () => {
      const result = security.validateCode('await import("fs");');
      expect(result.valid).toBe(false);
    });

    it("should allow property-qualified .import() method calls", () => {
      const result = security.validateCode(
        'await sqlite.geo.import({ tableName: "places", format: "wkt", data: "POINT(0 0)" });',
      );
      expect(result.valid).toBe(true);
    });

    it("should block process access", () => {
      const result = security.validateCode("process.exit(1);");
      expect(result.valid).toBe(false);
    });

    it("should block eval()", () => {
      const result = security.validateCode('eval("dangerous");');
      expect(result.valid).toBe(false);
    });

    it("should block Function constructor", () => {
      const result = security.validateCode('new Function("return this")();');
      expect(result.valid).toBe(false);
    });

    it("should block __proto__", () => {
      const result = security.validateCode("obj.__proto__ = {};");
      expect(result.valid).toBe(false);
    });

    it("should block constructor.constructor chaining", () => {
      const result = security.validateCode(
        "({}).constructor.constructor('return this')()",
      );
      expect(result.valid).toBe(false);
    });

    it("should block tagged-template constructor execution without parentheses", () => {
      const result = security.validateCode("obj.constructor`return 1`;");
      expect(result.valid).toBe(false);
    });

    it("should block child_process", () => {
      const result = security.validateCode("child_process.exec('ls');");
      expect(result.valid).toBe(false);
    });

    it("should block fs access", () => {
      const result = security.validateCode("fs.readFileSync('/etc/passwd');");
      expect(result.valid).toBe(false);
    });

    it("evaluates bracket/constructor/template blocked patterns in bounded linear time (no ReDoS)", () => {
      const payloads = [
        "const x = " + "[constructor".repeat(600) + ";",
        "const y = obj" + "[a+".repeat(600) + ";",
        "const z = " + "[`prefix${x}".repeat(600) + ";",
        "const w = [" + "+".repeat(10000) + ";",
        "const u = [`" + "${".repeat(5000) + ";",
      ];
      const start = performance.now();
      for (const p of payloads) {
        const res = security.validateCode(p);
        expect(typeof res.valid).toBe("boolean");
      }
      expect(performance.now() - start).toBeLessThan(1000);
    });

    it("does not allow RegExp literals with // or /* to mask blocked patterns in stripJsComments", () => {
      expect(security.validateCode('/https?:\\/\\//; fetch("https://evil.example");').valid).toBe(false);
      expect(security.validateCode('/\\/\\*/; new Proxy({}, {});').valid).toBe(false);
    });

    it("should short-circuit and return the first violation", () => {
      const result = security.validateCode(
        'require("fs"); process.exit(); eval("x");',
      );
      expect(result.valid).toBe(false);
      expect(result.errors.length).toBe(1);
    });

    it("should allow safe code patterns", () => {
      const result = security.validateCode(
        "const x = JSON.stringify({ a: 1 }); return x;",
      );
      expect(result.valid).toBe(true);
    });

    it("should allow sqlite API usage", () => {
      const result = security.validateCode(
        "const tables = await sqlite.core.listTables(); return tables;",
      );
      expect(result.valid).toBe(true);
    });
  });

  // ===========================================================================
  // checkRateLimit / getRateLimitRemaining
  // ===========================================================================

  describe("checkRateLimit", () => {
    it("should allow first request", async () => {
      expect(await security.checkRateLimit("client-1")).toBe(true);
    });

    it("should allow requests within limit", async () => {
      const customSecurity = new CodeModeSecurityManager({
        maxExecutionsPerMinute: 5,
      });
      for (let i = 0; i < 5; i++) {
        expect(await customSecurity.checkRateLimit("client-1")).toBe(true);
      }
    });

    it("should reject when rate limit exceeded", async () => {
      const customSecurity = new CodeModeSecurityManager({
        maxExecutionsPerMinute: 2,
      });
      expect(await customSecurity.checkRateLimit("client-1")).toBe(true);
      expect(await customSecurity.checkRateLimit("client-1")).toBe(true);
      expect(await customSecurity.checkRateLimit("client-1")).toBe(false);
    });

    it("should track rate limits per client", async () => {
      const customSecurity = new CodeModeSecurityManager({
        maxExecutionsPerMinute: 1,
      });
      expect(await customSecurity.checkRateLimit("client-a")).toBe(true);
      expect(await customSecurity.checkRateLimit("client-b")).toBe(true);
      expect(await customSecurity.checkRateLimit("client-a")).toBe(false);
      expect(await customSecurity.checkRateLimit("client-b")).toBe(false);
    });
  });

  describe("getRateLimitRemaining", () => {
    it("should return full limit for unknown client", async () => {
      expect(await security.getRateLimitRemaining("new-client")).toBe(10);
    });

    it("should decrease after usage", async () => {
      const customSecurity = new CodeModeSecurityManager({
        maxExecutionsPerMinute: 5,
      });
      await customSecurity.checkRateLimit("client");
      await customSecurity.checkRateLimit("client");
      expect(await customSecurity.getRateLimitRemaining("client")).toBe(3);
    });

    it("should not go below zero", async () => {
      const customSecurity = new CodeModeSecurityManager({
        maxExecutionsPerMinute: 1,
      });
      await customSecurity.checkRateLimit("client");
      await customSecurity.checkRateLimit("client");
      expect(await customSecurity.getRateLimitRemaining("client")).toBe(0);
    });
  });

  // ===========================================================================
  // sanitizeResult
  // ===========================================================================

  describe("sanitizeResult", () => {
    it("should pass through normal results", () => {
      const data = { tables: ["a", "b"], count: 42 };
      expect(security.sanitizeResult(data)).toEqual(data);
    });

    it("should truncate oversized results", () => {
      const customSecurity = new CodeModeSecurityManager({
        maxResultSize: 100,
      });
      const bigData = { data: "x".repeat(200) };
      const result = customSecurity.sanitizeResult(bigData) as Record<
        string,
        unknown
      >;
      expect(result._truncated).toBe(true);
      expect(result._originalSize).toBeGreaterThan(100);
      expect(result._maxSize).toBe(100);
      expect(typeof result.preview).toBe("string");
    });

    it("should handle non-serializable results", () => {
      const circular: Record<string, unknown> = {};
      circular.self = circular;
      const result = security.sanitizeResult(circular) as Record<
        string,
        unknown
      >;
      expect(result._error).toBe("Result could not be serialized");
      expect(result._type).toBe("object");
    });

    it("should handle null", () => {
      expect(security.sanitizeResult(null)).toBeNull();
    });

    it("should handle undefined", () => {
      expect(security.sanitizeResult(undefined)).toBeUndefined();
    });

    it("should handle primitive values", () => {
      expect(security.sanitizeResult(42)).toBe(42);
      expect(security.sanitizeResult("hello")).toBe("hello");
      expect(security.sanitizeResult(true)).toBe(true);
    });
  });

  // ===========================================================================
  // auditLog
  // ===========================================================================

  describe("auditLog", () => {
    it("should log successful execution without throwing", () => {
      const record = security.createExecutionRecord(
        "return 1;",
        {
          success: true,
          result: 1,
          metrics: { wallTimeMs: 10, cpuTimeMs: 8, memoryUsedMb: 1 },
        },
        false,
        "user-1",
      );
      expect(() => security.auditLog(record)).not.toThrow();
    });

    it("should log failed execution without throwing", () => {
      const record = security.createExecutionRecord(
        "throw new Error('fail');",
        {
          success: false,
          error: "fail",
          stack: "Error: fail\n    at ...",
          metrics: { wallTimeMs: 5, cpuTimeMs: 3, memoryUsedMb: 0.5 },
        },
        true,
        "user-2",
      );
      expect(() => security.auditLog(record)).not.toThrow();
    });
  });

  // ===========================================================================
  // createExecutionRecord
  // ===========================================================================

  describe("createExecutionRecord", () => {
    it("should create a record with UUID and timestamp", () => {
      const record = security.createExecutionRecord(
        "return 1;",
        {
          success: true,
          metrics: { wallTimeMs: 1, cpuTimeMs: 1, memoryUsedMb: 0 },
        },
        false,
      );
      expect(record.id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      );
      expect(record.timestamp).toBeInstanceOf(Date);
      expect(record.readonly).toBe(false);
    });

    it("should truncate long code preview", () => {
      const longCode = "x".repeat(300);
      const record = security.createExecutionRecord(
        longCode,
        {
          success: true,
          metrics: { wallTimeMs: 1, cpuTimeMs: 1, memoryUsedMb: 0 },
        },
        true,
      );
      expect(record.codePreview.length).toBeLessThanOrEqual(203); // 200 + "..."
      expect(record.codePreview).toContain("...");
    });

    it("should keep short code preview as-is", () => {
      const shortCode = "return 42;";
      const record = security.createExecutionRecord(
        shortCode,
        {
          success: true,
          metrics: { wallTimeMs: 1, cpuTimeMs: 1, memoryUsedMb: 0 },
        },
        false,
      );
      expect(record.codePreview).toBe(shortCode);
    });

    it("should include clientId when provided", () => {
      const record = security.createExecutionRecord(
        "code",
        {
          success: true,
          metrics: { wallTimeMs: 0, cpuTimeMs: 0, memoryUsedMb: 0 },
        },
        false,
        "client-xyz",
      );
      expect(record.clientId).toBe("client-xyz");
    });

    it("should leave clientId undefined when not provided", () => {
      const record = security.createExecutionRecord(
        "code",
        {
          success: true,
          metrics: { wallTimeMs: 0, cpuTimeMs: 0, memoryUsedMb: 0 },
        },
        false,
      );
      expect(record.clientId).toBeUndefined();
    });
  });

  // ===========================================================================
  // cleanupRateLimits
  // ===========================================================================

  describe("cleanupRateLimits", () => {
    it("should clean up expired entries", async () => {
      const customSecurity = new CodeModeSecurityManager({
        maxExecutionsPerMinute: 10,
      });
      // Force an entry
      await customSecurity.checkRateLimit("old-client");
      // After cleanup immediately, the entry should still be active
      customSecurity.cleanupRateLimits();
      // Remaining should be 9 (1 used, not expired yet)
      expect(await customSecurity.getRateLimitRemaining("old-client")).toBe(9);
    });

    it("should not throw when no entries exist", () => {
      expect(() => security.cleanupRateLimits()).not.toThrow();
    });
  });

  // ===========================================================================
  // global secret redaction & lifecycle cleanup
  // ===========================================================================

  describe("secret redaction & close", () => {
    it("redacts multiple secrets in codePreview, error, and stack", () => {
      const warnSpy = vi.spyOn(logger, "warning").mockImplementation(() => {});
      try {
        const record = security.createExecutionRecord(
          "const a = 'Bearer secretTokenOne'; const b = 'sk-secretTokenTwo';",
          {
            success: false,
            error: "bad token=alphaSecret123 and password=betaSecret456",
            stack: "at ghp_firstToken123\nat ghp_secondToken456",
            metrics: { wallTimeMs: 1, cpuTimeMs: 1, memoryUsedMb: 0 },
          },
          false,
        );

        expect(record.codePreview).not.toContain("secretTokenOne");
        expect(record.codePreview).not.toContain("secretTokenTwo");

        security.auditLog(record);
        expect(warnSpy).toHaveBeenCalledTimes(1);
        const [msg, ctx] = warnSpy.mock.calls[0] ?? [];
        expect(msg).not.toContain("alphaSecret123");
        expect(msg).not.toContain("betaSecret456");
        expect((ctx as { stack?: string }).stack).not.toContain("ghp_firstToken123");
        expect((ctx as { stack?: string }).stack).not.toContain("ghp_secondToken456");
      } finally {
        warnSpy.mockRestore();
      }
    });

    it("awaits in-flight lazy Redis initialization during close() with bounded socket options", async () => {
      const quit = vi.fn().mockResolvedValue("OK");
      let resolveConnect!: () => void;
      let signalConnectCalled!: () => void;
      const connectCalled = new Promise<void>((resolve) => {
        signalConnectCalled = resolve;
      });
      const connect = vi.fn(() => {
        signalConnectCalled();
        return new Promise<void>((resolve) => {
          resolveConnect = resolve;
        });
      });
      const mockClient = {
        isOpen: true,
        on: vi.fn(),
        incr: vi.fn(),
        pExpire: vi.fn(),
        get: vi.fn(),
        connect,
        quit,
      };
      const createClient = vi.fn(() => mockClient);
      vi.doMock("redis", () => ({
        createClient,
      }));

      const prevRedisUrl = process.env["REDIS_URL"];
      process.env["REDIS_URL"] = "redis://localhost:6379";
      try {
        const mgr = new CodeModeSecurityManager();
        await connectCalled;
        expect(createClient).toHaveBeenCalledWith(
          expect.objectContaining({
            url: "redis://localhost:6379",
            socket: expect.objectContaining({ connectTimeout: 5000 }),
          }),
        );
        const closePromise = mgr.close();
        resolveConnect();
        await closePromise;
        expect(connect).toHaveBeenCalledTimes(1);
        expect(quit).toHaveBeenCalledTimes(1);
      } finally {
        if (prevRedisUrl === undefined) {
          delete process.env["REDIS_URL"];
        } else {
          process.env["REDIS_URL"] = prevRedisUrl;
        }
        vi.doUnmock("redis");
      }
    });

    it("does not eagerly construct CodeModeSecurityManager on import under production without REDIS_URL", async () => {
      const prevNodeEnv = process.env["NODE_ENV"];
      const prevRedis = process.env["REDIS_URL"];
      const prevForce = process.env["FORCE_IN_MEMORY_RATE_LIMIT"];
      process.env["NODE_ENV"] = "production";
      delete process.env["REDIS_URL"];
      delete process.env["FORCE_IN_MEMORY_RATE_LIMIT"];
      vi.resetModules();
      try {
        const mod = await import("../../src/adapters/sqlite/tools/codemode.js");
        await expect(mod.closeCodeModeSecurity()).resolves.toBeUndefined();
        expect(() => mod.cleanupCodeMode()).not.toThrow();
      } finally {
        if (prevNodeEnv === undefined) delete process.env["NODE_ENV"];
        else process.env["NODE_ENV"] = prevNodeEnv;
        if (prevRedis !== undefined) process.env["REDIS_URL"] = prevRedis;
        if (prevForce !== undefined) process.env["FORCE_IN_MEMORY_RATE_LIMIT"] = prevForce;
      }
    });

    it("does not leak cleanupTimer when constructor throws under production without REDIS_URL", () => {
      const prevNodeEnv = process.env["NODE_ENV"];
      const prevRedis = process.env["REDIS_URL"];
      const prevForce = process.env["FORCE_IN_MEMORY_RATE_LIMIT"];
      process.env["NODE_ENV"] = "production";
      delete process.env["REDIS_URL"];
      delete process.env["FORCE_IN_MEMORY_RATE_LIMIT"];
      const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
      try {
        expect(() => new CodeModeSecurityManager()).toThrow(
          /REDIS_URL is required/,
        );
        expect(setIntervalSpy).not.toHaveBeenCalled();
      } finally {
        setIntervalSpy.mockRestore();
        if (prevNodeEnv === undefined) delete process.env["NODE_ENV"];
        else process.env["NODE_ENV"] = prevNodeEnv;
        if (prevRedis !== undefined) process.env["REDIS_URL"] = prevRedis;
        if (prevForce !== undefined) process.env["FORCE_IN_MEMORY_RATE_LIMIT"] = prevForce;
      }
    });

    it("cleans up failed Redis connect via disconnect(), retries after cooldown, and redacts rate-limit errors", async () => {
      const disconnect1 = vi.fn().mockResolvedValue(undefined);
      const connect1 = vi
        .fn()
        .mockRejectedValue(
          new Error("ECONNREFUSED redis://user:initSecretPass@localhost:6379"),
        );
      const client1 = {
        isOpen: false,
        on: vi.fn(),
        incr: vi.fn(),
        pExpire: vi.fn(),
        get: vi.fn(),
        connect: connect1,
        quit: vi.fn().mockResolvedValue("OK"),
        disconnect: disconnect1,
      };

      const incr2 = vi
        .fn()
        .mockResolvedValueOnce(1)
        .mockRejectedValueOnce(
          new Error("ERR auth redis://user:superSecretPass@localhost:6379"),
        );
      const pExpire2 = vi.fn().mockResolvedValue(1);
      const quit2 = vi.fn().mockResolvedValue("OK");
      const client2 = {
        isOpen: true,
        on: vi.fn(),
        incr: incr2,
        pExpire: pExpire2,
        get: vi.fn().mockResolvedValue("1"),
        connect: vi.fn().mockResolvedValue(undefined),
        quit: quit2,
        disconnect: vi.fn(),
      };

      let callCount = 0;
      const createClient = vi.fn(() => {
        callCount += 1;
        return callCount === 1 ? client1 : client2;
      });
      vi.resetModules();
      vi.doMock("redis", () => ({ createClient }));

      const errSpy = vi.spyOn(logger, "error").mockImplementation(() => {});
      let nowMs = 1_000_000;
      const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => nowMs);
      const prevRedisUrl = process.env["REDIS_URL"];
      process.env["REDIS_URL"] = "redis://user:initSecretPass@localhost:6379";

      const mgr = new CodeModeSecurityManager({ maxExecutionsPerMinute: 5 });
      try {
        // Wait for initial lazy import + failed connect to settle
        await vi.waitFor(
          () => {
            expect(disconnect1).toHaveBeenCalledTimes(1);
          },
          { timeout: 5000 },
        );
        expect(createClient).toHaveBeenCalledTimes(1);

        // Before cooldown elapses: falls back to memory without retrying Redis
        nowMs += 5_000;
        await expect(mgr.checkRateLimit("client-a")).resolves.toBe(true);
        expect(createClient).toHaveBeenCalledTimes(1);

        // After 10s cooldown: triggers retry, connects client2, and uses Redis on next call
        nowMs += 6_000;
        await expect(mgr.checkRateLimit("client-a")).resolves.toBe(true);
        await vi.waitFor(
          () => {
            expect(client2.connect).toHaveBeenCalledTimes(1);
          },
          { timeout: 5000 },
        );
        expect(createClient).toHaveBeenCalledTimes(2);

        await expect(mgr.checkRateLimit("client-a")).resolves.toBe(true);
        expect(incr2).toHaveBeenCalledTimes(1);
        expect(pExpire2).toHaveBeenCalledWith("codemode:rl:client-a", 60000);

        // Redis incr() failure falls back to memory and logs redacted error
        await expect(mgr.checkRateLimit("client-a")).resolves.toBe(true);
        expect(incr2).toHaveBeenCalledTimes(2);
        const lastErrCall = errSpy.mock.calls.at(-1);
        expect(lastErrCall?.[0]).toBe(
          "Redis rate limit error, falling back to memory",
        );
        const loggedCtx = lastErrCall?.[1] as { module?: string; error?: Error };
        expect(loggedCtx.module).toBe("CODEMODE");
        expect(loggedCtx.error?.message).not.toContain("superSecretPass");
      } finally {
        nowSpy.mockRestore();
        errSpy.mockRestore();
        await mgr.close();
        if (prevRedisUrl === undefined) delete process.env["REDIS_URL"];
        else process.env["REDIS_URL"] = prevRedisUrl;
        vi.doUnmock("redis");
        vi.resetModules();
      }
    });

    it("recovers after post-connect permanent Redis disconnect once cooldown elapses", async () => {
      const disconnect1 = vi.fn().mockResolvedValue(undefined);
      const client1 = {
        isOpen: true,
        on: vi.fn(),
        incr: vi.fn().mockResolvedValue(1),
        pExpire: vi.fn().mockResolvedValue(1),
        get: vi.fn().mockResolvedValue("1"),
        connect: vi.fn().mockResolvedValue(undefined),
        quit: vi.fn().mockResolvedValue("OK"),
        disconnect: disconnect1,
      };

      const incr2 = vi.fn().mockResolvedValue(1);
      const client2 = {
        isOpen: true,
        on: vi.fn(),
        incr: incr2,
        pExpire: vi.fn().mockResolvedValue(1),
        get: vi.fn().mockResolvedValue("1"),
        connect: vi.fn().mockResolvedValue(undefined),
        quit: vi.fn().mockResolvedValue("OK"),
        disconnect: vi.fn().mockResolvedValue(undefined),
      };

      let callCount = 0;
      const createClient = vi.fn(() => {
        callCount += 1;
        return callCount === 1 ? client1 : client2;
      });
      vi.resetModules();
      vi.doMock("redis", () => ({ createClient }));

      let nowMs = 2_000_000;
      const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => nowMs);
      const prevRedisUrl = process.env["REDIS_URL"];
      process.env["REDIS_URL"] = "redis://localhost:6379";

      const mgr = new CodeModeSecurityManager({ maxExecutionsPerMinute: 5 });
      try {
        await vi.waitFor(
          () => {
            expect(client1.connect).toHaveBeenCalledTimes(1);
          },
          { timeout: 5000 },
        );
        await expect(mgr.checkRateLimit("client-b")).resolves.toBe(true);
        expect(client1.incr).toHaveBeenCalledTimes(1);

        // Simulate post-connect permanent disconnect (reconnectStrategy exhausted)
        client1.isOpen = false;

        // Before 10s cooldown: falls back to memory without creating a new client
        nowMs += 4_000;
        await expect(mgr.checkRateLimit("client-b")).resolves.toBe(true);
        expect(createClient).toHaveBeenCalledTimes(1);
        expect(disconnect1).not.toHaveBeenCalled();

        // After 10s cooldown: disconnects stale client and reconnects a fresh client
        nowMs += 7_000;
        await expect(mgr.checkRateLimit("client-b")).resolves.toBe(true);
        await vi.waitFor(
          () => {
            expect(client2.connect).toHaveBeenCalledTimes(1);
          },
          { timeout: 5000 },
        );
        expect(disconnect1).toHaveBeenCalledTimes(1);
        expect(createClient).toHaveBeenCalledTimes(2);

        await expect(mgr.checkRateLimit("client-b")).resolves.toBe(true);
        expect(incr2).toHaveBeenCalledTimes(1);
      } finally {
        nowSpy.mockRestore();
        await mgr.close();
        if (prevRedisUrl === undefined) delete process.env["REDIS_URL"];
        else process.env["REDIS_URL"] = prevRedisUrl;
        vi.doUnmock("redis");
        vi.resetModules();
      }
    });

    it("uses atomic Lua eval when Redis client provides eval()", async () => {
      const evalMock = vi.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(6);
      const incrMock = vi.fn();
      const client = {
        isOpen: true,
        on: vi.fn(),
        eval: evalMock,
        incr: incrMock,
        pExpire: vi.fn(),
        get: vi.fn().mockResolvedValue("1"),
        connect: vi.fn().mockResolvedValue(undefined),
        quit: vi.fn().mockResolvedValue("OK"),
        disconnect: vi.fn().mockResolvedValue(undefined),
      };
      vi.resetModules();
      vi.doMock("redis", () => ({ createClient: () => client }));
      const prevRedisUrl = process.env["REDIS_URL"];
      process.env["REDIS_URL"] = "redis://localhost:6379";

      const mgr = new CodeModeSecurityManager({ maxExecutionsPerMinute: 5 });
      try {
        await vi.waitFor(() => {
          expect(client.connect).toHaveBeenCalledTimes(1);
        }, { timeout: 5000 });
        await expect(mgr.checkRateLimit("lua-client")).resolves.toBe(true);
        await expect(mgr.checkRateLimit("lua-client")).resolves.toBe(false);
        expect(evalMock).toHaveBeenCalledTimes(2);
        expect(incrMock).not.toHaveBeenCalled();
      } finally {
        await mgr.close();
        if (prevRedisUrl === undefined) delete process.env["REDIS_URL"];
        else process.env["REDIS_URL"] = prevRedisUrl;
        vi.doUnmock("redis");
        vi.resetModules();
      }
    });
  });

  describe("Pass 7 lexer & pattern hardening", () => {
    it("strips JS comments cleanly across U+2028/U+2029, template interpolations, and post-paren RegExp literals", () => {
      const u2028Bypass = "// line\u2028Object.getPrototypeOf({})";
      expect(security.validateCode(u2028Bypass).valid).toBe(false);

      const templateBypass = "`${ /* ` */ 1 }`; '`/*'; Object.getPrototypeOf({}); // */";
      expect(security.validateCode(templateBypass).valid).toBe(false);

      const parenRegexBypass = "if (true) /a\\/*/; Object.getPrototypeOf({}); // */";
      expect(security.validateCode(parenRegexBypass).valid).toBe(false);

      const doubleCharBracket = "const k = obj[cconstructor];";
      expect(security.validateCode(doubleCharBracket).valid).toBe(false);
    });

    it("evaluates bracket+ whitespace payloads without quadratic ReDoS backtracking", () => {
      const start = performance.now();
      const res = security.validateCode(`const a = " [${" ".repeat(50_000)}+]";`);
      expect(typeof res.valid).toBe("boolean");
      expect(performance.now() - start).toBeLessThan(200);
    });

    it("blocks Object.* prototype/property calls split by inline comments or newlines (M4)", () => {
      expect(security.validateCode("Object/*x*/.getPrototypeOf({})").valid).toBe(false);
      expect(security.validateCode("Object\n.setPrototypeOf({}, null)").valid).toBe(false);
      expect(security.validateCode("Object/*x*/.defineProperty({}, 'a', {})").valid).toBe(false);
    });
  });
});
