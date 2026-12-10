/**
 * db-mcp - Code Mode Sandbox Performance Benchmarks
 *
 * Measures VM context creation, sandbox pool lifecycle, real SqliteApi bindings,
 * security validation, and execution overhead using vitest bench (tinybench).
 *
 * Run: pnpm run bench
 */

import { test } from "vitest";
import { CodeModeSandbox, SandboxPool } from "../../src/codemode/sandbox.js";
import { CodeModeSecurityManager } from "../../src/codemode/security.js";
import { createSqliteApi } from "../../src/codemode/api.js";
import { buildCachedExecutionBindings } from "../../src/adapters/sqlite/tools/codemode-bindings-cache.js";
import { NativeSqliteAdapter } from "../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { logger } from "../../src/utils/logger/index.js";

const POOL_CONFIG = {
  pool: { minInstances: 2, maxInstances: 10, idleTimeoutMs: 60000 },
  exec: { timeoutMs: 30000, memoryLimitMb: 128, cpuLimitMs: 10000 },
};

// ---------------------------------------------------------------------------
// 1. Sandbox Creation
// ---------------------------------------------------------------------------
test("Sandbox Creation", async ({ bench }) => {
  logger.setLevel("emergency");
  try {
    await SandboxPool.initialize();
    await bench.compare(
      bench("CodeModeSandbox.create() cold start", () => {
        const sandbox = CodeModeSandbox.create();
        sandbox.dispose();
      }),
      bench("sandbox dispose() (idempotent)", () => {
        const sandbox = CodeModeSandbox.create();
        sandbox.dispose();
        sandbox.dispose();
      }),
      { iterations: 200, warmupIterations: 5, time: 100, warmupTime: 20 },
    );
  } finally {
    logger.setLevel("info");
  }
});

// ---------------------------------------------------------------------------
// 2. SandboxPool Lifecycle
// ---------------------------------------------------------------------------
test("SandboxPool Lifecycle", async ({ bench }) => {
  logger.setLevel("emergency");
  try {
    await SandboxPool.initialize();
    await bench("pool initialization (minInstances=2)", async () => {
      const pool = new SandboxPool(POOL_CONFIG.pool, POOL_CONFIG.exec);
      await pool.initialize();
      pool.dispose();
    }).run({ iterations: 100, warmupIterations: 3, time: 100, warmupTime: 20 });
  } finally {
    logger.setLevel("info");
  }
});

// ---------------------------------------------------------------------------
// 3. SandboxPool Stats
// ---------------------------------------------------------------------------
test("SandboxPool Stats", async ({ bench }) => {
  logger.setLevel("emergency");
  let pool: SandboxPool | undefined;
  try {
    pool = new SandboxPool(POOL_CONFIG.pool, POOL_CONFIG.exec);
    await pool.initialize();
    await bench("getStats() overhead", () => {
      if (!pool) throw new Error("Pool uninitialized");
      pool.getStats();
    }).run({ iterations: 5000, warmupIterations: 20, time: 100, warmupTime: 20 });
  } finally {
    pool?.dispose();
    logger.setLevel("info");
  }
});

// ---------------------------------------------------------------------------
// 4. SandboxPool Execution (async)
// ---------------------------------------------------------------------------
test("SandboxPool Execution", async ({ bench }) => {
  logger.setLevel("emergency");
  let pool: SandboxPool | undefined;
  try {
    pool = new SandboxPool(POOL_CONFIG.pool, POOL_CONFIG.exec);
    await pool.initialize();
    const pre = await pool.execute("return 42;", {});
    if (!pre.success || pre.result !== 42) {
      throw new Error(`Pre-flight pool.execute failed: ${String(pre.error)}`);
    }

    await bench.compare(
      bench("pool execute (trivial code, AST-cached)", async () => {
        if (!pool) throw new Error("Pool uninitialized");
        const res = await pool.execute("return 42;", {});
        if (!res.success) throw new Error("pool.execute failed");
      }),
      bench("pool execute (4x concurrent burst, AST-cached)", async () => {
        if (!pool) throw new Error("Pool uninitialized");
        const outcomes = await Promise.all([
          pool.execute("return 1;", {}),
          pool.execute("return 2;", {}),
          pool.execute("return 3;", {}),
          pool.execute("return 4;", {}),
        ]);
        if (outcomes.some((r) => !r.success)) {
          throw new Error("Concurrent burst pool.execute failed");
        }
      }),
      { iterations: 50, warmupIterations: 5, time: 500, warmupTime: 50 },
    );
  } finally {
    pool?.dispose();
    logger.setLevel("info");
  }
});

