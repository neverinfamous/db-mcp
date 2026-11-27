import { test, expect } from "@playwright/test";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  CallToolResultSchema,
  ProgressNotificationSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { createClient, getBaseURL } from "./helpers.js";

test.describe.configure({ mode: "serial" });

test.describe("Progress Notifications (Transport Layer)", () => {
  let client: Client;

  test.beforeAll(async ({}, testInfo) => {
    client = await createClient(getBaseURL(testInfo));
  });

  test.afterAll(async () => {
    await client.close();
  });

  test("sqlite_read_query emits progress events when stream=true", async () => {
    const notifications: Array<{ progress: number; total?: number }> = [];

    client.setNotificationHandler(ProgressNotificationSchema, (notif) => {
      const p = notif.params;
      notifications.push(
        p.total !== undefined
          ? { progress: p.progress, total: p.total }
          : { progress: p.progress },
      );
    });

    // Keep onprogress defined so Protocol.request attaches _meta.progressToken on the wire.
    const response = await client.callTool(
      {
        name: "sqlite_read_query",
        arguments: {
          query: "SELECT * FROM test_products LIMIT 5",
          stream: true,
          chunkSize: 1, // small chunk size to guarantee multiple progress events
        },
      },
      CallToolResultSchema,
      {
        onprogress: () => {},
      }
    );

    // Wait for SSE stream to deliver at least one progress notification
    await expect
      .poll(() => notifications.length, { timeout: 5000 })
      .toBeGreaterThan(0);

    // Verify the tool actually completed and reported streaming metadata
    const content = response.content as Array<{ type: string; text?: string }>;
    expect(content.length).toBeGreaterThan(0);
    expect(response.isError).toBeFalsy();
    const jsonText = (content[0]?.text ?? "{}").replace(
      /[\s\S]*<database_output>\n([\s\S]*)\n<\/database_output>[\s\S]*/,
      "$1",
    );
    const parsed = (response.structuredContent ?? JSON.parse(jsonText)) as {
      streamed?: boolean;
      chunksEmitted?: number;
    };
    expect(parsed.streamed).toBe(true);
    expect(parsed.chunksEmitted).toBeGreaterThan(0);
  });
});
