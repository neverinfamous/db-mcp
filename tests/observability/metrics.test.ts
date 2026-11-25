import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  MetricsRegistry,
  metrics as globalMetrics,
} from "../../src/observability/metrics.js";
import { SystemDb } from "../../src/observability/system-db.js";
import { formatPrometheus } from "../../src/observability/prometheus.js";
import { registerResourceImpl } from "../../src/adapters/registration/resources.js";
import {
  estimateToolOutputTokens,
  executeWithToolMetrics,
} from "../../src/audit/interceptor.js";
import { withToolMetrics } from "../../src/server/registration/metrics-wrapper.js";

describe("Observability & Metrics", () => {
  let metrics: MetricsRegistry;
  let systemDb: SystemDb;

  beforeEach(async () => {
    metrics = new MetricsRegistry();
    systemDb = new SystemDb({ dbPath: ":memory:" });
    await systemDb.init();
  });

  afterEach(() => {
    metrics.close();
    systemDb.close();
  });

  describe("MetricsRegistry Core", () => {
    it("should correctly aggregate tool call metrics (calls, errors, tokens)", () => {
      metrics.recordToolCall("sqlite_test_tool", 100, true, 50);
      metrics.recordToolCall("sqlite_test_tool", 200, false, 20); // error
      metrics.recordToolCall("sqlite_test_tool", 150, true, 10);

      const summary = metrics.getSummary();
      const toolMetrics = summary.tools["sqlite_test_tool"];

      expect(toolMetrics).toBeDefined();
      expect(toolMetrics?.calls).toBe(3);
      expect(toolMetrics?.errors).toBe(1);
      expect(toolMetrics?.tokens).toBe(80);
    });

    it("should correctly estimate latency percentiles (p50, p95, p99)", () => {
      // Record 100 samples from 1 to 100 ms
      for (let i = 1; i <= 100; i++) {
        metrics.recordToolCall("latency_tool", i, true, 0);
      }

      const summary = metrics.getSummary();
      const toolMetrics = summary.tools["latency_tool"];

      expect(toolMetrics?.p50).toBe(51); // Midpoint
      // Due to array indexing and rounding (idx = 99 * 0.95 = 94.05) -> val is ~95
      expect(toolMetrics?.p95).toBeGreaterThanOrEqual(95);
      expect(toolMetrics?.p99).toBeGreaterThanOrEqual(99);
    });

    it("should correctly record resource reads", () => {
      metrics.recordResourceRead("sqlite://schema");
      metrics.recordResourceRead("sqlite://schema");
      metrics.recordResourceRead("sqlite://health");

      const summary = metrics.getSummary();
      const schemaMetrics = summary.resources["sqlite://schema"];
      const healthMetrics = summary.resources["sqlite://health"];

      expect(schemaMetrics?.reads).toBe(2);
      expect(healthMetrics?.reads).toBe(1);
    });

    it("includes httpErrors in getSummary()", () => {
      metrics.recordHttpError(403);
      metrics.recordHttpError(403);
      metrics.recordHttpError(404);

      const summary = metrics.getSummary();
      expect(summary.httpErrors).toEqual({ "403": 2, "404": 1 });
    });
  });

  describe("Prometheus Export", () => {
    it("should generate valid Prometheus exposition format", () => {
      metrics.recordToolCall("sqlite_test_tool", 150, true, 10);
      metrics.recordResourceRead("sqlite://schema");

      const promOutput = metrics.toPrometheus();

      // Check Tool metrics
      expect(promOutput).toContain(
        'db_mcp_tool_calls_total{tool="sqlite_test_tool"} 1',
      );
      expect(promOutput).toContain(
        'db_mcp_tool_errors_total{tool="sqlite_test_tool"} 0',
      );
      expect(promOutput).toContain(
        'db_mcp_tool_latency_ms_p50{tool="sqlite_test_tool"} 150',
      );

      // Check Resource metrics
      expect(promOutput).toContain(
        'db_mcp_resource_reads_total{resource="sqlite://schema"} 1',
      );
    });
  });

  describe("SystemDb Persistence", () => {
    it("should flush metrics snapshots to the SystemDb", () => {
      metrics.setSystemDb(systemDb); // Wires it up

      // Record some data
      metrics.recordToolCall("persisted_tool", 100, true, 50);

      // Force flush
      (metrics as unknown as { flushToDb: () => void }).flushToDb();

      const db = systemDb.getDb();
      const rows = db
        .prepare("SELECT * FROM metrics_snapshots WHERE tool = ?")
        .all("persisted_tool") as {
        calls: number;
        tokens: number;
        p50: number;
      }[];

      expect(rows.length).toBe(1);
      expect(rows[0]?.calls).toBe(1);
      expect(rows[0]?.tokens).toBe(50);
      expect(rows[0]?.p50).toBe(100);
    });

    it("should restore historical counters upon initialization", () => {
      // Pre-seed the database
      const db = systemDb.getDb();
      db.prepare(
        `
        INSERT INTO metrics_snapshots (timestamp, tool, calls, errors, p50, p95, p99, tokens)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `,
      ).run(
        new Date().toISOString(),
        "historical_tool",
        50,
        5,
        100,
        200,
        300,
        1000,
      );

      // Init a new metrics registry with this DB
      const newMetrics = new MetricsRegistry();
      newMetrics.setSystemDb(systemDb);

      const summary = newMetrics.getSummary();
      const toolMetrics = summary.tools["historical_tool"];

      expect(toolMetrics).toBeDefined();
      expect(toolMetrics?.calls).toBe(50);
      expect(toolMetrics?.errors).toBe(5);
      expect(toolMetrics?.tokens).toBe(1000);

      newMetrics.close();
    });

    it("accumulates historical counters with calls recorded before setSystemDb", () => {
      const db = systemDb.getDb();
      db.prepare(
        `
        INSERT INTO metrics_snapshots (timestamp, tool, calls, errors, p50, p95, p99, tokens, inputTokens, outputTokens)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
      ).run(new Date().toISOString(), "pre_boot_tool", 10, 1, 5, 10, 15, 100, 20, 80);

      const reg = new MetricsRegistry();
      reg.recordToolCall("pre_boot_tool", 8, true, 3, 7);
      reg.setSystemDb(systemDb);
      try {
        const snap = reg.getToolSnapshot().get("pre_boot_tool");
        expect(snap?.calls).toBe(11);
        expect(snap?.errors).toBe(1);
        expect(snap?.inputTokens).toBe(23);
        expect(snap?.outputTokens).toBe(87);
      } finally {
        reg.close();
      }
    });

    it("deduplicates same-process audit_logs writes and syncs external stdio calls", () => {
      metrics.setSystemDb(systemDb);
      const db = systemDb.getDb();

      // Local in-process call: tracked via trackLocalRequestId + recordToolCall
      metrics.trackLocalRequestId("req-local-1");
      metrics.recordToolCall("sync_test_tool", 25, true, 10, 20);
      db.prepare(
        `
        INSERT INTO audit_logs (timestamp, requestId, tool, category, scope, durationMs, success, tokenEstimate)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `,
      ).run(
        new Date().toISOString(),
        "req-local-1",
        "sync_test_tool",
        "write",
        "write",
        25,
        1,
        30,
      );

      // Sync should skip req-local-1 (no 2x double-count)
      metrics.syncFromDb();
      let toolMetrics = metrics.getToolSnapshot().get("sync_test_tool");
      expect(toolMetrics?.calls).toBe(1);
      expect(toolMetrics?.errors).toBe(0);

      // External sibling-process call inserted directly into SQLite SystemDb
      db.prepare(
        `
        INSERT INTO audit_logs (timestamp, requestId, tool, category, scope, durationMs, success, tokenEstimate)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `,
      ).run(
        new Date().toISOString(),
        "req-external-2",
        "sync_test_tool",
        "write",
        "write",
        40,
        0,
        50,
      );

      metrics.syncFromDb();
      toolMetrics = metrics.getToolSnapshot().get("sync_test_tool");
      expect(toolMetrics?.calls).toBe(2);
      expect(toolMetrics?.errors).toBe(1);
      // Local call contributed 10 input + 20 output; synced external call
      // treats audit_logs.tokenEstimate (50) as outputTokens only.
      expect(toolMetrics?.inputTokens).toBe(10);
      expect(toolMetrics?.outputTokens).toBe(70);
    });

    it("enforces trusted_schema = OFF and busy_timeout = 5000 on SystemDb", () => {
      const db = systemDb.getDb();
      expect(db.pragma("trusted_schema", { simple: true })).toBe(0);
      expect(db.pragma("busy_timeout", { simple: true })).toBe(5000);
    });

    it("preserves distinct and repeated tool calls sharing a Code Mode requestId", () => {
      metrics.setSystemDb(systemDb);
      const db = systemDb.getDb();

      // Simulate one Code Mode request invoking read_query twice and list_tables once
      metrics.recordToolCall("sqlite_read_query", 5, true, 10, 20);
      metrics.trackLocalRequestId("cm-req-1", "sqlite_read_query");
      metrics.recordToolCall("sqlite_list_tables", 4, true, 5, 15);
      metrics.trackLocalRequestId("cm-req-1", "sqlite_list_tables");
      metrics.recordToolCall("sqlite_read_query", 6, true, 10, 25);
      metrics.trackLocalRequestId("cm-req-1", "sqlite_read_query");

      const insert = db.prepare(`
        INSERT INTO audit_logs (timestamp, requestId, tool, category, scope, durationMs, success, tokenEstimate)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const now = new Date().toISOString();
      insert.run(now, "cm-req-1", "sqlite_read_query", "read", "read", 5, 1, 20);
      insert.run(now, "cm-req-1", "sqlite_list_tables", "read", "read", 4, 1, 15);
      insert.run(now, "cm-req-1", "sqlite_read_query", "read", "read", 6, 1, 25);
      // External sibling call using another requestId
      insert.run(now, "ext-req-2", "sqlite_write_query", "write", "write", 12, 1, 30);

      metrics.syncFromDb();

      expect(metrics.getToolSnapshot().get("sqlite_read_query")?.calls).toBe(2);
      expect(metrics.getToolSnapshot().get("sqlite_list_tables")?.calls).toBe(1);
      expect(metrics.getToolSnapshot().get("sqlite_write_query")?.calls).toBe(1);
    });

    it("persists and restores exact inputTokens/outputTokens without 20%/80% restart distortion", () => {
      metrics.setSystemDb(systemDb);
      metrics.recordToolCall("server_info", 5, true, 0, 241);
      metrics.recordToolCall("write_heavy", 12, true, 400, 50);
      (metrics as unknown as { flushToDb: () => void }).flushToDb();

      const reloaded = new MetricsRegistry();
      reloaded.setSystemDb(systemDb);
      try {
        const info = reloaded.getToolSnapshot().get("server_info");
        expect(info?.inputTokens).toBe(0);
        expect(info?.outputTokens).toBe(241);
        expect(info?.tokens).toBe(241);

        const heavy = reloaded.getToolSnapshot().get("write_heavy");
        expect(heavy?.inputTokens).toBe(400);
        expect(heavy?.outputTokens).toBe(50);
        expect(heavy?.tokens).toBe(450);
      } finally {
        reloaded.close();
      }
    });

    it("does not replay historical audit_logs when initial watermark lookup fails", () => {
      const db = systemDb.getDb();
      const now = new Date().toISOString();
      db.prepare(
        `
        INSERT INTO audit_logs (timestamp, requestId, tool, category, scope, durationMs, success, tokenEstimate)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `,
      ).run(now, "hist-1", "old_tool", "write", "write", 10, 1, 50);

      let failOnce = true;
      const origPrepare = db.prepare.bind(db);
      vi.spyOn(db, "prepare").mockImplementation(((sql: string) => {
        if (failOnce && sql.includes("MAX(id)")) {
          failOnce = false;
          throw new Error("SQLITE_BUSY");
        }
        return origPrepare(sql);
      }) as typeof db.prepare);

      const reg = new MetricsRegistry();
      try {
        reg.setSystemDb(systemDb);
        // First syncFromDb retries watermark initialization without replaying hist-1
        reg.syncFromDb();
        expect(reg.getToolSnapshot().get("old_tool")).toBeUndefined();

        // Subsequent external row IS synced
        db.prepare(
          `
          INSERT INTO audit_logs (timestamp, requestId, tool, category, scope, durationMs, success, tokenEstimate)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `,
        ).run(now, "live-2", "new_tool", "write", "write", 15, 1, 75);
        reg.syncFromDb();
        expect(reg.getToolSnapshot().get("new_tool")?.calls).toBe(1);
        expect(reg.getToolSnapshot().get("old_tool")).toBeUndefined();
      } finally {
        reg.close();
        vi.restoreAllMocks();
      }
    });
  });

  describe("Token & Prometheus Formatting Hardening", () => {
    it("estimates ToolResponse output tokens once without double-counting content + structuredContent", () => {
      const structured = { success: true, rows: [{ id: 1, name: "alpha" }] };
      const mcpEnvelope = {
        content: [{ type: "text", text: JSON.stringify(structured) }],
        structuredContent: structured,
      };
      const expected = estimateToolOutputTokens(structured);
      const envelopeEstimate = estimateToolOutputTokens(mcpEnvelope);

      expect(expected).toBeGreaterThan(0);
      expect(envelopeEstimate).toBe(expected);
      expect(
        estimateToolOutputTokens({ content: [{ type: "text", text: "plain reply" }] }),
      ).toBeGreaterThan(0);
      expect(estimateToolOutputTokens("SELECT * FROM users")).toBeGreaterThan(0);
      expect(estimateToolOutputTokens(null)).toBeUndefined();
    });

    it("suppresses empty metric families and escapes Prometheus labels", () => {
      const emptyProm = formatPrometheus(metrics);
      expect(emptyProm).not.toContain("# HELP db_mcp_tool_calls_total");
      expect(emptyProm).not.toContain("# HELP db_mcp_resource_reads_total");
      expect(emptyProm).not.toContain("# HELP db_mcp_http_errors_total");
      expect(emptyProm).toContain("db_mcp_cache_hits_total 0");
      expect(emptyProm).toContain("db_mcp_uptime_seconds");

      metrics.recordToolCall('tool\\with"quotes\nline', 10, true, 5, 5);
      metrics.recordResourceRead('sqlite://res\\"one\ntwo');
      metrics.recordHttpError(403);

      const populated = formatPrometheus(metrics);
      expect(populated).toContain(
        'db_mcp_tool_calls_total{tool="tool\\\\with\\"quotes\\nline"} 1',
      );
      expect(populated).toContain(
        'db_mcp_resource_reads_total{resource="sqlite://res\\\\\\"one\\ntwo"} 1',
      );
      expect(populated).toContain('db_mcp_http_errors_total{status_code="403"} 1');
    });

    it("estimates fallback error output tokens when executeWithToolMetrics throws", async () => {
      const toolName = "thrown_metrics_tool";
      const before = globalMetrics.getToolSnapshot().get(toolName);
      const beforeCalls = before?.calls ?? 0;
      const beforeErrors = before?.errors ?? 0;
      const beforeOut = before?.outputTokens ?? 0;

      await expect(
        executeWithToolMetrics(toolName, { q: "SELECT 1" }, () =>
          Promise.reject(new Error("unexpected failure")),
        ),
      ).rejects.toThrow("unexpected failure");

      const after = globalMetrics.getToolSnapshot().get(toolName);
      expect(after?.calls).toBe(beforeCalls + 1);
      expect(after?.errors).toBe(beforeErrors + 1);
      expect(after?.outputTokens ?? 0).toBeGreaterThan(beforeOut);
    });

    it("skips zero-call pre-registered tools and unchanged call counts in flushToDb", () => {
      metrics.preRegisterTools(["idle_tool_a", "idle_tool_b"]);
      metrics.setSystemDb(systemDb);

      // Nothing called yet -> flush should insert 0 rows
      const flush = (): void => {
        (metrics as unknown as { flushToDb: () => void }).flushToDb();
      };
      flush();
      const db = systemDb.getDb();
      expect(
        (db.prepare("SELECT COUNT(*) as cnt FROM metrics_snapshots").get() as { cnt: number }).cnt,
      ).toBe(0);

      // Call one tool once -> flush writes 1 row
      metrics.recordToolCall("idle_tool_a", 12, true, 5, 10);
      flush();
      expect(
        (db.prepare("SELECT COUNT(*) as cnt FROM metrics_snapshots").get() as { cnt: number }).cnt,
      ).toBe(1);

      // Repeated flush with no new calls writes 0 additional rows
      flush();
      expect(
        (db.prepare("SELECT COUNT(*) as cnt FROM metrics_snapshots").get() as { cnt: number }).cnt,
      ).toBe(1);
    });

    it("does not count RequestHandlerExtra as input tokens for zero-schema withToolMetrics handlers", async () => {
      const zeroSchemaName = "zero_schema_probe_tool";
      const paramToolName = "param_schema_probe_tool";
      const zeroHandler = withToolMetrics(zeroSchemaName, () => ({
        content: [{ type: "text", text: "ok" }],
      }));
      const paramHandler = withToolMetrics(paramToolName, (_args: unknown) => ({
        content: [{ type: "text", text: "ok" }],
      }));

      const fakeExtra = {
        requestId: "req-extra-1",
        signal: new AbortController().signal,
        sessionId: "sess-12345",
      };

      const beforeZero = globalMetrics.getToolSnapshot().get(zeroSchemaName)?.inputTokens ?? 0;
      const beforeParam = globalMetrics.getToolSnapshot().get(paramToolName)?.inputTokens ?? 0;

      await zeroHandler(fakeExtra);
      await paramHandler({ query: "SELECT 1", longField: "abcdef" }, fakeExtra);

      const afterZero = globalMetrics.getToolSnapshot().get(zeroSchemaName)?.inputTokens ?? 0;
      const afterParam = globalMetrics.getToolSnapshot().get(paramToolName)?.inputTokens ?? 0;

      expect(afterZero - beforeZero).toBe(0);
      expect(afterParam - beforeParam).toBeGreaterThan(0);
    });

    it("detaches systemDb on close() so later syncFromDb or close() skips closed DB", () => {
      metrics.setSystemDb(systemDb);
      metrics.close();
      systemDb.close();

      expect(() => metrics.syncFromDb()).not.toThrow();
      expect(() => metrics.close()).not.toThrow();
      expect((metrics as unknown as { systemDb: unknown }).systemDb).toBeNull();
    });

    it("records template resource reads under bounded resource.uri instead of expanded URI", async () => {
      const templateUri = "sqlite://table/{tableName}/schema";
      let capturedHandler:
        | ((
            uri: URL,
            vars: Record<string, string | string[]>,
          ) => Promise<{ contents: { uri: string; mimeType: string; text: string }[] }>)
        | undefined;

      const fakeServer = {
        registerResource: (
          _name: string,
          _template: unknown,
          _meta: unknown,
          handler: typeof capturedHandler,
        ) => {
          capturedHandler = handler;
        },
      } as unknown as McpServer;

      const fakeAdapter = {
        createContext: () => ({ requestId: "req-res-1", timestamp: new Date() }),
      };

      registerResourceImpl(fakeAdapter, fakeServer, {
        name: "table_schema",
        uri: templateUri,
        description: "Table schema",
        mimeType: "application/json",
        handler: () => Promise.resolve({ columns: [] }),
      });

      const beforeTemplate =
        globalMetrics.getResourceSnapshot().get(templateUri)?.reads ?? 0;

      const expanded = "sqlite://table/arbitrary_user_input_123/schema";
      const out = await capturedHandler?.(new URL(expanded), {
        tableName: "arbitrary_user_input_123",
      });

      expect(out?.contents[0]?.uri).toBe(expanded);
      expect(globalMetrics.getResourceSnapshot().get(templateUri)?.reads).toBe(
        beforeTemplate + 1,
      );
      expect(globalMetrics.getResourceSnapshot().has(expanded)).toBe(false);
      vi.restoreAllMocks();
    });

    it("escapes carriage returns in Prometheus label values and advances syncFromDb watermark past malformed rows", () => {
      metrics.recordToolCall("tool\rname", 10, true, 0, 0);
      const prom = formatPrometheus(metrics);
      expect(prom).toContain('tool="tool\\rname"');

      metrics.setSystemDb(systemDb);
      const db = systemDb.getDb();
      // Insert a row with NULL durationMs (violates AuditSyncRowSchema) to verify watermark still advances
      db.exec(`
        PRAGMA ignore_check_constraints = ON;
        INSERT INTO audit_logs (timestamp, requestId, tool, category, scope, durationMs, success)
        VALUES ('2026-01-01T00:00:00Z', 'req-bad', 'bad_tool', 'read', 'read', 'NaN', 1);
      `);
      metrics.syncFromDb();
      const watermark = (metrics as unknown as { lastAuditLogId: number }).lastAuditLogId;
      expect(watermark).toBeGreaterThanOrEqual(1);
    });
  });
});
