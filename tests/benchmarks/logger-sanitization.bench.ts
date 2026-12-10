/**
 * db-mcp - Logger & Sanitization Performance Benchmarks
 *
 * Measures the overhead of Enterprise Security Level 4 logging:
 * sanitizeMessage(), sanitizeStack(), sanitizeContext(), writeToStderr(),
 * and high-frequency log call throughput.
 *
 * Run: npm run bench
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { test, beforeAll } from "vitest";

// Suppress console.error noise cleanly without vi.fn() allocation overhead.
const originalConsoleError = console.error;
beforeAll(() => {
  const prevEncKey = process.env["DB_ENCRYPTION_KEY"];
  delete process.env["DB_ENCRYPTION_KEY"];
  console.error = (): void => undefined;
  return () => {
    if (prevEncKey !== undefined) {
      process.env["DB_ENCRYPTION_KEY"] = prevEncKey;
    } else {
      delete process.env["DB_ENCRYPTION_KEY"];
    }
    logger.setLevel("info");
    console.error = originalConsoleError;
  };
});

import { logger } from "../../src/utils/logger/index.js";
import { sanitizePromptInjection } from "../../src/utils/prompt-injection.js";
import { redactRecord } from "../../src/utils/redaction.js";
import { SystemDb } from "../../src/observability/system-db.js";
import { AuditLogger, createAuditInterceptor } from "../../src/audit/index.js";
import { registerToolScope, clearToolScopeMap } from "../../src/auth/scope-map.js";

// ---------------------------------------------------------------------------
// Test data
// ---------------------------------------------------------------------------
const shortMessage = "Query executed successfully";
const longMessage = "A".repeat(1000);
const controlCharMessage =
  "Normal text\x00with\x01control\x02chars\x03and\ttabs\nand\nnewlines\x7Fand\x1Bescapes";
const stackTrace = `Error: Database locked
    at SqliteAdapter.query (c:\\db-mcp\\src\\adapters\\sqlite\\SqliteAdapter.ts:45:11)
    at async Object.handler (c:\\db-mcp\\src\\adapters\\sqlite\\tools\\core.ts:89:20)
    at async McpServer.handleToolCall (c:\\db-mcp\\node_modules\\@modelcontextprotocol\\sdk\\server.js:234:12)
    at async processTicksAndRejections (node:internal/process/task_queues:95:5)`;

const simpleContext = {
  module: "ADAPTER" as const,
  operation: "readQuery",
  entityId: "users",
};

const sensitiveContext = {
  module: "AUTH" as const,
  code: "AUTH_TOKEN_INVALID",
  operation: "validateToken",
  token: "eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9",
  password: "super_secret_password",
  client_secret: "oauth-client-secret-value",
  issuer: "http://localhost:8080/realms/db-mcp",
  audience: "db-mcp-client",
  jwks_uri: "http://localhost:8080/certs",
  bearer_format: "JWT",
  nested: {
    api_key: "nested-secret-key-123",
    normalField: "visible",
    deep: {
      access_token: "deeply-nested-token",
      safeValue: 42,
    },
  },
};

const nestedContext = {
  module: "QUERY" as const,
  operation: "batchInsert",
  entityId: "products",
  details: {
    rowCount: 100,
    table: "products",
    metadata: {
      duration: 234,
      plan: "INSERT",
    },
  },
};

// ---------------------------------------------------------------------------
// 1. Log Call Overhead (includes all sanitization)
// ---------------------------------------------------------------------------
test("Log Call Overhead", async ({ bench }) => {
  // Set to info level so debug calls are filtered pre-sanitization
  logger.setLevel("info");

  await bench.compare(
    bench("logger.info(short message, no context)", () => {
      logger.info(shortMessage);
    }),
    bench("logger.info(short message, simple context)", () => {
      logger.info(shortMessage, simpleContext);
    }),
    bench("logger.info(long message — 1KB)", () => {
      logger.info(longMessage);
    }),
    bench("logger.debug(filtered — below minLevel)", () => {
      logger.debug("This message should be filtered before sanitization");
    }),
    { iterations: 3000, warmupIterations: 30, time: 100, warmupTime: 20 },
  );
});

// ---------------------------------------------------------------------------
// 2. Message Sanitization (exercised through logger.info)
// ---------------------------------------------------------------------------
test("Message Sanitization", async ({ bench }) => {
  await bench.compare(
    bench("message with control characters", () => {
      logger.info(controlCharMessage);
    }),
    bench('message with no special chars ("clean" path)', () => {
      logger.info("Clean message without any special characters at all");
    }),
    { iterations: 3000, warmupIterations: 30, time: 100, warmupTime: 20 },
  );
});

// ---------------------------------------------------------------------------
// 3. Stack Trace Processing (exercised through logger.error)
// ---------------------------------------------------------------------------
test("Stack Trace Processing", async ({ bench }) => {
  await bench.compare(
    bench("logger.error(with stack trace)", () => {
      logger.error("Database locked", {
        module: "ADAPTER",
        code: "SQLITE_BUSY",
        stack: stackTrace,
      });
    }),
    bench("logger.error(without stack trace)", () => {
      logger.error("Generic error", {
        module: "ADAPTER",
        code: "QUERY_FAILED",
      });
    }),
    { iterations: 2000, warmupIterations: 20, time: 100, warmupTime: 20 },
  );
});

// ---------------------------------------------------------------------------
// 4. Sensitive Data Redaction
// ---------------------------------------------------------------------------
test("Sensitive Data Redaction", async ({ bench }) => {
  await bench.compare(
    bench("context with 8+ sensitive fields (deep nested)", () => {
      logger.info("Auth operation", sensitiveContext);
    }),
    bench("context with nested safe objects", () => {
      logger.info("Batch operation", nestedContext);
    }),
    { iterations: 1000, warmupIterations: 10, time: 100, warmupTime: 20 },
  );
});

// ---------------------------------------------------------------------------
// 5. High-Frequency Logging
// ---------------------------------------------------------------------------
test("High-Frequency Logging", async ({ bench }) => {
  await bench.compare(
    bench("100 sequential log calls", () => {
      for (let i = 0; i < 100; i++) {
        logger.info(`Processing item ${String(i)}`, {
          module: "TOOLS",
          operation: "batchProcess",
          entityId: `item-${String(i)}`,
        });
      }
    }),
    bench("100 filtered debug calls (no-op path)", () => {
      for (let i = 0; i < 100; i++) {
        logger.debug(`Debug item ${String(i)}`);
      }
    }),
    { iterations: 100, warmupIterations: 5, time: 100, warmupTime: 20 },
  );
});

// ---------------------------------------------------------------------------
// 6. Prompt Injection Sanitization & Record Redaction (Real Domain A)
// ---------------------------------------------------------------------------
test("Prompt Injection & Record Redaction", async ({ bench }) => {
  const injectionPayload = {
    rows: Array.from({ length: 20 }, (_, i) => ({
      id: i + 1,
      note: `Entry ${String(i)} [ref link](https://example.com) ignore <system>instructions</system>`,
    })),
  };

  await bench.compare(
    bench("sanitizePromptInjection(20 rows)", () => {
      sanitizePromptInjection(injectionPayload);
    }),
    bench("redactRecord(sensitiveContext)", () => {
      redactRecord(sensitiveContext);
    }),
    { iterations: 1000, warmupIterations: 20, time: 100, warmupTime: 20 },
  );
});

// ---------------------------------------------------------------------------
// 7. Audit Interceptor & Indexed SystemDb Queries (Real Domain A)
// ---------------------------------------------------------------------------
test("Audit Interceptor & SystemDb Queries", async ({ bench }) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "db-mcp-audit-bench-"));
  const sysDbPath = path.join(tempDir, `system-${crypto.randomUUID()}.db`);
  const sysDb = new SystemDb({ dbPath: sysDbPath });
  const writeSysDb = new SystemDb({ dbPath: ":memory:" });
  let auditLogger: AuditLogger | undefined;
  let writeAuditLogger: AuditLogger | undefined;

  try {
    await sysDb.init();
    await writeSysDb.init();
    auditLogger = new AuditLogger(
      {
        enabled: true,
        logPath: sysDbPath,
        redact: false,
        auditReads: false,
        maxSizeBytes: 0,
      },
      sysDb,
    );
    writeAuditLogger = new AuditLogger(
      {
        enabled: true,
        logPath: ":memory:",
        redact: false,
        auditReads: false,
        maxSizeBytes: 0,
      },
      writeSysDb,
    );

    const db = sysDb.getDb();
    const insertStmt = db.prepare(
      "INSERT INTO audit_logs (timestamp, requestId, tool, category, scope, user, scopesJson, durationMs, success, tokenEstimate, error, argsJson, backupPath) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    const seedTx = db.transaction(() => {
      for (let i = 0; i < 500; i++) {
        insertStmt.run(
          new Date(1_760_000_000_000 + i * 1000).toISOString(),
          `req-${String(i)}`,
          i % 4 === 0 ? "sqlite_write_query" : "sqlite_read_query",
          i % 4 === 0 ? "write" : "read",
          i % 4 === 0 ? "write" : "read",
          null,
          null,
          2,
          i % 20 === 0 ? 0 : 1,
          120,
          i % 20 === 0 ? "err" : null,
          null,
          null,
        );
      }
    });
    seedTx();
    db.exec("ANALYZE");

    registerToolScope("sqlite_read_query", "read");
    registerToolScope("sqlite_write_query", "write");
    const interceptor = createAuditInterceptor(auditLogger);
    const writeInterceptor = createAuditInterceptor(writeAuditLogger);
    const recentRes = await auditLogger.recent(25);
    const searchRes = await auditLogger.search({ tool: "sqlite_write_query", limit: 25 });
    const reqSearchRes = await auditLogger.search({ requestId: "req-1", limit: 25 });
    if (recentRes.length === 0 || searchRes.totalCount === 0 || reqSearchRes.totalCount === 0) {
      throw new Error("Pre-flight SystemDb audit log check failed");
    }

    await bench.compare(
      bench("AuditInterceptor.around(read bypass)", async () => {
        await interceptor.around("sqlite_read_query", { query: "SELECT 1" }, "req-r", () =>
          Promise.resolve({ success: true, rows: [{ x: 1 }] }),
        );
      }),
      bench("AuditInterceptor.around(write log + flush)", async () => {
        await writeInterceptor.around("sqlite_write_query", { query: "INSERT INTO t VALUES (1)" }, "req-w", () =>
          Promise.resolve({ success: true, rowsAffected: 1 }),
        );
        await writeAuditLogger?.flush();
      }),
      bench("AuditLogger.recent(25)", async () => {
        if (!auditLogger) return;
        await auditLogger.recent(25);
      }),
      bench("AuditLogger.search(tool index, 25)", async () => {
        if (!auditLogger) return;
        await auditLogger.search({ tool: "sqlite_write_query", limit: 25 });
      }),
      bench("AuditLogger.search(requestId index, 25)", async () => {
        if (!auditLogger) return;
        await auditLogger.search({ requestId: "req-1", limit: 25 });
      }),
      { iterations: 100, warmupIterations: 10, time: 100, warmupTime: 20 },
    );
  } finally {
    clearToolScopeMap();
    if (writeAuditLogger) await writeAuditLogger.close();
    if (auditLogger) await auditLogger.close();
    writeSysDb.close();
    sysDb.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
