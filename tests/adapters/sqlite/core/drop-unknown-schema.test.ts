import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";

type ToolResult = {
  success: boolean;
  code?: string;
  error?: string;
  message?: string;
};

/**
 * All drop tools must report an unknown/unattached dotted prefix as
 * DATABASE_NOT_FOUND, even with ifExists:true (ifExists only suppresses
 * missing objects, never missing databases). Fully quoted dotted names are
 * literal identifiers in main and keep ifExists semantics.
 */
describe("Drop tools: unknown schema handling and alias normalization", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<ToolResult>>;

  const call = async (name: string, params: unknown): Promise<ToolResult> => {
    const tool = tools.get(name);
    if (tool === undefined) throw new Error(`missing tool ${name}`);
    return tool(params);
  };

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({ type: "sqlite", connectionString: ":memory:" });
    tools = new Map();
    const context = { scopes: ["read", "write", "admin"] };
    for (const tool of adapter.getToolDefinitions()) {
      tools.set(
        tool.name,
        async (params) =>
          (await tool.handler(params, context as never)) as ToolResult,
      );
    }
  });

  afterEach(async () => {
    await adapter.disconnect();
  });

  const dropCases: readonly [string, string][] = [
    ["sqlite_drop_table", "table"],
    ["sqlite_drop_view", "viewName"],
    ["sqlite_drop_index", "indexName"],
    ["sqlite_drop_trigger", "name"],
  ];

  describe.each(dropCases)("%s", (toolName, field) => {
    it("returns DATABASE_NOT_FOUND for an unknown prefix with ifExists:true", async () => {
      const res = await call(toolName, { [field]: "nosuch.x", ifExists: true });
      expect(res.success).toBe(false);
      expect(res.code).toBe("DATABASE_NOT_FOUND");
    });

    it("returns DATABASE_NOT_FOUND for an unknown prefix without ifExists", async () => {
      const res = await call(toolName, { [field]: "nosuch.x" });
      expect(res.success).toBe(false);
      expect(res.code).toBe("DATABASE_NOT_FOUND");
    });

    it("treats a fully quoted dotted name as a literal (ifExists applies)", async () => {
      const res = await call(toolName, {
        [field]: '"nosuch.x"',
        ifExists: true,
      });
      expect(res.success).toBe(true);
    });
  });

  it("dropTable on an unattached alias reports DATABASE_NOT_FOUND, not TABLE_NOT_FOUND", async () => {
    const res = await call("sqlite_drop_table", { table: "p8aux.zz_t" });
    expect(res.success).toBe(false);
    expect(res.code).toBe("DATABASE_NOT_FOUND");
  });

  it("dropTable still drops a literal dotted table with an unknown prefix", async () => {
    await adapter.executeWriteQuery('CREATE TABLE "nosuch.lit" (id INTEGER)');
    const res = await call("sqlite_drop_table", { table: "nosuch.lit" });
    expect(res.success).toBe(true);
  });

  it("dropView still drops a literal dotted view with an unknown prefix", async () => {
    await adapter.executeWriteQuery('CREATE VIEW "nosuch.v" AS SELECT 1');
    const res = await call("sqlite_drop_view", {
      viewName: "nosuch.v",
      ifExists: true,
    });
    expect(res.success).toBe(true);
    expect(res.message).toContain("dropped");
  });

  describe("non-string alias values report a single validation error", () => {
    const aliasCases: readonly [string, Record<string, unknown>, string][] = [
      ["sqlite_drop_view", { view: 42 }, "view"],
      ["sqlite_drop_view", { name: 42 }, "name"],
      ["sqlite_drop_table", { name: 42 }, "name"],
      ["sqlite_describe_table", { tableName: 42 }, "tableName"],
      ["sqlite_drop_index", { name: 42 }, "name"],
      ["sqlite_drop_trigger", { trigger: 42 }, "trigger"],
    ];

    it.each(aliasCases)("%s %o", async (toolName, params, alias) => {
      const res = await call(toolName, params);
      expect(res.success).toBe(false);
      expect(res.code).toBe("VALIDATION_ERROR");
      const errorText = res.error ?? "";
      expect(errorText).not.toMatch(new RegExp(`\\b${alias}:`));
    });
  });
});
