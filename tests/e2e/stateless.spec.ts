/**
 * E2E Tests: Stateless HTTP Mode
 *
 * Tests the --stateless mode behavior. Uses a test-local server
 * on port 3002 to avoid conflicting with the main webServer.
 */

import { test, expect } from "@playwright/test";
import { type ChildProcess, spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

let STATELESS_PORT = 3002;
let STATELESS_BASE = `http://localhost:${STATELESS_PORT}`;

let serverProcess: ChildProcess | null = null;

async function startStatelessServer(isNative: boolean = false): Promise<void> {
  STATELESS_PORT = isNative ? 3022 : 3002;
  STATELESS_BASE = `http://localhost:${STATELESS_PORT}`;
  serverProcess = spawn(
    "node",
    [
      "dist/cli.js",
      "--transport",
      "http",
      "--port",
      String(STATELESS_PORT),
      "--sqlite",
      "./test-e2e-stateless.db",
      "--stateless",
      "--tool-filter",
      "starter",
      "--no-auth-enforcement",
    ],
    {
      cwd: process.cwd(),
      stdio: "pipe",
      env: {
        ...process.env,
        FORCE_IN_MEMORY_RATE_LIMIT: "true",
        NODE_ENV: "test",
          ALLOWED_IO_ROOTS: process.cwd(),
      },
    },
  );

  const maxAttempts = 30;
  for (let i = 0; i < maxAttempts; i++) {
    try {
      const res = await fetch(`${STATELESS_BASE}/health`);
      if (res.ok) return;
    } catch {
      // Server not ready yet
    }
    await delay(500);
  }
  throw new Error("Stateless server did not start within timeout");
}

function stopStatelessServer(): void {
  if (serverProcess) {
    serverProcess.kill("SIGTERM");
    serverProcess = null;
  }
}

test.describe("Stateless HTTP Mode", () => {
  test.beforeAll(async ({}, testInfo) => {
    const isNative = testInfo.project.name === "native";
    await startStatelessServer(isNative);
  });

  test.afterAll(() => {
    stopStatelessServer();
  });

  test("POST /mcp should accept requests without session ID (stateless)", async () => {
    const response = await fetch(`${STATELESS_BASE}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "stateless-test", version: "1.0" },
        },
      }),
    });

    expect(response.status).toBe(200);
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
