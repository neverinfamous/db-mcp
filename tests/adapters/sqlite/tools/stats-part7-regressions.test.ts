/**
 * Stats Part 7 Regression Tests
 *
 * Covers regressions discovered during Part 7 verification:
 * - `sqlite_window_row_number` & `sqlite_stats_windowRowNumber` preserving `direction`
 *   when `table` uses `"table.column"` dotted shorthand
 * - Rejection of invalid non-empty sort `direction` strings instead of silent ASC fallback
 * - Exact Student's t (`tDistPValue`) and chi-square (`chiSquarePValue`) p-values for
 *   small degrees of freedom (`df <= 30`) and `chiSquare === 0`
 * - End-to-end `McpServer` + `InMemoryTransport` and direct handler verification
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { McpServer } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { applyErrorPatch } from "../../../../src/server/patches.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import { asSqliteAdapter } from "../../../../src/adapters/sqlite-native/adapter-capabilities.js";
import { createWindowRowNumberTool } from "../../../../src/adapters/sqlite/tools/stats/window/row-number.js";
import {
  WindowRowNumberCodeModeValidationSchema,
  WindowRowNumberSchema,
  WindowRowNumberValidationSchema,
  preprocessWindowRowNumberPreSplit,
} from "../../../../src/adapters/sqlite/schemas/stats/window-row-number.js";
import {
  tDistPValue,
  chiSquarePValue,
} from "../../../../src/adapters/sqlite/tools/stats/math-helpers.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";
import { isRecord } from "../../../../src/utils/type-guards.js";

function extractToolPayload(
  callResult: Awaited<ReturnType<Client["callTool"]>>,
): Record<string, unknown> {
  if (isRecord(callResult.structuredContent)) {
    return callResult.structuredContent;
  }
  const content = Array.isArray(callResult.content) ? callResult.content : [];
  const first: unknown = content[0];
  if (isRecord(first) && typeof first["text"] === "string") {
    const raw = first["text"];
    const match = /<database_output>\s*([\s\S]*?)\s*<\/database_output>/.exec(
      raw,
    );
    const jsonText = match?.[1] ?? raw;
    try {
      const parsed: unknown = JSON.parse(jsonText);
      if (isRecord(parsed)) {
        return parsed;
      }
    } catch {
      return { rawText: raw };
    }
  }
  return {};
}

describe("Stats Part 7 Regressions", () => {
  describe("WindowRowNumber direction & dotted table.column handling", () => {
    it("preserves direction on dotted references cleanly across Direct MCP and Code Mode", () => {
      const preSplit = preprocessWindowRowNumberPreSplit({
        table: "sales.price",
        direction: "DESC",
      });
      expect(preSplit).toEqual({ table: "sales.price", direction: "DESC" });

      for (const directRaw of [
        { orderBy: "sales.price", direction: "DESC", limit: 3 },
        { orderBy: "sales.price", sortOrder: "DESC NULLS LAST" },
        { table: "sales", orderBy: "price", orderDirection: "NULLS FIRST" },
      ]) {
        const preParsed = WindowRowNumberSchema.parse(directRaw);
        expect(WindowRowNumberValidationSchema.parse(preParsed)).toEqual(
          WindowRowNumberValidationSchema.parse(directRaw),
        );
      }

      expect(
        WindowRowNumberValidationSchema.parse({
          orderBy: "sales.price",
          direction: "DESC",
          limit: 3,
        }),
      ).toEqual({
        table: "sales",
        orderBy: "price DESC",
        limit: 3,
      });

      expect(
        WindowRowNumberValidationSchema.parse({
          table: "sales",
          orderBy: "price",
          direction: "   ",
        }),
      ).toEqual({
        table: "sales",
        orderBy: "price",
        limit: 20,
      });

      // Direct MCP rejects dotted table.column splitting and quoted direction
      expect(
        WindowRowNumberValidationSchema.safeParse({
          table: "sales.price",
          direction: "DESC",
          limit: 3,
        }).success,
      ).toBe(false);
      expect(
        WindowRowNumberValidationSchema.safeParse({
          table: "sales",
          orderBy: "price",
          dir: "'asc'",
        }).success,
      ).toBe(false);

      // Code Mode retains dotted table.column splitting & quoted direction
      for (const codeModeRaw of [
        { table: "sales.price", direction: "DESC", limit: 3 },
        { table: "sales.price", sortOrder: "DESC NULLS LAST" },
        { tbl: "sales.price", dir: "'asc'" },
        { table: "sales.price", orderDirection: "NULLS FIRST" },
      ]) {
        expect(
          WindowRowNumberCodeModeValidationSchema.safeParse(codeModeRaw).success,
        ).toBe(true);
      }
      expect(
        WindowRowNumberCodeModeValidationSchema.parse({
          table: "sales.price",
          direction: "DESC",
          limit: 3,
        }),
      ).toEqual({
        table: "sales",
        orderBy: "price DESC",
        limit: 3,
      });
    });

    it("rejects invalid non-empty sort direction strings without symbol leaks", () => {
      for (const badDir of [
        "SIDEWAYS",
        "INVALID_DIR",
        "UP",
        "ASC; DROP TABLE sales",
        "ASC NULLS",
        '""',
      ]) {
        const directRes = WindowRowNumberValidationSchema.safeParse({
          table: "sales",
          orderBy: "price",
          direction: badDir,
        });
        expect(directRes.success).toBe(false);
        if (!directRes.success) {
          const msg = directRes.error.issues.map((i) => i.message).join("; ");
          expect(msg).not.toContain("received symbol");
        }

        const codeModeRes = WindowRowNumberCodeModeValidationSchema.safeParse({
          table: "sales.price",
          sortOrder: badDir,
        });
        expect(codeModeRes.success).toBe(false);
        if (!codeModeRes.success) {
          const msg = codeModeRes.error.issues.map((i) => i.message).join("; ");
          expect(msg).not.toContain("received symbol");
        }
      }
      expect(
        WindowRowNumberValidationSchema.safeParse({
          table: "sales",
          orderBy: '""',
          direction: "DESC",
        }).success,
      ).toBe(false);
    });
  });

  describe("Exact tDistPValue and chiSquarePValue math helpers", () => {
    it("computes accurate two-tailed Student t p-values across small and large df", () => {
      expect(tDistPValue(0, 5)).toBe(1);
      expect(tDistPValue(1, 1)).toBeCloseTo(0.5, 10);
      expect(tDistPValue(4.302652729911275, 2)).toBeCloseTo(0.05, 8);
      // Previously returned ~0.06804 (false negative at alpha=0.05)
      expect(tDistPValue(3.872983346207417, 3)).toBeCloseTo(0.030466, 4);
      // Previously returned ~0.0973 (false negative at alpha=0.05)
      expect(tDistPValue(2.96985, 4)).toBeCloseTo(0.04114, 4);
      // Previously returned ~0.4533 (>2x off)
      expect(tDistPValue(-1.344807, 6.0529)).toBeCloseTo(0.22687, 3);
      expect(tDistPValue(1.9599639845, 20000)).toBeCloseTo(0.05, 4);
      expect(tDistPValue(1e200, 5)).toBe(0);
      expect(tDistPValue(1e-200, 5)).toBe(1);
    });

    it("computes exact chiSquarePValue for zero statistic and small df", () => {
      expect(chiSquarePValue(0, 1)).toBe(1);
      expect(chiSquarePValue(0, 2)).toBe(1);
      expect(chiSquarePValue(0, 5)).toBe(1);
      expect(chiSquarePValue(5.991464547, 2)).toBeCloseTo(0.05, 6);
      expect(chiSquarePValue(7.814727903, 3)).toBeCloseTo(0.05, 6);
      const largeDf = chiSquarePValue(600, 600);
      expect(largeDf).toBeGreaterThan(0);
      expect(largeDf).toBeLessThan(1);
    });
  });

  describe("MCP & direct handler parity regressions", () => {
    let adapter: TestAdapter;
    let mcpServer: McpServer | undefined;
    let client: Client | undefined;

    const callMcp = async (
      name: string,
      args: Record<string, unknown>,
    ): Promise<Record<string, unknown>> => {
      if (client === undefined) {
        throw new Error("MCP client not initialized");
      }
      return extractToolPayload(await client.callTool({ name, arguments: args }));
    };

    beforeEach(async () => {
      adapter = createTestAdapter();
      await adapter.connect({ type: "sqlite", connectionString: ":memory:" });

      await adapter.executeWriteQuery(`
        CREATE TABLE items (
          id INTEGER PRIMARY KEY,
          price REAL NOT NULL
        ) STRICT
      `);
      await adapter.executeWriteQuery(
        `INSERT INTO items (id, price) VALUES (1, 100.0), (2, 300.0), (3, 200.0)`,
      );

      await adapter.executeWriteQuery(`
        CREATE TABLE small_sample (
          id INTEGER PRIMARY KEY,
          val REAL NOT NULL
        ) STRICT
      `);
      await adapter.executeWriteQuery(
        `INSERT INTO small_sample (id, val) VALUES (1, 1.0), (2, 2.0), (3, 3.0), (4, 4.0)`,
      );

      await adapter.executeWriteQuery(`
        CREATE TABLE even_contingency (
          id INTEGER PRIMARY KEY,
          grp TEXT NOT NULL,
          outcome TEXT NOT NULL
        ) STRICT
      `);
      await adapter.executeWriteQuery(`
        INSERT INTO even_contingency (id, grp, outcome) VALUES
          (1, 'A', 'X'), (2, 'A', 'Y'), (3, 'A', 'Z'),
          (4, 'B', 'X'), (5, 'B', 'Y'), (6, 'B', 'Z')
      `);

      mcpServer = new McpServer({
        name: "test-stats-part7-regressions",
        version: "1.0.0",
      });
      applyErrorPatch(mcpServer);
      adapter.registerTools(mcpServer, {
        raw: "stats,-codemode",
        rules: [{ type: "exclude", target: "codemode", isGroup: true }],
        enabledGroups: new Set(["stats"]),
        excludedTools: new Set(),
        includedTools: new Set(),
      });

      const [clientTransport, serverTransport] =
        InMemoryTransport.createLinkedPair();
      client = new Client({ name: "test-client", version: "1.0.0" });
      await mcpServer.connect(serverTransport);
      await client.connect(clientTransport);
    });

    afterEach(async () => {
      clearToolScopes();
      await client?.close();
      await mcpServer?.close();
      if (adapter.isConnected()) {
        await adapter.disconnect();
      }
    });

    it("honors direction on omitted-table dotted orderBy in Direct MCP, gates table.column splitting to Code Mode, and rejects invalid direction cleanly", async () => {
      // Direct MCP accepts omitted-table dotted orderBy + direction
      const mcpDesc = await callMcp("sqlite_window_row_number", {
        orderBy: "items.price",
        direction: "DESC",
        limit: 3,
      });
      expect(mcpDesc["success"]).toBe(true);
      const mcpRows = Array.isArray(mcpDesc["rows"]) ? mcpDesc["rows"] : [];
      expect(
        mcpRows.map((r) => (isRecord(r) ? r["price"] : undefined)),
      ).toEqual([300, 200, 100]);

      // Direct MCP rejects dotted table.column splitting (`table: "items.price"`)
      const directDottedTable = await callMcp("sqlite_window_row_number", {
        table: "items.price",
        direction: "DESC",
        limit: 3,
      });
      expect(directDottedTable["success"]).toBe(false);

      const sharedTool = createWindowRowNumberTool(asSqliteAdapter(adapter));
      const sharedDirect = await sharedTool.handler(
        { orderBy: "items.price", direction: "DESC", limit: 3 },
        { timestamp: new Date(), requestId: "reg-shared-desc" },
      );
      expect(isRecord(sharedDirect) && sharedDirect["success"]).toBe(true);

      const sharedDottedDirect = await sharedTool.handler(
        { table: "items.price", direction: "DESC", limit: 3 },
        { timestamp: new Date(), requestId: "reg-shared-dotted-direct" },
      );
      expect(isRecord(sharedDottedDirect) && sharedDottedDirect["success"]).toBe(
        false,
      );

      // Code Mode retains `table: "items.price"` splitting
      const sharedCodeMode = await sharedTool.handler(
        { table: "items.price", direction: "DESC", limit: 3 },
        { timestamp: new Date(), requestId: "reg-shared-cm", isCodeMode: true },
      );
      expect(isRecord(sharedCodeMode) && sharedCodeMode["success"]).toBe(true);
      const sharedRows =
        isRecord(sharedCodeMode) && Array.isArray(sharedCodeMode["rows"])
          ? sharedCodeMode["rows"]
          : [];
      expect(
        sharedRows.map((r) => (isRecord(r) ? r["price"] : undefined)),
      ).toEqual([300, 200, 100]);

      for (const badDir of ["INVALID_DIR", "SIDEWAYS"]) {
        const invalidDirRes = await callMcp("sqlite_window_row_number", {
          table: "items",
          orderBy: "price",
          direction: badDir,
        });
        expect(invalidDirRes["success"]).toBe(false);
        expect(invalidDirRes["code"]).toBe("VALIDATION_ERROR");
        expect(String(invalidDirRes["error"] ?? "")).toContain("direction");
        expect(String(invalidDirRes["error"] ?? "")).not.toContain(
          "received symbol",
        );
      }
    });

    it("returns accurate pValue and significance for df=3 t-test and zero chi-square via MCP", async () => {
      // mean=2.5, stdDev=sqrt(5/3), t=(2.5-0)/(sqrt(5/3)/2)=sqrt(15)≈3.873, df=3 => p≈0.03047
      const tRes = await callMcp("sqlite_stats_hypothesis", {
        table: "small_sample",
        column: "val",
        testType: "ttest_one",
        expectedMean: 0,
      });
      expect(tRes["success"]).toBe(true);
      expect(tRes["degreesOfFreedom"]).toBe(3);
      expect(tRes["significant"]).toBe(true);
      expect(typeof tRes["pValue"] === "number" ? tRes["pValue"] : 1).toBeCloseTo(
        0.030466,
        4,
      );

      const chiRes = await callMcp("sqlite_stats_hypothesis", {
        table: "even_contingency",
        column: "grp",
        column2: "outcome",
        testType: "chi_square",
      });
      expect(chiRes["success"]).toBe(true);
      expect(chiRes["statistic"]).toBe(0);
      expect(chiRes["degreesOfFreedom"]).toBe(2);
      expect(chiRes["pValue"]).toBe(1);

      // Blank canonical fields must not fall back to aliases in Direct MCP
      const blankHypCol = await callMcp("sqlite_stats_hypothesis", {
        table: "small_sample",
        column: "",
        col: "val",
        testType: "ttest_one",
      });
      expect(blankHypCol["success"]).toBe(false);
      expect(blankHypCol["code"]).toBe("VALIDATION_ERROR");

      const blankRnOrder = await callMcp("sqlite_window_row_number", {
        table: "items",
        orderBy: "   ",
        column: "price",
      });
      expect(blankRnOrder["success"]).toBe(false);
      expect(blankRnOrder["code"]).toBe("VALIDATION_ERROR");

      const blankQuotedOrderWithDir = await callMcp(
        "sqlite_window_row_number",
        {
          table: "items",
          orderBy: '""',
          direction: "DESC",
        },
      );
      expect(blankQuotedOrderWithDir["success"]).toBe(false);
      expect(blankQuotedOrderWithDir["code"]).toBe("VALIDATION_ERROR");
      expect(String(blankQuotedOrderWithDir["error"] ?? "")).toContain(
        "Identifier cannot be blank",
      );

      const sharedWinTool = createWindowRowNumberTool(asSqliteAdapter(adapter));
      const sharedBlankQuotedWithDir = await sharedWinTool.handler(
        {
          table: "items",
          orderBy: '""',
          direction: "DESC",
        },
        { timestamp: new Date(), requestId: "reg-shared-blank-quot-dir" },
      );
      expect(
        isRecord(sharedBlankQuotedWithDir) &&
          sharedBlankQuotedWithDir["success"],
      ).toBe(false);
      expect(
        isRecord(sharedBlankQuotedWithDir)
          ? sharedBlankQuotedWithDir["code"]
          : "",
      ).toBe("VALIDATION_ERROR");
    });
  });
});