// ---------------------------------------------------------------------------
// 5. Sandbox Execution — Trivial (async, isolated)
// ---------------------------------------------------------------------------
test("Sandbox Execution — Trivial", async ({ bench }) => {
  logger.setLevel("emergency");
  let sandbox: CodeModeSandbox | undefined;
  try {
    await SandboxPool.initialize();
    sandbox = CodeModeSandbox.create();
    const pre = await sandbox.execute("return 42;", {});
    if (!pre.success || pre.result !== 42) {
      throw new Error(`Pre-flight sandbox.execute failed: ${String(pre.error)}`);
    }

    await bench('trivial code execution ("return 42", AST-cached)', async () => {
      if (!sandbox) throw new Error("Sandbox uninitialized");
      const res = await sandbox.execute("return 42;", {});
      if (!res.success) throw new Error("sandbox.execute failed");
    }).run({ iterations: 100, warmupIterations: 10, time: 500, warmupTime: 50 });
  } finally {
    sandbox?.dispose();
    logger.setLevel("info");
  }
});

// ---------------------------------------------------------------------------
// 6. Sandbox Execution — Real SqliteApi Bindings (async, isolated)
// ---------------------------------------------------------------------------
test("Sandbox Execution — API Bindings", async ({ bench }) => {
  logger.setLevel("emergency");
  let sandbox: CodeModeSandbox | undefined;
  let adapter: NativeSqliteAdapter | undefined;
  try {
    await SandboxPool.initialize();
    adapter = new NativeSqliteAdapter();
    await adapter.connect({ type: "sqlite", connectionString: ":memory:" });
    await adapter.executeWriteQuery(
      "CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO items (id, name) VALUES (1, 'alpha'), (2, 'beta')",
    );
    await adapter.executeWriteQuery("ANALYZE");
    await adapter.executeWriteQuery("PRAGMA optimize");

    const api = createSqliteApi(adapter.getToolDefinitions(), {
      timestamp: new Date(),
      requestId: "bench-codemode-api",
      isCodeMode: true,
    });
    const apiBindings = api.createSandboxBindings();

    sandbox = CodeModeSandbox.create();
    const code =
      'const result = await sqlite.core.readQuery({ query: "SELECT id, name FROM items ORDER BY id" }); return result;';
    const pre = await sandbox.execute(code, apiBindings);
    if (!pre.success) {
      throw new Error(`Pre-flight SqliteApi execute failed: ${String(pre.error)}`);
    }

    await bench.compare(
      bench("execution with real SqliteApi bindings", async () => {
        if (!sandbox) throw new Error("Sandbox uninitialized");
        const res = await sandbox.execute(code, apiBindings);
        if (!res.success) throw new Error("SqliteApi sandbox execution failed");
      }),
      bench("cached guarded execution bindings + positional args (readonly)", async () => {
        if (!sandbox || !adapter) throw new Error("Setup incomplete");
        const abortState = { aborted: false, inFlight: 0 };
        const bindings = buildCachedExecutionBindings(
          adapter,
          {
            timestamp: new Date(),
            requestId: "bench-cached-exec",
            isCodeMode: true,
          },
          true,
          abortState,
        );
        const res = await sandbox.execute(
          'return await sqlite.core.readQuery("SELECT id, name FROM items ORDER BY id");',
          bindings,
        );
        abortState.aborted = true;
        if (!res.success) throw new Error("Cached guarded execution failed");
      }),
      { iterations: 100, warmupIterations: 10, time: 500, warmupTime: 50 },
    );
  } finally {
    sandbox?.dispose();
    if (adapter) await adapter.disconnect();
    logger.setLevel("info");
  }
});

// ---------------------------------------------------------------------------
// 7. Sandbox Execution — Console Capture (async, isolated)
// ---------------------------------------------------------------------------
test("Sandbox Execution — Console Capture", async ({ bench }) => {
  logger.setLevel("emergency");
  let sandbox: CodeModeSandbox | undefined;
  try {
    await SandboxPool.initialize();
    sandbox = CodeModeSandbox.create();
    const pre = await sandbox.execute(
      'console.log("test output"); console.warn("warning");',
      {},
    );
    sandbox.clearConsoleOutput();
    if (!pre.success) {
      throw new Error(`Pre-flight console execute failed: ${String(pre.error)}`);
    }

    await bench("console output capture", async () => {
      if (!sandbox) throw new Error("Sandbox uninitialized");
      const res = await sandbox.execute(
        'console.log("test output"); console.warn("warning");',
        {},
      );
      sandbox.clearConsoleOutput();
      if (!res.success) throw new Error("Console capture execution failed");
    }).run({ iterations: 100, warmupIterations: 10, time: 500, warmupTime: 50 });
  } finally {
    sandbox?.dispose();
    logger.setLevel("info");
  }
});

