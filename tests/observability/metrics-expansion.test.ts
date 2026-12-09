import { describe, it, expect, beforeEach, afterEach } from "vitest";
import express from "express";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import {
  MetricsRegistry,
  metrics as globalMetrics,
} from "../../src/observability/metrics.js";
import { SystemDb } from "../../src/observability/system-db.js";
import {
  ErrorCategory,
  VALID_ERROR_CATEGORIES,
  normalizeErrorCategory,
} from "../../src/observability/types.js";
import { formatPrometheus } from "../../src/observability/prometheus.js";
import {
  classifyThrownError,
  createAuditInterceptor,
  executeWithToolMetrics,
  extractToolFailure,
} from "../../src/audit/interceptor.js";
import { AuditLogger } from "../../src/audit/logger.js";
import { InsufficientScopeError } from "../../src/auth/errors.js";
import { runWithAuthContext } from "../../src/auth/auth-context.js";
import {
  ValidationError,
  TimeoutError,
  RateLimitError,
} from "../../src/utils/errors/index.js";
import { registerResourceImpl } from "../../src/adapters/registration/resources.js";
import { registerObservabilityResources } from "../../src/server/registration/observability-resources.js";
import { registerHelpResources } from "../../src/server/registration/help-resources.js";
import { registerAuditResource } from "../../src/server/registration/audit-tools/resource.js";
import { parseToolFilter } from "../../src/filtering/tool-filter.js";
import { checkRedisRateLimitCount } from "../../src/codemode/security-redis.js";
import { CodeModeSecurityManager } from "../../src/codemode/security.js";
import {
  configureBaseHttpMiddleware,
  configureJsonBodyParser,
} from "../../src/transports/http/transport-helpers.js";
import type { HttpTransportState } from "../../src/transports/http/types.js";

function countTypeHeaders(promText: string): number {
  return promText.split("\n").filter((line) => line.startsWith("# TYPE ")).length;
}

