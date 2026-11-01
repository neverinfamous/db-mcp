/**
 * db-mcp - Code Mode Sandbox Performance Benchmarks
 *
 * Measures VM context creation, sandbox pool lifecycle, security
 * validation, and execution overhead using vitest bench (tinybench).
 *
 * Run: npm run bench
 */

import { test, vi } from "vitest";
import { CodeModeSandbox, SandboxPool } from "../../src/codemode/sandbox.js";
import { CodeModeSecurityManager } from "../../src/codemode/security.js";

// Suppress logger stderr output during benchmarks
vi.mock("../../src/utils/logger/index.js", () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    notice: vi.fn(),
    critical: vi.fn(),
    alert: vi.fn(),
    emergency: vi.fn(),
    setLevel: vi.fn(),
    setMcpServer: vi.fn(),
  },
  createModuleLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    notice: vi.fn(),
    critical: vi.fn(),
    alert: vi.fn(),
    emergency: vi.fn(),
    setLevel: vi.fn(),
    setMcpServer: vi.fn(),
  }),
  ERROR_CODES: {
    AUTH: {
      TOKEN_MISSING: { full: "AUTH_TOKEN_MISSING" },
      TOKEN_INVALID: { full: "AUTH_TOKEN_INVALID" },
      TOKEN_EXPIRED: { full: "AUTH_TOKEN_EXPIRED" },
      SIGNATURE_INVALID: { full: "AUTH_SIGNATURE_INVALID" },
      SCOPE_DENIED: { full: "AUTH_SCOPE_DENIED" },
      DISCOVERY_FAILED: { full: "AUTH_DISCOVERY_FAILED" },
      JWKS_FETCH_FAILED: { full: "AUTH_JWKS_FETCH_FAILED" },
      REGISTRATION_FAILED: { full: "AUTH_REGISTRATION_FAILED" },
    },
  },
}));

// Helper: default pool/sandbox config
const POOL_CONFIG = {
  pool: { minInstances: 2, maxInstances: 10, idleTimeoutMs: 60000 },
  exec: { timeoutMs: 30000, memoryLimitMb: 128, cpuLimitMs: 10000 },
};

// ---------------------------------------------------------------------------
// 1. Sandbox Creation
// ---------------------------------------------------------------------------
test("Sandbox Creation", async ({ bench }) => {
  await bench.compare(
    bench("CodeModeSandbox.create() cold start", () => {
      const sandbox = CodeModeSandbox.create();
      sandbox.dispose();
    }),
    bench("sandbox dispose() (idempotent)", () => {
      const sandbox = CodeModeSandbox.create();
      sandbox.dispose();
      sandbox.dispose(); // Idempotent call
    }),
    { iterations: 200, warmupIterations: 5, time: 100, warmupTime: 20 },
  );
});

// ---------------------------------------------------------------------------
// 2. SandboxPool Lifecycle (sync)
// ---------------------------------------------------------------------------
test("SandboxPool Lifecycle", async ({ bench }) => {
  await bench("pool initialization (minInstances=2)", () => {
    const pool = new SandboxPool(POOL_CONFIG.pool, POOL_CONFIG.exec);
    pool.initialize();
    pool.dispose();
  }).run({ iterations: 100, warmupIterations: 3, time: 100, warmupTime: 20 });
});

// ---------------------------------------------------------------------------
// 3. SandboxPool Stats
//    Uses lazy-init pattern — vitest bench doesn't count groups with
//    beforeEach/afterEach hooks as "passed". Resources created on first
//    iteration and reused; process cleanup handles disposal.
// ---------------------------------------------------------------------------
test("SandboxPool Stats", async ({ bench }) => {
  let pool: SandboxPool | undefined;

  await bench("getStats() overhead", () => {
    if (!pool) {
      pool = new SandboxPool(POOL_CONFIG.pool, POOL_CONFIG.exec);
      pool.initialize();
    }
    pool.getStats();
  }).run({ iterations: 5000, warmupIterations: 20, time: 100, warmupTime: 20 });
});

// ---------------------------------------------------------------------------
// 4. SandboxPool Execution (async)
// ---------------------------------------------------------------------------
test("SandboxPool Execution", async ({ bench }) => {
  let pool: SandboxPool | undefined;

  await bench("pool execute (trivial code)", async () => {
    if (!pool) {
      pool = new SandboxPool(POOL_CONFIG.pool, POOL_CONFIG.exec);
      pool.initialize();
    }
    await pool.execute("return 42;", {});
  }).run({ iterations: 100, warmupIterations: 10, time: 500, warmupTime: 50 });
});

