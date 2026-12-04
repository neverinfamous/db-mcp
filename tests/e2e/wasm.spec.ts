/**
 * E2E Tests: WASM Adapter Graceful Degradation
 *
 * Verifies that native-only features return structured errors
 * instead of crashing when running under the WASM (sql.js) adapter.
 * Skipped by the native project via testIgnore in playwright.config.ts.
 */

import { test, expect } from "@playwright/test";
import {
  createClient,
  getBaseURL,
  callToolAndParse,
  expectSuccess,
} from "./helpers.js";

test.describe.configure({ mode: "serial" });

test.describe("WASM Adapter Graceful Degradation", () => {

  test("should reject sqlite_transaction_begin in WASM mode", async ({}, testInfo) => {
    const baseURL = testInfo.project.use.baseURL as string;
    const client = await createClient(baseURL);
    try {
      // WASM adapter does not register transaction tools; SDK v2 rejects with ProtocolError(-32602)
      await expect(
        client.callTool({
          name: "sqlite_transaction_begin",
          arguments: {},
        }),
      ).rejects.toThrow(/not found/i);
    } finally {
      await client.close();
    }
  });

  test("should return wasmLimitation for sqlite_backup", async ({}, testInfo) => {
    const baseURL = testInfo.project.use.baseURL as string;
    const client = await createClient(baseURL);
    try {
      const response = await client.callTool({
        name: "sqlite_backup",
        arguments: { targetPath: "/tmp/test-backup.db" },
      });

      expect(response.isError).toBeFalsy();
      expect(Array.isArray(response.content)).toBe(true);
      const parsed = JSON.parse(((response.content as any)[0] as { text: string }).text.replace(/[\s\S]*<database_output>\n([\s\S]*)\n<\/database_output>[\s\S]*/, '$1'));
      expect(parsed.success).toBe(false);
      expect(parsed.wasmLimitation).toBe(true);
    } finally {
      await client.close();
    }
  });

  test("should return wasmLimitation for sqlite_restore", async ({}, testInfo) => {
    const baseURL = testInfo.project.use.baseURL as string;
    const client = await createClient(baseURL);
    try {
      const response = await client.callTool({
        name: "sqlite_restore",
        arguments: { sourcePath: "/tmp/nonexistent.db" },
      });

      expect(response.isError).toBeFalsy();
      expect(Array.isArray(response.content)).toBe(true);
      const parsed = JSON.parse(((response.content as any)[0] as { text: string }).text.replace(/[\s\S]*<database_output>\n([\s\S]*)\n<\/database_output>[\s\S]*/, '$1'));
      expect(parsed.success).toBe(false);
      expect(parsed.wasmLimitation).toBe(true);
    } finally {
      await client.close();
    }
  });

  test("should return wasmLimitation for sqlite_verify_backup", async ({}, testInfo) => {
    const baseURL = testInfo.project.use.baseURL as string;
    const client = await createClient(baseURL);
    try {
      const response = await client.callTool({
        name: "sqlite_verify_backup",
        arguments: { backupPath: "/tmp/nonexistent.db" },
      });

      expect(response.isError).toBeFalsy();
      expect(Array.isArray(response.content)).toBe(true);
      const parsed = JSON.parse(((response.content as any)[0] as { text: string }).text.replace(/[\s\S]*<database_output>\n([\s\S]*)\n<\/database_output>[\s\S]*/, '$1'));
      expect(parsed.success).toBe(false);
      expect(parsed.wasmLimitation).toBe(true);
    } finally {
      await client.close();
    }
  });
});

