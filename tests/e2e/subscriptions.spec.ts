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

  test("should successfully subscribe to sqlite://schema, sqlite://tables, sqlite://table/test_products/schema, and sqlite://health", async () => {
    await client.subscribeResource({ uri: "sqlite://schema" });
    await client.subscribeResource({ uri: "sqlite://tables" });
    await client.subscribeResource({ uri: "sqlite://table/test_products/schema" });
    await client.subscribeResource({ uri: "sqlite://health" });
  });

  test("should fail to subscribe to unsupported uris", async () => {
    for (const uri of ["sqlite://nonexistent", "sqlite://meta", "sqlite://help"]) {
      await expect(client.subscribeResource({ uri })).rejects.toThrow();
    }
  });

  test("should receive resource update notifications on CREATE, ALTER, and DROP", async () => {
    const tableName = `test_e2e_sub_${randomUUID().replace(/-/g, "").slice(0, 10)}`;

    // CREATE
    receivedNotifications = [];
    await client.callTool({
      name: "sqlite_create_table",
      arguments: {
        table: tableName,
        columns: [{ name: "id", type: "INTEGER", primaryKey: true }],
      },
    });
    await expect
      .poll(() => receivedNotifications, { timeout: 2500 })
      .toEqual(
        expect.arrayContaining([
          "sqlite://schema",
          "sqlite://tables",
          "sqlite://table/test_products/schema",
        ]),
      );

    // ALTER
    receivedNotifications = [];
    const alterRes = await client.callTool({
      name: "sqlite_alter_table",
      arguments: {
        table: tableName,
        operation: "add_column",
        column: "sub_test",
        type: "TEXT",
      },
    });
    expect(alterRes.isError).toBeUndefined();
    const alterText = (alterRes.content as { type: string; text: string }[])[0]
      ?.text;
    const alterPayload = JSON.parse(
      alterText.replace(
        /[\s\S]*<database_output>\n([\s\S]*)\n<\/database_output>[\s\S]*/,
        "$1",
      ),
    ) as { success: boolean };
    expect(alterPayload.success).toBe(true);
    await expect
      .poll(() => receivedNotifications, { timeout: 2500 })
      .toEqual(
        expect.arrayContaining([
          "sqlite://schema",
          "sqlite://tables",
          "sqlite://table/test_products/schema",
        ]),
      );

    // DROP
    receivedNotifications = [];
    await client.callTool({
      name: "sqlite_drop_table",
      arguments: {
        table: tableName,
      },
    });
    await expect
      .poll(() => receivedNotifications, { timeout: 2500 })
      .toEqual(
        expect.arrayContaining([
          "sqlite://schema",
          "sqlite://tables",
          "sqlite://table/test_products/schema",
        ]),
      );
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

    await expect
      .poll(() => receivedNotifications, { timeout: 2500 })
      .toContain("sqlite://tables");

    // Should NOT receive notification for unsubscribed sqlite://schema
    expect(receivedNotifications).not.toContain("sqlite://schema");

    await client.callTool({
      name: "sqlite_drop_table",
      arguments: {
        table: tableName,
      },
    });
  });
});