// ---------------------------------------------------------------------------
// 5. Sandbox Execution — Trivial (async, isolated to avoid NaN ratios)
// ---------------------------------------------------------------------------
test("Sandbox Execution — Trivial", async ({ bench }) => {
  let sandbox: CodeModeSandbox | undefined;

  await bench('trivial code execution ("return 42")', async () => {
    if (!sandbox) sandbox = CodeModeSandbox.create();
    await sandbox.execute("return 42;", {});
  }).run({ iterations: 100, warmupIterations: 10, time: 500, warmupTime: 50 });
});

// ---------------------------------------------------------------------------
// 6. Sandbox Execution — API Bindings (async, isolated)
// ---------------------------------------------------------------------------
test("Sandbox Execution — API Bindings", async ({ bench }) => {
  let sandbox: CodeModeSandbox | undefined;

  const apiBindings: Record<string, Record<string, () => unknown>> = {};
  const groupNames = [
    "core",
    "json",
    "text",
    "stats",
    "admin",
    "vector",
    "geo",
    "introspection",
    "migration",
  ];
  for (const group of groupNames) {
    apiBindings[group] = {
      readQuery: () => ({ rows: [], rowCount: 0 }),
      writeQuery: () => ({ rowsAffected: 0 }),
      help: () => [],
    };
  }

  await bench("execution with 9-group API bindings", async () => {
    if (!sandbox) sandbox = CodeModeSandbox.create();
    await sandbox.execute(
      "const result = sqlite.core.readQuery(); return result;",
      apiBindings,
    );
  }).run({ iterations: 100, warmupIterations: 10, time: 500, warmupTime: 50 });
});

// ---------------------------------------------------------------------------
// 7. Sandbox Execution — Console Capture (async, isolated)
// ---------------------------------------------------------------------------
test("Sandbox Execution — Console Capture", async ({ bench }) => {
  let sandbox: CodeModeSandbox | undefined;

  await bench("console output capture", async () => {
    if (!sandbox) sandbox = CodeModeSandbox.create();
    await sandbox.execute(
      'console.log("test output"); console.warn("warning");',
      {},
    );
    sandbox.clearConsoleOutput();
  }).run({ iterations: 100, warmupIterations: 10, time: 500, warmupTime: 50 });
});

// ---------------------------------------------------------------------------
// 8. Code Validation
// ---------------------------------------------------------------------------
test("Code Validation", async ({ bench }) => {
  const security = new CodeModeSecurityManager();

  // Pre-build large code string outside bench body for accurate measurement
  const largeCodeLines: string[] = [];
  for (let i = 0; i < 200; i++) {
    largeCodeLines.push(
      `const result${String(i)} = await sqlite.core.readQuery("SELECT * FROM table${String(i)} LIMIT 10");`,
    );
  }
  const largeCode = largeCodeLines.join("\n");

  await bench.compare(
    bench("validateCode() safe short code (50 chars)", () => {
      security.validateCode(
        'const result = await sqlite.core.readQuery("SELECT 1");',
      );
    }),
    bench("validateCode() safe large code (10KB)", () => {
      security.validateCode(largeCode);
    }),
    bench("validateCode() blocked code (early rejection)", () => {
      security.validateCode('require("fs").readFileSync("/etc/passwd")');
    }),
    { iterations: 1000, warmupIterations: 10, time: 100, warmupTime: 20 },
  );
});

// ---------------------------------------------------------------------------
// 9. Runtime Security
// ---------------------------------------------------------------------------
test("Runtime Security", async ({ bench }) => {
  const security = new CodeModeSecurityManager();

  await bench.compare(
    bench("checkRateLimit() throughput", () => {
      const secManager = new CodeModeSecurityManager({
        maxExecutionsPerMinute: 10000,
      });
      secManager.checkRateLimit("client-1");
    }),
    bench("sanitizeResult() small payload", () => {
      security.sanitizeResult({ users: [{ id: 1, name: "test" }] });
    }),
    bench("sanitizeResult() medium payload (100 rows)", () => {
      const medium = {
        data: Array.from({ length: 100 }, (_, i) => ({
          id: i,
          name: `user_${String(i)}`,
          email: `user${String(i)}@example.com`,
        })),
      };
      security.sanitizeResult(medium);
    }),
    { iterations: 1000, warmupIterations: 10, time: 100, warmupTime: 20 },
  );
});
