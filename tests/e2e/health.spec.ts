import { test, expect } from "@playwright/test";
import { createClient, getBaseURL } from "./helpers.js";

test.describe("MCP HTTP Server API", () => {
  test("should return 200 OK from /health endpoint", async ({ request }) => {
    const response = await request.get("/health");
    expect(response.status()).toBe(200);

    const body = await response.json();
    expect(body).toHaveProperty("status", "healthy");
    expect(body).toHaveProperty("timestamp");
    // Timestamp should be a valid ISO string
    expect(new Date(body.timestamp).toISOString()).toBe(body.timestamp);
  });

  test("should accept MCP initialization request on /mcp", async ({
    request,
  }) => {
    const response = await request.post("/mcp", {
      headers: {
        Accept: "application/json, text/event-stream",
      },
      data: {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: {
            name: "playwright-test",
            version: "1.0.0",
          },
        },
      },
    });

    expect(response.status()).toBe(200);
    // Session ID should be returned in response headers
    const sessionId = response.headers()["mcp-session-id"];
    expect(sessionId).toBeDefined();
    expect(typeof sessionId).toBe("string");
    expect(sessionId!.length).toBeGreaterThan(0);
  });

  test("server_info, server_health, and list_adapters return valid built-in payloads", async ({}, testInfo) => {
    const client = await createClient(getBaseURL(testInfo));
    try {
      const parseRaw = (res: Awaited<ReturnType<typeof client.callTool>>): unknown => {
        const text = (res.content as { type: string; text?: string }[])[0]?.text ?? "";
        expect(text.length).toBeGreaterThan(0);
        return JSON.parse(text) as unknown;
      };

      const info = parseRaw(
        await client.callTool({ name: "server_info", arguments: {} }),
      ) as Record<string, unknown>;
      expect(info.name).toBe("db-mcp");
      expect(typeof info.version).toBe("string");
      expect(Array.isArray(info.adapters)).toBe(true);

      const health = parseRaw(
        await client.callTool({ name: "server_health", arguments: {} }),
      ) as Record<string, unknown>;
      expect(health.server).toBe("healthy");
      expect(typeof health.adapters).toBe("object");

      const adapters = parseRaw(
        await client.callTool({ name: "list_adapters", arguments: {} }),
      ) as Record<string, unknown>[];
      expect(Array.isArray(adapters)).toBe(true);
      expect(adapters.length).toBeGreaterThan(0);
      expect(typeof adapters[0]?.type).toBe("string");
    } finally {
      await client.close();
    }
  });
});
