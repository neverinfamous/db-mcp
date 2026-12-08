/**
 * db-mcp - Handler Dispatch Performance Benchmarks
 *
 * Measures real MCP tool dispatch overhead using `NativeSqliteAdapter`:
 * tool definition lookup, `validateAdapterQuery`, real handler invocation,
 * `AuditInterceptor.around`, and `formatHandlerError` formatting.
 *
 * Run: pnpm run bench
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { test, beforeAll } from "vitest";
import { NativeSqliteAdapter } from "../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { validateAdapterQuery } from "../../src/adapters/query-validation.js";
import { SystemDb } from "../../src/observability/system-db.js";
import { AuditLogger, createAuditInterceptor } from "../../src/audit/index.js";
import { registerToolScope, clearToolScopeMap } from "../../src/auth/scope-map.js";
import { ValidationError } from "../../src/utils/errors/classes.js";
import { formatHandlerError } from "../../src/utils/errors/format.js";
import type { RequestContext, ToolDefinition } from "../../src/types/index.js";
import { logger } from "../../src/utils/logger/index.js";

beforeAll(() => {
  const prevEncKey = process.env["DB_ENCRYPTION_KEY"];
  delete process.env["DB_ENCRYPTION_KEY"];
  logger.setLevel("emergency");
  return () => {
    if (prevEncKey !== undefined) {
      process.env["DB_ENCRYPTION_KEY"] = prevEncKey;
    } else {
      delete process.env["DB_ENCRYPTION_KEY"];
    }
    logger.setLevel("info");
  };
});

async function setupDispatchFixture(): Promise<{
  adapter: NativeSqliteAdapter;
  toolMap: Map<string, ToolDefinition>;
  toolNames: string[];
  ctx: RequestContext;
  tempDir: string;
  sysDb: SystemDb;
  auditLogger: AuditLogger;
}> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "db-mcp-dispatch-"));
  const sysDbPath = path.join(tempDir, `system-${crypto.randomUUID()}.db`);
  const sysDb = new SystemDb({ dbPath: sysDbPath });
  await sysDb.init();
  const auditLogger = new AuditLogger(
    {
      enabled: true,
      logPath: sysDbPath,
      redact: false,
      auditReads: false,
      maxSizeBytes: 0,
    },
    sysDb,
  );

  const adapter = new NativeSqliteAdapter();
  await adapter.connect({ type: "sqlite", connectionString: ":memory:" });
  await adapter.executeWriteQuery(
    "CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL)",
  );
  await adapter.executeWriteQuery(
    "INSERT INTO users (id, name) VALUES (1, 'Alice'), (2, 'Bob')",
  );

  const defs = adapter.getToolDefinitions();
  const toolMap = new Map<string, ToolDefinition>();
  for (const def of defs) {
    toolMap.set(def.name, def);
  }
  const ctx: RequestContext = {
    timestamp: new Date(),
    requestId: "bench-dispatch",
  };
  return {
    adapter,
    toolMap,
    toolNames: defs.map((d) => d.name),
    ctx,
    tempDir,
    sysDb,
    auditLogger,
  };
}

// ---------------------------------------------------------------------------
// 1. Real Tool Lookup & Error Formatting
// ---------------------------------------------------------------------------
test("Real Tool Registry Lookup & Error Formatting", async ({ bench }) => {
  const fixture = await setupDispatchFixture();
  try {
    const sampleErr = new ValidationError(
      "Column 'missing' not found in table 'users'",
      "COLUMN_NOT_FOUND",
    );

    await bench.compare(
      bench("toolMap.get() single — sqlite_read_query", () => {
        const def = fixture.toolMap.get("sqlite_read_query");
        if (!def) throw new Error("Missing sqlite_read_query");
      }),
      bench("toolMap.get() across full adapter catalog", () => {
        for (const name of fixture.toolNames) {
          fixture.toolMap.get(name);
        }
      }),
      bench("formatHandlerError(ValidationError)", () => {
        formatHandlerError(sampleErr);
      }),
      bench("validateAdapterQuery(SELECT, read mode)", () => {
        validateAdapterQuery("SELECT id, name FROM users WHERE id = ?", "read", {
          readonlyContextActive: false,
          onWriteBlocked: () => {
            throw new Error("Blocked");
          },
        });
      }),
      { iterations: 2000, warmupIterations: 30, time: 100, warmupTime: 20 },
    );
  } finally {
    await fixture.auditLogger.close();
    fixture.sysDb.close();
    await fixture.adapter.disconnect();
    fs.rmSync(fixture.tempDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 2. End-to-End Handler Dispatch + AuditInterceptor Pipeline
// ---------------------------------------------------------------------------
test("End-to-End Handler Dispatch Pipeline", async ({ bench }) => {
  const fixture = await setupDispatchFixture();
  try {
    registerToolScope("sqlite_read_query", "read");
    registerToolScope("sqlite_list_tables", "read");
    const readTool = fixture.toolMap.get("sqlite_read_query");
    const listTool = fixture.toolMap.get("sqlite_list_tables");
    if (!readTool || !listTool) {
      throw new Error("Expected core SQLite tools to exist");
    }
    const interceptor = createAuditInterceptor(fixture.auditLogger);

    const preRead = await readTool.handler(
      { query: "SELECT id, name FROM users WHERE id = ?", params: [1] },
      fixture.ctx,
    );
    const preList = await listTool.handler({}, fixture.ctx);
    if (preRead === undefined || preList === undefined) {
      throw new Error("Pre-flight handler check failed");
    }

    await bench.compare(
      bench("lookup -> sqlite_read_query handler -> JSON", async () => {
        const def = fixture.toolMap.get("sqlite_read_query");
        if (!def) throw new Error("Missing tool");
        const res = await def.handler(
          { query: "SELECT id, name FROM users WHERE id = ?", params: [1] },
          fixture.ctx,
        );
        void JSON.stringify(res);
      }),
      bench("interceptor.around(read) -> sqlite_read_query", async () => {
        await interceptor.around(
          "sqlite_read_query",
          { query: "SELECT id, name FROM users WHERE id = ?", params: [1] },
          fixture.ctx.requestId,
          () =>
            readTool.handler(
              { query: "SELECT id, name FROM users WHERE id = ?", params: [1] },
              fixture.ctx,
            ),
        );
      }),
      bench("lookup -> sqlite_list_tables handler (cached schema)", async () => {
        const def = fixture.toolMap.get("sqlite_list_tables");
        if (!def) throw new Error("Missing tool");
        await def.handler({}, fixture.ctx);
      }),
      { iterations: 200, warmupIterations: 20, time: 100, warmupTime: 20 },
    );
  } finally {
    clearToolScopeMap();
    await fixture.auditLogger.close();
    fixture.sysDb.close();
    await fixture.adapter.disconnect();
    fs.rmSync(fixture.tempDir, { recursive: true, force: true });
  }
});
