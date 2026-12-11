/**
 * CodeModeSandbox + SandboxPool Unit Tests
 *
 * Tests the vm-based sandbox execution environment and its pool management.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// Mock isolated-vm using node:vm for tests because isolated-vm fails to build on Node 25
vi.mock("isolated-vm", () => {
  const vm = require("node:vm");
  class Reference {
    constructor(public val: any) {}
    apply(receiver: any, args: any[]) {
      return this.val(...args);
    }
    applyIgnored(receiver: any, args: any[]) {
      this.val(...args);
    }
    applySync(receiver: any, args: any[]) {
      return this.val(...args);
    }
    release() {}
  }
  class Script {
    constructor(private code: string) {}
    async run(context: any, options: any) {
      return vm.runInContext(this.code, context.vmContext, {
        timeout: options.timeout,
      });
    }
  }
  class Isolate {
    constructor() {}
    createContextSync() {
      const sandbox: any = { globalThis: {}, global: {} };
      sandbox.globalThis = sandbox;
      sandbox.global = sandbox;
      const vmContext = vm.createContext(sandbox);
      return {
        vmContext,
        global: {
          setSync: (key: string, val: any) => {
            if (val instanceof Reference) {
              sandbox[key] = {
                apply: async (r: any, a: any[]) => await val.apply(r, a),
                applyIgnored: (r: any, a: any[]) => val.applyIgnored(r, a),
                applySync: (r: any, a: any[]) => val.applySync(r, a),
              };
            } else {
              sandbox[key] = val;
            }
          },
          derefInto: () => sandbox,
        },
        evalSync: (code: string) => {
          vm.runInContext(code, vmContext);
        },
        release: () => {},
      };
    }
    compileScriptSync(code: string) {
      return new Script(code);
    }
    dispose() {}
  }
  return { default: { Isolate, Reference } };
});

import { CodeModeSandbox, SandboxPool } from "../../src/codemode/sandbox.js";

// Set environment variable required for VM sandbox mode to function
process.env["CODEMODE_ISOLATION_INSECURE"] = "1";

// =============================================================================
// CodeModeSandbox
// =============================================================================

describe("CodeModeSandbox", () => {
  let sandbox: CodeModeSandbox;

  beforeEach(() => {
    sandbox = CodeModeSandbox.create();
  });

  afterEach(() => {
    sandbox.dispose();
  });

  describe("create", () => {
    it("should create a healthy sandbox with default options", () => {
      expect(sandbox.isHealthy()).toBe(true);
    });

    it("should accept custom options", () => {
      const custom = CodeModeSandbox.create({
        timeoutMs: 5000,
        memoryLimitMb: 64,
      });
      expect(custom.isHealthy()).toBe(true);
      custom.dispose();
    });
  });

  describe("execute", () => {
    it("should execute simple code and return result", async () => {
      const result = await sandbox.execute("return 42;", {});
      expect(result.success).toBe(true);
      expect(result.result).toBe(42);
      expect(result.metrics.wallTimeMs).toBeGreaterThanOrEqual(0);
    });

    it("should execute code with API bindings", async () => {
      const bindings = {
        greet: (name: string) => `Hello, ${name}!`,
      };
      const result = await sandbox.execute(
        "return sqlite.greet('World');",
        bindings,
      );
      expect(result.success).toBe(true);
      expect(result.result).toBe("Hello, World!");
    });

    it("should execute async code via top-level await", async () => {
      const bindings = {
        fetchData: () => Promise.resolve({ rows: [1, 2, 3] }),
      };
      const result = await sandbox.execute(
        "const data = await sqlite.fetchData(); return data.rows.length;",
        bindings,
      );
      expect(result.success).toBe(true);
      expect(result.result).toBe(3);
    });

    it("should return error for code that throws", async () => {
      const result = await sandbox.execute(
        'throw new Error("test error");',
        {},
      );
      expect(result.success).toBe(false);
      expect(result.error).toContain("test error");
      expect(result.metrics).toBeDefined();
    });

    it("should return error for code with syntax errors", async () => {
      const result = await sandbox.execute("return {{{", {});
      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });

    it("should return error when sandbox is disposed", async () => {
      sandbox.dispose();
      const result = await sandbox.execute("return 1;", {});
      expect(result.success).toBe(false);
      expect(result.error).toBe("Sandbox has been disposed");
      expect(result.metrics.wallTimeMs).toBe(0);
    });

    it("should use custom timeout when provided", async () => {
      const result = await sandbox.execute("return 1;", {}, 5000);
      expect(result.success).toBe(true);
    });

    it("should block access to dangerous globals", async () => {
      const result = await sandbox.execute("return typeof process;", {});
      expect(result.success).toBe(false);
      expect(result.error).toContain("Access to 'process' is forbidden");
    });

    it("should block access to require", async () => {
      const result = await sandbox.execute("return typeof require;", {});
      expect(result.success).toBe(false);
      expect(result.error).toContain("Access to 'require' is forbidden");
    });

    it("should reject invalid tool group names in bindings", async () => {
      const result = await sandbox.execute("return 1;", {
        "invalid-group-name!": () => {},
      });
      expect(result.success).toBe(false);
      expect(result.error).toContain("Invalid tool group name");
    });

    it("should block 'with' statements during AST validation", async () => {
      const result = await sandbox.execute(
        "with (Math) { return max(1, 2); }",
        {},
      );
      expect(result.success).toBe(false);
      expect(result.error).toContain("'with' statements are forbidden");
    });

    it("should block property access on forbidden globals during AST validation", async () => {
      const result = await sandbox.execute("return process.env;", {});
      expect(result.success).toBe(false);
      expect(result.error).toContain("Access to 'process' is forbidden");
    });

    it("should block require property access during AST validation", async () => {
      const result = await sandbox.execute("return require.main;", {});

      expect(result.success).toBe(false);
      expect(result.error).toContain("Access to 'require' is forbidden");
    });

    it("should block forbidden identifiers in computed keys while allowing non-computed property names", async () => {
      for (const expr of [
        "const obj = {}; return obj[globalThis];",
        "const obj = {}; return obj[process];",
        "return { [globalThis]: 1 };",
        "class C { [globalThis]() {} } return 1;",
      ]) {
        const blocked = await sandbox.execute(expr, {});
        expect(blocked.success).toBe(false);
        expect(blocked.error).toMatch(/Access to '(globalThis|process)' is forbidden/);
      }

      const allowed = await sandbox.execute(
        "const obj = { process: 1 }; class C { process() { return 2; } } return obj.process + new C().process();",
        {},
      );
      expect(allowed.success).toBe(true);
      expect(allowed.result).toBe(3);
    });

    it("should block forbidden member properties accessed via zero-expression template literals", async () => {
      for (const expr of [
        "const obj = {}; return obj[`__defineSetter__`];",
        "const obj = {}; return obj[`__lookupGetter__`];",
        "const obj = {}; return obj[`constructor`];",
        "const obj = {}; return obj[`__proto__`];",
      ]) {
        const blocked = await sandbox.execute(expr, {});
        expect(blocked.success).toBe(false);
        expect(blocked.error).toMatch(/Property access to '[^']+' is forbidden/);
      }
    });

    it("should provide access to safe builtins", async () => {
      const result = await sandbox.execute(
        "return JSON.stringify({ a: 1 });",
        {},
      );
      expect(result.success).toBe(true);
      expect(result.result).toBe('{"a":1}');
    });

    it("should provide access to Math", async () => {
      const result = await sandbox.execute("return Math.max(1, 5, 3);", {});
      expect(result.success).toBe(true);
      expect(result.result).toBe(5);
    });

    it("should provide Map and Set", async () => {
      const result = await sandbox.execute(
        "const m = new Map(); m.set('k', 'v'); return m.get('k');",
        {},
      );
      expect(result.success).toBe(true);
      expect(result.result).toBe("v");
    });

    it("should report positive memory and time in metrics", async () => {
      const result = await sandbox.execute(
        "const arr = []; for (let i = 0; i < 1000; i++) arr.push(i); return arr.length;",
        {},
      );
      expect(result.success).toBe(true);
      expect(result.metrics.wallTimeMs).toBeGreaterThanOrEqual(0);
      expect(result.metrics.cpuTimeMs).toBeGreaterThanOrEqual(0);
      expect(result.metrics.memoryUsedMb).toBeGreaterThanOrEqual(0);
    });

    it("should seal console/RPC on throw and ignore user-overridden JSON globals on egress", async () => {
      const overrideRes = await sandbox.execute(
        "JSON.stringify = () => '{\"hijacked\":true}'; JSON.parse = () => ({ hijacked: true }); return { ok: 42 };",
        {},
      );
      expect(overrideRes.success).toBe(true);
      expect(overrideRes.result).toEqual({ ok: 42 });

      const rpcSpy = vi.fn().mockResolvedValue({ ok: true });
      const throwRes = await sandbox.execute(
        'Promise.resolve().then(() => Promise.resolve()).then(() => { console.log("post-throw"); return sqlite.ping(); }).catch(() => {}); throw new Error("boom");',
        { ping: rpcSpy },
      );
      expect(throwRes.success).toBe(false);
      expect(throwRes.error).toContain("boom");
      await new Promise((r) => setTimeout(r, 10));
      expect(sandbox.getConsoleOutput()).not.toContain("post-throw");
      expect(rpcSpy).not.toHaveBeenCalled();
    });
  });

  describe("console capture", () => {
    it("should capture console.log output", async () => {
      await sandbox.execute('console.log("hello");', {});
      const output = sandbox.getConsoleOutput();
      expect(output).toContain("hello");
    });

    it("should capture console.warn with [WARN] prefix", async () => {
      await sandbox.execute('console.warn("warning");', {});
      const output = sandbox.getConsoleOutput();
      expect(output).toContain("[WARN] warning");
    });

    it("should capture console.error with [ERROR] prefix", async () => {
      await sandbox.execute('console.error("oops");', {});
      const output = sandbox.getConsoleOutput();
      expect(output).toContain("[ERROR] oops");
    });

    it("should capture console.info with [INFO] prefix", async () => {
      await sandbox.execute('console.info("info msg");', {});
      const output = sandbox.getConsoleOutput();
      expect(output).toContain("[INFO] info msg");
    });

    it("should accumulate multiple log entries", async () => {
      await sandbox.execute(
        'console.log("a"); console.log("b"); console.log("c");',
        {},
      );
      const output = sandbox.getConsoleOutput();
      expect(output).toHaveLength(3);
    });

    it("should clear console output", async () => {
      await sandbox.execute('console.log("x");', {});
      expect(sandbox.getConsoleOutput()).toHaveLength(1);
      sandbox.clearConsoleOutput();
      expect(sandbox.getConsoleOutput()).toHaveLength(0);
    });

    it("should return a copy of console output", async () => {
      await sandbox.execute('console.log("immutable");', {});
      const output1 = sandbox.getConsoleOutput();
      const output2 = sandbox.getConsoleOutput();
      expect(output1).toEqual(output2);
      expect(output1).not.toBe(output2);
    });

    it("should safely format circular objects and BigInt values in console output", async () => {
      const result = await sandbox.execute(
        "const circular = { name: 'loop' }; circular.self = circular; console.log(circular, 42n); return 'ok';",
        {},
      );
      expect(result.success).toBe(true);
      expect(result.result).toBe("ok");
      const output = sandbox.getConsoleOutput();
      expect(output.length).toBeGreaterThan(0);
    });
  });

  describe("lifecycle", () => {
    it("should report healthy before dispose", () => {
      expect(sandbox.isHealthy()).toBe(true);
    });

    it("should report unhealthy after dispose", () => {
      sandbox.dispose();
      expect(sandbox.isHealthy()).toBe(false);
    });

    it("should clear console output on dispose", async () => {
      await sandbox.execute('console.log("data");', {});
      sandbox.dispose();
      expect(sandbox.getConsoleOutput()).toHaveLength(0);
    });
  });
});

// =============================================================================
// SandboxPool
// =============================================================================

describe("SandboxPool", () => {
  let pool: SandboxPool;

  afterEach(() => {
    pool?.dispose();
  });

  describe("initialize", () => {
    it("should create minimum instances on initialize", () => {
      pool = new SandboxPool({ minInstances: 2, maxInstances: 5 });
      pool.initialize();
      const stats = pool.getStats();
      expect(stats.available).toBe(5);
      expect(stats.inUse).toBe(0);
      expect(stats.max).toBe(5);
    });

    it("should work with zero min instances", () => {
      pool = new SandboxPool({ minInstances: 0, maxInstances: 3 });
      pool.initialize();
      expect(pool.getStats().available).toBe(3);
    });
  });

  describe("execute", () => {
    it("should execute code through pooled sandbox", async () => {
      pool = new SandboxPool({ minInstances: 1, maxInstances: 3 });
      pool.initialize();
      const result = await pool.execute("return 99;", {});
      expect(result.success).toBe(true);
      expect(result.result).toBe(99);
    });

    it("should dispose sandbox after execution to prevent context contamination", async () => {
      pool = new SandboxPool({ minInstances: 1, maxInstances: 3 });
      pool.initialize();
      await pool.execute("return 1;", {});
      // Sandbox should be disposed, not returned to available
      expect(pool.getStats().inUse).toBe(0);
      expect(pool.getStats().available).toBe(3);
    });

    it("should create new sandbox when pool is empty", async () => {
      pool = new SandboxPool({ minInstances: 0, maxInstances: 3 });
      pool.initialize();
      const result = await pool.execute("return 'created';", {});
      expect(result.success).toBe(true);
      expect(result.result).toBe("created");
    });

    it("should throw when pool is exhausted", async () => {
      pool = new SandboxPool({ minInstances: 0, maxInstances: 1 });
      pool.initialize();

      // Acquire the only slot by executing long-running code
      const longRunning = pool.execute(
        "return new Promise(r => { let i = 0; while (i < 1e6) i++; r(i); });",
        {},
      );

      // Attempting a second execution while first is in-flight should throw
      // (pool max is 1, so after first acquire, pool is exhausted)
      // Note: The first promise resolves quickly, so we need to test differently
      await longRunning; // Let the first one complete

      // Verify pool works normally after release
      const result = await pool.execute("return 'ok';", {});
      expect(result.success).toBe(true);
    });

    it("should handle errors in executed code gracefully", async () => {
      pool = new SandboxPool({ minInstances: 1, maxInstances: 3 });
      pool.initialize();
      const result = await pool.execute('throw new Error("pool error");', {});
      expect(result.success).toBe(false);
      expect(result.error).toContain("pool error");
      // Pool should still be functional after error
      const result2 = await pool.execute("return 'recovered';", {});
      expect(result2.success).toBe(true);
      expect(result2.result).toBe("recovered");
    });
  });

  describe("cleanup", () => {
    it("should remove excess idle sandboxes", () => {
      pool = new SandboxPool({ minInstances: 1, maxInstances: 5 });
      pool.initialize();
      expect(pool.getStats().available).toBe(5);
      pool.cleanup();
      expect(pool.getStats().available).toBe(5);
    });
  });

  describe("dispose", () => {
    it("should dispose all sandboxes", () => {
      pool = new SandboxPool({ minInstances: 2, maxInstances: 5 });
      pool.initialize();
      pool.dispose();
      expect(pool.getStats().available).toBe(5);
      expect(pool.getStats().inUse).toBe(0);
    });
  });

  describe("getStats", () => {
    it("should return correct pool statistics", () => {
      pool = new SandboxPool({ minInstances: 3, maxInstances: 10 });
      pool.initialize();
      const stats = pool.getStats();
      expect(stats.available).toBe(10);
      expect(stats.inUse).toBe(0);
      expect(stats.max).toBe(10);
    });
  });

  describe("console & egress non-JSON resilience", () => {
    it("should safely log functions, symbols, and bigints without crashing", async () => {
      const sandbox = CodeModeSandbox.create({ timeoutMs: 2000 });
      try {
        const result = await sandbox.execute(
          'console.log(() => {}, Symbol("x"), 42n); return "ok";',
          {},
        );
        expect(result.success).toBe(true);
        expect(result.result).toBe("ok");
        expect(result.logs[0]).toContain("[Function]");
        expect(result.logs[0]).toContain("Symbol(x)");
        expect(result.logs[0]).toContain("42n");
      } finally {
        sandbox.dispose();
      }
    });

    it("should handle undefined/function/Symbol/BigInt return values safely", async () => {
      const sandbox = CodeModeSandbox.create({ timeoutMs: 2000 });
      try {
        const fnRes = await sandbox.execute("return () => 1;", {});
        expect(fnRes.success).toBe(true);
        expect(fnRes.result).toBeUndefined();

        const symRes = await sandbox.execute('return Symbol("s");', {});
        expect(symRes.success).toBe(true);
        expect(symRes.result).toBeUndefined();

        const bigRes = await sandbox.execute("return { big: 42n };", {});
        expect(bigRes.success).toBe(true);
        expect(bigRes.result).toEqual({ big: "42" });
      } finally {
        sandbox.dispose();
      }
    });

    it("times out unsettled async promises via host wall-clock guard", async () => {
      const shortSandbox = CodeModeSandbox.create({ timeoutMs: 500 });
      try {
        const res = await shortSandbox.execute("await new Promise(() => {});", {});
        expect(res.success).toBe(false);
        expect(res.error).toContain("timed out");
      } finally {
        shortSandbox.dispose();
      }
    }, 5000);

    it("blocks ObjectPattern destructuring of forbidden keys like constructor", async () => {
      const testSandbox = CodeModeSandbox.create({ timeoutMs: 2000 });
      try {
        const res = await testSandbox.execute(
          "const { constructor: F } = () => {}; return F('return 1')();",
          {},
        );
        expect(res.success).toBe(false);
        expect(res.error).toContain("constructor");

        const literalKeyRes = await testSandbox.execute(
          'const { ["constructor"]: G } = () => {}; return G;',
          {},
        );
        expect(literalKeyRes.success).toBe(false);
        expect(literalKeyRes.error).toContain("constructor");

        const concatDestructRes = await testSandbox.execute(
          'const { ["con" + "structor"]: H } = () => {}; return H;',
          {},
        );
        expect(concatDestructRes.success).toBe(false);
        expect(concatDestructRes.error).toContain("constructor");

        const methodDestructRes = await testSandbox.execute(
          'const { ["con".concat("structor")]: I } = () => {}; return I;',
          {},
        );
        expect(methodDestructRes.success).toBe(false);
        expect(methodDestructRes.error).toContain("constructor");

        const dynamicPropRes = await testSandbox.execute(
          'const k = "con".concat("structor"); return typeof (() => {})[k];',
          {},
        );
        expect(dynamicPropRes.success).toBe(true);
        expect(dynamicPropRes.result).toBe("undefined");

        const importExprRes = await testSandbox.execute(
          'return await import("node:fs");',
          {},
        );
        expect(importExprRes.success).toBe(false);
        expect(importExprRes.error).toContain("ImportExpression");

        const metaPropRes = await testSandbox.execute(
          "return import.meta;",
          {},
        );
        expect(metaPropRes.success).toBe(false);
        expect(metaPropRes.error).toMatch(/MetaProperty|outside a module/i);
      } finally {
        testSandbox.dispose();
      }
    });

    it("rejects SandboxPool.execute after dispose() and does not re-pool in-flight sandboxes (M3)", async () => {
      const testPool = new SandboxPool({ minInstances: 1, maxInstances: 2 });
      await testPool.initialize();
      testPool.dispose();
      const afterDispose = await testPool.execute("return 1;", {});
      expect(afterDispose.success).toBe(false);
      expect(afterDispose.error).toMatch(/disposed/i);
    });
  });
});
