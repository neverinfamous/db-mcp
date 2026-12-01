import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { AuditLogger } from "../../src/audit/logger.js";
import { SystemDb } from "../../src/observability/system-db.js";
import { AuditEntry } from "../../src/audit/types.js";

describe("AuditLogger", () => {
  let systemDb: SystemDb;
  let logger: AuditLogger;

  beforeEach(async () => {
    systemDb = new SystemDb({ dbPath: ":memory:" });
    await systemDb.init();
  });

  afterEach(async () => {
    if (logger) {
      await logger.close();
    }
    if (systemDb) {
      systemDb.close();
    }
    vi.restoreAllMocks();
  });

  it("should initialize and respect stderr mode", async () => {
    logger = new AuditLogger({
      enabled: true,
      logPath: "stderr",
      logRetentionDays: 1,
    });
    await logger.init(); // Shouldn't do anything for stderr

    const stderrSpy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);
    logger.log({
      timestamp: new Date().toISOString(),
      requestId: "req-1",
      tool: "test_tool",
      category: "operation",
      scope: "read",
      durationMs: 100,
      success: true,
      scopes: [],
    } as AuditEntry);

    await logger.flush();
    expect(stderrSpy).toHaveBeenCalled();
    stderrSpy.mockRestore();
  });

  it("should write logs to systemDb", async () => {
    logger = new AuditLogger(
      { enabled: true, logPath: "db", logRetentionDays: 1 },
      systemDb,
    );

    const entry: AuditEntry = {
      timestamp: new Date().toISOString(),
      requestId: "req-2",
      tool: "test_tool2",
      category: "admin",
      scope: "write",
      durationMs: 150,
      success: false,
      error: "test error",
      scopes: ["write"],
      args: { test: 123 },
      user: "user1",
    };

    logger.log(entry);
    await logger.flush();

    const recent = await logger.recent();
    expect(recent.length).toBe(1);
    expect(recent[0].tool).toBe("test_tool2");
    expect(recent[0].success).toBe(false);
    expect(recent[0].error).toBe("test error");
    expect(recent[0].scopes).toEqual(["write"]);
    expect(recent[0].args).toEqual({ test: 123 });
    expect(recent[0].user).toBe("user1");
  });

  it("should handle search with filters", async () => {
    logger = new AuditLogger(
      { enabled: true, logPath: "db", logRetentionDays: 1 },
      systemDb,
    );

    logger.log({
      timestamp: "2024-01-01T10:00:00Z",
      requestId: "req-1",
      tool: "tool_a",
      category: "read",
      scope: "read",
      durationMs: 10,
      success: true,
      scopes: [],
    } as AuditEntry);

    logger.log({
      timestamp: "2024-01-01T11:00:00Z",
      requestId: "req-2",
      tool: "tool_b",
      category: "admin",
      scope: "write",
      durationMs: 20,
      success: false,
      scopes: [],
    } as AuditEntry);

    await logger.flush();

    // Search by tool
    let searchRes = await logger.search({ tool: "tool_a" });
    expect(searchRes.entries.length).toBe(1);
    expect(searchRes.entries[0].tool).toBe("tool_a");
    expect(searchRes.totalCount).toBe(1);

    // Search by category
    searchRes = await logger.search({ category: "admin" });
    expect(searchRes.entries.length).toBe(1);
    expect(searchRes.entries[0].category).toBe("admin");

    // Search by success
    searchRes = await logger.search({ success: false });
    expect(searchRes.entries.length).toBe(1);
    expect(searchRes.entries[0].success).toBe(false);

    // Search by requestId
    searchRes = await logger.search({ requestId: "req-2" });
    expect(searchRes.entries.length).toBe(1);
    expect(searchRes.entries[0].requestId).toBe("req-2");

    // Search by timestamp range
    searchRes = await logger.search({
      fromTimestamp: "2024-01-01T09:00:00Z",
      toTimestamp: "2024-01-01T10:30:00Z",
    });
    expect(searchRes.entries.length).toBe(1);
    expect(searchRes.entries[0].tool).toBe("tool_a");
  });

  it("should not throw on DB write failure", async () => {
    logger = new AuditLogger(
      { enabled: true, logPath: "db", logRetentionDays: 1 },
      systemDb,
    );

    const stderrSpy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);

    // Break the DB to simulate failure
    systemDb.getDb().exec("DROP TABLE audit_logs");

    logger.log({
      timestamp: new Date().toISOString(),
      requestId: "req-fail",
      tool: "tool",
      category: "read",
      scope: "read",
      durationMs: 10,
      success: true,
      scopes: [],
    } as AuditEntry);

    // This should not throw, but it should log to stderr
    await expect(logger.flush()).resolves.not.toThrow();

    expect(stderrSpy).toHaveBeenCalled();
    const callStr = stderrSpy.mock.calls.map((c) => c.join(" ")).join(" ");
    expect(callStr).toContain("[AUDIT] Write failed");

    stderrSpy.mockRestore();
  });

  it("should handle empty systemDb for recent and search", async () => {
    logger = new AuditLogger(
      { enabled: true, logPath: "db", logRetentionDays: 1 },
      null,
    );

    const recent = await logger.recent();
    expect(recent).toEqual([]);

    const searchRes = await logger.search({ tool: "foo" });
    expect(searchRes.entries).toEqual([]);
    expect(searchRes.totalCount).toBe(0);
  });

  it("should safely close", async () => {
    logger = new AuditLogger(
      { enabled: true, logPath: "db", logRetentionDays: 1 },
      systemDb,
    );
    logger.log({
      timestamp: new Date().toISOString(),
      requestId: "req-1",
      tool: "test_tool",
      category: "read",
      scope: "read",
      durationMs: 10,
      success: true,
      scopes: [],
    } as AuditEntry);

    await logger.close();

    const recent = await logger.recent();
    expect(recent.length).toBe(1);
  });

  it("removes beforeExit listener on close and logs read/search DB failures to stderr", async () => {
    const beforeListeners = process.listenerCount("beforeExit");
    logger = new AuditLogger(
      { enabled: true, logPath: "db", logRetentionDays: 1 },
      systemDb,
    );
    expect(process.listenerCount("beforeExit")).toBe(beforeListeners + 1);
    await logger.close();
    expect(process.listenerCount("beforeExit")).toBe(beforeListeners);

    const stderrSpy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);
    systemDb.getDb().exec("DROP TABLE audit_logs");

    expect(await logger.recent()).toEqual([]);
    expect(await logger.search({ tool: "any" })).toEqual({
      entries: [],
      totalCount: 0,
    });

    const errText = stderrSpy.mock.calls.map((c) => c.join(" ")).join(" ");
    expect(errText).toContain("[AUDIT] Read failed:");
    expect(errText).toContain("[AUDIT] Search failed:");
    stderrSpy.mockRestore();
  });

  it("orders recent() and search() deterministically by id DESC when timestamps tie", async () => {
    logger = new AuditLogger(
      { enabled: true, logPath: "db", logRetentionDays: 1 },
      systemDb,
    );

    const sharedTimestamp = "2024-02-01T00:00:00Z";
    logger.log({
      timestamp: sharedTimestamp,
      requestId: "req-tie-1",
      tool: "tool_first",
      category: "read",
      scope: "read",
      durationMs: 10,
      success: true,
      scopes: [],
    } as AuditEntry);
    logger.log({
      timestamp: sharedTimestamp,
      requestId: "req-tie-2",
      tool: "tool_second",
      category: "read",
      scope: "read",
      durationMs: 12,
      success: true,
      scopes: [],
    } as AuditEntry);

    await logger.flush();

    const recent = await logger.recent(10);
    expect(recent.map((e) => e.tool)).toEqual(["tool_second", "tool_first"]);

    const searched = await logger.search({ category: "read", limit: 10 });
    expect(searched.entries.map((e) => e.tool)).toEqual([
      "tool_second",
      "tool_first",
    ]);
  });

  it("caps re-queued audit buffer after repeated DB write failures", async () => {
    logger = new AuditLogger(
      { enabled: true, logPath: "db", logRetentionDays: 1 },
      systemDb,
    );
    const stderrSpy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);

    systemDb.getDb().exec("DROP TABLE audit_logs");

    for (let i = 0; i < 10_050; i++) {
      logger.log({
        timestamp: "2024-02-01T00:00:00Z",
        requestId: `req-${String(i)}`,
        tool: "overflow_tool",
        category: "read",
        scope: "read",
        durationMs: 1,
        success: true,
        scopes: [],
      } as AuditEntry);
    }

    await logger.flush();

    expect((logger as any).buffer.length).toBeLessThanOrEqual(10_000);
    const errText = stderrSpy.mock.calls.map((c) => c.join(" ")).join(" ");
    expect(errText).toContain("[AUDIT] Buffer overflow");

    stderrSpy.mockRestore();
  });

  it("serializes 3+ concurrent flush() callers without overlapping or dropping entries", async () => {
    logger = new AuditLogger(
      { enabled: true, logPath: "db", logRetentionDays: 1 },
      systemDb,
    );

    const db = systemDb.getDb();
    const origPrepare = db.prepare.bind(db);
    let insertRunCount = 0;
    vi.spyOn(db, "prepare").mockImplementation(((sql: string) => {
      const stmt = origPrepare(sql);
      if (sql.includes("INSERT INTO audit_logs")) {
        const origRun = stmt.run.bind(stmt);
        vi.spyOn(stmt, "run").mockImplementation((...args: unknown[]) => {
          insertRunCount++;
          if (insertRunCount === 1) {
            logger.log({
              timestamp: "2024-03-01T00:00:01Z",
              requestId: "req-conc-2",
              tool: "tool_conc_2",
              category: "read",
              scope: "read",
              durationMs: 5,
              success: true,
              scopes: [],
            } as AuditEntry);
          } else if (insertRunCount === 2) {
            logger.log({
              timestamp: "2024-03-01T00:00:02Z",
              requestId: "req-conc-3",
              tool: "tool_conc_3",
              category: "read",
              scope: "read",
              durationMs: 5,
              success: true,
              scopes: [],
            } as AuditEntry);
          }
          return origRun(...args);
        });
      }
      return stmt;
    }) as typeof db.prepare);

    logger.log({
      timestamp: "2024-03-01T00:00:00Z",
      requestId: "req-conc-1",
      tool: "tool_conc_1",
      category: "read",
      scope: "read",
      durationMs: 5,
      success: true,
      scopes: [],
    } as AuditEntry);

    const p1 = logger.flush();
    const p2 = logger.flush();
    const p3 = logger.flush();
    const p4 = logger.flush();
    await Promise.all([p1, p2, p3, p4]);
    await logger.flush();

    const recent = await logger.recent(10);
    expect(recent.map((e) => e.requestId)).toEqual([
      "req-conc-3",
      "req-conc-2",
      "req-conc-1",
    ]);
  });

  it("serializes BigInt args cleanly without throwing or dropping entries", async () => {
    logger = new AuditLogger(
      { enabled: true, logPath: "db", logRetentionDays: 1, redact: false },
      systemDb,
    );

    logger.log({
      timestamp: "2024-03-01T00:00:10Z",
      requestId: "req-bigint-1",
      tool: "sqlite_read_query",
      category: "read",
      scope: "read",
      durationMs: 4,
      success: true,
      scopes: [],
      args: { rowId: 9007199254740995n as unknown as number },
    } as AuditEntry);

    await logger.flush();
    const recent = await logger.recent(5);
    expect(recent).toHaveLength(1);
    expect(recent[0]?.args).toEqual({ rowId: "9007199254740995" });
  });
});