// ---------------------------------------------------------------------------
// 8. Code Validation
// ---------------------------------------------------------------------------
test("Code Validation", async ({ bench }) => {
  logger.setLevel("emergency");
  const security = new CodeModeSecurityManager();
  try {
    const largeCodeLines: string[] = [];
    for (let i = 0; i < 160; i++) {
      largeCodeLines.push(
        `// Query ${String(i)}\nconst result${String(i)} = await sqlite.core.readQuery("SELECT * FROM table${String(i)} LIMIT 10");\nconst first${String(i)} = result${String(i)}.rows?.[0];`,
      );
    }
    const largeCode = largeCodeLines.join("\n");
    const uncachedLargePool = Array.from(
      { length: 512 },
      (_, idx) => `${largeCode}\nconst _u = ${String(idx)};`,
    );

    if (
      !security.validateCode('const r = await sqlite.core.readQuery("SELECT 1");')
        .valid
    ) {
      throw new Error("Pre-flight validateCode failed");
    }

    let uncachedSeq = 0;
    await bench.compare(
      bench("validateCode() safe short code (cached hit)", () => {
        const res = security.validateCode(
          'const result = await sqlite.core.readQuery("SELECT 1");',
        );
        if (!res.valid) throw new Error("Expected valid cached short code");
      }),
      bench("validateCode() uncached unique short code", () => {
        const res = security.validateCode(
          `const r${String(uncachedSeq++)} = await sqlite.core.readQuery("SELECT 1");`,
        );
        if (!res.valid) throw new Error("Expected valid uncached short code");
      }),
      bench("validateCode() safe large code (10KB, cached)", () => {
        const res = security.validateCode(largeCode);
        if (!res.valid) throw new Error("Expected valid large code");
      }),
      bench("validateCode() uncached large code (10KB)", () => {
        const res = security.validateCode(
          uncachedLargePool[uncachedSeq++ & 511] ?? largeCode,
        );
        if (!res.valid) throw new Error("Expected valid uncached large code");
      }),
      bench("validateCode() blocked code (early rejection)", () => {
        const res = security.validateCode(
          `require("fs").readFileSync("/etc/passwd_${String(uncachedSeq++)}")`,
        );
        if (res.valid) throw new Error("Expected blocked code rejection");
      }),
      { iterations: 500, warmupIterations: 10, time: 100, warmupTime: 20 },
    );
  } finally {
    await security.close();
    logger.setLevel("info");
  }
});

// ---------------------------------------------------------------------------
// 9. Runtime Security
// ---------------------------------------------------------------------------
test("Runtime Security", async ({ bench }) => {
  logger.setLevel("emergency");
  const security = new CodeModeSecurityManager();
  const rateLimitSecurity = new CodeModeSecurityManager({
    maxExecutionsPerMinute: 1_000_000,
  });
  try {
    const smallPayload = { users: [{ id: 1, name: "test" }] };
    const mediumPayload = {
      data: Array.from({ length: 100 }, (_, i) => ({
        id: i,
        name: `user_${String(i)}`,
        email: `user${String(i)}@example.com`,
      })),
    };
    const preMeasuredMediumBytes = Buffer.byteLength(
      JSON.stringify(mediumPayload),
      "utf8",
    );

    if (!(await rateLimitSecurity.checkRateLimit("client-preflight"))) {
      throw new Error("Pre-flight checkRateLimit failed");
    }

    let rateClientSeq = 0;
    await bench.compare(
      bench("checkRateLimit() awaited throughput", async () => {
        const allowed = await rateLimitSecurity.checkRateLimit(
          `client-${String(rateClientSeq++ % 100)}`,
        );
        if (!allowed) throw new Error("Unexpected rate limit denial");
      }),
      bench("sanitizeResult() small payload", () => {
        const out = security.sanitizeResult(smallPayload);
        if (!out) throw new Error("Expected sanitized small payload");
      }),
      bench("sanitizeResult() medium payload (100 rows)", () => {
        const out = security.sanitizeResult(mediumPayload);
        if (!out) throw new Error("Expected sanitized medium payload");
      }),
      bench("sanitizeResultWithMeta() medium payload (skipPreStringify)", () => {
        const { serializedBytes } = security.sanitizeResultWithMeta(
          mediumPayload,
          true,
        );
        if (serializedBytes === undefined) {
          throw new Error("Expected serializedBytes");
        }
      }),
      bench("sanitizeResultWithMeta() medium payload (pre-measured fast path)", () => {
        const { serializedBytes } = security.sanitizeResultWithMeta(
          mediumPayload,
          true,
          preMeasuredMediumBytes,
        );
        if (serializedBytes !== preMeasuredMediumBytes) {
          throw new Error("Expected pre-measured serializedBytes");
        }
      }),
      { iterations: 1000, warmupIterations: 10, time: 100, warmupTime: 20 },
    );
  } finally {
    await security.close();
    await rateLimitSecurity.close();
    logger.setLevel("info");
  }
});
