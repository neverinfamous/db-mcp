/**
 * E2E Tests: Stateless HTTP Mode
 *
 * Tests the --stateless mode behavior. Uses a test-local server
 * on port 3002 to avoid conflicting with the main webServer.
 */

import { test, expect } from "@playwright/test";
import { startServer, stopServer } from "./helpers.js";

const STATELESS_PORT = 3002;
const STATELESS_BASE = `http://127.0.0.1:${STATELESS_PORT}`;

test.describe("Stateless HTTP Mode", () => {
  test.beforeAll(async () => {
    await startServer(STATELESS_PORT, ["--stateless"], "stateless");
  });

  test.afterAll(async () => {
    await stopServer(STATELESS_PORT);
  });

  test("POST /mcp should handle consecutive requests without session ID (stateless)", async () => {
    const initPayload = {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "stateless-test", version: "1.0" },
      },
    };
    const headers = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    };

    const first = await fetch(`${STATELESS_BASE}/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify(initPayload),
    });
    expect(first.status).toBe(200);

    const second = await fetch(`${STATELESS_BASE}/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify({ ...initPayload, id: 2 }),
    });
    expect(second.status).toBe(200);
  });

  test("GET /mcp should return 405 (SSE not available in stateless)", async () => {
    const response = await fetch(`${STATELESS_BASE}/mcp`);

    expect(response.status).toBe(405);
    const body = (await response.json()) as {
      error: { message: string };
    };
    expect(body.error).toHaveProperty(
      "message",
      "SSE streaming not available in stateless mode",
    );
  });

  test("DELETE /mcp should return 204 (no-op in stateless)", async () => {
    const response = await fetch(`${STATELESS_BASE}/mcp`, {
      method: "DELETE",
    });

    expect(response.status).toBe(204);
  });



  test("/health should still work in stateless mode", async () => {
    const response = await fetch(`${STATELESS_BASE}/health`);
    expect(response.status).toBe(200);

    const body = (await response.json()) as { status: string };
    expect(body).toHaveProperty("status", "healthy");
  });
});
