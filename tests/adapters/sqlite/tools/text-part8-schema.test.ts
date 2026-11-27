/**
 * Part 8 Dual-Schema, Direct MCP vs Code Mode & Security Regression Tests
 * (`sqlite_text_sentiment` & `sqlite_fts_create`).
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import { applyErrorPatch } from "../../../../src/server/patches.js";
import {
  FtsCreateCodeModeValidationSchema,
  FtsCreateSchema,
  FtsCreateValidationSchema,
} from "../../../../src/adapters/sqlite/schemas/fts.js";
import {
  TextSentimentCodeModeValidationSchema,
  TextSentimentSchema,
  TextSentimentValidationSchema,
} from "../../../../src/adapters/sqlite/schemas/text.js";
import { createTextSentimentTool } from "../../../../src/adapters/sqlite/tools/text/sentiment.js";
import { createFtsCreateTool } from "../../../../src/adapters/sqlite/tools/text/fts-create.js";
import { isRecord } from "../../../../src/utils/type-guards.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";

function extractToolPayload(result: Awaited<ReturnType<Client["callTool"]>>): {
  isError: boolean;
  payload: Record<string, unknown>;
  rawText: string;
} {
  const isError = result.isError === true;
  if (isRecord(result.structuredContent)) {
    return {
      isError,
      payload: result.structuredContent,
      rawText: JSON.stringify(result.structuredContent),
    };
  }
  const content = Array.isArray(result.content) ? result.content : [];
  const firstText = content.find(
    (item): item is { type: "text"; text: string } =>
      isRecord(item) &&
      item["type"] === "text" &&
      typeof item["text"] === "string",
  );
  const rawText = firstText?.text ?? "";
  try {
    const parsed: unknown = JSON.parse(rawText);
    if (isRecord(parsed)) {
      return { isError, payload: parsed, rawText };
    }
  } catch {
    // Plain text / MCP protocol error fallback
  }
  return { isError, payload: {}, rawText };
}

function makeDirectCtx(requestId: string) {
  return {
    timestamp: new Date(),
    requestId,
  };
}

describe("Part 8 Dual-Schema Validation & Direct vs Code Mode Separation", () => {
  describe("Direct vs Code Mode Zod Schemas", () => {
    it("enforces pure plain objects and strict JSON types on Direct sentiment schema", () => {
      expect(TextSentimentValidationSchema.safeParse(new Date()).success).toBe(
        false,
      );
      expect(
        TextSentimentValidationSchema.safeParse(new Set(["great"])).success,
      ).toBe(false);
      expect(
        TextSentimentValidationSchema.safeParse(
          new Map([["text", "great"]]),
        ).success,
      ).toBe(false);
      expect(
        TextSentimentValidationSchema.safeParse(["great"]).success,
      ).toBe(false);
      expect(
        TextSentimentValidationSchema.safeParse({
          text: "great",
          [Symbol("x")]: 1,
        }).success,
      ).toBe(false);
      expect(
        TextSentimentValidationSchema.safeParse({
          text: "great",
          returnWords: 1,
        }).success,
      ).toBe(false);
      expect(
        TextSentimentValidationSchema.safeParse({
          table: "articles",
          column: "body",
          limit: "5",
        }).success,
      ).toBe(false);
      expect(
        TextSentimentValidationSchema.safeParse({
          table: "articles",
          column: "body",
          conditions: [],
        }).success,
      ).toBe(false);

      const codeModeParsed = TextSentimentCodeModeValidationSchema.safeParse(
        new Map<string, unknown>([
          ["text", "excellent fast tool"],
          ["returnWords", 1],
        ]),
      );
      expect(codeModeParsed.success).toBe(true);
      if (codeModeParsed.success) {
        expect(codeModeParsed.data.returnWords).toBe(true);
      }

      const tupleParsed = TextSentimentCodeModeValidationSchema.safeParse([
        "articles",
        "body",
        true,
        "id > 0",
        5,
        2,
      ]);
      expect(tupleParsed.success).toBe(true);
      if (tupleParsed.success) {
        expect(tupleParsed.data.table).toBe("articles");
        expect(tupleParsed.data.column).toBe("body");
        expect(tupleParsed.data.returnWords).toBe(true);
        expect(tupleParsed.data.whereClause).toBe("id > 0");
        expect(tupleParsed.data.limit).toBe(5);
        expect(tupleParsed.data.offset).toBe(2);
      }
    });

    it("enforces strict literal types on Direct FTS create schema while preserving Code Mode flexibility", () => {
      expect(FtsCreateValidationSchema.safeParse(new Date()).success).toBe(
        false,
      );
      expect(
        FtsCreateValidationSchema.safeParse(["cm_fts", ["title"]]).success,
      ).toBe(false);
      expect(
        FtsCreateValidationSchema.safeParse({
          tableName: "t_fts",
          columns: new Set(["title"]),
        }).success,
      ).toBe(false);
      expect(
        FtsCreateValidationSchema.safeParse({
          tableName: "t_fts",
          columns: ["title"],
          prefix: new Uint32Array([2, 3]),
        }).success,
      ).toBe(false);
      expect(
        FtsCreateValidationSchema.safeParse({
          tableName: "t_fts",
          columns: ["title"],
          tokenizer: "'porter'",
        }).success,
      ).toBe(false);
      expect(
        FtsCreateValidationSchema.safeParse({
          tableName: "t_fts",
          columns: ["title"],
          columnsize: "0",
        }).success,
      ).toBe(false);
      expect(
        FtsCreateValidationSchema.safeParse({
          tableName: "t_fts",
          columns: ["title"],
          createTriggers: 1,
        }).success,
      ).toBe(false);

      const directFalseSize = FtsCreateValidationSchema.safeParse({
        tableName: "t_fts",
        columns: ["title"],
        columnsize: false,
      });
      expect(directFalseSize.success).toBe(true);
      if (directFalseSize.success) {
        expect(directFalseSize.data.columnsize).toBe(0);
      }

      const codeModeTuple = FtsCreateCodeModeValidationSchema.safeParse([
        "cm_fts",
        "articles",
        new Set(["title", "body"]),
        "porter",
      ]);
      expect(codeModeTuple.success).toBe(true);
      if (codeModeTuple.success) {
        expect(codeModeTuple.data.tableName).toBe("cm_fts");
        expect(codeModeTuple.data.sourceTable).toBe("articles");
        expect(codeModeTuple.data.columns).toEqual(["title", "body"]);
        expect(codeModeTuple.data.tokenizer).toBe("porter");
      }

      const codeModeCoerced = FtsCreateCodeModeValidationSchema.safeParse({
        tableName: "cm_fts",
        columns: ["title"],
        tokenizer: "'porter'",
        columnsize: "0",
        createTriggers: 0,
        prefix: new Uint32Array([2, 4]),
      });
      expect(codeModeCoerced.success).toBe(true);
      if (codeModeCoerced.success) {
        expect(codeModeCoerced.data.tokenizer).toBe("porter");
        expect(codeModeCoerced.data.columnsize).toBe(0);
        expect(codeModeCoerced.data.createTriggers).toBe(false);
        expect(codeModeCoerced.data.prefix).toBe("2 4");
      }
    });
  });

  describe("MCP End-to-End & Direct vs Code Mode Handler Behavior", () => {
    let adapter: TestAdapter | undefined;
    let mcpServer: McpServer | undefined;
    let client: Client | undefined;

    function getClient(): Client {
      if (client === undefined) {
        throw new Error("MCP client not initialized");
      }
      return client;
    }

    function getAdapter(): TestAdapter {
      if (adapter === undefined) {
        throw new Error("Test adapter not initialized");
      }
      return adapter;
    }

    beforeEach(async () => {
      const testAdapter = createTestAdapter();
      adapter = testAdapter;
      await testAdapter.connect({ type: "sqlite", filePath: ":memory:" });

      await testAdapter.executeScript(`
        CREATE TABLE articles (
          id INTEGER PRIMARY KEY,
          title TEXT NOT NULL,
          body TEXT NOT NULL
        );
        INSERT INTO articles (id, title, body) VALUES
          (1, 'Great Guide', 'Excellent and helpful documentation'),
          (2, 'Broken Notes', 'Terrible bug and slow failure');

        CREATE TABLE alias_collision (
          id INTEGER PRIMARY KEY,
          __mcp_sent_value__ TEXT NOT NULL
        );
        INSERT INTO alias_collision (id, __mcp_sent_value__) VALUES
          (1, 'Amazing awesome wonderful');
      `);

      const server = new McpServer({
        name: "db-mcp-test-part8-schema",
        version: "1.0.0",
      });
      mcpServer = server;
      applyErrorPatch(server);
      testAdapter.registerTools(server, {
        raw: "text,-codemode",
        rules: [{ type: "exclude", target: "codemode", isGroup: true }],
        enabledGroups: new Set(["text"]),
        excludedTools: new Set(),
        includedTools: new Set(),
      });

      const [clientTransport, serverTransport] =
        InMemoryTransport.createLinkedPair();
      await server.connect(serverTransport);

      const testClient = new Client({
        name: "db-mcp-test-part8-schema-client",
        version: "1.0.0",
      });
      await testClient.connect(clientTransport);
      client = testClient;
    });

    afterEach(async () => {
      if (client !== undefined) {
        await client.close();
        client = undefined;
      }
      if (mcpServer !== undefined) {
        await mcpServer.close();
        mcpServer = undefined;
      }
      if (adapter !== undefined) {
        await adapter.disconnect();
        adapter = undefined;
      }
      clearToolScopes();
    });

    it("routes out-of-range bounds and invalid conditions/enums to structured handler VALIDATION_ERROR over MCP", async () => {
      const listed = await getClient().listTools();
      for (const toolName of ["sqlite_text_sentiment", "sqlite_fts_create"]) {
        const listedTool = listed.tools.find((t) => t.name === toolName);
        expect(listedTool).toBeDefined();
        expect(isRecord(listedTool?.inputSchema)).toBe(true);
        if (isRecord(listedTool?.inputSchema)) {
          expect(listedTool.inputSchema["type"]).toBe("object");
          expect(listedTool.inputSchema["additionalProperties"]).toBe(false);
          expect(listedTool.inputSchema["required"]).toBeUndefined();
        }
      }
      const ftsListed = listed.tools.find((t) => t.name === "sqlite_fts_create");
      if (isRecord(ftsListed?.inputSchema) && isRecord(ftsListed.inputSchema["properties"])) {
        const tokProp = ftsListed.inputSchema["properties"]["tokenizer"];
        const detProp = ftsListed.inputSchema["properties"]["detail"];
        if (isRecord(tokProp)) expect(tokProp["enum"]).toBeUndefined();
        if (isRecord(detProp)) expect(detProp["enum"]).toBeUndefined();
      }

      // Polymorphic string conditions work cleanly over MCP
      const polyWhereRes = extractToolPayload(
        await getClient().callTool({
          name: "sqlite_text_sentiment",
          arguments: { table: "articles", column: "body", conditions: "id = 1" },
        }),
      );
      expect(polyWhereRes.payload["success"]).toBe(true);
      expect(polyWhereRes.payload["rowCount"]).toBe(1);

      const sentimentCases: Record<string, unknown>[] = [
        {},
        { table: "articles", column: "body", limit: 0 },
        { table: "articles", column: "body", limit: 1.5 },
        { table: "articles", column: "body", limit: 1001 },
        { table: "articles", column: "body", maxResults: 0 },
        { table: "articles", column: "body", offset: -1 },
        { table: "articles", column: "body", conditions: [] },
        {
          table: "articles",
          column: "body",
          conditions: [{ column: "id", operator: "INVALID", value: 1 }],
        },
        { text: "hello", table: "articles", column: "body" },
      ];

      for (const args of sentimentCases) {
        const res = extractToolPayload(
          await getClient().callTool({
            name: "sqlite_text_sentiment",
            arguments: args,
          }),
        );
        expect(res.rawText).not.toContain("Encountered error in tool execution");
        expect(res.payload["success"], JSON.stringify({ args, res })).toBe(
          false,
        );
        expect(res.payload["code"]).toBe("VALIDATION_ERROR");
        expect(res.payload["category"]).toBe("validation");
      }

      const unsafeWhereRes = extractToolPayload(
        await getClient().callTool({
          name: "sqlite_text_sentiment",
          arguments: {
            table: "articles",
            column: "body",
            conditions: "id = 1; DROP TABLE articles",
          },
        }),
      );
      expect(unsafeWhereRes.payload["success"]).toBe(false);
      expect(unsafeWhereRes.payload["code"]).toBe("UNSAFE_WHERE_CLAUSE");

      const ftsCases: Record<string, unknown>[] = [
        { tableName: "bad_tok_fts", columns: ["title"], tokenizer: "invalid" },
        { tableName: "bad_tok2_fts", columns: ["title"], tokenize: "invalid" },
        {
          tableName: "bad_case_fts",
          columns: ["title"],
          tokenizer: "UNICODE61",
        },
        { tableName: "bad_det_fts", columns: ["title"], detail: "invalid" },
        { tableName: "bad_cs2_fts", columns: ["title"], columnsize: 2 },
        { tableName: "bad_cs15_fts", columns: ["title"], column_size: 1.5 },
        { tableName: "bad_pfx1_fts", columns: ["title"], prefix: "1.5" },
        { tableName: "bad_pfx2_fts", columns: ["title"], prefix: [] },
        { tableName: "bad_pfx3_fts", columns: ["title"], prefix: [2, 1.5] },
        { tableName: "bad_pfx4_fts", columns: ["title"], prefix: "" },
      ];

      for (const args of ftsCases) {
        const res = extractToolPayload(
          await getClient().callTool({
            name: "sqlite_fts_create",
            arguments: args,
          }),
        );
        expect(res.rawText).not.toContain("Encountered error in tool execution");
        expect(res.payload["success"], JSON.stringify({ args, res })).toBe(
          false,
        );
        expect(res.payload["code"]).toBe("VALIDATION_ERROR");
        expect(res.payload["category"]).toBe("validation");
      }
    });

    it("disables swapped schema/table heuristics in Direct MCP while keeping them active in Code Mode", async () => {
      // Direct MCP sqlite_text_sentiment does NOT swap { schema: "articles", table: "main" }
      const sentimentSwappedDirect = extractToolPayload(
        await getClient().callTool({
          name: "sqlite_text_sentiment",
          arguments: {
            schema: "articles",
            table: "main",
            column: "body",
          },
        }),
      );
      expect(sentimentSwappedDirect.payload["success"]).toBe(false);
      expect(sentimentSwappedDirect.payload["code"]).toBe("DATABASE_NOT_FOUND");

      // Direct MCP sqlite_fts_create does NOT swap schema/tableName or tableName/sourceTable
      const ftsSwappedSchemaDirect = extractToolPayload(
        await getClient().callTool({
          name: "sqlite_fts_create",
          arguments: {
            schema: "swapped_fts",
            tableName: "main",
            columns: ["title"],
          },
        }),
      );
      expect(ftsSwappedSchemaDirect.payload["success"]).toBe(false);
      expect(ftsSwappedSchemaDirect.payload["code"]).toBe("DATABASE_NOT_FOUND");

      const ftsSwappedSourceDirect = extractToolPayload(
        await getClient().callTool({
          name: "sqlite_fts_create",
          arguments: {
            tableName: "main",
            sourceTable: "missing_src_fts",
            columns: ["title"],
          },
        }),
      );
      expect(ftsSwappedSourceDirect.payload["success"]).toBe(false);
      expect(ftsSwappedSourceDirect.payload["code"]).toBe("TABLE_NOT_FOUND");

      // Code Mode retains positional, swapped-target, and coercion semantics
      const testAdapter = getAdapter();
      const sentimentDef = createTextSentimentTool(testAdapter);
      const sentimentSwappedCodeMode = (await sentimentDef.handler(
        { schema: "articles", table: "main", column: "body", returnWords: 1 },
        { ...makeDirectCtx("cm-sent-swap"), isCodeMode: true },
      )) as Record<string, unknown>;
      expect(sentimentSwappedCodeMode["success"]).toBe(true);
      expect(sentimentSwappedCodeMode["rowCount"]).toBe(2);

      // Column named literally __mcp_sent_value__ still returns exact column sentiment
      const collisionRes = (await sentimentDef.handler(
        {
          table: "alias_collision",
          column: "__mcp_sent_value__",
          returnWords: true,
        },
        makeDirectCtx("dir-sent-collision"),
      )) as Record<string, unknown>;
      expect(collisionRes["success"]).toBe(true);
      expect(collisionRes["rowCount"]).toBe(1);
      const rows = collisionRes["results"];
      expect(Array.isArray(rows) && isRecord(rows[0])).toBe(true);
      if (Array.isArray(rows) && isRecord(rows[0])) {
        expect(rows[0]["sentiment"]).toBe("very_positive");
      }

      const ftsCreateDef = createFtsCreateTool(testAdapter);
      const ftsCodeModeSwapped = (await ftsCreateDef.handler(
        {
          schema: "cm_swapped_fts",
          tableName: "main",
          columns: ["title"],
          createTriggers: 0,
        },
        { ...makeDirectCtx("cm-fts-swap"), isCodeMode: true },
      )) as Record<string, unknown>;
      expect(ftsCodeModeSwapped["success"]).toBe(true);
      expect(ftsCodeModeSwapped["tableName"]).toBe("cm_swapped_fts");
    });

    it("never leaks 'received symbol' on sentinel rejections and rejects blank canonical overrides, cycles, sparse arrays, extra container props, and own constructor/prototype keys", async () => {
      const testAdapter = getAdapter();
      const sentimentDef = createTextSentimentTool(testAdapter);
      const ftsCreateDef = createFtsCreateTool(testAdapter);
      const directCtx = makeDirectCtx("part8-hygiene-direct");
      const cmCtx = { ...makeDirectCtx("part8-hygiene-cm"), isCodeMode: true };

      // 1. Direct MCP rejects blank canonical overrides without falling back to aliases
      const sentimentBlankCases: Record<string, unknown>[] = [
        { table: "   ", tableName: "articles", column: "body" },
        { table: "articles", column: "", col: "body" },
        { table: "articles", column: "body", schema: "   ", db: "main" },
      ];
      for (const args of sentimentBlankCases) {
        const res = (await sentimentDef.handler(args, directCtx)) as Record<
          string,
          unknown
        >;
        expect(res["success"], JSON.stringify({ args, res })).toBe(false);
        expect(res["category"]).toBe("validation");
      }

      const ftsBlankCases: Record<string, unknown>[] = [
        { tableName: "   ", ftsTable: "blank_fts", columns: ["title"] },
        { tableName: "blank_cols_fts", columns: "   ", cols: ["title"] },
        {
          tableName: "blank_src_fts",
          sourceTable: "   ",
          source: "articles",
          columns: ["title"],
        },
        {
          tableName: "blank_schema_fts",
          schema: "   ",
          database: "main",
          columns: ["title"],
        },
      ];
      for (const args of ftsBlankCases) {
        const res = (await ftsCreateDef.handler(args, directCtx)) as Record<
          string,
          unknown
        >;
        expect(res["success"], JSON.stringify({ args, res })).toBe(false);
        expect(res["category"]).toBe("validation");
      }

      // 2. Dirty inputs never leak 'received symbol' in either Direct MCP or Code Mode
      const cyclicSentiment: Record<string, unknown> = {
        table: "articles",
        column: "body",
      };
      cyclicSentiment["conditions"] = cyclicSentiment;

      const sparseArr: unknown[] = [];
      sparseArr[2] = "title";

      const pollutedTyped = new Uint32Array([2, 3]);
      Object.defineProperty(pollutedTyped, "extra", {
        value: 1,
        enumerable: true,
      });

      const ownCtor = Object.defineProperty(
        { text: "great" },
        "constructor",
        { value: "evil", enumerable: true },
      );
      const ownProtoKey = Object.defineProperty(
        { text: "great" },
        "prototype",
        { value: "evil", enumerable: true },
      );

      const dirtySet = new Set(["title"]);
      Object.defineProperty(dirtySet, "extra", { value: 1, enumerable: true });

      const dirtyMap = new Map<string, unknown>([
        ["tableName", "dirty_fts"],
        ["columns", ["title"]],
      ]);
      Object.defineProperty(dirtyMap, "extra", { value: 1, enumerable: true });

      const mapWithForbiddenKey = new Map<string, unknown>([
        ["tableName", "dirty_map_fts"],
        ["columns", ["title"]],
        ["constructor", "evil"],
      ]);

      const ownProtoProp = Object.defineProperty(
        { text: "great" },
        "__proto__",
        { value: { admin: true }, enumerable: true, configurable: true },
      );

      const sentimentDirtyPayloads: unknown[] = [
        null,
        undefined,
        new Date(),
        /dirty/,
        new Error("err"),
        new URL("https://example.com"),
        { table: "articles", column: "body", conditions: new Uint8Array([1, 2]) },
        { table: "articles", column: "body", [Symbol("sym")]: 1 },
        { table: "articles", column: "body", unknownExtra: null },
        Symbol("bad"),
        cyclicSentiment,
        { table: "articles", column: "body", conditions: sparseArr },
        ownProtoProp,
        ownCtor,
        ownProtoKey,
        dirtyMap,
      ];
      for (const payload of sentimentDirtyPayloads) {
        for (const ctx of [directCtx, cmCtx]) {
          const res = (await sentimentDef.handler(payload, ctx)) as Record<
            string,
            unknown
          >;
          expect(res["success"]).toBe(false);
          expect(res["code"]).toBe("VALIDATION_ERROR");
          expect(typeof res["recoverable"]).toBe("boolean");
          expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
        }
      }

      const sentimentDirectOnlyRejected: unknown[] = [
        new Set(["articles"]),
        new Map([["table", "articles"]]),
        ["articles", "body"],
        { table: "articles", column: "body", unknownExtra: undefined },
      ];
      for (const payload of sentimentDirectOnlyRejected) {
        const res = (await sentimentDef.handler(payload, directCtx)) as Record<
          string,
          unknown
        >;
        expect(res["success"]).toBe(false);
        expect(res["code"]).toBe("VALIDATION_ERROR");
        expect(typeof res["recoverable"]).toBe("boolean");
        expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
      }

      // Raw null is rejected directly without being masked as {}
      const directNullSentiment = (await sentimentDef.handler(
        null,
        directCtx,
      )) as Record<string, unknown>;
      expect(directNullSentiment["code"]).toBe("VALIDATION_ERROR");
      expect(String(directNullSentiment["error"] ?? "")).toMatch(
        /expected a plain object/i,
      );

      const cyclicFts: Record<string, unknown> = {
        tableName: "cyclic_fts",
        columns: ["title"],
      };
      cyclicFts["extra"] = cyclicFts;

      const ftsDirtyPayloads: unknown[] = [
        null,
        undefined,
        new Date(),
        /dirty/,
        new Error("err"),
        new URL("https://example.com"),
        { tableName: "sym_fts", columns: ["title"], [Symbol("sym")]: 1 },
        { tableName: "null_extra_fts", columns: ["title"], unknownExtra: null },
        Symbol("bad"),
        cyclicFts,
        { tableName: "sparse_fts", columns: sparseArr },
        { tableName: "typed_fts", columns: ["title"], prefix: pollutedTyped },
        { tableName: "set_fts", columns: dirtySet },
        ownProtoProp,
        ownCtor,
        ownProtoKey,
        dirtyMap,
        mapWithForbiddenKey,
      ];
      for (const payload of ftsDirtyPayloads) {
        for (const ctx of [directCtx, cmCtx]) {
          const res = (await ftsCreateDef.handler(payload, ctx)) as Record<
            string,
            unknown
          >;
          expect(res["success"]).toBe(false);
          expect(res["code"]).toBe("VALIDATION_ERROR");
          expect(typeof res["recoverable"]).toBe("boolean");
          expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
        }
      }

      const ftsDirectOnlyRejected: unknown[] = [
        new Set(["title"]),
        new Map([["tableName", "map_fts"]]),
        ["fts_arr", ["title"]],
        { tableName: "u8_fts", columns: ["title"], prefix: new Uint8Array([2]) },
        {
          tableName: "undef_extra_fts",
          columns: ["title"],
          unknownExtra: undefined,
        },
      ];
      for (const payload of ftsDirectOnlyRejected) {
        const res = (await ftsCreateDef.handler(payload, directCtx)) as Record<
          string,
          unknown
        >;
        expect(res["success"]).toBe(false);
        expect(res["code"]).toBe("VALIDATION_ERROR");
        expect(typeof res["recoverable"]).toBe("boolean");
        expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
      }

      const directNullFts = (await ftsCreateDef.handler(
        null,
        directCtx,
      )) as Record<string, unknown>;
      expect(directNullFts["code"]).toBe("VALIDATION_ERROR");
      expect(String(directNullFts["error"] ?? "")).toMatch(
        /expected a plain object/i,
      );

      // Registration schemas reject dirty conditions/arrays cleanly without 'received symbol'
      const regSentBad = TextSentimentSchema.safeParse({
        text: "great",
        conditions: [new Date()],
      });
      expect(regSentBad.success).toBe(false);
      if (!regSentBad.success) {
        expect(regSentBad.error.message).not.toMatch(/received symbol/i);
      }

      const regFtsBad = FtsCreateSchema.safeParse({
        tableName: "reg_bad_fts",
        columns: [new Date()],
      });
      expect(regFtsBad.success).toBe(false);
      if (!regFtsBad.success) {
        expect(regFtsBad.error.message).not.toMatch(/received symbol/i);
      }

      const regFtsColumnSize = FtsCreateSchema.safeParse({
        tableName: "t_fts_cs",
        columns: ["title"],
        columnSize: 0,
      });
      expect(regFtsColumnSize.success).toBe(true);
      const valFtsColumnSize = FtsCreateValidationSchema.safeParse({
        tableName: "t_fts_cs",
        columns: ["title"],
        columnSize: 0,
      });
      expect(valFtsColumnSize.success).toBe(true);
      if (valFtsColumnSize.success) {
        expect(valFtsColumnSize.data.columnsize).toBe(0);
      }
    });
  });
});
