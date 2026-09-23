import { test, expect } from "@playwright/test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ResourceUpdatedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { randomUUID } from "node:crypto";
import { getBaseURL } from "./helpers.js";

test.describe.configure({ mode: "serial" });

test.describe("E2E MCP Subscriptions", () => {
  let client: Client;
  let receivedNotifications: string[] = [];

  test.beforeAll(async ({}, testInfo) => {
    const baseURL = getBaseURL(testInfo);
    // getBaseURL returns http://localhost:port - we need /mcp
    const sseUrl = new URL("/mcp", baseURL);
    const transport = new StreamableHTTPClientTransport(sseUrl);
    
    client = new Client(
      { name: "playwright-subscription-test", version: "1.0.0" },
      { capabilities: {} },
    );
    
    client.setNotificationHandler(ResourceUpdatedNotificationSchema, (notification) => {
      if (notification.params.uri) {
        receivedNotifications.push(notification.params.uri);
      }
    });

    await client.connect(transport);
  });

  test.afterAll(async () => {
    if (client) {
      await client.close();
    }
  });

  test.beforeEach(() => {
    receivedNotifications = [];
  });

  test("should successfully subscribe to sqlite://schema", async () => {
    // Should resolve without error
    await client.subscribeResource({ uri: "sqlite://schema" });
  });

  test("should fail to subscribe to unsupported uri", async () => {
    await expect(client.subscribeResource({ uri: "sqlite://nonexistent" })).rejects.toThrow();
  });

  test("should receive resource update notification on schema change", async () => {
    // We are subscribed to sqlite://schema. Let's trigger a schema change.
    const tableName = `test_e2e_sub_${randomUUID().replace(/-/g, "").slice(0, 10)}`;
    
    // Create a temporary table to trigger clearSchemaCache and emit schemaChanged
    await client.callTool({
      name: "sqlite_create_table",
      arguments: {
        table: tableName,
        columns: [{ name: "id", type: "INTEGER", primaryKey: true }],
      },
    });

    // Wait for notification to arrive (poll up to 2.5s)
    await expect.poll(
      () => receivedNotifications,
      { timeout: 2500 }
    ).toContain("sqlite://schema");

    // Clean up
    await client.callTool({
      name: "sqlite_drop_table",
      arguments: {
        table: tableName,
      },
    });
  });

  test("should successfully unsubscribe from sqlite://schema", async () => {
    await client.unsubscribeResource({ uri: "sqlite://schema" });
    receivedNotifications = [];

    const tableName = `test_e2e_sub_${randomUUID().replace(/-/g, "").slice(0, 10)}`;
    await client.callTool({
      name: "sqlite_create_table",
      arguments: {
        table: tableName,
        columns: [{ name: "id", type: "INTEGER", primaryKey: true }],
      },
    });

    await new Promise((resolve) => setTimeout(resolve, 500));

    // Should NOT receive notification
    expect(receivedNotifications).not.toContain("sqlite://schema");

    await client.callTool({
      name: "sqlite_drop_table",
      arguments: {
        table: tableName,
      },
    });
  });
});
