import { test, expect } from "@playwright/test";
import { startServer, stopServer } from "./helpers.js";

test.describe("HTTP Transport Security & Limits", () => {
  test("should return 404 Not Found for unknown endpoints", async ({
    request,
  }) => {
    const response = await request.get("/non-existent-path");
    expect(response.status()).toBe(404);

    const body = await response.json();
    expect(body).toHaveProperty("error", "Not found");
  });

  test("should return 413 Payload Too Large for excessive POST bodies", async ({
    request,
  }) => {
    // Generate a payload over 1MB (1048576 bytes)
    const bulkyData = "A".repeat(1024 * 1025); // ~1.025 MB string

    // We send this to /mcp which accepts POSTs
    const response = await request.post("/mcp", {
      headers: {
        Accept: "application/json, text/event-stream",
      },
      data: {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          testData: bulkyData,
        },
      },
    });

    // Express 5 enforces the body size limit via express.json({ limit })
    expect(response.status()).toBe(413);
  });

  test("should inject security headers on responses", async ({ request }) => {
    const response = await request.get("/health");
    expect(response.status()).toBe(200);

    const headers = response.headers();
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["x-frame-options"]).toBe("DENY");
    expect(headers["cache-control"]).toBe(
      "no-store, no-cache, must-revalidate",
    );
    expect(headers["content-security-policy"]).toBe(
      "default-src 'none'; frame-ancestors 'none'",
    );
    expect(headers["permissions-policy"]).toBe(
      "camera=(), microphone=(), geolocation=()",
    );
  });

  test("should respond correctly to CORS preflight OPTIONS requests", async ({
    request,
  }) => {
    const response = await request.fetch("/mcp", {
      method: "OPTIONS",
    });

    // Preflight returns 204 No Content
    expect(response.status()).toBe(204);
  });

  test("should not expose detailed fields in /health to unauthenticated clients", async ({
    request,
  }) => {
    const response = await request.get("/health");
    expect(response.status()).toBe(200);

    const body = await response.json();
    // Auth-gated fields should NOT be present without authentication
    expect(body).toHaveProperty("status", "healthy");
    expect(body).toHaveProperty("timestamp");
    expect(body).not.toHaveProperty("oauth");
    expect(body).not.toHaveProperty("mode");
    expect(body).not.toHaveProperty("activeSessions");
  });

  test("should ignore X-Forwarded-For for rate limiting when trustProxy is not enabled", async ({
    request,
  }) => {
    // Send two rate-limited POST /mcp requests with distinct X-Forwarded-For IPs.
    // Because trustProxy defaults to false, both map to the same socket IP and decrement the same counter.
    const r1 = await request.post("/mcp", {
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "X-Forwarded-For": "1.2.3.4",
      },
      data: {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "xff-test-1", version: "1.0" },
        },
      },
    });
    const r2 = await request.post("/mcp", {
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "X-Forwarded-For": "5.6.7.8",
      },
      data: {
        jsonrpc: "2.0",
        id: 2,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "xff-test-2", version: "1.0" },
        },
      },
    });

    const rem1 = Number(r1.headers()["ratelimit-remaining"]);
    const rem2 = Number(r2.headers()["ratelimit-remaining"]);
    expect(Number.isFinite(rem1)).toBe(true);
    expect(Number.isFinite(rem2)).toBe(true);
    expect(rem2).toBeLessThan(rem1);
  });

  test("should set Referrer-Policy header to no-referrer", async ({
    request,
  }) => {
    const response = await request.get("/health");
    expect(response.status()).toBe(200);

    const headers = response.headers();
    expect(headers["referrer-policy"]).toBe("no-referrer");
  });

  test("should not include CORS Allow-Origin header by default (deny-all)", async ({
    request,
  }) => {
    const response = await request.get("/health");
    const headers = response.headers();

    // Default CORS origins is [] (deny-all) — no Allow-Origin header sent
    expect(headers["access-control-allow-origin"]).toBeUndefined();

    // Allow-Methods and Expose-Headers are always set regardless of origin match
    expect(headers["access-control-allow-methods"]).toContain("POST");
    expect(headers["access-control-allow-methods"]).toContain("GET");
    expect(headers["access-control-expose-headers"]).toContain(
      "mcp-session-id",
    );
  });

  test("should not set HSTS header by default (opt-in only)", async ({
    request,
  }) => {
    const response = await request.get("/health");
    expect(response.status()).toBe(200);

    const headers = response.headers();
    expect(headers["strict-transport-security"]).toBeUndefined();
  });

  test("should include HSTS header when --enable-hsts is configured", async () => {
    const HSTS_PORT = 3006;

    await startServer(HSTS_PORT, ["--enable-hsts"], "hsts");

    try {
      const response = await fetch(`http://127.0.0.1:${HSTS_PORT}/health`);
      expect(response.status).toBe(200);

      const hsts = response.headers.get("strict-transport-security");
      expect(hsts).toBeDefined();
      expect(hsts).toContain("max-age=");
      expect(hsts).toContain("includeSubDomains");
    } finally {
      await stopServer(HSTS_PORT);
    }
  });

  test("should fail to start HTTP server if ALLOWED_IO_ROOTS is omitted", async ({}, testInfo) => {
    const { spawn } = await import("node:child_process");
    const isNative = testInfo.project.name === "native";
    const portStr = isNative ? "3027" : "3007";

    // Copy process.env but explicitly omit ALLOWED_IO_ROOTS (case-insensitively on Windows)
    const env = { ...process.env };
    for (const key of Object.keys(env)) {
      if (key.toLowerCase() === "allowed_io_roots") {
        delete env[key];
      }
    }
    env.FORCE_IN_MEMORY_RATE_LIMIT = "true";

    const serverProcess = spawn(
      "node",
      [
        "dist/cli.js",
        "--transport",
        "http",
        "--port",
        portStr,
        "--sqlite-native",
        ":memory:",
        "--config",
        ".test-output/empty-config.json",
      ],
      { cwd: process.cwd(), env, stdio: "ignore" },
    );

    const exitCode = await new Promise<number | null>((resolve, reject) => {
      // Safety timeout in case it actually starts (which is a test failure)
      const timer = setTimeout(() => {
        serverProcess.kill();
        resolve(-1);
      }, 45_000);
      timer.unref();

      serverProcess.once("exit", (code) => {
        clearTimeout(timer);
        resolve(code);
      });
      serverProcess.once("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    // Should hard-fail with exit code 1
    expect(exitCode).toBe(1);
  });
});
