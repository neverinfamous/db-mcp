/**
 * Dual-schema MCP registration, preprocessing edge cases, E2E InMemoryTransport,
 * and Code Mode parity tests for `sqlite_pragma_optimize` and
 * `sqlite_pragma_settings` across both Native and WASM SQLite adapters.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  PragmaOptimizeCodeModeValidationSchema,
  PragmaOptimizePostPreprocessSchema,
  PragmaOptimizeSchema,
  PragmaOptimizeValidationSchema,
  PragmaSettingsCodeModeValidationSchema,
  PragmaSettingsPostPreprocessSchema,
  PragmaSettingsSchema,
  PragmaSettingsValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/admin/pragma.js";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import {
  createSqliteAdapter,
  type SqliteAdapter,
} from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { asSqliteAdapter } from "../../../../../src/adapters/sqlite-native/adapter-capabilities.js";
import { wrapReadonlyGuards } from "../../../../../src/adapters/sqlite/tools/codemode-readonly-guards.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { parseToolFilter } from "../../../../../src/filtering/tool-filter.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";

class CustomBox {
  pragma = "cache_size";
  mask = 1;
}

function parseToolResponse(result: unknown): Record<string, unknown> {
  if (!isRecord(result)) {
    throw new Error("Unexpected MCP tool response shape");
  }
  if (isRecord(result["structuredContent"])) {
    return result["structuredContent"];
  }
  if (!Array.isArray(result["content"])) {
    throw new Error("Missing content in MCP tool response");
  }
  const first: unknown = result["content"][0];
  if (
    !isRecord(first) ||
    first["type"] !== "text" ||
    typeof first["text"] !== "string"
  ) {
    throw new Error("Missing text content in MCP tool response");
  }
  const match = /<database_output>\s*([\s\S]*?)\s*<\/database_output>/.exec(
    first["text"],
  );
  const rawJson = match?.[1] ?? first["text"];
  const parsed: unknown = JSON.parse(rawJson);
  if (!isRecord(parsed)) {
    throw new Error("Expected JSON object in MCP tool response text");
  }
  return parsed;
}

async function createMcpPair(
  adapter: NativeSqliteAdapter | SqliteAdapter,
): Promise<{
  mcpServer: McpServer;
  client: Client;
  close: () => Promise<void>;
}> {
  const mcpServer = new McpServer({
    name: "db-mcp-pragma-test",
    version: "1.0.0",
  });
  applyErrorPatch(mcpServer);
  adapter.registerTools(mcpServer, parseToolFilter("admin"));

  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({
    name: "pragma-test-client",
    version: "1.0.0",
  });

  await Promise.all([
    mcpServer.connect(serverTransport),
    client.connect(clientTransport),
  ]);

  return {
    mcpServer,
    client,
    close: async () => {
      await Promise.all([client.close(), mcpServer.close()]);
    },
  };
}

describe("sqlite_pragma_optimize and sqlite_pragma_settings dual schemas", () => {
  it("keeps top-level registration schemas as pure strict ZodObjects for MCP tools/list", () => {
    expect(PragmaOptimizeSchema).toBeInstanceOf(z.ZodObject);
    expect(PragmaSettingsSchema).toBeInstanceOf(z.ZodObject);

    const optJson = z.toJSONSchema(PragmaOptimizeSchema, { io: "input" });
    expect(optJson.additionalProperties).toBe(false);
    expect(Object.keys(optJson.properties ?? {}).sort()).toEqual([
      "alias",
      "database",
      "db",
      "mask",
      "schema",
    ]);
    expect(optJson.properties?.["mask"]).toEqual({
      description: "Optional optimization mask (default: 0xfffe)",
      type: "integer",
      minimum: 0,
      maximum: 2147483647,
    });
    expect(optJson.properties?.["schema"]).toEqual({
      description:
        "Optional database schema name (e.g., 'main', 'temp', or attached database alias)",
      type: "string",
    });

    const settingsJson = z.toJSONSchema(PragmaSettingsSchema, { io: "input" });
    expect(settingsJson.additionalProperties).toBe(false);
    expect(Object.keys(settingsJson.properties ?? {}).sort()).toEqual([
      "alias",
      "database",
      "db",
      "name",
      "newValue",
      "new_value",
      "pragma",
      "schema",
      "setting",
      "val",
      "value",
    ]);
    expect(settingsJson.properties?.["pragma"]).toEqual({
      description: "PRAGMA name (e.g., 'cache_size', 'journal_mode')",
      type: "string",
    });
    expect(settingsJson.properties?.["value"]).toEqual({
      description: "Value to set (omit to only read)",
      type: ["string", "number", "boolean"],
    });
  });

  it("validates PragmaOptimizeValidationSchema and PragmaOptimizeCodeModeValidationSchema edge cases and idempotency", () => {
    expect(PragmaOptimizeValidationSchema.parse(undefined)).toEqual({});
    expect(PragmaOptimizeValidationSchema.parse({})).toEqual({});
    expect(
      PragmaOptimizeValidationSchema.parse({ mask: null, schema: null }),
    ).toEqual({});
    expect(
      PragmaOptimizeValidationSchema.parse({
        mask: 65534,
        database: "main",
        schema: "main",
        db: "",
      }),
    ).toEqual({
      mask: 65534,
      schema: "main",
    });
    expect(
      PragmaOptimizeValidationSchema.parse({
        mask: 65534,
        database: "main",
      }),
    ).toEqual({
      mask: 65534,
      schema: "main",
    });
    expect(PragmaOptimizeValidationSchema.parse({ mask: -0 })).toEqual({
      mask: 0,
    });

    // Code Mode validation retains string, container, BigInt, and blank-canonical heuristics
    expect(
      PragmaOptimizeCodeModeValidationSchema.parse({
        mask: "65534",
        database: "main",
        schema: "",
      }),
    ).toEqual({
      mask: 65534,
      schema: "main",
    });
    expect(
      PragmaOptimizeCodeModeValidationSchema.parse({
        mask: ["1"],
        schema: new Set(["temp"]),
      }),
    ).toEqual({
      mask: 1,
      schema: "temp",
    });
    expect(PragmaOptimizeCodeModeValidationSchema.parse({ mask: 1n })).toEqual({
      mask: 1,
    });
    expect(PragmaOptimizeCodeModeValidationSchema.parse({ mask: -0 })).toEqual({
      mask: 0,
    });

    // Idempotency across registration -> validation schemas
    const regParsed = PragmaOptimizeSchema.parse({ mask: 1, db: "main" });
    expect(PragmaOptimizeValidationSchema.parse(regParsed)).toEqual({
      mask: 1,
      schema: "main",
    });
    expect(
      PragmaOptimizePostPreprocessSchema.safeParse({ mask: 65534 }).success,
    ).toBe(true);

    // Reject blank strings, radix prefixes, out-of-range, non-plain objects, dirty containers, Symbol/proto
    for (const invalid of [
      null,
      [],
      "1",
      new Date(),
      new Map(),
      new Set(),
      Object.create({ mask: 1 }),
      { mask: "" },
      { mask: "   " },
      { mask: '""' },
      { mask: "0xfffe" },
      { mask: "0b10" },
      { mask: -1 },
      { mask: 1.5 },
      { mask: 2147483648 },
      { mask: Number.NaN },
      { mask: Number.POSITIVE_INFINITY },
      { mask: 9007199254740993n },
      { mask: Object.assign(["1"], { extra: 1 }) },
      { schema: "" },
      { schema: "   " },
      { schema: Object.assign(new Set(["main"]), { extra: 1 }) },
      { unknownKey: 1 },
      { [Symbol("sym")]: 1 },
      JSON.parse('{"__proto__":{"polluted":true}}'),
    ]) {
      expect(PragmaOptimizeValidationSchema.safeParse(invalid).success).toBe(
        false,
      );
      expect(
        PragmaOptimizeCodeModeValidationSchema.safeParse(invalid).success,
      ).toBe(false);
    }
  });

  it("validates PragmaSettingsValidationSchema and PragmaSettingsCodeModeValidationSchema aliases, null fallback, and rejections", () => {
    expect(
      PragmaSettingsValidationSchema.parse({ name: "journal_mode" }),
    ).toEqual({
      pragma: "journal_mode",
    });
    expect(
      PragmaSettingsValidationSchema.parse({ setting: "function_list" }),
    ).toEqual({
      pragma: "function_list",
    });
    expect(
      PragmaSettingsValidationSchema.parse({
        pragma: "cache_size",
        name: "",
        value: null,
        new_value: -2000,
        schema: "main",
        db: "",
      }),
    ).toEqual({
      pragma: "cache_size",
      value: -2000,
      schema: "main",
    });
    expect(
      PragmaSettingsValidationSchema.parse({
        pragma: null,
        name: "cache_size",
        value: null,
        new_value: "-2000",
        db: "main",
      }),
    ).toEqual({
      pragma: "cache_size",
      value: "-2000",
      schema: "main",
    });
    expect(
      PragmaSettingsValidationSchema.parse({
        pragma: "foreign_keys",
        value: true,
      }),
    ).toEqual({
      pragma: "foreign_keys",
      value: true,
    });

    // Code Mode retains blank-canonical overrides, containers, and BigInt value coercion
    expect(
      PragmaSettingsCodeModeValidationSchema.parse({
        pragma: "",
        name: "cache_size",
      }),
    ).toEqual({
      pragma: "cache_size",
    });
    expect(
      PragmaSettingsCodeModeValidationSchema.parse({
        pragma: null,
        name: "cache_size",
        value: null,
        new_value: "-2000",
        schema: "",
        db: "main",
      }),
    ).toEqual({
      pragma: "cache_size",
      value: "-2000",
      schema: "main",
    });
    expect(
      PragmaSettingsCodeModeValidationSchema.parse({
        pragma: ["cache_size"],
        val: 1000n,
        schema: new Set(["main"]),
      }),
    ).toEqual({
      pragma: "cache_size",
      value: 1000,
      schema: "main",
    });

    // Preserve exact message expected by pragma-security.test.ts
    const emptyPragma = PragmaSettingsValidationSchema.safeParse({
      pragma: "",
    });
    expect(emptyPragma.success).toBe(false);
    if (!emptyPragma.success) {
      expect(emptyPragma.error.issues[0]?.message).toBe(
        "PRAGMA name cannot be empty",
      );
    }

    // Registration -> validation idempotency
    const regParsed = PragmaSettingsSchema.parse({
      name: "cache_size",
      new_value: -2000,
    });
    expect(PragmaSettingsValidationSchema.parse(regParsed)).toEqual({
      pragma: "cache_size",
      value: -2000,
    });
    expect(
      PragmaSettingsPostPreprocessSchema.safeParse({ pragma: "cache_size" })
        .success,
    ).toBe(true);

    for (const invalid of [
      undefined,
      null,
      [],
      "cache_size",
      {},
      { pragma: null },
      { name: "" },
      new Date(),
      Object.create({ pragma: "cache_size" }),
      { pragma: Object.assign(["cache_size"], { extra: 1 }) },
      { pragma: "cache_size", value: Object.assign(["WAL"], { extra: 1 }) },
      { pragma: "cache_size", value: { nested: 1 } },
      { pragma: "cache_size", value: Number.NaN },
      { pragma: "cache_size", value: Number.POSITIVE_INFINITY },
      { pragma: "cache_size", schema: new Date() },
      { pragma: "cache_size", extra: 1 },
      { pragma: "cache_size", [Symbol("sym")]: 1 },
      JSON.parse('{"pragma":"cache_size","__proto__":{"polluted":true}}'),
    ]) {
      expect(PragmaSettingsValidationSchema.safeParse(invalid).success).toBe(
        false,
      );
      expect(
        PragmaSettingsCodeModeValidationSchema.safeParse(invalid).success,
      ).toBe(false);
    }
  });
});

describe("E2E McpServer + InMemoryTransport for pragma_optimize and pragma_settings", () => {
  let tempDir: string;
  let nativeAdapter: NativeSqliteAdapter;
  let wasmAdapter: SqliteAdapter;
  let nativeMcp: Awaited<ReturnType<typeof createMcpPair>> | undefined;
  let wasmMcp: Awaited<ReturnType<typeof createMcpPair>> | undefined;

  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "db-mcp-pragma-test-"));
    const nativeDbPath = path.join(tempDir, "native.db");

    nativeAdapter = new NativeSqliteAdapter();
    await nativeAdapter.connect({
      type: "sqlite",
      connectionString: nativeDbPath,
    });
    nativeMcp = await createMcpPair(nativeAdapter);

    wasmAdapter = createSqliteAdapter();
    await wasmAdapter.connect({
      type: "sqlite",
      filePath: ":memory:",
    });
    wasmMcp = await createMcpPair(wasmAdapter);
  });

  afterEach(() => {
    clearToolScopes();
  });

  afterAll(async () => {
    await Promise.all([
      nativeMcp !== undefined ? nativeMcp.close() : Promise.resolve(),
      wasmMcp !== undefined ? wasmMcp.close() : Promise.resolve(),
    ]);
    await Promise.all([nativeAdapter.disconnect(), wasmAdapter.disconnect()]);
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const requirePair = (
    pair: Awaited<ReturnType<typeof createMcpPair>> | undefined,
  ): Awaited<ReturnType<typeof createMcpPair>> => {
    if (pair === undefined) {
      throw new Error("MCP pair was not initialized");
    }
    return pair;
  };

  it("exposes full property schemas in MCP tools/list on Native and WASM", async () => {
    for (const { client } of [requirePair(nativeMcp), requirePair(wasmMcp)]) {
      const listed = await client.listTools();
      const optTool = listed.tools.find(
        (t) => t.name === "sqlite_pragma_optimize",
      );
      const settingsTool = listed.tools.find(
        (t) => t.name === "sqlite_pragma_settings",
      );

      expect(optTool?.inputSchema.additionalProperties).toBe(false);
      expect(optTool?.inputSchema.properties?.["mask"]).toEqual({
        description: "Optional optimization mask (default: 0xfffe)",
        type: "integer",
        minimum: 0,
        maximum: 2147483647,
      });

      expect(settingsTool?.inputSchema.additionalProperties).toBe(false);
      expect(settingsTool?.inputSchema.properties?.["pragma"]).toEqual({
        description: "PRAGMA name (e.g., 'cache_size', 'journal_mode')",
        type: "string",
      });
      expect(settingsTool?.inputSchema.properties?.["new_value"]).toEqual({
        description: "Alias for value",
        type: ["string", "number", "boolean"],
      });
    }
  });

  it("executes sqlite_pragma_optimize happy paths and structured errors over MCP", async () => {
    const nativeClient = requirePair(nativeMcp).client;
    const wasmClient = requirePair(wasmMcp).client;
    // Attach an auxiliary DB on native to test attached schema targeting
    const attachRes = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_attach_database",
        arguments: { path: ":memory:", alias: "aux_opt" },
      }),
    );
    expect(attachRes["success"]).toBe(true);

    try {
      for (const args of [
        {},
        { mask: 65534 },
        { mask: 1, schema: "main" },
        { database: "main" },
        { mask: null, schema: null },
        { schema: '"main"' },
        { schema: "main", db: "" },
        { mask: 1, schema: "aux_opt" },
      ]) {
        const res = parseToolResponse(
          await nativeClient.callTool({
            name: "sqlite_pragma_optimize",
            arguments: args,
          }),
        );
        expect(res["success"]).toBe(true);
      }

      // WASM default + mask + boundary values + structured errors
      for (const wasmArgs of [
        {},
        { mask: 0 },
        { mask: 65534 },
        { mask: 1 },
        { mask: 2147483647 },
      ]) {
        const wasmOpt = parseToolResponse(
          await wasmClient.callTool({
            name: "sqlite_pragma_optimize",
            arguments: wasmArgs,
          }),
        );
        expect(wasmOpt["success"]).toBe(true);
        if (wasmArgs.mask === 1 || wasmArgs.mask === 2147483647) {
          expect(Array.isArray(wasmOpt["queries"])).toBe(true);
        } else {
          expect(wasmOpt["queries"]).toBeUndefined();
        }
      }
      const wasmMissingDb = parseToolResponse(
        await wasmClient.callTool({
          name: "sqlite_pragma_optimize",
          arguments: { schema: "nonexistent_db" },
        }),
      );
      expect(wasmMissingDb["success"]).toBe(false);
      expect(wasmMissingDb["code"]).toBe("DATABASE_NOT_FOUND");

      // Validation & domain errors (including literal direct-MCP gating)
      for (const badArgs of [
        { mask: "" },
        { mask: "   " },
        { mask: '""' },
        { mask: "1" },
        { mask: ["1"] },
        { mask: "0xfffe" },
        { mask: -1 },
        { mask: 2147483648 },
        { mask: 1.5 },
        { schema: "" },
        { schema: "", db: "main" },
        { schema: ["main"] },
        { unknownKey: 1 },
      ]) {
        const errRes = parseToolResponse(
          await nativeClient.callTool({
            name: "sqlite_pragma_optimize",
            arguments: badArgs,
          }),
        );
        expect(errRes["success"]).toBe(false);
        expect(errRes["code"]).toBe("VALIDATION_ERROR");
      }

      const missingSchema = parseToolResponse(
        await nativeClient.callTool({
          name: "sqlite_pragma_optimize",
          arguments: { schema: "nonexistent_db" },
        }),
      );
      expect(missingSchema["success"]).toBe(false);
      expect(missingSchema["code"]).toBe("DATABASE_NOT_FOUND");

      const invalidIdent = parseToolResponse(
        await nativeClient.callTool({
          name: "sqlite_pragma_optimize",
          arguments: { schema: "main." },
        }),
      );
      expect(invalidIdent["success"]).toBe(false);
      expect(invalidIdent["code"]).toBe("INVALID_IDENTIFIER");
    } finally {
      await nativeClient.callTool({
        name: "sqlite_detach_database",
        arguments: { alias: "aux_opt" },
      });
    }
  });

  it("executes sqlite_pragma_settings aliases, writes, redaction, and structured errors over MCP", async () => {
    const nativeClient = requirePair(nativeMcp).client;
    const wasmClient = requirePair(wasmMcp).client;
    const readNameAlias = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_pragma_settings",
        arguments: { name: "cache_size" },
      }),
    );
    expect(readNameAlias["success"]).toBe(true);

    const readSettingAlias = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_pragma_settings",
        arguments: { setting: "function_list" },
      }),
    );
    expect(readSettingAlias["success"]).toBe(true);

    const populatedCanonicalBlankAlias = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_pragma_settings",
        arguments: { pragma: "cache_size", name: "" },
      }),
    );
    expect(populatedCanonicalBlankAlias["success"]).toBe(true);

    const blankCanonicalErr = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_pragma_settings",
        arguments: { pragma: "", name: "cache_size" },
      }),
    );
    expect(blankCanonicalErr["success"]).toBe(false);
    expect(blankCanonicalErr["code"]).toBe("VALIDATION_ERROR");

    const outerQuotedQualifiedErr = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_pragma_settings",
        arguments: { pragma: '"main.cache_size"' },
      }),
    );
    expect(outerQuotedQualifiedErr["success"]).toBe(false);
    expect(outerQuotedQualifiedErr["code"]).toBe("VALIDATION_ERROR");

    for (const containerBad of [
      { pragma: ["cache_size"] },
      { pragma: "cache_size", value: ["2000"] },
      { pragma: "cache_size", schema: ["main"] },
    ]) {
      const containerErr = parseToolResponse(
        await nativeClient.callTool({
          name: "sqlite_pragma_settings",
          arguments: containerBad,
        }),
      );
      expect(containerErr["success"]).toBe(false);
      expect(containerErr["code"]).toBe("VALIDATION_ERROR");
    }

    const fallbackNullPragma = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_pragma_settings",
        arguments: { pragma: null, setting: "cache_size" },
      }),
    );
    expect(fallbackNullPragma["success"]).toBe(true);

    const writeNewValueSnake = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_pragma_settings",
        arguments: { pragma: "cache_size", value: null, new_value: -2000 },
      }),
    );
    expect(writeNewValueSnake["success"]).toBe(true);
    expect(writeNewValueSnake["newValue"]).toBe(-2000);

    const redactedKey = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_pragma_settings",
        arguments: { pragma: "key" },
      }),
    );
    expect(redactedKey["success"]).toBe(true);
    expect(redactedKey["value"]).toBe("[REDACTED]");

    const wasmRead = parseToolResponse(
      await wasmClient.callTool({
        name: "sqlite_pragma_settings",
        arguments: { pragma: "cache_size" },
      }),
    );
    expect(wasmRead["success"]).toBe(true);

    // Structured handler error on {} (required for zod-sweep parity)
    const emptyErr = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_pragma_settings",
        arguments: {},
      }),
    );
    expect(emptyErr["success"]).toBe(false);
    expect(emptyErr["code"]).toBe("VALIDATION_ERROR");

    const blankErr = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_pragma_settings",
        arguments: { pragma: "" },
      }),
    );
    expect(blankErr["success"]).toBe(false);
    expect(blankErr["error"]).toBe("pragma: PRAGMA name cannot be empty");

    const blockedWrite = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_pragma_settings",
        arguments: { pragma: "user_version", value: 1 },
      }),
    );
    expect(blockedWrite["success"]).toBe(false);
    expect(blockedWrite["code"]).toBe("SECURITY_ERROR");

    const unknownPragma = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_pragma_settings",
        arguments: { pragma: "nonexistent_pragma_xyz" },
      }),
    );
    expect(unknownPragma["success"]).toBe(false);

    const badJournal = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_pragma_settings",
        arguments: { pragma: "journal_mode", value: "INVALID" },
      }),
    );
    expect(badJournal["success"]).toBe(false);

    // Direct MCP calls must validate literal inputs deterministically without Code Mode swapping
    const literalTempJournal = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_pragma_settings",
        arguments: { pragma: "journal_mode", value: "temp" },
      }),
    );
    expect(literalTempJournal["success"]).toBe(false);
    expect(literalTempJournal["code"]).toBe("VALIDATION_ERROR");

    const literalMainUserVersion = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_pragma_settings",
        arguments: { pragma: "user_version", value: "main" },
      }),
    );
    expect(literalMainUserVersion["success"]).toBe(false);
    expect(literalMainUserVersion["code"]).toBe("SECURITY_ERROR");

    const literalMainCacheSize = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_pragma_settings",
        arguments: { pragma: "cache_size", value: "main" },
      }),
    );
    expect(literalMainCacheSize["success"]).toBe(false);
    expect(literalMainCacheSize["code"]).toBe("VALIDATION_ERROR");

    // Empty-returning valid PRAGMAs (index_xinfo, mmap_size on temp/memory/WASM)
    const emptyIndexXinfo = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_pragma_settings",
        arguments: { pragma: "index_xinfo" },
      }),
    );
    expect(emptyIndexXinfo["success"]).toBe(true);
    expect(emptyIndexXinfo["value"]).toEqual([]);

    const tempMmapRead = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_pragma_settings",
        arguments: { pragma: "mmap_size", schema: "temp" },
      }),
    );
    expect(tempMmapRead["success"]).toBe(true);
    expect(tempMmapRead["value"]).toBeNull();

    const tempMmapWrite = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_pragma_settings",
        arguments: { pragma: "mmap_size", schema: "temp", value: 1048576 },
      }),
    );
    expect(tempMmapWrite["success"]).toBe(true);
    expect(tempMmapWrite["oldValue"]).toBeNull();
    expect(tempMmapWrite["newValue"]).toBeNull();

    const wasmMmapRead = parseToolResponse(
      await wasmClient.callTool({
        name: "sqlite_pragma_settings",
        arguments: { pragma: "mmap_size" },
      }),
    );
    expect(wasmMmapRead["success"]).toBe(true);
    expect(wasmMmapRead["value"] === null || typeof wasmMmapRead["value"] === "number").toBe(true);

    const wasmCacheWrite = parseToolResponse(
      await wasmClient.callTool({
        name: "sqlite_pragma_settings",
        arguments: { pragma: "cache_size", value: -2000 },
      }),
    );
    expect(wasmCacheWrite["success"]).toBe(true);
    expect(wasmCacheWrite["newValue"]).toBe(-2000);

    const wasmBlockedWrite = parseToolResponse(
      await wasmClient.callTool({
        name: "sqlite_pragma_settings",
        arguments: { pragma: "user_version", value: 1 },
      }),
    );
    expect(wasmBlockedWrite["success"]).toBe(false);
    expect(wasmBlockedWrite["code"]).toBe("SECURITY_ERROR");

    const wasmEmptyErr = parseToolResponse(
      await wasmClient.callTool({
        name: "sqlite_pragma_settings",
        arguments: {},
      }),
    );
    expect(wasmEmptyErr["success"]).toBe(false);
    expect(wasmEmptyErr["code"]).toBe("VALIDATION_ERROR");
  });

  it("maintains Code Mode api.admin parity for pragmaOptimize and pragmaSettings", async () => {
    const api = createSqliteApi(nativeAdapter.getToolDefinitions());

    const optRes = await api.admin.pragmaOptimize({ mask: 1 });
    expect(optRes).toMatchObject({ success: true });

    const optStrMaskRes = await api.admin.pragmaOptimize({
      mask: "1",
      schema: "",
      db: "main",
    } as never);
    expect(optStrMaskRes).toMatchObject({ success: true });

    const optBigIntRes = await api.admin.pragmaOptimize(1n, "main");
    expect(optBigIntRes).toMatchObject({ success: true });

    const blankMaskRes = await api.admin.pragmaOptimize({ mask: "" });
    expect(blankMaskRes).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
    });

    const settingsRes = await api.admin.pragmaSettings({
      name: "cache_size",
      new_value: -4000,
    });
    expect(settingsRes).toMatchObject({
      success: true,
      newValue: -4000,
    });

    const settingsBlankCanonRes = await api.admin.pragmaSettings({
      pragma: "",
      name: "cache_size",
      schema: "",
      db: "main",
    });
    expect(settingsBlankCanonRes).toMatchObject({
      success: true,
      pragma: "main.cache_size",
    });

    const settingsOuterQuotedRes = await api.admin.pragmaSettings({
      pragma: '"main.cache_size"',
    });
    expect(settingsOuterQuotedRes).toMatchObject({
      success: true,
      pragma: "main.cache_size",
    });

    const settingsContainerBigIntRes = await api.admin.pragmaSettings({
      pragma: ["cache_size"],
      val: 1000n,
      schema: new Set(["main"]),
    } as never);
    expect(settingsContainerBigIntRes).toMatchObject({
      success: true,
      pragma: "main.cache_size",
      newValue: 1000,
    });

    const swappedReadRes = await api.admin.pragmaSettings("cache_size", "temp");
    expect(swappedReadRes).toMatchObject({
      success: true,
      pragma: "temp.cache_size",
    });
  });

  it("gates Code Mode heuristics behind context.isCodeMode === true on Direct MCP", () => {
    const formatCase = (obj: unknown): string =>
      JSON.stringify(obj, (_k, v: unknown) =>
        typeof v === "bigint" ? `${v.toString()}n` : v,
      );

    for (const badOptimize of [
      { mask: "1" },
      { mask: ["1"] },
      { mask: new Set(["1"]) },
      { mask: 1n },
      { schema: ["main"] },
      { schema: new Set(["main"]) },
    ]) {
      expect(
        PragmaOptimizeSchema.safeParse(badOptimize).success,
        formatCase(badOptimize),
      ).toBe(false);
      expect(
        PragmaOptimizeValidationSchema.safeParse(badOptimize).success,
        formatCase(badOptimize),
      ).toBe(false);
    }

    expect(
      PragmaOptimizeValidationSchema.safeParse({ schema: "", db: "main" })
        .success,
    ).toBe(false);

    for (const badSettings of [
      { pragma: ["cache_size"] },
      { pragma: new Set(["cache_size"]) },
      { name: ["cache_size"] },
      { setting: new Set(["cache_size"]) },
      { pragma: "cache_size", value: ["2000"] },
      { pragma: "cache_size", value: new Set([2000]) },
      { pragma: "cache_size", value: 1000n },
      { pragma: "cache_size", newValue: [1000] },
      { pragma: "cache_size", new_value: 1000n },
      { pragma: "cache_size", val: new Set([1000]) },
      { pragma: "cache_size", schema: ["main"] },
      { pragma: "cache_size", schema: new Set(["main"]) },
    ]) {
      expect(
        PragmaSettingsSchema.safeParse(badSettings).success,
        formatCase(badSettings),
      ).toBe(false);
      expect(
        PragmaSettingsValidationSchema.safeParse(badSettings).success,
        formatCase(badSettings),
      ).toBe(false);
    }

    for (const blankCanonicalSettings of [
      { pragma: "", name: "cache_size" },
      { pragma: "cache_size", schema: "", db: "main" },
    ]) {
      expect(
        PragmaSettingsValidationSchema.safeParse(blankCanonicalSettings)
          .success,
        formatCase(blankCanonicalSettings),
      ).toBe(false);
    }
  });

  it("rejects non-plain prototypes, dirty containers, Symbol/__proto__/constructor/prototype, and cycles across Direct, Code Mode, and Native+WASM handlers", async () => {
    const protoPayload = JSON.parse('{"__proto__":{"polluted":true}}') as unknown;
    const nonEnumProto = { pragma: "cache_size" };
    Object.defineProperty(nonEnumProto, "__proto__", {
      value: { polluted: true },
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const nonEnumCtorOpt = {};
    Object.defineProperty(nonEnumCtorOpt, "constructor", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const nonEnumPrototypeOpt = {};
    Object.defineProperty(nonEnumPrototypeOpt, "prototype", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const nonEnumCtorSettings = { pragma: "cache_size" };
    Object.defineProperty(nonEnumCtorSettings, "constructor", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const nonEnumPrototypeSettings = { pragma: "cache_size" };
    Object.defineProperty(nonEnumPrototypeSettings, "prototype", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const nonEnumSymbolSettings = { pragma: "cache_size" };
    Object.defineProperty(nonEnumSymbolSettings, Symbol("hidden"), {
      value: "polluted",
      enumerable: false,
    });

    const cyclicObjOpt: Record<string, unknown> = {};
    cyclicObjOpt["self"] = cyclicObjOpt;
    const cyclicObjSettings: Record<string, unknown> = { pragma: "cache_size" };
    cyclicObjSettings["self"] = cyclicObjSettings;
    const cyclicArray: unknown[] = [];
    cyclicArray.push(cyclicArray);
    const cyclicSet = new Set<unknown>();
    cyclicSet.add(cyclicSet);
    const cyclicMap = new Map<string, unknown>();
    cyclicMap.set("pragma", cyclicMap);

    const nonEnumCtorStrArr = ["cache_size"];
    Object.defineProperty(nonEnumCtorStrArr, "constructor", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const nonEnumCtorSet = new Set(["main"]);
    Object.defineProperty(nonEnumCtorSet, "constructor", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });

    const sparseMaskArray: unknown[] = [];
    sparseMaskArray[2] = 1;
    const sparseStrArray: unknown[] = [];
    sparseStrArray[2] = "cache_size";

    const nonPlainTopLevel: unknown[] = [
      null,
      42,
      "cache_size",
      true,
      Symbol("bad"),
      () => ({}),
      42n,
      [],
      sparseMaskArray,
      new Date(),
      /cache_size/,
      new Error("boom"),
      new URL("https://example.com"),
      new Map([["pragma", "cache_size"]]),
      new Set(["cache_size"]),
      new Uint8Array([1, 2]),
      new Int32Array([1, 2]),
      new ArrayBuffer(8),
      new CustomBox(),
      Object.create({ pragma: "cache_size" }),
      protoPayload,
      cyclicArray,
      cyclicSet,
      cyclicMap,
    ];

    const invalidOptimizeInputs: unknown[] = [
      ...nonPlainTopLevel,
      { mask: 1, constructor: "polluted" },
      { mask: 1, prototype: "polluted" },
      nonEnumCtorOpt,
      nonEnumPrototypeOpt,
      cyclicObjOpt,
      { mask: cyclicArray },
      { mask: sparseMaskArray },
      { mask: Symbol("bad") },
      { mask: () => 1 },
      { mask: [] },
      { mask: ["1", "2"] },
      { mask: { nested: 1 } },
      { mask: new Set() },
      { schema: cyclicSet },
      { schema: sparseStrArray },
      { schema: nonEnumCtorStrArr },
      { schema: nonEnumCtorSet },
      { schema: [] },
      { schema: ["main", "temp"] },
      { schema: { nested: "main" } },
      { mask: new Uint8Array([1]) },
      { schema: new URL("https://example.com") },
      { [Symbol("extra")]: 1 },
    ];

    const invalidSettingsInputs: unknown[] = [
      undefined,
      ...nonPlainTopLevel,
      { pragma: "cache_size", constructor: "polluted" },
      { pragma: "cache_size", prototype: "polluted" },
      nonEnumProto,
      nonEnumCtorSettings,
      nonEnumPrototypeSettings,
      nonEnumSymbolSettings,
      cyclicObjSettings,
      { pragma: cyclicArray },
      { pragma: sparseStrArray },
      { pragma: Symbol("bad") },
      { pragma: () => "cache_size" },
      { pragma: [] },
      { pragma: ["cache_size", "journal_mode"] },
      { pragma: { nested: "cache_size" } },
      { pragma: "cache_size", value: cyclicObjSettings },
      { pragma: "cache_size", value: cyclicArray },
      { pragma: "cache_size", value: sparseMaskArray },
      { pragma: "cache_size", value: Symbol("bad") },
      { pragma: "cache_size", value: () => 1 },
      { pragma: "cache_size", value: [] },
      { pragma: "cache_size", value: ["a", "b"] },
      { pragma: "cache_size", value: { nested: 1 } },
      { pragma: "cache_size", value: new Set() },
      { pragma: "cache_size", schema: cyclicSet },
      { pragma: "cache_size", schema: sparseStrArray },
      { pragma: "cache_size", schema: [] },
      { pragma: "cache_size", schema: ["main", "temp"] },
      { pragma: "cache_size", schema: { nested: "main" } },
      { pragma: nonEnumCtorStrArr },
      { pragma: "cache_size", schema: nonEnumCtorSet },
      { pragma: "cache_size", value: new RegExp("x") },
      { pragma: "cache_size", value: new Error("err") },
      { pragma: "cache_size", value: new Uint8Array([1]) },
    ];

    const nativeOptTool = nativeAdapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_pragma_optimize");
    const nativeSettingsTool = nativeAdapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_pragma_settings");
    const wasmOptTool = wasmAdapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_pragma_optimize");
    const wasmSettingsTool = wasmAdapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_pragma_settings");
    expect(nativeOptTool).toBeDefined();
    expect(nativeSettingsTool).toBeDefined();
    expect(wasmOptTool).toBeDefined();
    expect(wasmSettingsTool).toBeDefined();

    const ctx = {
      timestamp: new Date(),
      requestId: "hygiene-test",
    };
    const cmCtx = {
      timestamp: new Date(),
      requestId: "cm-hygiene-test",
      isCodeMode: true,
    };

    for (const badOpt of invalidOptimizeInputs) {
      const directParsed = PragmaOptimizeValidationSchema.safeParse(badOpt);
      expect(directParsed.success).toBe(false);
      if (!directParsed.success) {
        expect(directParsed.error.message).not.toMatch(/received symbol/i);
      }
      const cmParsed = PragmaOptimizeCodeModeValidationSchema.safeParse(badOpt);
      expect(cmParsed.success).toBe(false);
      if (!cmParsed.success) {
        expect(cmParsed.error.message).not.toMatch(/received symbol/i);
      }
      for (const tool of [nativeOptTool, wasmOptTool]) {
        for (const callCtx of [ctx, cmCtx]) {
          const res = (await tool?.handler(badOpt, callCtx as never)) as Record<
            string,
            unknown
          >;
          expect(res["success"]).toBe(false);
          expect(res["code"]).toBe("VALIDATION_ERROR");
          expect(res["category"]).toBe("validation");
          expect(res["recoverable"]).toBe(false);
          expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
        }
      }
    }

    for (const badSettings of invalidSettingsInputs) {
      const directParsed =
        PragmaSettingsValidationSchema.safeParse(badSettings);
      expect(directParsed.success).toBe(false);
      if (!directParsed.success) {
        expect(directParsed.error.message).not.toMatch(/received symbol/i);
      }
      const cmParsed =
        PragmaSettingsCodeModeValidationSchema.safeParse(badSettings);
      expect(cmParsed.success).toBe(false);
      if (!cmParsed.success) {
        expect(cmParsed.error.message).not.toMatch(/received symbol/i);
      }
      for (const tool of [nativeSettingsTool, wasmSettingsTool]) {
        for (const callCtx of [ctx, cmCtx]) {
          const res = (await tool?.handler(
            badSettings,
            callCtx as never,
          )) as Record<string, unknown>;
          expect(res["success"]).toBe(false);
          expect(res["code"]).toBe("VALIDATION_ERROR");
          expect(res["category"]).toBe("validation");
          expect(res["recoverable"]).toBe(false);
          expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
        }
      }
    }
  });

  it("shields Symbol inputs on registration schemas and rejects conflicting aliases across Direct, Code Mode, and Native+WASM MCP", async () => {
    for (const symRes of [
      PragmaOptimizeSchema.safeParse({ mask: Symbol("bad") }),
      PragmaOptimizeSchema.safeParse({ schema: Symbol("bad") }),
      PragmaSettingsSchema.safeParse({ pragma: Symbol("bad") }),
      PragmaSettingsSchema.safeParse({
        pragma: "cache_size",
        value: Symbol("bad"),
      }),
      PragmaSettingsSchema.safeParse({
        pragma: "cache_size",
        schema: Symbol("bad"),
      }),
    ]) {
      expect(symRes.success).toBe(false);
      if (!symRes.success) {
        expect(symRes.error.issues.map((i) => i.message).join("; ")).not.toContain(
          "received symbol",
        );
      }
    }

    // Matching trimmed/scalar aliases succeed and deduplicate cleanly
    expect(
      PragmaOptimizeValidationSchema.parse({
        schema: "  main  ",
        database: "main",
      }),
    ).toEqual({ schema: "main" });
    expect(
      PragmaOptimizeValidationSchema.parse({
        database: "  main  ",
        db: "main",
      }),
    ).toEqual({ schema: "main" });
    expect(
      PragmaOptimizeCodeModeValidationSchema.parse({
        schema: ["main"],
        database: "main",
      }),
    ).toEqual({ schema: "main" });

    expect(
      PragmaSettingsValidationSchema.parse({
        pragma: "  cache_size  ",
        name: "cache_size",
        value: 0,
        newValue: -0,
        schema: "  main  ",
        db: "main",
      }),
    ).toEqual({ pragma: "cache_size", value: 0, schema: "main" });
    expect(
      PragmaSettingsCodeModeValidationSchema.parse({
        pragma: ["cache_size"],
        name: "cache_size",
        val: 1000n,
        newValue: 1000,
        schema: new Set(["main"]),
        db: "main",
      }),
    ).toEqual({ pragma: "cache_size", value: 1000, schema: "main" });

    // Conflicting aliases are rejected cleanly in Direct MCP, Code Mode, and over Native+WASM MCP
    const nativeClient = requirePair(nativeMcp).client;
    const wasmClient = requirePair(wasmMcp).client;

    const conflictingOptimizeInputs: Record<string, unknown>[] = [
      { schema: "main", database: "temp" },
      { database: "main", db: "temp" },
      { schema: "main", alias: "nonexistent_db" },
    ];
    for (const badOpt of conflictingOptimizeInputs) {
      expect(PragmaOptimizeValidationSchema.safeParse(badOpt).success).toBe(
        false,
      );
      expect(
        PragmaOptimizeCodeModeValidationSchema.safeParse(badOpt).success,
      ).toBe(false);
      for (const client of [nativeClient, wasmClient]) {
        const res = parseToolResponse(
          await client.callTool({
            name: "sqlite_pragma_optimize",
            arguments: badOpt,
          }),
        );
        expect(res["success"]).toBe(false);
        expect(res["code"]).toBe("VALIDATION_ERROR");
      }
    }
    expect(
      PragmaOptimizeCodeModeValidationSchema.safeParse({
        schema: ["main"],
        database: ["temp"],
      }).success,
    ).toBe(false);

    const conflictingSettingsInputs: Record<string, unknown>[] = [
      { pragma: "cache_size", name: "journal_mode" },
      { name: "cache_size", setting: "journal_mode" },
      { pragma: "cache_size", value: -2000, newValue: -4000 },
      { pragma: "cache_size", newValue: -2000, new_value: -4000 },
      { pragma: "cache_size", value: -2000, newValue: "-2000" },
      { pragma: "cache_size", value: "", newValue: -2000 },
      { pragma: "cache_size", newValue: "", new_value: -2000 },
      { pragma: "cache_size", value: -2000, val: "" },
      { pragma: "cache_size", schema: "main", database: "temp" },
      { pragma: "cache_size", database: "main", db: "temp" },
      { pragma: "main.cache_size", schema: "main", database: "temp" },
    ];
    for (const badSettings of conflictingSettingsInputs) {
      expect(
        PragmaSettingsValidationSchema.safeParse(badSettings).success,
      ).toBe(false);
      expect(
        PragmaSettingsCodeModeValidationSchema.safeParse(badSettings).success,
      ).toBe(false);
      for (const client of [nativeClient, wasmClient]) {
        const res = parseToolResponse(
          await client.callTool({
            name: "sqlite_pragma_settings",
            arguments: badSettings,
          }),
        );
        expect(res["success"]).toBe(false);
        expect(res["code"]).toBe("VALIDATION_ERROR");
      }
    }
    for (const cmConflict of [
      { pragma: "cache_size", value: 1000n, newValue: 2000 },
      { pragma: ["cache_size"], name: ["journal_mode"] },
    ]) {
      expect(
        PragmaSettingsCodeModeValidationSchema.safeParse(cmConflict).success,
      ).toBe(false);
    }

    const api = createSqliteApi(nativeAdapter.getToolDefinitions());
    const cmOptConflict = await api.admin.pragmaOptimize({
      schema: "main",
      database: "temp",
    });
    expect(cmOptConflict).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
    });
    const cmSetConflict = await api.admin.pragmaSettings({
      pragma: "cache_size",
      value: 1000,
      newValue: 2000,
    });
    expect(cmSetConflict).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
    });
  });

  it("rejects side-effect-only PRAGMAs (optimize, shrink_memory) in sqlite_pragma_settings without executing SQL", async () => {
    const nativeClient = requirePair(nativeMcp).client;
    const wasmClient = requirePair(wasmMcp).client;

    const nativeSpy = vi.spyOn(nativeAdapter, "executeQuery");
    const wasmSpy = vi.spyOn(wasmAdapter, "executeQuery");
    try {
      for (const pragmaName of ["optimize", "shrink_memory"]) {
        nativeSpy.mockClear();
        wasmSpy.mockClear();

        for (const client of [nativeClient, wasmClient]) {
          const res = parseToolResponse(
            await client.callTool({
              name: "sqlite_pragma_settings",
              arguments: { pragma: pragmaName },
            }),
          );
          expect(res["success"]).toBe(false);
          expect(res["code"]).toBe("VALIDATION_ERROR");
          expect(String(res["error"])).toContain("Unknown or write-only PRAGMA");
        }

        const nativeCalls = nativeSpy.mock.calls.map(([sql]) => sql);
        const wasmCalls = wasmSpy.mock.calls.map(([sql]) => sql);
        expect(
          nativeCalls.some((sql) =>
            new RegExp(`PRAGMA\\s+.*${pragmaName}`, "i").test(sql),
          ),
        ).toBe(false);
        expect(
          wasmCalls.some((sql) =>
            new RegExp(`PRAGMA\\s+.*${pragmaName}`, "i").test(sql),
          ),
        ).toBe(false);
      }
    } finally {
      nativeSpy.mockRestore();
      wasmSpy.mockRestore();
    }

    // Error ordering: missing database & blocked write still take precedence
    const missingDbOpt = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_pragma_settings",
        arguments: { pragma: "no_such_db.optimize" },
      }),
    );
    expect(missingDbOpt["success"]).toBe(false);
    expect(missingDbOpt["code"]).toBe("DATABASE_NOT_FOUND");

    const blockedWriteOpt = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_pragma_settings",
        arguments: { pragma: "optimize", value: 1 },
      }),
    );
    expect(blockedWriteOpt["success"]).toBe(false);
    expect(blockedWriteOpt["code"]).toBe("SECURITY_ERROR");
  });

  it("verifies Native and WASM parity across writable PRAGMAs and pragma_optimize masks over MCP", async () => {
    const nativeClient = requirePair(nativeMcp).client;
    const wasmClient = requirePair(wasmMcp).client;

    for (const client of [nativeClient, wasmClient]) {
      const optAllCheck = parseToolResponse(
        await client.callTool({
          name: "sqlite_pragma_optimize",
          arguments: { mask: 0x10001, schema: "main" },
        }),
      );
      expect(optAllCheck["success"]).toBe(true);
      expect(Array.isArray(optAllCheck["queries"])).toBe(true);

      const syncWrite = parseToolResponse(
        await client.callTool({
          name: "sqlite_pragma_settings",
          arguments: { pragma: "synchronous", value: "NORMAL" },
        }),
      );
      expect(syncWrite["success"]).toBe(true);
      expect(syncWrite["newValue"]).toBe(1);

      const fkWrite = parseToolResponse(
        await client.callTool({
          name: "sqlite_pragma_settings",
          arguments: { pragma: "foreign_keys", value: false },
        }),
      );
      expect(fkWrite["success"]).toBe(true);
      expect(fkWrite["newValue"]).toBe(0);

      const busyWrite = parseToolResponse(
        await client.callTool({
          name: "sqlite_pragma_settings",
          arguments: { pragma: "busy_timeout", value: 2500 },
        }),
      );
      expect(busyWrite["success"]).toBe(true);
      expect(busyWrite["newValue"]).toBe(2500);
    }
  });

  it("enforces Code Mode normalization parity for single-arg, snake_case collisions, positional overrides, dirty containers, prototypes, Symbols, quoted-empty aliases, and readonly guards on Native and WASM", async () => {
    const nativeClient = requirePair(nativeMcp).client;
    const wasmClient = requirePair(wasmMcp).client;

    // Direct MCP quoted-empty and escaped embedded-quote checks across Native and WASM
    for (const client of [nativeClient, wasmClient]) {
      for (const badOptDirect of [
        { schema: '""', database: "main" },
        { schema: "main", database: '""' },
      ]) {
        expect(
          parseToolResponse(
            await client.callTool({
              name: "sqlite_pragma_optimize",
              arguments: badOptDirect,
            }),
          ),
        ).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
      }
      for (const badSettingsDirect of [
        { pragma: '""', name: "cache_size" },
        { pragma: "cache_size", name: '""' },
        { pragma: "cache_size", schema: '""', db: "main" },
        { pragma: "cache_size", schema: "main", db: '""' },
        { pragma: "cache_size", newValue: -2000, new_value: -4000 },
        { pragma: "cache_size", newValue: "", new_value: -2000 },
      ]) {
        expect(
          parseToolResponse(
            await client.callTool({
              name: "sqlite_pragma_settings",
              arguments: badSettingsDirect,
            }),
          ),
        ).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
      }

      expect(
        parseToolResponse(
          await client.callTool({
            name: "sqlite_pragma_optimize",
            arguments: { schema: 'a"b' },
          }),
        ),
      ).toMatchObject({
        success: false,
        code: "DATABASE_NOT_FOUND",
        details: expect.objectContaining({ resourceName: 'a"b' }),
      });
      expect(
        parseToolResponse(
          await client.callTool({
            name: "sqlite_pragma_settings",
            arguments: { pragma: "cache_size", schema: 'a"b' },
          }),
        ),
      ).toMatchObject({
        success: false,
        code: "DATABASE_NOT_FOUND",
        details: expect.objectContaining({ resourceName: 'a"b' }),
      });
    }

    const sparseLen1: unknown[] = [];
    sparseLen1.length = 1;
    const sparseMulti: unknown[] = [];
    sparseMulti[2] = "cache_size";
    const dirtyArrOpt = Object.assign([1], { extra: true });
    const dirtySetOpt = Object.assign(new Set([1]), { extra: true });
    const dirtyMapOpt = Object.assign(new Map([["mask", 1]]), { extra: true });
    const dirtyArrSettings = Object.assign(["cache_size"], { extra: true });
    const dirtySetSettings = Object.assign(new Set(["cache_size"]), {
      extra: true,
    });
    const dirtyMapSettings = Object.assign(
      new Map([["pragma", "cache_size"]]),
      { extra: true },
    );
    const nonEnumProtoOpt = { mask: 1 };
    Object.defineProperty(nonEnumProtoOpt, "__proto__", {
      value: { polluted: true },
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const nonEnumCtorOpt = { mask: 1 };
    Object.defineProperty(nonEnumCtorOpt, "constructor", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const nonEnumPrototypeOpt = { mask: 1 };
    Object.defineProperty(nonEnumPrototypeOpt, "prototype", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const nonEnumProtoSettings = { pragma: "cache_size" };
    Object.defineProperty(nonEnumProtoSettings, "__proto__", {
      value: { polluted: true },
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const nonEnumCtorSettings = { pragma: "cache_size" };
    Object.defineProperty(nonEnumCtorSettings, "constructor", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const nonEnumPrototypeSettings = { pragma: "cache_size" };
    Object.defineProperty(nonEnumPrototypeSettings, "prototype", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const protoJsonOpt = JSON.parse(
      '{"mask":1,"__proto__":{"polluted":true}}',
    ) as unknown;
    const protoJsonSettings = JSON.parse(
      '{"pragma":"cache_size","__proto__":{"polluted":true}}',
    ) as unknown;
    const cyclicOpt: Record<string, unknown> = { mask: 1 };
    cyclicOpt["self"] = cyclicOpt;
    const cyclicSettings: Record<string, unknown> = { pragma: "cache_size" };
    cyclicSettings["self"] = cyclicSettings;

    // Attach aux_code on both Native and WASM to test Code Mode positional disambiguation
    await nativeClient.callTool({
      name: "sqlite_attach_database",
      arguments: { path: ":memory:", alias: "aux_code" },
    });
    await wasmAdapter.rawQuery("ATTACH DATABASE ':memory:' AS aux_code");

    try {
      for (const adapter of [
        asSqliteAdapter(nativeAdapter),
        wasmAdapter,
      ]) {
        const tools = adapter.getToolDefinitions();
        const api = createSqliteApi(tools, {
          timestamp: new Date(),
          requestId: "cm-pragma-hardening-parity",
          scopes: ["read", "write", "admin"],
        });
        const admin = api.admin as Record<
          string,
          (...args: unknown[]) => Promise<Record<string, unknown>>
        >;
        const optFn = admin["pragmaOptimize"];
        const setFn = admin["pragmaSettings"];
        const pragmaAliasFn = admin["pragma"];
        if (!optFn || !setFn || !pragmaAliasFn) {
          throw new Error("Missing admin.pragmaOptimize / pragmaSettings / pragma");
        }

        // 1. Invalid Code Mode pragmaOptimize calls (dirty containers, prototypes, Symbols, conflicts, overrides)
        const badOptCases: unknown[][] = [
          [new URL("https://example.com")],
          [new Error("boom")],
          [new Date()],
          [/main/],
          [new CustomBox()],
          [Object.create({ mask: 1 })],
          [{ [Symbol("s")]: 1 }],
          [{ mask: 1, [Symbol("s")]: 1 }],
          [protoJsonOpt],
          [nonEnumProtoOpt],
          [nonEnumCtorOpt],
          [nonEnumPrototypeOpt],
          [cyclicOpt],
          [sparseLen1],
          [sparseMulti],
          [dirtyArrOpt],
          [dirtySetOpt],
          [dirtyMapOpt],
          [new Map([[Symbol("k"), 1]])],
          [new Map<unknown, unknown>([[123, 1]])],
          [new Map([["__proto__", 1]])],
          [new Map([["mask", 1], ["constructor", "bad"]])],
          [{ schema: '""', database: "main" }],
          [{ schema: "main", database: '""' }],
          [1, { mask: 65534 }],
          [1, { mask: "" }],
          ["main", { schema: "temp" }],
          ["main", { db: "temp" }],
          ["main", { schema: '""' }],
          ["main", { mask: 1, schema: "temp" }],
          [{ mask: 1 }, { mask: 65534 }],
          [{ schema: "main" }, { schema: "temp" }],
          [1, 2],
          ["main", "temp"],
          [1, "main", "extra"],
          [[1, { mask: 65534 }]],
          ["0x01"],
          ["", "main"],
          [1, new Error("boom")],
          [1, Object.create({ schema: "main" })],
          [1, { [Symbol("s")]: 1 }],
          [1, nonEnumCtorOpt],
        ];
        for (const [idx, badOptArgs] of badOptCases.entries()) {
          expect(
            await optFn(...badOptArgs),
            `pragmaOptimize bad case #${String(idx)}`,
          ).toMatchObject({
            success: false,
            code: "VALIDATION_ERROR",
          });
        }

        // 2. Invalid Code Mode pragmaSettings / pragma alias calls
        for (const badSetArgs of [
          [new URL("https://example.com")],
          [new Error("boom")],
          [new Date()],
          [/cache_size/],
          [new CustomBox()],
          [Object.create({ pragma: "cache_size" })],
          [{ [Symbol("s")]: 1 }],
          [{ pragma: "cache_size", [Symbol("s")]: 1 }],
          [protoJsonSettings],
          [nonEnumProtoSettings],
          [nonEnumCtorSettings],
          [nonEnumPrototypeSettings],
          [cyclicSettings],
          [sparseLen1],
          [sparseMulti],
          [dirtyArrSettings],
          [dirtySetSettings],
          [dirtyMapSettings],
          [new Map<unknown, unknown>([[Symbol("k"), "cache_size"]])],
          [new Map<unknown, unknown>([[123, "cache_size"]])],
          [new Map([["__proto__", "cache_size"]])],
          [{ pragma: "cache_size", newValue: -2000, new_value: -4000 }],
          [{ pragma: "cache_size", new_value: -4000, newValue: -2000 }],
          [{ pragma: "cache_size", newValue: "", new_value: -2000 }],
          [{ pragma: "cache_size", new_value: -2000, newValue: "" }],
          [{ pragma: "cache_size", newValue: -2000, new_value: '""' }],
          [{ pragma: "cache_size", newValue: '""', new_value: -2000 }],
          [{ pragma: '""', name: "cache_size" }],
          [{ pragma: "cache_size", name: '""' }],
          [{ pragma: "cache_size", schema: '""', db: "main" }],
          [{ pragma: "cache_size", schema: "main", db: '""' }],
          ["cache_size", { pragma: "journal_mode" }],
          ["cache_size", { name: "journal_mode" }],
          ["cache_size", { setting: "journal_mode" }],
          ["cache_size", { pragma: '""' }],
          [{ pragma: "cache_size" }, "journal_mode"],
          ["cache_size", -2000, { value: -4000 }],
          ["cache_size", -2000, { newValue: -4000 }],
          ["cache_size", -2000, { new_value: -4000 }],
          ["cache_size", -2000, { val: -4000 }],
          ["cache_size", -2000, { value: "" }],
          ["cache_size", "main", { schema: "temp" }],
          ["main", "cache_size", { db: "temp" }],
          ["aux_code", "journal_mode", { pragma: "cache_size" }],
          ["cache_size", { newValue: -2000, new_value: -4000 }],
          [{ pragma: "cache_size" }, { pragma: "journal_mode" }],
          [{ pragma: "cache_size", value: -2000 }, { value: "" }],
          ["cache_size", -2000, "main", "extra"],
          [["cache_size", { pragma: "journal_mode" }]],
          ["cache_size", sparseLen1],
          ["cache_size", new Error("boom")],
          ["cache_size", Object.create({ value: -2000 })],
          ["cache_size", { [Symbol("s")]: 1 }],
          ["cache_size", nonEnumCtorSettings],
        ]) {
          expect(await setFn(...badSetArgs)).toMatchObject({
            success: false,
            code: "VALIDATION_ERROR",
          });
          expect(await pragmaAliasFn(...badSetArgs)).toMatchObject({
            success: false,
            code: "VALIDATION_ERROR",
          });
        }

        // 3. Valid Code Mode container, positional, merged-record, and matching-alias calls succeed
        expect(await optFn([])).toMatchObject({ success: true });
        expect(await optFn(["main"])).toMatchObject({ success: true });
        expect(await optFn([1, "main"])).toMatchObject({
          success: true,
          queries: expect.any(Array),
        });
        expect(await optFn(new Set(["main", 1]))).toMatchObject({
          success: true,
          queries: expect.any(Array),
        });
        expect(await optFn(new Map([["mask", 1]]))).toMatchObject({
          success: true,
          queries: expect.any(Array),
        });
        expect(await optFn({ mask: 1 }, "main")).toMatchObject({
          success: true,
          queries: expect.any(Array),
        });
        expect(await optFn({ mask: 1n }, { mask: "1", schema: "main" })).toMatchObject({
          success: true,
          queries: expect.any(Array),
        });

        expect(await setFn(["cache_size", "temp"])).toMatchObject({
          success: true,
          pragma: "temp.cache_size",
        });
        expect(await pragmaAliasFn(new Set(["main", "cache_size"]))).toMatchObject({
          success: true,
          pragma: "main.cache_size",
        });
        expect(
          await setFn({
            pragma: "cache_size",
            newValue: 1000n,
            new_value: 1000,
          }),
        ).toMatchObject({ success: true, newValue: 1000 });
        expect(
          await setFn({ pragma: "cache_size", newValue: -0, new_value: 0 }),
        ).toMatchObject({ success: true, newValue: 0 });
        expect(
          await setFn("aux_code", "cache_size", -1500n),
        ).toMatchObject({
          success: true,
          pragma: "aux_code.cache_size",
          newValue: -1500,
        });
        expect(
          await setFn("cache_size", "main", -2000),
        ).toMatchObject({
          success: true,
          pragma: "main.cache_size",
          newValue: -2000,
        });
        expect(
          await setFn("aux_code", "cache_size", { newValue: -1200 }),
        ).toMatchObject({
          success: true,
          pragma: "aux_code.cache_size",
          newValue: -1200,
        });
        expect(
          await setFn({ pragma: "cache_size" }, -1800, "main"),
        ).toMatchObject({
          success: true,
          pragma: "main.cache_size",
          newValue: -1800,
        });
        expect(
          await setFn({ pragma: "cache_size" }, "main", -1900),
        ).toMatchObject({
          success: true,
          pragma: "main.cache_size",
          newValue: -1900,
        });

        // 4. Readonly guards work accurately across normalized signatures
        const roBindings = api.createSandboxBindings();
        wrapReadonlyGuards(api, tools, roBindings, adapter);
        const roAdmin = roBindings["admin"] as Record<
          string,
          (...args: unknown[]) => Promise<Record<string, unknown>>
        >;
        expect(
          await roAdmin["pragmaOptimize"]?.(new Set([1, "main"])),
        ).toMatchObject({ success: true, queries: expect.any(Array) });
        expect(
          await roAdmin["pragmaOptimize"]?.(0xfffe, "main"),
        ).toMatchObject({
          success: false,
          code: "CODEMODE_READONLY_VIOLATION",
        });
        expect(
          await roAdmin["pragmaSettings"]?.(["main", "cache_size"]),
        ).toMatchObject({ success: true, pragma: "main.cache_size" });
        expect(
          await roAdmin["pragma"]?.("aux_code", "cache_size", -1000),
        ).toMatchObject({
          success: false,
          code: "CODEMODE_READONLY_VIOLATION",
        });
        expect(
          await roAdmin["pragmaSettings"]?.({
            pragma: "cache_size",
            newValue: -2000,
            new_value: -4000,
          }),
        ).toMatchObject({
          success: false,
          code: "CODEMODE_READONLY_VIOLATION",
        });
      }
    } finally {
      await nativeClient.callTool({
        name: "sqlite_detach_database",
        arguments: { alias: "aux_code" },
      });
      await wasmAdapter.rawQuery("DETACH DATABASE aux_code");
    }
  });
});
