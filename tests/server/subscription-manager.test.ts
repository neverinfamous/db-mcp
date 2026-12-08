import { describe, it, expect, vi } from "vitest";
import type { McpServer } from "@modelcontextprotocol/server";
import { SubscriptionManager } from "../../src/server/subscription-manager.js";
import type { McpServerConfig } from "../../src/types/index.js";

function captureSubscribeHandler(config: McpServerConfig) {
  const handlers = new Map<unknown, (req: unknown, extra: unknown) => unknown>();
  const fakeMcpServer = {
    server: {
      setRequestHandler: vi.fn((schema: unknown, fn: (req: unknown, extra: unknown) => unknown) => {
        handlers.set(schema, fn);
      }),
    },
  } as unknown as McpServer;
  const manager = new SubscriptionManager(fakeMcpServer);
  manager.registerHandlers(config);
  return {
    manager,
    callSubscribe: async (uri: string, extra: Record<string, unknown> = {}) => {
      const handler = Array.from(handlers.values())[0];
      if (!handler) throw new Error("Subscribe handler not registered");
      return await handler({ params: { uri } }, extra);
    },
  };
}

describe("SubscriptionManager hardening", () => {
  it("rejects subscribe/unsubscribe in statelessHttp mode", async () => {
    const { manager, callSubscribe } = captureSubscribeHandler({
      name: "test",
      version: "1.0.0",
      transport: "http",
      statelessHttp: true,
      databases: [],
    });

    await expect(
      callSubscribe("sqlite://health", {
        requestInfo: { headers: { "mcp-session-id": "spoofed-session" } },
      }),
    ).rejects.toThrow("Resource subscriptions are not supported in stateless HTTP mode");
    expect(manager.hasSubscribers("sqlite://health")).toBe(false);
  });

  it("rejects control characters in table schema URIs", async () => {
    const { callSubscribe } = captureSubscribeHandler({
      name: "test",
      version: "1.0.0",
      transport: "stdio",
      databases: [],
    });

    await expect(
      callSubscribe("sqlite://table/users\r\n/schema"),
    ).rejects.toThrow("Resource URI is not subscribable");
  });

  it("rejects invalid, wildcard, traversal, and internal table URIs on subscribe", async () => {
    const { manager, callSubscribe } = captureSubscribeHandler({
      name: "test",
      version: "1.0.0",
      transport: "stdio",
      databases: [],
    });

    const invalidUris = [
      "sqlite://table/sqlite_master/schema",
      "sqlite://table/temp.users/schema",
      "sqlite://table/%22main.sqlite_master%22/schema",
      "sqlite://table/_mcp_audit/schema",
      "sqlite://table/%20/schema",
      "sqlite://table/*/schema",
      "sqlite://table/..%2Ffoo/schema",
      "sqlite://table/%ZZ/schema",
    ];
    for (const uri of invalidUris) {
      await expect(callSubscribe(uri)).rejects.toThrow(
        "Resource URI is not subscribable",
      );
    }

    await expect(callSubscribe("sqlite://table/users/schema")).resolves.toEqual(
      {},
    );
    expect(manager.hasSubscribers("sqlite://table/users/schema")).toBe(true);
  });
});
