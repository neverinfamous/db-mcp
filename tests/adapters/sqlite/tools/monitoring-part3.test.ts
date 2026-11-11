import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { PragmaCompileOptionsSchema } from "../../../../src/adapters/sqlite/schemas/monitoring.js";
import { applyErrorPatch } from "../../../../src/server/patches.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";

describe("Monitoring Tools Part 3 (Pragma Compile Options)", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    tools = new Map();
    const toolDefs = adapter.getToolDefinitions();
    const context = {
      timestamp: new Date(),
      requestId: "test-req-part3",
    };

    for (const tool of toolDefs) {
      tools.set(tool.name, (params) => tool.handler(params, context));
    }
  });

  afterEach(async () => {
    await adapter.disconnect();
  });

  it("should expose MCP JSON Schema filter property and additionalProperties: false in tools/list", async () => {
    expect(PragmaCompileOptionsSchema._zod.def.type).toBe("object");

    const compileOptionsJsonSchema = z.toJSONSchema(
      PragmaCompileOptionsSchema,
      {
        io: "input",
      },
    );
    expect(compileOptionsJsonSchema.type).toBe("object");
    expect(compileOptionsJsonSchema.required).toBeUndefined();
    expect(compileOptionsJsonSchema.additionalProperties).toBe(false);
    expect(
      compileOptionsJsonSchema.properties !== undefined &&
        Object.keys(compileOptionsJsonSchema.properties),
    ).toEqual(["filter"]);

    const mcpServer = new McpServer({ name: "test", version: "1.0.0" });
    applyErrorPatch(mcpServer);
    adapter.registerTools(mcpServer, {
      raw: "monitoring,-codemode",
      rules: [{ type: "exclude", target: "codemode", isGroup: true }],
      enabledGroups: new Set(["monitoring"]),
      excludedTools: new Set(),
      includedTools: new Set(),
    });

    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test-client", version: "1.0.0" });
    await mcpServer.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      const listed = await client.listTools();
      const compileTool = listed.tools.find(
        (t) => t.name === "sqlite_pragma_compile_options",
      );

      expect(compileTool).toBeDefined();
      expect(compileTool?.inputSchema.additionalProperties).toBe(false);

      const props = compileTool?.inputSchema.properties;
      expect(props).toBeDefined();
      expect(props !== undefined ? Object.keys(props) : []).toEqual(["filter"]);

      const mcpAllRes = await client.callTool({
        name: "sqlite_pragma_compile_options",
        arguments: {},
      });
      expect(mcpAllRes.isError).toBeUndefined();
      const structuredAll = mcpAllRes.structuredContent as
        | { success?: boolean; options?: string[] }
        | undefined;
      expect(structuredAll?.success).toBe(true);
      expect(Array.isArray(structuredAll?.options)).toBe(true);
      expect((structuredAll?.options ?? []).length).toBeGreaterThan(0);

      const sampleOpt = structuredAll?.options?.[0] ?? "THREADSAFE";
      const samplePrefix = sampleOpt.split("=")[0] ?? sampleOpt;
      const mcpFilteredRes = await client.callTool({
        name: "sqlite_pragma_compile_options",
        arguments: { filter: `  ${samplePrefix.toLowerCase()}  ` },
      });
      expect(mcpFilteredRes.isError).toBeUndefined();
      const structuredFiltered = mcpFilteredRes.structuredContent as
        | { success?: boolean; options?: string[] }
        | undefined;
      expect(structuredFiltered?.success).toBe(true);
      expect(structuredFiltered?.options).toContain(sampleOpt);

      const mcpMetacharRes = await client.callTool({
        name: "sqlite_pragma_compile_options",
        arguments: { filter: "(a+)+$ ' OR 1=1; -- [.*?^|]" },
      });
      expect(mcpMetacharRes.isError).toBeUndefined();
      const structuredMetachar = mcpMetacharRes.structuredContent as
        | { success?: boolean; options?: string[] }
        | undefined;
      expect(structuredMetachar?.success).toBe(true);
      expect(structuredMetachar?.options).toEqual([]);

      const mcpExtraErr = await client.callTool({
        name: "sqlite_pragma_compile_options",
        arguments: { extra: true },
      });
      expect(mcpExtraErr.isError).toBe(true);

      const mcpTooLongErr = await client.callTool({
        name: "sqlite_pragma_compile_options",
        arguments: { filter: "A".repeat(101) },
      });
      expect(mcpTooLongErr.isError).toBe(true);

      const mcpNullByteErr = await client.callTool({
        name: "sqlite_pragma_compile_options",
        arguments: { filter: "FTS\x00" },
      });
      expect(mcpNullByteErr.isError).toBe(true);
    } finally {
      await client.close();
      await mcpServer.close();
    }

    const preParsedEmpty = PragmaCompileOptionsSchema.parse({});
    const emptyAfterPreParse = (await tools.get(
      "sqlite_pragma_compile_options",
    )?.(preParsedEmpty)) as Record<string, unknown>;
    expect(emptyAfterPreParse["success"]).toBe(true);
    expect(Array.isArray(emptyAfterPreParse["options"])).toBe(true);

    const preParsedFilter = PragmaCompileOptionsSchema.parse({
      filter: "  threadsafe  ",
    });
    const filterAfterPreParse = (await tools.get(
      "sqlite_pragma_compile_options",
    )?.(preParsedFilter)) as { success: boolean; options?: string[] };
    expect(filterAfterPreParse.success).toBe(true);
    expect(Array.isArray(filterAfterPreParse.options)).toBe(true);
  });

  it("should match ground-truth PRAGMA compile_options and support alternate driver column keys", async () => {
    const rawPragma = await adapter.executeReadQuery("PRAGMA compile_options");
    const expectedOptions = (rawPragma.rows ?? [])
      .map((r) => r["compile_options"] ?? Object.values(r)[0])
      .filter((v): v is string => typeof v === "string");

    const directRes = (await tools.get("sqlite_pragma_compile_options")?.(
      {},
    )) as {
      success: boolean;
      options?: string[];
    };
    expect(directRes.success).toBe(true);
    expect(directRes.options).toEqual(expectedOptions);

    const spy = vi
      .spyOn(adapter, "executeReadQuery")
      .mockResolvedValueOnce({
        rows: [
          { compile_option: "ENABLE_FTS5" },
          { compile_option: "THREADSAFE=2" },
        ],
        rowCount: 2,
      });

    try {
      const fallbackRes = (await tools.get("sqlite_pragma_compile_options")?.({
        filter: "fts5",
      })) as {
        success: boolean;
        options?: string[];
      };
      expect(fallbackRes.success).toBe(true);
      expect(fallbackRes.options).toEqual(["ENABLE_FTS5"]);
    } finally {
      spy.mockRestore();
    }
  });
});