test.describe("WASM Window Function Tools", () => {
  const windowTools = [
    "sqlite_stats_windowRowNumber",
    "sqlite_stats_windowRank",
    "sqlite_stats_windowLagLead",
    "sqlite_stats_windowRunningTotal",
    "sqlite_stats_windowMovingAvg",
    "sqlite_stats_windowNtile",
  ] as const;

  for (const tool of windowTools) {
    test(`${tool}({}) → structured handler error`, async ({}, testInfo) => {
      const client = await createClient(getBaseURL(testInfo));
      try {
        const payload = await callToolAndParse(client, tool, {});
        expect(payload.success).toBe(false);
        expect(typeof payload.error).toBe("string");
      } finally {
        await client.close();
      }
    });
  }

  test("sqlite_stats_windowRowNumber returns row_number rows", async ({}, testInfo) => {
    const client = await createClient(getBaseURL(testInfo));
    try {
      const payload = await callToolAndParse(
        client,
        "sqlite_stats_windowRowNumber",
        { table: "test_measurements", orderBy: "temperature", limit: 5 },
      );
      expectSuccess(payload);
      const rows = payload.rows as Record<string, unknown>[];
      expect(rows.length).toBe(5);
      expect(typeof rows[0].row_number).toBe("number");
    } finally {
      await client.close();
    }
  });

  test("sqlite_stats_windowRank returns rank rows", async ({}, testInfo) => {
    const client = await createClient(getBaseURL(testInfo));
    try {
      const payload = await callToolAndParse(client, "sqlite_stats_windowRank", {
        table: "test_measurements",
        orderBy: "temperature",
        limit: 5,
      });
      expectSuccess(payload);
      const rows = payload.rows as Record<string, unknown>[];
      expect(rows.length).toBe(5);
      expect(typeof rows[0].rank).toBe("number");
    } finally {
      await client.close();
    }
  });

  test("sqlite_stats_windowLagLead returns lag_value rows", async ({}, testInfo) => {
    const client = await createClient(getBaseURL(testInfo));
    try {
      const payload = await callToolAndParse(
        client,
        "sqlite_stats_windowLagLead",
        {
          table: "test_measurements",
          column: "temperature",
          orderBy: "measured_at",
          direction: "lag",
          limit: 5,
        },
      );
      expectSuccess(payload);
      const rows = payload.rows as Record<string, unknown>[];
      expect(rows.length).toBe(5);
      expect(rows[0]).toHaveProperty("lag_value");
    } finally {
      await client.close();
    }
  });

  test("sqlite_stats_windowRunningTotal returns running_total rows", async ({}, testInfo) => {
    const client = await createClient(getBaseURL(testInfo));
    try {
      const payload = await callToolAndParse(
        client,
        "sqlite_stats_windowRunningTotal",
        {
          table: "test_orders",
          column: "total_price",
          orderBy: "order_date",
          limit: 5,
        },
      );
      expectSuccess(payload);
      const rows = payload.rows as Record<string, unknown>[];
      expect(rows.length).toBe(5);
      expect(typeof rows[0].running_total).toBe("number");
    } finally {
      await client.close();
    }
  });

  test("sqlite_stats_windowMovingAvg returns moving_avg rows", async ({}, testInfo) => {
    const client = await createClient(getBaseURL(testInfo));
    try {
      const payload = await callToolAndParse(
        client,
        "sqlite_stats_windowMovingAvg",
        {
          table: "test_measurements",
          column: "temperature",
          orderBy: "measured_at",
          windowSize: 5,
          limit: 5,
        },
      );
      expectSuccess(payload);
      const rows = payload.rows as Record<string, unknown>[];
      expect(rows.length).toBe(5);
      expect(typeof rows[0].moving_avg).toBe("number");
    } finally {
      await client.close();
    }
  });

  test("sqlite_stats_windowNtile returns ntile rows", async ({}, testInfo) => {
    const client = await createClient(getBaseURL(testInfo));
    try {
      const payload = await callToolAndParse(
        client,
        "sqlite_stats_windowNtile",
        {
          table: "test_measurements",
          orderBy: "temperature",
          buckets: 4,
          limit: 5,
        },
      );
      expectSuccess(payload);
      const rows = payload.rows as Record<string, unknown>[];
      expect(rows.length).toBe(5);
      expect(rows[0].ntile).toBe(1);
    } finally {
      await client.close();
    }
  });
});