describe("Observability Metrics Expansion (20 -> 31 Metrics)", () => {
  let registry: MetricsRegistry;
  let systemDb: SystemDb;

  beforeEach(async () => {
    registry = new MetricsRegistry();
    systemDb = new SystemDb({ dbPath: ":memory:" });
    await systemDb.init();
  });

  afterEach(() => {
    registry.close();
    systemDb.close();
  });

  it("accumulates totalDurationMs, lazy errorCategories, and allowlist fallback", () => {
    expect(VALID_ERROR_CATEGORIES.size).toBe(12);
    expect(normalizeErrorCategory("unbounded_user_input")).toBe(
      ErrorCategory.INTERNAL,
    );

    registry.recordToolCall("sqlite_read_query", 125, true, 10, 20);
    registry.recordToolCall(
      "sqlite_read_query",
      75,
      false,
      5,
      15,
      ErrorCategory.VALIDATION,
    );
    registry.recordToolCall(
      "sqlite_read_query",
      50,
      false,
      5,
      15,
      "malicious_label" as ErrorCategory,
    );

    const summary = registry.getToolSnapshot().get("sqlite_read_query");
    expect(summary?.calls).toBe(3);
    expect(summary?.errors).toBe(2);
    expect(summary?.totalDurationMs).toBe(250);
    expect(summary?.errorCategories).toEqual({
      validation: 1,
      internal: 1,
    });

    const prom = formatPrometheus(registry);
    expect(prom).toContain(
      'db_mcp_tool_duration_seconds_total{tool="sqlite_read_query"} 0.25',
    );
    expect(prom).toContain(
      'db_mcp_tool_errors_by_category_total{tool="sqlite_read_query",category="validation"} 1',
    );
    expect(prom).toContain(
      'db_mcp_tool_errors_by_category_total{tool="sqlite_read_query",category="internal"} 1',
    );
  });

  it("suppresses empty # TYPE headers and emits 29 idle / 30 post-403 / 31 full metric families", () => {
    registry.preRegisterTools(["sqlite_list_tables"]);
    registry.preRegisterResources(["sqlite://tables"]);

    const idleProm = formatPrometheus(registry);
    expect(countTypeHeaders(idleProm)).toBe(29);
    expect(idleProm).not.toContain(
      "# TYPE db_mcp_tool_errors_by_category_total",
    );
    expect(idleProm).not.toContain("# TYPE db_mcp_http_errors_total");
    expect(idleProm).toContain("nodejs_active_requests_total ");
    expect(idleProm).toContain('db_mcp_server_info{version="');
    expect(idleProm).toContain('adapter="none"');

    registry.recordHttpError(403);
    const postHttpErrProm = formatPrometheus(registry);
    expect(countTypeHeaders(postHttpErrProm)).toBe(30);

    registry.recordToolCall(
      "sqlite_list_tables",
      12,
      false,
      0,
      10,
      ErrorCategory.AUTHORIZATION,
    );
    const fullProm = formatPrometheus(registry);
    expect(countTypeHeaders(fullProm)).toBe(31);
  });

  it("persists and restores total_duration_ms across SystemDb restarts and upgrades legacy rows cleanly", async () => {
    registry.setSystemDb(systemDb);
    registry.recordToolCall("sqlite_write_query", 420, true, 12, 18);
    registry.recordToolCall("sqlite_write_query", 80, true, 8, 12);
    (registry as unknown as { flushToDb: () => void }).flushToDb();

    const reloaded = new MetricsRegistry();
    reloaded.setSystemDb(systemDb);
    try {
      const snap = reloaded.getToolSnapshot().get("sqlite_write_query");
      expect(snap?.calls).toBe(2);
      expect(snap?.totalDurationMs).toBe(500);
      expect(formatPrometheus(reloaded)).toContain(
        'db_mcp_tool_duration_seconds_total{tool="sqlite_write_query"} 0.5',
      );
    } finally {
      reloaded.close();
    }

    // Verify legacy v3 schema upgrade on a real in-memory SQLite DB
    const legacyDb = new SystemDb({ dbPath: ":memory:" });
    await legacyDb.init();
    try {
      const raw = legacyDb.getDb();
      raw.exec(`
        DROP INDEX IF EXISTS idx_metrics_snapshots_tool_cov;
        DROP TABLE metrics_snapshots;
        CREATE TABLE metrics_snapshots (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          timestamp TEXT NOT NULL,
          tool TEXT NOT NULL,
          calls INTEGER NOT NULL,
          errors INTEGER NOT NULL,
          p50 INTEGER NOT NULL,
          p95 INTEGER NOT NULL,
          p99 INTEGER NOT NULL,
          tokens INTEGER NOT NULL,
          inputTokens INTEGER,
          outputTokens INTEGER
        );
        CREATE INDEX idx_metrics_snapshots_tool_cov ON metrics_snapshots(tool, calls, errors, tokens, inputTokens, outputTokens);
        INSERT INTO metrics_snapshots (timestamp, tool, calls, errors, p50, p95, p99, tokens, inputTokens, outputTokens)
        VALUES ('2026-01-01T00:00:00Z', 'legacy_tool', 4, 1, 10, 20, 30, 100, 30, 70);
        PRAGMA user_version = 3;
      `);

      // Re-run private initializeSchema on the v3 DB to verify live SQLite migration
      (
        legacyDb as unknown as { initializeSchema: (db: unknown) => void }
      ).initializeSchema(raw);
      expect(raw.pragma("user_version", { simple: true })).toBe(4);

      const migratedReg = new MetricsRegistry();
      migratedReg.setSystemDb(legacyDb);
      try {
        const legacySnap = migratedReg.getToolSnapshot().get("legacy_tool");
        expect(legacySnap?.calls).toBe(4);
        expect(legacySnap?.totalDurationMs).toBe(0);
      } finally {
        migratedReg.close();
      }
    } finally {
      legacyDb.close();
    }
  });

  it("classifies InsufficientScopeError before DbMcpError and records categories in both executeWithToolMetrics and interceptor", async () => {
    expect(classifyThrownError(new InsufficientScopeError("admin", ["read"]))).toBe(
      ErrorCategory.AUTHORIZATION,
    );
    expect(classifyThrownError(new ValidationError("bad arg", "BAD_ARG"))).toBe(
      ErrorCategory.VALIDATION,
    );
    expect(classifyThrownError(new TimeoutError("slow", "SLOW"))).toBe(
      ErrorCategory.TIMEOUT,
    );
    expect(classifyThrownError(new RateLimitError("burst", "BURST"))).toBe(
      ErrorCategory.RATE_LIMIT,
    );

    const zodResult = z.object({ limit: z.number() }).safeParse({ limit: "x" });
    expect(zodResult.success).toBe(false);
    if (!zodResult.success) {
      expect(classifyThrownError(zodResult.error)).toBe(
        ErrorCategory.VALIDATION,
      );
    }

    expect(
      extractToolFailure({
        structuredContent: {
          success: false,
          error: "denied",
          category: "authorization",
        },
        isError: true,
      }).category,
    ).toBe(ErrorCategory.AUTHORIZATION);

    const directTool = "cat_probe_direct";
    await expect(
      executeWithToolMetrics(directTool, {}, () =>
        Promise.reject(new InsufficientScopeError("admin", ["read"])),
      ),
    ).rejects.toThrow(InsufficientScopeError);
    expect(
      globalMetrics.getToolSnapshot().get(directTool)?.errorCategories[
        "authorization"
      ],
    ).toBe(1);

    const auditLogger = new AuditLogger(
      { enabled: false, logPath: "stderr", redact: true, auditReads: false },
      null,
    );
    const interceptor = createAuditInterceptor(auditLogger);
    const interceptedTool = "cat_probe_intercepted";
    await interceptor.around(interceptedTool, {}, "req-cat-1", () =>
      Promise.resolve({
        success: false,
        error: "invalid syntax",
        category: "query",
      }),
    );
    expect(
      globalMetrics.getToolSnapshot().get(interceptedTool)?.errorCategories[
        "query"
      ],
    ).toBe(1);
  });

  it("records UTF-8 readBytes across all 4 resource registration files and skips scope-denied reads", async () => {
    const handlers = new Map<
      string,
      (uri: URL, vars: Record<string, string | string[]>) => Promise<{
        contents: { uri: string; mimeType: string; text: string }[];
      }>
    >();
    const fakeServer = {
      registerResource: (
        name: string,
        _uriOrTemplate: unknown,
        _meta: unknown,
        handler: (
          uri: URL,
          vars: Record<string, string | string[]>,
        ) => Promise<{
          contents: { uri: string; mimeType: string; text: string }[];
        }>,
      ) => {
        handlers.set(name, handler);
      },
    } as unknown as McpServer;

    // 1. Adapter resource
    registerResourceImpl(
      {
        createContext: () => ({
          requestId: "req-r1",
          timestamp: new Date(),
        }),
      },
      fakeServer,
      {
        name: "adapter_res",
        uri: "sqlite://test-bytes",
        description: "Test",
        mimeType: "text/plain",
        handler: () => Promise.resolve("héllo"),
      },
    );

    // 2. sqlite://metrics
    registerObservabilityResources(fakeServer);

    // 3. sqlite://help & sqlite://help/core
    registerHelpResources(fakeServer, parseToolFilter("core"));

    // 4. sqlite://audit
    const auditLogger = new AuditLogger(
      { enabled: true, logPath: ":memory:", redact: true, auditReads: true },
      systemDb,
    );
    await auditLogger.init();
    registerAuditResource(fakeServer, auditLogger, null);

    const beforeBytes = new Map<string, number>();
    for (const uri of [
      "sqlite://test-bytes",
      "sqlite://metrics",
      "sqlite://help",
      "sqlite://help/core",
      "sqlite://audit",
    ]) {
      beforeBytes.set(
        uri,
        globalMetrics.getResourceSnapshot().get(uri)?.readBytes ?? 0,
      );
    }

    await handlers.get("adapter_res")?.(new URL("sqlite://test-bytes"), {});
    await handlers.get("sqlite_metrics")?.(new URL("sqlite://metrics"), {});
    await handlers.get("sqlite_help")?.(new URL("sqlite://help"), {});
    await handlers.get("sqlite_help_core")?.(new URL("sqlite://help/core"), {});
    await handlers.get("sqlite_audit")?.(new URL("sqlite://audit"), {});

    expect(
      (globalMetrics.getResourceSnapshot().get("sqlite://test-bytes")
        ?.readBytes ?? 0) - (beforeBytes.get("sqlite://test-bytes") ?? 0),
    ).toBe(Buffer.byteLength("héllo", "utf8"));
    for (const uri of [
      "sqlite://metrics",
      "sqlite://help",
      "sqlite://help/core",
      "sqlite://audit",
    ]) {
      expect(
        (globalMetrics.getResourceSnapshot().get(uri)?.readBytes ?? 0) -
          (beforeBytes.get(uri) ?? 0),
      ).toBeGreaterThan(0);
    }

    // Scope-denied read must NOT increment reads or readBytes
    const afterAllowed =
      globalMetrics.getResourceSnapshot().get("sqlite://test-bytes")
        ?.readBytes ?? 0;
    await expect(
      runWithAuthContext(
        { authenticated: true, scopes: [] },
        () =>
          handlers.get("adapter_res")?.(new URL("sqlite://test-bytes"), {}) ??
          Promise.resolve(undefined),
      ),
    ).rejects.toThrow(InsufficientScopeError);
    expect(
      globalMetrics.getResourceSnapshot().get("sqlite://test-bytes")?.readBytes,
    ).toBe(afterAllowed);
  });

  it("tracks dual-source Redis connection state, Lua P95 latency, fallback/rejections, and immutable server_info", async () => {
    registry.setRedisConnected("http", true);
    registry.setRedisConnected("codemode", true);
    expect(registry.getRedisSnapshot().connected).toBe(true);

    // Disconnecting one source must NOT clobber the active sibling source
    registry.setRedisConnected("codemode", false);
    expect(registry.getRedisSnapshot().connected).toBe(true);
    registry.setRedisConnected("http", false);
    expect(registry.getRedisSnapshot().connected).toBe(false);

    registry.recordRedisLuaEvalLatency(0.4);
    registry.recordRedisLuaEvalLatency(1.2);
    expect(registry.getRedisSnapshot().luaEvalP95).toBeGreaterThan(0.4);

    // Code Mode Lua eval records latency into global metrics
    const fakeRedisClient = {
      isOpen: true,
      on: () => undefined,
      incr: () => Promise.resolve(1),
      pExpire: () => Promise.resolve(true),
      eval: () => Promise.resolve(1),
      get: () => Promise.resolve("1"),
      quit: () => Promise.resolve("OK"),
    };
    await expect(
      checkRedisRateLimitCount(fakeRedisClient, "client-1", 5),
    ).resolves.toBe(true);

    // Pure in-memory Code Mode rate limit (no REDIS_URL) must NOT increment redis fallback/exceeded
    const prevEnv = process.env["REDIS_URL"];
    delete process.env["REDIS_URL"];
    const sec = new CodeModeSecurityManager({ maxExecutionsPerMinute: 1 });
    try {
      const beforeRedis = globalMetrics.getRedisSnapshot();
      expect(await sec.checkRateLimit("local-dev")).toBe(true);
      expect(await sec.checkRateLimit("local-dev")).toBe(false);
      const afterRedis = globalMetrics.getRedisSnapshot();
      expect(afterRedis.fallbackToMemory).toBe(beforeRedis.fallbackToMemory);
      expect(afterRedis.rateLimitExceeded).toBe(beforeRedis.rateLimitExceeded);
    } finally {
      await sec.close();
      if (prevEnv !== undefined) {
        process.env["REDIS_URL"] = prevEnv;
      }
    }

    // Write-once serverInfo adapter label
    expect(registry.getServerInfoSnapshot().adapter).toBe("none");
    registry.setServerInfo("native");
    expect(registry.getServerInfoSnapshot().adapter).toBe("native");
    registry.setServerInfo("wasm");
    expect(registry.getServerInfoSnapshot().adapter).toBe("native");
  });

  it("accumulates HTTP RX/TX bytes across JSON POST and chunked SSE responses without breaking express.json()", async () => {
    const app = express();
    const state: HttpTransportState = {
      config: {
        port: 0,
        oauth: {
          enabled: false,
          authorizationServerUrl: "",
          audience: "db-mcp",
        },
      },
      app,
      httpServer: null,
      transports: new Map(),
      sessionServers: new Map(),
      sessionOwners: new Map(),
      sessionLastActivity: new Map(),
      sessionCreatedAt: new Map(),
      sessionLocks: new Map(),
      statelessTransport: null,
      resourceServer: null,
      authServerDiscovery: null,
      tokenValidator: null,
      mcpServer: null,
    };

    configureBaseHttpMiddleware(state);
    configureJsonBodyParser(state);

    app.post("/echo", (req, res) => {
      res.json({ echoed: req.body as unknown });
    });
    app.get("/sse", (_req, res) => {
      res.setHeader("Content-Type", "text/event-stream");
      res.write("data: chunk-one\n\n");
      res.end("data: chunk-two\n\n");
    });

    const server = http.createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${String(port)}`;

    try {
      const before = globalMetrics.getHttpTrafficSnapshot();
      const postBody = JSON.stringify({ query: "SELECT 1", params: [42] });
      const postRes = await fetch(`${baseUrl}/echo`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: postBody,
      });
      expect(postRes.status).toBe(200);
      const parsedJson = (await postRes.json()) as {
        echoed: { query: string; params: number[] };
      };
      expect(parsedJson.echoed).toEqual({ query: "SELECT 1", params: [42] });

      const afterPost = globalMetrics.getHttpTrafficSnapshot();
      expect(afterPost.rxBytes - before.rxBytes).toBeGreaterThanOrEqual(
        Buffer.byteLength(postBody, "utf8"),
      );
      expect(afterPost.txBytes - before.txBytes).toBeGreaterThan(0);

      const sseRes = await fetch(`${baseUrl}/sse`);
      const sseText = await sseRes.text();
      expect(sseText).toBe("data: chunk-one\n\ndata: chunk-two\n\n");

      const afterSse = globalMetrics.getHttpTrafficSnapshot();
      expect(afterSse.txBytes - afterPost.txBytes).toBe(
        Buffer.byteLength(sseText, "utf8"),
      );
    } finally {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    }
  });
});
