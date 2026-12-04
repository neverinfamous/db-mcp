import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";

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

  it("describeTable on an unattached alias reports DATABASE_NOT_FOUND, while quoted literal reports TABLE_NOT_FOUND", async () => {
    const unquoted = await call("sqlite_describe_table", { table: "p8aux.zz_t" });
    expect(unquoted.success).toBe(false);
    expect(unquoted.code).toBe("DATABASE_NOT_FOUND");

    const quoted = await call("sqlite_describe_table", { table: '"p8aux.zz_t"' });
    expect(quoted.success).toBe(false);
    expect(quoted.code).toBe("TABLE_NOT_FOUND");

    const trigUnquoted = await call("sqlite_list_triggers", { table: "p8aux.zz_t" });
    expect(trigUnquoted.success).toBe(false);
    expect(trigUnquoted.code).toBe("DATABASE_NOT_FOUND");

    const trigQuoted = await call("sqlite_list_triggers", { table: '"p8aux.zz_t"' });
    expect(trigQuoted.success).toBe(false);
    expect(trigQuoted.code).toBe("TABLE_NOT_FOUND");

    await adapter.executeWriteQuery('CREATE TABLE "p8aux.lit" (id INTEGER)');
    const litRes = await call("sqlite_describe_table", { table: "p8aux.lit" });
    expect(litRes.success).toBe(true);

    const trigLitRes = await call("sqlite_list_triggers", { table: "p8aux.lit" });
    expect(trigLitRes.success).toBe(true);
  });

  it("describeTable and dropTable resolve outer-quoted schema-qualified names and detect conflicts", async () => {
    await adapter.executeWriteQuery(
      "CREATE TEMP TABLE oq_temp_tbl (x INTEGER PRIMARY KEY, y INTEGER GENERATED ALWAYS AS (x * 5) STORED)",
    );

    const descOuter = (await call("sqlite_describe_table", {
      table: '"temp.oq_temp_tbl"',
    })) as ToolResult & {
      columns?: { name: string; isGenerated?: boolean; generatedExpression?: string }[];
    };
    expect(descOuter.success).toBe(true);
    const yCol = descOuter.columns?.find((c) => c.name === "y");
    expect(yCol?.isGenerated).toBe(true);
    expect(yCol?.generatedExpression).toBe("x * 5");

    const descWithSchema = await call("sqlite_describe_table", {
      table: '"temp.oq_temp_tbl"',
      schema: "temp",
    });
    expect(descWithSchema.success).toBe(true);

    const descConflict = await call("sqlite_describe_table", {
      table: '"temp.oq_temp_tbl"',
      schema: "main",
    });
    expect(descConflict.success).toBe(false);
    expect(descConflict.code).toBe("VALIDATION_ERROR");

    const dropConflict = await call("sqlite_drop_table", {
      table: '"temp.oq_temp_tbl"',
      schema: "main",
    });
    expect(dropConflict.success).toBe(false);
    expect(dropConflict.code).toBe("VALIDATION_ERROR");

    const trigConflict = await call("sqlite_list_triggers", {
      table: '"temp.oq_temp_tbl"',
      schema: "main",
    });
    expect(trigConflict.success).toBe(false);
    expect(trigConflict.code).toBe("VALIDATION_ERROR");

    const idxConflict = await call("sqlite_drop_index", {
      indexName: '"temp.oq_temp_idx"',
      schema: "main",
      ifExists: true,
    });
    expect(idxConflict.success).toBe(false);
    expect(idxConflict.code).toBe("VALIDATION_ERROR");

    const dropSystemOuter = await call("sqlite_drop_table", {
      table: '"main.sqlite_master"',
    });
    expect(dropSystemOuter.success).toBe(false);
    expect(dropSystemOuter.code).toBe("SYSTEM_TABLE_PROTECTED");

    const dropOuter = await call("sqlite_drop_table", {
      table: '"temp.oq_temp_tbl"',
    });
    expect(dropOuter.success).toBe(true);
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

  it("listTriggers with attached schema and missing table returns TABLE_NOT_FOUND, and scopes outer-quoted main.table to main", async () => {
    await adapter.rawQuery("ATTACH DATABASE ':memory:' AS aux_p4");
    await adapter.executeWriteQuery("CREATE TABLE main.p4_tbl (id INTEGER)");
    await adapter.executeWriteQuery(
      "CREATE TRIGGER main.tr_p4_main BEFORE INSERT ON p4_tbl BEGIN SELECT 1; END;",
    );
    await adapter.executeWriteQuery(
      "CREATE TEMP TRIGGER tr_p4_temp AFTER DELETE ON p4_tbl BEGIN SELECT 1; END;",
    );

    const api = createSqliteApi(adapter.getToolDefinitions()) as {
      schema: {
        listTriggers: (...args: unknown[]) => Promise<ToolResult & { count?: number; triggers?: { name: string }[] }>;
        dropIndex: (...args: unknown[]) => Promise<ToolResult & { details?: { resourceName?: string } }>;
      };
    };

    const missingInAux = await api.schema.listTriggers("aux_p4", "no_such_table");
    expect(missingInAux.success).toBe(false);
    expect(missingInAux.code).toBe("TABLE_NOT_FOUND");

    const outerQuotedMain = await api.schema.listTriggers('"main.p4_tbl"');
    expect(outerQuotedMain.success).toBe(true);
    expect(outerQuotedMain.count).toBe(1);
    expect(outerQuotedMain.triggers?.map((t) => t.name)).toEqual(["tr_p4_main"]);

    await adapter.executeWriteQuery("CREATE INDEX idx_p4_existing ON p4_tbl (id)");
    const badSchemaDropIdx = await api.schema.dropIndex("no_such_schema", "idx_p4_existing");
    expect(badSchemaDropIdx.success).toBe(false);
    expect(badSchemaDropIdx.code).toBe("DATABASE_NOT_FOUND");
    expect(badSchemaDropIdx.details?.resourceName).toBe("no_such_schema");

    await adapter.rawQuery("DETACH DATABASE aux_p4");
  });

  it("describeTable and dropTable handle unquoted double-dot validation, outer-whitespace quoted identifiers, swapped schema validation, and Set/Map unwrapping", async () => {
    await adapter.rawQuery("ATTACH DATABASE ':memory:' AS aux_p2");
    await adapter.executeWriteQuery("CREATE TABLE main.p2_users (id INTEGER PRIMARY KEY, name TEXT)");
    await adapter.executeWriteQuery('CREATE TABLE aux_p2."dot.tbl" (id INTEGER PRIMARY KEY)');
    await adapter.executeWriteQuery("CREATE TABLE main.p2_drop_ws (id INTEGER)");
    await adapter.executeWriteQuery("CREATE TABLE main.p2_drop_set (id INTEGER)");

    for (const badName of ["foo..bar", "main.foo..bar", "main.foo."]) {
      const descBad = await call("sqlite_describe_table", { table: badName });
      expect(descBad.success).toBe(false);
      expect(descBad.code).toBe("VALIDATION_ERROR");

      const dropBad = await call("sqlite_drop_table", { table: badName, ifExists: true });
      expect(dropBad.success).toBe(false);
      expect(dropBad.code).toBe("VALIDATION_ERROR");
    }

    for (const wsName of [' "p2_users" ', ' "main"."p2_users" ', ' "main.p2_users" ']) {
      const descWs = await call("sqlite_describe_table", { table: wsName });
      expect(descWs.success).toBe(true);
    }

    const dropWs = await call("sqlite_drop_table", { table: ' "p2_drop_ws" ' });
    expect(dropWs.success).toBe(true);

    const descSwappedBadSchema = await call("sqlite_describe_table", {
      table: "main",
      schema: ".",
    });
    expect(descSwappedBadSchema.success).toBe(false);
    expect(descSwappedBadSchema.code).toBe("VALIDATION_ERROR");

    const dropSwappedBadSchema = await call("sqlite_drop_table", {
      table: "main",
      schema: ".",
      ifExists: true,
    });
    expect(dropSwappedBadSchema.success).toBe(false);
    expect(dropSwappedBadSchema.code).toBe("VALIDATION_ERROR");

    const api = createSqliteApi(adapter.getToolDefinitions()) as {
      schema: {
        describeTable: (...args: unknown[]) => Promise<ToolResult & { details?: { resourceName?: string } }>;
        dropTable: (...args: unknown[]) => Promise<ToolResult & { details?: { resourceName?: string } }>;
      };
    };

    const descSwappedUnknown = await api.schema.describeTable("no_such_schema", "p2_users");
    expect(descSwappedUnknown.success).toBe(false);
    expect(descSwappedUnknown.code).toBe("DATABASE_NOT_FOUND");
    expect(descSwappedUnknown.details?.resourceName).toBe("no_such_schema");

    const dropSwappedUnknown = await api.schema.dropTable("no_such_schema", "p2_users");
    expect(dropSwappedUnknown.success).toBe(false);
    expect(dropSwappedUnknown.code).toBe("DATABASE_NOT_FOUND");
    expect(dropSwappedUnknown.details?.resourceName).toBe("no_such_schema");

    const descAuxDotted = await api.schema.describeTable("aux_p2", '"dot.tbl"');
    expect(descAuxDotted.success).toBe(true);

    const descSetTuple = await api.schema.describeTable(new Set(["main", "p2_users"]));
    expect(descSetTuple.success).toBe(true);

    const descMap = await api.schema.describeTable(
      new Map([
        ["table", "p2_users"],
        ["schema", "main"],
      ]),
    );
    expect(descMap.success).toBe(true);

    const dropSetField = await api.schema.dropTable({
      table: new Set(["p2_drop_set"]),
      ifExists: "yes",
    });
    expect(dropSetField.success).toBe(true);

    await adapter.rawQuery("DETACH DATABASE aux_p2");
  });
});
