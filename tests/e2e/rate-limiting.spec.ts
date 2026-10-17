/**
 * E2E Tests: Rate Limiting
 *
 * Tests the built-in rate limiter by launching servers with very
 * low rate limits and verifying 429 behavior, Retry-After headers,
 * and health endpoint exemption.
 *
 * Each test spawns its own server process to control MCP_RATE_LIMIT_MAX.
 */

import { test, expect } from "@playwright/test";
import { startServer, stopServer } from "./helpers.js";

const RATE_PORT_1 = 3008;
const RATE_PORT_2 = 3009;
const RATE_PORT_3 = 3010;

test.describe("Rate Limiting", () => {
  test.beforeAll(async () => {
    await Promise.all([
      startServer(RATE_PORT_1, ["--rate-limit-max", "5"]),
      startServer(RATE_PORT_2, ["--rate-limit-max", "3"]),
      startServer(RATE_PORT_3, ["--rate-limit-max", "2"]),
    ]);
  });

  test.afterAll(async () => {
    await Promise.all([
      stopServer(RATE_PORT_1),
      stopServer(RATE_PORT_2),
      stopServer(RATE_PORT_3),
    ]);
  });

  test("should return 429 after exceeding rate limit", async () => {
    const base = `http://127.0.0.1:${RATE_PORT_1}`;
    // Send 5 requests (within limit)
    for (let i = 0; i < 5; i++) {
      const res = await fetch(`${base}/mcp`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: i + 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-03-26",
            capabilities: {},
            clientInfo: { name: "rate-test", version: "1.0" },
          },
        }),
      });
      // These should succeed (200 or 400 for non-init, but not 429)
      expect(res.status).not.toBe(429);
    }

    // 6th request should be rate-limited
    const limitedResponse = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 99,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "rate-test", version: "1.0" },
        },
      }),
    });

    expect(limitedResponse.status).toBe(429);
  });

  test("should include Retry-After header on 429", async () => {
    const base = `http://127.0.0.1:${RATE_PORT_2}`;
    // Exhaust the limit
    for (let i = 0; i < 3; i++) {
      await fetch(`${base}/mcp`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: i + 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-03-26",
            capabilities: {},
            clientInfo: { name: "retry-test", version: "1.0" },
          },
        }),
      });
    }

    // Next request should be 429 with Retry-After
    const response = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 99,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "retry-test", version: "1.0" },
        },
      }),
    });

    expect(response.status).toBe(429);
    const retryAfter = response.headers.get("retry-after");
    expect(retryAfter).toBeDefined();
    expect(Number(retryAfter)).toBeGreaterThan(0);
  });

  test("should exempt /health from rate limiting", async () => {
    const base = `http://127.0.0.1:${RATE_PORT_3}`;
    // Exhaust rate limit
    for (let i = 0; i < 2; i++) {
      await fetch(`${base}/mcp`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: i + 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-03-26",
            capabilities: {},
            clientInfo: { name: "health-test", version: "1.0" },
          },
        }),
      });
    }

    // /health should still work
    const healthResponse = await fetch(`${base}/health`);
    expect(healthResponse.status).toBe(200);
    const body = (await healthResponse.json()) as { status: string };
    expect(body).toHaveProperty("status", "healthy");

    // But /mcp should be 429
    const mcpResponse = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 99,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "health-test", version: "1.0" },
        },
      }),
    });
    expect(mcpResponse.status).toBe(429);
  });
});
